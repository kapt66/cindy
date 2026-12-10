import { useCallback, useEffect, useRef, useState } from 'react';

import {
  psbSessionInputAllowed,
  psbSessionNeedsRebind,
  type PsbRemoteSession,
  type PsbRemoteWorkspace,
} from '../../../../shared/psb-remote-workspace';
import { tryGetPsbRemoteBridge } from '../bridge';

export const PSB_SESSION_STATUS_REFRESH_MS = 30_000;

export interface PsbRemoteSessionSnapshot {
  readonly session: PsbRemoteSession;
  readonly workspace: PsbRemoteWorkspace;
}

export interface PsbRemoteSessionStatus {
  readonly snapshot: PsbRemoteSessionSnapshot | null;
  readonly inputAllowed: boolean;
  readonly inputBlockedReasonKey: string | null;
  readonly needsRebind: boolean;
  readonly refresh: () => void;
  readonly readFailed: boolean;
}

export function usePsbRemoteSessionStatus(
  psbSessionId: string | null,
  options: { readonly enabled?: boolean } = {},
): PsbRemoteSessionStatus {
  const enabled = options.enabled !== false;
  const [snapshot, setSnapshot] = useState<PsbRemoteSessionSnapshot | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const snapshotRef = useRef<PsbRemoteSessionSnapshot | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const trimmedSessionId = psbSessionId?.trim() || null;
  snapshotRef.current = snapshot;

  const load = useCallback(() => {
    if (!enabled || !trimmedSessionId) return;
    if (inFlight.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const bridge = tryGetPsbRemoteBridge();
    if (!bridge) return;
    const token = ++generation.current;
    inFlight.current = true;
    void bridge
      .sessionStatus({ sessionId: trimmedSessionId })
      .then((result) => {
        if (token !== generation.current) return;
        setSnapshot(result);
        setReadFailed(false);
      })
      .catch(() => {
        if (token !== generation.current) return;
        if (!snapshotRef.current) setReadFailed(true);
      })
      .finally(() => {
        if (token === generation.current) inFlight.current = false;
      });
  }, [enabled, trimmedSessionId]);

  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
    setSnapshot(null);
    setReadFailed(false);
    load();
  }, [load]);

  useEffect(() => {
    if (!enabled || !trimmedSessionId) return undefined;
    const onFocus = () => load();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') load();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const timer = window.setInterval(() => {
      load();
    }, PSB_SESSION_STATUS_REFRESH_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(timer);
    };
  }, [enabled, load, trimmedSessionId]);

  const gate = snapshot
    ? psbSessionInputAllowed({ session: snapshot.session, workspace: snapshot.workspace })
    : null;

  return {
    snapshot,
    inputAllowed: gate?.allowed ?? true,
    inputBlockedReasonKey: gate?.reason ?? null,
    needsRebind: psbSessionNeedsRebind(snapshot?.session.status),
    refresh: load,
    readFailed,
  };
}
