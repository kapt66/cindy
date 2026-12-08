import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  MEKA_HOST_SUBMIT_ACTION_CHANNEL, MEKA_HOST_SUBMIT_GET_CHANNEL, MEKA_HOST_SUBMIT_LOG_EVENT,
  MEKA_HOST_SUBMIT_OPEN_CHANNEL, MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL,
  MEKA_HOST_SUBMIT_UPDATED_EVENT, type MekaHostSubmitRunView,
} from '../../../shared/mekaHostSubmit.js';
import { registerMekaSubmitIpcHandlers, type MekaSubmitIpcPorts } from '../mekaSubmitIpc.js';

// Unit. Runs registered invoke handlers and transports their production event
// envelopes. Engine tests do not cover the IPC trust wall or frame delivery.
// Minimal counterexamples are an unknown patch key and a destroyed receiver.
const mekaSender = {} as IpcMainInvokeEvent;
const mekaOwner = { dataOwnerId: 'owner', ownerGeneration: 2 };
const mekaView: MekaHostSubmitRunView = {
  runId: 'run-test', sessionId: 'task', revision: 1, status: 'collecting', drilldown: 'none', ticket: null,
  ticketCandidates: [], targets: [], reviewers: [], reviewerCandidates: [], gitType: null, gitAllowedTypes: [],
  brief: '', summary: '', analysis: null, missingItems: [], canConfirm: false, executionLogs: [],
  failure: null, receipt: null, createdAt: 100, updatedAt: 100,
};

function mekaIpcHarness() {
  type Handler = Parameters<MekaSubmitIpcPorts['handle']>[1];
  const handlers = new Map<string, Handler>();
  const updated = vi.fn();
  const closed = vi.fn();
  const crashed = vi.fn();
  const window = (send: ReturnType<typeof vi.fn>, destroyed: boolean, webContentsDestroyed: boolean) =>
    ({ isDestroyed: () => destroyed, webContents: { isDestroyed: () => webContentsDestroyed, send } }) as unknown as BrowserWindow;
  const broadcastRemote = vi.fn();
  const ports: MekaSubmitIpcPorts = {
    handle: (channel, handler) => { handlers.set(channel, handler); },
    trusted: event => event === mekaSender, ownerStamp: () => mekaOwner, isCurrent: vi.fn(() => true),
    windows: () => [window(updated, false, false), window(closed, true, false), window(crashed, false, true)],
    broadcastRemote,
    service: {
      getSessionSnapshot: vi.fn(async () => ({ ok: true as const, run: mekaView })),
      listReceiptsForSession: vi.fn<MekaSubmitIpcPorts['service']['listReceiptsForSession']>(async () => []),
      openRun: vi.fn(async () => ({ ok: true as const, run: mekaView })),
      updateDraft: vi.fn(async () => ({ ok: true as const, run: mekaView })),
      subscribe: vi.fn(() => () => undefined),
    },
  };
  registerMekaSubmitIpcHandlers(ports);
  return { ports, updated, closed, crashed, broadcastRemote, emit: vi.mocked(ports.service.subscribe).mock.calls[0][0],
    invoke(channel: string, input: unknown, event = mekaSender) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error('IPC channel missing');
      return handler(event, input);
    } };
}

describe('Meka submit Main IPC', () => {
  it.each([
    [MEKA_HOST_SUBMIT_GET_CHANNEL, { sessionId: '../task' }],
    [MEKA_HOST_SUBMIT_OPEN_CHANNEL, { sessionId: 'task', analysis: { headline: 'h', note: 'n', hints: [], role: 'agent' } }],
    [MEKA_HOST_SUBMIT_ACTION_CHANNEL, { sessionId: 'task', runId: 'run-test', revision: -1, action: { type: 'cancel' } }],
    [MEKA_HOST_SUBMIT_ACTION_CHANNEL, { sessionId: 'task', runId: 'run-test', revision: 1, action: {
      type: 'set_scope', targetKey: 'p4:41', selectedPaths: ['/outside'] } }],
    [MEKA_HOST_SUBMIT_ACTION_CHANNEL, { sessionId: 'task', runId: 'run-test', revision: 1, action: {
      type: 'select_review', targetKey: 'p4:41', mode: 'append' } }],
    [MEKA_HOST_SUBMIT_ACTION_CHANNEL, { sessionId: 'task', runId: 'run-test', revision: 1, action: {
      type: 'confirm_execute', force: true } }],
  ])('rejects malformed input to %s without invoking the service', async (channel, input) => {
    const h = mekaIpcHarness();
    await expect(h.invoke(channel, input)).rejects.toThrow('[INVALID_PARAMS]');
    expect(h.ports.service.getSessionSnapshot).not.toHaveBeenCalled();
    expect(h.ports.service.openRun).not.toHaveBeenCalled();
    expect(h.ports.service.updateDraft).not.toHaveBeenCalled();
  });

  it('dispatches validated ownership and revision on all invoke channels and rejects stale or untrusted calls', async () => {
    const h = mekaIpcHarness();
    const input = { sessionId: 'task', ownerGeneration: 2, runId: 'run-test' };
    await h.invoke(MEKA_HOST_SUBMIT_GET_CHANNEL, input);
    await h.invoke(MEKA_HOST_SUBMIT_OPEN_CHANNEL, { sessionId: 'task', ownerGeneration: 2, jiraKey: 'GAME-7' });
    await h.invoke(MEKA_HOST_SUBMIT_ACTION_CHANNEL, { ...input, revision: 1, action: { type: 'confirm_execute' } });
    expect(h.ports.service.getSessionSnapshot).toHaveBeenCalledExactlyOnceWith('task', 'run-test');
    expect(h.ports.service.openRun).toHaveBeenCalledExactlyOnceWith('task', { jiraKey: 'GAME-7' });
    expect(h.ports.service.updateDraft).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-test', revision: 1, action: { type: 'confirm_execute' },
    }, 'task');
    await expect(h.invoke(MEKA_HOST_SUBMIT_GET_CHANNEL, input, {} as IpcMainInvokeEvent)).rejects.toThrow('[PERMISSION_DENIED]');
    await expect(h.invoke(MEKA_HOST_SUBMIT_GET_CHANNEL, { ...input, ownerGeneration: 1 })).rejects.toThrow('[PERMISSION_DENIED]');
  });

  // A request without the renderer's owner generation could otherwise cross
  // an account switch before the engine even sees the session ID.
  it.each([
    [MEKA_HOST_SUBMIT_GET_CHANNEL, { sessionId: 'task' }],
    [MEKA_HOST_SUBMIT_ACTION_CHANNEL, { sessionId: 'task', runId: 'run-test', revision: 1, action: { type: 'cancel' } }],
  ])('requires an explicit current owner stamp on %s', async (channel, input) => {
    const h = mekaIpcHarness();
    await expect(h.invoke(channel, input)).rejects.toThrow('[INVALID_PARAMS]');
    await expect(h.invoke(channel, { ...input, ownerGeneration: 0 })).rejects.toThrow('[INVALID_PARAMS]');
    await expect(h.invoke(channel, { ...input, ownerGeneration: 1 })).rejects.toThrow('[PERMISSION_DENIED]');
    expect(h.ports.service.getSessionSnapshot).not.toHaveBeenCalled();
    expect(h.ports.service.updateDraft).not.toHaveBeenCalled();
  });

  // The receipts invoke backs history on first open. Store tests cover the
  // rows, while these unit cases protect the renderer-facing reply and owner
  // boundary, including a read that completes during an account switch.
  it('returns persisted receipt views for the authorized task', async () => {
    const h = mekaIpcHarness();
    const persisted: MekaHostSubmitRunView = {
      ...mekaView, status: 'completed',
      receipt: { status: 'completed', jiraKey: 'GAME-7', jiraLabel: 'Game change', summary: '', reviewers: [],
        targets: [{ targetKey: 'p4:41', label: 'P4', status: 'completed', reviewId: 17 }] },
    };
    vi.mocked(h.ports.service.listReceiptsForSession).mockResolvedValueOnce([persisted]);
    await expect(h.invoke(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: 'task', ownerGeneration: 2 }))
      .resolves.toEqual({ ok: true, receipts: [persisted] });
    expect(h.ports.service.listReceiptsForSession).toHaveBeenCalledExactlyOnceWith('task');
  });

  it.each([
    { reason: 'missing owner generation', input: { sessionId: 'task' }, code: 'INVALID_PARAMS' },
    { reason: 'unsafe owner generation', input: { sessionId: 'task', ownerGeneration: Number.MAX_SAFE_INTEGER + 1 }, code: 'INVALID_PARAMS' },
    { reason: 'stale owner generation', input: { sessionId: 'task', ownerGeneration: 1 }, code: 'PERMISSION_DENIED' },
    { reason: 'untrusted sender', input: { sessionId: 'task', ownerGeneration: 2 },
      event: {} as IpcMainInvokeEvent, code: 'PERMISSION_DENIED' },
  ])('rejects a history request with $reason before reading', async ({ input, event, code }) => {
    const h = mekaIpcHarness();
    await expect(h.invoke(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, input, event)).resolves.toMatchObject({ ok: false, error: { code } });
    expect(h.ports.service.listReceiptsForSession).not.toHaveBeenCalled();
  });

  it('discards a receipt list if ownership changes during the read', async () => {
    const h = mekaIpcHarness();
    vi.mocked(h.ports.isCurrent).mockReturnValueOnce(true).mockReturnValue(false);
    vi.mocked(h.ports.service.listReceiptsForSession).mockResolvedValueOnce([mekaView]);
    await expect(h.invoke(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: 'task', ownerGeneration: 2 }))
      .resolves.toEqual({ ok: false, error: { code: 'PERMISSION_DENIED', message: '[PERMISSION_DENIED] 提交账号已变化' } });
    expect(h.ports.service.listReceiptsForSession).toHaveBeenCalledExactlyOnceWith('task');
  });

  it('returns a controlled error if the persisted receipt read fails', async () => {
    const h = mekaIpcHarness();
    vi.mocked(h.ports.service.listReceiptsForSession).mockRejectedValueOnce(new Error('private database detail'));
    await expect(h.invoke(MEKA_HOST_SUBMIT_RECEIPTS_CHANNEL, { sessionId: 'task', ownerGeneration: 2 }))
      .resolves.toEqual({ ok: false, error: { code: 'INTERNAL', message: '[INTERNAL] 提交请求无法完成' } });
  });

  it('stamps update and log events and skips destroyed or stale receivers', () => {
    const h = mekaIpcHarness();
    const line = { level: 'info' as const, text: 'started', at: 100 };
    h.emit({ type: 'updated', payload: { run: mekaView } });
    h.emit({ type: 'log', payload: { runId: 'run-test', sessionId: 'task', revision: 1, line } });
    expect(h.updated.mock.calls).toEqual([
      [MEKA_HOST_SUBMIT_UPDATED_EVENT, { run: mekaView, ownerStamp: mekaOwner }],
      [MEKA_HOST_SUBMIT_LOG_EVENT, { runId: 'run-test', sessionId: 'task', revision: 1, line, ownerStamp: mekaOwner }],
    ]);
    expect(h.closed).not.toHaveBeenCalled();
    expect(h.crashed).not.toHaveBeenCalled();
    vi.mocked(h.ports.isCurrent).mockReturnValue(false);
    h.emit({ type: 'updated', payload: { run: mekaView } });
    expect(h.updated).toHaveBeenCalledTimes(2);
  });

  it('serves projected read-only snapshots/receipts and strips host paths from remote pushes', async () => {
    const h = mekaIpcHarness();
    const withPaths: MekaHostSubmitRunView = {
      ...mekaView,
      targets: [{
        targetKey: 'p4:default', kind: 'p4', label: 'P4', destination: 'default',
        rootPath: 'C:/secret/host/workspace',
        files: [{ path: 'src/a.cs', absPath: 'C:/secret/host/workspace/src/a.cs', action: 'edit' }],
        selectedPaths: ['src/a.cs'], skipped: false, status: 'ready',
      }],
    };
    const syntheticRemoteEvent = { sender: undefined, frameId: -1, processId: -1 } as unknown as IpcMainInvokeEvent;
    vi.mocked(h.ports.service.getSessionSnapshot).mockResolvedValueOnce({ ok: true, run: withPaths });
    vi.mocked(h.ports.service.listReceiptsForSession).mockResolvedValueOnce([withPaths]);

    const getRes = await h.invoke(MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, { op: 'get', sessionId: 'task' }, syntheticRemoteEvent) as {
      ok: true; run: MekaHostSubmitRunView;
    };
    expect(getRes.ok).toBe(true);
    expect(getRes.run.targets[0]).not.toHaveProperty('rootPath');
    expect(getRes.run.targets[0]?.files[0]).not.toHaveProperty('absPath');
    expect(getRes.run.targets[0]?.files[0]?.path).toBe('src/a.cs');

    const receiptsRes = await h.invoke(MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, { op: 'receipts', sessionId: 'task' }, syntheticRemoteEvent) as {
      ok: true; receipts: MekaHostSubmitRunView[];
    };
    expect(receiptsRes.ok).toBe(true);
    expect(receiptsRes.receipts[0]?.targets[0]).not.toHaveProperty('rootPath');
    expect(receiptsRes.receipts[0]?.targets[0]?.files[0]).not.toHaveProperty('absPath');

    // Untrusted non-synthetic renderer frame and unknown ops fail closed.
    await expect(h.invoke(MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, { op: 'get', sessionId: 'task' }, { sender: {}, frameId: 2 } as unknown as IpcMainInvokeEvent))
      .rejects.toThrow('[PERMISSION_DENIED]');
    await expect(h.invoke(MEKA_HOST_SUBMIT_REMOTE_READ_CHANNEL, { op: 'confirm_execute', sessionId: 'task' }, syntheticRemoteEvent))
      .rejects.toThrow('[INVALID_PARAMS]');

    // Remote push carries top-level sessionId and strips host paths.
    h.emit({ type: 'updated', payload: { run: withPaths } });
    expect(h.broadcastRemote).toHaveBeenCalledWith(MEKA_HOST_SUBMIT_UPDATED_EVENT, {
      sessionId: 'task',
      run: expect.objectContaining({
        sessionId: 'task',
        targets: [expect.objectContaining({
          targetKey: 'p4:default',
          files: [{ path: 'src/a.cs', action: 'edit' }],
        })],
      }),
    });
    const pushedRun = (h.broadcastRemote.mock.calls[0]?.[1] as { run: MekaHostSubmitRunView }).run;
    expect(pushedRun.targets[0]).not.toHaveProperty('rootPath');
  });
});
