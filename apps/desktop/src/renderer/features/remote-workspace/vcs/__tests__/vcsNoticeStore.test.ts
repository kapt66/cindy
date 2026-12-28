// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { PsbRemoteBridge } from '../../bridge';
import type { WorkspaceVcsNotice } from '../../../../../shared/psb-workspace-vcs';
import {
  clearWorkspaceVcsNoticeState,
  ensureWorkspaceVcsNoticeBridge,
  hydrateWorkspaceVcsNotice,
  ingestWorkspaceVcsNoticeEvent,
  readLatestWorkspaceVcsNoticeState,
  readWorkspaceVcsNoticeState,
  readWorkspaceVcsNoticeStates,
  rememberWorkspaceVcsNoticeWorkspaceLabel,
  resetWorkspaceVcsNoticeStoreForTest,
  subscribeWorkspaceVcsNotices,
} from '../vcsNoticeStore';

function makeNotice(overrides: Partial<WorkspaceVcsNotice> = {}): WorkspaceVcsNotice {
  return {
    code: 'WORKSPACE_VCS_DIRTY',
    advisory: true,
    messageZh: '检测到未提交修改（1 个检出）',
    dirty: true,
    projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
    actions: [
      {
        kind: 'clean-workspace',
        method: 'POST',
        path: '/api/cindy/remote/workspaces/ws-1/vcs/revert',
        body: { projectIds: [1], confirm: 'revert' },
      },
      { kind: 'continue' },
    ],
    ...overrides,
  };
}

function fakeBridge(overrides: Partial<PsbRemoteBridge> = {}): PsbRemoteBridge {
  return {
    onWorkspaceVcsNotice: vi.fn(() => () => undefined),
    workspaceVcsNotice: vi.fn(async () => ({ workspaceId: 'ws-1', notice: makeNotice() })),
    ...overrides,
  } as unknown as PsbRemoteBridge;
}

function push(workspaceId: string, notice: WorkspaceVcsNotice | null): void {
  ingestWorkspaceVcsNoticeEvent({ workspaceId, operation: 'occupy', notice });
}

afterEach(() => {
  resetWorkspaceVcsNoticeStoreForTest();
  dataOwnerTesting.reset();
});

describe('版本控制通知 store', () => {
  it('推送写入 / notice:null 删除，并通知订阅者', () => {
    const listener = vi.fn();
    subscribeWorkspaceVcsNotices(listener);

    push('ws-1', makeNotice());

    expect(readWorkspaceVcsNoticeState('ws-1')).toMatchObject({
      operation: 'occupy',
      notice: { advisory: true, dirty: true },
    });
    expect(readWorkspaceVcsNoticeStates()).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);

    push('ws-1', null);
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('非法 / 空载荷被忽略（不把半条数据渲染成按钮）', () => {
    ingestWorkspaceVcsNoticeEvent(null);
    ingestWorkspaceVcsNoticeEvent({ workspaceId: '', operation: 'occupy', notice: makeNotice() });
    expect(readWorkspaceVcsNoticeStates()).toHaveLength(0);
  });

  it('「最近一条」按最近更新时间，而不是首次插入顺序', () => {
    push('ws-1', makeNotice());
    push('ws-2', makeNotice({ messageZh: '第二个工作区' }));
    expect(readLatestWorkspaceVcsNoticeState()?.workspaceId).toBe('ws-2');
    push('ws-1', makeNotice({ messageZh: '第一个工作区更新了' }));
    expect(readLatestWorkspaceVcsNoticeState()?.workspaceId).toBe('ws-1');
    expect(readLatestWorkspaceVcsNoticeState()?.revision).toBeGreaterThan(
      readWorkspaceVcsNoticeStates()[0]!.revision,
    );
  });

  it('工作区显示名进入快照，且只在有通知时触发订阅者', () => {
    const listener = vi.fn();
    subscribeWorkspaceVcsNotices(listener);
    rememberWorkspaceVcsNoticeWorkspaceLabel('ws-1', '打包机 · saga2');
    expect(listener).not.toHaveBeenCalled();
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();

    push('ws-1', makeNotice());
    expect(readLatestWorkspaceVcsNoticeState()?.workspaceLabel).toBe('打包机 · saga2');
    rememberWorkspaceVcsNoticeWorkspaceLabel('ws-1', '打包机 · saga2-prod');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(readLatestWorkspaceVcsNoticeState()?.workspaceLabel).toBe('打包机 · saga2-prod');
  });

  it('多个组件重复安装订阅时只挂一条；最后一个卸载才真正退订', () => {
    const calls: Array<{ handler: (event: unknown) => void; unsubscribe: () => void }> = [];
    const bridge = fakeBridge({
      onWorkspaceVcsNotice: vi.fn((handler: (event: unknown) => void) => {
        const entry = { handler, unsubscribe: vi.fn() };
        calls.push(entry);
        return entry.unsubscribe;
      }) as unknown as PsbRemoteBridge['onWorkspaceVcsNotice'],
    });

    const releaseFirst = ensureWorkspaceVcsNoticeBridge(bridge);
    const releaseSecond = ensureWorkspaceVcsNoticeBridge(bridge);
    expect(bridge.onWorkspaceVcsNotice).toHaveBeenCalledTimes(1);

    releaseFirst();
    expect(calls[0]!.unsubscribe).not.toHaveBeenCalled();
    calls[0]!.handler({ workspaceId: 'ws-1', operation: 'occupy', notice: makeNotice() });
    expect(readWorkspaceVcsNoticeState('ws-1')).not.toBeNull();

    releaseSecond();
    expect(calls[0]!.unsubscribe).toHaveBeenCalledTimes(1);
    ensureWorkspaceVcsNoticeBridge(bridge);
    expect(bridge.onWorkspaceVcsNotice).toHaveBeenCalledTimes(2);
  });

  it('hydrate 兜底读 main 缓存并把结果写进 store；本地无更新时才清', async () => {
    const bridge = fakeBridge();
    const notice = await hydrateWorkspaceVcsNotice('ws-1', bridge);

    expect(notice).toMatchObject({ advisory: true });
    expect(bridge.workspaceVcsNotice).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    expect(readWorkspaceVcsNoticeState('ws-1')?.notice).toMatchObject({ dirty: true });

    (bridge.workspaceVcsNotice as ReturnType<typeof vi.fn>).mockResolvedValue({
      workspaceId: 'ws-1',
      notice: null,
    });
    const cleared = await hydrateWorkspaceVcsNotice('ws-1', bridge);
    expect(cleared).toBeNull();
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();
  });

  it('hydrate 从发请求到响应之间到了推送：迟到的 notice:null 不抹掉刚到的处置入口', async () => {
    let resolveRead: (value: { workspaceId: string; notice: null }) => void = () => {};
    const bridge = fakeBridge({
      workspaceVcsNotice: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      ) as unknown as PsbRemoteBridge['workspaceVcsNotice'],
    });

    const pending = hydrateWorkspaceVcsNotice('ws-1', bridge);
    push('ws-1', makeNotice({ messageZh: '刚推送的' }));
    resolveRead({ workspaceId: 'ws-1', notice: null });
    await expect(pending).resolves.toMatchObject({ messageZh: '刚推送的' });
    expect(readWorkspaceVcsNoticeState('ws-1')?.notice.messageZh).toBe('刚推送的');
  });

  it('hydrate 的响应比推送旧：不覆盖更新后的通知', async () => {
    let resolveRead: (value: { workspaceId: string; notice: WorkspaceVcsNotice }) => void =
      () => {};
    const bridge = fakeBridge({
      workspaceVcsNotice: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      ) as unknown as PsbRemoteBridge['workspaceVcsNotice'],
    });

    const pending = hydrateWorkspaceVcsNotice('ws-1', bridge);
    push('ws-1', makeNotice({ messageZh: '新的' }));
    resolveRead({ workspaceId: 'ws-1', notice: makeNotice({ messageZh: '旧的' }) });
    await pending;
    expect(readWorkspaceVcsNoticeState('ws-1')?.notice.messageZh).toBe('新的');
  });

  it('hydrate 的桥读取失败不抛错（推送仍会到），本地状态保持不变', async () => {
    push('ws-1', makeNotice());
    const bridge = fakeBridge({
      workspaceVcsNotice: vi.fn(async () => {
        throw new Error('IPC failed');
      }) as unknown as PsbRemoteBridge['workspaceVcsNotice'],
    });

    await expect(hydrateWorkspaceVcsNotice('ws-1', bridge)).resolves.toBeNull();
    expect(readWorkspaceVcsNoticeState('ws-1')?.operation).toBe('occupy');
  });

  it('clearWorkspaceVcsNoticeState 幂等，且不会被在途的 hydrate 写回', async () => {
    let resolveRead: (value: { workspaceId: string; notice: WorkspaceVcsNotice }) => void =
      () => {};
    const bridge = fakeBridge({
      workspaceVcsNotice: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      ) as unknown as PsbRemoteBridge['workspaceVcsNotice'],
    });
    push('ws-1', makeNotice());
    const pending = hydrateWorkspaceVcsNotice('ws-1', bridge);
    clearWorkspaceVcsNoticeState('ws-1');
    resolveRead({ workspaceId: 'ws-1', notice: makeNotice() });
    await pending;
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();
  });

  it('切号时清空全部通知、标签与修订计数，并丢弃旧账号的在途 hydrate 与过期 ownerStamp 推送', async () => {
    setDataOwnerGeneration('user-a', 1);
    const listener = vi.fn();
    subscribeWorkspaceVcsNotices(listener);
    rememberWorkspaceVcsNoticeWorkspaceLabel('ws-1', '账号A工作区');
    push('ws-1', makeNotice({ messageZh: '账号A脏文件' }));
    expect(readWorkspaceVcsNoticeState('ws-1')?.workspaceLabel).toBe('账号A工作区');

    let resolveRead: (value: { workspaceId: string; notice: WorkspaceVcsNotice }) => void = () => {};
    const bridge = fakeBridge({
      workspaceVcsNotice: vi.fn(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      ) as unknown as PsbRemoteBridge['workspaceVcsNotice'],
    });
    const pending = hydrateWorkspaceVcsNotice('ws-1', bridge);

    listener.mockClear();
    setDataOwnerGeneration('user-b', 2);
    expect(readWorkspaceVcsNoticeStates()).toEqual([]);
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);

    resolveRead({ workspaceId: 'ws-1', notice: makeNotice({ messageZh: '旧账号迟到响应' }) });
    await expect(pending).resolves.toBeNull();
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();

    ingestWorkspaceVcsNoticeEvent(
      { workspaceId: 'ws-1', operation: 'occupy', notice: makeNotice({ messageZh: '旧账号推送' }) },
      { dataOwnerId: 'user-a', ownerGeneration: 1 },
    );
    expect(readWorkspaceVcsNoticeState('ws-1')).toBeNull();

    ingestWorkspaceVcsNoticeEvent(
      { workspaceId: 'ws-1', operation: 'occupy', notice: makeNotice({ messageZh: '新账号推送' }) },
      { dataOwnerId: 'user-b', ownerGeneration: 2 },
    );
    expect(readWorkspaceVcsNoticeState('ws-1')?.notice.messageZh).toBe('新账号推送');
    expect(readWorkspaceVcsNoticeState('ws-1')?.workspaceLabel).toBeNull();
  });
});
