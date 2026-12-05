/**
 * 「远程工作区 › 服务器管理」的数据与动作 hook。
 *
 * ## 数据节奏
 *
 * - **空闲**：面板可见、没有在途操作时，立即读一次 `SERVER_STATUS`，之后每 30 秒读一次；
 *   窗口重新聚焦 / 页面重新可见时补读。页签不可见、组件卸载、有在途操作时不读。
 * - **操作中**：构建 / 启停 / 配置 / 写 Unity 地址都由 `useMekaExecutionTask` 管理；
 *   动作受理后每 2 秒读一次 `SERVER_OPERATION`，直到终态或超时。轮询**不重发写**：超时只报
 *   「结果未知」，由用户刷新状态确认。
 *
 * ## 失败语义
 *
 * - `serverStatus` 的 `unavailable`：保留上一份状态；从未读到过才进失败空态。临时失败用全局
 *   toast，不占布局；同一句失败不重复弹。
 * - `unsupported`：旧 PSB / 旧客户端，页面显示「此版本不支持」，不当网络失败。
 * - 写操作需要占用：结果 `rejected` 且码是 `WORKSPACE_NOT_OCCUPIED`（或旧码
 *   `PSB_WORKSPACE_NOT_OCCUPIED`）时复用 `occupyRequired` 的「确认 → 占用 → 只重试一次」；
 *   用户取消则静默结束，不重发写。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { useOptionalConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

import type {
  PsbWorkspaceServerAction,
  PsbWorkspaceServerActionInput,
  PsbWorkspaceServerActionResult,
  PsbWorkspaceServerConfig,
  PsbWorkspaceServerOperation,
  PsbWorkspaceServerOperationResult,
  PsbWorkspaceServerStatus,
} from '../../../../shared/psb-workspace-server';
import { readPsbWorkspaceServerOperationResult } from '../../../../shared/psb-workspace-server';
import {
  psbAdminContextCanOperate,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { psbWorkspaceInstanceName } from '../dialog/psbWorkspaceDisplay';
import {
  useMekaExecutionTask,
  type MekaExecutionTaskReport,
  type MekaExecutionTaskResult,
} from '../operations/useMekaExecutionTask';
import {
  confirmAndOccupyPsbWorkspaceDetailed,
  isPsbOccupyRequiredFailure,
} from '../occupyRequired';
import { psbFailureText } from '../psbFailureText';
import { isWorkspaceServerTerminal } from './psbWorkspaceServer';
import { tryGetPsbWorkspaceServerBridge } from './psbWorkspaceServerBridge';

export const SERVER_STATUS_REFRESH_MS = 30_000;
export const SERVER_OPERATION_POLL_MS = 2_000;
export const SERVER_OPERATION_TIMEOUT_MS = 15 * 60_000;

export type WorkspaceServerReadState =
  'loading' | 'ready' | 'unsupported' | 'failed' | 'unavailable';

const ACTION_LABEL_KEYS: Record<PsbWorkspaceServerAction, string> = {
  build: 'remoteWorkspace.server.actionBuild',
  start: 'remoteWorkspace.server.actionStart',
  stop: 'remoteWorkspace.server.actionStop',
  configure: 'remoteWorkspace.server.actionSaveConfig',
  'set-unity-address': 'remoteWorkspace.admin.serverLocal',
  'clear-unity-address': 'remoteWorkspace.admin.serverIntranet',
};

const OCCUPY_REQUIRED_CODES = new Set(['WORKSPACE_NOT_OCCUPIED', 'PSB_WORKSPACE_NOT_OCCUPIED']);

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function occupyRequired(result: PsbWorkspaceServerActionResult): boolean {
  return result.kind === 'rejected' && OCCUPY_REQUIRED_CODES.has(result.code);
}

function actionRequest(
  workspaceId: string,
  action: PsbWorkspaceServerAction,
  input: { readonly config?: PsbWorkspaceServerConfig; readonly address?: string },
): PsbWorkspaceServerActionInput | null {
  if (action === 'configure') {
    return input.config ? { workspaceId, action, config: input.config } : null;
  }
  if (action === 'set-unity-address') {
    return input.address ? { workspaceId, action, address: input.address } : null;
  }
  return { workspaceId, action };
}

export interface UseWorkspaceServerInput {
  readonly context: PsbWorkspaceAdminContext;
  readonly visible: boolean;
}

interface MekaServerActionOptions {
  readonly config?: PsbWorkspaceServerConfig;
  readonly address?: string;
  /** The logs dialog owns presentation for the Start flow, including an implicit build. */
  readonly mekaReport?: (update: MekaExecutionTaskReport) => void;
}

export interface WorkspaceServerHook {
  readonly bridgeAvailable: boolean;
  readonly readState: WorkspaceServerReadState;
  readonly status: PsbWorkspaceServerStatus | null;
  readonly readErrorZh: string | null;
  readonly busy: boolean;
  readonly mekaOccupancyRevision: number;
  readonly refresh: () => Promise<void>;
  readonly runAction: (
    action: PsbWorkspaceServerAction,
    input?: MekaServerActionOptions,
  ) => Promise<MekaExecutionTaskResult | undefined>;
  readonly dialog: ReturnType<typeof useMekaExecutionTask>['dialog'];
}

export function useWorkspaceServer(input: UseWorkspaceServerInput): WorkspaceServerHook {
  const { t } = useTranslation();
  const confirmDialog = useOptionalConfirmDialog();
  const { context, visible } = input;
  const workspaceId = context.workspaceId;
  const mekaOwner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration, getDataOwnerGeneration);
  const [mekaConfirmedOccupancy, setMekaConfirmedOccupancy] = useState<{
    workspaceId: string;
    owner: typeof mekaOwner;
    revision: number;
  }>();
  const bridge = tryGetPsbWorkspaceServerBridge();
  const [status, setStatus] = useState<PsbWorkspaceServerStatus | null>(null);
  const [readState, setReadState] = useState<WorkspaceServerReadState>('loading');
  const [readErrorZh, setReadErrorZh] = useState<string | null>(null);
  const statusRef = useRef<PsbWorkspaceServerStatus | null>(null);
  const generation = useRef(0);
  const failureToastRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const workspaceRef = useRef(workspaceId);
  const mekaOccupancyScope = useRef<AbortController | null>(null);
  workspaceRef.current = workspaceId;

  useLayoutEffect(() => {
    const controller = new AbortController();
    mekaOccupancyScope.current = controller;
    return () => {
      mekaOccupancyScope.current = null;
      controller.abort();
    };
  }, [mekaOwner, workspaceId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 切换工作区或账号时，清空旧状态，从 loading 重读。
  // 父级另有 key 重挂兜底，这里保证直接复用 hook 的入口也不会串台。
  useEffect(() => {
    generation.current += 1;
    statusRef.current = null;
    setStatus(null);
    setReadState('loading');
    setReadErrorZh(null);
    failureToastRef.current = null;
  }, [mekaOwner, workspaceId]);

  const applyStatus = useCallback(
    (next: PsbWorkspaceServerStatus) => {
      if (workspaceRef.current !== workspaceId) return;
      statusRef.current = next;
      setStatus(next);
      setReadErrorZh(next.reasonZh);
      setReadState(next.supported ? 'ready' : 'unsupported');
    },
    [workspaceId],
  );

  const loadStatus = useCallback(async (): Promise<void> => {
    if (!bridge) {
      if (mountedRef.current) setReadState('unavailable');
      return;
    }
    const token = ++generation.current;
    const owner = getDataOwnerGeneration();
    try {
      const result = await bridge.serverStatus({ workspaceId });
      if (
        !mountedRef.current ||
        token !== generation.current ||
        workspaceRef.current !== workspaceId ||
        !isDataOwnerGenerationCurrent(owner)
      ) {
        return;
      }
      if (result.kind === 'unsupported') {
        setReadState('unsupported');
        return;
      }
      if (result.kind === 'unavailable') {
        if (!statusRef.current) setReadState('failed');
        setReadErrorZh(t('remoteWorkspace.server.readFailed'));
        const message = t('remoteWorkspace.server.readFailed');
        if (failureToastRef.current !== message) {
          failureToastRef.current = message;
          toast.error(message);
        }
        return;
      }
      applyStatus(result.status);
      failureToastRef.current = null;
    } catch {
      if (
        !mountedRef.current ||
        token !== generation.current ||
        workspaceRef.current !== workspaceId ||
        !isDataOwnerGenerationCurrent(owner)
      ) {
        return;
      }
      if (!statusRef.current) setReadState('failed');
      setReadErrorZh(t('remoteWorkspace.server.readFailed'));
      const message = t('remoteWorkspace.server.readFailed');
      if (failureToastRef.current !== message) {
        failureToastRef.current = message;
        toast.error(message);
      }
    }
  }, [applyStatus, bridge, mekaOwner, t, workspaceId]);

  const task = useMekaExecutionTask({
    scopeKey: visible && bridge ? JSON.stringify([workspaceId, 'server']) : null,
    presentation: 'dialog',
    title: t('remoteWorkspace.server.operationTitle'),
    visible,
    autoCloseOnSuccess: true,
    cancel: { disabledReason: t('mekaWorkspaceExecution.cannotTerminate') },
  });
  const { trigger } = task;

  const runAction = useCallback(
    (
      action: PsbWorkspaceServerAction,
      actionInput: MekaServerActionOptions = {},
    ): Promise<MekaExecutionTaskResult | undefined> => {
      if (
        !bridge ||
        !visible ||
        !psbAdminContextCanOperate(context) ||
        workspaceRef.current !== workspaceId
      ) {
        return Promise.resolve(undefined);
      }
      const actionLabel = t(ACTION_LABEL_KEYS[action]);
      const owner = getDataOwnerGeneration();
      const signal = mekaOccupancyScope.current?.signal;
      const isCurrent = () => mountedRef.current && workspaceRef.current === workspaceId &&
        signal?.aborted === false && isDataOwnerGenerationCurrent(owner);
      const workspaceName = psbWorkspaceInstanceName({
        directoryName: context.directoryName,
        workspaceTitle: context.title,
      });
      const request = actionRequest(workspaceId, action, actionInput);
      if (!request) {
        return Promise.resolve({
          outcome: 'failed',
          message: t('remoteWorkspace.server.operationFailed', { action: actionLabel }),
        });
      }

      const invoke = async (): Promise<PsbWorkspaceServerActionResult> => {
        try {
          return await bridge.serverAction(request);
        } catch (error) {
          if (!isPsbOccupyRequiredFailure(error)) return { kind: 'unavailable' };
          return { kind: 'rejected', code: 'PSB_WORKSPACE_NOT_OCCUPIED', message: null };
        }
      };

      const pending = trigger(async ({ report: reportToTask }) => {
        const report = actionInput.mekaReport ?? reportToTask;
        report({
          message: t('remoteWorkspace.server.operationRequested', { action: actionLabel }),
        });
        let result = await invoke();
        if (!isCurrent()) {
          return {
            outcome: 'cancelled',
            message: t('remoteWorkspace.server.operationCancelled', { action: actionLabel }),
          };
        }
        if (occupyRequired(result)) {
          if (!confirmDialog) {
            return {
              outcome: 'failed',
              message: t('remoteWorkspace.server.operationFailed', { action: actionLabel }),
            };
          }
          report({ message: t('remoteWorkspace.error.occupyRequired') });
          const outcome = await confirmAndOccupyPsbWorkspaceDetailed({
            t,
            confirm: async (copy) => (await confirmDialog.confirm(copy, signal)) && isCurrent(),
            workspaceName,
            workspaceId,
          });
          if (outcome.status === 'declined') {
            return {
              outcome: 'cancelled',
              message: t('remoteWorkspace.server.operationCancelled', { action: actionLabel }),
            };
          }
          if (outcome.status === 'failed') {
            return {
              outcome: 'failed',
              message: outcome.error == null
                ? t('remoteWorkspace.server.operationFailed', { action: actionLabel })
                : psbFailureText(t, outcome.error),
            };
          }
          if (isCurrent()) {
            setMekaConfirmedOccupancy((previous) => ({
              workspaceId, owner,
              revision: previous?.workspaceId === workspaceId && previous.owner === owner ? previous.revision + 1 : 1,
            }));
            result = await invoke();
          }
        }
        if (!isCurrent()) {
          return {
            outcome: 'cancelled',
            message: t('remoteWorkspace.server.operationCancelled', { action: actionLabel }),
          };
        }
        if (result.kind === 'unsupported') {
          return {
            outcome: 'failed',
            message: t('remoteWorkspace.server.emptyUnavailableTitle'),
          };
        }
        if (result.kind === 'unavailable') {
          return {
            outcome: 'unknown',
            message: t('remoteWorkspace.server.operationUnknown'),
          };
        }
        if (result.kind === 'rejected') {
          return {
            outcome: 'failed',
            message:
              result.message ??
              t('remoteWorkspace.server.operationFailed', { action: actionLabel }),
          };
        }

        report({ message: t('remoteWorkspace.server.operationRunning', { action: actionLabel }) });
        const startedAt = Date.now();
        let sentEvents = 0;
        while (isCurrent() && Date.now() - startedAt < SERVER_OPERATION_TIMEOUT_MS) {
          const viewResult = await bridge.serverOperation({
            workspaceId,
            operationId: result.operationId,
          });
          if (!isCurrent()) {
            return {
              outcome: 'cancelled',
              message: t('remoteWorkspace.server.operationCancelled', { action: actionLabel }),
            };
          }
          if (viewResult.kind === 'unsupported') {
            return {
              outcome: 'failed',
              message: t('remoteWorkspace.server.emptyUnavailableTitle'),
            };
          }
          if (viewResult.kind === 'unavailable') {
            return {
              outcome: 'unknown',
              message: t('remoteWorkspace.server.operationReadFailed'),
            };
          }
          const operation: PsbWorkspaceServerOperation = viewResult.view;
          const parsed: PsbWorkspaceServerOperationResult | null =
            readPsbWorkspaceServerOperationResult(operation.result);
          // Unity 地址只认随后 read 回来的 status：动作回执里的 status 不作为展示事实。
          const addressAction = action === 'set-unity-address' || action === 'clear-unity-address';
          if (parsed && !addressAction) applyStatus(parsed.status);

          const percent = operation.progress?.percent;
          if (typeof percent === 'number') {
            report({
              progress: {
                value: percent,
                total: 100,
                label: operation.progress?.step ?? actionLabel,
              },
            });
          }
          if (operation.progress?.text) report({ message: operation.progress.text });
          if (operation.progressEvents.length > sentEvents) {
            for (const event of operation.progressEvents.slice(sentEvents)) {
              const line = event.text ?? event.step;
              if (line) report({ log: line });
            }
            sentEvents = operation.progressEvents.length;
          }

          if (isWorkspaceServerTerminal(operation.state)) {
            switch (operation.state) {
              case 'succeeded': {
                // PSB 用户级失败也走 done：操作通道 succeeded，但 status.state==='failed'
                // 或 errorZh 非空。此时不能按成功关窗/弹成功 toast。
                const failed =
                  (parsed?.errorZh !== null && parsed?.errorZh !== undefined) ||
                  parsed?.status.state === 'failed';
                if (failed) {
                  return {
                    outcome: 'failed',
                    message:
                      parsed?.errorZh ??
                      parsed?.resultZh ??
                      t('remoteWorkspace.server.operationFailed', { action: actionLabel }),
                  };
                }
                return {
                  outcome: 'succeeded',
                  message:
                    parsed?.resultZh ??
                    parsed?.errorZh ??
                    t('remoteWorkspace.server.operationSucceeded', { action: actionLabel }),
                };
              }
              case 'failed':
                return {
                  outcome: 'failed',
                  message:
                    operation.errorZh ??
                    parsed?.errorZh ??
                    t('remoteWorkspace.server.operationFailed', { action: actionLabel }),
                };
              case 'cancelled':
                return {
                  outcome: 'cancelled',
                  message: t('remoteWorkspace.server.operationCancelled', { action: actionLabel }),
                };
              default:
                return {
                  outcome: 'unknown',
                  message: t('remoteWorkspace.server.operationUnknown'),
                };
            }
          }
          await wait(SERVER_OPERATION_POLL_MS);
        }
        return {
          outcome: 'unknown',
          message: t('remoteWorkspace.server.operationUnknown'),
        };
      }, actionInput.mekaReport !== undefined);
      return pending ?? Promise.resolve(undefined);
    },
    [applyStatus, bridge, confirmDialog, context, t, trigger, visible, workspaceId],
  );

  useEffect(() => {
    if (!visible) return undefined;
    if (!bridge) {
      setReadState('unavailable');
      return undefined;
    }
    if (task.busy) return undefined;
    let cancelled = false;
    const tick = () => {
      if (!cancelled && document.visibilityState !== 'hidden') void loadStatus();
    };
    tick();
    const timer = window.setInterval(tick, SERVER_STATUS_REFRESH_MS);
    const onFocus = () => tick();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [bridge, loadStatus, task.busy, visible]);

  const refresh = useCallback(async (): Promise<void> => {
    await loadStatus();
  }, [loadStatus]);

  return {
    bridgeAvailable: bridge !== null,
    readState,
    status,
    readErrorZh,
    busy: task.busy,
    mekaOccupancyRevision: mekaConfirmedOccupancy?.workspaceId === workspaceId && mekaConfirmedOccupancy.owner === mekaOwner
      ? mekaConfirmedOccupancy.revision : 0,
    refresh,
    runAction,
    dialog: task.dialog,
  };
}
