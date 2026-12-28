import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  REMOTE_AGENT_MAX_INLINE_PAYLOAD_CHARS,
  REMOTE_AGENT_MAX_PUSH_CHARS,
  REMOTE_AGENT_MAX_PUSH_FRAMES,
  type RemoteAgentWalkApproval,
  type RemoteAgentPushFrame,
  type RemoteAgentStreamItem,
} from '@cindy/device-link';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { readExistingTextSync } from '../executor/files';
import type { ExecutorAction, ExecutorGateDecision } from '../executor/gate';
import { resolveExecutorShell } from '../executor/shell';
import { ExecutorPathError, type ExecutorAgentProjection, type ExecutorWorkspace } from '../executor/workspace';
import type { CatastrophicDeleteShell } from '@cindy/maker-core';
import { applyManagedSkillOverlay, managedSkillOverlayRequest, type ManagedSkillOverlay, type ManagedSkillOverlayRequest } from './managedSkillOverlay';

export const EXEC_SERVER_WS_PATH = '/ws/exec-server';
const MAX_LINE_CHARS = 48 * 1024 * 1024;
const MAX_PENDING_OPENING_CHARS = 1024 * 1024;
const MAX_PENDING_OUTBOUND_CHARS = MAX_LINE_CHARS;
const DEFAULT_OPEN_TIMEOUT_MS = 30_000;
const FRAME_CHARS = REMOTE_AGENT_MAX_INLINE_PAYLOAD_CHARS - 1024;
const SLOW_PUSH_MS = 2_000;
const SLOW_FIRST_REPLY_MS = 2_000;

export interface ExecServerProcessTransport {
  write(line: string): void;
  end(): void;
  kill(): void;
  pause?(): void;
  resume?(): void;
  onData(listener: (chunk: string) => void): () => void;
  onStderr?(listener: (bytes: number) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  onClose(listener: (info: { code: number | null; signal: string | null }) => void): () => void;
}

export function adaptExecStreamHandleToTransport(handle: ExecStreamHandle): ExecServerProcessTransport {
  const onStdoutBytes = handle.onStdoutBytes;
  if (!onStdoutBytes) {
    throw new Error('Remote exec-server tunnel requires binary onStdoutBytes support');
  }
  const decoder = new StringDecoder('utf8');
  let activeDataListener: ((chunk: string) => void) | null = null;
  let decoderFlushed = false;
  const flushDecoder = (): void => {
    if (decoderFlushed) return;
    decoderFlushed = true;
    const tail = decoder.end();
    if (tail && activeDataListener) activeDataListener(tail);
  };
  return {
    write(line: string): void {
      handle.write(Buffer.from(line, 'utf8'));
    },
    end(): void {
      handle.end();
    },
    kill(): void {
      handle.kill();
    },
    onData(listener: (chunk: string) => void): () => void {
      activeDataListener = listener;
      const dispose = onStdoutBytes.call(handle, (chunk: Buffer) => {
        const text = decoder.write(chunk);
        if (text) listener(text);
      });
      return () => {
        if (activeDataListener === listener) activeDataListener = null;
        dispose();
      };
    },
    onStderr(listener: (bytes: number) => void): () => void {
      return handle.onStderr((chunk: string) => {
        listener(Buffer.byteLength(chunk, 'utf8'));
      });
    },
    onError(listener: (error: Error) => void): () => void {
      return handle.onError(listener);
    },
    onClose(listener: (info: { code: number | null; signal: string | null }) => void): () => void {
      return handle.onClose((info) => {
        flushDecoder();
        listener({ code: info.code ?? null, signal: info.signal ?? null });
      });
    },
  };
}

function wrapLocalExecServerProcess(child: ChildProcessWithoutNullStreams): ExecServerProcessTransport {
  return {
    write(line: string): void {
      child.stdin.write(line);
    },
    end(): void {
      child.stdin.end();
    },
    kill(): void {
      child.kill();
    },
    pause(): void {
      child.stdout.pause();
    },
    resume(): void {
      child.stdout.resume();
    },
    onData(listener: (chunk: string) => void): () => void {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', listener);
      return () => { child.stdout.off('data', listener); };
    },
    onStderr(listener: (bytes: number) => void): () => void {
      const onChunk = (chunk: Buffer) => listener(chunk.length);
      child.stderr.on('data', onChunk);
      return () => { child.stderr.off('data', onChunk); };
    },
    onError(listener: (error: Error) => void): () => void {
      child.on('error', listener);
      return () => { child.off('error', listener); };
    },
    onClose(listener: (info: { code: number | null; signal: string | null }) => void): () => void {
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        listener({ code, signal: signal ?? null });
      };
      child.on('close', onExit);
      return () => { child.off('close', onExit); };
    },
  };
}

export interface ExecServerRelayDeps {
  codexPath?: string;
  openTransport?: (signal: AbortSignal) => Promise<ExecServerProcessTransport>;
  onTransportError?: (error: Error) => void;
  openTimeoutMs?: number;
  cwd: string;
  workspace: ExecutorWorkspace;
  authorize(action: ExecutorAction): ExecutorGateDecision;
  confirm?(action: ExecutorAction, signal: AbortSignal, onPrompt?: () => void): Promise<boolean>;
  push(frames: RemoteAgentPushFrame[]): Promise<void>;
  env?: NodeJS.ProcessEnv;
  log?: { warn(message: string, meta?: Record<string, unknown>): void };
  now?: () => number;
  onProcessesEnded?(): void;
  managedSkillOverlays?(): readonly ManagedSkillOverlay[];
}

export interface ExecServerRelayStats {
  requests: number;
  rejected: number;
  pushes: number;
  pushMaxMs: number;
  pushAvgMs: number;
  slowPushes: number;
}

const READ_STALL_MS = 15_000;
const MAX_TRACKED_READS = 128;
const MAX_TRACKED_METADATA_PER_METHOD = 8;
interface PendingRead {
  method: string;
  phase: 'awaiting-admission' | 'awaiting-child-reply' | 'preparing-reply' | 'awaiting-push';
  timer: ReturnType<typeof setTimeout>;
}

interface BatchMetadataReassembly {
  total: number;
  validIndices: number[];
  errors: Map<number, { code: number; message: string }>;
}

interface Connection {
  abort: AbortController;
  walkApproval?: RemoteAgentWalkApproval;
  reads: Map<string | number, PendingRead>;
  readsByMethod: Map<string, number>;
  lastReadStallLogAt: Map<string, number>;
  transport: ExecServerProcessTransport | null;
  opening: boolean;
  pendingInboundChars: number;
  pendingOutboundChars: number;
  disposeListeners: Array<() => void>;
  buffer: string;
  closed: boolean;
  queue?: Promise<void>;
  output?: Promise<void>;
  processes: Set<string>;
  starting: Map<string, string>;
  overlays: Map<string, ManagedSkillOverlayRequest>;
  batchReassembly: Map<string, BatchMetadataReassembly>;
}

function quoteArgvPart(part: string): string {
  if (part.length === 0) return "''";
  if (!/[\s'"$`;&|()<>]/.test(part)) return part;
  return `'${part.replace(/'/g, `'\\''`)}'`;
}

function joinExecServerArgv(parts: readonly string[]): string {
  return parts.map(quoteArgvPart).join(' ');
}

function execServerInvocation(argv: unknown): { command: string; shell?: CatastrophicDeleteShell } | null {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((part) => typeof part === 'string')) return null;
  const parts = argv as string[];
  if (parts.length >= 3 && /^-l?c$/.test(parts[parts.length - 2]) && /(^|[\\/])(ba|z|da|k)?sh(\.exe)?$/i.test(parts[0])) {
    return { command: parts[parts.length - 1], shell: 'posix' };
  }
  if (parts.length >= 3 && /(^|[\\/])cmd(\.exe)?$/i.test(parts[0])) {
    for (let i = 1; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part.startsWith('/')) break;
      if (/^\/\/?[ckr]$/i.test(part)) {
        if (i + 1 < parts.length) {
          const rest = parts.slice(i + 1);
          return { command: rest.length === 1 ? rest[0] : joinExecServerArgv(rest), shell: 'cmd' };
        }
        break;
      }
    }
  }
  if (parts.length >= 3 && /(^|[\\/])(powershell|pwsh)(\.exe)?$/i.test(parts[0])) {
    for (let i = 1; i < parts.length; i += 1) {
      const part = parts[i];
      if (/^-(?:c|command)$/i.test(part)) {
        if (i + 1 < parts.length) {
          const rest = parts.slice(i + 1);
          return { command: rest.length === 1 ? rest[0] : joinExecServerArgv(rest), shell: 'powershell' };
        }
        break;
      }
      if (/^-(?:f|file|encodedcommand|enc|e)$/i.test(part)) break;
      if (/^-(?:executionpolicy|ep|windowstyle|w|inputformat|if|outputformat|of|workingdirectory|wd|configurationname|custompipename|settingsfile)$/i.test(part)) {
        i += 1;
        continue;
      }
      if (!part.startsWith('-')) break;
    }
  }
  return { command: joinExecServerArgv(parts) };
}

export function execServerCommand(argv: unknown): string | null {
  return execServerInvocation(argv)?.command ?? null;
}

function posixFileUrl(posixPath: string): string {
  const normalized = path.posix.resolve(posixPath);
  const encoded = normalized
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `file://${encoded.startsWith('/') ? encoded : `/${encoded}`}`;
}

function decodePosixFileUrl(uri: string): string | null {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'file:') return null;
    return decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
}

function toLocalFileUrl(localPath: string, remotePosix: boolean): string {
  return remotePosix ? posixFileUrl(localPath) : pathToFileURL(localPath).href;
}

function shellDialectFor(workspace: ExecutorWorkspace): 'bash' | 'cmd' {
  return workspace.isRemotePosix ? 'bash' : resolveExecutorShell().dialect;
}

function fromFileUrl(value: unknown, base: string, remotePosix = false): string | null {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('file://')) {
    if (remotePosix) return decodePosixFileUrl(value);
    try {
      return fileURLToPath(value);
    } catch {
      return null;
    }
  }
  if (remotePosix) {
    return path.posix.isAbsolute(value) ? value : path.posix.resolve(base, value);
  }
  return path.isAbsolute(value) ? value : path.resolve(base, value);
}

const READ_METHODS = new Set(['fs/readFile', 'fs/open', 'fs/readDirectory', 'fs/readDir', 'fs/listDirectory']);
const TREE_READ_METHODS = new Set(['fs/walk']);
const METADATA_METHODS = new Set(['fs/getMetadata', 'fs/getMetadataBatch', 'fs/exists', 'fs/stat', 'fs/canonicalize']);
const TRACKED_READ_METHODS = new Set([
  'fs/readFile',
  'fs/getMetadata',
  'fs/getMetadataBatch',
  'fs/canonicalize',
  'fs/walk',
  'fs/readDirectory',
  'fs/readDir',
  'fs/listDirectory',
]);

export function execServerActions(method: string, params: unknown, cwd: string, remotePosix = false): ExecutorAction[] {
  const record = params && typeof params === 'object' ? params as Record<string, unknown> : {};
  if (method === 'process/start') {
    const invocation = execServerInvocation(record.argv);
    const processCwd = fromFileUrl(record.cwd, cwd, remotePosix) ?? cwd;
    if (!invocation) return [{ kind: 'exec', command: '<unknown>', cwd: processCwd }];
    const defaultShell: CatastrophicDeleteShell = remotePosix
      ? 'posix'
      : (resolveExecutorShell().dialect === 'cmd' ? 'cmd' : 'posix');
    return [{
      kind: 'exec',
      command: invocation.command,
      cwd: processCwd,
      ...(invocation.shell && invocation.shell !== defaultShell ? { shell: invocation.shell } : {}),
    }];
  }
  if (!method.startsWith('fs/') || METADATA_METHODS.has(method)) return [];
  const rawPaths = [
    ...['path', 'sourcePath', 'destinationPath', 'source', 'destination', 'from', 'to', 'target'].map((key) => record[key]),
    ...(Array.isArray(record.paths) ? record.paths : []),
  ];
  const paths = rawPaths
    .map((value) => fromFileUrl(value, cwd, remotePosix))
    .filter((value): value is string => !!value);
  if (TREE_READ_METHODS.has(method)) return paths.map((target) => ({ kind: 'read', path: target, scope: 'tree' }));
  const readOnlyOpen = method !== 'fs/open' || record.mode === undefined || record.mode === 'read';
  const kind = READ_METHODS.has(method) && readOnlyOpen ? 'read' : 'write';
  return paths.map((target) => ({ kind, path: target }) as ExecutorAction);
}

function mapExecServerPathItem(item: string, workspace: ExecutorWorkspace): string {
  if (item.startsWith('file://')) {
    let foreign: string;
    try {
      const url = new URL(item);
      foreign = decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:)/, '$1');
    } catch {
      throw new ExecutorPathError('invalid file URI');
    }
    return toLocalFileUrl(workspace.resolve(foreign), workspace.isRemotePosix);
  }
  return workspace.resolve(item);
}

export function mapExecServerParams(value: unknown, workspace: ExecutorWorkspace, method?: string, mapFileData = true): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const result = { ...value as Record<string, unknown> };
  const dialect = shellDialectFor(workspace);
  for (const key of ['cwd', 'path', 'sourcePath', 'destinationPath', 'source', 'destination', 'from', 'to', 'target']) {
    const item = result[key];
    if (typeof item !== 'string') continue;
    result[key] = mapExecServerPathItem(item, workspace);
  }
  if (Array.isArray(result.paths)) {
    result.paths = result.paths.map((item) => (typeof item === 'string' ? mapExecServerPathItem(item, workspace) : item));
  }
  if (Array.isArray(result.argv)) result.argv = result.argv.map((part, index) => {
    if (typeof part !== 'string') return part;
    return index === 0 ? workspace.mapAlias(part) : workspace.mapCommand(part, dialect);
  });
  if (typeof result.command === 'string') result.command = workspace.mapCommand(result.command, dialect);
  if (result.sandbox !== undefined) result.sandbox = mapExecServerSandbox(result.sandbox, workspace);
  return mapFileData ? mapExecServerFileData(result, workspace, method) : result;
}

function splitBatchMetadataParams(
  value: unknown,
  workspace: ExecutorWorkspace,
): { params: Record<string, unknown>; reassembly?: BatchMetadataReassembly; immediateResults?: Array<{ Err: { code: number; message: string } }> } | null {
  const record = asJsonRecord(value);
  if (!record || !Array.isArray(record.paths)) return null;
  const mappedPaths: unknown[] = [];
  const validIndices: number[] = [];
  const errors = new Map<number, { code: number; message: string }>();
  for (let index = 0; index < record.paths.length; index += 1) {
    const item = record.paths[index];
    if (typeof item !== 'string') {
      mappedPaths.push(item);
      validIndices.push(index);
      continue;
    }
    try {
      mappedPaths.push(mapExecServerPathItem(item, workspace));
      validIndices.push(index);
    } catch (error) {
      if (!(error instanceof ExecutorPathError)) throw error;
      errors.set(index, { code: -32602, message: workspace.mapTextForAgent(error.message) });
    }
  }
  if (errors.size === 0) return null;
  if (mappedPaths.length === 0) {
    return {
      params: record,
      immediateResults: Array.from({ length: record.paths.length }, (_, index) => ({ Err: errors.get(index)! })),
    };
  }
  const rest: Record<string, unknown> = { ...record, paths: undefined };
  const mappedRest = mapExecServerParams(rest, workspace, 'fs/getMetadataBatch', false) as Record<string, unknown>;
  mappedRest.paths = mappedPaths;
  return {
    params: mappedRest,
    reassembly: { total: record.paths.length, validIndices, errors },
  };
}

function reassembleBatchMetadataReply(reply: JsonRecord, reassembly: BatchMetadataReassembly): JsonRecord {
  if (reply.error !== undefined) return reply;
  const result = asJsonRecord(reply.result);
  if (!result || !Array.isArray(result.results) || result.results.length !== reassembly.validIndices.length) return reply;
  const merged: unknown[] = Array.from({ length: reassembly.total }, (_, index) => {
    const err = reassembly.errors.get(index);
    return err ? { Err: err } : undefined;
  });
  for (let index = 0; index < reassembly.validIndices.length; index += 1) {
    merged[reassembly.validIndices[index]] = result.results[index];
  }
  return { ...reply, result: { ...result, results: merged } };
}

type JsonRecord = Record<string, unknown>;

function asJsonRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function isLocalAbsolutePath(value: string, remotePosix = false): boolean {
  return !remotePosix && process.platform === 'win32'
    ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(value)
    : path.posix.isAbsolute(value) && !/^[\\/]{2}/.test(value);
}

interface SandboxMapping {
  workspace: ExecutorWorkspace;
  windowsAgent: boolean;
}

function agentPathFromUri(value: unknown, windowsAgent: boolean): string | null {
  if (typeof value !== 'string' || !value.startsWith('file://')) return null;
  try {
    const url = new URL(value);
    const pathname = decodeURIComponent(url.pathname);
    if (url.host) return `//${url.host}${pathname}`;
    return windowsAgent ? pathname.replace(/^\/([A-Za-z]:)/, '$1') : pathname;
  } catch {
    return null;
  }
}

function localUriFromAgent(value: unknown, { workspace, windowsAgent }: SandboxMapping): string | null {
  const agentPath = agentPathFromUri(value, windowsAgent);
  const local = agentPath === null ? null : workspace.localPathFromAgent(agentPath);
  return local === null ? null : toLocalFileUrl(local, workspace.isRemotePosix);
}

function mapSandboxDirs(record: JsonRecord, mapping: SandboxMapping): JsonRecord {
  const result = { ...record };
  if (result.cwd !== undefined) {
    const local = localUriFromAgent(result.cwd, mapping);
    if (local === null) delete result.cwd;
    else result.cwd = local;
  }
  if (result.userHomeDir !== undefined) {
    const local = localUriFromAgent(result.userHomeDir, mapping);
    if (local !== null) result.userHomeDir = local;
    else if (mapping.workspace.isRemotePosix) delete result.userHomeDir;
    else result.userHomeDir = pathToFileURL(os.homedir()).href;
  }
  for (const key of ['workspaceRoots', 'temporaryDirectories']) {
    const items = result[key];
    if (Array.isArray(items)) result[key] = items.flatMap((item) => localUriFromAgent(item, mapping) ?? []);
  }
  return result;
}

function mapSandboxEntry(entry: unknown, mapping: SandboxMapping): unknown[] {
  const record = asJsonRecord(entry);
  const target = asJsonRecord(record?.path);
  if (!record || !target) return [entry];
  const deny = record.access === 'deny' || record.access === 'none';
  if (target.type === 'path') {
    const local = localUriFromAgent(target.path, mapping);
    if (local !== null) return [{ ...record, path: { ...target, path: local } }];
    const agentPath = agentPathFromUri(target.path, mapping.windowsAgent);
    return deny && agentPath !== null && isLocalAbsolutePath(agentPath, mapping.workspace.isRemotePosix) ? [entry] : [];
  }
  if (target.type === 'glob_pattern' && typeof target.pattern === 'string') {
    const local = mapping.workspace.localGlobFromAgent(target.pattern);
    if (local !== null) return [{ ...record, path: { ...target, pattern: local } }];
    return deny || !/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(target.pattern) ? [entry] : [];
  }
  return [entry];
}

function mapExecServerSandbox(value: unknown, workspace: ExecutorWorkspace): unknown {
  const record = asJsonRecord(value);
  const agentPrefixes = workspace.agentPathPrefixes();
  if (!record || agentPrefixes.length === 0) return value;
  const mapping: SandboxMapping = { workspace, windowsAgent: /^(?:[A-Za-z]:|[\\/]{2})/.test(agentPrefixes[0]) };
  const sandbox = mapSandboxDirs(record, mapping);
  const policyContext = asJsonRecord(sandbox.policyContext);
  if (policyContext) sandbox.policyContext = mapSandboxDirs(policyContext, mapping);
  const permissions = asJsonRecord(sandbox.permissions);
  if (!workspace.isRemotePosix && process.platform === 'win32' && !mapping.windowsAgent
    && sandbox.windowsSandboxLevel === 'disabled' && permissions?.type === 'managed') {
    sandbox.windowsSandboxLevel = 'restricted-token';
  }
  const fileSystem = asJsonRecord(permissions?.file_system);
  if (permissions && fileSystem && Array.isArray(fileSystem.entries)) {
    const entries = fileSystem.entries.flatMap((entry) => mapSandboxEntry(entry, mapping));
    sandbox.permissions = { ...permissions, file_system: { ...fileSystem, entries } };
  }
  return sandbox;
}

function mapExecServerFileData(value: unknown, workspace: ExecutorWorkspace, method?: string): unknown {
  if (!method?.startsWith('fs/write') || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  const result = value as Record<string, unknown>;
  if (typeof result.dataBase64 !== 'string') return value;
  return { ...result, dataBase64: workspace.mapInputFromAgent(Buffer.from(result.dataBase64, 'base64'),
    existingTextFor(result.path, workspace)).toString('base64') };
}

function existingTextFor(target: unknown, workspace: ExecutorWorkspace): string | null {
  if (workspace.isRemotePosix || typeof target !== 'string') return null;
  let local: string;
  try {
    local = target.startsWith('file://') ? fileURLToPath(target) : target;
  } catch {
    return null;
  }
  return workspace.isSensitive(local) ? null : readExistingTextSync(local);
}

export async function mapExecServerResult(value: unknown, workspace: ExecutorWorkspace, method?: string): Promise<unknown> {
  const root = asJsonRecord(value);
  const result = asJsonRecord(root?.result);
  const info = asJsonRecord(result?.environmentInfo);
  const shell = asJsonRecord(info?.shell);
  const agentPrefixes = workspace.agentPathPrefixes();
  if (!workspace.isRemotePosix && process.platform === 'win32' && agentPrefixes.length > 0
    && !/^(?:[A-Za-z]:|[\\/]{2})/.test(agentPrefixes[0])
    && info?.platformOs === 'windows' && shell?.name === 'powershell'
    && typeof shell.path === 'string' && /[\\/]WindowsApps[\\/]/i.test(shell.path)
    && /[\\/]pwsh\.exe$/i.test(shell.path)) {
    const candidates = [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
      process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        const executable = await fsp.realpath(candidate);
        if (/[\\/]WindowsApps[\\/]/i.test(executable) || !(await fsp.stat(executable)).isFile()) continue;
        value = { ...root, result: { ...result, environmentInfo: { ...info, shell: { ...shell, path: executable } } } };
        break;
      } catch { }
    }
  }
  const directories: string[] = [];
  const collect = (item: unknown): void => {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(collect); return; }
    const record = item as Record<string, unknown>;
    if (record.environmentInfo && typeof record.environmentInfo === 'object') {
      const envInfo = record.environmentInfo as Record<string, unknown>;
      for (const dir of [envInfo.userHomeDir, envInfo.tempDir, ...(Array.isArray(envInfo.temporaryDirectories) ? envInfo.temporaryDirectories : [])]) {
        if (typeof dir !== 'string') continue;
        try {
          const decoded = dir.startsWith('file://')
            ? (workspace.isRemotePosix ? decodePosixFileUrl(dir) : fileURLToPath(dir))
            : dir;
          if (decoded) directories.push(decoded);
        } catch { }
      }
    }
    Object.values(record).forEach(collect);
  };
  collect(value);
  if (directories.length && !workspace.isRemotePosix) await workspace.virtualizeDirsAsync(directories);
  return projectExecServerResult(value, await workspace.prepareAgentProjection(), workspace.isRemotePosix, method);
}

function projectExecServerResult(
  value: unknown,
  projection: ExecutorAgentProjection,
  remotePosix: boolean,
  method?: string,
): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('file://')) {
      try {
        const uri = new URL(value);
        const real = remotePosix ? decodePosixFileUrl(value) : fileURLToPath(uri);
        if (!real) return value;
        const virtual = projection.toAgentPath(real);
        if (virtual === real) return value;
        if (/^[A-Za-z]:[\\/]|^\\\\/.test(virtual)) {
          uri.host = '';
          uri.pathname = virtual.replace(/\\/g, '/');
          return uri.href;
        }
        return posixFileUrl(virtual);
      } catch { return value; }
    }
    return projection.mapTextForAgent(value);
  }
  if (Array.isArray(value)) return value.map((item) => projectExecServerResult(item, projection, remotePosix, method));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const currentMethod = typeof record.method === 'string' ? record.method : method;
  return Object.fromEntries(Object.entries(record).map(([key, item]) => {
    if (currentMethod === 'process/output' && key === 'chunk' && typeof item === 'string') {
      return [key, projection.mapOutputForAgent(Buffer.from(item, 'base64')).toString('base64')];
    }
    return [key, projectExecServerResult(item, projection, remotePosix, currentMethod)];
  }));
}

export class ExecServerRelay {
  private readonly connections = new Map<string, Connection>();
  private outbox: RemoteAgentPushFrame[] = [];
  private readonly readCompletions = new WeakMap<RemoteAgentPushFrame, () => void>();
  private flushing: Promise<void> | null = null;
  private closed = false;
  private readonly counts = { requests: 0, rejected: 0, pushes: 0, pushTotalMs: 0, pushMaxMs: 0, slowPushes: 0 };

  constructor(private readonly deps: ExecServerRelayDeps) {}

  walkApproval(): RemoteAgentWalkApproval | undefined {
    for (const connection of this.connections.values()) {
      if (connection.walkApproval) return connection.walkApproval;
    }
  }

  stats(): ExecServerRelayStats {
    const { requests, rejected, pushes, pushTotalMs, pushMaxMs, slowPushes } = this.counts;
    return { requests, rejected, pushes, pushMaxMs, pushAvgMs: pushes ? Math.round(pushTotalMs / pushes) : 0, slowPushes };
  }

  handle(item: Extract<RemoteAgentStreamItem, { t: 'ws' }>): void {
    if (this.closed) return;
    switch (item.kind) {
      case 'open':
        this.open(item.connId, item.path ?? '/');
        return;
      case 'message':
        if (typeof item.data === 'string') this.forward(item.connId, item.data);
        return;
      case 'close':
        this.dropConnection(item.connId, false);
        return;
    }
  }

  busy(): boolean {
    return this.outbox.length > 0 || Boolean(this.flushing) || this.hasWork()
      || [...this.connections.values()].some((connection) => Boolean(connection.output));
  }

  private hasWork(): boolean {
    for (const connection of this.connections.values()) {
      if (connection.opening || connection.processes.size || connection.starting.size || connection.queue) return true;
    }
    return false;
  }

  reset(): void {
    if (this.closed) return;
    this.outbox = [];
    for (const connId of [...this.connections.keys()]) this.dropConnection(connId, false);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const connId of [...this.connections.keys()]) this.dropConnection(connId, false);
    const stats = this.stats();
    if (stats.slowPushes > 0 || stats.rejected > 0) this.deps.log?.warn('remote agent: exec-server relay summary', { ...stats });
  }

  private open(connId: string, wsPath: string): void {
    if (wsPath.split('?')[0] !== EXEC_SERVER_WS_PATH || this.connections.has(connId)) {
      this.send({ connId, kind: 'close' });
      return;
    }
    const now = this.deps.now ?? Date.now;
    const openedAt = now();
    const connection: Connection = {
      abort: new AbortController(),
      transport: null,
      opening: Boolean(this.deps.openTransport),
      pendingInboundChars: 0,
      pendingOutboundChars: 0,
      disposeListeners: [],
      buffer: '',
      closed: false,
      processes: new Set(),
      starting: new Map(),
      overlays: new Map(),
      batchReassembly: new Map(),
      reads: new Map(),
      readsByMethod: new Map(),
      lastReadStallLogAt: new Map(),
    };
    if (this.deps.openTransport) {
      const openTransport = this.deps.openTransport;
      this.connections.set(connId, connection);
      const openAbort = new AbortController();
      let timedOut = false;
      const timeoutMs = this.deps.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            openAbort.abort(new Error(`Remote exec-server open timed out after ${timeoutMs}ms`));
          }, timeoutMs)
        : undefined;
      timer?.unref?.();
      const onConnectionAbort = () => {
        if (timer) clearTimeout(timer);
        openAbort.abort(connection.abort.signal.reason);
      };
      connection.abort.signal.addEventListener('abort', onConnectionAbort, { once: true });
      let openPromise: Promise<ExecServerProcessTransport>;
      try {
        openPromise = Promise.resolve(openTransport(openAbort.signal));
      } catch (error) {
        openPromise = Promise.reject(error);
      }
      openPromise.catch(() => {});
      this.enqueue(connection, async () => {
        try {
          const transport = await openPromise;
          if (connection.closed || this.closed || this.connections.get(connId) !== connection) {
            try { transport.kill(); } catch { }
            return;
          }
          this.attachTransport(connId, connection, transport, now, openedAt);
          connection.opening = false;
        } catch (error) {
          const err = timedOut
            ? new Error(`Remote exec-server open timed out after ${timeoutMs}ms`)
            : (error instanceof Error ? error : new Error(String(error)));
          if (!connection.closed && this.connections.get(connId) === connection) {
            this.deps.log?.warn('remote agent: exec-server transport failed to open', { connId, error: err.message });
            this.deps.onTransportError?.(err);
            this.dropConnection(connId, true);
          }
        } finally {
          if (timer) clearTimeout(timer);
          connection.abort.signal.removeEventListener('abort', onConnectionAbort);
        }
      });
      return;
    }
    if (!this.deps.codexPath) {
      this.deps.log?.warn('remote agent: exec-server failed to start', { error: 'codexPath is missing' });
      this.send({ connId, kind: 'close' });
      return;
    }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.deps.codexPath, ['exec-server', '--listen', 'stdio://'], {
        cwd: this.deps.cwd,
        env: this.deps.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this.deps.log?.warn('remote agent: exec-server failed to start', { error: String(error) });
      this.send({ connId, kind: 'close' });
      return;
    }
    this.connections.set(connId, connection);
    this.attachTransport(connId, connection, wrapLocalExecServerProcess(child), now, openedAt);
  }

  private attachTransport(
    connId: string,
    connection: Connection,
    transport: ExecServerProcessTransport,
    now: () => number,
    openedAt: number,
  ): void {
    connection.transport = transport;
    let firstReplyMs: number | undefined;
    let stderrBytes = 0;
    const disposeData = transport.onData((chunk: string) => {
      if (firstReplyMs === undefined) {
        firstReplyMs = now() - openedAt;
        if (firstReplyMs >= SLOW_FIRST_REPLY_MS) {
          this.deps.log?.warn('remote agent: exec-server first reply slow', { connId, firstReplyMs });
        }
      }
      if (connection.closed) return;
      connection.buffer += chunk;
      for (;;) {
        const index = connection.buffer.indexOf('\n');
        if (index < 0) break;
        const line = connection.buffer.slice(0, index);
        connection.buffer = connection.buffer.slice(index + 1);
        if (line.trim()) {
          this.trackOutbound(connection, line);
          this.enqueueOutput(connId, connection, line);
        }
      }
      if (connection.buffer.length > MAX_LINE_CHARS) {
        this.deps.log?.warn('remote agent: exec-server line too long; closing', { connId });
        this.dropConnection(connId, true);
      }
    });
    const disposeStderr = transport.onStderr?.((bytes: number) => {
      stderrBytes += bytes;
    });
    const disposeError = transport.onError((error: Error) => {
      if (this.connections.get(connId) !== connection) return;
      this.deps.log?.warn('remote agent: exec-server process error', {
        connId,
        code: (error as NodeJS.ErrnoException).code ?? 'unknown',
        error: error.message,
      });
      this.deps.onTransportError?.(error);
      this.dropConnection(connId, true);
    });
    const disposeClose = transport.onClose(({ code: exitCode, signal }) => {
      if (!connection.closed) {
        this.deps.log?.warn('remote agent: exec-server exited', {
          connId, exitCode, signal, stderrBytes, uptimeMs: now() - openedAt, answered: firstReplyMs !== undefined,
        });
      }
      void (connection.output ?? Promise.resolve()).then(() => {
        if (this.connections.get(connId) === connection) this.dropConnection(connId, true);
      });
    });
    connection.disposeListeners.push(disposeData, disposeError, disposeClose);
    if (disposeStderr) connection.disposeListeners.push(disposeStderr);
  }

  private forward(connId: string, data: string): void {
    const connection = this.connections.get(connId);
    if (!connection || connection.closed) return;
    type JsonRpcMessage = { id?: unknown; method?: unknown; params?: unknown };
    let message: JsonRpcMessage | null = null;
    try {
      const parsed: unknown = JSON.parse(data);
      message = parsed && typeof parsed === 'object' ? parsed as JsonRpcMessage : null;
    } catch {
      message = null;
    }
    let actions: ExecutorAction[] = [];
    let read: PendingRead | undefined;
    if (message && typeof message.method === 'string' && message.id !== undefined) {
      this.counts.requests += 1;
      const key = JSON.stringify(message.id);
      const overlay = managedSkillOverlayRequest(message.method, message.params, this.deps.managedSkillOverlays?.() ?? []);
      if (overlay) connection.overlays.set(key, overlay);
      try {
        const splitBatch = message.method === 'fs/getMetadataBatch'
          ? splitBatchMetadataParams(message.params, this.deps.workspace)
          : null;
        if (splitBatch?.immediateResults) {
          connection.overlays.delete(key);
          this.sendMessage(connId, JSON.stringify({ id: message.id, result: { results: splitBatch.immediateResults } }));
          return;
        }
        if (splitBatch?.reassembly) {
          connection.batchReassembly.set(key, splitBatch.reassembly);
          message.params = splitBatch.params;
        } else {
          message.params = mapExecServerParams(message.params, this.deps.workspace, message.method, false);
        }
      } catch (error) {
        if (!(error instanceof ExecutorPathError)) throw error;
        this.rejectInvalidPath(connId, message.id, error.message);
        return;
      }
      if (TRACKED_READ_METHODS.has(message.method)) read = this.trackRead(connection, message.id, message.method);
      data = JSON.stringify(message);
      actions = execServerActions(message.method, message.params, this.deps.cwd, this.deps.workspace.isRemotePosix);
      if (message.method === 'process/start') {
        const processId = (message.params as { processId?: unknown } | undefined)?.processId;
        if (typeof processId === 'string') connection.starting.set(key, processId);
      }
    }
    const id = message?.id;
    const line = () => {
      if (message && typeof message.method === 'string' && message.id !== undefined) {
        if (read) read.phase = 'awaiting-child-reply';
        return JSON.stringify({ ...message, params: mapExecServerFileData(message.params, this.deps.workspace, message.method) }) + '\n';
      }
      return data + '\n';
    };
    if (connection.opening || connection.queue) {
      if (connection.opening) {
        connection.pendingInboundChars += data.length;
        if (connection.pendingInboundChars > MAX_PENDING_OPENING_CHARS) {
          this.deps.log?.warn('remote agent: exec-server opening queue overflow; closing', { connId });
          this.dropConnection(connId, true);
          return;
        }
      }
      const queuedChars = connection.opening ? data.length : 0;
      this.enqueue(connection, () => this.deliver(connId, connection, id, line, actions, queuedChars));
      return;
    }
    for (const [index, action] of actions.entries()) {
      const decision = this.deps.authorize(action);
      if (decision.ok) continue;
      if (!this.deps.confirm) {
        this.reject(connId, id, decision);
        return;
      }
      const rest = actions.slice(index);
      this.enqueue(connection, () => this.deliver(connId, connection, id, line, rest, 0));
      return;
    }
    this.writeTransport(connId, connection, line());
  }

  private writeTransport(connId: string, connection: Connection, payload: string): void {
    if (connection.closed || !connection.transport) return;
    try {
      connection.transport.write(payload);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.deps.log?.warn('remote agent: exec-server write failed; closing', { connId, error: err.message });
      this.deps.onTransportError?.(err);
      this.dropConnection(connId, true);
    }
  }

  private trackRead(connection: Connection, id: unknown, method: string): PendingRead | undefined {
    const log = this.deps.log;
    if (!log || (typeof id !== 'number' && typeof id !== 'string') || connection.reads.has(id)
      || connection.reads.size >= MAX_TRACKED_READS) return;
    if (METADATA_METHODS.has(method) && (connection.readsByMethod.get(method) ?? 0) >= MAX_TRACKED_METADATA_PER_METHOD) return;
    const now = this.deps.now ?? Date.now;
    const started = now();
    const timer = setTimeout(() => {
      const at = now();
      if (read.method === 'fs/readFile') {
        log.warn('remote agent: exec-server fs/readFile pending', { phase: read.phase, elapsedMs: at - started });
      } else {
        const lastLogged = connection.lastReadStallLogAt.get(read.method);
        if (lastLogged === undefined || at - lastLogged >= READ_STALL_MS) {
          connection.lastReadStallLogAt.set(read.method, at);
          log.warn('remote agent: exec-server fs/read pending', { method: read.method, phase: read.phase, elapsedMs: at - started });
        }
      }
      if (connection.reads.get(id) === read) {
        connection.reads.delete(id);
        this.releaseReadMethod(connection, read.method);
      }
    }, READ_STALL_MS);
    timer.unref();
    const read: PendingRead = { method, phase: 'awaiting-admission', timer };
    connection.reads.set(id, read);
    connection.readsByMethod.set(method, (connection.readsByMethod.get(method) ?? 0) + 1);
    return read;
  }

  private releaseReadMethod(connection: Connection, method: string): void {
    const remaining = (connection.readsByMethod.get(method) ?? 1) - 1;
    if (remaining <= 0) connection.readsByMethod.delete(method);
    else connection.readsByMethod.set(method, remaining);
  }

  private enqueue(connection: Connection, task: () => Promise<void>): void {
    const next = (connection.queue ?? Promise.resolve()).then(task).catch((error: unknown) => {
      this.deps.log?.warn('remote agent: exec-server message failed', { error: String(error) });
    });
    connection.queue = next;
    void next.then(() => {
      if (connection.queue !== next) return;
      const hadWork = this.hasWork();
      connection.queue = undefined;
      this.settleWork(hadWork);
    });
  }

  private async deliver(
    connId: string,
    connection: Connection,
    id: unknown,
    line: () => string,
    actions: ExecutorAction[],
    queuedChars: number,
  ): Promise<void> {
    if (queuedChars > 0) {
      connection.pendingInboundChars = Math.max(0, connection.pendingInboundChars - queuedChars);
    }
    for (const action of actions) {
      if (connection.closed) return;
      let decision = this.deps.authorize(action);
      if (!decision.ok && this.deps.confirm) {
        const onPrompt = action.kind === 'read' && action.scope === 'tree'
          && ((typeof id === 'number' && Number.isSafeInteger(id)) || (typeof id === 'string' && id.length <= 128))
          ? () => { connection.walkApproval = { connId, requestId: id }; } : undefined;
        try {
          const allowed = await this.deps.confirm(action, connection.abort.signal, onPrompt);
          if (allowed && !connection.closed) decision = this.deps.authorize(action);
        } finally {
          connection.walkApproval = undefined;
        }
      }
      if (connection.closed) return;
      if (!decision.ok) {
        this.reject(connId, id, decision);
        return;
      }
    }
    if (!connection.closed) this.writeTransport(connId, connection, line());
  }

  private trackOutbound(connection: Connection, line: string): void {
    if (!line.includes('"process/') && !(connection.starting.size && line.length < 64 * 1024)) return;
    let message: { id?: unknown; method?: unknown; params?: { processId?: unknown }; result?: unknown; error?: unknown };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.id !== undefined && message.method === undefined) {
      const key = JSON.stringify(message.id);
      const processId = connection.starting.get(key);
      if (processId === undefined) return;
      const hadWork = this.hasWork();
      connection.starting.delete(key);
      if (message.error === undefined) connection.processes.add(processId);
      this.settleWork(hadWork);
      return;
    }
    if ((message.method === 'process/closed' || message.method === 'process/exited') && typeof message.params?.processId === 'string') {
      const processId = message.params.processId;
      const hadWork = this.hasWork();
      connection.processes.delete(processId);
      for (const [key, starting] of connection.starting) if (starting === processId) connection.starting.delete(key);
      this.settleWork(hadWork);
    }
  }

  private settleWork(hadWork: boolean): void {
    if (hadWork && !this.hasWork()) this.deps.onProcessesEnded?.();
  }

  private reject(connId: string, id: unknown, decision: ExecutorGateDecision): void {
    this.counts.rejected += 1;
    const connection = this.connections.get(connId);
    const key = JSON.stringify(id);
    connection?.starting.delete(key);
    connection?.overlays.delete(key);
    connection?.batchReassembly.delete(key);
    this.sendMessage(connId, JSON.stringify({
      id,
      error: { code: -32001, message: this.deps.workspace.mapTextForAgent(decision.reason ?? 'Not allowed in this workspace.') },
    }), this.observePush(connection, id));
  }

  private observePush(connection: Connection | undefined, id: unknown): (() => void) | undefined {
    if (!connection || (typeof id !== 'string' && typeof id !== 'number')) return;
    const read = connection.reads.get(id);
    if (!read) return;
    read.phase = 'awaiting-push';
    return () => {
      clearTimeout(read.timer);
      if (connection.reads.get(id) === read) {
        connection.reads.delete(id);
        this.releaseReadMethod(connection, read.method);
      }
    };
  }

  private rejectInvalidPath(connId: string, id: unknown, message: string): void {
    this.counts.rejected += 1;
    const connection = this.connections.get(connId);
    const key = JSON.stringify(id);
    connection?.overlays.delete(key);
    connection?.batchReassembly.delete(key);
    this.sendMessage(connId, JSON.stringify({ id, error: { code: -32602, message: this.deps.workspace.mapTextForAgent(message) } }));
  }

  private enqueueOutput(connId: string, connection: Connection, line: string): void {
    connection.pendingOutboundChars += line.length;
    if (connection.transport?.pause) {
      connection.transport.pause();
    } else if (connection.pendingOutboundChars > MAX_PENDING_OUTBOUND_CHARS) {
      this.deps.log?.warn('remote agent: exec-server outbound buffer overflow; closing', { connId });
      this.dropConnection(connId, true);
      return;
    }
    let value: unknown;
    if (connection.reads.size) {
      try { value = JSON.parse(line); } catch { }
    }
    const reply = asJsonRecord(value);
    const id = reply?.id;
    const read = (typeof id === 'string' || typeof id === 'number') && reply?.method === undefined
      ? connection.reads.get(id) : undefined;
    if (read) read.phase = 'preparing-reply';
    const next = (connection.output ?? Promise.resolve()).then(async () => {
      try {
        if (connection.closed) return;
        const projected = await this.projectOutbound(line, connId, connection, value);
        if (connection.closed) return;
        this.sendMessage(connId, projected, read && connection.reads.get(id as string | number) === read ? this.observePush(connection, id) : undefined);
      } finally {
        connection.pendingOutboundChars = Math.max(0, connection.pendingOutboundChars - line.length);
      }
    }).catch(() => {
      if (!connection.closed) {
        this.deps.log?.warn('remote agent: exec-server output projection failed; closing connection', { connId });
        this.dropConnection(connId, true);
      }
    });
    connection.output = next;
    void next.then(() => {
      if (connection.output !== next) return;
      connection.output = undefined;
      if (!connection.closed) connection.transport?.resume?.();
    });
  }

  private async projectOutbound(line: string, connId: string, connection: Connection, value: unknown): Promise<string> {
    if (value === undefined) {
      try { value = JSON.parse(line); } catch {
        const projection = await this.deps.workspace.prepareAgentProjection();
        return projection.mapTextForAgent(line);
      }
    }
    const reply = asJsonRecord(value);
    const error = asJsonRecord(reply?.error);
    if (error?.code === -32602 && error.message === 'sandbox intent cannot be enforced on this executor') {
      this.deps.log?.warn('remote agent: exec-server cannot enforce sandbox', {
        connId, platform: this.deps.workspace.isRemotePosix ? 'linux' : process.platform, code: error.code,
      });
      error.message += '. Check sandbox support and the Codex version on the executing computer before retrying with the requested restrictions.';
    }
    const projected = await mapExecServerResult(value, this.deps.workspace);
    const key = reply && reply.method === undefined && reply.id !== undefined ? JSON.stringify(reply.id) : undefined;
    let outbound = projected;
    const reassembly = key === undefined ? undefined : connection.batchReassembly.get(key);
    if (reassembly && key) {
      connection.batchReassembly.delete(key);
      const projectedRecord = asJsonRecord(outbound);
      if (projectedRecord) outbound = reassembleBatchMetadataReply(projectedRecord, reassembly);
    }
    const overlay = key === undefined ? undefined : connection.overlays.get(key);
    if (!overlay || !key) return JSON.stringify(outbound);
    connection.overlays.delete(key);
    return JSON.stringify(await applyManagedSkillOverlay(overlay, outbound as Record<string, unknown>));
  }

  private dropConnection(connId: string, notifyRemote: boolean): void {
    const connection = this.connections.get(connId);
    if (!connection || connection.closed) return;
    const hadWork = this.hasWork();
    for (const read of connection.reads.values()) clearTimeout(read.timer);
    connection.reads.clear();
    connection.readsByMethod.clear();
    connection.lastReadStallLogAt.clear();
    connection.overlays.clear();
    connection.batchReassembly.clear();
    connection.opening = false;
    connection.pendingInboundChars = 0;
    connection.pendingOutboundChars = 0;
    connection.closed = true;
    connection.abort.abort();
    this.connections.delete(connId);
    for (const dispose of connection.disposeListeners.splice(0, connection.disposeListeners.length)) {
      try { dispose(); } catch { }
    }
    const transport = connection.transport;
    connection.transport = null;
    if (transport) {
      try {
        transport.end();
        transport.kill();
      } catch {
      }
    }
    if (notifyRemote) this.send({ connId, kind: 'close' });
    this.settleWork(hadWork);
  }

  private sendMessage(connId: string, data: string, onDelivered?: () => void): void {
    for (let offset = 0; offset < data.length; offset += FRAME_CHARS) {
      const part = data.slice(offset, offset + FRAME_CHARS);
      const more = offset + FRAME_CHARS < data.length;
      const frame: RemoteAgentPushFrame = { connId, kind: 'message', data: part, ...(more ? { more: true as const } : {}) };
      if (!more && onDelivered) this.readCompletions.set(frame, onDelivered);
      this.send(frame);
    }
  }

  private send(frame: RemoteAgentPushFrame): void {
    if (this.closed && frame.kind === 'message') return;
    this.outbox.push(frame);
    this.kick();
  }

  private kick(): void {
    if (this.flushing) return;
    this.flushing = this.flush().finally(() => {
      this.flushing = null;
      if (this.outbox.length) this.kick();
    });
  }

  private async flush(): Promise<void> {
    await Promise.resolve();
    while (this.outbox.length) {
      const batch: RemoteAgentPushFrame[] = [];
      let size = 0;
      while (this.outbox.length && batch.length < REMOTE_AGENT_MAX_PUSH_FRAMES) {
        const next = this.outbox[0];
        const length = next.data?.length ?? 0;
        if (batch.length && size + length > REMOTE_AGENT_MAX_PUSH_CHARS) break;
        batch.push(this.outbox.shift()!);
        size += length;
      }
      const now = this.deps.now ?? Date.now;
      const startedAt = now();
      try {
        await this.deps.push(batch);
        for (const frame of batch) this.readCompletions.get(frame)?.();
        const elapsed = now() - startedAt;
        this.counts.pushes += 1;
        this.counts.pushTotalMs += elapsed;
        this.counts.pushMaxMs = Math.max(this.counts.pushMaxMs, elapsed);
        if (elapsed >= SLOW_PUSH_MS) {
          this.counts.slowPushes += 1;
          if (this.counts.slowPushes === 1) this.deps.log?.warn('remote agent: exec-server push slow', { pushMs: elapsed, frames: batch.length });
        }
      } catch (error) {
        this.deps.log?.warn('remote agent: exec-server frames could not be delivered; closing connections', { error: String(error) });
        this.dropAll();
        return;
      }
    }
  }

  private dropAll(): void {
    this.outbox = [];
    for (const connId of [...this.connections.keys()]) this.dropConnection(connId, true);
  }
}
