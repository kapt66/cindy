/**
 * usePickerPluginEngines — shared plugin engine source collector for model pickers outside the
 * composer (IM defaults, Feishu groups, Hook workspace prefs, Model Groups, Orca worker creation).
 *
 * Mirrors CCAgentSessionView / NewMakerDraftRoute:
 *  - On this computer (`hostDeviceId` omitted): combines local plugin engines, online same-account
 *    peer computers, received plugin-engine provider shares, and any remembered offline/selected
 *    device IDs so saved plugin engine routes always resolve their name/icon/modes.
 *  - On a remote host (`hostDeviceId` set): reads that host's own plugin engines (via Device Link),
 *    discovers its peer computers and received plugin-engine shares via `useControlledModelLocations`
 *    + `controlledPluginEngineSources`, and routes all non-host catalogue reads through
 *    `modelCatalogKey(id, hostDeviceId)` so the controlled computer resolves them with its own grants.
 *
 * When `enabled` is false, all remote location/share/catalogue reads are gated off so mounted
 * closed popovers emit zero Device Link traffic.
 */
import { useCallback, useEffect, useMemo } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';

import { useDeviceLinkDeviceList } from '@/features/device-link/useDeviceLinkDeviceList';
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
import { modelCatalogKey } from '../../shared/controlledModelCatalog';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';

export { normalizePluginEngineDeviceId } from '@/lib/pluginEngineSelection';

export interface UsePickerPluginEnginesOptions {
  /** Whether plugin engines can be selected in this picker (e.g. false for SSH or closed modal). */
  enabled?: boolean;
  /** Whether the host may browse engines on other devices. */
  allowRemote?: boolean;
  /**
   * When set, list plugin engines offered by that remote host computer rather than this computer
   * + all peer computers (e.g. editing a remote computer's settings or spawning on a remote Lead).
   */
  hostDeviceId?: string | null;
  /** Currently saved/selected plugin engine device IDs to keep resolved even if offline. */
  rememberedDeviceIds?: readonly (string | null | undefined)[];
  /** Device of the selected plugin engine. Null means the picker host. */
  activeDeviceId?: string | null;
}

export interface PickerPluginEnginesResult {
  engines: readonly PluginEngineChoice[];
  /** The device ID represented by an engine choice without a deviceId. */
  localDeviceId: string | null;
  /** The selected engine's device catalogue is still loading. */
  catalogueLoading?: boolean;
  /** True when at least one engine or remote/shared source is available to browse. */
  hasSources: boolean;
  /** Ask local/remote plugins to refresh/read catalogues when the picker opens. */
  readCatalogue: () => void;
  /** Find a matching plugin engine choice by providerId and optional execution deviceId. */
  findEngine: (providerId: string | null | undefined, deviceId?: string | null) => PluginEngineChoice | null;
  /** Whether the engine list for a target device (null = host computer) has settled. */
  isDeviceSettled?: (deviceId?: string | null) => boolean;
}

export function usePickerPluginEngines(
  options: UsePickerPluginEnginesOptions = {},
): PickerPluginEnginesResult {
  const enabled = options.enabled !== false;
  const remoteEnabled = enabled && options.allowRemote !== false;
  const allDevices = useDeviceLinkDeviceList();
  const authDeviceId = useCurrentAuthDeviceId();
  const selfDeviceId = authDeviceId || allDevices?.find((device) => device.isSelf)?.deviceId || null;
  const hostDeviceId = normalizePluginEngineDeviceId(options.hostDeviceId, null, selfDeviceId) ?? undefined;
  const activeHostDeviceId = enabled ? hostDeviceId : undefined;
  const localDeviceId = hostDeviceId ?? selfDeviceId;
  const activeDeviceId = normalizePluginEngineDeviceId(options.activeDeviceId, localDeviceId);
  const { devices: selectableDevices, loaded: selectableDevicesLoaded } = useSelectableDevices();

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

  // Gate both share and controlled-location hooks on `enabled` so closed popovers issue zero
  // Device Link requests (provider-sharing.md §5.1).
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
  }, [allDevices, hostDeviceId, hostLocations, isReceivedProviderShare, providerShareDeviceName, rememberedIds, remoteEnabled,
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

  const remoteDisable = useRemoteProviderDisable();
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
    return remoteChoices.length ? [...localEngines, ...remoteChoices] : localEngines;
  }, [
    enabled,
    hostDeviceId,
    remoteHostEngines,
    localEngines,
    remoteCatalogues,
    remoteSources,
    remoteDisable,
  ]);

  const readCatalogue = useCallback(() => {
    if (!enabled) return;
    if (hostDeviceId) refreshRemoteHostEngines();
    else requestPluginEnginesRefresh();
    if (remoteEnabled) readRemoteCatalogues();
  }, [enabled, hostDeviceId, refreshRemoteHostEngines, remoteEnabled, readRemoteCatalogues]);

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
      const source = remoteSources.find((item) => item.deviceId === target);
      if (!source) return !remoteEnabled || (hostDeviceId ? hostLocations !== undefined : selectableDevicesLoaded) || isSharedTaskPeer(target);
      const key = source.catalogueKey ?? source.deviceId;
      return remoteSettled?.get(key) ?? (remoteCatalogues.get(key) != null);
    },
    [enabled, hostDeviceId, hostLocations, localDeviceId, localSettled, remoteCatalogues, remoteEnabled, remoteHostEngines, remoteHostSettled,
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
