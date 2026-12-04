import { describe, expect, it } from 'vitest';

import {
  remoteCodexProviderAvailability,
  remoteCodexUnavailablePlacement,
  type RemoteCodexProviderAvailabilityInput,
  type RemoteCodexProviderUnavailableReason,
} from '../remoteCodexAvailability';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../meka-model-supply-action';

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: 'byok-openai-codex',
    source: 'organization',
    auth: { method: 'managed' },
    routing: {
      codex: {
        upstream: 'https://byok.example.test/v1',
        authStrategy: 'api-key-header',
        wireProtocol: 'openai-responses',
      },
    },
    ...overrides,
  } as unknown as NonNullable<RemoteCodexProviderAvailabilityInput['provider']>;
}

function input(
  overrides: Partial<RemoteCodexProviderAvailabilityInput> = {},
): RemoteCodexProviderAvailabilityInput {
  return {
    providerId: 'byok-openai-codex',
    provider: provider(),
    model: 'byok-openai-codex/gpt-fixture',
    endpoint: 'https://byok.example.test/v1',
    hasApiKey: true,
    ...overrides,
  };
}

/** The built-in managed supply publishes an empty upstream + `managed` auth. */
function mekaProvider(overrides: Record<string, unknown> = {}) {
  return {
    id: MEKA_MANAGED_MODEL_PROVIDER_ID,
    source: 'builtin',
    auth: { method: 'managed' },
    routing: {
      codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' },
    },
    ...overrides,
  } as unknown as NonNullable<RemoteCodexProviderAvailabilityInput['provider']>;
}

describe('remoteCodexProviderAvailability', () => {
  it('gateway and no-provider are gateway routes; they do not inspect a Provider', () => {
    expect(remoteCodexProviderAvailability(input({ providerId: null, provider: null })))
      .toEqual({ ok: true, kind: 'gateway' });
    expect(remoteCodexProviderAvailability(input({ providerId: 'xd', provider: null })))
      .toEqual({ ok: true, kind: 'gateway' });
  });

  it('organization BYOK / user API key with responses is expressible', () => {
    expect(remoteCodexProviderAvailability(input())).toEqual({ ok: true, kind: 'api-key' });
    expect(remoteCodexProviderAvailability(input({
      provider: provider({ source: 'user', auth: { method: 'apiKey' } }),
    }))).toEqual({ ok: true, kind: 'api-key' });
  });

  it.each([
    ['subscription oauth', { auth: { method: 'oauth' } }, 'subscription-oauth'],
    ['openai-chat bridge', { routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-chat' } } }, 'openai-chat'],
    ['requestPath', { routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-responses', requestPath: '/custom' } } }, 'request-path'],
    ['modelIdRewrite', { routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-responses', modelIdRewrite: { stripPrefix: 'x/' } } } }, 'model-id-rewrite'],
    ['modelInterface', { routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-responses', modelInterface: { wireModelId: 'other' } } } }, 'model-interface'],
    ['custom headers', { routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-responses', headerOverrideState: 'configured' } } }, 'custom-headers'],
  ])('%s is not expressible', (_name, overrides, reason) => {
    expect(remoteCodexProviderAvailability(input({ provider: provider(overrides) })))
      .toEqual({ ok: false, reason });
  });

  it('loopback endpoint and missing key fail closed', () => {
    expect(remoteCodexProviderAvailability(input({ endpoint: 'http://127.0.0.1:8080/v1' })))
      .toEqual({ ok: false, reason: 'loopback' });
    expect(remoteCodexProviderAvailability(input({ hasApiKey: false })))
      .toEqual({ ok: false, reason: 'no-api-key' });
  });

  it('managed Cindy Meka is directly expressible on the tunnel transports only', () => {
    const meka = mekaProvider();
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: meka,
      model: 'gpt-fixture',
      transport: 'mcpr',
    })).toEqual({ ok: true, kind: 'managed-supply' });
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: meka,
      model: 'gpt-fixture',
      transport: 'psb',
    })).toEqual({ ok: true, kind: 'managed-supply' });
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: meka,
      model: 'gpt-fixture',
      transport: 'ssh',
    })).toEqual({ ok: false, reason: 'managed-supply-transport' });
  });

  it('only the exact managed Meka shape is treated as managed supply', () => {
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: null,
      model: 'gpt-fixture',
      transport: 'mcpr',
    })).toEqual({ ok: false, reason: 'unknown-provider' });
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: mekaProvider({ source: 'user' }),
      model: 'gpt-fixture',
      transport: 'mcpr',
    })).toEqual({ ok: false, reason: 'unknown-provider' });
    expect(remoteCodexProviderAvailability({
      providerId: MEKA_MANAGED_MODEL_PROVIDER_ID,
      provider: mekaProvider({
        routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-chat' } },
      }),
      model: 'gpt-fixture',
      transport: 'mcpr',
    })).toEqual({ ok: false, reason: 'unknown-provider' });
  });

  it('subscription OAuth becomes expressible only through a host-egress-capable runtime', () => {
    const oauth = provider({
      id: 'openai',
      source: 'builtin',
      auth: { method: 'oauth', native: 'codex' },
      routing: {
        codex: { upstream: 'https://chatgpt.com/backend-api/codex', authStrategy: 'oauth-passthrough' },
      },
    });
    expect(remoteCodexProviderAvailability(input({
      providerId: 'openai',
      provider: oauth,
      model: 'gpt-6.2-sol',
      endpoint: 'https://chatgpt.com/backend-api/codex',
      transport: 'mcpr',
    }))).toEqual({ ok: false, reason: 'subscription-oauth' });
    expect(remoteCodexProviderAvailability(input({
      providerId: 'openai',
      provider: oauth,
      model: 'gpt-6.2-sol',
      endpoint: 'https://chatgpt.com/backend-api/codex',
      transport: 'mcpr',
      oauthEgress: 'unknown',
    }))).toEqual({ ok: false, reason: 'subscription-oauth' });
    expect(remoteCodexProviderAvailability(input({
      providerId: 'openai',
      provider: oauth,
      model: 'gpt-6.2-sol',
      endpoint: 'https://chatgpt.com/backend-api/codex',
      transport: 'mcpr',
      oauthEgress: 'supported',
    }))).toEqual({ ok: true, kind: 'host-egress' });
    // A runtime capability cannot turn a non-passthrough OAuth route into one.
    expect(remoteCodexProviderAvailability(input({
      providerId: 'openai',
      provider: provider({
        id: 'openai',
        source: 'builtin',
        auth: { method: 'oauth' },
        routing: { codex: { upstream: 'https://x.test/v1', authStrategy: 'oauth-token' } },
      }),
      model: 'gpt-6.2-sol',
      transport: 'mcpr',
      oauthEgress: 'supported',
    }))).toEqual({ ok: false, reason: 'subscription-oauth' });
  });

  it.each<[RemoteCodexProviderUnavailableReason, 'control-plane-proxy' | 'disabled']>([
    ['subscription-oauth', 'control-plane-proxy'],
    ['oauth-token', 'control-plane-proxy'],
    ['openai-chat', 'control-plane-proxy'],
    ['wire-protocol', 'control-plane-proxy'],
    ['request-path', 'control-plane-proxy'],
    ['model-id-rewrite', 'control-plane-proxy'],
    ['model-interface', 'control-plane-proxy'],
    ['custom-headers', 'control-plane-proxy'],
    ['loopback', 'control-plane-proxy'],
    ['no-auth', 'disabled'],
    ['no-api-key', 'disabled'],
    ['unsupported-auth', 'disabled'],
    ['not-custom-routed', 'disabled'],
    ['managed-supply-transport', 'disabled'],
    ['unknown-provider', 'disabled'],
  ])('placement of %s is %s', (reason, placement) => {
    expect(remoteCodexUnavailablePlacement(reason)).toBe(placement);
  });
});
