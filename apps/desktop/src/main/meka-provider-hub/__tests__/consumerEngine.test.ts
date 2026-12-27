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

    const onCatalogChanged = vi.fn();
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
          deviceName: 'Host Mac',
          owner: { displayName: 'Owner', avatarUrl: null, region: 'cn' },
          status: 'active',
          hostOnline: true,
          hostCapable: true,
        },
      ],
      refreshReceivedShares: vi.fn(async () => undefined),
      onCatalogChanged,
    });

    const snapshot = await consumer.refresh();
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_ok', expect.objectContaining({
      status: 'joined',
      cindyShareId: 'sh-1',
      cindyMemberId: 'mem-1',
    }));
    expect(claimPairingJob).toHaveBeenCalledWith('mhp_conflict', expect.objectContaining({
      status: 'manual_conflict',
      error: 'PROVIDER_SHARE_ALREADY_MEMBER',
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
});
