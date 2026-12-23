import { DEFAULT_MEKA_AUTO_REVIEW_SETTINGS, type MekaAutomationReadinessStatus, type MekaAutoReviewSchedulerState,
  type MekaAutoReviewSessionOpenResult, type MekaAutoReviewSessionsByRunId, type MekaAutoReviewSettings } from '../../shared/meka-automation-readiness.js';
import type { PsbAutoReviewDeviceAvailability } from '../../shared/mekaAutoReviewRoutePolicy.js';
import { createLogger } from '../logger.js';
import { createMekaReviewConfirmationStore, targetScopeHash } from '../mcp-integrations/mekaReviewConfirmationStore.js';
import { createMekaAutoReviewPsbPort, mekaOperationErrorDetail } from './mekaAutoReviewPsbClient.js';
import type { ResolvedAutoReviewExecution } from './mekaAutoReviewRouteAdmission.js';
import { AutoReviewRouteUnavailable } from './mekaAutoReviewRouteAdmissionCore.js';
import { startMekaAutoReviewScheduler, type MekaAutoReviewSchedulerDeps } from './mekaAutoReviewScheduler.js';
import type { registerMekaAutomationReadinessIpc } from './mekaAutomationReadinessIpc.js';
import { readMekaPsbModelScope, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import { recordMekaReviewEvent, redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';
import { createMekaAutoReviewSessionsStore, type MekaAutoReviewHistoryScope } from './mekaAutoReviewSessionsCore.js';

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
  capacityNotice: string | null;
  lastPollAt: number | null;
  lastReportedAt: MekaAutomationReadinessStatus['lastReportedAt'];
  lastSyncOk: boolean;
  lastError: MekaAutomationReadinessStatus['lastError'];
  lastErrorDetail: string | null;
  sessionsByRunId?: MekaAutoReviewSessionsByRunId;
}

interface RuntimeDeps {
  psbAccess: MekaPsbModelAccessDeps;
  readiness: Pick<ReturnType<typeof registerMekaAutomationReadinessIpc>,
    'readSettings' | 'getStatusSnapshot' | 'setActiveSlots' | 'subscribeSettingsChange'> &
    Partial<Pick<ReturnType<typeof registerMekaAutomationReadinessIpc>, 'notifyServerReachable'>>;
  maker: MekaAutoReviewSchedulerDeps['sessionRunnerDeps']['maker'];
  registerAutoReviewSession?: MekaAutoReviewSchedulerDeps['sessionRunnerDeps']['registerAutoReviewSession'];
  reconcileInterruptedScheduleRuns?(activeSessionIds: ReadonlySet<string>, isCurrent: () => boolean): Promise<boolean>;
  readSessionModels?(sessionIds: readonly string[], isCurrent: () => boolean): Promise<Record<string, string> | null>;
  readSessionHistoryScope?(): MekaAutoReviewHistoryScope | null;
  openSession?(sessionId: string, isCurrent: () => boolean, signal: AbortSignal): Promise<MekaAutoReviewSessionOpenResult>;
  onSessionOverviewChanged?(snapshot: MekaAutoReviewRuntimeSnapshot, isCurrent: () => boolean): void;
  onSilentStopSettled: MekaAutoReviewSchedulerDeps['sessionRunnerDeps']['onSilentStopSettled'];
  isScopeBlocked(): boolean;
  subscribeScopeChange(listener: () => void): () => void;
  subscribeRouteChanges(listener: (source?: 'model' | 'device') => void): () => void;
  subscribeRecovery?(listener: (deviceId?: string) => void): () => void;
  isRemoteDeviceOnline?(deviceId: string): boolean | PsbAutoReviewDeviceAvailability;
  resolveAutoReviewExecution(settings: MekaAutoReviewSettings, signal: AbortSignal, avoid?: ReadonlySet<string>): Promise<ResolvedAutoReviewExecution>;
}

type RuntimeAccount = { key: string; dataOwnerId: string; psb: ReturnType<typeof createMekaAutoReviewPsbPort> };
let readSnapshot: (() => MekaAutoReviewRuntimeSnapshot) | undefined;
let wakeScheduler: (() => void) | undefined;
const statusListeners = new Set<(status: MekaAutoReviewRuntimeSnapshot) => void>();

export function nudgeMekaAutoReviewScheduler() {
  wakeScheduler?.();
}

export function subscribeMekaAutoReviewStatus(listener: (status: MekaAutoReviewRuntimeSnapshot) => void) {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

export function toMekaAutoReviewPanelReadinessUpdate(snapshot: MekaAutoReviewRuntimeSnapshot) {
  const {
    enabled, ready, reason, lastSyncOk, preferredEngine, modelLabel,
    activeSlots, maxConcurrency, schedulerState, lastSchedulerError, capacityNotice,
  } = snapshot;
  return {
    enabled,
    ...(enabled && reason !== 'route_checking' && { routeReady: ready }),
    reason,
    lastSyncOk,
    preferredEngine,
    modelLabel,
    activeSlots,
    maxConcurrency,
    schedulerState,
    lastSchedulerError,
    capacityNotice,
  };
}

export function getMekaAutoReviewRuntimeSnapshot(): MekaAutoReviewRuntimeSnapshot {
  return readSnapshot?.() ?? {
    enabled: false, running: false, ready: false, reason: 'stopped',
    preferredEngine: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS.preferredEngine, modelLabel: null, activeSlots: 0,
    maxConcurrency: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS.maxConcurrency,
    schedulerState: 'disabled', lastSchedulerError: null, capacityNotice: null, lastPollAt: null,
    lastReportedAt: null, lastSyncOk: false, lastError: null, lastErrorDetail: null,
  };
}

function routeKey(settings: MekaAutoReviewSettings): string {
  const { agentKind, providerId, model, effort, fastMode, agentDeviceId, modelGroup } = settings.modelSelection ?? {};
  return JSON.stringify([settings.preferredEngine, agentKind, providerId, model, effort, fastMode, agentDeviceId, modelGroup]);
}

function configuredPreferredEngine(settings: MekaAutoReviewSettings): MekaAutoReviewSettings['preferredEngine'] {
  const selected = settings.modelSelection?.agentKind;
  return selected === 'cc' ? 'claude-code' : selected ?? settings.preferredEngine;
}

export function startMekaAutoReviewRuntime(deps: RuntimeDeps) {
  const { readiness, psbAccess } = deps;
  const confirmations = createMekaReviewConfirmationStore();
  const issuedRuns = new WeakMap<Parameters<typeof confirmations.issueAutomationConfirmation>[0], { runId: string; token: string }>();
  let cached: RuntimeAccount | undefined;
  let admitted: { key: string; route: string; execution: ResolvedAutoReviewExecution } | undefined;
  let checking: { key: string; route: string; controller: AbortController } | undefined;
  let waitingForDevice: { key: string; route: string; deviceId?: string | null } | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let activeSlots = 0;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  let notifyScheduler = () => {};
  let routeError: string | null = null;
  let lastSchedulerError: string | null = null;
  let lastPollAt: number | null = null;
  let sessionPushTimer: ReturnType<typeof setTimeout> | undefined;
  let sessionPushScope: string | undefined;
  let lastSessionPush = 0;
  let reconciledOwnerScope: string | undefined;
  let backfilledOwnerScope: string | undefined;
  let lastEmittedStatusKey: string | undefined;
  const activeSessionIds = new Set<string>();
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

  const sessions = createMekaAutoReviewSessionsStore(() => !stopped && !deps.isScopeBlocked() ? deps.readSessionHistoryScope?.() ?? null : null,
    error => log.warn('Could not access automatic review session history · ' + mekaOperationErrorDetail(error)));

  function pushSessions(key: string, immediate: boolean) {
    const isCurrent = () => currentScope()?.key === key;
    const notify = deps.onSessionOverviewChanged;
    if (!isCurrent() || !notify) return;
    if (sessionPushScope !== key) {
      clearTimeout(sessionPushTimer);
      sessionPushTimer = undefined;
      lastSessionPush = 0;
      sessionPushScope = key;
    }
    const publish = () => {
      sessionPushTimer = undefined;
      if (!isCurrent()) return;
      lastSessionPush = Date.now();
      try {
        notify(getSnapshot(), isCurrent);
      } catch (error) {
        log.warn('Could not publish automatic review sessions · ' + mekaOperationErrorDetail(error));
      }
    };
    const remaining = lastSessionPush + 2_000 - Date.now();
    if (immediate || remaining <= 0) {
      clearTimeout(sessionPushTimer);
      publish();
    } else {
      sessionPushTimer ??= setTimeout(publish, remaining);
      sessionPushTimer.unref();
    }
  }

  async function openSession(sessionId: string, signal: AbortSignal, authorized: () => boolean): Promise<MekaAutoReviewSessionOpenResult> {
    const scope = deps.readSessionHistoryScope?.();
    const isCurrent = () => !stopped && !signal.aborted && authorized() && !!scope && !deps.isScopeBlocked()
      && deps.readSessionHistoryScope?.()?.ownerScope === scope.ownerScope;
    if (!isCurrent() || !sessions.owns(sessionId) || !deps.openSession) return 'permission_denied';
    const result = await deps.openSession(sessionId, isCurrent, signal);
    return isCurrent() ? result : 'permission_denied';
  }

  function clearStaleAccount(key: string | undefined) {
    if (cached && cached.key !== key) {
      cached = undefined;
      confirmations.reset();
      resetSchedulerStatus();
    }
  }

  function emitStatus() {
    const scope = currentScope();
    if (stopped || !scope) return;
    const status = getSnapshot();
    const key = JSON.stringify([
      scope.key, status.enabled, status.ready, status.reason, status.preferredEngine, status.modelLabel,
      status.activeSlots, status.maxConcurrency, status.schedulerState, status.lastSchedulerError,
      status.capacityNotice, status.lastSyncOk,
    ]);
    if (key === lastEmittedStatusKey) return;
    lastEmittedStatusKey = key;
    for (const listener of statusListeners) listener(status);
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
    const rawCapacityNotice = schedulerEnabled && scope ? scheduler.getCapacityNotice(scope.key) : null;
    const capacityNotice = rawCapacityNotice ? redactMekaReviewDiagnosticText(rawCapacityNotice, undefined, 2048) : null;
    const label = execution?.model ?? settings.modelSelection?.modelGroup ?? settings.modelSelection?.model;
    return {
      enabled: settings.enabled, running: ready, ready,
      reason: stopped ? 'stopped' : !settings.enabled ? 'disabled' : !scope ? 'account_unavailable'
        : ready ? null : checking ? 'route_checking' : 'route_unavailable',
      preferredEngine: execution?.engine ?? configuredPreferredEngine(settings),
      modelLabel: label ? redactMekaReviewDiagnosticText(label, undefined, 256) : null,
      activeSlots, maxConcurrency: settings.maxConcurrency, lastReportedAt, lastSyncOk, lastError,
      schedulerState: !schedulerEnabled ? 'disabled' : schedulerError ? 'error'
        : !ready ? 'disabled' : activeSlots > 0 ? 'running' : 'idle',
      lastSchedulerError: schedulerEnabled ? schedulerError : null,
      capacityNotice,
      lastPollAt: schedulerEnabled ? lastPollAt : null,
      lastErrorDetail: lastErrorDetail ?? routeError,
      ...(deps.readSessionHistoryScope && { sessionsByRunId: sessions.read() }),
    };
  }

  function reconcileInterruptedRuns() {
    if (stopped || deps.isScopeBlocked() || !deps.reconcileInterruptedScheduleRuns) return;
    const ownerScope = deps.readSessionHistoryScope?.()?.ownerScope ?? currentScope()?.key;
    if (!ownerScope || reconciledOwnerScope === ownerScope) return;
    reconciledOwnerScope = ownerScope;
    const isCurrent = () => !stopped && !deps.isScopeBlocked()
      && (deps.readSessionHistoryScope?.()?.ownerScope ?? currentScope()?.key) === ownerScope;
    void deps.reconcileInterruptedScheduleRuns(new Set(activeSessionIds), isCurrent).then(reconciled => {
      if (!reconciled && reconciledOwnerScope === ownerScope) reconciledOwnerScope = undefined;
    }, error => {
      if (reconciledOwnerScope === ownerScope) reconciledOwnerScope = undefined;
      log.warn('Could not reconcile interrupted automatic review runs · ' + mekaOperationErrorDetail(error));
    });
  }

  function backfillSessionModels() {
    if (stopped || deps.isScopeBlocked() || !deps.readSessionHistoryScope || !deps.readSessionModels) return;
    const ownerScope = deps.readSessionHistoryScope()?.ownerScope;
    if (!ownerScope || backfilledOwnerScope === ownerScope) return;
    const sessionIds = sessions.missingModelSessionIds();
    backfilledOwnerScope = ownerScope;
    if (sessionIds.length === 0) return;
    const isCurrent = () => !stopped && !deps.isScopeBlocked()
      && deps.readSessionHistoryScope?.()?.ownerScope === ownerScope;
    void deps.readSessionModels(sessionIds, isCurrent).then(models => {
      if (!isCurrent()) return;
      if (!models) {
        if (backfilledOwnerScope === ownerScope) backfilledOwnerScope = undefined;
        return;
      }
      const activeKey = currentScope()?.key;
      if (sessions.backfillModels(models) && activeKey) pushSessions(activeKey, true);
    }, error => {
      if (backfilledOwnerScope === ownerScope) backfilledOwnerScope = undefined;
      log.warn('Could not backfill automatic review session models · ' + mekaOperationErrorDetail(error));
    });
  }

  function refresh(force = false, modelRecovery = false) {
    const scope = currentScope();
    if (sessionPushScope !== scope?.key) {
      clearTimeout(sessionPushTimer);
      sessionPushTimer = undefined;
      sessionPushScope = undefined;
      lastSessionPush = 0;
    }
    const settings = readiness.readSettings();
    const route = routeKey(settings);
    clearStaleAccount(scope?.key);
    reconcileInterruptedRuns();
    backfillSessionModels();
    const retainAdmission = settings.enabled && scope && admitted?.key === scope.key && admitted.route === route;
    if (waitingForDevice?.key !== scope?.key || waitingForDevice?.route !== route || !settings.enabled) waitingForDevice = undefined;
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
      emitStatus();
      return;
    }
    const pending = { key: scope.key, route, controller: new AbortController() };
    checking = pending;
    if (!retainAdmission) {
      notifyScheduler();
      emitStatus();
    }
    void Promise.resolve().then(() => {
      pending.controller.signal.throwIfAborted();
      return deps.resolveAutoReviewExecution(settings, pending.controller.signal);
    }).then(execution => {
      if (checking !== pending || currentScope()?.key !== pending.key || routeKey(readiness.readSettings()) !== pending.route) return;
      checking = undefined;
      admitted = { key: pending.key, route: pending.route, execution };
      waitingForDevice = undefined;
      if (modelRecovery) scheduler.recover({ model: true });
      else notifyScheduler();
      emitStatus();
    }, error => {
      if (checking !== pending || currentScope()?.key !== pending.key || routeKey(readiness.readSettings()) !== pending.route) return;
      checking = undefined;
      if (error instanceof AutoReviewRouteUnavailable && error.reason === 'device-offline') {
        waitingForDevice = { key: pending.key, route: pending.route,
          deviceId: admitted?.execution.agentDeviceId ?? settings.modelSelection?.agentDeviceId ?? waitingForDevice?.deviceId };
      } else {
        waitingForDevice = undefined;
      }
      admitted = undefined;
      confirmations.reset();
      routeError = waitingForDevice ? '远程模型设备已离线，恢复在线后自动继续'
        : redactMekaReviewDiagnosticText(mekaOperationErrorDetail(error), undefined, 512);
      log.warn(`Automatic review route unavailable${routeError ? ` · ${routeError}` : ''}`);
      notifyScheduler();
      emitStatus();
      retryTimer = setTimeout(refresh, ROUTE_RETRY_MS);
      retryTimer.unref();
    });
  }

  const scheduler = startMekaAutoReviewScheduler({
    readSettings: readiness.readSettings,
    readAccountScope,
    readRunningAccountKey: () => waitingForDevice?.key === currentScope()?.key ? waitingForDevice?.key : undefined,
    subscribeChanges(listener) {
      notifyScheduler = listener;
      return () => { notifyScheduler = () => {}; };
    },
    resolveSessionExecution: deps.resolveAutoReviewExecution,
    sessionRunnerDeps: {
      maker: deps.maker,
      registerAutoReviewSession: deps.registerAutoReviewSession,
      onSilentStopSettled: deps.onSilentStopSettled,
      isRemoteDeviceOnline: deps.isRemoteDeviceOnline,
      async resolveExecution(engine, signal) {
        const route = await deps.resolveAutoReviewExecution(readiness.readSettings(), signal);
        if (route.engine !== engine) throw new Error('Automatic review execution engine changed');
        return { model: route.model, providerId: route.providerId, effort: route.reasoningEffort,
          fastMode: route.fastMode, agentDeviceId: route.agentDeviceId ?? undefined };
      },
      log,
    },
    onSessionChanged(key, runId, entry, update) {
      if (update === 'created') activeSessionIds.add(entry.sessionId);
      else if (update === 'finished') activeSessionIds.delete(entry.sessionId);
      if (currentScope()?.key !== key || !deps.readSessionHistoryScope) return;
      const lifecycle = update !== 'activity';
      const changed = sessions.record(runId, entry, lifecycle);
      if (lifecycle || changed) pushSessions(key, lifecycle);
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
      const message = run.taskKind === 'conflict_sync'
        ? (run.jiraKey ? `${run.jiraKey} Sync target branch and resolve conflicts` : 'Sync target branch and resolve conflicts')
        : (run.jiraKey ? `${run.jiraKey} Apply AI review fixes` : 'Apply AI review fixes');
      return account.psb.executeWorkspaceWriteback({ run, workspace, writebackId: run.writebackId, message, signal });
    },
    onActiveSlotsChanged(count) {
      activeSlots = count;
      readiness.setActiveSlots(count);
      emitStatus();
    },
    onStateChanged() {
      emitStatus();
    },
    onServerReachable() {
      readiness.notifyServerReachable?.();
    },
  });
  const subscriptions = [deps.subscribeScopeChange(() => refresh(true, true)), readiness.subscribeSettingsChange(() => refresh(true, true)),
    deps.subscribeRouteChanges(source => refresh(true, source !== 'device'))];
  if (deps.subscribeRecovery) {
    subscriptions.push(deps.subscribeRecovery(deviceId => {
      scheduler.recover();
      refresh(true, deviceId !== undefined && deviceId === (admitted?.execution.agentDeviceId ?? waitingForDevice?.deviceId));
    }));
  }
  readSnapshot = getSnapshot;
  const nudge = () => scheduler.nudge();
  wakeScheduler = nudge;
  refresh();

  function stop() {
    if (stopping) return stopping;
    stopped = true;
    if (wakeScheduler === nudge) wakeScheduler = undefined;
    for (const unsubscribe of subscriptions) unsubscribe();
    clearTimeout(retryTimer);
    clearTimeout(sessionPushTimer);
    checking?.controller.abort();
    checking = undefined;
    cached = undefined;
    reconciledOwnerScope = undefined;
    backfilledOwnerScope = undefined;
    activeSessionIds.clear();
    confirmations.reset();
    resetSchedulerStatus();
    stopping = scheduler.stop();
    return stopping;
  }

  return { hasActiveWork: () => activeSlots > 0, openSession, stop };
}
