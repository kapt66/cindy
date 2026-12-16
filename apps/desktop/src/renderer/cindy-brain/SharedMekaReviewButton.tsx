import { useSyncExternalStore } from 'react';
import { ClipboardList } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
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

export function MekaReviewHeaderButton({ session }: { session: Pick<Session, 'deviceLinkDeviceId'> }) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const deviceId = session.deviceLinkDeviceId || undefined;
  const sharedHost = parseSharedTaskPeer(deviceId)?.role === 'host';
  const ghosts = useInstalledGhosts(Boolean(owner.dataOwnerId) && (!deviceId || sharedHost));
  const board = (!deviceId || sharedHost) ? findLocalMekaReviewBoard(ghosts) : undefined;
  if (!owner.dataOwnerId || !board) return null;
  return <Button type="button" variant="secondary" tone="quiet" size="sm" compact
    className="shrink-0 gap-1.5" style={WINDOW_NO_DRAG_STYLE} onClick={() => {
      if (isDataOwnerGenerationCurrent(owner)) void openPluginInSidebar(board, 'panel', 'left');
    }}>
    <ClipboardList size={13} aria-hidden />{t('mekaReviewSubmit.reviewBoard')}
  </Button>;
}
