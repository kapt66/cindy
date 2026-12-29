import type { EngineKind } from '@cindy/maker-core';
import {
  CHATGPT_MODEL_PREFIX,
  effectiveSourceIdForModel,
  isMekaRemoteLocalProviderUrl,
  isSubscriptionDirectModel,
  type Catalog,
  type ProviderView,
  type RoutingDescriptor,
} from '@cindy/model-providers';
import { canCombineAgentDeviceWithRemoteHost } from '../../shared/meka-router.js';
import { remoteCodexProviderAvailability } from '../../shared/remoteCodexAvailability.js';
import { MEKA_MODEL_SUPPLY_SOURCE_ID } from '../maker-host/meka-model-supply.js';
import { classifyRemoteSessionTransport } from '../maker-host/remote-session-routing.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { isDisallowedPluginEngineDeviceId } from './pluginEngineSessionAdmission.js';

export interface TunnelRemoteRouteInput {
  sessionId: string;
  remoteHostId: string;
  agentKind: EngineKind;
  model: string;
  providerId: string | null;
  agentDeviceId: string | null;
}

export interface TunnelRemotePiProvider {
  id: string;
  sourceProviderId?: string;
  hostProxyForward?: { localUrl: string; remotePort: number };
  baseUrl?: string;
  modelIdAliases?: Record<string, string>;
  models: ReadonlyArray<{ id: string; baseUrl?: string }>;
}

export interface TunnelRemoteRouteAdmissionPorts {
  evaluateCodexExecServerSupport: (
    remoteHostId: string,
  ) => Promise<{ readonly supported: true } | { readonly supported: false; readonly reason: string }>;
  listProviders: (catalog: Catalog) => Promise<ProviderView[]>;
  getCatalog: () => Catalog;
  readClaudeApiKey: () => string | null | undefined;
  isProviderRouteMutationInProgress: (providerId: string) => boolean;
  providerRoutingForModel: (provider: ProviderView, agentKind: 'codex', model: string) => RoutingDescriptor | null;
  hasCustomProviderKey: (providerId: string, agentKind: 'codex') => boolean;
  readRemoteCodexOauthEgressSupport: (transport: 'mcpr', remoteHostId: string) => Promise<'supported' | 'unsupported' | 'unknown'>;
  isDeviceLinkInvoke: () => boolean;
  isSharedTaskInvoke: () => boolean;
  readManagedSupplySignal: () => AbortSignal | null | undefined;
  resolveRemoteClaudeRoute: (input: { providerId: string; model: string }) => Promise<unknown>;
  resolvePiNativeProviders: (input: {
    remoteHostId: string;
    providerId: string;
    model: string;
    workingDir: string;
    purpose: 'preview';
  }) => Promise<{ providers: readonly TunnelRemotePiProvider[] }>;
}

export function createTunnelRemoteRouteAssertion(ports: TunnelRemoteRouteAdmissionPorts) {
  return async ({ remoteHostId, agentKind, model, providerId, agentDeviceId }: TunnelRemoteRouteInput): Promise<void> => {
    const transport = classifyRemoteSessionTransport(remoteHostId);
    if (transport !== 'psb' && transport !== 'mcpr') return;
    if (agentDeviceId !== null) {
      if (!canCombineAgentDeviceWithRemoteHost(agentKind, remoteHostId)) {
        throwIpcError('UNSUPPORTED_CAPABILITY', 'This engine cannot run on another device for this remote workspace');
      }
      if (isDisallowedPluginEngineDeviceId(agentDeviceId)) {
        throwIpcError('INVALID_PARAMS', 'Invalid remote device target');
      }
      if (agentKind === 'codex') {
        const support = await ports.evaluateCodexExecServerSupport(remoteHostId);
        if (!support.supported) throwIpcError('UNSUPPORTED_CAPABILITY', support.reason);
      }
      return;
    }
    if (agentKind !== 'claude-code' && agentKind !== 'codex' && agentKind !== 'pi') {
      throwIpcError('UNSUPPORTED_CAPABILITY', 'Unsupported remote workspace engine');
    }
    const explicitProviderId = providerId?.trim() || null;
    const subscriptionDirect = isSubscriptionDirectModel(model);
    if (agentKind === 'claude-code' && explicitProviderId === null) {
      if (subscriptionDirect) {
        throwIpcError('UNSUPPORTED_CAPABILITY', 'Subscription-direct models are not supported in this remote workspace');
      }
      if (!ports.readClaudeApiKey()) {
        throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'Gateway API key is required for this remote workspace');
      }
      return;
    }
    const providers = await ports.listProviders(ports.getCatalog());
    const effectiveProviderId = explicitProviderId ?? effectiveSourceIdForModel(providers, null, model, agentKind);
    if (!effectiveProviderId) {
      throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'No provider is available for the selected remote model');
    }
    if (agentKind === 'codex' && explicitProviderId === null && effectiveProviderId === MEKA_MODEL_SUPPLY_SOURCE_ID) {
      throwIpcError(
        'UNSUPPORTED_CAPABILITY',
        `Managed model supply "${MEKA_MODEL_SUPPLY_SOURCE_ID}" cannot be inferred implicitly for "${transport}"; select it explicitly`,
      );
    }
    const view = providers.find((provider) => provider.id === effectiveProviderId);
    if (subscriptionDirect && (
      transport !== 'mcpr'
      || agentKind !== 'codex'
      || !model.startsWith(CHATGPT_MODEL_PREFIX)
      || view?.auth?.method !== 'oauth'
    )) {
      throwIpcError('UNSUPPORTED_CAPABILITY', 'Subscription-direct models are not supported in this remote workspace');
    }
    if (effectiveProviderId === 'xd') {
      if (!ports.readClaudeApiKey()) {
        throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'Gateway API key is required for this remote workspace');
      }
      return;
    }
    if (!view || ports.isProviderRouteMutationInProgress(effectiveProviderId)) {
      throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'The selected provider is unavailable for this remote workspace');
    }
    if (agentKind === 'codex') {
      const routing = ports.providerRoutingForModel(view, 'codex', model);
      const oauthEgress = transport === 'mcpr'
        && view.auth?.method === 'oauth'
        && (effectiveProviderId === 'openai' || view.auth.native === 'codex')
        ? await ports.readRemoteCodexOauthEgressSupport('mcpr', remoteHostId).catch(() => 'unknown' as const)
        : 'unsupported' as const;
      const availability = remoteCodexProviderAvailability({
        providerId: effectiveProviderId,
        provider: routing && view.auth?.method !== 'oauth'
          ? { ...view, routing: { ...view.routing, codex: routing } }
          : view,
        model,
        transport,
        endpoint: routing?.upstream,
        hasApiKey: routing?.authStrategy === 'api-key-header'
          ? ports.hasCustomProviderKey(effectiveProviderId, 'codex')
          : undefined,
        oauthEgress,
      });
      if (!availability.ok) {
        throwIpcError('UNSUPPORTED_CAPABILITY', `Codex provider "${effectiveProviderId}" is unavailable in this remote workspace: ${availability.reason}`);
      }
      if (subscriptionDirect && availability.kind !== 'host-egress') {
        throwIpcError('UNSUPPORTED_CAPABILITY', 'Verified host egress is required for this subscription-direct Codex model');
      }
      if (availability.kind === 'managed-supply') {
        const lease = !ports.isDeviceLinkInvoke() && !ports.isSharedTaskInvoke()
          ? ports.readManagedSupplySignal()
          : null;
        if (!lease || lease.aborted) {
          throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'Managed model supply is unavailable for this remote workspace');
        }
      }
      if (availability.kind === 'api-key' && !routing?.upstream) {
        throwIpcError('MODEL_SELECTION_UNAVAILABLE', 'An external upstream endpoint is required for this remote Codex model');
      }
      return;
    }
    if (view.auth?.method !== 'apiKey') {
      throwIpcError('UNSUPPORTED_CAPABILITY', 'Only API-key providers can run inside this remote workspace');
    }
    if (agentKind === 'claude-code') {
      const route = await ports.resolveRemoteClaudeRoute({ providerId: effectiveProviderId, model });
      if (!route) {
        throwIpcError('UNSUPPORTED_CAPABILITY', 'The selected Claude provider route is unavailable in this remote workspace');
      }
      return;
    }
    const { providers: piProviders } = await ports.resolvePiNativeProviders({
      remoteHostId,
      providerId: effectiveProviderId,
      model,
      workingDir: '',
      purpose: 'preview',
    });
    const piSupported = piProviders.some((provider) => {
      if ((provider.sourceProviderId ?? provider.id) !== effectiveProviderId || provider.hostProxyForward) return false;
      const nativeModel = provider.models.find((entry) => entry.id === (provider.modelIdAliases?.[model] ?? model));
      const endpoint = nativeModel?.baseUrl ?? provider.baseUrl;
      return !!nativeModel && !!endpoint && !isMekaRemoteLocalProviderUrl(endpoint);
    });
    if (!piSupported) {
      throwIpcError('UNSUPPORTED_CAPABILITY', 'The selected Pi provider route is unavailable in this remote workspace');
    }
  };
}
