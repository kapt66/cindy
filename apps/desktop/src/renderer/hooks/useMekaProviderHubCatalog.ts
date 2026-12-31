import { useSyncExternalStore } from 'react';
import { unifiedModelKeyId } from '@cindy/model-providers';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  normalizeMekaHubCustomName,
  normalizeMekaHubQuotaSummary,
  type MekaHubAccessStatus,
  type MekaHubAgent,
  type MekaHubBindMode,
  type MekaHubMembershipState,
  type MekaHubModelAgentInfo,
  type MekaHubProviderKind,
  type MekaProviderHubAssignedGroup,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedModel,
  type MekaProviderHubSharedSource,
  type MekaProviderHubSub2ApiPolicyModel,
} from '../../shared/mekaProviderHub';
import {
  catalogContainsMekaHubSource,
  isManagedByMekaHub,
} from '@/lib/mekaProviderHubModel';

export interface MekaHubSelectionOrigin {
  deviceId: string | null;
  providerId: string;
  modelId: string;
}

interface StoredOriginEntry {
  origin: MekaHubSelectionOrigin;
  updatedAt: number;
}

type ScopedOriginMap = Record<string, StoredOriginEntry>;

interface MekaProviderHubStoreState {
  catalog: MekaProviderHubCatalogSnapshot;
  refreshing: boolean;
}

const CATALOG_CACHE_STORAGE_KEY = 'xdt:mekaProviderHubCatalogCache:v1';
const SELECTION_ORIGIN_STORAGE_KEY = 'xdt:mekaProviderHubSelectionOrigin:v1';
const DEFAULT_ORIGIN_SCOPE = 'draft';
const MAX_PERSISTED_ORIGIN_SCOPES = 60;

const VALID_ACCESS_STATUSES = new Set<string>(['open', 'paused', 'closed']);
const VALID_BIND_MODES = new Set<string>(['share', 'own_device', 'local_self']);
const VALID_PROVIDER_KINDS = new Set<string>(['subscription', 'api', 'local', 'group', 'managed', 'plugin']);
const VALID_MEMBERSHIP_STATES = new Set<string>([
  'unpaired',
  'need_invite',
  'invite_issued',
  'guest_joined',
  'synced',
  'paused',
  'removing',
  'removed',
  'manual_conflict',
  'self_account',
]);
const VALID_AGENTS: readonly MekaHubAgent[] = ['claude-code', 'codex', 'pi', 'acp'];

const EMPTY_CATALOG = createEmptyMekaProviderHubCatalogSnapshot();

function ownerScopedKey(base: string, ownerId: string | null): string | null {
  const normalized = typeof ownerId === 'string' ? ownerId.trim() : '';
  return normalized ? `${base}:${encodeURIComponent(normalized)}` : null;
}

function normalizeScopeKey(scopeKey?: string | null): string {
  const trimmed = typeof scopeKey === 'string' ? scopeKey.trim() : '';
  return trimmed.length > 0 ? trimmed : DEFAULT_ORIGIN_SCOPE;
}

function currentOwnerId(): string | null {
  return getDataOwnerGeneration().dataOwnerId;
}

function sanitizeAgentInfo(raw: unknown): MekaHubModelAgentInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaHubModelAgentInfo>;
  if (typeof candidate.wireModelId !== 'string' || !candidate.wireModelId.trim()) return null;
  const efforts = Array.isArray(candidate.efforts)
    ? candidate.efforts.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : undefined;
  return {
    wireModelId: candidate.wireModelId,
    ...(typeof candidate.contextWindow === 'number' && Number.isFinite(candidate.contextWindow)
      ? { contextWindow: candidate.contextWindow }
      : {}),
    ...(typeof candidate.maxOutput === 'number' && Number.isFinite(candidate.maxOutput)
      ? { maxOutput: candidate.maxOutput }
      : {}),
    ...(efforts !== undefined ? { efforts } : {}),
    ...(candidate.defaultEffort === null || typeof candidate.defaultEffort === 'string'
      ? { defaultEffort: candidate.defaultEffort }
      : {}),
  };
}

function sanitizeSharedModel(raw: unknown): MekaProviderHubSharedModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaProviderHubSharedModel>;
  if (
    typeof candidate.modelId !== 'string' ||
    typeof candidate.modelKey !== 'string' ||
    typeof candidate.displayName !== 'string' ||
    !candidate.agents ||
    typeof candidate.agents !== 'object'
  ) {
    return null;
  }
  const agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>> = {};
  for (const agent of VALID_AGENTS) {
    const info = sanitizeAgentInfo((candidate.agents as Record<string, unknown>)[agent]);
    if (info) agents[agent] = info;
  }
  const effectiveStatus: MekaHubAccessStatus =
    typeof candidate.effectiveStatus === 'string' && VALID_ACCESS_STATUSES.has(candidate.effectiveStatus)
      ? (candidate.effectiveStatus as MekaHubAccessStatus)
      : 'open';
  return {
    modelId: candidate.modelId,
    modelKey: candidate.modelKey,
    displayName: candidate.displayName,
    agents,
    effectiveStatus,
  };
}

function sanitizeSharedSource(raw: unknown): MekaProviderHubSharedSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaProviderHubSharedSource>;
  if (
    typeof candidate.sourceId !== 'string' ||
    typeof candidate.hostDeviceId !== 'string' ||
    typeof candidate.localProviderId !== 'string' ||
    typeof candidate.providerName !== 'string'
  ) {
    return null;
  }
  const bindMode: MekaHubBindMode =
    typeof candidate.bindMode === 'string' && VALID_BIND_MODES.has(candidate.bindMode)
      ? (candidate.bindMode as MekaHubBindMode)
      : 'share';
  const providerKind: MekaHubProviderKind =
    typeof candidate.providerKind === 'string' && VALID_PROVIDER_KINDS.has(candidate.providerKind)
      ? (candidate.providerKind as MekaHubProviderKind)
      : 'api';
  const membershipState: MekaHubMembershipState =
    typeof candidate.membershipState === 'string' && VALID_MEMBERSHIP_STATES.has(candidate.membershipState)
      ? (candidate.membershipState as MekaHubMembershipState)
      : 'unpaired';
  const sourceStatus: MekaHubAccessStatus =
    typeof candidate.sourceStatus === 'string' && VALID_ACCESS_STATUSES.has(candidate.sourceStatus)
      ? (candidate.sourceStatus as MekaHubAccessStatus)
      : 'open';
  const models = Array.isArray(candidate.models)
    ? candidate.models
        .map(sanitizeSharedModel)
        .filter((item): item is MekaProviderHubSharedModel => item !== null)
    : [];
  const customName = normalizeMekaHubCustomName(candidate.customName);
  const quotaSummary = normalizeMekaHubQuotaSummary(candidate.quotaSummary);
  return {
    sourceId: candidate.sourceId,
    ownerPersonId: typeof candidate.ownerPersonId === 'number' ? candidate.ownerPersonId : 0,
    ownerName: typeof candidate.ownerName === 'string' ? candidate.ownerName : '',
    hostDeviceId: candidate.hostDeviceId,
    hostDeviceName: typeof candidate.hostDeviceName === 'string' ? candidate.hostDeviceName : '',
    localProviderId: candidate.localProviderId,
    providerName: candidate.providerName,
    ...(customName ? { customName } : {}),
    providerKind,
    cindyShareId: typeof candidate.cindyShareId === 'string' ? candidate.cindyShareId : null,
    deviceKey: typeof candidate.deviceKey === 'string' ? candidate.deviceKey : null,
    bindMode,
    membershipState,
    hostOnline: Boolean(candidate.hostOnline),
    sourceStatus,
    ...(quotaSummary ? { quotaSummary } : {}),
    models,
  };
}

function sanitizeSub2ApiPolicyModel(raw: unknown): MekaProviderHubSub2ApiPolicyModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaProviderHubSub2ApiPolicyModel>;
  if (
    typeof candidate.modelId !== 'string' ||
    typeof candidate.modelKey !== 'string' ||
    typeof candidate.displayName !== 'string'
  ) {
    return null;
  }
  const effectiveStatus: MekaHubAccessStatus =
    typeof candidate.effectiveStatus === 'string' && VALID_ACCESS_STATUSES.has(candidate.effectiveStatus)
      ? (candidate.effectiveStatus as MekaHubAccessStatus)
      : 'open';
  return {
    modelId: candidate.modelId,
    modelKey: candidate.modelKey,
    displayName: candidate.displayName,
    effectiveStatus,
    ...(typeof candidate.reason === 'string' ? { reason: candidate.reason } : {}),
  };
}

function normalizeAssignedGroup(raw: unknown): MekaProviderHubAssignedGroup | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaProviderHubAssignedGroup>;
  if (typeof candidate.groupId !== 'string' || !candidate.groupId.trim()) return null;
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) return null;
  const status = candidate.status === 'paused' ? 'paused' : 'open';
  return {
    groupId: candidate.groupId,
    name: candidate.name,
    status,
  };
}

function sanitizeCacheableCatalog(catalog: MekaProviderHubCatalogSnapshot): MekaProviderHubCatalogSnapshot {
  return {
    status: 'ready',
    fetchedAt: catalog.fetchedAt,
    error: null,
    assignedGroup: normalizeAssignedGroup(catalog.assignedGroup),
    sub2apiPolicy: {
      models: catalog.sub2apiPolicy.models
        .map(sanitizeSub2ApiPolicyModel)
        .filter((item): item is MekaProviderHubSub2ApiPolicyModel => item !== null),
    },
    sharedSources: catalog.sharedSources
      .map(sanitizeSharedSource)
      .filter((item): item is MekaProviderHubSharedSource => item !== null),
    managedShareIds: catalog.managedShareIds.filter(
      (item): item is string => typeof item === 'string' && item.length > 0,
    ),
  };
}

function readCachedCatalog(ownerId: string | null): MekaProviderHubCatalogSnapshot {
  if (typeof window === 'undefined') return EMPTY_CATALOG;
  const key = ownerScopedKey(CATALOG_CACHE_STORAGE_KEY, ownerId);
  if (!key) return EMPTY_CATALOG;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return EMPTY_CATALOG;
    const parsed = JSON.parse(raw) as Partial<MekaProviderHubCatalogSnapshot>;
    if (!parsed || typeof parsed !== 'object' || parsed.status !== 'ready') return EMPTY_CATALOG;
    return sanitizeCacheableCatalog(normalizeSnapshot(parsed));
  } catch {
    return EMPTY_CATALOG;
  }
}

function writeCachedCatalog(ownerId: string | null, catalog: MekaProviderHubCatalogSnapshot): void {
  if (typeof window === 'undefined' || catalog.status !== 'ready') return;
  const key = ownerScopedKey(CATALOG_CACHE_STORAGE_KEY, ownerId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(sanitizeCacheableCatalog(catalog)));
  } catch {
  }
}

function sanitizeOrigin(raw: unknown): MekaHubSelectionOrigin | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MekaHubSelectionOrigin>;
  if (typeof candidate.providerId !== 'string' || !candidate.providerId.trim()) return null;
  if (typeof candidate.modelId !== 'string' || !candidate.modelId.trim()) return null;
  const deviceId =
    typeof candidate.deviceId === 'string' && candidate.deviceId.trim().length > 0
      ? candidate.deviceId
      : null;
  return {
    deviceId,
    providerId: candidate.providerId,
    modelId: candidate.modelId,
  };
}

function readPersistedOrigins(ownerId: string | null): ScopedOriginMap {
  if (typeof window === 'undefined') return {};
  const key = ownerScopedKey(SELECTION_ORIGIN_STORAGE_KEY, ownerId);
  if (!key) return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ScopedOriginMap = {};
    for (const [scope, value] of Object.entries(parsed)) {
      if (!scope || !value || typeof value !== 'object') continue;
      const entry = value as Partial<StoredOriginEntry>;
      const origin = sanitizeOrigin(entry.origin ?? value);
      if (!origin) continue;
      const updatedAt =
        typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
          ? entry.updatedAt
          : 0;
      out[scope] = { origin, updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

function pruneOriginMap(map: ScopedOriginMap): ScopedOriginMap {
  const keys = Object.keys(map);
  if (keys.length <= MAX_PERSISTED_ORIGIN_SCOPES) return map;
  const sorted = keys
    .filter((key) => key !== DEFAULT_ORIGIN_SCOPE)
    .sort((a, b) => (map[b]?.updatedAt ?? 0) - (map[a]?.updatedAt ?? 0));
  const keep = new Set<string>(sorted.slice(0, MAX_PERSISTED_ORIGIN_SCOPES - 1));
  if (map[DEFAULT_ORIGIN_SCOPE]) keep.add(DEFAULT_ORIGIN_SCOPE);
  const next: ScopedOriginMap = {};
  for (const key of keep) {
    const entry = map[key];
    if (entry) next[key] = entry;
  }
  return next;
}

function writePersistedOrigins(ownerId: string | null, map: ScopedOriginMap): void {
  if (typeof window === 'undefined') return;
  const key = ownerScopedKey(SELECTION_ORIGIN_STORAGE_KEY, ownerId);
  if (!key) return;
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(pruneOriginMap(map)));
  } catch {
  }
}

let loadedOwnerId: string | null | undefined = undefined;
let state: MekaProviderHubStoreState = {
  catalog: EMPTY_CATALOG,
  refreshing: false,
};
let scopedOrigins: ScopedOriginMap = {};
let started = false;
let unsubIpc: (() => void) | null = null;
let unsubOwner: (() => void) | null = null;
let inflightRefresh: Promise<MekaProviderHubCatalogSnapshot> | null = null;

const listeners = new Set<() => void>();
const originListeners = new Set<() => void>();

function syncLoadedOwner(): void {
  const ownerId = currentOwnerId();
  if (loadedOwnerId === ownerId) return;
  loadedOwnerId = ownerId;
  scopedOrigins = readPersistedOrigins(ownerId);
  if (state.catalog === EMPTY_CATALOG) {
    const cached = readCachedCatalog(ownerId);
    if (cached !== EMPTY_CATALOG) {
      state = { catalog: cached, refreshing: state.refreshing };
    }
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function emitOrigin(): void {
  for (const listener of originListeners) listener();
}

export function getMekaHubSelectionOrigin(
  scopeKey?: string | null,
): MekaHubSelectionOrigin | null {
  if (scopeKey === null) return null;
  syncLoadedOwner();
  return scopedOrigins[normalizeScopeKey(scopeKey)]?.origin ?? null;
}

export function markSelectedFromMekaHub(
  origin: MekaHubSelectionOrigin,
  scopeKey?: string | null,
): void {
  if (scopeKey === null) return;
  syncLoadedOwner();
  const scope = normalizeScopeKey(scopeKey);
  const nextDeviceId = origin.deviceId ?? null;
  const existing = scopedOrigins[scope]?.origin;
  if (
    existing &&
    existing.deviceId === nextDeviceId &&
    existing.providerId === origin.providerId &&
    existing.modelId === origin.modelId
  ) {
    return;
  }
  const nextOrigin: MekaHubSelectionOrigin = {
    deviceId: nextDeviceId,
    providerId: origin.providerId,
    modelId: origin.modelId,
  };
  scopedOrigins = pruneOriginMap({
    ...scopedOrigins,
    [scope]: { origin: nextOrigin, updatedAt: Date.now() },
  });
  writePersistedOrigins(currentOwnerId(), scopedOrigins);
  emitOrigin();
}

export function clearMekaHubSelectionOrigin(scopeKey?: string | null): void {
  if (scopeKey === null) return;
  syncLoadedOwner();
  const scope = normalizeScopeKey(scopeKey);
  if (!(scope in scopedOrigins)) return;
  const next = { ...scopedOrigins };
  delete next[scope];
  scopedOrigins = next;
  writePersistedOrigins(currentOwnerId(), scopedOrigins);
  emitOrigin();
}

export function matchesMekaHubSelectionOrigin(
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
  },
  originOrScope?: MekaHubSelectionOrigin | string | null,
): boolean {
  const origin =
    typeof originOrScope === 'string'
      ? getMekaHubSelectionOrigin(originOrScope)
      : originOrScope === undefined
        ? getMekaHubSelectionOrigin(DEFAULT_ORIGIN_SCOPE)
        : originOrScope;
  if (!origin || !target.providerId || !target.modelId) return false;
  if ((target.deviceId ?? null) !== origin.deviceId) return false;
  if (target.providerId !== origin.providerId) return false;
  return (
    target.modelId === origin.modelId ||
    unifiedModelKeyId(target.modelId) === unifiedModelKeyId(origin.modelId)
  );
}

export function isSelectionOwnedByMekaHub(
  catalog: MekaProviderHubCatalogSnapshot,
  target: {
    deviceId: string | null | undefined;
    providerId: string | null | undefined;
    modelId: string | null | undefined;
  },
  originOrScope?: MekaHubSelectionOrigin | string | null,
): boolean {
  if (!target.providerId || !target.modelId) return false;
  if (
    isManagedByMekaHub(catalog, {
      deviceId: target.deviceId,
      providerId: target.providerId,
    })
  ) {
    return true;
  }
  return (
    matchesMekaHubSelectionOrigin(target, originOrScope) &&
    catalogContainsMekaHubSource(catalog, {
      deviceId: target.deviceId,
      providerId: target.providerId,
    })
  );
}

function subscribeOrigin(listener: () => void): () => void {
  ensureStarted();
  originListeners.add(listener);
  return () => {
    originListeners.delete(listener);
  };
}

export function useMekaHubSelectionOrigin(
  scopeKey?: string | null,
): MekaHubSelectionOrigin | null {
  const scope = scopeKey === null ? null : normalizeScopeKey(scopeKey);
  return useSyncExternalStore(
    subscribeOrigin,
    () => getMekaHubSelectionOrigin(scope),
    () => getMekaHubSelectionOrigin(scope),
  );
}

function setState(patch: Partial<MekaProviderHubStoreState>, persistCatalog = false): void {
  const nextCatalog = patch.catalog ?? state.catalog;
  const nextRefreshing = patch.refreshing ?? state.refreshing;
  if (persistCatalog && nextCatalog.status === 'ready') {
    writeCachedCatalog(currentOwnerId(), nextCatalog);
  }
  if (nextCatalog === state.catalog && nextRefreshing === state.refreshing) return;
  state = { catalog: nextCatalog, refreshing: nextRefreshing };
  emit();
}

function normalizeSnapshot(raw: unknown): MekaProviderHubCatalogSnapshot {
  if (!raw || typeof raw !== 'object') return EMPTY_CATALOG;
  const candidate = raw as Partial<MekaProviderHubCatalogSnapshot>;
  return {
    status: candidate.status === 'ready' || candidate.status === 'error' ? candidate.status : 'idle',
    fetchedAt: typeof candidate.fetchedAt === 'number' ? candidate.fetchedAt : null,
    error: typeof candidate.error === 'string' ? candidate.error : null,
    assignedGroup: normalizeAssignedGroup(candidate.assignedGroup),
    sub2apiPolicy: {
      models: Array.isArray(candidate.sub2apiPolicy?.models) ? candidate.sub2apiPolicy.models : [],
    },
    sharedSources: Array.isArray(candidate.sharedSources) ? candidate.sharedSources : [],
    managedShareIds: Array.isArray(candidate.managedShareIds) ? candidate.managedShareIds : [],
  };
}

function applyIncomingCatalogSnapshot(rawSnapshot: unknown): void {
  const normalized = normalizeSnapshot(rawSnapshot);
  if (
    normalized.status === 'idle' &&
    normalized.sharedSources.length === 0 &&
    state.catalog.status === 'ready'
  ) {
    return;
  }
  setState({ catalog: normalized }, true);
}

function loadInitialCatalog(): void {
  const bridge = window.electronAPI?.mekaProviderHub;
  if (!bridge) {
    const cached = readCachedCatalog(currentOwnerId());
    setState({ catalog: cached, refreshing: false });
    return;
  }
  const owner = getDataOwnerGeneration();
  void Promise.resolve()
    .then(() => bridge.getCatalog())
    .then((snapshot) => {
      if (!isDataOwnerGenerationCurrent(owner)) return;
      applyIncomingCatalogSnapshot(snapshot);
    })
    .catch((err: unknown) => {
      if (!isDataOwnerGenerationCurrent(owner)) return;
      const message = err instanceof Error ? err.message : String(err);
      setState({
        catalog: {
          ...state.catalog,
          status: 'error',
          error: message,
        },
      });
    });
}

function ensureStarted(): void {
  syncLoadedOwner();
  if (started) return;
  started = true;
  const cached = readCachedCatalog(currentOwnerId());
  if (cached !== EMPTY_CATALOG && state.catalog === EMPTY_CATALOG) {
    state = { catalog: cached, refreshing: false };
  }
  const bridge = window.electronAPI?.mekaProviderHub;
  if (bridge?.onCatalogChanged) {
    unsubIpc = bridge.onCatalogChanged((snapshot, ownerStamp) => {
      if (!isDataOwnerPushCurrent(ownerStamp)) return;
      applyIncomingCatalogSnapshot(snapshot);
    });
  }
  unsubOwner = subscribeDataOwnerGeneration(() => {
    inflightRefresh = null;
    const ownerId = currentOwnerId();
    loadedOwnerId = ownerId;
    scopedOrigins = readPersistedOrigins(ownerId);
    emitOrigin();
    const ownerCached = readCachedCatalog(ownerId);
    setState({ catalog: ownerCached, refreshing: false });
    loadInitialCatalog();
  });
  loadInitialCatalog();
}

function subscribe(listener: () => void): () => void {
  ensureStarted();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): MekaProviderHubStoreState {
  syncLoadedOwner();
  return state;
}

export function getMekaProviderHubCatalogSnapshot(): MekaProviderHubCatalogSnapshot {
  ensureStarted();
  return state.catalog;
}

export async function refreshMekaProviderHubCatalog(): Promise<MekaProviderHubCatalogSnapshot> {
  ensureStarted();
  const bridge = window.electronAPI?.mekaProviderHub;
  if (!bridge?.refreshCatalog) return state.catalog;
  if (inflightRefresh) return inflightRefresh;
  const owner = getDataOwnerGeneration();
  setState({ refreshing: true });
  let rawPromise: Promise<MekaProviderHubCatalogSnapshot>;
  try {
    rawPromise = Promise.resolve(bridge.refreshCatalog());
  } catch (err: unknown) {
    rawPromise = Promise.reject(err);
  }
  const request = rawPromise
    .then((snapshot) => {
      const normalized = normalizeSnapshot(snapshot);
      if (isDataOwnerGenerationCurrent(owner)) {
        setState({ catalog: normalized, refreshing: false }, true);
      }
      return normalized;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      const fallback: MekaProviderHubCatalogSnapshot = {
        ...state.catalog,
        status: 'error',
        error: message,
      };
      if (isDataOwnerGenerationCurrent(owner)) {
        setState({ catalog: fallback, refreshing: false });
      }
      return fallback;
    })
    .finally(() => {
      if (inflightRefresh === request) inflightRefresh = null;
    });
  inflightRefresh = request;
  return request;
}

export function useMekaProviderHubCatalog(): {
  catalog: MekaProviderHubCatalogSnapshot;
  refreshing: boolean;
  refresh: () => Promise<MekaProviderHubCatalogSnapshot>;
} {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    catalog: current.catalog,
    refreshing: current.refreshing,
    refresh: refreshMekaProviderHubCatalog,
  };
}

function clearStorageByPrefix(prefix: string): void {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && (key === prefix || key.startsWith(`${prefix}:`))) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
  }
}

export const __testing = {
  reset(options?: { keepStorage?: boolean }): void {
    unsubIpc?.();
    unsubIpc = null;
    unsubOwner?.();
    unsubOwner = null;
    started = false;
    inflightRefresh = null;
    loadedOwnerId = undefined;
    scopedOrigins = {};
    state = { catalog: EMPTY_CATALOG, refreshing: false };
    if (!options?.keepStorage) {
      clearStorageByPrefix(CATALOG_CACHE_STORAGE_KEY);
      clearStorageByPrefix(SELECTION_ORIGIN_STORAGE_KEY);
    }
    originListeners.clear();
    emit();
  },
  setSnapshot(catalog: MekaProviderHubCatalogSnapshot, refreshing = false): void {
    started = true;
    loadedOwnerId = currentOwnerId();
    state = { catalog: normalizeSnapshot(catalog), refreshing };
    emit();
  },
  catalogCacheStorageKey(ownerId: string | null = currentOwnerId()): string | null {
    return ownerScopedKey(CATALOG_CACHE_STORAGE_KEY, ownerId);
  },
  selectionOriginStorageKey(ownerId: string | null = currentOwnerId()): string | null {
    return ownerScopedKey(SELECTION_ORIGIN_STORAGE_KEY, ownerId);
  },
};
