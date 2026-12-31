import {
  DEFAULT_CUSTOM_CONTEXT_WINDOW,
  getModel,
  isLocalOnlyProviderForAgent,
  isSubscriptionDirectModel,
  unifiedModelEntries,
  unifiedModelKeyId,
  type AgentKind,
  type CatalogModel,
  type Effort as CatalogEffort,
  type ProviderView,
  type UnifiedAgentCapability,
  type UnifiedModelEntry,
} from '@cindy/model-providers';
import type { TFunction } from 'i18next';
import { matchesModelName, modelBrand, type ModelBrand } from '@/lib/modelDisplayNames';
import type { Effort } from '@/lib/userPreferences.types';
import {
  agentDeviceFavoriteSource,
  isNonLocalModelFavoriteSource,
  parseAgentDeviceFavoriteSource,
  parseProviderShareFavoriteSource,
} from '@cindy/device-link';
import {
  entryMatchesModelId,
  type UnifiedAnchor,
} from '@/components/new-chat/unifiedModelSelection';
import {
  mekaProviderHubDeviceKey,
  normalizeMekaHubCustomName,
  type MekaHubAccessStatus,
  type MekaHubAgent,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSharedSource,
} from '../../shared/mekaProviderHub';
import {
  canCombineAgentDeviceWithRemoteHost,
  parseMcprRemoteHostId,
} from '../../shared/meka-router';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace';
import {
  evaluatePsbAutoReviewCandidate,
  evaluatePsbAutoReviewProviderShareAvailability,
  type PsbAutoReviewDeviceAvailability,
} from '../../shared/mekaAutoReviewRoutePolicy';
import { remoteCodexProviderAvailability } from '../../shared/remoteCodexAvailability';
import { modelCatalogKey } from '../../shared/controlledModelCatalog';
import {
  isPluginEngineEffort,
  pluginEngineKeyFromProviderId,
  type PluginEngineEffort,
  type PluginEngineModel,
  type PluginEngineView,
} from '../../shared/pluginEngines';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare';
import type { AgentCapabilities } from '@/hooks/useAgentCapabilities';
import type { DeviceProvidersPayload } from '@/hooks/useDeviceProviders';
import {
  isSamePluginEngineChoice,
  PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES,
  type PluginEngineChoice,
  type PluginEngineModelRow,
  type PluginEngineSource,
} from '@/lib/pluginEngineSelection';

export const BUILTIN_MEKA_HUB_AGENTS: readonly AgentKind[] = ['claude-code', 'codex', 'pi'];
export const ALL_MEKA_HUB_AGENTS: readonly MekaHubAgent[] = ['claude-code', 'codex', 'pi', 'acp'];

export interface MekaHubCollectionSelection {
  deviceId: string | null;
  providerId: string | null;
  modelId: string;
  agent: MekaHubAgent | null;
  effort?: Effort;
  fast?: boolean | 'ultrafast';
  thinkingEnabled?: boolean;
  favoriteUid?: string | null;
}

export function isBuiltinMekaHubAgent(agent: MekaHubAgent): agent is AgentKind {
  return agent !== 'acp';
}

export type MekaHubSourceStatusKind =
  | 'ready'
  | 'pairing'
  | 'paused'
  | 'offline'
  | 'device_link_stopped'
  | 'device_unreachable'
  | 'manual_conflict'
  | 'local_workspace_only'
  | 'closed';

export interface MekaHubDeviceLinkContext {
  readonly linkStatus?: 'stopped' | 'connecting' | 'online' | null;
  readonly selectableDevicesLoaded?: boolean;
  readonly selectableDeviceIds?: ReadonlySet<string>;
  readonly onlineDeviceIds?: ReadonlySet<string>;
  readonly selfDeviceId?: string | null;
}

export function buildMekaHubDeviceLinkContext(args: {
  readonly linkStatus?: 'stopped' | 'connecting' | 'online' | null;
  readonly selectableDevices: readonly { deviceId: string; online: boolean }[];
  readonly selectableDevicesLoaded: boolean;
  readonly allDevices?: readonly { deviceId: string; online: boolean; isSelf?: boolean }[] | null;
  readonly selfDeviceId?: string | null;
}): MekaHubDeviceLinkContext {
  const resolvedSelfDeviceId =
    args.selfDeviceId ?? args.allDevices?.find((device) => device.isSelf)?.deviceId ?? null;
  const selectableDeviceIds = new Set(args.selectableDevices.map((device) => device.deviceId));
  const onlineDeviceIds = new Set<string>();
  const onlineSource = args.allDevices ?? args.selectableDevices;
  for (const device of onlineSource) {
    if (device.online) onlineDeviceIds.add(device.deviceId);
  }
  return {
    linkStatus: args.linkStatus ?? null,
    selectableDevicesLoaded: args.selectableDevicesLoaded,
    selectableDeviceIds,
    onlineDeviceIds,
    selfDeviceId: resolvedSelfDeviceId,
  };
}

export type MekaHubModelBlockReason =
  | MekaHubSourceStatusKind
  | 'model_paused'
  | 'model_closed';

export interface MekaHubSharedSourceEvaluation {
  kind: MekaHubSourceStatusKind;
  selectable: boolean;
  deviceId: string | null;
}

export interface MekaHubSharedModelEvaluation {
  selectable: boolean;
  reasonKind: MekaHubModelBlockReason;
}

export interface MekaHubSub2ApiPolicyEvaluation {
  status: MekaHubAccessStatus;
  reason: string | null;
}

export function resolveMekaHubSourceDeviceId(source: MekaProviderHubSharedSource): string | null {
  return source.deviceKey ?? mekaProviderHubDeviceKey(source.bindMode, source.cindyShareId, source.hostDeviceId);
}

export function resolveSub2ApiPolicyStatus(
  catalog: MekaProviderHubCatalogSnapshot,
  modelId: string,
): MekaHubSub2ApiPolicyEvaluation {
  const canonical = unifiedModelKeyId(modelId);
  const matched = catalog.sub2apiPolicy.models.find(
    (item) =>
      item.modelKey === modelId ||
      item.modelId === modelId ||
      unifiedModelKeyId(item.modelKey) === canonical,
  );
  if (!matched) return { status: 'open', reason: null };
  return { status: matched.effectiveStatus, reason: matched.reason ?? null };
}

export type MekaHubTargetTransport = 'local' | 'psb' | 'mcpr' | 'ssh';

export interface MekaHubTargetContext {
  transport: MekaHubTargetTransport;
  remoteHostId?: string | null;
  psbAutoReview?: boolean;
  remoteCodexOauthEgress?: boolean;
  remoteCodexExecServerSupported?: boolean;
  localOnlyReason?: string | null;
  allowedRemoteBuiltinAgents?: readonly AgentKind[];
  allowRemoteAcp?: boolean;
  hasGatewayKey?: boolean;
}

export function resolveMekaHubTargetContext(input?: {
  remoteHostId?: string | null;
  remoteCodexTransport?: 'ssh' | 'mcpr' | 'psb';
  psbAutoReview?: boolean;
  remoteCodexOauthEgress?: boolean;
  remoteCodexExecServerSupported?: boolean;
  localOnlyReason?: string | null;
  isRemoteWorkspace?: boolean;
  hasGatewayKey?: boolean;
}): MekaHubTargetContext {
  if (!input) return { transport: 'local' };
  const psbAutoReview = input.psbAutoReview === true;
  const transport: MekaHubTargetTransport = psbAutoReview
    ? 'psb'
    : input.remoteHostId
      ? parsePsbRemoteHostId(input.remoteHostId) !== null
        ? 'psb'
        : parseMcprRemoteHostId(input.remoteHostId) !== null
          ? 'mcpr'
          : 'ssh'
      : input.remoteCodexTransport
        ? input.remoteCodexTransport
        : input.isRemoteWorkspace
          ? 'ssh'
          : 'local';
  if (transport === 'local') {
    return {
      transport: 'local',
      ...(input.localOnlyReason ? { localOnlyReason: input.localOnlyReason } : {}),
      ...(input.hasGatewayKey !== undefined ? { hasGatewayKey: input.hasGatewayKey } : {}),
    };
  }
  const probeRemoteHostId = psbAutoReview
    ? 'psb:auto-review'
    : input.remoteHostId || `${transport}:workspace`;
  const codexExecServerSupported = input.remoteCodexExecServerSupported === true;
  const rawAllowedRemoteBuiltinAgents = BUILTIN_MEKA_HUB_AGENTS.filter((agent) =>
    canCombineAgentDeviceWithRemoteHost(agent, probeRemoteHostId),
  );
  const allowedRemoteBuiltinAgents = codexExecServerSupported
    ? rawAllowedRemoteBuiltinAgents
    : rawAllowedRemoteBuiltinAgents.filter((agent) => agent !== 'codex');
  const allowRemoteAcp = canCombineAgentDeviceWithRemoteHost('acp', probeRemoteHostId);
  return {
    transport,
    ...(input.remoteHostId ? { remoteHostId: input.remoteHostId } : {}),
    ...(psbAutoReview ? { psbAutoReview: true } : {}),
    ...(input.remoteCodexOauthEgress ? { remoteCodexOauthEgress: true } : {}),
    ...(input.remoteCodexExecServerSupported !== undefined
      ? { remoteCodexExecServerSupported: codexExecServerSupported }
      : {}),
    ...(input.localOnlyReason ? { localOnlyReason: input.localOnlyReason } : {}),
    allowedRemoteBuiltinAgents,
    allowRemoteAcp,
    ...(input.hasGatewayKey !== undefined ? { hasGatewayKey: input.hasGatewayKey } : {}),
  };
}

function resolveEffectiveTargetContext(options?: {
  isRemoteWorkspace?: boolean;
  targetContext?: MekaHubTargetContext;
}): MekaHubTargetContext {
  if (options?.targetContext) return options.targetContext;
  if (options?.isRemoteWorkspace) return resolveMekaHubTargetContext({ isRemoteWorkspace: true });
  return { transport: 'local' };
}

export function evaluateMekaHubSharedSourceState(
  source: MekaProviderHubSharedSource,
  options?: {
    isRemoteWorkspace?: boolean;
    targetContext?: MekaHubTargetContext;
    groupStatus?: MekaHubAccessStatus | null;
    deviceLink?: MekaHubDeviceLinkContext;
  },
): MekaHubSharedSourceEvaluation {
  const deviceId = resolveMekaHubSourceDeviceId(source);
  if (source.sourceStatus === 'closed') {
    return { kind: 'closed', selectable: false, deviceId };
  }
  const target = resolveEffectiveTargetContext(options);
  if (target.transport !== 'local') {
    if (source.bindMode === 'local_self') {
      if (source.providerKind === 'plugin' && target.allowRemoteAcp !== true) {
        return { kind: 'local_workspace_only', selectable: false, deviceId: null };
      }
    } else if (source.providerKind === 'plugin') {
      if (target.allowRemoteAcp !== true) {
        return { kind: 'local_workspace_only', selectable: false, deviceId };
      }
    } else if ((target.allowedRemoteBuiltinAgents?.length ?? 0) === 0) {
      return { kind: 'local_workspace_only', selectable: false, deviceId };
    }
  }
  if (options?.groupStatus === 'paused' || source.sourceStatus === 'paused') {
    return { kind: 'paused', selectable: false, deviceId };
  }
  if (source.membershipState === 'manual_conflict') {
    return { kind: 'manual_conflict', selectable: false, deviceId };
  }
  if (source.bindMode === 'local_self') {
    return { kind: 'ready', selectable: true, deviceId: null };
  }
  if (source.bindMode === 'own_device') {
    if (!deviceId) {
      return { kind: 'pairing', selectable: false, deviceId };
    }
    const deviceLink = options?.deviceLink;
    const isSelfDevice = Boolean(deviceLink?.selfDeviceId && deviceId === deviceLink.selfDeviceId);
    if (!isSelfDevice && deviceLink) {
      if (deviceLink.linkStatus === 'stopped') {
        return { kind: 'device_link_stopped', selectable: false, deviceId };
      }
      if (
        deviceLink.selectableDevicesLoaded === true &&
        deviceLink.selectableDeviceIds &&
        !deviceLink.selectableDeviceIds.has(deviceId)
      ) {
        return { kind: 'device_unreachable', selectable: false, deviceId };
      }
      if (
        deviceLink.selectableDevicesLoaded === true &&
        deviceLink.onlineDeviceIds &&
        !deviceLink.onlineDeviceIds.has(deviceId)
      ) {
        return { kind: 'offline', selectable: false, deviceId };
      }
    }
    if (!source.hostOnline) {
      return { kind: 'offline', selectable: false, deviceId };
    }
    return { kind: 'ready', selectable: true, deviceId };
  }
  if (source.membershipState === 'paused') {
    return { kind: 'paused', selectable: false, deviceId };
  }
  if (source.membershipState === 'removing' || source.membershipState === 'removed') {
    return { kind: 'closed', selectable: false, deviceId };
  }
  if (!deviceId || source.membershipState !== 'synced') {
    return { kind: 'pairing', selectable: false, deviceId };
  }
  if (!source.hostOnline) {
    return { kind: 'offline', selectable: false, deviceId };
  }
  return { kind: 'ready', selectable: true, deviceId };
}

export function evaluateMekaHubModelSelectable(
  source: MekaProviderHubSharedSource,
  model: MekaProviderHubSharedModel,
  options?: {
    isRemoteWorkspace?: boolean;
    targetContext?: MekaHubTargetContext;
    groupStatus?: MekaHubAccessStatus | null;
    deviceLink?: MekaHubDeviceLinkContext;
  },
): MekaHubSharedModelEvaluation {
  if (model.effectiveStatus === 'closed') {
    return { selectable: false, reasonKind: 'model_closed' };
  }
  const sourceState = evaluateMekaHubSharedSourceState(source, options);
  if (sourceState.kind === 'local_workspace_only') {
    return { selectable: false, reasonKind: 'local_workspace_only' };
  }
  if (sourceState.kind === 'closed') {
    return { selectable: false, reasonKind: 'closed' };
  }
  if (model.effectiveStatus === 'paused') {
    return { selectable: false, reasonKind: 'model_paused' };
  }
  return { selectable: sourceState.selectable, reasonKind: sourceState.kind };
}

export function collectHubCatalogAgents(
  catalog: MekaProviderHubCatalogSnapshot,
  allowedBuiltinAgents?: readonly AgentKind[],
): MekaHubAgent[] {
  const allowedBuiltinSet = allowedBuiltinAgents?.length ? new Set<AgentKind>(allowedBuiltinAgents) : null;
  const found = new Set<MekaHubAgent>();
  for (const source of catalog.sharedSources) {
    if (source.sourceStatus === 'closed') continue;
    for (const model of source.models) {
      if (model.effectiveStatus === 'closed') continue;
      for (const agent of ALL_MEKA_HUB_AGENTS) {
        if (!model.agents[agent]) continue;
        if (isBuiltinMekaHubAgent(agent) && allowedBuiltinSet && !allowedBuiltinSet.has(agent)) {
          continue;
        }
        found.add(agent);
      }
    }
  }
  return ALL_MEKA_HUB_AGENTS.filter((agent) => found.has(agent));
}

export function isManagedByMekaHub(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId?: string | null | undefined;
  },
): boolean {
  const deviceId = target.deviceId ?? null;
  if (!deviceId) return false;
  if (isProviderShareAgentDeviceId(deviceId)) {
    const shareId = deviceId.slice('share:'.length);
    const matchingShareSources = catalog.sharedSources.filter(
      (source) =>
        source.bindMode === 'share' &&
        (source.cindyShareId === shareId || resolveMekaHubSourceDeviceId(source) === deviceId),
    );
    if (matchingShareSources.length > 0) {
      return matchingShareSources.some(
        (source) =>
          source.sourceStatus !== 'closed' &&
          source.membershipState !== 'manual_conflict' &&
          source.membershipState !== 'removing' &&
          source.membershipState !== 'removed' &&
          (!target.providerId || source.localProviderId === target.providerId),
      );
    }
    return catalog.managedShareIds.includes(shareId);
  }
  if (!target.providerId) return false;
  return catalog.sharedSources.some(
    (source) =>
      source.bindMode === 'own_device' &&
      source.sourceStatus !== 'closed' &&
      source.membershipState !== 'manual_conflict' &&
      source.membershipState !== 'removing' &&
      source.membershipState !== 'removed' &&
      resolveMekaHubSourceDeviceId(source) === deviceId &&
      source.localProviderId === target.providerId,
  );
}

export function managedMekaHubProviderKey(deviceId: string, providerId: string): string {
  return `${deviceId}::${providerId}`;
}

export function managedMekaHubProviderKeys(
  catalog: MekaProviderHubCatalogSnapshot,
): ReadonlySet<string> {
  const set = new Set<string>();
  for (const source of catalog.sharedSources) {
    if (
      source.sourceStatus === 'closed' ||
      source.membershipState === 'manual_conflict' ||
      source.membershipState === 'removing' ||
      source.membershipState === 'removed'
    ) {
      continue;
    }
    if (source.bindMode !== 'share' && source.bindMode !== 'own_device') continue;
    const deviceId = resolveMekaHubSourceDeviceId(source);
    if (!deviceId) continue;
    set.add(managedMekaHubProviderKey(deviceId, source.localProviderId));
  }
  return set;
}

export function managedMekaHubShareIds(catalog: MekaProviderHubCatalogSnapshot): ReadonlySet<string> {
  const set = new Set<string>();
  for (const shareId of catalog.managedShareIds) {
    const conflictOnly = catalog.sharedSources.some(
      (source) =>
        source.bindMode === 'share' &&
        source.cindyShareId === shareId &&
        source.membershipState === 'manual_conflict',
    );
    if (!conflictOnly) set.add(shareId);
  }
  for (const source of catalog.sharedSources) {
    if (
      source.bindMode === 'share' &&
      source.cindyShareId &&
      source.sourceStatus !== 'closed' &&
      source.membershipState !== 'manual_conflict' &&
      source.membershipState !== 'removing' &&
      source.membershipState !== 'removed'
    ) {
      set.add(source.cindyShareId);
    }
  }
  return set;
}

export function managedMekaHubShareDeviceIds(catalog: MekaProviderHubCatalogSnapshot): ReadonlySet<string> {
  const set = new Set<string>();
  for (const shareId of managedMekaHubShareIds(catalog)) {
    set.add(`share:${shareId}`);
  }
  return set;
}

export function isMekaHubManagedShareDevice(
  catalog: MekaProviderHubCatalogSnapshot,
  deviceId: string | null | undefined,
): boolean {
  if (!deviceId || !isProviderShareAgentDeviceId(deviceId)) return false;
  return isManagedByMekaHub(catalog, { deviceId });
}

export function findMekaHubSource(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
  },
): MekaProviderHubSharedSource | undefined {
  if (!target.providerId) return undefined;
  const targetDeviceId = target.deviceId ?? null;
  return catalog.sharedSources.find(
    (source) =>
      source.sourceStatus !== 'closed' &&
      source.localProviderId === target.providerId &&
      resolveMekaHubSourceDeviceId(source) === targetDeviceId,
  );
}

export function hasVisibleLocalSelfMekaHubSource(
  catalog: MekaProviderHubCatalogSnapshot,
  allowedBuiltinAgents?: readonly AgentKind[],
): boolean {
  const allowedBuiltinSet = allowedBuiltinAgents?.length
    ? new Set<AgentKind>(allowedBuiltinAgents)
    : null;
  for (const source of catalog.sharedSources) {
    if (source.bindMode !== 'local_self' || source.sourceStatus === 'closed') continue;
    for (const model of source.models) {
      if (model.effectiveStatus === 'closed') continue;
      if (model.agents.acp) return true;
      for (const agent of BUILTIN_MEKA_HUB_AGENTS) {
        if (!model.agents[agent]) continue;
        if (!allowedBuiltinSet || allowedBuiltinSet.has(agent)) return true;
      }
    }
  }
  return false;
}

function normalizeMekaLabelKey(value: string): string {
  return value.trim().toLowerCase();
}

function formatMekaHubRawFullSourceLabel(source: MekaProviderHubSharedSource): string {
  const providerName = source.providerName?.trim() || '';
  const deviceName = source.hostDeviceName?.trim() || '';
  const ownerName = source.ownerName?.trim() || '';
  if (source.bindMode === 'own_device' || source.bindMode === 'local_self') {
    return [providerName, deviceName].filter(Boolean).join(' · ') || source.localProviderId;
  }
  const includeOwner =
    Boolean(ownerName) &&
    (!deviceName || !deviceName.toLowerCase().includes(ownerName.toLowerCase()));
  return (
    [providerName, includeOwner ? ownerName : null, deviceName].filter(Boolean).join(' · ') ||
    source.localProviderId
  );
}

function wrapMekaHubCustomNameWithRaw(customName: string, rawFull: string): string {
  if (!customName) return rawFull;
  if (!rawFull || normalizeMekaLabelKey(customName) === normalizeMekaLabelKey(rawFull)) {
    return customName;
  }
  return `${customName} (${rawFull})`;
}

export function formatMekaHubFullSourceLabel(source: MekaProviderHubSharedSource): string {
  const customName = normalizeMekaHubCustomName(source.customName) ?? '';
  return wrapMekaHubCustomNameWithRaw(customName, formatMekaHubRawFullSourceLabel(source));
}

export interface MekaHubSourceDisambiguation {
  differentiator: string | null;
  compactLabel: string;
  qualifiedLabel: string;
  fullLabel: string;
  fullTooltipLabel: string;
}

export function disambiguateMekaHubSources(
  sources: readonly MekaProviderHubSharedSource[],
): Map<string, MekaHubSourceDisambiguation> {
  interface WorkingRecord {
    source: MekaProviderHubSharedSource;
    customName: string;
    hasCustomName: boolean;
    baseLabel: string;
    normBase: string;
    provider: string;
    owner: string;
    device: string;
    normProvider: string;
    normOwner: string;
    normDevice: string;
    prefix: string | null;
    compactLabel: string;
    fullLabel: string;
  }

  const seenSourceIds = new Set<string>();
  const records: WorkingRecord[] = [];
  for (const source of sources) {
    if (seenSourceIds.has(source.sourceId)) continue;
    seenSourceIds.add(source.sourceId);
    const provider = source.providerName?.trim() || source.localProviderId;
    const customName = normalizeMekaHubCustomName(source.customName) ?? '';
    const hasCustomName = customName.length > 0;
    const baseLabel = hasCustomName ? customName : provider;
    const owner = source.ownerName?.trim() || '';
    const device = source.hostDeviceName?.trim() || '';
    records.push({
      source,
      customName,
      hasCustomName,
      baseLabel,
      normBase: normalizeMekaLabelKey(baseLabel),
      provider,
      owner,
      device,
      normProvider: normalizeMekaLabelKey(provider),
      normOwner: normalizeMekaLabelKey(owner),
      normDevice: normalizeMekaLabelKey(device),
      prefix: null,
      compactLabel: baseLabel,
      fullLabel: formatMekaHubFullSourceLabel(source),
    });
  }

  const byBase = new Map<string, WorkingRecord[]>();
  for (const rec of records) {
    const list = byBase.get(rec.normBase);
    if (list) list.push(rec);
    else byBase.set(rec.normBase, [rec]);
  }

  for (const rec of records) {
    const sameBase = byBase.get(rec.normBase)!;
    if (sameBase.length <= 1) {
      rec.prefix = null;
    } else if (
      rec.owner &&
      sameBase.filter((item) => item.normOwner === rec.normOwner).length === 1
    ) {
      rec.prefix = rec.owner;
    } else if (
      rec.device &&
      sameBase.filter((item) => item.normDevice === rec.normDevice).length === 1
    ) {
      rec.prefix = rec.device;
    } else if (
      rec.owner &&
      rec.device &&
      sameBase.filter(
        (item) => item.normOwner === rec.normOwner && item.normDevice === rec.normDevice,
      ).length === 1
    ) {
      rec.prefix = `${rec.owner} · ${rec.device}`;
    } else if (
      rec.hasCustomName &&
      rec.provider &&
      sameBase.filter((item) => item.normProvider === rec.normProvider).length === 1
    ) {
      rec.prefix = rec.provider;
    } else {
      rec.prefix =
        rec.source.bindMode === 'share'
          ? ([rec.owner, rec.device].filter(Boolean).join(' · ') || null)
          : (rec.device || rec.owner || null);
    }
    rec.compactLabel = rec.prefix ? `${rec.prefix} · ${rec.baseLabel}` : rec.baseLabel;
  }

  const groupByKey = (keyOf: (rec: WorkingRecord) => string): Map<string, WorkingRecord[]> => {
    const grouped = new Map<string, WorkingRecord[]>();
    for (const rec of records) {
      const key = normalizeMekaLabelKey(keyOf(rec));
      const list = grouped.get(key);
      if (list) list.push(rec);
      else grouped.set(key, [rec]);
    }
    return grouped;
  };

  for (const bucket of groupByKey((rec) => rec.compactLabel).values()) {
    if (bucket.length < 2) continue;
    const distinctPairs = new Set(bucket.map((item) => `${item.normOwner}\0${item.normDevice}`));
    if (distinctPairs.size < 2) continue;
    for (const item of bucket) {
      if (!item.owner || !item.device) continue;
      const escalated = `${item.owner} · ${item.device}`;
      if (item.prefix !== escalated) {
        item.prefix = escalated;
        item.compactLabel = `${item.prefix} · ${item.baseLabel}`;
      }
    }
  }

  const compactBuckets = groupByKey((rec) => rec.compactLabel);
  const usedCompactKeys = new Set<string>();
  for (const [key, bucket] of compactBuckets) {
    if (bucket.length === 1) usedCompactKeys.add(key);
  }
  for (const bucket of compactBuckets.values()) {
    if (bucket.length < 2) continue;
    let ordinal = 1;
    for (const item of bucket) {
      for (;;) {
        const candidatePrefix = item.prefix
          ? `${item.prefix} #${ordinal}`
          : `#${ordinal}`;
        const candidateCompact = `${candidatePrefix} · ${item.baseLabel}`;
        const candidateKey = normalizeMekaLabelKey(candidateCompact);
        ordinal += 1;
        if (!usedCompactKeys.has(candidateKey)) {
          item.prefix = candidatePrefix;
          item.compactLabel = candidateCompact;
          usedCompactKeys.add(candidateKey);
          break;
        }
      }
    }
  }

  for (const bucket of groupByKey((rec) => rec.fullLabel).values()) {
    if (bucket.length < 2) continue;
    const distinctPairs = new Set(bucket.map((item) => `${item.normOwner}\0${item.normDevice}`));
    if (distinctPairs.size < 2) continue;
    for (const item of bucket) {
      const rawEscalated =
        [item.provider, item.owner, item.device].filter(Boolean).join(' · ') ||
        item.source.localProviderId;
      item.fullLabel = wrapMekaHubCustomNameWithRaw(item.customName, rawEscalated);
    }
  }

  const fullBuckets = groupByKey((rec) => rec.fullLabel);
  const usedFullKeys = new Set<string>();
  for (const [key, bucket] of fullBuckets) {
    if (bucket.length === 1) usedFullKeys.add(key);
  }
  for (const bucket of fullBuckets.values()) {
    if (bucket.length < 2) continue;
    let ordinal = 1;
    for (const item of bucket) {
      for (;;) {
        const candidateFull = item.fullLabel ? `${item.fullLabel} #${ordinal}` : `#${ordinal}`;
        const candidateKey = normalizeMekaLabelKey(candidateFull);
        ordinal += 1;
        if (!usedFullKeys.has(candidateKey)) {
          item.fullLabel = candidateFull;
          usedFullKeys.add(candidateKey);
          break;
        }
      }
    }
  }

  const result = new Map<string, MekaHubSourceDisambiguation>();
  for (const rec of records) {
    result.set(rec.source.sourceId, {
      differentiator: rec.hasCustomName ? rec.compactLabel : rec.prefix,
      compactLabel: rec.compactLabel,
      qualifiedLabel: `Cindy Meka · ${rec.compactLabel}`,
      fullLabel: rec.fullLabel,
      fullTooltipLabel: rec.fullLabel ? `Cindy Meka · ${rec.fullLabel}` : 'Cindy Meka',
    });
  }
  return result;
}

function findMekaHubCatalogModelMatch(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
    agent?: MekaHubAgent | null | undefined;
  },
): { source: MekaProviderHubSharedSource; model: MekaProviderHubSharedModel } | null {
  if (!target.modelId) return null;
  const targetDeviceId = target.deviceId ?? null;
  const canonicalTarget = unifiedModelKeyId(target.modelId);
  for (const source of catalog.sharedSources) {
    if (source.sourceStatus === 'closed') continue;
    if (resolveMekaHubSourceDeviceId(source) !== targetDeviceId) continue;
    if (target.providerId && source.localProviderId !== target.providerId) continue;
    for (const model of source.models) {
      if (model.effectiveStatus === 'closed') continue;
      if (
        model.modelKey === target.modelId ||
        model.modelId === target.modelId ||
        unifiedModelKeyId(model.modelKey) === canonicalTarget
      ) {
        return { source, model };
      }
      const agentsToCheck = target.agent ? [target.agent] : ALL_MEKA_HUB_AGENTS;
      for (const agent of agentsToCheck) {
        const info = model.agents[agent];
        if (!info) continue;
        if (
          info.wireModelId === target.modelId ||
          unifiedModelKeyId(info.wireModelId) === canonicalTarget
        ) {
          return { source, model };
        }
      }
    }
  }
  return null;
}

export function findMekaHubCatalogModelDisplayName(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
    agent?: MekaHubAgent | null | undefined;
  },
): string | null {
  return findMekaHubCatalogModelMatch(catalog, target)?.model.displayName ?? null;
}

export function resolveMekaHubTriggerDisambiguator(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
    agent?: MekaHubAgent | null | undefined;
  },
): string | null {
  const matched = findMekaHubCatalogModelMatch(catalog, target);
  if (!matched) return null;
  const normalizedTargetName = normalizeMekaLabelKey(matched.model.displayName);
  const matchingSources: MekaProviderHubSharedSource[] = [];
  for (const source of catalog.sharedSources) {
    if (source.sourceStatus === 'closed') continue;
    if (
      source.models.some(
        (candidate) =>
          candidate.effectiveStatus !== 'closed' &&
          normalizeMekaLabelKey(candidate.displayName) === normalizedTargetName,
      )
    ) {
      matchingSources.push(source);
    }
  }
  if (matchingSources.length <= 1) {
    return normalizeMekaHubCustomName(matched.source.customName);
  }
  const entry = disambiguateMekaHubSources(matchingSources).get(matched.source.sourceId);
  return entry ? (entry.differentiator ?? entry.compactLabel) : null;
}

export function isMekaHubPluginEngineSource(source: MekaProviderHubSharedSource): boolean {
  return (
    source.providerKind === 'plugin' ||
    pluginEngineKeyFromProviderId(source.localProviderId) !== null ||
    source.models.some((model) => model.agents.acp !== undefined)
  );
}

export function selectEagerRemoteCatalogKeys(args: {
  deviceIds: readonly string[];
  catalogHostDeviceId?: string | null;
  managedShareDeviceIds: ReadonlySet<string>;
  activeDeviceIds: ReadonlySet<string>;
  hasCachedCatalog?: (catalogKey: string) => boolean;
}): { catalogKeys: string[]; keyByDeviceId: Map<string, string> } {
  const catalogKeys: string[] = [];
  const keyByDeviceId = new Map<string, string>();
  for (const deviceId of args.deviceIds) {
    const key = modelCatalogKey(deviceId, args.catalogHostDeviceId ?? undefined);
    if (!key) continue;
    const isManagedShare = args.managedShareDeviceIds.has(deviceId);
    if (isManagedShare && !args.activeDeviceIds.has(deviceId) && !args.hasCachedCatalog?.(key)) {
      continue;
    }
    catalogKeys.push(key);
    keyByDeviceId.set(deviceId, key);
  }
  return { catalogKeys, keyByDeviceId };
}

export function selectEagerRemotePluginEngineCatalogueKeys(args: {
  sources: readonly PluginEngineSource[];
  managedShareDeviceIds: ReadonlySet<string>;
  activeDeviceIds: ReadonlySet<string>;
}): string[] {
  const keys: string[] = [];
  for (const source of args.sources) {
    if (args.managedShareDeviceIds.has(source.deviceId) && !args.activeDeviceIds.has(source.deviceId)) {
      continue;
    }
    keys.push(source.catalogueKey ?? source.deviceId);
  }
  return keys;
}

export function selectWarmCapabilityKeys(args: {
  groups: readonly { deviceId: string; entries: readonly UnifiedModelEntry[] }[];
  catalogHostDeviceId?: string | null;
  managedShareDeviceIds: ReadonlySet<string>;
  activeDeviceIds: ReadonlySet<string>;
}): string[] {
  const keys: string[] = [];
  for (const group of args.groups) {
    if (group.entries.length === 0) continue;
    if (args.managedShareDeviceIds.has(group.deviceId) && !args.activeDeviceIds.has(group.deviceId)) {
      continue;
    }
    const key = modelCatalogKey(group.deviceId, args.catalogHostDeviceId ?? undefined);
    if (key) keys.push(key);
  }
  return keys;
}

export function buildHydratedHubProviderView(
  source: MekaProviderHubSharedSource,
  groupStatus?: MekaHubAccessStatus | null,
  deviceLink?: MekaHubDeviceLinkContext,
): ProviderView {
  const state = evaluateMekaHubSharedSourceState(source, { groupStatus, deviceLink });
  const models: Partial<Record<AgentKind, CatalogModel[]>> = {};
  const routing: ProviderView['routing'] = {};
  const agents = new Set<AgentKind>();
  if (state.selectable) {
    for (const model of source.models) {
      if (model.effectiveStatus !== 'open') continue;
      for (const agent of BUILTIN_MEKA_HUB_AGENTS) {
        const info = model.agents[agent];
        if (!info) continue;
        agents.add(agent);
        const list = models[agent] ?? [];
        const efforts = (info.efforts ?? []) as CatalogModel['efforts'];
        const defaultEffort =
          info.defaultEffort && efforts.includes(info.defaultEffort as never)
            ? (info.defaultEffort as CatalogModel['defaultEffort'])
            : efforts[0] ?? null;
        list.push({
          id: info.wireModelId,
          name: model.displayName,
          contextWindow: info.contextWindow ?? DEFAULT_CUSTOM_CONTEXT_WINDOW,
          ...(info.maxOutput !== undefined ? { maxOutput: info.maxOutput } : {}),
          efforts,
          effortsUnknown: info.efforts === undefined,
          defaultEffort,
        });
        models[agent] = list;
        if (!routing[agent]) {
          routing[agent] = { upstream: '', authStrategy: 'none' };
        }
      }
    }
  }
  return {
    id: source.localProviderId,
    name: source.providerName,
    source: 'user',
    agents: [...agents],
    models,
    routing,
    auth: { method: 'apiKey' },
    connected: state.selectable,
    ...(source.sourceStatus === 'paused' ? { suspended: true } : {}),
  };
}

export function buildHydratedHubGroup(
  source: MekaProviderHubSharedSource,
  groupStatus?: MekaHubAccessStatus | null,
  deviceLink?: MekaHubDeviceLinkContext,
): {
  deviceId: string;
  providers: ProviderView[];
  providerIds: string[];
  entries: UnifiedModelEntry[];
} | null {
  const deviceId = resolveMekaHubSourceDeviceId(source);
  if (!deviceId) return null;
  const provider = buildHydratedHubProviderView(source, groupStatus, deviceLink);
  const entries = unifiedModelEntries({
    providers: [provider],
    includePaymentRequired: true,
    includeHiddenProviders: true,
    scope: 'draft',
  });
  return {
    deviceId,
    providers: [provider],
    providerIds: [source.localProviderId],
    entries,
  };
}

function parsePluginEngineKeyParts(key: string): { ghostId: string; harnessId: string } {
  const separator = key.lastIndexOf(':');
  if (separator > 0 && separator < key.length - 1) {
    return {
      ghostId: key.slice(0, separator),
      harnessId: key.slice(separator + 1),
    };
  }
  return { ghostId: key, harnessId: key };
}

export function buildHydratedHubPluginEngineChoices(
  catalog: MekaProviderHubCatalogSnapshot,
  options?: {
    deviceLink?: MekaHubDeviceLinkContext;
  },
): PluginEngineChoice[] {
  const choices: PluginEngineChoice[] = [];
  const groupStatus = catalog.assignedGroup?.status ?? null;
  for (const source of catalog.sharedSources) {
    const state = evaluateMekaHubSharedSourceState(source, {
      groupStatus,
      deviceLink: options?.deviceLink,
    });
    if (!state.selectable) continue;
    const models: PluginEngineModel[] = [];
    for (const model of source.models) {
      if (model.effectiveStatus !== 'open') continue;
      const acpInfo = model.agents.acp;
      if (!acpInfo) continue;
      const efforts: PluginEngineEffort[] = (acpInfo.efforts ?? []).filter(isPluginEngineEffort);
      const defaultEffort =
        acpInfo.defaultEffort && isPluginEngineEffort(acpInfo.defaultEffort) && efforts.includes(acpInfo.defaultEffort)
          ? acpInfo.defaultEffort
          : efforts[0];
      models.push({
        id: acpInfo.wireModelId,
        displayName: model.displayName,
        ...(efforts.length > 0 ? { efforts } : {}),
        ...(defaultEffort ? { defaultEffort } : {}),
      });
    }
    if (models.length === 0) continue;
    const key = pluginEngineKeyFromProviderId(source.localProviderId) ?? source.localProviderId;
    const { ghostId, harnessId } = parsePluginEngineKeyParts(key);
    const deviceId = source.bindMode === 'local_self' ? undefined : (state.deviceId ?? undefined);
    choices.push({
      key,
      providerId: source.localProviderId,
      ghostId,
      harnessId,
      name: source.providerName,
      availability: { state: 'available' },
      models,
      defaultModelAllowed: false,
      permissionModes: [...PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES],
      defaultPermissionMode: 'ask',
      ...(deviceId
        ? {
            deviceId,
            deviceName: `${source.ownerName} · ${source.hostDeviceName}`,
            remoteUse: { supported: true, enabled: true },
          }
        : {}),
    });
  }
  return choices;
}

export function mergeHydratedHubPluginEngineChoices(
  liveChoices: readonly PluginEngineChoice[],
  hydratedChoices: readonly PluginEngineChoice[],
): readonly PluginEngineChoice[] {
  if (hydratedChoices.length === 0) return liveChoices;
  const additions = hydratedChoices.filter(
    (hydrated) => !liveChoices.some((existing) => isSamePluginEngineChoice(existing, hydrated)),
  );
  return additions.length > 0 ? [...liveChoices, ...additions] : liveChoices;
}

export function hasSelectableMekaHubCatalogModel(
  catalog: MekaProviderHubCatalogSnapshot,
  args: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
    agent: MekaHubAgent | null | undefined;
    deviceLink?: MekaHubDeviceLinkContext;
  },
): boolean {
  if (!args.deviceId || !args.modelId || !args.agent) return false;
  const groupStatus = catalog.assignedGroup?.status ?? null;
  for (const source of catalog.sharedSources) {
    const sourceDeviceId = resolveMekaHubSourceDeviceId(source);
    if (sourceDeviceId !== args.deviceId) continue;
    if (args.providerId && source.localProviderId !== args.providerId) continue;
    const sourceState = evaluateMekaHubSharedSourceState(source, {
      groupStatus,
      deviceLink: args.deviceLink,
    });
    if (!sourceState.selectable) continue;
    for (const model of source.models) {
      if (model.effectiveStatus !== 'open') continue;
      const agentInfo = model.agents[args.agent];
      if (!agentInfo) continue;
      if (
        agentInfo.wireModelId === args.modelId ||
        model.modelKey === args.modelId ||
        unifiedModelKeyId(agentInfo.wireModelId) === unifiedModelKeyId(args.modelId)
      ) {
        return true;
      }
    }
  }
  return false;
}

export type MekaHubDraftPreflightFailureReason =
  | 'timeout'
  | 'offline'
  | 'provider_unavailable'
  | 'model_unavailable';

export type MekaHubDraftPreflightResult =
  | { ok: true }
  | { ok: false; reason: MekaHubDraftPreflightFailureReason };

export type MekaHubPluginEnginePreflightFailureReason =
  | MekaHubDraftPreflightFailureReason
  | 'superseded';

export type MekaHubPluginEnginePreflightResult =
  | { ok: true }
  | { ok: false; reason: MekaHubPluginEnginePreflightFailureReason };

export const MEKA_HUB_DRAFT_PREFLIGHT_TIMEOUT_MS = 8_000;

export async function validateMekaHubDraftBeforeSend(args: {
  catalogKey: string;
  agent: AgentKind;
  providerId: string | null;
  modelId: string;
  timeoutMs?: number;
  prefetchProviders: (key: string, options?: { revalidate?: boolean }) => Promise<DeviceProvidersPayload | null>;
  prefetchCapabilities: (key: string, agents?: readonly AgentKind[]) => Promise<void>;
  readCachedCapabilities: (agent: AgentKind, key: string) => AgentCapabilities | null;
}): Promise<MekaHubDraftPreflightResult> {
  const timeoutMs = args.timeoutMs ?? MEKA_HUB_DRAFT_PREFLIGHT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  let payload: DeviceProvidersPayload | null = null;
  try {
    const settled = await Promise.race([
      Promise.all([
        args.prefetchProviders(args.catalogKey, { revalidate: true }),
        args.prefetchCapabilities(args.catalogKey, [args.agent]),
      ]),
      timeoutPromise,
    ]);
    if (settled === 'timeout') {
      return { ok: false, reason: 'timeout' };
    }
    payload = settled[0];
  } catch {
    return { ok: false, reason: 'offline' };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  if (!payload) {
    return { ok: false, reason: 'offline' };
  }
  const targetProviders = args.providerId
    ? payload.providers.filter((provider) => provider.id === args.providerId)
    : payload.providers;
  const activeProviders = targetProviders.filter(
    (provider) =>
      provider.connected &&
      provider.suspended !== true &&
      provider.routing?.[args.agent]?.disabled !== true,
  );
  if (activeProviders.length === 0) {
    return { ok: false, reason: 'provider_unavailable' };
  }
  const hasProviderModel = activeProviders.some((provider) => {
    const model = getModel(provider, args.modelId, args.agent);
    return !!model && model.disabled !== true;
  });
  if (!hasProviderModel) {
    return { ok: false, reason: 'model_unavailable' };
  }
  const caps = args.readCachedCapabilities(args.agent, args.catalogKey);
  if (caps && caps.availableModels.length > 0) {
    const modelListed = caps.availableModels.some((item) => item.id === args.modelId);
    if (!modelListed) {
      return { ok: false, reason: 'model_unavailable' };
    }
  }
  return { ok: true };
}

export type RemotePluginEngineRevalidateRead =
  | { kind: 'superseded' }
  | { kind: 'current'; engines: readonly PluginEngineView[] | null };

export async function validateMekaHubPluginEngineDraftBeforeSend(args: {
  catalogKey: string;
  providerId: string;
  modelId: string;
  timeoutMs?: number;
  isCurrent?: () => boolean;
  revalidateEngines: (
    key: string,
    isCurrent?: () => boolean,
  ) => Promise<RemotePluginEngineRevalidateRead>;
}): Promise<MekaHubPluginEnginePreflightResult> {
  const timeoutMs = args.timeoutMs ?? MEKA_HUB_DRAFT_PREFLIGHT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  let read: RemotePluginEngineRevalidateRead;
  try {
    const settled = await Promise.race([
      args.revalidateEngines(args.catalogKey, args.isCurrent),
      timeoutPromise,
    ]);
    if (settled === 'timeout') {
      return { ok: false, reason: 'timeout' };
    }
    read = settled;
  } catch {
    return { ok: false, reason: 'offline' };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  if (read.kind === 'superseded') {
    return { ok: false, reason: 'superseded' };
  }
  if (!read.engines) {
    return { ok: false, reason: 'offline' };
  }
  const targetKey = pluginEngineKeyFromProviderId(args.providerId);
  const engine = read.engines.find(
    (candidate) =>
      candidate.providerId === args.providerId ||
      (targetKey !== null && candidate.key === targetKey),
  );
  if (!engine || engine.suspended === true || engine.availability.state === 'unavailable') {
    return { ok: false, reason: 'provider_unavailable' };
  }
  const hasModel = engine.models.some((model) => model.id === args.modelId);
  if (!hasModel) {
    return { ok: false, reason: 'model_unavailable' };
  }
  return { ok: true };
}

export function catalogContainsMekaHubSource(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
  },
): boolean {
  return findMekaHubSource(catalog, target) !== undefined;
}

export type MekaHubFlatRowBlockReason =
  | MekaHubModelBlockReason
  | 'cannot_switch_engine'
  | 'cannot_relocate_device'
  | 'remote_codex_unsupported'
  | 'remote_engine_unsupported';

const FLAT_BUILTIN_AGENT_PRIORITY: readonly AgentKind[] = ['codex', 'claude-code', 'pi'];

const HUB_BRAND_FALLBACK_PATTERNS: readonly [RegExp, string][] = [
  [/\bgemini\b|\bantigravity\b|\bgoogle\b/i, 'gemini-pro'],
  [/\bclaude\b|\banthropic\b/i, 'claude-sonnet'],
  [/\bgpt\b|\bopenai\b|\bcodex\b/i, 'gpt-5'],
  [/\bdeepseek\b/i, 'deepseek-r1'],
  [/\bqwen\b|\balibaba\b/i, 'qwen3-coder'],
  [/\bglm\b|\bzhipu\b|\bz\.ai\b/i, 'glm-4'],
  [/\bkimi\b|\bmoonshot\b/i, 'kimi-k2'],
  [/\bminimax\b/i, 'minimax-m1'],
  [/\bgrok\b|\bxai\b/i, 'grok-3'],
  [/\bdoubao\b|\bseed\b|\bbytedance\b|\bvolcengine\b/i, 'doubao-pro'],
  [/\bhunyuan\b|\btencent\b/i, 'hy2-pro'],
  [/\bllama\b|\bmeta\b/i, 'llama-4'],
  [/\bmimo\b|\bxiaomi\b/i, 'mimo-v2'],
  [/\bstep\b|\bstepfun\b/i, 'step-2'],
];

export function resolveMekaHubModelBrand(target: {
  modelKey: string;
  wireModelId?: string | null;
  displayName?: string | null;
  providerName?: string | null;
  resolvedAgent?: MekaHubAgent | null;
  fallbackToProvider?: boolean;
}): ModelBrand | undefined {
  const fromKey = modelBrand({ id: target.modelKey });
  if (fromKey) return fromKey;
  if (target.wireModelId) {
    const fromWire = modelBrand({ id: target.wireModelId });
    if (fromWire) return fromWire;
  }
  const probe = [target.displayName, target.providerName].filter(Boolean).join(' ');
  if (probe) {
    for (const [pattern, sampleId] of HUB_BRAND_FALLBACK_PATTERNS) {
      if (pattern.test(probe)) {
        const matched = modelBrand({ id: sampleId });
        if (matched) return matched;
      }
    }
  }
  if (target.resolvedAgent === 'acp' && target.providerName && /gemini|antigravity|google/i.test(target.providerName)) {
    return modelBrand({ id: 'gemini-pro' });
  }
  if (target.fallbackToProvider && target.providerName?.trim()) {
    const label = target.providerName.trim();
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'other';
    return { key: `provider:${slug}`, label };
  }
  return undefined;
}

const CATALOG_EFFORT_SET: ReadonlySet<string> = new Set<CatalogEffort>([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
]);

function isCatalogEffort(value: string): value is CatalogEffort {
  return CATALOG_EFFORT_SET.has(value);
}

export interface MekaHubProjectedRowBase {
  rowKey: string;
  source: MekaProviderHubSharedSource;
  model: MekaProviderHubSharedModel;
  sourceDeviceId: string | null;
  sourceState: MekaHubSharedSourceEvaluation;
  selectable: boolean;
  reasonKind: MekaHubFlatRowBlockReason;
  showSourceAttribution: boolean;
  sourceDifferentiator: string | null;
  compactSourceLabel: string;
  sourceLabel: string;
  fullSourceLabel: string;
  brand: ModelBrand | undefined;
  entry: UnifiedModelEntry;
  anchor: UnifiedAnchor;
}

export interface MekaHubProjectedBuiltinRow extends MekaHubProjectedRowBase {
  kind: 'builtin';
  provider: ProviderView;
}

export interface MekaHubProjectedAcpRow extends MekaHubProjectedRowBase {
  kind: 'acp';
  provider: ProviderView;
  engine: PluginEngineChoice;
  pluginRow: PluginEngineModelRow;
}

export type MekaHubProjectedRow = MekaHubProjectedBuiltinRow | MekaHubProjectedAcpRow;

function pickRecommendedBuiltinAgent(
  candidates: readonly AgentKind[],
  brandKey: string | undefined,
): AgentKind {
  if (brandKey === 'anthropic' && candidates.includes('claude-code')) return 'claude-code';
  if (brandKey === 'openai' && candidates.includes('codex')) return 'codex';
  for (const agent of FLAT_BUILTIN_AGENT_PRIORITY) {
    if (candidates.includes(agent)) return agent;
  }
  return candidates[0] ?? 'claude-code';
}

function findLiveProviderForHubSource(
  source: MekaProviderHubSharedSource,
  sourceDeviceId: string | null,
  localProviders: readonly ProviderView[],
  remoteGroups?: readonly { deviceId: string; providers: readonly ProviderView[] }[],
): ProviderView | undefined {
  if (source.bindMode === 'local_self' || sourceDeviceId === null) {
    return localProviders.find((provider) => provider.id === source.localProviderId);
  }
  const group = remoteGroups?.find((candidate) => candidate.deviceId === sourceDeviceId);
  return group?.providers.find((provider) => provider.id === source.localProviderId);
}

function buildProjectedProviderView(args: {
  source: MekaProviderHubSharedSource;
  sourceState: MekaHubSharedSourceEvaluation;
  liveProvider?: ProviderView;
  agents: readonly AgentKind[];
  brand?: ModelBrand;
}): ProviderView {
  const { source, sourceState, liveProvider, agents, brand } = args;
  if (liveProvider) {
    return {
      ...liveProvider,
      id: source.localProviderId,
      name: liveProvider.name || source.providerName,
      connected: sourceState.selectable && liveProvider.connected !== false,
      ...(!liveProvider.logoKind && brand?.logoKind ? { logoKind: brand.logoKind } : {}),
    };
  }
  const routing: ProviderView['routing'] = {};
  for (const agent of agents) {
    routing[agent] = { upstream: '', authStrategy: 'none' };
  }
  return {
    id: source.localProviderId,
    name: source.providerName,
    source: 'user',
    connected: sourceState.selectable,
    auth: { method: 'apiKey' },
    agents: [...agents],
    models: {},
    routing,
    ...(brand?.logoKind ? { logoKind: brand.logoKind } : {}),
  };
}

function buildProjectedPluginChoice(args: {
  source: MekaProviderHubSharedSource;
  sourceDeviceId: string | null;
  sourceState: MekaHubSharedSourceEvaluation;
  liveEngine?: PluginEngineChoice;
}): PluginEngineChoice {
  const { source, sourceDeviceId, sourceState, liveEngine } = args;
  const models: PluginEngineModel[] = [];
  for (const model of source.models) {
    if (model.effectiveStatus === 'closed') continue;
    const acpInfo = model.agents.acp;
    if (!acpInfo) continue;
    const liveModel = liveEngine?.models.find(
      (candidate) =>
        candidate.id === acpInfo.wireModelId ||
        candidate.id === model.modelKey ||
        unifiedModelKeyId(candidate.id) === unifiedModelKeyId(acpInfo.wireModelId),
    );
    const catalogEfforts = (acpInfo.efforts ?? []).filter(isPluginEngineEffort);
    const efforts =
      catalogEfforts.length > 0
        ? catalogEfforts
        : (liveModel?.efforts ?? []).filter(isPluginEngineEffort);
    const defaultEffort =
      acpInfo.defaultEffort &&
      isPluginEngineEffort(acpInfo.defaultEffort) &&
      efforts.includes(acpInfo.defaultEffort)
        ? acpInfo.defaultEffort
        : liveModel?.defaultEffort && efforts.includes(liveModel.defaultEffort)
          ? liveModel.defaultEffort
          : efforts[0];
    models.push({
      ...(liveModel ?? {}),
      id: acpInfo.wireModelId,
      displayName: model.displayName || liveModel?.displayName || acpInfo.wireModelId,
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    });
  }
  const key = liveEngine?.key ?? pluginEngineKeyFromProviderId(source.localProviderId) ?? source.localProviderId;
  const parsed = parsePluginEngineKeyParts(key);
  const deviceId = source.bindMode === 'local_self' ? undefined : (sourceDeviceId ?? undefined);
  return {
    ...(liveEngine ?? {}),
    key,
    providerId: source.localProviderId,
    ghostId: liveEngine?.ghostId ?? parsed.ghostId,
    harnessId: liveEngine?.harnessId ?? parsed.harnessId,
    name: liveEngine?.name || source.providerName,
    availability: sourceState.selectable
      ? (liveEngine?.availability ?? { state: 'available' })
      : { state: 'unavailable' },
    models,
    defaultModelAllowed: liveEngine?.defaultModelAllowed ?? false,
    permissionModes: liveEngine?.permissionModes?.length
      ? liveEngine.permissionModes
      : [...PLUGIN_ENGINE_FALLBACK_PERMISSION_MODES],
    defaultPermissionMode: liveEngine?.defaultPermissionMode ?? 'ask',
    ...(deviceId
      ? {
          deviceId,
          deviceName: liveEngine?.deviceName || `${source.ownerName} · ${source.hostDeviceName}`,
          remoteUse: liveEngine?.remoteUse ?? { supported: true, enabled: true },
        }
      : liveEngine?.remoteUse
        ? { remoteUse: liveEngine.remoteUse }
        : {}),
  };
}

function buildPsbAutoReviewRemoteProviderStub(
  source: MekaProviderHubSharedSource,
  sourceState: MekaHubSharedSourceEvaluation,
  model: MekaProviderHubSharedModel,
  agents: readonly AgentKind[],
): ProviderView {
  const routing: ProviderView['routing'] = {};
  const models: ProviderView['models'] = {};
  for (const agent of agents) {
    const info = model.agents[agent];
    if (!info) continue;
    routing[agent] = { upstream: '', authStrategy: 'none' };
    models[agent] = [
      {
        id: info.wireModelId,
        name: model.displayName,
        contextWindow: info.contextWindow ?? DEFAULT_CUSTOM_CONTEXT_WINDOW,
        efforts: [],
        defaultEffort: null,
        mode: 'chat',
        defaultEnabled: true,
      },
    ];
  }
  return {
    id: source.localProviderId,
    name: source.providerName,
    source: 'user',
    connected: sourceState.selectable,
    auth: { method: 'none' },
    agents: [...agents],
    models,
    routing,
  };
}

function isLocalSelfAgentAllowedOnRemote(args: {
  source: MekaProviderHubSharedSource;
  liveProvider: ProviderView | undefined;
  agent: AgentKind;
  wireModelId: string;
  target: MekaHubTargetContext;
}): boolean {
  const { source, liveProvider, agent, wireModelId, target } = args;
  if (target.transport === 'local') return true;
  if (target.psbAutoReview) {
    return evaluatePsbAutoReviewCandidate({
      agentKind: agent,
      provider: liveProvider,
      providerId: source.localProviderId,
      model: wireModelId,
      agentDeviceId: null,
      hasGatewayKey: target.hasGatewayKey,
    }).ok;
  }
  if (!liveProvider) return true;
  if (isLocalOnlyProviderForAgent(liveProvider, agent)) return false;
  if (agent === 'codex') {
    return remoteCodexProviderAvailability({
      providerId: source.localProviderId,
      provider: liveProvider,
      model: wireModelId,
      transport: target.transport,
      oauthEgress: target.remoteCodexOauthEgress ? 'supported' : 'unsupported',
    }).ok;
  }
  const routing = liveProvider.routing[agent];
  const isOauth =
    liveProvider.auth.method === 'oauth' ||
    routing?.authStrategy === 'oauth-token' ||
    routing?.authStrategy === 'oauth-passthrough' ||
    routing?.authStrategy === 'provider-oauth-header' ||
    isSubscriptionDirectModel(wireModelId);
  if (isOauth) return false;
  return (
    liveProvider.connected !== false &&
    !liveProvider.suspended &&
    !liveProvider.removed &&
    !routing?.disabled
  );
}

export function projectMekaHubRows(args: {
  catalog: MekaProviderHubCatalogSnapshot;
  localProviders: readonly ProviderView[];
  remoteGroups?: readonly { deviceId: string; providers: readonly ProviderView[] }[];
  livePluginEngines?: readonly PluginEngineChoice[];
  allowedBuiltinAgents?: readonly AgentKind[];
  isRemoteWorkspace?: boolean;
  targetContext?: MekaHubTargetContext;
  deviceLink?: MekaHubDeviceLinkContext;
  receivedShares?: readonly {
    shareId: string;
    status: string;
    hostOnline?: boolean;
    hostDeviceOnline?: boolean;
    hostCapable?: boolean;
  }[];
  scope: 'draft' | 'session';
  currentAgent: MekaHubAgent;
  activeDeviceId: string | null;
  canSwitchBuiltinAgent: boolean;
  canRelocateSharedDevice: boolean;
  canSelectPluginEngine: boolean;
  localOnly?: boolean;
}): MekaHubProjectedRow[] {
  const target = resolveEffectiveTargetContext({
    isRemoteWorkspace: args.isRemoteWorkspace,
    targetContext: args.targetContext,
  });
  const effectiveLocalOnly = Boolean(args.localOnly) || Boolean(target.localOnlyReason);
  const allowedBuiltinSet = args.allowedBuiltinAgents?.length
    ? new Set<AgentKind>(args.allowedBuiltinAgents)
    : null;
  const allowedBuiltinOrder = allowedBuiltinSet
    ? BUILTIN_MEKA_HUB_AGENTS.filter((agent) => allowedBuiltinSet.has(agent))
    : BUILTIN_MEKA_HUB_AGENTS;

  interface CandidateItem {
    kind: 'builtin' | 'acp';
    source: MekaProviderHubSharedSource;
    sourceDeviceId: string | null;
    sourceState: MekaHubSharedSourceEvaluation;
    model: MekaProviderHubSharedModel;
    builtinAgents: AgentKind[];
    remoteBlockedReason?: MekaHubFlatRowBlockReason;
    liveProvider?: ProviderView;
    liveEntries?: readonly UnifiedModelEntry[];
    liveEngine?: PluginEngineChoice;
    projectedChoice?: PluginEngineChoice;
  }

  const candidates: CandidateItem[] = [];
  const sourcesByModelName = new Map<string, MekaProviderHubSharedSource[]>();
  const groupStatus = args.catalog.assignedGroup?.status ?? null;

  for (const source of args.catalog.sharedSources) {
    if (source.sourceStatus === 'closed') continue;
    if (effectiveLocalOnly && source.bindMode !== 'local_self') continue;
    const sourceState = evaluateMekaHubSharedSourceState(source, {
      targetContext: target,
      groupStatus,
      deviceLink: args.deviceLink,
    });
    if (sourceState.kind === 'closed') continue;
    const sourceDeviceId = sourceState.deviceId;
    const liveProvider = findLiveProviderForHubSource(
      source,
      sourceDeviceId,
      args.localProviders,
      args.remoteGroups,
    );
    const liveEntries = liveProvider
      ? unifiedModelEntries({
          providers: [liveProvider],
          includePaymentRequired: true,
          includeHiddenProviders: true,
          scope: 'draft',
        })
      : undefined;
    const liveEngine = args.livePluginEngines?.find((engine) =>
      isSamePluginEngineChoice(engine, {
        providerId: source.localProviderId,
        deviceId: sourceDeviceId ?? undefined,
      }),
    );
    let projectedChoice: PluginEngineChoice | undefined;

    for (const model of source.models) {
      if (model.effectiveStatus === 'closed') continue;
      const catalogBuiltinAgents = allowedBuiltinOrder.filter((agent) => Boolean(model.agents[agent]));
      const hasAcp = Boolean(model.agents.acp);
      const isAcpRow = hasAcp && (source.providerKind === 'plugin' || catalogBuiltinAgents.length === 0);
      if (!isAcpRow && catalogBuiltinAgents.length === 0) continue;

      let builtinAgents = catalogBuiltinAgents;
      let remoteBlockedReason: MekaHubFlatRowBlockReason | undefined;

      if (!isAcpRow && target.transport !== 'local') {
        if (source.bindMode === 'local_self') {
          const allowedLocal = catalogBuiltinAgents.filter((agent) =>
            isLocalSelfAgentAllowedOnRemote({
              source,
              liveProvider,
              agent,
              wireModelId: model.agents[agent]!.wireModelId,
              target,
            }),
          );
          if (allowedLocal.length > 0) {
            builtinAgents = allowedLocal;
          } else {
            remoteBlockedReason = 'local_workspace_only';
          }
        } else {
          const remoteAllowedList = target.allowedRemoteBuiltinAgents
            ? target.remoteCodexExecServerSupported === false
              ? target.allowedRemoteBuiltinAgents.filter((agent) => agent !== 'codex')
              : target.allowedRemoteBuiltinAgents
            : undefined;
          const afterTransport = remoteAllowedList
            ? catalogBuiltinAgents.filter((agent) => remoteAllowedList.includes(agent))
            : catalogBuiltinAgents;
          if (afterTransport.length === 0) {
            remoteBlockedReason =
              (remoteAllowedList?.length ?? 0) === 0
                ? 'local_workspace_only'
                : catalogBuiltinAgents.every((agent) => agent === 'codex')
                  ? 'remote_codex_unsupported'
                  : 'remote_engine_unsupported';
          } else if (target.psbAutoReview) {
            const shareRecord =
              source.bindMode === 'share' && source.cindyShareId
                ? args.receivedShares?.find((item) => item.shareId === source.cindyShareId)
                : undefined;
            const shareAvailability: PsbAutoReviewDeviceAvailability | undefined =
              source.bindMode === 'share'
                ? shareRecord
                  ? evaluatePsbAutoReviewProviderShareAvailability(shareRecord)
                  : sourceState.selectable
                    ? 'online'
                    : sourceState.kind === 'offline'
                      ? 'offline'
                      : 'unavailable'
                : undefined;
            const evalProvider =
              liveProvider ??
              buildPsbAutoReviewRemoteProviderStub(source, sourceState, model, afterTransport);
            const allowedReview = afterTransport.filter((agent) =>
              evaluatePsbAutoReviewCandidate({
                agentKind: agent,
                provider: evalProvider,
                providerId: source.localProviderId,
                model: model.agents[agent]!.wireModelId,
                agentDeviceId: sourceDeviceId,
                deviceOnline: sourceState.selectable,
                ...(shareAvailability ? { shareAvailability } : {}),
                hasGatewayKey: target.hasGatewayKey,
              }).ok,
            );
            if (allowedReview.length > 0) {
              builtinAgents = allowedReview;
            } else {
              remoteBlockedReason = afterTransport.every((agent) => agent === 'codex')
                ? 'remote_codex_unsupported'
                : 'remote_engine_unsupported';
            }
          } else {
            builtinAgents = afterTransport;
          }
        }
      }

      if (isAcpRow && !projectedChoice) {
        projectedChoice = buildProjectedPluginChoice({
          source,
          sourceDeviceId,
          sourceState,
          liveEngine,
        });
      }

      const normalizedName = normalizeMekaLabelKey(model.displayName);
      const groupSources = sourcesByModelName.get(normalizedName);
      if (groupSources) groupSources.push(source);
      else sourcesByModelName.set(normalizedName, [source]);
      candidates.push({
        kind: isAcpRow ? 'acp' : 'builtin',
        source,
        sourceDeviceId,
        sourceState,
        model,
        builtinAgents,
        ...(remoteBlockedReason ? { remoteBlockedReason } : {}),
        liveProvider,
        liveEntries,
        liveEngine,
        projectedChoice,
      });
    }
  }

  const disambiguationByModelName = new Map<string, Map<string, MekaHubSourceDisambiguation>>();
  for (const [normalizedName, groupSources] of sourcesByModelName) {
    disambiguationByModelName.set(normalizedName, disambiguateMekaHubSources(groupSources));
  }

  const rows: MekaHubProjectedRow[] = [];
  for (const item of candidates) {
    const normalizedName = normalizeMekaLabelKey(item.model.displayName);
    const disambiguation = disambiguationByModelName.get(normalizedName)?.get(item.source.sourceId);
    const sourceDifferentiator = disambiguation?.differentiator ?? null;
    const showSourceAttribution = sourceDifferentiator !== null;
    const fallbackCompact =
      normalizeMekaHubCustomName(item.source.customName) ||
      item.source.providerName?.trim() ||
      item.source.localProviderId;
    const compactSourceLabel = disambiguation?.compactLabel ?? fallbackCompact;
    const sourceLabel = disambiguation?.qualifiedLabel ?? `Cindy Meka · ${fallbackCompact}`;
    const fullSourceLabel =
      disambiguation?.fullTooltipLabel ??
      `Cindy Meka · ${formatMekaHubFullSourceLabel(item.source)}`;
    const baseEval = evaluateMekaHubModelSelectable(item.source, item.model, {
      targetContext: target,
      groupStatus,
      deviceLink: args.deviceLink,
    });
    let selectable = baseEval.selectable;
    let reasonKind: MekaHubFlatRowBlockReason = baseEval.reasonKind;
    if (selectable && item.remoteBlockedReason) {
      selectable = false;
      reasonKind = item.remoteBlockedReason;
    }

    if (item.kind === 'acp') {
      const acpInfo = item.model.agents.acp!;
      const engine = item.projectedChoice!;
      const choiceModel = engine.models.find((m) => m.id === acpInfo.wireModelId);
      const efforts: PluginEngineEffort[] = (choiceModel?.efforts ?? []).filter(isPluginEngineEffort);
      const defaultEffort =
        choiceModel?.defaultEffort && efforts.includes(choiceModel.defaultEffort)
          ? choiceModel.defaultEffort
          : efforts[0];
      if (selectable && target.transport !== 'local') {
        if (target.allowRemoteAcp !== true) {
          selectable = false;
          reasonKind = 'local_workspace_only';
        } else if (target.psbAutoReview) {
          const acpDecision = evaluatePsbAutoReviewCandidate({
            agentKind: 'acp',
            providerId: item.source.localProviderId,
            model: acpInfo.wireModelId,
            agentDeviceId: item.sourceDeviceId,
            deviceOnline: item.sourceDeviceId ? item.sourceState.selectable : undefined,
            pluginEngine: engine,
          });
          if (!acpDecision.ok) {
            selectable = false;
            reasonKind =
              acpDecision.reason === 'device-offline'
                ? 'offline'
                : 'remote_engine_unsupported';
          }
        }
      }
      const acpNeedsRelocate =
        args.scope === 'session' &&
        item.sourceDeviceId !== args.activeDeviceId &&
        !args.canRelocateSharedDevice;
      if (selectable && !args.canSelectPluginEngine) {
        selectable = false;
        reasonKind = 'cannot_switch_engine';
      } else if (selectable && acpNeedsRelocate) {
        selectable = false;
        reasonKind = 'cannot_relocate_device';
      }
      const brand = resolveMekaHubModelBrand({
        modelKey: item.model.modelKey,
        wireModelId: acpInfo.wireModelId,
        displayName: item.model.displayName,
        providerName: item.source.providerName,
        resolvedAgent: 'acp',
        fallbackToProvider: true,
      });
      const provider = buildProjectedProviderView({
        source: item.source,
        sourceState: item.sourceState,
        liveProvider: item.liveProvider,
        agents: [],
        brand,
      });
      const pluginRow: PluginEngineModelRow = {
        id: acpInfo.wireModelId,
        name: item.model.displayName,
        ...(choiceModel?.description ? { description: choiceModel.description } : {}),
        isDefault: false,
        efforts,
        ...(defaultEffort ? { defaultEffort } : {}),
      };
      const entry: UnifiedModelEntry = {
        providerId: item.source.localProviderId,
        modelId: acpInfo.wireModelId,
        displayName: item.model.displayName,
        ...(choiceModel?.description ? { description: choiceModel.description } : {}),
        candidates: [],
        recommended: 'claude-code',
        nativeAgent: null,
        capabilities: {},
      };
      const anchor: UnifiedAnchor = {
        kind: 'model',
        providerId: item.source.localProviderId,
        modelId: acpInfo.wireModelId,
        sourceId: item.source.sourceId,
      };
      rows.push({
        kind: 'acp',
        rowKey: `${item.source.sourceId}::${item.model.modelKey}::acp`,
        source: item.source,
        model: item.model,
        sourceDeviceId: item.sourceDeviceId,
        sourceState: item.sourceState,
        selectable,
        reasonKind,
        showSourceAttribution,
        sourceDifferentiator,
        compactSourceLabel,
        sourceLabel,
        fullSourceLabel,
        brand,
        provider,
        engine,
        pluginRow,
        entry,
        anchor,
      });
      continue;
    }

    const firstAgent = item.builtinAgents[0]!;
    const firstWire = item.model.agents[firstAgent]?.wireModelId ?? item.model.modelKey;
    const brand = resolveMekaHubModelBrand({
      modelKey: item.model.modelKey,
      wireModelId: firstWire,
      displayName: item.model.displayName,
      providerName: item.source.providerName,
      resolvedAgent: firstAgent,
      fallbackToProvider: true,
    });
    const recommended = pickRecommendedBuiltinAgent(item.builtinAgents, brand?.key);
    const capabilities: Partial<Record<AgentKind, UnifiedAgentCapability>> = {};
    let mergedDescription: string | undefined;
    let mergedGroup: string | undefined;
    let mergedIcon: CatalogModel['icon'] | undefined;

    for (const agent of item.builtinAgents) {
      const info = item.model.agents[agent]!;
      const liveModel = item.liveProvider
        ? (getModel(item.liveProvider, info.wireModelId, agent) ??
            getModel(item.liveProvider, item.model.modelKey, agent))
        : undefined;
      const liveEntry = item.liveEntries?.find(
        (candidate) =>
          entryMatchesModelId(candidate, info.wireModelId) ||
          entryMatchesModelId(candidate, item.model.modelKey),
      );
      const liveCapability = liveEntry?.capabilities[agent];
      if (!mergedDescription && (liveModel?.description ?? liveEntry?.description)) {
        mergedDescription = liveModel?.description ?? liveEntry?.description;
      }
      if (!mergedGroup && (liveModel?.group ?? liveEntry?.group)) {
        mergedGroup = liveModel?.group ?? liveEntry?.group;
      }
      if (!mergedIcon && (liveModel?.icon ?? liveEntry?.icon)) {
        mergedIcon = liveModel?.icon ?? liveEntry?.icon;
      }
      const catalogEfforts: CatalogEffort[] =
        info.efforts !== undefined
          ? info.efforts.filter(isCatalogEffort)
          : [...(liveCapability?.efforts ?? liveModel?.efforts ?? [])];
      const defaultEffort: CatalogEffort | null =
        info.defaultEffort &&
        isCatalogEffort(info.defaultEffort) &&
        catalogEfforts.includes(info.defaultEffort)
          ? info.defaultEffort
          : liveCapability?.defaultEffort && catalogEfforts.includes(liveCapability.defaultEffort)
            ? liveCapability.defaultEffort
            : liveModel?.defaultEffort && catalogEfforts.includes(liveModel.defaultEffort)
              ? liveModel.defaultEffort
              : (catalogEfforts[0] ?? null);
      const contextWindow =
        info.contextWindow ??
        liveCapability?.contextWindow ??
        liveModel?.contextWindow ??
        DEFAULT_CUSTOM_CONTEXT_WINDOW;

      capabilities[agent] = {
        ...(liveCapability ?? {}),
        agent,
        wireModelId: info.wireModelId,
        efforts: catalogEfforts,
        defaultEffort,
        defaultEffortSource: defaultEffort ? 'catalog' : 'none',
        supportsFastMode: Boolean(liveModel?.supportsFastMode || liveCapability?.supportsFastMode),
        ...(liveModel?.supportsUltrafastMode !== undefined || liveCapability?.supportsUltrafastMode !== undefined
          ? {
              supportsUltrafastMode: Boolean(
                liveModel?.supportsUltrafastMode || liveCapability?.supportsUltrafastMode,
              ),
            }
          : {}),
        ...(liveModel?.thinkingToggle !== undefined || liveCapability?.thinkingToggle !== undefined
          ? {
              thinkingToggle: Boolean(liveModel?.thinkingToggle || liveCapability?.thinkingToggle),
            }
          : {}),
        contextWindow,
        contextWindowVerified:
          info.contextWindow !== undefined ||
          Boolean(liveCapability?.contextWindowVerified ?? liveModel?.contextWindowVerified),
        ...(info.efforts === undefined && (liveCapability?.effortsUnknown ?? liveModel?.effortsUnknown ?? true)
          ? { effortsUnknown: true }
          : {}),
        ...(liveCapability?.displayPricing !== undefined || liveModel?.displayPricing !== undefined
          ? { displayPricing: liveCapability?.displayPricing ?? liveModel?.displayPricing }
          : {}),
        ...(liveCapability?.currency !== undefined || liveModel?.currency !== undefined
          ? { currency: liveCapability?.currency ?? liveModel?.currency }
          : {}),
        ...(liveCapability?.costDiscount !== undefined || liveModel?.costDiscount !== undefined
          ? { costDiscount: liveCapability?.costDiscount ?? liveModel?.costDiscount }
          : {}),
        ...(liveCapability?.discoveredSource !== undefined || liveModel?.discoveredSource !== undefined
          ? { discoveredSource: liveCapability?.discoveredSource ?? liveModel?.discoveredSource }
          : {}),
      };
    }

    if (selectable && args.scope === 'session') {
      const needsRelocate =
        item.sourceDeviceId !== args.activeDeviceId &&
        !args.canRelocateSharedDevice;
      const cannotStayOnCurrentAgent =
        !args.canSwitchBuiltinAgent &&
        (!isBuiltinMekaHubAgent(args.currentAgent) ||
          !item.builtinAgents.includes(args.currentAgent));
      if (cannotStayOnCurrentAgent) {
        selectable = false;
        reasonKind = 'cannot_switch_engine';
      } else if (needsRelocate) {
        selectable = false;
        reasonKind = 'cannot_relocate_device';
      }
    }

    const provider = buildProjectedProviderView({
      source: item.source,
      sourceState: item.sourceState,
      liveProvider: item.liveProvider,
      agents: item.builtinAgents,
      brand,
    });
    const canonicalModelId = item.model.modelKey || capabilities[recommended]!.wireModelId;
    const entry: UnifiedModelEntry = {
      providerId: item.source.localProviderId,
      modelId: canonicalModelId,
      displayName: item.model.displayName,
      ...(mergedDescription !== undefined ? { description: mergedDescription } : {}),
      ...(mergedGroup !== undefined ? { group: mergedGroup } : {}),
      ...(mergedIcon !== undefined ? { icon: mergedIcon } : {}),
      candidates: item.builtinAgents,
      recommended,
      nativeAgent: item.builtinAgents.length === 1 ? item.builtinAgents[0]! : null,
      capabilities,
    };
    const anchor: UnifiedAnchor = {
      kind: 'model',
      providerId: item.source.localProviderId,
      modelId: canonicalModelId,
      sourceId: item.source.sourceId,
    };

    rows.push({
      kind: 'builtin',
      rowKey: `${item.source.sourceId}::${canonicalModelId}`,
      source: item.source,
      model: item.model,
      sourceDeviceId: item.sourceDeviceId,
      sourceState: item.sourceState,
      selectable,
      reasonKind,
      showSourceAttribution,
      sourceDifferentiator,
      compactSourceLabel,
      sourceLabel,
      fullSourceLabel,
      brand,
      provider,
      entry,
      anchor,
    });
  }

  return rows;
}

export function collectMekaHubBrandsFromProjectedRows(
  rows: readonly MekaHubProjectedRow[],
): ModelBrand[] {
  const brands = new Map<string, ModelBrand>();
  for (const row of rows) {
    if (row.brand && !brands.has(row.brand.key)) {
      brands.set(row.brand.key, row.brand);
    }
  }
  return [...brands.values()];
}

export function matchesMekaHubProjectedRowQuery(
  row: MekaHubProjectedRow,
  query: string,
  t: TFunction,
): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;
  if (
    matchesModelName(
      {
        id: row.entry.modelId,
        displayName: row.entry.displayName,
        description: row.entry.description,
        group: row.entry.group,
      },
      trimmed,
      t,
    )
  ) {
    return true;
  }
  const extraHaystack = [
    row.model.modelKey,
    row.model.displayName,
    row.source.ownerName,
    row.source.hostDeviceName,
    row.source.providerName,
    normalizeMekaHubCustomName(row.source.customName),
    row.compactSourceLabel,
    row.sourceLabel,
    row.fullSourceLabel,
    row.brand?.label,
    'cindy meka',
    ...Object.values(row.model.agents).map((info) => info?.wireModelId),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, '');
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .every((part) => extraHaystack.includes(part));
}

const MEKA_HUB_SOURCE_STATUS_I18N_KEY: Record<MekaHubSourceStatusKind, string> = {
  ready: 'newChat.modelSelector.mekaHub.statusReady',
  pairing: 'newChat.modelSelector.mekaHub.statusPairing',
  paused: 'newChat.modelSelector.mekaHub.statusPaused',
  offline: 'newChat.modelSelector.mekaHub.statusOffline',
  device_link_stopped: 'newChat.modelSelector.mekaHub.statusDeviceLinkStopped',
  device_unreachable: 'newChat.modelSelector.mekaHub.statusDeviceUnreachable',
  manual_conflict: 'newChat.modelSelector.mekaHub.statusManualConflict',
  local_workspace_only: 'newChat.modelSelector.mekaHub.statusLocalOnly',
  closed: 'newChat.modelSelector.mekaHub.statusClosed',
};

export function mekaHubBlockReasonI18nKey(reason: MekaHubFlatRowBlockReason): string {
  if (reason === 'local_workspace_only') {
    return 'newChat.modelSelector.mekaHub.localWorkspaceOnlyHint';
  }
  if (reason === 'cannot_switch_engine') {
    return 'newChat.modelSelector.mekaHub.cannotSwitchEngineHint';
  }
  if (reason === 'cannot_relocate_device') {
    return 'newChat.modelSelector.mekaHub.cannotRelocateDeviceHint';
  }
  if (reason === 'remote_codex_unsupported') {
    return 'newChat.modelSelector.mekaHub.statusRemoteCodexUnsupported';
  }
  if (reason === 'remote_engine_unsupported') {
    return 'newChat.modelSelector.mekaHub.statusRemoteEngineUnsupported';
  }
  if (reason === 'model_paused') return 'newChat.modelSelector.mekaHub.statusPaused';
  if (reason === 'model_closed') return 'newChat.modelSelector.mekaHub.statusClosed';
  return MEKA_HUB_SOURCE_STATUS_I18N_KEY[reason];
}

const MEKA_RECENT_PREFIX = 'meka-hub-recent:';

export function encodeMekaHubRecentProviderId(
  row: Pick<MekaHubProjectedRow, 'source' | 'sourceDeviceId'>,
  shareFavoriteKeys?: ReadonlyMap<string, { providerId: string; sourceKey: string }>,
): string {
  if (row.source.bindMode === 'local_self' || !row.sourceDeviceId) {
    return `${MEKA_RECENT_PREFIX}${row.source.sourceId}:${row.source.localProviderId}`;
  }
  if (row.source.bindMode === 'own_device') {
    try {
      return agentDeviceFavoriteSource({
        deviceId: row.sourceDeviceId,
        providerId: row.source.localProviderId,
      });
    } catch {
      return `${MEKA_RECENT_PREFIX}${row.source.sourceId}:${row.source.localProviderId}`;
    }
  }
  const shareKey = shareFavoriteKeys?.get(row.sourceDeviceId);
  if (shareKey && shareKey.providerId === row.source.localProviderId) {
    return shareKey.sourceKey;
  }
  return `${MEKA_RECENT_PREFIX}${row.source.sourceId}:${row.source.localProviderId}`;
}

export function matchStoredCopyToMekaHubRow(
  item: { providerId: string; modelId: string },
  rows: readonly MekaHubProjectedRow[],
  options?: {
    homeDeviceId?: string | null;
    sharedFavoriteSources?: ReadonlyMap<string, string>;
  },
): MekaHubProjectedRow | undefined {
  if (item.providerId.startsWith(MEKA_RECENT_PREFIX)) {
    const rest = item.providerId.slice(MEKA_RECENT_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep > 0) {
      const sourceId = rest.slice(0, sep);
      const localProviderId = rest.slice(sep + 1);
      return rows.find(
        (row) =>
          row.source.sourceId === sourceId &&
          row.source.localProviderId === localProviderId &&
          (row.kind === 'acp'
            ? row.pluginRow.id === item.modelId ||
              unifiedModelKeyId(row.pluginRow.id) === unifiedModelKeyId(item.modelId)
            : entryMatchesModelId(row.entry, item.modelId)),
      );
    }
    return undefined;
  }

  let targetDeviceId: string | null = null;
  let targetProviderId: string | null = null;

  const shareDeviceId = options?.sharedFavoriteSources?.get(item.providerId);
  const parsedShare = parseProviderShareFavoriteSource(item.providerId);
  if (parsedShare) {
    targetDeviceId = shareDeviceId ?? `share:${parsedShare.shareId}`;
    targetProviderId = parsedShare.providerId;
  } else {
    const parsedRemote = parseAgentDeviceFavoriteSource(item.providerId);
    if (parsedRemote) {
      if (isProviderShareAgentDeviceId(parsedRemote.deviceId)) return undefined;
      targetDeviceId =
        options?.homeDeviceId && parsedRemote.deviceId === options.homeDeviceId
          ? null
          : parsedRemote.deviceId;
      targetProviderId = parsedRemote.providerId;
    } else if (!isNonLocalModelFavoriteSource(item.providerId)) {
      targetDeviceId = null;
      targetProviderId = item.providerId;
    }
  }

  if (!targetProviderId) return undefined;

  return rows.find((row) => {
    if (row.sourceDeviceId !== targetDeviceId) return false;
    if (row.source.localProviderId !== targetProviderId) return false;
    if (row.kind === 'acp') {
      return (
        row.pluginRow.id === item.modelId ||
        row.model.modelKey === item.modelId ||
        unifiedModelKeyId(row.pluginRow.id) === unifiedModelKeyId(item.modelId)
      );
    }
    return entryMatchesModelId(row.entry, item.modelId);
  });
}

export function isMekaHubProjectedRowSelected(
  row: MekaHubProjectedRow,
  activeSelection: MekaHubCollectionSelection,
): boolean {
  if (row.sourceDeviceId !== activeSelection.deviceId) return false;
  if (row.source.localProviderId !== activeSelection.providerId) return false;
  if (!activeSelection.modelId) return false;
  if (row.kind === 'acp') {
    if (activeSelection.agent && activeSelection.agent !== 'acp') return false;
    return (
      activeSelection.modelId === row.pluginRow.id ||
      unifiedModelKeyId(activeSelection.modelId) === unifiedModelKeyId(row.pluginRow.id)
    );
  }
  if (activeSelection.agent === 'acp') return false;
  return entryMatchesModelId(row.entry, activeSelection.modelId);
}

