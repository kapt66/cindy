import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const owner = vi.hoisted(() => ({ root: '' }));
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (...parts: string[]) => path.join(owner.root, ...parts),
  activeOwnerScopeKey: () => owner.root,
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ info: () => {}, warn: () => {}, error: () => {} }) },
}));

const {
  __testing,
  getHostPluginErrandStore,
  inspectGhostErrandPrefs,
  onMekaAutoReviewModelChanged,
  readAllPluginTaskConfigs,
  readAllPluginTaskConfigsStrict,
  readPluginTaskConfig,
  setPluginTaskConfigValidator,
  validatePluginTaskConfig,
  writePluginTaskConfig,
} = await import('../pluginTaskPrefsStore.js');

const localRoute = { agentKind: 'codex', providerId: 'openai', model: 'selected', agentDeviceId: 'host-device' } as const;

describe('normalizeConfig(单插件配置清洗)', () => {
  it('合法字段保留,非法值逐字段丢弃(= 回到跟随默认)', () => {
    expect(
      __testing.normalizeConfig({
        agentKind: 'codex',
        model: 'gpt-x',
        effort: 'high',
        fastMode: true,
        providerId: 'openai',
        permissionMode: 'acceptEdits',
        workingDir: '/proj/demo',
      }),
    ).toEqual({
      agentKind: 'codex',
      model: 'gpt-x',
      effort: 'high',
      fastMode: true,
      providerId: 'openai',
      permissionMode: 'acceptEdits',
      workingDir: '/proj/demo',
    });
    expect(
      __testing.normalizeConfig({
        agentKind: 'claude',
        model: '',
        effort: 'unknown',
        fastMode: 'yes',
        permissionMode: 'unknown',
        workingDir: 42,
      }),
    ).toEqual({});
  });

  it('保留用户选择的完全访问与旧权限配置，不自动改变权限', () => {
    expect(__testing.normalizeConfig({ permissionMode: 'plan' })).toEqual({
      permissionMode: 'plan',
    });
    expect(__testing.normalizeConfig({ permissionMode: 'auto' })).toEqual({
      permissionMode: 'auto',
    });
    expect(__testing.normalizeConfig({ permissionMode: 'bypassPermissions' })).toEqual({ permissionMode: 'bypassPermissions' });
    expect(__testing.normalizeConfig({ permissionMode: 'ask' })).toEqual({ permissionMode: 'ask' });
  });

  it('Pi 与插件引擎 acp 是合法的代办 agent，且 acp 只接受 acp-plugin: 来源与 fastMode=false', () => {
    expect(__testing.normalizeConfig({ agentKind: 'pi' })).toEqual({ agentKind: 'pi' });
    expect(__testing.normalizeConfig({
      agentKind: 'acp',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
      effort: 'high',
      fastMode: false,
    })).toEqual({
      agentKind: 'acp',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
      effort: 'high',
      fastMode: false,
    });
    expect(__testing.normalizeConfig({
      agentKind: 'acp',
      providerId: 'openai',
      model: 'gemini-4-neon',
      fastMode: true,
    })).toEqual({
      agentKind: 'acp',
      model: 'gemini-4-neon',
    });
  });

  it('normalizes cleared location and group without rejecting the save', async () => {
    const config = { agentDeviceId: null, modelGroup: 'saved-group', permissionMode: 'ask' };
    expect(__testing.normalizeConfig(config)).toEqual({ permissionMode: 'ask' });
    await expect(validatePluginTaskConfig(config)).resolves.toBeUndefined();
    await expect(validatePluginTaskConfig({ agentDeviceId: 'workstation' })).rejects.toThrow('agentDeviceId');
    await expect(validatePluginTaskConfig({ modelGroup: [] })).rejects.toThrow('modelGroup');
  });

  it('preserves opaque IDs up to the same length for models and providers', () => {
    const prefix = 'acp-plugin:example:runner@';
    const providerId = prefix + 'p'.repeat(256 - prefix.length);
    const model = 'm'.repeat(256);
    expect(__testing.normalizeConfig({ agentKind: 'acp', providerId, model, effort: 'ultra' }))
      .toEqual({ agentKind: 'acp', providerId, model, effort: 'ultra' });
    expect(__testing.normalizeConfig({ providerId: providerId + 'x', model: model + 'x' })).toEqual({});
  });

  it('插件引擎(acp)兜底与智能路由 modelGroup 一同保留', () => {
    expect(__testing.normalizeConfig({
      agentKind: 'acp',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
      effort: 'high',
      fastMode: false,
      modelGroup: 'dashen',
    })).toEqual({
      agentKind: 'acp',
      providerId: 'acp-plugin:antigravity:agy',
      model: 'gemini-4-neon',
      effort: 'high',
      fastMode: false,
      modelGroup: 'dashen',
    });
  });

  it('运行位置只随完整模型组合保留', () => {
    const choice = { agentKind: 'codex', providerId: 'anthropic', model: 'm' } as const;
    expect(__testing.normalizeConfig({ ...choice, agentDeviceId: 'share:abc' }))
      .toEqual({ ...choice, agentDeviceId: 'share:abc' });
    expect(__testing.normalizeConfig({ ...choice, agentDeviceId: null }))
      .toEqual({ ...choice, agentDeviceId: null });
    expect(__testing.normalizeConfig({ model: 'm', agentDeviceId: 'device-1' })).toEqual({ model: 'm' });
    expect(__testing.normalizeConfig({ ...choice, agentDeviceId: 'local' })).toEqual(choice);
  });

  it('非对象入参 → 空配置', () => {
    expect(__testing.normalizeConfig(null)).toEqual({});
    expect(__testing.normalizeConfig('x')).toEqual({});
  });
});

describe('normalize(整文件清洗)', () => {
  it('errand 与 sessions 两区各自清洗;空配置条目剔除', () => {
    expect(
      __testing.normalize({
        errand: {
          helper: { agentKind: 'cc' },
          junk: { agentKind: 'nope' },
          broken: 'not-an-object',
        },
        sessions: { helper: 'sess-1', bad: 42, empty: '' },
      }),
    ).toEqual({
      errand: { helper: { agentKind: 'cc' } },
      sessions: { helper: 'sess-1' },
    });
  });

  it('带钥匙的 sessions 条目(ghostId#key)原样保留', () => {
    expect(
      __testing.normalize({
        errand: {},
        sessions: { helper: 'sess-1', 'helper#pr-123': 'sess-2' },
      }),
    ).toEqual({
      errand: {},
      sessions: { helper: 'sess-1', 'helper#pr-123': 'sess-2' },
    });
  });

  it('非对象/缺区 → 全空', () => {
    expect(__testing.normalize(null)).toEqual({ errand: {}, sessions: {} });
    expect(__testing.normalize({})).toEqual({ errand: {}, sessions: {} });
  });
});

describe('sessionMapKey(会话映射键)', () => {
  it('缺省 = ghostId 本身;带钥匙 = ghostId#key(两侧字符集都不含 #,无歧义)', () => {
    expect(__testing.sessionMapKey('helper')).toBe('helper');
    expect(__testing.sessionMapKey('helper', undefined)).toBe('helper');
    expect(__testing.sessionMapKey('helper', 'pr-123')).toBe('helper#pr-123');
  });
});


describe('validating user task preferences before saving', () => {
  it('rejects unavailable explicit routes and malformed authority instead of silently saving defaults', async () => {
    const validate = vi.fn(async () => { throw new Error('供应商未连接，请修复连接'); });
    setPluginTaskConfigValidator(validate);
    await expect(validatePluginTaskConfig({ agentKind: 'codex', model: 'selected', providerId: 'removed' }))
      .rejects.toThrow('修复连接');
    await expect(validatePluginTaskConfig({ permissionMode: 'unknown' })).rejects.toThrow('permissionMode');
    expect(validate).toHaveBeenCalledOnce();
  });
  it('lets the user clear a broken model without losing independent permissions or directory', async () => {
    const validate = vi.fn(async () => { throw new Error('model unavailable'); });
    setPluginTaskConfigValidator(validate);
    await expect(validatePluginTaskConfig({ permissionMode: 'bypassPermissions', workingDir: '/user-selected' })).resolves.toBeUndefined();
    await expect(validatePluginTaskConfig(null)).resolves.toBeUndefined();
    expect(validate).not.toHaveBeenCalled();
  });
  it('passes both routes as local and forwards the logical plugin ID separately', async () => {
    const validate = vi.fn(async () => {});
    setPluginTaskConfigValidator(validate, () => 'host-device');
    try {
      const context = { ghostId: 'helper' };
      const previous = { ...localRoute, model: 'previous' };
      await validatePluginTaskConfig(localRoute, previous, context);
      expect(validate).toHaveBeenCalledWith(
        { ...localRoute, agentDeviceId: null },
        { ...previous, agentDeviceId: null },
        context,
      );
    } finally {
      setPluginTaskConfigValidator(async () => {});
    }
  });

  it.each(['meka-workspace', 'meka-dev-meka-workspace-bd4f8b50', '_root__meka-dev-meka-workspace-bd4f8b50'])(
    'validates a model group but allows resetting to the auxiliary model for %s',
    async ghostId => {
      const validate = vi.fn(async () => {});
      setPluginTaskConfigValidator(validate);
      await validatePluginTaskConfig({ modelGroup: 'review-group' }, undefined, { ghostId });
      expect(validate).toHaveBeenCalledExactlyOnceWith({ modelGroup: 'review-group' }, undefined, { ghostId });
      validate.mockRejectedValue(new Error('auxiliary model unavailable'));
      const previous = { modelGroup: 'review-group' };
      await expect(validatePluginTaskConfig(null, previous, { ghostId })).resolves.toBeUndefined();
      await expect(validatePluginTaskConfig({ agentDeviceId: null }, previous, { ghostId })).resolves.toBeUndefined();
      expect(validate).toHaveBeenCalledOnce();
    },
  );
});

describe('self-device plugin task preferences', () => {
  beforeEach(() => {
    owner.root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-plugin-task-prefs-'));
    setPluginTaskConfigValidator(async () => {}, () => 'host-device');
  });

  afterEach(() => {
    setPluginTaskConfigValidator(async () => {});
    __testing.resetLegacyPinMigration();
    fs.rmSync(owner.root, { recursive: true, force: true });
  });

  it('writes local choices as null and keeps other device IDs', () => {
    const local = { ...localRoute, agentDeviceId: null };
    const remote = { ...localRoute, agentDeviceId: 'other-device' };
    expect(writePluginTaskConfig('local-plugin', localRoute)).toEqual(local);
    expect(writePluginTaskConfig('remote-plugin', remote)).toEqual(remote);
    const saved = JSON.parse(fs.readFileSync(path.join(owner.root, 'ghost-errand-prefs.json'), 'utf8'));
    expect(saved.errand).toEqual({ 'local-plugin': local, 'remote-plugin': remote });
  });

  it('projects an existing dev Meka model into the canonical preference and clears its old selection on reset', () => {
    const devId = 'meka-dev-meka-workspace-bd4f8b50';
    const canonicalId = 'meka-workspace';
    const file = path.join(owner.root, 'ghost-errand-prefs.json');
    fs.writeFileSync(file, JSON.stringify({ errand: { [devId]: { ...localRoute, effort: 'high', workingDir: '/repo' } } }));
    expect(readPluginTaskConfig(canonicalId, { allowMigrate: false })).toMatchObject({ model: 'selected', effort: 'high' });
    const onChange = vi.fn();
    const off = onMekaAutoReviewModelChanged(onChange);
    try {
      const selected = { agentKind: 'acp', providerId: 'acp-plugin:example:acp', model: 'gemini-4-neon', effort: 'high', agentDeviceId: 'peer' };
      writePluginTaskConfig(canonicalId, selected);
      expect(readPluginTaskConfig(devId)).toMatchObject(selected);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).errand).toEqual({
        [devId]: { workingDir: '/repo' }, [canonicalId]: selected,
      });
      writePluginTaskConfig(devId, {});
      expect(readPluginTaskConfig(canonicalId)).toEqual({});
      expect(readPluginTaskConfig(devId)).toEqual({});
      expect(onChange).toHaveBeenCalledTimes(2);
    } finally {
      off();
    }
  });

  it('persists a Meka model group without a stale model snapshot', () => {
    const devId = '_root__meka-dev-meka-workspace-bd4f8b50';
    expect(writePluginTaskConfig(devId, { modelGroup: 'review-group' })).toEqual({ modelGroup: 'review-group' });
    expect(readPluginTaskConfig('meka-workspace', { allowMigrate: false })).toEqual({ modelGroup: 'review-group' });
    expect(readPluginTaskConfig(devId)).toEqual({ modelGroup: 'review-group' });
  });

  it('projects a cached legacy device ID as local as soon as the identity is available', () => {
    let selfDeviceId: string | null = null;
    setPluginTaskConfigValidator(async () => {}, () => selfDeviceId);
    const file = path.join(owner.root, 'ghost-errand-prefs.json');
    const config = { ...localRoute, permissionMode: 'auto', workingDir: '/project' };
    const remote = { ...config, agentDeviceId: 'other-device' };
    const errand = { helper: config, remote };
    const sessions = { 'helper#key': 'session-1' };
    const original = JSON.stringify({ errand, sessions, futureKey: true });
    fs.writeFileSync(file, original);

    expect(readPluginTaskConfig('helper', { allowMigrate: false })).toEqual(config);
    selfDeviceId = 'host-device';
    const local = { ...config, agentDeviceId: null };
    expect(readPluginTaskConfig('helper', { allowMigrate: false })).toEqual(local);
    expect(readAllPluginTaskConfigs({ allowMigrate: false })).toEqual({ helper: local, remote });
    expect(readAllPluginTaskConfigsStrict()).toEqual({ helper: local, remote });
    expect(inspectGhostErrandPrefs(owner.root)).toMatchObject({ value: { errand: { helper: local, remote } } });
    expect(fs.readFileSync(file, 'utf8')).toBe(original);

    writePluginTaskConfig('new', { permissionMode: 'plan' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
      errand: { helper: local, remote, new: { permissionMode: 'plan' } }, sessions, futureKey: true,
    });
  });

  it('also normalizes model locations in atomic preference updates', async () => {
    const config = { ...localRoute, futureField: 'keep' };
    await getHostPluginErrandStore().commitAtomic({ set: { errand: { helper: config } } });
    const saved = JSON.parse(fs.readFileSync(path.join(owner.root, 'ghost-errand-prefs.json'), 'utf8'));
    expect(saved.errand.helper).toEqual({ ...config, agentDeviceId: null });
  });
});
