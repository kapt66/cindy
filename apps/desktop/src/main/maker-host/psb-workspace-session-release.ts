import {
  parsePsbRemoteHostId,
  type PsbPendingWorkspaceReleaseInfo,
  type PsbRemoteFailure,
  type PsbSessionReleaseReason,
  type PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace.js';
import { onAppSessionInvalidated, onAppSessionStable } from '../appSessionState.js';

export type { PsbSessionReleaseReason };

export type PsbWorkspaceReleaseOutcome =
  | {
      readonly ok: true;
      readonly released: boolean;
      readonly reason: 'not-psb' | 'not-wired' | 'not-held' | 'released' | 'workspace-in-use';
    }
  | {
      readonly ok: false;
      readonly code: 'PSB_RELEASE_FAILED';
      readonly message: string;
      readonly failureCode: string | null;
    };

export type PsbPendingWorkspaceRelease = PsbPendingWorkspaceReleaseInfo;

export interface PsbActiveSessionRef {
  readonly sessionId: string;
  readonly psbSessionId: string;
}

export interface PsbWorkspaceReleaseLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbWorkspaceReleasePorts {
  readSessionStatus(psbSessionId: string): Promise<PsbSessionStatusResult>;
  releaseWorkspace(workspaceId: string): Promise<void>;
  invalidateSessionStatus(psbSessionId: string): void;
  invalidateWorkspaceLock?(workspaceId: string): void;
  releaseTransports(input: { sessionId: string; remoteHostId: string }): Promise<void>;
  listActivePsbSessions?(): Promise<ReadonlyArray<PsbActiveSessionRef>>;
  workspaceIdForPsbSession?(psbSessionId: string): string | null;
  currentDataOwnerScope?(): string | null;
  log: PsbWorkspaceReleaseLogger;
  now?(): number;
}

export interface PsbWorkspaceReleaseRequest {
  readonly sessionId: string;
  readonly remoteHostId: string | null | undefined;
  readonly reason: PsbSessionReleaseReason;
}

export interface PsbWorkspaceReleaseOptions {
  readonly ignoreOtherActiveSessions?: boolean;
}

const MAX_PENDING = 64;

interface StoredPendingRelease {
  readonly localSessionId: string;
  readonly info: PsbPendingWorkspaceReleaseInfo;
  readonly dataOwnerScope: string | null;
}

let ports: PsbWorkspaceReleasePorts | null = null;
const pending = new Map<string, StoredPendingRelease>();

type PendingReleasesListener = (releases: readonly PsbPendingWorkspaceRelease[]) => void;
const pendingListeners = new Set<PendingReleasesListener>();

export function onPendingWorkspaceReleasesChanged(
  listener: PendingReleasesListener,
): () => void {
  pendingListeners.add(listener);
  return () => {
    pendingListeners.delete(listener);
  };
}

function notifyPendingChanged(): void {
  if (pendingListeners.size === 0) return;
  const snapshot = listPendingWorkspaceReleases();
  for (const listener of [...pendingListeners]) {
    try {
      listener(snapshot);
    } catch {
    }
  }
}

export function installPsbWorkspaceReleasePorts(next: PsbWorkspaceReleasePorts | null): void {
  ports = next;
}

export function resetPsbWorkspaceReleaseForTests(): void {
  ports = null;
  pending.clear();
  pendingListeners.clear();
}

export function listPendingWorkspaceReleases(): PsbPendingWorkspaceRelease[] {
  if (!ports?.currentDataOwnerScope) {
    return [...pending.values()].map((entry) => entry.info);
  }
  const scope = currentOwnerScope(ports);
  if (scope === null) return [];
  const results: PsbPendingWorkspaceRelease[] = [];
  for (const entry of pending.values()) {
    if (entry.dataOwnerScope === scope) {
      results.push(entry.info);
    }
  }
  return results;
}

export function hasPendingWorkspaceRelease(key: string): boolean {
  return pending.has(key);
}

export function clearPendingWorkspaceReleases(): void {
  if (pending.size === 0) return;
  pending.clear();
  notifyPendingChanged();
}

function failureCodeOf(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const failure = (error as { failure?: unknown }).failure as PsbRemoteFailure | undefined;
  if (failure && typeof failure.code === 'string') return failure.code;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

const TERMINAL_MISSING_FAILURE_CODES = new Set(['NOT_FOUND', 'FORBIDDEN']);

const TERMINAL_RELEASE_FAILURE_CODES = new Set([
  ...TERMINAL_MISSING_FAILURE_CODES,
  'WORKSPACE_OCCUPIED_BY_OTHER',
]);

function pendingKey(request: Pick<PsbWorkspaceReleaseRequest, 'sessionId' | 'reason'>): string {
  return `${request.sessionId}\0${request.reason}`;
}

function currentOwnerScope(wired: PsbWorkspaceReleasePorts): string | null {
  try {
    return wired.currentDataOwnerScope?.() ?? null;
  } catch {
    return null;
  }
}

function recordPendingFailure(input: {
  key: string;
  request: PsbWorkspaceReleaseRequest;
  failureCode: string | null;
  message: string;
  workspaceId: string | null;
  now: number;
  wired: PsbWorkspaceReleasePorts;
}): StoredPendingRelease {
  const { key, request, wired } = input;
  const previous = pending.get(key);
  const psbSessionId = parsePsbRemoteHostId(request.remoteHostId) ?? '';
  const entry: StoredPendingRelease = {
    localSessionId: request.sessionId,
    info: {
      key,
      psbSessionId,
      remoteHostId: request.remoteHostId ?? '',
      workspaceId: input.workspaceId ?? previous?.info.workspaceId ?? null,
      reason: request.reason,
      attempt: (previous?.info.attempt ?? 0) + 1,
      lastError: input.message,
      failureCode: input.failureCode,
      updatedAt: input.now,
    },
    dataOwnerScope: previous?.dataOwnerScope ?? currentOwnerScope(wired),
  };
  pending.set(key, entry);
  while (pending.size > MAX_PENDING) {
    const oldest = pending.keys().next();
    if (oldest.done) break;
    pending.delete(oldest.value);
  }
  notifyPendingChanged();
  return entry;
}

function rewritePendingFailure(input: {
  key: string;
  previous: StoredPendingRelease;
  failureCode: string | null;
  message: string;
  workspaceId: string | null;
  now: number;
}): StoredPendingRelease {
  const entry: StoredPendingRelease = {
    localSessionId: input.previous.localSessionId,
    info: {
      ...input.previous.info,
      workspaceId: input.workspaceId ?? input.previous.info.workspaceId,
      attempt: input.previous.info.attempt + 1,
      lastError: input.message,
      failureCode: input.failureCode,
      updatedAt: input.now,
    },
    dataOwnerScope: input.previous.dataOwnerScope,
  };
  pending.set(input.key, entry);
  notifyPendingChanged();
  return entry;
}

function dropPending(key: string): boolean {
  const removed = pending.delete(key);
  if (removed) notifyPendingChanged();
  return removed;
}

interface WorkspaceInUseCheck {
  readonly inUse: boolean;
  readonly checked: 'no-other-active' | 'mapping' | 'session-status' | 'unknown';
}

async function workspaceInUseByOtherActiveSession(
  wired: PsbWorkspaceReleasePorts,
  workspaceId: string,
  self: { readonly sessionId: string; readonly psbSessionId: string },
): Promise<WorkspaceInUseCheck> {
  if (!wired.listActivePsbSessions) return { inUse: false, checked: 'unknown' };
  let siblings: ReadonlyArray<PsbActiveSessionRef>;
  try {
    siblings = await wired.listActivePsbSessions();
  } catch (error) {
    wired.log.warn('psb workspace release: listing active psb tasks failed; keeping the workspace lock', {
      workspaceId,
      sessionId: self.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { inUse: true, checked: 'unknown' };
  }
  let checked: WorkspaceInUseCheck['checked'] = 'no-other-active';
  for (const sibling of siblings) {
    if (sibling.sessionId === self.sessionId) continue;
    const mapped = wired.workspaceIdForPsbSession?.(sibling.psbSessionId) ?? null;
    if (mapped !== null) {
      checked = 'mapping';
      if (mapped === workspaceId) return { inUse: true, checked };
      continue;
    }
    try {
      const status = await wired.readSessionStatus(sibling.psbSessionId);
      checked = 'session-status';
      if (status.workspace.id === workspaceId) return { inUse: true, checked };
    } catch (error) {
      wired.log.warn(
        'psb workspace release: cannot verify whether another active task uses this workspace; keeping the lock',
        {
          workspaceId,
          sessionId: self.sessionId,
          siblingSessionId: sibling.sessionId,
          siblingPsbSessionId: sibling.psbSessionId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return { inUse: true, checked: 'unknown' };
    }
  }
  return { inUse: false, checked };
}

async function ledgerSessionActivity(
  wired: PsbWorkspaceReleasePorts,
  localSessionId: string,
): Promise<'ended' | 'active' | 'unknown'> {
  if (!wired.listActivePsbSessions) return 'ended';
  try {
    const active = await wired.listActivePsbSessions();
    return active.some((entry) => entry.sessionId === localSessionId) ? 'active' : 'ended';
  } catch {
    return 'unknown';
  }
}

async function releaseSessionTransports(
  wired: PsbWorkspaceReleasePorts,
  request: Pick<PsbWorkspaceReleaseRequest, 'sessionId' | 'remoteHostId'>,
): Promise<void> {
  await wired
    .releaseTransports({ sessionId: request.sessionId, remoteHostId: request.remoteHostId ?? '' })
    .catch(() => undefined);
}

export async function handleMekaPsbTerminalSessionStatus(
  request: Pick<PsbWorkspaceReleaseRequest, 'sessionId' | 'remoteHostId'>,
  status: 'archived' | 'deleted',
): Promise<void> {
  if (status === 'deleted') {
    await releasePsbWorkspaceForSession({ ...request, reason: 'session-deleted' });
    return;
  }
  const psbSessionId = parsePsbRemoteHostId(request.remoteHostId);
  const wired = ports;
  if (!psbSessionId || !wired) return;
  wired.invalidateSessionStatus(psbSessionId);
  await releaseSessionTransports(wired, request);
}

function knownWorkspaceIdFor(
  wired: PsbWorkspaceReleasePorts,
  psbSessionId: string,
): string | null {
  try {
    return wired.workspaceIdForPsbSession?.(psbSessionId) ?? null;
  } catch {
    return null;
  }
}

type AttemptResult =
  | { readonly kind: 'ok'; readonly outcome: PsbWorkspaceReleaseOutcome }
  | {
      readonly kind: 'failed';
      readonly message: string;
      readonly failureCode: string | null;
      readonly workspaceId: string | null;
    };

async function attemptRelease(input: {
  wired: PsbWorkspaceReleasePorts;
  psbSessionId: string;
  request: PsbWorkspaceReleaseRequest;
  options?: PsbWorkspaceReleaseOptions;
}): Promise<AttemptResult> {
  const { wired, psbSessionId, request, options } = input;
  let workspaceId: string | null = null;
  try {
    const status = await wired.readSessionStatus(psbSessionId);
    const workspace = status.workspace;
    workspaceId = workspace.id;
    if (!workspace.occupancy.occupied || !workspace.occupancy.byMe) {
      wired.invalidateSessionStatus(psbSessionId);
      await releaseSessionTransports(wired, request);
      return { kind: 'ok', outcome: { ok: true, released: false, reason: 'not-held' } };
    }
    if (!options?.ignoreOtherActiveSessions) {
      const use = await workspaceInUseByOtherActiveSession(wired, workspace.id, {
        sessionId: request.sessionId,
        psbSessionId,
      });
      if (use.inUse) {
        await releaseSessionTransports(wired, request);
        wired.log.info('psb workspace release skipped: another active task still uses the workspace', {
          sessionId: request.sessionId,
          psbSessionId,
          workspaceId: workspace.id,
          reason: request.reason,
          checked: use.checked,
        });
        return { kind: 'ok', outcome: { ok: true, released: false, reason: 'workspace-in-use' } };
      }
    }
    await wired.releaseWorkspace(workspace.id);
    wired.invalidateSessionStatus(psbSessionId);
    wired.invalidateWorkspaceLock?.(workspace.id);
    wired.log.info('psb workspace released at session end', {
      sessionId: request.sessionId,
      psbSessionId,
      workspaceId: workspace.id,
      reason: request.reason,
    });
    await releaseSessionTransports(wired, request);
    return { kind: 'ok', outcome: { ok: true, released: true, reason: 'released' } };
  } catch (error) {
    const failureCode = failureCodeOf(error);
    const message = error instanceof Error ? error.message : String(error);
    const resolvedWorkspaceId = workspaceId ?? knownWorkspaceIdFor(wired, psbSessionId);
    wired.log.warn('psb workspace release at session end failed (kept for retry)', {
      sessionId: request.sessionId,
      psbSessionId,
      workspaceId: resolvedWorkspaceId,
      reason: request.reason,
      failureCode,
      error: message,
    });
    return { kind: 'failed', message, failureCode, workspaceId: resolvedWorkspaceId };
  }
}

export async function releasePsbWorkspaceForSession(
  request: PsbWorkspaceReleaseRequest,
  options?: PsbWorkspaceReleaseOptions,
): Promise<PsbWorkspaceReleaseOutcome> {
  const psbSessionId = parsePsbRemoteHostId(request.remoteHostId);
  if (!psbSessionId) {
    return { ok: true, released: false, reason: 'not-psb' };
  }
  const wired = ports;
  if (!wired) {
    return { ok: true, released: false, reason: 'not-wired' };
  }
  if (request.reason === 'session-archived') {
    return { ok: true, released: false, reason: 'not-held' };
  }
  const now = wired.now ?? (() => Date.now());
  const key = pendingKey(request);
  const attempt = await attemptRelease({ wired, psbSessionId, request, options });
  if (attempt.kind === 'ok') {
    dropPending(key);
    return attempt.outcome;
  }
  recordPendingFailure({
    key,
    request,
    failureCode: attempt.failureCode,
    message: attempt.message,
    workspaceId: attempt.workspaceId,
    now: now(),
    wired,
  });
  return {
    ok: false,
    code: 'PSB_RELEASE_FAILED',
    message: attempt.message,
    failureCode: attempt.failureCode,
  };
}

async function retryPendingRelease(input: {
  key: string;
  entry: StoredPendingRelease;
  options?: PsbWorkspaceReleaseOptions;
}): Promise<boolean> {
  const { key, options } = input;
  const wired = ports;
  if (!wired) return false;
  const current = pending.get(key);
  if (!current) return true;
  const now = wired.now ?? (() => Date.now());

  const currentScope = currentOwnerScope(wired);
  if (
    current.dataOwnerScope !== null
    && currentScope !== null
    && current.dataOwnerScope !== currentScope
  ) {
    dropPending(key);
    wired.log.warn('psb pending workspace release dropped at an account boundary', {
      key,
      psbSessionId: current.info.psbSessionId,
      attribution: 'owner-changed',
    });
    return true;
  }

  const request: PsbWorkspaceReleaseRequest = {
    sessionId: current.localSessionId,
    remoteHostId: current.info.remoteHostId || null,
    reason: current.info.reason,
  };

  const ledgersActivity = await ledgerSessionActivity(wired, current.localSessionId);
  if (ledgersActivity === 'active') {
    dropPending(key);
    wired.log.info('psb pending workspace release resolved: the session is active again', {
      key,
      sessionId: current.localSessionId,
      psbSessionId: current.info.psbSessionId,
      workspaceId: current.info.workspaceId,
    });
    return true;
  }
  if (ledgersActivity === 'unknown') {
    wired.log.warn(
      'psb pending workspace release kept: cannot verify whether the session is active again',
      { key, sessionId: current.localSessionId, psbSessionId: current.info.psbSessionId },
    );
    return false;
  }

  if (current.info.workspaceId) {
    const workspaceId = current.info.workspaceId;
    if (!options?.ignoreOtherActiveSessions) {
      const use = await workspaceInUseByOtherActiveSession(wired, workspaceId, {
        sessionId: request.sessionId,
        psbSessionId: current.info.psbSessionId,
      });
      if (use.inUse) {
        if (use.checked === 'unknown') {
          wired.log.warn(
            'psb pending workspace release kept: cannot verify whether another active task uses the workspace',
            { key, workspaceId, checked: use.checked },
          );
          return false;
        }
        await releaseSessionTransports(wired, request);
        dropPending(key);
        wired.log.info('psb pending workspace release resolved: the workspace is used by another active task', {
          key,
          workspaceId,
          checked: use.checked,
        });
        return true;
      }
    }
    try {
      await wired.releaseWorkspace(workspaceId);
      wired.invalidateSessionStatus(current.info.psbSessionId);
      wired.invalidateWorkspaceLock?.(workspaceId);
      await releaseSessionTransports(wired, request);
      dropPending(key);
      wired.log.info('psb pending workspace release retried by workspace id', {
        key,
        workspaceId,
        attempt: current.info.attempt + 1,
      });
      return true;
    } catch (error) {
      const failureCode = failureCodeOf(error);
      const message = error instanceof Error ? error.message : String(error);
      if (failureCode && TERMINAL_RELEASE_FAILURE_CODES.has(failureCode)) {
        dropPending(key);
        wired.log.warn('psb pending workspace release dropped: attribution=workspace-unavailable', {
          key,
          workspaceId,
          failureCode,
          attribution: failureCode === 'WORKSPACE_OCCUPIED_BY_OTHER' ? 'occupied-by-other' : 'workspace-missing',
          error: message,
        });
        return true;
      }
      rewritePendingFailure({
        key,
        previous: current,
        failureCode,
        message,
        workspaceId,
        now: now(),
      });
      return false;
    }
  }

  const attempt = await attemptRelease({
    wired,
    psbSessionId: current.info.psbSessionId,
    request,
    options,
  });
  if (attempt.kind === 'ok') {
    dropPending(key);
    return true;
  }
  if (attempt.failureCode && TERMINAL_MISSING_FAILURE_CODES.has(attempt.failureCode)) {
    dropPending(key);
    wired.log.warn('psb pending workspace release evicted: attribution=session-missing', {
      key,
      psbSessionId: current.info.psbSessionId,
      failureCode: attempt.failureCode,
      error: attempt.message,
    });
    return true;
  }
  rewritePendingFailure({
    key,
    previous: current,
    failureCode: attempt.failureCode,
    message: attempt.message,
    workspaceId: attempt.workspaceId,
    now: now(),
  });
  return false;
}

export async function retryPendingWorkspaceReleases(
  options?: PsbWorkspaceReleaseOptions,
): Promise<{
  attempted: number;
  released: number;
  failed: number;
}> {
  const snapshot = [...pending.entries()];
  let released = 0;
  let failed = 0;
  for (const [key, entry] of snapshot) {
    const resolved = await retryPendingRelease({ key, entry, options });
    if (resolved) released += 1;
    else failed += 1;
  }
  return { attempted: snapshot.length, released, failed };
}

export async function releaseActivePsbWorkspacesForQuit(input: {
  listActiveSessions(): Promise<ReadonlyArray<{
    readonly sessionId: string;
    readonly remoteHostId: string | null;
  }>>;
}): Promise<{ attempted: number; released: number; failed: number }> {
  if (!ports) return { attempted: 0, released: 0, failed: 0 };
  let sessions: ReadonlyArray<{ sessionId: string; remoteHostId: string | null }>;
  try {
    sessions = await input.listActiveSessions();
  } catch {
    return { attempted: 0, released: 0, failed: 0 };
  }
  const targets = sessions.filter((entry) => parsePsbRemoteHostId(entry.remoteHostId) !== null);
  const outcomes = await Promise.all(targets.map((entry) => releasePsbWorkspaceForSession({
    sessionId: entry.sessionId,
    remoteHostId: entry.remoteHostId,
    reason: 'app-quit',
  }, { ignoreOtherActiveSessions: true })));
  let released = 0;
  let failed = 0;
  for (const outcome of outcomes) {
    if (!outcome.ok) failed += 1;
    else if (outcome.released) released += 1;
  }
  return { attempted: targets.length, released, failed };
}

onAppSessionInvalidated(() => {
  notifyPendingChanged();
});

onAppSessionStable(() => {
  notifyPendingChanged();
});
