import { describe, expect, it } from 'vitest';

import { isIpcErrorCode, type IpcErrorCode } from '../ipc-errors';
import {
  psbAdminStreamStatusFromPsb,
  readPsbAdminStreamStatus,
} from '../psb-workspace-admin';
import {
  PSB_CINDY_ROUTES,
  PSB_FAILURE_DESCRIPTORS,
  PSB_IPC_FAILURE_MESSAGE_KEYS,
  PSB_STREAM_CURSOR_MAX_NAME_LENGTH,
  PSB_TEXT_LIMITS,
  parsePsbRemoteSession,
  parsePsbRemoteWorkspace,
  parsePsbSessionStreamStatus,
  psbBannerMessageKeyForIpcCode,
  psbFailureDescriptorForIpcCode,
  psbFailureDescriptorForPsbCode,
  psbFailureMessageKeyForIpcCode,
  psbFailureMessageKeyForPsbCode,
  psbIpcCodeForFailure,
  psbNoRunningSessionIpcCode,
  psbNoRunningSessionMessageKey,
  psbStreamAccessFailureCopyForIpcCode,
  psbStreamCursorKeyword,
  psbWorkspaceHealth,
  psbWorkspaceWritable,
  parsePsbWorkspaceAccessStartResult,
  parsePsbWorkspaceUnityPlaymodeView,
  readPsbGuardFailurePromotion,
  readPsbWorkspaceAccessState,
  resolvePsbFailureCode,
  type PsbDescribedIpcCode,
  type PsbFailureDescriptor,
} from '../psb-remote-workspace';

const READY_WORKSPACE = {
  id: 'ws-1',
  title: 'SAGA2 设计',
  clientId: 'client-1',
  clientName: '设计机-01',
  clientOnline: true,
  clientPlatform: 'linux',
  state: 'ready',
  templateKey: 'saga2',
  templateTitle: 'SAGA2',
  directoryName: 'saga2-2',
  clientPath: '/srv/ws/saga2-2',
  occupancy: { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null },
  usable: true,
  unusableReason: null,
  sessionCount: 0,
  webUrl: 'https://psb.example/workspaces/ws-1',
  sessionsWebUrl: 'https://psb.example/workspaces/ws-1/sessions',
} as const;

describe('Unity PlayMode 视图', () => {
  const view = {
    workspaceId: 'ws-1', operationId: 'op-1', action: 'start', state: 'started',
    isPlaying: true, projectPath: 'D:\\saga2\\saga2_unity', reasonZh: '已进入 PlayMode。',
    durationMs: 1200, changed: true, reportedAt: 1_795_000_000_000,
  };

  it('严格解析已知状态；未知 state / 坏形状返回 null（不伪造 success）', () => {
    expect(parsePsbWorkspaceUnityPlaymodeView(view)).toMatchObject({
      action: 'start', state: 'started', isPlaying: true, changed: true,
    });
    expect(parsePsbWorkspaceUnityPlaymodeView({ ...view, state: 'future-state' })).toBeNull();
    expect(parsePsbWorkspaceUnityPlaymodeView({ ...view, isPlaying: 'yes' })).toBeNull();
    expect(parsePsbWorkspaceUnityPlaymodeView({ ...view, action: 'publish' })).toBeNull();
  });
});

describe('工作区备注', () => {
  it('旧 PSB 缺 note 解析成空串；有 note 按 30 code point 截断，不把整行判坏', () => {
    expect(parsePsbRemoteWorkspace(READY_WORKSPACE)?.note).toBe('');
    expect(parsePsbRemoteWorkspace({ ...READY_WORKSPACE, note: ' 交接给夜班 ' })?.note).toBe(' 交接给夜班 ');
    expect(parsePsbRemoteWorkspace({ ...READY_WORKSPACE, note: '😀'.repeat(31) })?.note)
      .toBe('😀'.repeat(30));
  });
});

describe('未知 PSB 枚举不落可写默认', () => {
  it('未知 agentKind / status 解析成 null（不回落 claude-code / failed）', () => {
    const session = parsePsbRemoteSession({
      id: 's1',
      workspaceId: 'w1',
      agentKind: 'future-agent',
      status: 'paused',
    });
    expect(session?.agentKind).toBeNull();
    expect(session?.status).toBeNull();
  });

  it('未知工作区状态解析成 null，界面不把它伪装成 failed', () => {
    const workspace = parsePsbRemoteWorkspace({ ...READY_WORKSPACE, state: 'hibernating' });
    expect(workspace?.state).toBeNull();
    const health = psbWorkspaceHealth(workspace!);
    expect(health.canStartSession).toBe(false);
    expect(health.badgeKey).not.toBe('remoteWorkspace.badge.failed');
  });
});

describe('PSB 字符串字段的长度上限', () => {
  it('展示字段超限截断（不让畸形载荷撑爆 IPC / 落盘）', () => {
    const workspace = parsePsbRemoteWorkspace({
      ...READY_WORKSPACE,
      title: 'x'.repeat(PSB_TEXT_LIMITS.name + 10),
      webUrl: 'https://psb.example/' + 'y'.repeat(PSB_TEXT_LIMITS.url + 10),
    });
    expect(workspace?.title).toHaveLength(PSB_TEXT_LIMITS.name);
    expect(workspace?.webUrl).toHaveLength(PSB_TEXT_LIMITS.url);
  });

  it('标识字段超限整行丢弃（截断会让两个对象撞成同一身份）', () => {
    expect(
      parsePsbRemoteWorkspace({ ...READY_WORKSPACE, id: 'z'.repeat(PSB_TEXT_LIMITS.identity + 1) }),
    ).toBeNull();
    expect(
      parsePsbRemoteSession({
        id: 's1',
        workspaceId: 'w'.repeat(PSB_TEXT_LIMITS.identity + 1),
      }),
    ).toBeNull();
  });
});

describe('串流状态只认 PSB 契约字段名（capability / encoder / lastErrorZh）', () => {
  it('PSB 现行字段被读出', () => {
    const status = parsePsbSessionStreamStatus({
      capability: true,
      active: true,
      encoder: 'h264',
      lastErrorZh: '采集未启动',
    });
    expect(status).toMatchObject({ capability: true, encoder: 'h264', lastErrorZh: '采集未启动' });
  });

  it('早期草稿拼写不再被读取（capable / codec / lastError）', () => {
    const status = parsePsbSessionStreamStatus({
      capable: true,
      codec: 'h264',
      lastError: '草稿拼写',
    });
    expect(status.capability).toBe(false);
    expect(status.encoder).toBeNull();
    expect(status.lastErrorZh).toBeNull();
  });
});

describe('失败单表：PSB 码 / 通知码 / IPC 码 / 文案键 / 状态只在一处手写', () => {
  it('单表的每个 IPC 码都是合法的 IpcErrorCode（跨 IPC 能被渲染层认出）', () => {
    for (const ipcCode of Object.keys(PSB_FAILURE_DESCRIPTORS)) {
      expect(isIpcErrorCode(ipcCode), `${ipcCode} 未登记在 ipc-errors 单表`).toBe(true);
    }
  });

  it('PSB 码 → 文案键与 IPC 码 → 文案键一致（按钮失败与错误横幅同一句话）', () => {
    for (const descriptor of Object.values(PSB_FAILURE_DESCRIPTORS)) {
      if (descriptor.noticeCode === null) continue;
      expect(psbFailureMessageKeyForPsbCode(descriptor.psbCode)).toBe(descriptor.messageKey);
      expect(psbFailureMessageKeyForIpcCode(descriptor.noticeCode)).toBeNull();
    }
    const dirty = PSB_FAILURE_DESCRIPTORS.PSB_WORKSPACE_VCS_DIRTY;
    const dirtyFailure = {
      code: dirty.psbCode,
      messageKey: dirty.messageKey,
      message: 'PSB 原话',
    };
    expect(psbFailureDescriptorForIpcCode('PSB_WORKSPACE_VCS_DIRTY')?.messageKey).toBe(
      dirty.messageKey,
    );
    expect(psbBannerMessageKeyForIpcCode('PSB_WORKSPACE_VCS_DIRTY')).toBe(
      psbFailureMessageKeyForIpcCode('PSB_WORKSPACE_VCS_DIRTY'),
    );
    expect(psbFailureMessageKeyForIpcCode('PSB_WORKSPACE_VCS_DIRTY')).toBe(
      dirtyFailure.messageKey,
    );
  });

  it('串流访问三档由单表派生：state → IPC 码 → 文案键 → 是否重试', () => {
    expect(psbNoRunningSessionIpcCode('none')).toBe('PSB_STREAM_NO_RUNNING_SESSION');
    expect(psbNoRunningSessionIpcCode('starting')).toBe('PSB_STREAM_ACCESS_STARTING');
    expect(psbNoRunningSessionIpcCode('stopping')).toBe('PSB_STREAM_ACCESS_STOPPING');
    expect(psbNoRunningSessionIpcCode('running')).toBe('PSB_STREAM_NO_RUNNING_SESSION');
    expect(psbNoRunningSessionIpcCode(null)).toBe('PSB_STREAM_NO_RUNNING_SESSION');

    expect(psbNoRunningSessionMessageKey('starting')).toBe(
      'remoteWorkspace.admin.streamAccessStarting',
    );
    expect(psbStreamAccessFailureCopyForIpcCode('PSB_STREAM_ACCESS_STARTING')).toMatchObject({
      state: 'starting',
      retryOnce: true,
      offerOpenWeb: false,
    });
    expect(psbStreamAccessFailureCopyForIpcCode('PSB_STREAM_NO_RUNNING_SESSION')).toMatchObject({
      state: 'none',
      retryOnce: false,
      offerOpenWeb: true,
    });
    expect(psbStreamAccessFailureCopyForIpcCode('PSB_AUTH_REQUIRED')).toBeNull();
  });

  it('每个 PSB 码都有描述符与文案键（单表穷尽；漏登记没有运行期兜底）', () => {
    for (const [ipcCode, descriptor] of Object.entries(PSB_FAILURE_DESCRIPTORS)) {
      expect(descriptor.messageKey, `${ipcCode} 缺文案键`).toMatch(/^remoteWorkspace\./);
      expect(psbFailureMessageKeyForIpcCode(ipcCode)).toBe(descriptor.messageKey);
      expect(PSB_IPC_FAILURE_MESSAGE_KEYS[ipcCode as PsbDescribedIpcCode]).toBe(
        descriptor.messageKey,
      );
    }
    type GlobalPsbCode = Extract<IpcErrorCode, `PSB_${string}`>;
    const everyGlobalPsbCodeIsDescribed: [
      Exclude<GlobalPsbCode, PsbDescribedIpcCode>,
    ] extends [never]
      ? true
      : false = true;
    expect(everyGlobalPsbCodeIsDescribed).toBe(true);

    const ipcCodesByPsbCode = new Map<string, string[]>();
    for (const [ipcCode, rawDescriptor] of Object.entries(PSB_FAILURE_DESCRIPTORS)) {
      const descriptor = rawDescriptor as PsbFailureDescriptor;
      for (const psbCode of [descriptor.psbCode, ...(descriptor.alsoPsbCodes ?? [])]) {
        const list = ipcCodesByPsbCode.get(psbCode) ?? [];
        list.push(ipcCode);
        ipcCodesByPsbCode.set(psbCode, list);
      }
    }
    for (const [psbCode, ipcCodes] of ipcCodesByPsbCode) {
      const rows = ipcCodes.map(
        (ipcCode) =>
          PSB_FAILURE_DESCRIPTORS[ipcCode as PsbDescribedIpcCode] as PsbFailureDescriptor,
      );
      const defaults = rows.filter(
        (row) => row.state === null && row.whenMessageKey === undefined,
      );
      expect(defaults.length, `${psbCode} 有 ${defaults.length} 条无鉴别默认描述`).toBeLessThanOrEqual(1);
      if (ipcCodes.length === 1) {
        expect(psbFailureMessageKeyForPsbCode(psbCode), `${psbCode} 反查不到文案键`).not.toBeNull();
        expect(
          psbIpcCodeForFailure({ code: psbCode, messageKey: 'unused', message: null }),
        ).toBe(ipcCodes[0]);
      }
    }
  });

  it('AUTH_REQUIRED 的两个下一步由单表鉴别（组织账号 vs 未登录），不在代码里写 if', () => {
    expect(
      psbIpcCodeForFailure({
        code: 'AUTH_REQUIRED',
        messageKey: 'remoteWorkspace.status.needOrg',
        message: null,
      }),
    ).toBe('PSB_ORG_REQUIRED');
    expect(
      psbIpcCodeForFailure({
        code: 'AUTH_REQUIRED',
        messageKey: 'remoteWorkspace.error.auth',
        message: null,
      }),
    ).toBe('PSB_AUTH_REQUIRED');
    expect(psbFailureMessageKeyForIpcCode('PSB_ORG_REQUIRED')).toBe(
      'remoteWorkspace.error.orgRequired',
    );
  });

  it('可写判据的四条原因与两份文案键都来自单表（失败 / 输入禁用不各写一份）', () => {
    const occupancy = {
      occupied: false,
      byMe: false,
      personId: null,
      personName: '',
      occupiedAt: null,
    } as const;
    const cases = [
      ['occupied-by-other', 'PSB_WORKSPACE_OCCUPIED_BY_OTHER'],
      ['client-offline', 'PSB_CLIENT_OFFLINE'],
      ['workspace-not-ready', 'PSB_WORKSPACE_NOT_READY'],
      ['agent-unsupported', 'PSB_AGENT_UNSUPPORTED'],
    ] as const;
    for (const [reason, ipcCode] of cases) {
      const writable = psbWorkspaceWritable({
        state: 'ready',
        clientOnline: true,
        occupancy,
        usable: true,
        unusableReason: reason,
      });
      const descriptor = PSB_FAILURE_DESCRIPTORS[ipcCode] as PsbFailureDescriptor;
      expect(writable.ok).toBe(false);
      expect(writable.ipcCode).toBe(ipcCode);
      expect(writable.messageKey).toBe(descriptor.messageKey);
      expect(writable.inputMessageKey).toBe(
        descriptor.inputMessageKey ?? descriptor.messageKey,
      );
      expect(
        psbIpcCodeForFailure({
          code: writable.ipcCode!,
          messageKey: writable.messageKey!,
          message: null,
        }),
      ).toBe(ipcCode);
    }
  });

  it('远端字符串查表不命中原型链（constructor / toString 不是文案键）', () => {
    expect(psbFailureMessageKeyForIpcCode('constructor')).toBeNull();
    expect(psbFailureMessageKeyForIpcCode('__proto__')).toBeNull();
    expect(psbBannerMessageKeyForIpcCode('toString')).toBeNull();
  });
});

describe('stream.cursor 的 X11 名查表也不命中原型链', () => {
  it('constructor / toString 等原型键回退 default（不是函数）', () => {
    const base = {
      serial: 1,
      width: 16,
      height: 16,
      xhot: 0,
      yhot: 0,
      imageBase64: 'AAAA',
    };
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(psbStreamCursorKeyword({ ...base, name })).toBe('default');
    }
    expect(psbStreamCursorKeyword({ ...base, name: 'xterm' })).toBe('text');
    expect(PSB_STREAM_CURSOR_MAX_NAME_LENGTH).toBe(64);
  });
});

describe('管理页串流状态只保留一个归一化强度', () => {
  it('形状不认识 → null（= 此刻读不到，不是 capability:false）', () => {
    expect(readPsbAdminStreamStatus(undefined)).toBeNull();
    expect(readPsbAdminStreamStatus({})).toBeNull();
    expect(readPsbAdminStreamStatus({ capability: 'yes', active: true })).toBeNull();
    expect(readPsbAdminStreamStatus({ constructor: true })).toBeNull();
  });

  it('已知形状归一：可选字段缺省级补 null，未知枚举补 null', () => {
    expect(
      readPsbAdminStreamStatus({
        capability: true,
        active: false,
        width: 1920,
        height: 1080,
        fps: 30,
        encoder: 'h264',
        lastErrorZh: null,
        desktopSession: 'future-state',
        reasonCode: 'FUTURE_CODE',
      }),
    ).toEqual({
      capability: true,
      active: false,
      width: 1920,
      height: 1080,
      fps: 30,
      encoder: 'h264',
      lastErrorZh: null,
      desktopSession: null,
      reasonCode: null,
    });
  });

  it('main 侧的已解析状态映射与 IPC 读口得到同一形状（复用同一 DTO）', () => {
    const parsed = parsePsbSessionStreamStatus({ capability: true, active: true, encoder: 'h264' });
    const fromPsb = psbAdminStreamStatusFromPsb(parsed);
    expect(fromPsb).toEqual(readPsbAdminStreamStatus(parsed));
    expect(fromPsb.desktopSession).toBeNull();
    expect(fromPsb.reasonCode).toBeNull();
  });
});

describe('启动访问：访问状态 / 202-200 外壳 / details.code 业务码提升', () => {
  it('readPsbWorkspaceAccessState 只认 state 与 access.state，未知词归 null', () => {
    expect(readPsbWorkspaceAccessState({ state: 'running' })).toBe('running');
    expect(readPsbWorkspaceAccessState({ access: { state: 'starting' } })).toBe('starting');
    expect(readPsbWorkspaceAccessState({ desktopSession: 'running' })).toBeNull();
    expect(readPsbWorkspaceAccessState({ access: { state: 'future-state' } })).toBeNull();
    expect(readPsbWorkspaceAccessState(null)).toBeNull();
  });

  it('parsePsbWorkspaceAccessStartResult 解析 202 / 200 两种真实外壳', () => {
    expect(
      parsePsbWorkspaceAccessStartResult({
        access: { state: 'starting', session: { id: 'desktop-9', state: 'starting', display: 90 } },
        state: 'starting',
        sessionId: 'desktop-9',
        attached: false,
      }),
    ).toEqual({
      state: 'starting',
      sessionId: 'desktop-9',
      attached: false,
      access: { state: 'starting' },
    });

    expect(
      parsePsbWorkspaceAccessStartResult({
        access: { state: 'running', session: { id: 'desktop-9', state: 'running' } },
        state: 'running',
        sessionId: 'desktop-9',
        attached: true,
      }),
    ).toEqual({
      state: 'running',
      sessionId: 'desktop-9',
      attached: true,
      access: { state: 'running' },
    });

    expect(parsePsbWorkspaceAccessStartResult('nope')).toBeNull();
  });

  it('resolvePsbFailureCode：details.code 命中单表时提升，两个具体码冲突时保留顶层', () => {
    const promote = resolvePsbFailureCode({
      code: 'FORBIDDEN',
      message: '先占用工作区再启动访问。',
      details: { code: 'WORKSPACE_NOT_OCCUPIED' },
    });
    expect(promote).toBe('WORKSPACE_NOT_OCCUPIED');

    expect(
      resolvePsbFailureCode({
        code: 'WORKSPACE_OCCUPIED_BY_OTHER',
        message: '',
        details: { code: 'TOO_MANY_TUNNELS' },
      }),
    ).toBe('WORKSPACE_OCCUPIED_BY_OTHER');

    expect(
      resolvePsbFailureCode({ code: 'FORBIDDEN', message: '', details: { code: 'FUTURE_CODE' } }),
    ).toBe('FORBIDDEN');
  });

  it('readPsbGuardFailurePromotion：四种守卫码提升为跨 IPC 业务码，其余不提升', () => {
    const cases: ReadonlyArray<{ detailsCode: string; ipcCode: string }> = [
      { detailsCode: 'WORKSPACE_NOT_OCCUPIED', ipcCode: 'PSB_WORKSPACE_NOT_OCCUPIED' },
      { detailsCode: 'WORKSPACE_OCCUPIED_BY_OTHER', ipcCode: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER' },
      { detailsCode: 'AGENT_SESSION_ACTIVE', ipcCode: 'PSB_AGENT_SESSION_ACTIVE' },
      { detailsCode: 'TOO_MANY_TUNNELS', ipcCode: 'PSB_TOO_MANY_TUNNELS' },
    ];
    for (const item of cases) {
      const promoted = readPsbGuardFailurePromotion({
        code: 'CONFLICT',
        message: '可读中文原因。',
        details: { code: item.detailsCode },
      });
      expect(promoted?.ipcCode, item.detailsCode).toBe(item.ipcCode);
      expect(promoted?.failure.code).toBe(item.detailsCode);
      expect(promoted?.failure.message).toBe('可读中文原因。');
      expect(psbFailureMessageKeyForIpcCode(item.ipcCode)).not.toBeNull();
    }

    expect(
      readPsbGuardFailurePromotion({ code: 'CONFLICT', message: '', details: { code: 'AUTH_INVALID' } }),
    ).toBeNull();
  });

  it('TOO_MANY_TUNNELS 在失败单表里可行动（关掉其它远程会话后重试），且 IPC 码合法', () => {
    expect(psbIpcCodeForFailure({ code: 'TOO_MANY_TUNNELS', messageKey: 'x', message: null })).toBe(
      'PSB_TOO_MANY_TUNNELS',
    );
    expect(psbFailureMessageKeyForIpcCode('PSB_TOO_MANY_TUNNELS')).toBe(
      'remoteWorkspace.error.tooManyTunnels',
    );
    expect(psbFailureDescriptorForIpcCode('PSB_TOO_MANY_TUNNELS')?.nextStep).toBe('stop-session');
  });
});

describe('隔离工作区与同步元数据字段解析', () => {
  it('老 PSB 缺省新字段时优雅解析为 undefined，不破坏既有形状', () => {
    const parsed = parsePsbRemoteWorkspace(READY_WORKSPACE);
    expect(parsed).not.toBeNull();
    expect(parsed?.isolationMode).toBeUndefined();
    expect(parsed?.ephemeral).toBeUndefined();
    expect(parsed?.syncState).toBeUndefined();
    expect(parsed?.syncOperationId).toBeUndefined();
    expect(parsed?.effectiveP4Revision).toBeUndefined();
    expect(parsed?.effectiveGitRevisions).toBeUndefined();
    expect(parsed?.syncWarningZh).toBeUndefined();
    expect(parsed?.lastSyncedAt).toBeUndefined();
  });

  it('合法新字段原样解析，显式 null 保留，非法值/原型污染键被安全剔除', () => {
    const withAll = parsePsbRemoteWorkspace({
      ...READY_WORKSPACE,
      isolationMode: 'isolated',
      ephemeral: true,
      syncState: 'partial',
      syncOperationId: 'sync-op-1',
      effectiveP4Revision: '@12345',
      effectiveGitRevisions: {
        '.': 'abc123',
        sub: 'def456',
        bad: 42,
        ['__proto__']: 'evil',
        constructor: 'evil',
      },
      syncWarningZh: '部分文件未覆盖',
      lastSyncedAt: 1_795_000_000_123,
    });
    expect(withAll).toMatchObject({
      isolationMode: 'isolated',
      ephemeral: true,
      syncState: 'partial',
      syncOperationId: 'sync-op-1',
      effectiveP4Revision: '@12345',
      effectiveGitRevisions: { '.': 'abc123', sub: 'def456' },
      syncWarningZh: '部分文件未覆盖',
      lastSyncedAt: 1_795_000_000_123,
    });
    expect(Object.hasOwn(withAll?.effectiveGitRevisions ?? {}, 'bad')).toBe(false);
    expect(Object.hasOwn(withAll?.effectiveGitRevisions ?? {}, 'constructor')).toBe(false);

    const withNulls = parsePsbRemoteWorkspace({
      ...READY_WORKSPACE,
      isolationMode: 'future-mode',
      ephemeral: 'yes',
      syncState: null,
      syncOperationId: null,
      effectiveP4Revision: null,
      effectiveGitRevisions: null,
      syncWarningZh: null,
      lastSyncedAt: null,
    });
    expect(withNulls?.isolationMode).toBeUndefined();
    expect(withNulls?.ephemeral).toBeUndefined();
    expect(withNulls?.syncState).toBeNull();
    expect(withNulls?.syncOperationId).toBeNull();
    expect(withNulls?.effectiveP4Revision).toBeNull();
    expect(withNulls?.effectiveGitRevisions).toBeNull();
    expect(withNulls?.syncWarningZh).toBeNull();
    expect(withNulls?.lastSyncedAt).toBeNull();

    const withBadValues = parsePsbRemoteWorkspace({
      ...READY_WORKSPACE,
      syncState: 'unknown-sync',
      syncOperationId: '',
      lastSyncedAt: -10,
    });
    expect(withBadValues?.syncState).toBeUndefined();
    expect(withBadValues?.syncOperationId).toBeUndefined();
    expect(withBadValues?.lastSyncedAt).toBeUndefined();
  });

  it('生成编码安全的 p4-query 与 sync 路由', () => {
    expect(PSB_CINDY_ROUTES.workspaceVcsP4Query('ws/1')).toBe(
      '/api/cindy/remote/workspaces/ws%2F1/vcs/p4-query',
    );
    expect(PSB_CINDY_ROUTES.workspaceSync('ws/1')).toBe(
      '/api/cindy/remote/workspaces/ws%2F1/sync',
    );
    expect(PSB_CINDY_ROUTES.workspaceSyncOperation('ws/1', 'op/2')).toBe(
      '/api/cindy/remote/workspaces/ws%2F1/sync/operations/op%2F2',
    );
  });
});
