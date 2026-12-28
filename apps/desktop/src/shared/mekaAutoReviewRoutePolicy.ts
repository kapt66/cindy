import {
  getModel, isMekaRemoteLocalProviderUrl, isSubscriptionDirectModel, resolvePiModelRoute,
  type AgentKind, type CatalogModel, type ProviderView,
} from '@cindy/model-providers';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from './meka-model-supply-action.js';
import { isPluginEngineOfferedRemotely, type PluginEngineView } from './pluginEngines.js';
import { remoteCodexProviderAvailability } from './remoteCodexAvailability.js';

export type PsbAutoReviewDeviceAvailability = 'online' | 'offline' | 'unavailable';

export function evaluatePsbAutoReviewProviderShareAvailability(share: {
  status: string;
  hostOnline?: boolean;
  hostDeviceOnline?: boolean;
  hostCapable?: boolean;
} | null | undefined): PsbAutoReviewDeviceAvailability {
  if (!share || share.status !== 'active') return 'unavailable';
  if ((share.hostDeviceOnline ?? share.hostOnline) !== true) return 'offline';
  return share.hostCapable === false ? 'unavailable' : 'online';
}

export type PsbAutoReviewUnavailableReason = 'remote-builtin-engine' | 'device-offline'
  | 'engine-unavailable' | 'provider-unavailable' | 'subscription-oauth' | 'loopback'
  | 'chat-bridged' | 'credential-unavailable' | 'provider-unsupported' | 'model-unavailable';

export const PSB_AUTO_REVIEW_UNAVAILABLE_KEYS = {
  'remote-builtin-engine': 'chat.remoteError.REMOTE_PROVIDER_UNSUPPORTED',
  'device-offline': 'mekaAutoReview.modelUnavailable',
  'engine-unavailable': 'mekaAutoReview.modelUnavailable',
  'provider-unavailable': 'mekaAutoReview.modelUnavailable',
  'subscription-oauth': 'chat.remoteError.REMOTE_NATIVE_OAUTH_UNAVAILABLE',
  loopback: 'mekaAutoReview.modelUnavailable',
  'chat-bridged': 'chat.remoteError.REMOTE_PROVIDER_UNSUPPORTED',
  'credential-unavailable': 'mekaAutoReview.modelUnavailable',
  'provider-unsupported': 'chat.remoteError.REMOTE_PROVIDER_UNSUPPORTED',
  'model-unavailable': 'mekaAutoReview.modelUnavailable',
} as const satisfies Record<PsbAutoReviewUnavailableReason, string>;

export type PsbAutoReviewRouteDecision = { ok: true } | {
  ok: false;
  reason: PsbAutoReviewUnavailableReason;
  messageKey: (typeof PSB_AUTO_REVIEW_UNAVAILABLE_KEYS)[PsbAutoReviewUnavailableReason];
};

export interface PsbAutoReviewProviderCandidate {
  agentKind: AgentKind;
  provider?: ProviderView | null;
  providerId?: string | null;
  model?: string;
  agentDeviceId?: string | null;
  deviceOnline?: boolean;
  shareAvailability?: PsbAutoReviewDeviceAvailability;
  remoteCodexExecServerSupported?: boolean;
  endpoint?: string | null;
  hasApiKey?: boolean;
  hasGatewayKey?: boolean;
}

export type PsbAutoReviewCandidate = PsbAutoReviewProviderCandidate | {
  agentKind: 'acp';
  providerId?: string | null;
  model?: string;
  agentDeviceId?: string | null;
  deviceOnline?: boolean;
  pluginEngine?: PluginEngineView | null;
};

function unavailable(reason: PsbAutoReviewUnavailableReason): PsbAutoReviewRouteDecision {
  return { ok: false, reason, messageKey: PSB_AUTO_REVIEW_UNAVAILABLE_KEYS[reason] };
}

export function evaluatePsbAutoReviewCandidate(candidate: PsbAutoReviewCandidate): PsbAutoReviewRouteDecision {
  const { agentKind, agentDeviceId, model } = candidate;
  if (agentKind === 'acp') {
    if (agentDeviceId && candidate.deviceOnline !== true) return unavailable('device-offline');
    const engine = candidate.pluginEngine;
    if (!engine || engine.availability.state !== 'available' || engine.suspended
      || (candidate.providerId && candidate.providerId !== engine.providerId)
      || (agentDeviceId && !isPluginEngineOfferedRemotely(engine))) return unavailable('engine-unavailable');
    if (model) {
      if (engine.disabledModels?.some(item => item.id === model)
        || (model === 'default' ? engine.defaultModelAllowed === false : !engine.models.some(item => item.id === model))) {
        return unavailable('model-unavailable');
      }
    } else if (engine.models.length === 0 && engine.defaultModelAllowed === false) {
      return unavailable('model-unavailable');
    }
    return { ok: true };
  }
  if (agentDeviceId != null) {
    if (agentKind === 'codex' && candidate.remoteCodexExecServerSupported === false) {
      return unavailable('remote-builtin-engine');
    }
    if (candidate.shareAvailability === 'unavailable') return unavailable('provider-unavailable');
    const remoteOnline = candidate.shareAvailability !== undefined
      ? candidate.shareAvailability === 'online'
      : candidate.deviceOnline === true;
    if (!remoteOnline) return unavailable('device-offline');
    const provider = candidate.provider;
    const providerId = candidate.providerId ?? provider?.id;
    if (!provider || providerId !== provider.id) return unavailable('provider-unavailable');
    const routing = provider.routing[agentKind];
    if (!provider.connected || provider.suspended || provider.removed || routing?.disabled) {
      return unavailable('provider-unavailable');
    }
    const models = provider.models[agentKind] ?? [];
    if (model) {
      const selectedModel = getModel(provider, model, agentKind);
      if (!selectedModel || selectedModel.disabled || selectedModel.interfaceUnavailable) {
        return unavailable('model-unavailable');
      }
      return { ok: true };
    }
    return models.some(item => !item.disabled && !item.interfaceUnavailable)
      ? { ok: true }
      : unavailable('model-unavailable');
  }
  const provider = candidate.provider;
  const providerId = candidate.providerId ?? provider?.id;
  if (!provider || providerId !== provider.id) return unavailable('provider-unavailable');
  const routing = provider.routing[agentKind];
  if (provider.auth.method === 'oauth' || routing?.authStrategy === 'oauth-token' || routing?.authStrategy === 'oauth-passthrough'
    || routing?.authStrategy === 'provider-oauth-header') return unavailable('subscription-oauth');
  if (!provider.connected || provider.suspended || provider.removed || routing?.disabled) return unavailable('provider-unavailable');
  if (providerId === MEKA_MANAGED_MODEL_PROVIDER_ID && agentKind !== 'codex') return unavailable('provider-unsupported');
  const models = provider.models[agentKind] ?? [];
  const selectedModel = model ? getModel(provider, model, agentKind) : undefined;
  if (model && !selectedModel) return unavailable('model-unavailable');
  const evaluateModel = (item: CatalogModel): PsbAutoReviewRouteDecision => {
    if (item.disabled || item.interfaceUnavailable) return unavailable('model-unavailable');
    if (providerId !== MEKA_MANAGED_MODEL_PROVIDER_ID && isSubscriptionDirectModel(item.id)) return unavailable('subscription-oauth');
    const modelRoute = agentKind === 'pi' && routing && providerId !== 'xd'
      ? resolvePiModelRoute(item, { baseUrl: routing.upstream, wireProtocol: routing.wireProtocol })
      : item.route;
    if (modelRoute === null) return unavailable('provider-unsupported');
    const endpoint = candidate.endpoint ?? modelRoute?.baseUrl ?? routing?.upstream;
    const wireProtocol = modelRoute?.wireProtocol ?? routing?.wireProtocol;
    const requestPath = modelRoute ? modelRoute.requestPath : routing?.requestPath;
    const modelInterface = modelRoute ? item.selectedInterface ?? routing?.modelInterface : routing?.modelInterface;
    if (endpoint && isMekaRemoteLocalProviderUrl(endpoint)) return unavailable('loopback');
    if (agentKind === 'codex' && wireProtocol === 'openai-chat') return unavailable('chat-bridged');
    if (providerId === 'xd') return candidate.hasGatewayKey === false ? unavailable('credential-unavailable') : { ok: true };
    if (agentKind === 'codex') {
      const routedProvider = routing && modelRoute
        ? { ...provider, routing: { ...provider.routing, codex: { ...routing, wireProtocol, requestPath, modelInterface } } }
        : provider;
      const result = remoteCodexProviderAvailability({ providerId, provider: routedProvider, model: item.id,
        endpoint, hasApiKey: candidate.hasApiKey, transport: 'psb', oauthEgress: 'unsupported' });
      if (!result.ok && result.reason === 'no-api-key') return unavailable('credential-unavailable');
      return result.ok && (result.kind !== 'api-key' || endpoint?.trim())
        ? { ok: true }
        : unavailable('provider-unsupported');
    }
    if (!endpoint?.trim() || routing?.authStrategy !== 'api-key-header'
      || (provider.source !== 'user' && provider.source !== 'organization')
      || (agentKind === 'claude-code' && ((wireProtocol && wireProtocol !== 'anthropic-messages')
        || requestPath || routing.modelIdRewrite || (modelInterface && modelInterface.wireModelId !== item.id)))) {
      return unavailable('provider-unsupported');
    }
    return candidate.hasApiKey === false ? unavailable('credential-unavailable') : { ok: true };
  };
  if (selectedModel) return evaluateModel(selectedModel);
  let decision = unavailable('model-unavailable');
  for (const item of models) {
    const result = evaluateModel(item);
    if (result.ok) return result;
    if (!decision.ok && decision.reason === 'model-unavailable') decision = result;
  }
  return decision;
}

export function isPsbAutoReviewProviderAllowed(candidate: PsbAutoReviewProviderCandidate): boolean {
  return evaluatePsbAutoReviewCandidate(candidate).ok;
}
