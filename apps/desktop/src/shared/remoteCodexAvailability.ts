import type { ProviderView, RoutingDescriptor } from '@cindy/model-providers';
import { isMekaRemoteLocalProviderUrl } from '@cindy/model-providers';

import { MEKA_MANAGED_MODEL_PROVIDER_ID } from './meka-model-supply-action';

/**
 * Why a Provider/model cannot be expressed by a **remote** Codex app-server.
 *
 * This is the pure capability matrix shared by the Host resolver and the renderer projection.
 * It deliberately describes only what is expressible through the codex-bridge spawn header:
 * a single Responses provider block with an API key / gateway key / managed supply lease.
 * Transport placement (`psb:` / `mcpr:`) and credential presence are compiled into the result
 * by the caller.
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
  | 'managed-supply-transport'
  | 'unknown-provider';

export type RemoteCodexProviderAvailability =
  | { ok: true; kind: 'gateway' | 'api-key' | 'managed-supply' | 'host-egress' }
  | { ok: false; reason: RemoteCodexProviderUnavailableReason };

/**
 * Whether the remote transport can carry a **controlling-desktop egress proxy**
 * (`agent-tunnel` `mode=host-egress`). This is runtime-version dependent, so the
 * renderer and the Host read it from the remote instance/session capability and pass
 * it in; absence means "unknown" and must be treated exactly like unsupported.
 */
export type RemoteCodexOauthEgressSupport = 'supported' | 'unsupported' | 'unknown';

/**
 * How a missing capability could be made available without pretending it is already expressible.
 *
 * - `direct`: the Host can materialize endpoint + key today (gateway, organization BYOK, user
 *   API-key connection, managed Cindy Meka supply on a tunnel transport).
 * - `control-plane-proxy`: the request must leave the remote machine through the controlling
 *   desktop (subscription OAuth, oauth-token refresh, local Responses→Chat bridge, request-path /
 *   model-id rewriting, loopback-only upstreams, Host-stored custom headers). Stuffing the
 *   token/header into the remote app-server would bypass revocation and ownership; the correct
 *   fix is an MCPR/PSB proxy endpoint, which is a protocol decision, not a client switch.
 * - `disabled`: no safe expression exists for remote Codex (no auth at all, unknown provider,
 *   managed supply on a transport that cannot carry it).
 */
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

/** Whether the reason describes a capability a controlling-desktop proxy could carry. */
export function remoteCodexUnavailablePlacement(
  reason: RemoteCodexProviderUnavailableReason,
): RemoteCodexUnavailablePlacement {
  return CONTROL_PLANE_PROXY_REASONS.has(reason) ? 'control-plane-proxy' : 'disabled';
}

/**
 * The only subscription upstream the Host egress proxy implements today is the
 * ChatGPT/Codex backend. Other OAuth passthrough providers (xAI, …) are a different
 * token family and must not be enabled by the same capability flag.
 */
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

/**
 * `provider.auth.native` is present on codex account providers (OpenAI multi-account
 * connections) but not on every ProviderView shape; declare it here so this pure
 * module does not depend on the full provider type.
 */
type RemoteCodexProviderView = Pick<ProviderView, 'id' | 'source' | 'auth' | 'routing'> & {
  auth?: { method?: string; native?: string };
};

/** Transport a route would actually run on. Managed supply only exists on tunnel transports. */
export type RemoteCodexAvailabilityTransport = 'local' | 'ssh' | 'mcpr' | 'psb';

export interface RemoteCodexProviderAvailabilityInput {
  providerId: string | null;
  /** Active-catalog ProviderView; omit for gateway / unknown. */
  provider?: RemoteCodexProviderView | null;
  model: string;
  /** Resolved endpoint, when the caller already has it (e.g. `decision.upstreamOverride`). */
  endpoint?: string | null;
  /** Host already verified that the Provider runtime has an injectable API key. */
  hasApiKey?: boolean;
  /**
   * Where the route would run. Managed Cindy Meka is only expressible on the two tunnel
   * transports (`psb:` / `mcpr:`); SSH keeps its own machine login and local never materializes
   * a remote route. Defaults to `mcpr` so existing callers keep the remote tunnel semantics.
   */
  transport?: RemoteCodexAvailabilityTransport;
  /**
   * Whether the target tunnel runtime advertises `mode=host-egress` (the controlling
   * desktop forwards the Responses request and injects subscription OAuth only in Host
   * memory). `unknown` (default) is treated as unsupported: a missing capability is not
   * evidence of support, and silently enabling an OAuth row would fail at start.
   */
  oauthEgress?: RemoteCodexOauthEgressSupport;
}

/**
 * The built-in managed supply (`Cindy Meka`) is not a user/organization Provider, so it never
 * matches the custom-routing branch below. Its Host-side materialization is governed by the
 * supply lease (owner / organization / deployment / model / effort) instead of a stored key.
 */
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

/**
 * `ok: api-key` means the Route can be materialized with an endpoint + bearer key and the
 * remote codex provider block; it does not prove that the upstream is reachable from PSB.
 * `ok: managed-supply` means the Host own the credential lease (Cindy Meka) and will inject a
 * short-lived supply key only after verifying the selected model/effort on that transport.
 */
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
    // Subscription OAuth is never copied to the remote machine. It becomes expressible
    // only through the Host egress proxy, and only when the target runtime advertises
    // the additive `host-egress` tunnel mode. Otherwise the row stays disabled with the
    // existing subscription reason (the picker explains it); the Host fails closed.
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
