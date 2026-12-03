// @vitest-environment jsdom

/**
 * 测试价值
 * - 生产入口与可观察结果：真实页头动作、执行任务和 Button，经合成宿主回执验证忙碌、无弹窗、重入及提示。
 * - 依据与缺口：占用和打开网页共用写入互斥；已有面板测试不控同一批次的重复点击或迟到回执。
 * - 最小失败输入：未完成的动作和刷新 Promise、带占用人名的拒绝、切换身份后迟到的版控通知。
 * - tier：unit（jsdom；无网络、无真实等待）。
 * - 实测：6 条用例 242ms。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import i18n, { i18nReady } from '@/i18n';
import { toast } from '@/lib/toast';
import { psbAdminContextActionBlockedKey, type PsbWorkspaceAdminContext } from '../../../../../shared/psb-workspace-admin';
import type { PsbWorkspaceVcsNoticeResult } from '../../../../../shared/psb-workspace-vcs';
import { clearWorkspaceVcsNoticeState, readWorkspaceVcsNoticeState } from '../../vcs/vcsNoticeStore';
import { RemoteWorkspaceAdminActions } from '../RemoteWorkspaceAdminActions';

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const mekaSilentContext: PsbWorkspaceAdminContext = {
  workspaceId: 'meka-silent-a', directoryName: 'meka-silent-a', title: 'Example', templateTitle: null,
  clientName: 'Example PC', clientOnline: true, state: 'ready', desktopSession: 'running', reasonCode: null,
  lastErrorZh: null, source: 'last-used', viewerSessionId: null, stale: false,
  occupancy: { occupied: false, byMe: false, personName: '' },
};
const mekaOtherContext = { ...mekaSilentContext, workspaceId: 'meka-silent-b' };
const mekaFixtureOwner = getDataOwnerGeneration();
const mekaOccupyKey = 'remoteWorkspace.admin.actionOccupy';
const mekaWebKey = 'remoteWorkspace.admin.actionOpenWeb';

function mekaActionButton(key: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name: i18n.t(key) });
}

function mekaNoActionDialog() {
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
}

async function mekaSilentFixture(initial = mekaSilentContext) {
  await i18nReady;
  const occupy = vi.fn<(input: { workspaceId: string }) => Promise<void>>().mockResolvedValue(undefined);
  const openWeb = vi.fn<(input: { workspaceId: string }) => Promise<void>>().mockResolvedValue(undefined);
  const notice = vi.fn<(input: { workspaceId: string }) => Promise<PsbWorkspaceVcsNoticeResult>>()
    .mockImplementation(async ({ workspaceId }) => ({ workspaceId, notice: null }));
  const refresh = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', { psbRemote: {
    adminContext: vi.fn(), onAdminContextChanged: vi.fn(), adminStreamStart: vi.fn(),
    adminStreamStop: vi.fn(), adminStreamStatus: vi.fn(), onAdminStreamEvent: vi.fn(),
    occupyWorkspace: occupy, releaseWorkspace: vi.fn(), openWebWorkspace: openWeb, workspaceVcsNotice: notice,
  } });
  const component = (context: PsbWorkspaceAdminContext, visible: boolean, onChanged: () => Promise<void>) =>
    <RemoteWorkspaceAdminActions context={context} visible={visible} onChanged={onChanged} />;
  const view = render(component(initial, true, refresh));
  return {
    occupy, openWeb, notice, refresh,
    change: (context: PsbWorkspaceAdminContext, visible = true, onChanged = refresh) =>
      view.rerender(component(context, visible, onChanged)),
  };
}

afterEach(() => {
  cleanup();
  setDataOwnerGeneration(mekaFixtureOwner.dataOwnerId, mekaFixtureOwner.generation);
  clearWorkspaceVcsNoticeState(mekaSilentContext.workspaceId);
  clearWorkspaceVcsNoticeState(mekaOtherContext.workspaceId);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps occupancy silent and exclusive through the actual notice and refresh, then permits another click', async () => {
  const { occupy, openWeb, notice, refresh } = await mekaSilentFixture();
  const occupied = Promise.withResolvers<void>();
  const notices = Promise.withResolvers<PsbWorkspaceVcsNoticeResult>();
  const changed = Promise.withResolvers<void>();
  occupy.mockReturnValueOnce(occupied.promise);
  notice.mockReturnValueOnce(notices.promise);
  refresh.mockReturnValueOnce(changed.promise);
  const button = mekaActionButton(mekaOccupyKey);
  const web = mekaActionButton(mekaWebKey);

  act(() => { fireEvent.click(button); fireEvent.click(button); fireEvent.click(web); });
  await waitFor(() => expect(occupy).toHaveBeenCalledExactlyOnceWith({ workspaceId: mekaSilentContext.workspaceId }));
  expect(openWeb).not.toHaveBeenCalled();
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(web.disabled).toBe(true);
  mekaNoActionDialog();

  await act(async () => occupied.resolve());
  expect(notice).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  expect(button.getAttribute('aria-busy')).toBe('true');
  await act(async () => notices.resolve({ workspaceId: mekaSilentContext.workspaceId, notice: null }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(toast.success).not.toHaveBeenCalled();
  await act(async () => changed.resolve());
  expect(button.disabled).toBe(false);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith(i18n.t('remoteWorkspace.admin.actionOccupyDone'));
  mekaNoActionDialog();

  await act(async () => fireEvent.click(button));
  expect(occupy).toHaveBeenCalledTimes(2);
});

it('opens the web view silently once per outstanding click, preserves missing-workspace text and allows retry', async () => {
  const { openWeb, occupy, refresh } = await mekaSilentFixture();
  const opened = Promise.withResolvers<void>();
  openWeb.mockReturnValueOnce(opened.promise);
  const web = mekaActionButton(mekaWebKey);
  const button = mekaActionButton(mekaOccupyKey);
  act(() => { fireEvent.click(web); fireEvent.click(web); fireEvent.click(button); });
  await waitFor(() => expect(openWeb).toHaveBeenCalledExactlyOnceWith({ workspaceId: mekaSilentContext.workspaceId }));
  expect(occupy).not.toHaveBeenCalled();
  expect(web.getAttribute('aria-busy')).toBe('true');
  expect(button.disabled).toBe(true);
  mekaNoActionDialog();

  await act(async () => opened.reject(new Error('[PSB_NOT_FOUND] private transport text')));
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(i18n.t('remoteWorkspace.admin.staleMissingTitle'));
  expect(web.disabled).toBe(false);
  await act(async () => fireEvent.click(web));
  expect(openWeb).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
  mekaNoActionDialog();
});

it('retains the stale gate and the known occupancy denial reason', async () => {
  const stale = { ...mekaSilentContext, stale: true };
  const { occupy, refresh, change } = await mekaSilentFixture(stale);
  await act(async () => fireEvent.click(mekaActionButton(mekaOccupyKey)));
  expect(occupy).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(i18n.t(psbAdminContextActionBlockedKey(stale)!));

  change(mekaSilentContext);
  occupy.mockRejectedValueOnce(new Error('[PSB_WORKSPACE_OCCUPIED_BY_OTHER] Example Owner'));
  await act(async () => fireEvent.click(mekaActionButton(mekaOccupyKey)));
  expect(toast.error).toHaveBeenLastCalledWith(i18n.t('remoteWorkspace.error.occupiedByOther', { name: 'Example Owner' }));
  expect(refresh).not.toHaveBeenCalled();
  expect(mekaActionButton(mekaOccupyKey).disabled).toBe(false);
  mekaNoActionDialog();
});

it('does not keep the shared slot if a click is ignored while the document is hidden', async () => {
  const { openWeb } = await mekaSilentFixture();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const web = mekaActionButton(mekaWebKey);
  await act(async () => fireEvent.click(web));
  expect(openWeb).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  await act(async () => fireEvent.click(web));
  expect(openWeb).toHaveBeenCalledOnce();
});

it('does not refresh or toast an old workspace after hiding and switching away', async () => {
  const { occupy, notice, refresh, change } = await mekaSilentFixture();
  const oldOccupancy = Promise.withResolvers<void>();
  occupy.mockReturnValueOnce(oldOccupancy.promise);
  await act(async () => fireEvent.click(mekaActionButton(mekaOccupyKey)));
  change(mekaSilentContext, false);
  change(mekaOtherContext);
  const newButton = mekaActionButton(mekaOccupyKey);
  expect(newButton.disabled).toBe(false);
  await act(async () => oldOccupancy.resolve());
  expect(notice).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();

  await act(async () => fireEvent.click(newButton));
  expect(occupy).toHaveBeenLastCalledWith({ workspaceId: mekaOtherContext.workspaceId });
  expect(refresh).toHaveBeenCalledOnce();
});

it('drops an in-flight notice and its toast when the data owner changes on the same workspace', async () => {
  const { occupy, notice, refresh } = await mekaSilentFixture();
  const oldNotice = Promise.withResolvers<PsbWorkspaceVcsNoticeResult>();
  notice.mockReturnValueOnce(oldNotice.promise);
  await act(async () => fireEvent.click(mekaActionButton(mekaOccupyKey)));
  expect(notice).toHaveBeenCalledOnce();
  act(() => setDataOwnerGeneration('next-meka-test-owner'));
  const newButton = mekaActionButton(mekaOccupyKey);
  expect(newButton.disabled).toBe(false);

  await act(async () => oldNotice.resolve({
    workspaceId: mekaSilentContext.workspaceId,
    notice: { code: 'WORKSPACE_VCS_DIRTY', advisory: true, dirty: true, messageZh: 'Old owner',
      projects: [], actions: [] },
  }));
  expect(readWorkspaceVcsNoticeState(mekaSilentContext.workspaceId)).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();

  await act(async () => fireEvent.click(newButton));
  expect(occupy).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
});
