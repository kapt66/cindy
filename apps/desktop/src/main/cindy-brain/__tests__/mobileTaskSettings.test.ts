import { describe, expect, it, vi } from 'vitest';
import type { ProviderView } from '@cindy/model-providers';
import { setPluginTaskConfigValidator, type PluginTaskConfig, type PluginTaskConfigValidationContext } from '../pluginTaskPrefsStore.js';
import { MobileTaskSettings } from '../mobileTaskSettings.js';
const provider = {
  id: 'selected',
  source: 'user',
  connected: true,
  agents: ['codex'],
  routing: { codex: { enabled: true } },
  models: { codex: [{ id: 'model', mode: 'chat', efforts: ['medium'], supportsFastMode: true }] },
} as unknown as ProviderView;
const route = {
  agentKind: 'codex' as const,
  providerId: 'selected',
  model: 'model',
  effort: 'medium' as const,
  fastMode: true,
};
function setup(
  validate: (config: PluginTaskConfig, context: PluginTaskConfigValidationContext) => Promise<void> = async () => {},
  pluginEngines: Parameters<typeof MobileTaskSettings['prototype']['read']> extends never ? never : Array<Record<string, unknown>> = [],
) {
  let config: PluginTaskConfig = {
    workingDir: '/private/selected-directory',
    permissionMode: 'plan',
  };
  const write = vi.fn((_id, value: PluginTaskConfig) => (config = value));
  const providers = vi.fn(async () => [provider]);
  const agents = vi.fn(async () => ['codex']);
  const onModelWritten = vi.fn();
  const onWritten = vi.fn();
  const service = new MobileTaskSettings({
    read: () => config,
    write,
    onModelWritten,
    onWritten,
    validate,
    providers,
    agents,
    pluginEngines: () => pluginEngines as never,
  });
  return {
    service,
    write,
    onModelWritten,
    onWritten,
    providers,
    agents,
    change: () => {
      config = { ...config, permissionMode: 'auto' };
    },
    get: () => config,
    seed: (value: PluginTaskConfig) => { config = { ...config, ...value }; },
  };
}
describe('native mobile task preferences', () => {
  it('offers the ordinary three modes and persists an explicit full-access choice', async () => {
    const h = setup(), before = h.service.read('plugin', 'installed-1');
    expect(before.permissionModes).toEqual(['ask', 'auto', 'bypassPermissions']);
    const result = await h.service.update('plugin', 'installed-1',
      { expectedRevision: before.revision, permissionMode: 'bypassPermissions' }, () => {});
    expect(result.config.permissionMode).toBe('bypassPermissions');
    expect(h.onModelWritten).not.toHaveBeenCalled();
    expect(h.onWritten).toHaveBeenCalledExactlyOnceWith('plugin');
    expect(h.write.mock.invocationCallOrder[0]).toBeLessThan(h.onWritten.mock.invocationCallOrder[0]);
    expect(h.get().workingDir).toBe('/private/selected-directory');
  });
  it('never projects the private directory and pins complete validated configuration while preserving it', async () => {
    const h = setup(),
      before = h.service.read('plugin', 'installed-1');
    expect(JSON.stringify(before)).not.toContain('/private');
    expect(before.defaultPermissionMode).toBe('ask');
    const result = await h.service.update(
      'plugin',
      'installed-1',
      { expectedRevision: before.revision, model: route },
      () => {},
    );
    expect(result.config).toEqual({ ...route, permissionMode: 'plan' });
    expect(h.onModelWritten).toHaveBeenCalledExactlyOnceWith('plugin');
    expect(h.write.mock.invocationCallOrder[0]).toBeLessThan(h.onModelWritten.mock.invocationCallOrder[0]);
    expect(h.get().workingDir).toBe('/private/selected-directory');
    const reset = await h.service.update(
      'plugin',
      'installed-1',
      { expectedRevision: result.revision, model: null },
      () => {},
    );
    expect(reset.config).toEqual({ permissionMode: 'plan' });
    expect(h.onModelWritten.mock.calls).toEqual([['plugin'], ['plugin']]);
    expect(h.get().workingDir).toBe('/private/selected-directory');
  });
  it('saves an opaque route with an explicit effort when the provider has not published effort metadata', async () => {
    const h = setup();
    const model = 'm'.repeat(256);
    const providerId = 'p'.repeat(256);
    h.providers.mockResolvedValueOnce([{
      ...provider, id: providerId,
      models: { codex: [{
        ...provider.models.codex![0]!, id: model, efforts: [], effortsUnknown: true,
      }] },
    }]);
    const { revision } = h.service.read('plugin', 'installed-1');
    const selection = { ...route, model, providerId, effort: 'ultra' };
    await expect(h.service.update('plugin', 'installed-1', {
      expectedRevision: revision, model: selection,
    }, () => {})).resolves.toMatchObject({ config: selection });
  });

  it.each(['meka-workspace', '_root__meka-dev-meka-workspace-bd4f8b50'])(
    'passes %s to PSB admission without consulting the local engine or provider list',
    async ghostId => {
      const validate = vi.fn<(config: PluginTaskConfig, context: PluginTaskConfigValidationContext) => Promise<void>>()
        .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('PSB route unavailable'));
      const h = setup(validate);
      const before = h.service.read(ghostId, 'installed-1');
      const model = { ...route, providerId: 'meka', modelGroup: 'review-group' };
      const saved = await h.service.update(ghostId, 'installed-1', {
        expectedRevision: before.revision, model,
      }, () => {});
      expect(validate).toHaveBeenLastCalledWith(expect.objectContaining(model), { ghostId });
      expect(h.agents).not.toHaveBeenCalled();
      expect(h.providers).not.toHaveBeenCalled();
      expect(saved.config).toMatchObject(model);
      await expect(h.service.update(ghostId, 'installed-1', {
        expectedRevision: saved.revision, model: null,
      }, () => {})).rejects.toThrow('PSB route unavailable');
      expect(validate).toHaveBeenLastCalledWith({ workingDir: '/private/selected-directory', permissionMode: 'plan' }, { ghostId });
      expect(h.write).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects competing settings and changed installation before persistence', async () => {
    const h = setup(),
      before = h.service.read('plugin', 'installed-1');
    h.providers.mockImplementationOnce(async () => {
      h.change();
      return [provider];
    });
    await expect(
      h.service.update(
        'plugin',
        'installed-1',
        { expectedRevision: before.revision, model: route },
        () => {},
      ),
    ).rejects.toThrow('PLUGIN_SETTINGS_CHANGED');
    await expect(
      h.service.update(
        'plugin',
        'installed-2',
        { expectedRevision: before.revision, model: route },
        () => {},
      ),
    ).rejects.toThrow('PLUGIN_SETTINGS_CHANGED');
    expect(h.write).not.toHaveBeenCalled();
  });
  it('rejects disconnected routes, invalid tuning and stale authority; never silently chooses a substitute', async () => {
    const h = setup(),
      before = h.service.read('plugin', 'installed-1');
    h.providers.mockResolvedValueOnce([{ ...provider, connected: false }]);
    await expect(
      h.service.update(
        'plugin',
        'installed-1',
        { expectedRevision: before.revision, model: route },
        () => {},
      ),
    ).rejects.toThrow('PLUGIN_MODEL_UNAVAILABLE');
    await expect(
      h.service.update(
        'plugin',
        'installed-1',
        { expectedRevision: before.revision, model: { ...route, effort: 'high' } },
        () => {},
      ),
    ).rejects.toThrow('PLUGIN_MODEL_UNAVAILABLE');
    let current = true;
    h.providers.mockImplementationOnce(async () => {
      current = false;
      return [provider];
    });
    await expect(
      h.service.update(
        'plugin',
        'installed-1',
        { expectedRevision: before.revision, model: route },
        () => {
          if (!current) throw new Error('OWNER_CHANGED');
        },
      ),
    ).rejects.toThrow('OWNER_CHANGED');
    expect(h.write).not.toHaveBeenCalled();
  });
  it('saves a remote run location without the Host catalog and clears it for a Host model', async () => {
    const validate = vi.fn(async (_config: PluginTaskConfig) => {});
    const h = setup(validate),
      before = h.service.read('plugin', 'installed-1');
    expect(before.remoteRoutes).toBe(true);
    const remote = { ...route, providerId: 'only-on-share', agentDeviceId: 'share:abc' };
    const saved = await h.service.update(
      'plugin', 'installed-1', { expectedRevision: before.revision, model: remote }, () => {});
    expect(h.providers).not.toHaveBeenCalled();
    expect(validate).toHaveBeenLastCalledWith(expect.objectContaining({ agentDeviceId: 'share:abc' }), { ghostId: 'plugin' });
    expect(saved.config).toEqual({ ...remote, permissionMode: 'plan' });
    const local = await h.service.update(
      'plugin', 'installed-1', { expectedRevision: saved.revision, model: route }, () => {});
    expect(local.config).toEqual({ ...route, permissionMode: 'plan' });
    await expect(h.service.update('plugin', 'installed-1',
      { expectedRevision: local.revision, model: { ...route, agentDeviceId: 'local' } }, () => {}))
      .rejects.toThrow('PLUGIN_SETTINGS_INVALID');
    const restored = await h.service.update('plugin', 'installed-1',
      { expectedRevision: local.revision, model: remote }, () => {});
    const reset = await h.service.update('plugin', 'installed-1',
      { expectedRevision: restored.revision, model: null }, () => {});
    expect(reset.config).toEqual({ permissionMode: 'plan' });
  });
  it('preserves the remote source in legacy model echoes and accepts an explicit same-named Host choice', async () => {
    const h = setup(), remote = { ...route, agentDeviceId: 'share:abc' };
    const saved = await h.service.update('plugin', 'installed-1',
      { expectedRevision: h.service.read('plugin', 'installed-1').revision, model: remote }, () => {});
    const permission = await h.service.update('plugin', 'installed-1',
      { expectedRevision: saved.revision, model: route, permissionMode: 'auto' }, () => {});
    expect(permission.config).toEqual({ ...remote, permissionMode: 'auto' });
    const tuned = await h.service.update('plugin', 'installed-1',
      { expectedRevision: permission.revision, model: { ...route, effort: 'high', fastMode: false } }, () => {});
    expect(tuned.config).toEqual({ ...remote, effort: 'high', fastMode: false, permissionMode: 'auto' });
    expect(h.providers).not.toHaveBeenCalled();
    const local = await h.service.update('plugin', 'installed-1',
      { expectedRevision: tuned.revision, model: { ...route, agentDeviceId: null } }, () => {});
    expect(local.config).toEqual({ ...route, agentDeviceId: null, permissionMode: 'auto' });
  });

  it('projects an old self-device choice and validates an explicit self-device choice with the local catalog', async () => {
    setPluginTaskConfigValidator(async () => {}, () => 'host-device');
    try {
      const validate = vi.fn(async (_config: PluginTaskConfig) => {});
      const h = setup(validate);
      const savedOnSelf = { ...route, agentDeviceId: 'host-device' };
      h.seed(savedOnSelf);
      const before = h.service.read('plugin', 'installed-1');
      expect(before.config).toEqual({ ...route, agentDeviceId: null, permissionMode: 'plan' });
      const local = await h.service.update('plugin', 'installed-1',
        { expectedRevision: before.revision, model: savedOnSelf, permissionMode: 'auto' }, () => {});
      expect(h.providers).toHaveBeenCalledOnce();
      expect(validate).toHaveBeenLastCalledWith(expect.objectContaining({ agentDeviceId: null }), { ghostId: 'plugin' });
      expect(h.get()).toMatchObject({ agentDeviceId: null, workingDir: '/private/selected-directory' });

      const remote = await h.service.update('plugin', 'installed-1',
        { expectedRevision: local.revision, model: { ...route, agentDeviceId: 'other-device' } }, () => {});
      expect(h.providers).toHaveBeenCalledOnce();
      expect(remote.config.agentDeviceId).toBe('other-device');
      expect(h.get().agentDeviceId).toBe('other-device');
    } finally {
      setPluginTaskConfigValidator(async () => {});
    }
  });

  it('saves validated plugin-engine (acp) routes and rejects invalid fastMode or provider prefix', async () => {
    const validate = vi.fn(async () => {});
    const h = setup(validate, [{
      key: 'antigravity:agy',
      providerId: 'acp-plugin:antigravity:agy',
      ghostId: 'antigravity',
      harnessId: 'agy',
      name: 'Antigravity',
      availability: { state: 'available' },
      models: [{ id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: ['high'] }],
      permissionModes: [],
      defaultPermissionMode: 'ask',
    }]);
    const before = h.service.read('plugin', 'installed-1');
    const acp = {
      agentKind: 'acp',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
      effort: 'high',
      fastMode: false,
    };
    const saved = await h.service.update('plugin', 'installed-1',
      { expectedRevision: before.revision, model: acp }, () => {});
    expect(saved.config).toEqual({ ...acp, permissionMode: 'plan' });
    const grouped = await h.service.update('plugin', 'installed-1',
      { expectedRevision: saved.revision, model: { ...acp, modelGroup: 'dashen' } }, () => {});
    expect(grouped.config).toEqual({ ...acp, modelGroup: 'dashen', permissionMode: 'plan' });
    await expect(h.service.update('plugin', 'installed-1',
      { expectedRevision: grouped.revision, model: { ...acp, fastMode: true } }, () => {}))
      .rejects.toThrow('PLUGIN_SETTINGS_INVALID');
    await expect(h.service.update('plugin', 'installed-1',
      { expectedRevision: grouped.revision, model: { ...acp, providerId: 'openai' } }, () => {}))
      .rejects.toThrow('PLUGIN_SETTINGS_INVALID');
    await expect(h.service.update('plugin', 'installed-1',
      { expectedRevision: grouped.revision, model: { ...acp, model: 'missing-model' } }, () => {}))
      .rejects.toThrow('PLUGIN_MODEL_UNAVAILABLE');
  });
});
