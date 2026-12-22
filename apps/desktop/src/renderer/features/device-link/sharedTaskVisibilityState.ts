import {
  isScopedPeer,
  REMOTE_DISABLED_COOLDOWN_MAX_PEERS,
  RemoteDisabledPeerCooldown,
  type PresenceSnapshot,
  type SharedTaskListItem,
  type SharedTaskOwnedItem,
} from '@cindy/device-link';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

const MAX_CONFIRMED_SOURCE_ENTRIES = 512;
const MAX_CLOSED_OWNED_SHARES = 512;
const remoteDisabledCooldown = new RemoteDisabledPeerCooldown();
const unavailablePresenceHosts = new Set<string>();
const confirmedSessionSources = new Map<string, string | null>();
const closedOwnedShares = new Set<string>();
const closureListeners = new Set<() => void>();
const recoveryListeners = new Set<(hostDeviceId: string | null) => void>();
let cooldownOwnerScopeKey: string | null = null;
const collabOffHiddenSessions = new Set<string>();
const sharedTaskPeers = new Map<string, string>();

export interface JoinedSharedTask extends SharedTaskListItem {
  peer: string;
  status: 'connecting' | 'connected' | 'disconnected';
}

const emptyJoinedTasks: readonly JoinedSharedTask[] = [];
let joinedTasks = emptyJoinedTasks;
const joinedTaskListeners = new Set<() => void>();

function publishJoinedTasks(entries: readonly JoinedSharedTask[]): void {
  joinedTasks = entries;
  for (const listener of joinedTaskListeners) listener();
}

subscribeDataOwnerGeneration(() => publishJoinedTasks(emptyJoinedTasks));

export const joinedSharedTaskDirectory = {
  getSnapshot: () => joinedTasks,
  subscribe(listener: () => void) {
    joinedTaskListeners.add(listener);
    return () => { joinedTaskListeners.delete(listener); };
  },
  replace(owner: DataOwnerGeneration, entries: readonly JoinedSharedTask[]) {
    if (isDataOwnerGenerationCurrent(owner)) publishJoinedTasks(entries);
  },
  setStatus(owner: DataOwnerGeneration, item: JoinedSharedTask, status: JoinedSharedTask['status']) {
    if (!isDataOwnerGenerationCurrent(owner)) return;
    const current = joinedTasks.find(entry => entry.peer === item.peer && entry.sessionId === item.sessionId);
    if (!current || current.status === status) return;
    publishJoinedTasks(joinedTasks.map(entry => entry === current ? { ...entry, status } : entry));
  },
  remove(owner: DataOwnerGeneration, item: JoinedSharedTask) {
    if (isDataOwnerGenerationCurrent(owner)) {
      publishJoinedTasks(joinedTasks.filter(entry => entry.peer !== item.peer || entry.sessionId !== item.sessionId));
    }
  },
};

export function notifySharedTaskMembershipChanged(): void {
  window.dispatchEvent(new Event('cindy:shared-task-membership-changed'));
}

function ensureCooldownOwnerScope(): RemoteDisabledPeerCooldown {
  const owner = getDataOwnerGeneration();
  const key = `${owner.dataOwnerId ?? ''}\u0000${owner.generation}`;
  if (cooldownOwnerScopeKey !== key) {
    cooldownOwnerScopeKey = key;
    remoteDisabledCooldown.clear();
    unavailablePresenceHosts.clear();
    confirmedSessionSources.clear();
    closedOwnedShares.clear();
    collabOffHiddenSessions.clear();
    sharedTaskPeers.clear();
  }
  return remoteDisabledCooldown;
}

function ownedShareKey(item: SharedTaskOwnedItem): string {
  return [item.ownerAccountId, item.hostDeviceId, item.sessionId, item.sharedTaskId].join('\u0000');
}

export function excludeClosedOwnedShares(items: SharedTaskOwnedItem[]): SharedTaskOwnedItem[] {
  ensureCooldownOwnerScope();
  return items.filter(item => !closedOwnedShares.has(ownedShareKey(item)));
}

export function recordOwnedShareClosures(items: readonly SharedTaskOwnedItem[]): void {
  ensureCooldownOwnerScope();
  let changed = false;
  for (const item of items) {
    const key = ownedShareKey(item);
    if (closedOwnedShares.has(key)) continue;
    if (closedOwnedShares.size >= MAX_CLOSED_OWNED_SHARES) {
      const oldest = closedOwnedShares.values().next().value;
      if (oldest !== undefined) closedOwnedShares.delete(oldest);
    }
    closedOwnedShares.add(key);
    changed = true;
  }
  if (changed) for (const listener of closureListeners) listener();
}

export function subscribeOwnedShareClosure(listener: () => void): () => void {
  closureListeners.add(listener);
  return () => { closureListeners.delete(listener); };
}

export function markCollabSessionHidden(sessionId: string): void {
  ensureCooldownOwnerScope();
  if (collabOffHiddenSessions.has(sessionId)) return;
  collabOffHiddenSessions.add(sessionId);
  publishJoinedTasks(joinedTasks.filter(entry => entry.sessionId !== sessionId));
}

export function unmarkCollabSessionHidden(sessionId: string): void {
  ensureCooldownOwnerScope();
  collabOffHiddenSessions.delete(sessionId);
}

export function isCollabSessionHidden(sessionId: string): boolean {
  ensureCooldownOwnerScope();
  return collabOffHiddenSessions.has(sessionId);
}

export function rememberSharedTaskPeer(sessionId: string, peer: string): void {
  ensureCooldownOwnerScope();
  sharedTaskPeers.set(sessionId, peer);
}

export function getRememberedSharedTaskPeer(sessionId: string): string | undefined {
  ensureCooldownOwnerScope();
  return sharedTaskPeers.get(sessionId);
}

function sourceCacheKey(peer: string, sessionId: string): string {
  return `${peer}\u0000${sessionId}`;
}

export function getCachedSharedTaskSessionSource(peer: string, sessionId: string): string | null | undefined {
  ensureCooldownOwnerScope();
  return confirmedSessionSources.get(sourceCacheKey(peer, sessionId));
}

export function rememberSharedTaskSessionSource(peer: string, sessionId: string, source: string | null): void {
  ensureCooldownOwnerScope();
  const key = sourceCacheKey(peer, sessionId);
  if (confirmedSessionSources.has(key)) {
    confirmedSessionSources.delete(key);
  } else if (confirmedSessionSources.size >= MAX_CONFIRMED_SOURCE_ENTRIES) {
    const oldest = confirmedSessionSources.keys().next().value;
    if (oldest !== undefined) confirmedSessionSources.delete(oldest);
  }
  confirmedSessionSources.set(key, source);
}

function notifyRecovery(hostDeviceId: string | null): void {
  for (const listener of recoveryListeners) {
    try {
      listener(hostDeviceId);
    } catch {
    }
  }
}

export function subscribeSharedTaskPeerRecovery(listener: (hostDeviceId: string | null) => void): () => void {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
}

export function isSharedTaskPeerRemoteDisabledCoolingDown(peer: string): boolean {
  return ensureCooldownOwnerScope().shouldSkip(peer);
}

export function recordSharedTaskPeerRemoteDisabled(peer: string): void {
  ensureCooldownOwnerScope().recordDisabled(peer);
}

export function recordSharedTaskPeerUnreachable(peer: string): void {
  ensureCooldownOwnerScope().recordUnreachable(peer);
}

export function noteSharedTaskPeerPresenceDisabled(peer: string): void {
  ensureCooldownOwnerScope().notePresenceDisabled(peer);
}

export function clearSharedTaskPeerRemoteDisabled(peer: string): boolean {
  return ensureCooldownOwnerScope().recordReachable(peer);
}

export function clearSharedTaskHostRemoteDisabled(hostDeviceId: string): boolean {
  const cleared = ensureCooldownOwnerScope().clearHostDevice(hostDeviceId);
  if (cleared) notifyRecovery(hostDeviceId);
  return cleared;
}

export function handleSharedTaskHostPresence({ deviceId, online, remoteControlEnabled }: Pick<PresenceSnapshot, 'deviceId' | 'online' | 'remoteControlEnabled'>): void {
  if (isScopedPeer(deviceId)) return;
  const gate = ensureCooldownOwnerScope();
  if (online !== true || remoteControlEnabled === false) {
    if (!unavailablePresenceHosts.has(deviceId)) {
      if (unavailablePresenceHosts.size >= REMOTE_DISABLED_COOLDOWN_MAX_PEERS) {
        const oldest = unavailablePresenceHosts.values().next().value;
        if (oldest !== undefined) unavailablePresenceHosts.delete(oldest);
      }
      unavailablePresenceHosts.add(deviceId);
    }
    if (online === true) gate.notePresenceDisabled(deviceId);
    return;
  }
  const recovered = unavailablePresenceHosts.delete(deviceId);
  if (gate.clearHostDevice(deviceId, { includeUnreachable: recovered })) notifyRecovery(deviceId);
}

export function clearAllSharedTaskRemoteDisabled(): boolean {
  const gate = ensureCooldownOwnerScope();
  const hadEntries = gate.size > 0;
  gate.clear();
  if (hadEntries) notifyRecovery(null);
  return hadEntries;
}
