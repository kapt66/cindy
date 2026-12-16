import { expect, it, vi } from 'vitest';
import type { MekaPersonPickerRequest } from '../../../shared/meka-review-submit.js';
import { createGhostProductionCallbacks } from './ghostProductionCallbacksFixture.js';
import { MekaPersonPickerBridge } from '../mekaPersonPickerBridge.js';
import { isMainShellWindowUrl } from '../scheduleSlot.js';

const loadPicker = createGhostProductionCallbacks<Pick<typeof import('../index.js'), 'pickDesktopMekaReviewInfo'>>({
  functions: ['pickDesktopMekaReviewInfo', 'desktopPersonPickerTarget', 'desktopMekaReviewWindow', 'mainShellWindows',
    'getGhostOwnerPushStamp', 'isGhostOwnerStampCurrent', 'isSameGhostOwnerStamp', 'sendGhostContentsPush'],
});

function shell(id: number, focused = false, url = 'file:///index.html#/settings') {
  const send = vi.fn<(channel: string, request: MekaPersonPickerRequest, stamp?: unknown) => void>();
  return { isFocused: () => focused, isDestroyed: () => false,
    webContents: { id, send, getURL: () => url, isDestroyed: () => false } };
}

function setup(windows: ReturnType<typeof shell>[], focus = new Map<number, string>()) {
  const picker = new MekaPersonPickerBridge();
  const controller = new AbortController();
  const account = { stamp: { dataOwnerId: 'account', ownerGeneration: 4 }, pending: false };
  const { pickDesktopMekaReviewInfo } = loadPicker({
    BrowserWindow: { getAllWindows: () => windows }, ghostSessionFocusByWebContents: focus,
    mekaPersonPicker: picker, isMainShellWindowUrl, getActiveDataOwnerPushStamp: () => account.stamp,
    isAppSessionBoundaryPending: () => account.pending, watchGhostConfirmWindow: () => vi.fn(),
    onAppSessionInvalidated: () => vi.fn(),
  });
  const pick = () => pickDesktopMekaReviewInfo('task', { vcsKind: 'p4_review', scope: {}, needJira: true, needReviewers: false }, () => true, controller.signal);
  return { pick, account, controller, picker };
}

const loadWindowRoutes = createGhostProductionCallbacks<{
  desktopMekaReviewWindow(sessionId?: string | null): ReturnType<typeof shell> | undefined;
  recordGhostWindowSessionFocus(sender: { id: number; once: ReturnType<typeof vi.fn> }, input: unknown): string | null;
}>({ functions: ['desktopMekaReviewWindow', 'mainShellWindows', 'recordGhostWindowSessionFocus'] });

it('targets the focused main shell then the most recent session report for a panel open', () => {
  const first = shell(1);
  const second = shell(2);
  const sidebar = shell(3, true, 'file:///index.html?sidebarWindow=1');
  const settings = shell(4, true);
  let windows = [first, second, sidebar, settings];
  const { desktopMekaReviewWindow, recordGhostWindowSessionFocus } = loadWindowRoutes({
    BrowserWindow: { getAllWindows: () => windows }, isMainShellWindowUrl,
    ghostSessionFocusByWebContents: new Map(), ghostSessionFocusTrackedWebContents: new Set(),
  });
  const note = (id: number, sessionId: string | null) => recordGhostWindowSessionFocus({ id, once: vi.fn() }, sessionId);
  note(1, 'task-a');
  note(2, 'task-b');
  note(3, 'sidebar-task');
  note(4, null);
  expect(desktopMekaReviewWindow(null)).toBe(settings);
  expect(desktopMekaReviewWindow('task-a')).toBe(first);
  windows = [first, second, sidebar];
  expect(desktopMekaReviewWindow(null)).toBe(second);
  note(1, 'task-a');
  expect(desktopMekaReviewWindow(null)).toBe(first);
  note(1, null);
  expect(desktopMekaReviewWindow(null)).toBe(second);
  note(2, null);
  expect(desktopMekaReviewWindow(null)).toBe(first);
});

const people = [{ name: 'Kai', email: 'kai@example.test' }];
const jira = { key: 'GAME-12', summary: 'Startup' };

it.each(['session', 'settings', 'first'])('routes the request to the %s window with its original task', async mode => {
  const first = shell(1);
  const second = shell(2, mode !== 'first');
  const { pick, account, picker } = setup([first, second], new Map([[1, mode === 'session' ? 'task' : 'another']]));
  const result = pick();
  const [target, other] = mode === 'settings' ? [second, first] : [first, second];
  expect(other.webContents.send).not.toHaveBeenCalled();
  expect(target.webContents.send).toHaveBeenCalledExactlyOnceWith('meka-review-submit:person-picker-requested',
    expect.objectContaining({ sessionId: 'task', discipline: 'program', reviewInfo: { vcsKind: 'p4_review', scope: {}, needJira: true, needReviewers: false } }), account.stamp);
  const { requestId } = target.webContents.send.mock.calls[0][1];
  expect(picker.respond(target.webContents.id, { requestId, people, jira, revertAfterSubmit: false })).toBe(true);
  await expect(result).resolves.toEqual({ cancelled: false, jiraKey: jira.key, jiraTitle: jira.summary, reviewers: [people[0].email], revertAfterSubmit: false });
});

it('returns the no-window reason only when no main shell exists', async () => {
  const sidebar = shell(1, true, 'file:///index.html?sidebarWindow=1');
  for (const windows of [[], [sidebar]]) {
    await expect(setup(windows).pick()).resolves.toEqual({ cancelled: true, reason: 'NO_DESKTOP_WINDOW' });
  }
  expect(sidebar.webContents.send).not.toHaveBeenCalled();
});

it('discards a reply from an earlier account generation and rejects pending or aborted requests', async () => {
  const target = shell(1);
  const { pick, account, controller, picker } = setup([target]);
  const result = pick();
  const { requestId } = target.webContents.send.mock.calls[0][1];
  account.stamp = { ...account.stamp, ownerGeneration: 5 };
  picker.respond(1, { requestId, people, jira, revertAfterSubmit: false });
  await expect(result).resolves.toEqual({ cancelled: true });
  account.pending = true;
  await expect(pick()).resolves.toEqual({ cancelled: true });
  account.pending = false;
  controller.abort();
  await expect(pick()).resolves.toEqual({ cancelled: true });
  expect(target.webContents.send).toHaveBeenCalledOnce();
});
