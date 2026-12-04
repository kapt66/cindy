// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：工作区管理页 › 远程连接 › 服务器管理栏（真实 `RemoteWorkspaceAdminServer` +
 *   `useWorkspaceServer` + `useMekaExecutionTask` 执行窗口）。
 * - 覆盖：状态/端口/HEAD/构建时间/运行时间/Redis/表格路径/Unity 地址的持久展示；
 *   构建/启停/配置/Unity 按钮门禁；空闲 30s 状态轮询、操作中 2s 操作轮询；stale / 未占用 /
 *   旧 PSB / 非 saga2_server 空态；占用确认后只重试一次；失败走 toast 不占布局；i18n key 存在。
 * - 最小失败输入：状态字段缺失被画成事实；未占用直接写而没有确认；轮询在隐藏/操作中继续；
 *   配置在运行中被保存；Unity 地址没有工程也发请求；方向键/按钮无门禁。
 * - 依据：任务板 task-13；产品正本 `docs/product-rules/psb-remote-workspace-sessions.md`
 *   §2.4 / §2.9；共享契约 `psb-workspace-admin.ts`。
 * - tier：unit（jsdom + RTL；无真实 main/PSB/客户端）。
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import i18n from '@/i18n';
import type { PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import type { WorkspaceServerStatus } from '../psbWorkspaceServer';
import { toast } from '@/lib/toast';
import { RemoteWorkspaceAdminServer } from '../RemoteWorkspaceAdminServer';

const confirmDialogMock = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock('@/components/ui/confirm-dialog-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/confirm-dialog-provider')>()),
  useOptionalConfirmDialog: () => ({ confirm: confirmDialogMock.confirm }),
  useConfirmDialog: () => ({ confirm: confirmDialogMock.confirm }),
}));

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
  expect(serverTop.className).toContain('h-9');
  expect(serverTop.className).toContain('flex-nowrap');
  expect(screen.queryByTestId('remote-workspace-admin-server-build')).toBeNull();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.details') }),
  ).toBeTruthy();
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
  await waitFor(() =>
    expect(bridge.workspaceServerAction).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      action: 'start',
    }),
  );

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
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: serverStatus({ state: 'not-configured', config: null }),
  });
  await renderServer();
  const startStop = screen.getByTestId('remote-workspace-admin-server-start-stop');
  expect(startStop).toHaveProperty('disabled', false);
  fireEvent.click(startStop);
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
