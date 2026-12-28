import { CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2, type ProviderShareOwned } from '@cindy/device-link';
import type { ProviderView } from '@cindy/model-providers';
import { GHOST_HARNESS_MODEL_PROTOCOLS } from '@cindy/plugin-protocol';
import type {
  MekaHubAccessStatus,
  MekaHubAgent,
  MekaHubQuotaSummary,
  MekaHubQuotaWindow,
  MekaProviderHubDevicesAndProvidersData,
  MekaProviderHubPluginDeviceItem,
  MekaProviderHubPluginProviderItem,
} from '../../shared/mekaProviderHub.js';
import type {
  ProviderShareQuotaAccount,
  ProviderShareQuotaAccountResult,
} from '../../shared/providerShareInsights.js';
import type { RemoteModelSelection } from '../../shared/remoteModelAccess.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import type { DeviceLinkDeviceView } from '../../shared/deviceLinkIpc.js';
import {
  isPluginEngineEffort,
  isPluginEngineModelDisabled,
  isPluginEnginePermissionModeId,
  isPureHostRoutedPluginEngine,
  PLUGIN_ENGINES_INVOKE,
  pluginEngineHostProviderIdFromProviderId,
  pluginEngineKeyFromProviderId,
  pluginEngineProviderId,
  type PluginEngineModel,
  type PluginEnginePermissionMode,
  type PluginEngineReportedModelDetails,
  type PluginEngineView,
} from '../../shared/pluginEngines.js';
import type { ProviderManagementRequest } from '../../shared/providerManagement.js';
import { invokeProviderManagement, type InvokeProviderManagementOptions } from '../provider-group/managementClient.js';
import type { ProviderGroupRemoteInvoke } from '../provider-group/remoteClient.js';
import { parseDeviceProviderViews } from '../remote-agent/controller/deviceCatalog.js';
import {
  computeMekaHubAccountHash,
  evaluatePluginEngineShareEligibility,
  evaluateProviderShareEligibility,
  expandOpenWireModelsForPluginEngine,
  expandOpenWireModelsForProvider,
  extractPluginEngineHubModels,
  extractProviderHubModels,
  MEKA_HUB_AGENTS,
} from './eligibility.js';
import {
  MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS,
  memberGenerationKey,
  sourceSelectionKey,
  type MekaProviderHubPersistedState,
  type MekaProviderHubStatePort,
  type PendingJoinFenceEngine,
} from './pendingJoinFence.js';
import type {
  MekaProviderHubPsbClient,
  PsbHubDesiredMembership,
  PsbHubMySourcesResponse,
  PsbHubPendingInviteJob,
  PsbHubReconcileReportItem,
  PsbHubSharerQuotaReportItem,
  PsbHubSyncSourceInput,
} from './psbClient.js';

export interface SharerReconcilerDeps {
  statePort: MekaProviderHubStatePort;
  fence: PendingJoinFenceEngine;
  psb: MekaProviderHubPsbClient;
  getAuthScope(): { dataOwnerId: string; authRealm: 'cn' | 'global' } | null;
  getLocalDevice(): { deviceId: string; deviceName: string; remoteControlReady: boolean } | null;
  listLocalProviders(): Promise<readonly ProviderView[]>;
  listLocalPluginEngines?(): readonly PluginEngineView[] | Promise<readonly PluginEngineView[]>;
  isLocalProviderGroup?(providerId: string): boolean;
  enableLocalRemoteInvocation?(providerId: string): Promise<void>;
  enableLocalPluginEngineRemoteUse?(key: string): Promise<void>;
  listRemoteDevices(): Promise<readonly DeviceLinkDeviceView[]>;
  hasGroupThirdPartyShare?(providerId: string): boolean;
  remoteProbeTimeoutMs?: number;
  remoteQuotaReadTimeoutMs?: number;
  quotaReportThrottleMs?: number;
  remoteInvoke: ProviderGroupRemoteInvoke;
  invokeManagement?(
    invoke: ProviderGroupRemoteInvoke,
    deviceId: string,
    request: ProviderManagementRequest,
    readInvoke?: ProviderGroupRemoteInvoke,
    options?: InvokeProviderManagementOptions,
  ): Promise<unknown>;
  readLocalProviderQuota?(
    providerId: string,
  ): Promise<{ accounts: readonly ProviderShareQuotaAccount[] } | null>;
  readRemoteProviderQuota?(
    deviceId: string,
    providerId: string,
  ): Promise<ProviderShareQuotaAccountResult | { accounts: readonly ProviderShareQuotaAccount[] } | null>;
  localShare: {
    getOwnedSnapshot(): readonly ProviderShareOwned[];
    refreshHost(reason: string): Promise<void>;
    createSilentLink(providerId: string): Promise<{ link: string; linkId: string; expiresAt: string }>;
    revokeLink(linkId: string): Promise<void>;
    setMember(memberId: string, status: 'pause' | 'resume' | 'remove'): Promise<void>;
    setModelAccess(providerId: string, models: RemoteModelSelection, memberId?: string): Promise<void>;
    setQuotaVisibility?(providerId: string, quota: boolean): Promise<void>;
    notifyMemberReady(providerId: string): void;
  };
  onAutoSyncRequested?(reason: string): void;
  now?(): number;
  warn?(message: string, meta?: Record<string, unknown>): void;
}

export interface MekaProviderHubSharerStateSnapshot {
  hubEnabled: boolean;
  shareQuotaEnabled: boolean;
  syncing: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
}

export const MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS = 1_000;
export const MEKA_HUB_AUTO_SYNC_BACKOFF_MS = [3_000, 8_000, 20_000, 30_000] as const;
const LIST_DEVICES_AUTO_SYNC_STALE_MS = 5_000;
const DEFAULT_QUOTA_REPORT_THROTTLE_MS = 60_000;
const MAX_QUOTA_WINDOWS = 32;
const MAX_QUOTA_WINDOW_MODELS = 200;
const MAX_QUOTA_WINDOW_LABEL_CHARS = 128;
const MAX_QUOTA_WINDOW_MODEL_ID_CHARS = 256;

function clampPercentOneDecimal(value: number): number {
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 10) / 10;
}

function toIsoTimestampOrNull(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sanitizeQuotaWindowModels(models: readonly string[] | undefined): string[] {
  if (!Array.isArray(models)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of models) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MAX_QUOTA_WINDOW_MODEL_ID_CHARS || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_QUOTA_WINDOW_MODELS) break;
  }
  return out;
}

function extractSanitizedQuotaWindows(account: ProviderShareQuotaAccount): MekaHubQuotaWindow[] {
  const windows: MekaHubQuotaWindow[] = [];
  for (const row of (account.windows ?? []).slice(0, MAX_QUOTA_WINDOWS)) {
    if (!row || typeof row.remainingPercent !== 'number' || !Number.isFinite(row.remainingPercent)) continue;
    const kind = row.kind === 'session' || row.kind === 'week' || row.kind === 'scoped' ? row.kind : 'scoped';
    const label = typeof row.label === 'string' && row.label.trim().length > 0
      ? row.label.trim().slice(0, MAX_QUOTA_WINDOW_LABEL_CHARS)
      : null;
    const windowMinutes = typeof row.windowMinutes === 'number' && Number.isFinite(row.windowMinutes) && row.windowMinutes >= 0
      ? row.windowMinutes
      : null;
    windows.push({
      kind,
      label,
      remainingPercent: clampPercentOneDecimal(row.remainingPercent),
      resetsAt: toIsoTimestampOrNull(row.resetsAt),
      windowMinutes,
      models: sanitizeQuotaWindowModels(row.models),
    });
  }
  const balance = account.balance;
  if (balance && typeof balance === 'object') {
    const resetsAt = toIsoTimestampOrNull(balance.resetsAt);
    if (
      typeof balance.total === 'number'
      && Number.isFinite(balance.total)
      && balance.total > 0
      && typeof balance.remaining === 'number'
      && Number.isFinite(balance.remaining)
      && windows.length < MAX_QUOTA_WINDOWS
    ) {
      windows.push({
        kind: 'balance',
        label: null,
        remainingPercent: clampPercentOneDecimal((balance.remaining / balance.total) * 100),
        resetsAt,
        windowMinutes: null,
        models: [],
      });
    } else if (Array.isArray(balance.pools)) {
      for (const pool of balance.pools) {
        if (windows.length >= MAX_QUOTA_WINDOWS) break;
        if (
          !pool
          || typeof pool.total !== 'number'
          || !Number.isFinite(pool.total)
          || pool.total <= 0
          || typeof pool.remaining !== 'number'
          || !Number.isFinite(pool.remaining)
        ) {
          continue;
        }
        windows.push({
          kind: 'pool',
          label: typeof pool.kind === 'string' ? pool.kind.slice(0, MAX_QUOTA_WINDOW_LABEL_CHARS) : null,
          remainingPercent: clampPercentOneDecimal((pool.remaining / pool.total) * 100),
          resetsAt,
          windowMinutes: null,
          models: [],
        });
      }
    }
  }
  return windows;
}

function pickEarliestResetIso(values: readonly (string | null)[], nowMs: number): string | null {
  let earliestFutureMs = Number.POSITIVE_INFINITY;
  let earliestFutureIso: string | null = null;
  let earliestAnyMs = Number.POSITIVE_INFINITY;
  let earliestAnyIso: string | null = null;
  for (const iso of values) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) continue;
    if (ms > nowMs && ms < earliestFutureMs) {
      earliestFutureMs = ms;
      earliestFutureIso = iso;
    }
    if (ms < earliestAnyMs) {
      earliestAnyMs = ms;
      earliestAnyIso = iso;
    }
  }
  return earliestFutureIso ?? earliestAnyIso;
}

export function extractAccountsFromQuotaResult(
  raw: ProviderShareQuotaAccountResult | { accounts: readonly ProviderShareQuotaAccount[] } | null | undefined,
): readonly ProviderShareQuotaAccount[] {
  if (!raw || typeof raw !== 'object') return [];
  if ('accounts' in raw && Array.isArray(raw.accounts)) {
    return raw.accounts;
  }
  if ('state' in raw && typeof raw.state === 'string') {
    return [raw as ProviderShareQuotaAccount];
  }
  return [];
}

export function summarizeProviderShareQuota(
  accounts: readonly ProviderShareQuotaAccount[],
  nowMs: number,
): MekaHubQuotaSummary {
  const readyAccounts = accounts.filter((account) => account && account.state === 'ready');
  if (readyAccounts.length === 0) {
    return { state: 'unavailable', updatedAt: nowMs, windows: [] };
  }
  let latestUpdatedAt = 0;
  for (const account of readyAccounts) {
    if (typeof account.updatedAt === 'number' && Number.isFinite(account.updatedAt) && account.updatedAt > latestUpdatedAt) {
      latestUpdatedAt = account.updatedAt;
    }
  }
  const updatedAt = latestUpdatedAt > 0 ? latestUpdatedAt : nowMs;
  if (readyAccounts.length === 1) {
    const windows = extractSanitizedQuotaWindows(readyAccounts[0]!);
    return {
      state: windows.length > 0 ? 'available' : 'unavailable',
      updatedAt,
      windows,
    };
  }
  const grouped = new Map<string, {
    template: MekaHubQuotaWindow;
    percents: number[];
    resets: (string | null)[];
  }>();
  for (const account of readyAccounts) {
    for (const window of extractSanitizedQuotaWindows(account)) {
      const key = `${window.kind}|${window.label ?? ''}|${window.windowMinutes ?? ''}|${[...window.models].sort().join(',')}`;
      const existing = grouped.get(key);
      if (existing) {
        if (window.remainingPercent !== null) existing.percents.push(window.remainingPercent);
        existing.resets.push(window.resetsAt);
      } else if (grouped.size < MAX_QUOTA_WINDOWS) {
        grouped.set(key, {
          template: window,
          percents: window.remainingPercent !== null ? [window.remainingPercent] : [],
          resets: [window.resetsAt],
        });
      }
    }
  }
  const aggregated: MekaHubQuotaWindow[] = [];
  for (const entry of grouped.values()) {
    const remainingPercent = entry.percents.length > 0
      ? clampPercentOneDecimal(entry.percents.reduce((sum, val) => sum + val, 0) / entry.percents.length)
      : null;
    aggregated.push({
      kind: entry.template.kind,
      label: entry.template.label,
      remainingPercent,
      resetsAt: pickEarliestResetIso(entry.resets, nowMs),
      windowMinutes: entry.template.windowMinutes,
      models: entry.template.models,
    });
  }
  return {
    state: aggregated.length > 0 ? 'available' : 'unavailable',
    updatedAt,
    windows: aggregated,
    accountCount: readyAccounts.length,
  };
}

export interface MekaHubAutoSyncSchedulerDeps {
  canSync(): boolean;
  runSync(): Promise<void>;
  onSyncError?(error: unknown, retryDelayMs: number, reason: string): void;
  backoffScheduleMs?: readonly number[];
}

export function createMekaHubAutoSyncScheduler(deps: MekaHubAutoSyncSchedulerDeps) {
  const backoffSchedule = deps.backoffScheduleMs?.length
    ? deps.backoffScheduleMs
    : MEKA_HUB_AUTO_SYNC_BACKOFF_MS;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;
  let pendingReason = 'auto';
  let running = false;
  let pendingWhileRunning = false;
  let pendingWhileRunningReason = 'auto';

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function clearBackoffTimer(): void {
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
  }

  function resetBackoff(): void {
    consecutiveFailures = 0;
    clearBackoffTimer();
  }

  function cancelPending(): void {
    clearDebounceTimer();
    clearBackoffTimer();
    pendingWhileRunning = false;
  }

  async function execute(reason: string): Promise<void> {
    if (running) {
      pendingWhileRunning = true;
      pendingWhileRunningReason = reason;
      return;
    }
    if (!deps.canSync()) return;
    running = true;
    let succeeded = false;
    try {
      await deps.runSync();
      succeeded = true;
      consecutiveFailures = 0;
      clearBackoffTimer();
    } catch (error) {
      const idx = Math.min(consecutiveFailures, backoffSchedule.length - 1);
      const retryDelayMs = backoffSchedule[idx] ?? 30_000;
      consecutiveFailures += 1;
      pendingWhileRunning = false;
      deps.onSyncError?.(error, retryDelayMs, reason);
      if (debounceTimer === null) {
        clearBackoffTimer();
        backoffTimer = setTimeout(() => {
          backoffTimer = null;
          void execute(`retry:${reason}`);
        }, retryDelayMs);
        backoffTimer.unref?.();
      }
    } finally {
      running = false;
      if (succeeded && pendingWhileRunning) {
        const nextReason = pendingWhileRunningReason;
        pendingWhileRunning = false;
        if (debounceTimer === null) {
          void execute(nextReason);
        }
      }
    }
  }

  function schedule(
    reason: string,
    delayMs = MEKA_HUB_AUTO_SYNC_DEFAULT_DEBOUNCE_MS,
    options?: { resetBackoff?: boolean },
  ): void {
    if (options?.resetBackoff) {
      consecutiveFailures = 0;
    }
    clearBackoffTimer();
    if (running) {
      clearDebounceTimer();
      pendingWhileRunning = true;
      pendingWhileRunningReason = reason;
      return;
    }
    clearDebounceTimer();
    pendingReason = reason;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const runReason = pendingReason;
      void execute(runReason);
    }, Math.max(0, delayMs));
    debounceTimer.unref?.();
  }

  function noteSyncSucceeded(): void {
    resetBackoff();
  }

  return {
    schedule,
    resetBackoff,
    noteSyncSucceeded,
    cancelPending,
    getConsecutiveFailures: () => consecutiveFailures,
  };
}

function readErrorCode(error: unknown): string | null {
  if (isIpcError(error)) return error.code;
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  const match = /\[([A-Z0-9_]+)\]/.exec(message);
  return match ? match[1]! : null;
}

function isLinkUsedError(error: unknown): boolean {
  const code = readErrorCode(error);
  if (code === 'PROVIDER_SHARE_LINK_USED') return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('PROVIDER_SHARE_LINK_USED');
}

function isLinkExpiredError(error: unknown): boolean {
  const code = readErrorCode(error);
  if (code === 'PROVIDER_SHARE_LINK_EXPIRED') return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('PROVIDER_SHARE_LINK_EXPIRED');
}

function isIgnorableRevokeError(error: unknown): boolean {
  const code = readErrorCode(error);
  if (code === 'NOT_FOUND' || code === 'LINK_NOT_FOUND' || code === 'PRECONDITION_FAILED') {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('NOT_FOUND')
    || message.includes('LINK_NOT_FOUND')
    || message.includes('PRECONDITION_FAILED')
  );
}

const CIRCUIT_BREAK_ERROR_FLAG = Symbol('mekaHubSourceCircuitBreak');

function markCircuitBreakError(error: unknown): Error {
  const wrapped = error instanceof Error ? error : new Error(String(error ?? 'state_write_failed'));
  Object.defineProperty(wrapped, CIRCUIT_BREAK_ERROR_FLAG, { value: true, configurable: true });
  return wrapped;
}

function isSourceInviteCircuitBreakerError(error: unknown): boolean {
  if (error && typeof error === 'object' && (error as Record<symbol, unknown>)[CIRCUIT_BREAK_ERROR_FLAG] === true) {
    return true;
  }
  const code = readErrorCode(error);
  if (code === 'PRECONDITION_FAILED') return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('PRECONDITION_FAILED')
    || message.includes('state file is unreadable')
    || message.includes('byte limit')
  );
}

function isDesktopRemoteDevice(device: DeviceLinkDeviceView): boolean {
  if (device.isSelf) return false;
  const platform = (device.platform ?? '').toLowerCase();
  if (platform === 'ios' || platform === 'android' || platform === 'harmonyos') return false;
  return true;
}

function parseJoinedAtMs(joinedAt: string | undefined): number | null {
  if (!joinedAt) return null;
  const ms = Date.parse(joinedAt);
  return Number.isFinite(ms) ? ms : null;
}

function truncateLastError(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 1000);
}

function shouldDisplayHubProvider(provider: ProviderView, managed: boolean): boolean {
  if (provider.id.startsWith('acp-plugin:')) return false;
  if (managed) return true;
  if (provider.subscriptionPoolAlias === true) return false;
  if (
    !provider.connected
    || provider.removed === true
    || provider.hidden === true
    || provider.suspended === true
    || provider.agents.length === 0
  ) {
    return false;
  }
  return true;
}

function shouldDisplayHubPluginEngine(engine: PluginEngineView, managed: boolean): boolean {
  if (isPureHostRoutedPluginEngine(engine)) return false;
  if (pluginEngineHostProviderIdFromProviderId(engine.providerId) !== null) return false;
  if (engine.accountProviderOf) return false;
  if (managed) return true;
  if (engine.availability.state === 'unavailable' || engine.suspended === true || engine.hidden === true) {
    return false;
  }
  return true;
}

export function parseRemotePluginEngineViews(raw: unknown): PluginEngineView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): PluginEngineView[] => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const view = item as Partial<PluginEngineView>;
    const key = typeof view.key === 'string' ? view.key : '';
    if (!key || view.providerId !== pluginEngineProviderId(key) || !pluginEngineKeyFromProviderId(view.providerId)) {
      return [];
    }
    if (typeof view.name !== 'string' || !view.name || !Array.isArray(view.models)) return [];
    const availability = view.availability;
    if (
      !availability
      || typeof availability !== 'object'
      || (availability.state !== 'available' && availability.state !== 'unavailable' && availability.state !== 'unknown')
    ) {
      return [];
    }
    const disabledModels: PluginEngineModel[] = Array.isArray(view.disabledModels)
      ? view.disabledModels.filter((model): model is PluginEngineModel =>
        !!model && typeof model === 'object' && typeof model.id === 'string' && !!model.id && typeof model.displayName === 'string')
      : [];
    const disabledIds = disabledModels.map((model) => model.id);
    const models: PluginEngineModel[] = view.models
      .filter((model): model is PluginEngineModel =>
        !!model
        && typeof model === 'object'
        && typeof model.id === 'string'
        && !!model.id
        && typeof model.displayName === 'string'
        && !isPluginEngineModelDisabled(model.id, disabledIds))
      .map((model) => ({
        ...model,
        ...(Array.isArray(model.efforts) ? { efforts: model.efforts.filter(isPluginEngineEffort) } : {}),
      }));
    const permissionModes: PluginEnginePermissionMode[] = Array.isArray(view.permissionModes)
      ? view.permissionModes.filter((mode): mode is PluginEnginePermissionMode =>
        !!mode && typeof mode === 'object' && isPluginEnginePermissionModeId(mode.id) && typeof mode.displayName === 'string')
      : [];
    const reportedModelDetails: PluginEngineReportedModelDetails[] | undefined = Array.isArray(view.reportedModelDetails)
      ? view.reportedModelDetails.filter((detail): detail is PluginEngineReportedModelDetails =>
        !!detail && typeof detail === 'object' && typeof detail.modelId === 'string' && detail.modelId.length > 0)
      : undefined;
    const rawRouting = view.hostModelRouting;
    const validProtocols = Array.isArray(rawRouting?.protocols)
      ? rawRouting.protocols.filter((p) => GHOST_HARNESS_MODEL_PROTOCOLS.includes(p))
      : [];
    const validProviders = Array.isArray(rawRouting?.providers)
      ? rawRouting.providers.filter((s): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(s))
      : undefined;
    const hostModelRouting = validProtocols.length > 0
      ? { protocols: validProtocols, ...(validProviders?.length ? { providers: validProviders } : {}) }
      : undefined;
    const remoteUse = view.remoteUse && typeof view.remoteUse === 'object'
      ? {
        supported: view.remoteUse.supported === true,
        enabled: view.remoteUse.enabled === true,
        ...(typeof view.remoteUse.shareSupported === 'boolean'
          ? { shareSupported: view.remoteUse.shareSupported }
          : {}),
      }
      : undefined;
    const parsed: PluginEngineView = {
      key,
      providerId: view.providerId,
      ghostId: typeof view.ghostId === 'string' ? view.ghostId : '',
      harnessId: typeof view.harnessId === 'string' ? view.harnessId : '',
      name: view.name,
      availability: {
        state: availability.state,
        ...(typeof availability.reason === 'string' ? { reason: availability.reason } : {}),
        ...(typeof availability.message === 'string' ? { message: availability.message } : {}),
        ...(typeof availability.version === 'string' ? { version: availability.version } : {}),
      },
      models,
      permissionModes,
      defaultPermissionMode: isPluginEnginePermissionModeId(view.defaultPermissionMode)
        ? view.defaultPermissionMode
        : 'ask',
      ...(remoteUse ? { remoteUse } : {}),
      ...(disabledModels.length > 0 ? { disabledModels } : {}),
      ...(reportedModelDetails?.length ? { reportedModelDetails } : {}),
      ...(view.modelEfforts && typeof view.modelEfforts === 'object' ? { modelEfforts: view.modelEfforts } : {}),
      ...(view.suspended === true ? { suspended: true as const } : {}),
      ...(view.hidden === true ? { hidden: true as const } : {}),
      ...(typeof view.accountProviderOf === 'string' && view.accountProviderOf ? { accountProviderOf: view.accountProviderOf } : {}),
      ...(view.boundByokModels && typeof view.boundByokModels === 'object' ? { boundByokModels: view.boundByokModels } : {}),
      ...(hostModelRouting ? { hostModelRouting } : {}),
      ...(view.hostModelRoutingDeclared === true ? { hostModelRoutingDeclared: true as const } : {}),
      ...(view.standaloneProvider === true ? { standaloneProvider: true as const } : {}),
      ...(view.accounts && typeof view.accounts === 'object' ? { accounts: view.accounts } : {}),
    };
    return [parsed];
  });
}

function expandAllowedWireModelsForTarget(
  provider: ProviderView | undefined,
  pluginEngine: PluginEngineView | undefined,
  openModelKeys: readonly string[],
  openWireModels?: Partial<Record<MekaHubAgent, readonly string[]>>,
): string[] | null {
  if (provider) {
    return expandOpenWireModelsForProvider(provider, openModelKeys, openWireModels);
  }
  if (pluginEngine) {
    return expandOpenWireModelsForPluginEngine(pluginEngine, openModelKeys, openWireModels);
  }
  return null;
}

function mapCachedPsbSourceToProviderItem(
  source: PsbHubMySourcesResponse['sources'][number],
  unshareableReason: string,
): MekaProviderHubPluginProviderItem {
  return {
    localProviderId: source.localProviderId,
    providerName: source.providerName,
    providerKind: source.providerKind,
    shareable: false,
    unshareableReason,
    warning: null,
    shareEnabled: source.shareEnabled,
    sourceId: source.sourceId,
    adminStatus: source.adminStatus ?? 'open',
    cindyShareId: source.cindyShareId,
    modelCount: source.models.length,
    syncedMemberCount: source.syncedMemberCount,
    memberCount: source.memberCount,
    quotaSummary: source.quotaSummary ?? null,
    models: source.models.map((model) => ({
      modelKey: model.modelKey,
      displayName: model.displayName,
      agents: MEKA_HUB_AGENTS.filter((agent) => Boolean(model.agents[agent])),
    })),
  };
}

function compareRemoteDeviceItems(
  a: MekaProviderHubPluginDeviceItem,
  b: MekaProviderHubPluginDeviceItem,
): number {
  const aHasShareable = a.providers.some((provider) => provider.shareable) ? 1 : 0;
  const bHasShareable = b.providers.some((provider) => provider.shareable) ? 1 : 0;
  if (bHasShareable !== aHasShareable) return bHasShareable - aHasShareable;
  if (b.online !== a.online) return Number(b.online) - Number(a.online);
  const byName = a.deviceName.localeCompare(b.deviceName);
  return byName !== 0 ? byName : a.deviceId.localeCompare(b.deviceId);
}

const REMOTE_DEVICE_PROBE_TIMEOUT_MS = 6_000;
export const REMOTE_QUOTA_READ_TIMEOUT_MS = 20_000;

function withProbeTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (timer) clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createSharerReconciler(deps: SharerReconcilerDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const runManagement = deps.invokeManagement ?? invokeProviderManagement;
  const probeTimeoutMs = deps.remoteProbeTimeoutMs ?? REMOTE_DEVICE_PROBE_TIMEOUT_MS;
  const quotaReadTimeoutMs = deps.remoteQuotaReadTimeoutMs ?? REMOTE_QUOTA_READ_TIMEOUT_MS;
  const quotaReportThrottleMs = deps.quotaReportThrottleMs ?? DEFAULT_QUOTA_REPORT_THROTTLE_MS;

  let sessionGeneration = 0;
  let syncing = false;
  let activeSyncPromise: Promise<MekaProviderHubDevicesAndProvidersData> | null = null;
  let resyncRequested = false;
  let lastSyncAt: number | null = null;
  let lastSyncAttemptAt: number | null = null;
  let lastSyncFinishedAt: number | null = null;
  let lastSyncError: string | null = null;
  let cachedMySources: PsbHubMySourcesResponse['sources'] = [];
  let lastQuotaReportAt: number | null = null;
  let lastQuotaReportedEnabled: boolean | null = null;
  let quotaForceReportNext = false;
  const syncedQuotaVisibilityByKey = new Map<string, boolean>();
  const reportedQuotaHistory = new Set<string>();
  const stateListeners = new Set<(state: MekaProviderHubSharerStateSnapshot) => void>();

  function isCurrentGen(gen: number): boolean {
    return gen === sessionGeneration;
  }

  function readShareQuotaEnabled(state: MekaProviderHubPersistedState | null | undefined): boolean {
    return state?.shareQuotaEnabled !== false;
  }

  function readSharerStateSnapshot(): MekaProviderHubSharerStateSnapshot {
    const state = deps.statePort.read();
    return {
      hubEnabled: state?.hubEnabled === true,
      shareQuotaEnabled: readShareQuotaEnabled(state),
      syncing,
      lastSyncAt,
      lastSyncError,
    };
  }

  async function syncQuotaVisibilityForSource(
    hostDeviceId: string,
    localProviderId: string,
    isLocal: boolean,
    quotaEnabled: boolean,
    options?: { force?: boolean; gen?: number },
  ): Promise<void> {
    const gen = options?.gen;
    if (gen !== undefined && !isCurrentGen(gen)) return;
    const key = sourceSelectionKey(hostDeviceId, localProviderId);
    if (!options?.force && syncedQuotaVisibilityByKey.get(key) === quotaEnabled) {
      return;
    }
    try {
      if (isLocal) {
        if (!deps.localShare.setQuotaVisibility) return;
        await deps.localShare.setQuotaVisibility(localProviderId, quotaEnabled);
      } else {
        await withProbeTimeout(
          runManagement(
            deps.remoteInvoke,
            hostDeviceId,
            {
              action: 'manage-share',
              command: {
                action: 'set-visibility',
                providerId: localProviderId,
                visibility: { quota: quotaEnabled },
              },
            },
            deps.remoteInvoke,
          ),
          probeTimeoutMs,
          '远端设备配额可见性设置超时',
        );
      }
      if (gen === undefined || isCurrentGen(gen)) {
        syncedQuotaVisibilityByKey.set(key, quotaEnabled);
      }
    } catch (error) {
      if (gen !== undefined && !isCurrentGen(gen)) return;
      deps.warn?.('Failed to sync provider share quota visibility', {
        hostDeviceId,
        localProviderId,
        isLocal,
        quotaEnabled,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function readTargetQuotaAccounts(
    hostDeviceId: string,
    localProviderId: string,
    isLocal: boolean,
  ): Promise<readonly ProviderShareQuotaAccount[]> {
    try {
      if (isLocal) {
        if (!deps.readLocalProviderQuota) return [];
        const raw = await deps.readLocalProviderQuota(localProviderId);
        return extractAccountsFromQuotaResult(raw);
      }
      if (deps.readRemoteProviderQuota) {
        const raw = await deps.readRemoteProviderQuota(hostDeviceId, localProviderId);
        return extractAccountsFromQuotaResult(raw);
      }
      const raw = await withProbeTimeout(
        runManagement(
          deps.remoteInvoke,
          hostDeviceId,
          {
            action: 'manage-share',
            command: {
              action: 'quota-account',
              providerId: localProviderId,
            },
          },
          deps.remoteInvoke,
        ),
        quotaReadTimeoutMs,
        '远端设备配额读取超时',
      ) as ProviderShareQuotaAccountResult | null;
      return extractAccountsFromQuotaResult(raw);
    } catch (error) {
      deps.warn?.('Failed to read provider share quota for Meka Provider Hub', {
        hostDeviceId,
        localProviderId,
        isLocal,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  interface QuotaReportTarget {
    hostDeviceId: string;
    localProviderId: string;
    isLocal: boolean;
    online: boolean;
    hasCachedQuota: boolean;
  }

  async function collectAndReportQuota(
    targets: readonly QuotaReportTarget[],
    shareQuotaEnabled: boolean,
    options?: { force?: boolean; gen?: number },
  ): Promise<void> {
    const gen = options?.gen;
    if (gen !== undefined && !isCurrentGen(gen)) return;
    if (targets.length === 0) return;
    const currentNow = now();
    const force = options?.force === true || quotaForceReportNext;
    if (
      !force
      && lastQuotaReportAt !== null
      && lastQuotaReportedEnabled === shareQuotaEnabled
      && currentNow - lastQuotaReportAt < quotaReportThrottleMs
    ) {
      return;
    }
    quotaForceReportNext = false;
    const items: PsbHubSharerQuotaReportItem[] = [];
    if (!shareQuotaEnabled) {
      for (const target of targets) {
        if (gen !== undefined && !isCurrentGen(gen)) return;
        const key = sourceSelectionKey(target.hostDeviceId, target.localProviderId);
        reportedQuotaHistory.delete(key);
        items.push({
          hostDeviceId: target.hostDeviceId,
          localProviderId: target.localProviderId,
          quotaSummary: {
            state: 'disabled',
            updatedAt: currentNow,
            windows: [],
          },
        });
      }
    } else {
      for (const target of targets) {
        if (gen !== undefined && !isCurrentGen(gen)) return;
        const key = sourceSelectionKey(target.hostDeviceId, target.localProviderId);
        if (!target.online) {
          if (!reportedQuotaHistory.has(key) && !target.hasCachedQuota) {
            items.push({
              hostDeviceId: target.hostDeviceId,
              localProviderId: target.localProviderId,
              quotaSummary: {
                state: 'unavailable',
                updatedAt: currentNow,
                windows: [],
              },
            });
          }
          continue;
        }
        const accounts = await readTargetQuotaAccounts(
          target.hostDeviceId,
          target.localProviderId,
          target.isLocal,
        );
        if (gen !== undefined && !isCurrentGen(gen)) return;
        const summary = summarizeProviderShareQuota(accounts, currentNow);
        if (summary.state === 'available') {
          reportedQuotaHistory.add(key);
          items.push({
            hostDeviceId: target.hostDeviceId,
            localProviderId: target.localProviderId,
            quotaSummary: summary,
          });
        } else if (!reportedQuotaHistory.has(key) && !target.hasCachedQuota) {
          items.push({
            hostDeviceId: target.hostDeviceId,
            localProviderId: target.localProviderId,
            quotaSummary: summary,
          });
        }
      }
    }
    if (gen !== undefined && !isCurrentGen(gen)) return;
    lastQuotaReportAt = currentNow;
    lastQuotaReportedEnabled = shareQuotaEnabled;
    if (items.length === 0) return;
    try {
      await deps.psb.reportSharerQuota(items);
    } catch (error) {
      if (gen !== undefined && !isCurrentGen(gen)) return;
      deps.warn?.('Failed to report sanitized quota to PSB', {
        count: items.length,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function emitStateChanged(expectedGen?: number): void {
    if (expectedGen !== undefined && expectedGen !== sessionGeneration) return;
    const snapshot = readSharerStateSnapshot();
    for (const listener of stateListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        deps.warn?.('Meka Provider Hub sharer state listener failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  function onStateChanged(
    listener: (state: MekaProviderHubSharerStateSnapshot) => void,
  ): () => void {
    stateListeners.add(listener);
    return () => {
      stateListeners.delete(listener);
    };
  }

  async function fetchRemoteDeviceProviders(deviceId: string): Promise<{
    providers: ProviderView[];
    remoteControlReady: boolean;
    reason: string | null;
  }> {
    try {
      const response = await withProbeTimeout(
        deps.remoteInvoke(
          deviceId,
          'maker:provider:list',
          [{ capabilities: [CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2] }],
        ),
        probeTimeoutMs,
        '远端设备响应超时',
      );
      if (!response.ok) {
        return {
          providers: [],
          remoteControlReady: false,
          reason: response.error?.message ?? '无法读取远端设备供应商列表',
        };
      }
      const providers = parseDeviceProviderViews(response.result);
      return { providers, remoteControlReady: true, reason: null };
    } catch (error) {
      return {
        providers: [],
        remoteControlReady: false,
        reason: error instanceof Error ? error.message : '远端设备供应商列表不可用',
      };
    }
  }

  async function fetchRemoteDevicePluginEngines(deviceId: string): Promise<PluginEngineView[]> {
    try {
      const response = await withProbeTimeout(
        deps.remoteInvoke(
          deviceId,
          PLUGIN_ENGINES_INVOKE.LIST,
          [{ includeIcons: false }],
        ),
        probeTimeoutMs,
        '远端设备响应超时',
      );
      if (!response.ok) return [];
      return parseRemotePluginEngineViews(response.result);
    } catch {
      return [];
    }
  }

  async function fetchRemoteOwnedSharesWithStatus(deviceId: string): Promise<{
    shares: ProviderShareOwned[] | null;
    timedOut: boolean;
    reason: string | null;
  }> {
    try {
      const result = await withProbeTimeout(
        runManagement(
          deps.remoteInvoke,
          deviceId,
          { action: 'manage-share', command: { action: 'owned', range: '7d' } },
          deps.remoteInvoke,
        ),
        probeTimeoutMs,
        '远端设备响应超时',
      ) as { ready?: boolean; shares?: ProviderShareOwned[] } | null;
      if (!result || !Array.isArray(result.shares)) {
        return { shares: null, timedOut: false, reason: '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试' };
      }
      return { shares: result.shares, timedOut: false, reason: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '');
      const timedOut = message.includes('响应超时');
      return {
        shares: null,
        timedOut,
        reason: timedOut
          ? '远端设备响应超时，请稍后重试或检查该设备连接'
          : '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试',
      };
    }
  }

  async function fetchRemoteOwnedShares(deviceId: string): Promise<ProviderShareOwned[] | null> {
    const result = await fetchRemoteOwnedSharesWithStatus(deviceId);
    return result.shares;
  }

  async function readRemoteModelAccess(
    deviceId: string,
    providerId: string,
    memberId?: string,
  ): Promise<{ models: RemoteModelSelection; providerModels: RemoteModelSelection } | null> {
    try {
      const result = await runManagement(
        deps.remoteInvoke,
        deviceId,
        {
          action: 'manage-share',
          command: {
            action: 'get-model-access',
            providerId,
            ...(memberId ? { memberId } : {}),
          },
        },
        deps.remoteInvoke,
      ) as { models?: RemoteModelSelection; providerModels?: RemoteModelSelection } | null;
      if (!result || typeof result !== 'object') return null;
      return {
        models: result.models === null || Array.isArray(result.models) ? result.models : null,
        providerModels: result.providerModels === null || Array.isArray(result.providerModels) ? result.providerModels : null,
      };
    } catch {
      return null;
    }
  }

  async function setRemoteModelAccess(
    deviceId: string,
    providerId: string,
    models: RemoteModelSelection,
    memberId?: string,
  ): Promise<void> {
    await runManagement(
      deps.remoteInvoke,
      deviceId,
      {
        action: 'manage-share',
        command: {
          action: 'set-model-access',
          providerId,
          models,
          ...(memberId ? { memberId } : {}),
        },
      },
      deps.remoteInvoke,
    );
  }

  async function tightenRemoteProviderLevelIfSafe(
    deviceId: string,
    providerId: string,
    remoteShare: ProviderShareOwned | undefined,
    psbMemberIds: ReadonlySet<string>,
    allowedPsbWireModels: readonly string[],
    tightenedSources?: Set<string>,
  ): Promise<void> {
    const key = sourceSelectionKey(deviceId, providerId);
    if (tightenedSources?.has(key)) return;
    tightenedSources?.add(key);
    const manualMembers = (remoteShare?.members ?? []).filter(
      (member) => member.status === 'active' && !psbMemberIds.has(member.memberId),
    );
    const union = new Set<string>(allowedPsbWireModels);
    for (const manual of manualMembers) {
      const access = await readRemoteModelAccess(deviceId, providerId, manual.memberId);
      if (!access || access.models === null) {
        deps.warn?.('Skipping remote provider-level model tightening because a manual friend has unrestricted model access', {
          deviceId,
          providerId,
        });
        return;
      }
      for (const modelId of access.models) union.add(modelId);
    }
    await setRemoteModelAccess(deviceId, providerId, [...union].sort());
  }

  function hasUnknownActiveMemberOnShare(
    share: ProviderShareOwned,
    currentState: MekaProviderHubPersistedState,
    manualSet: ReadonlySet<string>,
  ): boolean {
    for (const member of share.members) {
      if (member.status !== 'active') continue;
      const genKey = memberGenerationKey(share.shareId, member.memberId, member.joinedAt);
      if (manualSet.has(genKey)) continue;
      if (Object.hasOwn(currentState.psbMemberPolicies, genKey)) continue;
      return true;
    }
    return false;
  }

  async function cleanupExpiredInvites(
    state: MekaProviderHubPersistedState,
    activeJobIdsFromPsb: ReadonlySet<string>,
    reports: PsbHubReconcileReportItem[],
    remoteOwnedByDevice: Map<string, ProviderShareOwned[]>,
    gen: number,
  ): Promise<void> {
    if (!isCurrentGen(gen)) return;
    const currentNow = now();
    const localDevice = deps.getLocalDevice();
    if (!localDevice) return;
    const candidates = Object.values(state.pendingInvites).filter(
      (invite) =>
        invite.state === 'link_used_unclaimed'
        || invite.expiresAt <= currentNow
        || !activeJobIdsFromPsb.has(invite.jobId),
    );
    if (candidates.length === 0) return;

    const localOwnedShares = deps.localShare.getOwnedSnapshot();
    const manualSet = new Set(state.manualMemberGenerations);
    const removeJobIds: string[] = [];
    const markUsedJobIds: string[] = [];
    const psbRevokeQueue: Array<{ jobId: string; reason: string }> = [];

    for (const invite of candidates) {
      if (!isCurrentGen(gen)) return;
      if (invite.state !== 'active') continue;
      const isLocalTarget = invite.hostDeviceId === localDevice.deviceId;
      const knownShare = isLocalTarget
        ? localOwnedShares.find((item) => item.shareId === invite.shareId)
        : remoteOwnedByDevice.get(invite.hostDeviceId)?.find((item) => item.shareId === invite.shareId);
      const linkMissingFromShare =
        Boolean(knownShare)
        && Array.isArray(knownShare!.links)
        && !knownShare!.links.some((link) => link.linkId === invite.linkId);
      if (linkMissingFromShare && !hasUnknownActiveMemberOnShare(knownShare!, state, manualSet)) {
        removeJobIds.push(invite.jobId);
        if (activeJobIdsFromPsb.has(invite.jobId)) {
          psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired_or_missing' });
        }
        continue;
      }
      try {
        if (isLocalTarget) {
          await deps.localShare.revokeLink(invite.linkId);
        } else {
          await runManagement(
            deps.remoteInvoke,
            invite.hostDeviceId,
            { action: 'manage-share', command: { action: 'revoke-link', linkId: invite.linkId } },
            deps.remoteInvoke,
          );
        }
        if (!isCurrentGen(gen)) return;
        removeJobIds.push(invite.jobId);
        psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired_or_cancelled' });
      } catch (error) {
        if (!isCurrentGen(gen)) return;
        if (isLinkExpiredError(error)) {
          removeJobIds.push(invite.jobId);
          psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired' });
        } else if (isLinkUsedError(error)) {
          markUsedJobIds.push(invite.jobId);
        } else if (
          isIgnorableRevokeError(error)
          || invite.expiresAt <= currentNow - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS
        ) {
          removeJobIds.push(invite.jobId);
          if (activeJobIdsFromPsb.has(invite.jobId)) {
            psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired_or_not_found' });
          }
        }
      }
    }

    if (!isCurrentGen(gen)) return;
    if (removeJobIds.length > 0 || markUsedJobIds.length > 0) {
      await deps.fence.applyInviteCleanupBatch({ removeJobIds, markUsedJobIds });
    }
    for (const item of psbRevokeQueue) {
      if (!isCurrentGen(gen)) return;
      await deps.psb.revokePairingJob(item.jobId, item.reason).catch(() => undefined);
    }

    if (!isCurrentGen(gen)) return;
    const freshState = deps.statePort.read();
    if (!freshState) return;
    const unclaimedClearedJobIds: string[] = [];
    for (const invite of candidates) {
      if (!isCurrentGen(gen)) return;
      const updatedInvite = freshState.pendingInvites[invite.jobId];
      if (!updatedInvite || updatedInvite.state !== 'link_used_unclaimed') continue;

      if (activeJobIdsFromPsb.has(invite.jobId) && invite.expiresAt > currentNow) {
        continue;
      }

      const isLocalTarget = invite.hostDeviceId === localDevice.deviceId;
      let share: ProviderShareOwned | undefined;
      if (isLocalTarget) {
        await deps.localShare.refreshHost('psb-used-cleanup');
        if (!isCurrentGen(gen)) return;
        share = deps.localShare.getOwnedSnapshot().find((item) => item.shareId === invite.shareId);
      } else {
        const refreshed = await fetchRemoteOwnedShares(invite.hostDeviceId);
        if (!isCurrentGen(gen)) return;
        if (!refreshed) continue;
        remoteOwnedByDevice.set(invite.hostDeviceId, refreshed);
        share = refreshed.find((item) => item.shareId === invite.shareId);
      }
      const plan = deps.fence.planUsedInviteCleanup(invite.shareId, share);
      if (plan.action === 'clear') {
        unclaimedClearedJobIds.push(invite.jobId);
        await deps.psb.revokePairingJob(invite.jobId, 'used_cleanup_cleared').catch(() => undefined);
      } else if (plan.action === 'remove_single') {
        if (isLocalTarget) {
          await deps.localShare.setModelAccess(invite.localProviderId, [], plan.member.memberId);
          if (!isCurrentGen(gen)) return;
          await deps.localShare.setMember(plan.member.memberId, 'remove');
        } else {
          await setRemoteModelAccess(invite.hostDeviceId, invite.localProviderId, [], plan.member.memberId);
          if (!isCurrentGen(gen)) return;
          await runManagement(
            deps.remoteInvoke,
            invite.hostDeviceId,
            { action: 'manage-share', command: { action: 'set-member', memberId: plan.member.memberId, status: 'remove' } },
            deps.remoteInvoke,
          );
        }
        if (!isCurrentGen(gen)) return;
        unclaimedClearedJobIds.push(invite.jobId);
        await deps.psb.revokePairingJob(invite.jobId, 'used_unclaimed_removed').catch(() => undefined);
      } else {
        for (const unknown of plan.members) {
          if (!isCurrentGen(gen)) return;
          if (isLocalTarget) {
            await deps.localShare.setModelAccess(invite.localProviderId, [], unknown.memberId);
          } else {
            await setRemoteModelAccess(invite.hostDeviceId, invite.localProviderId, [], unknown.memberId);
          }
        }
        if (!isCurrentGen(gen)) return;
        const alreadyReconciledHealthy =
          reports.some(
            (report) =>
              report.sourceId === invite.sourceId
              && report.personId === invite.targetPersonId
              && (report.state === 'synced' || report.state === 'paused'),
          )
          || Object.values(freshState.psbMemberPolicies).some(
            (policy) =>
              policy.shareId === invite.shareId
              && policy.personId === invite.targetPersonId
              && policy.ready === true,
          );
        if (!alreadyReconciledHealthy) {
          reports.push({
            sourceId: invite.sourceId,
            personId: invite.targetPersonId,
            cindyShareId: invite.shareId,
            state: 'manual_conflict',
            syncedModels: [],
            lastError: truncateLastError('ambiguous_unknown_members'),
          });
        }
      }
    }
    if (!isCurrentGen(gen)) return;
    if (unclaimedClearedJobIds.length > 0) {
      await deps.fence.applyInviteCleanupBatch({ removeJobIds: unclaimedClearedJobIds });
    }
  }

  async function processLocalPendingInvite(
    job: PsbHubPendingInviteJob,
    state: MekaProviderHubPersistedState,
    gen: number,
  ): Promise<void> {
    if (!isCurrentGen(gen) || Object.hasOwn(state.pendingInvites, job.jobId)) return;
    const beforeShares = deps.localShare.getOwnedSnapshot();
    const created = await deps.localShare.createSilentLink(job.localProviderId);
    if (!isCurrentGen(gen)) {
      await deps.localShare.revokeLink(created.linkId).catch(() => undefined);
      return;
    }
    await deps.localShare.refreshHost('psb-invite');
    if (!isCurrentGen(gen)) {
      await deps.localShare.revokeLink(created.linkId).catch(() => undefined);
      return;
    }
    const afterShares = deps.localShare.getOwnedSnapshot();
    const share = afterShares.find((item) => item.providerId === job.localProviderId);
    const shareId = share?.shareId ?? beforeShares.find((item) => item.providerId === job.localProviderId)?.shareId;
    if (!shareId) {
      await deps.localShare.revokeLink(created.linkId).catch(() => undefined);
      return;
    }
    const expiresAt = Math.min(job.expiresAt, Date.parse(created.expiresAt) || job.expiresAt);
    let recordedInFence = false;
    try {
      if (!isCurrentGen(gen)) {
        await deps.localShare.revokeLink(created.linkId).catch(() => undefined);
        return;
      }
      await deps.fence.recordInviteIssued(
        {
          jobId: job.jobId,
          sourceId: job.sourceId,
          hostDeviceId: job.hostDeviceId,
          localProviderId: job.localProviderId,
          shareId,
          linkId: created.linkId,
          targetPersonId: job.targetPersonId,
          expiresAt,
          createdAt: now(),
        },
        share?.members ?? [],
      );
      recordedInFence = true;
      if (!isCurrentGen(gen)) return;
      await deps.psb.submitPairingInvite(job.jobId, {
        linkId: created.linkId,
        inviteUrl: created.link,
        cindyShareId: shareId,
        expiresAt,
      });
    } catch (error) {
      const stateWriteFailed = !recordedInFence;
      try {
        await deps.localShare.revokeLink(created.linkId);
        if (recordedInFence && isCurrentGen(gen)) {
          await deps.fence.handleInviteRevokeResult(job.jobId, 'withdrawn').catch(() => undefined);
        }
      } catch (revokeError) {
        if (recordedInFence && isCurrentGen(gen)) {
          if (isLinkExpiredError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'expired').catch(() => undefined);
          } else if (isLinkUsedError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'used').catch(() => undefined);
          }
        }
      }
      throw stateWriteFailed ? markCircuitBreakError(error) : error;
    }
  }

  async function processRemotePendingInvite(
    job: PsbHubPendingInviteJob,
    state: MekaProviderHubPersistedState,
    remoteProvidersByDevice: ReadonlyMap<string, readonly ProviderView[]>,
    remotePluginEnginesByDevice: ReadonlyMap<string, readonly PluginEngineView[]>,
    remoteOwnedByDevice: Map<string, ProviderShareOwned[]>,
    desiredForSource: readonly PsbHubDesiredMembership[],
    tightenedSources: Set<string> | undefined,
    gen: number,
  ): Promise<void> {
    if (!isCurrentGen(gen) || Object.hasOwn(state.pendingInvites, job.jobId)) return;
    const provider = remoteProvidersByDevice.get(job.hostDeviceId)?.find((item) => item.id === job.localProviderId);
    const pluginEngine = remotePluginEnginesByDevice
      .get(job.hostDeviceId)
      ?.find((item) => item.providerId === job.localProviderId);
    const ownedShares = remoteOwnedByDevice.get(job.hostDeviceId) ?? (await fetchRemoteOwnedShares(job.hostDeviceId)) ?? [];
    if (!isCurrentGen(gen)) return;
    const existingShare = ownedShares.find((item) => item.providerId === job.localProviderId);
    if (provider || pluginEngine) {
      const psbMemberIds = new Set(
        desiredForSource.map((item) => item.cindyMemberId).filter((id): id is string => Boolean(id)),
      );
      const allowedUnion = new Set<string>();
      for (const desired of desiredForSource) {
        if (desired.desiredAction === 'keep' || desired.desiredAction === 'need_invite') {
          for (const modelId of expandAllowedWireModelsForTarget(provider, pluginEngine, desired.openModelKeys, desired.openWireModels) ?? []) {
            allowedUnion.add(modelId);
          }
        }
      }
      await tightenRemoteProviderLevelIfSafe(
        job.hostDeviceId,
        job.localProviderId,
        existingShare,
        psbMemberIds,
        [...allowedUnion],
        tightenedSources,
      );
      if (!isCurrentGen(gen)) return;
    }

    const created = await runManagement(
      deps.remoteInvoke,
      job.hostDeviceId,
      { action: 'manage-share', command: { action: 'create-link', providerId: job.localProviderId } },
      deps.remoteInvoke,
      { silentCreateLink: true },
    ) as { link: string; linkId: string; expiresAt: string };
    if (!isCurrentGen(gen)) {
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }

    const refreshedShares = (await fetchRemoteOwnedShares(job.hostDeviceId)) ?? ownedShares;
    if (!isCurrentGen(gen)) {
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }
    remoteOwnedByDevice.set(job.hostDeviceId, refreshedShares);
    const share = refreshedShares.find((item) => item.providerId === job.localProviderId);
    const shareId = share?.shareId ?? existingShare?.shareId ?? '';
    if (!shareId) {
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }
    const expiresAt = Math.min(job.expiresAt, Date.parse(created.expiresAt) || job.expiresAt);
    let recordedInFence = false;
    try {
      if (!isCurrentGen(gen)) {
        await runManagement(
          deps.remoteInvoke,
          job.hostDeviceId,
          { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
          deps.remoteInvoke,
        ).catch(() => undefined);
        return;
      }
      await deps.fence.recordInviteIssued(
        {
          jobId: job.jobId,
          sourceId: job.sourceId,
          hostDeviceId: job.hostDeviceId,
          localProviderId: job.localProviderId,
          shareId,
          linkId: created.linkId,
          targetPersonId: job.targetPersonId,
          expiresAt,
          createdAt: now(),
        },
        share?.members ?? [],
      );
      recordedInFence = true;
      if (!isCurrentGen(gen)) return;
      await deps.psb.submitPairingInvite(job.jobId, {
        linkId: created.linkId,
        inviteUrl: created.link,
        cindyShareId: shareId,
        expiresAt,
      });
    } catch (error) {
      const stateWriteFailed = !recordedInFence;
      try {
        await runManagement(
          deps.remoteInvoke,
          job.hostDeviceId,
          { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
          deps.remoteInvoke,
        );
        if (recordedInFence && isCurrentGen(gen)) {
          await deps.fence.handleInviteRevokeResult(job.jobId, 'withdrawn').catch(() => undefined);
        }
      } catch (revokeError) {
        if (recordedInFence && isCurrentGen(gen)) {
          if (isLinkExpiredError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'expired').catch(() => undefined);
          } else if (isLinkUsedError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'used').catch(() => undefined);
          } else {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'error').catch(() => undefined);
          }
        }
      }
      throw stateWriteFailed ? markCircuitBreakError(error) : error;
    }
  }

  async function revokeUnusedPendingInvitesForMember(input: {
    share: ProviderShareOwned;
    member: ProviderShareOwned['members'][number];
    personId: number;
    isLocalTarget: boolean;
    hostDeviceId: string;
    gen: number;
  }): Promise<Set<string>> {
    const preserveJobIds = new Set<string>();
    if (!isCurrentGen(input.gen)) return preserveJobIds;
    const currentState = deps.statePort.read();
    if (!currentState) return preserveJobIds;
    const genKey = memberGenerationKey(input.share.shareId, input.member.memberId, input.member.joinedAt);
    const manualSet = new Set(currentState.manualMemberGenerations);
    const isPreExistingMember =
      manualSet.has(genKey) || Object.hasOwn(currentState.psbMemberPolicies, genKey);
    const matchingInvites = Object.values(currentState.pendingInvites).filter(
      (invite) => invite.shareId === input.share.shareId && invite.targetPersonId === input.personId,
    );
    for (const invite of matchingInvites) {
      if (!isCurrentGen(input.gen)) return preserveJobIds;
      if (invite.state === 'link_used_unclaimed') {
        if (isPreExistingMember) {
          preserveJobIds.add(invite.jobId);
        }
        continue;
      }
      if (invite.state !== 'active') continue;
      if (
        Array.isArray(input.share.links)
        && !input.share.links.some((link) => link.linkId === invite.linkId)
      ) {
        if (isPreExistingMember && hasUnknownActiveMemberOnShare(input.share, currentState, manualSet)) {
          await deps.fence.handleInviteRevokeResult(invite.jobId, 'used');
          preserveJobIds.add(invite.jobId);
        }
        continue;
      }
      try {
        if (input.isLocalTarget) {
          await deps.localShare.revokeLink(invite.linkId);
        } else {
          await runManagement(
            deps.remoteInvoke,
            input.hostDeviceId,
            { action: 'manage-share', command: { action: 'revoke-link', linkId: invite.linkId } },
            deps.remoteInvoke,
          );
        }
      } catch (error) {
        if (!isCurrentGen(input.gen)) return preserveJobIds;
        if (isLinkUsedError(error)) {
          if (isPreExistingMember) {
            await deps.fence.handleInviteRevokeResult(invite.jobId, 'used');
            preserveJobIds.add(invite.jobId);
          }
        } else if (!isLinkExpiredError(error) && !isIgnorableRevokeError(error)) {
          preserveJobIds.add(invite.jobId);
        }
      }
    }
    return preserveJobIds;
  }

  async function reconcileLocalDesiredMembership(
    desired: PsbHubDesiredMembership,
    localProviders: readonly ProviderView[],
    localPluginEngines: readonly PluginEngineView[],
    gen: number,
  ): Promise<PsbHubReconcileReportItem | null> {
    if (!desired.cindyMemberId) return null;
    const provider = localProviders.find((item) => item.id === desired.localProviderId);
    const pluginEngine = localPluginEngines.find((item) => item.providerId === desired.localProviderId);
    if (desired.desiredAction === 'keep') {
      await deps.localShare.refreshHost('psb-join');
      const shares = deps.localShare.getOwnedSnapshot();
      const share = shares.find(
        (item) =>
          (desired.cindyShareId ? item.shareId === desired.cindyShareId : item.providerId === desired.localProviderId),
      );
      const member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (!share || !member || (member.status as string) === 'removed') {
        return {
          sourceId: desired.sourceId,
          personId: desired.personId,
          cindyShareId: share?.shareId ?? desired.cindyShareId,
          cindyMemberId: desired.cindyMemberId,
          state: 'removed',
          syncedModels: [],
          lastError: 'member_not_found',
        };
      }
      const expanded = expandAllowedWireModelsForTarget(
        provider,
        pluginEngine,
        desired.openModelKeys,
        desired.openWireModels,
      );
      if (expanded === null) {
        deps.warn?.('Skipped local membership reconcile because target provider/engine snapshot is unavailable', {
          sourceId: desired.sourceId,
          localProviderId: desired.localProviderId,
          personId: desired.personId,
        });
        return null;
      }
      await deps.localShare.setModelAccess(desired.localProviderId, expanded, member.memberId);
      if (member.status === 'paused') {
        await deps.localShare.setMember(member.memberId, 'resume');
      }
      const preserveJobIds = await revokeUnusedPendingInvitesForMember({
        share,
        member,
        personId: desired.personId,
        isLocalTarget: true,
        hostDeviceId: desired.hostDeviceId,
        gen,
      });
      if (!isCurrentGen(gen)) return null;
      await deps.fence.markPsbMemberConfigured({
        shareId: share.shareId,
        memberId: member.memberId,
        joinedAt: member.joinedAt,
        sourceId: desired.sourceId,
        personId: desired.personId,
        openModelKeys: desired.openModelKeys,
        syncedWireModels: expanded,
        preserveJobIds,
        now: now(),
      });
      deps.localShare.notifyMemberReady(desired.localProviderId);
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share.shareId,
        cindyMemberId: member.memberId,
        memberJoinedAt: parseJoinedAtMs(member.joinedAt) ?? desired.memberJoinedAt,
        state: 'synced',
        syncedModels: expanded,
        lastError: null,
      };
    }

    if (desired.desiredAction === 'pause') {
      await deps.localShare.setModelAccess(desired.localProviderId, [], desired.cindyMemberId);
      if (!isCurrentGen(gen)) return null;
      const share = deps.localShare.getOwnedSnapshot().find(
        (item) => desired.cindyShareId ? item.shareId === desired.cindyShareId : item.providerId === desired.localProviderId,
      );
      const member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (share && member) {
        await deps.fence.markPsbMemberNotReady({
          shareId: share.shareId,
          memberId: member.memberId,
          joinedAt: member.joinedAt,
          sourceId: desired.sourceId,
          personId: desired.personId,
          now: now(),
        });
        if (!isCurrentGen(gen)) return null;
        if (member.status === 'active') {
          await deps.localShare.setMember(member.memberId, 'pause');
        }
      }
      if (!isCurrentGen(gen)) return null;
      deps.localShare.notifyMemberReady(desired.localProviderId);
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share?.shareId ?? desired.cindyShareId,
        cindyMemberId: desired.cindyMemberId,
        state: 'paused',
        syncedModels: [],
        lastError: null,
      };
    }

    if (desired.desiredAction === 'remove') {
      await deps.localShare.setModelAccess(desired.localProviderId, [], desired.cindyMemberId);
      if (!isCurrentGen(gen)) return null;
      const share = deps.localShare.getOwnedSnapshot().find(
        (item) => desired.cindyShareId ? item.shareId === desired.cindyShareId : item.providerId === desired.localProviderId,
      );
      const member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (share && member) {
        await deps.fence.markPsbMemberNotReady({
          shareId: share.shareId,
          memberId: member.memberId,
          joinedAt: member.joinedAt,
          sourceId: desired.sourceId,
          personId: desired.personId,
          now: now(),
        });
        if (!isCurrentGen(gen)) return null;
      }
      try {
        await deps.localShare.setMember(desired.cindyMemberId, 'remove');
      } catch (error) {
        const code = readErrorCode(error);
        if (code !== 'NOT_FOUND') throw error;
      }
      if (!isCurrentGen(gen)) return null;
      if (share) {
        await deps.fence.removePsbMemberPolicy(share.shareId, desired.cindyMemberId);
      }
      if (!isCurrentGen(gen)) return null;
      deps.localShare.notifyMemberReady(desired.localProviderId);
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share?.shareId ?? desired.cindyShareId,
        cindyMemberId: desired.cindyMemberId,
        state: 'removed',
        syncedModels: [],
        lastError: null,
      };
    }
    return null;
  }

  async function reconcileRemoteDesiredMembership(
    desired: PsbHubDesiredMembership,
    remoteProvidersByDevice: ReadonlyMap<string, readonly ProviderView[]>,
    remotePluginEnginesByDevice: ReadonlyMap<string, readonly PluginEngineView[]>,
    remoteOwnedByDevice: Map<string, ProviderShareOwned[]>,
    desiredForSource: readonly PsbHubDesiredMembership[],
    tightenedSources: Set<string> | undefined,
    gen: number,
  ): Promise<PsbHubReconcileReportItem | null> {
    if (!desired.cindyMemberId) return null;
    const provider = remoteProvidersByDevice.get(desired.hostDeviceId)?.find((item) => item.id === desired.localProviderId);
    const pluginEngine = remotePluginEnginesByDevice
      .get(desired.hostDeviceId)
      ?.find((item) => item.providerId === desired.localProviderId);
    let ownedShares: ProviderShareOwned[] | null =
      remoteOwnedByDevice.get(desired.hostDeviceId) ?? (await fetchRemoteOwnedShares(desired.hostDeviceId));
    if (ownedShares !== null) {
      remoteOwnedByDevice.set(desired.hostDeviceId, ownedShares);
    }
    let share = ownedShares?.find(
      (item) => desired.cindyShareId ? item.shareId === desired.cindyShareId : item.providerId === desired.localProviderId,
    );

    if (desired.desiredAction === 'keep') {
      if (ownedShares === null) {
        return null;
      }
      let member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (!share || !member) {
        const refreshed = await fetchRemoteOwnedShares(desired.hostDeviceId);
        if (refreshed === null) {
          return null;
        }
        ownedShares = refreshed;
        remoteOwnedByDevice.set(desired.hostDeviceId, refreshed);
        share = ownedShares.find(
          (item) => desired.cindyShareId ? item.shareId === desired.cindyShareId : item.providerId === desired.localProviderId,
        );
        member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      }
      if (!share || !member || (member.status as string) === 'removed') {
        return {
          sourceId: desired.sourceId,
          personId: desired.personId,
          cindyShareId: share?.shareId ?? desired.cindyShareId,
          cindyMemberId: desired.cindyMemberId,
          state: 'removed',
          syncedModels: [],
          lastError: 'member_not_found',
        };
      }
      const expanded = expandAllowedWireModelsForTarget(
        provider,
        pluginEngine,
        desired.openModelKeys,
        desired.openWireModels,
      );
      if (expanded === null) {
        deps.warn?.('Skipped remote membership reconcile because target provider/engine snapshot is unavailable', {
          sourceId: desired.sourceId,
          hostDeviceId: desired.hostDeviceId,
          localProviderId: desired.localProviderId,
          personId: desired.personId,
        });
        return null;
      }
      await setRemoteModelAccess(desired.hostDeviceId, desired.localProviderId, expanded, desired.cindyMemberId);
      if (member.status === 'paused') {
        await runManagement(
          deps.remoteInvoke,
          desired.hostDeviceId,
          { action: 'manage-share', command: { action: 'set-member', memberId: desired.cindyMemberId, status: 'resume' } },
          deps.remoteInvoke,
        );
      }
      if (provider || pluginEngine) {
        const psbMemberIds = new Set(
          desiredForSource.map((item) => item.cindyMemberId).filter((id): id is string => Boolean(id)),
        );
        const allowedUnion = new Set<string>(expanded);
        for (const sibling of desiredForSource) {
          if (sibling.desiredAction === 'keep' || sibling.desiredAction === 'need_invite') {
            for (const modelId of expandAllowedWireModelsForTarget(provider, pluginEngine, sibling.openModelKeys, sibling.openWireModels) ?? []) {
              allowedUnion.add(modelId);
            }
          }
        }
        await tightenRemoteProviderLevelIfSafe(
          desired.hostDeviceId,
          desired.localProviderId,
          share,
          psbMemberIds,
          [...allowedUnion],
          tightenedSources,
        );
      }
      await runManagement(
        deps.remoteInvoke,
        desired.hostDeviceId,
        {
          action: 'manage-share',
          command: { action: 'set-member-note', memberId: desired.cindyMemberId, note: `PSB:${desired.personName}` },
        },
        deps.remoteInvoke,
      ).catch(() => undefined);
      const preserveJobIds = await revokeUnusedPendingInvitesForMember({
        share,
        member,
        personId: desired.personId,
        isLocalTarget: false,
        hostDeviceId: desired.hostDeviceId,
        gen,
      });
      if (!isCurrentGen(gen)) return null;
      await deps.fence.markPsbMemberConfigured({
        shareId: share.shareId,
        memberId: member.memberId,
        joinedAt: member.joinedAt,
        sourceId: desired.sourceId,
        personId: desired.personId,
        openModelKeys: desired.openModelKeys,
        syncedWireModels: expanded,
        preserveJobIds,
        now: now(),
      });
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share.shareId,
        cindyMemberId: desired.cindyMemberId,
        memberJoinedAt: parseJoinedAtMs(member.joinedAt) ?? desired.memberJoinedAt,
        state: 'synced',
        syncedModels: expanded,
        lastError: null,
      };
    }

    if (desired.desiredAction === 'pause') {
      await setRemoteModelAccess(desired.hostDeviceId, desired.localProviderId, [], desired.cindyMemberId);
      await runManagement(
        deps.remoteInvoke,
        desired.hostDeviceId,
        { action: 'manage-share', command: { action: 'set-member', memberId: desired.cindyMemberId, status: 'pause' } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share?.shareId ?? desired.cindyShareId,
        cindyMemberId: desired.cindyMemberId,
        state: 'paused',
        syncedModels: [],
        lastError: null,
      };
    }

    if (desired.desiredAction === 'remove') {
      await setRemoteModelAccess(desired.hostDeviceId, desired.localProviderId, [], desired.cindyMemberId);
      try {
        await runManagement(
          deps.remoteInvoke,
          desired.hostDeviceId,
          { action: 'manage-share', command: { action: 'set-member', memberId: desired.cindyMemberId, status: 'remove' } },
          deps.remoteInvoke,
        );
      } catch (error) {
        const code = readErrorCode(error);
        if (code !== 'NOT_FOUND') throw error;
      }
      if (!isCurrentGen(gen)) return null;
      const shareIdForPolicy = share?.shareId ?? desired.cindyShareId;
      if (shareIdForPolicy) {
        await deps.fence.removePsbMemberPolicy(shareIdForPolicy, desired.cindyMemberId);
      }
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: share?.shareId ?? desired.cindyShareId,
        cindyMemberId: desired.cindyMemberId,
        state: 'removed',
        syncedModels: [],
        lastError: null,
      };
    }
    return null;
  }

  async function buildDevicesAndProviders(options: { refreshMySources?: boolean; gen?: number } = {}): Promise<{
    view: MekaProviderHubDevicesAndProvidersData;
    localProviders: readonly ProviderView[];
    localPluginEngines: readonly PluginEngineView[];
    remoteProvidersByDevice: Map<string, ProviderView[]>;
    remotePluginEnginesByDevice: Map<string, PluginEngineView[]>;
    remoteOwnedByDevice: Map<string, ProviderShareOwned[]>;
  }> {
    const gen = options.gen;
    const state = deps.statePort.read();
    const hubEnabled = state?.hubEnabled === true;
    const localDevice = deps.getLocalDevice();
    const [localProviders, localPluginEngines] = await Promise.all([
      deps.listLocalProviders().catch(() => [] as ProviderView[]),
      Promise.resolve(deps.listLocalPluginEngines?.() ?? []).catch(() => [] as PluginEngineView[]),
    ]);
    const localOwnedShares = deps.localShare.getOwnedSnapshot();
    const remoteDevices = (await deps.listRemoteDevices().catch(() => [] as DeviceLinkDeviceView[]))
      .filter(isDesktopRemoteDevice);

    if (options.refreshMySources && (gen === undefined || isCurrentGen(gen))) {
      try {
        const remote = await deps.psb.getMySources();
        if (gen === undefined || isCurrentGen(gen)) {
          cachedMySources = remote.sources;
        }
      } catch {
      }
    }

    const psbByKey = new Map(
      cachedMySources.map((source) => [sourceSelectionKey(source.hostDeviceId, source.localProviderId), source]),
    );
    const devices: MekaProviderHubPluginDeviceItem[] = [];
    const remoteProvidersByDevice = new Map<string, ProviderView[]>();
    const remotePluginEnginesByDevice = new Map<string, PluginEngineView[]>();
    const remoteOwnedByDevice = new Map<string, ProviderShareOwned[]>();

    if (localDevice) {
      const localOwnedByProvider = new Map(localOwnedShares.map((share) => [share.providerId, share]));
      const items: MekaProviderHubPluginProviderItem[] = [];
      const seenLocalIds = new Set<string>();
      for (const provider of localProviders) {
        const selKey = sourceSelectionKey(localDevice.deviceId, provider.id);
        const psbSource = psbByKey.get(selKey);
        const managed = Boolean(psbSource) || state?.selectedSources[selKey] === true;
        if (!shouldDisplayHubProvider(provider, managed)) continue;
        const isGroup = deps.isLocalProviderGroup?.(provider.id) === true;
        const groupHasThirdPartyShare = isGroup
          ? deps.hasGroupThirdPartyShare?.(provider.id) === true
          : false;
        const eligibility = evaluateProviderShareEligibility(provider, {
          isLocal: true,
          isGroup,
          groupHasThirdPartyShare,
        });
        const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
        const models = extractProviderHubModels(provider);
        const share = localOwnedByProvider.get(provider.id);
        seenLocalIds.add(provider.id);
        items.push({
          localProviderId: provider.id,
          providerName: provider.name,
          providerKind: eligibility.providerKind,
          shareable: eligibility.shareable,
          unshareableReason: eligibility.unshareableReason,
          warning: eligibility.warning,
          shareEnabled,
          sourceId: psbSource?.sourceId ?? null,
          adminStatus: psbSource?.adminStatus ?? null,
          cindyShareId: share?.shareId ?? psbSource?.cindyShareId ?? null,
          modelCount: models.length,
          syncedMemberCount: psbSource?.syncedMemberCount ?? 0,
          memberCount: psbSource?.memberCount ?? 0,
          quotaSummary: psbSource?.quotaSummary ?? null,
          models: models.map((model) => ({
            modelKey: model.modelKey,
            displayName: model.displayName,
            agents: MEKA_HUB_AGENTS.filter((agent) => Boolean(model.agents[agent])),
          })),
        });
      }
      for (const engine of localPluginEngines) {
        if (seenLocalIds.has(engine.providerId)) continue;
        const selKey = sourceSelectionKey(localDevice.deviceId, engine.providerId);
        const psbSource = psbByKey.get(selKey);
        const managed = Boolean(psbSource) || state?.selectedSources[selKey] === true;
        if (!shouldDisplayHubPluginEngine(engine, managed)) continue;
        const eligibility = evaluatePluginEngineShareEligibility(engine, { isLocal: true });
        const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
        const models = extractPluginEngineHubModels(engine);
        const share = localOwnedByProvider.get(engine.providerId);
        seenLocalIds.add(engine.providerId);
        items.push({
          localProviderId: engine.providerId,
          providerName: engine.name,
          providerKind: eligibility.providerKind,
          shareable: eligibility.shareable,
          unshareableReason: eligibility.unshareableReason,
          warning: eligibility.warning,
          shareEnabled,
          sourceId: psbSource?.sourceId ?? null,
          adminStatus: psbSource?.adminStatus ?? null,
          cindyShareId: share?.shareId ?? psbSource?.cindyShareId ?? null,
          modelCount: models.length,
          syncedMemberCount: psbSource?.syncedMemberCount ?? 0,
          memberCount: psbSource?.memberCount ?? 0,
          quotaSummary: psbSource?.quotaSummary ?? null,
          models: models.map((model) => ({
            modelKey: model.modelKey,
            displayName: model.displayName,
            agents: MEKA_HUB_AGENTS.filter((agent) => Boolean(model.agents[agent])),
          })),
        });
      }
      devices.push({
        deviceId: localDevice.deviceId,
        deviceName: localDevice.deviceName,
        isLocal: true,
        isRemoteUpstream: false,
        online: true,
        remoteControlReady: localDevice.remoteControlReady,
        remoteControlReason: localDevice.remoteControlReady ? null : '本机未开启设备互联远程控制',
        providers: items,
      });
    }

    const remoteProbeResults = await Promise.all(
      remoteDevices.map(async (device): Promise<{
        deviceItem: MekaProviderHubPluginDeviceItem | null;
        deviceId: string;
        providers?: ProviderView[];
        pluginEngines?: PluginEngineView[];
        owned?: ProviderShareOwned[] | null;
      }> => {
        const cachedDeviceSources = cachedMySources.filter((source) => source.hostDeviceId === device.deviceId);
        if (!device.online) {
          if (cachedDeviceSources.length === 0) {
            return { deviceItem: null, deviceId: device.deviceId };
          }
          return {
            deviceId: device.deviceId,
            deviceItem: {
              deviceId: device.deviceId,
              deviceName: device.name,
              isLocal: false,
              isRemoteUpstream: true,
              online: false,
              remoteControlReady: false,
              remoteControlReason: '远端设备当前离线',
              providers: cachedDeviceSources.map((source) => mapCachedPsbSourceToProviderItem(source, '远端设备离线')),
            },
          };
        }

        if (!device.remoteControlEnabled) {
          if (cachedDeviceSources.length === 0) {
            return { deviceItem: null, deviceId: device.deviceId };
          }
          return {
            deviceId: device.deviceId,
            deviceItem: {
              deviceId: device.deviceId,
              deviceName: device.name,
              isLocal: false,
              isRemoteUpstream: true,
              online: true,
              remoteControlReady: false,
              remoteControlReason: '该远端设备未开启远程控制',
              providers: cachedDeviceSources.map((source) => mapCachedPsbSourceToProviderItem(source, '该远端设备未开启远程控制')),
            },
          };
        }

        const [providerRead, remotePluginEngines, remoteOwnedResult] = await Promise.all([
          fetchRemoteDeviceProviders(device.deviceId),
          fetchRemoteDevicePluginEngines(device.deviceId),
          fetchRemoteOwnedSharesWithStatus(device.deviceId),
        ]);
        const remoteOwned = remoteOwnedResult.shares;
        const remoteOwnedByProvider = new Map((remoteOwned ?? []).map((share) => [share.providerId, share]));

        let providers: MekaProviderHubPluginProviderItem[] = [];
        const seenRemoteIds = new Set<string>();
        if (providerRead.providers.length > 0 || remotePluginEngines.length > 0) {
          for (const provider of providerRead.providers) {
            const selKey = sourceSelectionKey(device.deviceId, provider.id);
            const psbSource = psbByKey.get(selKey);
            const managed = Boolean(psbSource) || state?.selectedSources[selKey] === true;
            if (!shouldDisplayHubProvider(provider, managed)) continue;
            const isGroup = Boolean((provider as { group?: unknown }).group);
            const eligibility = evaluateProviderShareEligibility(provider, { isLocal: false, isGroup });
            const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
            const models = extractProviderHubModels(provider);
            const share = remoteOwnedByProvider.get(provider.id);
            seenRemoteIds.add(provider.id);
            providers.push({
              localProviderId: provider.id,
              providerName: provider.name,
              providerKind: eligibility.providerKind,
              shareable: eligibility.shareable && remoteOwned !== null,
              unshareableReason: remoteOwned === null
                ? (remoteOwnedResult.reason ?? '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试')
                : eligibility.unshareableReason,
              warning: eligibility.warning,
              shareEnabled,
              sourceId: psbSource?.sourceId ?? null,
              adminStatus: psbSource?.adminStatus ?? null,
              cindyShareId: share?.shareId ?? psbSource?.cindyShareId ?? null,
              modelCount: models.length,
              syncedMemberCount: psbSource?.syncedMemberCount ?? 0,
              memberCount: psbSource?.memberCount ?? 0,
              quotaSummary: psbSource?.quotaSummary ?? null,
              models: models.map((model) => ({
                modelKey: model.modelKey,
                displayName: model.displayName,
                agents: MEKA_HUB_AGENTS.filter((agent) => Boolean(model.agents[agent])),
              })),
            });
          }
          for (const engine of remotePluginEngines) {
            if (seenRemoteIds.has(engine.providerId)) continue;
            const selKey = sourceSelectionKey(device.deviceId, engine.providerId);
            const psbSource = psbByKey.get(selKey);
            const managed = Boolean(psbSource) || state?.selectedSources[selKey] === true;
            if (!shouldDisplayHubPluginEngine(engine, managed)) continue;
            const eligibility = evaluatePluginEngineShareEligibility(engine, { isLocal: false });
            const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
            const models = extractPluginEngineHubModels(engine);
            const share = remoteOwnedByProvider.get(engine.providerId);
            seenRemoteIds.add(engine.providerId);
            providers.push({
              localProviderId: engine.providerId,
              providerName: engine.name,
              providerKind: eligibility.providerKind,
              shareable: eligibility.shareable && remoteOwned !== null,
              unshareableReason: remoteOwned === null
                ? (remoteOwnedResult.reason ?? '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试')
                : eligibility.unshareableReason,
              warning: eligibility.warning,
              shareEnabled,
              sourceId: psbSource?.sourceId ?? null,
              adminStatus: psbSource?.adminStatus ?? null,
              cindyShareId: share?.shareId ?? psbSource?.cindyShareId ?? null,
              modelCount: models.length,
              syncedMemberCount: psbSource?.syncedMemberCount ?? 0,
              memberCount: psbSource?.memberCount ?? 0,
              quotaSummary: psbSource?.quotaSummary ?? null,
              models: models.map((model) => ({
                modelKey: model.modelKey,
                displayName: model.displayName,
                agents: MEKA_HUB_AGENTS.filter((agent) => Boolean(model.agents[agent])),
              })),
            });
          }
        } else if (!providerRead.remoteControlReady && cachedDeviceSources.length > 0) {
          providers = cachedDeviceSources.map((source) =>
            mapCachedPsbSourceToProviderItem(source, providerRead.reason ?? '远端设备暂不可达'),
          );
        }

        if (providers.length === 0) {
          return {
            deviceId: device.deviceId,
            deviceItem: null,
            providers: providerRead.providers,
            pluginEngines: remotePluginEngines,
            owned: remoteOwned,
          };
        }

        return {
          deviceId: device.deviceId,
          deviceItem: {
            deviceId: device.deviceId,
            deviceName: device.name,
            isLocal: false,
            isRemoteUpstream: true,
            online: true,
            remoteControlReady: (providerRead.remoteControlReady || remotePluginEngines.length > 0) && remoteOwned !== null,
            remoteControlReason: providerRead.reason ?? (remoteOwned === null
              ? (remoteOwnedResult.reason ?? '远端设备不支持远程共享管理')
              : null),
            providers,
          },
          providers: providerRead.providers,
          pluginEngines: remotePluginEngines,
          owned: remoteOwned,
        };
      }),
    );

    const visibleRemoteDevices: MekaProviderHubPluginDeviceItem[] = [];
    for (const entry of remoteProbeResults) {
      if (entry.providers) {
        remoteProvidersByDevice.set(entry.deviceId, entry.providers);
      }
      if (entry.pluginEngines) {
        remotePluginEnginesByDevice.set(entry.deviceId, entry.pluginEngines);
      }
      if (entry.owned) {
        remoteOwnedByDevice.set(entry.deviceId, entry.owned);
      }
      if (entry.deviceItem) {
        visibleRemoteDevices.push(entry.deviceItem);
      }
    }
    visibleRemoteDevices.sort(compareRemoteDeviceItems);
    devices.push(...visibleRemoteDevices);

    return {
      view: {
        hubEnabled,
        shareQuotaEnabled: readShareQuotaEnabled(state),
        lastSyncAt,
        lastSyncError,
        devices,
      },
      localProviders,
      localPluginEngines,
      remoteProvidersByDevice,
      remotePluginEnginesByDevice,
      remoteOwnedByDevice,
    };
  }

  function createEmptyDevicesAndProvidersView(): MekaProviderHubDevicesAndProvidersData {
    return {
      hubEnabled: false,
      shareQuotaEnabled: true,
      lastSyncAt: null,
      lastSyncError: null,
      devices: [],
    };
  }

  async function runSingleSyncPass(gen: number): Promise<MekaProviderHubDevicesAndProvidersData> {
    if (!isCurrentGen(gen)) {
      return createEmptyDevicesAndProvidersView();
    }
    const scope = deps.getAuthScope();
    const localDevice = deps.getLocalDevice();
    const state = deps.statePort.read();
    if (!scope || !localDevice || !state) {
      return (await buildDevicesAndProviders({ gen })).view;
    }

    await deps.fence.observeOwnedShares(deps.localShare.getOwnedSnapshot());
    if (!isCurrentGen(gen)) {
      return createEmptyDevicesAndProvidersView();
    }

    const {
      view,
      localProviders,
      localPluginEngines,
      remoteProvidersByDevice,
      remotePluginEnginesByDevice,
      remoteOwnedByDevice,
    } = await buildDevicesAndProviders({ refreshMySources: true, gen });
    if (!isCurrentGen(gen)) return view;

    if (!state.hubEnabled) {
      const reports: PsbHubReconcileReportItem[] = [];
      await cleanupExpiredInvites(state, new Set(), reports, remoteOwnedByDevice, gen);
      if (!isCurrentGen(gen)) return view;
      if (reports.length > 0) {
        await deps.psb.reportMembershipReconcile(reports).catch(() => undefined);
      }
      return view;
    }

    const cachedPsbByKey = new Map(
      cachedMySources.map((source) => [sourceSelectionKey(source.hostDeviceId, source.localProviderId), source]),
    );
    const syncSourcesInput: PsbHubSyncSourceInput[] = [];
    const quotaTargets: QuotaReportTarget[] = [];
    for (const device of view.devices) {
      const rawProviders = device.isLocal
        ? localProviders
        : (remoteProvidersByDevice.get(device.deviceId) ?? []);
      const rawPluginEngines = device.isLocal
        ? localPluginEngines
        : (remotePluginEnginesByDevice.get(device.deviceId) ?? []);
      const rawById = new Map(rawProviders.map((item) => [item.id, item]));
      const rawEngineById = new Map(rawPluginEngines.map((item) => [item.providerId, item]));
      for (const providerItem of device.providers) {
        const selKey = sourceSelectionKey(device.deviceId, providerItem.localProviderId);
        const optedIn = state.selectedSources[selKey] === true || Boolean(providerItem.sourceId);
        if (!optedIn) continue;
        if (device.online && !providerItem.shareable && !providerItem.sourceId) {
          continue;
        }
        const raw = rawById.get(providerItem.localProviderId);
        const rawEngine = rawEngineById.get(providerItem.localProviderId);
        const hasLiveRaw = Boolean(raw || rawEngine);
        const cachedPsbSource = cachedPsbByKey.get(selKey);
        const models = raw
          ? extractProviderHubModels(raw)
          : (rawEngine
            ? extractPluginEngineHubModels(rawEngine)
            : (cachedPsbSource
              ? (cachedPsbSource.models ?? [])
                .filter((model) => model.sourcePresent !== false)
                .map((model) => ({
                  modelKey: model.modelKey,
                  displayName: model.displayName,
                  agents: model.agents,
                }))
              : []));
        const effectiveShareEnabled = device.online && hasLiveRaw && !providerItem.shareable
          ? false
          : (state.selectedSources[selKey] ?? providerItem.shareEnabled);
        if (
          device.isLocal
          && effectiveShareEnabled
          && providerItem.shareable
        ) {
          if (raw && raw.remoteInvocationEnabled !== true) {
            await deps.enableLocalRemoteInvocation?.(providerItem.localProviderId).catch((error: unknown) => {
              deps.warn?.('Failed to auto-enable local remote provider invocation', {
                localProviderId: providerItem.localProviderId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
          } else if (rawEngine && rawEngine.remoteUse?.enabled !== true) {
            await deps.enableLocalPluginEngineRemoteUse?.(rawEngine.key).catch((error: unknown) => {
              deps.warn?.('Failed to auto-enable local plugin engine remote use', {
                localProviderId: providerItem.localProviderId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
          }
        }
        syncSourcesInput.push({
          hostDeviceId: device.deviceId,
          hostDeviceName: device.deviceName,
          isRemoteUpstream: device.isRemoteUpstream,
          localProviderId: providerItem.localProviderId,
          providerName: providerItem.providerName,
          providerKind: providerItem.providerKind,
          cindyShareId: providerItem.cindyShareId ?? null,
          shareEnabled: effectiveShareEnabled,
          hostOnline: device.online,
          remoteControlReady: hasLiveRaw && device.remoteControlReady && providerItem.shareable,
          models,
        });
        if (effectiveShareEnabled) {
          quotaTargets.push({
            hostDeviceId: device.deviceId,
            localProviderId: providerItem.localProviderId,
            isLocal: device.isLocal,
            online: device.online && (device.isLocal || device.remoteControlReady),
            hasCachedQuota: Boolean(cachedPsbSource?.quotaSummary),
          });
        }
      }
    }

    if (!isCurrentGen(gen)) return view;
    const accountHash = computeMekaHubAccountHash(scope.authRealm, scope.dataOwnerId);
    const syncResult = await deps.psb.syncSources({
      ownerCindyAccountHash: accountHash,
      authRealm: scope.authRealm,
      controllerDeviceId: localDevice.deviceId,
      sources: syncSourcesInput,
    });
    if (!isCurrentGen(gen)) return view;

    const activeJobIds = new Set(syncResult.pendingInviteJobs.map((job) => job.jobId));
    for (const desired of syncResult.desiredMemberships) {
      if (desired.pendingPairingJobId) {
        activeJobIds.add(desired.pendingPairingJobId);
      }
    }
    const reports: PsbHubReconcileReportItem[] = [];
    const tightenedRemoteSources = new Set<string>();

    const desiredBySource = new Map<string, PsbHubDesiredMembership[]>();
    for (const item of syncResult.desiredMemberships) {
      const list = desiredBySource.get(item.sourceId) ?? [];
      list.push(item);
      desiredBySource.set(item.sourceId, list);
    }

    for (const desired of syncResult.desiredMemberships) {
      if (!isCurrentGen(gen)) return view;
      try {
        const isLocalTarget = desired.hostDeviceId === localDevice.deviceId;
        const report = isLocalTarget
          ? await reconcileLocalDesiredMembership(desired, localProviders, localPluginEngines, gen)
          : await reconcileRemoteDesiredMembership(
            desired,
            remoteProvidersByDevice,
            remotePluginEnginesByDevice,
            remoteOwnedByDevice,
            desiredBySource.get(desired.sourceId) ?? [],
            tightenedRemoteSources,
            gen,
          );
        if (!isCurrentGen(gen)) return view;
        if (report) reports.push(report);
      } catch (error) {
        if (!isCurrentGen(gen)) return view;
        reports.push({
          sourceId: desired.sourceId,
          personId: desired.personId,
          cindyShareId: desired.cindyShareId,
          cindyMemberId: desired.cindyMemberId,
          state: desired.state,
          syncedModels: [],
          lastError: truncateLastError(error instanceof Error ? error.message : String(error)),
        });
      }
    }

    if (!isCurrentGen(gen)) return view;
    const freshStateForCleanup = deps.statePort.read() ?? state;
    await cleanupExpiredInvites(freshStateForCleanup, activeJobIds, reports, remoteOwnedByDevice, gen);
    if (!isCurrentGen(gen)) return view;

    const freshStateBeforeInvites = deps.statePort.read() ?? state;
    const circuitBrokenSources = new Set<string>();
    for (const job of syncResult.pendingInviteJobs) {
      if (!isCurrentGen(gen)) return view;
      if (circuitBrokenSources.has(job.sourceId)) continue;
      try {
        if (job.hostDeviceId === localDevice.deviceId) {
          await processLocalPendingInvite(job, freshStateBeforeInvites, gen);
        } else {
          await processRemotePendingInvite(
            job,
            freshStateBeforeInvites,
            remoteProvidersByDevice,
            remotePluginEnginesByDevice,
            remoteOwnedByDevice,
            desiredBySource.get(job.sourceId) ?? [],
            tightenedRemoteSources,
            gen,
          );
        }
      } catch (error) {
        if (!isCurrentGen(gen)) return view;
        deps.warn?.('Failed to issue PSB pairing invite', {
          jobId: job.jobId,
          sourceId: job.sourceId,
          error: error instanceof Error ? error.message : String(error),
        });
        if (isSourceInviteCircuitBreakerError(error)) {
          circuitBrokenSources.add(job.sourceId);
          deps.warn?.('Circuit-breaking remaining PSB pairing invites for source in this sync pass', {
            sourceId: job.sourceId,
            code: readErrorCode(error),
          });
        }
      }
    }

    if (!isCurrentGen(gen)) return view;
    if (reports.length > 0) {
      await deps.psb.reportMembershipReconcile(reports);
      if (!isCurrentGen(gen)) return view;
    }

    const latestStateForQuota = deps.statePort.read() ?? state;
    const shareQuotaEnabled = readShareQuotaEnabled(latestStateForQuota);
    for (const target of quotaTargets) {
      if (!isCurrentGen(gen)) return view;
      if (!target.online) continue;
      await syncQuotaVisibilityForSource(
        target.hostDeviceId,
        target.localProviderId,
        target.isLocal,
        shareQuotaEnabled,
        { gen },
      );
    }
    if (!isCurrentGen(gen)) return view;
    await collectAndReportQuota(quotaTargets, shareQuotaEnabled, { gen });
    if (!isCurrentGen(gen)) return view;

    lastSyncAt = syncResult.syncedAt || now();
    lastSyncError = null;
    if (resyncRequested) {
      emitStateChanged(gen);
    }
    const refreshedView = (await buildDevicesAndProviders({ refreshMySources: true, gen })).view;
    if (!isCurrentGen(gen)) return refreshedView;
    lastSyncFinishedAt = now();
    return refreshedView;
  }

  function syncNow(): Promise<MekaProviderHubDevicesAndProvidersData> {
    if (activeSyncPromise) {
      resyncRequested = true;
      return activeSyncPromise;
    }
    const gen = sessionGeneration;
    syncing = true;
    emitStateChanged(gen);
    let runLoop!: Promise<MekaProviderHubDevicesAndProvidersData>;
    runLoop = (async (): Promise<MekaProviderHubDevicesAndProvidersData> => {
      let latestView: MekaProviderHubDevicesAndProvidersData | null = null;
      try {
        do {
          if (!isCurrentGen(gen)) {
            return createEmptyDevicesAndProvidersView();
          }
          resyncRequested = false;
          try {
            latestView = await runSingleSyncPass(gen);
          } catch (error) {
            if (!isCurrentGen(gen)) {
              return createEmptyDevicesAndProvidersView();
            }
            lastSyncError = error instanceof Error ? error.message : String(error);
            if (!resyncRequested) {
              throw error;
            }
            emitStateChanged(gen);
          }
        } while (resyncRequested && isCurrentGen(gen));
        return latestView ?? createEmptyDevicesAndProvidersView();
      } finally {
        if (activeSyncPromise === runLoop) {
          activeSyncPromise = null;
        }
        if (isCurrentGen(gen)) {
          lastSyncAttemptAt = now();
          syncing = false;
          emitStateChanged(gen);
        }
      }
    })();
    activeSyncPromise = runLoop;
    return runLoop;
  }

  async function setHubEnabled(enabled: boolean): Promise<{ hubEnabled: boolean }> {
    const gen = sessionGeneration;
    await deps.statePort.update((current) => ({ ...current, hubEnabled: enabled }));
    if (!isCurrentGen(gen)) return { hubEnabled: enabled };
    emitStateChanged(gen);
    if (enabled) {
      void syncNow().catch(() => undefined);
    }
    return { hubEnabled: enabled };
  }

  async function setShareQuotaEnabled(enabled: boolean): Promise<{ shareQuotaEnabled: boolean }> {
    const gen = sessionGeneration;
    await deps.statePort.update((current) => ({ ...current, shareQuotaEnabled: enabled }));
    if (!isCurrentGen(gen)) return { shareQuotaEnabled: enabled };
    emitStateChanged(gen);

    const localDevice = deps.getLocalDevice();
    const { view } = await buildDevicesAndProviders({ refreshMySources: !enabled, gen });
    if (!isCurrentGen(gen)) return { shareQuotaEnabled: enabled };
    const targetMap = new Map<string, QuotaReportTarget>();
    for (const device of view.devices) {
      for (const providerItem of device.providers) {
        const shouldInclude = enabled
          ? providerItem.shareEnabled
          : (providerItem.shareEnabled || Boolean(providerItem.sourceId) || Boolean(providerItem.quotaSummary));
        if (!shouldInclude) continue;
        const key = sourceSelectionKey(device.deviceId, providerItem.localProviderId);
        targetMap.set(key, {
          hostDeviceId: device.deviceId,
          localProviderId: providerItem.localProviderId,
          isLocal: device.isLocal,
          online: device.online && (device.isLocal || device.remoteControlReady),
          hasCachedQuota: Boolean(providerItem.quotaSummary),
        });
      }
    }
    for (const source of cachedMySources) {
      const shouldInclude = enabled
        ? source.shareEnabled
        : (source.shareEnabled || Boolean(source.sourceId) || Boolean(source.quotaSummary));
      if (!shouldInclude) continue;
      const key = sourceSelectionKey(source.hostDeviceId, source.localProviderId);
      if (targetMap.has(key)) continue;
      targetMap.set(key, {
        hostDeviceId: source.hostDeviceId,
        localProviderId: source.localProviderId,
        isLocal: Boolean(localDevice && source.hostDeviceId === localDevice.deviceId),
        online: false,
        hasCachedQuota: Boolean(source.quotaSummary),
      });
    }

    const targets = [...targetMap.values()];
    for (const target of targets) {
      if (!isCurrentGen(gen)) return { shareQuotaEnabled: enabled };
      if (!target.online) continue;
      await syncQuotaVisibilityForSource(
        target.hostDeviceId,
        target.localProviderId,
        target.isLocal,
        enabled,
        { force: true, gen },
      );
    }
    if (!isCurrentGen(gen)) return { shareQuotaEnabled: enabled };
    await collectAndReportQuota(targets, enabled, { force: true, gen });
    emitStateChanged(gen);
    return { shareQuotaEnabled: enabled };
  }

  async function setProviderShare(input: {
    hostDeviceId: string;
    localProviderId: string;
    enabled: boolean;
  }): Promise<{ hostDeviceId: string; localProviderId: string; shareEnabled: boolean; sourceId: string | null }> {
    const gen = sessionGeneration;
    let targetIsLocal = false;
    if (input.enabled) {
      const { view, localProviders, localPluginEngines } = await buildDevicesAndProviders({ gen });
      if (!isCurrentGen(gen)) {
        return { hostDeviceId: input.hostDeviceId, localProviderId: input.localProviderId, shareEnabled: input.enabled, sourceId: null };
      }
      const targetDevice = view.devices.find((device) => device.deviceId === input.hostDeviceId);
      const targetProvider = targetDevice?.providers.find((provider) => provider.localProviderId === input.localProviderId);
      if (!targetProvider || targetProvider.shareable !== true) {
        throw Object.assign(
          new Error(targetProvider?.unshareableReason ?? '该供应商当前不可共享'),
          { code: 'PROVIDER_NOT_SHAREABLE' },
        );
      }
      targetIsLocal = targetDevice?.isLocal === true;
      if (targetDevice?.isLocal) {
        const rawLocal = localProviders.find((provider) => provider.id === input.localProviderId);
        if (rawLocal && rawLocal.remoteInvocationEnabled !== true) {
          await deps.enableLocalRemoteInvocation?.(input.localProviderId);
        } else {
          const rawEngine = localPluginEngines.find((engine) => engine.providerId === input.localProviderId);
          if (rawEngine && rawEngine.remoteUse?.enabled !== true) {
            await deps.enableLocalPluginEngineRemoteUse?.(rawEngine.key);
          }
        }
        if (!isCurrentGen(gen)) {
          return { hostDeviceId: input.hostDeviceId, localProviderId: input.localProviderId, shareEnabled: input.enabled, sourceId: null };
        }
      }
    }
    const selKey = sourceSelectionKey(input.hostDeviceId, input.localProviderId);
    await deps.statePort.update((current) => ({
      ...current,
      selectedSources: {
        ...current.selectedSources,
        [selKey]: input.enabled,
      },
    }));
    if (!isCurrentGen(gen)) {
      return { hostDeviceId: input.hostDeviceId, localProviderId: input.localProviderId, shareEnabled: input.enabled, sourceId: null };
    }
    if (input.enabled) {
      const shareQuotaEnabled = readShareQuotaEnabled(deps.statePort.read());
      await syncQuotaVisibilityForSource(
        input.hostDeviceId,
        input.localProviderId,
        targetIsLocal,
        shareQuotaEnabled,
        { force: true, gen },
      );
      if (!isCurrentGen(gen)) {
        return { hostDeviceId: input.hostDeviceId, localProviderId: input.localProviderId, shareEnabled: input.enabled, sourceId: null };
      }
      quotaForceReportNext = true;
    } else {
      syncedQuotaVisibilityByKey.delete(selKey);
      reportedQuotaHistory.delete(selKey);
    }
    emitStateChanged(gen);

    const existing = cachedMySources.find(
      (source) => source.hostDeviceId === input.hostDeviceId && source.localProviderId === input.localProviderId,
    );
    if (existing) {
      await deps.psb.toggleSourceShare(existing.sourceId, input.enabled);
      if (!isCurrentGen(gen)) {
        return {
          hostDeviceId: input.hostDeviceId,
          localProviderId: input.localProviderId,
          shareEnabled: input.enabled,
          sourceId: existing.sourceId,
        };
      }
      await syncNow().catch(() => undefined);
      emitStateChanged(gen);
      return {
        hostDeviceId: input.hostDeviceId,
        localProviderId: input.localProviderId,
        shareEnabled: input.enabled,
        sourceId: existing.sourceId,
      };
    }

    const updatedView = await syncNow();
    emitStateChanged(gen);
    const matched = updatedView.devices
      .find((device) => device.deviceId === input.hostDeviceId)
      ?.providers.find((provider) => provider.localProviderId === input.localProviderId);
    return {
      hostDeviceId: input.hostDeviceId,
      localProviderId: input.localProviderId,
      shareEnabled: input.enabled,
      sourceId: matched?.sourceId ?? null,
    };
  }

  async function removeSource(sourceId: string): Promise<{ sourceId: string; deleted: true }> {
    const gen = sessionGeneration;
    const existing = cachedMySources.find((source) => source.sourceId === sourceId);
    await deps.psb.deleteSource(sourceId);
    if (!isCurrentGen(gen)) return { sourceId, deleted: true };
    cachedMySources = cachedMySources.filter((source) => source.sourceId !== sourceId);
    if (existing) {
      const selKey = sourceSelectionKey(existing.hostDeviceId, existing.localProviderId);
      syncedQuotaVisibilityByKey.delete(selKey);
      reportedQuotaHistory.delete(selKey);
      await deps.statePort.update((current) => {
        const nextSelected = { ...current.selectedSources };
        delete nextSelected[selKey];
        return { ...current, selectedSources: nextSelected };
      });
    }
    emitStateChanged(gen);
    return { sourceId, deleted: true };
  }

  function getHubState(psbConsoleUrl: string | null) {
    const state = deps.statePort.read();
    const activeSourceCount = cachedMySources.filter((source) => source.shareEnabled).length;
    const pendingInviteCount = state ? Object.keys(state.pendingInvites).length : 0;
    return {
      hubEnabled: state?.hubEnabled === true,
      shareQuotaEnabled: readShareQuotaEnabled(state),
      syncing,
      lastSyncAt,
      lastSyncError,
      activeSourceCount,
      pendingInviteCount,
      psbConsoleUrl,
    };
  }

  function isMemberKnownManual(shareId: string, memberId: string, joinedAt: string): boolean {
    const state = deps.statePort.read();
    if (!state) return false;
    return state.manualMemberGenerations.includes(memberGenerationKey(shareId, memberId, joinedAt));
  }

  function clear(): void {
    sessionGeneration += 1;
    activeSyncPromise = null;
    syncing = false;
    cachedMySources = [];
    lastSyncAt = null;
    lastSyncAttemptAt = null;
    lastSyncFinishedAt = null;
    lastSyncError = null;
    resyncRequested = false;
    lastQuotaReportAt = null;
    lastQuotaReportedEnabled = null;
    quotaForceReportNext = false;
    syncedQuotaVisibilityByKey.clear();
    reportedQuotaHistory.clear();
    emitStateChanged();
  }

  async function listDevicesAndProviders(
    options?: { passive?: boolean },
  ): Promise<MekaProviderHubDevicesAndProvidersData> {
    const gen = sessionGeneration;
    const result = await buildDevicesAndProviders({ refreshMySources: true, gen });
    if (!isCurrentGen(gen) || options?.passive === true) {
      return result.view;
    }
    const state = deps.statePort.read();
    const currentTime = now();
    const finishedStale =
      lastSyncFinishedAt === null ||
      currentTime - lastSyncFinishedAt > LIST_DEVICES_AUTO_SYNC_STALE_MS;
    const attemptStale =
      lastSyncAttemptAt === null ||
      currentTime - lastSyncAttemptAt > LIST_DEVICES_AUTO_SYNC_STALE_MS;
    if (
      state?.hubEnabled === true &&
      !syncing &&
      lastSyncError === null &&
      finishedStale &&
      attemptStale
    ) {
      deps.onAutoSyncRequested?.('list-devices');
    }
    return result.view;
  }

  return {
    listDevicesAndProviders,
    syncNow,
    setHubEnabled,
    setShareQuotaEnabled,
    setProviderShare,
    removeSource,
    getHubState,
    onStateChanged,
    notifyStateChanged: emitStateChanged,
    isMemberKnownManual,
    clear,
  };
}

export type SharerReconciler = ReturnType<typeof createSharerReconciler>;
