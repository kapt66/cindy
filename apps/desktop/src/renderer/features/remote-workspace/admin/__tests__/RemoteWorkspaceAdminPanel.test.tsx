// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import i18n from '@/i18n';
import type { TabKindHostContext } from '@/features/right-sidebar/types';
import type {
  PsbWorkspaceAdminContext,
  PsbWorkspaceAdminStreamStatus,
} from '../../../../../shared/psb-workspace-admin';
import type { WorkspaceVcsNotice } from '../../../../../shared/psb-workspace-vcs';
import {
  psbStreamCursorKeyword,
  type PsbStreamCursorShape,
} from '../../../../../shared/psb-remote-workspace';
import { toast } from '@/lib/toast';
import { resetWorkspaceVcsNoticeStoreForTest } from '../../vcs/vcsNoticeStore';
import { createMekaRemoteTaskFixture, mekaTaskRecord } from '../../operations/__tests__/mekaRemoteTaskFixture';
import { RemoteWorkspaceAdminPanel } from '../RemoteWorkspaceAdminPanel';
import { PSB_STREAM_FRAME_FLAG_KEYFRAME, PSB_STREAM_FRAME_TYPE } from '../../stream/psbStreamFrame';

const playerMock = vi.hoisted(() => ({
  drawImage: vi.fn(),
  dispose: vi.fn(),
  clear: vi.fn(),
  createCount: 0,
  stats: {
    codec: 'avc1.42E01E' as string | null,
    queueDepth: 0,
    droppedFrames: 0,
    decodeLatencyAvgMs: null as number | null,
    decodeLatencyP95Ms: null as number | null,
  },
}));

vi.mock('../../stream/psbStreamPlayer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stream/psbStreamPlayer')>();
  return {
    ...actual,
    createPsbStreamPlayer: (...args: Parameters<typeof actual.createPsbStreamPlayer>) => {
      const player = actual.createPsbStreamPlayer(...args);
      if (!player) return null;
      playerMock.createCount += 1;
      return {
        ...player,
        dispose: () => {
          playerMock.dispose();
          player.dispose();
        },
        clear: () => {
          playerMock.clear();
          player.clear();
        },
        getStats: () => ({ ...playerMock.stats }),
      };
    },
  };
});

class MekaFixtureVideoDecoder {
  static current: MekaFixtureVideoDecoder | undefined;
  state = 'unconfigured';
  decodeQueueSize = 0;
  pendingPicture = false;

  constructor(private readonly init: VideoDecoderInit) {
    MekaFixtureVideoDecoder.current = this;
  }

  configure() {
    this.state = 'configured';
  }
  close() {
    this.state = 'closed';
    this.pendingPicture = false;
  }
  decode() {
    this.pendingPicture = true;
  }

  paint() {
    expect(this.pendingPicture).toBe(true);
    this.pendingPicture = false;
    this.init.output({ displayWidth: 1920, displayHeight: 1080, close() {} } as VideoFrame);
  }
}

vi.mock('@/components/ui/popover', async () => {
  const React = await import('react');
  const ReactDOM = await import('react-dom');
  const PopoverState = React.createContext<{
    open: boolean;
    onOpenChange?: (open: boolean) => void;
  }>({ open: false });
  return {
    Popover: ({
      children,
      open = false,
      onOpenChange,
    }: {
      children: React.ReactNode;
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
    }) => <PopoverState.Provider value={{ open, onOpenChange }}>{children}</PopoverState.Provider>,
    PopoverTrigger: ({ children }: { children: React.ReactNode }) => {
      const state = React.useContext(PopoverState);
      const child = children as React.ReactElement<{ onClick?: React.MouseEventHandler }>;
      return React.cloneElement(child, {
        onClick: (event) => {
          child.props.onClick?.(event);
          state.onOpenChange?.(!state.open);
        },
      });
    },
    PopoverContent: ({ children }: { children: React.ReactNode; portalContainer?: unknown }) => {
      const state = React.useContext(PopoverState);
      if (!state.open) return null;
      return ReactDOM.createPortal(
        <div data-testid="remote-workspace-admin-details-overlay">{children}</div>,
        document.body,
      );
    },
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

const confirmDialogMock = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock('@/components/ui/confirm-dialog-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/confirm-dialog-provider')>()),
  useConfirmDialog: () => ({ confirm: confirmDialogMock.confirm }),
  useOptionalConfirmDialog: () => ({ confirm: confirmDialogMock.confirm }),
}));

const STREAM_ACTIVE: PsbWorkspaceAdminStreamStatus = {
  capability: true,
  active: true,
  width: 1920,
  height: 1080,
  fps: 30,
  encoder: 'avc1.42E01E',
  lastErrorZh: null,
  desktopSession: 'running',
  reasonCode: null,
};

const CURSOR_SHAPE: PsbStreamCursorShape = {
  serial: 2,
  width: 32,
  height: 32,
  xhot: 5,
  yhot: 2,
  imageBase64: 'iVBORw0KGgo',
  name: 'text',
};

function context(patch: Partial<PsbWorkspaceAdminContext> = {}): PsbWorkspaceAdminContext {
  return {
    workspaceId: 'ws-a',
    mekaClientId: 'machine-a',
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

function staleContext(patch: Partial<PsbWorkspaceAdminContext> = {}): PsbWorkspaceAdminContext {
  return context({
    stale: true,
    availability: 'unavailable',
    staleReason: 'list-failed',
    snapshotSavedAt: '2026-11-26T00:00:00.000Z',
    viewerSessionId: null,
    desktopSession: null,
    reasonCode: null,
    lastErrorZh: '连不上 PSB',
    occupancy: { occupied: false, byMe: false, personName: '' },
    ...patch,
  });
}

const mekaTasks = createMekaRemoteTaskFixture();
const bridge = {
  ...mekaTasks.bridge,
  adminContext: vi.fn(),
  onAdminContextChanged: vi.fn(),
  adminStreamStart: vi.fn(),
  adminStreamStop: vi.fn(),
  adminStreamStatus: vi.fn(),
  onAdminStreamEvent: vi.fn(),
  occupyWorkspace: vi.fn(),
  releaseWorkspace: vi.fn(),
  readMekaWorkspaceRelease: vi.fn(),
  releaseMekaWorkspaceWithTeardown: vi.fn(),
  openWebWorkspace: vi.fn(),
  adminStreamInput: vi.fn(),
  setAdminStreamCaptureActive: vi.fn(),
  sessionStatus: vi.fn(),
  workspaceVcsNotice: vi.fn(),
  onWorkspaceVcsNotice: vi.fn(),
  runWorkspaceVcsAction: vi.fn(),
  workspaceServerStatus: vi.fn(),
  workspaceServerAction: vi.fn(),
  workspaceServerOperation: vi.fn(),
  updateWorkspaceNote: vi.fn(),
  unityPlaymode: vi.fn(),
};

let pushContext:
  | ((event: { context: PsbWorkspaceAdminContext | null; localSessionId?: string | null }) => void)
  | null = null;
const streamEventHandlers = new Set<(event: unknown) => void>();

function pushStreamEvent(event: unknown): void {
  for (const handler of [...streamEventHandlers]) handler(event);
}

const vcsNoticeHandlers = new Set<(event: unknown) => void>();

function pushVcsNotice(notice: WorkspaceVcsNotice | null, workspaceId = 'ws-a'): void {
  for (const handler of [...vcsNoticeHandlers]) {
    handler({ workspaceId, operation: 'occupy', notice });
  }
}

const VCS_ADVISORY: WorkspaceVcsNotice = {
  code: 'WORKSPACE_VCS_DIRTY',
  advisory: true,
  messageZh: '检测到未提交修改（1 个检出）',
  dirty: true,
  projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
  actions: [
    {
      kind: 'inspect-vcs',
      method: 'GET',
      path: '/api/cindy/remote/workspaces/ws-a/vcs',
      descriptionZh: '查看未提交修改详情',
    },
    {
      kind: 'clean-workspace',
      method: 'POST',
      path: '/api/cindy/remote/workspaces/ws-a/vcs/revert',
      body: { projectIds: [1], confirm: 'revert' },
      descriptionZh: '一键清理',
    },
    { kind: 'continue', descriptionZh: '忽略提示，继续使用工作区' },
  ],
};

let fullscreenElement: Element | null = null;
function rememberFullscreenElement(element: Element | null): void {
  fullscreenElement = element;
}
const requestFullscreen = vi.fn(function (this: HTMLElement) {
  rememberFullscreenElement(this);
  return Promise.resolve();
});
const exitFullscreen = vi.fn(function () {
  fullscreenElement = null;
  return Promise.resolve();
});

function ctx(sessionId: string, remoteHostId: string | null): TabKindHostContext {
  return {
    tabId: 'tab-admin',
    sessionId,
    workdir: '',
    remoteHostId,
    patchState: () => {},
    onVisibilityChange: () => {},
    setCloseInterceptor: () => () => {},
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mekaTasks.clear();
  bridge.mekaTaskDispatch.mockReset().mockImplementation(async (input) => ({
    task: mekaTaskRecord(input, { state: 'succeeded' }), attached: false,
  }));
  MekaFixtureVideoDecoder.current = undefined;
  vi.stubGlobal('VideoDecoder', MekaFixtureVideoDecoder);
  vi.stubGlobal('EncodedVideoChunk', class {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: playerMock.drawImage,
  } as unknown as CanvasRenderingContext2D);
  confirmDialogMock.confirm.mockReset();
  confirmDialogMock.confirm.mockResolvedValue(true);
  pushContext = null;
  streamEventHandlers.clear();
  vcsNoticeHandlers.clear();
  resetWorkspaceVcsNoticeStoreForTest();
  fullscreenElement = null;
  playerMock.createCount = 0;
  playerMock.stats = {
    codec: 'avc1.42E01E',
    queueDepth: 0,
    droppedFrames: 0,
    decodeLatencyAvgMs: null,
    decodeLatencyP95Ms: null,
  };
  bridge.adminContext.mockResolvedValue({ context: context() });
  bridge.adminStreamStatus.mockResolvedValue({
    status: { ...STREAM_ACTIVE, active: false, desktopSession: null },
  });
  bridge.adminStreamStart.mockResolvedValue({
    status: STREAM_ACTIVE,
    workspaceId: 'ws-a',
    viewerSessionId: 'viewer-a',
  });
  bridge.adminStreamStop.mockResolvedValue(undefined);
  bridge.adminStreamInput.mockResolvedValue(undefined);
  bridge.setAdminStreamCaptureActive.mockResolvedValue(undefined);
  bridge.occupyWorkspace.mockResolvedValue({ workspace: {} });
  bridge.releaseWorkspace.mockResolvedValue({ workspace: {} });
  bridge.openWebWorkspace.mockResolvedValue(undefined);
  bridge.workspaceVcsNotice.mockResolvedValue({ workspaceId: 'ws-a', notice: null });
  bridge.onWorkspaceVcsNotice.mockImplementation((handler: (event: unknown) => void) => {
    vcsNoticeHandlers.add(handler);
    return () => {
      vcsNoticeHandlers.delete(handler);
    };
  });
  bridge.runWorkspaceVcsAction.mockResolvedValue({
    workspaceId: 'ws-a',
    kind: 'clean-workspace',
    accepted: true,
    operationId: 'op-1',
    data: null,
  });
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
      supported: false,
      state: 'unsupported',
      checkout: null,
      config: null,
      build: null,
      runtime: null,
      unity: null,
      reasonZh: '这个工作区没有 saga2_server 检出。',
    },
  });
  bridge.onAdminContextChanged.mockImplementation(
    (
      handler: (event: {
        context: PsbWorkspaceAdminContext | null;
        localSessionId?: string | null;
      }) => void,
    ) => {
      pushContext = handler;
      return () => {};
    },
  );
  bridge.onAdminStreamEvent.mockImplementation((handler: (event: unknown) => void) => {
    streamEventHandlers.add(handler);
    return () => {
      streamEventHandlers.delete(handler);
    };
  });
  Object.assign(window, {
    electronAPI: { psbRemote: bridge as unknown as Record<string, unknown> },
  });
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value: requestFullscreen,
  });
  Object.defineProperty(document, 'exitFullscreen', {
    configurable: true,
    value: exitFullscreen,
  });
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => fullscreenElement,
  });
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
  delete (document as { exitFullscreen?: unknown }).exitFullscreen;
});

function mekaStreamDialog() {
  return screen.getByRole('dialog', { name: i18n.t('remoteWorkspace.session.start') });
}

async function closeMekaStreamDialog() {
  await act(async () => {
    fireEvent.click(
      within(mekaStreamDialog()).getByRole('button', {
        name: /Close/,
      }),
    );
  });
  expect(
    screen.queryByRole('dialog', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeNull();
}

function pushMekaDecodedFrame(size = 64) {
  if (MekaFixtureVideoDecoder.current?.state !== 'configured') {
    const config = new Uint8Array([
      PSB_STREAM_FRAME_TYPE.config,
      0,
      0,
      1,
      1,
      0x64,
      0,
      0x1f,
      0xff,
      0xe1,
      0,
    ]);
    pushStreamEvent({ type: 'frame', sessionId: 'viewer-a', payload: config.buffer });
  }
  const frame = new Uint8Array(size);
  new DataView(frame.buffer).setUint32(4, size - 8);
  frame.set([PSB_STREAM_FRAME_TYPE.video, PSB_STREAM_FRAME_FLAG_KEYFRAME, 0, 2]);
  frame[8] = 0x65;
  pushStreamEvent({ type: 'frame', sessionId: 'viewer-a', payload: frame.buffer });
  const decoder = MekaFixtureVideoDecoder.current;
  expect(decoder?.state).toBe('configured');
  decoder?.paint();
}

async function renderPanel(input?: {
  sessionId?: string;
  active?: boolean;
  shellVisible?: boolean;
  keepDefaultCategory?: boolean;
}) {
  const view = render(
    <RemoteWorkspaceAdminPanel
      state={{}}
      ctx={ctx(input?.sessionId ?? 'local-a', 'psb:psb-a')}
      active={input?.active ?? true}
      shellVisible={input?.shellVisible ?? true}
    />,
  );
  await act(async () => {});
  if (!input?.keepDefaultCategory) {
    await act(async () => {
      fireEvent.click(
        screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
      );
    });
  }
  return view;
}

async function flushInput(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
}

function stubCanvasGeometry(
  canvas: HTMLCanvasElement,
  size: { width: number; height: number; displayWidth: number; displayHeight: number },
): void {
  canvas.width = size.width;
  canvas.height = size.height;
  Object.defineProperty(canvas, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: size.displayWidth,
      height: size.displayHeight,
      right: size.displayWidth,
      bottom: size.displayHeight,
      toJSON: () => ({}),
    }),
  });
}

it('renders the workspace header as one compact left-aligned line with right-aligned actions', async () => {
  await renderPanel();
  const line = screen.getByTestId('remote-workspace-admin-workspace-line');
  const info = screen.getByTestId('remote-workspace-admin-workspace-info');
  const name = screen.getByTestId('remote-workspace-admin-workspace-name');
  const meta = screen.getByTestId('remote-workspace-admin-workspace-meta');
  const occupancy = screen.getByTestId('remote-workspace-admin-workspace-occupancy');
  expect(info.children[0]).toBe(name);
  expect(info.children[1]).toBe(meta);
  expect(info.children[2]).toBe(occupancy);
  expect(screen.queryByTestId('remote-workspace-admin-workspace-directory')).toBeNull();
  const actions = screen.getByTestId('remote-workspace-admin-actions');
  expect(within(line).getByTestId('remote-workspace-admin-actions')).toBe(actions);
  expect(name.textContent).toBe('proj-a');
  expect(meta.textContent).toBe('Saga2 · Machine A');
  expect(occupancy.textContent).toBe(
    i18n.t('remoteWorkspace.admin.occupancyValue', {
      value: i18n.t('remoteWorkspace.admin.occupancySelfValue', { name: 'Me' }),
    }),
  );
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionRelease') }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOpenWeb') }),
  ).toBeTruthy();
});

it('omits the template segment from the header when PSB has no template title', async () => {
  bridge.adminContext.mockResolvedValue({ context: context({ templateTitle: null }) });
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-workspace-meta').textContent).toBe('Machine A');
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
});

it('keeps the category navigation as one tablist inside a dedicated nav row', async () => {
  await renderPanel();
  const nav = screen.getByTestId('remote-workspace-admin-categories');
  const track = screen.getByRole('tablist');
  expect(within(nav).getByRole('tablist')).toBe(track);
  expect(within(nav).getAllByRole('tab')).toHaveLength(3);
});

it('opens Overview first, keeps the three tabs in order and leaves streaming explicit', async () => {
  await renderPanel({ keepDefaultCategory: true });
  const [overview, versionControl, connection] = screen.getAllByRole('tab');
  expect([overview, versionControl, connection].map((tab) => tab.textContent)).toEqual([
    i18n.t('remoteWorkspace.admin.categories.mekaOverview'),
    i18n.t('remoteWorkspace.admin.categories.versionControl'),
    i18n.t('remoteWorkspace.admin.categories.connection'),
  ]);
  expect(overview.getAttribute('aria-selected')).toBe('true');
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeNull();
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
  expect(bridge.adminStreamStatus).not.toHaveBeenCalled();
  fireEvent.click(versionControl);
  expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(versionControl.id);
  await act(async () => {
    fireEvent.click(connection);
  });
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
});

it('shows verified workspace facts, ticks locally, and does not invent missing values', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
  const live = context({
    desktopSession: 'running',
    mekaOverview: { occupiedAt: Date.now() - 10_000, sessionCount: 0, captureActive: true },
  });
  bridge.adminContext.mockResolvedValue({ context: live });
  await renderPanel({ keepDefaultCategory: true });
  const overviewValue = (key: string) =>
    within(screen.getByRole('tabpanel')).getByText(
      i18n.t(`remoteWorkspace.admin.mekaOverview.${key}`),
    ).nextElementSibling?.textContent;
  const notProvided = i18n.t('remoteWorkspace.admin.mekaOverview.notProvided');
  expect(overviewValue('occupant')).toBe(
    i18n.t('remoteWorkspace.admin.occupancySelfValue', { name: 'Me' }),
  );
  expect(overviewValue('occupiedFor')).toBe('00:00:10');
  expect(overviewValue('sessions')).toBe('0');
  expect(overviewValue('desktop')).toBe(i18n.t('remoteWorkspace.admin.desktopSessionRunning'));
  expect(overviewValue('stream')).toBe(i18n.t('remoteWorkspace.admin.mekaOverview.capturing'));
  expect(overviewValue('viewerConnections')).toBe(notProvided);
  const contextCalls = bridge.adminContext.mock.calls.length;
  const streamStatusCalls = bridge.adminStreamStatus.mock.calls.length;
  act(() => vi.advanceTimersByTime(1_000));
  expect(overviewValue('occupiedFor')).toBe('00:00:11');
  expect(bridge.adminContext).toHaveBeenCalledTimes(contextCalls);
  expect(bridge.adminStreamStatus).toHaveBeenCalledTimes(streamStatusCalls);
  await act(async () => {
    pushContext?.({ context: context(), localSessionId: 'local-a' });
  });
  for (const key of ['occupiedFor', 'sessions', 'desktop', 'stream', 'viewerConnections']) {
    expect(overviewValue(key)).toBe(notProvided);
  }
  await act(async () => {
    pushContext?.({
      context: { ...live, stale: true, availability: 'unavailable' },
      localSessionId: 'local-a',
    });
  });
  expect(overviewValue('occupant')).toBe(notProvided);
  expect(overviewValue('occupiedFor')).toBe(notProvided);
});

it('edits the workspace note for the occupant and refreshes after save', async () => {
  const noted = context({
    ...({ note: '旧备注' } as unknown as Partial<PsbWorkspaceAdminContext>),
  });
  bridge.adminContext.mockResolvedValue({ context: noted });
  bridge.updateWorkspaceNote.mockResolvedValue({
    kind: 'updated',
    workspace: { id: 'ws-a', note: '新备注' },
  });
  await renderPanel({ keepDefaultCategory: true });
  expect(screen.getByTestId('remote-workspace-admin-note-value').textContent).toBe('旧备注');
  fireEvent.click(screen.getByTestId('remote-workspace-admin-note-edit'));
  const input = screen.getByTestId('remote-workspace-admin-note-input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '备'.repeat(31) } });
  expect(input.value).toBe('备'.repeat(30));
  fireEvent.click(screen.getByTestId('remote-workspace-admin-note-save'));
  await waitFor(() =>
    expect(bridge.updateWorkspaceNote).toHaveBeenCalledWith({
      workspaceId: 'ws-a',
      note: '备'.repeat(30),
    }),
  );
  await waitFor(() => expect(bridge.adminContext.mock.calls.length).toBeGreaterThan(1));
});

it('shows the workspace note read-only to a non-occupant', async () => {
  const noted = context({
    occupancy: { occupied: false, byMe: false, personName: '' },
    ...({ note: '别人的备注' } as unknown as Partial<PsbWorkspaceAdminContext>),
  });
  bridge.adminContext.mockResolvedValue({ context: noted });
  await renderPanel({ keepDefaultCategory: true });
  expect(screen.getByTestId('remote-workspace-admin-note-value').textContent).toBe('别人的备注');
  expect(screen.queryByTestId('remote-workspace-admin-note-edit')).toBeNull();
});

it('shows the concrete rejection reason when saving a note fails', async () => {
  const noted = context({
    ...({ note: '旧备注' } as unknown as Partial<PsbWorkspaceAdminContext>),
  });
  bridge.adminContext.mockResolvedValue({ context: noted });
  bridge.updateWorkspaceNote.mockResolvedValue({ kind: 'rejected', reason: 'forbidden' });
  await renderPanel({ keepDefaultCategory: true });
  fireEvent.click(screen.getByTestId('remote-workspace-admin-note-edit'));
  fireEvent.change(screen.getByTestId('remote-workspace-admin-note-input'), {
    target: { value: '改不了' },
  });
  fireEvent.click(screen.getByTestId('remote-workspace-admin-note-save'));
  expect((await screen.findByRole('alert')).textContent).toContain('forbidden');
  expect(screen.getByTestId('remote-workspace-admin-note-input')).toBeTruthy();
});

it('keeps the connection tab usable during overview reads and ignores a previous workspace’s replies', async () => {
  const live = context({
    mekaOverview: { readsAvailable: true, occupiedAt: null, sessionCount: 7, captureActive: false },
  });
  const peer = {
    id: 'peer',
    title: 'Peer',
    directoryName: 'peer-dir',
    clientName: 'Machine',
    clientOnline: true,
    state: 'ready',
    usable: true,
    unusableReason: null,
    occupancy: { occupied: false, byMe: false, personName: '', occupiedAt: null },
  } as const;
  const pending: Record<string, (result: unknown) => void> = {};
  const count = vi.fn(async () => ({
    context: null,
    mekaViewerCount: { workspaceId: 'ws-a', subscribers: 0 },
  }));
  bridge.adminContext.mockImplementation((input) => {
    if (input.mekaReadViewerCount) return count();
    if (input.mekaReadOtherWorkspaces) {
      return new Promise((resolve) => {
        pending.list = resolve;
      });
    }
    return Promise.resolve({ context: live });
  });
  await renderPanel({ keepDefaultCategory: true });
  expect(
    screen.getByText(i18n.t('remoteWorkspace.admin.mekaOverview.viewerConnections'))
      .nextElementSibling?.textContent,
  ).toBe('0');
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  await act(async () => {
    pending.list({
      context: null,
      mekaOtherWorkspaces: { workspaceId: 'ws-a', workspaces: [peer] },
    });
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.mekaOverview') }),
    );
  });
  const staleReply = pending.list;
  await act(async () => {
    pushContext?.({ context: { ...live, workspaceId: 'ws-b' }, localSessionId: 'local-a' });
  });
  await act(async () => {
    staleReply({ context: null, mekaOtherWorkspaces: { workspaceId: 'ws-a', workspaces: [peer] } });
    pending.list({
      context: null,
      mekaOtherWorkspaces: {
        workspaceId: 'ws-b',
        workspaces: [{ ...peer, directoryName: 'current-peer' }],
      },
    });
  });
  expect(screen.queryByText('peer-dir')).toBeNull();
  expect(screen.getByText('current-peer')).toBeTruthy();
  expect(
    screen.getByText(i18n.t('remoteWorkspace.admin.mekaOverview.viewerConnections'))
      .nextElementSibling?.textContent,
  ).toBe(i18n.t('remoteWorkspace.admin.mekaOverview.notProvided'));
});

it('lists other workspaces without actions, keeps owners without a timestamp and isolates an unavailable list', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-02T08:00:00.000Z'));
  const sibling = {
    id: 'ws-b',
    title: 'Workspace B',
    directoryName: 'proj-b',
    clientName: 'Machine A',
    clientOnline: true,
    state: 'ready',
    usable: false,
    unusableReason: 'occupied-by-other',
    occupancy: { occupied: true, byMe: false, personName: 'Lee', occupiedAt: Date.now() - 10_000 },
  } as const;
  const live = context({
    mekaOverview: {
      occupiedAt: null,
      sessionCount: 7,
      captureActive: false,
      otherWorkspaces: [
        sibling,
        {
          ...sibling,
          id: 'ws-c',
          directoryName: 'proj-c',
          occupancy: { ...sibling.occupancy, personName: 'Dana', occupiedAt: null },
        },
      ],
    },
  });
  bridge.adminContext.mockResolvedValue({ context: live });
  await renderPanel({ keepDefaultCategory: true });
  const otherWorkspaces = screen.getByRole('heading', {
    name: i18n.t('remoteWorkspace.admin.mekaOverview.otherWorkspaces'),
  }).parentElement!;
  const [first, second] = within(otherWorkspaces).getAllByRole('listitem');
  expect(within(first).getByText('proj-b')).toBeTruthy();
  expect(within(first).getByText(i18n.t('remoteWorkspace.badge.occupied'))).toBeTruthy();
  expect(within(first).getByText('Lee')).toBeTruthy();
  expect(within(first).getByText('00:00:10')).toBeTruthy();
  expect(within(second).getByText('Dana')).toBeTruthy();
  expect(
    within(second).getByText(i18n.t('remoteWorkspace.admin.mekaOverview.notProvided')),
  ).toBeTruthy();
  expect(within(otherWorkspaces).queryAllByRole('button')).toHaveLength(0);
  act(() => vi.advanceTimersByTime(1_000));
  expect(within(first).getByText('00:00:11')).toBeTruthy();
  expect(bridge.adminContext).toHaveBeenCalledTimes(1);
  await act(async () => {
    pushContext?.({
      context: { ...live, mekaOverview: { ...live.mekaOverview!, otherWorkspaces: null } },
      localSessionId: 'local-a',
    });
  });
  expect(
    within(otherWorkspaces).getByText(i18n.t('remoteWorkspace.admin.mekaOverview.notProvided')),
  ).toBeTruthy();
  expect(screen.getByRole('tabpanel').textContent).toContain('7');
});

it('occupy / release / open-web actions call the bridge and refresh the workspace context', async () => {
  const expected = { personId: '12', occupiedAt: 100 };
  bridge.adminContext.mockResolvedValue({
    context: context({
      occupancy: {
        occupied: true,
        byMe: true,
        personName: 'Me',
        mekaTransferSnapshot: {
          expectedPersonId: expected.personId,
          expectedOccupiedAt: expected.occupiedAt,
        },
      },
    }),
  });
  bridge.readMekaWorkspaceRelease.mockResolvedValueOnce({
    kind: 'ready',
    workspaceId: 'ws-a',
    confirmationId: 'confirmation-a',
    occupancy: { ...expected, isMine: true, canRelease: true, name: 'Me' },
    release: null,
    residuals: [],
    canRetry: false,
  });
  await renderPanel();
  const release = screen.getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.actionRelease'),
  });
  await act(async () => {
    fireEvent.click(release);
  });
  expect(bridge.readMekaWorkspaceRelease).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(confirmDialogMock.confirm).toHaveBeenCalledWith(
    expect.objectContaining({ confirmVariant: 'destructive' }),
  );
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'ws-a', clientId: 'machine-a', commandId: 'workspace.release', payload: { expected, confirmationId: 'confirmation-a' }, confirm: true,
  });
  expect(bridge.releaseMekaWorkspaceWithTeardown).not.toHaveBeenCalled();
  expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
  const releaseDialog = screen.queryByRole('dialog');
  if (releaseDialog) fireEvent.click(within(releaseDialog).getByRole('button', { name: /Close/ }));
  const callsAfterRelease = bridge.adminContext.mock.calls.length;
  expect(callsAfterRelease).toBeGreaterThan(1);

  await act(async () => {
    pushContext?.({
      context: context({ occupancy: { occupied: false, byMe: false, personName: '' } }),
    });
  });
  const occupy = screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOccupy') });
  await act(async () => {
    fireEvent.click(occupy);
  });
  expect(bridge.occupyWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(toast.success).toHaveBeenCalledWith(i18n.t('remoteWorkspace.admin.actionOccupyDone'));
  expect(bridge.workspaceVcsNotice).toHaveBeenCalledWith({ workspaceId: 'ws-a' });

  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOpenWeb') }),
    );
  });
  expect(bridge.openWebWorkspace).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
});

it('keeps the transfer receipt when concurrent context refresh withdraws the header action', async () => {
  const owned = context({
    occupancy: {
      occupied: true,
      byMe: true,
      personName: 'Me',
      mekaTransferSnapshot: { expectedPersonId: '12', expectedOccupiedAt: 100 },
    },
  });
  const adminMekaTransferRecipients = vi.fn(async () => [{ personId: '24', name: 'Lee' }]);
  const adminMekaTransferOccupancy = vi.fn(async () => ({ kind: 'pending' }));
  const refreshWorkspaces = vi.fn(async () => ({ workspaces: [] }));
  bridge.adminContext.mockResolvedValue({ context: owned });
  Object.assign(window, {
    electronAPI: {
      psbRemote: {
        ...bridge,
        adminMekaTransferRecipients,
        adminMekaTransferOccupancy,
        refreshWorkspaces,
      },
    },
  });
  await renderPanel();
  const actionName = i18n.t('mekaWorkspaceTransfer.action');
  const header = screen.getByTestId('remote-workspace-admin-workspace-line');
  await act(async () => {
    fireEvent.click(within(header).getByRole('button', { name: actionName }));
  });
  fireEvent.click(screen.getByRole('option'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('mekaWorkspaceTransfer.confirm') }));
  });
  const execution = screen.getByRole('dialog');
  const pendingText = i18n.t('mekaWorkspaceTransfer.pending');
  expect(within(execution).getByRole('status').textContent).toBe(pendingText);
  await act(async () => {
    pushContext?.({
      context: { ...owned, occupancy: { occupied: true, byMe: false, personName: 'Lee' } },
      localSessionId: 'local-a',
    });
  });
  expect(within(header).queryByRole('button', { name: actionName })).toBeNull();
  expect(within(execution).getByRole('status').textContent).toBe(pendingText);
  expect(execution.isConnected).toBe(true);
  await act(async () => {
    fireEvent.click(
      within(execution).getByRole('button', { name: i18n.t('mekaWorkspaceTransfer.refresh') }),
    );
  });
  expect(refreshWorkspaces).toHaveBeenCalledOnce();
  expect(adminMekaTransferOccupancy).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'ws-a',
    expectedPersonId: '12',
    expectedOccupiedAt: 100,
    recipientId: '24',
  });
  expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
});

it('shows the version-control advisory inline without legacy cleanup', async () => {
  const mekaWorkspaceVcs = vi.fn().mockResolvedValue({ kind: 'mekaReadUnsupported' });
  Object.assign(window, { electronAPI: { psbRemote: { ...bridge, mekaWorkspaceVcs } } });
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  expect(screen.getByTestId('remote-workspace-admin-version-control').textContent).toContain(
    i18n.t('mekaWorkspaceVcs.unavailable'),
  );

  await act(async () => {
    pushVcsNotice(VCS_ADVISORY);
  });
  const inline = screen.getByTestId('workspace-vcs-notice');
  expect(inline.dataset['variant']).toBe('inline');
  expect(inline.dataset['advisory']).toBe('true');
  expect(inline.textContent).toContain(VCS_ADVISORY.messageZh);
  expect(within(inline).queryByRole('button', { name: '一键清理' })).toBeNull();
  expect(screen.getByText(i18n.t('mekaWorkspaceVcs.unavailable'))).toBeTruthy();
  expect(mekaWorkspaceVcs).toHaveBeenCalledExactlyOnceWith({
    action: 'readCatalogue',
    workspaceId: 'ws-a',
  });
  expect(bridge.runWorkspaceVcsAction).not.toHaveBeenCalled();
});

it('dismisses the inline version-control advisory when the user keeps using the workspace', async () => {
  const mekaWorkspaceVcs = vi.fn().mockResolvedValue({ kind: 'mekaReadUnsupported' });
  Object.assign(window, { electronAPI: { psbRemote: { ...bridge, mekaWorkspaceVcs } } });
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  await act(async () => {
    pushVcsNotice(VCS_ADVISORY);
  });
  expect(screen.getByTestId('workspace-vcs-notice')).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByText('忽略提示，继续使用工作区'));
  });
  expect(bridge.runWorkspaceVcsAction).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    kind: 'continue',
  });
  expect(screen.queryByTestId('workspace-vcs-notice')).toBeNull();
  expect(screen.getByTestId('remote-workspace-admin-version-control').textContent).toContain(
    i18n.t('mekaWorkspaceVcs.unavailable'),
  );
});

it('reads version control only in its active tab and passes through the current occupation gate', async () => {
  const mekaWorkspaceVcs = vi.fn().mockResolvedValue({ kind: 'mekaReadUnsupported' });
  Object.assign(window, { electronAPI: { psbRemote: { ...bridge, mekaWorkspaceVcs } } });
  const view = await renderPanel({ keepDefaultCategory: true });
  expect(mekaWorkspaceVcs).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  expect(mekaWorkspaceVcs).toHaveBeenCalledExactlyOnceWith({
    action: 'readCatalogue',
    workspaceId: 'ws-a',
  });
  expect(screen.getByText(i18n.t('mekaWorkspaceVcs.unavailable'))).toBeTruthy();
  mekaWorkspaceVcs.mockResolvedValue({
    kind: 'catalogue',
    repositories: [
      {
        id: 'git:.',
        kind: 'git',
        relPath: '.',
        label: 'game',
        rootCheckout: true,
        available: true,
      },
    ],
  });
  await act(async () => {
    pushContext?.({
      context: context({
        workspaceId: 'ws-b',
        occupancy: { occupied: true, byMe: false, personName: 'Lee' },
      }),
      localSessionId: 'local-a',
    });
  });
  expect(mekaWorkspaceVcs).toHaveBeenLastCalledWith({
    action: 'readCatalogue',
    workspaceId: 'ws-b',
  });
  expect(screen.getByRole('radio', { name: 'Git · game' })).toBeTruthy();
  expect(screen.getByText(i18n.t('mekaWorkspaceVcs.readOnly'))).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('mekaWorkspaceVcs.pullAll') })).toBeNull();
  await act(async () => {
    view.rerender(
      <RemoteWorkspaceAdminPanel
        state={{}}
        ctx={ctx('local-a', 'psb:psb-a')}
        active
        shellVisible={false}
      />,
    );
  });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(mekaWorkspaceVcs).toHaveBeenCalledTimes(2);
});

it('shows the person’s name when occupying is rejected because someone else took the workspace', async () => {
  bridge.adminContext.mockResolvedValue({
    context: context({ occupancy: { occupied: false, byMe: false, personName: '' } }),
  });
  bridge.occupyWorkspace.mockRejectedValue(new Error('[PSB_WORKSPACE_OCCUPIED_BY_OTHER] 张三'));
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOccupy') }),
    );
  });
  expect(toast.error).toHaveBeenCalledTimes(1);
  const errorMock = vi.mocked(toast.error);
  expect(String(errorMock.mock.calls[0]?.[0])).toContain('张三');
});

it('works from the workspace context alone: no task/session state is read, and the viewer works after the Agent ends', async () => {
  bridge.adminContext.mockResolvedValue({ context: context({ source: 'last-used' }) });
  await renderPanel();
  expect(bridge.adminContext).toHaveBeenCalledWith({ localSessionId: 'local-a' });
  expect(bridge.sessionStatus).not.toHaveBeenCalled();

  const start = screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') });
  expect((start as HTMLButtonElement).disabled).toBe(false);
  await act(async () => {
    fireEvent.click(start);
  });
  expect(bridge.adminStreamStart).toHaveBeenCalledWith({ workspaceId: 'ws-a', mekaViewerOnly: true });
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledWith(expect.objectContaining({ commandId: 'session.start' }));
  await act(async () => {
    pushMekaDecodedFrame();
  });
  expect(playerMock.drawImage).toHaveBeenCalled();
  const stop = screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') });
  expect((stop as HTMLButtonElement).disabled).toBe(false);
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeNull();
});

it('calls the real Unity PlayMode bridge for start and stop', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
      supported: true,
      state: 'stopped',
      checkout: null,
      config: {
        agentPort: 9000,
        redis: { host: '172.25.135.168', port: 1040, password: null },
        datapath: null,
        group: 'ws-a',
      },
      build: null,
      runtime: null,
      unity: {
        projectPath: '/workspace/saga2_unity',
        configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
        value: '127.0.0.1:9000',
      },
      reasonZh: null,
    },
  });

  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  const start = screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.startUnity') });
  await waitFor(() => expect(start).toHaveProperty('disabled', false));
  fireEvent.click(start);
  await waitFor(() =>
    expect(bridge.mekaTaskDispatch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-a', commandId: 'workspace.unity.playmode', payload: { action: 'start' } })),
  );
  await waitFor(() => expect(bridge.workspaceServerStatus.mock.calls.length).toBeGreaterThan(1));


  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.stopUnity') }));
  await waitFor(() =>
    expect(bridge.mekaTaskDispatch).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-a', commandId: 'workspace.unity.playmode', payload: { action: 'stop' } })),
  );
  expect(toast.info).not.toHaveBeenCalledWith(i18n.t('remoteWorkspace.admin.unityPlayModeSoon'));
});

it('blocks duplicate PlayMode clicks while a request is in flight', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
      supported: true,
      state: 'stopped',
      checkout: null,
      config: null,
      build: null,
      runtime: null,
      unity: null,
      reasonZh: null,
    },
  });
  bridge.mekaTaskDispatch.mockImplementation(async (input) => ({ task: mekaTaskRecord(input), attached: false }));
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  const start = screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.startUnity') });
  await waitFor(() => expect(start).toHaveProperty('disabled', false));
  fireEvent.click(start);
  fireEvent.click(start);
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledTimes(1);
  expect(start).toHaveProperty('disabled', true);
  await act(async () => mekaTasks.push({ type: 'task.settled', workspaceId: 'ws-a',
    task: mekaTaskRecord(bridge.mekaTaskDispatch.mock.calls[0][0], { state: 'succeeded' }) }));
  await waitFor(() => expect(start).toHaveProperty('disabled', false));
});

it('shows the PlayMode failure reason instead of a success', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
      supported: true,
      state: 'stopped',
      checkout: null,
      config: null,
      build: null,
      runtime: null,
      unity: null,
      reasonZh: null,
    },
  });
  bridge.mekaTaskDispatch.mockImplementation(async (input) => ({
    task: mekaTaskRecord(input, { state: 'failed', errorZh: '编辑器未运行' }), attached: false,
  }));
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  const start = screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.startUnity') });
  await waitFor(() => expect(start).toHaveProperty('disabled', false));
  fireEvent.click(start);
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('编辑器未运行'));
  expect(toast.success).not.toHaveBeenCalledWith('编辑器未运行');
});

it('uses one start/stop button that switches label with the stream state', async () => {
  await renderPanel();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeNull();

  await act(async () => fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') })));
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ commandId: 'session.start' }));
  if (screen.queryByRole('dialog')) await closeMekaStreamDialog();
  await act(async () => pushMekaDecodedFrame());
  expect(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.start') })).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(playerMock.clear).toHaveBeenCalled();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeNull();
});

it('starts, stops and streams in a full-height stage', async () => {
  await renderPanel();
  expect(screen.getAllByText(i18n.t('remoteWorkspace.session.streamIdle')).length).toBeGreaterThan(
    0,
  );
  expect(screen.getByText(i18n.t('remoteWorkspace.admin.streamStartHint'))).toBeTruthy();
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  expect(stage.contains(canvas)).toBe(true);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  expect(bridge.adminStreamStart).toHaveBeenCalledWith({ workspaceId: 'ws-a', mekaViewerOnly: true });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamWaiting'),
  );
  expect(screen.queryByText(i18n.t('remoteWorkspace.session.streamIdle'))).toBeNull();

  await act(async () => {
    pushStreamEvent({
      type: 'status',
      sessionId: 'viewer-a',
      status: {
        capability: true,
        active: true,
        width: 1920,
        height: 1080,
        fps: 30,
        codec: 'avc1.42E01E',
        lastError: null,
      },
    });
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamWaiting'),
  );

  await act(async () => {
    pushStreamEvent({ type: 'frame', sessionId: 'viewer-a', payload: new ArrayBuffer(1) });
  });
  expect(playerMock.drawImage).not.toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );

  expect(playerMock.drawImage).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await act(async () => {
    pushStreamEvent({
      type: 'status',
      sessionId: 'viewer-a',
      status: {
        capability: true,
        active: false,
        width: 1920,
        height: 1080,
        fps: 30,
        codec: 'avc1.42E01E',
        lastError: null,
      },
    });
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
});

it('removes stream details and keeps the stream-info HUD from changing the layout', async () => {
  bridge.adminStreamStatus.mockResolvedValue({
    status: {
      ...STREAM_ACTIVE,
      active: false,
      desktopSession: 'none',
      reasonCode: 'NO_DESKTOP_SESSION',
      lastErrorZh: '需要先启动桌面会话',
    },
  });
  await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  const controls = screen.getByTestId('remote-workspace-admin-stream-controls');
  const before = {
    stageClass: stage.className,
    controlsClass: controls.className,
    controlsChildren: controls.childElementCount,
  };
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.details') }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.streamInfo') }));
  expect(screen.getByTestId('remote-workspace-admin-stream-info')).toBeTruthy();
  expect(stage.className).toBe(before.stageClass);
  expect(controls.className).toBe(before.controlsClass);
  expect(controls.childElementCount).toBe(before.controlsChildren);
});

it('turns full screen into a minimal picture-only view with one corner toggle', async () => {
  await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  const enter = screen.getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.enterFullscreen'),
  });
  await act(async () => {
    fireEvent.click(enter);
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(requestFullscreen).toHaveBeenCalledTimes(1);
  expect(stage.getAttribute('data-fullscreen')).toBe('true');
  expect(within(stage).queryByTestId('remote-workspace-admin-stream-controls')).toBeNull();
  expect(
    within(stage).queryByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeNull();
  const exit = within(stage).getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.exitFullscreen'),
  });
  expect(exit.textContent).toBe('');
  expect(within(stage).getAllByRole('button')).toEqual([exit]);

  await act(async () => {
    fireEvent.click(exit);
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(exitFullscreen).toHaveBeenCalledTimes(1);
  expect(stage.getAttribute('data-fullscreen')).toBeNull();
  expect(screen.getByTestId('remote-workspace-admin-stream-controls')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.streamInfo') }),
  ).toBeTruthy();
});

it('keeps the player instance when the UI language changes mid-stream', async () => {
  await renderPanel();
  expect(playerMock.createCount).toBe(1);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  await act(async () => {
    await i18n.changeLanguage('de');
  });
  expect(playerMock.createCount).toBe(1);
  expect(playerMock.dispose).not.toHaveBeenCalled();
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  expect(canvas.getAttribute('data-has-picture')).toBe('true');
});

it('clears the frozen picture when stopping or when PSB closes the viewer', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  expect(canvas.getAttribute('data-has-picture')).toBe('true');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
  });
  expect(playerMock.clear).toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
  expect(screen.getAllByText(i18n.t('remoteWorkspace.session.streamIdle')).length).toBeGreaterThan(
    0,
  );

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  playerMock.clear.mockClear();
  await act(async () => {
    pushMekaDecodedFrame(1024);
    pushStreamEvent({
      type: 'closed',
      sessionId: 'viewer-a',
      reason: 'not-ready',
      detail: {
        reasonCode: 'NO_DESKTOP_SESSION',
        desktopSession: 'none',
        messageZh: '没有可观看的画面',
      },
    });
  });
  expect(playerMock.clear).toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
});

it('syncs the remote cursor shape onto the picture only while the pointer is over it', async () => {
  await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage') as HTMLDivElement;
  const canvas = screen.getByTestId('remote-workspace-admin-stream-canvas') as HTMLCanvasElement;
  expect(psbStreamCursorKeyword(CURSOR_SHAPE)).toBe('text');
  expect(psbStreamCursorKeyword({ ...CURSOR_SHAPE, name: 'left_side' })).toBe('ew-resize');

  await act(async () => {
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });
  expect(canvas.style.cursor).toBe('');
  expect(stage.style.cursor).toBe('');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  await act(async () => {
    fireEvent.pointerEnter(canvas);
  });
  expect(canvas.style.cursor).toBe('');

  await act(async () => {
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });
  expect(canvas.style.cursor).toBe('text');
  expect(canvas.getAttribute('data-stream-cursor-keyword')).toBe('text');
  expect(canvas.getAttribute('data-stream-cursor-name')).toBe('text');
  expect(stage.style.cursor).toBe('');
  expect(canvas.style.cursor).not.toContain('url(');
  expect(canvas.style.cursor).not.toContain('data:image/png');

  stubCanvasGeometry(canvas, {
    width: 1920,
    height: 1080,
    displayWidth: 960,
    displayHeight: 540,
  });
  await act(async () => {
    fireEvent.pointerLeave(canvas);
    fireEvent.pointerMove(stage, { clientX: 100, clientY: 100, pointerId: 1 });
  });
  expect(canvas.style.cursor).toBe('text');

  await act(async () => {
    fireEvent.pointerMove(stage, { clientX: 2000, clientY: 2000, pointerId: 1 });
  });
  expect(canvas.style.cursor).toBe('');
  expect(canvas.getAttribute('data-stream-cursor-keyword')).toBeNull();

  await act(async () => {
    pushStreamEvent({
      type: 'cursor',
      sessionId: 'viewer-a',
      cursor: { ...CURSOR_SHAPE, serial: 4, name: 'left_side' },
    });
  });
  expect(canvas.style.cursor).toBe('');

  await act(async () => {
    fireEvent.pointerEnter(canvas);
  });
  expect(canvas.style.cursor).toBe('ew-resize');
  expect(canvas.getAttribute('data-stream-cursor-name')).toBe('left_side');

  await act(async () => {
    pushStreamEvent({
      type: 'cursor',
      sessionId: 'viewer-a',
      cursor: { ...CURSOR_SHAPE, serial: 3, name: 'wait' },
    });
  });
  expect(canvas.style.cursor).toBe('wait');

  await act(async () => {
    pushStreamEvent({
      type: 'cursor',
      sessionId: 'viewer-other',
      cursor: { ...CURSOR_SHAPE, serial: 9, name: 'progress' },
    });
  });
  expect(canvas.style.cursor).toBe('wait');

  await act(async () => {
    fireEvent.pointerLeave(stage);
  });
  expect(canvas.style.cursor).toBe('');

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
  });
  expect(canvas.style.cursor).toBe('');
  await act(async () => {
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });
  expect(canvas.style.cursor).toBe('');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    fireEvent.pointerEnter(canvas);
  });
  expect(canvas.style.cursor).toBe('');
});

it('restores the host cursor on closed / error / unmount and keeps local overlays off the remote shape', async () => {
  const view = await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage') as HTMLDivElement;
  const canvas = screen.getByTestId('remote-workspace-admin-stream-canvas') as HTMLCanvasElement;
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  await act(async () => {
    fireEvent.pointerEnter(canvas);
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });
  expect(canvas.style.cursor).toBe('text');

  await act(async () => {
    fireEvent.click(screen.getByTestId('remote-workspace-admin-stream-info-toggle'));
  });
  const hud = screen.getByTestId('remote-workspace-admin-stream-info');
  const hudClose = within(hud).getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.streamInfoClose'),
  });
  expect(hudClose.style.cursor).toBe('');
  expect(stage.style.cursor).toBe('');
  expect((hud as HTMLElement).style.cursor).toBe('');

  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.enterFullscreen') }),
    );
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(stage.getAttribute('data-fullscreen')).toBe('true');
  expect(canvas.style.cursor).toBe('text');
  const exit = within(stage).getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.exitFullscreen'),
  });
  expect(exit.style.cursor).toBe('');

  await act(async () => {
    pushStreamEvent({
      type: 'closed',
      sessionId: 'viewer-a',
      reason: 'not-ready',
      detail: {
        reasonCode: 'NO_DESKTOP_SESSION',
        desktopSession: 'none',
        messageZh: '没有可观看的画面',
      },
    });
  });
  expect(canvas.style.cursor).toBe('');
  expect(canvas.getAttribute('data-stream-cursor-keyword')).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    fireEvent.pointerEnter(canvas);
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });
  expect(canvas.style.cursor).toBe('text');
  await act(async () => {
    pushStreamEvent({
      type: 'error',
      sessionId: 'viewer-a',
      failure: {
        code: 'PSB_STREAM_UNREACHABLE',
        messageKey: 'remoteWorkspace.error.unreachable',
        message: 'read ECONNRESET',
      },
    });
  });
  expect(canvas.style.cursor).toBe('');
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.session.streamFailed', {
    message: i18n.t('remoteWorkspace.error.unreachable'),
  }));
  if (screen.queryByRole('dialog')) await closeMekaStreamDialog();

  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    fireEvent.pointerEnter(canvas);
    pushStreamEvent({ type: 'cursor', sessionId: 'viewer-a', cursor: CURSOR_SHAPE });
  });

  expect(canvas.style.cursor).toBe('text');
  view.unmount();
  expect(canvas.style.cursor).toBe('');
});

it('shows a live stream-info HUD with real frame statistics and closes it', async () => {
  vi.useFakeTimers();
  bridge.adminContext.mockResolvedValue({ context: context({ desktopSession: 'running' }) });
  bridge.adminStreamStatus.mockResolvedValue({ status: STREAM_ACTIVE });
  playerMock.stats = {
    codec: 'avc1.42E01E',
    queueDepth: 2,
    droppedFrames: 3,
    decodeLatencyAvgMs: 9.9,
    decodeLatencyP95Ms: 12.3,
  };
  await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  if (screen.queryByRole('dialog')) await closeMekaStreamDialog();
  expect(bridge.adminStreamStop).not.toHaveBeenCalled();
  expect(screen.queryByTestId('remote-workspace-admin-stream-info')).toBeNull();
  fireEvent.click(screen.getByTestId('remote-workspace-admin-stream-info-toggle'));
  await act(async () => {
    for (let index = 0; index < 30; index += 1) {
      pushMekaDecodedFrame(100_000);
    }
  });
  await act(async () => {
    vi.advanceTimersByTime(1100);
  });
  const hud = screen.getByTestId('remote-workspace-admin-stream-info');
  expect(stage.contains(hud)).toBe(true);
  expect(
    screen.getByTestId('remote-workspace-admin-stream-info-toggle').getAttribute('aria-controls'),
  ).toBe('remote-workspace-admin-stream-info');
  expect(hud.textContent).toContain('1920 × 1080');
  expect(screen.getByTestId('remote-workspace-admin-stream-info-codec').textContent).toContain(
    'avc1.42E01E',
  );
  expect(screen.getByTestId('remote-workspace-admin-stream-info-fps').textContent).not.toBe('—');
  expect(screen.getByTestId('remote-workspace-admin-stream-info-bitrate').textContent).toContain(
    'Mbps',
  );
  expect(screen.getByTestId('remote-workspace-admin-stream-info-decode').textContent).toContain(
    '9.9 ms',
  );
  expect(screen.getByTestId('remote-workspace-admin-stream-info-dropped').textContent).toBe('3');
  expect(screen.getByTestId('remote-workspace-admin-stream-info-queue').textContent).toBe('2');
  expect(hud.textContent).toContain(i18n.t('remoteWorkspace.admin.streamInfoConnection'));

  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.streamInfoClose') }),
  );
  expect(screen.queryByTestId('remote-workspace-admin-stream-info')).toBeNull();

  fireEvent.click(screen.getByTestId('remote-workspace-admin-stream-info-toggle'));
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.enterFullscreen') }),
    );
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(within(stage).getByTestId('remote-workspace-admin-stream-info')).toBeTruthy();
});

it('shows an actionable message when opening the workspace on the web finds it gone', async () => {
  await renderPanel();
  bridge.openWebWorkspace.mockRejectedValue(new Error('[PSB_NOT_FOUND] workspace gone'));
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOpenWeb') }),
    );
  });
  expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
    i18n.t('remoteWorkspace.admin.staleMissingTitle'),
  );
});

it('releases the viewer when the tab becomes invisible', async () => {
  const view = await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  view.rerender(
    <RemoteWorkspaceAdminPanel
      state={{}}
      ctx={ctx('local-a', 'psb:psb-a')}
      active={false}
      shellVisible
    />,
  );
  await act(async () => {});
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
});

it('follows the pushed workspace change and releases the previous workspace viewer', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  expect(bridge.adminStreamStart).toHaveBeenCalledWith({ workspaceId: 'ws-a', mekaViewerOnly: true });

  await act(async () => {
    pushContext?.({
      context: context({
        workspaceId: 'ws-b',
        clientName: 'Machine B',
        title: 'Workspace B',
        directoryName: 'proj-b',
        occupancy: { occupied: false, byMe: false, personName: '' },
      }),
    });
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(playerMock.dispose).toHaveBeenCalled();
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-b');
  expect(screen.getByTestId('remote-workspace-admin-workspace-meta').textContent).toBe(
    'Saga2 · Machine B',
  );
  expect(screen.getByTestId('remote-workspace-admin-workspace-occupancy').textContent).toBe(
    i18n.t('remoteWorkspace.admin.occupancyValue', {
      value: i18n.t('remoteWorkspace.admin.occupancyFree'),
    }),
  );
  expect(
    (
      screen.getByRole('button', {
        name: i18n.t('remoteWorkspace.session.start'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

it('explains why there is no picture using PSB reason codes, not a dead end', async () => {
  bridge.adminContext.mockResolvedValue({
    context: context({ desktopSession: 'none', reasonCode: 'NO_DESKTOP_SESSION' }),
  });
  await renderPanel();
  expect(screen.getByText(i18n.t('remoteWorkspace.admin.streamReasonNoDesktop'))).toBeTruthy();
  expect(
    (
      screen.getByRole('button', {
        name: i18n.t('remoteWorkspace.session.start'),
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
});

it('keeps the page structure with a no-workspace hint when main resolves no workspace', async () => {
  bridge.adminContext.mockResolvedValue({ context: null });
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-no-workspace').textContent).toContain(
    i18n.t('remoteWorkspace.admin.emptyNoWorkspaceTitle'),
  );
  expect(screen.getByTestId('remote-workspace-admin-workspace-line').textContent).toContain('—');
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  expect(screen.queryByTestId('remote-workspace-admin-actions')).toBeNull();
  expect(
    screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeNull();
});

it('degrades to an unavailable hint when the preload has no workspace-admin bridge', async () => {
  Object.assign(window, { electronAPI: { psbRemote: {} } });
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-unavailable').textContent).toContain(
    i18n.t('remoteWorkspace.admin.emptyUnavailableTitle'),
  );
  expect(screen.getAllByRole('tab')).toHaveLength(3);
});

it('offers a real retry when the context read fails and then recovers', async () => {
  bridge.adminContext
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ context: context() });
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-load-failed').textContent).toContain(
    i18n.t('remoteWorkspace.admin.emptyLoadFailedTitle'),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.dialog.refresh') }));
  });
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
});

it('does not start on entry, starts only on demand, and still releases the viewer when hidden', async () => {
  bridge.adminContext.mockResolvedValue({ context: context({ desktopSession: 'running' }) });
  bridge.adminStreamStatus.mockResolvedValue({
    status: { ...STREAM_ACTIVE, active: false, desktopSession: 'running' },
  });
  const view = await renderPanel();
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(1);
  expect(bridge.adminStreamStart).toHaveBeenCalledWith({ workspaceId: 'ws-a', mekaViewerOnly: true });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamWaiting'),
  );
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );

  view.rerender(
    <RemoteWorkspaceAdminPanel
      state={{}}
      ctx={ctx('local-a', 'psb:psb-a')}
      active={false}
      shellVisible
    />,
  );
  await act(async () => {});
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });

  view.rerender(
    <RemoteWorkspaceAdminPanel state={{}} ctx={ctx('local-a', 'psb:psb-a')} active shellVisible />,
  );
  await act(async () => {});
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
});

it('keeps the backend startup failure open without retrying or claiming a viewer', async () => {
  bridge.mekaTaskDispatch.mockImplementation(async (input) => ({
    task: mekaTaskRecord(input, { state: 'failed', errorZh: 'Desktop capacity is full' }), attached: false,
  }));
  await renderPanel();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  expect((await screen.findByRole('alert')).textContent).toBe('Desktop capacity is full');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledOnce();
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
});

it.each([true, false])('honors the occupancy decision (%s) before starting the desktop task', async (approved) => {
  confirmDialogMock.confirm.mockResolvedValue(approved);
  bridge.adminContext.mockResolvedValue({
    context: context({ occupancy: { occupied: false, byMe: false, personName: '' } }),
  });
  await renderPanel();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') })));
  expect(confirmDialogMock.confirm).toHaveBeenCalledTimes(1);
  expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(approved ? 1 : 0);
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledTimes(approved ? 1 : 0);
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(approved ? 1 : 0);
  if (approved) expect(bridge.occupyWorkspace.mock.invocationCallOrder[0]).toBeLessThan(bridge.mekaTaskDispatch.mock.invocationCallOrder[0]);
});

it('forwards pointer, keyboard and wheel input as remote screen pixels', async () => {
  bridge.adminContext.mockResolvedValue({ context: context({ desktopSession: 'running' }) });
  bridge.adminStreamStatus.mockResolvedValue({
    status: { ...STREAM_ACTIVE, active: false, desktopSession: 'running' },
  });
  await renderPanel();
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: i18n.t('remoteWorkspace.session.start') }),
    ).toBeNull(),
  );
  const chip = screen.getByTestId('remote-workspace-admin-stream-input-state');
  expect(chip.getAttribute('data-input-state')).toBe('interactive');
  expect(chip.textContent).toContain(i18n.t('remoteWorkspace.admin.inputInteractive'));

  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  stubCanvasGeometry(canvas, { width: 1920, height: 1080, displayWidth: 960, displayHeight: 540 });

  fireEvent.pointerDown(canvas, { clientX: 480, clientY: 270, button: 0, pointerId: 1 });
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    event: { kind: 'pointerdown', x: 960, y: 540, button: 0 },
  });

  bridge.adminStreamInput.mockClear();
  fireEvent.pointerMove(canvas, { clientX: 300, clientY: 200, pointerId: 1 });
  fireEvent.pointerDown(canvas, { clientX: 480, clientY: 270, button: 0, pointerId: 1 });
  await flushInput();
  expect(
    bridge.adminStreamInput.mock.calls.map(
      (call) => (call[0] as { event: { kind: string } }).event.kind,
    ),
  ).toEqual(['pointermove', 'pointerdown']);
  expect(bridge.adminStreamInput).toHaveBeenNthCalledWith(1, {
    workspaceId: 'ws-a',
    event: { kind: 'pointermove', x: 600, y: 400 },
  });

  expect(document.activeElement).toBe(stage);
  await act(async () => {
    fireEvent.keyDown(stage, { key: 'a', code: 'KeyA' });
  });
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    event: { kind: 'keydown', key: 'a', code: 'KeyA' },
  });

  await act(async () => {
    fireEvent.wheel(canvas, {
      clientX: 480,
      clientY: 270,
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
    });
  });
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    event: { kind: 'wheel', x: 960, y: 540, deltaX: 0, deltaY: 120 },
  });

  const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  canvas.dispatchEvent(contextMenu);
  expect(contextMenu.defaultPrevented).toBe(true);
});

it('captures every key in full screen, leaves host rescue shortcuts, and releases on blur', async () => {
  bridge.adminContext.mockResolvedValue({ context: context({ desktopSession: 'running' }) });
  bridge.adminStreamStatus.mockResolvedValue({
    status: { ...STREAM_ACTIVE, active: false, desktopSession: 'running' },
  });
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  const enter = screen.getByRole('button', {
    name: i18n.t('remoteWorkspace.admin.enterFullscreen'),
  });
  await act(async () => {
    fireEvent.click(enter);
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(
    screen
      .getByTestId('remote-workspace-admin-stream-input-state')
      .getAttribute('data-input-state'),
  ).toBe('captured');
  expect(bridge.setAdminStreamCaptureActive).toHaveBeenCalledWith({
    active: true,
    workspaceId: 'ws-a',
  });

  let ctrlSPrevented = false;
  await act(async () => {
    const event = new KeyboardEvent('keydown', {
      key: 's',
      code: 'KeyS',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    ctrlSPrevented = event.defaultPrevented;
  });
  expect(ctrlSPrevented).toBe(true);
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenCalledWith({
    workspaceId: 'ws-a',
    event: { kind: 'keydown', key: 's', code: 'KeyS' },
  });

  const f5 = new KeyboardEvent('keydown', {
    key: 'F5',
    code: 'F5',
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(f5);
  expect(f5.defaultPrevented).toBe(false);
  const escape = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(false);
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenCalledTimes(1);

  await act(async () => {
    window.dispatchEvent(new Event('blur'));
  });
  await flushInput();
  expect(bridge.adminStreamInput).toHaveBeenLastCalledWith({
    workspaceId: 'ws-a',
    event: { kind: 'keyup', key: 's', code: 'KeyS' },
  });

  await act(async () => {
    const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
    fireEvent.click(
      within(stage).getByRole('button', { name: i18n.t('remoteWorkspace.admin.exitFullscreen') }),
    );
    document.dispatchEvent(new Event('fullscreenchange'));
  });
  expect(bridge.setAdminStreamCaptureActive).toHaveBeenLastCalledWith({
    active: false,
    workspaceId: 'ws-a',
  });
});

it('degrades to view-only when the workspace input channel is not available yet', async () => {
  const readOnlyBridge: Record<string, unknown> = { ...bridge };
  delete readOnlyBridge.adminStreamInput;
  Object.assign(window, { electronAPI: { psbRemote: readOnlyBridge } });
  bridge.adminContext.mockResolvedValue({ context: context({ desktopSession: 'running' }) });
  bridge.adminStreamStatus.mockResolvedValue({
    status: { ...STREAM_ACTIVE, active: false, desktopSession: 'running' },
  });
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  const chip = screen.getByTestId('remote-workspace-admin-stream-input-state');
  expect(chip.getAttribute('data-input-state')).toBe('readonly');
  expect(chip.textContent).toContain(i18n.t('remoteWorkspace.admin.inputReadOnly'));
  expect(
    screen.getByTestId('remote-workspace-admin-stream-stage').getAttribute('tabindex'),
  ).toBeNull();
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(1);
});

it('clears the picture and resets to not-started even when stopping is rejected', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  expect(canvas.getAttribute('data-has-picture')).toBe('true');

  bridge.adminStreamStop.mockRejectedValueOnce(new Error('[PSB_UNREACHABLE] offline'));
  playerMock.clear.mockClear();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') }));
  });

  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(playerMock.clear).toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeNull();
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.session.stopFailed'));
  expect(screen.queryByTestId('remote-workspace-admin-stream-failure')).toBeNull();
});

it('clears the picture when the automatic stop on hide is rejected', async () => {
  const view = await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(1024);
  });
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  bridge.adminStreamStop.mockRejectedValueOnce(new Error('[PSB_UNREACHABLE] offline'));
  view.rerender(
    <RemoteWorkspaceAdminPanel
      state={{}}
      ctx={ctx('local-a', 'psb:psb-a')}
      active={false}
      shellVisible
    />,
  );
  await act(async () => {});
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.session.stopFailed'));
});

it('does not dispatch when the workspace reports that streaming is unsupported', async () => {
  bridge.adminStreamStatus.mockResolvedValue({ status: { ...STREAM_ACTIVE, capability: false } });
  await renderPanel();
  const start = screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') });
  expect(start).toHaveProperty('disabled', true);
  fireEvent.click(start);
  expect(bridge.mekaTaskDispatch).not.toHaveBeenCalled();
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
});

it('ignores context pushes resolved for another window’s task', async () => {
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
  await act(async () => {
    pushContext?.({
      context: context({ workspaceId: 'ws-other', title: 'Other task workspace' }),
      localSessionId: 'local-other-window',
    });
  });
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
  await act(async () => {
    pushContext?.({
      context: context({ workspaceId: 'ws-b', title: 'Workspace B', directoryName: 'proj-b' }),
      localSessionId: 'local-a',
    });
  });
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-b');
});

it('keeps showing the fixed workspace details when the workspace is stale, instead of the empty state', async () => {
  bridge.adminContext.mockResolvedValue({ context: staleContext() });
  await renderPanel();

  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
  expect(screen.getByTestId('remote-workspace-admin-workspace-meta').textContent).toBe(
    'Saga2 · Machine A',
  );
  expect(screen.getByTestId('remote-workspace-admin-workspace-occupancy').textContent).toBe(
    i18n.t('remoteWorkspace.admin.occupancyValue', {
      value: i18n.t('remoteWorkspace.admin.staleOccupancy'),
    }),
  );
  const notice = screen.getByTestId('remote-workspace-admin-stale-notice');
  expect(notice.getAttribute('data-stale-availability')).toBe('unavailable');
  expect(
    within(notice).getByText(i18n.t('remoteWorkspace.admin.staleUnavailableTitle')),
  ).toBeTruthy();
  expect(
    within(notice).getByText(i18n.t('remoteWorkspace.admin.staleUnavailableHint')),
  ).toBeTruthy();
  expect(screen.getByTestId('remote-workspace-admin-stale-detail').textContent).toBe('连不上 PSB');
  expect(screen.queryByTestId('remote-workspace-admin-no-workspace')).toBeNull();
  expect(bridge.adminStreamStatus).not.toHaveBeenCalled();
  expect(screen.getByTestId('remote-workspace-admin-actions')).toBeTruthy();
  expect(
    screen.getByTestId('remote-workspace-admin-workspace-line').getAttribute('data-stale'),
  ).toBe('true');
});

it('distinguishes a deleted workspace from a temporary read failure', async () => {
  bridge.adminContext.mockResolvedValue({
    context: staleContext({
      availability: 'missing',
      staleReason: 'workspace-missing',
      lastErrorZh: null,
    }),
  });
  await renderPanel();
  const notice = screen.getByTestId('remote-workspace-admin-stale-notice');
  expect(notice.getAttribute('data-stale-availability')).toBe('missing');
  expect(within(notice).getByText(i18n.t('remoteWorkspace.admin.staleMissingTitle'))).toBeTruthy();
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
  expect(screen.getByTestId('remote-workspace-admin-workspace-meta').textContent).toBe(
    'Saga2 · Machine A',
  );
  expect(screen.queryByTestId('remote-workspace-admin-stale-detail')).toBeNull();
});

it('keeps the directory name as the instance name for historical sessions without template or machine', async () => {
  bridge.adminContext.mockResolvedValue({
    context: staleContext({
      title: '修一下检出脚本',
      templateTitle: null,
      clientName: '',
      directoryName: 'saga2_project-9',
      workspaceIdKnown: false,
    }),
  });
  await renderPanel();
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe(
    'saga2_project-9',
  );
  expect(screen.getByTestId('remote-workspace-admin-workspace-meta').textContent).toBe('—');
  expect(screen.queryByTestId('remote-workspace-admin-no-workspace')).toBeNull();
});

it('gives an actionable reason instead of a generic failure when starting a stale workspace', async () => {
  bridge.adminContext.mockResolvedValue({ context: staleContext() });
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  expect(bridge.adminStreamStart).not.toHaveBeenCalled();
  expect(bridge.mekaTaskDispatch).not.toHaveBeenCalled();
  expect(screen.queryByTestId('remote-workspace-admin-stream-failure')).toBeNull();
});

it('gives an actionable reason instead of a generic failure when occupying a stale workspace', async () => {
  bridge.adminContext.mockResolvedValue({ context: staleContext() });
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOccupy') }),
    );
  });
  expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.admin.staleUnavailableAction'));
});

it('does not turn the historical lastError into an error bar on entry (only this round fails)', async () => {
  bridge.adminStreamStatus.mockResolvedValue({
    status: {
      ...STREAM_ACTIVE,
      active: false,
      lastErrorZh: '上次会话的错误',
    },
  });
  await renderPanel();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('上次会话的错误')).toBeTruthy();
});

it('returns to idle when the viewer is closed by another window (closed 补发)', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  expect(canvas.getAttribute('data-has-picture')).toBe('true');
  playerMock.clear.mockClear();

  await act(async () => {
    pushStreamEvent({
      type: 'closed',
      sessionId: 'viewer-a',
      reason: 'stopped',
      detail: { reasonCode: null, desktopSession: null, messageZh: '已在别处停止' },
    });
  });
  expect(playerMock.clear).toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
  expect(
    screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }),
  ).toBeTruthy();
  expect(screen.queryByTestId('remote-workspace-admin-stream-closed-note')).toBeNull();
  expect(toast.info).toHaveBeenCalledWith('已在别处停止');
});

it('keeps the picture when the viewer connection is superseded (replaced, same session keeps streaming)', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );
  playerMock.clear.mockClear();
  bridge.adminStreamStop.mockClear();

  await act(async () => {
    pushStreamEvent({
      type: 'closed',
      sessionId: 'viewer-a',
      reason: 'superseded',
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    });
  });

  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  expect(playerMock.clear).not.toHaveBeenCalled();
  expect(canvas.getAttribute('data-has-picture')).toBe('true');
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );
  expect(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.stop') })).toBeTruthy();
  expect(toast.info).not.toHaveBeenCalled();
  expect(bridge.adminStreamStop).not.toHaveBeenCalled();
});

it('releases the main-process owner when the stream ends without the user stopping', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  bridge.adminStreamStop.mockClear();

  await act(async () => {
    pushStreamEvent({
      type: 'closed',
      sessionId: 'viewer-a',
      reason: 'not-ready',
      detail: {
        reasonCode: 'NO_DESKTOP_SESSION',
        desktopSession: 'none',
        messageZh: '该工作区没有正在运行的桌面会话',
      },
    });
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
  expect(bridge.adminStreamStop).toHaveBeenCalledTimes(1);
  expect(bridge.adminStreamStop).toHaveBeenCalledWith({ workspaceId: 'ws-a' });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  bridge.adminStreamStop.mockClear();
  await act(async () => {
    pushStreamEvent({
      type: 'error',
      sessionId: 'viewer-a',
      failure: { code: 'PSB_STREAM_UNREACHABLE', messageKey: null, message: 'read ECONNRESET' },
    });
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith(i18n.t('remoteWorkspace.session.streamFailed', {
    message: i18n.t('remoteWorkspace.error.unreachable'),
  }));
  expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('ECONNRESET'));
  expect(screen.queryByTestId('remote-workspace-admin-stream-failure')).toBeNull();
});

it('releases the viewer when the panel unmounts while starting (start still in flight)', async () => {
  const view = await renderPanel();
  let resolveStart: (value: unknown) => void = () => {};
  bridge.adminStreamStart.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  expect(bridge.mekaTaskDispatch).toHaveBeenCalledOnce();
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(1);

  view.unmount();
  expect(bridge.adminStreamStop).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-a' });

  await act(async () => {
    resolveStart({ status: STREAM_ACTIVE, workspaceId: 'ws-a', viewerSessionId: 'viewer-a' });
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'ws-a' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('returns to idle when the workspace viewer binding disappears (watchdog / binding change)', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );

  await act(async () => {
    pushContext?.({ context: context({ viewerSessionId: null }) });
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamIdle'),
  );
  const canvas = document.querySelector('canvas') as HTMLCanvasElement;
  expect(canvas.getAttribute('data-has-picture')).toBe('false');
});

it('keeps the stream alive when switching categories (only a hidden tab releases it)', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  await act(async () => {
    pushMekaDecodedFrame(64);
  });
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );

  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  const panel = screen.getByTestId('remote-workspace-admin-connection-panel');
  expect(panel.getAttribute('aria-hidden')).toBe('true');
  expect(bridge.adminStreamStop).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.mekaOverview') }),
    );
  });
  expect(panel.getAttribute('aria-hidden')).toBe('true');
  expect(bridge.adminStreamStop).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  expect(panel.getAttribute('aria-hidden')).toBeNull();
  expect(bridge.adminStreamStart).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('remote-workspace-admin-stream-status').textContent).toBe(
    i18n.t('remoteWorkspace.session.streamLive'),
  );
});

it.each([
  ['local', '127.0.0.1:9000', 'serverLocal', '127.0.0.1:9000'],
  ['custom', '10.0.0.5:7777', 'serverCustom', '10.0.0.5:7777'],
] as const)(
  'labels the %s Unity server address with its concrete value',
  async (_mode, value, labelKey, expectedValue) => {
    bridge.workspaceServerStatus.mockResolvedValue({
      kind: 'ready',
      status: {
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
          redis: { host: '172.25.135.168', port: 1040, password: null },
          datapath: '/workspace/saga2_json',
          group: 'ws-a',
        },
        build: null,
        runtime: null,
        unity: {
          projectPath: '/workspace/saga2_unity',
          configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
          value,
          mode: _mode,
        },
        reasonZh: null,
      },
    });
    await renderPanel();
    const address = await screen.findByTestId('remote-workspace-admin-client-server-address');
    expect(address.textContent).toBe(
      `${i18n.t(`remoteWorkspace.admin.${labelKey}`)}（${expectedValue}）`,
    );
    const controls = screen.getByTestId('remote-workspace-admin-connection-controls');
    expect(controls.className).toContain('[@container(max-width:560px)]:flex-col');
    const factsGrid = screen.getByTestId('remote-workspace-admin-server-facts-compact')
      .firstElementChild as HTMLElement;
    expect(factsGrid.className).toContain('[@container(max-width:560px)]:grid-cols-1');
    expect(factsGrid.className).toContain('[&>div]:border-b-0');
  },
);

it('shows the actual intranet Unity address from status', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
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
        redis: { host: '172.25.135.168', port: 1040, password: null },
        datapath: '/workspace/saga2_json',
        group: 'ws-a',
      },
      build: null,
      runtime: null,
      unity: {
        projectPath: '/workspace/saga2_unity',
        configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
        value: '172.25.135.108:9000',
        mode: 'intranet',
      },
      reasonZh: null,
    },
  });
  await renderPanel();
  expect(
    (await screen.findByTestId('remote-workspace-admin-client-server-address')).textContent,
  ).toBe(`${i18n.t('remoteWorkspace.admin.serverIntranet')}（172.25.135.108:9000）`);
});

it('shows the latest read failure instead of the previous server address', async () => {
  bridge.workspaceServerStatus.mockResolvedValue({
    kind: 'ready',
    status: {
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
        redis: { host: '172.25.135.168', port: 1040, password: null },
        datapath: '/workspace/saga2_json',
        group: 'ws-a',
      },
      build: null,
      runtime: null,
      unity: {
        projectPath: '/workspace/saga2_unity',
        configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
        value: '127.0.0.1:9000',
        mode: 'local',
      },
      reasonZh: null,
    },
  });
  await renderPanel();
  expect(
    (await screen.findByTestId('remote-workspace-admin-client-server-address')).textContent,
  ).toBe(`${i18n.t('remoteWorkspace.admin.serverLocal')}（127.0.0.1:9000）`);

  bridge.workspaceServerStatus.mockResolvedValue({ kind: 'unavailable' });
  await act(async () => {
    pushContext?.({ context: context({ workspaceId: 'ws-b' }) });
  });
  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-client-server-address').textContent).toBe(
      i18n.t('remoteWorkspace.server.readFailed'),
    ),
  );
});

it('refreshes the address from remote status after switching servers', async () => {
  const statusWith = (value: string, mode: string) => ({
    kind: 'ready' as const,
    status: {
      supported: true,
      state: 'stopped' as const,
      checkout: {
        projectId: 2,
        name: 'saga2_server',
        relPath: 'saga2_server',
        path: '/workspace/saga2_server',
        head: 'abc1234',
      },
      config: {
        agentPort: 9000,
        redis: { host: '172.25.135.168', port: 1040, password: null },
        datapath: '/workspace/saga2_json',
        group: 'ws-a',
      },
      build: null,
      runtime: null,
      unity: {
        projectPath: '/workspace/saga2_unity',
        configPath: '/workspace/saga2_unity/Assets/Resources/_CONSTS/SERVER_CONFIG.txt',
        value,
        mode,
      },
      reasonZh: null,
    },
  });
  bridge.workspaceServerStatus.mockResolvedValue(statusWith('127.0.0.1:9000', 'local'));
  await renderPanel();
  await screen.findByTestId('remote-workspace-admin-client-server-address');
  bridge.workspaceServerAction.mockResolvedValue({ kind: 'accepted', operationId: 'op-switch' });
  bridge.workspaceServerOperation.mockResolvedValue({
    kind: 'operation',
    view: {
      operationId: 'op-switch',
      state: 'succeeded',
      progress: null,
      progressEvents: [],
      result: {
        action: 'clear-unity-address',
        status: statusWith('127.0.0.1:9000', 'local').status,
        resultZh: '已切换',
        errorZh: null,
      },
      errorCode: null,
      errorZh: null,
    },
  });
  bridge.workspaceServerStatus.mockResolvedValue(statusWith('172.25.135.108:9000', 'intranet'));
  const switchButton = screen.getByRole('button', {
    name: `${i18n.t('remoteWorkspace.admin.switchServer')}: ${i18n.t('remoteWorkspace.admin.serverLocal')}`,
  });
  fireEvent.pointerDown(switchButton, { button: 0, ctrlKey: false });
  fireEvent.click(
    screen.getByRole('menuitem', { name: i18n.t('remoteWorkspace.admin.serverIntranet') }),
  );
  await waitFor(() =>
    expect(screen.getByTestId('remote-workspace-admin-client-server-address').textContent).toBe(
      `${i18n.t('remoteWorkspace.admin.serverIntranet')}（172.25.135.108:9000）`,
    ),
  );
  expect(bridge.workspaceServerStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(bridge.workspaceServerStatus).toHaveBeenLastCalledWith({ workspaceId: 'ws-a' });
});

it('lays out remote connection as bounded controls above the stream stage', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  const controls = screen.getByTestId('remote-workspace-admin-connection-controls');
  const server = screen.getByTestId('remote-workspace-admin-server-column');
  const client = screen.getByTestId('remote-workspace-admin-client-column');
  const streamControls = screen.getByTestId('remote-workspace-admin-stream-controls-row');
  const stage = screen.getByTestId('remote-workspace-admin-stream-stage');
  const clientControls = screen.getByTestId('remote-workspace-admin-client-controls');
  expect(clientControls.className).toContain('flex-nowrap');
  expect(clientControls.parentElement?.className).toContain('h-9');
  expect(screen.getByTestId('remote-workspace-admin-stream-controls').className).toContain(
    'flex-nowrap',
  );
  expect(controls.contains(client)).toBe(true);
  expect(controls.contains(server)).toBe(true);
  expect(client.compareDocumentPosition(server) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(controls.contains(stage)).toBe(false);
  expect(
    streamControls.contains(screen.getByTestId('remote-workspace-admin-stream-controls')),
  ).toBe(true);
  expect(
    controls.compareDocumentPosition(streamControls) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    streamControls.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it('keeps the server column mounted inside the remote connection panel after switching away', async () => {
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  const panel = screen.getByTestId('remote-workspace-admin-connection-panel');
  const serverColumn = screen.getByTestId('remote-workspace-admin-server-column');
  expect(panel.getAttribute('aria-hidden')).toBeNull();

  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  expect(screen.getByTestId('remote-workspace-admin-connection-panel')).toBe(panel);
  expect(screen.getByTestId('remote-workspace-admin-server-column')).toBe(serverColumn);
  expect(panel.getAttribute('aria-hidden')).toBe('true');

  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.connection') }),
    );
  });
  expect(screen.getByTestId('remote-workspace-admin-server-column')).toBe(serverColumn);
  expect(panel.getAttribute('aria-hidden')).toBeNull();
});

it('releases the viewer exactly once after unmount and ignores late writes', async () => {
  const view = await renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('remoteWorkspace.session.start') }));
  });
  view.unmount();
  expect(bridge.adminStreamStop).toHaveBeenCalledTimes(1);
  pushStreamEvent({ type: 'frame', sessionId: 'viewer-a', payload: new ArrayBuffer(64) });
  pushStreamEvent({
    type: 'error',
    sessionId: 'viewer-a',
    failure: { code: 'PSB_STREAM_UNREACHABLE', messageKey: null, message: 'late' },
  });
  expect(bridge.adminStreamStop).toHaveBeenCalledTimes(1);
});

it('shows the VCS notice instead of a generic error when both would appear (one fact, one surface)', async () => {
  bridge.adminContext.mockResolvedValue({
    context: context({ occupancy: { occupied: false, byMe: false, personName: '' } }),
  });
  bridge.occupyWorkspace.mockRejectedValue(new Error('[PSB_WORKSPACE_VCS_DIRTY] 有未提交修改'));
  bridge.workspaceVcsNotice.mockResolvedValue({ workspaceId: 'ws-a', notice: VCS_ADVISORY });
  await renderPanel();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('remoteWorkspace.admin.actionOccupy') }),
    );
  });
  expect(toast.error).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  expect(screen.getByTestId('workspace-vcs-notice').textContent).toContain(VCS_ADVISORY.messageZh);
});

it('disables the version-control actions when the workspace context is stale', async () => {
  bridge.adminContext.mockResolvedValue({ context: staleContext() });
  await renderPanel();
  await act(async () => {
    pushVcsNotice(VCS_ADVISORY);
  });
  await act(async () => {
    fireEvent.click(
      screen.getByRole('tab', { name: i18n.t('remoteWorkspace.admin.categories.versionControl') }),
    );
  });
  expect(screen.getByTestId('workspace-vcs-read-only-hint').textContent).toBe(
    i18n.t('remoteWorkspace.admin.staleUnavailableAction'),
  );
  expect(screen.queryByRole('button', { name: '一键清理' })).toBeNull();
});

it('does not read the workspace context while the tab is hidden, and loads as soon as it is shown', async () => {
  const view = render(
    <RemoteWorkspaceAdminPanel
      state={{}}
      ctx={ctx('local-a', 'psb:psb-a')}
      active={false}
      shellVisible
    />,
  );
  await act(async () => {});
  expect(bridge.adminContext).not.toHaveBeenCalled();

  view.rerender(
    <RemoteWorkspaceAdminPanel state={{}} ctx={ctx('local-a', 'psb:psb-a')} active shellVisible />,
  );
  await act(async () => {});
  expect(bridge.adminContext).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('remote-workspace-admin-workspace-name').textContent).toBe('proj-a');
});

it('ships localized copy for the new page actions and details fields', () => {
  for (const key of [
    'remoteWorkspace.admin.actionOccupy',
    'remoteWorkspace.admin.actionRelease',
    'remoteWorkspace.admin.actionOpenWeb',
    'remoteWorkspace.admin.occupancyMine',
    'remoteWorkspace.admin.occupancyFree',
    'remoteWorkspace.admin.occupancySelfValue',
    'remoteWorkspace.admin.actionOccupyDone',
    'remoteWorkspace.admin.actionReleaseDone',
    'remoteWorkspace.admin.enterFullscreen',
    'remoteWorkspace.admin.exitFullscreen',
    'remoteWorkspace.admin.detailLastError',
    'remoteWorkspace.admin.detailReasonCode',
    'remoteWorkspace.admin.detailDesktopSession',
    'remoteWorkspace.admin.desktopSessionNone',
    'remoteWorkspace.admin.desktopSessionStarting',
    'remoteWorkspace.admin.desktopSessionRunning',
    'remoteWorkspace.admin.inputInteractive',
    'remoteWorkspace.admin.inputCaptured',
    'remoteWorkspace.admin.inputReadOnly',
    'remoteWorkspace.admin.inputInteractiveHint',
    'remoteWorkspace.admin.inputCapturedHintWindows',
    'remoteWorkspace.admin.inputCapturedHintMac',
    'remoteWorkspace.admin.inputReadOnlyHint',
    'remoteWorkspace.admin.streamInfo',
    'remoteWorkspace.admin.streamInfoClose',
    'remoteWorkspace.admin.streamInfoCodec',
    'remoteWorkspace.admin.streamInfoBitrate',
    'remoteWorkspace.admin.streamInfoDecodeTime',
    'remoteWorkspace.admin.streamInfoDropped',
    'remoteWorkspace.admin.streamInfoQueue',
    'remoteWorkspace.admin.streamInfoConnection',
    'remoteWorkspace.admin.exitFullscreenEsc',
    'remoteWorkspace.admin.staleMissingTitle',
    'remoteWorkspace.admin.staleMissingHint',
    'remoteWorkspace.admin.staleMissingAction',
    'remoteWorkspace.admin.staleUnavailableTitle',
    'remoteWorkspace.admin.staleUnavailableHint',
    'remoteWorkspace.admin.staleUnavailableAction',
    'remoteWorkspace.admin.staleUnknownWorkspaceAction',
    'remoteWorkspace.admin.staleOccupancy',
    'remoteWorkspace.session.streamUnsupported',
    'remoteWorkspace.session.stopFailed',
  ]) {
    expect(i18n.t(key)).not.toBe(key);
  }
});
