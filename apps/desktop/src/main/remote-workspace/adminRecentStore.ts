export const PSB_ADMIN_RECENT_SESSION_LIMIT = 32;

export const PSB_ADMIN_RECENT_DESKTOP_SESSION_LIMIT = 16;

export const PSB_ADMIN_WORKSPACE_SNAPSHOT_LIMIT = 16;

export interface PsbAdminSessionEntry {
  readonly sessionId: string;
  readonly workspaceId: string;
}

export interface PsbAdminDesktopSessionEntry {
  readonly workspaceId: string;
  readonly sessionId: string;
}

export interface PsbAdminWorkspaceSnapshot {
  readonly workspaceId: string;
  readonly title: string;
  readonly templateTitle: string | null;
  readonly clientName: string;
  readonly directoryName: string | null;
  readonly savedAt: string;
  readonly confirmedAt: string;
}

export interface PsbAdminWorkspaceSnapshotInput {
  readonly workspaceId: string;
  readonly title: string;
  readonly templateTitle?: string | null;
  readonly clientName: string;
  readonly directoryName?: string | null;
  readonly savedAt?: string;
  readonly confirmedAt?: string;
}

export interface PsbAdminRecentWorkspaceState {
  readonly lastWorkspaceId: string | null;
  readonly sessions: readonly PsbAdminSessionEntry[];
  readonly desktopSessions: readonly PsbAdminDesktopSessionEntry[];
  readonly workspaceSnapshots: readonly PsbAdminWorkspaceSnapshot[];
}

export interface PsbAdminRecentWorkspaceFile {
  lastWorkspaceId: string | null;
  sessions: PsbAdminSessionEntry[];
  desktopSessions: PsbAdminDesktopSessionEntry[];
  workspaceSnapshots?: PsbAdminWorkspaceSnapshot[];
}

export interface PsbAdminRecentWorkspaceIo {
  read(): unknown;
  write(next: PsbAdminRecentWorkspaceFile): void;
}

export interface PsbAdminRecentWorkspaceStore {
  read(): PsbAdminRecentWorkspaceState;
  workspaceIdForSession(psbSessionId: string): string | null;
  rememberWorkspace(workspaceId: string): void;
  rememberSessionWorkspace(psbSessionId: string, workspaceId: string): void;
  desktopSessionIdForWorkspace(workspaceId: string): string | null;
  rememberDesktopSession(workspaceId: string, sessionId: string): void;
  workspaceSnapshot(workspaceId: string): PsbAdminWorkspaceSnapshot | null;
  workspaceSnapshotByDirectoryName(directoryName: string): PsbAdminWorkspaceSnapshot | null;
  latestWorkspaceSnapshot(): PsbAdminWorkspaceSnapshot | null;
  rememberWorkspaceSnapshot(input: PsbAdminWorkspaceSnapshotInput): boolean;
  forgetDesktopSession(workspaceId: string): void;
}

function trimmed(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function isoTimestamp(value: unknown): { readonly iso: string; readonly ms: number } | null {
  const text = trimmed(value);
  if (!text) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function compareSnapshotsByRecency(
  left: PsbAdminWorkspaceSnapshot,
  right: PsbAdminWorkspaceSnapshot,
): number {
  const confirmed = Date.parse(right.confirmedAt) - Date.parse(left.confirmedAt);
  if (confirmed !== 0 && Number.isFinite(confirmed)) return confirmed;
  const saved = Date.parse(right.savedAt) - Date.parse(left.savedAt);
  return Number.isFinite(saved) ? saved : 0;
}

function sortSnapshotsByRecency(
  snapshots: readonly PsbAdminWorkspaceSnapshot[],
): PsbAdminWorkspaceSnapshot[] {
  return [...snapshots].sort(compareSnapshotsByRecency);
}

export function normalizePsbAdminRecentState(raw: unknown): PsbAdminRecentWorkspaceState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      lastWorkspaceId: null,
      sessions: [],
      desktopSessions: [],
      workspaceSnapshots: [],
    };
  }
  const record = raw as Record<string, unknown>;
  const list = Array.isArray(record['sessions']) ? record['sessions'] : [];
  const seen = new Set<string>();
  const sessions: PsbAdminSessionEntry[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const sessionId = trimmed(row['sessionId']);
    const workspaceId = trimmed(row['workspaceId']);
    if (!sessionId || !workspaceId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    sessions.push({ sessionId, workspaceId });
    if (sessions.length >= PSB_ADMIN_RECENT_SESSION_LIMIT) break;
  }
  const bindingList = Array.isArray(record['desktopSessions']) ? record['desktopSessions'] : [];
  const seenWorkspaces = new Set<string>();
  const desktopSessions: PsbAdminDesktopSessionEntry[] = [];
  for (const entry of bindingList) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const workspaceId = trimmed(row['workspaceId']);
    const sessionId = trimmed(row['sessionId']);
    if (!workspaceId || !sessionId || seenWorkspaces.has(workspaceId)) continue;
    seenWorkspaces.add(workspaceId);
    desktopSessions.push({ workspaceId, sessionId });
    if (desktopSessions.length >= PSB_ADMIN_RECENT_DESKTOP_SESSION_LIMIT) break;
  }
  const snapshotList = Array.isArray(record['workspaceSnapshots'])
    ? record['workspaceSnapshots']
    : [];
  const snapshotByWorkspace = new Map<string, PsbAdminWorkspaceSnapshot>();
  for (const entry of snapshotList) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const workspaceId = trimmed(row['workspaceId']);
    const title = typeof row['title'] === 'string' ? row['title'] : null;
    const clientName = typeof row['clientName'] === 'string' ? row['clientName'] : null;
    if (!workspaceId || title === null || clientName === null) continue;
    if (!title.trim() && !clientName.trim()) continue;
    const saved = isoTimestamp(row['savedAt']);
    const confirmed = isoTimestamp(row['confirmedAt']);
    if (!saved && !confirmed) continue;
    const savedAt = saved && (!confirmed || saved.ms <= confirmed.ms) ? saved.iso : confirmed!.iso;
    const confirmedAt =
      confirmed && (!saved || confirmed.ms >= saved.ms) ? confirmed.iso : saved!.iso;
    const next: PsbAdminWorkspaceSnapshot = {
      workspaceId,
      title: title.trim(),
      templateTitle: trimmed(row['templateTitle']),
      clientName: clientName.trim(),
      directoryName: trimmed(row['directoryName']),
      savedAt,
      confirmedAt,
    };
    const existing = snapshotByWorkspace.get(workspaceId);
    if (!existing || compareSnapshotsByRecency(next, existing) < 0) {
      snapshotByWorkspace.set(workspaceId, next);
    }
  }
  const workspaceSnapshots = sortSnapshotsByRecency([...snapshotByWorkspace.values()]).slice(
    0,
    PSB_ADMIN_WORKSPACE_SNAPSHOT_LIMIT,
  );
  return {
    lastWorkspaceId: trimmed(record['lastWorkspaceId']),
    sessions,
    desktopSessions,
    workspaceSnapshots,
  };
}

export function createPsbAdminRecentWorkspaceStore(
  io: PsbAdminRecentWorkspaceIo,
): PsbAdminRecentWorkspaceStore {
  function emptyState(): PsbAdminRecentWorkspaceState {
    return {
      lastWorkspaceId: null,
      sessions: [],
      desktopSessions: [],
      workspaceSnapshots: [],
    };
  }

  function read(): PsbAdminRecentWorkspaceState {
    try {
      return normalizePsbAdminRecentState(io.read());
    } catch {
      return emptyState();
    }
  }

  function persist(next: PsbAdminRecentWorkspaceState): void {
    io.write({
      lastWorkspaceId: next.lastWorkspaceId,
      sessions: [...next.sessions],
      desktopSessions: [...next.desktopSessions],
      workspaceSnapshots: [...next.workspaceSnapshots],
    });
  }

  function normalizeSnapshot(
    input: PsbAdminWorkspaceSnapshotInput,
  ): PsbAdminWorkspaceSnapshot | null {
    const workspaceId = trimmed(input.workspaceId);
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    const clientName = typeof input.clientName === 'string' ? input.clientName.trim() : '';
    if (!workspaceId || (!title && !clientName)) return null;
    const confirmedInput = isoTimestamp(input.confirmedAt);
    const savedInput = isoTimestamp(input.savedAt);
    const now = new Date();
    const confirmedAt = confirmedInput?.iso ?? savedInput?.iso ?? now.toISOString();
    const savedAt = savedInput?.iso ?? confirmedInput?.iso ?? now.toISOString();
    return {
      workspaceId,
      title,
      templateTitle: trimmed(input.templateTitle ?? null),
      clientName,
      directoryName: trimmed(input.directoryName ?? null),
      savedAt: Date.parse(savedAt) <= Date.parse(confirmedAt) ? savedAt : confirmedAt,
      confirmedAt: Date.parse(confirmedAt) >= Date.parse(savedAt) ? confirmedAt : savedAt,
    };
  }

  function sameSnapshotFields(
    left: PsbAdminWorkspaceSnapshot,
    right: PsbAdminWorkspaceSnapshot,
  ): boolean {
    return (
      left.title === right.title &&
      left.templateTitle === right.templateTitle &&
      left.clientName === right.clientName &&
      left.directoryName === right.directoryName
    );
  }

  return {
    read,
    workspaceIdForSession(psbSessionId) {
      const key = psbSessionId.trim();
      if (!key) return null;
      return read().sessions.find((entry) => entry.sessionId === key)?.workspaceId ?? null;
    },
    rememberWorkspace(workspaceId) {
      const next = trimmed(workspaceId);
      if (!next) return;
      const current = read();
      if (current.lastWorkspaceId === next) return;
      persist({ ...current, lastWorkspaceId: next });
    },
    rememberSessionWorkspace(psbSessionId, workspaceId) {
      const sessionId = trimmed(psbSessionId);
      const target = trimmed(workspaceId);
      if (!sessionId || !target) return;
      const current = read();
      if (current.sessions.find((entry) => entry.sessionId === sessionId)?.workspaceId === target) {
        return;
      }
      const sessions = [
        { sessionId, workspaceId: target },
        ...current.sessions.filter((entry) => entry.sessionId !== sessionId),
      ].slice(0, PSB_ADMIN_RECENT_SESSION_LIMIT);
      persist({ ...current, sessions });
    },
    desktopSessionIdForWorkspace(workspaceId) {
      const key = trimmed(workspaceId);
      if (!key) return null;
      return (
        read().desktopSessions.find((entry) => entry.workspaceId === key)?.sessionId ?? null
      );
    },
    rememberDesktopSession(workspaceId, sessionId) {
      const target = trimmed(workspaceId);
      const session = trimmed(sessionId);
      if (!target || !session) return;
      const current = read();
      if (
        current.desktopSessions.find((entry) => entry.workspaceId === target)?.sessionId === session
      ) {
        return;
      }
      const desktopSessions = [
        { workspaceId: target, sessionId: session },
        ...current.desktopSessions.filter((entry) => entry.workspaceId !== target),
      ].slice(0, PSB_ADMIN_RECENT_DESKTOP_SESSION_LIMIT);
      persist({ ...current, desktopSessions });
    },
    workspaceSnapshot(workspaceId) {
      const key = trimmed(workspaceId);
      if (!key) return null;
      return read().workspaceSnapshots.find((entry) => entry.workspaceId === key) ?? null;
    },
    workspaceSnapshotByDirectoryName(directoryName) {
      const key = trimmed(directoryName);
      if (!key) return null;
      return read().workspaceSnapshots.find((entry) => entry.directoryName === key) ?? null;
    },
    latestWorkspaceSnapshot() {
      const snapshots = read().workspaceSnapshots;
      let latest: PsbAdminWorkspaceSnapshot | null = null;
      for (const snapshot of snapshots) {
        if (!latest || compareSnapshotsByRecency(snapshot, latest) < 0) latest = snapshot;
      }
      return latest;
    },
    rememberWorkspaceSnapshot(input) {
      const snapshot = normalizeSnapshot(input);
      if (!snapshot) return false;
      const current = read();
      const existing =
        current.workspaceSnapshots.find((entry) => entry.workspaceId === snapshot.workspaceId) ??
        null;
      if (existing && sameSnapshotFields(existing, snapshot)) return false;
      const confirmedAt = snapshot.confirmedAt;
      const savedAt =
        existing && Date.parse(existing.savedAt) <= Date.parse(confirmedAt)
          ? existing.savedAt
          : confirmedAt;
      const workspaceSnapshots = sortSnapshotsByRecency([
        { ...snapshot, savedAt, confirmedAt },
        ...current.workspaceSnapshots.filter(
          (entry) => entry.workspaceId !== snapshot.workspaceId,
        ),
      ]).slice(0, PSB_ADMIN_WORKSPACE_SNAPSHOT_LIMIT);
      persist({ ...current, workspaceSnapshots });
      return true;
    },
    forgetDesktopSession(workspaceId) {
      const target = trimmed(workspaceId);
      if (!target) return;
      const current = read();
      const desktopSessions = current.desktopSessions.filter(
        (entry) => entry.workspaceId !== target,
      );
      if (desktopSessions.length === current.desktopSessions.length) return;
      persist({ ...current, desktopSessions });
    },
  };
}
