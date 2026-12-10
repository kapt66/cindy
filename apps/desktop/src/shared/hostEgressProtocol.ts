export const HOST_EGRESS_PROTOCOL_VERSION = 1 as const;

export const HOST_EGRESS_TUNNEL_MODE = 'host-egress' as const;

export const HOST_EGRESS_RESPONSES_PATH = '/responses' as const;

export const HOST_EGRESS_MAX_LINE_BYTES = 48 * 1024 * 1024;

export interface HostEgressLimits {
  maxConcurrent: number;
  requestBytes: number;
  responseBytes: number;
  windowBytes: number;
  requestTimeoutMs: number;
  idleTimeoutMs: number;
  heartbeatMs: number;
}

export const DEFAULT_HOST_EGRESS_LIMITS: Readonly<HostEgressLimits> = Object.freeze({
  maxConcurrent: 2,
  requestBytes: 32 * 1024 * 1024,
  responseBytes: 64 * 1024 * 1024,
  windowBytes: 1024 * 1024,
  requestTimeoutMs: 10 * 60_000,
  idleTimeoutMs: 2 * 60_000,
  heartbeatMs: 20_000,
});

export interface HostEgressReadyFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'ready';
  handle: string;
  port: number;
  pathPrefix: string;
  limits?: Partial<HostEgressLimits>;
}

export interface HostEgressRequestFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'req';
  id: string;
  handle: string;
  method: 'POST';
  path: typeof HOST_EGRESS_RESPONSES_PATH;
  headers: Record<string, string>;
  bodyB64: string;
  model?: string;
}

export interface HostEgressResponseHeadFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'head';
  id: string;
  status: number;
  headers?: Record<string, string>;
  window?: number;
}

export interface HostEgressResponseChunkFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'chunk';
  id: string;
  b64: string;
}

export interface HostEgressResponseEndFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'end';
  id: string;
}

export interface HostEgressCancelFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'cancel';
  id: string;
  reason?: string;
}

export interface HostEgressAckFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'ack';
  id: string;
  bytes: number;
}

export interface HostEgressPingFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'ping' | 'pong';
}

export interface HostEgressErrorFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'err';
  id: string;
  code: string;
  message: string;
}

export type HostEgressInboundFrame =
  | HostEgressReadyFrame
  | HostEgressRequestFrame
  | HostEgressCancelFrame
  | HostEgressAckFrame
  | HostEgressPingFrame
  | HostEgressErrorFrame;

export interface HostEgressOpenFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'open';
  handle: string;
  limits?: Partial<HostEgressLimits>;
}

export function hostEgressBaseUrl(port: number, pathPrefix: string): string {
  return `http://127.0.0.1:${port}${pathPrefix}`;
}

export type HostEgressParseResult =
  | { ok: true; frame: HostEgressInboundFrame }
  | { ok: false; reason: string };

export function parseHostEgressFrame(line: string): HostEgressParseResult {
  if (line.length > HOST_EGRESS_MAX_LINE_BYTES) {
    return { ok: false, reason: 'host-egress frame exceeds the line limit' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { ok: false, reason: 'host-egress frame is not valid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'host-egress frame is not a JSON object' };
  }
  const frame = parsed as Record<string, unknown>;
  if (frame.v !== HOST_EGRESS_PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported host-egress protocol version' };
  }
  const type = frame.t;
  if (typeof type !== 'string' || !type) {
    return { ok: false, reason: 'host-egress frame is missing its type' };
  }
  return { ok: true, frame: frame as unknown as HostEgressInboundFrame };
}
