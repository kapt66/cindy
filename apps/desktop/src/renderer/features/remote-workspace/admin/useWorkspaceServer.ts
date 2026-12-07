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
  PsbWorkspaceServerConfig,
  PsbWorkspaceServerStatus,
} from '../../../../shared/psb-workspace-server';
import {
  psbAdminContextCanOperate,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { psbWorkspaceInstanceName } from '../dialog/psbWorkspaceDisplay';
import { useMekaRemoteTaskContext } from '../operations/MekaRemoteTaskProvider';
import { confirmAndOccupyPsbWorkspaceDetailed } from '../occupyRequired';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';
import { tryGetPsbWorkspaceServerBridge } from './psbWorkspaceServerBridge';

export type WorkspaceServerReadState = 'loading' | 'ready' | 'unsupported' | 'failed' | 'unavailable';

const MEKA_SERVER_COMMANDS = {
  build: 'workspace.server.build',
  start: 'workspace.server.start',
  stop: 'workspace.server.stop',
  configure: 'workspace.server.configure',
  'set-unity-address': 'workspace.server.setUnityAddress',
  'clear-unity-address': 'workspace.server.clearUnityAddress',
} as const;
export interface UseWorkspaceServerInput {
  readonly context: PsbWorkspaceAdminContext;
  readonly visible: boolean;
}

interface MekaServerActionOptions {
  readonly config?: PsbWorkspaceServerConfig;
  readonly address?: string;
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
  ) => Promise<{ outcome: 'succeeded' | 'failed' } | undefined>;
  readonly mekaActionBusy: (action: PsbWorkspaceServerAction) => boolean;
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

  const mekaTasks = useMekaRemoteTaskContext();
  const mekaActionBusy = (action: PsbWorkspaceServerAction) => {
    if (!mekaTasks) return false;
    const slot = mekaTasks.mekaSlot({ commandId: MEKA_SERVER_COMMANDS[action] });
    return mekaTasks.pending.has(slot) || !!mekaTasks.state.activeTaskIdBySlot[slot];
  };
  const busy = (Object.keys(MEKA_SERVER_COMMANDS) as PsbWorkspaceServerAction[]).some(mekaActionBusy);

  async function runAction(action: PsbWorkspaceServerAction, payload: MekaServerActionOptions = {}) {
    if (!visible || !mekaTasks?.available || !psbAdminContextCanOperate(context)) return;
    if ((action === 'configure' && !payload.config) || (action === 'set-unity-address' && !payload.address)) return;
    const signal = mekaOccupancyScope.current?.signal;
    const mekaCurrent = () => !!signal && !signal.aborted && mountedRef.current &&
      workspaceRef.current === workspaceId && isDataOwnerGenerationCurrent(mekaOwner);
    const result = await mekaTasks.mekaRun({ commandId: MEKA_SERVER_COMMANDS[action], payload }, {
      prepare: async () => {
        if (!mekaCurrent()) return false;
        if (context.occupancy.byMe) return true;
        const mekaBridge = tryGetPsbWorkspaceAdminBridge();
        if (!mekaBridge || !confirmDialog || context.occupancy.occupied) return false;
        const outcome = await confirmAndOccupyPsbWorkspaceDetailed({
          t, workspaceId, workspaceName: psbWorkspaceInstanceName({
            directoryName: context.directoryName, workspaceTitle: context.title,
          }), bridge: mekaBridge, confirm: (copy) => confirmDialog.confirm(copy, signal),
        });
        if (!mekaCurrent() || outcome.status !== 'occupied') return false;
        setMekaConfirmedOccupancy((previous) => ({
          workspaceId, owner: mekaOwner, revision: (previous?.revision ?? 0) + 1,
        }));
        return true;
      },
      onSettled: () => { if (mekaCurrent()) return loadStatus(); },
    });
    if (result) return { outcome: result.state === 'succeeded' ? 'succeeded' as const : 'failed' as const };
  }

  useEffect(() => {
    if (!visible) return;
    const tick = () => {
      if (document.visibilityState !== 'hidden') void loadStatus();
    };
    tick();
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [loadStatus, visible]);

  return {
    bridgeAvailable: bridge !== null,
    readState, status, readErrorZh, busy,
    mekaOccupancyRevision: mekaConfirmedOccupancy?.workspaceId === workspaceId && mekaConfirmedOccupancy.owner === mekaOwner
      ? mekaConfirmedOccupancy.revision : 0,
    refresh: loadStatus,
    runAction,
    mekaActionBusy,
  };
}
