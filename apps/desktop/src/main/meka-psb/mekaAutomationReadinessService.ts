import type {
  MekaAutomationReadinessError,
  MekaAutomationReadinessHeartbeat,
  MekaAutomationReadinessStatus,
  MekaAutoReviewSettings,
} from '../../shared/meka-automation-readiness.js';
import {
  mekaBearerHttpFailure,
  mekaCancelResponse,
  readMekaPsbModelScope,
  type MekaPsbModelAccessDeps,
  type MekaPsbModelScope,
} from './mekaPsbModelAccess.js';
import { mekaOperationErrorDetail, readMekaPsbHttpError, requestMekaAutomationResponse } from './mekaAutoReviewPsbClient.js';
import type { AutoReviewRouteReadiness } from './mekaAutoReviewRouteAdmission.js';

const HEARTBEAT_INTERVAL_MS = 45_000;
const FAILURE_BACKOFF_STEPS_MS = [10_000, 20_000, 30_000, 45_000] as const;
const REACHABLE_REFRESH_MIN_GAP_MS = 10_000;
const CHANGE_DEBOUNCE_MS = 250;
const REPORT_TIMEOUT_MS = 10_000;
const OFFLINE_TIMEOUT_MS = 1_500;
const READINESS_PATH = '/api/auto-review/automation-readiness';

type ReadinessFailure = { lastError: MekaAutomationReadinessError; lastErrorDetail: string };

interface ReadinessDeps extends MekaPsbModelAccessDeps {
  subscribeScopeChange(listener: () => void): () => void;
  readSettings(): MekaAutoReviewSettings;
  evaluateAutoReviewReadiness(settings: MekaAutoReviewSettings, signal: AbortSignal): Promise<AutoReviewRouteReadiness>;
  subscribeRouteChanges?(listener: () => void): () => void;
  subscribeRecovery?(listener: () => void): () => void;
}

async function postReadiness(
  deps: ReadinessDeps,
  scope: MekaPsbModelScope,
  payload: MekaAutomationReadinessHeartbeat,
  signal: AbortSignal,
  assertCurrent = () => {},
): Promise<ReadinessFailure | null> {
  const url = new URL(READINESS_PATH, scope.origin);
  const secrets = new Set<string>();
  const { response, authenticationError } = await requestMekaAutomationResponse(deps, scope, url, signal, assertCurrent,
    JSON.stringify(payload), secrets);
  if (!response) return { lastError: 'authentication', lastErrorDetail: authenticationError || 'PSB automation authentication unavailable' };
  const failure = mekaBearerHttpFailure(response, url);
  if (!failure || failure === 'redirect') {
    mekaCancelResponse(response);
    return failure ? { lastError: 'serviceUnavailable', lastErrorDetail: `PSB automation redirect rejected (HTTP ${response.status})` } : null;
  }
  const lastError = failure === 'unauthorized' || failure === 'forbidden' ? 'authentication'
    : failure === 'rate-limited' ? 'rateLimited' : 'serviceUnavailable';
  return { lastError, lastErrorDetail: await readMekaPsbHttpError(response, secrets) };
}

export function startMekaAutomationReadinessService(deps: ReadinessDeps) {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: AbortController | undefined;
  let pending: { revision: number; done: Promise<void> } | undefined;
  let reportQueued = false;
  let scopeKey: string | undefined;
  let revision = 0;
  let failureCount = 0;
  let lastReachableRefreshAt: number | undefined;
  let preferredEngine: MekaAutoReviewSettings['preferredEngine'] | undefined;
  let activeSlots = 0;
  let snapshot: Omit<MekaAutomationReadinessStatus, 'settings'> = emptySnapshot();

  function emptySnapshot() {
    return { lastReportedAt: null, lastSyncOk: false, lastError: null, lastErrorDetail: null, availableEngines: [] };
  }

  function getScope() {
    const scope = readMekaPsbModelScope(deps);
    if (scopeKey !== ('key' in scope ? scope.key : undefined)) {
      scopeKey = 'key' in scope ? scope.key : undefined;
      running?.abort();
      revision++;
      failureCount = 0;
      lastReachableRefreshAt = undefined;
      snapshot = emptySnapshot();
      preferredEngine = undefined;
    }
    return 'key' in scope ? scope : undefined;
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (disposed) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) reportQueued = true;
      else void startReport().done;
    }, delay);
    timer.unref();
  }

  function getStatus(): MekaAutomationReadinessStatus {
    getScope();
    const settings = deps.readSettings();
    return { ...snapshot, availableEngines: [...snapshot.availableEngines],
      settings: { ...settings, preferredEngine: preferredEngine ?? settings.preferredEngine } };
  }

  function makePayload(
    scope: MekaPsbModelScope, settings: MekaAutoReviewSettings, availableEngines: string[], online: boolean,
  ): MekaAutomationReadinessHeartbeat {
    return {
      deviceId: scope.auth.deviceId,
      online,
      automationEnabled: online && settings.enabled && availableEngines.includes(settings.preferredEngine),
      preferredEngine: settings.preferredEngine,
      availableEngines,
      activeSlots: online ? activeSlots : 0,
      maxSlots: settings.maxConcurrency,
    };
  }

  async function report() {
    const scope = getScope();
    if (!scope?.auth.deviceId) {
      schedule(HEARTBEAT_INTERVAL_MS);
      return;
    }
    const startedAt = Date.now();
    const reportingRevision = revision;
    const controller = new AbortController();
    const { signal } = controller;
    running = controller;
    let nextDelay = HEARTBEAT_INTERVAL_MS;
    let readiness: AutoReviewRouteReadiness | undefined;
    const deadline = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
    deadline.unref();
    const aborted = new Promise<ReadinessFailure>(resolve => {
      signal.addEventListener('abort', () => resolve({
        lastError: 'timeout', lastErrorDetail: `PSB automation readiness timed out (${REPORT_TIMEOUT_MS}ms)`,
      }), { once: true });
    });
    const send = async () => {
      const settings = deps.readSettings();
      readiness = await deps.evaluateAutoReviewReadiness(settings, signal);
      signal.throwIfAborted();
      if (reportingRevision !== revision) return null;
      return postReadiness(deps, scope, makePayload(scope, { ...settings, preferredEngine: readiness.preferredEngine }, readiness.availableEngines, true), signal, () => {
        if (reportingRevision !== revision) throw new Error('Auto-review settings changed');
      });
    };

    try {
      const failure = await Promise.race([aborted, send().catch((error): ReadinessFailure => ({
        lastError: 'network', lastErrorDetail: mekaOperationErrorDetail(error) || 'PSB automation readiness request failed',
      }))]);
      if (disposed || getScope()?.key !== scope.key || reportingRevision !== revision) return;
      preferredEngine = readiness?.preferredEngine;
      snapshot = { lastReportedAt: Date.now(), lastSyncOk: failure === null, lastError: failure?.lastError ?? null,
        lastErrorDetail: failure?.lastErrorDetail ?? null, availableEngines: readiness?.availableEngines ?? [] };
      if (failure) {
        nextDelay = FAILURE_BACKOFF_STEPS_MS[Math.min(failureCount, FAILURE_BACKOFF_STEPS_MS.length - 1)];
        failureCount++;
      } else {
        failureCount = 0;
        lastReachableRefreshAt = undefined;
        nextDelay = Math.max(0, HEARTBEAT_INTERVAL_MS - (Date.now() - startedAt));
      }
    } finally {
      clearTimeout(deadline);
      running = undefined;
      if (!timer) schedule(reportQueued || reportingRevision !== revision ? 0 : nextDelay);
      reportQueued = false;
    }
  }

  function startReport() {
    if (pending) return pending;
    getScope();
    pending = { revision, done: report().finally(() => { pending = undefined; }) };
    return pending;
  }

  async function reportNow(): Promise<MekaAutomationReadinessStatus> {
    const scope = getScope();
    if (disposed || !scope?.auth.deviceId) return getStatus();
    if (pending && pending.revision !== revision) await pending.done;
    if (disposed || getScope()?.key !== scope.key) return getStatus();
    if (!pending) {
      clearTimeout(timer);
      timer = undefined;
    }
    await startReport().done;
    return getStatus();
  }

  function settingsChanged(options?: { immediate?: boolean }) {
    revision++;
    failureCount = 0;
    lastReachableRefreshAt = undefined;
    preferredEngine = undefined;
    snapshot = { ...snapshot, lastSyncOk: false, lastError: null, lastErrorDetail: null, availableEngines: [] };
    if (options?.immediate) running?.abort();
    schedule(options?.immediate ? 0 : CHANGE_DEBOUNCE_MS);
  }

  function setActiveSlots(count: number) {
    const next = Number.isFinite(count) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(count))) : 0;
    if (disposed || activeSlots === next) return;
    activeSlots = next;
    if (snapshot.lastError !== 'rateLimited') schedule(CHANGE_DEBOUNCE_MS);
  }

  function notifyServerReachable() {
    const scope = getScope();
    if (disposed || !scope?.auth.deviceId || pending) return;
    const now = Date.now();
    const stale = snapshot.lastReportedAt === null || now - snapshot.lastReportedAt >= HEARTBEAT_INTERVAL_MS;
    if (!stale && (snapshot.lastSyncOk || !snapshot.lastError || snapshot.lastError === 'rateLimited')) return;
    if (lastReachableRefreshAt !== undefined && now - lastReachableRefreshAt < REACHABLE_REFRESH_MIN_GAP_MS) return;
    lastReachableRefreshAt = now;
    schedule(0);
  }

  const unsubscribe = deps.subscribeScopeChange(() => {
    getScope();
    schedule(CHANGE_DEBOUNCE_MS);
  });
  const unsubscribeRoutes = deps.subscribeRouteChanges?.(() => settingsChanged());
  const unsubscribeRecovery = deps.subscribeRecovery?.(() => settingsChanged({ immediate: true }));
  void startReport().done;

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    unsubscribeRoutes?.();
    unsubscribeRecovery?.();
    clearTimeout(timer);
    running?.abort();
    const scope = getScope();
    if (!scope?.auth.deviceId) return;
    const settings = deps.readSettings();
    const payload = makePayload(scope, { ...settings, preferredEngine: preferredEngine ?? settings.preferredEngine }, snapshot.availableEngines, false);
    void postReadiness(deps, scope, payload, AbortSignal.timeout(OFFLINE_TIMEOUT_MS)).catch(() => {});
  }

  return { getStatus, reportNow, settingsChanged, setActiveSlots, notifyServerReachable, dispose };
}
