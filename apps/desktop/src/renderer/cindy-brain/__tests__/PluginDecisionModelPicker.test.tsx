// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { unifiedModelEntries, type ProviderView } from '@cindy/model-providers';
import {
  buildLocalDecisionProviders,
  buildRemoteDecisionGroups,
} from '../PluginDecisionModelPicker';
import { PluginModelPickerHost } from '../PluginModelPickerHost';
import type {
  PluginDecisionModelPickerPresentation,
  PluginModelPickerPresentation,
} from '../../../shared/pluginModelPicker';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../shared/mekaProviderHub';
import { __testing as mekaHubTesting } from '@/hooks/useMekaProviderHubCatalog';
import zh from '../../i18n/locales/zh-CN/common.json';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) => {
      const value = key
        .split('.')
        .reduce<unknown>((v, part) => (v as Record<string, unknown>)?.[part], zh);
      return typeof value === 'string' ? value.replace('{{name}}', options?.name ?? '') : key;
    },
  }),
}));

vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({
    providers: [
      {
        id: 'openai',
        name: 'OpenAI',
        source: 'builtin',
        logoKind: 'openai',
        auth: { method: 'oauth' },
        connected: true,
        agents: ['codex'],
        routing: {},
        models: {
          codex: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', mode: 'chat', efforts: [], defaultEffort: null, contextWindow: 0 }],
        },
        access: { kind: 'subscription', product: 'OpenAI' },
      },
      {
        id: 'xd',
        name: 'Cindy AI',
        source: 'builtin',
        logoKind: 'xd',
        auth: { method: 'none' },
        connected: true,
        agents: ['codex'],
        routing: {},
        models: {},
      },
    ],
    providerOrder: ['xd', 'openai'],
  }),
}));

vi.mock('@/components/new-chat/ModelSelector', () => ({
  ModelIconMark: () => <span data-testid="model-icon" />,
  UNIFIED_COMPACT_PANEL_WIDTH_CLASS: 'w-[360px]',
}));

vi.mock('@/components/new-chat/ModelRouteSelector', () => ({
  ModelRouteSelectorContent: () => null,
}));

let lastPanelProps: ComponentProps<
  typeof import('@/components/new-chat/UnifiedModelPanel').UnifiedModelPanel
> | null = null;

vi.mock('@/components/new-chat/UnifiedModelPanel', () => ({
  UnifiedModelPanel: (
    props: ComponentProps<
      typeof import('@/components/new-chat/UnifiedModelPanel').UnifiedModelPanel
    >,
  ) => {
    lastPanelProps = props;
    return (
      <div data-testid="unified-decision-panel">
        <input
          aria-label="search-decision-models"
          value={props.query}
          onChange={(event) => props.onQueryChange?.(event.target.value)}
        />
        <div data-testid="pinned-top">{props.pinnedTop}</div>
        <div data-testid="meka-hub-tab">
          {props.mekaHub?.showCollectionTab ? 'Cindy Meka' : ''}
        </div>
        <div data-testid="remote-tabs">
          {props.remoteSources?.groups.map((group) =>
            group.providerIds.map((providerId) => (
              <button
                key={`${group.deviceId}:${providerId}`}
                type="button"
                onClick={() => props.remoteSources?.onActivate({ deviceId: group.deviceId, providerId })}
              >
                {props.remoteSources?.labelOf(group.deviceId, providerId)}
              </button>
            )),
          )}
        </div>
        <div data-testid="provider-models">
          {props.providers.flatMap((provider) =>
            (provider.models.codex ?? []).map((model) => (
              <button
                key={`${provider.id}:${model.id}`}
                type="button"
                onClick={() =>
                  props.onSelect(provider.id, model.id, '', {
                    engine: 'codex',
                    fast: false,
                    favoriteUid: null,
                    rowModelId: model.id,
                  })
                }
              >
                {`${provider.name} / ${model.name}`}
              </button>
            )),
          )}
        </div>
      </div>
    );
  },
}));

let push: (request: PluginModelPickerPresentation) => void;
let dismiss: (payload: { requestId: string }) => void;
const resolve = vi.fn();
let guest: HTMLElement;

const baseDecisionRequest: PluginDecisionModelPickerPresentation = {
  kind: 'decisions',
  requestId: 'dec-req-1',
  ghostId: 'feishu-pro',
  ghostName: '飞书 Pro',
  allowRemote: true,
  expiresAt: Date.now() + 90_000,
  pageAnchor: { guestId: 88, rect: { x: 10, y: 12, width: 180, height: 32 }, zoomFactor: 1 },
  extraOptions: [
    { id: 'jev', label: 'jev · 自己的 TypeSafe Key', description: '使用自有 Key', selected: true },
    { id: 'oneshot', label: '快问快答', description: '插件详情里选的模型', selected: false },
  ],
  models: [
    {
      model: 'gpt-6-luna',
      providerId: 'openai',
      name: 'GPT-6 Luna · OpenAI',
      modelName: 'GPT-6 Luna',
      groupName: 'OpenAI',
      source: 'own',
      subscription: true,
      agentKind: 'codex',
    },
    {
      model: 'typesafe/jev-1.14',
      providerId: 'xd',
      name: 'Jev 1.14',
      modelName: 'Jev 1.14',
      groupName: 'Cindy AI',
      source: 'cindy',
      subscription: false,
      agentKind: 'codex',
    },
  ],
  remoteLoading: true,
};

beforeEach(() => {
  mekaHubTesting.reset();
  lastPanelProps = null;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  guest = document.createElement('webview');
  Object.assign(guest, {
    getWebContentsId: () => 88,
    getBoundingClientRect: () => new DOMRect(0, 0, 800, 600),
  });
  document.body.appendChild(guest);
  resolve.mockReset().mockResolvedValue({ handled: true, accepted: true });
  Object.assign(window, {
    electronAPI: {
      ghosts: {
        onModelPickerRequest: (cb: typeof push) => {
          push = cb;
          return () => {};
        },
        onModelPickerDismissed: (cb: typeof dismiss) => {
          dismiss = cb;
          return () => {};
        },
        resolveModelPicker: resolve,
        answerRemoteModelPicker: vi.fn(),
      },
      maker: {
        onProvidersChanged: () => () => {},
      },
    },
  });
});

afterEach(() => {
  cleanup();
  guest.remove();
  mekaHubTesting.reset();
});

it('renders UnifiedModelPanel with local, Cindy AI, extra options, and streams remote models in place', async () => {
  render(<PluginModelPickerHost />);
  act(() => push(baseDecisionRequest));
  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.getByText('OpenAI / GPT-6 Luna')).toBeTruthy();
  expect(screen.getByText('Cindy AI / Jev 1.14')).toBeTruthy();
  expect(screen.getByText('jev · 自己的 TypeSafe Key')).toBeTruthy();
  expect(screen.getByText(zh.settings.ghosts.modelPicker.loadingRemote)).toBeTruthy();

  act(() =>
    push({
      ...baseDecisionRequest,
      remoteLoading: false,
      models: [
        ...baseDecisionRequest.models,
        {
          model: 'gpt-6.2-sol',
          providerId: 'openai-host',
          name: 'GPT-6.2-Sol · Team OpenAI',
          modelName: 'GPT-6.2-Sol',
          groupName: 'Team OpenAI',
          source: 'remote' as const,
          subscription: true,
          agentKind: 'codex' as const,
          agentDeviceId: 'share:team',
          deviceName: 'Team OpenAI · Alice',
          shared: true,
        },
      ],
    }),
  );

  expect(screen.queryByText(zh.settings.ghosts.modelPicker.loadingRemote)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Team OpenAI' }));
  fireEvent.click(screen.getByRole('button', { name: 'Team OpenAI / GPT-6.2-Sol' }));
  await waitFor(() =>
    expect(resolve).toHaveBeenCalledExactlyOnceWith('dec-req-1', null, {
      decisionChoice: {
        kind: 'model',
        model: 'gpt-6.2-sol',
        providerId: 'openai-host',
        agentDeviceId: 'share:team',
      },
    }),
  );
});

it('selects plugin extraOptions and searches across remote decision models', async () => {
  render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      remoteLoading: false,
      models: [
        ...baseDecisionRequest.models,
        {
          model: 'mimo-pro',
          providerId: 'mimo',
          name: 'MiMo Pro · MiMo',
          modelName: 'MiMo Pro',
          groupName: 'MiMo',
          source: 'remote' as const,
          subscription: false,
          agentKind: 'codex' as const,
          agentDeviceId: 'dev-lizi',
          deviceName: 'Lizi',
          shared: false,
        },
      ],
    }),
  );

  fireEvent.change(screen.getByLabelText('search-decision-models'), { target: { value: 'Lizi' } });
  expect(screen.queryByText('jev · 自己的 TypeSafe Key')).toBeNull();
  fireEvent.click(screen.getByText('MiMo Pro'));
  await waitFor(() =>
    expect(resolve).toHaveBeenCalledExactlyOnceWith('dec-req-1', null, {
      decisionChoice: {
        kind: 'model',
        model: 'mimo-pro',
        providerId: 'mimo',
        agentDeviceId: 'dev-lizi',
      },
    }),
  );
});

it('resolves extraOption click and shows unavailable error when host rejects selection', async () => {
  resolve
    .mockResolvedValueOnce({ handled: true, accepted: false })
    .mockResolvedValueOnce({ handled: true, accepted: true });
  render(<PluginModelPickerHost />);
  act(() => push({ ...baseDecisionRequest, remoteLoading: false }));

  fireEvent.click(screen.getByText('OpenAI / GPT-6 Luna'));
  await screen.findByText(zh.settings.ghosts.modelPicker.unavailable);

  fireEvent.click(screen.getByText('快问快答'));
  await waitFor(() =>
    expect(resolve).toHaveBeenLastCalledWith('dec-req-1', null, {
      decisionChoice: { kind: 'extra', id: 'oneshot' },
    }),
  );
});

it('preserves opaque model IDs and discoveredSource so prefixed and unprefixed models stay distinct', () => {
  const discoveredSource = { kind: 'magpie' as const, providerId: 'chatgpt', label: 'ChatGPT' };
  const liveMagpie: ProviderView = {
    id: 'magpie-custom',
    name: 'Magpie',
    source: 'user',
    auth: { method: 'none' },
    connected: true,
    agents: ['codex'],
    routing: { codex: { upstream: 'https://magpie.example', authStrategy: 'api-key-header' } },
    models: {
      codex: [
        {
          id: 'chatgpt/foo',
          name: 'Foo (ChatGPT)',
          opaqueModelId: true,
          discoveredSource,
          mode: 'chat',
          efforts: [],
          defaultEffort: null,
          contextWindow: 0,
        },
        {
          id: 'foo',
          name: 'Foo',
          opaqueModelId: true,
          mode: 'chat',
          efforts: [],
          defaultEffort: null,
          contextWindow: 0,
        },
      ],
    },
  };
  const localBuilt = buildLocalDecisionProviders(
    [
      {
        model: 'chatgpt/foo',
        providerId: 'magpie-custom',
        name: 'Foo (ChatGPT) · Magpie',
        modelName: 'Foo (ChatGPT)',
        groupName: 'Magpie',
        source: 'own',
        subscription: false,
        agentKind: 'codex',
      },
      {
        model: 'foo',
        providerId: 'magpie-custom',
        name: 'Foo · Magpie',
        modelName: 'Foo',
        groupName: 'Magpie',
        source: 'own',
        subscription: false,
        agentKind: 'codex',
      },
    ],
    [liveMagpie],
  );
  const localEntries = unifiedModelEntries({
    providers: localBuilt,
    agents: ['codex', 'claude-code', 'pi'],
    isVisible: () => true,
    includeHiddenProviders: true,
    scope: 'draft',
  });
  expect(localEntries.map((entry) => entry.modelId)).toEqual(['chatgpt/foo', 'foo']);
  expect(localEntries[0]?.capabilities.codex?.discoveredSource).toEqual(discoveredSource);

  const remoteGroups = buildRemoteDecisionGroups([
    {
      model: 'chatgpt/foo',
      providerId: 'magpie-remote',
      name: 'Foo (ChatGPT) · Magpie',
      modelName: 'Foo (ChatGPT)',
      groupName: 'Magpie',
      source: 'remote',
      subscription: false,
      agentKind: 'codex',
      agentDeviceId: 'dev-mac',
      deviceName: 'XDMacS',
      shared: false,
    },
    {
      model: 'foo',
      providerId: 'magpie-remote',
      name: 'Foo · Magpie',
      modelName: 'Foo',
      groupName: 'Magpie',
      source: 'remote',
      subscription: false,
      agentKind: 'codex',
      agentDeviceId: 'dev-mac',
      deviceName: 'XDMacS',
      shared: false,
    },
  ]);
  expect(remoteGroups[0]?.entries.map((entry) => entry.modelId)).toEqual(['chatgpt/foo', 'foo']);
});

function buildDecisionMekaHubCatalog(options?: { includeLocalSelf?: boolean }): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    managedShareIds: ['team'],
    sharedSources: [
      {
        sourceId: 'mhs_team',
        ownerPersonId: 1,
        ownerName: 'Alice',
        hostDeviceId: 'dev-alice',
        hostDeviceName: 'Alice Mac',
        localProviderId: 'openai-host',
        providerName: 'Team OpenAI',
        providerKind: 'api',
        cindyShareId: 'team',
        deviceKey: 'share:team',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gpt-6.2-sol',
            modelKey: 'gpt-6.2-sol',
            displayName: 'GPT-6.2-Sol',
            agents: { codex: { wireModelId: 'gpt-6.2-sol' } },
            effectiveStatus: 'open',
          },
        ],
      },
      ...(options?.includeLocalSelf
        ? [
            {
              sourceId: 'mhs_local',
              ownerPersonId: 2,
              ownerName: 'Self',
              hostDeviceId: 'self-mac',
              hostDeviceName: 'My Mac',
              localProviderId: 'openai',
              providerName: 'OpenAI',
              providerKind: 'subscription' as const,
              cindyShareId: null,
              deviceKey: null,
              bindMode: 'local_self' as const,
              membershipState: 'self_account' as const,
              hostOnline: true,
              sourceStatus: 'open' as const,
              models: [
                {
                  modelId: 'gpt-6-luna',
                  modelKey: 'gpt-6-luna',
                  displayName: 'GPT-6 Luna',
                  agents: { codex: { wireModelId: 'gpt-6-luna' } },
                  effectiveStatus: 'open' as const,
                },
              ],
            },
          ]
        : []),
    ],
  };
}

it('passes mekaHub to UnifiedModelPanel, resolves hub picks, hides managed remote duplicates from search, and respects initial managed selection', async () => {
  const catalog = buildDecisionMekaHubCatalog();
  mekaHubTesting.setSnapshot(catalog);

  render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      extraOptions: [],
      remoteLoading: false,
      initial: {
        model: 'gpt-6.2-sol',
        providerId: 'openai-host',
        agentDeviceId: 'share:team',
      },
      models: [
        ...baseDecisionRequest.models,
        {
          model: 'gpt-6.2-sol',
          providerId: 'openai-host',
          name: 'GPT-6.2-Sol · Team OpenAI',
          modelName: 'GPT-6.2-Sol',
          groupName: 'Team OpenAI',
          source: 'remote' as const,
          subscription: true,
          agentKind: 'codex' as const,
          agentDeviceId: 'share:team',
          deviceName: 'Team OpenAI · Alice',
          shared: true,
        },
        {
          model: 'mimo-pro',
          providerId: 'mimo',
          name: 'MiMo Pro · MiMo',
          modelName: 'MiMo Pro',
          groupName: 'MiMo',
          source: 'remote' as const,
          subscription: false,
          agentKind: 'codex' as const,
          agentDeviceId: 'dev-lizi',
          deviceName: 'Lizi',
          shared: false,
        },
      ],
    }),
  );

  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.getByTestId('meka-hub-tab').textContent).toBe('Cindy Meka');
  expect(lastPanelProps?.mekaHub?.showCollectionTab).toBe(true);
  expect(lastPanelProps?.mekaHub?.localOnly).toBe(false);
  expect(lastPanelProps?.mekaHub?.managedShareIds.has('team')).toBe(true);
  expect(lastPanelProps?.mekaHub?.activeSelectedViaHub).toBe(true);
  expect(lastPanelProps?.remoteSources?.active).toBeNull();

  fireEvent.change(screen.getByLabelText('search-decision-models'), { target: { value: 'GPT-6.2-Sol' } });
  expect(screen.queryByText('GPT-6.2-Sol')).toBeNull();

  fireEvent.change(screen.getByLabelText('search-decision-models'), { target: { value: 'Lizi' } });
  expect(screen.getByText('MiMo Pro')).toBeTruthy();

  await act(async () => {
    await lastPanelProps?.mekaHub?.onSelectSharedModel({
      source: catalog.sharedSources[0]!,
      model: catalog.sharedSources[0]!.models[0]!,
      agent: 'codex',
      wireModelId: 'gpt-6.2-sol',
      deviceId: 'share:team',
      effort: '',
      fast: false,
    });
  });

  await waitFor(() =>
    expect(resolve).toHaveBeenCalledExactlyOnceWith('dec-req-1', null, {
      decisionChoice: {
        kind: 'model',
        model: 'gpt-6.2-sol',
        providerId: 'openai-host',
        agentDeviceId: 'share:team',
      },
    }),
  );
});

it('respects allowRemote=false and remote deviceId scope guards for mekaHub', async () => {
  mekaHubTesting.setSnapshot(buildDecisionMekaHubCatalog({ includeLocalSelf: false }));
  const { unmount } = render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      requestId: 'dec-local-only-no-self',
      allowRemote: false,
      remoteLoading: false,
    }),
  );
  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(lastPanelProps?.mekaHub).toBeUndefined();
  unmount();

  mekaHubTesting.setSnapshot(buildDecisionMekaHubCatalog({ includeLocalSelf: true }));
  const { unmount: unmountLocalSelf } = render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      requestId: 'dec-local-only-with-self',
      allowRemote: false,
      remoteLoading: false,
    }),
  );
  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(lastPanelProps?.mekaHub?.showCollectionTab).toBe(true);
  expect(lastPanelProps?.mekaHub?.localOnly).toBe(true);
  expect(lastPanelProps?.mekaHub?.canRelocateSharedDevice).toBe(false);
  unmountLocalSelf();

  render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      requestId: 'dec-remote-host',
      allowRemote: true,
      deviceId: 'remote-device-1',
      remoteLoading: false,
    }),
  );
  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(lastPanelProps?.mekaHub).toBeUndefined();
});

it('wires onSelectPluginEngine on mekaHub so decision pickers can choose Cindy Meka ACP plugin engines', async () => {
  mekaHubTesting.setSnapshot({
    ...buildDecisionMekaHubCatalog(),
    managedShareIds: ['team', 'team-acp'],
    sharedSources: [
      ...buildDecisionMekaHubCatalog().sharedSources,
      {
        sourceId: 'mhs_team_acp',
        ownerPersonId: 3,
        ownerName: 'Carol',
        hostDeviceId: 'dev-carol',
        hostDeviceName: 'Carol Mac',
        localProviderId: 'acp-plugin:antigravity:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
        cindyShareId: 'team-acp',
        deviceKey: 'share:team-acp',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gemini-3-pro',
            modelKey: 'gemini-3-pro',
            displayName: 'Gemini 3 Pro',
            agents: { acp: { wireModelId: 'gemini-3-pro' } },
            effectiveStatus: 'open',
          },
        ],
      },
    ],
  });
  render(<PluginModelPickerHost />);
  act(() =>
    push({
      ...baseDecisionRequest,
      requestId: 'dec-hub-acp',
      allowRemote: true,
      remoteLoading: false,
    }),
  );
  expect(await screen.findByTestId('unified-decision-panel', {}, { timeout: 5000 })).toBeTruthy();
  expect(typeof lastPanelProps?.mekaHub?.onSelectPluginEngine).toBe('function');
  await act(async () => {
    await lastPanelProps?.mekaHub?.onSelectPluginEngine?.({
      providerId: 'acp-plugin:antigravity:agy',
      modelId: 'gemini-3-pro',
      deviceId: 'share:team-acp',
    });
  });
  expect(resolve).toHaveBeenLastCalledWith('dec-hub-acp', null, {
    decisionChoice: {
      kind: 'model',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-3-pro',
      agentDeviceId: 'share:team-acp',
    },
  });
});
