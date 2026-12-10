import { useCallback, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ExternalLink, Lock } from 'lucide-react';

import { Tip } from '@/components/ui/tooltip';
import { useStableTranslation as useTranslation } from '@/hooks/useStableTranslation';
import { createLogger } from '@/lib/logger';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  psbWorkspaceHealth,
  type PsbRemoteWorkspace,
  type PsbWorkspaceTone,
} from '../../../../shared/psb-remote-workspace';
import { tryGetPsbRemoteBridge } from '../bridge';
import { formatWorkspaceOccupancy } from '../occupancyLabel';
import { psbFailureText } from '../psbFailureText';
import { remoteWorkspacePsbSessionId } from './isRemoteWorkspaceSession';
import type { RemoteWorkspaceSidebarSessionLike } from './remoteWorkspaceStatusStore';
import { useRemoteWorkspaceForSession } from './useRemoteWorkspaceSidebar';

const log = createLogger('RemoteWorkspaceRow');

const TONE_TEXT_CLASS: Record<PsbWorkspaceTone, string> = {
  ok: 'text-[var(--remote-status-ready)]',
  warn: 'text-[var(--warning-fg)]',
  bad: 'text-[var(--error-fg)]',
  idle: 'text-[var(--text-tertiary)]',
};

type RemoteWorkspaceRowSession = RemoteWorkspaceSidebarSessionLike;

export function RemoteWorkspaceOpenButton({
  session,
  isActive,
  workspace: resolvedWorkspace,
}: {
  session: RemoteWorkspaceRowSession;
  isActive: boolean;
  workspace?: PsbRemoteWorkspace | null;
}) {
  const { t } = useTranslation();
  const storeWorkspace = useRemoteWorkspaceForSession(resolvedWorkspace === undefined ? session : null);
  const workspace = resolvedWorkspace === undefined ? storeWorkspace : resolvedWorkspace;
  const [opening, setOpening] = useState(false);
  const label = t('remoteWorkspace.session.openWorkspace');

  const handleClick = useCallback(
    async (event: ReactMouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (opening) return;
      const bridge = tryGetPsbRemoteBridge();
      if (!bridge) {
        toast.error(t('remoteWorkspace.error.unknown'));
        return;
      }
      setOpening(true);
      try {
        let workspaceId = workspace?.id ?? null;
        if (!workspaceId) {
          const psbSessionId = remoteWorkspacePsbSessionId(session);
          if (!psbSessionId) return;
          const status = await bridge.sessionStatus({ sessionId: psbSessionId });
          workspaceId = status.workspace.id;
        }
        await bridge.openWebWorkspace({ workspaceId });
      } catch (error) {
        log.warn('open psb workspace in browser failed', error);
        toast.error(psbFailureText(t, error));
      } finally {
        setOpening(false);
      }
    },
    [opening, session, t, workspace?.id],
  );

  return (
    <Tip text={label}>
      <button
        type="button"
        aria-label={label}
        aria-busy={opening || undefined}
        data-remote-workspace-open={workspace?.id ?? ''}
        onClick={(event) => void handleClick(event)}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-full',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
          isActive
            ? 'text-sidebar-item-active-foreground hover:bg-[color-mix(in_srgb,var(--sidebar-item-active-foreground)_14%,transparent)]'
            : 'text-sidebar-action-icon hover:bg-sidebar-item-hover hover:text-foreground',
          opening && 'opacity-60',
        )}
      >
        <ExternalLink size={14} strokeWidth={2} />
      </button>
    </Tip>
  );
}

export function RemoteWorkspaceStatusBadges({
  session,
  workspace: resolvedWorkspace,
}: {
  session: RemoteWorkspaceRowSession;
  workspace?: PsbRemoteWorkspace | null;
}) {
  const { t } = useTranslation();
  const storeWorkspace = useRemoteWorkspaceForSession(
    resolvedWorkspace === undefined ? session : null,
  );
  const workspace = resolvedWorkspace === undefined ? storeWorkspace : resolvedWorkspace;
  if (!workspace) return null;
  const health = psbWorkspaceHealth(workspace);
  const lockLabel = health.lock === 'none' ? null : formatWorkspaceOccupancy(workspace.occupancy, t);
  return (
    <span className="flex shrink-0 items-center gap-1.5" data-remote-workspace-status="">
      <span
        data-badge-tone={health.tone}
        className={cn(
          'rounded-full border px-1.5 text-10 font-medium leading-[1.4] whitespace-nowrap',
          'border-[color-mix(in_srgb,currentColor_35%,transparent)]',
          TONE_TEXT_CLASS[health.tone],
        )}
      >
        {t(health.badgeKey)}
      </span>
      {lockLabel ? (
        <Tip text={lockLabel}>
          <span
            role="img"
            aria-label={lockLabel}
            data-lock-state={health.lock}
            className={cn(
              'inline-flex items-center',
              health.lock === 'mine'
                ? 'text-[var(--remote-status-ready)]'
                : 'text-[var(--text-tertiary)]',
            )}
          >
            <Lock size={11} strokeWidth={2} aria-hidden />
          </span>
        </Tip>
      ) : null}
    </span>
  );
}

export function RemoteWorkspaceRowDecor({
  session,
  isActive,
}: {
  session: RemoteWorkspaceRowSession;
  isActive: boolean;
}) {
  const workspace = useRemoteWorkspaceForSession(session);
  return (
    <>
      <RemoteWorkspaceOpenButton session={session} isActive={isActive} workspace={workspace} />
      <RemoteWorkspaceStatusBadges session={session} workspace={workspace} />
    </>
  );
}
