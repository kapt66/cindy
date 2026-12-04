/**
 * PSB 服务器管理共享契约的解析测试。
 *
 * 测试价值
 * - 生产入口与可观察结果：main 用这些解析器读 PSB 响应与 IPC 入参；渲染层用同一套形状。
 *   解析错误的表现是「面板把坏数据画成半张卡」或「动作带着未知键发到 PSB」。
 * - Bug／规则依据：`docs/dev-rules/psb-remote-session-transport.md` §4（共享契约单一来源、
 *   IPC 边界校验）；PSB `remote-workspace-server.ts` 的强校验口径与
 *   `REMOTE_WORKSPACE_SERVER_UNITY_MODES` / `REMOTE_WORKSPACE_SERVER_UNITY_SOURCES`。
 *   2026-12-04 生产回归：PSB 0.1.169 的 `unity.mode/source` 新字段被旧白名单整份拒绝，
 *   面板因此显示「读取服务器状态失败」。
 * - 现有覆盖缺口：旧用例只有不带 `mode/source` 的旧响应；新字段、非法枚举和 `unity` 未知键
 *   都没有进入断言。
 * - 最小失败输入：`agentPort: '9000'`、动作带矛盾字段、旧 PSB 的 `{status:{...}}` 外壳、
 *   形状不完整的操作记录、`unity.mode: 'cloud'` / `unity.source: 'env'`。
 * - tier：unit（纯函数）。
 * - 实测耗时：单文件 `vitest run` 墙钟约 1.6s（Windows，2026-12-04）。
 */

import { describe, expect, it } from 'vitest';

import {
  readPsbWorkspaceServerAccepted,
  readPsbWorkspaceServerActionInput,
  readPsbWorkspaceServerConfig,
  readPsbWorkspaceServerOperation,
  readPsbWorkspaceServerOperationResult,
  readPsbWorkspaceServerStatus,
} from '../psb-workspace-server';

const STATUS = {
  supported: true,
  state: 'running',
  checkout: {
    projectId: 2,
    name: 'saga2_server',
    relPath: 'saga2_server',
    path: '/data/saga2_project/saga2_server',
    head: 'a1b2c3d',
  },
  config: {
    agentPort: 10000,
    redis: { host: '127.0.0.1', port: 13000, password: null },
    datapath: '/data/saga2_project/saga2_json',
    group: 'online-ws-1',
  },
  build: {
    state: 'succeeded',
    startedAt: 1,
    finishedAt: 2,
    buildTime: '2026-12-03T12:00:00Z',
    head: 'a1b2c3d',
    logTail: ['ok'],
  },
  runtime: {
    startedAt: 3,
    uptimeMs: 4,
    services: [{ name: 'zagent', port: 10000, state: 'running' }],
  },
  unity: {
    projectPath: '/data/saga2_project/saga2_unity',
    configPath: '/data/saga2_project/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
    value: '127.0.0.1:10000',
  },
  reasonZh: null,
} as const;

describe('PSB 服务器管理共享契约', () => {
  it('解析完整的服务器现场，并保留可选的构建/运行信息', () => {
    expect(readPsbWorkspaceServerStatus(STATUS)).toEqual(STATUS);
  });

  it('把「未支持」与「失败原因」绑定：unsupported 必须有原因，supported 不能是 unsupported', () => {
    expect(readPsbWorkspaceServerStatus({
      supported: false,
      state: 'unsupported',
      checkout: null,
      config: null,
      build: null,
      runtime: null,
      unity: null,
      reasonZh: '这个工作区没有 saga2_server 检出',
    })).toMatchObject({ supported: false, state: 'unsupported' });
    expect(readPsbWorkspaceServerStatus({
      supported: false,
      state: 'unsupported',
      checkout: null,
      config: null,
      build: null,
      runtime: null,
      unity: null,
      reasonZh: null,
    })).toBeNull();
    expect(readPsbWorkspaceServerStatus({
      ...STATUS,
      state: 'unsupported',
      reasonZh: 'x',
    })).toBeNull();
  });

  it('拒绝未知键与坏字段：端口必须是整数、配置不能带多余键', () => {
    expect(readPsbWorkspaceServerConfig({ ...STATUS.config, agentPort: '10000' })).toBeNull();
    expect(readPsbWorkspaceServerConfig({ ...STATUS.config, extra: true })).toBeNull();
    expect(readPsbWorkspaceServerConfig({
      ...STATUS.config,
      redis: { host: '127.0.0.1', port: 13000, password: 'x' },
    })).not.toBeNull();
    expect(readPsbWorkspaceServerStatus({ ...STATUS, extra: true })).toBeNull();
    // unity 只多放行 mode/source；其它未登记键仍整份拒绝。
    expect(readPsbWorkspaceServerStatus({
      ...STATUS,
      unity: { ...STATUS.unity, address: '127.0.0.1:10000' },
    })).toBeNull();
    expect(readPsbWorkspaceServerStatus({
      ...STATUS,
      runtime: { ...STATUS.runtime, services: [{ name: 'zagent', port: 0, state: 'running' }] },
    })).toBeNull();
  });

  it('Unity 状态：旧响应无 mode/source 仍接受，且不补出 undefined 键', () => {
    const parsed = readPsbWorkspaceServerStatus(STATUS);
    expect(parsed).not.toBeNull();
    expect(parsed?.unity).toStrictEqual(STATUS.unity);
  });

  it('Unity 状态：接受 mode/source 各自可选的闭集组合', () => {
    for (const fields of [
      { mode: 'local', source: 'playerPrefs' },
      { mode: 'intranet', source: 'config' },
      { mode: 'custom', source: 'default' },
      { mode: 'local' },
      { source: 'default' },
    ] as const) {
      expect(
        readPsbWorkspaceServerStatus({ ...STATUS, unity: { ...STATUS.unity, ...fields } }),
      ).toMatchObject({ unity: { ...STATUS.unity, ...fields } });
    }
  });

  it('Unity 状态：mode/source 只认闭集，null/大小写不符/非字符串都拒绝', () => {
    for (const unity of [
      { ...STATUS.unity, mode: 'cloud' },
      { ...STATUS.unity, mode: 'LOCAL' },
      { ...STATUS.unity, mode: null },
      { ...STATUS.unity, mode: 1 },
      { ...STATUS.unity, source: 'env' },
      { ...STATUS.unity, source: 'playerprefs' },
      { ...STATUS.unity, source: null },
    ]) {
      expect(readPsbWorkspaceServerStatus({ ...STATUS, unity })).toBeNull();
    }
  });

  it('动作入参按动作约束必填/禁止字段，并拒绝未知工作区 id', () => {
    const config = STATUS.config;
    expect(readPsbWorkspaceServerActionInput({ workspaceId: 'ws-1', action: 'build' })).toEqual({
      workspaceId: 'ws-1', action: 'build',
    });
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1', action: 'configure', config,
    })).toEqual({ workspaceId: 'ws-1', action: 'configure', config });
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1', action: 'configure',
    })).toBeNull();
    // 新工作区还没有配置时 group 为空：归一成「不下发」，由 PSB 按工作区派生。
    // 密码空串是「保留现有密码」的显式语义，不能被改写成 null（null = 清空）。
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1',
      action: 'configure',
      config: {
        agentPort: 10000,
        redis: { ...config.redis, password: '' },
        datapath: null,
        group: '',
      },
    })).toEqual({
      workspaceId: 'ws-1',
      action: 'configure',
      config: {
        agentPort: 10000,
        redis: { ...config.redis, password: '' },
        datapath: null,
      },
    });
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1', action: 'build', config,
    })).toBeNull();
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1', action: 'set-unity-address', address: '127.0.0.1:10000',
    })).toEqual({ workspaceId: 'ws-1', action: 'set-unity-address', address: '127.0.0.1:10000' });
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'ws-1', action: 'set-unity-address', address: '0.0.0.0:10000',
    })).toBeNull();
    expect(readPsbWorkspaceServerActionInput({
      workspaceId: 'bad id', action: 'build',
    })).toBeNull();
  });

  it('受理响应只接受安全 operationId；操作记录保留进度与原始 result 供调用方再解析', () => {
    expect(readPsbWorkspaceServerAccepted({ operationId: 'op-1' })).toBe('op-1');
    expect(readPsbWorkspaceServerAccepted({ operationId: 'a'.repeat(64) })).toHaveLength(64);
    expect(readPsbWorkspaceServerAccepted({ operationId: 'a'.repeat(65) })).toBeNull();
    expect(readPsbWorkspaceServerAccepted({ operationId: '../x' })).toBeNull();
    const view = readPsbWorkspaceServerOperation({
      operationId: 'op-1',
      state: 'running',
      progress: { step: 'build', percent: 42, text: '编译中' },
      progressEvents: [{ at: 1, step: 'build', percent: 42, text: '编译中' }],
      result: null,
      errorCode: null,
      errorZh: null,
      payload: 'not-crossing-ipc',
    });
    expect(view).toEqual({
      operationId: 'op-1',
      state: 'running',
      progress: { step: 'build', percent: 42, text: '编译中' },
      progressEvents: [{ at: 1, step: 'build', percent: 42, text: '编译中' }],
      result: null,
      errorCode: null,
      errorZh: null,
    });
    expect(readPsbWorkspaceServerOperation({
      operationId: 'op-1', state: 'weird', progress: null, progressEvents: [], result: null,
    })).toBeNull();
  });

  it('操作记录上限镜像 PSB：step 256、percent 有限小数、errorZh 4096、operationId 64', () => {
    const view = (overrides: Record<string, unknown> = {}) => ({
      operationId: 'op-1', state: 'running',
      progress: { step: 's'.repeat(256), percent: 12.5, text: 'ok' },
      progressEvents: [], result: null, errorCode: null,
      errorZh: 'e'.repeat(4_096), ...overrides,
    });
    expect(readPsbWorkspaceServerOperation(view())).toMatchObject({ progress: { percent: 12.5 } });
    expect(readPsbWorkspaceServerOperation(view({
      progress: { step: 's'.repeat(257), percent: 12.5 },
    }))).toBeNull();
    expect(readPsbWorkspaceServerOperation(view({
      progress: { step: 's', percent: 100.1 },
    }))).toBeNull();
    expect(readPsbWorkspaceServerOperation(view({ errorZh: 'e'.repeat(4_097) }))).toBeNull();
    expect(readPsbWorkspaceServerOperation(view({ operationId: 'a'.repeat(65) }))).toBeNull();
  });

  it('done.result 带完整现场；耗时/失败原因缺省归一成 null', () => {
    expect(readPsbWorkspaceServerOperationResult({
      action: 'build', status: STATUS, resultZh: '构建完成',
    })).toEqual({ action: 'build', status: STATUS, resultZh: '构建完成', errorZh: null });
    expect(readPsbWorkspaceServerOperationResult({
      action: 'read', status: STATUS, resultZh: 'ok', errorZh: '失败',
    })).toEqual({ action: 'read', status: STATUS, resultZh: 'ok', errorZh: '失败' });
    expect(readPsbWorkspaceServerOperationResult({
      action: 'explode', status: STATUS, resultZh: 'x',
    })).toBeNull();
  });
});
