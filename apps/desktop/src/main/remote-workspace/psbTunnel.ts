import WebSocket from 'ws';

import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';

import {
  parsePsbRemoteHostId,
  psbTunnelNeedsBundleVersion,
  readPsbFailureFieldsFromText,
  readPsbGuardFailurePromotion,
  type PsbGuardFailurePromotion,
  type PsbRemoteFailure,
  type PsbTunnelErrorCode,
  type PsbTunnelFailureCode,
  type PsbTunnelMode,
} from '../../shared/psb-remote-workspace.js';
import type { PsbAuthFailureKind } from './psbAuth.js';
import { psbAuthFailure } from './psbAuth.js';
import { psbAgentTunnelPath } from './psbClient.js';
import { assertPsbIdentifier, psbWebSocketUrl } from './psbEndpoint.js';
import {
  EXEC_STREAM_BUFFERED_BYTES,
  createExecByteStream,
  toBuffer,
  type PsbWebSocketLike,
} from './wsFrames.js';

const PSB_TUNNEL_UPGRADE_BODY_LIMIT = 2048;
const PSB_TUNNEL_UPGRADE_BODY_TIMEOUT_MS = 2000;

const PSB_TUNNEL_READY_TYPE = 'agent-tunnel.ready';
const PSB_TUNNEL_READY_TIMEOUT_MS = 5000;
const PSB_TUNNEL_READY_TIMEOUT_EXEC_MS = 1200;

export type PsbReadyFrameCapability = 'unknown' | 'supported' | 'unsupported';

let readyFrameCapability: PsbReadyFrameCapability = 'unknown';

export function resetPsbTunnelReadyFrameProbeForTest(): void {
  readyFrameCapability = 'unknown';
}

export function readPsbTunnelReadyFrameCapability(): PsbReadyFrameCapability {
  return readyFrameCapability;
}

export class PsbTunnelError extends Error {
  constructor(
    readonly code: PsbTunnelErrorCode,
    readonly detail: string,
    readonly failure: PsbRemoteFailure | null = null,
    readonly mekaCloseInfo?: { code: 1011; signal: string },
  ) {
    super(detail.length > 0 ? `[${code}] ${detail}` : `[${code}]`);
    this.name = 'PsbTunnelError';
  }
}

function readUpgradeGuardPromotion(body: string): PsbGuardFailurePromotion | null {
  const fields = readPsbFailureFieldsFromText(body);
  if (!fields) return null;
  return readPsbGuardFailurePromotion(fields);
}

function withUpgradeDetail(error: PsbTunnelError, body: string): PsbTunnelError {
  const detail = body.replace(/\s+/g, ' ').trim().slice(0, 300);
  const promoted = readUpgradeGuardPromotion(body);
  if (promoted) {
    const message = promoted.failure.message?.trim();
    return new PsbTunnelError(
      promoted.ipcCode,
      message && message.length > 0 ? message : detail || error.detail,
      promoted.failure,
    );
  }
  if (!detail) return error;
  return new PsbTunnelError(error.code, `${error.detail}: ${detail}`, error.failure);
}

interface PsbTunnelNotReadyReason {
  reasonCode?: unknown;
  cause?: unknown;
  waitMs?: unknown;
  bufferedBytes?: unknown;
  limitBytes?: unknown;
}

function parseNotReadyReason(reason: Buffer): PsbTunnelNotReadyReason | null {
  if (reason.length === 0) return null;
  const text = reason.toString('utf8').trim();
  if (!text.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as PsbTunnelNotReadyReason;
  } catch {
    return null;
  }
}

type WebSocketConstructor = new (
  url: string,
  options: {
    headers: Record<string, string>;
    agent?: unknown;
  },
) => PsbTunnelSocket;

interface PsbTunnelUpgradeResponse {
  statusCode?: number;
  resume(): void;
  on(event: 'data', callback: (chunk: Buffer | string) => void): unknown;
  on(event: 'end', callback: () => void): unknown;
  on(event: 'error', callback: () => void): unknown;
}

type PsbTunnelSocket = PsbWebSocketLike & {
  on(
    event: 'unexpected-response',
    callback: (_request: unknown, response: PsbTunnelUpgradeResponse) => void,
  ): unknown;
};

export type PsbTunnelTokenResult =
  | { readonly ok: true; readonly token: string }
  | {
      readonly ok: false;
      readonly reasonKey: string;
      readonly detail?: string | null;
      readonly kind?: PsbAuthFailureKind;
    };

export interface PsbTunnelDeps {
  bundleVersion?: string;
  signal?: AbortSignal;
  getToken?: () => Promise<PsbTunnelTokenResult>;
  WebSocketCtor?: WebSocketConstructor;
  agentForUrl?: (url: string) => unknown | Promise<unknown>;
  agent?: () => unknown;
  readyTimeoutMs?: number;
  logger?: {
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}

export function buildPsbTunnelUrl(
  sessionId: string,
  mode: PsbTunnelMode,
  bundleVersion: string = CC_MGR_BUNDLE_VERSION,
): string {
  assertPsbIdentifier(sessionId);
  const url = new URL(psbWebSocketUrl(psbAgentTunnelPath(sessionId)));
  const params = new URLSearchParams();
  params.set('mode', mode);
  if (psbTunnelNeedsBundleVersion(mode)) params.set('bundleVersion', bundleVersion);
  params.set('readyFrame', '1');
  url.search = params.toString();
  url.hash = '';
  return url.toString();
}

function tokenFailureError(auth: PsbTunnelTokenResult | null): PsbTunnelError {
  const kind: PsbAuthFailureKind =
    auth?.ok === false
      ? (auth.kind ??
        (auth.reasonKey === 'remoteWorkspace.status.needOrg'
          ? 'need-org'
          : auth.reasonKey === 'remoteWorkspace.status.needLogin'
            ? 'signed-out'
            : 'unreachable'))
      : 'signed-out';
  const failure = psbAuthFailure({
    ok: false,
    kind,
    reasonKey: auth?.ok === false ? auth.reasonKey : 'remoteWorkspace.status.needLogin',
    detail: auth?.ok === false ? (auth.detail ?? null) : null,
  });
  const code: PsbTunnelFailureCode =
    TUNNEL_CODE_FOR_AUTH_FAILURE[failure.code] ?? 'PSB_TUNNEL_UNREACHABLE';
  return new PsbTunnelError(
    code,
    code === 'PSB_AUTH_REQUIRED'
      ? AUTH_REQUIRED_TUNNEL_DETAIL
      : (failure.message ?? 'the Cindy connection token could not be issued'),
    failure,
  );
}

const TUNNEL_CODE_FOR_AUTH_FAILURE: Readonly<
  Partial<Record<PsbRemoteFailure['code'], PsbTunnelFailureCode>>
> = {
  AUTH_REQUIRED: 'PSB_AUTH_REQUIRED',
  PSB_UNREACHABLE: 'PSB_TUNNEL_UNREACHABLE',
};

const AUTH_REQUIRED_TUNNEL_DETAIL = 'a Cindy connection token is required for the PSB tunnel';

function isReadyTextFrame(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed === 'object' && parsed !== null) {
        return (parsed as Record<string, unknown>)['type'] === PSB_TUNNEL_READY_TYPE;
      }
    } catch {
    }
  }
  return trimmed.includes(PSB_TUNNEL_READY_TYPE);
}

export async function openPsbTunnel(
  remoteHostId: string,
  deps: PsbTunnelDeps & { mode?: PsbTunnelMode } = {},
): Promise<ExecStreamHandle> {
  const { signal } = deps;
  signal?.throwIfAborted();
  const sessionId = parsePsbRemoteHostId(remoteHostId);
  if (!sessionId) {
    throw new PsbTunnelError(
      'PSB_SESSION_INVALID',
      `invalid PSB remote host id (expected psb:<sessionId>): ${remoteHostId}`,
    );
  }
  const mode = deps.mode ?? 'cc-mgr';
  const auth = deps.getToken ? await deps.getToken() : null;
  signal?.throwIfAborted();
  if (!auth || !auth.ok) throw tokenFailureError(auth);
  const Ctor = deps.WebSocketCtor ?? (WebSocket as unknown as WebSocketConstructor);
  const url = buildPsbTunnelUrl(sessionId, mode, deps.bundleVersion);
  const agent = deps.agentForUrl ? await deps.agentForUrl(url) : deps.agent?.();
  signal?.throwIfAborted();
  const socket = new Ctor(url, {
    headers: { authorization: `Bearer ${auth.token}` },
    ...(agent === undefined ? {} : { agent }),
  }) as PsbTunnelSocket;
  socket.binaryType = 'nodebuffer';

  return new Promise<ExecStreamHandle>((resolve, reject) => {
    let settled = false;
    let opened = false;
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    let upgradeTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingFrames: Buffer[] = [];
    let pendingBytes = 0;
    let droppedPreReadyFrames = 0;
    let warnedPreReadyOverflow = false;
    const reportPreReadyDrop = (frames: number): void => {
      droppedPreReadyFrames += frames;
      if (warnedPreReadyOverflow) return;
      warnedPreReadyOverflow = true;
      deps.logger?.warn('psb tunnel dropped pre-ready frames beyond the buffer budget', {
        sessionId,
        mode,
        frames: droppedPreReadyFrames,
        limitBytes: EXEC_STREAM_BUFFERED_BYTES,
      });
    };
    const clearReadyTimer = (): void => {
      if (readyTimer !== null) {
        clearTimeout(readyTimer);
        readyTimer = null;
      }
    };
    const cleanup = (): void => {
      clearReadyTimer();
      clearTimeout(upgradeTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        if (socket.terminate) socket.terminate();
        else socket.close();
      } catch {
      }
      reject(error);
    };
    const onAbort = (): void => fail(signal?.reason);
    const proceed = (): void => {
      if (settled || !opened) return;
      settled = true;
      cleanup();
      resolve(
        createExecByteStream(socket, {
          classifyError: classifyPsbError,
          classifyClose: classifyPsbClose,
          closedErrorCodes: [4003, 4004, 1011],
          binaryOnly: true,
          initialFrames: pendingFrames,
          bufferUntilSubscribed: true,
          onBufferedOverflow: (dropped) => {
            reportPreReadyDrop(dropped.frames);
          },
        }),
      );
      pendingFrames.length = 0;
      pendingBytes = 0;
    };
    socket.on('open', () => {
      if (settled || opened) return;
      opened = true;
      if (readyFrameCapability === 'unsupported') {
        proceed();
        return;
      }
      const timeoutMs =
        mode === 'exec' ? PSB_TUNNEL_READY_TIMEOUT_EXEC_MS : PSB_TUNNEL_READY_TIMEOUT_MS;
      readyTimer = setTimeout(() => {
        if (readyFrameCapability === 'unknown') {
          readyFrameCapability = 'unsupported';
        }
        proceed();
      }, Math.max(0, deps.readyTimeoutMs ?? timeoutMs));
      readyTimer.unref?.();
    });
    socket.on('message', (data, isBinary) => {
      if (settled) return;
      if (isBinary !== false) {
        const chunk = toBuffer(data);
        if (chunk.byteLength === 0) return;
        pendingFrames.push(chunk);
        pendingBytes += chunk.byteLength;
        let droppedNow = 0;
        while (pendingBytes > EXEC_STREAM_BUFFERED_BYTES && pendingFrames.length > 0) {
          const dropped = pendingFrames.shift();
          if (!dropped) break;
          pendingBytes -= dropped.byteLength;
          droppedNow += 1;
        }
        if (droppedNow > 0) reportPreReadyDrop(droppedNow);
        return;
      }
      const text = toBuffer(data).toString('utf8');
      if (isReadyTextFrame(text)) {
        if (readyFrameCapability !== 'supported') readyFrameCapability = 'supported';
        clearReadyTimer();
        proceed();
      }
    });
    socket.on('error', (error) => fail(classifyPsbError(error)));
    socket.on('unexpected-response', (_request, response) => {
      if (settled) {
        response.resume();
        return;
      }
      const status = response.statusCode;
      let body = '';
      let responseSettled = false;
      const finish = (): void => {
        if (settled || responseSettled) return;
        responseSettled = true;
        response.resume();
        fail(withUpgradeDetail(classifyPsbHandshakeStatus(status, body), body));
      };
      upgradeTimer = setTimeout(finish, PSB_TUNNEL_UPGRADE_BODY_TIMEOUT_MS);
      upgradeTimer.unref?.();
      response.on('data', (chunk: Buffer | string) => {
        if (body.length < PSB_TUNNEL_UPGRADE_BODY_LIMIT) body += chunk.toString();
      });
      response.on('end', finish);
      response.on('error', finish);
    });
    socket.on('close', (code, reason) => fail(classifyPsbClose(code, reason)));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export function classifyPsbHandshakeStatus(
  statusCode: number | undefined,
  body?: string,
): PsbTunnelError {
  switch (statusCode) {
    case 400: {
      const normalized = (body ?? '').trim();
      if (!normalized || /BAD_REQUEST|mode\s*必须是|unsupported.*mode|invalid.*mode/i.test(normalized)) {
        return new PsbTunnelError(
          'PSB_TUNNEL_MODE_UNSUPPORTED',
          'PSB 服务端版本不支持 codex-exec-server，请升级 PSB 服务端或改用 Pi 引擎',
          null,
        );
      }
      return new PsbTunnelError('PSB_TUNNEL_UNREACHABLE', 'handshake failed (400)');
    }
    case 401:
    case 403:
      return new PsbTunnelError(
        'PSB_TUNNEL_AUTH',
        `authentication rejected (${statusCode})`,
        {
          code: 'AUTH_INVALID',
          messageKey: 'remoteWorkspace.error.auth',
          message: null,
        },
      );
    case 404:
      return new PsbTunnelError(
        'PSB_SESSION_NOT_FOUND',
        'session is not visible to this account',
        { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.admin.staleMissingTitle', message: null },
      );
    case 409:
      return new PsbTunnelError(
        'PSB_SESSION_NOT_READY',
        'session or workspace is not ready for a tunnel',
        {
          code: 'PSB_STREAM_NOT_READY',
          messageKey: 'remoteWorkspace.error.unknown',
          message: null,
        },
      );
    case 429:
      return new PsbTunnelError('PSB_RATE_LIMITED', 'too many tunnel attempts', null);
    default:
      return new PsbTunnelError(
        'PSB_TUNNEL_UNREACHABLE',
        `handshake failed (${statusCode ?? 0})`,
      );
  }
}

export function classifyPsbClose(code: number, reason: Buffer): PsbTunnelError {
  if (code === 4003) {
    const detail = reason.length > 0 ? `: ${reason.toString('utf8')}` : '';
    return new PsbTunnelError('PSB_TUNNEL_AUTH', `authentication rejected${detail}`, {
      code: 'AUTH_INVALID',
      messageKey: 'remoteWorkspace.error.auth',
      message: null,
    });
  }
  if (code === 4004) {
    const parsed = parseNotReadyReason(reason);
    if (parsed !== null) {
      const cause = typeof parsed.cause === 'string' ? parsed.cause : '';
      if (cause === 'SESSION_STOPPED') {
        return new PsbTunnelError('PSB_SESSION_STOPPED', 'session runtime stopped', {
          code: 'PSB_SESSION_STOPPED',
          messageKey: 'remoteWorkspace.session.streamIdle',
          message: null,
        });
      }
      if (cause === 'CLIENT_OFFLINE') {
        return new PsbTunnelError('PSB_CLIENT_OFFLINE', 'remote client is offline', {
          code: 'CLIENT_OFFLINE',
          messageKey: 'remoteWorkspace.error.clientOffline',
          message: null,
        });
      }
      const pieces = [
        cause || (typeof parsed.reasonCode === 'string' ? parsed.reasonCode : ''),
        typeof parsed.waitMs === 'number' ? `waitMs=${parsed.waitMs}` : '',
        typeof parsed.bufferedBytes === 'number' ? `buffered=${parsed.bufferedBytes}` : '',
        typeof parsed.limitBytes === 'number' ? `limit=${parsed.limitBytes}` : '',
      ].filter((piece) => piece !== '');
      return new PsbTunnelError(
        'PSB_SESSION_NOT_READY',
        `tunnel not ready${pieces.length > 0 ? `: ${pieces.join(' ')}` : ''}`,
        {
          code: 'PSB_STREAM_NOT_READY',
          messageKey: 'remoteWorkspace.error.unknown',
          message: null,
        },
      );
    }
    const detail = reason.length > 0 ? `: ${reason.toString('utf8')}` : '';
    return new PsbTunnelError(
      'PSB_SESSION_NOT_READY',
      `session runtime is not ready${detail}`,
      {
        code: 'PSB_STREAM_NOT_READY',
        messageKey: 'remoteWorkspace.error.unknown',
        message: null,
      },
    );
  }
  const signal = reason.toString('utf8').trim();
  const detail = signal ? `: ${signal}` : '';
  if (
    code === 1011
    && (signal.includes('[PSB_AT_MODE_NOT_WIRED]') || signal.includes('[PSB_AT_CODEX_EXEC_SERVER_UNSUPPORTED]'))
  ) {
    return new PsbTunnelError(
      'PSB_TUNNEL_MODE_UNSUPPORTED',
      `PSB 远端节点或 Codex 版本不支持 codex-exec-server，请升级远端客户端或改用 Pi 引擎${detail}`,
      null,
      { code: 1011, signal },
    );
  }
  return new PsbTunnelError('PSB_TUNNEL_UNREACHABLE', `tunnel closed (${code})${detail}`, null,
    code === 1011 ? { code, signal } : undefined);
}

function classifyPsbError(error: Error): PsbTunnelError {
  if (error instanceof PsbTunnelError) return error;
  const match = /^\[(PSB_[A-Z_]+)\]\s?(.*)$/.exec(error.message);
  if (match) {
    const code = match[1] as PsbTunnelErrorCode;
    return new PsbTunnelError(code, match[2] ?? '');
  }
  return new PsbTunnelError('PSB_TUNNEL_UNREACHABLE', error.message);
}
