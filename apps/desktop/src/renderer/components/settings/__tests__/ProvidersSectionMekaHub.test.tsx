// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import type { ProviderShareReceived } from '@cindy/device-link';
import type { Session } from '@/lib/ccAgent.types';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../../shared/mekaProviderHub';
import { modelGroupSourceKey } from '../../../../shared/modelGroups';
import type { PluginEngineView } from '../../../../shared/pluginEngines';
import { __testing as mekaHubTesting } from '@/hooks/useMekaProviderHubCatalog';
import { ProvidersSection } from '@/components/settings/ProvidersSection';
import {
  providerTaskSummary,
  type ProviderTaskRow,
  type ProviderTaskUsage,
} from '@/components/settings/providerTaskRows';
import {
  ProvidersPageSourceProvider,
  type ProvidersPageHooks,
  type ProvidersPageSource,
  type ProvidersPageSourceApi,
} from '@/components/settings/providersPageSource';
import { ProviderShareSourceContext } from '@/features/provider-share/providerShareSource';
import type { ProviderSharePendingRequest } from '@/features/provider-share/providerShareFormat';
import { setCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import type { OwnRemoteProvider } from '@/components/settings/OwnRemoteProviders';
import type { OwnRemotePluginEngine } from '@/components/settings/OwnRemotePluginEngines';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: 'zh-CN', resolvedLanguage: 'zh-CN' },
  }),
}));

const authMockState = vi.hoisted(() => ({
  mode: 'cloud' as 'cloud' | 'local' | 'signed-out',
  membershipKind: 'org' as 'org' | 'personal',
  isInitializing: false,
  ownerBoundaryPending: false,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    mode: authMockState.mode,
    user: { membershipKind: authMockState.membershipKind },
    dataOwnerId: 'owner-1',
    isInitializing: authMockState.isInitializing,
    ownerBoundaryPending: authMockState.ownerBoundaryPending,
    exitLocalMode: vi.fn(),
  }),
}));

const mekaHubTasksMock = vi.hoisted(() => ({
  lastSourceKeys: new Set<string>(),
  usage: {
    rows: [] as ProviderTaskRow[],
    summary: {
      counts: { running: 0, awaiting: 0, error: 0, idle: 0 },
      total: 0,
      truncated: false,
      status: 'idle' as const,
      count: 0,
    },
  } as ProviderTaskUsage,
}));

vi.mock('@/components/settings/useProviderTasksInUse', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/settings/useProviderTasksInUse')>();
  return {
    ...actual,
    useMekaHubProviderTasks: (sourceKeys: ReadonlySet<string>) => {
      mekaHubTasksMock.lastSourceKeys = new Set(sourceKeys);
      return mekaHubTasksMock.usage;
    },
  };
});

vi.mock('@/features/provider-share/MekaHubShareManagePage', () => ({
  MekaHubShareManagePage: ({
    catalog,
    receivedShares,
    onBack,
  }: {
    catalog: MekaProviderHubCatalogSnapshot;
    receivedShares: readonly ProviderShareReceived[];
    onBack: () => void;
  }) => (
    <div data-testid="meka-hub-share-manage-page">
      <span data-testid="meka-hub-share-manage-sources">{catalog.sharedSources.length}</span>
      <span data-testid="meka-hub-share-manage-received">{receivedShares.length}</span>
      <button type="button" data-testid="meka-hub-share-manage-back" onClick={onBack}>
        Back
      </button>
    </div>
  ),
}));

vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useOptionalConfirmDialog: () => null,
  useConfirmDialog: () => ({ confirm: vi.fn(async () => false) }),
}));

vi.mock('@/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

function inertApi(): ProvidersPageSourceApi {
  const inert: unknown = new Proxy(function noop() {}, {
    get: (_target, prop) => {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'then') return undefined;
      if (prop === 'listProviders') {
        return () => Promise.resolve({ providers: [] });
      }
      return inert;
    },
    apply: () => inert,
  });
  return inert as ProvidersPageSourceApi;
}

function makeProvider(id: string, name: string, source: 'builtin' | 'user' = 'builtin'): ProviderView {
  return {
    id,
    name,
    source,
    agents: ['codex'],
    auth: { method: 'apiKey' },
    routing: { codex: { upstream: 'https://example.com', authStrategy: 'api-key-header' } },
    models: {
      codex: [
        {
          id: `${id}-model`,
          name: `${name} Model`,
          contextWindow: 128_000,
          efforts: [],
          defaultEffort: null,
        },
      ],
    },
    connected: true,
  } as unknown as ProviderView;
}

function makePluginEngine(key: string, providerId: string, name: string): PluginEngineView {
  return {
    key,
    providerId,
    ghostId: key.split(':')[0] ?? key,
    harnessId: key.split(':')[1] ?? key,
    name,
    availability: { state: 'available' },
    models: [{ id: `${key}-m1`, displayName: `${name} Model` }],
    permissionModes: [{ id: 'ask' }],
    defaultPermissionMode: 'ask',
    remoteUse: { supported: true, enabled: true, shareSupported: true },
  } as unknown as PluginEngineView;
}

function makeReceivedShare(shareId: string, providerId: string, providerLabel: string, ownerName: string): ProviderShareReceived {
  return {
    shareId,
    providerId,
    providerLabel,
    hostDeviceId: `host-${shareId}`,
    hostDeviceName: `${ownerName} Mac`,
    hostOnline: true,
    status: 'active',
    owner: {
      accountId: `acc-${shareId}`,
      displayName: ownerName,
    },
    models: [],
  } as unknown as ProviderShareReceived;
}

function renderProvidersSection(options: {
  providers?: ProviderView[];
  ownRemoteProviders?: OwnRemoteProvider[];
  ownRemotePluginEngines?: OwnRemotePluginEngine[];
  receivedShares?: ProviderShareReceived[];
  ownedShares?: Map<string | null, Set<string>>;
  pendingShareRequests?: readonly ProviderSharePendingRequest[];
}) {
  const providers = options.providers ?? [makeProvider('openai', 'OpenAI')];
  const ownRemoteProviders = options.ownRemoteProviders ?? [];
  const ownRemotePluginEngines = options.ownRemotePluginEngines ?? [];
  const receivedShares = options.receivedShares ?? [];
  const ownedShares = options.ownedShares ?? new Map<string | null, Set<string>>();
  const pendingShareRequests = options.pendingShareRequests ?? [];

  const hooks = {
    useProviders: () => ({
      providers,
      providerOrder: providers.map((p) => p.id),
      ownerGeneration: 1,
      loading: false,
      error: null,
      refetch: vi.fn(async () => undefined),
      disabledProviders: {},
      hiddenProviders: {},
    }),
    useCodexAuth: () => ({
      state: { kind: 'unauthenticated' },
      reconnectCredentialScope: undefined,
      recoveryCheck: 'idle',
      refresh: vi.fn(async () => undefined),
      triggerLogin: vi.fn(async () => 'authenticated'),
      cancelLogin: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    }),
    useApiKey: () => ({ key: '', hasSavedKey: false, clearKey: vi.fn(async () => true) }),
    useModelAccessStatus: () => ({ state: 'ok', source: 'server', accountTier: null, endpoint: null }),
    useModelGroups: () => ({ config: { routes: [] }, loaded: true, loadFailed: false }),
    useProviderBorrow: () => ({ candidates: [], location: null, borrowed: null, borrowedCatalog: null }),
    useLocalProviderGroupsState: () => ({ groups: {}, ready: true, failed: false, loading: false }),
    usePluginEngines: () => [],
    usePluginEnginesSettled: () => true,
    useSharedTaskCatalogues: () => ({ taskShareProviderCatalogues: new Map(), taskEngineShareCatalogues: new Map() }),
    useProviderTasksInUse: () => ({
      rows: [],
      summary: { counts: { running: 0, awaiting: 0, error: 0, idle: 0 }, total: 0, truncated: false, status: 'idle', count: 0 },
    }),
    useRemoteControlEnabled: () => true,
    useCodexRateLimits: () => ({ snapshot: null, refresh: vi.fn() }),
    useCodexRateLimitReset: () => ({ busy: false, canReset: false, canRetry: false, reset: vi.fn() }),
    useProviderSubscriptionCard: () => null,
    useOpenAiAccountGroup: () => ({ accounts: undefined, allocation: undefined, targets: undefined, readFailed: false, loading: false, refresh: vi.fn() }),
    useProviderSharePendingRequests: () => pendingShareRequests,
    useProviderSharePendingReshares: () => [],
    useProviderShareReceived: () => ({ received: receivedShares, loaded: true }),
    useRemoteProviderDisable: () => ({
      available: true,
      isDisabled: () => false,
      isHidden: () => false,
      setDisabled: vi.fn(),
      setHidden: vi.fn(),
    }),
    useProviderOAuthDeviceCode: () => ({
      deviceCode: null,
      browserUrl: null,
      clearDeviceCode: vi.fn(),
      beginOwnedLogin: vi.fn(),
      cancelOwnedLogin: vi.fn(),
    }),
    useOwnRemoteProviderList: () => ({
      entries: ownRemoteProviders,
      catalogs: new Map(),
      groups: { hidden: new Set(), groups: new Map(), memberOf: new Map() },
      ownedShares,
      hiddenShareIds: new Set<string>(),
      devices: [],
    }),
    useOwnRemotePluginEngines: () => ownRemotePluginEngines,
    useModelAccessCreditUsageResult: () => ({ usage: null, loading: false, refresh: vi.fn() }),
    useClaudeAccountUsageResult: () => ({ usage: null, unlimited: false, loading: false, refresh: vi.fn() }),
    useXdAssetPrimaryAction: () => null,
    useProviderLoginPrompt: () => null,
  } as unknown as ProvidersPageHooks;

  const source: ProvidersPageSource = {
    target: { kind: 'local' },
    api: inertApi(),
    hooks,
    can: () => true,
  };

  return render(
    <MemoryRouter>
      <ProviderShareSourceContext.Provider
        value={{
          received: { received: receivedShares, loaded: true, retryCatalogShareIds: new Set() },
          command: vi.fn(async () => ({ ok: true })) as never,
        }}
      >
        <ProvidersPageSourceProvider source={source}>
          <ProvidersSection />
        </ProvidersPageSourceProvider>
      </ProviderShareSourceContext.Provider>
    </MemoryRouter>,
  );
}

describe('ProvidersSection Meka Provider Hub integration', () => {
  const refreshCatalogMock = vi.fn();

  beforeEach(() => {
    mekaHubTesting.reset();
    refreshCatalogMock.mockReset();
    Object.assign(window, {
      electronAPI: {
        mekaProviderHub: {
          getCatalog: vi.fn(async () => createEmptyMekaProviderHubCatalogSnapshot()),
          refreshCatalog: refreshCatalogMock,
          onCatalogChanged: () => () => {},
        },
        subscriptionAccounts: {
          existingLogins: undefined,
          list: vi.fn(async () => ({ accounts: [] })),
          onChanged: () => () => {},
        },
        maker: {
          onProvidersChanged: () => () => {},
          usage: {
            onModelPricingChanged: () => () => {},
            getModelPricing: vi.fn(async () => ({})),
            onReferenceModelPricingChanged: () => () => {},
            getReferenceModelPricing: vi.fn(async () => ({})),
          },
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    mekaHubTesting.reset();
    authMockState.mode = 'cloud';
    authMockState.membershipKind = 'org';
    authMockState.isInitializing = false;
    authMockState.ownerBoundaryPending = false;
    mekaHubTasksMock.lastSourceKeys = new Set();
    mekaHubTasksMock.usage = { rows: [], summary: providerTaskSummary([]) };
    setCurrentAuthDeviceId(null);
  });

  it('shows standalone Cindy Meka entry when no Sub2API provider exists and wires MekaProviderHubDetailSection with onRefresh', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 1000,
      assignedGroup: { groupId: 'g-eng', name: 'Engineering Pool', status: 'open' },
      sharedSources: [
        {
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
              modelId: 'm1',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
              effectiveStatus: 'open',
            },
          ],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);
    refreshCatalogMock.mockResolvedValue(catalog);

    renderProvidersSection({ providers: [makeProvider('openai', 'OpenAI')] });

    const entry = screen.getByTestId('meka-provider-hub-rail-entry');
    expect(entry).toBeTruthy();
    expect(within(entry).getByText('Cindy Meka')).toBeTruthy();
    expect(screen.queryByText('newChat.modelSelector.mekaHub.collectionTitle')).toBeNull();

    fireEvent.click(within(entry).getByRole('button'));

    expect(screen.getAllByText('Cindy Meka').length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('newChat.modelSelector.mekaHub.collectionTitle')).toBeNull();
    const detail = screen.getByTestId('meka-provider-hub-settings-section');
    expect(detail).toBeTruthy();
    expect(within(detail).getByText('Claude Sonnet 4.5')).toBeTruthy();

    fireEvent.click(screen.getByTestId('meka-provider-hub-refresh-button'));
    expect(refreshCatalogMock).toHaveBeenCalledOnce();
  });

  it('shows standalone Cindy Meka entry for catalog error diagnostics and hides it when catalog is idle and empty', () => {
    mekaHubTesting.setSnapshot({
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'idle',
    });
    const { unmount } = renderProvidersSection({ providers: [makeProvider('openai', 'OpenAI')] });
    expect(screen.queryByTestId('meka-provider-hub-rail-entry')).toBeNull();
    unmount();

    mekaHubTesting.setSnapshot({
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'error',
      error: 'PSB unreachable',
    });
    renderProvidersSection({ providers: [makeProvider('openai', 'OpenAI')] });

    const entry = screen.getByTestId('meka-provider-hub-rail-entry');
    fireEvent.click(within(entry).getByRole('button'));
    expect(screen.getByTestId('meka-provider-hub-settings-section')).toBeTruthy();
    expect(screen.getByText(/PSB unreachable/)).toBeTruthy();
  });

  it('hides only Meka Hub managed providers on own_device and received shares while keeping unmanaged private providers and manual_conflict shares', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 2000,
      managedShareIds: ['sh-managed', 'sh-conflict'],
      sharedSources: [
        {
          sourceId: 'mhs_own_provider',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'Studio Mac',
          localProviderId: 'openai-managed',
          providerName: 'OpenAI Managed',
          providerKind: 'api',
          cindyShareId: null,
          deviceKey: 'dev-own',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [
            {
              modelId: 'm1',
              modelKey: 'gpt-5',
              displayName: 'GPT-5',
              agents: { codex: { wireModelId: 'gpt-5' } },
              effectiveStatus: 'open',
            },
          ],
        },
        {
          sourceId: 'mhs_own_plugin',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'Studio Mac',
          localProviderId: 'acp-plugin:hub:agent',
          providerName: 'Hub ACP Engine',
          providerKind: 'plugin',
          cindyShareId: null,
          deviceKey: 'dev-own',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [
            {
              modelId: 'm2',
              modelKey: 'hub-acp-m1',
              displayName: 'Hub ACP Model',
              agents: { acp: { wireModelId: 'hub-acp-m1' } },
              effectiveStatus: 'open',
            },
          ],
        },
        {
          sourceId: 'mhs_share_managed',
          ownerPersonId: 2,
          ownerName: 'Alice',
          hostDeviceId: 'dev-alice',
          hostDeviceName: 'Alice Mac',
          localProviderId: 'anthropic',
          providerName: 'Alice Anthropic',
          providerKind: 'api',
          cindyShareId: 'sh-managed',
          deviceKey: 'share:sh-managed',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          models: [
            {
              modelId: 'm3',
              modelKey: 'claude-sonnet-4-5',
              displayName: 'Claude Sonnet 4.5',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-5' } },
              effectiveStatus: 'open',
            },
          ],
        },
        {
          sourceId: 'mhs_share_conflict',
          ownerPersonId: 3,
          ownerName: 'Bob',
          hostDeviceId: 'dev-bob',
          hostDeviceName: 'Bob Mac',
          localProviderId: 'gemini',
          providerName: 'Bob Gemini',
          providerKind: 'api',
          cindyShareId: 'sh-conflict',
          deviceKey: 'share:sh-conflict',
          bindMode: 'share',
          membershipState: 'manual_conflict',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);

    const ownRemoteProviders: OwnRemoteProvider[] = [
      {
        key: 'dev-own:openai-managed',
        deviceId: 'dev-own',
        deviceName: 'Studio Mac',
        provider: makeProvider('openai-managed', 'Managed Own OpenAI', 'user'),
      },
      {
        key: 'dev-own:private-anthropic',
        deviceId: 'dev-own',
        deviceName: 'Studio Mac',
        provider: makeProvider('private-anthropic', 'Private Own Anthropic', 'user'),
      },
    ];

    const ownRemotePluginEngines: OwnRemotePluginEngine[] = [
      {
        key: 'dev-own:hub:agent',
        deviceId: 'dev-own',
        deviceName: 'Studio Mac',
        engine: makePluginEngine('hub:agent', 'acp-plugin:hub:agent', 'Managed Hub ACP'),
      },
      {
        key: 'dev-own:private:agent',
        deviceId: 'dev-own',
        deviceName: 'Studio Mac',
        engine: makePluginEngine('private:agent', 'acp-plugin:private:agent', 'Private Remote ACP'),
      },
    ];

    const receivedShares: ProviderShareReceived[] = [
      makeReceivedShare('sh-managed', 'anthropic', 'Managed Shared Anthropic', 'Alice'),
      makeReceivedShare('sh-conflict', 'gemini', 'Conflict Shared Gemini', 'Bob'),
      makeReceivedShare('sh-manual', 'deepseek', 'Manual Shared DeepSeek', 'Carol'),
    ];

    renderProvidersSection({
      providers: [makeProvider('openai', 'OpenAI')],
      ownRemoteProviders,
      ownRemotePluginEngines,
      receivedShares,
    });

    const rail = screen.getByTestId('provider-list-scroll');
    expect(within(rail).queryByText('Managed Own OpenAI')).toBeNull();
    expect(within(rail).getByText('Private Own Anthropic')).toBeTruthy();

    expect(within(rail).queryByText('Managed Hub ACP')).toBeNull();
    expect(within(rail).getByText('Private Remote ACP')).toBeTruthy();

    expect(within(rail).queryByText('Managed Shared Anthropic')).toBeNull();
    expect(within(rail).getByText('Conflict Shared Gemini')).toBeTruthy();
    expect(within(rail).getByText('Manual Shared DeepSeek')).toBeTruthy();
  });

  it('restores sharer-owned providers and plugin engines into the owned shares rail group while keeping unshared own_device entries hidden', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 2000,
      assignedGroup: { groupId: 'g-default', name: 'Default', status: 'open' },
      managedShareIds: ['sh-managed'],
      sharedSources: [
        {
          sourceId: 'mhs_owned_openai',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'intlubtu',
          localProviderId: 'openai-shared',
          providerName: 'OpenAI Shared',
          providerKind: 'subscription',
          cindyShareId: null,
          deviceKey: 'dev-own',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'mhs_unshared_openai',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'intlubtu',
          localProviderId: 'openai-unshared',
          providerName: 'OpenAI Unshared',
          providerKind: 'api',
          cindyShareId: null,
          deviceKey: 'dev-own',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'mhs_owned_acp',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'intlubtu',
          localProviderId: 'acp-plugin:ag:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          cindyShareId: null,
          deviceKey: 'dev-own',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);

    const ownRemoteProviders: OwnRemoteProvider[] = [
      {
        key: 'dev-own:openai-shared',
        deviceId: 'dev-own',
        deviceName: 'intlubtu',
        provider: makeProvider('openai-shared', 'Shared Own OpenAI', 'user'),
      },
      {
        key: 'dev-own:openai-unshared',
        deviceId: 'dev-own',
        deviceName: 'intlubtu',
        provider: makeProvider('openai-unshared', 'Unshared Own OpenAI', 'user'),
      },
    ];
    const ownRemotePluginEngines: OwnRemotePluginEngine[] = [
      {
        key: 'dev-own:ag:agy',
        deviceId: 'dev-own',
        deviceName: 'intlubtu',
        engine: makePluginEngine('ag:agy', 'acp-plugin:ag:agy', 'Shared Own Antigravity'),
      },
    ];
    const ownedShares = new Map<string | null, Set<string>>([
      ['dev-own', new Set(['openai-shared', 'acp-plugin:ag:agy'])],
    ]);

    renderProvidersSection({
      providers: [makeProvider('openai', 'OpenAI')],
      ownRemoteProviders,
      ownRemotePluginEngines,
      receivedShares: [makeReceivedShare('sh-managed', 'anthropic', 'Consumer Received Anthropic', 'Alice')],
      ownedShares,
    });

    const ownedGroup = screen.getByTestId('provider-share-owned');
    expect(within(ownedGroup).getByText('Shared Own OpenAI')).toBeTruthy();
    expect(within(ownedGroup).getByText('Shared Own Antigravity')).toBeTruthy();

    const rail = screen.getByTestId('provider-list-scroll');
    expect(within(rail).queryByText('Unshared Own OpenAI')).toBeNull();
    expect(within(rail).queryByText('Consumer Received Anthropic')).toBeNull();
  });

  it('hides RemoteProviderAccessRow and renders unified dot-status header on built-in meka provider', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 3000,
      assignedGroup: { groupId: 'g-test', name: 'Test', status: 'open' },
      sharedSources: [
        {
          sourceId: 'mhs_ready',
          ownerPersonId: 1,
          ownerName: 'Alice',
          hostDeviceId: 'dev-alice',
          hostDeviceName: 'Alice Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: 'sh-ready',
          deviceKey: 'share:sh-ready',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          models: [
            {
              modelId: 'm_gpt',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4' } },
              effectiveStatus: 'open',
            },
          ],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);

    const mekaProvider = {
      ...makeProvider('meka', 'Cindy Meka', 'builtin'),
      auth: { method: 'managed' },
      remoteInvocationEnabled: false,
    } as unknown as ProviderView;

    renderProvidersSection({ providers: [mekaProvider] });

    expect(screen.getByTestId('meka-provider-hub-settings-section')).toBeTruthy();
    expect(screen.getByTestId('meka-provider-hub-header-status').textContent).toBe(
      'settings.providers.remote.statusReady',
    );
    expect(screen.getByText('Test')).toBeTruthy();
    expect(screen.queryByText(/settings\.providers\.detail\.singleAgentNote/)).toBeNull();
    expect(screen.queryByText(/settings\.providers\.remoteAccess\./)).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('omits green ready header status when sharedSources is empty and mekaSupplyStatusKey is blocked', () => {
    authMockState.membershipKind = 'personal';
    mekaHubTesting.setSnapshot({
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 4000,
      sharedSources: [],
    });

    const mekaProvider = {
      ...makeProvider('meka', 'Cindy Meka', 'builtin'),
      auth: { method: 'managed' },
      connected: true,
    } as unknown as ProviderView;

    renderProvidersSection({ providers: [mekaProvider] });

    expect(screen.queryByTestId('meka-provider-hub-header-status')).toBeNull();
    expect(screen.getByText('settings.providers.mekaManaged.needOrganization')).toBeTruthy();
  });

  it.each(['standalone', 'builtin'] as const)(
    'wires aggregated tasks pill + dialog and MekaHubShareManagePage subpage with back stack on %s Cindy Meka branch',
    async (branch) => {
      const shareSourceKey = modelGroupSourceKey({ providerId: 'openai', agentDeviceId: 'share:sh-1' });
      const ownSourceKey = modelGroupSourceKey({ providerId: 'acp-plugin:ag:agy', agentDeviceId: 'dev-oregon' });
      const catalog: MekaProviderHubCatalogSnapshot = {
        ...createEmptyMekaProviderHubCatalogSnapshot(),
        status: 'ready',
        fetchedAt: 5000,
        assignedGroup: { groupId: 'g-eng', name: 'Engineering Pool', status: 'open' },
        sharedSources: [
          {
            sourceId: 'mhs_share_openai',
            ownerPersonId: 2,
            ownerName: 'Alice',
            hostDeviceId: 'dev-alice',
            hostDeviceName: 'Alice Mac',
            localProviderId: 'openai',
            providerName: 'OpenAI',
            providerKind: 'subscription',
            cindyShareId: 'sh-1',
            deviceKey: 'share:sh-1',
            bindMode: 'share',
            membershipState: 'synced',
            hostOnline: true,
            sourceStatus: 'open',
            models: [
              {
                modelId: 'm1',
                modelKey: 'gpt-5.4',
                displayName: 'GPT-5.4',
                agents: { codex: { wireModelId: 'gpt-5.4' } },
                effectiveStatus: 'open',
              },
            ],
          },
          {
            sourceId: 'mhs_own_acp',
            ownerPersonId: 1,
            ownerName: 'Self',
            hostDeviceId: 'dev-oregon',
            hostDeviceName: 'Oregon',
            localProviderId: 'acp-plugin:ag:agy',
            providerName: 'Antigravity',
            providerKind: 'plugin',
            cindyShareId: null,
            deviceKey: 'dev-oregon',
            bindMode: 'own_device',
            membershipState: 'self_account',
            hostOnline: true,
            sourceStatus: 'open',
            models: [],
          },
        ],
      };
      mekaHubTesting.setSnapshot(catalog);

      const sampleRows: ProviderTaskRow[] = [
        {
          session: {
            id: 'sess-running-1',
            title: 'Remote Codex Run',
            agentKind: 'codex',
            status: 'active',
            model: 'gpt-5.4',
            providerId: 'openai',
            agentDeviceId: 'share:sh-1',
            updatedAt: '2026-12-28T10:00:00Z',
          } as Session,
          status: 'running',
          activityAt: '2026-12-28T10:00:00Z',
          agentKind: 'codex',
          currentModel: { modelName: 'GPT-5.4' },
          filterModel: { modelName: 'GPT-5.4' },
          routeSourceKey: shareSourceKey,
        },
        {
          session: {
            id: 'sess-idle-2',
            title: 'Oregon ACP Task',
            agentKind: 'acp' as Session['agentKind'],
            status: 'active',
            model: 'gemini-3-pro',
            providerId: 'acp-plugin:ag:agy',
            agentDeviceId: 'dev-oregon',
            updatedAt: '2026-12-28T09:00:00Z',
          } as Session,
          status: 'idle',
          activityAt: '2026-12-28T09:00:00Z',
          agentKind: 'acp',
          currentModel: { modelName: 'Gemini 3 Pro' },
          filterModel: { modelName: 'Gemini 3 Pro' },
          routeSourceKey: ownSourceKey,
        },
      ];
      mekaHubTasksMock.usage = {
        rows: sampleRows,
        summary: providerTaskSummary(sampleRows),
      };

      const mekaProvider = {
        ...makeProvider('meka', 'Cindy Meka', 'builtin'),
        auth: { method: 'managed' },
        connected: true,
      } as unknown as ProviderView;
      const receivedShares = [makeReceivedShare('sh-1', 'openai', 'Alice OpenAI', 'Alice')];

      renderProvidersSection({
        providers: branch === 'builtin' ? [mekaProvider] : [makeProvider('openai', 'OpenAI')],
        receivedShares,
      });

      if (branch === 'standalone') {
        const entry = screen.getByTestId('meka-provider-hub-rail-entry');
        fireEvent.click(within(entry).getByRole('button'));
      }

      expect(mekaHubTasksMock.lastSourceKeys.has(shareSourceKey)).toBe(true);
      expect(mekaHubTasksMock.lastSourceKeys.has(ownSourceKey)).toBe(true);
      expect(mekaHubTasksMock.lastSourceKeys.has(modelGroupSourceKey({ providerId: 'meka' }))).toBe(true);

      const pillButton = document.querySelector<HTMLButtonElement>('[data-provider-tasks-pill] button');
      expect(pillButton).not.toBeNull();
      expect(pillButton!.querySelector('.session-status-breathing')).not.toBeNull();

      fireEvent.click(pillButton!);
      expect(screen.getByText('settings.providers.tasksInUse.title:{"provider":"Cindy Meka"}')).toBeTruthy();
      expect(document.querySelectorAll('[data-route-task-source-group]')).toHaveLength(2);
      expect(screen.getByText('Remote Codex Run')).toBeTruthy();
      expect(screen.getByText('Oregon ACP Task')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'settings.providers.tasksInUse.close' }));

      const shareEntryBtn = screen.getByTestId('provider-share-entry');
      expect(shareEntryBtn).toBeTruthy();
      fireEvent.click(shareEntryBtn);

      const subpage = await screen.findByTestId('meka-hub-share-manage-page');
      expect(subpage).toBeTruthy();
      expect(screen.getByTestId('meka-hub-share-manage-sources').textContent).toBe('2');
      expect(screen.getByTestId('meka-hub-share-manage-received').textContent).toBe('1');

      fireEvent.click(screen.getByTestId('meka-hub-share-manage-back'));
      await waitFor(() => {
        expect(screen.queryByTestId('meka-hub-share-manage-page')).toBeNull();
      });
      expect(screen.getByTestId('meka-provider-hub-settings-section')).toBeTruthy();
    },
  );

  it('normalizes own_device sources matching selfDeviceId for task keys and local pending share counts without double counting', () => {
    setCurrentAuthDeviceId('dev-self');
    const localOpenAiKey = modelGroupSourceKey({ providerId: 'openai' });
    const localAcpKey = modelGroupSourceKey({ providerId: 'acp-plugin:ag:agy' });
    const remoteAnthropicKey = modelGroupSourceKey({ providerId: 'anthropic', agentDeviceId: 'dev-remote' });

    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 6000,
      assignedGroup: { groupId: 'g-eng', name: 'Engineering Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'mhs_self_own_openai',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-self',
          hostDeviceName: 'Self Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: null,
          deviceKey: 'dev-self',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'mhs_local_self_openai',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-self',
          hostDeviceName: 'Self Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: null,
          deviceKey: 'local_self',
          bindMode: 'local_self',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'mhs_self_own_acp',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-self',
          hostDeviceName: 'Self Mac',
          localProviderId: 'acp-plugin:ag:agy',
          providerName: 'Antigravity',
          providerKind: 'plugin',
          cindyShareId: null,
          deviceKey: 'dev-self',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'mhs_remote_own_anthropic',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-remote',
          hostDeviceName: 'Studio Mac',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'api',
          cindyShareId: null,
          deviceKey: 'dev-remote',
          bindMode: 'own_device',
          membershipState: 'self_account',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);

    const localSelfTaskRow: ProviderTaskRow = {
      session: {
        id: 'sess-self-acp',
        title: 'Local Self ACP Task',
        agentKind: 'acp' as Session['agentKind'],
        status: 'active',
        model: 'gemini-3-pro',
        providerId: 'acp-plugin:ag:agy',
        agentDeviceId: 'dev-self',
        updatedAt: '2026-12-28T11:00:00Z',
      } as Session,
      status: 'running',
      activityAt: '2026-12-28T11:00:00Z',
      agentKind: 'acp',
      currentModel: { modelName: 'Gemini 3 Pro' },
      filterModel: { modelName: 'Gemini 3 Pro' },
      routeSourceKey: localAcpKey,
    };
    mekaHubTasksMock.usage = {
      rows: [localSelfTaskRow],
      summary: providerTaskSummary([localSelfTaskRow]),
    };

    const makePending = (
      id: string,
      providerId: string,
      hostDeviceId?: string,
    ): ProviderSharePendingRequest => ({
      request: {
        requestId: id,
        pairingCode: `code-${id}`,
        createdAt: '2026-12-28T10:00:00Z',
        expiresAt: '2026-12-29T10:00:00Z',
        displayName: `User ${id}`,
        avatarUrl: null,
        region: 'cn',
      },
      share: { shareId: `sh-${id}`, providerId, providerLabel: providerId },
      ...(hostDeviceId ? { hostDeviceId } : {}),
    });

    const pendingShareRequests: ProviderSharePendingRequest[] = [
      makePending('req-openai-1', 'openai'),
      makePending('req-openai-2', 'openai'),
      makePending('req-acp-1', 'acp-plugin:ag:agy'),
      makePending('req-remote-1', 'anthropic', 'dev-remote'),
    ];

    const mekaProvider = {
      ...makeProvider('meka', 'Cindy Meka', 'builtin'),
      auth: { method: 'managed' },
      connected: true,
    } as unknown as ProviderView;

    renderProvidersSection({
      providers: [mekaProvider],
      pendingShareRequests,
    });

    expect(mekaHubTasksMock.lastSourceKeys.has(localOpenAiKey)).toBe(true);
    expect(mekaHubTasksMock.lastSourceKeys.has(localAcpKey)).toBe(true);
    expect(mekaHubTasksMock.lastSourceKeys.has(remoteAnthropicKey)).toBe(true);
    expect(
      mekaHubTasksMock.lastSourceKeys.has(
        modelGroupSourceKey({ providerId: 'openai', agentDeviceId: 'dev-self' }),
      ),
    ).toBe(false);
    expect(
      mekaHubTasksMock.lastSourceKeys.has(
        modelGroupSourceKey({ providerId: 'acp-plugin:ag:agy', agentDeviceId: 'dev-self' }),
      ),
    ).toBe(false);

    const pillButton = document.querySelector<HTMLButtonElement>('[data-provider-tasks-pill] button');
    expect(pillButton).not.toBeNull();
    fireEvent.click(pillButton!);
    expect(screen.getByText('Antigravity · Self Mac')).toBeTruthy();
    expect(screen.getByText('Local Self ACP Task')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'settings.providers.tasksInUse.close' }));

    const shareEntryBtn = screen.getByTestId('provider-share-entry');
    expect(shareEntryBtn.textContent).toBe('settings.providers.mekaHub.usageManage.title');
    expect(screen.getByTestId('provider-share-entry-dot')).toBeTruthy();
    expect(shareEntryBtn.getAttribute('aria-label')).toContain('providerShare.entry.pending:{"count":4}');
  });

  it('labels the Meka Hub entry button as usage details without pending dot for pure share recipients', () => {
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 7000,
      assignedGroup: { groupId: 'g-guest', name: 'Guest Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'mhs_guest_1',
          ownerPersonId: 9,
          ownerName: 'Owner',
          hostDeviceId: 'dev-host',
          hostDeviceName: 'Host Box',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: 'share-guest-1',
          deviceKey: 'share:share-guest-1',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
      ],
    };
    mekaHubTesting.setSnapshot(catalog);

    renderProvidersSection({
      providers: [makeProvider('openai', 'OpenAI')],
      pendingShareRequests: [
        {
          request: {
            requestId: 'req-unrelated',
            pairingCode: 'code-1',
            createdAt: '2026-12-28T10:00:00Z',
            expiresAt: '2026-12-29T10:00:00Z',
            displayName: 'Bob',
            avatarUrl: null,
            region: 'cn',
          },
          share: { shareId: 'sh-other', providerId: 'anthropic', providerLabel: 'Anthropic' },
        },
      ],
    });

    const railEntry = screen.getByTestId('meka-provider-hub-rail-entry');
    fireEvent.click(within(railEntry).getByRole('button'));

    const entryBtn = screen.getByTestId('provider-share-entry');
    expect(entryBtn.textContent).toBe('providerShare.insights.usageTitle');
    expect(entryBtn.getAttribute('aria-label')).toBeNull();
    expect(screen.queryByTestId('provider-share-entry-dot')).toBeNull();
  });
});
