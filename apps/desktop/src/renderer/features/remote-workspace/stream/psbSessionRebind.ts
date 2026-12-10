import { useCallback, useEffect, useSyncExternalStore } from 'react';

import {
  parsePsbRemoteHostId,
  type PsbSessionsReboundEvent,
} from '../../../../shared/psb-remote-workspace';
import { tryGetPsbRemoteBridge } from '../bridge';

export interface PsbSessionRebind {
  readonly localSessionId: string;
  readonly previousRemoteHostId: string;
  readonly remoteHostId: string;
  readonly noticeDismissed: boolean;
}

let rebinds: ReadonlyMap<string, PsbSessionRebind> = new Map();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ReadonlyMap<string, PsbSessionRebind> {
  return rebinds;
}

export function applyPsbSessionsRebound(event: PsbSessionsReboundEvent): void {
  const localSessionId = event.localSessionId?.trim() ?? '';
  const remoteHostId = event.remoteHostId?.trim() ?? '';
  if (!localSessionId || parsePsbRemoteHostId(remoteHostId) === null) return;
  const previous = rebinds.get(localSessionId);
  const noticeDismissed =
    previous && previous.remoteHostId === remoteHostId ? previous.noticeDismissed : false;
  if (
    previous &&
    previous.remoteHostId === remoteHostId &&
    previous.previousRemoteHostId === (event.previousRemoteHostId?.trim() ?? '') &&
    previous.noticeDismissed === noticeDismissed
  ) {
    return;
  }
  const next = new Map(rebinds);
  next.set(localSessionId, {
    localSessionId,
    previousRemoteHostId: event.previousRemoteHostId?.trim() ?? '',
    remoteHostId,
    noticeDismissed,
  });
  rebinds = next;
  emit();
}

export function dismissPsbSessionRebindNotice(localSessionId: string): void {
  const current = rebinds.get(localSessionId);
  if (!current || current.noticeDismissed) return;
  const next = new Map(rebinds);
  next.set(localSessionId, { ...current, noticeDismissed: true });
  rebinds = next;
  emit();
}

export interface PsbSessionRebindState {
  readonly remoteHostId: string | null;
  readonly rebind: PsbSessionRebind | null;
  readonly noticeVisible: boolean;
  readonly dismissNotice: () => void;
}

function resolveRemoteHostId(
  rebind: PsbSessionRebind | null,
  remoteHostId: string | null | undefined,
): { readonly remoteHostId: string | null; readonly applies: boolean } {
  const current = remoteHostId?.trim() || null;
  if (!rebind || current === null) return { remoteHostId: current, applies: false };
  const applies =
    current === rebind.previousRemoteHostId || current === rebind.remoteHostId;
  return { remoteHostId: applies ? rebind.remoteHostId : current, applies };
}

export function usePsbSessionRebind(
  localSessionId: string | null | undefined,
  remoteHostId: string | null | undefined,
): PsbSessionRebindState {
  const store = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    const bridge = tryGetPsbRemoteBridge();
    const subscribeRebound = bridge?.onSessionsRebound;
    if (typeof subscribeRebound !== 'function') return undefined;
    return subscribeRebound(applyPsbSessionsRebound);
  }, []);

  const localId = localSessionId?.trim() || null;
  const rebind = localId ? store.get(localId) ?? null : null;
  const resolved = resolveRemoteHostId(rebind, remoteHostId);
  const dismissNotice = useCallback(() => {
    if (localId) dismissPsbSessionRebindNotice(localId);
  }, [localId]);

  return {
    remoteHostId: resolved.remoteHostId,
    rebind,
    noticeVisible: resolved.applies && rebind !== null && !rebind.noticeDismissed,
    dismissNotice,
  };
}
