import { describe, expect, it, vi } from 'vitest';

import { createMekaRouterService, type MekaRouterServiceDeps, type MekaSecretVault } from '../routerService';
import type { MekaRouterClient } from '../routerClient';
import { MekaRouterRequestError, MekaRouterResponseInvalidError } from '../routerClient';
import { DEFAULT_MEKA_MCPROUTER_URL } from '../config';
import { MekaRouterUnavailableError } from '../mekaRouterFailure';

function setup(
  initial: Record<string, unknown> = {},
  options: Pick<MekaRouterServiceDeps, 'beforeAccess' | 'fetchImpl'> & {
    beforeRename?: () => void;
    afterWrite?: () => void;
    afterRead?: () => Promise<void>;
  } = {},
) {
  let persisted = `${JSON.stringify(initial)}\n`;
  const temporary = new Map<string, string>();
  const secrets = new Map<string, string>();
  const vault: MekaSecretVault = {
    read: (key) => secrets.get(key) ?? null,
    store: (key, value) => {
      secrets.set(key, value);
    },
    remove: (key) => {
      secrets.delete(key);
    },
  };
  const client = {
    normalizeBaseUrl: vi.fn((url: string) =>
      url.startsWith('http:')
        ? DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, '')
        : url.replace(/\/+$/, ''),
    ),
    normalizeMcpEndpointUrl: vi.fn((url: string) => url.trim().replace(/#.*$/, '')),
    login: vi.fn(async () => 'session-token'),
    register: vi.fn(async () => 'registered-session-token'),
    ensureClientKey: vi.fn(async () => 'client-key'),
    getPluginCapabilityStatus: vi.fn(async () => undefined),
    callPluginCapability: vi.fn(async () => ({
      ok: true as const,
      contractVersion: 1 as const,
      route: 'other-configs.get',
      output: {},
    })),
    downloadBuildArtifact: vi.fn(async () => new Response('archive-bytes', { status: 200 })),
    logout: vi.fn(async () => undefined),
    listTools: vi.fn(async () => []),
    callTool: vi.fn(async () => ({ content: [] })),
    listRoutes: vi.fn(async () => []),
    setRoute: vi.fn(async () => undefined),
    discover: vi.fn(async () => undefined),
    deleteEndpointRoutes: vi.fn(async () => undefined),
    listInstances: vi.fn(async () => []),
    listTemplates: vi.fn(async () => []),
    findOrCreateInstance: vi.fn(async () => ({})),
    listOwnedMekaPlugins: vi.fn(async () => []),
    uploadMekaPlugin: vi.fn(async () => ({})),
    setMekaPluginAccess: vi.fn(async () => ({})),
    listOwnedMekaSkills: vi.fn(async () => []),
    uploadMekaSkill: vi.fn(async () => ({})),
    setMekaSkillAccess: vi.fn(async () => ({})),
    deleteMekaSkill: vi.fn(async () => undefined),
  } as unknown as MekaRouterClient;
  const service = createMekaRouterService({
    configPath: 'C:\\userData\\meka-assistant-settings.json',
    vault,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : { client }),
    ...(options.beforeAccess ? { beforeAccess: options.beforeAccess } : {}),
    readFile: async () => {
      const content = persisted;
      await options.afterRead?.();
      return content;
    },
    writeFile: async (filePath, content) => {
      temporary.set(filePath, content);
      options.afterWrite?.();
    },
    rename: async (from) => {
      options.beforeRename?.();
      persisted = temporary.get(from) ?? persisted;
      temporary.delete(from);
    },
    unlink: async (filePath) => {
      temporary.delete(filePath);
    },
    mkdir: async () => undefined,
  });
  return {
    service,
    client,
    secrets,
    readPersisted: () => JSON.parse(persisted) as Record<string, unknown>,
  };
}

describe('MekaRouterService', () => {
  it('preserves the existing local connection when saving the replacement or disconnect fails', async () => {
    const persisted = { routerUrl: 'https://router.example', routerUsername: 'old' };
    const saveError = new Error('Could not save MCPRouter settings');
    const fixture = setup(persisted, { beforeRename: () => { throw saveError; } });
    const originalSecrets = {
      'meka.router.password': 'old-password',
      'meka.router.sessionToken': 'old-session-token',
      'meka.router.clientKey': 'old-client-key',
    };
    for (const [key, value] of Object.entries(originalSecrets)) fixture.secrets.set(key, value);
    await expect(fixture.service.connect('https://router.example', 'new', 'new-password')).rejects.toBe(saveError);
    expect(fixture.readPersisted()).toEqual(persisted);
    expect(Object.fromEntries(fixture.secrets)).toEqual(originalSecrets);
    await expect(fixture.service.disconnect()).rejects.toBe(saveError);
    expect(fixture.readPersisted()).toEqual(persisted);
    expect(Object.fromEntries(fixture.secrets)).toEqual(originalSecrets);
    expect(fixture.client.logout).not.toHaveBeenCalled();
  });

  it('checks the owner again after staging the config and before overwriting credentials', async () => {
    let accountReady = true;
    const switched = new MekaRouterUnavailableError('account-transition');
    const fixture = setup({}, {
      beforeAccess: () => { if (!accountReady) throw switched; },
      afterWrite: () => { accountReady = false; },
    });
    await expect(fixture.service.connect('https://router.example', 'new', 'password')).rejects.toBe(switched);
    expect(fixture.readPersisted()).toEqual({});
    expect(fixture.secrets.size).toBe(0);
  });

  it('preserves anonymous market access while allowing only deliberate credentials to resolve a partial upgrade', async () => {
    const pending = new MekaRouterUnavailableError('legacy-reconnect-required');
    const fixture = setup({}, {
      beforeAccess: (allowLegacyReconnect) => { if (!allowLegacyReconnect) throw pending; },
    });
    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''), clientKey: null,
    });
    await expect(fixture.service.reconnectStored()).rejects.toBe(pending);
    await fixture.service.connect('https://router.example', 'new', 'password');
    expect(fixture.readPersisted()).toMatchObject({ routerUsername: 'new' });
    expect(fixture.client.login).toHaveBeenCalledOnce();
    await fixture.service.register('https://router.example', 'registered', 'password');
    expect(fixture.readPersisted()).toMatchObject({ routerUsername: 'registered' });
  });

  it('serializes reconnect and disconnect so queued reconnects cannot resurrect a connection', async () => {
    const fixture = setup({ routerUrl: 'https://router.example', routerUsername: 'old' });
    fixture.secrets.set('meka.router.password', 'old-password');
    const reconnectStarted = Promise.withResolvers<void>();
    const login = Promise.withResolvers<string>();
    vi.mocked(fixture.client.login).mockImplementationOnce(() => {
      reconnectStarted.resolve();
      return login.promise;
    });
    const reconnect = fixture.service.reconnectStored();
    await reconnectStarted.promise;
    const disconnect = fixture.service.disconnect();
    login.resolve('renewed-token');
    await expect(reconnect).resolves.toBe(true);
    await disconnect;
    await expect(fixture.service.reconnectStored()).resolves.toBe(false);
    expect(fixture.readPersisted()).toMatchObject({ routerUrl: null, routerUsername: null });
    expect(fixture.secrets.size).toBe(0);
    expect(fixture.client.logout).toHaveBeenCalledWith('https://router.example', 'renewed-token');
  });

  it('never replays an expired request using a different login on the same Router', async () => {
    const requested = Promise.withResolvers<void>();
    const oldResponse = Promise.withResolvers<Response>();
    const fetchImpl = vi.fn(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/project-agent-instances') {
        requested.resolve();
        return oldResponse.promise;
      }
      if (pathname === '/api/auth/login') {
        return new Response(null, { headers: { 'set-cookie': 'session=new-token; Path=/;' } });
      }
      if (pathname === '/api/keys') return Response.json({ key: 'new-key' });
      if (pathname === '/api/routes') return Response.json([]);
      throw new Error(`Unexpected Router endpoint: ${pathname}`);
    });
    const fixture = setup({ routerUrl: 'https://router.example', routerUsername: 'old' }, { fetchImpl });
    fixture.secrets.set('meka.router.password', 'old-password');
    fixture.secrets.set('meka.router.sessionToken', 'old-token');
    fixture.secrets.set('meka.router.clientKey', 'old-key');

    const instances = fixture.service.listInstances();
    const rejection = expect(instances).rejects.toThrow('MCPRouter connection changed');
    await requested.promise;
    await fixture.service.connect('https://router.example', 'new', 'new-password');
    oldResponse.resolve(new Response(null, { status: 401 }));
    await rejection;
    expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith('/api/project-agent-instances'))).toHaveLength(1);
    expect(fetchImpl.mock.calls.filter(([url]) => url.endsWith('/api/auth/login'))).toHaveLength(1);
    expect(fixture.readPersisted()).toMatchObject({ routerUsername: 'new' });
  });

  it('pairs the old Router URL with its own credentials when login is queued during the config read', async () => {
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    let firstRead = true;
    const fixture = setup({ routerUrl: 'https://old.example', routerUsername: 'old' }, {
      afterRead: async () => {
        if (!firstRead) return;
        firstRead = false;
        readStarted.resolve();
        await releaseRead.promise;
      },
    });
    fixture.secrets.set('meka.router.sessionToken', 'old-token');
    fixture.secrets.set('meka.router.clientKey', 'old-key');
    const credentialRead = fixture.service.getPluginRegistryAccess();
    await readStarted.promise;
    const login = fixture.service.connect('https://new.example', 'new', 'new-password');
    await Promise.resolve();
    await Promise.resolve();
    expect(fixture.client.login).not.toHaveBeenCalled();
    releaseRead.resolve();
    await expect(credentialRead).resolves.toEqual({ baseUrl: 'https://old.example', clientKey: 'old-key' });
    await login;
    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({ baseUrl: 'https://new.example', clientKey: 'client-key' });
  });

  it('ignores late route discovery from the previous Router login without overwriting newer settings', async () => {
    const requested = Promise.withResolvers<void>();
    const oldRoutes = Promise.withResolvers<Array<Record<string, unknown>>>();
    const fixture = setup({ routerUrl: 'https://old.example', routerUsername: 'old' });
    fixture.secrets.set('meka.router.sessionToken', 'old-token');
    fixture.secrets.set('meka.router.clientKey', 'old-key');
    vi.mocked(fixture.client.listRoutes).mockImplementationOnce(() => {
      requested.resolve();
      return oldRoutes.promise;
    });
    const settings = fixture.service.getSettings();
    await requested.promise;
    await fixture.service.connect('https://new.example', 'new', 'new-password');
    await fixture.service.setProjectBindings('new-project', ['new-instance']);
    oldRoutes.resolve([{ endpoint: 'https://design-old.example/mcp', clientName: 'MekaDesign' }]);
    await expect(settings).resolves.toMatchObject({
      routerUrl: 'https://new.example', routerUsername: 'new', mekaDesignConfigured: false,
    });
    expect(fixture.readPersisted()).toMatchObject({
      routerUrl: 'https://new.example', routerUsername: 'new',
      projectRemoteInstanceIds: { 'new-project': ['new-instance'] },
    });
    expect(fixture.secrets.has('meka.mekadesign.url')).toBe(false);
  });

  it('reconnects from Host-owned stored credentials without user configuration', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example/',
      routerUsername: 'meka-user',
    });
    fixture.secrets.set('meka.router.password', 'stored-password');

    await expect(fixture.service.reconnectStored()).resolves.toBe(true);

    expect(fixture.client.login).toHaveBeenCalledWith(
      'https://router.example',
      'meka-user',
      'stored-password',
    );
    expect(fixture.secrets.get('meka.router.sessionToken')).toBe('session-token');
    expect(fixture.secrets.get('meka.router.clientKey')).toBe('client-key');
  });

  it('automatically reconnects before a real remote read', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example/',
      routerUsername: 'meka-user',
    });
    fixture.secrets.set('meka.router.password', 'stored-password');
    vi.mocked(fixture.client.listInstances).mockResolvedValue([]);

    await expect(fixture.service.listInstances()).resolves.toEqual([]);

    expect(fixture.client.login).toHaveBeenCalledOnce();
    expect(fixture.client.listInstances).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
    );
  });

  it('does not invent credentials when automatic reconnect has no saved account', async () => {
    const fixture = setup();

    await expect(fixture.service.reconnectStored()).resolves.toBe(false);
    expect(fixture.client.login).not.toHaveBeenCalled();
  });

  it('normalizes Claude and Codex instances with the stable API id as remote identity', async () => {
    const fixture = setup({ routerUrl: 'https://router.example/' });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    vi.mocked(fixture.client.listInstances).mockResolvedValue([
      {
        id: 'stable-codex-id',
        instanceId: 'codex-display-name',
        agentType: 'codex',
        status: 'ready',
        workspaceRef: '/workspace/codex',
      },
      {
        id: 'stable-claude-id',
        instanceId: 'claude-display-name',
        agentType: 'claude',
        status: 'running',
        workspaceRef: '/workspace/claude',
      },
    ]);

    await expect(fixture.service.listInstances()).resolves.toEqual([
      expect.objectContaining({
        id: 'stable-codex-id',
        instanceId: 'codex-display-name',
        supported: true,
        available: true,
        remoteHostId: 'mcpr:stable-codex-id',
      }),
      expect.objectContaining({
        id: 'stable-claude-id',
        instanceId: 'claude-display-name',
        supported: true,
        available: true,
        remoteHostId: 'mcpr:stable-claude-id',
      }),
    ]);
  });

  it('parses the additive host-egress capability and leaves it absent on older servers', async () => {
    const fixture = setup({ routerUrl: 'https://router.example/' });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    vi.mocked(fixture.client.listInstances).mockResolvedValue([
      {
        id: 'capable-codex',
        instanceId: 'capable',
        agentType: 'codex',
        status: 'ready',
        capabilities: { hostEgress: true },
      },
      {
        id: 'old-codex',
        instanceId: 'old',
        agentType: 'codex',
        status: 'ready',
      },
      {
        id: 'lying-codex',
        instanceId: 'lying',
        agentType: 'codex',
        status: 'ready',
        capabilities: { hostEgress: 'yes' },
      },
      {
        id: 'exec-server-codex',
        instanceId: 'exec-server',
        agentType: 'codex',
        status: 'ready',
        capabilities: { hostEgress: true, codexExecServer: true },
      },
      {
        id: 'exec-server-disabled',
        instanceId: 'exec-server-off',
        agentType: 'codex',
        status: 'ready',
        capabilities: { hostEgress: false, codexExecServer: 'yes' },
      },
    ]);

    const instances = await fixture.service.listInstances();
    expect(instances[0]?.capabilities).toEqual({ hostEgress: true });
    expect(instances[1]?.capabilities).toBeUndefined();
    expect(instances[2]?.capabilities).toEqual({ hostEgress: false });
    expect(instances[3]?.capabilities).toEqual({ hostEgress: true, codexExecServer: true });
    expect(instances[4]?.capabilities).toEqual({ hostEgress: false, codexExecServer: false });
  });

  it('probes and calls Plugin capabilities with the stored Host session', async () => {
    const fixture = setup({ routerUrl: 'https://router.example/' });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');

    await expect(fixture.service.getPluginCapabilityStatus()).resolves.toMatchObject({
      configured: true,
      remote: 'authenticated',
    });
    await fixture.service.callPluginCapability({
      contractVersion: 1,
      route: 'other-configs.get',
      scope: 'account',
      input: { ownerUsername: 'alice', name: 'demo' },
    });

    expect(fixture.client.getPluginCapabilityStatus).toHaveBeenCalledWith(
      'https://router.example',
      'existing-session',
    );
    expect(fixture.client.callPluginCapability).toHaveBeenCalledWith(
      'https://router.example',
      'existing-session',
      expect.objectContaining({ route: 'other-configs.get' }),
    );
  });

  it('calls a project capability only for an instance bound to that project', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example/',
      projectRemoteInstanceIds: { 'project-1': ['instance-1'] },
    });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    vi.mocked(fixture.client.callPluginCapability).mockResolvedValue({
      ok: true,
      contractVersion: 1,
      route: 'git.tree',
      output: { entries: [] },
    });

    await expect(
      fixture.service.callProjectCapability('project-1', 'git.tree', {
        instanceId: 'instance-1',
      }),
    ).resolves.toMatchObject({ ok: true, route: 'git.tree' });
    await expect(
      fixture.service.callProjectCapability('project-1', 'git.tree', {
        instanceId: 'instance-2',
      }),
    ).rejects.toThrow('instance is not bound to project project-1');

    expect(fixture.client.callPluginCapability).toHaveBeenCalledWith(
      'https://router.example',
      'existing-session',
      {
        contractVersion: 1,
        route: 'git.tree',
        scope: 'selected-instance',
        input: { instanceId: 'instance-1' },
      },
    );
  });

  it('downloads a build artifact with the stored session and opaque ids', async () => {
    const fixture = setup({ routerUrl: 'https://router.example/' });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');

    await expect(
      fixture.service.downloadBuildArtifact('instance-1', 'task-1'),
    ).resolves.toMatchObject({ status: 200 });
    expect(fixture.client.downloadBuildArtifact).toHaveBeenCalledWith(
      'https://router.example',
      'existing-session',
      'instance-1',
      'task-1',
    );
  });

  it('exposes and accepts the HTTPS Meka MCPRouter default address', async () => {
    const fixture = setup();
    expect(DEFAULT_MEKA_MCPROUTER_URL).toBe('https://mcpr.meka.pawdy.fun/');

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: false,
      routerUrl: null,
      defaultRouterUrl: DEFAULT_MEKA_MCPROUTER_URL,
    });

    await fixture.service.connect('', 'meka-user', 'secret');

    expect(fixture.client.login).toHaveBeenCalledWith(
      DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''),
      'meka-user',
      'secret',
    );
  });

  it('checks local connection material without contacting MCPRouter', async () => {
    const configured = setup({ routerUrl: 'https://router.example/' });
    configured.secrets.set('meka.router.sessionToken', 'existing-session');
    configured.secrets.set('meka.router.clientKey', 'existing-client-key');
    await expect(configured.service.getConnectionStatus()).resolves.toEqual({ configured: true });
    expect(configured.client.listRoutes).not.toHaveBeenCalled();

    const incomplete = setup({ routerUrl: 'https://router.example/' });
    incomplete.secrets.set('meka.router.sessionToken', 'existing-session');
    await expect(incomplete.service.getConnectionStatus()).resolves.toEqual({ configured: false });
    expect(incomplete.client.listRoutes).not.toHaveBeenCalled();
  });

  it('invalidates a local VCS read revision on a new connection or a changed project binding', async () => {
    const fixture = setup({ routerUrl: 'https://router.example/', routerUsername: 'first',
      projectRemoteInstanceIds: { project: ['stable'] } });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    const read = fixture.service.getMekaLocalVcsRevision;
    const initial = await read('project', 'stable');
    expect(initial).toMatch(/^[a-f0-9]{64}$/);
    expect(fixture.client.listInstances).not.toHaveBeenCalled();
    await fixture.service.setProjectBindings('project', ['stable', 'second']);
    await expect(read('project', 'stable')).resolves.toBeNull();
    await fixture.service.setProjectBindings('project', ['stable']);
    const rebound = await read('project', 'stable');
    expect(rebound).not.toBe(initial);
    await fixture.service.connect('https://other-router.example/', 'second', 'synthetic-password');
    const newConnection = await read('project', 'stable');
    expect(newConnection).toMatch(/^[a-f0-9]{64}$/);
    expect(newConnection).not.toBe(rebound);
  });

  it('routes a previously saved HTTP origin through the production HTTPS Router', async () => {
    const fixture = setup({ routerUrl: 'http://retired-router.example/' });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: true,
      routerUrl: DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''),
    });
    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''),
      clientKey: 'existing-client-key',
    });
  });

  it('connects with the original client-key identity and preserves workspace paths and unknown settings', async () => {
    const fixture = setup({
      schemaVersion: 1,
      p4RootPath: 'C:\\P4',
      localServerPath: 'C:\\SAGA2Server',
      subfolders: { saga2_design: true },
      unknownFutureCompatibleField: { keep: true },
    });

    await fixture.service.connect('https://router.example/', 'meka-user', 'secret');

    expect(fixture.client.login).toHaveBeenCalledWith(
      'https://router.example',
      'meka-user',
      'secret',
    );
    expect(fixture.readPersisted()).toMatchObject({
      p4RootPath: 'C:\\P4',
      localServerPath: 'C:\\SAGA2Server',
      subfolders: { saga2_design: true },
      unknownFutureCompatibleField: { keep: true },
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
    });
    expect(fixture.secrets.get('meka.router.sessionToken')).toBe('session-token');
    expect(fixture.secrets.get('meka.router.clientKey')).toBe('client-key');
  });

  it('registers and persists the returned authenticated session without logging in again', async () => {
    const fixture = setup({ p4RootPath: 'C:\\P4', unknownFutureCompatibleField: { keep: true } });

    await fixture.service.register('https://router.example/', '  new-user  ', 'secret-password');

    expect(fixture.client.register).toHaveBeenCalledWith(
      'https://router.example',
      'new-user',
      'secret-password',
    );
    expect(fixture.client.login).not.toHaveBeenCalled();
    expect(fixture.client.ensureClientKey).toHaveBeenCalledWith(
      'https://router.example',
      'registered-session-token',
    );
    expect(fixture.secrets.get('meka.router.sessionToken')).toBe('registered-session-token');
    expect(fixture.secrets.get('meka.router.clientKey')).toBe('client-key');
    expect(fixture.readPersisted()).toMatchObject({
      p4RootPath: 'C:\\P4',
      unknownFutureCompatibleField: { keep: true },
      routerUrl: 'https://router.example',
      routerUsername: 'new-user',
    });
    await expect(fixture.service.getSettings()).resolves.toMatchObject({ configured: true });
  });

  it('resolves anonymous default and bound registry access without session credentials', async () => {
    const fixture = setup();
    fixture.secrets.set('meka.router.sessionToken', 'not-yet-persisted-session');
    fixture.secrets.set('meka.router.clientKey', 'not-yet-persisted-key');

    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''),
      clientKey: null,
    });

    await fixture.service.connect('https://router.example/', 'meka-user', 'secret');

    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: 'https://router.example',
      clientKey: 'client-key',
    });

    await fixture.service.disconnect();
    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: DEFAULT_MEKA_MCPROUTER_URL.replace(/\/+$/, ''),
      clientKey: null,
    });
  });

  it('uses a saved custom Router origin anonymously when no binding exists', async () => {
    const fixture = setup({ routerUrl: 'https://public-router.example/' });

    await expect(fixture.service.getPluginRegistryAccess()).resolves.toEqual({
      baseUrl: 'https://public-router.example',
      clientKey: null,
    });
  });

  it('keeps MCPRouter login successful when optional MekaDesign route discovery fails', async () => {
    const fixture = setup({ mekadesignConfigured: true });
    vi.mocked(fixture.client.listRoutes).mockRejectedValue(new TypeError('fetch failed'));

    await expect(
      fixture.service.connect('https://router.example', 'meka-user', 'secret'),
    ).resolves.toBeUndefined();

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: true,
      mekaDesignConfigured: false,
    });
    expect(fixture.readPersisted()).toMatchObject({ mekadesignConfigured: true });
  });

  it('restores an existing MekaDesign registration from MCPRouter routes on login', async () => {
    const fixture = setup();
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'design-read',
        toolName: 'design_read',
        endpoint: 'https://design.example/api/mcp?key=mcp_secret',
        clientName: 'MekaDesign',
        enabled: true,
      },
      {
        id: 'ordinary-route',
        toolName: 'other_tool',
        endpoint: 'https://other.example/mcp',
        clientName: 'Other client',
        enabled: true,
      },
    ]);

    await fixture.service.connect('https://router.example', 'meka-user', 'secret');

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: true,
      mekaDesignConfigured: true,
    });
    expect(fixture.readPersisted()).toMatchObject({ mekadesignConfigured: true });
    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://design.example/api/mcp?key=mcp_secret',
    );
  });

  it('restores a legacy MekaDesign route after its safe-storage URL could not be migrated', async () => {
    const fixture = setup({ mekadesignConfigured: true });
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'legacy-design-read',
        toolName: 'design_read',
        endpoint: 'https://legacy-design.example/api/mcp?key=mcp_legacy',
        enabled: true,
      },
      {
        id: 'legacy-design-write',
        toolName: 'design_write',
        endpoint: 'https://legacy-design.example/api/mcp?key=mcp_legacy',
        enabled: true,
      },
    ]);

    await fixture.service.connect('https://router.example', 'meka-user', 'secret');

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      mekaDesignConfigured: true,
    });
    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://legacy-design.example/api/mcp?key=mcp_legacy',
    );
  });

  it('syncs MekaDesign for an already authenticated MCPRouter without another login', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
    });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'legacy-design-read',
        toolName: 'design_read',
        endpoint: 'https://legacy-design.example/api/mcp?key=mcp_existing',
        enabled: true,
      },
    ]);

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: true,
      mekaDesignConfigured: true,
    });
    expect(fixture.client.login).not.toHaveBeenCalled();
    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://legacy-design.example/api/mcp?key=mcp_existing',
    );
  });

  it('keeps the last local MekaDesign state when an authenticated router is unavailable', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
    });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    fixture.secrets.set('meka.mekadesign.url', 'https://design.example/api/mcp?key=mcp_saved');
    vi.mocked(fixture.client.listRoutes).mockRejectedValue(new TypeError('fetch failed'));

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: true,
      mekaDesignConfigured: true,
    });
    expect(fixture.readPersisted()).toMatchObject({ mekadesignConfigured: true });
  });

  it('preserves standalone MekaDesign when the logged-in router has no such client', async () => {
    const fixture = setup({ mekadesignConfigured: true });
    fixture.secrets.set('meka.mekadesign.url', 'https://old-design.example/api/mcp');
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'ordinary-route',
        toolName: 'other_tool',
        endpoint: 'https://other.example/mcp',
        clientName: 'Other client',
        enabled: true,
      },
    ]);

    await fixture.service.connect('https://router.example', 'meka-user', 'secret');

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      mekaDesignConfigured: true,
      mekaDesignConflict: false,
      mekaDesignConflictId: null,
    });
    expect(fixture.readPersisted()).toMatchObject({ mekadesignConfigured: true });
  });

  it('configures MekaDesign directly without MCPRouter discovery', async () => {
    const fixture = setup();
    await fixture.service.connect('https://router.example', 'meka-user', 'secret');

    await fixture.service.connectMekaDesign(
      'https://design.example/api/mcp?key=mcp_secret#ignored',
    );

    expect(fixture.client.discover).not.toHaveBeenCalled();
    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://design.example/api/mcp?key=mcp_secret',
    );
  });

  it('keeps standalone MekaDesign configured when MCPRouter is disconnected', async () => {
    const fixture = setup();
    await fixture.service.connect('https://router.example', 'meka-user', 'secret');
    await fixture.service.connectMekaDesign('https://design.example/api/mcp?key=mcp_direct');

    await fixture.service.disconnect();

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      configured: false,
      routerUrl: null,
      mekaDesignConfigured: true,
    });
  });

  it('does not immediately restore a Router address after MekaDesign is explicitly disconnected', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
    });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    fixture.secrets.set('meka.mekadesign.url', 'https://design.example/api/mcp?key=mcp_router');
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'design-read',
        toolName: 'design_read',
        endpoint: 'https://design.example/api/mcp?key=mcp_router',
        clientName: 'MekaDesign',
        enabled: true,
      },
    ]);

    await fixture.service.disconnectMekaDesign();

    await expect(fixture.service.getSettings()).resolves.toMatchObject({
      mekaDesignConfigured: false,
      mekaDesignConflict: false,
    });
    expect(fixture.readPersisted()).toMatchObject({
      mekadesignConfigured: false,
      mekaDesignRouterSyncSuppressed: true,
    });
  });

  it('reports a conflict instead of replacing a different standalone MekaDesign address', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
    });
    fixture.secrets.set('meka.router.sessionToken', 'existing-session');
    fixture.secrets.set('meka.router.clientKey', 'existing-client-key');
    fixture.secrets.set('meka.mekadesign.url', 'https://direct.example/api/mcp?key=mcp_direct');
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'router-design',
        toolName: 'design_read',
        endpoint: 'https://router-design.example/api/mcp?key=mcp_router',
        clientName: 'MekaDesign',
        enabled: true,
      },
    ]);

    const settings = await fixture.service.getSettings();
    expect(settings).toMatchObject({
      mekaDesignConfigured: true,
      mekaDesignUrl: 'https://direct.example/api/mcp?key=mcp_direct',
      mekaDesignConflict: true,
      mekaDesignConflictId: expect.any(String),
    });
    expect(JSON.stringify(settings)).not.toContain('mcp_router');
    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://direct.example/api/mcp?key=mcp_direct',
    );

    await expect(fixture.service.useMekaDesignFromRouter('stale-conflict')).rejects.toThrow(
      'conflict changed',
    );
    await fixture.service.useMekaDesignFromRouter(settings.mekaDesignConflictId!);

    expect(fixture.secrets.get('meka.mekadesign.url')).toBe(
      'https://router-design.example/api/mcp?key=mcp_router',
    );
  });

  it('does not downgrade a future settings schema or leave newly stored secrets behind', async () => {
    const fixture = setup({ schemaVersion: 99, p4RootPath: 'C:\\P4' });
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'design-read',
        toolName: 'design_read',
        endpoint: 'https://design.example/api/mcp?key=mcp_candidate',
        clientName: 'MekaDesign',
        enabled: true,
      },
    ]);

    await expect(
      fixture.service.connect('https://router.example', 'user', 'secret'),
    ).rejects.toThrow('read-only');

    expect(fixture.readPersisted()).toEqual({ schemaVersion: 99, p4RootPath: 'C:\\P4' });
    expect(fixture.secrets.size).toBe(0);
  });

  it('stores project bindings without disturbing the rest of the shared Meka config', async () => {
    const fixture = setup({ p4RootPath: 'C:\\P4', custom: 'keep' });

    await fixture.service.setProjectBindings('project-1', ['instance-1', 'instance-1', '']);

    expect(await fixture.service.listProjectBindings('project-1')).toEqual(['instance-1']);
    expect(fixture.readPersisted()).toMatchObject({
      p4RootPath: 'C:\\P4',
      custom: 'keep',
      projectRemoteInstanceIds: { 'project-1': ['instance-1'] },
    });
  });

  it('previews an owned Plugin and publishes a confirmed immutable update with synchronized access', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    const existing = {
      id: 'plugin-resource',
      ghostId: 'demo-plugin',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const updated = {
      ...existing,
      visibility: 'shared' as const,
      sharedUsernames: ['alice'],
      currentRelease: { ...existing.currentRelease, id: 'release-2', version: '2.0.0' },
    };
    vi.mocked(fixture.client.listOwnedMekaPlugins).mockResolvedValue([existing]);
    vi.mocked(fixture.client.uploadMekaPlugin).mockResolvedValue(updated);
    vi.mocked(fixture.client.setMekaPluginAccess).mockResolvedValue(updated);

    await expect(fixture.service.getMekaPluginUploadInfo('demo-plugin', '2.0.0')).resolves.toEqual({
      pluginId: 'demo-plugin',
      version: '2.0.0',
      existing: {
        pluginResourceId: 'plugin-resource',
        currentReleaseId: 'release-1',
        currentVersion: '1.0.0',
        visibility: 'private',
        sharedUsernames: [],
      },
    });
    await expect(
      fixture.service.uploadMekaPlugin(
        new Uint8Array([1, 2, 3, 4]),
        'demo-plugin',
        '2.0.0',
        'shared',
        ['alice', 'alice'],
        'release-1',
      ),
    ).resolves.toEqual({
      pluginId: 'demo-plugin',
      version: '2.0.0',
      visibility: 'shared',
      releasePublished: true,
    });
    expect(fixture.client.uploadMekaPlugin).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      expect.any(Uint8Array),
      'plugin-resource',
    );
    expect(fixture.client.setMekaPluginAccess).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'plugin-resource',
      'shared',
      ['alice'],
    );
  });

  it('synchronizes access without overwriting an existing immutable version', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    const existing = {
      id: 'plugin-resource',
      ghostId: 'demo-plugin',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    vi.mocked(fixture.client.listOwnedMekaPlugins).mockResolvedValue([existing]);
    vi.mocked(fixture.client.setMekaPluginAccess).mockResolvedValue({
      ...existing,
      visibility: 'public',
    });

    await expect(
      fixture.service.uploadMekaPlugin(
        new Uint8Array([1]),
        'demo-plugin',
        '1.0.0',
        'public',
        [],
        'release-1',
      ),
    ).resolves.toMatchObject({
      visibility: 'public',
      releasePublished: false,
    });
    expect(fixture.client.uploadMekaPlugin).not.toHaveBeenCalled();
    expect(fixture.client.setMekaPluginAccess).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'plugin-resource',
      'public',
      [],
    );
  });

  it('refuses to publish a lower version before contacting MCPRouter', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    vi.mocked(fixture.client.listOwnedMekaPlugins).mockResolvedValue([
      {
        id: 'plugin-resource',
        ghostId: 'demo-plugin',
        visibility: 'private' as const,
        sharedUsernames: [],
        currentRelease: {
          id: 'release-66',
          version: '1.0.66',
          sha256: 'a'.repeat(64),
          sizeBytes: 4,
          publishedAt: '2026-11-18T00:00:00.000Z',
        },
      },
    ]);

    const error = await fixture.service
      .uploadMekaPlugin(
        new Uint8Array([1]),
        'demo-plugin',
        '1.0.65',
        'private',
        [],
        'release-66',
      )
      .then(
        () => {
          throw new Error('expected the lower version publish to be rejected');
        },
        (reason: unknown) => reason as Error & { code: string },
      );

    expect(error.code).toBe('MEKA_ROUTER_VERSION_NOT_NEWER');
    expect(error.message).toContain('v1.0.66');
    expect(error.message).toContain('v1.0.65');
    expect(fixture.client.uploadMekaPlugin).not.toHaveBeenCalled();
    expect(fixture.client.setMekaPluginAccess).not.toHaveBeenCalled();
  });

  it.each([
    {
      conflict: 'the same version already published',
      serverError: 'This plugin version is already published',
      code: 'MEKA_ROUTER_VERSION_ALREADY_PUBLISHED',
    },
    {
      conflict: 'another account owning the plugin id',
      serverError: 'Another user already owns this plugin id',
      code: 'ALREADY_EXISTS',
    },
  ])(
    'maps a 409 ($conflict) to a stable code without leaking the response body',
    async ({ serverError, code }) => {
      const fixture = setup({ routerUrl: 'https://router.example' });
      fixture.secrets.set('meka.router.sessionToken', 'session-token');
      fixture.secrets.set('meka.router.clientKey', 'client-key');
      vi.mocked(fixture.client.listOwnedMekaPlugins).mockResolvedValue([
        {
          id: 'plugin-resource',
          ghostId: 'demo-plugin',
          visibility: 'private' as const,
          sharedUsernames: [],
          currentRelease: {
            id: 'release-1',
            version: '1.0.0',
            sha256: 'a'.repeat(64),
            sizeBytes: 4,
            publishedAt: '2026-11-18T00:00:00.000Z',
          },
        },
      ]);
      vi.mocked(fixture.client.uploadMekaPlugin).mockRejectedValue(
        new MekaRouterRequestError(
          `MCPRouter upload Meka Plugin failed (409): {"error":"${serverError}"}`,
          409,
          serverError,
        ),
      );

      const error = await fixture.service
        .uploadMekaPlugin(
          new Uint8Array([1]),
          'demo-plugin',
          '1.0.1',
          'private',
          [],
          'release-1',
        )
        .then(
          () => {
            throw new Error('expected the 409 publish to be rejected');
          },
          (reason: unknown) => reason as Error & { code: string },
        );

      expect(error.code).toBe(code);
      expect(error.message).toContain('HTTP 409');
      expect(error.message).not.toContain('{"error"');
      expect(error.message).not.toContain('"error"');
      expect(fixture.client.setMekaPluginAccess).not.toHaveBeenCalled();
    },
  );

  it('maps each MCPRouter read failure to a distinct reason without leaking credentials', async () => {
    const cases = [
      {
        name: 'missing binding',
        secrets: [] as string[],
        failure: null,
        code: 'MEKA_ROUTER_NOT_CONFIGURED',
        detail: 'MCPRouter is not configured (/api/meka-plugins)',
      },
      {
        name: 'expired session',
        secrets: ['meka.router.sessionToken', 'meka.router.clientKey'],
        failure: new MekaRouterRequestError(
          'MCPRouter list owned Meka Plugins failed (401): session=secret-cookie-value',
          401,
        ),
        code: 'MEKA_ROUTER_SESSION_EXPIRED',
        detail: 'MCPRouter session expired or has no permission (HTTP 401) at /api/meka-plugins',
      },
      {
        name: 'unsupported endpoint',
        secrets: ['meka.router.sessionToken', 'meka.router.clientKey'],
        failure: new MekaRouterRequestError(
          'MCPRouter list owned Meka Plugins failed (404): Not Found',
          404,
        ),
        code: 'MEKA_ROUTER_ENDPOINT_UNSUPPORTED',
        detail: 'MCPRouter does not support /api/meka-plugins (HTTP 404)',
      },
      {
        name: 'unreachable',
        secrets: ['meka.router.sessionToken', 'meka.router.clientKey'],
        failure: new TypeError('fetch failed'),
        code: 'MEKA_ROUTER_UNREACHABLE',
        detail: 'MCPRouter is unreachable at /api/meka-plugins',
      },
      {
        name: 'invalid response',
        secrets: ['meka.router.sessionToken', 'meka.router.clientKey'],
        failure: new MekaRouterResponseInvalidError('MCPRouter owned Plugin response is invalid'),
        code: 'MEKA_ROUTER_RESPONSE_INVALID',
        detail: 'MCPRouter returned an invalid response from /api/meka-plugins',
      },
    ];
    for (const testCase of cases) {
      const fixture = setup({ routerUrl: 'https://router.example' });
      for (const secret of testCase.secrets) fixture.secrets.set(secret, 'secret-value');
      if (testCase.failure) {
        vi.mocked(fixture.client.listOwnedMekaPlugins).mockRejectedValue(testCase.failure);
      }
      const error = await fixture.service
        .getMekaPluginUploadInfo('demo-plugin', '1.0.0')
        .then(
          () => {
            throw new Error(`${testCase.name}: expected the read to fail`);
          },
          (reason: unknown) => reason as Error & { code: string },
        );
      expect({ name: testCase.name, code: error.code, message: error.message }).toEqual({
        name: testCase.name,
        code: testCase.code,
        message: testCase.detail,
      });
      expect(error.message).not.toContain('secret');
      expect(error.message).not.toContain('cookie');
    }
  });

  it('publishes an immutable Meka Skill release and synchronizes exact-user access', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    const existing = {
      id: 'skill-resource',
      slug: 'release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        uncompressedSizeBytes: 8,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const updated = {
      ...existing,
      currentRelease: { ...existing.currentRelease, id: 'release-2', version: '2.0.0' },
    };
    vi.mocked(fixture.client.listOwnedMekaSkills).mockResolvedValue([existing]);
    vi.mocked(fixture.client.uploadMekaSkill).mockResolvedValue(updated);
    vi.mocked(fixture.client.setMekaSkillAccess).mockResolvedValue({
      ...updated,
      visibility: 'shared',
      sharedUsernames: ['alice'],
    });

    const source = {
      sourceId: 'source-1',
      directoryPath: 'C:\\skills\\release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      fileCount: 2,
      packageSizeBytes: 4,
    };
    await expect(fixture.service.getMekaSkillPublishInfo(source)).resolves.toMatchObject({
      source,
      suggestedVersion: '1.0.1',
      existing: {
        skillResourceId: 'skill-resource',
        currentReleaseId: 'release-1',
        currentVersion: '1.0.0',
      },
    });
    await expect(
      fixture.service.uploadMekaSkill(
        new Uint8Array([1, 2, 3, 4]),
        source,
        '2.0.0',
        'Adds Jira formatting',
        'shared',
        ['alice', 'alice'],
        'release-1',
      ),
    ).resolves.toEqual({
      skillId: 'release-notes',
      version: '2.0.0',
      visibility: 'shared',
      releasePublished: true,
    });
    expect(fixture.client.uploadMekaSkill).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      expect.any(Uint8Array),
      'skill-resource',
      'Adds Jira formatting',
    );
    expect(fixture.client.setMekaSkillAccess).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'skill-resource',
      'shared',
      ['alice'],
    );
  });

  it('synchronizes Meka Skill access without uploading an existing immutable version', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    const existing = {
      id: 'skill-resource',
      slug: 'release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        uncompressedSizeBytes: 8,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    vi.mocked(fixture.client.listOwnedMekaSkills).mockResolvedValue([existing]);
    vi.mocked(fixture.client.setMekaSkillAccess).mockResolvedValue({
      ...existing,
      visibility: 'public',
    });
    const source = {
      sourceId: 'source-1',
      directoryPath: 'C:\\skills\\release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      fileCount: 1,
      packageSizeBytes: 4,
    };

    await expect(
      fixture.service.uploadMekaSkill(
        new Uint8Array([1, 2, 3, 4]),
        source,
        '1.0.0',
        '',
        'public',
        [],
        'release-1',
      ),
    ).resolves.toEqual({
      skillId: 'release-notes',
      version: '1.0.0',
      visibility: 'public',
      releasePublished: false,
    });
    expect(fixture.client.uploadMekaSkill).not.toHaveBeenCalled();
    expect(fixture.client.setMekaSkillAccess).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'skill-resource',
      'public',
      [],
    );
  });

  it('suggests 1.0.0 when the Meka Skill does not exist remotely', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    vi.mocked(fixture.client.listOwnedMekaSkills).mockResolvedValue([]);
    const source = {
      sourceId: 'source-1',
      directoryPath: 'C:\\skills\\release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      fileCount: 1,
      packageSizeBytes: 100,
    };

    await expect(fixture.service.getMekaSkillPublishInfo(source)).resolves.toEqual({
      source,
      suggestedVersion: '1.0.0',
      existing: null,
    });
  });

  it('loads, updates, and deletes only the expected owned Meka Skill release', async () => {
    const fixture = setup({ routerUrl: 'https://router.example' });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    const existing = {
      id: 'skill-resource',
      slug: 'release-notes',
      name: 'Release notes',
      description: 'Prepare release notes',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        uncompressedSizeBytes: 8,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const updated = {
      ...existing,
      visibility: 'shared' as const,
      sharedUsernames: ['alice'],
    };
    vi.mocked(fixture.client.listOwnedMekaSkills).mockResolvedValue([existing]);
    vi.mocked(fixture.client.setMekaSkillAccess).mockResolvedValue(updated);

    await expect(fixture.service.getMekaSkillManagementInfo('skill-resource')).resolves.toEqual({
      skillResourceId: 'skill-resource',
      slug: 'release-notes',
      name: 'Release notes',
      currentReleaseId: 'release-1',
      currentVersion: '1.0.0',
      visibility: 'private',
      sharedUsernames: [],
    });
    await expect(
      fixture.service.updateMekaSkillAccess('skill-resource', 'release-1', 'shared', [
        'alice',
        'alice',
      ]),
    ).resolves.toMatchObject({
      visibility: 'shared',
      sharedUsernames: ['alice'],
    });
    expect(fixture.client.setMekaSkillAccess).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'skill-resource',
      'shared',
      ['alice'],
    );

    await expect(
      fixture.service.deleteMekaSkill('skill-resource', 'stale-release'),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(fixture.client.deleteMekaSkill).not.toHaveBeenCalled();

    await expect(
      fixture.service.deleteMekaSkill('skill-resource', 'release-1'),
    ).resolves.toBeUndefined();
    expect(fixture.client.deleteMekaSkill).toHaveBeenCalledWith(
      'https://router.example',
      'session-token',
      'skill-resource',
    );
  });

  it('exposes only project-bound tools and authorizes every high-risk call', async () => {
    const fixture = setup({
      routerUrl: 'https://router.example',
      mekadesignConfigured: true,
      projectRemoteInstanceIds: { 'project-1': ['bound-instance'] },
    });
    fixture.secrets.set('meka.router.sessionToken', 'session-token');
    fixture.secrets.set('meka.router.clientKey', 'client-key');
    fixture.secrets.set('meka.mekadesign.url', 'https://direct-design.example/api/mcp');
    vi.mocked(fixture.client.listTools).mockResolvedValue([
      { name: 'global-read' },
      { name: 'design-read' },
      { name: 'bound-read', annotations: { instanceId: 'bound-instance' } },
      { name: 'unbound-read', annotations: { instanceId: 'other-instance' } },
      { name: 'deploy-production', annotations: { riskLevel: 'high' } },
    ]);
    vi.mocked(fixture.client.listRoutes).mockResolvedValue([
      {
        id: 'router-design-read',
        toolName: 'design-read',
        endpoint: 'https://router-design.example/api/mcp',
        clientName: 'MekaDesign',
        enabled: true,
      },
    ]);
    vi.mocked(fixture.client.callTool).mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
    });

    await expect(fixture.service.listProjectTools('project-1')).resolves.toEqual([
      { name: 'global-read' },
      { name: 'bound-read', annotations: { instanceId: 'bound-instance' } },
      { name: 'deploy-production', annotations: { riskLevel: 'high' } },
    ]);
    await expect(fixture.service.callProjectTool('project-1', 'design-read', {})).rejects.toThrow(
      'only through the direct MekaDesign MCP',
    );
    await expect(fixture.service.callProjectTool('project-1', 'unbound-read', {})).rejects.toThrow(
      'not bound',
    );
    await expect(
      fixture.service.callProjectTool('project-1', 'deploy-production', {}),
    ).rejects.toThrow('explicit user approval');

    const authorize = vi.fn(async () => true);
    await expect(
      fixture.service.callProjectTool('project-1', 'deploy-production', {}, authorize),
    ).resolves.toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(authorize).toHaveBeenCalledWith({
      toolName: 'deploy-production',
      args: {},
      risk: 'high',
    });
    expect(fixture.client.callTool).toHaveBeenCalledWith(
      'https://router.example',
      'client-key',
      'deploy-production',
      {},
    );
    expect(fixture.client.callTool).not.toHaveBeenCalledWith(
      'https://router.example',
      'client-key',
      'design-read',
      {},
    );
  });

  it('attaches the 401 re-login hook to the client the production path builds', async () => {
    let persisted = `${JSON.stringify({
      schemaVersion: 1,
      routerUrl: 'https://router.example',
      routerUsername: 'alice',
      mekadesignConfigured: false,
    })}\n`;
    let temporary = '';
    const secrets = new Map<string, string>([
      ['meka.router.password', 'stored-password'],
      ['meka.router.sessionToken', 'expired-session'],
      ['meka.router.clientKey', 'client-key'],
    ]);
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const cookie = (init?.headers as Record<string, string> | undefined)?.cookie ?? '';
      seen.push(`${init?.method ?? 'GET'} ${url.pathname} ${cookie.split('=')[1] ?? 'none'}`);
      if (url.pathname === '/api/auth/login') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'set-cookie': 'session=fresh-session; Path=/' },
        });
      }
      if (cookie !== 'session=fresh-session') {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (url.pathname === '/api/keys') {
        return new Response(JSON.stringify([{ name: 'xdt-maker-meka', key: 'client-key' }]), {
          status: 200,
        });
      }
      if (url.pathname === '/api/projects') {
        return new Response(JSON.stringify([{ id: 'project-1', name: 'Project One' }]), {
          status: 200,
        });
      }
      return new Response('[]', { status: 200 });
    }) as unknown as Parameters<typeof createMekaRouterService>[0]['fetchImpl'];

    const service = createMekaRouterService({
      configPath: 'C:\\userData\\meka-assistant-settings.json',
      vault: {
        read: (key: string) => secrets.get(key) ?? null,
        store: (key: string, value: string) => {
          secrets.set(key, value);
        },
        remove: (key: string) => {
          secrets.delete(key);
        },
      },
      fetchImpl,
      readFile: async () => persisted,
      writeFile: async (_filePath, content) => {
        temporary = content;
      },
      rename: async () => {
        persisted = temporary;
      },
      unlink: async () => undefined,
      mkdir: async () => undefined,
    });

    await expect(service.listTemplates()).resolves.toEqual([
      { id: 'project-1', name: 'Project One', description: null },
    ]);
    expect(seen[0]).toBe('GET /api/projects expired-session');
    expect(seen).toContain('POST /api/auth/login none');
    expect(seen).toContain('GET /api/projects fresh-session');
    expect(secrets.get('meka.router.sessionToken')).toBe('fresh-session');
  });
});
