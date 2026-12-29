import { sharedTaskGuestPeer } from '@cindy/device-link';
import type { ProviderView } from '@cindy/model-providers';
import { describe, expect, it, vi } from 'vitest';
import { MEKA_MODEL_SUPPLY_SOURCE_ID } from '../../maker-host/meka-model-supply';
import {
  createTunnelRemoteRouteAssertion,
  type TunnelRemoteRouteAdmissionPorts,
} from '../tunnelRemoteRouteAdmission';

function makeProvider(overrides: Partial<ProviderView> & Pick<ProviderView, 'id'>): ProviderView {
  return {
    name: overrides.id,
    source: 'builtin',
    connected: true,
    agents: ['claude-code', 'codex', 'pi'],
    auth: { method: 'apiKey' },
    routing: {},
    models: {
      'claude-code': [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet' }],
      codex: [
        { id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
        { id: 'chatgpt/gpt-5.4', name: 'ChatGPT 5.4', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
      ],
      pi: [{ id: 'custom-pi', name: 'Custom Pi' }],
    },
    ...overrides,
  } as ProviderView;
}

function makePorts(
  overrides: Partial<TunnelRemoteRouteAdmissionPorts> = {},
  providers: ProviderView[] = [],
) {
  const activeController = new AbortController();
  const ports: TunnelRemoteRouteAdmissionPorts = {
    evaluateCodexExecServerSupport: vi.fn(async () => ({ supported: true as const })),
    listProviders: vi.fn(async () => providers),
    getCatalog: vi.fn(() => ({ version: '1', providers })),
    readClaudeApiKey: vi.fn(() => 'gw-key'),
    isProviderRouteMutationInProgress: vi.fn(() => false),
    providerRoutingForModel: vi.fn((provider) => provider.routing.codex ?? null),
    hasCustomProviderKey: vi.fn(() => true),
    readRemoteCodexOauthEgressSupport: vi.fn(async () => 'unsupported' as const),
    isDeviceLinkInvoke: vi.fn(() => false),
    isSharedTaskInvoke: vi.fn(() => false),
    readManagedSupplySignal: vi.fn(() => activeController.signal),
    resolveRemoteClaudeRoute: vi.fn(async () => ({ baseUrl: 'https://api.example.com' })),
    resolvePiNativeProviders: vi.fn(async () => ({
      providers: [
        {
          id: 'pi-byok',
          sourceProviderId: 'pi-byok',
          baseUrl: 'https://api.example.com/v1',
          models: [{ id: 'custom-pi' }],
        },
      ],
    })),
    ...overrides,
  };
  return { assertRoute: createTunnelRemoteRouteAssertion(ports), ports };
}

describe('createTunnelRemoteRouteAssertion', () => {
  it('returns immediately for local and SSH transports', async () => {
    const { assertRoute, ports } = makePorts();
    await assertRoute({
      sessionId: 's1',
      remoteHostId: 'ssh:devbox',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'openai',
      agentDeviceId: null,
    });
    expect(ports.listProviders).not.toHaveBeenCalled();
    expect(ports.evaluateCodexExecServerSupport).not.toHaveBeenCalled();
  });

  it('validates Claude providerId: null and blank via gateway API key even when Anthropic OAuth is connected', async () => {
    const anthropicOauth = makeProvider({
      id: 'anthropic',
      agents: ['claude-code'],
      auth: { method: 'oauth' },
      models: { 'claude-code': [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' }] },
    });
    const allowed = makePorts({ readClaudeApiKey: () => 'gw-key' }, [anthropicOauth]);
    await expect(allowed.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'claude-code',
      model: 'claude-sonnet-4-6',
      providerId: null,
      agentDeviceId: null,
    })).resolves.toBeUndefined();
    expect(allowed.ports.listProviders).not.toHaveBeenCalled();

    const missingKey = makePorts({ readClaudeApiKey: () => null }, [anthropicOauth]);
    await expect(missingKey.assertRoute({
      sessionId: 's1',
      remoteHostId: 'mcpr:inst-1',
      agentKind: 'claude-code',
      model: 'claude-sonnet-4-6',
      providerId: '   ',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'MODEL_SELECTION_UNAVAILABLE' });

    await expect(allowed.assertRoute({
      sessionId: 's1',
      remoteHostId: 'mcpr:inst-1',
      agentKind: 'claude-code',
      model: 'chatgpt/gpt-5.4',
      providerId: null,
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  });

  it('rejects implicitly inferred meka managed supply for Codex with providerId: null', async () => {
    const meka = makeProvider({
      id: MEKA_MODEL_SUPPLY_SOURCE_ID,
      source: 'builtin',
      agents: ['codex'],
      auth: { method: 'managed' },
      routing: {
        codex: {
          authStrategy: 'api-key-header',
          wireProtocol: 'openai-responses',
          upstream: 'https://api.example.com/v1',
        },
      },
      models: { codex: [{ id: 'gpt-5.4', name: 'GPT-5.4', mode: 'chat', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' }] },
    });
    const { assertRoute } = makePorts({}, [meka]);
    await expect(assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: null,
      agentDeviceId: null,
    })).rejects.toMatchObject({
      code: 'UNSUPPORTED_CAPABILITY',
      message: expect.stringContaining(MEKA_MODEL_SUPPLY_SOURCE_ID),
    });
  });

  it('requires gateway API key for explicit xd provider', async () => {
    const xd = makeProvider({ id: 'xd', agents: ['codex', 'claude-code', 'pi'] });
    const ok = makePorts({ readClaudeApiKey: () => 'gw-key' }, [xd]);
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'xd',
      agentDeviceId: null,
    })).resolves.toBeUndefined();

    const missing = makePorts({ readClaudeApiKey: () => '' }, [xd]);
    await expect(missing.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'xd',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'MODEL_SELECTION_UNAVAILABLE' });
  });

  it('gates explicit meka managed supply on active lease and rejects Device-Link or shared-task callers', async () => {
    const meka = makeProvider({
      id: MEKA_MODEL_SUPPLY_SOURCE_ID,
      source: 'builtin',
      agents: ['codex'],
      auth: { method: 'managed' },
      routing: {
        codex: {
          authStrategy: 'api-key-header',
          wireProtocol: 'openai-responses',
          upstream: 'https://api.example.com/v1',
        },
      },
      models: { codex: [{ id: 'gpt-5.4', name: 'GPT-5.4', mode: 'chat', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' }] },
    });
    const ok = makePorts({}, [meka]);
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: MEKA_MODEL_SUPPLY_SOURCE_ID,
      agentDeviceId: null,
    })).resolves.toBeUndefined();

    const aborted = new AbortController();
    aborted.abort();
    const cases: Array<Partial<TunnelRemoteRouteAdmissionPorts>> = [
      { readManagedSupplySignal: () => null },
      { readManagedSupplySignal: () => aborted.signal },
      { isDeviceLinkInvoke: () => true },
      { isSharedTaskInvoke: () => true },
    ];
    for (const override of cases) {
      const denied = makePorts(override, [meka]);
      await expect(denied.assertRoute({
        sessionId: 's1',
        remoteHostId: 'mcpr:inst-1',
        agentKind: 'codex',
        model: 'gpt-5.4',
        providerId: MEKA_MODEL_SUPPLY_SOURCE_ID,
        agentDeviceId: null,
      })).rejects.toMatchObject({ code: 'MODEL_SELECTION_UNAVAILABLE' });
    }
  });

  it('validates Codex OAuth egress, subscription-direct chatgpt/*, API-key upstream, and loopback rejection', async () => {
    const openaiOauth = makeProvider({
      id: 'openai',
      agents: ['codex'],
      auth: { method: 'oauth', native: 'codex' },
      routing: {
        codex: {
          authStrategy: 'oauth-passthrough',
          upstream: 'https://chatgpt.com/backend-api/codex',
        },
      },
      models: {
        codex: [
          { id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
          { id: 'chatgpt/gpt-5.4', name: 'ChatGPT 5.4', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
        ],
      },
    });
    const codexByok = makeProvider({
      id: 'codex-ext',
      source: 'user',
      agents: ['codex'],
      auth: { method: 'apiKey' },
      routing: {
        codex: {
          authStrategy: 'api-key-header',
          wireProtocol: 'openai-responses',
          upstream: 'https://api.example.com/v1',
        },
      },
    });
    const codexLoopback = makeProvider({
      id: 'codex-local',
      source: 'user',
      agents: ['codex'],
      auth: { method: 'apiKey' },
      routing: {
        codex: {
          authStrategy: 'api-key-header',
          wireProtocol: 'openai-responses',
          upstream: 'http://127.0.0.1:8080/v1',
        },
      },
    });
    const allProviders = [openaiOauth, codexByok, codexLoopback];

    const noEgress = makePorts({ readRemoteCodexOauthEgressSupport: async () => 'unsupported' }, allProviders);
    await expect(noEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'chatgpt/gpt-5.4',
      providerId: 'openai',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    await expect(noEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'mcpr:inst-1',
      agentKind: 'codex',
      model: 'chatgpt/gpt-5.4',
      providerId: 'openai',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });

    const withEgress = makePorts({ readRemoteCodexOauthEgressSupport: async () => 'supported' }, allProviders);
    await expect(withEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'mcpr:inst-1',
      agentKind: 'codex',
      model: 'chatgpt/gpt-5.4',
      providerId: 'openai',
      agentDeviceId: null,
    })).resolves.toBeUndefined();
    await expect(withEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'chatgpt/gpt-5.4',
      providerId: 'openai',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });

    await expect(noEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'codex-ext',
      agentDeviceId: null,
    })).resolves.toBeUndefined();
    await expect(noEgress.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'codex-local',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  });

  it('validates Claude BYOK and Pi BYOK / hostProxyForward / loopback routes', async () => {
    const claudeByok = makeProvider({ id: 'claude-byok', source: 'user', agents: ['claude-code'], auth: { method: 'apiKey' } });
    const claudeOauth = makeProvider({ id: 'anthropic', source: 'builtin', agents: ['claude-code'], auth: { method: 'oauth' } });
    const piByok = makeProvider({ id: 'pi-byok', source: 'user', agents: ['pi'], auth: { method: 'apiKey' } });
    const providers = [claudeByok, claudeOauth, piByok];

    const ok = makePorts({}, providers);
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'claude-code',
      model: 'claude-sonnet-4-6',
      providerId: 'claude-byok',
      agentDeviceId: null,
    })).resolves.toBeUndefined();
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'claude-code',
      model: 'claude-sonnet-4-6',
      providerId: 'anthropic',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'pi',
      model: 'custom-pi',
      providerId: 'pi-byok',
      agentDeviceId: null,
    })).resolves.toBeUndefined();

    const forwardPi = makePorts({
      resolvePiNativeProviders: async () => ({
        providers: [{ id: 'pi-byok', sourceProviderId: 'pi-byok', hostProxyForward: { localUrl: 'http://127.0.0.1:9999', remotePort: 9999 }, baseUrl: 'https://api.example.com/v1', models: [{ id: 'custom-pi' }] }],
      }),
    }, providers);
    await expect(forwardPi.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'pi',
      model: 'custom-pi',
      providerId: 'pi-byok',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });

    const loopbackPi = makePorts({
      resolvePiNativeProviders: async () => ({
        providers: [{ id: 'pi-byok', sourceProviderId: 'pi-byok', baseUrl: 'http://127.0.0.1:9000/v1', models: [{ id: 'custom-pi' }] }],
      }),
    }, providers);
    await expect(loopbackPi.assertRoute({
      sessionId: 's1',
      remoteHostId: 'mcpr:inst-1',
      agentKind: 'pi',
      model: 'custom-pi',
      providerId: 'pi-byok',
      agentDeviceId: null,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
  });

  it('validates agentDeviceId targets including codexExecServer fail-closed, wire peer rejection, and share: allowance', async () => {
    const shareDevice = 'share:hub-1';
    const ok = makePorts();
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'openai',
      agentDeviceId: shareDevice,
    })).resolves.toBeUndefined();
    expect(ok.ports.evaluateCodexExecServerSupport).toHaveBeenCalledWith('psb:sess-1');

    const unsupportedExec = makePorts({
      evaluateCodexExecServerSupport: async () => ({ supported: false, reason: 'Windows PSB node unsupported' }),
    });
    await expect(unsupportedExec.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'codex',
      model: 'gpt-5.4',
      providerId: 'openai',
      agentDeviceId: shareDevice,
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });

    const wirePeer = sharedTaskGuestPeer('task-1', 'member-1', 'peer-1');
    await expect(ok.assertRoute({
      sessionId: 's1',
      remoteHostId: 'psb:sess-1',
      agentKind: 'pi',
      model: 'custom-pi',
      providerId: 'pi-byok',
      agentDeviceId: wirePeer,
    })).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });
});
