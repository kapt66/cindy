import type { ProviderView } from '@cindy/model-providers';
import { describe, expect, it, vi } from 'vitest';

import {
  evaluateRemoteCodexExecServerSupport,
  hasCapableOnlinePsbCodexExecServerClient,
  type RemoteCodexExecServerSupportPorts,
} from '../remote-codex-exec-server-support.js';
import { createMekaTunnelModelGroupFilter } from '../../model-groups/sshFilter.js';

function createPorts(overrides: Partial<RemoteCodexExecServerSupportPorts> = {}): RemoteCodexExecServerSupportPorts {
  return {
    getPsbSessionTarget: vi.fn(async () => ({
      session: { clientId: 'client-1' },
      workspace: { clientId: 'client-1', clientPlatform: 'linux' },
    })),
    listPsbClients: vi.fn(async () => [
      { id: 'client-1', online: true, platform: 'linux', capabilities: { codexExecServer: true } },
    ]),
    listMcprInstances: vi.fn(async () => [
      { id: 'inst-1', instanceId: 'inst-1', capabilities: { codexExecServer: true } },
    ]),
    ...overrides,
  };
}

describe('remote-codex-exec-server-support (P1-1 & P1-2 fail-closed alignment)', () => {
  it('enforces fail-closed checks on legacy undefined capabilities for PSB and MCPR while allowing transient error fallback on pre-launch', async () => {
    const legacyPsbPorts = createPorts({
      listPsbClients: vi.fn(async () => [
        { id: 'client-1', online: true, platform: 'linux', capabilities: {} },
      ]),
    });
    const preLaunchLegacyPsb = await evaluateRemoteCodexExecServerSupport('psb:sess-1', legacyPsbPorts, {
      fallbackOnTransientError: true,
    });
    expect(preLaunchLegacyPsb.supported).toBe(false);
    if (!preLaunchLegacyPsb.supported) {
      expect(preLaunchLegacyPsb.reason).toContain('[PSB_TUNNEL_MODE_UNSUPPORTED]');
    }

    const legacyMcprPorts = createPorts({
      listMcprInstances: vi.fn(async () => [
        { id: 'inst-1', instanceId: 'inst-1', capabilities: {} },
      ]),
    });
    const preLaunchLegacyMcpr = await evaluateRemoteCodexExecServerSupport('mcpr:inst-1', legacyMcprPorts, {
      fallbackOnTransientError: true,
    });
    expect(preLaunchLegacyMcpr.supported).toBe(false);
    if (!preLaunchLegacyMcpr.supported) {
      expect(preLaunchLegacyMcpr.reason).toContain('[MCPR_TUNNEL_MODE_UNSUPPORTED]');
    }

    const transientErrorPorts = createPorts({
      listPsbClients: vi.fn(async () => { throw new Error('network timeout'); }),
      listMcprInstances: vi.fn(async () => { throw new Error('network timeout'); }),
    });
    await expect(
      evaluateRemoteCodexExecServerSupport('psb:sess-1', transientErrorPorts, { fallbackOnTransientError: true }),
    ).resolves.toEqual({ supported: true });
    await expect(
      evaluateRemoteCodexExecServerSupport('mcpr:inst-1', transientErrorPorts, { fallbackOnTransientError: true }),
    ).resolves.toEqual({ supported: true });

    const modelGroupPsbErr = await evaluateRemoteCodexExecServerSupport('psb:sess-1', transientErrorPorts, {
      fallbackOnTransientError: false,
      requireOnlinePsbClient: true,
    });
    expect(modelGroupPsbErr.supported).toBe(false);

    const modelGroupMcprErr = await evaluateRemoteCodexExecServerSupport('mcpr:inst-1', transientErrorPorts, {
      fallbackOnTransientError: false,
    });
    expect(modelGroupMcprErr.supported).toBe(false);
  });

  it('rejects Windows PSB nodes and offline PSB nodes while allowing Linux nodes with window-management capability', async () => {
    const linuxClientWithWindowManagement = {
      id: 'linux-wm',
      online: true,
      platform: 'linux',
      capabilities: { windows: true, codexExecServer: true },
    };
    const windowsClient = {
      id: 'win',
      online: true,
      platform: 'win32',
      capabilities: { windows: true, codexExecServer: true },
    };

    expect(hasCapableOnlinePsbCodexExecServerClient([])).toBe(false);
    expect(hasCapableOnlinePsbCodexExecServerClient([
      { id: 'old', online: true, platform: 'linux', capabilities: {} },
    ])).toBe(false);
    expect(hasCapableOnlinePsbCodexExecServerClient([windowsClient])).toBe(false);
    expect(hasCapableOnlinePsbCodexExecServerClient([
      { id: 'win-only-platform', online: true, platform: 'win32', capabilities: { codexExecServer: true } },
    ])).toBe(false);
    expect(hasCapableOnlinePsbCodexExecServerClient([
      { id: 'off', online: false, platform: 'linux', capabilities: { codexExecServer: true } },
    ])).toBe(false);
    expect(hasCapableOnlinePsbCodexExecServerClient([
      { id: 'ok', online: true, platform: 'linux', capabilities: { codexExecServer: true } },
    ])).toBe(true);
    expect(hasCapableOnlinePsbCodexExecServerClient([linuxClientWithWindowManagement])).toBe(true);

    const linuxWmPorts = createPorts({
      listPsbClients: vi.fn(async () => [
        { ...linuxClientWithWindowManagement, id: 'client-1' },
      ]),
    });
    await expect(
      evaluateRemoteCodexExecServerSupport('psb:sess-linux-wm', linuxWmPorts, {
        fallbackOnTransientError: false,
        requireOnlinePsbClient: true,
      }),
    ).resolves.toEqual({ supported: true });

    const winWorkspacePorts = createPorts({
      getPsbSessionTarget: vi.fn(async () => ({
        session: { clientId: 'client-win' },
        workspace: { clientId: 'client-win', clientPlatform: 'win32' },
      })),
    });
    const winRes = await evaluateRemoteCodexExecServerSupport('psb:sess-win', winWorkspacePorts, {
      fallbackOnTransientError: false,
      requireOnlinePsbClient: true,
    });
    expect(winRes.supported).toBe(false);
    if (!winRes.supported) {
      expect(winRes.reason).toContain('[PSB_TUNNEL_MODE_UNSUPPORTED]');
    }

    const winClientPorts = createPorts({
      getPsbSessionTarget: vi.fn(async () => ({
        session: { clientId: 'win' },
        workspace: { clientId: 'win', clientPlatform: null },
      })),
      listPsbClients: vi.fn(async () => [windowsClient]),
    });
    const winClientRes = await evaluateRemoteCodexExecServerSupport('psb:sess-win-client', winClientPorts, {
      fallbackOnTransientError: false,
      requireOnlinePsbClient: true,
    });
    expect(winClientRes.supported).toBe(false);
    if (!winClientRes.supported) {
      expect(winClientRes.reason).toContain('[PSB_TUNNEL_MODE_UNSUPPORTED]');
    }

    const offlinePsbPorts = createPorts({
      listPsbClients: vi.fn(async () => [
        { id: 'client-1', online: false, platform: 'linux', capabilities: { codexExecServer: true } },
      ]),
    });
    const offlineRes = await evaluateRemoteCodexExecServerSupport('psb:sess-1', offlinePsbPorts, {
      fallbackOnTransientError: false,
      requireOnlinePsbClient: true,
    });
    expect(offlineRes.supported).toBe(false);
  });

  it('skips remote Codex and keeps Pi in model-group filter when PSB/MCPR node lacks codexExecServer and caches per host', async () => {
    const legacyPsbPorts = createPorts({
      listPsbClients: vi.fn(async () => [
        { id: 'client-1', online: true, platform: 'linux', capabilities: {} },
      ]),
    });
    const supportsRemoteCodexExecServer = vi.fn(async (remoteHostId: string) =>
      (await evaluateRemoteCodexExecServerSupport(remoteHostId, legacyPsbPorts, {
        fallbackOnTransientError: false,
        requireOnlinePsbClient: true,
      })).supported,
    );
    const filterForHost = createMekaTunnelModelGroupFilter({
      codexRouting: () => null,
      hasCodexApiKey: () => false,
      hasGatewayKey: () => false,
      isProviderUpdating: () => false,
      hasMekaLease: () => false,
      readCodexEgress: async () => 'unsupported',
      claudeByok: async () => false,
      piByok: async () => false,
      supportsRemoteCodexExecServer,
    });
    const filter = filterForHost('psb:sess-1');
    const view = { id: 'openai', auth: { method: 'oauth', native: 'codex' } } as unknown as ProviderView;

    await expect(filter({
      providerId: 'openai',
      agentKind: 'codex',
      model: 'gpt-5.4',
      agentDeviceId: 'share:s1',
    }, view)).resolves.toBe(false);
    await expect(filter({
      providerId: 'openai',
      agentKind: 'codex',
      model: 'gpt-5.4-mini',
      agentDeviceId: 'share:s2',
    }, view)).resolves.toBe(false);
    await expect(filter({
      providerId: 'openai',
      agentKind: 'pi',
      model: 'gpt-5.4',
      agentDeviceId: 'share:s1',
    }, view)).resolves.toBe(true);

    expect(supportsRemoteCodexExecServer).toHaveBeenCalledTimes(1);
  });
});
