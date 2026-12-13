import type { AuthState } from '../authManager.js';
import type { PsbRemoteFailure } from '../../shared/psb-remote-workspace.js';

export const PSB_CONNECTION_PLUGIN_SLUG = 'meka-submit';
export const PSB_REVIEW_CONNECTION_PLUGIN_SLUG = 'meka-workspace';

export interface PsbConnectionIdentity {
  readonly membershipId: string;
  readonly orgSlug: string;
}

export type PsbAuthFailureKind = 'signed-out' | 'need-org' | 'unreachable';

export interface PsbAuthFailure {
  readonly ok: false;
  readonly kind: PsbAuthFailureKind;
  readonly reasonKey: string;
  readonly detail: string | null;
}

export function psbAuthFailure(auth: PsbAuthFailure): PsbRemoteFailure {
  if (auth.kind === 'unreachable') {
    return {
      code: 'PSB_UNREACHABLE',
      messageKey: 'remoteWorkspace.error.unreachable',
      message: auth.detail,
    };
  }
  return {
    code: 'AUTH_REQUIRED',
    messageKey: auth.reasonKey,
    message: null,
  };
}

export type PsbConnectionTokenResult =
  | { readonly ok: true; readonly token: string; readonly audience: string }
  | PsbAuthFailure;

export type PsbConnectionIdentityResolution =
  | { readonly kind: 'ready'; readonly identity: PsbConnectionIdentity }
  | { readonly kind: 'signed-out'; readonly reasonKey: string }
  | { readonly kind: 'personal-membership'; readonly reasonKey: string }
  | { readonly kind: 'org-unavailable'; readonly reasonKey: string };

export function resolvePsbConnectionIdentity(state: AuthState): PsbConnectionIdentityResolution {
  if (!state.isAuthenticated || !state.user) {
    return { kind: 'signed-out', reasonKey: 'remoteWorkspace.status.needLogin' };
  }
  const user = state.user;
  if (user.membershipKind !== 'org') {
    return { kind: 'personal-membership', reasonKey: 'remoteWorkspace.status.needOrg' };
  }
  const orgSlug = typeof user.orgSlug === 'string' ? user.orgSlug.trim() : '';
  const membershipId = typeof user.id === 'string' ? user.id.trim() : '';
  if (!orgSlug || !membershipId) {
    return { kind: 'org-unavailable', reasonKey: 'remoteWorkspace.status.needOrg' };
  }
  return { kind: 'ready', identity: { membershipId, orgSlug } };
}

export function buildPsbConnectionAudience(orgSlug: string, pluginSlug = PSB_CONNECTION_PLUGIN_SLUG): string {
  return `${orgSlug}:${pluginSlug}`;
}

export interface PsbConnectionTokenPort {
  getToken(input: { membershipId: string; audience: string }): Promise<string>;
  invalidate(input: { membershipId: string; audience: string }): void;
}

export async function getPsbConnectionToken(deps: {
  getAuthState(): AuthState;
  tokens: PsbConnectionTokenPort;
  pluginSlug?: string;
}): Promise<PsbConnectionTokenResult> {
  const resolution = resolvePsbConnectionIdentity(deps.getAuthState());
  if (resolution.kind !== 'ready') {
    const kind: PsbAuthFailureKind =
      resolution.kind === 'signed-out' ? 'signed-out' : 'need-org';
    return { ok: false, kind, reasonKey: resolution.reasonKey, detail: null };
  }
  const audience = buildPsbConnectionAudience(resolution.identity.orgSlug, deps.pluginSlug);
  try {
    const token = await deps.tokens.getToken({
      membershipId: resolution.identity.membershipId,
      audience,
    });
    return { ok: true, token, audience };
  } catch (error) {
    return {
      ok: false,
      kind: 'unreachable',
      reasonKey: 'remoteWorkspace.error.auth',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export function invalidatePsbConnectionToken(
  deps: {
    getAuthState(): AuthState;
    tokens: PsbConnectionTokenPort;
  },
): void {
  const resolution = resolvePsbConnectionIdentity(deps.getAuthState());
  if (resolution.kind !== 'ready') return;
  deps.tokens.invalidate({
    membershipId: resolution.identity.membershipId,
    audience: buildPsbConnectionAudience(resolution.identity.orgSlug),
  });
}
