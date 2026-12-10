// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import type { WorkspaceVcsNotice } from '../../../../../shared/psb-workspace-vcs';
import { WorkspaceVcsNoticeHost } from '../WorkspaceVcsNoticeHost';
import {
  rememberWorkspaceVcsNoticeWorkspaceLabel,
  resetWorkspaceVcsNoticeStoreForTest,
} from '../vcsNoticeStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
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

const NON_ADVISORY: WorkspaceVcsNotice = {
  ...ADVISORY,
  advisory: false,
  messageZh: '工作区有未提交修改',
  actions: [
    {
      kind: 'clean-workspace',
      method: 'POST',
      path: '/api/cindy/remote/workspaces/ws-1/vcs/revert',
      body: { projectIds: [1], confirm: 'revert' },
    },
  ],
};

const noticeHandlers = new Set<(event: unknown) => void>();

function pushNotice(
  notice: WorkspaceVcsNotice | null,
  workspaceId = 'ws-1',
): void {
  for (const handler of [...noticeHandlers]) {
    handler({ workspaceId, operation: 'occupy', notice });
  }
}

function installBridge() {
  const bridge = {
    workspaceVcsNotice: vi.fn(async () => ({ workspaceId: 'ws-1', notice: null })),
    onWorkspaceVcsNotice: vi.fn((handler: (event: unknown) => void) => {
      noticeHandlers.add(handler);
      return () => {
        noticeHandlers.delete(handler);
      };
    }),
    runWorkspaceVcsAction: vi.fn(async () => ({
      workspaceId: 'ws-1',
      kind: 'clean-workspace',
      accepted: true,
      operationId: 'op-1',
      data: null,
    })),
    refreshWorkspaces: vi.fn(async () => ({ workspaces: [] })),
  };
  (window as unknown as { electronAPI?: { psbRemote?: unknown } }).electronAPI = {
    psbRemote: bridge,
  };
  return bridge;
}

function renderHost() {
  return render(
    <ConfirmDialogProvider>
      <WorkspaceVcsNoticeHost />
    </ConfirmDialogProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  noticeHandlers.clear();
  localStorage.clear();
  resetWorkspaceVcsNoticeStoreForTest();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('WorkspaceVcsNoticeHost', () => {
  it('订阅 main 的推送并显示非阻塞横幅，旧一键清理不能打开确认或执行', async () => {
    const bridge = installBridge();
    renderHost();
    expect(screen.queryByTestId('workspace-vcs-notice-host')).toBeNull();

    await act(async () => {
      pushNotice(ADVISORY);
    });
    const host = screen.getByTestId('workspace-vcs-notice-host');
    const banner = screen.getByTestId('workspace-vcs-notice');
    expect(host.contains(banner)).toBe(true);
    expect(banner.dataset['variant']).toBe('banner');
    expect(banner.dataset['advisory']).toBe('true');
    expect(host.getAttribute('data-placement')).toBe('bottom-right');
    expect(banner.textContent).toContain('检测到未提交修改（1 个检出）');
    expect(within(banner).queryByRole('button', { name: '一键清理' })).toBeNull();
    expect(within(banner).getByRole('button', { name: 'remoteWorkspace.vcs.detailsShow' })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.runWorkspaceVcsAction).not.toHaveBeenCalled();
  });

  it('旧阻断提示也不触发清理，关闭时只清提示缓存', async () => {
    const bridge = installBridge();
    renderHost();
    await act(async () => {
      pushNotice(NON_ADVISORY);
    });

    const banner = screen.getByTestId('workspace-vcs-notice');
    expect(banner.dataset['advisory']).toBe('false');
    expect(banner.textContent).toContain(NON_ADVISORY.messageZh);
    expect(within(banner).queryByRole('button', { name: 'remoteWorkspace.vcs.action.clean-workspace' })).toBeNull();
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'remoteWorkspace.vcs.dismiss' }));
    });
    expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-1', kind: 'continue' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByTestId('workspace-vcs-notice-host')).toBeNull();
  });

  it('多工作区并存时只显示最近更新的一条，并带工作区名', async () => {
    installBridge();
    renderHost();
    await act(async () => {
      rememberWorkspaceVcsNoticeWorkspaceLabel('ws-1', '打包机 · saga2');
      rememberWorkspaceVcsNoticeWorkspaceLabel('ws-2', '渲染机 · saga2');
      pushNotice(ADVISORY, 'ws-1');
      pushNotice({ ...ADVISORY, messageZh: '第二个工作区的提示' }, 'ws-2');
    });
    expect(screen.getByTestId('workspace-vcs-notice').textContent).toContain(
      '第二个工作区的提示',
    );
    expect(screen.getByTestId('workspace-vcs-workspace-label').textContent).toBe(
      '渲染机 · saga2',
    );

    await act(async () => {
      pushNotice({ ...ADVISORY, messageZh: '第一个工作区更新了' }, 'ws-1');
    });
    expect(screen.getByTestId('workspace-vcs-notice').textContent).toContain(
      '第一个工作区更新了',
    );
    expect(screen.getByTestId('workspace-vcs-workspace-label').textContent).toBe(
      '打包机 · saga2',
    );
  });

  it('收到 notice:null（成功占用 / 释放 / 清理后）撤下横幅', async () => {
    installBridge();
    renderHost();
    await act(async () => {
      pushNotice(ADVISORY);
    });
    expect(screen.getByTestId('workspace-vcs-notice-host')).toBeTruthy();

    await act(async () => {
      pushNotice(null);
    });
    expect(screen.queryByTestId('workspace-vcs-notice-host')).toBeNull();
  });

  it('advisory 关闭只清本地；非 advisory 关闭先清 main 缓存再关', async () => {
    const bridge = installBridge();
    renderHost();
    await act(async () => {
      pushNotice(ADVISORY);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.vcs.dismiss' }));
    });
    expect(bridge.runWorkspaceVcsAction).not.toHaveBeenCalled();
    expect(screen.queryByTestId('workspace-vcs-notice-host')).toBeNull();

    await act(async () => {
      pushNotice(NON_ADVISORY);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.vcs.dismiss' }));
    });
    expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      kind: 'continue',
    });
    expect(screen.queryByTestId('workspace-vcs-notice-host')).toBeNull();
  });
});
