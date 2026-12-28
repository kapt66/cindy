import { describe, expect, it } from 'vitest';
import type { AgentKind, CatalogModel, ProviderView, RoutingDescriptor } from '@cindy/model-providers';
import type { PluginEngineView } from '../pluginEngines';
import {
  evaluatePsbAutoReviewCandidate,
  evaluatePsbAutoReviewProviderShareAvailability,
  isPsbAutoReviewProviderAllowed,
} from '../mekaAutoReviewRoutePolicy';

const model: CatalogModel = { id: 'review-model', name: 'Review Model', contextWindow: 128_000, efforts: [], defaultEffort: null };

function provider(agent: AgentKind, overrides: Partial<ProviderView> = {}): ProviderView {
  const wireProtocol = agent === 'claude-code' ? 'anthropic-messages' : 'openai-responses';
  return {
    id: 'byok', name: 'BYOK', source: 'user', auth: { method: 'apiKey' }, agents: [agent],
    connected: true, models: { [agent]: [model] },
    routing: { [agent]: { upstream: 'https://models.example.test/v1', authStrategy: 'api-key-header', wireProtocol } },
    ...overrides,
  };
}

describe('PSB auto-review route policy', () => {
  it('allows managed Codex supply when connected and carrying models', () => {
    const meka = provider('codex', { id: 'meka', source: 'builtin', auth: { method: 'managed' } });
    expect(isPsbAutoReviewProviderAllowed({ agentKind: 'codex', provider: meka, hasGatewayKey: false })).toBe(true);
    expect(isPsbAutoReviewProviderAllowed({ agentKind: 'codex', provider: { ...meka, models: { codex: [] } } })).toBe(false);
    expect(isPsbAutoReviewProviderAllowed({ agentKind: 'codex', provider: { ...meka, connected: false } })).toBe(false);
    expect(isPsbAutoReviewProviderAllowed({ agentKind: 'codex', provider: { ...meka, suspended: true } })).toBe(false);
  });

  it.each(['claude-code', 'codex', 'pi'] as const)('allows reachable local %s BYOK and gateway routes', agentKind => {
    const view = provider(agentKind);
    expect(evaluatePsbAutoReviewCandidate({ agentKind, provider: view, model: model.id })).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ agentKind, provider: view, endpoint: 'http://[::ffff:127.0.0.1]/v1' })).toMatchObject({ reason: 'loopback' });
    expect(evaluatePsbAutoReviewCandidate({ agentKind, provider: view, hasApiKey: false })).toMatchObject({ reason: 'credential-unavailable' });
    const gateway = provider(agentKind, { id: 'xd', source: 'builtin', routing: {} });
    expect(evaluatePsbAutoReviewCandidate({ agentKind, provider: gateway, hasGatewayKey: true })).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ agentKind, provider: gateway, hasGatewayKey: false })).toMatchObject({ reason: 'credential-unavailable' });
  });

  it('allows online remote claude-code, pi, and capable codex on own devices and shares while rejecting unsupported remote codex runtimes', () => {
    for (const agentKind of ['claude-code', 'pi', 'codex'] as const) {
      const oauthView = provider(agentKind, { id: 'anthropic', auth: { method: 'oauth', native: agentKind === 'claude-code' ? 'claude' : 'codex' } });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: model.id, agentDeviceId: 'own-device', deviceOnline: true,
      })).toEqual({ ok: true });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: model.id, agentDeviceId: 'own-device', deviceOnline: false,
      })).toMatchObject({ reason: 'device-offline' });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: model.id, agentDeviceId: 'share:abc', shareAvailability: 'online',
      })).toEqual({ ok: true });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: model.id, agentDeviceId: 'share:abc', shareAvailability: 'offline',
      })).toMatchObject({ reason: 'device-offline' });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: model.id, agentDeviceId: 'share:abc', shareAvailability: 'unavailable',
      })).toMatchObject({ reason: 'provider-unavailable' });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: { ...oauthView, connected: false }, model: model.id, agentDeviceId: 'own-device', deviceOnline: true,
      })).toMatchObject({ reason: 'provider-unavailable' });
      expect(evaluatePsbAutoReviewCandidate({
        agentKind, provider: oauthView, model: 'missing-model', agentDeviceId: 'own-device', deviceOnline: true,
      })).toMatchObject({ reason: 'model-unavailable' });
    }
    expect(evaluatePsbAutoReviewCandidate({
      agentKind: 'codex', provider: provider('codex'), model: model.id, agentDeviceId: 'own-device', deviceOnline: true, remoteCodexExecServerSupported: false,
    })).toMatchObject({ reason: 'remote-builtin-engine' });
  });

  it('rejects OAuth sources and subscription-only model IDs', () => {
    const oauth = provider('codex', { id: 'openai', auth: { method: 'oauth', native: 'codex' } });
    expect(evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider: oauth })).toMatchObject({ reason: 'subscription-oauth' });
    const gateway = provider('codex', { id: 'xd', models: { codex: [{ ...model, id: 'chatgpt/gpt-5.5' }] } });
    expect(evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider: gateway })).toMatchObject({ reason: 'subscription-oauth' });
  });

  it('uses each model route when assessing the provider and the individual model', () => {
    const view = provider('codex');
    const codex: RoutingDescriptor = { ...view.routing.codex!, wireProtocol: 'openai-chat' };
    const responses = { ...model, id: 'responses', route: { baseUrl: codex.upstream, wireProtocol: 'openai-responses' as const } };
    const mixed = { ...view, routing: { codex }, models: { codex: [model, responses] } };
    expect(evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider: mixed })).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider: mixed, model: model.id })).toMatchObject({ reason: 'chat-bridged' });
    expect(evaluatePsbAutoReviewCandidate({ agentKind: 'codex', provider: mixed, model: responses.id })).toEqual({ ok: true });
  });

  it('allows local, online own, and online shared ACP, while rejecting unavailable, offline, disabled, and remote-builtin routes', () => {
    const pluginEngine: PluginEngineView = {
      key: 'antigravity:agy', providerId: 'acp-plugin:antigravity:agy', ghostId: 'antigravity', harnessId: 'agy',
      name: 'Antigravity', availability: { state: 'available' },
      models: [{ id: 'gemini-neon', displayName: 'Gemini Neon' }],
      permissionModes: [], defaultPermissionMode: 'ask', remoteUse: { supported: true, enabled: true },
    };
    const candidate = { agentKind: 'acp', model: 'gemini-neon', pluginEngine } as const;
    expect(evaluatePsbAutoReviewCandidate(candidate)).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ ...candidate, agentDeviceId: 'own-device', deviceOnline: true })).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ ...candidate, agentDeviceId: 'own-device', deviceOnline: false })).toMatchObject({ reason: 'device-offline' });
    expect(evaluatePsbAutoReviewCandidate({ ...candidate, agentDeviceId: 'share:abc', deviceOnline: true })).toEqual({ ok: true });
    expect(evaluatePsbAutoReviewCandidate({ ...candidate, agentDeviceId: 'share:abc', deviceOnline: false })).toMatchObject({ reason: 'device-offline' });
    expect(evaluatePsbAutoReviewCandidate({
      ...candidate, agentDeviceId: 'share:abc', deviceOnline: true,
      pluginEngine: { ...pluginEngine, disabledModels: [{ id: 'gemini-neon', displayName: 'Gemini Neon' }] },
    })).toMatchObject({ reason: 'model-unavailable' });
    expect(evaluatePsbAutoReviewCandidate({ ...candidate, model: 'removed' })).toMatchObject({ reason: 'model-unavailable' });
    expect(evaluatePsbAutoReviewCandidate({
      ...candidate, agentDeviceId: 'own-device', deviceOnline: true,
      pluginEngine: { ...pluginEngine, remoteUse: { supported: true, enabled: false } },
    })).toMatchObject({ reason: 'engine-unavailable' });
    expect(evaluatePsbAutoReviewCandidate({
      ...candidate, agentDeviceId: 'share:abc', deviceOnline: true,
      pluginEngine: { ...pluginEngine, suspended: true },
    })).toMatchObject({ reason: 'engine-unavailable' });
    expect(evaluatePsbAutoReviewCandidate({
      agentKind: 'codex', provider: provider('codex'), model: model.id, agentDeviceId: 'share:abc', remoteCodexExecServerSupported: false,
    })).toMatchObject({ reason: 'remote-builtin-engine' });
  });

  it('evaluates received provider share availability for PSB auto-review', () => {
    expect(evaluatePsbAutoReviewProviderShareAvailability(null)).toBe('unavailable');
    expect(evaluatePsbAutoReviewProviderShareAvailability({ status: 'paused', hostOnline: true, hostCapable: true })).toBe('unavailable');
    expect(evaluatePsbAutoReviewProviderShareAvailability({ status: 'active', hostOnline: false, hostCapable: false })).toBe('offline');
    expect(evaluatePsbAutoReviewProviderShareAvailability({ status: 'active', hostOnline: true, hostDeviceOnline: false, hostCapable: true })).toBe('offline');
    expect(evaluatePsbAutoReviewProviderShareAvailability({ status: 'active', hostOnline: true, hostCapable: false })).toBe('unavailable');
    expect(evaluatePsbAutoReviewProviderShareAvailability({ status: 'active', hostOnline: true, hostCapable: true })).toBe('online');
  });
});
