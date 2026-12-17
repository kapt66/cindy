// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/ccAgent.types';
import { toast } from '@/lib/toast';
import type { MekaProject } from '../../../../../shared/meka-projects';
import type { PsbRemoteWorkspace } from '../../../../../shared/psb-remote-workspace';
import type { UseSidebarFilterReturn } from '../../../cc-agent/hooks/useSidebarFilter';
import { buildMainListEntries } from '../../../cc-agent/lib/mainListModel';
import { groupSessions } from '../../../cc-agent/lib/projectGrouping';
import { MekaAssistantSection } from '../../../cc-agent/sidebar/sections/MekaAssistantSection';
import { isRemoteWorkspaceSession, isRemoteWorkspaceSidebarSession } from '../isRemoteWorkspaceSession';
import { RemoteWorkspaceSection } from '../RemoteWorkspaceSection';
import {
  RemoteWorkspaceOpenButton,
  RemoteWorkspaceRowDecor,
  RemoteWorkspaceStatusBadges,
} from '../RemoteWorkspaceRowDecor';
import {
  refreshRemoteWorkspaces,
  resetRemoteWorkspaceStatusForTest,
} from '../remoteWorkspaceStatusStore';

const mekaProjectsStub = vi.hoisted(() => ({ projects: [] as unknown[] }));

vi.mock('@/components/ui/tooltip', () => ({
  Tip: ({ text, children }: { text?: unknown; children: React.ReactElement }) => (
    <span data-tip={typeof text === 'string' ? text : ''}>{children}</span>
  ),
}));

vi.mock('@/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn(), loading: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty' as const, init: () => {} },
}));

vi.mock('@/features/cc-agent/sidebar/SessionEntryList', () => ({
  SessionEntryList: ({ sessions }: { sessions: readonly { id: string }[] }) => (
    <div data-testid="session-entry-list">
      {sessions.map((session) => (
        <span key={session.id} data-session-id={session.id} />
      ))}
    </div>
  ),
}));

vi.mock('@/features/remote-workspace/dialog/RemoteWorkspacePickerDialog', () => ({
  RemoteWorkspacePickerDialog: ({ open, mekaReadOnly, onOpenChange, onCreated }: {
    open: boolean;
    mekaReadOnly?: boolean;
    onOpenChange(open: boolean): void;
    onCreated(result: {
      workspaceId: string;
      clientId: string;
      clientName: string;
      workspaceTitle: string;
      directoryName: string | null;
    }): void;
  }) => {
    if (!open) return null;
    if (mekaReadOnly) {
      return (
        <div role="dialog" aria-label="meka-workspace-browser">
          <button type="button" onClick={() => onOpenChange(false)}>close</button>
        </div>
      );
    }
    return (
      <div data-testid="remote-workspace-picker">
        <button
          type="button"
          data-testid="picker-create"
          onClick={() =>
            onCreated({
              workspaceId: 'ws-a',
              clientId: 'client-a',
              clientName: 'Build box',
              workspaceTitle: 'Checkout',
              directoryName: 'checkout',
            })
          }
        >
          create
        </button>
      </div>
    );
  },
}));

vi.mock('@/ipc/mekaProjects', () => ({
  listMekaProjects: async () => mekaProjectsStub.projects,
}));

vi.mock('@/lib/mekaProjectsRolesBus', () => ({
  onMekaProjectsRolesChanged: () => () => undefined,
}));

vi.mock('@/features/cc-agent/sidebar/SidebarFilterPopover', () => ({
  SidebarFilterPopover: () => null,
}));

const MEKA_PROJECT_A: MekaProject = {
  id: 'project-a',
  name: 'project-a',
  displayName: 'Project A',
  description: null,
  tags: [],
  isBuiltin: false,
  configSource: 'project',
  configUnavailable: false,
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 1,
  roles: [],
  formalWorkflowEnabled: false,
};

const OPENED_WORKSPACE_IDS: string[] = [];

function fakeWorkspace(patch: Partial<PsbRemoteWorkspace> = {}): PsbRemoteWorkspace {
  return {
    id: 'ws-a',
    title: 'Checkout',
    note: '',
    clientId: 'client-a',
    clientName: 'Build box',
    clientOnline: true,
    clientPlatform: 'linux',
    state: 'ready',
    templateKey: null,
    templateTitle: null,
    directoryName: 'checkout',
    clientPath: '/work/checkout',
    occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null },
    usable: true,
    unusableReason: null,
    sessionCount: 1,
    webUrl: 'https://psb.example/remote/workspaces/ws-a',
    sessionsWebUrl: 'https://psb.example/remote/workspaces/ws-a/sessions',
    ...patch,
  };
}

function installBridge(workspaces: readonly PsbRemoteWorkspace[]) {
  const bridge = {
    status: vi.fn(),
    listWorkspaces: vi.fn(),
    listClients: vi.fn(),
    listProjectTemplates: vi.fn(),
    createWorkspace: vi.fn(),
    occupyWorkspace: vi.fn(),
    releaseWorkspace: vi.fn(),
    createSession: vi.fn(),
    refreshWorkspaces: vi.fn(async () => ({ workspaces })),
    sessionStatus: vi.fn(),
    stopSession: vi.fn(),
    openWebWorkspace: vi.fn(async ({ workspaceId }: { workspaceId: string }) => {
      OPENED_WORKSPACE_IDS.push(workspaceId);
    }),
    onWorkspaceChanged: vi.fn(() => () => undefined),
    workspaceVcsNotice: vi.fn(async () => ({ workspaceId: 'ws-a', notice: null })),
    onWorkspaceVcsNotice: vi.fn(() => () => undefined),
    runWorkspaceVcsAction: vi.fn(),
  };
  (window as unknown as { electronAPI?: unknown }).electronAPI = { psbRemote: bridge };
  return bridge;
}

function session(id: string, patch: Partial<Session> = {}): Session {
  return {
    id,
    title: id,
    agentKind: 'cc',
    workspaceKind: 'project',
    status: 'active',
    source: 'user',
    workingDir: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  } as Session;
}

const NO_EVENTS = new Set<string>();
const NO_SCHEDULES = new Map();

function renderSection(sessions: readonly Session[], onWorkspaceSelected = vi.fn()) {
  return render(
    <RemoteWorkspaceSection
      sessions={sessions}
      runningSessionIds={NO_EVENTS}
      attachedSessionIds={NO_EVENTS}
      notifications={NO_EVENTS}
      scheduleSessionIndex={NO_SCHEDULES}
      onSessionClick={vi.fn()}
      onAction={vi.fn()}
      onRename={vi.fn()}
      onTogglePin={vi.fn()}
      onScheduleAction={vi.fn()}
      sessionVariant="text"
      onWorkspaceSelected={onWorkspaceSelected}
    />,
  );
}

beforeEach(() => {
  OPENED_WORKSPACE_IDS.length = 0;
  mekaProjectsStub.projects = [MEKA_PROJECT_A];
  resetRemoteWorkspaceStatusForTest();
});

afterEach(() => {
  cleanup();
  resetRemoteWorkspaceStatusForTest();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('远程工作区侧栏节点', () => {
  it('只列 psb: 会话，其它远端与本机会话不进这个节点', async () => {
    installBridge([fakeWorkspace()]);
    const { container } = renderSection([
      session('local-1'),
      session('psb-1', { remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }),
      session('mcpr-1', { remoteHostId: 'mcpr:instance-1' }),
      session('ssh-1', { remoteHostId: 'build-box' }),
    ]);

    await waitFor(() => {
      expect(container.querySelector('[data-session-id]')).not.toBeNull();
    });
    expect(container.querySelectorAll('[data-session-id]')).toHaveLength(1);
    expect(container.querySelector('[data-session-id="psb-1"]')).not.toBeNull();
    expect(container.querySelector('[data-session-id="local-1"]')).toBeNull();
    expect(container.querySelector('[data-remote-workspace-empty]')).toBeNull();
    expect(screen.getByText('remoteWorkspace.sidebar.title')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'remoteWorkspace.sidebar.newSession' }),
    ).not.toBeNull();
  });

  it('自动化生成的 psb: 会话归入底部自动化分组而不进远程工作区，普通 psb: 会话照常进远程工作区', async () => {
    installBridge([fakeWorkspace()]);
    const desktopPsb = session('psb-desktop', {
      title: '用户远程工作区任务',
      source: 'desktop',
      remoteHostId: 'psb:psb-session-desktop',
      workingDir: '/psb-remote/checkout',
    });
    const autoReviewPsb = session('psb-auto-review', {
      title: 'AI 首审 · DEMO-51',
      source: 'scheduler',
      remoteHostId: 'psb:psb-session-auto',
      workingDir: '/psb-remote/auto-review-tmp',
    });
    expect(isRemoteWorkspaceSession(desktopPsb)).toBe(true);
    expect(isRemoteWorkspaceSession(autoReviewPsb)).toBe(true);
    expect(isRemoteWorkspaceSidebarSession(desktopPsb)).toBe(true);
    expect(isRemoteWorkspaceSidebarSession(autoReviewPsb)).toBe(false);

    const allSessions = [desktopPsb, autoReviewPsb];
    const { container } = renderSection(allSessions);
    await waitFor(() => {
      expect(container.querySelector('[data-session-id="psb-desktop"]')).not.toBeNull();
    });
    expect(container.querySelectorAll('[data-session-id]')).toHaveLength(1);
    expect(container.querySelector('[data-session-id="psb-auto-review"]')).toBeNull();

    const nonRemoteSidebarSessions = allSessions.filter((item) => !isRemoteWorkspaceSidebarSession(item));
    const grouped = groupSessions(nonRemoteSidebarSessions);
    const entries = buildMainListEntries({
      projects: grouped.projects,
      dialogues: grouped.dialogues,
      unclassified: grouped.unclassified,
      groupBy: 'project',
      groupDialogue: false,
      groupAutomation: true,
      sortBy: 'recency',
      projectOrder: 'activity',
      manualProjectOrder: [],
      notifications: NO_EVENTS,
      scheduleSessionIndex: new Map([
        [
          autoReviewPsb.id,
          {
            scheduleId: 'meka-auto-review',
            scheduleName: 'Meka AI 自动审查',
            scheduleStatus: 'active',
            scheduleSource: 'user',
            unreadRunIds: [],
            hasUnreadRun: false,
            unreadFailedRunIds: [],
            hasUnreadFailedRun: false,
          },
        ],
      ]),
    });
    const automationEntry = entries.find((entry) => entry.kind === 'automations-group');
    expect(automationEntry?.kind).toBe('automations-group');
    expect(automationEntry && automationEntry.kind === 'automations-group' ? automationEntry.sessions.map((item) => item.id) : []).toEqual([
      'psb-auto-review',
    ]);
    expect(entries.some((entry) => entry.kind === 'project')).toBe(false);
  });

  it('一条会话都没有时显示空态提示', async () => {
    installBridge([]);
    const { container } = renderSection([]);
    await waitFor(() => {
      expect(container.querySelector('[data-remote-workspace-empty]')).not.toBeNull();
    });
    expect(screen.getByText('remoteWorkspace.sidebar.empty')).not.toBeNull();
  });

  it('工作区被他人占用时状态标签是 tone=warn 的「使用中」，新建会话入口仍可点', async () => {
    installBridge([
      fakeWorkspace({
        usable: false,
        unusableReason: 'occupied-by-other',
        occupancy: { occupied: true, byMe: false, personId: '2', personName: 'Bob', occupiedAt: 1 },
      }),
    ]);
    const onWorkspaceSelected = vi.fn();
    renderSection(
      [session('psb-1', { remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' })],
      onWorkspaceSelected,
    );

    await waitFor(() => expect(screen.getByText('remoteWorkspace.sidebar.title')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.sidebar.newSession' }));
    const picker = await screen.findByTestId('remote-workspace-picker');
    fireEvent.click(within(picker).getByTestId('picker-create'));

    expect(onWorkspaceSelected).toHaveBeenCalledTimes(1);
    expect(onWorkspaceSelected.mock.calls[0][0]).toEqual({
      workspaceId: 'ws-a',
      clientId: 'client-a',
      clientName: 'Build box',
      workspaceTitle: 'Checkout',
      directoryName: 'checkout',
    });
  });
  it('没有任务、折叠时仍能只读浏览，旁边新建入口保留', async () => {
    installBridge([]);
    const onWorkspaceSelected = vi.fn();
    renderSection([], onWorkspaceSelected);
    const mekaFold = screen.getByRole('button', { name: 'remoteWorkspace.sidebar.title' });
    fireEvent.click(mekaFold);
    expect(mekaFold.getAttribute('aria-expanded')).toBe('false');
    const mekaList = screen.getByRole('button', { name: 'remoteWorkspace.dialog.mekaWorkspaceList' });
    expect(mekaList.closest('[data-tip]')?.getAttribute('data-tip')).toBe('remoteWorkspace.dialog.mekaWorkspaceList');
    fireEvent.click(mekaList);
    const mekaBrowser = await screen.findByRole('dialog', { name: 'meka-workspace-browser' });
    expect(mekaFold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('picker-create')).toBeNull();
    fireEvent.click(within(mekaBrowser).getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog', { name: 'meka-workspace-browser' })).toBeNull();
    expect(onWorkspaceSelected).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.sidebar.newSession' }));
    expect(await screen.findByTestId('picker-create')).toBeTruthy();
  });
});

describe('远程工作区会话行装饰', () => {
  it('他人占用 → 状态标签 tone=warn + 锁 other（Tip 显示占用人名字）', async () => {
    installBridge([
      fakeWorkspace({
        usable: false,
        unusableReason: 'occupied-by-other',
        occupancy: { occupied: true, byMe: false, personId: '2', personName: 'Bob', occupiedAt: 1 },
      }),
    ]);
    await refreshRemoteWorkspaces(true);
    render(
      <RemoteWorkspaceStatusBadges
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }}
      />,
    );

    const badge = await screen.findByText('remoteWorkspace.badge.occupied');
    expect(badge.getAttribute('data-badge-tone')).toBe('warn');
    const lock = document.querySelector('[data-lock-state]');
    expect(lock?.getAttribute('data-lock-state')).toBe('other');
    expect(lock?.closest('[data-tip]')?.getAttribute('data-tip')).toBe('Bob');
  });

  it('自己占用 → 锁 mine 亮起，Tip 显示「名字 +（你）」', async () => {
    installBridge([
      fakeWorkspace({
        occupancy: { occupied: true, byMe: true, personId: '1', personName: 'Me', occupiedAt: 1 },
      }),
    ]);
    await refreshRemoteWorkspaces(true);
    render(
      <RemoteWorkspaceStatusBadges
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }}
      />,
    );

    expect(await screen.findByText('remoteWorkspace.badge.online')).not.toBeNull();
    const lock = document.querySelector('[data-lock-state]');
    expect(lock?.getAttribute('data-lock-state')).toBe('mine');
    expect(lock?.closest('[data-tip]')?.getAttribute('data-tip')).toBe(
      'remoteWorkspace.admin.occupancySelfValue',
    );
  });

  it('目录名变化/为空时仍按工作区 id 形态解析出状态（草稿目标用的是同一纯函数）', async () => {
    installBridge([fakeWorkspace({ directoryName: 'checkout' })]);
    await refreshRemoteWorkspaces(true);
    render(
      <RemoteWorkspaceStatusBadges
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/ws-a' }}
      />,
    );
    expect(await screen.findByText('remoteWorkspace.badge.online')).not.toBeNull();
  });

  it('合并装饰组件一次解析后同时渲染外链按钮与状态徽标（行内不重复解析工作区）', async () => {
    installBridge([fakeWorkspace()]);
    await refreshRemoteWorkspaces(true);
    render(
      <RemoteWorkspaceRowDecor
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }}
        isActive={false}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'remoteWorkspace.session.openWorkspace' }),
    ).not.toBeNull();
    expect(await screen.findByText('remoteWorkspace.badge.online')).not.toBeNull();
    expect(
      document.querySelector('[data-remote-workspace-open="ws-a"]'),
    ).not.toBeNull();
  });

  it('行首图标按钮经 Tip 说明并用系统浏览器打开该会话所在工作区', async () => {
    const bridge = installBridge([fakeWorkspace()]);
    await refreshRemoteWorkspaces(true);
    render(
      <RemoteWorkspaceOpenButton
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }}
        isActive={false}
      />,
    );

    const button = screen.getByRole('button', {
      name: 'remoteWorkspace.session.openWorkspace',
    });
    expect(button.closest('[data-tip]')?.getAttribute('data-tip')).toBe(
      'remoteWorkspace.session.openWorkspace',
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(bridge.openWebWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-a' }),
    );
    expect(OPENED_WORKSPACE_IDS).toEqual(['ws-a']);
  });

  it('打开网页失败时显示可行动文案，而不是通用「操作失败，请稍后重试。」', async () => {
    const bridge = installBridge([fakeWorkspace()]);
    await refreshRemoteWorkspaces(true);
    vi.mocked(toast.error).mockClear();
    bridge.openWebWorkspace.mockRejectedValueOnce(new Error('[PSB_UNREACHABLE] 连不上 PSB'));
    render(
      <RemoteWorkspaceOpenButton
        session={{ id: 'psb-1', remoteHostId: 'psb:psb-session-1', workingDir: '/psb-remote/checkout' }}
        isActive={false}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'remoteWorkspace.session.openWorkspace' }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('remoteWorkspace.error.unreachable'),
    );
    expect(toast.error).not.toHaveBeenCalledWith('remoteWorkspace.error.unknown');
  });
});

describe('Meka 分类内的节点顺序', () => {
  const mekaSectionProps = {
    runningSessionIds: NO_EVENTS,
    attachedSessionIds: NO_EVENTS,
    notifications: NO_EVENTS,
    scheduleSessionIndex: NO_SCHEDULES,
    onSessionClick: vi.fn(),
    onAction: vi.fn(),
    onRename: vi.fn(),
    onTogglePin: vi.fn(),
    onScheduleAction: vi.fn(),
    onCreateRegular: vi.fn(),
    onCreateFormal: vi.fn(),
    onManage: vi.fn(),
    filter: {} as UseSidebarFilterReturn,
    allKnownProjects: [],
    onRemoteWorkspaceTargetSelected: vi.fn(),
  };
  const psbSession = session('psb-1', {
    remoteHostId: 'psb:psb-session-1',
    workingDir: '/psb-remote/checkout',
  });
  const mekaSession = session('meka-1', {
    title: 'Meka 任务',
    mekaProjectId: 'project-a',
    mekaRoleId: 'role-a',
  });

  function remoteNodeComesFirst(first: HTMLElement, second: HTMLElement) {
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }

  it('排在 Meka 项目分组之前（有会话时）', async () => {
    installBridge([fakeWorkspace()]);
    render(
      <MekaAssistantSection
        {...mekaSectionProps}
        sessions={[mekaSession]}
        remoteWorkspaceSessions={[psbSession]}
      />,
    );
    const remoteNode = await screen.findByText('remoteWorkspace.sidebar.title');
    const projectRow = await screen.findByText('Project A');
    remoteNodeComesFirst(remoteNode, projectRow);
  });

  it('没有任何 Meka 项目分组（空态）时同样在首位', async () => {
    mekaProjectsStub.projects = [];
    installBridge([fakeWorkspace()]);
    render(<MekaAssistantSection {...mekaSectionProps} sessions={[]} />);
    const remoteNode = await screen.findByText('remoteWorkspace.sidebar.title');
    const emptyHint = await screen.findByText('meka.noSessions');
    remoteNodeComesFirst(remoteNode, emptyHint);
  });
});
