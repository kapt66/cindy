// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：工作区管理页 › 远程连接 › 服务器管理栏（真实 `RemoteWorkspaceAdminServer` +
 *   `useWorkspaceServer` + `useMekaExecutionTask` 执行窗口）。
 * - 覆盖：状态/端口/HEAD/构建时间/运行时间/Redis/表格路径/Unity 地址的持久展示；
 *   构建/启停/配置/Unity 按钮门禁；空闲 30s 状态轮询、操作中 2s 操作轮询；stale / 未占用 /
 *   旧 PSB / 非 saga2_server 空态；占用确认后只重试一次；失败走 toast 不占布局；i18n key 存在。
 * - 启动弹窗覆盖缺口：启动回执尚未返回即可打开，关闭重开仍能看本次进展与真实终态；缺日志接口
 *   的进程页签不显示操作进度。最小输入为一次未占用拒绝和随后成功占用、一次进度回执与终态失败。
 *   确认未答复时切换工作区、账号或卸载，旧确认消失且不写入占用。
 *   实时日志覆盖缺口：真实清单中尚未启动的服务、单选读取、晚到快照及旧端降级。
 * - 最小失败输入：状态字段缺失被画成事实；未占用直接写而没有确认；轮询在隐藏/操作中继续；
 *   配置在运行中被保存；Unity 地址没有工程也发请求；方向键/按钮无门禁。
 * - 依据：任务板 task-13；产品正本 `docs/product-rules/psb-remote-workspace-sessions.md`
 *   §2.4 / §2.9；共享契约 `psb-workspace-admin.ts`。
 * - tier：unit（jsdom + RTL；无真实 main/PSB/客户端）。
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import i18n from '@/i18n';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { installHiddenAnimationGate } from '@/lib/hiddenAnimationGate';
import { createPsbApi } from '../../../../../main/remote-workspace/psbClient';
import type { AuthState } from '../../../../../main/authManager';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import type { MekaWorkspaceServerLogsRequest, MekaWorkspaceServerLogsResult } from '../../../../../shared/psb-workspace-server';
import type { WorkspaceServerStatus } from '../psbWorkspaceServer';
import { toast } from '@/lib/toast';
import { RemoteWorkspaceAdminServer } from '../RemoteWorkspaceAdminServer';

const confirmDialogMock = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock('@/components/ui/confirm-dialog-provider', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/ui/confirm-dialog-provider')>();
  return {
    ...original,
    useOptionalConfirmDialog: () => original.useOptionalConfirmDialog() ?? { confirm: confirmDialogMock.confirm },
    useConfirmDialog: () => ({ confirm: confirmDialogMock.confirm }),
  };
});

vi.mock('@/lib/toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

/**
 * task-5 之后服务器方法挂在 `psbWorkspaceAdminBridge` 的管理桥子集上；底层 preload 仍叫
 * `workspaceServer*`。这里同时给齐管理页必需方法和服务器方法，让真实 `tryGetPsbWorkspaceAdminBridge`
 * 能把服务器扩展挂上。
 */
const bridge = {
  adminContext: vi.fn(),
  onAdminContextChanged: vi.fn(() => () => {}),
  adminStreamStart: vi.fn(),
  adminStreamStop: vi.fn(),
  adminStreamStatus: vi.fn(),
  onAdminStreamEvent: vi.fn(() => () => {}),
  occupyWorkspace: vi.fn(),
  releaseWorkspace: vi.fn(),
  openWebWorkspace: vi.fn(),
  workspaceServerStatus: vi.fn(),
  workspaceServerAction: vi.fn(),
  workspaceServerOperation: vi.fn(),
};

const STATUS: WorkspaceServerStatus = {
  supported: true,
  state: 'stopped',
  checkout: {
    projectId: 2,
    name: 'saga2_server',
    relPath: 'saga2_server',
    path: '/workspace/saga2_server',
    head: 'abc1234',
  },
  config: {
    agentPort: 9000,
    redis: { host: '127.0.0.1', port: 13000, password: null },
    datapath: '/workspace/saga2_json',
    group: 'ws-a',
  },
  build: {
    state: 'succeeded',
    startedAt: Date.parse('2026-12-03T10:00:00.000Z'),
    finishedAt: Date.parse('2026-12-03T10:01:00.000Z'),
    buildTime: '2026-12-03T10:01:00.000Z',
    head: 'abc1234',
    logTail: [],
  },
  runtime: {
    startedAt: null,
    uptimeMs: null,
    services: [{ name: 'zagent', port: 9000, state: 'stopped' }],
  },
  unity: {
    projectPath: '/workspace/saga2_unity',
    configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
    value: '127.0.0.1:9000',
  },
  reasonZh: null,
};

function context(patch: Partial<PsbWorkspaceAdminContext> = {}): PsbWorkspaceAdminContext {
  return {
    workspaceId: 'ws-a',
    clientName: 'Machine A',
    clientOnline: true,
    title: 'Workspace A',
    templateTitle: 'Saga2',
    directoryName: 'proj-a',
    state: 'ready',
    occupancy: { occupied: true, byMe: true, personName: 'Me' },
    desktopSession: null,
    reasonCode: null,
    lastErrorZh: null,
    source: 'session',
    viewerSessionId: 'viewer-a',
    stale: false,
    availability: 'live',
    staleReason: null,
    snapshotSavedAt: null,
    workspaceIdKnown: true,
    ...patch,
  };
}

function serverStatus(patch: Partial<WorkspaceServerStatus> = {}): WorkspaceServerStatus {
  return { ...STATUS, ...patch };
}

async function renderServer(
  input: {
    context?: PsbWorkspaceAdminContext;
    visible?: boolean;
  } = {},
) {
  const view = render(
    <RemoteWorkspaceAdminServer
      context={input.context ?? context()}
      visible={input.visible ?? true}
    />,
  );
  await act(async () => {});
  return view;
}

beforeEach(async () => {
  vi.clearAllMocks();
  confirmDialogMock.confirm.mockReset();
  confirmDialogMock.confirm.mockResolvedValue(true);
  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: STATUS });
  bridge.workspaceServerAction.mockResolvedValue({ kind: 'accepted', operationId: 'op-1' });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-1',
      state: 'succeeded',
      progress: { step: '构建', percent: 100 },
      progressEvents: [{ at: Date.now(), step: '构建', percent: 100, text: 'build ok' }],
      result: { action: 'build', status: STATUS, resultZh: '构建完成', errorZh: null },
      errorCode: null,
      errorZh: null,
    },
  });
  bridge.occupyWorkspace.mockResolvedValue({ workspace: {} });
  Object.assign(window, {
    electronAPI: { psbRemote: bridge as unknown as Record<string, unknown> },
  });
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null, 0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('renders server facts and action buttons from the real bridge', async () => {
  await renderServer();
  expect(await screen.findByTestId('remote-workspace-admin-server')).toBeTruthy();
  expect(screen.getByTestId('remote-workspace-admin-server-fact-state').textContent).toBe(
    i18n.t('remoteWorkspace.server.statusStopped'),
  );
  expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9000');
  expect(screen.getByTestId('remote-workspace-admin-server-fact-head').textContent).toBe('abc1234');
  const buildTimeText =
    screen.getByTestId('remote-workspace-admin-server-fact-build-time').textContent ?? '';
  expect(buildTimeText).toContain('2026');
  expect(buildTimeText).not.toContain('T');
  expect(buildTimeText).not.toContain('Z');
  expect(screen.getByTestId('remote-workspace-admin-server-fact-redis').textContent).toBe(
    '127.0.0.1:13000',
  );
  expect(screen.getByTestId('remote-workspace-admin-server-fact-datapath').textContent).toBe(
    '/workspace/saga2_json',
  );
  expect(screen.getByTestId('remote-workspace-admin-server-fact-unity').textContent).toBe(
    '127.0.0.1:9000',
  );
  expect(screen.getByTestId('remote-workspace-admin-server-build')).toHaveProperty(
    'disabled',
    false,
  );
  expect(screen.getByTestId('remote-workspace-admin-server-start-stop')).toHaveProperty(
    'disabled',
    false,
  );
  expect(screen.getByTestId('remote-workspace-admin-server-configure')).toHaveProperty(
    'disabled',
    false,
  );
  expect(screen.getByTestId('remote-workspace-admin-server-unity')).toHaveProperty(
    'disabled',
    false,
  );
});

it('renders running state and a live uptime instead of the no-value placeholder', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({
      state: 'running',
      runtime: {
        startedAt: Date.now() - 65_000,
        uptimeMs: 65_000,
        services: [{ name: 'zagent', port: 9000, state: 'running' }],
      },
    }),
  });
  await renderServer();
  expect(screen.getByTestId('remote-workspace-admin-server-fact-state').textContent).toBe(
    i18n.t('remoteWorkspace.server.statusRunning'),
  );
  const uptime = screen.getByTestId('remote-workspace-admin-server-fact-uptime').textContent ?? '';
  expect(uptime).not.toBe(i18n.t('remoteWorkspace.server.notAvailable'));
  expect(uptime).toMatch(/\d/u);
  expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9000');
});

it('renders the compact header summary with details and no separate build button', async () => {
  render(<RemoteWorkspaceAdminServer context={context()} visible compact />);
  await screen.findByTestId('remote-workspace-admin-server-facts-compact');
  const serverTop = screen.getByRole('group', { name: i18n.t('remoteWorkspace.server.title') });
  expect(screen.queryByTestId('remote-workspace-admin-server-build')).toBeNull();
  for (const key of ['remoteWorkspace.session.details', 'remoteWorkspace.server.actionRefresh', 'remoteWorkspace.server.mekaLogs.action']) {
    expect(within(serverTop).getByRole('button', { name: i18n.t(key) })).toBeTruthy();
  }
  const facts = screen.getByTestId('remote-workspace-admin-server-facts-compact');
  expect(facts.querySelectorAll('dl, [data-testid]').length).toBeGreaterThan(0);
  expect(screen.getByTestId('remote-workspace-admin-server-fact-address').textContent).toBe(
    '127.0.0.1:9000',
  );
  expect(screen.getByTestId('remote-workspace-admin-server-fact-config-folder').textContent).toBe(
    'saga2_json',
  );
  expect(screen.getByTestId('remote-workspace-admin-server-fact-build-time')).toBeTruthy();
  expect(screen.getByTestId('remote-workspace-admin-server-fact-state')).toBeTruthy();
});

it('shows a failed build state and its log tail instead of looking like a fresh build', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({
      build: {
        ...STATUS.build!,
        state: 'failed',
        buildTime: null,
        finishedAt: Date.now(),
        logTail: ['server build: exit 1', 'missing dependency'],
      },
    }),
  });
  await renderServer();
  const buildTime = screen.getByTestId('remote-workspace-admin-server-fact-build-time');
  expect(buildTime.textContent).toContain(i18n.t('remoteWorkspace.server.statusFailed'));
  expect(buildTime.getAttribute('title')).toContain('missing dependency');
});

it('shows the unsupported empty state when the workspace has no saga2_server checkout', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({
      supported: false,
      state: 'unsupported',
      reasonZh: '这个工作区没有 saga2_server 检出。',
    }),
  });
  await renderServer();
  const empty = await screen.findByTestId('remote-workspace-admin-server-unsupported');
  expect(empty.textContent).toContain(i18n.t('remoteWorkspace.server.emptyUnsupportedTitle'));
  expect(empty.textContent).toContain('这个工作区没有 saga2_server 检出。');
  expect(screen.queryByTestId('remote-workspace-admin-server-build')).toBeNull();
});

it('shows the unavailable empty state when the preload has no server bridge', async () => {
  Object.assign(window, { electronAPI: { psbRemote: { occupyWorkspace: vi.fn() } } });
  await renderServer();
  expect(await screen.findByTestId('remote-workspace-admin-server-unavailable')).toBeTruthy();
});

it('shows the update-client empty state when the PSB server is too old', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'unsupported' });
  await renderServer();
  const empty = await screen.findByTestId('remote-workspace-admin-server-unsupported');
  expect(empty.textContent).toContain(i18n.t('remoteWorkspace.server.emptyUnavailableTitle'));
  expect(empty.textContent).not.toContain(i18n.t('remoteWorkspace.server.emptyUnsupportedTitle'));
});

it('shows the stale empty state instead of fabricated server facts', async () => {
  await renderServer({
    context: context({ stale: true, availability: 'unavailable', staleReason: 'list-failed' }),
  });
  expect(await screen.findByTestId('remote-workspace-admin-server-stale')).toBeTruthy();
  expect(bridge.workspaceServerStatus).not.toHaveBeenCalled();
});

it('drops an unsaved A configuration when the workspace changes to B', async () => {
  const view = await renderServer();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-configure'));
  const portInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldAgentPort'));
  expect((portInput as HTMLInputElement).readOnly).toBe(true);
  const redisInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldRedisAddress'));
  fireEvent.change(redisInput, { target: { value: '172.25.135.168:1040' } });
  expect((redisInput as HTMLInputElement).value).toBe('172.25.135.168:1040');

  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({ config: { ...STATUS.config!, agentPort: 9200 } }),
  });
  view.rerender(<RemoteWorkspaceAdminServer context={context({ workspaceId: 'ws-b' })} visible />);
  await waitFor(() =>
    expect(bridge.workspaceServerStatus).toHaveBeenLastCalledWith({ workspaceId: 'ws-b' }),
  );
  expect(screen.queryByTestId('remote-workspace-admin-server-config-form')).toBeNull();
  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9200'),
  );
  expect(bridge.workspaceServerAction).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: 'configure' }),
  );
});

it('ignores a late status response from the previous workspace', async () => {
  const pendingA = Promise.withResolvers<{ kind: 'ready'; status: WorkspaceServerStatus }>();
  bridge.workspaceServerStatus.mockReturnValueOnce(pendingA.promise).mockResolvedValueOnce({
    kind: 'ready',
    status: serverStatus({ config: { ...STATUS.config!, agentPort: 9200 } }),
  });

  const view = render(
    <RemoteWorkspaceAdminServer context={context({ workspaceId: 'ws-a' })} visible />,
  );
  await act(async () => {});
  expect(bridge.workspaceServerStatus).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  view.rerender(<RemoteWorkspaceAdminServer context={context({ workspaceId: 'ws-b' })} visible />);
  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9200'),
  );

  await act(async () => {
    pendingA.resolve({
      kind: 'ready',
      status: serverStatus({ config: { ...STATUS.config!, agentPort: 9999 } }),
    });
    await pendingA.promise;
  });
  expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9200');
});

it('polls status every 30s while visible and not busy', async () => {
  vi.useFakeTimers();
  await renderServer();
  expect(bridge.workspaceServerStatus).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(29_000);
  });
  expect(bridge.workspaceServerStatus).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(bridge.workspaceServerStatus).toHaveBeenCalledTimes(2);
});

it('builds through the execution window and polls the operation every 2s', async () => {
  bridge.workspaceServerOperation
    .mockResolvedValueOnce({
      kind: 'operation',
      view: {
        operationId: 'op-1',
        state: 'running',
        progress: { step: '构建', percent: 10 },
        progressEvents: [{ at: Date.now(), step: '构建', percent: 10, text: 'compiling' }],
        result: null,
        errorCode: null,
        errorZh: null,
      },
    })
    .mockResolvedValueOnce({
      kind: 'operation',
      view: {
        operationId: 'op-1',
        state: 'succeeded',
        progress: { step: '构建', percent: 100 },
        progressEvents: [
          { at: Date.now(), step: '构建', percent: 10, text: 'compiling' },
          { at: Date.now(), step: '构建', percent: 100, text: 'done' },
        ],
        result: { action: 'build', status: STATUS, resultZh: '构建完成', errorZh: null },
        errorCode: null,
        errorZh: null,
      },
    });
  vi.useFakeTimers();
  await renderServer();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-build'));
  await act(async () => {
    await Promise.resolve();
  });
  expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    action: 'build',
  });
  expect(bridge.workspaceServerOperation).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(bridge.workspaceServerOperation).toHaveBeenCalledTimes(2);
  await act(async () => {
    await Promise.resolve();
  });
  expect(toast.error).not.toHaveBeenCalled();
});

it('runs start from stopped and stop from running through serverAction', async () => {
  await renderServer();
  const startStop = screen.getByTestId('remote-workspace-admin-server-start-stop');
  expect(startStop.textContent).toContain(i18n.t('remoteWorkspace.server.actionStart'));
  fireEvent.click(startStop);
  expect(screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.server.mekaLogs.title') })).toBeTruthy();
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      action: 'start',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));

  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({
      state: 'running',
      runtime: {
        startedAt: Date.now() - 30_000,
        uptimeMs: 30_000,
        services: [{ name: 'zagent', port: 9000, state: 'running' }],
      },
    }),
  });
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-refresh'));
  await waitFor(() =>
    expect(startStop.textContent).toContain(i18n.t('remoteWorkspace.server.actionStop')),
  );
  fireEvent.click(startStop);
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenLastCalledWith({
      workspaceId: 'ws-a',
      action: 'stop',
    }),
  );
});

it('reopens the same start progress after occupancy confirmation and shows the remote failure', async () => {
  vi.useFakeTimers();
  bridge.workspaceServerAction
    .mockResolvedValueOnce({ kind: 'rejected', code: 'WORKSPACE_NOT_OCCUPIED', message: null })
    .mockResolvedValueOnce({ kind: 'accepted', operationId: 'op-1' });
  const progress = { at: Date.now(), step: 'launch', percent: 30, text: 'Creating process zagent' };
  bridge.workspaceServerOperation
    .mockResolvedValueOnce({
      kind: 'operation',
      view: { operationId: 'op-1', state: 'running', progress, progressEvents: [progress], result: null },
    })
    .mockResolvedValueOnce({
      kind: 'operation',
      view: { operationId: 'op-1', state: 'failed', progress: null, progressEvents: [progress],
        result: null, errorZh: 'zagent exited with code 7' },
    });
  render(<ConfirmDialogProvider><RemoteWorkspaceAdminServer context={context()} visible compact /></ConfirmDialogProvider>);
  await act(async () => {});

  const dialogName = i18n.t('remoteWorkspace.server.mekaLogs.title');
  const dialog = () => within(screen.getByRole('dialog', { name: dialogName }));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionStart') }));
  expect(dialog().getByRole('tab', { name: i18n.t('remoteWorkspace.server.mekaLogs.startProgress') })).toBeTruthy();
  await act(async () => {});
  expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {
    name: i18n.t('remoteWorkspace.dialog.confirmOccupy.confirm'),
  }));
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });

  expect(dialog().getByRole('progressbar')).toHaveProperty('value', 30);
  fireEvent.click(dialog().getByRole('tab', { name: 'zagent' }));
  expect(dialog().getByRole('tabpanel').textContent).toBe(i18n.t('remoteWorkspace.server.mekaLogs.unavailable'));
  fireEvent.click(dialog().getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
  expect(screen.queryByRole('dialog', { name: dialogName })).toBeNull();

  const readCount = bridge.workspaceServerStatus.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
  expect(dialog().getByRole('tabpanel').textContent).toContain(progress.text);
  expect(bridge.workspaceServerStatus).toHaveBeenCalledTimes(readCount);
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });

  expect(dialog().getByRole('alert').textContent).toBe('zagent exited with code 7');
  expect(dialog().getByRole('tabpanel').textContent?.match(/Creating process zagent/gu)).toHaveLength(1);
  expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
  expect(bridge.workspaceServerAction.mock.calls).toEqual([
    [{ workspaceId: 'ws-a', action: 'start' }],
    [{ workspaceId: 'ws-a', action: 'start' }],
  ]);
});

it('shows an implicit build failure in start progress and never sends start', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready', status: serverStatus({ build: { ...STATUS.build!, head: 'previous-head' } }),
  });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-1', state: 'failed', progress: null, progressEvents: [],
      result: null, errorZh: 'Missing build dependency',
    },
  });
  render(<RemoteWorkspaceAdminServer context={context()} visible compact />);
  fireEvent.click(await screen.findByRole('button', { name: i18n.t('remoteWorkspace.server.actionStart') }));
  const dialog = screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.server.mekaLogs.title') });
  expect((await within(dialog).findByRole('alert')).textContent).toBe('Missing build dependency');
  expect(bridge.workspaceServerAction.mock.calls).toEqual([[{ workspaceId: 'ws-a', action: 'build' }]]);
});

const mekaLogServices = ['zbmaker', 'zplatform', 'zmaster'];

function mekaLogSnapshot(service: string, lines: string[], state: 'waiting' | 'ready' = 'ready', truncated = false): Extract<MekaWorkspaceServerLogsResult, { kind: 'ready' }> {
  return { kind: 'ready', services: mekaLogServices, selected: { service, lines, state, truncated } };
}

function mekaLogBridge(
  implementation: (input: MekaWorkspaceServerLogsRequest) => Promise<MekaWorkspaceServerLogsResult>,
  mekaCancel = vi.fn(async (_mekaRequestId: string) => {}),
) {
  setDataOwnerGeneration('owner-a', 1);
  const read = vi.fn(implementation);
  Object.assign(window, { electronAPI: { psbRemote: { ...bridge, mekaWorkspaceServerLogs: read, mekaCancelWorkspaceServerLogs: mekaCancel } } });
  return read;
}

function mekaLogRequest(workspaceId: string, service?: string, ownerGeneration = 1) {
  return expect.objectContaining({ workspaceId, ownerGeneration, mekaRequestId: expect.any(String), ...(service ? { service } : {}) });
}

function mekaOpenLogs() {
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
}

function mekaLogHttpBridge(fetch: (input: string, init: RequestInit) => Promise<Response>) {
  const api = createPsbApi({
    fetch, getAuthState: () => ({ isAuthenticated: true, dataOwnerId: getDataOwnerGeneration().dataOwnerId,
      ownerGeneration: getDataOwnerGeneration().generation,
      user: { id: 'member-a', membershipKind: 'org', orgSlug: 'xd' } } as AuthState),
    tokens: { getToken: async () => 'fixture-token', invalidate: vi.fn() },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
  });
  const mekaRequests = new Map<string, AbortController>();
  return mekaLogBridge(async (input) => {
    const mekaController = new AbortController();
    mekaRequests.set(input.mekaRequestId!, mekaController);
    try {
      return await api.mekaWorkspaceServerLogs(input, mekaController.signal);
    } finally {
      mekaRequests.delete(input.mekaRequestId!);
    }
  }, vi.fn(async (mekaRequestId) => { mekaRequests.get(mekaRequestId)?.abort(); }));
}

it.each(['confirm', 'cancel', 'late-denial'] as const)('re-reads a denied directory only after the startup occupancy decision is %s', async (scenario) => {
  vi.useFakeTimers();
  const read = mekaLogBridge(async () => ({ kind: 'ready', services: mekaLogServices, selected: null }));
  const first = Promise.withResolvers<MekaWorkspaceServerLogsResult>();
  read.mockReturnValueOnce(first.promise);
  if (scenario !== 'late-denial') first.resolve({ kind: 'failed', reason: 'not-occupied' });
  bridge.workspaceServerStatus.mockResolvedValueOnce({
    kind: 'ready', status: serverStatus({ build: { ...STATUS.build!, head: 'old-head' } }),
  });
  bridge.workspaceServerAction.mockResolvedValueOnce({ kind: 'rejected', code: 'WORKSPACE_NOT_OCCUPIED', message: null });
  render(<ConfirmDialogProvider><RemoteWorkspaceAdminServer context={context({ occupancy: {
    occupied: false, byMe: false, personName: '',
  } })} visible compact /></ConfirmDialogProvider>);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionStart') }));
  await act(async () => {});
  const prompt = within(screen.getByRole('alertdialog'));
  expect(read).toHaveBeenCalledExactlyOnceWith(mekaLogRequest('ws-a'));
  const decision = scenario === 'cancel' ? 'cancel' : 'confirm';
  fireEvent.click(prompt.getByRole('button', { name: i18n.t(`remoteWorkspace.dialog.confirmOccupy.${decision}`) }));
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  if (scenario === 'late-denial') {
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ kind: 'failed', reason: 'not-occupied' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  }

  if (decision === 'confirm') {
    expect(screen.getByRole('tab', { name: 'zbmaker' })).toBeTruthy();
    expect(screen.getByRole('tabpanel').textContent).toContain('build ok');
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    expect(bridge.workspaceServerAction.mock.calls.map(([request]) => request.action)).toEqual(['build', 'build', 'start']);
    expect(read.mock.calls).toEqual([[mekaLogRequest('ws-a')], [mekaLogRequest('ws-a')]]);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
    mekaOpenLogs();
    await act(async () => {});
    expect(screen.getByRole('tab', { name: 'zbmaker' })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(3);
  } else {
    expect(screen.queryByRole('tab', { name: 'zbmaker' })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(read).toHaveBeenCalledTimes(1);
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(bridge.workspaceServerAction.mock.calls.map(([request]) => request.action)).toEqual(['build']);
  }
});

it.each(['WORKSPACE_OCCUPIED_BY_OTHER', 'RELEASE_IN_PROGRESS', 'WORKSPACE_RESIDUAL_UNRESOLVED'])('removes visible logs when HTTP 409 reports %s', async (code) => {
  vi.useFakeTimers();
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const fetch = vi.fn()
    .mockResolvedValueOnce(json(200, { data: { supported: true, services: mekaLogServices, selected: null } }))
    .mockResolvedValueOnce(json(200, { data: { supported: true, services: mekaLogServices, selected: {
      service: 'zbmaker', lines: ['previous authorised output'], state: 'ready', truncated: false,
    } } }))
    .mockResolvedValueOnce(json(409, { error: { code: 'CONFLICT', details: { code } } }));
  mekaLogHttpBridge(fetch);
  await renderServer();
  mekaOpenLogs();
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
  await act(async () => {});
  expect(screen.getByText('previous authorised output')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.queryByText('previous authorised output')).toBeNull();
  expect(screen.getByText(i18n.t('remoteWorkspace.server.mekaLogs.denied'))).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('recovers a transient directory failure with bounded backoff and waits for the rate-limit deadline', async () => {
  vi.useFakeTimers();
  const retryAt = Date.now() + 45_000;
  const read = mekaLogBridge(async () => ({ kind: 'ready', services: mekaLogServices, selected: null }));
  read.mockResolvedValueOnce({ kind: 'failed', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'failed', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'failed', reason: 'rate-limited', retryAt });
  await renderServer();
  mekaOpenLogs();
  await act(async () => { await vi.advanceTimersByTimeAsync(3_999); });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(32_999); });
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByRole('tab', { name: 'zbmaker' })).toBeTruthy();
  expect(read.mock.calls).toEqual(Array.from({ length: 4 }, () => [mekaLogRequest('ws-a')]));
});

it('pauses on the native hidden broadcast and resumes only the selected service', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<MekaWorkspaceServerLogsResult>();
  const read = mekaLogBridge(async ({ service }) => service === undefined
    ? { kind: 'ready', services: mekaLogServices, selected: null } : mekaLogSnapshot(service, ['visible snapshot']));
  read.mockResolvedValueOnce({ kind: 'ready', services: mekaLogServices, selected: null }).mockReturnValueOnce(pending.promise);
  const listeners = new Set<(value: boolean) => void>();
  Object.assign(window.electronAPI, { onWindowHiddenChange: (listener: (value: boolean) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  } });
  const gate = installHiddenAnimationGate();
  const setHidden = (value: boolean) => listeners.forEach((listener) => listener(value));
  try {
    await renderServer();
    mekaOpenLogs();
    await act(async () => {});
    fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
    expect(read).toHaveBeenCalledTimes(2);
    act(() => setHidden(true));
    expect(document.visibilityState).toBe('visible');
    await act(async () => {
      pending.resolve(mekaLogSnapshot('zbmaker', ['hidden snapshot']));
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.queryByText('hidden snapshot')).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => setHidden(false));
    expect(screen.getByText('visible snapshot')).toBeTruthy();
    expect(read.mock.calls).toEqual([[mekaLogRequest('ws-a')], ...Array.from({ length: 2 }, () => [mekaLogRequest('ws-a', 'zbmaker')])]);
  } finally {
    act(() => setHidden(false));
    gate();
  }
});

it('reads the authoritative process list and replaces snapshots for the latest selected tab only', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<MekaWorkspaceServerLogsResult>();
  let platformReads = 0;
  const read = mekaLogBridge(async ({ service }) => {
    if (service === undefined) return { kind: 'ready', services: mekaLogServices, selected: null };
    if (service === 'zbmaker') return pending.promise;
    if (service !== 'zplatform') return mekaLogSnapshot(service, [], 'waiting');
    return ++platformReads === 1 ? mekaLogSnapshot(service, [], 'waiting')
      : platformReads === 2 ? mekaLogSnapshot(service, ['one', '<script>text only</script>'], 'ready', true)
        : mekaLogSnapshot(service, ['<script>text only</script>', 'three'], 'ready', true);
  });
  await renderServer();
  expect(read).not.toHaveBeenCalled();
  const open = () => fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
  open();
  await act(async () => {});
  const dialog = within(screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.server.mekaLogs.title') }));
  expect(dialog.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    i18n.t('remoteWorkspace.server.mekaLogs.startProgress'), ...mekaLogServices,
  ]);
  for (const tab of dialog.getAllByRole('tab')) {
    expect(tab.getAttribute('aria-controls')).toBe(tab.getAttribute('aria-selected') === 'true'
      ? dialog.getByRole('tabpanel').id : null);
  }
  expect(read.mock.calls).toEqual([[mekaLogRequest('ws-a')]]);
  fireEvent.click(dialog.getByRole('tab', { name: 'zbmaker' }));
  fireEvent.click(dialog.getByRole('tab', { name: 'zmaster' }));
  fireEvent.click(dialog.getByRole('tab', { name: 'zplatform' }));
  expect(read.mock.calls).toEqual([[mekaLogRequest('ws-a')], [mekaLogRequest('ws-a', 'zbmaker')],
    [mekaLogRequest('ws-a', 'zmaster')], [mekaLogRequest('ws-a', 'zplatform')]]);

  await act(async () => { pending.resolve(mekaLogSnapshot('zbmaker', ['stale output'])); });
  expect(dialog.getByRole('tabpanel').textContent).toBe(i18n.t('remoteWorkspace.server.mekaLogs.waiting'));
  expect(read).toHaveBeenLastCalledWith(mekaLogRequest('ws-a', 'zplatform'));

  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(dialog.getByRole('tabpanel').textContent).toBe('one\n<script>text only</script>');
  expect(dialog.getByRole('tabpanel').querySelector('script')).toBeNull();
  expect(dialog.getByText(i18n.t('remoteWorkspace.server.mekaLogs.truncated'))).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(dialog.getByRole('tabpanel').textContent).toBe('<script>text only</script>\nthree');

  fireEvent.click(dialog.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
  const closedCount = read.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(18_000); });
  expect(read).toHaveBeenCalledTimes(closedCount);
  open();
  await act(async () => {});
  expect(read).toHaveBeenLastCalledWith(mekaLogRequest('ws-a'));
  expect(read).toHaveBeenCalledTimes(closedCount + 1);
});

it('backs off transient log failures and clears the last snapshot when permission is revoked', async () => {
  vi.useFakeTimers();
  const read = mekaLogBridge(async () => ({ kind: 'ready', services: mekaLogServices, selected: null }));
  read.mockResolvedValueOnce({ kind: 'ready', services: mekaLogServices, selected: null })
    .mockResolvedValueOnce(mekaLogSnapshot('zplatform', ['last good line']))
    .mockResolvedValueOnce({ kind: 'failed', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'failed', reason: 'forbidden' });
  await renderServer();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zplatform' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(screen.getByText('last good line')).toBeTruthy();
  expect(screen.getByText(i18n.t('remoteWorkspace.server.mekaLogs.readFailed'))).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(3_999); });
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.queryByText('last good line')).toBeNull();
  expect(screen.getByText(i18n.t('remoteWorkspace.server.mekaLogs.denied'))).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(18_000); });
  expect(read).toHaveBeenCalledTimes(4);
});

it('stops log reads and shows the legacy state after the old PSB Bearer allowlist rejects the log route', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => new Response(JSON.stringify({
    error: { code: 'FORBIDDEN', message: '这个 Cindy 身份不能访问该接口。' },
  }), { status: 403 }));
  const read = mekaLogHttpBridge(fetch);
  await renderServer();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zagent' }));
  expect(screen.getByRole('tabpanel').textContent).toBe(i18n.t('remoteWorkspace.server.mekaLogs.unavailable'));
  await act(async () => { await vi.advanceTimersByTimeAsync(18_000); });
  expect(read.mock.calls).toEqual([[mekaLogRequest('ws-a')]]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(['close', 'workspace', 'owner'] as const)('discards in-flight service logs across the %s boundary', async (boundary) => {
  vi.useFakeTimers();
  const old = Promise.withResolvers<MekaWorkspaceServerLogsResult>();
  let serviceReads = 0;
  const read = mekaLogBridge(async ({ service }) => {
    if (service === undefined) return { kind: 'ready', services: mekaLogServices, selected: null };
    return ++serviceReads === 1 ? old.promise : mekaLogSnapshot(service, ['current output']);
  });
  const view = await renderServer();
  const openService = async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
    await act(async () => {});
    fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
    await act(async () => {});
  };
  await openService();
  if (boundary === 'workspace') view.rerender(<RemoteWorkspaceAdminServer visible context={context({ workspaceId: 'ws-b' })} />);
  else if (boundary === 'owner') act(() => setDataOwnerGeneration('owner-b'));
  else fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
  await act(async () => {});
  if (boundary === 'close') {
    mekaOpenLogs();
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('tab', { name: 'zbmaker' })).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith(mekaLogRequest('ws-a'));
    fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
    await act(async () => {});
  } else await openService();
  expect(screen.getByRole('tabpanel').textContent).toBe('current output');

  await act(async () => { old.resolve(mekaLogSnapshot('zbmaker', ['previous scope output'])); });
  expect(screen.getByRole('tabpanel').textContent).toBe('current output');
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(read.mock.calls).toHaveLength(5);
  expect(read).toHaveBeenLastCalledWith(mekaLogRequest(boundary === 'workspace' ? 'ws-b' : 'ws-a', 'zbmaker', boundary === 'owner' ? 2 : 1));
});

it.each(['close', 'service', 'workspace', 'owner'] as const)('aborts PSB fetch when logs cross the %s boundary', async (boundary) => {
  let mekaFetchSignal: AbortSignal | null | undefined;
  const mekaFetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (!mekaFetchSignal && new URL(_url).searchParams.get('service') === 'zbmaker') {
      mekaFetchSignal = init.signal;
      return await new Promise<Response>((_resolve, reject) =>
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }));
    }
    const service = new URL(_url).searchParams.get('service');
    return new Response(JSON.stringify({ data: { supported: true, services: mekaLogServices,
      selected: service ? { service, lines: [], state: 'waiting', truncated: false } : null } }));
  });
  mekaLogHttpBridge(mekaFetch);
  const view = await renderServer();
  mekaOpenLogs();
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
  await act(async () => {});
  expect(mekaFetchSignal?.aborted).toBe(false);
  if (boundary === 'service') fireEvent.click(screen.getByRole('tab', { name: 'zplatform' }));
  else if (boundary === 'workspace') view.rerender(<RemoteWorkspaceAdminServer visible context={context({ workspaceId: 'ws-b' })} />);
  else if (boundary === 'owner') act(() => setDataOwnerGeneration('owner-b'));
  else fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
  expect(mekaFetchSignal?.aborted).toBe(true);
  await act(async () => {});
});

it.each(['new-service', 'empty', 'stale-default'] as const)('refreshes a removed service directory once (%s)', async (scenario) => {
  vi.useFakeTimers();
  const mekaUpdatedServices = scenario === 'empty' ? [] : ['zplatform'];
  const mekaRead = mekaLogBridge(async () => ({ kind: 'failed', reason: 'unknown-service' }));
  mekaRead.mockResolvedValueOnce({ kind: 'ready', services: mekaLogServices, selected: null })
    .mockResolvedValueOnce({ kind: 'failed', reason: 'unknown-service' })
    .mockResolvedValueOnce({ kind: 'ready', services: mekaUpdatedServices, selected: null })
    .mockResolvedValueOnce(scenario === 'new-service'
      ? { ...mekaLogSnapshot('zplatform', ['new service output']), services: mekaUpdatedServices }
      : { kind: 'failed', reason: 'unknown-service' });
  await renderServer();
  mekaOpenLogs();
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
  await act(async () => {});
  expect(screen.queryByRole('tab', { name: 'zbmaker' })).toBeNull();
  if (scenario === 'new-service') {
    expect(screen.getByRole('tab', { name: 'zplatform' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('new service output')).toBeTruthy();
  } else {
    expect(screen.getByText(i18n.t(scenario === 'empty' ? 'remoteWorkspace.server.mekaLogs.noServices' : 'remoteWorkspace.server.mekaLogs.readFailed'))).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  }
  expect(mekaRead.mock.calls.map(([input]) => input.service)).toEqual(
    scenario === 'empty' ? [undefined, 'zbmaker', undefined] : [undefined, 'zbmaker', undefined, 'zplatform']);
});

it('allows one more directory recovery after the user selects another service', async () => {
  vi.useFakeTimers();
  const mekaUnknown = { kind: 'failed', reason: 'unknown-service' } as const;
  const mekaRead = mekaLogBridge(async () => mekaUnknown);
  mekaRead.mockResolvedValueOnce({ kind: 'ready', services: mekaLogServices, selected: null })
    .mockResolvedValueOnce(mekaUnknown)
    .mockResolvedValueOnce({ kind: 'ready', services: ['zplatform', 'zmaster'], selected: null })
    .mockResolvedValueOnce(mekaUnknown)
    .mockResolvedValueOnce(mekaUnknown)
    .mockResolvedValueOnce({ kind: 'ready', services: [], selected: null });
  await renderServer();
  mekaOpenLogs();
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'zbmaker' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(mekaRead.mock.calls.map(([input]) => input.service)).toEqual([undefined, 'zbmaker', undefined, 'zplatform']);
  expect(screen.getByText(i18n.t('remoteWorkspace.server.mekaLogs.readFailed'))).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: 'zmaster' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(mekaRead.mock.calls.map(([input]) => input.service))
    .toEqual([undefined, 'zbmaker', undefined, 'zplatform', 'zmaster', undefined]);
  expect(screen.getByText(i18n.t('remoteWorkspace.server.mekaLogs.noServices'))).toBeTruthy();
});

it.each(['workspace', 'owner', 'unmount'] as const)('dismisses an old occupancy prompt on %s change', async (boundary) => {
  vi.useFakeTimers();
  bridge.workspaceServerAction.mockResolvedValueOnce({ kind: 'rejected', code: 'WORKSPACE_NOT_OCCUPIED', message: null });
  const tree = (current?: PsbWorkspaceAdminContext) => (
    <ConfirmDialogProvider>
      {current ? <RemoteWorkspaceAdminServer visible compact context={current} /> : null}
    </ConfirmDialogProvider>
  );
  const view = render(tree(context()));
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionStart') }));
  await act(async () => {});
  expect(screen.getByRole('alertdialog')).toBeTruthy();

  if (boundary === 'workspace') view.rerender(tree(context({ workspaceId: 'ws-b', title: 'Workspace B' })));
  else if (boundary === 'owner') act(() => setDataOwnerGeneration('owner-b'));
  else view.rerender(tree());
  await act(async () => { await vi.advanceTimersByTimeAsync(250); });

  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
  expect(bridge.workspaceServerAction.mock.calls).toEqual([[{ workspaceId: 'ws-a', action: 'start' }]]);

  if (boundary !== 'unmount') {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.mekaLogs.action') }));
    expect(screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.server.mekaLogs.title') }).textContent)
      .toContain(i18n.t('remoteWorkspace.server.mekaLogs.noStart'));
  }
});

it('disables start/stop while building or while an operation is in flight', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({ state: 'building' }),
  });
  await renderServer();
  const button = screen.getByTestId('remote-workspace-admin-server-start-stop');
  expect(button).toHaveProperty('disabled', true);

  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: STATUS });
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-refresh'));
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  bridge.workspaceServerOperation.mockReturnValue(new Promise(() => {}));
  fireEvent.click(button);
  await waitFor(() => expect(button).toHaveProperty('disabled', true));
});

it('confirms occupancy and retries a write exactly once after PSB_WORKSPACE_NOT_OCCUPIED', async () => {
  bridge.workspaceServerAction
    .mockResolvedValueOnce({
      kind: 'rejected',
      code: 'WORKSPACE_NOT_OCCUPIED',
      message: '这个工作区还没有被占用',
    })
    .mockResolvedValueOnce({ kind: 'accepted', operationId: 'op-1' });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-1',
      state: 'succeeded',
      progress: null,
      progressEvents: [],
      result: { action: 'build', status: STATUS, resultZh: '构建完成', errorZh: null },
      errorCode: null,
      errorZh: null,
    },
  });
  await renderServer({
    context: context({ occupancy: { occupied: false, byMe: false, personName: '' } }),
  });
  expect(screen.getByText(i18n.t('remoteWorkspace.server.unoccupiedHint'))).toBeTruthy();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-build'));
  await waitFor(() => expect(bridge.workspaceServerAction).toHaveBeenCalledTimes(2));
  expect(confirmDialogMock.confirm).toHaveBeenCalledTimes(1);
  expect(bridge.occupyWorkspace).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-a' });
});

it('keeps configuration editable only while stopped and submits the form values', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({ state: 'running' }),
  });
  await renderServer();
  expect(screen.getByTestId('remote-workspace-admin-server-configure')).toHaveProperty(
    'disabled',
    true,
  );

  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: STATUS });
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-refresh'));
  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-server-configure')).toHaveProperty(
      'disabled',
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-configure'));
  const portInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldAgentPort'));
  expect((portInput as HTMLInputElement).readOnly).toBe(true);
  bridge.workspaceServerAction.mockResolvedValue({ kind: 'accepted', operationId: 'op-config' });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-config',
      state: 'succeeded',
      progress: null,
      progressEvents: [],
      result: {
        action: 'configure',
        status: { ...STATUS, config: { ...STATUS.config!, agentPort: 9100 } },
        resultZh: '已保存',
        errorZh: null,
      },
      errorCode: null,
      errorZh: null,
    },
  });
  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionSaveConfig') }),
  );
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      action: 'configure',
      config: {
        agentPort: 9000,
        // Redis 密码界面已移除；空串 = 保留现有密码。
        redis: { host: '127.0.0.1', port: 13000, password: '' },
        datapath: '/workspace/saga2_json',
        group: 'ws-a',
      },
    }),
  );
});

it('removes the Redis port/password fields and keeps the single Redis address editable', async () => {
  await renderServer();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-configure'));
  expect(screen.queryByLabelText(i18n.t('remoteWorkspace.server.fieldRedisPort'))).toBeNull();
  expect(screen.queryByLabelText(i18n.t('remoteWorkspace.server.fieldRedisPassword'))).toBeNull();
  const redisInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldRedisAddress'));
  expect((redisInput as HTMLInputElement).value).toBe('127.0.0.1:13000');
  fireEvent.change(redisInput, { target: { value: '172.25.135.168:1040' } });
  expect((redisInput as HTMLInputElement).value).toBe('172.25.135.168:1040');
});

it('starts without config and shows remote defaults instead of local values', async () => {
  const unconfigured = serverStatus({ state: 'not-configured', config: null });
  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: unconfigured });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-1', state: 'failed', progress: null, progressEvents: [],
      result: { action: 'start', status: unconfigured, resultZh: null, errorZh: 'Default configuration was not generated' },
      errorZh: 'Default configuration was not generated',
    },
  });
  await renderServer();
  const startStop = screen.getByTestId('remote-workspace-admin-server-start-stop');
  expect(startStop).toHaveProperty('disabled', false);
  fireEvent.click(startStop);
  fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceExecution.close') }));
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      action: 'start',
    }),
  );
  expect(
    bridge.workspaceServerAction.mock.calls.some(([request]) => request.action === 'build'),
  ).toBe(false);

  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-server-configure')).toHaveProperty(
      'disabled',
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-configure'));
  const portInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldAgentPort'));
  expect((portInput as HTMLInputElement).value).toBe('');
  expect((portInput as HTMLInputElement).placeholder).toBe(
    i18n.t('remoteWorkspace.server.fieldAgentPortReadonlyHint'),
  );
  expect((portInput as HTMLInputElement).readOnly).toBe(true);
  const redisInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldRedisAddress'));
  expect((redisInput as HTMLInputElement).value).toBe('');
  expect((redisInput as HTMLInputElement).placeholder).toBe(
    i18n.t('remoteWorkspace.server.fieldRedisAddressHint'),
  );
  const datapathInput = screen.getByLabelText(i18n.t('remoteWorkspace.server.fieldDatapath'));
  expect((datapathInput as HTMLInputElement).value).toBe('');
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionSaveConfig') }),
  ).toHaveProperty('disabled', true);
});

it('keeps the form open and skips the success toast when configure reports a user-level failure', async () => {
  await renderServer();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-configure'));
  bridge.workspaceServerAction.mockResolvedValue({ kind: 'accepted', operationId: 'op-failed' });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-failed',
      state: 'succeeded',
      progress: null,
      progressEvents: [],
      result: {
        action: 'configure',
        status: serverStatus({ state: 'failed', reasonZh: '端口被占用' }),
        resultZh: '配置未保存。',
        errorZh: '端口被占用',
      },
      errorCode: null,
      errorZh: null,
    },
  });
  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.server.actionSaveConfig') }),
  );
  await waitFor(() => expect(bridge.workspaceServerOperation).toHaveBeenCalled());
  expect(await screen.findByTestId('remote-workspace-admin-server-config-form')).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
});

it('writes the Unity address with the configured agent port', async () => {
  await renderServer();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-server-unity'));
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      action: 'set-unity-address',
      address: '127.0.0.1:9000',
    }),
  );
});

it('keeps temporary status failures in toast and preserves the last status', async () => {
  bridge.workspaceServerStatus
    .mockResolvedValueOnce({ kind: 'ready', status: STATUS })
    .mockResolvedValueOnce({ kind: 'unavailable' });
  vi.useFakeTimers();
  await renderServer();
  expect(screen.getByTestId('remote-workspace-admin-server')).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.server.readFailed'));
  expect(screen.getByTestId('remote-workspace-admin-server-fact-port').textContent).toBe('9000');
});

it('has every server i18n key in the active locale', async () => {
  const keys = [
    'remoteWorkspace.server.title',
    'remoteWorkspace.server.statusNotConfigured',
    'remoteWorkspace.server.statusStopped',
    'remoteWorkspace.server.statusStarting',
    'remoteWorkspace.server.statusRunning',
    'remoteWorkspace.server.statusStopping',
    'remoteWorkspace.server.statusBuilding',
    'remoteWorkspace.server.statusFailed',
    'remoteWorkspace.server.statusUnsupported',
    'remoteWorkspace.server.emptyUnavailableTitle',
    'remoteWorkspace.server.emptyUnsupportedTitle',
    'remoteWorkspace.server.emptyLoadFailedTitle',
    'remoteWorkspace.server.emptyStaleTitle',
    'remoteWorkspace.server.actionBuild',
    'remoteWorkspace.server.actionStart',
    'remoteWorkspace.server.actionStop',
    'remoteWorkspace.server.actionConfigure',
    'remoteWorkspace.server.actionSaveConfig',
    'remoteWorkspace.server.actionCancelConfig',
    'remoteWorkspace.server.actionWriteUnity',
    'remoteWorkspace.server.fieldAgentPort',
    'remoteWorkspace.server.fieldRedisHost',
    'remoteWorkspace.server.fieldRedisPort',
    'remoteWorkspace.server.fieldRedisPassword',
    'remoteWorkspace.server.fieldRedisPasswordClear',
    'remoteWorkspace.server.fieldDatapath',
    'remoteWorkspace.server.validationPort',
    'remoteWorkspace.server.validationRedisHost',
    'remoteWorkspace.server.validationRedisPort',
    'remoteWorkspace.server.configRequiresStop',
    'remoteWorkspace.server.configSaved',
    'remoteWorkspace.server.operationTitle',
    'remoteWorkspace.server.operationRequested',
    'remoteWorkspace.server.operationRunning',
    'remoteWorkspace.server.operationSucceeded',
    'remoteWorkspace.server.operationFailed',
    'remoteWorkspace.server.operationCancelled',
    'remoteWorkspace.server.operationUnknown',
    'remoteWorkspace.server.operationReadFailed',
    'remoteWorkspace.server.operationMissingId',
    'remoteWorkspace.server.unityWritten',
    'remoteWorkspace.server.unityDisabledNoPort',
    'remoteWorkspace.server.unityDisabledNoProject',
    'remoteWorkspace.server.staleHint',
    'remoteWorkspace.server.unoccupiedHint',
    'remoteWorkspace.server.readFailed',
  ];
  for (const key of keys) expect(i18n.t(key)).not.toBe(key);
});
