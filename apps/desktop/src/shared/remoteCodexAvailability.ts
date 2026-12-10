import type { ProviderView, RoutingDescriptor } from '@cindy/model-providers';
import { isMekaRemoteLocalProviderUrl } from '@cindy/model-providers';

import { MEKA_MANAGED_MODEL_PROVIDER_ID } from './meka-model-supply-action';

export type RemoteCodexProviderUnavailableReason =
  | 'subscription-oauth'
  | 'oauth-token'
  | 'openai-chat'
  | 'wire-protocol'
  | 'request-path'
  | 'model-id-rewrite'
  | 'model-interface'
  | 'custom-headers'
  | 'loopback'
  | 'no-auth'
  | 'no-api-key'
  | 'unsupported-auth'
  | 'not-custom-routed'
  | 'managed-supply-transport'
  | 'unknown-provider';

export type RemoteCodexProviderAvailability =
  | { ok: true; kind: 'gateway' | 'api-key' | 'managed-supply' | 'host-egress' }
  | { ok: false; reason: RemoteCodexProviderUnavailableReason };

export type RemoteCodexOauthEgressSupport = 'supported' | 'unsupported' | 'unknown';

export type RemoteCodexUnavailablePlacement = 'control-plane-proxy' | 'disabled';

const CONTROL_PLANE_PROXY_REASONS: ReadonlySet<RemoteCodexProviderUnavailableReason> = new Set([
  'subscription-oauth',
  'oauth-token',
  'openai-chat',
  'wire-protocol',
  'request-path',
  'model-id-rewrite',
  'model-interface',
  'custom-headers',
  'loopback',
]);

export function remoteCodexUnavailablePlacement(
  reason: RemoteCodexProviderUnavailableReason,
): RemoteCodexUnavailablePlacement {
  return CONTROL_PLANE_PROXY_REASONS.has(reason) ? 'control-plane-proxy' : 'disabled';
}

function isSubscriptionOauthUpstream(upstream: string | null | undefined): boolean {
  if (!upstream) return false;
  try {
    const url = new URL(upstream);
    return url.protocol === 'https:' &&
      url.hostname === 'chatgpt.com' &&
      url.pathname.replace(/\/+$/, '') === '/backend-api/codex';
  } catch {
    return false;
  }
}

type RemoteCodexProviderView = Pick<ProviderView, 'id' | 'source' | 'auth' | 'routing'> & {
  auth?: { method?: string; native?: string };
};

export type RemoteCodexAvailabilityTransport = 'local' | 'ssh' | 'mcpr' | 'psb';

export interface RemoteCodexProviderAvailabilityInput {
  providerId: string | null;
  provider?: RemoteCodexProviderView | null;
  model: string;
  endpoint?: string | null;
  hasApiKey?: boolean;
  transport?: RemoteCodexAvailabilityTransport;
  oauthEgress?: RemoteCodexOauthEgressSupport;
}

function isManagedMekaProvider(
  providerId: string | null,
  provider: RemoteCodexProviderAvailabilityInput['provider'],
): boolean {
  if (providerId !== MEKA_MANAGED_MODEL_PROVIDER_ID) return false;
  return provider?.source === 'builtin'
    && provider.auth?.method === 'managed'
    && provider.routing?.codex?.authStrategy === 'api-key-header'
    && provider.routing.codex.wireProtocol === 'openai-responses';
}

export function remoteCodexProviderAvailability(
  input: RemoteCodexProviderAvailabilityInput,
): RemoteCodexProviderAvailability {
  const providerId = input.providerId?.trim() || null;
  if (providerId === null || providerId === 'xd') return { ok: true, kind: 'gateway' };

  if (providerId === MEKA_MANAGED_MODEL_PROVIDER_ID) {
    if (!isManagedMekaProvider(providerId, input.provider)) {
      return { ok: false, reason: 'unknown-provider' };
    }
    const transport = input.transport ?? 'mcpr';
    if (transport !== 'psb' && transport !== 'mcpr') {
      return { ok: false, reason: 'managed-supply-transport' };
    }
    return { ok: true, kind: 'managed-supply' };
  }

  const provider = input.provider;
  if (!provider) return { ok: false, reason: 'unknown-provider' };
  if (provider.auth?.method === 'oauth') {
    const routing = provider.routing?.codex;
    const oauthPassthrough = routing?.authStrategy === 'oauth-passthrough';
    const nativeChatgpt = provider.id === 'openai' || provider.auth?.native === 'codex';
    if (
      input.oauthEgress === 'supported'
      && oauthPassthrough
      && nativeChatgpt
      && isSubscriptionOauthUpstream(routing?.upstream ?? input.endpoint)
    ) {
      return { ok: true, kind: 'host-egress' };
    }
    return { ok: false, reason: 'subscription-oauth' };
  }
  if (provider.source !== 'user' && provider.source !== 'organization') {
    return { ok: false, reason: 'not-custom-routed' };
  }

  const routing: RoutingDescriptor | undefined = provider.routing?.codex;
  if (!routing) return { ok: false, reason: 'unknown-provider' };
  if (routing.disabled) return { ok: false, reason: 'unsupported-auth' };
  if (routing.authStrategy === 'none') return { ok: false, reason: 'no-auth' };
  if (routing.authStrategy !== 'api-key-header') {
    return {
      ok: false,
      reason: routing.authStrategy === 'oauth-token' || routing.authStrategy === 'provider-oauth-header'
        ? 'oauth-token'
        : 'unsupported-auth',
    };
  }
  if (routing.wireProtocol === 'openai-chat') return { ok: false, reason: 'openai-chat' };
  if (routing.wireProtocol !== undefined && routing.wireProtocol !== 'openai-responses') {
    return { ok: false, reason: 'wire-protocol' };
  }
  if (routing.requestPath) return { ok: false, reason: 'request-path' };
  if (routing.modelIdRewrite) return { ok: false, reason: 'model-id-rewrite' };
  if (routing.modelInterface && routing.modelInterface.wireModelId !== input.model) {
    return { ok: false, reason: 'model-interface' };
  }
  if (routing.headerOverrideState) return { ok: false, reason: 'custom-headers' };
  if (input.endpoint && isMekaRemoteLocalProviderUrl(input.endpoint)) {
    return { ok: false, reason: 'loopback' };
  }
  if (input.hasApiKey === false) return { ok: false, reason: 'no-api-key' };
  return { ok: true, kind: 'api-key' };
}
