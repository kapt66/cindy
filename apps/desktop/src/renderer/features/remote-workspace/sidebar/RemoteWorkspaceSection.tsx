import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, List, Monitor, SquarePen } from 'lucide-react';

import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import { Tip } from '@/components/ui/tooltip';
import { useStableTranslation as useTranslation } from '@/hooks/useStableTranslation';
import type { Session } from '@/lib/ccAgent.types';
import { cn } from '@/lib/utils';
import type {
  AutomationScheduleAction,
  AutomationScheduleSessionInfo,
  AutomationSessionGroup,
} from '../../cc-agent/lib/automationSidebarGrouping';
import { sessionActivityMs } from '../../cc-agent/lib/dateSessionGrouping';
import { getDialogueCollapseLimit } from '../../cc-agent/lib/sidebarCollapseConfig';
import { SectionCollapse } from '../../cc-agent/sidebar/SectionCollapse';
import { SessionEntryList } from '../../cc-agent/sidebar/SessionEntryList';
import type { SessionClickHandler } from '../../cc-agent/sidebar/SessionItem';
import type { RemoteWorkspacePickerCreated } from '../dialog/RemoteWorkspacePickerDialog';
import { isRemoteWorkspaceSidebarSession } from './isRemoteWorkspaceSession';
import { retainRemoteWorkspaceStatus } from './remoteWorkspaceStatusStore';
import { useRemoteWorkspaceListSnapshot } from './useRemoteWorkspaceSidebar';

const RemoteWorkspacePickerDialog = lazy(() =>
  import('../dialog/RemoteWorkspacePickerDialog').then((module) => ({
    default: module.RemoteWorkspacePickerDialog,
  })),
);

const ROW_DECOR_LIST_SPACING_CLASS = cn(
  '[&_[data-remote-workspace-open]]:mr-1',
  '[&_[data-remote-workspace-status]]:mr-1.5',
);

export interface RemoteWorkspaceSectionProps {
  sessions: readonly Session[];
  activeSessionId?: string;
  runningSessionIds: ReadonlySet<string>;
  attachedSessionIds: ReadonlySet<string>;
  notifications: ReadonlySet<string>;
  scheduleSessionIndex: ReadonlyMap<string, AutomationScheduleSessionInfo>;
  selectedSessionIds?: ReadonlySet<string>;
  onSessionClick: SessionClickHandler;
  onAction: (id: string, action: 'delete' | 'archive' | 'archive-now' | 'complete' | 'unarchive') => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, currentlyPinned: boolean) => void;
  onScheduleAction: (group: AutomationSessionGroup, action: AutomationScheduleAction) => void;
  sessionVariant: 'text' | 'list';
  onWorkspaceSelected: (target: RemoteWorkspacePickerCreated) => void;
}

export function RemoteWorkspaceSection({
  sessions,
  activeSessionId,
  runningSessionIds,
  attachedSessionIds,
  notifications,
  scheduleSessionIndex,
  selectedSessionIds,
  onSessionClick,
  onAction,
  onRename,
  onTogglePin,
  onScheduleAction,
  sessionVariant,
  onWorkspaceSelected,
}: RemoteWorkspaceSectionProps) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [mekaPickerMode, setMekaPickerMode] = useState<'meka-browse' | 'create' | null>(null);
  const mekaBrowseTrigger = useRef<HTMLButtonElement | null>(null);
  const statusSnapshot = useRemoteWorkspaceListSnapshot();

  useEffect(() => retainRemoteWorkspaceStatus(), []);

  const workspaceSessions = useMemo(() => {
    const psbSessions = sessions.filter(isRemoteWorkspaceSidebarSession);
    return psbSessions.slice().sort((a, b) => {
      const pinRank = Number(b.pinnedAt != null) - Number(a.pinnedAt != null);
      return pinRank || sessionActivityMs(b) - sessionActivityMs(a) || a.id.localeCompare(b.id);
    });
  }, [sessions]);

  const handleSelected = useCallback(
    (target: RemoteWorkspacePickerCreated) => {
      setMekaPickerMode(null);
      onWorkspaceSelected(target);
    },
    [onWorkspaceSelected],
  );
  const handleMekaPickerOpenChange = useCallback((open: boolean) => {
    if (!open) setMekaPickerMode(null);
  }, []);
  const restoreMekaBrowseFocus = useCallback((event: Event) => {
    if (!mekaBrowseTrigger.current?.isConnected) return;
    event.preventDefault();
    mekaBrowseTrigger.current.focus();
  }, []);

  const ToggleIcon = collapsed ? ChevronRight : ChevronDown;
  const newSessionLabel = t('remoteWorkspace.sidebar.newSession');

  return (
    <div className="relative flex w-full flex-col select-none">
      <div
        className={cn(
          'group flex h-8 w-full items-center gap-1 rounded-full pr-1',
          'text-sm font-normal text-[var(--sidebar-list-muted)] transition-colors',
          'hover:bg-sidebar-item-hover',
        )}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-full pl-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          <Monitor
            size={15}
            strokeWidth={1.8}
            className="shrink-0 text-[var(--sidebar-list-muted)]"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">{t('remoteWorkspace.sidebar.title')}</span>
          <ToggleIcon
            size={13}
            strokeWidth={2}
            aria-hidden="true"
            className="shrink-0 text-[var(--cmd-palette-item-meta)] opacity-0 transition-opacity duration-[var(--motion-fast)] group-hover:opacity-100"
          />
        </button>
        <SidebarIconButton
          icon={List}
          label={t('remoteWorkspace.dialog.mekaWorkspaceList')}
          aria-haspopup="dialog"
          aria-expanded={mekaPickerMode === 'meka-browse'}
          className="size-7 [&_svg]:size-3.5"
          onClick={(event) => {
            mekaBrowseTrigger.current = event.currentTarget;
            setMekaPickerMode('meka-browse');
          }}
        />
        <Tip text={newSessionLabel}>
          <button
            type="button"
            aria-label={newSessionLabel}
            onClick={() => setMekaPickerMode('create')}
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-full',
              'text-sidebar-action-icon hover:text-foreground',
              'hover:bg-sidebar-item-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
            )}
          >
            <SquarePen size={14} strokeWidth={2} />
          </button>
        </Tip>
      </div>

      <SectionCollapse collapsed={collapsed}>
        <div className="flex flex-col gap-0.5 pt-0.5 pb-1.5">
          {workspaceSessions.length === 0 ? (
            <div
              data-remote-workspace-empty=""
              className="flex flex-col gap-0.5 py-1 pl-[22px] pr-2 text-xs"
            >
              {statusSnapshot.loadFailed ? (
                <span className="text-[var(--sidebar-list-muted)]">
                  {t('remoteWorkspace.sidebar.loadFailed')}
                </span>
              ) : (
                <>
                  <span className="text-[var(--sidebar-list-muted)]">
                    {t('remoteWorkspace.sidebar.empty')}
                  </span>
                  <span className="text-[var(--cmd-palette-item-meta)]">
                    {t('remoteWorkspace.sidebar.emptyHint')}
                  </span>
                </>
              )}
            </div>
          ) : (
            <div className={cn('pl-3', sessionVariant === 'list' && ROW_DECOR_LIST_SPACING_CLASS)}>
              <SessionEntryList
                sessions={workspaceSessions}
                activeSessionId={activeSessionId}
                runningSessionIds={runningSessionIds}
                attachedSessionIds={attachedSessionIds}
                notifications={notifications}
                scheduleSessionIndex={scheduleSessionIndex}
                selectedSessionIds={selectedSessionIds}
                onSessionClick={onSessionClick}
                onAction={onAction}
                onRename={onRename}
                onTogglePin={onTogglePin}
                onScheduleAction={onScheduleAction}
                collapsible
                collapseLimit={getDialogueCollapseLimit()}
                sectionCollapsed={collapsed}
                sessionVariant={sessionVariant}
              />
            </div>
          )}
        </div>
      </SectionCollapse>

      {mekaPickerMode ? (
        <Suspense fallback={null}>
          {mekaPickerMode === 'meka-browse' ? (
            <RemoteWorkspacePickerDialog
              key="meka-browse"
              mekaReadOnly
              open
              onOpenChange={handleMekaPickerOpenChange}
              onMekaBrowseCloseAutoFocus={restoreMekaBrowseFocus}
            />
          ) : (
            <RemoteWorkspacePickerDialog
              key="create"
              open
              onOpenChange={handleMekaPickerOpenChange}
              onCreated={handleSelected}
            />
          )}
        </Suspense>
      ) : null}
    </div>
  );
}
