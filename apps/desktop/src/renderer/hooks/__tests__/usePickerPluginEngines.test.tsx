// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginEngineView } from '../../../shared/pluginEngines';

const mocks = vi.hoisted(() => ({
  allDevices: [
    { deviceId: 'self-mac', name: 'My Mac', isSelf: true, online: true },
    { deviceId: 'remote-host', name: 'Studio Mac', isSelf: false, online: true },
  ] as Array<{ deviceId: string; name: string; isSelf: boolean; online: boolean }>,
  selectableDevices: [
    { deviceId: 'remote-host', name: 'Studio Mac', online: true },
  ] as Array<{ deviceId: string; name: string; online: boolean }>,
  selectableDevicesLoaded: true,
  authDeviceId: null as string | null,
  localEngines: [] as PluginEngineView[],
  localSettled: true,
  refreshLocalEngines: vi.fn(),
  hostLocations: undefined as
    | Array<{ agentDeviceId: string; name: string; favoriteSource?: { providerId: string } }>
    | undefined,
  shareCalls: [] as Array<{ keep: readonly (string | null | undefined)[]; host: string | null | undefined }>,
  locationCalls: [] as Array<{ host: string | null | undefined; self: string | null | undefined }>,
  remoteHostEngines: [] as Array<Record<string, unknown>>,
  deviceCatalogues: new Map<string, Array<Record<string, unknown>> | null>(),
  readRemoteCatalogues: vi.fn(),
  deviceCatalogueKeys: [] as string[],
  localSettledCalls: [] as boolean[],
}));

vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkDeviceList: () => mocks.allDevices,
}));
vi.mock('@/lib/authDeviceIdStore', () => ({ useCurrentAuthDeviceId: () => mocks.authDeviceId }));
vi.mock('@/hooks/useControllableDevices', () => ({
  useSelectableDevices: () => ({ devices: mocks.selectableDevices, loaded: mocks.selectableDevicesLoaded }),
}));
vi.mock('@/hooks/useControlledModelLocations', () => ({
  useControlledModelLocations: (host: string | null | undefined, self?: string | null) => {
    mocks.locationCalls.push({ host, self });
    return host ? mocks.hostLocations : undefined;
  },
}));
vi.mock('@/features/provider-share/useProviderShareAgentDevices', () => ({
  useProviderShareAgentDevices: (keep: readonly (string | null | undefined)[] = [], host?: string | null) => {
    mocks.shareCalls.push({ keep, host });
    return {
      devices: [],
      pluginEngineDevices: [],
      loaded: true,
      nameFor: (id: string | null | undefined) => (id === 'share:s-plugin' ? '来自 Magi 的分享' : null),
      isKnown: () => true,
      isReceived: (id: string | null | undefined) => id === 'share:s-plugin',
    };
  },
}));
vi.mock('@/hooks/usePluginEngines', () => ({
  usePluginEngines: () => mocks.localEngines,
  usePluginEnginesSettled: (enabled = true) => {
    mocks.localSettledCalls.push(enabled);
    return enabled && mocks.localSettled;
  },
  useRemotePluginEngines: (deviceId: string | undefined) => ({
    engines: deviceId ? mocks.remoteHostEngines : [],
    settled: !!deviceId,
    refresh: vi.fn(),
  }),
  useDevicesPluginEngines: (keys: readonly string[]) => {
    mocks.deviceCatalogueKeys = [...keys];
    return {
      catalogues: mocks.deviceCatalogues,
      settled: new Map(keys.map((key) => [key, mocks.deviceCatalogues.get(key) !== null && mocks.deviceCatalogues.get(key) !== undefined] as const)),
      read: mocks.readRemoteCatalogues,
    };
  },
  findPluginEngine: () => null,
  requestPluginEnginesRefresh: mocks.refreshLocalEngines,
}));

import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaProviderHubCatalogSnapshot,
} from '../../../shared/mekaProviderHub';
import { modelCatalogKey } from '../../../shared/controlledModelCatalog';
import { __testing as mekaHubTesting } from '@/hooks/useMekaProviderHubCatalog';
import { usePickerPluginEngines } from '../usePickerPluginEngines';

function buildMekaHubAcpCatalog(): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: 1000,
    managedShareIds: ['s-hub-acp'],
    sharedSources: [
      {
        sourceId: 'mhs_share_acp',
        ownerPersonId: 1,
        ownerName: 'Alice',
        hostDeviceId: 'dev-alice',
        hostDeviceName: 'Alice Mac',
        localProviderId: 'acp-plugin:antigravity:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
        cindyShareId: 's-hub-acp',
        deviceKey: 'share:s-hub-acp',
        bindMode: 'share',
        membershipState: 'synced',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'm1',
            modelKey: 'gemini-3-pro',
            displayName: 'Gemini 3 Pro',
            agents: {
              acp: {
                wireModelId: 'gemini-3-pro',
                efforts: ['low', 'high'],
                defaultEffort: 'high',
              },
            },
            effectiveStatus: 'open',
          },
        ],
      },
      {
        sourceId: 'mhs_own_acp',
        ownerPersonId: 2,
        ownerName: 'Self',
        hostDeviceId: 'own-mac',
        hostDeviceName: 'Own Studio',
        localProviderId: 'acp-plugin:cursor:cli',
        providerName: 'Cursor CLI',
        providerKind: 'plugin',
        cindyShareId: null,
        deviceKey: 'own-mac',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'm2',
            modelKey: 'cursor-fast',
            displayName: 'Cursor Fast',
            agents: {
              acp: {
                wireModelId: 'cursor-fast',
                efforts: ['medium'],
                defaultEffort: 'medium',
              },
            },
            effectiveStatus: 'open',
          },
        ],
      },
      {
        sourceId: 'mhs_local_acp',
        ownerPersonId: 2,
        ownerName: 'Self',
        hostDeviceId: 'self-mac',
        hostDeviceName: 'My Mac',
        localProviderId: 'acp-plugin:local-hub:agent',
        providerName: 'Local Hub ACP',
        providerKind: 'plugin',
        cindyShareId: null,
        deviceKey: null,
        bindMode: 'local_self',
        membershipState: 'self_account',
        hostOnline: true,
        sourceStatus: 'open',
        models: [
          {
            modelId: 'm3',
            modelKey: 'local-hub-model',
            displayName: 'Local Hub Model',
            agents: {
              acp: {
                wireModelId: 'local-hub-model',
                efforts: ['low', 'medium'],
                defaultEffort: 'medium',
              },
            },
            effectiveStatus: 'open',
          },
        ],
      },
    ],
  };
}

describe('usePickerPluginEngines', () => {
  beforeEach(() => {
    mekaHubTesting.reset();
    mocks.allDevices = [
      { deviceId: 'self-mac', name: 'My Mac', isSelf: true, online: true },
      { deviceId: 'remote-host', name: 'Studio Mac', isSelf: false, online: true },
    ];
    mocks.authDeviceId = null;
    mocks.localEngines = [];
    mocks.localSettled = true;
    mocks.refreshLocalEngines.mockReset();
    mocks.selectableDevices = [{ deviceId: 'remote-host', name: 'Studio Mac', online: true }];
    mocks.selectableDevicesLoaded = true;
    mocks.shareCalls = [];
    mocks.locationCalls = [];
    mocks.hostLocations = undefined;
    mocks.remoteHostEngines = [];
    mocks.deviceCatalogues = new Map();
    mocks.deviceCatalogueKeys = [];
    mocks.localSettledCalls = [];
    mocks.readRemoteCatalogues.mockReset();
  });

  afterEach(() => {
    cleanup();
    mekaHubTesting.reset();
  });

  it('does not query controlled shares or host model locations when enabled is false', () => {
    const { result } = renderHook(() =>
      usePickerPluginEngines({
        enabled: false,
        hostDeviceId: 'remote-host',
        rememberedDeviceIds: ['share:s-plugin', 'peer-mac'],
      }),
    );

    expect(result.current.engines).toEqual([]);
    expect(result.current.hasSources).toBe(false);
    expect(mocks.shareCalls).toEqual([{ keep: [], host: undefined }]);
    expect(mocks.locationCalls).toEqual([{ host: undefined, self: 'self-mac' }]);
    expect(mocks.deviceCatalogueKeys).toEqual([]);
    expect(mocks.localSettledCalls).toEqual([false]);
    result.current.readCatalogue();
    expect(mocks.refreshLocalEngines).not.toHaveBeenCalled();
    expect(mocks.readRemoteCatalogues).not.toHaveBeenCalled();
  });

  it('waits for a remembered remote engine through peer discovery and catalogue loading', () => {
    mocks.selectableDevices = [];
    mocks.selectableDevicesLoaded = false;
    mocks.allDevices.push({ deviceId: 'peer-mac', name: 'Peer Mac', online: false, isSelf: false });
    const { result, rerender } = renderHook(() => usePickerPluginEngines({ activeDeviceId: 'peer-mac', rememberedDeviceIds: ['share:s-plugin'] }));
    expect(mocks.deviceCatalogueKeys).toEqual(['share:s-plugin', 'peer-mac']);
    expect(mocks.readRemoteCatalogues).toHaveBeenCalledWith('peer-mac');
    expect(mocks.readRemoteCatalogues).toHaveBeenCalledWith('share:s-plugin');
    expect(result.current.catalogueLoading).toBe(true);
    expect(result.current.isDeviceSettled?.('peer-mac')).toBe(false);

    mocks.selectableDevices = [{ deviceId: 'peer-mac', name: 'Peer Mac', online: true }];
    mocks.selectableDevicesLoaded = true;
    rerender();
    expect(mocks.readRemoteCatalogues).toHaveBeenCalledWith('peer-mac');
    expect(result.current.isDeviceSettled?.('peer-mac')).toBe(false);

    mocks.selectableDevices = [];
    mocks.deviceCatalogues = new Map([['peer-mac', [{
      key: 'agy:agy', providerId: 'acp-plugin:agy:agy', name: 'Antigravity', availability: { state: 'available' },
      models: [], remoteUse: { supported: true, enabled: true },
    }]]]);
    rerender();
    expect(result.current.isDeviceSettled?.('peer-mac')).toBe(true);
    expect(result.current.catalogueLoading).toBe(false);
    expect(result.current.findEngine('acp-plugin:agy:agy', 'peer-mac')?.deviceName).toBe('Peer Mac');
    expect(result.current.isDeviceSettled?.('removed-peer')).toBe(true);
  });

  it('uses the account device identity and refreshes an initially empty local catalogue', () => {
    mocks.authDeviceId = 'account-self';
    mocks.localSettled = false;
    const { result, rerender } = renderHook(() => usePickerPluginEngines({
      hostDeviceId: 'account-self', activeDeviceId: 'account-self', rememberedDeviceIds: ['account-self'],
    }));
    expect(result.current.localDeviceId).toBe('account-self');
    expect(result.current.engines).toEqual([]);
    expect(result.current.catalogueLoading).toBe(true);
    expect(mocks.deviceCatalogueKeys).not.toContain('account-self');
    expect(mocks.locationCalls).toEqual([{ host: undefined, self: 'account-self' }]);
    result.current.readCatalogue();
    expect(mocks.refreshLocalEngines).toHaveBeenCalledOnce();

    mocks.localSettled = true;
    rerender();
    expect(result.current.catalogueLoading).toBe(false);
    expect(result.current.isDeviceSettled?.('account-self')).toBe(true);
  });

  it('reads the remembered controller through the controlled host while locations are still loading', () => {
    const controllerId = 'self-mac';
    const hostDeviceId = 'remote-host';
    const catalogueKey = modelCatalogKey(controllerId, hostDeviceId)!;
    const { result, rerender } = renderHook(() => usePickerPluginEngines({
      hostDeviceId, activeDeviceId: controllerId, rememberedDeviceIds: [controllerId],
    }));

    expect(mocks.hostLocations).toBeUndefined();
    expect(mocks.deviceCatalogueKeys).toEqual([catalogueKey]);
    expect(mocks.readRemoteCatalogues).toHaveBeenCalledExactlyOnceWith(catalogueKey);
    expect(result.current.catalogueLoading).toBe(true);
    expect(result.current.isDeviceSettled?.('unknown-peer')).toBe(false);

    mocks.hostLocations = [];
    rerender();
    expect(result.current.isDeviceSettled?.('unknown-peer')).toBe(true);
    expect(result.current.catalogueLoading).toBe(true);

    mocks.deviceCatalogues = new Map([[catalogueKey, []]]);
    rerender();
    expect(result.current.isDeviceSettled?.(controllerId)).toBe(true);
    expect(result.current.catalogueLoading).toBe(false);
  });

  it('discovers controlled host peer/share plugin sources and reads catalogues via modelCatalogKey', () => {
    mocks.hostLocations = [
      { agentDeviceId: 'self-mac', name: 'My Mac' },
      { agentDeviceId: 'share:s-plugin', name: 'Magi Share', favoriteSource: { providerId: 'acp-plugin:dsh:dsh' } },
      { agentDeviceId: 'share:s-builtin', name: 'OpenAI Share', favoriteSource: { providerId: 'openai' } },
    ];
    const selfKey = modelCatalogKey('self-mac', 'remote-host')!;
    const shareKey = modelCatalogKey('share:s-plugin', 'remote-host')!;
    const rememberedKey = modelCatalogKey('offline-peer', 'remote-host')!;
    mocks.remoteHostEngines = [
      {
        key: 'agy:agy',
        providerId: 'acp-plugin:agy:agy',
        ghostId: 'agy',
        harnessId: 'agy',
        name: 'Antigravity',
        availability: { state: 'available' },
        models: [{ id: 'gemini-3-pro', displayName: 'Gemini 3 Pro' }],
        permissionModes: [{ id: 'ask' }],
        defaultPermissionMode: 'ask',
      },
    ];
    mocks.deviceCatalogues = new Map([
      [
        shareKey,
        [
          {
            key: 'dsh:dsh',
            providerId: 'acp-plugin:dsh:dsh',
            ghostId: 'dsh',
            harnessId: 'dsh',
            name: 'DeepSeek Harness',
            availability: { state: 'available' },
            remoteUse: { supported: true, enabled: true },
            models: [{ id: 'deepseek-v4', displayName: 'DeepSeek V4' }],
            permissionModes: [{ id: 'ask' }],
            defaultPermissionMode: 'ask',
          },
        ],
      ],
    ]);

    const { result } = renderHook(() =>
      usePickerPluginEngines({
        enabled: true,
        hostDeviceId: 'remote-host',
        rememberedDeviceIds: ['offline-peer'],
      }),
    );

    expect(mocks.locationCalls).toContainEqual({ host: 'remote-host', self: 'self-mac' });
    expect(mocks.deviceCatalogueKeys).toEqual([selfKey, shareKey, rememberedKey]);
    expect(mocks.readRemoteCatalogues).toHaveBeenCalledWith(rememberedKey);
    expect(result.current.hasSources).toBe(true);
    expect(result.current.engines.map((e) => [e.providerId, e.deviceId ?? null, e.deviceName ?? null])).toEqual([
      ['acp-plugin:agy:agy', null, null],
      ['acp-plugin:dsh:dsh', 'share:s-plugin', '来自 Magi 的分享'],
    ]);
  });

  it('automatically merges hydrated Meka Hub ACP engines, deduplicates live entries, and respects remote/host guards', () => {
    mocks.selectableDevices = [];
    mekaHubTesting.setSnapshot(buildMekaHubAcpCatalog());

    const { result, rerender } = renderHook(
      (props: { hostDeviceId?: string; allowRemote?: boolean } = {}) => usePickerPluginEngines(props),
      { initialProps: {} },
    );

    expect(result.current.hasSources).toBe(true);
    expect(result.current.engines.map((engine) => [engine.providerId, engine.deviceId ?? null])).toEqual([
      ['acp-plugin:antigravity:agy', 'share:s-hub-acp'],
      ['acp-plugin:cursor:cli', 'own-mac'],
      ['acp-plugin:local-hub:agent', null],
    ]);
    const hydratedShare = result.current.findEngine('acp-plugin:antigravity:agy', 'share:s-hub-acp');
    expect(hydratedShare?.name).toBe('Antigravity');
    expect(hydratedShare?.deviceName).toBe('Alice · Alice Mac');
    expect(hydratedShare?.models).toEqual([
      {
        id: 'gemini-3-pro',
        displayName: 'Gemini 3 Pro',
        efforts: ['low', 'high'],
        defaultEffort: 'high',
      },
    ]);

    mocks.selectableDevices = [{ deviceId: 'own-mac', name: 'Own Studio Live', online: true }];
    mocks.deviceCatalogues = new Map([
      [
        'own-mac',
        [
          {
            key: 'cursor:cli',
            providerId: 'acp-plugin:cursor:cli',
            ghostId: 'cursor',
            harnessId: 'cli',
            name: 'Cursor CLI Live',
            availability: { state: 'available' },
            remoteUse: { supported: true, enabled: true },
            models: [{ id: 'cursor-fast', displayName: 'Cursor Fast Live' }],
            permissionModes: [{ id: 'ask' }],
            defaultPermissionMode: 'ask',
          },
        ],
      ],
    ]);
    rerender({});
    const ownMatches = result.current.engines.filter(
      (engine) => engine.providerId === 'acp-plugin:cursor:cli' && engine.deviceId === 'own-mac',
    );
    expect(ownMatches).toHaveLength(1);
    expect(ownMatches[0]?.name).toBe('Cursor CLI Live');

    rerender({ allowRemote: false });
    expect(result.current.engines.map((engine) => [engine.providerId, engine.deviceId ?? null])).toEqual([
      ['acp-plugin:local-hub:agent', null],
    ]);

    rerender({ hostDeviceId: 'remote-host' });
    expect(
      result.current.engines.some((engine) => engine.providerId === 'acp-plugin:antigravity:agy'),
    ).toBe(false);
    expect(
      result.current.engines.some((engine) => engine.providerId === 'acp-plugin:local-hub:agent'),
    ).toBe(false);
  });

  it('sets remoteUse on hydrated Cindy Meka shared ACP engines and marks them settled for remote workspaces', () => {
    mekaHubTesting.setSnapshot(buildMekaHubAcpCatalog());
    const { result } = renderHook(() =>
      usePickerPluginEngines({
        enabled: true,
        allowRemote: true,
        activeDeviceId: 'share:s-hub-acp',
      }),
    );

    const hydratedShare = result.current.engines.find(
      (engine) => engine.providerId === 'acp-plugin:antigravity:agy' && engine.deviceId === 'share:s-hub-acp',
    );
    expect(hydratedShare?.remoteUse).toEqual({ supported: true, enabled: true });
    expect(result.current.isDeviceSettled?.('share:s-hub-acp')).toBe(true);
    expect(result.current.catalogueLoading).toBe(false);
    expect(mocks.deviceCatalogueKeys).toContain('share:s-hub-acp');
  });
});
