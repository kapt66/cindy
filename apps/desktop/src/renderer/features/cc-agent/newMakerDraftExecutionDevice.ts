import type { MekaProviderHubCatalogSnapshot } from '../../../shared/mekaProviderHub';
import {
  isSelectionOwnedByMekaHub,
  type MekaHubSelectionOrigin,
} from '@/hooks/useMekaProviderHubCatalog';
import { isManagedByMekaHub } from '@/lib/mekaProviderHubModel';

export interface DraftExecutionDeviceInput {
  effectiveBuiltinAgentDeviceId: string | null | undefined;
  controlledPluginEnginesAllowed: boolean;
  dlPluginEngineDeviceId: string | null | undefined;
  activePluginEngineDeviceId: string | null | undefined;
  rememberedPluginEngineDeviceId: string | null | undefined;
  hasActivePluginEngine: boolean;
  unresolvedDraftPluginEngine: boolean;
}

export interface DraftExecutionDeviceResolution {
  effectivePluginEngineDeviceId: string | null;
  effectiveExecutionDeviceId: string | null;
  isRemoteExecutionDraft: boolean;
  isPluginEngineExecution: boolean;
}

export function resolveDraftExecutionDevice(
  input: DraftExecutionDeviceInput,
): DraftExecutionDeviceResolution {
  const effectivePluginEngineDeviceId = input.controlledPluginEnginesAllowed
    ? (input.dlPluginEngineDeviceId ?? null)
    : (input.activePluginEngineDeviceId ?? input.rememberedPluginEngineDeviceId ?? null);
  const isPluginEngineExecution = input.hasActivePluginEngine || input.unresolvedDraftPluginEngine;
  const effectiveExecutionDeviceId = isPluginEngineExecution
    ? effectivePluginEngineDeviceId
    : (input.effectiveBuiltinAgentDeviceId ?? null);
  return {
    effectivePluginEngineDeviceId,
    effectiveExecutionDeviceId,
    isRemoteExecutionDraft: effectiveExecutionDeviceId != null,
    isPluginEngineExecution,
  };
}

export interface DraftMekaHubOwnershipInput {
  catalog: MekaProviderHubCatalogSnapshot;
  origin: MekaHubSelectionOrigin | null;
  isPluginEngineExecution: boolean;
  effectiveExecutionDeviceId: string | null;
  pluginEngineProviderId: string | null | undefined;
  pluginEngineModelId: string | null | undefined;
  builtinProviderId: string | null | undefined;
  builtinModelId: string | null | undefined;
  hasActivePluginModel: boolean;
  hasActiveModelGroup: boolean;
}

export function isDraftSelectionOwnedByMekaHub(input: DraftMekaHubOwnershipInput): boolean {
  if (input.hasActivePluginModel || input.hasActiveModelGroup) return false;
  const deviceId = input.effectiveExecutionDeviceId;
  const providerId = input.isPluginEngineExecution
    ? (input.pluginEngineProviderId ?? null)
    : (input.builtinProviderId ?? null);
  const modelId = input.isPluginEngineExecution
    ? (input.pluginEngineModelId ?? null)
    : (input.builtinModelId ?? null);
  if (
    isSelectionOwnedByMekaHub(
      input.catalog,
      { deviceId, providerId, modelId },
      input.origin,
    )
  ) {
    return true;
  }
  return isManagedByMekaHub(input.catalog, { deviceId, providerId });
}

export type DraftAgentDeviceBannerMode =
  | 'none'
  | 'source-route'
  | 'local-workspace'
  | 'elsewhere-workspace';

export function resolveDraftAgentDeviceBannerMode(input: {
  activeSourceRouteName: string | null | undefined;
  isRemoteExecutionDraft: boolean;
  activeDraftOwnedByMekaHub: boolean;
  isDeviceLinkDraft: boolean;
  isRemoteProjectDraft: boolean;
  isPsbChannelSelected: boolean;
  isPsbDraft: boolean;
}): DraftAgentDeviceBannerMode {
  if (input.isRemoteExecutionDraft && input.activeSourceRouteName) {
    return 'source-route';
  }
  if (!input.isRemoteExecutionDraft || input.activeDraftOwnedByMekaHub) {
    return 'none';
  }
  return (
    input.isDeviceLinkDraft
    || input.isRemoteProjectDraft
    || input.isPsbChannelSelected
    || input.isPsbDraft
  )
    ? 'elsewhere-workspace'
    : 'local-workspace';
}
