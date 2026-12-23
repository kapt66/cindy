// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { __resetForTest as resetRecent, recordRecentModel } from '../state/recentModels';
import { __resetForTest as resetFavorites } from '../state/modelFavorites';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({ useOptionalDataOwnerGeneration: () => 0, useOptionalAuthUser: () => null, useOptionalAuthDeviceId: () => null }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) => {
      const translations: Record<string, string> = {
        'settings.providers.xd.title': 'Cindy AI',
        'newChat.modelSelector.trigger.placeholder': '选择模型',
        'newChat.modelSelector.trigger.aria': `Select model. Current: ${options?.model ?? ''}`,
        'newChat.modelSelector.trigger.ariaWithEffort': `Select model. Current: ${options?.model ?? ''}, effort: ${options?.effort ?? ''}`,
        'newChat.modelSelector.search.noResults': '无匹配模型',
        'newChat.modelSelector.pricing.free': '限时免费',
        'newChat.modelSelector.source.disconnected': '已断开',
      };
      return translations[key] ?? options?.defaultValue ?? (options?.model && key.includes('upstreamApplication.description') ? key + ' ' + options.model : key);
    },
  }),
}));

vi.mock('@/components/ui/popover', async () => {
  const React = await import('react');
  const OpenContext = React.createContext<{
    open: boolean;
    onOpenChange?: (open: boolean) => void;
  }>({ open: true });
  return {
    Popover: ({
      children,
      open,
      onOpenChange,
    }: {
      children: React.ReactNode;
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
    }) =>
      React.createElement(
        OpenContext.Provider,
        { value: { open: open ?? true, onOpenChange } },
        children,
      ),
    PopoverTrigger: ({ children }: { children: React.ReactNode }) => {
      const state = React.useContext(OpenContext);
      const child = children as React.ReactElement<{ onClick?: React.MouseEventHandler }>;
      return React.cloneElement(child, {
        onClick: (event: React.MouseEvent) => {
          child.props.onClick?.(event);
          state.onOpenChange?.(!state.open);
        },
      });
    },
    PopoverAnchor: ({ children }: { children: React.ReactNode }) => children,
    PopoverContent: ({ children }: { children: React.ReactNode }) => {
      const state = React.useContext(OpenContext);
      return state.open
        ? React.createElement('div', { 'data-testid': 'model-options-popover' }, children)
        : null;
    },
  };
});

vi.mock('@/lib/scrollbarAutoHide', () => ({ flashScrollbar: vi.fn() }));

vi.mock('@/hooks/useAgentCapabilities', () => ({
  evictDeviceCapabilities: vi.fn(),
  prefetchDeviceCapabilities: vi.fn(async () => {}),
  useAgentCapabilities: () => ({ capabilities: null, loading: false, error: null }),
}));

vi.mock('@/hooks/useApiKey', () => ({
  useApiKey: () => ({ hasSavedKey: false }),
}));

vi.mock('@/hooks/useConnectedSource', () => ({
  useConnectedSource: () => ({ hasConnectedSource: true, loading: false }),
}));

vi.mock('@/hooks/useModelPricing', () => ({
  useGatewayModelPricing: () => ({}),
  useReferenceModelPricing: () => ({}),
}));

const providersRef = vi.hoisted(() => {
  const codexModel = (id: string, name: string) => ({
    id,
    name,
    contextWindow: 200000,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
  });
  const DEFAULT_PROVIDERS = [
    {
      id: 'xd',
      name: 'Cindy AI',
      source: 'builtin',
      agents: ['codex'],
      auth: { method: 'api-key' },
      routing: { codex: {} },
      connected: true,
      models: { codex: [codexModel('codex/gpt-5.5', 'GPT-5.5')] },
    },
    {
      id: 'custom-litellm',
      name: '自建 LiteLLM',
      source: 'user',
      agents: ['codex'],
      auth: { method: 'api-key' },
      routing: { codex: {} },
      connected: true,
      models: { codex: [codexModel('codex/gpt-5.6-sol', 'codex/gpt-5.6-sol')] },
    },
  ] as unknown[];
  return {
    DEFAULT_PROVIDERS,
    providers: DEFAULT_PROVIDERS,
    remoteProviders: [] as unknown[],
    receivedShares: [] as unknown[],
    selectableDevices: [] as { deviceId: string; name: string; online: boolean }[],
  };
});
vi.mock('@/hooks/useControllableDevices', () => ({
  useSelectableDevices: () => ({ devices: providersRef.selectableDevices, loaded: true }),
}));
vi.mock('@/features/provider-share/providerShareStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/provider-share/providerShareStore')>()),
  useProviderShareReceived: () => ({ received: providersRef.receivedShares, loaded: true }),
}));
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: providersRef.providers, providerOrder: [] }),
}));

vi.mock('@/hooks/useDeviceProviders', () => ({
  evictDeviceProviders: vi.fn(),
  prefetchDeviceProviders: vi.fn(async () => {}),
  useDeviceProviders: () => ({
    providers: providersRef.remoteProviders,
    loading: false,
    error: null,
    unsupported: false,
  }),
}));

vi.mock('@/hooks/useDevicesProviders', () => ({
  useDevicesProviders: (deviceIds: string[]) => new Map(deviceIds.map(deviceId => [
    deviceId, { providers: providersRef.remoteProviders, loading: false, error: null },
  ])),
}));

vi.mock('@/lib/providerModels', () => ({
  providerMonogram: (name: string) => name.slice(0, 1).toUpperCase(),
  isDeviceModelVisible: () => true,
  isLocalOnlyProviderForAgent: () => false,
  filterChatBridgedCodexProviders: (providers: unknown[]) => providers,
  resolveVisibleModelAgentKind: ({ agentKind }: { agentKind: string | null }) =>
    agentKind ?? 'codex',
  selectVisibleModels: () => [],
}));

vi.mock('@/state/modelVisibilityPrefs', () => ({
  isModelEnabled: () => true,
  useModelVisibilityVersion: () => 0,
}));

vi.mock('@/state/providerModelMemory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/state/providerModelMemory')>()),
  useProviderModelMemoryVersion: () => 0,
}));

vi.mock('@/state/deviceLinkModelMirror', () => ({
  useDeviceLinkModelMirrorVersion: () => 0,
}));

import { ModelSelector } from '@/components/new-chat/ModelSelector';
import { useSshCodexProviders } from '@/hooks/useSshCodexProviders';
import { asSshRemoteHostId } from '@/lib/remoteCodexModelHost';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { addModelFavorite, removeModelFavorite } from '@/state/modelFavorites';

const requestProviderModelsAutoRefresh = vi.fn(async () => ({ ok: true as const }));

beforeEach(() => {
  requestProviderModelsAutoRefresh.mockClear();
  providersRef.providers = providersRef.DEFAULT_PROVIDERS;
  providersRef.remoteProviders = [];
  providersRef.receivedShares = [];
  providersRef.selectableDevices = [];
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    maker: { requestProviderModelsAutoRefresh },
  };
});

function renderSelector(
  props: Partial<React.ComponentProps<typeof ModelSelector>> = {},
  withConfirmDialog = false,
) {
  const selector = React.createElement(ModelSelector, { purpose: 'chat',
    modelId: 'codex/gpt-5.5',
    effort: 'high',
    onModelChange: vi.fn(),
    onEffortChange: vi.fn(),
    vendorKey: 'codex',
    currentProviderId: 'xd',
    onProviderChange: vi.fn(),
    ...props,
  });
  return render(
    withConfirmDialog ? <ConfirmDialogProvider>{selector}</ConfirmDialogProvider> : selector,
  );
}

async function openDropdown(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Select model/ }));
  });
}

describe('ModelSelector codex/ key gate scope (#1568)', () => {
  it('keeps custom-provider codex/ models selectable without a saved gateway key', async () => {
    renderSelector();
    await openDropdown();
    fireEvent.click(document.querySelector<HTMLElement>('[data-rail-item="all"]')!);
    const popover = screen.getByTestId('model-options-popover');
    const options = within(popover).getAllByRole('option');
    const customRow = options.find((row) =>
      within(row).queryByText('codex/gpt-5.6-sol'),
    );
    expect(customRow).toBeTruthy();
    expect(customRow?.hasAttribute('aria-disabled')).toBe(false);
  });

  it('still disables XD gateway codex/ models without a saved gateway key', async () => {
    renderSelector();
    await openDropdown();
    const popover = screen.getByTestId('model-options-popover');
    const options = within(popover).getAllByRole('option');
    const gatewayRow = options.find((row) => within(row).queryByText('GPT-5.5'));
    expect(gatewayRow).toBeTruthy();
    expect(gatewayRow?.getAttribute('aria-disabled')).toBe('true');
  });

  it.each([
    ['XD gateway codex/ model keeps budget gradient', 'xd', 'codex/gpt-5.5', 'GPT-5.5', true],
    ['custom user provider codex/ model uses normal text', 'custom-litellm', 'codex/gpt-5.6-sol', 'codex/gpt-5.6-sol', false],
    ['organization provider openai-codex/ model uses normal text', 'org-relay', 'openai-codex/gpt-6.1-terra', 'GPT-6.1 Terra · ChatGPT', false],
  ] as const)('%s', (_label, currentProviderId, modelId, expectedText, expectGradient) => {
    providersRef.providers = [
      ...providersRef.DEFAULT_PROVIDERS,
      {
        id: 'org-relay',
        name: 'T-Relay',
        source: 'organization',
        agents: ['codex'],
        auth: { method: 'api-key' },
        routing: { codex: {} },
        connected: true,
        models: {
          codex: [{
            id: 'openai-codex/gpt-6.1-terra',
            name: 'GPT-6.1 Terra · ChatGPT',
            contextWindow: 200000,
            efforts: ['medium'],
            defaultEffort: 'medium',
          }],
        },
      },
    ];
    try {
      renderSelector({ currentProviderId, modelId });
      const trigger = screen.getByRole('button', { name: /Select model/ });
      const labelSpan = within(trigger).getByText(expectedText);
      const hasGradient = labelSpan.getAttribute('style')?.includes('--model-budget-gradient') ?? false;
      expect(hasGradient).toBe(expectGradient);
    } finally {
      cleanup();
    }
  });
});

it.each([false, true])('offers a connected bare-catalog Meka Codex model independently of the XD key and PSB filter (%s)', async (mekaScoped) => {
  const mekaModelId = 'codex/meka-fixture';
  providersRef.providers = [...providersRef.DEFAULT_PROVIDERS, {
    ...(providersRef.DEFAULT_PROVIDERS[0] as Record<string, unknown>),
    models: { codex: [{ id: 'xd-allowed', name: 'XD allowed', mode: 'chat',
      contextWindow: 128_000, efforts: [], defaultEffort: null }] },
  }, {
    id: 'meka', name: 'Cindy Meka', source: 'builtin', agents: ['codex'], auth: { method: 'managed' },
    routing: { codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' } },
    connected: true,
    models: { codex: [{ id: mekaModelId, name: 'Meka fixture', mode: 'chat',
      opaqueModelId: true, contextWindow: 128_000, efforts: [], effortsUnknown: true, defaultEffort: null }] },
  }];
  const mekaSelected = vi.fn();
  const mekaFavorite = addModelFavorite({ providerId: 'meka', modelId: mekaModelId, agent: 'codex' });
  try {
    renderSelector({
      unifiedPanel: true, unifiedAgents: ['codex'], onUnifiedSelect: mekaSelected,
      mekaModelAllowlist: mekaScoped ? { xd: ['xd-allowed'], 'openai-codex': ['other'] } : null,
    });
    await openDropdown();
    const picker = within(screen.getByTestId('model-options-popover'));
    const search = picker.getByRole('textbox', { name: 'newChat.modelSelector.search.placeholderAll' });
    fireEvent.change(search, { target: { value: 'Meka fixture' } });
    const mekaRows = picker.getAllByRole('option', { name: /Meka fixture/ });
    expect(mekaRows).toHaveLength(2);
    expect(mekaRows.every(row => row.getAttribute('aria-disabled') !== 'true')).toBe(true);
    fireEvent.click(mekaRows[0]!);
    expect(mekaSelected).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'meka', modelId: mekaModelId, engine: 'codex', favoriteUid: mekaFavorite,
    }));
  } finally {
    cleanup();
    removeModelFavorite(mekaFavorite);
  }
});

it('uses the PSB catalog instead of the locally installed agent list', async () => {
  const catalogModel = { mode: 'chat', contextWindow: 128_000, efforts: [], defaultEffort: null };
  providersRef.providers = [
    {
      id: 'meka', name: 'Cindy Meka', source: 'builtin', agents: ['codex'], auth: { method: 'managed' },
      connected: true, routing: { codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' } },
      models: { codex: [{ ...catalogModel, id: 'meka-ready', name: 'Managed PSB' }] },
    },
    ...([
      ['claude-code', 'PSB Claude', 'https://claude.example.test', 'anthropic-messages', 'apiKey'],
      ['pi', 'PSB Pi', 'https://pi.example.test', 'openai-responses', 'apiKey'],
      ['claude-code', 'Local Claude', 'http://127.0.0.1:8080', 'anthropic-messages', 'apiKey'],
      ['codex', 'Chat bridge Codex', 'https://bridge.example.test', 'openai-chat', 'apiKey'],
      ['codex', 'OAuth Codex', 'https://oauth.example.test', 'openai-responses', 'oauth'],
    ] as const).map(([agent, name, upstream, wireProtocol, method], index) => ({
      id: `source-${index}`, name, source: 'user', agents: [agent], auth: { method }, connected: true,
      routing: { [agent]: { upstream, authStrategy: 'api-key-header', wireProtocol } },
      models: { [agent]: [{ ...catalogModel, id: `model-${index}`, name }] },
    })),
  ];
  const onUnifiedSelect = vi.fn();
  try {
    renderSelector({ executionTarget: 'psb-auto-review', unifiedAgents: [], onUnifiedSelect });
    await openDropdown();
    const picker = within(screen.getByTestId('model-options-popover'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-rail-item="all"]')!);
    for (const name of ['Managed PSB', 'PSB Claude', 'PSB Pi']) {
      expect(picker.getByRole('option', { name: new RegExp(name) })).toBeTruthy();
    }
    for (const name of ['Local Claude', 'Chat bridge Codex', 'OAuth Codex']) {
      expect(picker.queryByRole('option', { name: new RegExp(name) })).toBeNull();
    }
    fireEvent.click(picker.getByRole('option', { name: /Managed PSB/ }));
    expect(onUnifiedSelect).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'meka', engine: 'codex', modelId: 'meka-ready' }));
  } finally {
    cleanup();
  }
});

it('shows online shared ACP plugin engines in psb-auto-review and hides offline, paused, or revoked shares', async () => {
  const baseShare = {
    memberId: 'member-1',
    providerId: 'acp-plugin:antigravity:agy',
    providerLabel: 'Antigravity',
    hostDeviceId: 'host-peer',
    deviceName: 'Alice Mac',
    owner: { displayName: 'Alice', avatarUrl: null, region: 'cn' as const },
    status: 'active' as const,
    hostOnline: true,
    hostCapable: true,
  };
  providersRef.receivedShares = [
    { ...baseShare, shareId: 'online-share' },
    { ...baseShare, shareId: 'offline-share', hostOnline: false, hostCapable: false },
    { ...baseShare, shareId: 'paused-share', status: 'paused' as const },
    { ...baseShare, shareId: 'incapable-share', hostCapable: false },
  ];
  const baseEngine = {
    key: 'antigravity:agy',
    providerId: 'acp-plugin:antigravity:agy',
    ghostId: 'antigravity',
    harnessId: 'agy',
    name: 'Antigravity',
    availability: { state: 'available' as const },
    permissionModes: [{ id: 'ask' as const, displayName: 'Ask' }],
    defaultPermissionMode: 'ask' as const,
    remoteUse: { supported: true, enabled: true },
  };
  const onSelectPluginEngine = vi.fn();
  try {
    renderSelector({
      executionTarget: 'psb-auto-review',
      unifiedAgents: [],
      onUnifiedSelect: vi.fn(),
      pluginEngines: {
        engines: [
          { ...baseEngine, deviceId: 'share:online-share', deviceName: 'Alice', models: [{ id: 'gemini-4-neon', displayName: 'Shared Online Neon' }] },
          { ...baseEngine, deviceId: 'share:offline-share', deviceName: 'Bob', models: [{ id: 'gemini-4-offline', displayName: 'Shared Offline Neon' }] },
          { ...baseEngine, deviceId: 'share:paused-share', deviceName: 'Carol', models: [{ id: 'gemini-4-paused', displayName: 'Shared Paused Neon' }] },
          { ...baseEngine, deviceId: 'share:incapable-share', deviceName: 'Dave', models: [{ id: 'gemini-4-incapable', displayName: 'Shared Incapable Neon' }] },
          { ...baseEngine, deviceId: 'share:revoked-share', deviceName: 'Eve', models: [{ id: 'gemini-4-revoked', displayName: 'Shared Revoked Neon' }] },
        ],
        active: null,
        onSelect: onSelectPluginEngine,
      },
    });
    await openDropdown();
    const picker = within(screen.getByTestId('model-options-popover'));
    fireEvent.click(document.querySelector<HTMLElement>('[data-rail-item="all"]')!);
    const onlineOption = picker.getByRole('option', { name: /Shared Online Neon/ });
    expect(onlineOption).toBeTruthy();
    for (const hidden of ['Shared Offline Neon', 'Shared Paused Neon', 'Shared Incapable Neon', 'Shared Revoked Neon']) {
      expect(picker.queryByRole('option', { name: new RegExp(hidden) })).toBeNull();
    }
    fireEvent.click(onlineOption);
    expect(onSelectPluginEngine).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'acp-plugin:antigravity:agy',
      modelId: 'gemini-4-neon',
      deviceId: 'share:online-share',
    }));
  } finally {
    cleanup();
  }
});

it('keeps managed Meka on the local rail when an offered remote copy has the same identity', async () => {
  const meka = {
    id: 'meka', name: 'Cindy Meka', source: 'builtin', agents: ['codex'], auth: { method: 'managed' },
    connected: true, runLocation: 'peer',
    routing: { codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' } },
    models: { codex: [{ id: 'meka-ready', name: 'Managed model', mode: 'chat', contextWindow: 128_000,
      efforts: [], defaultEffort: null, remoteInvocationEnabled: true }] },
  };
  providersRef.providers = [meka];
  providersRef.remoteProviders = [{ ...meka, remoteInvocationEnabled: true }];
  try {
    renderSelector({
      remoteAgent: { devices: [{ deviceId: 'peer', name: 'Peer' }], selectedDeviceId: null },
      unifiedAgents: ['codex'], onUnifiedSelect: vi.fn(),
    });
    await openDropdown();
    const localProviderTab = document.querySelector<HTMLElement>('[data-rail-item="provider:meka"]');
    expect(localProviderTab).toBeTruthy();
    fireEvent.click(localProviderTab!);
    expect(within(screen.getByTestId('model-options-popover')).getByRole('option', { name: /Managed model/ })).toBeTruthy();
  } finally {
    cleanup();
  }
});

it('omits local rail sources that lack models in the selected agent catalog', async () => {
  providersRef.providers = [...providersRef.DEFAULT_PROVIDERS, {
    id: 'meka', name: 'Cindy Meka', source: 'builtin', agents: ['codex'], auth: { method: 'managed' },
    connected: true, routing: { codex: { upstream: '', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' } },
    models: { codex: [{ id: 'meka-ready', name: 'Managed model', contextWindow: 128_000, efforts: [], defaultEffort: null }] },
  }];
  try {
    renderSelector({
      remoteAgent: { devices: [{ deviceId: 'peer', name: 'Peer' }], selectedDeviceId: null },
      unifiedAgents: ['pi'], onUnifiedSelect: vi.fn(),
    });
    await openDropdown();
    expect(document.querySelector('[data-rail-item="provider:meka"]')).toBeNull();
  } finally {
    cleanup();
  }
});

it('refreshes the Meka PSB allowlist every time the picker opens', async () => {
  const refresh = vi.fn();
  renderSelector({ mekaModelAllowlistRefresh: refresh });
  await openDropdown();
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Select model/ }));
  });
  await openDropdown();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('hides a filtered draft default from the model menu and search, but keeps the original choices on zero intersection', async () => {
  const template = {
    contextWindow: 200000,
    efforts: ['high'],
    defaultEffort: 'high',
  };
  providersRef.providers = [{
    ...(providersRef.DEFAULT_PROVIDERS[0] as Record<string, unknown>),
    models: { codex: [
      { ...template, id: 'default-blocked', name: 'Hidden Draft Default' },
      { ...template, id: 'allowed', name: 'Allowed Candidate' },
      { ...template, id: 'paid', name: 'Paid Candidate', availability: 'requires_payment' },
    ] },
  }];
  renderSelector({ modelId: 'default-blocked', mekaModelAllowlist: { xd: ['allowed'], 'openai-codex': ['other'] } });
  await openDropdown();
  const filtered = within(screen.getByTestId('model-options-popover'));
  expect(filtered.getByRole('option', { name: /Allowed Candidate/ })).toBeTruthy();
  expect(filtered.queryByRole('option', { name: /Hidden Draft Default/ })).toBeNull();
  fireEvent.change(filtered.getByRole('textbox'), { target: { value: 'Hidden Draft' } });
  expect(filtered.queryByRole('option', { name: /Hidden Draft Default/ })).toBeNull();
  cleanup();
  renderSelector({ modelId: 'default-blocked', mekaModelAllowlist: { xd: ['paid'], 'openai-codex': ['other'] } });
  await openDropdown();
  const fallback = within(screen.getByTestId('model-options-popover'));
  expect(fallback.getByRole('option', { name: /Hidden Draft Default/ })).toBeTruthy();
  expect(fallback.getByRole('option', { name: /Paid Candidate/ })).toBeTruthy();
});

it('keeps a paid-model cancellation on the current route, then confirms the billing hash route', async () => {
  const originalHref = window.location.href;
  const originalHistoryState = window.history.state;
  vi.useFakeTimers();
  window.location.hash = '#/model-selector';
  const onModelChange = vi.fn();
  const onProviderChange = vi.fn();
  providersRef.providers = [{
    ...(providersRef.DEFAULT_PROVIDERS[1] as Record<string, unknown>),
    models: {
      codex: [{
        id: 'codex/gpt-paid',
        name: 'Paid model',
        contextWindow: 200000,
        efforts: ['high'],
        defaultEffort: 'high',
        availability: 'requires_payment',
      }],
    },
  }];

  try {
    renderSelector({ onModelChange, onProviderChange }, true);
    await openDropdown();
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Paid model/ }));
    });
    expect(window.location.hash).toBe('#/model-selector');
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'commonUi.confirmDialog.cancel',
      }));
    });
    expect(window.location.hash).toBe('#/model-selector');
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /Paid model/ }));
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'newChat.modelSelector.paymentRequired.action',
      }));
    });
    expect(window.location.hash).toBe('#/settings?tab=billing');
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onProviderChange).not.toHaveBeenCalled();
  } finally {
    cleanup();
    vi.useRealTimers();
    window.history.replaceState(originalHistoryState, '', originalHref);
  }
});

const upstreamGuide = { hint: 'Complete model training', description: 'Review the training guide.\nThen submit the application.' };
it.each([
  ['directory', 'https://apply.example.test/22', undefined],
  ['provider', undefined, undefined],
  ['recent', 'https://apply.example.test/22', upstreamGuide],
  ['favorites', 'https://apply.example.test/22', upstreamGuide],
  ['favorites', undefined, { hint: undefined, description: upstreamGuide.description }],
  ['current-in-all', 'https://apply.example.test/22', undefined],
  ['mixed', 'https://apply.example.test/22', undefined],
  ['legacy', 'https://apply.example.test/22', upstreamGuide],
] as const)(
  'shows the application guide in %s (%s)',
  async (view, applyUrl, customGuide) => {
    const originalHref = window.location.href;
    const openExternal = vi.fn(async () => ({ success: true }));
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI = {
      maker: { requestProviderModelsAutoRefresh },
      openExternal,
    };
    window.location.hash = '#/model-selector';
    const onModelChange = vi.fn();
    providersRef.providers = [{
      ...(providersRef.DEFAULT_PROVIDERS[1] as Record<string, unknown>),
      id: 'byok-pool',
      name: 'Pool',
      source: 'organization',
      models: {
        codex: [{
          id: 'codex/gpt-pool',
          name: 'Pool model',
          contextWindow: 200000,
          efforts: ['high'],
          defaultEffort: 'high',
          availability: 'requires_payment',
          upstreamGuide: customGuide,
          upstreamAccess: {
            state: 'requires_application', reason: 'not_listed', ...(applyUrl ? { applyUrl } : {}),
          },
        }, ...(view === 'mixed' ? [{
          id: 'codex/gpt-5.6', name: 'Available model', contextWindow: 200000, efforts: ['high'], defaultEffort: 'high',
        }] : [])],
      },
    }];
    const opensOnlyDescriptionFromFavorites = view === 'favorites' && !applyUrl && Boolean(customGuide?.description);
    const saved = { providerId: 'byok-pool', modelId: 'codex/gpt-pool', agent: 'codex' as const };
    try {
      if (view === 'recent') recordRecentModel(saved);
      if (view === 'favorites') addModelFavorite(saved);
      renderSelector({
        onModelChange,
        ...(view === 'legacy' ? { unifiedPanel: false } : {}),
        ...(opensOnlyDescriptionFromFavorites ? { useMorphPopover: true } : {}),
        ...(view === 'current-in-all' ? { actualRoute: true, modelId: saved.modelId, currentProviderId: saved.providerId } : {}),
      }, true);
      await openDropdown();
      const trigger = opensOnlyDescriptionFromFavorites ? screen.getByRole('button', { name: /Select model/ }) : undefined;
      if (view === 'provider') fireEvent.click(document.querySelector('[data-rail-item="provider:byok-pool"]')!);
      if (view === 'recent' || view === 'favorites') fireEvent.click(document.querySelector('[data-picker-sub-tab=":' + view + '"]')!);
      if (view === 'current-in-all') fireEvent.click(document.querySelector('[data-rail-item="all"]')!);
      const option = screen.getByRole('option', { name: /Pool model/ });
      const grouped = view === 'directory' || view === 'provider' || view === 'current-in-all' || view === 'legacy';
      if (view === 'current-in-all') {
        const providerGroup = screen.getByRole('group', { name: 'Pool' });
        expect(within(providerGroup).getByRole('option', { name: /Pool model/ })).toBe(option);
      }
      if (view === 'mixed') expect(screen.getByRole('option', { name: /Available model/ })).toBeTruthy();
      const guide = document.querySelector('[data-upstream-application-guide="' + (grouped ? 'group' : 'row') + '"]') as HTMLElement;
      expect(guide).toBeTruthy();
      if (customGuide?.hint) expect(within(guide).getByText(customGuide.hint)).toBeTruthy();
      if (opensOnlyDescriptionFromFavorites) {
        expect(within(guide).getByText('newChat.modelSelector.upstreamApplication.customHint')).toBeTruthy();
      }
      expect(option.querySelector('[data-upstream-application-guide]') !== null).toBe(!grouped);
      expect(option.querySelector('[data-payment-required-badge]')).toBeNull();
      const action = within(guide).queryByRole('button', { name: 'newChat.modelSelector.upstreamApplication.action' });
      if (applyUrl) {
        expect(action).toBeTruthy();
        fireEvent.click(action!);
        expect(openExternal).toHaveBeenCalledExactlyOnceWith(applyUrl);
        expect(screen.queryByRole('alertdialog')).toBeNull();
        openExternal.mockClear();
      } else {
        expect(action).toBeNull();
      }
      await act(async () => {
        if (opensOnlyDescriptionFromFavorites) fireEvent.click(option);
        else fireEvent.keyDown(option, { key: 'Enter' });
      });
      const dialog = screen.getByRole('alertdialog');
      expect(within(dialog).getByText('newChat.modelSelector.upstreamApplication.' + (customGuide ? 'customTitle' : 'title'))).toBeTruthy();
      const description = customGuide?.description
        ?? 'newChat.modelSelector.upstreamApplication.' + (applyUrl ? 'description' : 'descriptionNoLink') + ' Pool model';
      expect(dialog.querySelector('[aria-live]')?.textContent ?? dialog.textContent).toContain(description);
      if (opensOnlyDescriptionFromFavorites) {
        const dismiss = within(dialog).getByRole('button', { name: 'newChat.modelSelector.upstreamApplication.dismiss' });
        await waitFor(() => {
          expect(trigger?.getAttribute('aria-expanded')).toBe('false');
          expect(document.activeElement).toBe(dismiss);
        });
      }
      const buttons = within(dialog).getAllByRole('button').map((button) => button.textContent);
      expect(buttons).toEqual(applyUrl
        ? ['newChat.modelSelector.upstreamApplication.dismiss', 'newChat.modelSelector.upstreamApplication.action']
        : ['newChat.modelSelector.upstreamApplication.dismiss']);
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', {
          name: applyUrl
            ? 'newChat.modelSelector.upstreamApplication.action'
            : 'newChat.modelSelector.upstreamApplication.dismiss',
        }));
      });
      expect(openExternal.mock.calls).toEqual(applyUrl ? [[applyUrl]] : []);
      expect(window.location.hash).toBe('#/model-selector');
      expect(onModelChange).not.toHaveBeenCalled();
    } finally {
      cleanup();
      resetRecent();
      resetFavorites();
      window.history.replaceState(window.history.state, '', originalHref);
    }
  },
);


describe.each([true, false])('SSH model picker hints (unified = %s)', (unifiedPanel) => {
  it.each([
    ['REMOTE_CODEX_NOT_INSTALLED', 'codexNotInstalled'],
    ['REMOTE_CODEX_INCOMPATIBLE', 'codexIncompatible'],
    ['REMOTE_CODEX_NOT_SIGNED_IN', 'codexNotSignedIn'],
    ['REMOTE_CODEX_DAEMON_UNAVAILABLE', 'codexDaemonUnavailable'],
    ['SSH_HOST_UNVERIFIED', 'sshTrustRequired'],
    ['SSH_HOST_KEY_MISMATCH', 'sshTrustRequired'],
    ['SSH_PASSPHRASE_REQUIRED', 'sshPassphraseRequired'],
  ])('shows the translated next step for %s', async (code, messageKey) => {
    const listCodexModels = vi.fn().mockRejectedValue(new Error(`[${code}] Remote failure`));
    Object.assign(window.electronAPI, { remoteSsh: { listCodexModels, onStatusChanged: () => () => {} } });
    function SshPicker() {
      const sshCodex = useSshCodexProviders(asSshRemoteHostId('fixture'));
      return (
        <ModelSelector purpose="chat" remoteAgent={undefined} modelId="codex/gpt-5.5" vendorKey="codex" effort="high"
          onModelChange={vi.fn()} onEffortChange={vi.fn()} sshCodex={sshCodex} unifiedPanel={unifiedPanel} />
      );
    }
    try {
      render(<SshPicker />);
      await openDropdown();
      const notice = within(screen.getByTestId('model-options-popover')).getByRole('alert');
      expect(notice.textContent).toContain(`settings.remote.startSession.${messageKey}`);
      expect(within(notice).getByRole('button', { name: 'newChat.modelSelector.retryRemoteModels' })).toBeTruthy();
      expect(listCodexModels).toHaveBeenCalledWith('fixture');
    } finally {
      cleanup();
    }
  });
});
