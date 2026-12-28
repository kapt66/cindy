import { unifiedModelKeyId, type AgentKind, type ProviderView } from '@cindy/model-providers';
import { MEKA_MANAGED_MODEL_PROVIDER_ID } from '../../shared/meka-model-supply-action.js';
import {
  mekaProviderHubDeviceKey,
  type MekaHubAgent,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSharedSource,
} from '../../shared/mekaProviderHub.js';
import { PLUGIN_ENGINE_DEFAULT_MODEL, type PluginEngineView } from '../../shared/pluginEngines.js';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare.js';

export interface AvailableModelProviderRef {
  id: string;
  name: string;
}

export interface AvailableModelItem<
  TProvider extends AvailableModelProviderRef = AvailableModelProviderRef,
> {
  id: string;
  label: string;
  providers: TProvider[];
  defaultProviderId: string | null;
}

export interface AvailablePluginEngineItem {
  providerId: string;
  name: string;
  available: boolean;
  message?: string;
  models: Array<{ id: string; label: string; efforts?: string[] }>;
}

export interface AvailableLocationItem {
  agentDeviceId: string;
  name: string;
}

export function hasMekaProviderHubCatalogPolicy(
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): catalog is MekaProviderHubCatalogSnapshot {
  if (!catalog) return false;
  return catalog.status === 'ready' || catalog.fetchedAt !== null;
}

export function resolveHubSourceDeviceId(source: MekaProviderHubSharedSource): string | null {
  return (
    source.deviceKey ??
    mekaProviderHubDeviceKey(source.bindMode, source.cindyShareId, source.hostDeviceId)
  );
}

function isSourceGovernedByMekaHub(source: MekaProviderHubSharedSource): boolean {
  return (
    source.sourceStatus !== 'closed' &&
    source.membershipState !== 'manual_conflict' &&
    source.membershipState !== 'removing' &&
    source.membershipState !== 'removed'
  );
}

export function isMekaHubSourceBlocked(
  catalog: MekaProviderHubCatalogSnapshot,
  source: MekaProviderHubSharedSource,
): boolean {
  if (source.membershipState === 'manual_conflict') return false;
  if (catalog.assignedGroup?.status === 'paused') return true;
  if (source.sourceStatus === 'paused' || source.sourceStatus === 'closed') return true;
  if (
    source.membershipState === 'paused' ||
    source.membershipState === 'removing' ||
    source.membershipState === 'removed'
  ) {
    return true;
  }
  return false;
}

export function isManagedMekaHubShareDevice(
  catalog: MekaProviderHubCatalogSnapshot,
  agentDeviceId: string | null | undefined,
): boolean {
  if (!agentDeviceId || !isProviderShareAgentDeviceId(agentDeviceId)) return false;
  const shareId = agentDeviceId.slice('share:'.length);
  const matchingShareSources = catalog.sharedSources.filter(
    (source) =>
      source.bindMode === 'share' &&
      (source.cindyShareId === shareId || resolveHubSourceDeviceId(source) === agentDeviceId),
  );
  const isConflictOnly =
    matchingShareSources.length > 0 &&
    matchingShareSources.every((source) => source.membershipState === 'manual_conflict');
  if (isConflictOnly) return false;
  if (catalog.managedShareIds.includes(shareId)) return true;
  return matchingShareSources.some((source) => isSourceGovernedByMekaHub(source));
}

function collectGovernedSourcesForDevice(
  catalog: MekaProviderHubCatalogSnapshot,
  agentDeviceId: string,
  isManagedShare: boolean,
): MekaProviderHubSharedSource[] {
  return catalog.sharedSources.filter((source) => {
    if (resolveHubSourceDeviceId(source) !== agentDeviceId) return false;
    if (source.membershipState === 'manual_conflict') return false;
    if (!isManagedShare && !isSourceGovernedByMekaHub(source)) return false;
    return true;
  });
}

function hubModelMatchesAgentWireId(
  hubModel: MekaProviderHubSharedModel,
  agent: MekaHubAgent,
  wireModelId: string,
): { exactAgentMatch: boolean; modelKeyMatch: boolean } {
  const canonicalWire = unifiedModelKeyId(wireModelId);
  const canonicalKey = unifiedModelKeyId(hubModel.modelKey);
  const modelKeyMatch =
    hubModel.modelKey === wireModelId ||
    hubModel.modelId === wireModelId ||
    canonicalKey === canonicalWire;
  const agentInfo = hubModel.agents[agent];
  const exactAgentMatch =
    agentInfo !== undefined &&
    (agentInfo.wireModelId === wireModelId ||
      unifiedModelKeyId(agentInfo.wireModelId) === canonicalWire ||
      modelKeyMatch);
  return { exactAgentMatch, modelKeyMatch };
}

function isHubProviderModelAllowed(
  catalog: MekaProviderHubCatalogSnapshot,
  providerSources: readonly MekaProviderHubSharedSource[],
  agent: MekaHubAgent,
  wireModelId: string,
  isManagedShare: boolean,
): boolean {
  const openSources = providerSources.filter((source) => !isMekaHubSourceBlocked(catalog, source));
  if (openSources.length === 0) return false;

  let explicitlyBlocked = false;
  for (const source of openSources) {
    for (const hubModel of source.models) {
      const { exactAgentMatch, modelKeyMatch } = hubModelMatchesAgentWireId(
        hubModel,
        agent,
        wireModelId,
      );
      if (hubModel.effectiveStatus === 'open') {
        if (exactAgentMatch) return true;
        if (Object.keys(hubModel.agents).length === 0 && modelKeyMatch) return true;
      } else if (exactAgentMatch || modelKeyMatch) {
        explicitlyBlocked = true;
      }
    }
  }
  if (explicitlyBlocked) return false;
  return !isManagedShare;
}

function isSub2ApiModelBlocked(
  catalog: MekaProviderHubCatalogSnapshot,
  modelId: string,
): boolean {
  if (catalog.sub2apiPolicy.models.length === 0) return false;
  const canonical = unifiedModelKeyId(modelId);
  const matched = catalog.sub2apiPolicy.models.find(
    (item) =>
      item.modelKey === modelId ||
      item.modelId === modelId ||
      unifiedModelKeyId(item.modelKey) === canonical,
  );
  if (!matched) return false;
  return matched.effectiveStatus === 'paused' || matched.effectiveStatus === 'closed';
}

export function filterWorkerAgentLocationsByMekaHub<TLocation extends AvailableLocationItem>(
  locations: readonly TLocation[],
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): TLocation[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog)) return [...locations];
  return locations.filter((location) => {
    if (!isManagedMekaHubShareDevice(catalog, location.agentDeviceId)) return true;
    const matchingSources = catalog.sharedSources.filter(
      (source) =>
        source.membershipState !== 'manual_conflict' &&
        resolveHubSourceDeviceId(source) === location.agentDeviceId,
    );
    return matchingSources.some(
      (source) =>
        !isMekaHubSourceBlocked(catalog, source) &&
        source.models.some((model) => model.effectiveStatus === 'open'),
    );
  });
}

export function filterLocalAvailableModelsByMekaHub<
  TProvider extends AvailableModelProviderRef,
  TEntry extends AvailableModelItem<TProvider>,
>(
  models: readonly TEntry[],
  _agent: AgentKind,
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): TEntry[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog) || catalog.sub2apiPolicy.models.length === 0) {
    return [...models];
  }
  const filtered: TEntry[] = [];
  for (const model of models) {
    if (!isSub2ApiModelBlocked(catalog, model.id)) {
      filtered.push(model);
      continue;
    }
    const remainingProviders = model.providers.filter(
      (provider) => provider.id !== MEKA_MANAGED_MODEL_PROVIDER_ID,
    );
    if (remainingProviders.length === 0) continue;
    const defaultProviderId =
      model.defaultProviderId &&
      remainingProviders.some((provider) => provider.id === model.defaultProviderId)
        ? model.defaultProviderId
        : (remainingProviders[0]?.id ?? null);
    filtered.push({
      ...model,
      providers: remainingProviders,
      defaultProviderId,
    });
  }
  return filtered;
}

export function filterAvailableModelsForDeviceByMekaHub<
  TProvider extends AvailableModelProviderRef,
  TEntry extends AvailableModelItem<TProvider>,
>(
  models: readonly TEntry[],
  agent: AgentKind,
  agentDeviceId: string,
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): TEntry[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog)) return [...models];
  const isManagedShare = isManagedMekaHubShareDevice(catalog, agentDeviceId);
  const matchingSources = collectGovernedSourcesForDevice(catalog, agentDeviceId, isManagedShare);
  if (matchingSources.length === 0) {
    return isManagedShare ? [] : [...models];
  }

  const sourcesByProviderId = new Map<string, MekaProviderHubSharedSource[]>();
  for (const source of matchingSources) {
    const list = sourcesByProviderId.get(source.localProviderId) ?? [];
    list.push(source);
    sourcesByProviderId.set(source.localProviderId, list);
  }

  const filtered: TEntry[] = [];
  for (const model of models) {
    const remainingProviders = model.providers.filter((provider) => {
      const providerSources = sourcesByProviderId.get(provider.id);
      if (!providerSources) return !isManagedShare;
      return isHubProviderModelAllowed(catalog, providerSources, agent, model.id, isManagedShare);
    });
    if (remainingProviders.length === 0) continue;
    const defaultProviderId =
      model.defaultProviderId &&
      remainingProviders.some((provider) => provider.id === model.defaultProviderId)
        ? model.defaultProviderId
        : (remainingProviders[0]?.id ?? null);
    filtered.push({
      ...model,
      providers: remainingProviders,
      defaultProviderId,
    });
  }
  return filtered;
}

export function filterPluginEnginesForDeviceByMekaHub<TEngine extends AvailablePluginEngineItem>(
  pluginEngines: readonly TEngine[],
  agentDeviceId: string,
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): TEngine[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog)) return [...pluginEngines];
  const isManagedShare = isManagedMekaHubShareDevice(catalog, agentDeviceId);
  const matchingSources = collectGovernedSourcesForDevice(catalog, agentDeviceId, isManagedShare);
  if (matchingSources.length === 0) {
    return isManagedShare ? [] : [...pluginEngines];
  }

  const sourcesByProviderId = new Map<string, MekaProviderHubSharedSource[]>();
  for (const source of matchingSources) {
    const list = sourcesByProviderId.get(source.localProviderId) ?? [];
    list.push(source);
    sourcesByProviderId.set(source.localProviderId, list);
  }

  const filtered: TEngine[] = [];
  for (const engine of pluginEngines) {
    const providerSources = sourcesByProviderId.get(engine.providerId);
    if (!providerSources) {
      if (!isManagedShare) filtered.push(engine);
      continue;
    }
    const openSources = providerSources.filter((source) => !isMekaHubSourceBlocked(catalog, source));
    if (openSources.length === 0) continue;

    const concreteModels = engine.models.filter((item) => item.id !== PLUGIN_ENGINE_DEFAULT_MODEL);
    const keptConcreteModels = concreteModels.filter((item) =>
      isHubProviderModelAllowed(catalog, openSources, 'acp', item.id, isManagedShare),
    );
    if (keptConcreteModels.length === 0 && (concreteModels.length > 0 || isManagedShare)) {
      continue;
    }
    const defaultModel = engine.models.find((item) => item.id === PLUGIN_ENGINE_DEFAULT_MODEL);
    filtered.push({
      ...engine,
      models: defaultModel ? [defaultModel, ...keptConcreteModels] : keptConcreteModels,
    });
  }
  return filtered;
}

const PROVIDER_VIEW_AGENTS: readonly AgentKind[] = ['codex', 'claude-code', 'pi'];

export function filterProviderViewsForDeviceByMekaHub(
  views: readonly ProviderView[],
  agentDeviceId: string,
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): ProviderView[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog)) return [...views];
  const isManagedShare = isManagedMekaHubShareDevice(catalog, agentDeviceId);
  const matchingSources = collectGovernedSourcesForDevice(catalog, agentDeviceId, isManagedShare);
  if (matchingSources.length === 0) {
    return isManagedShare ? [] : [...views];
  }
  const sourcesByProviderId = new Map<string, MekaProviderHubSharedSource[]>();
  for (const source of matchingSources) {
    const list = sourcesByProviderId.get(source.localProviderId) ?? [];
    list.push(source);
    sourcesByProviderId.set(source.localProviderId, list);
  }
  const filtered: ProviderView[] = [];
  for (const view of views) {
    const providerSources = sourcesByProviderId.get(view.id);
    if (!providerSources) {
      if (!isManagedShare) filtered.push(view);
      continue;
    }
    const openSources = providerSources.filter((source) => !isMekaHubSourceBlocked(catalog, source));
    if (openSources.length === 0) continue;
    const nextModels: ProviderView['models'] = { ...view.models };
    let hadAny = false;
    let keptAny = false;
    for (const agent of PROVIDER_VIEW_AGENTS) {
      const list = view.models[agent];
      if (!list) continue;
      if (list.length > 0) hadAny = true;
      const kept = list.filter((model) =>
        isHubProviderModelAllowed(catalog, openSources, agent, model.id, isManagedShare),
      );
      nextModels[agent] = kept;
      if (kept.length > 0) keptAny = true;
    }
    if (!keptAny && (hadAny || isManagedShare)) continue;
    filtered.push({ ...view, models: nextModels });
  }
  return filtered;
}

export function filterPluginEngineViewsForDeviceByMekaHub(
  engines: readonly PluginEngineView[],
  agentDeviceId: string,
  catalog: MekaProviderHubCatalogSnapshot | null | undefined,
): PluginEngineView[] {
  if (!hasMekaProviderHubCatalogPolicy(catalog)) return [...engines];
  const isManagedShare = isManagedMekaHubShareDevice(catalog, agentDeviceId);
  const matchingSources = collectGovernedSourcesForDevice(catalog, agentDeviceId, isManagedShare);
  if (matchingSources.length === 0) {
    return isManagedShare ? [] : [...engines];
  }
  const sourcesByProviderId = new Map<string, MekaProviderHubSharedSource[]>();
  for (const source of matchingSources) {
    const list = sourcesByProviderId.get(source.localProviderId) ?? [];
    list.push(source);
    sourcesByProviderId.set(source.localProviderId, list);
  }
  const filtered: PluginEngineView[] = [];
  for (const engine of engines) {
    const providerSources = sourcesByProviderId.get(engine.providerId);
    if (!providerSources) {
      if (!isManagedShare) filtered.push(engine);
      continue;
    }
    const openSources = providerSources.filter((source) => !isMekaHubSourceBlocked(catalog, source));
    if (openSources.length === 0) continue;
    const keptModels = engine.models.filter((item) =>
      item.id === PLUGIN_ENGINE_DEFAULT_MODEL
        || isHubProviderModelAllowed(catalog, openSources, 'acp', item.id, isManagedShare),
    );
    if (keptModels.length === 0 && (engine.models.length > 0 || isManagedShare)) continue;
    filtered.push({ ...engine, models: keptModels });
  }
  return filtered;
}
