// @vitest-environment jsdom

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
  });

  it('只读服务器桥接受独立状态方法并转发工作区，旧写口不接入管理桥', async () => {
    const serverStatus = vi.fn(async () => ({ kind: 'unsupported' as const }));
    const serverOperation = vi.fn();
    installBridge({
      ...baseBridge(),
      workspaceServerStatus: serverStatus,
      workspaceServerOperation: serverOperation,
    });
    const bridge = tryGetPsbWorkspaceAdminBridge();
    expect(workspaceAdminHasServerBridge(bridge)).toBe(true);
    expect(await bridge?.serverStatus?.({ workspaceId: 'ws-1' })).toEqual({ kind: 'unsupported' });
    expect(serverStatus).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-1' });
    expect(bridge).not.toHaveProperty('serverOperation');
    expect(serverOperation).not.toHaveBeenCalled();
  });
});
