// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __testing as dataOwnerTesting,
  setDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { resetMekaHubSourceQuotasCacheForTest } from '@/hooks/useMekaHubSourceQuotas';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../../shared/mekaProviderHub';
import { MekaProviderHubDetailSection } from '../MekaProviderHubDetailSection';

const deviceLinkMock = vi.hoisted(() => ({
  linkStatus: 'online' as 'stopped' | 'connecting' | 'online' | null,
  connectionIssue: null as { code?: string; message?: string } | null,
  selfDeviceId: 'dev-self' as string | null,
  devices: [] as Array<{ deviceId: string; online: boolean; isSelf?: boolean }>,
  selectableDevices: [] as Array<{ deviceId: string; online: boolean }>,
  selectableDevicesLoaded: false,
}));

vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkConnectionStatus: () => ({
    linkStatus: deviceLinkMock.linkStatus,
    connectionIssue: deviceLinkMock.connectionIssue,
    selfDeviceId: deviceLinkMock.selfDeviceId,
  }),
  useDeviceLinkDeviceList: () => deviceLinkMock.devices,
}));

vi.mock('@/hooks/useControllableDevices', () => ({
  useSelectableDevices: () => ({
    devices: deviceLinkMock.selectableDevices,
    loaded: deviceLinkMock.selectableDevicesLoaded,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

afterEach(() => {
  cleanup();
  resetMekaHubSourceQuotasCacheForTest();
  dataOwnerTesting.reset();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  deviceLinkMock.linkStatus = 'online';
  deviceLinkMock.connectionIssue = null;
  deviceLinkMock.selfDeviceId = 'dev-self';
  deviceLinkMock.devices = [];
  deviceLinkMock.selectableDevices = [];
  deviceLinkMock.selectableDevicesLoaded = false;
});

function buildSampleCatalog(): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    assignedGroup: {
      groupId: 'mhg_default',
      name: 'Engineering Pool',
      status: 'open',
    },
    sub2apiPolicy: {
      models: [
        { modelId: 's1', modelKey: 'gpt-5.4', displayName: 'GPT-5.4', effectiveStatus: 'paused' },
      ],
    },
    sharedSources: [
      {
        sourceId: 'mhs_1',
        ownerPersonId: 1,
        ownerName: 'Alice',
        hostDeviceId: 'dev-1',
        hostDeviceName: 'Alice Workstation',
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
                efforts: ['low', 'medium', 'high'],
              },
              pi: {
                wireModelId: 'anthropic/claude-sonnet-4-5',
                contextWindow: 200_000,
                efforts: ['high', 'max'],
              },
            },
            effectiveStatus: 'open',
          },
          {
            modelId: 'm2',
            modelKey: 'claude-opus-4',
            displayName: 'Claude Opus 4',
            agents: {
              'claude-code': {
                wireModelId: 'claude-opus-4',
                contextWindow: 1_000_000,
              },
            },
            effectiveStatus: 'paused',
          },
          {
            modelId: 'm3',
            modelKey: 'claude-closed',
            displayName: 'Claude Closed',
            agents: {
              'claude-code': { wireModelId: 'claude-closed' },
            },
            effectiveStatus: 'closed',
          },
        ],
      },
      {
        sourceId: 'mhs_plugin',
        ownerPersonId: 3,
        ownerName: 'Carol',
        hostDeviceId: 'dev-3',
        hostDeviceName: 'Carol Studio',
        localProviderId: 'acp-plugin:antigravity:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
        cindyShareId: 'sh-plugin',
        deviceKey: 'share:sh-plugin',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'm_acp',
            modelKey: 'gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            agents: {
              acp: {
                wireModelId: 'gemini-2.5-pro',
                contextWindow: 1_048_576,
                efforts: ['low', 'high', 'custom_tier'],
              },
            },
            effectiveStatus: 'open',
          },
        ],
      },
    ],
    managedShareIds: ['sh-1', 'sh-plugin'],
  };
}

describe('MekaProviderHubDetailSection', () => {
  it('renders flat ReadOnlyProviderModelSection rows without badge clutter and wires icon refresh', () => {
    const onRefresh = vi.fn();
    const catalog = buildSampleCatalog();

    const { rerender } = render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.queryByTestId('meka-provider-hub-source-summary')).toBeNull();
    expect(screen.queryByTestId('meka-provider-hub-settings-plugin-badge')).toBeNull();

    const list = screen.getByTestId('meka-provider-hub-settings-model-list');
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(screen.queryByText('Claude Closed')).toBeNull();
    expect(rows[0]!.textContent).toContain('Claude Sonnet 4.5');
    expect(rows[0]!.textContent).toContain('claude-sonnet-4-5 · 200K · Anthropic · Alice Workstation');
    expect(rows[1]!.textContent).toContain('Claude Opus 4');
    expect(rows[1]!.textContent).toContain('claude-opus-4 · 1M · Anthropic · Alice Workstation');
    expect(rows[2]!.textContent).toContain('Gemini 2.5 Pro');
    expect(rows[2]!.textContent).toContain('gemini-2.5-pro · 1M · Antigravity · Carol Studio');

    const statuses = screen
      .getAllByTestId('meka-provider-hub-settings-model-status')
      .map((el) => el.textContent);
    expect(statuses).toEqual(['newChat.modelSelector.mekaHub.statusPaused']);

    const refreshBtn = screen.getByTestId('meka-provider-hub-refresh-button');
    expect((refreshBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(refreshBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    rerender(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing
        onRefresh={onRefresh}
      />,
    );
    expect((screen.getByTestId('meka-provider-hub-refresh-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('filters models via SearchInput by displayName, wireModelId, brand, and provider name', () => {
    const catalog = buildSampleCatalog();
    render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    const searchInput = screen.getByLabelText('settings.providers.models.search') as HTMLInputElement;

    fireEvent.change(searchInput, { target: { value: 'anthropic/claude-sonnet-4-5' } });
    expect(within(screen.getByTestId('meka-provider-hub-settings-model-list')).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Claude Sonnet 4.5')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'Antigravity' } });
    expect(within(screen.getByTestId('meka-provider-hub-settings-model-list')).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Gemini 2.5 Pro')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'Google' } });
    expect(within(screen.getByTestId('meka-provider-hub-settings-model-list')).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Gemini 2.5 Pro')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'non-existent-model-xyz' } });
    expect(screen.queryByTestId('meka-provider-hub-settings-model-list')).toBeNull();
    expect(screen.getByTestId('meka-provider-hub-search-empty')).toBeTruthy();
  });

  it('shows concrete catalog error details, per-source diagnostics, and retry actions', () => {
    const onRefresh = vi.fn();
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'error',
      fetchedAt: 2000,
      error: 'ERR_PSB_503: upstream gateway timeout',
      assignedGroup: {
        groupId: 'mhg_ops',
        name: 'Ops Pool',
        status: 'open',
      },
      sharedSources: [
        {
          sourceId: 'src_offline',
          ownerPersonId: 10,
          ownerName: 'Bob',
          hostDeviceId: 'dev-bob',
          hostDeviceName: 'Bob Desktop',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'api',
          cindyShareId: 'sh-bob',
          deviceKey: 'share:sh-bob',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: false,
          sourceStatus: 'open',
          lastError: 'E_PEER_OFFLINE: websocket closed',
          models: [],
        },
        {
          sourceId: 'src_conflict',
          ownerPersonId: 11,
          ownerName: 'Dana',
          hostDeviceId: 'dev-dana',
          hostDeviceName: 'Dana Mini',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription',
          cindyShareId: 'sh-dana',
          deviceKey: 'share:sh-dana',
          bindMode: 'share',
          membershipState: 'manual_conflict',
          hostOnline: true,
          sourceStatus: 'open',
          lastError: 'PROVIDER_SHARE_ALREADY_MEMBER',
          models: [],
        },
        {
          sourceId: 'src_paused',
          ownerPersonId: 12,
          ownerName: 'Eve',
          hostDeviceId: 'dev-eve',
          hostDeviceName: 'Eve Mac',
          localProviderId: 'google',
          providerName: 'Google',
          providerKind: 'api',
          cindyShareId: 'sh-eve',
          deviceKey: 'share:sh-eve',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'paused',
          models: [],
        },
      ],
      managedShareIds: ['sh-bob', 'sh-dana', 'sh-eve'],
    };

    render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByTestId('meka-provider-hub-error-notice')).toBeTruthy();
    expect(screen.getByTestId('meka-provider-hub-error-detail').textContent).toBe(
      'ERR_PSB_503: upstream gateway timeout',
    );

    const diagnostics = screen.getByTestId('meka-provider-hub-source-diagnostics');
    expect(within(diagnostics).getAllByTestId('meka-provider-hub-source-diagnostic-item')).toHaveLength(3);
    expect(screen.getByText('E_PEER_OFFLINE: websocket closed')).toBeTruthy();
    expect(screen.getByText('PROVIDER_SHARE_ALREADY_MEMBER')).toBeTruthy();

    fireEvent.click(screen.getByTestId('meka-provider-hub-error-retry-button'));
    fireEvent.click(screen.getByTestId('meka-provider-hub-diagnostics-retry-button'));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('renders unassigned group guidance when no group is assigned and paused notice when group is paused', () => {
    const unassigned: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 2000,
      assignedGroup: null,
      sharedSources: [],
    };
    const { rerender } = render(
      <MekaProviderHubDetailSection
        catalog={unassigned}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByTestId('meka-provider-hub-unassigned-empty')).toBeTruthy();

    rerender(
      <MekaProviderHubDetailSection
        catalog={{
          ...unassigned,
          assignedGroup: { groupId: 'mhg_p', name: 'Beta Group', status: 'paused' },
        }}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByTestId('meka-provider-hub-settings-group-paused')).toBeTruthy();
  });

  it('marks all models as paused when assignedGroup is paused', () => {
    const base = buildSampleCatalog();
    const pausedGroupCatalog: MekaProviderHubCatalogSnapshot = {
      ...base,
      assignedGroup: {
        groupId: 'mhg_default',
        name: 'Engineering Pool',
        status: 'paused',
      },
    };

    render(
      <MekaProviderHubDetailSection
        catalog={pausedGroupCatalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByTestId('meka-provider-hub-settings-group-paused')).toBeTruthy();
    const statuses = screen
      .getAllByTestId('meka-provider-hub-settings-model-status')
      .map((el) => el.textContent);
    expect(statuses).toEqual([
      'newChat.modelSelector.mekaHub.statusPaused',
      'newChat.modelSelector.mekaHub.statusPaused',
      'newChat.modelSelector.mekaHub.statusPaused',
    ]);
  });

  it('renders shared source quotas via embedded QuotaHoverCard, disabled notice, and per-model remaining quota', () => {
    const nowMs = Date.now();
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: nowMs,
      assignedGroup: { groupId: 'mhg_quota', name: 'Quota Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'src_q_openai',
          ownerPersonId: 1,
          ownerName: 'Alice',
          hostDeviceId: 'dev-alice',
          hostDeviceName: 'Alice Studio',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: 'sh-q-openai',
          deviceKey: 'share:sh-q-openai',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          quotaSummary: {
            state: 'available',
            updatedAt: nowMs,
            windows: [
              {
                kind: 'week',
                label: null,
                remainingPercent: 78,
                resetsAt: new Date(nowMs + 3 * 24 * 60 * 60 * 1000).toISOString(),
                windowMinutes: 10080,
                models: [],
              },
            ],
          },
          models: [
            {
              modelId: 'm_q_gpt',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4' } },
              effectiveStatus: 'open',
            },
          ],
        },
        {
          sourceId: 'src_q_disabled',
          ownerPersonId: 2,
          ownerName: 'Bob',
          hostDeviceId: 'dev-bob',
          hostDeviceName: 'Bob Mac',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription',
          cindyShareId: 'sh-q-disabled',
          deviceKey: 'share:sh-q-disabled',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          quotaSummary: {
            state: 'disabled',
            updatedAt: nowMs,
            windows: [],
          },
          models: [
            {
              modelId: 'm_q_claude',
              modelKey: 'claude-sonnet-4-6',
              displayName: 'Claude Sonnet 4.6',
              agents: { 'claude-code': { wireModelId: 'claude-sonnet-4-6' } },
              effectiveStatus: 'open',
            },
          ],
        },
      ],
      managedShareIds: ['sh-q-openai', 'sh-q-disabled'],
    };

    render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    const quotaSection = screen.getByTestId('meka-provider-hub-source-quotas');
    expect(quotaSection).toBeTruthy();

    const cards = screen.getAllByTestId('meka-provider-hub-source-quota-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('78');
    expect(screen.getByTestId('meka-provider-hub-source-quota-disabled').textContent).toBe(
      'providerShare.insights.notShared',
    );
    expect(cards[1]!.querySelector('[role="progressbar"]')).toBeNull();

    const modelQuotas = screen.getAllByTestId('meka-provider-hub-settings-model-quota');
    expect(modelQuotas).toHaveLength(1);
    expect(modelQuotas[0]!.textContent).toContain('78%');
  });

  it('omits disabled quota cards for paused, offline, or closed sources', () => {
    const nowMs = Date.now();
    const disabledSummary = {
      state: 'disabled' as const,
      updatedAt: nowMs,
      windows: [],
    };
    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: nowMs,
      assignedGroup: { groupId: 'mhg_non_ready', name: 'Mixed Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'src_paused_disabled',
          ownerPersonId: 1,
          ownerName: 'Alice',
          hostDeviceId: 'dev-a',
          hostDeviceName: 'Alice Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI',
          providerKind: 'subscription',
          cindyShareId: 'sh-paused-d',
          deviceKey: 'share:sh-paused-d',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'paused',
          quotaSummary: disabledSummary,
          models: [],
        },
        {
          sourceId: 'src_offline_disabled',
          ownerPersonId: 2,
          ownerName: 'Bob',
          hostDeviceId: 'dev-b',
          hostDeviceName: 'Bob PC',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription',
          cindyShareId: 'sh-offline-d',
          deviceKey: 'share:sh-offline-d',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: false,
          sourceStatus: 'open',
          quotaSummary: disabledSummary,
          models: [],
        },
        {
          sourceId: 'src_closed_disabled',
          ownerPersonId: 3,
          ownerName: 'Cara',
          hostDeviceId: 'dev-c',
          hostDeviceName: 'Cara Mini',
          localProviderId: 'xai',
          providerName: 'xAI',
          providerKind: 'subscription',
          cindyShareId: 'sh-closed-d',
          deviceKey: 'share:sh-closed-d',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'closed',
          quotaSummary: disabledSummary,
          models: [],
        },
      ],
      managedShareIds: ['sh-paused-d', 'sh-offline-d', 'sh-closed-d'],
    };

    render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('meka-provider-hub-source-quotas')).toBeNull();
    expect(screen.queryByTestId('meka-provider-hub-source-quota-disabled')).toBeNull();
  });

  it('highlights device_link_stopped and device_unreachable diagnostics while keeping own_device models visible', () => {
    const ownDeviceCatalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: 2000,
      assignedGroup: { groupId: 'mhg_own', name: 'Own Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'src_own_oregon',
          ownerPersonId: 1,
          ownerName: 'Self',
          hostDeviceId: 'dev-oregon',
          hostDeviceName: 'Oregon',
          localProviderId: 'openai',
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
              modelId: 'm_own_1',
              modelKey: 'gpt-5.4',
              displayName: 'GPT-5.4',
              agents: { codex: { wireModelId: 'gpt-5.4' } },
              effectiveStatus: 'open',
            },
          ],
        },
      ],
    };

    deviceLinkMock.linkStatus = 'stopped';
    deviceLinkMock.selectableDevicesLoaded = true;
    deviceLinkMock.selectableDevices = [];

    const { rerender } = render(
      <MekaProviderHubDetailSection
        catalog={ownDeviceCatalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText('GPT-5.4')).toBeTruthy();
    expect(
      screen.getAllByTestId('meka-provider-hub-settings-model-status').map((el) => el.textContent),
    ).toEqual(['newChat.modelSelector.mekaHub.statusDeviceLinkStopped']);
    expect(screen.getByText('settings.providers.mekaHub.diagDeviceLinkStopped')).toBeTruthy();
    expect(screen.getByTestId('meka-provider-hub-source-diagnostic-status').className).toContain(
      'text-[var(--error-fg)]',
    );

    deviceLinkMock.linkStatus = 'online';
    deviceLinkMock.selectableDevicesLoaded = true;
    deviceLinkMock.selectableDevices = [{ deviceId: 'dev-other', online: true }];

    rerender(
      <MekaProviderHubDetailSection
        catalog={ownDeviceCatalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText('GPT-5.4')).toBeTruthy();
    expect(
      screen.getAllByTestId('meka-provider-hub-settings-model-status').map((el) => el.textContent),
    ).toEqual(['newChat.modelSelector.mekaHub.statusDeviceUnreachable']);
    expect(screen.getByText('settings.providers.mekaHub.diagDeviceUnreachable')).toBeTruthy();
    expect(screen.getByTestId('meka-provider-hub-source-diagnostic-status').className).toContain(
      'text-[var(--error-fg)]',
    );
  });

  it('shows account counts for share and own_device pools, expands sanitized per-account details, hides count on disabled, renders static count for PSB-only snapshots, and resets expansion on account switch', async () => {
    const nowMs = Date.now();
    const futureMs = nowMs + 4 * 60 * 60 * 1000;
    const futureSec = Math.floor(futureMs / 1000);

    setDataOwnerGeneration('user-a', 1);

    const providerShareCommand = vi.fn().mockImplementation(async ({ shareId }: { shareId: string }) => {
      if (shareId === 'sh-share-multi') {
        return {
          version: 1,
          capabilities: { quota: true, usage: false },
          status: { quota: 'ready', usage: 'not-requested' },
          quota: {
            group: true,
            partial: true,
            accounts: [
              {
                state: 'ready',
                updatedAt: nowMs,
                windows: [
                  { kind: 'week', label: null, remainingPercent: 85, resetsAt: futureMs, windowMinutes: 10080 },
                ],
                balance: null,
              },
              {
                state: 'unavailable',
                updatedAt: null,
                windows: [],
                balance: null,
              },
            ],
          },
          usage: null,
        };
      }
      return null;
    });

    const deviceLinkInvoke = vi.fn().mockResolvedValue({
      providerId: 'openai',
      configured: true,
      strategy: 'least-used',
      accounts: [
        {
          id: 'own-acct-1',
          identity: 'owner1@example.com',
          directory: '/tmp/a',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'ready',
          usage: {
            codex: {
              buckets: {
                codex: {
                  limitId: 'codex',
                  limitName: null,
                  updatedAt: nowMs,
                  primary: { usedPercent: 10, windowMinutes: 300, resetsAt: futureSec },
                  secondary: null,
                },
              },
              credits: null,
            },
          },
        },
        {
          id: 'own-acct-2',
          identity: 'owner2@example.com',
          directory: '/tmp/b',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'limited',
        },
      ],
    });

    (window as unknown as { electronAPI: unknown }).electronAPI = {
      providerShare: { command: providerShareCommand },
      deviceLink: { invoke: deviceLinkInvoke },
    };

    const catalog: MekaProviderHubCatalogSnapshot = {
      ...createEmptyMekaProviderHubCatalogSnapshot(),
      status: 'ready',
      fetchedAt: nowMs,
      assignedGroup: { groupId: 'mhg_accounts', name: 'Accounts Pool', status: 'open' },
      sharedSources: [
        {
          sourceId: 'src_share_multi',
          ownerPersonId: 1,
          ownerName: 'Alice',
          hostDeviceId: 'dev-alice',
          hostDeviceName: 'Alice Mac',
          localProviderId: 'anthropic',
          providerName: 'Anthropic',
          providerKind: 'subscription',
          cindyShareId: 'sh-share-multi',
          deviceKey: 'share:sh-share-multi',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          models: [],
        },
        {
          sourceId: 'src_own_multi',
          ownerPersonId: 2,
          ownerName: 'Self',
          hostDeviceId: 'dev-own',
          hostDeviceName: 'Own Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI',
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
          sourceId: 'src_psb_static',
          ownerPersonId: 3,
          ownerName: 'Cara',
          hostDeviceId: 'dev-cara',
          hostDeviceName: 'Cara Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI Static',
          providerKind: 'subscription',
          cindyShareId: 'sh-static-only',
          deviceKey: 'share:sh-static-only',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          quotaSummary: {
            state: 'available',
            updatedAt: nowMs,
            accountCount: 3,
            windows: [
              {
                kind: 'week',
                label: null,
                remainingPercent: 60,
                resetsAt: new Date(futureMs).toISOString(),
                windowMinutes: 10080,
                models: [],
              },
            ],
          },
          models: [],
        },
        {
          sourceId: 'src_disabled_count',
          ownerPersonId: 4,
          ownerName: 'Dana',
          hostDeviceId: 'dev-dana',
          hostDeviceName: 'Dana Mac',
          localProviderId: 'openai',
          providerName: 'OpenAI Disabled',
          providerKind: 'subscription',
          cindyShareId: 'sh-disabled-count',
          deviceKey: 'share:sh-disabled-count',
          bindMode: 'share',
          membershipState: 'synced',
          hostOnline: true,
          sourceStatus: 'open',
          quotaSummary: {
            state: 'disabled',
            updatedAt: nowMs,
            accountCount: 4,
            windows: [],
          },
          models: [],
        },
      ],
      managedShareIds: ['sh-share-multi', 'sh-static-only', 'sh-disabled-count'],
    };

    render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByTestId('meka-provider-hub-source-account-toggle')).toHaveLength(2);
    });

    const cards = screen.getAllByTestId('meka-provider-hub-source-quota-card');
    const shareCard = cards.find((c) => c.getAttribute('data-meka-hub-source-id') === 'src_share_multi')!;
    const ownCard = cards.find((c) => c.getAttribute('data-meka-hub-source-id') === 'src_own_multi')!;
    const staticCard = cards.find((c) => c.getAttribute('data-meka-hub-source-id') === 'src_psb_static')!;
    const disabledCard = cards.find((c) => c.getAttribute('data-meka-hub-source-id') === 'src_disabled_count')!;

    const shareToggle = within(shareCard).getByTestId('meka-provider-hub-source-account-toggle');
    expect(shareToggle.textContent).toContain('providerGroup.member.accountCount:{"count":2}');
    expect(shareToggle.getAttribute('aria-expanded')).toBe('false');

    const ownToggle = within(ownCard).getByTestId('meka-provider-hub-source-account-toggle');
    expect(ownToggle.textContent).toContain('providerGroup.member.accountCount:{"count":2}');

    expect(within(staticCard).queryByTestId('meka-provider-hub-source-account-toggle')).toBeNull();
    expect(within(staticCard).getByTestId('meka-provider-hub-source-account-count').textContent).toBe(
      'providerGroup.member.accountCount:{"count":3}',
    );

    expect(within(disabledCard).queryByTestId('meka-provider-hub-source-account-toggle')).toBeNull();
    expect(within(disabledCard).queryByTestId('meka-provider-hub-source-account-count')).toBeNull();

    fireEvent.click(shareToggle);
    expect(shareToggle.getAttribute('aria-expanded')).toBe('true');
    const shareList = within(shareCard).getByTestId('meka-provider-hub-source-account-list');
    expect(within(shareList).getByTestId('meka-provider-hub-source-account-group-note').textContent).toBe(
      'providerShare.insights.groupNote',
    );
    const shareItems = within(shareList).getAllByTestId('meka-provider-hub-source-account-item');
    expect(shareItems).toHaveLength(2);
    expect(shareItems[0]!.textContent).toContain('providerShare.insights.account:{"number":1}');
    expect(shareItems[0]!.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('85');
    expect(shareItems[1]!.textContent).toContain('providerShare.insights.account:{"number":2}');
    expect(shareItems[1]!.querySelector('[role="progressbar"]')).toBeNull();
    expect(
      within(shareItems[1]!).getByTestId('meka-provider-hub-source-account-empty-status').textContent,
    ).toBe('providerShare.insights.unavailable');

    fireEvent.click(ownToggle);
    const ownList = within(ownCard).getByTestId('meka-provider-hub-source-account-list');
    const ownItems = within(ownList).getAllByTestId('meka-provider-hub-source-account-item');
    expect(ownItems).toHaveLength(2);
    expect(ownItems[0]!.textContent).not.toContain('owner1@example.com');
    expect(ownItems[1]!.textContent).not.toContain('owner2@example.com');
    expect(ownItems[1]!.querySelector('[role="progressbar"]')).toBeNull();
    expect(
      within(ownItems[1]!).getByTestId('meka-provider-hub-source-account-empty-status').textContent,
    ).toBe('quotaCard.exhausted');

    act(() => {
      setDataOwnerGeneration('user-b', 2);
    });

    expect(screen.queryByTestId('meka-provider-hub-source-account-list')).toBeNull();
  });
});
