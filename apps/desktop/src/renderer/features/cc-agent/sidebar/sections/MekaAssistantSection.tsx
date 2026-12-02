import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  BriefcaseBusiness,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Folder,
  FolderOpen,
  MessageSquare,
  SquarePen,
  Workflow,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Tip } from '@/components/ui/tooltip';
import type { Session } from '@/lib/ccAgent.types';
import { listMekaProjects } from '@/ipc/mekaProjects';
import { onMekaProjectsRolesChanged } from '@/lib/mekaProjectsRolesBus';
import { cn } from '@/lib/utils';
import { useSidebarMainViewMode } from '@/hooks/useSidebarCardMode';
import type { MekaProject } from '../../../../../shared/meka-projects';
import type {
  AutomationScheduleAction,
  AutomationScheduleSessionInfo,
  AutomationSessionGroup,
} from '../../lib/automationSidebarGrouping';
import { sessionActivityMs } from '../../lib/dateSessionGrouping';
import type { ProjectNode as ProjectNodeData } from '../../lib/projectGrouping';
import type { UseSidebarFilterReturn } from '../../hooks/useSidebarFilter';
import { getDialogueCollapseLimit } from '../../lib/sidebarCollapseConfig';
import { SectionCollapse } from '../SectionCollapse';
import { SessionEntryList } from '../SessionEntryList';
import { SidebarFilterPopover } from '../SidebarFilterPopover';
import { HEADER_ACTIONS_CLASS, HEADER_HOVER_ACTION_CLASS, SidebarFoldAllButton } from '../SidebarHeaderActions';
import type { SessionClickHandler } from '../SessionItem';
import { isRemoteWorkspaceSession } from '../../../remote-workspace/sidebar/isRemoteWorkspaceSession';
import { RemoteWorkspaceSection } from '../../../remote-workspace/sidebar/RemoteWorkspaceSection';
import type { RemoteWorkspacePickerCreated } from '../../../remote-workspace/dialog/RemoteWorkspacePickerDialog';

/** 没有远程工作区会话时的稳定空数组（保持下游 memo 依赖稳定）。 */
const NO_REMOTE_WORKSPACE_SESSIONS: readonly Session[] = [];

function MekaTreeAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tip text={label}>
      <button
        type="button"
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-md',
          'text-sidebar-action-icon hover:text-foreground',
          'hover:bg-sidebar-item-hover focus:outline-none',
        )}
      >
        <SquarePen size={14} strokeWidth={2} />
      </button>
    </Tip>
  );
}

function MekaSessionSubgroup({
  label,
  createLabel,
  icon,
  collapsed,
  onToggle,
  onCreate,
  children,
}: {
  label: string;
  createLabel: string;
  icon: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
  onCreate: () => void;
  children: ReactNode;
}) {
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <div className="relative flex w-full flex-col select-none">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={!collapsed}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onToggle();
        }}
        className={cn(
          'group flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-full pl-[22px] pr-1',
          'text-sm font-normal text-[var(--sidebar-list-muted)] transition-colors',
          'hover:bg-sidebar-item-hover',
        )}
      >
        {icon}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <Chevron
            size={13}
            strokeWidth={2}
            aria-hidden="true"
            className="shrink-0 text-[var(--cmd-palette-item-meta)] opacity-0 transition-opacity duration-[var(--motion-fast)] group-hover:opacity-100"
          />
        </div>
        <div className="pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
          <MekaTreeAction label={createLabel} onClick={onCreate} />
        </div>
      </div>
      <SectionCollapse collapsed={collapsed}>{children}</SectionCollapse>
    </div>
  );
}

export interface MekaProjectSessionGroup {
  projectId: string | null;
  project: MekaProject | null;
  formalWorkflowActive: boolean;
  formalSessions: Session[];
  regularSessions: Session[];
}

/**
 * 项目分组的折叠 key:已删除/未配置项目的孤儿桶(projectId 为 null)共用一个 key。
 * 渲染与段头「收起所有分组」必须走同一个函数,否则批量收起会漏掉孤儿桶。
 */
export function mekaProjectGroupKey(projectId: string | null): string {
  return projectId ?? '__legacy__';
}

/**
 * 段头「收起所有分组」按钮的状态(null = 不渲染):
 *   - 项目分组层就是 Meka 的分组层 → 收起项目行即连带隐藏其下全部会话;
 *   - 没有项目分组时无分组可收,退场;
 *   - 整段已收起(标题旁箭头)时也退场:此时一个分组都看不见,按钮点了看不出变化。
 */
export function resolveMekaFoldState({
  groupKeys,
  collapsedProjectKeys,
  sectionCollapsed,
}: {
  groupKeys: readonly string[];
  collapsedProjectKeys: ReadonlySet<string>;
  sectionCollapsed: boolean;
}): 'collapse' | 'expand' | null {
  if (sectionCollapsed || groupKeys.length === 0) return null;
  return groupKeys.every((key) => collapsedProjectKeys.has(key)) ? 'expand' : 'collapse';
}

export function buildMekaProjectSessionGroups(
  projects: readonly MekaProject[],
  sessions: readonly Session[],
): MekaProjectSessionGroup[] {
  // 远程工作区（`psb:`）会话不是 Meka 项目会话：它归侧栏「远程工作区」节点（产品正本
  // `docs/product-rules/psb-remote-workspace-sessions.md` §2.1「同一个会话只有一个归属位置」）。
  // 上游 `visibleMekaSessions` 已排除，这里再兜一次 —— 本函数是导出的纯函数，别处也可能直接调。
  const sessionsByProject = new Map<string, Session[]>();
  for (const session of sessions) {
    if (isRemoteWorkspaceSession(session)) continue;
    const key = session.mekaProjectId ?? '';
    const group = sessionsByProject.get(key);
    if (group) group.push(session);
    else sessionsByProject.set(key, [session]);
  }

  const projectById = new Map(projects.map((project) => [project.id, project]));
  const orderedKeys = [
    ...projects.map((project) => project.id),
    ...[...sessionsByProject.keys()].filter((id) => !projectById.has(id)),
  ];
  return orderedKeys.map((projectId) => {
    const project = projectById.get(projectId) ?? null;
    const projectSessions = (sessionsByProject.get(projectId) ?? []).slice().sort((a, b) => {
      const pinRank = Number(b.pinnedAt != null) - Number(a.pinnedAt != null);
      return pinRank || sessionActivityMs(b) - sessionActivityMs(a) || a.id.localeCompare(b.id);
    });
    const formalWorkflowActive =
      project?.formalWorkflowEnabled === true &&
      ((project.workflowType === 'jira' && Boolean(project.jiraProjectKey?.trim())) ||
        (project.workflowType === 'gitlab' && Boolean(project.gitlabProjectUrl?.trim())));
    return {
      projectId: projectId || null,
      project,
      formalWorkflowActive,
      formalSessions: formalWorkflowActive
        ? projectSessions.filter((session) => session.isFormal === true)
        : [],
      regularSessions: formalWorkflowActive
        ? projectSessions.filter((session) => session.isFormal !== true)
        : projectSessions,
    };
  });
}

interface MekaAssistantSectionProps {
  sessions: Session[];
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
  onCreateRegular: (projectId: string) => void;
  onCreateFormal: (project: MekaProject) => void;
  onManage: () => void;
  /**
   * 段头右侧的「侧边栏显示设置」入口(2026-09-15 用户裁决:与「全部任务」段头同一份
   * 全局菜单,不是 Meka 专属菜单)。Meka 段本就消费其中的 Agent 筛选、最近活跃、
   * 显示形态与任务信息复选,所以这里传的仍是主列表那套 filter。
   */
  filter: UseSidebarFilterReturn;
  /** 供显示设置菜单里的项目筛选列表(与「全部任务」段头同源,不含 Meka 项目)。 */
  allKnownProjects: ProjectNodeData[];
  /** 当前范围内无项目任务数,用于菜单里的「对话」选项。 */
  dialogueCount?: number;
  /** 是否有远程设备连接:「按设备分组」选项的出现条件。 */
  hasRemoteDevices?: boolean;
  /**
   * 远程工作区（`psb:`）会话 —— 与 Meka 项目无关的独立节点，**排在 Meka 分类最上面**
   * （在项目分组之前；用户裁决）。由父层按筛选条件算出（`CCAgentSidebarUpper` 的
   * `visibleRemoteWorkspaceSessions`）。
   */
  remoteWorkspaceSessions?: readonly Session[];
  /**
   * 远程工作区弹窗选定工作区（工作区级载荷，不含会话 id / 引擎）。父层负责导航到草稿页
   * （`/cc-agent/new` + `psbTarget`）；本段不写草稿字段（草稿归属 `NewMakerDraftRoute`）。
   */
  onRemoteWorkspaceTargetSelected?: (target: RemoteWorkspacePickerCreated) => void;
}

export function MekaAssistantSection({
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
  onCreateRegular,
  onCreateFormal,
  onManage,
  filter,
  allKnownProjects,
  dialogueCount = 0,
  hasRemoteDevices = false,
  remoteWorkspaceSessions = NO_REMOTE_WORKSPACE_SESSIONS,
  onRemoteWorkspaceTargetSelected,
}: MekaAssistantSectionProps) {
  const { t } = useTranslation();
  // Meka 保留自己的项目 / 正式流程分组树,但会话行复用主列表的显示偏好。
  const { mode: mainViewMode } = useSidebarMainViewMode();
  const mainSessionVariant: 'text' | 'list' = mainViewMode === 'list' ? 'list' : 'text';
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(new Set());
  const [collapsedFormalGroups, setCollapsedFormalGroups] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [collapsedRegularGroups, setCollapsedRegularGroups] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [projects, setProjects] = useState<readonly MekaProject[]>([]);

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      void listMekaProjects()
        .then((next) => {
          if (!cancelled) setProjects(next);
        })
        .catch(() => {
          // Session rows remain available under their frozen project ids.
        });
    };
    refresh();
    const unsubscribe = onMekaProjectsRolesChanged(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const groups = useMemo(
    () => buildMekaProjectSessionGroups(projects, sessions),
    [projects, sessions],
  );
  const ToggleIcon = collapsed ? ChevronRight : ChevronDown;

  // 段头「收起所有分组」(2026-09-15 用户裁决:与「全部任务」段头同款按钮)。分组层
  // 就是项目行,批量收起用渲染同一份 key(含孤儿桶)。整段收起仍由标题旁箭头负责,
  // 不在这里重复。
  const groupKeys = useMemo(
    () => groups.map((group) => mekaProjectGroupKey(group.projectId)),
    [groups],
  );
  const foldState = resolveMekaFoldState({
    groupKeys,
    collapsedProjectKeys: collapsedProjects,
    sectionCollapsed: collapsed,
  });
  const FoldIcon = foldState === 'expand' ? ChevronsUpDown : ChevronsDownUp;
  const foldLabel = t(
    foldState === 'expand'
      ? 'ccAgent.sidebar.foldAll.expandAll'
      : 'ccAgent.sidebar.foldAll.collapseGroups',
  );
  const handleFoldAll = useCallback(() => {
    if (foldState === 'expand') {
      // 展开所有:项目行与「正式流程 / 普通会话」子分组一起复位。
      setCollapsedProjects(new Set());
      setCollapsedFormalGroups(new Set());
      setCollapsedRegularGroups(new Set());
      return;
    }
    setCollapsedProjects(new Set(groupKeys));
  }, [foldState, groupKeys]);

  // 远程工作区弹窗选定工作区后只上抛：导航与草稿落地由 CCAgentSidebarUpper /
  // NewMakerDraftRoute 负责（见 dialog 任务的交接契约 workspacePrompt:'generic' + psbTarget）。
  const handleRemoteWorkspaceTargetSelected = useCallback(
    (target: RemoteWorkspacePickerCreated) => {
      onRemoteWorkspaceTargetSelected?.(target);
    },
    [onRemoteWorkspaceTargetSelected],
  );

  const renderSessions = (entries: Session[], sectionCollapsed: boolean, nested = false) => (
    <div className={cn(nested && 'pl-3')}>
      <SessionEntryList
        sessions={entries}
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
        sectionCollapsed={sectionCollapsed}
        sessionVariant={mainSessionVariant}
      />
    </div>
  );

  return (
    <div className="flex w-full flex-col gap-0.5">
      <div className="group/sidebar-header flex h-6 items-center justify-between pr-0 pl-6">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-expanded={!collapsed}
            // min-w-0 + truncate = 与「全部任务」段头标题同款(那边是 span 上的 truncate):
            // 段头右侧现在有三个 28px 动作钮,窄侧栏(下限 180px)下标题必须能缩到省略号,
            // 否则 14px 文案会在 h-6 的行里折行、盖住下面的项目树。窄到装不下时截断,
            // 完整文案仍在 DOM 里(读屏与搜索不受影响)。
            className="min-w-0 truncate text-sm font-medium text-[var(--sidebar-list-muted)] transition-colors hover:text-[var(--sidebar-nav-text)]"
          >
            {t('meka.sessionListTitle')}
          </button>
          <div className={HEADER_HOVER_ACTION_CLASS}>
            <Tip
              text={t(collapsed ? 'meka.expandSessions' : 'meka.collapseSessions')}
              side="bottom"
            >
              <button
                type="button"
                onClick={() => setCollapsed((value) => !value)}
                aria-label={t(collapsed ? 'meka.expandSessions' : 'meka.collapseSessions')}
                aria-expanded={!collapsed}
                className={cn(
                  'flex size-5 shrink-0 items-center justify-center rounded-md',
                  'text-[var(--sidebar-list-muted)] transition-colors',
                  'hover:text-[var(--sidebar-nav-text)]',
                )}
              >
                <ToggleIcon size={13} strokeWidth={2} />
              </button>
            </Tip>
          </div>
        </div>
        <div className={HEADER_ACTIONS_CLASS}>
          {foldState ? (
            <SidebarFoldAllButton label={foldLabel} Icon={FoldIcon} onClick={handleFoldAll} />
          ) : null}
          <SidebarFilterPopover
            filter={filter}
            allKnownProjects={allKnownProjects}
            dialogueCount={dialogueCount}
            hasRemoteDevices={hasRemoteDevices}
          />
          <Tip text={t('meka.openManagement')} side="bottom">
            <button
              type="button"
              onClick={onManage}
              aria-label={t('meka.openManagement')}
              className="flex size-7 items-center justify-center rounded-md text-[var(--sidebar-list-muted)] transition-colors hover:text-[var(--sidebar-nav-text)]"
            >
              <BriefcaseBusiness size={14} strokeWidth={2} />
            </button>
          </Tip>
        </div>
      </div>

      <SectionCollapse collapsed={collapsed}>
        <div className="flex flex-col gap-1 pt-1 pr-0 pl-3">
          {/*
            「远程工作区」固定在 Meka 分类**最上面**（用户裁决：先于 Meka 项目分组，空态/有会话
            都不变）。它是与项目行同级、但不属于任何 Meka 项目的节点：即使一条会话都没有也常驻，
            因为「＋ 新建会话」是这个能力的唯一入口。`psb:` 会话不进下面的项目分组，也已被普通
            项目/对话段排除，所以这里不会重复出现。
          */}
          <RemoteWorkspaceSection
            sessions={remoteWorkspaceSessions}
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
            sessionVariant={mainSessionVariant}
            onWorkspaceSelected={handleRemoteWorkspaceTargetSelected}
          />
          {groups.map((group) => {
            const key = mekaProjectGroupKey(group.projectId);
            const projectCollapsed = collapsedProjects.has(key);
            const formalGroupCollapsed = collapsedFormalGroups.has(key);
            const regularGroupCollapsed = collapsedRegularGroups.has(key);
            const FolderIcon = projectCollapsed ? Folder : FolderOpen;
            const ProjectToggleIcon = projectCollapsed ? ChevronRight : ChevronDown;
            const toggleProject = () => {
              setCollapsedProjects((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            };
            const toggleFormalGroup = () => {
              setCollapsedFormalGroups((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            };
            const toggleRegularGroup = () => {
              setCollapsedRegularGroups((current) => {
                const next = new Set(current);
                if (next.has(key)) next.delete(key);
                else next.add(key);
                return next;
              });
            };
            const projectName =
              group.project?.displayName ??
              (group.projectId ? t('meka.unavailableProject') : t('meka.legacySessions'));
            const projectId = group.project?.id;
            return (
              <div key={key} className="relative flex w-full flex-col select-none">
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={!projectCollapsed}
                  onClick={toggleProject}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    toggleProject();
                  }}
                  className={cn(
                    'group flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-full pl-3 pr-1',
                    'text-sm font-normal text-[var(--sidebar-list-muted)] transition-colors',
                    'hover:bg-sidebar-item-hover',
                  )}
                >
                  <FolderIcon
                    size={15}
                    strokeWidth={1.8}
                    className="shrink-0 text-[var(--sidebar-list-muted)]"
                    aria-hidden="true"
                  />
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate">{projectName}</span>
                    <ProjectToggleIcon
                      size={13}
                      strokeWidth={2}
                      aria-hidden="true"
                      className="shrink-0 text-[var(--cmd-palette-item-meta)] opacity-0 transition-opacity duration-[var(--motion-fast)] group-hover:opacity-100"
                    />
                  </div>
                  {projectId && !group.formalWorkflowActive ? (
                    <div className="pointer-events-none flex shrink-0 items-center opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
                      <MekaTreeAction
                        label={t('meka.newSessionForProject', { project: projectName })}
                        onClick={() => onCreateRegular(projectId)}
                      />
                    </div>
                  ) : null}
                </div>
                <SectionCollapse collapsed={projectCollapsed}>
                  <div className="flex flex-col gap-0.5 pt-0.5 pb-1.5 px-0">
                    {group.formalWorkflowActive ? (
                      <>
                        <MekaSessionSubgroup
                          label={t('meka.formalSessions')}
                          createLabel={t('meka.newFormalSessionForProject', {
                            project: projectName,
                          })}
                          icon={
                            <Workflow
                              size={15}
                              strokeWidth={1.8}
                              className="shrink-0 text-[var(--sidebar-list-muted)]"
                              aria-hidden="true"
                            />
                          }
                          collapsed={formalGroupCollapsed}
                          onToggle={toggleFormalGroup}
                          onCreate={() => {
                            if (group.project) onCreateFormal(group.project);
                          }}
                        >
                          {renderSessions(
                            group.formalSessions,
                            projectCollapsed || formalGroupCollapsed,
                            true,
                          )}
                        </MekaSessionSubgroup>
                        <MekaSessionSubgroup
                          label={t('meka.regularSessions')}
                          createLabel={t('meka.newRegularSessionForProject', {
                            project: projectName,
                          })}
                          icon={
                            <MessageSquare
                              size={15}
                              strokeWidth={1.8}
                              className="shrink-0 text-[var(--sidebar-list-muted)]"
                              aria-hidden="true"
                            />
                          }
                          collapsed={regularGroupCollapsed}
                          onToggle={toggleRegularGroup}
                          onCreate={() => {
                            if (projectId) onCreateRegular(projectId);
                          }}
                        >
                          {renderSessions(
                            group.regularSessions,
                            projectCollapsed || regularGroupCollapsed,
                            true,
                          )}
                        </MekaSessionSubgroup>
                      </>
                    ) : (
                      renderSessions(group.regularSessions, projectCollapsed)
                    )}
                    {!group.formalWorkflowActive && group.regularSessions.length === 0 ? (
                      <div className="flex h-7 items-center pl-[22px] text-xs text-[var(--sidebar-list-muted)]">
                        {t('meka.noSessions')}
                      </div>
                    ) : null}
                  </div>
                </SectionCollapse>
              </div>
            );
          })}
          {groups.length === 0 && (
            <div className="flex min-h-7 items-center rounded-lg px-3 text-xs text-[var(--sidebar-list-muted)]">
              {t('meka.noSessions')}
            </div>
          )}
        </div>
      </SectionCollapse>
    </div>
  );
}
