import {
  encodeMessage,
  isRpcMessage,
  isRpcResponse,
  PROTOCOL_VERSION,
  type PiEnsureParams,
  type PiEnsureResult,
  type RpcMessage,
  type RpcRequest,
  type RpcResponse,
} from '@cindy/maker-pi-manager';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { mcprExec, openMcprTunnel, type McprTunnelMode } from './mcpr-tunnel.js';
import {
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
} from './remote-session-routing.js';
import {
  buildPiLaunchCommand,
  computePiLaunchEnvHash,
  createPiTransportFromProvider,
  createRemotePiFileOps,
  sanitizePiEnsureEnv,
  type PiByteChannelProvider,
  type PiRemoteExecHost,
} from './pi-remote-transport.js';
import type { PiRemoteFileOps, PiTransport } from '@cindy/maker-core';

interface Logger {
  debug(msg: string, ctx?: Record<string, unknown>): void;
  info(msg: string, ctx?: Record<string, unknown>): void;
  warn(msg: string, ctx?: Record<string, unknown>): void;
  error(msg: string, ctx?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export type McprTunnelOpener = (
  remoteHostId: string,
  mode: McprTunnelMode,
) => Promise<ExecStreamHandle>;

const defaultOpenTunnel: McprTunnelOpener = (remoteHostId, mode) =>
  openMcprTunnel(remoteHostId, { mode });

export function createMcprPiExecHost(
  remoteHostId: string,
  deps: { openTunnel?: McprTunnelOpener } = {},
): PiRemoteExecHost {
  return {
    id: remoteHostId,
    async exec(command, opts) {
      const result = await mcprExec(remoteHostId, {
        cmd: 'bash',
        args: ['-c', command],
        ...(opts?.input !== undefined ? { stdin: opts.input } : {}),
        ...(opts?.env ? { env: opts.env } : {}),
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      }, deps.openTunnel ? { openStream: (hostId) => deps.openTunnel!(hostId, 'exec') } : {});
      return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    },
  };
}

export function createMcprPiFileOps(
  remoteHostId: string,
  deps: { openTunnel?: McprTunnelOpener } = {},
): PiRemoteFileOps {
  return createRemotePiFileOps(createMcprPiExecHost(remoteHostId, deps));
}

export async function resolveMcprPiBinaryPath(
  remoteHostId: string,
  deps: { openTunnel?: McprTunnelOpener; execHost?: PiRemoteExecHost } = {},
): Promise<string> {
  const host = deps.execHost ?? createMcprPiExecHost(remoteHostId, deps);
  const script = [
    'P="${CINDY_PI_AGENT_BIN:-}"',
    'if [ -z "$P" ]; then P="$(command -v pi 2>/dev/null || true)"; fi',
    'if [ -z "$P" ]; then P="$HOME/.xdt-server/v1/pi/pi"; fi',
    'if [ ! -x "$P" ]; then printf \'MISSING\\n\'; exit 44; fi',
    'printf \'%s\\n\' "$P"',
  ].join('\n');
  const result = await host.exec(`bash -c ${shellQuote(script)}`, {
    timeoutMs: 15_000,
    label: 'mcpr-pi-binary-probe',
  });
  const path = result.stdout.trim().split(/\r?\n/).pop() ?? '';
  if (result.exitCode !== 0 || !path || path === 'MISSING') {
    throw new Error(
      `${remoteTransportErrorCode(remoteHostId, 'PI_BINARY_MISSING')} the remote host did not expose an executable pi runtime `
        + '(checked CINDY_PI_AGENT_BIN, PATH, $HOME/.xdt-server/v1/pi/pi)',
    );
  }
  return path;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface McprPiSessionChannelOptions {
  remoteHostId: string;
  ensure: PiEnsureParams;
  logger: Logger;
  requestTimeoutMs?: number;
  openTunnel?: McprTunnelOpener;
}

export interface McprPiSessionChannel {
  handle: ExecStreamHandle;
  sockPath: string;
  isReattach: boolean;
}

export async function openMcprPiSessionChannel(
  opts: McprPiSessionChannelOptions,
): Promise<McprPiSessionChannel> {
  const openTunnel = opts.openTunnel ?? defaultOpenTunnel;
  const handle = await openTunnel(opts.remoteHostId, 'pi');
  const requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;

  let phase: 'rpc' | 'jsonl' = 'rpc';
  let buffer: Buffer = Buffer.alloc(0);
  let leftover: Buffer = Buffer.alloc(0);
  let pendingJsonl: Buffer = Buffer.alloc(0);
  let handedOff = false;
  let pendingEnsureId: number | null = null;
  const inJsonlPhase = (): boolean => (phase as 'rpc' | 'jsonl') === 'jsonl';
  const enterJsonlPhase = (): void => { phase = 'jsonl'; };
  const jsonlListeners = new Set<(chunk: Buffer) => void>();
  const failedListeners = new Set<(error: Error) => void>();
  let closedError: Error | null = null;
  let nextId = 1;
  const pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }>();

  const failAll = (error: Error): void => {
    closedError = error;
    for (const [, entry] of pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
    for (const listener of failedListeners) {
      try { listener(error); } catch { }
    }
  };

  const request = (method: string, params: unknown): { id: number; result: Promise<unknown> } => {
    const id = nextId++;
    const result = new Promise<unknown>((resolve, reject) => {
      const timer = requestTimeoutMs > 0
        ? setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${remoteTransportErrorCode(opts.remoteHostId, 'PI_RPC_TIMEOUT')} ${method} timed out after ${requestTimeoutMs}ms`));
        }, requestTimeoutMs)
        : undefined;
      timer?.unref?.();
      pending.set(id, { resolve, reject, ...(timer ? { timer } : {}) });
      try {
        handle.write(encodeMessage({ type: 'request', id, method, params } as RpcRequest));
      } catch (error) {
        pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    return { id, result };
  };

  const consumeRpcLine = (line: string): void => {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      opts.logger.warn('mcpr pi rpc: ignored non-JSON frame on the pi tunnel');
      return;
    }
    if (!isRpcMessage(frame) || !isRpcResponse(frame as RpcMessage)) return;
    const response = frame as RpcResponse;
    const entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (response.error) {
      const error = new Error(`[${response.error.code}] ${response.error.message}`);
      (error as Error & { code?: string }).code = response.error.code;
      entry.reject(error);
      return;
    }
    entry.resolve(response.result);
    if (pendingEnsureId !== null && response.id === pendingEnsureId) {
      pendingEnsureId = null;
      enterJsonlPhase();
    }
  };

  handle.onStdoutBytes((chunk: Buffer) => {
    if (inJsonlPhase()) {
      if (!handedOff) {
        pendingJsonl = pendingJsonl.length === 0 ? chunk : Buffer.concat([pendingJsonl, chunk]);
        return;
      }
      for (const listener of jsonlListeners) {
        try { listener(chunk); } catch { }
      }
      return;
    }
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    let newline = buffer.indexOf(0x0a);
    while (newline !== -1) {
      const line = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
      buffer = buffer.subarray(newline + 1);
      if (line.trim().length > 0) consumeRpcLine(line);
      if (inJsonlPhase()) {
        leftover = buffer;
        buffer = Buffer.alloc(0);
        return;
      }
      newline = buffer.indexOf(0x0a);
    }
  });
  handle.onError((error: Error) => failAll(error));
  handle.onClose((info: { code: number | null; signal: string | null }) => {
    failAll(new Error(
      info.signal
        ? `${remoteTransportErrorCode(opts.remoteHostId, 'PI_TUNNEL_CLOSED')} pi tunnel closed (signal=${info.signal})`
        : `${remoteTransportErrorCode(opts.remoteHostId, 'PI_TUNNEL_CLOSED')} pi tunnel closed (exit code=${info.code ?? 'null'})`,
    ));
  });

  try {
    const hello = await request('protocol/hello', {
      protocolVersion: PROTOCOL_VERSION,
      clientId: 'cindy-meka-remote-pi',
    }).result as { protocolVersion?: number } | undefined;
    if (hello?.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(
        `${remoteTransportErrorCode(opts.remoteHostId, 'PI_PROTOCOL_MISMATCH')} pi-manager protocol ${String(hello?.protocolVersion)} does not match client ${PROTOCOL_VERSION}`,
      );
    }
    const ensureCall = request('pi/ensure', opts.ensure);
    pendingEnsureId = ensureCall.id;
    const ensured = await ensureCall.result as PiEnsureResult | undefined;
    if (!ensured || typeof ensured.sockPath !== 'string') {
      throw new Error(
        `${remoteTransportErrorCode(opts.remoteHostId, 'PI_ENSURE_INVALID')} pi/ensure did not return a session socket`,
      );
    }
    if (!inJsonlPhase()) {
      leftover = buffer;
      buffer = Buffer.alloc(0);
      enterJsonlPhase();
    }
    handedOff = true;
    const initial = leftover.length === 0
      ? pendingJsonl
      : (pendingJsonl.length === 0 ? leftover : Buffer.concat([leftover, pendingJsonl]));
    pendingJsonl = Buffer.alloc(0);
    opts.logger.debug('mcpr pi session ensured', {
      remoteHostId: opts.remoteHostId,
      isReattach: ensured.isReattach === true,
      prefetchedBytes: initial.length,
    });
    return {
      handle: withPrefetchedBytes(handle, initial, jsonlListeners, failedListeners, closedError),
      sockPath: ensured.sockPath,
      isReattach: ensured.isReattach === true,
    };
  } catch (error) {
    try { handle.kill(); } catch { }
    throw error;
  }
}

function withPrefetchedBytes(
  handle: ExecStreamHandle,
  initial: Buffer,
  jsonlListeners: Set<(chunk: Buffer) => void>,
  failedListeners: Set<(error: Error) => void>,
  earlyError: Error | null,
): ExecStreamHandle {
  const bytesListeners = new Set<(chunk: Buffer) => void>();
  const textListeners = new Set<(chunk: string) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  let flushed = false;
  const flush = (): void => {
    if (flushed) return;
    flushed = true;
    if (initial.length === 0) return;
    for (const listener of bytesListeners) listener(initial);
    const text = initial.toString('utf8');
    for (const listener of textListeners) listener(text);
  };
  jsonlListeners.add((chunk) => {
    for (const listener of bytesListeners) listener(chunk);
    const text = chunk.toString('utf8');
    for (const listener of textListeners) listener(text);
  });
  failedListeners.add((error) => {
    for (const listener of errorListeners) listener(error);
  });

  return {
    write: (data) => handle.write(data),
    end: (data) => handle.end(data),
    kill: () => handle.kill(),
    onStdoutBytes(callback) {
      bytesListeners.add(callback);
      queueMicrotask(flush);
      return () => { bytesListeners.delete(callback); };
    },
    onStdout(callback) {
      textListeners.add(callback);
      queueMicrotask(flush);
      return () => { textListeners.delete(callback); };
    },
    onStderr: (callback) => handle.onStderr(callback),
    onDrain: (callback) => handle.onDrain(callback),
    onClose: (callback) => handle.onClose(callback),
    onError(callback) {
      errorListeners.add(callback);
      if (earlyError) callback(earlyError);
      return () => { errorListeners.delete(callback); };
    },
    ...(handle.pause ? { pause: () => handle.pause!() } : {}),
    ...(handle.resume ? { resume: () => handle.resume!() } : {}),
  };
}

export interface McprPiTransportOptions {
  remoteHostId: string;
  remoteBinaryPath: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string | undefined>;
  sessionId?: string | null;
  logger: Logger;
  handshakeTimeoutMs?: number;
  openTunnel?: McprTunnelOpener;
}

export function createMcprPiTransport(opts: McprPiTransportOptions): PiTransport {
  const env = sanitizePiEnsureEnv(opts.env);
  const hostOwnsCwd = remoteSessionHostOwnsCwd(opts.remoteHostId);
  const command = buildPiLaunchCommand({
    cwd: hostOwnsCwd ? null : opts.cwd,
    binaryPath: opts.remoteBinaryPath,
    args: [...opts.args],
  });
  const envHash = computePiLaunchEnvHash({
    env,
    command,
    cwd: hostOwnsCwd ? '' : opts.cwd,
  });
  const sessionId = opts.sessionId ?? undefined;
  const provider: PiByteChannelProvider = {
    transportId: opts.remoteHostId,
    remoteBinaryPath: opts.remoteBinaryPath,
    envViaStdin: undefined,
    async open() {
      const channel = await openMcprPiSessionChannel({
        remoteHostId: opts.remoteHostId,
        ensure: {
          sessionId: sessionId ?? opts.remoteHostId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 128),
          cmd: command,
          env,
          envHash,
          restart: true,
          ...(hostOwnsCwd ? { cwdPolicy: 'host' as const } : { cwdPolicy: 'command' as const }),
        },
        logger: opts.logger,
        ...(opts.openTunnel ? { openTunnel: opts.openTunnel } : {}),
      });
      return channel.handle;
    },
  };
  return createPiTransportFromProvider(
    { logger: opts.logger, ...(opts.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: opts.handshakeTimeoutMs } : {}) },
    provider,
  );
}

export function resolveMcprPiAgentProxyEnv(): null {
  return null;
}

export function shouldSkipMcprPiMcpBridge(): boolean {
  return true;
}

export function mcprPiMcpBridgeUnavailable(remoteHostId: string): never {
  throw new Error(
    `${remoteTransportErrorCode(remoteHostId, 'PI_MCP_BRIDGE_UNAVAILABLE')} the remote runtime does not expose `
      + `the controller's in-process MCP bridge (remote=${remoteHostId}); external HTTP MCP servers keep working`,
  );
}
