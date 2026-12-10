// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installPsbBridge, makePsbWorkspace, uninstallPsbBridge } from '../../__tests__/psbTestFixtures';
import {
  refreshRemoteWorkspaces,
  resolveRemoteWorkspaceForSession,
  retainRemoteWorkspaceStatus,
  resetRemoteWorkspaceStatusForTest,
  subscribeRemoteWorkspaceList,
} from '../remoteWorkspaceStatusStore';

const SESSION = {
  id: 'psb-session-1',
  remoteHostId: 'psb:psb-session-1',
  workingDir: '/psb-remote/saga2_design',
};

beforeEach(() => {
  resetRemoteWorkspaceStatusForTest();
});

afterEach(() => {
  vi.useRealTimers();
  resetRemoteWorkspaceStatusForTest();
  uninstallPsbBridge();
});

describe('remoteWorkspaceStatusStore：行投影比较', () => {
  it('只改不渲染的字段（sessionCount / webUrl）时保留旧对象引用，行不重渲染', async () => {
    const base = makePsbWorkspace();
    const bridge = installPsbBridge({
      refreshWorkspaces: vi.fn(async () => ({ workspaces: [base] })),
    });
    await refreshRemoteWorkspaces(true);
    const first = resolveRemoteWorkspaceForSession(SESSION);
    expect(first).not.toBeNull();

    bridge.refreshWorkspaces.mockResolvedValueOnce({
      workspaces: [
        {
          ...base,
          sessionCount: 7,
          webUrl: 'https://psb.example/remote/workspaces/workspace-1',
          sessionsWebUrl: 'https://psb.example/remote/workspaces/workspace-1/sessions',
          clientPath: 'D:/moved',
        },
      ],
    });
    await refreshRemoteWorkspaces(true);
    expect(resolveRemoteWorkspaceForSession(SESSION)).toBe(first);
  });

  it('改渲染字段（占用）时替换为新快照', async () => {
    const base = makePsbWorkspace();
    const bridge = installPsbBridge({
      refreshWorkspaces: vi.fn(async () => ({ workspaces: [base] })),
    });
    await refreshRemoteWorkspaces(true);
    const first = resolveRemoteWorkspaceForSession(SESSION);

    bridge.refreshWorkspaces.mockResolvedValueOnce({
      workspaces: [
        makePsbWorkspace({
          occupancy: {
            occupied: true,
            byMe: false,
            personId: 'other',
            personName: '张三',
            occupiedAt: 9,
          },
        }),
      ],
    });
    await refreshRemoteWorkspaces(true);
    const next = resolveRemoteWorkspaceForSession(SESSION);
    expect(next).not.toBe(first);
    expect(next?.occupancy.personName).toBe('张三');
  });
});

describe('remoteWorkspaceStatusStore：TTL 节流与轮询节奏分开', () => {
  it('TTL 内重复 refresh（force=false）不再发请求；超过 TTL 才允许下一次', async () => {
    const bridge = installPsbBridge({
      refreshWorkspaces: vi.fn(async () => ({ workspaces: [makePsbWorkspace()] })),
    });
    vi.useFakeTimers();
    await refreshRemoteWorkspaces(true);
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(1);

    await refreshRemoteWorkspaces(false);
    await refreshRemoteWorkspaces(false);
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(12_000);
    await refreshRemoteWorkspaces(false);
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(2);
  });
});

describe('remoteWorkspaceStatusStore：引用释放', () => {
  it('释放引用后清空缓存并 publish（行上的占用标签必须消失）', async () => {
    installPsbBridge({
      refreshWorkspaces: vi.fn(async () => ({
        workspaces: [
          makePsbWorkspace({
            occupancy: {
              occupied: true,
              byMe: false,
              personId: 'other',
              personName: '张三',
              occupiedAt: 1,
            },
          }),
        ],
      })),
    });
    const release = retainRemoteWorkspaceStatus();
    await vi.waitFor(() => expect(resolveRemoteWorkspaceForSession(SESSION)).not.toBeNull());

    const listener = vi.fn();
    const unsubscribe = subscribeRemoteWorkspaceList(listener);
    release();
    expect(listener).toHaveBeenCalled();
    expect(resolveRemoteWorkspaceForSession(SESSION)).toBeNull();
    unsubscribe();
  });

  it('遇到 PSB_IDENTITY_NOT_LINKED 时暂停 15s 背景轮询，窗口聚焦仍会重试并在成功后恢复轮询', async () => {
    vi.useFakeTimers();
    const unlinkedErr = Object.assign(
      new Error('Error invoking remote method: Error: [PSB_IDENTITY_NOT_LINKED] 未关联通讯录'),
      { code: 'PSB_IDENTITY_NOT_LINKED' },
    );
    const bridge = installPsbBridge({
      refreshWorkspaces: vi.fn(async () => {
        throw unlinkedErr;
      }),
    });

    const release = retainRemoteWorkspaceStatus();
    await Promise.resolve();
    await Promise.resolve();
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(1);

    bridge.refreshWorkspaces.mockResolvedValue({ workspaces: [makePsbWorkspace()] });
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    await Promise.resolve();
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(2);
    expect(resolveRemoteWorkspaceForSession(SESSION)).not.toBeNull();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(bridge.refreshWorkspaces).toHaveBeenCalledTimes(3);

    release();
  });
});
