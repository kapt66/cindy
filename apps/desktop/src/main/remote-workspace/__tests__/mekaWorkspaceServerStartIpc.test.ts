import { beforeEach, expect, it, vi } from 'vitest';
import { MEKA_WORKSPACE_SERVER_START_CHANNEL } from '../../../shared/meka-workspace-server-start';
import { registerMekaWorkspaceServerStartIpc } from '../mekaWorkspaceServerStartIpc';
import { createPsbApi, PSB_WORKSPACE_SERVER_START_GUARD } from '../psbClient';
import type { AuthState } from '../../authManager';

const ports = vi.hoisted(() => ({
  handle: vi.fn(),
  assertRenderer: vi.fn(),
  readSession: vi.fn(),
  sessionStatus: vi.fn(),
  workspaceServerStatus: vi.fn(),
  workspaceServerAction: vi.fn(),
  workspaceServerOperation: vi.fn(),
  router: vi.fn(),
  readSettings: vi.fn(),
  callGhostTool: vi.fn(),
  findGhost: vi.fn(),
  project: vi.fn(),
  owner: vi.fn(),
  boundaryPending: vi.fn(),
  stableScope: vi.fn(),
  ownerScopedPath: vi.fn(),
}));

vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(), readFileSync: ports.readSettings }));
vi.mock('electron', () => ({ app: { getPath: () => '.' }, ipcMain: { handle: ports.handle } }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: ports.assertRenderer }));
vi.mock('../../appSessionState.js', () => ({
  activeStableOwnerScopeKey: ports.stableScope,
  isAppSessionBoundaryPending: ports.boundaryPending,
  ownerScopedUserDataPath: ports.ownerScopedPath,
}));
vi.mock('../../authManager.js', () => ({ getAuthState: ports.owner }));
vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({ drizzle: { select: () => ({
    from: () => ({ where: () => ({ limit: ports.readSession }) }),
  }) } }),
}));
vi.mock('../../localDb/schema.js', async () => {
  const { sqliteTable, text } = await import('drizzle-orm/sqlite-core');
  return { sessions: sqliteTable('sessions', { id: text('id') }) };
});
vi.mock('../../cindy-brain/index.js', () => ({
  findGhostForInstanceId: ports.findGhost, getGhostPipeDispatcher: () => ({ callGhostTool: ports.callGhostTool }),
}));
vi.mock('../../cindy-brain/ghostWorkdirPrefs.js', () => ({ isGhostDisabledForWorkdir: () => false }));
vi.mock('../../localDb/ipc/mekaProjects.js', () => ({ getMekaProjectById: ports.project }));
vi.mock('../../meka-settings/ipc.js', () => ({ getMekaRouterService: ports.router }));
vi.mock('../index.js', () => ({
  getPsbRemoteService: () => ports,
}));

const input = { sessionId: 'cindy-session', projectId: 'project' };
const status = {
  supported: true, state: 'running', checkout: null, config: null,
  build: null, runtime: null, unity: null, reasonZh: null,
};
const authState = (generation: number) => ({
  isAuthenticated: true, dataOwnerId: 'account', ownerGeneration: generation,
  user: { id: 'membership', orgId: 'org-id', orgSlug: 'org', membershipKind: 'org' },
} as unknown as AuthState);

beforeEach(() => {
  vi.resetAllMocks();
  ports.owner.mockReturnValue(authState(1));
  ports.boundaryPending.mockReturnValue(false);
  ports.stableScope.mockReturnValue('cloud:account:1');
  ports.ownerScopedPath.mockImplementation((...parts: string[]) => ['owners', 'account', ...parts].join('/'));
  ports.readSession.mockResolvedValue([{
    remoteHostId: 'psb:server-session', mekaProjectId: null, mekaRoleId: null,
    agentDeviceId: null, workingDir: '/psb-remote/display-only', status: 'active',
  }]);
  ports.sessionStatus.mockResolvedValue({
    session: { id: 'server-session', workspaceId: 'verified-workspace' },
    workspace: { id: 'verified-workspace' },
  });
  ports.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: { ...status, state: 'stopped' } });
  ports.workspaceServerAction.mockResolvedValue({ kind: 'accepted', operationId: 'issued-operation' });
  ports.workspaceServerOperation.mockResolvedValue({
    kind: 'operation', view: {
      operationId: 'issued-operation', state: 'succeeded',
      result: { action: 'start', status, resultZh: 'Running', errorZh: null },
    },
  });
  registerMekaWorkspaceServerStartIpc();
});

function invoke(body: object) {
  const [channel, handler] = ports.handle.mock.lastCall!;
  expect(channel).toBe(MEKA_WORKSPACE_SERVER_START_CHANNEL);
  return handler({}, body);
}

it('starts the workspace named by the authenticated PSB session and uses its issued receipt', async () => {
  const read = await invoke({ ...input, action: 'read', workspaceId: 'renderer-override' });
  expect(read).toEqual({ status: 'ready', instanceId: 'psb-workspace:verified-workspace' });
  await expect(invoke({ ...input, action: 'start', expectedInstanceId: read.instanceId }))
    .resolves.toMatchObject({ status: 'running' });
  expect(ports.assertRenderer).toHaveBeenCalledTimes(2);
  expect(ports.sessionStatus).toHaveBeenCalledWith('server-session');
  expect(ports.workspaceServerAction)
    .toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'verified-workspace', action: 'start',
      [PSB_WORKSPACE_SERVER_START_GUARD]: expect.any(Function) }));
  expect(ports.workspaceServerOperation).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'verified-workspace', operationId: 'issued-operation',
  });
  expect(ports.router).not.toHaveBeenCalled();
});

it('blocks a mismatched or inaccessible server session before status or write', async () => {
  ports.sessionStatus.mockResolvedValueOnce({
    session: { id: 'server-session', workspaceId: 'verified-workspace' },
    workspace: { id: 'different-workspace' },
  }).mockRejectedValueOnce(new Error('FORBIDDEN'));
  for (let attempt = 0; attempt < 2; attempt++) {
    await expect(invoke({ ...input, action: 'start', expectedInstanceId: 'psb-workspace:verified-workspace' }))
      .resolves.toEqual({ status: 'unavailable' });
  }
  expect(ports.workspaceServerStatus).not.toHaveBeenCalled();
  expect(ports.workspaceServerAction).not.toHaveBeenCalled();
  expect(ports.router).not.toHaveBeenCalled();
});

it.each(['owner generation changed', 'owner boundary pending'])('fences the actual PSB POST during a delayed token when %s', async change => {
  const requested = Promise.withResolvers<void>();
  const token = Promise.withResolvers<string>();
  const fetch = vi.fn();
  const api = createPsbApi({
    getAuthState: ports.owner, fetch, logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    tokens: {
      getToken: () => { requested.resolve(); return token.promise; },
      invalidate: vi.fn(),
    },
  });
  ports.workspaceServerAction.mockImplementation(action => api.workspaceServerAction(action));
  const result = invoke({ ...input, action: 'start', expectedInstanceId: 'psb-workspace:verified-workspace' });
  await requested.promise;
  if (change === 'owner generation changed') ports.owner.mockReturnValue(authState(2));
  else ports.boundaryPending.mockReturnValue(true);
  token.resolve('test-only-token');
  await expect(result).resolves.toEqual({ status: 'unavailable' });
  expect(fetch).not.toHaveBeenCalled();
  expect(ports.workspaceServerOperation).not.toHaveBeenCalled();
  expect(ports.router).not.toHaveBeenCalled();
});

it.each(['binding changed', 'owner generation changed'])('fences MCPR delivery after the sandbox wait when %s', async change => {
  const entered = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const sendStart = vi.fn();
  ports.readSession.mockResolvedValue([{
    remoteHostId: null, mekaProjectId: input.projectId, mekaRoleId: 'role',
    agentDeviceId: null, workingDir: '/checkout', status: 'active',
  }]);
  ports.project.mockResolvedValue({ path: '/checkout' });
  ports.findGhost.mockReturnValue({
    instanceKey: 'mcpr-project-manager', enabled: true, approval: { state: 'approved', revision: 'revision' },
    manifest: { version: '1.0.0', tools: [{ name: 'call_tool' }], mcpr: { routes: [
      'server-runtime.build.status', 'server-runtime.build.start', 'server-runtime.build.artifact',
    ] } },
  });
  ports.router.mockReturnValue({
    listProjectBindings: async () => ['instance-A'], getConnectionStatus: async () => ({ configured: true }),
    listInstances: async () => [{ id: 'instance-A', available: true }],
  });
  ports.readSettings.mockReturnValue(JSON.stringify({ projectRemoteInstanceIds: { [input.projectId]: ['instance-A'] } }));
  ports.callGhostTool.mockImplementation(async ({ args, isCurrent }) => {
    if (args.name !== 'start_servers') return { ok: true, result: { result: { instanceId: 'instance-A', status: 'ready' } } };
    entered.resolve();
    await ready.promise;
    if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    sendStart(args.args.instanceId);
    return { ok: true, result: { result: { instanceId: 'instance-A', status: 'running' } } };
  });
  const result = invoke({ ...input, action: 'start', expectedInstanceId: 'instance-A' });
  await entered.promise;
  if (change === 'binding changed') {
    ports.readSettings.mockReturnValue(JSON.stringify({ projectRemoteInstanceIds: { [input.projectId]: ['instance-B'] } }));
  } else ports.owner.mockReturnValue(authState(2));
  ready.resolve();
  await expect(result).resolves.toEqual({ status: 'unavailable' });
  expect(sendStart).not.toHaveBeenCalled();
  expect(ports.workspaceServerAction).not.toHaveBeenCalled();
});

it('selects and starts a local project instance with no project config and a cloud agent', async () => {
  ports.readSession.mockResolvedValue([{
    remoteHostId: null, mekaProjectId: input.projectId, mekaRoleId: null,
    agentDeviceId: 'cloud-agent', workingDir: '/checkout', status: 'active',
  }]);
  ports.project.mockResolvedValue({ path: '/checkout', configUnavailable: true });
  ports.findGhost.mockReturnValue({
    instanceKey: 'mcpr-project-manager', enabled: true, approval: { state: 'approved', revision: 'revision' },
    manifest: { version: '1.0.0', tools: [{ name: 'call_tool' }], mcpr: { routes: [
      'server-runtime.build.status', 'server-runtime.build.start', 'server-runtime.build.artifact',
    ] } },
  });
  const ids = ['instance-A', 'instance-B'];
  const instances = [
    { id: ids[0], available: false, projectName: 'SAGA2', instanceId: 'team/main-server' },
    { id: ids[1], available: true, projectName: 'SAGA2', instanceId: 'team/test-server' },
  ];
  ports.router.mockReturnValue({
    listProjectBindings: async () => ids, getConnectionStatus: async () => ({ configured: true }),
    listInstances: async () => instances,
  });
  ports.readSettings.mockReturnValue(JSON.stringify({ projectRemoteInstanceIds: { [input.projectId]: ids } }));
  const started = new Set<string>();
  ports.callGhostTool.mockImplementation(async ({ args, isCurrent }) => {
    if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    const { instanceId } = args.args;
    if (args.name === 'start_servers') started.add(instanceId);
    return { ok: true, result: { result: { instanceId, status: started.has(instanceId) ? 'running' : 'ready' } } };
  });

  await expect(invoke({ ...input, action: 'read' })).resolves.toEqual({
    status: 'ready', instanceId: 'instance-B', selectedInstanceId: 'instance-B', candidates: [
      { id: 'instance-A', available: false, label: 'SAGA2 · team/main-server' },
      { id: 'instance-B', available: true, label: 'SAGA2 · team/test-server' },
    ],
  });
  instances[0].available = true;
  await expect(invoke({ ...input, action: 'read', targetInstanceId: 'instance-A' }))
    .resolves.toMatchObject({ status: 'ready', selectedInstanceId: 'instance-A' });
  await expect(invoke({ ...input, action: 'start', targetInstanceId: 'instance-A', expectedInstanceId: 'instance-A' }))
    .resolves.toMatchObject({ status: 'running', selectedInstanceId: 'instance-A' });
  expect([...started]).toEqual(['instance-A']);
  expect(ports.project).not.toHaveBeenCalled();
  expect(ports.workspaceServerAction).not.toHaveBeenCalled();
  expect(ports.ownerScopedPath).toHaveBeenCalledWith('meka-assistant-settings.json');
  expect(ports.readSettings).toHaveBeenCalledWith('owners/account/meka-assistant-settings.json', 'utf8');
});

it('rejects MCPRouter server start when session becomes unstable before binding check', async () => {
  ports.readSession.mockResolvedValue([{
    remoteHostId: null, mekaProjectId: input.projectId, mekaRoleId: 'role',
    agentDeviceId: null, workingDir: '/checkout', status: 'active',
  }]);
  ports.project.mockResolvedValue({ path: '/checkout' });
  ports.findGhost.mockReturnValue({
    instanceKey: 'mcpr-project-manager', enabled: true, approval: { state: 'approved', revision: 'revision' },
    manifest: { version: '1.0.0', tools: [{ name: 'call_tool' }], mcpr: { routes: [
      'server-runtime.build.status', 'server-runtime.build.start', 'server-runtime.build.artifact',
    ] } },
  });
  ports.router.mockReturnValue({
    listProjectBindings: async () => ['instance-A'], getConnectionStatus: async () => ({ configured: true }),
    listInstances: async () => [{ id: 'instance-A', available: true }],
  });
  ports.readSettings.mockReturnValue(JSON.stringify({ projectRemoteInstanceIds: { [input.projectId]: ['instance-A'] } }));
  const sendStart = vi.fn();
  ports.callGhostTool.mockImplementation(async ({ args, isCurrent }) => {
    if (args.name !== 'start_servers') return { ok: true, result: { result: { instanceId: 'instance-A', status: 'ready' } } };
    ports.stableScope.mockReturnValue(null);
    if (!isCurrent()) return { ok: false, errorCode: 'PERMISSION_DENIED' };
    sendStart(args.args.instanceId);
    return { ok: true, result: { result: { instanceId: 'instance-A', status: 'running' } } };
  });

  await expect(invoke({ ...input, action: 'start', expectedInstanceId: 'instance-A' })).resolves.toEqual({
    status: 'unavailable',
  });
  expect(sendStart).not.toHaveBeenCalled();
});
