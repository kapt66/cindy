import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  psbWorkspaceHealth,
  type PsbOccupyWorkspaceResult,
  type PsbRemoteWorkspace,
} from '../../../../shared/psb-remote-workspace';
import { tryGetPsbRemoteBridge } from '../bridge';
import { releasePsbWorkspaceOccupancy } from '../draft/psbPendingReleaseLedger';
import {
  hydrateWorkspaceVcsNotice,
  rememberWorkspaceVcsNoticeWorkspaceLabel,
  useWorkspaceVcsNotices,
  type WorkspaceVcsNoticeState,
} from '../vcs/vcsNoticeStore';
import {
  psbFailureWithPersonName,
  psbOccupyTimeoutFailure,
  readPsbFailure,
  type PsbFailureInfo,
} from './psbFailure';
import {
  psbWorkspaceCreatedPayload,
  type RemoteWorkspacePickerCreated,
} from './psbSessionIdentity';
import {
  psbWorkspaceRowDisplayName,
  psbWorkspaceRowLabels,
  type PsbWorkspaceRowLabels,
} from './psbWorkspaceDisplay';

export const PSB_OCCUPY_TIMEOUT_MS = 20_000;

export interface PsbPendingOccupy {
  readonly workspace: PsbRemoteWorkspace;
}

export type PsbWorkspaceSelectOutcome =
  | {
      readonly kind: 'selected';
      readonly created: RemoteWorkspacePickerCreated;
      readonly releasedWorkspaceId: string | null;
    }
  | {
      readonly kind: 'confirm';
      readonly workspace: PsbRemoteWorkspace;
      readonly releasedWorkspaceId: string | null;
    }
  | { readonly kind: 'blocked' };

export interface PsbWorkspaceSelectionOptions {
  readonly open: boolean;
  readonly disabled?: boolean;
}

export interface PsbWorkspaceSelection {
  readonly workspaces: readonly PsbRemoteWorkspace[];
  readonly labels: ReadonlyMap<string, PsbWorkspaceRowLabels>;
  readonly listLoading: boolean;
  readonly listError: PsbFailureInfo | null;
  readonly actionError: PsbFailureInfo | null;
  readonly visibleActionError: PsbFailureInfo | null;
  readonly vcsNotice: WorkspaceVcsNoticeState | null;
  readonly occupyingId: string | null;
  readonly busy: boolean;
  readonly refresh: () => Promise<readonly PsbRemoteWorkspace[] | null>;
  readonly occupy: (workspace: PsbRemoteWorkspace) => Promise<RemoteWorkspacePickerCreated | null>;
  readonly pendingOccupy: PsbPendingOccupy | null;
  readonly requestSelect: (workspace: PsbRemoteWorkspace) => PsbWorkspaceSelectOutcome;
  readonly confirmOccupy: (note?: string) => Promise<RemoteWorkspacePickerCreated | null>;
  readonly cancelOccupy: () => void;
  readonly heldWorkspaceId: string | null;
  readonly handoffSelection: () => RemoteWorkspacePickerCreated | null;
  readonly cancel: () => void;
  readonly dismissError: () => void;
  readonly adoptWorkspace: (workspace: PsbRemoteWorkspace) => void;
}

interface OccupyAttempt {
  cancelled: boolean;
  releaseOnLateSuccess: boolean;
  releaseRequested: boolean;
}

interface HeldSelection {
  readonly workspaceId: string;
  readonly created: RemoteWorkspacePickerCreated;
  readonly newlyOccupied: boolean;
}

const OCCUPY_TIMEOUT_SIGNAL = Symbol('psb-occupy-timeout');

function withOccupyTimeout(
  call: Promise<PsbOccupyWorkspaceResult>,
  timeoutMs: number,
  onTimeout: () => void,
): Promise<PsbOccupyWorkspaceResult> {
  return new Promise<PsbOccupyWorkspaceResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(OCCUPY_TIMEOUT_SIGNAL);
    }, timeoutMs);
    call.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function usePsbWorkspaceSelection(
  options: PsbWorkspaceSelectionOptions,
): PsbWorkspaceSelection {
  const { open, disabled = false } = options;
  const { t } = useTranslation();

  const [workspaces, setWorkspaces] = useState<readonly PsbRemoteWorkspace[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<PsbFailureInfo | null>(null);
  const [actionError, setActionError] = useState<PsbFailureInfo | null>(null);
  const [occupyingId, setOccupyingId] = useState<string | null>(null);
  const [vcsNoticeWorkspaceId, setVcsNoticeWorkspaceId] = useState<string | null>(null);

  const vcsNoticeStates = useWorkspaceVcsNotices();
  const vcsNotice = useMemo(
    () => vcsNoticeStates.find((entry) => entry.workspaceId === vcsNoticeWorkspaceId) ?? null,
    [vcsNoticeStates, vcsNoticeWorkspaceId],
  );

  const aliveRef = useRef(true);
  const attemptRef = useRef<OccupyAttempt | null>(null);
  const heldRef = useRef<HeldSelection | null>(null);
  const [heldWorkspaceId, setHeldWorkspaceId] = useState<string | null>(null);
  const pendingRef = useRef<PsbPendingOccupy | null>(null);
  const [pendingOccupy, setPendingOccupy] = useState<PsbPendingOccupy | null>(null);

  const refresh = useCallback(async (): Promise<readonly PsbRemoteWorkspace[] | null> => {
    const bridge = tryGetPsbRemoteBridge();
    if (!bridge) {
      if (aliveRef.current) setListError(readPsbFailure(null));
      return null;
    }
    setListLoading(true);
    setListError(null);
    try {
      const result = await bridge.listWorkspaces();
      if (!aliveRef.current) return result.workspaces;
      setWorkspaces(result.workspaces);
      return result.workspaces;
    } catch (error) {
      if (aliveRef.current) setListError(readPsbFailure(error));
      return null;
    } finally {
      if (aliveRef.current) setListLoading(false);
    }
  }, []);

  const abandonAttempt = useCallback(() => {
    const attempt = attemptRef.current;
    if (!attempt) return;
    attempt.cancelled = true;
    attempt.releaseOnLateSuccess = true;
    attemptRef.current = null;
  }, []);

  const releaseHeldSelection = useCallback((reason: string): string | null => {
    const held = heldRef.current;
    if (!held) return null;
    heldRef.current = null;
    setHeldWorkspaceId(null);
    if (!held.newlyOccupied) return null;
    void releasePsbWorkspaceOccupancy(tryGetPsbRemoteBridge(), held.workspaceId, reason);
    return held.workspaceId;
  }, []);

  const dismissError = useCallback(() => {
    setActionError(null);
    setVcsNoticeWorkspaceId(null);
  }, []);

  const adoptWorkspace = useCallback((workspace: PsbRemoteWorkspace) => {
    setWorkspaces((previous) => [
      workspace,
      ...previous.filter((candidate) => candidate.id !== workspace.id),
    ]);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      abandonAttempt();
      pendingRef.current = null;
      releaseHeldSelection('selection unmounted before handoff');
    };
  }, [abandonAttempt, releaseHeldSelection]);

  useEffect(() => {
    if (!open) {
      abandonAttempt();
      pendingRef.current = null;
      setPendingOccupy(null);
      releaseHeldSelection('selection closed before handoff');
      return undefined;
    }
    setActionError(null);
    setVcsNoticeWorkspaceId(null);
    pendingRef.current = null;
    setPendingOccupy(null);
    void refresh();
    const bridge = tryGetPsbRemoteBridge();
    if (!bridge) return undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = bridge.onWorkspaceChanged((event) => {
        const changed = event.workspace;
        setWorkspaces((previous) => {
          const index = previous.findIndex((workspace) => workspace.id === event.workspaceId);
          if (index < 0) return previous;
          if (!changed) return previous.filter((workspace) => workspace.id !== event.workspaceId);
          const next = [...previous];
          next[index] = changed;
          return next;
        });
      });
    } catch {
      unsubscribe = undefined;
    }
    return () => unsubscribe?.();
  }, [open, refresh, releaseHeldSelection]);

  const enrichOccupiedFailure = useCallback(
    async (failure: PsbFailureInfo, workspaceId: string): Promise<PsbFailureInfo> => {
      if (failure.messageKey !== 'remoteWorkspace.error.occupiedByOther') {
        if (failure.code && /OCCUPIED/i.test(failure.code)) void refresh();
        return failure;
      }
      if (failure.personName) return failure;
      const next = await refresh();
      const personName =
        next?.find((workspace) => workspace.id === workspaceId)?.occupancy.personName ?? null;
      return psbFailureWithPersonName(failure, personName);
    },
    [refresh],
  );

  const occupy = useCallback(
    async (
      workspace: PsbRemoteWorkspace,
      note = '',
    ): Promise<RemoteWorkspacePickerCreated | null> => {
      const bridge = tryGetPsbRemoteBridge();
      if (!bridge || disabled) return null;
      if (!psbWorkspaceHealth(workspace).canStartSession) return null;
      if (attemptRef.current) return null;

      const workspaceId = workspace.id;
      rememberWorkspaceVcsNoticeWorkspaceLabel(workspaceId, psbWorkspaceRowDisplayName(workspace));

      const attempt: OccupyAttempt = {
        cancelled: false,
        releaseOnLateSuccess: false,
        releaseRequested: false,
      };
      attemptRef.current = attempt;
      setOccupyingId(workspaceId);
      setActionError(null);
      setVcsNoticeWorkspaceId(null);

      const releaseAbandonedOccupation = (reason: string) => {
        if (attempt.releaseRequested) return;
        attempt.releaseRequested = true;
        void releasePsbWorkspaceOccupancy(bridge, workspaceId, reason);
      };

      const noteText = note.trim();
      const call = bridge.occupyWorkspace({
        workspaceId,
        ...(noteText ? { note: noteText } : {}),
      });
      call.then(
        () => {
          if (!attempt.releaseOnLateSuccess) return;
          releaseAbandonedOccupation('occupy settled after the selection was abandoned');
        },
        () => undefined,
      );

      try {
        await withOccupyTimeout(call, PSB_OCCUPY_TIMEOUT_MS, () => {
          attempt.releaseOnLateSuccess = true;
        });
        if (attempt.cancelled || !aliveRef.current) {
          attempt.releaseOnLateSuccess = true;
          releaseAbandonedOccupation('selection cancelled');
          return null;
        }
        void hydrateWorkspaceVcsNotice(workspaceId);
        return psbWorkspaceCreatedPayload(workspace);
      } catch (error) {
        if (attempt.cancelled || !aliveRef.current) return null;
        const failure =
          error === OCCUPY_TIMEOUT_SIGNAL ? psbOccupyTimeoutFailure() : readPsbFailure(error);
        setVcsNoticeWorkspaceId(workspaceId);
        void hydrateWorkspaceVcsNotice(workspaceId);
        const enriched = await enrichOccupiedFailure(failure, workspaceId);
        if (!aliveRef.current || attempt.cancelled) return null;
        setActionError(enriched);
        return null;
      } finally {
        if (attemptRef.current === attempt) attemptRef.current = null;
        if (aliveRef.current) setOccupyingId(null);
      }
    },
    [disabled, enrichOccupiedFailure],
  );

  const requestSelect = useCallback(
    (workspace: PsbRemoteWorkspace): PsbWorkspaceSelectOutcome => {
      if (disabled || attemptRef.current) return { kind: 'blocked' };
      const health = psbWorkspaceHealth(workspace);
      if (!health.canStartSession) return { kind: 'blocked' };
      const held = heldRef.current;
      if (held && held.workspaceId === workspace.id) {
        pendingRef.current = null;
        setPendingOccupy(null);
        dismissError();
        return { kind: 'selected', created: held.created, releasedWorkspaceId: null };
      }
      const releasedWorkspaceId =
        held && held.newlyOccupied
          ? releaseHeldSelection('selected another workspace before handoff')
          : null;
      pendingRef.current = null;
      setPendingOccupy(null);
      dismissError();
      if (health.lock === 'mine') {
        const created = psbWorkspaceCreatedPayload(workspace);
        heldRef.current = { workspaceId: workspace.id, created, newlyOccupied: false };
        setHeldWorkspaceId(workspace.id);
        return { kind: 'selected', created, releasedWorkspaceId };
      }
      const pending: PsbPendingOccupy = { workspace };
      pendingRef.current = pending;
      setPendingOccupy(pending);
      return { kind: 'confirm', workspace, releasedWorkspaceId };
    },
    [disabled, dismissError, releaseHeldSelection],
  );

  const confirmOccupy = useCallback(
    async (note = ''): Promise<RemoteWorkspacePickerCreated | null> => {
      const pending = pendingRef.current;
      if (!pending) return null;
      pendingRef.current = null;
      setPendingOccupy(null);
      if (disabled) return null;
      const workspace = pending.workspace;
      const held = heldRef.current;
      if (held && held.workspaceId === workspace.id) return held.created;
      const created = await occupy(workspace, note);
      if (!created) return null;
      heldRef.current = { workspaceId: workspace.id, created, newlyOccupied: true };
      setHeldWorkspaceId(workspace.id);
      return created;
    },
    [disabled, occupy],
  );

  const cancelOccupy = useCallback(() => {
    pendingRef.current = null;
    setPendingOccupy(null);
  }, []);

  const handoffSelection = useCallback((): RemoteWorkspacePickerCreated | null => {
    const held = heldRef.current;
    heldRef.current = null;
    setHeldWorkspaceId(null);
    pendingRef.current = null;
    setPendingOccupy(null);
    return held?.created ?? null;
  }, []);

  const cancel = useCallback(() => {
    abandonAttempt();
    cancelOccupy();
    releaseHeldSelection('selection cancelled before handoff');
  }, [abandonAttempt, cancelOccupy, releaseHeldSelection]);

  const labels = useMemo(() => psbWorkspaceRowLabels(workspaces), [workspaces]);

  return {
    workspaces,
    labels,
    listLoading,
    listError,
    actionError,
    visibleActionError: vcsNotice ? null : actionError,
    vcsNotice,
    occupyingId,
    busy: occupyingId !== null,
    refresh,
    occupy,
    pendingOccupy,
    requestSelect,
    confirmOccupy,
    cancelOccupy,
    heldWorkspaceId,
    handoffSelection,
    cancel,
    dismissError,
    adoptWorkspace,
  };
}
