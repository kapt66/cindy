// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../../shared/mekaProviderHub';
import { MekaProviderHubDetailSection } from '../MekaProviderHubDetailSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

afterEach(() => {
  cleanup();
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
  it('renders assigned group header, summary counts, full model metadata, status badges, and refresh loading state', () => {
    const onRefresh = vi.fn();
    const catalog = buildSampleCatalog();

    const { rerender } = render(
      <MekaProviderHubDetailSection
        catalog={catalog}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.queryByTestId('meka-provider-hub-sub2api-paused-notice')).toBeNull();
    expect(
      screen.getByText('newChat.modelSelector.mekaHub.assignedGroupLabel:{"name":"Engineering Pool"}'),
    ).toBeTruthy();

    const summary = screen.getByTestId('meka-provider-hub-source-summary');
    expect(summary.textContent).toContain('settings.providers.mekaHub.summaryOnline:{"count":2}');
    expect(summary.textContent).toContain('settings.providers.models.modelCount:{"count":3}');

    const models = screen.getAllByTestId('meka-provider-hub-settings-model');
    expect(models).toHaveLength(3);
    expect(screen.queryByText('Claude Closed')).toBeNull();
    expect(screen.getByTestId('meka-provider-hub-settings-plugin-badge').textContent).toBe(
      'settings.providers.mekaHub.pluginKindBadge',
    );
    expect(screen.getByText('Antigravity')).toBeTruthy();

    const wireIds = screen
      .getAllByTestId('meka-provider-hub-settings-model-wire-id')
      .map((el) => el.textContent);
    expect(wireIds).toEqual([
      'claude-sonnet-4-5 · anthropic/claude-sonnet-4-5',
      'claude-opus-4',
      'gemini-2.5-pro',
    ]);

    const contexts = screen
      .getAllByTestId('meka-provider-hub-settings-model-context')
      .map((el) => el.textContent);
    expect(contexts).toEqual(['200K', '1M', '1M']);

    const efforts = screen
      .getAllByTestId('meka-provider-hub-settings-model-efforts')
      .map((el) => el.textContent);
    expect(efforts[0]).toContain('effortLevels.low');
    expect(efforts[0]).toContain('effortLevels.medium');
    expect(efforts[0]).toContain('effortLevels.high');
    expect(efforts[0]).toContain('effortLevels.max');
    expect(efforts[1]).toContain('effortLevels.low:{"defaultValue":"low"}');
    expect(efforts[1]).toContain('effortLevels.high:{"defaultValue":"high"}');
    expect(efforts[1]).toContain('effortLevels.custom_tier:{"defaultValue":"custom_tier"}');

    const statuses = screen
      .getAllByTestId('meka-provider-hub-settings-model-status')
      .map((el) => el.textContent);
    expect(statuses).toEqual([
      'settings.providers.mekaHub.modelOpen',
      'newChat.modelSelector.mekaHub.statusPaused',
      'settings.providers.mekaHub.modelOpen',
    ]);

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
    expect(screen.getAllByTestId('meka-provider-hub-settings-model')).toHaveLength(1);
    expect(screen.getByText('Claude Sonnet 4.5')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'Antigravity' } });
    expect(screen.getAllByTestId('meka-provider-hub-settings-model')).toHaveLength(1);
    expect(screen.getByText('Gemini 2.5 Pro')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'Google' } });
    expect(screen.getAllByTestId('meka-provider-hub-settings-model')).toHaveLength(1);
    expect(screen.getByText('Gemini 2.5 Pro')).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: 'non-existent-model-xyz' } });
    expect(screen.queryAllByTestId('meka-provider-hub-settings-model')).toHaveLength(0);
    expect(screen.getByTestId('meka-provider-hub-search-empty')).toBeTruthy();
  });

  it('shows concrete catalog error details, per-source diagnostics, summary counts, and retry actions', () => {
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

    expect(screen.getByTestId('meka-provider-hub-error-detail').textContent).toBe(
      'ERR_PSB_503: upstream gateway timeout',
    );
    fireEvent.click(screen.getByTestId('meka-provider-hub-error-retry-button'));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const summary = screen.getByTestId('meka-provider-hub-source-summary');
    expect(summary.textContent).toContain('settings.providers.mekaHub.summaryPaused:{"count":1}');
    expect(summary.textContent).toContain('settings.providers.mekaHub.summaryIssue:{"count":2}');

    const diagnosticItems = screen.getAllByTestId('meka-provider-hub-source-diagnostic-item');
    expect(diagnosticItems).toHaveLength(3);
    const rawErrors = screen
      .getAllByTestId('meka-provider-hub-source-diagnostic-error')
      .map((el) => el.textContent);
    expect(rawErrors).toEqual([
      'E_PEER_OFFLINE: websocket closed',
      'PROVIDER_SHARE_ALREADY_MEMBER',
    ]);

    fireEvent.click(screen.getByTestId('meka-provider-hub-diagnostics-retry-button'));
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('renders unassigned group guidance when no group is assigned and paused badge when group is paused', () => {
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

  it('marks all sources and models as paused in summary and list when assignedGroup is paused', () => {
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
    const summary = screen.getByTestId('meka-provider-hub-source-summary');
    expect(summary.textContent).toContain('settings.providers.mekaHub.summaryPaused:{"count":2}');
    expect(summary.textContent).not.toContain('settings.providers.mekaHub.summaryOnline');

    const statuses = screen
      .getAllByTestId('meka-provider-hub-settings-model-status')
      .map((el) => el.textContent);
    expect(statuses).toEqual([
      'newChat.modelSelector.mekaHub.statusPaused',
      'newChat.modelSelector.mekaHub.statusPaused',
      'newChat.modelSelector.mekaHub.statusPaused',
    ]);
  });
});
