import { buildPsbVirtualWorkingDir, type PsbRemoteWorkspace } from '../../../../shared/psb-remote-workspace';
import { createLogger } from '@/lib/logger';
import { tryGetPsbRemoteBridge } from '../bridge';
import { remoteWorkspacePsbSessionId } from './isRemoteWorkspaceSession';

const log = createLogger('RemoteWorkspaceSidebar');

const REFRESH_TTL_MS = 12_000;

const POLL_INTERVAL_MS = 15_000;

export interface RemoteWorkspaceSidebarSessionLike {
  readonly id: string;
  readonly remoteHostId?: string | null;
  readonly workingDir?: string | null;
}

export interface RemoteWorkspaceSidebarSnapshot {
  readonly revision: number;
  readonly loadFailed: boolean;
}

let workspacesById = new Map<string, PsbRemoteWorkspace>();
const listListeners = new Set<() => void>();
let snapshot: RemoteWorkspaceSidebarSnapshot = { revision: 0, loadFailed: false };
let loadedAtMs = 0;
let inFlight: Promise<void> | null = null;
let releaseBridgeEvents: (() => void) | null = null;
let retainCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let focusRegistered = false;
let pausedPollReason: string | null = null;

const STATIC_AUTH_ERROR_CODES = new Set([
  'PSB_IDENTITY_NOT_LINKED',
  'AUTH_REQUIRED',
  'PSB_AUTH_EXPIRED',
]);

function extractStaticAuthErrorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    const code = (error as { code: string }).code;
    if (STATIC_AUTH_ERROR_CODES.has(code)) return code;
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const match = message.match(/\[(PSB_IDENTITY_NOT_LINKED|AUTH_REQUIRED|PSB_AUTH_EXPIRED)\]/);
  return match ? match[1] : null;
}
let resolveCacheKey: string | null = null;
let resolveCacheResult: PsbRemoteWorkspace | null = null;

function publishListChange(loadFailed: boolean): void {
  snapshot = { revision: snapshot.revision + 1, loadFailed };
  resolveCacheKey = null;
  resolveCacheResult = null;
  for (const listener of listListeners) listener();
}

export function getRemoteWorkspaceSnapshot(): RemoteWorkspaceSidebarSnapshot {
  return snapshot;
}

export function subscribeRemoteWorkspaceList(listener: () => void): () => void {
  listListeners.add(listener);
  return () => {
    listListeners.delete(listener);
  };
}

interface RemoteWorkspaceRowProjection {
  readonly id: string;
  readonly title: string;
  readonly clientName: string;
  readonly templateTitle: string | null;
  readonly directoryName: string | null;
  readonly state: string | null;
  readonly clientOnline: boolean;
  readonly usable: boolean;
  readonly unusableReason: string | null;
  readonly occupancy: {
    readonly occupied: boolean;
    readonly byMe: boolean;
    readonly personId: string | null;
    readonly personName: string;
    readonly occupiedAt: number | null;
  };
}

function workspaceRowProjection(workspace: PsbRemoteWorkspace): RemoteWorkspaceRowProjection {
  return {
    id: workspace.id,
    title: workspace.title,
    clientName: workspace.clientName,
    templateTitle: workspace.templateTitle,
    directoryName: workspace.directoryName,
    state: workspace.state,
    clientOnline: workspace.clientOnline,
    usable: workspace.usable,
    unusableReason: workspace.unusableReason,
    occupancy: {
      occupied: workspace.occupancy.occupied,
      byMe: workspace.occupancy.byMe,
      personId: workspace.occupancy.personId,
      personName: workspace.occupancy.personName,
      occupiedAt: workspace.occupancy.occupiedAt,
    },
  };
}

function sameRowProjection(
  a: RemoteWorkspaceRowProjection,
  b: RemoteWorkspaceRowProjection,
): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.clientName === b.clientName &&
    a.templateTitle === b.templateTitle &&
    a.directoryName === b.directoryName &&
    a.state === b.state &&
    a.clientOnline === b.clientOnline &&
    a.usable === b.usable &&
    a.unusableReason === b.unusableReason &&
    a.occupancy.occupied === b.occupancy.occupied &&
    a.occupancy.byMe === b.occupancy.byMe &&
    a.occupancy.personId === b.occupancy.personId &&
    a.occupancy.personName === b.occupancy.personName &&
    a.occupancy.occupiedAt === b.occupancy.occupiedAt
  );
}

function mergeWorkspace(
  previous: PsbRemoteWorkspace | undefined,
  next: PsbRemoteWorkspace,
): PsbRemoteWorkspace {
  if (!previous) return next;
  return sameRowProjection(workspaceRowProjection(previous), workspaceRowProjection(next))
    ? previous
    : next;
}

export function refreshRemoteWorkspaces(force = false): Promise<void> {
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge) return Promise.resolve();
  if (inFlight) return inFlight;
  if (!force && Date.now() - loadedAtMs < REFRESH_TTL_MS) return Promise.resolve();
  inFlight = bridge
    .refreshWorkspaces()
    .then((result) => {
      const previous = workspacesById;
      const next = new Map<string, PsbRemoteWorkspace>();
      for (const workspace of result.workspaces) {
        next.set(workspace.id, mergeWorkspace(previous.get(workspace.id), workspace));
      }
      workspacesById = next;
      loadedAtMs = Date.now();
      pausedPollReason = null;
      publishListChange(false);
    })
    .catch((error: unknown) => {
      loadedAtMs = Date.now();
      const staticCode = extractStaticAuthErrorCode(error);
      const alreadyPausedWithSameCode = staticCode !== null && pausedPollReason === staticCode;
      if (staticCode !== null) {
        pausedPollReason = staticCode;
      }
      publishListChange(true);
      if (!alreadyPausedWithSameCode) {
        log.warn('refresh workspaces failed', error);
      }
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export function resolveRemoteWorkspaceForSession(
  session: RemoteWorkspaceSidebarSessionLike | null | undefined,
): PsbRemoteWorkspace | null {
  if (!session) return null;
  if (remoteWorkspacePsbSessionId(session) === null) return null;
  const workingDir = session.workingDir?.trim();
  if (!workingDir) return null;
  const cacheKey = `${snapshot.revision}\u0000${workingDir}`;
  if (resolveCacheKey === cacheKey) return resolveCacheResult;
  let found: PsbRemoteWorkspace | null = null;
  for (const workspace of workspacesById.values()) {
    if (!matchesVirtualWorkingDir(workspace, workingDir)) continue;
    if (found) {
      found = null;
      break;
    }
    found = workspace;
  }
  resolveCacheKey = cacheKey;
  resolveCacheResult = found;
  return found;
}

function matchesVirtualWorkingDir(
  workspace: PsbRemoteWorkspace,
  workingDir: string,
): boolean {
  const idOnly = buildPsbVirtualWorkingDir({ workspaceId: workspace.id, directoryName: null });
  if (workingDir === idOnly) return true;
  const withDirectoryName = buildPsbVirtualWorkingDir({
    workspaceId: workspace.id,
    directoryName: workspace.directoryName,
  });
  return workingDir === withDirectoryName;
}

function handleWindowFocus(): void {
  void refreshRemoteWorkspaces(true);
}

export function retainRemoteWorkspaceStatus(): () => void {
  retainCount += 1;
  if (retainCount === 1) {
    const bridge = tryGetPsbRemoteBridge();
    if (bridge) {
      releaseBridgeEvents = bridge.onWorkspaceChanged((event) => {
        if (event.workspace) {
          const previous = workspacesById.get(event.workspace.id);
          const next = new Map(workspacesById);
          next.set(event.workspace.id, mergeWorkspace(previous, event.workspace));
          workspacesById = next;
        } else if (workspacesById.has(event.workspaceId)) {
          const next = new Map(workspacesById);
          next.delete(event.workspaceId);
          workspacesById = next;
        } else {
          return;
        }
        publishListChange(false);
      });
    }
    void refreshRemoteWorkspaces(true);
    pollTimer = setInterval(() => {
      if (pausedPollReason !== null) return;
      void refreshRemoteWorkspaces(true);
    }, POLL_INTERVAL_MS);
    if (typeof window !== 'undefined' && !focusRegistered) {
      focusRegistered = true;
      window.addEventListener('focus', handleWindowFocus);
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    retainCount = Math.max(0, retainCount - 1);
    if (retainCount > 0) return;
    releaseBridgeEvents?.();
    releaseBridgeEvents = null;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (typeof window !== 'undefined' && focusRegistered) {
      focusRegistered = false;
      window.removeEventListener('focus', handleWindowFocus);
    }
    workspacesById = new Map();
    resolveCacheKey = null;
    resolveCacheResult = null;
    inFlight = null;
    loadedAtMs = 0;
    pausedPollReason = null;
    snapshot = { revision: snapshot.revision + 1, loadFailed: false };
    for (const listener of listListeners) listener();
  };
}

export function resetRemoteWorkspaceStatusForTest(): void {
  releaseBridgeEvents?.();
  releaseBridgeEvents = null;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (typeof window !== 'undefined' && focusRegistered) {
    window.removeEventListener('focus', handleWindowFocus);
    focusRegistered = false;
  }
  workspacesById = new Map();
  resolveCacheKey = null;
  resolveCacheResult = null;
  listListeners.clear();
  snapshot = { revision: 0, loadFailed: false };
  loadedAtMs = 0;
  pausedPollReason = null;
  inFlight = null;
  retainCount = 0;
}
