import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>(),
  windows: [] as Array<Record<string, unknown>>,
  contents: new Map<number, Record<string, unknown>>(),
  admin: {
    streamStart: vi.fn(),
    streamStop: vi.fn(),
  },
  mekaWorkspaceVcs: vi.fn(),
  mekaWorkspaceServerLogs: vi.fn(),
  mekaOwnerGeneration: 2,
  mekaLogInvalidations: new Set<() => void>(),
  assertTrustedAppRendererEvent: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload: unknown) => Promise<unknown>) => {
      host.handlers.set(channel, handler);
    },
  },
  shell: { openExternal: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => host.windows,
    fromWebContents: (contents: Record<string, unknown>) => contents['window'] ?? null,
  },
  webContents: {
    fromId: (id: number) => host.contents.get(id) ?? null,
  },
}));

vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: host.assertTrustedAppRendererEvent,
  isTrustedAppRendererWindow: (win: Record<string, unknown>) => win['trusted'] !== false,
}));

vi.mock('../adminRuntime.js', () => ({
  getPsbWorkspaceAdminService: () => host.admin,
  disposePsbWorkspaceAdminService: () => {},
  PSB_ADMIN_RECENT_WORKSPACE_FILE: 'psb-remote-workspace-admin.json',
}));

vi.mock('../../maker-host/psb-workspace-session-release.js', () => ({
  listPendingWorkspaceReleases: () => [],
  onPendingWorkspaceReleasesChanged: () => () => {},
  releasePsbWorkspaceForSession: vi.fn(),
  retryPendingWorkspaceReleases: vi.fn(),
}));
vi.mock('../streamCaptureRuntime.js', () => ({ updatePsbStreamCapture: () => {} }));
vi.mock('../../appSessionState.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../appSessionState.js')>(),
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: 'owner', ownerGeneration: host.mekaOwnerGeneration }),
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: (listener: () => void) => {
    host.mekaLogInvalidations.add(listener);
    return () => host.mekaLogInvalidations.delete(listener);
  },
}));
vi.mock('../index.js', () => ({ getPsbRemoteService: () => ({
  mekaWorkspaceVcs: host.mekaWorkspaceVcs,
  mekaWorkspaceServerLogs: host.mekaWorkspaceServerLogs,
}) }));

import { MEKA_WORKSPACE_VCS_CHANNEL } from '../../../shared/meka-workspace-vcs';
import { PSB_ADMIN_CHANNELS } from '../../../shared/psb-workspace-admin';
import type { PsbWorkspaceAdminStreamStatus } from '../../../shared/psb-workspace-admin';
import type { PsbStreamEvent } from '../../../shared/psb-remote-workspace';
import { registerPsbRemoteIpc } from '../ipc';
import { PsbClientError } from '../psbClient';
import { broadcastPsbAdminStreamEvent } from '../push';

const STREAM_STATUS: PsbWorkspaceAdminStreamStatus = {
  capability: true,
  active: false,
  width: 1920,
  height: 1080,
  fps: 30,
  encoder: 'h264',
  lastErrorZh: null,
  desktopSession: 'running',
  reasonCode: null,
};

const destroyedSenders = new Set<number>();

function addWindow(id: number): {
  readonly sent: Array<{ channel: string; payload: unknown }>;
} {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const contents: Record<string, unknown> = {
    id,
    isDestroyed: () => false,
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload });
    },
  };
  const win: Record<string, unknown> = { trusted: true, webContents: contents };
  contents['window'] = win;
  host.contents.set(id, contents);
  host.windows.push(win);
  return { sent };
}

function invokeEvent(id: number): Record<string, unknown> {
  return { sender: { id, once: () => {}, removeListener: () => {}, isDestroyed: () => destroyedSenders.has(id) } };
}

function markSenderDestroyed(id: number): void {
  destroyedSenders.add(id);
}

function handler(channel: string): (event: unknown, payload: unknown) => Promise<unknown> {
  const entry = host.handlers.get(channel);
  if (!entry) throw new Error(`IPC handler not registered: ${channel}`);
  return entry;
}

async function startStream(ownerId: number, workspaceId: string): Promise<unknown> {
  return handler(PSB_ADMIN_CHANNELS.STREAM_START)(invokeEvent(ownerId), { workspaceId });
}

async function stopStream(ownerId: number, workspaceId: string): Promise<unknown> {
  return handler(PSB_ADMIN_CHANNELS.STREAM_STOP)(invokeEvent(ownerId), { workspaceId });
}

beforeEach(() => {
  host.handlers.clear();
  host.windows.length = 0;
  host.contents.clear();
  destroyedSenders.clear();
  host.admin.streamStart.mockReset();
  host.admin.streamStop.mockReset();
  host.mekaWorkspaceVcs.mockReset();
  host.mekaWorkspaceServerLogs.mockReset();
  host.mekaOwnerGeneration = 2;
  host.mekaLogInvalidations.clear();
  host.assertTrustedAppRendererEvent.mockReset();
  host.admin.streamStop.mockResolvedValue(undefined);
  host.admin.streamStart.mockImplementation(async (workspaceId: string) => ({
    status: STREAM_STATUS,
    workspaceId,
    viewerSessionId: `viewer-${workspaceId}`,
  }));
  registerPsbRemoteIpc();
});

it('only forwards server log reads from a trusted sender with a workspace id and service name', async () => {
  const invoke = handler(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS);
  const event = invokeEvent(501);
  const input = { workspaceId: 'ws', service: 'zagent', ownerGeneration: 2 };
  host.assertTrustedAppRendererEvent.mockImplementationOnce(() => { throw new Error('Untrusted sender'); });
  await expect(invoke(event, input)).rejects.toThrow('Untrusted sender');
  for (const invalid of [{ workspaceId: 'ws' }, { ...input, ownerGeneration: 0 },
    { ...input, path: '/logs/zagent.log' }, { ...input, service: '../zagent' }, { ...input, workspaceId: 'other/ws' }]) {
    await expect(invoke(event, invalid)).rejects.toThrow('INVALID_PARAMS');
  }
  await expect(invoke(event, { ...input, ownerGeneration: 1 })).rejects.toThrow('PRECONDITION_FAILED');
  expect(host.mekaWorkspaceServerLogs).not.toHaveBeenCalled();
  const result = { kind: 'ready', services: ['zagent'], selected: { service: 'zagent', lines: ['line'], state: 'ready', truncated: false } };
  host.mekaWorkspaceServerLogs.mockResolvedValue(result);
  await expect(invoke(event, input)).resolves.toEqual(result);
  expect(host.mekaWorkspaceServerLogs).toHaveBeenCalledExactlyOnceWith(input, expect.any(AbortSignal));
});

it('cancels only the matching window request and aborts all remaining old-owner requests on invalidation', async () => {
  const mekaRead = handler(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS);
  const mekaCancel = handler(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS_CANCEL);
  host.mekaWorkspaceServerLogs.mockImplementation((_input, signal: AbortSignal) =>
    new Promise(resolve => signal.addEventListener('abort', () => resolve({ kind: 'failed', reason: 'auth' }), { once: true })));
  const mekaInput = { workspaceId: 'ws', ownerGeneration: 2 };
  const mekaFirst = mekaRead(invokeEvent(501), { ...mekaInput, mekaRequestId: 'first' });
  const mekaOther = mekaRead(invokeEvent(502), { ...mekaInput, mekaRequestId: 'other' });
  const [mekaFirstSignal, mekaOtherSignal] = host.mekaWorkspaceServerLogs.mock.calls.map(([, signal]) => signal as AbortSignal);
  await mekaCancel(invokeEvent(502), 'first');
  expect(mekaFirstSignal.aborted).toBe(false);
  const mekaReplacement = mekaRead(invokeEvent(501), { ...mekaInput, mekaRequestId: 'replacement' });
  const mekaReplacementSignal = host.mekaWorkspaceServerLogs.mock.lastCall?.[1] as AbortSignal;
  expect(mekaFirstSignal.aborted).toBe(true);
  await mekaCancel(invokeEvent(501), 'first');
  expect(mekaReplacementSignal.aborted).toBe(false);
  await mekaCancel(invokeEvent(501), 'replacement');
  expect(mekaReplacementSignal.aborted).toBe(true);
  expect(mekaOtherSignal.aborted).toBe(false);
  host.mekaOwnerGeneration++;
  for (const mekaInvalidate of host.mekaLogInvalidations) mekaInvalidate();
  expect(mekaOtherSignal.aborted).toBe(true);
  await Promise.all([mekaFirst, mekaOther, mekaReplacement]);
  expect(host.mekaLogInvalidations.size).toBe(0);
});

it('routes a typed one-file Meka preview without accepting raw proof or execution fields on IPC', async () => {
  const invoke = handler(MEKA_WORKSPACE_VCS_CHANNEL);
  const event = invokeEvent(501);
  const preview = { workspaceId: 'ws', repositoryId: 'git:.', managed: true, action: 'prepareRevert',
    snapshot: { scannedAt: '2026-12-03T00:00:00Z', changes: [{ path: 'src/file.txt', kind: 'file', action: 'modified' }] } };
  const proofId = 'meka-managed-00000000-0000-4000-8000-000000000000';
  for (const invalid of [{ ...preview, proofId }, { ...preview, managed: false },
    { workspaceId: 'ws', action: 'prepareVcsExecution', intent: { action: 'restore-file', repositoryId: 'git:.', proofId,
      relativePath: 'src/other.txt' } }, { ...preview, action: 'revert', managed: undefined, proofId }]) {
    await expect(invoke(event, invalid)).rejects.toThrow();
  }
  expect(host.mekaWorkspaceVcs).not.toHaveBeenCalled();
  host.mekaWorkspaceVcs.mockResolvedValueOnce({ kind: 'prepared', proofId });
  await expect(invoke(event, preview)).resolves.toEqual({ kind: 'prepared', proofId });
  expect(host.mekaWorkspaceVcs).toHaveBeenCalledExactlyOnceWith(preview);
});

it('routes strict batch intents through the trusted Meka IPC without accepting targets or server tokens', async () => {
  const invoke = handler(MEKA_WORKSPACE_VCS_CHANNEL);
  const event = invokeEvent(502);
  const pull = { workspaceId: 'ws', action: 'prepareVcsExecution', intent: { action: 'pull-all' } };
  const reset = { ...pull, intent: { action: 'reset-all' } };
  for (const invalid of [
    { ...pull, repositoryId: 'git:.' },
    { ...reset, intent: { ...reset.intent, files: ['src/private.txt'] } },
    { workspaceId: 'ws', action: 'submitVcsExecution', confirmationToken: 'p'.repeat(43) },
  ]) await expect(invoke(event, invalid)).rejects.toThrow();
  expect(host.mekaWorkspaceVcs).not.toHaveBeenCalled();
  host.mekaWorkspaceVcs.mockResolvedValue({ kind: 'unavailable' });
  await expect(invoke(event, pull)).resolves.toEqual({ kind: 'unavailable' });
  await expect(invoke(event, reset)).resolves.toEqual({ kind: 'unavailable' });
  expect(host.mekaWorkspaceVcs.mock.calls).toEqual([[pull], [reset]]);
});

describe('管理页串流多窗口 owner 账本（真实 IPC handler）', () => {
  it('projects a prerequisite rejection to the existing IPC code without raw text or affecting another viewer', async () => {
    const workspaceId = 'ws-prerequisite';
    const viewer = addWindow(1);
    const rejected = addWindow(2);
    await startStream(1, workspaceId);
    host.admin.streamStart.mockRejectedValueOnce(new PsbClientError({
      code: 'UNITY_VERSION_UNSET',
      messageKey: 'remoteWorkspace.admin.streamUnityVersionUnset',
      message: '/private/settings',
    }, 409));
    const error = await startStream(2, workspaceId).catch((cause: Error) => cause);
    expect(error).toMatchObject({ message: expect.stringContaining('[PSB_UNITY_VERSION_UNSET]') });
    expect(String(error)).not.toContain('/private/settings');
    host.admin.streamStart.mockRejectedValueOnce(new Error('/private/settings'));
    const unknown = await startStream(2, workspaceId).catch((cause: Error) => cause);
    expect(unknown).toMatchObject({ message: expect.stringContaining('[INTERNAL]') });
    expect(String(unknown)).not.toContain('/private/settings');
    broadcastPsbAdminStreamEvent({
      type: 'frame',
      sessionId: `viewer-${workspaceId}`,
      payload: new ArrayBuffer(4),
    });
    expect(viewer.sent).toHaveLength(1);
    expect(rejected.sent).toHaveLength(0);
    expect(host.admin.streamStop).not.toHaveBeenCalled();
  });

  it('A、B 两个窗口看同一工作区：A 停止只减计数，最后离开的 B 才真的停流', async () => {
    const workspaceId = 'ws-multi-1';
    const viewerSessionId = `viewer-${workspaceId}`;
    const a = addWindow(1);
    const b = addWindow(2);
    const onlooker = addWindow(3);
    await startStream(1, workspaceId);
    await startStream(2, workspaceId);

    broadcastPsbAdminStreamEvent({
      type: 'frame',
      sessionId: viewerSessionId,
      payload: new ArrayBuffer(4),
    });
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(1);
    expect(onlooker.sent).toHaveLength(0);

    await stopStream(1, workspaceId);
    expect(host.admin.streamStop).not.toHaveBeenCalled();
    a.sent.length = 0;
    b.sent.length = 0;
    broadcastPsbAdminStreamEvent({
      type: 'frame',
      sessionId: viewerSessionId,
      payload: new ArrayBuffer(4),
    });
    expect(a.sent).toHaveLength(0);
    expect(b.sent).toHaveLength(1);

    await stopStream(2, workspaceId);
    expect(host.admin.streamStop).toHaveBeenCalledTimes(1);
    expect(host.admin.streamStop).toHaveBeenCalledWith(workspaceId, { localSessionId: null });
  });

  it('启动还在路上时收到停止（starting 相位卸载）：不登记 owner，启动落定后把流收掉', async () => {
    const workspaceId = 'ws-multi-2';
    const viewerSessionId = `viewer-${workspaceId}`;
    const window = addWindow(1);
    const onlooker = addWindow(2);
    let resolveStart: ((value: unknown) => void) | null = null;
    host.admin.streamStart.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );

    const starting = startStream(1, workspaceId);
    await stopStream(1, workspaceId);

    resolveStart!({ status: STREAM_STATUS, workspaceId, viewerSessionId });
    await starting;

    expect(host.admin.streamStop).toHaveBeenCalled();
    broadcastPsbAdminStreamEvent({
      type: 'closed',
      sessionId: viewerSessionId,
      reason: 'client-stopped',
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    });
    expect(window.sent).toHaveLength(0);
    expect(onlooker.sent).toHaveLength(0);

    host.admin.streamStart.mockImplementation(async () => ({
      status: STREAM_STATUS,
      workspaceId,
      viewerSessionId,
    }));
    await startStream(1, workspaceId);
    broadcastPsbAdminStreamEvent({
      type: 'frame',
      sessionId: viewerSessionId,
      payload: new ArrayBuffer(4),
    });
    expect(window.sent).toHaveLength(1);
    expect(onlooker.sent).toHaveLength(0);
    await stopStream(1, workspaceId);
  });

  it('窗口在启动在途被销毁：落定后不登记 owner，并按「没有观看者」停流', async () => {
    const workspaceId = 'ws-destroyed-in-flight';
    const viewerSessionId = `viewer-${workspaceId}`;
    const window = addWindow(1);
    let resolveStart: ((value: unknown) => void) | null = null;
    host.admin.streamStart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );

    const starting = startStream(1, workspaceId);
    markSenderDestroyed(1);
    resolveStart!({ status: STREAM_STATUS, workspaceId, viewerSessionId });
    await starting;

    expect(host.admin.streamStop).toHaveBeenCalledTimes(1);
    expect(host.admin.streamStop).toHaveBeenCalledWith(workspaceId, { localSessionId: null });
    broadcastPsbAdminStreamEvent({
      type: 'closed',
      sessionId: viewerSessionId,
      reason: 'client-stopped',
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    });
    expect(window.sent).toHaveLength(0);

    addWindow(2);
    await startStream(2, workspaceId);
    await stopStream(2, workspaceId);
    expect(host.admin.streamStop).toHaveBeenCalledTimes(2);
  });
});

describe('管理页串流主动关闭的定向投递（push.ts）', () => {
  function closedEvent(
    reason: string,
    sessionId: string,
  ): Extract<PsbStreamEvent, { type: 'closed' }> {
    return {
      type: 'closed',
      sessionId,
      reason,
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    };
  }

  it('本端主动关闭只发给该连接的 owner；没有 owner 时发给任何人都不对', async () => {
    const workspaceId = 'ws-multi-3';
    const viewerSessionId = `viewer-${workspaceId}`;
    const a = addWindow(1);
    const b = addWindow(2);
    const onlooker = addWindow(3);
    await startStream(1, workspaceId);
    await startStream(2, workspaceId);

    broadcastPsbAdminStreamEvent(closedEvent('client-stopped', viewerSessionId));
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(1);
    expect(onlooker.sent).toHaveLength(0);
    expect(a.sent[0]?.channel).toBe(PSB_ADMIN_CHANNELS.STREAM_EVENT);

    await stopStream(1, workspaceId);
    await stopStream(2, workspaceId);
    a.sent.length = 0;
    b.sent.length = 0;
    broadcastPsbAdminStreamEvent(closedEvent('client-stopped', viewerSessionId));
    expect(a.sent).toHaveLength(0);
    expect(b.sent).toHaveLength(0);
    expect(onlooker.sent).toHaveLength(0);
  });

  it('远端关闭（未就绪 / 会话结束）仍然广播：每个展示该工作区的窗口都要收敛状态', () => {
    const a = addWindow(1);
    const onlooker = addWindow(2);

    broadcastPsbAdminStreamEvent(closedEvent('not-ready', 'viewer-someone-else'));

    expect(a.sent).toHaveLength(1);
    expect(onlooker.sent).toHaveLength(1);
  });

  it('帧仍然只发给该连接的 owner（定向投递的既有语义不变）', async () => {
    const workspaceId = 'ws-multi-4';
    const viewerSessionId = `viewer-${workspaceId}`;
    const owner = addWindow(1);
    const onlooker = addWindow(2);
    await startStream(1, workspaceId);

    broadcastPsbAdminStreamEvent({
      type: 'frame',
      sessionId: viewerSessionId,
      payload: new ArrayBuffer(4),
    });

    expect(owner.sent).toHaveLength(1);
    expect(onlooker.sent).toHaveLength(0);

    await stopStream(1, workspaceId);
  });
});
