import { describe, expect, it } from 'vitest';

import {
  remoteCodexProviderAvailability,
  type RemoteCodexProviderAvailabilityInput,
} from '../remoteCodexAvailability';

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
});
