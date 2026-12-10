// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import type { PsbOccupyWorkspaceResult } from '../../../../../shared/psb-remote-workspace';
import {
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
import { PsbWorkspacePicker } from '../PsbWorkspacePicker';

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
const CONFIRM_CONFIRM_KEY = 'remoteWorkspace.dialog.confirmOccupy.confirm';
const CONFIRM_CANCEL_KEY = 'remoteWorkspace.dialog.confirmOccupy.cancel';

function renderPicker(overrides: Partial<Parameters<typeof PsbWorkspacePicker>[0]> = {}) {
  const onSelect = vi.fn();
  const onCreate = vi.fn();
  const utils = render(
    <ConfirmDialogProvider>
      <PsbWorkspacePicker
        open
        selectedWorkspaceId={null}
        onSelect={onSelect}
        onCreate={onCreate}
        {...overrides}
      />
    </ConfirmDialogProvider>,
  );
  return { onSelect, onCreate, ...utils };
}

async function acceptOccupyPrompt() {
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWorkspaceVcsNoticeStoreForTest();
});
afterEach(() => {
  cleanup();
  uninstallPsbBridge();
});

describe('PsbWorkspacePicker', () => {
  it('草稿页占用确认复用备注输入并随占用发送', async () => {
    const workspace = makePsbWorkspace({ note: '草稿备注' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    renderPicker({ selectedWorkspaceId: 'workspace-1' });
    fireEvent.click(await screen.findByTestId('psb-picker-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    const input = within(prompt).getByTestId('psb-occupy-note-input');
    expect((input as HTMLInputElement).value).toBe('草稿备注');
    fireEvent.change(input, { target: { value: '草稿新备注' } });
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
    await waitFor(() =>
      expect(bridge.occupyWorkspace).toHaveBeenCalledWith({
        workspaceId: 'workspace-1',
        note: '草稿新备注',
      }),
    );
  });

  it('无人占用：点击先弹占用确认，确认后占用一次并回传工作区级载荷', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    const { onSelect } = renderPicker({ selectedWorkspaceId: 'workspace-1' });
    const row = await screen.findByTestId('psb-picker-workspace-row-workspace-1');
    expect(row.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(row);
    const prompt = await screen.findByRole('alertdialog');
    expect(within(prompt).getByText(`${CONFIRM_TITLE_KEY}#saga2_design`)).toBeTruthy();
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();

    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CONFIRM_KEY }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(bridge.occupyWorkspace).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-1' });
    await waitFor(() =>
      expect(bridge.workspaceVcsNotice).toHaveBeenCalledWith({ workspaceId: 'workspace-1' }),
    );
    expect(onSelect).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      clientId: 'client-1',
      clientName: '设计机-01',
      workspaceTitle: 'SAGA2 设计',
      directoryName: 'saga2_design',
    });
  });

  it('取消占用确认：不发 occupy、不回调、不选中', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => occupiedByMeResult(workspace)),
    });
    const { onSelect } = renderPicker();
    fireEvent.click(await screen.findByTestId('psb-picker-workspace-row-workspace-1'));
    const prompt = await screen.findByRole('alertdialog');
    fireEvent.click(within(prompt).getByRole('button', { name: CONFIRM_CANCEL_KEY }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('mine 行直接交接：不弹占用确认、不调用 occupy', async () => {
    const mine = makeOccupiedByMeWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [mine] })),
    });
    const { onSelect } = renderPicker();
    fireEvent.click(await screen.findByTestId('psb-picker-workspace-row-workspace-1'));
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      clientId: 'client-1',
      clientName: '设计机-01',
      workspaceTitle: 'SAGA2 设计',
      directoryName: 'saga2_design',
    });
  });

  it('keeps unavailable workspaces visible but disabled, with the reason in the row tooltip', async () => {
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

    const { onSelect } = renderPicker();
    const other = await screen.findByTestId('psb-picker-workspace-row-workspace-other');
    expect((other as HTMLButtonElement).disabled).toBe(true);
    expect(other.getAttribute('data-available')).toBe('false');
    expect(other.getAttribute('title')).toBe('remoteWorkspace.error.occupiedByOther#张三');
    expect(other.textContent).toContain('remoteWorkspace.badge.occupied');
    expect(other.querySelector('[data-lock-state="other"]')).toBeNull();

    const offline = screen.getByTestId('psb-picker-workspace-row-workspace-offline');
    expect((offline as HTMLButtonElement).disabled).toBe(true);
    expect(offline.textContent).toContain('remoteWorkspace.badge.offline');

    fireEvent.click(other);
    fireEvent.click(offline);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not select anything when occupying is rejected (shows readable error with occupier)', async () => {
    const workspace = makePsbWorkspace({});
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(async () => {
        throw Object.assign(new Error('张三'), { code: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER' });
      }),
    });

    const { onSelect } = renderPicker();
    fireEvent.click(await screen.findByTestId('psb-picker-workspace-row-workspace-1'));
    await acceptOccupyPrompt();

    await waitFor(() => expect(bridge.occupyWorkspace).toHaveBeenCalledTimes(1));
    expect(onSelect).not.toHaveBeenCalled();
    expect(
      (await screen.findAllByText('remoteWorkspace.error.occupiedByOther#张三')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('remoteWorkspace.error.unknown')).toBeNull();
  });

  it('hydrates the legacy 409 notice inline instead of the generic error when occupying is rejected', async () => {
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

    const { onSelect } = renderPicker();
    fireEvent.click(await screen.findByTestId('psb-picker-workspace-row-workspace-1'));
    await acceptOccupyPrompt();

    const inline = await screen.findByTestId('workspace-vcs-notice');
    expect(inline.dataset['variant']).toBe('inline');
    expect(inline.dataset['advisory']).toBe('false');
    expect(inline.textContent).toContain('工作区有未提交修改：1 个检出');
    expect(inline.textContent).toContain('重试检查');
    expect(screen.queryByText('remoteWorkspace.vcs.dirty')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('opens the existing create-workspace form through the create entry', async () => {
    installPsbBridge({ listWorkspaces: vi.fn(async () => ({ workspaces: [] })) });

    const { onCreate } = renderPicker();
    fireEvent.click(await screen.findByTestId('psb-picker-create-workspace'));

    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('disables every row and the create entry while the draft has an in-flight operation', async () => {
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [makePsbWorkspace({})] })),
    });
    const { onSelect } = renderPicker({ disabled: true });
    const row = await screen.findByTestId('psb-picker-workspace-row-workspace-1');
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('psb-picker-create-workspace') as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(row);
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows list loading and empty states (no silent blank dropdown)', async () => {
    installPsbBridge({ listWorkspaces: vi.fn(async () => ({ workspaces: [] })) });
    renderPicker();
    expect(await screen.findByText('remoteWorkspace.dialog.workspaceListEmpty')).toBeTruthy();
  });

  it('labels rows with the workspace directory name, keeping template · machine as the single secondary line', async () => {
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
            id: 'dd44ee55ff66',
            title: 'saga2_project',
            templateTitle: 'saga2_project',
            directoryName: 'saga2_project-3',
            clientName: '设计机-01',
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
    renderPicker();
    const row = await screen.findByTestId('psb-picker-workspace-row-9c747178aabbccdd');
    expect(row.querySelector('[title="9c747178aabbccdd"]')?.textContent).toBe('saga2_project-3');
    expect(row.querySelector('[title="saga2_project · 打包机"]')?.textContent).toBe(
      'saga2_project · 打包机',
    );
    expect(row.textContent).not.toContain('remoteWorkspace.dialog.directorySecondary');
    expect(row.textContent).not.toContain('目录：');

    const sameDirectory = screen.getByTestId('psb-picker-workspace-row-dd44ee55ff66');
    expect(sameDirectory.querySelector('[title="dd44ee55ff66"]')?.textContent).toBe(
      'saga2_project-3',
    );
    expect(sameDirectory.querySelector('[title="saga2_project · 设计机-01"]')?.textContent).toBe(
      'saga2_project · 设计机-01',
    );

    const legacy = screen.getByTestId('psb-picker-workspace-row-aa11bb22cc33');
    expect(legacy.querySelector('[title="aa11bb22cc33"]')?.textContent).toBe('我的项目');
    expect(legacy.querySelector('[title="SAGA2 设计 · 打包机"]')?.textContent).toBe(
      'SAGA2 设计 · 打包机',
    );
  });

  it('listbox 方向键只移动焦点：不占用、不弹确认、不回调', async () => {
    const workspaceA = makePsbWorkspace({ id: 'workspace-a', title: 'A' });
    const workspaceB = makePsbWorkspace({ id: 'workspace-b', title: 'B' });
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspaceA, workspaceB] })),
    });
    const { onSelect } = renderPicker();
    const rowA = await screen.findByTestId('psb-picker-workspace-row-workspace-a');
    const rowB = screen.getByTestId('psb-picker-workspace-row-workspace-b');
    expect(rowA.getAttribute('tabindex')).toBe('0');
    expect(rowB.getAttribute('tabindex')).toBe('-1');
    rowA.focus();
    fireEvent.keyDown(rowA, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(rowB));
    expect(bridge.occupyWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    expect(rowB.getAttribute('tabindex')).toBe('0');
  });

  it('占用在途时行保持可聚焦（aria-disabled），卸载后迟到的成功会被释放', async () => {
    const workspace = makePsbWorkspace({});
    const pending = deferred<PsbOccupyWorkspaceResult>();
    const bridge = installPsbBridge({
      listWorkspaces: vi.fn(async () => ({ workspaces: [workspace] })),
      occupyWorkspace: vi.fn(() => pending.promise),
    });
    const { onSelect, unmount } = renderPicker();
    const row = await screen.findByTestId('psb-picker-workspace-row-workspace-1');
    row.focus();
    fireEvent.click(row);
    await acceptOccupyPrompt();
    await waitFor(() => expect(row.getAttribute('aria-disabled')).toBe('true'));
    expect((row as HTMLButtonElement).disabled).toBe(false);
    expect(row.getAttribute('aria-busy')).toBe('true');
    expect(row.getAttribute('title')).toBe('remoteWorkspace.dialog.confirmOccupy.occupying');
    unmount();
    pending.resolve(occupiedByMeResult(workspace));
    await waitFor(() =>
      expect(bridge.releaseWorkspace).toHaveBeenCalledWith({ workspaceId: 'workspace-1' }),
    );
    expect(onSelect).not.toHaveBeenCalled();
  });
});
