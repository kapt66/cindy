import { useCallback, useEffect, useMemo, useRef } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';

import {
  useDeviceLinkConnectionStatus,
  useDeviceLinkDeviceList,
} from '@/features/device-link/useDeviceLinkDeviceList';
import { useControlledModelLocations } from '@/hooks/useControlledModelLocations';
import { useSelectableDevices } from '@/hooks/useControllableDevices';
import {
  findPluginEngine,
  requestPluginEnginesRefresh,
  useDevicesPluginEngines,
  usePluginEngines,
  usePluginEnginesSettled,
  useRemotePluginEngines,
} from '@/hooks/usePluginEngines';
import { useCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import { deviceDisplayName } from '@/lib/deviceName';
import {
  controlledPluginEngineSources,
  findPluginEngineForDisplay,
  normalizePluginEngineDeviceId,
  remotePluginEngineChoices,
  type PluginEngineChoice,
  type PluginEngineSource,
} from '@/lib/pluginEngineSelection';
import { useRemoteProviderDisable } from '@/lib/remoteProviderDisable';
import { useProviderShareAgentDevices } from '@/features/provider-share/useProviderShareAgentDevices';
import { useMekaProviderHubCatalog } from '@/hooks/useMekaProviderHubCatalog';
import {
  buildHydratedHubPluginEngineChoices,
  buildMekaHubDeviceLinkContext,
  evaluateMekaHubSharedSourceState,
  managedMekaHubShareDeviceIds,
  mergeHydratedHubPluginEngineChoices,
  selectEagerRemotePluginEngineCatalogueKeys,
} from '@/lib/mekaProviderHubModel';
import { modelCatalogKey } from '../../shared/controlledModelCatalog';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';

export { normalizePluginEngineDeviceId } from '@/lib/pluginEngineSelection';

export interface UsePickerPluginEnginesOptions {
  enabled?: boolean;
  allowRemote?: boolean;
  hostDeviceId?: string | null;
  rememberedDeviceIds?: readonly (string | null | undefined)[];
  activeDeviceId?: string | null;
}

export interface PickerPluginEnginesResult {
  engines: readonly PluginEngineChoice[];
  localDeviceId: string | null;
  catalogueLoading?: boolean;
  hasSources: boolean;
  readCatalogue: () => void;
  findEngine: (providerId: string | null | undefined, deviceId?: string | null) => PluginEngineChoice | null;
  isDeviceSettled?: (deviceId?: string | null) => boolean;
}

export function usePickerPluginEngines(
  options: UsePickerPluginEnginesOptions = {},
): PickerPluginEnginesResult {
  const enabled = options.enabled !== false;
  const remoteEnabled = enabled && options.allowRemote !== false;
  const allDevices = useDeviceLinkDeviceList();
  const deviceLinkStatus = useDeviceLinkConnectionStatus();
  const authDeviceId = useCurrentAuthDeviceId();
  const selfDeviceId = authDeviceId || deviceLinkStatus.selfDeviceId || allDevices?.find((device) => device.isSelf)?.deviceId || null;
  const hostDeviceId = normalizePluginEngineDeviceId(options.hostDeviceId, null, selfDeviceId) ?? undefined;
  const activeHostDeviceId = enabled ? hostDeviceId : undefined;
  const localDeviceId = hostDeviceId ?? selfDeviceId;
  const activeDeviceId = normalizePluginEngineDeviceId(options.activeDeviceId, localDeviceId);
  const { devices: selectableDevices, loaded: selectableDevicesLoaded } = useSelectableDevices();
  const mekaHubDeviceLink = useMemo(
    () =>
      buildMekaHubDeviceLinkContext({
        linkStatus: deviceLinkStatus.linkStatus,
        selectableDevices,
        selectableDevicesLoaded,
        allDevices,
        selfDeviceId,
      }),
    [allDevices, deviceLinkStatus.linkStatus, selectableDevices, selectableDevicesLoaded, selfDeviceId],
  );

  const rememberedKey = JSON.stringify(
    Array.from(
      new Set(
        [...(options.rememberedDeviceIds ?? []), options.activeDeviceId]
          .map((id) => normalizePluginEngineDeviceId(id, hostDeviceId, selfDeviceId))
          .filter((id): id is string => id !== null && !isSharedTaskPeer(id)),
      ),
    ),
  );
  const rememberedIds = useMemo<readonly string[]>(
    () => JSON.parse(rememberedKey) as string[],
    [rememberedKey],
  );

  const {
    pluginEngineDevices: sharedPluginEngineDevices = [],
    nameFor: providerShareDeviceName,
    isReceived: isReceivedProviderShare,
  } = useProviderShareAgentDevices(remoteEnabled ? rememberedIds : [], remoteEnabled ? activeHostDeviceId : undefined);
  const hostLocations = useControlledModelLocations(remoteEnabled ? activeHostDeviceId : undefined, selfDeviceId);

  const localNeeded = enabled && !hostDeviceId;
  const localEngines = usePluginEngines(localNeeded);
  const localSettled = usePluginEnginesSettled(localNeeded);

  const {
    engines: remoteHostEngines,
    settled: remoteHostSettled,
    refresh: refreshRemoteHostEngines,
  } = useRemotePluginEngines(
    activeHostDeviceId,
    activeHostDeviceId ? 'once' : false,
  );

  const remoteDisable = useRemoteProviderDisable();
  const { catalog: mekaHubCatalog } = useMekaProviderHubCatalog();
  const managedHubShareDeviceIds = useMemo(
    () => managedMekaHubShareDeviceIds(mekaHubCatalog),
    [mekaHubCatalog],
  );
  const hydratedHubPluginEngines = useMemo<readonly PluginEngineChoice[]>(() => {
    if (!enabled || hostDeviceId) return [];
    const choices = buildHydratedHubPluginEngineChoices(mekaHubCatalog, {
      deviceLink: mekaHubDeviceLink,
    });
    return remoteEnabled ? choices : choices.filter((choice) => !choice.deviceId);
  }, [enabled, hostDeviceId, mekaHubCatalog, mekaHubDeviceLink, remoteEnabled]);

  const remoteSources = useMemo<readonly PluginEngineSource[]>(() => {
    if (!remoteEnabled) return [];
    const sources: PluginEngineSource[] = hostDeviceId
      ? controlledPluginEngineSources(
          hostDeviceId,
          hostLocations?.filter((location) => !isSharedTaskPeer(location.agentDeviceId))
            .map(({ agentDeviceId: deviceId, name, favoriteSource }) => ({ deviceId, name, favoriteSource })),
          (id) => isReceivedProviderShare?.(id) ? providerShareDeviceName?.(id) : null,
        )
      : [
          ...selectableDevices.filter(({ deviceId, online }) =>
            deviceId !== selfDeviceId && !isProviderShareAgentDeviceId(deviceId) && !isSharedTaskPeer(deviceId)
              && (online || rememberedIds.includes(deviceId))),
          ...sharedPluginEngineDevices,
        ];
    const byId = new Map(sources.map(({ deviceId, name, catalogueKey }) =>
      [deviceId, { deviceId, name, catalogueKey }] as const));
    if (!hostDeviceId) {
      const groupStatus = mekaHubCatalog.assignedGroup?.status ?? null;
      for (const source of mekaHubCatalog.sharedSources) {
        if (source.bindMode === 'local_self' || source.providerKind !== 'plugin') continue;
        const state = evaluateMekaHubSharedSourceState(source, {
          groupStatus,
          deviceLink: mekaHubDeviceLink,
        });
        if (!state.selectable || !state.deviceId || byId.has(state.deviceId)) continue;
        byId.set(state.deviceId, {
          deviceId: state.deviceId,
          name: `${source.ownerName} · ${source.hostDeviceName}`,
          catalogueKey: undefined,
        });
      }
    }
    for (const deviceId of rememberedIds) {
      if (byId.has(deviceId)) continue;
      const name = (isProviderShareAgentDeviceId(deviceId) && (!hostDeviceId || isReceivedProviderShare?.(deviceId))
        ? providerShareDeviceName?.(deviceId) : null)
        ?? selectableDevices.find((device) => device.deviceId === deviceId)?.name
        ?? allDevices?.find((device) => device.deviceId === deviceId)?.name
        ?? null;
      byId.set(deviceId, { deviceId, name, catalogueKey: hostDeviceId ? modelCatalogKey(deviceId, hostDeviceId) : undefined });
    }
    return [...byId.values()];
  }, [allDevices, hostDeviceId, hostLocations, isReceivedProviderShare, mekaHubCatalog, mekaHubDeviceLink, providerShareDeviceName, rememberedIds, remoteEnabled,
    selectableDevices, selfDeviceId, sharedPluginEngineDevices]);
  const remoteSourceCatalogueKeys = useMemo(
    () => remoteSources.map((source) => source.catalogueKey ?? source.deviceId),
    [remoteSources],
  );
  const {
    catalogues: remoteCatalogues,
    settled: remoteSettled,
    read: readRemoteCatalogues,
  } = useDevicesPluginEngines(remoteSourceCatalogueKeys);

  const rememberedRemoteCatalogueKey = useMemo(
    () =>
      remoteSources
        .filter((source) => rememberedIds.includes(source.deviceId) || source.deviceId === activeDeviceId)
        .map((source) => source.catalogueKey ?? source.deviceId)
        .join('\n'),
    [activeDeviceId, rememberedIds, remoteSources],
  );
  useEffect(() => {
    if (!enabled || !rememberedRemoteCatalogueKey) return;
    for (const key of rememberedRemoteCatalogueKey.split('\n')) readRemoteCatalogues(key);
  }, [enabled, rememberedRemoteCatalogueKey, readRemoteCatalogues]);

  const eagerRemoteCatalogueKeys = useMemo(
    () =>
      selectEagerRemotePluginEngineCatalogueKeys({
        sources: remoteSources,
        managedShareDeviceIds: managedHubShareDeviceIds,
        activeDeviceIds: new Set([
          ...rememberedIds,
          ...(activeDeviceId ? [activeDeviceId] : []),
        ]),
      }),
    [remoteSources, managedHubShareDeviceIds, rememberedIds, activeDeviceId],
  );
  const engines = useMemo<readonly PluginEngineChoice[]>(() => {
    if (!enabled) return [];
    const remoteChoices = remotePluginEngineChoices(
      remoteSources,
      remoteCatalogues,
      deviceDisplayName,
      localEngines,
      hostDeviceId ? undefined : remoteDisable,
    );
    if (hostDeviceId) {
      const hostList = remoteHostEngines ?? [];
      return remoteChoices.length ? [...hostList, ...remoteChoices] : hostList;
    }
    const base = remoteChoices.length ? [...localEngines, ...remoteChoices] : localEngines;
    return hydratedHubPluginEngines.length > 0
      ? mergeHydratedHubPluginEngineChoices(base, hydratedHubPluginEngines)
      : base;
  }, [
    enabled,
    hostDeviceId,
    remoteHostEngines,
    localEngines,
    remoteCatalogues,
    remoteSources,
    remoteDisable,
    hydratedHubPluginEngines,
  ]);

  const readCatalogue = useCallback(() => {
    if (!enabled) return;
    if (hostDeviceId) refreshRemoteHostEngines();
    else requestPluginEnginesRefresh();
    if (remoteEnabled) {
      for (const key of eagerRemoteCatalogueKeys) readRemoteCatalogues(key);
    }
  }, [enabled, hostDeviceId, refreshRemoteHostEngines, remoteEnabled, eagerRemoteCatalogueKeys, readRemoteCatalogues]);

  const findEngine = useCallback(
    (providerId: string | null | undefined, deviceId?: string | null): PluginEngineChoice | null => {
      if (!providerId) return null;
      const target = normalizePluginEngineDeviceId(deviceId, localDeviceId);
      return findPluginEngineForDisplay(engines, { providerId, deviceId: target })
        ?? (target === null ? findPluginEngine(engines.filter((engine) => !engine.deviceId), providerId) : null);
    },
    [engines, localDeviceId],
  );

  const isDeviceSettled = useCallback(
    (deviceId?: string | null): boolean => {
      if (!enabled) return false;
      const target = normalizePluginEngineDeviceId(deviceId, localDeviceId);
      if (!target) {
        return hostDeviceId ? (remoteHostSettled ?? remoteHostEngines !== null) : localSettled;
      }
      if (!hostDeviceId && hydratedHubPluginEngines.some((engine) => engine.deviceId === target)) {
        return true;
      }
      const source = remoteSources.find((item) => item.deviceId === target);
      if (!source) return !remoteEnabled || (hostDeviceId ? hostLocations !== undefined : selectableDevicesLoaded) || isSharedTaskPeer(target);
      const key = source.catalogueKey ?? source.deviceId;
      return remoteSettled?.get(key) ?? (remoteCatalogues.get(key) != null);
    },
    [enabled, hostDeviceId, hostLocations, hydratedHubPluginEngines, localDeviceId, localSettled, remoteCatalogues, remoteEnabled, remoteHostEngines, remoteHostSettled,
      remoteSettled, remoteSources, selectableDevicesLoaded],
  );

  return {
    engines,
    localDeviceId,
    catalogueLoading: enabled && options.activeDeviceId !== undefined && !isDeviceSettled(activeDeviceId),
    hasSources: enabled && (engines.length > 0 || remoteSources.length > 0),
    readCatalogue,
    findEngine,
    isDeviceSettled,
  };
}
