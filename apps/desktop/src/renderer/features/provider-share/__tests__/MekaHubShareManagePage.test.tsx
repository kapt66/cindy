// @vitest-environment jsdom
import type { ProviderShareReceived } from '@cindy/device-link';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  MekaProviderHubCatalogSnapshot,
  MekaProviderHubSharedSource,
} from '../../../../shared/mekaProviderHub';
import type { ProviderShareInsights } from '../../../../shared/providerShareInsights';

const mockState = vi.hoisted(() => ({
  authUser: { name: 'Tester', avatar: null as string | null },
  providers: [] as Array<{ id: string; remoteInvocationEnabled?: boolean }>,
  localPluginEngines: [] as Array<{
    key: string;
    providerId: string;
    remoteUse?: { enabled: boolean };
  }>,
  linkStatus: 'online' as 'online' | 'connecting' | 'stopped',
  allDevices: [] as Array<{
    deviceId: string;
    deviceName?: string;
    online: boolean;
    self?: boolean;
    remoteControlEnabled?: boolean;
  }>,
  selectableDevices: [] as Array<{
    deviceId: string;
    deviceName?: string;
    online: boolean;
    self?: boolean;
    remoteControlEnabled?: boolean;
  }>,
  authDeviceId: 'self-dev' as string | null,
  ownerGeneration: 1,
  providerShareCommand: vi.fn(),
  providerShareManagementCommand: vi.fn(),
  managePageMounts: [] as Array<Record<string, unknown>>,
  usageSectionProps: [] as Array<Record<string, unknown>>,
}));

const stableT = (key: string, params?: Record<string, unknown>) => {
  if (!params) return key;
  const suffix = Object.entries(params)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',');
  return `${key}(${suffix})`;
};

const stableTranslation = {
  t: stableT,
  i18n: { language: 'en' },
};

vi.mock('react-i18next', () => ({
  useTranslation: () => stableTranslation,
}));

vi.mock('@/contexts/AuthContext', () => ({
  useOptionalAuthUser: () => mockState.authUser,
}));

vi.mock('@/contexts/dataOwnerGeneration', () => ({
  getDataOwnerGeneration: () => ({
    dataOwnerId: 'owner-1',
    generation: mockState.ownerGeneration,
  }),
  isDataOwnerGenerationCurrent: (owner: { dataOwnerId: string | null; generation: number }) =>
    owner.dataOwnerId === 'owner-1' && owner.generation === mockState.ownerGeneration,
}));

vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkConnectionStatus: () => ({
    linkStatus: mockState.linkStatus,
    selfDeviceId: mockState.authDeviceId,
  }),
  useDeviceLinkDeviceList: () => mockState.allDevices,
}));

vi.mock('@/hooks/useControllableDevices', () => ({
  useSelectableDevices: () => ({
    devices: mockState.selectableDevices,
    loaded: true,
  }),
}));

vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: mockState.providers }),
}));

vi.mock('@/hooks/usePluginEngines', () => ({
  usePluginEngines: () => mockState.localPluginEngines,
}));

vi.mock('@/lib/authDeviceIdStore', () => ({
  useCurrentAuthDeviceId: () => mockState.authDeviceId,
}));

vi.mock('@/features/provider-group/providerManagement', () => ({
  providerShareManagementCommand: (...args: unknown[]) =>
    mockState.providerShareManagementCommand(...args),
  isProviderManagementOutdated: () => false,
}));

vi.mock('../ProviderShareManagePage', () => ({
  ProviderShareManagePage: (props: Record<string, unknown>) => {
    mockState.managePageMounts.push(props);
    return (
      <div
        data-testid="mock-provider-share-manage-page"
        data-embedded={String(Boolean(props.embedded))}
        data-provider-id={String(props.providerId)}
        data-device-id={String(props.deviceId ?? 'local')}
        data-gate={String(props.gate ?? 'ready')}
      />
    );
  },
}));

vi.mock('../ProviderUsageSection', () => ({
  ProviderUsageSection: (props: Record<string, unknown>) => {
    mockState.usageSectionProps.push(props);
    const sharedUsage = props.sharedUsage as { parties?: unknown[] } | null | undefined;
    return (
      <div
        data-testid="mock-provider-usage-section"
        data-status={String(props.status)}
        data-has-group-config={String(props.groupConfig !== null)}
        data-party-count={String(sharedUsage?.parties?.length ?? 0)}
      />
    );
  },
}));

vi.mock('../ProviderQuotaSection', () => ({
  ProviderQuotaSection: () => <div data-testid="mock-provider-quota-section" />,
}));

import { MekaHubShareManagePage } from '../MekaHubShareManagePage';
import { ProviderShareInsightsSection } from '../ProviderShareInsightsSection';

function makeSource(
  overrides: Partial<MekaProviderHubSharedSource> & { sourceId: string },
): MekaProviderHubSharedSource {
  return {
    ownerPersonId: 1,
    ownerName: 'Owner A',
    hostDeviceId: 'dev-remote',
    hostDeviceName: 'Mac Studio',
    localProviderId: 'anthropic-1',
    providerName: 'Claude Max',
    providerKind: 'subscription',
    cindyShareId: null,
    deviceKey: null,
    bindMode: 'own_device',
    membershipState: 'synced',
    hostOnline: true,
    sourceStatus: 'open',
    lastError: null,
    quotaSummary: null,
    models: [],
    ...overrides,
  };
}

function makeCatalog(sources: MekaProviderHubSharedSource[]): MekaProviderHubCatalogSnapshot {
  return {
    status: 'ready',
    assignedGroup: { groupId: 'g-1', name: 'Default', status: 'open' },
    sub2apiPolicy: { models: [] },
    sharedSources: sources,
    managedShareIds: sources
      .map((s) => s.cindyShareId)
      .filter((id): id is string => Boolean(id)),
    fetchedAt: Date.now(),
    error: null,
  };
}

function makeReceivedShare(
  overrides: Partial<ProviderShareReceived> & { shareId: string },
): ProviderShareReceived {
  return {
    providerId: 'anthropic-shared',
    providerLabel: 'Shared Anthropic',
    hostDeviceId: 'dev-host',
    deviceName: 'Host Mac',
    hostOnline: true,
    hostCapable: true,
    status: 'active',
    memberId: 'member-1',
    owner: { displayName: 'Owner B', avatarUrl: null, region: 'global' },
    ...overrides,
  };
}

function makeInsights(withUsage: boolean): ProviderShareInsights {
  return {
    version: 1,
    capabilities: { quota: true, usage: withUsage },
    status: {
      quota: 'ready',
      usage: withUsage ? 'ready' : 'disabled',
    },
    quota: null,
    usage: withUsage
      ? {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [
            {
              key: 'guest-me',
              displayName: 'Tester',
              avatarUrl: null,
              isYou: true,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 1000,
              days: [
                {
                  day: '2026-10-20',
                  kind: 'anthropic',
                  model: 'claude-sonnet-4-5',
                  turns: 2,
                  inputTokens: 1000,
                  outputTokens: 200,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: { amount: 0.2, currency: 'USD' },
                },
              ],
            },
          ],
        }
      : null,
  };
}

beforeEach(() => {
  mockState.authUser = { name: 'Tester', avatar: null };
  mockState.providers = [{ id: 'anthropic-1', remoteInvocationEnabled: true }];
  mockState.localPluginEngines = [];
  mockState.linkStatus = 'online';
  mockState.authDeviceId = 'self-dev';
  mockState.ownerGeneration = 1;
  mockState.allDevices = [
    { deviceId: 'self-dev', deviceName: 'My Laptop', online: true, self: true, remoteControlEnabled: true },
    { deviceId: 'dev-remote', deviceName: 'Mac Studio', online: true, remoteControlEnabled: true },
    { deviceId: 'dev-offline', deviceName: 'Offline Box', online: false, remoteControlEnabled: false },
  ];
  mockState.selectableDevices = mockState.allDevices.filter((d) => d.online);
  mockState.providerShareCommand = vi.fn().mockResolvedValue(makeInsights(true));
  mockState.providerShareManagementCommand = vi.fn().mockImplementation(async (input, _deviceId) => {
    const action = (input as { action?: string })?.action;
    if (action === 'usage-history') {
      return {
        todayKey: '2026-10-20',
        coverageStart: '2026-10-01',
        self: {
          lastUsedAt: 900,
          days: [
            {
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 1,
              inputTokens: 500,
              outputTokens: 100,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: { amount: 0.1, currency: 'USD' },
            },
          ],
        },
        members: [],
        relays: [],
      };
    }
    if (action === 'owned') {
      return { shares: [] };
    }
    return null;
  });
  mockState.managePageMounts = [];
  mockState.usageSectionProps = [];

  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      providerShare: {
        command: (...args: unknown[]) => mockState.providerShareCommand(...args),
        onChanged: () => () => {},
        onReceivedChanged: () => () => {},
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('MekaHubShareManagePage', () => {
  it('hides SegmentedControl for a single reachable own_device source and mounts ProviderShareManagePage with embedded=true', () => {
    const ownSource = makeSource({
      sourceId: 'src-own',
      bindMode: 'own_device',
      hostDeviceId: 'dev-remote',
    });

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([ownSource])}
        receivedShares={[]}
        onBack={vi.fn()}
      />,
    );

    expect(screen.queryByRole('tablist')).toBeNull();
    const mounted = screen.getByTestId('mock-provider-share-manage-page');
    expect(mounted.getAttribute('data-embedded')).toBe('true');
    expect(mounted.getAttribute('data-provider-id')).toBe('anthropic-1');
    expect(mounted.getAttribute('data-device-id')).toBe('dev-remote');
  });

  it('hides SegmentedControl for a single active share source and initializes ProviderShareInsightsSection with includeUsage=true on first fetch', async () => {
    const shareSource = makeSource({
      sourceId: 'src-share',
      bindMode: 'share',
      cindyShareId: 'share-1',
    });
    const received = makeReceivedShare({ shareId: 'share-1' });

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([shareSource])}
        receivedShares={[received]}
        onBack={vi.fn()}
      />,
    );

    expect(screen.queryByRole('tablist')).toBeNull();
    await waitFor(() => {
      expect(mockState.providerShareCommand).toHaveBeenCalledWith({
        action: 'insights',
        shareId: 'share-1',
        includeUsage: true,
      });
    });
    expect(mockState.providerShareManagementCommand).not.toHaveBeenCalled();
  });

  it('skips RPC for offline own_device and inactive/incapable shares in summary, keeps status=ready on partial failure, and passes groupConfig=null', async () => {
    const ownOk = makeSource({
      sourceId: 'src-own-ok',
      bindMode: 'own_device',
      providerName: 'Claude Local',
      hostDeviceId: 'self-dev',
      hostDeviceName: 'My Laptop',
    });
    const ownOffline = makeSource({
      sourceId: 'src-own-off',
      bindMode: 'own_device',
      providerName: 'Claude Offline',
      hostDeviceId: 'dev-offline',
      hostDeviceName: 'Offline Box',
      hostOnline: false,
    });
    const shareFail = makeSource({
      sourceId: 'src-share-fail',
      bindMode: 'share',
      providerName: 'Codex Failing',
      cindyShareId: 'share-fail',
    });
    const shareUnavail = makeSource({
      sourceId: 'src-share-unavail',
      bindMode: 'share',
      providerName: 'Codex Paused',
      cindyShareId: 'share-paused',
    });

    mockState.providerShareCommand.mockRejectedValue(new Error('network down'));

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([ownOk, ownOffline, shareFail, shareUnavail])}
        receivedShares={[
          makeReceivedShare({ shareId: 'share-fail', status: 'active', hostCapable: true }),
          makeReceivedShare({ shareId: 'share-paused', status: 'paused', hostCapable: true }),
        ]}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByRole('tablist')).toBeTruthy();

    await waitFor(() => {
      const usage = screen.getByTestId('mock-provider-usage-section');
      expect(usage.getAttribute('data-status')).toBe('ready');
      expect(usage.getAttribute('data-has-group-config')).toBe('false');
      expect(usage.getAttribute('data-party-count')).toBe('1');
    });

    expect(mockState.providerShareManagementCommand).toHaveBeenCalledWith(
      {
        action: 'usage-history',
        providerId: 'anthropic-1',
      },
      undefined,
    );
    const calledDevices = mockState.providerShareManagementCommand.mock.calls.map((c) => c[1]);
    expect(calledDevices).not.toContain('dev-offline');

    expect(mockState.providerShareCommand).toHaveBeenCalledTimes(1);
    expect(mockState.providerShareCommand).toHaveBeenCalledWith({
      action: 'insights',
      shareId: 'share-fail',
      includeUsage: true,
    });

    const banner = screen.getByTestId('meka-hub-scope-banner');
    expect(banner.textContent).toContain('included=1,total=4');
    expect(banner.textContent).toContain('offlineCount(count=2)');
    expect(banner.textContent).toContain('failedCount(count=1)');
  });

  it('switches tabs with strict single-tab mounting and short-circuits offline own_device and unavailable share tabs', async () => {
    const ownOffline = makeSource({
      sourceId: 'src-own-off',
      bindMode: 'own_device',
      providerName: 'Offline Claude',
      hostDeviceId: 'dev-offline',
      hostDeviceName: 'Offline Box',
      hostOnline: false,
    });
    const shareUnavailable = makeSource({
      sourceId: 'src-share-unavail',
      bindMode: 'share',
      providerName: 'Old Share',
      hostDeviceName: 'Old Mac',
      cindyShareId: 'share-old',
    });

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([ownOffline, shareUnavailable])}
        receivedShares={[
          makeReceivedShare({ shareId: 'share-old', status: 'active', hostCapable: false }),
        ]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('meka-hub-summary-empty')).toBeTruthy();
    });
    expect(mockState.providerShareCommand).not.toHaveBeenCalled();
    expect(mockState.providerShareManagementCommand).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: 'Offline Claude · Offline Box' }));
    expect(screen.getByTestId('meka-hub-source-offline')).toBeTruthy();
    expect(screen.queryByTestId('mock-provider-share-manage-page')).toBeNull();
    expect(screen.queryByTestId('meka-hub-summary-empty')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'Old Share · Old Mac' }));
    expect(screen.getByTestId('meka-hub-source-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('meka-hub-source-offline')).toBeNull();
  });

  it('renders clean empty summary when all active share sources have usage sharing disabled and reports status=failed only when all fetchable fail', async () => {
    const shareNoUsage1 = makeSource({
      sourceId: 'src-s1',
      bindMode: 'share',
      providerName: 'Share 1',
      cindyShareId: 's1',
    });
    const shareNoUsage2 = makeSource({
      sourceId: 'src-s2',
      bindMode: 'share',
      providerName: 'Share 2',
      cindyShareId: 's2',
    });

    mockState.providerShareCommand.mockResolvedValue(makeInsights(false));

    const { rerender } = render(
      <MekaHubShareManagePage
        catalog={makeCatalog([shareNoUsage1, shareNoUsage2])}
        receivedShares={[
          makeReceivedShare({ shareId: 's1' }),
          makeReceivedShare({ shareId: 's2' }),
        ]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('meka-hub-summary-empty')).toBeTruthy();
    });
    expect(screen.getByTestId('meka-hub-scope-banner').textContent).toContain(
      'notSharedCount(count=2)',
    );
    expect(screen.queryByTestId('mock-provider-usage-section')).toBeNull();

    mockState.providerShareCommand.mockRejectedValue(new Error('rpc failed'));
    rerender(
      <MekaHubShareManagePage
        catalog={makeCatalog([
          makeSource({ sourceId: 'src-f1', bindMode: 'share', cindyShareId: 'f1' }),
          makeSource({ sourceId: 'src-f2', bindMode: 'share', cindyShareId: 'f2' }),
        ])}
        receivedShares={[
          makeReceivedShare({ shareId: 'f1' }),
          makeReceivedShare({ shareId: 'f2' }),
        ]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      const usage = screen.getByTestId('mock-provider-usage-section');
      expect(usage.getAttribute('data-status')).toBe('failed');
    });
  });

  it('discards stale in-flight summary responses when dataOwnerGeneration advances mid-fetch', async () => {
    const resolvers: Array<(value: ProviderShareInsights) => void> = [];
    mockState.providerShareCommand.mockImplementation(
      () =>
        new Promise<ProviderShareInsights>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const share1 = makeSource({ sourceId: 'src-1', bindMode: 'share', cindyShareId: 's1' });
    const share2 = makeSource({ sourceId: 'src-2', bindMode: 'share', cindyShareId: 's2' });

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([share1, share2])}
        receivedShares={[
          makeReceivedShare({ shareId: 's1' }),
          makeReceivedShare({ shareId: 's2' }),
        ]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });

    mockState.ownerGeneration += 1;

    await act(async () => {
      for (const resolve of resolvers) {
        resolve(makeInsights(true));
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('meka-hub-scope-banner')).toBeNull();
    const lastUsage = mockState.usageSectionProps[mockState.usageSectionProps.length - 1];
    expect(lastUsage?.status).toBe('loading');
    expect(lastUsage?.sharedUsage ?? null).toBeNull();
  });

  it('ProviderShareInsightsSection keeps defaultUsageExpanded=false backwards compatible by default', async () => {
    render(
      <ProviderShareInsightsSection
        share={makeReceivedShare({ shareId: 'share-compat' })}
      />,
    );

    await waitFor(() => {
      expect(mockState.providerShareCommand).toHaveBeenCalledWith({
        action: 'insights',
        shareId: 'share-compat',
        includeUsage: false,
      });
    });
  });

  it('does not re-fetch summary RPCs when allDevices or receivedShares references change without changing reachability', async () => {
    const ownSource = makeSource({
      sourceId: 'src-own',
      bindMode: 'own_device',
      hostDeviceId: 'dev-remote',
    });
    const shareSource = makeSource({
      sourceId: 'src-share',
      bindMode: 'share',
      cindyShareId: 'share-1',
    });

    const { rerender } = render(
      <MekaHubShareManagePage
        catalog={makeCatalog([ownSource, shareSource])}
        receivedShares={[makeReceivedShare({ shareId: 'share-1' })]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('meka-hub-scope-banner')).toBeTruthy();
    });

    const shareCallsBefore = mockState.providerShareCommand.mock.calls.length;
    const mgmtCallsBefore = mockState.providerShareManagementCommand.mock.calls.length;

    mockState.allDevices = mockState.allDevices.map((device) => ({ ...device }));
    mockState.selectableDevices = mockState.selectableDevices.map((device) => ({ ...device }));

    rerender(
      <MekaHubShareManagePage
        catalog={makeCatalog([{ ...ownSource }, { ...shareSource }])}
        receivedShares={[makeReceivedShare({ shareId: 'share-1' })]}
        onBack={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockState.providerShareCommand.mock.calls.length).toBe(shareCallsBefore);
    expect(mockState.providerShareManagementCommand.mock.calls.length).toBe(mgmtCallsBefore);
  });

  it('deduplicates owned RPC per host device when multiple sources share the same host in a single summary load', async () => {
    const source1 = makeSource({
      sourceId: 'src-host-1',
      bindMode: 'own_device',
      hostDeviceId: 'dev-remote',
      localProviderId: 'anthropic-1',
      providerName: 'Claude A',
    });
    const source2 = makeSource({
      sourceId: 'src-host-2',
      bindMode: 'own_device',
      hostDeviceId: 'dev-remote',
      localProviderId: 'openai-2',
      providerName: 'OpenAI B',
    });

    render(
      <MekaHubShareManagePage
        catalog={makeCatalog([source1, source2])}
        receivedShares={[]}
        onBack={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('meka-hub-scope-banner')).toBeTruthy();
    });

    const ownedCalls = mockState.providerShareManagementCommand.mock.calls.filter(
      ([input, deviceId]) =>
        (input as { action?: string })?.action === 'owned' && deviceId === 'dev-remote',
    );
    const historyCalls = mockState.providerShareManagementCommand.mock.calls.filter(
      ([input, deviceId]) =>
        (input as { action?: string })?.action === 'usage-history' && deviceId === 'dev-remote',
    );
    expect(ownedCalls).toHaveLength(1);
    expect(historyCalls).toHaveLength(2);
  });

  it('reads remoteUse.enabled from localPluginEngines for local ACP plugin engine sources', () => {
    const pluginProviderId = 'acp-plugin:demo-plugin:engine-1';
    mockState.localPluginEngines = [
      {
        key: 'demo-plugin:engine-1',
        providerId: pluginProviderId,
        remoteUse: { enabled: false },
      },
    ];
    const pluginSource = makeSource({
      sourceId: 'src-plugin-local',
      bindMode: 'local_self',
      hostDeviceId: 'self-dev',
      localProviderId: pluginProviderId,
      providerKind: 'plugin',
    });

    const { rerender } = render(
      <MekaHubShareManagePage
        catalog={makeCatalog([pluginSource])}
        receivedShares={[]}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mock-provider-share-manage-page').getAttribute('data-gate')).toBe(
      'invocation-off',
    );

    mockState.localPluginEngines = [
      {
        key: 'demo-plugin:engine-1',
        providerId: pluginProviderId,
        remoteUse: { enabled: true },
      },
    ];
    rerender(
      <MekaHubShareManagePage
        catalog={makeCatalog([pluginSource])}
        receivedShares={[]}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mock-provider-share-manage-page').getAttribute('data-gate')).toBe(
      'on',
    );
  });
});
