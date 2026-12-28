import { describe, expect, it } from 'vitest';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub.js';
import { PLUGIN_ENGINE_DEFAULT_MODEL } from '../../../shared/pluginEngines.js';
import {
  filterAvailableModelsForDeviceByMekaHub,
  filterLocalAvailableModelsByMekaHub,
  filterPluginEngineViewsForDeviceByMekaHub,
  filterPluginEnginesForDeviceByMekaHub,
  filterProviderViewsForDeviceByMekaHub,
  filterWorkerAgentLocationsByMekaHub,
  hasMekaProviderHubCatalogPolicy,
  isManagedMekaHubShareDevice,
} from '../availableModelsFilter.js';

function makeSource(
  overrides: Partial<MekaProviderHubSharedSource> = {},
): MekaProviderHubSharedSource {
  return {
    sourceId: 'mhs_1',
    ownerPersonId: 1,
    ownerName: 'Alice',
    hostDeviceId: 'dev-alice',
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
    models: [
      {
        modelId: 'm-open',
        modelKey: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        agents: {
          'claude-code': { wireModelId: 'claude-sonnet-4-5' },
          pi: { wireModelId: 'anthropic/claude-sonnet-4-5' },
        },
        effectiveStatus: 'open',
      },
      {
        modelId: 'm-paused',
        modelKey: 'claude-opus-4',
        displayName: 'Claude Opus 4',
        agents: {
          'claude-code': { wireModelId: 'claude-opus-4' },
        },
        effectiveStatus: 'paused',
      },
      {
        modelId: 'm-closed',
        modelKey: 'claude-haiku-3-5',
        displayName: 'Claude Haiku 3.5',
        agents: {
          'claude-code': { wireModelId: 'claude-haiku-3-5' },
        },
        effectiveStatus: 'closed',
      },
    ],
    ...overrides,
  };
}

function makeReadyCatalog(
  overrides: Partial<MekaProviderHubCatalogSnapshot> = {},
): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1_700_000_000_000,
    assignedGroup: {
      groupId: 'grp-1',
      name: 'Engineering Pool',
      status: 'open',
    },
    sharedSources: [makeSource()],
    managedShareIds: ['sh-1'],
    ...overrides,
  };
}

describe('availableModelsFilter (Meka Provider Hub)', () => {
  it('acts as a no-op when catalog is idle without a snapshot', () => {
    const idle = createEmptyMekaProviderHubCatalogSnapshot();
    expect(hasMekaProviderHubCatalogPolicy(idle)).toBe(false);
    const locations = [{ agentDeviceId: 'share:sh-1', name: 'Anthropic · Alice' }];
    const models = [
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(filterWorkerAgentLocationsByMekaHub(locations, idle)).toEqual(locations);
    expect(filterAvailableModelsForDeviceByMekaHub(models, 'claude-code', 'share:sh-1', idle)).toEqual(models);
    expect(filterLocalAvailableModelsByMekaHub(models, 'claude-code', idle)).toEqual(models);
  });

  it('filters paused and closed models on a managed share while preserving open models and source metadata', () => {
    const catalog = makeReadyCatalog();
    const input = [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [
          {
            id: 'anthropic',
            name: 'Anthropic',
            access: { kind: 'api-key' as const },
            modelDetails: { contextWindow: 200_000, membershipSource: 'user-configured' as const },
          },
        ],
        defaultProviderId: 'anthropic',
      },
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
      {
        id: 'claude-haiku-3-5',
        label: 'Claude Haiku 3.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
      {
        id: 'unlisted-model',
        label: 'Unlisted Model',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];

    const filtered = filterAvailableModelsForDeviceByMekaHub(
      input,
      'claude-code',
      'share:sh-1',
      catalog,
    );

    expect(filtered).toEqual([
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [
          {
            id: 'anthropic',
            name: 'Anthropic',
            access: { kind: 'api-key' },
            modelDetails: { contextWindow: 200_000, membershipSource: 'user-configured' },
          },
        ],
        defaultProviderId: 'anthropic',
      },
    ]);
  });

  it('matches pi wireModelId for open models on managed shares', () => {
    const catalog = makeReadyCatalog();
    const input = [
      {
        id: 'anthropic/claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(filterAvailableModelsForDeviceByMekaHub(input, 'pi', 'share:sh-1', catalog)).toEqual(input);
  });

  it('drops all models when a managed source is paused, closed, or the assigned group is paused', () => {
    const input = [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];

    const pausedSource = makeReadyCatalog({
      sharedSources: [makeSource({ sourceStatus: 'paused' })],
    });
    expect(filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'share:sh-1', pausedSource)).toEqual([]);

    const closedSource = makeReadyCatalog({
      sharedSources: [makeSource({ sourceStatus: 'closed' })],
    });
    expect(filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'share:sh-1', closedSource)).toEqual([]);

    const pausedGroup = makeReadyCatalog({
      assignedGroup: { groupId: 'grp-1', name: 'Engineering Pool', status: 'paused' },
    });
    expect(filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'share:sh-1', pausedGroup)).toEqual([]);
  });

  it('never hides or clears manual_conflict shares even when present in managedShareIds or group is paused', () => {
    const manualConflictCatalog = makeReadyCatalog({
      assignedGroup: { groupId: 'grp-1', name: 'Engineering Pool', status: 'paused' },
      sharedSources: [
        makeSource({
          cindyShareId: 'sh-manual',
          deviceKey: 'share:sh-manual',
          membershipState: 'manual_conflict',
          sourceStatus: 'paused',
        }),
        makeSource({
          sourceId: 'mhs_plugin_conflict',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerKind: 'plugin',
          cindyShareId: 'sh-manual-plugin',
          deviceKey: 'share:sh-manual-plugin',
          membershipState: 'manual_conflict',
          sourceStatus: 'closed',
        }),
      ],
      managedShareIds: ['sh-manual', 'sh-manual-plugin'],
    });

    expect(isManagedMekaHubShareDevice(manualConflictCatalog, 'share:sh-manual')).toBe(false);
    expect(isManagedMekaHubShareDevice(manualConflictCatalog, 'share:sh-manual-plugin')).toBe(false);

    const locations = [
      { agentDeviceId: 'share:sh-manual', name: 'Anthropic · Manual' },
      { agentDeviceId: 'share:sh-manual-plugin', name: 'Antigravity · Manual' },
    ];
    expect(filterWorkerAgentLocationsByMekaHub(locations, manualConflictCatalog)).toEqual(locations);

    const models = [
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(
      filterAvailableModelsForDeviceByMekaHub(models, 'claude-code', 'share:sh-manual', manualConflictCatalog),
    ).toEqual(models);

    const engines = [
      {
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Antigravity',
        available: true,
        models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }],
      },
    ];
    expect(
      filterPluginEnginesForDeviceByMekaHub(engines, 'share:sh-manual-plugin', manualConflictCatalog),
    ).toEqual(engines);
  });

  it('preserves private providers on own_device when Hub source is closed, removed, removing, or manual_conflict', () => {
    const models = [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    const engines = [
      {
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Antigravity',
        available: true,
        models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }],
      },
    ];

    const unmanagedCases: Array<Partial<MekaProviderHubSharedSource>> = [
      { sourceStatus: 'closed', membershipState: 'synced' },
      { sourceStatus: 'open', membershipState: 'removed' },
      { sourceStatus: 'open', membershipState: 'removing' },
      { sourceStatus: 'open', membershipState: 'manual_conflict' },
    ];

    for (const patch of unmanagedCases) {
      const catalog = makeReadyCatalog({
        assignedGroup: { groupId: 'grp-1', name: 'Engineering Pool', status: 'paused' },
        sharedSources: [
          makeSource({
            sourceId: 'mhs_own_provider',
            bindMode: 'own_device',
            cindyShareId: null,
            hostDeviceId: 'dev-own',
            deviceKey: 'dev-own',
            localProviderId: 'anthropic',
            ...patch,
          }),
          makeSource({
            sourceId: 'mhs_own_plugin',
            bindMode: 'own_device',
            cindyShareId: null,
            hostDeviceId: 'dev-own',
            deviceKey: 'dev-own',
            localProviderId: 'acp-plugin:antigravity:agy',
            providerKind: 'plugin',
            ...patch,
          }),
        ],
        managedShareIds: [],
      });

      expect(filterAvailableModelsForDeviceByMekaHub(models, 'claude-code', 'dev-own', catalog)).toEqual(models);
      expect(filterPluginEnginesForDeviceByMekaHub(engines, 'dev-own', catalog)).toEqual(engines);
    }
  });

  it('drops models on a managed share that has no active source entry in catalog', () => {
    const catalog = makeReadyCatalog({
      sharedSources: [],
      managedShareIds: ['sh-orphan'],
    });
    const input = [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'share:sh-orphan', catalog)).toEqual([]);
  });

  it('preserves non-hub personal shares and non-hub providers on own_device while enforcing paused models on hub providers', () => {
    const catalog = makeReadyCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_own',
          bindMode: 'own_device',
          cindyShareId: null,
          hostDeviceId: 'dev-own',
          deviceKey: 'dev-own',
          localProviderId: 'anthropic',
        }),
      ],
      managedShareIds: [],
    });

    const input = [
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [
          { id: 'anthropic', name: 'Anthropic' },
          { id: 'personal-proxy', name: 'Personal Proxy' },
        ],
        defaultProviderId: 'anthropic',
      },
      {
        id: 'custom-unlisted',
        label: 'Custom Unlisted',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];

    expect(filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'dev-own', catalog)).toEqual([
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'personal-proxy', name: 'Personal Proxy' }],
        defaultProviderId: 'personal-proxy',
      },
      {
        id: 'custom-unlisted',
        label: 'Custom Unlisted',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ]);

    const personalShareInput = [
      {
        id: 'claude-opus-4',
        label: 'Claude Opus 4',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(
      filterAvailableModelsForDeviceByMekaHub(personalShareInput, 'claude-code', 'share:personal-1', catalog),
    ).toEqual(personalShareInput);
  });

  it('filters paused and closed managed share locations while keeping open managed shares and personal devices', () => {
    const catalog = makeReadyCatalog({
      sharedSources: [
        makeSource({ cindyShareId: 'sh-open', deviceKey: 'share:sh-open', sourceStatus: 'open' }),
        makeSource({
          sourceId: 'mhs_2',
          cindyShareId: 'sh-paused',
          deviceKey: 'share:sh-paused',
          sourceStatus: 'paused',
        }),
        makeSource({
          sourceId: 'mhs_3',
          cindyShareId: 'sh-all-models-paused',
          deviceKey: 'share:sh-all-models-paused',
          sourceStatus: 'open',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-opus-4',
              displayName: 'Claude Opus 4',
              agents: { 'claude-code': { wireModelId: 'claude-opus-4' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-open', 'sh-paused', 'sh-all-models-paused', 'sh-removed'],
    });

    const locations = [
      { agentDeviceId: 'dev-home', name: 'Home Mac' },
      { agentDeviceId: 'share:personal-share', name: 'Personal · Bob' },
      { agentDeviceId: 'share:sh-open', name: 'Anthropic · Alice' },
      { agentDeviceId: 'share:sh-paused', name: 'Anthropic · Paused' },
      { agentDeviceId: 'share:sh-all-models-paused', name: 'Anthropic · NoOpen' },
      { agentDeviceId: 'share:sh-removed', name: 'Anthropic · Removed' },
    ];

    expect(filterWorkerAgentLocationsByMekaHub(locations, catalog)).toEqual([
      { agentDeviceId: 'dev-home', name: 'Home Mac' },
      { agentDeviceId: 'share:personal-share', name: 'Personal · Bob' },
      { agentDeviceId: 'share:sh-open', name: 'Anthropic · Alice' },
    ]);
  });

  it('filters managed plugin engines (ACP) by source and model effectiveStatus', () => {
    const catalog = makeReadyCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_plugin',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          cindyShareId: 'sh-plugin',
          deviceKey: 'share:sh-plugin',
          models: [
            {
              modelId: 'm-acp-open',
              modelKey: 'gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm-acp-paused',
              modelKey: 'gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              agents: { acp: { wireModelId: 'gemini-2.5-flash' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-plugin'],
    });

    const engines = [
      {
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Antigravity',
        available: true,
        models: [
          { id: PLUGIN_ENGINE_DEFAULT_MODEL, label: 'Default' },
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', efforts: ['low', 'high'] },
          { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
        ],
      },
    ];

    expect(filterPluginEnginesForDeviceByMekaHub(engines, 'share:sh-plugin', catalog)).toEqual([
      {
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Antigravity',
        available: true,
        models: [
          { id: PLUGIN_ENGINE_DEFAULT_MODEL, label: 'Default' },
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', efforts: ['low', 'high'] },
        ],
      },
    ]);

    const allPausedCatalog = makeReadyCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_plugin',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerKind: 'plugin',
          cindyShareId: 'sh-plugin',
          deviceKey: 'share:sh-plugin',
          models: [
            {
              modelId: 'm-acp-paused',
              modelKey: 'gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-plugin'],
    });

    expect(filterPluginEnginesForDeviceByMekaHub(engines, 'share:sh-plugin', allPausedCatalog)).toEqual([]);
  });

  it('filters local meka official channel models paused or closed by sub2apiPolicy while preserving other providers', () => {
    const catalog = makeReadyCatalog({
      sub2apiPolicy: {
        models: [
          { modelId: 's1', modelKey: 'gpt-5.4', displayName: 'GPT-5.4', effectiveStatus: 'paused' },
          { modelId: 's2', modelKey: 'gpt-5-mini', displayName: 'GPT-5 Mini', effectiveStatus: 'closed' },
          { modelId: 's3', modelKey: 'gpt-5.3', displayName: 'GPT-5.3', effectiveStatus: 'open' },
        ],
      },
    });

    const localModels = [
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4',
        providers: [
          { id: 'meka', name: 'Cindy Meka' },
          { id: 'openai', name: 'OpenAI' },
        ],
        defaultProviderId: 'meka',
      },
      {
        id: 'gpt-5-mini',
        label: 'GPT-5 Mini',
        providers: [{ id: 'meka', name: 'Cindy Meka' }],
        defaultProviderId: 'meka',
      },
      {
        id: 'gpt-5.3',
        label: 'GPT-5.3',
        providers: [{ id: 'meka', name: 'Cindy Meka' }],
        defaultProviderId: 'meka',
      },
    ];

    expect(filterLocalAvailableModelsByMekaHub(localModels, 'codex', catalog)).toEqual([
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4',
        providers: [{ id: 'openai', name: 'OpenAI' }],
        defaultProviderId: 'openai',
      },
      {
        id: 'gpt-5.3',
        label: 'GPT-5.3',
        providers: [{ id: 'meka', name: 'Cindy Meka' }],
        defaultProviderId: 'meka',
      },
    ]);
  });

  it('keeps enforcing last known catalog snapshot when refresh enters error state', () => {
    const staleErrorCatalog = makeReadyCatalog({
      status: 'error',
      error: 'HTTP 503',
      sharedSources: [makeSource({ sourceStatus: 'paused' })],
    });
    expect(hasMekaProviderHubCatalogPolicy(staleErrorCatalog)).toBe(true);
    const input = [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        providers: [{ id: 'anthropic', name: 'Anthropic' }],
        defaultProviderId: 'anthropic',
      },
    ];
    expect(
      filterAvailableModelsForDeviceByMekaHub(input, 'claude-code', 'share:sh-1', staleErrorCatalog),
    ).toEqual([]);
  });

  it('filters ProviderView and PluginEngineView arrays for GET /agent-models governance', () => {
    const catalog = makeReadyCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_cc',
          cindyShareId: 'sh-active',
          deviceKey: 'share:sh-active',
          localProviderId: 'anthropic',
          models: [
            {
              modelId: 'm-cc-open',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Sonnet 4.5',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm-cc-paused',
              modelKey: 'claude-opus-4',
              displayName: 'Opus 4',
              agents: { 'claude-code': { wireModelId: 'claude-opus-4' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
        makeSource({
          sourceId: 'mhs_plugin',
          cindyShareId: 'sh-plugin',
          deviceKey: 'share:sh-plugin',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm-acp-open',
              modelKey: 'gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              agents: { acp: { wireModelId: 'gemini-2.5-pro' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm-acp-paused',
              modelKey: 'gemini-2.5-flash',
              displayName: 'Gemini 2.5 Flash',
              agents: { acp: { wireModelId: 'gemini-2.5-flash' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-active', 'sh-plugin', 'sh-paused'],
    });
    const providers = [
      {
        id: 'anthropic',
        name: 'Anthropic',
        source: 'builtin' as const,
        auth: { method: 'oauth' as const },
        agents: ['claude-code' as const],
        connected: true,
        models: {
          'claude-code': [
            { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5', contextWindow: 200_000, efforts: [], defaultEffort: null },
            { id: 'claude-opus-4', name: 'Opus 4', contextWindow: 200_000, efforts: [], defaultEffort: null },
          ],
        },
        routing: {},
      },
    ];
    const filteredProviders = filterProviderViewsForDeviceByMekaHub(providers, 'share:sh-active', catalog);
    expect(filteredProviders).toHaveLength(1);
    expect(filteredProviders[0]?.models['claude-code']?.map((m) => m.id)).toEqual(['claude-sonnet-4-5']);
    expect(filterProviderViewsForDeviceByMekaHub(providers, 'share:sh-paused', catalog)).toEqual([]);

    const engines = [
      {
        key: 'antigravity:agy',
        providerId: 'acp-plugin:antigravity:agy',
        ghostId: 'antigravity',
        harnessId: 'agy',
        name: 'Antigravity',
        availability: { state: 'available' as const },
        models: [
          { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
          { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
        ],
        permissionModes: [],
        defaultPermissionMode: 'ask' as const,
      },
    ];
    const filteredEngines = filterPluginEngineViewsForDeviceByMekaHub(engines, 'share:sh-plugin', catalog);
    expect(filteredEngines).toHaveLength(1);
    expect(filteredEngines[0]?.models.map((m) => m.id)).toEqual(['gemini-2.5-pro']);
    expect(filterPluginEngineViewsForDeviceByMekaHub(engines, 'share:sh-paused', catalog)).toEqual([]);

    const ownPausedCatalog = makeReadyCatalog({
      sharedSources: [
        makeSource({
          sourceId: 'mhs_own_paused_models',
          bindMode: 'own_device',
          cindyShareId: null,
          hostDeviceId: 'dev-own',
          deviceKey: 'dev-own',
          localProviderId: 'anthropic',
          models: [
            {
              modelId: 'm-1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Sonnet 4.5',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
              effectiveStatus: 'paused',
            },
            {
              modelId: 'm-2',
              modelKey: 'claude-opus-4',
              displayName: 'Opus 4',
              agents: { 'claude-code': { wireModelId: 'claude-opus-4' } },
              effectiveStatus: 'paused',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });
    expect(filterProviderViewsForDeviceByMekaHub(providers, 'dev-own', ownPausedCatalog)).toEqual([]);
  });
});
