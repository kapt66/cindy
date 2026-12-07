import { expect, it, vi } from 'vitest';
import { getMekaRemoteCommandSpec, type MekaRemoteTaskRecord } from '../../../shared/meka-remote-tasks';
import { createMekaTaskClient } from '../mekaTaskClient';

// 测试价值（unit，Electron 边界 §5 与 PSB transport §3）：公开 HTTP 客户端负责命令、作用域和错误边界。
// 相邻的 psbClient 用例没有任务路由。最小失败输入为未知命令、路径段或返回另一个任务的回执。
function mekaClientFixture() {
  const getScope = vi.fn((): string | null => 'owner');
  const invalidateToken = vi.fn();
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const client = createMekaTaskClient({
    fetch, getScope, invalidateToken,
    getToken: async () => ({ ok: true, token: 'fixture-only-bearer', audience: 'fixture' }),
  });
  const commandId = 'workspace.vcs.pull';
  const task: MekaRemoteTaskRecord = {
    ...getMekaRemoteCommandSpec(commandId), commandId, taskId: 'task-1', workspaceId: 'work-1',
    clientId: 'client-1', slotKey: 'slot', state: 'running', progress: null, result: null,
    cancelDisabledReasonZh: null, errorCode: null, errorZh: null, exitCode: null, createdAt: 1,
    startedAt: 1, cancelRequestedAt: null, finishedAt: null, lastLogSeq: 0, logsTruncated: false,
    requestedBy: null, requestedByPersonId: null,
  };
  return { client, fetch, task, invalidateToken, getScope };
}

it('rejects an unknown command, path-like ID or invalid option before touching PSB', async () => {
  const { client, fetch } = mekaClientFixture();
  await expect(client.dispatchTask({ commandId: 'constructor' as never, clientId: 'client' }))
    .rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  await expect(client.cancelTask('../outside')).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  await expect(client.listTasks({ activeOnly: 'false' as never })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  expect(fetch).not.toHaveBeenCalled();
});

it('uses authorized HTTPS, exact task routes, filters and unwrapped response shapes', async () => {
  const { client, fetch, task } = mekaClientFixture();
  const input = { commandId: task.commandId, clientId: task.clientId, workspaceId: task.workspaceId, confirm: true };
  const logs = { taskId: task.taskId, entries: [{ seq: 5, ts: 3, stream: 'stdout', text: 'line' }],
    nextSeq: 5, truncated: false, state: 'running' };
  const cancelling = { ...task, state: 'cancelling', cancelRequestedAt: 2 };
  for (const [data, status] of [
    [{ commands: [getMekaRemoteCommandSpec(task.commandId)] }, 200],
    [{ tasks: [task] }, 200],
    [{ task, attached: false }, 202],
    [{ task }, 200], [logs, 200], [{ task: cancelling }, 200],
  ] as const) {
    fetch.mockResolvedValueOnce(Response.json({ data }, { status }));
  }
  await expect(client.fetchCatalog()).resolves.toMatchObject({ commands: [{ id: task.commandId }] });
  await expect(client.listTasks({ workspaceId: 'work-1', clientId: 'client-1', activeOnly: true, limit: 4 }))
    .resolves.toEqual({ tasks: [task] });
  await expect(client.dispatchTask(input)).resolves.toEqual({ task, attached: false });
  await expect(client.getTask(task.taskId)).resolves.toEqual(task);
  await expect(client.getTaskLogs(task.taskId, 4)).resolves.toEqual(logs);
  await expect(client.cancelTask(task.taskId)).resolves.toEqual(cancelling);
  expect(fetch.mock.calls.map(([url, init]) => {
    const parsed = new URL(url);
    expect(parsed.protocol).toBe('https:');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture-only-bearer');
    return [init.method, parsed.pathname + parsed.search];
  })).toEqual([
    ['GET', '/api/cindy/remote/tasks/catalog'],
    ['GET', '/api/cindy/remote/tasks?workspaceId=work-1&clientId=client-1&activeOnly=true&limit=4'],
    ['POST', '/api/cindy/remote/tasks/dispatch'],
    ['GET', '/api/cindy/remote/tasks/task-1'],
    ['GET', '/api/cindy/remote/tasks/task-1/logs?afterSeq=4'],
    ['POST', '/api/cindy/remote/tasks/task-1/cancel'],
  ]);
  expect(JSON.parse(String(fetch.mock.calls[2]?.[1].body))).toEqual(input);
});

it('maps business errors, never discloses a server error body, and invalidates 401 without resubmitting', async () => {
  const { client, fetch, task, invalidateToken } = mekaClientFixture();
  fetch.mockResolvedValueOnce(Response.json({ error: {
    code: 'FORBIDDEN', details: { code: 'WORKSPACE_NOT_OCCUPIED' }, message: 'private detail',
  } }, { status: 403 }));
  await expect(client.getTask(task.taskId)).rejects.toMatchObject({
    code: 'PSB_WORKSPACE_NOT_OCCUPIED', message: '[PSB_WORKSPACE_NOT_OCCUPIED] MEKA_TASK_OCCUPY_FIRST',
  });
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'AUTH_REQUIRED' } }, { status: 401 }));
  await expect(client.cancelTask(task.taskId)).rejects.toMatchObject({ code: 'PSB_AUTH_REQUIRED' });
  expect(invalidateToken).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('drops mismatched receipts and discards an in-flight response on owner change', async () => {
  const { client, fetch, task, getScope } = mekaClientFixture();
  fetch.mockResolvedValueOnce(Response.json({ data: { task: { ...task, taskId: 'different-task' } } }));
  await expect(client.getTask(task.taskId)).rejects.toMatchObject({ code: 'INTERNAL' });
  fetch.mockImplementationOnce(async () => {
    getScope.mockReturnValue('different-owner');
    return Response.json({ data: { task } });
  });
  await expect(client.getTask(task.taskId)).rejects.toMatchObject({ code: 'PSB_AUTH_REQUIRED' });
});

it('removes nested absolute paths from every HTTP task projection and preserves relative paths', async () => {
  const { client, fetch, task } = mekaClientFixture();
  const unsafe = { ...task, result: {
    projectPath: '/remote/folder', unity: { editorPath: 'C:/remote/Editor.exe' },
    checkouts: [{ workdir: '/remote/game', relativePath: 'src/game' }],
  } };
  const projected = { projectPath: undefined, unity: {}, checkouts: [{ relativePath: 'src/game' }] };
  for (const data of [{ task: unsafe, attached: false }, { task: unsafe }, { tasks: [unsafe] }, { task: unsafe }]) {
    fetch.mockResolvedValueOnce(Response.json({ data }));
  }
  const { task: dispatched } = await client.dispatchTask({
    commandId: task.commandId, workspaceId: task.workspaceId, clientId: task.clientId,
  });
  for (const observed of [dispatched, await client.getTask(task.taskId), (await client.listTasks()).tasks[0],
    await client.cancelTask(task.taskId)]) {
    expect(observed.result).toEqual(projected);
    expect(observed.result).not.toHaveProperty('projectPath');
  }
});

it('coalesces concurrent reads of one task log cursor across consumers', async () => {
  const { client, fetch, task } = mekaClientFixture();
  fetch.mockResolvedValueOnce(Response.json({ data: {
    taskId: task.taskId, state: 'running', nextSeq: 4, entries: [], truncated: false,
  } }));
  const [one, two] = await Promise.all([client.getTaskLogs(task.taskId, 4), client.getTaskLogs(task.taskId, 4)]);
  expect(one).toEqual(two);
  expect(fetch).toHaveBeenCalledOnce();
});
