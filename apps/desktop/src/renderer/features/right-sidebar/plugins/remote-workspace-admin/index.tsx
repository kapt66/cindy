import { useEffect, useState } from 'react';
import { MonitorCog } from 'lucide-react';
import type { TFunction } from 'i18next';

import { REMOTE_WORKSPACE_ADMIN_TAB_KIND } from '../../globalTabs';
import { RemoteWorkspaceAdminPanel } from '@/features/remote-workspace/admin/RemoteWorkspaceAdminPanel';
import type { RemoteWorkspaceAdminTabState } from '@/features/remote-workspace/admin/RemoteWorkspaceAdminPanel';
import { MekaLocalWorkspaceManagement } from '@/features/remote-workspace/admin/MekaLocalWorkspaceManagement';
import { MekaWorkspaceServerStart } from '@/features/remote-workspace/admin/MekaWorkspaceServerStart';
import { resolveMekaWorkspaceManagementTarget } from '@/features/remote-workspace/admin/mekaWorkspaceManagementTarget';
import { MekaWorkspaceReviewPanel } from '@/features/remote-workspace/local-review/MekaWorkspaceReviewPanel';
import { useCCSessions } from '@/hooks/useCCSessions';
import { get as getSession } from '@/lib/sessionService';
import type { Session } from '@/lib/ccAgent.types';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { registerTabKind } from '../../registry';
import type { TabKindBodyProps, TabKindPlugin } from '../../types';

function RemoteWorkspaceAdminTabPillTitle({ t }: { state: unknown; t: TFunction }) {
  return <>{t('remoteWorkspace.admin.mekaManagementTitle')}</>;
}

function RemoteWorkspaceAdminTabPillIcon() {
  return <MonitorCog size={13} />;
}

function MekaWorkspaceManagementBody(props: TabKindBodyProps<RemoteWorkspaceAdminTabState>) {
  const { ctx, active, shellVisible } = props;
  const { sessions } = useCCSessions();
  const mekaMayBeLocal = !ctx.remoteHostId && ctx.deviceLinkDeviceId === null && !!ctx.sessionId;
  const mekaVisible = active !== false && shellVisible !== false;
  const mekaCachedSession = mekaMayBeLocal ? sessions.find((session) => session.id === ctx.sessionId) : undefined;
  const [mekaDetail, setMekaDetail] = useState<{ id: string; session: Session | null } | null>(null);
  useEffect(() => {
    if (!mekaMayBeLocal || !mekaVisible || mekaCachedSession) return;
    const mekaOwner = getDataOwnerGeneration();
    let mekaCancelled = false;
    const mekaAccept = (session: Session | null) => {
      if (!mekaCancelled && isDataOwnerGenerationCurrent(mekaOwner)) {
        setMekaDetail({ id: ctx.sessionId, session });
      }
    };
    void Promise.resolve().then(() => getSession(ctx.sessionId)).then(mekaAccept, () => mekaAccept(null));
    return () => { mekaCancelled = true; };
  }, [ctx.sessionId, mekaCachedSession, mekaMayBeLocal, mekaVisible]);
  if (mekaMayBeLocal && !mekaCachedSession && mekaDetail?.id !== ctx.sessionId) return null;
  const mekaTarget = mekaMayBeLocal
    ? resolveMekaWorkspaceManagementTarget(mekaCachedSession ?? mekaDetail?.session)
    : null;
  if (mekaTarget?.kind === 'meka-local') {
    return (
      <MekaLocalWorkspaceManagement
        key={mekaTarget.sessionId}
        target={mekaTarget}
        visible={mekaVisible}
        renderMekaActions={(props) => <MekaWorkspaceServerStart {...props} />}
        renderMekaLocalReview={({ target, visible }) => (
          visible ? <MekaWorkspaceReviewPanel sessionId={target.sessionId} /> : null
        )}
      />
    );
  }
  return <RemoteWorkspaceAdminPanel {...props} />;
}

const plugin: TabKindPlugin<RemoteWorkspaceAdminTabState> = {
  kind: REMOTE_WORKSPACE_ADMIN_TAB_KIND,
  menu: {
    kind: REMOTE_WORKSPACE_ADMIN_TAB_KIND,
    labelKey: 'remoteWorkspace.admin.mekaManagementTitle',
    icon: MonitorCog,
    order: 13,
    enabled: true,
    singleton: true,
  },
  TabPillTitle: RemoteWorkspaceAdminTabPillTitle,
  TabPillIcon: RemoteWorkspaceAdminTabPillIcon,
  TabBody: MekaWorkspaceManagementBody,
  defaultState: () => ({}) as RemoteWorkspaceAdminTabState,
  hydrateState: () => ({}) as RemoteWorkspaceAdminTabState,
};

registerTabKind(plugin as unknown as TabKindPlugin, import.meta.hot);
