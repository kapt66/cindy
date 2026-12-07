import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { getMekaRemoteCommandSpec, type MekaRemoteTaskRecord } from '../../../shared/meka-remote-tasks';
import { createMekaTaskStream } from '../mekaTaskStream';

// 测试价值（unit，PSB transport §6、服务器通道审查）：公开订阅接口验证共享连接、恢复和销毁。
// 观看端的现有用例不覆盖任务游标。最小失败时序为 seq 1 后断线，seq 2 回补与 seq 3 直播交错。
class MekaFixtureSocket extends EventEmitter {
  terminate = vi.fn();
  receive(value: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(value)), false);
  }
}

function mekaStreamFixture() {
  const sockets: MekaFixtureSocket[] = [];
  const getTaskLogs = vi.fn<Parameters<typeof createMekaTaskStream>[0]['getTaskLogs']>();
  const openSocket = vi.fn<NonNullable<Parameters<typeof createMekaTaskStream>[0]['openSocket']>>(() => {
    const socket = new MekaFixtureSocket();
    sockets.push(socket);
    return socket;
  });
  const getScope = vi.fn((): string | null => 'account-1');
  const stream = createMekaTaskStream({
    getToken: async () => ({ ok: true, token: 'fixture-only-bearer', audience: 'fixture' }),
    getScope, invalidateToken: vi.fn(), createHttpAgent: async () => undefined,
    getTaskLogs, openSocket, random: () => 0.5,
  });
  const commandId = 'session.start';
  const task: MekaRemoteTaskRecord = {
    ...getMekaRemoteCommandSpec(commandId), commandId, taskId: 'task-1', workspaceId: 'work-1',
    clientId: 'client-1', slotKey: 'slot', state: 'running', progress: null, result: null,
    cancelDisabledReasonZh: null, errorCode: null, errorZh: null, exitCode: null, createdAt: 1,
    startedAt: 1, cancelRequestedAt: null, finishedAt: null, lastLogSeq: 0, logsTruncated: false,
    requestedBy: null, requestedByPersonId: null,
  };
  const mekaLog = (seq: number) => ({ seq, ts: seq, stream: 'stdout' as const, text: 'line ' + seq });
  return { stream, task, sockets, openSocket, getTaskLogs, getScope, mekaLog };
}

function mekaSubscriber(id: number) {
  const lifetime = new EventEmitter();
  const send = vi.fn();
  return {
    lifetime, id, send, isCurrent: () => true,
    onDispose: (dispose: () => void) => {
      lifetime.once('destroyed', dispose);
      return () => { lifetime.removeListener('destroyed', dispose); };
    },
  };
}

it('shares one authenticated socket across same-workspace subscriptions and releases after the final reference', async () => {
  const { stream, sockets, task, openSocket } = mekaStreamFixture();
  const first = mekaSubscriber(1);
  const second = mekaSubscriber(2);
  stream.subscribe('work-1', 'sub-1', first);
  stream.subscribe('work-1', 'sub-2', first);
  stream.subscribe('work-1', 'sub-1', second);
  await vi.waitFor(() => expect(openSocket).toHaveBeenCalledTimes(1));
  const [url, options] = openSocket.mock.calls[0];
  expect(new URL(url).pathname + new URL(url).search).toBe('/api/cindy/remote/tasks/stream?workspaceId=work-1');
  expect(new URL(url).protocol).toBe('wss:');
  expect(options.headers).toEqual({ authorization: 'Bearer fixture-only-bearer' });
  expect(options.followRedirects).toBe(false);
  sockets[0].receive({ type: 'task.snapshot', tasks: [task] });
  expect(first.send.mock.calls.filter(([event]) => event.type === 'task.snapshot')).toHaveLength(1);
  expect(second.send).toHaveBeenCalledWith({ workspaceId: 'work-1', type: 'task.snapshot', tasks: [task] });
  stream.unsubscribe('work-1', 'sub-1', first.id);
  second.lifetime.emit('destroyed');
  expect(sockets[0].terminate).not.toHaveBeenCalled();
  stream.unsubscribe('work-1', 'sub-2', first.id);
  expect(sockets[0].terminate).toHaveBeenCalledTimes(1);
  expect(first.lifetime.listenerCount('destroyed')).toBe(0);
  sockets[0].receive({ type: 'task.updated', task });
  expect(first.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'task.updated' }));
});

it('reports reconnecting and fills the missed range from the delivered cursor before flushing live logs', async () => {
  vi.useFakeTimers();
  const { stream, sockets, task, getTaskLogs, mekaLog } = mekaStreamFixture();
  try {
    const subscriber = mekaSubscriber(1);
    stream.subscribe('work-1', 'sub-1', subscriber);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].receive({ type: 'task.snapshot', tasks: [task] });
    sockets[0].receive({ type: 'task.log', taskId: task.taskId, entries: [mekaLog(1)], truncated: false });
    subscriber.send.mockClear();
    sockets[0].emit('close');
    expect(subscriber.send.mock.calls).toEqual([[
      { workspaceId: 'work-1', type: 'connectionState', connectionState: 'reconnecting' },
    ]]);
    await vi.advanceTimersByTimeAsync(1000);
    const backfill = Promise.withResolvers<Awaited<ReturnType<typeof getTaskLogs>>>();
    getTaskLogs.mockReturnValueOnce(backfill.promise);
    sockets[1].receive({ type: 'task.snapshot', tasks: [{ ...task, lastLogSeq: 2 }] });
    sockets[1].receive({ type: 'task.log', taskId: task.taskId, entries: [mekaLog(2), mekaLog(3)], truncated: false });
    expect(getTaskLogs).toHaveBeenCalledExactlyOnceWith(task.taskId, 1, expect.any(AbortSignal));
    backfill.resolve({ taskId: task.taskId, entries: [mekaLog(2)], nextSeq: 2, truncated: false, state: 'running' });
    await vi.advanceTimersByTimeAsync(0);
    expect(subscriber.send.mock.calls.flatMap(([event]) => event.entries ?? [])).toEqual([mekaLog(2), mekaLog(3)]);
    expect(subscriber.send).toHaveBeenLastCalledWith({
      workspaceId: 'work-1', type: 'connectionState', connectionState: 'connected',
    });
  } finally {
    stream.dispose();
    vi.useRealTimers();
  }
});

it('cancels reconnect on destruction and discards pushes across the account boundary', async () => {
  vi.useFakeTimers();
  const { stream, sockets, task, getScope } = mekaStreamFixture();
  try {
    const subscriber = mekaSubscriber(1);
    stream.subscribe('work-1', 'sub-1', subscriber);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].emit('close');
    subscriber.lifetime.emit('destroyed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    const second = mekaSubscriber(2);
    stream.subscribe('work-1', 'sub-1', second);
    await vi.advanceTimersByTimeAsync(0);
    second.send.mockClear();
    getScope.mockReturnValue('account-2');
    sockets[1].receive({ type: 'task.snapshot', tasks: [task] });
    expect(second.send).not.toHaveBeenCalled();
    expect(sockets[1].terminate).toHaveBeenCalledTimes(1);
    expect(second.lifetime.listenerCount('destroyed')).toBe(0);
  } finally {
    stream.dispose();
    vi.useRealTimers();
  }
});

it('leaves another workspace connected when one stream loses access', async () => {
  vi.useFakeTimers();
  const { stream, sockets, task, openSocket } = mekaStreamFixture();
  try {
    const first = mekaSubscriber(1);
    const second = mekaSubscriber(2);
    stream.subscribe('work-1', 'sub-1', first);
    stream.subscribe('work-2', 'sub-2', second);
    await vi.advanceTimersByTimeAsync(0);
    sockets[1].receive({ type: 'task.snapshot', tasks: [{ ...task, workspaceId: 'work-2' }] });
    second.send.mockClear();
    const resume = vi.fn();
    sockets[0].emit('unexpected-response', {}, { statusCode: 403, resume, headers: {} });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resume).toHaveBeenCalledOnce();
    expect(openSocket).toHaveBeenCalledTimes(2);
    expect(first.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'task.error', workspaceId: 'work-1' }));
    expect(second.send).not.toHaveBeenCalled();
    expect(sockets[1].terminate).not.toHaveBeenCalled();
    first.lifetime.emit('destroyed');
    expect(sockets[0].terminate).toHaveBeenCalledOnce();
  } finally {
    stream.dispose();
    vi.useRealTimers();
  }
});

it('redacts results and seeds a late window with the log watermark from live frames', async () => {
  const { stream, sockets, task, mekaLog } = mekaStreamFixture();
  const first = mekaSubscriber(1);
  const late = mekaSubscriber(2);
  try {
    stream.subscribe('work-1', 'sub-1', first);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const unsafe = { ...task, result: { projectPath: 'D:/remote/project', status: { editorPath: '/remote/editor', ok: true } } };
    const projected = { ...task, result: { status: { ok: true } } };
    sockets[0].receive({ type: 'task.snapshot', tasks: [unsafe] });
    expect(first.send).toHaveBeenCalledWith({ workspaceId: 'work-1', type: 'task.snapshot', tasks: [projected] });
    sockets[0].receive({ type: 'task.log', taskId: task.taskId, entries: [mekaLog(1)], truncated: false });
    sockets[0].receive({ type: 'task.updated', task: unsafe });
    expect(first.send).toHaveBeenCalledWith({ workspaceId: 'work-1', type: 'task.updated', task: { ...projected, lastLogSeq: 1 } });
    stream.subscribe('work-1', 'sub-2', late);
    expect(late.send).toHaveBeenCalledWith({ workspaceId: 'work-1', type: 'task.snapshot', tasks: [{ ...projected, lastLogSeq: 1 }] });
  } finally {
    stream.dispose();
  }
});
