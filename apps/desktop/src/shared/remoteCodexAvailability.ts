import type { ProviderView, RoutingDescriptor } from '@cindy/model-providers';
import { isLoopbackProviderUrl } from '@cindy/model-providers';

/**
 * Why a Provider/model cannot be expressed by a **remote** Codex app-server.
 *
 * This is the pure capability matrix shared by the Host resolver and (future) renderer
 * projection. It deliberately describes only what is expressible through the codex-bridge
 * spawn header: a single Responses provider block with an API key / gateway key. Transport
 * placement (`psb:` / `mcpr:`) and credential presence are compiled into the result by the
 * caller.
 */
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
  | 'unknown-provider';

export type RemoteCodexProviderAvailability =
  | { ok: true; kind: 'gateway' | 'api-key' }
  | { ok: false; reason: RemoteCodexProviderUnavailableReason };

export interface RemoteCodexProviderAvailabilityInput {
  providerId: string | null;
  /** Active-catalog ProviderView; omit for gateway / unknown. */
  provider?: Pick<ProviderView, 'id' | 'source' | 'auth' | 'routing'> | null;
  model: string;
  /** Resolved endpoint, when the caller already has it (e.g. `decision.upstreamOverride`). */
  endpoint?: string | null;
  /** Host already verified that the Provider runtime has an injectable API key. */
  hasApiKey?: boolean;
}

/**
 * `ok: api-key` means the Route can be materialized with an endpoint + bearer key and the
 * remote codex provider block; it does not prove that the upstream is reachable from PSB.
 */
export function remoteCodexProviderAvailability(
  input: RemoteCodexProviderAvailabilityInput,
): RemoteCodexProviderAvailability {
  const providerId = input.providerId?.trim() || null;
  if (providerId === null || providerId === 'xd') return { ok: true, kind: 'gateway' };

  const provider = input.provider;
  if (!provider) return { ok: false, reason: 'unknown-provider' };
  if (provider.auth?.method === 'oauth') return { ok: false, reason: 'subscription-oauth' };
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
  if (input.endpoint && isLoopbackProviderUrl(input.endpoint)) {
    return { ok: false, reason: 'loopback' };
  }
  if (input.hasApiKey === false) return { ok: false, reason: 'no-api-key' };
  return { ok: true, kind: 'api-key' };
}
