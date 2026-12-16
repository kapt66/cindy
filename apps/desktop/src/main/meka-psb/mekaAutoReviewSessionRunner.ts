import {
  assertSendDispatched,
  generateSessionId,
  isPsbAutoReportMcpUrl,
  MEKA_AUTO_REPORT_MCP_SERVER,
  type CreateSessionOptions,
  type EngineKind,
  type Maker,
  type Session,
  type SessionStatus,
} from '@cindy/maker-core';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { bindMekaAutoReviewWorkspace } from './mekaAutoReviewWorkspaceBinding.js';
import { redactSubmitErrorText } from '../../shared/meka-submit-error.js';
import { canCombineAgentDeviceWithRemoteHost } from '../../shared/meka-router.js';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
import { observeHookTurn, type HookTurnObserverDeps, type ObservableSession } from '../hook-control/turnObserver.js';

export interface MekaAutoReviewSessionInput {
  runId: string;
  phase: 'review' | 'fix';
  attemptId: string;
  engine: EngineKind;
  psbRemoteHostId: string;
  workingDir: string;
  systemPrompt: string;
  turnPrompt: string;
  mcpServer: { url: string; bearerToken: string; trustedPsbMcpOrigin?: string };
  timeoutMs: number;
  signal?: AbortSignal;
  checkReported: () => Promise<boolean>;
}

type RunnerSession = ObservableSession & Pick<Session, 'send' | 'abort' | 'getStatus'>;
type Execution = Pick<CreateSessionOptions, 'model' | 'providerId' | 'effort' | 'fastMode' | 'agentDeviceId'>;

export interface MekaAutoReviewSessionRunnerDeps<S extends RunnerSession = RunnerSession>
  extends Pick<HookTurnObserverDeps, 'log' | 'onSilentStopSettled'> {
  maker: {
    createSession(options: CreateSessionOptions, signal: AbortSignal): Promise<S>;
    closeSession: Maker['closeSession'];
    getSessionCloseReason?(session: S): ReturnType<Maker['getSessionCloseReason']>;
  };
  resolveExecution(engine: EngineKind, signal: AbortSignal): Execution | Promise<Execution>;
}

type ExitKind = 'completed' | 'timeout' | 'crashed' | 'aborted';
type Exit = { exitKind: ExitKind; errorMessage?: string };

export interface MekaAutoReviewSessionResult extends Exit {
  sessionId: string;
  reportedToPsb: boolean;
  fallbackReason: 'missing_report' | Exclude<ExitKind, 'completed'> | null;
  durationMs: number;
}

export async function runMekaAutoReviewSession<S extends RunnerSession>(
  deps: MekaAutoReviewSessionRunnerDeps<S>,
  input: MekaAutoReviewSessionInput,
): Promise<MekaAutoReviewSessionResult> {
  const startedAt = Date.now();
  const sessionId = generateSessionId();
  const controller = new AbortController();
  const { signal } = controller;
  const { url, bearerToken, trustedPsbMcpOrigin } = input.mcpServer;
  const outcome = Promise.withResolvers<Exit>();
  let session: S | undefined;
  let stopObserver: (() => void) | undefined;
  let stopStatus: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleanupError: string | undefined;
  let unbindWorkspace: (() => void) | undefined;
  const ownerScope = activeOwnerScopeKey();
  let settled = false;

  const safeError = (error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error);
    return redactSubmitErrorText(bearerToken ? message.replaceAll(bearerToken, '[redacted]') : message) || 'Automation session failed';
  };
  const crashed = (error: unknown): Exit => ({ exitKind: 'crashed', errorMessage: safeError(error) });
  const log = { warn: (message: string) => deps.log.warn(safeError(message)) };
  const finish = (exit: Exit) => {
    if (settled) return false;
    settled = true;
    outcome.resolve(exit);
    return true;
  };
  const cancel = (exitKind: 'aborted' | 'timeout') => {
    if (finish({ exitKind })) controller.abort();
  };
  const abort = () => cancel('aborted');
  const close = async (active: S): Promise<string | undefined> => {
    for (let attempt = 0; ; attempt++) {
      try {
        await deps.maker.closeSession(active.id);
        return;
      } catch (error) {
        const message = safeError(error);
        log.warn(`Could not close automation session: ${message}`);
        if (attempt > 0) return message;
      }
    }
  };

  const execute = async (): Promise<Exit> => {
    signal.throwIfAborted();
    if (!isPsbSessionHeaderTransport(input.psbRemoteHostId) || !input.workingDir.trim()
      || !input.runId.trim() || !input.attemptId.trim()) {
      throw new Error('Automation requires a PSB workspace and a review attempt');
    }
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 2_147_483_647) {
      throw new Error('Invalid automation session timeout');
    }
    timer = setTimeout(() => cancel('timeout'), input.timeoutMs);
    const endpoint = URL.canParse(url) ? new URL(url) : undefined;
    if (!endpoint || !isPsbAutoReportMcpUrl(endpoint) || endpoint.username || endpoint.password || !/^\S+$/.test(bearerToken)
      || (endpoint.protocol !== 'https:' && (endpoint.protocol !== 'http:' || endpoint.origin !== trustedPsbMcpOrigin))) {
      throw new Error('Invalid PSB automation reporting endpoint');
    }
    const execution = await deps.resolveExecution(input.engine, signal);
    signal.throwIfAborted();
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== ownerScope) {
      throw new Error('Automation account changed before opening the PSB session');
    }
    unbindWorkspace = bindMekaAutoReviewWorkspace(sessionId, {
      ownerScope, remoteHostId: input.psbRemoteHostId, signal,
    });
    const opened = await deps.maker.createSession({
      model: execution.model,
      providerId: execution.providerId,
      effort: execution.effort,
      fastMode: execution.fastMode,
      id: sessionId,
      agentKind: input.engine,
      ...(execution.agentDeviceId && canCombineAgentDeviceWithRemoteHost(input.engine, input.psbRemoteHostId)
        ? { agentDeviceId: execution.agentDeviceId } : {}),
      remoteHostId: input.psbRemoteHostId,
      workingDir: input.workingDir,
      workspaceKind: 'project',
      userPrompt: input.systemPrompt,
      mcpServers: [{ name: MEKA_AUTO_REPORT_MCP_SERVER, type: 'http', url, headers: { Authorization: `Bearer ${bearerToken}` } }],
      ...(trustedPsbMcpOrigin !== undefined ? { trustedPsbMcpOrigin } : {}),
    }, signal);
    if (signal.aborted) {
      await close(opened);
      return outcome.promise;
    }
    session = opened;

    const requestedClose = () => deps.maker.getSessionCloseReason?.(opened) === 'requested';
    const observeStatus = (status: SessionStatus): boolean => {
      if (status === 'active') return false;
      if (status === 'aborting' || (status === 'closed' && requestedClose())) {
        abort();
      } else {
        finish(crashed(`Automation session ended without a terminal turn event (${status})`));
      }
      return true;
    };
    stopStatus = opened.onStatusChange(observeStatus);
    if (observeStatus(opened.getStatus())) return outcome.promise;

    const observer = observeHookTurn(opened, {
      onSilentStopSettled: deps.onSilentStopSettled,
      log,
      onTurnTerminal: (_origin, completion) => {
        if (completion?.type !== 'done') return;
        if ((completion.data as { status?: string } | undefined)?.status === 'cancelled') abort();
        else finish({ exitKind: 'completed' });
      },
    });
    stopObserver = () => observer.stop();
    void observer.finished.then(
      () => finish({ exitKind: 'completed' }),
      error => { if (requestedClose()) abort(); else finish(crashed(error)); },
    );
    void opened.send(input.turnPrompt, { signal })
      .then(result => assertSendDispatched(result, `Meka auto-review ${input.phase}`))
      .catch(error => finish(crashed(error)));
    return outcome.promise;
  };

  let exit: Exit;
  try {
    input.signal?.addEventListener('abort', abort, { once: true });
    if (input.signal?.aborted) abort();
    exit = await Promise.race([outcome.promise, execute().catch(crashed)]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    input.signal?.removeEventListener('abort', abort);
    stopObserver?.();
    stopStatus?.();
    if (session) {
      if (signal.aborted) void session.abort().catch(error => log.warn(`Could not abort automation session: ${safeError(error)}`));
      cleanupError = await close(session);
    }
    unbindWorkspace?.();
  }

  let reportedToPsb = false;
  let reportError: string | undefined;
  try {
    reportedToPsb = await input.checkReported();
  } catch (error) {
    reportError = `Could not verify PSB report: ${safeError(error)}`;
  }
  const errorMessage = [exit.errorMessage, cleanupError, reportError].filter(Boolean).join('\n');
  return {
    sessionId,
    exitKind: exit.exitKind,
    reportedToPsb,
    fallbackReason: reportedToPsb ? null : exit.exitKind === 'completed' ? 'missing_report' : exit.exitKind,
    durationMs: Date.now() - startedAt,
    ...(errorMessage ? { errorMessage } : {}),
  };
}
