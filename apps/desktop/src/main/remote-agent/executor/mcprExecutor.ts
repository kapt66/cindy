/**
 * MCPRouter 远端容器的 `cindy_exec` 执行器（给 ACP 插件引擎使用，如 Antigravity）。
 *
 * 与本机 `RemoteExecutor` 实现相同的 `cindy_exec` MCP 工具面（`Bash` / `BashOutput` /
 * `KillShell` / `Read` / `Write` / `Edit` / `NotebookEdit`），但所有命令与文件读写通过
 * MCPRouter 的 `agent-tunnel?mode=exec`（`mcprExec`）在远端实例容器内落地。
 *
 * 适用于两条路径：
 *  1. 本机插件引擎 + 远端 MCPR 实例（`agentDeviceId = null, remoteHostId = 'mcpr:...'`）：
 *     由本地回环 HTTP MCP 服务暴露给本机 Antigravity；
 *  2. 远端/分享插件引擎 + 远端 MCPR 实例（`agentDeviceId != null, remoteHostId = 'mcpr:...'`）：
 *     接入 `startRemote.ts` / `router.ts`，对方电脑上的 Antigravity 经既有设备互联隧道调用这里。
 */
import crypto from 'node:crypto';
import path from 'node:path';

import type { BackgroundTaskSnapshot } from '@cindy/maker-core';

import type {
  McprExecRequest,
  McprExecResult,
} from '../../maker-host/mcpr-tunnel.js';
import {
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
} from '../../maker-host/remote-session-routing.js';
import { remoteTunnelExec } from '../../maker-host/remote-tunnel-dispatch.js';
import type { ExecMcpExecutor } from './ccMcp.js';
import {
  ExecutorRequestError,
  executorCcToolDefinitions,
  type ExecutorCcToolName,
} from './executor.js';
import {
  CC_READ_DEFAULT_LIMIT,
  CC_READ_MAX_FULL_BYTES,
  CC_READ_MAX_LINE_CHARS,
  textResult,
  type ToolResult,
} from './files.js';
import type { ExecutorAction, ExecutorGateMode } from './gate.js';
import type { LocalBackgroundJobReconnectSummary } from './shell.js';
import { ExecutorPathError, ExecutorWorkspace } from './workspace.js';

const FOREGROUND_DEFAULT_TIMEOUT_MS = 120_000;
const FOREGROUND_MAX_TIMEOUT_MS = 600_000;
const FILE_OP_TIMEOUT_MS = 30_000;
const MAX_BASH_OUTPUT_CHARS = 30_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_EDIT_FILE_BYTES = 8 * 1024 * 1024;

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
  /** 动态读取是否输出精简工具说明（如 Antigravity）。 */
  compactToolCatalog?: boolean | (() => boolean);
  /** 测试注入点；默认走 `mcprExec`。 */
  exec?: McprExecRunner;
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

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let offset = haystack.indexOf(needle); offset >= 0; offset = haystack.indexOf(needle, offset + needle.length)) {
    count += 1;
  }
  return count;
}

/** 探测隧道远端工作目录（`mcpr:` / `psb:`）是否处于 Git 仓库内（best-effort，失败一律返回 false）。 */
export async function probeMcprGitRepo(
  remoteHostId: string,
  workingDir: string,
  exec: McprExecRunner = remoteTunnelExec,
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
  /** 远端宿主机上的真实绝对 POSIX 工作目录（`psb:` 由 `pwd -P` 探测，不再使用虚拟 `/psb-remote/...`）。 */
  workingDir: string;
  isGitRepo: boolean;
}

/**
 * 解析隧道远端工作区（`mcpr:` / `psb:`）的真实 POSIX 路径与 Git 状态：
 *  - `psb:`（`ownsCwd = true`）：Cindy 持有的 `/psb-remote/<目录>` 是虚拟引用，不能作为远端 `cwd`；
 *    这里在单次 `mode=exec`（不传 `cwd`，沿用 PSB 宿主会话工作区）里同时读取 `pwd -P` 与
 *    `git rev-parse --is-inside-work-tree`，探测不到真实 POSIX 绝对路径则 fail-closed。
 *  - `mcpr:`（`ownsCwd = false`）：`workingDir` 即容器内真实 POSIX 绝对路径，校验后仅探测 Git 状态。
 */
export async function probeRemoteTunnelWorkspace(
  remoteHostId: string,
  opts: {
    workingDir: string;
    exec?: McprExecRunner;
    signal?: AbortSignal;
  },
): Promise<ProbedRemoteTunnelWorkspace> {
  const exec = opts.exec ?? remoteTunnelExec;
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
  private readonly compactToolCatalog: () => boolean;
  private readonly readMtimes = new Map<string, number>();
  private readonly bgJobs = new Map<string, RemoteBackgroundJob>();
  private readonly bgDir: string;
  private bgCounter = 0;
  private currentCwd: string;
  private closed = false;

  constructor(opts: McprRemoteExecutorOptions) {
    this.remoteHostId = opts.remoteHostId;
    this.workspace = opts.workspace;
    this.exec = opts.exec ?? remoteTunnelExec;
    const compact = opts.compactToolCatalog;
    this.compactToolCatalog = typeof compact === 'function' ? compact : () => compact === true;
    this.currentCwd = opts.workspace.workingDir;
    this.bgDir = `/tmp/cindy-mcpr-bg-${crypto.randomBytes(6).toString('hex')}`;
  }

  getCwd(): string {
    return this.currentCwd;
  }

  setGateMode(_mode: ExecutorGateMode): void {
    // MCPRouter 容器边界由远端实例承载，这里保留与 RemoteExecutor 相同的控制接口。
  }

  recordApproval(_action: ExecutorAction): void {
    // no-op: 容器级隔离由 MCPRouter 实例保障。
  }

  cancelPendingConfirmations(): void {
    // no-op: MCPRouter 容器执行器无本机确认队列。
  }

  syncBackgroundWork(): void {
    // no-op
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
      webFetch: false,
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

  async handle(op: string, _rawBody: unknown, _signal?: AbortSignal): Promise<unknown> {
    throw new ExecutorRequestError('UNSUPPORTED', `Raw executor op ${op} is not supported on MCPRouter workspaces`);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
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
        default:
          return textResult(`Unknown tool: ${name}`, true);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return textResult(this.workspace.mapTextForAgent(message), true);
    }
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
    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.currentCwd,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      { signal },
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
    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', 'base64 -- "$CINDY_PATH" | tr -d "\\r\\n"'],
        cwd: this.currentCwd,
        env: { CINDY_PATH: target },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      { signal },
    );
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `Failed to read ${target}`);
    }
    return Buffer.from(result.stdout.trim(), 'base64');
  }

  private async writeRemoteText(target: string, content: string, signal?: AbortSignal): Promise<RemoteStatInfo> {
    const script = [
      'set -e',
      'mkdir -p -- "$(dirname -- "$CINDY_PATH")"',
      'cat > "$CINDY_PATH"',
      'LC_ALL=C stat -L -c "FILE|%s|%Y" -- "$CINDY_PATH"',
    ].join('\n');
    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.currentCwd,
        env: { CINDY_PATH: target },
        stdin: content,
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      { signal },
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

  private async killRemotePid(pid: number, signal?: AbortSignal): Promise<void> {
    await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: [
          '-c',
          'kill -TERM -- -"$CINDY_PID" "$CINDY_PID" 2>/dev/null || true; sleep 0.1; kill -KILL -- -"$CINDY_PID" "$CINDY_PID" 2>/dev/null || true',
        ],
        env: { CINDY_PID: String(pid) },
        timeoutMs: 10_000,
      },
      { signal },
    );
  }

  private async bash(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const rawCommand = args.command;
    if (typeof rawCommand !== 'string' || !rawCommand.trim()) {
      return textResult('command is required.', true);
    }
    const command = this.workspace.mapCommand(rawCommand, 'bash');
    const requestedTimeout = optionalNumber(args, 'timeout');

    if (args.run_in_background === true) {
      return await this.startBackgroundBash(command, signal);
    }

    const timeoutMs = requestedTimeout && requestedTimeout > 0
      ? Math.min(Math.floor(requestedTimeout), FOREGROUND_MAX_TIMEOUT_MS)
      : FOREGROUND_DEFAULT_TIMEOUT_MS;
    const sentinel = `__CINDY_MCPR_CWD_${crypto.randomBytes(8).toString('hex')}__`;
    const script = [
      '__cindy_emit_cwd() { printf "\\n%s:%s\\n" "$CINDY_CWD_SENTINEL" "$(pwd -P)"; }',
      'trap __cindy_emit_cwd EXIT',
      'eval "$CINDY_CMD"',
    ].join('\n');

    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', script],
        cwd: this.currentCwd,
        env: {
          CINDY_CMD: command,
          CINDY_CWD_SENTINEL: sentinel,
        },
        timeoutMs,
      },
      { signal },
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
      'mkdir -p -- "$CINDY_BG_DIR"',
      ': > "$CINDY_LOG_FILE"',
      'nohup bash -c \'eval "$CINDY_CMD"; rc=$?; printf "%s\\n" "$rc" > "$CINDY_EXIT_FILE"\' > "$CINDY_LOG_FILE" 2>&1 < /dev/null &',
      'echo $!',
    ].join('\n');
    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', launchScript],
        cwd: this.currentCwd,
        env: {
          CINDY_BG_DIR: this.bgDir,
          CINDY_LOG_FILE: logFile,
          CINDY_EXIT_FILE: exitFile,
          CINDY_CMD: command,
        },
        timeoutMs: 15_000,
      },
      { signal },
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
    const result = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', script],
        env: {
          CINDY_PID: String(job.pid),
          CINDY_LOG_FILE: job.logFile,
          CINDY_EXIT_FILE: job.exitFile,
          CINDY_OFFSET: String(job.offsetBytes),
        },
        timeoutMs: 15_000,
      },
      { signal },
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
    const res = await this.exec(
      this.remoteHostId,
      {
        cmd: 'bash',
        args: ['-c', rangeScript],
        cwd: this.currentCwd,
        env: {
          CINDY_PATH: target,
          CINDY_START: String(start),
          CINDY_END: String(end),
        },
        timeoutMs: FILE_OP_TIMEOUT_MS,
      },
      { signal },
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
