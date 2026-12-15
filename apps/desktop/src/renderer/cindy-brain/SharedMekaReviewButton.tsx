import { useSyncExternalStore } from 'react';
import { ClipboardList, Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { OpenMekaReviewDialogPayload } from '@/features/meka-review/openMekaReviewDialog';
import { openPluginInSidebar } from '@/features/right-sidebar/pluginPlacement';
import type { Session } from '@/lib/ccAgent.types';
import { isMekaWorkspaceGhostId } from '../../shared/pluginIdentity';
import { useInstalledGhosts } from './useInstalledGhosts';
import type { InstalledGhost } from '../../shared/ghost';

export function findLocalMekaReviewBoard(ghosts: readonly InstalledGhost[]) {
  const boards = ghosts.filter(ghost => isMekaWorkspaceGhostId(ghost.manifest.id) &&
    ghost.enabled && ghost.approval.state === 'approved' &&
    ghost.manifest.panel?.position === 'left' && Boolean(ghost.manifest.panel.html));
  return boards.find(ghost => ghost.manifest.id === 'meka-workspace') ?? boards[0];
}

export function MekaReviewHeaderButton({ session, onOpen }: {
  session: Pick<Session, 'id' | 'status' | 'deviceLinkDeviceId'>;
  onOpen: (payload: OpenMekaReviewDialogPayload) => void;
}) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const deviceId = session.deviceLinkDeviceId || undefined;
  const sharedHost = parseSharedTaskPeer(deviceId)?.role === 'host';
  const ghosts = useInstalledGhosts(Boolean(owner.dataOwnerId) && !deviceId);
  if (!owner.dataOwnerId || (deviceId && !sharedHost)) return null;
  const board = deviceId ? undefined : findLocalMekaReviewBoard(ghosts);
  return <>
    {board && <Button type="button" variant="secondary" tone="quiet" size="sm" compact
      className="shrink-0 gap-1.5" style={WINDOW_NO_DRAG_STYLE} onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) void openPluginInSidebar(board, 'panel', 'left');
      }}>
      <ClipboardList size={13} aria-hidden />{t('mekaReviewSubmit.reviewBoard')}
    </Button>}
    {session.status === 'active' && <Button type="button" variant="secondary" tone="quiet" size="sm" compact className="shrink-0 gap-1.5"
      style={WINDOW_NO_DRAG_STYLE} onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) onOpen({ sessionId: session.id, ...(sharedHost && { deviceId }) });
      }}>
      <Workflow size={13} aria-hidden />{t('mekaReviewSubmit.manualSubmit')}
    </Button>}
  </>;
}
