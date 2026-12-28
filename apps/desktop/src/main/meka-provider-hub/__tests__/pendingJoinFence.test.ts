import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ProviderShareOwned } from '@cindy/device-link';
import {
  compactMekaProviderHubState,
  createDefaultMekaProviderHubState,
  createPendingJoinFenceEngine,
  evaluatePendingJoinFence,
  MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS,
  memberGenerationKey,
  normalizePersistedMekaProviderHubState,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
} from '../pendingJoinFence.js';
import {
  isProviderShareMemberReady,
  setProviderShareMemberReadyFence,
} from '../../device-link/providerShareMemberReady.js';

const usageStoreMocks = vi.hoisted(() => ({
  getProviderShareUsageStore: vi.fn(),
  getDeviceId: vi.fn(() => 'dev-local'),
  providerShareOwnerKey: vi.fn(() => 'owner-1'),
  persistedState: null as MekaProviderHubPersistedState | null,
}));

vi.mock('../../device-link/providerShareUsageStore.js', () => ({
  getProviderShareUsageStore: usageStoreMocks.getProviderShareUsageStore,
}));
vi.mock('../../authManager.js', () => ({
  getDeviceId: usageStoreMocks.getDeviceId,
}));
vi.mock('../../device-link/providerShareApi.js', () => ({
  providerShareOwnerKey: usageStoreMocks.providerShareOwnerKey,
}));
vi.mock('../stateStore.js', () => ({
  desktopMekaProviderHubStateStore: {
    read: () => usageStoreMocks.persistedState,
    update: vi.fn(),
  },
}));

function memoryStatePort(initial: MekaProviderHubPersistedState | null = createDefaultMekaProviderHubState()): {
  port: MekaProviderHubStatePort;
  getState: () => MekaProviderHubPersistedState | null;
  setState: (next: MekaProviderHubPersistedState | null) => void;
} {
  let state = initial ? structuredClone(initial) : null;
  return {
    port: {
      read: () => (state ? structuredClone(state) : null),
      async update(updater) {
        if (!state) throw new Error('unreadable');
        state = structuredClone(updater(structuredClone(state)));
        return structuredClone(state);
      },
    },
    getState: () => state,
    setState: (next) => {
      state = next ? structuredClone(next) : null;
    },
  };
}

function ownedShare(overrides: Partial<ProviderShareOwned> = {}): ProviderShareOwned {
  return {
    shareId: 'sh-1',
    providerId: 'anthropic',
    providerLabel: 'Anthropic',
    hostDeviceId: 'dev-local',
    createdAt: '2026-01-01T00:00:00.000Z',
    members: [],
    requests: [],
    links: [],
    ...overrides,
  };
}

describe('Pending-Join Fence & fail-closed isProviderShareMemberReady', () => {
  beforeEach(() => {
    usageStoreMocks.persistedState = createDefaultMekaProviderHubState();
    setProviderShareMemberReadyFence(null);
    usageStoreMocks.getDeviceId.mockReturnValue('dev-local');
    usageStoreMocks.getProviderShareUsageStore.mockReturnValue({
      memberGenerationReady: vi.fn(() => true),
    });
  });

  it('evaluates persisted fence on cold start before lifecycle registration without blocking manual friends', () => {
    usageStoreMocks.persistedState = {
      ...createDefaultMekaProviderHubState(),
      manualMemberGenerations: [memberGenerationKey('sh-1', 'manual-friend', 'g-manual')],
      pendingInvites: {
        mhp_cold: {
          jobId: 'mhp_cold',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '9'.repeat(64),
          targetPersonId: 7,
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now(),
          state: 'link_used_unclaimed',
        },
      },
      psbMemberPolicies: {
        [memberGenerationKey('sh-2', 'psb-not-ready', 'g-psb')]: {
          shareId: 'sh-2',
          memberId: 'psb-not-ready',
          joinedAt: 'g-psb',
          sourceId: 'mhs_2',
          personId: 8,
          ready: false,
          openModelKeys: [],
          syncedWireModels: [],
          updatedAt: Date.now(),
        },
      },
    };

    expect(isProviderShareMemberReady('sh-1', 'unknown-guest', 'g-new')).toBe(false);
    expect(isProviderShareMemberReady('sh-2', 'psb-not-ready', 'g-psb')).toBe(false);
    expect(isProviderShareMemberReady('sh-1', 'manual-friend', 'g-manual')).toBe(true);
    expect(isProviderShareMemberReady('sh-clean', 'manual-other', 'g-clean')).toBe(true);

    usageStoreMocks.persistedState = null;
    expect(isProviderShareMemberReady('sh-clean', 'manual-other', 'g-clean')).toBe(false);
  });

  it('fails closed when usage store is missing, returns non-true, or fence denies', () => {
    usageStoreMocks.getProviderShareUsageStore.mockReturnValue(null);
    expect(isProviderShareMemberReady('sh-1', 'm1', 'g1')).toBe(false);

    usageStoreMocks.getProviderShareUsageStore.mockReturnValue({
      memberGenerationReady: vi.fn(() => undefined),
    });
    expect(isProviderShareMemberReady('sh-1', 'm1', 'g1')).toBe(false);

    usageStoreMocks.getProviderShareUsageStore.mockReturnValue({
      memberGenerationReady: vi.fn(() => true),
    });
    setProviderShareMemberReadyFence(() => false);
    expect(isProviderShareMemberReady('sh-1', 'm1', 'g1')).toBe(false);

    setProviderShareMemberReadyFence(() => true);
    expect(isProviderShareMemberReady('sh-1', 'm1', 'g1')).toBe(true);
  });

  it('fails closed when persisted fence state is unreadable', () => {
    const { port } = memoryStatePort(null);
    const fence = createPendingJoinFenceEngine(port);
    expect(fence.isMemberAllowedByFence('sh-1', 'm1', 'g1')).toBe(false);
    expect(evaluatePendingJoinFence(null, 'sh-1', 'm1', 'g1')).toBe(false);
  });

  it('keys manual and PSB policies by shareId:memberId:joinedAt so re-entry with new joinedAt stays fenced', async () => {
    const { port } = memoryStatePort();
    const fence = createPendingJoinFenceEngine(port);

    await fence.markPsbMemberConfigured({
      shareId: 'sh-1',
      memberId: 'm1',
      joinedAt: '2026-01-01T00:00:00.000Z',
      sourceId: 'mhs_1',
      personId: 10,
      openModelKeys: ['claude-sonnet-4'],
      syncedWireModels: ['claude-sonnet-4'],
    });
    expect(fence.isMemberAllowedByFence('sh-1', 'm1', '2026-01-01T00:00:00.000Z')).toBe(true);

    await fence.recordInviteIssued(
      {
        jobId: 'mhp_1',
        sourceId: 'mhs_1',
        hostDeviceId: 'dev-local',
        localProviderId: 'anthropic',
        shareId: 'sh-1',
        linkId: 'a'.repeat(64),
        targetPersonId: 11,
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now(),
      },
      [{ memberId: 'manual-1', joinedAt: '2025-12-01T00:00:00.000Z', status: 'active' }],
    );

    expect(fence.isMemberAllowedByFence('sh-1', 'manual-1', '2025-12-01T00:00:00.000Z')).toBe(true);
    expect(fence.isMemberAllowedByFence('sh-1', 'm1', '2026-01-02T00:00:00.000Z')).toBe(false);
    expect(fence.isMemberAllowedByFence('sh-1', 'manual-1', '2026-01-02T00:00:00.000Z')).toBe(false);
  });

  it('respects preserveJobIds in markPsbMemberConfigured while clearing other invites for the same share and person', async () => {
    const { port, getState } = memoryStatePort({
      ...createDefaultMekaProviderHubState(),
      manualMemberGenerations: [memberGenerationKey('sh-1', 'manual-1', '2025-12-01T00:00:00.000Z')],
      pendingInvites: {
        mhp_preserve: {
          jobId: 'mhp_preserve',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '1'.repeat(64),
          targetPersonId: 42,
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now(),
          state: 'link_used_unclaimed',
        },
        mhp_clear: {
          jobId: 'mhp_clear',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '2'.repeat(64),
          targetPersonId: 42,
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now(),
          state: 'active',
        },
        mhp_other_person: {
          jobId: 'mhp_other_person',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '3'.repeat(64),
          targetPersonId: 99,
          expiresAt: Date.now() + 60_000,
          createdAt: Date.now(),
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);

    await fence.markPsbMemberConfigured({
      shareId: 'sh-1',
      memberId: 'manual-1',
      joinedAt: '2025-12-01T00:00:00.000Z',
      sourceId: 'mhs_1',
      personId: 42,
      openModelKeys: ['claude-sonnet-4'],
      syncedWireModels: ['claude-sonnet-4'],
      preserveJobIds: new Set(['mhp_preserve']),
    });

    const state = getState()!;
    expect(state.pendingInvites['mhp_preserve']?.state).toBe('link_used_unclaimed');
    expect(state.pendingInvites['mhp_clear']).toBeUndefined();
    expect(state.pendingInvites['mhp_other_person']?.state).toBe('active');
    expect(state.manualMemberGenerations).not.toContain(memberGenerationKey('sh-1', 'manual-1', '2025-12-01T00:00:00.000Z'));
    expect(state.psbMemberPolicies[memberGenerationKey('sh-1', 'manual-1', '2025-12-01T00:00:00.000Z')]?.ready).toBe(true);
  });

  it('classifies concurrent manual join into manualMemberGenerations only when L_psb is still in share.links', async () => {
    const { port, getState } = memoryStatePort();
    const fence = createPendingJoinFenceEngine(port);
    const linkId = 'b'.repeat(64);

    await fence.recordInviteIssued({
      jobId: 'mhp_2',
      sourceId: 'mhs_1',
      hostDeviceId: 'dev-local',
      localProviderId: 'anthropic',
      shareId: 'sh-1',
      linkId,
      targetPersonId: 20,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });

    await fence.observeOwnedShares([
      ownedShare({
        links: undefined,
        members: [{ memberId: 'm-unknown', displayName: 'Unknown', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-1' }],
      }),
    ]);
    expect(fence.isMemberAllowedByFence('sh-1', 'm-unknown', 'g-1')).toBe(false);

    await fence.observeOwnedShares([
      ownedShare({
        links: [{ linkId, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }],
        members: [{ memberId: 'm-friend', displayName: 'Friend', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-2' }],
      }),
    ]);
    expect(getState()?.manualMemberGenerations).toContain(memberGenerationKey('sh-1', 'm-friend', 'g-2'));
    expect(fence.isMemberAllowedByFence('sh-1', 'm-friend', 'g-2')).toBe(true);
  });

  it('persists fence on PROVIDER_SHARE_LINK_USED, releases on withdrawn/expired, and handles single vs multi unknown members safely', async () => {
    const { port, getState } = memoryStatePort();
    const fence = createPendingJoinFenceEngine(port);

    await fence.recordInviteIssued({
      jobId: 'mhp_3',
      sourceId: 'mhs_1',
      hostDeviceId: 'dev-local',
      localProviderId: 'anthropic',
      shareId: 'sh-1',
      linkId: 'c'.repeat(64),
      targetPersonId: 30,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });

    await fence.handleInviteRevokeResult('mhp_3', 'used');
    expect(getState()?.pendingInvites['mhp_3']?.state).toBe('link_used_unclaimed');

    const restartedFence = createPendingJoinFenceEngine(port);
    expect(restartedFence.isMemberAllowedByFence('sh-1', 'm-new', 'g-new')).toBe(false);

    const singlePlan = restartedFence.planUsedInviteCleanup(
      'sh-1',
      ownedShare({
        members: [{ memberId: 'm-new', displayName: 'New', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-new' }],
      }),
    );
    expect(singlePlan).toEqual({
      action: 'remove_single',
      member: { memberId: 'm-new', joinedAt: 'g-new' },
    });

    const multiPlan = restartedFence.planUsedInviteCleanup(
      'sh-1',
      ownedShare({
        members: [
          { memberId: 'm-new-1', displayName: 'One', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-1' },
          { memberId: 'm-new-2', displayName: 'Two', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-2' },
        ],
      }),
    );
    expect(multiPlan).toEqual({
      action: 'fence_conflict',
      members: [
        { memberId: 'm-new-1', joinedAt: 'g-1' },
        { memberId: 'm-new-2', joinedAt: 'g-2' },
      ],
    });

    await restartedFence.handleInviteRevokeResult('mhp_3', 'expired');
    expect(getState()?.pendingInvites['mhp_3']).toBeUndefined();
    expect(restartedFence.isMemberAllowedByFence('sh-1', 'm-new', 'g-new')).toBe(true);
  });

  it('strips legacy knownManualKeysAtIssue, prunes long-expired active invites, compacts oversized state, and self-heals >2MB disk files', async () => {
    const nowMs = Date.now();
    const repeatedManualKeys = Array.from(
      { length: 40 },
      (_, idx) => `sh-legacy:manual-${idx}:2026-12-10T09:40:${String(idx).padStart(2, '0')}.000Z`,
    );
    const legacyPendingInvites: Record<string, unknown> = {};
    for (let i = 0; i < 850; i += 1) {
      legacyPendingInvites[`mhp_old_${i}`] = {
        jobId: `mhp_old_${i}`,
        sourceId: 'mhs_1',
        hostDeviceId: 'dev-remote',
        localProviderId: 'openai',
        shareId: 'sh-legacy',
        linkId: String(i).padStart(64, '0'),
        targetPersonId: i + 1,
        expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS - 60_000 - i,
        createdAt: nowMs - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS - 120_000 - i,
        state: 'active',
        knownManualKeysAtIssue: repeatedManualKeys,
      };
    }
    legacyPendingInvites['mhp_live'] = {
      jobId: 'mhp_live',
      sourceId: 'mhs_1',
      hostDeviceId: 'dev-remote',
      localProviderId: 'openai',
      shareId: 'sh-legacy',
      linkId: 'f'.repeat(64),
      targetPersonId: 999,
      expiresAt: nowMs + 60_000,
      createdAt: nowMs - 1_000,
      state: 'active',
      knownManualKeysAtIssue: [...repeatedManualKeys, 'sh-legacy:rescued-friend:2026-12-11T00:00:00.000Z'],
    };
    legacyPendingInvites['mhp_used_old'] = {
      jobId: 'mhp_used_old',
      sourceId: 'mhs_1',
      hostDeviceId: 'dev-remote',
      localProviderId: 'openai',
      shareId: 'sh-legacy',
      linkId: 'e'.repeat(64),
      targetPersonId: 998,
      expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS - 10_000,
      createdAt: nowMs - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS - 20_000,
      state: 'link_used_unclaimed',
      knownManualKeysAtIssue: repeatedManualKeys,
    };

    const legacyRaw = {
      version: 1,
      hubEnabled: true,
      shareQuotaEnabled: false,
      selectedSources: { 'dev-remote::openai': true },
      manualMemberGenerations: [],
      pendingInvites: legacyPendingInvites,
      psbMemberPolicies: {},
    };
    const rawSize = Buffer.byteLength(JSON.stringify({ state: legacyRaw }, null, 2), 'utf8');
    expect(rawSize).toBeGreaterThan(2 * 1024 * 1024);

    const normalized = normalizePersistedMekaProviderHubState(legacyRaw, { now: nowMs });
    expect(normalized).not.toBeNull();
    expect(normalized?.hubEnabled).toBe(true);
    expect(normalized?.shareQuotaEnabled).toBe(false);
    expect(normalized?.selectedSources).toEqual({ 'dev-remote::openai': true });
    expect(Object.keys(normalized!.pendingInvites).sort()).toEqual(['mhp_live', 'mhp_used_old']);
    expect('knownManualKeysAtIssue' in normalized!.pendingInvites['mhp_live']!).toBe(false);
    expect(normalized?.manualMemberGenerations).toContain('sh-legacy:rescued-friend:2026-12-11T00:00:00.000Z');
    expect(normalized?.manualMemberGenerations).toHaveLength(41);

    const oversizedForCompact: MekaProviderHubPersistedState = {
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      pendingInvites: Object.fromEntries(
        Array.from({ length: 30 }, (_, idx) => [
          `mhp_exp_${idx}`,
          {
            jobId: `mhp_exp_${idx}`,
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            shareId: 'sh-legacy',
            linkId: String(idx).padStart(64, 'a'),
            targetPersonId: idx,
            expiresAt: nowMs - (30 - idx) * 1_000,
            createdAt: nowMs - 100_000,
            state: 'active' as const,
          },
        ]),
      ),
    };
    const compacted = compactMekaProviderHubState(oversizedForCompact, { maxBytes: 1_500, now: nowMs });
    expect(Buffer.byteLength(JSON.stringify({ state: compacted }), 'utf8')).toBeLessThanOrEqual(1_500);
    expect(Object.keys(compacted.pendingInvites).length).toBeLessThan(30);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meka-hub-heal-'));
    try {
      const stateFilePath = path.join(tmpDir, 'meka-provider-hub-state.json');
      fs.writeFileSync(stateFilePath, JSON.stringify({ state: legacyRaw }, null, 2), 'utf8');
      expect(fs.statSync(stateFilePath).size).toBeGreaterThan(2 * 1024 * 1024);

      const actualStateStore = await vi.importActual<typeof import('../stateStore.js')>('../stateStore.js');
      const store = actualStateStore.createMekaProviderHubStateStore({
        filePath: () => stateFilePath,
        scopeKey: () => 'test-scope',
      });
      const healed = store.read();
      expect(healed).not.toBeNull();
      expect(healed?.hubEnabled).toBe(true);
      expect(healed?.shareQuotaEnabled).toBe(false);
      expect(fs.statSync(stateFilePath).size).toBeLessThan(100 * 1024);

      const updated = await store.update((current) => ({ ...current, shareQuotaEnabled: true }));
      expect(updated.shareQuotaEnabled).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
