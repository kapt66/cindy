import { beforeEach, describe, expect, it, vi } from 'vitest';

// remote-codex-route 只做「catalog / provider route → 远端 spawn 素材」的纯翻译,带副作用
// 的依赖全部 mock(其中 auth-adapters 触 electron,必须 mock)。真实的 transport 分类器
// (`remote-session-routing`) 保留,因为它就是“只对 psb/mcpr 生效”这条规则的守护对象。
const GATEWAY_ENDPOINT = 'https://gateway.cindy.test/v1';
const GATEWAY_KEY = 'gateway-fixture-key';
const BYOK_ENDPOINT = 'https://byok.example.test/v1';
const BYOK_KEY = 'byok-fixture-key';

const readClaudeApiKey = vi.fn<() => string | null>(() => null);
const getActiveCatalog = vi.fn<() => { providers: unknown[] }>(() => ({ providers: [] }));
const resolveProviderRouteDecision = vi.fn<(...args: unknown[]) => Promise<unknown>>();
const inferProviderIdForModel = vi.fn<(...args: unknown[]) => string | null>(() => null);
const isProviderRouteMutationInProgress = vi.fn<(...args: unknown[]) => boolean>(() => false);
const hasCustomProviderKey = vi.fn<(...args: unknown[]) => boolean>(() => true);
const getProviderRouteCredentialRevision = vi.fn<(...args: unknown[]) => number>(() => 0);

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
}));

import {
  readRemoteCodexRouteMaterial,
  resolveRemoteCodexRoute,
  resetRemoteCodexRouteCacheForTests,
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

beforeEach(() => {
  resetRemoteCodexRouteCacheForTests();
  readClaudeApiKey.mockReset().mockReturnValue(GATEWAY_KEY);
  getActiveCatalog.mockReset().mockReturnValue({ providers: [] });
  resolveProviderRouteDecision.mockReset().mockResolvedValue(null);
  inferProviderIdForModel.mockReset().mockReturnValue(null);
  isProviderRouteMutationInProgress.mockReset().mockReturnValue(false);
  hasCustomProviderKey.mockReset().mockReturnValue(true);
  getProviderRouteCredentialRevision.mockReset().mockReturnValue(0);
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
    // 网关 route 不经过 Provider 路由解析。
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
    // BYOK 不靠 gateway key:resolver 收到的就是 null。
    expect(resolveProviderRouteDecision).toHaveBeenCalledWith(
      'byok-openai-codex',
      'codex',
      null,
      tunnelInput.model,
      'session-1',
    );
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
    // CR/LF 被压成单行,远端不能借 header 值注入额外 header / TOML 结构。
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

  it('订阅 OAuth → REMOTE_NATIVE_OAUTH_UNAVAILABLE,不解析 provider route', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [
        providerWith({ wireProtocol: 'openai-responses' }, {
          id: 'openai',
          source: 'builtin',
          auth: { method: 'oauth', native: 'codex' },
        }),
      ],
    });
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'openai', model: 'gpt-fixture' }),
    ).rejects.toThrow('[REMOTE_NATIVE_OAUTH_UNAVAILABLE]');
    expect(resolveProviderRouteDecision).not.toHaveBeenCalled();
  });

  it('openai-chat 本地桥 → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [providerWith({ wireProtocol: 'openai-chat' })],
    });
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
  });

  it('requestPath / modelIdRewrite / modelInterface 改写 → REMOTE_PROVIDER_UNSUPPORTED', async () => {
    for (const routing of [
      { requestPath: '/v2/responses' },
      { modelIdRewrite: { stripPrefix: 'p/' } },
      { modelInterface: { wireModelId: 'wire-other' } },
    ]) {
      getActiveCatalog.mockReturnValue({ providers: [providerWith(routing)] });
      await expect(
        resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
      ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
    }
  });

  it('headerOverrideState(自定义头 P1 不读安全存储)→ REMOTE_PROVIDER_UNSUPPORTED', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [providerWith({ headerOverrideState: 'configured' })],
    });
    await expect(
      resolveRemoteCodexRoute({ remoteHostId: 'psb:s', providerId: 'p', model: 'm' }),
    ).rejects.toThrow('[REMOTE_PROVIDER_UNSUPPORTED]');
  });

  it('authStrategy=none → REMOTE_LOCAL_ONLY_PROVIDER', async () => {
    getActiveCatalog.mockReturnValue({
      providers: [providerWith({ authStrategy: 'none' })],
    });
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

    // TOCTOU:前置检查通过(false),resolver 返回 null,兜底检查命中(true)。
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
