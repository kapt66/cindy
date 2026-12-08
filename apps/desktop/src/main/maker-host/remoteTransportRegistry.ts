/**
 * Remote agent-transport lifecycle registry.
 *
 * Every remote session (SSH host or `mcpr:<instanceId>`) opens its own transport
 * (an SSH exec channel or an MCPRouter WebSocket) inside
 * `remoteCcQueryFactory`. The agent's `close()` normally disposes it, but a
 * session can leave Maker's active set on a path that never reaches the agent's
 * close (a worker session that finished its turn and was archived, an event loop
 * that ended, a failed abort). When that happens the transport stays open, the
 * MCPRouter runtime keeps counting an active tunnel, and every commit/push/submit
 * on that instance is rejected with `blocked / session-open` until the whole app
 * restarts. It reproduced 2026-10-30: `activeTurnCount` 0 → create worker →
 * archive worker → 1, still 1 twelve hours later.
 *
 * So the transport itself is the source of truth: registration happens when the
 * factory opens it, and any retirement path (agent close, session close hook,
 * worker archive) releases it through the same single-shot entry point.
 */

import { classifyRemoteSessionTransport } from './remote-session-routing.js';

export interface RemoteTransportEntry {
  token: number;
  hostId: string;
  openedAt: number;
  dispose: () => Promise<void>;
}

export interface RemoteTransportRegistration {
  isCurrent(): boolean;
  /** Remove this generation without disposing the transport again. */
  unregister(reason?: string): boolean;
  /** Remove and dispose this generation if it still owns the entry. */
  release(reason: string): Promise<boolean>;
}

export interface RemoteTransportSnapshot {
  sessionId: string;
  hostId: string;
  openedAt: number;
}

/** 按**隧道身份**登记的 transport 快照（`psb:` 的 Codex app-server 连接等）。 */
export interface RemoteHostTransportSnapshot {
  hostId: string;
  openedAt: number;
}

export interface RemoteTransportEvent {
  at: number;
  type:
    | 'register'
    | 'unregister'
    | 'replaced'
    | 'release-start'
    | 'release-done'
    | 'release-error'
    | 'dispose-step'
    | 'kill';
  sessionId: string;
  detail?: string;
}

const transports = new Map<string, RemoteTransportEntry>();
/**
 * 隧道身份 → transport。
 *
 * 为什么需要这一档：`psb:` 与 `mcpr:` 的 Codex app-server 连接都按**隧道身份**
 * （`psb:<PSB sessionId>` / `mcpr:<instanceId>`）复用，而不是按单个 Maker 会话——同一隧道
 * 身份上可以先后重建 runtime，也可以并发挂载多条 Codex 会话，但那条长连接只有一条。它同样会
 * 「会话退休但不经过 agent close」地泄漏，导致服务端持续统计活动隧道（PSB 牵住 stop / commit，
 * MCPRouter 牵住 submit 并在 runtime 切换时阻塞新的 `mode=cc-mgr` 隧道），所以两种作用域都
 * 必须有统一登记与释放入口。
 */
const hostTransports = new Map<string, RemoteTransportEntry>();
let nextRegistrationToken = 0;
const events: RemoteTransportEvent[] = [];
const MAX_EVENTS = 200;

/** Dev diagnostics: why a transport was opened/released and how far disposal got. */
export function recordRemoteTransportEvent(
  type: RemoteTransportEvent['type'],
  sessionId: string,
  detail?: string,
): void {
  events.push({ at: Date.now(), type, sessionId, ...(detail ? { detail } : {}) });
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
}

export function listRemoteTransportEvents(): RemoteTransportEvent[] {
  return [...events];
}

let logger: {
  warn(message: string, details?: Record<string, unknown>): void;
} | null = null;

/** Route registry warnings into the desktop maker logger once it exists. */
export function setRemoteTransportLogger(
  next: { warn(message: string, details?: Record<string, unknown>): void } | null,
): void {
  logger = next;
}

function mekaTransportRegistration(
  entries: Map<string, RemoteTransportEntry>,
  key: string,
  eventId: string,
  token: number,
  releaseCurrent: (reason: string) => Promise<boolean>,
): RemoteTransportRegistration {
  const isCurrent = () => entries.get(key)?.token === token;
  return {
    isCurrent,
    unregister(reason) {
      if (!isCurrent()) return false;
      entries.delete(key);
      recordRemoteTransportEvent('unregister', eventId, reason);
      return true;
    },
    async release(reason) {
      return isCurrent() && releaseCurrent(reason);
    },
  };
}

export function registerRemoteTransport(
  sessionId: string,
  hostId: string,
  dispose: () => Promise<void>,
  now: number = Date.now(),
): RemoteTransportRegistration {
  // A replaced session (runtime refresh / agent switch) may reuse the business
  // id. The old entry is dead weight once the new transport is registered, but we
  // cannot `await` here — fire-and-forget so the stale socket still gets closed.
  const previous = transports.get(sessionId);
  const token = ++nextRegistrationToken;
  transports.set(sessionId, { token, hostId, openedAt: now, dispose });
  recordRemoteTransportEvent('register', sessionId, hostId);
  if (previous) {
    recordRemoteTransportEvent('replaced', sessionId, previous.hostId);
    void previous.dispose().catch((error) => {
      logger?.warn('replaced remote transport dispose failed', {
        sessionId,
        hostId: previous.hostId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return mekaTransportRegistration(transports, sessionId, sessionId, token, (reason) =>
    releaseRemoteTransport(sessionId, reason));
}

export function hasRemoteTransport(sessionId: string): boolean {
  return transports.has(sessionId);
}

export function listRemoteTransports(): RemoteTransportSnapshot[] {
  return [...transports.entries()].map(([sessionId, entry]) => ({
    sessionId,
    hostId: entry.hostId,
    openedAt: entry.openedAt,
  }));
}

/**
 * 登记一条按**隧道身份**持有的 transport（`psb:` 的 Codex app-server 连接）。
 *
 * 与按会话登记同一纪律：被复用/替换的旧条目必须关掉（fire-and-forget，旧连接不能挂在
 * 一张没人认领的表里），释放入口单一（`releaseRemoteHostTransport`）。
 */
export function registerRemoteHostTransport(
  hostId: string,
  dispose: () => Promise<void>,
  now: number = Date.now(),
): RemoteTransportRegistration {
  const previous = hostTransports.get(hostId);
  const token = ++nextRegistrationToken;
  hostTransports.set(hostId, { token, hostId, openedAt: now, dispose });
  recordRemoteTransportEvent('register', `host:${hostId}`, hostId);
  if (previous) {
    recordRemoteTransportEvent('replaced', `host:${hostId}`, hostId);
    void previous.dispose().catch((error) => {
      logger?.warn('replaced remote host transport dispose failed', {
        hostId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return mekaTransportRegistration(hostTransports, hostId, `host:${hostId}`, token, (reason) =>
    releaseRemoteHostTransport(hostId, reason));
}

export function hasRemoteHostTransport(hostId: string): boolean {
  return hostTransports.has(hostId);
}

export function listRemoteHostTransports(): RemoteHostTransportSnapshot[] {
  return [...hostTransports.entries()].map(([hostId, entry]) => ({
    hostId,
    openedAt: entry.openedAt,
  }));
}

/**
 * Release the transport owned by a tunnel host identity (`psb:<sessionId>` / `mcpr:<instanceId>`).
 *
 * 与 `releaseRemoteTransport` 同一单次语义：先移除条目再 dispose，因此 agent close、
 * 会话结束释放、应用退出三条路径都调它时只有第一条真正干活。
 */
export async function releaseRemoteHostTransport(hostId: string, reason: string): Promise<boolean> {
  return detachMekaRemoteTransport(hostTransports, hostId, reason)?.() ?? false;
}

/**
 * 应用退出 / 账号边界：把两种作用域里登记的长连接全部释放。
 *
 * 退出路径不该逐会话推理「哪条还可能活着」——登记表本身就是唯一真源。
 */
export async function releaseAllRemoteTransports(
  reason: string,
): Promise<{ sessions: number; hosts: number }> {
  const sessions = [...transports.keys()].map((id) => detachMekaRemoteTransport(transports, id, reason));
  const hosts = [...hostTransports.keys()].map((id) => detachMekaRemoteTransport(hostTransports, id, reason));
  // Both registries are detached before the first disposer can re-enter either one.
  await Promise.allSettled([
    ...sessions.map((dispose) => dispose?.()),
    ...hosts.map((dispose) => dispose?.()),
  ]);
  return { sessions: sessions.length, hosts: hosts.length };
}

/**
 * Release the transport owned by `sessionId`, if any. Single-shot: the entry is
 * removed before disposal, so agent close, session close and worker archive can
 * all call this and only the first one does the work.
 */
export async function releaseRemoteTransport(sessionId: string, reason: string): Promise<boolean> {
  return detachMekaRemoteTransport(transports, sessionId, reason)?.() ?? false;
}

function detachMekaRemoteTransport(
  entries: Map<string, RemoteTransportEntry>,
  id: string,
  reason: string,
): (() => Promise<boolean>) | undefined {
  const entry = entries.get(id);
  if (!entry) return;
  entries.delete(id);
  const hostScoped = entries === hostTransports;
  const eventId = hostScoped ? `host:${id}` : id;
  recordRemoteTransportEvent('release-start', eventId, `${entry.hostId}/${reason}`);
  return async () => {
    try {
      await entry.dispose();
      recordRemoteTransportEvent('release-done', eventId, entry.hostId);
      return true;
    } catch (error) {
      recordRemoteTransportEvent('release-error', eventId, String((error as Error)?.message ?? error));
      logger?.warn(hostScoped ? 'remote host transport dispose failed' : 'remote transport dispose failed', {
        ...(!hostScoped ? { sessionId: id } : {}),
        hostId: entry.hostId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
}

/**
 * Maker reuses task IDs, but gives each runtime its own startup options object.
 *
 * Host-scoped transports (`mcpr:` / `psb:` Codex app-server) can be shared by
 * multiple concurrent runtimes (or overlap briefly during a runtime rebuild), so
 * host ownership is reference-counted by live runtime options rather than a
 * single latest-writer slot: closing one Codex session keeps the shared tunnel
 * open while another Codex runtime still uses that host, and closing the last
 * one releases it synchronously before any await.
 */
export function createMekaRemoteTransportLifecycle() {
  const latestSessionLifecycleOptions = new Map<string, object>();
  const activeHostLifecycleOptions = new Map<string, Set<object>>();
  const retiredHostLifecycleOptions = new WeakSet<object>();

  const removeHostOption = (hostId: string, options: object): boolean => {
    const active = activeHostLifecycleOptions.get(hostId);
    if (!active) return false;
    const removed = active.delete(options);
    if (active.size === 0) activeHostLifecycleOptions.delete(hostId);
    return removed;
  };

  return {
    start(sessionId: string, hostId: string | undefined, options: object): void {
      latestSessionLifecycleOptions.set(sessionId, options);
      if (hostId !== undefined) {
        let active = activeHostLifecycleOptions.get(hostId);
        if (!active) {
          active = new Set<object>();
          activeHostLifecycleOptions.set(hostId, active);
        }
        active.add(options);
      }
    },
    hasActiveHostLifecycle(hostId: string): boolean {
      const active = activeHostLifecycleOptions.get(hostId);
      return active !== undefined && active.size > 0;
    },
    forget(sessionId: string, hostId: string | undefined, options: object): void {
      if (latestSessionLifecycleOptions.get(sessionId) === options) latestSessionLifecycleOptions.delete(sessionId);
      if (hostId !== undefined) {
        removeHostOption(hostId, options);
        retiredHostLifecycleOptions.add(options);
      }
    },
    async release(sessionId: string, hostId: string | undefined, options: object, reason: string): Promise<void> {
      const sessionOptions = latestSessionLifecycleOptions.get(sessionId);
      const releaseSession = sessionOptions === undefined || sessionOptions === options
        ? detachMekaRemoteTransport(transports, sessionId, reason)
        : undefined;
      let releaseHost: (() => Promise<boolean>) | undefined;
      if (hostId !== undefined) {
        const active = activeHostLifecycleOptions.get(hostId);
        if (active) {
          if (active.has(options)) {
            removeHostOption(hostId, options);
            if (!activeHostLifecycleOptions.has(hostId)) {
              releaseHost = detachMekaRemoteTransport(hostTransports, hostId, reason);
            }
          }
        } else if (!retiredHostLifecycleOptions.has(options)) {
          releaseHost = detachMekaRemoteTransport(hostTransports, hostId, reason);
        }
        retiredHostLifecycleOptions.add(options);
      }
      // Capture both generations before yielding or calling a disposer that can register again.
      await releaseSession?.();
      await releaseHost?.();
    },
  };
}

/**
 * 终端状态 / worker 回收时收口一条 MCPRouter 会话的远端隧道：
 *  1. 总是释放按会话登记的隧道（`cc-mgr` / `pi`）；
 *  2. 仅当同一 `mcpr:<instanceId>` 上已无其它活跃 Codex 会话（内存运行态与持久化活动会话均为空）
 *     时，释放共享的 Codex app-server 隧道及其缓存控制通道。
 */
export async function releaseMcprSessionTransportsIfUnused(input: {
  sessionId: string;
  remoteHostId: string | null | undefined;
  reason: string;
  hasLiveCodexHostLifecycle: (hostId: string) => boolean;
  listActiveRemoteSessions: () => Promise<
    ReadonlyArray<{ sessionId: string; remoteHostId: string | null; agentKind?: string | null }>
  >;
  releaseControlChannel: (hostId: string) => Promise<void>;
}): Promise<{ sessionReleased: boolean; hostReleased: boolean }> {
  const hostId = input.remoteHostId?.trim();
  if (!hostId || classifyRemoteSessionTransport(hostId) !== 'mcpr') {
    return { sessionReleased: false, hostReleased: false };
  }
  const sessionReleased = await releaseRemoteTransport(input.sessionId, input.reason);
  if (input.hasLiveCodexHostLifecycle(hostId)) {
    return { sessionReleased, hostReleased: false };
  }
  let otherActiveCodex = false;
  try {
    const active = await input.listActiveRemoteSessions();
    otherActiveCodex = active.some(
      (row) =>
        row.sessionId !== input.sessionId
        && row.remoteHostId === hostId
        && row.agentKind === 'codex',
    );
  } catch (error) {
    logger?.warn('mcpr active remote session check failed; skipping host transport release', {
      sessionId: input.sessionId,
      hostId,
      reason: input.reason,
      error: error instanceof Error ? error.message : String(error),
    });
    return { sessionReleased, hostReleased: false };
  }
  if (otherActiveCodex || input.hasLiveCodexHostLifecycle(hostId)) {
    return { sessionReleased, hostReleased: false };
  }
  const hostReleased = await releaseRemoteHostTransport(hostId, input.reason);
  await input.releaseControlChannel(hostId).catch((error) => {
    logger?.warn('mcpr codex control channel release failed', {
      sessionId: input.sessionId,
      hostId,
      reason: input.reason,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  return { sessionReleased, hostReleased };
}

export function resetRemoteTransportRegistryForTests(): void {
  transports.clear();
  hostTransports.clear();
  logger = null;
}
