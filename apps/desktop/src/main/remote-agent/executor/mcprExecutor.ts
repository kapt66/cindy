import crypto from 'node:crypto';
import path from 'node:path';

import type { BackgroundTaskSnapshot, CatastrophicDeleteMatch } from '@cindy/maker-core';

import type {
  McprExecRequest,
  McprExecResult,
} from '../../maker-host/mcpr-tunnel.js';
import {
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
} from '../../maker-host/remote-session-routing.js';
import type { ExecMcpExecutor } from './ccMcp.js';
import {
  ExecutorRequestError,
  executorCcToolDefinitions,
  type ExecutorCcToolName,
  type ExecutorConfirmation,
} from './executor.js';
import {
  CC_READ_DEFAULT_LIMIT,
  CC_READ_MAX_FULL_BYTES,
  CC_READ_MAX_LINE_CHARS,
  EXECUTOR_RAW_READ_MAX_BYTES,
  detectImageMimeFromBytes,
  textResult,
  type RawStat,
  type ToolResult,
} from './files.js';
import {
  ExecutorGate,
  type ExecutorAction,
  type ExecutorGateDecision,
  type ExecutorGateMode,
} from './gate.js';
import type { PiGrepInput, PiGrepResult } from './search.js';
import type { LocalBackgroundJobReconnectSummary } from './shell.js';
import { fetchWebPage, type GuardedFetch } from './webFetch.js';
import { ExecutorPathError, ExecutorWorkspace } from './workspace.js';

const FOREGROUND_DEFAULT_TIMEOUT_MS = 120_000;
export const AUTO_REVIEW_FOREGROUND_DEFAULT_TIMEOUT_MS = 45_000;
const FOREGROUND_MAX_TIMEOUT_MS = 600_000;
const PI_BASH_MAX_TIMEOUT_SECONDS = 1800;
const FILE_OP_TIMEOUT_MS = 30_000;
const MAX_BASH_OUTPUT_CHARS = 30_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_EDIT_FILE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_EXEC = 4;
const MAX_CONCURRENT_EXEC_CAP = 4;
const EXEC_BUSY_RETRY_DELAYS_MS = [150, 300, 600, 1200] as const;
const PI_GREP_DEFAULT_LIMIT = 100;
const PI_GREP_MAX_LINE_CHARS = 500;
const PI_GREP_MAX_OUTPUT_BYTES = 50 * 1024;
const REMOTE_GLOB_MAX_BYTES = 2 * 1024 * 1024;
const REMOTE_FIND_MAX_ENTRIES = 50_000;
const REMOTE_GREP_MAX_BYTES = 1024 * 1024;
const REMOTE_TRUNCATED_MARKER = '__CINDY_REMOTE_TRUNCATED__';

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const COMPACT_HELP: Record<Exclude<ExecutorCcToolName, 'WebFetch'>, string> = {
  Bash: 'Run a workspace command. Timeout in ms (fg max 600000).',
  BashOutput: 'Read new background output; filter is a regex.',
  KillShell: 'Stop a background command.',
  Read: 'Read absolute paths: text, images, notebooks. Optional offset and limit.',
  Write: 'Write complete file contents. Read first if it exists.',
  Edit: 'Read first. Replace unique exact text; omit Read line numbers.',
  NotebookEdit: 'Read notebook for cell IDs. Insert needs cell_type.',
};

export type McprExecRunner = (
  remoteHostId: string,
  request: McprExecRequest,
  deps?: { signal?: AbortSignal },
) => Promise<McprExecResult>;

export interface McprRemoteExecutorOptions {
  remoteHostId: string;
  workspace: ExecutorWorkspace;
  gate?: ExecutorGate;
  confirm?(
    action: ExecutorAction,
    signal: AbortSignal,
    credential: boolean,
    catastrophic?: CatastrophicDeleteMatch | null,
  ): Promise<ExecutorConfirmation>;
  credentialGrant?: { remember(): void; forget(): void; watch?(revoke: () => void): () => void };
  webFetch?: GuardedFetch;
  compactToolCatalog?: boolean | (() => boolean);
  foregroundDefaultTimeoutMs?: number;
  maxConcurrentExec?: number;
  execBusyRetryDelaysMs?: readonly number[];
  exec: McprExecRunner;
}

interface RemoteStatInfo {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  mtimeSec: number;
}

interface RemoteBackgroundJob {
  id: string;
  pid: number;
  command: string;
  logFile: string;
  exitFile: string;
  offsetBytes: number;
  startedAt: number;
  finished: boolean;
  exitCode: number | null;
}

interface NotebookCell {
  id?: string;
  cell_type?: string;
  source?: string | string[];
  outputs?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  execution_count?: number | null;
}

interface Notebook {
  cells?: NotebookCell[];
  metadata?: Record<string, unknown>;
  nbformat?: number;
  nbformat_minor?: number;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ExecutorRequestError('INVALID', 'request body must be an object');
  }
  return value as Record<string, unknown>;
}

function str(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ExecutorRequestError('INVALID', `${key} must be a non-empty string`);
  }
  return value;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ExecutorRequestError('INVALID', `${key} must be a string`);
  return value;
}

function optionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ExecutorRequestError('INVALID', `${key} must be a number`);
  }
  return value;
}

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const half = Math.floor((maxChars - 64) / 2);
  const dropped = text.length - half * 2;
  return `${text.slice(0, half)}\n... [${dropped} characters truncated] ...\n${text.slice(text.length - half)}`;
}

function formatNumberedLines(lines: string[], firstLine: number): string {
  return lines
    .map((line, index) => {
      const clipped = line.length > CC_READ_MAX_LINE_CHARS ? line.slice(0, CC_READ_MAX_LINE_CHARS) : line;
      return `${firstLine + index}\t${clipped}`;
    })
    .join('\n');
}

function cellSource(cell: NotebookCell): string {
  return Array.isArray(cell.source) ? cell.source.join('') : (cell.source ?? '');
}

function cellId(cell: NotebookCell, index: number): string {
  return typeof cell.id === 'string' && cell.id ? cell.id : `cell-${index}`;
}

function renderNotebook(raw: string): string {
  let notebook: Notebook;
  try {
    notebook = JSON.parse(raw) as Notebook;
  } catch {
    return raw;
  }
  const cells = Array.isArray(notebook.cells) ? notebook.cells : [];
  if (cells.length === 0) return '<system-reminder>Warning: the notebook has no cells.</system-reminder>';
  return cells.map((cell, index) => {
    const outputs = (cell.outputs ?? [])
      .map((output) => {
        if (typeof output.text === 'string') return output.text;
        if (Array.isArray(output.text)) return output.text.join('');
        const data = output.data as Record<string, unknown> | undefined;
        const plain = data?.['text/plain'];
        if (typeof plain === 'string') return plain;
        if (Array.isArray(plain)) return plain.join('');
        if (typeof output.ename === 'string') return `${output.ename}: ${String(output.evalue ?? '')}`;
        return '';
      })
      .filter(Boolean)
      .join('\n');
    return [
      `<cell id="${cellId(cell, index)}"><cell_type>${cell.cell_type ?? 'code'}</cell_type>`,
      cellSource(cell),
      outputs ? `<outputs>\n${outputs}\n</outputs>` : '',
      '</cell>',
    ].filter(Boolean).join('\n');
  }).join('\n');
}

function splitToNotebookSourceLines(source: string): string[] {
  if (!source) return [];
  const parts = source.split('\n');
  return parts.map((line, idx) => (idx < parts.length - 1 ? `${line}\n` : line));
}

interface RgEvent {
  type: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
  };
}

class ExecutorDenied extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutorDenied';
  }
}

function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(code) ? code : 'EXECUTOR_ERROR';
}

function isExecBusyError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && /EXEC_BUSY/i.test(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(?:MCPR_|PSB_)?EXEC_BUSY\b/i.test(message);
}

function isExecTimeoutError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && /EXEC_TIMEOUT/i.test(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(?:MCPR_|PSB_)?EXEC_TIMEOUT\b/i.test(message);
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function combineExecOutput(stdout: string, stderr: string): string {
  if (!stdout) return stderr;
  if (!stderr) return stdout;
  return stdout.endsWith('\n') ? `${stdout}${stderr}` : `${stdout}\n${stderr}`;
}

function isUtf8Buffer(data: Buffer): boolean {
  if (data.includes(0)) return false;
  const text = data.toString('utf8');
  return Buffer.from(text, 'utf8').equals(data);
}

function truncateGrepLine(line: string): { text: string; truncated: boolean } {
  return line.length > PI_GREP_MAX_LINE_CHARS
    ? { text: `${line.slice(0, PI_GREP_MAX_LINE_CHARS)}... [truncated]`, truncated: true }
    : { text: line, truncated: false };
}

function formatByteSize(bytes: number): string {
  return bytes >= 1024 ? `${Math.round(bytes / 1024)}KB` : `${bytes}B`;
}

function compileGlobSource(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.+/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close === -1) {
        out += '\\[';
      } else {
        let body = pattern.slice(i + 1, close);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        out += `[${body}]`;
        i = close;
      }
    } else if (ch === '{') {
      const close = pattern.indexOf('}', i + 1);
      if (close === -1) {
        out += '\\{';
      } else {
        const alts = pattern.slice(i + 1, close).split(',').map((part) => compileGlobSource(part));
        out += `(?:${alts.join('|')})`;
        i = close;
      }
    } else if ('.+^$()|\\'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function matchGlobPattern(relativePath: string, rawPattern: string): boolean {
  const normalizedPath = relativePath.replace(/^\.\//, '');
  const normalizedPattern = rawPattern.replace(/^\.\//, '');
  if (!normalizedPattern || normalizedPattern.startsWith('!')) return false;
  const regex = new RegExp(`^${compileGlobSource(normalizedPattern)}$`);
  if (normalizedPattern.includes('/')) {
    return regex.test(normalizedPath);
  }
  return regex.test(path.posix.basename(normalizedPath)) || regex.test(normalizedPath);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let offset = haystack.indexOf(needle); offset >= 0; offset = haystack.indexOf(needle, offset + needle.length)) {
    count += 1;
  }
  return count;
}

export async function probeMcprGitRepo(
  remoteHostId: string,
  workingDir: string,
  exec: McprExecRunner,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const result = await exec(
      remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', 'git rev-parse --is-inside-work-tree 2>/dev/null'],
        cwd: workingDir,
        timeoutMs: 5_000,
      },
      { signal },
    );
    return result.exitCode === 0 && result.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

export interface ProbedRemoteTunnelWorkspace {
  workingDir: string;
  isGitRepo: boolean;
}

export async function probeRemoteTunnelWorkspace(
  remoteHostId: string,
  opts: {
    workingDir: string;
    exec: McprExecRunner;
    signal?: AbortSignal;
  },
): Promise<ProbedRemoteTunnelWorkspace> {
  const { exec } = opts;
  if (!remoteSessionHostOwnsCwd(remoteHostId)) {
    const remoteWorkingDir = opts.workingDir.trim();
    if (!remoteWorkingDir.startsWith('/')) {
      throw new Error(
        `${remoteTransportErrorCode(remoteHostId, 'WORKSPACE_INVALID')} remote workingDir must be an absolute POSIX path: ${opts.workingDir}`,
      );
    }
    const isGitRepo = await probeMcprGitRepo(remoteHostId, remoteWorkingDir, exec, opts.signal);
    return { workingDir: path.posix.resolve(remoteWorkingDir), isGitRepo };
  }

  const script = [
    'CINDY_PWD="$(pwd -P 2>/dev/null || pwd)"',
    'CINDY_GIT="$(git rev-parse --is-inside-work-tree 2>/dev/null || echo false)"',
    'printf "PWD:%s\\nGIT:%s\\n" "$CINDY_PWD" "$CINDY_GIT"',
  ].join('\n');
  const result = await exec(
    remoteHostId,
    {
      cmd: 'bash',
      args: ['-c', script],
      timeoutMs: 10_000,
    },
    { signal: opts.signal },
  );
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || `exitCode=${result.exitCode ?? 'null'}`;
    throw new Error(
      `${remoteTransportErrorCode(remoteHostId, 'WORKSPACE_INVALID')} failed to probe remote workspace directory (${detail})`,
    );
  }
  let resolvedDir = '';
  let isGitRepo = false;
  for (const rawLine of result.stdout.split(/\r?\n/)) {
    if (rawLine.startsWith('PWD:')) {
      resolvedDir = rawLine.slice('PWD:'.length).trim();
    } else if (rawLine.startsWith('GIT:')) {
      isGitRepo = rawLine.slice('GIT:'.length).trim() === 'true';
    }
  }
  if (!resolvedDir.startsWith('/')) {
    throw new Error(
      `${remoteTransportErrorCode(remoteHostId, 'WORKSPACE_INVALID')} remote workspace did not return an absolute POSIX path: ${resolvedDir || '(empty)'}`,
    );
  }
  return {
    workingDir: path.posix.resolve(resolvedDir),
    isGitRepo,
  };
}

export class McprRemoteExecutor implements ExecMcpExecutor {
  readonly workspace: ExecutorWorkspace;
  private readonly remoteHostId: string;
  private readonly exec: McprExecRunner;
  private readonly gate: ExecutorGate;
  private readonly confirmAction?: McprRemoteExecutorOptions['confirm'];
  private readonly credentialGrant?: McprRemoteExecutorOptions['credentialGrant'];
  private readonly webFetchImpl?: GuardedFetch;
  private readonly compactToolCatalog: () => boolean;
  private readonly foregroundDefaultTimeoutMs: number;
  private readonly maxConcurrentExec: number;
  private readonly execBusyRetryDelaysMs: readonly number[];
  private readonly readMtimes = new Map<string, number>();
  private readonly bgJobs = new Map<string, RemoteBackgroundJob>();
  private readonly bgDir: string;
  private bgCounter = 0;
  private currentCwd: string;
  private closed = false;
  private activeExecCount = 0;
  private readonly execWaitQueue: Array<{
    resolve: () => void;
    reject: (error: unknown) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  }> = [];
  private permissionGeneration = 0;
  private confirmationAbort = new AbortController();
  private confirmationTail?: Promise<void>;
  private readonly unwatchCredentialGrant?: () => void;

  constructor(opts: McprRemoteExecutorOptions) {
    this.remoteHostId = opts.remoteHostId;
    this.workspace = opts.workspace;
    this.exec = opts.exec;
    this.gate = opts.gate ?? new ExecutorGate(opts.workspace, 'full', Date.now, { shell: 'posix' });
    this.confirmAction = opts.confirm;
    this.credentialGrant = opts.credentialGrant;
    this.webFetchImpl = opts.webFetch;
    this.unwatchCredentialGrant = opts.credentialGrant?.watch?.(() => this.revokeCredentialGrant());
    const compact = opts.compactToolCatalog;
    this.compactToolCatalog = typeof compact === 'function' ? compact : () => compact === true;
    const defaultTimeout = opts.foregroundDefaultTimeoutMs;
    this.foregroundDefaultTimeoutMs = typeof defaultTimeout === 'number' && Number.isFinite(defaultTimeout) && defaultTimeout > 0
      ? Math.min(Math.floor(defaultTimeout), FOREGROUND_MAX_TIMEOUT_MS)
      : FOREGROUND_DEFAULT_TIMEOUT_MS;
    const maxConcurrent = opts.maxConcurrentExec;
    this.maxConcurrentExec = typeof maxConcurrent === 'number' && Number.isFinite(maxConcurrent) && maxConcurrent >= 1
      ? Math.min(Math.floor(maxConcurrent), MAX_CONCURRENT_EXEC_CAP)
      : DEFAULT_MAX_CONCURRENT_EXEC;
    this.execBusyRetryDelaysMs = opts.execBusyRetryDelaysMs ?? EXEC_BUSY_RETRY_DELAYS_MS;
    this.currentCwd = opts.workspace.workingDir;
    this.bgDir = `/tmp/cindy-mcpr-bg-${crypto.randomBytes(6).toString('hex')}`;
  }

  getCwd(): string {
    return this.currentCwd;
  }

  setGateMode(mode: ExecutorGateMode): void {
    this.gate.setMode(mode);
    this.cancelPendingConfirmations();
    this.credentialGrant?.forget();
  }

  private revokeCredentialGrant(): void {
    this.gate.setMode(this.gate.getMode());
    this.cancelPendingConfirmations();
  }

  recordApproval(action: ExecutorAction): void {
    this.gate.recordApproval(action);
  }

  cancelPendingConfirmations(): void {
    this.permissionGeneration += 1;
    const previous = this.confirmationAbort;
    this.confirmationAbort = new AbortController();
    previous.abort();
  }

  check(action: ExecutorAction): ExecutorGateDecision {
    if (this.closed) return { ok: false, reason: 'The task has ended on the computer where it runs.' };
    return this.gate.authorize(action);
  }

  async confirm(action: ExecutorAction, signal?: AbortSignal, onPrompt?: () => void): Promise<boolean> {
    const confirm = this.confirmAction;
    if (this.closed || signal?.aborted || !confirm) return false;
    const credential = this.gate.needsCredentialConsent(action);
    if (!credential && this.gate.wouldAllow(action)) return false;
    const confirmationSignal = signal
      ? AbortSignal.any([signal, this.confirmationAbort.signal])
      : this.confirmationAbort.signal;
    const permissionGeneration = this.permissionGeneration;
    const isCurrent = () => !this.closed && !confirmationSignal.aborted
      && permissionGeneration === this.permissionGeneration;
    const previous = this.confirmationTail;
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    const slot = previous ? previous.then(() => settled) : settled;
    this.confirmationTail = slot;
    let onAbort!: () => void;
    const aborted = new Promise<false>((resolve) => {
      onAbort = () => { settle(); resolve(false); };
      confirmationSignal.addEventListener('abort', onAbort, { once: true });
    });
    const catastrophic = this.gate.catastrophicDeleteTarget(action);
    const ask = (isCredential: boolean, catastrophicMatch?: CatastrophicDeleteMatch) => {
      onPrompt?.();
      const call = catastrophicMatch
        ? confirm(action, confirmationSignal, isCredential, catastrophicMatch)
        : confirm(action, confirmationSignal, isCredential);
      return Promise.race([call.catch(() => false as ExecutorConfirmation), aborted]);
    };
    const isApproved = (answer: ExecutorConfirmation) =>
      isCurrent() && (answer === true || answer === 'session' || answer === 'trust');
    try {
      if (previous) await Promise.race([previous, aborted]);
      if (!isCurrent()) return false;
      if (this.gate.wouldAllow(action)) return true;
      let credentialConfirmation = this.gate.needsCredentialConsent(action);
      let credentialAllowed: ExecutorConfirmation = false;
      if (credentialConfirmation || !catastrophic) {
        credentialAllowed = await ask(credentialConfirmation);
        if (!isApproved(credentialAllowed)) return false;
      }

      if (!credentialConfirmation && this.gate.needsCredentialConsent(action)) {
        credentialConfirmation = true;
        credentialAllowed = await ask(true);
        if (!isApproved(credentialAllowed)) return false;
      }
      if (credentialAllowed === 'session' && credentialConfirmation && this.gate.needsCredentialConsent(action)) {
        this.gate.allowCredentialsForSession();
        this.credentialGrant?.remember();
        if (!catastrophic && this.gate.wouldAllow(action)) return true;
      }

      let catastrophicApproved = false;
      if (catastrophic) {
        const deleteAllowed = await ask(false, catastrophic);
        if (!isApproved(deleteAllowed)) return false;
        catastrophicApproved = true;
        if (!credentialConfirmation && this.gate.needsCredentialConsent(action)) {
          credentialConfirmation = true;
          credentialAllowed = await ask(true);
          if (!isApproved(credentialAllowed)) return false;
          if (credentialAllowed === 'session') {
            this.gate.allowCredentialsForSession();
            this.credentialGrant?.remember();
          }
        }
      }
      this.gate.recordLocalConfirmation(action, credentialConfirmation, catastrophicApproved);
      return true;
    } finally {
      confirmationSignal.removeEventListener('abort', onAbort);
      settle();
      void slot.then(() => {
        if (this.confirmationTail === slot) this.confirmationTail = undefined;
      });
    }
  }

  private async decide(action: ExecutorAction, signal?: AbortSignal): Promise<ExecutorGateDecision> {
    const decision = this.gate.authorize(action);
    if (decision.ok || !(await this.confirm(action, signal))) return decision;
    return this.gate.authorize(action);
  }

  private async authorize(action: ExecutorAction, signal?: AbortSignal): Promise<void> {
    const decision = await this.decide(action, signal);
    if (!decision.ok) throw new ExecutorRequestError('EACCES', decision.reason ?? 'Not allowed.');
  }

  private async authorizeTool(action: ExecutorAction, signal?: AbortSignal): Promise<void> {
    const decision = await this.decide(action, signal);
    if (!decision.ok) throw new ExecutorDenied(decision.reason ?? 'Not allowed.');
  }

  private acquireExecSlot(signal?: AbortSignal): Promise<void> {
    if (this.closed) {
      return Promise.reject(new ExecutorRequestError('CLOSED', 'The task has ended on the computer where it runs.'));
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    }
    if (this.activeExecCount < this.maxConcurrentExec) {
      this.activeExecCount += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: {
        resolve: () => void;
        reject: (error: unknown) => void;
        signal?: AbortSignal;
        onAbort?: () => void;
      } = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const index = this.execWaitQueue.indexOf(waiter);
          if (index !== -1) this.execWaitQueue.splice(index, 1);
          reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
        };
        waiter.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.execWaitQueue.push(waiter);
    });
  }

  private releaseExecSlot(): void {
    this.activeExecCount = Math.max(0, this.activeExecCount - 1);
    while (this.activeExecCount < this.maxConcurrentExec && this.execWaitQueue.length > 0) {
      const next = this.execWaitQueue.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (this.closed) {
        next.reject(new ExecutorRequestError('CLOSED', 'The task has ended on the computer where it runs.'));
        continue;
      }
      if (next.signal?.aborted) {
        next.reject(next.signal.reason instanceof Error ? next.signal.reason : new Error('aborted'));
        continue;
      }
      this.activeExecCount += 1;
      next.resolve();
      break;
    }
  }

  private async runExec(request: McprExecRequest, signal?: AbortSignal): Promise<McprExecResult> {
    let attempt = 0;
    for (;;) {
      await this.acquireExecSlot(signal);
      try {
        if (this.closed) {
          throw new ExecutorRequestError('CLOSED', 'The task has ended on the computer where it runs.');
        }
        return await this.exec(this.remoteHostId, request, { signal });
      } catch (error) {
        if (signal?.aborted || this.closed || !isExecBusyError(error) || attempt >= this.execBusyRetryDelaysMs.length) {
          throw error;
        }
      } finally {
        this.releaseExecSlot();
      }
      const delayMs = this.execBusyRetryDelaysMs[attempt] ?? 0;
      attempt += 1;
      if (delayMs > 0) await sleepWithAbort(delayMs, signal);
    }
  }

  syncBackgroundWork(): void {
  }

  listActiveBackgroundTasks(): BackgroundTaskSnapshot[] {
    return [...this.bgJobs.values()]
      .filter((job) => !job.finished)
      .map((job) => ({
        taskId: job.id,
        description: job.command.slice(0, 120),
        status: 'running',
        startedAt: job.startedAt,
      }));
  }

  stopBackgroundTask(taskId: string): boolean {
    const job = this.bgJobs.get(taskId);
    if (!job || job.finished) return false;
    job.finished = true;
    void this.killRemotePid(job.pid).catch(() => undefined);
    return true;
  }

  listLocalBackgroundJobsForReconnectNotice(): LocalBackgroundJobReconnectSummary[] {
    return [];
  }

  toolDefinitions(): ReturnType<typeof executorCcToolDefinitions> {
    const tools = executorCcToolDefinitions('linux', {
      webFetch: this.webFetchImpl !== undefined,
      backgroundExitNotification: false,
    });
    if (!this.compactToolCatalog()) return tools;
    return tools.map((tool) => {
      if (tool.name === 'WebFetch') return tool;
      const properties = Object.fromEntries(
        Object.entries(tool.inputSchema.properties).map(([key, { description: _help, ...constraints }]) => [
          key,
          constraints,
        ]),
      );
      return {
        ...tool,
        description: COMPACT_HELP[tool.name],
        inputSchema: { ...tool.inputSchema, properties },
      };
    });
  }

  async handle(op: string, rawBody: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) {
      throw new ExecutorRequestError('CLOSED', 'The task has ended on the computer where it runs.');
    }
    const body = record(rawBody);
    try {
      switch (op) {
        case 'fs.read':
          return await this.rawFsRead(body, signal);
        case 'fs.access':
          return await this.rawFsAccess(body, signal);
        case 'fs.write':
          return await this.rawFsWrite(body, signal);
        case 'fs.mkdir':
          return await this.rawFsMkdir(body, signal);
        case 'fs.stat':
          return await this.rawFsStat(body, signal);
        case 'fs.readdir':
          return await this.rawFsReaddir(body, signal);
        case 'fs.glob':
          return await this.rawFsGlob(body, signal);
        case 'fs.mime':
          return await this.rawFsMime(body, signal);
        case 'pi.grep':
          return await this.rawPiGrep(body, signal);
        case 'exec.run':
          return await this.rawExecRun(body, signal);
        default:
          throw new ExecutorRequestError('UNSUPPORTED', `unknown operation ${op}`);
      }
    } catch (error) {
      if (error instanceof ExecutorRequestError) throw error;
      throw new ExecutorRequestError(errorCode(error), this.workspace.mapTextForAgent((error as Error)?.message ?? String(error)));
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const closedError = new ExecutorRequestError('CLOSED', 'The task has ended on the computer where it runs.');
    while (this.execWaitQueue.length > 0) {
      const waiter = this.execWaitQueue.shift()!;
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
      }
      waiter.reject(closedError);
    }
    this.cancelPendingConfirmations();
    this.unwatchCredentialGrant?.();
    const running = [...this.bgJobs.values()].filter((job) => !job.finished);
    for (const job of running) job.finished = true;
    if (this.bgJobs.size === 0) return;
    const pids = running.map((job) => job.pid).filter((pid) => Number.isInteger(pid) && pid > 0);
    const killScript = [
      ...pids.map((pid) => `kill -TERM -${pid} ${pid} 2>/dev/null || true; kill -KILL -${pid} ${pid} 2>/dev/null || true`),
      'rm -rf -- "$CINDY_BG_DIR" 2>/dev/null || true',
    ].join('; ');
    await this.exec(this.remoteHostId, {
      cmd: 'bash',
      args: ['-c', killScript],
      cwd: this.workspace.workingDir,
      env: { CINDY_BG_DIR: this.bgDir },
      timeoutMs: 5_000,
    }).catch(() => undefined);
    this.bgJobs.clear();
  }

  async callTool(name: string, rawArgs: unknown, signal?: AbortSignal): Promise<ToolResult> {
    if (this.closed) return textResult('The task has ended.', true);
    let args: Record<string, unknown>;
    try {
      args = record(rawArgs ?? {});
    } catch {
      return textResult('Tool arguments must be an object.', true);
    }
    try {
      switch (name as ExecutorCcToolName) {
        case 'Bash':
          return await this.bash(args, signal);
        case 'BashOutput':
          return await this.bashOutput(args, signal);
        case 'KillShell':
          return await this.killShell(args, signal);
        case 'Read':
          return await this.read(args, signal);
        case 'Write':
          return await this.write(args, signal);
        case 'Edit':
          return await this.edit(args, signal);
        case 'NotebookEdit':
          return await this.notebookEdit(args, signal);
        case 'WebFetch':
          if (!this.webFetchImpl) return textResult(`Unknown tool: ${name}`, true);
          return this.mapToolResult(await this.webFetch(this.webFetchImpl, args, signal));
        default:
          return textResult(`Unknown tool: ${name}`, true);
      }
    } catch (error) {
      if (error instanceof ExecutorDenied) {
        return textResult(this.workspace.mapTextForAgent(error.message), true);
      }
      const message = error instanceof Error ? error.message : String(error);
      return textResult(this.workspace.mapTextForAgent(message), true);
    }
  }

  private mapToolResult(result: ToolResult): ToolResult {
    return {
      ...result,
      content: result.content.map((item) => item.type === 'text'
        ? { ...item, text: this.workspace.mapTextForAgent(item.text) }
        : item),
    };
  }

  private async webFetch(fetchImpl: GuardedFetch, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const raw = str(args, 'url').trim();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return textResult(`Not a valid URL: ${raw}`, true);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return textResult('Only http and https URLs can be fetched.', true);
    }
    if (url.username || url.password) {
      return textResult('URLs with a user name or password cannot be fetched.', true);
    }
    const startIndex = Math.max(0, Math.floor(optionalNumber(args, 'start_index') ?? 0));
    const decision = await this.decide({ kind: 'fetch', url: raw }, signal);
    if (!decision.ok) throw new ExecutorDenied(decision.reason ?? 'Not allowed.');
    return fetchWebPage(fetchImpl, { url, startIndex, allowPrivateNetwork: decision.elevated === true, signal });
  }

  private resolvePath(input: string): string {
    try {
      return this.workspace.resolve(input, this.currentCwd);
    } catch (error) {
      if (error instanceof ExecutorPathError) throw new ExecutorRequestError('INVALID', error.message);
      throw error;
    }
  }

  private recordRead(target: string, mtimeSec: number): void {
    const key = path.posix.resolve(target);
    this.readMtimes.set(key, mtimeSec);
    if (this.readMtimes.size > 4096) {
      const oldest = this.readMtimes.keys().next().value;
      if (oldest !== undefined) this.readMtimes.delete(oldest);
    }
  }

  private checkReadBeforeWrite(target: string, stat: RemoteStatInfo): string | null {
    const recorded = this.readMtimes.get(path.posix.resolve(target));
    if (recorded === undefined) {
      return 'File has not been read yet. Read it first before writing to it.';
    }
    if (stat.mtimeSec > recorded) {
      return 'File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.';
    }
    return null;
  }

  private async statRemote(target: string, signal?: AbortSignal): Promise<RemoteStatInfo> {
    const script = [
      'if [ ! -e "$CINDY_PATH" ]; then printf "MISSING\\n"; exit 0; fi',
      'if [ -d "$CINDY_PATH" ]; then printf "DIR|0|0\\n"; exit 0; fi',
      'LC_ALL=C stat -L -c "FILE|%s|%Y" -- "$CINDY_PATH"',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `stat failed for ${target}`);
    }
    const line = result.stdout.trim();
    if (line === 'MISSING') return { exists: false, isDirectory: false, size: 0, mtimeSec: 0 };
    const [kind, sizeRaw, mtimeRaw] = line.split('|');
    return {
      exists: true,
      isDirectory: kind === 'DIR',
      size: Number.parseInt(sizeRaw ?? '0', 10) || 0,
      mtimeSec: Number.parseInt(mtimeRaw ?? '0', 10) || 0,
    };
  }

  private async readRemoteBuffer(target: string, signal?: AbortSignal): Promise<Buffer> {
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', 'base64 -- "$CINDY_PATH" | tr -d "\\r\\n"'],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Failed to read ${target}`);
    }
    return Buffer.from(result.stdout.trim(), 'base64');
  }

  private async readExistingRemoteText(target: string, signal?: AbortSignal): Promise<string | null> {
    try {
      const stat = await this.statRemote(target, signal);
      if (!stat.exists || stat.isDirectory || stat.size > EXECUTOR_RAW_READ_MAX_BYTES) return null;
      const data = await this.readRemoteBuffer(target, signal);
      return isUtf8Buffer(data) ? data.toString('utf8') : null;
    } catch {
      return null;
    }
  }

  private async writeRemoteText(target: string, content: string, signal?: AbortSignal): Promise<RemoteStatInfo> {
    const script = [
      'set -e',
      'mkdir -p -- "$(dirname -- "$CINDY_PATH")"',
      'cat > "$CINDY_PATH"',
      'LC_ALL=C stat -L -c "FILE|%s|%Y" -- "$CINDY_PATH"',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        stdin: content,
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Failed to write ${target}`);
    }
    const [, sizeRaw, mtimeRaw] = result.stdout.trim().split('|');
    return {
      exists: true,
      isDirectory: false,
      size: Number.parseInt(sizeRaw ?? '0', 10) || 0,
      mtimeSec: Number.parseInt(mtimeRaw ?? '0', 10) || 0,
    };
  }

  private async writeRemoteBuffer(target: string, data: Buffer, signal?: AbortSignal): Promise<void> {
    const script = data.length > 0
      ? [
          'set -e',
          'mkdir -p -- "$(dirname -- "$CINDY_PATH")"',
          'base64 -d > "$CINDY_PATH"',
        ].join('\n')
      : [
          'set -e',
          'mkdir -p -- "$(dirname -- "$CINDY_PATH")"',
          ': > "$CINDY_PATH"',
        ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        ...(data.length > 0 ? { stdin: data.toString('base64') } : {}),
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Failed to write ${target}`);
    }
  }

  private async killRemotePid(pid: number, signal?: AbortSignal): Promise<void> {
    await this.runExec(
      {
        cmd: 'bash',
        args: [
          '-c',
          'kill -TERM -- -"$CINDY_PID" "$CINDY_PID" 2>/dev/null || true; sleep 0.1; kill -KILL -- -"$CINDY_PID" "$CINDY_PID" 2>/dev/null || true',
        ],
        cwd: this.workspace.workingDir,
        env: { CINDY_PID: String(pid) },
        timeoutMs: 10_000,
      },
      signal,
    );
  }

  private async rawFsRead(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ data: string }> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'read', path: target }, signal);
    const stat = await this.statRemote(target, signal);
    if (!stat.exists) {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, open '${target}'`);
    }
    if (stat.isDirectory) {
      throw new ExecutorRequestError('EISDIR', `EISDIR: illegal operation on a directory, read '${target}'`);
    }
    if (stat.size > EXECUTOR_RAW_READ_MAX_BYTES) {
      throw new ExecutorRequestError(
        'EXECUTOR_ERROR',
        `File is too large to read through the remote connection (${stat.size} bytes, limit ${EXECUTOR_RAW_READ_MAX_BYTES}).`,
      );
    }
    const data = await this.readRemoteBuffer(target, signal);
    return { data: this.workspace.mapOutputForAgent(data).toString('base64') };
  }

  private async rawFsAccess(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, never>> {
    const target = this.resolvePath(str(body, 'path'));
    const mode = body.mode === 'write' ? 'write' : 'read';
    await this.authorize({ kind: mode, path: target }, signal);
    const script = [
      'if [ ! -e "$CINDY_PATH" ]; then printf "ENOENT\\n"; exit 2; fi',
      'if [ ! -r "$CINDY_PATH" ]; then printf "EACCES\\n"; exit 3; fi',
      'if [ "$CINDY_MODE" = "write" ] && [ ! -w "$CINDY_PATH" ]; then printf "EACCES\\n"; exit 3; fi',
      'printf "OK\\n"',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target, CINDY_MODE: mode },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    const tag = result.stdout.trim();
    if (result.exitCode === 2 || tag === 'ENOENT') {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, access '${target}'`);
    }
    if (result.exitCode === 3 || tag === 'EACCES') {
      throw new ExecutorRequestError('EACCES', `EACCES: permission denied, access '${target}'`);
    }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `access failed for ${target}`);
    }
    return {};
  }

  private async rawFsWrite(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, never>> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'write', path: target }, signal);
    if (typeof body.data !== 'string') {
      throw new ExecutorRequestError('INVALID', 'data must be a base64 string');
    }
    const rawBuffer = Buffer.from(body.data, 'base64');
    const existingText = isUtf8Buffer(rawBuffer) && this.workspace.toAgentPath(this.workspace.workingDir) !== this.workspace.workingDir
      ? await this.readExistingRemoteText(target, signal)
      : null;
    const mapped = this.workspace.mapInputFromAgent(rawBuffer, existingText);
    await this.writeRemoteBuffer(target, mapped, signal);
    return {};
  }

  private async rawFsMkdir(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, never>> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'write', path: target }, signal);
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', 'mkdir -p -- "$CINDY_PATH"'],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `mkdir failed for ${target}`);
    }
    return {};
  }

  private async rawFsStat(body: Record<string, unknown>, signal?: AbortSignal): Promise<RawStat> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'read', path: target }, signal);
    const script = [
      'if [ ! -e "$CINDY_PATH" ]; then printf "ENOENT\\n"; exit 2; fi',
      'if [ -f "$CINDY_PATH" ]; then kind="file";',
      'elif [ -d "$CINDY_PATH" ]; then kind="directory";',
      'elif [ -L "$CINDY_PATH" ]; then kind="symlink";',
      'else kind="other"; fi',
      'meta=$(LC_ALL=C stat -L -c "%s|%Y" -- "$CINDY_PATH" 2>/dev/null || LC_ALL=C stat -L -f "%z|%m" -- "$CINDY_PATH")',
      'printf "%s|%s\\n" "$kind" "$meta"',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    const line = result.stdout.trim();
    if (result.exitCode === 2 || line === 'ENOENT') {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, stat '${target}'`);
    }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `stat failed for ${target}`);
    }
    const [kindRaw, sizeRaw, mtimeRaw] = line.split('|');
    const type: RawStat['type'] = kindRaw === 'file' || kindRaw === 'directory' || kindRaw === 'symlink'
      ? kindRaw
      : 'other';
    const size = Number.parseInt(sizeRaw ?? '0', 10) || 0;
    const mtimeSec = Number.parseFloat(mtimeRaw ?? '0');
    const mtimeMs = Number.isFinite(mtimeSec) ? Math.round(mtimeSec * 1000) : 0;
    return { type, size, mtimeMs };
  }

  private async rawFsReaddir(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ entries: string[] }> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'read', path: target, scope: 'tree' }, signal);
    const script = [
      'if [ ! -e "$CINDY_PATH" ]; then printf "ENOENT\\n"; exit 2; fi',
      'if [ ! -d "$CINDY_PATH" ]; then printf "ENOTDIR\\n"; exit 3; fi',
      'if [ ! -r "$CINDY_PATH" ]; then printf "EACCES\\n"; exit 4; fi',
      'shopt -s dotglob nullglob',
      'entries=("$CINDY_PATH"/*)',
      'if [ ${#entries[@]} -gt 0 ]; then',
      '  for entry in "${entries[@]}"; do',
      '    name="${entry##*/}"',
      '    if [ "$name" = "." ] || [ "$name" = ".." ]; then continue; fi',
      '    printf "%s\\0" "$name"',
      '  done | base64 | tr -d "\\r\\n"',
      'fi',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    const raw = result.stdout.trim();
    if (result.exitCode === 2 || raw === 'ENOENT') {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, scandir '${target}'`);
    }
    if (result.exitCode === 3 || raw === 'ENOTDIR') {
      throw new ExecutorRequestError('ENOTDIR', `ENOTDIR: not a directory, scandir '${target}'`);
    }
    if (result.exitCode === 4 || raw === 'EACCES') {
      throw new ExecutorRequestError('EACCES', `EACCES: permission denied, scandir '${target}'`);
    }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `readdir failed for ${target}`);
    }
    if (!raw) return { entries: [] };
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    const parts = decoded.split('\0');
    if (parts.length > 0 && parts.at(-1) === '') parts.pop();
    return { entries: parts };
  }

  private async rawFsGlob(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ paths: string[] }> {
    const cwd = this.resolvePath(str(body, 'cwd'));
    await this.authorize({ kind: 'read', path: cwd, scope: 'tree' }, signal);
    const pattern = str(body, 'pattern');
    const limit = Math.max(1, Math.min(Math.floor(optionalNumber(body, 'limit') ?? 1000), 10_000));
    const script = [
      'if [ ! -e "$CINDY_ROOT" ]; then printf "ENOENT\\n"; exit 2; fi',
      'if [ ! -d "$CINDY_ROOT" ]; then printf "ENOTDIR\\n"; exit 3; fi',
      'cd -- "$CINDY_ROOT" || exit 1',
      'limit_nul() {',
      '  local max_count="$1" max_bytes="$2" count=0 bytes=0 item',
      '  while IFS= read -r -d "" item; do',
      '    count=$((count + 1))',
      '    bytes=$((bytes + ${#item} + 1))',
      '    printf "%s\\0" "$item"',
      '    if [ "$count" -ge "$max_count" ] || [ "$bytes" -ge "$max_bytes" ]; then break; fi',
      '  done',
      '}',
      'if command -v rg >/dev/null 2>&1; then',
      '  printf "RG\\n"',
      '  rg --files --hidden --glob \'!.git\' --glob "$CINDY_PATTERN" --null | limit_nul "$CINDY_LIMIT" "$CINDY_MAX_BYTES" | base64 | tr -d "\\r\\n"',
      '  rc=${PIPESTATUS[0]}',
      '  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ] && [ "$rc" -ne 141 ]; then exit "$rc"; fi',
      'else',
      '  printf "FIND\\n"',
      '  find . -name .git -prune -o -type f -print0 | limit_nul "$CINDY_FIND_LIMIT" "$CINDY_MAX_BYTES" | base64 | tr -d "\\r\\n"',
      'fi',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_ROOT: cwd,
          CINDY_PATTERN: pattern,
          CINDY_LIMIT: String(limit),
          CINDY_FIND_LIMIT: String(REMOTE_FIND_MAX_ENTRIES),
          CINDY_MAX_BYTES: String(REMOTE_GLOB_MAX_BYTES),
        },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    const firstNl = result.stdout.indexOf('\n');
    const header = (firstNl === -1 ? result.stdout : result.stdout.slice(0, firstNl)).trim();
    if (result.exitCode === 2 || header === 'ENOENT') {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, glob '${cwd}'`);
    }
    if (result.exitCode === 3 || header === 'ENOTDIR') {
      throw new ExecutorRequestError('ENOTDIR', `ENOTDIR: not a directory, glob '${cwd}'`);
    }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `glob failed in ${cwd}`);
    }
    const payload = firstNl === -1 ? '' : result.stdout.slice(firstNl + 1).trim();
    if (!payload) return { paths: [] };
    const decoded = Buffer.from(payload, 'base64').toString('utf8');
    const rawEntries = decoded.split('\0');
    if (rawEntries.length > 0 && rawEntries.at(-1) === '') rawEntries.pop();
    const matched: string[] = [];
    for (const entry of rawEntries) {
      const rel = entry.replace(/^\.\//, '');
      if (!rel) continue;
      if (header === 'FIND' && !matchGlobPattern(rel, pattern)) continue;
      matched.push(this.workspace.toAgentPath(path.posix.resolve(cwd, rel)));
      if (matched.length >= limit) break;
    }
    return { paths: matched };
  }

  private async rawFsMime(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ mime: string | null }> {
    const target = this.resolvePath(str(body, 'path'));
    await this.authorize({ kind: 'read', path: target }, signal);
    const script = [
      'if [ ! -f "$CINDY_PATH" ] || [ ! -r "$CINDY_PATH" ]; then exit 0; fi',
      'head -c 16 -- "$CINDY_PATH" | base64 | tr -d "\\r\\n"',
    ].join('\n');
    try {
      const result = await this.runExec(
        {
          cmd: 'bash',
          args: ['-c', script],
          cwd: this.workspace.workingDir,
          env: { CINDY_PATH: target },
          timeoutMs: FILE_OP_TIMEOUT_MS,
        },
        signal,
      );
      if (result.exitCode !== 0) return { mime: null };
      const b64 = result.stdout.trim();
      if (!b64) return { mime: null };
      return { mime: detectImageMimeFromBytes(Buffer.from(b64, 'base64')) };
    } catch {
      return { mime: null };
    }
  }

  private async rawPiGrep(body: Record<string, unknown>, signal?: AbortSignal): Promise<PiGrepResult> {
    const params = record(body.params) as unknown as PiGrepInput;
    if (typeof params.pattern !== 'string' || !params.pattern) {
      throw new ExecutorRequestError('INVALID', 'pattern is required');
    }
    const root = this.resolvePath(typeof params.path === 'string' && params.path ? params.path : '.');
    await this.authorize({ kind: 'read', path: root, scope: 'tree' }, signal);
    const skipFile = this.confirmAction && !this.gate.needsCredentialConsent({ kind: 'read', path: root })
      ? (file: string) => this.gate.needsCredentialConsent({ kind: 'read', path: file })
      : undefined;
    const limit = Math.max(1, Math.floor(params.limit ?? PI_GREP_DEFAULT_LIMIT) || PI_GREP_DEFAULT_LIMIT);
    const context = params.context && params.context > 0 ? Math.floor(params.context) : 0;
    const script = [
      'if [ ! -e "$CINDY_ROOT" ]; then printf "ENOENT\\n"; exit 2; fi',
      'if [ -d "$CINDY_ROOT" ]; then',
      '  IS_DIR=1',
      '  SEARCH_DIR="$CINDY_ROOT"',
      '  TARGET="."',
      'else',
      '  IS_DIR=0',
      '  SEARCH_DIR="$(dirname -- "$CINDY_ROOT")"',
      '  TARGET="$(basename -- "$CINDY_ROOT")"',
      'fi',
      'cd -- "$SEARCH_DIR" || exit 1',
      'cap_lines() {',
      '  local max_bytes="$1" bytes=0 line',
      '  while IFS= read -r line; do',
      '    bytes=$((bytes + ${#line} + 1))',
      '    if [ "$bytes" -gt "$max_bytes" ]; then',
      `      printf "${REMOTE_TRUNCATED_MARKER}\\n"`,
      '      break',
      '    fi',
      '    printf "%s\\n" "$line"',
      '  done',
      '}',
      'if command -v rg >/dev/null 2>&1; then',
      '  printf "RG|%s\\n" "$IS_DIR"',
      '  args=(--json --hidden --glob \'!.git\')',
      '  if [ "$CINDY_IGNORE_CASE" = "1" ]; then args+=(--ignore-case); fi',
      '  if [ "$CINDY_LITERAL" = "1" ]; then args+=(--fixed-strings); fi',
      '  if [ "$CINDY_CONTEXT" -gt 0 ]; then args+=(--context "$CINDY_CONTEXT"); fi',
      '  if [ -n "$CINDY_GLOB" ]; then args+=(--glob "$CINDY_GLOB"); fi',
      '  rg "${args[@]}" --regexp "$CINDY_PATTERN" -- "$TARGET" | cap_lines "$CINDY_MAX_BYTES"',
      '  rc=${PIPESTATUS[0]}',
      '  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ] && [ "$rc" -ne 141 ]; then exit "$rc"; fi',
      'else',
      '  printf "GREP|%s\\n" "$IS_DIR"',
      '  args=(-n -I)',
      '  if [ "$IS_DIR" = "1" ]; then args+=(-r --exclude-dir=.git); fi',
      '  if [ "$CINDY_IGNORE_CASE" = "1" ]; then args+=(-i); fi',
      '  if [ "$CINDY_LITERAL" = "1" ]; then args+=(-F); fi',
      '  if [ "$CINDY_CONTEXT" -gt 0 ]; then args+=(-C "$CINDY_CONTEXT"); fi',
      '  if [ -n "$CINDY_GLOB" ] && [ "$IS_DIR" = "1" ]; then args+=(--include="$CINDY_GLOB"); fi',
      '  grep "${args[@]}" -e "$CINDY_PATTERN" -- "$TARGET" | cap_lines "$CINDY_MAX_BYTES"',
      '  rc=${PIPESTATUS[0]}',
      '  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ] && [ "$rc" -ne 141 ]; then exit "$rc"; fi',
      'fi',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_ROOT: root,
          CINDY_PATTERN: params.pattern,
          CINDY_GLOB: typeof params.glob === 'string' ? params.glob : '',
          CINDY_IGNORE_CASE: params.ignoreCase ? '1' : '0',
          CINDY_LITERAL: params.literal ? '1' : '0',
          CINDY_CONTEXT: String(context),
          CINDY_LIMIT: String(limit),
          CINDY_MAX_BYTES: String(REMOTE_GREP_MAX_BYTES),
        },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    const firstNl = result.stdout.indexOf('\n');
    const headerLine = (firstNl === -1 ? result.stdout : result.stdout.slice(0, firstNl)).trim();
    if (result.exitCode === 2 || headerLine === 'ENOENT') {
      throw new ExecutorRequestError('ENOENT', `ENOENT: no such file or directory, stat '${root}'`);
    }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `grep exited with code ${String(result.exitCode)}`);
    }
    const [mode = 'RG', isDirRaw = '1'] = headerLine.split('|');
    const rootIsDirectory = isDirRaw === '1';
    const searchCwd = rootIsDirectory ? root : path.posix.dirname(root);
    const rootBase = path.posix.basename(root);
    const bodyText = firstNl === -1 ? '' : result.stdout.slice(firstNl + 1);
    const rawLines = bodyText ? bodyText.split(/\r?\n/) : [];
    const outputLines: string[] = [];
    let matches = 0;
    let limitReached = false;
    let linesTruncated = false;
    let remoteTruncated = false;
    let lastPath: string | undefined;
    let lastLine = -1;
    const skipped = new Map<string, boolean>();

    const recordEntry = (
      eventType: 'match' | 'context',
      file: string,
      lineNumber: number,
      lineText: string,
    ): boolean => {
      if (skipFile) {
        let skip = skipped.get(file);
        if (skip === undefined) {
          skip = skipFile(path.posix.resolve(searchCwd, file));
          skipped.set(file, skip);
        }
        if (skip) return false;
      }
      const display = rootIsDirectory
        ? file.replace(/^\.[\\/]/, '').split(/[\\/]/).join('/')
        : rootBase;
      if (lastPath !== undefined && (display !== lastPath || lineNumber > lastLine + 1) && context > 0) {
        outputLines.push('--');
      }
      lastPath = display;
      lastLine = lineNumber;
      const cleaned = lineText.replace(/\r?\n$/, '').replace(/\r/g, '');
      const { text: shown, truncated } = truncateGrepLine(cleaned);
      if (truncated) linesTruncated = true;
      const separator = eventType === 'match' ? ':' : '-';
      outputLines.push(`${display}${separator}${lineNumber}${separator} ${shown}`);
      if (eventType === 'match') {
        matches += 1;
        if (matches >= limit) {
          limitReached = true;
          return true;
        }
      }
      return false;
    };

    if (mode === 'RG') {
      for (const rawLine of rawLines) {
        if (!rawLine) continue;
        if (rawLine === REMOTE_TRUNCATED_MARKER) {
          remoteTruncated = true;
          break;
        }
        let event: RgEvent;
        try {
          event = JSON.parse(rawLine) as RgEvent;
        } catch {
          continue;
        }
        if (event.type !== 'match' && event.type !== 'context') continue;
        const file = event.data?.path?.text;
        const lineNumber = event.data?.line_number;
        if (!file || typeof lineNumber !== 'number') continue;
        if (recordEntry(event.type, file, lineNumber, event.data?.lines?.text ?? '')) break;
      }
    } else {
      for (const rawLine of rawLines) {
        if (!rawLine || rawLine === '--') continue;
        if (rawLine === REMOTE_TRUNCATED_MARKER) {
          remoteTruncated = true;
          break;
        }
        if (rootIsDirectory) {
          const matchResult = /^(.+?):(\d+):(.*)$/.exec(rawLine);
          if (matchResult) {
            if (recordEntry('match', matchResult[1]!, Number(matchResult[2]), matchResult[3]!)) break;
            continue;
          }
          if (context > 0) {
            const ctxResult = /^(.+?)-(\d+)-(.*)$/.exec(rawLine);
            if (ctxResult) {
              if (recordEntry('context', ctxResult[1]!, Number(ctxResult[2]), ctxResult[3]!)) break;
            }
          }
        } else {
          const matchResult = /^(\d+):(.*)$/.exec(rawLine);
          if (matchResult) {
            if (recordEntry('match', rootBase, Number(matchResult[1]), matchResult[2]!)) break;
            continue;
          }
          if (context > 0) {
            const ctxResult = /^(\d+)-(.*)$/.exec(rawLine);
            if (ctxResult) {
              if (recordEntry('context', rootBase, Number(ctxResult[1]), ctxResult[2]!)) break;
            }
          }
        }
      }
    }

    const skippedFiles = [...skipped.values()].filter(Boolean).length;
    const skippedNotice = skippedFiles > 0
      ? `matches in ${skippedFiles} credential file(s) left out; reading such a file directly asks the user for confirmation`
      : null;
    if (matches === 0) {
      return {
        text: this.workspace.mapTextForAgent(
          skippedNotice ? `No matches found\n\n[${skippedNotice}]` : 'No matches found',
        ),
      };
    }
    let output = outputLines.join('\n');
    let truncated = remoteTruncated;
    if (Buffer.byteLength(output) > PI_GREP_MAX_OUTPUT_BYTES) {
      const kept: string[] = [];
      let size = 0;
      for (const line of outputLines) {
        const next = Buffer.byteLength(line) + 1;
        if (size + next > PI_GREP_MAX_OUTPUT_BYTES) break;
        kept.push(line);
        size += next;
      }
      output = kept.join('\n');
      truncated = true;
    }
    const notices: string[] = [];
    const details: NonNullable<PiGrepResult['details']> = {};
    if (limitReached) {
      notices.push(`${limit} matches limit reached`);
      details.matchLimitReached = limit;
    }
    if (linesTruncated) {
      notices.push('long lines truncated');
      details.linesTruncated = true;
    }
    if (truncated) {
      notices.push(`${formatByteSize(PI_GREP_MAX_OUTPUT_BYTES)} limit reached`);
      details.truncated = true;
    }
    if (skippedNotice) notices.push(skippedNotice);
    if (notices.length > 0) output += `\n\n[${notices.join('. ')}]`;
    return {
      text: this.workspace.mapTextForAgent(output),
      ...(Object.keys(details).length > 0 ? { details } : {}),
    };
  }

  private async rawExecRun(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ output: string; exitCode: number | null; timedOut?: true; aborted?: true }> {
    const command = this.workspace.mapCommand(str(body, 'command'), 'bash');
    const cwd = this.resolvePath(optionalString(body, 'cwd') ?? this.workspace.workingDir);
    await this.authorize({ kind: 'exec', command, cwd, shell: 'posix' }, signal);
    const timeoutSeconds = optionalNumber(body, 'timeout');
    const timeoutMs = timeoutSeconds && timeoutSeconds > 0
      ? Math.min(timeoutSeconds, PI_BASH_MAX_TIMEOUT_SECONDS) * 1000
      : this.foregroundDefaultTimeoutMs;
    try {
      const script = [
        'cd -- "$CINDY_CWD" || exit 1',
        'eval "$CINDY_CMD"',
      ].join('\n');
      const result = await this.runExec(
        {
          cmd: 'bash',
          args: ['-c', script],
          cwd: this.workspace.workingDir,
          env: {
            CINDY_CWD: cwd,
            CINDY_CMD: command,
          },
          timeoutMs,
        },
        signal,
      );
      const combined = combineExecOutput(result.stdout, result.stderr);
      return {
        output: this.workspace.mapOutputForAgent(Buffer.from(combined, 'utf8')).toString('base64'),
        exitCode: result.exitCode,
      };
    } catch (error) {
      if (signal?.aborted) {
        return { output: '', exitCode: null, aborted: true };
      }
      if (isExecTimeoutError(error)) {
        return { output: '', exitCode: null, timedOut: true };
      }
      throw error;
    }
  }

  private async bash(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const rawCommand = args.command;
    if (typeof rawCommand !== 'string' || !rawCommand.trim()) {
      return textResult('command is required.', true);
    }
    const command = this.workspace.mapCommand(rawCommand, 'bash');
    await this.authorizeTool({ kind: 'exec', command, cwd: this.currentCwd, shell: 'posix' }, signal);
    const requestedTimeout = optionalNumber(args, 'timeout');

    if (args.run_in_background === true) {
      return await this.startBackgroundBash(command, signal);
    }

    const timeoutMs = requestedTimeout && requestedTimeout > 0
      ? Math.min(Math.floor(requestedTimeout), FOREGROUND_MAX_TIMEOUT_MS)
      : this.foregroundDefaultTimeoutMs;
    const sentinel = `__CINDY_MCPR_CWD_${crypto.randomBytes(8).toString('hex')}__`;
    const script = [
      '__cindy_emit_cwd() { printf "\\n%s:%s\\n" "$CINDY_CWD_SENTINEL" "$(pwd -P)"; }',
      'trap __cindy_emit_cwd EXIT',
      'cd -- "$CINDY_CWD" || exit 1',
      'eval "$CINDY_CMD"',
    ].join('\n');

    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_CWD: this.currentCwd,
          CINDY_CMD: command,
          CINDY_CWD_SENTINEL: sentinel,
        },
        timeoutMs,
      },
      signal,
    );

    let stdout = result.stdout;
    const marker = `\n${sentinel}:`;
    const markerIdx = stdout.lastIndexOf(marker);
    if (markerIdx !== -1) {
      const after = stdout.slice(markerIdx + marker.length);
      const nl = after.indexOf('\n');
      const nextCwd = (nl === -1 ? after : after.slice(0, nl)).trim();
      if (nextCwd.startsWith('/')) {
        this.currentCwd = path.posix.resolve(nextCwd);
      }
      stdout = stdout.slice(0, markerIdx) + (nl === -1 ? '' : after.slice(nl + 1));
    }

    const combined = [stdout, result.stderr].filter((part) => part.length > 0).join(
      stdout.length > 0 && !stdout.endsWith('\n') && result.stderr.length > 0 ? '\n' : '',
    );
    const trimmed = truncateMiddle(combined, MAX_BASH_OUTPUT_CHARS);
    const failed = result.exitCode !== 0;
    const text = failed
      ? [trimmed, `Exit code ${result.exitCode ?? 'null'}${result.signal ? ` (signal ${result.signal})` : ''}`]
          .filter(Boolean)
          .join('\n')
      : trimmed || '(no output)';
    return textResult(this.workspace.mapTextForAgent(text), failed);
  }

  private async startBackgroundBash(command: string, signal?: AbortSignal): Promise<ToolResult> {
    this.bgCounter += 1;
    const id = `mcpr-bg-${this.bgCounter}`;
    const logFile = `${this.bgDir}/${id}.log`;
    const exitFile = `${this.bgDir}/${id}.exit`;
    const launchScript = [
      'set -e',
      'cd -- "$CINDY_CWD" || exit 1',
      'mkdir -p -- "$CINDY_BG_DIR"',
      ': > "$CINDY_LOG_FILE"',
      'nohup bash -c \'eval "$CINDY_CMD"; rc=$?; printf "%s\\n" "$rc" > "$CINDY_EXIT_FILE"\' > "$CINDY_LOG_FILE" 2>&1 < /dev/null &',
      'echo $!',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', launchScript],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_CWD: this.currentCwd,
          CINDY_BG_DIR: this.bgDir,
          CINDY_LOG_FILE: logFile,
          CINDY_EXIT_FILE: exitFile,
          CINDY_CMD: command,
        },
        timeoutMs: 15_000,
      },
      signal,
    );
    const pid = Number.parseInt(result.stdout.trim().split(/\s+/).at(-1) ?? '', 10);
    if (result.exitCode !== 0 || !Number.isInteger(pid) || pid <= 0) {
      return textResult(
        this.workspace.mapTextForAgent(result.stderr.trim() || 'Failed to start background command.'),
        true,
      );
    }
    this.bgJobs.set(id, {
      id,
      pid,
      command,
      logFile,
      exitFile,
      offsetBytes: 0,
      startedAt: Date.now(),
      finished: false,
      exitCode: null,
    });
    return textResult(`Command running in background with ID: ${id}. Use BashOutput with bash_id "${id}" to read output and KillShell to stop it.`);
  }

  private async bashOutput(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const id = optionalString(args, 'bash_id') ?? optionalString(args, 'task_id') ?? optionalString(args, 'shell_id');
    if (!id) return textResult('bash_id is required.', true);
    const job = this.bgJobs.get(id);
    if (!job) return textResult(`No background command found with ID: ${id}.`, true);
    const filterRaw = optionalString(args, 'filter');
    let filterRegex: RegExp | null = null;
    if (filterRaw) {
      try {
        filterRegex = new RegExp(filterRaw);
      } catch (error) {
        return textResult(`Invalid filter regex: ${error instanceof Error ? error.message : String(error)}`, true);
      }
    }

    const script = [
      'if [ -f "$CINDY_EXIT_FILE" ]; then status="EXITED:$(cat "$CINDY_EXIT_FILE" 2>/dev/null | tr -d "\\r\\n")";',
      'elif kill -0 "$CINDY_PID" 2>/dev/null; then status="RUNNING";',
      'else status="EXITED:"; fi',
      'size=0; if [ -f "$CINDY_LOG_FILE" ]; then size=$(LC_ALL=C stat -c "%s" -- "$CINDY_LOG_FILE" 2>/dev/null || echo 0); fi',
      'printf "%s|%s\\n" "$status" "$size"',
      'if [ -f "$CINDY_LOG_FILE" ] && [ "$size" -gt "$CINDY_OFFSET" ]; then',
      '  tail -c +"$((CINDY_OFFSET + 1))" -- "$CINDY_LOG_FILE" | base64 | tr -d "\\r\\n"',
      'fi',
    ].join('\n');
    const result = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_PID: String(job.pid),
          CINDY_LOG_FILE: job.logFile,
          CINDY_EXIT_FILE: job.exitFile,
          CINDY_OFFSET: String(job.offsetBytes),
        },
        timeoutMs: 15_000,
      },
      signal,
    );
    if (result.exitCode !== 0) {
      return textResult(result.stderr.trim() || `Failed to read output for ${id}.`, true);
    }
    const [headerLine = '', b64 = ''] = result.stdout.split('\n');
    const [statusPart = 'RUNNING', sizeRaw = '0'] = headerLine.split('|');
    const size = Number.parseInt(sizeRaw, 10) || job.offsetBytes;
    if (statusPart.startsWith('EXITED:')) {
      job.finished = true;
      const codeStr = statusPart.slice('EXITED:'.length);
      job.exitCode = codeStr ? Number.parseInt(codeStr, 10) : null;
    }
    const chunkBuf = b64.trim() ? Buffer.from(b64.trim(), 'base64') : Buffer.alloc(0);
    job.offsetBytes = Math.max(job.offsetBytes + chunkBuf.length, size);
    let output = chunkBuf.toString('utf8');
    if (filterRegex && output) {
      output = output.split('\n').filter((line) => filterRegex!.test(line)).join('\n');
    }
    const statusText = job.finished
      ? `Status: exited (code ${job.exitCode ?? 'unknown'})`
      : 'Status: running';
    const body = truncateMiddle(output, MAX_BASH_OUTPUT_CHARS);
    return textResult(
      this.workspace.mapTextForAgent(body ? `${statusText}\n${body}` : `${statusText}\n(no new output)`),
    );
  }

  private async killShell(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const id = optionalString(args, 'shell_id') ?? optionalString(args, 'task_id') ?? optionalString(args, 'bash_id');
    if (!id) return textResult('shell_id is required.', true);
    const job = this.bgJobs.get(id);
    if (!job) return textResult(`No background command found with ID: ${id}.`, true);
    job.finished = true;
    await this.killRemotePid(job.pid, signal);
    return textResult(`Stopped background command ${id}.`);
  }

  private async read(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const target = this.resolvePath(str(args, 'file_path'));
    await this.authorizeTool({ kind: 'read', path: target }, signal);
    const displayPath = this.workspace.toAgentPath(target);
    const displayCwd = this.workspace.toAgentPath(this.currentCwd);
    const stat = await this.statRemote(target, signal);
    if (!stat.exists) {
      return textResult(`File does not exist. Note: your current working directory is ${displayCwd}.`, true);
    }
    if (stat.isDirectory) {
      return textResult(
        `EISDIR: illegal operation on a directory, read '${displayPath}'. Use Bash with ls to list a directory.`,
        true,
      );
    }
    const ext = path.posix.extname(target).toLowerCase();
    const imageMime = IMAGE_MIME[ext];
    if (imageMime) {
      if (stat.size > MAX_IMAGE_BYTES) {
        return textResult(`Image is too large to send to the model (${stat.size} bytes).`, true);
      }
      const data = await this.readRemoteBuffer(target, signal);
      this.recordRead(target, stat.mtimeSec);
      return { content: [{ type: 'image', data: data.toString('base64'), mimeType: imageMime }] };
    }
    if (ext === '.pdf') {
      return textResult(
        'Reading PDF files is not available on MCPRouter workspaces. Extract text with Bash (e.g. pdftotext) instead.',
        true,
      );
    }
    if (ext === '.ipynb') {
      if (stat.size > MAX_EDIT_FILE_BYTES) {
        return textResult(`Notebook is too large to read (${stat.size} bytes).`, true);
      }
      const data = await this.readRemoteBuffer(target, signal);
      this.recordRead(target, stat.mtimeSec);
      return textResult(this.workspace.mapTextForAgent(renderNotebook(data.toString('utf8'))));
    }
    const offset = optionalNumber(args, 'offset');
    const limit = optionalNumber(args, 'limit');
    const hasRange = offset !== undefined || limit !== undefined;
    if (!hasRange && stat.size > CC_READ_MAX_FULL_BYTES) {
      return textResult(
        `File content (${Math.round(stat.size / 1024)}KB) exceeds maximum allowed size (${CC_READ_MAX_FULL_BYTES / 1024}KB). Please use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`,
        true,
      );
    }
    if (stat.size === 0) {
      this.recordRead(target, stat.mtimeSec);
      return textResult('<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>');
    }
    const start = Math.max(1, Math.floor(offset ?? 1) || 1);
    const count = Math.max(1, Math.floor(limit ?? CC_READ_DEFAULT_LIMIT) || CC_READ_DEFAULT_LIMIT);

    if (stat.size <= CC_READ_MAX_FULL_BYTES) {
      const data = await this.readRemoteBuffer(target, signal);
      const rawLines = data.toString('utf8').replace(/\r\n/g, '\n').split('\n');
      if (rawLines.length > 0 && rawLines.at(-1) === '') rawLines.pop();
      const slice = rawLines.slice(start - 1, start - 1 + count);
      this.recordRead(target, stat.mtimeSec);
      if (slice.length === 0) {
        return textResult(
          `<system-reminder>Warning: the file exists but is shorter than the provided offset (${start}). The file has ${rawLines.length} lines.</system-reminder>`,
        );
      }
      return textResult(this.workspace.mapTextForAgent(formatNumberedLines(slice, start)));
    }

    const end = start + count - 1;
    const rangeScript = [
      'total=$(wc -l < "$CINDY_PATH" | tr -d " ")',
      'printf "%s\\n" "$total"',
      'sed -n "${CINDY_START},${CINDY_END}p" -- "$CINDY_PATH" | base64 | tr -d "\\r\\n"',
    ].join('\n');
    const res = await this.runExec(
      {
        cmd: 'bash',
        args: ['-c', rangeScript],
        cwd: this.workspace.workingDir,
        env: {
          CINDY_PATH: target,
          CINDY_START: String(start),
          CINDY_END: String(end),
        },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      signal,
    );
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.trim() || `Failed to read ${displayPath}`);
    }
    const [totalRaw = '0', b64 = ''] = res.stdout.split('\n');
    const total = Number.parseInt(totalRaw.trim(), 10) || 0;
    const decoded = b64.trim() ? Buffer.from(b64.trim(), 'base64').toString('utf8') : '';
    const slice = decoded ? decoded.replace(/\r\n/g, '\n').split('\n') : [];
    if (slice.length > 0 && slice.at(-1) === '') slice.pop();
    this.recordRead(target, stat.mtimeSec);
    if (slice.length === 0) {
      return textResult(
        `<system-reminder>Warning: the file exists but is shorter than the provided offset (${start}). The file has ${total} lines.</system-reminder>`,
      );
    }
    return textResult(this.workspace.mapTextForAgent(formatNumberedLines(slice, start)));
  }

  private async write(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const target = this.resolvePath(str(args, 'file_path'));
    const displayPath = this.workspace.toAgentPath(target);
    const content = args.content;
    if (typeof content !== 'string') return textResult('content must be a string.', true);
    await this.authorizeTool({ kind: 'write', path: target }, signal);
    const stat = await this.statRemote(target, signal);
    if (stat.isDirectory) {
      return textResult(`EISDIR: illegal operation on a directory, write '${displayPath}'`, true);
    }
    let existingText: string | null = null;
    if (stat.exists) {
      const problem = this.checkReadBeforeWrite(target, stat);
      if (problem) return textResult(problem, true);
      if (stat.size <= MAX_EDIT_FILE_BYTES) {
        const buf = await this.readRemoteBuffer(target, signal);
        existingText = buf.includes(0) ? null : buf.toString('utf8');
      }
    }
    const mapped = this.workspace.mapContentFromAgent(content, existingText);
    const after = await this.writeRemoteText(target, mapped, signal);
    this.recordRead(target, after.mtimeSec);
    return textResult(
      stat.exists
        ? `The file ${displayPath} has been updated successfully.`
        : `File created successfully at: ${displayPath}`,
    );
  }

  private async edit(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const target = this.resolvePath(str(args, 'file_path'));
    const displayPath = this.workspace.toAgentPath(target);
    const oldRaw = args.old_string;
    const newRaw = args.new_string;
    if (typeof oldRaw !== 'string' || typeof newRaw !== 'string') {
      return textResult('old_string and new_string must be strings.', true);
    }
    if (oldRaw === newRaw) {
      return textResult('No changes to make: old_string and new_string are exactly the same.', true);
    }
    await this.authorizeTool({ kind: 'write', path: target }, signal);
    const stat = await this.statRemote(target, signal);
    if (!stat.exists) {
      return textResult(`File does not exist: ${displayPath}.`, true);
    }
    if (stat.isDirectory) {
      return textResult(`EISDIR: illegal operation on a directory, edit '${displayPath}'`, true);
    }
    if (stat.size > MAX_EDIT_FILE_BYTES) {
      return textResult(`File is too large to edit (${stat.size} bytes).`, true);
    }
    const problem = this.checkReadBeforeWrite(target, stat);
    if (problem) return textResult(problem, true);

    const original = (await this.readRemoteBuffer(target, signal)).toString('utf8');
    const crlf = original.includes('\r\n');
    const mapped = this.workspace.mapEditFromAgent(oldRaw, newRaw, original);
    const haystack = mapped.text ?? original.replace(/\r\n/g, '\n');
    const oldNormalized = mapped.oldString.replace(/\r\n/g, '\n');
    const newNormalized = mapped.newString.replace(/\r\n/g, '\n');
    if (oldNormalized.length === 0) {
      return textResult('old_string must not be empty when editing an existing file.', true);
    }
    const matches = countOccurrences(haystack, oldNormalized);
    if (matches === 0) {
      return textResult(`String to replace not found in file: ${displayPath}.`, true);
    }
    const replaceAll = args.replace_all === true;
    if (!replaceAll && matches > 1) {
      return textResult(
        `Found ${matches} matches of the string to replace in ${displayPath}. Provide more surrounding context or set replace_all to true.`,
        true,
      );
    }
    const replaced = replaceAll
      ? haystack.split(oldNormalized).join(newNormalized)
      : haystack.replace(oldNormalized, () => newNormalized);
    const restored = mapped.restore ? mapped.restore(replaced) : replaced;
    const finalText = crlf ? restored.replace(/\r?\n/g, '\r\n') : restored;
    const after = await this.writeRemoteText(target, finalText, signal);
    this.recordRead(target, after.mtimeSec);
    return textResult(`The file ${displayPath} has been updated successfully.`);
  }

  private async notebookEdit(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const target = this.resolvePath(str(args, 'notebook_path'));
    const displayPath = this.workspace.toAgentPath(target);
    const newSourceRaw = args.new_source;
    if (typeof newSourceRaw !== 'string') return textResult('new_source must be a string.', true);
    const cellType = args.cell_type === 'markdown' || args.cell_type === 'code' ? args.cell_type : undefined;
    const editMode = args.edit_mode === 'insert' || args.edit_mode === 'delete' || args.edit_mode === 'replace'
      ? args.edit_mode
      : 'replace';
    const targetCellId = optionalString(args, 'cell_id');
    await this.authorizeTool({ kind: 'write', path: target }, signal);

    const stat = await this.statRemote(target, signal);
    if (!stat.exists) return textResult(`Notebook does not exist: ${displayPath}.`, true);
    if (stat.isDirectory) return textResult(`EISDIR: illegal operation on a directory, edit '${displayPath}'`, true);
    if (stat.size > MAX_EDIT_FILE_BYTES) return textResult(`Notebook is too large to edit (${stat.size} bytes).`, true);
    const problem = this.checkReadBeforeWrite(target, stat);
    if (problem) return textResult(problem, true);

    const original = (await this.readRemoteBuffer(target, signal)).toString('utf8');
    let notebook: Notebook;
    try {
      notebook = JSON.parse(original) as Notebook;
    } catch {
      return textResult(`Invalid notebook JSON in ${displayPath}.`, true);
    }
    if (!Array.isArray(notebook.cells)) notebook.cells = [];
    const cells = notebook.cells;
    const mappedSource = this.workspace.mapContentFromAgent(newSourceRaw, original);
    const findIndex = (): number => {
      if (!targetCellId) return -1;
      const byId = cells.findIndex((cell, index) => cellId(cell, index) === targetCellId);
      if (byId !== -1) return byId;
      const numeric = /^cell-(\d+)$/.exec(targetCellId);
      if (numeric) {
        const idx = Number.parseInt(numeric[1], 10);
        if (idx >= 0 && idx < cells.length) return idx;
      }
      return -1;
    };

    if (editMode === 'insert') {
      if (!cellType) return textResult('cell_type is required when inserting a notebook cell.', true);
      const idx = targetCellId ? findIndex() : -1;
      if (targetCellId && idx === -1) return textResult(`Cell ${targetCellId} not found in ${displayPath}.`, true);
      const inserted: NotebookCell = {
        id: crypto.randomBytes(4).toString('hex'),
        cell_type: cellType,
        metadata: {},
        source: splitToNotebookSourceLines(mappedSource),
        ...(cellType === 'code' ? { outputs: [], execution_count: null } : {}),
      };
      cells.splice(targetCellId ? idx + 1 : 0, 0, inserted);
    } else if (editMode === 'delete') {
      const idx = findIndex();
      if (idx === -1) return textResult(`Cell ${targetCellId ?? '(missing)'} not found in ${displayPath}.`, true);
      cells.splice(idx, 1);
    } else {
      const idx = findIndex();
      if (idx === -1) return textResult(`Cell ${targetCellId ?? '(missing)'} not found in ${displayPath}.`, true);
      const cell = cells[idx]!;
      if (cellType) cell.cell_type = cellType;
      cell.source = splitToNotebookSourceLines(mappedSource);
    }

    const updated = `${JSON.stringify(notebook, null, 1)}\n`;
    const after = await this.writeRemoteText(target, updated, signal);
    this.recordRead(target, after.mtimeSec);
    return textResult(`Updated notebook ${displayPath} (${editMode}).`);
  }
}
