import { randomBytes } from 'node:crypto';
import type { AuthState } from '../authManager.js';
import { isMekaTraceId } from '../../shared/meka-review-diagnostics.js';
import { MEKA_PSB_SUPPLY_KEY_PATH } from './mekaPsbSupplyRoute.js';
import {
  buildPsbConnectionAudience, getPsbConnectionToken, PSB_REVIEW_CONNECTION_PLUGIN_SLUG, resolvePsbConnectionIdentity,
  type PsbConnectionTokenPort,
} from '../remote-workspace/psbAuth.js';

export type MekaBearerHttpFailure = 'redirect' | 'unauthorized' | 'forbidden' | 'rate-limited' | 'unavailable';

type MekaPsbScopeFailure = {
  readonly state: 'unavailable';
  readonly stage: 'identity' | 'psb';
  readonly reason: 'scope-changed' | 'signed-out' | 'organization-required' | 'invalid-url';
};

function mekaPsbScopeFailure(stage: MekaPsbScopeFailure['stage'], reason: MekaPsbScopeFailure['reason']): MekaPsbScopeFailure {
  return { state: 'unavailable', stage, reason };
}

export interface MekaPsbModelAccessDeps {
  getAuthState(): AuthState;
  getPsbOrigin(): string;
  isOwnerTransitioning(): boolean;
  tokens: PsbConnectionTokenPort & {
    invalidate(input: Parameters<PsbConnectionTokenPort['invalidate']>[0] & { expectedToken?: string }): void;
  };
  fetch: typeof fetch;
}

export interface MekaPsbModelScope {
  key: string;
  auth: AuthState;
  origin: string;
  membershipId: string;
  orgSlug: string;
}

export function parseMekaHttpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !/^https:\/\/[^/]/i.test(value) ||
    value.length > 2_048 || /[\s\u0000-\u001f\u007f\\?#]/u.test(value) ||
    /^https:\/\/[^/]*@/i.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed : null;
  } catch { return null; }
}

export function mekaToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 8_192 && /^[!-~]+$/.test(value);
}

export function mekaObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function mekaCancelResponse(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {
  }
}

export function mekaBearerHttpFailure(response: Response, requested: URL): MekaBearerHttpFailure | null {
  if (response.redirected || response.type === 'opaqueredirect' ||
    (response.status >= 300 && response.status < 400) || (response.url && response.url !== requested.href)) {
    return 'redirect';
  }
  if (response.ok) return null;
  const reason = response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
    : response.status === 429 ? 'rate-limited' : 'unavailable';
  return reason;
}

export async function mekaReadJson(response: Response, budget: number): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > budget) {
    mekaCancelResponse(response);
    throw new Error('Invalid response size');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > budget) throw new Error('Invalid response size');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    try {
      await reader.cancel();
    } catch {
    } finally {
      try {
        reader.releaseLock();
      } catch {
      }
    }
  }
}

export function readMekaPsbModelScope(deps: MekaPsbModelAccessDeps): MekaPsbModelScope | MekaPsbScopeFailure {
  const auth = deps.getAuthState();
  if (auth.ownerBoundaryPending || deps.isOwnerTransitioning()) return mekaPsbScopeFailure('identity', 'scope-changed');
  const identity = resolvePsbConnectionIdentity(auth);
  if (identity.kind !== 'ready' || !auth.dataOwnerId) {
    return mekaPsbScopeFailure('identity', identity.kind === 'signed-out' || !auth.dataOwnerId
      ? 'signed-out' : 'organization-required');
  }
  const configured = deps.getPsbOrigin();
  const endpoint = parseMekaHttpsUrl(configured);
  if (!endpoint || endpoint.origin !== configured) return mekaPsbScopeFailure('psb', 'invalid-url');
  const { membershipId, orgSlug } = identity.identity;
  const key = JSON.stringify([auth.dataOwnerId, auth.ownerGeneration, membershipId, orgSlug, endpoint.origin]);
  return { key, auth, origin: endpoint.origin, membershipId, orgSlug };
}

export const createMekaTraceId = () => 'mk-' + randomBytes(8).toString('hex');

export function requestMekaBearerJson(
  fetcher: typeof fetch, url: URL, method: 'GET' | 'POST' | 'PUT' | 'DELETE', key: string, signal: AbortSignal, body?: string, traceId?: string,
  extraHeaders?: Readonly<Record<string, string>>,
): Promise<Response> {
  return fetcher(url, {
    method, signal, credentials: 'omit', redirect: 'manual', cache: 'no-store',
    headers: { ...extraHeaders, Accept: 'application/json', Authorization: 'Bearer ' + key,
      'X-Meka-Trace-Id': isMekaTraceId(traceId) ? traceId : createMekaTraceId(),
      ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body,
  });
}

export type MekaPsbModelFilterCategory = 'cindy-ai' | 'openai-codex';

type MekaPsbModelOperation = { kind: 'credential' } |
  { kind: 'selected-models'; category: MekaPsbModelFilterCategory };

export function readMekaPsbModelToken(deps: MekaPsbModelAccessDeps, scope: MekaPsbModelScope, pluginSlug?: string) {
  return getPsbConnectionToken({ getAuthState: () => scope.auth, tokens: deps.tokens, pluginSlug });
}

export function invalidateMekaPsbModelToken(
  deps: MekaPsbModelAccessDeps, scope: MekaPsbModelScope, expectedToken?: string, pluginSlug?: string,
): void {
  deps.tokens.invalidate({
    membershipId: scope.membershipId,
    audience: buildPsbConnectionAudience(scope.orgSlug, pluginSlug),
    ...(expectedToken !== undefined ? { expectedToken } : {}),
  });
}

export async function requestMekaPsbWithRefresh(deps: MekaPsbModelAccessDeps, scope: MekaPsbModelScope, url: URL,
  signal: AbortSignal, beforeDispatch: () => void, body?: string, traceId = createMekaTraceId(),
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = body === undefined ? 'GET' : 'POST',
  extraHeaders?: Readonly<Record<string, string>>) {
  if (url.origin !== scope.origin) throw new Error('PSB origin changed');
  const requestTraceId = isMekaTraceId(traceId) ? traceId : createMekaTraceId();
  const reviewPicker = url.pathname === '/api/people' || url.pathname === '/api/submissions/jira/issues';
  const reviewRoute = reviewPicker || url.pathname.startsWith('/api/auto-review/');
  const assertCurrent = () => {
    signal.throwIfAborted();
    beforeDispatch();
    const latest = readMekaPsbModelScope(deps);
    if (!('key' in latest) || latest.key !== scope.key) throw new Error('PSB account changed');
  };
  const requestForAudience = async (pluginSlug?: string) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      assertCurrent();
      const token = await readMekaPsbModelToken(deps, scope, pluginSlug);
      assertCurrent();
      if (!token.ok || !mekaToken(token.token)) return null;
      const response = await requestMekaBearerJson(deps.fetch, url, method, token.token, signal, body, requestTraceId, extraHeaders);
      try { assertCurrent(); } catch (error) { mekaCancelResponse(response); throw error; }
      if (mekaBearerHttpFailure(response, url) !== 'unauthorized') return response;
      invalidateMekaPsbModelToken(deps, scope, token.token, pluginSlug);
      if (attempt === 1) return response;
      mekaCancelResponse(response);
    }
    return null;
  };
  const response = await requestForAudience(reviewRoute ? PSB_REVIEW_CONNECTION_PLUGIN_SLUG : undefined);
  if (!response && reviewPicker && body === undefined) {
    return requestForAudience();
  }
  return response;
}

export function requestMekaPsbModelOperation(
  deps: MekaPsbModelAccessDeps, scope: MekaPsbModelScope, operation: MekaPsbModelOperation,
  token: string, signal: AbortSignal,
) {
  const path =
    operation.kind === 'credential'
      ? MEKA_PSB_SUPPLY_KEY_PATH
      : '/api/meka/model-filters/' + operation.category + '?selected=1';
  const url = new URL(path, scope.origin);
  if (url.origin !== scope.origin || url.pathname !== path.split('?')[0]) {
    throw new Error('Invalid PSB URL');
  }
  return { url, response: requestMekaBearerJson(deps.fetch, url, operation.kind === 'credential' ? 'POST' : 'GET', token, signal) };
}
