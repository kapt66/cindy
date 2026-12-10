import { useCallback, useEffect, useReducer, useRef, type RefObject } from 'react';
import type { TFunction } from 'i18next';

import { toast } from '@/lib/toast';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

import {
  readPsbAdminStreamStatus,
  type PsbWorkspaceAdminStreamStatus,
} from '../../../../shared/psb-workspace-admin';
import {
  psbFailureMessageKeyForIpcCode,
  type PsbStreamEvent,
} from '../../../../shared/psb-remote-workspace';
import { psbFailureText } from '../psbFailureText';
import { canManuallyStartPsbStream, shouldReleasePsbStreamOnLeave } from './psbStreamLifecycle';
import {
  normalizeWorkspaceAdminStreamStart,
  normalizeWorkspaceAdminStreamStatus,
  type PsbWorkspaceAdminBridge,
} from './psbWorkspaceAdminBridge';

export type AdminStreamPhase =
  | 'idle'
  | 'starting'
  | 'connecting'
  | 'waiting-frame'
  | 'streaming'
  | 'stopping'
  | 'error';

export function adminStreamPhaseConnected(phase: AdminStreamPhase): boolean {
  return phase === 'connecting' || phase === 'waiting-frame' || phase === 'streaming';
}

export const FIRST_FRAME_TIMEOUT_MS = 20_000;

export const INPUT_FAILURE_THROTTLE_MS = 5_000;

export interface StreamFailureBanner {
  readonly text: string;
  readonly detail: string | null;
}

interface StreamSessionState {
  readonly phase: AdminStreamPhase;
  readonly status: PsbWorkspaceAdminStreamStatus | null;
  readonly failure: StreamFailureBanner | null;
  readonly closedNote: string | null;
}

type StreamSessionAction =
  | { readonly type: 'start-request' }
  | {
      readonly type: 'start-accepted';
      readonly status: PsbWorkspaceAdminStreamStatus | null;
    }
  | { readonly type: 'start-failed'; readonly failure: StreamFailureBanner }
  | { readonly type: 'status'; readonly status: PsbWorkspaceAdminStreamStatus }
  | { readonly type: 'frame' }
  | { readonly type: 'stop-request' }
  | { readonly type: 'stopped'; readonly failure: StreamFailureBanner | null }
  | { readonly type: 'closed'; readonly note: string | null }
  | { readonly type: 'stream-error'; readonly failure: StreamFailureBanner }
  | { readonly type: 'remote-stopped' };

const INITIAL_STATE: StreamSessionState = {
  phase: 'idle',
  status: null,
  failure: null,
  closedNote: null,
};

function reduceSession(
  state: StreamSessionState,
  action: StreamSessionAction,
): StreamSessionState {
  switch (action.type) {
    case 'start-request':
      return { ...state, phase: 'starting', failure: null, closedNote: null };
    case 'start-accepted':
      return {
        ...state,
        phase: action.status?.active === false ? 'waiting-frame' : 'connecting',
        status: action.status ?? state.status,
        failure: null,
      };
    case 'start-failed':
      return {
        ...state,
        phase: adminStreamPhaseConnected(state.phase) ? state.phase : 'error',
        failure: action.failure,
      };
    case 'status': {
      const next = { ...state, status: action.status };
      if (state.phase === 'connecting' && !action.status.active) {
        return { ...next, phase: 'waiting-frame' };
      }
      return next;
    }
    case 'frame':
      if (state.phase === 'connecting' || state.phase === 'waiting-frame') {
        return { ...state, phase: 'streaming', failure: null };
      }
      if (state.phase === 'streaming') return state;
      return state;
    case 'stop-request':
      return { ...state, phase: 'stopping' };
    case 'stopped':
      return { phase: 'idle', status: state.status, failure: action.failure, closedNote: null };
    case 'closed':
      return { phase: 'idle', status: state.status, failure: null, closedNote: action.note };
    case 'stream-error':
      return { ...state, phase: 'error', failure: action.failure };
    case 'remote-stopped':
      return { phase: 'idle', status: state.status, failure: null, closedNote: null };
  }
}

function eventFailureMessage(
  t: TFunction,
  failure: Extract<PsbStreamEvent, { type: 'error' }>['failure'],
): string {
  const key = failure.messageKey?.trim();
  if (key) {
    const localized = t(key, { defaultValue: '' });
    if (localized) return localized;
  }
  if (failure.code === 'PSB_STREAM_UNREACHABLE') return t('remoteWorkspace.error.unreachable');
  const reason = psbFailureMessageKeyForIpcCode(failure.code);
  if (reason) return t(reason);
  return t('remoteWorkspace.error.unknown');
}

export interface AdminStreamSessionInput {
  readonly bridge: PsbWorkspaceAdminBridge | null;
  readonly workspaceId: string;
  readonly blockedActionKey: string | null;
  readonly contextViewerSessionId: string | null;
  readonly visible: boolean;
  readonly onFrame: (payload: ArrayBuffer) => void;
  readonly onClearPicture: () => void;
  readonly translate: () => TFunction;
}

export interface AdminStreamSession {
  readonly phase: AdminStreamPhase;
  readonly status: PsbWorkspaceAdminStreamStatus | null;
  readonly failure: StreamFailureBanner | null;
  readonly closedNote: string | null;
  readonly viewerSessionIdRef: RefObject<string | null>;
  readonly start: () => Promise<void>;
  readonly reportMekaFramePainted: () => void;
  readonly stop: () => void;
  readonly reportInputError: (error: unknown) => void;
  readonly reportFailure: (text: string) => void;
}

export function useAdminStreamSession(input: AdminStreamSessionInput): AdminStreamSession {
  const { bridge, workspaceId, blockedActionKey, contextViewerSessionId, visible } = input;
  const [state, dispatch] = useReducer(reduceSession, INITIAL_STATE);
  const lifecycleRef = useRef(INITIAL_STATE);
  const mountedRef = useRef(true);
  const ownerRef = useRef(getDataOwnerGeneration());
  const mekaStartDispatchedRef = useRef(false);
  const mekaVisibleRef = useRef(visible);
  mekaVisibleRef.current = visible;
  const mekaCurrent = useCallback(() =>
    mountedRef.current && isDataOwnerGenerationCurrent(ownerRef.current), []);
  const stoppingRef = useRef(false);
  const viewerSessionIdRef = useRef<string | null>(contextViewerSessionId);
  const lastInputFailureAtRef = useRef(0);

  const onFrameRef = useRef(input.onFrame);
  onFrameRef.current = input.onFrame;
  const onClearPictureRef = useRef(input.onClearPicture);
  onClearPictureRef.current = input.onClearPicture;
  const translateRef = useRef(input.translate);
  translateRef.current = input.translate;
  const emit = useCallback(
    (action: StreamSessionAction) => {
      if (!mekaCurrent()) return;
      lifecycleRef.current = reduceSession(lifecycleRef.current, action);
      dispatch(action);
    },
    [mekaCurrent],
  );

  const reportMekaFramePainted = useCallback(() => {
    if (!mekaCurrent() || !mekaVisibleRef.current || stoppingRef.current) return;
    const phase = lifecycleRef.current.phase;
    if (phase === 'connecting' || phase === 'waiting-frame') emit({ type: 'frame' });
  }, [emit, mekaCurrent]);

  const showFailureToast = useCallback(
    (failure: {
      readonly text: string;
      readonly detail?: string | null;
    }) => {
      const t = translateRef.current();
      const detail = failure.detail?.trim();
      const message = detail && detail !== failure.text ? `${failure.text}\n${detail}` : failure.text;
      toast.error(message);
    },
    [],
  );

  const resetViewer = useCallback(() => {
    viewerSessionIdRef.current = null;
    onClearPictureRef.current();
  }, []);

  const releaseOwnership = useCallback(() => {
    if (!bridge || !mekaCurrent()) return;
    void bridge.adminStreamStop({ workspaceId }).catch(() => {
    });
  }, [bridge, mekaCurrent, workspaceId]);

  const start = useCallback(async () => {
    const phase = lifecycleRef.current.phase;
    if (!bridge || !mekaCurrent() || !mekaVisibleRef.current || stoppingRef.current ||
      phase === 'starting' || phase === 'stopping' || adminStreamPhaseConnected(phase)) return;
    const t = translateRef.current();
    if (blockedActionKey) return;
    emit({ type: 'start-request' });
    mekaStartDispatchedRef.current = true;
    try {
      const receipt = await bridge.adminStreamStart({ workspaceId, mekaViewerOnly: true });
      if (!mekaCurrent() || lifecycleRef.current.phase !== 'starting') return;
      if (!mekaVisibleRef.current) {
        releaseOwnership();
        emit({ type: 'remote-stopped' });
        return;
      }
      const started = normalizeWorkspaceAdminStreamStart(receipt);
      if (!started || receipt.workspaceId !== workspaceId) throw new Error(t('remoteWorkspace.error.unknown'));
      viewerSessionIdRef.current = started.viewerSessionId;
      emit({ type: 'start-accepted', status: started.status });
    } catch (error) {
      if (!mekaCurrent() || !mekaVisibleRef.current) return;
      const failure = {
        text: t('remoteWorkspace.session.streamFailed', { message: psbFailureText(t, error) }),
        detail: null,
      };
      emit({ type: 'start-failed', failure });
      showFailureToast(failure);
    } finally {
      mekaStartDispatchedRef.current = false;
    }
  }, [blockedActionKey, bridge, emit, mekaCurrent, releaseOwnership, showFailureToast, workspaceId]);

  const stopInternal = useCallback(
    async (options: { readonly updateUi: boolean }): Promise<void> => {

      if (!bridge || stoppingRef.current) return;
      const phase = lifecycleRef.current.phase;
      if (phase === 'idle' || phase === 'error' || phase === 'stopping') {
        if (options.updateUi) onClearPictureRef.current();
        return;
      }
      stoppingRef.current = true;
      if (options.updateUi) emit({ type: 'stop-request' });
      let failure: StreamFailureBanner | null = null;
      try {
        await bridge.adminStreamStop({ workspaceId });
      } catch {
        failure = {
          text: translateRef.current()('remoteWorkspace.session.stopFailed'),
          detail: null,
        };
        if (mekaCurrent()) showFailureToast(failure);
      } finally {
        stoppingRef.current = false;
        if (mekaCurrent()) {
          resetViewer();
          if (options.updateUi) emit({ type: 'stopped', failure });

        }
      }
    },
    [bridge, emit, mekaCurrent, resetViewer, showFailureToast, workspaceId],
  );

  const stop = useCallback(() => {
    void stopInternal({ updateUi: true });
  }, [stopInternal]);

  useEffect(() => {
    if (!bridge) return undefined;
    return bridge.onAdminStreamEvent((event) => {
      if (!mekaCurrent()) return;
      const viewerSessionId = viewerSessionIdRef.current;
      if (!viewerSessionId || event.sessionId !== viewerSessionId) return;
      if (event.type === 'cursor') return;
      if (event.type === 'frame') {
        if (!mekaVisibleRef.current || !adminStreamPhaseConnected(lifecycleRef.current.phase)) return;
        onFrameRef.current(event.payload);
        return;
      }
      if (event.type === 'status') {
        const next = readPsbAdminStreamStatus(event.status);
        if (next) emit({ type: 'status', status: next });
        return;
      }
      if (event.type === 'closed') {
        if (event.reason === 'superseded') return;
        const current = lifecycleRef.current.phase;
        if (current === 'idle' || current === 'stopping') {
          resetViewer();
          return;
        }
        if (!adminStreamPhaseConnected(current)) return;
        resetViewer();
        releaseOwnership();
        const messageZh = event.detail?.messageZh?.trim() ?? null;
        const t = translateRef.current();

        if (messageZh) toast.info(messageZh);
        emit({ type: 'closed', note: messageZh });
        return;
      }
      if (!adminStreamPhaseConnected(lifecycleRef.current.phase)) return;
      resetViewer();
      releaseOwnership();
      const t = translateRef.current();
      const failure: StreamFailureBanner = {
        text: t('remoteWorkspace.session.streamFailed', {
          message: eventFailureMessage(t, event.failure),
        }),
        detail: null,
      };
      emit({ type: 'stream-error', failure });
      showFailureToast(failure);
    });
  }, [bridge, emit, mekaCurrent, releaseOwnership, resetViewer, showFailureToast]);

  useEffect(() => {
    if (!bridge || blockedActionKey) return undefined;
    let live = true;
    void bridge
      .adminStreamStatus({ workspaceId })
      .then((result) => {
        if (!live || !mekaCurrent()) return;
        const normalized = normalizeWorkspaceAdminStreamStatus(result);
        if (!normalized) return;
        if (result.viewerSessionId) viewerSessionIdRef.current = result.viewerSessionId;
        emit({ type: 'status', status: normalized });
      })
      .catch(() => {
      });
    return () => {
      live = false;
    };
  }, [blockedActionKey, bridge, emit, mekaCurrent, workspaceId]);

  const connected = adminStreamPhaseConnected(state.phase);
  useEffect(() => {
    if (
      !shouldReleasePsbStreamOnLeave({
        visible,
        connected,
        stopping: state.phase === 'stopping',
      })
    ) {
      return;
    }
    void stopInternal({ updateUi: true });
  }, [connected, state.phase, stopInternal, visible]);

  const previousBindingRef = useRef(contextViewerSessionId);
  useEffect(() => {
    const previous = previousBindingRef.current;
    previousBindingRef.current = contextViewerSessionId;
    if (previous === contextViewerSessionId) return;
    const phase = lifecycleRef.current.phase;
    if (!adminStreamPhaseConnected(phase)) return;
    const ours = viewerSessionIdRef.current;
    if (contextViewerSessionId === null || (ours !== null && contextViewerSessionId !== ours)) {

      resetViewer();
      releaseOwnership();
      emit({ type: 'remote-stopped' });

    }
  }, [

    contextViewerSessionId,
    emit,

    releaseOwnership,
    resetViewer,
  ]);

  useEffect(() => {
    if (state.phase !== 'connecting' && state.phase !== 'waiting-frame') return undefined;
    if (!bridge) return undefined;
    let live = true;
    const viewer = viewerSessionIdRef.current;
    const timer = window.setTimeout(() => {
      if (!mekaCurrent()) return;
      const phase = lifecycleRef.current.phase;
      if (phase !== 'connecting' && phase !== 'waiting-frame') return;
      void bridge
        .adminStreamStatus({ workspaceId })
        .then((result) => {
          if (!live || !mekaCurrent() || viewerSessionIdRef.current !== viewer) return;
          const current = lifecycleRef.current.phase;
          if (current !== 'connecting' && current !== 'waiting-frame') return;
          const next = normalizeWorkspaceAdminStreamStatus(result);
          if (!next) {
            resetViewer();
            releaseOwnership();
            emit({ type: 'remote-stopped' });
            return;
          }
          if (result.viewerSessionId) viewerSessionIdRef.current = result.viewerSessionId;
          emit({ type: 'status', status: next });
        })
        .catch(() => {
        });
    }, FIRST_FRAME_TIMEOUT_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [bridge, emit, mekaCurrent, releaseOwnership, resetViewer, state.phase, workspaceId]);

  const reportInputError = useCallback(
    (error: unknown) => {
      const now = Date.now();
      if (now - lastInputFailureAtRef.current < INPUT_FAILURE_THROTTLE_MS) return;
      lastInputFailureAtRef.current = now;
      if (!mekaCurrent() || !adminStreamPhaseConnected(lifecycleRef.current.phase)) return;

      resetViewer();
      releaseOwnership();
      const failure: StreamFailureBanner = {
        text: psbFailureText(translateRef.current(), error),
        detail: null,
      };
      emit({ type: 'stream-error', failure });
      showFailureToast(failure);
    },
    [emit, mekaCurrent, releaseOwnership, resetViewer, showFailureToast],
  );

  const reportFailure = useCallback(
    (text: string) => {
      if (!mekaCurrent() || !adminStreamPhaseConnected(lifecycleRef.current.phase)) return;
      resetViewer();
      releaseOwnership();
      emit({ type: 'stream-error', failure: { text, detail: null } });
      showFailureToast({ text });
    },
    [emit, mekaCurrent, releaseOwnership, resetViewer, showFailureToast],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;

      if (!bridge || !isDataOwnerGenerationCurrent(ownerRef.current) || stoppingRef.current) return;
      const phase = lifecycleRef.current.phase;
      if (!adminStreamPhaseConnected(phase) && !mekaStartDispatchedRef.current) return;
      void bridge.adminStreamStop({ workspaceId }).catch(() => {
      });
    };
  }, [bridge, workspaceId]);

  return {
    phase: state.phase,
    status: state.status,
    failure: state.failure,
    closedNote: state.closedNote,
    viewerSessionIdRef,
    start,
    reportMekaFramePainted,
    stop,
    reportInputError,
    reportFailure,
  };
}

export function adminStreamStartDisabled(input: {
  readonly bridgeReady: boolean;
  readonly playerAvailable: boolean;
  readonly capable: boolean;
  readonly phase: AdminStreamPhase;
}): boolean {
  if (input.phase === 'starting' || input.phase === 'stopping') return true;
  if (adminStreamPhaseConnected(input.phase)) return true;
  return !canManuallyStartPsbStream({
    bridgeReady: input.bridgeReady,
    playerAvailable: input.playerAvailable,
    capable: input.capable,
    starting: false,
  });
}

export function adminStreamStopDisabled(input: {
  readonly bridgeReady: boolean;
  readonly phase: AdminStreamPhase;
}): boolean {
  if (!input.bridgeReady) return true;
  if (input.phase === 'stopping' || input.phase === 'starting') return true;
  return !adminStreamPhaseConnected(input.phase);
}
