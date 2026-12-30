import type { MekaRouterErrorCode } from '../../shared/ipc-errors.js';
import type { MekaRouterUnavailableReason } from '../../shared/meka-router.js';
import { MekaRouterRequestError, MekaRouterResponseInvalidError } from './routerClient.js';

export class MekaRouterNotConfiguredError extends Error {
  constructor() {
    super('MCPRouter is not configured');
    this.name = 'MekaRouterNotConfiguredError';
  }
}

const ROUTER_UNAVAILABLE_MESSAGES = {
  'legacy-reconnect-required': 'An earlier Cindy update left the MCPRouter connection incomplete. Open Meka Assistant settings and reconnect to restore it.',
  'account-transition': 'Cindy is restoring the account session. Retry once the account is ready.',
  'owner-claim-pending': 'MCPRouter settings are waiting for account migration. Close other Cindy instances using the same data directory and retry. If migration is still pending, restart Cindy.',
  'files-pending': 'MCPRouter could not migrate the saved settings. Check that Cindy can read and write its data directory, then retry.',
} satisfies Record<MekaRouterUnavailableReason, string>;

export class MekaRouterUnavailableError extends Error {
  readonly code = 'PRECONDITION_FAILED';

  constructor(readonly reason: MekaRouterUnavailableReason) {
    super(ROUTER_UNAVAILABLE_MESSAGES[reason]);
    this.name = 'MekaRouterUnavailableError';
  }
}

export type MekaRouterFailureCode = MekaRouterErrorCode | 'INTERNAL' | 'PRECONDITION_FAILED';

export interface MekaRouterFailure {
  code: MekaRouterFailureCode;
  detail: string;
}

const NETWORK_FAILURE_PATTERN =
  /fetch failed|network|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|aborted|timed? ?out|net::ERR_/i;

function statusCodeOf(error: unknown): number | null {
  if (error instanceof MekaRouterRequestError) return error.status;
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : null;
}

export function classifyMekaRouterFailure(
  error: unknown,
  endpoint: string,
): MekaRouterFailure {
  if (error instanceof MekaRouterUnavailableError) return { code: error.code, detail: error.message };
  if (error instanceof MekaRouterNotConfiguredError) {
    return { code: 'MEKA_ROUTER_NOT_CONFIGURED', detail: `MCPRouter is not configured (${endpoint})` };
  }
  const status = statusCodeOf(error);
  if (status !== null) {
    if (status === 401 || status === 403) {
      return {
        code: 'MEKA_ROUTER_SESSION_EXPIRED',
        detail: `MCPRouter session expired or has no permission (HTTP ${status}) at ${endpoint}`,
      };
    }
    if (status === 404 || status === 405) {
      return {
        code: 'MEKA_ROUTER_ENDPOINT_UNSUPPORTED',
        detail: `MCPRouter does not support ${endpoint} (HTTP ${status})`,
      };
    }
    return { code: 'INTERNAL', detail: `MCPRouter ${endpoint} failed (HTTP ${status})` };
  }
  if (error instanceof MekaRouterResponseInvalidError) {
    return {
      code: 'MEKA_ROUTER_RESPONSE_INVALID',
      detail: `MCPRouter returned an invalid response from ${endpoint}`,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (NETWORK_FAILURE_PATTERN.test(message)) {
    return { code: 'MEKA_ROUTER_UNREACHABLE', detail: `MCPRouter is unreachable at ${endpoint}` };
  }
  return { code: 'INTERNAL', detail: `MCPRouter ${endpoint} failed` };
}

export function toMekaRouterFailureError(
  error: unknown,
  endpoint: string,
): Error & { code: MekaRouterFailureCode } {
  const failure = classifyMekaRouterFailure(error, endpoint);
  const wrapped = new Error(failure.detail) as Error & { code: MekaRouterFailureCode };
  wrapped.code = failure.code;
  return wrapped;
}
