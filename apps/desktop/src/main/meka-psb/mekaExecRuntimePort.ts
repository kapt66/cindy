import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';
import { redactSubmitCredentials } from '../../shared/meka-submit-error.js';
import type { MekaExecInput, MekaExecResult } from '../mcp-integrations/mekaExecToolCore.js';
import type { McprExecRequest, McprExecResult } from '../maker-host/mcpr-tunnel.js';
import { killProcessTree } from '../meka-p4-host/p4ProcessControl.js';

export type WorkspaceExec = (request: McprExecRequest, signal: AbortSignal) => Promise<McprExecResult>;

export function execFailure(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

export function redactToolOutput(value: string): string {
  return redactSensitiveText(redactSubmitCredentials(value));
}

export function resolveWorkspaceCwd(root: string, requested?: string): string {
  const paths = path.win32.isAbsolute(root) && !root.startsWith('/') ? path.win32 : path.posix;
  if (!paths.isAbsolute(root) || (requested && paths === path.win32 && /^[a-z]:(?![\\/])/iu.test(requested))) {
    execFailure('MEKA_EXEC_CWD_DENIED', '无法验证当前会话的工作区目录。');
  }
  const candidate = paths.resolve(root, requested ?? '.');
  const relative = paths.relative(root, candidate);
  if (relative === '..' || relative.startsWith('..' + paths.sep) || paths.isAbsolute(relative)) {
    execFailure('MEKA_EXEC_CWD_DENIED', '指定目录在当前会话工作区之外。');
  }
  return candidate;
}

export async function canonicalLocalCwd(root: string, requested?: string): Promise<string> {
  const candidate = resolveWorkspaceCwd(root, requested);
  const result = await Promise.all([realpath(root), realpath(candidate), stat(candidate)]).catch(() =>
    execFailure('MEKA_EXEC_CWD_DENIED', '无法读取或验证当前会话工作区中的指定目录。'));
  if (!result[2].isDirectory()) execFailure('MEKA_EXEC_CWD_DENIED', '指定路径必须是目录。');
  return resolveWorkspaceCwd(result[0], result[1]);
}

export async function readRemoteWorkspaceRoot(run: WorkspaceExec, signal: AbortSignal): Promise<string> {
  const result = await run({ cmd: 'pwd', args: ['-P'], timeoutMs: 5_000 }, signal).catch(async error => {
    signal.throwIfAborted();
    if (!(error instanceof Error) || !/ENOENT|EXEC_SPAWN|EXEC_FAILED/u.test(error.message)) throw error;
    return run({ cmd: 'cmd.exe', args: ['/d', '/c', 'cd'], timeoutMs: 5_000 }, signal);
  });
  const root = result.stdout.trimEnd();
  if (result.exitCode !== 0 || /[\p{Cc}]/u.test(root)) execFailure('MEKA_EXEC_CWD_DENIED', '无法读取远程工作区目录。');
  return resolveWorkspaceCwd(root);
}

export function translateRemoteCwd(root: string, sessionPath: string, requested?: string) {
  if (!requested) return root;
  const virtual = sessionPath.replaceAll('\\', '/').replace(/\/+$/u, '');
  const supplied = requested.replaceAll('\\', '/');
  if (virtual.startsWith('/') && (supplied === virtual || supplied.startsWith(virtual + '/'))) {
    return resolveWorkspaceCwd(root, supplied.slice(virtual.length).replace(/^\//u, ''));
  }
  return resolveWorkspaceCwd(root, requested);
}

export async function requireWritableReviewWorkspace(run: WorkspaceExec, signal: AbortSignal): Promise<void> {
  const result = await run({ cmd: '/usr/bin/test', args: ['-w', '.'], timeoutMs: 5_000 }, signal);
  if (result.exitCode !== 0) execFailure('MEKA_REVIEW_WORKSPACE_READ_ONLY', '当前审查沙箱只读，无法执行写操作。');
}

function captureOutput(limit: number) {
  let remaining = limit;
  let truncated = false;
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  return {
    append(stream: 'stdout' | 'stderr', bytes: Buffer) {
      if (bytes.length > remaining) truncated = true;
      const kept = bytes.subarray(0, remaining);
      if (kept.length) (stream === 'stdout' ? stdout : stderr).push(kept);
      remaining -= kept.length;
    },
    read() {
      const decoded = (chunks: Buffer[]) => new StringDecoder('utf8').write(Buffer.concat(chunks));
      const out = Buffer.from(redactToolOutput(decoded(stdout)));
      const err = Buffer.from(redactToolOutput(decoded(stderr)));
      const stdoutBytes = out.subarray(0, limit);
      const stderrBytes = err.subarray(0, limit - stdoutBytes.length);
      return { stdout: decoded([stdoutBytes]), stderr: decoded([stderrBytes]),
        truncated: truncated || out.length + err.length > limit };
    },
  };
}

export async function runLocalWorkspaceExec(
  request: McprExecRequest & { cwd: string; maxOutputBytes: number; ambientEnv?: NodeJS.ProcessEnv },
  signal: AbortSignal,
): Promise<MekaExecResult> {
  signal.throwIfAborted();
  const started = performance.now();
  const windows = process.platform === 'win32';
  const output = captureOutput(request.maxOutputBytes);
  const child = spawn(request.cmd, [...request.args ?? []], {
    cwd: request.cwd,
    env: { ...request.ambientEnv, ...request.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: !windows,
    windowsHide: true,
  });
  let timedOut = false;
  let cleanup: Promise<void> | undefined;
  const kill = () => {
    cleanup ??= killProcessTree(child);
    if (timedOut || signal.aborted) {
      void cleanup.finally(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      });
    }
  };
  const timer = setTimeout(() => { timedOut = true; kill(); }, request.timeoutMs ?? 60_000);
  signal.addEventListener('abort', kill, { once: true });
  if (signal.aborted) kill();
  child.stdout.on('data', (bytes: Buffer) => output.append('stdout', bytes));
  child.stderr.on('data', (bytes: Buffer) => output.append('stderr', bytes));
  child.stdin.on('error', () => {});
  child.stdin.end(request.stdin);
  try {
    const status = await new Promise<{ exitCode: number | null; signal: string | null }>((resolve, reject) => {
      child.once('error', reject);
      if (!windows) child.once('exit', kill);
      child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
    });
    await cleanup;
    signal.throwIfAborted();
    return { ok: status.exitCode === 0 && !timedOut, ...status, timedOut, durationMs: Math.round(performance.now() - started),
      cwd: redactToolOutput(request.cwd), ...output.read() };
  } catch (error) {
    signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    output.append('stderr', Buffer.from(message));
    return { ok: false, exitCode: null, signal: null, timedOut, durationMs: Math.round(performance.now() - started),
      cwd: redactToolOutput(request.cwd), ...output.read() };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', kill);
  }
}

const passThroughEnv = /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|TMPDIR|TMP|TEMP|LANG|LC_.*|TERM|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|JAVA_HOME|DOTNET_ROOT)$/iu;

export function workspaceCommandEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => passThroughEnv.test(key)));
}

export async function executeMekaCommand(input: MekaExecInput, context: {
  workspacePath: string;
  signal: AbortSignal;
  authorize(details: { cwd: string; argv?: string[]; command?: string }): Promise<void>;
  assertCurrent(): void;
  remote?: WorkspaceExec;
}): Promise<MekaExecResult> {
  const { remote, signal, workspacePath } = context;
  const root = remote ? await readRemoteWorkspaceRoot(remote, signal) : workspacePath;
  const cwd = remote ? translateRemoteCwd(root, workspacePath, input.cwd) : await canonicalLocalCwd(root, input.cwd);
  await context.authorize({ cwd: redactToolOutput(cwd), argv: input.argv?.map(redactToolOutput),
    command: input.command && redactToolOutput(input.command) });
  context.assertCurrent();
  const windows = (remote ? path.win32.isAbsolute(root) && !root.startsWith('/') : process.platform === 'win32');
  const [cmd, ...args] = input.argv ?? (windows
    ? ['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(input.command!, 'utf16le').toString('base64')]
    : ['/bin/sh', '-c', input.command!]);
  const request = { cmd, args, cwd, timeoutMs: input.timeoutMs, env: input.env };
  context.assertCurrent();
  if (!remote) return runLocalWorkspaceExec({ ...request, ambientEnv: workspaceCommandEnv(), maxOutputBytes: input.maxOutputBytes }, signal);

  const started = performance.now();
  const output = captureOutput(input.maxOutputBytes);
  try {
    const status = await remote({ ...request, cwd: cwd === root ? undefined : cwd }, signal);
    output.append('stdout', Buffer.from(status.stdout));
    output.append('stderr', Buffer.from(status.stderr));
    return { ok: status.exitCode === 0, exitCode: status.exitCode, signal: status.signal, timedOut: false,
      durationMs: status.durationMs ?? Math.round(performance.now() - started), cwd: redactToolOutput(cwd), ...output.read() };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const timedOut = /^\[(?:PSB_|MCPR_|REMOTE_)?EXEC_TIMEOUT\]/u.test(message);
    const truncated = /^\[(?:PSB_|MCPR_|REMOTE_)?EXEC_TRUNCATED\]/u.test(message);
    if (/^\[(?:PSB_|MCPR_|REMOTE_)?EXEC_CWD_DENIED\]/u.test(message)) {
      execFailure('MEKA_EXEC_CWD_DENIED', redactToolOutput(message));
    }
    if (!timedOut && !truncated) throw error;
    output.append('stderr', Buffer.from(message));
    const exitCode = truncated ? Number(/exitCode=(-?\d+)/u.exec(message)?.[1] ?? Number.NaN) : Number.NaN;
    const captured = output.read();
    return { ok: exitCode === 0, exitCode: Number.isInteger(exitCode) ? exitCode : null,
      signal: null, durationMs: Math.round(performance.now() - started), cwd: redactToolOutput(cwd),
      ...captured, timedOut, truncated: truncated || captured.truncated };
  }
}
