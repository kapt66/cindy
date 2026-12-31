export type MekaHubAccessStatus = 'open' | 'paused' | 'closed';

export type MekaHubDefaultAccess = 'whitelist' | 'all';

export type MekaHubAgent = 'claude-code' | 'codex' | 'pi' | 'acp';

export type MekaHubProviderKind = 'subscription' | 'api' | 'local' | 'group' | 'managed' | 'plugin';

export type MekaHubMembershipState =
  | 'unpaired'
  | 'need_invite'
  | 'invite_issued'
  | 'guest_joined'
  | 'synced'
  | 'paused'
  | 'removing'
  | 'removed'
  | 'manual_conflict'
  | 'self_account';

export type MekaHubBindMode = 'share' | 'own_device' | 'local_self';

export type MekaHubQuotaWindowKind = 'session' | 'week' | 'scoped' | 'pool' | 'balance';

export interface MekaHubQuotaWindow {
  readonly kind: MekaHubQuotaWindowKind;
  readonly label: string | null;
  readonly remainingPercent: number | null;
  readonly resetsAt: string | null;
  readonly windowMinutes: number | null;
  readonly models: readonly string[];
}

export interface MekaHubQuotaSummary {
  readonly state: 'available' | 'unavailable' | 'disabled';
  readonly updatedAt: number;
  readonly windows: readonly MekaHubQuotaWindow[];
  readonly accountCount?: number;
}

const VALID_QUOTA_WINDOW_KINDS = new Set<MekaHubQuotaWindowKind>([
  'session',
  'week',
  'scoped',
  'pool',
  'balance',
]);
const VALID_QUOTA_SUMMARY_STATES = new Set<MekaHubQuotaSummary['state']>([
  'available',
  'unavailable',
  'disabled',
]);
const MAX_QUOTA_WINDOWS = 32;
const MAX_QUOTA_WINDOW_MODELS = 200;
const MAX_QUOTA_MODEL_ID_CHARS = 256;
const MAX_QUOTA_LABEL_CHARS = 128;
const MAX_QUOTA_WINDOW_MINUTES = 525_600;
const MAX_QUOTA_ACCOUNT_COUNT = 1_000;

function clampQuotaPercent(value: number): number {
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function normalizeQuotaResetsAt(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

export function normalizeMekaHubQuotaSummary(raw: unknown): MekaHubQuotaSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const state = record.state;
  if (typeof state !== 'string' || !VALID_QUOTA_SUMMARY_STATES.has(state as MekaHubQuotaSummary['state'])) {
    return null;
  }
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) && record.updatedAt > 0
      ? Math.trunc(record.updatedAt)
      : Date.now();
  const rawWindows = Array.isArray(record.windows) ? record.windows : [];
  const windows: MekaHubQuotaWindow[] = [];
  for (const item of rawWindows.slice(0, MAX_QUOTA_WINDOWS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const kind = entry.kind;
    if (typeof kind !== 'string' || !VALID_QUOTA_WINDOW_KINDS.has(kind as MekaHubQuotaWindowKind)) {
      continue;
    }
    const label =
      typeof entry.label === 'string' && entry.label.trim().length > 0
        ? entry.label.trim().slice(0, MAX_QUOTA_LABEL_CHARS)
        : null;
    const remainingPercent =
      typeof entry.remainingPercent === 'number' && Number.isFinite(entry.remainingPercent)
        ? clampQuotaPercent(entry.remainingPercent)
        : null;
    const resetsAt = normalizeQuotaResetsAt(entry.resetsAt);
    const windowMinutes =
      typeof entry.windowMinutes === 'number'
      && Number.isFinite(entry.windowMinutes)
      && entry.windowMinutes > 0
        ? Math.min(MAX_QUOTA_WINDOW_MINUTES, Math.round(entry.windowMinutes))
        : null;
    const models: string[] = [];
    if (Array.isArray(entry.models)) {
      for (const model of entry.models) {
        if (typeof model !== 'string') continue;
        const trimmed = model.trim();
        if (!trimmed || trimmed.length > MAX_QUOTA_MODEL_ID_CHARS) continue;
        if (!models.includes(trimmed)) models.push(trimmed);
        if (models.length >= MAX_QUOTA_WINDOW_MODELS) break;
      }
    }
    windows.push({
      kind: kind as MekaHubQuotaWindowKind,
      label,
      remainingPercent,
      resetsAt,
      windowMinutes,
      models,
    });
  }
  const accountCount =
    typeof record.accountCount === 'number'
    && Number.isSafeInteger(record.accountCount)
    && record.accountCount > 0
      ? Math.min(MAX_QUOTA_ACCOUNT_COUNT, record.accountCount)
      : undefined;
  return {
    state: state as MekaHubQuotaSummary['state'],
    updatedAt,
    windows: state === 'disabled' ? [] : windows,
    ...(accountCount !== undefined && state !== 'disabled' ? { accountCount } : {}),
  };
}

function normalizeQuotaWindowLabel(label: string | null | undefined): string {
  return typeof label === 'string' ? label.trim().toLowerCase() : '';
}

function mergeQuotaWindowModels(
  target: string[],
  seen: Set<string>,
  models: readonly string[],
): void {
  for (const raw of models) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_QUOTA_MODEL_ID_CHARS || seen.has(trimmed)) continue;
    seen.add(trimmed);
    target.push(trimmed);
    if (target.length >= MAX_QUOTA_WINDOW_MODELS) break;
  }
}

function pickMergedQuotaResetIso(
  values: readonly (string | null)[],
  nowMs: number,
  fallbackToPast: boolean,
): string | null {
  let earliestFutureMs = Number.POSITIVE_INFINITY;
  let earliestFutureIso: string | null = null;
  let latestPastMs = Number.NEGATIVE_INFINITY;
  let latestPastIso: string | null = null;
  for (const iso of values) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    if (ms > nowMs) {
      if (ms < earliestFutureMs) {
        earliestFutureMs = ms;
        earliestFutureIso = new Date(ms).toISOString();
      }
    } else if (ms > latestPastMs) {
      latestPastMs = ms;
      latestPastIso = new Date(ms).toISOString();
    }
  }
  return earliestFutureIso ?? (fallbackToPast ? latestPastIso : null);
}

export function mergeMekaHubQuotaWindows(
  windows: readonly MekaHubQuotaWindow[],
  nowMs: number,
  options: { fallbackToPastReset?: boolean } = {},
): MekaHubQuotaWindow[] {
  const grouped = new Map<
    string,
    {
      kind: MekaHubQuotaWindowKind;
      label: string | null;
      windowMinutes: number | null;
      percents: number[];
      resets: (string | null)[];
      models: string[];
      modelSet: Set<string>;
    }
  >();

  for (const window of windows) {
    const normalizedLabel = normalizeQuotaWindowLabel(window.label);
    const windowMinutesKey = window.windowMinutes ?? '';
    let key: string;
    if (normalizedLabel.length > 0) {
      const kindBucket = window.kind === 'balance' ? 'balance' : 'window';
      key = `${kindBucket}|${normalizedLabel}|${windowMinutesKey}`;
    } else {
      const modelSignature = [
        ...new Set(
          window.models
            .map((item) => (typeof item === 'string' ? item.trim() : ''))
            .filter((item) => item.length > 0),
        ),
      ]
        .sort()
        .join(',');
      key = `${window.kind}||${windowMinutesKey}|${modelSignature}`;
    }

    const existing = grouped.get(key);
    if (existing) {
      if (window.kind === 'pool' && existing.kind !== 'pool' && existing.kind !== 'balance') {
        existing.kind = 'pool';
      }
      if (window.remainingPercent !== null && Number.isFinite(window.remainingPercent)) {
        existing.percents.push(window.remainingPercent);
      }
      existing.resets.push(window.resetsAt);
      mergeQuotaWindowModels(existing.models, existing.modelSet, window.models);
    } else if (grouped.size < MAX_QUOTA_WINDOWS) {
      const models: string[] = [];
      const modelSet = new Set<string>();
      mergeQuotaWindowModels(models, modelSet, window.models);
      const trimmedLabel =
        typeof window.label === 'string' && window.label.trim().length > 0
          ? window.label.trim().slice(0, MAX_QUOTA_LABEL_CHARS)
          : null;
      grouped.set(key, {
        kind: window.kind,
        label: trimmedLabel,
        windowMinutes: window.windowMinutes,
        percents:
          window.remainingPercent !== null && Number.isFinite(window.remainingPercent)
            ? [window.remainingPercent]
            : [],
        resets: [window.resetsAt],
        models,
        modelSet,
      });
    }
  }

  const aggregated: MekaHubQuotaWindow[] = [];
  for (const entry of grouped.values()) {
    const remainingPercent =
      entry.percents.length > 0
        ? clampQuotaPercent(
            entry.percents.reduce((sum, val) => sum + val, 0) / entry.percents.length,
          )
        : null;
    aggregated.push({
      kind: entry.kind,
      label: entry.label,
      remainingPercent,
      resetsAt: pickMergedQuotaResetIso(
        entry.resets,
        nowMs,
        options.fallbackToPastReset === true,
      ),
      windowMinutes: entry.windowMinutes,
      models: entry.models,
    });
  }
  return aggregated;
}

export interface MekaHubModelAgentInfo {
  wireModelId: string;
  contextWindow?: number;
  maxOutput?: number;
  efforts?: string[];
  defaultEffort?: string | null;
}

export interface MekaProviderHubSub2ApiPolicyModel {
  modelId: string;
  modelKey: string;
  displayName: string;
  effectiveStatus: MekaHubAccessStatus;
  reason?: string | null;
}

export interface MekaProviderHubSharedModel {
  modelId: string;
  modelKey: string;
  displayName: string;
  agents: Partial<Record<MekaHubAgent, MekaHubModelAgentInfo>>;
  effectiveStatus: MekaHubAccessStatus;
}

export const MEKA_HUB_SOURCE_CUSTOM_NAME_MAX_LENGTH = 64;

export function normalizeMekaHubCustomName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let stripped = '';
  let prevWasControl = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      if (!prevWasControl) {
        stripped += ' ';
        prevWasControl = true;
      }
    } else {
      stripped += raw[i];
      prevWasControl = false;
    }
  }
  const cleaned = stripped.trim();
  if (!cleaned) return null;
  if (cleaned.length <= MEKA_HUB_SOURCE_CUSTOM_NAME_MAX_LENGTH) return cleaned;
  let end = MEKA_HUB_SOURCE_CUSTOM_NAME_MAX_LENGTH;
  const lastCode = cleaned.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const truncated = cleaned.slice(0, end).trimEnd();
  return truncated.length > 0 ? truncated : null;
}

export interface MekaProviderHubSharedSource {
  sourceId: string;
  ownerPersonId: number;
  ownerName: string;
  hostDeviceId: string;
  hostDeviceName: string;
  localProviderId: string;
  providerName: string;
  readonly customName?: string | null;
  providerKind: MekaHubProviderKind;
  cindyShareId: string | null;
  deviceKey: string | null;
  bindMode: MekaHubBindMode;
  membershipState: MekaHubMembershipState;
  hostOnline: boolean;
  sourceStatus: MekaHubAccessStatus;
  lastError?: string | null;
  readonly quotaSummary?: MekaHubQuotaSummary | null;
  models: MekaProviderHubSharedModel[];
}

export interface MekaProviderHubAssignedGroup {
  groupId: string;
  name: string;
  status: 'open' | 'paused';
}

export interface MekaProviderHubCatalogSnapshot {
  status: 'idle' | 'ready' | 'error';
  fetchedAt: number | null;
  error: string | null;
  assignedGroup: MekaProviderHubAssignedGroup | null;
  sub2apiPolicy: {
    models: MekaProviderHubSub2ApiPolicyModel[];
  };
  sharedSources: MekaProviderHubSharedSource[];
  managedShareIds: string[];
}

export const MEKA_PROVIDER_HUB_IPC = {
  GET_CATALOG: 'meka-provider-hub:get-catalog',
  REFRESH_CATALOG: 'meka-provider-hub:refresh-catalog',
  CATALOG_CHANGED: 'meka-provider-hub:catalog-changed',
} as const;

export interface MekaProviderHubBridge {
  getCatalog(): Promise<MekaProviderHubCatalogSnapshot>;
  refreshCatalog(): Promise<MekaProviderHubCatalogSnapshot>;
  onCatalogChanged(callback: (snapshot: MekaProviderHubCatalogSnapshot) => void): () => void;
}

export function mekaProviderHubDeviceKey(
  bindMode: MekaHubBindMode,
  cindyShareId: string | null,
  hostDeviceId: string,
): string | null {
  if (bindMode === 'share' && cindyShareId) return `share:${cindyShareId}`;
  if (bindMode === 'own_device') return hostDeviceId;
  return null;
}

export function createEmptyMekaProviderHubCatalogSnapshot(): MekaProviderHubCatalogSnapshot {
  return {
    status: 'idle',
    fetchedAt: null,
    error: null,
    assignedGroup: null,
    sub2apiPolicy: { models: [] },
    sharedSources: [],
    managedShareIds: [],
  };
}

export type MekaProviderHubPluginAction =
  | 'capabilities'
  | 'list_devices_and_providers'
  | 'get_hub_state'
  | 'set_hub_enabled'
  | 'set_share_quota_enabled'
  | 'set_provider_share'
  | 'remove_source'
  | 'sync_now'
  | 'open_psb_console'
  | 'open_device_link_settings'
  | 'open_org_signin';

export interface MekaProviderHubDeviceLinkIssue {
  code: string;
  message: string;
  fixAction?: 'open_device_link_settings' | 'open_org_signin';
}

export interface MekaProviderHubCapabilitiesData {
  hostSupported: true;
  version: 1;
  supportsRemoteDevices: true;
  psbConsoleUrl: string | null;
  orgSignedIn: boolean;
  deviceLinkReady: boolean;
  deviceLinkIssues: MekaProviderHubDeviceLinkIssue[];
}

export interface MekaProviderHubPluginProviderModel {
  modelKey: string;
  displayName: string;
  agents: MekaHubAgent[];
}

export interface MekaProviderHubPluginProviderItem {
  localProviderId: string;
  providerName: string;
  providerKind: MekaHubProviderKind;
  shareable: boolean;
  unshareableReason?: string | null;
  warning?: string | null;
  shareEnabled: boolean;
  sourceId?: string | null;
  adminStatus?: MekaHubAccessStatus | null;
  cindyShareId?: string | null;
  modelCount: number;
  syncedMemberCount: number;
  memberCount: number;
  readonly quotaSummary?: MekaHubQuotaSummary | null;
  models: MekaProviderHubPluginProviderModel[];
}

export interface MekaProviderHubPluginDeviceItem {
  deviceId: string;
  deviceName: string;
  isLocal: boolean;
  isRemoteUpstream: boolean;
  online: boolean;
  remoteControlReady: boolean;
  remoteControlReason?: string | null;
  providers: MekaProviderHubPluginProviderItem[];
}

export interface MekaProviderHubDevicesAndProvidersData {
  hubEnabled: boolean;
  readonly shareQuotaEnabled?: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  devices: MekaProviderHubPluginDeviceItem[];
}

export interface MekaProviderHubStateData {
  hubEnabled: boolean;
  readonly shareQuotaEnabled: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  activeSourceCount: number;
  pendingInviteCount: number;
  psbConsoleUrl: string | null;
}

export type MekaProviderHubPluginResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; hint?: string };
