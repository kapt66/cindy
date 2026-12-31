import { describe, expect, it, vi } from 'vitest';
import type { AgentKind, CatalogModel, ProviderView } from '@cindy/model-providers';
import { isPluginEngineOfferedRemotely, type PluginEngineView } from '../../../shared/pluginEngines';
import { PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES, type PluginEngineChoice } from '../pluginEngineSelection';
import {
  buildHydratedHubGroup,
  buildHydratedHubPluginEngineChoices,
  buildHydratedHubProviderView,
  buildMekaHubDeviceLinkContext,
  collectHubCatalogAgents,
  collectMekaHubBrandsFromProjectedRows,
  disambiguateMekaHubSources,
  encodeMekaHubRecentProviderId,
  evaluateMekaHubModelSelectable,
  evaluateMekaHubSharedSourceState,
  findMekaHubCatalogModelDisplayName,
  formatMekaHubFullSourceLabel,
  hasSelectableMekaHubCatalogModel,
  hasVisibleLocalSelfMekaHubSource,
  isManagedByMekaHub,
  isMekaHubProjectedRowSelected,
  matchesMekaHubProjectedRowQuery,
  matchStoredCopyToMekaHubRow,
  mekaHubBlockReasonI18nKey,
  mergeHydratedHubPluginEngineChoices,
  projectMekaHubRows,
  resolveMekaHubModelBrand,
  resolveMekaHubTargetContext,
  resolveMekaHubTriggerDisambiguator,
  resolveSub2ApiPolicyStatus,
  selectEagerRemoteCatalogKeys,
  selectEagerRemotePluginEngineCatalogueKeys,
  selectWarmCapabilityKeys,
  validateMekaHubDraftBeforeSend,
  validateMekaHubPluginEngineDraftBeforeSend,
} from '../mekaProviderHubModel';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import type { AgentCapabilities } from '@/hooks/useAgentCapabilities';

function makeModel(overrides: Partial<MekaProviderHubSharedModel> = {}): MekaProviderHubSharedModel {
  return {
    modelId: 'mhm_1',
    modelKey: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    agents: {
      'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' },
      pi: { wireModelId: 'anthropic/claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' },
    },
    effectiveStatus: 'open',
    ...overrides,
  };
}

function makeSource(overrides: Partial<MekaProviderHubSharedSource> = {}): MekaProviderHubSharedSource {
  return {
    sourceId: 'mhs_1',
    ownerPersonId: 10,
    ownerName: 'Alice',
    hostDeviceId: 'dev-host-1',
    hostDeviceName: 'Alice Mac',
    localProviderId: 'anthropic',
    providerName: 'Anthropic',
    providerKind: 'api',
    cindyShareId: 'sh-1',
    deviceKey: 'share:sh-1',
    bindMode: 'share',
    membershipState: 'synced',
    hostOnline: true,
    sourceStatus: 'open',
    models: [makeModel()],
    ...overrides,
  };
}

function makeCatalog(overrides: Partial<MekaProviderHubCatalogSnapshot> = {}): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    ...overrides,
  };
}

function makeLiveProvider(id: string, agent: AgentKind, modelIds: string[], overrides: Partial<ProviderView> = {}): ProviderView {
  const models: CatalogModel[] = modelIds.map((modelId) => ({
    id: modelId,
    name: modelId,
    contextWindow: 200_000,
    efforts: ['high'],
    defaultEffort: 'high',
  }));
  return {
    id,
    name: id,
    source: 'user',
    agents: [agent],
    models: { [agent]: models },
    routing: { [agent]: { upstream: 'https://example.test', authStrategy: 'none' } },
    auth: { method: 'apiKey' },
    connected: true,
    ...overrides,
  };
}

describe('mekaProviderHubModel', () => {
  it('evaluates sub2apiPolicy open, paused, and closed statuses', () => {
    const catalog = makeCatalog({
      sub2apiPolicy: {
        models: [
          { modelId: 'm1', modelKey: 'gpt-5.4', displayName: 'GPT 5.4', effectiveStatus: 'paused', reason: 'quota cap' },
          { modelId: 'm2', modelKey: 'gpt-5.3', displayName: 'GPT 5.3', effectiveStatus: 'closed' },
        ],
      },
    });
    expect(resolveSub2ApiPolicyStatus(catalog, 'gpt-5.4')).toEqual({ status: 'paused', reason: 'quota cap' });
    expect(resolveSub2ApiPolicyStatus(catalog, 'chatgpt/gpt-5.3')).toEqual({ status: 'closed', reason: null });
    expect(resolveSub2ApiPolicyStatus(catalog, 'gpt-5.5')).toEqual({ status: 'open', reason: null });
  });

  it('evaluates shared source readiness across share, own_device, local_self, and remote workspace', () => {
    expect(evaluateMekaHubSharedSourceState(makeSource())).toEqual({
      kind: 'ready',
      selectable: true,
      deviceId: 'share:sh-1',
    });
    expect(evaluateMekaHubSharedSourceState(makeSource({ membershipState: 'invite_issued' }))).toEqual({
      kind: 'pairing',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(evaluateMekaHubSharedSourceState(makeSource({ hostOnline: false }))).toEqual({
      kind: 'offline',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(evaluateMekaHubSharedSourceState(makeSource({ sourceStatus: 'paused' }))).toEqual({
      kind: 'paused',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(evaluateMekaHubSharedSourceState(makeSource({ membershipState: 'manual_conflict' }))).toEqual({
      kind: 'manual_conflict',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(evaluateMekaHubSharedSourceState(makeSource(), { isRemoteWorkspace: true })).toEqual({
      kind: 'local_workspace_only',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(
      evaluateMekaHubSharedSourceState(
        makeSource({ bindMode: 'own_device', cindyShareId: null, deviceKey: 'dev-host-1', hostOnline: true }),
      ),
    ).toEqual({ kind: 'ready', selectable: true, deviceId: 'dev-host-1' });
    expect(
      evaluateMekaHubSharedSourceState(
        makeSource({ bindMode: 'local_self', cindyShareId: null, deviceKey: null, hostOnline: false }),
      ),
    ).toEqual({ kind: 'ready', selectable: true, deviceId: null });
    expect(
      evaluateMekaHubModelSelectable(makeSource(), makeModel({ effectiveStatus: 'paused' })),
    ).toEqual({ selectable: false, reasonKind: 'model_paused' });
  });

  it('excludes un-fetched un-selected managed shares from remoteCatalogKeys and warmCapabilityKeys with Map safety', () => {
    const managedShareDeviceIds = new Set(['share:sh-1', 'share:sh-2']);
    const activeDeviceIds = new Set(['share:sh-2']);
    const { catalogKeys, keyByDeviceId } = selectEagerRemoteCatalogKeys({
      deviceIds: ['share:sh-1', 'dev-peer-a', 'share:sh-2', 'share:manual-9'],
      managedShareDeviceIds,
      activeDeviceIds,
      hasCachedCatalog: () => false,
    });
    expect(catalogKeys).toEqual(['dev-peer-a', 'share:sh-2', 'share:manual-9']);
    expect(keyByDeviceId.get('share:sh-1')).toBeUndefined();
    expect(keyByDeviceId.get('dev-peer-a')).toBe('dev-peer-a');
    expect(keyByDeviceId.get('share:sh-2')).toBe('share:sh-2');
    expect(keyByDeviceId.get('share:manual-9')).toBe('share:manual-9');

    const hydrated1 = buildHydratedHubGroup(makeSource({ cindyShareId: 'sh-1', deviceKey: 'share:sh-1' }))!;
    const hydrated2 = buildHydratedHubGroup(makeSource({ cindyShareId: 'sh-2', deviceKey: 'share:sh-2' }))!;
    expect(hydrated1.entries.length).toBeGreaterThan(0);

    const warmKeys = selectWarmCapabilityKeys({
      groups: [hydrated1, hydrated2, { deviceId: 'dev-peer-a', entries: hydrated1.entries }],
      managedShareDeviceIds,
      activeDeviceIds,
    });
    expect(warmKeys).toEqual(['share:sh-2', 'dev-peer-a']);
  });

  it('validates exact (providerId, model) during draft send preflight without silently swapping', async () => {
    const capsWith = (ids: string[]): AgentCapabilities => ({
      availableModels: ids.map((id) => ({
        id,
        displayName: id,
        contextWindow: 200_000,
        efforts: ['high'],
        defaultEffort: 'high',
      })),
      hasFastMode: false,
      effortLevels: [],
      permissionModes: [],
    });

    const ok = await validateMekaHubDraftBeforeSend({
      catalogKey: 'share:sh-1',
      agent: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      prefetchProviders: vi.fn().mockResolvedValue({
        providers: [makeLiveProvider('anthropic', 'claude-code', ['claude-sonnet-4-5'])],
      }),
      prefetchCapabilities: vi.fn().mockResolvedValue(undefined),
      readCachedCapabilities: () => capsWith(['claude-sonnet-4-5']),
    });
    expect(ok).toEqual({ ok: true });

    const withdrawn = await validateMekaHubDraftBeforeSend({
      catalogKey: 'share:sh-1',
      agent: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      prefetchProviders: vi.fn().mockResolvedValue({
        providers: [makeLiveProvider('anthropic', 'claude-code', ['claude-haiku-4-5'])],
      }),
      prefetchCapabilities: vi.fn().mockResolvedValue(undefined),
      readCachedCapabilities: () => capsWith(['claude-haiku-4-5']),
    });
    expect(withdrawn).toEqual({ ok: false, reason: 'model_unavailable' });

    const offline = await validateMekaHubDraftBeforeSend({
      catalogKey: 'share:sh-1',
      agent: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      prefetchProviders: vi.fn().mockResolvedValue(null),
      prefetchCapabilities: vi.fn().mockResolvedValue(undefined),
      readCachedCapabilities: () => null,
    });
    expect(offline).toEqual({ ok: false, reason: 'offline' });

    vi.useFakeTimers();
    try {
      const timedOutPromise = validateMekaHubDraftBeforeSend({
        catalogKey: 'share:sh-1',
        agent: 'claude-code',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        timeoutMs: 500,
        prefetchProviders: () => new Promise(() => undefined),
        prefetchCapabilities: () => new Promise(() => undefined),
        readCachedCapabilities: () => null,
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(await timedOutPromise).toEqual({ ok: false, reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates projected row selection by (deviceId, providerId, modelId, agent) and checks selectable catalog backing including group pause', () => {
    const catalog = makeCatalog({ sharedSources: [makeSource()], managedShareIds: ['sh-1'] });
    const projected = projectMekaHubRows({
      catalog,
      localProviders: [],
      currentAgent: 'claude-code',
      isRemoteWorkspace: false,
      scope: 'draft',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    expect(projected).toHaveLength(1);
    expect(
      isMekaHubProjectedRowSelected(projected[0]!, {
        deviceId: 'share:sh-1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'claude-code',
      }),
    ).toBe(true);
    expect(
      isMekaHubProjectedRowSelected(projected[0]!, {
        deviceId: null,
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'claude-code',
      }),
    ).toBe(false);
    expect(
      isMekaHubProjectedRowSelected(projected[0]!, {
        deviceId: 'share:sh-2',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'claude-code',
      }),
    ).toBe(false);

    expect(
      hasSelectableMekaHubCatalogModel(catalog, {
        deviceId: 'share:sh-1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'claude-code',
      }),
    ).toBe(true);
    expect(
      hasSelectableMekaHubCatalogModel(catalog, {
        deviceId: 'share:sh-1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'codex',
      }),
    ).toBe(false);

    const pausedGroupCatalog = makeCatalog({
      assignedGroup: { groupId: 'mhg_p', name: 'Paused', status: 'paused' },
      sharedSources: [makeSource()],
      managedShareIds: ['sh-1'],
    });
    expect(evaluateMekaHubSharedSourceState(makeSource(), { groupStatus: 'paused' })).toEqual({
      kind: 'paused',
      selectable: false,
      deviceId: 'share:sh-1',
    });
    expect(
      hasSelectableMekaHubCatalogModel(pausedGroupCatalog, {
        deviceId: 'share:sh-1',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        agent: 'claude-code',
      }),
    ).toBe(false);
    const pausedProjected = projectMekaHubRows({
      catalog: pausedGroupCatalog,
      localProviders: [],
      currentAgent: 'claude-code',
      isRemoteWorkspace: false,
      scope: 'draft',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    expect(pausedProjected[0]?.selectable).toBe(false);
    expect(pausedProjected[0]?.reasonKind).toBe('paused');
    expect(buildHydratedHubPluginEngineChoices(pausedGroupCatalog)).toEqual([]);
  });

  it('filters paused models and non-ready sources out of buildHydratedHubProviderView and buildHydratedHubGroup', () => {
    const readyWithPaused = makeSource({
      models: [
        makeModel({ modelId: 'm_open', modelKey: 'claude-sonnet-4-5', effectiveStatus: 'open' }),
        makeModel({
          modelId: 'm_paused',
          modelKey: 'claude-opus-4',
          displayName: 'Claude Opus 4',
          agents: { 'claude-code': { wireModelId: 'claude-opus-4' } },
          effectiveStatus: 'paused',
        }),
      ],
    });
    const hydratedReady = buildHydratedHubProviderView(readyWithPaused);
    expect(hydratedReady.connected).toBe(true);
    expect(hydratedReady.models['claude-code']?.map((m) => m.id)).toEqual(['claude-sonnet-4-5']);

    const offlineSource = makeSource({ hostOnline: false });
    const hydratedOffline = buildHydratedHubGroup(offlineSource)!;
    expect(hydratedOffline.providers[0]?.connected).toBe(false);
    expect(hydratedOffline.entries).toEqual([]);

    const pausedSource = makeSource({ sourceStatus: 'paused' });
    const hydratedPaused = buildHydratedHubGroup(pausedSource)!;
    expect(hydratedPaused.providers[0]?.connected).toBe(false);
    expect(hydratedPaused.entries).toEqual([]);
  });

  it('hydrates ready acp plugin engine choices across share, own_device, and local_self while excluding paused and offline sources', () => {
    const shareAcp = makeSource({
      sourceId: 'mhs_acp_share',
      ownerName: 'Alice',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Antigravity',
      providerKind: 'plugin',
      cindyShareId: 'sh-acp',
      deviceKey: 'share:sh-acp',
      bindMode: 'share',
      models: [
        makeModel({
          modelId: 'm_acp_open',
          modelKey: 'gemini-2.5-pro',
          displayName: 'Gemini 2.5 Pro',
          agents: { acp: { wireModelId: 'gemini-2.5-pro', efforts: ['high'], defaultEffort: 'high' } },
          effectiveStatus: 'open',
        }),
        makeModel({
          modelId: 'm_acp_paused',
          modelKey: 'gemini-2.5-flash',
          displayName: 'Gemini 2.5 Flash',
          agents: { acp: { wireModelId: 'gemini-2.5-flash' } },
          effectiveStatus: 'paused',
        }),
      ],
    });
    const ownDeviceAcp = makeSource({
      sourceId: 'mhs_acp_own',
      ownerName: 'Me',
      hostDeviceId: 'dev-own',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Antigravity',
      providerKind: 'plugin',
      cindyShareId: null,
      deviceKey: null,
      bindMode: 'own_device',
      models: [
        makeModel({
          modelId: 'm_acp_own',
          modelKey: 'gemini-2.5-pro',
          displayName: 'Gemini 2.5 Pro',
          agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
          effectiveStatus: 'open',
        }),
      ],
    });
    const localSelfAcp = makeSource({
      sourceId: 'mhs_acp_local',
      ownerName: 'Me',
      hostDeviceId: 'dev-local',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Antigravity',
      providerKind: 'plugin',
      cindyShareId: null,
      deviceKey: null,
      bindMode: 'local_self',
      models: [
        makeModel({
          modelId: 'm_acp_local',
          modelKey: 'gemini-2.5-pro',
          displayName: 'Gemini 2.5 Pro',
          agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
          effectiveStatus: 'open',
        }),
      ],
    });
    const offlineAcp = makeSource({
      sourceId: 'mhs_acp_offline',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerKind: 'plugin',
      cindyShareId: 'sh-off',
      deviceKey: 'share:sh-off',
      hostOnline: false,
      models: [
        makeModel({
          modelId: 'm_acp_off',
          agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
          effectiveStatus: 'open',
        }),
      ],
    });

    const catalog = makeCatalog({
      sharedSources: [shareAcp, ownDeviceAcp, localSelfAcp, offlineAcp],
      managedShareIds: ['sh-acp', 'sh-off'],
    });
    expect(collectHubCatalogAgents(catalog)).toEqual(['acp']);

    const choices = buildHydratedHubPluginEngineChoices(catalog);
    expect(choices).toHaveLength(3);
    expect(choices[0]).toMatchObject({
      key: 'antigravity:agy',
      ghostId: 'antigravity',
      harnessId: 'agy',
      providerId: 'acp-plugin:antigravity:agy',
      deviceId: 'share:sh-acp',
      defaultModelAllowed: false,
      availability: { state: 'available' },
    });
    expect(choices[0]?.models.map((m) => m.id)).toEqual(['gemini-2.5-pro']);
    expect(choices[1]?.deviceId).toBe('dev-own');
    expect(choices[2]?.deviceId).toBeUndefined();

    const liveShare: PluginEngineChoice = {
      key: 'antigravity:agy',
      ghostId: 'antigravity',
      harnessId: 'agy',
      providerId: 'acp-plugin:antigravity:agy',
      name: 'Antigravity Live',
      deviceId: 'share:sh-acp',
      models: [{ id: 'gemini-2.5-pro', displayName: 'Gemini Live' }],
      defaultModelAllowed: false,
      permissionModes: [{ id: 'default', displayName: 'Default' }],
      defaultPermissionMode: 'default',
      availability: { state: 'available' },
    };
    const merged = mergeHydratedHubPluginEngineChoices([liveShare], choices);
    expect(merged).toHaveLength(3);
    expect(merged[0]?.name).toBe('Antigravity Live');
  });

  it('skips un-selected managed shares during eager plugin engine catalogue fan-out', () => {
    const keys = selectEagerRemotePluginEngineCatalogueKeys({
      sources: [
        { deviceId: 'dev-own' },
        { deviceId: 'share:sh-managed-idle' },
        { deviceId: 'share:sh-managed-active' },
        { deviceId: 'share:sh-conflict' },
        { deviceId: 'share:sh-controlled', catalogueKey: 'host-1::share:sh-controlled' },
      ],
      managedShareDeviceIds: new Set([
        'share:sh-managed-idle',
        'share:sh-managed-active',
        'share:sh-controlled',
      ]),
      activeDeviceIds: new Set(['share:sh-managed-active']),
    });

    expect(keys).toEqual(['dev-own', 'share:sh-managed-active', 'share:sh-conflict']);
  });

  it('validates acp plugin engine drafts via revalidateRemotePluginEngines with bounded timeout and no silent fallback', async () => {
    const availableEngine: PluginEngineView = {
      key: 'antigravity',
      ghostId: 'antigravity',
      harnessId: 'antigravity',
      providerId: 'acp-plugin:antigravity',
      name: 'Antigravity',
      models: [{ id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' }],
      defaultModelAllowed: false,
      permissionModes: [{ id: 'default', displayName: 'Default' }],
      defaultPermissionMode: 'default',
      availability: { state: 'available' },
    };

    const okResult = await validateMekaHubPluginEngineDraftBeforeSend({
      catalogKey: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity',
      modelId: 'gemini-2.5-pro',
      revalidateEngines: vi.fn().mockResolvedValue({ kind: 'ok', engines: [availableEngine] }),
    });
    expect(okResult).toEqual({ ok: true });

    const missingModel = await validateMekaHubPluginEngineDraftBeforeSend({
      catalogKey: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity',
      modelId: 'gemini-2.5-removed',
      revalidateEngines: vi.fn().mockResolvedValue({ kind: 'ok', engines: [availableEngine] }),
    });
    expect(missingModel).toEqual({ ok: false, reason: 'model_unavailable' });

    const unavailableEngine = await validateMekaHubPluginEngineDraftBeforeSend({
      catalogKey: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity',
      modelId: 'gemini-2.5-pro',
      revalidateEngines: vi.fn().mockResolvedValue({
        kind: 'ok',
        engines: [{ ...availableEngine, availability: { state: 'unavailable', reason: 'not-installed' } }],
      }),
    });
    expect(unavailableEngine).toEqual({ ok: false, reason: 'provider_unavailable' });

    const offlineResult = await validateMekaHubPluginEngineDraftBeforeSend({
      catalogKey: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity',
      modelId: 'gemini-2.5-pro',
      revalidateEngines: vi.fn().mockResolvedValue({ kind: 'ok', engines: null }),
    });
    expect(offlineResult).toEqual({ ok: false, reason: 'offline' });

    const supersededResult = await validateMekaHubPluginEngineDraftBeforeSend({
      catalogKey: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity',
      modelId: 'gemini-2.5-pro',
      revalidateEngines: vi.fn().mockResolvedValue({ kind: 'superseded' }),
    });
    expect(supersededResult).toEqual({ ok: false, reason: 'superseded' });

    vi.useFakeTimers();
    try {
      const pending = validateMekaHubPluginEngineDraftBeforeSend({
        catalogKey: 'share:sh-acp',
        providerId: 'acp-plugin:antigravity',
        modelId: 'gemini-2.5-pro',
        revalidateEngines: () => new Promise(() => {}),
        timeoutMs: 250,
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(await pending).toEqual({ ok: false, reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('projects unified rows with duplicate attribution, bidirectional session relocate guards (P0-2), and local_self recent origin encoding (P1-2)', () => {
    const multiAgentModel = makeModel({
      modelId: 'm_multi',
      modelKey: 'gpt-5.4',
      displayName: 'GPT-5.4',
      agents: {
        codex: { wireModelId: 'gpt-5.4', efforts: ['medium', 'high'], defaultEffort: 'high' },
        pi: { wireModelId: 'openai/gpt-5.4' },
      },
    });
    const acpModel = makeModel({
      modelId: 'm_acp',
      modelKey: 'gemini-2.5-pro',
      displayName: 'Gemini 2.5 Pro',
      agents: { acp: { wireModelId: 'gemini-2.5-pro', efforts: ['high'], defaultEffort: 'high' } },
    });

    const catalog = makeCatalog({
      assignedGroup: { groupId: 'mhg_1', name: 'All Models', status: 'open' },
      sharedSources: [
        makeSource({
          sourceId: 'mhs_share',
          ownerName: 'Alice',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          cindyShareId: 'sh-1',
          deviceKey: 'share:sh-1',
          bindMode: 'share',
          models: [multiAgentModel],
        }),
        makeSource({
          sourceId: 'mhs_local',
          ownerName: 'Me',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          cindyShareId: null,
          deviceKey: null,
          bindMode: 'local_self',
          models: [multiAgentModel],
        }),
        makeSource({
          sourceId: 'mhs_acp',
          ownerName: 'Carol',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Google Gemini',
          providerKind: 'plugin',
          cindyShareId: 'sh-acp',
          deviceKey: 'share:sh-acp',
          models: [acpModel],
        }),
      ],
      managedShareIds: ['sh-1', 'sh-acp'],
    });

    const draftRows = projectMekaHubRows({
      catalog,
      localProviders: [],
      currentAgent: 'claude-code',
      isRemoteWorkspace: false,
      scope: 'draft',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    expect(draftRows.map((row) => row.rowKey)).toEqual([
      'mhs_share::gpt-5.4',
      'mhs_local::gpt-5.4',
      'mhs_acp::gemini-2.5-pro::acp',
    ]);
    expect(draftRows.map((row) => row.showSourceAttribution)).toEqual([true, true, false]);
    expect(draftRows.every((row) => row.selectable)).toBe(true);
    expect(collectMekaHubBrandsFromProjectedRows(draftRows).map((b) => b.key)).toEqual(['openai', 'google']);
    const projectedAcp = draftRows[2];
    expect(projectedAcp?.kind).toBe('acp');
    if (projectedAcp?.kind === 'acp') {
      expect(projectedAcp.engine.permissionModes).toEqual(PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES);
      expect(projectedAcp.engine.defaultPermissionMode).toBe('ask');
    }
    const hydratedChoices = buildHydratedHubPluginEngineChoices(catalog);
    expect(hydratedChoices[0]?.permissionModes).toEqual(PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES);
    expect(hydratedChoices[0]?.defaultPermissionMode).toBe('ask');

    const localRecentPid = encodeMekaHubRecentProviderId(draftRows[1]!);
    expect(localRecentPid).toBe('meka-hub-recent:mhs_local:openai');
    expect(matchStoredCopyToMekaHubRow({ providerId: localRecentPid, modelId: 'gpt-5.4' }, draftRows)?.source.sourceId).toBe('mhs_local');

    const localSessionNoRelocate = projectMekaHubRows({
      catalog,
      localProviders: [],
      currentAgent: 'codex',
      isRemoteWorkspace: false,
      scope: 'session',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: true,
    });
    expect(localSessionNoRelocate.map((row) => [row.source.sourceId, row.selectable, row.reasonKind])).toEqual([
      ['mhs_share', false, 'cannot_relocate_device'],
      ['mhs_local', true, 'ready'],
      ['mhs_acp', false, 'cannot_relocate_device'],
    ]);

    const remoteSessionNoRelocate = projectMekaHubRows({
      catalog,
      localProviders: [],
      currentAgent: 'codex',
      isRemoteWorkspace: false,
      scope: 'session',
      activeDeviceId: 'share:sh-1',
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: true,
    });
    expect(remoteSessionNoRelocate.map((row) => [row.source.sourceId, row.selectable, row.reasonKind])).toEqual([
      ['mhs_share', true, 'ready'],
      ['mhs_local', false, 'cannot_relocate_device'],
      ['mhs_acp', false, 'cannot_relocate_device'],
    ]);
    expect(mekaHubBlockReasonI18nKey('cannot_relocate_device')).toBe(
      'newChat.modelSelector.mekaHub.cannotRelocateDeviceHint',
    );

    expect(
      resolveMekaHubModelBrand({
        modelKey: 'MODEL_PLACEHOLDER_M26',
        displayName: 'Gemini Helium',
        providerName: 'Antigravity',
        resolvedAgent: 'acp',
      })?.key,
    ).toBe('google');
  });

  it('checks isManagedByMekaHub at provider granularity across share, own_device, manual_conflict, and private providers', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_share',
          bindMode: 'share',
          cindyShareId: 'sh-managed',
          deviceKey: 'share:sh-managed',
          localProviderId: 'openai',
          membershipState: 'synced',
        }),
        makeSource({
          sourceId: 'mhs_conflict',
          bindMode: 'share',
          cindyShareId: 'sh-conflict',
          deviceKey: 'share:sh-conflict',
          localProviderId: 'anthropic',
          membershipState: 'manual_conflict',
        }),
        makeSource({
          sourceId: 'mhs_own_managed',
          bindMode: 'own_device',
          hostDeviceId: 'dev-mac-1',
          cindyShareId: null,
          deviceKey: 'dev-mac-1',
          localProviderId: 'openai',
          membershipState: 'self_account',
        }),
        makeSource({
          sourceId: 'mhs_own_acp',
          bindMode: 'own_device',
          hostDeviceId: 'dev-mac-1',
          cindyShareId: null,
          deviceKey: 'dev-mac-1',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerKind: 'plugin',
          membershipState: 'self_account',
        }),
      ],
      managedShareIds: ['sh-managed', 'sh-conflict'],
    });

    expect(isManagedByMekaHub(catalog, { deviceId: 'share:sh-managed', providerId: 'openai' })).toBe(true);
    expect(isManagedByMekaHub(catalog, { deviceId: 'share:sh-conflict', providerId: 'anthropic' })).toBe(false);
    expect(isManagedByMekaHub(catalog, { deviceId: 'dev-mac-1', providerId: 'openai' })).toBe(true);
    expect(
      isManagedByMekaHub(catalog, {
        deviceId: 'dev-mac-1',
        providerId: 'acp-plugin:antigravity:agy',
      }),
    ).toBe(true);
    expect(isManagedByMekaHub(catalog, { deviceId: 'dev-mac-1', providerId: 'anthropic' })).toBe(false);
    expect(isManagedByMekaHub(catalog, { deviceId: null, providerId: 'openai' })).toBe(false);
  });

  it('projects multi-engine builtin + live ProviderView capabilities, live ACP engines, same-device session switch, localOnly filter, and visible-only brand tabs', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_local_multi',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            makeModel({
              modelId: 'm_claude',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': {
                  wireModelId: 'claude-sonnet-4-5',
                  contextWindow: 200_000,
                  efforts: ['medium', 'high'],
                  defaultEffort: 'high',
                },
                codex: {
                  wireModelId: 'claude-sonnet-4-5-codex',
                  contextWindow: 200_000,
                  efforts: ['low', 'high'],
                  defaultEffort: 'high',
                },
                pi: {
                  wireModelId: 'anthropic/claude-sonnet-4-5',
                  contextWindow: 200_000,
                },
              },
            }),
          ],
        }),
        makeSource({
          sourceId: 'mhs_share_same_dev',
          bindMode: 'share',
          cindyShareId: 'sh-1',
          deviceKey: 'share:sh-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            makeModel({
              modelId: 'm_oai_1',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: {
                codex: {
                  wireModelId: 'gpt-5.4',
                  contextWindow: 400_000,
                  efforts: ['medium', 'high'],
                  defaultEffort: 'high',
                },
              },
            }),
          ],
        }),
        makeSource({
          sourceId: 'mhs_share_acp',
          bindMode: 'share',
          cindyShareId: 'sh-acp',
          deviceKey: 'share:sh-acp',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            makeModel({
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: {
                acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' },
              },
            }),
          ],
        }),
      ],
      managedShareIds: ['sh-1', 'sh-acp'],
    });

    const liveLocalProvider: ProviderView = {
      id: 'anthropic',
      name: 'Anthropic',
      source: 'builtin',
      agents: ['claude-code', 'pi'],
      models: {
        'claude-code': [
          {
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            contextWindow: 200_000,
            efforts: ['medium', 'high'],
            defaultEffort: 'high',
            supportsFastMode: true,
            supportsUltrafastMode: true,
            description: 'Fast reasoning Claude model',
          },
        ],
        pi: [
          {
            id: 'anthropic/claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            contextWindow: 200_000,
            efforts: [],
            defaultEffort: null,
            thinkingToggle: true,
          },
        ],
      },
      routing: {
        'claude-code': { upstream: '', authStrategy: 'api-key-header' },
        pi: { upstream: '', authStrategy: 'api-key-header' },
      },
      auth: { method: 'apiKey' },
      connected: true,
    };

    const projected = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalProvider],
      livePluginEngines: [
        {
          key: 'antigravity:agy',
          ghostId: 'antigravity',
          harnessId: 'agy',
          providerId: 'acp-plugin:antigravity:agy',
          deviceId: 'share:sh-acp',
          name: 'Antigravity Live',
          iconDataUrl: 'data:image/png;base64,abc',
          models: [{ id: 'gemini-helium', displayName: 'Gemini Helium', efforts: ['low', 'high'], defaultEffort: 'high' }],
          defaultModelAllowed: false,
          permissionModes: [],
          defaultPermissionMode: 'default',
          availability: { state: 'available' },
        },
      ],
      isRemoteWorkspace: false,
      scope: 'session',
      currentAgent: 'codex',
      activeDeviceId: 'share:sh-1',
      canSwitchBuiltinAgent: false,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: false,
    });

    const claudeRow = projected.find((row) => row.source.sourceId === 'mhs_local_multi');
    expect(claudeRow?.kind).toBe('builtin');
    expect(claudeRow?.entry.providerId).toBe('anthropic');
    expect(claudeRow?.entry.candidates).toEqual(['claude-code', 'codex', 'pi']);
    expect(claudeRow?.entry.capabilities['claude-code']?.supportsFastMode).toBe(true);
    expect(claudeRow?.entry.capabilities['claude-code']?.supportsUltrafastMode).toBe(true);
    expect(claudeRow?.entry.capabilities.pi?.thinkingToggle).toBe(true);
    expect(claudeRow?.selectable).toBe(false);
    expect(claudeRow?.reasonKind).toBe('cannot_relocate_device');

    const sameDeviceRow = projected.find((row) => row.source.sourceId === 'mhs_share_same_dev');
    expect(sameDeviceRow?.selectable).toBe(true);

    const acpRow = projected.find((row) => row.source.sourceId === 'mhs_share_acp');
    expect(acpRow?.kind).toBe('acp');
    if (acpRow?.kind === 'acp') {
      expect(acpRow.engine.iconDataUrl).toBe('data:image/png;base64,abc');
      expect(acpRow.selectable).toBe(false);
      expect(acpRow.reasonKind).toBe('cannot_switch_engine');
    }

    const localOnlyProjected = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalProvider],
      isRemoteWorkspace: false,
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: false,
      localOnly: true,
    });
    expect(localOnlyProjected).toHaveLength(1);
    expect(collectMekaHubBrandsFromProjectedRows(localOnlyProjected).map((b) => b.key)).toEqual(['anthropic']);
    expect(hasVisibleLocalSelfMekaHubSource(catalog)).toBe(true);
    expect(
      findMekaHubCatalogModelDisplayName(catalog, {
        deviceId: 'share:sh-1',
        providerId: 'openai',
        modelId: 'gpt-5.4',
        agent: 'codex',
      }),
    ).toBe('GPT-5.4');
    expect(
      matchesMekaHubProjectedRowQuery(sameDeviceRow!, 'gpt-5.4', ((key: string) => key) as never),
    ).toBe(true);
  });

  it('hydrates remoteUse on ACP choices and evaluates psb, mcpr, psb-auto-review, ssh, and localOnlyReason accurately', () => {
    const multiCodexPi = makeModel({
      modelId: 'm_multi_pi',
      modelKey: 'gpt-5.4',
      displayName: 'GPT-5.4',
      agents: {
        codex: { wireModelId: 'gpt-5.4' },
        pi: { wireModelId: 'openai/gpt-5.4' },
      },
    });
    const codexOnly = makeModel({
      modelId: 'm_codex_only',
      modelKey: 'gpt-5.3-codex',
      displayName: 'GPT-5.3 Codex',
      agents: {
        codex: { wireModelId: 'gpt-5.3-codex' },
      },
    });
    const acpModel = makeModel({
      modelId: 'm_acp_ag',
      modelKey: 'gemini-3-pro',
      displayName: 'Gemini 3 Pro',
      agents: {
        acp: { wireModelId: 'gemini-3-pro', efforts: ['high'], defaultEffort: 'high' },
      },
    });
    const localApiModel = makeModel({
      modelId: 'm_local_api',
      modelKey: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      agents: {
        'claude-code': { wireModelId: 'claude-sonnet-4-5' },
      },
    });
    const localOauthModel = makeModel({
      modelId: 'm_local_oauth',
      modelKey: 'gpt-5.2',
      displayName: 'GPT-5.2',
      agents: {
        codex: { wireModelId: 'gpt-5.2' },
      },
    });

    const liveLocalApi: ProviderView = {
      id: 'anthropic-api',
      name: 'Anthropic API',
      source: 'user',
      connected: true,
      auth: { method: 'apiKey' },
      agents: ['claude-code'],
      routing: {
        'claude-code': {
          upstream: 'https://api.anthropic.com',
          authStrategy: 'api-key-header',
          wireProtocol: 'anthropic-messages',
        },
      },
      models: {
        'claude-code': [
          {
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            contextWindow: 200_000,
            efforts: [],
            defaultEffort: null,
            mode: 'chat',
            defaultEnabled: true,
          },
        ],
      },
    };
    const liveLocalOauth: ProviderView = {
      id: 'openai',
      name: 'OpenAI Subscription',
      source: 'builtin',
      connected: true,
      auth: { method: 'oauth' },
      agents: ['codex'],
      routing: {
        codex: {
          upstream: 'https://chatgpt.com/backend-api/codex',
          authStrategy: 'oauth-passthrough',
          wireProtocol: 'openai-responses',
        },
      },
      models: {
        codex: [
          {
            id: 'gpt-5.2',
            name: 'GPT-5.2',
            contextWindow: 200_000,
            efforts: [],
            defaultEffort: null,
            mode: 'chat',
            defaultEnabled: true,
          },
        ],
      },
    };

    const catalog = makeCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_share_openai',
          bindMode: 'share',
          cindyShareId: 'sh-openai',
          deviceKey: 'share:sh-openai',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [multiCodexPi, codexOnly],
        }),
        makeSource({
          sourceId: 'mhs_share_acp',
          bindMode: 'share',
          cindyShareId: 'sh-acp',
          deviceKey: 'share:sh-acp',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [acpModel],
        }),
        makeSource({
          sourceId: 'mhs_share_acp_offline',
          bindMode: 'share',
          cindyShareId: 'sh-acp-off',
          deviceKey: 'share:sh-acp-off',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity Offline',
          providerKind: 'plugin',
          hostOnline: false,
          models: [acpModel],
        }),
        makeSource({
          sourceId: 'mhs_local_api',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic-api',
          providerName: 'Anthropic API',
          models: [localApiModel],
        }),
        makeSource({
          sourceId: 'mhs_local_oauth',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'openai',
          providerName: 'OpenAI Subscription',
          models: [localOauthModel],
        }),
      ],
      managedShareIds: ['sh-openai', 'sh-acp', 'sh-acp-off'],
    });

    const hydrated = buildHydratedHubPluginEngineChoices(catalog);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.remoteUse).toEqual({ supported: true, enabled: true });
    expect(isPluginEngineOfferedRemotely(hydrated[0])).toBe(true);

    const psbTarget = resolveMekaHubTargetContext({ remoteHostId: 'psb:ws-1' });
    expect(psbTarget.transport).toBe('psb');
    expect(psbTarget.allowedRemoteBuiltinAgents).toEqual(['claude-code', 'pi']);
    expect(psbTarget.allowRemoteAcp).toBe(true);

    const psbRows = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalApi, liveLocalOauth],
      targetContext: psbTarget,
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const byKey = new Map(psbRows.map((row) => [row.rowKey, row]));
    const multiRow = byKey.get('mhs_share_openai::gpt-5.4');
    expect(multiRow?.selectable).toBe(true);
    expect(multiRow?.entry.candidates).toEqual(['pi']);
    expect(multiRow?.entry.recommended).toBe('pi');

    const codexOnlyRow = byKey.get('mhs_share_openai::gpt-5.3-codex');
    expect(codexOnlyRow).toBeDefined();
    expect(codexOnlyRow?.selectable).toBe(false);
    expect(codexOnlyRow?.reasonKind).toBe('remote_codex_unsupported');
    expect(mekaHubBlockReasonI18nKey('remote_codex_unsupported')).toBe(
      'newChat.modelSelector.mekaHub.statusRemoteCodexUnsupported',
    );

    expect(byKey.get('mhs_share_acp::gemini-3-pro::acp')?.selectable).toBe(true);
    expect(byKey.get('mhs_share_acp_offline::gemini-3-pro::acp')?.selectable).toBe(false);
    expect(byKey.get('mhs_share_acp_offline::gemini-3-pro::acp')?.reasonKind).toBe('offline');
    expect(byKey.get('mhs_local_api::claude-sonnet-4-5')?.selectable).toBe(true);
    expect(byKey.get('mhs_local_oauth::gpt-5.2')?.selectable).toBe(false);
    expect(byKey.get('mhs_local_oauth::gpt-5.2')?.reasonKind).toBe('local_workspace_only');

    const autoReviewRows = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalApi, liveLocalOauth],
      targetContext: resolveMekaHubTargetContext({ psbAutoReview: true }),
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const reviewByKey = new Map(autoReviewRows.map((row) => [row.rowKey, row]));
    expect(reviewByKey.get('mhs_share_acp::gemini-3-pro::acp')?.selectable).toBe(true);
    expect(reviewByKey.get('mhs_share_openai::gpt-5.4')?.selectable).toBe(true);
    expect(reviewByKey.get('mhs_share_openai::gpt-5.4')?.entry.recommended).toBe('pi');
    expect(reviewByKey.get('mhs_share_openai::gpt-5.3-codex')?.selectable).toBe(false);
    expect(reviewByKey.get('mhs_share_openai::gpt-5.3-codex')?.reasonKind).toBe('remote_codex_unsupported');
    expect(reviewByKey.get('mhs_local_api::claude-sonnet-4-5')?.selectable).toBe(true);

    const mcprEgressRows = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalApi, liveLocalOauth],
      targetContext: resolveMekaHubTargetContext({
        remoteHostId: 'mcpr:inst-1',
        remoteCodexOauthEgress: true,
      }),
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    expect(mcprEgressRows.find((r) => r.rowKey === 'mhs_local_oauth::gpt-5.2')?.selectable).toBe(true);

    const sshRows = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalApi, liveLocalOauth],
      targetContext: resolveMekaHubTargetContext({ remoteHostId: 'ssh:host-1' }),
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: false,
    });
    expect(sshRows.find((r) => r.rowKey === 'mhs_local_api::claude-sonnet-4-5')?.selectable).toBe(true);
    expect(sshRows.find((r) => r.rowKey === 'mhs_share_openai::gpt-5.4')?.reasonKind).toBe('local_workspace_only');
    expect(sshRows.find((r) => r.rowKey === 'mhs_share_acp::gemini-3-pro::acp')?.reasonKind).toBe('local_workspace_only');

    const localOnlyRows = projectMekaHubRows({
      catalog,
      localProviders: [liveLocalApi, liveLocalOauth],
      targetContext: resolveMekaHubTargetContext({ localOnlyReason: 'subagent-in-parent-task' }),
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: false,
      canSelectPluginEngine: false,
    });
    expect(localOnlyRows.map((r) => r.source.bindMode)).toEqual(['local_self', 'local_self']);
    expect(localOnlyRows.every((r) => r.selectable)).toBe(true);
  });

  it('sets default remoteUse only on remote ACP sources (P1-5) and gates remote Codex via remoteCodexExecServerSupported', () => {
    const localAcpSource = makeSource({
      sourceId: 'mhs_local_acp',
      bindMode: 'local_self',
      cindyShareId: null,
      deviceKey: null,
      localProviderId: 'acp-plugin:local-ag:agy',
      providerName: 'Local Antigravity',
      providerKind: 'plugin',
      models: [
        makeModel({
          modelId: 'm_local_acp',
          modelKey: 'gemini-3-pro',
          displayName: 'Gemini 3 Pro',
          agents: { acp: { wireModelId: 'gemini-3-pro' } },
        }),
      ],
    });
    const remoteAcpSource = makeSource({
      sourceId: 'mhs_share_acp',
      bindMode: 'share',
      cindyShareId: 'sh-acp',
      deviceKey: 'share:sh-acp',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Shared Antigravity',
      providerKind: 'plugin',
      models: [
        makeModel({
          modelId: 'm_share_acp',
          modelKey: 'gemini-3-pro',
          displayName: 'Gemini 3 Pro',
          agents: { acp: { wireModelId: 'gemini-3-pro' } },
        }),
      ],
    });
    const shareOpenAiSource = makeSource({
      sourceId: 'mhs_share_openai',
      bindMode: 'share',
      cindyShareId: 'sh-openai',
      deviceKey: 'share:sh-openai',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      models: [
        makeModel({
          modelId: 'm_multi',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: {
            codex: { wireModelId: 'gpt-5.4' },
            pi: { wireModelId: 'openai/gpt-5.4' },
          },
        }),
        makeModel({
          modelId: 'm_codex_only',
          modelKey: 'gpt-5.3-codex',
          displayName: 'GPT-5.3 Codex',
          agents: {
            codex: { wireModelId: 'gpt-5.3-codex' },
          },
        }),
      ],
    });

    const catalog = makeCatalog({
      sharedSources: [localAcpSource, remoteAcpSource, shareOpenAiSource],
      managedShareIds: ['sh-acp', 'sh-openai'],
    });

    const hydrated = buildHydratedHubPluginEngineChoices(catalog);
    const localHydrated = hydrated.find((item) => !item.deviceId);
    const remoteHydrated = hydrated.find((item) => item.deviceId === 'share:sh-acp');
    expect(localHydrated?.remoteUse).toBeUndefined();
    expect(remoteHydrated?.remoteUse).toEqual({ supported: true, enabled: true });

    const localProjected = projectMekaHubRows({
      catalog,
      localProviders: [],
      isRemoteWorkspace: false,
      scope: 'draft',
      currentAgent: 'claude-code',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const localProjectedAcp = localProjected.find((r) => r.source.sourceId === 'mhs_local_acp');
    const remoteProjectedAcp = localProjected.find((r) => r.source.sourceId === 'mhs_share_acp');
    expect(localProjectedAcp?.kind === 'acp' ? localProjectedAcp.engine.remoteUse : 'wrong').toBeUndefined();
    expect(remoteProjectedAcp?.kind === 'acp' ? remoteProjectedAcp.engine.remoteUse : 'wrong').toEqual({
      supported: true,
      enabled: true,
    });

    const codexEnabledRows = projectMekaHubRows({
      catalog,
      localProviders: [],
      targetContext: {
        transport: 'psb',
        remoteCodexExecServerSupported: true,
        allowedRemoteBuiltinAgents: ['claude-code', 'codex', 'pi'],
        allowRemoteAcp: true,
      },
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const multiEnabled = codexEnabledRows.find((r) => r.rowKey === 'mhs_share_openai::gpt-5.4');
    const codexOnlyEnabled = codexEnabledRows.find((r) => r.rowKey === 'mhs_share_openai::gpt-5.3-codex');
    expect(multiEnabled?.selectable).toBe(true);
    expect(multiEnabled?.entry.candidates).toEqual(['codex', 'pi']);
    expect(multiEnabled?.entry.recommended).toBe('codex');
    expect(codexOnlyEnabled?.selectable).toBe(true);
    expect(codexOnlyEnabled?.entry.recommended).toBe('codex');

    const codexDisabledRows = projectMekaHubRows({
      catalog,
      localProviders: [],
      targetContext: {
        transport: 'psb',
        remoteCodexExecServerSupported: false,
        allowedRemoteBuiltinAgents: ['claude-code', 'codex', 'pi'],
        allowRemoteAcp: true,
      },
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const multiFallback = codexDisabledRows.find((r) => r.rowKey === 'mhs_share_openai::gpt-5.4');
    const codexOnlyBlocked = codexDisabledRows.find((r) => r.rowKey === 'mhs_share_openai::gpt-5.3-codex');
    expect(multiFallback?.selectable).toBe(true);
    expect(multiFallback?.entry.candidates).toEqual(['pi']);
    expect(multiFallback?.entry.recommended).toBe('pi');
    expect(codexOnlyBlocked?.selectable).toBe(false);
    expect(codexOnlyBlocked?.reasonKind).toBe('remote_codex_unsupported');
  });

  it('evaluates own_device reachability via DeviceLink without affecting selfDeviceId or share sources', () => {
    const ownRemoteBuiltin = makeSource({
      sourceId: 'mhs_own_remote',
      bindMode: 'own_device',
      membershipState: 'self_account',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      cindyShareId: null,
      deviceKey: 'dev-oregon',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      hostOnline: true,
      models: [
        makeModel({
          modelId: 'm_own_gpt',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4' } },
        }),
      ],
    });
    const ownRemoteAcp = makeSource({
      sourceId: 'mhs_own_acp',
      bindMode: 'own_device',
      membershipState: 'self_account',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      cindyShareId: null,
      deviceKey: 'dev-oregon',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Antigravity',
      providerKind: 'plugin',
      hostOnline: true,
      models: [
        makeModel({
          modelId: 'm_own_ag',
          modelKey: 'gemini-3-pro',
          displayName: 'Gemini 3 Pro',
          agents: { acp: { wireModelId: 'gemini-3-pro' } },
        }),
      ],
    });
    const ownSelfSource = makeSource({
      sourceId: 'mhs_own_self',
      bindMode: 'own_device',
      membershipState: 'self_account',
      hostDeviceId: 'dev-self',
      hostDeviceName: 'This PC',
      cindyShareId: null,
      deviceKey: 'dev-self',
      localProviderId: 'anthropic',
      providerName: 'Anthropic',
      hostOnline: true,
      models: [
        makeModel({
          modelId: 'm_self_claude',
          modelKey: 'claude-sonnet-4-5',
          displayName: 'Claude Sonnet 4.5',
          agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
        }),
      ],
    });
    const peerShareSource = makeSource({
      sourceId: 'mhs_peer_share',
      bindMode: 'share',
      membershipState: 'synced',
      hostDeviceId: 'dev-peer',
      hostDeviceName: 'Peer Mac',
      cindyShareId: 'sh-peer',
      deviceKey: 'share:sh-peer',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      hostOnline: true,
      models: [
        makeModel({
          modelId: 'm_share_gpt',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4' } },
        }),
      ],
    });

    const stoppedDeviceLink = buildMekaHubDeviceLinkContext({
      linkStatus: 'stopped',
      selectableDevices: [],
      selectableDevicesLoaded: true,
      selfDeviceId: 'dev-self',
    });
    expect(evaluateMekaHubSharedSourceState(ownRemoteBuiltin, { deviceLink: stoppedDeviceLink })).toEqual({
      kind: 'device_link_stopped',
      selectable: false,
      deviceId: 'dev-oregon',
    });
    expect(mekaHubBlockReasonI18nKey('device_link_stopped')).toBe(
      'newChat.modelSelector.mekaHub.statusDeviceLinkStopped',
    );
    expect(evaluateMekaHubSharedSourceState(ownSelfSource, { deviceLink: stoppedDeviceLink })).toEqual({
      kind: 'ready',
      selectable: true,
      deviceId: 'dev-self',
    });
    expect(evaluateMekaHubSharedSourceState(peerShareSource, { deviceLink: stoppedDeviceLink })).toEqual({
      kind: 'ready',
      selectable: true,
      deviceId: 'share:sh-peer',
    });

    const unreachableDeviceLink = buildMekaHubDeviceLinkContext({
      linkStatus: 'online',
      selectableDevices: [{ deviceId: 'dev-other', online: true }],
      selectableDevicesLoaded: true,
      selfDeviceId: 'dev-self',
    });
    expect(evaluateMekaHubSharedSourceState(ownRemoteBuiltin, { deviceLink: unreachableDeviceLink })).toEqual({
      kind: 'device_unreachable',
      selectable: false,
      deviceId: 'dev-oregon',
    });
    expect(mekaHubBlockReasonI18nKey('device_unreachable')).toBe(
      'newChat.modelSelector.mekaHub.statusDeviceUnreachable',
    );

    const offlineDeviceLink = buildMekaHubDeviceLinkContext({
      linkStatus: 'online',
      selectableDevices: [{ deviceId: 'dev-oregon', online: false }],
      selectableDevicesLoaded: true,
      selfDeviceId: 'dev-self',
    });
    expect(evaluateMekaHubSharedSourceState(ownRemoteBuiltin, { deviceLink: offlineDeviceLink })).toEqual({
      kind: 'offline',
      selectable: false,
      deviceId: 'dev-oregon',
    });

    const onlineDeviceLink = buildMekaHubDeviceLinkContext({
      linkStatus: 'online',
      selectableDevices: [{ deviceId: 'dev-oregon', online: true }],
      selectableDevicesLoaded: true,
      selfDeviceId: 'dev-self',
    });
    expect(evaluateMekaHubSharedSourceState(ownRemoteBuiltin, { deviceLink: onlineDeviceLink })).toEqual({
      kind: 'ready',
      selectable: true,
      deviceId: 'dev-oregon',
    });

    const catalog = makeCatalog({
      sharedSources: [ownRemoteBuiltin, ownRemoteAcp, ownSelfSource, peerShareSource],
      managedShareIds: ['sh-peer'],
    });
    expect(buildHydratedHubPluginEngineChoices(catalog, { deviceLink: stoppedDeviceLink })).toEqual([]);
    expect(buildHydratedHubPluginEngineChoices(catalog, { deviceLink: onlineDeviceLink })).toHaveLength(1);
    expect(
      hasSelectableMekaHubCatalogModel(catalog, {
        deviceId: 'dev-oregon',
        providerId: 'openai',
        modelId: 'gpt-5.4',
        agent: 'codex',
        deviceLink: stoppedDeviceLink,
      }),
    ).toBe(false);
    expect(
      hasSelectableMekaHubCatalogModel(catalog, {
        deviceId: 'dev-oregon',
        providerId: 'openai',
        modelId: 'gpt-5.4',
        agent: 'codex',
        deviceLink: onlineDeviceLink,
      }),
    ).toBe(true);

    const projectedWhenStopped = projectMekaHubRows({
      catalog,
      localProviders: [],
      deviceLink: stoppedDeviceLink,
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const byKey = new Map(projectedWhenStopped.map((row) => [row.rowKey, row]));
    expect(byKey.get('mhs_own_remote::gpt-5.4')?.selectable).toBe(false);
    expect(byKey.get('mhs_own_remote::gpt-5.4')?.reasonKind).toBe('device_link_stopped');
    expect(byKey.get('mhs_own_acp::gemini-3-pro::acp')?.selectable).toBe(false);
    expect(byKey.get('mhs_own_acp::gemini-3-pro::acp')?.reasonKind).toBe('device_link_stopped');
    expect(byKey.get('mhs_own_self::claude-sonnet-4-5')?.selectable).toBe(true);
    expect(byKey.get('mhs_peer_share::gpt-5.4')?.selectable).toBe(true);
  });

  it('formats full source labels and progressively disambiguates colliding sources across all levels', () => {
    const shareStandard = makeSource({
      sourceId: 's_share_std',
      ownerName: 'Alice',
      hostDeviceName: 'Mac-Studio',
      providerName: 'OpenAI',
      bindMode: 'share',
    });
    const shareOwnerInDevice = makeSource({
      sourceId: 's_share_in',
      ownerName: 'Alice',
      hostDeviceName: 'Alice MacBook',
      providerName: 'OpenAI',
      bindMode: 'share',
    });
    const ownDevice = makeSource({
      sourceId: 's_own',
      ownerName: 'Me',
      hostDeviceName: 'Office-PC',
      providerName: 'OpenAI',
      bindMode: 'own_device',
    });
    const emptyFallback = makeSource({
      sourceId: 's_empty',
      ownerName: '',
      hostDeviceName: '',
      providerName: '',
      localProviderId: 'openai',
      bindMode: 'local_self',
    });
    expect(formatMekaHubFullSourceLabel(shareStandard)).toBe('OpenAI · Alice · Mac-Studio');
    expect(formatMekaHubFullSourceLabel(shareOwnerInDevice)).toBe('OpenAI · Alice MacBook');
    expect(formatMekaHubFullSourceLabel(ownDevice)).toBe('OpenAI · Office-PC');
    expect(formatMekaHubFullSourceLabel(emptyFallback)).toBe('openai');

    const single = disambiguateMekaHubSources([shareStandard]);
    expect(single.get('s_share_std')).toEqual({
      differentiator: null,
      compactLabel: 'OpenAI',
      qualifiedLabel: 'Cindy Meka · OpenAI',
      fullLabel: 'OpenAI · Alice · Mac-Studio',
      fullTooltipLabel: 'Cindy Meka · OpenAI · Alice · Mac-Studio',
    });

    const dupSameSourceId = disambiguateMekaHubSources([shareStandard, shareStandard]);
    expect(dupSameSourceId.get('s_share_std')?.differentiator).toBeNull();
    expect(dupSameSourceId.get('s_share_std')?.compactLabel).toBe('OpenAI');

    const diffProviders = disambiguateMekaHubSources([
      makeSource({ sourceId: 'p1', ownerName: 'Alice', hostDeviceName: 'M1', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'p2', ownerName: 'Alice', hostDeviceName: 'M2', providerName: 'OpenAI API' }),
    ]);
    expect(diffProviders.get('p1')?.differentiator).toBeNull();
    expect(diffProviders.get('p1')?.compactLabel).toBe('OpenAI');
    expect(diffProviders.get('p2')?.differentiator).toBeNull();
    expect(diffProviders.get('p2')?.compactLabel).toBe('OpenAI API');

    const diffOwners = disambiguateMekaHubSources([
      makeSource({ sourceId: 'o1', ownerName: 'Alice', hostDeviceName: 'MacBook Pro', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'o2', ownerName: 'Bob', hostDeviceName: 'MacBook Pro', providerName: 'OpenAI' }),
    ]);
    expect(diffOwners.get('o1')?.compactLabel).toBe('Alice · OpenAI');
    expect(diffOwners.get('o2')?.compactLabel).toBe('Bob · OpenAI');

    const sameOwnerDiffDevices = disambiguateMekaHubSources([
      makeSource({ sourceId: 'd1', ownerName: 'Alice', hostDeviceName: 'Mac-Studio', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'd2', ownerName: 'Alice', hostDeviceName: 'Win-PC', providerName: 'OpenAI' }),
    ]);
    expect(sameOwnerDiffDevices.get('d1')?.differentiator).toBe('Mac-Studio');
    expect(sameOwnerDiffDevices.get('d1')?.compactLabel).toBe('Mac-Studio · OpenAI');
    expect(sameOwnerDiffDevices.get('d1')?.qualifiedLabel).toBe('Cindy Meka · Mac-Studio · OpenAI');
    expect(sameOwnerDiffDevices.get('d2')?.differentiator).toBe('Win-PC');
    expect(sameOwnerDiffDevices.get('d2')?.compactLabel).toBe('Win-PC · OpenAI');

    const crossLevel = disambiguateMekaHubSources([
      makeSource({ sourceId: 'x1', ownerName: 'Studio', hostDeviceName: 'Machine-A', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'x2', ownerName: 'Bob', hostDeviceName: 'Studio', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'x3', ownerName: 'Bob', hostDeviceName: 'Win-PC', providerName: 'OpenAI' }),
    ]);
    expect(crossLevel.get('x1')?.compactLabel).toBe('Studio · Machine-A · OpenAI');
    expect(crossLevel.get('x2')?.compactLabel).toBe('Bob · Studio · OpenAI');
    expect(crossLevel.get('x3')?.compactLabel).toBe('Win-PC · OpenAI');

    const fourWayDeviceCollision = disambiguateMekaHubSources([
      makeSource({ sourceId: 'f1', ownerName: 'Al', hostDeviceName: 'Alice Mac', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'f2', ownerName: 'Al', hostDeviceName: 'Studio', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'f3', ownerName: 'Alice', hostDeviceName: 'Alice Mac', providerName: 'OpenAI' }),
      makeSource({ sourceId: 'f4', ownerName: 'Alice', hostDeviceName: 'Mini', providerName: 'OpenAI' }),
    ]);
    expect(fourWayDeviceCollision.get('f1')?.compactLabel).toBe('Al · Alice Mac · OpenAI');
    expect(fourWayDeviceCollision.get('f2')?.compactLabel).toBe('Studio · OpenAI');
    expect(fourWayDeviceCollision.get('f3')?.compactLabel).toBe('Alice · Alice Mac · OpenAI');
    expect(fourWayDeviceCollision.get('f4')?.compactLabel).toBe('Mini · OpenAI');
    expect(fourWayDeviceCollision.get('f1')?.fullLabel).toBe('OpenAI · Al · Alice Mac');
    expect(fourWayDeviceCollision.get('f3')?.fullLabel).toBe('OpenAI · Alice · Alice Mac');

    const identicalOwnDevices = disambiguateMekaHubSources([
      makeSource({
        sourceId: 'i1',
        ownerName: 'Me',
        hostDeviceName: 'MacBook Pro',
        providerName: 'OpenAI',
        bindMode: 'own_device',
      }),
      makeSource({
        sourceId: 'i2',
        ownerName: 'Me',
        hostDeviceName: 'MacBook Pro',
        providerName: 'OpenAI',
        bindMode: 'own_device',
      }),
    ]);
    expect(identicalOwnDevices.get('i1')?.compactLabel).toBe('MacBook Pro #1 · OpenAI');
    expect(identicalOwnDevices.get('i2')?.compactLabel).toBe('MacBook Pro #2 · OpenAI');
    expect(identicalOwnDevices.get('i1')?.fullLabel).toBe('OpenAI · MacBook Pro #1');
    expect(identicalOwnDevices.get('i2')?.fullLabel).toBe('OpenAI · MacBook Pro #2');
  });

  it('resolves trigger disambiguator only on colliding models and matches hostDeviceName in search', () => {
    const gptModel = makeModel({
      modelId: 'm_gpt',
      modelKey: 'gpt-5.4',
      displayName: 'GPT-5.4',
      agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
    });
    const uniqueModel = makeModel({
      modelId: 'm_gem',
      modelKey: 'gemini-3-pro',
      displayName: 'Gemini 3 Pro',
      agents: { acp: { wireModelId: 'gemini-3-pro', efforts: ['high'], defaultEffort: 'high' } },
    });
    const catalog = makeCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_oai_1',
          ownerName: 'Alice',
          hostDeviceId: 'dev-mac',
          hostDeviceName: 'Mac-Studio',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          cindyShareId: 'sh-oai-1',
          deviceKey: 'share:sh-oai-1',
          models: [gptModel],
        }),
        makeSource({
          sourceId: 'mhs_oai_2',
          ownerName: 'Alice',
          hostDeviceId: 'dev-win',
          hostDeviceName: 'Win-Workstation',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          cindyShareId: 'sh-oai-2',
          deviceKey: 'share:sh-oai-2',
          models: [gptModel],
        }),
        makeSource({
          sourceId: 'mhs_gem',
          ownerName: 'Alice',
          hostDeviceId: 'dev-mac',
          hostDeviceName: 'Mac-Studio',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Google Gemini',
          providerKind: 'plugin',
          cindyShareId: 'sh-gem',
          deviceKey: 'share:sh-gem',
          models: [uniqueModel],
        }),
      ],
      managedShareIds: ['sh-oai-1', 'sh-oai-2', 'sh-gem'],
    });

    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-oai-1',
        providerId: 'openai',
        modelId: 'gpt-5.4',
        agent: 'codex',
      }),
    ).toBe('Mac-Studio');
    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-oai-2',
        providerId: 'openai',
        modelId: 'gpt-5.4',
        agent: 'codex',
      }),
    ).toBe('Win-Workstation');
    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-gem',
        providerId: 'acp-plugin:antigravity:agy',
        modelId: 'gemini-3-pro',
        agent: 'acp',
      }),
    ).toBeNull();

    const rows = projectMekaHubRows({
      catalog,
      localProviders: [],
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const fakeT = ((key: string) => key) as unknown as import('i18next').TFunction;
    const winMatches = rows.filter((row) => matchesMekaHubProjectedRowQuery(row, 'Win-Workstation', fakeT));
    expect(winMatches.map((row) => row.source.sourceId)).toEqual(['mhs_oai_2']);
  });

  it('uses admin customName directly for compact/qualified/differentiator labels while retaining raw origin in fullLabel and handling collisions', () => {
    const primary = makeSource({
      sourceId: 'mhs_primary',
      ownerName: 'Alice',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: 'OpenAI 主力',
      bindMode: 'own_device',
      deviceKey: 'dev-oregon',
    });
    const backup = makeSource({
      sourceId: 'mhs_backup',
      ownerName: 'Alice',
      hostDeviceId: 'dev-intl',
      hostDeviceName: 'intlubtu',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: 'OpenAI 备用',
      bindMode: 'own_device',
      deviceKey: 'dev-intl',
    });

    expect(formatMekaHubFullSourceLabel(primary)).toBe('OpenAI 主力 (OpenAI · Oregon)');

    const uniqueMap = disambiguateMekaHubSources([primary, backup]);
    expect(uniqueMap.get('mhs_primary')).toEqual({
      differentiator: 'OpenAI 主力',
      compactLabel: 'OpenAI 主力',
      qualifiedLabel: 'Cindy Meka · OpenAI 主力',
      fullLabel: 'OpenAI 主力 (OpenAI · Oregon)',
      fullTooltipLabel: 'Cindy Meka · OpenAI 主力 (OpenAI · Oregon)',
    });
    expect(uniqueMap.get('mhs_backup')).toEqual({
      differentiator: 'OpenAI 备用',
      compactLabel: 'OpenAI 备用',
      qualifiedLabel: 'Cindy Meka · OpenAI 备用',
      fullLabel: 'OpenAI 备用 (OpenAI · intlubtu)',
      fullTooltipLabel: 'Cindy Meka · OpenAI 备用 (OpenAI · intlubtu)',
    });

    const dupCustomA = makeSource({
      sourceId: 'mhs_dup_a',
      ownerName: 'Alice',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: '主力池',
      cindyShareId: 'sh-1',
      deviceKey: 'share:sh-1',
    });
    const dupCustomB = makeSource({
      sourceId: 'mhs_dup_b',
      ownerName: 'Alice',
      hostDeviceId: 'dev-intl',
      hostDeviceName: 'intlubtu',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: '主力池',
      cindyShareId: 'sh-2',
      deviceKey: 'share:sh-2',
    });
    const dupMap = disambiguateMekaHubSources([dupCustomA, dupCustomB]);
    expect(dupMap.get('mhs_dup_a')?.compactLabel).toBe('Oregon · 主力池');
    expect(dupMap.get('mhs_dup_a')?.differentiator).toBe('Oregon · 主力池');
    expect(dupMap.get('mhs_dup_b')?.compactLabel).toBe('intlubtu · 主力池');
    expect(dupMap.get('mhs_dup_b')?.differentiator).toBe('intlubtu · 主力池');

    const sameHostDiffProviderA = makeSource({
      sourceId: 'mhs_same_host_a',
      ownerName: 'Alice',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: '研发池',
      cindyShareId: 'sh-3',
      deviceKey: 'share:sh-3',
    });
    const sameHostDiffProviderB = makeSource({
      sourceId: 'mhs_same_host_b',
      ownerName: 'Alice',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      localProviderId: 'anthropic',
      providerName: 'Anthropic',
      customName: '研发池',
      cindyShareId: 'sh-4',
      deviceKey: 'share:sh-4',
    });
    const diffProviderMap = disambiguateMekaHubSources([
      sameHostDiffProviderA,
      sameHostDiffProviderB,
    ]);
    expect(diffProviderMap.get('mhs_same_host_a')?.compactLabel).toBe('OpenAI · 研发池');
    expect(diffProviderMap.get('mhs_same_host_b')?.compactLabel).toBe('Anthropic · 研发池');

    const identicalCustomA = makeSource({
      sourceId: 'mhs_id_a',
      ownerName: 'Alice',
      hostDeviceId: 'dev-1',
      hostDeviceName: 'Oregon',
      localProviderId: 'openai-1',
      providerName: 'OpenAI',
      customName: '同池',
      cindyShareId: 'sh-5',
      deviceKey: 'share:sh-5',
    });
    const identicalCustomB = makeSource({
      sourceId: 'mhs_id_b',
      ownerName: 'Alice',
      hostDeviceId: 'dev-2',
      hostDeviceName: 'Oregon',
      localProviderId: 'openai-2',
      providerName: 'OpenAI',
      customName: '同池',
      cindyShareId: 'sh-6',
      deviceKey: 'share:sh-6',
    });
    const identicalMap = disambiguateMekaHubSources([identicalCustomA, identicalCustomB]);
    expect(identicalMap.get('mhs_id_a')?.compactLabel).toBe('Alice · Oregon #1 · 同池');
    expect(identicalMap.get('mhs_id_a')?.differentiator).toBe('Alice · Oregon #1 · 同池');
    expect(identicalMap.get('mhs_id_b')?.compactLabel).toBe('Alice · Oregon #2 · 同池');
    expect(identicalMap.get('mhs_id_b')?.differentiator).toBe('Alice · Oregon #2 · 同池');

    const ownerPrefixCollisionA = makeSource({
      sourceId: 'mhs_full_a',
      ownerName: 'Al',
      hostDeviceId: 'dev-mac-1',
      hostDeviceName: 'Alice Mac',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: '团队主力',
      cindyShareId: 'sh-7',
      deviceKey: 'share:sh-7',
    });
    const ownerPrefixCollisionB = makeSource({
      sourceId: 'mhs_full_b',
      ownerName: 'Alice',
      hostDeviceId: 'dev-mac-2',
      hostDeviceName: 'Alice Mac',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: '团队主力',
      cindyShareId: 'sh-8',
      deviceKey: 'share:sh-8',
    });
    const fullCollisionMap = disambiguateMekaHubSources([
      ownerPrefixCollisionA,
      ownerPrefixCollisionB,
    ]);
    expect(fullCollisionMap.get('mhs_full_a')?.fullLabel).toBe('团队主力 (OpenAI · Al · Alice Mac)');
    expect(fullCollisionMap.get('mhs_full_b')?.fullLabel).toBe('团队主力 (OpenAI · Alice · Alice Mac)');
  });

  it('resolves trigger disambiguator and search matching with customName including mixed custom and default sources', () => {
    const gptModel = {
      modelId: 'mhm_gpt',
      modelKey: 'gpt-6.2-sol',
      displayName: 'GPT-6.2-Sol',
      agents: { codex: { wireModelId: 'gpt-6.2-sol' } },
      effectiveStatus: 'open' as const,
    };
    const soloModel = {
      modelId: 'mhm_solo',
      modelKey: 'claude-opus-4-6',
      displayName: 'Claude Opus 4.6',
      agents: { 'claude-code': { wireModelId: 'claude-opus-4-6' } },
      effectiveStatus: 'open' as const,
    };
    const catalog = makeCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_named',
          ownerName: 'Alice',
          hostDeviceId: 'dev-oregon',
          hostDeviceName: 'Oregon',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          customName: 'OpenAI 主力',
          cindyShareId: 'sh-named',
          deviceKey: 'share:sh-named',
          models: [gptModel],
        }),
        makeSource({
          sourceId: 'mhs_unnamed',
          ownerName: 'Alice',
          hostDeviceId: 'dev-intl',
          hostDeviceName: 'intlubtu',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          cindyShareId: 'sh-unnamed',
          deviceKey: 'share:sh-unnamed',
          models: [gptModel],
        }),
        makeSource({
          sourceId: 'mhs_solo',
          ownerName: 'Bob',
          hostDeviceId: 'dev-bob',
          hostDeviceName: 'Bob-PC',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          customName: 'Claude 研发池',
          cindyShareId: 'sh-solo',
          deviceKey: 'share:sh-solo',
          models: [soloModel],
        }),
      ],
      managedShareIds: ['sh-named', 'sh-unnamed', 'sh-solo'],
    });

    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-named',
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        agent: 'codex',
      }),
    ).toBe('OpenAI 主力');
    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-unnamed',
        providerId: 'openai',
        modelId: 'gpt-6.2-sol',
        agent: 'codex',
      }),
    ).toBe('OpenAI');
    expect(
      resolveMekaHubTriggerDisambiguator(catalog, {
        deviceId: 'share:sh-solo',
        providerId: 'anthropic',
        modelId: 'claude-opus-4-6',
        agent: 'claude-code',
      }),
    ).toBe('Claude 研发池');

    const rows = projectMekaHubRows({
      catalog,
      localProviders: [],
      scope: 'draft',
      currentAgent: 'codex',
      activeDeviceId: null,
      canSwitchBuiltinAgent: true,
      canRelocateSharedDevice: true,
      canSelectPluginEngine: true,
    });
    const fakeT = ((key: string) => key) as unknown as import('i18next').TFunction;
    const byCustom = rows.filter((row) => matchesMekaHubProjectedRowQuery(row, '主力', fakeT));
    expect(byCustom.map((row) => row.source.sourceId)).toEqual(['mhs_named']);
  });
});
