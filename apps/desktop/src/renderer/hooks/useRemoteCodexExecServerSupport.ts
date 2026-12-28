import { useEffect, useState } from 'react';
import { tryGetPsbRemoteBridge } from '@/features/remote-workspace/bridge';
import { parseMcprRemoteHostId } from '../../shared/meka-router';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace';

const CAPABILITY_CACHE_TTL_MS = 30_000;
const PSB_SESSION_CLIENT_CACHE_MAX_SIZE = 128;

interface CapabilityEntry<T> {
  readAt: number;
  value: T;
}

export interface McprInstanceCapabilityLike {
  readonly id?: string;
  readonly instanceId?: string;
  readonly capabilities?: {
    readonly hostEgress?: boolean;
    readonly codexExecServer?: boolean;
  } | null;
}

export interface PsbClientCapabilityLike {
  readonly id: string;
  readonly online?: boolean;
  readonly platform?: string | null;
  readonly capabilities?: {
    readonly windows?: boolean;
    readonly codexExecServer?: boolean;
  } | null;
}

export function isWindowsRemotePlatform(platform: string | null | undefined): boolean {
  if (!platform) return false;
  const lower = platform.trim().toLowerCase();
  return lower === 'windows' || lower === 'win32' || lower.startsWith('win');
}

export function isMcprInstanceCodexExecServerSupported(
  instance: McprInstanceCapabilityLike | null | undefined,
): boolean {
  return instance?.capabilities?.codexExecServer === true;
}

export function isPsbClientCodexExecServerSupported(
  client: PsbClientCapabilityLike | null | undefined,
): boolean {
  if (!client) return false;
  if (client.capabilities?.windows === true || isWindowsRemotePlatform(client.platform)) {
    return false;
  }
  return client.capabilities?.codexExecServer === true;
}

let mcprInstancesCache: CapabilityEntry<readonly McprInstanceCapabilityLike[]> | null = null;
let mcprInstancesInFlight: Promise<readonly McprInstanceCapabilityLike[]> | null = null;

let psbClientsCache: CapabilityEntry<readonly PsbClientCapabilityLike[]> | null = null;
let psbClientsInFlight: Promise<readonly PsbClientCapabilityLike[]> | null = null;

const psbSessionClientCache = new Map<string, CapabilityEntry<string>>();
const psbSessionClientInFlight = new Map<string, Promise<string | null>>();

function setPsbSessionClientCache(sessionId: string, clientId: string): void {
  if (psbSessionClientCache.has(sessionId)) {
    psbSessionClientCache.delete(sessionId);
  }
  psbSessionClientCache.set(sessionId, { readAt: Date.now(), value: clientId });
  while (psbSessionClientCache.size > PSB_SESSION_CLIENT_CACHE_MAX_SIZE) {
    const oldestKey = psbSessionClientCache.keys().next().value;
    if (oldestKey === undefined) break;
    psbSessionClientCache.delete(oldestKey);
  }
}

function isFresh<T>(entry: CapabilityEntry<T> | null | undefined): entry is CapabilityEntry<T> {
  return Boolean(entry && Date.now() - entry.readAt < CAPABILITY_CACHE_TTL_MS);
}

async function readMcprInstancesCached(): Promise<readonly McprInstanceCapabilityLike[]> {
  if (isFresh(mcprInstancesCache)) return mcprInstancesCache.value;
  if (mcprInstancesInFlight) return mcprInstancesInFlight;
  const listInstances = window.electronAPI?.mekaSettings?.router?.listInstances;
  if (typeof listInstances !== 'function') return [];
  const promise = listInstances()
    .then((instances) => {
      const normalized = Array.isArray(instances)
        ? (instances as readonly McprInstanceCapabilityLike[])
        : [];
      mcprInstancesCache = { readAt: Date.now(), value: normalized };
      return normalized;
    })
    .catch(() => [] as readonly McprInstanceCapabilityLike[])
    .finally(() => {
      if (mcprInstancesInFlight === promise) mcprInstancesInFlight = null;
    });
  mcprInstancesInFlight = promise;
  return promise;
}

async function readPsbClientsCached(): Promise<readonly PsbClientCapabilityLike[]> {
  if (isFresh(psbClientsCache)) return psbClientsCache.value;
  if (psbClientsInFlight) return psbClientsInFlight;
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge || typeof bridge.listClients !== 'function') return [];
  const promise = bridge
    .listClients()
    .then((result) => {
      const clients = Array.isArray(result?.clients)
        ? (result.clients as readonly PsbClientCapabilityLike[])
        : [];
      psbClientsCache = { readAt: Date.now(), value: clients };
      return clients;
    })
    .catch(() => [] as readonly PsbClientCapabilityLike[])
    .finally(() => {
      if (psbClientsInFlight === promise) psbClientsInFlight = null;
    });
  psbClientsInFlight = promise;
  return promise;
}

async function readPsbSessionClientIdCached(sessionId: string): Promise<string | null> {
  const cached = psbSessionClientCache.get(sessionId);
  if (isFresh(cached)) return cached.value;
  const inFlight = psbSessionClientInFlight.get(sessionId);
  if (inFlight) return inFlight;
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge || typeof bridge.sessionStatus !== 'function') return null;
  const promise = bridge
    .sessionStatus({ sessionId })
    .then((result) => {
      const clientId = result?.session?.clientId ?? null;
      if (clientId) {
        setPsbSessionClientCache(sessionId, clientId);
      } else {
        psbSessionClientCache.delete(sessionId);
      }
      return clientId;
    })
    .catch(() => null)
    .finally(() => {
      if (psbSessionClientInFlight.get(sessionId) === promise) {
        psbSessionClientInFlight.delete(sessionId);
      }
    });
  psbSessionClientInFlight.set(sessionId, promise);
  return promise;
}

function readCachedSupportSync(args: {
  remoteHostId?: string | null;
  psbClientId?: string | null;
  psbAutoReview?: boolean;
}): boolean | null {
  if (args.psbAutoReview) {
    if (!isFresh(psbClientsCache)) return null;
    return psbClientsCache.value.some(
      (client) => client.online !== false && isPsbClientCodexExecServerSupported(client),
    );
  }
  const mcprId = parseMcprRemoteHostId(args.remoteHostId);
  if (mcprId) {
    if (!isFresh(mcprInstancesCache)) return null;
    const matched = mcprInstancesCache.value.find(
      (instance) => instance.id === mcprId || instance.instanceId === mcprId,
    );
    return isMcprInstanceCodexExecServerSupported(matched);
  }
  if (args.psbClientId) {
    if (!isFresh(psbClientsCache)) return null;
    const matched = psbClientsCache.value.find((client) => client.id === args.psbClientId);
    return isPsbClientCodexExecServerSupported(matched);
  }
  const psbSessionId = parsePsbRemoteHostId(args.remoteHostId);
  if (psbSessionId) {
    if (!isFresh(psbClientsCache)) return null;
    if (psbSessionId === 'draft' || psbSessionId === 'auto-review') {
      return psbClientsCache.value.some(
        (client) => client.online !== false && isPsbClientCodexExecServerSupported(client),
      );
    }
    const cachedClient = psbSessionClientCache.get(psbSessionId);
    if (!isFresh(cachedClient)) return null;
    if (!cachedClient.value) return false;
    const matched = psbClientsCache.value.find((client) => client.id === cachedClient.value);
    return isPsbClientCodexExecServerSupported(matched);
  }
  return false;
}

export function useRemoteCodexExecServerSupport(args: {
  remoteHostId?: string | null;
  psbClientId?: string | null;
  psbAutoReview?: boolean;
  enabled?: boolean;
  override?: boolean;
}): boolean {
  const { remoteHostId, psbClientId, psbAutoReview = false, enabled = true, override } = args;
  const mcprId = parseMcprRemoteHostId(remoteHostId);
  const psbSessionId = parsePsbRemoteHostId(remoteHostId);
  const needsLookup =
    enabled &&
    override === undefined &&
    Boolean(psbAutoReview || mcprId || psbClientId || psbSessionId);

  const [supported, setSupported] = useState<boolean>(() => {
    if (override !== undefined) return override;
    if (!needsLookup) return false;
    return readCachedSupportSync({ remoteHostId, psbClientId, psbAutoReview }) ?? false;
  });

  useEffect(() => {
    if (override !== undefined) {
      setSupported(override);
      return;
    }
    if (!needsLookup) {
      setSupported(false);
      return;
    }
    const sync = readCachedSupportSync({ remoteHostId, psbClientId, psbAutoReview });
    if (sync !== null) {
      setSupported(sync);
      return;
    }
    let cancelled = false;
    const resolve = async (): Promise<boolean> => {
      if (psbAutoReview) {
        const clients = await readPsbClientsCached();
        return clients.some(
          (client) => client.online !== false && isPsbClientCodexExecServerSupported(client),
        );
      }
      if (mcprId) {
        const instances = await readMcprInstancesCached();
        const matched = instances.find(
          (instance) => instance.id === mcprId || instance.instanceId === mcprId,
        );
        return isMcprInstanceCodexExecServerSupported(matched);
      }
      if (psbClientId) {
        const clients = await readPsbClientsCached();
        const matched = clients.find((client) => client.id === psbClientId);
        return isPsbClientCodexExecServerSupported(matched);
      }
      if (psbSessionId) {
        if (psbSessionId === 'draft' || psbSessionId === 'auto-review') {
          const clients = await readPsbClientsCached();
          return clients.some(
            (client) => client.online !== false && isPsbClientCodexExecServerSupported(client),
          );
        }
        const [clientId, clients] = await Promise.all([
          readPsbSessionClientIdCached(psbSessionId),
          readPsbClientsCached(),
        ]);
        if (!clientId) return false;
        const matched = clients.find((client) => client.id === clientId);
        return isPsbClientCodexExecServerSupported(matched);
      }
      return false;
    };
    void resolve().then((result) => {
      if (!cancelled) setSupported(result);
    });
    return () => {
      cancelled = true;
    };
  }, [override, needsLookup, remoteHostId, psbClientId, psbAutoReview, mcprId, psbSessionId]);

  return override !== undefined ? override : supported;
}

export const __testing = {
  reset(): void {
    mcprInstancesCache = null;
    mcprInstancesInFlight = null;
    psbClientsCache = null;
    psbClientsInFlight = null;
    psbSessionClientCache.clear();
    psbSessionClientInFlight.clear();
  },
  psbSessionClientCacheSize(): number {
    return psbSessionClientCache.size;
  },
  psbSessionClientCacheMaxSize: PSB_SESSION_CLIENT_CACHE_MAX_SIZE,
};
