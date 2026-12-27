import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import type { ProviderView } from '@cindy/model-providers';
import type {
  MobileCodexRateLimitsResult,
  MobileCodexRateLimitSnapshot,
  MobileCodexRateLimitWindow,
} from '@cindy/maker-shared/device-link-contract';
import { parsePluginQuotaWindowLabel } from '@cindy/maker-shared/plugin-engine-quota';
import { isShortQuotaWindow } from '@cindy/maker-shared/quota-pool-math';
import type { GhostHarnessUsage } from '@cindy/plugin-protocol';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { quotaSeverity, type QuotaSeverity } from '@/components/status/QuotaBar';
import { RESET_PENDING_MAX_MS } from '@/components/status/quotaResetRollup';
import { formatQuotaResetCountdown, quotaWindowLabel } from '@/components/status/usageCardModel';
import { shareAccountQuotaWindows } from '@/features/model-groups/providerAccountPools';
import { readPluginEngineUsage } from '@/hooks/pluginEngineUsage';
import {
  FIVE_HOUR_WINDOW_MINUTES,
  formatCompactTimeUntilReset,
  WEEKLY_WINDOW_MINUTES,
} from '@/lib/compactQuotaCountdown';
import { evaluateMekaHubSharedSourceState } from '@/lib/mekaProviderHubModel';
import {
  claudeModelFamily,
  type ClaudeSubscriptionUsageSnapshot,
} from '../../shared/claudeSubscriptionUsage';
import {
  normalizeMekaHubQuotaSummary,
  type MekaHubQuotaSummary,
  type MekaHubQuotaWindow,
  type MekaHubQuotaWindowKind,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../shared/mekaProviderHub';
import { pluginEngineKeyFromProviderId } from '../../shared/pluginEngines';
import { providerUsageReaderSource } from '../../shared/providerQuotaSource';
import {
  isOpenAiQuotaShare,
  type ProviderShareInsights,
  type ProviderShareQuotaAccount,
} from '../../shared/providerShareInsights';
import {
  DEFAULT_ACCOUNT_USAGE_SCOPE,
  SUBSCRIPTION_ACCOUNTS_CHANNEL,
  type SubscriptionAccountCommand,
  type SubscriptionCodexUsageBucket,
  type SubscriptionPoolView,
} from '../../shared/subscriptionAccounts';
import {
  isXaiWeeklyUsageCurrent,
  type XaiSubscriptionUsageSnapshot,
} from '../../shared/xaiSubscriptionUsage';

const QUOTA_CACHE_TTL_MS = 30_000;
const MAX_CONCURRENT_QUOTA_FETCHES = 4;
const MAX_QUOTA_WINDOWS = 32;

interface CachedSourceQuota {
  owner: DataOwnerGeneration;
  fetchedAt: number;
  summary: MekaHubQuotaSummary | null;
}

const sourceQuotaCache = new Map<string, CachedSourceQuota>();
const inFlightQuotaReads = new Map<string, Promise<MekaHubQuotaSummary | null>>();
let activeQuotaFetchCount = 0;
const pendingQuotaFetchQueue: Array<() => void> = [];

function runWithQuotaConcurrency<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      activeQuotaFetchCount++;
      task()
        .then(resolve, reject)
        .finally(() => {
          activeQuotaFetchCount--;
          const next = pendingQuotaFetchQueue.shift();
          if (next) next();
        });
    };
    if (activeQuotaFetchCount < MAX_CONCURRENT_QUOTA_FETCHES) {
      start();
    } else {
      pendingQuotaFetchQueue.push(start);
    }
  });
}

function cacheKeyForSource(owner: DataOwnerGeneration, source: MekaProviderHubSharedSource): string {
  return JSON.stringify([
    owner.dataOwnerId ?? '',
    owner.generation,
    source.sourceId,
    source.bindMode,
    source.cindyShareId ?? '',
    source.hostDeviceId,
    source.localProviderId,
  ]);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function epochSecondsToIso(seconds: number | null | undefined): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const ms = seconds >= 1e12 ? seconds : seconds * 1000;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function epochMsToIso(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseResetsAtMs(resetsAt: string | null | undefined): number | null {
  if (!resetsAt) return null;
  const ms = Date.parse(resetsAt);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function normalizeShareAccountWindows(
  account: ProviderShareQuotaAccount,
  nowMs: number,
): MekaHubQuotaWindow[] {
  const live = shareAccountQuotaWindows(account, nowMs);
  const windows: MekaHubQuotaWindow[] = [];
  for (const item of live) {
    if (!Number.isFinite(item.remainingPercent)) continue;
    windows.push({
      kind: item.kind,
      label: item.label ?? null,
      remainingPercent: clampPercent(item.remainingPercent),
      resetsAt: epochMsToIso(item.resetsAt),
      windowMinutes:
        typeof item.windowMinutes === 'number' && Number.isFinite(item.windowMinutes) && item.windowMinutes > 0
          ? Math.round(item.windowMinutes)
          : null,
      models: Array.isArray(item.models) ? [...item.models] : [],
    });
  }
  return windows;
}

function pickEarliestResetIso(resets: readonly (string | null)[], nowMs: number): string | null {
  let earliestMs: number | null = null;
  for (const iso of resets) {
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= nowMs) continue;
    if (earliestMs === null || ms < earliestMs) {
      earliestMs = ms;
    }
  }
  return earliestMs !== null ? new Date(earliestMs).toISOString() : null;
}

function aggregateQuotaSummaries(
  summaries: readonly MekaHubQuotaSummary[],
  nowMs: number,
  explicitAccountCount?: number,
): MekaHubQuotaSummary | null {
  const available = summaries.filter(
    (summary) => summary.state === 'available' && summary.windows.length > 0,
  );
  if (available.length === 0) return null;

  const accountCount = explicitAccountCount ?? available.length;
  let latestUpdatedAt = 0;
  for (const summary of available) {
    if (Number.isFinite(summary.updatedAt)) {
      latestUpdatedAt = Math.max(latestUpdatedAt, summary.updatedAt);
    }
  }
  const updatedAt = latestUpdatedAt > 0 ? latestUpdatedAt : nowMs;

  if (available.length === 1 && accountCount <= 1) {
    return {
      state: 'available',
      updatedAt,
      windows: available[0]!.windows,
    };
  }

  const grouped = new Map<
    string,
    {
      template: MekaHubQuotaWindow;
      percents: number[];
      resets: (string | null)[];
    }
  >();
  for (const summary of available) {
    for (const window of summary.windows) {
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
    const remainingPercent =
      entry.percents.length > 0
        ? clampPercent(entry.percents.reduce((sum, val) => sum + val, 0) / entry.percents.length)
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
  if (aggregated.length === 0) return null;
  return {
    state: 'available',
    updatedAt,
    windows: aggregated,
    ...(accountCount > 1 ? { accountCount } : {}),
  };
}

export function normalizeShareInsightsToQuotaSummary(
  insights: ProviderShareInsights | null | undefined,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!insights || typeof insights !== 'object') return null;
  if (insights.status?.quota === 'disabled' || insights.capabilities?.quota === false) {
    return {
      state: 'disabled',
      updatedAt: nowMs,
      windows: [],
    };
  }
  if (insights.status?.quota !== 'ready' || !insights.quota?.accounts?.length) {
    return null;
  }
  const readyAccounts = insights.quota.accounts.filter((account) => account.state === 'ready');
  if (readyAccounts.length === 0) return null;

  const accountSummaries: MekaHubQuotaSummary[] = [];
  for (const account of readyAccounts) {
    const windows = normalizeShareAccountWindows(account, nowMs);
    if (windows.length === 0) continue;
    const updatedAt =
      typeof account.updatedAt === 'number' && Number.isFinite(account.updatedAt) && account.updatedAt > 0
        ? account.updatedAt
        : nowMs;
    accountSummaries.push({
      state: 'available',
      updatedAt,
      windows,
    });
  }
  return aggregateQuotaSummaries(accountSummaries, nowMs, readyAccounts.length);
}

export function normalizePluginUsageToQuotaSummary(
  usage: GhostHarnessUsage | null | undefined,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!usage || !Array.isArray(usage.windows) || usage.windows.length === 0) return null;
  const windows: MekaHubQuotaWindow[] = [];
  for (const item of usage.windows) {
    if (!Number.isFinite(item.remainingPercent)) continue;
    const windowMinutes =
      typeof item.windowMinutes === 'number' && Number.isFinite(item.windowMinutes) && item.windowMinutes > 0
        ? Math.round(item.windowMinutes)
        : null;
    const models = Array.isArray(item.models) ? item.models.filter((id) => typeof id === 'string' && id.trim().length > 0) : [];
    const kind: MekaHubQuotaWindowKind = models.length > 0
      ? 'pool'
      : isShortQuotaWindow({ windowMinutes: windowMinutes ?? 0 })
        ? 'session'
        : 'week';
    windows.push({
      kind,
      label: typeof item.label === 'string' && item.label.trim().length > 0 ? item.label.trim() : null,
      remainingPercent: clampPercent(item.remainingPercent),
      resetsAt: epochMsToIso(item.resetsAt),
      windowMinutes,
      models,
    });
  }
  if (windows.length === 0) return null;
  return {
    state: 'available',
    updatedAt: typeof usage.updatedAt === 'number' && Number.isFinite(usage.updatedAt) ? usage.updatedAt : nowMs,
    windows,
  };
}

type CodexWindowLike = {
  usedPercent?: number;
  windowMinutes?: number | null;
  resetsAt?: number | null;
};

type CodexBucketLike = {
  limitId?: string | null;
  limitName?: string | null;
  updatedAt?: number | null;
  primary?: CodexWindowLike | null;
  secondary?: CodexWindowLike | null;
};

type CodexRateLimitsInput =
  | MobileCodexRateLimitsResult
  | {
      buckets?: Record<string, SubscriptionCodexUsageBucket | CodexBucketLike> | null;
      appServerBuckets?: Record<string, CodexBucketLike> | null;
      rateLimitsByLimitId?: Record<string, MobileCodexRateLimitSnapshot> | null;
      rateLimits?: MobileCodexRateLimitSnapshot | null;
      primary?: CodexWindowLike | null;
      secondary?: CodexWindowLike | null;
      limitId?: string | null;
      limitName?: string | null;
      updatedAt?: number | null;
    };

function appendCodexWindow(
  windows: MekaHubQuotaWindow[],
  window: MobileCodexRateLimitWindow | CodexWindowLike | null | undefined,
  fallbackKind: 'session' | 'week',
  fallbackMinutes: number,
  label: string | null,
  models: readonly string[],
): void {
  if (!window || typeof window.usedPercent !== 'number' || !Number.isFinite(window.usedPercent)) return;
  const windowMinutes =
    typeof window.windowMinutes === 'number' && Number.isFinite(window.windowMinutes) && window.windowMinutes > 0
      ? Math.round(window.windowMinutes)
      : fallbackMinutes;
  const kind: MekaHubQuotaWindowKind = label
    ? 'scoped'
    : isShortQuotaWindow({ windowMinutes })
      ? 'session'
      : fallbackKind;
  windows.push({
    kind,
    label,
    remainingPercent: clampPercent(100 - window.usedPercent),
    resetsAt: epochSecondsToIso(window.resetsAt),
    windowMinutes,
    models: [...models],
  });
}

export function normalizeCodexRateLimitsToQuotaSummary(
  result: CodexRateLimitsInput | null | undefined,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!result || typeof result !== 'object') return null;
  const raw = result as {
    buckets?: Record<string, CodexBucketLike> | null;
    appServerBuckets?: Record<string, CodexBucketLike> | null;
    rateLimitsByLimitId?: Record<string, CodexBucketLike> | null;
    rateLimits?: CodexBucketLike | null;
    primary?: CodexWindowLike | null;
    secondary?: CodexWindowLike | null;
    limitId?: string | null;
    limitName?: string | null;
    updatedAt?: number | null;
  };
  const bucketSource = raw.buckets ?? raw.rateLimitsByLimitId ?? raw.appServerBuckets;
  const buckets: Array<[string, CodexBucketLike]> =
    bucketSource && typeof bucketSource === 'object' && Object.keys(bucketSource).length > 0
      ? Object.entries(bucketSource)
      : raw.rateLimits
        ? [[raw.rateLimits.limitId ?? 'codex', raw.rateLimits]]
        : raw.primary || raw.secondary
          ? [[raw.limitId ?? 'codex', { limitId: raw.limitId, limitName: raw.limitName, primary: raw.primary, secondary: raw.secondary, updatedAt: raw.updatedAt }]]
          : [];
  if (buckets.length === 0) return null;
  const windows: MekaHubQuotaWindow[] = [];
  let latestUpdatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  for (const [limitId, bucket] of buckets) {
    if (!bucket || typeof bucket !== 'object') continue;
    if (typeof bucket.updatedAt === 'number' && Number.isFinite(bucket.updatedAt)) {
      latestUpdatedAt = Math.max(latestUpdatedAt, bucket.updatedAt);
    }
    const isDefaultBucket = !limitId || limitId === 'codex' || limitId === 'default';
    const label = isDefaultBucket ? null : (bucket.limitName?.trim() || limitId);
    appendCodexWindow(windows, bucket.primary, 'session', FIVE_HOUR_WINDOW_MINUTES, label, []);
    appendCodexWindow(windows, bucket.secondary, 'week', WEEKLY_WINDOW_MINUTES, label, []);
  }
  if (windows.length === 0) return null;
  return {
    state: 'available',
    updatedAt: latestUpdatedAt > 0 ? latestUpdatedAt : nowMs,
    windows,
  };
}

function normalizeClaudeSubscriptionToQuotaSummary(
  snapshot: ClaudeSubscriptionUsageSnapshot | null | undefined,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const windows: MekaHubQuotaWindow[] = [];
  if (snapshot.fiveHour && Number.isFinite(snapshot.fiveHour.utilization)) {
    windows.push({
      kind: 'session',
      label: null,
      remainingPercent: clampPercent(100 - snapshot.fiveHour.utilization),
      resetsAt: epochSecondsToIso(snapshot.fiveHour.resetsAt),
      windowMinutes: FIVE_HOUR_WINDOW_MINUTES,
      models: [],
    });
  }
  if (snapshot.sevenDay && Number.isFinite(snapshot.sevenDay.utilization)) {
    windows.push({
      kind: 'week',
      label: null,
      remainingPercent: clampPercent(100 - snapshot.sevenDay.utilization),
      resetsAt: epochSecondsToIso(snapshot.sevenDay.resetsAt),
      windowMinutes: WEEKLY_WINDOW_MINUTES,
      models: [],
    });
  }
  if (Array.isArray(snapshot.scoped)) {
    for (const item of snapshot.scoped) {
      if (!item || !Number.isFinite(item.utilization)) continue;
      windows.push({
        kind: 'scoped',
        label: item.modelDisplayName?.trim() || null,
        remainingPercent: clampPercent(100 - item.utilization),
        resetsAt: epochSecondsToIso(item.resetsAt),
        windowMinutes: WEEKLY_WINDOW_MINUTES,
        models: item.modelId ? [item.modelId] : [],
      });
    }
  }
  if (windows.length === 0) return null;
  return {
    state: 'available',
    updatedAt: typeof snapshot.updatedAt === 'number' && Number.isFinite(snapshot.updatedAt) ? snapshot.updatedAt : nowMs,
    windows,
  };
}

function normalizeXaiSubscriptionToQuotaSummary(
  snapshot: XaiSubscriptionUsageSnapshot | null | undefined,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  if (!isXaiWeeklyUsageCurrent(snapshot, nowMs) || typeof snapshot.creditUsagePercent !== 'number') {
    return null;
  }
  return {
    state: 'available',
    updatedAt: nowMs,
    windows: [
      {
        kind: 'week',
        label: snapshot.planLabel?.trim() || null,
        remainingPercent: clampPercent(100 - snapshot.creditUsagePercent),
        resetsAt: epochSecondsToIso(snapshot.resetsAt),
        windowMinutes: WEEKLY_WINDOW_MINUTES,
        models: [],
      },
    ],
  };
}

type BuiltinSubscriptionFamily = 'codex' | 'claude' | 'xai';

function resolveBuiltinSubscriptionFamily(
  source: MekaProviderHubSharedSource,
  liveProvider: ProviderView | undefined,
): BuiltinSubscriptionFamily | null {
  if (liveProvider) {
    const reader = providerUsageReaderSource(liveProvider);
    if (reader === 'codex' || reader === 'claude' || reader === 'xai') return reader;
  }
  if (source.providerKind !== 'subscription') return null;
  const id = source.localProviderId.trim().toLowerCase();
  if (isOpenAiQuotaShare(id) || id === 'openai-codex') return 'codex';
  if (id === 'anthropic' || id.startsWith('anthropic-') || id.includes('claude')) return 'claude';
  if (id === 'xai' || id.startsWith('xai-')) return 'xai';
  return null;
}

function findLiveProviderForSource(
  source: MekaProviderHubSharedSource,
  localProviders: readonly ProviderView[] | undefined,
  remoteGroups: readonly { deviceId: string; providers: readonly ProviderView[] }[] | undefined,
): ProviderView | undefined {
  if (source.bindMode === 'local_self') {
    return localProviders?.find((provider) => provider.id === source.localProviderId);
  }
  if (source.bindMode === 'own_device') {
    const group = remoteGroups?.find((candidate) => candidate.deviceId === source.hostDeviceId);
    return group?.providers.find((provider) => provider.id === source.localProviderId);
  }
  return undefined;
}

type ElectronQuotaApi = {
  providerShare?: {
    command?: (command: { action: 'insights'; shareId: string; includeUsage: boolean }) => Promise<unknown>;
  };
  subscriptionAccounts?: {
    command?: (command: SubscriptionAccountCommand) => Promise<unknown>;
  };
  deviceLink?: {
    invoke?: (deviceId: string, channel: string, args?: unknown[]) => Promise<unknown>;
  };
  maker?: {
    usage?: {
      getCodexRateLimits?: (providerId?: string) => Promise<MobileCodexRateLimitsResult>;
      getAccountUsage?: (agent: 'codex', providerId?: string) => Promise<unknown>;
      getClaudeSubscription?: (providerId?: string) => Promise<ClaudeSubscriptionUsageSnapshot | null>;
      getXaiSubscription?: (providerId?: string) => Promise<XaiSubscriptionUsageSnapshot | null>;
    };
  };
};

export function normalizeSubscriptionPoolToQuotaSummary(
  pool: SubscriptionPoolView | null | undefined,
  isPlugin: boolean,
  nowMs = Date.now(),
): MekaHubQuotaSummary | null {
  if (!pool || typeof pool !== 'object' || pool.configured !== true || !Array.isArray(pool.accounts)) {
    return null;
  }
  const activeReady = pool.accounts.filter((account) => !account.paused && account.status === 'ready');
  const candidates =
    activeReady.length > 0
      ? activeReady
      : pool.accounts.filter((account) => !account.paused && account.status === 'limited' && Boolean(account.usage));
  if (candidates.length === 0) return null;

  const accountSummaries: MekaHubQuotaSummary[] = [];
  for (const account of candidates) {
    const usage = account.usage as
      | (NonNullable<typeof account.usage> & { xai?: XaiSubscriptionUsageSnapshot })
      | undefined;
    if (!usage) continue;
    let normalized: MekaHubQuotaSummary | null = null;
    if (isPlugin || usage.plugin) {
      normalized = normalizePluginUsageToQuotaSummary(usage.plugin, nowMs);
    } else if (usage.codex) {
      normalized = normalizeCodexRateLimitsToQuotaSummary(usage.codex, nowMs);
    } else if (usage.claude) {
      normalized = normalizeClaudeSubscriptionToQuotaSummary(usage.claude, nowMs);
    } else if (usage.xai) {
      normalized = normalizeXaiSubscriptionToQuotaSummary(usage.xai, nowMs);
    }
    if (normalized) {
      accountSummaries.push(normalized);
    }
  }
  if (accountSummaries.length === 0) return null;
  return aggregateQuotaSummaries(accountSummaries, nowMs, accountSummaries.length);
}

async function fetchAccountPoolQuota(
  electronAPI: ElectronQuotaApi | undefined,
  source: MekaProviderHubSharedSource,
  isPlugin: boolean,
  nowMs: number,
): Promise<MekaHubQuotaSummary | null> {
  try {
    let rawPool: unknown = null;
    if (source.bindMode === 'local_self') {
      const command = electronAPI?.subscriptionAccounts?.command;
      if (!command) return null;
      rawPool = await command({ action: 'read', providerId: source.localProviderId });
    } else if (source.bindMode === 'own_device') {
      const invoke = electronAPI?.deviceLink?.invoke;
      if (!invoke) return null;
      rawPool = await invoke(source.hostDeviceId, SUBSCRIPTION_ACCOUNTS_CHANNEL, [
        { action: 'read', providerId: source.localProviderId },
      ]);
    } else {
      return null;
    }
    return normalizeSubscriptionPoolToQuotaSummary(
      rawPool as SubscriptionPoolView | null | undefined,
      isPlugin,
      nowMs,
    );
  } catch {
    return null;
  }
}

async function fetchSourceQuota(
  owner: DataOwnerGeneration,
  source: MekaProviderHubSharedSource,
  liveProvider: ProviderView | undefined,
): Promise<MekaHubQuotaSummary | null> {
  const nowMs = Date.now();
  const electronAPI = (window as unknown as { electronAPI?: ElectronQuotaApi }).electronAPI;

  if (source.bindMode === 'share') {
    if (!source.cindyShareId) return null;
    const command = electronAPI?.providerShare?.command;
    if (!command) return null;
    try {
      const result = (await command({
        action: 'insights',
        shareId: source.cindyShareId,
        includeUsage: false,
      })) as ProviderShareInsights | null;
      return normalizeShareInsightsToQuotaSummary(result, Date.now());
    } catch {
      return null;
    }
  }

  const isPlugin =
    source.providerKind === 'plugin' || pluginEngineKeyFromProviderId(source.localProviderId) !== null;
  const family = isPlugin ? null : resolveBuiltinSubscriptionFamily(source, liveProvider);

  if (isPlugin || family !== null) {
    const poolSummary = await fetchAccountPoolQuota(electronAPI, source, isPlugin, Date.now());
    if (poolSummary) return poolSummary;
  }

  if (isPlugin) {
    const engineKey = pluginEngineKeyFromProviderId(source.localProviderId) ?? source.localProviderId;
    const targetDeviceId = source.bindMode === 'local_self' ? null : source.hostDeviceId;
    try {
      const read = readPluginEngineUsage(owner, targetDeviceId, engineKey);
      const usage = await read.result;
      return normalizePluginUsageToQuotaSummary(usage, Date.now());
    } catch {
      return null;
    }
  }

  if (!family) return null;
  const providerId = source.localProviderId;

  if (source.bindMode === 'local_self') {
    try {
      if (family === 'codex') {
        const reader = electronAPI?.maker?.usage?.getCodexRateLimits;
        if (reader) {
          const result = providerId && providerId !== 'openai' ? await reader(providerId) : await reader();
          const normalized = normalizeCodexRateLimitsToQuotaSummary(result, nowMs);
          if (normalized) return normalized;
        }
        const fallbackReader = electronAPI?.maker?.usage?.getAccountUsage;
        if (!fallbackReader) return null;
        const fallbackResult = await fallbackReader('codex', providerId);
        return normalizeCodexRateLimitsToQuotaSummary(fallbackResult as CodexRateLimitsInput | null, nowMs);
      }
      if (family === 'claude') {
        const reader = electronAPI?.maker?.usage?.getClaudeSubscription;
        if (!reader) return null;
        const result = await reader(providerId);
        return normalizeClaudeSubscriptionToQuotaSummary(result, nowMs);
      }
      const reader = electronAPI?.maker?.usage?.getXaiSubscription;
      if (!reader) return null;
      const result = await reader(providerId);
      return normalizeXaiSubscriptionToQuotaSummary(result, nowMs);
    } catch {
      return null;
    }
  }

  const invoke = electronAPI?.deviceLink?.invoke;
  if (!invoke) return null;
  try {
    if (family === 'codex') {
      const args = providerId === 'openai' ? [providerId, DEFAULT_ACCOUNT_USAGE_SCOPE] : [providerId];
      try {
        const result = (await invoke(source.hostDeviceId, 'maker:usage:codex-rate-limits', args)) as
          | CodexRateLimitsInput
          | null;
        const normalized = normalizeCodexRateLimitsToQuotaSummary(result, nowMs);
        if (normalized) return normalized;
      } catch {
      }
      const fallbackArgs =
        providerId === 'openai'
          ? ['codex', providerId, DEFAULT_ACCOUNT_USAGE_SCOPE]
          : ['codex', providerId];
      const fallbackResult = (await invoke(source.hostDeviceId, 'maker:usage:account', fallbackArgs)) as
        | CodexRateLimitsInput
        | null;
      return normalizeCodexRateLimitsToQuotaSummary(fallbackResult, nowMs);
    }
    if (family === 'claude') {
      const args =
        providerId === 'anthropic' ? [providerId, false, DEFAULT_ACCOUNT_USAGE_SCOPE] : [providerId];
      const result = (await invoke(source.hostDeviceId, 'maker:usage:claude-subscription', args)) as
        | ClaudeSubscriptionUsageSnapshot
        | null;
      return normalizeClaudeSubscriptionToQuotaSummary(result, nowMs);
    }
    const result = (await invoke(source.hostDeviceId, 'maker:usage:xai-subscription', [providerId])) as
      | XaiSubscriptionUsageSnapshot
      | null;
    return normalizeXaiSubscriptionToQuotaSummary(result, nowMs);
  } catch {
    return null;
  }
}

function readEffectiveQuotaSummary(
  source: MekaProviderHubSharedSource,
  liveSummary: MekaHubQuotaSummary | null | undefined,
): MekaHubQuotaSummary | null {
  const fallback = source.quotaSummary ? normalizeMekaHubQuotaSummary(source.quotaSummary) : null;
  if (liveSummary?.state === 'disabled' || fallback?.state === 'disabled') {
    return {
      state: 'disabled',
      updatedAt: liveSummary?.updatedAt ?? fallback?.updatedAt ?? Date.now(),
      windows: [],
    };
  }
  if (liveSummary?.state === 'available' && liveSummary.windows.length > 0) {
    return liveSummary;
  }
  if (fallback?.state === 'available' && fallback.windows.length > 0) {
    return fallback;
  }
  return liveSummary ?? fallback;
}

export interface UseMekaHubSourceQuotasArgs {
  catalog: MekaProviderHubCatalogSnapshot;
  enabled: boolean;
  localProviders?: readonly ProviderView[];
  remoteGroups?: readonly { deviceId: string; providers: readonly ProviderView[] }[];
}

export interface UseMekaHubSourceQuotasResult {
  quotaBySourceId: ReadonlyMap<string, MekaHubQuotaSummary>;
  nowMs: number;
}

export function useMekaHubSourceQuotas({
  catalog,
  enabled,
  localProviders,
  remoteGroups,
}: UseMekaHubSourceQuotasArgs): UseMekaHubSourceQuotasResult {
  const [liveMap, setLiveMap] = useState<ReadonlyMap<string, MekaHubQuotaSummary | null>>(() => new Map());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const groupStatus = catalog.assignedGroup?.status ?? null;

  const activeSources = useMemo(() => {
    const deduped: MekaProviderHubSharedSource[] = [];
    const seen = new Set<string>();
    for (const source of catalog.sharedSources) {
      if (seen.has(source.sourceId)) continue;
      seen.add(source.sourceId);
      const state = evaluateMekaHubSharedSourceState(source, {
        isRemoteWorkspace: false,
        groupStatus,
      });
      if (state.kind === 'ready') {
        deduped.push(source);
      }
    }
    return deduped;
  }, [catalog.sharedSources, groupStatus]);

  useEffect(() => {
    if (!enabled || activeSources.length === 0) return;
    let cancelled = false;
    const owner = getDataOwnerGeneration();
    const now = Date.now();
    setNowMs(now);

    const immediateUpdates = new Map<string, MekaHubQuotaSummary | null>();
    const toFetch: MekaProviderHubSharedSource[] = [];

    for (const source of activeSources) {
      if (source.quotaSummary?.state === 'disabled') {
        immediateUpdates.set(source.sourceId, {
          state: 'disabled',
          updatedAt: source.quotaSummary.updatedAt,
          windows: [],
        });
        continue;
      }
      const key = cacheKeyForSource(owner, source);
      const cached = sourceQuotaCache.get(key);
      if (
        cached &&
        isDataOwnerGenerationCurrent(cached.owner) &&
        now - cached.fetchedAt < QUOTA_CACHE_TTL_MS
      ) {
        immediateUpdates.set(source.sourceId, cached.summary);
        continue;
      }
      toFetch.push(source);
    }

    if (immediateUpdates.size > 0) {
      setLiveMap((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const [sourceId, summary] of immediateUpdates) {
          if (next.get(sourceId) !== summary) {
            next.set(sourceId, summary);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }

    if (toFetch.length === 0) return;

    for (const source of toFetch) {
      const key = cacheKeyForSource(owner, source);
      let promise = inFlightQuotaReads.get(key);
      if (!promise) {
        const liveProvider = findLiveProviderForSource(source, localProviders, remoteGroups);
        promise = runWithQuotaConcurrency(() => fetchSourceQuota(owner, source, liveProvider))
          .then((summary) => {
            if (isDataOwnerGenerationCurrent(owner)) {
              sourceQuotaCache.set(key, { owner, fetchedAt: Date.now(), summary });
            }
            return summary;
          })
          .finally(() => {
            if (inFlightQuotaReads.get(key) === promise) {
              inFlightQuotaReads.delete(key);
            }
          });
        inFlightQuotaReads.set(key, promise);
      }

      void promise.then((summary) => {
        if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
        setNowMs(Date.now());
        setLiveMap((prev) => {
          if (prev.get(source.sourceId) === summary) return prev;
          const next = new Map(prev);
          next.set(source.sourceId, summary);
          return next;
        });
      });
    }

    return () => {
      cancelled = true;
    };
  }, [activeSources, enabled, localProviders, remoteGroups]);

  const quotaBySourceId = useMemo(() => {
    const result = new Map<string, MekaHubQuotaSummary>();
    for (const source of catalog.sharedSources) {
      if (result.has(source.sourceId)) continue;
      const effective = readEffectiveQuotaSummary(source, liveMap.get(source.sourceId));
      if (effective) {
        result.set(source.sourceId, effective);
      }
    }
    return result;
  }, [catalog.sharedSources, liveMap]);

  return { quotaBySourceId, nowMs };
}

export function resetMekaHubSourceQuotasCacheForTest(): void {
  sourceQuotaCache.clear();
  inFlightQuotaReads.clear();
  activeQuotaFetchCount = 0;
  pendingQuotaFetchQueue.length = 0;
}

export interface MekaHubResolvedQuotaWindow {
  readonly kind: MekaHubQuotaWindowKind;
  readonly label: string | null;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
  readonly resetsAtSec: number | null;
  readonly windowMinutes: number | null;
  readonly short: boolean;
  readonly severity: QuotaSeverity;
  readonly isExhausted: boolean;
  readonly resetPending: boolean;
}

export interface ResolvedMekaHubModelQuota {
  readonly primary: MekaHubResolvedQuotaWindow;
  readonly windows: readonly MekaHubResolvedQuotaWindow[];
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
  readonly resetsAtSec: number | null;
  readonly windowMinutes: number | null;
  readonly severity: QuotaSeverity;
  readonly isExhausted: boolean;
  readonly isShortTermLimited: boolean;
  readonly isShortTermLow: boolean;
  readonly resetPending: boolean;
}

function normalizedModelIdCandidates(
  wireModelId?: string | null,
  modelKey?: string | null,
): Set<string> {
  const candidates = new Set<string>();
  for (const raw of [wireModelId, modelKey]) {
    const trimmed = raw?.trim().toLowerCase();
    if (!trimmed) continue;
    candidates.add(trimmed);
    const slash = trimmed.lastIndexOf('/');
    if (slash >= 0 && slash < trimmed.length - 1) {
      candidates.add(trimmed.slice(slash + 1));
    }
  }
  return candidates;
}

function windowMatchesModelIds(window: MekaHubQuotaWindow, candidates: ReadonlySet<string>): boolean {
  if (window.models.length === 0 || candidates.size === 0) return false;
  for (const rawModel of window.models) {
    const normalized = rawModel.trim().toLowerCase();
    if (!normalized) continue;
    if (candidates.has(normalized)) return true;
    const slash = normalized.lastIndexOf('/');
    if (slash >= 0 && slash < normalized.length - 1 && candidates.has(normalized.slice(slash + 1))) {
      return true;
    }
  }
  return false;
}

function scopedWindowMatchesModel(
  window: MekaHubQuotaWindow,
  candidates: ReadonlySet<string>,
  displayName?: string | null,
): boolean {
  if (window.kind !== 'scoped' && window.kind !== 'pool') return false;
  const label = window.label?.trim().toLowerCase();
  if (!label) return false;
  for (const candidate of candidates) {
    const family = claudeModelFamily(candidate);
    if (family && label.includes(family)) return true;
    if (label.includes(candidate)) return true;
  }
  const normalizedDisplay = displayName?.trim().toLowerCase();
  if (normalizedDisplay) {
    const group = parsePluginQuotaWindowLabel(window.label ?? '').groupName?.trim().toLowerCase();
    if (group && normalizedDisplay.includes(group)) return true;
    const displayFamily = claudeModelFamily(normalizedDisplay);
    if (displayFamily && label.includes(displayFamily)) return true;
  }
  return false;
}

function toResolvedWindow(
  window: MekaHubQuotaWindow,
  nowMs: number,
): MekaHubResolvedQuotaWindow | null {
  if (typeof window.remainingPercent !== 'number' || !Number.isFinite(window.remainingPercent)) {
    return null;
  }
  const resetsAtMs = parseResetsAtMs(window.resetsAt);
  const expired = resetsAtMs !== null && resetsAtMs <= nowMs;
  if (expired && nowMs - resetsAtMs >= RESET_PENDING_MAX_MS) {
    return null;
  }
  const remainingPercent = Math.round(clampPercent(window.remainingPercent));
  const usedPercent = Math.max(0, Math.min(100, 100 - clampPercent(window.remainingPercent)));
  const short =
    window.kind === 'session' ||
    (window.windowMinutes !== null && window.windowMinutes > 0 && window.windowMinutes <= 6 * 60);
  return {
    kind: window.kind,
    label: window.label,
    remainingPercent,
    usedPercent,
    resetsAt: window.resetsAt,
    resetsAtSec: resetsAtMs !== null ? Math.floor(resetsAtMs / 1000) : null,
    windowMinutes: window.windowMinutes,
    short,
    severity: quotaSeverity(usedPercent),
    isExhausted: !expired && remainingPercent <= 0,
    resetPending: expired,
  };
}

function pickTightestWindow(
  list: readonly MekaHubResolvedQuotaWindow[],
): MekaHubResolvedQuotaWindow | undefined {
  return list.reduce<MekaHubResolvedQuotaWindow | undefined>(
    (best, item) => (!best || item.usedPercent >= best.usedPercent ? item : best),
    undefined,
  );
}

export function resolveMekaHubModelQuota(
  summary: MekaHubQuotaSummary | null | undefined,
  options: {
    wireModelId?: string | null;
    modelKey?: string | null;
    displayName?: string | null;
    isAcp?: boolean;
    nowMs: number;
  },
): ResolvedMekaHubModelQuota | null {
  if (!summary || summary.state !== 'available' || summary.windows.length === 0) return null;
  const candidates = normalizedModelIdCandidates(options.wireModelId, options.modelKey);
  const exactPoolMatches = summary.windows.filter((window) => windowMatchesModelIds(window, candidates));
  const wildcardWindows = summary.windows.filter(
    (window) => window.models.length === 0 && window.kind !== 'scoped',
  );
  const scopedMatches = summary.windows.filter(
    (window) =>
      window.models.length === 0 && scopedWindowMatchesModel(window, candidates, options.displayName),
  );

  let selectedRaw: MekaHubQuotaWindow[];
  if (exactPoolMatches.length > 0) {
    selectedRaw = options.isAcp ? exactPoolMatches : [...exactPoolMatches, ...wildcardWindows];
  } else if (scopedMatches.length > 0) {
    selectedRaw = options.isAcp ? scopedMatches : [...scopedMatches, ...wildcardWindows];
  } else {
    selectedRaw = wildcardWindows;
  }

  const dedupedRaw = selectedRaw.filter((item, index) => selectedRaw.indexOf(item) === index);
  const resolved = dedupedRaw
    .map((window) => toResolvedWindow(window, options.nowMs))
    .filter((item): item is MekaHubResolvedQuotaWindow => item !== null);
  if (resolved.length === 0) return null;

  const liveWindows = resolved.filter((item) => !item.resetPending);
  const pool = liveWindows.length > 0 ? liveWindows : resolved;
  const liveLong = pool.filter((item) => !item.short);
  const liveShort = pool.filter((item) => item.short);
  const longBest = pickTightestWindow(liveLong);
  const shortBest = pickTightestWindow(liveShort);

  let primary: MekaHubResolvedQuotaWindow;
  let isShortTermLimited = false;
  if (longBest) {
    if (shortBest && shortBest.isExhausted && longBest.remainingPercent > 0) {
      primary = shortBest;
      isShortTermLimited = true;
    } else {
      primary = longBest;
    }
  } else {
    primary = shortBest ?? pool[0]!;
    isShortTermLimited = primary.short && primary.isExhausted;
  }

  const isShortTermLow = Boolean(shortBest && !shortBest.isExhausted && shortBest.severity !== 'normal');
  return {
    primary,
    windows: resolved,
    remainingPercent: primary.remainingPercent,
    usedPercent: primary.usedPercent,
    resetsAt: primary.resetsAt,
    resetsAtSec: primary.resetsAtSec,
    windowMinutes: primary.windowMinutes,
    severity: primary.severity,
    isExhausted: primary.isExhausted,
    isShortTermLimited,
    isShortTermLow,
    resetPending: primary.resetPending,
  };
}

export interface MekaHubSourceQuotaSummaryItem {
  readonly source: MekaProviderHubSharedSource;
  readonly summary: MekaHubQuotaSummary;
  readonly windows: readonly MekaHubResolvedQuotaWindow[];
  readonly primary: MekaHubResolvedQuotaWindow | null;
  readonly hasExhausted: boolean;
  readonly hasShortTermLimited: boolean;
  readonly hasShortTermLow: boolean;
  readonly severity: QuotaSeverity;
}

export interface MekaHubQuotasRollup {
  readonly sources: readonly MekaHubSourceQuotaSummaryItem[];
  readonly hasAnyQuota: boolean;
  readonly hasExhausted: boolean;
  readonly hasLowWarning: boolean;
  readonly warningKind: 'limited' | 'low' | null;
  readonly lowestRemainingPercent: number | null;
}

export function summarizeMekaHubQuotas(
  sources: readonly MekaProviderHubSharedSource[],
  quotaBySourceId: ReadonlyMap<string, MekaHubQuotaSummary>,
  nowMs: number,
  groupStatus: 'open' | 'paused' | null = null,
): MekaHubQuotasRollup {
  const items: MekaHubSourceQuotaSummaryItem[] = [];
  const seen = new Set<string>();

  for (const source of sources) {
    if (seen.has(source.sourceId)) continue;
    seen.add(source.sourceId);
    const state = evaluateMekaHubSharedSourceState(source, {
      isRemoteWorkspace: false,
      groupStatus,
    });
    if (state.kind !== 'ready') continue;
    const summary = quotaBySourceId.get(source.sourceId);
    if (!summary || summary.state !== 'available' || summary.windows.length === 0) continue;
    const windows = summary.windows
      .map((window) => toResolvedWindow(window, nowMs))
      .filter((item): item is MekaHubResolvedQuotaWindow => item !== null);
    if (windows.length === 0) continue;
    const live = windows.filter((item) => !item.resetPending);
    const active = live.length > 0 ? live : windows;
    const primary = pickTightestWindow(active) ?? active[0] ?? null;
    const hasExhausted = active.some((item) => item.isExhausted);
    const hasShortTermLimited = active.some((item) => item.short && item.isExhausted);
    const hasShortTermLow = active.some((item) => item.short && !item.isExhausted && item.severity !== 'normal');
    const severity: QuotaSeverity = active.some((item) => item.severity === 'crit')
      ? 'crit'
      : active.some((item) => item.severity === 'warn')
        ? 'warn'
        : 'normal';
    items.push({
      source,
      summary,
      windows,
      primary,
      hasExhausted,
      hasShortTermLimited,
      hasShortTermLow,
      severity,
    });
  }

  const hasExhausted = items.some((item) => item.hasExhausted || item.hasShortTermLimited);
  const hasLowWarning = items.some(
    (item) => item.hasExhausted || item.hasShortTermLimited || item.hasShortTermLow || item.severity !== 'normal',
  );
  const warningKind: 'limited' | 'low' | null = hasExhausted ? 'limited' : hasLowWarning ? 'low' : null;
  const remainingValues = items
    .map((item) => item.primary?.remainingPercent)
    .filter((value): value is number => typeof value === 'number');
  const lowestRemainingPercent = remainingValues.length > 0 ? Math.min(...remainingValues) : null;

  return {
    sources: items,
    hasAnyQuota: items.length > 0,
    hasExhausted,
    hasLowWarning,
    warningKind,
    lowestRemainingPercent,
  };
}

export function formatMekaHubQuotaWindowTitle(
  window: Pick<MekaHubResolvedQuotaWindow, 'kind' | 'label' | 'windowMinutes'>,
  t: TFunction,
): string {
  if (window.label) return window.label;
  if (window.windowMinutes && window.windowMinutes > 0) {
    return quotaWindowLabel(window.windowMinutes, t);
  }
  if (window.kind === 'session') return t('quotaCard.fiveHourLabel');
  if (window.kind === 'week') return t('quotaCard.weeklyLabel');
  if (window.kind === 'scoped') return t('providerShare.insights.scoped');
  return t('providerShare.insights.quotaTitle');
}

export function formatMekaHubQuotaCompactWindow(
  window: MekaHubResolvedQuotaWindow,
  nowMs: number,
  t: TFunction,
): { countdown: string; percentage: string | null } {
  if (window.resetPending) {
    return { countdown: t('quotaCard.resetPending'), percentage: null };
  }
  const countdown =
    formatCompactTimeUntilReset(window.resetsAtSec, nowMs, t, window.windowMinutes) ??
    (window.windowMinutes && window.windowMinutes > 0
      ? quotaWindowLabel(window.windowMinutes, t)
      : window.short
        ? t('quotaCard.fiveHourLabel')
        : t('quotaCard.weeklyLabel'));
  return {
    countdown,
    percentage: `${window.remainingPercent}%`,
  };
}

export function formatMekaHubQuotaWindowLine(
  window: MekaHubResolvedQuotaWindow,
  nowMs: number,
  t: TFunction,
): string {
  const title = formatMekaHubQuotaWindowTitle(window, t);
  if (window.resetPending) {
    return [title, t('quotaCard.resetPending')].filter(Boolean).join(' · ');
  }
  const status = window.isExhausted
    ? t('quotaCard.exhausted')
    : t('quotaCard.remainingPercent', { percent: window.remainingPercent });
  const reset = formatQuotaResetCountdown(window.resetsAtSec, nowMs, t);
  return [title, status, reset].filter(Boolean).join(' · ');
}
