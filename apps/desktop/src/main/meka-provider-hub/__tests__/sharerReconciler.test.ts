import { describe, expect, it, vi } from 'vitest';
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
  memberGenerationKey,
  sourceSelectionKey,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
} from '../pendingJoinFence.js';
import {
  createMekaHubAutoSyncScheduler,
  createSharerReconciler,
  MEKA_HUB_AUTO_SYNC_BACKOFF_MS,
  MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS,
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
          knownManualKeysAtIssue: [],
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
          knownManualKeysAtIssue: [],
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
          knownManualKeysAtIssue: [],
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
      syncSources,
      getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
      toggleSourceShare: vi.fn(async () => ({ ok: true as const, sourceId: 'mhs_1', shareEnabled: true, revision: 1 })),
      deleteSource: vi.fn(async () => ({ ok: true as const, sourceId: 'mhs_1', deleted: true as const })),
      reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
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
        syncSources,
        getMySources: vi.fn(async () => ({ ok: true as const, sources: [] })),
        toggleSourceShare: vi.fn(),
        deleteSource: vi.fn(),
        reportMembershipReconcile: vi.fn(async () => ({ ok: true as const, updated: 0 })),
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
