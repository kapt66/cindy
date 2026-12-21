import { beforeEach, describe, expect, it, vi } from 'vitest';

const GATEWAY_ENDPOINT = 'https://gateway.cindy.test/v1';
const GATEWAY_KEY = 'gateway-fixture-key';
const BYOK_ENDPOINT = 'https://byok.example.test/v1';
const BYOK_KEY = 'byok-fixture-key';
const CODEX_OAUTH_UPSTREAM_FIXTURE = 'https://chatgpt.com/backend-api/codex';

const readClaudeApiKey = vi.fn<() => string | null>(() => null);
const getActiveCatalog = vi.fn<() => { providers: unknown[]; modelRegistry?: unknown }>(() => ({
  providers: [],
}));
const resolveProviderRouteDecision = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const inferProviderIdForModel = vi.fn<(...args: unknown[]) => string | null>(() => null);
const isProviderRouteMutationInProgress = vi.fn<(...args: unknown[]) => boolean>(() => false);
const hasCustomProviderKey = vi.fn<(...args: unknown[]) => boolean>(() => true);
const getProviderRouteCredentialRevision = vi.fn<(...args: unknown[]) => number>(() => 0);
const getMekaManagedSupply = vi.fn();
const getPsbSessionStatusStore = vi.fn<() => unknown>(() => null);
const isDeviceLinkInvoke = vi.fn<() => boolean>(() => false);
const ownerSession = vi.hoisted(() => ({ scopeKey: 'cloud:owner-a:1', boundaryPending: false }));
const readMcprInstanceState = vi.fn<
  (instanceId: string) => Promise<'available' | 'unavailable' | 'unknown'>
>(async () => 'available');
const listMcprInstances = vi.fn<() => Promise<{
  id: string;
  supported: boolean;
  available: boolean;
  capabilities?: { hostEgress?: boolean };
}[]>>();

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaRouterService: () => ({ listInstances: listMcprInstances }),
}));

vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => ownerSession.scopeKey,
  isAppSessionBoundaryPending: () => ownerSession.boundaryPending,
}));

vi.mock('../auth-adapters.js', () => ({ readClaudeApiKey: () => readClaudeApiKey() }));
vi.mock('../active-catalog.js', () => ({ getActiveCatalog: () => getActiveCatalog() }));
vi.mock('../provider-route.js', () => ({
  resolveProviderRouteDecision: (...args: unknown[]) => resolveProviderRouteDecision(...args),
  inferProviderIdForModel: (...args: unknown[]) => inferProviderIdForModel(...args),
  isProviderRouteMutationInProgress: (...args: unknown[]) =>
    isProviderRouteMutationInProgress(...args),
  hasCustomProviderKey: (...args: unknown[]) => hasCustomProviderKey(...args),
  getProviderRouteCredentialRevision: (...args: unknown[]) =>
    getProviderRouteCredentialRevision(...args),
}));
vi.mock('../codex-gateway-config.desktop.js', () => ({
  buildCodexGatewayBaseUrl: () => GATEWAY_ENDPOINT,
  CODEX_OAUTH_UPSTREAM: 'https://chatgpt.com/backend-api/codex',
}));
vi.mock('../meka-model-provider.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../meka-model-provider.js')>(),
  getMekaManagedSupply: () => getMekaManagedSupply(),
}));
vi.mock('../psb-session-status.js', () => ({
  getPsbSessionStatusStore: () => getPsbSessionStatusStore(),
}));
vi.mock('../../device-link/invoke-context.js', () => ({
  isDeviceLinkInvoke: () => isDeviceLinkInvoke(),
}));
vi.mock('../model-disable-store.js', () => ({
  readModelDisableOverrides: () => ({ disabledModels: {}, disabledProviders: {} }),
}));

import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../../../shared/meka-model-supply-action.js';
import type {
  PsbRemoteSession,
  PsbRemoteWorkspace,
  PsbSessionStatusResult,
} from '../../../shared/psb-remote-workspace.js';
import { bindMekaAutoReviewWorkspace } from '../../meka-psb/mekaAutoReviewWorkspaceBinding.js';
import { buildMekaManagedProvider } from '../meka-model-provider.js';
import {
  readRemoteCodexRouteMaterial,
  resetRemoteCodexRouteCacheForTests,
  resolveRemoteCodexRoute,
  setRemoteCodexMcprInstanceReaderForTests,
  setRemoteCodexOauthEgressSupportForTests,
} from '../remote-codex-route.js';

function byokProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'byok-openai-codex',
    name: 'BYOK OpenAI',
    source: 'organization',
    auth: { method: 'managed' },
    agents: ['codex'],
    routing: {
      codex: {
        upstream: BYOK_ENDPOINT,
        authStrategy: 'api-key-header',
        wireProtocol: 'openai-responses',
        forceCindyCodexOriginator: true,
      },
    },
    models: { codex: [] },
    ...overrides,
  };
}

function byokResolved(overrides: Record<string, unknown> = {}) {
  return {
    providerId: 'byok-openai-codex',
    routing: {
      upstream: BYOK_ENDPOINT,
      authStrategy: 'api-key-header',
      wireProtocol: 'openai-responses',
      forceCindyCodexOriginator: true,
    },
    decision: {
      upstreamOverride: BYOK_ENDPOINT,
      headerOverride: {
        authorization: `Bearer ${BYOK_KEY}`,
        originator: 'cindy',
      },
    },
    ...overrides,
  };
}

const tunnelInput = {
  remoteHostId: 'psb:session-1',
  sessionId: 'session-1',
  providerId: 'byok-openai-codex',
  model: 'byok-openai-codex/gpt-fixture',
};

async function resolveMaterial(input: Parameters<typeof resolveRemoteCodexRoute>[0]) {
  const handle = await resolveRemoteCodexRoute(input);
  expect(handle).not.toBeNull();
  return { handle: handle!, material: readRemoteCodexRouteMaterial(handle!) };
}

const MEKA_MODEL = 'meka-fixture-model';
const MEKA_KEY = 'meka-fixture-key';
const MEKA_ENDPOINT = 'https://responses.meka.example.test/v1';
const PSB_SESSION_ID = 'psb-fixture-session';
const LOCAL_SESSION_ID = 'local-fixture-session';
const PSB_REMOTE_HOST_ID = `psb:${PSB_SESSION_ID}`;
const MCPR_REMOTE_HOST_ID = 'mcpr:instance-fixture';

function mekaSupplyFixture(overrides: {
  lease?: AbortController;
  snapshotState?: 'ready' | 'loading' | 'empty';
  models?: Array<{ id: string; name: string; discoveredMetadata?: { efforts?: string[] } }>;
  credentials?: { baseUrl: string; apiKey: string } | null;
} = {}) {
  const lease = overrides.lease ?? new AbortController();
  return {
    lease,
    readSnapshot: vi.fn(() => ({
      source: MEKA_MANAGED_MODEL_PROVIDER_ID,
      state: overrides.snapshotState ?? 'ready',
      models: overrides.models ?? [{ id: MEKA_MODEL, name: 'Meka fixture' }],
    })),
    readCredentials: vi.fn<() => { source: string; baseUrl: string; apiKey: string } | null>(() => {
      const credentials = overrides.credentials;
      if (credentials === undefined) {
        return { source: MEKA_MANAGED_MODEL_PROVIDER_ID, baseUrl: MEKA_ENDPOINT, apiKey: MEKA_KEY };
      }
      return credentials === null
        ? null
        : { source: MEKA_MANAGED_MODEL_PROVIDER_ID, ...credentials };
    }),
    readCredentialSignal: vi.fn<() => AbortSignal | null>(() => lease.signal),
    rejectMekaCredential: vi.fn(),
  };
}

type MekaSupplyFixture = ReturnType<typeof mekaSupplyFixture>;

function publishMekaProvider(supply: MekaSupplyFixture) {
  const provider = buildMekaManagedProvider(supply as never);
  getActiveCatalog.mockReturnValue({ providers: [provider] });
  return provider;
}

function mekaRouteInput(
  overrides: Partial<Parameters<typeof resolveRemoteCodexRoute>[0]> = {},
): Parameters<typeof resolveRemoteCodexRoute>[0] {
  return {
    remoteHostId: PSB_REMOTE_HOST_ID,
    sessionId: LOCAL_SESSION_ID,
    providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
    model: MEKA_MODEL,
    ...overrides,
  };
}

function mekaPsbStatus(overrides: {
  session?: Partial<PsbRemoteSession>;
  workspace?: Partial<PsbRemoteWorkspace>;
  occupancy?: Partial<PsbRemoteWorkspace['occupancy']>;
} = {}): PsbSessionStatusResult {
  const workspace: PsbRemoteWorkspace = {
    id: 'psb-workspace-1',
    title: 'Fixture workspace',
    note: '',
    clientId: 'psb-client-1',
    clientName: 'Fixture machine',
    clientOnline: true,
    clientPlatform: 'linux',
    state: 'ready',
    templateKey: null,
    templateTitle: null,
    directoryName: 'fixture-dir',
    clientPath: '/home/fixture',
    occupancy: {
      occupied: true,
      byMe: true,
      personId: 'person-me',
      personName: 'Me',
      occupiedAt: 1,
      ...overrides.occupancy,
    },
    usable: true,
    unusableReason: null,
    sessionCount: 0,
    webUrl: null,
    sessionsWebUrl: null,
    ...overrides.workspace,
  };
  const session: PsbRemoteSession = {
    id: PSB_SESSION_ID,
    workspaceId: workspace.id,
    clientId: workspace.clientId,
    title: 'Fixture session',
    agentKind: 'codex',
    status: 'running',
    statusMessage: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdBy: { personId: 'person-me', personName: 'Me', source: 'cindy' },
    webUrl: null,
    ...overrides.session,
  };
  return { session, workspace };
}

function installPsbStatus(result: PsbSessionStatusResult) {
  const store = { readMekaSessionForCredential: vi.fn(async () => result) };
  getPsbSessionStatusStore.mockReturnValue(store);
  return store;
}

function installReadyMeka(options: { supply?: MekaSupplyFixture } = {}) {
  const supply = options.supply ?? mekaSupplyFixture();
  publishMekaProvider(supply);
  getMekaManagedSupply.mockReturnValue(supply);
  const store = installPsbStatus(mekaPsbStatus());
  return { supply, store };
}

beforeEach(() => {
  resetRemoteCodexRouteCacheForTests();
  readClaudeApiKey.mockReset().mockReturnValue(GATEWAY_KEY);
  getActiveCatalog.mockReset().mockReturnValue({ providers: [] });
  resolveProviderRouteDecision.mockReset().mockResolvedValue(null);
  inferProviderIdForModel.mockReset().mockReturnValue(null);
  isProviderRouteMutationInProgress.mockReset().mockReturnValue(false);
  hasCustomProviderKey.mockReset().mockReturnValue(true);
  getProviderRouteCredentialRevision.mockReset().mockReturnValue(0);
  getMekaManagedSupply.mockReset().mockReturnValue(undefined);
  getPsbSessionStatusStore.mockReset().mockReturnValue(null);
  isDeviceLinkInvoke.mockReset().mockReturnValue(false);
  ownerSession.scopeKey = 'cloud:owner-a:1';
  ownerSession.boundaryPending = false;
  readMcprInstanceState.mockReset().mockResolvedValue('available');
  listMcprInstances.mockReset().mockResolvedValue([]);
  setRemoteCodexMcprInstanceReaderForTests(readMcprInstanceState);
  setRemoteCodexOauthEgressSupportForTests(undefined);
});

describe('resolveRemoteCodexRoute — transport 边界', () => {
  it('只处理 psb/mcpr;SSH 与本地返回 null 且不读任何凭证', async () => {
    for (const remoteHostId of ['ssh-host-1', '']) {
      await expect(
        resolveRemoteCodexRoute({ remoteHostId, providerId: null, model: 'gpt-fixture' }),
      ).resolves.toBeNull();
    }
    expect(readClaudeApiKey).not.toHaveBeenCalled();
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });
});

describe('resolveRemoteCodexRoute — 网关 route', () => {
  it.each([null, 'xd'])('providerId=%s → gateway endpoint + 本机 key,handle 不含密钥', async (providerId) => {
    for (const remoteHostId of ['psb:session-1', 'mcpr:instance-1']) {
      const { handle, material } = await resolveMaterial({
        remoteHostId,
        providerId,
        model: 'gpt-fixture',
      });
      expect(handle.credentialMode).toBe('gateway-key');
      expect(material).toMatchObject({
        authKind: 'gateway-key',
        endpoint: GATEWAY_ENDPOINT,
        apiKey: GATEWAY_KEY,
      });
      expect(material.routeKey).toMatch(/^[a-f0-9]{64}$/);
      expect(material.routeKey).not.toContain(GATEWAY_KEY);
      expect(JSON.stringify(handle)).not.toContain(GATEWAY_KEY);
    }
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it('缺网关 key → REMOTE_CODEX_GATEWAY_KEY_REQUIRED,不打未鉴权请求', async () => {
    readClaudeApiKey.mockReturnValue(null);
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:session-1', providerId: null, model: 'm' }),
    ).rejects.toThrow('[REMOTE_CODEX_GATEWAY_KEY_REQUIRED]');
  });

  it('key 轮换改变 routeKey(旧 key 的 route 不再复用)', async () => {
    const first = await resolveMaterial({ remoteHostId: 'psb:s', providerId: null, model: 'm' });
    readClaudeApiKey.mockReturnValue('gateway-fixture-key-rotated');
    const second = await resolveMaterial({ remoteHostId: 'psb:s', providerId: null, model: 'm' });
    expect(second.handle.routeKey).not.toBe(first.handle.routeKey);
    expect(second.material.apiKey).toBe('gateway-fixture-key-rotated');
  });
});

describe('resolveRemoteCodexRoute — 显式 Provider(组织 BYOK / 用户 key)', () => {
  it('providerId=null 时按模型的唯一来源推断 BYOK route,不回落网关', async () => {
    readClaudeApiKey.mockReturnValue(null);
    inferProviderIdForModel.mockReturnValue('byok-openai-codex');
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved());

    const { handle, material } = await resolveMaterial({
      remoteHostId: 'psb:session-1',
      providerId: null,
      model: 'byok-openai-codex/gpt-fixture',
    });

    expect(handle.credentialMode).toBe('provider-oauth');
    expect(material).toMatchObject({ authKind: 'api-key', endpoint: BYOK_ENDPOINT });
  });

  it('组织 BYOK → provider-oauth + api-key endpoint;不要求本机网关 key', async () => {
    readClaudeApiKey.mockReturnValue(null);
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved());

    const { handle, material } = await resolveMaterial(tunnelInput);

    expect(handle.credentialMode).toBe('provider-oauth');
    expect(material).toMatchObject({
      authKind: 'api-key',
      endpoint: BYOK_ENDPOINT,
      apiKey: BYOK_KEY,
      httpHeaders: { originator: 'cindy' },
    });
    expect(material.envHeaders).toBeUndefined();
    expect(material.routeKey).not.toContain(BYOK_KEY);
    expect(JSON.stringify(handle)).not.toContain(BYOK_KEY);
    expect(resolveProviderRouteDecision).toHaveBeenCalledWith(
      'byok-openai-codex',
      'codex',
      null,
      tunnelInput.model,
      'session-1',
    );
  });

  it('组织 BYOK 在 MCPR transport 上同样直接表达(OpenAI-Codex 的 API-key 形态)', async () => {
    readClaudeApiKey.mockReturnValue(null);
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved());

    const { handle, material } = await resolveMaterial({
      ...tunnelInput,
      remoteHostId: MCPR_REMOTE_HOST_ID,
    });

    expect(handle.credentialMode).toBe('provider-oauth');
    expect(material).toMatchObject({
      authKind: 'api-key',
      endpoint: BYOK_ENDPOINT,
      apiKey: BYOK_KEY,
      httpHeaders: { originator: 'cindy' },
    });
    expect(JSON.stringify(handle)).not.toContain(BYOK_KEY);
    expect(readMcprInstanceState).not.toHaveBeenCalled();
    expect(getMekaManagedSupply).not.toHaveBeenCalled();
  });

  it('用户 API key → 只取 Bearer;其余 header 走 env 名 + 值,不进 handle', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [
        byokProvider({
          id: 'my-byok',
          name: 'My BYOK',
          source: 'user',
          auth: { method: 'apiKey' },
        }),
      ],
    });
    resolveProviderRouteDecision.mockResolvedValue({
      providerId: 'my-byok',
      routing: {
        upstream: BYOK_ENDPOINT,
        authStrategy: 'api-key-header',
        wireProtocol: 'openai-responses',
      },
      decision: {
        upstreamOverride: BYOK_ENDPOINT,
        headerOverride: {
          authorization: `Bearer ${BYOK_KEY}`,
          'x-tenant-secret': 'tenant-fixture-value\r\ninjected: bad',
        },
      },
    });

    const { material } = await resolveMaterial({ ...tunnelInput, providerId: 'my-byok' });

    expect(material.apiKey).toBe(BYOK_KEY);
    expect(material.httpHeaders).toBeUndefined();
    expect(material.envHeaders).toEqual({ 'x-tenant-secret': 'XDT_CODEX_HDR_0' });
    expect(material.envValues).toEqual({
      XDT_CODEX_HDR_0: 'tenant-fixture-value injected: bad',
    });
  });

  it('routeKey 不含 model:同 endpoint/key 下切模型可复用 host', async () => {
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved());
    const first = await resolveMaterial(tunnelInput);
    const second = await resolveMaterial({ ...tunnelInput, model: 'byok-openai-codex/another' });
    expect(second.handle.routeKey).toBe(first.handle.routeKey);
  });

  it('credential revision 改变 routeKey(凭证轮换后旧 route 不再复用)', async () => {
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved());
    const first = await resolveMaterial(tunnelInput);
    getProviderRouteCredentialRevision.mockReturnValue(1);
    const second = await resolveMaterial(tunnelInput);
    expect(second.handle.routeKey).not.toBe(first.handle.routeKey);
  });
});

describe('resolveRemoteCodexRoute — 远端不可表达的来源 → 类型化拒绝', () => {
  function providerWith(routing: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
      id: 'p',
      name: 'P',
      source: 'user',
      auth: { method: 'apiKey' },
      agents: ['codex'],
      routing: { codex: { upstream: BYOK_ENDPOINT, authStrategy: 'api-key-header', ...routing } },
      models: { codex: [] },
      ...overrides,
    };
  }

  it('PSB 上订阅 OAuth → REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED(旧客户端无 host-egress 通道)', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith(
          { upstream: CODEX_OAUTH_UPSTREAM_FIXTURE, authStrategy: 'oauth-passthrough', wireProtocol: 'openai-responses' },
          { id: 'openai', source: 'builtin', auth: { method: 'oauth', native: 'codex' } },
        ),
      ],
    });
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'openai', model: 'gpt-fixture' }),
    ).rejects.toThrow('[REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED]');
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it.each(['openai', 'openai-independent'])('materializes a credential-free host-egress route for %s', async (providerId) => {
    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith(
          { upstream: CODEX_OAUTH_UPSTREAM_FIXTURE, authStrategy: 'oauth-passthrough', wireProtocol: 'openai-responses' },
          { id: providerId, source: providerId === 'openai' ? 'builtin' : 'user', auth: { method: 'oauth', native: 'codex' } },
        ),
      ],
    });
    setRemoteCodexOauthEgressSupportForTests(async () => 'supported');
    const { handle, material } = await resolveMaterial({
      remoteHostId: 'mcpr:instance-1',
      sessionId: 'app-session-1',
      providerId,
      model: 'gpt-6.2-sol',
    });
    expect(handle).toEqual({
      routeKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      credentialMode: 'provider-oauth',
    });
    expect(material).toMatchObject({
      authKind: 'host-egress',
      credentialMode: 'provider-oauth',
      endpoint: CODEX_OAUTH_UPSTREAM_FIXTURE,
      egress: {
        providerId,
        model: 'gpt-6.2-sol',
        upstream: CODEX_OAUTH_UPSTREAM_FIXTURE,
        remoteHostId: 'mcpr:instance-1',
        sessionId: 'app-session-1',
        ownerScope: 'cloud:owner-a:1',
      },
    });
    const serialized = JSON.stringify({ handle, egress: material.egress });
    expect(serialized).not.toMatch(/authorization|bearer|accessToken|apiKey/i);
    expect(material.apiKey).toBeUndefined();
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'old runtime', capabilities: undefined, error: 'REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED' },
    { name: 'explicitly unsupported runtime', capabilities: { hostEgress: false }, error: 'REMOTE_CODEX_OAUTH_EGRESS_UNSUPPORTED' },
    { name: 'instance list failure', listFailed: true, error: 'REMOTE_PROVIDER_UPDATING' },
  ])('reports the correct admission error for $name', async ({ capabilities, listFailed, error }) => {
    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith(
          { upstream: CODEX_OAUTH_UPSTREAM_FIXTURE, authStrategy: 'oauth-passthrough' },
          { id: 'openai', source: 'builtin', auth: { method: 'oauth', native: 'codex' } },
        ),
      ],
    });
    const input = {
      remoteHostId: 'mcpr:instance-1',
      sessionId: 'app-session-1',
      providerId: 'openai',
      model: 'gpt-fixture',
    };
    if (listFailed) {
      listMcprInstances.mockRejectedValue(new Error('Router unreachable'));
    } else {
      listMcprInstances.mockResolvedValue([{
        id: 'instance-1', supported: true, available: true,
        ...(capabilities === undefined ? {} : { capabilities }),
      }]);
    }
    await expect(resolveRemoteCodexRoute(input)).rejects.toThrow(`[${error}]`);
  });

  it('订阅 OAuth 但上游不是受支持的 ChatGPT 后端 → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith(
          { upstream: BYOK_ENDPOINT, authStrategy: 'oauth-passthrough' },
          { id: 'openai', source: 'builtin', auth: { method: 'oauth', native: 'codex' } },
        ),
      ],
    });
    setRemoteCodexOauthEgressSupportForTests(async () => 'supported');
    await expect(
      resolveRemoteCodexRoute({
        remoteHostId: 'mcpr:instance-1',
        sessionId: 'app-session-1',
        providerId: 'openai',
        model: 'gpt-fixture',
      }),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
  });

  it.each([
    ['openai-chat', 'openai-responses', undefined, true],
    ['openai-responses', 'openai-chat', undefined, false],
    ['openai-responses', 'openai-responses', '/tenant/responses', false],
  ] as const)('launches %s defaults with model wire %s and path %s only if expressible', async (defaultWire, wireProtocol, requestPath, allowed) => {
    const provider = providerWith({ wireProtocol: defaultWire });
    getActiveCatalog.mockReturnValue({ providers: [provider] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved({
      providerId: 'p', routing: { ...provider.routing.codex, wireProtocol, requestPath },
    }));
    const input = { remoteHostId: 'psb:s', providerId: 'p', model: 'override-model' };
    if (allowed) {
      expect((await resolveMaterial(input)).material).toMatchObject({ endpoint: BYOK_ENDPOINT });
    } else {
      await expect(resolveRemoteCodexRoute(input)).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    }
    expect(resolveProviderRouteDecision).toHaveBeenCalledWith('p', 'codex', GATEWAY_KEY, input.model, undefined);
  });

  it('modelIdRewrite / modelInterface 改写 → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    for (const routing of [
      { modelIdRewrite: { stripPrefix: 'p/' } },
      { modelInterface: { wireModelId: 'wire-other' } },
    ]) {
      const provider = providerWith(routing);
      getActiveCatalog.mockReturnValue({ providers: [provider] });
      resolveProviderRouteDecision.mockResolvedValue(byokResolved({ routing: provider.routing.codex }));
      await expect(
        resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
      ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    }
  });

  it('headerOverrideState (custom headers) → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    const provider = providerWith({ headerOverrideState: 'configured' });
    getActiveCatalog.mockReturnValue({ providers: [provider] });
    resolveProviderRouteDecision.mockResolvedValue(byokResolved({ routing: provider.routing.codex }));
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
  });

  it('authStrategy=none → REMOTE_LOCAL_ONLY_PROVIDER', async () => {
    const provider = providerWith({ authStrategy: 'none' });
    getActiveCatalog.mockReturnValue({ providers: [provider] });
    hasCustomProviderKey.mockReturnValue(false);
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
    ).rejects.toThrow('[REMOTE_LOCAL_ONLY_PROVIDER]');
  });

  it('loopback upstream → REMOTE_LOCAL_ONLY_PROVIDER(远端 localhost 必错)', async () => {
    getActiveCatalog.mockReturnValue({ providers: [providerWith({})] });
    resolveProviderRouteDecision.mockResolvedValue({
      providerId: 'p',
      routing: {
        upstream: BYOK_ENDPOINT,
        authStrategy: 'api-key-header',
        wireProtocol: 'openai-responses',
      },
      decision: {
        upstreamOverride: 'http://127.0.0.1:8080/v1',
        headerOverride: { authorization: `Bearer ${BYOK_KEY}` },
      },
    });
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
    ).rejects.toThrow('[REMOTE_LOCAL_ONLY_PROVIDER]');
  });

  it('未知 / disabled / 非 user-or-organization Provider → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'ghost', model: 'm' }),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');

    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith({ disabled: true }),
        providerWith({}, { id: 'builtin-p', source: 'builtin' }),
      ],
    });
    for (const providerId of ['p', 'builtin-p']) {
      await expect(
        resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId, model: 'm' }),
      ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    }
  });

  it('Provider 未存 key → REMOTE_PROVIDER_UNSUPPORTED(不拿哑 Bearer 启动远端)', async () => {
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    hasCustomProviderKey.mockReturnValue(false);
    await expect(resolveRemoteCodexRoute(tunnelInput)).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it('mutation 窗口 → REMOTE_PROVIDER_UPDATING(不误报不支持、不解析)', async () => {
    isProviderRouteMutationInProgress.mockReturnValue(true);
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    await expect(resolveRemoteCodexRoute(tunnelInput)).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it('resolver 返回 null:窗口已关 → UNSUPPORTED;窗口开启 → UPDATING', async () => {
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    resolveProviderRouteDecision.mockResolvedValue(null);
    await expect(resolveRemoteCodexRoute(tunnelInput)).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    isProviderRouteMutationInProgress.mockReturnValueOnce(false).mockReturnValue(true);
    await expect(resolveRemoteCodexRoute(tunnelInput)).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('decision 无 upstreamOverride 或无 Bearer authorization → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    getActiveCatalog.mockReturnValue({ providers: [byokProvider()] });
    for (const decision of [
      { headerOverride: { authorization: `Bearer ${BYOK_KEY}` } },
      { upstreamOverride: BYOK_ENDPOINT, headerOverride: { 'x-api-key': 'not-bearer' } },
      { upstreamOverride: BYOK_ENDPOINT },
    ]) {
      resolveProviderRouteDecision.mockResolvedValue({
        providerId: 'byok-openai-codex',
        routing: byokProvider().routing.codex,
        decision,
      });
      await expect(resolveRemoteCodexRoute(tunnelInput)).rejects.toThrow(
        '[REMOTE_PROVIDER_UNSUPPORTED]',
      );
    }
  });
});

describe('readRemoteCodexRouteMaterial', () => {
  it('handle 对应的 material 不在本进程时给清晰错误且不含密钥', async () => {
    await resolveMaterial({ remoteHostId: 'psb:s', providerId: null, model: 'm' });
    expect(() =>
      readRemoteCodexRouteMaterial({
        routeKey: 'f'.repeat(64),
        credentialMode: 'gateway-key',
      }),
    ).toThrow('[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED]');
    let message = '';
    try {
      readRemoteCodexRouteMaterial({ routeKey: 'f'.repeat(64), credentialMode: 'gateway-key' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain(GATEWAY_KEY);
    expect(message).not.toContain(BYOK_KEY);
  });
});

describe('resolveRemoteCodexRoute — 内置 Cindy Meka 仅限本人占用的 PSB Codex 会话', () => {
  it('成功路径:handle 只含 routeKey / credentialMode / mekaExactModel,秘密只留在 material', async () => {
    const { supply, store } = installReadyMeka();
    const handle = await resolveRemoteCodexRoute(
      mekaRouteInput({ providerId: ` ${MEKA_MANAGED_MODEL_PROVIDER_ID} ` }),
    );

    expect(handle).toEqual({
      routeKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      credentialMode: 'provider-oauth',
      mekaExactModel: true,
    });
    const serialized = JSON.stringify(handle);
    expect(serialized).not.toContain(MEKA_KEY);
    expect(serialized).not.toContain('responses.meka.example.test');
    expect(serialized).not.toContain('apiKey');
    expect(serialized).not.toContain('endpoint');
    expect(store.readMekaSessionForCredential).toHaveBeenCalledWith(PSB_SESSION_ID);
    expect(store.readMekaSessionForCredential).toHaveBeenCalledTimes(1);

    const material = readRemoteCodexRouteMaterial(handle!, PSB_REMOTE_HOST_ID);
    expect(material).toMatchObject({
      routeKey: handle!.routeKey,
      credentialMode: 'provider-oauth',
      authKind: 'api-key',
      endpoint: MEKA_ENDPOINT,
      apiKey: MEKA_KEY,
    });
  });

  it('uses a PSB automation workspace only for the bound review session and account', async () => {
    const { store } = installReadyMeka();
    store.readMekaSessionForCredential.mockResolvedValue(mekaPsbStatus({
      occupancy: { occupied: false, byMe: false, personId: null },
      workspace: { usable: false },
    }));
    const input = mekaRouteInput();
    const controller = new AbortController();
    const revoke = bindMekaAutoReviewWorkspace(input.sessionId!, {
      ownerScope: ownerSession.scopeKey, remoteHostId: input.remoteHostId, signal: controller.signal,
    });
    try {
      const priorScope = ownerSession.scopeKey;
      ownerSession.scopeKey = 'cloud:owner-b:1';
      try {
        await expect(resolveRemoteCodexRoute(input)).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
      } finally {
        ownerSession.scopeKey = priorScope;
      }
      await expect(resolveRemoteCodexRoute({ ...input, remoteHostId: 'psb:unbound-session' })).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
      await expect(resolveRemoteCodexRoute({ ...input, sessionId: 'different-local-session' })).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
      store.readMekaSessionForCredential.mockClear();
      const route = (await resolveRemoteCodexRoute(input))!;
      expect(store.readMekaSessionForCredential).not.toHaveBeenCalled();
      const material = readRemoteCodexRouteMaterial(route, input.remoteHostId);
      expect(material.apiKey).toBe(MEKA_KEY);
      controller.abort();
      expect(material.mekaLease?.signal.aborted).toBe(true);
      expect(() => material.mekaLease?.assertWrite()).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    } finally {
      revoke();
    }
    await expect(resolveRemoteCodexRoute(input)).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
  });

  it('material 只按本远端身份取用,assertWrite 拒绝跨型号、租约 abort 后拒绝继续写', async () => {
    const { supply } = installReadyMeka();
    const handle = (await resolveRemoteCodexRoute(mekaRouteInput()))!;

    expect(() => readRemoteCodexRouteMaterial(handle, 'psb:another-session')).toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
    expect(() => readRemoteCodexRouteMaterial(handle)).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(() =>
      readRemoteCodexRouteMaterial(
        { routeKey: handle.routeKey, credentialMode: handle.credentialMode },
        PSB_REMOTE_HOST_ID,
      ),
    ).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');

    const material = readRemoteCodexRouteMaterial(handle, PSB_REMOTE_HOST_ID);
    const assertWrite = material.mekaLease!.assertWrite;
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: 'other-model' } })),
    ).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: MEKA_MODEL } })),
    ).not.toThrow();

    supply.lease.abort();
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: MEKA_MODEL } })),
    ).toThrow('[REMOTE_PROVIDER_UPDATING]');
  });

  it('供给缺失 / 租约缺失 → 可重试分类,且不读 PSB 状态', async () => {
    const ready = mekaSupplyFixture();
    publishMekaProvider(ready);
    const store = { readMekaSessionForCredential: vi.fn() };
    getPsbSessionStatusStore.mockReturnValue(store);

    getMekaManagedSupply.mockReturnValue(undefined);
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );

    const noLease = mekaSupplyFixture();
    noLease.readCredentialSignal.mockReturnValue(null);
    getMekaManagedSupply.mockReturnValue(noLease);
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );

    expect(store.readMekaSessionForCredential).not.toHaveBeenCalled();
    expect(noLease.readCredentials).not.toHaveBeenCalled();
  });

  it('租约已 abort → 可重试分类(不是「没显式选择」)', async () => {
    const supply = mekaSupplyFixture();
    publishMekaProvider(supply);
    getMekaManagedSupply.mockReturnValue(supply);
    supply.lease.abort();

    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('供给快照还没 ready(loading)→ 可重试分类,不读 PSB 状态', async () => {
    const supply = mekaSupplyFixture({ snapshotState: 'loading' });
    publishMekaProvider(supply);
    getMekaManagedSupply.mockReturnValue(supply);
    const store = { readMekaSessionForCredential: vi.fn() };
    getPsbSessionStatusStore.mockReturnValue(store);

    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
    expect(store.readMekaSessionForCredential).not.toHaveBeenCalled();
  });

  it('PSB 状态读取失败 / 超时 / store 未装配 → 可重试分类', async () => {
    const supply = mekaSupplyFixture();
    publishMekaProvider(supply);
    getMekaManagedSupply.mockReturnValue(supply);

    getPsbSessionStatusStore.mockReturnValue({
      readMekaSessionForCredential: vi.fn(async () => {
        throw new Error('PSB session status request timed out');
      }),
    });
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );

    getPsbSessionStatusStore.mockReturnValue(null);
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('读 PSB 状态期间供给被重领 → 可重试分类(不继续物化旧租约)', async () => {
    const first = mekaSupplyFixture();
    const next = mekaSupplyFixture();
    publishMekaProvider(first);
    getMekaManagedSupply.mockReturnValue(first);
    getPsbSessionStatusStore.mockReturnValue({
      readMekaSessionForCredential: vi.fn(async () => {
        getMekaManagedSupply.mockReturnValue(next);
        return mekaPsbStatus();
      }),
    });

    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('SSH transport 显式选 Meka → 永久拒绝,不读 PSB 状态、不请求凭证', async () => {
    const supply = mekaSupplyFixture();
    publishMekaProvider(supply);
    getMekaManagedSupply.mockReturnValue(supply);
    const store = { readMekaSessionForCredential: vi.fn() };
    getPsbSessionStatusStore.mockReturnValue(store);

    await expect(
      resolveRemoteCodexRoute(mekaRouteInput({ remoteHostId: 'ssh-host-1' })),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(store.readMekaSessionForCredential).not.toHaveBeenCalled();
    expect(supply.readCredentials).not.toHaveBeenCalled();
    expect(readMcprInstanceState).not.toHaveBeenCalled();
    expect(readClaudeApiKey).not.toHaveBeenCalled();
  });

  it('工作区被他人占用 / 会话非本人创建 / 工作区不可写 → 永久拒绝', async () => {
    installReadyMeka();

    installPsbStatus(mekaPsbStatus({
      occupancy: { byMe: false, personId: 'person-other', personName: 'Other' },
    }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    installPsbStatus(mekaPsbStatus({
      session: { createdBy: { personId: 'person-other', personName: 'Other', source: 'web' } },
    }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    installPsbStatus(mekaPsbStatus({ workspace: { clientOnline: false } }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
  });

  it('PSB 会话已终态 → 永久拒绝;状态未知(null)按契约放行', async () => {
    installReadyMeka();

    installPsbStatus(mekaPsbStatus({ session: { status: 'stopped' } }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    installPsbStatus(mekaPsbStatus({ session: { status: null } }));
    const handle = await resolveRemoteCodexRoute(mekaRouteInput());
    expect(handle?.mekaExactModel).toBe(true);
  });

  it('device-link invoke 来源 → 永久拒绝,不继续读 PSB 状态', async () => {
    const { store } = installReadyMeka();
    isDeviceLinkInvoke.mockReturnValue(true);

    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
    expect(store.readMekaSessionForCredential).not.toHaveBeenCalled();
  });

  it('供给 ready 但目录里没有所选型号 → 永久拒绝', async () => {
    const supply = mekaSupplyFixture({ models: [{ id: 'another-model', name: 'Other' }] });
    publishMekaProvider(supply);
    getMekaManagedSupply.mockReturnValue(supply);
    installPsbStatus(mekaPsbStatus());

    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
  });

  it('loopback / 非 HTTPS endpoint → 永久拒绝(远端一定不可达)', async () => {
    for (const baseUrl of [
      'http://responses.meka.example.test/v1',
      'https://127.0.0.1:8443/v1',
      'https://localhost/v1',
    ]) {
      resetRemoteCodexRouteCacheForTests();
      const supply = mekaSupplyFixture({ credentials: { baseUrl, apiKey: MEKA_KEY } });
      publishMekaProvider(supply);
      getMekaManagedSupply.mockReturnValue(supply);
      installPsbStatus(mekaPsbStatus());

      await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
        '[REMOTE_PROVIDER_UNSUPPORTED]',
      );
    }
  });

  it('带全部尾点的 loopback 主机 → 永久拒绝(不物化可用 material)', async () => {
    for (const baseUrl of ['https://localhost../v1', 'https://127.0.0.1../v1']) {
      resetRemoteCodexRouteCacheForTests();
      const supply = mekaSupplyFixture({ credentials: { baseUrl, apiKey: MEKA_KEY } });
      publishMekaProvider(supply);
      getMekaManagedSupply.mockReturnValue(supply);
      installPsbStatus(mekaPsbStatus());

      await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
        '[REMOTE_PROVIDER_UNSUPPORTED]',
      );
    }
  });
});

function mcprRouteInput(
  overrides: Partial<Parameters<typeof resolveRemoteCodexRoute>[0]> = {},
): Parameters<typeof resolveRemoteCodexRoute>[0] {
  return {
    remoteHostId: MCPR_REMOTE_HOST_ID,
    sessionId: LOCAL_SESSION_ID,
    providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
    model: MEKA_MODEL,
    ...overrides,
  };
}

function installReadyMekaMcpr(options: { supply?: MekaSupplyFixture } = {}) {
  const supply = options.supply ?? mekaSupplyFixture();
  publishMekaProvider(supply);
  getMekaManagedSupply.mockReturnValue(supply);
  return { supply };
}

describe('resolveRemoteCodexRoute — 内置 Cindy Meka 在 MCPR 上用 owner/会话/型号租约', () => {
  it('成功路径:handle 不含秘密;material 的 endpoint/key 与 mcpr 租约身份正确', async () => {
    const { supply } = installReadyMekaMcpr();
    const handle = (await resolveRemoteCodexRoute(mcprRouteInput()))!;

    expect(handle).toEqual({
      routeKey: expect.stringMatching(/^[a-f0-9]{64}$/),
      credentialMode: 'provider-oauth',
      mekaExactModel: true,
    });
    const serialized = JSON.stringify(handle);
    expect(serialized).not.toContain(MEKA_KEY);
    expect(serialized).not.toContain('responses.meka.example.test');
    expect(serialized).not.toContain('endpoint');
    expect(readMcprInstanceState).toHaveBeenCalledWith('instance-fixture');
    expect(getPsbSessionStatusStore()).toBeNull();

    const material = readRemoteCodexRouteMaterial(handle, MCPR_REMOTE_HOST_ID);
    expect(material).toMatchObject({
      routeKey: handle.routeKey,
      credentialMode: 'provider-oauth',
      authKind: 'api-key',
      endpoint: MEKA_ENDPOINT,
      apiKey: MEKA_KEY,
      mekaLease: {
        remoteHostId: MCPR_REMOTE_HOST_ID,
        transport: 'mcpr',
        signal: supply.lease.signal,
      },
    });
    expect(JSON.stringify(material.mekaLease)).not.toContain(MEKA_KEY);
  });

  it('routeKey 绑定会话/远端/型号/租约:换会话或换租约必须换 route', async () => {
    installReadyMekaMcpr();
    const first = (await resolveRemoteCodexRoute(mcprRouteInput()))!;
    const sameRoute = await resolveRemoteCodexRoute(mcprRouteInput());
    const otherSession = await resolveRemoteCodexRoute(mcprRouteInput({ sessionId: 'another-session' }));
    expect(sameRoute?.routeKey).toBe(first.routeKey);
    expect(otherSession?.routeKey).not.toBe(first.routeKey);
    expect(readRemoteCodexRouteMaterial(first, MCPR_REMOTE_HOST_ID).apiKey).toBe(MEKA_KEY);

    const renewed = mekaSupplyFixture();
    publishMekaProvider(renewed);
    getMekaManagedSupply.mockReturnValue(renewed);
    const afterRenewal = await resolveRemoteCodexRoute(mcprRouteInput());
    expect(afterRenewal?.routeKey).not.toBe(first.routeKey);
    expect(() => readRemoteCodexRouteMaterial(first, MCPR_REMOTE_HOST_ID)).toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('assertWrite 拒绝跨型号/非法档位;租约 abort 后拒绝继续写', async () => {
    const supply = mekaSupplyFixture({
      models: [{ id: MEKA_MODEL, name: 'Meka fixture', discoveredMetadata: { efforts: ['high'] } }],
    });
    installReadyMekaMcpr({ supply });
    const handle = (await resolveRemoteCodexRoute(mcprRouteInput({ mekaSelectedEffort: 'high' })))!;
    const material = readRemoteCodexRouteMaterial(handle, MCPR_REMOTE_HOST_ID);
    const assertWrite = material.mekaLease!.assertWrite;

    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: 'other-model' } })),
    ).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(() =>
      assertWrite(JSON.stringify({
        method: 'turn/start',
        params: { model: MEKA_MODEL, collaborationMode: { settings: { model: 'other-model' } } },
      })),
    ).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: MEKA_MODEL, effort: 'ultra' } })),
    ).toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: MEKA_MODEL, effort: 'high' } })),
    ).not.toThrow();

    supply.lease.abort();
    expect(() =>
      assertWrite(JSON.stringify({ method: 'turn/start', params: { model: MEKA_MODEL } })),
    ).toThrow('[REMOTE_PROVIDER_UPDATING]');
  });

  it('owner 作用域变化 / 正在切号 → 可重试分类,旧租约不再可用', async () => {
    installReadyMekaMcpr();
    const handle = (await resolveRemoteCodexRoute(mcprRouteInput()))!;
    const material = readRemoteCodexRouteMaterial(handle, MCPR_REMOTE_HOST_ID);

    ownerSession.scopeKey = 'cloud:owner-b:2';
    expect(() => material.mekaLease!.assertWrite()).toThrow('[REMOTE_PROVIDER_UPDATING]');
    expect(() => material.apiKey).toThrow('[REMOTE_PROVIDER_UPDATING]');

    ownerSession.scopeKey = 'cloud:owner-a:1';
    ownerSession.boundaryPending = true;
    expect(() => material.mekaLease!.assertWrite()).toThrow('[REMOTE_PROVIDER_UPDATING]');
  });

  it('实例不是本账号下 running/supported → 永久拒绝;读不到实例列表 → 可重试', async () => {
    installReadyMekaMcpr();

    readMcprInstanceState.mockResolvedValueOnce('unavailable');
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    readMcprInstanceState.mockResolvedValueOnce('unknown');
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
  });

  it('未显式选来源时推断到 Meka → 永久拒绝(不静默接管 MCPR)', async () => {
    installReadyMekaMcpr();
    inferProviderIdForModel.mockReturnValue(MEKA_MANAGED_MODEL_PROVIDER_ID);
    await expect(
      resolveRemoteCodexRoute(mcprRouteInput({ providerId: null })),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    expect(readMcprInstanceState).not.toHaveBeenCalled();
  });

  it('device-link / 缺会话 / 缺实例 id / 供给未就绪 → 拒绝分类正确', async () => {
    installReadyMekaMcpr();

    isDeviceLinkInvoke.mockReturnValue(true);
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
    isDeviceLinkInvoke.mockReturnValue(false);

    await expect(resolveRemoteCodexRoute(mcprRouteInput({ sessionId: undefined }))).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
    await expect(resolveRemoteCodexRoute(mcprRouteInput({ remoteHostId: 'mcpr:' }))).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    const noLease = mekaSupplyFixture();
    noLease.readCredentialSignal.mockReturnValue(null);
    publishMekaProvider(noLease);
    getMekaManagedSupply.mockReturnValue(noLease);
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
    expect(readMcprInstanceState).not.toHaveBeenCalled();
  });

  it('目录里没有所选型号 / loopback endpoint → 永久拒绝且不物化可用 key', async () => {
    const missingModel = mekaSupplyFixture({ models: [{ id: 'another-model', name: 'Other' }] });
    installReadyMekaMcpr({ supply: missingModel });
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );

    resetRemoteCodexRouteCacheForTests();
    const loopback = mekaSupplyFixture({ credentials: { baseUrl: 'https://127.0.0.1../v1', apiKey: MEKA_KEY } });
    installReadyMekaMcpr({ supply: loopback });
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
  });

  it('PSB 分支仍然要求本人占用:同一供给在 psb 上被他人占用时拒绝', async () => {
    installReadyMekaMcpr();
    installPsbStatus(mekaPsbStatus({ occupancy: { byMe: false, personId: 'person-other', personName: 'Other' } }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      '[REMOTE_PROVIDER_UNSUPPORTED]',
    );
  });
});

describe('remoteCodexRoute granular rejection reasons', () => {
  it('reports concrete reasons instead of a single generic message across PSB and MCPR rejections', async () => {
    installReadyMeka();

    installPsbStatus(mekaPsbStatus({ session: { id: 'psb-dead', status: 'failed' } }));
    await expect(
      resolveRemoteCodexRoute(mekaRouteInput({ remoteHostId: 'psb:psb-dead' })),
    ).rejects.toThrow(/PSB session "psb-dead" is in status "failed" and needs rebind\/rebuild/u);

    installPsbStatus(mekaPsbStatus({ session: { agentKind: 'claude-code' } }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /uses engine "claude-code", not "codex"/u,
    );

    installPsbStatus(mekaPsbStatus({
      occupancy: { occupied: false, byMe: false, personId: null, personName: null },
    }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /is not occupied; occupy the workspace/u,
    );

    installPsbStatus(mekaPsbStatus({
      occupancy: { byMe: false, personId: 'person-other', personName: 'Other' },
    }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /is not occupied by you/u,
    );

    installPsbStatus(mekaPsbStatus({
      session: { createdBy: { personId: 'person-other', personName: 'Other', source: 'web' } },
    }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /was created by "person-other", not current workspace occupant/u,
    );

    installPsbStatus(mekaPsbStatus({ workspace: { clientOnline: false } }));
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /is not writable \(client-offline\)/u,
    );

    await expect(
      resolveRemoteCodexRoute(mekaRouteInput({ remoteHostId: 'ssh-host-1' })),
    ).rejects.toThrow(/requires a PSB or MCPRouter transport \(got "ssh"\)/u);

    isDeviceLinkInvoke.mockReturnValue(true);
    await expect(resolveRemoteCodexRoute(mekaRouteInput())).rejects.toThrow(
      /cannot bind a PSB Codex route from a device-link remote invoke/u,
    );
    isDeviceLinkInvoke.mockReturnValue(false);

    installReadyMekaMcpr();
    readMcprInstanceState.mockResolvedValueOnce('unavailable');
    await expect(resolveRemoteCodexRoute(mcprRouteInput())).rejects.toThrow(
      /MCPRouter instance ".*" is unavailable or offline/u,
    );
  });
});
