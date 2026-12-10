import { MonitorCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { openRemoteWorkspaceAdminTab } from './remoteWorkspaceAdminTab';
import { shouldShowRemoteWorkspaceAdminEntry } from '../stream/psbStreamSession';
import { resolveMekaWorkspaceManagementTarget, type MekaWorkspaceManagementSession } from './mekaWorkspaceManagementTarget';

export function RemoteWorkspaceAdminButton({
  sessionId,
  remoteHostId,
  session,
  className,
}: {
  sessionId: string | null | undefined;
  remoteHostId: string | null | undefined;
  session?: MekaWorkspaceManagementSession | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (!shouldShowRemoteWorkspaceAdminEntry({ sessionId, remoteHostId }) &&
      !(session?.id === sessionId && resolveMekaWorkspaceManagementTarget(session))) return null;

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
      onClick={() => openRemoteWorkspaceAdminTab({ sessionId })}
    >
      <MonitorCog size={13} aria-hidden />
      {t('remoteWorkspace.admin.mekaManagementTitle')}
    </Button>
  );
}
