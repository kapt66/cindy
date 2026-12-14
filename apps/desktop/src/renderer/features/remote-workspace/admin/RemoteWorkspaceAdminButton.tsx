import { MonitorCog } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { cn } from '@/lib/utils';
import { openRemoteWorkspaceAdminTab } from './remoteWorkspaceAdminTab';

export function RemoteWorkspaceAdminButton({
  sessionId,
  session,
  className,
}: {
  sessionId: string | null | undefined;
  session?: Pick<Session, 'deviceLinkDeviceId'> | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  if (!sessionId?.trim() || !owner.dataOwnerId || session?.deviceLinkDeviceId) return null;

  return (
    <Button
      type="button"
      data-testid="remote-workspace-admin-button"
      size="sm"
      compact
      variant="secondary"
      tone="quiet"
      className={cn('shrink-0 gap-1.5', className)}
      style={WINDOW_NO_DRAG_STYLE}
      onClick={() => {
        if (isDataOwnerGenerationCurrent(owner)) openRemoteWorkspaceAdminTab({ sessionId });
      }}
    >
      <MonitorCog size={13} aria-hidden />
      {t('remoteWorkspace.admin.mekaManagementTitle')}
    </Button>
  );
}
