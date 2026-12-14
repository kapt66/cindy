import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { P4CliDiagnostic } from './p4CliDiscovery.js';
import { pathKey } from './p4WorkspaceFiles.js';

const taskkillTimeoutMs = 3_000;
const workspaceScanExitTimeoutMs = 3_000;
const activeProcesses = new Set<ChildProcess>();

export function abortAllActiveP4Processes(): void {
  for (const child of activeProcesses) void killProcessTree(child, true).catch(() => {});
}

export async function killProcessTree(child: ChildProcess, atShutdown = false): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const systemRoot = process.env.SystemRoot;
    const taskkill = path.win32.join(systemRoot && path.win32.isAbsolute(systemRoot) ? systemRoot : 'C:\\Windows', 'System32', 'taskkill.exe');
    const args = ['/PID', String(pid), '/T', '/F'];
    const options = { shell: false, windowsHide: true, timeout: taskkillTimeoutMs };
    try {
      if (atShutdown) execFileSync(taskkill, args, { ...options, stdio: 'ignore' });
      else await new Promise<void>((resolve, reject) => {
        execFile(taskkill, args, options, error => error ? reject(error) : resolve());
      });
    } catch {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); }
  catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

type ProcessError = Omit<NodeJS.ErrnoException, 'code'> & { code?: string | number; killed?: boolean; signal?: NodeJS.Signals | null };
type ProcessOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; timeout: number; maxBuffer: number; stdin?: string };

export function runP4Process(executable: string, args: string[], options: ProcessOptions) {
  return new Promise<{ launched: boolean; error?: ProcessError; stdout: Buffer; stderr: Buffer }>(resolve => {
    const { signal } = options;
    signal?.throwIfAborted();
    const child = spawn(executable, args, { cwd: options.cwd, env: options.env, shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: 'pipe' });
    const launched = child.pid !== undefined;
    if (launched) {
      activeProcesses.add(child);
      const unregister = () => { activeProcesses.delete(child); };
      child.once('exit', unregister);
      child.once('close', unregister);
    }
    let error: ProcessError | undefined;
    let stopping: Promise<void> | undefined;
    function stop() {
      stopping ??= killProcessTree(child).catch(() => {});
    }
    function collect(stream: NodeJS.ReadableStream) {
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        if (stopping) return;
        size += chunk.length;
        if (size <= options.maxBuffer) chunks.push(chunk);
        else {
          error ??= Object.assign(new Error('Perforce output limit exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
          stop();
        }
      });
      return () => Buffer.concat(chunks);
    }
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    const timer = setTimeout(() => {
      error ??= Object.assign(new Error('Perforce process timed out'), { killed: true });
      stop();
    }, options.timeout);
    child.once('error', cause => { error ??= cause; });
    child.once('close', (code, exitSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      void Promise.resolve(stopping).then(() => {
        if (code !== 0 || exitSignal) error ??= Object.assign(new Error('Perforce process failed'), { code: code ?? undefined, signal: exitSignal });
        resolve({ launched, error, stdout: stdout(), stderr: stderr() });
      });
    });
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    child.stdin.on('error', stop);
    child.stdin.end(options.stdin);
  });
}

const workspaceScanGate = new Map<string, { controller: AbortController; exited: Promise<void> }>();

export async function withP4WorkspaceScan<T>(canonicalDir: string, signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>, waitOnly = false): Promise<T> {
  const key = pathKey(canonicalDir);
  const fence = waitOnly ? undefined : AbortSignal.timeout(workspaceScanExitTimeoutMs);
  while (workspaceScanGate.has(key)) {
    signal?.throwIfAborted();
    const previous = workspaceScanGate.get(key)!;
    if (!waitOnly) previous.controller.abort(new DOMException('P4 scan superseded', 'AbortError'));
    const waiting = fence && signal ? AbortSignal.any([signal, fence]) : fence ?? signal;
    if (!waiting) { await previous.exited; continue; }
    const rejectBusy = () => new P4CliDiagnostic('P4 workspace scan is still stopping. Retry in a moment.', undefined, 'P4_TIMEOUT');
    if (waiting.aborted) throw signal?.aborted ? signal.reason : rejectBusy();
    let onAbort!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal?.aborted ? signal.reason : rejectBusy());
      waiting.addEventListener('abort', onAbort, { once: true });
    });
    try { await Promise.race([previous.exited, interrupted]); }
    finally { waiting.removeEventListener('abort', onAbort); }
  }
  signal?.throwIfAborted();
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const exited = Promise.withResolvers<void>();
  workspaceScanGate.set(key, { controller, exited: exited.promise });
  try { return await run(combined); }
  finally {
    workspaceScanGate.delete(key);
    exited.resolve();
  }
}
