/**
 * `host-egress` 隧道帧（v1）——控制端（Cindy Desktop）与远端代理的共同契约。
 *
 * 远端代理只监听 `127.0.0.1`，codex 的 `base_url` 指向
 * `http://127.0.0.1:<port>/<handle>/v1`；真正的 HTTPS 请求由**控制端**用本机订阅
 * OAuth 凭证发出。token / refresh token / 自定义 header 值永不出现在帧里。
 *
 * 线缆：一条已鉴权的 agent-tunnel 字节流上的 NDJSON，一行一帧，UTF-8 JSON 对象。
 * 加性演进基线：**未知 `t` 一律忽略，未知字段一律忽略**；`v` 只接受 1。
 *
 * 握手（远端 → 控制端）：
 *   {"v":1,"t":"ready","handle":"…","port":54321,"pathPrefix":"/<handle>/v1",
 *    "limits":{…}}
 *
 * 请求（远端 → 控制端）：
 *   {"v":1,"t":"req","id":"1","handle":"…","method":"POST","path":"/responses",
 *    "headers":{"content-type":"application/json","accept":"text/event-stream"},
 *    "bodyB64":"…","model":"gpt-5-codex"}
 *
 * 响应（控制端 → 远端）：
 *   {"v":1,"t":"head","id":"1","status":200,"headers":{…},"window":1048576}
 *   {"v":1,"t":"chunk","id":"1","b64":"…"}
 *   {"v":1,"t":"end","id":"1"}
 *
 * 取消（双向）：
 *   {"v":1,"t":"cancel","id":"1","reason":"…"}
 *
 * 远端本地拒绝（未上网）：
 *   {"v":1,"t":"err","id":"1","code":"…","message":"…"}
 *
 * 流控与保活：
 *   - 控制端每个响应最多领先 `window` 字节未 ack；远端写回 codex 后发
 *     `{"t":"ack","id":"1","bytes":N}`；
 *   - 控制端每 `heartbeatMs` 发 `{"t":"ping"}`，远端回 `{"t":"pong"}`；
 *   - 远端对在途请求按 idle / total 超时主动 `cancel`，控制端必须 abort 上游。
 *
 * 该文件只放**形状与常量**：main 侧实现（`remote-codex-egress.ts`）与远端 runtime
 * （MCPR `tunnel/hostEgress.ts`）各自消费，禁止在调用点手写第二套字面量。
 */

export const HOST_EGRESS_PROTOCOL_VERSION = 1 as const;

/** agent-tunnel mode 名（MCPR 与 PSB 共用；旧端不认识时显式拒绝）。 */
export const HOST_EGRESS_TUNNEL_MODE = 'host-egress' as const;

/** 远端代理唯一转发的路径（相对 `<pathPrefix>`）。 */
export const HOST_EGRESS_RESPONSES_PATH = '/responses' as const;

/** 单帧行上限（32 MiB 原始请求体的 base64 约 43 MiB）。 */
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

/** 与 MCPR runtime 的默认限额一致；控制端只能收紧。 */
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

/** 控制端打开一条 egress 隧道的第一帧（远端据此开始监听 loopback）。 */
export interface HostEgressOpenFrame {
  v: typeof HOST_EGRESS_PROTOCOL_VERSION;
  t: 'open';
  handle: string;
  limits?: Partial<HostEgressLimits>;
}

/** 远端代理地址（仅 codex 使用；不是凭证）。 */
export function hostEgressBaseUrl(port: number, pathPrefix: string): string {
  return `http://127.0.0.1:${port}${pathPrefix}`;
}

/** 帧解析的纯函数；行上限与 JSON/对象形状统一在这里判。 */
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
  // Unknown frame types are additive protocol evolution, not errors. The union is
  // only a compile-time convenience; callers re-check the concrete shape they use.
  return { ok: true, frame: frame as unknown as HostEgressInboundFrame };
}
