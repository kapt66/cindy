import {
  normalizeMekaHubCustomName,
  normalizeMekaHubQuotaSummary,
  type MekaHubAccessStatus,
  type MekaHubAgent,
  type MekaHubBindMode,
  type MekaHubDefaultAccess,
  type MekaHubMembershipState,
  type MekaHubModelAgentInfo,
  type MekaHubProviderKind,
  type MekaHubQuotaSummary,
  type MekaProviderHubAssignedGroup,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSub2ApiPolicyModel,
} from '../../shared/mekaProviderHub.js';
import {
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaReadJson,
  readMekaPsbModelScope,
  requestMekaPsbWithRefresh,
  type MekaPsbModelAccessDeps,
} from '../meka-psb/mekaPsbModelAccess.js';

const PSB_HUB_MAX_JSON_BYTES = 4 * 1024 * 1024;
const PSB_HUB_MAX_ERROR_BYTES = 16 * 1024;
const PSB_HUB_TIMEOUT_MS = 25_000;
const PSB_ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface PsbHubSyncSourceInput {
  hostDeviceId: string;
  hostDeviceName: string;
  isRemoteUpstream: boolean;
  localProviderId: string;
  providerName: string;
  providerKind: MekaHubProviderKind;
  cindyShareId?: string | null;
  shareEnabled?: boolean;
  hostOnline: boolean;
  remoteControlReady: boolean;
  models: Array<{
    modelKey: string;
    displayName: string;
    agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>>;
  }>;
}

export interface PsbHubSyncSourcesRequest {
  ownerCindyAccountHash: string;
  authRealm: 'cn' | 'global';
  controllerDeviceId: string;
  sources: PsbHubSyncSourceInput[];
}

export interface PsbHubDesiredMembership {
  sourceId: string;
  hostDeviceId: string;
  localProviderId: string;
  cindyShareId: string | null;
  personId: number;
  personName: string;
  cindyMemberId: string | null;
  memberJoinedAt: number | null;
  state: MekaHubMembershipState;
  desiredAction: 'keep' | 'pause' | 'remove' | 'need_invite';
  openModelKeys: string[];
  openWireModels: Partial<Record<MekaHubAgent, string[]>>;
  pendingPairingJobId: string | null;
}

export interface PsbHubPendingInviteJob {
  jobId: string;
  sourceId: string;
  hostDeviceId: string;
  localProviderId: string;
  targetPersonId: number;
  targetPersonName: string;
  expiresAt: number;
}

export interface PsbHubSyncSourcesResponse {
  ok: true;
  syncedAt: number;
  sources: Array<{
    sourceId: string;
    hostDeviceId: string;
    localProviderId: string;
    shareEnabled: boolean;
    adminStatus?: MekaHubAccessStatus;
    cindyShareId: string | null;
    revision: number;
  }>;
  desiredMemberships: PsbHubDesiredMembership[];
  pendingInviteJobs: PsbHubPendingInviteJob[];
}

export interface PsbHubMySourcesResponse {
  ok: true;
  sources: Array<{
    sourceId: string;
    hostDeviceId: string;
    hostDeviceName: string;
    isRemoteUpstream: boolean;
    controllerDeviceId: string;
    localProviderId: string;
    providerName: string;
    readonly customName?: string | null;
    providerKind: MekaHubProviderKind;
    cindyShareId: string | null;
    shareEnabled: boolean;
    adminStatus?: MekaHubAccessStatus;
    hostOnline: boolean;
    remoteControlReady: boolean;
    lastSeenAt: number;
    revision: number;
    models: Array<{
      modelId: string;
      modelKey: string;
      displayName: string;
      agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>>;
      globalStatus?: MekaHubAccessStatus;
      defaultAccess?: MekaHubDefaultAccess;
      sourcePresent: boolean;
      grantedUserCount?: number;
    }>;
    memberCount: number;
    syncedMemberCount: number;
    readonly quotaSummary?: MekaHubQuotaSummary | null;
  }>;
}

export interface PsbHubPendingPairingItem {
  jobId: string;
  sourceId: string;
  ownerPersonId: number;
  ownerName: string;
  hostDeviceId: string;
  hostDeviceName: string;
  localProviderId?: string;
  providerName: string;
  cindyShareId: string | null;
  inviteUrl: string;
  expiresAt: number;
}

export interface PsbHubCatalogSharedSource {
  sourceId: string;
  ownerPersonId: number;
  ownerName: string;
  hostDeviceId: string;
  hostDeviceName: string;
  localProviderId: string;
  providerName: string;
  readonly customName?: string | null;
  providerKind: MekaHubProviderKind;
  cindyShareId: string | null;
  bindMode: MekaHubBindMode;
  membershipState: MekaHubMembershipState;
  hostOnline: boolean;
  sourceStatus: MekaHubAccessStatus;
  lastError?: string | null;
  readonly quotaSummary?: MekaHubQuotaSummary | null;
  models: MekaProviderHubSharedModel[];
}

export interface PsbHubCatalogResponse {
  ok: true;
  generatedAt: number;
  assignedGroup?: MekaProviderHubAssignedGroup | null;
  sub2apiPolicy?: {
    models: MekaProviderHubSub2ApiPolicyModel[];
  };
  sharedSources: PsbHubCatalogSharedSource[];
  managedShareIds: string[];
}

export interface PsbHubReconcileReportItem {
  sourceId: string;
  personId: number;
  cindyShareId?: string | null;
  cindyMemberId?: string | null;
  memberJoinedAt?: number | null;
  state: MekaHubMembershipState;
  syncedModels: string[];
  lastError?: string | null;
}

export class MekaProviderHubPsbError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'MekaProviderHubPsbError';
    this.code = code;
    this.status = status;
  }
}

export interface PsbHubSharerQuotaReportItem {
  readonly hostDeviceId: string;
  readonly localProviderId: string;
  readonly quotaSummary: MekaHubQuotaSummary;
}

export type PsbHubSharerQuotaReportResult =
  | { readonly supported: true; readonly updated: number }
  | { readonly supported: false };

export interface PsbHubAdoptMembershipInput {
  sourceId: string;
  cindyShareId: string;
  cindyMemberId: string;
  cindyAccountHash?: string;
  authRealm?: 'cn' | 'global';
  memberJoinedAt?: number | null;
}

export type PsbHubAdoptMembershipResult =
  | { readonly supported: false }
  | {
      readonly supported: true;
      readonly sourceId: string;
      readonly membershipState: MekaHubMembershipState;
      readonly adopted: boolean;
    };

export interface PsbHubRetryMembershipConflictInput {
  sourceId: string;
  cindyAccountHash?: string;
  authRealm?: 'cn' | 'global';
}

export type PsbHubRetryMembershipConflictResult =
  | { readonly supported: false }
  | {
      readonly supported: true;
      readonly sourceId: string;
      readonly reset: boolean;
      readonly membershipState: MekaHubMembershipState;
    };

const PSB_QUOTA_UNSUPPORTED_COOLDOWN_MS = 10 * 60_000;
const PSB_ADOPT_UNSUPPORTED_COOLDOWN_MS = 10 * 60_000;
const PSB_RETRY_UNSUPPORTED_COOLDOWN_MS = 10 * 60_000;
const MAX_PSB_QUOTA_REPORT_BATCH = 100;

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readValidPsbErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return PSB_ERROR_CODE_RE.test(trimmed) ? trimmed : undefined;
}

function extractPsbErrorCode(parsed: unknown): string | undefined {
  const record = asPlainRecord(parsed);
  if (!record) return undefined;
  const nested = asPlainRecord(record.error);
  const nestedDetails = nested ? asPlainRecord(nested.details) : null;
  const topDetails = asPlainRecord(record.details);
  return (
    readValidPsbErrorCode(nestedDetails?.code)
    ?? readValidPsbErrorCode(topDetails?.code)
    ?? readValidPsbErrorCode(nested?.code)
    ?? readValidPsbErrorCode(record.code)
  );
}

function isUnsupportedHubEndpointError(error: unknown): boolean {
  return (
    error instanceof MekaProviderHubPsbError
    && (error.status === 403 || (error.status === 404 && error.code !== 'MEKA_HUB_SOURCE_NOT_FOUND'))
  );
}

export function createMekaProviderHubPsbClient(
  deps: MekaPsbModelAccessDeps,
  options?: { now?: () => number },
) {
  const now = () => options?.now?.() ?? Date.now();
  let quotaEndpointUnsupportedUntil = 0;
  let adoptEndpointUnsupportedUntil = 0;
  let retryEndpointUnsupportedUntil = 0;
  async function requestJson<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    pathWithQuery: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const scope = readMekaPsbModelScope(deps);
    if ('state' in scope) {
      throw new MekaProviderHubPsbError(scope.reason, `PSB hub unavailable (${scope.reason})`);
    }
    const url = new URL(pathWithQuery, scope.origin);
    if (url.origin !== scope.origin) {
      throw new MekaProviderHubPsbError('invalid-url', 'PSB URL origin mismatch');
    }
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), PSB_HUB_TIMEOUT_MS);
    timer.unref?.();
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutController.signal])
      : timeoutController.signal;
    try {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const response = await requestMekaPsbWithRefresh(
        deps,
        scope,
        url,
        combinedSignal,
        () => undefined,
        payload,
        undefined,
        method,
      );
      if (!response) {
        throw new MekaProviderHubPsbError('unauthorized', 'Unable to obtain PSB connection token');
      }
      const failure = mekaBearerHttpFailure(response, url);
      if (failure) {
        if (failure === 'redirect') {
          mekaCancelResponse(response);
          throw new MekaProviderHubPsbError(failure, `PSB hub request failed (${response.status})`, response.status);
        }
        let parsedErrorCode: string | undefined;
        try {
          const parsedError = await mekaReadJson(response, PSB_HUB_MAX_ERROR_BYTES);
          parsedErrorCode = extractPsbErrorCode(parsedError);
        } catch {
          mekaCancelResponse(response);
        }
        const errorCode = parsedErrorCode ?? failure;
        const message = parsedErrorCode
          ? `PSB hub request failed (${response.status}: ${parsedErrorCode})`
          : `PSB hub request failed (${response.status})`;
        throw new MekaProviderHubPsbError(errorCode, message, response.status);
      }
      const parsed = await mekaReadJson(response, PSB_HUB_MAX_JSON_BYTES);
      const unwrapped =
        parsed !== null
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && Object.hasOwn(parsed, 'data')
          ? (parsed as { data: unknown }).data
          : parsed;
      return unwrapped as T;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    syncSources(input: PsbHubSyncSourcesRequest, signal?: AbortSignal): Promise<PsbHubSyncSourcesResponse> {
      return requestJson('POST', '/api/meka/provider-hub/sources/sync', input, signal);
    },
    async getMySources(signal?: AbortSignal): Promise<PsbHubMySourcesResponse> {
      const response = await requestJson<PsbHubMySourcesResponse>(
        'GET',
        '/api/meka/provider-hub/my-sources',
        undefined,
        signal,
      );
      return {
        ...response,
        sources: (response.sources ?? []).map((source) => ({
          ...source,
          customName: normalizeMekaHubCustomName(source.customName),
          adminStatus: source.adminStatus ?? 'open',
          quotaSummary: normalizeMekaHubQuotaSummary(source.quotaSummary),
        })),
      };
    },
    toggleSourceShare(
      sourceId: string,
      shareEnabled: boolean,
      signal?: AbortSignal,
    ): Promise<{ ok: true; sourceId: string; shareEnabled: boolean; revision: number }> {
      return requestJson(
        'POST',
        `/api/meka/provider-hub/sources/${encodeURIComponent(sourceId)}/share-toggle`,
        { shareEnabled },
        signal,
      );
    },
    deleteSource(
      sourceId: string,
      signal?: AbortSignal,
    ): Promise<{ ok: true; sourceId: string; deleted: true }> {
      return requestJson(
        'DELETE',
        `/api/meka/provider-hub/sources/${encodeURIComponent(sourceId)}`,
        undefined,
        signal,
      );
    },
    submitPairingInvite(
      jobId: string,
      input: { linkId: string; inviteUrl: string; cindyShareId: string; expiresAt?: number },
      signal?: AbortSignal,
    ): Promise<{ ok: true; jobId: string; state: 'invite_issued'; expiresAt: number }> {
      return requestJson(
        'POST',
        `/api/meka/provider-hub/pairings/${encodeURIComponent(jobId)}/invite`,
        input,
        signal,
      );
    },
    revokePairingJob(
      jobId: string,
      reason?: string,
      signal?: AbortSignal,
    ): Promise<{ ok: true; jobId: string; state: 'revoked' }> {
      return requestJson(
        'POST',
        `/api/meka/provider-hub/pairings/${encodeURIComponent(jobId)}/revoke`,
        reason ? { reason } : {},
        signal,
      );
    },
    async getPendingPairings(
      query: { cindyAccountHash?: string; authRealm?: 'cn' | 'global' } = {},
      signal?: AbortSignal,
    ): Promise<{ ok: true; jobs: PsbHubPendingPairingItem[] }> {
      const params = new URLSearchParams();
      if (query.cindyAccountHash) params.set('cindyAccountHash', query.cindyAccountHash);
      if (query.authRealm) params.set('authRealm', query.authRealm);
      const qs = params.toString();
      const response = await requestJson<{ ok: true; jobs?: PsbHubPendingPairingItem[] }>(
        'GET',
        `/api/meka/provider-hub/pairings/pending${qs ? `?${qs}` : ''}`,
        undefined,
        signal,
      );
      return {
        ...response,
        jobs: (response.jobs ?? []).map((job) => {
          const rawLocalProviderId = (job as { localProviderId?: unknown }).localProviderId;
          const localProviderId =
            typeof rawLocalProviderId === 'string' && rawLocalProviderId.trim().length > 0
              ? rawLocalProviderId.trim()
              : undefined;
          if (localProviderId !== undefined) {
            return { ...job, localProviderId };
          }
          if ('localProviderId' in job) {
            const cleaned = { ...job };
            delete cleaned.localProviderId;
            return cleaned;
          }
          return job;
        }),
      };
    },
    claimPairingJob(
      jobId: string,
      input: {
        status: 'joined' | 'manual_conflict' | 'failed';
        cindyShareId?: string | null;
        cindyMemberId?: string | null;
        cindyRequestId?: string | null;
        memberJoinedAt?: number | null;
        error?: string | null;
      },
      signal?: AbortSignal,
    ): Promise<{ ok: true; jobId: string; state: string; membershipState: MekaHubMembershipState }> {
      return requestJson(
        'POST',
        `/api/meka/provider-hub/pairings/${encodeURIComponent(jobId)}/claim`,
        input,
        signal,
      );
    },
    async adoptMembership(
      input: PsbHubAdoptMembershipInput,
      signal?: AbortSignal,
    ): Promise<PsbHubAdoptMembershipResult> {
      if (now() < adoptEndpointUnsupportedUntil) {
        return { supported: false };
      }
      try {
        const response = await requestJson<{
          ok?: boolean;
          sourceId: string;
          membershipState: MekaHubMembershipState;
          adopted: boolean;
        }>(
          'POST',
          '/api/meka/provider-hub/memberships/adopt',
          input,
          signal,
        );
        return {
          supported: true,
          sourceId: response.sourceId,
          membershipState: response.membershipState,
          adopted: Boolean(response.adopted),
        };
      } catch (error) {
        if (isUnsupportedHubEndpointError(error)) {
          adoptEndpointUnsupportedUntil = now() + PSB_ADOPT_UNSUPPORTED_COOLDOWN_MS;
          return { supported: false };
        }
        throw error;
      }
    },
    async retryMembershipConflict(
      input: PsbHubRetryMembershipConflictInput,
      signal?: AbortSignal,
    ): Promise<PsbHubRetryMembershipConflictResult> {
      if (now() < retryEndpointUnsupportedUntil) {
        return { supported: false };
      }
      try {
        const response = await requestJson<{
          ok?: boolean;
          sourceId: string;
          reset: boolean;
          membershipState: MekaHubMembershipState;
        }>(
          'POST',
          '/api/meka/provider-hub/memberships/retry',
          input,
          signal,
        );
        return {
          supported: true,
          sourceId: response.sourceId,
          reset: Boolean(response.reset),
          membershipState: response.membershipState,
        };
      } catch (error) {
        if (isUnsupportedHubEndpointError(error)) {
          retryEndpointUnsupportedUntil = now() + PSB_RETRY_UNSUPPORTED_COOLDOWN_MS;
          return { supported: false };
        }
        throw error;
      }
    },
    resetCooldowns(): void {
      quotaEndpointUnsupportedUntil = 0;
      adoptEndpointUnsupportedUntil = 0;
      retryEndpointUnsupportedUntil = 0;
    },
    reportMembershipReconcile(
      reports: PsbHubReconcileReportItem[],
      signal?: AbortSignal,
    ): Promise<{ ok: true; updated: number }> {
      return requestJson(
        'POST',
        '/api/meka/provider-hub/memberships/reconcile-report',
        { reports },
        signal,
      );
    },
    async reportSharerQuota(
      items: readonly PsbHubSharerQuotaReportItem[],
      signal?: AbortSignal,
    ): Promise<PsbHubSharerQuotaReportResult> {
      if (items.length === 0) return { supported: true, updated: 0 };
      if (now() < quotaEndpointUnsupportedUntil) {
        return { supported: false };
      }
      const sources = items.flatMap((item) => {
        const sanitized = normalizeMekaHubQuotaSummary(item.quotaSummary);
        if (!sanitized) return [];
        return [{
          hostDeviceId: item.hostDeviceId,
          localProviderId: item.localProviderId,
          quotaSummary: sanitized,
        }];
      });
      if (sources.length === 0) return { supported: true, updated: 0 };
      let totalUpdated = 0;
      for (let offset = 0; offset < sources.length; offset += MAX_PSB_QUOTA_REPORT_BATCH) {
        const batch = sources.slice(offset, offset + MAX_PSB_QUOTA_REPORT_BATCH);
        try {
          const response = await requestJson<{ ok?: boolean; updated?: number }>(
            'POST',
            '/api/meka/provider-hub/sharer/quota',
            { sources: batch },
            signal,
          );
          totalUpdated += typeof response?.updated === 'number' && Number.isFinite(response.updated)
            ? response.updated
            : batch.length;
        } catch (error) {
          if (error instanceof MekaProviderHubPsbError && (error.status === 404 || error.status === 403)) {
            quotaEndpointUnsupportedUntil = now() + PSB_QUOTA_UNSUPPORTED_COOLDOWN_MS;
            return { supported: false };
          }
          throw error;
        }
      }
      return {
        supported: true,
        updated: totalUpdated,
      };
    },
    async getCatalog(
      query: { cindyAccountHash?: string; authRealm?: 'cn' | 'global'; deviceId?: string } = {},
      signal?: AbortSignal,
    ): Promise<PsbHubCatalogResponse> {
      const params = new URLSearchParams();
      if (query.cindyAccountHash) params.set('cindyAccountHash', query.cindyAccountHash);
      if (query.authRealm) params.set('authRealm', query.authRealm);
      if (query.deviceId) params.set('deviceId', query.deviceId);
      const qs = params.toString();
      const response = await requestJson<PsbHubCatalogResponse>(
        'GET',
        `/api/meka/provider-hub/catalog${qs ? `?${qs}` : ''}`,
        undefined,
        signal,
      );
      return {
        ...response,
        sharedSources: (response.sharedSources ?? []).map((source) => ({
          ...source,
          customName: normalizeMekaHubCustomName(source.customName),
          quotaSummary: normalizeMekaHubQuotaSummary(source.quotaSummary),
        })),
      };
    },
  };
}

export type MekaProviderHubPsbClient = ReturnType<typeof createMekaProviderHubPsbClient>;
