import type {
  MekaHubAccessStatus,
  MekaHubAgent,
  MekaHubBindMode,
  MekaHubDefaultAccess,
  MekaHubMembershipState,
  MekaHubModelAgentInfo,
  MekaHubProviderKind,
  MekaProviderHubAssignedGroup,
  MekaProviderHubSharedModel,
  MekaProviderHubSub2ApiPolicyModel,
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
const PSB_HUB_TIMEOUT_MS = 25_000;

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
  }>;
}

export interface PsbHubPendingPairingItem {
  jobId: string;
  sourceId: string;
  ownerPersonId: number;
  ownerName: string;
  hostDeviceId: string;
  hostDeviceName: string;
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
  providerKind: MekaHubProviderKind;
  cindyShareId: string | null;
  bindMode: MekaHubBindMode;
  membershipState: MekaHubMembershipState;
  hostOnline: boolean;
  sourceStatus: MekaHubAccessStatus;
  lastError?: string | null;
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

export function createMekaProviderHubPsbClient(deps: MekaPsbModelAccessDeps) {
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
        mekaCancelResponse(response);
        throw new MekaProviderHubPsbError(failure, `PSB hub request failed (${response.status})`, response.status);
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
          adminStatus: source.adminStatus ?? 'open',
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
    getPendingPairings(
      query: { cindyAccountHash?: string; authRealm?: 'cn' | 'global' } = {},
      signal?: AbortSignal,
    ): Promise<{ ok: true; jobs: PsbHubPendingPairingItem[] }> {
      const params = new URLSearchParams();
      if (query.cindyAccountHash) params.set('cindyAccountHash', query.cindyAccountHash);
      if (query.authRealm) params.set('authRealm', query.authRealm);
      const qs = params.toString();
      return requestJson(
        'GET',
        `/api/meka/provider-hub/pairings/pending${qs ? `?${qs}` : ''}`,
        undefined,
        signal,
      );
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
    getCatalog(
      query: { cindyAccountHash?: string; authRealm?: 'cn' | 'global'; deviceId?: string } = {},
      signal?: AbortSignal,
    ): Promise<PsbHubCatalogResponse> {
      const params = new URLSearchParams();
      if (query.cindyAccountHash) params.set('cindyAccountHash', query.cindyAccountHash);
      if (query.authRealm) params.set('authRealm', query.authRealm);
      if (query.deviceId) params.set('deviceId', query.deviceId);
      const qs = params.toString();
      return requestJson(
        'GET',
        `/api/meka/provider-hub/catalog${qs ? `?${qs}` : ''}`,
        undefined,
        signal,
      );
    },
  };
}

export type MekaProviderHubPsbClient = ReturnType<typeof createMekaProviderHubPsbClient>;
