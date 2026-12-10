import { beforeEach, describe, expect, it, vi } from 'vitest';

const { psbOpen, mcprOpen } = vi.hoisted(() => ({
  psbOpen: vi.fn(async () => ({ psbStream: true })),
  mcprOpen: vi.fn(async () => ({ mcprStream: true })),
}));

vi.mock('../psb-agent-tunnel.js', () => ({ openPsbAgentTunnel: psbOpen }));
vi.mock('../mcpr-tunnel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcpr-tunnel.js')>();
  return {
    ...actual,
    openMcprTunnel: mcprOpen,
  };
});

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';

import { buildPsbTunnelUrl } from '../../remote-workspace/psbTunnel.js';
import { openRemoteTunnel, remoteTunnelExec } from '../remote-tunnel-dispatch.js';

describe('openRemoteTunnel：按 transport 选隧道来源，不回落 SSH', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('`psb:` 走 PSB 隧道（mode 直传），`mcpr:` 走 MCPRouter 隧道（opts 形态）', async () => {
    await expect(openRemoteTunnel('psb:session-1', 'exec')).resolves.toEqual({ psbStream: true });
    expect(psbOpen).toHaveBeenCalledWith('psb:session-1', 'exec');
    expect(mcprOpen).not.toHaveBeenCalled();

    await expect(openRemoteTunnel('mcpr:instance-1', 'codex-appserver')).resolves.toEqual({
      mcprStream: true,
    });
    expect(mcprOpen).toHaveBeenCalledWith('mcpr:instance-1', { mode: 'codex-appserver' });
    expect(psbOpen).toHaveBeenCalledTimes(1);
  });

  it('malformed `psb:` / `mcpr:` stay on their own tunnel (never treated as SSH ids)', async () => {
    await openRemoteTunnel('psb:', 'pi');
    expect(psbOpen).toHaveBeenCalledWith('psb:', 'pi');
    expect(mcprOpen).not.toHaveBeenCalled();

    await openRemoteTunnel('mcpr:', 'pi');
    expect(mcprOpen).toHaveBeenCalledWith('mcpr:', { mode: 'pi' });
  });

  it('fails loud for local / SSH identities instead of opening a tunnel', async () => {
    for (const remoteHostId of ['', 'ssh-host-1'] as const) {
      await expect(openRemoteTunnel(remoteHostId, 'cc-mgr')).rejects.toThrow(
        /\[REMOTE_TUNNEL_INVALID\]/,
      );
    }
    expect(psbOpen).not.toHaveBeenCalled();
    expect(mcprOpen).not.toHaveBeenCalled();
  });

  it('remoteTunnelExec routes psb: to openPsbAgentTunnel(mode=exec) with AbortSignal and rejects SSH', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      remoteTunnelExec('psb:session-1', { cmd: 'bash', args: ['-c', 'pwd'] }, { signal: ac.signal }),
    ).rejects.toThrow(/\[PSB_EXEC_ABORTED\]/);
    expect(psbOpen).not.toHaveBeenCalled();

    const pendingSignal = new AbortController().signal;
    psbOpen.mockRejectedValueOnce(new Error('[PSB_SESSION_NOT_READY] not ready'));
    await expect(
      remoteTunnelExec('psb:session-1', { cmd: 'bash', args: ['-c', 'pwd'] }, { signal: pendingSignal }),
    ).rejects.toThrow('[PSB_SESSION_NOT_READY]');
    expect(psbOpen).toHaveBeenCalledWith('psb:session-1', 'exec', { signal: pendingSignal });
    expect(mcprOpen).not.toHaveBeenCalled();

    await expect(
      remoteTunnelExec('ssh-host-1', { cmd: 'bash', args: ['-c', 'pwd'] }),
    ).rejects.toThrow(/\[REMOTE_TUNNEL_INVALID\]/);
  });
});

describe('buildPsbTunnelUrl：mode 必填、bundleVersion 声明与就绪帧 opt-in', () => {
  const basePath = '/api/cindy/remote/sessions';

  it('cc-mgr 也必须显式写 mode（PSB 侧 mode 必填，缺省值不等于 MCPR 的默认）', () => {
    const url = new URL(buildPsbTunnelUrl('session-1', 'cc-mgr'));

    expect(url.pathname).toBe(`${basePath}/session-1/agent-tunnel`);
    expect(url.protocol).toBe('wss:');
    expect(url.searchParams.get('mode')).toBe('cc-mgr');
    expect(url.searchParams.get('bundleVersion')).toBe(CC_MGR_BUNDLE_VERSION);
    expect([...url.searchParams.keys()].sort()).toEqual(['bundleVersion', 'mode', 'readyFrame']);
    expect(url.hash).toBe('');
  });

  it('codex-appserver 写 mode 且声明 bundle 版本（同一份 cc-mgr 产物）', () => {
    const url = new URL(buildPsbTunnelUrl('session-1', 'codex-appserver'));
    expect(url.searchParams.get('mode')).toBe('codex-appserver');
    expect(url.searchParams.get('bundleVersion')).toBe(CC_MGR_BUNDLE_VERSION);
  });

  it('carries the selected fallback in the PSB tunnel URL', () => {
    const url = new URL(buildPsbTunnelUrl('session-1', 'cc-mgr', '0.0.12'));
    expect(url.searchParams.get('bundleVersion')).toBe('0.0.12');
  });

  it.each(['pi', 'exec'] as const)(
    '%s 不带 bundleVersion（不消费 cc-mgr 产物，声明版本只会让服务端白做物化）',
    (mode) => {
      const url = new URL(buildPsbTunnelUrl('session-1', mode));
      expect(url.searchParams.get('mode')).toBe(mode);
      expect(url.searchParams.has('bundleVersion')).toBe(false);
      expect([...url.searchParams.keys()].sort()).toEqual(['mode', 'readyFrame']);
    },
  );

  it.each(['cc-mgr', 'codex-appserver', 'pi', 'exec'] as const)(
    '%s 都声明 readyFrame=1（PSB 0.1.160+ 就绪帧 opt-in，不写默认不发）',
    (mode) => {
      const url = new URL(buildPsbTunnelUrl('session-1', mode));
      expect(url.searchParams.get('readyFrame')).toBe('1');
      expect(url.searchParams.get('mode')).toBe(mode);
      expect(url.searchParams.has('bundleVersion')).toBe(
        mode === 'cc-mgr' || mode === 'codex-appserver',
      );
    },
  );

  it('协议违约的 session id（含 / \\ % 空白）直接拒绝：不让编码分隔符进路径', () => {
    for (const sessionId of ['sess 1/2', 'sess%2F1', 'sess\\1', 'sess?x=1', ' ']) {
      expect(() => buildPsbTunnelUrl(sessionId, 'pi'), sessionId).toThrow(/PSB path rejected/);
    }
    expect(new URL(buildPsbTunnelUrl('sess-1_2.a', 'pi')).pathname).toBe(
      `${basePath}/sess-1_2.a/agent-tunnel`,
    );
  });
});
