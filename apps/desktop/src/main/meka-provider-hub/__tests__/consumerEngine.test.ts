import { describe, expect, it, vi, afterEach } from 'vitest';
import { createIpcError } from '../../../shared/ipc-errors.js';
import {
  buildMekaManagedProvider,
  getMekaManagedProviderUnavailableReason,
  isMekaManagedProviderConnected,
  setMekaProviderHubCatalogConnectedReader,
} from '../../maker-host/meka-model-provider.js';
import { createMekaProviderHubConsumerEngine } from '../consumerEngine.js';
import type { MekaProviderHubPsbClient } from '../psbClient.js';

describe('consumerEngine silent pairing, manual_conflict, and Sub2API fault isolation', () => {
  afterEach(() => {
    setMekaProviderHubCatalogConnectedReader(undefined);
  });

  it('silently joins pending pairings, reports joined and manual_conflict on 409, and computes deviceKey', async () => {
    const claimPairingJob = vi.fn(async () => ({
      ok: true as const,
      jobId: 'job',
      state: 'completed',
      membershipState: 'guest_joined' as const,
    }));
    const psb = {
      getPendingPairings: vi.fn(async () => ({
        ok: true as const,
        jobs: [
          {
            jobId: 'mhp_ok',
            sourceId: 'mhs_1',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host Mac',
            providerName: 'Anthropic',
            cindyShareId: 'sh-1',
            inviteUrl: 'https://cindy.test/invite/1',
            expiresAt: Date.now() + 60_000,
          },
          {
            jobId: 'mhp_conflict',
            sourceId: 'mhs_2',
            ownerPersonId: 2,
            ownerName: 'Owner 2',
            hostDeviceId: 'dev-host-2',
            hostDeviceName: 'Host 2',
            providerName: 'OpenAI',
            cindyShareId: 'sh-2',
            inviteUrl: 'https://cindy.test/invite/2',
            expiresAt: Date.now() + 60_000,
          },
        ],
      })),
      claimPairingJob,
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: 1_700_000_000_000,
        sub2apiPolicy: { models: [] },
        sharedSources: [
          {
            sourceId: 'mhs_1',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host Mac',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-1',
            bindMode: 'share' as const,
            membershipState: 'synced' as const,
            hostOnline: true,
            sourceStatus: 'open' as const,
            models: [],
          },
          {
            sourceId: 'mhs_own',
            ownerPersonId: 3,
            ownerName: 'Self',
            hostDeviceId: 'dev-own-2',
            hostDeviceName: 'Second PC',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'api' as const,
            cindyShareId: null,
            bindMode: 'own_device' as const,
            membershipState: 'self_account' as const,
            hostOnline: true,
            sourceStatus: 'open' as const,
            models: [],
          },
        ],
        managedShareIds: ['sh-1'],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const sendSilentShareRequest = vi.fn(async (link: string) => {
      if (link.endsWith('/2')) {
        throw createIpcError('PROVIDER_SHARE_ALREADY_MEMBER', 'Already a member');
      }
      return {
        requestId: 'req-1',
        status: 'approved' as const,
        pairingCode: '1234',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
    });

    const receivedShares = [
      {
        shareId: 'sh-1',
        memberId: 'mem-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-host',
        deviceName: 'Host Mac',
        owner: { displayName: 'Owner', avatarUrl: null, region: 'cn' as const },
        status: 'active' as const,
        hostOnline: true,
        hostCapable: true,
      },
    ];
    let joined = false;
    const onCatalogChanged = vi.fn();
    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(async (link: string) => {
        const res = await sendSilentShareRequest(link);
        joined = true;
        return res;
      }),
      getReceivedShares: () => (joined ? receivedShares : []),
      refreshReceivedShares: vi.fn(async () => undefined),
      onCatalogChanged,
    });

    const snapshot = await consumer.refresh();
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_ok', expect.objectContaining({
      status: 'joined',
      cindyShareId: 'sh-1',
      cindyMemberId: 'mem-1',
      cindyRequestId: 'req-1',
    }));
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_conflict', expect.objectContaining({
      status: 'manual_conflict',
      error: 'PROVIDER_SHARE_ALREADY_MEMBER_NOT_IN_RECEIVED_LIST',
    }));
    expect(snapshot.status).toBe('ready');
    expect(snapshot.sharedSources[0]?.deviceKey).toBe('share:sh-1');
    expect(snapshot.sharedSources[1]?.deviceKey).toBe('dev-own-2');
    expect(onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it('isolates Sub2API and PSB Hub failures so Cindy Meka stays connected when either succeeds', () => {
    const failedSub2Api = {
      readSnapshot: () => ({ source: 'meka' as const, state: 'unavailable' as const, stage: 'psb' as const, reason: 'unavailable' as const }),
      readCredentials: () => null,
      readCredentialSignal: () => null,
      rejectMekaCredential: () => undefined,
    };
    const readySub2Api = {
      readSnapshot: () => ({ source: 'meka' as const, state: 'ready' as const, models: [] }),
      readCredentials: () => null,
      readCredentialSignal: () => null,
      rejectMekaCredential: () => undefined,
    };

    setMekaProviderHubCatalogConnectedReader(() => true);
    expect(isMekaManagedProviderConnected(buildMekaManagedProvider(failedSub2Api))).toBe(true);

    setMekaProviderHubCatalogConnectedReader(() => false);
    expect(isMekaManagedProviderConnected(buildMekaManagedProvider(readySub2Api))).toBe(true);
    expect(isMekaManagedProviderConnected(buildMekaManagedProvider(failedSub2Api))).toBe(false);
  });

  it('passes assignedGroup (null and paused) through catalog snapshot and keeps hasReadyCatalog true when unassigned', async () => {
    const getCatalog = vi.fn()
      .mockResolvedValueOnce({
        ok: true as const,
        generatedAt: 1_700_000_000_001,
        sharedSources: [],
        managedShareIds: [],
      })
      .mockResolvedValueOnce({
        ok: true as const,
        generatedAt: 1_700_000_000_002,
        assignedGroup: {
          groupId: 'mhg_alpha',
          name: 'Core Team',
          status: 'paused' as const,
        },
        sharedSources: [],
        managedShareIds: [],
      });
    const psb = {
      getPendingPairings: vi.fn(async () => ({ ok: true as const, jobs: [] })),
      claimPairingJob: vi.fn(),
      getCatalog,
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(),
      getReceivedShares: () => [],
      refreshReceivedShares: vi.fn(async () => undefined),
    });

    const unassigned = await consumer.refresh();
    expect(unassigned.status).toBe('ready');
    expect(unassigned.assignedGroup).toBeNull();
    expect(unassigned.sub2apiPolicy).toEqual({ models: [] });
    expect(consumer.hasReadyCatalog()).toBe(true);

    const pausedGroup = await consumer.refresh();
    expect(pausedGroup.status).toBe('ready');
    expect(pausedGroup.assignedGroup).toEqual({
      groupId: 'mhg_alpha',
      name: 'Core Team',
      status: 'paused',
    });
    expect(consumer.hasReadyCatalog()).toBe(true);
  });

  it('excludes Sub2API models and derives connected purely from hubConnected when includeSub2ApiModels is false', () => {
    const readySub2ApiWithModels = {
      readSnapshot: () => ({
        source: 'meka' as const,
        state: 'ready' as const,
        models: [
          {
            id: 'gpt-5-codex',
            name: 'GPT-5 Codex',
            discoveredMetadata: { nativeApi: 'openai-responses' as const },
          },
        ],
      }),
      readCredentials: () => null,
      readCredentialSignal: () => null,
      rejectMekaCredential: () => undefined,
    };
    const failedSub2Api = {
      readSnapshot: () => ({
        source: 'meka' as const,
        state: 'unavailable' as const,
        stage: 'psb' as const,
        reason: 'forbidden' as const,
      }),
      readCredentials: () => null,
      readCredentialSignal: () => null,
      rejectMekaCredential: () => undefined,
    };

    const hubReadyProvider = buildMekaManagedProvider(readySub2ApiWithModels, undefined, {
      hubConnected: true,
      includeSub2ApiModels: false,
    });
    expect(hubReadyProvider.models.codex).toEqual([]);
    expect(isMekaManagedProviderConnected(hubReadyProvider)).toBe(true);
    expect(getMekaManagedProviderUnavailableReason(hubReadyProvider)).toBeUndefined();

    const hubOfflineProvider = buildMekaManagedProvider(failedSub2Api, undefined, {
      hubConnected: false,
      includeSub2ApiModels: false,
    });
    expect(hubOfflineProvider.models.codex).toEqual([]);
    expect(isMekaManagedProviderConnected(hubOfflineProvider)).toBe(false);
    expect(getMekaManagedProviderUnavailableReason(hubOfflineProvider)).toBeUndefined();

    const hubOfflineDespiteReadySub2Api = buildMekaManagedProvider(readySub2ApiWithModels, undefined, {
      hubConnected: false,
      includeSub2ApiModels: false,
    });
    expect(hubOfflineDespiteReadySub2Api.models.codex).toEqual([]);
    expect(isMekaManagedProviderConnected(hubOfflineDespiteReadySub2Api)).toBe(false);
  });

  it('triggers a throttled refreshReceivedShares when a synced share source is missing from received shares', async () => {
    let clock = 100_000;
    const refreshReceivedShares = vi.fn(async () => undefined);
    const psb = {
      getPendingPairings: vi.fn(async () => ({ ok: true as const, jobs: [] })),
      claimPairingJob: vi.fn(),
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: clock,
        sub2apiPolicy: { models: [] },
        sharedSources: [
          {
            sourceId: 'mhs_agy',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host Mac',
            localProviderId: 'acp-plugin:antigravity:agy',
            providerName: 'Antigravity',
            providerKind: 'plugin' as const,
            cindyShareId: 'sh-missing',
            bindMode: 'share' as const,
            membershipState: 'synced' as const,
            hostOnline: true,
            sourceStatus: 'open' as const,
            models: [],
          },
        ],
        managedShareIds: ['sh-missing'],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(),
      getReceivedShares: () => [],
      refreshReceivedShares,
      now: () => clock,
    });

    await consumer.refresh();
    expect(refreshReceivedShares).toHaveBeenCalledTimes(1);
    expect(refreshReceivedShares).toHaveBeenCalledWith('psb-hub-synced-missing');

    clock += 10_000;
    await consumer.refresh();
    expect(refreshReceivedShares).toHaveBeenCalledTimes(1);

    clock += 25_000;
    await consumer.refresh();
    expect(refreshReceivedShares).toHaveBeenCalledTimes(2);
  });

  it('pre-adopts active and paused received shares in processPendingPairing without calling sendSilentShareRequest', async () => {
    let clock = 500_000;
    const claimPairingJob = vi.fn(async () => ({
      ok: true as const,
      jobId: 'job',
      state: 'completed',
      membershipState: 'guest_joined' as const,
    }));
    const sendSilentShareRequest = vi.fn();
    const refreshReceivedShares = vi.fn(async () => undefined);
    const receivedShares = [
      {
        shareId: 'sh-active',
        memberId: 'mem-active',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-host-1',
        deviceName: 'Host 1',
        owner: { displayName: 'Owner 1', avatarUrl: null, region: 'cn' as const },
        status: 'active' as const,
        hostOnline: true,
        hostCapable: true,
      },
      {
        shareId: 'sh-paused',
        memberId: 'mem-paused',
        providerId: 'openai',
        providerLabel: 'OpenAI',
        hostDeviceId: 'dev-host-2',
        deviceName: 'Host 2',
        owner: { displayName: 'Owner 2', avatarUrl: null, region: 'cn' as const },
        status: 'paused' as const,
        hostOnline: true,
        hostCapable: true,
      },
    ];

    const psb = {
      getPendingPairings: vi.fn(async () => ({
        ok: true as const,
        jobs: [
          {
            jobId: 'mhp_active',
            sourceId: 'mhs_active',
            ownerPersonId: 1,
            ownerName: 'Owner 1',
            hostDeviceId: 'dev-host-1',
            hostDeviceName: 'Host 1',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            cindyShareId: 'sh-active',
            inviteUrl: 'https://cindy.test/invite/active',
            expiresAt: clock + 60_000,
          },
          {
            jobId: 'mhp_paused',
            sourceId: 'mhs_paused',
            ownerPersonId: 2,
            ownerName: 'Owner 2',
            hostDeviceId: 'dev-host-2',
            hostDeviceName: 'Host 2',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            cindyShareId: null,
            inviteUrl: 'https://cindy.test/invite/paused',
            expiresAt: clock + 60_000,
          },
        ],
      })),
      claimPairingJob,
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: clock,
        sub2apiPolicy: { models: [] },
        sharedSources: [],
        managedShareIds: [],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest,
      getReceivedShares: () => receivedShares,
      refreshReceivedShares,
      now: () => clock,
    });

    await consumer.refresh();

    expect(sendSilentShareRequest).not.toHaveBeenCalled();
    expect(refreshReceivedShares).toHaveBeenCalledWith('psb-hub-adopt-verify');
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_active', {
      status: 'joined',
      cindyShareId: 'sh-active',
      cindyMemberId: 'mem-active',
      cindyRequestId: null,
      memberJoinedAt: clock,
    });
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_paused', {
      status: 'joined',
      cindyShareId: 'sh-paused',
      cindyMemberId: 'mem-paused',
      cindyRequestId: null,
      memberJoinedAt: clock,
    });
  });

  it('does not submit a failed claim when pre-matched claimPairingJob throws', async () => {
    const clock = 550_000;
    const claimPairingJob = vi.fn(async () => {
      throw Object.assign(new Error('PSB hub request failed (409: SHARE_ID_MISMATCH)'), {
        code: 'SHARE_ID_MISMATCH',
        status: 409,
      });
    });
    const sendSilentShareRequest = vi.fn();
    const warn = vi.fn();
    const psb = {
      getPendingPairings: vi.fn(async () => ({
        ok: true as const,
        jobs: [
          {
            jobId: 'mhp_prematch_err',
            sourceId: 'mhs_1',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            cindyShareId: 'sh-1',
            inviteUrl: 'https://cindy.test/invite/1',
            expiresAt: clock + 60_000,
          },
        ],
      })),
      claimPairingJob,
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: clock,
        sub2apiPolicy: { models: [] },
        sharedSources: [],
        managedShareIds: [],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest,
      getReceivedShares: () => [
        {
          shareId: 'sh-1',
          memberId: 'mem-1',
          providerId: 'anthropic',
          providerLabel: 'Anthropic',
          hostDeviceId: 'dev-host',
          deviceName: 'Host',
          owner: { displayName: 'Owner', avatarUrl: null, region: 'cn' as const },
          status: 'active' as const,
          hostOnline: true,
          hostCapable: true,
        },
      ],
      refreshReceivedShares: vi.fn(async () => undefined),
      warn,
      now: () => clock,
    });

    await consumer.refresh();

    expect(sendSilentShareRequest).not.toHaveBeenCalled();
    expect(claimPairingJob).toHaveBeenCalledTimes(1);
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_prematch_err', {
      status: 'joined',
      cindyShareId: 'sh-1',
      cindyMemberId: 'mem-1',
      cindyRequestId: null,
      memberJoinedAt: clock,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('falls back to in-place adoption on PROVIDER_SHARE_ALREADY_MEMBER even with legacy PSB jobs lacking localProviderId', async () => {
    const clock = 600_000;
    let received: Array<{
      shareId: string;
      memberId: string;
      providerId: string;
      providerLabel: string;
      hostDeviceId: string;
      deviceName: string;
      owner: { displayName: string; avatarUrl: null; region: 'cn' };
      status: 'active' | 'paused';
      hostOnline: boolean;
      hostCapable: boolean;
    }> = [];
    const claimPairingJob = vi.fn(async () => ({
      ok: true as const,
      jobId: 'mhp_legacy',
      state: 'completed',
      membershipState: 'guest_joined' as const,
    }));
    const refreshReceivedShares = vi.fn(async (reason: string) => {
      if (reason === 'psb-hub-already-member') {
        received = [
          {
            shareId: 'sh-legacy',
            memberId: 'mem-legacy',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-host',
            deviceName: 'Host',
            owner: { displayName: 'Owner', avatarUrl: null, region: 'cn' },
            status: 'active',
            hostOnline: true,
            hostCapable: true,
          },
        ];
      }
    });

    const psb = {
      getPendingPairings: vi.fn(async () => ({
        ok: true as const,
        jobs: [
          {
            jobId: 'mhp_legacy',
            sourceId: 'mhs_legacy',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host',
            providerName: 'Anthropic',
            cindyShareId: 'sh-legacy',
            inviteUrl: 'https://cindy.test/invite/legacy',
            expiresAt: clock + 60_000,
          },
        ],
      })),
      claimPairingJob,
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: clock,
        sub2apiPolicy: { models: [] },
        sharedSources: [],
        managedShareIds: [],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(async () => {
        throw createIpcError('PROVIDER_SHARE_ALREADY_MEMBER', 'Already a member');
      }),
      getReceivedShares: () => received,
      refreshReceivedShares,
      now: () => clock,
    });

    await consumer.refresh();

    expect(refreshReceivedShares).toHaveBeenCalledWith('psb-hub-already-member');
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_legacy', {
      status: 'joined',
      cindyShareId: 'sh-legacy',
      cindyMemberId: 'mem-legacy',
      cindyRequestId: null,
      memberJoinedAt: clock,
    });
  });

  it('auto-adopts eligible catalog sources, reloads catalog once, deduplicates guest_joined, and resets state on clear()', async () => {
    let clock = 700_000;
    let sourceStates: Record<string, 'unpaired' | 'need_invite' | 'manual_conflict' | 'guest_joined' | 'removed'> = {
      mhs_1: 'unpaired',
      mhs_2: 'need_invite',
      mhs_3: 'manual_conflict',
      mhs_4: 'guest_joined',
    };
    const adoptMembership = vi.fn(async (input: { sourceId: string }) => {
      sourceStates[input.sourceId] = 'guest_joined';
      return {
        supported: true as const,
        sourceId: input.sourceId,
        membershipState: 'guest_joined' as const,
        adopted: true,
      };
    });
    const resetCooldowns = vi.fn();
    const getCatalog = vi.fn(async () => ({
      ok: true as const,
      generatedAt: clock,
      sub2apiPolicy: { models: [] },
      sharedSources: (['mhs_1', 'mhs_2', 'mhs_3', 'mhs_4'] as const).map((sourceId, idx) => ({
        sourceId,
        ownerPersonId: idx + 1,
        ownerName: `Owner ${idx + 1}`,
        hostDeviceId: `dev-${idx + 1}`,
        hostDeviceName: `Host ${idx + 1}`,
        localProviderId: 'anthropic',
        providerName: 'Anthropic',
        providerKind: 'subscription' as const,
        cindyShareId: `sh-${idx + 1}`,
        bindMode: 'share' as const,
        membershipState: sourceStates[sourceId]!,
        hostOnline: true,
        sourceStatus: 'open' as const,
        models: [
          {
            modelId: 'm1',
            modelKey: 'claude-sonnet-4',
            displayName: 'Claude Sonnet 4',
            agents: {},
            effectiveStatus: 'open' as const,
          },
        ],
      })),
      managedShareIds: Object.values(sourceStates).every((s) => s === 'guest_joined')
        ? ['sh-1', 'sh-2', 'sh-3', 'sh-4']
        : [],
    }));
    const psb = {
      getPendingPairings: vi.fn(async () => ({ ok: true as const, jobs: [] })),
      claimPairingJob: vi.fn(),
      adoptMembership,
      retryMembershipConflict: vi.fn(),
      resetCooldowns,
      getCatalog,
    } as unknown as MekaProviderHubPsbClient;

    const receivedShares = [1, 2, 3, 4].map((idx) => ({
      shareId: `sh-${idx}`,
      memberId: `mem-${idx}`,
      providerId: 'anthropic',
      providerLabel: 'Anthropic',
      hostDeviceId: `dev-${idx}`,
      deviceName: `Host ${idx}`,
      owner: { displayName: `Owner ${idx}`, avatarUrl: null, region: 'cn' as const },
      status: 'active' as const,
      hostOnline: true,
      hostCapable: true,
    }));
    const refreshReceivedShares = vi.fn(async () => undefined);

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(),
      getReceivedShares: () => receivedShares,
      refreshReceivedShares,
      isReceivedSharesConfirmed: () => true,
      now: () => clock,
    });

    const first = await consumer.refresh();
    expect(adoptMembership).toHaveBeenCalledTimes(4);
    expect(getCatalog).toHaveBeenCalledTimes(2);
    expect(first.managedShareIds).toEqual(['sh-1', 'sh-2', 'sh-3', 'sh-4']);
    expect(refreshReceivedShares).toHaveBeenCalledTimes(1);
    expect(refreshReceivedShares).toHaveBeenCalledWith('psb-hub-pre-adopt');

    clock += 10_000;
    await consumer.refresh();
    expect(adoptMembership).toHaveBeenCalledTimes(4);
    expect(getCatalog).toHaveBeenCalledTimes(3);
    expect(refreshReceivedShares).toHaveBeenCalledTimes(1);

    sourceStates.mhs_1 = 'removed';
    clock += 70_000;
    await consumer.refresh();
    expect(adoptMembership).toHaveBeenCalledTimes(5);
    expect(adoptMembership).toHaveBeenLastCalledWith(expect.objectContaining({
      sourceId: 'mhs_1',
      cindyShareId: 'sh-1',
      cindyMemberId: 'mem-1',
    }));

    consumer.clear();
    expect(resetCooldowns).toHaveBeenCalledTimes(1);
    expect(consumer.getCatalog().status).toBe('idle');

    clock += 1_000;
    await consumer.refresh();
    expect(adoptMembership).toHaveBeenCalledTimes(9);
  });

  it('auto-retries manual_conflict only when received shares are confirmed, lastError is not ambiguous_unknown_members, and 5-minute cooldown has elapsed', async () => {
    let clock = 800_000;
    let confirmed = false;
    let conflictError: string | null = 'PROVIDER_SHARE_ALREADY_MEMBER_NOT_IN_RECEIVED_LIST';
    let conflictState: 'manual_conflict' | 'need_invite' = 'manual_conflict';
    const retryMembershipConflict = vi.fn(async () => {
      conflictState = 'need_invite';
      return {
        supported: true as const,
        sourceId: 'mhs_conflict',
        reset: true,
        membershipState: 'need_invite' as const,
      };
    });
    const getCatalog = vi.fn(async () => ({
      ok: true as const,
      generatedAt: clock,
      sub2apiPolicy: { models: [] },
      sharedSources: [
        {
          sourceId: 'mhs_conflict',
          ownerPersonId: 1,
          ownerName: 'Owner',
          hostDeviceId: 'dev-1',
          hostDeviceName: 'Host',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription' as const,
          cindyShareId: 'sh-1',
          bindMode: 'share' as const,
          membershipState: conflictState,
          hostOnline: true,
          sourceStatus: 'open' as const,
          lastError: conflictError,
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4',
              displayName: 'Claude Sonnet 4',
              agents: {},
              effectiveStatus: 'open' as const,
            },
          ],
        },
      ],
      managedShareIds: [],
    }));
    const psb = {
      getPendingPairings: vi.fn(async () => ({ ok: true as const, jobs: [] })),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict,
      resetCooldowns: vi.fn(),
      getCatalog,
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(),
      getReceivedShares: () => [],
      refreshReceivedShares: vi.fn(async () => undefined),
      isReceivedSharesConfirmed: () => confirmed,
      now: () => clock,
    });

    await consumer.refresh();
    expect(retryMembershipConflict).not.toHaveBeenCalled();

    confirmed = true;
    conflictError = 'ambiguous_unknown_members';
    clock += 10_000;
    await consumer.refresh();
    expect(retryMembershipConflict).not.toHaveBeenCalled();

    conflictError = 'PROVIDER_SHARE_ALREADY_MEMBER_NOT_IN_RECEIVED_LIST';
    clock += 10_000;
    const retried = await consumer.refresh();
    expect(retryMembershipConflict).toHaveBeenCalledTimes(1);
    expect(retried.sharedSources[0]?.membershipState).toBe('need_invite');

    conflictState = 'manual_conflict';
    clock += 60_000;
    await consumer.refresh();
    expect(retryMembershipConflict).toHaveBeenCalledTimes(1);

    clock += 4 * 60_000 + 1_000;
    await consumer.refresh();
    expect(retryMembershipConflict).toHaveBeenCalledTimes(2);
  });

  it('prevents an in-flight Account A refresh from overwriting Account B catalog or clearing Account B inflight after clear()', async () => {
    let resolveCatalogA!: (value: unknown) => void;
    let resolveCatalogB!: (value: unknown) => void;
    let callCount = 0;
    const getCatalog = vi.fn(() => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise((resolve) => { resolveCatalogA = resolve; });
      }
      return new Promise((resolve) => { resolveCatalogB = resolve; });
    });
    const adoptMembership = vi.fn();
    const onCatalogChanged = vi.fn();
    let currentOwner = 'owner-a';

    const psb = {
      getPendingPairings: vi.fn(async () => ({ ok: true as const, jobs: [] })),
      claimPairingJob: vi.fn(),
      adoptMembership,
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getCatalog,
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: currentOwner, authRealm: 'cn', deviceId: 'dev-1' }),
      sendSilentShareRequest: vi.fn(),
      getReceivedShares: () => [],
      refreshReceivedShares: vi.fn(async () => undefined),
      onCatalogChanged,
      now: () => 5_000,
    });

    const refreshA = consumer.refresh();
    await Promise.resolve();
    await Promise.resolve();

    currentOwner = 'owner-b';
    consumer.clear();

    const refreshB1 = consumer.refresh();
    const refreshB2 = consumer.refresh();
    expect(refreshB2).toBe(refreshB1);
    await Promise.resolve();
    await Promise.resolve();

    resolveCatalogA({
      ok: true,
      generatedAt: 5_000,
      assignedGroup: { groupId: 'grp-a', name: 'Group A', status: 'open' },
      sub2apiPolicy: { models: ['model-a'] },
      sharedSources: [],
      managedShareIds: ['share-a'],
    });
    await refreshA;

    expect(consumer.getCatalog().status).toBe('idle');
    expect(consumer.getCatalog().managedShareIds).toEqual([]);
    expect(consumer.refresh()).toBe(refreshB1);

    resolveCatalogB({
      ok: true,
      generatedAt: 6_000,
      assignedGroup: { groupId: 'grp-b', name: 'Group B', status: 'open' },
      sub2apiPolicy: { models: ['model-b'] },
      sharedSources: [],
      managedShareIds: ['share-b'],
    });
    await refreshB1;

    expect(consumer.getCatalog()).toMatchObject({
      status: 'ready',
      assignedGroup: { groupId: 'grp-b', name: 'Group B', status: 'open' },
      managedShareIds: ['share-b'],
    });
    expect(adoptMembership).not.toHaveBeenCalled();
  });

  it('does not claim manual_conflict on PROVIDER_SHARE_ALREADY_MEMBER when received share refresh fails or remains unconfirmed', async () => {
    const clock = 900_000;
    const claimPairingJob = vi.fn();
    const warn = vi.fn();
    let refreshShouldReject = true;
    let confirmed = true;

    const psb = {
      getPendingPairings: vi.fn(async () => ({
        ok: true as const,
        jobs: [
          {
            jobId: 'mhp_transient_already',
            sourceId: 'mhs_transient',
            ownerPersonId: 1,
            ownerName: 'Owner',
            hostDeviceId: 'dev-host',
            hostDeviceName: 'Host',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            cindyShareId: 'sh-1',
            inviteUrl: 'https://cindy.test/invite/transient',
            expiresAt: clock + 60_000,
          },
        ],
      })),
      claimPairingJob,
      getCatalog: vi.fn(async () => ({
        ok: true as const,
        generatedAt: clock,
        sub2apiPolicy: { models: [] },
        sharedSources: [],
        managedShareIds: [],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const consumer = createMekaProviderHubConsumerEngine({
      psb,
      getAuthScope: () => ({ dataOwnerId: 'guest-1', authRealm: 'cn', deviceId: 'dev-guest' }),
      sendSilentShareRequest: vi.fn(async () => {
        throw createIpcError('PROVIDER_SHARE_ALREADY_MEMBER', 'Already a member');
      }),
      getReceivedShares: () => [],
      refreshReceivedShares: vi.fn(async () => {
        if (refreshShouldReject) {
          throw new Error('network timeout');
        }
      }),
      isReceivedSharesConfirmed: () => confirmed,
      warn,
      now: () => clock,
    });

    await consumer.refresh();
    expect(claimPairingJob).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);

    refreshShouldReject = false;
    confirmed = false;
    await consumer.refresh();
    expect(claimPairingJob).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);

    confirmed = true;
    await consumer.refresh();
    expect(claimPairingJob).toHaveBeenCalledTimes(1);
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_transient_already', {
      status: 'manual_conflict',
      cindyShareId: 'sh-1',
      error: 'PROVIDER_SHARE_ALREADY_MEMBER_NOT_IN_RECEIVED_LIST',
    });
  });
});
