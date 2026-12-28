import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { createLogger } from '@/lib/logger';

import type { PsbRemoteBridge } from '../bridge';
import { readPsbFailure, type PsbFailureInfo } from '../dialog/psbFailure';

const log = createLogger('RemoteWorkspaceRelease');

export const PSB_PENDING_RELEASE_NOTICE_KEY = 'remoteWorkspace.draft.releasePending';

export const PSB_PENDING_RELEASE_RETAINED_KEY = 'remoteWorkspace.draft.releaseRetained';

const MAX_PENDING_RELEASES = 16;

export interface PsbPendingReleaseEntry {
  readonly workspaceId: string;
  readonly firstFailedAt: number;
  readonly lastFailedAt: number;
  readonly attempts: number;
  readonly failure: PsbFailureInfo;
}

let entries: readonly PsbPendingReleaseEntry[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

subscribeDataOwnerGeneration(() => {
  if (entries.length === 0) return;
  entries = [];
  emit();
});

export function listPsbPendingReleases(): readonly PsbPendingReleaseEntry[] {
  return entries;
}

export function subscribePsbPendingReleases(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordPsbPendingRelease(workspaceId: string, error: unknown): void {
  const id = workspaceId.trim();
  if (!id) return;
  const now = Date.now();
  const previous = entries.find((entry) => entry.workspaceId === id);
  const next: PsbPendingReleaseEntry = {
    workspaceId: id,
    firstFailedAt: previous?.firstFailedAt ?? now,
    lastFailedAt: now,
    attempts: (previous?.attempts ?? 0) + 1,
    failure: readPsbFailure(error),
  };
  const withoutPrevious = entries.filter((entry) => entry.workspaceId !== id);
  entries = [next, ...withoutPrevious].slice(0, MAX_PENDING_RELEASES);
  emit();
}

export function clearPsbPendingRelease(workspaceId: string): void {
  const id = workspaceId.trim();
  if (!id || !entries.some((entry) => entry.workspaceId === id)) return;
  entries = entries.filter((entry) => entry.workspaceId !== id);
  emit();
}

export async function releasePsbWorkspaceOccupancy(
  bridge: PsbRemoteBridge | null,
  workspaceId: string,
  reason: string,
): Promise<boolean> {
  if (!bridge) {
    recordPsbPendingRelease(workspaceId, null);
    return false;
  }
  const owner = getDataOwnerGeneration();
  try {
    await bridge.releaseWorkspace({ workspaceId });
    if (!isDataOwnerGenerationCurrent(owner)) return true;
    clearPsbPendingRelease(workspaceId);
    return true;
  } catch (error) {
    if (!isDataOwnerGenerationCurrent(owner)) return false;
    recordPsbPendingRelease(workspaceId, error);
    log.warn(`psb: release workspace failed (${reason}); user may still hold the lock`, error);
    return false;
  }
}

export async function retryPsbPendingReleases(
  getBridge: () => PsbRemoteBridge | null,
): Promise<readonly string[]> {
  const bridge = getBridge();
  if (!bridge) return entries.map((entry) => entry.workspaceId);
  const owner = getDataOwnerGeneration();
  const pending = [...entries];
  for (const entry of pending) {
    if (!isDataOwnerGenerationCurrent(owner)) return [];
    try {
      await bridge.releaseWorkspace({ workspaceId: entry.workspaceId });
      if (!isDataOwnerGenerationCurrent(owner)) return [];
      clearPsbPendingRelease(entry.workspaceId);
    } catch (error) {
      if (!isDataOwnerGenerationCurrent(owner)) return [];
      recordPsbPendingRelease(entry.workspaceId, error);
      log.warn('psb: retry release workspace failed', error);
    }
  }
  return entries.map((entry) => entry.workspaceId);
}

export function resetPsbPendingReleasesForTest(): void {
  entries = [];
  listeners.clear();
}
