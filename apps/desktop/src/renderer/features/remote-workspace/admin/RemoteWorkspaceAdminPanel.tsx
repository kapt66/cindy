import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { MonitorCog, RefreshCw, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { TabKindBodyProps } from '@/features/right-sidebar/types';
import { cn } from '@/lib/utils';
import {
  PSB_ADMIN_STALE_COPY_KEYS,
  psbAdminContextActionBlockedKey,
  psbAdminContextCanOperate,
  psbAdminContextIsStale,
  psbAdminContextStaleCopyKind,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import {
  psbWorkspaceInstanceName,
  psbWorkspaceTemplateMachineText,
} from '../dialog/psbWorkspaceDisplay';
import { formatWorkspaceOccupancy } from '../occupancyLabel';
import { refreshRemoteWorkspaces } from '../sidebar/remoteWorkspaceStatusStore';
import { MekaRemoteTaskProvider } from '../operations/MekaRemoteTaskProvider';
import { MekaWorkspaceVcsPanel } from '../vcs/MekaWorkspaceVcsPanel';
import {
  rememberWorkspaceVcsNoticeWorkspaceLabel,
  useWorkspaceVcsNotice,
} from '../vcs/vcsNoticeStore';
import { WorkspaceVcsNoticeView } from '../vcs/WorkspaceVcsNoticeView';

import { AdminEmptyState } from './AdminEmptyState';
import { MekaRemoteWorkspaceOverview } from './MekaRemoteWorkspaceOverview';
import { MekaWorkspaceManagementShell } from './MekaWorkspaceManagementShell';
import { MekaWorkspaceTransfer } from './MekaWorkspaceTransfer';
import { RemoteWorkspaceAdminActions } from './RemoteWorkspaceAdminActions';
import { RemoteWorkspaceAdminConnection } from './RemoteWorkspaceAdminConnection';
import { useWorkspaceAdminContext } from './useWorkspaceAdminContext';

export type RemoteWorkspaceAdminTabState = Record<string, never>;

export type RemoteWorkspaceAdminCategory = 'mekaOverview' | 'versionControl' | 'connection';

const CATEGORY_VALUES: readonly RemoteWorkspaceAdminCategory[] = [
  'mekaOverview',
  'versionControl',
  'connection',
];

const CATEGORY_LABEL_KEYS: Record<RemoteWorkspaceAdminCategory, string> = {
  mekaOverview: 'remoteWorkspace.admin.categories.mekaOverview',
  connection: 'remoteWorkspace.admin.categories.connection',
  versionControl: 'remoteWorkspace.admin.categories.versionControl',
};

const EMPTY_VALUE = '—';

function WorkspaceHeader({
  context,
  actions,
}: {
  readonly context: PsbWorkspaceAdminContext | null;
  readonly actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const stale = context ? psbAdminContextIsStale(context) : false;
  const instanceName = context
    ? psbWorkspaceInstanceName({
        directoryName: context.directoryName,
        workspaceTitle: context.title,
      })
    : '';
  const name = instanceName || EMPTY_VALUE;
  const meta = context
    ? (psbWorkspaceTemplateMachineText({
        templateTitle: context.templateTitle,
        clientName: context.clientName,
        primaryName: instanceName,
      }) ?? EMPTY_VALUE)
    : EMPTY_VALUE;
  const occupancy = context
    ? stale
      ? t('remoteWorkspace.admin.staleOccupancy')
      : formatWorkspaceOccupancy(context.occupancy, t)
    : EMPTY_VALUE;

  return (
    <div
      data-testid="remote-workspace-admin-workspace-line"
      data-stale={context ? String(stale) : undefined}
      className="flex h-10 shrink-0 flex-nowrap items-center gap-2 overflow-hidden whitespace-nowrap border-b border-[var(--border-default)] px-2.5 [container-type:inline-size]"
    >
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden">
        <MonitorCog size={13} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden />
        <div
          data-testid="remote-workspace-admin-workspace-info"
          className="flex min-w-0 flex-nowrap items-center gap-4 overflow-hidden whitespace-nowrap"
        >
          <span
            data-testid="remote-workspace-admin-workspace-name"
            className="min-w-0 truncate text-13 font-medium text-[var(--text-primary)]"
          >
            {name}
          </span>
          <span
            data-testid="remote-workspace-admin-workspace-meta"
            className="min-w-0 truncate text-11 text-[var(--text-secondary)]"
          >
            {meta}
          </span>
          <span
            data-testid="remote-workspace-admin-workspace-occupancy"
            className="min-w-0 shrink-[2] truncate text-11 text-[var(--text-secondary)]"
          >
            {t('remoteWorkspace.admin.occupancyValue', { value: occupancy })}
          </span>
        </div>
      </div>
      {actions}
    </div>
  );
}

function WorkspaceStaleNotice({
  context,
  onRefresh,
}: {
  readonly context: PsbWorkspaceAdminContext;
  readonly onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const kind = psbAdminContextStaleCopyKind(context);
  if (!kind) return null;
  const copy = PSB_ADMIN_STALE_COPY_KEYS[kind];
  const diagnostic = context.lastErrorZh?.trim() || null;
  return (
    <div
      data-testid="remote-workspace-admin-stale-notice"
      data-stale-availability={kind}
      role="status"
      className="flex shrink-0 items-start gap-1.5 border-b border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 py-1.5"
    >
      <TriangleAlert size={13} className="mt-0.5 shrink-0 text-[var(--warning-fg)]" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-11 leading-[1.455]">
        <p className="font-medium text-[var(--text-primary)]">{t(copy.title)}</p>
        <p className="text-[var(--text-secondary)]">{t(copy.hint)}</p>
        {diagnostic ? (
          <p
            data-testid="remote-workspace-admin-stale-detail"
            className="break-words text-[var(--text-tertiary)]"
          >
            {diagnostic}
          </p>
        ) : null}
      </div>
      <Button size="xs" compact variant="secondary" tone="quiet" onClick={onRefresh}>
        <RefreshCw size={13} aria-hidden />
        {t('remoteWorkspace.dialog.refresh')}
      </Button>
    </div>
  );
}

export function RemoteWorkspaceAdminPanel({
  ctx,
  active,
  shellVisible,
}: TabKindBodyProps<RemoteWorkspaceAdminTabState>) {
  const { t } = useTranslation();
  const localSessionId = ctx.sessionId.trim();
  const visible = active !== false && shellVisible !== false;
  const { context, status, refresh } = useWorkspaceAdminContext({
    localSessionId,
    enabled: visible,
  });
  const [category, setCategory] = useState<RemoteWorkspaceAdminCategory>('mekaOverview');
  const [hasOpenedMekaConnection, setHasOpenedMekaConnection] = useState(false);
  const [mekaOverviewRefreshVersion, setMekaOverviewRefreshVersion] = useState(0);
  const refreshMekaOverview = async () => {
    await refresh();
    setMekaOverviewRefreshVersion((version) => version + 1);
  };
  const refreshMekaAfterTransfer = async () => {
    await Promise.all([refreshMekaOverview(), refreshRemoteWorkspaces(true)]);
  };
  const vcsNotice = useWorkspaceVcsNotice(context?.workspaceId ?? null);
  const workspaceName = useMemo(
    () =>
      context
        ? psbWorkspaceInstanceName({
            directoryName: context.directoryName,
            workspaceTitle: context.title,
          })
        : '',
    [context],
  );
  useEffect(() => {
    if (!context) return;
    rememberWorkspaceVcsNoticeWorkspaceLabel(context.workspaceId, workspaceName);
  }, [context, workspaceName]);

  const options = useMemo(
    () =>
      CATEGORY_VALUES.map((value) => ({
        value,
        label: t(CATEGORY_LABEL_KEYS[value]),
      })),
    [t],
  );

  const renderContextState = (): ReactNode => {
    if (status === 'unavailable') {
      return (
        <AdminEmptyState
          testId="remote-workspace-admin-unavailable"
          icon={TriangleAlert}
          title={t('remoteWorkspace.admin.emptyUnavailableTitle')}
          hint={t('remoteWorkspace.admin.emptyUnavailableHint')}
        />
      );
    }
    if (status === 'loading') {
      return (
        <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 text-[var(--text-secondary)]">
          <Spinner size={16} />
          <p className="text-12 leading-[1.667]">{t('remoteWorkspace.admin.loading')}</p>
        </div>
      );
    }
    if (status === 'failed') {
      return (
        <AdminEmptyState
          testId="remote-workspace-admin-load-failed"
          icon={TriangleAlert}
          tone="failed"
          title={t('remoteWorkspace.admin.emptyLoadFailedTitle')}
          hint={t('remoteWorkspace.admin.emptyLoadFailedHint')}
          action={
            <Button
              size="xs"
              compact
              variant="secondary"
              tone="quiet"
              onClick={() => void refresh()}
            >
              <RefreshCw size={13} aria-hidden />
              {t('remoteWorkspace.dialog.refresh')}
            </Button>
          }
        />
      );
    }
    if (!context) {
      return (
        <AdminEmptyState
          testId="remote-workspace-admin-no-workspace"
          icon={MonitorCog}
          title={t('remoteWorkspace.admin.emptyNoWorkspaceTitle')}
          hint={t('remoteWorkspace.admin.emptyNoWorkspaceHint')}
        />
      );
    }
    return null;
  };

  const contextState = renderContextState();
  const vcsReadOnly = context ? !psbAdminContextCanOperate(context) : false;
  const vcsReadOnlyHint = context
    ? t(psbAdminContextActionBlockedKey(context) ?? 'remoteWorkspace.admin.staleUnavailableAction')
    : null;

  const versionControlContent = (): ReactNode => {
    if (!context) return null;
    return (
      <div
        data-testid="remote-workspace-admin-version-control"
        className="flex min-h-0 flex-1 flex-col"
      >
        {vcsNotice ? (
          <div className="shrink-0 px-2.5 py-1.5">
            <WorkspaceVcsNoticeView
              workspaceId={vcsNotice.workspaceId}
              workspaceLabel={workspaceName || vcsNotice.workspaceLabel}
              notice={vcsNotice.notice}
              variant="inline"
              readOnly={vcsReadOnly}
              readOnlyHint={vcsReadOnlyHint}
              onResolved={async (result) => {
                if (result.kind === 'clean-workspace' && result.accepted) await refresh();
              }}
            />
          </div>
        ) : null}
        {!vcsReadOnly ? (
          <MekaWorkspaceVcsPanel
            workspaceId={context.workspaceId}
            mekaBindingKey={JSON.stringify([localSessionId, context.viewerSessionId])}
            canWrite={context.occupancy.occupied && context.occupancy.byMe}
            enabled={visible && category === 'versionControl'}
          />
        ) : null}
      </div>
    );
  };

  return (
    <MekaRemoteTaskProvider workspaceId={context?.mekaClientId ? context.workspaceId : undefined}
      clientId={context?.mekaClientId} visible={visible}>
    <MekaWorkspaceManagementShell
      idPrefix="remote-workspace-admin-category"
      navigationTestId="remote-workspace-admin-categories"
      label={t('remoteWorkspace.admin.mekaManagementTitle')}
      tabs={options}
      active={category}
      onSelect={(value) => {
        if (value === 'connection') setHasOpenedMekaConnection(true);
        setCategory(value);
      }}
      header={
        <WorkspaceHeader
          context={status === 'ready' ? context : null}
          actions={
            status === 'ready' && context ? (
              <>
                <MekaWorkspaceTransfer context={context} onRefresh={refreshMekaAfterTransfer} />
                <RemoteWorkspaceAdminActions
                  context={context}
                  onChanged={refresh}
                  visible={visible}
                />
              </>
            ) : undefined
          }
        />
      }
      afterHeader={
        status === 'ready' && context && psbAdminContextIsStale(context) ? (
          <WorkspaceStaleNotice context={context} onRefresh={() => void refresh()} />
        ) : undefined
      }
      body={
        <>
          {contextState ??
            (category === 'versionControl' ? (
              versionControlContent()
            ) : category === 'mekaOverview' && context ? (
              <MekaRemoteWorkspaceOverview
                context={context}
                visible={visible}
                localSessionId={localSessionId}
                refreshVersion={mekaOverviewRefreshVersion}
                onRefresh={refreshMekaOverview}
              />
            ) : null)}
          {status === 'ready' && context && hasOpenedMekaConnection ? (
            <div
              data-testid="remote-workspace-admin-connection-panel"
              aria-hidden={category === 'connection' ? undefined : true}
              className={cn(
                'min-h-0 flex-1 flex-col',
                category === 'connection' ? 'flex' : 'hidden',
              )}
            >
              <RemoteWorkspaceAdminConnection
                key={context.workspaceId}
                context={context}
                active={active}
                shellVisible={shellVisible}
              />
            </div>
          ) : null}
        </>
      }
    />
    </MekaRemoteTaskProvider>
  );
}
