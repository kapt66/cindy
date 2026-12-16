import { createHash } from 'node:crypto';
import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutomationReadinessStatus, type MekaAutoReviewSchedulerState, type MekaAutoReviewSettings } from '../../shared/meka-automation-readiness.js';
import { createLogger } from '../logger.js';
import { createMekaReviewConfirmationStore, targetScopeHash } from '../mcp-integrations/mekaReviewConfirmationStore.js';
import { createMekaAutoReviewPsbPort, mekaOperationErrorDetail } from './mekaAutoReviewPsbClient.js';
import type { ResolvedAutoReviewExecution } from './mekaAutoReviewRouteAdmission.js';
import { startMekaAutoReviewScheduler, type MekaAutoReviewSchedulerDeps } from './mekaAutoReviewScheduler.js';
import type { registerMekaAutomationReadinessIpc } from './mekaAutomationReadinessIpc.js';
import { readMekaPsbModelScope, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import { recordMekaReviewEvent, redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';

const ROUTE_RETRY_MS = 30_000;
const WARNING_REPEAT_MS = 60_000;
const SCHEDULING_STATE_WARNING = 'Could not read automatic review scheduling state';
const logger = createLogger('mekaAutoReviewScheduler');

export interface MekaAutoReviewRuntimeSnapshot {
  enabled: boolean;
  running: boolean;
  ready: boolean;
  reason: 'disabled' | 'account_unavailable' | 'route_checking' | 'route_unavailable' | 'stopped' | null;
  preferredEngine: MekaAutoReviewSettings['preferredEngine'];
  modelLabel: string | null;
  activeSlots: number;
  maxConcurrency: number;
  schedulerState: MekaAutoReviewSchedulerState;
  lastSchedulerError: string | null;
  lastPollAt: number | null;
  lastReportedAt: MekaAutomationReadinessStatus['lastReportedAt'];
  lastSyncOk: boolean;
  lastError: MekaAutomationReadinessStatus['lastError'];
  lastErrorDetail: string | null;
}

interface RuntimeDeps {
  psbAccess: MekaPsbModelAccessDeps;
  readiness: Pick<ReturnType<typeof registerMekaAutomationReadinessIpc>,
    'readSettings' | 'getStatusSnapshot' | 'setActiveSlots' | 'subscribeSettingsChange'>;
  maker: MekaAutoReviewSchedulerDeps['sessionRunnerDeps']['maker'];
  onSilentStopSettled: MekaAutoReviewSchedulerDeps['sessionRunnerDeps']['onSilentStopSettled'];
  isScopeBlocked(): boolean;
  subscribeScopeChange(listener: () => void): () => void;
  subscribeRouteChanges(listener: () => void): () => void;
  resolveAutoReviewExecution(settings: MekaAutoReviewSettings, signal: AbortSignal): Promise<ResolvedAutoReviewExecution>;
}

type RuntimeAccount = { key: string; dataOwnerId: string; psb: ReturnType<typeof createMekaAutoReviewPsbPort> };
let readSnapshot: (() => MekaAutoReviewRuntimeSnapshot) | undefined;

export function getMekaAutoReviewRuntimeSnapshot(): MekaAutoReviewRuntimeSnapshot {
  return readSnapshot?.() ?? {
    enabled: false, running: false, ready: false, reason: 'stopped',
    preferredEngine: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS.preferredEngine, modelLabel: null, activeSlots: 0,
    maxConcurrency: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS.maxConcurrency,
    schedulerState: 'disabled', lastSchedulerError: null, lastPollAt: null,
    lastReportedAt: null, lastSyncOk: false, lastError: null, lastErrorDetail: null,
  };
}

function routeKey(settings: MekaAutoReviewSettings): string {
  const { agentKind, providerId, model, effort, fastMode, agentDeviceId, modelGroup } = settings.modelSelection ?? {};
  return JSON.stringify([settings.preferredEngine, agentKind, providerId, model, effort, fastMode, agentDeviceId, modelGroup]);
}

export function startMekaAutoReviewRuntime(deps: RuntimeDeps) {
  const { readiness, psbAccess } = deps;
  const confirmations = createMekaReviewConfirmationStore();
  const issuedRuns = new WeakMap<Parameters<typeof confirmations.issueAutomationConfirmation>[0], { runId: string; token: string }>();
  let cached: RuntimeAccount | undefined;
  let admitted: { key: string; route: string; execution: ResolvedAutoReviewExecution } | undefined;
  let checking: { key: string; route: string; controller: AbortController } | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let activeSlots = 0;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let notifyScheduler = () => {};
  let routeError: string | null = null;
  let lastSchedulerError: string | null = null;
  let lastPollAt: number | null = null;
  const lastWarnings = new Map<string, { message: string; at: number }>();

  const log = { warn(rawMessage: string) {
    const message = redactMekaReviewDiagnosticText(rawMessage, undefined, 2048);
    if (!stopped && rawMessage.startsWith(SCHEDULING_STATE_WARNING)) lastSchedulerError = message;
    const now = Date.now();
    const operation = rawMessage.split(' · ', 1)[0];
    const previous = lastWarnings.get(operation);
    if (previous?.message === message && now - previous.at < WARNING_REPEAT_MS) return;
    lastWarnings.set(operation, { message, at: now });
    logger.warn(message);
    recordMekaReviewEvent({ ts: new Date(now).toISOString(), source: 'ipc', action: 'auto-review-scheduler', ok: false, message });
  } };

  function currentScope() {
    if (stopped || deps.isScopeBlocked()) return null;
    const scope = readMekaPsbModelScope(psbAccess);
    return 'key' in scope && scope.auth.deviceId && scope.auth.dataOwnerId ? scope : null;
  }

  function clearStaleAccount(key: string | undefined) {
    if (cached && cached.key !== key) {
      cached = undefined;
      confirmations.reset();
      resetSchedulerStatus();
    }
  }

  function resetSchedulerStatus() {
    lastSchedulerError = null;
    lastPollAt = null;
    lastWarnings.clear();
  }

  function readAccountScope(): RuntimeAccount | null {
    const scope = currentScope();
    clearStaleAccount(scope?.key);
    const settings = readiness.readSettings();
    if (!settings.enabled || !scope?.auth.dataOwnerId || admitted?.key !== scope.key || admitted.route !== routeKey(settings)) return null;
    if (cached) return cached;
    const { key } = scope;
    const psb = createMekaAutoReviewPsbPort({ ...psbAccess, scope });
    async function trackRequest<T>(signal: AbortSignal, request: () => Promise<T>, poll = false): Promise<T> {
      const isCurrent = () => !signal.aborted && cached === account && currentScope()?.key === key;
      if (poll && isCurrent()) lastPollAt = Date.now();
      try {
        const result = await request();
        if (poll && isCurrent()) lastSchedulerError = null;
        return result;
      } catch (error) {
        if (isCurrent()) lastSchedulerError = redactMekaReviewDiagnosticText(mekaOperationErrorDetail(error), undefined, 2048);
        throw error;
      }
    }
    const account: RuntimeAccount = { key, dataOwnerId: scope.auth.dataOwnerId, psb: {
      ...psb,
      listClaimable: signal => trackRequest(signal, () => psb.listClaimable(signal), true),
      claim: (candidate, signal) => trackRequest(signal, () => psb.claim(candidate, signal)),
    } };
    return cached = account;
  }

  function getSnapshot(): MekaAutoReviewRuntimeSnapshot {
    const { lastReportedAt, lastSyncOk, lastError, lastErrorDetail } = readiness.getStatusSnapshot();
    const settings = readiness.readSettings();
    const scope = currentScope();
    const execution = admitted?.key === scope?.key && admitted?.route === routeKey(settings) ? admitted?.execution : undefined;
    const ready = Boolean(!stopped && settings.enabled && scope && execution);
    const schedulerEnabled = !stopped && settings.enabled && Boolean(scope);
    const workspaceError = scope && scheduler.getWorkspaceError(scope.key);
    const schedulerError = workspaceError ? redactMekaReviewDiagnosticText(workspaceError, undefined, 2048) : lastSchedulerError;
    const label = execution?.model ?? settings.modelSelection?.modelGroup ?? settings.modelSelection?.model;
    return {
      enabled: settings.enabled, running: ready, ready,
      reason: stopped ? 'stopped' : !settings.enabled ? 'disabled' : !scope ? 'account_unavailable'
        : ready ? null : checking ? 'route_checking' : 'route_unavailable',
      preferredEngine: execution?.engine ?? settings.preferredEngine,
      modelLabel: label ? redactMekaReviewDiagnosticText(label, undefined, 256) : null,
      activeSlots, maxConcurrency: settings.maxConcurrency, lastReportedAt, lastSyncOk, lastError,
      schedulerState: !schedulerEnabled ? 'disabled' : schedulerError ? 'error'
        : !ready ? 'disabled' : activeSlots > 0 ? 'running' : 'idle',
      lastSchedulerError: schedulerEnabled ? schedulerError : null,
      lastPollAt: schedulerEnabled ? lastPollAt : null,
      lastErrorDetail: lastErrorDetail ?? routeError,
    };
  }

  function refresh(force = false) {
    const scope = currentScope();
    const settings = readiness.readSettings();
    const route = routeKey(settings);
    clearStaleAccount(scope?.key);
    const retainAdmission = settings.enabled && scope && admitted?.key === scope.key && admitted.route === route;
    if (settings.enabled && scope && !force && (
      (checking?.key === scope.key && checking.route === route) || retainAdmission)) {
      notifyScheduler();
      return;
    }
    checking?.controller.abort();
    checking = undefined;
    clearTimeout(retryTimer);
    if (!retainAdmission) {
      admitted = undefined;
      confirmations.reset();
      routeError = null;
      resetSchedulerStatus();
    }
    if (!settings.enabled || !scope) {
      notifyScheduler();
      return;
    }
    const pending = { key: scope.key, route, controller: new AbortController() };
    checking = pending;
    if (!retainAdmission) notifyScheduler();
    void Promise.resolve().then(() => {
      pending.controller.signal.throwIfAborted();
      return deps.resolveAutoReviewExecution(settings, pending.controller.signal);
    }).then(execution => {
      if (checking !== pending || currentScope()?.key !== pending.key || routeKey(readiness.readSettings()) !== pending.route) return;
      checking = undefined;
      admitted = { key: pending.key, route: pending.route, execution };
      notifyScheduler();
    }, error => {
      if (checking !== pending || currentScope()?.key !== pending.key || routeKey(readiness.readSettings()) !== pending.route) return;
      checking = undefined;
      admitted = undefined;
      confirmations.reset();
      routeError = redactMekaReviewDiagnosticText(mekaOperationErrorDetail(error), undefined, 512);
      log.warn(`Automatic review route unavailable${routeError ? ` · ${routeError}` : ''}`);
      notifyScheduler();
      retryTimer = setTimeout(refresh, ROUTE_RETRY_MS);
      retryTimer.unref();
    });
  }

  const scheduler = startMekaAutoReviewScheduler({
    readSettings: readiness.readSettings,
    readAccountScope,
    subscribeChanges(listener) {
      notifyScheduler = listener;
      return () => { notifyScheduler = () => {}; };
    },
    resolveSessionExecution: deps.resolveAutoReviewExecution,
    sessionRunnerDeps: {
      maker: deps.maker,
      onSilentStopSettled: deps.onSilentStopSettled,
      async resolveExecution(engine, signal) {
        const route = await deps.resolveAutoReviewExecution(readiness.readSettings(), signal);
        if (route.engine !== engine) throw new Error('Automatic review execution engine changed');
        return { model: route.model, providerId: route.providerId, effort: route.reasoningEffort,
          fastMode: route.fastMode, agentDeviceId: route.agentDeviceId ?? undefined };
      },
      log,
    },
    confirmations: {
      issueAutomationConfirmation(target, options) {
        if (readAccountScope()?.dataOwnerId !== target.dataOwnerId) throw new Error('Automatic review account changed');
        const token = confirmations.issueAutomationConfirmation(target, options);
        issuedRuns.set(target, { runId: options.runId, token });
        return token;
      },
    },
    async publishViaUnifiedMekaSubmit({ run, workspace, confirmationToken, signal }) {
      signal.throwIfAborted();
      const account = readAccountScope();
      const target = workspace.confirmationTarget;
      const issued = target && issuedRuns.get(target);
      if (!account || !target || target.dataOwnerId !== account.dataOwnerId || issued?.runId !== run.runId || issued.token !== confirmationToken) {
        throw new Error('Invalid automatic review writeback scope');
      }
      const claim = confirmations.claim(confirmationToken, { ...target, targetScopeHash: targetScopeHash(target) },
        { jiraKey: run.jiraKey, reviewers: [...run.reviewers] }, false);
      if (!claim || !confirmations.consume(claim, false)) throw new Error('Automatic review writeback confirmation is unavailable');
      issuedRuns.delete(target);
      const writebackId = createHash('sha256').update(confirmationToken).digest('hex');
      return account.psb.executeWorkspaceWriteback({ run, workspace, writebackId, message: `${run.jiraKey} Apply AI review fixes`, signal });
    },
    onActiveSlotsChanged(count) {
      activeSlots = count;
      readiness.setActiveSlots(count);
    },
  });
  const subscriptions = [deps.subscribeScopeChange(() => refresh()), readiness.subscribeSettingsChange(() => refresh()),
    deps.subscribeRouteChanges(() => refresh(true))];
  readSnapshot = getSnapshot;
  refresh();

  function stop() {
    if (stopping) return stopping;
    stopped = true;
    for (const unsubscribe of subscriptions) unsubscribe();
    clearTimeout(retryTimer);
    checking?.controller.abort();
    checking = undefined;
    cached = undefined;
    confirmations.reset();
    resetSchedulerStatus();
    stopping = scheduler.stop();
    return stopping;
  }

  return { hasActiveWork: () => activeSlots > 0, stop };
}
