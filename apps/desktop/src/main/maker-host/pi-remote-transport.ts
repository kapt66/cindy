import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';

import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';

import type { RemoteHost, ExecStreamHandle } from '@cindy/maker-remote-ssh';
import { probeRemoteAgent, probePiManager } from '@cindy/maker-remote-ssh';

import { createRemoteAgentFileOps, shellQuote } from './remote-agent-file-ops.js';
export { shellQuote } from './remote-agent-file-ops.js';

export const createRemotePiFileOps = createRemoteAgentFileOps as (
  host: PiRemoteExecHost,
  assertCurrent?: () => void,
) => ReturnType<typeof createRemoteAgentFileOps>;
import { piManagerEnsure, piManagerKill } from './pi-manager-client.js';
import type {
  PiTransport,
  PiTransportCloseInfo,
  PiLineHandler,
  PiCloseHandler,
  PiOversizedFrameHandler,
} from '@cindy/maker-core';

interface Logger {
  debug(msg: string, ctx?: Record<string, unknown>): void;
  info(msg: string, ctx?: Record<string, unknown>): void;
  warn(msg: string, ctx?: Record<string, unknown>): void;
  error(msg: string, ctx?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export interface SshPiTransportOptions {
  remoteHost: RemoteHost;
  binaryPath: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  logger: Logger;
  handshakeTimeoutMs?: number;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_STDERR_LINE_CHARS = 16 * 1024;

const SENSITIVE_KEY_RE =
  /(^|[\s,{[])("?)([A-Za-z0-9_-]*)(token|secret|api[_-]?key|authorization|password|credential|CINDY_PI_MCP_BRIDGE|CINDY_PI_REMOTE_MCP_SECRET)([A-Za-z0-9_-]*)(\s*["]?\s*[:=]\s*)([^,\s}\]]+)/gi;

export function redactCredentialText(text: string): string {
  let out = text.replace(
    /(?<![A-Za-z0-9])(sk-(?:ant|or|proj|admin|svcacct)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|LTAI[A-Za-z0-9]{16,}|A(?:KIA|SIA)[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|-----BEGIN OPENSSH PRIVATE KEY-----|[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/g,
    '[REDACTED]',
  );
  out = out.replace(SENSITIVE_KEY_RE, (_m, pre: string, quote: string, _k1: string, _k2: string, _k3: string, sep: string) =>
    `${pre}${quote}[REDACTED]${sep}[REDACTED]`);
  return out;
}
const SSH_JSONL_MAX_BUFFER_CHARS = 16 * 1024 * 1024;
const MAX_PENDING_WRITES = 256;

const remotePiBinaryPathCache = new Map<string, string>();

export async function resolveRemotePiBinaryPath(host: RemoteHost): Promise<string> {
  const hostId = host.id;
  const cached = remotePiBinaryPathCache.get(hostId);
  if (cached) return cached;
  const probe = await probeRemoteAgent(host, 'pi');
  if (!probe.binaryPath) {
    throw new Error(
      `pi not installed on remote host ${hostId} — run install (Settings → Remote → Pi) or wait for silent install`,
    );
  }
  remotePiBinaryPathCache.set(hostId, probe.binaryPath);
  return probe.binaryPath;
}

export interface PiRemoteExecHost {
  readonly id: string;
  exec(
    cmd: string,
    opts?: { timeoutMs?: number; label?: string; input?: string; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
}

export interface PiByteChannelProvider {
  readonly transportId: string;
  readonly remoteBinaryPath: string;
  readonly envViaStdin?: Record<string, string | undefined>;
  open(): Promise<ExecStreamHandle | null>;
  dispose?(): Promise<void>;
}

export function createSshPiTransport(opts: SshPiTransportOptions): PiTransport {
  const args = opts.args.map(shellQuote).join(' ');
  const script = `
        while IFS= read -r LINE; do
          [ -z "$LINE" ] && break
          KEY=${'${LINE%%=*}'}
          case "$KEY" in
            [A-Za-z_][A-Za-z0-9_]*) VAL=${'${LINE#*=}'}; export "$KEY"="$VAL" ;;
          esac
        done
        cd ${shellQuote(opts.cwd)} || exit 1
        exec ${shellQuote(opts.binaryPath)} ${args}
      `.trim();
  const cmd = `bash -c ${shellQuote(script)}`;
  return createPiTransportFromProvider(opts, {
    transportId: opts.remoteHost.id,
    remoteBinaryPath: opts.binaryPath,
    envViaStdin: opts.env,
    open: () => opts.remoteHost.execStream(cmd, {
      timeoutMs: opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
    }),
  });
}

async function buildPiManagerDaemonCmd(
  opts: SshPiTransportOptions,
  chanOpts: SshPiChannelOptions,
  logger: Logger,
): Promise<string> {
  const sessionId = chanOpts.daemonSessionId!;
  const env = sanitizePiEnsureEnv(chanOpts.envViaFile ?? {});
  const piCmd = buildPiLaunchCommand({
    cwd: opts.cwd,
    binaryPath: opts.binaryPath,
    args: opts.args,
  });
  const launchHash = computePiLaunchEnvHash({ env, command: piCmd, cwd: opts.cwd });
  const ensured = await piManagerEnsure(opts.remoteHost, logger, {
    sessionId,
    cmd: piCmd,
    env,
    envHash: launchHash,
    restart: true,
    cwdPolicy: 'command',
  });
  logger.debug('pi session ensured', {
    hostId: opts.remoteHost.id,
    sessionId,
    isReattach: ensured.isReattach,
  });
  const { nodeBinaryPath, piManagerBinaryPath } = await resolvePiManagerBinaryPaths(opts.remoteHost, logger);
  const bridgeScript = [
    `"${nodeBinaryPath}" "${piManagerBinaryPath}" bridge --socket "${ensured.sockPath}"`,
  ].join(' ');
  return `bash -c ${shellQuote(bridgeScript)}`;
}

export function sanitizePiEnsureEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n\0]/.test(v)) {
      throw new Error(`pi-manager: unsafe env entry ${JSON.stringify(k)} — key must be [A-Za-z_][A-Za-z0-9_]*, value must not contain newlines or NUL`);
    }
    out[k] = v;
  }
  return out;
}

export function buildPiLaunchCommand(opts: {
  cwd: string | null;
  binaryPath: string;
  args: readonly string[];
}): string {
  const unsafeDollar = (s: string): boolean => {
    const rest = s.startsWith('$HOME/') ? s.slice('$HOME/'.length) : s;
    return /[\$`"]/.test(rest);
  };
  if (unsafeDollar(opts.binaryPath)) {
    throw new Error('pi-manager: unsafe binaryPath (contains $, backtick, or double-quote)');
  }
  if (opts.cwd !== null && unsafeDollar(opts.cwd)) {
    throw new Error('pi-manager: unsafe cwd (contains $, backtick, or double-quote)');
  }
  const quotePiArg = (arg: string): string => {
    if (!arg.startsWith('$HOME/')) return shellQuote(arg);
    const rest = arg.slice('$HOME/'.length);
    if (/[\$`"]/.test(rest)) {
      throw new Error('pi-manager: unsafe arg value (contains $, backtick, or double-quote after $HOME/)');
    }
    return `"${arg}"`;
  };
  const launch = `exec "${opts.binaryPath}" ${opts.args.map(quotePiArg).join(' ')}`;
  if (opts.cwd === null) return launch;
  return [`cd "${opts.cwd}" || exit 1`, launch].join('\n');
}

export function computePiLaunchEnvHash(opts: {
  env: Record<string, string>;
  command: string;
  cwd: string;
}): string {
  const envHash = createHash('sha256')
    .update(Object.entries(opts.env).map(([k, v]) => `${k}=${v}`).join('\n'))
    .digest('hex');
  return createHash('sha256')
    .update(envHash)
    .update('\n')
    .update(opts.command)
    .update('\n')
    .update(opts.cwd)
    .digest('hex');
}

const piManagerPathsCache = new Map<string, { nodeBinaryPath: string; piManagerBinaryPath: string }>();

export function invalidateRemotePiPathCaches(hostId: string): void {
  remotePiBinaryPathCache.delete(hostId);
  piManagerPathsCache.delete(hostId);
}

async function resolvePiManagerBinaryPaths(
  remoteHost: RemoteHost,
  logger: Logger,
): Promise<{ nodeBinaryPath: string; piManagerBinaryPath: string }> {
  const cached = piManagerPathsCache.get(remoteHost.id);
  if (cached) return cached;
  const probe = await probePiManager(remoteHost);
  const paths = { nodeBinaryPath: probe.nodeBinaryPath, piManagerBinaryPath: probe.piManagerBinaryPath };
  piManagerPathsCache.set(remoteHost.id, paths);
  return paths;
}

export function createSshPiDaemonTransport(opts: SshPiTransportOptions & {
  daemonSessionId?: string;
}): PiTransport {
  if (!opts.daemonSessionId || !/^[A-Za-z0-9_-]{1,128}$/.test(opts.daemonSessionId)) {
    if (opts.daemonSessionId) {
      throw new Error(
        `pi daemon: unsafe daemonSessionId ${JSON.stringify(opts.daemonSessionId)} — only [A-Za-z0-9_-]{1,128} allowed`,
      );
    }
    opts.logger.warn('pi daemon: no daemonSessionId for this session — falling back to direct transport (no persistence)');
    return createSshPiTransport(opts);
  }
  const daemonSessionId = opts.daemonSessionId;
  return createPiTransportFromProvider(opts, {
    transportId: opts.remoteHost.id,
    remoteBinaryPath: opts.binaryPath,
    envViaStdin: undefined,
    async open() {
      const chanOpts: SshPiChannelOptions = {
        envViaStdin: undefined,
        envViaFile: opts.env,
        daemonSessionId,
      };
      const cmd = await buildPiManagerDaemonCmd(opts, chanOpts, opts.logger);
      return await opts.remoteHost.execStream(cmd, {
        timeoutMs: opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      });
    },
    dispose: () => killRemotePiManagerSession(opts.remoteHost, daemonSessionId, opts.logger),
  });
}

interface SshPiChannelOptions {
  envViaStdin: Record<string, string | undefined> | undefined;
  envViaFile: Record<string, string | undefined> | undefined;
  daemonSessionId: string | undefined;
}

export interface PiTransportCoreOptions {
  logger: Logger;
  handshakeTimeoutMs?: number;
}

export function createPiTransportFromProvider(
  opts: PiTransportCoreOptions,
  provider: PiByteChannelProvider,
): PiTransport {
  const logger = opts.logger.child('pi-transport');
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  let channel: ExecStreamHandle | null = null;
  let closed = false;
  let handshakeTimer: NodeJS.Timeout | null = null;
  let envWritten = false;

  const lineHandlers = new Set<PiLineHandler>();
  const oversizedHandlers = new Set<PiOversizedFrameHandler>();
  const closeHandlers = new Set<PiCloseHandler>();
  const stderrHandlers = new Set<(line: string) => void>();
  const pendingWrites: Array<{ line: string; resolve: () => void; reject: (err: Error) => void }> = [];
  let stderrBuffer = '';
  let skippingOversizedStderr = false;
  let stdoutBuffer = '';
  let skippingOversizedLine = false;
  let stdoutDecoder = new StringDecoder('utf8');
  let stdoutPendingParts: string[] = [];
  let stdoutPendingChars = 0;
  const takeStdoutPending = (text: string): string => {
    if (stdoutPendingParts.length === 0) return stdoutBuffer + text;
    const joined = `${stdoutBuffer}${stdoutPendingParts.join('')}${text}`;
    stdoutPendingParts = [];
    stdoutPendingChars = 0;
    return joined;
  };

  let flushedTail = false;
  const flushStdoutTail = (): void => {
    if (flushedTail) return;
    flushedTail = true;
    const tail = takeStdoutPending(stdoutDecoder.end());
    stdoutBuffer = '';
    if (!skippingOversizedLine && tail.trim().length > 0 && tail.length <= SSH_JSONL_MAX_BUFFER_CHARS) {
      fireLine(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
    }
  };

  const fireClose = (info: PiTransportCloseInfo): void => {
    if (closed) return;
    closed = true;
    flushStdoutTail();
    if (!skippingOversizedStderr && stderrBuffer) emitStderrLine(stderrBuffer);
    stderrBuffer = '';
    if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
    clearBackpressureTimer();
    drainListenerAttached = false;
    const err = new Error(`pi transport (${provider.transportId}) closed: ${info.reason}`);
    for (const w of pendingWrites.splice(0)) w.reject(err);
    try { channel?.kill(); } catch { }
    channel = null;
    for (const handler of closeHandlers) {
      try { handler(info); } catch { }
    }
  };

  const fireLine = (line: string): void => {
    for (const handler of lineHandlers) handler(line);
  };

  const fireOversizedFrame = (): void => {
    for (const handler of oversizedHandlers) {
      try { handler(); } catch { }
    }
  };

  const fireStderr = (line: string): void => {
    for (const handler of stderrHandlers) handler(line);
  };

  const emitStderrLine = (line: string): void => {
    if (!line.trim()) return;
    const redacted = redactCredentialText(redactSensitiveText(line.replace(/\r$/, '')));
    logger.warn('pi ssh stderr', { line: redacted.slice(0, 500) });
    fireStderr(redacted);
  };
  const consumeStderr = (chunk: string): void => {
    if (closed) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start);
      const end = newline === -1 ? chunk.length : newline;
      if (!skippingOversizedStderr) {
        if (stderrBuffer.length + end - start > MAX_STDERR_LINE_CHARS) {
          stderrBuffer = '';
          skippingOversizedStderr = true;
        } else {
          stderrBuffer += chunk.slice(start, end);
        }
      }
      if (newline === -1) break;
      if (!skippingOversizedStderr) emitStderrLine(stderrBuffer);
      stderrBuffer = '';
      skippingOversizedStderr = false;
      start = newline + 1;
    }
  };

  let backpressureTimer: NodeJS.Timeout | null = null;
  let drainListenerAttached = false;
  let waitingDrain = false;
  const clearBackpressureTimer = (): void => {
    if (backpressureTimer) { clearTimeout(backpressureTimer); backpressureTimer = null; }
  };
  const drainPending = (): void => {
    if (waitingDrain) return;
    const next = pendingWrites[0];
    if (!next) return;
    if (!channel || closed) return;
    let ok = false;
    try {
      ok = channel.write(next.line + '\n');
    } catch (err) {
      pendingWrites.shift();
      next.reject(err instanceof Error ? err : new Error(String(err)));
      drainPending();
      return;
    }
    if (ok) {
      pendingWrites.shift();
      next.resolve();
      drainPending();
      return;
    }
    waitingDrain = true;
    if (backpressureTimer) clearTimeout(backpressureTimer);
    backpressureTimer = setTimeout(() => {
      backpressureTimer = null;
      waitingDrain = false;
      fireClose({
        code: null,
        signal: null,
        reason: 'pi remote write backpressure timeout (channel stuck?)',
      });
    }, 30_000);
    backpressureTimer.unref?.();
    if (!drainListenerAttached) {
      drainListenerAttached = true;
      channel.onDrain(() => {
        drainListenerAttached = false;
        waitingDrain = false;
        clearBackpressureTimer();
        drainPending();
      });
    }
  };

  const writeLine = (line: string): Promise<void> => {
    if (closed) return Promise.reject(new Error('pi remote transport already closed'));
    if (pendingWrites.length >= MAX_PENDING_WRITES) {
      fireClose({
        code: null,
        signal: null,
        reason: `pi remote write queue overflow (${MAX_PENDING_WRITES} pending — channel stuck?)`,
      });
      return Promise.reject(new Error('pi remote transport write queue overflow'));
    }
    return new Promise<void>((resolve, reject) => {
      pendingWrites.push({ line, resolve, reject });
      if (channel && envWritten) drainPending();
    });
  };

  void (async () => {
    try {
      const lateChannel = await provider.open();
      if (!lateChannel) return;
      if (closed) {
        try { lateChannel.kill(); } catch { }
        return;
      }
      channel = lateChannel;
      const ch = channel;
      if (provider.envViaStdin) {
        const envEntries = Object.entries(provider.envViaStdin).filter(([, v]) => v !== undefined);
        for (const [k, v] of envEntries) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n\0]/.test(v!)) {
            fireClose({
              code: null,
              signal: null,
              reason: `unsafe env entry ${JSON.stringify(k)} — key must be [A-Za-z_][A-Za-z0-9_]*, value must not contain newlines or NUL`,
            });
            ch.kill();
            return;
          }
        }
        const envLines = envEntries.map(([k, v]) => `${k}=${v}`);
        ch.write(envLines.join('\n') + '\n\n');
      }
      ch.onStdoutBytes((chunk: Buffer) => {
        if (closed) return;
        if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
        const text = stdoutDecoder.write(chunk);
        if (
          !skippingOversizedLine &&
          !text.includes('\n') &&
          stdoutBuffer.length + stdoutPendingChars + text.length <= SSH_JSONL_MAX_BUFFER_CHARS
        ) {
          if (text.length > 0) {
            stdoutPendingParts.push(text);
            stdoutPendingChars += text.length;
          }
          drainPending();
          return;
        }
        stdoutBuffer = takeStdoutPending(text);
        while (true) {
          if (skippingOversizedLine) {
            const newlineIndex = stdoutBuffer.indexOf('\n');
            if (newlineIndex === -1) {
              stdoutBuffer = '';
              stdoutDecoder = new StringDecoder('utf8');
              break;
            }
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            skippingOversizedLine = false;
            continue;
          }
          const newlineIndex = stdoutBuffer.indexOf('\n');
          if (newlineIndex === -1) {
            if (stdoutBuffer.length > SSH_JSONL_MAX_BUFFER_CHARS) {
              logger.warn('pi remote stdout buffer exceeded limit — discarding until next newline', {
                hostId: provider.transportId,
                bytes: stdoutBuffer.length,
              });
              skippingOversizedLine = true;
              fireOversizedFrame();
              stdoutBuffer = '';
              stdoutDecoder = new StringDecoder('utf8');
            }
            break;
          }
          if (newlineIndex > SSH_JSONL_MAX_BUFFER_CHARS) {
            logger.warn('pi remote stdout discarded oversized JSONL frame', {
              hostId: provider.transportId,
              bytes: newlineIndex,
            });
            fireOversizedFrame();
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            continue;
          }
          let line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line.trim().length === 0) continue;
          fireLine(line);
        }
        drainPending();
      });
      envWritten = true;
      drainPending();
      ch.onStderr(consumeStderr);
      ch.onClose((info) => {
        if (!closed) {
          const reasonText = info.signal?.trim() ?? '';
          const posixSignal = /^SIG[A-Z0-9]+$/.test(reasonText);
          const reason = posixSignal
            ? `ssh channel closed (signal=${reasonText})`
            : reasonText
              ? `remote channel closed (code=${info.code ?? 'null'}): ${reasonText}`
              : `ssh channel closed (exit code=${info.code ?? 'null'})`;
          const signal = posixSignal ? (reasonText as NodeJS.Signals) : null;
          fireClose({ code: info.code ?? null, signal, reason });
        }
      });
      ch.onError((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        fireClose({ code: null, signal: null, reason: `ssh channel error: ${msg}` });
      });

    } catch (err) {
      logger.error('pi remote transport setup failed', {
        hostId: provider.transportId,
        stage: 'setup',
        channelEstablished: channel !== null,
        pendingWrites: pendingWrites.length,
        error: err instanceof Error ? err.message : String(err),
      });
      fireClose({
        code: null,
        signal: null,
        reason: `execStream failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  })();

  handshakeTimer = setTimeout(() => {
    if (closed) return;
    if (pendingWrites.length === 0) {
      handshakeTimer = null;
      return;
    }
    const reason = `remote handshake timeout after ${handshakeTimeoutMs}ms (channel established: ${channel !== null})`;
    logger.error('pi remote handshake timeout', {
      hostId: provider.transportId,
      stage: 'handshake',
      timeoutMs: handshakeTimeoutMs,
      channelEstablished: channel !== null,
      pendingWrites: pendingWrites.length,
    });
    try { channel?.kill(); } catch { }
    fireClose({ code: null, signal: null, reason });
  }, handshakeTimeoutMs);
  handshakeTimer.unref?.();

  return {
    writeLine,

    onLine(handler: PiLineHandler): () => void {
      lineHandlers.add(handler);
      return () => { lineHandlers.delete(handler); };
    },

    onStderr(handler: (line: string) => void): () => void {
      stderrHandlers.add(handler);
      return () => { stderrHandlers.delete(handler); };
    },

    onClose(handler: PiCloseHandler): () => void {
      closeHandlers.add(handler);
      return () => { closeHandlers.delete(handler); };
    },

    onOversizedFrame(handler: PiOversizedFrameHandler): () => void {
      oversizedHandlers.add(handler);
      return () => { oversizedHandlers.delete(handler); };
    },

    async close(reason = 'pi remote transport close()'): Promise<void> {
      if (closed) return;
      fireClose({ code: null, signal: null, reason });
    },

    get pid(): undefined {
      return undefined;
    },

    isClosed(): boolean {
      return closed;
    },

    get remoteBinaryPath(): string {
      return provider.remoteBinaryPath;
    },

    async killRemoteSession(): Promise<void> {
      await provider.dispose?.();
    },
  };
}

export async function killRemotePiManagerSession(
  remoteHost: RemoteHost,
  sessionId: string,
  logger?: Logger,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
    throw new Error(`pi daemon: unsafe sessionId ${JSON.stringify(sessionId)} — only [A-Za-z0-9_-]{1,128} allowed`);
  }
  try {
    await piManagerKill(remoteHost, logger ?? remoteHostLogger, sessionId);
  } catch (err) {
    if ((err as { code?: string })?.code === 'SESSION_NOT_FOUND') {
      logger?.debug?.('pi killRemoteSession: session already gone (idempotent success)', { sessionId });
      return;
    }
    throw err;
  }
}

const remoteHostLogger: Logger = {
  debug: () => undefined,
  info: (msg, ctx) => console.log('[pi-ssh]', msg, ctx ?? ''),
  warn: (msg, ctx) => console.error('[pi-ssh][warn]', msg, ctx ?? ''),
  error: (msg, ctx) => console.error('[pi-ssh][error]', msg, ctx ?? ''),
  child: () => remoteHostLogger,
};
