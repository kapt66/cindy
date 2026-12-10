import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { PSB_REMOTE_CHANNELS } from '../../../shared/psb-remote-workspace';
import { PSB_ADMIN_CHANNELS } from '../../../shared/psb-workspace-admin';

const DESKTOP_ROOT = process.cwd().toLowerCase().endsWith(`${path.sep}apps${path.sep}desktop`)
  ? process.cwd()
  : path.join(process.cwd(), 'apps', 'desktop');

function readSource(relativePath: string): string {
  return readFileSync(path.join(DESKTOP_ROOT, relativePath), 'utf-8').replace(/\r\n/g, '\n');
}

function readTopLevelBlock(source: string, marker: string): string | null {
  const start = source.indexOf(marker);
  if (start < 0) return null;
  const end = source.indexOf('\n}\n', start);
  if (end < 0) return null;
  return source.slice(start, end + 3);
}

const BRIDGE_METHODS: ReadonlyArray<{
  readonly method: string;
  readonly channel: keyof typeof PSB_REMOTE_CHANNELS;
  readonly invoke: boolean;
}> = [
  { method: 'status', channel: 'STATUS', invoke: true },
  { method: 'listWorkspaces', channel: 'LIST_WORKSPACES', invoke: true },
  { method: 'listClients', channel: 'LIST_CLIENTS', invoke: true },
  { method: 'listProjectTemplates', channel: 'LIST_TEMPLATES', invoke: true },
  { method: 'createWorkspace', channel: 'CREATE_WORKSPACE', invoke: true },
  { method: 'occupyWorkspace', channel: 'OCCUPY_WORKSPACE', invoke: true },
  { method: 'updateWorkspaceNote', channel: 'UPDATE_WORKSPACE_NOTE', invoke: true },
  { method: 'unityPlaymode', channel: 'UNITY_PLAYMODE', invoke: true },
  { method: 'releaseWorkspace', channel: 'RELEASE_WORKSPACE', invoke: true },
  { method: 'createSession', channel: 'CREATE_SESSION', invoke: true },
  { method: 'refreshWorkspaces', channel: 'REFRESH_WORKSPACES', invoke: true },
  { method: 'sessionStatus', channel: 'SESSION_STATUS', invoke: true },
  { method: 'stopSession', channel: 'STOP_SESSION', invoke: true },
  { method: 'openWebWorkspace', channel: 'OPEN_WEB_WORKSPACE', invoke: true },
  { method: 'onWorkspaceChanged', channel: 'WORKSPACE_CHANGED', invoke: false },
  { method: 'onSessionsRebound', channel: 'SESSIONS_REBOUND', invoke: false },
  { method: 'workspaceVcsNotice', channel: 'WORKSPACE_VCS_NOTICE_GET', invoke: true },
  { method: 'runWorkspaceVcsAction', channel: 'WORKSPACE_VCS_ACTION', invoke: true },
  { method: 'onWorkspaceVcsNotice', channel: 'WORKSPACE_VCS_NOTICE', invoke: false },
  { method: 'releaseWorkspaceForSession', channel: 'RELEASE_SESSION_WORKSPACE', invoke: true },
  { method: 'pendingWorkspaceReleases', channel: 'PENDING_RELEASES_GET', invoke: true },
  { method: 'retryPendingWorkspaceReleases', channel: 'PENDING_RELEASES_RETRY', invoke: true },
  { method: 'onPendingWorkspaceReleasesChanged', channel: 'PENDING_RELEASES_CHANGED', invoke: false },
];

const ADMIN_BRIDGE_METHODS: ReadonlyArray<{
  readonly method: string;
  readonly channel: keyof typeof PSB_ADMIN_CHANNELS;
  readonly invoke: boolean;
}> = [
  { method: 'adminContext', channel: 'CONTEXT', invoke: true },
  { method: 'adminMekaTransferRecipients', channel: 'MEKA_TRANSFER_RECIPIENTS', invoke: true },
  { method: 'adminMekaTransferOccupancy', channel: 'MEKA_TRANSFER_OCCUPANCY', invoke: true },
  { method: 'adminStreamStart', channel: 'STREAM_START', invoke: true },
  { method: 'adminStreamStop', channel: 'STREAM_STOP', invoke: true },
  { method: 'adminStreamStatus', channel: 'STREAM_STATUS', invoke: true },
  { method: 'adminStreamInput', channel: 'STREAM_INPUT', invoke: true },
  { method: 'setAdminStreamCaptureActive', channel: 'STREAM_CAPTURE', invoke: true },
  { method: 'onAdminContextChanged', channel: 'CONTEXT_CHANGED', invoke: false },
  { method: 'onAdminStreamEvent', channel: 'STREAM_EVENT', invoke: false },
  { method: 'workspaceServerStatus', channel: 'SERVER_STATUS', invoke: true },
  { method: 'mekaWorkspaceServerLogs', channel: 'MEKA_SERVER_LOGS', invoke: true },
  { method: 'mekaCancelWorkspaceServerLogs', channel: 'MEKA_SERVER_LOGS_CANCEL', invoke: true },
];

describe('PSB 远程工作区 IPC 接线', () => {
  const ipcSource = readSource('src/main/remote-workspace/ipc.ts');
  const preloadSource = readSource('src/preload/preload.ts');
  const bridgeSource = readSource('src/renderer/features/remote-workspace/bridge.ts');
  const preloadBridge = readTopLevelBlock(preloadSource, 'function createPsbRemoteBridge(');
  const bridgeInterface = readTopLevelBlock(bridgeSource, 'export interface PsbRemoteBridge {');

  it('共享通道表与方法映射表一一对应，且通道值不重复', () => {
    expect(Object.keys(PSB_REMOTE_CHANNELS).sort()).toEqual(
      BRIDGE_METHODS.map((entry) => entry.channel).sort(),
    );
    const values = Object.values(PSB_REMOTE_CHANNELS);
    expect(new Set(values).size).toBe(values.length);
  });

  it('每个桥方法在渲染层接口、preload 实现与 main handler 里都有对应接线', () => {
    expect(preloadBridge, 'preload 缺少 createPsbRemoteBridge()').not.toBeNull();
    expect(bridgeInterface, 'bridge.ts 缺少 PsbRemoteBridge 接口').not.toBeNull();
    for (const { method, channel, invoke } of BRIDGE_METHODS) {
      expect(bridgeInterface, `PsbRemoteBridge 缺少 ${method}(`).toMatch(
        new RegExp(`\\b${method}\\s*\\(`),
      );
      expect(preloadBridge, `preload 桥缺少 ${method}`).toMatch(new RegExp(`\\b${method}\\s*:`));
      expect(preloadSource, `preload 未使用通道常量 ${channel}`).toContain(
        `PSB_REMOTE_CHANNELS.${channel}`,
      );
      if (invoke) {
        expect(ipcSource, `main 未注册通道 ${channel}`).toContain(
          `PSB_REMOTE_CHANNELS.${channel}`,
        );
      }
    }
  });

  it('聚合类返回值锁定共享 DTO 形状（`{workspaces}` 等包装，不是裸数组）', () => {
    for (const marker of [
      'satisfies PsbListWorkspacesResult',
      'satisfies PsbListClientsResult',
      'satisfies PsbListTemplatesResult',
      'satisfies PsbCreateWorkspaceResult',
      'satisfies PsbOccupyWorkspaceResult',
      'satisfies PsbWorkspaceAdminContextResult',
      'satisfies PsbWorkspaceAdminStreamStartResult',
      'satisfies PsbWorkspaceAdminStreamStatusResult',
      'satisfies PsbSessionWorkspaceReleaseResult',
      'satisfies PsbPendingWorkspaceReleasesResult',
      'satisfies PsbPendingWorkspaceReleasesRetryResult',
    ]) {
      expect(ipcSource, `ipc.ts 缺少返回值形状锁定：${marker}`).toContain(marker);
    }
  });

  it('管理页通道表与桥方法映射表一一对应，且通道值不与会话级通道冲突', () => {
    expect(Object.keys(PSB_ADMIN_CHANNELS).sort()).toEqual(
      ADMIN_BRIDGE_METHODS.map((entry) => entry.channel).sort(),
    );
    const adminValues = Object.values(PSB_ADMIN_CHANNELS);
    expect(new Set(adminValues).size).toBe(adminValues.length);
    const remoteValues = new Set<string>(Object.values(PSB_REMOTE_CHANNELS));
    for (const value of adminValues) {
      expect(remoteValues.has(value), `管理页通道与会话级通道重名：${value}`).toBe(false);
    }
  });

  it('管理页每个桥方法在渲染层接口、preload 实现与 main handler 里都有对应接线', () => {
    const serverBridgeMethods = new Set([
      'workspaceServerStatus',
      'mekaWorkspaceServerLogs',
      'mekaCancelWorkspaceServerLogs',
    ]);
    for (const { method, channel, invoke } of ADMIN_BRIDGE_METHODS) {
      if (!serverBridgeMethods.has(method)) {
        expect(bridgeInterface, `PsbRemoteBridge 缺少 ${method}(`).toMatch(
          new RegExp(`\\b${method}\\??\\s*\\(`),
        );
      }
      expect(preloadBridge, `preload 桥缺少 ${method}`).toMatch(new RegExp(`\\b${method}\\s*:`));
      expect(preloadSource, `preload 未使用通道常量 ${channel}`).toContain(
        `PSB_ADMIN_CHANNELS.${channel}`,
      );
      if (invoke) {
        expect(ipcSource, `main 未注册管理页通道 ${channel}`).toContain(
          `PSB_ADMIN_CHANNELS.${channel}`,
        );
      }
    }
  });

  it('checks the server log owner generation before resolving the PSB service', () => {
    const mekaLogsHandler = ipcSource.slice(
      ipcSource.indexOf('handleInvoke(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS,'),
      ipcSource.indexOf('handleInvoke(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS_CANCEL,'),
    );
    expect(mekaLogsHandler).toMatch(/readMekaWorkspaceServerLogsRequest\(payload\)[\s\S]*ownerGeneration === input\.ownerGeneration[\s\S]*if \(!mekaOwnerCurrent\(\)\)[\s\S]*service\(\)\.mekaWorkspaceServerLogs/);
  });

  it('main handler 统一校验来源、统一映射失败码，且通道名不硬编码', () => {
    expect(ipcSource.match(/assertTrustedAppRendererEvent\(event\)/g)).toHaveLength(1);
    expect(ipcSource).toContain('psbIpcCodeForFailure(failure)');
    expect(ipcSource).not.toContain("'psb-remote:");
    expect(preloadSource).not.toContain("'psb-remote:");
  });

  it('交互串流的两个安全闸门没有被绕过：输入事件共享校验、捕获态保留键共享清单', () => {
    expect(ipcSource, 'ipc.ts 未使用共享输入事件校验器').toContain('validatePsbStreamInputEvent');
    const captureSource = readSource('src/main/remote-workspace/streamCapture.ts');
    expect(captureSource, 'streamCapture 未引用共享自救允许清单').toContain(
      'psbStreamCaptureIsPassthroughInput',
    );
    expect(captureSource, 'streamCapture 未用共享组合匹配器').toContain('matchesElectronInput');
  });

  it('发送前闸门失败保留 PSB 命名空间码（不落通用 INTERNAL）', () => {
    const registerSource = readSource('src/main/maker-ipc/register.ts');
    const gateStart = registerSource.indexOf('preparePsbWorkspaceLock: async (sessionId) =>');
    expect(gateStart).toBeGreaterThanOrEqual(0);
    const gateBlock = registerSource.slice(
      gateStart,
      registerSource.indexOf('\n    },\n', gateStart),
    );
    expect(gateBlock).toContain('if (isIpcError(error)) throw error;');
    expect(gateBlock).toContain('psbIpcCodeForFailure(failure) ?? \'INTERNAL\'');
    expect(gateBlock).toContain('requireAuthoritative: true');
    expect(gateBlock).not.toContain('getPsbSessionStatusStore');
    expect(gateBlock).not.toContain('store?.read');
    expect(gateBlock).not.toContain('clientOnline');
  });

  it('管理页串流多窗口：引用计数账本与帧定向投递接线在位', () => {
    expect(ipcSource, 'ipc.ts 未使用引用计数账本').toContain('createPsbStreamOwnerRegistry()');
    expect(ipcSource, 'ipc.ts 未按「最后离开者」停流').toContain('untrackAdminStreamOwner');
    expect(ipcSource, 'ipc.ts 未登记帧 owner').toContain('registerPsbAdminStreamOwner');
    const pushSource = readSource('src/main/remote-workspace/push.ts');
    expect(pushSource, 'push.ts 帧未按 owner 定向').toContain(
      'adminStreamFrameOwners.owners(event.sessionId)',
    );
    expect(pushSource).toContain('broadcastToTrustedWindows(PSB_ADMIN_CHANNELS.STREAM_EVENT');
  });

  it('写操作前的占用闸门接线齐备（新会话 / 启动串流 / 每次发送 / 重绑）且一律不自动占用', () => {
    const indexSource = readSource('src/main/remote-workspace/index.ts');
    const adminSource = readSource('src/main/remote-workspace/adminService.ts');
    const registerSource = readSource('src/main/maker-ipc/register.ts');
    const transactionSource = readSource('src/main/maker-ipc/makerSendTransaction.ts');

    const createStart = indexSource.indexOf('async createSession(input) {');
    const createEnsure = indexSource.indexOf(
      'await ensureWorkspaceLocked(input.workspaceId, { allowAutoOccupy: false })',
    );
    const createRequest = indexSource.indexOf('await api.createSession(input)');
    expect(createStart, 'index.ts 缺少 createSession').toBeGreaterThanOrEqual(0);
    expect(createEnsure, 'createSession 未在创会话前 ensure 工作区锁定（或不自动占用）').toBeGreaterThan(
      createStart,
    );
    expect(createRequest, 'createSession 未真正调用 PSB').toBeGreaterThan(createEnsure);

    const streamStartAt = adminSource.indexOf('async function streamStart(');
    const lockedStartAt = adminSource.indexOf('async function startStreamLocked(');
    const streamEnsure = adminSource.indexOf(
      'await remote().ensureWorkspaceLocked(workspaceId, { allowAutoOccupy: false })',
    );
    const streamBind = adminSource.indexOf('await startStreamWithRecovery(workspaceId, mekaViewerOnly)');
    expect(streamStartAt, 'adminService 缺少 streamStart').toBeGreaterThanOrEqual(0);
    expect(lockedStartAt, 'adminService 缺少 startStreamLocked').toBeGreaterThanOrEqual(0);
    const stopLockedAt = adminSource.indexOf('async function stopStreamLocked(');
    const streamStartBlock = adminSource.slice(streamStartAt, stopLockedAt);
    expect(streamStartBlock).toContain('runWorkspaceOperation(');
    expect(streamStartBlock).toContain('startStreamLocked(');
    expect(streamEnsure, 'adminService 启动串流前未 ensure 工作区锁定（或不自动占用）').toBeGreaterThan(
      lockedStartAt,
    );
    expect(streamBind).toBeGreaterThan(streamEnsure);

    expect(ipcSource).not.toContain('PSB_REMOTE_CHANNELS.STREAM');
    const pushSource = readSource('src/main/remote-workspace/push.ts');
    expect(pushSource).not.toContain('PSB_REMOTE_CHANNELS.STREAM_EVENT');

    const lockCall = transactionSource.indexOf(
      'if (deps.preparePsbWorkspaceLock) await deps.preparePsbWorkspaceLock(sessionId)',
    );
    const remoteReady = transactionSource.indexOf(
      'await deps.ensureRemoteReadyForSessionStart({ session: sess, createOpts })',
    );
    expect(lockCall, '发送事务缺少 psb 占用闸门调用').toBeGreaterThanOrEqual(0);
    expect(lockCall).toBeLessThan(remoteReady);

    expect(registerSource, 'register 未接线发送前占用闸门').toContain(
      'preparePsbWorkspaceLock: async (sessionId) =>',
    );
    expect(registerSource).toContain('ensureWorkspaceLockedForSession(psbSessionId, {');
    expect(registerSource).toContain('requireAuthoritative: true');
    expect(registerSource).toContain('allowAutoOccupy: false');
    expect(registerSource, '重绑建会话未走带闸门的 PSB 服务').toContain(
      'getPsbRemoteService().createSession(input)',
    );
  });

  it('会话结束释放的唯一判据在 main 释放模块，IPC 层只做校验与结果映射', () => {
    expect(ipcSource, 'ipc.ts 未调用 main 的释放端口').toContain(
      'releasePsbWorkspaceForSession(',
    );
    expect(ipcSource, 'ipc.ts 未读取待释放账本').toContain('listPendingWorkspaceReleases()');
    expect(ipcSource, 'ipc.ts 未重试待释放账本').toContain('retryPendingWorkspaceReleases()');
    expect(ipcSource, 'ipc.ts 未把账本变更推给渲染层').toContain(
      'broadcastPsbPendingReleasesChanged(',
    );
  });

  it('会话结束释放的触发权威只在 main，渲染层只做旧 main 兼容探测；teardown 清账本', () => {
    const registerSource = readSource('src/main/maker-ipc/register.ts');
    expect(registerSource, 'register 未注册终态释放 observer').toContain(
      'setTerminalSessionStatusObserver((sessionId, status) => {',
    );
    expect(registerSource, 'observer 未接入 PSB 终态处理').toContain(
      'await handleMekaPsbTerminalSessionStatus(',
    );
    expect(registerSource, '释放端口未注入活动任务查询').toContain('listActivePsbSessions: async () =>');
    expect(registerSource, '释放端口未注入会话→工作区映射').toContain(
      'workspaceIdForPsbSession: (psbSessionId) =>',
    );

    const lifecycleSource = readSource(
      'src/renderer/features/cc-agent/hooks/useSessionLifecycleActions.ts',
    );
    expect(lifecycleSource, '渲染层生命周期入口不得直接调 releaseWorkspaceForSession').not.toContain(
      'releaseWorkspaceForSession(',
    );
    expect(lifecycleSource, '渲染层必须走带 main-authority 探测的兼容入口').toContain(
      'releasePsbOccupancyForEndedSession(',
    );
    const releaseSource = readSource('src/renderer/features/cc-agent/psbOccupancyRelease.ts');
    expect(releaseSource, '兼容层缺少 main-authority 探测').toContain(
      'psbMainOwnsSessionEndRelease(',
    );

    const indexSource = readSource('src/main/remote-workspace/index.ts');
    const disposeAt = indexSource.indexOf('export function disposePsbRemoteService(): void {');
    expect(disposeAt, 'index.ts 缺少 disposePsbRemoteService').toBeGreaterThanOrEqual(0);
    const disposeBlock = indexSource.slice(disposeAt, indexSource.indexOf('\n}', disposeAt));
    expect(disposeBlock, 'disposePsbRemoteService 未清空待释放账本').toContain(
      'clearPendingWorkspaceReleases()',
    );
  });
});
