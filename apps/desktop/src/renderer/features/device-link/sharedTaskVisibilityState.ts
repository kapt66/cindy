import { RemoteDisabledPeerCooldown } from '@cindy/device-link';
import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

const MAX_CONFIRMED_SOURCE_ENTRIES = 512;
const remoteDisabledCooldown = new RemoteDisabledPeerCooldown();
const confirmedSessionSources = new Map<string, string | null>();
const recoveryListeners = new Set<(hostDeviceId: string | null) => void>();
let cooldownOwnerScopeKey: string | null = null;
const collabOffHiddenSessions = new Set<string>();
const sharedTaskPeers = new Map<string, string>();

export function notifySharedTaskMembershipChanged(): void {
  window.dispatchEvent(new Event('cindy:shared-task-membership-changed'));
}

function ensureCooldownOwnerScope(): RemoteDisabledPeerCooldown {
  const owner = getDataOwnerGeneration();
  const key = `${owner.dataOwnerId ?? ''}\u0000${owner.generation}`;
  if (cooldownOwnerScopeKey !== key) {
    cooldownOwnerScopeKey = key;
    remoteDisabledCooldown.clear();
    confirmedSessionSources.clear();
    collabOffHiddenSessions.clear();
    sharedTaskPeers.clear();
  }
  return remoteDisabledCooldown;
}

export function markCollabSessionHidden(sessionId: string): void {
  ensureCooldownOwnerScope();
  collabOffHiddenSessions.add(sessionId);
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

export function clearAllSharedTaskRemoteDisabled(): void {
  const gate = ensureCooldownOwnerScope();
  const hadEntries = gate.size > 0;
  gate.clear();
  if (hadEntries) notifyRecovery(null);
}
