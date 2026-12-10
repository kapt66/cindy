import { classifyRemoteSessionTransport } from './remote-session-routing.js';

export interface RemoteTransportEntry {
  token: number;
  hostId: string;
  openedAt: number;
  dispose: () => Promise<void>;
}

export interface RemoteTransportRegistration {
  isCurrent(): boolean;
  unregister(reason?: string): boolean;
  release(reason: string): Promise<boolean>;
}

export interface RemoteTransportSnapshot {
  sessionId: string;
  hostId: string;
  openedAt: number;
}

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
const hostTransports = new Map<string, RemoteTransportEntry>();
let nextRegistrationToken = 0;
const events: RemoteTransportEvent[] = [];
const MAX_EVENTS = 200;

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

export async function releaseRemoteHostTransport(hostId: string, reason: string): Promise<boolean> {
  return detachMekaRemoteTransport(hostTransports, hostId, reason)?.() ?? false;
}

export async function releaseAllRemoteTransports(
  reason: string,
): Promise<{ sessions: number; hosts: number }> {
  const sessions = [...transports.keys()].map((id) => detachMekaRemoteTransport(transports, id, reason));
  const hosts = [...hostTransports.keys()].map((id) => detachMekaRemoteTransport(hostTransports, id, reason));
  await Promise.allSettled([
    ...sessions.map((dispose) => dispose?.()),
    ...hosts.map((dispose) => dispose?.()),
  ]);
  return { sessions: sessions.length, hosts: hosts.length };
}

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
      await releaseSession?.();
      await releaseHost?.();
    },
  };
}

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
