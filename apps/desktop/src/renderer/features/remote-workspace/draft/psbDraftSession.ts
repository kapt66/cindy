import type { NewMakerDraftPsbTarget } from '@/state/newMakerDraft';
/**
 * 草稿页的「首条消息懒建 PSB 会话」与「放弃草稿归还远端资源」。
 *
 * ## 为什么懒建
 *
 * 产品口径（2026-11-25）：新建远程工作区时**不选引擎**，Harness/模型在草稿页按既有链路选。
 * 所以弹窗只占用工作区，PSB 会话必须等到用户真正发出第一句话、引擎已经确定时才创建：
 *
 *   · 引擎取发送那一帧草稿的 vendor（`vendorToPsbAgentKind`）；
 *   · 建会话失败 → 不建本地会话、停留草稿重试；
 *   · 重试复用同一个 `clientRequestId`（PSB 侧去重），成功后把 `sessionId` 回写草稿目标，
 *     后续重试/重发直接复用，不会产生第二条 PSB 会话。
 *
 * ## 孤儿会话（2026-11-26 独立审查修复）
 *
 * 「建会话成功」不等于「这条草稿接手了它」：从 createSession 落地到调用方把 `sessionId` 写回
 * 草稿之间，目标可能被换掉/提交。旧实现在 gate 判过之后就清掉去重键、回调静默 return，
 * 结果远端留下一条**没人引用的 PSB 会话**，而重试因为去重键已清会再建第二条。
 * 现在：
 *   · `onSessionCreated` 返回**是否采纳**（真正写进草稿才返回 true）；
 *   · 未采纳 → 尽力 `stopSession`，并**保留去重键**（重试时 PSB 按同一键拿回同一条会话，
 *     不会多建一条；用户彻底放弃则 `reset()` 清键）；
 *   · 目标在等待期间被换掉（`isCurrentTarget()` 为 false）同样保留去重键。
 *
 * 这一层不依赖 React/Electron：bridge 与当前目标检查都由调用方注入，单测可以直接钉住
 * 「成功 / 失败 / 在途合并 / 目标已变 / 回调不采纳」五条分支。
 */

import { psbDraftProjectId, psbDraftWorkingDir, type NewMakerDraftPsbTarget } from '@/state/newMakerDraft';
import type { PsbRemoteProjectBridge } from '../../../../shared/psb-remote-project';

import {
  buildPsbRemoteHostId,
  isPsbSessionHeaderTransport,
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
    workingDir: psbDraftWorkingDir(target),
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
  projectBridge?: Pick<PsbRemoteProjectBridge, 'createProjectAgentSession'>;
  /** 结果落地前重新读草稿，确认仍指向同一个工作区（用户可能在等待期间换了目标）。 */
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
      const projectId = psbDraftProjectId(target.workspaceId);
      if (projectId && !input.projectBridge?.createProjectAgentSession) return { ok: false, reason: 'unavailable' };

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
          const created = projectId
            ? await input.projectBridge!.createProjectAgentSession(projectId, {
                agentKind, clientRequestId: requestId, ...(title?.trim() ? { title: title.trim() } : {}),
              })
            : await createSessionOnce(false);
          const sessionId = created.session.id;
          if (typeof sessionId !== 'string' || !isPsbSessionHeaderTransport(buildPsbRemoteHostId(sessionId))) {
            throw new Error('Invalid PSB session identifier');
          }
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
  if (psbDraftProjectId(target.workspaceId)) {
    if (target.sessionId) {
      void bridge.stopSession({ sessionId: target.sessionId }).catch((error) => warn('Could not stop abandoned project session', error));
    }
    return;
  }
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
