import { StringDecoder } from 'node:string_decoder';

import WebSocket from 'ws';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';

import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import type { PsbTunnelMode } from '../../shared/psb-remote-workspace.js';
import {
  createExecByteStream,
  type PsbWebSocketLike,
} from '../remote-workspace/wsFrames.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { remoteTransportErrorCode } from './remote-session-routing.js';

type WebSocketLike = PsbWebSocketLike & {
  on(
    event: 'unexpected-response',
    callback: (_request: unknown, response: { statusCode?: number; resume(): void }) => void,
  ): unknown;
};

type WebSocketConstructor = new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocketLike;

export type McprTunnelMode = PsbTunnelMode;

const CC_MGR_BACKED_TUNNEL_MODES: ReadonlySet<McprTunnelMode> = new Set(['cc-mgr', 'codex-appserver']);

export function buildMcprTunnelUrl(
  baseUrl: string,
  instanceId: string,
  mode: McprTunnelMode = 'cc-mgr',
  bundleVersion: string = CC_MGR_BUNDLE_VERSION,
): string {
  const url = new URL(baseUrl);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else throw new Error('MCPRouter tunnel requires HTTP or HTTPS');
  url.pathname = `/api/project-agent-instances/${encodeURIComponent(instanceId)}/agent-tunnel`;
  const params = new URLSearchParams();
  if (mode !== 'cc-mgr') params.set('mode', mode);
  if (CC_MGR_BACKED_TUNNEL_MODES.has(mode)) params.set('bundleVersion', bundleVersion);
  url.search = params.toString();
  url.hash = '';
  return url.toString();
}

export async function openMcprTunnel(
  remoteHostId: string,
  deps: {
    getAuth?: () => Promise<{ baseUrl: string; sessionToken: string }>;
    WebSocketCtor?: WebSocketConstructor;
    mode?: McprTunnelMode;
    bundleVersion?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ExecStreamHandle> {
  const { signal } = deps;
  signal?.throwIfAborted();
  const instanceId = parseMcprRemoteHostId(remoteHostId);
  if (!instanceId) throw new Error('[MCPR_INSTANCE_INVALID] invalid MCPRouter host id');
  const auth = await (deps.getAuth ?? (() => getMekaRouterService().getTunnelAuth()))();
  signal?.throwIfAborted();
  const Ctor = deps.WebSocketCtor ?? (WebSocket as unknown as WebSocketConstructor);
  const socket = new Ctor(buildMcprTunnelUrl(auth.baseUrl, instanceId, deps.mode, deps.bundleVersion), {
    headers: { cookie: `session=${auth.sessionToken}` },
  });
  socket.binaryType = 'nodebuffer';

  return new Promise<ExecStreamHandle>((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        if (socket.terminate) socket.terminate();
        else socket.close();
      } catch {
      }
      reject(error);
    };
    const onAbort = () => fail(signal?.reason);
    socket.on('open', () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(createExecByteStream(socket as PsbWebSocketLike, {
        classifyError,
        classifyClose,
        closedErrorCodes: [4003, 4004],
      }));
    });
    socket.on('error', (error) => fail(classifyError(error)));
    socket.on('unexpected-response', (_request, response) => {
      response.resume();
      fail(
        new Error(
          response.statusCode === 401 || response.statusCode === 403
            ? `[MCPR_TUNNEL_AUTH] authentication rejected (${response.statusCode})`
            : response.statusCode === 400 && deps.mode === 'codex-exec-server'
              ? '[MCPR_TUNNEL_MODE_UNSUPPORTED] MCPRouter 实例不支持 codex-exec-server，请升级远端实例或改用 Pi 引擎 (400)'
              : `[MCPR_TUNNEL_UNREACHABLE] handshake failed (${response.statusCode ?? 0})`,
        ),
      );
    });
    socket.on('close', (code, reason) => fail(classifyClose(code, reason)));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function classifyError(error: Error): Error {
  return error.message.startsWith('[MCPR_')
    ? error
    : new Error(`[MCPR_TUNNEL_UNREACHABLE] ${error.message}`);
}

function classifyClose(code: number, reason: Buffer): Error {
  const raw = reason.toString('utf8').trim();
  const detail = raw ? `: ${raw}` : '';
  if (code === 4003) return new Error(`[MCPR_TUNNEL_AUTH] authentication rejected${detail}`);
  if (code === 4004)
    return new Error(`[MCPR_INSTANCE_NOT_READY] project instance is not ready${detail}`);
  if (
    code === 1011
    && (/unsupported agent-tunnel mode/i.test(raw) || /codex exec-server unsupported/i.test(raw))
  ) {
    return new Error(
      `[MCPR_TUNNEL_MODE_UNSUPPORTED] MCPRouter 实例不支持 codex-exec-server，请升级远端实例或改用 Pi 引擎${detail}`,
    );
  }
  return new Error(`[MCPR_TUNNEL_UNREACHABLE] tunnel closed (${code})${detail}`);
}

export interface McprExecRequest {
  cmd: string;
  args?: readonly string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
}

export interface McprExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  durationMs?: number;
}

interface McprExecFinalFrame {
  exitCode?: unknown;
  signal?: unknown;
  durationMs?: unknown;
  truncated?: unknown;
}

interface McprExecStreamFrame extends McprExecFinalFrame {
  stream?: unknown;
  dataBase64?: unknown;
  error?: { code?: unknown; message?: unknown };
}

const MCPR_EXEC_DEFAULT_TIMEOUT_MS = 30_000;

function classifyExecError(remoteHostId: string, error: Error): Error {
  if (/^\[(MCPR|PSB|REMOTE)_[A-Z_]+\]/.test(error.message)) {
    return error;
  }
  return new Error(`${remoteTransportErrorCode(remoteHostId, 'TUNNEL_UNREACHABLE')} ${error.message}`);
}

export async function mcprExec(
  remoteHostId: string,
  request: McprExecRequest,
  deps: {
    openStream?: (remoteHostId: string) => Promise<ExecStreamHandle>;
    signal?: AbortSignal;
  } = {},
): Promise<McprExecResult> {
  const execCode = (code: string): string => remoteTransportErrorCode(remoteHostId, code);
  if (deps.signal?.aborted) {
    throw new Error(`${execCode('EXEC_ABORTED')} instance exec aborted`);
  }
  const openStream = deps.openStream
    ?? ((hostId: string) => openMcprTunnel(hostId, { mode: 'exec', signal: deps.signal }));
  const handle = await openStream(remoteHostId);
  const timeoutMs = request.timeoutMs ?? MCPR_EXEC_DEFAULT_TIMEOUT_MS;

  const requestLine = JSON.stringify({
    version: 1,
    cmd: request.cmd,
    ...(request.args ? { args: [...request.args] } : {}),
    ...(request.cwd ? { cwd: request.cwd } : {}),
    ...(request.env ? { env: request.env } : {}),
    ...(request.stdin !== undefined
      ? { stdinBase64: Buffer.from(request.stdin, 'utf8').toString('base64') }
      : {}),
    ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
  });

  return await new Promise<McprExecResult>((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let remainder = '';
    const decoder = new StringDecoder('utf8');
    const onAbort = () => {
      finish(new Error(`${execCode('EXEC_ABORTED')} instance exec aborted`));
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        finish(new Error(`${execCode('EXEC_TIMEOUT')} instance exec timed out after ${timeoutMs}ms`));
      }, timeoutMs)
      : undefined;
    timer?.unref?.();

    const finish = (error?: Error, result?: McprExecResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      deps.signal?.removeEventListener('abort', onAbort);
      try {
        handle.kill();
      } catch {
      }
      if (error) reject(error);
      else resolve(result!);
    };
    if (deps.signal) {
      deps.signal.addEventListener('abort', onAbort, { once: true });
      if (deps.signal.aborted) {
        onAbort();
        return;
      }
    }

    const consumeLine = (line: string): void => {
      if (settled || line.trim().length === 0) return;
      let frame: McprExecStreamFrame;
      try {
        frame = JSON.parse(line) as McprExecStreamFrame;
      } catch {
        finish(new Error(`${execCode('EXEC_PROTOCOL')} instance exec returned a non-JSON frame`));
        return;
      }
      if (frame.error) {
        const code = typeof frame.error.code === 'string' ? `[${frame.error.code}]` : execCode('EXEC_FAILED');
        const message = typeof frame.error.message === 'string' ? frame.error.message : 'instance exec failed';
        finish(new Error(`${code} ${message}`));
        return;
      }
      if (typeof frame.dataBase64 === 'string') {
        const chunk = Buffer.from(frame.dataBase64, 'base64').toString('utf8');
        if (frame.stream === 'stderr') stderr += chunk;
        else stdout += chunk;
        return;
      }
      if ('exitCode' in frame) {
        if (frame.truncated === true) {
          finish(new Error(
            `${execCode('EXEC_TRUNCATED')} instance exec output hit the runtime limit and was truncated`
              + ` (exitCode=${typeof frame.exitCode === 'number' ? frame.exitCode : 'null'})`,
          ));
          return;
        }
        finish(undefined, {
          stdout,
          stderr,
          exitCode: typeof frame.exitCode === 'number' ? frame.exitCode : null,
          signal: typeof frame.signal === 'string' ? frame.signal : null,
          ...(typeof frame.durationMs === 'number' ? { durationMs: frame.durationMs } : {}),
        });
      }
    };

    handle.onStdoutBytes((chunk: Buffer) => {
      remainder += decoder.write(chunk);
      let newline = remainder.indexOf('\n');
      while (newline !== -1) {
        const line = remainder.slice(0, newline).replace(/\r$/, '');
        remainder = remainder.slice(newline + 1);
        consumeLine(line);
        if (settled) return;
        newline = remainder.indexOf('\n');
      }
    });
    handle.onError((error: Error) => finish(classifyExecError(remoteHostId, error)));
    handle.onClose((info: { code: number | null; signal: string | null }) => {
      const tail = remainder.trim();
      if (tail) consumeLine(tail);
      finish(new Error(
        info.signal
          ? `${execCode('EXEC_ABORTED')} instance exec connection closed (signal=${info.signal})`
          : `${execCode('EXEC_ABORTED')} instance exec connection closed before a result frame (exit code=${info.code ?? 'null'})`,
      ));
    });

    try {
      handle.write(`${requestLine}\n`);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
