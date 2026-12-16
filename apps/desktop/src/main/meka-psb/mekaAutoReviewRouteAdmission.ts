import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getPluginHarnessRegistry } from '../cindy-brain/pluginHarnesses.js';
import { isDeviceLinkPeerOnline, onDeviceLinkConnectivitySignal, onRemotePushChannel } from '../device-link/index.js';
import { onAgentNetDirectoryChange, onAgentNetPathChange } from '../device-link/agentNetRuntime.js';
import { readXdGatewayApiKey } from '../im/shared/apiKey.js';
import { onActiveCatalogChanged } from '../maker-host/active-catalog.js';
import { getDesktopProviderService } from '../maker-host/createDesktopProviderService.js';
import { onProviderDisableChange, readModelDisableOverrides } from '../maker-host/model-disable-store.js';
import { hasCustomProviderKey } from '../maker-host/provider-route.js';
import { listPluginEngineViews } from '../maker-ipc/pluginEnginesIpc.js';
import { auxiliaryChainSessionCandidates } from '../maker-ipc/pluginTaskDefaultRoute.js';
import { onModelGroupsStoredChanged, readModelGroupsConfigForSelected } from '../model-groups/store.js';
import { readRemotePluginEngines } from '../remote-agent/controller/deviceCatalog.desktop.js';
import { getAuxiliaryModelSettingsStore } from '../utility-model/auxiliary-model-settings-store.js';
import { getEffectiveAuxiliaryModelRefs } from '../utility-model/resolveAuxiliaryModelChain.js';

import { isModelCatalogSourceChange } from '../../shared/controlledModelCatalog.js';
import { expandMergedSources, findModelGroupRoute } from '../../shared/modelGroups.js';
import { createMekaAutoReviewRouteAdmission } from './mekaAutoReviewRouteAdmissionCore.js';

export { createMekaAutoReviewRouteAdmission } from './mekaAutoReviewRouteAdmissionCore.js';
export type { AutoReviewRouteReadiness, ResolvedAutoReviewExecution } from './mekaAutoReviewRouteAdmissionCore.js';

export const { validateAutoReviewModelSelection, resolveAutoReviewExecution, evaluateAutoReviewReadiness } = createMekaAutoReviewRouteAdmission({
  scope: () => isAppSessionBoundaryPending() ? null : activeOwnerScopeKey(),
  providers: () => getDesktopProviderService({ allowSideEffects: false }).listProviders({ allowSideEffects: false, snapshotOnly: true }),
  modelGroup: groupId => {
    const config = readModelGroupsConfigForSelected();
    const route = findModelGroupRoute(config, { type: 'route', id: groupId });
    return route && expandMergedSources(route, config);
  },
  auxiliaryRoutes: () => auxiliaryChainSessionCandidates(getEffectiveAuxiliaryModelRefs()),
  overrides: readModelDisableOverrides,
  isDeviceOnline: isDeviceLinkPeerOnline,
  localEngines: listPluginEngineViews,
  remoteEngines: (deviceId, preSend) => readRemotePluginEngines(deviceId, { live: true, preSend }),
  hasApiKey: hasCustomProviderKey,
  hasGatewayKey: () => !!readXdGatewayApiKey(),
});

export function subscribeAutoReviewRouteChanges(listener: () => void): () => void {
  const subscriptions = [
    onModelGroupsStoredChanged(listener),
    getAuxiliaryModelSettingsStore().onChanged(listener),
    onActiveCatalogChanged(listener),
    onProviderDisableChange(listener),
    getPluginHarnessRegistry().onChange(listener),
    onDeviceLinkConnectivitySignal(listener),
    onAgentNetDirectoryChange(listener),
    onAgentNetPathChange(listener),
    onRemotePushChannel((_deviceId, channel) => { if (isModelCatalogSourceChange(channel)) listener(); }),
  ];
  return () => { for (const stop of subscriptions) stop(); };
}
