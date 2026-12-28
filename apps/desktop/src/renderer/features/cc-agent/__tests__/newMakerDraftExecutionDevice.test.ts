import { describe, expect, it } from 'vitest';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../../shared/mekaProviderHub';
import {
  isDraftSelectionOwnedByMekaHub,
  resolveDraftAgentDeviceBannerMode,
  resolveDraftExecutionDevice,
} from '../newMakerDraftExecutionDevice';

function makeSource(
  overrides: Partial<MekaProviderHubSharedSource> = {},
): MekaProviderHubSharedSource {
  return {
    sourceId: 'src-1',
    ownerPersonId: 1,
    ownerName: 'Alice',
    hostDeviceId: 'dev-oregon',
    hostDeviceName: 'Oregon',
    localProviderId: 'openai-subscription',
    providerName: 'OpenAI',
    providerKind: 'subscription',
    cindyShareId: null,
    deviceKey: 'dev-oregon',
    bindMode: 'own_device',
    membershipState: 'self_account',
    hostOnline: true,
    sourceStatus: 'open',
    models: [
      {
        modelId: 'gpt-6.2-sol',
        modelKey: 'gpt-6.2-sol',
        displayName: 'GPT-6.2-Sol',
        effectiveStatus: 'open',
        agents: {
          codex: { wireModelId: 'gpt-6.2-sol' },
          pi: { wireModelId: 'gpt-6.2-sol' },
        },
      },
    ],
    ...overrides,
  };
}

describe('newMakerDraftExecutionDevice', () => {
  it('resolves unified execution device across builtin and plugin engine drafts', () => {
    expect(
      resolveDraftExecutionDevice({
        effectiveBuiltinAgentDeviceId: 'dev-studio',
        controlledPluginEnginesAllowed: false,
        dlPluginEngineDeviceId: null,
        activePluginEngineDeviceId: null,
        rememberedPluginEngineDeviceId: null,
        hasActivePluginEngine: false,
        unresolvedDraftPluginEngine: false,
      }),
    ).toEqual({
      effectivePluginEngineDeviceId: null,
      effectiveExecutionDeviceId: 'dev-studio',
      isRemoteExecutionDraft: true,
      isPluginEngineExecution: false,
    });

    expect(
      resolveDraftExecutionDevice({
        effectiveBuiltinAgentDeviceId: null,
        controlledPluginEnginesAllowed: false,
        dlPluginEngineDeviceId: null,
        activePluginEngineDeviceId: 'dev-oregon',
        rememberedPluginEngineDeviceId: 'dev-oregon',
        hasActivePluginEngine: true,
        unresolvedDraftPluginEngine: false,
      }),
    ).toEqual({
      effectivePluginEngineDeviceId: 'dev-oregon',
      effectiveExecutionDeviceId: 'dev-oregon',
      isRemoteExecutionDraft: true,
      isPluginEngineExecution: true,
    });

    expect(
      resolveDraftExecutionDevice({
        effectiveBuiltinAgentDeviceId: null,
        controlledPluginEnginesAllowed: false,
        dlPluginEngineDeviceId: null,
        activePluginEngineDeviceId: null,
        rememberedPluginEngineDeviceId: 'share:s-agy',
        hasActivePluginEngine: false,
        unresolvedDraftPluginEngine: true,
      }),
    ).toEqual({
      effectivePluginEngineDeviceId: 'share:s-agy',
      effectiveExecutionDeviceId: 'share:s-agy',
      isRemoteExecutionDraft: true,
      isPluginEngineExecution: true,
    });

    expect(
      resolveDraftExecutionDevice({
        effectiveBuiltinAgentDeviceId: 'dev-stale',
        controlledPluginEnginesAllowed: true,
        dlPluginEngineDeviceId: 'dev-controlled-agy',
        activePluginEngineDeviceId: null,
        rememberedPluginEngineDeviceId: null,
        hasActivePluginEngine: true,
        unresolvedDraftPluginEngine: false,
      }),
    ).toEqual({
      effectivePluginEngineDeviceId: 'dev-controlled-agy',
      effectiveExecutionDeviceId: 'dev-controlled-agy',
      isRemoteExecutionDraft: true,
      isPluginEngineExecution: true,
    });
  });

  it('detects Cindy Meka Hub ownership consistently for builtin and ACP across own_device and share sources', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      sharedSources: [
        makeSource({
          sourceId: 'src-own-openai',
          bindMode: 'own_device',
          hostDeviceId: 'dev-oregon',
          deviceKey: 'dev-oregon',
          localProviderId: 'openai-subscription',
          providerKind: 'subscription',
        }),
        makeSource({
          sourceId: 'src-own-agy',
          bindMode: 'own_device',
          hostDeviceId: 'dev-oregon',
          deviceKey: 'dev-oregon',
          localProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'gemini-3-pro',
              modelKey: 'gemini-3-pro',
              displayName: 'Gemini Neon',
              effectiveStatus: 'open',
              agents: { acp: { wireModelId: 'gemini-3-pro' } },
            },
          ],
        }),
        makeSource({
          sourceId: 'src-share-agy',
          bindMode: 'share',
          cindyShareId: 'sh-agy',
          deviceKey: 'share:sh-agy',
          membershipState: 'synced',
          localProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
          providerKind: 'plugin',
        }),
      ],
      managedShareIds: ['sh-agy'],
    };

    expect(
      isDraftSelectionOwnedByMekaHub({
        catalog,
        origin: null,
        isPluginEngineExecution: false,
        effectiveExecutionDeviceId: 'dev-oregon',
        pluginEngineProviderId: null,
        pluginEngineModelId: null,
        builtinProviderId: 'openai-subscription',
        builtinModelId: 'gpt-6.2-sol',
        hasActivePluginModel: false,
        hasActiveModelGroup: false,
      }),
    ).toBe(true);

    expect(
      isDraftSelectionOwnedByMekaHub({
        catalog,
        origin: null,
        isPluginEngineExecution: true,
        effectiveExecutionDeviceId: 'dev-oregon',
        pluginEngineProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        pluginEngineModelId: 'gemini-3-pro',
        builtinProviderId: null,
        builtinModelId: null,
        hasActivePluginModel: false,
        hasActiveModelGroup: false,
      }),
    ).toBe(true);

    expect(
      isDraftSelectionOwnedByMekaHub({
        catalog,
        origin: null,
        isPluginEngineExecution: true,
        effectiveExecutionDeviceId: 'share:sh-agy',
        pluginEngineProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        pluginEngineModelId: 'gemini-3-pro',
        builtinProviderId: null,
        builtinModelId: null,
        hasActivePluginModel: false,
        hasActiveModelGroup: false,
      }),
    ).toBe(true);

    expect(
      isDraftSelectionOwnedByMekaHub({
        catalog,
        origin: null,
        isPluginEngineExecution: true,
        effectiveExecutionDeviceId: 'dev-private',
        pluginEngineProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        pluginEngineModelId: 'gemini-3-pro',
        builtinProviderId: null,
        builtinModelId: null,
        hasActivePluginModel: false,
        hasActiveModelGroup: false,
      }),
    ).toBe(false);
  });

  it('hides banner for Cindy Meka and selects elsewhere-workspace banner for MCPR, PSB, and Device Link', () => {
    expect(
      resolveDraftAgentDeviceBannerMode({
        activeSourceRouteName: null,
        isRemoteExecutionDraft: true,
        activeDraftOwnedByMekaHub: true,
        isDeviceLinkDraft: false,
        isRemoteProjectDraft: false,
        isPsbChannelSelected: false,
        isPsbDraft: false,
      }),
    ).toBe('none');

    expect(
      resolveDraftAgentDeviceBannerMode({
        activeSourceRouteName: null,
        isRemoteExecutionDraft: true,
        activeDraftOwnedByMekaHub: false,
        isDeviceLinkDraft: false,
        isRemoteProjectDraft: false,
        isPsbChannelSelected: false,
        isPsbDraft: false,
      }),
    ).toBe('local-workspace');

    expect(
      resolveDraftAgentDeviceBannerMode({
        activeSourceRouteName: null,
        isRemoteExecutionDraft: true,
        activeDraftOwnedByMekaHub: false,
        isDeviceLinkDraft: false,
        isRemoteProjectDraft: true,
        isPsbChannelSelected: false,
        isPsbDraft: false,
      }),
    ).toBe('elsewhere-workspace');

    expect(
      resolveDraftAgentDeviceBannerMode({
        activeSourceRouteName: null,
        isRemoteExecutionDraft: true,
        activeDraftOwnedByMekaHub: false,
        isDeviceLinkDraft: false,
        isRemoteProjectDraft: false,
        isPsbChannelSelected: true,
        isPsbDraft: true,
      }),
    ).toBe('elsewhere-workspace');

    expect(
      resolveDraftAgentDeviceBannerMode({
        activeSourceRouteName: 'Smart Group',
        isRemoteExecutionDraft: true,
        activeDraftOwnedByMekaHub: true,
        isDeviceLinkDraft: false,
        isRemoteProjectDraft: false,
        isPsbChannelSelected: false,
        isPsbDraft: false,
      }),
    ).toBe('source-route');
  });
});
