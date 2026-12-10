import { randomUUID } from 'node:crypto';

import WebSocket, { type RawData } from 'ws';

import type {
  PsbRemoteFailure,
  PsbSessionStreamStatus,
  PsbStreamCloseDetail,
  PsbStreamEvent,
} from '../../shared/psb-remote-workspace.js';
import {
  PSB_STREAM_CURSOR_TEXT_FRAME_TYPE,
  parsePsbSessionStreamStatus,
  parsePsbStreamCloseReason,
  parsePsbStreamCursorTextFrame,
  readPsbFailureFieldsFromText,
} from '../../shared/psb-remote-workspace.js';
import { PsbClientError, psbMessageKeyForErrorCode, psbStreamPath } from './psbClient.js';
import { assertPsbIdentifier, psbWebSocketUrl } from './psbEndpoint.js';
import { toArrayBuffer, toBuffer } from './wsFrames.js';

const UPGRADE_BODY_LIMIT_BYTES = 8 * 1024;

const UPGRADE_BODY_TIMEOUT_MS = 1_500;

export const PSB_STREAM_MAX_BINARY_FRAME_BYTES = 16 * 1024 * 1024;

interface StreamLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

type PsbStreamSocket = {
  readyState: number;
  binaryType?: string;
  send(data: string, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate?: () => void;
  on(event: 'open', callback: () => void): unknown;
  on(event: 'message', callback: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: 'close', callback: (code: number, reason: Buffer) => void): unknown;
  on(event: 'error', callback: (error: Error) => void): unknown;
  on(
    event: 'unexpected-response',
    callback: (_request: unknown, response: PsbStreamUpgradeResponse) => void,
  ): unknown;
};

interface PsbStreamUpgradeResponse {
  statusCode?: number;
  on(event: 'data', callback: (chunk: unknown) => void): unknown;
  on(event: 'end', callback: () => void): unknown;
  on(event: 'error', callback: (error: Error) => void): unknown;
  resume(): void;
}

type PsbStreamSocketConstructor = new (
  url: string,
  options: { headers: Record<string, string>; agent?: unknown },
) => PsbStreamSocket;

export interface PsbStreamViewerDeps {
  getToken(): Promise<{ ok: true; token: string } | { ok: false; reasonKey: string }>;
  fetchStatus(sessionId: string): Promise<PsbSessionStreamStatus>;
  createHttpAgent(url: string): Promise<unknown>;
  emit(event: PsbStreamEvent): void;
  logger: StreamLogger;
  WebSocketCtor?: PsbStreamSocketConstructor;
  createSubscriberId?: () => string;
}

export interface PsbStreamViewer {
  start(sessionId: string): Promise<PsbSessionStreamStatus>;
  stop(sessionId: string): Promise<void>;
  sendInput(sessionId: string, event: Record<string, unknown>): Promise<void>;
  dispose(): void;
}

export function createPsbStreamSubscriberId(): string {
  return randomUUID();
}

export function buildPsbStreamUrl(sessionId: string, subscriberId: string): string {
  assertPsbIdentifier(sessionId);
  const url = new URL(psbWebSocketUrl(psbStreamPath(sessionId)));
  const params = new URLSearchParams();
  params.set('subscriberId', subscriberId);
  url.search = params.toString();
  url.hash = '';
  return url.toString();
}

export interface PsbStreamCloseContext {
  readonly receivedBinaryFrames?: number;
  readonly hasStructuredReason?: boolean;
}

export function psbStreamClosedReason(code: number, context: PsbStreamCloseContext = {}): string {
  switch (code) {
    case 1000:
      return 'closed';
    case 4001:
      return 'session-ended';
    case 4002:
      return 'client-offline';
    case 4003:
      return 'replaced';
    case 4004: {
      if (context.hasStructuredReason === true) return 'not-ready';
      return (context.receivedBinaryFrames ?? 0) > 0 ? 'slow-subscriber' : 'not-ready';
    }
    case 4005:
      return 'no-stream';
    case 4006:
      return 'socket-unwritable';
    case 4008:
      return 'heartbeat-timeout';
    case 4010:
      return 'channel-lost';
    case 4409:
      return 'quota';
    case 4404:
      return 'session-not-found';
    case 4413:
      return 'control-conflict';
    case 4412:
      return 'control-lost';
    default:
      return `ws-${code}`;
  }
}

export interface PsbStreamCloseClassification {
  readonly reason: string;
  readonly detail: PsbStreamCloseDetail;
}

export function classifyStreamClose(input: {
  readonly code: number;
  readonly reason: string;
  readonly receivedBinaryFrames: number;
}): PsbStreamCloseClassification {
  const structured = parsePsbStreamCloseReason(input.reason);
  const rawReason = input.reason.trim();
  return {
    reason: psbStreamClosedReason(input.code, {
      receivedBinaryFrames: input.receivedBinaryFrames,
      hasStructuredReason: structured !== null,
    }),
    detail: {
      reasonCode: structured?.reasonCode ?? null,
      desktopSession: structured?.desktopSession ?? null,
      messageZh: structured !== null ? structured.messageZh : rawReason || null,
    },
  };
}

export function classifyStreamHandshakeStatus(status: number | undefined): PsbRemoteFailure {
  switch (status) {
    case 401:
      return { code: 'AUTH_REQUIRED', messageKey: 'remoteWorkspace.error.auth', message: null };
    case 403:
      return { code: 'FORBIDDEN', messageKey: 'remoteWorkspace.admin.staleMissingTitle', message: null };
    case 404:
      return { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.admin.staleMissingTitle', message: null };
    case 409:
      return {
        code: 'PSB_STREAM_NOT_READY',
        messageKey: 'remoteWorkspace.error.unknown',
        message: null,
      };
    case 429:
      return {
        code: 'PSB_STREAM_RATE_LIMITED',
        messageKey: 'remoteWorkspace.error.unknown',
        message: null,
      };
    default:
      return {
        code: 'PSB_STREAM_UNREACHABLE',
        messageKey: 'remoteWorkspace.error.unreachable',
        message: null,
      };
  }
}

export function classifyStreamHandshakeClose(code: number, reason: string): PsbRemoteFailure {
  const structured = parsePsbStreamCloseReason(reason);
  const detail = structured === null ? (reason.length > 0 ? reason : null) : structured.messageZh;
  if (code === 4003) {
    return { code: 'AUTH_REQUIRED', messageKey: 'remoteWorkspace.error.auth', message: detail };
  }
  if (code === 4004) {
    return {
      code: 'PSB_STREAM_NOT_READY',
      messageKey: 'remoteWorkspace.error.unknown',
      message: detail,
    };
  }
  if (code === 4409) {
    return {
      code: 'PSB_STREAM_NOT_READY',
      messageKey: 'remoteWorkspace.error.unknown',
      message: detail,
    };
  }
  if (code === 4404) {
    return {
      code: 'NOT_FOUND',
      messageKey: 'remoteWorkspace.admin.staleMissingTitle',
      message: detail,
    };
  }
  if (code === 4413 || code === 4412) {
    return {
      code: 'PSB_STREAM_NOT_READY',
      messageKey: 'remoteWorkspace.error.unknown',
      message: detail,
    };
  }
  return {
    code: 'PSB_STREAM_UNREACHABLE',
    messageKey: 'remoteWorkspace.error.unreachable',
    message: detail ?? `stream closed before open (${code})`,
  };
}

export function createPsbStreamViewer(deps: PsbStreamViewerDeps): PsbStreamViewer {
  const Ctor = deps.WebSocketCtor ?? (WebSocket as unknown as PsbStreamSocketConstructor);
  const subscriberId = (deps.createSubscriberId ?? createPsbStreamSubscriberId)();
  const active = new Map<string, PsbStreamSocket>();
  const statusById = new Map<string, PsbSessionStreamStatus>();
  const lastCursorSerial = new Map<string, number>();
  const starting = new Map<string, Promise<PsbSessionStreamStatus>>();
  const generations = new Map<string, number>();
  type StreamCloseIntent = 'superseded' | 'client-stopped' | 'dispose' | 'handshake-failed';
  const closeIntents = new WeakMap<PsbStreamSocket, StreamCloseIntent>();
  let disposed = false;

  function bumpGeneration(sessionId: string): number {
    const next = (generations.get(sessionId) ?? 0) + 1;
    generations.set(sessionId, next);
    return next;
  }

  function forget(sessionId: string): void {
    active.delete(sessionId);
    statusById.delete(sessionId);
  }

  function emitIntentionalClose(sessionId: string, reason: StreamCloseIntent): void {
    if (reason !== 'superseded' && reason !== 'client-stopped') return;
    deps.emit({
      type: 'closed',
      sessionId,
      reason,
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    });
  }

  function closeSocket(
    sessionId: string,
    socket: PsbStreamSocket,
    intent: StreamCloseIntent,
  ): void {
    if (!closeIntents.has(socket)) {
      closeIntents.set(socket, intent);
      emitIntentionalClose(sessionId, intent);
    }
    try {
      if (socket.terminate) socket.terminate();
      else socket.close(1000, 'client stop');
    } catch {
    }
  }

  function emitStatus(sessionId: string, patch: Partial<PsbSessionStreamStatus>): void {
    const next: PsbSessionStreamStatus = {
      ...(statusById.get(sessionId) ?? parsePsbSessionStreamStatus(null)),
      ...patch,
    };
    statusById.set(sessionId, next);
    deps.emit({ type: 'status', sessionId, status: next });
  }

  async function startInternal(sessionId: string): Promise<PsbSessionStreamStatus> {
    const myGeneration = bumpGeneration(sessionId);
    lastCursorSerial.delete(sessionId);
    const previous = active.get(sessionId) ?? null;

    const status = await deps.fetchStatus(sessionId);
    if (!status.capability) {
      throw psbStreamFailure({
        code: 'PSB_STREAM_UNSUPPORTED',
        messageKey: 'remoteWorkspace.session.streamUnsupported',
        message: status.lastErrorZh,
      });
    }

    const auth = await deps.getToken();
    if (!auth.ok) {
      throw psbStreamFailure({ code: 'AUTH_REQUIRED', messageKey: auth.reasonKey, message: null });
    }

    const url = buildPsbStreamUrl(sessionId, subscriberId);
    const agent = await deps.createHttpAgent(url);
    const socket = new Ctor(url, {
      headers: { authorization: `Bearer ${auth.token}` },
      ...(agent === undefined ? {} : { agent }),
    });
    socket.binaryType = 'nodebuffer';

    let handshakeSettled = false;
    let closedHandled = false;
    let streamErrorEmitted = false;
    let receivedBinaryFrames = 0;
    let oversizedFrameReported = false;

    try {
      await new Promise<void>((resolve, reject) => {
        const failHandshake = (failure: PsbRemoteFailure): void => {
          if (handshakeSettled) return;
          handshakeSettled = true;
          closeIntents.set(socket, 'handshake-failed');
          try {
            socket.terminate?.();
          } catch {
          }
          reject(psbStreamFailure(failure));
        };
        socket.on('open', () => {
          if (handshakeSettled) return;
          handshakeSettled = true;
          resolve();
        });
        socket.on('error', (error) => {
          deps.logger.warn('psb stream socket error', { sessionId, detail: error.message });
          if (handshakeSettled && !closeIntents.has(socket)) {
            if (!streamErrorEmitted) {
              streamErrorEmitted = true;
              deps.emit({
                type: 'error',
                sessionId,
                failure: {
                  code: 'PSB_STREAM_UNREACHABLE',
                  messageKey: 'remoteWorkspace.error.unreachable',
                  message: error.message,
                },
              });
            }
            return;
          }
          failHandshake({
            code: 'PSB_STREAM_UNREACHABLE',
            messageKey: 'remoteWorkspace.error.unreachable',
            message: error.message,
          });
        });
        socket.on('unexpected-response', (_request, response) => {
          void resolveUpgradeFailure(response).then(failHandshake, (error: unknown) => {
            failHandshake({
              code: 'PSB_STREAM_UNREACHABLE',
              messageKey: 'remoteWorkspace.error.unreachable',
              message: error instanceof Error ? error.message : String(error),
            });
          });
        });
        socket.on('close', (code, reason) => {
          if (!handshakeSettled) {
            failHandshake(classifyStreamHandshakeClose(code, reason.toString('utf8')));
            return;
          }
          if (closedHandled) return;
          closedHandled = true;
          if (active.get(sessionId) === socket) forget(sessionId);
          if (closeIntents.has(socket)) return;
          const classification = classifyStreamClose({
            code,
            reason: reason.toString('utf8'),
            receivedBinaryFrames,
          });
          deps.emit({
            type: 'closed',
            sessionId,
            reason: classification.reason,
            detail: classification.detail,
          });
        });
        socket.on('message', (data, isBinary) => {
          if (isBinary === false) {
            handleTextMessage(sessionId, socket, data);
            return;
          }
          const buffer = toBuffer(data);
          if (buffer.byteLength === 0) return;
          receivedBinaryFrames += 1;
          if (buffer.byteLength > PSB_STREAM_MAX_BINARY_FRAME_BYTES) {
            if (!oversizedFrameReported) {
              oversizedFrameReported = true;
              deps.logger.warn('psb stream dropped an oversized binary frame', {
                sessionId,
                bytes: buffer.byteLength,
                limit: PSB_STREAM_MAX_BINARY_FRAME_BYTES,
              });
            }
            return;
          }
          deps.emit({ type: 'frame', sessionId, payload: toArrayBuffer(buffer) });
        });
      });
    } catch (error) {
      closeSocket(sessionId, socket, 'handshake-failed');
      throw error;
    }

    if (disposed || generations.get(sessionId) !== myGeneration) {
      closeSocket(sessionId, socket, 'dispose');
      return statusById.get(sessionId) ?? { ...status, active: false };
    }

    active.set(sessionId, socket);
    if (previous && previous !== socket) {
      closeSocket(sessionId, previous, 'superseded');
    }
    emitStatus(sessionId, status);
    return statusById.get(sessionId) ?? status;
  }

  function handleTextMessage(sessionId: string, socket: PsbStreamSocket, data: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(toBuffer(data).toString('utf8'));
    } catch {
      deps.logger.debug('psb stream ignored a non-JSON text message', { sessionId });
      return;
    }
    if (active.get(sessionId) !== socket) return;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    if (record['type'] === PSB_STREAM_CURSOR_TEXT_FRAME_TYPE) {
      handleCursorTextFrame(sessionId, record);
      return;
    }
    if (record['kind'] !== 'status') {
      deps.logger.debug('psb stream ignored an unknown text message', { sessionId });
      return;
    }
    emitStatus(sessionId, parsePsbSessionStreamStatus(record['status']));
  }

  function handleCursorTextFrame(sessionId: string, record: Record<string, unknown>): void {
    const cursor = parsePsbStreamCursorTextFrame(record);
    if (!cursor) {
      deps.logger.debug('psb stream ignored an invalid cursor text message', { sessionId });
      return;
    }
    if (lastCursorSerial.get(sessionId) === cursor.serial) return;
    lastCursorSerial.set(sessionId, cursor.serial);
    deps.emit({ type: 'cursor', sessionId, cursor });
  }

  async function start(sessionId: string): Promise<PsbSessionStreamStatus> {
    const inFlight = starting.get(sessionId);
    if (inFlight) {
      try {
        await inFlight;
      } catch {
      }
    }
    const task = startInternal(sessionId);
    starting.set(sessionId, task);
    try {
      return await task;
    } finally {
      if (starting.get(sessionId) === task) starting.delete(sessionId);
    }
  }

  return {
    start,
    async stop(sessionId) {
      bumpGeneration(sessionId);
      lastCursorSerial.delete(sessionId);
      const socket = active.get(sessionId);
      forget(sessionId);
      if (!socket) return;
      closeSocket(sessionId, socket, 'client-stopped');
    },
    async sendInput(sessionId, event) {
      const socket = active.get(sessionId);
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        throw psbStreamFailure({
          code: 'PSB_STREAM_NOT_ACTIVE',
          messageKey: 'remoteWorkspace.session.streamIdle',
          message: null,
        });
      }
      socket.send(JSON.stringify({ kind: 'input', event }));
    },
    dispose() {
      disposed = true;
      for (const [sessionId, socket] of active) {
        bumpGeneration(sessionId);
        closeSocket(sessionId, socket, 'dispose');
        forget(sessionId);
      }
      active.clear();
      statusById.clear();
      lastCursorSerial.clear();
    },
  };
}

function psbStreamFailure(failure: PsbRemoteFailure): PsbClientError {
  return new PsbClientError(failure, null);
}

async function resolveUpgradeFailure(
  response: PsbStreamUpgradeResponse,
): Promise<PsbRemoteFailure> {
  const fallback = classifyStreamHandshakeStatus(response.statusCode);
  const text = await readUpgradeBody(response);
  const fields = readPsbFailureFieldsFromText(text);
  if (!fields) return fallback;
  return {
    code: fields.code ?? fallback.code,
    messageKey: fields.code ? psbMessageKeyForErrorCode(fields.code) : fallback.messageKey,
    message: fields.message.length > 0 ? fields.message : fallback.message,
  };
}

function readUpgradeBody(response: PsbStreamUpgradeResponse): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    let settled = false;
    const timer = setTimeout(finish, UPGRADE_BODY_TIMEOUT_MS);
    timer.unref?.();
    function finish(): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(text);
    }
    response.on('data', (chunk) => {
      if (settled) return;
      const buffer = toBuffer(chunk as RawData);
      const remaining = UPGRADE_BODY_LIMIT_BYTES - text.length;
      if (buffer.byteLength >= remaining) {
        text += buffer.subarray(0, remaining).toString('utf8');
        finish();
        return;
      }
      text += buffer.toString('utf8');
    });
    response.on('end', finish);
    response.on('error', finish);
    response.resume();
  });
}


