import { GHOST_CARD_SPAWN_SEP } from '../../shared/ghost.js';

export interface GhostSessionActivityDeps {
  broadcast(sessionId: string, busy: boolean): void;
  scheduleTimeout?(fn: () => void, ms: number): unknown;
  cancelTimeout?(handle: unknown): void;
  now?(): number;
  followUpMs?: number;
  log?: {
    debug(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}

export const GHOST_SESSION_ACTIVITY_TTL_MS = 180_000;

export const GHOST_SESSION_ACTION_MAX_MS = 600_000;

export const GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS = 120_000;

export interface GhostSessionActivityStartOptions {
  ghostId?: string;
  gesture?: boolean;
}

interface ActivityEntry {
  sessionId: string;
  ghostId?: string;
  timer: unknown;
  updated?: boolean;
  deadlineAt: number;
  followUpAt: number | null;
}

export class GhostSessionActivityTracker {
  private readonly entries = new Map<string, ActivityEntry>();
  private readonly sessionKeys = new Map<string, Set<string>>();
  private readonly holds = new Map<string, number>();

  constructor(private readonly deps: GhostSessionActivityDeps) {}

  private schedule(fn: () => void, ms: number): unknown {
    return this.deps.scheduleTimeout ? this.deps.scheduleTimeout(fn, ms) : setTimeout(fn, ms);
  }

  private cancel(handle: unknown): void {
    if (this.deps.cancelTimeout) this.deps.cancelTimeout(handle);
    else clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  isSessionBusy(sessionId: string): boolean {
    return (this.sessionKeys.get(sessionId)?.size ?? 0) > 0;
  }

  anySessionBusy(): boolean {
    for (const keys of this.sessionKeys.values()) {
      if (keys.size > 0) return true;
    }
    return false;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private followUpMs(): number {
    return this.deps.followUpMs ?? GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS;
  }

  private isHeld(entry: ActivityEntry): boolean {
    return entry.ghostId !== undefined && (this.holds.get(entry.ghostId) ?? 0) > 0;
  }

  holdForGhost(ghostId: string, reason?: string): void {
    const count = (this.holds.get(ghostId) ?? 0) + 1;
    this.holds.set(ghostId, count);
    if (count > 1) return;
    this.deps.log?.debug('ghost session activity: held', { ghostId, ...(reason ? { reason } : {}) });
    this.rearmGhostEntries(ghostId, false);
  }

  releaseForGhost(ghostId: string): void {
    const count = this.holds.get(ghostId) ?? 0;
    if (count === 0) return;
    if (count > 1) {
      this.holds.set(ghostId, count - 1);
      return;
    }
    this.holds.delete(ghostId);
    this.deps.log?.debug('ghost session activity: released', { ghostId });
    this.rearmGhostEntries(ghostId, true);
  }

  private rearmGhostEntries(ghostId: string, resume: boolean): void {
    for (const [key, entry] of this.entries) {
      if (entry.ghostId !== ghostId) continue;
      if (resume && entry.followUpAt !== null) entry.followUpAt = this.now() + this.followUpMs();
      this.cancel(entry.timer);
      entry.timer = this.armTtl(key);
    }
  }

  activeCount(): number {
    return this.entries.size;
  }

  hasActivityForRuntime(runtimeId: string): boolean {
    for (const entry of this.entries.values()) {
      if (entry.ghostId === runtimeId) return true;
    }
    return false;
  }

  begin(key: string, sessionId: string, start?: GhostSessionActivityStartOptions | string): void {
    const options = typeof start === 'string' ? { ghostId: start } : start;
    const existing = this.entries.get(key);
    if (existing) {
      this.cancel(existing.timer);
      if (options?.ghostId !== undefined) existing.ghostId = options.ghostId;
      if (options?.gesture) existing.followUpAt = this.now() + this.followUpMs();
      existing.timer = this.armTtl(key);
      return;
    }
    const entry: ActivityEntry = {
      sessionId,
      ...(options?.ghostId !== undefined ? { ghostId: options.ghostId } : {}),
      timer: undefined,
      deadlineAt: this.now() + GHOST_SESSION_ACTION_MAX_MS,
      followUpAt: options?.gesture ? this.now() + this.followUpMs() : null,
    };
    this.entries.set(key, entry);
    entry.timer = this.armTtl(key);
    let keys = this.sessionKeys.get(sessionId);
    if (!keys) {
      keys = new Set();
      this.sessionKeys.set(sessionId, keys);
    }
    keys.add(key);
    if (keys.size === 1) {
      this.deps.log?.debug('ghost session activity: busy', { sessionId, key });
      this.deps.broadcast(sessionId, true);
    }
  }

  noteCardUpdate(
    key: string,
    sessionId: string | null,
    state: 'working' | 'done' | null,
    ghostId?: string,
  ): void {
    if (state === 'done') {
      const exactIsClick = this.entries.get(key)?.followUpAt != null;
      this.end(key);
      const closedInPlace = this.endClicksAnsweredInPlace(key);
      if (exactIsClick || closedInPlace) return;
      if (key.includes(GHOST_CARD_SPAWN_SEP)) return;
      this.endEarliestUnansweredInSession(sessionId, ghostId);
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      existing.updated = true;
      this.renew(key, existing);
    } else if (state === 'working' && sessionId) {
      this.begin(key, sessionId, ghostId === undefined ? undefined : { ghostId });
      const entry = this.entries.get(key);
      if (entry) entry.updated = true;
    }
    this.renewFollowingClicks(key, sessionId, ghostId);
  }

  private renew(key: string, entry: ActivityEntry): void {
    this.cancel(entry.timer);
    if (entry.followUpAt !== null) entry.followUpAt = this.now() + this.followUpMs();
    entry.timer = this.armTtl(key);
  }

  private renewFollowingClicks(
    updatedKey: string,
    sessionId: string | null,
    ghostId?: string,
  ): void {
    const sameCardPrefix = updatedKey + GHOST_CARD_SPAWN_SEP;
    for (const [key, entry] of this.entries) {
      if (key === updatedKey) continue;
      const sameCard = key.startsWith(sameCardPrefix);
      const sameOwner = sessionId !== null && entry.sessionId === sessionId
        && (ghostId === undefined || entry.ghostId === undefined || entry.ghostId === ghostId);
      if (sameCard || sameOwner) this.renew(key, entry);
    }
  }

  private endEarliestUnansweredInSession(sessionId: string | null, ghostId?: string): void {
    if (!sessionId) return;
    for (const [key, entry] of this.entries) {
      if (entry.sessionId !== sessionId || entry.updated || entry.followUpAt === null) continue;
      if (ghostId !== undefined && entry.ghostId !== undefined && entry.ghostId !== ghostId) continue;
      this.deps.log?.warn('ghost session activity: done closed session activity', {
        key,
        sessionId,
        ...(ghostId !== undefined ? { ghostId } : {}),
      });
      this.end(key);
      return;
    }
  }

  noteCardActionFailed(key: string): void {
    const entry = this.entries.get(key);
    if (entry) {
      this.deps.log?.warn('ghost session activity: card action failed', {
        key,
        sessionId: entry.sessionId,
      });
      this.end(key);
      return;
    }
    this.endClicksAnsweredInPlace(key);
  }

  private endClicksAnsweredInPlace(rootKey: string): boolean {
    if (rootKey.includes(GHOST_CARD_SPAWN_SEP)) return false;
    const prefix = rootKey + GHOST_CARD_SPAWN_SEP;
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix) && !entry.updated) {
        this.end(key);
        return true;
      }
    }
    return false;
  }

  end(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.cancel(entry.timer);
    this.entries.delete(key);
    const keys = this.sessionKeys.get(entry.sessionId);
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) {
        this.sessionKeys.delete(entry.sessionId);
        this.deps.log?.debug('ghost session activity: idle', { sessionId: entry.sessionId, key });
        this.deps.broadcast(entry.sessionId, false);
      }
    }
    return true;
  }

  private armTtl(key: string): unknown {
    const entry = this.entries.get(key);
    const ttlAt = this.now() + GHOST_SESSION_ACTIVITY_TTL_MS;
    const at = !entry
      ? ttlAt
      : this.isHeld(entry)
        ? entry.deadlineAt
        : Math.min(ttlAt, entry.deadlineAt, entry.followUpAt ?? Number.POSITIVE_INFINITY);
    return this.schedule(() => {
      const current = this.entries.get(key);
      if (!current) return;
      const firedAt = this.now();
      const held = this.isHeld(current);
      if (held && firedAt < current.deadlineAt) {
        current.timer = this.armTtl(key);
        return;
      }
      if (!held && current.followUpAt !== null && firedAt >= current.followUpAt) {
        this.deps.log?.warn('ghost session activity: card action no follow-up', {
          key,
          sessionId: current.sessionId,
          afterMs: this.followUpMs(),
        });
      } else if (firedAt >= current.deadlineAt) {
        this.deps.log?.warn('ghost session activity: card action deadline exceeded', {
          key,
          sessionId: current.sessionId,
          elapsedMs: firedAt - (current.deadlineAt - GHOST_SESSION_ACTION_MAX_MS),
        });
      } else {
        this.deps.log?.warn('ghost session activity: ttl expired', { key });
      }
      this.end(key);
    }, Math.max(0, at - this.now()));
  }
}
