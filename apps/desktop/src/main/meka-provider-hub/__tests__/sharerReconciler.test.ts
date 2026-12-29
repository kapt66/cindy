import { describe, expect, it, vi } from 'vitest';
import { buildAgentNetSharingInvitation } from '@cindy/agent-net/portable';
import type { ProviderShareOwned } from '@cindy/device-link';
import type { ProviderView } from '@cindy/model-providers';
import { PLUGIN_ENGINES_INVOKE, type PluginEngineView } from '../../../shared/pluginEngines.js';
import {
  classifyMekaHubProviderKind,
  computeMekaHubAccountHash,
  evaluatePluginEngineShareEligibility,
  evaluateProviderShareEligibility,
  expandOpenWireModelsForPluginEngine,
  expandOpenWireModelsForProvider,
  extractPluginEngineHubModels,
  extractProviderHubModels,
} from '../eligibility.js';
import {
  createDefaultMekaProviderHubState,
  createPendingJoinFenceEngine,
  MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS,
  MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS,
  memberGenerationKey,
  normalizePersistedMekaProviderHubState,
  sourceSelectionKey,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
} from '../pendingJoinFence.js';
import {
  createMekaHubAutoSyncScheduler,
  createSharerReconciler,
  MEKA_HUB_AUTO_SYNC_BACKOFF_MS,
  MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS,
  pickPrimaryShareForProvider,
  REMOTE_QUOTA_READ_TIMEOUT_MS,
  resolveMekaHubMemberNoteWrite,
  resolveShareForCreatedInvite,
  summarizeProviderShareQuota,
  type MekaProviderHubSharerStateSnapshot,
} from '../sharerReconciler.js';
import type { MekaProviderHubPsbClient } from '../psbClient.js';

function makePluginEngine(overrides: Partial<PluginEngineView> = {}): PluginEngineView {
  return {
    key: 'antigravity:agy',
    providerId: 'acp-plugin:antigravity:agy',
    ghostId: 'antigravity',
    harnessId: 'agy',
    name: 'Antigravity',
    availability: { state: 'available', version: '1.0.0' },
    models: [
      { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', efforts: ['medium', 'high'], defaultEffort: 'high' },
      { id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5', efforts: ['high'] },
    ],
    permissionModes: [{ id: 'ask', displayName: 'Ask' }],
    defaultPermissionMode: 'ask',
    remoteUse: { supported: true, enabled: true, shareSupported: true },
    reportedModelDetails: [
      { modelId: 'gemini-2.5-pro', contextWindow: 1_000_000 },
      { modelId: 'claude-sonnet-4-5', contextWindow: 0 },
    ],
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ProviderView> = {}): ProviderView {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    source: 'builtin',
    agents: ['claude-code', 'pi'],
    auth: { method: 'apiKey' },
    routing: {
      'claude-code': { upstream: 'https://api.anthropic.com', authStrategy: 'api-key-header' },
      pi: { upstream: 'https://api.anthropic.com', authStrategy: 'api-key-header' },
    },
    models: {
      'claude-code': [
        { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', contextWindow: 200_000, efforts: [], defaultEffort: null },
        { id: 'claude-sonnet-4[1m]', name: 'Claude Sonnet 4 [1M]', contextWindow: 1_000_000, efforts: [], defaultEffort: null },
        { id: 'claude-opus-4', name: 'Claude Opus 4', contextWindow: 200_000, efforts: [], defaultEffort: null },
      ],
      pi: [
        { id: 'chatgpt/gpt-5.4', name: 'GPT-5.4', contextWindow: 200_000, efforts: [], defaultEffort: null },
      ],
      codex: [
        { id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 200_000, efforts: [], defaultEffort: null },
      ],
    },
    connected: true,
    remoteInvocationEnabled: true,
    ...overrides,
  };
}

function createMemoryPort(initial: MekaProviderHubPersistedState = createDefaultMekaProviderHubState()): {
  port: MekaProviderHubStatePort;
  getState: () => MekaProviderHubPersistedState;
} {
  let state = structuredClone(initial);
  return {
    port: {
      read: () => structuredClone(state),
      async update(updater) {
        state = structuredClone(updater(structuredClone(state)));
        return structuredClone(state);
      },
    },
    getState: () => state,
  };
}

describe('eligibility, unifiedModelKeyId + [1m] expansion, and account hash', () => {
  it('computes domain-separated SHA-256 account hash', () => {
    const cnHash = computeMekaHubAccountHash('cn', 'user-1');
    const globalHash = computeMekaHubAccountHash('global', 'user-1');
    expect(cnHash).toMatch(/^[a-f0-9]{64}$/);
    expect(cnHash).not.toBe(globalHash);
  });

  it('hard-excludes meka, BYOK, subscriptionPoolAlias, acp-plugin, share:, and xd', () => {
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'meka' }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'byok-1', source: 'organization' }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'openai-alias', subscriptionPoolAlias: true }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'acp-plugin:demo' }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'share:sh-9' }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'xd' }), { isLocal: true }).shareable).toBe(false);
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'anthropic', remoteInvocationEnabled: false }), { isLocal: false })).toMatchObject({
      shareable: false,
      unshareableReason: expect.stringContaining('未开启远程调用'),
    });
    expect(evaluateProviderShareEligibility(makeProvider({ id: 'anthropic' }), { isLocal: true }).shareable).toBe(true);
  });

  it('expands open wire models using unifiedModelKeyId and claude-code [1m] pairing', () => {
    const provider = makeProvider({ agents: ['claude-code', 'codex', 'pi'] });
    const expanded = expandOpenWireModelsForProvider(provider, ['claude-sonnet-4', 'gpt-5.4'], {
      'claude-code': ['claude-sonnet-4'],
      codex: ['gpt-5.4'],
      pi: [],
    });
    expect(expanded).toEqual([
      'chatgpt/gpt-5.4',
      'claude-sonnet-4',
      'claude-sonnet-4[1m]',
      'gpt-5.4',
    ]);
  });
});

describe('sharerReconciler local and remote safety invariants', () => {
  it('refreshes host before writing expanded models, opens fence, notifies ready, and writes [] before remove', async () => {
    const callOrder: string[] = [];
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-local', 'anthropic')]: true },
    });
    const fence = createPendingJoinFenceEngine(port);

    const ownedShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-keep', displayName: 'Alice', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-01T00:00:00.000Z' },
          { memberId: 'mem-remove', displayName: 'Bob', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-01T00:00:00.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 1_700_000_000_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 1,
            personName: 'Alice',
            cindyMemberId: 'mem-keep',
            memberJoinedAt: 1_700_000_000_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'], codex: [], pi: [] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 2,
            personName: 'Bob',
            cindyMemberId: 'mem-remove',
            memberJoinedAt: 1_700_000_000_000,
            state: 'removing' as const,
            desiredAction: 'remove' as const,
            openModelKeys: [],
            openWireModels: { 'claude-code': [], codex: [], pi: [] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 2 })),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => ownedShares,
        refreshHost: vi.fn(async (reason) => { callOrder.push(`refresh:${reason}`); }),
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(async (memberId, status) => { callOrder.push(`setMember:${memberId}:${status}`); }),
        setModelAccess: vi.fn(async (providerId, models, memberId) => {
          callOrder.push(`setModelAccess:${providerId}:${memberId}:${JSON.stringify(models)}`);
        }),
        notifyMemberReady: vi.fn((providerId) => { callOrder.push(`notifyReady:${providerId}`); }),
      },
    });

    await reconciler.syncNow();

    const refreshIdx = callOrder.indexOf('refresh:psb-join');
    const keepWriteIdx = callOrder.findIndex((item) => item.startsWith('setModelAccess:anthropic:mem-keep:'));
    const notifyIdx = callOrder.indexOf('notifyReady:anthropic');
    expect(refreshIdx).toBeGreaterThanOrEqual(0);
    expect(keepWriteIdx).toBeGreaterThan(refreshIdx);
    expect(notifyIdx).toBeGreaterThan(keepWriteIdx);
    expect(callOrder[keepWriteIdx]).toContain('claude-sonnet-4[1m]');

    const removeZeroIdx = callOrder.indexOf('setModelAccess:anthropic:mem-remove:[]');
    const removeMemberIdx = callOrder.indexOf('setMember:mem-remove:remove');
    expect(removeZeroIdx).toBeGreaterThanOrEqual(0);
    expect(removeMemberIdx).toBeGreaterThan(removeZeroIdx);
  });

  it('enumerates remote providers with remoteInvocationEnabled=false and protects manual friends with models=null', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-remote', 'anthropic')]: true },
    });
    const fence = createPendingJoinFenceEngine(port);

    const managementCalls: Array<{ request: unknown; options?: { silentCreateLink?: boolean } }> = [];
    const invokeManagement = vi.fn(async (_invoke, _deviceId, request, _readInvoke, options) => {
      managementCalls.push({ request, options });
      const cmd = (request as { command: { action: string; memberId?: string } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'anthropic',
              providerLabel: 'Anthropic',
              hostDeviceId: 'dev-remote',
              deviceName: 'Remote Mac',
              members: [
                { memberId: 'manual-wildcard', displayName: 'Friend', avatarUrl: null, status: 'active', joinedAt: '2025-10-01T00:00:00.000Z' },
              ],
              requests: [],
            },
          ],
        };
      }
      if (cmd.action === 'get-model-access') {
        return { models: null, providerModels: null };
      }
      if (cmd.action === 'create-link') {
        return { link: 'https://cindy.test/s/1', linkId: 'd'.repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      return { ok: true };
    });

    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return {
          ok: true,
          result: {
            providers: [
              makeProvider({ id: 'anthropic', remoteInvocationEnabled: true }),
              makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: false }),
            ],
          },
        };
      }
      return { ok: false };
    });

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 1_700_000_000_000,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [
          {
            jobId: 'mhp_remote_1',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            targetPersonId: 99,
            targetPersonName: 'Guest',
            expiresAt: Date.now() + 60_000,
          },
        ],
      })),
      submitPairingInvite: vi.fn(async () => ({ ok: true as const, jobId: 'mhp_remote_1', state: 'invite_issued' as const, expiresAt: Date.now() + 60_000 })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          platform: 'darwin',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const view = await reconciler.syncNow();
    const remoteDevice = view.devices.find((d) => d.deviceId === 'dev-remote');
    expect(remoteDevice?.providers.find((p) => p.localProviderId === 'openai')).toMatchObject({
      shareable: false,
      unshareableReason: expect.stringContaining('未开启远程调用'),
    });

    const createLinkCall = managementCalls.find(
      (call) => (call.request as { command?: { action?: string } }).command?.action === 'create-link',
    );
    expect(createLinkCall?.options).toEqual({ silentCreateLink: true });

    const providerLevelSet = managementCalls.find((call) => {
      const cmd = (call.request as { command?: { action?: string; memberId?: string } }).command;
      return cmd?.action === 'set-model-access' && cmd.memberId === undefined;
    });
    expect(providerLevelSet).toBeUndefined();
  });

  it('tightens remote provider-level model access when all manual friends have explicit model lists', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-remote', 'anthropic')]: true },
    });
    const fence = createPendingJoinFenceEngine(port);

    const providerLevelWrites: Array<unknown> = [];
    const invokeManagement = vi.fn(async (_invoke, _deviceId, request) => {
      const cmd = (request as { command: { action: string; memberId?: string; models?: unknown } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'anthropic',
              providerLabel: 'Anthropic',
              hostDeviceId: 'dev-remote',
              deviceName: 'Remote Mac',
              members: [
                { memberId: 'manual-explicit', displayName: 'Friend', avatarUrl: null, status: 'active', joinedAt: '2025-10-01T00:00:00.000Z' },
              ],
              requests: [],
            },
          ],
        };
      }
      if (cmd.action === 'get-model-access') {
        return { models: ['claude-opus-4'], providerModels: null };
      }
      if (cmd.action === 'set-model-access' && cmd.memberId === undefined) {
        providerLevelWrites.push(cmd.models);
      }
      if (cmd.action === 'create-link') {
        return { link: 'https://cindy.test/s/2', linkId: 'e'.repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      return { ok: true };
    });

    const remoteInvoke = vi.fn(async () => ({
      ok: true,
      result: { providers: [makeProvider({ id: 'anthropic', remoteInvocationEnabled: true })] },
    }));

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 1_700_000_000_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-remote',
            personId: 99,
            personName: 'Guest',
            cindyMemberId: null,
            memberJoinedAt: null,
            state: 'need_invite' as const,
            desiredAction: 'need_invite' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'], codex: [], pi: [] },
            pendingPairingJobId: 'mhp_remote_2',
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_remote_2',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            targetPersonId: 99,
            targetPersonName: 'Guest',
            expiresAt: Date.now() + 60_000,
          },
        ],
      })),
      submitPairingInvite: vi.fn(async () => ({ ok: true as const, jobId: 'mhp_remote_2', state: 'invite_issued' as const, expiresAt: Date.now() + 60_000 })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          platform: 'darwin',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(providerLevelWrites).toEqual([
      ['claude-opus-4', 'claude-sonnet-4', 'claude-sonnet-4[1m]'],
    ]);
  });

  it('writes [] and never removes members when PROVIDER_SHARE_LINK_USED cleanup has multiple unknown members', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      pendingInvites: {
        mhp_used: {
          jobId: 'mhp_used',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: 'f'.repeat(64),
          targetPersonId: 50,
          expiresAt: 1_000,
          createdAt: 500,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const setMember = vi.fn();
    const setModelAccess = vi.fn();
    const reportReconcile = vi.fn(async () => ({ ok: true as const, updated: 1 }));

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 10_000,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      })),
      reportMembershipReconcile: reportReconcile,
      revokePairingJob: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      now: () => 10_000,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-1',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [
              { memberId: 'unk-1', displayName: 'U1', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-1' },
              { memberId: 'unk-2', displayName: 'U2', avatarUrl: null, region: 'cn', status: 'active', joinedAt: 'g-2' },
            ],
            requests: [],
            links: [],
          },
        ],
        refreshHost: vi.fn(async () => undefined),
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(async () => {
          throw Object.assign(new Error('used'), { code: 'PROVIDER_SHARE_LINK_USED' });
        }),
        setMember,
        setModelAccess,
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(setMember).not.toHaveBeenCalled();
    expect(setModelAccess).toHaveBeenCalledWith('anthropic', [], 'unk-1');
    expect(setModelAccess).toHaveBeenCalledWith('anthropic', [], 'unk-2');
    expect(fence.isMemberAllowedByFence('sh-1', 'unk-1', 'g-1')).toBe(false);
    expect(reportReconcile).toHaveBeenCalledWith([
      expect.objectContaining({
        sourceId: 'mhs_1',
        personId: 50,
        state: 'manual_conflict',
        lastError: 'ambiguous_unknown_members',
      }),
    ]);
  });

  it('revokes expired remote invites, refreshes remote owned shares on keep, and preserves fence on remote submit rollback LINK_USED', async () => {
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-remote', 'anthropic')]: true },
      pendingInvites: {
        mhp_remote_expired: {
          jobId: 'mhp_remote_expired',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'anthropic',
          shareId: 'sh-remote',
          linkId: '1'.repeat(64),
          targetPersonId: 71,
          expiresAt: 1_000,
          createdAt: 500,
          state: 'active',
        },
        mhp_remote_join: {
          jobId: 'mhp_remote_join',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'anthropic',
          shareId: 'sh-remote',
          linkId: '2'.repeat(64),
          targetPersonId: 72,
          expiresAt: 99_000,
          createdAt: 500,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    let ownedCallCount = 0;
    const revokedLinkIds: string[] = [];
    const invokeManagement = vi.fn(async (_invoke, _deviceId, request) => {
      const cmd = (request as { command: { action: string; linkId?: string } }).command;
      if (cmd.action === 'owned') {
        ownedCallCount += 1;
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'anthropic',
              providerLabel: 'Anthropic',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: ownedCallCount >= 2
                ? [{ memberId: 'mem-remote-new', displayName: 'Guest', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-02T00:00:00.000Z' }]
                : [],
              requests: [],
            },
          ],
        };
      }
      if (cmd.action === 'revoke-link') {
        revokedLinkIds.push(cmd.linkId!);
        if (cmd.linkId === '3'.repeat(64)) {
          throw Object.assign(new Error('used'), { code: 'PROVIDER_SHARE_LINK_USED' });
        }
        return { ok: true };
      }
      if (cmd.action === 'create-link') {
        return { link: 'https://cindy.test/s/rollback', linkId: '3'.repeat(64), expiresAt: new Date(99_000).toISOString() };
      }
      if (cmd.action === 'get-model-access') {
        return { models: [], providerModels: null };
      }
      return { ok: true };
    });

    const remoteInvoke = vi.fn(async () => ({
      ok: true,
      result: { providers: [makeProvider({ id: 'anthropic', remoteInvocationEnabled: true })] },
    }));

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 10_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-remote',
            personId: 72,
            personName: 'Guest',
            cindyMemberId: 'mem-remote-new',
            memberJoinedAt: 10_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'], codex: [], pi: [] },
            pendingPairingJobId: 'mhp_remote_join',
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_remote_rollback',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            targetPersonId: 73,
            targetPersonName: 'Guest 2',
            expiresAt: 99_000,
          },
        ],
      })),
      submitPairingInvite: vi.fn(async () => {
        throw new Error('psb network timeout');
      }),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: 'mhp_remote_expired', state: 'revoked' as const })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 1 })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      now: () => 10_000,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          platform: 'darwin',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(revokedLinkIds).toContain('1'.repeat(64));
    expect(revokedLinkIds).toContain('3'.repeat(64));
    expect(getState().pendingInvites['mhp_remote_expired']).toBeUndefined();
    expect(getState().pendingInvites['mhp_remote_join']).toBeUndefined();
    expect(getState().pendingInvites['mhp_remote_rollback']?.state).toBe('link_used_unclaimed');
    expect(getState().psbMemberPolicies[memberGenerationKey('sh-remote', 'mem-remote-new', '2026-01-02T00:00:00.000Z')]?.ready).toBe(true);
  });

  it('keeps member policy fenced as not-ready when local remove fails so observeOwnedShares never misclassifies as manual', async () => {
    const genKey = memberGenerationKey('sh-1', 'mem-fail', '2026-01-01T00:00:00.000Z');
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-local', 'anthropic')]: true },
      psbMemberPolicies: {
        [genKey]: {
          shareId: 'sh-1',
          memberId: 'mem-fail',
          joinedAt: '2026-01-01T00:00:00.000Z',
          sourceId: 'mhs_1',
          personId: 80,
          ready: true,
          openModelKeys: ['claude-sonnet-4'],
          syncedWireModels: ['claude-sonnet-4'],
          updatedAt: 1_000,
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const ownedShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-fail', displayName: 'Fail', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-01T00:00:00.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];
    const reportReconcile = vi.fn(async () => ({ ok: true as const, updated: 1 }));
    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 10_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 80,
            personName: 'Fail',
            cindyMemberId: 'mem-fail',
            memberJoinedAt: 10_000,
            state: 'removing' as const,
            desiredAction: 'remove' as const,
            openModelKeys: [],
            openWireModels: { 'claude-code': [], codex: [], pi: [] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      reportMembershipReconcile: reportReconcile,
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => ownedShares,
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(async () => {
          throw new Error('x'.repeat(1500));
        }),
        setModelAccess: vi.fn(async () => undefined),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(getState().psbMemberPolicies[genKey]?.ready).toBe(false);
    expect(fence.isMemberAllowedByFence('sh-1', 'mem-fail', '2026-01-01T00:00:00.000Z')).toBe(false);
    await fence.observeOwnedShares(ownedShares);
    expect(getState().manualMemberGenerations).not.toContain(genKey);
    const reported = (reportReconcile.mock.calls[0] as unknown as [Array<{ lastError: string | null }>])[0];
    expect(reported[0]?.lastError?.length).toBe(1000);
  });

  it('preserves offline remote models in syncNow, rejects ineligible setProviderShare, and clears memory state on clear()', async () => {
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-offline', 'anthropic')]: true,
        [sourceSelectionKey('dev-local', 'meka')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncSources = vi.fn(async () => ({
      ok: true as const,
      syncedAt: 20_000,
      sources: [],
      desiredMemberships: [],
      pendingInviteJobs: [],
    }));
    const psb = {
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_offline',
            hostDeviceId: 'dev-offline',
            hostDeviceName: 'Offline Box',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-off',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: false,
            remoteControlReady: false,
            lastSeenAt: 10_000,
            revision: 1,
            models: [
              {
                modelId: 'mhm_1',
                modelKey: 'claude-sonnet-4',
                displayName: 'Claude Sonnet 4',
                agents: { 'claude-code': { wireModelId: 'claude-sonnet-4', contextWindow: 200_000 } },
                globalStatus: 'open' as const,
                defaultAccess: 'whitelist' as const,
                sourcePresent: true,
                grantedUserCount: 1,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      syncSources,
      toggleSourceShare: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({ id: 'meka', name: 'Cindy Meka' }),
        makeProvider({ id: 'xd', name: 'XD' }),
      ],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-offline',
          name: 'Offline Box',
          platform: 'linux',
          online: false,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    const sentSources = (syncSources.mock.calls[0] as unknown as [{ sources: Array<{ hostDeviceId: string; localProviderId: string; models: unknown[] }> }])[0].sources;
    expect(sentSources.find((s) => s.localProviderId === 'meka')).toBeUndefined();
    expect(sentSources.find((s) => s.hostDeviceId === 'dev-offline')?.models).toEqual([
      {
        modelKey: 'claude-sonnet-4',
        displayName: 'Claude Sonnet 4',
        agents: { 'claude-code': { wireModelId: 'claude-sonnet-4', contextWindow: 200_000 } },
      },
    ]);

    await expect(
      reconciler.setProviderShare({ hostDeviceId: 'dev-local', localProviderId: 'xd', enabled: true }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_SHAREABLE' });
    expect(getState().selectedSources[sourceSelectionKey('dev-local', 'xd')]).toBeUndefined();

    expect(reconciler.getHubState(null).activeSourceCount).toBe(1);
    expect(reconciler.getHubState(null).lastSyncAt).toBe(20_000);
    reconciler.clear();
    expect(reconciler.getHubState(null).activeSourceCount).toBe(0);
    expect(reconciler.getHubState(null).lastSyncAt).toBeNull();
  });

  it('sanitizes non-positive integer contextWindow/maxOutput and empty defaultEffort in extractProviderHubModels', () => {
    const provider = makeProvider({
      agents: ['claude-code'],
      models: {
        'claude-code': [
          {
            id: 'claude-sonnet-4',
            name: 'Claude Sonnet 4',
            contextWindow: 0,
            maxOutput: -10,
            efforts: ['high', '   ' as never],
            defaultEffort: '' as never,
          },
          {
            id: 'claude-opus-4',
            name: 'Claude Opus 4',
            contextWindow: 200_000,
            maxOutput: 16_384,
            efforts: ['medium', 'high'],
            defaultEffort: 'high',
          },
        ],
      },
    });
    const extracted = extractProviderHubModels(provider);
    const sonnet = extracted.find((m) => m.modelKey === 'claude-sonnet-4')?.agents['claude-code'];
    expect(sonnet).toEqual({ wireModelId: 'claude-sonnet-4', efforts: ['high'] });
    const opus = extracted.find((m) => m.modelKey === 'claude-opus-4')?.agents['claude-code'];
    expect(opus).toEqual({
      wireModelId: 'claude-opus-4',
      contextWindow: 200_000,
      maxOutput: 16_384,
      efforts: ['medium', 'high'],
      defaultEffort: 'high',
    });
  });

  it('classifies provider kinds accurately and checks connection before remoteInvocationEnabled', () => {
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'anthropic', auth: { method: 'oauth', native: 'claude' } }))).toBe('subscription');
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'openai', auth: { method: 'apiKey' } }))).toBe('api');
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'xai', auth: { method: 'oauth', native: 'xai' } }))).toBe('subscription');
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'meka', auth: { method: 'managed' } }))).toBe('managed');
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'cindy-local-ollama', auth: { method: 'none' } }))).toBe('local');
    expect(classifyMekaHubProviderKind(makeProvider({ id: 'my-pool' }), { isGroup: true })).toBe('group');

    expect(
      evaluateProviderShareEligibility(
        makeProvider({ id: 'openai', connected: false, remoteInvocationEnabled: false }),
        { isLocal: true },
      ),
    ).toMatchObject({
      shareable: false,
      unshareableReason: '供应商未连接或无可用模型',
      providerKind: 'api',
    });

    expect(
      evaluateProviderShareEligibility(
        makeProvider({ id: 'anthropic', auth: { method: 'oauth', native: 'claude' }, connected: true, remoteInvocationEnabled: false }),
        { isLocal: true },
      ),
    ).toMatchObject({
      shareable: true,
      unshareableReason: null,
      warning: '开启共享时将自动启用该供应商的远程调用',
      providerKind: 'subscription',
    });

    expect(
      evaluateProviderShareEligibility(
        makeProvider({ id: 'anthropic', auth: { method: 'oauth', native: 'claude' }, connected: true, remoteInvocationEnabled: false }),
        { isLocal: false },
      ),
    ).toMatchObject({
      shareable: false,
      unshareableReason: '该远端设备未开启远程调用，请先在该设备开启远程调用后共享',
      providerKind: 'subscription',
    });
  });

  it('auto-enables local remote invocation on setProviderShare and respects isLocalProviderGroup', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
    });
    const fence = createPendingJoinFenceEngine(port);
    const enabledCalls: string[] = [];
    let remoteEnabled = false;
    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 30_000,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({
          id: 'anthropic',
          name: 'Anthropic',
          auth: { method: 'oauth', native: 'claude' },
          connected: true,
          remoteInvocationEnabled: remoteEnabled,
        }),
        makeProvider({
          id: 'my-group',
          name: 'Team Pool',
          connected: true,
          remoteInvocationEnabled: true,
        }),
      ],
      isLocalProviderGroup: (id) => id === 'my-group',
      hasGroupThirdPartyShare: (id) => id === 'my-group',
      enableLocalRemoteInvocation: async (providerId) => {
        enabledCalls.push(providerId);
        remoteEnabled = true;
      },
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const initial = await reconciler.listDevicesAndProviders();
    const localProviders = initial.devices[0]?.providers ?? [];
    expect(localProviders.find((p) => p.localProviderId === 'anthropic')).toMatchObject({
      providerKind: 'subscription',
      shareable: true,
      warning: '开启共享时将自动启用该供应商的远程调用',
    });
    expect(localProviders.find((p) => p.localProviderId === 'my-group')).toMatchObject({
      providerKind: 'group',
      shareable: true,
      warning: '该供应商组包含第三方共享成员，仅自有成员可对外提供服务',
    });

    await reconciler.setProviderShare({
      hostDeviceId: 'dev-local',
      localProviderId: 'anthropic',
      enabled: true,
    });
    expect(enabledCalls).toEqual(['anthropic']);
  });

  it('probes remote devices in parallel with bounded timeout so one unresponsive device does not block healthy ones', async () => {
    const { port } = createMemoryPort(createDefaultMekaProviderHubState());
    const fence = createPendingJoinFenceEngine(port);
    const psb = {
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_hung',
            hostDeviceId: 'dev-hang',
            hostDeviceName: 'Hung Remote',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-hung',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: false,
            lastSeenAt: 10_000,
            revision: 1,
            models: [],
            memberCount: 0,
            syncedMemberCount: 0,
          },
        ],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const remoteInvoke = vi.fn(async (deviceId: string) => {
      if (deviceId === 'dev-hang' || deviceId === 'dev-hang-empty') {
        return await new Promise<never>(() => undefined);
      }
      return {
        ok: true,
        result: {
          providers: [
            makeProvider({ id: 'openai', name: 'OpenAI', auth: { method: 'apiKey' }, remoteInvocationEnabled: true }),
          ],
        },
      };
    });
    const invokeManagement = vi.fn(async (_invoke, deviceId: string) => {
      if (deviceId === 'dev-hang' || deviceId === 'dev-hang-empty') {
        return await new Promise<never>(() => undefined);
      }
      return { ready: true, shares: [] };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      remoteProbeTimeoutMs: 50,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-hang',
          name: 'Hung Remote',
          platform: 'darwin',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-hang-empty',
          name: 'Hung Empty Remote',
          platform: 'darwin',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-fast',
          name: 'Healthy Remote',
          platform: 'linux',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const startedAt = Date.now();
    const view = await reconciler.listDevicesAndProviders();
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeLessThan(1_000);

    const hungDevice = view.devices.find((d) => d.deviceId === 'dev-hang');
    const hungEmptyDevice = view.devices.find((d) => d.deviceId === 'dev-hang-empty');
    const fastDevice = view.devices.find((d) => d.deviceId === 'dev-fast');
    expect(hungDevice).toMatchObject({
      remoteControlReady: false,
      remoteControlReason: '远端设备响应超时',
    });
    expect(hungEmptyDevice).toBeUndefined();
    expect(fastDevice).toMatchObject({
      remoteControlReady: true,
      remoteControlReason: null,
    });
    expect(fastDevice?.providers[0]).toMatchObject({
      localProviderId: 'openai',
      providerKind: 'api',
      shareable: true,
    });
  });

  it('filters inactive noise providers and empty/offline remote devices and sorts visible remote devices', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      selectedSources: {
        [sourceSelectionKey('dev-local', 'local-selected-disconnected')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const makePsbSource = (hostDeviceId: string, hostDeviceName: string, localProviderId: string) => ({
      sourceId: `mhs_${hostDeviceId}_${localProviderId}`,
      hostDeviceId,
      hostDeviceName,
      isRemoteUpstream: hostDeviceId !== 'dev-local',
      controllerDeviceId: 'dev-local',
      localProviderId,
      providerName: localProviderId,
      providerKind: 'api' as const,
      cindyShareId: `sh_${localProviderId}`,
      shareEnabled: true,
      adminStatus: 'open' as const,
      hostOnline: false,
      remoteControlReady: false,
      lastSeenAt: 10_000,
      revision: 1,
      models: [],
      memberCount: 0,
      syncedMemberCount: 0,
    });
    const psb = {
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          makePsbSource('dev-local', 'Local PC', 'local-psb-disconnected'),
          makePsbSource('dev-offline-managed', 'Z-Offline Managed', 'anthropic'),
          makePsbSource('dev-norc-managed', 'B-Online NoRC Managed', 'openai'),
        ],
      })),
    } as unknown as MekaProviderHubPsbClient;

    const remoteInvoke = vi.fn(async (deviceId: string) => {
      if (deviceId === 'dev-empty-online') {
        return {
          ok: true,
          result: {
            providers: [
              makeProvider({ id: 'disconnected-template', connected: false }),
              makeProvider({ id: 'alias-template', connected: true, subscriptionPoolAlias: true }),
            ],
          },
        };
      }
      if (deviceId === 'dev-online-unshareable') {
        return {
          ok: true,
          result: {
            providers: [
              makeProvider({ id: 'openai', name: 'OpenAI', connected: true, remoteInvocationEnabled: false }),
              makeProvider({ id: 'xai', name: 'xAI', connected: false, remoteInvocationEnabled: false }),
            ],
          },
        };
      }
      if (deviceId === 'dev-shareable-b' || deviceId === 'dev-shareable-a') {
        return {
          ok: true,
          result: {
            providers: [
              makeProvider({ id: 'anthropic', name: 'Anthropic', connected: true, remoteInvocationEnabled: true }),
              makeProvider({ id: 'gemini', name: 'Gemini', connected: false }),
            ],
          },
        };
      }
      return { ok: true, result: { providers: [] } };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({ id: 'anthropic', name: 'Anthropic', connected: true }),
        makeProvider({ id: 'meka', name: 'Cindy Meka', connected: true, auth: { method: 'managed' } }),
        makeProvider({ id: 'unconfigured', name: 'Unconfigured', connected: false }),
        makeProvider({ id: 'removed-p', name: 'Removed', connected: true, removed: true }),
        makeProvider({ id: 'hidden-p', name: 'Hidden', connected: true, hidden: true }),
        makeProvider({ id: 'suspended-p', name: 'Suspended', connected: true, suspended: true }),
        makeProvider({ id: 'no-agents', name: 'No Agents', connected: true, agents: [] }),
        makeProvider({ id: 'pool-alias', name: 'Alias', connected: true, subscriptionPoolAlias: true }),
        makeProvider({ id: 'local-psb-disconnected', name: 'PSB Disconnected', connected: false }),
        makeProvider({ id: 'local-selected-disconnected', name: 'Selected Disconnected', connected: false }),
      ],
      listRemoteDevices: async () => [
        { deviceId: 'dev-offline-noise', name: 'Offline Noise', platform: 'win32', online: false, isSelf: false, remoteControlEnabled: true } as never,
        { deviceId: 'dev-offline-managed', name: 'Z-Offline Managed', platform: 'win32', online: false, isSelf: false, remoteControlEnabled: true } as never,
        { deviceId: 'dev-norc-noise', name: 'Online NoRC Noise', platform: 'darwin', online: true, isSelf: false, remoteControlEnabled: false } as never,
        { deviceId: 'dev-norc-managed', name: 'B-Online NoRC Managed', platform: 'darwin', online: true, isSelf: false, remoteControlEnabled: false } as never,
        { deviceId: 'dev-empty-online', name: 'Empty Online', platform: 'linux', online: true, isSelf: false, remoteControlEnabled: true } as never,
        { deviceId: 'dev-online-unshareable', name: 'A-Online Unshareable', platform: 'linux', online: true, isSelf: false, remoteControlEnabled: true } as never,
        { deviceId: 'dev-shareable-b', name: 'B-Shareable', platform: 'linux', online: true, isSelf: false, remoteControlEnabled: true } as never,
        { deviceId: 'dev-shareable-a', name: 'A-Shareable', platform: 'linux', online: true, isSelf: false, remoteControlEnabled: true } as never,
      ],
      remoteInvoke,
      invokeManagement: vi.fn(async () => ({ ready: true, shares: [] })),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const view = await reconciler.listDevicesAndProviders();
    const localIds = view.devices[0]?.providers.map((p) => p.localProviderId);
    expect(localIds).toEqual([
      'anthropic',
      'meka',
      'local-psb-disconnected',
      'local-selected-disconnected',
    ]);

    const visibleRemoteIds = view.devices.slice(1).map((d) => d.deviceId);
    expect(visibleRemoteIds).toEqual([
      'dev-shareable-a',
      'dev-shareable-b',
      'dev-online-unshareable',
      'dev-norc-managed',
      'dev-offline-managed',
    ]);
    expect(view.devices.find((d) => d.deviceId === 'dev-online-unshareable')?.providers.map((p) => p.localProviderId)).toEqual(['openai']);
    expect(view.devices.find((d) => d.deviceId === 'dev-shareable-a')?.providers.map((p) => p.localProviderId)).toEqual(['anthropic']);
  });

  it('evaluates plugin engine eligibility, extracts acp models, and expands open wire models safely', () => {
    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ models: [], hostModelRouting: { protocols: ['anthropic-messages'] } }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, providerKind: 'plugin' });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ providerId: 'acp-plugin:antigravity:agy@anthropic' }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, providerKind: 'plugin' });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ accountProviderOf: 'antigravity:agy' }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, providerKind: 'plugin' });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ availability: { state: 'unavailable' } }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, providerKind: 'plugin' });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ suspended: true }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, providerKind: 'plugin' });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ remoteUse: { supported: true, enabled: true, shareSupported: false } }),
        { isLocal: true },
      ),
    ).toMatchObject({
      shareable: false,
      unshareableReason: '该插件引擎不支持跨用户远程共享',
      providerKind: 'plugin',
    });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ remoteUse: { supported: true, enabled: false, shareSupported: true } }),
        { isLocal: false },
      ),
    ).toMatchObject({
      shareable: false,
      unshareableReason: '该远端设备未开启插件引擎远程调用，请先在该设备开启远程调用后共享',
      providerKind: 'plugin',
    });

    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ remoteUse: { supported: true, enabled: false, shareSupported: true } }),
        { isLocal: true },
      ),
    ).toMatchObject({
      shareable: true,
      warning: '开启共享时将自动启用该插件引擎的远程调用',
      providerKind: 'plugin',
    });

    const engineWithDisabled = makePluginEngine({
      models: [
        { id: 'default', displayName: 'Default' },
        { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', efforts: ['medium', 'high'], defaultEffort: 'high' },
        { id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5', efforts: ['high'] },
      ],
      disabledModels: [{ id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5' }],
    });
    expect(extractPluginEngineHubModels(engineWithDisabled)).toEqual([
      {
        modelKey: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        agents: {
          acp: {
            wireModelId: 'gemini-2.5-pro',
            contextWindow: 1_000_000,
            efforts: ['medium', 'high'],
            defaultEffort: 'high',
          },
        },
      },
    ]);

    expect(
      expandOpenWireModelsForPluginEngine(
        engineWithDisabled,
        ['gemini-2.5-pro', 'claude-sonnet-4-5', 'default'],
        { acp: ['gemini-2.5-pro', 'claude-sonnet-4-5', 'default'] },
      ),
    ).toEqual(['gemini-2.5-pro']);

    expect(
      expandOpenWireModelsForPluginEngine(engineWithDisabled, ['gemini-2.5-pro'], {}),
    ).toEqual(['gemini-2.5-pro']);
  });

  it('lists, auto-enables remoteUse, syncs acp models, and reconciles local & remote acp-plugin shares without empty fallback', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'acp-plugin:antigravity:agy')]: true,
        [sourceSelectionKey('dev-remote', 'acp-plugin:antigravity:agy')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    let localEngineRemoteEnabled = false;
    const autoEnabledKeys: string[] = [];
    const localModelAccessCalls: Array<[string, unknown, string | undefined]> = [];
    const remoteManagementCalls: Array<Record<string, unknown>> = [];

    const localShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-local-agy',
        providerId: 'acp-plugin:antigravity:agy',
        providerLabel: 'Antigravity',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          {
            memberId: 'mem-local-1',
            displayName: 'Guest Local',
            avatarUrl: null,
            region: 'cn',
            status: 'active',
            joinedAt: '2026-01-02T00:00:00.000Z',
          },
        ],
        requests: [],
        links: [],
      },
    ];

    const syncSources = vi.fn(async () => ({
      ok: true as const,
      syncedAt: 50_000,
      sources: [],
      desiredMemberships: [
        {
          sourceId: 'mhs_local_agy',
          hostDeviceId: 'dev-local',
          localProviderId: 'acp-plugin:antigravity:agy',
          cindyShareId: 'sh-local-agy',
          personId: 101,
          personName: 'Guest Local',
          cindyMemberId: 'mem-local-1',
          memberJoinedAt: 50_000,
          state: 'guest_joined' as const,
          desiredAction: 'keep' as const,
          openModelKeys: ['gemini-2.5-pro'],
          openWireModels: { acp: ['gemini-2.5-pro'] },
          pendingPairingJobId: null,
        },
        {
          sourceId: 'mhs_remote_agy',
          hostDeviceId: 'dev-remote',
          localProviderId: 'acp-plugin:antigravity:agy',
          cindyShareId: 'sh-remote-agy',
          personId: 102,
          personName: 'Guest Remote',
          cindyMemberId: 'mem-remote-1',
          memberJoinedAt: 50_000,
          state: 'guest_joined' as const,
          desiredAction: 'keep' as const,
          openModelKeys: ['gemini-2.5-pro'],
          openWireModels: { acp: ['gemini-2.5-pro'] },
          pendingPairingJobId: null,
        },
      ],
      pendingInviteJobs: [
        {
          jobId: 'mhp_remote_agy',
          sourceId: 'mhs_remote_agy',
          hostDeviceId: 'dev-remote',
          localProviderId: 'acp-plugin:antigravity:agy',
          targetPersonId: 103,
          targetPersonName: 'Guest Invite',
          expiresAt: 99_000,
        },
      ],
    }));

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources,
      submitPairingInvite: vi.fn(async () => ({ ok: true as const })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 2 })),
    } as unknown as MekaProviderHubPsbClient;

    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true, result: { providers: [] } };
      }
      if (channel === PLUGIN_ENGINES_INVOKE.LIST) {
        return {
          ok: true,
          result: [
            makePluginEngine({
              key: 'antigravity:agy',
              providerId: 'acp-plugin:antigravity:agy',
              remoteUse: { supported: true, enabled: true, shareSupported: true },
            }),
            makePluginEngine({
              key: 'cursor:agent',
              providerId: 'acp-plugin:cursor:agent',
              name: 'Cursor Remote Off',
              remoteUse: { supported: true, enabled: false, shareSupported: true },
            }),
            makePluginEngine({
              key: 'relay:only',
              providerId: 'acp-plugin:relay:only',
              name: 'Host Relay',
              models: [],
              hostModelRouting: { protocols: ['anthropic-messages'] },
            }),
          ],
        };
      }
      return { ok: false, error: { message: 'unsupported' } };
    });

    const invokeManagement = vi.fn(async (_invoke, _deviceId, request) => {
      const cmd = (request as { command: Record<string, unknown> }).command;
      remoteManagementCalls.push(cmd);
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote-agy',
              providerId: 'acp-plugin:antigravity:agy',
              providerLabel: 'Antigravity',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [
                {
                  memberId: 'mem-remote-1',
                  displayName: 'Guest Remote',
                  avatarUrl: null,
                  region: 'cn',
                  status: 'active',
                  joinedAt: '2026-01-02T00:00:00.000Z',
                },
              ],
              requests: [],
            },
          ],
        };
      }
      if (cmd.action === 'get-model-access') {
        return { models: [], providerModels: null };
      }
      if (cmd.action === 'create-link') {
        return { link: 'https://cindy.test/s/agy', linkId: '9'.repeat(64), expiresAt: new Date(99_000).toISOString() };
      }
      return { ok: true };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      now: () => 50_000,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listLocalPluginEngines: () => [
        makePluginEngine({
          key: 'antigravity:agy',
          providerId: 'acp-plugin:antigravity:agy',
          remoteUse: { supported: true, enabled: localEngineRemoteEnabled, shareSupported: true },
        }),
        makePluginEngine({
          key: 'antigravity:agy-acct',
          providerId: 'acp-plugin:antigravity:agy-acct',
          accountProviderOf: 'antigravity:agy',
        }),
        makePluginEngine({
          key: 'offline:eng',
          providerId: 'acp-plugin:offline:eng',
          availability: { state: 'unavailable' },
        }),
      ],
      enableLocalPluginEngineRemoteUse: async (key) => {
        autoEnabledKeys.push(key);
        localEngineRemoteEnabled = true;
      },
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Box',
          platform: 'linux',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => localShares,
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: async (providerId, models, memberId) => {
          localModelAccessCalls.push([providerId, models, memberId]);
        },
        notifyMemberReady: vi.fn(),
      },
    });

    const listed = await reconciler.listDevicesAndProviders();
    expect(listed.devices[0]?.providers).toHaveLength(1);
    expect(listed.devices[0]?.providers[0]).toMatchObject({
      localProviderId: 'acp-plugin:antigravity:agy',
      providerKind: 'plugin',
      shareable: true,
      warning: '开启共享时将自动启用该插件引擎的远程调用',
    });
    const remoteProviders = listed.devices[1]?.providers ?? [];
    expect(remoteProviders.map((p) => p.localProviderId)).toEqual([
      'acp-plugin:antigravity:agy',
      'acp-plugin:cursor:agent',
    ]);
    expect(remoteProviders[1]).toMatchObject({
      providerKind: 'plugin',
      shareable: false,
      unshareableReason: '该远端设备未开启插件引擎远程调用，请先在该设备开启远程调用后共享',
    });

    await reconciler.setProviderShare({
      hostDeviceId: 'dev-local',
      localProviderId: 'acp-plugin:antigravity:agy',
      enabled: true,
    });
    expect(autoEnabledKeys).toEqual(['antigravity:agy']);

    const syncedPayload = (syncSources.mock.calls[0] as unknown as [{ sources: Array<{ hostDeviceId: string; localProviderId: string; providerKind: string; models: Array<{ modelKey: string; agents: Record<string, unknown> }> }> }])[0].sources;
    const localAgySync = syncedPayload.find((s) => s.hostDeviceId === 'dev-local' && s.localProviderId === 'acp-plugin:antigravity:agy');
    expect(localAgySync?.providerKind).toBe('plugin');
    expect(localAgySync?.models.find((m) => m.modelKey === 'gemini-2.5-pro')?.agents['acp']).toEqual({
      wireModelId: 'gemini-2.5-pro',
      contextWindow: 1_000_000,
      efforts: ['medium', 'high'],
      defaultEffort: 'high',
    });

    expect(localModelAccessCalls).toContainEqual(['acp-plugin:antigravity:agy', ['gemini-2.5-pro'], 'mem-local-1']);

    const remoteMemberAccessSet = remoteManagementCalls.find(
      (cmd) => cmd.action === 'set-model-access' && cmd.providerId === 'acp-plugin:antigravity:agy' && cmd.memberId === 'mem-remote-1',
    );
    expect(remoteMemberAccessSet).toMatchObject({ models: ['gemini-2.5-pro'] });

    const remoteProviderTighten = remoteManagementCalls.find(
      (cmd) => cmd.action === 'set-model-access' && cmd.providerId === 'acp-plugin:antigravity:agy' && cmd.memberId === undefined,
    );
    expect(remoteProviderTighten).toMatchObject({ models: ['gemini-2.5-pro'] });
  });

  it('skips membership ACL write and synced report on transient missing target snapshot and prevents acp-plugin provider shadowing', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'acp-plugin:antigravity:agy')]: true,
        [sourceSelectionKey('dev-remote', 'acp-plugin:antigravity:agy')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const localModelAccessSet = vi.fn();
    const remoteModelAccessCalls: Array<Record<string, unknown>> = [];
    const reportReconcile = vi.fn(async () => ({ ok: true as const, updated: 0 }));

    const psb = {
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 60_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_local_missing',
            hostDeviceId: 'dev-local',
            localProviderId: 'acp-plugin:missing:engine',
            cindyShareId: 'sh-local-miss',
            personId: 201,
            personName: 'Local Guest',
            cindyMemberId: 'mem-local-miss',
            memberJoinedAt: 60_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['gemini-2.5-pro'],
            openWireModels: { acp: ['gemini-2.5-pro'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_remote_timeout',
            hostDeviceId: 'dev-remote',
            localProviderId: 'acp-plugin:antigravity:agy',
            cindyShareId: 'sh-remote-agy',
            personId: 202,
            personName: 'Remote Guest',
            cindyMemberId: 'mem-remote-1',
            memberJoinedAt: 60_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['gemini-2.5-pro'],
            openWireModels: { acp: ['gemini-2.5-pro'] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      reportMembershipReconcile: reportReconcile,
    } as unknown as MekaProviderHubPsbClient;

    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true, result: { providers: [] } };
      }
      if (channel === PLUGIN_ENGINES_INVOKE.LIST) {
        return await new Promise<never>(() => undefined);
      }
      return { ok: false, error: { message: 'unsupported' } };
    });

    const invokeManagement = vi.fn(async (_invoke, _deviceId, request) => {
      const cmd = (request as { command: Record<string, unknown> }).command;
      if (cmd.action === 'set-model-access') {
        remoteModelAccessCalls.push(cmd);
      }
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote-agy',
              providerId: 'acp-plugin:antigravity:agy',
              providerLabel: 'Antigravity',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [
                {
                  memberId: 'mem-remote-1',
                  displayName: 'Remote Guest',
                  avatarUrl: null,
                  region: 'cn',
                  status: 'active',
                  joinedAt: '2026-01-02T00:00:00.000Z',
                },
              ],
              requests: [],
            },
          ],
        };
      }
      return { ok: true };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      remoteProbeTimeoutMs: 40,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({ id: 'acp-plugin:antigravity:agy', name: 'Shadow Entry', connected: true }),
      ],
      listLocalPluginEngines: () => [
        makePluginEngine({ key: 'antigravity:agy', providerId: 'acp-plugin:antigravity:agy', name: 'Antigravity Engine' }),
      ],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Box',
          platform: 'linux',
          online: true,
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke,
      invokeManagement,
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-local-miss',
            providerId: 'acp-plugin:missing:engine',
            providerLabel: 'Missing Engine',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [
              {
                memberId: 'mem-local-miss',
                displayName: 'Local Guest',
                avatarUrl: null,
                region: 'cn',
                status: 'active',
                joinedAt: '2026-01-02T00:00:00.000Z',
              },
            ],
            requests: [],
            links: [],
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: localModelAccessSet,
        notifyMemberReady: vi.fn(),
      },
    });

    const listed = await reconciler.listDevicesAndProviders();
    expect(listed.devices[0]?.providers).toHaveLength(1);
    expect(listed.devices[0]?.providers[0]).toMatchObject({
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Antigravity Engine',
      providerKind: 'plugin',
      shareable: true,
    });

    await reconciler.syncNow();
    expect(localModelAccessSet).not.toHaveBeenCalled();
    expect(remoteModelAccessCalls).toHaveLength(0);
    expect(reportReconcile).not.toHaveBeenCalled();
  });

  it('coalesces concurrent syncNow calls via single-flight resyncRequested and emits state notifications', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    let currentTime = 1_700_000_000_000;
    let firstSyncGateResolve: (() => void) | null = null;
    let syncCallCount = 0;
    const syncSources = vi.fn(async () => {
      syncCallCount += 1;
      if (syncCallCount === 1) {
        await new Promise<void>((resolve) => {
          firstSyncGateResolve = resolve;
        });
      }
      currentTime += 1_000;
      return {
        ok: true as const,
        syncedAt: currentTime,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      };
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources,
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(async () => ({ ok: true as const, sourceId: 'mhs_1', shareEnabled: true, revision: 1 })),
      deleteSource: vi.fn(async () => ({ ok: true as const, sourceId: 'mhs_1', deleted: true as const })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => currentTime,
    });

    const observedStates: MekaProviderHubSharerStateSnapshot[] = [];
    const unsubscribe = reconciler.onStateChanged((snapshot) => {
      observedStates.push(snapshot);
    });

    const firstCall = reconciler.syncNow();
    await vi.waitFor(() => {
      expect(syncCallCount).toBe(1);
      expect(firstSyncGateResolve).not.toBeNull();
    });

    const secondCall = reconciler.syncNow();
    const thirdCall = reconciler.syncNow();
    expect(secondCall).toBe(firstCall);
    expect(thirdCall).toBe(firstCall);

    firstSyncGateResolve!();
    await Promise.all([firstCall, secondCall, thirdCall]);

    expect(syncSources).toHaveBeenCalledTimes(2);
    expect(observedStates[0]?.syncing).toBe(true);
    expect(observedStates.at(-1)).toMatchObject({
      hubEnabled: true,
      syncing: false,
      lastSyncAt: currentTime,
      lastSyncError: null,
    });

    await reconciler.setHubEnabled(false);
    expect(observedStates.at(-1)?.hubEnabled).toBe(false);

    await reconciler.removeSource('mhs_1');
    expect(psb.deleteSource).toHaveBeenCalledWith('mhs_1');

    unsubscribe();
  });

  it('sets remoteControlReady false and filters sourcePresent === false models on offline fallback without unknown strict fields', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-remote-off', 'anthropic')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_005_000,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        };
      }),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_remote_1',
            hostDeviceId: 'dev-remote-off',
            hostDeviceName: 'Remote Offline Mac',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'api' as const,
            cindyShareId: 'sh-rem-1',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: false,
            remoteControlReady: false,
            lastSeenAt: 1_700_000_000_000,
            revision: 3,
            models: [
              {
                modelId: 'm-live',
                modelKey: 'claude-sonnet-4-5',
                displayName: 'Claude Sonnet 4.5',
                agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
                sourcePresent: true,
              },
              {
                modelId: 'm-gone',
                modelKey: 'claude-removed-old',
                displayName: 'Claude Removed Old',
                agents: { 'claude-code': { wireModelId: 'claude-removed-old' } },
                sourcePresent: false,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote-off',
          name: 'Remote Offline Mac',
          online: false,
          platform: 'darwin',
          isCurrent: false,
          capabilities: [],
        } as never,
      ],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const reported = syncedPayloads[0]!.sources.find(
      (source) => source.hostDeviceId === 'dev-remote-off' && source.localProviderId === 'anthropic',
    );
    expect(reported).toBeDefined();
    expect(reported?.hostOnline).toBe(false);
    expect(reported?.remoteControlReady).toBe(false);
    expect(reported?.models.map((model) => model.modelKey)).toEqual(['claude-sonnet-4-5']);
    expect(Object.keys(reported ?? {}).sort()).toEqual([
      'cindyShareId',
      'hostDeviceId',
      'hostDeviceName',
      'hostOnline',
      'isRemoteUpstream',
      'localProviderId',
      'models',
      'providerKind',
      'providerName',
      'remoteControlReady',
      'shareEnabled',
    ]);
  });

  it('requests non-blocking auto-sync from listDevicesAndProviders when hub is enabled and stale', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
    });
    const fence = createPendingJoinFenceEngine(port);
    let currentTime = 10_000;
    const onAutoSyncRequested = vi.fn();
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: currentTime,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      onAutoSyncRequested,
      now: () => currentTime,
    });

    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).toHaveBeenCalledTimes(1);

    await reconciler.syncNow();
    onAutoSyncRequested.mockClear();

    currentTime += 3_000;
    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).not.toHaveBeenCalled();

    currentTime += 3_000;
    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).toHaveBeenCalledTimes(1);
  });

  it('never bypasses exponential backoff or loops when syncNow fails and listDevicesAndProviders runs passively or actively', async () => {
    vi.useFakeTimers();
    try {
      const { port } = createMemoryPort({
        ...createDefaultMekaProviderHubState(),
        hubEnabled: true,
      });
      const fence = createPendingJoinFenceEngine(port);
      let currentTime = 50_000;
      const syncSources = vi.fn(async () => {
        throw new Error('PSB_503');
      });
      const psb: MekaProviderHubPsbClient = {
        getCatalog: vi.fn(),
        getPendingPairings: vi.fn(),
        claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
        syncSources,
        getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
        toggleSourceShare: vi.fn(),
        deleteSource: vi.fn(),
        reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
        reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
        submitPairingInvite: vi.fn(),
        revokePairingJob: vi.fn(),
      };

      const onAutoSyncRequested = vi.fn();
      let scheduler: ReturnType<typeof createMekaHubAutoSyncScheduler> | null = null;
      const reconciler = createSharerReconciler({
        statePort: port,
        fence,
        psb,
        getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
        getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
        listLocalProviders: async () => [],
        listRemoteDevices: async () => [],
        remoteInvoke: vi.fn(),
        localShare: {
          getOwnedSnapshot: () => [],
          refreshHost: async () => undefined,
          createSilentLink: vi.fn(),
          revokeLink: vi.fn(),
          setMember: vi.fn(),
          setModelAccess: vi.fn(),
          notifyMemberReady: vi.fn(),
        },
        onAutoSyncRequested: (reason) => {
          onAutoSyncRequested(reason);
          scheduler?.schedule(reason, 0);
        },
        now: () => currentTime,
      });

      scheduler = createMekaHubAutoSyncScheduler({
        canSync: () => true,
        runSync: async () => {
          await reconciler.syncNow();
        },
      });

      const passiveListCalls: Promise<unknown>[] = [];
      const unsubscribe = reconciler.onStateChanged(() => {
        passiveListCalls.push(reconciler.listDevicesAndProviders({ passive: true }));
      });

      scheduler.schedule('initial', 0);
      await vi.advanceTimersByTimeAsync(0);
      await Promise.all(passiveListCalls);
      expect(syncSources).toHaveBeenCalledTimes(1);
      expect(onAutoSyncRequested).not.toHaveBeenCalled();

      currentTime += 10_000;
      await reconciler.listDevicesAndProviders({ passive: true });
      await reconciler.listDevicesAndProviders();
      expect(onAutoSyncRequested).not.toHaveBeenCalled();
      expect(syncSources).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0] - 1);
      expect(syncSources).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(syncSources).toHaveBeenCalledTimes(2);

      unsubscribe();
      scheduler.cancelPending();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-trigger auto-sync when PSB syncedAt lags local clock by 60s or when post-sync probe takes over 6s', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
    });
    const fence = createPendingJoinFenceEngine(port);
    let currentTime = 1_700_000_100_000;
    let mySourcesCalls = 0;
    const onAutoSyncRequested = vi.fn();
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: currentTime - 60_000,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => {
        mySourcesCalls += 1;
        if (mySourcesCalls === 2) {
          currentTime += 7_000;
        }
        return { ok: true as const, sources: [] };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      onAutoSyncRequested,
      now: () => currentTime,
    });

    await reconciler.syncNow();
    expect(mySourcesCalls).toBe(2);

    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).not.toHaveBeenCalled();

    currentTime += 4_999;
    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).not.toHaveBeenCalled();

    currentTime += 2;
    await reconciler.listDevicesAndProviders({ passive: true });
    expect(onAutoSyncRequested).not.toHaveBeenCalled();

    await reconciler.listDevicesAndProviders();
    expect(onAutoSyncRequested).toHaveBeenCalledTimes(1);
  });
});

describe('createMekaHubAutoSyncScheduler', () => {
  it('increments consecutiveFailures only once when schedule fires concurrently during a failing runSync', async () => {
    vi.useFakeTimers();
    try {
      let rejectRun: ((error: Error) => void) | null = null;
      const runSync = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRun = reject;
          }),
      );
      const retryDelays: number[] = [];
      const scheduler = createMekaHubAutoSyncScheduler({
        canSync: () => true,
        runSync,
        onSyncError: (_error, retryDelayMs) => {
          retryDelays.push(retryDelayMs);
        },
      });

      scheduler.schedule('first', 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(runSync).toHaveBeenCalledTimes(1);

      scheduler.schedule('second', 0);
      scheduler.schedule('third', 0);
      await vi.advanceTimersByTimeAsync(100);
      expect(runSync).toHaveBeenCalledTimes(1);

      rejectRun!(new Error('boom'));
      await vi.advanceTimersByTimeAsync(0);
      expect(scheduler.getConsecutiveFailures()).toBe(1);
      expect(retryDelays).toEqual([MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0]]);
      expect(runSync).toHaveBeenCalledTimes(1);

      scheduler.cancelPending();
    } finally {
      vi.useRealTimers();
    }
  });
  it('debounces rapid events and retries failures with exponential backoff until reset or recovery', async () => {
    vi.useFakeTimers();
    try {
      const retryDelays: number[] = [];
      let shouldFail = true;
      const runSync = vi.fn(async () => {
        if (shouldFail) {
          throw new Error('network down');
        }
      });

      const scheduler = createMekaHubAutoSyncScheduler({
        canSync: () => true,
        runSync,
        onSyncError: (_error, retryDelayMs) => {
          retryDelays.push(retryDelayMs);
        },
      });

      scheduler.schedule('local-catalog');
      vi.advanceTimersByTime(400);
      scheduler.schedule('provider-disable');
      vi.advanceTimersByTime(400);
      scheduler.schedule('plugin-engines');
      expect(runSync).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS);
      expect(runSync).toHaveBeenCalledTimes(1);
      expect(retryDelays).toEqual([MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0]]);

      await vi.advanceTimersByTimeAsync(MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0]);
      expect(runSync).toHaveBeenCalledTimes(2);
      expect(retryDelays).toEqual([MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0], MEKA_HUB_AUTO_SYNC_BACKOFF_MS[1]]);

      await vi.advanceTimersByTimeAsync(MEKA_HUB_AUTO_SYNC_BACKOFF_MS[1]);
      expect(runSync).toHaveBeenCalledTimes(3);
      expect(retryDelays).toEqual([
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0],
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[1],
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[2],
      ]);

      await vi.advanceTimersByTimeAsync(MEKA_HUB_AUTO_SYNC_BACKOFF_MS[2]);
      expect(runSync).toHaveBeenCalledTimes(4);
      expect(retryDelays).toEqual([
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[0],
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[1],
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[2],
        MEKA_HUB_AUTO_SYNC_BACKOFF_MS[3],
      ]);

      shouldFail = false;
      scheduler.schedule('network-restored', 1_000, { resetBackoff: true });
      expect(scheduler.getConsecutiveFailures()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(runSync).toHaveBeenCalledTimes(5);
      expect(scheduler.getConsecutiveFailures()).toBe(0);

      scheduler.cancelPending();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Meka Provider Hub shareQuotaEnabled and sanitized quota reporting', () => {
  it('defaults shareQuotaEnabled to true including legacy persisted states', () => {
    expect(createDefaultMekaProviderHubState().shareQuotaEnabled).toBe(true);
    expect(
      normalizePersistedMekaProviderHubState({
        schemaVersion: 1,
        hubEnabled: true,
        selectedSources: {},
        pendingInvites: {},
        psbMemberPolicies: {},
        manualMemberGenerations: [],
      })?.shareQuotaEnabled,
    ).toBe(true);
    expect(
      normalizePersistedMekaProviderHubState({
        schemaVersion: 1,
        hubEnabled: true,
        shareQuotaEnabled: false,
      })?.shareQuotaEnabled,
    ).toBe(false);
  });

  it('sanitizes quota summaries with clamped percentages, capped models, multi-account aggregation, and zero sensitive fields', () => {
    const nowMs = Date.parse('2026-12-27T08:00:00.000Z');
    const resetEarly = Date.parse('2026-12-27T11:00:00.000Z');
    const resetLater = Date.parse('2026-12-27T13:00:00.000Z');
    const manyModels = Array.from({ length: 250 }, (_, idx) => `model-${idx}`);

    const single = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs - 1_000,
          windows: [
            {
              kind: 'session',
              label: '5h',
              remainingPercent: 120,
              resetsAt: resetEarly,
              windowMinutes: 300,
              models: manyModels,
            },
          ],
          balance: {
            remaining: 30,
            total: 100,
            currency: 'USD',
            resetsAt: resetLater,
            pools: [],
          },
          email: 'private@example.com',
          accountId: 'acc-secret-1',
          token: 'sk-secret',
        } as never,
      ],
      nowMs,
    );

    expect(single.state).toBe('available');
    expect(single.accountCount).toBeUndefined();
    expect(single.windows).toHaveLength(2);
    expect(single.windows[0]).toEqual({
      kind: 'session',
      label: '5h',
      remainingPercent: 100,
      resetsAt: '2026-12-27T11:00:00.000Z',
      windowMinutes: 300,
      models: manyModels.slice(0, 200),
    });
    expect(single.windows[1]).toEqual({
      kind: 'balance',
      label: null,
      remainingPercent: 30,
      resetsAt: '2026-12-27T13:00:00.000Z',
      windowMinutes: null,
      models: [],
    });
    const serialized = JSON.stringify(single);
    expect(serialized).not.toContain('private@example.com');
    expect(serialized).not.toContain('acc-secret-1');
    expect(serialized).not.toContain('sk-secret');
    expect(serialized).not.toContain('USD');

    const pooled = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs - 5_000,
          windows: [
            {
              kind: 'session',
              label: '5h',
              remainingPercent: 80,
              resetsAt: resetLater,
              windowMinutes: 300,
              models: ['claude-sonnet-4-5'],
            },
          ],
          balance: null,
        },
        {
          state: 'ready',
          updatedAt: nowMs - 2_000,
          windows: [
            {
              kind: 'session',
              label: '5h',
              remainingPercent: 40,
              resetsAt: resetEarly,
              windowMinutes: 300,
              models: ['claude-sonnet-4-5'],
            },
          ],
          balance: null,
        },
      ],
      nowMs,
    );
    expect(pooled).toEqual({
      state: 'available',
      updatedAt: nowMs - 2_000,
      accountCount: 2,
      windows: [
        {
          kind: 'session',
          label: '5h',
          remainingPercent: 60,
          resetsAt: '2026-12-27T11:00:00.000Z',
          windowMinutes: 300,
          models: ['claude-sonnet-4-5'],
        },
      ],
    });
  });

  it('merges same-label Gemini multi-account pool windows with differing models into 4 unique rows while keeping unlabeled model-distinct windows separate', () => {
    const nowMs = Date.parse('2026-12-27T10:00:00.000Z');
    const reset5hEarly = Date.parse('2026-12-27T12:00:00.000Z');
    const reset5hLate = Date.parse('2026-12-27T14:00:00.000Z');
    const resetWeekEarly = Date.parse('2026-12-30T10:00:00.000Z');
    const resetWeekLate = Date.parse('2027-01-02T10:00:00.000Z');

    const geminiPool = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs - 3_000,
          windows: [
            {
              kind: 'scoped',
              label: 'Gemini Models · weekly',
              remainingPercent: 80,
              resetsAt: resetWeekLate,
              windowMinutes: 10080,
              models: ['gemini-3.5-pro'],
            },
            {
              kind: 'scoped',
              label: 'Gemini Models · 5h',
              remainingPercent: 100,
              resetsAt: reset5hLate,
              windowMinutes: 300,
              models: ['gemini-3.5-pro'],
            },
            {
              kind: 'scoped',
              label: 'Claude and GPT models · weekly',
              remainingPercent: 60,
              resetsAt: resetWeekLate,
              windowMinutes: 10080,
              models: ['claude-opus-4-6'],
            },
            {
              kind: 'scoped',
              label: 'Claude and GPT models · 5h',
              remainingPercent: 40,
              resetsAt: reset5hLate,
              windowMinutes: 300,
              models: ['claude-opus-4-6'],
            },
          ],
          balance: null,
        },
        {
          state: 'ready',
          updatedAt: nowMs - 1_000,
          windows: [
            {
              kind: 'scoped',
              label: ' gemini models · weekly ',
              remainingPercent: 60,
              resetsAt: resetWeekEarly,
              windowMinutes: 10080,
              models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
            },
            {
              kind: 'scoped',
              label: 'Gemini Models · 5h',
              remainingPercent: 50,
              resetsAt: reset5hEarly,
              windowMinutes: 300,
              models: ['gemini-3.5-flash'],
            },
            {
              kind: 'scoped',
              label: 'Claude and GPT models · weekly',
              remainingPercent: 20,
              resetsAt: resetWeekEarly,
              windowMinutes: 10080,
              models: ['gpt-5.4'],
            },
            {
              kind: 'scoped',
              label: 'Claude and GPT models · 5h',
              remainingPercent: 80,
              resetsAt: reset5hEarly,
              windowMinutes: 300,
              models: ['gpt-5.4'],
            },
          ],
          balance: null,
        },
      ],
      nowMs,
    );

    expect(geminiPool.state).toBe('available');
    expect(geminiPool.accountCount).toBe(2);
    expect(geminiPool.windows).toHaveLength(4);
    expect(geminiPool.windows).toEqual([
      {
        kind: 'scoped',
        label: 'Gemini Models · weekly',
        remainingPercent: 70,
        resetsAt: new Date(resetWeekEarly).toISOString(),
        windowMinutes: 10080,
        models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
      },
      {
        kind: 'scoped',
        label: 'Gemini Models · 5h',
        remainingPercent: 75,
        resetsAt: new Date(reset5hEarly).toISOString(),
        windowMinutes: 300,
        models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
      },
      {
        kind: 'scoped',
        label: 'Claude and GPT models · weekly',
        remainingPercent: 40,
        resetsAt: new Date(resetWeekEarly).toISOString(),
        windowMinutes: 10080,
        models: ['claude-opus-4-6', 'gpt-5.4'],
      },
      {
        kind: 'scoped',
        label: 'Claude and GPT models · 5h',
        remainingPercent: 60,
        resetsAt: new Date(reset5hEarly).toISOString(),
        windowMinutes: 300,
        models: ['claude-opus-4-6', 'gpt-5.4'],
      },
    ]);

    const unlabeled = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs,
          windows: [
            {
              kind: 'scoped',
              label: null,
              remainingPercent: 90,
              resetsAt: reset5hEarly,
              windowMinutes: 300,
              models: ['gemini-3.5-pro'],
            },
            {
              kind: 'scoped',
              label: null,
              remainingPercent: 30,
              resetsAt: reset5hLate,
              windowMinutes: 300,
              models: ['claude-opus-4-6'],
            },
          ],
          balance: null,
        },
      ],
      nowMs,
    );
    expect(unlabeled.windows).toHaveLength(2);
    expect(unlabeled.windows.map((w) => w.models)).toEqual([['gemini-3.5-pro'], ['claude-opus-4-6']]);
  });

  it('counts all non-unsupported pool accounts in accountCount without shrinking on unavailable/offline members and omits accountCount for single accounts', () => {
    const nowMs = Date.parse('2026-12-28T10:00:00.000Z');
    const resetAt = Date.parse('2026-12-28T14:00:00.000Z');

    const mixedPool = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs - 1_000,
          windows: [
            { kind: 'session', label: '5h', remainingPercent: 84, resetsAt: resetAt, windowMinutes: 300, models: [] },
          ],
          balance: null,
        },
        { state: 'unavailable', updatedAt: null, windows: [], balance: null },
        { state: 'offline', updatedAt: null, windows: [], balance: null },
        { state: 'unsupported', updatedAt: null, windows: [], balance: null },
      ],
      nowMs,
    );
    expect(mixedPool.state).toBe('available');
    expect(mixedPool.accountCount).toBe(3);
    expect(mixedPool.windows).toHaveLength(1);
    expect(mixedPool.windows[0]?.remainingPercent).toBe(84);

    const allUnavailablePool = summarizeProviderShareQuota(
      [
        { state: 'unavailable', updatedAt: null, windows: [], balance: null },
        { state: 'offline', updatedAt: null, windows: [], balance: null },
        { state: 'unsupported', updatedAt: null, windows: [], balance: null },
      ],
      nowMs,
    );
    expect(allUnavailablePool.state).toBe('unavailable');
    expect(allUnavailablePool.accountCount).toBe(2);

    const singleWithUnsupported = summarizeProviderShareQuota(
      [
        {
          state: 'ready',
          updatedAt: nowMs - 500,
          windows: [
            { kind: 'session', label: '5h', remainingPercent: 60, resetsAt: resetAt, windowMinutes: 300, models: [] },
          ],
          balance: null,
        },
        { state: 'unsupported', updatedAt: null, windows: [], balance: null },
      ],
      nowMs,
    );
    expect(singleWithUnsupported.state).toBe('available');
    expect(singleWithUnsupported.accountCount).toBeUndefined();
  });

  it('syncs visibility.quota only (never usage), throttles quota reports, survives 404 downgrade, and immediately reports disabled on toggle off', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
        [sourceSelectionKey('dev-remote', 'openai')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    let currentTime = 1_700_000_000_000;
    const localVisibilityCalls: Array<{ providerId: string; quota: boolean }> = [];
    const remoteManagementCalls: unknown[] = [];
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    const quotaReportCalls: Parameters<MekaProviderHubPsbClient['reportSharerQuota']>[0][] = [];
    let quotaSupported = true;

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: currentTime,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        };
      }),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async (items) => {
        quotaReportCalls.push(items);
        return quotaSupported ? { supported: true as const, updated: items.length } : { supported: false as const };
      }),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });

    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      remoteManagementCalls.push(request);
      const command = (request as { command?: { action?: string } }).command;
      if (command?.action === 'owned') {
        return { ready: true, shares: [] };
      }
      if (command?.action === 'quota-account') {
        return {
          state: 'ready',
          updatedAt: currentTime,
          windows: [
            {
              kind: 'week',
              label: '7d',
              remainingPercent: 72,
              resetsAt: currentTime + 3_600_000,
              windowMinutes: 10080,
              models: ['gpt-5'],
            },
          ],
          balance: null,
        };
      }
      return { ok: true };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider({ id: 'anthropic', name: 'Anthropic' })],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          online: true,
          platform: 'darwin',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      readLocalProviderQuota: async () => ({
        accounts: [
          {
            state: 'ready',
            updatedAt: currentTime,
            windows: [
              {
                kind: 'session',
                label: '5h',
                remainingPercent: 85,
                resetsAt: currentTime + 1_800_000,
                windowMinutes: 300,
                models: ['claude-sonnet-4-5'],
              },
            ],
            balance: null,
          },
        ],
      }),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        setQuotaVisibility: async (providerId, quota) => {
          localVisibilityCalls.push({ providerId, quota });
        },
        notifyMemberReady: vi.fn(),
      },
      now: () => currentTime,
    });

    const observedStates: MekaProviderHubSharerStateSnapshot[] = [];
    const unsubscribe = reconciler.onStateChanged((snapshot) => {
      observedStates.push(snapshot);
    });

    expect(reconciler.getHubState(null).shareQuotaEnabled).toBe(true);

    await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    for (const source of syncedPayloads[0]!.sources) {
      expect(Object.keys(source).sort()).toEqual([
        'cindyShareId',
        'hostDeviceId',
        'hostDeviceName',
        'hostOnline',
        'isRemoteUpstream',
        'localProviderId',
        'models',
        'providerKind',
        'providerName',
        'remoteControlReady',
        'shareEnabled',
      ]);
    }
    expect(localVisibilityCalls).toEqual([{ providerId: 'anthropic', quota: true }]);
    const setVisibilityCommands = remoteManagementCalls.filter(
      (req) => (req as { command?: { action?: string } }).command?.action === 'set-visibility',
    );
    expect(setVisibilityCommands).toEqual([
      {
        action: 'manage-share',
        command: {
          action: 'set-visibility',
          providerId: 'openai',
          visibility: { quota: true },
        },
      },
    ]);
    expect(JSON.stringify(setVisibilityCommands)).not.toContain('usage');
    expect(quotaReportCalls).toHaveLength(1);
    expect(quotaReportCalls[0]).toHaveLength(2);
    expect(quotaReportCalls[0]?.map((item) => item.quotaSummary.state)).toEqual(['available', 'available']);

    currentTime += 10_000;
    await reconciler.syncNow();
    expect(localVisibilityCalls).toHaveLength(1);
    expect(quotaReportCalls).toHaveLength(1);

    quotaSupported = false;
    currentTime += 60_000;
    await reconciler.syncNow();
    expect(quotaReportCalls).toHaveLength(2);
    expect(reconciler.getHubState(null).lastSyncError).toBeNull();

    quotaSupported = true;
    const toggleOffResult = await reconciler.setShareQuotaEnabled(false);
    expect(toggleOffResult).toEqual({ shareQuotaEnabled: false });
    expect(reconciler.getHubState(null).shareQuotaEnabled).toBe(false);
    expect(observedStates.at(-1)?.shareQuotaEnabled).toBe(false);
    expect(localVisibilityCalls.at(-1)).toEqual({ providerId: 'anthropic', quota: false });
    const latestRemoteVis = remoteManagementCalls
      .filter((req) => (req as { command?: { action?: string } }).command?.action === 'set-visibility')
      .at(-1);
    expect(latestRemoteVis).toEqual({
      action: 'manage-share',
      command: {
        action: 'set-visibility',
        providerId: 'openai',
        visibility: { quota: false },
      },
    });
    expect(quotaReportCalls).toHaveLength(3);
    expect(quotaReportCalls[2]?.every((item) => item.quotaSummary.state === 'disabled' && item.quotaSummary.windows.length === 0)).toBe(true);

    const toggleOnResult = await reconciler.setShareQuotaEnabled(true);
    expect(toggleOnResult).toEqual({ shareQuotaEnabled: true });
    expect(quotaReportCalls).toHaveLength(4);
    expect(quotaReportCalls[3]?.every((item) => item.quotaSummary.state === 'available')).toBe(true);

    unsubscribe();
  });

  it('refreshes PSB mySources on setShareQuotaEnabled(false) and reports disabled for all historical sources regardless of shareEnabled', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const quotaReportCalls: Parameters<MekaProviderHubPsbClient['reportSharerQuota']>[0][] = [];
    const getMySources = vi.fn(async () => ({
      ok: true as const,
      sources: [
        {
          sourceId: 'mhs_paused_local',
          hostDeviceId: 'dev-local',
          hostDeviceName: 'Local',
          isRemoteUpstream: false,
          controllerDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription' as const,
          cindyShareId: 'sh-1',
          shareEnabled: false,
          adminStatus: 'open' as const,
          hostOnline: true,
          remoteControlReady: true,
          lastSeenAt: 1_700_000_000_000,
          revision: 2,
          models: [],
          memberCount: 0,
          syncedMemberCount: 0,
          quotaSummary: {
            state: 'available' as const,
            updatedAt: 1_700_000_000_000,
            windows: [
              {
                kind: 'session' as const,
                label: '5h',
                remainingPercent: 65,
                resetsAt: null,
                windowMinutes: 300,
                models: [],
              },
            ],
          },
        },
        {
          sourceId: 'mhs_stale_offline_remote',
          hostDeviceId: 'dev-old-offline',
          hostDeviceName: 'Old Mac',
          isRemoteUpstream: true,
          controllerDeviceId: 'dev-local',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription' as const,
          cindyShareId: 'sh-2',
          shareEnabled: false,
          adminStatus: 'open' as const,
          hostOnline: false,
          remoteControlReady: false,
          lastSeenAt: 1_700_000_000_000,
          revision: 1,
          models: [],
          memberCount: 0,
          syncedMemberCount: 0,
          quotaSummary: null,
        },
      ],
    }));

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(),
      getMySources,
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async (items) => {
        quotaReportCalls.push(items);
        return { supported: true as const, updated: items.length };
      }),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const localVisibilityCalls: Array<{ providerId: string; quota: boolean }> = [];
    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider({ id: 'anthropic', name: 'Anthropic' })],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        setQuotaVisibility: async (providerId, quota) => {
          localVisibilityCalls.push({ providerId, quota });
        },
        notifyMemberReady: vi.fn(),
      },
      now: () => 1_700_000_050_000,
    });

    await reconciler.setShareQuotaEnabled(false);

    expect(getMySources).toHaveBeenCalledTimes(1);
    expect(localVisibilityCalls).toEqual([{ providerId: 'anthropic', quota: false }]);
    expect(quotaReportCalls).toHaveLength(1);
    expect(quotaReportCalls[0]).toEqual([
      {
        hostDeviceId: 'dev-local',
        localProviderId: 'anthropic',
        quotaSummary: {
          state: 'disabled',
          updatedAt: 1_700_000_050_000,
          windows: [],
        },
      },
      {
        hostDeviceId: 'dev-old-offline',
        localProviderId: 'openai',
        quotaSummary: {
          state: 'disabled',
          updatedAt: 1_700_000_050_000,
          windows: [],
        },
      },
    ]);
  });
});

describe('Meka Provider Hub high-concurrency resilience fixes', () => {
  it('cleans expired invites before issuing new ones, skips revoke-link when link is absent from share.links, clears NOT_FOUND/PRECONDITION_FAILED in one batch update', async () => {
    const nowMs = 1_700_000_100_000;
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-remote', 'openai')]: true },
      manualMemberGenerations: [memberGenerationKey('sh-remote', 'manual-1', '2026-01-01T00:00:00.000Z')],
      pendingInvites: {
        mhp_missing_1: {
          jobId: 'mhp_missing_1',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'openai',
          shareId: 'sh-remote',
          linkId: 'a'.repeat(64),
          targetPersonId: 1,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 20_000,
          state: 'active',
        },
        mhp_missing_2: {
          jobId: 'mhp_missing_2',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'openai',
          shareId: 'sh-remote',
          linkId: 'b'.repeat(64),
          targetPersonId: 2,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 20_000,
          state: 'active',
        },
        mhp_not_found: {
          jobId: 'mhp_not_found',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'openai',
          shareId: 'sh-remote',
          linkId: 'c'.repeat(64),
          targetPersonId: 3,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 20_000,
          state: 'active',
        },
        mhp_precond: {
          jobId: 'mhp_precond',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote',
          localProviderId: 'openai',
          shareId: 'sh-remote',
          linkId: 'd'.repeat(64),
          targetPersonId: 4,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 20_000,
          state: 'active',
        },
      },
    });
    const updateSpy = vi.spyOn(port, 'update');
    const fence = createPendingJoinFenceEngine(port);
    const events: string[] = [];
    const revokedLinkIds: string[] = [];

    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });

    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      const cmd = (request as { command: { action: string; linkId?: string } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'openai',
              providerLabel: 'OpenAI',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [
                { memberId: 'manual-1', displayName: 'Manual', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-01T00:00:00.000Z' },
              ],
              requests: [],
              links: [
                { linkId: 'c'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:05:00.000Z' },
                { linkId: 'd'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:05:00.000Z' },
              ],
            },
          ],
        };
      }
      if (cmd.action === 'revoke-link') {
        events.push(`revoke:${cmd.linkId?.slice(0, 1)}`);
        revokedLinkIds.push(cmd.linkId!);
        if (cmd.linkId === 'c'.repeat(64)) {
          throw Object.assign(new Error('[NOT_FOUND] link missing'), { code: 'NOT_FOUND' });
        }
        if (cmd.linkId === 'd'.repeat(64)) {
          throw Object.assign(new Error('[PRECONDITION_FAILED] stale link'), { code: 'PRECONDITION_FAILED' });
        }
        return { ok: true };
      }
      if (cmd.action === 'get-model-access') {
        return { models: null, providerModels: null };
      }
      if (cmd.action === 'create-link') {
        events.push('create-link');
        return { link: 'https://cindy.test/s/new', linkId: '9'.repeat(64), expiresAt: new Date(nowMs + 60_000).toISOString() };
      }
      return { ok: true };
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [
          {
            jobId: 'mhp_new',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 99,
            targetPersonName: 'New User',
            expiresAt: nowMs + 60_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(async () => ({ ok: true as const, jobId: 'mhp_new', state: 'invite_issued' as const, expiresAt: nowMs + 60_000 })),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const })),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          online: true,
          platform: 'darwin',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();

    expect(revokedLinkIds).toEqual(['c'.repeat(64), 'd'.repeat(64)]);
    expect(events).toEqual(['revoke:c', 'revoke:d', 'create-link']);
    expect(Object.keys(getState().pendingInvites)).toEqual(['mhp_new']);
    expect(updateSpy).toHaveBeenCalledTimes(2);
  });

  it('rolls back orphan link when recordInviteIssued fails and circuit-breaks remaining invites for that source on PRECONDITION_FAILED or state write failure', async () => {
    const nowMs = 1_700_000_200_000;
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
        [sourceSelectionKey('dev-remote', 'openai')]: true,
      },
    });
    const baseUpdate = port.update.bind(port);
    let failLocalWriteOnce = true;
    port.update = async (updater) => {
      if (failLocalWriteOnce) {
        failLocalWriteOnce = false;
        throw new Error('Meka Provider Hub state file is unreadable');
      }
      return baseUpdate(updater);
    };
    const fence = createPendingJoinFenceEngine(port);

    const localCreated: string[] = [];
    const localRevoked: string[] = [];
    const remoteCreated: string[] = [];
    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });
    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      const cmd = (request as { command: { action: string } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'openai',
              providerLabel: 'OpenAI',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [],
              requests: [],
              links: [],
            },
          ],
        };
      }
      if (cmd.action === 'create-link') {
        remoteCreated.push('attempt');
        throw Object.assign(new Error('[PRECONDITION_FAILED] Too many active links'), { code: 'PRECONDITION_FAILED' });
      }
      return { ok: true };
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [
          {
            jobId: 'mhp_local_1',
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 101,
            targetPersonName: 'A',
            expiresAt: nowMs + 60_000,
          },
          {
            jobId: 'mhp_local_2',
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 102,
            targetPersonName: 'B',
            expiresAt: nowMs + 60_000,
          },
          {
            jobId: 'mhp_remote_1',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 201,
            targetPersonName: 'C',
            expiresAt: nowMs + 60_000,
          },
          {
            jobId: 'mhp_remote_2',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 202,
            targetPersonName: 'D',
            expiresAt: nowMs + 60_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider({ id: 'anthropic', name: 'Anthropic', remoteInvocationEnabled: true })],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          online: true,
          platform: 'darwin',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-local',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [],
            requests: [],
            links: [],
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(async () => {
          const linkId = '7'.repeat(64);
          localCreated.push(linkId);
          return { link: 'https://cindy.test/s/local', linkId, expiresAt: new Date(nowMs + 60_000).toISOString() };
        }),
        revokeLink: vi.fn(async (linkId: string) => {
          localRevoked.push(linkId);
        }),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();

    expect(localCreated).toEqual(['7'.repeat(64)]);
    expect(localRevoked).toEqual(['7'.repeat(64)]);
    expect(remoteCreated).toHaveLength(1);
    expect(psb.submitPairingInvite).not.toHaveBeenCalled();
  });

  it('runs tightenRemoteProviderLevelIfSafe only once per (hostDeviceId, localProviderId) across multiple members and invites in a single sync pass', async () => {
    const nowMs = 1_700_000_300_000;
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-remote', 'openai')]: true },
    });
    const fence = createPendingJoinFenceEngine(port);

    let getModelAccessCalls = 0;
    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });
    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      const cmd = (request as { command: { action: string } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'openai',
              providerLabel: 'OpenAI',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [
                { memberId: 'manual-1', displayName: 'M1', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-01T00:00:00.000Z' },
                { memberId: 'psb-1', displayName: 'P1', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-02T00:00:00.000Z' },
                { memberId: 'psb-2', displayName: 'P2', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-01-02T00:00:00.000Z' },
              ],
              requests: [],
              links: [],
            },
          ],
        };
      }
      if (cmd.action === 'get-model-access') {
        getModelAccessCalls += 1;
        return { models: null, providerModels: null };
      }
      if (cmd.action === 'create-link') {
        return {
          link: 'https://cindy.test/s/x',
          linkId: Math.random().toString(16).slice(2).padEnd(64, '0'),
          expiresAt: new Date(nowMs + 60_000).toISOString(),
        };
      }
      return { ok: true };
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            personId: 1,
            personName: 'P1',
            cindyShareId: 'sh-remote',
            cindyMemberId: 'psb-1',
            memberJoinedAt: nowMs,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4-5'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            personId: 2,
            personName: 'P2',
            cindyShareId: 'sh-remote',
            cindyMemberId: 'psb-2',
            memberJoinedAt: nowMs,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4-5'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_inv_1',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 3,
            targetPersonName: 'P3',
            expiresAt: nowMs + 60_000,
          },
          {
            jobId: 'mhp_inv_2',
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 4,
            targetPersonName: 'P4',
            expiresAt: nowMs + 60_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 2 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(async (jobId) => ({ ok: true as const, jobId, state: 'invite_issued' as const, expiresAt: nowMs + 60_000 })),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          online: true,
          platform: 'darwin',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(getModelAccessCalls).toBe(1);
  });

  it('allows remote quota-account reads exceeding 6s probe timeout to complete within REMOTE_QUOTA_READ_TIMEOUT_MS (20s)', async () => {
    vi.useFakeTimers();
    try {
      expect(REMOTE_QUOTA_READ_TIMEOUT_MS).toBe(20_000);
      const nowMs = 1_700_000_400_000;
      const { port } = createMemoryPort({
        ...createDefaultMekaProviderHubState(),
        hubEnabled: true,
        selectedSources: { [sourceSelectionKey('dev-remote', 'openai')]: true },
      });
      const fence = createPendingJoinFenceEngine(port);
      const quotaReportCalls: Parameters<MekaProviderHubPsbClient['reportSharerQuota']>[0][] = [];

      const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
      const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
        if (channel === 'maker:provider:list') {
          return { ok: true as const, result: { providers: [remoteProvider] } };
        }
        return { ok: true as const, result: [] };
      });
      const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
        const cmd = (request as { command: { action: string } }).command;
        if (cmd.action === 'owned') {
          return { ready: true, shares: [] };
        }
        if (cmd.action === 'quota-account') {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 8_000);
          });
          return {
            state: 'ready',
            updatedAt: nowMs,
            windows: [
              {
                kind: 'session',
                label: '5h',
                remainingPercent: 88,
                resetsAt: nowMs + 3_600_000,
                windowMinutes: 300,
                models: ['gemini-2.5-pro'],
              },
            ],
            balance: null,
          };
        }
        return { ok: true };
      });

      const psb: MekaProviderHubPsbClient = {
        getCatalog: vi.fn(),
        getPendingPairings: vi.fn(),
        claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
        syncSources: vi.fn(async () => ({
          ok: true as const,
          syncedAt: nowMs,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        })),
        getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
        toggleSourceShare: vi.fn(),
        deleteSource: vi.fn(),
        reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
        reportSharerQuota: vi.fn(async (items) => {
          quotaReportCalls.push(items);
          return { supported: true as const, updated: items.length };
        }),
        submitPairingInvite: vi.fn(),
        revokePairingJob: vi.fn(),
      };

      const reconciler = createSharerReconciler({
        statePort: port,
        fence,
        psb,
        remoteProbeTimeoutMs: 6_000,
        getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
        getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
        listLocalProviders: async () => [],
        listRemoteDevices: async () => [
          {
            deviceId: 'dev-remote',
            name: 'Oregon',
            online: true,
            platform: 'linux',
            isSelf: false,
            remoteControlEnabled: true,
            controlEnabled: true,
          } as never,
        ],
        remoteInvoke: remoteInvoke as never,
        invokeManagement: invokeManagement as never,
        localShare: {
          getOwnedSnapshot: () => [],
          refreshHost: async () => undefined,
          createSilentLink: vi.fn(),
          revokeLink: vi.fn(),
          setMember: vi.fn(),
          setModelAccess: vi.fn(),
          notifyMemberReady: vi.fn(),
        },
        now: () => nowMs,
      });

      const syncPromise = reconciler.syncNow();
      await vi.advanceTimersByTimeAsync(8_100);
      await syncPromise;

      expect(quotaReportCalls).toHaveLength(1);
      expect(quotaReportCalls[0]?.[0]?.quotaSummary).toMatchObject({
        state: 'available',
        windows: [{ kind: 'session', remainingPercent: 88 }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves invite_issued job IDs from desiredMemberships.pendingPairingJobId during cleanupExpiredInvites', async () => {
    const nowMs = 1_700_000_500_000;
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-local', 'anthropic')]: true },
      pendingInvites: {
        mhp_issued_live: {
          jobId: 'mhp_issued_live',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: 'a'.repeat(64),
          targetPersonId: 11,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 5_000,
          state: 'active',
        },
        mhp_cancelled: {
          jobId: 'mhp_cancelled',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: 'b'.repeat(64),
          targetPersonId: 12,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 5_000,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const revokeLink = vi.fn(async () => undefined);
    const revokePairingJob = vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const }));
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 11,
            personName: 'Alice',
            cindyMemberId: null,
            memberJoinedAt: null,
            state: 'invite_issued' as const,
            desiredAction: 'need_invite' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: 'mhp_issued_live',
          },
        ],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob,
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-1',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [],
            requests: [],
            links: [
              { linkId: 'a'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: new Date(nowMs + 60_000).toISOString() },
              { linkId: 'b'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: new Date(nowMs + 60_000).toISOString() },
            ],
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink,
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(revokeLink).toHaveBeenCalledTimes(1);
    expect(revokeLink).toHaveBeenCalledWith('b'.repeat(64));
    expect(getState().pendingInvites['mhp_issued_live']?.state).toBe('active');
    expect(getState().pendingInvites['mhp_cancelled']).toBeUndefined();
  });

  it('safely revokes unused invite links when adopting a pre-existing manual member and preserves fence on LINK_USED or transient errors', async () => {
    const nowMs = 1_700_000_600_000;
    const manualKey1 = memberGenerationKey('sh-1', 'mem-manual-1', '2025-12-01T00:00:00.000Z');
    const manualKey2 = memberGenerationKey('sh-1', 'mem-manual-2', '2025-12-02T00:00:00.000Z');
    const manualKey3 = memberGenerationKey('sh-1', 'mem-manual-3', '2025-12-03T00:00:00.000Z');
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-local', 'anthropic')]: true },
      manualMemberGenerations: [manualKey1, manualKey2, manualKey3],
      pendingInvites: {
        mhp_unused_ok: {
          jobId: 'mhp_unused_ok',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '1'.repeat(64),
          targetPersonId: 101,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_link_used: {
          jobId: 'mhp_link_used',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '2'.repeat(64),
          targetPersonId: 102,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_transient_err: {
          jobId: 'mhp_transient_err',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '3'.repeat(64),
          targetPersonId: 103,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    let strangerJoined = false;
    const revokedLinks: string[] = [];
    const modelAccessWrites: Array<{ providerId: string; models: string[] | null; memberId?: string }> = [];
    const reportedBatches: Array<Parameters<MekaProviderHubPsbClient['reportMembershipReconcile']>[0]> = [];
    const revokeLink = vi.fn(async (linkId: string) => {
      revokedLinks.push(linkId);
      if (linkId === '2'.repeat(64)) {
        strangerJoined = true;
        throw Object.assign(new Error('used'), { code: 'PROVIDER_SHARE_LINK_USED' });
      }
      if (linkId === '3'.repeat(64)) {
        throw new Error('ETIMEDOUT');
      }
    });
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 101,
            personName: 'Manual 1',
            cindyMemberId: 'mem-manual-1',
            memberJoinedAt: 1_700_000_000_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 102,
            personName: 'Manual 2',
            cindyMemberId: 'mem-manual-2',
            memberJoinedAt: 1_700_000_000_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-1',
            personId: 103,
            personName: 'Manual 3',
            cindyMemberId: 'mem-manual-3',
            memberJoinedAt: 1_700_000_000_000,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (reports) => {
        reportedBatches.push(reports);
        return { ok: true as const, updated: reports.length };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const })),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-1',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [
              { memberId: 'mem-manual-1', displayName: 'Manual 1', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-01T00:00:00.000Z' },
              { memberId: 'mem-manual-2', displayName: 'Manual 2', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-02T00:00:00.000Z' },
              { memberId: 'mem-manual-3', displayName: 'Manual 3', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-03T00:00:00.000Z' },
              ...(strangerJoined
                ? [{ memberId: 'mem-stranger', displayName: 'Stranger', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-01-05T00:00:00.000Z' }]
                : []),
            ],
            requests: [],
            links: [
              { linkId: '1'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: new Date(nowMs + 60_000).toISOString() },
              ...(strangerJoined
                ? []
                : [{ linkId: '2'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: new Date(nowMs + 60_000).toISOString() }]),
              { linkId: '3'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z', expiresAt: new Date(nowMs + 60_000).toISOString() },
            ],
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink,
        setMember: vi.fn(),
        setModelAccess: vi.fn(async (providerId: string, models: string[] | null, memberId?: string) => {
          modelAccessWrites.push({ providerId, models, memberId });
        }),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(revokedLinks).toContain('1'.repeat(64));
    expect(revokedLinks).toContain('2'.repeat(64));
    expect(revokedLinks).toContain('3'.repeat(64));
    const finalState = getState();
    expect(finalState.pendingInvites['mhp_unused_ok']).toBeUndefined();
    expect(finalState.pendingInvites['mhp_link_used']?.state).toBe('link_used_unclaimed');
    expect(finalState.pendingInvites['mhp_transient_err']?.state).toBe('active');
    expect(finalState.psbMemberPolicies[manualKey1]?.ready).toBe(true);
    expect(finalState.psbMemberPolicies[manualKey2]?.ready).toBe(true);
    expect(finalState.psbMemberPolicies[manualKey3]?.ready).toBe(true);
    expect(fence.isMemberAllowedByFence('sh-1', 'mem-stranger', '2026-01-05T00:00:00.000Z')).toBe(false);
    expect(modelAccessWrites).toContainEqual({
      providerId: 'anthropic',
      models: [],
      memberId: 'mem-stranger',
    });
    expect(reportedBatches).toHaveLength(1);
    const person102Reports = reportedBatches[0]!.filter((r) => r.personId === 102);
    expect(person102Reports).toHaveLength(1);
    expect(person102Reports[0]?.state).toBe('synced');
    expect(reportedBatches[0]!.some((r) => r.state === 'manual_conflict')).toBe(false);
  });

  it('writes narrowed setModelAccess before resuming paused members on both local and remote keep paths', async () => {
    const nowMs = 1_700_000_700_000;
    const localCallOrder: string[] = [];
    const remoteCallOrder: string[] = [];
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
        [sourceSelectionKey('dev-remote', 'openai')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });
    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      const cmd = (request as { command: { action: string; memberId?: string; status?: string } }).command;
      if (cmd.action === 'owned') {
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote',
              providerId: 'openai',
              providerLabel: 'OpenAI',
              hostDeviceId: 'dev-remote',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [
                { memberId: 'mem-remote-paused', displayName: 'Paused Remote', avatarUrl: null, region: 'cn', status: 'paused', joinedAt: '2026-01-01T00:00:00.000Z' },
              ],
              requests: [],
              links: [],
            },
          ],
        };
      }
      if (cmd.action === 'set-model-access' && cmd.memberId === 'mem-remote-paused') {
        remoteCallOrder.push('set-model-access');
      }
      if (cmd.action === 'set-member' && cmd.memberId === 'mem-remote-paused' && cmd.status === 'resume') {
        remoteCallOrder.push('resume');
      }
      if (cmd.action === 'get-model-access') {
        return { models: null, providerModels: null };
      }
      return { ok: true };
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 1,
            personName: 'Paused Local',
            cindyMemberId: 'mem-local-paused',
            memberJoinedAt: nowMs,
            state: 'paused' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            cindyShareId: 'sh-remote',
            personId: 2,
            personName: 'Paused Remote',
            cindyMemberId: 'mem-remote-paused',
            memberJoinedAt: nowMs,
            state: 'paused' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 2 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-local',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [
              { memberId: 'mem-local-paused', displayName: 'Paused Local', avatarUrl: null, region: 'cn', status: 'paused', joinedAt: '2026-01-01T00:00:00.000Z' },
            ],
            requests: [],
            links: [],
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(async (_memberId: string, status: string) => {
          localCallOrder.push(status);
        }),
        setModelAccess: vi.fn(async () => {
          localCallOrder.push('set-model-access');
        }),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(localCallOrder).toEqual(['set-model-access', 'resume']);
    expect(remoteCallOrder).toEqual(['set-model-access', 'resume']);
  });

  it('skips remote keep when owned refresh fails (unreachable), reports member_not_found when confirmed missing, and removes policy on remote remove', async () => {
    const nowMs = 1_700_000_800_000;
    const remotePolicyKey = memberGenerationKey('sh-remote-remove', 'mem-rm', '2026-01-01T00:00:00.000Z');
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-unreachable', 'openai')]: true,
        [sourceSelectionKey('dev-missing', 'openai')]: true,
      },
      psbMemberPolicies: {
        [remotePolicyKey]: {
          shareId: 'sh-remote-remove',
          memberId: 'mem-rm',
          joinedAt: '2026-01-01T00:00:00.000Z',
          sourceId: 'mhs_missing',
          personId: 3,
          ready: true,
          openModelKeys: ['claude-sonnet-4'],
          syncedWireModels: ['claude-sonnet-4'],
          updatedAt: nowMs - 10_000,
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const remoteProvider = makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: true });
    let unreachableOwnedCalls = 0;
    const remoteModelAccessWrites: string[] = [];

    const remoteInvoke = vi.fn(async (_deviceId: string, channel: string) => {
      if (channel === 'maker:provider:list') {
        return { ok: true as const, result: { providers: [remoteProvider] } };
      }
      return { ok: true as const, result: [] };
    });
    const invokeManagement = vi.fn(async (_invoke: unknown, deviceId: string, request: unknown) => {
      const cmd = (request as { command: { action: string; memberId?: string } }).command;
      if (cmd.action === 'owned') {
        if (deviceId === 'dev-unreachable') {
          unreachableOwnedCalls += 1;
          if (unreachableOwnedCalls === 1) {
            return {
              ready: true,
              shares: [
                {
                  shareId: 'sh-unreachable',
                  providerId: 'openai',
                  providerLabel: 'OpenAI',
                  hostDeviceId: 'dev-unreachable',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  members: [],
                  requests: [],
                  links: [],
                },
              ],
            };
          }
          throw new Error('timeout');
        }
        return {
          ready: true,
          shares: [
            {
              shareId: 'sh-remote-remove',
              providerId: 'openai',
              providerLabel: 'OpenAI',
              hostDeviceId: 'dev-missing',
              createdAt: '2026-01-01T00:00:00.000Z',
              members: [],
              requests: [],
              links: [],
            },
          ],
        };
      }
      if (cmd.action === 'set-model-access') {
        remoteModelAccessWrites.push(`${deviceId}:${cmd.memberId ?? 'provider'}`);
      }
      return { ok: true };
    });

    const reportedBatches: Array<Parameters<MekaProviderHubPsbClient['reportMembershipReconcile']>[0]> = [];
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_unreachable',
            hostDeviceId: 'dev-unreachable',
            localProviderId: 'openai',
            cindyShareId: 'sh-unreachable',
            personId: 1,
            personName: 'Ghost Unreachable',
            cindyMemberId: 'mem-unreachable',
            memberJoinedAt: nowMs,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_missing',
            hostDeviceId: 'dev-missing',
            localProviderId: 'openai',
            cindyShareId: 'sh-remote-remove',
            personId: 2,
            personName: 'Missing Member',
            cindyMemberId: 'mem-gone',
            memberJoinedAt: nowMs,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_missing',
            hostDeviceId: 'dev-missing',
            localProviderId: 'openai',
            cindyShareId: 'sh-remote-remove',
            personId: 3,
            personName: 'Removed Member',
            cindyMemberId: 'mem-rm',
            memberJoinedAt: nowMs,
            state: 'removing' as const,
            desiredAction: 'remove' as const,
            openModelKeys: [],
            openWireModels: {},
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (reports) => {
        reportedBatches.push(reports);
        return { ok: true as const, updated: reports.length };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-unreachable',
          name: 'Unreachable Remote',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-missing',
          name: 'Missing Member Remote',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: remoteInvoke as never,
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();

    expect(reportedBatches).toHaveLength(1);
    expect(reportedBatches[0]).toEqual([
      {
        sourceId: 'mhs_missing',
        personId: 2,
        cindyShareId: 'sh-remote-remove',
        cindyMemberId: 'mem-gone',
        state: 'removed',
        syncedModels: [],
        lastError: 'member_not_found',
      },
      {
        sourceId: 'mhs_missing',
        personId: 3,
        cindyShareId: 'sh-remote-remove',
        cindyMemberId: 'mem-rm',
        state: 'removed',
        syncedModels: [],
        lastError: null,
      },
    ]);
    expect(remoteModelAccessWrites).toEqual(['dev-missing:mem-rm']);
    expect(getState().psbMemberPolicies[remotePolicyKey]).toBeUndefined();
  });

  it('prevents an in-flight Account A syncNow from writing into Account B state or clearing Account B inflight after clear()', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { 'dev-local::anthropic': true },
    });
    const fence = createPendingJoinFenceEngine(port);
    let resolveSyncA!: (value: unknown) => void;
    let resolveSyncB!: (value: unknown) => void;
    let syncCall = 0;
    const syncSources = vi.fn(() => {
      syncCall += 1;
      if (syncCall === 1) {
        return new Promise((resolve) => { resolveSyncA = resolve; });
      }
      if (syncCall === 2) {
        return new Promise((resolve) => { resolveSyncB = resolve; });
      }
      return Promise.resolve({
        ok: true,
        syncedAt: 22_222,
        desiredMemberships: [],
        pendingInviteJobs: [],
      });
    });
    const reportSharerQuota = vi.fn(async () => ({ supported: true as const }));
    const reportMembershipReconcile = vi.fn(async () => undefined);
    const getMySources = vi.fn(async () => ({ ok: true as const, sources: [] }));
    let currentOwner = 'owner-a';

    const psb = {
      getMySources,
      syncSources,
      reportMembershipReconcile,
      reportSharerQuota,
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: currentOwner, authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local PC', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider({ id: 'anthropic', name: 'Anthropic' })],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: vi.fn(async () => undefined),
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => 10_000,
    });

    const syncA = reconciler.syncNow();
    await vi.waitFor(() => expect(syncSources).toHaveBeenCalledTimes(1));

    currentOwner = 'owner-b';
    reconciler.clear();
    expect(reconciler.getHubState(null).syncing).toBe(false);
    expect(reconciler.getHubState(null).lastSyncAt).toBeNull();

    const syncB1 = reconciler.syncNow();
    const syncB2 = reconciler.syncNow();
    expect(syncB2).toBe(syncB1);
    await vi.waitFor(() => expect(syncSources).toHaveBeenCalledTimes(2));

    resolveSyncA({
      ok: true,
      syncedAt: 11_111,
      desiredMemberships: [],
      pendingInviteJobs: [],
    });
    await syncA;

    expect(reconciler.getHubState(null).lastSyncAt).toBeNull();
    expect(reconciler.getHubState(null).syncing).toBe(true);
    expect(reportSharerQuota).not.toHaveBeenCalled();
    expect(reportMembershipReconcile).not.toHaveBeenCalled();
    expect(reconciler.syncNow()).toBe(syncB1);

    resolveSyncB({
      ok: true,
      syncedAt: 22_222,
      desiredMemberships: [],
      pendingInviteJobs: [],
    });
    await syncB1;

    expect(reconciler.getHubState(null).lastSyncAt).toBe(22_222);
    expect(reconciler.getHubState(null).syncing).toBe(false);
  });

  it('resolves exact shareId across multiple shares per provider and refuses to guess when ambiguous', async () => {
    const shareOld: ProviderShareOwned = {
      shareId: 'sh-old',
      providerId: 'anthropic',
      providerLabel: 'Anthropic',
      hostDeviceId: 'dev-local',
      createdAt: '2026-01-01T00:00:00.000Z',
      members: [],
      requests: [],
      links: undefined,
    };
    const shareNew: ProviderShareOwned = {
      shareId: 'sh-new',
      providerId: 'anthropic',
      providerLabel: 'Anthropic',
      hostDeviceId: 'dev-local',
      createdAt: '2026-02-01T00:00:00.000Z',
      members: [],
      requests: [],
      links: [{ linkId: 'b'.repeat(64), createdAt: '2026-02-01T00:00:00.000Z', expiresAt: '2026-02-02T00:00:00.000Z' }],
    };
    const shareNewerNoLinks: ProviderShareOwned = {
      shareId: 'sh-newer-no-links',
      providerId: 'anthropic',
      providerLabel: 'Anthropic',
      hostDeviceId: 'dev-local',
      createdAt: '2026-03-01T00:00:00.000Z',
      members: [],
      requests: [],
      links: undefined,
    };

    const validInviteUrl = buildAgentNetSharingInvitation(
      {
        v: 2,
        kind: 'provider-share',
        invitation: 'A'.repeat(43),
        networkId: 'private:unit-network',
        rootPublicKey: Buffer.from(new Uint8Array(32).fill(17)).toString('base64url'),
        resourceId: 'sh-new',
        hostDeviceId: 'dev-local',
        region: 'cn',
      },
      'https://share.example.test',
    );

    expect(
      resolveShareForCreatedInvite(
        { link: 'https://opaque.invalid/link', linkId: 'a'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z', shareId: 'sh-old' },
        [shareOld, shareNew],
        [],
        'anthropic',
      ),
    ).toEqual({ shareId: 'sh-old', share: shareOld });

    expect(
      resolveShareForCreatedInvite(
        { link: validInviteUrl, linkId: 'c'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' },
        [shareOld, shareNew],
        [],
        'anthropic',
      ),
    ).toEqual({ shareId: 'sh-new', share: shareNew });

    expect(
      resolveShareForCreatedInvite(
        { link: 'https://opaque.invalid/link', linkId: 'b'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' },
        [shareOld, shareNew],
        [],
        'anthropic',
      ),
    ).toEqual({ shareId: 'sh-new', share: shareNew });

    expect(
      resolveShareForCreatedInvite(
        { link: 'https://opaque.invalid/link', linkId: 'd'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' },
        [shareOld],
        [],
        'anthropic',
      ),
    ).toEqual({ shareId: 'sh-old', share: shareOld });

    expect(
      resolveShareForCreatedInvite(
        { link: 'https://opaque.invalid/link', linkId: 'e'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' },
        [shareOld, shareNew],
        [],
        'anthropic',
      ),
    ).toBeNull();

    expect(pickPrimaryShareForProvider([shareOld, shareNew, shareNewerNoLinks], 'sh-old')?.shareId).toBe('sh-old');
    expect(pickPrimaryShareForProvider([shareOld, shareNew, shareNewerNoLinks], 'sh-missing')?.shareId).toBe('sh-new');
    expect(pickPrimaryShareForProvider([shareOld, shareNewerNoLinks], null)?.shareId).toBe('sh-newer-no-links');

    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: { [sourceSelectionKey('dev-local', 'anthropic')]: true },
    });
    const fence = createPendingJoinFenceEngine(port);
    const submitPairingInvite = vi.fn();
    const revokeLink = vi.fn(async () => undefined);
    const warn = vi.fn();
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 10_000,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [
          {
            jobId: 'mhp_ambiguous',
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 11,
            targetPersonName: 'Guest 11',
            expiresAt: 100_000,
          },
          {
            jobId: 'mhp_parsed',
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 12,
            targetPersonName: 'Guest 12',
            expiresAt: 100_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite,
      revokePairingJob: vi.fn(),
    };

    const createSilentLink = vi.fn()
      .mockResolvedValueOnce({ link: 'https://opaque.invalid/ambiguous', linkId: 'e'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' })
      .mockResolvedValueOnce({ link: validInviteUrl, linkId: 'f'.repeat(64), expiresAt: '2026-02-02T00:00:00.000Z' });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [shareOld, shareNew],
        refreshHost: async () => undefined,
        createSilentLink,
        revokeLink,
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      warn,
      now: () => 10_000,
    });

    await reconciler.syncNow();
    expect(revokeLink).toHaveBeenCalledWith('e'.repeat(64));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Unable to resolve target shareId'),
      expect.objectContaining({ jobId: 'mhp_ambiguous', linkId: 'e'.repeat(64) }),
    );
    expect(getState().pendingInvites['mhp_ambiguous']).toBeUndefined();
    expect(getState().pendingInvites['mhp_parsed']?.shareId).toBe('sh-new');
    expect(submitPairingInvite).toHaveBeenCalledTimes(1);
    expect(submitPairingInvite).toHaveBeenCalledWith(
      'mhp_parsed',
      expect.objectContaining({ cindyShareId: 'sh-new', linkId: 'f'.repeat(64) }),
    );
  });

  it('protects unrestricted manual friends on sibling remote shares, reconciles cross-share members, and observes remote shares safely', async () => {
    const nowMs = 1_700_000_000_000;
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-remote', 'anthropic')]: true,
        [sourceSelectionKey('dev-remote', 'openai')]: true,
      },
      pendingInvites: {
        mhp_openai_unclaimed: {
          jobId: 'mhp_openai_unclaimed',
          sourceId: 'mhs_openai',
          hostDeviceId: 'dev-remote',
          localProviderId: 'openai',
          shareId: 'sh-openai-old',
          linkId: '9'.repeat(64),
          targetPersonId: 88,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'link_used_unclaimed',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const providerLevelModelWrites: Array<{ providerId: string; models: unknown; memberId?: string }> = [];
    const reportedBatches: Array<Array<{ cindyShareId?: string | null; state: string }>> = [];

    const remoteShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-anth-old',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-manual-old', displayName: 'Old Friend', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-01T00:00:00.000Z' },
        ],
        requests: [],
        links: [],
      },
      {
        shareId: 'sh-anth-new',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-02-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-psb-guest', displayName: 'Guest', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-02T00:00:00.000Z' },
        ],
        requests: [],
        links: [],
      },
      {
        shareId: 'sh-openai-new',
        providerId: 'openai',
        providerLabel: 'OpenAI',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-02-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-openai-stranger', displayName: 'Stranger', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-03T00:00:00.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_anth',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-anth-old',
            personId: 55,
            personName: 'Guest',
            cindyMemberId: 'mem-psb-guest',
            memberJoinedAt: nowMs,
            state: 'guest_joined' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_openai_unclaimed',
            sourceId: 'mhs_openai',
            hostDeviceId: 'dev-remote',
            localProviderId: 'openai',
            targetPersonId: 88,
            targetPersonName: 'Guest 88',
            expiresAt: nowMs + 60_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (reports) => {
        reportedBatches.push(reports);
        return { ok: true as const, updated: reports.length };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote Mac',
          platform: 'darwin',
          online: true,
          remoteControlEnabled: true,
          isSelf: false,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId, channel) => {
        if (channel === 'maker:provider:list') {
          return {
            ok: true,
            result: {
              providers: [
                makeProvider({ id: 'anthropic', name: 'Anthropic' }),
                makeProvider({ id: 'openai', name: 'OpenAI' }),
              ],
            },
          };
        }
        return { ok: true, result: [] };
      }),
      invokeManagement: vi.fn(async (_invoke, _deviceId, request) => {
        if (request.action === 'manage-share') {
          if (request.command.action === 'owned') {
            return { ready: true, shares: remoteShares };
          }
          if (request.command.action === 'get-model-access') {
            return { models: null, providerModels: null };
          }
          if (request.command.action === 'set-model-access') {
            providerLevelModelWrites.push({
              providerId: request.command.providerId,
              models: request.command.models,
              memberId: request.command.memberId,
            });
            return { ok: true };
          }
        }
        return { ok: true };
      }),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(reportedBatches).toHaveLength(1);
    expect(reportedBatches[0]).toEqual([
      expect.objectContaining({ cindyShareId: 'sh-anth-new', state: 'synced' }),
    ]);
    expect(providerLevelModelWrites.some((write) => !write.memberId)).toBe(false);
    expect(getState().manualMemberGenerations).toContain(
      memberGenerationKey('sh-anth-old', 'mem-manual-old', '2025-12-01T00:00:00.000Z'),
    );
    expect(getState().manualMemberGenerations).not.toContain(
      memberGenerationKey('sh-openai-new', 'mem-openai-stranger', '2026-02-03T00:00:00.000Z'),
    );
  });

  it('enforces zero-leak revokeUnusedPendingInvitesForMember rules for both pre-existing and newly claimed members', async () => {
    const nowMs = 1_700_000_000_000;
    const preExistingKey = memberGenerationKey('sh-1', 'mem-manual', '2025-12-01T00:00:00.000Z');
    const preExistingExpiredCleanKey = memberGenerationKey('sh-clean', 'mem-manual-clean', '2025-12-01T00:00:00.000Z');
    const preExistingExpiredDirtyKey = memberGenerationKey('sh-dirty', 'mem-manual-dirty', '2025-12-01T00:00:00.000Z');

    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
      },
      manualMemberGenerations: [preExistingKey, preExistingExpiredCleanKey, preExistingExpiredDirtyKey],
      pendingInvites: {
        mhp_pre_live: {
          jobId: 'mhp_pre_live',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-1',
          linkId: '1'.repeat(64),
          targetPersonId: 10,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 100_000,
          state: 'active',
        },
        mhp_pre_exp_clean: {
          jobId: 'mhp_pre_exp_clean',
          sourceId: 'mhs_clean',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-clean',
          linkId: '2'.repeat(64),
          targetPersonId: 11,
          expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS - 1_000,
          createdAt: nowMs - 200_000,
          state: 'active',
        },
        mhp_pre_exp_dirty: {
          jobId: 'mhp_pre_exp_dirty',
          sourceId: 'mhs_dirty',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-dirty',
          linkId: '3'.repeat(64),
          targetPersonId: 12,
          expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS - 1_000,
          createdAt: nowMs - 200_000,
          state: 'active',
        },
        mhp_new_sole_ok: {
          jobId: 'mhp_new_sole_ok',
          sourceId: 'mhs_new_ok',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-new-ok',
          linkId: '4'.repeat(64),
          targetPersonId: 20,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_new_dual_a: {
          jobId: 'mhp_new_dual_a',
          sourceId: 'mhs_new_dual',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-new-dual',
          linkId: '5'.repeat(64),
          targetPersonId: 21,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 2_000,
          state: 'active',
        },
        mhp_new_dual_b: {
          jobId: 'mhp_new_dual_b',
          sourceId: 'mhs_new_dual',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-new-dual',
          linkId: '6'.repeat(64),
          targetPersonId: 21,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_new_stranger: {
          jobId: 'mhp_new_stranger',
          sourceId: 'mhs_new_stranger',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-new-stranger',
          linkId: '7'.repeat(64),
          targetPersonId: 22,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_new_wrong_share: {
          jobId: 'mhp_new_wrong_share',
          sourceId: 'mhs_new_wrong',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-wrong-old',
          linkId: '8'.repeat(64),
          targetPersonId: 23,
          expiresAt: nowMs + 60_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const ownedShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ memberId: 'mem-manual', displayName: 'Manual', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-01T00:00:00.000Z' }],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-clean',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ memberId: 'mem-manual-clean', displayName: 'Manual Clean', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-01T00:00:00.000Z' }],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-dirty',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-manual-dirty', displayName: 'Manual Dirty', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2025-12-01T00:00:00.000Z' },
          { memberId: 'mem-unknown-dirty', displayName: 'Unknown', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' },
        ],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-new-ok',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ memberId: 'mem-new-ok', displayName: 'New OK', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' }],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-new-dual',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ memberId: 'mem-new-dual', displayName: 'New Dual', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' }],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-new-stranger',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [
          { memberId: 'mem-new-stranger', displayName: 'New Guest', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' },
          { memberId: 'mem-other-stranger', displayName: 'Other Unknown', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:01.000Z' },
        ],
        requests: [],
        links: undefined,
      },
      {
        shareId: 'sh-wrong-actual',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-01-01T00:00:00.000Z',
        members: [{ memberId: 'mem-new-wrong', displayName: 'Wrong Share Guest', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' }],
        requests: [],
        links: undefined,
      },
    ];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          { sourceId: 'mhs_1', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-1', personId: 10, personName: 'M', cindyMemberId: 'mem-manual', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_pre_live' },
          { sourceId: 'mhs_clean', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-clean', personId: 11, personName: 'MC', cindyMemberId: 'mem-manual-clean', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_pre_exp_clean' },
          { sourceId: 'mhs_dirty', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-dirty', personId: 12, personName: 'MD', cindyMemberId: 'mem-manual-dirty', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_pre_exp_dirty' },
          { sourceId: 'mhs_new_ok', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-new-ok', personId: 20, personName: 'N1', cindyMemberId: 'mem-new-ok', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_new_sole_ok' },
          { sourceId: 'mhs_new_dual', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-new-dual', personId: 21, personName: 'N2', cindyMemberId: 'mem-new-dual', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_new_dual_a' },
          { sourceId: 'mhs_new_stranger', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-new-stranger', personId: 22, personName: 'N3', cindyMemberId: 'mem-new-stranger', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_new_stranger' },
          { sourceId: 'mhs_new_wrong', hostDeviceId: 'dev-local', localProviderId: 'anthropic', cindyShareId: 'sh-wrong-actual', personId: 23, personName: 'N4', cindyMemberId: 'mem-new-wrong', memberJoinedAt: nowMs, state: 'guest_joined' as const, desiredAction: 'keep' as const, openModelKeys: ['claude-sonnet-4'], openWireModels: { 'claude-code': ['claude-sonnet-4'] }, pendingPairingJobId: 'mhp_new_wrong_share' },
        ],
        pendingInviteJobs: [
          { jobId: 'mhp_new_dual_b', sourceId: 'mhs_new_dual', hostDeviceId: 'dev-local', localProviderId: 'anthropic', targetPersonId: 21, targetPersonName: 'N2', expiresAt: nowMs + 60_000 },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const })),
    };

    const setMember = vi.fn(async () => undefined);
    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => ownedShares,
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(async () => {
          throw new Error('[INTERNAL] encrypted revoke failed');
        }),
        setMember,
        setModelAccess: vi.fn(async () => undefined),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    const state = getState();
    expect(state.pendingInvites['mhp_pre_live']?.state).toBe('active');
    expect(state.pendingInvites['mhp_pre_exp_clean']).toBeUndefined();
    expect(state.pendingInvites['mhp_pre_exp_dirty']).toBeUndefined();
    expect(setMember).toHaveBeenCalledWith('mem-unknown-dirty', 'remove');
    expect(state.pendingInvites['mhp_new_sole_ok']).toBeUndefined();
    expect(state.pendingInvites['mhp_new_dual_a']?.state).toBe('active');
    expect(state.pendingInvites['mhp_new_dual_b']?.state).toBe('active');
    expect(state.pendingInvites['mhp_new_stranger']?.state).toBe('active');
    expect(state.pendingInvites['mhp_new_wrong_share']?.state).toBe('active');
  });

  it('fast-cleans confirmed-expired invites with knownShare, logs structured warnings, keeps offline grace, and tracks pendingInviteCount', async () => {
    let nowMs = 1_700_000_000_000;
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
      },
      pendingInvites: {
        mhp_exp_clean: {
          jobId: 'mhp_exp_clean',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-clean',
          linkId: '1'.repeat(64),
          targetPersonId: 1,
          expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS - 5_000,
          createdAt: nowMs - 120_000,
          state: 'active',
        },
        mhp_exp_unknown: {
          jobId: 'mhp_exp_unknown',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-unknown',
          linkId: '2'.repeat(64),
          targetPersonId: 2,
          expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS - 5_000,
          createdAt: nowMs - 120_000,
          state: 'active',
        },
        mhp_within_skew: {
          jobId: 'mhp_within_skew',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-clean',
          linkId: '3'.repeat(64),
          targetPersonId: 3,
          expiresAt: nowMs - 15_000,
          createdAt: nowMs - 120_000,
          state: 'active',
        },
        mhp_remote_offline: {
          jobId: 'mhp_remote_offline',
          sourceId: 'mhs_remote',
          hostDeviceId: 'dev-remote-off',
          localProviderId: 'openai',
          shareId: 'sh-remote',
          linkId: '4'.repeat(64),
          targetPersonId: 4,
          expiresAt: nowMs - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS - 5_000,
          createdAt: nowMs - 120_000,
          state: 'active',
        },
        mhp_live_active: {
          jobId: 'mhp_live_active',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-clean',
          linkId: '5'.repeat(64),
          targetPersonId: 5,
          expiresAt: nowMs + 120_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
        mhp_live_orphan: {
          jobId: 'mhp_live_orphan',
          sourceId: 'mhs_1',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-clean',
          linkId: '6'.repeat(64),
          targetPersonId: 6,
          expiresAt: nowMs + 120_000,
          createdAt: nowMs - 1_000,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const warn = vi.fn();
    const setMember = vi.fn(async () => undefined);
    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [
          {
            jobId: 'mhp_live_active',
            sourceId: 'mhs_1',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 5,
            targetPersonName: 'Guest 5',
            expiresAt: nowMs + 120_000,
          },
        ],
      })),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(async () => ({ ok: true as const, jobId: '', state: 'revoked' as const })),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      invokeManagement: vi.fn(async () => {
        throw new Error('[DEVICE_OFFLINE] remote offline');
      }),
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-clean',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [],
            requests: [],
            links: undefined,
          },
          {
            shareId: 'sh-unknown',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            hostDeviceId: 'dev-local',
            createdAt: '2026-01-01T00:00:00.000Z',
            members: [
              { memberId: 'mem-unclaimed', displayName: 'Unclaimed', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-02-01T00:00:00.000Z' },
            ],
            requests: [],
            links: undefined,
          },
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(async () => {
          throw new Error('[INTERNAL] encrypted revoke failed');
        }),
        setMember,
        setModelAccess: vi.fn(async () => undefined),
        notifyMemberReady: vi.fn(),
      },
      warn,
      now: () => nowMs,
    });

    expect(reconciler.getHubState(null).pendingInviteCount).toBe(2);

    await reconciler.syncNow();
    const afterFirstSync = getState();
    expect(afterFirstSync.pendingInvites['mhp_exp_clean']).toBeUndefined();
    expect(afterFirstSync.pendingInvites['mhp_exp_unknown']).toBeUndefined();
    expect(setMember).toHaveBeenCalledWith('mem-unclaimed', 'remove');
    expect(afterFirstSync.pendingInvites['mhp_within_skew']?.state).toBe('active');
    expect(afterFirstSync.pendingInvites['mhp_remote_offline']?.state).toBe('active');
    expect(afterFirstSync.pendingInvites['mhp_live_active']?.state).toBe('active');
    expect(afterFirstSync.pendingInvites['mhp_live_orphan']?.state).toBe('active');
    expect(reconciler.getHubState(null).pendingInviteCount).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      'Failed to revoke pending provider share invite link during cleanup',
      expect.objectContaining({
        jobId: 'mhp_exp_clean',
        shareId: 'sh-clean',
        hostDeviceId: 'dev-local',
        code: 'INTERNAL',
        expired: true,
      }),
    );

    nowMs += MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS;
    await reconciler.syncNow();
    expect(getState().pendingInvites['mhp_remote_offline']).toBeUndefined();

    reconciler.clear();
    expect(reconciler.getHubState(null).pendingInviteCount).toBe(0);
  });
});

describe('Meka Provider Hub member note cleaning and prefix removal', () => {
  it('resolves member note writes with strict tri-state protection, UTF-16 safe truncation, and duplicate-name clearing', () => {
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: null,
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBe('顾超');
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: null,
        desiredPersonName: '顾超',
        displayName: '顾超',
      }),
    ).toBeNull();
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: '',
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBe('顾超');

    const withSurrogateAtBoundary = `${'a'.repeat(79)}😀tail`;
    const truncated = resolveMekaHubMemberNoteWrite({
      currentNote: null,
      desiredPersonName: withSurrogateAtBoundary,
      displayName: 'Someone',
    });
    expect(truncated).toBe('a'.repeat(79));
    expect(truncated?.length).toBeLessThanOrEqual(80);
    expect(truncated && truncated.charCodeAt(truncated.length - 1)).not.toBeGreaterThanOrEqual(0xd800);

    const withSurrogateInsideBoundary = `${'a'.repeat(78)}😀tail`;
    const keptEmoji = resolveMekaHubMemberNoteWrite({
      currentNote: null,
      desiredPersonName: withSurrogateInsideBoundary,
      displayName: 'Someone',
    });
    expect(keptEmoji).toBe(`${'a'.repeat(78)}😀`);
    expect(keptEmoji?.length).toBe(80);

    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: 'PSB:顾超',
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBe('顾超');
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: 'PSB:顾超',
        desiredPersonName: '顾超',
        displayName: '顾超',
      }),
    ).toBe('');
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: 'PSB:',
        desiredPersonName: '',
        displayName: 'GuChao',
      }),
    ).toBe('');
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: 'PSB:旧姓名',
        desiredPersonName: '',
        displayName: 'GuChao',
      }),
    ).toBe('旧姓名');

    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: '顾超',
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBeNull();
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: '顾超（客户端）',
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBeNull();
    expect(
      resolveMekaHubMemberNoteWrite({
        currentNote: undefined,
        desiredPersonName: '顾超',
        displayName: 'GuChao',
      }),
    ).toBeNull();
  });

  it('writes pure personName, cleans legacy PSB: notes, and skips clean/manual/undefined notes on remote shares', async () => {
    const initial = createDefaultMekaProviderHubState();
    initial.hubEnabled = true;
    const { port } = createMemoryPort(initial);
    const fence = createPendingJoinFenceEngine(port);
    const setNoteCalls: Array<{ memberId: string; note: string }> = [];
    const emojiOverflowName = `${'b'.repeat(79)}🚀extra`;

    const remoteOwnedShares = [
      {
        shareId: 'sh-remote',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-12-28T00:00:00.000Z',
        members: [
          { memberId: 'm-new', displayName: 'GuChao', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:01.000Z', note: null },
          { memberId: 'm-long', displayName: 'LongUser', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:02.000Z', note: null },
          { memberId: 'm-legacy', displayName: 'OldNick', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:03.000Z', note: 'PSB:顾超' },
          { memberId: 'm-legacy-same', displayName: '顾超', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:04.000Z', note: 'PSB:顾超' },
          { memberId: 'm-legacy-empty', displayName: 'BarePrefix', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:05.000Z', note: 'PSB:' },
          { memberId: 'm-clean', displayName: 'CleanNick', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:06.000Z', note: '顾超' },
          { memberId: 'm-manual', displayName: 'ManualNick', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:07.000Z', note: '顾超（客户端）' },
          { memberId: 'm-legacy-host', displayName: 'LegacyHostNick', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:08.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const makeDesired = (personId: number, cindyMemberId: string, personName: string) => ({
      sourceId: 'src-remote',
      hostDeviceId: 'dev-remote',
      localProviderId: 'anthropic',
      cindyShareId: 'sh-remote',
      personId,
      personName,
      cindyMemberId,
      memberJoinedAt: 1_700_000_000_000,
      state: 'synced' as const,
      desiredAction: 'keep' as const,
      openModelKeys: ['claude-sonnet-4'],
      openWireModels: { 'claude-code': ['claude-sonnet-4'] },
      pendingPairingJobId: null,
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: Date.now(),
        sources: [],
        desiredMemberships: [
          makeDesired(1, 'm-new', '顾超'),
          makeDesired(2, 'm-long', emojiOverflowName),
          makeDesired(3, 'm-legacy', '顾超'),
          makeDesired(4, 'm-legacy-same', '顾超'),
          makeDesired(5, 'm-legacy-empty', ''),
          makeDesired(6, 'm-clean', '顾超'),
          makeDesired(7, 'm-manual', '顾超'),
          makeDesired(8, 'm-legacy-host', '顾超'),
        ],
        pendingInviteJobs: [],
      })),
      submitPairingInvite: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 8 })),
      deleteSource: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        { deviceId: 'dev-remote', name: 'Remote', online: true, isCurrent: false, platform: 'linux', remoteControlEnabled: true } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId, channel) => {
        if (channel === 'maker:provider:list') {
          return { ok: true, result: { providers: [makeProvider()] } };
        }
        return { ok: true };
      }),
      invokeManagement: vi.fn(async (_invoke, _deviceId, request) => {
        if (request.action === 'manage-share') {
          if (request.command.action === 'owned') {
            return { ready: true, shares: remoteOwnedShares };
          }
          if (request.command.action === 'set-member-note') {
            setNoteCalls.push({ memberId: request.command.memberId, note: request.command.note });
            const member = remoteOwnedShares[0]?.members.find(
              (item) => item.memberId === request.command.memberId,
            );
            if (member && 'note' in member) {
              member.note = request.command.note || null;
            }
            return { ok: true };
          }
          if (request.command.action === 'set-model-access') {
            return { ok: true };
          }
          if (request.command.action === 'get-model-access') {
            return { models: ['claude-sonnet-4'], providerModels: ['claude-sonnet-4'] };
          }
        }
        return { ok: true };
      }),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();

    expect(setNoteCalls).toEqual([
      { memberId: 'm-new', note: '顾超' },
      { memberId: 'm-long', note: 'b'.repeat(79) },
      { memberId: 'm-legacy', note: '顾超' },
      { memberId: 'm-legacy-same', note: '' },
      { memberId: 'm-legacy-empty', note: '' },
    ]);

    setNoteCalls.length = 0;
    await reconciler.syncNow();
    expect(setNoteCalls).toEqual([]);
  });

  it('cleans legacy PSB: notes and preserves manual notes in reconcileLocalDesiredMembership', async () => {
    const initial = createDefaultMekaProviderHubState();
    initial.hubEnabled = true;
    const { port } = createMemoryPort(initial);
    const fence = createPendingJoinFenceEngine(port);
    const localNotes: Record<string, string> = {
      'lm-legacy': 'PSB:顾超',
      'lm-legacy-same': 'PSB:同名用户',
      'lm-clean': '顾超',
      'lm-manual': '顾超（客户端）',
    };
    const setMemberNote = vi.fn(async (memberId: string, note: string) => {
      if (note) localNotes[memberId] = note;
      else delete localNotes[memberId];
    });

    const localOwnedShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-local',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-12-28T00:00:00.000Z',
        members: [
          { memberId: 'lm-new', displayName: 'NewNick', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:01.000Z' },
          { memberId: 'lm-legacy', displayName: 'OldNick', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:02.000Z' },
          { memberId: 'lm-legacy-same', displayName: '同名用户', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:03.000Z' },
          { memberId: 'lm-clean', displayName: 'CleanNick', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:04.000Z' },
          { memberId: 'lm-manual', displayName: 'ManualNick', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:05.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const makeDesired = (personId: number, cindyMemberId: string, personName: string) => ({
      sourceId: 'src-local',
      hostDeviceId: 'dev-local',
      localProviderId: 'anthropic',
      cindyShareId: 'sh-local',
      personId,
      personName,
      cindyMemberId,
      memberJoinedAt: 1_700_000_000_000,
      state: 'synced' as const,
      desiredAction: 'keep' as const,
      openModelKeys: ['claude-sonnet-4'],
      openWireModels: { 'claude-code': ['claude-sonnet-4'] },
      pendingPairingJobId: null,
    });

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: Date.now(),
        sources: [],
        desiredMemberships: [
          makeDesired(11, 'lm-new', '新人'),
          makeDesired(12, 'lm-legacy', '顾超'),
          makeDesired(13, 'lm-legacy-same', '同名用户'),
          makeDesired(14, 'lm-clean', '顾超'),
          makeDesired(15, 'lm-manual', '顾超'),
        ],
        pendingInviteJobs: [],
      })),
      submitPairingInvite: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 5 })),
      deleteSource: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => localOwnedShares,
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(async () => undefined),
        getMemberNotes: () => ({ ...localNotes }),
        setMemberNote,
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();

    expect(setMemberNote.mock.calls).toEqual([
      ['lm-new', '新人'],
      ['lm-legacy', '顾超'],
      ['lm-legacy-same', ''],
    ]);
    expect(localNotes).toEqual({
      'lm-new': '新人',
      'lm-legacy': '顾超',
      'lm-clean': '顾超',
      'lm-manual': '顾超（客户端）',
    });

    setMemberNote.mockClear();
    await reconciler.syncNow();
    expect(setMemberNote).not.toHaveBeenCalled();
  });

  it('sweeps legacy PSB: notes across paused, exited, and dual-share members on both local and remote without duplicate writes and runs 0 RPC in steady state', async () => {
    const initial = createDefaultMekaProviderHubState();
    initial.hubEnabled = true;
    const { port } = createMemoryPort(initial);
    const fence = createPendingJoinFenceEngine(port);

    const localNotes: Record<string, string> = {
      'lm-main': 'PSB:主循环本地',
      'lm-paused': 'PSB:本地暂停',
      'lm-second': 'PSB:第二张本机',
      'lm-same': 'PSB:LocalSame',
      'lm-manual': '本机手写备注',
    };
    const localSetNote = vi.fn(async (memberId: string, note: string) => {
      if (note) localNotes[memberId] = note;
      else delete localNotes[memberId];
    });
    const localOwnedShares: ProviderShareOwned[] = [
      {
        shareId: 'sh-local-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-12-28T00:00:00.000Z',
        members: [
          { memberId: 'lm-main', displayName: 'MainLocal', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:00:01.000Z' },
          { memberId: 'lm-paused', displayName: 'PausedLocal', avatarUrl: null, region: 'cn', status: 'paused', joinedAt: '2026-12-28T00:00:02.000Z' },
        ],
        requests: [],
        links: [],
      },
      {
        shareId: 'sh-local-2',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-local',
        createdAt: '2026-12-28T00:10:00.000Z',
        members: [
          { memberId: 'lm-second', displayName: 'SecondLocal', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:10:01.000Z' },
          { memberId: 'lm-same', displayName: 'LocalSame', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:10:02.000Z' },
          { memberId: 'lm-manual', displayName: 'ManualLocal', avatarUrl: null, region: 'cn', status: 'active', joinedAt: '2026-12-28T00:10:03.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const remoteSetNoteCalls: Array<{ memberId: string; note: string }> = [];
    const remoteOwnedShares = [
      {
        shareId: 'sh-remote-1',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-12-28T00:00:00.000Z',
        members: [
          { memberId: 'rm-main', displayName: 'MainRemote', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:00:01.000Z', note: 'PSB:主循环远端' as string | null },
          { memberId: 'rm-paused', displayName: 'PausedRemote', avatarUrl: null, region: 'cn' as const, status: 'paused' as const, joinedAt: '2026-12-28T00:00:02.000Z', note: 'PSB:远端暂停' as string | null },
        ],
        requests: [],
        links: [],
      },
      {
        shareId: 'sh-remote-2',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-12-28T00:10:00.000Z',
        members: [
          { memberId: 'rm-second', displayName: 'SecondRemote', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:10:01.000Z', note: 'PSB:第二张远端' as string | null },
          { memberId: 'rm-same', displayName: 'RemoteSame', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:10:02.000Z', note: 'PSB:RemoteSame' as string | null },
          { memberId: 'rm-manual', displayName: 'ManualRemote', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:10:03.000Z', note: '远端手写备注' as string | null },
          { memberId: 'rm-legacy-host', displayName: 'OldHost', avatarUrl: null, region: 'cn' as const, status: 'active' as const, joinedAt: '2026-12-28T00:10:04.000Z' },
        ],
        requests: [],
        links: [],
      },
    ];

    const psb = {
      getCatalog: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: Date.now(),
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'src-local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local-1',
            personId: 1,
            personName: '主循环本地',
            cindyMemberId: 'lm-main',
            memberJoinedAt: 1_700_000_000_000,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
          {
            sourceId: 'src-remote',
            hostDeviceId: 'dev-remote',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-remote-1',
            personId: 2,
            personName: '主循环远端',
            cindyMemberId: 'rm-main',
            memberJoinedAt: 1_700_000_000_000,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: { 'claude-code': ['claude-sonnet-4'] },
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [],
      })),
      submitPairingInvite: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 2 })),
      deleteSource: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [
        { deviceId: 'dev-remote', name: 'Remote', online: true, isCurrent: false, platform: 'linux', remoteControlEnabled: true } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId, channel) => {
        if (channel === 'maker:provider:list') {
          return { ok: true, result: { providers: [makeProvider()] } };
        }
        return { ok: true };
      }),
      invokeManagement: vi.fn(async (_invoke, _deviceId, request) => {
        if (request.action === 'manage-share') {
          if (request.command.action === 'owned') {
            return { ready: true, shares: remoteOwnedShares };
          }
          if (request.command.action === 'set-member-note') {
            remoteSetNoteCalls.push({ memberId: request.command.memberId, note: request.command.note });
            for (const share of remoteOwnedShares) {
              const member = share.members.find((item) => item.memberId === request.command.memberId);
              if (member && 'note' in member) {
                member.note = request.command.note || null;
              }
            }
            return { ok: true };
          }
          if (request.command.action === 'get-model-access') {
            return { models: ['claude-sonnet-4'], providerModels: ['claude-sonnet-4'] };
          }
        }
        return { ok: true };
      }),
      localShare: {
        getOwnedSnapshot: () => localOwnedShares,
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(async () => undefined),
        getMemberNotes: () => ({ ...localNotes }),
        setMemberNote: localSetNote,
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();

    expect(localSetNote.mock.calls).toEqual([
      ['lm-main', '主循环本地'],
      ['lm-paused', '本地暂停'],
      ['lm-second', '第二张本机'],
      ['lm-same', ''],
    ]);
    expect(remoteSetNoteCalls).toEqual([
      { memberId: 'rm-main', note: '主循环远端' },
      { memberId: 'rm-paused', note: '远端暂停' },
      { memberId: 'rm-second', note: '第二张远端' },
      { memberId: 'rm-same', note: '' },
    ]);

    localSetNote.mockClear();
    remoteSetNoteCalls.length = 0;
    await reconciler.syncNow();
    expect(localSetNote).not.toHaveBeenCalled();
    expect(remoteSetNoteCalls).toEqual([]);
  });

  it('logs warnings and throttles sweep failures to 3 detailed warnings plus a summary per sync pass', async () => {
    const initial = createDefaultMekaProviderHubState();
    initial.hubEnabled = true;
    const { port } = createMemoryPort(initial);
    const fence = createPendingJoinFenceEngine(port);
    const warn = vi.fn();

    const remoteOwnedShares = [
      {
        shareId: 'sh-remote-fail',
        providerId: 'anthropic',
        providerLabel: 'Anthropic',
        hostDeviceId: 'dev-remote',
        createdAt: '2026-12-28T00:00:00.000Z',
        members: [1, 2, 3, 4, 5].map((idx) => ({
          memberId: `rm-fail-${idx}`,
          displayName: `User${idx}`,
          avatarUrl: null,
          region: 'cn' as const,
          status: 'paused' as const,
          joinedAt: '2026-12-28T00:00:01.000Z',
          note: `PSB:姓名${idx}`,
        })),
        requests: [],
        links: [],
      },
    ];

    const psb = {
      getCatalog: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: Date.now(),
        sources: [],
        desiredMemberships: [],
        pendingInviteJobs: [],
      })),
      submitPairingInvite: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      deleteSource: vi.fn(),
    } as unknown as MekaProviderHubPsbClient;

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        { deviceId: 'dev-remote', name: 'Remote', online: true, isCurrent: false, platform: 'linux', remoteControlEnabled: true } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId, channel) => {
        if (channel === 'maker:provider:list') {
          return { ok: true, result: { providers: [makeProvider()] } };
        }
        return { ok: true };
      }),
      invokeManagement: vi.fn(async (_invoke, _deviceId, request) => {
        if (request.action === 'manage-share') {
          if (request.command.action === 'owned') {
            return { ready: true, shares: remoteOwnedShares };
          }
          if (request.command.action === 'set-member-note') {
            throw new Error('remote note write failed');
          }
        }
        return { ok: true };
      }),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      warn,
    });

    await reconciler.syncNow();

    const sweepDetailWarns = warn.mock.calls.filter(
      ([msg]) => msg === 'Failed to sweep legacy PSB provider share member note',
    );
    const sweepSummaryWarns = warn.mock.calls.filter(
      ([msg]) => msg === 'Additional legacy PSB member note sweep failures suppressed in this sync pass',
    );
    expect(sweepDetailWarns).toHaveLength(3);
    expect(sweepSummaryWarns).toHaveLength(1);
    expect(sweepSummaryWarns[0]?.[1]).toEqual({ totalFailed: 5, suppressedCount: 2 });
  });

  it('preserves shareEnabled and skips owned retry storm when remote provider list succeeds but owned probe times out', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    const warn = vi.fn();
    let ownedAttempts = 0;
    let ownedAttemptsBeforeReconcile = 0;
    let ownedAttemptsAfterReconcile = 0;
    let getMySourcesCalls = 0;

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => {
        getMySourcesCalls += 1;
        if (getMySourcesCalls === 2) {
          ownedAttemptsAfterReconcile = ownedAttempts;
        }
        return {
          ok: true as const,
          sources: [
            {
              sourceId: 'mhs_remote_openai',
              hostDeviceId: 'dev-intlubtu',
              hostDeviceName: 'intlubtu',
              isRemoteUpstream: true,
              controllerDeviceId: 'dev-local',
              localProviderId: 'openai',
              providerName: 'OpenAI',
              providerKind: 'subscription' as const,
              cindyShareId: 'sh-openai',
              shareEnabled: true,
              adminStatus: 'open' as const,
              hostOnline: true,
              remoteControlReady: true,
              lastSeenAt: 1_700_000_000_000,
              revision: 1,
              models: [
                {
                  modelId: 'm-1',
                  modelKey: 'gpt-6.3-astra',
                  displayName: 'GPT 6.3 Astra',
                  agents: { codex: { wireModelId: 'gpt-6.3-astra' } },
                  sourcePresent: true,
                },
              ],
              memberCount: 2,
              syncedMemberCount: 2,
            },
          ],
        };
      }),
      syncSources: vi.fn(async (payload) => {
        ownedAttemptsBeforeReconcile = ownedAttempts;
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [
            {
              sourceId: 'mhs_remote_openai',
              hostDeviceId: 'dev-intlubtu',
              localProviderId: 'openai',
              cindyShareId: 'sh-openai',
              personId: 11,
              personName: 'Member A',
              cindyMemberId: 'mem-a',
              memberJoinedAt: 1_700_000_000_000,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-6.3-astra'],
              openWireModels: { codex: ['gpt-6.3-astra'] },
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_remote_openai',
              hostDeviceId: 'dev-intlubtu',
              localProviderId: 'openai',
              cindyShareId: 'sh-openai',
              personId: 12,
              personName: 'Member B',
              cindyMemberId: 'mem-b',
              memberJoinedAt: 1_700_000_000_000,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-6.3-astra'],
              openWireModels: { codex: ['gpt-6.3-astra'] },
              pendingPairingJobId: null,
            },
          ],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const invokeManagement = vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
      const cmd = (request as { command?: { action?: string } }).command;
      if (cmd?.action === 'owned') {
        ownedAttempts += 1;
        return await new Promise<never>(() => undefined);
      }
      return { ok: true };
    });

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      remoteProbeTimeoutMs: 25,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-intlubtu',
          name: 'intlubtu',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId: string, channel: string) => {
        if (channel === 'maker:provider:list') {
          return {
            ok: true as const,
            result: {
              providers: [
                makeProvider({
                  id: 'openai',
                  name: 'OpenAI',
                  remoteInvocationEnabled: true,
                  agents: ['codex'],
                  models: {
                    codex: [
                      {
                        id: 'gpt-6.3-astra',
                        name: 'GPT 6.3 Astra',
                        contextWindow: 128_000,
                        efforts: [],
                        defaultEffort: null,
                      },
                    ],
                  },
                }),
              ],
            },
          };
        }
        return { ok: true as const, result: [] };
      }),
      invokeManagement: invokeManagement as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      warn,
    });

    const view = await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const reported = syncedPayloads[0]!.sources.find(
      (source) => source.hostDeviceId === 'dev-intlubtu' && source.localProviderId === 'openai',
    );
    expect(reported).toMatchObject({
      hostDeviceId: 'dev-intlubtu',
      localProviderId: 'openai',
      shareEnabled: true,
      hostOnline: true,
      remoteControlReady: false,
      cindyShareId: 'sh-openai',
    });
    expect(reported?.models.map((model) => model.modelKey)).toEqual(['gpt-6.3-astra']);
    expect(ownedAttemptsBeforeReconcile).toBe(1);
    expect(ownedAttemptsAfterReconcile).toBe(1);
    expect(ownedAttempts).toBe(2);
    expect(psb.reportMembershipReconcile).not.toHaveBeenCalled();

    const remoteProviderView = view.devices
      .find((device) => device.deviceId === 'dev-intlubtu')
      ?.providers.find((provider) => provider.localProviderId === 'openai');
    expect(remoteProviderView).toMatchObject({
      shareable: false,
      shareEnabled: true,
      unshareableReason: '远端设备响应超时，请稍后重试或检查该设备连接',
    });
    expect(warn).toHaveBeenCalledWith(
      'Preserving Meka Hub shareEnabled during degraded or transiently unavailable provider probe',
      expect.objectContaining({
        hostDeviceId: 'dev-intlubtu',
        localProviderId: 'openai',
        sourceId: 'mhs_remote_openai',
      }),
    );

    await expect(
      reconciler.setProviderShare({ hostDeviceId: 'dev-intlubtu', localProviderId: 'openai', enabled: true }),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_SHAREABLE' });
  });

  it('preserves cached remote plugin engine on partial probe timeout and distinguishes transient owned errors from unsupported versions', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_remote_agy',
            hostDeviceId: 'dev-remote-mix',
            hostDeviceName: 'Remote Mix',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'acp-plugin:antigravity:agy',
            providerName: 'Antigravity',
            providerKind: 'plugin' as const,
            cindyShareId: 'sh-agy',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-agy',
                modelKey: 'gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
          {
            sourceId: 'mhs_remote_anthropic',
            hostDeviceId: 'dev-remote-err',
            hostDeviceName: 'Remote Err',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'api' as const,
            cindyShareId: 'sh-anth',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      remoteProbeTimeoutMs: 25,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote-mix',
          name: 'Remote Mix',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-remote-err',
          name: 'Remote Err',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (deviceId: string, channel: string) => {
        if (channel === 'maker:provider:list') {
          return {
            ok: true as const,
            result: {
              providers: [makeProvider({ id: 'anthropic', name: 'Anthropic', remoteInvocationEnabled: true })],
            },
          };
        }
        if (deviceId === 'dev-remote-mix' && channel === 'maker:list-plugin-engines') {
          return await new Promise<never>(() => undefined);
        }
        return { ok: true as const, result: [] };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string } }).command;
        if (cmd?.action === 'owned') {
          if (deviceId === 'dev-remote-err') {
            throw new Error('[DEVICE_OFFLINE] target device offline');
          }
          return { ready: true, shares: [] };
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const view = await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const agyReported = syncedPayloads[0]!.sources.find(
      (source) => source.hostDeviceId === 'dev-remote-mix' && source.localProviderId === 'acp-plugin:antigravity:agy',
    );
    expect(agyReported).toMatchObject({
      shareEnabled: true,
      remoteControlReady: false,
      cindyShareId: 'sh-agy',
    });
    expect(agyReported?.models.map((model) => model.modelKey)).toEqual(['gemini-2.5-pro']);

    const errReported = syncedPayloads[0]!.sources.find(
      (source) => source.hostDeviceId === 'dev-remote-err' && source.localProviderId === 'anthropic',
    );
    expect(errReported).toMatchObject({
      shareEnabled: true,
      remoteControlReady: false,
    });
    const errProviderView = view.devices
      .find((device) => device.deviceId === 'dev-remote-err')
      ?.providers.find((provider) => provider.localProviderId === 'anthropic');
    expect(errProviderView).toMatchObject({
      shareable: false,
      unshareableReason: '远端设备共享管理暂不可达，请稍后重试或检查该设备连接',
    });
  });

  it('preserves shareEnabled and cached models on transient runtime unavailability while still disabling policy-blocked sources', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {
        [sourceSelectionKey('dev-local', 'anthropic')]: true,
        [sourceSelectionKey('dev-local', 'acp-plugin:antigravity:agy')]: true,
        [sourceSelectionKey('dev-local', 'meka')]: true,
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_local_anth',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-local-anth',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-anth',
                modelKey: 'claude-sonnet-4',
                displayName: 'Claude Sonnet 4',
                agents: { 'claude-code': { wireModelId: 'claude-sonnet-4' } },
                sourcePresent: true,
              },
            ],
            memberCount: 2,
            syncedMemberCount: 2,
          },
          {
            sourceId: 'mhs_local_agy',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'acp-plugin:antigravity:agy',
            providerName: 'Antigravity',
            providerKind: 'plugin' as const,
            cindyShareId: 'sh-local-agy',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-agy',
                modelKey: 'gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
          {
            sourceId: 'mhs_legacy_meka',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'meka',
            providerName: 'Cindy Meka',
            providerKind: 'managed' as const,
            cindyShareId: 'sh-meka',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: false,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [],
            memberCount: 0,
            syncedMemberCount: 0,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({ id: 'anthropic', name: 'Anthropic', connected: false, agents: [], models: {} }),
        makeProvider({ id: 'meka', name: 'Cindy Meka', connected: true }),
      ],
      listLocalPluginEngines: async () => [
        makePluginEngine({
          availability: { state: 'unavailable', reason: 'restarting' },
          models: [],
        }),
      ],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const anth = syncedPayloads[0]!.sources.find((source) => source.localProviderId === 'anthropic');
    expect(anth).toMatchObject({
      shareEnabled: true,
      remoteControlReady: false,
    });
    expect(anth?.models.map((model) => model.modelKey)).toEqual(['claude-sonnet-4']);

    const agy = syncedPayloads[0]!.sources.find((source) => source.localProviderId === 'acp-plugin:antigravity:agy');
    expect(agy).toMatchObject({
      shareEnabled: true,
      remoteControlReady: false,
    });
    expect(agy?.models.map((model) => model.modelKey)).toEqual(['gemini-2.5-pro']);

    const meka = syncedPayloads[0]!.sources.find((source) => source.localProviderId === 'meka');
    expect(meka).toMatchObject({
      shareEnabled: false,
      remoteControlReady: false,
    });
  });

  it('preserves shareEnabled when remote provider temporarily reports remoteInvocationEnabled false', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_remote_openai',
            hostDeviceId: 'dev-remote',
            hostDeviceName: 'Remote',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-openai',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [],
            memberCount: 3,
            syncedMemberCount: 3,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId: string, channel: string) => {
        if (channel === 'maker:provider:list') {
          return {
            ok: true as const,
            result: {
              providers: [makeProvider({ id: 'openai', name: 'OpenAI', remoteInvocationEnabled: false })],
            },
          };
        }
        return { ok: true as const, result: [] };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string } }).command;
        if (cmd?.action === 'owned') {
          return { ready: true, shares: [] };
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const reported = syncedPayloads[0]!.sources.find(
      (source) => source.hostDeviceId === 'dev-remote' && source.localProviderId === 'openai',
    );
    expect(reported).toMatchObject({
      shareEnabled: true,
      remoteControlReady: false,
    });
  });

  it('skips ACL writes and tightening on degraded live snapshots while preserving cached models even when connected with empty models', async () => {
    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    const reconcileReports: Parameters<MekaProviderHubPsbClient['reportMembershipReconcile']>[0][] = [];
    const localSetModelAccess = vi.fn(async () => undefined);
    const remoteSetModelAccessCalls: unknown[] = [];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_local_empty',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-local',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-local-1',
                modelKey: 'claude-sonnet-4',
                displayName: 'Claude Sonnet 4',
                agents: { 'claude-code': { wireModelId: 'claude-sonnet-4' } },
                adminStatus: 'open' as const,
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
          {
            sourceId: 'mhs_remote_degraded',
            hostDeviceId: 'dev-remote',
            hostDeviceName: 'Remote',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-remote',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-remote-1',
                modelKey: 'gpt-5',
                displayName: 'GPT-5',
                agents: { codex: { wireModelId: 'gpt-5' } },
                adminStatus: 'open' as const,
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
          {
            sourceId: 'mhs_local_plugin_degraded',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'acp-plugin:antigravity:agy',
            providerName: 'Antigravity',
            providerKind: 'plugin' as const,
            cindyShareId: 'sh-plugin',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm-plug-1',
                modelKey: 'gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
                adminStatus: 'open' as const,
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [
            {
              sourceId: 'mhs_local_empty',
              hostDeviceId: 'dev-local',
              localProviderId: 'anthropic',
              cindyShareId: 'sh-local',
              personId: 11,
              personName: 'Alice',
              guestDeviceId: 'dev-alice',
              cindyMemberId: 'mem-local',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['claude-sonnet-4'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_remote_degraded',
              hostDeviceId: 'dev-remote',
              localProviderId: 'openai',
              cindyShareId: 'sh-remote',
              personId: 12,
              personName: 'Bob',
              guestDeviceId: 'dev-bob',
              cindyMemberId: 'mem-remote',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_local_plugin_degraded',
              hostDeviceId: 'dev-local',
              localProviderId: 'acp-plugin:antigravity:agy',
              cindyShareId: 'sh-plugin',
              personId: 13,
              personName: 'Carol',
              guestDeviceId: 'dev-carol',
              cindyMemberId: 'mem-plugin',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gemini-2.5-pro'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
          ],
          pendingInviteJobs: [
            {
              jobId: 'mhp_remote_degraded_invite',
              sourceId: 'mhs_remote_degraded',
              hostDeviceId: 'dev-remote',
              localProviderId: 'openai',
              targetPersonId: 19,
              targetPersonName: 'Dan',
              expiresAt: 1_700_000_500_000,
            },
          ],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (report) => {
        reconcileReports.push(report);
        return { ok: true as const, updated: 0 };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [
        makeProvider({ id: 'anthropic', name: 'Anthropic', connected: true, agents: ['claude-code'], models: {} }),
      ],
      listLocalPluginEngines: async () => [
        makePluginEngine({
          availability: { state: 'unavailable', reason: 'booting' },
          models: [],
        }),
      ],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote',
          name: 'Remote',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId: string, channel: string, payload?: unknown) => {
        if (channel === 'maker:provider:list') {
          return {
            ok: true as const,
            result: {
              providers: [makeProvider({ id: 'openai', name: 'OpenAI', connected: false, agents: [], models: {} })],
            },
          };
        }
        if (channel === 'maker:list-plugin-engines') {
          return { ok: true as const, result: [] };
        }
        if (channel === 'maker:provider:set-remote-model-access') {
          remoteSetModelAccessCalls.push(payload);
          return { ok: true as const, result: {} };
        }
        return { ok: true as const, result: {} };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string } }).command;
        if (cmd?.action === 'set-model-access') {
          remoteSetModelAccessCalls.push(cmd);
          return { ok: true };
        }
        if (cmd?.action === 'create-link') {
          return {
            shareId: 'sh-remote',
            link: 'https://cindy.test/invite/degraded',
            linkId: '9'.repeat(64),
            expiresAt: '2026-02-02T00:00:00.000Z',
          };
        }
        if (cmd?.action === 'owned') {
          return {
            ready: true,
            shares: [
              {
                shareId: 'sh-remote',
                providerId: 'openai',
                providerLabel: 'OpenAI',
                status: 'active',
                members: [
                  { memberId: 'mem-remote', guestDeviceId: 'dev-bob', status: 'active', note: 'Bob' },
                ],
                links: [],
              },
            ],
          };
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-local',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            status: 'active',
            members: [{ memberId: 'mem-local', guestDeviceId: 'dev-alice', status: 'active', note: 'Alice' }],
            links: [],
          } as never,
          {
            shareId: 'sh-plugin',
            providerId: 'acp-plugin:antigravity:agy',
            providerLabel: 'Antigravity',
            status: 'active',
            members: [{ memberId: 'mem-plugin', guestDeviceId: 'dev-carol', status: 'active', note: 'Carol' }],
            links: [],
          } as never,
        ],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: localSetModelAccess,
        notifyMemberReady: vi.fn(),
      },
    });

    await reconciler.syncNow();
    expect(syncedPayloads).toHaveLength(1);
    const localAnth = syncedPayloads[0]!.sources.find((s) => s.localProviderId === 'anthropic');
    expect(localAnth?.shareEnabled).toBe(true);
    expect(localAnth?.models.map((m) => m.modelKey)).toEqual(['claude-sonnet-4']);

    expect(localSetModelAccess).not.toHaveBeenCalled();
    expect(remoteSetModelAccessCalls).toHaveLength(0);
    expect(reconcileReports).toHaveLength(0);
  });

  it('fails closed in processRemotePendingInvite when owned snapshot fails before or after create-link', async () => {
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const submitPairingInvite = vi.fn();
    const revokeLinkCalls: string[] = [];
    const setModelAccessCalls: unknown[] = [];
    let ownedCallCount = 0;
    let createLinkCalls = 0;

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: 1_700_000_010_000,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_cold_existing',
            hostDeviceId: 'dev-cold-existing',
            localProviderId: 'openai',
            cindyShareId: 'sh-existing',
            personId: 100,
            personName: 'Existing Member',
            guestDeviceId: 'dev-existing',
            cindyMemberId: 'mem-existing',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['gpt-5'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_fail_before',
            sourceId: 'mhs_fail_before',
            hostDeviceId: 'dev-fail-before',
            localProviderId: 'openai',
            targetPersonId: 101,
            targetPersonName: 'User A',
            expiresAt: 1_700_000_500_000,
          },
          {
            jobId: 'mhp_fail_after',
            sourceId: 'mhs_fail_after',
            hostDeviceId: 'dev-fail-after',
            localProviderId: 'openai',
            targetPersonId: 102,
            targetPersonName: 'User B',
            expiresAt: 1_700_000_500_000,
          },
          {
            jobId: 'mhp_cold_existing',
            sourceId: 'mhs_cold_existing',
            hostDeviceId: 'dev-cold-existing',
            localProviderId: 'openai',
            targetPersonId: 103,
            targetPersonName: 'User C',
            expiresAt: 1_700_000_500_000,
          },
        ],
      })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite,
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-fail-before',
          name: 'Remote Fail Before',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-fail-after',
          name: 'Remote Fail After',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-cold-existing',
          name: 'Remote Cold Existing',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId: string, channel: string, payload?: unknown) => {
        if (channel === 'maker:provider:list') {
          return { ok: true as const, result: { providers: [makeProvider({ id: 'openai', name: 'OpenAI' })] } };
        }
        if (channel === 'maker:provider:set-remote-model-access') {
          setModelAccessCalls.push(payload);
          return { ok: true as const, result: {} };
        }
        return { ok: true as const, result: [] };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string; linkId?: string } }).command;
        if (cmd?.action === 'set-model-access') {
          setModelAccessCalls.push({ deviceId, cmd });
          return { ok: true };
        }
        if (cmd?.action === 'owned') {
          if (deviceId === 'dev-fail-before') {
            throw new Error('timeout');
          }
          if (deviceId === 'dev-cold-existing') {
            return { ready: true, shares: [] };
          }
          ownedCallCount += 1;
          if (ownedCallCount === 1) {
            return { ready: true, shares: [] };
          }
          throw new Error('post-create timeout');
        }
        if (cmd?.action === 'create-link') {
          createLinkCalls += 1;
          return {
            shareId: 'sh-new',
            link: 'https://cindy.test/invite/orphan',
            linkId: 'd'.repeat(64),
            expiresAt: '2026-02-02T00:00:00.000Z',
          };
        }
        if (cmd?.action === 'revoke-link' && cmd.linkId) {
          revokeLinkCalls.push(cmd.linkId);
          return { ok: true };
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => 1_700_000_010_000,
    });

    await reconciler.syncNow();
    expect(createLinkCalls).toBe(1);
    expect(revokeLinkCalls).toEqual(['d'.repeat(64)]);
    expect(submitPairingInvite).not.toHaveBeenCalled();
    expect(getState().pendingInvites['mhp_fail_before']).toBeUndefined();
    expect(getState().pendingInvites['mhp_fail_after']).toBeUndefined();
    expect(getState().pendingInvites['mhp_cold_existing']).toBeUndefined();
    expect(setModelAccessCalls).toEqual([
      expect.objectContaining({ deviceId: 'dev-fail-after' }),
    ]);
  });

  it('treats remote owned ready:false and cold-start empty shares safely and stops mid-pass owned retries on timeout', async () => {
    const nowMs = 1_700_000_100_000;
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
      pendingInvites: {
        mhp_used_not_ready: {
          jobId: 'mhp_used_not_ready',
          sourceId: 'mhs_not_ready',
          hostDeviceId: 'dev-not-ready',
          localProviderId: 'openai',
          shareId: 'sh-not-ready',
          linkId: 'a'.repeat(64),
          targetPersonId: 1,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 60_000,
          state: 'link_used_unclaimed',
        },
        mhp_used_cold: {
          jobId: 'mhp_used_cold',
          sourceId: 'mhs_cold',
          hostDeviceId: 'dev-cold',
          localProviderId: 'openai',
          shareId: 'sh-cold',
          linkId: 'b'.repeat(64),
          targetPersonId: 2,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 60_000,
          state: 'link_used_unclaimed',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    const reconcileReports: Parameters<MekaProviderHubPsbClient['reportMembershipReconcile']>[0][] = [];
    const midPassOwnedCalls: number[] = [];
    let coldOwnedCalls = 0;
    let offlineOwnedCalls = 0;

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_not_ready',
            hostDeviceId: 'dev-not-ready',
            hostDeviceName: 'Not Ready Host',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-not-ready',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: nowMs - 1000,
            revision: 1,
            models: [],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: nowMs,
          sources: [],
          desiredMemberships: [
            {
              sourceId: 'mhs_not_ready',
              hostDeviceId: 'dev-not-ready',
              localProviderId: 'openai',
              cindyShareId: 'sh-not-ready',
              personId: 1,
              personName: 'Alice',
              guestDeviceId: 'dev-a',
              cindyMemberId: 'mem-a',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_cold',
              hostDeviceId: 'dev-cold',
              localProviderId: 'openai',
              cindyShareId: 'sh-cold',
              personId: 2,
              personName: 'Bob',
              guestDeviceId: 'dev-b',
              cindyMemberId: 'mem-b',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_cold',
              hostDeviceId: 'dev-cold',
              localProviderId: 'openai',
              cindyShareId: null,
              personId: 22,
              personName: 'Bob Legacy',
              guestDeviceId: 'dev-b2',
              cindyMemberId: 'mem-b2',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_offline',
              hostDeviceId: 'dev-offline',
              localProviderId: 'openai',
              cindyShareId: 'sh-offline',
              personId: 5,
              personName: 'Erin',
              guestDeviceId: 'dev-e',
              cindyMemberId: 'mem-e',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_midfail',
              hostDeviceId: 'dev-midfail',
              localProviderId: 'openai',
              cindyShareId: 'sh-midfail',
              personId: 3,
              personName: 'Carol',
              guestDeviceId: 'dev-c',
              cindyMemberId: 'mem-c1',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
            {
              sourceId: 'mhs_midfail',
              hostDeviceId: 'dev-midfail',
              localProviderId: 'openai',
              cindyShareId: 'sh-midfail',
              personId: 4,
              personName: 'Dave',
              guestDeviceId: 'dev-d',
              cindyMemberId: 'mem-c2',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
          ],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (report) => {
        reconcileReports.push(report);
        return { ok: true as const, updated: 0 };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-not-ready',
          name: 'Not Ready Host',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-cold',
          name: 'Cold Host',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-midfail',
          name: 'Mid Fail Host',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-offline',
          name: 'Offline Host',
          online: false,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (_deviceId: string, channel: string) => {
        if (channel === 'maker:provider:list') {
          return { ok: true as const, result: { providers: [makeProvider({ id: 'openai', name: 'OpenAI' })] } };
        }
        return { ok: true as const, result: [] };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string } }).command;
        if (cmd?.action === 'owned') {
          if (deviceId === 'dev-not-ready') {
            return { ready: false, shares: [] };
          }
          if (deviceId === 'dev-cold') {
            coldOwnedCalls += 1;
            return { ready: true, shares: [] };
          }
          if (deviceId === 'dev-offline') {
            offlineOwnedCalls += 1;
            throw new Error('offline device should not be probed');
          }
          if (deviceId === 'dev-midfail') {
            midPassOwnedCalls.push(1);
            if (midPassOwnedCalls.length === 1) {
              return {
                ready: true,
                shares: [
                  {
                    shareId: 'sh-midfail',
                    providerId: 'openai',
                    providerLabel: 'OpenAI',
                    status: 'active',
                    members: [],
                    links: [],
                  },
                ],
              };
            }
            throw new Error('mid-pass timeout');
          }
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    const notReadySource = syncedPayloads[0]!.sources.find((s) => s.hostDeviceId === 'dev-not-ready');
    expect(notReadySource).toMatchObject({ shareEnabled: true, remoteControlReady: false });
    expect(reconcileReports).toHaveLength(0);
    expect(getState().pendingInvites['mhp_used_not_ready']).toBeDefined();
    expect(getState().pendingInvites['mhp_used_cold']).toBeDefined();
    expect(midPassOwnedCalls.length).toBe(3);
    expect(coldOwnedCalls).toBe(4);
    expect(offlineOwnedCalls).toBe(0);
  });

  it('guards local incomplete owned snapshots across keep, pause, remove, invite, cleanup, and fence revocation with coalesced refreshHost', async () => {
    const nowMs = 1_700_000_200_000;
    const localRemovePolicyKey = memberGenerationKey('sh-local', 'mem-remove', '2026-01-01T00:00:00.000Z');
    const { port, getState } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
      psbMemberPolicies: {
        [localRemovePolicyKey]: {
          shareId: 'sh-local',
          memberId: 'mem-remove',
          joinedAt: '2026-01-01T00:00:00.000Z',
          sourceId: 'mhs_local',
          personId: 14,
          ready: true,
          openModelKeys: ['claude-sonnet-4'],
          syncedWireModels: ['claude-sonnet-4'],
          updatedAt: nowMs - 10_000,
        },
      },
      pendingInvites: {
        mhp_used_local: {
          jobId: 'mhp_used_local',
          sourceId: 'mhs_local',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-local',
          linkId: 'a'.repeat(64),
          targetPersonId: 1,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 60_000,
          state: 'link_used_unclaimed',
        },
        mhp_other_share: {
          jobId: 'mhp_other_share',
          sourceId: 'mhs_local',
          hostDeviceId: 'dev-local',
          localProviderId: 'anthropic',
          shareId: 'sh-other',
          linkId: 'c'.repeat(64),
          targetPersonId: 2,
          expiresAt: nowMs - 10_000,
          createdAt: nowMs - 60_000,
          state: 'active',
        },
      },
    });
    const fence = createPendingJoinFenceEngine(port);
    const refreshHost = vi.fn(async (_reason?: string) => undefined);
    const createSilentLink = vi.fn();
    const revokeLink = vi.fn(async () => {
      throw new Error('transient host disconnect');
    });
    const reconcileReports: Parameters<MekaProviderHubPsbClient['reportMembershipReconcile']>[0][] = [];

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      syncSources: vi.fn(async () => ({
        ok: true as const,
        syncedAt: nowMs,
        sources: [],
        desiredMemberships: [
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 11,
            personName: 'Alice',
            guestDeviceId: 'dev-alice',
            cindyMemberId: 'mem-keep-1',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 12,
            personName: 'Bob',
            guestDeviceId: 'dev-bob',
            cindyMemberId: 'mem-keep-2',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 13,
            personName: 'Carol',
            guestDeviceId: 'dev-carol',
            cindyMemberId: 'mem-pause',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'pause' as const,
            openModelKeys: [],
            openWireModels: {},
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 14,
            personName: 'Dave',
            guestDeviceId: 'dev-dave',
            cindyMemberId: 'mem-remove',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'remove' as const,
            openModelKeys: [],
            openWireModels: {},
            pendingPairingJobId: null,
          },
          {
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            cindyShareId: 'sh-local',
            personId: 2,
            personName: 'Eve',
            guestDeviceId: 'dev-eve',
            cindyMemberId: 'mem-eve',
            memberJoinedAt: null,
            state: 'synced' as const,
            desiredAction: 'keep' as const,
            openModelKeys: ['claude-sonnet-4'],
            openWireModels: {},
            pendingPairingJobId: null,
          },
        ],
        pendingInviteJobs: [
          {
            jobId: 'mhp_new_local',
            sourceId: 'mhs_local',
            hostDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            targetPersonId: 15,
            targetPersonName: 'Frank',
            expiresAt: nowMs + 60_000,
          },
        ],
      })),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async (report) => {
        reconcileReports.push(report);
        return { ok: true as const, updated: 0 };
      }),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconciler = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [makeProvider()],
      listRemoteDevices: async () => [],
      remoteInvoke: vi.fn(),
      localShare: {
        getOwnedSnapshot: () => [
          {
            shareId: 'sh-local',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            status: 'active',
            members: [
              { memberId: 'mem-eve', guestDeviceId: 'dev-eve', status: 'active', note: 'Eve' },
            ],
            links: [],
          } as never,
          {
            shareId: 'sh-other',
            providerId: 'anthropic',
            providerLabel: 'Anthropic',
            status: 'active',
            members: [],
            links: [],
          } as never,
        ],
        getCompleteOwnedSnapshot: () => null,
        refreshHost,
        createSilentLink,
        revokeLink,
        setMember: vi.fn(),
        setModelAccess: vi.fn(async () => undefined),
        notifyMemberReady: vi.fn(),
      },
      now: () => nowMs,
    });

    await reconciler.syncNow();
    expect(refreshHost.mock.calls.filter((call) => call[0] === 'psb-join')).toHaveLength(1);
    expect(createSilentLink).not.toHaveBeenCalled();
    expect(getState().pendingInvites['mhp_used_local']).toBeDefined();
    expect(getState().pendingInvites['mhp_other_share']).toBeDefined();
    expect(getState().psbMemberPolicies[localRemovePolicyKey]).toBeUndefined();

    const flatResults = reconcileReports.flat();
    expect(flatResults.find((r) => r.personId === 11)).toBeUndefined();
    expect(flatResults.find((r) => r.personId === 12)).toBeUndefined();
    expect(flatResults.find((r) => r.personId === 13)).toBeUndefined();
    expect(flatResults.find((r) => r.personId === 14)).toMatchObject({ state: 'removed' });
    expect(flatResults.find((r) => r.personId === 2)).toMatchObject({ state: 'synced' });
  });

  it('preserves cached sources on local/remote list failures, handles non-array plugin engines, classifies omitted shareSupported as runtime, and clears remoteControlReason when ready', async () => {
    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ remoteUse: { supported: true, enabled: true, shareSupported: undefined } }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, unshareableKind: 'runtime' });
    expect(
      evaluatePluginEngineShareEligibility(
        makePluginEngine({ remoteUse: { supported: true, enabled: true, shareSupported: false } }),
        { isLocal: true },
      ),
    ).toMatchObject({ shareable: false, unshareableKind: 'policy' });

    const { port } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const fence = createPendingJoinFenceEngine(port);
    const syncedPayloads: Parameters<MekaProviderHubPsbClient['syncSources']>[0][] = [];
    let remoteOwnedCalls = 0;

    const psb: MekaProviderHubPsbClient = {
      getCatalog: vi.fn(),
      getPendingPairings: vi.fn(),
      claimPairingJob: vi.fn(),
      adoptMembership: vi.fn(),
      retryMembershipConflict: vi.fn(),
      resetCooldowns: vi.fn(),
      getMySources: vi.fn(async () => ({
        ok: true as const,
        sources: [
          {
            sourceId: 'mhs_local_cached',
            hostDeviceId: 'dev-local',
            hostDeviceName: 'Local',
            isRemoteUpstream: false,
            controllerDeviceId: 'dev-local',
            localProviderId: 'anthropic',
            providerName: 'Anthropic',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-local',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [
              {
                modelId: 'm1',
                modelKey: 'claude-sonnet-4',
                displayName: 'Claude Sonnet 4',
                agents: { 'claude-code': { wireModelId: 'claude-sonnet-4' } },
                adminStatus: 'open' as const,
                sourcePresent: true,
              },
            ],
            memberCount: 1,
            syncedMemberCount: 1,
          },
          {
            sourceId: 'mhs_remote_cached',
            hostDeviceId: 'dev-remote-down',
            hostDeviceName: 'Remote Down',
            isRemoteUpstream: true,
            controllerDeviceId: 'dev-local',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'subscription' as const,
            cindyShareId: 'sh-remote-down',
            shareEnabled: true,
            adminStatus: 'open' as const,
            hostOnline: true,
            remoteControlReady: true,
            lastSeenAt: 1_700_000_000_000,
            revision: 1,
            models: [],
            memberCount: 1,
            syncedMemberCount: 1,
          },
        ],
      })),
      syncSources: vi.fn(async (payload) => {
        syncedPayloads.push(payload);
        return {
          ok: true as const,
          syncedAt: 1_700_000_010_000,
          sources: [],
          desiredMemberships: [
            {
              sourceId: 'mhs_remote_cached',
              hostDeviceId: 'dev-remote-down',
              localProviderId: 'openai',
              cindyShareId: 'sh-remote-down',
              personId: 50,
              personName: 'Zed',
              guestDeviceId: 'dev-zed',
              cindyMemberId: 'mem-zed',
              memberJoinedAt: null,
              state: 'synced' as const,
              desiredAction: 'keep' as const,
              openModelKeys: ['gpt-5'],
              openWireModels: {},
              pendingPairingJobId: null,
            },
          ],
          pendingInviteJobs: [],
        };
      }),
      toggleSourceShare: vi.fn(),
      deleteSource: vi.fn(),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
      reportSharerQuota: vi.fn(async () => ({ supported: true as const, updated: 0 })),
      submitPairingInvite: vi.fn(),
      revokePairingJob: vi.fn(),
    };

    const reconcilerFailLists = createSharerReconciler({
      statePort: port,
      fence,
      psb,
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => {
        throw new Error('local provider store busy');
      },
      listLocalPluginEngines: async () => {
        throw new Error('local plugin host busy');
      },
      listRemoteDevices: async () => {
        throw new Error('device link hub disconnected');
      },
      remoteInvoke: vi.fn(),
      invokeManagement: vi.fn(async () => {
        remoteOwnedCalls += 1;
        return { ready: true, shares: [] };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    await reconcilerFailLists.syncNow();
    expect(remoteOwnedCalls).toBe(0);
    expect(syncedPayloads[0]!.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostDeviceId: 'dev-local', localProviderId: 'anthropic', shareEnabled: true }),
        expect.objectContaining({
          hostDeviceId: 'dev-remote-down',
          localProviderId: 'openai',
          shareEnabled: true,
          hostOnline: false,
          remoteControlReady: false,
        }),
      ]),
    );

    const { port: port2 } = createMemoryPort({
      ...createDefaultMekaProviderHubState(),
      hubEnabled: true,
      selectedSources: {},
    });
    const reconcilerMalformed = createSharerReconciler({
      statePort: port2,
      fence: createPendingJoinFenceEngine(port2),
      psb: {
        ...psb,
        getMySources: vi.fn(async () => ({
          ok: true as const,
          sources: [
            {
              sourceId: 'mhs_remote_plug',
              hostDeviceId: 'dev-remote-ok',
              hostDeviceName: 'Remote OK',
              isRemoteUpstream: true,
              controllerDeviceId: 'dev-local',
              localProviderId: 'acp-plugin:antigravity:agy',
              providerName: 'Antigravity',
              providerKind: 'plugin' as const,
              cindyShareId: 'sh-remote-plug',
              shareEnabled: true,
              adminStatus: 'open' as const,
              hostOnline: true,
              remoteControlReady: true,
              lastSeenAt: 1_700_000_000_000,
              revision: 1,
              models: [],
              memberCount: 1,
              syncedMemberCount: 1,
            },
          ],
        })),
      },
      getAuthScope: () => ({ dataOwnerId: 'owner-1', authRealm: 'cn' }),
      getLocalDevice: () => ({ deviceId: 'dev-local', deviceName: 'Local', remoteControlReady: true }),
      listLocalProviders: async () => [],
      listRemoteDevices: async () => [
        {
          deviceId: 'dev-remote-ok',
          name: 'Remote OK',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
        {
          deviceId: 'dev-plugin-only',
          name: 'Remote Plugin Only',
          online: true,
          platform: 'linux',
          isSelf: false,
          remoteControlEnabled: true,
          controlEnabled: true,
        } as never,
      ],
      remoteInvoke: vi.fn(async (deviceId: string, channel: string) => {
        if (deviceId === 'dev-plugin-only') {
          if (channel === 'maker:provider:list') {
            return { ok: false as const, error: { code: 'REQUEST_TIMEOUT', message: 'provider list timed out' } };
          }
          if (channel === 'maker:list-plugin-engines') {
            return { ok: true as const, result: [makePluginEngine()] };
          }
          return { ok: true as const, result: {} };
        }
        if (channel === 'maker:provider:list') {
          return {
            ok: true as const,
            result: {
              providers: [makeProvider({ id: 'openai', name: 'OpenAI', connected: true, remoteInvocationEnabled: false })],
            },
          };
        }
        if (channel === 'maker:list-plugin-engines') {
          return { ok: true as const, result: { malformed: true } };
        }
        return { ok: true as const, result: {} };
      }),
      invokeManagement: vi.fn(async (_invoke: unknown, _deviceId: string, request: unknown) => {
        const cmd = (request as { command?: { action?: string } }).command;
        if (cmd?.action === 'owned') {
          return { ready: true, shares: [] };
        }
        return { ok: true };
      }) as never,
      localShare: {
        getOwnedSnapshot: () => [],
        refreshHost: async () => undefined,
        createSilentLink: vi.fn(),
        revokeLink: vi.fn(),
        setMember: vi.fn(),
        setModelAccess: vi.fn(),
        notifyMemberReady: vi.fn(),
      },
    });

    const view = await reconcilerMalformed.listDevicesAndProviders();
    const remoteDev = view.devices.find((d) => d.deviceId === 'dev-remote-ok');
    expect(remoteDev?.remoteControlReady).toBe(true);
    expect(remoteDev?.remoteControlReason).toBeNull();
    const pluginOnlyDev = view.devices.find((d) => d.deviceId === 'dev-plugin-only');
    expect(pluginOnlyDev?.remoteControlReady).toBe(true);
    expect(pluginOnlyDev?.remoteControlReason).toBeNull();
    const cachedPlugin = remoteDev?.providers.find((p) => p.localProviderId === 'acp-plugin:antigravity:agy');
    expect(cachedPlugin).toBeDefined();
    expect(cachedPlugin?.shareEnabled).toBe(true);
    const runtimeUnshareable = remoteDev?.providers.find((p) => p.localProviderId === 'openai');
    expect(runtimeUnshareable?.shareable).toBe(false);
    expect(runtimeUnshareable?.unshareableReason).toBeTruthy();
  });
});
