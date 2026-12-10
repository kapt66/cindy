import { randomBytes } from 'node:crypto';
import { CHATGPT_MODEL_PREFIX } from '@cindy/model-providers';

import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import {
  DEFAULT_HOST_EGRESS_LIMITS,
  HOST_EGRESS_MAX_LINE_BYTES,
  HOST_EGRESS_PROTOCOL_VERSION,
  HOST_EGRESS_RESPONSES_PATH,
  hostEgressBaseUrl,
  parseHostEgressFrame,
  type HostEgressInboundFrame,
  type HostEgressLimits,
} from '../../shared/hostEgressProtocol.js';

export interface HostEgressCredential {
  accessToken: string;
  accountId: string | null;
  canDispatch(): boolean;
}

export interface HostEgressUpstreamAuthFailure {
  status: number;
  body: string;
  failedAccessToken: string;
}

export interface HostEgressAuditEvent {
  remoteHostId: string;
  sessionId: string;
  providerId: string;
  model: string;
  status: number;
  requestBytes: number;
  responseBytes: number;
  durationMs: number;
  cancelled: boolean;
}

export interface RemoteCodexEgressLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface RemoteCodexEgressRoute {
  remoteHostId: string;
  sessionId: string;
  providerId: string;
  model: string;
  upstream: string;
  credentialRevision?: number;
}

export interface RemoteCodexEgressDeps {
  openStream(signal?: AbortSignal): Promise<ExecStreamHandle>;
  readCredential(): Promise<HostEgressCredential>;
  fetchImpl: typeof fetch;
  onUpstreamAuthFailure?(failure: HostEgressUpstreamAuthFailure): Promise<void> | void;
  isDispatchAllowed(): boolean;
  onAudit?(event: HostEgressAuditEvent): void;
  logger: RemoteCodexEgressLogger;
  handle?: string;
  limits?: Partial<HostEgressLimits>;
  readyTimeoutMs?: number;
}

export interface RemoteCodexEgress {
  start(): Promise<{ endpoint: string }>;
  close(reason?: string): void;
  onClose(handler: (reason: string) => void): () => void;
  readonly lastActivityAt: number;
  readonly closed: boolean;
}

interface PendingRequest {
  id: string;
  controller: AbortController;
  headSent: boolean;
  ended: boolean;
  sentBytes: number;
  unackedBytes: number;
  windowBytes: number;
  bodyBytes: number;
  startedAt: number;
  status: number;
  waitingForAck: (() => void) | null;
  timers: NodeJS.Timeout[];
}

const RESPONSE_CHUNK_BYTES = 256 * 1024;
const PASSED_RESPONSE_HEADERS = new Set([
  'content-type',
  'cache-control',
  'retry-after',
  'x-request-id',
  'openai-processing-ms',
]);
const FORWARDED_REQUEST_HEADERS = new Set(['content-type', 'accept', 'session_id', 'openai-beta']);
const HOST_HANDLE_PATTERN = /^[0-9a-f]{16,64}$/;
const FIRST_BYTE_TIMEOUT_MS = 120_000;
const PEER_SILENCE_TIMEOUT_MS = 90_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byteLengthBase64(b64: string): number {
  if (!b64) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function assertEgressUpstream(upstream: string): string {
  let url: URL;
  try {
    url = new URL(upstream);
  } catch {
    throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UPSTREAM] invalid upstream URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UPSTREAM] upstream must be HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UPSTREAM] upstream must not carry userinfo');
  }
  const hostname = url.hostname.replace(/\.+$/, '').toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname === '::1' ||
    /^127\./.test(hostname)
  ) {
    throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UPSTREAM] upstream must not be loopback');
  }
  return `${upstream.replace(/\/+$/, '')}${HOST_EGRESS_RESPONSES_PATH}`;
}

function sanitizeResponseHeaders(raw: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!isRecord(raw)) return headers;
  for (const [name, value] of Object.entries(raw)) {
    const lower = name.toLowerCase();
    if (!PASSED_RESPONSE_HEADERS.has(lower) && !lower.startsWith('x-ratelimit-') && !lower.startsWith('openai-')) {
      continue;
    }
    if (typeof value !== 'string' || value.length > 1024) continue;
    headers[lower] = value;
  }
  return headers;
}

export function createRemoteCodexEgress(
  route: RemoteCodexEgressRoute,
  deps: RemoteCodexEgressDeps,
): RemoteCodexEgress {
  const upstreamUrl = assertEgressUpstream(route.upstream);
  const limits: HostEgressLimits = {
    ...DEFAULT_HOST_EGRESS_LIMITS,
    ...(deps.limits ?? {}),
  };
  const handle = deps.handle ?? randomBytes(16).toString('hex');
  if (!HOST_HANDLE_PATTERN.test(handle)) throw new Error('invalid host-egress handle');

  const openController = new AbortController();
  let stream: ExecStreamHandle | null = null;
  let closed = false;
  let closeReason = '';
  const closeHandlers = new Set<(reason: string) => void>();
  let ready = false;
  let port = 0;
  let pathPrefix = '';
  let lastActivityAt = Date.now();
  let lineBuffer = '';
  let pingTimer: NodeJS.Timeout | undefined;
  let silenceTimer: NodeJS.Timeout | undefined;
  const pending = new Map<string, PendingRequest>();
  let startPromise: Promise<{ endpoint: string }> | null = null;
  let rejectStart: ((error: Error) => void) | null = null;

  const logger = deps.logger;

  const touch = (): void => {
    lastActivityAt = Date.now();
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      close('host-egress peer went silent');
    }, PEER_SILENCE_TIMEOUT_MS);
    silenceTimer.unref?.();
  };

  const send = (frame: Record<string, unknown>): void => {
    if (closed || !stream) return;
    try {
      stream.write(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      logger.warn('host-egress write failed', { message: (error as Error).message });
      close('host-egress write failed');
    }
  };

  const finishRequest = (entry: PendingRequest, cancelled: boolean): void => {
    if (entry.ended) return;
    entry.ended = true;
    pending.delete(entry.id);
    for (const timer of entry.timers) clearTimeout(timer);
    entry.timers.length = 0;
    entry.waitingForAck?.();
    entry.waitingForAck = null;
    try {
      deps.onAudit?.({
        remoteHostId: route.remoteHostId,
        sessionId: route.sessionId,
        providerId: route.providerId,
        model: route.model,
        status: entry.status,
        requestBytes: entry.bodyBytes,
        responseBytes: entry.sentBytes,
        durationMs: Date.now() - entry.startedAt,
        cancelled,
      });
    } catch {
    }
  };

  const abortUpstream = (entry: PendingRequest, reason: string): void => {
    if (!entry.controller.signal.aborted) entry.controller.abort(new Error(reason));
  };

  const abortRequest = (entry: PendingRequest, reason: string): void => {
    if (entry.ended) return;
    if (!entry.status) entry.status = 499;
    finishRequest(entry, true);
    abortUpstream(entry, reason);
  };

  const mekaNotifyClose = (handler: (reason: string) => void): void => {
    try {
      handler(closeReason);
    } catch {
    }
  };

  const close = (reason: string): void => {
    if (closed) return;
    closed = true;
    closeReason = reason;
    openController.abort(new Error(reason));
    const handlers = [...closeHandlers];
    closeHandlers.clear();
    ready = false;
    if (stream) {
      try {
        stream.write(`${JSON.stringify({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'close' })}\n`);
      } catch {
      }
    }
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = undefined;
    if (silenceTimer) clearTimeout(silenceTimer);
    silenceTimer = undefined;
    for (const entry of [...pending.values()]) abortRequest(entry, reason);
    try {
      stream?.kill();
    } catch {
    }
    stream = null;
    rejectStart?.(new Error(`[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] ${reason}`));
    rejectStart = null;
    logger.info('host-egress closed', {
      remoteHostId: route.remoteHostId,
      sessionId: route.sessionId,
      reason,
    });
    for (const handler of handlers) mekaNotifyClose(handler);
  };

  const sendTerminalFailure = (
    entry: PendingRequest,
    status: number,
    code: string,
    message: string,
    abortReason?: string,
  ): void => {
    if (entry.ended) return;
    entry.status = status;
    const headWasSent = entry.headSent;
    if (headWasSent) {
      send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'cancel', id: entry.id, reason: message });
    } else {
      entry.headSent = true;
      send({
        v: HOST_EGRESS_PROTOCOL_VERSION,
        t: 'head',
        id: entry.id,
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        window: limits.windowBytes,
      });
      send({
        v: HOST_EGRESS_PROTOCOL_VERSION,
        t: 'chunk',
        id: entry.id,
        b64: Buffer.from(JSON.stringify({ error: { code, message } }), 'utf8').toString('base64'),
      });
    }
    send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id: entry.id });
    finishRequest(entry, headWasSent || abortReason !== undefined);
    if (abortReason !== undefined) abortUpstream(entry, abortReason);
  };

  const waitForWindow = async (entry: PendingRequest): Promise<void> => {
    if (entry.ended) throw new Error('request ended');
    if (entry.unackedBytes < entry.windowBytes) return;
    await new Promise<void>((resolve) => {
      entry.waitingForAck = resolve;
    });
    if (entry.ended) throw new Error('request ended');
  };

  const handleRequest = (frame: HostEgressInboundFrame): void => {
    const raw = frame as unknown as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id : '';
    const frameHandle = typeof raw.handle === 'string' ? raw.handle : '';
    const headers = isRecord(raw.headers) ? raw.headers : {};
    const bodyB64 = typeof raw.bodyB64 === 'string' ? raw.bodyB64 : '';
    const model = typeof raw.model === 'string' ? raw.model : '';
    const bodyBytes = byteLengthBase64(bodyB64);
    if (!id || id.length > 64) return;
    if (frameHandle !== handle) {
      logger.warn('host-egress request has a mismatched handle', { id });
      close('host-egress handle mismatch');
      return;
    }
    if (raw.method !== 'POST' || raw.path !== HOST_EGRESS_RESPONSES_PATH) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 404, 'HOST_EGRESS_PATH', 'only POST /responses is allowed');
      return;
    }
    if (bodyBytes > limits.requestBytes) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 413, 'HOST_EGRESS_TOO_LARGE', 'request body exceeds the limit');
      return;
    }
    if (pending.size >= limits.maxConcurrent) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 429, 'HOST_EGRESS_BUSY', 'too many concurrent egress requests');
      return;
    }
    let body: string;
    try {
      body = Buffer.from(bodyB64, 'base64').toString('utf8');
    } catch {
      const entry = createPlaceholder(id);
      sendTerminalFailure(entry, 400, 'HOST_EGRESS_BODY', 'request body is not valid base64');
      return;
    }
    let parsedBody: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(body);
      if (isRecord(parsed)) parsedBody = parsed;
    } catch {
    }
    if (model && model !== route.model) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 403, 'HOST_EGRESS_MODEL', 'model is not allowed on this route');
      return;
    }
    if (parsedBody && typeof parsedBody.model === 'string' && parsedBody.model !== route.model) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 403, 'HOST_EGRESS_MODEL', 'model is not allowed on this route');
      return;
    }
    if (parsedBody && typeof parsedBody.model === 'string' && parsedBody.model.startsWith(CHATGPT_MODEL_PREFIX)) {
      body = JSON.stringify({ ...parsedBody, model: parsedBody.model.slice(CHATGPT_MODEL_PREFIX.length) });
    }
    void dispatch(id, headers, body, bodyBytes);
  };

  function createPlaceholder(id: string): PendingRequest {
    return {
      id,
      controller: new AbortController(),
      headSent: false,
      ended: false,
      sentBytes: 0,
      unackedBytes: 0,
      windowBytes: limits.windowBytes,
      bodyBytes: 0,
      startedAt: Date.now(),
      status: 0,
      waitingForAck: null,
      timers: [],
    };
  }

  const dispatch = async (
    id: string,
    rawHeaders: Record<string, unknown>,
    body: string,
    bodyBytes: number,
  ): Promise<void> => {
    if (closed) return;
    if (!deps.isDispatchAllowed()) {
      const entry = createPlaceholder(id);
      entry.bodyBytes = bodyBytes;
      sendTerminalFailure(entry, 401, 'HOST_EGRESS_OWNER_CHANGED', 'the signed-in owner changed');
      close('owner/session boundary changed');
      return;
    }
    const entry = createPlaceholder(id);
    entry.bodyBytes = bodyBytes;
    pending.set(id, entry);
    const firstByteTimer = setTimeout(() => {
      if (!entry.headSent && !entry.ended) {
        sendTerminalFailure(
          entry, 504, 'HOST_EGRESS_TIMEOUT', 'upstream did not answer in time', 'upstream first-byte timeout',
        );
      }
    }, FIRST_BYTE_TIMEOUT_MS);
    const totalTimer = setTimeout(() => {
      if (!entry.ended) {
        sendTerminalFailure(
          entry, 504, 'HOST_EGRESS_TIMEOUT', 'upstream request timed out', 'upstream request timeout',
        );
      }
    }, limits.requestTimeoutMs);
    firstByteTimer.unref?.();
    totalTimer.unref?.();
    entry.timers.push(firstByteTimer, totalTimer);

    let credential: HostEgressCredential;
    try {
      credential = await deps.readCredential();
      if (!credential.canDispatch() || !deps.isDispatchAllowed()) {
        throw new Error('OpenAI authorization changed while preparing the request');
      }
    } catch (error) {
      logger.warn('host-egress credential unavailable', {
        providerId: route.providerId,
        message: (error as Error).message,
      });
      sendTerminalFailure(entry, 401, 'HOST_EGRESS_CREDENTIAL', 'subscription credential is unavailable');
      return;
    }
    if (entry.ended) return;

    const headers: Record<string, string> = {
      authorization: `Bearer ${credential.accessToken}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'openai-beta': 'responses=experimental',
      originator: 'codex_cli_rs',
      'user-agent': 'codex_cli_rs/0.0.0 (cindy host egress)',
      session_id: route.sessionId,
    };
    if (credential.accountId) headers['chatgpt-account-id'] = credential.accountId;
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = rawHeaders[name];
      if (typeof value === 'string' && value.length <= 1024) headers[name] = value;
    }
    headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await deps.fetchImpl(upstreamUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: entry.controller.signal,
      });
    } catch (error) {
      if (!entry.ended) {
        sendTerminalFailure(
          entry,
          entry.controller.signal.aborted ? 504 : 502,
          'HOST_EGRESS_UPSTREAM',
          entry.controller.signal.aborted ? 'upstream request was aborted' : 'upstream request failed',
        );
      }
      logger.warn('host-egress upstream request failed', {
        providerId: route.providerId,
        message: (error as Error).message,
      });
      return;
    }
    if (entry.ended) {
      try {
        await response.body?.cancel();
      } catch {
      }
      return;
    }
    if (response.status >= 300 && response.status < 400) {
      try {
        await response.body?.cancel();
      } catch {
      }
      sendTerminalFailure(entry, 502, 'HOST_EGRESS_REDIRECT', 'upstream redirects are not allowed');
      return;
    }
    entry.status = response.status;
    const responseHeaders = sanitizeResponseHeaders(
      Object.fromEntries(response.headers.entries()),
    );
    entry.headSent = true;
    send({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'head',
      id,
      status: response.status,
      headers: responseHeaders,
      window: limits.windowBytes,
    });

    if (!response.body) {
      send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id });
      finishRequest(entry, false);
      if (response.status === 401 || response.status === 403) {
        void reportAuthFailure(credential, response.status, '');
      }
      return;
    }

    const reader = response.body.getReader();
    let bodyText = '';
    const captureBody = response.status === 401 || response.status === 403;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (entry.ended) {
          await reader.cancel();
          return;
        }
        if (!deps.isDispatchAllowed()) {
          await reader.cancel();
          send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'cancel', id, reason: 'owner/session boundary changed' });
          send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id });
          finishRequest(entry, true);
          close('owner/session boundary changed');
          return;
        }
        if (!value || value.byteLength === 0) continue;
        const chunk = Buffer.from(value);
        if (entry.sentBytes + chunk.length > limits.responseBytes) {
          await reader.cancel();
          send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'cancel', id, reason: 'response body exceeds the limit' });
          send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id });
          finishRequest(entry, true);
          return;
        }
        for (let offset = 0; offset < chunk.length; offset += RESPONSE_CHUNK_BYTES) {
          await waitForWindow(entry);
          const slice = chunk.subarray(offset, offset + RESPONSE_CHUNK_BYTES);
          entry.sentBytes += slice.length;
          entry.unackedBytes += slice.length;
          if (captureBody && bodyText.length < 8 * 1024) {
            bodyText += slice.toString('utf8');
          }
          send({
            v: HOST_EGRESS_PROTOCOL_VERSION,
            t: 'chunk',
            id,
            b64: slice.toString('base64'),
          });
        }
      }
      if (!entry.ended) {
        send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id });
        finishRequest(entry, false);
      }
      if (response.status === 401 || response.status === 403) {
        void reportAuthFailure(credential, response.status, bodyText);
      }
    } catch (error) {
      if (!entry.ended) {
        send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'cancel', id, reason: 'upstream body failed' });
        send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'end', id });
        finishRequest(entry, true);
      }
      logger.warn('host-egress response stream failed', {
        providerId: route.providerId,
        message: (error as Error).message,
      });
      try {
        await reader.cancel();
      } catch {
      }
    }
  };

  const reportAuthFailure = async (
    credential: HostEgressCredential,
    status: number,
    body: string,
  ): Promise<void> => {
    if (!deps.onUpstreamAuthFailure) return;
    try {
      await deps.onUpstreamAuthFailure({
        status,
        body,
        failedAccessToken: credential.accessToken,
      });
    } catch (error) {
      logger.warn('host-egress auth invalidation failed', {
        message: (error as Error).message,
      });
    }
  };

  const handleFrame = (frame: HostEgressInboundFrame): void => {
    touch();
    const raw = frame as unknown as Record<string, unknown>;
    switch (raw.t) {
      case 'ready': {
        if (ready || closed) return;
        const readyHandle = typeof raw.handle === 'string' ? raw.handle : '';
        const readyPort = typeof raw.port === 'number' ? raw.port : 0;
        const readyPrefix = typeof raw.pathPrefix === 'string' ? raw.pathPrefix : '';
        if (readyHandle !== handle) {
          close('host-egress ready handle mismatch');
          return;
        }
        if (!Number.isInteger(readyPort) || readyPort < 1 || readyPort > 65535) {
          close('host-egress ready port is invalid');
          return;
        }
        if (readyPrefix !== `/${handle}/v1`) {
          close('host-egress ready path prefix is invalid');
          return;
        }
        ready = true;
        port = readyPort;
        pathPrefix = readyPrefix;
        pingTimer = setInterval(() => {
          if (!closed) send({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'ping' });
        }, limits.heartbeatMs);
        pingTimer.unref?.();
        return;
      }
      case 'req':
        handleRequest(frame);
        return;
      case 'ack': {
        const id = typeof raw.id === 'string' ? raw.id : '';
        const bytes = typeof raw.bytes === 'number' ? raw.bytes : 0;
        const entry = pending.get(id);
        if (!entry) return;
        entry.unackedBytes = Math.max(0, entry.unackedBytes - Math.max(0, bytes));
        if (entry.unackedBytes < entry.windowBytes && entry.waitingForAck) {
          const resolve = entry.waitingForAck;
          entry.waitingForAck = null;
          resolve();
        }
        return;
      }
      case 'cancel': {
        const id = typeof raw.id === 'string' ? raw.id : '';
        const entry = pending.get(id);
        if (entry) abortRequest(entry, typeof raw.reason === 'string' ? raw.reason : 'remote cancelled');
        return;
      }
      case 'err': {
        const id = typeof raw.id === 'string' ? raw.id : '';
        const entry = pending.get(id);
        if (entry) finishRequest(entry, true);
        logger.warn('host-egress remote rejected a request', {
          code: raw.code,
          message: raw.message,
        });
        return;
      }
      case 'pong':
      case 'ping':
        return;
      case 'end': {
        return;
      }
      default:
        return;
    }
  };

  const onStreamBytes = (chunk: Buffer): void => {
    if (closed) return;
    lineBuffer += chunk.toString('utf8');
    if (lineBuffer.length > HOST_EGRESS_MAX_LINE_BYTES) {
      close('host-egress frame exceeds the line limit');
      return;
    }
    for (;;) {
      const newline = lineBuffer.indexOf('\n');
      if (newline === -1) break;
      const line = lineBuffer.slice(0, newline).replace(/\r$/, '');
      lineBuffer = lineBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      const parsed = parseHostEgressFrame(line);
      if (!parsed.ok) {
        close(parsed.reason);
        return;
      }
      handleFrame(parsed.frame);
      if (closed) return;
    }
  };

  return {
    get lastActivityAt() {
      return lastActivityAt;
    },
    get closed() {
      return closed;
    },
    start() {
      if (startPromise) return startPromise;
      startPromise = (async () => {
        const opened = await deps.openStream(openController.signal);
        if (closed) {
          try {
            opened.kill();
          } catch {
          }
          throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] egress was closed before it started');
        }
        stream = opened;
        opened.onStdoutBytes(onStreamBytes);
        opened.onError((error) => {
          if (!closed) close(`host-egress stream error: ${error.message}`);
        });
        opened.onClose((info) => {
          if (!closed) {
            const detail = info.signal ?? (info.code !== null ? `code=${info.code}` : 'unknown');
            close(`host-egress tunnel closed (${detail})`);
          }
        });
        touch();
        send({
          v: HOST_EGRESS_PROTOCOL_VERSION,
          t: 'open',
          handle,
          limits: {
            maxConcurrent: limits.maxConcurrent,
            requestBytes: limits.requestBytes,
            responseBytes: limits.responseBytes,
            windowBytes: limits.windowBytes,
            requestTimeoutMs: limits.requestTimeoutMs,
            idleTimeoutMs: limits.idleTimeoutMs,
            heartbeatMs: limits.heartbeatMs,
          },
        });
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            rejectStart = null;
            reject(new Error('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] timed out waiting for the remote egress proxy'));
            close('timed out waiting for the remote egress proxy');
          }, deps.readyTimeoutMs ?? 15_000);
          timer.unref?.();
          const poll = (): void => {
            if (closed) {
              clearTimeout(timer);
              reject(new Error('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] egress tunnel closed before ready'));
              return;
            }
            if (ready) {
              clearTimeout(timer);
              resolve();
              return;
            }
            setTimeout(poll, 5).unref?.();
          };
          rejectStart = (error) => {
            clearTimeout(timer);
            reject(error);
          };
          poll();
        });
        if (!portsStillValid(port)) throw new Error('invalid egress port');
        logger.info('host-egress ready', {
          remoteHostId: route.remoteHostId,
          sessionId: route.sessionId,
          providerId: route.providerId,
          handlePrefix: handle.slice(0, 8),
        });
        return { endpoint: `${hostEgressBaseUrl(port, pathPrefix)}` };
      })();
      return startPromise;
    },
    close(reason = 'host-egress closed') {
      close(reason);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      if (closed) {
        queueMicrotask(() => {
          if (closeHandlers.delete(handler)) mekaNotifyClose(handler);
        });
      }
      return () => { closeHandlers.delete(handler); };
    },
  };
}

function portsStillValid(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}
