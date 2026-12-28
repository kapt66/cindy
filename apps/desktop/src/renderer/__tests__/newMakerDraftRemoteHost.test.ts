import { beforeEach, describe, expect, it, vi } from 'vitest';

class MemLocalStorage {
  private store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

let memStorage: MemLocalStorage;

beforeEach(() => {
  memStorage = new MemLocalStorage();
  vi.stubGlobal('window', { localStorage: memStorage });
  vi.stubGlobal('localStorage', memStorage);
  vi.resetModules();
});

async function loadModule() {
  return await import('@/state/newMakerDraft');
}

describe('newMakerDraft remote host identity', () => {
  it('preserves remoteHostId across storage reload when workingDir exists', async () => {
    const m1 = await loadModule();
    m1.patchDraft({
      workingDir: '/srv/app',
      remoteHostId: 'mcpr:instance-a',
      remoteProjectName: 'SAGA2服务器',
      remoteInstanceName: 'zhouwenkang/saga2-server',
    });
    expect(m1.getDraft().remoteHostId).toBe('mcpr:instance-a');

    vi.resetModules();
    const m2 = await loadModule();
    expect(m2.getDraft().workingDir).toBe('/srv/app');
    expect(m2.getDraft().remoteHostId).toBe('mcpr:instance-a');
    expect(m2.getDraft().remoteProjectName).toBe('SAGA2服务器');
    expect(m2.getDraft().remoteInstanceName).toBe('zhouwenkang/saga2-server');
  });

  it('does not use a device-link project as a local directory on reload', async () => {
    const draft = await loadModule();
    draft.patchDraft({ workingDir: '/studio/only', deviceLinkDeviceId: 'studio' });
    // reset-modules: simulate an app restart so the draft reloads the remote path and device identity from storage.
    vi.resetModules();
    expect((await loadModule()).getDraft()).toMatchObject({ workingDir: null, deviceLinkDeviceId: null });
  });

  it('clears remoteHostId when switching to a local project or dialogue', async () => {
    const { getDraft, patchDraft } = await loadModule();
    patchDraft({
      workingDir: '/srv/app',
      remoteHostId: 'remote-host-a',
      remoteProjectName: 'A 项目',
      remoteInstanceName: 'a',
    });
    patchDraft({ workingDir: '/local/app' });
    expect(getDraft().workingDir).toBe('/local/app');
    expect(getDraft().remoteHostId).toBeNull();
    expect(getDraft().remoteProjectName).toBeNull();
    expect(getDraft().remoteInstanceName).toBeNull();

    patchDraft({ workingDir: '/srv/app', remoteHostId: 'remote-host-a' });
    patchDraft({ workingDir: null });
    expect(getDraft().workingDir).toBeNull();
    expect(getDraft().remoteHostId).toBeNull();
  });

  it('keeps collab available for remote project drafts (worker inherits remoteHostId)', async () => {
    const { getDraft, patchDraft, patchCollab } = await loadModule();
    patchDraft({ workingDir: '/local/app', collab: { enabled: true, worker: 'codex' } });
    expect(getDraft().collab.enabled).toBe(true);

    patchDraft({ workingDir: '/srv/app', remoteHostId: 'remote-host-a' });
    expect(getDraft().remoteHostId).toBe('remote-host-a');
    expect(getDraft().collab.enabled).toBe(true);

    patchDraft({ collab: { enabled: false, worker: 'codex' } });
    patchCollab({ enabled: true });
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps collab enabled when switching from a project to dialogue', async () => {
    const { getDraft, patchDraft, patchCollab } = await loadModule();
    patchDraft({ workingDir: '/local/app' });
    patchCollab({ enabled: true });

    patchDraft({ workingDir: null });

    expect(getDraft().workingDir).toBeNull();
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps collab on reload for a persisted dialogue draft', async () => {
    memStorage.setItem(
      'xdt:newMakerDraft:v1',
      JSON.stringify({
        vendor: 'cc',
        workingDir: null,
        collab: { enabled: true, worker: 'codex' },
      }),
    );
    vi.resetModules();
    const { getDraft } = await loadModule();
    expect(getDraft().workingDir).toBeNull();
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps collab on reload when a persisted draft is remote', async () => {
    memStorage.setItem(
      'xdt:newMakerDraft:v1',
      JSON.stringify({
        vendor: 'cc',
        workingDir: '/srv/app',
        remoteHostId: 'remote-host-a',
        collab: { enabled: true, worker: 'codex' },
      }),
    );
    vi.resetModules();
    const { getDraft } = await loadModule();
    expect(getDraft().remoteHostId).toBe('remote-host-a');
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps collab on for remote project drafts regardless of vendor', async () => {
    const { getDraft, patchDraft, patchCollab } = await loadModule();
    patchDraft({ vendor: 'codex', workingDir: '/srv/app', remoteHostId: 'remote-host-a' });
    patchCollab({ enabled: true });
    expect(getDraft().remoteHostId).toBe('remote-host-a');
    expect(getDraft().collab.enabled).toBe(true);

    patchDraft({ vendor: 'cc' });
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps collab on reload for a persisted remote codex draft', async () => {
    memStorage.setItem(
      'xdt:newMakerDraft:v1',
      JSON.stringify({
        vendor: 'codex',
        workingDir: '/srv/app',
        remoteHostId: 'remote-host-a',
        collab: { enabled: true, worker: 'codex' },
      }),
    );
    vi.resetModules();
    const { getDraft } = await loadModule();
    expect(getDraft().remoteHostId).toBe('remote-host-a');
    expect(getDraft().collab.enabled).toBe(true);
  });

  it('keeps legacy draft storage without remoteHostId as local', async () => {
    memStorage.setItem(
      'xdt:newMakerDraft:v1',
      JSON.stringify({
        vendor: 'cc',
        workingDir: '/legacy/app',
      }),
    );
    vi.resetModules();
    const { getDraft } = await loadModule();
    expect(getDraft().workingDir).toBe('/legacy/app');
    expect(getDraft().remoteHostId).toBeNull();
  });

  it('classifies agentDevice support accurately across local, MCPR, PSB, SSH, and Device Link', async () => {
    const { draftSupportsAgentDevice } = await loadModule();
    expect(draftSupportsAgentDevice({ deviceLinkDeviceId: null, remoteHostId: null, psbTarget: null })).toBe(true);
    expect(draftSupportsAgentDevice({ deviceLinkDeviceId: null, remoteHostId: 'mcpr:inst-1', psbTarget: null })).toBe(true);
    expect(draftSupportsAgentDevice({ deviceLinkDeviceId: null, remoteHostId: 'psb:sess-1', psbTarget: null })).toBe(true);
    expect(
      draftSupportsAgentDevice({
        deviceLinkDeviceId: null,
        remoteHostId: null,
        psbTarget: {
          workspaceId: 'ws-1',
          workspaceTitle: 'WS 1',
          directoryName: 'ws-1',
          clientId: 'c-1',
          clientName: 'Node 1',
          sessionId: null,
        },
      }),
    ).toBe(true);
    expect(draftSupportsAgentDevice({ deviceLinkDeviceId: null, remoteHostId: 'builder-ssh', psbTarget: null })).toBe(false);
    expect(draftSupportsAgentDevice({ deviceLinkDeviceId: 'dev-1', remoteHostId: null, psbTarget: null })).toBe(false);
  });

  it('preserves MCPR shared agentDeviceId and remoteModelChoice across patchDraft and storage reload', async () => {
    const { getDraft, patchDraft } = await loadModule();
    patchDraft({
      workingDir: '/remote/repo',
      remoteHostId: 'mcpr:inst-1',
      modelGroup: { type: 'route', id: 'grp-sol' },
    });
    patchDraft({
      modelGroup: null,
      agentDeviceId: 'share:s-mcpr-1',
      agentDeviceName: 'Alice',
      remoteModelChoice: {
        deviceId: 'share:s-mcpr-1',
        deviceName: 'Alice',
        vendor: 'pi',
        model: 'gpt-6.2-sol',
        providerId: 'openai-subscription',
        effort: 'high',
        fastMode: false,
        sourcePinned: true,
      },
    });
    expect(getDraft().remoteHostId).toBe('mcpr:inst-1');
    expect(getDraft().modelGroup).toBeNull();
    expect(getDraft().agentDeviceId).toBe('share:s-mcpr-1');
    expect(getDraft().agentDeviceName).toBe('Alice');
    expect(getDraft().remoteModelChoice?.model).toBe('gpt-6.2-sol');

    vi.resetModules();
    const reloaded = await loadModule();
    expect(reloaded.getDraft().remoteHostId).toBe('mcpr:inst-1');
    expect(reloaded.getDraft().agentDeviceId).toBe('share:s-mcpr-1');
    expect(reloaded.getDraft().agentDeviceName).toBe('Alice');
    expect(reloaded.getDraft().remoteModelChoice?.model).toBe('gpt-6.2-sol');
  });

  it('preserves PSB target agentDeviceId and remoteModelChoice across patchDraft and reload while clearing deviceLinkDeviceId', async () => {
    const { getDraft, patchDraft } = await loadModule();
    const psbTarget = {
      workspaceId: 'ws-42',
      workspaceTitle: 'Auto Workspace',
      directoryName: 'ws-42',
      clientId: 'cli-1',
      clientName: 'Linux Runner',
      sessionId: 'sess-42',
    };
    patchDraft({ deviceLinkDeviceId: 'dev-remote', deviceLinkDeviceName: 'Other PC' });
    patchDraft({ psbTarget });
    expect(getDraft().deviceLinkDeviceId).toBeNull();
    expect(getDraft().psbTarget?.workspaceId).toBe('ws-42');
    expect(getDraft().remoteHostId).toBe('psb:sess-42');

    patchDraft({
      agentDeviceId: 'share:s-psb-1',
      agentDeviceName: 'Bob',
      remoteModelChoice: {
        deviceId: 'share:s-psb-1',
        deviceName: 'Bob',
        vendor: 'codex',
        model: 'gpt-6.2-sol',
        providerId: 'openai-subscription',
        effort: 'high',
        fastMode: false,
        sourcePinned: true,
      },
    });
    expect(getDraft().agentDeviceId).toBe('share:s-psb-1');
    expect(getDraft().remoteModelChoice?.deviceId).toBe('share:s-psb-1');

    vi.resetModules();
    const reloaded = await loadModule();
    expect(reloaded.getDraft().psbTarget?.workspaceId).toBe('ws-42');
    expect(reloaded.getDraft().agentDeviceId).toBe('share:s-psb-1');
    expect(reloaded.getDraft().agentDeviceName).toBe('Bob');
    expect(reloaded.getDraft().remoteModelChoice?.deviceId).toBe('share:s-psb-1');
  });

  it('cleanly clears agentDeviceId and remoteModelChoice on MCPR when switching to local model, model group, or plugin engine', async () => {
    const {
      getDraft,
      patchDraft,
      applyAgentDeviceModelChoice,
      patchVendorPrefs,
      applyRemoteDraftModelGroupPreference,
      applyRemoteDraftPluginEnginePreference,
    } = await loadModule();
    patchDraft({ workingDir: '/remote/repo', remoteHostId: 'mcpr:inst-2' });

    expect(
      applyAgentDeviceModelChoice({
        agentDeviceId: 'share:s-1',
        agentDeviceName: 'Alice',
        agent: 'pi',
        providerId: 'openai-subscription',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
      }),
    ).toBe(true);
    expect(getDraft().agentDeviceId).toBe('share:s-1');
    expect(getDraft().remoteModelChoice?.model).toBe('gpt-6.2-sol');

    patchDraft({ agentDeviceId: null, agentDeviceName: null });
    expect(getDraft().agentDeviceId).toBeNull();
    expect(getDraft().remoteModelChoice).toBeUndefined();

    expect(
      applyAgentDeviceModelChoice({
        agentDeviceId: 'share:s-1',
        agentDeviceName: 'Alice',
        agent: 'codex',
        providerId: 'openai-subscription',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
      }),
    ).toBe(true);
    patchVendorPrefs('cc', { model: 'claude-sonnet-4-6', providerId: 'anthropic' }, { selectVendor: true });
    expect(getDraft().agentDeviceId).toBeNull();
    expect(getDraft().remoteModelChoice).toBeUndefined();

    expect(
      applyAgentDeviceModelChoice({
        agentDeviceId: 'share:s-1',
        agentDeviceName: 'Alice',
        agent: 'pi',
        providerId: 'openai-subscription',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
      }),
    ).toBe(true);
    expect(applyRemoteDraftModelGroupPreference({ type: 'route', id: 'grp-1' })).toBe(true);
    expect(getDraft().agentDeviceId).toBeNull();
    expect(getDraft().remoteModelChoice).toBeUndefined();
    expect(getDraft().modelGroup).toEqual({ type: 'route', id: 'grp-1' });

    expect(
      applyAgentDeviceModelChoice({
        agentDeviceId: 'share:s-1',
        agentDeviceName: 'Alice',
        agent: 'pi',
        providerId: 'openai-subscription',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
      }),
    ).toBe(true);
    expect(
      applyRemoteDraftPluginEnginePreference({
        providerId: 'acp-plugin:cindy-antigravity-acp:agy',
        modelId: 'gemini-3-pro',
        deviceId: 'share:s-2',
      }),
    ).toBe(true);
    expect(getDraft().agentDeviceId).toBeNull();
    expect(getDraft().remoteModelChoice).toBeUndefined();
    expect(getDraft().pluginEngine?.providerId).toBe('acp-plugin:cindy-antigravity-acp:agy');
  });

  it('still strips agentDeviceId for pure SSH drafts on patchDraft and storage reload', async () => {
    const { getDraft, patchDraft } = await loadModule();
    patchDraft({
      workingDir: '/srv/app',
      remoteHostId: 'builder-ssh',
      agentDeviceId: 'share:s-1',
      agentDeviceName: 'Alice',
      remoteModelChoice: {
        deviceId: 'share:s-1',
        deviceName: 'Alice',
        vendor: 'pi',
        model: 'gpt-6.2-sol',
        providerId: 'openai-subscription',
        effort: 'high',
        fastMode: false,
        sourcePinned: true,
      },
    });
    expect(getDraft().remoteHostId).toBe('builder-ssh');
    expect(getDraft().agentDeviceId).toBeNull();
    expect(getDraft().agentDeviceName).toBeNull();

    vi.resetModules();
    const reloaded = await loadModule();
    expect(reloaded.getDraft().remoteHostId).toBe('builder-ssh');
    expect(reloaded.getDraft().agentDeviceId).toBeNull();
    expect(reloaded.getDraft().agentDeviceName).toBeNull();
  });

  it('resets omitted-host ACP collab when switching lead to a remote plugin engine device', async () => {
    const { getDraft, patchCollab, patchDraft } = await loadModule();
    patchCollab({
      enabled: true,
      worker: 'acp',
      workerConfig: {
        role: 'worker',
        providerId: 'acp-plugin:cindy-antigravity-acp:agy',
        model: 'gemini-3-pro',
      },
    });
    expect(getDraft().collab.enabled).toBe(true);
    expect(getDraft().collab.worker).toBe('acp');

    patchDraft({
      pluginEngine: {
        providerId: 'acp-plugin:cindy-antigravity-acp:agy',
        modelId: 'gemini-3-pro',
        deviceId: 'dev-remote-1',
      },
    });
    expect(getDraft().collab.enabled).toBe(false);
    expect(getDraft().collab.worker).not.toBe('acp');
  });
});
