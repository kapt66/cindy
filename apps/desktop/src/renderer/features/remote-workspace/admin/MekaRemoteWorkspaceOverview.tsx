import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';

import { psbWorkspaceHealth } from '../../../../shared/psb-remote-workspace';
import {
  psbAdminContextCanOperate, psbAdminContextIsStale,
  type MekaAdminOtherWorkspace,
  type PsbWorkspaceAdminContext,
} from '../../../../shared/psb-workspace-admin';
import { psbWorkspaceDisplayName } from '../dialog/psbWorkspaceDisplay';
import { WorkspaceStatusBadge } from '../dialog/WorkspaceStatusBadge';
import { formatMekaOccupancyDuration, mekaHasOccupancyStart } from '../mekaOccupancyDuration';
import { formatWorkspaceOccupancy } from '../occupancyLabel';
import { tryGetPsbWorkspaceAdminBridge } from './psbWorkspaceAdminBridge';

const MEKA_DESKTOP_LABEL_KEYS = {
  none: 'remoteWorkspace.admin.desktopSessionNone',
  starting: 'remoteWorkspace.admin.desktopSessionStarting',
  running: 'remoteWorkspace.admin.desktopSessionRunning',
} as const;

function useMekaOverviewClock(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

export function MekaRemoteWorkspaceOverview({
  context,
  visible,
  localSessionId,
  refreshVersion,
  onRefresh,
}: {
  readonly context: PsbWorkspaceAdminContext;
  readonly visible: boolean;
  readonly localSessionId: string;
  readonly refreshVersion: number;
  readonly onRefresh: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const stale = psbAdminContextIsStale(context);
  const overview = stale ? undefined : context.mekaOverview;
  const occupiedAt = overview?.occupiedAt;
  const occupancyKnown = !stale;
  const occupied = occupancyKnown && context.occupancy.occupied;
  const workspaceId = context.workspaceId;
  const canRead = psbAdminContextCanOperate(context) && overview?.readsAvailable === true;
  const owner = getDataOwnerGeneration();
  const readKey = visible && canRead
    ? JSON.stringify([owner.dataOwnerId, owner.generation, localSessionId, workspaceId, refreshVersion])
    : null;
  const [viewerResult, setViewerResult] = useState<{ key: string; count: number | null }>();
  const [listResult, setListResult] = useState<{ key: string; value: readonly MekaAdminOtherWorkspace[] | null }>();
  const hasExistingList = overview?.otherWorkspaces !== undefined;
  useEffect(() => {
    if (!readKey) return;
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge || document.visibilityState === 'hidden') return;
    const requestedOwner = getDataOwnerGeneration();
    let current = true;
    void bridge.adminContext({ localSessionId, mekaReadViewerCount: true })
      .then(({ mekaViewerCount }) => {
        if (current && isDataOwnerGenerationCurrent(requestedOwner)) setViewerResult({
          key: readKey,
          count: mekaViewerCount?.workspaceId === workspaceId ? mekaViewerCount.subscribers : null,
        });
      }, () => {
        if (current && isDataOwnerGenerationCurrent(requestedOwner)) setViewerResult({ key: readKey, count: null });
      });
    return () => { current = false; };
  }, [localSessionId, readKey, workspaceId]);
  useEffect(() => {
    if (!readKey || hasExistingList) return;
    const bridge = tryGetPsbWorkspaceAdminBridge();
    if (!bridge || document.visibilityState === 'hidden') return;
    const requestedOwner = getDataOwnerGeneration();
    let current = true;
    void bridge.adminContext({ localSessionId, mekaReadOtherWorkspaces: true })
      .then(({ mekaOtherWorkspaces }) => {
        if (current && isDataOwnerGenerationCurrent(requestedOwner)) setListResult({
          key: readKey,
          value: mekaOtherWorkspaces?.workspaceId === workspaceId ? mekaOtherWorkspaces.workspaces : null,
        });
      }, () => {
        if (current && isDataOwnerGenerationCurrent(requestedOwner)) setListResult({ key: readKey, value: null });
      });
    return () => { current = false; };
  }, [hasExistingList, localSessionId, readKey, workspaceId]);
  const viewerCount = viewerResult?.key === readKey ? viewerResult.count : null;
  const otherWorkspaces = hasExistingList ? overview?.otherWorkspaces
    : listResult?.key === readKey ? listResult.value : undefined;
  const now = useMekaOverviewClock(
    visible && (
      (occupied && mekaHasOccupancyStart(occupiedAt)) ||
      !!otherWorkspaces?.some(({ occupancy }) =>
        occupancy.occupied && mekaHasOccupancyStart(occupancy.occupiedAt),
      )
    ),
  );
  const desktop = stale ? null : context.desktopSession;
  const sessionCount = overview?.sessionCount;
  const captureActive = overview?.captureActive;
  const notProvided = t('remoteWorkspace.admin.mekaOverview.notProvided');
  const rows = [
    {
      key: 'occupant',
      value: occupancyKnown ? formatWorkspaceOccupancy(context.occupancy, t) : notProvided,
    },
    {
      key: 'occupiedFor',
      value:
        occupancyKnown && !occupied
          ? t('remoteWorkspace.admin.occupancyFree')
          : occupied && mekaHasOccupancyStart(occupiedAt)
            ? formatMekaOccupancyDuration(occupiedAt, now)
            : notProvided,
    },
    {
      key: 'sessions',
      value:
        typeof sessionCount === 'number' && Number.isInteger(sessionCount) && sessionCount >= 0
          ? new Intl.NumberFormat(i18n.language).format(sessionCount)
          : notProvided,
    },
    {
      key: 'desktop',
      value: desktop ? t(MEKA_DESKTOP_LABEL_KEYS[desktop]) : notProvided,
    },
    {
      key: 'stream',
      value:
        typeof captureActive === 'boolean'
          ? t(captureActive ? 'remoteWorkspace.admin.mekaOverview.capturing' : 'remoteWorkspace.admin.mekaOverview.notCapturing')
          : notProvided,
    },
    {
      key: 'viewerConnections',
      value: viewerCount == null ? notProvided : new Intl.NumberFormat(i18n.language).format(viewerCount),
      hint: t('remoteWorkspace.admin.mekaOverview.viewerConnectionsHint'),
    },
  ] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 justify-end border-b border-[var(--border-default)] px-2.5 py-1.5">
        <Button size="xs" compact variant="secondary" tone="quiet" onClick={() => void onRefresh()}>
          <RefreshCw size={13} aria-hidden />
          {t('remoteWorkspace.dialog.refresh')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-x-5 gap-y-4">
        {rows.map((row) => (
          <div
            key={row.key}
            className="min-w-0 border-b border-[var(--border-default)] px-1 pb-2"
          >
            <dt className="text-11 text-[var(--text-secondary)]" title={'hint' in row ? row.hint : undefined}>
              {t(`remoteWorkspace.admin.mekaOverview.${row.key}`)}
            </dt>
            <dd className="mt-0.5 break-words text-13 font-medium tabular-nums text-[var(--text-primary)]">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <section className="mt-5 px-1">
        <h3 className="text-13 font-medium text-[var(--text-primary)]">
          {t('remoteWorkspace.admin.mekaOverview.otherWorkspaces')}
        </h3>
        {otherWorkspaces?.length ? (
          <ul className="mt-1 divide-y divide-[var(--border-default)]">
            {otherWorkspaces.map((workspace) => {
              const health = psbWorkspaceHealth(workspace);
              const name = psbWorkspaceDisplayName({
                clientName: workspace.clientName,
                workspaceId: workspace.id,
                workspaceTitle: workspace.title,
                directoryName: workspace.directoryName,
              });
              const { occupancy } = workspace;
              const elapsed =
                occupancy.occupied && mekaHasOccupancyStart(occupancy.occupiedAt)
                  ? formatMekaOccupancyDuration(occupancy.occupiedAt, now)
                  : occupancy.occupied ? notProvided : t('remoteWorkspace.admin.occupancyFree');
              return (
                <li key={workspace.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                  <span className="min-w-0 flex-1 break-words text-13 text-[var(--text-primary)]" title={name}>
                    {name}
                  </span>
                  <WorkspaceStatusBadge tone={health.tone} label={t(health.badgeKey)} />
                  <span className="max-w-full break-words text-12 text-[var(--text-secondary)]">
                    {formatWorkspaceOccupancy(occupancy, t)}
                  </span>
                  <span className="text-12 tabular-nums text-[var(--text-secondary)]">
                    {elapsed}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-1 text-12 text-[var(--text-secondary)]">
            {otherWorkspaces === undefined && readKey && !hasExistingList
              ? t('remoteWorkspace.admin.loading')
              : otherWorkspaces
              ? t('remoteWorkspace.admin.mekaOverview.noOtherWorkspaces')
              : notProvided}
          </p>
        )}
      </section>
      </div>
    </div>
  );
}
