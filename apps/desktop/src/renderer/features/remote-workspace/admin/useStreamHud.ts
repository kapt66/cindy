import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type {
  PsbStreamPlayer,
  PsbStreamPlayerStats,
} from '../stream/psbStreamPlayer';
import { adminStreamPhaseConnected, type AdminStreamPhase } from './useAdminStreamSession';

export interface StreamInfoSnapshot {
  readonly fps: number | null;
  readonly mbps: number | null;
  readonly playerStats: PsbStreamPlayerStats | null;
}

const EMPTY_WINDOW = { frames: 0, bytes: 0, startedAt: 0 };

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export interface StreamHud {
  readonly open: boolean;
  readonly snapshot: StreamInfoSnapshot | null;
  toggle: () => void;
  close: () => void;
  recordFrame: (byteLength: number) => void;
  reset: () => void;
}

export function useStreamHud(input: {
  readonly playerRef: RefObject<PsbStreamPlayer | null>;
  readonly phase: AdminStreamPhase;
}): StreamHud {
  const { playerRef, phase } = input;
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<StreamInfoSnapshot | null>(null);
  const windowRef = useRef({ ...EMPTY_WINDOW });
  const streamingRef = useRef(phase === 'streaming');
  streamingRef.current = phase === 'streaming';

  const reset = useCallback(() => {
    windowRef.current = { ...EMPTY_WINDOW, startedAt: nowMs() };
    setSnapshot(null);
  }, []);

  const recordFrame = useCallback((byteLength: number) => {
    const bucket = windowRef.current;
    bucket.frames += 1;
    bucket.bytes += byteLength;
  }, []);

  useEffect(() => {
    if (!open) {
      setSnapshot(null);
      return undefined;
    }
    windowRef.current = { frames: 0, bytes: 0, startedAt: nowMs() };
    setSnapshot(null);
    const tick = () => {
      const now = nowMs();
      const bucket = windowRef.current;
      const elapsed = Math.max(1, now - bucket.startedAt);
      const live = streamingRef.current;
      setSnapshot({
        fps: live ? (bucket.frames * 1000) / elapsed : null,
        mbps: live ? (bucket.bytes * 8) / 1000 / elapsed : null,
        playerStats: playerRef.current?.getStats() ?? null,
      });
      windowRef.current = { frames: 0, bytes: 0, startedAt: now };
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [open, playerRef]);

  const connected = adminStreamPhaseConnected(phase);
  useEffect(() => {
    if (!connected) {
      windowRef.current = { ...EMPTY_WINDOW, startedAt: nowMs() };
      setSnapshot(null);
    }
  }, [connected]);

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);

  return { open, snapshot, toggle, close, recordFrame, reset };
}
