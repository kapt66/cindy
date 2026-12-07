import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/lib/toast';
import { psbAdminContextCanOperate, type PsbWorkspaceAdminContext } from '../../../../shared/psb-workspace-admin';
import { tryGetPsbRemoteBridge } from '../bridge';
import { psbWorkspaceInstanceName } from '../dialog/psbWorkspaceDisplay';
import type { MekaRemoteCommandOptions } from '../operations/MekaRemoteTaskProvider';
import { useMekaRemoteCommand } from '../operations/useMekaRemoteCommand';

export function useMekaWorkspaceRelease({
  context, visible, onChanged,
}: {
  context: PsbWorkspaceAdminContext;
  visible: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const latest = useRef({ context, visible, onChanged });
  latest.current = { context, visible, onChanged };
  const workspaceId = context.workspaceId;
  const title = psbWorkspaceInstanceName({ directoryName: context.directoryName, workspaceTitle: context.title });
  const mekaRelease = { commandId: 'workspace.release' } as const;
  const mekaReleaseOptions = (reconcile: boolean): MekaRemoteCommandOptions => ({
    title: t('mekaWorkspaceRelease.windowTitle', { name: title }),
    autoCloseOnSuccess: true,
    onSettled: () => latest.current.onChanged(),
    mekaRetry: (task) => {
      if (task.state !== 'failed' || task.errorCode !== 'RELEASE_RESIDUALS') return;
      return { label: t('mekaWorkspaceRelease.retry'), run: () => void command.mekaRun?.(mekaRelease, mekaReleaseOptions(true)) };
    },
    prepare: async () => {
      const bridge = tryGetPsbRemoteBridge();
      if (!bridge?.readMekaWorkspaceRelease || !latest.current.visible ||
        !psbAdminContextCanOperate(latest.current.context)) return false;
      const snapshot = await bridge.readMekaWorkspaceRelease({ workspaceId });
      if (snapshot.kind !== 'ready' || snapshot.workspaceId !== workspaceId || !snapshot.confirmationId ||
        (reconcile ? snapshot.occupancy.personId !== null || !snapshot.canRetry || !snapshot.residuals.length
          : !snapshot.occupancy.isMine || !snapshot.occupancy.canRelease)) {
        toast.error(t('mekaWorkspaceRelease.unavailable'));
        return false;
      }
      const { personId, occupiedAt } = snapshot.occupancy;
      const observedAt = context.occupancy.mekaTransferSnapshot?.expectedOccupiedAt ?? context.mekaOverview?.occupiedAt;
      const matches = () => latest.current.visible && latest.current.context.workspaceId === workspaceId &&
        psbAdminContextCanOperate(latest.current.context) &&
        (reconcile ? !latest.current.context.occupancy.occupied : latest.current.context.occupancy.byMe &&
          (latest.current.context.occupancy.mekaTransferSnapshot?.expectedOccupiedAt ??
            latest.current.context.mekaOverview?.occupiedAt) === occupiedAt &&
          (latest.current.context.occupancy.mekaTransferSnapshot?.expectedPersonId ?? personId) === personId);
      if (!matches() || (!reconcile && (observedAt == null || observedAt !== occupiedAt))) {
        void latest.current.onChanged();
        toast.error(t('mekaWorkspaceRelease.changed'));
        return false;
      }
      const resources = new Set([
        ...(snapshot.release?.resources ?? []), ...snapshot.residuals,
      ].filter((item) => item.state !== 'cleared').map((item) => item.kind));
      if (context.desktopSession && context.desktopSession !== 'none') resources.add('desktop-session');
      resources.add('share');
      return {
        payload: { confirmationId: snapshot.confirmationId, expected: { personId, occupiedAt } },
        stillCurrent: matches,
        confirm: {
          title: t('mekaWorkspaceRelease.confirmTitle', { name: title }),
          description: t('mekaWorkspaceRelease.confirmDescription'),
          content: <ul className="list-disc space-y-1 pl-4 text-13 text-[var(--confirm-desc)]">
            {[...resources].map((kind) => <li key={kind}>{t('mekaWorkspaceRelease.loss.' + kind)}</li>)}
            {!context.clientOnline && <li>{t('mekaWorkspaceRelease.offlineWarning')}</li>}
          </ul>,
          describeContent: true,
          confirmText: t('mekaWorkspaceRelease.confirmAction'),
          confirmVariant: 'destructive',
        },
      };
    },
  });
  const command = useMekaRemoteCommand(mekaRelease, mekaReleaseOptions(false));
  return { available: command.available, busy: command.loading, running: command.loading, start: command.run };
}
