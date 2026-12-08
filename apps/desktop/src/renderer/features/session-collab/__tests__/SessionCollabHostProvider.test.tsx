// @vitest-environment jsdom
import { useContext } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaCollabPendingInvites } from '../../../../shared/mekaCollabIpc';
import { SessionCollabClientContext, type SessionCollabClient, type SessionCollabState } from '../sessionCollab';
import { SessionCollabHostProvider, useSessionCollabAvailability } from '../SessionCollabHostProvider';
import { SessionCollabSettingsMenu } from '../SessionCollabSettingsMenu';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, opts?: { defaultValue?: string; name?: string }) =>
      opts?.defaultValue?.replace('{{name}}', opts.name ?? '') ?? key,
  }),
}));

const state = {
  mode: 'group', aiRoleName: 'AI', members: [{ id: '17', name: 'Lin' }],
  sessionOwnerId: '17', inviteLink: null, inviteLinkEnabled: true,
} as const;
const invite = { id: 'i1', inviterName: 'Lin', sessionTitle: 'Game review' };

function setup() {
  const listeners = new Set<(value: MekaCollabPendingInvites) => void>();
  const availabilityListeners = new Set<(available: boolean) => void>();
  const bridge = {
    getSession: vi.fn<() => Promise<SessionCollabState>>(async () => state),
    listPeople: vi.fn(async () => state.members),
    invite: vi.fn(async () => undefined),
    setInviteLink: vi.fn(async () => null),
    removeCollaborator: vi.fn(async () => undefined),
    listPendingInvites: vi.fn<(generation: number) => Promise<readonly typeof invite[]>>(async () => []),
    respondInvite: vi.fn<() => Promise<{ sessionId: string }>>(async () => ({ sessionId: 'psb-session' })),
    onPendingInvitesUpdated: vi.fn((callback: (value: MekaCollabPendingInvites) => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    }),
    getAvailability: vi.fn(async () => true),
    onAvailabilityChanged: (callback: (available: boolean) => void) => {
      availabilityListeners.add(callback);
      return () => { availabilityListeners.delete(callback); };
    },
  };
  const getMode = vi.fn<() => Promise<{ mode: 'agent' | 'group'; executorRoleName: string }>>(async () => ({ mode: 'group', executorRoleName: 'AI' }));
  const setMode = vi.fn(async (_sessionId: string, mode: 'agent' | 'group', _generation?: number) => ({ mode, executorRoleName: 'AI' }));
  const onJoined = vi.fn<(sessionId: string, isCurrent: () => boolean) => void | Promise<void>>();
  const context = { client: null as SessionCollabClient | null };
  function ReadClient({ settings }: { settings: boolean }) {
    context.client = useContext(SessionCollabClientContext);
    return settings && context.client ? <SessionCollabSettingsMenu client={context.client} sessionId="task" /> : null;
  }
  function Harness({ showInbox, settings }: { showInbox: boolean; settings: boolean }) {
    const availability = useSessionCollabAvailability(true);
    return <SessionCollabHostProvider availability={availability} showInbox={showInbox} onJoined={onJoined}>
      <ReadClient settings={settings} />
    </SessionCollabHostProvider>;
  }
  setDataOwnerGeneration('initial-owner', 4);
  vi.stubGlobal('electronAPI', { mekaCollab: bridge, sessionDiscussion: { getMode, setMode } });
  return { bridge, getMode, setMode, onJoined, context,
    push: (payload: MekaCollabPendingInvites) => act(() => { for (const listener of listeners) listener(payload); }),
    availability: (available: boolean) => act(() => { for (const listener of availabilityListeners) listener(available); }),
    mount: (showInbox = true, settings = false) => {
      const view = render(<Harness showInbox={showInbox} settings={settings} />);
      return { showInbox: (showInbox: boolean) => view.rerender(<Harness showInbox={showInbox} settings={settings} />) };
    },
  };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); setDataOwnerGeneration(null, 0); });

it('provides owner-scoped collaboration and preserves the PSB snapshot for the combined client', async () => {
  const f = setup();
  f.mount(false);
  await waitFor(() => expect(f.context.client).not.toBeNull());
  const client = f.context.client!;
  expect(await client.getSession('task')).toEqual(state);
  await client.listPeople();
  await client.invite('task', ['17']);
  await client.setInviteLink('task', false);
  await client.removeCollaborator('task', '21');
  f.bridge.getSession.mockResolvedValueOnce({ ...state, inviteLinkEnabled: false });
  expect(await client.setMode('task', 'group')).toEqual({ ...state, inviteLinkEnabled: false });
  expect(f.bridge.listPeople).toHaveBeenCalledWith(4);
  expect(f.bridge.invite).toHaveBeenCalledWith(4, 'task', ['17']);
  expect(f.bridge.setInviteLink).toHaveBeenCalledWith(4, 'task', false);
  expect(f.bridge.removeCollaborator).toHaveBeenCalledWith(4, 'task', '21');
  expect(f.setMode).toHaveBeenCalledWith('task', 'group', 4);
  expect(f.bridge.getSession).toHaveBeenLastCalledWith(4, 'task');
  expect(f.bridge.listPendingInvites).not.toHaveBeenCalled();
});

it('passes the uninitialized PSB state through and still reads the local discussion mode', async () => {
  const f = setup();
  const uninitialized: SessionCollabState = {
    collabState: 'uninitialized', mode: 'agent', aiRoleName: 'AI', members: [], inviteLink: null, inviteLinkEnabled: false,
  };
  f.bridge.getSession.mockResolvedValue(uninitialized);
  f.mount(false, true);
  expect(await screen.findByText('No collaborators yet')).toBeTruthy();
  expect(screen.getByText('Off')).toBeTruthy();
  const group = screen.getByRole<HTMLInputElement>('radio', { name: 'Team chat' });
  expect(group.checked).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(await f.context.client!.getSession('task')).toEqual(uninitialized);
});

it('rehydrates the inbox and hands over an accepted session only after the host replies', async () => {
  const f = setup();
  f.bridge.listPendingInvites.mockResolvedValueOnce([invite]);
  f.mount();
  expect(await screen.findByText('Lin invited you to collaborate')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
  await waitFor(() => expect(f.onJoined).toHaveBeenCalledWith('psb-session', expect.any(Function)));
  expect(f.bridge.respondInvite).toHaveBeenCalledWith(4, 'i1', 'accept');
  await waitFor(() => expect(screen.queryByText('Game review')).toBeNull());
  f.push({ dataOwnerId: 'initial-owner', ownerGeneration: 4, invites: [invite] });
  expect(screen.queryByText('Game review')).toBeNull();
});

it('filters stale pushes and discards a previous account’s pending invite responses', async () => {
  const f = setup();
  let resolveOld!: (invites: readonly typeof invite[]) => void;
  f.bridge.listPendingInvites.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  f.mount();
  await waitFor(() => expect(f.bridge.listPendingInvites).toHaveBeenCalledWith(4));
  f.push({ dataOwnerId: 'initial-owner', ownerGeneration: 4, invites: [invite] });
  expect(await screen.findByText('Game review')).toBeTruthy();
  const staleClient = f.context.client!;
  act(() => { setDataOwnerGeneration('next-owner', 5); });
  await act(async () => { resolveOld([invite]); });
  f.push({ dataOwnerId: 'initial-owner', ownerGeneration: 4, invites: [invite] });
  expect(screen.queryByText('Game review')).toBeNull();
  await expect(staleClient.removeCollaborator('task', '21')).rejects.toThrow(/account changed/);
  const newInvite = { id: 'i2', inviterName: 'Kai', sessionTitle: 'New review' };
  f.push({ dataOwnerId: 'next-owner', ownerGeneration: 5, invites: [newInvite] });
  expect(await screen.findByText('New review')).toBeTruthy();
  f.push({ dataOwnerId: 'next-owner', ownerGeneration: 5, invites: [] });
  await waitFor(() => expect(screen.queryByText('New review')).toBeNull());
  expect(f.bridge.listPendingInvites).toHaveBeenLastCalledWith(5);
});

it.each([
  ['PSB_COLLAB_UNAVAILABLE', 'PSB collaboration is unavailable', true],
  ['PSB_COLLAB_FORBIDDEN', 'You don’t have permission to view or manage collaboration for this session', false],
] as const)('uses the committed mode while the PSB refresh is pending or fails with %s', async (code, message, retryable) => {
  const f = setup();
  f.mount(false, true);
  expect((await screen.findByRole<HTMLInputElement>('radio', { name: 'Team chat' })).checked).toBe(true);
  await screen.findByText('Lin');
  let rejectRefresh!: (error: Error) => void;
  f.bridge.getSession.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRefresh = reject; }));
  fireEvent.click(screen.getByRole('radio', { name: 'AI session' }));
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: 'AI session' }).checked).toBe(true));
  expect(screen.getByText('On')).toBeTruthy();
  await act(async () => { rejectRefresh(new Error(code)); });
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'AI session' }).checked).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain(message);
  expect(Boolean(screen.queryByRole('button', { name: 'Retry' }))).toBe(retryable);
  expect(screen.queryByText('Lin')).toBeNull();
});

it('publishes a successful PSB refresh to the open settings menu', async () => {
  const f = setup();
  f.mount(false, true);
  const agent = await screen.findByRole('radio', { name: 'AI session' });
  await screen.findByText('Lin');
  f.bridge.getSession.mockResolvedValueOnce({ ...state, mode: 'agent', members: [{ id: '24', name: 'Kai' }], sessionOwnerId: '24' });
  fireEvent.click(agent);
  expect(await screen.findByText('Kai')).toBeTruthy();
  expect(screen.queryByText('Lin')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'AI session' }).checked).toBe(true);
  expect(f.bridge.getSession).toHaveBeenCalledTimes(2);
});

it.each(['404: collaboration session not registered', '503: PSB unavailable'])(
  'reads and changes the local mode when PSB details fail with %s', async failure => {
    const f = setup();
    f.getMode.mockResolvedValueOnce({ mode: 'agent', executorRoleName: 'AI' });
    f.setMode.mockResolvedValueOnce({ mode: 'group', executorRoleName: 'Executor' });
    f.bridge.getSession.mockRejectedValue(new Error(failure));
    f.mount(false, true);
    expect((await screen.findByRole<HTMLInputElement>('radio', { name: 'AI session' })).checked).toBe(true);
    expect((await screen.findByRole('alert')).textContent).toContain('PSB collaboration is unavailable');
    const group = screen.getByRole<HTMLInputElement>('radio', { name: 'Team chat' });
    expect(group.disabled).toBe(false);
    fireEvent.click(group);
    await screen.findByText('Assigned AI role · Executor');
    expect(group.checked).toBe(true);
    expect(f.getMode).toHaveBeenCalledExactlyOnceWith('task');
    expect(f.setMode).toHaveBeenCalledExactlyOnceWith('task', 'group', 4);
    expect(f.bridge.getSession).toHaveBeenCalledTimes(1);
    expect(f.bridge.removeCollaborator).not.toHaveBeenCalled();
  },
);

it('reloads on unlock and discards an accept response from the locked cycle', async () => {
  const f = setup();
  f.bridge.getAvailability.mockResolvedValueOnce(false);
  f.mount();
  await waitFor(() => expect(f.bridge.getAvailability).toHaveBeenCalledOnce());
  expect(f.bridge.listPendingInvites).not.toHaveBeenCalled();
  f.bridge.listPendingInvites.mockResolvedValueOnce([invite]);
  f.availability(true);
  await screen.findByText('Game review');
  let finish!: (result: { sessionId: string }) => void;
  f.bridge.respondInvite.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
  await waitFor(() => expect(f.bridge.respondInvite).toHaveBeenCalledOnce());
  f.availability(false);
  expect(screen.queryByText('Game review')).toBeNull();
  f.push({ dataOwnerId: 'initial-owner', ownerGeneration: 4, invites: [invite] });
  f.availability(true);
  await act(async () => { finish({ sessionId: 'psb-session' }); });
  expect(f.onJoined).not.toHaveBeenCalled();
  expect(f.bridge.listPendingInvites).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Game review')).toBeNull();
});

it('revokes the navigation callback when the inbox closes after acceptance', async () => {
  const f = setup();
  f.bridge.listPendingInvites.mockResolvedValueOnce([invite]);
  const view = f.mount();
  await screen.findByText('Game review');
  fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
  await waitFor(() => expect(f.onJoined).toHaveBeenCalledOnce());
  const [, canNavigate] = f.onJoined.mock.calls[0];
  expect(canNavigate()).toBe(true);
  view.showInbox(false);
  expect(canNavigate()).toBe(false);
  await act(async () => { view.showInbox(true); });
  expect(canNavigate()).toBe(false);
  expect(f.bridge.listPendingInvites).toHaveBeenCalledTimes(2);
});
