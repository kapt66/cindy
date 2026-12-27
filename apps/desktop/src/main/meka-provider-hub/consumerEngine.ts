import type { ProviderShareReceived, ProviderShareRequestState } from '@cindy/device-link';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  mekaProviderHubDeviceKey,
  type MekaProviderHubAssignedGroup,
  type MekaProviderHubCatalogSnapshot,
} from '../../shared/mekaProviderHub.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { computeMekaHubAccountHash } from './eligibility.js';
import type { MekaProviderHubPsbClient, PsbHubPendingPairingItem } from './psbClient.js';

export interface ConsumerEngineDeps {
  psb: MekaProviderHubPsbClient;
  getAuthScope(): { dataOwnerId: string; authRealm: 'cn' | 'global'; deviceId: string | null } | null;
  sendSilentShareRequest(link: string): Promise<ProviderShareRequestState>;
  getReceivedShares(): readonly ProviderShareReceived[];
  refreshReceivedShares(reason: string): Promise<void>;
  onCatalogChanged?(snapshot: MekaProviderHubCatalogSnapshot): void;
  now?(): number;
  warn?(message: string, meta?: Record<string, unknown>): void;
}

function normalizeAssignedGroup(raw: unknown): MekaProviderHubAssignedGroup | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const groupId = typeof record.groupId === 'string' ? record.groupId.trim() : '';
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  const status = record.status === 'open' || record.status === 'paused' ? record.status : null;
  if (!groupId || !name || !status) return null;
  return { groupId, name, status };
}

function isAlreadyMemberError(error: unknown): boolean {
  if (isIpcError(error) && error.code === 'PROVIDER_SHARE_ALREADY_MEMBER') return true;
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };
    if (record.code === 'PROVIDER_SHARE_ALREADY_MEMBER') return true;
    if (
      (record.status === 409 || record.statusCode === 409)
      && typeof record.message === 'string'
      && record.message.includes('PROVIDER_SHARE_ALREADY_MEMBER')
    ) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('PROVIDER_SHARE_ALREADY_MEMBER');
}

const MISSING_SYNCED_SHARE_REFRESH_COOLDOWN_MS = 30_000;

export function createMekaProviderHubConsumerEngine(deps: ConsumerEngineDeps) {
  const now = () => deps.now?.() ?? Date.now();
  let snapshot: MekaProviderHubCatalogSnapshot = createEmptyMekaProviderHubCatalogSnapshot();
  let lastSerialized = JSON.stringify(snapshot);
  let inflight: Promise<MekaProviderHubCatalogSnapshot> | null = null;
  let lastMissingShareRefreshAt = -Infinity;
  const claimingJobs = new Set<string>();

  function publish(next: MekaProviderHubCatalogSnapshot): void {
    snapshot = next;
    const serialized = JSON.stringify(next);
    if (serialized !== lastSerialized) {
      lastSerialized = serialized;
      deps.onCatalogChanged?.(next);
    }
  }

  async function processPendingPairing(job: PsbHubPendingPairingItem): Promise<boolean> {
    if (claimingJobs.has(job.jobId)) return false;
    claimingJobs.add(job.jobId);
    try {
      const state = await deps.sendSilentShareRequest(job.inviteUrl);
      if (state.status === 'approved') {
        await deps.refreshReceivedShares('psb-hub-join').catch(() => undefined);
        const matched = deps.getReceivedShares().find(
          (item) => (job.cindyShareId ? item.shareId === job.cindyShareId : item.providerLabel === job.providerName),
        );
        await deps.psb.claimPairingJob(job.jobId, {
          status: 'joined',
          cindyShareId: matched?.shareId ?? job.cindyShareId,
          cindyMemberId: matched?.memberId ?? null,
          cindyRequestId: state.requestId ?? null,
          memberJoinedAt: now(),
        });
        return true;
      }
      if (state.status === 'rejected' || state.status === 'expired' || state.status === 'withdrawn') {
        await deps.psb.claimPairingJob(job.jobId, {
          status: 'failed',
          cindyRequestId: state.requestId ?? null,
          error: `share_request_${state.status}`,
        });
      }
      return false;
    } catch (error) {
      if (isAlreadyMemberError(error)) {
        await deps.psb.claimPairingJob(job.jobId, {
          status: 'manual_conflict',
          cindyShareId: job.cindyShareId,
          error: 'PROVIDER_SHARE_ALREADY_MEMBER',
        }).catch(() => undefined);
        return true;
      }
      deps.warn?.('Silent PSB provider share join failed', {
        jobId: job.jobId,
        error: error instanceof Error ? error.message : String(error),
      });
      await deps.psb.claimPairingJob(job.jobId, {
        status: 'failed',
        error: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
      }).catch(() => undefined);
      return false;
    } finally {
      claimingJobs.delete(job.jobId);
    }
  }

  async function runRefresh(): Promise<MekaProviderHubCatalogSnapshot> {
    const scope = deps.getAuthScope();
    if (!scope) {
      const empty = createEmptyMekaProviderHubCatalogSnapshot();
      publish(empty);
      return empty;
    }
    const accountHash = computeMekaHubAccountHash(scope.authRealm, scope.dataOwnerId);
    try {
      const pending = await deps.psb.getPendingPairings({
        cindyAccountHash: accountHash,
        authRealm: scope.authRealm,
      });
      for (const job of pending.jobs) {
        if (job.expiresAt <= now()) continue;
        await processPendingPairing(job);
      }
    } catch (error) {
      deps.warn?.('Failed to poll pending PSB pairings', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    try {
      const catalog = await deps.psb.getCatalog({
        cindyAccountHash: accountHash,
        authRealm: scope.authRealm,
        ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
      });
      const next: MekaProviderHubCatalogSnapshot = {
        status: 'ready',
        fetchedAt: catalog.generatedAt || now(),
        error: null,
        assignedGroup: normalizeAssignedGroup(catalog.assignedGroup),
        sub2apiPolicy: {
          models: catalog.sub2apiPolicy?.models ?? [],
        },
        sharedSources: (catalog.sharedSources ?? []).map((source) => ({
          ...source,
          deviceKey: mekaProviderHubDeviceKey(source.bindMode, source.cindyShareId, source.hostDeviceId),
        })),
        managedShareIds: [...new Set(catalog.managedShareIds ?? [])],
      };
      publish(next);
      const receivedShareIds = new Set(deps.getReceivedShares().map((item) => item.shareId));
      const hasMissingSyncedShare = next.sharedSources.some(
        (source) =>
          source.bindMode === 'share' &&
          source.membershipState === 'synced' &&
          Boolean(source.cindyShareId) &&
          !receivedShareIds.has(source.cindyShareId!),
      );
      if (
        hasMissingSyncedShare &&
        now() - lastMissingShareRefreshAt >= MISSING_SYNCED_SHARE_REFRESH_COOLDOWN_MS
      ) {
        lastMissingShareRefreshAt = now();
        await deps.refreshReceivedShares('psb-hub-synced-missing').catch(() => undefined);
      }
      return next;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const next: MekaProviderHubCatalogSnapshot = {
        ...snapshot,
        status: 'error',
        error: message,
        assignedGroup: snapshot.assignedGroup ?? null,
      };
      publish(next);
      return next;
    }
  }

  function refresh(): Promise<MekaProviderHubCatalogSnapshot> {
    if (inflight) return inflight;
    inflight = runRefresh().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  function clear(): void {
    claimingJobs.clear();
    lastMissingShareRefreshAt = -Infinity;
    publish(createEmptyMekaProviderHubCatalogSnapshot());
  }

  return {
    getCatalog: (): MekaProviderHubCatalogSnapshot => snapshot,
    hasReadyCatalog: (): boolean => snapshot.status === 'ready',
    refresh,
    clear,
  };
}

export type MekaProviderHubConsumerEngine = ReturnType<typeof createMekaProviderHubConsumerEngine>;
