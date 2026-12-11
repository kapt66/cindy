// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SETTINGS_DIVIDER } from '@/components/ui/settings-rows';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { SplitPaneFocusContext } from '@/features/cc-agent/splitPaneFocus';
import {
  SessionCollabClientContext,
  SessionCollabTargetRegisterContext,
  useRegisterSessionCollabTarget,
  type SessionCollabActionTarget,
  type SessionCollabState,
} from '../sessionCollab';
import { SessionCollabHeaderActions } from '../SessionCollabHeaderActions';
import { SessionCollabHostProvider } from '../SessionCollabHostProvider';
import { SessionCollabInviteInbox, type SessionCollabInvite } from '../SessionCollabInviteConfirmDialog';
import { HumanChatBubble } from '../HumanChatBubble';
import { resetCollabViewLayout, resolveCollabSingleMode, useCollabViewPrefs } from '../collabViewPrefs';

const locale = vi.hoisted(() => ({ language: 'en' }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: locale,
  t: (key: string, options?: { defaultValue?: string; name?: string; count?: string }) =>
    options?.defaultValue?.replace('{{name}}', options.name ?? '').replace('{{count}}', options.count ?? '') ?? key,
}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); locale.language = 'en'; setDataOwnerGeneration(null, 0); });
const people = [
  { id: '1', name: 'Cass', email: 'alpha@example.test', disciplines: ['Design'] },
  { id: '2', name: 'Lee', email: 'beta@example.test', disciplines: ['Art'] },
];
function clientFixture() {
  const state: SessionCollabState = { mode: 'agent', aiRoleName: 'Atlas', members: [], inviteLink: null, inviteLinkEnabled: false };
  return {
    getSession: vi.fn(async () => state), listPeople: vi.fn(async () => people),
    invite: vi.fn(async (_id: string, _people: readonly string[]) => {}),
    setInviteLink: vi.fn(async (_id: string, enabled: boolean) => enabled ? 'https://psb.test/join/example' : null),
    removeCollaborator: vi.fn(async (_id: string, _personId: string) => {}),
    setMode: vi.fn(async (_id: string, mode: SessionCollabState['mode']) => ({ ...state, mode })),
  };
}

function openSettingsDrawer(client = clientFixture()) {
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  const settings = screen.getByRole('button', { name: 'Collaboration settings' });
  fireEvent.click(settings);
  return { settings, drawer: screen.getByRole('dialog', { name: 'Settings' }) };
}

async function openParticipants({ isOwner, accessMode = 'exclusive', viewerEmail }: {
  isOwner: boolean;
  accessMode?: SessionCollabState['accessMode'];
  viewerEmail?: string;
}) {
  setDataOwnerGeneration('participants-test', 4);
  const state: SessionCollabState = { mode: 'agent', aiRoleName: 'AI', accessMode, isOwner,
    members: people, sessionOwnerId: '1', inviteLink: null, inviteLinkEnabled: false };
  const getSession = vi.fn(async () => state);
  const removeCollaborator = vi.fn(async () => {});
  const leaveSession = vi.fn(async () => {});
  vi.stubGlobal('electronAPI', { mekaCollab: { getSession, removeCollaborator, leaveSession }, sessionDiscussion: {} });
  render(<SessionCollabHostProvider availability={{ signal: new AbortController().signal, epoch: 1 }} showInbox={false}
    onJoined={() => {}} activeSessionId="participants" viewerEmail={viewerEmail}>
    <SessionCollabHeaderActions sessionId="participants" />
  </SessionCollabHostProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Participants (2)' }));
  const popover = await screen.findByRole('dialog', { name: 'Participants' });
  return { popover, removeCollaborator, leaveSession };
}

it('shows member details and lets the initiator remove a collaborator directly from their row', async () => {
  const { popover, removeCollaborator } = await openParticipants({ isOwner: true });
  const roster = within(popover);
  expect(roster.getByRole('heading', { name: 'Participants' })).toBeTruthy();
  expect(roster.getByText('2')).toBeTruthy();
  const [initiator, collaborator] = roster.getAllByRole('listitem');
  expect(within(initiator).getByText('C').getAttribute('aria-hidden')).toBe('true');
  expect(within(initiator).getByText('Owner')).toBeTruthy();
  expect(within(initiator).getByText('alpha@example.test')).toBeTruthy();
  expect(within(initiator).queryByRole('button')).toBeNull();
  expect(within(collaborator).getByText('beta@example.test')).toBeTruthy();
  expect(within(collaborator).queryByRole('button', { name: 'Lee' })).toBeNull();
  fireEvent.click(within(collaborator).getByRole('button', { name: 'Remove collaborator Lee' }));
  await waitFor(() => expect(removeCollaborator).toHaveBeenCalledExactlyOnceWith(4, 'participants', '2'));
});

it.each(['row', 'footer'] as const)('lets the collaborator leave directly from the %s', async location => {
  const { popover, leaveSession } = await openParticipants({ isOwner: false,
    viewerEmail: location === 'row' ? 'beta@example.test' : undefined });
  const button = within(popover).getByRole('button', { name: 'Leave collaboration' });
  expect(button.closest(location === 'row' ? 'li' : 'footer')).not.toBeNull();
  expect(within(popover).queryByRole('button', { name: /Remove collaborator/ })).toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(leaveSession).toHaveBeenCalledExactlyOnceWith(4, 'participants'));
});

it('keeps the paused roster visible and omits member actions', async () => {
  const { popover } = await openParticipants({ isOwner: true, accessMode: 'off' });
  expect(within(popover).getByText('Collaboration paused')).toBeTruthy();
  expect(within(popover).getAllByRole('listitem')).toHaveLength(2);
  expect(within(popover).queryByRole('button')).toBeNull();
});

function RegisterTarget({ target }: { target: SessionCollabActionTarget }) {
  useRegisterSessionCollabTarget(target);
  return null;
}

it('synchronizes layout and split ratio across components and stores them per session', () => {
  function Preference({ id }: { id: string }) {
    const { layout, setLayout, splitRatio, setSplitRatio } = useCollabViewPrefs(id);
    return <button onClick={() => { setLayout('dual'); setSplitRatio(0.7); }}>{layout}:{splitRatio}</button>;
  }
  render(<><Preference id="prefs-one" /><Preference id="prefs-one" /><Preference id="prefs-other" /></>);
  fireEvent.click(screen.getAllByRole('button', { name: 'single:0.62' })[0]);
  expect(screen.getAllByRole('button', { name: 'dual:0.7' })).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'single:0.62' })).toBeTruthy();
  expect(JSON.parse(window.localStorage.getItem('cindy.collab-view:"prefs-one"')!)).toEqual({ layout: 'dual', splitRatio: 0.7 });
});

it('requires a second confirmation before pausing collaboration and returns to a single AI pane', async () => {
  const client = { ...clientFixture(), setAccessMode: vi.fn(async () => {}) };
  client.getSession.mockResolvedValue({ accessMode: 'free', isOwner: true, mode: 'group', aiRoleName: 'Atlas',
    members: people, sessionOwnerId: '1', inviteLink: null, inviteLinkEnabled: true });
  render(<ConfirmDialogProvider><SessionCollabClientContext.Provider value={client}>
    <SessionCollabHeaderActions sessionId="pause-test" />
  </SessionCollabClientContext.Provider></ConfirmDialogProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
  fireEvent.click(await screen.findByRole('radio', { name: 'Dual pane' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Off' }));
  const confirm = await screen.findByRole('alertdialog');
  expect(confirm.textContent).toContain('revokes invitation links');
  expect(client.setAccessMode).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Turn off collaboration' }));
  await screen.findByText('Turn on collaboration to use team chat and the dual-pane view');
  expect(client.setAccessMode).toHaveBeenCalledExactlyOnceWith('pause-test', 'off');
  expect(screen.queryByRole('radio', { name: 'Dual pane' })).toBeNull();
  expect(screen.getByText('Lee')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Remove collaborator Lee' }) as HTMLButtonElement).disabled).toBe(true);
});

it('defaults exclusive guests to team chat and lets them choose any local view', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ accessMode: 'exclusive', isOwner: false, mode: 'agent', aiRoleName: 'Atlas',
    members: people, sessionOwnerId: '1', inviteLink: null, inviteLinkEnabled: false });
  render(<SessionCollabClientContext.Provider value={client}>
    <SessionCollabHeaderActions sessionId="exclusive-layout" />
  </SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
  const teamChat = await screen.findByRole('radio', { name: 'Team chat' });
  expect(teamChat).toHaveProperty('checked', true);
  expect(teamChat.matches(':disabled')).toBe(false);
  const agent = screen.getByRole('radio', { name: 'AI session' });
  expect(agent.matches(':disabled')).toBe(false);
  fireEvent.click(agent);
  expect(agent).toHaveProperty('checked', true);
  const dual = screen.getByRole<HTMLInputElement>('radio', { name: 'Dual pane' });
  expect(dual.matches(':disabled')).toBe(false);
  fireEvent.click(dual);
  expect(dual.checked).toBe(true);
  expect(screen.queryByRole('radio', { name: 'Team chat' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Single pane' }));
  expect(screen.getByRole('radio', { name: 'AI session' })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: 'Team chat' }));
  expect(screen.getByRole('radio', { name: 'Team chat' })).toHaveProperty('checked', true);
  expect(client.setMode).not.toHaveBeenCalled();
});

it('defaults and persists each participant’s display independently without writing the host mode', async () => {
  const sessionId = 'personal-collab-view';
  const storageKey = (account?: string) => 'cindy.collab-view:' + JSON.stringify(account ? [account, sessionId] : sessionId);
  window.localStorage.setItem(storageKey(), JSON.stringify({ layout: 'single', splitRatio: 0.75 }));
  const client = clientFixture();
  const state: SessionCollabState = { accessMode: 'free', mode: 'group', aiRoleName: 'Atlas',
    members: people, sessionOwnerId: '1', inviteLink: null, inviteLinkEnabled: false };
  const open = async (isOwner: boolean) => {
    setDataOwnerGeneration(isOwner ? 'host' : 'guest');
    client.getSession.mockResolvedValue({ ...state, isOwner });
    const view = render(<SessionCollabClientContext.Provider value={client}>
      <SessionCollabHeaderActions sessionId={sessionId} />
    </SessionCollabClientContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
    await screen.findByRole('radio', { name: 'Single pane' });
    return view;
  };

  const initialHost = await open(true);
  expect(screen.getByRole('radio', { name: 'AI session' })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: 'Team chat' }));
  expect(screen.getByRole('radio', { name: 'Team chat' })).toHaveProperty('checked', true);
  expect(JSON.parse(window.localStorage.getItem(storageKey('host'))!)).toEqual({ layout: 'single', splitRatio: 0.75, singleMode: 'group' });
  initialHost.unmount();

  const guest = await open(false);
  expect(screen.getByRole('radio', { name: 'Team chat' })).toHaveProperty('checked', true);
  expect(window.localStorage.getItem(storageKey('guest'))).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'AI session' }));
  expect(screen.getByRole('radio', { name: 'AI session' })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: 'Dual pane' }));
  expect(JSON.parse(window.localStorage.getItem(storageKey('guest'))!)).toEqual({ layout: 'dual', splitRatio: 0.75, singleMode: 'agent' });
  guest.unmount();

  const reopenedHost = await open(true);
  expect(screen.getByRole('radio', { name: 'Single pane' })).toHaveProperty('checked', true);
  expect(screen.getByRole('radio', { name: 'Team chat' })).toHaveProperty('checked', true);
  act(() => resetCollabViewLayout(sessionId));
  expect(screen.getByRole('radio', { name: 'AI session' })).toHaveProperty('checked', true);
  expect(JSON.parse(window.localStorage.getItem(storageKey('host'))!)).toEqual({ layout: 'single', splitRatio: 0.75 });
  reopenedHost.unmount();

  await open(false);
  expect(screen.getByRole('radio', { name: 'Dual pane' })).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: 'Single pane' }));
  expect(screen.getByRole('radio', { name: 'AI session' })).toHaveProperty('checked', true);
  expect(client.setMode).not.toHaveBeenCalled();
  expect(resolveCollabSingleMode('legacy', 'group', true, false)).toBe('legacy');
});

it.each(['invite', 'link'] as const)('turns on the selected access mode when submitting an off-state %s', async kind => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ accessMode: 'off', isOwner: true, mode: 'agent', aiRoleName: 'Atlas',
    members: [], inviteLink: null, inviteLinkEnabled: false });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="off-invite" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  const selection = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Enable collaboration' });
  expect(selection.value).toBe('exclusive');
  if (kind === 'invite') {
    fireEvent.change(selection, { target: { value: 'free' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: /Cass/ }));
    fireEvent.click(screen.getByRole('button', { name: /Send invitations/ }));
    await waitFor(() => expect(client.invite).toHaveBeenCalledExactlyOnceWith('off-invite', ['1'], { enableAccessMode: 'free' }));
  } else {
    fireEvent.click(screen.getByRole('switch', { name: 'Allow joining by link' }));
    await screen.findByRole('button', { name: 'Copy invitation link' });
    expect(client.setInviteLink).toHaveBeenCalledExactlyOnceWith('off-invite', true, { enableAccessMode: 'exclusive' });
  }
});

it.each(['scrim', 'close button'] as const)('closes the settings drawer from the %s', async dismissal => {
  const { settings, drawer } = openSettingsDrawer();
  await screen.findByRole('radio', { name: 'AI session' });
  if (dismissal === 'scrim') {
    const scrim = drawer.closest('.modal-scrim')!;
    fireEvent.pointerDown(drawer, { pointerType: 'mouse', button: 0 });
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(drawer);
    fireEvent.pointerDown(scrim, { pointerType: 'mouse', button: 0 });
    fireEvent.click(scrim);
  } else {
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
  }
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(settings.getAttribute('aria-expanded')).toBe('false');
});

it('keeps IME Escape in the settings drawer and closes on ordinary Escape', async () => {
  const { drawer } = openSettingsDrawer();
  await screen.findByRole('radio', { name: 'AI session' });
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(fireEvent.keyDown(drawer, { key: 'Escape', ...composing })).toBe(false);
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(drawer);
  }
  fireEvent.keyDown(drawer, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
});

it('keeps the settings drawer clickable and closes it on Escape while the close tip is visible', async () => {
  const { drawer } = openSettingsDrawer();
  expect((drawer.style as CSSStyleDeclaration & { WebkitAppRegion?: string }).WebkitAppRegion).toBe('no-drag');
  const close = within(drawer).getByRole('button', { name: 'Close' });
  expect(close.hasAttribute('title')).toBe(false);
  fireEvent.pointerMove(close, { pointerType: 'mouse' });
  await screen.findByRole('tooltip', { name: 'Close' });
  fireEvent.keyDown(close, { key: 'Escape', isComposing: true });
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(drawer);
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
});

it('opens the invitation modal from link settings and closes the drawer', async () => {
  const { drawer, settings } = openSettingsDrawer();
  fireEvent.click(await within(drawer).findByRole('button', { name: /Allow joining by link/ }));
  expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  expect(settings.getAttribute('aria-expanded')).toBe('false');
  const invite = await screen.findByRole('dialog', { name: 'Invite people' });
  expect(within(invite).getByRole('switch', { name: 'Allow joining by link' })).toBeTruthy();
});

it('allows the first invite and invite link in an uninitialized local session', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({
    collabState: 'uninitialized', mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: null, inviteLinkEnabled: false,
  });
  const { drawer } = openSettingsDrawer(client);
  expect((await within(drawer).findByRole('heading', { name: /Collaborators\s*0/ })).textContent).toContain('0');
  expect(within(drawer).getByText('No collaborators yet')).toBeTruthy();
  expect(within(drawer).getByText('Off')).toBeTruthy();
  expect(within(drawer).queryByRole('alert')).toBeNull();
  fireEvent.click(within(drawer).getByRole('button', { name: /Allow joining by link/ }));
  const invite = within(await screen.findByRole('dialog', { name: 'Invite people' }));
  const checkbox = await invite.findByRole<HTMLInputElement>('checkbox', { name: /Cass/ });
  const toggle = invite.getByRole<HTMLButtonElement>('switch', { name: 'Allow joining by link' });
  expect(invite.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(checkbox.disabled).toBe(false);
  expect(toggle.disabled).toBe(false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(checkbox);
  fireEvent.click(toggle);
  await invite.findByDisplayValue('https://psb.test/join/example');
  const send = invite.getByRole<HTMLButtonElement>('button', { name: 'Send invitations (1)' });
  expect(send.disabled).toBe(false);
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(client.setInviteLink).toHaveBeenCalledExactlyOnceWith('task', true);
  expect(client.invite).toHaveBeenCalledExactlyOnceWith('task', ['1']);
});

it.each([
  ['FORBIDDEN', '无权查看或管理此会话的协作信息'],
  ['UNAUTHORIZED', '身份凭证已失效，请重新登录'],
  ['NOT_FOUND', '未找到该会话的协作记录'],
  ['UNAVAILABLE', '当前无法连接 PSB 协作服务'],
])('shows the %s message in the settings drawer and invitation modal', async (code, message) => {
  locale.language = 'zh-CN';
  const client = clientFixture();
  client.getSession.mockRejectedValue(new Error(`Error invoking remote method: [PRECONDITION_FAILED] PSB_COLLAB_${code}`));
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: '协作设置' }));
  const drawer = within(screen.getByRole('dialog', { name: '设置' }));
  expect((await drawer.findByRole('alert')).textContent).toContain(message);
  expect(Boolean(drawer.queryByRole('button', { name: '重试' }))).toBe(code === 'UNAVAILABLE');
  fireEvent.click(drawer.getByRole('button', { name: '关闭' }));
  fireEvent.click(screen.getByRole('button', { name: '邀请用户' }));
  const invite = within(screen.getByRole('dialog', { name: '邀请用户' }));
  const notice = await invite.findByRole('alert');
  const retry = invite.getByRole('button', { name: '重试' });
  expect(notice.textContent).toBe(message);
  expect(notice.parentElement?.contains(retry)).toBe(true);
  expect((await invite.findByRole<HTMLInputElement>('checkbox', { name: /Cass/ })).disabled).toBe(true);
  expect(invite.getByText('允许链接加入')).toBeTruthy();
  expect(invite.queryByRole('switch')).toBeNull();
});

it('retries the link status without reloading the available directory', async () => {
  const client = clientFixture();
  client.getSession.mockRejectedValueOnce(new Error('PSB_COLLAB_UNAVAILABLE'));
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  expect((await screen.findByRole('alert')).textContent).toBe('PSB collaboration is unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const toggle = await screen.findByRole<HTMLButtonElement>('switch', { name: 'Allow joining by link' });
  expect(toggle.disabled).toBe(false);
  expect(client.getSession).toHaveBeenCalledTimes(2);
  expect(client.listPeople).toHaveBeenCalledTimes(1);
});

it('clears the registered collaboration target on unmount', () => {
  const register = vi.fn();
  const target = { sessionId: 'task', readOnly: false };
  const view = render(
    <SessionCollabTargetRegisterContext.Provider value={register}>
      <RegisterTarget target={target} />
    </SessionCollabTargetRegisterContext.Provider>,
  );
  expect(register).toHaveBeenCalledExactlyOnceWith(target);
  view.unmount();
  expect(register.mock.calls).toEqual([[target], [null]]);
});

it('registers only the focused split pane and updates the target when focus switches', () => {
  const register = vi.fn();
  const left = { sessionId: 'left', readOnly: false };
  const right = { sessionId: 'right', readOnly: false };
  const nextRight = { sessionId: 'next-right', readOnly: true };
  const panes = (leftFocused: boolean, rightTarget: SessionCollabActionTarget) => (
    <SessionCollabTargetRegisterContext.Provider value={register}>
      <SplitPaneFocusContext.Provider value={leftFocused}>
        <RegisterTarget target={left} />
      </SplitPaneFocusContext.Provider>
      <SplitPaneFocusContext.Provider value={!leftFocused}>
        <RegisterTarget target={rightTarget} />
      </SplitPaneFocusContext.Provider>
    </SessionCollabTargetRegisterContext.Provider>
  );
  const view = render(panes(true, right));
  view.rerender(panes(true, nextRight));
  expect(register).toHaveBeenCalledExactlyOnceWith(left);
  view.rerender(panes(false, nextRight));
  expect(register.mock.calls).toEqual([[left], [null], [nextRight]]);
});

it('keeps a multiselection across name, email and discipline searches and retries a failed invitation', async () => {
  const client = clientFixture();
  client.invite.mockRejectedValueOnce(new Error());
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="local" /></SessionCollabClientContext.Provider>);
  expect(client.listPeople).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  const search = screen.getByRole('textbox', { name: /Search by/ });
  for (const term of ['Cass', 'ALPHA@', 'design']) {
    fireEvent.change(search, { target: { value: term } });
    expect(await screen.findByRole('checkbox', { name: /Cass/ })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Lee/ })).toBeNull();
  }
  fireEvent.click(screen.getByRole('checkbox', { name: /Cass/ }));
  fireEvent.change(search, { target: { value: 'art' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Lee/ }));
  fireEvent.click(screen.getByRole('button', { name: /Send invitations/ }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Send invitations/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(client.invite.mock.calls).toEqual([['local', ['1', '2']], ['local', ['1', '2']]]);
});

it('copies the PSB-issued link and keeps it valid in the UI until PSB confirms revocation', async () => {
  const client = clientFixture();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="remote" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  await screen.findByRole('checkbox', { name: /Cass/ });
  const toggle = screen.getByRole('switch', { name: 'Allow joining by link' });
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole('button', { name: 'Copy invitation link' }));
  await screen.findByRole('button', { name: 'Copied' });
  expect(writeText).toHaveBeenCalledWith('https://psb.test/join/example');
  client.setInviteLink.mockRejectedValueOnce(new Error());
  fireEvent.click(toggle);
  await screen.findByRole('alert');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  expect(screen.queryByDisplayValue('https://psb.test/join/example')).toBeNull();
  expect(client.setInviteLink.mock.calls).toEqual([['remote', true], ['remote', false], ['remote', false]]);
});

it('revokes an enabled link directly after opening with an empty URL cache', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: null, inviteLinkEnabled: true });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  await screen.findByText(/Regenerating the link revokes/);
  const toggle = screen.getByRole('switch');
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(screen.queryByRole('button', { name: 'Copy invitation link' })).toBeNull();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
  expect(client.setInviteLink.mock.calls).toEqual([['task', false]]);
  expect(screen.queryByRole('button', { name: 'Regenerate link' })).toBeNull();
});

it('regenerates an enabled link without first toggling it off', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: null, inviteLinkEnabled: true });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Regenerate link' }));
  await screen.findByRole('button', { name: 'Copy invitation link' });
  expect(client.setInviteLink.mock.calls).toEqual([['task', true]]);
});

it('can regenerate a link while a cached URL is visible', async () => {
  const client = clientFixture();
  const cached = 'https://psb.test/join/old';
  client.getSession.mockResolvedValue({ mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: cached, inviteLinkEnabled: true });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  await screen.findByDisplayValue(cached);
  expect(screen.queryByText(/Regenerating the link revokes/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate link' }));
  await screen.findByDisplayValue('https://psb.test/join/example');
  expect(screen.queryByText(/Regenerating the link revokes/)).toBeNull();
  expect(screen.queryByDisplayValue(cached)).toBeNull();
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  expect(client.setInviteLink.mock.calls).toEqual([['task', true]]);
});

it('shows members and link state and switches modes using the returned role', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ mode: 'agent', aiRoleName: 'Atlas', members: people, inviteLink: null, inviteLinkEnabled: true });
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="remote" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
  expect(await screen.findByText('Cass')).toBeTruthy();
  expect(screen.getByText('On')).toBeTruthy();
  const agent = screen.getByRole('radio', { name: 'AI session' });
  const group = screen.getByRole('radio', { name: 'Team chat' });
  expect(agent.closest('label')?.className).not.toContain(SETTINGS_DIVIDER);
  expect(group.closest('label')?.className).toContain(SETTINGS_DIVIDER);
  fireEvent.click(group);
  const role = await screen.findByText(/Assigned AI role.*Atlas/);
  const roleRow = group.closest('fieldset')?.nextElementSibling;
  expect(roleRow?.contains(role)).toBe(true);
  expect(roleRow?.className).toContain(SETTINGS_DIVIDER);
  expect(screen.getByText(/mention @AI/)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'AI session' }));
  await waitFor(() => expect(screen.queryByText(/Assigned AI role/)).toBeNull());
  expect(client.setMode.mock.calls).toEqual([['remote', 'group'], ['remote', 'agent']]);
});

it('keeps collaborators in the list until removal succeeds and omits removal for the session owner', async () => {
  const client = clientFixture();
  client.getSession.mockResolvedValue({ mode: 'agent', aiRoleName: 'AI', members: people, inviteLink: null, inviteLinkEnabled: false, sessionOwnerId: '1' });
  client.removeCollaborator.mockRejectedValueOnce(new Error());
  render(<SessionCollabClientContext.Provider value={client}><SessionCollabHeaderActions sessionId="task" /></SessionCollabClientContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
  const remove = await screen.findByRole('button', { name: 'Remove collaborator Lee' });
  expect(screen.queryByRole('button', { name: 'Remove collaborator Cass' })).toBeNull();
  fireEvent.click(remove);
  await screen.findByRole('alert');
  expect(screen.getByText('Lee')).toBeTruthy();
  fireEvent.click(remove);
  await waitFor(() => expect(screen.queryByText('Lee')).toBeNull());
  expect(client.removeCollaborator.mock.calls).toEqual([['task', '2'], ['task', '2']]);
});

it('discards late PSB reads when switching away from an open session', async () => {
  const client = clientFixture();
  let resolveOld!: (value: SessionCollabState) => void;
  client.getSession.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  const header = (id: string) => <SessionCollabClientContext.Provider value={client}>
    <SessionCollabHeaderActions key={id} sessionId={id} />
  </SessionCollabClientContext.Provider>;
  const view = render(header('first'));
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  view.rerender(header('second'));
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  await screen.findByRole('checkbox', { name: /Cass/ });
  await act(async () => { resolveOld({ mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: 'https://psb.test/old', inviteLinkEnabled: true }); });
  expect(screen.queryByDisplayValue('https://psb.test/old')).toBeNull();
  expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
});

it('blocks invites, link changes and mode changes when the session becomes read-only', async () => {
  const client = clientFixture();
  const header = (readOnly: boolean) => <SessionCollabClientContext.Provider value={client}>
    <SessionCollabHeaderActions sessionId="task" readOnly={readOnly} />
  </SessionCollabClientContext.Provider>;
  const view = render(header(false));
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /Cass/ }));
  view.rerender(header(true));
  fireEvent.click(screen.getByRole('switch'));
  fireEvent.click(screen.getByRole('button', { name: /Send invitations/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Invite people' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Collaboration settings' }));
  fireEvent.click(await screen.findByRole('radio', { name: 'Team chat' }));
  expect(client.invite).not.toHaveBeenCalled();
  expect(client.setInviteLink).not.toHaveBeenCalled();
  expect(client.setMode).not.toHaveBeenCalled();
});

it('queues online invitations and sends one decision per dialog, retaining failed responses for retry', async () => {
  let receive!: (invite: SessionCollabInvite) => void;
  const unsubscribe = vi.fn();
  const onRespond = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined);
  const view = render(<SessionCollabInviteInbox subscribe={fn => { receive = fn; return unsubscribe; }} onRespond={onRespond} />);
  act(() => {
    const a = { id: 'a', inviterName: 'Ari', sessionTitle: 'Design review', jiraKey: 'UI-42' };
    receive(a); receive(a); receive({ ...a, id: 'b', inviterName: 'Lee' });
  });
  expect(screen.getByRole('alertdialog', { name: /Ari/ })).toBeTruthy();
  expect(screen.getByText('Design review')).toBeTruthy();
  expect(screen.getByText(/UI-42/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
  await screen.findByRole('alertdialog', { name: /Lee/ });
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(onRespond.mock.calls).toEqual([['a', 'accept'], ['a', 'accept'], ['b', 'decline']]);
  view.unmount(); expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('renders a named human discussion and forwards only the chosen message on request', async () => {
  const forward = vi.fn(async () => {});
  const message = { id: 'msg-3', role: 'human_chat' as const, sender: { name: 'Cass', avatarUrl: '/avatar.png' }, createdAt: '2026-12-01T12:00:00Z', text: 'Review the image' };
  render(<HumanChatBubble message={message} onForwardToAI={forward} />);
  expect(screen.getByText('Cass')).toBeTruthy();
  expect(screen.getByText(message.text)).toBeTruthy();
  expect(screen.getByRole('article').querySelector('time')?.dateTime).toBe(message.createdAt);
  expect(screen.getByRole('article').querySelector('img')?.getAttribute('src')).toBe('/avatar.png');
  expect(forward).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send to AI' })));
  expect(forward.mock.calls).toEqual([['msg-3']]);
});
