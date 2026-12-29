import type { ProviderShareReceived, ProviderShareRequestState } from '@cindy/device-link';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  mekaProviderHubDeviceKey,
  type MekaHubMembershipState,
  type MekaProviderHubAssignedGroup,
  type MekaProviderHubCatalogSnapshot,
} from '../../shared/mekaProviderHub.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { computeMekaHubAccountHash } from './eligibility.js';
import type {
  MekaProviderHubPsbClient,
  PsbHubCatalogResponse,
  PsbHubPendingPairingItem,
} from './psbClient.js';

export interface ConsumerEngineDeps {
  psb: MekaProviderHubPsbClient;
  getAuthScope(): { dataOwnerId: string; authRealm: 'cn' | 'global'; deviceId: string | null } | null;
  sendSilentShareRequest(link: string): Promise<ProviderShareRequestState>;
  getReceivedShares(): readonly ProviderShareReceived[];
  refreshReceivedShares(reason: string): Promise<void>;
  isReceivedSharesConfirmed?(): boolean;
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

function findMatchingReceivedShare(
  shares: readonly ProviderShareReceived[],
  target: { cindyShareId?: string | null; hostDeviceId?: string; localProviderId?: string },
): ProviderShareReceived | undefined {
  const shareId = typeof target.cindyShareId === 'string' ? target.cindyShareId.trim() : '';
  if (shareId) {
    return shares.find((item) => item.shareId === shareId);
  }
  if (target.hostDeviceId && target.localProviderId) {
    return shares.find(
      (item) => item.hostDeviceId === target.hostDeviceId && item.providerId === target.localProviderId,
    );
  }
  return undefined;
}

function readErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

const MISSING_SYNCED_SHARE_REFRESH_COOLDOWN_MS = 30_000;
const PRE_ADOPT_REFRESH_COOLDOWN_MS = 60_000;
const SOURCE_ADOPT_COOLDOWN_MS = 5 * 60_000;
const SOURCE_RETRY_COOLDOWN_MS = 5 * 60_000;
const ELIGIBLE_ADOPT_MEMBERSHIP_STATES = new Set<MekaHubMembershipState>([
  'unpaired',
  'need_invite',
  'invite_issued',
  'guest_joined',
  'manual_conflict',
  'removed',
]);
const CLEAR_LAST_ADOPTED_STATES = new Set<MekaHubMembershipState>([
  'unpaired',
  'need_invite',
  'invite_issued',
  'manual_conflict',
  'removed',
  'synced',
]);

export function createMekaProviderHubConsumerEngine(deps: ConsumerEngineDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const isReceivedSharesConfirmed = () => deps.isReceivedSharesConfirmed?.() ?? false;
  let sessionGeneration = 0;
  let snapshot: MekaProviderHubCatalogSnapshot = createEmptyMekaProviderHubCatalogSnapshot();
  let lastSerialized = JSON.stringify(snapshot);
  let inflight: Promise<MekaProviderHubCatalogSnapshot> | null = null;
  let lastMissingShareRefreshAt = -Infinity;
  let lastPreAdoptRefreshAt = -Infinity;
  const claimingJobs = new Set<string>();
  const adoptCooldownBySource = new Map<string, number>();
  const retryCooldownBySource = new Map<string, number>();
  const lastAdoptedKeyBySource = new Map<string, string>();

  function isCurrentGen(gen: number): boolean {
    return gen === sessionGeneration;
  }

  function buildCatalogSnapshot(catalog: PsbHubCatalogResponse): MekaProviderHubCatalogSnapshot {
    return {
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
  }

  function publish(next: MekaProviderHubCatalogSnapshot, expectedGen?: number): void {
    if (expectedGen !== undefined && expectedGen !== sessionGeneration) return;
    snapshot = next;
    const serialized = JSON.stringify(next);
    if (serialized !== lastSerialized) {
      lastSerialized = serialized;
      deps.onCatalogChanged?.(next);
    }
  }

  async function processPendingPairing(job: PsbHubPendingPairingItem, gen: number): Promise<boolean> {
    if (!isCurrentGen(gen) || claimingJobs.has(job.jobId)) return false;
    claimingJobs.add(job.jobId);
    try {
      const preMatched = findMatchingReceivedShare(deps.getReceivedShares(), job);
      if (preMatched?.memberId) {
        await deps.refreshReceivedShares('psb-hub-adopt-verify').catch(() => undefined);
        if (!isCurrentGen(gen)) return false;
        const verified = findMatchingReceivedShare(deps.getReceivedShares(), job);
        if (verified?.memberId) {
          try {
            await deps.psb.claimPairingJob(job.jobId, {
              status: 'joined',
              cindyShareId: verified.shareId,
              cindyMemberId: verified.memberId,
              cindyRequestId: null,
              memberJoinedAt: now(),
            });
            return true;
          } catch (claimError) {
            if (!isCurrentGen(gen)) return false;
            deps.warn?.('Failed to claim pre-matched PSB provider share adoption', {
              jobId: job.jobId,
              sourceId: job.sourceId,
              error: claimError instanceof Error ? claimError.message : String(claimError),
            });
            return false;
          }
        }
      }

      if (!isCurrentGen(gen)) return false;
      const state = await deps.sendSilentShareRequest(job.inviteUrl);
      if (!isCurrentGen(gen)) return false;
      if (state.status === 'approved') {
        await deps.refreshReceivedShares('psb-hub-join').catch(() => undefined);
        if (!isCurrentGen(gen)) return false;
        const receivedShares = deps.getReceivedShares();
        const matched =
          findMatchingReceivedShare(receivedShares, job)
          ?? (!job.cindyShareId && !job.localProviderId
            ? receivedShares.find((item) => item.providerLabel === job.providerName)
            : undefined);
        await deps.psb.claimPairingJob(job.jobId, {
          status: 'joined',
          cindyShareId: matched?.shareId ?? state.shareId ?? job.cindyShareId,
          cindyMemberId: matched?.memberId ?? state.memberId ?? null,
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
      if (!isCurrentGen(gen)) return false;
      if (isAlreadyMemberError(error)) {
        let refreshedOk = true;
        await deps.refreshReceivedShares('psb-hub-already-member').catch(() => {
          refreshedOk = false;
        });
        if (!isCurrentGen(gen)) return false;
        const matched = findMatchingReceivedShare(deps.getReceivedShares(), job);
        if (matched?.memberId) {
          try {
            await deps.psb.claimPairingJob(job.jobId, {
              status: 'joined',
              cindyShareId: matched.shareId,
              cindyMemberId: matched.memberId,
              cindyRequestId: null,
              memberJoinedAt: now(),
            });
            return true;
          } catch (claimError) {
            if (!isCurrentGen(gen)) return false;
            deps.warn?.('Failed to claim in-place PSB provider share adoption', {
              jobId: job.jobId,
              sourceId: job.sourceId,
              error: claimError instanceof Error ? claimError.message : String(claimError),
            });
            return false;
          }
        }
        const confirmed = refreshedOk && (deps.isReceivedSharesConfirmed ? deps.isReceivedSharesConfirmed() : true);
        if (!confirmed) {
          deps.warn?.('Skipping manual_conflict claim because received shares refresh is unconfirmed', {
            jobId: job.jobId,
            sourceId: job.sourceId,
          });
          return false;
        }
        await deps.psb.claimPairingJob(job.jobId, {
          status: 'manual_conflict',
          cindyShareId: job.cindyShareId,
          error: 'PROVIDER_SHARE_ALREADY_MEMBER_NOT_IN_RECEIVED_LIST',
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
      if (isCurrentGen(gen)) {
        claimingJobs.delete(job.jobId);
      }
    }
  }

  async function runRefresh(gen: number): Promise<MekaProviderHubCatalogSnapshot> {
    if (!isCurrentGen(gen)) return snapshot;
    const scope = deps.getAuthScope();
    if (!scope) {
      const empty = createEmptyMekaProviderHubCatalogSnapshot();
      publish(empty, gen);
      return empty;
    }
    const accountHash = computeMekaHubAccountHash(scope.authRealm, scope.dataOwnerId);
    try {
      const pending = await deps.psb.getPendingPairings({
        cindyAccountHash: accountHash,
        authRealm: scope.authRealm,
      });
      if (!isCurrentGen(gen)) return snapshot;
      for (const job of pending.jobs) {
        if (!isCurrentGen(gen)) return snapshot;
        if (job.expiresAt <= now()) continue;
        await processPendingPairing(job, gen);
      }
    } catch (error) {
      if (!isCurrentGen(gen)) return snapshot;
      deps.warn?.('Failed to poll pending PSB pairings', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (!isCurrentGen(gen)) return snapshot;
    try {
      const catalog = await deps.psb.getCatalog({
        cindyAccountHash: accountHash,
        authRealm: scope.authRealm,
        ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
      });
      if (!isCurrentGen(gen)) return snapshot;
      let next = buildCatalogSnapshot(catalog);
      publish(next, gen);

      for (const source of next.sharedSources) {
        if (CLEAR_LAST_ADOPTED_STATES.has(source.membershipState)) {
          lastAdoptedKeyBySource.delete(source.sourceId);
        }
      }

      const eligibleCandidates = next.sharedSources.filter(
        (source) =>
          source.bindMode === 'share'
          && source.sourceStatus !== 'closed'
          && source.models.some((m) => m.effectiveStatus === 'open')
          && ELIGIBLE_ADOPT_MEMBERSHIP_STATES.has(source.membershipState),
      );

      if (eligibleCandidates.length > 0) {
        const currentNow = now();
        const initialShares = deps.getReceivedShares();
        const isConfirmed = isReceivedSharesConfirmed();
        const needsPreAdoptRefresh = eligibleCandidates.some((source) => {
          const matched = findMatchingReceivedShare(initialShares, source);
          if (matched?.memberId && source.cindyShareId) {
            const adoptKey = `${matched.shareId}:${matched.memberId}`;
            if (
              source.membershipState === 'guest_joined'
              && lastAdoptedKeyBySource.get(source.sourceId) === adoptKey
            ) {
              return false;
            }
            return (adoptCooldownBySource.get(source.sourceId) ?? 0) <= currentNow;
          }
          if (isConfirmed) return false;
          const canAdoptAfterRefresh =
            Boolean(source.cindyShareId)
            && (adoptCooldownBySource.get(source.sourceId) ?? 0) <= currentNow;
          const canRetryAfterRefresh =
            source.membershipState === 'manual_conflict'
            && source.lastError !== 'ambiguous_unknown_members'
            && (retryCooldownBySource.get(source.sourceId) ?? 0) <= currentNow;
          return canAdoptAfterRefresh || canRetryAfterRefresh;
        });

        if (needsPreAdoptRefresh && currentNow - lastPreAdoptRefreshAt >= PRE_ADOPT_REFRESH_COOLDOWN_MS) {
          lastPreAdoptRefreshAt = currentNow;
          await deps.refreshReceivedShares('psb-hub-pre-adopt').catch(() => undefined);
          if (!isCurrentGen(gen)) return snapshot;
        }

        const receivedShares = deps.getReceivedShares();
        const confirmedAfterRefresh = isReceivedSharesConfirmed();
        let adoptSupported = true;
        let retrySupported = true;
        let catalogNeedsReload = false;

        for (const source of eligibleCandidates) {
          if (!isCurrentGen(gen)) return snapshot;
          const matched = findMatchingReceivedShare(receivedShares, source);
          if (matched?.memberId && source.cindyShareId) {
            if (!adoptSupported) continue;
            const adoptKey = `${matched.shareId}:${matched.memberId}`;
            if (
              source.membershipState === 'guest_joined'
              && lastAdoptedKeyBySource.get(source.sourceId) === adoptKey
            ) {
              continue;
            }
            const loopNow = now();
            if ((adoptCooldownBySource.get(source.sourceId) ?? 0) > loopNow) {
              continue;
            }
            try {
              const res = await deps.psb.adoptMembership({
                sourceId: source.sourceId,
                cindyShareId: matched.shareId,
                cindyMemberId: matched.memberId,
                cindyAccountHash: accountHash,
                authRealm: scope.authRealm,
              });
              if (!isCurrentGen(gen)) return snapshot;
              if (!res.supported) {
                adoptSupported = false;
                continue;
              }
              lastAdoptedKeyBySource.set(source.sourceId, adoptKey);
              if (res.adopted) {
                catalogNeedsReload = true;
              }
            } catch (error) {
              if (!isCurrentGen(gen)) return snapshot;
              const code = readErrorCode(error);
              deps.warn?.('Failed to adopt existing received share for PSB hub source', {
                sourceId: source.sourceId,
                ...(code ? { code } : {}),
                error: error instanceof Error ? error.message : String(error),
              });
              adoptCooldownBySource.set(source.sourceId, now() + SOURCE_ADOPT_COOLDOWN_MS);
            }
          } else if (source.membershipState === 'manual_conflict') {
            if (!retrySupported) continue;
            if (source.lastError === 'ambiguous_unknown_members') continue;
            if (!confirmedAfterRefresh) continue;
            const loopNow = now();
            if ((retryCooldownBySource.get(source.sourceId) ?? 0) > loopNow) {
              continue;
            }
            retryCooldownBySource.set(source.sourceId, loopNow + SOURCE_RETRY_COOLDOWN_MS);
            try {
              const res = await deps.psb.retryMembershipConflict({
                sourceId: source.sourceId,
                cindyAccountHash: accountHash,
                authRealm: scope.authRealm,
              });
              if (!isCurrentGen(gen)) return snapshot;
              if (!res.supported) {
                retrySupported = false;
                continue;
              }
              if (res.reset) {
                catalogNeedsReload = true;
              }
            } catch (error) {
              if (!isCurrentGen(gen)) return snapshot;
              const code = readErrorCode(error);
              deps.warn?.('Failed to retry manual_conflict for PSB hub source', {
                sourceId: source.sourceId,
                ...(code ? { code } : {}),
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }

        if (catalogNeedsReload) {
          if (!isCurrentGen(gen)) return snapshot;
          try {
            const reloadedCatalog = await deps.psb.getCatalog({
              cindyAccountHash: accountHash,
              authRealm: scope.authRealm,
              ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
            });
            if (!isCurrentGen(gen)) return snapshot;
            next = buildCatalogSnapshot(reloadedCatalog);
            publish(next, gen);
            for (const source of next.sharedSources) {
              if (CLEAR_LAST_ADOPTED_STATES.has(source.membershipState)) {
                lastAdoptedKeyBySource.delete(source.sourceId);
              }
            }
          } catch (error) {
            if (!isCurrentGen(gen)) return snapshot;
            deps.warn?.('Failed to reload PSB catalog after membership adoption or conflict retry', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }

      if (!isCurrentGen(gen)) return snapshot;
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
      return isCurrentGen(gen) ? next : snapshot;
    } catch (error) {
      if (!isCurrentGen(gen)) return snapshot;
      const message = error instanceof Error ? error.message : String(error);
      const next: MekaProviderHubCatalogSnapshot = {
        ...snapshot,
        status: 'error',
        error: message,
        assignedGroup: snapshot.assignedGroup ?? null,
      };
      publish(next, gen);
      return next;
    }
  }

  function refresh(): Promise<MekaProviderHubCatalogSnapshot> {
    if (inflight) return inflight;
    const gen = sessionGeneration;
    const run = runRefresh(gen).finally(() => {
      if (inflight === run) {
        inflight = null;
      }
    });
    inflight = run;
    return run;
  }

  function clear(): void {
    sessionGeneration += 1;
    inflight = null;
    claimingJobs.clear();
    adoptCooldownBySource.clear();
    retryCooldownBySource.clear();
    lastAdoptedKeyBySource.clear();
    lastMissingShareRefreshAt = -Infinity;
    lastPreAdoptRefreshAt = -Infinity;
    deps.psb.resetCooldowns?.();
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
