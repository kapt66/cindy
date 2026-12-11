import { useSyncExternalStore } from 'react';

import type { InstalledGhost } from '../../shared/ghost';
import { installedGhostStoragePart } from '../../shared/pluginIdentity';
import {
  getDataOwnerGeneration, isDataOwnerPushCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration,
} from '../contexts/dataOwnerGeneration';

const EMPTY_GHOSTS: InstalledGhost[] = [];
const STARTUP_RETRY_DELAYS_MS = [250, 1_000] as const;
let cache: { owner: DataOwnerGeneration; ghosts: InstalledGhost[] } | undefined;
const storeListeners = new Set<() => void>();
let unsubscribeChanged: (() => void) | undefined;
let unsubscribeOwner: (() => void) | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function publish(owner: DataOwnerGeneration, ghosts: InstalledGhost[]): void {
  const changed = cache?.ghosts !== ghosts;
  cache = { owner, ghosts };
  if (changed) storeListeners.forEach((cb) => cb());
}

function loadGhosts(owner: DataOwnerGeneration, attempt: number, notify: boolean): InstalledGhost[] {
  const bridge = globalThis.window?.electronAPI?.ghosts;
  let ghosts = EMPTY_GHOSTS;
  if (bridge?.listSync) {
    try {
      const list = bridge.listSync()?.ghosts;
      if (Array.isArray(list) && list.length > 0) ghosts = list;
    } catch {
    }
    const delay = STARTUP_RETRY_DELAYS_MS[attempt];
    if (ghosts === EMPTY_GHOSTS && delay !== undefined) {
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        if (owner === getDataOwnerGeneration()) loadGhosts(owner, attempt + 1, true);
      }, delay);
    }
  }
  if (notify) publish(owner, ghosts);
  else cache = { owner, ghosts };
  return ghosts;
}

function ensureLoaded(): InstalledGhost[] {
  unsubscribeOwner ??= subscribeDataOwnerGeneration(() => {
    ensureLoaded();
    storeListeners.forEach((cb) => cb());
  });
  if (!unsubscribeChanged) {
    try {
      unsubscribeChanged = globalThis.window?.electronAPI?.ghosts?.onChanged?.(({ ghosts }, ownerStamp?: unknown) => {
        if (!isDataOwnerPushCurrent(ownerStamp)) return;
        clearTimeout(retryTimer);
        publish(getDataOwnerGeneration(), ghosts.length ? ghosts : EMPTY_GHOSTS);
      });
    } catch {
    }
  }
  const owner = getDataOwnerGeneration();
  if (cache?.owner === owner) return cache.ghosts;
  clearTimeout(retryTimer);
  return loadGhosts(owner, 0, false);
}

function getInstalledGhostsSnapshot(): InstalledGhost[] {
  return ensureLoaded();
}

function subscribeInstalledGhosts(cb: () => void): () => void {
  ensureLoaded();
  storeListeners.add(cb);
  return () => {
    storeListeners.delete(cb);
  };
}

function resetInstalledGhostsStore(): void {
  try {
    unsubscribeChanged?.();
  } catch {
  }
  clearTimeout(retryTimer);
  retryTimer = undefined;
  unsubscribeOwner?.();
  unsubscribeOwner = undefined;
  unsubscribeChanged = undefined;
  cache = undefined;
  storeListeners.clear();
}

export function __resetInstalledGhostsStoreForTest(): void {
  resetInstalledGhostsStore();
}

const emptySnapshot = () => EMPTY_GHOSTS;
const noSubscription = () => () => {};

export function useInstalledGhosts(enabled = true): InstalledGhost[] {
  return useSyncExternalStore(
    enabled ? subscribeInstalledGhosts : noSubscription,
    enabled ? getInstalledGhostsSnapshot : emptySnapshot,
  );
}

export function readInstalledGhostsSnapshot(): InstalledGhost[] {
  return ensureLoaded();
}

let indexedRoster: InstalledGhost[] | undefined;
let rosterByInstance = new Map<string, InstalledGhost>();

export function useInstalledGhostByInstance(instanceId?: string): InstalledGhost | undefined {
  return useSyncExternalStore(instanceId ? subscribeInstalledGhosts : noSubscription, () => {
    if (!instanceId) return;
    const roster = getInstalledGhostsSnapshot();
    if (roster !== indexedRoster) {
      indexedRoster = roster;
      rosterByInstance = new Map(roster.map(ghost => [installedGhostStoragePart(ghost), ghost]));
    }
    return rosterByInstance.get(instanceId);
  }, () => undefined);
}

if (import.meta.hot) {
  import.meta.hot.accept(() => {});
  import.meta.hot.dispose(resetInstalledGhostsStore);
}
