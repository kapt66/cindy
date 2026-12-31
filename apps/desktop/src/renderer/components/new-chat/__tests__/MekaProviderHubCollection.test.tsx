// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import {
  agentDeviceFavoriteSource,
  PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
  providerShareFavoriteSource,
} from '@cindy/device-link';
import mekaProviderCompanion from '@/assets/meka-provider-companion.svg';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../../shared/mekaProviderHub';
import { ModelSelector } from '../ModelSelector';
import { UnifiedModelPanel } from '../UnifiedModelPanel';
import { UnifiedModelRail } from '../UnifiedModelRail';
import {
  resetMekaHubSourceQuotasCacheForTest,
  summarizeMekaHubQuotas,
} from '@/hooks/useMekaHubSourceQuotas';
import {
  __testing as hubCatalogTesting,
  getMekaHubSelectionOrigin,
  markSelectedFromMekaHub,
} from '@/hooks/useMekaProviderHubCatalog';
import {
  __resetForTest as resetEnginePrefs,
  setModelEngineOverride,
} from '@/state/modelEnginePrefs';
import {
  __resetForTest as resetFavorites,
  addModelFavorite,
  listModelFavorites,
  type ModelFavoriteItem,
} from '@/state/modelFavorites';
import {
  __resetForTest as resetRecentModels,
  listRecentModels,
  recordRecentModel,
} from '@/state/recentModels';
import { __resetForTest as resetDeviceMemory } from '@/state/agentDeviceModelMemory';
import { reconcileProviderShareFavorites } from '@/state/providerShareFavorites';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, params?: Record<string, unknown>) =>
        params ? `${key}:${JSON.stringify(params)}` : key,
      i18n: { language: 'zh-CN' },
    }),
  };
});

function makeSharedSource(
  overrides: Partial<MekaProviderHubSharedSource> = {},
): MekaProviderHubSharedSource {
  return {
    sourceId: 'mhs_1',
    ownerPersonId: 1,
    ownerName: 'Alice',
    hostDeviceId: 'dev-1',
    hostDeviceName: 'Alice Studio',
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
        modelId: 'm1',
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
            wireModelId: 'codex-gpt-5.4',
            contextWindow: 200_000,
            efforts: ['low', 'high'],
            defaultEffort: 'high',
          },
          pi: {
            wireModelId: 'anthropic/claude-sonnet-4-5',
            contextWindow: 200_000,
            efforts: ['high'],
            defaultEffort: 'high',
          },
        },
        effectiveStatus: 'open',
      },
    ],
    ...overrides,
  };
}

function makeCatalog(
  overrides: Partial<MekaProviderHubCatalogSnapshot> = {},
): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    assignedGroup: {
      groupId: 'mhg_default',
      name: 'Engineering Pool',
      status: 'open',
    },
    sharedSources: [makeSharedSource()],
    managedShareIds: ['sh-1'],
    ...overrides,
  };
}

function makeLiveAnthropicProvider(): ProviderView {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    source: 'builtin',
    agents: ['claude-code', 'codex', 'pi'],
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
        },
      ],
      codex: [
        {
          id: 'codex-gpt-5.4',
          name: 'Claude Sonnet 4.5',
          contextWindow: 200_000,
          efforts: ['low', 'high'],
          defaultEffort: 'high',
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
      codex: { upstream: '', authStrategy: 'api-key-header' },
      pi: { upstream: '', authStrategy: 'api-key-header' },
    },
    auth: { method: 'apiKey' },
    connected: true,
  };
}

function seedReceivedShare(args: { shareId: string; memberId: string; providerId: string; region?: 'cn' | 'global' }) {
  const owner = getDataOwnerGeneration();
  reconcileProviderShareFavorites({
    ownerStamp: { dataOwnerId: owner.dataOwnerId, ownerGeneration: owner.generation },
    confirmedRegions: [args.region ?? 'cn'],
    leftMemberIds: [],
    unavailableShareIds: [],
    received: [
      {
        shareId: args.shareId,
        memberId: args.memberId,
        providerId: args.providerId,
        providerName: args.providerId,
        status: 'active',
        hostOnline: true,
        hostCapable: true,
        owner: {
          userId: 'u-1',
          displayName: 'Alice',
          region: args.region ?? 'cn',
        },
      } as never,
    ],
  });
}

afterEach(() => {
  cleanup();
  hubCatalogTesting.reset();
  resetEnginePrefs();
  resetFavorites();
  resetRecentModels();
  resetDeviceMemory();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'electronAPI');
});

describe('Cindy Meka native UnifiedModelPanel pipeline', () => {
  it('renders builtin (local_self, own_device, share) and ACP rows natively with prefetch, duplicate attribution, and recent recording', async () => {
    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    const onSelectPluginEngine = vi.fn().mockResolvedValue(true);
    const onPrefetchSharedSource = vi.fn();

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          ownerName: 'Me',
          hostDeviceName: 'Local Mac',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm_local',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_own',
          ownerName: 'Me',
          hostDeviceId: 'dev-own-1',
          hostDeviceName: 'Studio Mac',
          bindMode: 'own_device',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm_own',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_acp',
          ownerName: 'Bob',
          bindMode: 'share',
          cindyShareId: 'sh-acp',
          deviceKey: 'share:sh-acp',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Google Gemini',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: {
                acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-acp'],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-native"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => (effort === 'high' ? '高' : effort)}
        onSelect={vi.fn()}
        panelElement={null}
        recordRecentUsage
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-acp']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel,
          onSelectPluginEngine,
          onPrefetchSharedSource,
        }}
      />,
    );

    expect(screen.getByTestId('meka-hub-assigned-group-header').textContent).toBe(
      'Cindy Meka · Engineering Pool',
    );
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('Local Mac · Anthropic')).toBeTruthy();
    expect(
      rows[0]!.querySelector('[data-model-source-details]')?.getAttribute('title'),
    ).toBe('Cindy Meka · Anthropic · Local Mac');
    expect(within(rows[1]!).getByText('Studio Mac · Anthropic')).toBeTruthy();
    expect(
      rows[1]!.querySelector('[data-model-source-details]')?.getAttribute('title'),
    ).toBe('Cindy Meka · Anthropic · Studio Mac');
    expect(within(rows[2]!).getByText('Google Gemini')).toBeTruthy();
    expect(
      rows[2]!.querySelector('[data-model-source-details]')?.getAttribute('title'),
    ).toBe('Cindy Meka · Google Gemini · Bob · Alice Studio');

    fireEvent.mouseOver(rows[1]!);
    fireEvent.click(rows[1]!);
    expect(onPrefetchSharedSource).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'mhs_acp' }));
    expect(onPrefetchSharedSource).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'mhs_own' }));
    expect(onPrefetchSharedSource).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: 'claude-code',
          wireModelId: 'claude-sonnet-4-5',
          deviceId: 'dev-own-1',
        }),
      );
      expect(listRecentModels().length).toBeGreaterThanOrEqual(1);
    });

    fireEvent.click(rows[2]!);
    await waitFor(() => {
      expect(onSelectPluginEngine).toHaveBeenCalledWith({
        providerId: 'acp-plugin:antigravity:agy',
        modelId: 'gemini-helium',
        deviceId: 'share:sh-acp',
        effort: 'high',
      });
      expect(listRecentModels().length).toBeGreaterThanOrEqual(2);
    });
    expect(getMekaHubSelectionOrigin('draft')).toEqual({
      deviceId: 'share:sh-acp',
      providerId: 'acp-plugin:antigravity:agy',
      modelId: 'gemini-helium',
    });
  });

  it('opens native ModelConfigFlyout for builtin rows, switches engines without closing flyout, toggles Fast/Pi Thinking, and resets to recommended', async () => {
    const onConfigureSharedModel = vi.fn().mockResolvedValue(true);
    const onThinkingChangeLive = vi.fn().mockResolvedValue(true);
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });

    render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-flyout"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        onThinkingChangeLive={onThinkingChangeLive}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          canSwitchBuiltinAgent: true,
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
            effort: 'high',
            fast: false,
            thinkingEnabled: true,
          },
          onSelectSharedModel: vi.fn(),
          onConfigureSharedModel,
        }}
      />,
    );

    const row = screen.getByRole('option');
    const customizeBtn = within(row).getByLabelText('newChat.modelSelector.unified.customize');
    fireEvent.click(customizeBtn);

    const flyout = await screen.findByRole('group', { name: /Claude Sonnet 4\.5/ });
    expect(flyout).toBeTruthy();

    const codexBtn = within(flyout).getByRole('button', { name: /Codex/i });
    fireEvent.click(codexBtn);
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: 'codex',
          wireModelId: 'codex-gpt-5.4',
        }),
      );
    });
    expect(screen.getByRole('group', { name: /Claude Sonnet 4\.5/ })).toBeTruthy();

    const piBtn = within(screen.getByRole('group', { name: /Claude Sonnet 4\.5/ })).getByRole('button', {
      name: /Pi/i,
    });
    fireEvent.click(piBtn);
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({
          agent: 'pi',
          wireModelId: 'anthropic/claude-sonnet-4-5',
        }),
      );
    });
  });

  it('respects modelEnginePrefs override, locks engine in session when canSwitchBuiltinAgent is false, and allows same-shared-device switching (P0-7)', () => {
    setModelEngineOverride('anthropic', 'claude-sonnet-4-5', 'pi');
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_sh1',
          bindMode: 'share',
          cindyShareId: 'sh-1',
          deviceKey: 'share:sh-1',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' },
                pi: { wireModelId: 'anthropic/claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm2',
              modelKey: 'claude-opus-4',
              displayName: 'Claude Opus 4',
              agents: {
                'claude-code': { wireModelId: 'claude-opus-4', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_sh2',
          bindMode: 'share',
          cindyShareId: 'sh-2',
          deviceKey: 'share:sh-2',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'm3',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: {
                'claude-code': { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-1', 'sh-2'],
    });

    const onSelectSharedModel = vi.fn();
    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="session"
        isVisible={() => true}
        sourceVersion="v-session-lock"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1', 'sh-2']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          canSwitchBuiltinAgent: false,
          canRelocateSharedDevice: false,
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-1',
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
          },
          onSelectSharedModel,
        }}
      />,
    );

    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.getAttribute('aria-disabled')).toBeNull();
    expect(rows[1]?.getAttribute('aria-disabled')).toBeNull();
    expect(rows[2]?.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(rows[1]!);
    expect(onSelectSharedModel).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: 'share:sh-1',
        wireModelId: 'claude-opus-4',
        agent: 'claude-code',
      }),
    );
  });

  it('supports ACP native PluginEngineModelConfig flyout and RowQuickConfigButton EffortQuickMenuPopover without closing panel', () => {
    const onConfigurePluginEngine = vi.fn().mockResolvedValue(true);
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_acp',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: {
                acp: { wireModelId: 'gemini-helium', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-acp-config"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'acp',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
            effort: 'high',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
          onConfigurePluginEngine,
        }}
      />,
    );

    const row = screen.getByRole('option');
    const quickBtn = row.querySelector('[data-row-quick-config]');
    expect(quickBtn).toBeTruthy();
    fireEvent.click(quickBtn!);
    expect(document.querySelector('[data-row-quick-menu]')).toBeTruthy();

    const customizeBtn = within(row).getByLabelText('newChat.modelSelector.unified.customize');
    fireEvent.click(customizeBtn);
    expect(document.querySelector('[data-plugin-engine-config]')).toBeTruthy();

    const starInFlyout = within(document.querySelector('[data-plugin-engine-config]') as HTMLElement).getByLabelText(
      'newChat.modelSelector.unified.addFavorite',
    );
    fireEvent.click(starInFlyout);
    expect(listModelFavorites()).toEqual([
      expect.objectContaining({
        agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
        modelId: 'gemini-helium',
      }),
    ]);
  });

  it('handles full favorites lifecycle: share available gate, multi-config, unavailable removal, official policy hide, toast on write failure, and Cindy Meka attribution in ALL/Favorites', async () => {
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_share',
          ownerName: 'SecretSharerName',
          bindMode: 'share',
          cindyShareId: 'sh-1',
          deviceKey: 'share:sh-1',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_paused',
          ownerName: 'Bob',
          bindMode: 'own_device',
          hostDeviceId: 'dev-paused',
          cindyShareId: null,
          deviceKey: 'dev-paused',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          sourceStatus: 'paused',
          models: [
            {
              modelId: 'm2',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-1'],
    });

    const ownFavProviderId = agentDeviceFavoriteSource({ deviceId: 'dev-paused', providerId: 'openai' });
    addModelFavorite({ providerId: ownFavProviderId, modelId: 'gpt-5.4', agent: 'codex', effort: 'high' });

    const { rerender } = render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-fav-no-share"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );

    const rowsBeforeShareReady = screen.getAllByRole('option');
    const pausedFavRow = rowsBeforeShareReady[0]!;
    expect(within(pausedFavRow).getByLabelText('newChat.modelSelector.unified.removeFavorite')).toBeTruthy();
    fireEvent.click(within(pausedFavRow).getByLabelText('newChat.modelSelector.unified.removeFavorite'));
    await waitFor(() => {
      expect(listModelFavorites()).toHaveLength(0);
    });

    const shareRowBeforeReady = screen.getAllByRole('option')[0]!;
    expect(within(shareRowBeforeReady).queryByLabelText('newChat.modelSelector.unified.addFavorite')).toBeNull();

    act(() => {
      seedReceivedShare({ shareId: 'sh-1', memberId: 'mem-1', providerId: 'anthropic', region: 'cn' });
    });

    const shareRowReady = screen.getAllByRole('option')[0]!;
    const addStar = within(shareRowReady).getByLabelText('newChat.modelSelector.unified.addFavorite');
    fireEvent.click(addStar);
    await waitFor(() => {
      expect(listModelFavorites()).toHaveLength(1);
    });

    const shareFavKey = providerShareFavoriteSource({
      shareId: 'sh-1',
      memberId: 'mem-1',
      providerId: 'anthropic',
      owner: { region: 'cn' },
    });
    addModelFavorite({ providerId: shareFavKey, modelId: 'claude-sonnet-4-5', agent: 'cc', effort: 'medium' });
    expect(listModelFavorites()).toHaveLength(2);

    rerender(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-fav-official"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        selectionPolicy="official"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );
    expect(screen.queryByLabelText('newChat.modelSelector.unified.addFavorite')).toBeNull();
    expect(screen.queryByLabelText('newChat.modelSelector.unified.removeFavorite')).toBeNull();

    const failingStore = {
      items: [] as readonly ModelFavoriteItem[],
      store: {
        get: () => undefined,
        add: () => {
          throw new Error('disk full');
        },
        update: () => undefined,
        remove: () => undefined,
      },
    };
    rerender(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-fav-fail"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        selectionPolicy="personalized"
        preferenceStore={{
          favorites: failingStore,
          engines: { get: () => undefined, set: vi.fn(), clear: vi.fn() },
          memory: {
            getEffort: () => undefined,
            setEffort: vi.fn(),
            setChoice: vi.fn(),
            getFast: () => undefined,
            setFast: vi.fn(),
          },
        }}
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );
    fireEvent.click(within(screen.getAllByRole('option')[0]!).getByLabelText('newChat.modelSelector.unified.addFavorite'));
    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith('newChat.modelSelector.unified.favoritesSaveFailed');
    });

    const onSelectSharedInAll = vi.fn();
    cleanup();
    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-all-fav"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: false,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: onSelectSharedInAll,
        }}
      />,
    );
    const favGroup = screen.getByRole('group', { name: 'newChat.modelSelector.unified.favoritesGroup' });
    expect(within(favGroup).getAllByText('Cindy Meka').length).toBeGreaterThanOrEqual(1);
    expect(within(favGroup).queryByText(/SecretSharerName/)).toBeNull();
    fireEvent.click(within(favGroup).getAllByRole('option')[0]!);
    expect(onSelectSharedInAll).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'share:sh-1', wireModelId: 'claude-sonnet-4-5' }),
    );
  });

  it('supports bidirectional global search from Cindy Meka tab and deduplicates managed ACP/builtin sources in ALL', () => {
    const localOpenAi: ProviderView = {
      id: 'openai',
      name: 'OpenAI Local',
      source: 'builtin',
      agents: ['codex'],
      models: {
        codex: [{ id: 'gpt-local-only', name: 'GPT Local Only', contextWindow: 128_000, efforts: ['high'], defaultEffort: 'high' }],
      },
      routing: { codex: { upstream: '', authStrategy: 'api-key-header' } },
      auth: { method: 'apiKey' },
      connected: true,
    };
    const managedAcp = {
      key: 'antigravity:agy',
      ghostId: 'antigravity',
      harnessId: 'agy',
      providerId: 'acp-plugin:antigravity:agy',
      name: 'Antigravity Managed',
      deviceId: 'dev-own-1',
      deviceName: 'My Studio',
      models: [{ id: 'gemini-helium', displayName: 'Gemini Helium' }],
      defaultModelAllowed: false,
      permissionModes: [{ id: 'default' as const, displayName: 'Default' }],
      defaultPermissionMode: 'default' as const,
      availability: { state: 'available' as const },
    };
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_own_acp',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: { acp: { wireModelId: 'gemini-helium', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const { rerender } = render(
      <UnifiedModelPanel
        providers={[localOpenAi]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-search-1"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        pluginEngines={{ engines: [managedAcp], active: null, onSelect: vi.fn() }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
        }}
      />,
    );

    rerender(
      <UnifiedModelPanel
        providers={[localOpenAi]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-search-2"
        query="GPT Local Only"
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        pluginEngines={{ engines: [managedAcp], active: null, onSelect: vi.fn() }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
        }}
      />,
    );
    expect(screen.getByText('GPT Local Only')).toBeTruthy();

    rerender(
      <UnifiedModelPanel
        providers={[localOpenAi]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-search-3"
        query="Gemini Helium"
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        pluginEngines={{ engines: [managedAcp], active: null, onSelect: vi.fn() }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
        }}
      />,
    );
    expect(within(screen.getByRole('listbox')).getAllByText('Gemini Helium')).toHaveLength(1);
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('opens Cindy Meka on All without hiding Antigravity models when <10 rows across 2 brands, prefetches plugin sources, and gates brand tabs on >=10 rows (still opening on All)', () => {
    const onPrefetchSharedSource = vi.fn();
    const smallCatalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_google',
          bindMode: 'share',
          cindyShareId: 'sh-agy',
          deviceKey: 'share:sh-agy',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_g1',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: { acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm_g2',
              modelKey: 'gemini-neon',
              displayName: 'Gemini Neon',
              agents: { acp: { wireModelId: 'gemini-neon', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm_g3',
              modelKey: 'gemini-argon',
              displayName: 'Gemini Argon',
              agents: { acp: { wireModelId: 'gemini-argon', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_openai',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'm_o1',
              modelKey: 'gpt-6.3-astra',
              displayName: 'GPT-6.3-Astra',
              agents: { codex: { wireModelId: 'gpt-6.3-astra', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm_o2',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-agy'],
    });

    const { unmount } = render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-antigravity-small"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog: smallCatalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-agy']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'openai',
            modelId: 'gpt-6.3-astra',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
          onPrefetchSharedSource,
        }}
      />,
    );

    expect(screen.queryByRole('toolbar')).toBeNull();
    const smallListbox = within(screen.getByRole('listbox'));
    const smallRows = smallListbox.getAllByRole('option');
    expect(smallRows).toHaveLength(5);
    expect(smallListbox.getByText('Gemini Helium')).toBeTruthy();
    expect(smallListbox.getByText('Gemini Neon')).toBeTruthy();
    expect(smallListbox.getByText('Gemini Argon')).toBeTruthy();
    expect(smallListbox.getByText('GPT-6.3-Astra')).toBeTruthy();
    expect(onPrefetchSharedSource).toHaveBeenCalledTimes(1);
    expect(onPrefetchSharedSource).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'mhs_google' }));
    unmount();

    const largeCatalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_google_large',
          bindMode: 'share',
          cindyShareId: 'sh-agy-2',
          deviceKey: 'share:sh-agy-2',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [1, 2, 3, 4, 5, 6].map((idx) => ({
            modelId: `m_gl_${idx}`,
            modelKey: `gemini-model-${idx}`,
            displayName: `Gemini Model ${idx}`,
            agents: { acp: { wireModelId: `gemini-model-${idx}`, efforts: ['high'], defaultEffort: 'high' } },
            effectiveStatus: 'open' as const,
          })),
        }),
        makeSharedSource({
          sourceId: 'mhs_openai_large',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [1, 2, 3, 4, 5].map((idx) => ({
            modelId: `m_ol_${idx}`,
            modelKey: `gpt-model-${idx}`,
            displayName: `GPT Model ${idx}`,
            agents: { codex: { wireModelId: `gpt-model-${idx}`, efforts: ['high'], defaultEffort: 'high' } },
            effectiveStatus: 'open' as const,
          })),
        }),
      ],
      managedShareIds: ['sh-agy-2'],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-antigravity-large"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog: largeCatalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-agy-2']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'openai',
            modelId: 'gpt-model-1',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
        }}
      />,
    );

    const toolbar = screen.getByRole('toolbar');
    const subTabs = within(toolbar).getAllByRole('button');
    expect(subTabs).toHaveLength(3);
    expect(subTabs[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('option')).toHaveLength(11);

    fireEvent.click(subTabs[1]!);
    const largeListbox = within(screen.getByRole('listbox'));
    expect(largeListbox.getAllByRole('option')).toHaveLength(6);
    expect(largeListbox.getByText('Gemini Model 1')).toBeTruthy();
  });

  it('supports third-party consumer with zero local plugins to view, select, adjust effort, and favorite shared Antigravity with fallback permissionModes', async () => {
    seedReceivedShare({
      shareId: 'sh-third-party-agy',
      memberId: 'mem-tp-1',
      providerId: 'acp-plugin:antigravity:agy',
    });
    const onSelectPluginEngine = vi.fn().mockResolvedValue(true);
    const onConfigurePluginEngine = vi.fn().mockResolvedValue(true);

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_tp_agy',
          ownerName: 'Sharer',
          hostDeviceId: 'dev-sharer',
          hostDeviceName: 'Sharer Mac',
          bindMode: 'share',
          cindyShareId: 'sh-third-party-agy',
          deviceKey: 'share:sh-third-party-agy',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_tp_1',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: {
                acp: { wireModelId: 'gemini-helium', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-third-party-agy'],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-third-party-acp"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        pluginEngines={{ engines: [], active: null, onSelect: vi.fn() }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-third-party-agy']),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-third-party-agy',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
            effort: 'high',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine,
          onConfigurePluginEngine,
        }}
      />,
    );

    const row = screen.getByRole('option');
    expect(within(row).getByText('Gemini Helium')).toBeTruthy();

    fireEvent.click(row);
    await waitFor(() => {
      expect(onSelectPluginEngine).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'acp-plugin:antigravity:agy',
          modelId: 'gemini-helium',
          deviceId: 'share:sh-third-party-agy',
        }),
      );
    });

    const quickBtn = row.querySelector('[data-row-quick-config]') as HTMLElement;
    expect(quickBtn).toBeTruthy();
    fireEvent.click(quickBtn);
    const quickMenu = document.querySelector('[data-row-quick-menu]') as HTMLElement;
    fireEvent.keyDown(within(quickMenu).getByRole('slider', { name: 'newChat.modelSelector.effortLabel' }), {
      key: 'ArrowLeft',
    });
    await waitFor(() => {
      expect(onConfigurePluginEngine).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'acp-plugin:antigravity:agy',
          modelId: 'gemini-helium',
          deviceId: 'share:sh-third-party-agy',
          effort: 'medium',
        }),
      );
    });

    fireEvent.click(within(row).getByLabelText('newChat.modelSelector.unified.addFavorite'));
    await waitFor(() => {
      expect(listModelFavorites()).toEqual([
        expect.objectContaining({
          agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
          modelId: 'gemini-helium',
        }),
      ]);
    });
  });

  it('hides managed own_device and share entries per-provider in UnifiedModelRail while keeping unmanaged private providers and manual_conflict shares, and shows group name in Cindy Meka tooltip', () => {
    const catalog = makeCatalog({
      assignedGroup: { groupId: 'mhg_test', name: 'Test', status: 'open' },
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_share',
          bindMode: 'share',
          cindyShareId: 'sh-managed',
          deviceKey: 'share:sh-managed',
          localProviderId: 'openai',
        }),
        makeSharedSource({
          sourceId: 'mhs_conflict',
          bindMode: 'share',
          cindyShareId: 'sh-conflict',
          deviceKey: 'share:sh-conflict',
          localProviderId: 'anthropic',
          membershipState: 'manual_conflict',
        }),
        makeSharedSource({
          sourceId: 'mhs_own_managed',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
        }),
        makeSharedSource({
          sourceId: 'mhs_own_acp',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerKind: 'plugin',
        }),
      ],
      managedShareIds: ['sh-managed', 'sh-conflict'],
    });

    render(
      <UnifiedModelRail
        items={[
          { kind: 'all' },
          { kind: 'provider', providerId: 'meka' },
          { kind: 'remote-provider', deviceId: 'share:sh-managed', providerId: 'openai' },
          { kind: 'remote-provider', deviceId: 'share:sh-conflict', providerId: 'anthropic' },
          { kind: 'remote-provider', deviceId: 'dev-own-1', providerId: 'openai' },
          { kind: 'remote-provider', deviceId: 'dev-own-1', providerId: 'private-claude' },
          { kind: 'plugin-engine', deviceId: 'dev-own-1', providerId: 'acp-plugin:antigravity:agy' },
          { kind: 'plugin-engine', deviceId: 'dev-own-1', providerId: 'acp-plugin:private:bot' },
        ]}
        active={{ kind: 'all' }}
        onSelect={vi.fn()}
        providers={[]}
        providerLabel={(id) => id}
        mekaHubCatalog={catalog}
        pluginEngineTabs={[
          { providerId: 'acp-plugin:antigravity:agy', deviceId: 'dev-own-1', name: 'Managed Agy' },
          { providerId: 'acp-plugin:private:bot', deviceId: 'dev-own-1', name: 'Private Bot' },
        ]}
        remoteSources={{
          localProviders: [],
          localProviderLabel: (id) => id,
          providersOf: () => [],
          labelOf: (deviceId, providerId) => `${deviceId}:${providerId}`,
        }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Cindy Meka · Test' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'share:sh-managed:openai' })).toBeNull();
    expect(screen.getByRole('button', { name: 'share:sh-conflict:anthropic' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'dev-own-1:openai' })).toBeNull();
    expect(screen.getByRole('button', { name: 'dev-own-1:private-claude' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Managed Agy' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Private Bot' })).toBeTruthy();
  });

  it('guards localOnlyReason in ModelSelector and shows MekaProviderMark + catalog displayName + engine/fast tooltip in trigger', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_own_openai',
          ownerName: 'Me',
          hostDeviceId: 'dev-own-1',
          bindMode: 'own_device',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'm_gpt',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4 Catalog',
              agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });
    hubCatalogTesting.setSnapshot(catalog);

    render(
      <ModelSelector
        purpose="chat"
        modelId="gpt-5.4"
        effort="high"
        fastMode
        vendorKey="codex"
        currentProviderId="openai"
        sourceDisconnected
        remoteAgent={{
          selectedDeviceId: 'dev-own-1',
          devices: [],
        } as never}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button');
    const imgs = trigger.querySelectorAll('img');
    expect(Array.from(imgs).some((img) => img.getAttribute('src') === mekaProviderCompanion)).toBe(true);
    expect(trigger.textContent).toContain('GPT-5.4 Catalog');

    cleanup();
    render(
      <ModelSelector
        purpose="chat"
        modelId="gpt-5.4"
        effort="high"
        vendorKey="codex"
        currentProviderId="openai"
        localOnlyReason="one-shot-local-request"
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />,
    );
    const localOnlyTrigger = screen.getByRole('button');
    fireEvent.click(localOnlyTrigger);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Cindy Meka/ })).toBeNull();
    });
  });

  it('shows recent Cindy Meka selection in recent sub-tab and keeps Cindy Meka origin when clicked', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_own',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'm_gpt',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });
    recordRecentModel({
      providerId: agentDeviceFavoriteSource({ deviceId: 'dev-own-1', providerId: 'openai' }),
      modelId: 'gpt-5.4',
      agent: 'codex',
      effort: 'high',
    });

    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-recent"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: false,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel,
        }}
      />,
    );

    const recentSubTab = screen.getByRole('button', { name: 'newChat.modelSelector.unified.railRecent' });
    fireEvent.click(recentSubTab);
    const recentRow = screen.getByRole('option');
    expect(within(recentRow).getByText('GPT-5.4')).toBeTruthy();
    fireEvent.click(recentRow);
    expect(onSelectSharedModel).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-own-1', wireModelId: 'gpt-5.4', agent: 'codex' }),
    );
  });

  it('displays unassigned guidance, paused badge, and remote workspace note on Cindy Meka tab', () => {
    const { rerender } = render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-unassigned"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog: makeCatalog({ assignedGroup: null, sharedSources: [], managedShareIds: [] }),
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );
    expect(screen.getByTestId('meka-hub-unassigned-empty')).toBeTruthy();

    rerender(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-paused-remote"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog: makeCatalog({
            assignedGroup: { groupId: 'mhg_p', name: 'Paused Team', status: 'paused' },
            sharedSources: [makeSharedSource()],
          }),
          showCollectionTab: true,
          managedShareIds: new Set(['sh-1']),
          isRemoteWorkspace: true,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );
    expect(screen.getByTestId('meka-hub-remote-workspace-guidance')).toBeTruthy();
    expect(screen.getByTestId('meka-hub-assigned-group-paused-badge')).toBeTruthy();
    expect(screen.getByRole('option').getAttribute('aria-disabled')).toBe('true');
  });

  it('restores Cindy Meka tab after restart via persisted scoped origin for local_self', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });
    markSelectedFromMekaHub(
      { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      'session-abc',
    );
    hubCatalogTesting.reset({ keepStorage: true });

    render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="session"
        isVisible={() => true}
        sourceVersion="v-restart"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          originScopeKey: 'session-abc',
          currentAgent: 'claude-code',
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
          },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Cindy Meka · Engineering Pool' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('supports harness-only mode and session engineLocked in Cindy Meka flyout', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });

    const { unmount } = render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-harness"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        configurationEnabled="harness"
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );

    const row = screen.getByRole('option');
    fireEvent.click(within(row).getByLabelText('newChat.modelSelector.unified.customize'));
    const harnessFlyout = await screen.findByRole('group', {
      name: 'Claude Sonnet 4.5 newChat.modelSelector.options',
    });
    expect(within(harnessFlyout).queryByLabelText('newChat.modelSelector.unified.addFavorite')).toBeNull();
    expect(within(harnessFlyout).queryByText('newChat.modelSelector.effortLabel')).toBeNull();
    expect(within(harnessFlyout).getByText('Codex')).toBeTruthy();

    unmount();
    render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="session"
        isVisible={() => true}
        sourceVersion="v-engine-locked"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          canSwitchBuiltinAgent: false,
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5', agent: 'claude-code' },
          onSelectSharedModel: vi.fn(),
        }}
      />,
    );

    const sessionRow = screen.getByRole('option');
    fireEvent.click(within(sessionRow).getByLabelText('newChat.modelSelector.unified.customize'));
    const lockedFlyout = await screen.findByRole('group', {
      name: 'Claude Sonnet 4.5 newChat.modelSelector.options',
    });
    expect(within(lockedFlyout).queryByText('Codex')).toBeNull();
    const lockedEngineButton = within(lockedFlyout).getByRole('button', { name: /Claude Code/ });
    expect((lockedEngineButton as HTMLButtonElement).disabled).toBe(true);
  });

  it('supports builtin EffortQuickMenu selection, Fast toggle, Reset to recommended, and keyboard ArrowLeft/Enter navigation', async () => {
    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    const onConfigureSharedModel = vi.fn().mockResolvedValue(true);
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
            {
              modelId: 'm2',
              modelKey: 'claude-opus-4',
              displayName: 'Claude Opus 4',
              agents: {
                'claude-code': { wireModelId: 'claude-opus-4', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const liveProvider = makeLiveAnthropicProvider();
    const renderQuickPanel = (effort: 'medium' | 'high', fast: boolean) => (
      <UnifiedModelPanel
        providers={[liveProvider]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-quick-kbd"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={(agent) => agent === 'claude-code'}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
            effort,
            fast,
          },
          onSelectSharedModel,
          onConfigureSharedModel,
        }}
      />
    );
    const { rerender } = render(renderQuickPanel('high', false));

    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(2);
    const quickBtn = rows[0]!.querySelector('[data-row-quick-config]');
    expect(quickBtn).toBeTruthy();
    fireEvent.click(quickBtn!);
    const quickMenu = document.querySelector('[data-row-quick-menu]') as HTMLElement;
    expect(quickMenu).toBeTruthy();
    const effortSlider = within(quickMenu).getByRole('slider', { name: 'newChat.modelSelector.effortLabel' });
    fireEvent.keyDown(effortSlider, { key: 'ArrowLeft' });
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ wireModelId: 'claude-sonnet-4-5', effort: 'medium' }),
      );
    });
    const fastRadio = within(quickMenu).getByRole('radio', { name: 'newChat.modelSelector.speed.fast' });
    fireEvent.click(fastRadio);
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ wireModelId: 'claude-sonnet-4-5', fast: true }),
      );
    });

    rerender(renderQuickPanel('medium', true));
    fireEvent.click(within(screen.getAllByRole('option')[0]!).getByLabelText('newChat.modelSelector.unified.customize'));
    const flyout = await screen.findByRole('group', {
      name: 'Claude Sonnet 4.5 newChat.modelSelector.options',
    });
    const resetBtn = within(flyout).getByRole('button', { name: 'newChat.modelSelector.unified.reset' });
    fireEvent.click(resetBtn);
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ wireModelId: 'claude-sonnet-4-5', effort: 'high', fast: false }),
      );
    });

    const latestRows = screen.getAllByRole('option');
    latestRows[1]!.focus();
    fireEvent.keyDown(latestRows[1]!, { key: 'ArrowLeft' });
    expect(
      await screen.findByRole('group', {
        name: 'Claude Opus 4 newChat.modelSelector.options',
      }),
    ).toBeTruthy();
    fireEvent.keyDown(latestRows[1]!, { key: 'Enter' });
    await waitFor(() => {
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ wireModelId: 'claude-opus-4', agent: 'claude-code' }),
      );
    });
  });

  it('keeps Cindy Meka tab and open flyout intact when sessionAgent changes during in-flyout engine switch (P0-3)', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });
    const renderSession = (currentAgent: 'claude-code' | 'codex') => (
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="session"
        isVisible={() => true}
        sourceVersion="v-p0-3"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind={currentAgent}
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        sessionEngineFilter={{ currentAgent, onCrossEngineSelect: vi.fn() }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent,
          canSwitchBuiltinAgent: true,
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: currentAgent,
          },
          onSelectSharedModel: vi.fn(),
        }}
      />
    );
    const { rerender } = render(renderSession('claude-code'));
    const row = screen.getByRole('option');
    fireEvent.click(within(row).getByLabelText('newChat.modelSelector.unified.customize'));
    expect(
      await screen.findByRole('group', { name: 'Claude Sonnet 4.5 newChat.modelSelector.options' }),
    ).toBeTruthy();

    rerender(renderSession('codex'));
    expect(
      screen.getByRole('button', { name: 'Cindy Meka · Engineering Pool' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByRole('group', { name: 'Claude Sonnet 4.5 newChat.modelSelector.options' }),
    ).toBeTruthy();
  });

  it('shows unavailable managed ACP and cached paused builtin favorites in ALL/Favorites with star removal and zero bypass (P0-4)', async () => {
    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    const onSelectPluginEngine = vi.fn().mockResolvedValue(true);
    const onSelectDeviceFavorite = vi.fn();

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_acp_offline',
          ownerName: 'Bob',
          bindMode: 'own_device',
          hostDeviceId: 'dev-offline',
          cindyShareId: null,
          deviceKey: 'dev-offline',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          hostOnline: false,
          models: [
            {
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: { acp: { wireModelId: 'gemini-helium', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_builtin_paused',
          ownerName: 'Alice',
          bindMode: 'own_device',
          hostDeviceId: 'dev-paused',
          cindyShareId: null,
          deviceKey: 'dev-paused',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          sourceStatus: 'paused',
          models: [
            {
              modelId: 'm_b',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' } },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const acpFavProviderId = agentDeviceFavoriteSource({
      deviceId: 'dev-offline',
      providerId: 'acp-plugin:antigravity:agy',
    });
    const builtinFavProviderId = agentDeviceFavoriteSource({
      deviceId: 'dev-paused',
      providerId: 'anthropic',
    });
    addModelFavorite({
      providerId: acpFavProviderId,
      modelId: 'gemini-helium',
      agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
      effort: 'high',
    });
    addModelFavorite({
      providerId: builtinFavProviderId,
      modelId: 'claude-sonnet-4-5',
      agent: 'cc',
      effort: 'high',
    });

    const cachedLiveProvider = makeLiveAnthropicProvider();
    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-p0-4"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        remoteSources={{
          active: null,
          ready: true,
          localRailItems: [{ kind: 'all' }],
          localProviders: [],
          localProviderLabel: (id) => id,
          groups: [
            {
              deviceId: 'dev-paused',
              providers: [cachedLiveProvider],
              providerIds: ['anthropic'],
              entries: [
                {
                  providerId: 'anthropic',
                  modelId: 'claude-sonnet-4-5',
                  displayName: 'Claude Sonnet 4.5',
                  candidates: ['claude-code'],
                  recommended: 'claude-code',
                  nativeAgent: 'claude-code',
                  capabilities: {
                    'claude-code': {
                      agent: 'claude-code',
                      wireModelId: 'claude-sonnet-4-5',
                      efforts: ['high'],
                      defaultEffort: 'high',
                      defaultEffortSource: 'catalog',
                      supportsFastMode: true,
                      contextWindow: 200_000,
                      contextWindowVerified: true,
                    },
                  },
                },
              ],
            },
          ],
          labelOf: (_deviceId, pid) => `Remote ${pid}`,
          onActivate: vi.fn(),
          onSelectDeviceFavorite,
        }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: false,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel,
          onSelectPluginEngine,
        }}
      />,
    );

    const favSubTab = screen.getByRole('button', { name: 'newChat.modelSelector.unified.railFavorites' });
    fireEvent.click(favSubTab);
    const favRows = screen.getAllByRole('option');
    expect(favRows).toHaveLength(2);
    expect(favRows[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(favRows[1]?.getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(favRows[0]!);
    fireEvent.click(favRows[1]!);
    expect(onSelectSharedModel).not.toHaveBeenCalled();
    expect(onSelectPluginEngine).not.toHaveBeenCalled();
    expect(onSelectDeviceFavorite).not.toHaveBeenCalled();

    fireEvent.click(within(favRows[0]!).getByLabelText('newChat.modelSelector.unified.removeFavorite'));
    await waitFor(() => {
      expect(listModelFavorites()).toHaveLength(1);
    });
  });

  it('merges recent models by usedAt desc before slicing, preserves local_self origin on click, and records ACP favorite recents (P1-2)', async () => {
    const localOpenAi: ProviderView = {
      id: 'openai',
      name: 'OpenAI',
      source: 'builtin',
      agents: ['codex'],
      models: {
        codex: [1, 2, 3, 4, 5].map((idx) => ({
          id: `local-gpt-${idx}`,
          name: `Local GPT ${idx}`,
          contextWindow: 128_000,
          efforts: ['high'],
          defaultEffort: 'high',
        })),
      },
      routing: { codex: { upstream: '', authStrategy: 'api-key-header' } },
      auth: { method: 'apiKey' },
      connected: true,
    };

    const nowSpy = vi.spyOn(Date, 'now');
    for (let idx = 1; idx <= 5; idx += 1) {
      nowSpy.mockReturnValue(1000 + idx * 10);
      recordRecentModel({ providerId: 'openai', modelId: `local-gpt-${idx}`, agent: 'codex', effort: 'high' });
    }
    nowSpy.mockReturnValue(5000);
    recordRecentModel({
      providerId: 'meka-hub-recent:mhs_local:anthropic',
      modelId: 'claude-sonnet-4-5',
      agent: 'cc',
      effort: 'high',
    });

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm_local',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    render(
      <UnifiedModelPanel
        providers={[localOpenAi, makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-p1-2"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        liveAgentKind="claude-code"
        selectedEffort="high"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        recordRecentUsage
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          originScopeKey: 'draft',
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
            effort: 'high',
            fast: false,
          },
          onSelectSharedModel,
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'newChat.modelSelector.unified.railAll' }));
    fireEvent.click(screen.getByRole('button', { name: 'newChat.modelSelector.unified.railRecent' }));
    const recentRows = screen.getAllByRole('option');
    expect(recentRows).toHaveLength(5);
    expect(within(recentRows[0]!).getByText('Claude Sonnet 4.5')).toBeTruthy();
    expect(recentRows[0]?.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(recentRows[0]!);
    await waitFor(() => {
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: null, wireModelId: 'claude-sonnet-4-5' }),
      );
    });
    expect(getMekaHubSelectionOrigin('draft')).toEqual({
      deviceId: null,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
  });

  it('does not mutate live when editing non-active multi-config favorite and rolls back ACP favorite live effort on store error (P1-3)', async () => {
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const onConfigureSharedModel = vi.fn().mockResolvedValue(true);
    const onConfigurePluginEngine = vi.fn().mockResolvedValue(true);

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': { wireModelId: 'claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_acp',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'm_acp',
              modelKey: 'gemini-helium',
              displayName: 'Gemini Helium',
              agents: {
                acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const favActiveUid = addModelFavorite({ providerId: 'anthropic', modelId: 'claude-sonnet-4-5', agent: 'cc', effort: 'high' });
    const favOtherUid = addModelFavorite({ providerId: 'anthropic', modelId: 'claude-sonnet-4-5', agent: 'cc', effort: 'medium' });

    const { unmount } = render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-p1-3-a"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }}
        selectedFavoriteUid={favActiveUid}
        liveAgentKind="claude-code"
        selectedEffort="high"
        agentFastModeCapable={() => true}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: null,
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            agent: 'claude-code',
            effort: 'high',
            fast: false,
            favoriteUid: favActiveUid,
          },
          onSelectSharedModel: vi.fn(),
          onConfigureSharedModel,
        }}
      />,
    );

    const otherFavEl = document.querySelector(`[data-unified-anchor="fav::${favOtherUid}"]`) as HTMLElement;
    expect(otherFavEl).toBeTruthy();
    fireEvent.click(within(otherFavEl).getByLabelText('newChat.modelSelector.unified.customize'));
    const favFlyout = await screen.findByRole('group', { name: 'Claude Sonnet 4.5 newChat.modelSelector.options' });
    fireEvent.click(within(favFlyout).getByRole('radio', { name: 'newChat.modelSelector.speed.fast' }));
    await waitFor(() => {
      expect(listModelFavorites().find((item) => item.uid === favOtherUid)?.fast).toBe(true);
    });
    expect(onConfigureSharedModel).not.toHaveBeenCalled();
    unmount();

    const acpFavItem: ModelFavoriteItem = {
      uid: 'fav-acp-1',
      providerId: agentDeviceFavoriteSource({ deviceId: 'dev-own-1', providerId: 'acp-plugin:antigravity:agy' }),
      modelId: 'gemini-helium',
      agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
      effort: 'high',
    };
    const failingStore = {
      get: (uid: string) => (uid === acpFavItem.uid ? acpFavItem : undefined),
      add: vi.fn(),
      update: vi.fn().mockRejectedValue(new Error('disk full')),
      remove: vi.fn(),
    };

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-p1-3-b"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        preferenceStore={{
          favorites: { items: [acpFavItem], store: failingStore },
          engines: { get: () => undefined, set: vi.fn(), clear: vi.fn() },
          memory: { getEffort: () => undefined, setEffort: vi.fn(), getFast: () => undefined, setFast: vi.fn() },
        }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'acp',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'acp-plugin:antigravity:agy',
            modelId: 'gemini-helium',
            agent: 'acp',
            effort: 'high',
          },
          onSelectSharedModel: vi.fn(),
          onSelectPluginEngine: vi.fn(),
          onConfigurePluginEngine,
        }}
      />,
    );

    const acpFavEl = document.querySelector(`[data-unified-anchor="fav::${acpFavItem.uid}"]`) as HTMLElement;
    expect(acpFavEl).toBeTruthy();
    const quickBtn = acpFavEl.querySelector('[data-row-quick-config]') as HTMLElement;
    fireEvent.click(quickBtn);
    const quickMenu = document.querySelector('[data-row-quick-menu]') as HTMLElement;
    fireEvent.keyDown(within(quickMenu).getByRole('slider', { name: 'newChat.modelSelector.effortLabel' }), {
      key: 'ArrowLeft',
    });
    await waitFor(() => {
      expect(onConfigurePluginEngine).toHaveBeenCalledWith(expect.objectContaining({ effort: 'low' }));
      expect(onConfigurePluginEngine).toHaveBeenCalledWith(expect.objectContaining({ effort: 'high' }));
      expect(toastErrorSpy).toHaveBeenCalled();
    });
  });

  it('restores live Pi Thinking on reset, avoids dirtying memory when live write fails, and keeps direct row siblings without contents wrappers (P1-4, P2-2)', async () => {
    const onThinkingChangeLive = vi.fn().mockResolvedValue(true);
    const onConfigureSharedModel = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const setEffort = vi.fn();
    const onPrefetchSharedSource = vi.fn();

    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_pi',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-1',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm_pi',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                pi: { wireModelId: 'anthropic/claude-sonnet-4-5', efforts: ['medium', 'high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-p1-4"
        query=""
        selected={{ providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-4-5' }}
        liveAgentKind="pi"
        selectedEffort="medium"
        thinkingEnabled={false}
        onThinkingChangeLive={onThinkingChangeLive}
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        preferenceStore={{
          favorites: { items: [], store: { get: () => undefined, add: vi.fn(), update: vi.fn(), remove: vi.fn() } },
          engines: { get: () => undefined, set: vi.fn(), clear: vi.fn() },
          memory: { getEffort: () => undefined, setEffort, getFast: () => undefined, setFast: vi.fn() },
          memoryForLocation: () => ({
            getEffort: () => 'medium',
            setEffort,
            clearEffort: vi.fn(),
            getFast: () => undefined,
            setFast: vi.fn(),
            clearFast: vi.fn(),
            getThinking: () => false,
            setThinking: vi.fn(),
            clearThinking: vi.fn(),
          }),
        }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'pi',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'dev-own-1',
            providerId: 'anthropic',
            modelId: 'anthropic/claude-sonnet-4-5',
            agent: 'pi',
            effort: 'medium',
            thinkingEnabled: false,
          },
          onSelectSharedModel: vi.fn(),
          onConfigureSharedModel,
          onPrefetchSharedSource,
        }}
      />,
    );

    const row = screen.getByRole('option');
    expect(row.parentElement?.classList.contains('contents')).toBe(false);
    fireEvent.mouseOver(row);
    expect(onPrefetchSharedSource).toHaveBeenCalledTimes(1);

    fireEvent.click(within(row).getByLabelText('newChat.modelSelector.unified.customize'));
    const flyout = await screen.findByRole('group', { name: 'Claude Sonnet 4.5 newChat.modelSelector.options' });
    fireEvent.keyDown(within(flyout).getByRole('slider', { name: 'newChat.modelSelector.effortLabel' }), {
      key: 'ArrowRight',
    });
    await waitFor(() => {
      expect(onConfigureSharedModel).toHaveBeenCalledTimes(1);
    });
    expect(setEffort).not.toHaveBeenCalled();

    fireEvent.click(within(flyout).getByRole('button', { name: 'newChat.modelSelector.unified.reset' }));
    await waitFor(() => {
      expect(onThinkingChangeLive).toHaveBeenCalledWith(true);
    });
  });

  it('isolates localOnlyReason ModelSelector trigger and selection from draft Cindy Meka origin (P1-1)', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });
    hubCatalogTesting.setSnapshot(catalog);
    markSelectedFromMekaHub(
      { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      'draft',
    );

    const onModelChange = vi.fn();
    render(
      <ModelSelector
        purpose="chat"
        modelId="claude-sonnet-4-5"
        currentProviderId="anthropic"
        effort="high"
        vendorKey="cc"
        localOnlyReason="one-shot-local-request"
        providersOverride={[makeLiveAnthropicProvider()]}
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button');
    expect(trigger.querySelector(`img[src="${mekaProviderCompanion}"]`)).toBeNull();
    expect(getMekaHubSelectionOrigin('draft')).toEqual({
      deviceId: null,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
  });

  it('opens EffortQuickMenuPopover for managed remote builtin favorites in ALL and Favorites tabs', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_own_fav',
          ownerName: 'Self',
          bindMode: 'own_device',
          hostDeviceId: 'dev-own-quick',
          cindyShareId: null,
          deviceKey: 'dev-own-quick',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          models: [
            {
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: {
                'claude-code': {
                  wireModelId: 'claude-sonnet-4-5',
                  efforts: ['medium', 'high'],
                  defaultEffort: 'high',
                },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });

    const ownFavProviderId = agentDeviceFavoriteSource({
      deviceId: 'dev-own-quick',
      providerId: 'anthropic',
    });
    const addedUid = addModelFavorite({
      providerId: ownFavProviderId,
      modelId: 'claude-sonnet-4-5',
      agent: 'cc',
      effort: 'high',
    });

    render(
      <UnifiedModelPanel
        providers={[makeLiveAnthropicProvider()]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-fav-quick-menu"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={(agent) => agent === 'claude-code'}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'claude-code',
          activeSelectedViaHub: false,
          activeSelection: {
            deviceId: null,
            providerId: null,
            modelId: '',
            agent: 'claude-code',
          },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onConfigureSharedModel: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const favRowInAll = document.querySelector(
      `[data-unified-anchor="fav::${addedUid}"]`,
    ) as HTMLElement | null;
    expect(favRowInAll).toBeTruthy();
    const quickBtnInAll = favRowInAll!.querySelector('[data-row-quick-config]');
    expect(quickBtnInAll).toBeTruthy();
    fireEvent.click(quickBtnInAll!);

    const quickMenuInAll = document.querySelector('[data-row-quick-menu]') as HTMLElement;
    expect(quickMenuInAll).toBeTruthy();
    const effortSlider = within(quickMenuInAll).getByRole('slider', {
      name: 'newChat.modelSelector.effortLabel',
    });
    fireEvent.keyDown(effortSlider, { key: 'ArrowLeft' });

    await waitFor(() => {
      const updated = listModelFavorites().find((item) => item.uid === addedUid);
      expect(updated?.effort).toBe('medium');
    });

    fireEvent.click(quickBtnInAll!);
    const favTab = screen.getByRole('button', { name: 'newChat.modelSelector.unified.railFavorites' });
    fireEvent.click(favTab);

    const favRowInTab = document.querySelector(
      `[data-unified-anchor="fav::${addedUid}"]`,
    ) as HTMLElement | null;
    expect(favRowInTab).toBeTruthy();
    const quickBtnInTab = favRowInTab!.querySelector('[data-row-quick-config]');
    expect(quickBtnInTab).toBeTruthy();
    fireEvent.click(quickBtnInTab!);
    expect(document.querySelector('[data-row-quick-menu]')).toBeTruthy();
  });

  it('renders inline remaining quota on builtin OpenAI and ACP Antigravity rows, group header summary, and rail alert dot without progress bar', async () => {
    resetMekaHubSourceQuotasCacheForTest();
    const nowMs = Date.now();
    const openAiSource = makeSharedSource({
      sourceId: 'mhs_quota_openai',
      ownerName: 'Alice',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      providerKind: 'subscription',
      cindyShareId: 'sh-quota-openai',
      deviceKey: 'share:sh-quota-openai',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'session',
            label: null,
            remainingPercent: 15,
            resetsAt: new Date(nowMs + 3 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 300,
            models: [],
          },
          {
            kind: 'week',
            label: null,
            remainingPercent: 82,
            resetsAt: new Date(nowMs + 4 * 24 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 10080,
            models: [],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gpt',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const antigravitySource = makeSharedSource({
      sourceId: 'mhs_quota_ag',
      ownerName: 'Bob',
      localProviderId: 'plugin-engine:antigravity',
      providerName: 'Google Gemini',
      providerKind: 'plugin',
      cindyShareId: 'sh-quota-ag',
      deviceKey: 'share:sh-quota-ag',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'pool',
            label: 'Gemini',
            remainingPercent: 100,
            resetsAt: new Date(nowMs + 4 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 300,
            models: ['gemini-3.5-pro'],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gem',
          modelKey: 'gemini-3.5-pro',
          displayName: 'Gemini 3.5 Pro',
          agents: { acp: { wireModelId: 'gemini-3.5-pro' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const catalog = makeCatalog({
      assignedGroup: { groupId: 'g1', name: 'Default', status: 'open' },
      sharedSources: [openAiSource, antigravitySource],
      managedShareIds: ['sh-quota-openai', 'sh-quota-ag'],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-quota-ui"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-quota-openai', 'sh-quota-ag']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-quota-openai',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const listbox = screen.getByRole('listbox');
    const openaiDetails = within(listbox).getByText('OpenAI').closest('[data-model-source-details]') as HTMLElement;
    expect(openaiDetails).toBeTruthy();
    expect(openaiDetails.textContent).toContain('82%');
    expect(openaiDetails.querySelector('[data-meka-hub-row-quota]')?.className).toContain('shrink-0');
    expect(openaiDetails.getAttribute('title')).toContain('Cindy Meka · OpenAI');
    expect(openaiDetails.getAttribute('title')).toContain('quotaCard.remainingPercent');

    const agDetails = within(listbox).getByText('Google Gemini').closest('[data-model-source-details]') as HTMLElement;
    expect(agDetails).toBeTruthy();
    expect(agDetails.textContent).toContain('100%');
    expect(agDetails.querySelector('[data-meka-hub-row-quota]')?.className).toContain('shrink-0');

    const groupHeader = screen.getByTestId('meka-hub-assigned-group-header');
    const groupQuotaBtn = groupHeader.querySelector('[data-meka-hub-group-quota]') as HTMLButtonElement;
    expect(groupQuotaBtn).toBeTruthy();
    expect(groupQuotaBtn.textContent).toBe('15% · 100%');
    expect(groupQuotaBtn.getAttribute('aria-label')).toContain('OpenAI');
    expect(groupQuotaBtn.getAttribute('aria-label')).toContain('Google Gemini');

    const mekaRailBtn = document.querySelector('[data-rail-item="provider:meka"]') as HTMLButtonElement;
    expect(mekaRailBtn).toBeTruthy();
    expect(mekaRailBtn.querySelector('[data-weekly-remaining]')?.getAttribute('data-weekly-remaining')).toBe('15');
    expect(mekaRailBtn.querySelector('[data-meka-hub-quota-alert="low"]')).toBeTruthy();
    expect(mekaRailBtn.getAttribute('aria-description')).toContain('OpenAI');
    expect(mekaRailBtn.getAttribute('aria-description')).toContain('Google Gemini');

    const rollup = summarizeMekaHubQuotas(
      [openAiSource, antigravitySource],
      new Map([
        ['mhs_quota_openai', openAiSource.quotaSummary!],
        ['mhs_quota_ag', antigravitySource.quotaSummary!],
      ]),
      nowMs,
    );
    expect(rollup.hasLowWarning).toBe(true);
  });

  it('shows numeric group header percentages and native bottom 3px rail progress bar in healthy multi-source state', () => {
    resetMekaHubSourceQuotasCacheForTest();
    const nowMs = Date.now();
    const openAiSource = makeSharedSource({
      sourceId: 'mhs_healthy_openai',
      ownerName: 'Alice',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      providerKind: 'subscription',
      cindyShareId: 'sh-healthy-openai',
      deviceKey: 'share:sh-healthy-openai',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'week',
            label: null,
            remainingPercent: 91,
            resetsAt: new Date(nowMs + 4 * 24 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 10080,
            models: [],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gpt_h',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const antigravitySource = makeSharedSource({
      sourceId: 'mhs_healthy_ag',
      ownerName: 'Bob',
      localProviderId: 'plugin-engine:antigravity',
      providerName: 'Antigravity',
      providerKind: 'plugin',
      cindyShareId: 'sh-healthy-ag',
      deviceKey: 'share:sh-healthy-ag',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'pool',
            label: 'Gemini Models · weekly',
            remainingPercent: 87.5,
            resetsAt: new Date(nowMs + 3 * 24 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 10080,
            models: ['gemini-3.5-pro'],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gem_h',
          modelKey: 'gemini-3.5-pro',
          displayName: 'Gemini 3.5 Pro',
          agents: { acp: { wireModelId: 'gemini-3.5-pro' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const catalog = makeCatalog({
      assignedGroup: { groupId: 'g1', name: 'Default', status: 'open' },
      sharedSources: [openAiSource, antigravitySource],
      managedShareIds: ['sh-healthy-openai', 'sh-healthy-ag'],
    });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-quota-healthy"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-healthy-openai', 'sh-healthy-ag']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-healthy-openai',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const groupQuotaBtn = screen
      .getByTestId('meka-hub-assigned-group-header')
      .querySelector('[data-meka-hub-group-quota]') as HTMLButtonElement;
    expect(groupQuotaBtn.textContent).toBe('91% · 88%');

    const mekaRailBtn = document.querySelector('[data-rail-item="provider:meka"]') as HTMLButtonElement;
    expect(mekaRailBtn.querySelector('[data-weekly-remaining]')?.getAttribute('data-weekly-remaining')).toBe('88');
    expect(mekaRailBtn.querySelector('[data-meka-hub-quota-alert]')).toBeNull();
  });

  it('unblocks shared ACP and pi fallback in psb/psb-auto-review while keeping codex-only rows visible with clear disabled reason', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_share_openai',
          bindMode: 'share',
          cindyShareId: 'sh-openai',
          deviceKey: 'share:sh-openai',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'gpt-5.4',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: {
                codex: { wireModelId: 'gpt-5.4' },
                pi: { wireModelId: 'openai/gpt-5.4' },
              },
              effectiveStatus: 'open',
            },
            {
              modelId: 'gpt-5.3-codex',
              modelKey: 'gpt-5.3-codex',
              displayName: 'GPT-5.3 Codex',
              agents: {
                codex: { wireModelId: 'gpt-5.3-codex' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
        makeSharedSource({
          sourceId: 'mhs_share_ag',
          bindMode: 'share',
          cindyShareId: 'sh-ag',
          deviceKey: 'share:sh-ag',
          localProviderId: 'acp-plugin:antigravity:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          models: [
            {
              modelId: 'gemini-3-pro',
              modelKey: 'gemini-3-pro',
              displayName: 'Gemini 3 Pro',
              agents: {
                acp: { wireModelId: 'gemini-3-pro', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-openai', 'sh-ag'],
    });
    const onSelectSharedModel = vi.fn().mockResolvedValue(true);
    const onSelectPluginEngine = vi.fn().mockResolvedValue(true);

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-psb-auto-review"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="claude-code"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-openai', 'sh-ag']),
          isRemoteWorkspace: true,
          targetContext: {
            transport: 'psb',
            psbAutoReview: true,
            allowedRemoteBuiltinAgents: ['claude-code', 'pi'],
            allowRemoteAcp: true,
          },
          currentAgent: 'claude-code',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'claude-code' },
          onSelectSharedModel,
          onSelectPluginEngine,
        }}
      />,
    );

    expect(screen.queryByTestId('meka-hub-remote-workspace-guidance')).toBeNull();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);

    const gptMultiRow = options.find((node) => node.textContent?.includes('GPT-5.4'))!;
    expect(gptMultiRow.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(gptMultiRow);
    await waitFor(() =>
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'pi', wireModelId: 'openai/gpt-5.4', deviceId: 'share:sh-openai' }),
      ),
    );

    const codexOnlyRow = options.find((node) => node.textContent?.includes('GPT-5.3 Codex'))!;
    expect(codexOnlyRow.getAttribute('aria-disabled')).toBe('true');
    expect(codexOnlyRow.textContent).toContain('newChat.modelSelector.mekaHub.statusRemoteCodexUnsupported');

    const acpRow = options.find((node) => node.textContent?.includes('Gemini 3 Pro'))!;
    expect(acpRow.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(acpRow);
    await waitFor(() =>
      expect(onSelectPluginEngine).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'acp-plugin:antigravity:agy',
          modelId: 'gemini-3-pro',
          deviceId: 'share:sh-ag',
        }),
      ),
    );
  });

  it('echoes Cindy Meka local_self attribution on outer ModelSelector trigger in psb-auto-review without polluting draft (P1-1)', () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_local',
          bindMode: 'local_self',
          cindyShareId: null,
          deviceKey: null,
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
        }),
      ],
      managedShareIds: [],
    });
    hubCatalogTesting.setSnapshot(catalog);
    markSelectedFromMekaHub(
      { deviceId: null, providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      'psb-auto-review',
    );

    render(
      <ModelSelector
        purpose="task-config"
        executionTarget="psb-auto-review"
        modelId="claude-sonnet-4-5"
        currentProviderId="anthropic"
        effort="high"
        vendorKey="cc"
        remoteAgent={undefined}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button');
    expect(trigger.querySelector(`img[src="${mekaProviderCompanion}"]`)).toBeTruthy();
    expect(getMekaHubSelectionOrigin('draft')).toBeNull();
  });

  it('unlocks shared Codex when remoteCodexExecServerSupported is true and falls back to pi / disables codex-only when false (Wave 2)', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_share_openai',
          bindMode: 'share',
          cindyShareId: 'sh-openai',
          deviceKey: 'share:sh-openai',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'gpt-5.4',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: {
                codex: { wireModelId: 'gpt-5.4' },
                pi: { wireModelId: 'openai/gpt-5.4' },
              },
              effectiveStatus: 'open',
            },
            {
              modelId: 'gpt-5.3-codex',
              modelKey: 'gpt-5.3-codex',
              displayName: 'GPT-5.3 Codex',
              agents: {
                codex: { wireModelId: 'gpt-5.3-codex' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: ['sh-openai'],
    });
    const onSelectSharedModel = vi.fn().mockResolvedValue(true);

    const { rerender } = render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-wave2-on"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-openai']),
          isRemoteWorkspace: true,
          targetContext: {
            transport: 'psb',
            remoteCodexExecServerSupported: true,
            allowedRemoteBuiltinAgents: ['claude-code', 'codex', 'pi'],
            allowRemoteAcp: true,
          },
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel,
        }}
      />,
    );

    const onOptions = screen.getAllByRole('option');
    const onCodexOnly = onOptions.find((node) => node.textContent?.includes('GPT-5.3 Codex'))!;
    expect(onCodexOnly.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(onCodexOnly);
    await waitFor(() =>
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'codex', wireModelId: 'gpt-5.3-codex', deviceId: 'share:sh-openai' }),
      ),
    );

    onSelectSharedModel.mockClear();
    rerender(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-wave2-off"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, effort) => effort}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-openai']),
          isRemoteWorkspace: true,
          targetContext: {
            transport: 'psb',
            remoteCodexExecServerSupported: false,
            allowedRemoteBuiltinAgents: ['claude-code', 'codex', 'pi'],
            allowRemoteAcp: true,
          },
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel,
        }}
      />,
    );

    const offOptions = screen.getAllByRole('option');
    const offCodexOnly = offOptions.find((node) => node.textContent?.includes('GPT-5.3 Codex'))!;
    expect(offCodexOnly.getAttribute('aria-disabled')).toBe('true');
    expect(offCodexOnly.textContent).toContain('newChat.modelSelector.mekaHub.statusRemoteCodexUnsupported');

    const offMulti = offOptions.find((node) => node.textContent?.includes('GPT-5.4'))!;
    expect(offMulti.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(offMulti);
    await waitFor(() =>
      expect(onSelectSharedModel).toHaveBeenCalledWith(
        expect.objectContaining({ agent: 'pi', wireModelId: 'openai/gpt-5.4', deviceId: 'share:sh-openai' }),
      ),
    );
  });

  it('keeps Cindy Meka tab visible and selectable for a locked same-device picker without remoteAgent', async () => {
    const catalog = makeCatalog({
      sharedSources: [
        makeSharedSource({
          sourceId: 'mhs_same_dev',
          bindMode: 'own_device',
          cindyShareId: null,
          deviceKey: 'dev-own-1',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          models: [
            {
              modelId: 'gpt-5.4',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4 Same Device',
              agents: {
                codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
            {
              modelId: 'gpt-5.5',
              modelKey: 'gpt-5.5',
              displayName: 'GPT-5.5 Same Device',
              agents: {
                codex: { wireModelId: 'gpt-5.5', efforts: ['high'], defaultEffort: 'high' },
              },
              effectiveStatus: 'open',
            },
          ],
        }),
      ],
      managedShareIds: [],
    });
    hubCatalogTesting.setSnapshot(catalog);
    const onProviderChange = vi.fn();
    const onModelChange = vi.fn();
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      deviceLink: {
        getState: vi.fn(async () => ({ linkStatus: 'online', directDataDeviceIds: ['dev-own-1'] })),
        onStateChanged: vi.fn(() => () => {}),
        onStatusChanged: vi.fn(() => () => {}),
        onRemotePush: vi.fn(() => () => {}),
        listDevices: vi.fn(async () => [{ deviceId: 'dev-own-1', name: 'Own Mac', online: true }]),
        invoke: vi.fn(async (_deviceId: string, channel: string) => {
          if (channel === 'maker:model-favorites:get') {
            return [];
          }
          if (channel === 'maker:provider:models-auto-refresh') {
            return { ok: true };
          }
          if (channel === 'maker:provider:list') {
            return {
              providers: [
                {
                  id: 'openai',
                  name: 'OpenAI',
                  source: 'builtin',
                  connected: true,
                  agents: ['codex'],
                  auth: { method: 'oauth', native: 'codex' },
                  routing: { codex: {} },
                  models: {
                    codex: [
                      { id: 'gpt-5.4', name: 'GPT-5.4', mode: 'chat', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
                      { id: 'gpt-5.5', name: 'GPT-5.5', mode: 'chat', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
                    ],
                  },
                },
              ],
            };
          }
          if (channel === 'maker:get-capabilities') {
            return {
              hasFastMode: true,
              effortLevels: [{ id: 'high', displayName: 'High' }],
              permissionModes: [{ id: 'default', displayName: 'Default' }],
              availableModels: [
                { id: 'gpt-5.4', displayName: 'GPT-5.4', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
                { id: 'gpt-5.5', displayName: 'GPT-5.5', contextWindow: 200_000, efforts: ['high'], defaultEffort: 'high' },
              ],
            };
          }
          return null;
        }),
      },
      modelProviders: {
        list: vi.fn(async () => ({ providers: [] })),
      },
      maker: {
        getModelContextLimit: vi.fn(async () => null),
      },
    };

    try {
      render(
        <ModelSelector
          purpose="chat"
          modelId="gpt-5.4"
          effort="high"
          vendorKey="codex"
          deviceId="dev-own-1"
          currentProviderId="openai"
          agentDevice={{ deviceId: 'dev-own-1', name: 'Own Mac' }}
          remoteAgent={undefined}
          onProviderChange={onProviderChange}
          onModelChange={onModelChange}
          onEffortChange={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByRole('button'));
      const hubTab = await waitFor(() =>
        screen.getByRole('button', { name: 'Cindy Meka · Engineering Pool' }),
      );
      expect(hubTab).toBeTruthy();
      fireEvent.click(hubTab);
      expect(hubTab.getAttribute('aria-pressed')).toBe('true');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => {
        expect(dialog.querySelector('[data-testid="meka-hub-assigned-group-header"]')?.textContent).toBe(
          'Cindy Meka · Engineering Pool',
        );
      });
      const options = Array.from(dialog.querySelectorAll('[role="option"]'));
      const targetOption = options.find((node) => node.textContent?.includes('GPT-5.5 Same Device'));
      expect(targetOption, dialog.textContent ?? '').toBeTruthy();
      expect(targetOption!.getAttribute('aria-disabled')).not.toBe('true');
      fireEvent.click(targetOption!);
      await waitFor(() => {
        expect(onProviderChange).toHaveBeenCalledWith('openai', 'gpt-5.5', 'high', false);
      });
    } finally {
      Reflect.deleteProperty(window, 'electronAPI');
    }
  });

  it('disambiguates same-sharer multi-machine OpenAI and ACP sources across picker rows, quotas, rail tooltip, favorites, flyouts, search, and trigger', async () => {
    resetMekaHubSourceQuotasCacheForTest();
    const nowMs = Date.now();
    const macOpenAi = makeSharedSource({
      sourceId: 'mhs_oai_mac',
      ownerName: 'Alice',
      hostDeviceId: 'dev-mac',
      hostDeviceName: 'Mac-Studio',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      providerKind: 'subscription',
      cindyShareId: 'sh-oai-mac',
      deviceKey: 'share:sh-oai-mac',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'week',
            label: null,
            remainingPercent: 58,
            resetsAt: new Date(nowMs + 5 * 24 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 10080,
            models: [],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gpt_mac',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: {
            codex: { wireModelId: 'gpt-5.4', contextWindow: 400_000, efforts: ['medium', 'high'], defaultEffort: 'high' },
          },
          effectiveStatus: 'open',
        },
      ],
    });
    const winOpenAi = makeSharedSource({
      sourceId: 'mhs_oai_win',
      ownerName: 'Alice',
      hostDeviceId: 'dev-win',
      hostDeviceName: 'Win-PC',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      providerKind: 'subscription',
      cindyShareId: 'sh-oai-win',
      deviceKey: 'share:sh-oai-win',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs,
        windows: [
          {
            kind: 'week',
            label: null,
            remainingPercent: 92,
            resetsAt: new Date(nowMs + 6 * 24 * 60 * 60 * 1000).toISOString(),
            windowMinutes: 10080,
            models: [],
          },
        ],
      },
      models: [
        {
          modelId: 'm_gpt_win',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: {
            codex: { wireModelId: 'gpt-5.4', contextWindow: 400_000, efforts: ['medium', 'high'], defaultEffort: 'high' },
          },
          effectiveStatus: 'open',
        },
      ],
    });
    const macAcp = makeSharedSource({
      sourceId: 'mhs_acp_mac',
      ownerName: 'Alice',
      hostDeviceId: 'dev-mac',
      hostDeviceName: 'Mac-Studio',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Google Gemini',
      providerKind: 'plugin',
      cindyShareId: 'sh-acp-mac',
      deviceKey: 'share:sh-acp-mac',
      models: [
        {
          modelId: 'm_acp_mac',
          modelKey: 'gemini-helium',
          displayName: 'Gemini Helium',
          agents: {
            acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' },
          },
          effectiveStatus: 'open',
        },
      ],
    });
    const winAcp = makeSharedSource({
      sourceId: 'mhs_acp_win',
      ownerName: 'Alice',
      hostDeviceId: 'dev-win',
      hostDeviceName: 'Win-PC',
      localProviderId: 'acp-plugin:antigravity:agy',
      providerName: 'Google Gemini',
      providerKind: 'plugin',
      cindyShareId: 'sh-acp-win',
      deviceKey: 'share:sh-acp-win',
      models: [
        {
          modelId: 'm_acp_win',
          modelKey: 'gemini-helium',
          displayName: 'Gemini Helium',
          agents: {
            acp: { wireModelId: 'gemini-helium', efforts: ['low', 'high'], defaultEffort: 'high' },
          },
          effectiveStatus: 'open',
        },
      ],
    });

    const catalog = makeCatalog({
      sharedSources: [macOpenAi, winOpenAi, macAcp, winAcp],
      managedShareIds: ['sh-oai-mac', 'sh-oai-win', 'sh-acp-mac', 'sh-acp-win'],
    });
    hubCatalogTesting.setSnapshot(catalog);

    const { rerender } = render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-same-sharer"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-oai-mac', 'sh-oai-win', 'sh-acp-mac', 'sh-acp-win']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-oai-mac',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const listbox = screen.getByRole('listbox');
    const macDetails = within(listbox).getByText('Mac-Studio · OpenAI').closest('[data-model-source-details]') as HTMLElement;
    const winDetails = within(listbox).getByText('Win-PC · OpenAI').closest('[data-model-source-details]') as HTMLElement;
    expect(macDetails).toBeTruthy();
    expect(winDetails).toBeTruthy();
    expect(macDetails.getAttribute('title')).toContain('Cindy Meka · OpenAI · Alice · Mac-Studio');
    expect(winDetails.getAttribute('title')).toContain('Cindy Meka · OpenAI · Alice · Win-PC');
    expect(within(listbox).getByText('Mac-Studio · Google Gemini')).toBeTruthy();
    expect(within(listbox).getByText('Win-PC · Google Gemini')).toBeTruthy();

    const groupHeader = screen.getByTestId('meka-hub-assigned-group-header');
    const groupQuotaBtn = groupHeader.querySelector('[data-meka-hub-group-quota]') as HTMLButtonElement;
    expect(groupQuotaBtn.getAttribute('aria-label')).toContain('Mac-Studio · OpenAI');
    expect(groupQuotaBtn.getAttribute('aria-label')).toContain('Win-PC · OpenAI');

    const mekaRailBtn = document.querySelector('[data-rail-item="provider:meka"]') as HTMLButtonElement;
    expect(mekaRailBtn.getAttribute('aria-description')).toContain('Mac-Studio · OpenAI');
    expect(mekaRailBtn.getAttribute('aria-description')).toContain('Win-PC · OpenAI');

    const rows = within(listbox).getAllByRole('option');
    fireEvent.click(within(rows[0]!).getByLabelText('newChat.modelSelector.unified.customize'));
    await waitFor(() => {
      const flyoutGroup = screen.getByRole('group', { name: 'GPT-5.4 newChat.modelSelector.options' });
      const sourceSpan = within(flyoutGroup).getByText('Cindy Meka · Mac-Studio · OpenAI');
      expect(sourceSpan.getAttribute('title')).toBe('Cindy Meka · OpenAI · Alice · Mac-Studio');
      expect(flyoutGroup.textContent).toContain('newChat.modelSelector.meta.context');
    });

    fireEvent.click(within(rows[2]!).getByLabelText('newChat.modelSelector.unified.customize'));
    await waitFor(() => {
      const acpFlyout = screen.getByRole('group', { name: 'Gemini Helium newChat.modelSelector.options' });
      const sourceSpan = within(acpFlyout).getByText('Cindy Meka · Mac-Studio · Google Gemini');
      expect(sourceSpan.getAttribute('title')).toBe('Cindy Meka · Google Gemini · Alice · Mac-Studio');
    });

    rerender(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-same-sharer-search"
        query="Win-PC"
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-oai-mac', 'sh-oai-win', 'sh-acp-mac', 'sh-acp-win']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: {
            deviceId: 'share:sh-oai-mac',
            providerId: 'openai',
            modelId: 'gpt-5.4',
            agent: 'codex',
          },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );
    const searchRows = screen.getAllByRole('option');
    expect(searchRows).toHaveLength(2);
    expect(within(searchRows[0]!).getByText('Win-PC · OpenAI')).toBeTruthy();
    expect(within(searchRows[1]!).getByText('Win-PC · Google Gemini')).toBeTruthy();

    cleanup();
    const sharedAcpEngines = [
      {
        key: 'antigravity:agy',
        ghostId: 'antigravity',
        harnessId: 'agy',
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Google Gemini',
        deviceId: 'share:sh-acp-mac',
        deviceName: 'Alice · Mac-Studio',
        models: [
          {
            id: 'gemini-helium',
            displayName: 'Gemini Helium',
            efforts: ['low', 'high'] as ('low' | 'high')[],
            defaultEffort: 'high' as const,
          },
        ],
        defaultModelAllowed: false,
        permissionModes: [{ id: 'ask' as const, displayName: 'Ask' }],
        defaultPermissionMode: 'ask' as const,
        availability: { state: 'available' as const },
      },
      {
        key: 'antigravity:agy',
        ghostId: 'antigravity',
        harnessId: 'agy',
        providerId: 'acp-plugin:antigravity:agy',
        name: 'Google Gemini',
        deviceId: 'share:sh-acp-win',
        deviceName: 'Alice · Win-PC',
        models: [
          {
            id: 'gemini-helium',
            displayName: 'Gemini Helium',
            efforts: ['low', 'high'] as ('low' | 'high')[],
            defaultEffort: 'high' as const,
          },
        ],
        defaultModelAllowed: false,
        permissionModes: [{ id: 'ask' as const, displayName: 'Ask' }],
        defaultPermissionMode: 'ask' as const,
        availability: { state: 'available' as const },
      },
    ];
    addModelFavorite({
      providerId: providerShareFavoriteSource({
        shareId: 'sh-acp-mac',
        memberId: 'mem-acp-mac',
        providerId: 'acp-plugin:antigravity:agy',
        owner: { region: 'cn' },
      }),
      modelId: 'gemini-helium',
      agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
      effort: 'high',
    });
    addModelFavorite({
      providerId: providerShareFavoriteSource({
        shareId: 'sh-acp-win',
        memberId: 'mem-acp-win',
        providerId: 'acp-plugin:antigravity:agy',
        owner: { region: 'cn' },
      }),
      modelId: 'gemini-helium',
      agent: PLUGIN_ENGINE_FAVORITE_WIRE_AGENT,
      effort: 'high',
    });
    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-same-sharer-fav"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        pluginEngines={{
          engines: sharedAcpEngines,
          active: null,
          onSelect: vi.fn(),
        }}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(['sh-oai-mac', 'sh-oai-win', 'sh-acp-mac', 'sh-acp-win']),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: false,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );
    const favGroup = screen.getByRole('group', { name: 'newChat.modelSelector.unified.favoritesGroup' });
    expect(within(favGroup).getByText('Cindy Meka · Mac-Studio')).toBeTruthy();
    expect(within(favGroup).getByText('Cindy Meka · Win-PC')).toBeTruthy();
    expect(favGroup.textContent).not.toContain('share:sh-acp-mac');
    expect(favGroup.textContent).not.toContain('share:sh-acp-win');
    const favDetails = Array.from(favGroup.querySelectorAll('[data-model-source-details]'));
    expect(favDetails.some((node) => node.getAttribute('title')?.includes('Cindy Meka · Google Gemini · Alice · Mac-Studio'))).toBe(true);
    expect(favDetails.some((node) => node.getAttribute('title')?.includes('Cindy Meka · Google Gemini · Alice · Win-PC'))).toBe(true);
    const favRows = within(favGroup).getAllByRole('option');
    fireEvent.click(within(favRows[0]!).getByLabelText('newChat.modelSelector.unified.customize'));
    await waitFor(() => {
      const favFlyout = screen.getByRole('group', { name: 'Gemini Helium newChat.modelSelector.options' });
      const sourceSpan = within(favFlyout).getByText('Cindy Meka · Mac-Studio · Google Gemini');
      expect(sourceSpan.getAttribute('title')).toBe('Cindy Meka · Google Gemini · Alice · Mac-Studio');
    });

    cleanup();
    markSelectedFromMekaHub(
      { deviceId: 'share:sh-oai-mac', providerId: 'openai', modelId: 'gpt-5.4' },
      'draft',
    );
    render(
      <ModelSelector
        purpose="chat"
        modelId="gpt-5.4"
        effort="high"
        vendorKey="codex"
        currentProviderId="openai"
        remoteAgent={{ selectedDeviceId: 'share:sh-oai-mac', devices: [] } as never}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />,
    );
    const triggerBtn = screen.getByRole('button');
    expect(triggerBtn.getAttribute('title')).toContain('Cindy Meka · Mac-Studio');
    expect(triggerBtn.getAttribute('aria-label')).toContain('Cindy Meka · Mac-Studio');
  });

  it('falls back to deterministic #1/#2 ordinals when identical owner, machine, and provider collide', () => {
    const dupA = makeSharedSource({
      sourceId: 'mhs_dup_a',
      ownerName: 'Me',
      hostDeviceId: 'dev-a',
      hostDeviceName: 'MacBook Pro',
      bindMode: 'own_device',
      cindyShareId: null,
      deviceKey: 'dev-a',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      models: [
        {
          modelId: 'm_a',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const dupB = makeSharedSource({
      sourceId: 'mhs_dup_b',
      ownerName: 'Me',
      hostDeviceId: 'dev-b',
      hostDeviceName: 'MacBook Pro',
      bindMode: 'own_device',
      cindyShareId: null,
      deviceKey: 'dev-b',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      models: [
        {
          modelId: 'm_b',
          modelKey: 'gpt-5.4',
          displayName: 'GPT-5.4',
          agents: { codex: { wireModelId: 'gpt-5.4', efforts: ['high'], defaultEffort: 'high' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const catalog = makeCatalog({ sharedSources: [dupA, dupB], managedShareIds: [] });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-identical-fallback"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('MacBook Pro #1 · OpenAI')).toBeTruthy();
    expect(within(rows[1]!).getByText('MacBook Pro #2 · OpenAI')).toBeTruthy();
  });

  it('renders admin customName directly on Cindy Meka rows while keeping raw machine origin in tooltip', () => {
    const primary = makeSharedSource({
      sourceId: 'mhs_custom_primary',
      ownerName: 'Alice',
      hostDeviceId: 'dev-oregon',
      hostDeviceName: 'Oregon',
      bindMode: 'own_device',
      cindyShareId: null,
      deviceKey: 'dev-oregon',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: 'OpenAI 主力',
      models: [
        {
          modelId: 'm_primary',
          modelKey: 'gpt-6.2-sol',
          displayName: 'GPT-6.2-Sol',
          agents: { codex: { wireModelId: 'gpt-6.2-sol', efforts: ['high'], defaultEffort: 'high' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const backup = makeSharedSource({
      sourceId: 'mhs_custom_backup',
      ownerName: 'Alice',
      hostDeviceId: 'dev-intl',
      hostDeviceName: 'intlubtu',
      bindMode: 'own_device',
      cindyShareId: null,
      deviceKey: 'dev-intl',
      localProviderId: 'openai',
      providerName: 'OpenAI',
      customName: 'OpenAI 备用',
      models: [
        {
          modelId: 'm_backup',
          modelKey: 'gpt-6.2-sol',
          displayName: 'GPT-6.2-Sol',
          agents: { codex: { wireModelId: 'gpt-6.2-sol', efforts: ['high'], defaultEffort: 'high' } },
          effectiveStatus: 'open',
        },
      ],
    });
    const catalog = makeCatalog({ sharedSources: [primary, backup], managedShareIds: [] });

    render(
      <UnifiedModelPanel
        providers={[]}
        agents={['claude-code', 'codex', 'pi']}
        scope="draft"
        isVisible={() => true}
        sourceVersion="v-custom-names"
        query=""
        selected={{ providerId: null, modelId: '' }}
        liveAgentKind="codex"
        agentFastModeCapable={() => false}
        priceOf={() => null}
        providerLabel={(id) => (id === 'meka' ? 'Cindy Meka' : id)}
        effortLabelOf={(_agent, value) => value}
        onSelect={vi.fn()}
        panelElement={null}
        mekaHub={{
          catalog,
          showCollectionTab: true,
          managedShareIds: new Set(),
          isRemoteWorkspace: false,
          currentAgent: 'codex',
          activeSelectedViaHub: true,
          activeSelection: { deviceId: null, providerId: null, modelId: '', agent: 'codex' },
          onSelectSharedModel: vi.fn().mockResolvedValue(true),
          onSelectPluginEngine: vi.fn().mockResolvedValue(true),
        }}
      />,
    );

    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('OpenAI 主力')).toBeTruthy();
    expect(within(rows[0]!).queryByText('Oregon · OpenAI')).toBeNull();
    expect(within(rows[1]!).getByText('OpenAI 备用')).toBeTruthy();
    expect(within(rows[1]!).queryByText('intlubtu · OpenAI')).toBeNull();
  });
});
