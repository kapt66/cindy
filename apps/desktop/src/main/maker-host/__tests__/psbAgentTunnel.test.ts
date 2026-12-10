import { beforeEach, describe, expect, it, vi } from 'vitest';
const { getAuthState, tokenProvider, getToken, invalidateToken, openTunnel } = vi.hoisted(() => ({
  getAuthState: vi.fn(() => ({ isAuthenticated: true })),
  tokenProvider: { getToken: vi.fn(), invalidate: vi.fn() },
  getToken: vi.fn(),
  invalidateToken: vi.fn(),
  openTunnel: vi.fn(),
}));

vi.mock('../../authManager.js', () => ({ getAuthState }));
vi.mock('../../cindy-brain/index.js', () => ({
  getConnectionTokenProvider: () => tokenProvider,
}));
vi.mock('../../remote-workspace/psbAuth.js', () => ({
  getPsbConnectionToken: getToken,
  invalidatePsbConnectionToken: invalidateToken,
}));
vi.mock('../../remote-workspace/psbTunnel.js', () => ({ openPsbTunnel: openTunnel }));

import { openPsbAgentTunnel } from '../psb-agent-tunnel';
import {
  getPsbSessionStatusStore,
  installPsbSessionStatusStore,
  resetPsbSessionStatusStoreForTests,
} from '../psb-session-status';

type TunnelDeps = {
  mode?: string;
  getToken?: () => Promise<{ ok: true; token: string } | { ok: false; reasonKey: string }>;
};

function lastTunnelDeps(): TunnelDeps {
  const call = openTunnel.mock.calls.at(-1);
  expect(call, 'openPsbTunnel 应被调用').toBeDefined();
  return call![1] as TunnelDeps;
}

describe('openPsbAgentTunnel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openTunnel.mockResolvedValue({ fakeStream: true });
    getToken.mockResolvedValue({ ok: true, token: 'conn-jwt', audience: 'xd:meka-submit' });
  });

  it('把宿主身份解析出的 Connection JWT 交给隧道，且 mode 原样透传', async () => {
    await expect(openPsbAgentTunnel('psb:session-1', 'pi')).resolves.toEqual({ fakeStream: true });

    expect(openTunnel).toHaveBeenCalledWith(
      'psb:session-1',
      expect.objectContaining({ mode: 'pi' }),
    );
    await expect(lastTunnelDeps().getToken?.()).resolves.toEqual({ ok: true, token: 'conn-jwt' });
    expect(getToken).toHaveBeenCalledWith({ getAuthState, tokens: tokenProvider });
  });

  it('token 取不到时交出类别与原因键（不把 token / audience 带进 maker-host 错误串）', async () => {
    getToken.mockResolvedValue({
      ok: false,
      kind: 'need-org',
      reasonKey: 'remoteWorkspace.status.needOrg',
      detail: 'membership is personal',
    });

    await openPsbAgentTunnel('psb:session-1', 'cc-mgr');

    await expect(lastTunnelDeps().getToken?.()).resolves.toEqual({
      ok: false,
      kind: 'need-org',
      reasonKey: 'remoteWorkspace.status.needOrg',
      detail: 'membership is personal',
    });
  });

  it('隧道鉴权被拒时失效缓存，让下一次调用重新签发一次', async () => {
    openTunnel.mockRejectedValue(new Error('[PSB_TUNNEL_AUTH] authentication rejected (401)'));

    await expect(openPsbAgentTunnel('psb:session-1', 'cc-mgr')).rejects.toThrow(
      '[PSB_TUNNEL_AUTH]',
    );
    expect(invalidateToken).toHaveBeenCalledWith({ getAuthState, tokens: tokenProvider });
  });

  it('其它失败（会话未就绪 / 网络）不动凭据缓存', async () => {
    openTunnel.mockRejectedValue(
      new Error('[PSB_SESSION_NOT_READY] session or workspace is not ready for a tunnel'),
    );

    await expect(openPsbAgentTunnel('psb:session-1', 'codex-appserver')).rejects.toThrow(
      '[PSB_SESSION_NOT_READY]',
    );
    expect(invalidateToken).not.toHaveBeenCalled();
  });

  it('隧道报出会话终态时失效会话快照（下一条消息立刻重绑）', async () => {
    installPsbSessionStatusStore({
      read: async () => {
        throw new Error('not used in this test');
      },
    });
    const store = getPsbSessionStatusStore();
    expect(store).not.toBeNull();
    const invalidate = vi.spyOn(store!, 'invalidate');
    openTunnel.mockRejectedValue(new Error('[PSB_SESSION_STOPPED] session runtime stopped'));

    await expect(openPsbAgentTunnel('psb:session-9', 'cc-mgr')).rejects.toThrow(
      '[PSB_SESSION_STOPPED]',
    );

    expect(invalidate).toHaveBeenCalledWith('session-9');
    resetPsbSessionStatusStoreForTests();
  });
});
