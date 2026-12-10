import { useMemo } from 'react';

import type { PluginEnginesPickerProps } from '@/components/new-chat/PluginEnginesSection';
import { usePickerPluginEngines } from '@/hooks/usePickerPluginEngines';
import {
  PLUGIN_ENGINE_DEFAULT_MODEL,
  normalizePluginEngineDeviceId,
  type PluginEngineSelection,
} from '@/lib/pluginEngineSelection';
import { isPluginEngineEffort } from '../../shared/pluginEngines';

export interface PluginModelPickerActiveRoute {
  agentKind?: string;
  providerId?: string | null;
  model?: string;
  effort?: string;
  agentDeviceId?: string | null;
}

/** Adapts a plugin surface's saved route and callbacks to the shared picker catalogue. */
export function usePluginModelPickerEngines({
  enabled,
  allowRemote,
  hostDeviceId,
  active,
  onSelect,
  onSelectEffort,
}: {
  enabled: boolean;
  allowRemote: boolean;
  /** Plugin execution computer when editing remotely; omitted for this computer. */
  hostDeviceId?: string;
  active: PluginModelPickerActiveRoute | null | undefined;
  onSelect(selection: PluginEngineSelection): void | boolean | Promise<boolean>;
  onSelectEffort?(selection: PluginEngineSelection): void | boolean | Promise<boolean>;
}): PluginEnginesPickerProps | undefined {
  const providerId = active?.agentKind === 'acp' ? active.providerId : undefined;
  const activeDeviceId = providerId ? active?.agentDeviceId ?? null : undefined;
  const { engines, localDeviceId, catalogueLoading, readCatalogue } = usePickerPluginEngines({
    enabled, allowRemote, hostDeviceId, activeDeviceId,
  });
  const deviceId = normalizePluginEngineDeviceId(activeDeviceId, localDeviceId);
  const modelId = active?.model?.trim() || PLUGIN_ENGINE_DEFAULT_MODEL;
  const effort = isPluginEngineEffort(active?.effort) ? active.effort : undefined;

  return useMemo<PluginEnginesPickerProps | undefined>(() => {
    if (!enabled) return undefined;
    return {
      engines,
      active: providerId ? { providerId, modelId, ...(deviceId ? { deviceId } : {}), ...(effort ? { effort } : {}) } : null,
      catalogueLoading,
      onSelect,
      ...(onSelectEffort ? { onSelectEffort } : {}),
      readCatalogue,
    };
  }, [enabled, engines, providerId, modelId, deviceId, effort, catalogueLoading, onSelect, onSelectEffort, readCatalogue]);
}