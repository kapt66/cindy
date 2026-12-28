// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginTaskPrefs } from '../PluginTaskPrefs';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { __testing as mekaHubTesting } from '@/hooks/useMekaProviderHubCatalog';
import { __testing as remoteCodexExecTesting } from '@/hooks/useRemoteCodexExecServerSupport';
import { createEmptyMekaProviderHubCatalogSnapshot } from '../../../shared/mekaProviderHub';
import { setCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import { findPluginEngineForDisplay } from '@/lib/pluginEngineSelection';
import { modelCatalogKey } from '../../../shared/controlledModelCatalog';
import { pluginEngineHostRoutedProviderId, type PluginEngineView } from '../../../shared/pluginEngines';
import type { ProviderView } from '@cindy/model-providers';
import type { ModelGroupCandidate } from '../../../shared/modelGroups';

const antigravity: PluginEngineView = {
  key: 'antigravity:agy', providerId: 'acp-plugin:antigravity:agy', ghostId: 'antigravity', harnessId: 'agy',
  name: 'Antigravity', models: [{ id: 'gemini-4-neon', displayName: 'Gemini Neon' }],
  availability: { state: 'available' }, permissionModes: [{ id: 'ask', displayName: 'Ask' }], defaultPermissionMode: 'ask',
};

const state = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  auxiliaryModelLabel: 'Grok 4.6' as string | null | undefined,
  ready: undefined as boolean | undefined,
  engines: [] as PluginEngineView[],
  remoteEngines: new Map<string, readonly PluginEngineView[]>(),
  enginesSettled: false,
  providers: [] as ProviderView[],
  onlineDevices: [] as { deviceId: string; name: string; online: boolean }[],
  receivedShares: [] as {
    shareId: string;
    memberId: string;
    providerId: string;
    providerLabel: string;
    hostDeviceId: string;
    deviceName: string;
    owner: { displayName: string; avatarUrl: string | null; region: 'cn' | 'global' };
    status: 'active' | 'paused';
    hostOnline: boolean;
    hostDeviceOnline?: boolean;
    hostCapable: boolean;
  }[],
  routeDevices: [] as { deviceId: string; name: string }[],
  toastError: vi.fn(),
  activate: vi.fn(),
  save: vi.fn(),
  listeners: new Set<(payload: { ghostId: string | null }) => void>(),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values?.model ? `${key}:${values.model}` : key,
  }),
}));
vi.mock('@/hooks/useAvailableAgents', () => ({ useModelPickerAgents: () => [] }));
vi.mock('@/hooks/useApiKey', () => ({ useApiKey: () => ({ canReadKey: false }) }));
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: state.providers }) }));
vi.mock('@/hooks/useControllableDevices', () => ({ useSelectableDevices: () => ({ devices: state.onlineDevices, loaded: true }) }));
vi.mock('@/features/provider-share/providerShareStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/provider-share/providerShareStore')>()),
  useProviderShareReceived: () => ({ received: state.receivedShares, loaded: true }),
}));
vi.mock('@/lib/toast', () => ({ toast: { error: state.toastError } }));
vi.mock('@/hooks/usePluginEngines', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/usePluginEngines')>()),
  usePluginEngines: () => state.engines,
  usePluginEnginesSettled: () => state.enginesSettled,
  useDevicesPluginEngines: (ids: readonly string[]) => ({
    catalogues: new Map(ids.map(id => [id, state.remoteEngines.get(id) ?? null])),
    settled: new Map(ids.map(id => [id, true])),
    read: vi.fn(),
  }),
}));
vi.mock('@/hooks/useModelRouteDevices', () => ({
  useModelRouteDevices: ({ controlledDeviceId }: { controlledDeviceId: string | null }) => ({
    leadAgentDeviceId: null,
    devices: state.routeDevices,
    ...(controlledDeviceId ? { catalogHostDeviceId: controlledDeviceId } : {}),
  }),
}));
vi.mock('@/state/newMakerDraft', () => ({
  getEffortForModel: () => undefined, getFastModeForModel: () => false,
}));
vi.mock('@/components/new-chat/ModelSelector', () => ({
  isMekaManagedPickerProvider: (provider: ProviderView) => provider.id === 'meka',
  ModelSelector: (props: any) => (
  <>
  <button disabled={props.disabled} data-testid="model" onClick={() => props.onUnifiedSelect({ engine: 'codex', providerId: 'openai', modelId: 'chosen', effort: 'high', fast: false })}>
    {props.fallbackOption?.active ? props.fallbackOption.label : `${props.vendorKey}/${props.currentProviderId}/${props.modelId}`}
  </button>
  <button data-testid="follow" onClick={() => props.fallbackOption?.onSelect()}>follow</button>
  {props.remoteAgent ? <button data-testid="remote-row" onClick={() => props.onUnifiedSelect({ engine: 'codex',
    providerId: 'openai', modelId: 'chosen', effort: 'high', fast: false,
    agentDevice: { deviceId: props.remoteAgent.devices[0].deviceId, name: 'Shared' } })}>remote</button> : null}
  <button data-testid="fast" onClick={() => props.onFastModeChange(true)}>Fast</button>
  <button data-testid="plain-model" onClick={() => props.onModelChange('plain')}>Model</button>
  <button data-testid="plain-provider" onClick={() => props.onProviderChange('byok', 'plain')}>Provider</button>
  <span data-testid="trigger-effort">{props.effort}</span>
  {props.executionTarget && <button onClick={props.mekaModelAllowlistRefresh}>{props.executionTarget}</button>}
  {props.pluginEngines ? <button data-testid="acp-engine" onClick={() => props.pluginEngines.onSelect({
    providerId: 'acp-plugin:antigravity:agy', modelId: 'gemini-4-neon', effort: 'high',
  })}>acp</button> : null}
  {props.pluginEngines?.engines.some((engine: { deviceId?: string }) => engine.deviceId === 'peer') ? (
    <button data-testid="remote-acp-engine" onClick={() => props.pluginEngines.onSelect({
      providerId: 'acp-plugin:antigravity:agy', modelId: 'gemini-4-neon', effort: 'high', deviceId: 'peer',
    })}>remote acp</button>
  ) : null}
  <span data-testid="trigger-catalog">{props.deviceId ?? 'local'}</span>
  <span data-testid="builtin-selected-device">{props.remoteAgent?.selectedDeviceId ?? 'home'}</span>
  {props.pluginEngines?.active && <span data-testid="active-engine">{
    findPluginEngineForDisplay(props.pluginEngines.engines, props.pluginEngines.active)?.name
      ?? (props.pluginEngines.catalogueLoading ? 'loading' : 'unavailable')
  }</span>}
  {!!props.openRequest && <span>Picker requested</span>}
  {props.modelGroups?.config.routes.some((route: { id: string }) => route.id === 'grp_auto-review') && (
    <button data-testid="pick-review-group" onClick={() => props.modelGroups.onSelect({ type: 'route', id: 'grp_auto-review' })}>
      Review group
    </button>
  )}
  {props.modelGroups?.onPickMerged ? (
    <button
      data-testid="pick-merged"
      onClick={() => {
        void props.modelGroups.onPickMerged(
          { type: 'route', id: 'src:auto:openai:gpt-6.2-sol' },
          { effort: 'xhigh', fastMode: 'ultrafast' },
        );
      }}
    >
      merged
    </button>
  ) : null}
  {props.deviceId ? (
    <button onClick={props.readModelGroupDevices}>
      {props.modelGroups?.config.routes[0]?.name ?? 'Open model picker'}
    </button>
  ) : null}
  </>
) }));
vi.mock('@/components/new-chat/PermissionSelector', () => ({ PermissionSelector: (props: any) => (
  <>
  <button disabled={props.disabled} data-testid="permission" data-legacy-label={props.fallbackModeLabel}
    onClick={() => props.onPermissionModeChange('ask')}>{props.permissionMode}</button>
  {(props.allowedModes ?? ['ask', 'acceptEdits', 'auto', 'bypassPermissions']).map((mode: string) =>
    <button key={mode} data-testid={`permission-mode-${mode}`} disabled={props.disabled || !!props.disabledModes?.[mode]}
      onClick={() => props.onPermissionModeChange(mode)}>{mode}</button>)}
  </>
) }));

beforeEach(() => {
  state.config = {};
  state.auxiliaryModelLabel = 'Grok 4.6';
  state.ready = undefined;
  state.engines = [];
  state.remoteEngines.clear();
  state.enginesSettled = false;
  state.providers = [];
  state.onlineDevices = [];
  state.receivedShares = [];
  state.routeDevices = [{ deviceId: 'share:abc', name: 'Shared' }];
  state.toastError.mockClear();
  state.activate.mockReset().mockResolvedValue('ready');
  state.listeners.clear();
  state.save.mockReset().mockImplementation(async (_id, config) => {
    state.config = (config ?? {}) as Record<string, unknown>;
    return { config: state.config };
  });
  (window as unknown as { electronAPI: unknown }).electronAPI = { mekaModelSupply: { activate: state.activate }, ghosts: {
    errandPrefsSync: () => ({
      config: state.config,
      auxiliaryModelLabel: state.auxiliaryModelLabel,
      ...(state.ready === undefined ? {} : { ready: state.ready }),
    }),
    setErrandConfig: state.save,
    onErrandPrefsChanged: (listener: (payload: { ghostId: string | null }) => void) => {
      state.listeners.add(listener);
      return () => { state.listeners.delete(listener); };
    },
  } };
});
afterEach(() => {
  cleanup();
  setCurrentAuthDeviceId(null);
});
it('uses the PSB model picker for Meka and activates managed supply on mount and open', async () => {
  render(<PluginTaskPrefs ghostId="meka-workspace" />);
  expect(state.activate).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('remote-row')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'psb-auto-review' }));
  expect(state.activate).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByTestId('remote-row'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('meka-workspace', expect.objectContaining({
    agentDeviceId: 'share:abc',
    providerId: 'openai',
    model: 'chosen',
  })));
});

it('uses the local model panel when there are no remote routes', () => {
  state.routeDevices = [];
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.queryByTestId('remote-row')).toBeNull();
  expect(state.activate).not.toHaveBeenCalled();
});

it.each(['plain-model', 'plain-provider'])('clears the previous model group on %s and omits effort for effortless models', async control => {
  state.config = { agentKind: 'codex', providerId: 'byok', model: 'old', modelGroup: 'grp_saved', effort: 'high' };
  state.providers = [{
    id: 'byok', name: 'BYOK', source: 'user', agents: ['codex'], connected: true,
    auth: { method: 'apiKey' }, routing: {},
    models: { codex: [{ id: 'old', name: 'Old', contextWindow: 100_000, efforts: [], defaultEffort: null }] },
  }];
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('trigger-effort').textContent).toBe('');
  fireEvent.click(screen.getByTestId(control));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', expect.objectContaining({
    model: 'plain', modelGroup: undefined, effort: undefined,
  })));
});
it('keeps the Meka model in sync between settings and a dev workspace instance', async () => {
  state.engines = [antigravity];
  state.enginesSettled = true;
  state.save.mockImplementation(async (id, config) => {
    state.config = config;
    for (const listener of state.listeners) listener({ ghostId: id });
    return { config };
  });
  render(<>
    <PluginTaskPrefs ghostId="meka-workspace" embeddedModel={{ title: 'Model', settingId: 'mekaAutoReview.model' }} />
    <PluginTaskPrefs ghostId="meka-dev-meka-workspace-bd4f8b50" appearance="plugin" />
  </>);
  expect(screen.queryByTestId('permission')).toBeNull();
  const [settings, workspace] = screen.getAllByTestId('model');
  fireEvent.click(workspace);
  await waitFor(() => expect(settings.textContent).toBe('codex/openai/chosen'));
  expect(state.save.mock.calls[0]).toEqual(['meka-workspace', expect.objectContaining({ model: 'chosen', effort: 'high' })]);
  fireEvent.click(screen.getAllByTestId('acp-engine')[0]);
  await waitFor(() => expect(screen.getAllByTestId('active-engine').map(node => node.textContent)).toEqual(['Antigravity', 'Antigravity']));
  expect(state.save.mock.calls[1]).toEqual(['meka-workspace', expect.objectContaining({ agentKind: 'acp', model: 'gemini-4-neon', effort: 'high' })]);
});

it('keeps a remembered remote Antigravity route selectable in both Meka model fields', async () => {
  state.enginesSettled = true;
  state.remoteEngines.set('peer', [{ ...antigravity, remoteUse: { supported: true, enabled: true } }]);
  state.config = { agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', effort: 'high', agentDeviceId: 'peer' };
  render(<>
    <PluginTaskPrefs ghostId="meka-workspace" embeddedModel={{ title: 'Model', settingId: 'mekaAutoReview.model' }} />
    <PluginTaskPrefs ghostId="meka-dev-meka-workspace-bd4f8b50" appearance="plugin" />
  </>);
  expect(screen.queryByTestId('permission')).toBeNull();
  expect(screen.queryByText('settings.ghosts.detail.errandPrefs.remoteQuickAnswerHint')).toBeNull();
  expect(screen.getAllByTestId('active-engine').map(node => node.textContent)).toEqual(['Antigravity', 'Antigravity']);
  fireEvent.click(screen.getAllByTestId('remote-acp-engine')[0]);
  await waitFor(() => expect(state.save).toHaveBeenCalledExactlyOnceWith('meka-workspace',
    expect.objectContaining({ agentDeviceId: 'peer', model: 'gemini-4-neon', effort: 'high' })));
});

it.each(['byok', 'meka', 'remote-acp', 'shared-acp', 'shared-acp-offline', 'shared-acp-revoked', 'acp-host', 'none'] as const)('uses the PSB rules for a mixed model group (%s)', async fallback => {
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration(`review-group-${fallback}`, owner.generation + 1);
  const model = { id: 'review-model', name: 'Review model', contextWindow: 128_000, efforts: [], defaultEffort: null };
  const routing = { upstream: 'https://models.example.test/v1', authStrategy: 'api-key-header', wireProtocol: 'openai-responses' } as const;
  state.providers = [
    { id: 'oauth', name: 'OAuth', source: 'builtin', auth: { method: 'oauth', native: 'codex' },
      agents: ['codex'], connected: true, routing: { codex: routing }, models: { codex: [model] } },
    { id: 'byok', name: 'BYOK', source: 'user', auth: { method: 'apiKey' },
      agents: ['codex'], connected: true, routing: { codex: routing }, models: { codex: [model] } },
    { id: 'meka', name: 'Cindy Meka', source: 'builtin', auth: { method: 'managed' },
      agents: ['codex'], connected: true, routing: { codex: routing }, models: { codex: [model] } },
  ];
  state.engines = [{ ...antigravity, hostModelRouting: { protocols: ['openai-responses'] } }];
  state.enginesSettled = true;
  state.config = {
    agentKind: 'codex', providerId: 'old-provider', model: 'old-model', effort: 'high', fastMode: true,
    agentDeviceId: 'old-device', permissionMode: 'ask', workingDir: '/selected',
  };
  const oauth: ModelGroupCandidate = { agentKind: 'codex', providerId: 'oauth', model: model.id };
  const candidates = [oauth];
  if (fallback === 'acp-host') {
    candidates.unshift({ agentKind: 'acp', providerId: pluginEngineHostRoutedProviderId(antigravity.key, 'byok'), model: model.id });
  } else if (fallback === 'remote-acp') {
    const agentDeviceId = 'review-peer';
    state.onlineDevices = [{ deviceId: agentDeviceId, name: 'Review peer', online: true }];
    state.remoteEngines.set(agentDeviceId, [{ ...antigravity, remoteUse: { supported: true, enabled: true } }]);
    candidates.push({ agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', agentDeviceId });
  } else if (fallback === 'shared-acp' || fallback === 'shared-acp-offline' || fallback === 'shared-acp-revoked') {
    const shareId = 'shared-review';
    const agentDeviceId = `share:${shareId}`;
    if (fallback !== 'shared-acp-revoked') {
      state.receivedShares = [{
        shareId,
        memberId: 'member-1',
        providerId: antigravity.providerId,
        providerLabel: antigravity.name,
        hostDeviceId: 'teammate-host',
        deviceName: 'Teammate Mac',
        owner: { displayName: 'Alice', avatarUrl: null, region: 'cn' },
        status: 'active',
        hostOnline: fallback === 'shared-acp',
        hostCapable: fallback === 'shared-acp',
      }];
    }
    state.remoteEngines.set(agentDeviceId, [{ ...antigravity, remoteUse: { supported: true, enabled: true } }]);
    candidates.push({ agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', agentDeviceId });
  } else {
    candidates.push({ agentKind: 'codex', providerId: fallback === 'none' ? 'byok' : fallback, model: model.id, off: fallback === 'none' });
  }
  const resolve = vi.fn(async () => ({ outcome: 'routed', route: oauth }));
  Object.assign(window.electronAPI, {
    modelGroups: {
      get: vi.fn(async () => ({ routes: [{ id: 'grp_auto-review', name: 'Review group', strategy: 'priority', candidates }] })),
      resolve,
      onChanged: () => () => {},
    },
  });
  try {
    render(<PluginTaskPrefs ghostId="meka-workspace" />);
    fireEvent.click(await screen.findByTestId('pick-review-group'));
    if (fallback === 'none' || fallback === 'acp-host' || fallback === 'shared-acp-offline' || fallback === 'shared-acp-revoked') {
      const error = fallback === 'acp-host'
        ? 'chat.remoteError.REMOTE_PROVIDER_UNSUPPORTED'
        : 'chat.remoteError.REMOTE_NATIVE_OAUTH_UNAVAILABLE';
      await waitFor(() => expect(state.toastError).toHaveBeenCalledExactlyOnceWith(error));
      expect(state.save).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(state.save).toHaveBeenCalledExactlyOnceWith('meka-workspace', {
        modelGroup: 'grp_auto-review', permissionMode: 'ask', workingDir: '/selected',
      }));
    }
    expect(resolve).not.toHaveBeenCalled();
  } finally {
    cleanup();
    setDataOwnerGeneration(owner.dataOwnerId, owner.generation);
  }
});

it.each([false, true])('gates remote-Codex-only auto-review model group by PSB codexExecServer capability (%s) (P1-3)', async (codexExecServer) => {
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration(`owner-p1-3-${String(codexExecServer)}`, owner.generation + 50);
  remoteCodexExecTesting.reset();
  mekaHubTesting.reset();
  mekaHubTesting.setSnapshot({
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    managedShareIds: ['sh-codex'],
    sharedSources: [
      {
        sourceId: 'mhs_share_codex',
        ownerPersonId: 1,
        ownerName: 'Alice',
        hostDeviceId: 'dev-alice',
        hostDeviceName: 'Alice Mac',
        localProviderId: 'openai',
        providerName: 'OpenAI',
        providerKind: 'subscription',
        cindyShareId: 'sh-codex',
        deviceKey: 'share:sh-codex',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'gpt-5.3-codex',
            modelKey: 'gpt-5.3-codex',
            displayName: 'GPT-5.3 Codex',
            agents: { codex: { wireModelId: 'gpt-5.3-codex' } },
            effectiveStatus: 'open',
          },
        ],
      },
    ],
  });
  state.config = { permissionMode: 'ask', workingDir: '/selected' };
  const listClients = vi.fn(async () => ({
    clients: [
      {
        id: 'client-linux',
        online: true,
        platform: 'linux',
        capabilities: { windows: false, codexExecServer },
      },
    ],
  }));
  Object.assign(window.electronAPI, {
    psbRemote: { listClients },
    modelGroups: {
      get: vi.fn(async () => ({
        routes: [
          {
            id: 'grp_auto-review',
            name: 'Remote Codex group',
            strategy: 'priority',
            candidates: [
              {
                agentKind: 'codex',
                providerId: 'openai',
                model: 'gpt-5.3-codex',
                agentDeviceId: 'share:sh-codex',
              },
            ],
          },
        ],
      })),
      resolve: vi.fn(),
      onChanged: () => () => {},
    },
  });
  try {
    render(<PluginTaskPrefs ghostId="meka-workspace" />);
    await waitFor(() => expect(listClients).toHaveBeenCalledTimes(1));
    const pickButton = await screen.findByTestId('pick-review-group');
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(pickButton);
    if (codexExecServer) {
      await waitFor(() =>
        expect(state.save).toHaveBeenCalledExactlyOnceWith('meka-workspace', {
          modelGroup: 'grp_auto-review',
          permissionMode: 'ask',
          workingDir: '/selected',
        }),
      );
    } else {
      await waitFor(() =>
        expect(state.toastError).toHaveBeenCalledExactlyOnceWith(
          'chat.remoteError.REMOTE_PROVIDER_UNSUPPORTED',
        ),
      );
      expect(state.save).not.toHaveBeenCalled();
    }
  } finally {
    cleanup();
    remoteCodexExecTesting.reset();
    mekaHubTesting.reset();
    setDataOwnerGeneration(owner.dataOwnerId, owner.generation);
  }
});
it('offers full access and saves only after the user changes the legacy choice', async () => {
  state.config = { permissionMode: 'acceptEdits' };
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('permission').textContent).toBe('acceptEdits');
  expect(screen.getByTestId('permission').getAttribute('data-legacy-label')).toBeTruthy();
  expect(screen.queryByTestId('permission-mode-acceptEdits')).toBeNull();
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('permission-mode-bypassPermissions'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', { permissionMode: 'bypassPermissions' }));
});
it('blocks a whole-card save until the client-mode snapshot lands, then re-reads it', async () => {
  state.ready = false;
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('permission-mode-auto'));
  expect(state.save).not.toHaveBeenCalled();

  state.ready = true;
  state.config = { agentKind: 'codex', providerId: 'openai', model: 'synth-model' };
  act(() => { for (const listener of state.listeners) listener({ ghostId: 'plugin' }); });

  expect(screen.getByTestId('model').textContent).toBe('codex/openai/synth-model');
  fireEvent.click(screen.getByTestId('permission-mode-auto'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {
    agentKind: 'codex', providerId: 'openai', model: 'synth-model', permissionMode: 'auto',
  }));
});

it('re-reads once after subscribing so a snapshot that lands in the gap is not missed', async () => {
  let reads = 0;
  (window as unknown as { electronAPI: { ghosts: { errandPrefsSync: () => unknown } } }).electronAPI.ghosts.errandPrefsSync = () => {
    reads += 1;
    return reads === 1
      ? { config: {}, auxiliaryModelLabel: null, ready: false }
      : { config: { agentKind: 'codex', providerId: 'openai', model: 'snap-model' }, auxiliaryModelLabel: null, ready: true };
  };
  render(<PluginTaskPrefs ghostId="plugin" />);
  await waitFor(() => expect(screen.getByTestId('model').textContent).toBe('codex/openai/snap-model'));
  fireEvent.click(screen.getByTestId('permission-mode-auto'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {
    agentKind: 'codex', providerId: 'openai', model: 'snap-model', permissionMode: 'auto',
  }));
});

it('keeps the card locked when a not-ready notification lands during a whole-card save', async () => {
  state.config = { permissionMode: 'ask' };
  let settle!: (value: { config: Record<string, unknown> }) => void;
  state.save.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
  render(<PluginTaskPrefs ghostId="plugin" />);

  fireEvent.click(screen.getByTestId('permission-mode-auto'));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));

  state.ready = false;
  act(() => { for (const listener of state.listeners) listener({ ghostId: 'plugin' }); });
  await act(async () => { settle({ config: { permissionMode: 'auto' } }); });

  await waitFor(() => expect((screen.getByTestId('permission') as HTMLButtonElement).disabled).toBe(true));
  fireEvent.click(screen.getByTestId('permission-mode-bypassPermissions'));
  expect(state.save).toHaveBeenCalledTimes(1);
});

it('re-reads the mirror after a stale save receipt so the next edit keeps the recovered model', async () => {
  state.config = { permissionMode: 'ask' };
  let settle!: (value: { config: Record<string, unknown> }) => void;
  state.save.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
  render(<PluginTaskPrefs ghostId="plugin" />);

  fireEvent.click(screen.getByTestId('permission-mode-auto'));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));

  state.config = { agentKind: 'codex', providerId: 'openai', model: 'fixture-old-model', permissionMode: 'ask' };
  act(() => { for (const listener of state.listeners) listener({ ghostId: 'plugin' }); });
  await act(async () => { settle({ config: { permissionMode: 'ask' } }); });

  expect(screen.getByTestId('model').textContent).toBe('codex/openai/fixture-old-model');
  state.save.mockImplementationOnce(async (_id, config) => ({ config }));
  fireEvent.click(screen.getByTestId('permission-mode-bypassPermissions'));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls[1][1]).toEqual({
    agentKind: 'codex',
    providerId: 'openai',
    model: 'fixture-old-model',
    permissionMode: 'bypassPermissions',
  });
});

it.each([undefined, 'medium'])('changing Fast preserves only the configured effort (%s), never the display fallback', async effort => {
  state.config = {agentKind:'codex',providerId:'openai',model:'configured-model',effort};
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('fast'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {...state.config, fastMode:true}));
});
it('follows the system auxiliary model by default, without previewing a new-task draft', () => {
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('model').textContent).toBe('settings.ghosts.detail.errandPrefs.followAuxiliary:Grok 4.6');
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.title')).toBeTruthy();
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.desc')).toBeTruthy();
  expect(screen.getByTestId('permission').textContent).toBe('ask');
  fireEvent.click(screen.getByTestId('follow'));
  expect(state.save).not.toHaveBeenCalled();
});
it('names the follow-default row even when no auxiliary model is configured (older hosts omit the label)', () => {
  state.auxiliaryModelLabel = undefined;
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('model').textContent).toBe('settings.ghosts.detail.errandPrefs.followAuxiliaryUnset');
});
it('saves the complete selected combination as the plugin model', async () => {
  state.config = { permissionMode: 'auto' };
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('model'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {
    permissionMode: 'auto', agentKind: 'codex', providerId: 'openai', model: 'chosen', agentDeviceId: null, effort: 'high', fastMode: false,
  }));
  expect(screen.getByTestId('model').textContent).toBe('codex/openai/chosen');
});
it('saves a remote row together with its run location and explains the quick-answer fallback', async () => {
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('remote-row'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {
    agentKind: 'codex', providerId: 'openai', model: 'chosen', agentDeviceId: 'share:abc', effort: 'high', fastMode: false,
  }));
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.remoteQuickAnswerHint')).toBeTruthy();
});
it.each([
  ['a saved share on this computer resolves on its own catalog', 'share:abc', false, true, 'share:abc'],
  ['a saved share of a controlled computer is read through that computer', 'share:abc', true, true,
    modelCatalogKey('share:abc', 'host')],
  ['a local route stays on the local catalog', null, false, true, 'local'],
  ['the controlled computer itself stays on its catalog', null, true, true, 'host'],
  ['a quick-answer-only plugin stays local', 'share:abc', false, false, 'local'],
] as const)('model field: %s', (_name, agentDeviceId, controlled, showTaskRows, expected) => {
  const config = { agentKind: 'codex' as const, providerId: 'openai', model: 'chosen', agentDeviceId };
  state.config = config;
  render(<PluginTaskPrefs ghostId="plugin" showTaskRows={showTaskRows} {...(controlled ? { remote: {
    deviceId: 'host',
    value: { revision: '1', config, permissionModes: ['ask'], defaultPermissionMode: 'ask', remoteRoutes: true },
    auxiliaryModelLabel: null,
    onChange: vi.fn(),
  } } : {})} />);
  expect(screen.getByTestId('trigger-catalog').textContent).toBe(expected);
});
it('reloads remote plugin routes from the model field after the initial read fails', async () => {
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration('plugin-prefs-test', owner.generation + 1);
  const invoke = vi.fn(async (_deviceId: string, channel: string) => {
    if (channel !== 'model-groups:get') return {};
    return { routes: [{ id: 'fallback', name: 'Remote fallback', strategy: 'order', candidates: [] }] };
  });
  invoke.mockRejectedValueOnce(new Error('Temporary model-groups read failure'));
  Object.assign(window.electronAPI, { deviceLink: { invoke } });
  const reads = () => invoke.mock.calls.filter(([, channel]) => channel === 'model-groups:get');

  try {
    await act(async () => {
      render(<PluginTaskPrefs ghostId="plugin" remote={{
        deviceId: 'host',
        value: { revision: '1', config: {}, permissionModes: ['ask'], defaultPermissionMode: 'ask' },
        auxiliaryModelLabel: null,
        onChange: vi.fn(),
      }} />);
    });
    expect(reads()).toHaveLength(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open model picker' })));
    expect(reads()).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Remote fallback' })).toBeTruthy();
  } finally {
    cleanup();
    setDataOwnerGeneration(owner.dataOwnerId, owner.generation);
  }
});

it('quick-answer-only plugins show just the model row', () => {
  render(<PluginTaskPrefs ghostId="plugin" showTaskRows={false} />);
  expect(screen.queryByTestId('remote-row')).toBeNull();
  expect(screen.getByTestId('model')).toBeTruthy();
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.descModelOnly')).toBeTruthy();
  expect(screen.queryByTestId('permission')).toBeNull();
  expect(screen.queryByText('settings.ghosts.detail.errandPrefs.workdir')).toBeNull();
});
it('keeps the label column outside the full-width picker so its tooltip cannot cover the label', () => {
  render(<PluginTaskPrefs ghostId="plugin" />);
  const label = screen.getByText('settings.ghosts.detail.errandPrefs.model');
  expect(label.className).toContain('shrink-0');
  expect(label.contains(screen.getByTestId('model'))).toBe(false);
  expect(label.closest('[data-plugin-task-row="model"]')).toBeTruthy();
});
it('preserves legacy permissions until the user explicitly chooses an ordinary mode', async () => {
  render(<PluginTaskPrefs ghostId="plugin" legacyDefault />);
  expect(screen.getByTestId('permission').textContent).toBe('plan');
  expect(screen.getByTestId('permission').getAttribute('data-legacy-label')).toBe('settings.ghosts.detail.errandPrefs.legacyPermission');
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.legacyPermissionHint')).toBeTruthy();
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('permission'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', { permissionMode: 'ask' }));
  expect(screen.queryByText('settings.ghosts.detail.errandPrefs.legacyPermissionHint')).toBeNull();
});
it('resetting the model via the follow row preserves explicitly selected permissions and directory', async () => {
  state.config = { agentKind: 'codex', model: 'old', providerId: 'old-connection', permissionMode: 'auto', workingDir: '/selected' };
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('follow'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', { permissionMode: 'auto', workingDir: '/selected' }));
  expect(screen.getByTestId('model').textContent).toBe('settings.ghosts.detail.errandPrefs.followAuxiliary:Grok 4.6');
});
it.each([
  ['[INVALID_PARAMS] 供应商未连接，请修复连接后重试。', '供应商未连接，请修复连接后重试。'],
  ['Settings file is locked.', 'Settings file is locked.'],
])('shows the reason for a rejected save and restores the saved selection (%s)', async (error, message) => {
  state.save.mockRejectedValue(new Error(error));
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('model'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message));
  expect(state.toastError).toHaveBeenCalledWith(message);
  expect(screen.getByTestId('model').textContent).toBe('settings.ghosts.detail.errandPrefs.followAuxiliary:Grok 4.6');
  expect((screen.getByTestId('model') as HTMLButtonElement).disabled).toBe(false);
});
it('saves a plugin-engine (acp) selection with fastMode false for task-capable plugins', async () => {
  state.config = {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    effort: 'low',
    fastMode: false,
  };
  render(<PluginTaskPrefs ghostId="plugin" />);
  fireEvent.click(screen.getByTestId('acp-engine'));
  await waitFor(() => expect(state.save).toHaveBeenCalledWith('plugin', {
    agentKind: 'acp',
    providerId: 'acp-plugin:antigravity:agy',
    model: 'gemini-4-neon',
    agentDeviceId: null,
    effort: 'high',
    fastMode: false,
  }));
});

it('reopens a saved local Antigravity preference carrying the machine ID on the local catalogue', () => {
  setCurrentAuthDeviceId('this-device');
  state.config = { agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', agentDeviceId: 'this-device' };
  state.engines = [antigravity];
  state.enginesSettled = true;
  render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('active-engine').textContent).toBe('Antigravity');
  expect(screen.getByTestId('trigger-catalog').textContent).toBe('local');
  expect(screen.getByTestId('builtin-selected-device').textContent).toBe('home');
  expect(screen.queryByText('settings.ghosts.detail.errandPrefs.remoteQuickAnswerHint')).toBeNull();
  expect(screen.queryByText('orca.createWorker.savedModelUnavailable')).toBeNull();
  expect(state.save).not.toHaveBeenCalled();
});

it('keeps the controlled Host built-in catalogue when the ACP engine runs on another device', () => {
  setCurrentAuthDeviceId('this-device');
  render(<PluginTaskPrefs ghostId="plugin" remote={{
    deviceId: 'host',
    value: { revision: '1', config: { agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', agentDeviceId: 'this-device' },
      permissionModes: ['ask'], defaultPermissionMode: 'ask', remoteRoutes: true },
    auxiliaryModelLabel: null,
    onChange: vi.fn(),
  }} />);
  expect(screen.getByTestId('trigger-catalog').textContent).toBe('host');
  expect(screen.getByTestId('builtin-selected-device').textContent).toBe('home');
  expect(screen.getByText('settings.ghosts.detail.errandPrefs.remoteQuickAnswerHint')).toBeTruthy();
});

it('offers reselection and reset only after an unreachable saved engine catalogue settles', async () => {
  state.config = { agentKind: 'acp', providerId: antigravity.providerId, model: 'gemini-4-neon', permissionMode: 'auto', workingDir: '/selected' };
  const { rerender } = render(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByTestId('active-engine').textContent).toBe('loading');
  expect(screen.queryByText('orca.createWorker.savedModelUnavailable')).toBeNull();
  state.enginesSettled = true;
  rerender(<PluginTaskPrefs ghostId="plugin" />);
  expect(screen.getByText('orca.createWorker.savedModelUnavailable')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'orca.createWorker.reselectModel' }));
  expect(screen.getByText('Picker requested')).toBeTruthy();
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'settings.ghosts.detail.errandPrefs.restoreModel' }));
  await waitFor(() => expect(state.save).toHaveBeenCalledExactlyOnceWith('plugin', { permissionMode: 'auto', workingDir: '/selected' }));
  expect(screen.queryByText('orca.createWorker.savedModelUnavailable')).toBeNull();
});

it('resolves merged provider routes via onPickMerged with context and localOnly when showTaskRows is false', async () => {
  const resolve = vi.fn(async () => ({
    outcome: 'routed',
    groupName: 'GPT-6.2-Sol',
    route: {
      agentKind: 'codex',
      providerId: 'openai-b',
      model: 'gpt-6.2-sol',
      effort: 'xhigh',
      fastMode: 'ultrafast',
    },
    modelName: 'GPT-6.2-Sol',
    sourceName: 'OpenAI',
    why: 'expiring',
    quota: null,
    trace: [],
  }));
  Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, {
    modelGroups: {
      get: vi.fn(async () => ({ routes: [] })),
      resolve,
      onChanged: () => () => {},
    },
  });
  render(<PluginTaskPrefs ghostId="plugin" showTaskRows={false} />);
  fireEvent.click(screen.getByTestId('pick-merged'));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(1));
  expect(resolve).toHaveBeenCalledWith({
    selection: { type: 'route', id: 'src:auto:openai:gpt-6.2-sol' },
    dryRun: true,
    context: { effort: 'xhigh', fastMode: 'ultrafast' },
    location: { agentDeviceId: null },
  });
  expect(state.save).toHaveBeenCalledWith('plugin', {
    agentKind: 'codex',
    providerId: 'openai-b',
    model: 'gpt-6.2-sol',
    agentDeviceId: null,
    effort: 'xhigh',
    fastMode: 'ultrafast',
    modelGroup: 'src:auto:openai:gpt-6.2-sol',
  });
});

it('resolves remote plugin merged provider routes with dryRun on the remote host', async () => {
  const owner = getDataOwnerGeneration();
  setDataOwnerGeneration('plugin-prefs-merged-test', owner.generation + 1);
  const onChange = vi.fn();
  const invoke = vi.fn(async (_device: string, channel: string) => {
    if (channel === 'model-groups:get') {
      return { routes: [{ id: 'src:auto:openai:gpt-6.2-sol', name: 'GPT-6.2-Sol', strategy: 'expiring', candidates: [] }] };
    }
    if (channel === 'model-groups:resolve') {
      return {
        outcome: 'routed',
        groupName: 'GPT-6.2-Sol',
        route: {
          agentKind: 'codex',
          providerId: 'openai-host',
          model: 'gpt-6.2-sol',
          effort: 'xhigh',
          fastMode: true,
        },
        modelName: 'GPT-6.2-Sol',
        sourceName: 'OpenAI',
        why: 'expiring',
        quota: null,
        trace: [],
      };
    }
    return {};
  });
  Object.assign((window as unknown as { electronAPI: Record<string, unknown> }).electronAPI, {
    deviceLink: { invoke },
  });
  try {
    render(<PluginTaskPrefs ghostId="plugin" remote={{
      deviceId: 'host-merged',
      value: { revision: '1', config: {}, permissionModes: ['ask'], defaultPermissionMode: 'ask' },
      auxiliaryModelLabel: null,
      onChange,
    }} />);
    fireEvent.click(await screen.findByTestId('pick-merged'));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledWith('host-merged', 'model-groups:resolve', [{
      selection: { type: 'route', id: 'src:auto:openai:gpt-6.2-sol' },
      context: { effort: 'xhigh', fastMode: 'ultrafast' },
      dryRun: true,
    }]);
    expect(onChange).toHaveBeenCalledWith({
      agentKind: 'codex',
      providerId: 'openai-host',
      model: 'gpt-6.2-sol',
      agentDeviceId: null,
      effort: 'xhigh',
      fastMode: true,
      modelGroup: 'src:auto:openai:gpt-6.2-sol',
    });
  } finally {
    cleanup();
    setDataOwnerGeneration(owner.dataOwnerId, owner.generation);
  }
});
