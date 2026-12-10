import path from 'node:path';
import { sharedTaskHostPeer } from '@cindy/device-link';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MCP_APPS_INVOKE } from '../../../shared/mcpApps.js';
import { SHARED_MEKA_REVIEW_PROXY_OP } from '../../mcp-apps/sharedMekaReview.js';
import { createReviewService, invokeMekaReviewService, registerMekaReviewSubmitIpc } from '../mekaReviewSubmitIpc.js';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>>(),
  assertTrusted: vi.fn(), showSaveDialog: vi.fn(), writeFile: vi.fn(), remoteInvoke: vi.fn(),
  access: vi.fn(), getLogTail: vi.fn(), requestSnapshot: vi.fn(), setDiagnosticsCollector: vi.fn(), owner: { userId: 'owner' },
  auth: vi.fn(), readOrigin: vi.fn(), capability: vi.fn(), workspaces: vi.fn(), scan: vi.fn(),
}));

vi.mock('electron', () => ({ app: { getVersion: () => '1.2.3' }, BrowserWindow: { fromWebContents: () => null },
  dialog: { showSaveDialog: mocks.showSaveDialog }, ipcMain: { handle: (channel: string, fn: never) => mocks.handlers.set(channel, fn) } }));
vi.mock('node:fs/promises', async importOriginal => ({ ...(await importOriginal<typeof import('node:fs/promises')>()), writeFile: mocks.writeFile }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: mocks.assertTrusted }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: true }) }));
vi.mock('../../authManager.js', () => ({ getAuthState: mocks.auth }));
vi.mock('../../appSessionState.js', () => ({ getActiveAppSession: () => ({ dataOwnerId: 'owner', generation: 1 }),
  isAppSessionBoundaryPending: () => false, ownerScopedUserDataPath: () => '/owner' }));
vi.mock('../../cindy-brain/index.js', () => ({
  createMekaReviewWorkspaceHost: (current: () => boolean) => ({ current, cli: async () => undefined, readOrigin: mocks.readOrigin }),
  getGhostManager: () => ({ list: () => [] }), getGhostNodeRuntimeBroker: () => ({ getDiagnosticsSnapshot: () => null }),
  getGhostRuntimeStates: () => ({}), getConnectionTokenProvider: () => ({ getToken: async () => 'test-token' }),
  notifyMekaWorkspaceReviewSubmitted: vi.fn(), readMekaWorkspaceReviewCapability: mocks.capability,
  requestMekaWorkspaceDiagnosticsSnapshot: mocks.requestSnapshot,
  setMekaReviewDiagnosticsCollector: mocks.setDiagnosticsCollector,
}));
vi.mock('../../cindy-brain/mekaP4HostRoute.js', () => ({ collectCandidateWorkspaces: mocks.workspaces,
  scanCandidateChanges: mocks.scan, readCandidateP4FileDiff: vi.fn() }));
vi.mock('../../device-link/index.js', () => ({ getRemoteLinkCloseEpoch: () => 1, remoteInvoke: mocks.remoteInvoke,
  getDeviceLinkStatus: () => 'online', getPeerControlState: () => ({ online: true, available: true, disabled: false }) }));
vi.mock('../../diagnostics/hostDiagnosticsCore.js', () => ({ readHostMainLogTail: mocks.getLogTail,
  readPluginRuntimeDiagnostics: async () => ({ plugins: [] }) }));
vi.mock('../../discussion/discussionIpc.js', () => ({ readSessionCollabAccessMode: mocks.access }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => mocks.owner }));
vi.mock('../../localDb/latestMessageText.js', () => ({ regenerateTitleMaterial: vi.fn() }));
vi.mock('../../localDb/ipc/mekaProjects.js', () => ({ getMekaProjectById: vi.fn() }));
vi.mock('../../maker-host/auxiliary-title-one-shot.js', () => ({ requestAuxiliaryText: vi.fn() }));
vi.mock('../../maker-host/index.js', () => ({ getMakerIfReady: vi.fn() }));
vi.mock('../../maker-host/model-route-guard-live.js', () => ({ isAgentOneShotRouteDisabled: vi.fn() }));
vi.mock('../../remote-workspace/index.js', () => ({ getPsbRemoteService: vi.fn() }));
vi.mock('../../mcp-integrations/plugin-app-registry.js', () => ({ readPluginHostUi: vi.fn() }));
vi.mock('../../utility-model/oneShotCandidates.js', () => ({ agentSupportsOneShot: vi.fn() }));

const deviceId = sharedTaskHostPeer('shared-task-1', 'host-device');
const sender = { isDestroyed: () => false, once: vi.fn(), removeListener: vi.fn() };
const event = { sender } as unknown as IpcMainInvokeEvent;
const invoke = (action: string, data?: unknown) => mocks.handlers.get('meka-review-submit:' + action)!(event, data);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.handlers.clear();
  mocks.access.mockReturnValue('free');
  mocks.auth.mockReturnValue({ isAuthenticated: false });
  mocks.readOrigin.mockResolvedValue(null);
  mocks.requestSnapshot.mockResolvedValue(null);
  mocks.getLogTail.mockResolvedValue({ ok: true, entries: [{ msg: 'Bearer fixture-secret' }], truncated: false });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: 'fixture' })));
  registerMekaReviewSubmitIpc();
});
afterEach(() => vi.unstubAllGlobals());

it('guards single-repo scans and proxies valid requests through the shared session', async () => {
  const input = { sessionId: 'shared-session', targetType: 'local_p4', repoKey: 'p4:SAGA', targetKey: 'opaque', mode: 'reconcile' };
  mocks.assertTrusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
  await expect(invoke('scan-repo', input)).rejects.toThrow('untrusted');
  await expect(invoke('scan-repo', { ...input, mode: 'deep' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  const response = { candidate: { targetKey: 'opaque' } };
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: response });
  await expect(invoke('scan-repo', { ...input, deviceId })).resolves.toEqual(response);
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, ['shared-session', {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'scan-repo', input: { ...input, requestId: expect.any(String) },
  }], expect.anything());
});

it('registers trusted diagnostics, validates run identifiers, and collects with no request payload', async () => {
  expect(mocks.setDiagnosticsCollector).toHaveBeenCalledOnce();
  mocks.assertTrusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
  await expect(invoke('diagnose')).rejects.toThrow('untrusted');
  await expect(invoke('diagnose', { runId: '..' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('diagnose')).resolves.toMatchObject({ schemaVersion: 1, scope: 'local', sections: {
    environment: { status: 'ok', data: { psb: { reachable: true } } },
  } });
  expect(mocks.requestSnapshot).toHaveBeenCalledOnce();
});

it('returns the fast diagnostic snapshot while a capability probe and PSB resolution are still pending', async () => {
  vi.useFakeTimers();
  try {
    const sessionId = 'session-fast';
    const canonicalDir = '/workspace/game';
    mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner',
      user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
    mocks.readOrigin.mockResolvedValue({});
    mocks.capability.mockImplementation(() => new Promise(() => {}));
    mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, localCandidates: [
      { canonicalDir, sourceKind: 'main_session', sessionId, sourceSessionIds: [sessionId] },
    ], linkedRemoteWorkspaces: [] });
    mocks.scan.mockResolvedValue({ originSessionId: sessionId, results: [{ directory: canonicalDir, hasChanges: false, files: [] }] });
    vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => String(url).includes('/api/auto-review/candidates/resolve')
      ? new Promise<Response>(() => {}) : Response.json({ version: 'fixture' })));

    const pending = invoke('diagnose', { sessionId, jiraKey: 'SAGA-101' });
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(pending).resolves.toMatchObject({ timedOut: false, sections: { sessionAndRepos: { status: 'partial', data: {
      eligible: true, candidates: [expect.objectContaining({ repoKind: 'p4' })],
      warnings: ['[psb_resolve] PSB 仓库查询超时，请重试。'],
    } }, recentEvents: { data: expect.arrayContaining([
      expect.objectContaining({ action: 'collect_workspaces', ok: true }),
      expect.objectContaining({ action: 'p4_scan', ok: true }),
      expect.objectContaining({ action: 'psb_resolve', timedOut: true }),
    ]) } } });
    expect(mocks.scan).toHaveBeenCalledWith(expect.anything(), sessionId, [canonicalDir], expect.any(Function),
      expect.any(Function), expect.any(Function), expect.any(AbortSignal), true, { mode: 'fast', forceRefresh: false });
  } finally { vi.useRealTimers(); }
});

it('requires free-mode authority, keys the host report to the shared task, and appends redacted guest diagnostics', async () => {
  const hostService = createReviewService(() => true);
  mocks.access.mockReturnValueOnce('exclusive');
  await expect(invokeMekaReviewService(hostService, 'diagnose', { sessionId: 'shared-session' }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  const hostReport = await invokeMekaReviewService(hostService, 'diagnose', { sessionId: 'shared-session', includeLogs: true });
  expect(hostReport).toMatchObject({ scope: 'shared_guest', sections: { hostLogs: { status: 'skipped', data: null } } });
  expect(mocks.requestSnapshot).not.toHaveBeenCalled();
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: hostReport });
  const result = await invoke('diagnose', { sessionId: 'shared-session', deviceId, runId: 'unrelated-run', includeLogs: true });
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, ['shared-session', {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'diagnose', input: { sessionId: 'shared-session' },
  }], expect.objectContaining({ noResultCache: true }));
  expect(result).toMatchObject({ scope: 'shared_guest', sections: { guestLocal: {
    status: 'ok', data: { connected: true, deviceLinkStatus: 'online', diagnosticLines: ['<redacted:authorization>'] },
  } } });
  expect(JSON.stringify(result)).not.toContain('fixture-secret');
});

it('keeps guest-side connectivity evidence when the host link fails', async () => {
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'LINK_NOT_OPEN', message: 'Disconnected' } });
  await expect(invoke('diagnose', { sessionId: 'shared-session', deviceId })).resolves.toMatchObject({
    scope: 'shared_guest', sections: { guestLocal: { status: 'partial', data: { connected: false, errorCode: 'MEKA_REVIEW_NODE_OFFLINE' } } },
  });
});

it('writes only to the native dialog selection and handles cancellation without writing', async () => {
  const picked = path.resolve('diagnostics.json');
  mocks.showSaveDialog.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: picked });
  const input = { format: 'json', content: '{}', suggestedFileName: '../outside.json' };
  await expect(invoke('save-diagnostics', input)).resolves.toEqual({ saved: false, cancelled: true });
  expect(mocks.writeFile).not.toHaveBeenCalled();
  await expect(invoke('save-diagnostics', input)).resolves.toEqual({ saved: true });
  expect(mocks.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'meka-review-diagnostics.json' }));
  expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith(picked, '{}', 'utf8');
});
