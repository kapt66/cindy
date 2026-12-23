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
import { normalizeDisplayCommand } from '@cindy/maker-shared/command-display';
import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';
import { win32 } from 'node:path';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { bindMekaAutoReviewWorkspace } from './mekaAutoReviewWorkspaceBinding.js';
import { redactSubmitErrorText, submitErrorRecord } from '../../shared/meka-submit-error.js';
import { canCombineAgentDeviceWithRemoteHost } from '../../shared/meka-router.js';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
import { observeHookTurn, type HookTurnObserverDeps, type ObservableSession } from '../hook-control/turnObserver.js';
import { MEKA_SUBMIT_PROVIDER_ID } from '../mcp-integrations/mekaVcsMcpCore.js';
import type { MekaAutoReviewRunSessionEntry } from '../../shared/meka-automation-readiness.js';
import type { PsbAutoReviewDeviceAvailability } from '../../shared/mekaAutoReviewRoutePolicy.js';
import type { MekaAutoReviewScheduleRunTerminalStatus, MekaAutoReviewSessionRegistrationHandle } from './mekaAutoReviewSessionsCore.js';
import { classifyAutoReviewFault, faultReport, isRetryablePsbError, withAutoReviewDeadline, type AutoReviewFaultCode } from './mekaAutoReviewRecovery.js';

export type MekaAutoReviewSessionMeta = Pick<MekaAutoReviewRunSessionEntry, 'sessionId' | 'phase' | 'round' | 'title' | 'startedAt'> & {
  readonly engine: EngineKind;
  readonly providerId?: string;
  readonly model?: string;
};
export type MekaAutoReviewSessionRegistrationContext = { readonly turnPrompt: string };
export type MekaAutoReviewLiveActivity = Pick<MekaAutoReviewRunSessionEntry, 'subAction' | 'lastActiveAt'>;
const waitingForModel = '等待模型输出';
const activityLimit = 80;
const runResultLimit = 500;
const runErrorLimit = 1000;
const runHeartbeatIntervalMs = 15_000;
const noOutputTimeoutMs = 5 * 60_000;
const softWrapUpToolCallLimit = 20;
const softWrapUpElapsedMs = 120_000;
const softWrapUpPrompt = '已达探索预算上限，请立即停止读取新文件并基于现有证据调用 meka_report_review_result，未验证项如实写入 summary。';
const closeTimeoutMs = 10_000;
const deviceOfflineGraceMs = 8_000;
const credentialSyntax = /(?:\b(?:bearer|basic)\s|(?:authorization|cookie|pass(?:word|wd|phrase)?|token|secret|api[_-]?key|credential|private[_-]?key|密码|口令|令牌)["']?\s*[:：=]|--[\w-]*(?:token|pass(?:word|wd|phrase)?|secret|api[-_]?key|auth|credential|user|header)[\w-]*\b|(?:^|\s)-[uUHpP]\S*|[a-z][\w+.-]*:\/\/|(?:^|[\s;$])[\w.:-]+\s*=\s*\S)/iu;
const p4Actions = new Set('add changes client delete describe diff edit info opened reconcile reopen revert shelve status sync unshelve'.split(' '));
const gitActions = new Set('add branch cat-file checkout commit diff fetch grep log ls-files merge-base read reset restore rev-parse show status switch write'.split(' '));
const buildActions = new Set('build check ci compile exec install lint run test typecheck vitest'.split(' '));
const unityActions = new Set('build changelog command diagnose doctor editors env execute inspect install install-modules license list logs open pipeline projects releases run status templates test'.split(' '));
const reviewActions = new Set('diagnose instances jira report report_fix_result report_review_result reviewers status'.split(' '));
const genericActions = new Set('check get inspect list lookup read search status'.split(' '));

function activityText(value: unknown, bearerToken: string): string {
  if (typeof value !== 'string' || value.length > 4096 || (bearerToken && value.includes(bearerToken))) return '';
  const text = value.replace(/[\p{C}\s]+/gu, ' ').trim();
  if (credentialSyntax.test(text) || /\b[A-Za-z0-9_-]{40,}\b/u.test(text)) return '';
  const redacted = redactSensitiveText(redactSubmitErrorText(text));
  return redacted === text ? text.slice(0, activityLimit) : '';
}

function toolInput(value: unknown): Record<string, unknown> {
  const row = submitErrorRecord(value);
  const encoded = row && Object.keys(row).length === 1 ? row.value : value;
  if (typeof encoded === 'string' && encoded.length <= 32_768) {
    try { return submitErrorRecord(JSON.parse(encoded)) ?? {}; } catch { return {}; }
  }
  return row ?? {};
}

function firstArgument(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : undefined;
}

function knownAction(actions: ReadonlySet<string>, ...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && actions.has(value));
}

function changelist(value: unknown): string {
  return (typeof value === 'number' || typeof value === 'string') && /^\d{1,12}$/u.test(String(value)) ? String(value) : '';
}

function commandBrief(command: unknown, bearerToken: string): string {
  const script = typeof command === 'string' && command.length <= 32_768 ? normalizeDisplayCommand(command) ?? command : '';
  const firstLine = script.trimStart().split(/[\r\n;&|<>]/u, 1)[0];
  const args: readonly unknown[] = Array.isArray(command) ? command
    : firstLine?.match(/(?:[^\s"';&|<>]+|"[^"]*"|'[^']*')+/gu) ?? [];
  const start = args.findIndex(arg => typeof arg === 'string' && !/^[\w]+=/u.test(arg));
  if (start < 0) return '';
  const raw = String(args[start]).replace(/^(['"])(.*)\1$/u, '$2');
  if (credentialSyntax.test(raw) || (bearerToken && raw.includes(bearerToken))) return '';
  const exe = activityText(win32.basename(raw), bearerToken);
  if (!/^[a-z\d][a-z\d_.+-]{0,47}$/iu.test(exe)) return '';
  const [action, parameter] = args.slice(start + 1, start + 3);
  switch (exe.toLowerCase().replace(/\.exe$/u, '')) {
    case 'p4': return [exe, knownAction(p4Actions, action), action === 'describe' ? changelist(parameter) : ''].filter(Boolean).join(' ');
    case 'git': return [exe, knownAction(gitActions, action)].filter(Boolean).join(' ');
    case 'pnpm':
    case 'npm':
    case 'yarn': return [exe, knownAction(buildActions, action), action === 'run' ? knownAction(buildActions, parameter) : ''].filter(Boolean).join(' ');
    default: return exe;
  }
}

function toolAction(data: unknown, bearerToken: string): string {
  const row = submitErrorRecord(data);
  const name = activityText(row?.mcpToolName ?? row?.toolName ?? row?.name, bearerToken)
    .replace(/^mcp(?:__.+?__|:[^:]+:)/iu, '')
    .replace(/^mcp_.+_(read|write|edit|grep|glob|bash)$/iu, '$1');
  const input = toolInput(row?.input);
  const safeText = (value: unknown) => activityText(value, bearerToken);
  const file = [input.file_path, input.path, firstArgument(input.files)].flatMap(value =>
    typeof value === 'string' && value.length <= 4096 && !credentialSyntax.test(value) && (!bearerToken || !value.includes(bearerToken))
      ? [safeText(win32.basename(value.trim()))] : []).find(Boolean);
  const actions = [input.subcommand, input.command, input.action, input.mode, firstArgument(input.args), firstArgument(input.arguments)];
  switch (name.toLowerCase()) {
    case 'read': return file ? '读取 ' + file : '读取文件';
    case 'edit': return file ? '编辑 ' + file : '编辑文件';
    case 'write': return file ? '写入 ' + file : '写入文件';
    case 'grep':
    case 'glob': return ['搜索', safeText(input.pattern)].filter(Boolean).join(' ');
    case 'bash':
    case 'exec':
    case 'exec_command':
    case 'meka_exec': {
      const description = safeText(input.description);
      if (description) return '执行：' + description;
      const brief = commandBrief(input.argv ?? input.command, bearerToken);
      return brief ? '执行命令：' + brief : '执行命令';
    }
  }
  const detail = (label: string, ...parts: (string | undefined)[]) => {
    const summary = parts.filter(Boolean).join(' ');
    return summary ? label + '：' + summary : label;
  };
  if (/^meka_p4(?:_|$)/iu.test(name)) return detail('P4 检查', knownAction(p4Actions, ...actions), changelist(input.changelist), file);
  if (/^meka_git(?:_|$)/iu.test(name)) return detail('Git 检查', knownAction(gitActions, ...actions), file);
  if (/^(?:meka_unity|unity_\w+)$/iu.test(name)) {
    return detail('Unity 检查', knownAction(unityActions, input.action, input.subcommand, input.command, firstArgument(input.args),
      firstArgument(input.arguments)) ?? (name.toLowerCase() === 'meka_unity' ? knownAction(unityActions, input.mode) : name), file);
  }
  if (/^(?:meka_review_lookup|(?:meka_)?auto_review_\w+)$/iu.test(name)) return detail('查询提审', knownAction(reviewActions, ...actions), file);
  return name ? ['调用 ' + name, file ?? knownAction(genericActions, ...actions)].filter(Boolean).join(' ') : '调用工具';
}

function eventToolName(value: unknown): string {
  const row = submitErrorRecord(value);
  const candidate = row?.toolName ?? row?.name ?? row?.tool;
  return typeof candidate === 'string' ? candidate : '';
}

function isReviewReportToolCall(value: unknown): boolean {
  const name = eventToolName(value);
  if (/(?:^|__|[:/])meka_report_review_result$/u.test(name)) return true;
  if (/(?:^|__|[_:/])call_tool$/u.test(name)) {
    const args = toolInput(submitErrorRecord(value)?.input ?? submitErrorRecord(value)?.args);
    const inner = args.tool ?? args.name;
    return typeof inner === 'string' && /(?:^|__|[:/])meka_report_review_result$/u.test(inner);
  }
  return false;
}

export interface MekaAutoReviewSessionInput {
  runId: string;
  phase: 'review' | 'fix';
  taskKind?: 'review' | 'conflict_sync';
  jiraKey?: string;
  round?: number;
  submissionTitle?: string;
  attemptId: string;
  engine: EngineKind;
  psbRemoteHostId: string;
  workingDir: string;
  systemPrompt: string;
  turnPrompt: string;
  mcpServer: { url: string; bearerToken: string; trustedPsbMcpOrigin?: string };
  timeoutMs: number;
  signal?: AbortSignal;
  onStarted?: (signal: AbortSignal) => Promise<void>;
  onSessionCreated?: (meta: MekaAutoReviewSessionMeta) => void;
  onLiveActivity?: (activity: MekaAutoReviewLiveActivity) => void;
  onFault?: (code: AutoReviewFaultCode, detail?: string) => void;
  checkReported: () => Promise<boolean>;
}

type RunnerSession = ObservableSession & Pick<Session, 'send' | 'abort' | 'getStatus'> & {
  readonly steer?: Session['steer'];
  readonly capabilities?: Pick<Session['capabilities'], 'sameTurnSteer'>;
};
type Execution = Pick<CreateSessionOptions, 'model' | 'providerId' | 'effort' | 'fastMode' | 'agentDeviceId'>;

export interface MekaAutoReviewSessionRunnerDeps<S extends RunnerSession = RunnerSession>
  extends Pick<HookTurnObserverDeps, 'log' | 'onSilentStopSettled'> {
  maker: {
    createSession(options: CreateSessionOptions, signal: AbortSignal): Promise<S>;
    closeSession: Maker['closeSession'];
    getSessionCloseReason?(session: S): ReturnType<Maker['getSessionCloseReason']>;
  };
  resolveExecution(engine: EngineKind, signal: AbortSignal): Execution | Promise<Execution>;
  isRemoteDeviceOnline?(deviceId: string): boolean | PsbAutoReviewDeviceAvailability;
  registerAutoReviewSession?(
    session: S,
    meta: MekaAutoReviewSessionMeta,
    signal: AbortSignal,
    context: MekaAutoReviewSessionRegistrationContext,
  ): Promise<MekaAutoReviewSessionRegistrationHandle | void>;
}

type ExitKind = 'completed' | 'timeout' | 'crashed' | 'aborted';
type Exit = { exitKind: ExitKind; errorMessage?: string; failureCode?: AutoReviewFaultCode };

export interface MekaAutoReviewSessionResult extends Exit {
  sessionId: string;
  reportedToPsb: boolean;
  fallbackReason: 'missing_report' | Exclude<ExitKind, 'completed'> | null;
  durationMs: number;
}

function sanitizeOutcomeSummary(raw: string, bearerToken: string, limit: number): string {
  const withoutSecret = bearerToken ? raw.replaceAll(bearerToken, '[redacted]') : raw;
  return redactSensitiveText(redactSubmitErrorText(withoutSecret)).replace(/\s+/gu, ' ').trim().slice(0, limit);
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
  let registration: MekaAutoReviewSessionRegistrationHandle | undefined;
  let stopObserver: (() => void) | undefined;
  let stopStatus: (() => void) | undefined;
  let stopActivity: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let softWrapUpTimer: ReturnType<typeof setTimeout> | undefined;
  let toolUseCount = 0;
  let reportToolCalled = false;
  let softWrapUpSent = false;
  let deviceTimer: ReturnType<typeof setInterval> | undefined;
  let offlineSince: number | undefined;
  let pendingDisconnect: Exit | undefined;
  let readRemoteAvailability: (() => PsbAutoReviewDeviceAvailability) | undefined;
  let runHeartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let cleanupError: string | undefined;
  let unbindWorkspace: (() => void) | undefined;
  const ownerScope = activeOwnerScopeKey();
  let settled = false;
  let subAction = waitingForModel;
  let lastToolAction = '';
  let assistantText = '';
  let sessionTitle = '';

  const safeError = (error: unknown): string => {
    const detail = submitErrorRecord(error);
    const cause = submitErrorRecord(detail?.cause);
    const primary = typeof detail?.message === 'string' ? detail.message : String(error);
    const causeMessage = typeof cause?.message === 'string' && cause.message && !primary.includes(cause.message) ? cause.message : '';
    const message = causeMessage ? `${primary}: ${causeMessage}` : primary;
    return redactSubmitErrorText(bearerToken ? message.replaceAll(bearerToken, '[redacted]') : message) || 'Automation session failed';
  };
  const crashed = (error: unknown, data: unknown = error): Exit => {
    const detail = typeof submitErrorRecord(data)?.message === 'string' ? safeError(data) : safeError(error);
    const failureCode = classifyAutoReviewFault(data, detail);
    return { exitKind: 'crashed', errorMessage: detail, ...(failureCode && { failureCode }) };
  };
  const log = { warn: (message: string) => deps.log.warn(safeError(message)) };
  const finish = (exit: Exit) => {
    if (settled) return false;
    settled = true;
    outcome.resolve(exit);
    if (exit.failureCode) input.onFault?.(exit.failureCode, exit.errorMessage);
    return true;
  };
  const cancel = (exitKind: 'aborted' | 'timeout' | 'crashed', failureCode?: AutoReviewFaultCode) => {
    if (finish({ exitKind, ...(failureCode && { failureCode }) })) controller.abort();
  };
  const abort = () => cancel('aborted');
  const fail = (exit: Exit) => {
    if ((!exit.failureCode || exit.failureCode === 'remote_device_offline' || exit.failureCode === 'network_transient')
      && (offlineSince !== undefined || readRemoteAvailability?.() === 'offline')) {
      offlineSince ??= Date.now();
      pendingDisconnect = exit;
    } else {
      finish(exit);
    }
  };
  const resetIdleTimer = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => cancel('timeout', 'no_output_timeout'), noOutputTimeoutMs);
    idleTimer.unref();
  };
  const close = async (active: S): Promise<void> => {
    try {
      await withAutoReviewDeadline(closeTimeoutMs, async closeSignal => {
        try {
          await deps.maker.closeSession(active.id);
        } catch (error) {
          log.warn(`Could not close automation session: ${safeError(error)}`);
          closeSignal.throwIfAborted();
          await deps.maker.closeSession(active.id);
        }
      });
    } catch (error) {
      cleanupError = safeError(error);
      log.warn(`Could not close automation session: ${cleanupError}`);
      if (submitErrorRecord(error)?.name === 'TimeoutError') {
        cleanupError = undefined;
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
    resetIdleTimer();
    const endpoint = URL.canParse(url) ? new URL(url) : undefined;
    if (!endpoint || !isPsbAutoReportMcpUrl(endpoint) || endpoint.username || endpoint.password || !/^\S+$/.test(bearerToken)
      || (endpoint.protocol !== 'https:' && (endpoint.protocol !== 'http:' || endpoint.origin !== trustedPsbMcpOrigin))) {
      throw new Error('Invalid PSB automation reporting endpoint');
    }
    const execution = await deps.resolveExecution(input.engine, signal);
    signal.throwIfAborted();
    if (execution.agentDeviceId && deps.isRemoteDeviceOnline && canCombineAgentDeviceWithRemoteHost(input.engine, input.psbRemoteHostId)) {
      const id = execution.agentDeviceId;
      const checkAvailability = deps.isRemoteDeviceOnline;
      readRemoteAvailability = () => {
        const result = checkAvailability(id);
        return typeof result === 'boolean' ? (result ? 'online' : 'offline') : result;
      };
      const checkDevice = () => {
        const availability = readRemoteAvailability?.();
        if (availability === 'online') {
          offlineSince = undefined;
          if (pendingDisconnect) finish({ ...pendingDisconnect, failureCode: 'network_transient' });
        } else if (availability === 'unavailable') {
          offlineSince = undefined;
          if (pendingDisconnect) finish(pendingDisconnect);
          else if (finish({ exitKind: 'crashed', errorMessage: '所选分享模型已不可用、已暂停或权限已变更' })) controller.abort();
        } else {
          offlineSince ??= Date.now();
          if (Date.now() - offlineSince >= deviceOfflineGraceMs) cancel('crashed', 'remote_device_offline');
        }
      };
      checkDevice();
      deviceTimer = setInterval(checkDevice, 1_000);
      deviceTimer.unref();
    }
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== ownerScope) {
      throw new Error('Automation account changed before opening the PSB session');
    }
    unbindWorkspace = bindMekaAutoReviewWorkspace(sessionId, {
      ownerScope, remoteHostId: input.psbRemoteHostId, signal,
    });
    const round = Math.max(1, input.round ?? 1);
    const stage = input.phase === 'fix' ? (input.taskKind === 'conflict_sync' ? '冲突同步' : '修改') : '审查';
    const jira = input.jiraKey?.trim() || '';
    const submissionTitle = input.submissionTitle?.split(/[\r\n\u0085\u2028\u2029]+/u).map(line => line.trim()).filter(Boolean).join(' ') || '';
    const hasJiraPrefix = Boolean(jira)
      && submissionTitle.toLowerCase().startsWith(jira.toLowerCase())
      && !/[A-Za-z0-9]/u.test(submissionTitle[jira.length] ?? '');
    const displayTitle = submissionTitle
      ? (jira && !hasJiraPrefix ? `${jira} ${submissionTitle}` : submissionTitle)
      : (jira || input.runId.slice(0, 8));
    const title = `Meka自动化${stage}(${round})：${displayTitle}`;
    const opened = await deps.maker.createSession({
      model: execution.model,
      providerId: execution.providerId,
      effort: execution.effort,
      fastMode: execution.fastMode,
      id: sessionId,
      title,
      agentKind: input.engine,
      ...(execution.agentDeviceId && canCombineAgentDeviceWithRemoteHost(input.engine, input.psbRemoteHostId)
        ? { agentDeviceId: execution.agentDeviceId } : {}),
      remoteHostId: input.psbRemoteHostId,
      workingDir: input.workingDir,
      workspaceKind: 'project',
      permissionMode: 'bypassPermissions',
      userPrompt: input.systemPrompt,
      vendorOptions: { mekaMcpProviderIds: [MEKA_SUBMIT_PROVIDER_ID], source: 'scheduler' as const },
      mcpServers: [{ name: MEKA_AUTO_REPORT_MCP_SERVER, type: 'http', url, headers: { Authorization: `Bearer ${bearerToken}` } }],
      ...(trustedPsbMcpOrigin !== undefined ? { trustedPsbMcpOrigin } : {}),
    }, signal);
    if (signal.aborted) {
      await close(opened);
      return outcome.promise;
    }
    session = opened;
    sessionTitle = title;
    const meta: MekaAutoReviewSessionMeta = {
      sessionId: opened.id,
      phase: input.phase,
      round,
      title,
      engine: input.engine,
      startedAt,
      ...(typeof execution.providerId === 'string' ? { providerId: execution.providerId } : {}),
      ...(typeof execution.model === 'string' ? { model: execution.model } : {}),
    };
    registration = (await deps.registerAutoReviewSession?.(opened, meta, signal, { turnPrompt: input.turnPrompt })) ?? undefined;
    signal.throwIfAborted();
    if (registration?.touchHeartbeat) {
      const touch = registration.touchHeartbeat;
      runHeartbeatTimer = setInterval(() => {
        if (!signal.aborted) {
          void touch(Date.now()).catch(error => log.warn(`Could not refresh automation run heartbeat: ${safeError(error)}`));
        }
      }, runHeartbeatIntervalMs);
      runHeartbeatTimer.unref?.();
    }
    input.onSessionCreated?.(meta);

    const requestedClose = () => deps.maker.getSessionCloseReason?.(opened) === 'requested';
    const observeStatus = (status: SessionStatus): boolean => {
      if (status === 'active') return false;
      if (status === 'aborting' || (status === 'closed' && requestedClose())) {
        abort();
      } else {
        fail(crashed(`Automation session ended without a terminal turn event (${status})`));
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
      error => { if (requestedClose()) abort(); else fail(crashed(error, observer.errorData ?? error)); },
    );
    if (input.onStarted) await input.onStarted(signal);
    signal.throwIfAborted();
    const onActivity = input.onLiveActivity;
    if (onActivity) onActivity({ subAction, lastActiveAt: Date.now() });
    const canSoftSteer = input.phase === 'review'
      && typeof opened.steer === 'function'
      && opened.capabilities?.sameTurnSteer?.supported === true;
    const maybeSendSoftWrapUp = (): void => {
      if (!canSoftSteer || softWrapUpSent || reportToolCalled || settled || signal.aborted) return;
      softWrapUpSent = true;
      if (softWrapUpTimer !== undefined) clearTimeout(softWrapUpTimer);
      try {
        void opened.steer!(softWrapUpPrompt, { signal }).catch(error => {
          log.warn(`Could not send auto-review wrap-up guidance: ${safeError(error)}`);
        });
      } catch (error) {
        log.warn(`Could not send auto-review wrap-up guidance: ${safeError(error)}`);
      }
    };
    stopActivity = opened.onEvent(event => {
        if (signal.aborted) return;
        resetIdleTimer();
        const type: string = event.type;
        if (input.phase === 'review' && (type === 'tool_use' || type === 'tool_call')) {
          if (isReviewReportToolCall(event.data)) {
            reportToolCalled = true;
            if (softWrapUpTimer !== undefined) clearTimeout(softWrapUpTimer);
          } else {
            toolUseCount += 1;
            if (toolUseCount >= softWrapUpToolCallLimit) maybeSendSoftWrapUp();
          }
        }
        if (type === 'text') {
          const row = submitErrorRecord(event.data);
          if (typeof row?.text === 'string') {
            assistantText = row.isFinal === true ? row.text : assistantText + row.text;
            if (assistantText.length > 4096) assistantText = assistantText.slice(-4096);
          }
        }
        if (!onActivity) return;
        switch (type) {
          case 'tool_use':
          case 'tool_call':
            lastToolAction = toolAction(event.data, bearerToken).slice(0, activityLimit);
            subAction = lastToolAction;
            break;
          case 'tool_result':
          case 'tool_result_full': {
            const suffix = ' 结果，继续分析';
            subAction = lastToolAction ? '已收到 ' + lastToolAction.slice(0, activityLimit - 4 - suffix.length) + suffix : '分析工具结果';
            break;
          }
          case 'thinking':
          case 'reasoning':
            subAction = '分析代码与规则中';
            break;
          case 'text':
          case 'assistant':
            subAction = input.taskKind === 'conflict_sync' ? '整理冲突同步结论中' : '整理审查结论中';
            break;
        }
        onActivity({ subAction, lastActiveAt: Date.now() });
    });
    if (canSoftSteer) {
      softWrapUpTimer = setTimeout(maybeSendSoftWrapUp, softWrapUpElapsedMs);
      softWrapUpTimer.unref();
    }
    void (async () => {
      try {
        const result = await opened.send(input.turnPrompt, { signal });
        assertSendDispatched(result, `Meka auto-review ${input.phase}`);
      } catch (error) {
        fail(crashed(error));
      }
    })();
    return outcome.promise;
  };

  let exit: Exit;
  try {
    input.signal?.addEventListener('abort', abort, { once: true });
    if (input.signal?.aborted) abort();
    exit = await Promise.race([outcome.promise, execute().catch(error => {
      fail(crashed(error));
      return outcome.promise;
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    clearTimeout(idleTimer);
    if (softWrapUpTimer !== undefined) clearTimeout(softWrapUpTimer);
    clearInterval(deviceTimer);
    if (runHeartbeatTimer !== undefined) clearInterval(runHeartbeatTimer);
    input.signal?.removeEventListener('abort', abort);
    stopObserver?.();
    stopStatus?.();
    stopActivity?.();
    if (session) {
      if (signal.aborted) void session.abort().catch(error => log.warn(`Could not abort automation session: ${safeError(error)}`));
      await close(session);
    }
    unbindWorkspace?.();
  }

  let reportedToPsb = false;
  let reportError: string | undefined;
  try {
    reportedToPsb = await input.checkReported();
  } catch (error) {
    reportError = `Could not verify PSB report: ${safeError(error)}`;
    if (!exit.failureCode && isRetryablePsbError(error, true)) exit = { ...exit, failureCode: 'psb_unavailable' };
  }
  const errorDetail = [exit.errorMessage, cleanupError, reportError].filter(Boolean).join('\n');
  const errorMessage = exit.failureCode ? faultReport(exit.failureCode, errorDetail).errorMessage : errorDetail;
  if (registration?.finishRun) {
    const runStatus: MekaAutoReviewScheduleRunTerminalStatus = exit.exitKind === 'completed' && reportedToPsb
      ? 'success'
      : exit.exitKind === 'aborted'
        ? 'aborted'
        : 'failed';
    const resultText = runStatus === 'success'
      ? sanitizeOutcomeSummary(assistantText, bearerToken, runResultLimit) || `${sessionTitle || 'Meka AI 自动审查'} 已完成并已向 PSB 回报结果。`
      : undefined;
    const runErrorMsg = runStatus === 'success'
      ? undefined
      : sanitizeOutcomeSummary(errorMessage, bearerToken, runErrorLimit) || (
        runStatus === 'aborted'
          ? '自动审查会话已取消。'
          : exit.exitKind === 'timeout'
            ? 'AI 自动审查会话超时，尚未回报结果。'
            : exit.exitKind === 'completed'
              ? 'AI 会话已结束，尚未向 PSB 回报审查结果。'
              : 'AI 自动审查会话执行失败。'
      );
    try {
      await registration.finishRun({
        status: runStatus,
        finishedAt: Date.now(),
        ...(resultText !== undefined ? { resultText } : {}),
        ...(runErrorMsg !== undefined ? { errorMsg: runErrorMsg } : {}),
      });
    } catch (error) {
      log.warn(`Could not update automation run record: ${safeError(error)}`);
    }
  }
  return {
    sessionId,
    exitKind: exit.exitKind,
    ...(exit.failureCode && { failureCode: exit.failureCode }),
    reportedToPsb,
    fallbackReason: reportedToPsb ? null : exit.exitKind === 'completed' ? 'missing_report' : exit.exitKind,
    durationMs: Date.now() - startedAt,
    ...(errorMessage ? { errorMessage } : {}),
  };
}
