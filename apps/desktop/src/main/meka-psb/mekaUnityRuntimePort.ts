import { randomUUID } from 'node:crypto';
import type { MekaUnityInput } from '../mcp-integrations/mekaUnityToolCore.js';
import { canonicalLocalCwd, execFailure, readRemoteWorkspaceRoot, redactToolOutput, requireWritableReviewWorkspace,
  translateRemoteCwd, type WorkspaceExec } from './mekaExecRuntimePort.js';

const privateField = /^(?:authorization|(?:set-)?cookie|.*(?:token|password|passwd|secret|privatekey|apikey|credential))$/iu;

function redactUnityResult(value: unknown): unknown {
  if (typeof value === 'string') return redactToolOutput(value);
  if (Array.isArray(value)) return value.map(redactUnityResult);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, field]) =>
      [redactToolOutput(key), privateField.test(key.replaceAll(/[_-]/gu, '')) ? '[redacted]' : redactUnityResult(field)]));
  }
  return value;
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

  if (mode === 'execute' && context.headless) await requireWritableReviewWorkspace(remote, signal);
  const cwd = projectPath ? translateRemoteCwd(await readRemoteWorkspaceRoot(remote, signal), workspacePath, projectPath) : undefined;
  context.assertCurrent();
  const result = await remote({
    cmd: 'psb-unity', args: ['--unity-tool'], timeoutMs,
    stdin: JSON.stringify({ mode, action: args.action, arguments: args.arguments ?? [], projectPath: cwd,
      format: args.format ?? 'json', timeoutMs, callId: randomUUID() }),
  }, signal);
  context.assertCurrent();

  let response: unknown;
  try { response = JSON.parse(result.stdout); }
  catch {
    return { ok: false, error: { code: 'MEKA_UNITY_INVALID_RESPONSE',
      message: '远程 Unity 工具未返回有效 JSON。' }, exitCode: result.exitCode,
      logSummary: redactToolOutput(result.stderr || result.stdout).trim().slice(0, 8192) };
  }
  const payload = response && typeof response === 'object' && !Array.isArray(response) ? response as Record<string, unknown> : undefined;
  const logSummary = redactToolOutput(result.stderr || (typeof payload?.stderr === 'string' ? payload.stderr : '')).trim().slice(0, 8192);
  return { ok: result.exitCode === 0 && payload?.ok === true, result: redactUnityResult(response), exitCode: result.exitCode,
    ...(logSummary && { logSummary }) };
}
