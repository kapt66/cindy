import { useEffect, useState, useSyncExternalStore } from 'react';
import { ClipboardList, Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, isDataOwnerPushCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import type { OpenMekaReviewDialogPayload } from '@/features/meka-review/openMekaReviewDialog';
import { openPluginInSidebar } from '@/features/right-sidebar/pluginPlacement';
import { useSessionCollabAccess } from '@/features/session-collab/SessionCollabHostProvider';
import type { Session } from '@/lib/ccAgent.types';
import { isMekaWorkspaceGhostId } from '../../shared/pluginIdentity';
import { useInstalledGhosts } from './useInstalledGhosts';

const HOST_RECHECK_MS = 15_000;
const STARTUP_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const;

type ReviewSession = Pick<Session, 'id' | 'status' | 'deviceLinkDeviceId' | 'deviceLinkConnectionStatus' | 'remoteHostId' |
  'workingDir' | 'projectDir' | 'workspaceKind' | 'mekaProjectId' | 'mekaRoleId' | 'mekaRole'>;
type OpenReview = (payload: OpenMekaReviewDialogPayload) => void;

export function MekaReviewHeaderButton({ session, remoteSyncing, onOpen }: {
  session: ReviewSession; remoteSyncing: boolean; onOpen: OpenReview;
}) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const deviceId = session.deviceLinkDeviceId || undefined;
  const sharedHost = deviceId && parseSharedTaskPeer(deviceId)?.role === 'host' ? deviceId : undefined;
  const { accessMode, available } = useSessionCollabAccess(sharedHost ? session.id : undefined);
  if (session.status !== 'active' || !owner.dataOwnerId || (deviceId && !sharedHost) ||
    (sharedHost && available && accessMode === 'off')) return null;
  const scope = JSON.stringify([owner.dataOwnerId, owner.generation, session.id, deviceId, session.remoteHostId,
    session.workspaceKind, session.workingDir, session.projectDir, session.mekaProjectId, session.mekaRoleId,
    session.mekaRole, sharedHost ? accessMode : undefined]);
  return <HostReviewButton key={scope} sessionId={session.id} deviceId={sharedHost} owner={owner}
    summaryAvailable={Boolean(sharedHost && available)} connectionStatus={session.deviceLinkConnectionStatus}
    remoteSyncing={remoteSyncing} onOpen={onOpen} />;
}

function HostReviewButton({ sessionId, deviceId, owner, summaryAvailable, connectionStatus, remoteSyncing, onOpen }: {
  sessionId: string; deviceId?: string; owner: DataOwnerGeneration; summaryAvailable: boolean;
  connectionStatus: Session['deviceLinkConnectionStatus']; remoteSyncing: boolean; onOpen: OpenReview;
}) {
  const { t } = useTranslation();
  const [reviewAvailable, setReviewAvailable] = useState(false);
  const ghosts = useInstalledGhosts(reviewAvailable && !deviceId);

  useEffect(() => {
    const bridge = window.electronAPI?.mekaReviewSubmit;
    if (!bridge?.availability) return;
    let disposed = false;
    let revision = 0;
    let startupAttempt = 0;
    let retryTimer: number | undefined;
    const isCurrent = (request: number) => !disposed && revision === request && isDataOwnerGenerationCurrent(owner);
    const refresh = async () => {
      window.clearTimeout(retryTimer);
      const request = ++revision;
      let available = false;
      try {
        const result = await bridge.availability({ sessionId, ...(deviceId && { deviceId }) });
        available = result.available;
      } catch {
      }
      if (!isCurrent(request)) return;
      setReviewAvailable(available);
      if (available) startupAttempt = STARTUP_RETRY_DELAYS_MS.length;
      const delay = STARTUP_RETRY_DELAYS_MS[startupAttempt];
      if (delay !== undefined) {
        startupAttempt++;
        retryTimer = window.setTimeout(onRefresh, delay);
      }
    };
    const onRefresh = () => { void refresh(); };
    const offAuth = window.electronAPI?.maker?.auth?.onStateChanged?.(onRefresh);
    const offGhosts = window.electronAPI?.ghosts?.onChanged?.((_payload, ownerStamp?: unknown) => {
      if (isDataOwnerPushCurrent(ownerStamp)) onRefresh();
    });
    onRefresh();
    window.addEventListener('focus', onRefresh);
    window.addEventListener('online', onRefresh);
    if (deviceId) window.addEventListener('cindy:shared-task-membership-changed', onRefresh);
    const offLinkStatus = deviceId ? window.electronAPI?.deviceLink?.onStatusChanged?.((state) => {
      if (state.status === 'online' || ('sharedTaskRelayOnline' in state && state.sharedTaskRelayOnline === true)) onRefresh();
    }) : undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') onRefresh();
    }, HOST_RECHECK_MS);
    return () => {
      disposed = true;
      window.removeEventListener('focus', onRefresh);
      window.removeEventListener('online', onRefresh);
      window.removeEventListener('cindy:shared-task-membership-changed', onRefresh);
      offAuth?.();
      offGhosts?.();
      offLinkStatus?.();
      window.clearTimeout(retryTimer);
      window.clearInterval(timer);
    };
  }, [connectionStatus, deviceId, owner, remoteSyncing, sessionId, summaryAvailable]);

  if (!reviewAvailable) return null;
  const boards = ghosts.filter(ghost => isMekaWorkspaceGhostId(ghost.manifest.id) &&
    ghost.enabled && ghost.approval.state === 'approved' &&
    ghost.manifest.panel?.position === 'left' && Boolean(ghost.manifest.panel.html));
  const board = boards.find(ghost => ghost.manifest.id === 'meka-workspace') ?? boards[0];
  return <>
    {!deviceId && board && <Button type="button" variant="secondary" tone="quiet" size="sm" compact
      className="shrink-0 gap-1.5" style={WINDOW_NO_DRAG_STYLE} onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) void openPluginInSidebar(board, 'panel', 'left');
      }}>
      <ClipboardList size={13} aria-hidden />{t('mekaReviewSubmit.reviewBoard')}
    </Button>}
    <Button type="button" variant="secondary" tone="quiet" size="sm" compact className="shrink-0 gap-1.5"
      style={WINDOW_NO_DRAG_STYLE} onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) onOpen({ sessionId, ...(deviceId && { deviceId }) });
      }}>
      <Workflow size={13} aria-hidden />{t('mekaReviewSubmit.title')}
    </Button>
  </>;
}
