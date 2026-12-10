import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { isSidebarWindow } from '@/lib/sidebarWindow';

import { tryGetPsbRemoteBridge } from './bridge';
import {
  confirmAndOccupyPsbWorkspace,
  confirmAndOccupyPsbWorkspaceDetailed,
  registerPsbOccupyConfirmationResolver,
  registerPsbOccupyWorkspaceConfirmationResolver,
  resolvePsbWorkspaceForOccupyConfirmation,
} from './occupyRequired';

function PsbOccupyRequiredConfirmationHost() {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();

  useEffect(() => {
    const bridge = tryGetPsbRemoteBridge();
    const unregisterSession = registerPsbOccupyConfirmationResolver(async (sessionId) => {
      const resolved = await resolvePsbWorkspaceForOccupyConfirmation(bridge, sessionId);
      if (!resolved) return false;
      const outcome = await confirmAndOccupyPsbWorkspace({
        t,
        confirm,
        bridge,
        workspaceId: resolved.workspaceId,
        workspaceName: resolved.workspaceName,
      });
      return outcome === 'occupied';
    });
    const unregisterWorkspace = registerPsbOccupyWorkspaceConfirmationResolver(
      async ({ workspaceId, workspaceName }) =>
        await confirmAndOccupyPsbWorkspaceDetailed({
          t,
          confirm,
          bridge,
          workspaceId,
          workspaceName,
        }),
    );
    return () => {
      unregisterSession();
      unregisterWorkspace();
    };
  }, [confirm, t]);

  return null;
}

export function PsbOccupyRequiredConfirmation() {
  if (isSecondaryWindow() || isSidebarWindow()) return null;
  return <PsbOccupyRequiredConfirmationHost />;
}
