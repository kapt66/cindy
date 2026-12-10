import { useState } from 'react';
import type { ForkTarget } from '@cindy/maker-shared/fork-request';
import { ModelRouteSelectorContent } from '@/components/new-chat/ModelRouteSelector';
import { useTransientModelPickerPreferences } from '@/components/new-chat/modelPickerPreferences';
import { useModelPickerAgents } from '@/hooks/useAvailableAgents';
import { usePluginModelPickerEngines } from '@/hooks/usePluginModelPickerEngines';
import { modelCatalogKey } from '../../../shared/controlledModelCatalog';
import { useCurrentAuthDeviceId } from '@/lib/authDeviceIdStore';
import { normalizePluginEngineDeviceId, PLUGIN_ENGINE_DEFAULT_MODEL } from '@/lib/pluginEngineSelection';
import type { Effort } from '@/lib/userPreferences.types';

/** Draft-only selection. Uses the task host's ordinary model/location catalog. */
export function ForkTargetPicker({ deviceId, onChange }: {
  deviceId?: string;
  onChange(target: ForkTarget): void;
}) {
  const [route, setRoute] = useState<ForkTarget>();
  const selfDeviceId = useCurrentAuthDeviceId();
  const effectiveAgentDeviceId = normalizePluginEngineDeviceId(route?.agentDeviceId, deviceId, selfDeviceId);
  const agentKind = route?.agentKind;
  const isAcpRoute = agentKind === 'acp';
  const builtinAgentKind = agentKind === 'acp' ? undefined : agentKind;
  const builtinAgentDeviceId = isAcpRoute ? null : effectiveAgentDeviceId;
  const preferences = useTransientModelPickerPreferences(deviceId);
  const agents = useModelPickerAgents(builtinAgentKind ?? 'codex',
    modelCatalogKey(builtinAgentDeviceId ?? deviceId, deviceId));
  const update = (next: ForkTarget) => { setRoute(next); onChange(next); };
  const pluginEngines = usePluginModelPickerEngines({
    enabled: true, allowRemote: true, hostDeviceId: deviceId,
    active: route ? { agentKind: route.agentKind === 'claude-code' ? 'cc' : route.agentKind,
      model: route.model, providerId: route.providerId, agentDeviceId: effectiveAgentDeviceId, effort: route.effort ?? '' } : null,
    onSelect: selection => {
      update({ agentKind: 'acp', providerId: selection.providerId,
        model: selection.modelId || PLUGIN_ENGINE_DEFAULT_MODEL, effort: selection.effort ?? '',
        fastMode: false, agentDeviceId: selection.deviceId ?? null });
      return true;
    },
  });
  return <ModelRouteSelectorContent
    purpose="task-config"
    deviceId={deviceId} agentDeviceId={builtinAgentDeviceId}
    preferenceStore={preferences} unifiedAgents={agents} pluginEngines={pluginEngines}
    modelId={isAcpRoute ? '' : route?.model ?? ''} currentProviderId={isAcpRoute ? null : route?.providerId ?? null}
    vendorKey={builtinAgentKind === 'claude-code' ? 'cc' : builtinAgentKind}
    effort={(isAcpRoute ? '' : route?.effort ?? '') as Effort} fastMode={!isAcpRoute && (route?.fastMode ?? false)}
    onModelChange={() => false}
    onEffortChange={effort => { if (route) update({ ...route, effort }); }}
    onFastModeChange={fastMode => { if (route) update({ ...route, fastMode }); }}
    onUnifiedSelect={({ providerId, modelId, engine, effort, fast, agentDevice }) => {
      update({ providerId, model: modelId, agentKind: engine === 'cc' ? 'claude-code' : engine,
        effort: effort ?? '', fastMode: fast, agentDeviceId: agentDevice?.deviceId ?? null });
      return true;
    }}
  />;
}
