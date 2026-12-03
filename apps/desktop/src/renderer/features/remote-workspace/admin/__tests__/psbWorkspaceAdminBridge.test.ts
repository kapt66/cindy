// @vitest-environment jsdom
/**
 * 管理页桥的服务器管理扩展测试。
 *
 * 测试价值
 * - 生产入口与可观察结果：`tryGetPsbWorkspaceAdminBridge()` 是页面拿管理桥的唯一入口；
 *   `workspaceAdminHasServerBridge()` 决定服务器分类是否可用。缺方法时必须只降级服务器分类，
 *   不能整页降级（客户端管理 / 串流不依赖这些方法）。
 * - Bug／规则依据：`docs/dev-rules/psb-remote-session-transport.md` §4（旧 preload 加性降级）；
 *   本任务计划「旧 preload 缺方法时降级」。
 * - 最小失败输入：旧 preload 没有 `workspaceServer*` 三方法；页面不应崩或拿到半组方法。
 * - tier：unit（假 window.electronAPI，无 Electron）。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  tryGetPsbWorkspaceAdminBridge,
  workspaceAdminHasServerBridge,
  type PsbWorkspaceAdminBridge,
} from '../psbWorkspaceAdminBridge';

function baseBridge(): PsbWorkspaceAdminBridge {
  return {
    adminContext: vi.fn(async () => ({ context: null })),
    onAdminContextChanged: vi.fn(() => () => {}),
    adminStreamStart: vi.fn(async () => ({ status: null, viewerSessionId: null })),
    adminStreamStop: vi.fn(async () => {}),
    adminStreamStatus: vi.fn(async () => ({ status: null })),
    onAdminStreamEvent: vi.fn(() => () => {}),
    occupyWorkspace: vi.fn(async () => ({ workspace: {} } as never)),
    releaseWorkspace: vi.fn(async () => ({ workspace: {} } as never)),
    openWebWorkspace: vi.fn(async () => {}),
  } as unknown as PsbWorkspaceAdminBridge;
}

function installBridge(psbRemote: unknown): void {
  Object.assign(window, { electronAPI: { psbRemote } });
}

afterEach(() => {
  delete (window as { electronAPI?: unknown }).electronAPI;
});

describe('管理页服务器扩展桥', () => {
  it('旧 preload 只有基础方法：管理桥仍可用，但服务器分类整体降级', () => {
    installBridge(baseBridge());
    const bridge = tryGetPsbWorkspaceAdminBridge();
    expect(bridge).not.toBeNull();
    expect(workspaceAdminHasServerBridge(bridge)).toBe(false);
    expect(bridge?.serverStatus).toBeUndefined();
    expect(bridge?.serverAction).toBeUndefined();
    expect(bridge?.serverOperation).toBeUndefined();
  });

  it('三条扩展方法齐全时挂到管理桥并原样转发 workspaceId / 入参', async () => {
    const serverStatus = vi.fn(async () => ({ kind: 'unsupported' as const }));
    const serverAction = vi.fn(async () => ({ kind: 'unsupported' as const }));
    const serverOperation = vi.fn(async () => ({ kind: 'unsupported' as const }));
    installBridge({
      ...baseBridge(),
      workspaceServerStatus: serverStatus,
      workspaceServerAction: serverAction,
      workspaceServerOperation: serverOperation,
    });
    const bridge = tryGetPsbWorkspaceAdminBridge();
    expect(workspaceAdminHasServerBridge(bridge)).toBe(true);
    await bridge?.serverStatus?.({ workspaceId: 'ws-1' });
    await bridge?.serverOperation?.({ workspaceId: 'ws-1', operationId: 'op-1' });
    expect(serverStatus).toHaveBeenCalledWith({ workspaceId: 'ws-1' });
    expect(serverOperation).toHaveBeenCalledWith({ workspaceId: 'ws-1', operationId: 'op-1' });
  });

  it('只有半组方法时不挂：避免「状态能读、动作没有」的半可用面板', () => {
    installBridge({
      ...baseBridge(),
      workspaceServerStatus: vi.fn(async () => ({ kind: 'unsupported' as const })),
    });
    const bridge = tryGetPsbWorkspaceAdminBridge();
    expect(bridge).not.toBeNull();
    expect(workspaceAdminHasServerBridge(bridge)).toBe(false);
    expect(bridge?.serverStatus).toBeUndefined();
  });
});
