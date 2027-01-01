import { unwrapSubmitIpcResult } from '../../../shared/meka-submit-error.js';
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from 'vitest';
import { MCP_APPS_INVOKE } from '../../../shared/mcpApps.js';
import { maxSelectedFilesForTarget, MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH, MEKA_REVIEW_OWNER_APPROVAL_ERROR_CODES,
  type MekaReviewJiraIssue, type MekaReviewReviewerOption } from '../../../shared/meka-review-submit.js';
import type { AuxiliaryToolRoute, UtilityTextDispatchRoute } from '../../utility-model/oneShotCandidatesCore.js';
import { MCPR_CAPABILITY_CONTRACT_VERSION, type McprCallRequest } from '../../../shared/mcpr-plugin-capability.js';
import { SHARED_MEKA_REVIEW_PROXY_OP } from '../../mcp-apps/sharedMekaReview.js';
import { listMekaReviewEvents } from '../mekaReviewEventRing.js';
import { createMekaVcsMcpServer, type MekaVcsMcpPorts } from '../../mcp-integrations/mekaVcsMcpCore.js';
import { bindMekaAutoReviewWorkspace } from '../mekaAutoReviewWorkspaceBinding.js';
import { createReviewService, invokeMekaReviewService, registerMekaReviewSubmitIpc, setAutoReviewDiagnosticsSnapshotProvider } from '../mekaReviewSubmitIpc.js';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, raw: unknown) => Promise<unknown>>(),
  appOnce: vi.fn(), abortP4: vi.fn(), assertTrusted: vi.fn(), showSaveDialog: vi.fn(), writeFile: vi.fn(), remoteInvoke: vi.fn(),
  access: vi.fn(), getLogTail: vi.fn(), requestSnapshot: vi.fn(), setDiagnosticsCollector: vi.fn(), owner: { userId: 'owner', client: { drizzle: {} } },
  auth: vi.fn(), readOrigin: vi.fn(), capability: vi.fn(), publishP4: vi.fn(), workspaces: vi.fn(), scan: vi.fn(), remoteService: vi.fn(),
  invalidateP4Review: vi.fn(), swarmReviewState: vi.fn(),
  backend: vi.fn(), routerCapability: vi.fn(), routerBindings: vi.fn(), routerInstances: vi.fn(), ghosts: vi.fn(), receipt: vi.fn(), available: vi.fn(), config: vi.fn(),
  runtimeStates: vi.fn(), eventSource: vi.fn(),
  querySessions: vi.fn(), sessionSummary: vi.fn(), explicit: vi.fn(), utility: vi.fn(), ownerSnapshot: vi.fn(),
  requestApproval: vi.fn(), respondApproval: vi.fn(), unshelveP4: vi.fn(),
  confirmGit: vi.fn(), pickInfo: vi.fn(), notifySubmitted: vi.fn(),
  gitlabHosts: vi.fn(), gitlabToken: vi.fn(), mcprStatus: vi.fn(),
  reviewWarn: vi.fn(), connectionToken: vi.fn(), invalidateConnectionToken: vi.fn(),
  setNativePorts: vi.fn<(ports: MekaVcsMcpPorts | null) => void>(),
  invalidators: new Set<() => void>(),
  readReviewUsers: vi.fn(), readUnopenedAdds: vi.fn(), p4Exec: vi.fn(),
  tunnelExec: vi.fn(), ensureDevPlugins: vi.fn(), getSession: vi.fn(),
}));

vi.mock('electron', () => ({ app: { once: mocks.appOnce, getVersion: () => '1.2.3' }, BrowserWindow: { fromWebContents: () => null },
  dialog: { showSaveDialog: mocks.showSaveDialog }, ipcMain: { handle: (channel: string, fn: never) => mocks.handlers.set(channel, fn) } }));
vi.mock('node:fs/promises', async importOriginal => ({ ...(await importOriginal<typeof import('node:fs/promises')>()), writeFile: mocks.writeFile }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: mocks.assertTrusted }));
vi.mock('../../deepLink.js', () => ({ getDeepLinkMainWindow: () => null }));
vi.mock('../mekaReviewOwnerApproval.js', () => ({ createDesktopMekaReviewOwnerApprovalGate: () => ({
  request: mocks.requestApproval, respond: mocks.respondApproval,
}) }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: true }) }));
vi.mock('../../authManager.js', () => ({ getAuthState: mocks.auth }));
vi.mock('../../appSessionState.js', () => ({ getActiveAppSession: () => ({ dataOwnerId: 'owner', generation: 1 }),
  onAppSessionInvalidated: (listener: () => void) => { mocks.invalidators.add(listener); return () => { mocks.invalidators.delete(listener); }; },
  isAppSessionBoundaryPending: () => false, ownerScopedUserDataPath: () => '/owner', activeOwnerScopeKey: () => 'owner:1' }));
vi.mock('../../cindy-brain/index.js', () => ({
  beginMekaReviewMergePreview: vi.fn(() => null),
  ensureMekaDevPluginsReady: mocks.ensureDevPlugins,
  getMekaReviewFileDiffTarget: vi.fn(() => null),
  createMekaReviewWorkspaceHost: (current: () => boolean) => ({ current, cli: async () => undefined, readOrigin: mocks.readOrigin, deviceId: () => 'host-device' }),
  getGhostManager: () => ({ list: mocks.ghosts, readApprovedInstallReceipt: mocks.receipt }),
  isGhostAvailableForActiveSession: mocks.available, getGhostNodeRuntimeBroker: () => ({ getDiagnosticsSnapshot: () => null }),
  getGhostRuntimeStates: mocks.runtimeStates, getConnectionTokenProvider: () => ({
    getToken: mocks.connectionToken, invalidate: mocks.invalidateConnectionToken,
  }),
  notifyMekaWorkspaceReviewSubmitted: mocks.notifySubmitted, readMekaWorkspaceReviewCapability: mocks.capability,
  requestDesktopMekaReviewActionConfirm: mocks.confirmGit,
  hasDesktopMekaReviewWindow: () => true, pickDesktopMekaReviewInfo: mocks.pickInfo,
  requestMekaWorkspaceDiagnosticsSnapshot: mocks.requestSnapshot,
  setMekaReviewDiagnosticsCollector: mocks.setDiagnosticsCollector,
  listMekaGitlabCredentialHosts: mocks.gitlabHosts,
  resolveMekaGitlabToken: mocks.gitlabToken,
}));
vi.mock('../../git-context/glabCliTokenSource.js', () => ({ glabCliTokenSource: {
  listLoggedInHosts: async () => [], readTokenDetailed: async () => ({ ok: false }),
} }));
vi.mock('../../cindy-brain/mekaP4HostRoute.js', () => ({ collectCandidateWorkspaces: mocks.workspaces,
  scanCandidateChanges: mocks.scan, readCandidateP4FileDiff: vi.fn(), publishNativeP4Review: mocks.publishP4,
  invalidateMekaP4SubmittedReview: mocks.invalidateP4Review, readMekaP4SwarmReviewState: mocks.swarmReviewState,
  unshelveNativeP4Review: mocks.unshelveP4 }));
vi.mock('../../device-link/index.js', () => ({ getRemoteLinkCloseEpoch: () => 1, remoteInvoke: mocks.remoteInvoke,
  getDeviceLinkStatus: () => 'online', getPeerControlState: () => ({ online: true, available: true, disabled: false }) }));
vi.mock('../../diagnostics/hostDiagnosticsCore.js', () => ({ readHostMainLogTail: mocks.getLogTail,
  readPluginRuntimeDiagnostics: async () => ({ plugins: [] }) }));
vi.mock('../../discussion/discussionIpc.js', () => ({ readSessionCollabAccessMode: mocks.access }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: mocks.ownerSnapshot }));
vi.mock('../mekaSubmitRunCore.js', () => ({ createMekaSubmitRunCore: () => undefined }));
vi.mock('../../localDb/latestMessageText.js', () => ({ regenerateTitleMaterial: mocks.sessionSummary }));
vi.mock('../../cindy-brain/pluginTaskPrefsStore.js', () => ({ readPluginTaskConfig: mocks.config,
  normalizePluginTaskAgentDeviceId: (id: string | null | undefined) => id }));
vi.mock('../../maker-host/createDesktopProviderService.js', () => ({ getDesktopSelectableCatalog: () => ({ providers: [] }) }));
vi.mock('../../maker-host/model-route-guard-live.js', () => ({ resolveDefaultScheduleRoute: vi.fn(), verdictForModelRoute: vi.fn() }));
vi.mock('../../maker-host/newMakerDefaultsCache.js', () => ({ getRemoteNewMakerDefaults: vi.fn() }));
vi.mock('../../maker-ipc/schedule.js', () => ({ broadcastSchedulerChanged: vi.fn() }));
vi.mock('../../scheduler-host/index.desktop.js', () => ({ getSchedulerIfInitialized: vi.fn() }));
vi.mock('../../scheduler-host/webhook/runtime.js', () => ({ getScheduleWebhookHost: vi.fn() }));
vi.mock('../../scheduler-host/webhook/pluginEvents.js', () => ({ pluginEventSourceStatus: mocks.eventSource }));
vi.mock('../../maker-host/session-provider-store.js', () => ({ hasSessionProvider: () => false, getSessionProvider: () => null }));
vi.mock('../../maker-host/index.js', () => ({ getMakerIfReady: () => ({ getSession: mocks.getSession }) }));
vi.mock('../../maker-host/remote-tunnel-dispatch.js', () => ({ remoteTunnelExec: mocks.tunnelExec }));
vi.mock('../../localDb/ipc/mekaProjects.js', () => ({ getMekaProjectById: vi.fn() }));
vi.mock('../../meka-settings/ipc.js', () => ({ getMekaP4SettingsService: () => ({ getRemoteProjectBackend: mocks.backend }),
  getMekaRouterService: () => ({ callPluginCapability: mocks.routerCapability, getPluginCapabilityStatus: mocks.mcprStatus,
    listProjectBindings: mocks.routerBindings, listInstances: mocks.routerInstances }) }));
vi.mock('../../utility-model/oneShotCandidates.js', () => ({ requestUtilityText: mocks.utility, requestExplicitUtilityText: mocks.explicit }));
vi.mock('@earendil-works/pi-ai/api/openai-completions', () => ({ streamSimple: () => ({ result: async () => ({
  role: 'assistant', stopReason: 'toolUse', usage: { totalTokens: 0 }, content: [{ type: 'toolCall', id: '1',
    name: 'submit_review_scope_analysis', arguments: { repos: [] } }],
}) }) }));
vi.mock('../../meka-p4-host/p4ProcessControl.js', () => ({ abortAllActiveP4Processes: mocks.abortP4 }));
vi.mock('../../meka-p4-host/p4AtomicRunner.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../meka-p4-host/p4AtomicRunner.js')>(),
  createP4AtomicRunner: () => ({ readReviewUsers: mocks.readReviewUsers, readUnopenedAdds: mocks.readUnopenedAdds, execScoped: mocks.p4Exec }),
}));
vi.mock('../../remote-workspace/index.js', () => ({ getPsbRemoteService: mocks.remoteService }));
vi.mock('../../logger.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../logger.js')>();
  return { ...actual, createLogger: (scope: string) => {
    const logger = actual.createLogger(scope);
    return scope === 'meka-review-submit' ? { ...logger, warn: mocks.reviewWarn } : logger;
  } };
});
vi.mock('../../mcp-integrations/plugin-app-registry.js', () => ({ readPluginHostUi: vi.fn() }));
vi.mock('../../mcp-integrations/meka-runtime-mcp.js', () => ({ setMekaSubmitRuntimePorts: mocks.setNativePorts }));

const deviceId = sharedTaskHostPeer('shared-task-1', 'host-device');
const sender = Object.assign(new EventEmitter(), { id: 42, isDestroyed: vi.fn(() => false) });
const event = { sender } as unknown as IpcMainInvokeEvent;
const invoke = (action: string, data?: unknown) => mocks.handlers.get('meka-review-submit:' + action)!(event, data).then(unwrapSubmitIpcResult);

it('dispatches PSB Git and Perforce through the authenticated workspace tunnel', async () => {
  const sessionId = 'psb-local-task';
  const remoteHostId = 'psb:remote-task';
  mocks.readOrigin.mockResolvedValue({ remoteHostId, workingDir: '/psb-remote/game' });
  mocks.tunnelExec.mockResolvedValue({ exitCode: 0, signal: null, stdout: '', stderr: '' });
  const signal = new AbortController().signal;
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb-remote/game' }, signal);
  await expect(ports.resolveGitExecInstance?.()).resolves.toEqual({ instanceId: remoteHostId });
  await expect(ports.p4Exec({ subcommand: 'client' })).resolves.toMatchObject({ ok: true });
  const invokeGit = ports.gitExec.bind(ports);
  await expect(invokeGit({ instanceId: remoteHostId, action: 'status' })).resolves.toMatchObject({ ok: true });
  expect(mocks.tunnelExec).toHaveBeenNthCalledWith(1, remoteHostId, expect.objectContaining({ cmd: 'p4', args: ['client', '-o'] }), { signal: expect.any(AbortSignal) });
  expect(mocks.tunnelExec).toHaveBeenNthCalledWith(2, remoteHostId, expect.objectContaining({ cmd: 'git', args: expect.arrayContaining(['status', '--short']) }), { signal: expect.any(AbortSignal) });
  expect(mocks.routerCapability).not.toHaveBeenCalled();
});

it('runs headless PSB tools without database origin and rejects a mismatched remote host', async () => {
  const sessionId = 'headless-review', sessionInstanceId = 'headless-instance';
  const remoteHostId = 'psb:review-1', workingDir = '/psb-remote/review';
  const unbind = bindMekaAutoReviewWorkspace(sessionId, { ownerScope: 'owner:1', remoteHostId, signal: new AbortController().signal });
  const session = {
    instanceId: sessionInstanceId, remoteHostId, workDir: workingDir, getStatus: () => 'active', hasStartedClosing: () => false,
    stablePermissionModeState: { mode: 'bypassPermissions', generation: 1 }, stablePlanModeState: { enabled: false, generation: 1 },
  };
  mocks.getSession.mockImplementation(id => id === sessionId ? session : undefined);
  mocks.tunnelExec.mockImplementation(async (_host, request) => ({ exitCode: 0, signal: null, stderr: '',
    stdout: request.cmd === 'pwd' ? workingDir + '\n' : request.cmd }));
  let activeRemote = remoteHostId;
  const context = { agentKind: 'pi' as const, sessionId, sessionInstanceId, workingDir, remoteHostId };
  const server = createMekaVcsMcpServer({ ...context, getSessionContext: () => ({ ...context, remoteHostId: activeRemote }) },
    () => mocks.setNativePorts.mock.lastCall![0]!);
  const client = new Client({ name: 'headless-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await expect(client.callTool({ name: 'meka_p4', arguments: { subcommand: 'info' } }))
      .resolves.toMatchObject({ structuredContent: { ok: true, stdout: 'p4' } });
    await expect(client.callTool({ name: 'meka_exec', arguments: { argv: ['printf', 'review'] } }))
      .resolves.toMatchObject({ structuredContent: { ok: true, stdout: 'printf' } });
    await expect(client.callTool({ name: 'meka_review_lookup', arguments: { mode: 'instances' } }))
      .resolves.toMatchObject({ structuredContent: { instances: [] } });
    activeRemote = 'psb:other-review';
    await expect(client.callTool({ name: 'meka_p4', arguments: { subcommand: 'info' } }))
      .resolves.toMatchObject({ isError: true, structuredContent: { error: { code: 'MEKA_REVIEW_AUTH_REQUIRED' } } });
    expect(mocks.readOrigin).not.toHaveBeenCalled();
    expect(mocks.routerInstances).not.toHaveBeenCalled();
    expect(mocks.tunnelExec.mock.calls.map(([host, request]) => [host, request.cmd]))
      .toEqual([[remoteHostId, 'p4'], [remoteHostId, 'pwd'], [remoteHostId, 'printf']]);
  } finally {
    unbind();
    await client.close();
    await server.close();
  }
});

it('keeps linked MCPRouter Git as the implicit route from a local Perforce workspace', async () => {
  const originScope = { kind: 'local_session' };
  const workingDir = os.tmpdir();
  mocks.readOrigin.mockResolvedValue({ workingDir, originScope });
  mocks.workspaces.mockResolvedValue({ originScope, linkedMcprProjects: [{ remoteProjectId: 'bound-instance' }] });
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId: 'local-perforce', workingDir }, new AbortController().signal);
  await expect(ports.resolveGitExecInstance?.()).resolves.toBeUndefined();
  await expect(ports.resolveGitInstance()).resolves.toEqual({ instanceId: 'bound-instance' });
  await expect(ports.resolveGitExecInstance?.('local')).resolves.toEqual({ instanceId: 'local' });
  mocks.workspaces.mockResolvedValue({ originScope });
  await expect(ports.resolveGitExecInstance?.()).resolves.toEqual({ instanceId: 'local' });
});

it('rechecks a cold local Unity install and rejects unsupported remote Unity routes', async () => {
  mocks.readOrigin.mockResolvedValue({ workingDir: os.tmpdir(), originScope: { kind: 'local_session' } });
  mocks.ghosts.mockReturnValueOnce([]).mockReturnValueOnce([{ enabled: false, manifest: { id: 'meka-unity' } }]);
  const active = { sessionId: 'unity', workingDir: os.tmpdir() };
  const open = mocks.setNativePorts.mock.lastCall![0]!.open;
  const input = { mode: 'inspect', action: 'status', timeoutMs: 300_000 } as const;
  const signal = new AbortController().signal;
  const local = await open(active, signal);
  await expect(local.unity(input)).rejects.toMatchObject({ code: 'MEKA_UNITY_PLUGIN_DISABLED' });
  expect(mocks.ensureDevPlugins).toHaveBeenCalledTimes(1);
  mocks.readOrigin.mockResolvedValue({ remoteHostId: 'mcpr:instance' });
  const remote = await open({ ...active, remoteHostId: 'mcpr:instance' }, signal);
  await expect(remote.unity(input)).rejects.toMatchObject({ code: 'MEKA_UNITY_REMOTE_UNSUPPORTED' });
  expect(mocks.tunnelExec).not.toHaveBeenCalled();
});

it('enforces the target-specific selection limit before forwarding a shared batch', async () => {
  const sessionId = 'file-limit-session';
  const selectedPaths = Array.from({ length: maxSelectedFilesForTarget('mcpr_remote_git') + 1 }, (_, index) => 'file-' + index);
  const item = { targetType: 'mcpr_remote_git', targetKey: 'mcpr:project', repoKey: 'mcpr:project', selectedPaths,
    sessionId, sourceKind: 'main_session' };
  const input = { deviceId, originSessionId: sessionId, jiraKey: 'SAGA-101', items: [item] };
  await expect(invoke('submit-batch', input)).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { runs: [] } });
  await expect(invoke('submit-batch', { ...input, items: [{ ...item, targetType: 'local_p4' }] })).resolves.toEqual({ runs: [] });
  expect(mocks.remoteInvoke).toHaveBeenCalledOnce();
});

it.each([
  ['fetch-merge-preview', { requestId: 'fixture-invalid' }, 'requestId'],
  ['submit-review-action', { requestId: 'fixture-invalid', cancelled: false }, 'requestId'],
  ['fetch-file-diff', { requestId: '37c963f8-450b-4264-8e4a-82493f0de2fc', runId: 'run', path: ' ' }, 'path'],
  ['owner-approval-respond', { approvalId: 'fixture-invalid', approved: true }, 'approvalId'],
  ['save-diagnostics', { format: 'json', content: '界'.repeat(400_000) }, 'content'],
] as const)('observes validation failures in %s without logging the input', async (action, raw, field) => {
  await expect(invoke(action, raw)).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.reviewWarn).toHaveBeenCalledWith('Review IPC validation failed', {
    action, issues: [expect.stringContaining(field)],
  });
  expect(listMekaReviewEvents({ limit: 1 })[0]).toMatchObject({
    action, ok: false, errorCode: 'MEKA_REVIEW_INVALID_INPUT', message: expect.stringContaining(field),
  });
});

it('only reads a merge preview for an outstanding request in the trusted window', async () => {
  const requestId = '37c963f8-450b-4264-8e4a-82493f0de2fc';
  await expect(invoke('fetch-merge-preview', { requestId, runId: 'another-run' }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('fetch-merge-preview', { requestId })).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  expect(mocks.assertTrusted).toHaveBeenCalledWith(event);
});

it('requires a current preview file and rejects renderer origin overrides for diffs', async () => {
  const input = { requestId: '37c963f8-450b-4264-8e4a-82493f0de2fc', runId: 'review-1', path: 'map.txt' };
  await expect(invoke('fetch-file-diff', { ...input, psbOrigin: 'https://other.invalid' }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('fetch-file-diff', input)).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  expect(mocks.assertTrusted).toHaveBeenCalledWith(event);
});

beforeEach(() => {
  for (const listener of mocks.invalidators) listener();
  vi.resetAllMocks();
  sender.removeAllListeners();
  sender.isDestroyed.mockReturnValue(false);
  mocks.handlers.clear();
  mocks.access.mockReturnValue('free');
  mocks.auth.mockReturnValue({ isAuthenticated: false });
  mocks.connectionToken.mockResolvedValue('test-token');
  mocks.backend.mockResolvedValue('psb');
  mocks.ghosts.mockReturnValue([]);
  mocks.runtimeStates.mockReturnValue({});
  mocks.eventSource.mockReturnValue({ state: 'unknown' });
  mocks.available.mockReturnValue(true);
  mocks.receipt.mockReturnValue({ enabled: true });
  mocks.config.mockReturnValue({});
  mocks.querySessions.mockResolvedValue([]);
  mocks.ownerSnapshot.mockReturnValue(mocks.owner);
  mocks.sessionSummary.mockResolvedValue({ recent: [], opening: { text: '' } });
  mocks.readOrigin.mockResolvedValue(null);
  mocks.requestSnapshot.mockResolvedValue(null);
  mocks.getLogTail.mockResolvedValue({ ok: true, entries: [{ msg: 'Bearer fixture-secret' }], truncated: false });
  mocks.gitlabHosts.mockReturnValue([]);
  mocks.mcprStatus.mockResolvedValue({ remote: 'unauthenticated' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: 'fixture' })));
  registerMekaReviewSubmitIpc();
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  { name: 'Meka local', originScope: { kind: 'local_session' }, mekaProjectId: 'project-without-jira' },
  { name: 'ordinary local', originScope: { kind: 'local_session' }, mekaProjectId: null },
  { name: 'PSB remote project', originScope: { kind: 'remote_project', remoteProjectId: 'project-1' }, mekaProjectId: null },
  { name: 'MCPR remote project', originScope: { kind: 'remote_mcpr_project', remoteProjectId: 'instance-1' }, mekaProjectId: null },
  { name: 'remote workspace', originScope: { kind: 'remote_workspace', workspaceId: 'work-1', psbSessionId: 'psb-session' }, mekaProjectId: null },
  { name: 'shared guest', originScope: { kind: 'local_session' }, mekaProjectId: null },
] as const)('loads candidates and both pickers with no Jira project binding in a $name session', async ({ name, originScope, mekaProjectId }) => {
  const sessionId = 'picker-' + name.toLowerCase().replaceAll(' ', '-');
  const shared = name === 'shared guest';
  const peer = shared ? { deviceId } : {};
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope, mekaProjectId });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  const fetch = vi.fn(async (url: URL) => Response.json({ data: url.pathname === '/api/people'
    ? { items: [{ id: 'person', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program'] }] }
    : { projectKey: 'SAGA', source: 'live', items: [] } }));
  vi.stubGlobal('fetch', fetch);
  const hostService = shared ? createReviewService(() => true) : undefined;
  if (hostService) mocks.remoteInvoke.mockImplementation(async (_peer, _channel, [hostSessionId, request]) => {
    expect(hostSessionId).toBe(sessionId);
    return { ok: true, result: await invokeMekaReviewService(hostService, request.action, request.input) };
  });
  try {
    const listed = await invoke('list-candidates', { ...peer, sessionId, scope: 'local', jiraKey: ' ', requestId: '' });
    expect(listed).toMatchObject({ candidates: [] });
    expect(listed).not.toHaveProperty('projectKey');
    const pickerSession = shared ? sessionId : '';
    await expect(invoke('search-jira', { ...peer, sessionId: pickerSession, projectKey: '', query: '\t' }))
      .resolves.toMatchObject({ projectKey: 'SAGA', items: [] });
    await expect(invoke('list-reviewers', { ...peer, sessionId: pickerSession, requestId: ' ' }))
      .resolves.toMatchObject({ items: [{ email: 'kai@example.invalid' }] });
    expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual(['/api/submissions/jira/issues', '/api/people']);
    expect(fetch.mock.calls[0][0].search).toBe('');
    expect(fetch.mock.calls[1][0].search).toBe('');
    if (shared) {
      await expect(invoke('list-reviewers', { deviceId, sessionId: ' ' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
      expect(mocks.remoteInvoke).toHaveBeenCalledTimes(3);
    }
  } finally { hostService?.dispose(); }
});

it('records invalid picker input without including any supplied values in logs or diagnostic events', async () => {
  const value = 'private-value!https://example.invalid';
  const sessionId = 'validation-private-session';
  await expect(invoke('search-jira', { projectKey: value, sessionId })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.reviewWarn).toHaveBeenCalledExactlyOnceWith('Review IPC validation failed', {
    action: 'search-jira', issues: [expect.stringContaining('projectKey:')],
  });
  const failure = listMekaReviewEvents({ limit: 1 })[0];
  expect(failure).toMatchObject({ action: 'search-jira', source: 'ipc', ok: false,
    errorCode: 'MEKA_REVIEW_INVALID_INPUT', message: expect.stringContaining('projectKey: Invalid string') });
  expect(JSON.stringify([failure, mocks.reviewWarn.mock.calls])).not.toMatch(/private-value|validation-private-session/u);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps picker cancellation distinct from unavailability in local and shared diagnostics', async () => {
  const local = 'cancelled-picker-local';
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  const started = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', vi.fn(async (_url: URL, options: RequestInit) => {
    started.resolve();
    const signal = options.signal!;
    return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }));
  const result = expect(invoke('search-jira', { sessionId: local, requestId: 'cancelled-lookup' })).rejects.toMatchObject({
    code: 'MEKA_REVIEW_UNAVAILABLE', message: expect.stringContaining('提审请求已取消。'),
  });
  await started.promise;
  await expect(invoke('cancel', { requestId: 'cancelled-lookup' })).resolves.toEqual({ cancelled: true });
  await result;
  expect(listMekaReviewEvents({ sessionId: local }).map(row => [row.action, row.errorCode]))
    .toEqual([['search-jira', 'ABORTED'], ['psb-review-request', 'ABORTED']]);
  expect(listMekaReviewEvents({ sessionId: local }).every(row => row.cancelled && row.ok)).toBe(true);

  const shared = 'cancelled-picker-shared';
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'MEKA_REVIEW_UNAVAILABLE', message: '提审请求已取消。' } });
  await expect(invoke('search-jira', { sessionId: shared, deviceId })).rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  expect(listMekaReviewEvents({ sessionId: shared }).map(row => [row.source, row.errorCode]))
    .toEqual([['ipc', 'ABORTED'], ['shared-proxy', 'ABORTED']]);
});

it.each([
  ['REVISION_CONFLICT', 'MEKA_REVIEW_STALE_SNAPSHOT'],
  ['REVIEW_CHANGED', 'MEKA_REVIEW_SELECTION_CHANGED'],
  ['SHELF_CHANGED', 'MEKA_REVIEW_STALE_SNAPSHOT'],
  ['PSB_NEW_CONFLICT', 'MEKA_REVIEW_SELECTION_CHANGED'],
] as const)('preserves the safe PSB message for %s', async (psbCode, code) => {
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  const message = '分支 feature/fix_login 已变化，请刷新。';
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: psbCode, details: { messageZh: message } } }, { status: 409 })));
  await expect(invoke('search-jira', {})).rejects.toMatchObject({ code, details: { cause: { upstreamCode: psbCode, httpStatus: 409 } }, message: '[' + code + '] ' + message });
});

it('normalizes nullable Jira labels and blank project IDs before the shared analysis call', async () => {
  const sessionId = 'analysis-optional-labels';
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] } });
  await expect(invoke('analyze-scope', { deviceId, sessionId, jira: { key: 'SAGA-1', summary: null, status: ' ' },
    candidates: [], extraRemoteProjectIds: ['', '  ', 'project-1'] })).resolves.toMatchObject({ cancelled: true });
  expect(mocks.remoteInvoke).toHaveBeenCalledWith(deviceId, MCP_APPS_INVOKE, [sessionId, expect.objectContaining({
    input: expect.objectContaining({ jira: { key: 'SAGA-1', summary: '', status: '' }, extraRemoteProjectIds: ['project-1'] }),
  })], expect.anything());
  expect(listMekaReviewEvents({ sessionId }).every(row => row.cancelled && row.ok)).toBe(true);
});

it.each(['search-jira', 'list-reviewers'])('returns an actionable auth error for %s if neither audience can issue a token', async action => {
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.connectionToken.mockRejectedValue(new Error('secret-token-issuer-detail'));
  const failure = invoke(action, {});
  await expect(failure).rejects.toMatchObject({
    code: 'MEKA_REVIEW_AUTH_REQUIRED', message: expect.stringContaining('无法获取提审身份凭证'),
  });
  await expect(failure).rejects.not.toThrow('secret-token-issuer-detail');
  expect(mocks.connectionToken.mock.calls).toEqual([
    [{ membershipId: 'member', audience: 'test-org:meka-workspace' }],
    [{ membershipId: 'member', audience: 'test-org:meka-submit' }],
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it('routes an MCPR project through the desktop capabilities and preserves a blocked publication message', async () => {
  const sessionId = 'mcpr-session';
  const instanceId = 'instance-1';
  const originScope = { kind: 'remote_mcpr_project', remoteProjectId: instanceId };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  const selectedPaths = ['game.ts'];
  mocks.routerCapability.mockImplementation(async ({ route }: McprCallRequest) => ({ ok: true, route, contractVersion: 1,
    output: route === 'git.preview' ? { changes: [{ path: selectedPaths[0], kind: 'modified' }] }
      : route === 'git.diff' ? { path: selectedPaths[0], diff: '+remote' }
        : route === 'git.submit' ? { status: 'blocked', reason: 'session-open' } : {},
  }));
  const fetch = vi.fn(async (_url: URL) => Response.json({ data: { items: [
    { id: 'person', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program'] },
  ] } }));
  vi.stubGlobal('fetch', fetch);
  const repoKey = 'mcpr:' + instanceId;
  const repo = { targetType: 'mcpr_remote_git', targetKey: repoKey, repoKey, sessionId };
  await expect(invoke('list-candidates', { sessionId, jiraKey: 'SAGA-101', scope: 'remote' }))
    .resolves.toMatchObject({ candidates: [repo] });
  await expect(invoke('read-file-diff', { ...repo, filePath: selectedPaths[0] })).resolves.toEqual({ diff: '+remote' });
  await expect(invoke('submit-batch', { originSessionId: sessionId, jiraKey: 'SAGA-101', reviewers: ['kai@example.invalid'],
    items: [{ ...repo, sourceKind: 'main_session', selectedPaths }] })).resolves.toMatchObject({
    ok: false, runs: [{ publishStatus: 'failed', publishError: expect.stringContaining('请先结束该远程项目上的活跃 Worker 后再提审'), publishErrorDetails: { code: 'session-open' } }],
  });
  expect(mocks.routerCapability).toHaveBeenLastCalledWith(expect.objectContaining({ route: 'git.submit', scope: 'selected-instance',
    input: expect.objectContaining({ instanceId, paths: selectedPaths, requireExactScope: true, title: 'SAGA-101' }) }));
  expect(fetch.mock.calls.map(([url]) => url.pathname)).toEqual(['/api/auto-review/runs', '/api/people']);
  expect(fetch.mock.calls[0][0].searchParams.get('updatableOnly')).toBe('true');
});

it('routes an MCPR session to its bound instance only', async () => {
  const sessionId = 'standalone-mcpr-session';
  const remoteHostId = 'mcpr:bound-instance';
  const originScope = { kind: 'remote_mcpr_project', remoteProjectId: 'bound-instance' };
  mocks.readOrigin.mockResolvedValue({ remoteHostId, originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  mocks.routerCapability.mockResolvedValue({ ok: true, route: 'git.exec.read', contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
    output: { executed: true, ok: true, exitCode: 0, stdout: '## develop' } });
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/repo' }, new AbortController().signal);
  const target = await ports.resolveGitInstance();
  expect(target).toEqual({ instanceId: 'bound-instance' });
  if (!('instanceId' in target)) throw new Error('Expected one bound instance');
  const command = { action: 'read', subcommand: 'status', args: ['--short'] } as const;
  const invokeGit = ports.gitExec.bind(ports);
  await expect(invokeGit({ ...command, args: [...command.args], ...target })).resolves.toMatchObject({ stdout: '## develop' });
  expect(mocks.routerCapability).toHaveBeenCalledWith(expect.objectContaining({ route: 'git.exec.read',
    input: expect.objectContaining({ instanceId: 'bound-instance' }) }));
  await expect(invokeGit({ ...command, args: [...command.args], instanceId: 'other-instance' })).rejects.toThrow('outside the active task');
  expect(mocks.routerCapability).toHaveBeenCalledOnce();
});

it('requests review information only for the active account and its bound MCPRouter task', async () => {
  const sessionId = 'dialog-session';
  const remoteHostId = 'mcpr:bound-instance';
  const originScope = { kind: 'remote_mcpr_project', remoteProjectId: 'bound-instance' };
  mocks.readOrigin.mockResolvedValue({ remoteHostId, originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope });
  const signal = new AbortController().signal;
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/repo' }, signal);
  const input = { vcsKind: 'gitlab_mr' as const, scope: { instanceId: 'bound-instance' }, summary: 'Repair startup', needJira: true, needReviewers: false };
  const selection = { cancelled: false, jiraKey: 'GAME-12', jiraTitle: 'Startup', reviewers: ['kai@example.test'] };
  mocks.pickInfo.mockResolvedValue(selection);
  await expect(ports.pickReviewInfo(input)).resolves.toEqual(selection);
  expect(mocks.pickInfo).toHaveBeenCalledExactlyOnceWith(sessionId, input, expect.any(Function), signal);
  const authorized = mocks.pickInfo.mock.calls[0][2];
  expect(authorized()).toBe(true);
  mocks.ownerSnapshot.mockReturnValue({ ...mocks.owner, userId: 'another-account' });
  expect(authorized()).toBe(false);
  await expect(ports.pickReviewInfo(input)).rejects.toThrow('review account is unavailable');
  expect(mocks.pickInfo).toHaveBeenCalledOnce();
});

it('shows the repository name and a readable command before a dangerous Git write', async () => {
  const sessionId = 'git-confirmation';
  const remoteHostId = 'mcpr:bound-instance';
  const originScope = { kind: 'remote_mcpr_project', remoteProjectId: 'bound-instance' };
  mocks.readOrigin.mockResolvedValue({ remoteHostId, originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  mocks.routerInstances.mockResolvedValue([{ id: 'bound-instance', projectName: 'Game Server' }]);
  mocks.confirmGit.mockResolvedValue({ cancelled: false });
  const signal = new AbortController().signal;
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/repo' }, signal);
  await expect(ports.confirmGitWrite({ action: 'write', instanceId: 'bound-instance', submodulePath: 'libs/ui shell',
    subcommand: 'reset', args: ['--hard', 'HEAD'] })).resolves.toBe(true);
  expect(mocks.confirmGit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    reviewTitle: 'Game Server', description: "git -C 'libs/ui shell' reset --hard HEAD", tone: 'warning',
  }), expect.any(AbortSignal));
});

it('pages concise Jira review summaries and fetches complete terminal details by either identifier', async () => {
  const originScope = { kind: 'local_session' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  const runs = Array.from({ length: 63 }, (_, index) => ({
    id: 'run-' + index, jiraKey: 'SAGA-30', repoKey: 'gitlab:team/game', targetType: 'mcpr_remote_git',
    externalReview: { mergeRequestIid: 100 + index, mergeRequestUrl: 'https://gitlab.test/game/-/merge_requests/' + (100 + index) },
    submitTitle: 'SAGA-30 Repair startup', pipelineStage: index < 24 ? 'pending_local_check' : index % 2 ? 'completed' : 'cancelled',
    requestedReviewers: ['kai@example.test'], ownerEmail: 'owner@example.test', createdAt: index, updatedAt: index + 1,
    upstreamIngest: { needsTriage: index === 0 },
    description: 'full description '.repeat(250), rawDiff: 'diff line '.repeat(250), logs: ['raw log '.repeat(250)],
  }));
  const fetch = vi.fn(async (url: URL) => {
    const id = url.pathname.split('/').at(-1);
    if (id !== 'runs') {
      return Response.json({ data: { run: runs.find(run => run.id === id), history: [{ event: 'finished' }] } });
    }
    const offset = Number(url.searchParams.get('offset'));
    const limit = Number(url.searchParams.get('limit'));
    if (url.searchParams.has('externalId')) {
      return Response.json({ data: { items: [runs[56]], page: { total: 3_300 } } });
    }
    const filtered = url.searchParams.get('activeOnly') === 'true' ? runs.filter(run => run.pipelineStage === 'pending_local_check') : runs;
    return Response.json({ data: { items: filtered.slice(offset, offset + limit), page: { total: filtered.length } } });
  });
  vi.stubGlobal('fetch', fetch);
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId: 'review-status', workingDir: '/repo' }, new AbortController().signal);
  const list = { mode: 'status', jiraKey: 'saga-30' } as const;
  const result = await ports.status(list);
  expect(result).not.toHaveProperty('receipt');
  expect(result).toMatchObject({ syncStatus: 'synced', totalCount: 63, activeCount: 24, returnedCount: 20, hasMore: true,
    items: expect.arrayContaining([expect.objectContaining({ id: 'run-0', externalId: '100', mrUrl: runs[0].externalReview.mergeRequestUrl,
      pipelineStage: 'pending_local_check', requestedReviewers: ['kai@example.test'], needsTriage: true })]),
  });
  const serialized = JSON.stringify(result);
  expect(serialized.length).toBeLessThan(10_000);
  for (const excluded of ['"completed"', '"cancelled"', '"description"', '"rawDiff"', '"logs"']) expect(serialized).not.toContain(excluded);
  await expect(ports.status({ ...list, offset: 20 })).resolves.toMatchObject({
    returnedCount: 4, hasMore: false, items: expect.arrayContaining([expect.objectContaining({ id: 'run-20' })]),
  });
  await expect(ports.status({ ...list, includeHistory: true, limit: 2, offset: 55 })).resolves.toMatchObject({
    returnedCount: 2, totalCount: 63, activeCount: 24, hasMore: true,
    items: [{ id: 'run-55', pipelineStage: 'completed' }, { id: 'run-56', pipelineStage: 'cancelled' }],
  });
  await expect(ports.status({ mode: 'status', runId: 'run-55', showReceipt: true })).resolves.toMatchObject({
    syncStatus: 'synced', run: runs[55], history: [{ event: 'finished' }], receipt: {
      ok: true, existing: true, kind: 'gitlab_mr', mrIid: '155', mrUrl: runs[55].externalReview.mergeRequestUrl,
      jiraKey: 'SAGA-30', summary: 'Repair startup', reviewers: ['kai@example.test'], pipelineStage: 'completed',
      psbUrl: expect.stringMatching(/^https:\/\/[^/]+\/cindy-meka\/auto-review\?q=SAGA-30$/u),
    },
  });
  const callsBeforeExternalLookup = fetch.mock.calls.length;
  await expect(ports.status({ mode: 'status', repoKey: 'team/game', externalId: '156', showReceipt: true })).resolves.toMatchObject({
    syncStatus: 'synced', items: [runs[56]], history: [{ event: 'finished' }],
    receipt: { existing: true, kind: 'gitlab_mr', mrIid: '156', pipelineStage: 'cancelled' },
  });
  const externalLists = fetch.mock.calls.slice(callsBeforeExternalLookup).map(([url]) => url).filter(url => url.pathname.endsWith('/runs'));
  expect(externalLists).toHaveLength(1);
  expect(Object.fromEntries(externalLists[0].searchParams)).toMatchObject({
    externalId: '156', q: '156', limit: '10', offset: '0',
  });
  expect(externalLists[0].searchParams.has('activeOnly')).toBe(false);
  const listRequests = fetch.mock.calls.slice(0, callsBeforeExternalLookup).map(([url]) => url).filter(url => url.pathname.endsWith('/runs'));
  expect(listRequests.every(url => url.searchParams.get('jiraKey') === 'SAGA-30')).toBe(true);
  expect(listRequests.some(url => url.searchParams.get('activeOnly') === 'true' && url.searchParams.get('limit') === '20')).toBe(true);
});

it('defaults to a unique project binding and reports only named instances bound to the local task', async () => {
  const sessionId = 'local-git-session';
  const originScope = { kind: 'local_session' };
  const mekaProjectId = 'game';
  mocks.readOrigin.mockResolvedValue({ originScope, mekaProjectId });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  mocks.routerBindings.mockResolvedValue(['game-instance']);
  mocks.routerInstances.mockResolvedValue([
    { id: 'game-instance', projectName: 'Game' }, { id: 'tools-instance', projectName: 'Tools' },
    { id: 'unbound-instance', projectName: 'Other' },
  ]);
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, mekaProjectId, workingDir: '/repo' }, new AbortController().signal);
  await expect(ports.resolveGitInstance()).resolves.toEqual({ instanceId: 'game-instance' });
  expect(mocks.routerInstances).not.toHaveBeenCalled();
  mocks.routerBindings.mockResolvedValue(['game-instance', 'tools-instance']);
  const instances = [{ instanceId: 'game-instance', name: 'Game' }, { instanceId: 'tools-instance', name: 'Tools' }];
  await expect(ports.resolveGitInstance()).resolves.toEqual({ instances });
  await expect(ports.listGitInstances()).resolves.toEqual(instances);
  const invokeGit = ports.gitExec.bind(ports);
  await expect(invokeGit({ action: 'status', instanceId: 'unbound-instance' })).rejects.toThrow('outside the active task');
  expect(mocks.routerCapability).not.toHaveBeenCalled();
});

it('runs scoped P4 at the bound workspace root and rejects paths outside it', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'meka-p4-native-workspace-'));
  try {
    const base = await realpath(temp);
    const sessionId = 'local-p4-scope';
    const canonicalDir = path.join(base, 'project');
    const child = path.join(canonicalDir, 'unity');
    const sibling = path.join(base, 'project-other');
    const escape = path.join(canonicalDir, 'escape');
    await mkdir(path.join(child, 'Assets'), { recursive: true });
    await mkdir(path.join(child, 'Deleted'), { recursive: true });
    writeFileSync(path.join(child, 'Assets', 'startup.ts'), 'child');
    writeFileSync(path.join(child, 'shared.ts'), 'child');
    writeFileSync(path.join(canonicalDir, 'shared.ts'), 'root');
    await mkdir(sibling);
    await symlink(sibling, escape, process.platform === 'win32' ? 'junction' : 'dir');
    const originScope = { kind: 'local_session' };
    mocks.readOrigin.mockResolvedValue({ originScope });
    mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope,
      localCandidates: [{ canonicalDir, sessionId }], linkedRemoteWorkspaces: [] });
    mocks.p4Exec.mockResolvedValue({ ok: true, scope: 'opened' });
    const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, workingDir: canonicalDir }, new AbortController().signal);
    await expect(ports.p4Exec({ subcommand: 'status', workspacePath: child })).resolves.toMatchObject({ ok: true });
    expect(mocks.p4Exec).toHaveBeenCalledExactlyOnceWith({ directory: canonicalDir, subcommand: 'status', workspacePath: child });
    for (const workspacePath of [sibling, escape, path.join(canonicalDir, 'missing')]) {
      await expect(ports.p4Exec({ subcommand: 'status', workspacePath })).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
    }
    expect(mocks.p4Exec).toHaveBeenCalledOnce();
    await ports.p4Exec({ subcommand: 'status', workspacePath: child, files: ['Assets/...', 'unity/Assets/startup.ts', 'shared.ts', './...'] });
    expect(mocks.p4Exec.mock.lastCall?.[0]).toMatchObject({ directory: canonicalDir,
      files: ['unity/Assets/...', 'unity/Assets/startup.ts', 'shared.ts', './...'] });
    await ports.p4Exec({ subcommand: 'diff', workspacePath: child, files: ['Assets/startup.ts', 'Deleted/gone.ts'] });
    expect(mocks.p4Exec.mock.lastCall?.[0]).toMatchObject({ files: ['unity/Assets/startup.ts', 'unity/Deleted/gone.ts'] });
    await expect(ports.p4Exec({ subcommand: 'diff', workspacePath: child, files: ['escape/game.ts'] })).rejects.toThrow('Unsafe workspace path');
    expect(mocks.p4Exec).toHaveBeenCalledTimes(3);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

it('surfaces actionable 404 guidance when PSB does not yet support psb-git publish', async () => {
  const sessionId = 'receipt-session';
  const originScope = { kind: 'remote_workspace', workspaceId: 'work-1', psbSessionId: 'psb-session' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ projectKey: 'SAGA', originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [
    { sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: originScope.workspaceId, psbSessionId: originScope.psbSessionId },
  ] });
  const candidate = { sessionId, targetType: 'psb_remote_git', repoKey: 'gitlab:team/game', targetKey: 'psb:work-1', rootCheckout: true,
    displayName: 'Game', sourceKind: 'main_session', workspaceId: originScope.workspaceId, vcsState: 'ready',
    changedFiles: [{ path: 'game.ts', action: 'edit' }] };
  const fetch = vi.fn(async (url: URL) => url.pathname === '/api/auto-review/psb-git/publish'
    ? Response.json({ message: 'Route POST:/api/auto-review/psb-git/publish not found', error: 'Not Found', statusCode: 404 }, { status: 404 })
    : Response.json({ data: url.pathname === '/api/people' ? { items: [
      { id: 'person', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program'] },
    ] } : { projectKey: 'SAGA', jiraKey: 'SAGA-101', batchId: 'batch-1', candidates: [candidate] } }));
  vi.stubGlobal('fetch', fetch);
  const receipt = await invoke('submit-batch', { originSessionId: sessionId, jiraKey: 'SAGA-101', jiraTitle: 'Game update',
    reviewers: ['kai@example.invalid'], autoMerge: false, items: [{ sessionId, targetType: candidate.targetType, targetKey: candidate.targetKey,
      repoKey: candidate.repoKey, sourceKind: candidate.sourceKind, selectedPaths: ['game.ts'] }] }) as { runs: unknown[] };
  expect(receipt).toMatchObject({ ok: false, runs: [{ publishStatus: 'failed',
    publishError: '当前 PSB 服务端版本尚未支持远程工作区 Git 提审，请升级 PSB 服务端。',
    publishErrorDetails: { code: 'PSB_GIT_PUBLISH_UNSUPPORTED' } }] });
  expect(fetch.mock.calls.map(([url]) => url.pathname)).not.toContain('/api/auto-review/runs/batch');
});


it('publishes a local review and wakes PSB without an installed workspace plugin', async () => {
  expectTypeOf<MekaReviewReviewerOption['swarmUsername']>().toEqualTypeOf<string | undefined>();
  expectTypeOf<Extract<keyof MekaReviewJiraIssue, 'swarmUsername'>>().toBeNever();
  const sessionId = 'native-review-session';
  const canonicalDir = 'C:/workspace/game';
  const originScope = { kind: 'local_session' };
  const candidate = { sessionId, canonicalDir, targetKey: canonicalDir, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'local_p4', repoKey: 'p4:game', displayName: 'Game', vcsState: 'local_pending', depotRoot: '//depot/game' };
  const externalP4Review = { changelist: 42, reviewId: '35', reviewUrl: 'https://swarm.example.test/reviews/35' };
  const bindRun = vi.fn(async () => {});
  const revertAfterShelve = vi.fn(async () => ({ status: 'reverted' as const, revertedCount: 1 }));
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [candidate], linkedRemoteWorkspaces: [] });
  mocks.scan.mockResolvedValue({ originSessionId: sessionId, results: [{ directory: canonicalDir, hasChanges: true,
    files: [{ path: 'game.ts', action: 'edit', isBinary: false }] }] });
  mocks.publishP4.mockResolvedValue({ status: 'created', externalP4Review, bindRun, revertAfterShelve });
  const fetch = vi.fn(async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/runs/batch')) {
      const payload = JSON.parse(String(init?.body)) as { batchId: string; items: Array<{ repoKey: string; targetKey: string }> };
      return Response.json({ data: { batchId: payload.batchId, runs: payload.items.map((item, idx) => ({
        attached: false, run: { id: 'run-' + (idx + 1), repoKey: item.repoKey, targetKey: item.targetKey, pipelineStage: 'collecting' },
      })) } });
    }
    return Response.json({ data: url.pathname.endsWith('/people') ? { items: [
      { id: 'person', name: '周文康', email: 'zhouwenkang@xd.com', disciplines: ['program'] },
    ] } : url.pathname.endsWith('/candidates/resolve') ? { projectKey: 'SAGA', jiraKey: 'SAGA-101', batchId: 'batch-1', candidates: [candidate] }
      : { projectKey: 'SAGA', items: [] } });
  });
  vi.stubGlobal('fetch', fetch);
  await expect(invoke('availability', { sessionId })).resolves.toMatchObject({ available: true });
  const detail = 'Line one\nLine two';
  const { targetType, targetKey, repoKey, sourceKind } = candidate;
  await expect(invoke('submit-batch', { originSessionId: sessionId, jiraKey: 'SAGA-101', jiraTitle: 'Game update', reviewers: ['zhouwenkang@xd.com'],
    revertP4AfterShelve: true,
    items: [{ targetType, targetKey, repoKey, sourceKind, sessionId, selectedPaths: ['game.ts'], submitSummary: 'Repair startup', description: detail }] }))
    .resolves.toMatchObject({ batchId: 'batch-1', runs: [{ publishStatus: 'created',
      changelistId: '42', reviewId: '35', reviewUrl: externalP4Review.reviewUrl,
      localRevert: { status: 'reverted', revertedCount: 1 } }] });
  const description = 'SAGA-101 Game update。Repair startup\n\n' + detail + '\n\n' +
    'Meka-Meta: jira=SAGA-101 | reviewers=zhouwenkang@xd.com ---';
  expect(mocks.publishP4).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
    directory: canonicalDir, description, reviewDescription: description,
    paths: ['game.ts'],
  }), expect.anything(), undefined);
  expect(mocks.publishP4.mock.lastCall?.[1]).not.toHaveProperty('swarmReviewers');
  expect(mocks.readReviewUsers).not.toHaveBeenCalled();
  expect(bindRun).not.toHaveBeenCalled();
  expect(revertAfterShelve).toHaveBeenCalledOnce();
  expect(fetch.mock.calls.some(([url]) => url.pathname.endsWith('/ingest-hint'))).toBe(false);
  expect(JSON.parse(String(fetch.mock.calls.find(([url]) => url.pathname.endsWith('/runs/batch'))?.[1]?.body)))
    .toMatchObject({ projectKey: 'SAGA', jiraKey: 'SAGA-101', items: [expect.objectContaining({ targetType: 'local_p4', externalP4Review })] });
});

it.for(['publish', 'unopened', 'non-program', 'unknown-reviewer', 'subdirectory'] as const)('allows directory reviewers of any discipline and validates selected files in Agent P4 review (%s)', async (scenario, { onTestFinished }) => {
  const sessionId = 'native-review-session';
  const temp = scenario === 'subdirectory' ? await mkdtemp(path.join(os.tmpdir(), 'meka-p4-review-scope-')) : undefined;
  if (temp) onTestFinished(() => rm(temp, { recursive: true, force: true }));
  const directory = temp ? await realpath(temp) : 'C:/workspace/game';
  const workspacePath = temp ? path.join(directory, 'unity') : undefined;
  if (workspacePath) {
    await mkdir(workspacePath);
    writeFileSync(path.join(workspacePath, 'game.ts'), 'workspace file');
  }
  const changedPath = workspacePath ? 'unity/game.ts' : 'game.ts';
  const originScope = { kind: 'local_session' };
  const candidate = { sessionId, canonicalDir: directory, targetKey: directory, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'local_p4', repoKey: 'p4:game', displayName: 'Game', vcsState: 'local_pending', depotRoot: '//depot/game' };
  const reviewer = { id: 'person', name: 'Wenkang', email: 'zhouwenkang@xd.com', disciplines: ['program'] };
  const designer = { id: 'designer', name: 'Designer', email: 'designer@example.invalid', disciplines: ['design'] };
  const outsider = { id: 'outsider', name: 'Outsider', email: 'outsider@example.invalid', disciplines: ['art'] };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [candidate], linkedRemoteWorkspaces: [] });
  mocks.scan.mockResolvedValue({ originSessionId: sessionId, results: [{ directory, hasChanges: true,
    files: [{ path: changedPath, action: 'edit', isBinary: false }] }] });
  mocks.readReviewUsers.mockResolvedValue([]);
  mocks.readUnopenedAdds.mockResolvedValue(['new.ts']);
  const ingestAck = Promise.withResolvers<Response>();
  const cleanupAck = Promise.withResolvers<{ status: 'reverted'; revertedCount: number }>();
  const revertAfterShelve = vi.fn(() => cleanupAck.promise);
  mocks.publishP4.mockResolvedValue({ status: 'created', externalP4Review: { changelist: 42, reviewId: '35' },
    ...(scenario === 'publish' && { revertAfterShelve }) });
  const fetch = vi.fn(async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/runs/batch')) {
      if (scenario === 'publish') return ingestAck.promise;
      const payload = JSON.parse(String(init?.body)) as { batchId: string; items: Array<{ repoKey: string; targetKey: string }> };
      return Response.json({ data: { batchId: payload.batchId, runs: payload.items.map((item, idx) => ({
        attached: false, run: { id: 'run-' + (idx + 1), repoKey: item.repoKey, targetKey: item.targetKey, pipelineStage: 'collecting' },
      })) } });
    }
    return Response.json({ data: url.pathname.endsWith('/people') ? { items: [reviewer, designer] }
      : url.pathname.endsWith('/jira/issues') ? { projectKey: 'SAGA', items: [{ key: 'SAGA-101', summary: 'Game update', status: 'Open' }] }
        : { projectKey: 'SAGA', jiraKey: 'SAGA-101', batchId: 'batch-1', candidates: [candidate] } });
  });
  vi.stubGlobal('fetch', fetch);
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, workingDir: directory }, new AbortController().signal);
  await expect(ports.reviewers()).resolves.toMatchObject({ items: [reviewer, designer] });
  expect(fetch.mock.lastCall?.[0].search).toBe('');
  const selected = scenario === 'non-program' ? designer : scenario === 'unknown-reviewer' ? outsider : reviewer;
  const beginPublication = vi.fn();
  const request = ports.p4Review({ jiraKey: 'SAGA-101', summary: 'Game update', description: 'Details',
    reviewers: [selected.email], workspacePath, files: [scenario === 'unopened' ? 'new.ts' : 'game.ts'], revertAfterShelve: true,
    allowReopenFromChangelists: ['6646816'] },
  { jiraKey: 'SAGA-101', jiraTitle: 'Game update', reviewers: [selected] }, beginPublication);
  if (scenario === 'unknown-reviewer') {
    await expect(request).rejects.toThrow('请选择项目人员目录中的评审人。');
    expect(mocks.publishP4).not.toHaveBeenCalled();
  } else if (scenario === 'unopened') {
    await expect(request).rejects.toMatchObject({ details: {
      code: 'P4_FILES_NOT_OPENED_FOR_ADD', cause: { conflictingPaths: ['new.ts'] }, suggestedActions: [expect.stringContaining('add or reconcile')],
    } });
    expect(mocks.publishP4).not.toHaveBeenCalled();
  } else {
    if (scenario === 'publish') {
      await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => url.pathname.endsWith('/runs/batch'))).toBe(true));
      expect(revertAfterShelve).not.toHaveBeenCalled();
      expect(mocks.notifySubmitted).not.toHaveBeenCalled();
      ingestAck.resolve(Response.json({ data: { batchId: 'batch-1', runs: [{ attached: false, run: {
        id: 'run-1', repoKey: candidate.repoKey, targetKey: candidate.targetKey, pipelineStage: 'collecting',
      } }] } }));
      await vi.waitFor(() => expect(revertAfterShelve).toHaveBeenCalledOnce());
      expect(mocks.notifySubmitted).toHaveBeenCalledOnce();
      expect(mocks.notifySubmitted.mock.lastCall?.[0]()).toBe(true);
      cleanupAck.resolve({ status: 'reverted', revertedCount: 1 });
    }
    await expect(request).resolves.toMatchObject({ publishStatus: 'created', reviewId: '35' });
    expect(beginPublication).toHaveBeenCalledBefore(mocks.publishP4);
    expect(mocks.scan).toHaveBeenCalledOnce();
    expect(mocks.workspaces.mock.calls.every(([, , , includeRemote]) => includeRemote === false)).toBe(true);
    expect(fetch.mock.calls.filter(([url]) => url.pathname.endsWith('/candidates/resolve'))).toHaveLength(1);
    const metadata = `Meka-Meta: jira=SAGA-101 | reviewers=${selected.email} ---`;
    expect(mocks.publishP4).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({
      description: expect.stringContaining(metadata), reviewDescription: expect.stringContaining(metadata),
      allowReopenFromChangelists: [6646816], paths: [changedPath],
    }), expect.anything(), undefined);
    expect(mocks.publishP4.mock.lastCall?.[1]).not.toHaveProperty('swarmReviewers');
  }
  expect(mocks.readReviewUsers).not.toHaveBeenCalled();
});

it('wires terminal Swarm detection and local index invalidation through scan-repo IPC', async () => {
  const sessionId = 'swarm-refresh-session';
  const canonicalDir = 'C:/workspace/game';
  const originScope = { kind: 'local_session' };
  const local = { sessionId, canonicalDir, sourceKind: 'main_session', sourceSessionIds: [sessionId] };
  const repo = { sessionId, targetType: 'local_p4', targetKey: canonicalDir };
  const submittedReview = { kind: 'p4', changelistId: '42', reviewId: '35' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [local], linkedRemoteWorkspaces: [] });
  mocks.scan.mockResolvedValue({ originSessionId: sessionId, results: [{ directory: canonicalDir, hasChanges: true,
    files: [{ path: 'game.ts', action: 'edit', isBinary: false, submittedReview }] }] });
  mocks.swarmReviewState.mockResolvedValue({ state: 'rejected' });
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => Response.json({ data: url.pathname.endsWith('/runs') ? { items: [] } : { projectKey: 'SAGA' } })));
  const listed = await invoke('list-candidates', { sessionId, scope: 'local' }) as { candidates: [{ repoKey: string }] };
  expect(listed).toMatchObject({ candidates: [{ ...repo, repoKey: expect.stringMatching(/^p4:/u), changedFiles: [{ submittedReview }] }] });
  expect(mocks.swarmReviewState).not.toHaveBeenCalled();
  const refreshed = await invoke('scan-repo', { ...repo, repoKey: listed.candidates[0].repoKey }) as { candidate: { changedFiles: unknown[] } };
  expect(refreshed.candidate.changedFiles).toEqual([{ path: 'game.ts', action: 'edit', binary: false }]);
  const host = expect.objectContaining({ current: expect.any(Function), cli: expect.any(Function) });
  expect(mocks.swarmReviewState).toHaveBeenCalledExactlyOnceWith(host, { workspaceDir: canonicalDir, reviewId: '35' },
    expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(mocks.invalidateP4Review).toHaveBeenCalledExactlyOnceWith(host, { workspaceDir: canonicalDir, changelist: 42, reviewId: '35' });
});

async function setupScopeAnalysis() {
  const sessionId = 'model-route-session';
  const instanceId = 'model-route-instance';
  const targetKey = 'mcpr:' + instanceId;
  const originScope = { kind: 'remote_mcpr_project', remoteProjectId: instanceId };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  mocks.ownerSnapshot.mockReturnValue({ ...mocks.owner, client: { drizzle: { select: () => ({
    from: () => ({ where: () => ({ limit: mocks.querySessions }) }),
  }) } } });
  mocks.routerCapability.mockImplementation(async ({ route }: McprCallRequest) => ({ ok: true, route, contractVersion: 1,
    output: route === 'git.preview' ? { changes: [{ path: 'changed.ts', kind: 'modified' }] }
      : route === 'git.diff' ? { path: 'changed.ts', diff: '+change' } : {},
  }));
  const candidate = { sessionId, targetType: 'mcpr_remote_git', repoKey: targetKey, targetKey };
  await expect(invoke('list-candidates', { sessionId, jiraKey: 'SAGA-101', scope: 'remote' }))
    .resolves.toMatchObject({ candidates: [candidate] });
  return { sessionId, jira: { key: 'SAGA-101', summary: 'Game startup', status: 'Open' }, candidates: [candidate] };
}

function configuredPlugin(id = 'meka-workspace') {
  mocks.ghosts.mockReturnValue([{ enabled: true, manifest: { id }, approval: { state: 'approved', revision: 'r1' } }]);
  mocks.config.mockReturnValue({ providerId: 'plugin-model', model: 'chosen-model', agentKind: 'pi' });
}

const unsupportedModel = { ok: false, reason: 'no_candidate', attempts: [{ status: 'skipped', reason: 'unsupported_transport' }] };
const disabledModel = { ok: false, reason: 'no_candidate', attempts: [] };
const utilityText = { ok: true, providerId: 'utility-model', model: 'chosen-model', text: '{"repos":[]}' };

type ModelOptions = { providerId: string; model: string; beforeDispatch(route: UtilityTextDispatchRoute): Promise<boolean>;
  executeToolLoop?: (route: AuxiliaryToolRoute) => Promise<string> };
function modelResult(options: ModelOptions) {
  return { ...utilityText, providerId: options.providerId };
}

it.each(['meka-workspace', 'meka-dev-meka-workspace-01234567'])('uses the approved %s model for native tool calls', async id => {
  const request = await setupScopeAnalysis();
  configuredPlugin(id);
  mocks.explicit.mockImplementation(async (_prompt: string, options: ModelOptions) => {
    expect(await options.executeToolLoop?.({ providerId: options.providerId, agentKind: 'pi', model: options.model,
      api: 'openai-completions', catalogModel: { id: options.model, name: 'Tool model', efforts: [], contextWindow: 32_000, defaultEffort: null },
      baseUrl: 'https://model.example/v1', wireModel: options.model, beforeDispatch: async () => {}, observeHttpStatus() {}, async recordUsage() {},
    })).toBe('completed');
    return modelResult(options);
  });
  await expect(invoke('analyze-scope', request)).resolves.toMatchObject({ ok: true });
  expect(mocks.config).toHaveBeenCalledOnce();
  expect(mocks.explicit).toHaveBeenCalledOnce();
  expect(mocks.querySessions).not.toHaveBeenCalled();
  expect(mocks.utility).not.toHaveBeenCalled();
  const trace = listMekaReviewEvents({ sessionId: request.sessionId }).find(event => event.action === 'analyze-scope-trace');
  expect(JSON.parse(trace!.message!)).toMatchObject({ routeSource: 'plugin', mode: 'tool-loop' });
  await expect(invoke('diagnose', { sessionId: request.sessionId })).resolves.toMatchObject({ sections: {
    aiScopeAnalysis: { status: 'ok', data: [expect.objectContaining({ mode: 'tool-loop', routeSource: 'plugin',
      providerId: 'plugin-model', model: 'chosen-model', systemPrompt: expect.any(String), userPrompt: expect.any(String),
      turns: [expect.objectContaining({ toolCalls: [expect.objectContaining({ name: 'submit_review_scope_analysis' })] })],
    })] },
  } });
});

it.each(['listening', 'running', 'market', 'unapproved', 'unconfigured'] as const)('selects a single plugin instance for %s model routing', async mode => {
  const request = await setupScopeAnalysis();
  const official = 'meka-workspace';
  const dev = 'meka-dev-meka-workspace-01234567';
  const useDev = mode === 'listening' || mode === 'running' || mode === 'unconfigured';
  mocks.ghosts.mockReturnValue([dev, official].map(id => ({ enabled: true, manifest: { id }, approval: { state: 'approved', revision: 'r1' } })));
  mocks.runtimeStates.mockReturnValue(mode === 'running' ? { [dev]: 'running' } : {});
  mocks.eventSource.mockImplementation(id => ({ state: id === dev && mode !== 'market' && mode !== 'running' ? 'listening' : 'unknown' }));
  mocks.receipt.mockImplementation(id => ({ enabled: !(id === dev && mode === 'unapproved') }));
  mocks.config.mockImplementation(id => id === dev && mode === 'unconfigured' ? {} : { providerId: id, model: 'chosen-model', agentKind: 'pi' });
  mocks.explicit.mockImplementation(async (_prompt: string, options: ModelOptions) => options.executeToolLoop ? unsupportedModel : modelResult(options));
  mocks.utility.mockImplementation(async (_maker: unknown, _prompt: string, options: ModelOptions) => options.executeToolLoop ? unsupportedModel : utilityText);
  await expect(invoke('analyze-scope', request)).resolves.toMatchObject({ ok: true });
  expect(mocks.config).toHaveBeenCalledExactlyOnceWith(useDev ? dev : official, { allowMigrate: false });
  if (mode === 'unconfigured') expect(mocks.explicit).not.toHaveBeenCalled();
  else expect(mocks.explicit).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ providerId: useDev ? dev : official }));
});

it.each([
  { plugin: 'configured', session: 'session-model', tried: ['plugin-model'], source: 'plugin', skips: ['plugin:unsupported', 'session:unsupported'] },
  { plugin: 'missing', session: 'session-model', tried: ['session-model'], source: 'session', skips: ['plugin:unconfigured', 'session:unsupported'] },
  { plugin: 'remote-device', session: 'session-model', tried: ['session-model'], source: 'session', skips: ['plugin:remote-device', 'session:unsupported'] },
  { plugin: 'local-acp', session: null, tried: [], source: 'utility', skips: ['plugin:local-acp-unsupported', 'session:unconfigured'] },
  { plugin: 'remote-device', session: 'remote-session-model', tried: [], source: 'utility', skips: ['plugin:remote-device', 'session:remote-device'] },
  { plugin: 'disabled', session: 'session-model', tried: ['plugin-model', 'session-model'], source: 'session', skips: ['plugin:unavailable', 'session:unsupported'] },
  { plugin: 'failed', session: 'session-model', tried: ['session-model'], source: 'session', skips: ['plugin:failed', 'session:unsupported'] },
  { plugin: 'failed', session: 'plugin-model', tried: [], source: 'utility', skips: ['plugin:failed', 'session:duplicate'] },
  { plugin: 'disabled', session: 'plugin-model', tried: ['plugin-model'], source: 'utility', skips: ['plugin:unavailable', 'session:duplicate'] },
  { plugin: 'missing', session: null, tried: [], source: 'utility', skips: ['plugin:unconfigured', 'session:unconfigured'] },
])('uses $source for one-shot with $plugin plugin and $session session', async ({ plugin, session, tried, source, skips }) => {
  const request = await setupScopeAnalysis();
  if (plugin !== 'missing') configuredPlugin();
  if (plugin === 'remote-device') mocks.config.mockReturnValue({ providerId: 'plugin-model', model: 'chosen-model', agentKind: 'pi', agentDeviceId: 'other' });
  if (plugin === 'local-acp') mocks.config.mockReturnValue({ providerId: 'acp-plugin:fixture:engine', model: 'chosen-model', agentKind: 'acp' });
  if (session) mocks.querySessions.mockResolvedValue([{ providerId: session, model: 'chosen-model', agentKind: 'pi',
    ...(session === 'remote-session-model' && { agentDeviceId: 'other' }) }]);
  mocks.explicit.mockImplementation(async (_prompt: string, options: ModelOptions) => {
    if (options.providerId === 'plugin-model') {
      if (plugin === 'failed') throw new Error('private provider error');
      if (plugin === 'disabled') return disabledModel;
    }
    return options.executeToolLoop ? unsupportedModel : modelResult(options);
  });
  mocks.utility.mockImplementation(async (_maker: unknown, _prompt: string, options: ModelOptions) =>
    options.executeToolLoop ? unsupportedModel : utilityText);
  await expect(invoke('analyze-scope', request)).resolves.toMatchObject({ ok: true });
  expect(mocks.explicit.mock.calls.filter(([, options]) => !options.executeToolLoop).map(([, options]) => options.providerId)).toEqual(tried);
  if (plugin === 'failed') expect(mocks.explicit.mock.calls.filter(([, options]) => options.providerId === 'plugin-model')).toHaveLength(1);
  const trace = listMekaReviewEvents({ sessionId: request.sessionId }).find(event => event.action === 'analyze-scope-trace');
  expect(JSON.parse(trace!.message!)).toMatchObject({ routeSource: source, mode: 'oneshot-fallback', routeSkips: skips });
  expect(trace!.message).not.toContain('private provider error');
  await expect(invoke('diagnose', { sessionId: request.sessionId })).resolves.toMatchObject({ sections: {
    aiScopeAnalysis: { status: 'ok', data: [expect.objectContaining({ mode: 'one-shot', routeSource: source, status: 'EMPTY',
      turns: [expect.objectContaining({ text: utilityText.text, toolCalls: [], toolResults: [] })],
    })] },
  } });
});

it('retains the attempted model route when one-shot returns no text', async () => {
  const request = await setupScopeAnalysis();
  mocks.utility.mockImplementation(async (_maker: unknown, _prompt: string, options: ModelOptions) => {
    if (options.executeToolLoop) return unsupportedModel;
    const route = { providerId: 'utility-model', model: 'quiet-model', agentKind: 'pi' } as const;
    await options.beforeDispatch(route);
    await options.beforeDispatch(route);
    return { ok: false, reason: 'empty_response', attempts: [{ ...route, status: 'failed', reason: 'empty_response' }] };
  });
  await expect(invoke('analyze-scope', request)).resolves.toMatchObject({ ok: false, errorCode: 'FAILED' });
  await expect(invoke('diagnose', { sessionId: request.sessionId })).resolves.toMatchObject({ sections: {
    aiScopeAnalysis: { data: [expect.objectContaining({ mode: 'one-shot', status: 'FAILED', routeSource: 'utility',
      providerId: 'utility-model', model: 'quiet-model', turns: [expect.objectContaining({ round: 1, model: 'quiet-model' })],
    })] },
  } });
});

it.each([[401, 'SCOPE_MODEL_AUTH_REQUIRED'], [429, 'SCOPE_MODEL_RATE_LIMITED']] as const)(
  'reports provider HTTP %s as a model failure', async (httpStatus, code) => {
    const request = await setupScopeAnalysis();
    mocks.utility.mockResolvedValue({ ok: false, reason: 'all_candidates_failed', attempts: [{
      providerId: 'utility-model', model: 'configured-model', status: 'failed', reason: 'http_error', httpStatus,
    }] });
    await expect(invoke('analyze-scope', request)).resolves.toMatchObject({ ok: false, errorCode: 'FAILED',
      errorDetails: { code, cause: { httpStatus }, summary: expect.stringContaining('utility-model/configured-model') } });
  },
);

it('isolates the host and two shared visitors analyzing the same session', async () => {
  const request = await setupScopeAnalysis();
  const { sessionId } = request;
  const firstGuest = createReviewService(() => true);
  const secondGuest = createReviewService(() => true);
  const diagnose = (guest: typeof firstGuest) => invokeMekaReviewService(guest, 'diagnose', { sessionId });
  mocks.utility.mockImplementation(async (_maker: unknown, _prompt: string, options: ModelOptions) =>
    options.executeToolLoop ? unsupportedModel : utilityText);
  await expect(invoke('analyze-scope', { ...request, analysisHint: 'Host private scope' })).resolves.toMatchObject({ ok: true });
  await expect(diagnose(firstGuest)).resolves.toMatchObject({ scope: 'shared_guest', sections: { aiScopeAnalysis: { data: [] } } });
  const analyze = async (guest: typeof firstGuest, analysisHint: string) => {
    await expect(invokeMekaReviewService(guest, 'list-candidates', { sessionId, jiraKey: request.jira.key, scope: 'remote' }))
      .resolves.toMatchObject({ candidates: request.candidates });
    await expect(invokeMekaReviewService(guest, 'analyze-scope', { ...request, analysisHint })).resolves.toMatchObject({ ok: true });
  };
  await Promise.all([analyze(firstGuest, 'First visitor scope'), analyze(secondGuest, 'Second visitor scope')]);
  for (const [guest, ownHint, otherHint] of [[firstGuest, 'First visitor scope', 'Second visitor scope'],
    [secondGuest, 'Second visitor scope', 'First visitor scope']] as const) {
    const report = await diagnose(guest);
    expect(report).toMatchObject({ scope: 'shared_guest', sections: { aiScopeAnalysis: { data: [
      { sessionId, analysisHint: ownHint, userPrompt: expect.stringContaining(ownHint) },
    ] } } });
    expect(JSON.stringify(report)).not.toContain('Host private scope');
    expect(JSON.stringify(report)).not.toContain(otherHint);
  }
  await expect(invoke('diagnose')).resolves.toMatchObject({ sections: { aiScopeAnalysis: { data: [{ sessionId, analysisHint: 'Host private scope' }] } } });
  for (const listener of mocks.invalidators) listener();
  await expect(invoke('diagnose')).resolves.toMatchObject({ sections: { aiScopeAnalysis: { data: [] } } });
  await expect(diagnose(firstGuest)).resolves.toMatchObject({ sections: { aiScopeAnalysis: { data: [] } } });
});

it.each(['abort', 'stale'] as const)('stops fallback during %s', async cause => {
  const request = await setupScopeAnalysis();
  configuredPlugin();
  mocks.explicit.mockImplementation(async () => {
    if (cause === 'stale') mocks.ownerSnapshot.mockReturnValue({ ...mocks.owner });
    else await invoke('cancel', { requestId: 'cancel-model-analysis' });
    return disabledModel;
  });
  await expect(invoke('analyze-scope', { ...request, requestId: 'cancel-model-analysis' })).resolves.toMatchObject({ ok: false, cancelled: true });
  expect(mocks.explicit).toHaveBeenCalledOnce();
  expect(mocks.querySessions).not.toHaveBeenCalled();
  expect(mocks.utility).not.toHaveBeenCalled();
});

it('validates the summary and preserves multiline details on the shared submission path', async () => {
  const originSessionId = 'shared-session';
  const item = { sessionId: originSessionId, targetType: 'local_p4', repoKey: 'p4:SAGA', targetKey: 'opaque',
    sourceKind: 'main_session', selectedPaths: ['a.txt'] };
  const input = { originSessionId, jiraKey: 'SAGA-101', deviceId };
  await expect(invoke('submit-batch', { ...input, revertP4AfterShelve: 'true', items: [item] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, items: [{ ...item, submitSummary: 'x'.repeat(201) }] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, items: [{ ...item, description: 'x'.repeat(4001) }] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, analysisHint: 'Private notes', items: [item] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, items: [{ ...item, analysisHint: 'Private notes' }] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, lockedRepos: [], items: [item] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('submit-batch', { ...input, items: [{ ...item, lockedRepos: [] }] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { batchId: 'batch' } });
  const summary = ' Fix' + String.fromCharCode(10) + ' startup' + String.fromCharCode(0) + ' ';
  const description = 'Details:\r\n\r\n' + 'x'.repeat(3987) + '\u0001';
  expect(description).toHaveLength(4000);
  await expect(invoke('submit-batch', { ...input, revertP4AfterShelve: true, items: [{ ...item, submitSummary: summary, description }] }))
    .resolves.toMatchObject({ batchId: 'batch' });
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, [originSessionId, {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'submit-batch',
    input: { originSessionId, jiraKey: 'SAGA-101', revertP4AfterShelve: true, requestId: expect.any(String), items: [{ ...item, submitSummary: 'Fix startup',
      description: 'Details:\n\n' + 'x'.repeat(3987) }] },
  }], expect.anything());
});

it('validates update intent and strips update identifiers from create items on the shared proxy', async () => {
  const originSessionId = 'shared-session';
  const item = { sessionId: originSessionId, targetType: 'local_p4', repoKey: 'p4:SAGA', targetKey: 'opaque',
    sourceKind: 'main_session', selectedPaths: ['a.txt'] };
  const input = { originSessionId, jiraKey: 'SAGA-101', deviceId };
  for (const fields of [
    { submissionMode: 'append' }, { submissionMode: 'update' }, { submissionMode: 'update', updateRunId: ' ' },
    { submissionMode: 'update', updateRunId: 'run-1', expectedRevision: -1 },
    { submissionMode: 'update', updateRunId: 'run-1', expectedRevision: 1.5 },
    { localCheckAssignee: { email: 'not-an-address' } },
    { localCheckAssignee: { email: 'bo@example.invalid', name: 'Bo', scopes: ['program'] } },
  ]) {
    await expect(invoke('submit-batch', { ...input, items: [{ ...item, ...fields }] }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  }
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  mocks.remoteInvoke.mockResolvedValue({ ok: true, result: { batchId: 'batch' } });
  const revisionFields = { updateRunId: 'run-1', expectedRevision: 0 };
  await invoke('submit-batch', { ...input, items: [
    { ...item, submissionMode: 'create', ...revisionFields, localCheckAssignee: null },
    { ...item, submissionMode: 'update', ...revisionFields, localCheckAssignee: { email: ' Bo@Example.invalid ', name: ' Bo ' } },
  ] });
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, [originSessionId, expect.objectContaining({
    action: 'submit-batch', input: expect.objectContaining({ items: [
      { ...item, submissionMode: 'create', localCheckAssignee: null },
      { ...item, submissionMode: 'update', ...revisionFields, localCheckAssignee: { email: 'bo@example.invalid', name: 'Bo' } },
    ] }),
  })], expect.anything());
});

const scopeRequest = { sessionId: 'hint-session', deviceId, jira: { key: 'SAGA-101', summary: 'Game startup', status: 'Open' }, candidates: [] };

it.each([
  ['  Focus on the startup path.\n', 'Focus on the startup path.'],
  [' \t\n ', undefined],
  ['x'.repeat(MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH), 'x'.repeat(MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH)],
])('passes a validated analysis hint through the shared IPC proxy', async (analysisHint, expected) => {
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { ok: true, repos: [] } });
  await expect(invoke('analyze-scope', { ...scopeRequest, analysisHint })).resolves.toEqual({ ok: true, repos: [] });
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, [scopeRequest.sessionId, {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'analyze-scope',
    input: { sessionId: scopeRequest.sessionId, jira: scopeRequest.jira, candidates: [], requestId: expect.any(String), analysisHint: expected },
  }], expect.anything());
});

it.each([undefined, [], ' \t\n '])('omits blank locked repo input on the shared proxy', async lockedRepos => {
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { ok: true, repos: [] } });
  await expect(invoke('analyze-scope', { ...scopeRequest, lockedRepos })).resolves.toMatchObject({ ok: true });
  expect(mocks.remoteInvoke.mock.calls[0]?.[2]?.[1]?.input).not.toHaveProperty('lockedRepos');
});

it('preserves a validated locked repository list across shared IPC', async () => {
  const lockedRepos = [{ targetKey: 'opaque', selectedPaths: ['x.ts'], preserveText: true }, { targetKey: 'cleared', selectedPaths: [] }];
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { ok: true, repos: [] } });
  await expect(invoke('analyze-scope', { ...scopeRequest, lockedRepos })).resolves.toMatchObject({ ok: true });
  expect(mocks.remoteInvoke.mock.calls[0]?.[2]?.[1]?.input).toMatchObject({ lockedRepos });
});

it.each([
  { targetKey: 'opaque', selectedPaths: [] },
  [{ targetKey: ' ', selectedPaths: [] }],
  [{ targetKey: 'opaque', selectedPaths: ['../unsafe.ts'] }],
  [{ targetKey: 'opaque', selectedPaths: ['x.ts'], preserveText: 'yes' }],
  [{ targetKey: 'opaque', selectedPaths: Array.from({ length: 513 }, () => 'x.ts') }],
  Array.from({ length: 257 }, (_, i) => ({ targetKey: 'repo-' + i, selectedPaths: [] })),
  [{ targetKey: 'opaque', selectedPaths: [] }, { targetKey: 'opaque', selectedPaths: ['x.ts'] }],
].map(lockedRepos => ({ lockedRepos })))('rejects invalid locked repository input before dispatch', async ({ lockedRepos }) => {
  await expect(invoke('analyze-scope', { ...scopeRequest, lockedRepos })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('analyze-scope', { ...scopeRequest, deviceId: undefined, lockedRepos })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  expect(mocks.readOrigin).not.toHaveBeenCalled();
});

it.each([42, null, { text: 'invalid' }, 'x'.repeat(MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH + 1)])(
  'rejects an invalid analysis hint before invoking either host', async analysisHint => {
    await expect(invoke('analyze-scope', { ...scopeRequest, analysisHint })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
    await expect(invoke('analyze-scope', { ...scopeRequest, deviceId: undefined, analysisHint }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
    expect(mocks.remoteInvoke).not.toHaveBeenCalled();
    expect(mocks.readOrigin).not.toHaveBeenCalled();
  },
);

it('keeps analysis hint text out of diagnostic events when the remote host echoes it', async () => {
  const sessionId = 'hint-echo-session';
  const analysisHint = 'ANALYSIS_HINT_ECHO';
  const input = { ...scopeRequest, sessionId, analysisHint };
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'INVALID_PARAMS', message: analysisHint } })
    .mockResolvedValueOnce({ ok: true, result: { ok: false, errorCode: analysisHint, errorMessage: analysisHint, repos: [] } });

  await expect(invoke('analyze-scope', input)).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('analyze-scope', input)).resolves.toMatchObject({ ok: false });

  const events = listMekaReviewEvents({ sessionId }).filter(event => event.action === 'analyze-scope');
  expect(events).toHaveLength(4);
  expect(events).toContainEqual(expect.objectContaining({ source: 'shared-proxy', errorCode: 'MEKA_REVIEW_INVALID_INPUT', ok: false }));
  expect(JSON.stringify(events)).not.toContain(analysisHint);
});

it.each([
  ['MEKA_REVIEW_SELECTION_CHANGED', '文件状态已变化。', '文件状态已变化。'],
  ['MEKA_REVIEW_SELECTION_CHANGED', 'C:/private/work Bearer fixture-secret', '<local path> [redacted]'],
  ['MEKA_REVIEW_TIMEOUT', '', '提审请求超时，请重试。'],
] as const)('preserves shared review code %s with the safe message %s', async (code, received, safe) => {
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'REMOTE_ERROR', message: '[' + code + '] ' + received } });
  await expect(invoke('list-candidates', { sessionId: 'shared-errors', deviceId })).rejects.toMatchObject({
    code, message: '[' + code + '] ' + safe,
  });
});

it('retains PSB business codes and safe Chinese details through the shared review proxy', async () => {
  const input = { sessionId: 'shared-session', targetType: 'psb_remote_git', repoKey: 'gitlab:game', targetKey: 'psb:game', deviceId };
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'CONFLICT', message: 'Bearer fixture-secret',
    details: { code: 'WORKSPACE_OCCUPIED_BY_OTHER', messageZh: '工作区正被其他用户占用。' } } });
  await expect(invoke('scan-repo', input)).rejects.toMatchObject({
    code: 'MEKA_REVIEW_WORKSPACE_OCCUPIED', message: '[MEKA_REVIEW_WORKSPACE_OCCUPIED] 工作区正被其他用户占用。',
    details: { code: 'WORKSPACE_OCCUPIED_BY_OTHER', cause: { upstreamCode: 'CONFLICT' } },
  });
  expect(JSON.stringify(listMekaReviewEvents({ sessionId: input.sessionId }))).not.toContain('fixture-secret');
});

it('reads both remote VCS diff shapes despite nullable flags and a dirty project catalogue row', async () => {
  const sessionId = 'diff-session';
  const workspace = { targetType: 'psb_remote_git', sourceKind: 'account_remote_workspace', workspaceId: 'workspace', repositoryId: 'git',
    repoKey: 'gitlab:one', targetKey: 'psb:one', displayName: 'Workspace', sessionId, changedFiles: [{ path: 'game.ts', action: 'edit' }] };
  const project = { ...workspace, sourceKind: 'account_remote_project', workspaceId: 'proj:project', remoteProjectId: 'project',
    rootCheckout: false, repoKey: 'gitlab:two', targetKey: 'psb-proj:project' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  const originScope = { kind: 'remote_workspace', workspaceId: 'workspace', psbSessionId: 'psb-session' };
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [
    { workspaceId: 'workspace', psbSessionId: 'psb-session', sessionId, sourceKind: 'main_session', sourceSessionIds: [sessionId] },
  ] });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { batchId: 'batch', projectKey: 'SAGA', jiraKey: 'SAGA-101', candidates: [workspace, project] } })));
  const projectVcsRepository = vi.fn(async () => ({ diff: '+project', truncated: null, binary: null, futureField: true }));
  const workspaceDiff = vi.fn(async () => ({ kind: 'fileDiff', diff: { text: '+workspace', binary: null }, truncated: true }));
  mocks.remoteService.mockReturnValue({ mekaWorkspaceVcs: workspaceDiff, remoteProjects: {
    projectVcs: async () => ({ repositories: [null, { id: 'git', relPath: 'submodule' }] }), projectVcsRepository,
  } });
  await expect(invoke('list-candidates', { sessionId, jiraKey: 'SAGA-101', scope: 'remote' })).resolves.toMatchObject({ candidates: [
    expect.objectContaining({ repoKey: workspace.repoKey }),
  ] });
  const diffRequest = { sessionId, targetType: 'psb_remote_git', filePath: 'game.ts' };
  await expect(invoke('read-file-diff', { ...diffRequest, repoKey: workspace.repoKey, targetKey: workspace.targetKey, repositoryId: workspace.repositoryId }))
    .resolves.toMatchObject({ diff: '+workspace', truncated: true });
  mocks.readOrigin.mockResolvedValue({ originScope: { kind: 'remote_project', psbSessionId: 'next-session', remoteProjectId: 'project' } });
  await expect(invoke('list-candidates', { sessionId, jiraKey: 'SAGA-101', scope: 'remote' })).resolves.toMatchObject({ candidates: [
    expect.objectContaining({ repoKey: project.repoKey }),
  ] });
  await expect(invoke('read-file-diff', { ...diffRequest, repoKey: project.repoKey, targetKey: project.targetKey, repositoryId: project.repositoryId }))
    .resolves.toMatchObject({ diff: '+project' });
  expect(projectVcsRepository).toHaveBeenCalledExactlyOnceWith('project', { action: 'diff', path: 'game.ts', submodulePath: 'submodule' });
  expect(listMekaReviewEvents({ sessionId }).find(event => event.action === 'psb_project_repositories')?.message)
    .toContain('repositories.0:invalid_type');
});

it('queries the account project list for a trusted local session', async () => {
  const sessionId = 'local-session';
  const originScope = { kind: 'local_session' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [] });
  const fetch = vi.fn(async () => Response.json({ data: { projects: [
    { id: 'ready', name: 'Game', state: 'ready', templateKey: 'team/game', branch: 'main', path: '/private' },
    { id: 'creating', name: 'Other', state: 'creating' },
  ] } }));
  vi.stubGlobal('fetch', fetch);
  await expect(invoke('list-addable-repos', { sessionId, extraRemoteProjectIds: ['../invalid'] }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.assertTrusted).toHaveBeenCalledWith(event);
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  await expect(invoke('list-addable-repos', { sessionId, extraRemoteProjectIds: ['ready'] })).resolves.toEqual({ supported: true, items: [
    { remoteProjectId: 'ready', displayName: 'Game', repoKey: 'gitlab:team/game', branch: 'main', alreadyIncluded: true,
      sourceKind: 'account_remote_project' },
  ] });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pathname: '/api/cindy/remote/projects' }),
    expect.objectContaining({ method: 'GET' }));
});

it.each(['project', 'dialogue'] as const)('submits a selected remote repository from an ordinary %s without a Meka project binding', async workspaceKind => {
  const sessionId = `ordinary-${workspaceKind}`;
  const originScope = { kind: 'local_session' };
  const workingDir = workspaceKind === 'project' ? 'C:/workspace/non-p4' : null;
  const localCandidates = workingDir ? [{ canonicalDir: workingDir, sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session' }] : [];
  const remoteProjectId = 'personal-game';
  const jiraKey = 'GAME-42';
  const jira = { key: jiraKey, summary: 'Game update', status: 'Open' };
  const candidate = { sessionId, targetType: 'psb_remote_git', targetKey: `psb-proj:${remoteProjectId}`, repoKey: 'gitlab:team/game',
    sourceKind: 'account_remote_project', workspaceId: `proj:${remoteProjectId}`, repositoryId: 'git:.', rootCheckout: true,
    displayName: 'Game', vcsState: 'ready', changedFiles: [{ path: 'game.ts', action: 'edit' }] };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', workspaceKind, mekaProjectId: null, workingDir, originScope });
  mocks.workspaces.mockImplementation(async (_host, _sessionId, _check, _remote, _native, includeLocal) => ({
    originSessionId: sessionId, originScope, localCandidates: includeLocal ? localCandidates : [], linkedRemoteWorkspaces: [], linkedRemoteProjects: [],
  }));
  mocks.scan.mockResolvedValue({ originSessionId: sessionId, results: [{ directory: workingDir, hasChanges: false, files: [],
    vcsState: 'error', errorCode: 'P4_NOT_IN_CLIENT_VIEW', error: 'This directory is not in a Perforce client view.' }] });
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/health') return Response.json({ version: 'fixture' });
    switch (url.pathname) {
      case '/api/submissions/jira/issues':
        return Response.json({ data: { projectKey: 'GAME', source: 'live', items: [jira] } });
      case '/api/cindy/remote/projects':
        return Response.json({ data: { projects: [{ id: remoteProjectId, name: 'Game', state: 'ready', templateKey: 'team/game' }] } });
      case '/api/auto-review/candidates/resolve': {
        const request = JSON.parse(String(init?.body));
        expect(request).toMatchObject({ projectKey: 'GAME', originSessionId: sessionId });
        return Response.json({ data: { projectKey: 'GAME', jiraKey: request.jiraKey ?? null, batchId: 'batch-1',
          candidates: request.filterRemoteProjectId === remoteProjectId ? [candidate] : [] } });
      }
      case '/api/people':
        return Response.json({ data: { items: [{ id: 'kai', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program'] }] } });
      case '/api/auto-review/runs':
        return Response.json({ data: { items: [] } });
      default: throw new Error('Unexpected fixture endpoint ' + url.pathname);
    }
  });
  vi.stubGlobal('fetch', fetch);
  await expect(invoke('availability', { sessionId })).resolves.toEqual({ available: true });
  await expect(invoke('search-jira', { sessionId, query: jiraKey })).resolves.toMatchObject({ projectKey: 'GAME', items: [jira] });
  await expect(invoke('list-candidates', { sessionId, jiraKey })).resolves.toMatchObject({ projectKey: 'GAME',
    candidates: workingDir ? [{ targetType: 'local_p4', targetKey: workingDir, scanError: expect.any(String) }] : [] });
  await expect(invoke('list-addable-repos', { sessionId })).resolves.toMatchObject({ supported: true, items: [{ remoteProjectId, alreadyIncluded: false }] });
  await expect(invoke('add-repo', { sessionId, jiraKey, remoteProjectId })).resolves.toMatchObject({ remoteProjectId, candidates: [candidate] });
  const { targetType, targetKey, repoKey, sourceKind, repositoryId } = candidate;
  await expect(invoke('submit-batch', { originSessionId: sessionId, jiraKey, reviewers: ['kai@example.invalid'], extraRemoteProjectIds: [remoteProjectId],
    items: [{ sessionId, targetType, targetKey, repoKey, sourceKind, repositoryId, selectedPaths: ['game.ts'] }] }))
    .resolves.toMatchObject({ ok: false, runs: [{ publishStatus: 'failed' }] });
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain('/api/auto-review/runs/batch');
  await expect(invoke('diagnose', { sessionId, jiraKey })).resolves.toMatchObject({ sections: {
    sessionAndRepos: { data: { eligible: true, reviewScope: 'local_session' } },
  } });
  if (workingDir) {
    expect(mocks.scan).toHaveBeenCalled();
    expect(mocks.scan.mock.calls.every(([, , dirs]) => JSON.stringify(dirs) === JSON.stringify([workingDir]))).toBe(true);
  } else expect(mocks.scan).not.toHaveBeenCalled();
  expect(mocks.publishP4).not.toHaveBeenCalled();
});

it('proxies both repository approval actions with strict inputs and a host request ID', async () => {
  const input = { sessionId: 'shared-session', deviceId, requestId: 'guest-request', ownerApprovalRequested: true };
  const added = { remoteProjectId: 'ready', candidates: [] };
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { supported: true, items: [] } })
    .mockResolvedValueOnce({ ok: true, result: added });
  await expect(invoke('add-repo', { ...input, remoteProjectId: '../invalid' })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(invoke('list-addable-repos', input)).resolves.toEqual({ supported: true, items: [] });
  await expect(invoke('add-repo', { ...input, remoteProjectId: 'ready' })).resolves.toEqual(added);
  expect(mocks.remoteInvoke.mock.calls.map(([, , args]) => args)).toEqual([
    ['shared-session', { op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'list-addable-repos', input: {
      sessionId: 'shared-session', requestId: expect.not.stringMatching(/^guest-request$/u), ownerApprovalRequested: true,
    } }],
    ['shared-session', { op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'add-repo', input: {
      sessionId: 'shared-session', requestId: expect.any(String), ownerApprovalRequested: true, remoteProjectId: 'ready',
    } }],
  ]);
});

it.each(['MEKA_REVIEW_APPROVAL_REQUIRED', 'MEKA_REVIEW_APPROVAL_DENIED', 'MEKA_REVIEW_APPROVAL_TIMEOUT', 'MEKA_REVIEW_APPROVAL_CANCELLED',
  'MEKA_REVIEW_OWNER_DENIED', 'MEKA_REVIEW_OWNER_TIMEOUT', 'MEKA_REVIEW_OWNER_UNAVAILABLE'])(
  'preserves the host approval code %s in the IPC error and message', async code => {
    mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'PRECONDITION_FAILED', message: code } });
    await expect(invoke('list-addable-repos', { sessionId: 'shared-session', deviceId, ownerApprovalRequested: true }))
      .rejects.toMatchObject({ code, message: code });
  });

it.each(MEKA_REVIEW_OWNER_APPROVAL_ERROR_CODES)('preserves Device Link approval error %s in IPC and diagnostic events', async code => {
  const sessionId = 'approval-wire:' + code;
  const action = 'list-addable-repos';
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: false, error: { code: 'IPC_ERROR', message: '[PRECONDITION_FAILED] ' + code } });
  await expect(invoke(action, { sessionId, deviceId, ownerApprovalRequested: true })).rejects.toMatchObject({ code, message: code });
  expect(listMekaReviewEvents({ sessionId }).filter(event => event.action === action)).toEqual([
    expect.objectContaining({ source: 'ipc', ok: false, errorCode: code }),
    expect.objectContaining({ source: 'shared-proxy', ok: false, errorCode: code }),
  ]);
});

it('binds approval decisions to the trusted sender and rejects extra fields', async () => {
  const decision = { approvalId: '303a6247-aefe-4968-9fb8-693f45f5e68f', approved: true };
  mocks.assertTrusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
  await expect(invoke('owner-approval-respond', decision)).rejects.toThrow('untrusted');
  await expect(invoke('owner-approval-respond', { ...decision, senderId: 99 })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  mocks.respondApproval.mockReturnValueOnce(true);
  await expect(invoke('owner-approval-respond', decision)).resolves.toEqual({ accepted: true });
  expect(mocks.respondApproval).toHaveBeenCalledExactlyOnceWith(decision, 42);
});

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

it.each(['did-start-navigation', 'render-process-gone', 'destroyed', 'before-quit'] as const)(
  'aborts a shared Reconcile and releases its listeners on %s', async trigger => {
    const input = { sessionId: 'shared-session', targetType: 'local_p4', repoKey: 'p4:SAGA', targetKey: 'opaque', mode: 'reconcile', deviceId };
    const started = Promise.withResolvers<string>();
    const canceled = Promise.withResolvers<string>();
    mocks.remoteInvoke.mockImplementation(async (_device, _channel, [, request], options) => {
      options.beforeDispatch();
      if (request.action === 'cancel') {
        canceled.resolve(request.input.requestId);
        return { ok: true, result: { cancelled: true } };
      }
      started.resolve(request.input.requestId);
      return await new Promise(() => {});
    });
    const failure = expect(invoke('scan-repo', input)).rejects.toBeDefined();
    const remoteRequestId = await started.promise;
    if (trigger === 'before-quit') {
      const quit = mocks.appOnce.mock.calls.find(([name]) => name === 'before-quit')?.[1];
      expect(quit).toBeTypeOf('function');
      quit();
      expect(mocks.abortP4).toHaveBeenCalledOnce();
    } else if (trigger === 'did-start-navigation') {
      sender.emit(trigger, {}, 'file:///app#next', true, true);
      sender.emit(trigger, {}, 'file:///frame', false, false);
      expect(sender.listenerCount(trigger)).toBe(1);
      sender.emit(trigger, {}, 'file:///app', false, true);
    } else {
      if (trigger === 'destroyed') sender.isDestroyed.mockReturnValue(true);
      sender.emit(trigger);
    }
    await failure;
    await expect(canceled.promise).resolves.toBe(remoteRequestId);
    expect(sender.eventNames()).toEqual([]);
  },
);

it.each(['did-start-navigation', 'render-process-gone', 'before-quit'] as const)(
  'disposes a local scan on %s and clears its discovery cache', async trigger => {
    const sessionId = 'local-scan';
    const canonicalDir = path.resolve('game');
    const originScope = { kind: 'local_session' };
    mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner',
      user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
    mocks.readOrigin.mockResolvedValue({ originScope });
    mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [
      { canonicalDir, sourceKind: 'main_session', sessionId, sourceSessionIds: [sessionId] },
    ], linkedRemoteWorkspaces: [] });
    mocks.scan.mockResolvedValueOnce({ originSessionId: sessionId, results: [{ directory: canonicalDir, hasChanges: false, files: [] }] });
    const result = await invoke('list-candidates', { sessionId, scope: 'local', jiraKey: 'SAGA-101' }) as { candidates: Record<string, unknown>[] };
    const [candidate] = result.candidates;
    const started = Promise.withResolvers<AbortSignal>();
    mocks.scan.mockImplementationOnce(async (...args) => {
      started.resolve(args[6]);
      return await new Promise(() => {});
    });
    const request = { sessionId, targetType: candidate.targetType, targetKey: candidate.targetKey, repoKey: candidate.repoKey, mode: 'reconcile' };
    const failure = expect(invoke('scan-repo', request)).rejects.toBeDefined();
    const signal = await started.promise;
    if (trigger === 'before-quit') mocks.appOnce.mock.calls.find(([name]) => name === 'before-quit')?.[1]();
    else if (trigger === 'did-start-navigation') sender.emit(trigger, { isMainFrame: true, isSameDocument: false });
    else sender.emit(trigger);
    await failure;
    expect(signal.aborted).toBe(true);
    expect(sender.eventNames()).toEqual([]);
    await expect(invoke('scan-repo', request)).rejects.toMatchObject({
      code: trigger === 'before-quit' ? 'MEKA_REVIEW_UNAVAILABLE' : 'MEKA_REVIEW_SELECTION_CHANGED',
    });
  },
);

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

it('reads auto-review status without accepting legacy diagnostic writes and probes the configured GitLab host', async () => {
  const command = { action: 'ensure_managed_automation', managedKey: 'local_check' };
  for (const target of [{}, { sessionId: 'shared-session', deviceId }]) {
    await expect(invoke('diagnose', { ...target, managedAutomation: command }))
      .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  }
  const snapshot = {
    enabled: true, running: true, ready: true, reason: null, preferredEngine: 'pi' as const,
    modelLabel: 'Review model', activeSlots: 1, maxConcurrency: 3, lastReportedAt: 100,
    lastSyncOk: true, lastError: null, lastErrorDetail: null,
  };
  const getSnapshot = vi.fn(() => snapshot);
  setAutoReviewDiagnosticsSnapshotProvider(getSnapshot);
  try {
    mocks.gitlabHosts.mockReturnValue(['gitlab.example.test', 'other.example.test/redirect']);
    mocks.gitlabToken.mockReturnValue('gitlab-fixture-credential');
    mocks.mcprStatus.mockResolvedValue({ remote: 'authenticated' });
    const fetch = vi.fn(async (url: URL, _options?: RequestInit) => url.pathname === '/api/v4/user'
      ? new Response(null, { status: 401 }) : Response.json({ version: 'fixture' }));
    vi.stubGlobal('fetch', fetch);
    const report = await invoke('diagnose', {});
    expect(report).toMatchObject({ sections: {
      autoReviewAutomation: { status: 'ok', data: snapshot },
      mcprAndGit: { data: { mcpr: 'authenticated', gitlab: 'auth_required' } },
    } });
    expect(getSnapshot).toHaveBeenCalledOnce();
    expect(mocks.gitlabToken).toHaveBeenCalledExactlyOnceWith('gitlab.example.test');
    expect(fetch.mock.calls.filter(([url]) => url.pathname === '/api/v4/user')).toEqual([[
      new URL('https://gitlab.example.test/api/v4/user'), expect.objectContaining({ redirect: 'manual', credentials: 'omit' }),
    ]]);
    expect(JSON.stringify(report)).not.toContain('gitlab-fixture-credential');
  } finally {
    setAutoReviewDiagnosticsSnapshotProvider(undefined);
  }
});

it('uses the bound remote project for diagnostics and skips the local CLI', async () => {
  const sessionId = 'project-diagnostics';
  const originScope = { kind: 'remote_project', psbSessionId: 'psb-session', remoteProjectId: 'personal' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner',
    user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { projectKey: 'SAGA', jiraKey: 'SAGA-101', candidates: [] } })));
  await expect(invoke('diagnose', { sessionId, jiraKey: 'SAGA-101' })).resolves.toMatchObject({ sections: {
    sessionAndRepos: { status: 'ok', data: { reviewScope: 'remote_project', eligible: true } },
    p4Cli: { status: 'skipped' },
  } });
  expect(mocks.scan).not.toHaveBeenCalled();
});

it('returns the fast diagnostic snapshot while a capability probe and PSB resolution are still pending', async () => {
  vi.useFakeTimers();
  try {
    const sessionId = 'session-fast';
    const canonicalDir = '/workspace/game';
    mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner',
      user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
    mocks.readOrigin.mockResolvedValue({ originScope: { kind: 'local_session' } });
    mocks.capability.mockImplementation(() => new Promise(() => {}));
    mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, localCandidates: [
      { canonicalDir, sourceKind: 'main_session', sessionId, sourceSessionIds: [sessionId] },
    ], linkedRemoteWorkspaces: [] });
    mocks.scan.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5_000));
      return { originSessionId: sessionId, results: [{ directory: canonicalDir, hasChanges: false, files: [] }] };
    });
    vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => String(url).includes('/api/auto-review/candidates/resolve')
      ? new Promise<Response>(() => {}) : Response.json({ version: 'fixture' })));

    const pending = invoke('diagnose', { sessionId, jiraKey: 'SAGA-101' });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toMatchObject({ timedOut: false, sections: { sessionAndRepos: { status: 'partial', data: {
      eligible: true, candidates: [expect.objectContaining({ repoKind: 'p4' })],
      warnings: ['[psb_resolve] PSB 仓库查询超时，请重试。'],
    } }, recentEvents: { data: expect.arrayContaining([
      expect.objectContaining({ action: 'collect_workspaces', ok: true }),
      expect.objectContaining({ action: 'p4_scan', ok: true }),
      expect.objectContaining({ action: 'psb_resolve', timedOut: true }),
    ]) } } });
    expect(mocks.scan).toHaveBeenCalledWith(expect.anything(), sessionId, [canonicalDir], expect.any(Function),
      expect.any(Function), expect.any(Function), expect.any(AbortSignal), true,
      { mode: 'fast', forceRefresh: false, diagnostics: true }, expect.any(String));
  } finally { vi.useRealTimers(); }
});

it('collects shared diagnostics in exclusive mode without approval and rejects revoked access', async () => {
  const hostService = createReviewService(() => true);
  mocks.access.mockReturnValue('off');
  await expect(invokeMekaReviewService(hostService, 'diagnose', { sessionId: 'shared-session' }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_UNAVAILABLE' });
  mocks.access.mockReturnValue('exclusive');
  await expect(invokeMekaReviewService(hostService, 'diagnose', { sessionId: 'shared-session', includeLogs: true }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
  const hostReport = await invokeMekaReviewService(hostService, 'diagnose', { sessionId: 'shared-session' });
  expect(mocks.requestApproval).not.toHaveBeenCalled();
  expect(hostReport).toMatchObject({ scope: 'shared_guest', sections: { hostLogs: { status: 'skipped', data: null } } });
  expect(mocks.requestSnapshot).not.toHaveBeenCalled();
  expect(hostReport).not.toHaveProperty('sections.autoReviewAutomation');
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: hostReport });
  const result = await invoke('diagnose', { sessionId: 'shared-session', deviceId, runId: 'unrelated-run' });
  expect(mocks.remoteInvoke).toHaveBeenCalledExactlyOnceWith(deviceId, MCP_APPS_INVOKE, ['shared-session', {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'diagnose', input: { sessionId: 'shared-session' },
  }], expect.objectContaining({ noResultCache: true }));
  expect(result).toMatchObject({ scope: 'shared_guest', sections: { guestLocal: {
    status: 'ok', data: { connected: true, deviceLinkStatus: 'online', diagnosticLines: ['<redacted:authorization>'] },
  } } });
  expect(JSON.stringify(result)).not.toContain('fixture-secret');
});

it('accepts prior authorized paths for a shared scope analysis and rejects traversal before dispatch', async () => {
  const input = { deviceId, sessionId: 'review-session', jira: { key: 'GAME-42', summary: 'Fix map', status: 'Open' }, candidates: [] };
  const priorAuthorizedPaths = ['maps/山 谷.txt', 'docs/removed.md'];
  await expect(invoke('analyze-scope', { ...input, priorAuthorizedPaths: ['../outside'] })).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  mocks.remoteInvoke.mockResolvedValueOnce({ ok: true, result: { ok: true, repos: [] } });
  await expect(invoke('analyze-scope', { ...input, priorAuthorizedPaths })).resolves.toMatchObject({ ok: true });
  expect(mocks.remoteInvoke).toHaveBeenCalledOnce();
  expect(mocks.remoteInvoke).toHaveBeenCalledWith(deviceId, MCP_APPS_INVOKE, [input.sessionId, expect.objectContaining({
    action: 'analyze-scope', input: expect.objectContaining({ priorAuthorizedPaths }),
  })], expect.anything());
});

it('restores a server-bound shelf only after each guest request is approved and revalidated', async () => {
  const sessionId = 'shared-restore';
  const request = { sessionId, runId: 'review-1', clNumber: 42, expectedRevision: 5 };
  const context = { peer: deviceId, sessionId, requesterName: 'Guest', collabAccessMode: () => 'free' as const,
    signal: new AbortController().signal };
  const assertCurrent = vi.fn(async () => {});
  const review = createReviewService(() => true, assertCurrent, undefined, undefined, { context, gate: { request: mocks.requestApproval } });
  const run = { id: request.runId, sessionId, ownerEmail: 'host@example.test', sourceDeviceId: 'host-device',
    targetType: 'local_p4', targetKey: path.resolve('p4-client'), projectKey: 'GAME', repoKey: '//game',
    clNumber: 42, revision: 5, pipelineStage: 'local_check_failed', authorizedPaths: ['a.txt'] };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner',
    user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org', email: run.ownerEmail } });
  mocks.readOrigin.mockResolvedValue({ originScope: { kind: 'local_session' } });
  const fetch = vi.fn(async () => Response.json({ data: { run } }));
  vi.stubGlobal('fetch', fetch);
  await expect(invokeMekaReviewService(review, 'unshelve-review', request)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
  expect(fetch).not.toHaveBeenCalled();
  const accepted = Promise.withResolvers<void>();
  mocks.requestApproval.mockReturnValueOnce(accepted.promise);
  mocks.unshelveP4.mockImplementation(async (_host, origin, _run, _ctx, revalidate) => {
    expect(origin).toBe(sessionId);
    await revalidate();
    return { ok: true, changelist: 42, restoredFiles: ['a.txt'], shelvedCount: 1 };
  });
  const result = invokeMekaReviewService(review, 'unshelve-review', { ...request, ownerApprovalRequested: true });
  await vi.waitFor(() => expect(mocks.requestApproval).toHaveBeenCalledOnce());
  expect(mocks.requestApproval).toHaveBeenCalledWith(expect.objectContaining({ action: 'unshelve-review', sessionId, summary: '恢复 CL #42 的搁置改动到本机' }));
  expect(mocks.unshelveP4).not.toHaveBeenCalled();
  accepted.resolve();
  await expect(result).resolves.toEqual({ ok: true, changelist: 42, restoredFiles: ['a.txt'], shelvedCount: 1 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(assertCurrent).toHaveBeenCalledOnce();
  mocks.requestApproval.mockRejectedValueOnce(Object.assign(new Error('Denied'), { code: 'MEKA_REVIEW_APPROVAL_DENIED' }));
  await expect(invokeMekaReviewService(review, 'unshelve-review', { ...request, ownerApprovalRequested: true }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
  expect(mocks.unshelveP4).toHaveBeenCalledOnce();
  run.sessionId = 'unrelated-session';
  await expect(invokeMekaReviewService(review, 'unshelve-review', { ...request, ownerApprovalRequested: true }))
    .resolves.toEqual({ ok: false, errorCode: 'MEKA_REVIEW_P4_CL_NOT_OWNED' });
  expect(mocks.requestApproval).toHaveBeenCalledTimes(2);
  review.dispose();
});

it('waits for fresh approval on each host-log request and propagates denial and cancellation', async () => {
  const sessionId = 'host-logs-session';
  const requestId = 'request-logs';
  const request = { sessionId, requestId, includeLogs: true, ownerApprovalRequested: true };
  const context = { peer: deviceId, sessionId, requesterName: 'Guest', collabAccessMode: () => 'exclusive' as const,
    signal: new AbortController().signal };
  const review = createReviewService(() => true, undefined, undefined, undefined, { context, gate: { request: mocks.requestApproval } });
  const release = Promise.withResolvers<void>();
  mocks.requestApproval.mockReturnValueOnce(release.promise);
  const first = invokeMekaReviewService(review, 'diagnose', request);
  await vi.waitFor(() => expect(mocks.requestApproval).toHaveBeenCalledOnce());
  expect(fetch).not.toHaveBeenCalled();
  expect(mocks.requestApproval).toHaveBeenCalledWith(expect.objectContaining({ sessionId, action: 'share-diagnostic-logs',
    peer: deviceId, signal: expect.any(AbortSignal) }));
  release.resolve();
  await expect(first).resolves.toMatchObject({ sections: { hostLogs: { status: 'unavailable' } } });
  const health = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/health'));
  const traceId = new Headers(health?.[1]?.headers).get('X-Meka-Trace-Id');
  expect(traceId).toMatch(/^mk-[a-f0-9]{16}$/u);
  expect(listMekaReviewEvents({ sessionId })).toContainEqual(expect.objectContaining({ traceId, action: 'psb-health' }));

  vi.mocked(fetch).mockClear();
  mocks.requestApproval.mockRejectedValueOnce(Object.assign(new Error('Denied'), { code: 'MEKA_REVIEW_APPROVAL_DENIED' }));
  await expect(invokeMekaReviewService(review, 'diagnose', request)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_DENIED' });
  expect(mocks.requestApproval).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();

  const pendingGate = Promise.withResolvers<void>();
  mocks.requestApproval.mockReturnValueOnce(pendingGate.promise);
  const third = invokeMekaReviewService(review, 'diagnose', request);
  const cancelled = expect(third).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_CANCELLED' });
  await vi.waitFor(() => expect(mocks.requestApproval).toHaveBeenCalledTimes(3));
  await expect(invokeMekaReviewService(review, 'cancel', { requestId })).resolves.toEqual({ cancelled: true });
  await cancelled;
  pendingGate.resolve();
  expect(fetch).not.toHaveBeenCalled();
  review.dispose();
});

it('forwards only approved log intent with a separate cancellable host request ID and extended deadline', async () => {
  const sessionId = 'remote-logs-session';
  const requestId = 'guest-logs';
  const request = { sessionId, requestId, deviceId, includeLogs: true };
  await expect(invoke('diagnose', request)).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
  expect(mocks.remoteInvoke).not.toHaveBeenCalled();

  const hold = Promise.withResolvers<unknown>();
  mocks.remoteInvoke.mockReturnValueOnce(hold.promise).mockResolvedValueOnce({ ok: true, result: { cancelled: true } });
  const operation = invoke('diagnose', { ...request, runId: 'unrelated-run', ownerApprovalRequested: true });
  const cancelled = expect(operation).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_CANCELLED' });
  await vi.waitFor(() => expect(mocks.remoteInvoke).toHaveBeenCalledOnce());
  const hostInput = mocks.remoteInvoke.mock.calls[0][2][1].input;
  expect(hostInput).toEqual({ sessionId, requestId: expect.any(String), includeLogs: true, ownerApprovalRequested: true });
  expect(hostInput.requestId).not.toBe(requestId);
  expect(mocks.remoteInvoke).toHaveBeenLastCalledWith(deviceId, MCP_APPS_INVOKE, expect.any(Array),
    expect.objectContaining({ requestTimeoutMs: 75_000, noResultCache: true }));
  await expect(invoke('cancel', { deviceId, requestId })).resolves.toEqual({ cancelled: true });
  await cancelled;
  expect(mocks.remoteInvoke).toHaveBeenLastCalledWith(deviceId, MCP_APPS_INVOKE, [sessionId, {
    op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'cancel', input: { requestId: hostInput.requestId },
  }], expect.anything());
  hold.resolve({ ok: false });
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

it('resolves, caches, normalizes, and publishes PSB remote_project Git repositories including submodules', async () => {
  const sessionId = 'psb-project-task';
  const remoteProjectId = 'proj-1';
  const remoteHostId = 'psb:psb-sess';
  const projectTargetKey = 'psb-proj:' + remoteProjectId;
  const originScope = { kind: 'remote_project', psbSessionId: 'psb-sess', remoteProjectId };
  const rootCandidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: projectTargetKey, repoKey: 'gitlab:team/root',
    sourceKind: 'account_remote_project', workspaceId: 'proj:' + remoteProjectId, remoteProjectId, repositoryId: 'git:.',
    rootCheckout: true, displayName: 'Root Repo', vcsState: 'ready', changedFiles: [{ path: 'root.ts', action: 'edit' }],
  };
  const subCandidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: projectTargetKey, repoKey: 'gitlab:team/sub',
    sourceKind: 'account_remote_project', workspaceId: 'proj:' + remoteProjectId, remoteProjectId, repositoryId: 'git:sub/pkg',
    rootCheckout: false, displayName: 'Sub Repo', vcsState: 'ready', changedFiles: [{ path: 'sub.ts', action: 'edit' }],
  };
  const canonicalSubId = projectTargetKey + '::git:sub/pkg';
  const resolveCalls: Array<Record<string, unknown>> = [];
  const publishCalls: Array<Record<string, unknown>> = [];
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/proj', originScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'GAME', source: 'live', items: [{ key: 'GAME-42', summary: 'Fix', status: 'Open' }] } });
    }
    if (url.pathname === '/api/people') {
      return Response.json({ data: { items: [{ id: 'kai', name: 'Kai', email: 'kai@example.invalid', disciplines: ['program'] }] } });
    }
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      resolveCalls.push(JSON.parse(String(init?.body)));
      return Response.json({ data: { projectKey: 'GAME', jiraKey: JSON.parse(String(init?.body)).jiraKey ?? null, batchId: 'b-psb', candidates: [rootCandidate, subCandidate] } });
    }
    if (url.pathname === '/api/auto-review/psb-git/publish') {
      const body = JSON.parse(String(init?.body));
      publishCalls.push(body);
      return Response.json({ data: {
        repoKey: body.repoKey, mergeRequestIid: 7, mergeRequestUrl: 'https://gitlab.test/team/sub/-/merge_requests/7',
        sourceBranch: 'feat/sub', targetBranch: 'main', commitSha: 'd'.repeat(40),
      } });
    }
    if (url.pathname === '/api/auto-review/ingest-hint') return Response.json({ data: {} });
    throw new Error('Unexpected fixture endpoint ' + url.pathname);
  }));
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/proj' }, new AbortController().signal);
  const instances = await ports.listGitInstances();
  expect(instances).toEqual([
    { instanceId: projectTargetKey, name: 'Root Repo', repoKey: 'gitlab:team/root', source: 'psb' },
    { instanceId: canonicalSubId, name: 'Sub Repo', repoKey: 'gitlab:team/sub', submodulePath: 'sub/pkg', source: 'psb' },
  ]);
  await expect(ports.resolveGitInstance()).resolves.toEqual({ instances, source: 'psb' });
  expect(resolveCalls).toHaveLength(1);
  await expect(ports.resolveGitExecInstance?.(canonicalSubId)).resolves.toEqual({ instanceId: remoteHostId, submodulePath: 'sub/pkg' });
  await expect(ports.resolveGitExecInstance?.(canonicalSubId, 'other')).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(ports.resolveGitExecInstance?.('psb:other')).rejects.toMatchObject({ code: 'MEKA_REVIEW_SELECTION_CHANGED' });
  const normalizedFromSub = await ports.prepareReviewTarget({ vcsKind: 'gitlab_mr', scope: { instanceId: canonicalSubId, paths: ['sub.ts'] } });
  const normalizedFromRoot = await ports.prepareReviewTarget({ vcsKind: 'gitlab_mr', scope: { instanceId: projectTargetKey, submodulePath: 'sub/pkg', paths: ['sub.ts'] } });
  expect(normalizedFromSub).toEqual({ vcsKind: 'gitlab_mr', scope: { instanceId: canonicalSubId, instanceName: 'Sub Repo', submodulePath: 'sub/pkg', paths: ['sub.ts'] } });
  expect(normalizedFromRoot).toEqual(normalizedFromSub);
  await expect(ports.prepareReviewTarget({ vcsKind: 'gitlab_mr', scope: { instanceId: canonicalSubId, submodulePath: 'other', paths: ['sub.ts'] } }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  const beginPublication = vi.fn();
  const receipt = await ports.gitReview(
    { instanceId: canonicalSubId, submodulePath: 'sub/pkg', jiraKey: 'GAME-42', summary: 'Sub fix', description: 'Details', reviewers: ['kai@example.invalid'], paths: ['sub.ts'] },
    { jiraKey: 'GAME-42', jiraTitle: 'Fix', reviewers: [{ id: 'kai', name: 'Kai', email: 'kai@example.invalid' }] },
    beginPublication,
  );
  expect(receipt).toMatchObject({ publishStatus: 'created', mergeRequestIid: '7', repoKey: 'gitlab:team/sub' });
  expect(beginPublication).toHaveBeenCalledOnce();
  expect(publishCalls).toEqual([expect.objectContaining({
    projectKey: 'GAME', workspaceId: projectTargetKey, repositoryId: 'git:sub/pkg', repoKey: 'gitlab:team/sub', selectedPaths: ['sub.ts'],
  })]);
});

it('clears the PSB Git candidate cache after a transient failure so the next call retries', async () => {
  const sessionId = 'psb-cache-retry';
  const remoteHostId = 'psb:ws-retry';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-retry', psbSessionId: 'ws-retry' };
  const candidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-retry', repoKey: 'gitlab:team/retry',
    sourceKind: 'account_remote_workspace', workspaceId: 'ws-retry', repositoryId: 'git:.',
    rootCheckout: true, displayName: 'Retry Repo', vcsState: 'ready', changedFiles: [{ path: 'a.ts', action: 'edit' }],
  };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValue({ originSessionId: sessionId, originScope, localCandidates: [], linkedRemoteWorkspaces: [
      { sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-retry', psbSessionId: 'ws-retry' },
    ] });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'GAME', source: 'live', items: [] } });
    }
    return Response.json({ data: { projectKey: 'GAME', batchId: 'b-retry', candidates: [candidate] } });
  }));
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(ports.listGitInstances()).rejects.toThrow('transient');
  await expect(ports.listGitInstances()).resolves.toEqual([
    { instanceId: 'psb:ws-retry', name: 'Retry Repo', repoKey: 'gitlab:team/retry', source: 'psb' },
  ]);
});

it('binds psb_remote_p4 scope, skips local unopened check, forwards capability header and publishes via remote-p4/publish + runs/batch', async () => {
  const sessionId = 'remote-p4-agent-session';
  const remoteHostId = 'psb:ws-p4';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-p4', psbSessionId: 'ws-p4' };
  const candidate = {
    sessionId, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'psb_remote_p4', repoKey: 'p4:SAGA', targetKey: 'psb:ws-p4::p4:game',
    workspaceId: 'ws-p4', repositoryId: 'p4:game', displayName: 'RemoteP4Game',
    vcsState: 'ready', hasChanges: true, depotRoot: '//depot/game',
    changedFiles: [{ path: 'src/hero.ts', action: 'edit', haveRev: 2, headRev: 4 }],
  };
  const reviewer = { id: 'person', name: 'Wenkang', email: 'zhouwenkang@xd.com', disciplines: ['program'] };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-p4', psbSessionId: 'ws-p4' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue({ isolationMode: 'isolated', ephemeral: false }),
  });
  mocks.readUnopenedAdds.mockClear();
  const resolveHeaders: Array<Record<string, string> | undefined> = [];
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  const publishBodies: Array<Record<string, unknown>> = [];
  const batchBodies: Array<Record<string, unknown>> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [{ key: 'SAGA-202', summary: 'Remote P4', status: 'Open' }] } });
    }
    if (url.pathname === '/api/people') return Response.json({ data: { items: [reviewer] } });
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const headers = new Headers(init?.headers);
      resolveHeaders.push({ 'X-Meka-Submit-Capabilities': headers.get('X-Meka-Submit-Capabilities') ?? '' });
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({ data: { projectKey: 'SAGA', jiraKey: 'SAGA-202', batchId: 'b-rp4', candidates: [candidate] } });
    }
    if (url.pathname === '/api/auto-review/runs') {
      return Response.json({ data: { openReviews: [{
        targetType: 'local_p4', repoKey: 'p4:SAGA', runId: 'run-open-55', revision: 7,
        pipelineStage: 'waiting_human_approval', updatedAt: 100, authorizedPaths: ['src/hero.ts'],
        changelist: 888001, reviewId: '55', reviewUrl: 'https://swarm.example.test/reviews/55',
      }] } });
    }
    if (url.pathname === '/api/auto-review/remote-p4/publish') {
      publishBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ data: {
        status: 'created',
        externalP4Review: {
          changelist: 888001, reviewId: '55', reviewUrl: 'https://swarm.example.test/reviews/55',
          shelfRevision: 'rev-1', depotRoot: '//depot/game', fileDigests: { 'src/hero.ts': 'a'.repeat(64) },
        },
        sourceChangelist: 888002,
        submissionOrigin: { kind: 'psb_remote_p4', workspaceId: 'ws-p4', repositoryId: 'p4:game', clientId: 'psb_pub_1', changelist: 888001 },
        localRevert: { status: 'reverted', revertedCount: 1, skippedFiles: [] },
        remoteP4ReceiptToken: 'tok-rp4',
        staleBaseFiles: [{ path: 'src/hero.ts', haveRev: 2, headRev: 4 }],
      } });
    }
    if (url.pathname === '/api/auto-review/runs/batch') {
      const payload = JSON.parse(String(init?.body)) as { batchId: string; items: Array<{ repoKey: string; targetKey: string }> };
      batchBodies.push(payload as unknown as Record<string, unknown>);
      return Response.json({ data: { batchId: payload.batchId, runs: payload.items.map((item, idx) => ({
        attached: false, run: { id: 'rp4-run-' + idx, repoKey: item.repoKey, targetKey: item.targetKey, pipelineStage: 'collecting' },
      })) } });
    }
    return Response.json({ data: {} });
  });
  vi.stubGlobal('fetch', fetch);
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const prepared = await ports.prepareReviewTarget({ vcsKind: 'p4_review', scope: { files: ['src/hero.ts'] } });
  expect(prepared).toMatchObject({ vcsKind: 'p4_review', scope: { workspaceId: 'psb:ws-p4::p4:game', workspaceName: 'RemoteP4Game', files: ['src/hero.ts'] } });
  expect(resolveHeaders[0]).toEqual({ 'X-Meka-Submit-Capabilities': 'psb_remote_p4' });
  const beginPublication = vi.fn();
  const receipt = await ports.p4Review(
    { jiraKey: 'SAGA-202', summary: 'Remote P4', description: 'Fix hero', reviewers: [reviewer.email],
      workspaceId: 'psb:ws-p4::p4:game', files: ['src/hero.ts'], revertAfterShelve: true },
    { jiraKey: 'SAGA-202', jiraTitle: 'Remote P4', reviewers: [reviewer] },
    beginPublication,
  );
  expect(resolveRefreshFlags).toEqual([true, true, true]);
  expect(beginPublication).toHaveBeenCalledOnce();
  expect(mocks.readUnopenedAdds).not.toHaveBeenCalled();
  expect(mocks.publishP4).not.toHaveBeenCalled();
  expect(receipt).toMatchObject({
    runId: 'rp4-run-0', publishStatus: 'created', psbStatus: 'queued', reviewId: '55', sourceChangelist: 888002,
    localRevert: { status: 'reverted', revertedCount: 1 },
    staleBaseFiles: [{ path: 'src/hero.ts', haveRev: 2, headRev: 4 }],
  });

  resolveRefreshFlags.length = 0;
  publishBodies.length = 0;
  batchBodies.length = 0;
  const updateReceipt = await ports.p4Review(
    { jiraKey: 'SAGA-202', summary: 'Remote P4 update', description: 'Update hero', reviewers: [reviewer.email],
      workspaceId: 'psb:ws-p4::p4:game', files: ['src/hero.ts'], updateReviewId: '55', revertAfterShelve: true },
    { jiraKey: 'SAGA-202', jiraTitle: 'Remote P4', reviewers: [reviewer] },
    vi.fn(),
  );
  expect(resolveRefreshFlags).toEqual([true, true]);
  expect(publishBodies.at(-1)).toMatchObject({ updateRunId: 'run-open-55', updateReviewId: 55 });
  expect((batchBodies.at(-1)?.items as Array<Record<string, unknown>>)?.[0]).toMatchObject({ updateRunId: 'run-open-55', expectedRevision: 7 });
  expect(updateReceipt).toMatchObject({ runId: 'rp4-run-0', publishStatus: 'created', updated: true, psbStatus: 'queued' });
});

it('closes Stream W-C remote P4 gaps, routes isolated p4Exec with legacy fallback only, and caches listP4Workspaces', async () => {
  const sessionId = 'wc-remote-p4-session';
  const remoteHostId = 'psb:ws-wc';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-wc', psbSessionId: 'psb-wc' };
  const candidateA = {
    sessionId, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'psb_remote_p4', repoKey: 'p4:SAGA', targetKey: 'psb:ws-wc::p4:game',
    workspaceId: 'ws-wc', repositoryId: 'p4:game', displayName: 'Game P4',
    vcsState: 'ready', hasChanges: true, depotRoot: '//depot/game',
    changedFiles: [{ path: 'src/hero.ts', action: 'edit' }],
  };
  const candidateB = {
    sessionId, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'psb_remote_p4', repoKey: 'p4:TOOLS', targetKey: 'psb:ws-wc::p4:tools',
    workspaceId: 'ws-wc', repositoryId: 'p4:tools', displayName: 'Tools P4',
    vcsState: 'ready', hasChanges: true, depotRoot: '//depot/tools',
    changedFiles: [{ path: 'tool.py', action: 'edit' }],
  };
  const reviewer = { id: 'person', name: 'Wenkang', email: 'zhouwenkang@xd.com', disciplines: ['program'] };
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  let isolationMode: 'isolated' | 'standard' = 'isolated';
  const mekaWorkspaceVcs = vi.fn().mockImplementation(async (req: { action: string }) => {
    if (req.action === 'readCatalogue') {
      return isolationMode === 'isolated'
        ? { kind: 'catalogue', repositories: [{ id: 'p4:game', kind: 'p4', relPath: 'game', label: 'Game P4', rootCheckout: false }] }
        : { kind: 'mekaReadUnsupported' };
    }
    return { kind: 'repository', snapshot: { scannedAt: 1, changes: [] } };
  });
  const mekaWorkspaceP4Query = vi.fn().mockResolvedValue({ ok: true, action: 'info', stdout: 'Client name: psb_ws' });
  const mekaWorkspaceSync = vi.fn().mockResolvedValue({ ok: true, inProgress: false, operationId: 'op-1', syncState: 'synced', summaryZh: '同步完成' });
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-wc', psbSessionId: 'psb-wc' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockImplementation(async () => ({ isolationMode, ephemeral: false })),
    mekaWorkspaceVcs,
    mekaWorkspaceAgentFileDiff: vi.fn(),
    mekaWorkspaceP4Query,
    mekaWorkspaceSync,
    mekaWorkspaceP4FileAction: vi.fn(),
  });
  mocks.tunnelExec.mockClear();
  mocks.tunnelExec.mockImplementation(async (_host, request: { cmd: string }) => ({
    exitCode: 0,
    signal: null,
    stdout: request.cmd === 'pwd' ? '/psb/ws\n' : 'legacy-info',
    stderr: '',
  }));
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [{ key: 'SAGA-303', summary: 'WC', status: 'Open' }] } });
    }
    if (url.pathname === '/api/people') return Response.json({ data: { items: [reviewer] } });
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({ data: { projectKey: 'SAGA', jiraKey: 'SAGA-303', batchId: 'b-wc', candidates: [candidateA, candidateB] } });
    }
    return Response.json({ data: {} });
  }));
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);

  await expect(ports.prepareReviewTarget({ vcsKind: 'p4_review', scope: { changelist: '12345' } }))
    .rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });
  await expect(ports.p4Review(
    { jiraKey: 'SAGA-303', summary: 'WC', description: 'Fix', reviewers: [reviewer.email], changelist: '12345', revertAfterShelve: true },
    { jiraKey: 'SAGA-303', jiraTitle: 'WC', reviewers: [reviewer] },
    vi.fn(),
  )).rejects.toMatchObject({ code: 'MEKA_REVIEW_INVALID_INPUT' });

  await expect(ports.prepareReviewTarget({ vcsKind: 'p4_review', scope: { workspacePath: 'game', files: ['src/hero.ts'], changelist: 'default' } }))
    .resolves.toMatchObject({ vcsKind: 'p4_review', scope: { workspaceId: 'psb:ws-wc::p4:game', workspaceName: 'Game P4' } });
  await expect(ports.prepareReviewTarget({ vcsKind: 'p4_review', scope: { workspacePath: 'Tools P4', files: ['tool.py'] } }))
    .resolves.toMatchObject({ vcsKind: 'p4_review', scope: { workspaceId: 'psb:ws-wc::p4:tools', workspaceName: 'Tools P4' } });

  resolveRefreshFlags.length = 0;
  const listed1 = await ports.listP4Workspaces?.();
  const listed2 = await ports.listP4Workspaces?.();
  expect(listed1).toEqual([
    { workspaceId: 'psb:ws-wc::p4:game', name: 'Game P4', repoKey: 'p4:SAGA', repositoryId: 'p4:game', source: 'psb' },
    { workspaceId: 'psb:ws-wc::p4:tools', name: 'Tools P4', repoKey: 'p4:TOOLS', repositoryId: 'p4:tools', source: 'psb' },
  ]);
  expect(listed2).toEqual(listed1);
  expect(resolveRefreshFlags).toEqual([false]);

  await expect(ports.p4Exec({ subcommand: 'info', workspacePath: 'game' })).resolves.toMatchObject({ ok: true, stdout: 'Client name: psb_ws' });
  expect(mekaWorkspaceP4Query).toHaveBeenCalledWith('ws-wc', { action: 'info', checkoutPath: 'game' }, expect.any(AbortSignal));
  expect(mocks.tunnelExec).not.toHaveBeenCalled();

  isolationMode = 'standard';
  await expect(ports.p4Exec({ subcommand: 'info', workspacePath: 'game' })).resolves.toMatchObject({ ok: true, stdout: 'legacy-info' });
  expect(mocks.tunnelExec).toHaveBeenCalledWith(remoteHostId, expect.objectContaining({ cmd: 'p4', args: ['info'] }), expect.anything());
});

it('auto-resolves mixed PSB Git repos and handles isolated sync plus MCPRouter pull guidance', async () => {
  const sessionId = 'wc-git-session';
  const remoteHostId = 'psb:ws-git';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-git', psbSessionId: 'psb-git' };
  const rootGit = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-git', repoKey: 'gitlab:team/root',
    sourceKind: 'account_remote_workspace', workspaceId: 'ws-git', repositoryId: 'git:.',
    rootCheckout: true, displayName: 'Root Git', vcsState: 'ready', changedFiles: [],
  };
  const subGitA = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-git::git:sub/a', repoKey: 'gitlab:team/sub-a',
    sourceKind: 'account_remote_workspace', workspaceId: 'ws-git', repositoryId: 'git:sub/a',
    rootCheckout: false, displayName: 'Sub A', vcsState: 'ready', changedFiles: [],
  };
  const subGitB = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-git::git:sub/b', repoKey: 'gitlab:team/sub-b',
    sourceKind: 'account_remote_workspace', workspaceId: 'ws-git', repositoryId: 'git:sub/b',
    rootCheckout: false, displayName: 'Sub B', vcsState: 'ready', changedFiles: [],
  };
  let candidates = [rootGit, subGitA];
  const mekaWorkspaceSync = vi.fn().mockResolvedValue({ ok: true, inProgress: false, operationId: 'op-g1', syncState: 'synced', summaryZh: 'Git 同步完成' });
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-git', psbSessionId: 'psb-git' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue({ isolationMode: 'isolated', ephemeral: false }),
    mekaWorkspaceSync,
  });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'GAME', source: 'live', items: [] } });
    }
    return Response.json({ data: { projectKey: 'GAME', batchId: 'b-git', candidates } });
  }));

  const openPorts = () => mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const rootPorts = await openPorts();
  await expect(rootPorts.resolveGitExecInstance?.()).resolves.toEqual({ instanceId: remoteHostId });
  await expect(rootPorts.gitExec({ instanceId: remoteHostId, action: 'fetch' })).resolves.toMatchObject({ executed: true, ok: true });
  await expect(rootPorts.gitExec({ instanceId: remoteHostId, action: 'write', subcommand: 'fetch' })).resolves.toMatchObject({ executed: true, ok: true });
  await expect(rootPorts.gitExec({ instanceId: remoteHostId, action: 'pull' })).resolves.toMatchObject({ executed: true, ok: true });
  await expect(rootPorts.gitExec({ instanceId: remoteHostId, action: 'write', subcommand: 'pull', args: ['--ff-only'] })).resolves.toMatchObject({ executed: true, ok: true });
  expect(mekaWorkspaceSync).toHaveBeenNthCalledWith(1, 'ws-git', { scope: 'git', gitMode: 'fetch', callerAgentSessionId: 'psb-git' }, expect.any(AbortSignal));
  expect(mekaWorkspaceSync).toHaveBeenNthCalledWith(2, 'ws-git', { scope: 'git', gitMode: 'fetch', callerAgentSessionId: 'psb-git' }, expect.any(AbortSignal));
  expect(mekaWorkspaceSync).toHaveBeenNthCalledWith(3, 'ws-git', { scope: 'git', gitMode: 'sync', allowWhileDesktopOpen: true, callerAgentSessionId: 'psb-git' }, expect.any(AbortSignal));
  expect(mekaWorkspaceSync).toHaveBeenNthCalledWith(4, 'ws-git', { scope: 'git', gitMode: 'sync', allowWhileDesktopOpen: true, callerAgentSessionId: 'psb-git' }, expect.any(AbortSignal));

  candidates = [subGitA];
  const singleSubPorts = await openPorts();
  await expect(singleSubPorts.resolveGitExecInstance?.()).resolves.toEqual({ instanceId: remoteHostId, submodulePath: 'sub/a' });

  candidates = [subGitA, subGitB];
  const multiSubPorts = await openPorts();
  await expect(multiSubPorts.resolveGitExecInstance?.()).rejects.toMatchObject({
    code: 'MEKA_REVIEW_INVALID_INPUT',
    message: expect.stringContaining('sub/a, sub/b'),
  });

  const mcprScope = { kind: 'remote_mcpr_project', remoteProjectId: 'inst-1' };
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId: 'mcpr:inst-1', workingDir: '/work', originScope: mcprScope });
  mocks.workspaces.mockResolvedValue({ originSessionId: 'mcpr-pull', originScope: mcprScope, localCandidates: [], linkedRemoteWorkspaces: [] });
  const mcprPorts = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId: 'mcpr-pull', remoteHostId: 'mcpr:inst-1', workingDir: '/work' }, new AbortController().signal);
  await expect(mcprPorts.gitExec({ instanceId: 'inst-1', action: 'pull' })).rejects.toMatchObject({
    code: 'GIT_PULL_UNSUPPORTED_ON_MCPR',
    message: expect.stringContaining('@{upstream}'),
  });
  await expect(mcprPorts.gitExec({ instanceId: 'inst-1', action: 'write', subcommand: 'pull' })).rejects.toMatchObject({
    code: 'GIT_PULL_UNSUPPORTED_ON_MCPR',
    message: expect.stringContaining('@{upstream}'),
  });
});

it('keeps legacy remote P4 read-only ops on control plane and routes write/management ops to executeRemoteP4', async () => {
  const sessionId = 'legacy-p4-split';
  const remoteHostId = 'psb:ws-legacy';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-legacy', psbSessionId: 'psb-legacy' };
  const mekaWorkspaceVcs = vi.fn(async (req: { action: string }) => {
    if (req.action === 'readCatalogue') {
      return { kind: 'catalogue', repositories: [{ id: 'p4:game', kind: 'p4', relPath: 'game', label: 'Game P4', rootCheckout: false }] };
    }
    return { kind: 'repository', snapshot: { scannedAt: 1, changes: [] } };
  });
  const mekaWorkspaceP4Query = vi.fn(async (
    _workspaceId: string,
    body: { action: string },
  ) => ({ ok: true, action: body.action, stdout: `cp-${body.action}` }));
  const mekaWorkspaceSync = vi.fn();
  const mekaWorkspaceP4FileAction = vi.fn();
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-legacy', psbSessionId: 'psb-legacy' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue({ isolationMode: 'legacy', ephemeral: false }),
    mekaWorkspaceVcs,
    mekaWorkspaceAgentFileDiff: vi.fn(),
    mekaWorkspaceP4Query,
    mekaWorkspaceSync,
    mekaWorkspaceP4FileAction,
  });
  mocks.tunnelExec.mockClear();
  mocks.tunnelExec.mockImplementation(async (_host, request: { cmd: string; args?: readonly string[] }) => ({
    exitCode: 0,
    signal: null,
    stdout: request.cmd === 'pwd' ? '/psb/ws\n' : `tunnel-${request.args?.[0] ?? request.cmd}`,
    stderr: '',
  }));

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(ports.p4Exec({ subcommand: 'status', workspacePath: 'game' })).resolves.toMatchObject({ ok: true });
  await expect(ports.p4Exec({ subcommand: 'opened', workspacePath: 'game' })).resolves.toMatchObject({ ok: true });
  await expect(ports.p4Exec({ subcommand: 'diff', workspacePath: 'game' })).resolves.toMatchObject({ ok: true });
  await expect(ports.p4Exec({ subcommand: 'info' })).resolves.toMatchObject({ ok: true, stdout: 'cp-info' });
  await expect(ports.p4Exec({ subcommand: 'client' })).resolves.toMatchObject({ ok: true, stdout: 'cp-client' });
  await expect(ports.p4Exec({ subcommand: 'changes', workspacePath: 'game' })).resolves.toMatchObject({ ok: true, stdout: 'cp-changes' });
  await expect(ports.p4Exec({ subcommand: 'describe', changelist: '123' })).resolves.toMatchObject({ ok: true, stdout: 'cp-describe' });
  expect(mocks.tunnelExec).not.toHaveBeenCalled();

  const writeOps: Array<Parameters<typeof ports.p4Exec>[0]> = [
    { subcommand: 'add', files: ['a.ts'] },
    { subcommand: 'edit', files: ['a.ts'] },
    { subcommand: 'reconcile', files: ['a.ts'] },
    { subcommand: 'reopen', changelist: '123', files: ['a.ts'] },
    { subcommand: 'sync', files: ['a.ts'] },
    { subcommand: 'revert', files: ['a.ts'] },
    { subcommand: 'delete', files: ['a.ts'] },
    { subcommand: 'shelve', changelist: '123', files: ['a.ts'] },
    { subcommand: 'unshelve', changelist: '123', files: ['a.ts'] },
  ];
  for (const op of writeOps) {
    await expect(ports.p4Exec(op)).resolves.toMatchObject({ ok: true, stdout: `tunnel-${op.subcommand}` });
  }
  expect(mekaWorkspaceSync).not.toHaveBeenCalled();
  expect(mekaWorkspaceP4FileAction).not.toHaveBeenCalled();
  const p4Cmds = mocks.tunnelExec.mock.calls
    .map(call => call[1] as { cmd: string; args?: readonly string[] })
    .filter(req => req.cmd === 'p4')
    .map(req => req.args?.[0]);
  expect(p4Cmds).toEqual(['add', 'edit', 'reconcile', 'reopen', 'sync', 'revert', 'delete', 'shelve', 'unshelve']);
});

it('fails closed when resolvePsbWorkspaceContext returns null and never falls back to raw shell', async () => {
  const sessionId = 'null-ws-ctx-session';
  const remoteHostId = 'psb:ws-null-ctx';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-null-ctx', psbSessionId: 'psb-null-ctx' };
  const mekaWorkspaceSync = vi.fn();
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-null-ctx', psbSessionId: 'psb-null-ctx' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue(null),
    mekaWorkspaceVcs: vi.fn(),
    mekaWorkspaceAgentFileDiff: vi.fn(),
    mekaWorkspaceP4Query: vi.fn(),
    mekaWorkspaceSync,
    mekaWorkspaceP4FileAction: vi.fn(),
  });
  mocks.tunnelExec.mockClear();

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(ports.p4Exec({ subcommand: 'edit', files: ['a.ts'] })).rejects.toMatchObject({ code: 'MEKA_VCS_UNAVAILABLE' });
  await expect(ports.p4Exec({ subcommand: 'status' })).rejects.toMatchObject({ code: 'MEKA_VCS_UNAVAILABLE' });
  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'fetch' })).rejects.toMatchObject({ code: 'MEKA_VCS_UNAVAILABLE' });
  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'pull' })).rejects.toMatchObject({ code: 'MEKA_VCS_UNAVAILABLE' });
  await expect(ports.prepareReviewTarget({ vcsKind: 'p4_review', scope: { files: ['a.ts'] } })).rejects.toMatchObject({ code: 'MEKA_VCS_UNAVAILABLE' });
  expect(mocks.tunnelExec).not.toHaveBeenCalled();
  expect(mekaWorkspaceSync).not.toHaveBeenCalled();
});

it('routes legacy numbered changelist P4 queries to executeRemoteP4 and enforces isolated gitExec boundaries', async () => {
  const sessionId = 'legacy-cl-and-git-boundary';
  const remoteHostId = 'psb:ws-boundary';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-boundary', psbSessionId: 'psb-boundary' };
  let isolationMode: 'legacy' | 'isolated' = 'legacy';
  const mekaWorkspaceVcs = vi.fn(async () => ({ kind: 'readFailed' as const }));
  let abortOnSync = false;
  const controller = new AbortController();
  const mekaWorkspaceSync = vi.fn(async () => {
    if (abortOnSync) controller.abort(new Error('aborted during git sync'));
    return { ok: true, inProgress: false, operationId: 'op-gb', syncState: 'synced', summaryZh: '同步完成' };
  });
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-boundary', psbSessionId: 'psb-boundary' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn(async () => ({ workspaceId: 'ws-boundary', isolationMode, ephemeral: false })),
    mekaWorkspaceVcs,
    mekaWorkspaceAgentFileDiff: vi.fn(),
    mekaWorkspaceP4Query: vi.fn(),
    mekaWorkspaceSync,
    mekaWorkspaceP4FileAction: vi.fn(),
  });
  mocks.tunnelExec.mockClear();
  mocks.tunnelExec.mockImplementation(async (_host, request: { cmd: string; args?: readonly string[] }) => ({
    exitCode: 0,
    signal: null,
    stdout: request.cmd === 'pwd' ? '/psb/ws\n' : `tunnel-${(request.args ?? []).join(' ')}`,
    stderr: '',
  }));

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, controller.signal);
  await expect(ports.p4Exec({ subcommand: 'opened', changelist: '9876' })).resolves.toMatchObject({
    ok: true,
    stdout: 'tunnel-opened -c 9876 ./...',
  });
  expect(mekaWorkspaceVcs).not.toHaveBeenCalled();

  await expect(ports.p4Exec({ subcommand: 'status' })).resolves.toMatchObject({
    ok: true,
    stdout: 'tunnel-opened ./...',
  });
  expect(mekaWorkspaceVcs).toHaveBeenCalledWith({ action: 'readCatalogue', workspaceId: 'ws-boundary' });

  isolationMode = 'isolated';
  await expect(
    ports.gitExec({ instanceId: remoteHostId, action: 'write', subcommand: 'fetch', args: ['--all'] }),
  ).rejects.toMatchObject({ code: 'MEKA_VCS_INVALID_INPUT' });
  await expect(
    ports.gitExec({ instanceId: remoteHostId, action: 'fetch', submodulePath: 'sub/a' }),
  ).rejects.toMatchObject({ code: 'MEKA_VCS_INVALID_INPUT' });
  await expect(
    ports.gitExec({ instanceId: remoteHostId, action: 'pull', submodulePath: 'sub/a' }),
  ).rejects.toMatchObject({ code: 'MEKA_VCS_INVALID_INPUT' });
  expect(mekaWorkspaceSync).not.toHaveBeenCalled();

  abortOnSync = true;
  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'fetch' })).rejects.toThrow('aborted during git sync');
  expect(mekaWorkspaceSync).toHaveBeenCalledOnce();
});

it('refreshes listP4Workspaces once when the cached candidate list is empty', async () => {
  const sessionId = 'empty-p4-cache-refresh';
  const remoteHostId = 'psb:ws-refresh';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-refresh', psbSessionId: 'psb-refresh' };
  const candidate = {
    sessionId, sourceKind: 'main_session', sourceSessionIds: [sessionId],
    targetType: 'psb_remote_p4', repoKey: 'p4:SAGA', targetKey: 'psb:ws-refresh::p4:game',
    workspaceId: 'ws-refresh', repositoryId: 'p4:game', displayName: 'Game P4',
    vcsState: 'ready', hasChanges: false, depotRoot: '//depot/game', changedFiles: [],
  };
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-refresh', psbSessionId: 'psb-refresh' }],
  });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [] } });
    }
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({
        data: { projectKey: 'SAGA', batchId: 'b-ref', candidates: body.refreshRemoteVcs ? [candidate] : [] },
      });
    }
    return Response.json({ data: {} });
  }));

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const first = await ports.listP4Workspaces?.();
  const second = await ports.listP4Workspaces?.();
  const expected = [{ workspaceId: 'psb:ws-refresh::p4:game', name: 'Game P4', repoKey: 'p4:SAGA', repositoryId: 'p4:game', source: 'psb' }];
  expect(first).toEqual(expected);
  expect(second).toEqual(expected);
  expect(resolveRefreshFlags).toEqual([false, true]);
});

it('disambiguates nested PSB remote_workspace Git repos with rootCheckout=true and shared targetKey across exec, pick, and publish', async () => {
  const sessionId = 'psb-nested-saga2';
  const remoteHostId = 'psb:psb-saga2';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-saga2', psbSessionId: 'psb-saga2' };
  const serverCandidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-saga2', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server',
    sourceKind: 'main_session', workspaceId: 'ws-saga2', repositoryId: 'git:saga2_server',
    rootCheckout: true, displayName: 'saga2_server', vcsState: 'ready', branch: 'saga-117/place-limit-by-space', targetBranch: 'main',
    changedFiles: [{ path: 'game/furniture.go', action: 'edit' }],
  };
  const protoCandidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-saga2', repoKey: 'gitlab:ttdbl3/protocol',
    sourceKind: 'main_session', workspaceId: 'ws-saga2', repositoryId: 'git:saga2_server/protocol',
    rootCheckout: false, displayName: 'protocol', vcsState: 'ready', branch: 'saga-117/place-limit-by-space', targetBranch: 'main',
    changedFiles: [{ path: 'furniture.proto', action: 'edit' }],
  };
  const reviewer = { id: 'xiedi', name: '谢迪', email: 'xiedi@example.invalid', disciplines: ['program'] };
  const publishBodies: Array<Record<string, unknown>> = [];
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-saga2', psbSessionId: 'psb-saga2' }],
  });
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [{ key: 'SAGA-117', summary: 'Place limit', status: 'Open' }] } });
    }
    if (url.pathname === '/api/people') return Response.json({ data: { items: [reviewer] } });
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { jiraKey?: string } : {};
      return Response.json({ data: { projectKey: 'SAGA', jiraKey: body.jiraKey ?? null, batchId: 'b-saga2', candidates: [serverCandidate, protoCandidate] } });
    }
    if (url.pathname === '/api/auto-review/psb-git/publish') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      publishBodies.push(body);
      return Response.json({ data: {
        repoKey: body.repoKey, mergeRequestIid: 100 + publishBodies.length,
        mergeRequestUrl: `https://git.example.test/ttdbl3/repo/-/merge_requests/${100 + publishBodies.length}`,
        sourceBranch: 'saga-117/place-limit-by-space', targetBranch: 'main', commitSha: 'a'.repeat(40),
      } });
    }
    if (url.pathname === '/api/auto-review/runs/batch') {
      const body = JSON.parse(String(init?.body)) as { batchId: string; items: Array<{ repoKey: string; targetKey: string }> };
      return Response.json({ data: {
        batchId: body.batchId,
        runs: body.items.map((item, idx) => ({
          attached: false, run: { id: 'run-saga2-' + idx, repoKey: item.repoKey, targetKey: item.targetKey, pipelineStage: 'collecting' },
        })),
      } });
    }
    return Response.json({ data: {} });
  }));

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const instances = await ports.listGitInstances();
  expect(instances).toEqual([
    { instanceId: 'psb:ws-saga2::git:saga2_server', name: 'saga2_server', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', submodulePath: 'saga2_server', source: 'psb' },
    { instanceId: 'psb:ws-saga2::git:saga2_server/protocol', name: 'protocol', repoKey: 'gitlab:ttdbl3/protocol', submodulePath: 'saga2_server/protocol', source: 'psb' },
  ]);
  await expect(ports.resolveGitInstance('saga2_server')).resolves.toEqual({ instanceId: 'psb:ws-saga2::git:saga2_server' });
  await expect(ports.resolveGitInstance('saga2_server/protocol')).resolves.toEqual({ instanceId: 'psb:ws-saga2::git:saga2_server/protocol' });
  await expect(ports.resolveGitExecInstance?.()).rejects.toMatchObject({
    code: 'MEKA_REVIEW_INVALID_INPUT',
    message: expect.stringContaining('saga2_server, saga2_server/protocol'),
  });
  await expect(ports.resolveGitExecInstance?.('psb:ws-saga2::git:saga2_server')).resolves.toEqual({
    instanceId: remoteHostId, submodulePath: 'saga2_server',
  });
  await expect(ports.resolveGitExecInstance?.('psb:ws-saga2::git:saga2_server', 'protocol')).resolves.toEqual({
    instanceId: remoteHostId, submodulePath: 'saga2_server/protocol',
  });

  const preparedServer = await ports.prepareReviewTarget({ vcsKind: 'gitlab_mr', scope: { instanceId: 'psb:ws-saga2', submodulePath: 'saga2_server' } });
  expect(preparedServer).toEqual({
    vcsKind: 'gitlab_mr',
    scope: { instanceId: 'psb:ws-saga2::git:saga2_server', instanceName: 'saga2_server', submodulePath: 'saga2_server' },
  });
  const preparedProto = await ports.prepareReviewTarget({ vcsKind: 'gitlab_mr', scope: { instanceId: 'psb:ws-saga2::git:saga2_server', submodulePath: 'protocol' } });
  expect(preparedProto).toEqual({
    vcsKind: 'gitlab_mr',
    scope: { instanceId: 'psb:ws-saga2::git:saga2_server/protocol', instanceName: 'protocol', submodulePath: 'saga2_server/protocol' },
  });

  const identity = { jiraKey: 'SAGA-117', jiraTitle: 'Place limit', reviewers: [reviewer] };
  const serverReceipt = await ports.gitReview(
    { instanceId: 'psb:ws-saga2::git:saga2_server', submodulePath: 'saga2_server', jiraKey: 'SAGA-117', summary: 'Limit by space', description: 'Server limit', reviewers: [reviewer.email] },
    identity,
    vi.fn(),
  );
  const protoReceipt = await ports.gitReview(
    { instanceId: 'psb:ws-saga2::git:saga2_server/protocol', submodulePath: 'saga2_server/protocol', jiraKey: 'SAGA-117', summary: 'Limit proto', description: 'Proto update', reviewers: [reviewer.email] },
    identity,
    vi.fn(),
  );
  expect(serverReceipt.publishStatus).toBe('created');
  expect(protoReceipt.publishStatus).toBe('created');
  expect(publishBodies.map(body => ({ workspaceId: body.workspaceId, repositoryId: body.repositoryId, selectedPaths: body.selectedPaths }))).toEqual([
    { workspaceId: 'psb:ws-saga2', repositoryId: 'git:saga2_server', selectedPaths: ['game/furniture.go'] },
    { workspaceId: 'psb:ws-saga2', repositoryId: 'git:saga2_server/protocol', selectedPaths: ['furniture.proto'] },
  ]);
});

it('diagnoses already-committed clean PSB Git repos before modal and during publish, refreshes empty Git cache, and supports per-repo isolated fetch/pull', async () => {
  const sessionId = 'psb-committed-git';
  const remoteHostId = 'psb:psb-committed';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-committed', psbSessionId: 'psb-committed' };
  const cleanCommittedCandidate = {
    sessionId, targetType: 'psb_remote_git', targetKey: 'psb:ws-committed::git:saga2_server',
    repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', sourceKind: 'main_session',
    workspaceId: 'ws-committed', repositoryId: 'git:saga2_server', rootCheckout: true,
    displayName: 'saga2_server', vcsState: 'ready', branch: 'saga-117/place-limit-by-space', targetBranch: 'main',
    changedFiles: [],
  };
  const reviewer = { id: 'xiedi', name: '谢迪', email: 'xiedi@example.invalid', disciplines: ['program'] };
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  const mekaWorkspaceVcs = vi.fn(async (req: { action: string; repositoryId?: string }) => {
    if (req.action === 'readCatalogue') {
      return {
        kind: 'catalogue' as const,
        repositories: [{ id: 'git:saga2_server', kind: 'git' as const, relPath: 'saga2_server', label: 'saga2_server', rootCheckout: true, available: true }],
        singleRepositorySnapshot: true,
        filesSupported: true,
        verifiedGitRevert: true,
        repositorySyncActions: ['fetch', 'pull'] as const,
      };
    }
    return { kind: 'accepted' as const, operationId: 'op-sync-1', resultZh: `${req.action} saga2_server 完成` };
  });
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-committed', psbSessionId: 'psb-committed' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue({ workspaceId: 'ws-committed', isolationMode: 'isolated', ephemeral: false }),
    mekaWorkspaceVcs,
    mekaWorkspaceSync: vi.fn(),
  });
  const diffRanges: string[] = [];
  mocks.tunnelExec.mockClear();
  mocks.tunnelExec.mockImplementation(async (_host, request: { cmd: string; args?: readonly string[] }) => {
    if (request.cmd === 'pwd') return { exitCode: 0, signal: null, stdout: '/psb/ws\n', stderr: '' };
    const args = request.args ?? [];
    if (args.includes('--show-prefix')) return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    if (args.includes('rev-list')) {
      const range = args[args.length - 1] ?? '';
      if (range === '@{upstream}..HEAD') return { exitCode: 1, signal: null, stdout: '', stderr: 'no upstream' };
      return { exitCode: 0, signal: null, stdout: '2\n', stderr: '' };
    }
    if (args.includes('merge-base')) return { exitCode: 0, signal: null, stdout: 'a1b2c3d4e5f67890abcdef1234567890abcdef12\n', stderr: '' };
    if (args.includes('--name-only')) {
      diffRanges.push(args[args.length - 1] ?? '');
      return { exitCode: 0, signal: null, stdout: 'game/furniture.go\nprotocol\n', stderr: '' };
    }
    if (args.includes('commit')) return { exitCode: 0, signal: null, stdout: '[saga-117 abc1234] msg\n', stderr: '' };
    return { exitCode: 0, signal: null, stdout: '', stderr: '' };
  });
  let returnCandidateOnRefresh = true;
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [{ key: 'SAGA-117', summary: 'Place limit', status: 'Open' }] } });
    }
    if (url.pathname === '/api/people') return Response.json({ data: { items: [reviewer] } });
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean; jiraKey?: string } : {};
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({
        data: {
          projectKey: 'SAGA',
          jiraKey: body.jiraKey ?? null,
          batchId: 'b-commit',
          candidates: body.refreshRemoteVcs && returnCandidateOnRefresh ? [cleanCommittedCandidate] : [],
        },
      });
    }
    return Response.json({ data: {} });
  }));

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const instances = await ports.listGitInstances();
  expect(instances).toEqual([
    { instanceId: 'psb:ws-committed::git:saga2_server', name: 'saga2_server', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', submodulePath: 'saga2_server', source: 'psb' },
  ]);
  expect(resolveRefreshFlags).toEqual([false, true]);

  await expect(ports.prepareReviewTarget({
    vcsKind: 'gitlab_mr',
    scope: { instanceId: 'psb:ws-committed::git:saga2_server', submodulePath: 'saga2_server' },
  })).rejects.toMatchObject({
    details: {
      code: 'PSB_GIT_CHANGES_ALREADY_COMMITTED',
      summary: expect.stringContaining('已有 2 个本地提交'),
      suggestedActions: expect.arrayContaining([expect.stringContaining('reset", args: ["--soft", "a1b2c3d4e5f6"]')]),
    },
  });
  expect(diffRanges).toEqual(['origin/main...HEAD']);

  await expect(ports.gitReview(
    {
      instanceId: 'psb:ws-committed::git:saga2_server',
      submodulePath: 'saga2_server',
      paths: ['game/furniture.go'],
      jiraKey: 'SAGA-117',
      summary: 'Limit',
      description: 'Details',
      reviewers: [reviewer.email],
    },
    { jiraKey: 'SAGA-117', jiraTitle: 'Place limit', reviewers: [reviewer] },
    vi.fn(),
  )).rejects.toMatchObject({
    details: { code: 'PSB_GIT_CHANGES_ALREADY_COMMITTED' },
  });

  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'fetch', submodulePath: 'saga2_server' })).resolves.toMatchObject({
    executed: true, ok: true, operationId: 'op-sync-1', stdout: 'fetch saga2_server 完成',
  });
  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'pull', submodulePath: 'saga2_server' })).resolves.toMatchObject({
    executed: true, ok: true, operationId: 'op-sync-1', stdout: 'pull saga2_server 完成',
  });
  expect(mekaWorkspaceVcs).toHaveBeenCalledWith({ action: 'fetch', workspaceId: 'ws-committed', repositoryId: 'git:saga2_server' });
  expect(mekaWorkspaceVcs).toHaveBeenCalledWith({ action: 'pull', workspaceId: 'ws-committed', repositoryId: 'git:saga2_server' });

  await expect(ports.gitExec({
    instanceId: remoteHostId, action: 'write', subcommand: 'commit', args: ['-m', 'test'], submodulePath: 'saga2_server',
  })).resolves.toMatchObject({
    executed: true, ok: true, reviewNote: expect.stringContaining('reset --soft'),
  });

  returnCandidateOnRefresh = false;
  const freshPorts = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(freshPorts.resolveGitExecInstance?.()).resolves.toEqual({
    instanceId: remoteHostId, submodulePath: 'saga2_server',
  });
});

it('refreshes PSB Git instances once when cached candidates contain an unresolved submodule repoKey', async () => {
  const sessionId = 'session-psb-unresolved-sub';
  const remoteHostId = 'psb:psb-session-unresolved-sub';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-unresolved', psbSessionId: 'psb-session-unresolved-sub' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-unresolved', psbSessionId: 'psb-session-unresolved-sub' }],
  });
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [] } });
    }
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      const refresh = Boolean(body.refreshRemoteVcs);
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({
        data: {
          projectKey: 'SAGA',
          batchId: 'b-unresolved',
          candidates: [
            {
              targetType: 'psb_remote_git',
              repoKey: 'gitlab:ttdbl3/server/ttdbl3_server',
              targetKey: 'psb:ws-unresolved',
              workspaceId: 'ws-unresolved',
              repositoryId: 'git:saga2_server',
              rootCheckout: true,
              displayName: 'saga2_server',
              sourceKind: 'main_session',
              sessionId,
              vcsState: 'ready',
              changedFiles: [],
            },
            {
              targetType: 'psb_remote_git',
              repoKey: refresh ? 'gitlab:ttdbl3/ttdbl3_proto' : 'gitlab:ttdbl3/server/ttdbl3_server/unresolved-ce7349474acfc1bb',
              targetKey: 'psb:ws-unresolved::git:saga2_server/proto/game',
              workspaceId: 'ws-unresolved',
              repositoryId: 'git:saga2_server/proto/game',
              rootCheckout: false,
              displayName: 'saga2_server/proto/game',
              sourceKind: 'main_session',
              sessionId,
              vcsState: 'ready',
              changedFiles: [],
            },
          ],
        },
      });
    }
    return Response.json({ data: {} });
  }));
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const instances = await ports.listGitInstances?.();
  expect(resolveRefreshFlags).toEqual([false, true]);
  expect(instances).toEqual([
    { instanceId: 'psb:ws-unresolved::git:saga2_server', name: 'saga2_server', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', submodulePath: 'saga2_server', source: 'psb' },
    { instanceId: 'psb:ws-unresolved::git:saga2_server/proto/game', name: 'saga2_server/proto/game', repoKey: 'gitlab:ttdbl3/ttdbl3_proto', submodulePath: 'saga2_server/proto/game', source: 'psb' },
  ]);
  const cachedInstances = await ports.listGitInstances?.();
  expect(cachedInstances).toEqual(instances);
  expect(resolveRefreshFlags).toEqual([false, true]);
});

it('refreshes and does not cache scanning PSB Git candidates when remoteScanPending is true', async () => {
  const sessionId = 'session-psb-scanning';
  const remoteHostId = 'psb:psb-session-scanning';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-scanning', psbSessionId: 'psb-session-scanning' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-scanning', psbSessionId: 'psb-session-scanning' }],
  });
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [] } });
    }
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      const refresh = Boolean(body.refreshRemoteVcs);
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({
        data: {
          projectKey: 'SAGA',
          batchId: 'b-scanning',
          remoteScanPending: !refresh,
          candidates: refresh
            ? [
                {
                  targetType: 'psb_remote_git',
                  repoKey: 'gitlab:ttdbl3/server/ttdbl3_server',
                  targetKey: 'psb:ws-scanning',
                  workspaceId: 'ws-scanning',
                  repositoryId: 'git:saga2_server',
                  rootCheckout: true,
                  displayName: 'saga2_server',
                  sourceKind: 'main_session',
                  sessionId,
                  vcsState: 'ready',
                  changedFiles: [{ path: 'a.go', action: 'edit' }],
                },
                {
                  targetType: 'psb_remote_git',
                  repoKey: 'gitlab:ttdbl3/ttdbl3_proto',
                  targetKey: 'psb:ws-scanning::git:saga2_server/proto/game',
                  workspaceId: 'ws-scanning',
                  repositoryId: 'git:saga2_server/proto/game',
                  rootCheckout: false,
                  displayName: 'saga2_server/proto/game',
                  sourceKind: 'main_session',
                  sessionId,
                  vcsState: 'ready',
                  changedFiles: [],
                },
              ]
            : [
                {
                  targetType: 'psb_remote_git',
                  repoKey: 'gitlab:ttdbl3/server/ttdbl3_server',
                  targetKey: 'psb:ws-scanning',
                  workspaceId: 'ws-scanning',
                  repositoryId: 'git:saga2_server',
                  rootCheckout: true,
                  displayName: 'saga2_server',
                  sourceKind: 'main_session',
                  sessionId,
                  vcsState: 'scanning',
                  changedFiles: [],
                },
              ],
        },
      });
    }
    return Response.json({ data: {} });
  }));
  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  const instances = await ports.listGitInstances?.();
  expect(resolveRefreshFlags).toEqual([false, true]);
  expect(instances).toEqual([
    { instanceId: 'psb:ws-scanning::git:saga2_server', name: 'saga2_server', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', submodulePath: 'saga2_server', source: 'psb' },
    { instanceId: 'psb:ws-scanning::git:saga2_server/proto/game', name: 'saga2_server/proto/game', repoKey: 'gitlab:ttdbl3/ttdbl3_proto', submodulePath: 'saga2_server/proto/game', source: 'psb' },
  ]);
});

it('falls back to whole-workspace sync for a sole nested Git repo on isolated workspaces when per-repo sync is unsupported', async () => {
  const sessionId = 'session-psb-sole-nested-sync';
  const remoteHostId = 'psb:psb-sole-nested-sync';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-sole', psbSessionId: 'psb-sole-nested-sync' };
  const mekaWorkspaceVcs = vi.fn(async (req: { action: string }) => {
    if (req.action === 'readCatalogue') {
      return {
        kind: 'catalogue' as const,
        repositories: [{ id: 'git:saga2_server', kind: 'git' as const, relPath: 'saga2_server', label: 'saga2_server', rootCheckout: true, available: true }],
        singleRepositorySnapshot: false,
        filesSupported: true,
        verifiedGitRevert: true,
      };
    }
    return { kind: 'rejected' as const };
  });
  const mekaWorkspaceSync = vi.fn(async () => ({
    ok: true, inProgress: false, operationId: 'op-ws-fallback', syncState: 'synced', summaryZh: '整仓同步完成',
  }));
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-sole', psbSessionId: 'psb-sole-nested-sync' }],
  });
  mocks.remoteService.mockReturnValue({
    resolvePsbWorkspaceContext: vi.fn().mockResolvedValue({ workspaceId: 'ws-sole', isolationMode: 'isolated', ephemeral: false }),
    mekaWorkspaceVcs,
    mekaWorkspaceSync,
  });

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(ports.gitExec({ instanceId: remoteHostId, action: 'fetch', submodulePath: 'saga2_server' })).resolves.toMatchObject({
    ok: true,
    operationId: 'op-ws-fallback',
  });
  expect(mekaWorkspaceVcs).toHaveBeenCalledTimes(1);
  expect(mekaWorkspaceSync).toHaveBeenCalledWith(
    'ws-sole',
    { scope: 'git', gitMode: 'fetch', callerAgentSessionId: 'psb-sole-nested-sync' },
    expect.any(AbortSignal),
  );
});

it('probes upstream before targetBranch, blocks reset past pushed commits, refreshes stale cache in prepareReviewTarget, and coalesces persistent unresolved refreshes', async () => {
  const sessionId = 'session-psb-upstream-and-stale';
  const remoteHostId = 'psb:psb-upstream-and-stale';
  const originScope = { kind: 'remote_workspace', workspaceId: 'ws-up', psbSessionId: 'psb-upstream-and-stale' };
  mocks.auth.mockReturnValue({ isAuthenticated: true, dataOwnerId: 'owner', user: { id: 'member', membershipKind: 'org', orgSlug: 'test-org' } });
  mocks.readOrigin.mockResolvedValue({ status: 'active', remoteHostId, workingDir: '/psb/ws', originScope });
  mocks.workspaces.mockResolvedValue({
    originSessionId: sessionId, originScope, localCandidates: [],
    linkedRemoteWorkspaces: [{ sessionId, sourceSessionIds: [sessionId], sourceKind: 'main_session', workspaceId: 'ws-up', psbSessionId: 'psb-upstream-and-stale' }],
  });
  const resolveRefreshFlags: Array<boolean | undefined> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/api/submissions/jira/issues') {
      return Response.json({ data: { projectKey: 'SAGA', source: 'live', items: [] } });
    }
    if (url.pathname === '/api/auto-review/candidates/resolve') {
      const body = init?.body ? JSON.parse(String(init.body)) as { refreshRemoteVcs?: boolean } : {};
      const refresh = Boolean(body.refreshRemoteVcs);
      resolveRefreshFlags.push(body.refreshRemoteVcs);
      return Response.json({
        data: {
          projectKey: 'SAGA',
          batchId: 'b-up',
          candidates: [
            {
              targetType: 'psb_remote_git',
              repoKey: 'gitlab:ttdbl3/server/ttdbl3_server',
              targetKey: 'psb:ws-up',
              workspaceId: 'ws-up',
              repositoryId: 'git:saga2_server',
              rootCheckout: true,
              displayName: 'saga2_server',
              sourceKind: 'main_session',
              sessionId,
              vcsState: 'ready',
              branch: 'feat/pushed',
              targetBranch: 'develop',
              changedFiles: refresh ? [] : [{ path: 'stale.go', action: 'edit' }],
            },
            {
              targetType: 'psb_remote_git',
              repoKey: 'gitlab:ttdbl3/server/ttdbl3_server/unresolved-deadbeef',
              targetKey: 'psb:ws-up::git:saga2_server/proto/game',
              workspaceId: 'ws-up',
              repositoryId: 'git:saga2_server/proto/game',
              rootCheckout: false,
              displayName: 'saga2_server/proto/game',
              sourceKind: 'main_session',
              sessionId,
              vcsState: 'ready',
              changedFiles: [],
            },
          ],
        },
      });
    }
    return Response.json({ data: {} });
  }));

  let upstreamAhead = '0\n';
  mocks.tunnelExec.mockClear();
  mocks.tunnelExec.mockImplementation(async (_host, request: { cmd: string; args?: readonly string[] }) => {
    if (request.cmd === 'pwd') return { exitCode: 0, signal: null, stdout: '/psb/ws\n', stderr: '' };
    const args = request.args ?? [];
    if (args.includes('--show-prefix')) return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    if (args.includes('rev-list')) {
      const range = args[args.length - 1] ?? '';
      if (range === '@{upstream}..HEAD') return { exitCode: 0, signal: null, stdout: upstreamAhead, stderr: '' };
      if (range === 'origin/release..HEAD') return { exitCode: 0, signal: null, stdout: '3\n', stderr: '' };
      return { exitCode: 0, signal: null, stdout: '0\n', stderr: '' };
    }
    if (args.includes('merge-base')) return { exitCode: 0, signal: null, stdout: 'deadbeef1234567890abcdef1234567890abcdef\n', stderr: '' };
    if (args.includes('--name-only')) return { exitCode: 0, signal: null, stdout: 'server.go\n', stderr: '' };
    return { exitCode: 0, signal: null, stdout: '', stderr: '' };
  });

  const ports = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await ports.listGitInstances();
  await ports.listGitInstances();
  expect(resolveRefreshFlags).toEqual([false, true]);

  await expect(ports.prepareReviewTarget({
    vcsKind: 'gitlab_mr',
    scope: { instanceId: 'psb:ws-up::git:saga2_server', targetBranch: 'release' },
  })).rejects.toMatchObject({
    details: {
      code: 'PSB_GIT_CHANGES_ALREADY_COMMITTED',
      summary: expect.stringContaining('已推送至跟踪分支'),
      suggestedActions: [expect.stringContaining('切勿对其执行 git reset --soft')],
    },
  });

  upstreamAhead = '1\n';
  const freshPorts = await mocks.setNativePorts.mock.lastCall![0]!.open({ sessionId, remoteHostId, workingDir: '/psb/ws' }, new AbortController().signal);
  await expect(freshPorts.prepareReviewTarget({
    vcsKind: 'gitlab_mr',
    scope: { instanceId: 'psb:ws-up::git:saga2_server', targetBranch: 'release' },
  })).rejects.toMatchObject({
    details: {
      code: 'PSB_GIT_CHANGES_ALREADY_COMMITTED',
      summary: expect.stringContaining('相对 @{upstream} 已有 1 个本地提交'),
      suggestedActions: expect.arrayContaining([expect.stringContaining('reset", args: ["--soft", "deadbeef1234"]')]),
    },
  });
});
