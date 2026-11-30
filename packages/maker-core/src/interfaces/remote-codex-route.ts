import type { AgentCredentialMode } from './auth-adapter.js';

/**
 * Host-owned handle for a materialized remote Codex model route.
 *
 * The handle is deliberately opaque: it carries **no credential material**, only a stable
 * fingerprint plus the credential mode the host resolved for this route. The host keeps the
 * endpoint/key/header material in memory and looks it up by {@link routeKey} when it builds the
 * codex-bridge spawn header. maker-core never serializes, logs or forwards this object.
 *
 * `routeKey` identifies the actual materialized route: provider id, endpoint, auth family,
 * credential revision and a non-reversible key fingerprint. It deliberately does **not** include
 * the requested model, so switching between two models served by the same provider/endpoint/key
 * can reuse the same remote app-server. A model switch that changes the route material must fail
 * with `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]` instead of silently reusing the old credentials.
 */
export interface RemoteCodexRouteHandle {
  /** Non-secret, stable fingerprint of the materialized route. */
  routeKey: string;
  /**
   * Credential family the host resolved for this route.
   *
   * - `gateway-key`: the route uses the Cindy AI gateway; the host must have a gateway key.
   * - `provider-oauth`: the route uses a host-injected provider credential (organization BYOK or
   *   a user API-key connection). The real key travels only in the bridge header env; it is not
   *   in this handle and is never used by maker-core's local auth adapters.
   */
  credentialMode: Extract<AgentCredentialMode, 'gateway-key' | 'provider-oauth'>;
  /**
   * Optional expiry for a future server-issued scoped credential (P2). P1 always leaves it
   * undefined; when present, callers must treat an expired handle as a typed route failure
   * instead of starting a remote app-server with a stale key.
   */
  expiresAt?: number;
}

export interface RemoteCodexRouteInput {
  remoteHostId: string;
  /** Session id is used only for model-interface/session-scoped route resolution. */
  sessionId?: string;
  providerId?: string | null;
  model: string;
}
