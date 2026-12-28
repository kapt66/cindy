// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  __testing,
  listPendingWorkspaceReleasesFromMain,
} from '@/features/cc-agent/psbOccupancyRelease';
import {
  listPsbPendingReleases,
  recordPsbPendingRelease,
  resetPsbPendingReleasesForTest,
} from '../../draft/psbPendingReleaseLedger';
import { PsbPendingReleaseNotice } from '../PsbPendingReleaseNotice';
import { resetPendingReleaseNoticeStoreForTest } from '../pendingReleaseNoticeStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

function mainRelease(overrides: Partial<{
  readonly key: string;
  readonly psbSessionId: string;
  readonly remoteHostId: string;
  readonly workspaceId: string | null;
  readonly reason: 'session-archived' | 'session-deleted' | 'session-stopped' | 'app-quit';
  readonly attempt: number;
  readonly lastError: string;
  readonly failureCode: string | null;
  readonly updatedAt: number;
}> = {}) {
  return {
    key: 's-1\u0000session-archived',
    psbSessionId: 'psb-1',
    remoteHostId: 'psb:psb-1',
    workspaceId: 'ws-main-1',
    reason: 'session-archived' as const,
    attempt: 2,
    lastError: 'PSB client offline',
    failureCode: 'CLIENT_OFFLINE',
    updatedAt: 2,
    ...overrides,
  };
}

function workspaceFailure(message = 'boom') {
  return {
    code: 'PSB_UNREACHABLE',
    messageKey: 'remoteWorkspace.error.unreachable',
    message,
  };
}

type PendingPushEvent = { releases: readonly unknown[] };

function installBridge() {
  const pushHandlers = new Set<(event: PendingPushEvent) => void>();
  const bridge = {
    pendingWorkspaceReleases: vi.fn(async () => ({ releases: [] as readonly unknown[] })),
    retryPendingWorkspaceReleases: vi.fn(async () => ({
      attempted: 0,
      released: 0,
      failed: 0,
      releases: [] as readonly unknown[],
    })),
    onPendingWorkspaceReleasesChanged: vi.fn((handler: (event: PendingPushEvent) => void) => {
      pushHandlers.add(handler);
      return () => {
        pushHandlers.delete(handler);
      };
    }),
    releaseWorkspace: vi.fn(async () => ({ workspace: {} })),
  };
  (window as unknown as { electronAPI?: { psbRemote?: unknown } }).electronAPI = { psbRemote: bridge };
  return {
    bridge,
    push: (releases: readonly unknown[]): void => {
      for (const handler of [...pushHandlers]) handler({ releases });
    },
  };
}

async function flushPendingReads(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function reasonRows(): HTMLLIElement[] {
  return [...screen.getByTestId('psb-pending-release-reasons').querySelectorAll('li')]
    .filter((row) => row.getAttribute('data-testid') !== 'psb-pending-release-more') as HTMLLIElement[];
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  __testing.reset();
  __testing.setBridge(null);
  resetPsbPendingReleasesForTest();
  resetPendingReleaseNoticeStoreForTest();
});

afterEach(() => {
  cleanup();
  dataOwnerTesting.reset();
  vi.clearAllMocks();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  window.history.replaceState({}, '', '/');
});

describe('PsbPendingReleaseNotice', () => {
  it('合并两本账本：显示条数 / 右下位置 / 可读原因，且同一工作区只出现一条（main 优先）', async () => {
    const { bridge, push } = installBridge();
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();

    await act(async () => {
      recordPsbPendingRelease('ws-9', workspaceFailure('boom'));
      recordPsbPendingRelease('ws-9', workspaceFailure('boom again'));
      recordPsbPendingRelease('ws-10', workspaceFailure('also busy'));
    });
    expect(listPsbPendingReleases()).toHaveLength(2);

    await act(async () => {
      push([
        mainRelease(),
        mainRelease({
          key: 's-2\u0000app-quit',
          psbSessionId: 'psb-2',
          remoteHostId: 'psb:psb-2',
          workspaceId: 'ws-main-2',
          reason: 'app-quit',
          attempt: 1,
          lastError: '远端暂时读不到会话',
          failureCode: null,
          updatedAt: 1,
        }),
      ]);
    });

    const host = screen.getByTestId('psb-pending-release-notice-host');
    expect(host.getAttribute('data-placement')).toBe('bottom-right');
    expect(host.className).toContain('pointer-events-none');
    expect(host.className).toContain('fixed');

    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('4');
    expect(screen.getByTestId('psb-pending-release-message').textContent).toBe(
      'remoteWorkspace.draft.releasePending',
    );
    expect(screen.getByTestId('psb-pending-release-notice').getAttribute('data-retained')).toBe('false');

    const rows = [...screen.getByTestId('psb-pending-release-reasons').querySelectorAll('li')];
    expect(rows).toHaveLength(4);
    expect(rows[0]?.getAttribute('data-source')).toBe('main');
    expect(rows[0]?.getAttribute('data-identity')).toBe('psb-1');
    expect(rows[0]?.getAttribute('data-workspace-id')).toBe('ws-main-1');
    expect(rows[0]?.textContent).toContain('remoteWorkspace.error.clientOffline');
    expect(rows[0]?.textContent).toContain('PSB client offline');
    expect(rows[1]?.textContent).toContain('remoteWorkspace.error.unknown');
    expect(rows[1]?.textContent).toContain('远端暂时读不到会话');
    expect(rows[2]?.getAttribute('data-source')).toBe('workspace');
    expect(rows[2]?.getAttribute('data-identity')).toBe('ws-10');
    expect(rows[2]?.textContent).toContain('remoteWorkspace.error.unreachable');
    expect(rows[2]?.textContent).toContain('also busy');
    expect(rows[3]?.getAttribute('data-testid')).toBe('psb-pending-release-more');
    expect(rows[3]?.textContent).toBe('+1');

    expect(bridge.retryPendingWorkspaceReleases).not.toHaveBeenCalled();
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
  });

  it('跨源同 workspaceId 合并去重：main 条目优先，重试只打一次（不双打同一把锁）', async () => {
    const shared = mainRelease({ workspaceId: 'ws-shared' });
    const { bridge, push } = installBridge();
    bridge.retryPendingWorkspaceReleases.mockResolvedValue({
      attempted: 1,
      released: 1,
      failed: 0,
      releases: [],
    });
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      recordPsbPendingRelease('ws-shared', workspaceFailure('picker release failed'));
      recordPsbPendingRelease('ws-other', workspaceFailure('boom'));
    });
    await act(async () => {
      push([shared]);
    });

    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('2');
    const rows = reasonRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute('data-source')).toBe('main');
    expect(rows[0]?.getAttribute('data-workspace-id')).toBe('ws-shared');
    expect(rows[1]?.getAttribute('data-identity')).toBe('ws-other');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'commonUi.retry' }));
    });
    await waitFor(() =>
      expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull(),
    );
    expect(bridge.releaseWorkspace).toHaveBeenCalledTimes(1);
    expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-other' });
    expect(bridge.releaseWorkspace).not.toHaveBeenCalledWith({ workspaceId: 'ws-shared' });
    expect(listPsbPendingReleases()).toHaveLength(0);
    expect(listPendingWorkspaceReleasesFromMain()).toHaveLength(0);
  });

  it('main 账本的原始 PSB 码归一成本地化文案；归一不了的码回退 PSB 原文', async () => {
    const { push } = installBridge();
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      push([
        mainRelease({
          key: 's-auth\u0000session-archived',
          psbSessionId: 'psb-auth',
          workspaceId: 'ws-auth',
          lastError: '[AUTH_INVALID] token expired',
          failureCode: 'AUTH_INVALID',
          updatedAt: 3,
        }),
        mainRelease({
          key: 's-http\u0000session-archived',
          psbSessionId: 'psb-http',
          workspaceId: 'ws-http',
          lastError: 'Bad gateway from PSB',
          failureCode: 'HTTP_502',
          updatedAt: 2,
        }),
        mainRelease({
          key: 's-proto\u0000session-archived',
          psbSessionId: 'psb-proto',
          workspaceId: 'ws-proto',
          lastError: 'malformed PSB response',
          failureCode: 'PSB_PROTOCOL',
          updatedAt: 1,
        }),
      ]);
    });

    const rows = reasonRows();
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('remoteWorkspace.error.authExpired');
    expect(rows[0]?.textContent).toContain('token expired');
    expect(rows[1]?.textContent).toContain('Bad gateway from PSB');
    expect(rows[1]?.textContent).not.toContain('remoteWorkspace.error.unknown');
    expect(rows[2]?.textContent).toContain('malformed PSB response');
    expect(rows[2]?.textContent).not.toContain('remoteWorkspace.error.unknown');
  });

  it('main 内同一 workspaceId 只留最近一次失败（锁只有一把，原因行显示当前错误）', async () => {
    const { push } = installBridge();
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      push([
        mainRelease({
          key: 's-old\u0000session-archived',
          psbSessionId: 'psb-old',
          workspaceId: 'ws-shared',
          attempt: 1,
          lastError: 'stale failure',
          failureCode: 'AUTH_INVALID',
          updatedAt: 1,
        }),
        mainRelease({
          key: 's-new\u0000session-archived',
          psbSessionId: 'psb-new',
          workspaceId: 'ws-shared',
          attempt: 2,
          lastError: 'PSB client offline',
          failureCode: 'CLIENT_OFFLINE',
          updatedAt: 5,
        }),
      ]);
    });

    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('1');
    const rows = reasonRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('data-identity')).toBe('psb-new');
    expect(rows[0]?.textContent).toContain('remoteWorkspace.error.clientOffline');
    expect(rows[0]?.textContent).not.toContain('remoteWorkspace.error.authExpired');
  });

  it('点「重试」：单一入口同时重试两本账 → 清空后提示条自动消失', async () => {
    const { bridge, push } = installBridge();
    bridge.retryPendingWorkspaceReleases.mockResolvedValue({
      attempted: 1,
      released: 1,
      failed: 0,
      releases: [],
    });
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      recordPsbPendingRelease('ws-1', workspaceFailure());
    });
    await act(async () => {
      push([mainRelease({ workspaceId: 'ws-main-1' })]);
    });

    expect(screen.getAllByRole('button', { name: 'commonUi.retry' })).toHaveLength(1);
    expect(screen.getAllByRole('button')).toHaveLength(2);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'commonUi.retry' }));
    });
    await waitFor(() =>
      expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull(),
    );
    expect(bridge.retryPendingWorkspaceReleases).toHaveBeenCalledTimes(1);
    expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    expect(listPsbPendingReleases()).toHaveLength(0);
    expect(listPendingWorkspaceReleasesFromMain()).toHaveLength(0);
  });

  it('重试失败：提示条保留、正文换成 releaseRetained、原因仍可读', async () => {
    const pendingMain = mainRelease({ workspaceId: 'ws-main-1' });
    const { bridge, push } = installBridge();
    bridge.retryPendingWorkspaceReleases.mockResolvedValue({
      attempted: 1,
      released: 0,
      failed: 1,
      releases: [pendingMain],
    });
    bridge.releaseWorkspace.mockRejectedValue(new Error('[PSB_UNREACHABLE] still busy'));
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      recordPsbPendingRelease('ws-1', workspaceFailure());
    });
    await act(async () => {
      push([pendingMain]);
    });
    expect(screen.getByTestId('psb-pending-release-message').textContent).toBe(
      'remoteWorkspace.draft.releasePending',
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'commonUi.retry' }));
    });
    await waitFor(() =>
      expect(screen.getByTestId('psb-pending-release-message').textContent).toBe(
        'remoteWorkspace.draft.releaseRetained',
      ),
    );
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('2');
    expect(screen.getByTestId('psb-pending-release-notice').getAttribute('data-retained')).toBe('true');
    expect(screen.getByTestId('psb-pending-release-reasons').textContent).toContain(
      'remoteWorkspace.error.clientOffline',
    );
  });

  it('关闭只影响本次会话的显示：账本仍在；重挂不回来；新的失败重新出现', async () => {
    const pendingMain = mainRelease({ workspaceId: 'ws-main-1' });
    const { bridge } = installBridge();
    bridge.pendingWorkspaceReleases.mockResolvedValue({ releases: [pendingMain] });
    const first = render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      recordPsbPendingRelease('ws-1', workspaceFailure());
    });
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('2');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'common.dismiss' }));
    });
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();
    expect(listPsbPendingReleases()).toHaveLength(1);
    expect(listPendingWorkspaceReleasesFromMain()).toHaveLength(1);

    first.unmount();
    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();

    await act(async () => {
      recordPsbPendingRelease('ws-2', workspaceFailure());
    });
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('3');
  });

  it('副窗 / 侧栏窗不渲染，回到主窗才显示', async () => {
    recordPsbPendingRelease('ws-1', workspaceFailure());
    window.history.replaceState({}, '', '/?secondaryWindow=1');
    const secondary = render(<PsbPendingReleaseNotice />);
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();
    secondary.unmount();

    window.history.replaceState({}, '', '/?sidebarWindow=1');
    const sidebar = render(<PsbPendingReleaseNotice />);
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();
    sidebar.unmount();

    window.history.replaceState({}, '', '/');
    render(<PsbPendingReleaseNotice />);
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('1');
  });

  it('旧 preload / 无 bridge 时降级：不崩、不假成功、工作区级账本仍可提示与重试', async () => {
    recordPsbPendingRelease('ws-old', workspaceFailure());

    render(<PsbPendingReleaseNotice />);
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'commonUi.retry' }));
    });
    expect(listPsbPendingReleases()).toHaveLength(1);
    expect(screen.getByTestId('psb-pending-release-message').textContent).toBe(
      'remoteWorkspace.draft.releaseRetained',
    );
    cleanup();

    (window as unknown as { electronAPI?: { psbRemote?: unknown } }).electronAPI = { psbRemote: {} };
    recordPsbPendingRelease('ws-older', workspaceFailure());
    render(<PsbPendingReleaseNotice />);
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('2');
  });

  it('切号时同步清空三层待释放账本与 dismiss 状态，并按新账号重新拉取 main 账本', async () => {
    setDataOwnerGeneration('user-a', 1);
    const mainA = mainRelease({ key: 'a-1\u0000session-archived', workspaceId: 'ws-a' });
    const mainB = mainRelease({ key: 'b-1\u0000session-archived', psbSessionId: 'psb-b', workspaceId: 'ws-b' });
    const { bridge } = installBridge();
    bridge.pendingWorkspaceReleases
      .mockResolvedValueOnce({ releases: [mainA] })
      .mockResolvedValueOnce({ releases: [mainB] });

    render(<PsbPendingReleaseNotice />);
    await flushPendingReads();
    await act(async () => {
      recordPsbPendingRelease('ws-local-a', workspaceFailure('account A fail'));
    });
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('2');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'common.dismiss' }));
    });
    expect(screen.queryByTestId('psb-pending-release-notice-host')).toBeNull();

    await act(async () => {
      setDataOwnerGeneration('user-b', 2);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listPsbPendingReleases()).toEqual([]);
    expect(bridge.pendingWorkspaceReleases).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('psb-pending-release-count').textContent).toBe('1');
    const rows = reasonRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('data-workspace-id')).toBe('ws-b');
  });
});
