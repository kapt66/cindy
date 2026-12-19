import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import {
  getDraft,
  patchDraft,
  type NewMakerDraft,
  type NewMakerDraftPsbTarget,
} from '@/state/newMakerDraft';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import { tryGetPsbRemoteBridge, type PsbRemoteBridge } from '@/features/remote-workspace/bridge';
import {
  buildPsbDraftTarget,
  type PsbDraftRouteTarget,
} from '@/features/remote-workspace/draft/psbDraftTarget';
import {
  createPsbSessionGate,
  releasePsbDraftTarget,
  type PsbEnsureResult,
  type PsbSessionGate,
} from '@/features/remote-workspace/draft/psbDraftSession';
import type { RemoteWorkspacePickerCreated } from '@/features/remote-workspace/dialog/psbDialogModel';
import type { PsbAgentKind } from '../../../shared/psb-remote-workspace';

import {
  consumeNewMakerNavigationIntent,
  type NewMakerNavigationIntent,
} from './lib/newMakerRouteState';

export interface UsePsbDraftTargetOptions {
  draft: NewMakerDraft;
  getBridge?: () => PsbRemoteBridge | null;
  applyTarget: (target: NewMakerDraftPsbTarget) => void;
  dataOwnerId: string | null;
  location: {
    pathname: string;
    search: string;
    hash: string;
    state: unknown;
    key: string;
  };
  navigate: (to: string, options: { replace: boolean; state: unknown }) => void;
  intent: NewMakerNavigationIntent | null;
  isBusy: () => boolean;
  toastWarning: (message: string) => void;
  t: (key: string) => string;
  logWarn: (message: string, error: unknown) => void;
}

export interface PsbDraftTargetController {
  applyNavigationIntent: () => void;
  selectWorkspace: (created: RemoteWorkspacePickerCreated | PsbDraftRouteTarget) => boolean;
  ensureSessionForSend: (
    agentKind: PsbAgentKind,
    title?: string | null,
    metadata?: { readonly providerId?: string | null; readonly model?: string | null },
  ) => Promise<PsbEnsureResult | null>;
  commit: () => void;
  isCommitted: () => boolean;
  occupiedTarget: () => NewMakerDraftPsbTarget | null;
}

export function usePsbDraftTarget(options: UsePsbDraftTargetOptions): PsbDraftTargetController {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const psbTarget = options.draft.psbTarget;
  const psbTargetRef = useRef<NewMakerDraftPsbTarget | null>(psbTarget);
  psbTargetRef.current = psbTarget;

  const occupiedTargetRef = useRef<NewMakerDraftPsbTarget | null>(psbTarget);
  occupiedTargetRef.current = psbTarget;
  const committedRef = useRef(false);
  const ownerStampRef = useRef(getDataOwnerGeneration());
  ownerStampRef.current = getDataOwnerGeneration();

  const gateRef = useRef<PsbSessionGate | null>(null);
  const bridgeOf = useCallback(
    () => optionsRef.current.getBridge?.() ?? tryGetPsbRemoteBridge(),
    [],
  );
  if (!gateRef.current) gateRef.current = createPsbSessionGate();
  const handledIntentRef = useRef<string | null>(null);

  const release = useCallback((target: NewMakerDraftPsbTarget | null) => {
    releasePsbDraftTarget(target, {
      getBridge: bridgeOf,
      logWarn: (message, error) => optionsRef.current.logWarn(message, error),
    });
  }, []);

  const apply = useCallback((next: NewMakerDraftPsbTarget) => {
    committedRef.current = false;
    gateRef.current?.reset();
    occupiedTargetRef.current = next;
    optionsRef.current.applyTarget(next);
  }, []);

  const previousTargetRef = useRef<NewMakerDraftPsbTarget | null>(psbTarget);
  useEffect(() => {
    const previous = previousTargetRef.current;
    previousTargetRef.current = psbTarget;
    if (!previous) return;
    if (psbTarget && previous.workspaceId === psbTarget.workspaceId) return;
    gateRef.current?.reset();
    if (committedRef.current) return;
    release(previous);
  }, [psbTarget, release]);

  useEffect(
    () => () => {
      const abandoned = occupiedTargetRef.current;
      const committed = committedRef.current;
      gateRef.current?.reset();
      if (!abandoned || committed) return;
      release(abandoned);
      if (!isDataOwnerGenerationCurrent(ownerStampRef.current)) return;
      const current = getDraft();
      if (current.psbTarget?.workspaceId !== abandoned.workspaceId) return;
      patchDraft({ psbTarget: null });
    },
    [release],
  );

  const applyNavigationIntent = useCallback(() => {
    const { intent, dataOwnerId, location, navigate } = optionsRef.current;
    if (!intent || intent.kind !== 'psbTarget' || !dataOwnerId) return;
    const token = `${dataOwnerId}:${intent.requestId}`;
    if (handledIntentRef.current !== token) {
      handledIntentRef.current = token;
      const next = buildPsbDraftTarget(intent);
      const current = getDraft().psbTarget;
      if (current && current.workspaceId === next.workspaceId) {
        next.sessionId = current.sessionId ?? null;
      }
      apply(next);
    }
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: consumeNewMakerNavigationIntent(location.state, intent),
    });
  }, [apply]);

  const selectWorkspace = useCallback(
    (created: RemoteWorkspacePickerCreated | PsbDraftRouteTarget) => {
      const deps = optionsRef.current;
      if (deps.isBusy()) {
        const current = psbTargetRef.current;
        if (current?.workspaceId !== created.workspaceId) {
          const bridge = bridgeOf();
          if (bridge) {
            void bridge.releaseWorkspace({ workspaceId: created.workspaceId }).catch((error) => {
              deps.logWarn(
                'psb: releasing the workspace occupied by a rejected selection failed',
                error,
              );
            });
          }
        }
        deps.toastWarning(deps.t('remoteWorkspace.draft.actionBusy'));
        return false;
      }
      const next = buildPsbDraftTarget(created);
      const current = psbTargetRef.current;
      if (current && current.workspaceId === next.workspaceId) {
        next.sessionId = current.sessionId ?? null;
      }
      apply(next);
      return true;
    },
    [apply],
  );

  const ensureSessionForSend = useCallback(
    async (
      agentKind: PsbAgentKind,
      title?: string | null,
      metadata?: { readonly providerId?: string | null; readonly model?: string | null },
    ): Promise<PsbEnsureResult | null> => {
      const target = getDraft().psbTarget;
      if (!target) return null;
      const owner = getDataOwnerGeneration();
      return gateRef.current!.ensure({
        target,
        agentKind,
        title: title ?? null,
        providerId: metadata?.providerId ?? null,
        model: metadata?.model ?? null,
        getBridge: bridgeOf,
        projectBridge: window.electronAPI?.psbRemote,
        isCurrentTarget: () => {
          const current = getDraft().psbTarget;
          return isDataOwnerGenerationCurrent(owner) && current?.workspaceId === target.workspaceId;
        },
        onSessionCreated: (sessionId) => {
          const current = getDraft().psbTarget;
          if (!isDataOwnerGenerationCurrent(owner) || current?.workspaceId !== target.workspaceId) return false;
          patchDraft({ psbTarget: { ...current, sessionId } });
          return getDraft().psbTarget?.sessionId === sessionId;
        },
      });
    },
    [],
  );

  const commit = useCallback(() => {
    committedRef.current = true;
    gateRef.current?.reset();
  }, []);

  const navigationIntent = options.intent;
  const locationKey = options.location.key;
  useLayoutEffect(() => {
    applyNavigationIntent();
  }, [applyNavigationIntent, navigationIntent, locationKey]);

  return useMemo<PsbDraftTargetController>(
    () => ({
      applyNavigationIntent,
      selectWorkspace,
      ensureSessionForSend,
      commit,
      isCommitted: () => committedRef.current,
      occupiedTarget: () => occupiedTargetRef.current,
    }),
    [applyNavigationIntent, selectWorkspace, ensureSessionForSend, commit],
  );
}
