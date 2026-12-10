import { useCallback, useEffect, useRef, useState } from 'react';

import type { PsbWorkspaceAdminContext } from '../../../../shared/psb-workspace-admin';
import {
  normalizeWorkspaceAdminContext,
  tryGetPsbWorkspaceAdminBridge,
  type PsbWorkspaceAdminBridge,
} from './psbWorkspaceAdminBridge';

export const WORKSPACE_ADMIN_CONTEXT_REFRESH_MS = 30_000;

export type WorkspaceAdminContextStatus = 'loading' | 'ready' | 'empty' | 'failed' | 'unavailable';

export interface WorkspaceAdminContextState {
  readonly context: PsbWorkspaceAdminContext | null;
  readonly status: WorkspaceAdminContextStatus;
  readonly refresh: () => Promise<void>;
}

export function useWorkspaceAdminContext(input: {
  readonly localSessionId: string;
  readonly enabled?: boolean;
}): WorkspaceAdminContextState {
  const localSessionId = input.localSessionId.trim();
  const enabled = input.enabled !== false;
  const localSessionIdRef = useRef(localSessionId);
  localSessionIdRef.current = localSessionId;
  const [context, setContext] = useState<PsbWorkspaceAdminContext | null>(null);
  const [status, setStatus] = useState<WorkspaceAdminContextStatus>('loading');
  const [refreshToken, setRefreshToken] = useState(0);
  const generation = useRef(0);
  const contextRef = useRef<PsbWorkspaceAdminContext | null>(null);
  contextRef.current = context;

  const load = useCallback((bridge: PsbWorkspaceAdminBridge | null): Promise<void> => {
    if (!bridge) {
      setStatus('unavailable');
      return Promise.resolve();
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return Promise.resolve();
    }
    const token = ++generation.current;
    return bridge
      .adminContext({ localSessionId })
      .then((next) => {
        if (token !== generation.current) return;
        const normalized = normalizeWorkspaceAdminContext(next);
        setContext(normalized);
        setStatus(normalized ? 'ready' : 'empty');
      })
      .catch(() => {
        if (token !== generation.current) return;
        setStatus(contextRef.current ? 'ready' : 'failed');
      });
  }, [localSessionId]);

  useEffect(() => {
    if (!enabled) return;
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge) {
      setStatus('unavailable');
      return;
    }
    generation.current += 1;
    void load(bridge);
  }, [enabled, load, refreshToken]);

  useEffect(() => {
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge) {
      setStatus('unavailable');
      return undefined;
    }
    return bridge.onAdminContextChanged((next) => {
      const eventSessionId = next.localSessionId ?? null;
      if (eventSessionId !== null && eventSessionId !== localSessionIdRef.current) return;
      const normalized = normalizeWorkspaceAdminContext(next);
      setContext(normalized);
      setStatus(normalized ? 'ready' : 'empty');
    });
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge) return undefined;
    const onFocus = () => void load(bridge);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void load(bridge);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    const timer = window.setInterval(() => void load(bridge), WORKSPACE_ADMIN_CONTEXT_REFRESH_MS);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(timer);
    };
  }, [enabled, load]);

  const refresh = useCallback(async (): Promise<void> => {
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge) {
      setStatus('unavailable');
      return;
    }
    generation.current += 1;
    await load(bridge);
  }, [load]);

  return { context, status, refresh };
}
