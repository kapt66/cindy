import {
  parsePsbRemoteHostId,
  type PsbPendingWorkspaceReleaseInfo,
  type PsbPendingWorkspaceReleasesRetryResult,
} from '../../../shared/psb-remote-workspace';
import {
  psbBridgeHasMethod,
  tryGetPsbRemoteBridge,
  type PsbRemoteBridge,
} from '@/features/remote-workspace/bridge';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { createLogger } from '@/lib/logger';

const log = createLogger('psbOccupancyRelease');

export type PsbOccupancyReleaseReason =
  | 'session-deleted'
  | 'session-stopped'
  | 'app-quit';

export interface PsbOccupancyReleaseRecord {
  localSessionId: string | null;
  psbSessionId: string | null;
  reason: PsbOccupancyReleaseReason;
  enqueuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  dataOwnerId: string | null;
}

export interface PsbOccupancyReleaseDeps {
  getBridge?: () => PsbRemoteBridge | null;
  logWarn?: (message: string, error: unknown) => void;
}

export type PsbOccupancyReleaseOutcome =
  | 'released'
  | 'main-authority'
  | 'pending-port'
  | 'retained'
  | 'not-psb'
  | 'dropped';

const STORAGE_KEY = 'xdt.desktop.psb-session-release.v1';
const MAX_RECORDS = 32;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 5 * 60_000;

interface StoredLedger {
  records: readonly PsbOccupancyReleaseRecord[];
}

function currentOwnerId(): string | null {
  try {
    return getDataOwnerGeneration().dataOwnerId;
  } catch {
    return null;
  }
}

function readStorage(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(records: readonly PsbOccupancyReleaseRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ records } satisfies StoredLedger));
  } catch {
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseStoredRecord(value: unknown): PsbOccupancyReleaseRecord | null {
  if (!isRecord(value)) return null;
  const reason = value.reason;
  if (
    reason !== 'session-deleted'
    && reason !== 'session-stopped'
    && reason !== 'app-quit'
  ) {
    return null;
  }
  const localSessionId = typeof value.localSessionId === 'string' ? value.localSessionId : null;
  const psbSessionId = typeof value.psbSessionId === 'string' ? value.psbSessionId : null;
  if (!localSessionId && !psbSessionId) return null;
  return {
    localSessionId,
    psbSessionId,
    reason,
    enqueuedAt: typeof value.enqueuedAt === 'number' ? value.enqueuedAt : Date.now(),
    attempts: typeof value.attempts === 'number' && value.attempts >= 0 ? value.attempts : 0,
    nextAttemptAt: typeof value.nextAttemptAt === 'number' ? value.nextAttemptAt : 0,
    dataOwnerId: typeof value.dataOwnerId === 'string' ? value.dataOwnerId : null,
  };
}

function loadRecords(): PsbOccupancyReleaseRecord[] {
  const raw = readStorage();
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.records)) return [];
    return parsed.records
      .map(parseStoredRecord)
      .filter((record): record is PsbOccupancyReleaseRecord => record != null);
  } catch {
    return [];
  }
}

function recordKey(record: Pick<PsbOccupancyReleaseRecord, 'localSessionId' | 'psbSessionId'>): string {
  return record.localSessionId ?? `psb:${record.psbSessionId ?? ''}`;
}

function persist(records: readonly PsbOccupancyReleaseRecord[]): void {
  writeStorage(records.slice(0, MAX_RECORDS));
}

export function listPsbSessionReleases(): readonly PsbOccupancyReleaseRecord[] {
  return loadRecords();
}

export function psbOccupancyReleaseRecordOfSession(
  session: { id?: string | null; remoteHostId?: string | null } | null | undefined,
  reason: PsbOccupancyReleaseReason,
): PsbOccupancyReleaseRecord | null {
  if (!session) return null;
  const psbSessionId = parsePsbRemoteHostId(session.remoteHostId ?? null);
  if (!psbSessionId) return null;
  if (!session.id) return null;
  const now = Date.now();
  return {
    localSessionId: session.id,
    psbSessionId,
    reason,
    enqueuedAt: now,
    attempts: 0,
    nextAttemptAt: 0,
    dataOwnerId: currentOwnerId(),
  };
}

let bridgeOverride: (() => PsbRemoteBridge | null) | null = null;

function defaultBridge(): PsbRemoteBridge | null {
  return tryGetPsbRemoteBridge();
}

function resolveBridge(deps: PsbOccupancyReleaseDeps): PsbRemoteBridge | null {
  return (deps.getBridge ?? bridgeOverride ?? defaultBridge)();
}

export function psbMainOwnsSessionEndRelease(deps: PsbOccupancyReleaseDeps = {}): boolean {
  return psbBridgeHasMethod(resolveBridge(deps), 'releaseWorkspaceForSession');
}

function isTerminalReleaseFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('NOT_FOUND')
    || message.includes('WORKSPACE_OCCUPIED_BY_OTHER')
    || message.includes('AUTH_INVALID')
    || message.includes('AUTH_EXPIRED')
    || message.includes('AUTH_REQUIRED')
  );
}

function enqueuePsbSessionRelease(
  record: PsbOccupancyReleaseRecord | null,
): readonly PsbOccupancyReleaseRecord[] {
  if (!record) return loadRecords();
  const key = recordKey(record);
  const records = loadRecords();
  const existing = records.find((candidate) => recordKey(candidate) === key);
  const merged: PsbOccupancyReleaseRecord = {
    ...record,
    enqueuedAt: existing?.enqueuedAt ?? record.enqueuedAt,
    attempts: existing?.attempts ?? 0,
    nextAttemptAt: 0,
  };
  persist([merged, ...records.filter((candidate) => recordKey(candidate) !== key)]);
  return loadRecords();
}

function removeRecord(key: string): readonly PsbOccupancyReleaseRecord[] {
  const remaining = loadRecords().filter((record) => recordKey(record) !== key);
  persist(remaining);
  return remaining;
}

function bumpAttempt(record: PsbOccupancyReleaseRecord): void {
  const attempts = record.attempts + 1;
  const key = recordKey(record);
  const next = loadRecords().map((candidate) => (
    recordKey(candidate) === key
      ? {
          ...candidate,
          attempts,
          nextAttemptAt: Date.now() + Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS),
        }
      : candidate
  ));
  persist(next);
}

async function deliver(
  record: PsbOccupancyReleaseRecord,
  deps: PsbOccupancyReleaseDeps,
): Promise<PsbOccupancyReleaseOutcome> {
  const bridge = resolveBridge(deps);
  if (!bridge) return 'pending-port';
  if (!psbBridgeHasMethod(bridge, 'releaseWorkspaceForSession')) {
    return 'pending-port';
  }
  if (!record.localSessionId) {
    const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
    warn(
      '[psb] dropping a legacy release record without a local session id',
      new Error(
        `[PSB_RELEASE_DROPPED] psbSessionId=${
          record.psbSessionId ?? ''
        } reason=${record.reason} attempts=${record.attempts}`,
      ),
    );
    return 'dropped';
  }
  try {
    const result: unknown = await bridge.releaseWorkspaceForSession({
      sessionId: record.localSessionId,
      remoteHostId: record.psbSessionId ? `psb:${record.psbSessionId}` : null,
      reason: record.reason,
    });
    const wire = result && typeof result === 'object'
      ? (result as { ok?: unknown; reason?: unknown; failureCode?: unknown; message?: unknown })
      : null;
    if (wire?.reason === 'not-wired') {
      return 'pending-port';
    }
    if (wire?.ok === false) {
      const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
      warn(
        '[psb] main retained the workspace release failure for retry',
        new Error(
          `${typeof wire.failureCode === 'string' ? wire.failureCode : 'PSB_RELEASE_FAILED'}: ${
            typeof wire.message === 'string' ? wire.message : ''
          }`,
        ),
      );
    }
    return 'released';
  } catch (error) {
    if (isTerminalReleaseFailure(error)) {
      const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
      warn('[psb] workspace occupancy was already free; nothing to release', error);
      return 'released';
    }
    return 'retained';
  }
}

export async function releasePsbOccupancyForEndedSession(
  record: PsbOccupancyReleaseRecord | null,
  deps: PsbOccupancyReleaseDeps = {},
): Promise<PsbOccupancyReleaseOutcome> {
  if (!record) return 'not-psb';
  if (psbMainOwnsSessionEndRelease(deps)) {
    removeRecord(recordKey(record));
    return 'main-authority';
  }
  enqueuePsbSessionRelease(record);
  const outcome = await deliver(record, deps);
  if (outcome === 'released' || outcome === 'dropped') {
    removeRecord(recordKey(record));
    return outcome;
  }
  if (outcome === 'retained') {
    bumpAttempt(record);
    const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
    warn(
      '[psb] releasing workspace occupancy failed; queued for retry',
      new Error(`[PSB_RELEASE_${outcome.toUpperCase()}] ${record.localSessionId ?? record.psbSessionId ?? ''}`),
    );
  }
  return outcome;
}

export async function flushPsbSessionReleases(
  deps: PsbOccupancyReleaseDeps = {},
): Promise<{ attempted: number; released: number; retained: number }> {
  const owner = currentOwnerId();
  const now = Date.now();
  const due = loadRecords().filter((record) => (
    (!record.dataOwnerId || record.dataOwnerId === owner)
    && record.nextAttemptAt <= now
  ));
  let released = 0;
  let retained = 0;
  for (const record of due) {
    const outcome = await deliver(record, deps);
    if (outcome === 'released' || outcome === 'dropped') {
      removeRecord(recordKey(record));
      released += 1;
    } else {
      bumpAttempt(record);
      retained += 1;
    }
  }
  return { attempted: due.length, released, retained };
}

let mainPendingReleases: readonly PsbPendingWorkspaceReleaseInfo[] = [];
const mainPendingListeners = new Set<() => void>();

function setMainPendingReleases(next: readonly PsbPendingWorkspaceReleaseInfo[]): void {
  mainPendingReleases = next;
  for (const listener of [...mainPendingListeners]) {
    try {
      listener();
    } catch {
    }
  }
}

subscribeDataOwnerGeneration(() => {
  if (mainPendingReleases.length === 0) return;
  setMainPendingReleases([]);
});

export function listPendingWorkspaceReleasesFromMain(): readonly PsbPendingWorkspaceReleaseInfo[] {
  return mainPendingReleases;
}

export function subscribePendingWorkspaceReleases(listener: () => void): () => void {
  mainPendingListeners.add(listener);
  return () => {
    mainPendingListeners.delete(listener);
  };
}

export async function refreshPendingWorkspaceReleases(
  deps: PsbOccupancyReleaseDeps = {},
): Promise<readonly PsbPendingWorkspaceReleaseInfo[]> {
  const bridge = (deps.getBridge ?? bridgeOverride ?? defaultBridge)();
  if (!psbBridgeHasMethod(bridge, 'pendingWorkspaceReleases')) return mainPendingReleases;
  const owner = getDataOwnerGeneration();
  try {
    const snapshot = await bridge.pendingWorkspaceReleases();
    if (!isDataOwnerGenerationCurrent(owner)) return mainPendingReleases;
    setMainPendingReleases(snapshot.releases);
  } catch (error) {
    if (!isDataOwnerGenerationCurrent(owner)) return mainPendingReleases;
    const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
    warn('[psb] reading the pending workspace releases failed', error);
  }
  return mainPendingReleases;
}

export async function retryPendingWorkspaceReleasesInMain(
  deps: PsbOccupancyReleaseDeps = {},
): Promise<PsbPendingWorkspaceReleasesRetryResult | null> {
  const bridge = (deps.getBridge ?? bridgeOverride ?? defaultBridge)();
  if (!psbBridgeHasMethod(bridge, 'retryPendingWorkspaceReleases')) return null;
  const owner = getDataOwnerGeneration();
  try {
    const result = await bridge.retryPendingWorkspaceReleases();
    if (!isDataOwnerGenerationCurrent(owner)) return null;
    setMainPendingReleases(result.releases);
    return result;
  } catch (error) {
    if (!isDataOwnerGenerationCurrent(owner)) return null;
    const warn = deps.logWarn ?? ((message: string, cause: unknown) => log.warn(message, cause));
    warn('[psb] retrying the pending workspace releases failed', error);
    return null;
  }
}

export function watchPendingWorkspaceReleases(
  deps: PsbOccupancyReleaseDeps = {},
): () => void {
  const bridge = (deps.getBridge ?? bridgeOverride ?? defaultBridge)();
  if (!psbBridgeHasMethod(bridge, 'onPendingWorkspaceReleasesChanged')) {
    return () => undefined;
  }
  const unsubscribeBridge = bridge.onPendingWorkspaceReleasesChanged((event, ownerStamp?: unknown) => {
    const stamp = ownerStamp ?? (event as { ownerStamp?: unknown } | null)?.ownerStamp;
    if (!isDataOwnerPushCurrent(stamp)) return;
    setMainPendingReleases(event.releases);
  });
  const unsubscribeOwner = subscribeDataOwnerGeneration(() => {
    void refreshPendingWorkspaceReleases(deps).catch(() => undefined);
  });
  void refreshPendingWorkspaceReleases(deps).catch(() => undefined);
  return () => {
    unsubscribeBridge();
    unsubscribeOwner();
  };
}

export const __testing = {
  setBridge(getter: (() => PsbRemoteBridge | null) | null): void {
    bridgeOverride = getter;
  },
  storageKey: STORAGE_KEY,
  reset(): void {
    mainPendingReleases = [];
    mainPendingListeners.clear();
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
    }
  },
};


