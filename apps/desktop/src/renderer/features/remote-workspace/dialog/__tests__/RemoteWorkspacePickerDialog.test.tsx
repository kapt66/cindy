// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import type { PsbOccupyWorkspaceResult } from '../../../../../shared/psb-remote-workspace';
import {
  createdWorkspaceResult,
  deferred,
  installPsbBridge,
  makeLegacyVcsNotice,
  makeOccupiedByMeWorkspace,
  makeOccupiedByOtherWorkspace,
  makePsbWorkspace,
  occupiedByMeResult,
  uninstallPsbBridge,
} from '../../__tests__/psbTestFixtures';
import { resetWorkspaceVcsNoticeStoreForTest } from '../../vcs/vcsNoticeStore';
import { PSB_OCCUPY_TIMEOUT_MS } from '../usePsbWorkspaceSelection';
import { RemoteWorkspacePickerDialog } from '../RemoteWorkspacePickerDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) => {
      if (options?.name) return `${key}#${options.name}`;
      if (options?.directory) return `${key}#${options.directory}`;
      return key;
    },
  }),
}));

const CONFIRM_TITLE_KEY = 'remoteWorkspace.dialog.confirmOccupy.title';
const CONFIRM_BODY_KEY = 'remoteWorkspace.dialog.confirmOccupy.body';
const CONFIRM_CONFIRM_KEY = 'remoteWorkspace.dialog.confirmOccupy.confirm';
const CONFIRM_CANCEL_KEY = 'remoteWorkspace.dialog.confirmOccupy.cancel';

function renderDialog(
  overrides: {
    onCreated?: ReturnType<typeof vi.fn>;
    onOpenChange?: ReturnType<typeof vi.fn>;
    initialTab?: 'existing' | 'create';
  } = {},
) {
  const onCreated = overrides.onCreated ?? vi.fn();
  const onOpenChange = overrides.onOpenChange ?? vi.fn();
  const utils = render(
    <ConfirmDialogProvider>
      <RemoteWorkspacePickerDialog
        open
        initialTab={overrides.initialTab}
        onOpenChange={onOpenChange}
        onCreated={onCreated}
      />
    </ConfirmDialogProvider>,
  );
  return { onCreated, onOpenChange, ...utils };
}

async function acceptOccupyPrompt() {
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
}

function expectNoOccupyPrompt() {
  expect(screen.queryByRole('alertdialog')).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWorkspaceVcsNoticeStoreForTest();
});
afterEach(() => {
  vi.useRealTimers();
  uninstallPsbBridge();
});

describe('RemoteWorkspacePickerDialog', () => {
  it('prefills the note, clamps 30 code points and sends it with occupy', async () => {
    const workspace = makePsbWorkspace({ note: '已有备注' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    const input = within(prompt).getByTestId('psb-occupy-note-input');
    expect((input as HTMLInputElement).value).toBe('已有备注');
    fireEvent.change(input, { target: { value: '备'.repeat(31) } });
    expect((input as HTMLInputElement).value).toBe('备'.repeat(30));
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
    await waitFor(() =>
      expect(bridge.occupyWorkspace).toHaveBeenCalledWith({
        workspaceId: 'workspace-1',
        note: '备'.repeat(30),
      }),
    );
  });

  it('clears a prefilled note without sending an empty override', async () => {
    const workspace = makePsbWorkspace({ note: '已有备注' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    fireEvent.click(within(prompt).getByTestId('psb-occupy-note-clear'));
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
    await waitFor(() =>
      expect(bridge.occupyWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace-1' }),
    );
  });

  it('shows a note in the workspace row only when present', async () => {
    installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          makePsbWorkspace({ id: 'with-note', note: '单行备注' }),
          makePsbWorkspace({ id: 'without-note', note: '' }),
        ],
      })),
    });
    renderDialog();
    const withNote = await screen.findByTestId('psb-workspace-row-with-note-note');
    expect(withNote.textContent).toBe('单行备注');
    expect(withNote.getAttribute('title')).toBe('单行备注');
    expect(screen.queryByTestId('psb-workspace-row-without-note-note')).toBeNull();
  });

  it('已占用行显示占用人，统一按毫秒起点更新秒级时长，不重新读取列表', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const mekaNow = Date.UTC(2026, 11, 2, 2);
    vi.setSystemTime(mekaNow);
    const mekaMine = makeOccupiedByMeWorkspace({ id: 'workspace-mine' });
    const mekaLongOccupant = 'long-example-name@collaboration.example.invalid';
    const mekaOther = makeOccupiedByOtherWorkspace();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          { ...mekaMine, occupancy: { ...mekaMine.occupancy, occupiedAt: mekaNow - 90_061_900 } },
          {
            ...mekaOther,
            occupancy: {
              ...mekaOther.occupancy,
              personName: mekaLongOccupant,
              occupiedAt: mekaNow - 59_900,
            },
          },
          {
            ...mekaOther,
            id: 'workspace-legacy',
            occupancy: { ...mekaOther.occupancy, personName: '', occupiedAt: null },
          },
        ],
      })),
    });

    const { unmount } = renderDialog();
    await act(async () => {
      await Promise.resolve();
    });
    const mekaMineRow = screen.getByTestId('psb-workspace-row-workspace-mine');
    const mekaOtherRow = screen.getByTestId('psb-workspace-row-workspace-other');
    const mekaLegacyRow = screen.getByTestId('psb-workspace-row-workspace-legacy');
    expect(
      within(mekaMineRow).getByText('remoteWorkspace.admin.occupancySelfValue#我'),
    ).toBeTruthy();
    expect(within(mekaMineRow).getByText('25:01:01')).toBeTruthy();
    expect(within(mekaOtherRow).getByText(mekaLongOccupant)).toHaveProperty(
      'title',
      mekaLongOccupant,
    );
    expect(within(mekaOtherRow).getByText('00:00:59')).toBeTruthy();
    expect((mekaOtherRow as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(mekaLegacyRow).getByText('remoteWorkspace.admin.occupancyTakenByOther'),
    ).toBeTruthy();
    expect(mekaLegacyRow.querySelector('time')).toBeNull();

    act(() => mekaMineRow.focus());
    const mekaMineName = mekaMineRow.getAttribute('aria-label') ?? '';
    expect(mekaMineName).toContain('remoteWorkspace.admin.occupancySelfValue#我');
    expect(mekaMineName).not.toContain('25:01:01');
    expect(screen.getByRole('option', { name: mekaMineName, description: '25:01:01' })).toBe(
      mekaMineRow,
    );
    expect(vi.getTimerCount()).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(within(mekaMineRow).getByText('25:01:02')).toBeTruthy();
    expect(screen.getByRole('option', { name: mekaMineName, description: '25:01:02' })).toBe(
      mekaMineRow,
    );
    expect(document.activeElement).toBe(mekaMineRow);
    expect(within(mekaOtherRow).getByText('00:01:00')).toBeTruthy();
    expect(bridge.listWorkspaces).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('工作区列表可刷新和关闭，行与键盘操作不会占用或创建', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.UTC(2026, 11, 2, 2));
    const mekaOther = makeOccupiedByOtherWorkspace();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          makePsbWorkspace(),
          { ...mekaOther, occupancy: { ...mekaOther.occupancy, occupiedAt: Date.now() - 59_000 } },
        ],
      })),
    });
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialogProvider>
        <RemoteWorkspacePickerDialog open mekaReadOnly onOpenChange={onOpenChange} />
      </ConfirmDialogProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const mekaBrowser = screen.getByRole('dialog', {
      name: 'remoteWorkspace.dialog.mekaWorkspaceList',
    });
    expect(within(mekaBrowser).queryByRole('listbox')).toBeNull();
    const mekaList = within(mekaBrowser).getByRole('list');
    const [mekaFreeRow, mekaOtherRow] = within(mekaList).getAllByRole('listitem');
    expect(mekaFreeRow.tabIndex).toBe(-1);
    expect(mekaFreeRow.querySelector('time')).toBeNull();
    expect(within(mekaList).queryByRole('button')).toBeNull();
    expect(within(mekaOtherRow).getByText('张三')).toBeTruthy();
    expect(within(mekaOtherRow).getByText('00:00:59')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    const mekaElapsed = within(mekaOtherRow).getByText('00:01:00');
    expect(mekaElapsed.closest('[aria-live], [role="status"]')).toBeNull();
    expect(bridge.listWorkspaces).toHaveBeenCalledTimes(1);
    fireEvent.click(mekaFreeRow);
    fireEvent.keyDown(mekaFreeRow, { key: 'Enter' });
    expectNoOccupyPrompt();

    const mekaRefresh = within(mekaBrowser).getByRole('button', {
      name: 'remoteWorkspace.dialog.refresh',
    });
    const mekaClose = within(mekaBrowser).getByRole('button', {
      name: 'remoteWorkspace.dialog.mekaWorkspaceListClose',
    });
    expect(within(mekaBrowser).getAllByRole('button')).toEqual([mekaRefresh, mekaClose]);
    await act(async () => {
      fireEvent.click(mekaRefresh);
    });
    expect(bridge.listWorkspaces).toHaveBeenCalledTimes(2);
    fireEvent.click(mekaClose);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
    expect(bridge.createWorkspace).not.toHaveBeenCalled();
    expect(bridge.createSession).not.toHaveBeenCalled();
    expect(bridge.listClients).not.toHaveBeenCalled();
    expect(bridge.listProjectTemplates).not.toHaveBeenCalled();
  });

  it('无人占用的行点击先弹占用确认；取消则不占用、不选中', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    fireEvent.click(screen.getByTestId('psb-workspace-row-workspace-1'));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    const picker = screen.getByTestId('remote-workspace-picker-dialog');
    expect(picker.className).toContain('z-modal');
    expect(picker.className).not.toContain('z-[10001]');

    const prompt = await screen.findByRole('alertdialog');
    expect(within(prompt).getByText(`${CONFIRM_TITLE_KEY}#saga2_design`)).toBeTruthy();
    expect(within(prompt).getByText(CONFIRM_BODY_KEY)).toBeTruthy();
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();

    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CANCEL_KEY }));
    await waitFor(() => expectNoOccupyPrompt());
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
    ).toBeNull();
    expect((screen.getByTestId('psb-start-session') as HTMLButtonElement).disabled).toBe(true);
  });

  it('确认后只占用一次，主按钮直接交接已占用载荷（不再第二次占用）', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    const { onCreated, onOpenChange } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();

    await waitFor(() =>
      expect(
        screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
      ).toBe('true'),
    );
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    expect(bridge.occupyWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace-1' });

    fireEvent.click(screen.getByTestId('psb-start-session'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      clientId: 'client-1',
      clientName: '设计机-01',
      workspaceTitle: 'SAGA2 设计',
      directoryName: 'saga2_design',
    });
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('mine 行直接选中：不弹占用确认、不调用 occupy，可直接交接', async () => {
    const mine = makeOccupiedByMeWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [mine] })),
    });
    const { onCreated } = renderDialog();
    const row = await screen.findByTestId('psb-workspace-row-workspace-1');
    fireEvent.click(row);

    expectNoOccupyPrompt();
    await waitFor(() => expect(row.getAttribute('data-selected')).toBe('true'));
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(row.querySelector('[title]')).toBeTruthy();

    fireEvent.click(screen.getByTestId('psb-start-session'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      clientId: 'client-1',
      clientName: '设计机-01',
      workspaceTitle: 'SAGA2 设计',
      directoryName: 'saga2_design',
    });
  });

  it('取消新行的确认时保持原有 mine 选择（原选择没有被归还）', async () => {
    const mine = makeOccupiedByMeWorkspace({ id: 'workspace-mine', title: '我的工作区' });
    const free = makePsbWorkspace({ id: 'workspace-free', title: '空闲工作区' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [mine, free] })),
    });
    const { onCreated } = renderDialog();
    const mineRow = await screen.findByTestId('psb-workspace-row-workspace-mine');
    fireEvent.click(mineRow);
    await waitFor(() => expect(mineRow.getAttribute('data-selected')).toBe('true'));

    fireEvent.click(screen.getByTestId('psb-workspace-row-workspace-free'));
    const prompt = await screen.findByRole('alertdialog');
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CANCEL_KEY }));
    await waitFor(() => expectNoOccupyPrompt());
    expect(mineRow.getAttribute('data-selected')).toBe('true');
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('psb-start-session'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0]?.[0]).toMatchObject({ workspaceId: 'workspace-mine' });
  });

  it('他人占用 / 离线行原生 disabled：点击无效、不弹确认、不发占用', async () => {
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          makeOccupiedByOtherWorkspace(),
          makePsbWorkspace({
            id: 'workspace-offline',
            clientOnline: false,
            usable: false,
            unusableReason: 'client-offline',
          }),
        ],
      })),
    });

    renderDialog();
    const otherRow = await screen.findByTestId('psb-workspace-row-workspace-other');
    const offlineRow = screen.getByTestId('psb-workspace-row-workspace-offline');
    expect((otherRow as HTMLButtonElement).disabled).toBe(true);
    expect((offlineRow as HTMLButtonElement).disabled).toBe(true);
    expect(otherRow.getAttribute('data-lock-state')).toBe('other');
    expect(otherRow.getAttribute('title')).toBe('remoteWorkspace.error.occupiedByOther#张三');
    expect(otherRow.textContent).toContain('remoteWorkspace.badge.occupied');
    expect(otherRow.textContent).not.toContain('remoteWorkspace.error.occupiedByOther');
    expect(otherRow.querySelector('[data-lock-state="other"]')).toBeNull();
    expect(offlineRow.textContent).toContain('remoteWorkspace.badge.offline');
    expect(otherRow.getAttribute('tabindex')).toBe('-1');
    expect(offlineRow.getAttribute('tabindex')).toBe('-1');

    fireEvent.click(otherRow);
    fireEvent.click(offlineRow);
    expectNoOccupyPrompt();
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
  });

  it('确认占用成功后切换选择：已占用但未交接的工作区被归还一次', async () => {
    const first = makePsbWorkspace({ id: 'workspace-a', title: 'A' });
    const second = makePsbWorkspace({ id: 'workspace-b', title: 'B' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [first, second] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(first)),
    });
    renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-a'));
    await acceptOccupyPrompt();
    await waitFor(() =>
      expect(
        screen.getByTestId('psb-workspace-row-workspace-a').getAttribute('data-selected'),
      ).toBe('true'),
    );

    fireEvent.click(screen.getByTestId('psb-workspace-row-workspace-b'));
    await screen.findByRole('alertdialog');
    await waitFor(() =>
      expect(bridge.releaseWorkspace).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'workspace-a',
      }),
    );
    expect(
      screen.getByTestId('psb-workspace-row-workspace-a').getAttribute('data-selected'),
    ).toBeNull();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: CONFIRM_CANCEL_KEY }),
    );
    await waitFor(() => expectNoOccupyPrompt());
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    expect(bridge.releaseWorkspace).toHaveBeenCalledTimes(1);
  });

  it('关闭弹窗归还未交接的占用，且只归还一次', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    const { onCreated, onOpenChange } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();
    await waitFor(() =>
      expect(
        screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
      ).toBe('true'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() =>
      expect(bridge.releaseWorkspace).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'workspace-1',
      }),
    );
    expect(bridge.releaseWorkspace).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('交接成功后关闭不再归还未交接占用（释放责任已转给草稿 / 任务）', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    const { onCreated } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();
    await waitFor(() =>
      expect(
        screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
      ).toBe('true'),
    );
    fireEvent.click(screen.getByTestId('psb-start-session'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.cancel' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(bridge.releaseWorkspace).not.toHaveBeenCalled();
  });

  it.skip('新建工作区成功后列表出现该工作区并被选中（provisioning 不弹占用确认）【新建工作区页签暂屏蔽：CREATE_WORKSPACE_TAB_ENABLED=false】', async () => {
    const existing = makePsbWorkspace({ id: 'workspace-existing', title: '旧工作区' });
    const created = makePsbWorkspace({
      id: 'workspace-created',
      title: '新工作区',
      state: 'provisioning',
    });
    let createdOnce = false;
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: createdOnce ? [existing, created] : [existing],
      })),
      createWorkspace: vi.fn(async () => {
        createdOnce = true;
        return createdWorkspaceResult(created);
      }),
    });
    renderDialog();
    fireEvent.click(await screen.findByRole('tab', { name: 'remoteWorkspace.dialog.tabCreate' }));
    fireEvent.click(await screen.findByTestId('psb-client-row-client-1'));
    fireEvent.click(await screen.findByTestId('psb-template-row-saga2_design'));
    fireEvent.click(screen.getByTestId('psb-create-workspace'));
    await waitFor(() =>
      expect(bridge.createWorkspace).toHaveBeenCalledWith({
        clientId: 'client-1',
        templateKey: 'saga2_design',
      }),
    );
    const createdRow = await screen.findByTestId('psb-workspace-row-workspace-created');
    expect(createdRow.getAttribute('data-selected')).toBe('true');
    expect(createdRow.textContent).toContain('remoteWorkspace.badge.pending');
    expectNoOccupyPrompt();
    expect((screen.getByTestId('psb-start-session') as HTMLButtonElement).disabled).toBe(true);
  });

  it('labels workspace rows with the directory name, keeping template · machine as secondary text', async () => {
    installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          makePsbWorkspace({
            id: '9c747178aabbccdd',
            title: 'saga2_project',
            templateTitle: 'saga2_project',
            directoryName: 'saga2_project-3',
            clientName: '打包机',
          }),
          makePsbWorkspace({
            id: 'aa11bb22cc33',
            title: '我的项目',
            templateTitle: 'SAGA2 设计',
            directoryName: null,
            clientName: '打包机',
          }),
        ],
      })),
    });
    renderDialog();
    const row = await screen.findByTestId('psb-workspace-row-9c747178aabbccdd');
    expect(within(row).getByText('saga2_project-3')).toHaveProperty(
      'title',
      'saga2_project-3 · 9c747178aabbccdd',
    );
    expect(row.querySelector('[title="saga2_project · 打包机"]')?.textContent).toBe(
      'saga2_project · 打包机',
    );
    expect(row.textContent).not.toContain('remoteWorkspace.dialog.directorySecondary');
    expect(row.textContent).not.toContain('目录：');
    const legacy = screen.getByTestId('psb-workspace-row-aa11bb22cc33');
    expect(within(legacy).getByText('我的项目')).toHaveProperty('title', '我的项目 · aa11bb22cc33');
    expect(legacy.querySelector('[title="SAGA2 设计 · 打包机"]')?.textContent).toBe(
      'SAGA2 设计 · 打包机',
    );
  });

  it('新建工作区页签暂屏蔽：initialTab=create 也落在选择页签且没有页签切换', async () => {
    installPsbBridge();
    renderDialog({ initialTab: 'create' });
    expect(await screen.findByTestId('psb-workspace-list')).toBeTruthy();
    expect(screen.queryByTestId('psb-workspace-create-form')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('占用被他人抢走时不回调、不关闭、保持未选中，并显示占用人姓名', async () => {
    const userWorkspace = makePsbWorkspace({});
    let listCall = 0;
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => {
        listCall += 1;
        return { workspaces: [listCall === 1 ? userWorkspace : makeOccupiedByOtherWorkspace()] };
      }),
      occupyWorkspace: vi.fn(async () => {
        throw Object.assign(new Error('张三'), { code: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER' });
      }),
    });

    const { onCreated, onOpenChange } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();

    await waitFor(() => expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1));
    expect(bridge.createSession).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(
      screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
    ).toBeNull();
    expect(
      (await screen.findAllByText('remoteWorkspace.error.occupiedByOther#张三')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('remoteWorkspace.error.unknown')).toBeNull();
  });

  it('hydrates the legacy 409 notice and shows it inline instead of the generic error', async () => {
    const workspace = makePsbWorkspace({});
    installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => {
        throw Object.assign(new Error('工作区有未提交修改'), {
          code: 'PSB_WORKSPACE_VCS_DIRTY',
        });
      }),
      workspaceVcsNotice: vi.fn(async () => ({
        workspaceId: 'workspace-1',
        notice: makeLegacyVcsNotice(),
      })),
    });
    const { onCreated } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();
    await waitFor(() => expect(screen.getByTestId('workspace-vcs-notice')).toBeTruthy());
    const inline = screen.getByTestId('workspace-vcs-notice');
    expect(inline.dataset['variant']).toBe('inline');
    expect(inline.dataset['advisory']).toBe('false');
    expect(inline.textContent).toContain('工作区有未提交修改：1 个检出');
    expect(inline.textContent).toContain('重试检查');
    expect(screen.queryByText('remoteWorkspace.vcs.dirty')).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
    ).toBeNull();
  });

  it('连续点击确认只发起一次占用，交接只回调一次', async () => {
    const workspace = makePsbWorkspace({});
    const pending = deferred<PsbOccupyWorkspaceResult>();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(() => pending.promise),
    });
    const { onCreated } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    const accept = within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY });
    fireEvent.click(accept);
    fireEvent.click(accept);
    const row = screen.getByTestId('psb-workspace-row-workspace-1');
    await waitFor(() => expect(row.getAttribute('aria-busy')).toBe('true'));
    expect(row.getAttribute('title')).toBe('remoteWorkspace.dialog.confirmOccupy.occupying');
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    pending.resolve(occupiedByMeResult(workspace));
    await waitFor(() => expect(row.getAttribute('data-selected')).toBe('true'));
    fireEvent.click(screen.getByTestId('psb-start-session'));
    fireEvent.click(screen.getByTestId('psb-start-session'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(bridge.createSession).not.toHaveBeenCalled();
  });

  it('忙时 Cancel 可退出，迟到的占用成功会被释放（不留无名锁）', async () => {
    const workspace = makePsbWorkspace({});
    const pending = deferred<PsbOccupyWorkspaceResult>();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(() => pending.promise),
    });
    const { onCreated, onOpenChange } = renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    await acceptOccupyPrompt();
    await waitFor(() => expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1));
    const start = screen.getByTestId('psb-start-session');
    await waitFor(() => expect(start.getAttribute('aria-busy')).toBe('true'));
    expect((start as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'remoteWorkspace.dialog.cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    pending.resolve(occupiedByMeResult(workspace));
    await waitFor(() =>
      expect(bridge.releaseWorkspace).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'workspace-1',
      }),
    );
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('占用超时给出可行动失败；超时后才成功的占用同样会被释放', async () => {
    const workspace = makePsbWorkspace({});
    const pending = deferred<PsbOccupyWorkspaceResult>();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(() => pending.promise),
    });
    renderDialog();
    fireEvent.click(await screen.findByTestId('psb-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    vi.useFakeTimers();
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PSB_OCCUPY_TIMEOUT_MS + 1);
    });
    expect(screen.getByText('remoteWorkspace.error.unreachable')).toBeTruthy();
    expect(
      screen.getByTestId('psb-workspace-row-workspace-1').getAttribute('data-selected'),
    ).toBeNull();
    pending.resolve(occupiedByMeResult(workspace));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace-1' });
  });

  it('listbox 方向键只移动焦点：不占用、不弹确认、不改变选中', async () => {
    installPsbBridge({
      listWorkspaces: vi.fn(async () => ({
        workspaces: [
          makePsbWorkspace({ id: 'workspace-a', title: 'A' }),
          makePsbWorkspace({ id: 'workspace-b', title: 'B' }),
        ],
      })),
    });
    renderDialog();
    const rowA = await screen.findByTestId('psb-workspace-row-workspace-a');
    const rowB = screen.getByTestId('psb-workspace-row-workspace-b');
    expect(rowA.getAttribute('tabindex')).toBe('0');
    expect(rowB.getAttribute('tabindex')).toBe('-1');
    rowA.focus();
    fireEvent.keyDown(rowA, { key: 'ArrowDown' });
    await waitFor(() => expect(rowB.getAttribute('tabindex')).toBe('0'));
    expect(document.activeElement).toBe(rowB);
    expect(rowA.getAttribute('aria-selected')).toBe('false');
    expect(rowB.getAttribute('aria-selected')).toBe('false');
    expectNoOccupyPrompt();
    expect(rowB.getAttribute('data-selected')).toBeNull();
  });
});
