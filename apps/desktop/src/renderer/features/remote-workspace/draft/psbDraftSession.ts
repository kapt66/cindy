import type { NewMakerDraftPsbTarget } from '@/state/newMakerDraft';

import {
  buildPsbRemoteHostId,
  buildPsbVirtualWorkingDir,
  type PsbAgentKind,
} from '../../../../shared/psb-remote-workspace';
import type { PsbRemoteBridge } from '../bridge';
import { readPsbFailure, type PsbFailureInfo } from '../dialog/psbFailure';
import { createPsbClientRequestId } from '../dialog/psbSessionIdentity';
import {
  isPsbOccupyRequiredFailure,
  requestPsbOccupyConfirmationForWorkspace,
} from '../occupyRequired';
import { releasePsbWorkspaceOccupancy } from './psbPendingReleaseLedger';

export interface PsbDraftSession {
  sessionId: string;
  remoteHostId: string;
  workingDir: string;
}

const PSB_DRAFT_STOP_TIMEOUT_MS = 3000;

export function psbSessionOfTarget(
  target: Pick<NewMakerDraftPsbTarget, 'workspaceId' | 'directoryName'>,
  sessionId: string,
): PsbDraftSession {
  return {
    sessionId,
    remoteHostId: buildPsbRemoteHostId(sessionId),
    workingDir: buildPsbVirtualWorkingDir({
      workspaceId: target.workspaceId,
      directoryName: target.directoryName,
    }),
  };
}

export type PsbEnsureFailure =
  | { reason: 'failed'; failure: PsbFailureInfo }
  | { reason: 'stale' }
  | { reason: 'unavailable' };

export type PsbEnsureResult =
  | { ok: true; session: PsbDraftSession }
  | ({ ok: false } & PsbEnsureFailure);

export interface PsbSessionEnsureInput {
  target: NewMakerDraftPsbTarget;
  agentKind: PsbAgentKind;
  title?: string | null;
  getBridge: () => PsbRemoteBridge | null;
  isCurrentTarget: () => boolean;
  onSessionCreated: (sessionId: string) => boolean;
}

export interface PsbSessionGate {
  ensure(input: PsbSessionEnsureInput): Promise<PsbEnsureResult>;
  reset(): void;
}

export function createPsbSessionGate(): PsbSessionGate {
  let inFlight: Promise<PsbEnsureResult> | null = null;
  let inFlightTicket: object | null = null;
  const heldTicket = (): object | null => inFlightTicket;
  let clientRequestId: string | null = null;

  return {
    async ensure(input) {
      const { target, agentKind, title, getBridge, isCurrentTarget, onSessionCreated } = input;
      if (target.sessionId) {
        return { ok: true, session: psbSessionOfTarget(target, target.sessionId) };
      }
      if (inFlight) return inFlight;
      const bridge = getBridge();
      if (!bridge) return { ok: false, reason: 'unavailable' };

      clientRequestId ??= createPsbClientRequestId();
      const requestId = clientRequestId;
      const workspaceId = target.workspaceId;
      const ticket: object = {};
      const createSessionOnce = async (
        retrying: boolean,
      ): Promise<Awaited<ReturnType<PsbRemoteBridge['createSession']>>> => {
        try {
          return await bridge.createSession({
            workspaceId,
            agentKind,
            clientRequestId: requestId,
            ...(title?.trim() ? { title: title.trim() } : {}),
          });
        } catch (error) {
          if (!retrying && isPsbOccupyRequiredFailure(error)) {
            const attempted = await requestPsbOccupyConfirmationForWorkspace({
              workspaceId,
              workspaceName: target.workspaceTitle ?? '',
            });
            if (attempted?.status === 'occupied') return createSessionOnce(true);
          }
          throw error;
        }
      };
      const session = (async (): Promise<PsbEnsureResult> => {
        try {
          const created = await createSessionOnce(false);
          const sessionId = created.session.id;
          if (!isCurrentTarget()) {
            void bridge.stopSession({ sessionId }).catch(() => undefined);
            return { ok: false, reason: 'stale' };
          }
          const adopted = onSessionCreated(sessionId) !== false;
          if (!adopted) {
            void bridge.stopSession({ sessionId }).catch(() => undefined);
            return { ok: false, reason: 'stale' };
          }
          clientRequestId = null;
          return { ok: true, session: psbSessionOfTarget(target, sessionId) };
        } catch (error) {
          return { ok: false, reason: 'failed', failure: readPsbFailure(error) };
        } finally {
          if (heldTicket() === ticket) {
            inFlight = null;
            inFlightTicket = null;
          }
        }
      })();
      inFlight = session;
      inFlightTicket = ticket;
      return session;
    },
    reset() {
      inFlight = null;
      clientRequestId = null;
    },
  };
}

export function releasePsbDraftTarget(
  target: Pick<NewMakerDraftPsbTarget, 'workspaceId' | 'sessionId'> | null,
  deps: {
    getBridge: () => PsbRemoteBridge | null;
    logWarn?: (message: string, error: unknown) => void;
  },
): void {
  if (!target) return;
  const bridge = deps.getBridge();
  if (!bridge) return;
  const warn = deps.logWarn ?? (() => undefined);
  const stopSettled = target.sessionId
    ? Promise.race([
        bridge.stopSession({ sessionId: target.sessionId }).catch((error) => {
          warn('[psb] stop abandoned PSB session failed (ignored)', error);
        }),
        new Promise<void>((resolve) => {
          setTimeout(resolve, PSB_DRAFT_STOP_TIMEOUT_MS);
        }),
      ])
    : Promise.resolve();
  void stopSettled.then(() =>
    releasePsbWorkspaceOccupancy(bridge, target.workspaceId, 'abandon draft'),
  );
}
