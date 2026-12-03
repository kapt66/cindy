// @vitest-environment jsdom


import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkspaceVcsNotice } from '../../../../../shared/psb-workspace-vcs';
import { WorkspaceVcsNoticeView } from '../WorkspaceVcsNoticeView';
import { resetWorkspaceVcsNoticeStoreForTest } from '../vcsNoticeStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // 伪造 key（带插值值）：断言落在「用哪个 key」上，不复制任何语言的文案。
    t: (key: string, options?: Record<string, string>) => {
      const values = options ? Object.values(options).join(',') : '';
      return values ? `${key}#${values}` : key;
    },
  }),
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));

const ADVISORY: WorkspaceVcsNotice = {
  code: 'WORKSPACE_VCS_DIRTY',
  advisory: true,
  messageZh: '检测到未提交修改（1 个检出）',
  dirty: true,
  projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
  actions: [
    {
      kind: 'inspect-vcs',
      method: 'GET',
      path: '/api/cindy/remote/workspaces/ws-1/vcs',
      descriptionZh: '查看未提交修改详情',
    },
    {
      kind: 'clean-workspace',
      method: 'POST',
      path: '/api/cindy/remote/workspaces/ws-1/vcs/revert',
      body: { projectIds: [1], confirm: 'revert' },
      descriptionZh: '一键清理',
    },
    { kind: 'continue', descriptionZh: '忽略提示，继续使用工作区' },
  ],
};

const LEGACY_REJECTION: WorkspaceVcsNotice = {
  code: 'WORKSPACE_VCS_DIRTY',
  advisory: false,
  messageZh: '工作区有未提交修改：1 个检出',
  dirty: true,
  projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
  actions: [{ kind: 'retry', method: 'POST', path: '/api/cindy/remote/workspaces/ws-1/vcs/check' }],
};

function installBridge(
  overrides: Record<string, unknown> = {},
): Record<string, ReturnType<typeof vi.fn>> {
  const bridge = {
    runWorkspaceVcsAction: vi.fn(async () => ({
      workspaceId: 'ws-1',
      kind: 'clean-workspace',
      accepted: true,
      operationId: 'op-7',
      data: null,
    })),
    refreshWorkspaces: vi.fn(async () => ({ workspaces: [] })),
    workspaceVcsNotice: vi.fn(async () => ({ workspaceId: 'ws-1', notice: null })),
    onWorkspaceVcsNotice: vi.fn(() => () => undefined),
    ...overrides,
  };
  (window as unknown as { electronAPI: { psbRemote: unknown } }).electronAPI = { psbRemote: bridge };
  return bridge as unknown as Record<string, ReturnType<typeof vi.fn>>;
}

beforeEach(() => {
  resetWorkspaceVcsNoticeStoreForTest();
  toastMock.success.mockClear();
  toastMock.error.mockClear();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('advisory 展示（0.1.180）', () => {
  it('旧清理按钮不再显示，advisory 保留详情和继续使用', () => {
    installBridge();
    render(
      <WorkspaceVcsNoticeView
        workspaceId="ws-1"
        notice={ADVISORY}
        workspaceLabel="打包机 · saga2"
      />,
    );

    const root = screen.getByTestId('workspace-vcs-notice');
    expect(root.dataset['advisory']).toBe('true');
    expect(screen.getByTestId('workspace-vcs-notice-message').getAttribute('role')).toBe('status');
    expect(root.textContent).toContain('检测到未提交修改（1 个检出）');
    expect(screen.queryByRole('button', { name: '一键清理' })).toBeNull();
    expect(screen.getByRole('button', { name: 'remoteWorkspace.vcs.detailsShow' })).toBeTruthy();
    expect(root.textContent).toContain('忽略提示，继续使用工作区');
    // 横幅写清是哪个工作区。
    expect(screen.getByTestId('workspace-vcs-workspace-label').textContent).toBe(
      '打包机 · saga2',
    );
    // projects 摘要来自检出数与修改数（i18n 插值）。
    expect(screen.getByTestId('workspace-vcs-projects-summary').textContent).toContain(
      'remoteWorkspace.vcs.projectsSummary#1,3',
    );
  });

  it('旧 force-release 即使混进 actions 也不渲染按钮（无 force 分支）', () => {
    installBridge();
    const notice = {
      ...ADVISORY,
      actions: [
        {
          kind: 'force-release',
          method: 'DELETE',
          path: '/api/cindy/remote/workspaces/ws-1/occupy?force=1',
          descriptionZh: '忽略修改，仍然解除占用',
        } as never,
      ],
    };
    render(<WorkspaceVcsNoticeView workspaceId="ws-1" notice={notice} />);

    expect(screen.queryByText('忽略修改，仍然解除占用')).toBeNull();
  });

  it('「继续」只关提示：调 main 的 continue（清缓存、不发 HTTP），不自己拼动作', async () => {
    const bridge = installBridge({
      runWorkspaceVcsAction: vi.fn(async () => ({
        workspaceId: 'ws-1',
        kind: 'continue',
        accepted: false,
        operationId: null,
        data: null,
      })),
    });
    const onResolved = vi.fn();
    render(
      <WorkspaceVcsNoticeView
        workspaceId="ws-1"
        notice={ADVISORY}
        onResolved={onResolved}
      />,
    );

    fireEvent.click(screen.getByText('忽略提示，继续使用工作区'));

    await waitFor(() =>
      expect(onResolved).toHaveBeenCalledWith({ kind: 'continue', accepted: false, operationId: null }),
    );
    // 让 main 清掉有界缓存：否则换窗口 / hydrate 会把已忽略的提示复现（main 该分支不发 HTTP）。
    expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      kind: 'continue',
    });
  });

  it('stale（readOnly）时禁用全部动作并给出可行动原因', () => {
    installBridge();
    render(
      <WorkspaceVcsNoticeView
        workspaceId="ws-1"
        notice={ADVISORY}
        readOnly
        readOnlyHint="暂时连不上这个远程工作区，请检查网络后重试。"
      />,
    );

    expect(screen.getByTestId('workspace-vcs-notice').dataset['readOnly']).toBe('true');
    expect(screen.getByTestId('workspace-vcs-read-only-hint').textContent).toBe(
      '暂时连不上这个远程工作区，请检查网络后重试。',
    );
    expect(screen.queryByRole('button', { name: '一键清理' })).toBeNull();
    expect((screen.getByText('忽略提示，继续使用工作区') as HTMLButtonElement).disabled).toBe(
      true,
    );
    // 详情也不在 stale 时去拉（同一条不可达的 PSB）。
    expect(screen.queryByText('remoteWorkspace.vcs.detailsShow')).toBeNull();
  });
});


describe('旧版 409 兼容形态', () => {
  it('错误形态（advisory:false）用 alert 语义，渲染重试按钮，点后只传 kind 执行', async () => {
    const bridge = installBridge({
      runWorkspaceVcsAction: vi.fn(async () => ({
        workspaceId: 'ws-1',
        kind: 'retry',
        accepted: false,
        operationId: null,
        data: null,
      })),
    });
    const onResolved = vi.fn();
    render(
      <WorkspaceVcsNoticeView
        workspaceId="ws-1"
        notice={LEGACY_REJECTION}
        onResolved={onResolved}
      />,
    );

    const root = screen.getByTestId('workspace-vcs-notice');
    expect(root.dataset['advisory']).toBe('false');
    expect(screen.getByTestId('workspace-vcs-notice-message').getAttribute('role')).toBe('alert');
    expect(root.textContent).toContain('remoteWorkspace.vcs.rejectedHint');

    fireEvent.click(screen.getByText('remoteWorkspace.vcs.action.retry'));

    await waitFor(() =>
      expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        kind: 'retry',
      }),
    );
    expect(onResolved).toHaveBeenCalledWith({ kind: 'retry', accepted: false, operationId: null });
  });

  it('旧的还原后释放、还原后占用和直接还原都不显示按钮', () => {
    const bridge = installBridge();
    const actions = (['revert-then-release', 'revert-then-occupy', 'revert-vcs'] as const)
      .map((kind) => ({ kind, descriptionZh: kind }));
    render(<WorkspaceVcsNoticeView
      workspaceId="ws-1"
      notice={{ ...LEGACY_REJECTION, actions: [...actions, ...LEGACY_REJECTION.actions] }}
    />);
    for (const { kind } of actions) expect(screen.queryByRole('button', { name: kind })).toBeNull();
    expect(screen.getByRole('button', { name: 'remoteWorkspace.vcs.action.retry' })).toBeTruthy();
    expect(bridge.runWorkspaceVcsAction).not.toHaveBeenCalled();
  });
});

describe('详情', () => {
  it('点「查看详情」按 inspect-vcs action 拉取并展示服务端字段；范围只在正文列一次', async () => {
    const bridge = installBridge({
      runWorkspaceVcsAction: vi.fn(async () => ({
        workspaceId: 'ws-1',
        kind: 'inspect-vcs',
        accepted: false,
        operationId: null,
        data: { branch: 'main', changes: 3 },
      })),
    });
    render(<WorkspaceVcsNoticeView workspaceId="ws-1" notice={ADVISORY} />);

    fireEvent.click(screen.getByText('remoteWorkspace.vcs.detailsShow'));

    await waitFor(() =>
      expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledWith({
        workspaceId: 'ws-1',
        kind: 'inspect-vcs',
      }),
    );
    await waitFor(() => expect(screen.getByTestId('workspace-vcs-details')).toBeTruthy());
    const details = screen.getByTestId('workspace-vcs-details');
    expect(details.textContent).toContain('branch: main');
    expect(details.textContent).toContain('changes: 3');
    // 详情块不再重复列检出范围（正文已经列过一次；旧实现三处重复）。
    expect(details.textContent).not.toContain('remoteWorkspace.vcs.projectLine');
  });
});
