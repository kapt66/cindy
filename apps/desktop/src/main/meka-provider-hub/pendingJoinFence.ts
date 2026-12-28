import type { ProviderShareOwned } from '@cindy/device-link';

export type MekaHubPendingInviteState = 'active' | 'link_used_unclaimed';

export const MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS = 60_000;
export const MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS = 10 * 60_000;
export const MEKA_HUB_STATE_COMPACT_TARGET_BYTES = 1_536_000;

export interface MekaHubPendingInvite {
  jobId: string;
  sourceId: string;
  hostDeviceId: string;
  localProviderId: string;
  shareId: string;
  linkId: string;
  targetPersonId: number;
  expiresAt: number;
  createdAt: number;
  state: MekaHubPendingInviteState;
}

export interface MekaHubPsbMemberPolicy {
  shareId: string;
  memberId: string;
  joinedAt: string;
  sourceId: string;
  personId: number;
  ready: boolean;
  openModelKeys: string[];
  syncedWireModels: string[];
  updatedAt: number;
}

export interface MekaProviderHubPersistedState {
  version: 1;
  hubEnabled: boolean;
  shareQuotaEnabled?: boolean;
  selectedSources: Record<string, boolean>;
  manualMemberGenerations: string[];
  pendingInvites: Record<string, MekaHubPendingInvite>;
  psbMemberPolicies: Record<string, MekaHubPsbMemberPolicy>;
}

export interface MekaProviderHubStatePort {
  read(): MekaProviderHubPersistedState | null;
  update(updater: (current: MekaProviderHubPersistedState) => MekaProviderHubPersistedState): Promise<MekaProviderHubPersistedState>;
}

export function createDefaultMekaProviderHubState(): MekaProviderHubPersistedState {
  return {
    version: 1,
    hubEnabled: false,
    shareQuotaEnabled: true,
    selectedSources: {},
    manualMemberGenerations: [],
    pendingInvites: {},
    psbMemberPolicies: {},
  };
}

export function memberGenerationKey(shareId: string, memberId: string, joinedAt: string): string {
  return `${shareId}:${memberId}:${joinedAt}`;
}

export function sourceSelectionKey(hostDeviceId: string, localProviderId: string): string {
  return `${hostDeviceId}::${localProviderId}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizePersistedMekaProviderHubState(
  raw: unknown,
  options?: { now?: number },
): MekaProviderHubPersistedState | null {
  if (!isObject(raw)) return null;
  const currentNow = options?.now ?? Date.now();
  const hubEnabled = typeof raw.hubEnabled === 'boolean' ? raw.hubEnabled : false;
  const shareQuotaEnabled = typeof raw.shareQuotaEnabled === 'boolean' ? raw.shareQuotaEnabled : true;
  const selectedSources: Record<string, boolean> = {};
  if (isObject(raw.selectedSources)) {
    for (const [key, value] of Object.entries(raw.selectedSources)) {
      if (typeof value === 'boolean') selectedSources[key] = value;
    }
  }
  const manualSet = new Set<string>();
  if (Array.isArray(raw.manualMemberGenerations)) {
    for (const item of raw.manualMemberGenerations) {
      if (typeof item === 'string' && item.length > 0) manualSet.add(item);
    }
  }
  const pendingInvites: Record<string, MekaHubPendingInvite> = {};
  if (isObject(raw.pendingInvites)) {
    for (const [key, value] of Object.entries(raw.pendingInvites)) {
      if (
        isObject(value)
        && typeof value.jobId === 'string'
        && typeof value.sourceId === 'string'
        && typeof value.hostDeviceId === 'string'
        && typeof value.localProviderId === 'string'
        && typeof value.shareId === 'string'
        && typeof value.linkId === 'string'
        && typeof value.targetPersonId === 'number'
        && typeof value.expiresAt === 'number'
        && typeof value.createdAt === 'number'
        && (value.state === 'active' || value.state === 'link_used_unclaimed')
      ) {
        if (Array.isArray(value.knownManualKeysAtIssue)) {
          for (const manualKey of value.knownManualKeysAtIssue) {
            if (typeof manualKey === 'string' && manualKey.length > 0) {
              manualSet.add(manualKey);
            }
          }
        }
        if (
          value.state === 'active'
          && value.expiresAt <= currentNow - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS
        ) {
          continue;
        }
        pendingInvites[key] = {
          jobId: value.jobId,
          sourceId: value.sourceId,
          hostDeviceId: value.hostDeviceId,
          localProviderId: value.localProviderId,
          shareId: value.shareId,
          linkId: value.linkId,
          targetPersonId: value.targetPersonId,
          expiresAt: value.expiresAt,
          createdAt: value.createdAt,
          state: value.state,
        };
      }
    }
  }
  const manualMemberGenerations = [...manualSet];
  const psbMemberPolicies: Record<string, MekaHubPsbMemberPolicy> = {};
  if (isObject(raw.psbMemberPolicies)) {
    for (const [key, value] of Object.entries(raw.psbMemberPolicies)) {
      if (
        isObject(value)
        && typeof value.shareId === 'string'
        && typeof value.memberId === 'string'
        && typeof value.joinedAt === 'string'
        && typeof value.sourceId === 'string'
        && typeof value.personId === 'number'
        && typeof value.ready === 'boolean'
        && typeof value.updatedAt === 'number'
      ) {
        psbMemberPolicies[key] = {
          shareId: value.shareId,
          memberId: value.memberId,
          joinedAt: value.joinedAt,
          sourceId: value.sourceId,
          personId: value.personId,
          ready: value.ready,
          openModelKeys: Array.isArray(value.openModelKeys)
            ? value.openModelKeys.filter((item): item is string => typeof item === 'string')
            : [],
          syncedWireModels: Array.isArray(value.syncedWireModels)
            ? value.syncedWireModels.filter((item): item is string => typeof item === 'string')
            : [],
          updatedAt: value.updatedAt,
        };
      }
    }
  }
  return {
    version: 1,
    hubEnabled,
    shareQuotaEnabled,
    selectedSources,
    manualMemberGenerations,
    pendingInvites,
    psbMemberPolicies,
  };
}

function measurePersistedStateEnvelopeBytes(state: MekaProviderHubPersistedState): number {
  return Buffer.byteLength(JSON.stringify({ state }), 'utf8');
}

export function compactMekaProviderHubState(
  state: MekaProviderHubPersistedState,
  options?: { maxBytes?: number; now?: number },
): MekaProviderHubPersistedState {
  const maxBytes = options?.maxBytes ?? MEKA_HUB_STATE_COMPACT_TARGET_BYTES;
  const currentNow = options?.now ?? Date.now();
  const manualSet = new Set<string>(state.manualMemberGenerations.filter((item) => typeof item === 'string' && item.length > 0));
  const cleanInvites: Record<string, MekaHubPendingInvite> = {};
  for (const [key, invite] of Object.entries(state.pendingInvites)) {
    const legacy = invite as MekaHubPendingInvite & { knownManualKeysAtIssue?: unknown };
    if (Array.isArray(legacy.knownManualKeysAtIssue)) {
      for (const manualKey of legacy.knownManualKeysAtIssue) {
        if (typeof manualKey === 'string' && manualKey.length > 0) {
          manualSet.add(manualKey);
        }
      }
    }
    cleanInvites[key] = {
      jobId: invite.jobId,
      sourceId: invite.sourceId,
      hostDeviceId: invite.hostDeviceId,
      localProviderId: invite.localProviderId,
      shareId: invite.shareId,
      linkId: invite.linkId,
      targetPersonId: invite.targetPersonId,
      expiresAt: invite.expiresAt,
      createdAt: invite.createdAt,
      state: invite.state,
    };
  }
  const compacted: MekaProviderHubPersistedState = {
    ...state,
    manualMemberGenerations: [...manualSet],
    pendingInvites: cleanInvites,
  };
  if (measurePersistedStateEnvelopeBytes(compacted) <= maxBytes) {
    return compacted;
  }
  const pruneBuckets: Array<Array<[string, MekaHubPendingInvite]>> = [
    Object.entries(compacted.pendingInvites)
      .filter(([, invite]) => invite.state === 'active' && invite.expiresAt <= currentNow)
      .sort((a, b) => (a[1].expiresAt - b[1].expiresAt) || (a[1].createdAt - b[1].createdAt)),
    Object.entries(compacted.pendingInvites)
      .filter(([, invite]) => invite.state === 'link_used_unclaimed' && invite.expiresAt <= currentNow)
      .sort((a, b) => (a[1].expiresAt - b[1].expiresAt) || (a[1].createdAt - b[1].createdAt)),
    Object.entries(compacted.pendingInvites)
      .filter(([, invite]) => invite.state === 'active' && invite.expiresAt > currentNow)
      .sort((a, b) => a[1].createdAt - b[1].createdAt),
  ];
  for (const bucket of pruneBuckets) {
    for (const [key] of bucket) {
      delete compacted.pendingInvites[key];
      if (measurePersistedStateEnvelopeBytes(compacted) <= maxBytes) {
        return compacted;
      }
    }
  }
  return compacted;
}

export type UsedInviteCleanupPlan =
  | { action: 'clear' }
  | { action: 'remove_single'; member: { memberId: string; joinedAt: string } }
  | { action: 'fence_conflict'; members: Array<{ memberId: string; joinedAt: string }> };

export function countDisplayPendingInvites(
  state: MekaProviderHubPersistedState | null | undefined,
  activeJobIds: ReadonlySet<string> | null,
  currentNow: number = Date.now(),
): number {
  if (!state) return 0;
  let count = 0;
  for (const invite of Object.values(state.pendingInvites)) {
    if (invite.state !== 'active') continue;
    if (invite.expiresAt <= currentNow) continue;
    if (activeJobIds !== null && !activeJobIds.has(invite.jobId)) continue;
    count += 1;
  }
  return count;
}

export function evaluatePendingJoinFence(
  state: MekaProviderHubPersistedState | null,
  shareId: string,
  memberId: string,
  joinedAt: string,
): boolean {
  if (!state) return false;
  const genKey = memberGenerationKey(shareId, memberId, joinedAt);
  const policy = Object.hasOwn(state.psbMemberPolicies, genKey)
    ? state.psbMemberPolicies[genKey]
    : undefined;
  if (policy) {
    return policy.ready === true;
  }
  const shareHasPendingOrUnclaimed = Object.values(state.pendingInvites).some(
    (invite) => invite.shareId === shareId,
  );
  if (!shareHasPendingOrUnclaimed) {
    return true;
  }
  return state.manualMemberGenerations.includes(genKey);
}

export function createPendingJoinFenceEngine(port: MekaProviderHubStatePort) {
  function isMemberAllowedByFence(shareId: string, memberId: string, joinedAt: string): boolean {
    try {
      const state = port.read();
      return evaluatePendingJoinFence(state, shareId, memberId, joinedAt) === true;
    } catch {
      return false;
    }
  }

  async function recordInviteIssued(
    invite: Omit<MekaHubPendingInvite, 'state'>,
    existingShareMembers: ReadonlyArray<{ memberId: string; joinedAt: string; status: string }> = [],
  ): Promise<void> {
    await port.update((current) => {
      const manualSet = new Set(current.manualMemberGenerations);
      const shareHasExistingPending = Object.values(current.pendingInvites).some(
        (entry) => entry.shareId === invite.shareId,
      );
      for (const member of existingShareMembers) {
        if (member.status !== 'active') continue;
        const genKey = memberGenerationKey(invite.shareId, member.memberId, member.joinedAt);
        if (Object.hasOwn(current.psbMemberPolicies, genKey)) continue;
        if (!shareHasExistingPending || manualSet.has(genKey)) {
          manualSet.add(genKey);
        }
      }
      return {
        ...current,
        manualMemberGenerations: [...manualSet],
        pendingInvites: {
          ...current.pendingInvites,
          [invite.jobId]: {
            ...invite,
            state: 'active',
          },
        },
      };
    });
  }

  async function observeOwnedShares(shares: readonly ProviderShareOwned[]): Promise<void> {
    const snapshot = port.read();
    if (!snapshot) return;
    const additions: string[] = [];
    const manualSet = new Set(snapshot.manualMemberGenerations);
    const unclaimedProviderKeys = new Set<string>();
    for (const invite of Object.values(snapshot.pendingInvites)) {
      if (invite.state === 'link_used_unclaimed') {
        unclaimedProviderKeys.add(sourceSelectionKey(invite.hostDeviceId, invite.localProviderId));
      }
    }

    for (const share of shares) {
      if (unclaimedProviderKeys.has(sourceSelectionKey(share.hostDeviceId, share.providerId))) {
        continue;
      }
      const shareInvites = Object.values(snapshot.pendingInvites).filter(
        (invite) => invite.shareId === share.shareId,
      );
      if (shareInvites.length === 0) {
        for (const member of share.members) {
          if (member.status !== 'active') continue;
          const genKey = memberGenerationKey(share.shareId, member.memberId, member.joinedAt);
          if (!Object.hasOwn(snapshot.psbMemberPolicies, genKey) && !manualSet.has(genKey)) {
            manualSet.add(genKey);
            additions.push(genKey);
          }
        }
        continue;
      }

      if (share.links === undefined) continue;
      const allActiveStillUnused = shareInvites.every(
        (invite) =>
          invite.state === 'active'
          && share.links!.some((link) => link.linkId === invite.linkId),
      );
      if (!allActiveStillUnused) continue;

      for (const member of share.members) {
        if (member.status !== 'active') continue;
        const genKey = memberGenerationKey(share.shareId, member.memberId, member.joinedAt);
        if (!Object.hasOwn(snapshot.psbMemberPolicies, genKey) && !manualSet.has(genKey)) {
          manualSet.add(genKey);
          additions.push(genKey);
        }
      }
    }

    if (additions.length === 0) return;
    await port.update((current) => ({
      ...current,
      manualMemberGenerations: [...new Set([...current.manualMemberGenerations, ...additions])],
    }));
  }

  async function markPsbMemberConfigured(input: {
    shareId: string;
    memberId: string;
    joinedAt: string;
    sourceId: string;
    personId: number;
    openModelKeys: string[];
    syncedWireModels: string[];
    preserveJobIds?: ReadonlySet<string>;
    now?: number;
  }): Promise<void> {
    const genKey = memberGenerationKey(input.shareId, input.memberId, input.joinedAt);
    await port.update((current) => {
      const nextInvites: Record<string, MekaHubPendingInvite> = {};
      for (const [jobId, invite] of Object.entries(current.pendingInvites)) {
        if (
          (invite.shareId === input.shareId || invite.sourceId === input.sourceId)
          && invite.targetPersonId === input.personId
          && !input.preserveJobIds?.has(jobId)
        ) {
          continue;
        }
        nextInvites[jobId] = invite;
      }
      const nextManual = current.manualMemberGenerations.filter((key) => key !== genKey);
      return {
        ...current,
        manualMemberGenerations: nextManual,
        pendingInvites: nextInvites,
        psbMemberPolicies: {
          ...current.psbMemberPolicies,
          [genKey]: {
            shareId: input.shareId,
            memberId: input.memberId,
            joinedAt: input.joinedAt,
            sourceId: input.sourceId,
            personId: input.personId,
            ready: true,
            openModelKeys: [...input.openModelKeys],
            syncedWireModels: [...input.syncedWireModels],
            updatedAt: input.now ?? Date.now(),
          },
        },
      };
    });
  }

  async function markPsbMemberNotReady(input: {
    shareId: string;
    memberId: string;
    joinedAt: string;
    sourceId: string;
    personId: number;
    now?: number;
  }): Promise<void> {
    const genKey = memberGenerationKey(input.shareId, input.memberId, input.joinedAt);
    await port.update((current) => ({
      ...current,
      psbMemberPolicies: {
        ...current.psbMemberPolicies,
        [genKey]: {
          shareId: input.shareId,
          memberId: input.memberId,
          joinedAt: input.joinedAt,
          sourceId: input.sourceId,
          personId: input.personId,
          ready: false,
          openModelKeys: [],
          syncedWireModels: [],
          updatedAt: input.now ?? Date.now(),
        },
      },
    }));
  }

  async function removePsbMemberPolicy(
    shareId: string,
    memberId: string,
    joinedAt?: string,
  ): Promise<void> {
    await port.update((current) => {
      const nextPolicies: Record<string, MekaHubPsbMemberPolicy> = {};
      for (const [key, policy] of Object.entries(current.psbMemberPolicies)) {
        if (
          policy.shareId === shareId
          && policy.memberId === memberId
          && (joinedAt === undefined || policy.joinedAt === joinedAt)
        ) {
          continue;
        }
        nextPolicies[key] = policy;
      }
      return {
        ...current,
        psbMemberPolicies: nextPolicies,
      };
    });
  }

  async function handleInviteRevokeResult(
    jobId: string,
    outcome: 'withdrawn' | 'expired' | 'used' | 'error',
  ): Promise<void> {
    if (outcome === 'error') return;
    await port.update((current) => {
      const existing = Object.hasOwn(current.pendingInvites, jobId)
        ? current.pendingInvites[jobId]
        : undefined;
      if (!existing) return current;
      if (outcome === 'withdrawn' || outcome === 'expired') {
        const nextInvites = { ...current.pendingInvites };
        delete nextInvites[jobId];
        return { ...current, pendingInvites: nextInvites };
      }
      return {
        ...current,
        pendingInvites: {
          ...current.pendingInvites,
          [jobId]: {
            ...existing,
            state: 'link_used_unclaimed',
          },
        },
      };
    });
  }

  function planUsedInviteCleanup(
    shareId: string,
    share: Pick<ProviderShareOwned, 'shareId' | 'members'> | undefined,
  ): UsedInviteCleanupPlan {
    const state = port.read();
    if (!state) return { action: 'fence_conflict', members: [] };
    if (!share) return { action: 'clear' };
    const manualSet = new Set(state.manualMemberGenerations);
    const unknownMembers: Array<{ memberId: string; joinedAt: string }> = [];
    for (const member of share.members) {
      if (member.status !== 'active') continue;
      const genKey = memberGenerationKey(shareId, member.memberId, member.joinedAt);
      if (manualSet.has(genKey)) continue;
      if (Object.hasOwn(state.psbMemberPolicies, genKey)) continue;
      unknownMembers.push({ memberId: member.memberId, joinedAt: member.joinedAt });
    }
    if (unknownMembers.length === 0) {
      return { action: 'clear' };
    }
    const unclaimedForShare = Object.values(state.pendingInvites).filter(
      (invite) => invite.shareId === shareId,
    );
    if (unknownMembers.length === 1 && unclaimedForShare.length === 1) {
      return { action: 'remove_single', member: unknownMembers[0]! };
    }
    return { action: 'fence_conflict', members: unknownMembers };
  }

  async function clearPendingInvite(jobId: string): Promise<void> {
    await port.update((current) => {
      if (!Object.hasOwn(current.pendingInvites, jobId)) return current;
      const nextInvites = { ...current.pendingInvites };
      delete nextInvites[jobId];
      return { ...current, pendingInvites: nextInvites };
    });
  }

  async function applyInviteCleanupBatch(input: {
    removeJobIds?: readonly string[];
    markUsedJobIds?: readonly string[];
  }): Promise<void> {
    const removeSet = new Set(input.removeJobIds ?? []);
    const markUsedSet = new Set((input.markUsedJobIds ?? []).filter((id) => !removeSet.has(id)));
    if (removeSet.size === 0 && markUsedSet.size === 0) return;
    await port.update((current) => {
      let changed = false;
      const nextInvites: Record<string, MekaHubPendingInvite> = {};
      for (const [jobId, invite] of Object.entries(current.pendingInvites)) {
        if (removeSet.has(jobId)) {
          changed = true;
          continue;
        }
        if (markUsedSet.has(jobId) && invite.state !== 'link_used_unclaimed') {
          changed = true;
          nextInvites[jobId] = { ...invite, state: 'link_used_unclaimed' };
          continue;
        }
        nextInvites[jobId] = invite;
      }
      if (!changed) return current;
      return { ...current, pendingInvites: nextInvites };
    });
  }

  return {
    isMemberAllowedByFence,
    recordInviteIssued,
    observeOwnedShares,
    markPsbMemberConfigured,
    markPsbMemberNotReady,
    removePsbMemberPolicy,
    handleInviteRevokeResult,
    planUsedInviteCleanup,
    clearPendingInvite,
    applyInviteCleanupBatch,
  };
}

export type PendingJoinFenceEngine = ReturnType<typeof createPendingJoinFenceEngine>;
