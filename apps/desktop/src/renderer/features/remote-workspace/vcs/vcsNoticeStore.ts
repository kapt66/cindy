import { useEffect, useMemo, useSyncExternalStore } from 'react';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import type { PsbRemoteBridge } from '../bridge';
import { tryGetPsbRemoteBridge } from '../bridge';
import type {
  PsbWorkspaceVcsNoticeEvent,
  WorkspaceVcsNotice,
  WorkspaceVcsOperation,
} from '../../../../shared/psb-workspace-vcs';

export interface WorkspaceVcsNoticeState {
  readonly workspaceId: string;
  readonly operation: WorkspaceVcsOperation;
  readonly notice: WorkspaceVcsNotice;
  readonly revision: number;
  readonly workspaceLabel: string | null;
}

interface WorkspaceVcsNoticeEntry {
  readonly workspaceId: string;
  readonly operation: WorkspaceVcsOperation;
  readonly notice: WorkspaceVcsNotice;
}

const entries = new Map<string, WorkspaceVcsNoticeEntry>();
const workspaceRevisions = new Map<string, number>();
const workspaceLabels = new Map<string, string>();
const listeners = new Set<() => void>();

const MAX_WORKSPACE_LABELS = 64;

let revisionCounter = 0;

let snapshot: readonly WorkspaceVcsNoticeState[] = [];

subscribeDataOwnerGeneration(() => {
  entries.clear();
  workspaceRevisions.clear();
  workspaceLabels.clear();
  revisionCounter += 1;
  notifyListeners();
});

function buildSnapshot(): readonly WorkspaceVcsNoticeState[] {
  return Object.freeze(
    [...entries.values()].map((entry) => ({
      ...entry,
      revision: workspaceRevisions.get(entry.workspaceId) ?? 0,
      workspaceLabel: workspaceLabels.get(entry.workspaceId) ?? null,
    })),
  );
}

function notifyListeners(): void {
  snapshot = buildSnapshot();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
    }
  }
}

function bumpRevision(workspaceId: string): void {
  revisionCounter += 1;
  workspaceRevisions.set(workspaceId, revisionCounter);
}

function setEntry(
  workspaceId: string,
  operation: WorkspaceVcsOperation,
  notice: WorkspaceVcsNotice,
): void {
  entries.delete(workspaceId);
  entries.set(workspaceId, { workspaceId, operation, notice });
  bumpRevision(workspaceId);
}

export function ingestWorkspaceVcsNoticeEvent(
  event: PsbWorkspaceVcsNoticeEvent | null | undefined,
  ownerStamp?: unknown,
): void {
  if (!isDataOwnerPushCurrent(ownerStamp)) return;
  if (!event || typeof event.workspaceId !== 'string' || !event.workspaceId) return;
  if (event.notice) {
    setEntry(event.workspaceId, event.operation, event.notice);
    notifyListeners();
    return;
  }
  entries.delete(event.workspaceId);
  bumpRevision(event.workspaceId);
  notifyListeners();
}

export function readWorkspaceVcsNoticeState(
  workspaceId: string | null | undefined,
): WorkspaceVcsNoticeState | null {
  if (!workspaceId) return null;
  const entry = entries.get(workspaceId);
  if (!entry) return null;
  return {
    ...entry,
    revision: workspaceRevisions.get(workspaceId) ?? 0,
    workspaceLabel: workspaceLabels.get(workspaceId) ?? null,
  };
}

export function readWorkspaceVcsNoticeStates(): readonly WorkspaceVcsNoticeState[] {
  return snapshot;
}

export function readLatestWorkspaceVcsNoticeState(): WorkspaceVcsNoticeState | null {
  return snapshot.length > 0 ? snapshot[snapshot.length - 1]! : null;
}

export function subscribeWorkspaceVcsNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function rememberWorkspaceVcsNoticeWorkspaceLabel(
  workspaceId: string | null | undefined,
  label: string | null | undefined,
): void {
  const id = workspaceId?.trim();
  const text = label?.trim();
  if (!id || !text) return;
  if (workspaceLabels.get(id) === text) return;
  workspaceLabels.delete(id);
  workspaceLabels.set(id, text);
  while (workspaceLabels.size > MAX_WORKSPACE_LABELS) {
    const oldest = workspaceLabels.keys().next();
    if (oldest.done) break;
    workspaceLabels.delete(oldest.value);
  }
  if (entries.has(id)) notifyListeners();
}

export function clearWorkspaceVcsNoticeState(workspaceId: string): void {
  const id = workspaceId.trim();
  if (!id) return;
  const removed = entries.delete(id);
  bumpRevision(id);
  if (removed) notifyListeners();
}

export function resetWorkspaceVcsNoticeStoreForTest(): void {
  entries.clear();
  workspaceRevisions.clear();
  workspaceLabels.clear();
  listeners.clear();
  bridgeSubscription?.unsubscribe();
  bridgeSubscription = null;
  bridgeSubscribers = 0;
  revisionCounter = 0;
  snapshot = Object.freeze([]);
}

let bridgeSubscription: { readonly unsubscribe: () => void } | null = null;
let bridgeSubscribers = 0;

const NOOP_RELEASE = (): void => undefined;

export function ensureWorkspaceVcsNoticeBridge(bridge?: PsbRemoteBridge | null): () => void {
  const target = bridge ?? tryGetPsbRemoteBridge();
  if (!target || typeof target.onWorkspaceVcsNotice !== 'function') return NOOP_RELEASE;
  if (!bridgeSubscription) {
    try {
      bridgeSubscription = {
        unsubscribe: target.onWorkspaceVcsNotice((event) => {
          ingestWorkspaceVcsNoticeEvent(event);
        }),
      };
    } catch {
      bridgeSubscription = null;
      return NOOP_RELEASE;
    }
  }
  bridgeSubscribers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    bridgeSubscribers = Math.max(0, bridgeSubscribers - 1);
    if (bridgeSubscribers > 0) return;
    bridgeSubscription?.unsubscribe();
    bridgeSubscription = null;
  };
}

export async function hydrateWorkspaceVcsNotice(
  workspaceId: string,
  bridge?: PsbRemoteBridge | null,
): Promise<WorkspaceVcsNotice | null> {
  const id = workspaceId.trim();
  if (!id) return null;
  const target = bridge ?? tryGetPsbRemoteBridge();
  if (!target || typeof target.workspaceVcsNotice !== 'function') return null;
  const startedRevision = workspaceRevisions.get(id) ?? 0;
  const owner = getDataOwnerGeneration();
  try {
    const result = await target.workspaceVcsNotice({ workspaceId: id });
    if (!isDataOwnerGenerationCurrent(owner)) {
      return null;
    }
    if ((workspaceRevisions.get(id) ?? 0) !== startedRevision) {
      return readWorkspaceVcsNoticeState(id)?.notice ?? null;
    }
    const notice = result?.notice ?? null;
    if (!notice) {
      clearWorkspaceVcsNoticeState(id);
      return null;
    }
    const existing = entries.get(id);
    setEntry(id, existing?.operation ?? 'ensure', notice);
    notifyListeners();
    return notice;
  } catch {
    return null;
  }
}

export function useWorkspaceVcsNotice(
  workspaceId: string | null | undefined,
): WorkspaceVcsNoticeState | null {
  const all = useSyncExternalStore(
    subscribeWorkspaceVcsNotices,
    readWorkspaceVcsNoticeStates,
    readWorkspaceVcsNoticeStates,
  );
  useEffect(() => ensureWorkspaceVcsNoticeBridge(), []);
  useEffect(() => {
    if (workspaceId && !entries.has(workspaceId)) void hydrateWorkspaceVcsNotice(workspaceId);
  }, [workspaceId]);
  return useMemo(
    () => all.find((entry) => entry.workspaceId === workspaceId) ?? null,
    [all, workspaceId],
  );
}

export function useWorkspaceVcsNotices(
  workspaceId?: string | null,
): readonly WorkspaceVcsNoticeState[] {
  const all = useSyncExternalStore(
    subscribeWorkspaceVcsNotices,
    readWorkspaceVcsNoticeStates,
    readWorkspaceVcsNoticeStates,
  );
  useEffect(() => ensureWorkspaceVcsNoticeBridge(), []);
  return useMemo(
    () => (workspaceId ? all.filter((entry) => entry.workspaceId === workspaceId) : all),
    [all, workspaceId],
  );
}
