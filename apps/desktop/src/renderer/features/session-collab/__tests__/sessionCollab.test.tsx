// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SessionCollabClientContext, type SessionCollabState } from '../sessionCollab';
import { SessionCollabHeaderActions } from '../SessionCollabHeaderActions';
import { SessionCollabInviteInbox, type SessionCollabInvite } from '../SessionCollabInviteConfirmDialog';
import { HumanChatBubble } from '../HumanChatBubble';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' },
  t: (key: string, options?: { defaultValue?: string; name?: string }) => options?.defaultValue?.replace('{{name}}', options.name ?? '') ?? key,
}) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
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

// Exercise the actual titlebar actions and portalled forms, replacing only the PSB adapter.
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
  fireEvent.click(screen.getByRole('button', { name: 'Regenerate link' }));
  await screen.findByDisplayValue('https://psb.test/join/example');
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
  fireEvent.click(screen.getByRole('radio', { name: 'Team chat' }));
  await screen.findByText(/Assigned AI role.*Atlas/);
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
