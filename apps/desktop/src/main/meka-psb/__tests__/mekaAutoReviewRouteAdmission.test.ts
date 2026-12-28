import { expect, it, vi } from 'vitest';
import { providerShareHostPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { modelDisableKey, remoteProviderDisableKey, type AgentKind, type CatalogModel, type ModelDisableOverrides, type ProviderView } from '@cindy/model-providers';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutoReviewModelSelection } from '../../../shared/meka-automation-readiness.js';
import type { PsbAutoReviewDeviceAvailability } from '../../../shared/mekaAutoReviewRoutePolicy.js';
import type { ModelGroupRoute } from '../../../shared/modelGroups.js';
import type { PluginEngineView } from '../../../shared/pluginEngines.js';
import { createMekaAutoReviewRouteAdmission } from '../mekaAutoReviewRouteAdmissionCore.js';

const signal = new AbortController().signal;
const model: CatalogModel = { id: 'model-1', name: 'Model 1', contextWindow: 128_000, efforts: ['low', 'high'], defaultEffort: null };
const pluginEngine: PluginEngineView = {
  key: 'antigravity:agy', providerId: 'acp-plugin:antigravity:agy', ghostId: 'antigravity', harnessId: 'agy',
  name: 'Antigravity', availability: { state: 'available' }, models: [{ id: 'gemini-test', displayName: 'Gemini' }],
  permissionModes: [], defaultPermissionMode: 'ask', remoteUse: { supported: true, enabled: true },
};
const meka = { agentKind: 'codex', model: model.id, providerId: 'meka', effort: 'high', fastMode: true } as const;
const remoteAcp = { agentKind: 'acp', model: 'gemini-test', providerId: pluginEngine.providerId, agentDeviceId: 'target-peer' } as const;

function provider(agent: AgentKind, overrides: Partial<ProviderView> = {}): ProviderView {
  return {
    id: 'byok', name: 'Provider', source: 'user', auth: { method: 'apiKey' }, agents: [agent], connected: true,
    models: { [agent]: [model] },
    routing: { [agent]: { upstream: 'https://models.example.test/v1', authStrategy: 'api-key-header',
      wireProtocol: agent === 'claude-code' ? 'anthropic-messages' : 'openai-responses' } },
    ...overrides,
  };
}

function setup() {
  const providers: ProviderView[] = [provider('codex', { id: 'meka', source: 'builtin', auth: { method: 'managed' } })];
  const auxiliary: MekaAutoReviewModelSelection[] = [];
  const groups = new Map<string, ModelGroupRoute>();
  const remoteEngines = vi.fn(async () => [pluginEngine]);
  const remoteProviders = vi.fn(async () => [
    provider('claude-code', { id: 'anthropic', auth: { method: 'oauth', native: 'claude' } }),
    provider('pi', {
      id: 'openai',
      auth: { method: 'oauth', native: 'codex' },
      agents: ['pi', 'codex'],
      models: { pi: [model], codex: [model] },
    }),
  ]);
  const localEngines = vi.fn(() => [pluginEngine]);
  let online: boolean | PsbAutoReviewDeviceAvailability = true;
  let remoteCodexSupported = true;
  let gatewayKey = true;
  let apiKey = true;
  let scope = 'owner';
  let overrides: ModelDisableOverrides = {};
  const admission = createMekaAutoReviewRouteAdmission({
    scope: () => scope,
    providers: () => providers,
    auxiliaryRoutes: () => auxiliary,
    modelGroup: id => groups.get(id) ?? null,
    overrides: () => overrides,
    isDeviceOnline: () => online,
    localEngines, remoteEngines, remoteProviders,
    remoteCodexExecServerSupported: () => remoteCodexSupported,
    hasGatewayKey: () => gatewayKey,
    hasApiKey: () => apiKey,
  });
  const settings = (modelSelection?: MekaAutoReviewModelSelection) => ({ ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, enabled: true, modelSelection });
  return {
    ...admission, settings, providers, auxiliary, groups, localEngines, remoteEngines, remoteProviders,
    setOnline(value: boolean | PsbAutoReviewDeviceAvailability) { online = value; },
    setRemoteCodexSupported(value: boolean) { remoteCodexSupported = value; },
    setGatewayKey(value: boolean) { gatewayKey = value; },
    setApiKey(value: boolean) { apiKey = value; },
    setOverrides(value: ModelDisableOverrides) { overrides = value; },
    switchOwner() { scope = 'other-owner'; },
  };
}

it('uses connected managed Codex supply for admission, readiness and atomic execution', async () => {
  const f = setup();
  expect(await f.validateAutoReviewModelSelection(meka)).toMatchObject({ ok: true });
  await expect(f.resolveAutoReviewExecution(f.settings(meka), signal)).resolves.toEqual({
    engine: 'codex', model: model.id, providerId: 'meka', reasoningEffort: 'high', fastMode: true, agentDeviceId: null,
  });
  await expect(f.evaluateAutoReviewReadiness(f.settings(meka))).resolves.toEqual({ preferredEngine: 'codex', availableEngines: ['codex'] });
  f.providers[0] = { ...f.providers[0], models: { codex: [] } };
  expect(await f.validateAutoReviewModelSelection(meka)).toMatchObject({ ok: false, reason: 'model-unavailable' });
  f.providers[0] = { ...f.providers[0], suspended: true };
  expect(await f.validateAutoReviewModelSelection(meka)).toMatchObject({ ok: false, reason: 'provider-unavailable' });
});

it('evaluates reachable BYOK providers without depending on the local engine, including gateway credentials', async () => {
  const f = setup();
  f.providers.push(provider('claude-code'), provider('pi', { id: 'xd', source: 'builtin', routing: {} }));
  await expect(f.resolveAutoReviewExecution(f.settings({ agentKind: 'cc', providerId: 'byok', model: model.id }), signal))
    .resolves.toMatchObject({ engine: 'claude-code', providerId: 'byok', model: model.id });
  f.setApiKey(false);
  expect(await f.validateAutoReviewModelSelection({ agentKind: 'cc', providerId: 'byok', model: model.id }))
    .toMatchObject({ reason: 'credential-unavailable' });
  const gateway = { agentKind: 'pi', providerId: 'xd', model: model.id } as const;
  await expect(f.resolveAutoReviewExecution(f.settings(gateway), signal)).resolves.toMatchObject({ engine: 'pi' });
  f.setGatewayKey(false);
  expect(await f.validateAutoReviewModelSelection(gateway)).toMatchObject({ reason: 'credential-unavailable' });
});

it.each([
  { route: provider('codex', { auth: { method: 'oauth', native: 'codex' } }), reason: 'subscription-oauth' },
  { route: provider('codex', { routing: { codex: { upstream: 'http://127.0.0.1/v1', authStrategy: 'api-key-header' } } }), reason: 'loopback' },
  { route: provider('codex', { routing: { codex: { upstream: 'https://models.example.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-chat' } } }), reason: 'chat-bridged' },
] as const)('rejects $reason for both availability and execution', async ({ route, reason }) => {
  const f = setup();
  f.providers.push(route);
  const selection = { agentKind: 'codex', providerId: route.id, model: model.id } as const;
  expect(await f.validateAutoReviewModelSelection(selection)).toMatchObject({ ok: false, reason });
  expect(await f.evaluateAutoReviewReadiness(f.settings(selection))).toMatchObject({ availableEngines: [] });
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal)).rejects.toThrow();
});

it('rejects unsupported remote codex and skips inadmissible auxiliary routes in order', async () => {
  const f = setup();
  f.setRemoteCodexSupported(false);
  f.providers.push(provider('codex', { id: 'oauth', auth: { method: 'oauth', native: 'codex' } }), provider('pi', { id: 'xd', source: 'builtin', routing: {} }));
  const remote = { ...meka, agentDeviceId: 'peer' };
  expect(await f.validateAutoReviewModelSelection(remote)).toMatchObject({ reason: 'remote-builtin-engine' });
  f.auxiliary.push({ ...meka, providerId: 'oauth' }, remote, { ...meka, effort: 'low' }, { agentKind: 'pi', providerId: 'xd', model: model.id });
  await expect(f.resolveAutoReviewExecution(f.settings(), signal)).resolves.toMatchObject({ engine: 'codex', providerId: 'meka' });
  await expect(f.evaluateAutoReviewReadiness(f.settings())).resolves.toEqual({ preferredEngine: 'codex', availableEngines: ['codex', 'pi'] });

  f.setRemoteCodexSupported(true);
  await expect(f.resolveAutoReviewExecution(f.settings({
    agentKind: 'codex', providerId: 'openai', model: model.id, effort: 'high', agentDeviceId: 'share:fixture',
  }), signal)).resolves.toMatchObject({
    engine: 'codex', providerId: 'openai', model: model.id, reasoningEffort: 'high', agentDeviceId: 'share:fixture',
  });
});

it('requires a real model group and dynamically chooses a runnable member without using the saved snapshot', async () => {
  const f = setup();
  const selection = { ...meka, providerId: 'old-provider', modelGroup: 'group-1' };
  expect(await f.validateAutoReviewModelSelection(selection)).toMatchObject({ reason: 'model-group-missing' });
  f.groups.set('group-1', { id: 'group-1', name: 'Review', strategy: 'order', candidates: [
    { agentKind: 'codex', providerId: 'meka', model: model.id },
    { agentKind: 'acp', providerId: remoteAcp.providerId, model: remoteAcp.model, agentDeviceId: remoteAcp.agentDeviceId },
  ] });
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal)).resolves.toMatchObject({ providerId: 'meka' });
  const avoid = new Set([JSON.stringify(['codex', 'meka', model.id, null])]);
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal, avoid)).resolves.toMatchObject({
    providerId: remoteAcp.providerId, agentDeviceId: 'target-peer',
  });
  f.providers[0] = { ...f.providers[0], connected: false };
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal)).resolves.toMatchObject({
    engine: 'acp', providerId: remoteAcp.providerId, agentDeviceId: 'target-peer',
  });
  f.setOnline(false);
  expect(await f.validateAutoReviewModelSelection(selection)).toMatchObject({ ok: false });
});

it('checks the chosen ACP device and exact model even with an available local ACP engine', async () => {
  const f = setup();
  const sharedAcp = { ...remoteAcp, agentDeviceId: 'share:fixture' };
  f.setOnline(false);
  expect(await f.validateAutoReviewModelSelection(remoteAcp)).toMatchObject({ reason: 'device-offline' });
  expect(await f.validateAutoReviewModelSelection(sharedAcp)).toMatchObject({ reason: 'device-offline' });
  f.setOnline('unavailable');
  expect(await f.validateAutoReviewModelSelection(sharedAcp)).toMatchObject({ reason: 'engine-unavailable' });
  expect(f.localEngines).not.toHaveBeenCalled();
  expect(f.remoteEngines).not.toHaveBeenCalled();
  f.setOnline('online');
  await expect(f.resolveAutoReviewExecution(f.settings(remoteAcp), signal)).resolves.toMatchObject({ engine: 'acp', agentDeviceId: 'target-peer' });
  expect(f.remoteEngines).toHaveBeenCalledWith('target-peer', expect.any(Function));
  await expect(f.resolveAutoReviewExecution(f.settings(sharedAcp), signal)).resolves.toMatchObject({ engine: 'acp', agentDeviceId: 'share:fixture' });
  expect(f.remoteEngines).toHaveBeenCalledWith('share:fixture', expect.any(Function));
  expect(await f.validateAutoReviewModelSelection({ ...remoteAcp, model: 'missing' })).toMatchObject({ reason: 'model-unavailable' });
  f.setOverrides({ disabledModels: { [modelDisableKey(remoteProviderDisableKey('target-peer', remoteAcp.providerId), remoteAcp.model)]: true } });
  expect(await f.evaluateAutoReviewReadiness(f.settings(remoteAcp))).toMatchObject({ availableEngines: [] });
  f.setOverrides({ disabledModels: { [modelDisableKey(remoteProviderDisableKey('share:fixture', sharedAcp.providerId), sharedAcp.model)]: true } });
  expect(await f.validateAutoReviewModelSelection(sharedAcp)).toMatchObject({ ok: true });
  f.remoteEngines.mockResolvedValueOnce([{ ...pluginEngine, disabledModels: [{ id: sharedAcp.model, displayName: 'Gemini' }] }]);
  expect(await f.validateAutoReviewModelSelection(sharedAcp)).toMatchObject({ reason: 'model-unavailable' });
  expect(await f.validateAutoReviewModelSelection({ ...remoteAcp, agentDeviceId: providerShareHostPeer('fixture', 'host') }))
    .toMatchObject({ reason: 'provider-unsupported' });
  expect(await f.validateAutoReviewModelSelection({ ...remoteAcp, agentDeviceId: sharedTaskHostPeer('room-1', 'host') }))
    .toMatchObject({ reason: 'provider-unsupported' });
  expect(await f.validateAutoReviewModelSelection({ ...remoteAcp, agentDeviceId: null })).toMatchObject({ ok: true });
});

it('falls back to an online shared ACP candidate inside a model group and denies unsupported remote codex on share devices', async () => {
  const f = setup();
  f.setRemoteCodexSupported(false);
  const sharedAcp = { agentKind: 'acp' as const, providerId: remoteAcp.providerId, model: remoteAcp.model, agentDeviceId: 'share:fixture' };
  expect(await f.validateAutoReviewModelSelection({ ...meka, agentDeviceId: 'share:fixture' }))
    .toMatchObject({ reason: 'remote-builtin-engine' });
  f.providers[0] = { ...f.providers[0], connected: false };
  f.groups.set('group-share', { id: 'group-share', name: 'Shared Review', strategy: 'order', candidates: [
    { agentKind: 'codex', providerId: 'meka', model: model.id },
    sharedAcp,
  ] });
  const selection = { modelGroup: 'group-share' };
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal)).resolves.toMatchObject({
    engine: 'acp', providerId: sharedAcp.providerId, model: sharedAcp.model, agentDeviceId: 'share:fixture',
  });
  await expect(f.evaluateAutoReviewReadiness(f.settings(selection))).resolves.toEqual({
    preferredEngine: 'acp', availableEngines: ['acp'],
  });
  f.setOnline('unavailable');
  await expect(f.validateAutoReviewModelSelection(selection)).resolves.toMatchObject({ ok: false });
});

it.each([null, 'target-peer', 'share:fixture'])('rejects a host-bound ACP route on PSB for device %s', async agentDeviceId => {
  const f = setup();
  f.localEngines.mockReturnValue([{ ...pluginEngine, hostModelRouting: { protocols: ['openai-responses'] } }]);
  f.remoteEngines.mockResolvedValue([{ ...pluginEngine, hostModelRouting: { protocols: ['openai-responses'] } }]);
  const selection = { ...remoteAcp, providerId: remoteAcp.providerId + '@byok', model: model.id, agentDeviceId };
  await expect(f.validateAutoReviewModelSelection(selection)).resolves.toMatchObject({ ok: false, reason: 'provider-unsupported' });
  await expect(f.evaluateAutoReviewReadiness(f.settings(selection))).resolves.toMatchObject({ availableEngines: [] });
  await expect(f.resolveAutoReviewExecution(f.settings(selection), signal)).rejects.toThrow('REMOTE_PROVIDER_UNSUPPORTED');
});

it('rejects ACP metadata that arrived after the account changed', async () => {
  const f = setup();
  const pending = Promise.withResolvers<PluginEngineView[]>();
  f.remoteEngines.mockReturnValueOnce(pending.promise);
  const resolving = f.resolveAutoReviewExecution(f.settings(remoteAcp), signal);
  await vi.waitFor(() => expect(f.remoteEngines).toHaveBeenCalledOnce());
  f.switchOwner();
  pending.resolve([pluginEngine]);
  await expect(resolving).rejects.toThrow('Auto-review account changed');
});

it('admits online remote claude-code and pi on own devices and shares while validating remote providers and efforts', async () => {
  const f = setup();
  const ownCc = { agentKind: 'cc' as const, providerId: 'anthropic', model: model.id, effort: 'high', agentDeviceId: 'target-peer' };
  const sharedPi = { agentKind: 'pi' as const, providerId: 'openai', model: model.id, effort: 'low', agentDeviceId: 'share:fixture' };

  f.setOnline('offline');
  expect(await f.validateAutoReviewModelSelection(ownCc)).toMatchObject({ ok: false, reason: 'device-offline' });
  expect(await f.validateAutoReviewModelSelection(sharedPi)).toMatchObject({ ok: false, reason: 'device-offline' });
  expect(f.remoteProviders).not.toHaveBeenCalled();

  f.setOnline('unavailable');
  expect(await f.validateAutoReviewModelSelection(sharedPi)).toMatchObject({ ok: false, reason: 'provider-unavailable' });
  expect(f.remoteProviders).not.toHaveBeenCalled();

  f.setOnline('online');
  await expect(f.resolveAutoReviewExecution(f.settings(ownCc), signal)).resolves.toMatchObject({
    engine: 'claude-code', providerId: 'anthropic', model: model.id, reasoningEffort: 'high', agentDeviceId: 'target-peer',
  });
  await expect(f.resolveAutoReviewExecution(f.settings(sharedPi), signal)).resolves.toMatchObject({
    engine: 'pi', providerId: 'openai', model: model.id, reasoningEffort: 'low', agentDeviceId: 'share:fixture',
  });
  expect(f.remoteProviders).toHaveBeenCalledWith('target-peer', expect.any(Function));
  expect(f.remoteProviders).toHaveBeenCalledWith('share:fixture', expect.any(Function));

  expect(await f.validateAutoReviewModelSelection({ ...ownCc, model: 'missing-model' }))
    .toMatchObject({ ok: false, reason: 'model-unavailable' });
  expect(await f.validateAutoReviewModelSelection({ ...ownCc, agentDeviceId: providerShareHostPeer('fixture', 'host') }))
    .toMatchObject({ ok: false, reason: 'provider-unsupported' });
  expect(await f.validateAutoReviewModelSelection({ ...ownCc, agentDeviceId: sharedTaskHostPeer('room-1', 'host') }))
    .toMatchObject({ ok: false, reason: 'provider-unsupported' });

  f.setOverrides({ disabledModels: { [modelDisableKey(remoteProviderDisableKey('target-peer', 'anthropic'), model.id)]: true } });
  expect(await f.validateAutoReviewModelSelection(ownCc)).toMatchObject({ ok: false, reason: 'model-unavailable' });
});

it('rejects remote builtin provider metadata that arrived after the account changed', async () => {
  const f = setup();
  const pending = Promise.withResolvers<ProviderView[]>();
  f.remoteProviders.mockReturnValueOnce(pending.promise);
  const selection = { agentKind: 'cc' as const, providerId: 'anthropic', model: model.id, agentDeviceId: 'target-peer' };
  const resolving = f.resolveAutoReviewExecution(f.settings(selection), signal);
  await vi.waitFor(() => expect(f.remoteProviders).toHaveBeenCalledOnce());
  f.switchOwner();
  pending.resolve([provider('claude-code', { id: 'anthropic' })]);
  await expect(resolving).rejects.toThrow('Auto-review account changed');
});
