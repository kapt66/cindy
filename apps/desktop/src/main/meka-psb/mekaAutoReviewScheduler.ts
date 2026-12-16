import type { Effort, EngineKind } from '@cindy/maker-core';
import type { MekaAutoReviewSettings } from '../../shared/meka-automation-readiness.js';
import type { ResolvedAutoReviewExecution } from './mekaAutoReviewRouteAdmission.js';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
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

const SCAN_INTERVAL_MS = 10_000;
const WORKSPACE_RETRY_MS = 30_000;
const LEASE_HEARTBEAT_MS = 30_000;
const LEASE_RETRY_DELAY_MS = 1_500;
const STATUS_REQUEST_TIMEOUT_MS = 5_000;
const SESSION_TIMEOUT_MS = 15 * 60_000;

type RunAction = 'pending_review' | 'pending_fix' | 'updating_submission';
type SessionPhase = MekaAutoReviewSessionInput['phase'];
type SessionRun = { runId: string; action: 'pending_review' | 'pending_fix'; systemPrompt: string; turnPrompt: string };
type PublishRun = { runId: string; action: 'updating_submission'; jiraKey: string; reviewers: readonly string[] };
export type MekaAutoReviewRun = SessionRun | PublishRun;
export type MekaAutoReviewCandidate = { runId: string; action: RunAction };
export type MekaAutoReviewLease = { token: string; attemptId: string };
export type MekaAutoReviewClaim = { run: MekaAutoReviewRun; lease: MekaAutoReviewLease };
export interface MekaAutoReviewWorkspace {
  workspaceId: string;
  psbRemoteHostId: string;
  workingDir: string;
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
  errorMessage?: string;
  receipt?: MekaAutoReviewPublishReceipt;
};

export interface MekaAutoReviewPsbPort {
  listClaimable(signal: AbortSignal): Promise<readonly MekaAutoReviewCandidate[]>;
  claim(candidate: MekaAutoReviewCandidate, signal: AbortSignal): Promise<MekaAutoReviewClaim | null>;
  heartbeat(run: MekaAutoReviewRun, lease: MekaAutoReviewLease, signal: AbortSignal): Promise<boolean>;
  prepareWorkspace(run: MekaAutoReviewRun, lease: MekaAutoReviewLease, signal: AbortSignal): Promise<MekaAutoReviewWorkspace>;
  issueMcpToken(run: SessionRun, phase: SessionPhase, attemptId: string, lease: MekaAutoReviewLease, signal: AbortSignal):
    Promise<MekaAutoReviewSessionInput['mcpServer']>;
  readAttemptResult(run: SessionRun, lease: MekaAutoReviewLease, signal: AbortSignal): Promise<AttemptResult>;
  reportFallbackFailure(run: MekaAutoReviewRun, lease: { token: string; attemptId?: string }, failure: Failure, signal: AbortSignal):
    Promise<WorkspaceDisposition>;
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
  subscribeChanges(listener: () => void): () => void;
  resolveSessionExecution(settings: MekaAutoReviewSettings, signal: AbortSignal): SessionExecution | Promise<SessionExecution>;
  sessionRunnerDeps: MekaAutoReviewSessionRunnerDeps;
  confirmations: Pick<ReturnType<typeof createMekaReviewConfirmationStore>, 'issueAutomationConfirmation'>;
  publishViaUnifiedMekaSubmit(input: {
    run: PublishRun;
    workspace: MekaAutoReviewWorkspace;
    confirmationToken: string;
    signal: AbortSignal;
  }): Promise<MekaAutoReviewPublishReceipt>;
  onActiveSlotsChanged(activeCount: number): void;
}

function statusSignal(): AbortSignal {
  return AbortSignal.timeout(STATUS_REQUEST_TIMEOUT_MS);
}

function waitForLeaseRetry(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, LEASE_RETRY_DELAY_MS);
    timer.unref();
    signal.addEventListener('abort', finish, { once: true });
  });
}

async function writeStatus<T>(write: (signal: AbortSignal) => Promise<T>, onRetry: (error: unknown) => void): Promise<T> {
  try {
    return await write(statusSignal());
  } catch (error) {
    onRetry(error);
    return write(statusSignal());
  }
}

function slotLimit(settings: MekaAutoReviewSettings): number {
  return Number.isInteger(settings.maxConcurrency) ? Math.min(4, Math.max(1, settings.maxConcurrency)) : 1;
}

function workspaceUnavailableCode(error: unknown): string | undefined {
  if (!(error instanceof MekaAutoReviewPsbHttpError)) return;
  if (error.failureCode === 'BASE_UNAVAILABLE' || error.failureCode === 'AUTO_REVIEW_WORKSPACE_QUOTA_EXCEEDED') return error.failureCode;
  if (error.responseStatus === 503) return error.failureCode ?? 'HTTP_503';
}

export function startMekaAutoReviewScheduler(deps: MekaAutoReviewSchedulerDeps) {
  const active = new Map<string, { accountKey: string; controller: AbortController; settled: Promise<void> }>();
  let scanning: { accountKey: string; controller: AbortController } | undefined;
  let workspaceBackoff: WorkspaceBackoff | undefined;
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

  async function runSessionStep(
    psb: MekaAutoReviewPsbPort, run: SessionRun, workspace: MekaAutoReviewWorkspace, lease: MekaAutoReviewLease,
    settings: MekaAutoReviewSettings, signal: AbortSignal, assertCurrent: () => void,
  ): Promise<{ disposition: WorkspaceDisposition } | Failure> {
    const phase = run.action === 'pending_review' ? 'review' : 'fix';
    const execution = await deps.resolveSessionExecution(settings, signal);
    assertCurrent();
    const mcpServer = await psb.issueMcpToken(run, phase, lease.attemptId, lease, signal);
    assertCurrent();
    const instruction = phase === 'fix'
      ? 'Apply and self-check fixes in this temporary workspace only. Do not push, publish, or update the remote submission. Call meka_report_fix_result when finished.'
      : 'Review the changes and the supplied read-only context. Call meka_report_review_result when finished.';
    let disposition: WorkspaceDisposition | undefined;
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
        return {
          ...defaults,
          agentDeviceId: agentDeviceId ?? undefined,
          effort: execution.reasoningEffort ?? defaults.effort,
          fastMode: execution.fastMode ?? defaults.fastMode,
        };
      },
    }, {
      runId: run.runId,
      phase,
      attemptId: lease.attemptId,
      engine: execution.engine,
      psbRemoteHostId: workspace.psbRemoteHostId,
      workingDir: workspace.workingDir,
      systemPrompt: `${run.systemPrompt}\n\n${instruction}`,
      turnPrompt: run.turnPrompt,
      mcpServer,
      timeoutMs: SESSION_TIMEOUT_MS,
      signal,
      async checkReported() {
        const recorded = await psb.readAttemptResult(run, lease, statusSignal());
        if (recorded.reported) disposition = recorded.workspaceDisposition;
        return recorded.reported;
      },
    });
    return result.reportedToPsb && disposition
      ? { disposition }
      : {
        reason: result.fallbackReason ?? 'missing_report',
        ...(result.errorMessage && { errorMessage: mekaOperationErrorDetail(result.errorMessage, [lease.token, mcpServer.bearerToken]) }),
      };
  }

  async function runCandidate(
    account: AccountScope, candidate: MekaAutoReviewCandidate, settings: MekaAutoReviewSettings, controller: AbortController,
    probe: WorkspaceBackoff | undefined,
  ) {
    const { signal } = controller;
    const { psb } = account;
    const assertCurrent = () => {
      if (stopped || !deps.readSettings().enabled || deps.readAccountScope()?.key !== account.key) controller.abort();
      signal.throwIfAborted();
    };
    assertCurrent();
    const claim = await psb.claim(candidate, signal);
    if (!claim) return;
    const { run, lease } = claim;
    const secrets = new Set([lease.token]);
    let workspace: MekaAutoReviewWorkspace | undefined;
    let releaseWorkspace = run.action === 'updating_submission';
    let leaseReleased = false;
    let leaseLost = false;
    let leaseError: string | undefined;
    let renewal: AbortController | undefined;
    const heartbeatTimer = setInterval(() => {
      if (signal.aborted || renewal) return;
      const pending = new AbortController();
      renewal = pending;
      const renewalSignal = AbortSignal.any([signal, pending.signal]);
      void (async () => {
        try {
          for (let attempt = 0; attempt < 2 && !renewalSignal.aborted; attempt++) {
            try {
              if (await psb.heartbeat(run, lease, AbortSignal.any([renewalSignal, statusSignal()]))) return;
              break;
            } catch (error) {
              const detail = warn('Could not renew automatic review lease', error, secrets);
              if (attempt === 0) await waitForLeaseRetry(renewalSignal);
              else leaseError = detail;
            }
          }
          if (renewalSignal.aborted) return;
          leaseLost = true;
          controller.abort();
        } finally {
          renewal = undefined;
        }
      })();
    }, LEASE_HEARTBEAT_MS);
    heartbeatTimer.unref();

    let failure: Failure | undefined;
    try {
      assertCurrent();
      if (run.runId !== candidate.runId) {
        failure = { reason: 'invalid_claim', errorMessage: warn('Invalid automatic review claim', 'Claimed run ID does not match the queued run') };
      } else {
        try {
          workspace = await psb.prepareWorkspace(run, lease, signal);
        } catch (error) {
          const failureCode = workspaceUnavailableCode(error);
          if (!failureCode || signal.aborted) throw error;
          const errorMessage = warn('Automatic review workspace temporarily unavailable', error, secrets) ?? failureCode;
          workspaceBackoff = { accountKey: account.key, retryAt: Date.now() + WORKSPACE_RETRY_MS, errorMessage, probing: false };
          failure = { reason: 'prepare_workspace_failed', failureCode, transientInfra: true, errorMessage };
          releaseWorkspace = false;
          return;
        }
        assertCurrent();
        if (!isPsbSessionHeaderTransport(workspace.psbRemoteHostId) || !workspace.workingDir.trim()) {
          throw new Error('Automatic review requires a PSB workspace');
        }
        if (probe && workspaceBackoff === probe) workspaceBackoff = undefined;
        if (run.action === 'updating_submission') {
          const target = workspace.confirmationTarget;
          if (!target || target.dataOwnerId !== account.dataOwnerId) throw new Error('Invalid automatic review submission scope');
          const confirmationToken = deps.confirmations.issueAutomationConfirmation(target, {
            runId: run.runId, jiraKey: run.jiraKey, reviewers: run.reviewers,
          });
          secrets.add(confirmationToken);
          assertCurrent();
          const receipt = await deps.publishViaUnifiedMekaSubmit({ run, workspace, confirmationToken, signal });
          try {
            await writeStatus(writeSignal => psb.reportPublishResult(run, lease, receipt, writeSignal),
              error => warn('Retrying automatic review publish result', error, secrets));
          } catch (error) {
            failure = { reason: 'publish_report_failed', receipt, errorMessage: warn('Could not record automatic review publish result', error, secrets) };
          }
        } else {
          const outcome = await runSessionStep(psb, run, workspace, lease, settings, signal, assertCurrent);
          if ('disposition' in outcome) releaseWorkspace = outcome.disposition === 'release';
          else failure = outcome;
        }
      }
    } catch (error) {
      const detail = warn('Automatic review step failed', error, secrets);
      failure = { reason: signal.aborted ? 'aborted' : 'crashed', ...(!signal.aborted && detail && { errorMessage: detail }) };
    } finally {
      try {
        if (failure) {
          const report: Failure = leaseLost && failure.reason === 'aborted'
            ? { reason: 'lease_lost', ...(leaseError && { errorMessage: leaseError }) } : failure;
          const disposition = await writeStatus(writeSignal => psb.reportFallbackFailure(
            run, lease, report, writeSignal,
          ), error => warn('Retrying automatic review outcome', error, secrets));
          leaseReleased = report.transientInfra === true;
          releaseWorkspace ||= !leaseReleased && disposition === 'release';
        }
      } catch (error) {
        warn('Could not record automatic review outcome in PSB', error, secrets);
      } finally {
        clearInterval(heartbeatTimer);
        renewal?.abort();
        try {
          if (releaseWorkspace) await psb.releaseWorkspace(run, lease, workspace, statusSignal());
        } catch (error) {
          warn('Could not release automatic review workspace', error, secrets);
        } finally {
          try {
            if (!leaseReleased) await psb.releaseLease(run, lease, statusSignal());
          } catch (error) {
            warn('Could not release automatic review lease', error, secrets);
          }
        }
      }
    }
  }

  async function scan() {
    if (stopped) return;
    const settings = deps.readSettings();
    const account = settings.enabled ? deps.readAccountScope() : null;
    for (const job of active.values()) {
      if (job.accountKey !== account?.key) job.controller.abort();
    }
    if (scanning && scanning.accountKey !== account?.key) {
      scanning.controller.abort();
      scanning = undefined;
    }
    if (!account || scanning || active.size >= slotLimit(settings)) return;
    if (workspaceBackoff && workspaceBackoff.accountKey !== account.key) workspaceBackoff = undefined;
    const backoff = workspaceBackoff;
    if (backoff && (backoff.probing || Date.now() < backoff.retryAt)) return;
    const currentScan = { accountKey: account.key, controller: new AbortController() };
    scanning = currentScan;
    try {
      const candidates = await account.psb.listClaimable(currentScan.controller.signal);
      if (currentScan.controller.signal.aborted || workspaceBackoff !== backoff) return;
      for (const candidate of candidates) {
        const latestSettings = deps.readSettings();
        if (stopped || !latestSettings.enabled || currentScan.controller.signal.aborted
          || deps.readAccountScope()?.key !== account.key || active.size >= slotLimit(latestSettings)) break;
        if (active.has(candidate.runId)) continue;
        const controller = new AbortController();
        const settled = Promise.resolve()
          .then(() => runCandidate(account, candidate, latestSettings, controller, backoff))
          .catch(error => { warn('Could not claim automatic review run', error); })
          .finally(() => {
            if (backoff) backoff.probing = false;
            active.delete(candidate.runId);
            notifySlots();
          });
        active.set(candidate.runId, { accountKey: account.key, controller, settled });
        notifySlots();
        if (backoff) {
          backoff.probing = true;
          break;
        }
      }
    } catch (error) {
      warn('Could not scan automatic review runs', error);
    } finally {
      if (scanning === currentScan) scanning = undefined;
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
      unsubscribe();
      scanning?.controller.abort();
      for (const job of active.values()) job.controller.abort();
    }
    await Promise.all([...active.values()].map(job => job.settled));
  }

  return {
    stop,
    getWorkspaceError(accountKey: string) {
      return workspaceBackoff?.accountKey === accountKey ? workspaceBackoff.errorMessage : null;
    },
  };
}
