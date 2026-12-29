import { parseAgentNetSharingInvitation } from '@cindy/agent-net/portable';
import { CONTROLLER_CAPABILITY_PROVIDER_LOGO_KINDS_V2, type ProviderShareOwned } from '@cindy/device-link';
import type { ProviderView } from '@cindy/model-providers';
import { GHOST_HARNESS_MODEL_PROTOCOLS } from '@cindy/plugin-protocol';
import {
  mergeMekaHubQuotaWindows,
  type MekaHubAccessStatus,
  type MekaHubAgent,
  type MekaHubQuotaSummary,
  type MekaHubQuotaWindow,
  type MekaProviderHubDevicesAndProvidersData,
  type MekaProviderHubPluginDeviceItem,
  type MekaProviderHubPluginProviderItem,
} from '../../shared/mekaProviderHub.js';
import type {
  ProviderShareQuotaAccount,
  ProviderShareQuotaAccountResult,
} from '../../shared/providerShareInsights.js';
import type { RemoteModelSelection } from '../../shared/remoteModelAccess.js';
import {
  normalizeProviderShareMemberNote,
  PROVIDER_SHARE_MEMBER_NOTE_MAX_LENGTH,
} from '../../shared/providerShareMemberNote.js';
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
  countDisplayPendingInvites,
  MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS,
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
    getCompleteOwnedSnapshot?(): readonly ProviderShareOwned[] | null;
    refreshHost(reason: string): Promise<void>;
    createSilentLink(providerId: string): Promise<{ link: string; linkId: string; expiresAt: string; shareId?: string }>;
    revokeLink(linkId: string): Promise<void>;
    setMember(memberId: string, status: 'pause' | 'resume' | 'remove'): Promise<void>;
    setModelAccess(providerId: string, models: RemoteModelSelection, memberId?: string): Promise<void>;
    setQuotaVisibility?(providerId: string, quota: boolean): Promise<void>;
    getMemberNotes?(): Record<string, string>;
    setMemberNote?(memberId: string, note: string): void | Promise<void>;
    notifyMemberReady(providerId: string): void;
  };
  onAutoSyncRequested?(reason: string): void;
  now?(): number;
  warn?(message: string, meta?: Record<string, unknown>): void;
}

type RemoteOwnedShareMember = ProviderShareOwned['members'][number] & {
  note?: string | null;
};

type RemoteOwnedShare = Omit<ProviderShareOwned, 'members'> & {
  members: RemoteOwnedShareMember[];
};

function truncateMekaHubMemberNote(raw: string): string {
  const normalized = normalizeProviderShareMemberNote(raw);
  if (normalized.length <= PROVIDER_SHARE_MEMBER_NOTE_MAX_LENGTH) {
    return normalized;
  }
  let end = PROVIDER_SHARE_MEMBER_NOTE_MAX_LENGTH;
  const lastCodeUnit = normalized.charCodeAt(end - 1);
  if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) {
    end -= 1;
  }
  return normalized.slice(0, end).trimEnd();
}

const MAX_SWEEP_NOTE_WARN_PER_PASS = 3;

function memberNoteSweepKey(hostKey: string, memberId: string): string {
  return `${hostKey}\n${memberId}`;
}

export function resolveMekaHubMemberNoteWrite(input: {
  currentNote: string | null | undefined;
  desiredPersonName: string | null | undefined;
  displayName: string | null | undefined;
}): string | null {
  if (input.currentNote === undefined) {
    return null;
  }
  const normalizedDisplayName = normalizeProviderShareMemberNote(input.displayName ?? '');
  const desiredCandidate = truncateMekaHubMemberNote(input.desiredPersonName ?? '');

  if (typeof input.currentNote === 'string' && input.currentNote.length > 0) {
    if (!input.currentNote.startsWith('PSB:')) {
      return null;
    }
    const cleaned = desiredCandidate || truncateMekaHubMemberNote(input.currentNote.slice(4));
    if (!cleaned || cleaned === normalizedDisplayName) {
      return '';
    }
    return cleaned;
  }

  if (!desiredCandidate || desiredCandidate === normalizedDisplayName) {
    return null;
  }
  return desiredCandidate;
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
  const effectiveAccounts = accounts.filter((account) => Boolean(account) && account.state !== 'unsupported');
  const readyAccounts = effectiveAccounts.filter((account) => account.state === 'ready');
  if (readyAccounts.length === 0) {
    return {
      state: 'unavailable',
      updatedAt: nowMs,
      windows: [],
      ...(effectiveAccounts.length > 1 ? { accountCount: effectiveAccounts.length } : {}),
    };
  }
  let latestUpdatedAt = 0;
  for (const account of readyAccounts) {
    if (typeof account.updatedAt === 'number' && Number.isFinite(account.updatedAt) && account.updatedAt > latestUpdatedAt) {
      latestUpdatedAt = account.updatedAt;
    }
  }
  const updatedAt = latestUpdatedAt > 0 ? latestUpdatedAt : nowMs;
  const allWindows: MekaHubQuotaWindow[] = [];
  for (const account of readyAccounts) {
    allWindows.push(...extractSanitizedQuotaWindows(account));
  }
  const aggregated = mergeMekaHubQuotaWindows(allWindows, nowMs, { fallbackToPastReset: true });
  return {
    state: aggregated.length > 0 ? 'available' : 'unavailable',
    updatedAt,
    windows: aggregated,
    ...(effectiveAccounts.length > 1 ? { accountCount: effectiveAccounts.length } : {}),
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

export interface CreatedInviteLinkInfo {
  link: string;
  linkId: string;
  expiresAt: string;
  shareId?: string;
}

export function resolveShareForCreatedInvite(
  created: CreatedInviteLinkInfo,
  refreshedShares: readonly ProviderShareOwned[],
  fallbackShares: readonly ProviderShareOwned[],
  localProviderId: string,
): { shareId: string; share?: ProviderShareOwned } | null {
  const findById = (shareId: string): ProviderShareOwned | undefined =>
    refreshedShares.find((item) => item.shareId === shareId)
    ?? fallbackShares.find((item) => item.shareId === shareId);

  const explicitShareId = typeof created.shareId === 'string' ? created.shareId.trim() : '';
  if (explicitShareId) {
    return { shareId: explicitShareId, share: findById(explicitShareId) };
  }

  const parsedShareId = parseAgentNetSharingInvitation(created.link, 'provider-share')?.receipt.resourceId?.trim() ?? '';
  if (parsedShareId) {
    return { shareId: parsedShareId, share: findById(parsedShareId) };
  }

  const matchedByLink = refreshedShares.find(
    (item) =>
      item.providerId === localProviderId
      && Array.isArray(item.links)
      && item.links.some((link) => link.linkId === created.linkId),
  );
  if (matchedByLink) {
    return { shareId: matchedByLink.shareId, share: matchedByLink };
  }

  const refreshedForProvider = refreshedShares.filter((item) => item.providerId === localProviderId);
  if (refreshedForProvider.length === 1) {
    return { shareId: refreshedForProvider[0]!.shareId, share: refreshedForProvider[0]! };
  }
  if (refreshedForProvider.length === 0) {
    const fallbackForProvider = fallbackShares.filter((item) => item.providerId === localProviderId);
    if (fallbackForProvider.length === 1) {
      return { shareId: fallbackForProvider[0]!.shareId, share: fallbackForProvider[0]! };
    }
  }
  return null;
}

function groupOwnedSharesByProvider(
  shares: readonly ProviderShareOwned[] | null | undefined,
): Map<string, RemoteOwnedShare[]> {
  const grouped = new Map<string, RemoteOwnedShare[]>();
  if (!shares) return grouped;
  for (const share of shares) {
    const existing = grouped.get(share.providerId) ?? [];
    existing.push(share);
    grouped.set(share.providerId, existing);
  }
  return grouped;
}

function parseCreatedAtMs(value: string | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

export function pickPrimaryShareForProvider(
  shares: readonly ProviderShareOwned[] | undefined,
  preferredShareId: string | null | undefined,
): ProviderShareOwned | undefined {
  if (!shares || shares.length === 0) return undefined;
  if (preferredShareId) {
    const stable = shares.find((item) => item.shareId === preferredShareId);
    if (stable) return stable;
  }
  return [...shares].sort((a, b) => {
    const aHasLinks = a.links !== undefined ? 1 : 0;
    const bHasLinks = b.links !== undefined ? 1 : 0;
    if (bHasLinks !== aHasLinks) return bHasLinks - aHasLinks;
    const aCreated = parseCreatedAtMs(a.createdAt);
    const bCreated = parseCreatedAtMs(b.createdAt);
    if (bCreated !== aCreated) return bCreated - aCreated;
    return a.shareId.localeCompare(b.shareId);
  })[0];
}

function findShareForDesiredMembership<T extends ProviderShareOwned>(
  shares: readonly T[] | null | undefined,
  desired: Pick<PsbHubDesiredMembership, 'cindyShareId' | 'cindyMemberId' | 'localProviderId'>,
): T | undefined {
  if (!shares || shares.length === 0) return undefined;
  const byShareId = desired.cindyShareId
    ? shares.find((item) => item.shareId === desired.cindyShareId)
    : undefined;
  if (byShareId) {
    if (!desired.cindyMemberId || byShareId.members.some((entry) => entry.memberId === desired.cindyMemberId)) {
      return byShareId;
    }
  }
  const providerShares = shares.filter((item) => item.providerId === desired.localProviderId);
  if (desired.cindyMemberId) {
    const byMember = providerShares.find((item) =>
      item.members.some((entry) => entry.memberId === desired.cindyMemberId),
    );
    if (byMember) return byMember;
  }
  if (byShareId) return byShareId;
  return providerShares.length === 1 ? providerShares[0] : undefined;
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
  let lastActiveJobIdsFromPsb: Set<string> | null = null;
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

  function isProviderSnapshotDegraded(provider: ProviderView): boolean {
    return !provider.connected || provider.agents.length === 0 || extractProviderHubModels(provider).length === 0;
  }

  function isPluginEngineSnapshotDegraded(engine: PluginEngineView): boolean {
    return (
      engine.availability.state === 'unavailable'
      || engine.suspended === true
      || extractPluginEngineHubModels(engine).length === 0
    );
  }

  function readLocalCompleteOwnedSnapshot(): readonly ProviderShareOwned[] | null {
    return deps.localShare.getCompleteOwnedSnapshot
      ? deps.localShare.getCompleteOwnedSnapshot()
      : deps.localShare.getOwnedSnapshot();
  }

  async function fetchRemoteDevicePluginEngines(deviceId: string): Promise<{
    engines: PluginEngineView[];
    ok: boolean;
    reason: string | null;
  }> {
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
      if (!response.ok) {
        return {
          engines: [],
          ok: false,
          reason: response.error?.message ?? '无法读取远端设备插件引擎列表',
        };
      }
      if (!Array.isArray(response.result)) {
        return {
          engines: [],
          ok: false,
          reason: '远端设备插件引擎列表格式无效',
        };
      }
      return {
        engines: parseRemotePluginEngineViews(response.result),
        ok: true,
        reason: null,
      };
    } catch (error) {
      return {
        engines: [],
        ok: false,
        reason: error instanceof Error ? error.message : '远端设备插件引擎列表不可用',
      };
    }
  }

  async function fetchRemoteOwnedSharesWithStatus(deviceId: string): Promise<{
    shares: RemoteOwnedShare[] | null;
    timedOut: boolean;
    unsupported: boolean;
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
      ) as { ready?: boolean; complete?: boolean; shares?: RemoteOwnedShare[] } | null;
      if (result && typeof result === 'object' && (result.ready === false || result.complete === false)) {
        return {
          shares: null,
          timedOut: false,
          unsupported: false,
          reason: '远端设备共享服务正在初始化，请稍后重试',
        };
      }
      if (!result || typeof result !== 'object' || result.ready !== true || !Array.isArray(result.shares)) {
        return {
          shares: null,
          timedOut: false,
          unsupported: true,
          reason: '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试',
        };
      }
      return { shares: result.shares, timedOut: false, unsupported: false, reason: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '');
      const code = readErrorCode(error);
      const timedOut = message.includes('响应超时') || code === 'REQUEST_TIMEOUT' || code === 'TIMEOUT';
      const unsupported = code === 'UNSUPPORTED_CAPABILITY' || code === 'CHANNEL_NOT_ALLOWED';
      return {
        shares: null,
        timedOut,
        unsupported,
        reason: timedOut
          ? '远端设备响应超时，请稍后重试或检查该设备连接'
          : unsupported
            ? '远端设备版本暂不支持远程共享管理，请升级 Cindy 后重试'
            : '远端设备共享管理暂不可达，请稍后重试或检查该设备连接',
      };
    }
  }

  async function fetchRemoteOwnedShares(deviceId: string): Promise<RemoteOwnedShare[] | null> {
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
    remoteShares: readonly ProviderShareOwned[],
    psbMemberIds: ReadonlySet<string>,
    allowedPsbWireModels: readonly string[],
    tightenedSources?: Set<string>,
  ): Promise<void> {
    const key = sourceSelectionKey(deviceId, providerId);
    if (tightenedSources?.has(key)) return;
    tightenedSources?.add(key);
    const seenManualMemberIds = new Set<string>();
    const manualMembers: ProviderShareOwned['members'][number][] = [];
    for (const remoteShare of remoteShares) {
      for (const member of remoteShare.members) {
        if (member.status !== 'active' || psbMemberIds.has(member.memberId)) continue;
        if (seenManualMemberIds.has(member.memberId)) continue;
        seenManualMemberIds.add(member.memberId);
        manualMembers.push(member);
      }
    }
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
    excludeGenKey?: string,
  ): boolean {
    for (const member of share.members) {
      if (member.status !== 'active') continue;
      const genKey = memberGenerationKey(share.shareId, member.memberId, member.joinedAt);
      if (excludeGenKey && genKey === excludeGenKey) continue;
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
    remoteOwnedByDevice: Map<string, RemoteOwnedShare[]>,
    gen: number,
    failedRemoteOwnedDevices?: Set<string>,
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

    const localCompleteOwnedShares = readLocalCompleteOwnedSnapshot();
    const manualSet = new Set(state.manualMemberGenerations);
    const removeJobIds: string[] = [];
    const markUsedJobIds: string[] = [];
    const psbRevokeQueue: Array<{ jobId: string; reason: string }> = [];

    for (const invite of candidates) {
      if (!isCurrentGen(gen)) return;
      if (invite.state !== 'active') continue;
      const isLocalTarget = invite.hostDeviceId === localDevice.deviceId;
      const knownShare = isLocalTarget
        ? localCompleteOwnedShares?.find((item) => item.shareId === invite.shareId)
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
        const confirmedExpired = invite.expiresAt <= currentNow - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS;
        deps.warn?.('Failed to revoke pending provider share invite link during cleanup', {
          jobId: invite.jobId,
          shareId: invite.shareId,
          hostDeviceId: invite.hostDeviceId,
          code: readErrorCode(error),
          expired: confirmedExpired,
        });
        if (isLinkExpiredError(error)) {
          removeJobIds.push(invite.jobId);
          psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired' });
        } else if (isLinkUsedError(error)) {
          markUsedJobIds.push(invite.jobId);
        } else if (isIgnorableRevokeError(error)) {
          removeJobIds.push(invite.jobId);
          if (activeJobIdsFromPsb.has(invite.jobId)) {
            psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired_or_not_found' });
          }
        } else if (confirmedExpired && knownShare) {
          if (hasUnknownActiveMemberOnShare(knownShare, state, manualSet)) {
            markUsedJobIds.push(invite.jobId);
          } else {
            removeJobIds.push(invite.jobId);
            if (activeJobIdsFromPsb.has(invite.jobId)) {
              psbRevokeQueue.push({ jobId: invite.jobId, reason: 'expired_no_unknown_members' });
            }
          }
        } else if (!knownShare && invite.expiresAt <= currentNow - MEKA_HUB_EXPIRED_INVITE_PRUNE_GRACE_MS) {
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
      for (const jobId of removeJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
      for (const jobId of markUsedJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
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
        const completeLocalShares = readLocalCompleteOwnedSnapshot();
        if (completeLocalShares === null) continue;
        share = completeLocalShares.find((item) => item.shareId === invite.shareId);
      } else {
        if (failedRemoteOwnedDevices?.has(invite.hostDeviceId)) continue;
        const refreshed = await fetchRemoteOwnedShares(invite.hostDeviceId);
        if (!isCurrentGen(gen)) return;
        if (!refreshed) {
          failedRemoteOwnedDevices?.add(invite.hostDeviceId);
          continue;
        }
        remoteOwnedByDevice.set(invite.hostDeviceId, refreshed);
        share = refreshed.find((item) => item.shareId === invite.shareId);
        if (!share && refreshed.length === 0) continue;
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
      for (const jobId of unclaimedClearedJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
    }
  }

  async function processLocalPendingInvite(
    job: PsbHubPendingInviteJob,
    state: MekaProviderHubPersistedState,
    gen: number,
  ): Promise<void> {
    if (!isCurrentGen(gen) || Object.hasOwn(state.pendingInvites, job.jobId)) return;
    const beforeShares = readLocalCompleteOwnedSnapshot();
    if (beforeShares === null) {
      deps.warn?.('Skipped local pairing invite because local provider share snapshot is incomplete', {
        jobId: job.jobId,
        sourceId: job.sourceId,
        localProviderId: job.localProviderId,
      });
      return;
    }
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
    const afterComplete = readLocalCompleteOwnedSnapshot();
    const afterShares = afterComplete ?? [];
    const resolved = resolveShareForCreatedInvite(created, afterShares, beforeShares, job.localProviderId);
    if (!resolved || (afterComplete === null && !resolved.share)) {
      deps.warn?.('Unable to resolve target shareId for local pairing invite; revoking link instead of guessing', {
        jobId: job.jobId,
        sourceId: job.sourceId,
        hostDeviceId: job.hostDeviceId,
        localProviderId: job.localProviderId,
        linkId: created.linkId,
        snapshotComplete: afterComplete !== null,
      });
      await deps.localShare.revokeLink(created.linkId).catch(() => undefined);
      return;
    }
    const { shareId, share } = resolved;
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
      if (isCurrentGen(gen)) {
        lastActiveJobIdsFromPsb?.add(job.jobId);
      }
    } catch (error) {
      const stateWriteFailed = !recordedInFence;
      try {
        await deps.localShare.revokeLink(created.linkId);
        if (recordedInFence && isCurrentGen(gen)) {
          await deps.fence.handleInviteRevokeResult(job.jobId, 'withdrawn').catch(() => undefined);
          lastActiveJobIdsFromPsb?.delete(job.jobId);
        }
      } catch (revokeError) {
        if (recordedInFence && isCurrentGen(gen)) {
          if (isLinkExpiredError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'expired').catch(() => undefined);
            lastActiveJobIdsFromPsb?.delete(job.jobId);
          } else if (isLinkUsedError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'used').catch(() => undefined);
            lastActiveJobIdsFromPsb?.delete(job.jobId);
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
    remoteOwnedByDevice: Map<string, RemoteOwnedShare[]>,
    desiredForSource: readonly PsbHubDesiredMembership[],
    tightenedSources: Set<string> | undefined,
    gen: number,
    failedRemoteOwnedDevices?: Set<string>,
    knownSourceShareId?: string | null,
  ): Promise<void> {
    if (!isCurrentGen(gen) || Object.hasOwn(state.pendingInvites, job.jobId)) return;
    if (failedRemoteOwnedDevices?.has(job.hostDeviceId)) {
      deps.warn?.('Skipped remote pairing invite because remote owned share snapshot failed in this sync pass', {
        jobId: job.jobId,
        sourceId: job.sourceId,
        hostDeviceId: job.hostDeviceId,
        localProviderId: job.localProviderId,
      });
      return;
    }
    const provider = remoteProvidersByDevice.get(job.hostDeviceId)?.find((item) => item.id === job.localProviderId);
    const pluginEngine = remotePluginEnginesByDevice
      .get(job.hostDeviceId)
      ?.find((item) => item.providerId === job.localProviderId);
    let ownedShares: RemoteOwnedShare[] | null = remoteOwnedByDevice.get(job.hostDeviceId) ?? null;
    if (ownedShares === null) {
      ownedShares = await fetchRemoteOwnedShares(job.hostDeviceId);
      if (!isCurrentGen(gen)) return;
      if (ownedShares === null) {
        failedRemoteOwnedDevices?.add(job.hostDeviceId);
        deps.warn?.('Skipped remote pairing invite because remote owned share snapshot is unavailable', {
          jobId: job.jobId,
          sourceId: job.sourceId,
          hostDeviceId: job.hostDeviceId,
          localProviderId: job.localProviderId,
        });
        return;
      }
      remoteOwnedByDevice.set(job.hostDeviceId, ownedShares);
    }
    const expectsExistingRemoteShare =
      Boolean(knownSourceShareId)
      || desiredForSource.some((item) => Boolean(item.cindyShareId || item.cindyMemberId));
    if (ownedShares.length === 0 && expectsExistingRemoteShare) {
      deps.warn?.('Skipped remote pairing invite because remote owned share snapshot is empty for an existing share', {
        jobId: job.jobId,
        sourceId: job.sourceId,
        hostDeviceId: job.hostDeviceId,
        localProviderId: job.localProviderId,
        knownSourceShareId: knownSourceShareId ?? null,
      });
      return;
    }
    const providerOwnedShares = ownedShares.filter((item) => item.providerId === job.localProviderId);
    const healthyProvider = provider && !isProviderSnapshotDegraded(provider) ? provider : undefined;
    const healthyPluginEngine = pluginEngine && !isPluginEngineSnapshotDegraded(pluginEngine) ? pluginEngine : undefined;
    if (healthyProvider || healthyPluginEngine) {
      const psbMemberIds = new Set(
        desiredForSource.map((item) => item.cindyMemberId).filter((id): id is string => Boolean(id)),
      );
      const allowedUnion = new Set<string>();
      for (const desired of desiredForSource) {
        if (desired.desiredAction === 'keep' || desired.desiredAction === 'need_invite') {
          for (const modelId of expandAllowedWireModelsForTarget(healthyProvider, healthyPluginEngine, desired.openModelKeys, desired.openWireModels) ?? []) {
            allowedUnion.add(modelId);
          }
        }
      }
      await tightenRemoteProviderLevelIfSafe(
        job.hostDeviceId,
        job.localProviderId,
        providerOwnedShares,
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
    ) as CreatedInviteLinkInfo;
    if (!isCurrentGen(gen)) {
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }

    const refreshedShares = await fetchRemoteOwnedShares(job.hostDeviceId);
    if (!isCurrentGen(gen)) {
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }
    if (refreshedShares !== null) {
      remoteOwnedByDevice.set(job.hostDeviceId, refreshedShares);
    } else {
      failedRemoteOwnedDevices?.add(job.hostDeviceId);
    }
    const resolved = resolveShareForCreatedInvite(
      created,
      refreshedShares ?? [],
      ownedShares,
      job.localProviderId,
    );
    if (!resolved || (refreshedShares === null && !resolved.share)) {
      deps.warn?.('Unable to resolve authoritative target share for remote pairing invite; revoking link instead of guessing', {
        jobId: job.jobId,
        sourceId: job.sourceId,
        hostDeviceId: job.hostDeviceId,
        localProviderId: job.localProviderId,
        linkId: created.linkId,
        refreshedOwnedAvailable: refreshedShares !== null,
      });
      await runManagement(
        deps.remoteInvoke,
        job.hostDeviceId,
        { action: 'manage-share', command: { action: 'revoke-link', linkId: created.linkId } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      return;
    }
    const { shareId, share } = resolved;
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
      if (isCurrentGen(gen)) {
        lastActiveJobIdsFromPsb?.add(job.jobId);
      }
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
          lastActiveJobIdsFromPsb?.delete(job.jobId);
        }
      } catch (revokeError) {
        if (recordedInFence && isCurrentGen(gen)) {
          if (isLinkExpiredError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'expired').catch(() => undefined);
            lastActiveJobIdsFromPsb?.delete(job.jobId);
          } else if (isLinkUsedError(revokeError)) {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'used').catch(() => undefined);
            lastActiveJobIdsFromPsb?.delete(job.jobId);
          } else {
            await deps.fence.handleInviteRevokeResult(job.jobId, 'error').catch(() => undefined);
          }
        }
      }
      throw stateWriteFailed ? markCircuitBreakError(error) : error;
    }
  }

  async function revokeUnusedPendingInvitesForMember(input: {
    sourceId: string;
    share: ProviderShareOwned;
    member: ProviderShareOwned['members'][number];
    personId: number;
    isLocalTarget: boolean;
    hostDeviceId: string;
    remoteOwnedShares?: readonly ProviderShareOwned[];
    gen: number;
  }): Promise<Set<string>> {
    const preserveJobIds = new Set<string>();
    if (!isCurrentGen(input.gen)) return preserveJobIds;
    const currentState = deps.statePort.read();
    if (!currentState) return preserveJobIds;
    const currentNow = now();
    const expiredCutoff = currentNow - MEKA_HUB_EXPIRED_INVITE_CLOCK_SKEW_MS;
    const genKey = memberGenerationKey(input.share.shareId, input.member.memberId, input.member.joinedAt);
    const manualSet = new Set(currentState.manualMemberGenerations);
    const isPreExistingMember =
      manualSet.has(genKey) || Object.hasOwn(currentState.psbMemberPolicies, genKey);
    const matchingInvites = Object.values(currentState.pendingInvites).filter(
      (invite) =>
        invite.targetPersonId === input.personId
        && (invite.shareId === input.share.shareId || invite.sourceId === input.sourceId),
    );
    const localOwnedShares = input.isLocalTarget ? (readLocalCompleteOwnedSnapshot() ?? undefined) : undefined;
    const knownShareForInvite = (shareId: string): ProviderShareOwned | undefined => {
      if (shareId === input.share.shareId) return input.share;
      return input.isLocalTarget
        ? localOwnedShares?.find((item) => item.shareId === shareId)
        : input.remoteOwnedShares?.find((item) => item.shareId === shareId);
    };

    const unprovenSameShareLiveFailJobIds: string[] = [];
    const unprovenSameShareUsedJobIds: string[] = [];
    const sameShareAlreadyUsedUnclaimedJobIds: string[] = [];

    for (const invite of matchingInvites) {
      if (!isCurrentGen(input.gen)) return preserveJobIds;
      const isSameShare = invite.shareId === input.share.shareId;
      const knownShare = knownShareForInvite(invite.shareId);
      const excludeForUnknownCheck = !isPreExistingMember && isSameShare ? genKey : undefined;

      if (invite.state === 'link_used_unclaimed') {
        if (isPreExistingMember || !isSameShare) {
          preserveJobIds.add(invite.jobId);
        } else {
          sameShareAlreadyUsedUnclaimedJobIds.push(invite.jobId);
        }
        continue;
      }
      if (invite.state !== 'active') continue;
      if (
        knownShare
        && Array.isArray(knownShare.links)
        && !knownShare.links.some((link) => link.linkId === invite.linkId)
      ) {
        if (hasUnknownActiveMemberOnShare(knownShare, currentState, manualSet, excludeForUnknownCheck)) {
          await deps.fence.handleInviteRevokeResult(invite.jobId, 'used');
          preserveJobIds.add(invite.jobId);
        } else {
          lastActiveJobIdsFromPsb?.delete(invite.jobId);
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
        if (!isCurrentGen(input.gen)) return preserveJobIds;
        lastActiveJobIdsFromPsb?.delete(invite.jobId);
      } catch (error) {
        if (!isCurrentGen(input.gen)) return preserveJobIds;
        const confirmedExpired = invite.expiresAt <= expiredCutoff;
        deps.warn?.('Failed to revoke unused pending invite for member', {
          jobId: invite.jobId,
          shareId: invite.shareId,
          hostDeviceId: invite.hostDeviceId,
          code: readErrorCode(error),
          expired: confirmedExpired,
        });
        if (isLinkUsedError(error)) {
          if (isPreExistingMember || !isSameShare) {
            await deps.fence.handleInviteRevokeResult(invite.jobId, 'used');
            preserveJobIds.add(invite.jobId);
          } else {
            unprovenSameShareUsedJobIds.push(invite.jobId);
          }
        } else if (isLinkExpiredError(error) || isIgnorableRevokeError(error)) {
          lastActiveJobIdsFromPsb?.delete(invite.jobId);
        } else if (confirmedExpired) {
          if (!knownShare) {
            preserveJobIds.add(invite.jobId);
          } else if (hasUnknownActiveMemberOnShare(knownShare, currentState, manualSet, excludeForUnknownCheck)) {
            await deps.fence.handleInviteRevokeResult(invite.jobId, 'used');
            preserveJobIds.add(invite.jobId);
          } else {
            lastActiveJobIdsFromPsb?.delete(invite.jobId);
          }
        } else if (isPreExistingMember || !isSameShare) {
          preserveJobIds.add(invite.jobId);
        } else {
          unprovenSameShareLiveFailJobIds.push(invite.jobId);
        }
      }
    }

    if (!isCurrentGen(input.gen)) return preserveJobIds;
    if (!isPreExistingMember) {
      const totalUnprovenSameShare =
        unprovenSameShareLiveFailJobIds.length
        + unprovenSameShareUsedJobIds.length
        + sameShareAlreadyUsedUnclaimedJobIds.length;
      const hasOtherUnknownOnShare = hasUnknownActiveMemberOnShare(
        input.share,
        currentState,
        manualSet,
        genKey,
      );
      const canClaimSoleInvite = totalUnprovenSameShare === 1 && !hasOtherUnknownOnShare;
      if (!canClaimSoleInvite) {
        for (const jobId of unprovenSameShareLiveFailJobIds) {
          preserveJobIds.add(jobId);
        }
        for (const jobId of unprovenSameShareUsedJobIds) {
          await deps.fence.handleInviteRevokeResult(jobId, 'used');
          preserveJobIds.add(jobId);
        }
        for (const jobId of sameShareAlreadyUsedUnclaimedJobIds) {
          preserveJobIds.add(jobId);
        }
      } else {
        for (const jobId of unprovenSameShareLiveFailJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
        for (const jobId of unprovenSameShareUsedJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
        for (const jobId of sameShareAlreadyUsedUnclaimedJobIds) lastActiveJobIdsFromPsb?.delete(jobId);
      }
    }

    return preserveJobIds;
  }

  async function reconcileLocalDesiredMembership(
    desired: PsbHubDesiredMembership,
    localProviders: readonly ProviderView[],
    localPluginEngines: readonly PluginEngineView[],
    gen: number,
    cleanedMemberKeys?: Set<string>,
    localHostRefreshState?: { refreshed: boolean },
  ): Promise<PsbHubReconcileReportItem | null> {
    if (!desired.cindyMemberId) return null;
    const provider = localProviders.find((item) => item.id === desired.localProviderId);
    const pluginEngine = localPluginEngines.find((item) => item.providerId === desired.localProviderId);
    if (desired.desiredAction === 'keep') {
      if (!localHostRefreshState || !localHostRefreshState.refreshed) {
        await deps.localShare.refreshHost('psb-join');
        if (!isCurrentGen(gen)) return null;
        if (localHostRefreshState) {
          localHostRefreshState.refreshed = true;
        }
      }
      const completeShares = readLocalCompleteOwnedSnapshot();
      const shares = completeShares ?? deps.localShare.getOwnedSnapshot();
      const share = findShareForDesiredMembership(shares, desired);
      const member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (!share || !member || (member.status as string) === 'removed') {
        if ((!share || !member) && completeShares === null) {
          deps.warn?.('Skipped local membership removal report because local provider share snapshot is incomplete', {
            sourceId: desired.sourceId,
            localProviderId: desired.localProviderId,
            personId: desired.personId,
            cindyMemberId: desired.cindyMemberId,
          });
          return null;
        }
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
      const healthyProvider = provider && !isProviderSnapshotDegraded(provider) ? provider : undefined;
      const healthyPluginEngine = pluginEngine && !isPluginEngineSnapshotDegraded(pluginEngine) ? pluginEngine : undefined;
      const expanded = expandAllowedWireModelsForTarget(
        healthyProvider,
        healthyPluginEngine,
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
      if (!isCurrentGen(gen)) return null;
      if (member.status === 'paused') {
        await deps.localShare.setMember(member.memberId, 'resume');
      }
      if (deps.localShare.getMemberNotes && deps.localShare.setMemberNote) {
        try {
          const notes = deps.localShare.getMemberNotes();
          const currentNote = Object.prototype.hasOwnProperty.call(notes, member.memberId)
            ? notes[member.memberId]
            : null;
          const noteToWrite = resolveMekaHubMemberNoteWrite({
            currentNote,
            desiredPersonName: desired.personName,
            displayName: member.displayName,
          });
          if (noteToWrite !== null) {
            if (!isCurrentGen(gen)) return null;
            await deps.localShare.setMemberNote(member.memberId, noteToWrite);
            if (!isCurrentGen(gen)) return null;
            cleanedMemberKeys?.add(memberNoteSweepKey('local', member.memberId));
          }
        } catch (error) {
          if (!isCurrentGen(gen)) return null;
          deps.warn?.('Failed to sync local provider share member note', {
            sourceId: desired.sourceId,
            memberId: member.memberId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const preserveJobIds = await revokeUnusedPendingInvitesForMember({
        sourceId: desired.sourceId,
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
      const completeShares = readLocalCompleteOwnedSnapshot();
      const share = findShareForDesiredMembership(completeShares ?? deps.localShare.getOwnedSnapshot(), desired);
      const member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (!share || !member) {
        if (completeShares === null) {
          deps.warn?.('Skipped local membership pause report because local provider share snapshot is incomplete', {
            sourceId: desired.sourceId,
            localProviderId: desired.localProviderId,
            personId: desired.personId,
            cindyMemberId: desired.cindyMemberId,
          });
          return null;
        }
      } else {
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
      const share = findShareForDesiredMembership(deps.localShare.getOwnedSnapshot(), desired);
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
      const shareIdForPolicy = share?.shareId ?? desired.cindyShareId;
      if (shareIdForPolicy) {
        await deps.fence.removePsbMemberPolicy(shareIdForPolicy, desired.cindyMemberId);
      }
      if (!isCurrentGen(gen)) return null;
      deps.localShare.notifyMemberReady(desired.localProviderId);
      return {
        sourceId: desired.sourceId,
        personId: desired.personId,
        cindyShareId: shareIdForPolicy,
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
    remoteOwnedByDevice: Map<string, RemoteOwnedShare[]>,
    desiredForSource: readonly PsbHubDesiredMembership[],
    tightenedSources: Set<string> | undefined,
    gen: number,
    cleanedMemberKeys?: Set<string>,
    failedRemoteOwnedDevices?: Set<string>,
    refreshedRemoteOwnedDevices?: Set<string>,
  ): Promise<PsbHubReconcileReportItem | null> {
    if (!desired.cindyMemberId) return null;
    const provider = remoteProvidersByDevice.get(desired.hostDeviceId)?.find((item) => item.id === desired.localProviderId);
    const pluginEngine = remotePluginEnginesByDevice
      .get(desired.hostDeviceId)
      ?.find((item) => item.providerId === desired.localProviderId);
    let ownedShares: RemoteOwnedShare[] | null = remoteOwnedByDevice.get(desired.hostDeviceId) ?? null;
    if (ownedShares === null && !failedRemoteOwnedDevices?.has(desired.hostDeviceId)) {
      ownedShares = await fetchRemoteOwnedShares(desired.hostDeviceId);
      if (!isCurrentGen(gen)) return null;
      if (ownedShares !== null) {
        remoteOwnedByDevice.set(desired.hostDeviceId, ownedShares);
        refreshedRemoteOwnedDevices?.add(desired.hostDeviceId);
      } else {
        failedRemoteOwnedDevices?.add(desired.hostDeviceId);
      }
    }
    let share = findShareForDesiredMembership(ownedShares, desired);

    if (desired.desiredAction === 'keep') {
      if (ownedShares === null) {
        return null;
      }
      let member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
      if (!share || !member) {
        if (failedRemoteOwnedDevices?.has(desired.hostDeviceId)) {
          return null;
        }
        if (!refreshedRemoteOwnedDevices?.has(desired.hostDeviceId)) {
          const refreshed = await fetchRemoteOwnedShares(desired.hostDeviceId);
          if (!isCurrentGen(gen)) return null;
          if (refreshed === null) {
            failedRemoteOwnedDevices?.add(desired.hostDeviceId);
            return null;
          }
          refreshedRemoteOwnedDevices?.add(desired.hostDeviceId);
          ownedShares = refreshed;
          remoteOwnedByDevice.set(desired.hostDeviceId, refreshed);
          share = findShareForDesiredMembership(ownedShares, desired);
          member = share?.members.find((entry) => entry.memberId === desired.cindyMemberId);
        }
      }
      if (!share && ownedShares.length === 0) {
        deps.warn?.('Skipped remote member_not_found report because remote owned share snapshot is empty', {
          sourceId: desired.sourceId,
          hostDeviceId: desired.hostDeviceId,
          localProviderId: desired.localProviderId,
          cindyShareId: desired.cindyShareId,
          personId: desired.personId,
        });
        return null;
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
      const healthyProvider = provider && !isProviderSnapshotDegraded(provider) ? provider : undefined;
      const healthyPluginEngine = pluginEngine && !isPluginEngineSnapshotDegraded(pluginEngine) ? pluginEngine : undefined;
      const expanded = expandAllowedWireModelsForTarget(
        healthyProvider,
        healthyPluginEngine,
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
      if (!isCurrentGen(gen)) return null;
      if (member.status === 'paused') {
        await runManagement(
          deps.remoteInvoke,
          desired.hostDeviceId,
          { action: 'manage-share', command: { action: 'set-member', memberId: desired.cindyMemberId, status: 'resume' } },
          deps.remoteInvoke,
        );
        if (!isCurrentGen(gen)) return null;
      }
      if (healthyProvider || healthyPluginEngine) {
        const psbMemberIds = new Set(
          desiredForSource.map((item) => item.cindyMemberId).filter((id): id is string => Boolean(id)),
        );
        const allowedUnion = new Set<string>(expanded);
        for (const sibling of desiredForSource) {
          if (sibling.desiredAction === 'keep' || sibling.desiredAction === 'need_invite') {
            for (const modelId of expandAllowedWireModelsForTarget(healthyProvider, healthyPluginEngine, sibling.openModelKeys, sibling.openWireModels) ?? []) {
              allowedUnion.add(modelId);
            }
          }
        }
        await tightenRemoteProviderLevelIfSafe(
          desired.hostDeviceId,
          desired.localProviderId,
          ownedShares.filter((item) => item.providerId === desired.localProviderId),
          psbMemberIds,
          [...allowedUnion],
          tightenedSources,
        );
      }
      const noteToWrite = resolveMekaHubMemberNoteWrite({
        currentNote: member.note,
        desiredPersonName: desired.personName,
        displayName: member.displayName,
      });
      if (noteToWrite !== null) {
        if (!isCurrentGen(gen)) return null;
        try {
          await runManagement(
            deps.remoteInvoke,
            desired.hostDeviceId,
            {
              action: 'manage-share',
              command: { action: 'set-member-note', memberId: desired.cindyMemberId, note: noteToWrite },
            },
            deps.remoteInvoke,
          );
          if (!isCurrentGen(gen)) return null;
          cleanedMemberKeys?.add(memberNoteSweepKey(desired.hostDeviceId, desired.cindyMemberId));
        } catch (error) {
          if (!isCurrentGen(gen)) return null;
          deps.warn?.('Failed to sync remote provider share member note', {
            sourceId: desired.sourceId,
            hostDeviceId: desired.hostDeviceId,
            memberId: desired.cindyMemberId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const preserveJobIds = await revokeUnusedPendingInvitesForMember({
        sourceId: desired.sourceId,
        share,
        member,
        personId: desired.personId,
        isLocalTarget: false,
        hostDeviceId: desired.hostDeviceId,
        remoteOwnedShares: ownedShares,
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
      if (!isCurrentGen(gen)) return null;
      await runManagement(
        deps.remoteInvoke,
        desired.hostDeviceId,
        { action: 'manage-share', command: { action: 'set-member', memberId: desired.cindyMemberId, status: 'pause' } },
        deps.remoteInvoke,
      ).catch(() => undefined);
      if (!isCurrentGen(gen)) return null;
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
      if (!isCurrentGen(gen)) return null;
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

  async function sweepLegacyPsbMemberNotes(
    remoteOwnedByDevice: ReadonlyMap<string, readonly RemoteOwnedShare[]>,
    cleanedMemberKeys: Set<string>,
    gen: number,
  ): Promise<void> {
    let failedCount = 0;
    const warnFailure = (meta: Record<string, unknown>) => {
      failedCount += 1;
      if (failedCount <= MAX_SWEEP_NOTE_WARN_PER_PASS) {
        deps.warn?.('Failed to sweep legacy PSB provider share member note', meta);
      }
    };

    if (deps.localShare.getMemberNotes && deps.localShare.setMemberNote) {
      let localNotes: Record<string, string> | null = null;
      try {
        localNotes = deps.localShare.getMemberNotes();
      } catch (error) {
        if (!isCurrentGen(gen)) return;
        warnFailure({
          scope: 'local',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (localNotes) {
        for (const share of deps.localShare.getOwnedSnapshot()) {
          for (const member of share.members) {
            if (!isCurrentGen(gen)) return;
            const key = memberNoteSweepKey('local', member.memberId);
            if (cleanedMemberKeys.has(key)) continue;
            const currentNote = Object.prototype.hasOwnProperty.call(localNotes, member.memberId)
              ? localNotes[member.memberId]
              : null;
            if (typeof currentNote !== 'string' || !currentNote.startsWith('PSB:')) continue;
            const noteToWrite = resolveMekaHubMemberNoteWrite({
              currentNote,
              desiredPersonName: null,
              displayName: member.displayName,
            });
            if (noteToWrite === null) continue;
            if (!isCurrentGen(gen)) return;
            try {
              await deps.localShare.setMemberNote(member.memberId, noteToWrite);
              if (!isCurrentGen(gen)) return;
              cleanedMemberKeys.add(key);
            } catch (error) {
              if (!isCurrentGen(gen)) return;
              warnFailure({
                scope: 'local',
                shareId: share.shareId,
                memberId: member.memberId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      }
    }

    for (const [hostDeviceId, shares] of remoteOwnedByDevice.entries()) {
      for (const share of shares) {
        for (const member of share.members) {
          if (!isCurrentGen(gen)) return;
          const key = memberNoteSweepKey(hostDeviceId, member.memberId);
          if (cleanedMemberKeys.has(key)) continue;
          const currentNote = member.note;
          if (typeof currentNote !== 'string' || !currentNote.startsWith('PSB:')) continue;
          const noteToWrite = resolveMekaHubMemberNoteWrite({
            currentNote,
            desiredPersonName: null,
            displayName: member.displayName,
          });
          if (noteToWrite === null) continue;
          if (!isCurrentGen(gen)) return;
          try {
            await runManagement(
              deps.remoteInvoke,
              hostDeviceId,
              {
                action: 'manage-share',
                command: { action: 'set-member-note', memberId: member.memberId, note: noteToWrite },
              },
              deps.remoteInvoke,
            );
            if (!isCurrentGen(gen)) return;
            cleanedMemberKeys.add(key);
          } catch (error) {
            if (!isCurrentGen(gen)) return;
            warnFailure({
              scope: 'remote',
              hostDeviceId,
              shareId: share.shareId,
              memberId: member.memberId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    }

    if (failedCount > MAX_SWEEP_NOTE_WARN_PER_PASS && isCurrentGen(gen)) {
      deps.warn?.('Additional legacy PSB member note sweep failures suppressed in this sync pass', {
        totalFailed: failedCount,
        suppressedCount: failedCount - MAX_SWEEP_NOTE_WARN_PER_PASS,
      });
    }
  }

  async function buildDevicesAndProviders(options: { refreshMySources?: boolean; gen?: number } = {}): Promise<{
    view: MekaProviderHubDevicesAndProvidersData;
    localProviders: readonly ProviderView[];
    localPluginEngines: readonly PluginEngineView[];
    remoteProvidersByDevice: Map<string, ProviderView[]>;
    remotePluginEnginesByDevice: Map<string, PluginEngineView[]>;
    remoteOwnedByDevice: Map<string, RemoteOwnedShare[]>;
    policyBlockedKeys: Set<string>;
    failedRemoteOwnedDevices: Set<string>;
  }> {
    const gen = options.gen;
    const state = deps.statePort.read();
    const hubEnabled = state?.hubEnabled === true;
    const localDevice = deps.getLocalDevice();
    let localProvidersOk = true;
    let localPluginEnginesOk = true;
    let remoteDevicesOk = true;
    const [localProviders, localPluginEngines, rawRemoteDevices] = await Promise.all([
      deps.listLocalProviders().catch(() => {
        localProvidersOk = false;
        return [] as ProviderView[];
      }),
      Promise.resolve()
        .then(() => deps.listLocalPluginEngines?.() ?? [])
        .catch(() => {
          localPluginEnginesOk = false;
          return [] as PluginEngineView[];
        }),
      deps.listRemoteDevices().catch(() => {
        remoteDevicesOk = false;
        return [] as DeviceLinkDeviceView[];
      }),
    ]);
    const localOwnedShares = deps.localShare.getOwnedSnapshot();
    const remoteDevices = rawRemoteDevices.filter(isDesktopRemoteDevice);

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
    const remoteOwnedByDevice = new Map<string, RemoteOwnedShare[]>();
    const policyBlockedKeys = new Set<string>();
    const failedRemoteOwnedDevices = new Set<string>();

    if (localDevice) {
      const localOwnedByProvider = groupOwnedSharesByProvider(localOwnedShares);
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
        if (eligibility.unshareableKind === 'policy') {
          policyBlockedKeys.add(selKey);
        }
        const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
        const models = extractProviderHubModels(provider);
        const share = pickPrimaryShareForProvider(localOwnedByProvider.get(provider.id), psbSource?.cindyShareId);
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
        if (eligibility.unshareableKind === 'policy') {
          policyBlockedKeys.add(selKey);
        }
        const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
        const models = extractPluginEngineHubModels(engine);
        const share = pickPrimaryShareForProvider(localOwnedByProvider.get(engine.providerId), psbSource?.cindyShareId);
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
      const cachedLocalSources = cachedMySources.filter((source) => source.hostDeviceId === localDevice.deviceId);
      for (const source of cachedLocalSources) {
        if (seenLocalIds.has(source.localProviderId)) continue;
        if (source.providerKind === 'plugin') {
          if (!localPluginEnginesOk) {
            seenLocalIds.add(source.localProviderId);
            items.push(mapCachedPsbSourceToProviderItem(source, '本机插件引擎列表暂不可用'));
          }
        } else if (!localProvidersOk) {
          seenLocalIds.add(source.localProviderId);
          items.push(mapCachedPsbSourceToProviderItem(source, '本机供应商列表暂不可用'));
        }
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
        ownedProbeFailed?: boolean;
        policyBlockedKeys?: string[];
      }> => {
        const cachedDeviceSources = cachedMySources.filter((source) => source.hostDeviceId === device.deviceId);
        if (!device.online) {
          if (cachedDeviceSources.length === 0) {
            return { deviceItem: null, deviceId: device.deviceId, ownedProbeFailed: true };
          }
          return {
            deviceId: device.deviceId,
            ownedProbeFailed: true,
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
            return { deviceItem: null, deviceId: device.deviceId, ownedProbeFailed: true };
          }
          return {
            deviceId: device.deviceId,
            ownedProbeFailed: true,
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

        const [providerRead, pluginEngineRead, remoteOwnedResult] = await Promise.all([
          fetchRemoteDeviceProviders(device.deviceId),
          fetchRemoteDevicePluginEngines(device.deviceId),
          fetchRemoteOwnedSharesWithStatus(device.deviceId),
        ]);
        const remotePluginEngines = pluginEngineRead.engines;
        const remoteOwned = remoteOwnedResult.shares;
        const remoteOwnedByProvider = groupOwnedSharesByProvider(remoteOwned);
        const devicePolicyBlockedKeys: string[] = [];

        const providers: MekaProviderHubPluginProviderItem[] = [];
        const seenRemoteIds = new Set<string>();
        for (const provider of providerRead.providers) {
          const selKey = sourceSelectionKey(device.deviceId, provider.id);
          const psbSource = psbByKey.get(selKey);
          const managed = Boolean(psbSource) || state?.selectedSources[selKey] === true;
          if (!shouldDisplayHubProvider(provider, managed)) continue;
          const isGroup = Boolean((provider as { group?: unknown }).group);
          const eligibility = evaluateProviderShareEligibility(provider, { isLocal: false, isGroup });
          if (eligibility.unshareableKind === 'policy') {
            devicePolicyBlockedKeys.push(selKey);
          }
          const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
          const models = extractProviderHubModels(provider);
          const share = pickPrimaryShareForProvider(remoteOwnedByProvider.get(provider.id), psbSource?.cindyShareId);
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
          if (eligibility.unshareableKind === 'policy') {
            devicePolicyBlockedKeys.push(selKey);
          }
          const shareEnabled = state?.selectedSources[selKey] ?? psbSource?.shareEnabled ?? false;
          const models = extractPluginEngineHubModels(engine);
          const share = pickPrimaryShareForProvider(remoteOwnedByProvider.get(engine.providerId), psbSource?.cindyShareId);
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
        for (const source of cachedDeviceSources) {
          if (seenRemoteIds.has(source.localProviderId)) continue;
          if (source.providerKind === 'plugin') {
            if (!pluginEngineRead.ok) {
              seenRemoteIds.add(source.localProviderId);
              providers.push(
                mapCachedPsbSourceToProviderItem(
                  source,
                  pluginEngineRead.reason ?? providerRead.reason ?? '远端设备暂不可达',
                ),
              );
            }
          } else if (!providerRead.remoteControlReady) {
            seenRemoteIds.add(source.localProviderId);
            providers.push(
              mapCachedPsbSourceToProviderItem(source, providerRead.reason ?? '远端设备暂不可达'),
            );
          }
        }

        if (providers.length === 0) {
          return {
            deviceId: device.deviceId,
            deviceItem: null,
            providers: providerRead.providers,
            pluginEngines: remotePluginEngines,
            owned: remoteOwned,
            ownedProbeFailed: remoteOwned === null,
            policyBlockedKeys: devicePolicyBlockedKeys,
          };
        }

        const remoteControlReady = (providerRead.remoteControlReady || remotePluginEngines.length > 0) && remoteOwned !== null;
        return {
          deviceId: device.deviceId,
          deviceItem: {
            deviceId: device.deviceId,
            deviceName: device.name,
            isLocal: false,
            isRemoteUpstream: true,
            online: true,
            remoteControlReady,
            remoteControlReason: remoteControlReady
              ? null
              : (providerRead.reason ?? (remoteOwned === null
                ? (remoteOwnedResult.reason ?? '远端设备不支持远程共享管理')
                : null)),
            providers,
          },
          providers: providerRead.providers,
          pluginEngines: remotePluginEngines,
          owned: remoteOwned,
          ownedProbeFailed: remoteOwned === null,
          policyBlockedKeys: devicePolicyBlockedKeys,
        };
      }),
    );

    const visibleRemoteDevices: MekaProviderHubPluginDeviceItem[] = [];
    const seenRemoteDeviceIds = new Set<string>();
    for (const entry of remoteProbeResults) {
      seenRemoteDeviceIds.add(entry.deviceId);
      if (entry.providers) {
        remoteProvidersByDevice.set(entry.deviceId, entry.providers);
      }
      if (entry.pluginEngines) {
        remotePluginEnginesByDevice.set(entry.deviceId, entry.pluginEngines);
      }
      if (entry.owned) {
        remoteOwnedByDevice.set(entry.deviceId, entry.owned);
      }
      if (entry.ownedProbeFailed) {
        failedRemoteOwnedDevices.add(entry.deviceId);
      }
      for (const key of entry.policyBlockedKeys ?? []) {
        policyBlockedKeys.add(key);
      }
      if (entry.deviceItem) {
        visibleRemoteDevices.push(entry.deviceItem);
      }
    }
    if (!remoteDevicesOk) {
      const cachedByRemoteDevice = new Map<string, PsbHubMySourcesResponse['sources']>();
      for (const source of cachedMySources) {
        if (localDevice && source.hostDeviceId === localDevice.deviceId) continue;
        if (seenRemoteDeviceIds.has(source.hostDeviceId)) continue;
        const list = cachedByRemoteDevice.get(source.hostDeviceId) ?? [];
        list.push(source);
        cachedByRemoteDevice.set(source.hostDeviceId, list);
      }
      for (const [hostDeviceId, cachedSources] of cachedByRemoteDevice.entries()) {
        failedRemoteOwnedDevices.add(hostDeviceId);
        visibleRemoteDevices.push({
          deviceId: hostDeviceId,
          deviceName: cachedSources[0]?.hostDeviceName ?? hostDeviceId,
          isLocal: false,
          isRemoteUpstream: true,
          online: false,
          remoteControlReady: false,
          remoteControlReason: '远端设备列表暂不可达',
          providers: cachedSources.map((source) => mapCachedPsbSourceToProviderItem(source, '远端设备列表暂不可达')),
        });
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
      policyBlockedKeys,
      failedRemoteOwnedDevices,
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
      policyBlockedKeys,
      failedRemoteOwnedDevices,
    } = await buildDevicesAndProviders({ refreshMySources: true, gen });
    if (!isCurrentGen(gen)) return view;

    const stateForRemoteObserve = deps.statePort.read() ?? state;
    const unclaimedRemoteProviderKeys = new Set<string>();
    for (const invite of Object.values(stateForRemoteObserve.pendingInvites)) {
      if (invite.state === 'link_used_unclaimed') {
        unclaimedRemoteProviderKeys.add(sourceSelectionKey(invite.hostDeviceId, invite.localProviderId));
      }
    }
    const remoteSharesToObserve: ProviderShareOwned[] = [];
    for (const [deviceId, shares] of remoteOwnedByDevice.entries()) {
      for (const share of shares) {
        if (unclaimedRemoteProviderKeys.has(sourceSelectionKey(deviceId, share.providerId))) {
          continue;
        }
        remoteSharesToObserve.push(share.hostDeviceId ? share : { ...share, hostDeviceId: deviceId });
      }
    }
    if (remoteSharesToObserve.length > 0) {
      await deps.fence.observeOwnedShares(remoteSharesToObserve);
      if (!isCurrentGen(gen)) return view;
    }

    if (!state.hubEnabled) {
      lastActiveJobIdsFromPsb = new Set();
      const reports: PsbHubReconcileReportItem[] = [];
      await cleanupExpiredInvites(state, new Set(), reports, remoteOwnedByDevice, gen, failedRemoteOwnedDevices);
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
        const liveModels = raw
          ? extractProviderHubModels(raw)
          : (rawEngine ? extractPluginEngineHubModels(rawEngine) : []);
        const cachedModels = cachedPsbSource
          ? (cachedPsbSource.models ?? [])
            .filter((model) => model.sourcePresent !== false)
            .map((model) => ({
              modelKey: model.modelKey,
              displayName: model.displayName,
              agents: model.agents,
            }))
          : [];
        const configuredShareEnabled = state.selectedSources[selKey] ?? providerItem.shareEnabled;
        const policyBlocked = policyBlockedKeys.has(selKey);
        const effectiveShareEnabled = device.online && hasLiveRaw && policyBlocked
          ? false
          : configuredShareEnabled;
        const models = hasLiveRaw && (liveModels.length > 0 || policyBlocked)
          ? liveModels
          : (cachedPsbSource ? cachedModels : liveModels);
        const effectiveRemoteControlReady = hasLiveRaw && device.remoteControlReady && providerItem.shareable;
        if (effectiveShareEnabled && (!effectiveRemoteControlReady || !providerItem.shareable)) {
          deps.warn?.('Preserving Meka Hub shareEnabled during degraded or transiently unavailable provider probe', {
            hostDeviceId: device.deviceId,
            localProviderId: providerItem.localProviderId,
            sourceId: providerItem.sourceId,
            hostOnline: device.online,
            hasLiveRaw,
            deviceRemoteControlReady: device.remoteControlReady,
            providerShareable: providerItem.shareable,
            reason: providerItem.unshareableReason ?? device.remoteControlReason ?? null,
          });
        }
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
          remoteControlReady: effectiveRemoteControlReady,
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
    lastActiveJobIdsFromPsb = new Set(activeJobIds);
    const reports: PsbHubReconcileReportItem[] = [];
    const tightenedRemoteSources = new Set<string>();
    const cleanedMemberKeys = new Set<string>();

    const desiredBySource = new Map<string, PsbHubDesiredMembership[]>();
    for (const item of syncResult.desiredMemberships) {
      const list = desiredBySource.get(item.sourceId) ?? [];
      list.push(item);
      desiredBySource.set(item.sourceId, list);
    }

    const localHostRefreshState = { refreshed: false };
    const refreshedRemoteOwnedDevices = new Set<string>();
    for (const desired of syncResult.desiredMemberships) {
      if (!isCurrentGen(gen)) return view;
      try {
        const isLocalTarget = desired.hostDeviceId === localDevice.deviceId;
        const report = isLocalTarget
          ? await reconcileLocalDesiredMembership(
            desired,
            localProviders,
            localPluginEngines,
            gen,
            cleanedMemberKeys,
            localHostRefreshState,
          )
          : await reconcileRemoteDesiredMembership(
            desired,
            remoteProvidersByDevice,
            remotePluginEnginesByDevice,
            remoteOwnedByDevice,
            desiredBySource.get(desired.sourceId) ?? [],
            tightenedRemoteSources,
            gen,
            cleanedMemberKeys,
            failedRemoteOwnedDevices,
            refreshedRemoteOwnedDevices,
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
    await sweepLegacyPsbMemberNotes(remoteOwnedByDevice, cleanedMemberKeys, gen);
    if (!isCurrentGen(gen)) return view;
    const freshStateForCleanup = deps.statePort.read() ?? state;
    await cleanupExpiredInvites(
      freshStateForCleanup,
      activeJobIds,
      reports,
      remoteOwnedByDevice,
      gen,
      failedRemoteOwnedDevices,
    );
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
          const knownSourceShareId =
            syncResult.sources.find((source) => source.sourceId === job.sourceId)?.cindyShareId
            ?? cachedMySources.find((source) => source.sourceId === job.sourceId)?.cindyShareId
            ?? null;
          await processRemotePendingInvite(
            job,
            freshStateBeforeInvites,
            remoteProvidersByDevice,
            remotePluginEnginesByDevice,
            remoteOwnedByDevice,
            desiredBySource.get(job.sourceId) ?? [],
            tightenedRemoteSources,
            gen,
            failedRemoteOwnedDevices,
            knownSourceShareId,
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
    const pendingInviteCount = countDisplayPendingInvites(state, lastActiveJobIdsFromPsb, now());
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
    lastActiveJobIdsFromPsb = null;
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
