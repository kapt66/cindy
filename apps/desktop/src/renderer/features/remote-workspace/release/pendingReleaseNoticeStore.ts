import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  listPendingWorkspaceReleasesFromMain,
  retryPendingWorkspaceReleasesInMain,
  subscribePendingWorkspaceReleases,
} from '@/features/cc-agent/psbOccupancyRelease';
import {
  psbFailureDescriptorForPsbCode,
  type PsbPendingWorkspaceReleaseInfo,
  type PsbPendingWorkspaceReleasesRetryResult,
} from '../../../../shared/psb-remote-workspace';
import type { PsbRemoteBridge } from '../bridge';
import { tryGetPsbRemoteBridge } from '../bridge';
import { psbFailureDiagnosticText } from '../dialog/psbFailure';
import type { PsbFailureLike } from '../psbFailureText';
import { stripPsbFailureCodePrefix } from '../psbFailureText';
import {
  clearPsbPendingRelease,
  listPsbPendingReleases,
  retryPsbPendingReleases,
  subscribePsbPendingReleases,
  type PsbPendingReleaseEntry,
} from '../draft/psbPendingReleaseLedger';

export type PendingReleaseNoticeSource = 'main' | 'workspace';

export interface PendingReleaseNoticeItem {
  readonly id: string;
  readonly source: PendingReleaseNoticeSource;
  readonly identity: string;
  readonly workspaceId: string | null;
  readonly attempts: number;
  readonly updatedAt: number;
  readonly failure: PsbFailureLike;
  readonly detail: string | null;
}

export interface PendingReleaseNoticeSnapshot {
  readonly items: readonly PendingReleaseNoticeItem[];
  readonly count: number;
  readonly fingerprint: string;
  readonly dismissed: boolean;
}

export interface PendingReleaseNoticeDeps {
  getBridge?: () => PsbRemoteBridge | null;
}

export interface PendingReleaseRetrySummary {
  readonly attempted: number;
  readonly released: number;
  readonly failed: number;
  readonly remaining: number;
  readonly mainRetryUnavailable: boolean;
}

function mainLedgerFailure(failureCode: string | null, detail: string | null): PsbFailureLike {
  const rawCode = failureCode?.trim() || null;
  if (!rawCode) return { code: null, message: detail };
  const descriptor = psbFailureDescriptorForPsbCode(rawCode);
  if (!descriptor) return { code: rawCode, message: detail };
  return { code: null, messageKey: descriptor.messageKey, message: detail };
}

function mainItem(entry: PsbPendingWorkspaceReleaseInfo): PendingReleaseNoticeItem {
  const detail = stripPsbFailureCodePrefix(entry.lastError ?? '');
  return {
    id: `session:${entry.key}`,
    source: 'main',
    identity: entry.psbSessionId || entry.remoteHostId,
    workspaceId: entry.workspaceId?.trim() || null,
    attempts: entry.attempt,
    updatedAt: entry.updatedAt,
    failure: mainLedgerFailure(entry.failureCode, detail || null),
    detail: detail || null,
  };
}

function workspaceItem(entry: PsbPendingReleaseEntry): PendingReleaseNoticeItem {
  return {
    id: `workspace:${entry.workspaceId}`,
    source: 'workspace',
    identity: entry.workspaceId,
    workspaceId: entry.workspaceId,
    attempts: entry.attempts,
    updatedAt: entry.lastFailedAt,
    failure: entry.failure,
    detail: psbFailureDiagnosticText(entry.failure),
  };
}

export function mergePendingReleaseNoticeItems(
  mainReleases: readonly PsbPendingWorkspaceReleaseInfo[],
  workspaceReleases: readonly PsbPendingReleaseEntry[],
): readonly PendingReleaseNoticeItem[] {
  const mainItems = mainReleases.map(mainItem);
  const representativeByWorkspace = new Map<string, PendingReleaseNoticeItem>();
  for (const item of mainItems) {
    if (!item.workspaceId) continue;
    const current = representativeByWorkspace.get(item.workspaceId);
    if (!current || item.updatedAt > current.updatedAt) {
      representativeByWorkspace.set(item.workspaceId, item);
    }
  }

  const items: PendingReleaseNoticeItem[] = [];
  const seenIds = new Set<string>();
  const coveredWorkspaces = new Set<string>();
  for (const item of mainItems) {
    if (seenIds.has(item.id)) continue;
    if (item.workspaceId) {
      if (coveredWorkspaces.has(item.workspaceId)) continue;
      if (representativeByWorkspace.get(item.workspaceId)?.id !== item.id) continue;
      coveredWorkspaces.add(item.workspaceId);
    }
    seenIds.add(item.id);
    items.push(item);
  }
  for (const entry of workspaceReleases) {
    const item = workspaceItem(entry);
    if (seenIds.has(item.id)) continue;
    if (item.workspaceId && coveredWorkspaces.has(item.workspaceId)) continue;
    seenIds.add(item.id);
    if (item.workspaceId) coveredWorkspaces.add(item.workspaceId);
    items.push(item);
  }
  return items;
}

function fingerprintOf(items: readonly PendingReleaseNoticeItem[]): string {
  return items
    .map((item) => `${item.id}#${item.attempts}#${item.updatedAt}`)
    .sort()
    .join('|');
}

let cachedSnapshot: PendingReleaseNoticeSnapshot | null = null;
let dismissedFingerprint: string | null = null;
const listeners = new Set<() => void>();
let sourceRelease: (() => void) | null = null;

function invalidatePendingReleaseNotice(): void {
  cachedSnapshot = null;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
    }
  }
}

subscribeDataOwnerGeneration(() => {
  dismissedFingerprint = null;
  invalidatePendingReleaseNotice();
});

export function readPendingReleaseNoticeSnapshot(): PendingReleaseNoticeSnapshot {
  const items = mergePendingReleaseNoticeItems(
    listPendingWorkspaceReleasesFromMain(),
    listPsbPendingReleases(),
  );
  const fingerprint = fingerprintOf(items);
  const dismissed = items.length > 0 && dismissedFingerprint === fingerprint;
  const cached = cachedSnapshot;
  if (
    cached
    && cached.fingerprint === fingerprint
    && cached.count === items.length
    && cached.dismissed === dismissed
  ) {
    return cached;
  }
  cachedSnapshot = { items, count: items.length, fingerprint, dismissed };
  return cachedSnapshot;
}

export function subscribePendingReleaseNotice(listener: () => void): () => void {
  listeners.add(listener);
  if (!sourceRelease) {
    const releaseMain = subscribePendingWorkspaceReleases(invalidatePendingReleaseNotice);
    const releaseWorkspace = subscribePsbPendingReleases(invalidatePendingReleaseNotice);
    sourceRelease = () => {
      releaseMain();
      releaseWorkspace();
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    const release = sourceRelease;
    sourceRelease = null;
    release?.();
  };
}

export function dismissPendingReleaseNotice(): void {
  dismissedFingerprint = readPendingReleaseNoticeSnapshot().fingerprint;
  invalidatePendingReleaseNotice();
}

function mainLedgerWorkspaces(
  releases: readonly PsbPendingWorkspaceReleaseInfo[],
): ReadonlySet<string> {
  const workspaces = new Set<string>();
  for (const release of releases) {
    const workspaceId = release.workspaceId?.trim();
    if (workspaceId) workspaces.add(workspaceId);
  }
  return workspaces;
}

export async function retryPendingPsbReleasesEverywhere(
  deps: PendingReleaseNoticeDeps = {},
): Promise<PendingReleaseRetrySummary> {
  const owner = getDataOwnerGeneration();
  const mainBefore = listPendingWorkspaceReleasesFromMain();
  const workspaceBefore = listPsbPendingReleases();
  const mainResult: PsbPendingWorkspaceReleasesRetryResult | null =
    await retryPendingWorkspaceReleasesInMain(deps);
  if (!isDataOwnerGenerationCurrent(owner)) {
    return {
      attempted: mainResult?.attempted ?? 0,
      released: mainResult?.released ?? 0,
      failed: mainResult?.failed ?? 0,
      remaining: readPendingReleaseNoticeSnapshot().count,
      mainRetryUnavailable: mainResult === null,
    };
  }
  if (mainResult) {
    const coveredByMain = mainLedgerWorkspaces(mainBefore);
    for (const entry of workspaceBefore) {
      if (coveredByMain.has(entry.workspaceId)) clearPsbPendingRelease(entry.workspaceId);
    }
  }
  const workspaceTargets = listPsbPendingReleases();
  const bridge = (deps.getBridge ?? tryGetPsbRemoteBridge)();
  const workspaceRemaining = bridge
    ? await retryPsbPendingReleases(() => bridge)
    : workspaceTargets.map((entry) => entry.workspaceId);
  if (!isDataOwnerGenerationCurrent(owner)) {
    return {
      attempted: (mainResult?.attempted ?? 0) + (bridge ? workspaceTargets.length : 0),
      released: mainResult?.released ?? 0,
      failed: mainResult?.failed ?? 0,
      remaining: readPendingReleaseNoticeSnapshot().count,
      mainRetryUnavailable: mainResult === null,
    };
  }
  const workspaceReleased = bridge ? Math.max(0, workspaceTargets.length - workspaceRemaining.length) : 0;
  const workspaceFailed = bridge ? workspaceRemaining.length : 0;
  invalidatePendingReleaseNotice();
  return {
    attempted: (mainResult?.attempted ?? 0) + (bridge ? workspaceTargets.length : 0),
    released: (mainResult?.released ?? 0) + workspaceReleased,
    failed: (mainResult?.failed ?? 0) + workspaceFailed,
    remaining: readPendingReleaseNoticeSnapshot().count,
    mainRetryUnavailable: mainResult === null,
  };
}

export function resetPendingReleaseNoticeStoreForTest(): void {
  cachedSnapshot = null;
  dismissedFingerprint = null;
  listeners.clear();
  const release = sourceRelease;
  sourceRelease = null;
  release?.();
}
