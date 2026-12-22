import type { Effort, EngineKind } from '@cindy/maker-core';
import {
  MEKA_AUTO_REVIEW_MAX_CONCURRENCY,
  MEKA_AUTO_REVIEW_MIN_CONCURRENCY,
  type MekaAutoReviewRunSessionEntry,
  type MekaAutoReviewSettings,
} from '../../shared/meka-automation-readiness.js';
import type { ResolvedAutoReviewExecution } from './mekaAutoReviewRouteAdmission.js';
import { isPsbSessionHeaderTransport, sanitizePsbRuntimeMeta, type PsbRuntimeMeta } from '../../shared/psb-remote-workspace.js';
import { MekaAutoReviewPsbHttpError, mekaOperationErrorDetail } from './mekaAutoReviewPsbClient.js';
import type {
  AutomationReviewConfirmationTarget,
  createMekaReviewConfirmationStore,
} from '../mcp-integrations/mekaReviewConfirmationStore.js';
import {
  runMekaAutoReviewSession,
  type MekaAutoReviewSessionInput,
  type MekaAutoReviewSessionResult,
  type MekaAutoReviewSessionRunnerDeps,
} from './mekaAutoReviewSessionRunner.js';
import {
  autoReviewExecutionKey, classifyAutoReviewFault, faultReport, isRetryableHeartbeatError, isRetryablePsbError, psbReleaseBackoff, psbStatusBackoff,
  retryAutoReviewPsb, withAutoReviewDeadline, type AutoReviewFaultCode,
} from './mekaAutoReviewRecovery.js';

const SCAN_INTERVAL_MS = 10_000;
const WORKSPACE_RETRY_MS = 30_000;
const CAPACITY_RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const;
const CAPACITY_RETRY_JITTER_MS = 2_000;
const LEASE_HEARTBEAT_MS = 15_000;
const LEASE_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000, 15_000];
const LEASE_REQUEST_TIMEOUT_MS = 2_500;
const CIRCUIT_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
const TOKEN_CONFLICT_DELAYS_MS = [30_000, 60_000] as const;
const INVALID_CLAIM_DELAYS_MS = [15_000, 30_000, 60_000, 120_000] as const;
const STATUS_REQUEST_TIMEOUT_MS = 5_000;
const SESSION_TIMEOUT_MS = 15 * 60_000;

type RunAction = 'pending_review' | 'pending_fix' | 'updating_submission';
type MekaAutoReviewTaskKind = 'review' | 'conflict_sync';
type SessionPhase = MekaAutoReviewSessionInput['phase'];
type SessionRun = { runId: string; action: 'pending_review' | 'pending_fix'; taskKind?: MekaAutoReviewTaskKind };
type LiveStep = 'starting_session' | 'writing_back' | 'ai_first_review' | 'ai_fixing' | 'ai_re_review' | 'updating_submission';
type SessionLaunch = Pick<MekaAutoReviewSessionInput, 'mcpServer' | 'systemPrompt' | 'turnPrompt' | 'jiraKey' | 'round' | 'submissionTitle' | 'taskKind'> & {
  liveStep?: Extract<LiveStep, 'ai_first_review' | 'ai_fixing' | 'ai_re_review'>;
};
type LiveActivity = { liveDetail: string; liveActivityAt: number };
const engineLabels: Record<EngineKind, string> = { 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi', acp: 'ACP' };
type PublishRun = { runId: string; action: 'updating_submission'; jiraKey: string; reviewers: readonly string[]; writebackId?: string; taskKind?: MekaAutoReviewTaskKind };
export type MekaAutoReviewRun = SessionRun | PublishRun;
export type MekaAutoReviewCandidate = { runId: string; action: RunAction; taskKind?: MekaAutoReviewTaskKind };
export type MekaAutoReviewLease = { token: string; attemptId: string };
export type MekaAutoReviewLeaseLossCode = 'LEASE_SUPERSEDED' | 'LEASE_LOST';
export type MekaAutoReviewHeartbeatResult =
  | { readonly owned: true }
  | {
    readonly owned: false;
    readonly superseded: boolean;
    readonly code?: MekaAutoReviewLeaseLossCode;
    readonly reason?: string;
  };
export type MekaAutoReviewClaim = { run: MekaAutoReviewRun; lease: MekaAutoReviewLease };
export interface MekaAutoReviewWorkspace {
  workspaceId: string;
  psbRemoteHostId: string;
  workingDir: string;
  omittedContextCount?: number;
  includedContextCount?: number;
  confirmationTarget?: AutomationReviewConfirmationTarget;
}

type WorkspaceDisposition = 'retain' | 'release';
type AttemptResult = { reported: false } | { reported: true; workspaceDisposition: WorkspaceDisposition };
export type MekaAutoReviewPublishReceipt = {
  kind: 'success' | 'no_changes' | 'baseline_drift' | 'exclusive_lock' | 'failure';
  revision?: string;
  code?: string;
  writebackCommit?: string;
  writebackId?: string;
  writebackRevision?: string;
  expectedAuthor?: string;
  detail?: string;
};
type SessionFailure = NonNullable<MekaAutoReviewSessionResult['fallbackReason']>;
type Failure = {
  reason: SessionFailure | 'lease_lost' | 'publish_report_failed' | 'invalid_claim' | 'prepare_workspace_failed';
  failureCode?: string;
  transientInfra?: true;
  keepPending?: true;
  errorMessage?: string;
  receipt?: MekaAutoReviewPublishReceipt;
};

export interface MekaAutoReviewPrepareRuntime {
  readonly agentKind?: 'claude-code' | 'codex' | 'pi';
  readonly providerId?: string;
  readonly model?: string;
}

export interface MekaAutoReviewPsbPort {
  listClaimable(signal: AbortSignal): Promise<readonly MekaAutoReviewCandidate[]>;
  claim(candidate: MekaAutoReviewCandidate, signal: AbortSignal): Promise<MekaAutoReviewClaim | null>;
  heartbeat(
    run: MekaAutoReviewRun,
    lease: MekaAutoReviewLease,
    signal: AbortSignal,
    liveStep?: LiveStep,
    activity?: LiveActivity,
    runtimeMeta?: PsbRuntimeMeta,
  ): Promise<MekaAutoReviewHeartbeatResult>;
  prepareWorkspace(
    run: MekaAutoReviewRun,
    lease: MekaAutoReviewLease,
    signal: AbortSignal,
    prepareRuntime?: MekaAutoReviewPrepareRuntime,
  ): Promise<MekaAutoReviewWorkspace>;
  issueMcpToken(
    run: SessionRun,
    phase: SessionPhase,
    attemptId: string,
    lease: MekaAutoReviewLease,
    signal: AbortSignal,
    runtimeMeta?: PsbRuntimeMeta,
  ): Promise<SessionLaunch>;
  readAttemptResult(run: SessionRun, lease: MekaAutoReviewLease, signal: AbortSignal): Promise<AttemptResult>;
  reportFallbackFailure(
    run: MekaAutoReviewRun,
    lease: { token: string; attemptId?: string },
    failure: Failure,
    signal: AbortSignal,
    runtimeMeta?: PsbRuntimeMeta,
  ): Promise<WorkspaceDisposition>;
  reportPublishResult(run: PublishRun, lease: MekaAutoReviewLease, receipt: MekaAutoReviewPublishReceipt, signal: AbortSignal):
    Promise<void>;
  releaseWorkspace(run: MekaAutoReviewRun, lease: MekaAutoReviewLease, workspace: MekaAutoReviewWorkspace | undefined,
    signal: AbortSignal): Promise<void>;
  releaseLease(run: MekaAutoReviewRun, lease: MekaAutoReviewLease, signal: AbortSignal): Promise<void>;
}

interface AccountScope {
  key: string;
  dataOwnerId: string;
  psb: MekaAutoReviewPsbPort;
}

interface WorkspaceBackoff {
  accountKey: string;
  retryAt: number;
  errorMessage: string;
  probing: boolean;
}

interface ModelCircuit {
  accountKey: string;
  failures: number;
  retryAt: number;
  errorMessage: string;
  probing: boolean;
}

interface SessionExecution {
  engine: EngineKind;
  model?: string;
  providerId?: string;
  agentDeviceId?: string | null;
  reasoningEffort?: Effort;
  fastMode?: ResolvedAutoReviewExecution['fastMode'];
}

export interface MekaAutoReviewSchedulerDeps {
  readSettings(): MekaAutoReviewSettings;
  readAccountScope(): AccountScope | null;
  readRunningAccountKey?(): string | undefined;
  subscribeChanges(listener: () => void): () => void;
  resolveSessionExecution(settings: MekaAutoReviewSettings, signal: AbortSignal, avoid?: ReadonlySet<string>): SessionExecution | Promise<SessionExecution>;
  sessionRunnerDeps: MekaAutoReviewSessionRunnerDeps;
  confirmations: Pick<ReturnType<typeof createMekaReviewConfirmationStore>, 'issueAutomationConfirmation'>;
  publishViaUnifiedMekaSubmit(input: {
    run: PublishRun;
    workspace: MekaAutoReviewWorkspace;
    confirmationToken: string;
    signal: AbortSignal;
  }): Promise<MekaAutoReviewPublishReceipt>;
  onActiveSlotsChanged(activeCount: number): void;
  onStateChanged?(): void;
  onServerReachable?(): void;
  onSessionChanged?(accountKey: string, runId: string, entry: MekaAutoReviewRunSessionEntry, update: 'created' | 'activity' | 'finished'): void;
}

function statusSignal(): AbortSignal {
  return AbortSignal.timeout(STATUS_REQUEST_TIMEOUT_MS);
}

async function reportLiveStep(psb: MekaAutoReviewPsbPort, run: MekaAutoReviewRun, lease: MekaAutoReviewLease,
  signal: AbortSignal, step: LiveStep, runtimeMeta?: PsbRuntimeMeta): Promise<void> {
  if (signal.aborted) return;
  const call = runtimeMeta
    ? psb.heartbeat(run, lease, AbortSignal.any([signal, AbortSignal.timeout(1_000)]), step, undefined, runtimeMeta)
    : psb.heartbeat(run, lease, AbortSignal.any([signal, AbortSignal.timeout(1_000)]), step);
  await call.catch(() => {});
}

function writeStatus<T>(write: (signal: AbortSignal) => Promise<T>, onRetry: (error: unknown) => void): Promise<T> {
  return retryAutoReviewPsb(write, psbStatusBackoff, { onRetry });
}

function slotLimit(settings: MekaAutoReviewSettings): number {
  return Number.isInteger(settings.maxConcurrency)
    ? Math.min(MEKA_AUTO_REVIEW_MAX_CONCURRENCY, Math.max(MEKA_AUTO_REVIEW_MIN_CONCURRENCY, settings.maxConcurrency))
    : 1;
}

interface CapacityBackoff {
  accountKey: string;
  failures: number;
  retryAt: number;
  notice: string;
  probing: boolean;
}

function capacityBackoffDelay(failures: number): number {
  const base = CAPACITY_RETRY_DELAYS_MS[Math.min(Math.max(0, failures - 1), CAPACITY_RETRY_DELAYS_MS.length - 1)];
  return base + Math.floor(Math.random() * CAPACITY_RETRY_JITTER_MS);
}

function isWorkspaceQuotaExceededError(error: unknown): boolean {
  return error instanceof MekaAutoReviewPsbHttpError
    && error.responseStatus === 409
    && error.failureCode === 'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED';
}

function workspaceUnavailableCode(error: unknown): string | undefined {
  if (!(error instanceof MekaAutoReviewPsbHttpError)) return;
  if (error.failureCode === 'BASE_UNAVAILABLE') return error.failureCode;
  if (error.responseStatus === 503) return error.failureCode ?? 'HTTP_503';
}

function fallbackDetail(step: string, detail: string | undefined, nextStep: string) {
  return [step, detail, nextStep].filter(Boolean).join(' · ');
}

function isInvalidClaimError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Invalid PSB automation claim');
}

function isCapabilityRequiredError(error: unknown): boolean {
  return error instanceof MekaAutoReviewPsbHttpError
    && error.responseStatus === 409
    && error.failureCode === 'CAPABILITY_REQUIRED';
}

function isConflictSyncBlockedError(error: unknown): boolean {
  return error instanceof MekaAutoReviewPsbHttpError
    && (error.responseStatus === 409 || error.responseStatus === 422)
    && error.failureCode === 'CONFLICT_SYNC_BLOCKED';
}

function supersededLabel(reason?: string): string {
  if (reason === 'manual_cancel') return '已取消';
  if (reason === 'reassigned') return '已改派';
  return '已被新提交取代';
}

export function startMekaAutoReviewScheduler(deps: MekaAutoReviewSchedulerDeps) {
  const active = new Map<string, { accountKey: string; controller: AbortController; settled: Promise<void> }>();
  let scanning: { accountKey: string; controller: AbortController } | undefined;
  let rescanRequested = false;
  let rescanTimer: ReturnType<typeof setImmediate> | undefined;
  let workspaceBackoff: WorkspaceBackoff | undefined;
  let capacityBackoff: CapacityBackoff | undefined;
  let circuit: ModelCircuit | undefined;
  let circuitTimer: ReturnType<typeof setTimeout> | undefined;
  const wakeRenewals = new Set<() => void>();
  const degraded = new Map<string, number>();
  const tokenConflictBackoff = new Map<string, { failures: number; retryAt: number }>();
  const invalidClaimBackoff = new Map<string, { failures: number; retryAt: number }>();
  let stopped = false;
  const log = deps.sessionRunnerDeps.log;

  function warn(message: string, error: unknown, secrets?: Iterable<string>): string | undefined {
    const detail = mekaOperationErrorDetail(error, secrets);
    log.warn(detail ? `${message} · ${detail}` : message);
    return detail || undefined;
  }

  function notifySlots() {
    try {
      deps.onActiveSlotsChanged(active.size);
    } catch (error) {
      warn('Could not publish automatic review slot count', error);
    }
  }

  function notifyServerReachable() {
    try {
      deps.onServerReachable?.();
    } catch (error) {
      warn('Could not notify PSB reachability', error);
    }
  }

  function armCircuit() {
    clearTimeout(circuitTimer);
    if (!circuit) return;
    circuitTimer = setTimeout(tick, Math.max(0, circuit.retryAt - Date.now()));
    circuitTimer.unref();
  }

  function modelFault(accountKey: string, code: AutoReviewFaultCode, detail?: string) {
    const report = faultReport(code, detail);
    if (report.keepPending && !stopped && (deps.readAccountScope()?.key ?? deps.readRunningAccountKey?.()) === accountKey) {
      if (circuit?.accountKey !== accountKey || circuit.probing || Date.now() >= circuit.retryAt) {
        const failures = circuit?.accountKey === accountKey ? circuit.failures + 1 : 1;
        const delay = CIRCUIT_DELAYS_MS[Math.min(failures - 1, CIRCUIT_DELAYS_MS.length - 1)];
        circuit = { accountKey, failures, retryAt: Date.now() + delay, errorMessage: report.errorMessage, probing: false };
        armCircuit();
      }
    }
    return report;
  }

  function resolveExecutionForRun(
    settings: MekaAutoReviewSettings,
    signal: AbortSignal,
    accountKey: string,
  ) {
    const group = settings.modelSelection?.modelGroup;
    const groupKey = JSON.stringify([accountKey, group]);
    const avoid = new Set<string>();
    for (const [key, expiresAt] of degraded) {
      if (expiresAt <= Date.now()) degraded.delete(key);
      else if (group && key.startsWith(groupKey + ':')) avoid.add(key.slice(groupKey.length + 1));
    }
    return deps.resolveSessionExecution(settings, signal, avoid.size ? avoid : undefined);
  }

  function toPrepareRuntime(execution: SessionExecution): MekaAutoReviewPrepareRuntime | undefined {
    const agentKind = execution.engine === 'claude-code' || execution.engine === 'codex' || execution.engine === 'pi'
      ? execution.engine
      : undefined;
    const sanitized = sanitizePsbRuntimeMeta({
      engine: agentKind,
      providerId: execution.providerId,
      model: execution.model,
    });
    if (!sanitized) return undefined;
    return {
      ...(sanitized.engine ? { agentKind: sanitized.engine as 'claude-code' | 'codex' | 'pi' } : {}),
      ...(sanitized.providerId ? { providerId: sanitized.providerId } : {}),
      ...(sanitized.model ? { model: sanitized.model } : {}),
    };
  }

  async function runSessionStep(
    psb: MekaAutoReviewPsbPort, run: SessionRun, workspace: MekaAutoReviewWorkspace, lease: MekaAutoReviewLease,
    settings: MekaAutoReviewSettings, signal: AbortSignal, assertCurrent: () => void, accountKey: string,
    execution: SessionExecution,
    onRuntimeMeta: (meta: PsbRuntimeMeta | undefined) => void,
    onLeaseLoss: (loss: Extract<MekaAutoReviewHeartbeatResult, { owned: false }>) => void,
    isSuperseded: () => boolean,
    getSupersededReason: () => string | undefined,
  ): Promise<{ disposition: WorkspaceDisposition } | { tokenConflict: true; error: MekaAutoReviewPsbHttpError } | { superseded: true } | Failure> {
    const phase = run.action === 'pending_review' ? 'review' : 'fix';
    const group = settings.modelSelection?.modelGroup;
    const groupKey = JSON.stringify([accountKey, group]);
    let stepRuntimeMeta = sanitizePsbRuntimeMeta({
      engine: execution.engine,
      providerId: execution.providerId,
      model: execution.model,
    });
    const setRuntimeMeta = (next: PsbRuntimeMeta | undefined) => {
      stepRuntimeMeta = next;
      onRuntimeMeta(next);
    };
    setRuntimeMeta(stepRuntimeMeta);
    let launch: SessionLaunch;
    try {
      launch = await (stepRuntimeMeta
        ? psb.issueMcpToken(run, phase, lease.attemptId, lease, signal, stepRuntimeMeta)
        : psb.issueMcpToken(run, phase, lease.attemptId, lease, signal));
    } catch (error) {
      if (error instanceof MekaAutoReviewPsbHttpError && error.responseStatus === 409) {
        return { tokenConflict: true, error };
      }
      throw error;
    }
    tokenConflictBackoff.delete(run.runId);
    assertCurrent();
    await reportLiveStep(psb, run, lease, signal, 'starting_session', stepRuntimeMeta);
    assertCurrent();
    const omitted = workspace.omittedContextCount ?? 0;
    const mounted = workspace.includedContextCount;
    const contextNote = omitted > 0 && phase === 'review'
      ? `\n\nRelated submissions: ${mounted === undefined ? 'The workspace contains a subset of related submissions' : `The workspace contains ${mounted} related submissions as read-only reference`}. ${omitted} were omitted.` : '';
    const { mcpServer, liveStep, systemPrompt, turnPrompt, jiraKey, round, submissionTitle, taskKind } = launch;
    let disposition: WorkspaceDisposition | undefined;
    let entry: MekaAutoReviewRunSessionEntry | undefined;
    let lastHeartbeat: Pick<MekaAutoReviewRunSessionEntry, 'subAction' | 'lastActiveAt'> | undefined;
    let sending = false;
    const activityLifetime = new AbortController();
    const activitySignal = AbortSignal.any([signal, activityLifetime.signal]);
    const sendActivity = () => {
      const activity = entry;
      if (!activity || sending || activitySignal.aborted || (activity.subAction === lastHeartbeat?.subAction &&
          activity.lastActiveAt - lastHeartbeat.lastActiveAt < 5_000)) return;
      lastHeartbeat = activity;
      sending = true;
      const liveActivity: LiveActivity = {
        liveDetail: (engineLabels[execution.engine] + ' · ' + activity.subAction).slice(0, 80),
        liveActivityAt: Math.floor(activity.lastActiveAt / 1000),
      };
      const call = stepRuntimeMeta
        ? psb.heartbeat(run, lease, AbortSignal.any([activitySignal, statusSignal()]), liveStep, liveActivity, stepRuntimeMeta)
        : psb.heartbeat(run, lease, AbortSignal.any([activitySignal, statusSignal()]), liveStep, liveActivity);
      void call.then(result => {
        if (!result.owned) onLeaseLoss(result);
      }).catch(() => {}).finally(() => {
        sending = false;
        if (entry !== activity) sendActivity();
      });
    };
    const result = await runMekaAutoReviewSession({
      ...deps.sessionRunnerDeps,
      log: { warn: message => warn('Automatic review session', message, [lease.token, mcpServer.bearerToken]) },
      async resolveExecution(engine, executionSignal) {
        if (execution.model) {
          return { model: execution.model, providerId: execution.providerId, effort: execution.reasoningEffort,
            fastMode: execution.fastMode, agentDeviceId: execution.agentDeviceId ?? undefined };
        }
        if (execution.providerId) throw new Error('Incomplete auto-review execution route');
        const defaults = await deps.sessionRunnerDeps.resolveExecution(engine, executionSignal);
        const agentDeviceId = execution.agentDeviceId !== undefined ? execution.agentDeviceId : defaults.agentDeviceId;
        const resolved = {
          ...defaults,
          agentDeviceId: agentDeviceId ?? undefined,
          effort: execution.reasoningEffort ?? defaults.effort,
          fastMode: execution.fastMode ?? defaults.fastMode,
        };
        setRuntimeMeta(sanitizePsbRuntimeMeta({
          engine,
          providerId: resolved.providerId ?? stepRuntimeMeta?.providerId,
          model: resolved.model ?? stepRuntimeMeta?.model,
        }));
        return resolved;
      },
    }, {
      runId: run.runId,
      phase,
      ...((taskKind ?? run.taskKind) && { taskKind: taskKind ?? run.taskKind }),
      jiraKey,
      round,
      submissionTitle,
      attemptId: lease.attemptId,
      engine: execution.engine,
      psbRemoteHostId: workspace.psbRemoteHostId,
      workingDir: workspace.workingDir,
      mcpServer,
      systemPrompt,
      turnPrompt: turnPrompt + contextNote,
      ...(liveStep && { onStarted: (sessionSignal: AbortSignal) => reportLiveStep(psb, run, lease, sessionSignal, liveStep, stepRuntimeMeta) }),
      timeoutMs: SESSION_TIMEOUT_MS,
      signal,
      onFault: (code, detail) => {
        if (isSuperseded()) return;
        const report = modelFault(accountKey, code, detail);
        if (group && report.transientInfra && ['rate_limited', 'upstream_5xx', 'network_transient'].includes(code)) {
          if (degraded.size >= 32) degraded.delete(degraded.keys().next().value!);
          degraded.set(groupKey + ':' + autoReviewExecutionKey(execution), Date.now() + 60_000);
        }
      },
      onSessionCreated(meta) {
        const { providerId, model, ...sessionMeta } = meta;
        const createdRuntimeMeta = sanitizePsbRuntimeMeta({
          engine: sessionMeta.engine,
          providerId: providerId ?? stepRuntimeMeta?.providerId,
          model: model ?? stepRuntimeMeta?.model,
        });
        setRuntimeMeta(createdRuntimeMeta);
        entry = {
          ...sessionMeta,
          ...(createdRuntimeMeta?.model && { model: createdRuntimeMeta.model }),
          status: 'running',
          lastActiveAt: sessionMeta.startedAt,
          subAction: '等待模型输出',
        };
        deps.onSessionChanged?.(accountKey, run.runId, entry, 'created');
      },
      onLiveActivity(activity) {
        if (!entry) return;
        entry = { ...entry, ...activity };
        deps.onSessionChanged?.(accountKey, run.runId, entry, 'activity');
        sendActivity();
      },
      async checkReported() {
        const recorded = await retryAutoReviewPsb(checkSignal => psb.readAttemptResult(run, lease, checkSignal), psbStatusBackoff);
        if (recorded.reported) disposition = recorded.workspaceDisposition;
        return recorded.reported;
      },
    }).finally(() => activityLifetime.abort());
    if (entry) {
      const superseded = isSuperseded();
      const status = superseded ? 'superseded' : result.exitKind === 'completed' && result.reportedToPsb ? 'completed' : 'failed';
      deps.onSessionChanged?.(accountKey, run.runId, {
        ...entry,
        status,
        ...(superseded && { subAction: supersededLabel(getSupersededReason()) }),
      }, 'finished');
    }
    if (isSuperseded()) return { superseded: true };
    return result.reportedToPsb && disposition
      ? { disposition }
      : {
        reason: result.fallbackReason ?? 'missing_report',
        ...(result.failureCode ? {
          ...faultReport(result.failureCode), errorMessage: mekaOperationErrorDetail(result.errorMessage, [lease.token, mcpServer.bearerToken]),
        }
          : result.fallbackReason !== 'aborted' && { errorMessage: fallbackDetail(
          result.fallbackReason === 'timeout' ? 'AI 会话超过 15 分钟，尚未回报结果' :
            result.errorMessage ? 'AI 会话执行或回报失败' : 'AI 会话已结束，服务端尚未收到结果',
          mekaOperationErrorDetail(result.errorMessage, [lease.token, mcpServer.bearerToken]),
          '检查执行记录和模型连接后重试',
        ) }),
      };
  }

  async function runCandidate(
    account: AccountScope, candidate: MekaAutoReviewCandidate, settings: MekaAutoReviewSettings, controller: AbortController,
    probe: WorkspaceBackoff | undefined,
    capacityProbe: CapacityBackoff | undefined,
    slot: { acquired: boolean },
  ) {
    const { signal } = controller;
    const { psb } = account;
    const assertCurrent = () => {
      if (stopped || !deps.readSettings().enabled || (deps.readAccountScope()?.key ?? deps.readRunningAccountKey?.()) !== account.key) controller.abort();
      signal.throwIfAborted();
    };
    assertCurrent();
    if (circuit?.accountKey === account.key && Date.now() < circuit.retryAt) return;
    let claim: MekaAutoReviewClaim | null;
    try {
      claim = await psb.claim(candidate, signal);
    } catch (error) {
      if (!stopped && (isInvalidClaimError(error) || isCapabilityRequiredError(error))) {
        const failures = (invalidClaimBackoff.get(candidate.runId)?.failures ?? 0) + 1;
        const delay = INVALID_CLAIM_DELAYS_MS[Math.min(failures - 1, INVALID_CLAIM_DELAYS_MS.length - 1)];
        invalidClaimBackoff.set(candidate.runId, { failures, retryAt: Date.now() + delay });
      }
      throw error;
    }
    invalidClaimBackoff.delete(candidate.runId);
    if (!stopped && !signal.aborted) notifyServerReachable();
    if (!claim) return;
    const { run, lease } = claim;
    const secrets = new Set([lease.token]);
    let workspace: MekaAutoReviewWorkspace | undefined;
    let runtimeMeta: PsbRuntimeMeta | undefined;
    let releaseWorkspace = false;
    let leaseReleased = false;
    let leaseLost = false;
    let leaseSuperseded = false;
    let leaseSupersededReason: string | undefined;
    let tokenConflict = false;
    let conflictSyncBlocked = false;
    let capacityExceeded = false;
    let leaseError: string | undefined;
    const disableHeartbeatAbort = run.action === 'updating_submission';
    const renewal = new AbortController();
    const renewalSignal = AbortSignal.any([signal, renewal.signal]);
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    let renewing = false;
    let renewalFailures = 0;
    const scheduleHeartbeat = (delay: number) => {
      clearTimeout(heartbeatTimer);
      if (renewalSignal.aborted) return;
      heartbeatTimer = setTimeout(renewLease, delay);
      heartbeatTimer.unref();
    };
    const handleLeaseLoss = (result: Extract<MekaAutoReviewHeartbeatResult, { owned: false }>) => {
      if (renewalSignal.aborted) return;
      if (disableHeartbeatAbort) {
        warn('Automatic review lease lost during writeback; waiting for server CAS outcome', result.reason ?? result.code ?? 'LEASE_LOST', secrets);
        renewal.abort();
        return;
      }
      if (result.superseded || result.code === 'LEASE_SUPERSEDED') {
        leaseSuperseded = true;
        leaseSupersededReason = result.reason;
        leaseReleased = true;
        warn('Automatic review lease superseded', result.reason ?? 'LEASE_SUPERSEDED', secrets);
      } else {
        leaseLost = true;
      }
      controller.abort();
    };
    const renewLease = () => {
      if (renewalSignal.aborted || renewing) return;
      clearTimeout(heartbeatTimer);
      renewing = true;
      void withAutoReviewDeadline(
        LEASE_REQUEST_TIMEOUT_MS,
        renewSignal => runtimeMeta
          ? psb.heartbeat(run, lease, renewSignal, undefined, undefined, runtimeMeta)
          : psb.heartbeat(run, lease, renewSignal),
        renewalSignal,
      )
        .then(result => {
          if (!result.owned) return handleLeaseLoss(result);
          renewalFailures = 0;
          scheduleHeartbeat(LEASE_HEARTBEAT_MS);
        }, error => {
          if (renewalSignal.aborted) return;
          leaseError = warn('Could not renew automatic review lease', error, secrets);
          const delay = LEASE_RETRY_DELAYS_MS[renewalFailures++];
          if (delay !== undefined && isRetryableHeartbeatError(error)) scheduleHeartbeat(delay);
          else handleLeaseLoss({ owned: false, superseded: false, code: 'LEASE_LOST' });
        }).finally(() => { renewing = false; });
    };
    scheduleHeartbeat(LEASE_HEARTBEAT_MS);
    wakeRenewals.add(renewLease);

    let failure: Failure | undefined;
    let failingStep = '准备审查工作区失败';
    try {
      assertCurrent();
      if (run.runId !== candidate.runId) {
        failure = { reason: 'invalid_claim', errorMessage: warn('Invalid automatic review claim', 'Claimed run ID does not match the queued run') };
      } else {
        let execution: SessionExecution | undefined;
        let prepareRuntime: MekaAutoReviewPrepareRuntime | undefined;
        if (run.action !== 'updating_submission') {
          failingStep = '启动 AI 审查会话失败';
          execution = await resolveExecutionForRun(settings, signal, account.key);
          assertCurrent();
          prepareRuntime = toPrepareRuntime(execution);
        }
        failingStep = '准备审查工作区失败';
        try {
          workspace = await (prepareRuntime
            ? psb.prepareWorkspace(run, lease, signal, prepareRuntime)
            : psb.prepareWorkspace(run, lease, signal));
        } catch (error) {
          if (isConflictSyncBlockedError(error)) {
            conflictSyncBlocked = true;
            leaseReleased = true;
            releaseWorkspace = false;
            warn('Automatic conflict sync blocked by server during workspace prepare',
              error instanceof MekaAutoReviewPsbHttpError ? error.userDetail : error, secrets);
            return;
          }
          if (isWorkspaceQuotaExceededError(error)) {
            if (signal.aborted) throw error;
            const rawNotice = (error instanceof MekaAutoReviewPsbHttpError ? error.userDetail : undefined)
              || '审查节点工作区已满，正在排队等待空位';
            const notice = mekaOperationErrorDetail(rawNotice, secrets) || '审查节点工作区已满，正在排队等待空位';
            const failures = (capacityBackoff?.accountKey === account.key ? capacityBackoff.failures : 0) + 1;
            capacityBackoff = {
              accountKey: account.key,
              failures,
              retryAt: Date.now() + capacityBackoffDelay(failures),
              notice,
              probing: false,
            };
            capacityExceeded = true;
            releaseWorkspace = false;
            leaseReleased = false;
            log.warn(`Automatic review waiting for workspace capacity · ${notice}`);
            deps.onStateChanged?.();
            return;
          }
          const failureCode = workspaceUnavailableCode(error);
          if (!failureCode || signal.aborted) throw error;
          const errorMessage = warn('Automatic review workspace temporarily unavailable', error, secrets) ?? failureCode;
          workspaceBackoff = { accountKey: account.key, retryAt: Date.now() + WORKSPACE_RETRY_MS, errorMessage, probing: false };
          deps.onStateChanged?.();
          failure = { reason: 'prepare_workspace_failed', failureCode, transientInfra: true,
            errorMessage: fallbackDetail(failingStep, error instanceof MekaAutoReviewPsbHttpError ? error.userDetail : errorMessage,
              '等待审查节点恢复或释放占用的工作区后重试') };
          releaseWorkspace = false;
          return;
        }
        assertCurrent();
        if (!isPsbSessionHeaderTransport(workspace.psbRemoteHostId) || !workspace.workingDir.trim()) {
          throw new Error('Automatic review requires a PSB workspace');
        }
        slot.acquired = true;
        let clearedBackoff = false;
        if (probe && workspaceBackoff === probe) {
          workspaceBackoff = undefined;
          clearedBackoff = true;
        }
        if (capacityProbe && capacityBackoff === capacityProbe) {
          capacityBackoff = undefined;
          clearedBackoff = true;
        }
        if (clearedBackoff) deps.onStateChanged?.();
        if (run.action === 'updating_submission') {
          failingStep = '自动回写代码失败';
          const target = workspace.confirmationTarget;
          if (!target || target.dataOwnerId !== account.dataOwnerId) throw new Error('Invalid automatic review submission scope');
          const confirmationToken = deps.confirmations.issueAutomationConfirmation(target, {
            runId: run.runId, jiraKey: run.jiraKey, reviewers: run.reviewers,
          });
          secrets.add(confirmationToken);
          assertCurrent();
          await reportLiveStep(psb, run, lease, signal, 'writing_back');
          assertCurrent();
          const receipt = await deps.publishViaUnifiedMekaSubmit({ run, workspace, confirmationToken, signal });
          if (receipt.kind === 'failure' && receipt.detail) {
            warn('Automatic review writeback failed', receipt.detail, secrets);
          }
          await reportLiveStep(psb, run, lease, signal, 'updating_submission');
          try {
            await writeStatus(writeSignal => psb.reportPublishResult(run, lease, receipt, writeSignal),
              error => warn('Retrying automatic review publish result', error, secrets));
            releaseWorkspace = true;
          } catch (error) {
            const detail = warn('Could not record automatic review publish result', error, secrets);
            failure = { reason: 'publish_report_failed', receipt,
              ...(isRetryablePsbError(error, true) ? faultReport('psb_unavailable', detail)
                : { errorMessage: fallbackDetail('回写结果同步失败',
                  error instanceof MekaAutoReviewPsbHttpError ? error.userDetail : detail, '刷新提审单并核对远端提交后再试') }) };
          }
        } else {
          failingStep = '启动 AI 审查会话失败';
          const outcome = await runSessionStep(
            psb,
            run,
            workspace,
            lease,
            settings,
            signal,
            assertCurrent,
            account.key,
            execution!,
            next => { runtimeMeta = next; },
            handleLeaseLoss,
            () => leaseSuperseded,
            () => leaseSupersededReason,
          );
          if ('disposition' in outcome) releaseWorkspace = outcome.disposition === 'release';
          else if ('superseded' in outcome) {
            releaseWorkspace = false;
          } else if ('tokenConflict' in outcome) {
            tokenConflict = true;
            releaseWorkspace = true;
            if (!stopped) {
              const failures = (tokenConflictBackoff.get(run.runId)?.failures ?? 0) + 1;
              const delay = TOKEN_CONFLICT_DELAYS_MS[Math.min(failures - 1, TOKEN_CONFLICT_DELAYS_MS.length - 1)];
              tokenConflictBackoff.set(run.runId, { failures, retryAt: Date.now() + delay });
            }
            warn('Automatic review token rejected with HTTP 409', outcome.error, secrets);
          } else failure = outcome;
        }
      }
    } catch (error) {
      if (!leaseSuperseded) {
        const detail = warn('Automatic review step failed', error, secrets);
        const psbUnavailable = isRetryablePsbError(error, true);
        const code = psbUnavailable ? 'psb_unavailable' : classifyAutoReviewFault(error, detail ?? '');
        failure = { reason: signal.aborted ? 'aborted' : 'crashed', ...(!signal.aborted && (code
          ? modelFault(account.key, code, detail) : {
          errorMessage: fallbackDetail(failingStep, error instanceof MekaAutoReviewPsbHttpError ? error.userDetail : detail,
            '检查服务连接和本次执行记录后重试'),
        })) };
      }
    } finally {
      try {
        if (failure && !leaseSuperseded) {
          const report: Failure = leaseLost && failure.reason === 'aborted'
            ? { reason: 'lease_lost', ...(leaseError && { errorMessage: leaseError }) } : failure;
          const disposition = await writeStatus(
            writeSignal => runtimeMeta
              ? psb.reportFallbackFailure(run, lease, report, writeSignal, runtimeMeta)
              : psb.reportFallbackFailure(run, lease, report, writeSignal),
            error => warn('Retrying automatic review outcome', error, secrets),
          );
          leaseReleased = report.transientInfra === true || report.keepPending === true;
          releaseWorkspace ||= !leaseReleased && disposition === 'release';
        }
      } catch (error) {
        warn('Could not record automatic review outcome in PSB', error, secrets);
        releaseWorkspace ||= run.action !== 'updating_submission' && workspace !== undefined;
      } finally {
        clearTimeout(heartbeatTimer);
        wakeRenewals.delete(renewLease);
        renewal.abort();
        try {
          if (releaseWorkspace) await retryAutoReviewPsb(
            releaseSignal => psb.releaseWorkspace(run, lease, workspace, releaseSignal), psbReleaseBackoff, { allServerErrors: true });
        } catch (error) {
          warn('Could not release automatic review workspace', error, secrets);
        } finally {
          try {
            if (!leaseReleased) await retryAutoReviewPsb(
              releaseSignal => psb.releaseLease(run, lease, releaseSignal), psbReleaseBackoff, { allServerErrors: true });
          } catch (error) {
            warn('Could not release automatic review lease', error, secrets);
          }
        }
      }
    }
    return !failure && !tokenConflict && !leaseSuperseded && !conflictSyncBlocked && !capacityExceeded && !signal.aborted;
  }

  function scheduleRescan() {
    if (stopped || !rescanRequested || scanning || rescanTimer) return;
    rescanTimer = setImmediate(() => {
      rescanTimer = undefined;
      if (scanning) return;
      rescanRequested = false;
      tick();
    });
    rescanTimer.unref();
  }

  async function scan() {
    if (stopped) return;
    const settings = deps.readSettings();
    const account = settings.enabled ? deps.readAccountScope() : null;
    const runningKey = settings.enabled ? account?.key ?? deps.readRunningAccountKey?.() : undefined;
    for (const job of active.values()) {
      if (job.accountKey !== runningKey) job.controller.abort();
    }
    if (scanning && scanning.accountKey !== account?.key) {
      scanning.controller.abort();
      scanning = undefined;
    }
    if (!account || scanning || active.size >= slotLimit(settings)) return;
    if (circuit && circuit.accountKey !== account.key) {
      circuit = undefined;
      armCircuit();
    }
    const modelProbe = circuit;
    if (modelProbe && (modelProbe.probing || Date.now() < modelProbe.retryAt)) return;
    let clearedStale = false;
    if (workspaceBackoff && workspaceBackoff.accountKey !== account.key) {
      workspaceBackoff = undefined;
      clearedStale = true;
    }
    if (capacityBackoff && capacityBackoff.accountKey !== account.key) {
      capacityBackoff = undefined;
      clearedStale = true;
    }
    if (clearedStale) deps.onStateChanged?.();
    const backoff = workspaceBackoff;
    if (backoff && (backoff.probing || Date.now() < backoff.retryAt)) return;
    const capacityProbe = capacityBackoff;
    if (capacityProbe && (capacityProbe.probing || Date.now() < capacityProbe.retryAt)) return;
    const currentScan = { accountKey: account.key, controller: new AbortController() };
    scanning = currentScan;
    try {
      const candidates = await account.psb.listClaimable(currentScan.controller.signal);
      if (currentScan.controller.signal.aborted || workspaceBackoff !== backoff || capacityBackoff !== capacityProbe || circuit !== modelProbe) return;
      if (!stopped) notifyServerReachable();
      if (candidates.length === 0) {
        let clearedEmpty = false;
        if (backoff && workspaceBackoff === backoff && Date.now() >= backoff.retryAt) {
          workspaceBackoff = undefined;
          clearedEmpty = true;
        }
        if (capacityProbe && capacityBackoff === capacityProbe && Date.now() >= capacityProbe.retryAt) {
          capacityBackoff = undefined;
          clearedEmpty = true;
        }
        if (clearedEmpty) deps.onStateChanged?.();
      }
      const candidateIds = new Set(candidates.map(candidate => candidate.runId));
      for (const runId of tokenConflictBackoff.keys()) {
        if (!candidateIds.has(runId)) tokenConflictBackoff.delete(runId);
      }
      for (const runId of invalidClaimBackoff.keys()) {
        if (!candidateIds.has(runId)) invalidClaimBackoff.delete(runId);
      }
      for (const candidate of candidates) {
        const latestSettings = deps.readSettings();
        if (stopped || !latestSettings.enabled || currentScan.controller.signal.aborted
          || deps.readAccountScope()?.key !== account.key || active.size >= slotLimit(latestSettings)) break;
        if (active.has(candidate.runId)) continue;
        const conflict = tokenConflictBackoff.get(candidate.runId);
        if (conflict && Date.now() < conflict.retryAt) continue;
        const invalidClaim = invalidClaimBackoff.get(candidate.runId);
        if (invalidClaim && Date.now() < invalidClaim.retryAt) continue;
        const controller = new AbortController();
        const slot = { acquired: false };
        const settled = Promise.resolve()
          .then(() => runCandidate(account, candidate, latestSettings, controller, backoff, capacityProbe, slot))
          .then(progressed => {
            if (progressed) {
              if (modelProbe && circuit === modelProbe) {
                circuit = undefined;
                armCircuit();
              }
              rescanRequested = true;
            }
          })
          .catch(error => { warn('Could not claim automatic review run', error); })
          .finally(() => {
            if (backoff && workspaceBackoff === backoff) backoff.probing = false;
            if (capacityProbe && capacityBackoff === capacityProbe) capacityProbe.probing = false;
            if (slot.acquired && capacityBackoff && capacityBackoff.accountKey === account.key) {
              capacityBackoff.retryAt = 0;
              rescanRequested = true;
            }
            if (modelProbe && circuit === modelProbe) {
              modelProbe.probing = false;
              modelProbe.retryAt = Date.now() + CIRCUIT_DELAYS_MS[Math.min(modelProbe.failures - 1, CIRCUIT_DELAYS_MS.length - 1)];
              armCircuit();
            }
            active.delete(candidate.runId);
            notifySlots();
            scheduleRescan();
          });
        active.set(candidate.runId, { accountKey: account.key, controller, settled });
        notifySlots();
        if (backoff) backoff.probing = true;
        if (capacityProbe) capacityProbe.probing = true;
        if (modelProbe) modelProbe.probing = true;
        if (backoff || capacityProbe || modelProbe) break;
      }
    } catch (error) {
      warn('Could not scan automatic review runs', error);
    } finally {
      if (scanning === currentScan) scanning = undefined;
      scheduleRescan();
    }
  }

  const tick = () => {
    void scan().catch(error => warn('Could not read automatic review scheduling state', error));
  };
  const timer = setInterval(tick, SCAN_INTERVAL_MS);
  timer.unref();
  const unsubscribe = deps.subscribeChanges(tick);
  tick();

  async function stop(): Promise<void> {
    if (!stopped) {
      stopped = true;
      clearInterval(timer);
      clearTimeout(circuitTimer);
      if (rescanTimer) clearImmediate(rescanTimer);
      unsubscribe();
      scanning?.controller.abort();
      capacityBackoff = undefined;
      tokenConflictBackoff.clear();
      invalidClaimBackoff.clear();
      for (const job of active.values()) job.controller.abort();
    }
    await Promise.all([...active.values()].map(job => job.settled));
  }

  return {
    stop,
    nudge() {
      rescanRequested = true;
      scheduleRescan();
    },
    recover(options?: { model?: boolean }) {
      if (options?.model) {
        circuit = undefined;
        degraded.clear();
        armCircuit();
      } else {
        if (workspaceBackoff) workspaceBackoff.retryAt = 0;
        if (capacityBackoff) capacityBackoff.retryAt = 0;
        for (const renew of wakeRenewals) renew();
      }
      tick();
    },
    getWorkspaceError(accountKey: string) {
      return circuit?.accountKey === accountKey ? circuit.errorMessage
        : workspaceBackoff?.accountKey === accountKey ? workspaceBackoff.errorMessage : null;
    },
    getCapacityNotice(accountKey: string) {
      return stopped ? null : capacityBackoff?.accountKey === accountKey ? capacityBackoff.notice : null;
    },
  };
}
