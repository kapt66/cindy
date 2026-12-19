import { randomUUID } from 'node:crypto';
import type { MekaUnityInput } from '../mcp-integrations/mekaUnityToolCore.js';
import type { PsbWorkspaceAccessEnsureOutcome } from '../remote-workspace/psbClient.js';
import { canonicalLocalCwd, execFailure, readRemoteWorkspaceRoot, redactToolOutput, requireWritableReviewWorkspace,
  translateRemoteCwd, type WorkspaceExec } from './mekaExecRuntimePort.js';

const privateField = /^(?:authorization|(?:set-)?cookie|.*(?:token|password|passwd|secret|privatekey|apikey|credential))$/iu;
const UNITY_OPEN_POLL_INTERVAL_MS = 2_000;
const UNITY_READY_STATES = new Set(['ready', 'running', 'connected']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function redactUnityResult(value: unknown): unknown {
  if (typeof value === 'string') return redactToolOutput(value);
  if (Array.isArray(value)) return value.map(redactUnityResult);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [redactToolOutput(key), privateField.test(key.replaceAll(/[_-]/gu, '')) ? '[redacted]' : redactUnityResult(field)]));
  }
  return value;
}

type RemoteUnityToolSuccess = { ok: boolean; result: unknown; exitCode: number | null; logSummary?: string };
type RemoteUnityToolInvalid = { ok: false; error: { code: 'MEKA_UNITY_INVALID_RESPONSE'; message: string }; exitCode: number | null; logSummary: string };
type RemoteUnityToolResponse = RemoteUnityToolSuccess | RemoteUnityToolInvalid;

async function invokeRemoteUnityTool(
  remote: WorkspaceExec,
  signal: AbortSignal,
  payload: {
    mode: MekaUnityInput['mode'];
    action: MekaUnityInput['action'];
    arguments: string[];
    projectPath?: string;
    format: NonNullable<MekaUnityInput['format']>;
    timeoutMs: number;
    callId: string;
  },
  assertCurrent: () => void,
): Promise<RemoteUnityToolResponse> {
  const result = await remote({
    cmd: 'psb-unity',
    args: ['--unity-tool'],
    timeoutMs: payload.timeoutMs,
    stdin: JSON.stringify(payload),
  }, signal);
  assertCurrent();

  let response: unknown;
  try { response = JSON.parse(result.stdout); }
  catch {
    return { ok: false, error: { code: 'MEKA_UNITY_INVALID_RESPONSE',
      message: '远程 Unity 工具未返回有效 JSON。' }, exitCode: result.exitCode,
      logSummary: redactToolOutput(result.stderr || result.stdout).trim().slice(0, 8192) };
  }
  const parsed = isRecord(response) ? response : undefined;
  const logSummary = redactToolOutput(result.stderr || (typeof parsed?.stderr === 'string' ? parsed.stderr : '')).trim().slice(0, 8192);
  return { ok: result.exitCode === 0 && parsed?.ok === true, result: redactUnityResult(response), exitCode: result.exitCode,
    ...(logSummary && { logSummary }) };
}

function isUnityPayloadReady(value: unknown, depth = 0): boolean {
  if (depth > 3 || !value) return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
    try { return isUnityPayloadReady(JSON.parse(trimmed), depth + 1); }
    catch { return false; }
  }
  if (!isRecord(value)) return false;
  if (value.ready === true || value.pipelineReady === true || value.connected === true) return true;
  for (const field of [value.pipelineState, value.state, value.status]) {
    if (typeof field === 'string' && UNITY_READY_STATES.has(field.trim().toLowerCase())) return true;
  }
  if (Array.isArray(value.instances) && value.instances.some(item => isUnityPayloadReady(item, depth + 1))) {
    return true;
  }
  return isUnityPayloadReady(value.result, depth + 1)
    || isUnityPayloadReady(value.data, depth + 1)
    || isUnityPayloadReady(value.stdout, depth + 1);
}

function isUnityStatusReady(response: RemoteUnityToolResponse): response is RemoteUnityToolSuccess {
  return response.ok && 'result' in response && isUnityPayloadReady(response.result);
}

function formatAccessEnsureFailure(outcome: Extract<PsbWorkspaceAccessEnsureOutcome, { ok: false }>) {
  const defaults: Record<typeof outcome.reason, { code: string; message: string }> = {
    'occupied-by-other': {
      code: 'WORKSPACE_OCCUPIED_BY_OTHER',
      message: '当前远程工作区正被其他同事占用，无法启动 Unity 串流会话。请确认占用状态或联系当前占用人释放后再试。',
    },
    'not-occupied': {
      code: 'WORKSPACE_NOT_OCCUPIED',
      message: '当前远程工作区尚未被你占用，无法启动 Unity 串流会话。请先占用工作区后再试。',
    },
    unsupported: {
      code: 'PSB_WORKSPACE_ACCESS_UNSUPPORTED',
      message: '当前 PSB 服务端不支持通过串流会话启动远程 Unity 工作区。',
    },
    timeout: {
      code: 'PSB_WORKSPACE_ACCESS_TIMEOUT',
      message: '等待远程工作区串流会话启动超时。请稍后检查工作区状态并重试。',
    },
    failed: {
      code: 'PSB_WORKSPACE_ACCESS_FAILED',
      message: '启动远程工作区串流会话失败。请检查工作区状态与服务端日志后重试。',
    },
  };
  const fallback = defaults[outcome.reason];
  const code = outcome.failure?.code || fallback.code;
  const message = outcome.failure?.message?.trim() || fallback.message;
  return {
    ok: false,
    error: { code, message: redactToolOutput(message) },
    reason: outcome.reason,
    ...(outcome.failure ? { failure: redactUnityResult(outcome.failure) } : {}),
  };
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export type UnityInstallation =
  | { status: 'missing' | 'disabled' | 'not_approved' | 'ambiguous' }
  | { status: 'ready'; call(tool: 'unity_inspect' | 'unity_execute', args: Record<string, unknown>, timeoutMs: number): Promise<unknown> };

export async function executeMekaUnity(input: MekaUnityInput, context: {
  workspacePath: string;
  signal: AbortSignal;
  assertCurrent(): void;
  resolvePlugin(): Promise<UnityInstallation>;
  remote?: WorkspaceExec;
  headless?: boolean;
  workspaceId?: string;
  ensureWorkspaceAccess?: (workspaceId: string) => Promise<PsbWorkspaceAccessEnsureOutcome>;
  openPollIntervalMs?: number;
}): Promise<unknown> {
  const { remote, signal, workspacePath } = context;
  const { mode, timeoutMs, projectPath, ...args } = input;
  if (!remote) {
    const plugin = await context.resolvePlugin();
    context.assertCurrent();
    switch (plugin.status) {
      case 'missing': return execFailure('MEKA_UNITY_PLUGIN_NOT_INSTALLED', '本机尚未安装 meka-unity 插件。');
      case 'disabled': return execFailure('MEKA_UNITY_PLUGIN_DISABLED', '当前工作区的 meka-unity 插件已禁用。');
      case 'not_approved': return execFailure('MEKA_UNITY_PLUGIN_NOT_APPROVED', '本机 meka-unity 插件尚未获准运行。');
      case 'ambiguous': return execFailure('MEKA_UNITY_PLUGIN_AMBIGUOUS', '本机有多个同名 meka-unity 插件实例，无法确定目标。');
      case 'ready': {
        const cwd = projectPath ? await canonicalLocalCwd(workspacePath, projectPath) : undefined;
        context.assertCurrent();
        const result = await plugin.call(mode === 'inspect' ? 'unity_inspect' : 'unity_execute',
          { ...args, ...(cwd && { projectPath: cwd }) }, timeoutMs);
        context.assertCurrent();
        return redactUnityResult(result);
      }
    }
  }

  if (mode === 'execute' && args.action === 'open') {
    if (context.headless || !context.workspaceId || !context.ensureWorkspaceAccess) {
      return {
        ok: false,
        error: {
          code: 'UNITY_OPEN_UNSUPPORTED_HEADLESS',
          message: '无头审查沙箱不支持图形界面启动 Unity Editor；请改用只读诊断或交互工作区。',
        },
      };
    }
    const deadline = Date.now() + timeoutMs;
    signal.throwIfAborted();
    context.assertCurrent();
    const access = await context.ensureWorkspaceAccess(context.workspaceId);
    context.assertCurrent();
    if (!access.ok) return formatAccessEnsureFailure(access);

    const cwd = projectPath ? translateRemoteCwd(await readRemoteWorkspaceRoot(remote, signal), workspacePath, projectPath) : undefined;
    context.assertCurrent();
    const pollIntervalMs = Math.max(0, context.openPollIntervalMs ?? UNITY_OPEN_POLL_INTERVAL_MS);
    let lastStatus: RemoteUnityToolResponse | undefined;
    while (true) {
      signal.throwIfAborted();
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      const statusResult = await invokeRemoteUnityTool(remote, signal, {
        mode: 'inspect',
        action: 'status',
        arguments: [],
        projectPath: cwd,
        format: 'json',
        timeoutMs: Math.max(1, remainingMs),
        callId: randomUUID(),
      }, () => context.assertCurrent());
      if (isUnityStatusReady(statusResult)) {
        return {
          ok: true,
          streamAccess: { state: access.state, startedByThisCall: access.startedByThisCall },
          unityState: 'ready',
          status: statusResult.result,
          ...(statusResult.logSummary && { logSummary: statusResult.logSummary }),
        };
      }
      lastStatus = statusResult;
      const afterPollRemainingMs = deadline - Date.now();
      if (afterPollRemainingMs <= 0) break;
      await abortableSleep(Math.min(pollIntervalMs, afterPollRemainingMs), signal);
    }
    return {
      ok: false,
      error: {
        code: 'UNITY_OPEN_STILL_STARTING',
        message: '串流桌面已打开，Unity 正在启动中，尚未进入就绪状态；请稍后重试 status 或 command。',
      },
      streamAccess: { state: access.state, startedByThisCall: access.startedByThisCall },
      unityState: 'starting',
      ...(lastStatus
        ? {
            lastStatus: 'result' in lastStatus
              ? lastStatus.result
              : { error: lastStatus.error, logSummary: lastStatus.logSummary },
          }
        : {}),
    };
  }

  if (mode === 'execute' && context.headless) await requireWritableReviewWorkspace(remote, signal);
  const cwd = projectPath ? translateRemoteCwd(await readRemoteWorkspaceRoot(remote, signal), workspacePath, projectPath) : undefined;
  context.assertCurrent();
  return invokeRemoteUnityTool(remote, signal, {
    mode,
    action: args.action,
    arguments: args.arguments ?? [],
    projectPath: cwd,
    format: args.format ?? 'json',
    timeoutMs,
    callId: randomUUID(),
  }, () => context.assertCurrent());
}
