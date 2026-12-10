import { isPluginPendingUpdate, type PluginPendingUpdate } from '../../../../shared/pluginMarket';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

const MEKA_PLUGIN_UPDATE_CHECK_TTL_MS = 60_000;
const MAX_PROMPTED_NAMES = 3;

interface PendingUpdateCache {
  ownerKey: string;
  at: number;
  items: PluginPendingUpdate[];
}

interface PendingUpdateFlight {
  ownerKey: string;
  promise: Promise<PluginPendingUpdate[]>;
}

let cache: PendingUpdateCache | null = null;
let flight: PendingUpdateFlight | null = null;
let epoch = 0;
let unsubscribeGhostChanges: (() => void) | null = null;
let ghostChangeWatchBound = false;

function currentOwnerKey(): string {
  const owner = getDataOwnerGeneration();
  return `${owner.dataOwnerId ?? ''}:${owner.generation}`;
}

export function invalidateMekaPluginPendingUpdates(): void {
  epoch += 1;
  cache = null;
  flight = null;
}

function watchInstalledGhostChanges(): void {
  if (ghostChangeWatchBound) return;
  const onChanged = window.electronAPI?.ghosts?.onChanged;
  if (typeof onChanged !== 'function') return;
  ghostChangeWatchBound = true;
  unsubscribeGhostChanges = onChanged(invalidateMekaPluginPendingUpdates);
}

export function readMekaPluginPendingUpdates(): Promise<PluginPendingUpdate[]> {
  watchInstalledGhostChanges();
  const ownerKey = currentOwnerKey();
  if (cache?.ownerKey === ownerKey && Date.now() - cache.at < MEKA_PLUGIN_UPDATE_CHECK_TTL_MS) {
    return Promise.resolve(cache.items);
  }
  if (flight?.ownerKey === ownerKey) return flight.promise;

  const read = window.electronAPI?.mekaPluginMarket?.pendingUpdates;
  if (typeof read !== 'function') return Promise.resolve([]);
  const owner = getDataOwnerGeneration();
  const startEpoch = epoch;
  const pending: PendingUpdateFlight = { ownerKey, promise: Promise.resolve([]) };
  pending.promise = read()
    .then((value) => {
      if (startEpoch !== epoch) return [];
      const items = Array.isArray(value) ? value.filter(isPluginPendingUpdate) : [];
      if (!isDataOwnerGenerationCurrent(owner)) return [];
      cache = { ownerKey, at: Date.now(), items };
      return items;
    })
    .catch(() => {
      if (startEpoch === epoch && isDataOwnerGenerationCurrent(owner)) {
        cache = { ownerKey, at: Date.now(), items: [] };
      }
      return [];
    })
    .finally(() => {
      if (flight === pending) flight = null;
    });
  flight = pending;
  return pending.promise;
}

export function mekaPluginUpdateNames(items: readonly PluginPendingUpdate[]): string {
  const shown = items
    .slice(0, MAX_PROMPTED_NAMES)
    .map((item) => `${item.name} v${item.version}`)
    .join(' · ');
  return items.length > MAX_PROMPTED_NAMES ? `${shown} …` : shown;
}

export function resetMekaPluginPendingUpdatesForTest(): void {
  unsubscribeGhostChanges?.();
  unsubscribeGhostChanges = null;
  ghostChangeWatchBound = false;
  cache = null;
  flight = null;
  epoch += 1;
}
