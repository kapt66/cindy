import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { MEKA_COLLAB_IPC as channels } from '../../../shared/mekaCollabIpc.js';
import { createIpcError } from '../../../shared/ipc-errors.js';
import { parsePsbRemoteHostId } from '../../../shared/psb-remote-workspace.js';
import type { AuthState } from '../../authManager.js';
import { registerMekaPsbCollabIpc, type MekaPsbCollabIpcPorts, type MekaPsbSharedTaskBridge } from '../mekaPsbCollabIpc.js';

const origin = 'https://psb.example.invalid';
const invite = { id: 'invite', sessionId: 'task', inviterId: 2, userId: 1, status: 'pending' };
const pendingResponse = () => Response.json({ data: [invite] });
const stopAll: (() => void)[] = [];
afterEach(() => {
  for (const stop of stopAll.splice(0)) stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const remoteInfo = (psbSessionId: string) => ({ psbSessionId, isLocalNative: false });
const localInfo = (psbSessionId: string) => ({ psbSessionId, isLocalNative: true, title: 'Local title' });
const uninitialized = () => Response.json({ error: { details: { code: 'COLLAB_SESSION_UNINITIALIZED' } } }, { status: 404 });

function fixture(handler?: typeof fetch, resolveLocalSessionInfo: MekaPsbCollabIpcPorts['resolveLocalSessionInfo'] =
  async id => remoteInfo(id), stream?: typeof fetch, findLocalSessionIds?: MekaPsbCollabIpcPorts['findLocalSessionIds'],
  sharedTaskBridge?: MekaPsbSharedTaskBridge) {
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', 'http://localhost:5173');
  vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main');
  const frame = { url: 'http://localhost:5173/index.html', parent: null, send: vi.fn() };
  const contents = { mainFrame: frame, send: frame.send, isDestroyed: () => false };
  const main = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const listeners = new Set<() => void>();
  let generation = 1;
  let locked = false;
  let activeLink = false;
  let requestSignal: AbortSignal | null | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    let body: unknown;
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/stream')) return stream ? stream(url, init) : new Response(null, { status: 404 });
    if (handler) return handler(url, init);
    if (path.endsWith('/pending')) { requestSignal = init?.signal; return pendingResponse(); }
    if (path === '/api/people') body = { items: [{ id: 2, name: 'Lin', email: 'lin@example.invalid' }] };
    if (path === '/api/collab/sessions/task') body = { sessionId: 'task', collaborators: [2], linkJoinEnabled: activeLink };
    if (path.endsWith('/invite-link')) {
      activeLink = JSON.parse(String(init?.body)).linkJoinEnabled;
      body = { linkJoinEnabled: activeLink, inviteUrl: activeLink ? origin + '/collab/join#token=fixture' : null };
    }
    if (path.endsWith('/invites')) body = [{ ...invite, userId: 2 }];
    if (path.endsWith('/collaborators/2')) body = { sessionId: 'task', personId: 2 };
    if (path.endsWith('/respond')) body = { ...invite, status: JSON.parse(String(init?.body)).response === 'accept' ? 'accepted' : 'declined' };
    if (path.endsWith('/fixture/join')) body = { sessionId: 'task', userId: 1 };
    return Response.json({ data: body });
  });
  const readDiscussionState = vi.fn<MekaPsbCollabIpcPorts['readDiscussionState']>(async (_id, assertCurrent) => {
    assertCurrent();
    return { mode: 'group', executorRoleName: 'AI' };
  });
  const syncLocalAccessMode = vi.fn<MekaPsbCollabIpcPorts['syncLocalAccessMode']>(async (_id, _mode, assertCurrent) => assertCurrent());
  const stop = registerMekaPsbCollabIpc({
    ipc: { handle: (channel, callback) => { handlers.set(channel, callback); }, removeHandler: channel => { handlers.delete(channel); } },
    getMainWindow: () => main,
    getAuthState: () => ({ mode: 'cloud', isAuthenticated: true, dataOwnerId: 'owner-' + generation, ownerGeneration: generation,
      user: { id: 'member', orgSlug: 'org', membershipKind: 'org' } }) as AuthState,
    getPsbOrigin: () => origin,
    isOwnerTransitioning: () => locked,
    subscribeScopeChange: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    resolveLocalSessionInfo, readDiscussionState, syncLocalAccessMode, findLocalSessionIds, sharedTaskBridge,
    tokens: { getToken: async () => 'fixture-jwt', invalidate() {} }, fetch,
  });
  stopAll.push(stop);
  return { call: (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, generation, ...args),
    event, frame, listeners, handlers, fetch, stop, readDiscussionState, syncLocalAccessMode,
    currentSignal: () => requestSignal, switchOwner() {
      generation++;
      for (const listener of [...listeners]) listener();
    }, setLocked(value: boolean) {
      locked = value;
      for (const listener of [...listeners]) listener();
    } };
}

it('projects the PSB API into the renderer collaboration and inbox contracts', async () => {
  const test = fixture();
  await expect(test.call(channels.listPeople)).resolves.toEqual([{ id: '2', name: 'Lin', email: 'lin@example.invalid' }]);
  await expect(test.call(channels.listPeople, 'lin')).resolves.toHaveLength(1);
  const state = { collabState: 'initialized', isOwner: false, mode: 'group', aiRoleName: 'AI', sessionOwnerId: '2', members: [{ id: '2', name: 'Lin', email: 'lin@example.invalid' }] };
  await expect(test.call(channels.getSession, 'task')).resolves.toEqual({ ...state, accessMode: 'off', inviteLink: null, inviteLinkEnabled: false });
  const inviteUrl = origin + '/collab/join#token=fixture';
  await expect(test.call(channels.setInviteLink, 'task', true)).resolves.toBe(inviteUrl);
  await expect(test.call(channels.getSession, 'task')).resolves.toEqual({ ...state, accessMode: 'exclusive', inviteLink: inviteUrl, inviteLinkEnabled: true });
  await expect(test.call(channels.setInviteLink, 'task', false)).resolves.toBeNull();
  await expect(test.call(channels.invite, 'task', ['2'])).resolves.toBeUndefined();
  await expect(test.call(channels.removeCollaborator, 'task', '2')).resolves.toBeUndefined();
  expect(test.fetch).toHaveBeenCalledWith(new URL(origin + '/api/collab/sessions/task/collaborators/2'), expect.objectContaining({ method: 'DELETE' }));
  expect(test.fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ method: 'POST', body: '{"userIds":[2]}' }));
  const invites = [{ id: 'invite', inviterName: 'Lin', sessionTitle: 'task' }];
  await expect(test.call(channels.listPendingInvites)).resolves.toEqual(invites);
  expect(test.frame.send).toHaveBeenCalledWith(channels.pendingInvitesUpdated, { dataOwnerId: 'owner-1', ownerGeneration: 1, invites });
  await expect(test.call(channels.respondInvite, 'invite', 'accept')).resolves.toEqual({ sessionId: 'task', joinStatus: 'local_only' });
  await expect(test.call(channels.respondInvite, 'invite', 'decline')).resolves.toBeNull();
  await expect(test.call(channels.joinLink, 'fixture')).resolves.toEqual({ sessionId: 'task', joinStatus: 'local_only' });
});

function sharedTaskFixture(): { [K in keyof MekaPsbSharedTaskBridge]: ReturnType<typeof vi.fn<MekaPsbSharedTaskBridge[K]>> } {
  const joined = { sharedTaskId: 'shared', memberId: 'member', hostDeviceId: 'host' };
  return {
    prepareInvitations: vi.fn<MekaPsbSharedTaskBridge['prepareInvitations']>(async (_id, ids) => ({
      sharedTaskId: 'shared', invitations: Object.fromEntries(ids.map(id => [id, `ticket-${id}`])),
    })),
    ensureSharedTaskOpen: vi.fn<MekaPsbSharedTaskBridge['ensureSharedTaskOpen']>(async () => 'shared'),
    joinInvitation: vi.fn<MekaPsbSharedTaskBridge['joinInvitation']>(async () => joined),
    removeMember: vi.fn<MekaPsbSharedTaskBridge['removeMember']>(async () => {}),
    leaveSharedTask: vi.fn<MekaPsbSharedTaskBridge['leaveSharedTask']>(async () => {}),
    resolveJoinedSharedTask: vi.fn<MekaPsbSharedTaskBridge['resolveJoinedSharedTask']>(async () => null),
    findJoinedSharedTaskSessionIds: vi.fn<MekaPsbSharedTaskBridge['findJoinedSharedTaskSessionIds']>(async () => []),
    readRemoteDiscussionState: vi.fn<MekaPsbSharedTaskBridge['readRemoteDiscussionState']>(async () => ({ mode: 'group', executorRoleName: 'Remote AI' })),
  };
}

it('uses a host ticket per invited person and fails before PSB mutations if the relay is unavailable', async () => {
  const bridge = sharedTaskFixture();
  const test = fixture(undefined, async id => localInfo(id), undefined, undefined, bridge);
  bridge.prepareInvitations.mockRejectedValueOnce(createIpcError('SHARED_TASK_GUEST_LIMIT', 'private ticket detail'));
  await expect(test.call(channels.invite, 'task', ['2'], { enableAccessMode: 'free' }))
    .rejects.toThrow(/^\[SHARED_TASK_GUEST_LIMIT\] PSB_COLLAB_SHARED_TASK_OPERATION_FAILED$/);
  bridge.ensureSharedTaskOpen.mockRejectedValueOnce(createIpcError('DEVICE_LINK_NOT_CONNECTED', 'private detail'));
  await expect(test.call(channels.setInviteLink, 'task', true)).rejects.toMatchObject({ code: 'DEVICE_LINK_NOT_CONNECTED' });
  expect(test.fetch.mock.calls.filter(([url]) => String(url).includes('/sessions/'))).toHaveLength(0);
  await test.call(channels.invite, 'task', ['2', '2']);
  expect(bridge.prepareInvitations).toHaveBeenLastCalledWith('task', [2], expect.any(Function));
  expect(test.fetch).toHaveBeenCalledWith(new URL(origin + '/api/collab/sessions/task/invites'), expect.objectContaining({
    body: '{"userIds":[2],"sharedTaskId":"shared","sharedTaskInvitations":{"2":"ticket-2"},"sessionTitle":"Local title"}',
  }));
  await test.call(channels.setInviteLink, 'task', true);
  expect(test.fetch).toHaveBeenCalledWith(new URL(origin + '/api/collab/sessions/task/invite-link'), expect.objectContaining({
    body: '{"linkJoinEnabled":true,"sharedTaskId":"shared"}',
  }));
});

function acceptWithTicket(bridge: MekaPsbSharedTaskBridge) {
  return fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path.endsWith('/respond')) return Response.json({ data: { ...invite, status: 'accepted',
      sharedTaskId: 'shared', sharedTaskInvitation: 'private-fixture-ticket' } });
    if (path.endsWith('/shared-task-member')) return new Response(null, { status: 503 });
    throw new Error('Unexpected PSB request');
  }, undefined, undefined, undefined, bridge);
}

it('retries an accepted ticket in Main, clears it on success and tolerates a failed PSB member writeback', async () => {
  const bridge = sharedTaskFixture();
  bridge.joinInvitation.mockRejectedValueOnce(createIpcError('DEVICE_LINK_NOT_CONNECTED', 'private-fixture-ticket'));
  const test = acceptWithTicket(bridge);
  await expect(test.call(channels.respondInvite, 'invite', 'accept')).resolves.toEqual({
    sessionId: 'task', sharedTaskId: 'shared', joinStatus: 'join_failed', joinErrorCode: 'DEVICE_LINK_NOT_CONNECTED',
  });
  await expect(test.call(channels.retryJoinSharedTask, 'task')).resolves.toEqual({
    sessionId: 'task', sharedTaskId: 'shared', hostDeviceId: 'host', joinStatus: 'joined',
  });
  expect(bridge.joinInvitation).toHaveBeenLastCalledWith('private-fixture-ticket', expect.any(Function));
  expect(test.fetch).toHaveBeenCalledWith(new URL(origin + '/api/collab/sessions/task/shared-task-member'), expect.objectContaining({
    body: '{"sharedTaskId":"shared","memberId":"member"}',
  }));
  await expect(test.call(channels.retryJoinSharedTask, 'task')).resolves.toEqual({
    sessionId: 'task', joinStatus: 'join_failed', joinErrorCode: 'INVITATION_EXPIRED',
  });
  expect(bridge.joinInvitation).toHaveBeenCalledTimes(2);
});

it('reports self ownership without sending a member receipt', async () => {
  const bridge = sharedTaskFixture();
  bridge.joinInvitation.mockResolvedValueOnce({ selfOwner: true });
  const test = acceptWithTicket(bridge);
  await expect(test.call(channels.respondInvite, 'invite', 'accept')).resolves.toEqual({ sessionId: 'task', joinStatus: 'self_owner' });
  expect(test.fetch.mock.calls.some(([url]) => String(url).endsWith('/shared-task-member'))).toBe(false);
});

it('forwards the PSB removal receipt to Device Link and tolerates an already absent member', async () => {
  const bridge = sharedTaskFixture();
  bridge.removeMember.mockRejectedValueOnce(createIpcError('NOT_FOUND', 'Already gone'));
  const test = fixture(async url => String(url).endsWith('/pending') ? Response.json({ data: [] }) :
    Response.json({ data: { sessionId: 'task', personId: 2, sharedTaskId: 'shared', sharedTaskMemberId: 'member' } }),
  async id => localInfo(id), undefined, undefined, bridge);
  await expect(test.call(channels.removeCollaborator, 'task', '2')).resolves.toBeUndefined();
  expect(bridge.removeMember).toHaveBeenCalledExactlyOnceWith('shared', 'member', expect.any(Function));
});

it.each(['expired', 'owner', 'lock'] as const)('erases cached tickets when %s', async reason => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const bridge = sharedTaskFixture();
  bridge.joinInvitation.mockRejectedValueOnce(new Error('private-fixture-ticket'));
  const test = acceptWithTicket(bridge);
  await expect(test.call(channels.respondInvite, 'invite', 'accept')).resolves.toMatchObject({ joinStatus: 'join_failed' });
  if (reason === 'expired') await vi.advanceTimersByTimeAsync(300_000);
  if (reason === 'owner') test.switchOwner();
  if (reason === 'lock') { test.setLocked(true); test.setLocked(false); }
  await expect(test.call(channels.retryJoinSharedTask, 'task')).resolves.toMatchObject({ joinErrorCode: 'INVITATION_EXPIRED' });
  expect(bridge.joinInvitation).toHaveBeenCalledTimes(1);
});

it('distinguishes a shared-task link without a direct ticket from an already local task', async () => {
  let present = false;
  const test = fixture(async url => String(url).endsWith('/pending') ? Response.json({ data: [] })
    : Response.json({ data: { sessionId: 'task', userId: 1, sharedTaskId: 'shared' } }), async id => {
    if (!present) throw createIpcError('NOT_FOUND', 'Not found');
    return localInfo(id);
  });
  await expect(test.call(channels.joinLink, 'fixture')).resolves.toEqual({ sessionId: 'task', joinStatus: 'needs_direct_invite' });
  present = true;
  await expect(test.call(channels.joinLink, 'fixture')).resolves.toEqual({ sessionId: 'task', joinStatus: 'local_only' });
});

it('uses a joined guest binding for PSB, remote discussion and leave without writing a local mirror', async () => {
  const bridge = sharedTaskFixture();
  const joined = { sessionId: 'task', sharedTaskId: 'shared', hostDeviceId: 'host', title: 'Task' };
  bridge.resolveJoinedSharedTask.mockResolvedValue(joined);
  bridge.leaveSharedTask.mockRejectedValueOnce(createIpcError('NOT_FOUND', 'Already left'));
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path.endsWith('/people')) return Response.json({ data: { items: [] } });
    if (path.endsWith('/leave')) return Response.json({ data: { sessionId: 'task' } });
    if (path.endsWith('/summary')) return Response.json({ data: { items: { task: { accessMode: 'free', memberCount: 2 } } } });
    expect(path).toBe('/api/collab/sessions/task');
    return Response.json({ data: { sessionId: 'task', accessMode: 'free', isOwner: false, collaborators: [2], linkJoinEnabled: false } });
  }, async () => { throw createIpcError('NOT_FOUND', 'No native row'); }, undefined, undefined, bridge);
  await expect(test.call(channels.getSession, 'guest')).resolves.toMatchObject({ mode: 'group', aiRoleName: 'Remote AI', isOwner: false });
  expect(bridge.readRemoteDiscussionState).toHaveBeenCalledWith('shared', 'host', 'task', expect.any(Function));
  await expect(test.call(channels.getSessionsSummary, ['guest'])).resolves.toEqual({ guest: { accessMode: 'free', memberCount: 2 } });
  await test.call(channels.leaveSession, 'guest');
  expect(bridge.leaveSharedTask).toHaveBeenCalledWith('shared', expect.any(Function));
  expect(test.syncLocalAccessMode).not.toHaveBeenCalled();
  expect(test.frame.send).toHaveBeenCalledWith(channels.sessionUpdated, expect.objectContaining({ sessionId: 'guest', reason: 'left' }));
});

it('projects PSB events to a joined guest without modifying discussion settings', async () => {
  const bridge = sharedTaskFixture();
  bridge.findJoinedSharedTaskSessionIds.mockResolvedValue(['guest']);
  bridge.resolveJoinedSharedTask.mockImplementation(async id => id === 'guest'
    ? { sessionId: 'task', sharedTaskId: 'shared', hostDeviceId: 'host', title: 'Task' } : null);
  const stream = vi.fn<typeof fetch>().mockImplementationOnce(async () => new Response(
    'event: session.access_changed\ndata: {"sessionId":"task","accessMode":"off","memberCount":1}\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
  const test = fixture(undefined, async () => { throw createIpcError('NOT_FOUND', 'No native row'); }, stream, async () => [], bridge);
  await vi.waitFor(() => expect(test.frame.send).toHaveBeenCalledWith(channels.sessionUpdated, expect.objectContaining({
    sessionId: 'guest', reason: 'access_changed', accessMode: 'off', ownerGeneration: 1,
  })));
  expect(test.syncLocalAccessMode).not.toHaveBeenCalled();
});

it.each([true, false])('projects a native uninitialized session without mutating PSB (typed 404=%s)', async typed => {
  const test = fixture(async url => String(url).endsWith('/pending') ? Response.json({ data: [] }) :
    typed ? uninitialized() : new Response(null, { status: 404 }), async id => localInfo(id));
  await expect(test.call(channels.getSession, 'task')).resolves.toEqual({
    collabState: 'uninitialized', accessMode: 'off', isOwner: true, mode: 'group', aiRoleName: 'AI', members: [], inviteLink: null, inviteLinkEnabled: false,
  });
  expect(test.fetch.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/api/collab/sessions/')))
    .toEqual([[new URL(origin + '/api/collab/sessions/task'), expect.objectContaining({ method: 'GET' })]]);
});

it('registers the first enabled access mode before inviting and mirrors the result', async () => {
  const steps: string[] = [];
  const test = fixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (init?.method === 'GET') { steps.push('read'); return uninitialized(); }
    if (path.endsWith('/register')) {
      expect(JSON.parse(String(init?.body))).toEqual({ sessionTitle: 'Local title', accessMode: 'free' });
      steps.push('register');
      return Response.json({ data: { sessionId: 'task', accessMode: 'free' } });
    }
    expect(path).toMatch(/\/invites$/);
    expect(JSON.parse(String(init?.body))).toEqual({ userIds: [2], sessionTitle: 'Local title' });
    steps.push('invite');
    return Response.json({ data: [{ ...invite, userId: 2 }] });
  }, async id => localInfo(id));
  test.syncLocalAccessMode.mockImplementation(async (_id, mode, assertCurrent) => {
    assertCurrent();
    expect(mode).toBe('free');
    steps.push('mirror');
  });
  await expect(test.call(channels.invite, 'task', ['2'], { enableAccessMode: 'free' })).resolves.toBeUndefined();
  expect(steps).toEqual(['read', 'register', 'mirror', 'invite']);
  expect(test.frame.send).toHaveBeenCalledWith(channels.sessionUpdated, {
    sessionId: 'task', accessMode: 'free', reason: 'access_changed', dataOwnerId: 'owner-1', ownerGeneration: 1,
  });
});

it('projects PSB summaries onto local IDs and publishes successful access and leave changes', async () => {
  const test = fixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path.endsWith('/summary')) {
      expect(JSON.parse(String(init?.body))).toEqual({ sessionIds: ['psb-task'] });
      return Response.json({ data: { items: { 'psb-task': { accessMode: 'free', memberCount: 2 } } } });
    }
    if (path.endsWith('/leave')) return Response.json({ data: { sessionId: 'psb-task', ok: true } });
    if (path.endsWith('/access-mode')) {
      expect(JSON.parse(String(init?.body))).toEqual({ accessMode: 'off' });
      return Response.json({ data: { sessionId: 'psb-task', accessMode: 'off' } });
    }
    return Response.json({ data: { sessionId: 'psb-task', accessMode: 'free', isOwner: true, collaborators: [2], linkJoinEnabled: false } });
  }, async () => remoteInfo('psb-task'));
  await expect(test.call(channels.getSessionsSummary, ['local-task', 'local-task'])).resolves.toEqual({
    'local-task': { accessMode: 'free', memberCount: 2 },
  });
  await expect(test.call(channels.setAccessMode, 'local-task', 'off')).resolves.toBeUndefined();
  await expect(test.call(channels.leaveSession, 'local-task')).resolves.toBeUndefined();
  expect(test.syncLocalAccessMode.mock.calls.map(([id, mode]) => [id, mode])).toEqual([['local-task', 'off'], ['local-task', 'off']]);
  expect(test.frame.send.mock.calls.filter(([channel]) => channel === channels.sessionUpdated).map(([, data]) => data)).toEqual([
    { sessionId: 'local-task', accessMode: 'off', reason: 'access_changed', dataOwnerId: 'owner-1', ownerGeneration: 1 },
    { sessionId: 'local-task', reason: 'left', dataOwnerId: 'owner-1', ownerGeneration: 1 },
  ]);
});

it('mirrors an SSE access change only for local rows still bound to the PSB session', async () => {
  const stream = vi.fn<typeof fetch>().mockImplementationOnce(async () => new Response(
    'event: session.access_changed\ndata: {"sessionId":"psb-task","accessMode":"off","memberCount":1}\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  ));
  const test = fixture(undefined, async id => remoteInfo(id === 'current' ? 'psb-task' : 'rebound'), stream,
    async () => ['current', 'stale']);
  await vi.waitFor(() => expect(test.frame.send).toHaveBeenCalledWith(channels.sessionUpdated, {
    sessionId: 'current', accessMode: 'off', reason: 'access_changed', memberCount: 1, dataOwnerId: 'owner-1', ownerGeneration: 1,
  }));
  expect(test.syncLocalAccessMode.mock.calls.map(([id, mode]) => [id, mode])).toEqual([['current', 'off']]);
});

it.each([channels.invite, channels.setInviteLink])('registers on first native write through %s and retries with DB metadata', async channel => {
  let registered = false;
  const writes: { path: string; body: unknown }[] = [];
  const test = fixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    const body = JSON.parse(String(init?.body));
    writes.push({ path, body });
    if (path.endsWith('/register')) {
      registered = true;
      return Response.json({ data: { sessionId: 'task' } }, { status: 201 });
    }
    if (!registered) return uninitialized();
    return path.endsWith('/invites')
      ? Response.json({ data: [{ ...invite, userId: 2 }] })
      : Response.json({ data: { inviteUrl: origin + '/collab/join#token=fixture', linkJoinEnabled: true } });
  }, async id => localInfo(id));
  const isInvite = channel === channels.invite;
  if (isInvite) await test.call(channel, 'task', ['2'], { sessionTitle: 'Stale title', jiraKey: 'ABC-1' });
  else await test.call(channel, 'task', true);
  const path = '/api/collab/sessions/task/' + (isInvite ? 'invites' : 'invite-link');
  const body = isInvite ? { userIds: [2], sessionTitle: 'Local title', jiraKey: 'ABC-1' } : { linkJoinEnabled: true };
  expect(writes).toEqual([
    { path, body },
    { path: '/api/collab/sessions/task/register', body: { sessionTitle: 'Local title', ...(isInvite ? { jiraKey: 'ABC-1' } : {}) } },
    { path, body },
  ]);
});

it('keeps a plain invitee 404 distinct when the local session is already registered', async () => {
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path.endsWith('/task')) return Response.json({ data: { sessionId: 'task', collaborators: [], linkJoinEnabled: false } });
    return new Response(null, { status: 404 });
  }, async id => localInfo(id));
  await expect(test.call(channels.invite, 'task', ['2'])).rejects.toThrow('PSB_COLLAB_NOT_FOUND');
  expect(test.fetch.mock.calls.map(([url]) => String(url))).not.toContain(origin + '/api/collab/sessions/task/register');
});

it('confirms a legacy write 404 against the session before registration', async () => {
  const misses = new Set(['/api/collab/sessions/task/invite-link', '/api/collab/sessions/task']);
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (misses.delete(path)) return new Response(null, { status: 404 });
    if (path.endsWith('/register')) return Response.json({ data: { sessionId: 'task' } });
    return Response.json({ data: { inviteUrl: null, linkJoinEnabled: false } });
  }, async id => localInfo(id));
  await expect(test.call(channels.setInviteLink, 'task', false)).resolves.toBeNull();
  expect(test.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname).filter(path => path.includes('/sessions/'))).toEqual([
    '/api/collab/sessions/task/invite-link', '/api/collab/sessions/task',
    '/api/collab/sessions/task/register', '/api/collab/sessions/task/invite-link',
  ]);
});

it.each([
  [403, 'PSB_COLLAB_FORBIDDEN'], [401, 'PSB_COLLAB_UNAUTHORIZED'], [503, 'PSB_COLLAB_UNAVAILABLE'],
] as const)('preserves collaboration errors across IPC for HTTP %s without attempting registration', async (status, code) => {
  const test = fixture(async url => String(url).endsWith('/pending') ? Response.json({ data: [] }) :
    new Response(null, { status }), async id => localInfo(id));
  await expect(test.call(channels.getSession, 'task')).rejects.toThrow(code);
  await expect(test.call(channels.invite, 'task', ['2'])).rejects.toThrow(code);
  await expect(test.call(channels.setInviteLink, 'task', true)).rejects.toThrow(code);
  const paths = test.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname).filter(path => path.includes('/sessions/'));
  expect(paths).toHaveLength(3);
  expect(paths.some(path => path.endsWith('/register'))).toBe(false);
});

it('exposes missing external sessions and gives explicit ownerId precedence over legacy list order', async () => {
  let available = false;
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    if (available) return Response.json({ data: { sessionId: 'task', ownerId: 9, collaborators: [{ personId: 2 }], linkJoinEnabled: false } });
    return uninitialized();
  });
  await expect(test.call(channels.getSession, 'task')).rejects.toThrow('PSB_COLLAB_NOT_FOUND');
  await expect(test.call(channels.invite, 'task', ['2'])).rejects.toThrow('PSB_COLLAB_NOT_FOUND');
  await expect(test.call(channels.setInviteLink, 'task', true)).rejects.toThrow('PSB_COLLAB_NOT_FOUND');
  expect(test.fetch.mock.calls.map(([url]) => String(url))).not.toContain(origin + '/api/collab/sessions/task/register');
  available = true;
  await expect(test.call(channels.getSession, 'task')).resolves.toMatchObject({ collabState: 'initialized', sessionOwnerId: '9' });
});

it.each(['lock', 'rebind'] as const)('fences the retry after registration when the session scope changes by %s', async change => {
  let info = localInfo('task');
  let finishRegister!: (response: Response) => void;
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path.endsWith('/register')) return new Promise(resolve => { finishRegister = resolve; });
    return uninitialized();
  }, async () => info);
  const result = test.call(channels.invite, 'task', ['2']);
  const rejected = expect(result).rejects.toThrow(change === 'lock' ? 'PSB_COLLAB_SCOPE_CHANGED' : 'PSB_COLLAB_BINDING_CHANGED');
  await vi.waitFor(() => expect(finishRegister).toBeTypeOf('function'));
  if (change === 'lock') {
    test.setLocked(true);
    test.setLocked(false);
  } else info = { ...info, isLocalNative: false };
  finishRegister(Response.json({ data: { sessionId: 'task' } }));
  await rejected;
  expect(test.fetch.mock.calls.filter(([url]) => String(url).endsWith('/task/invites'))).toHaveLength(1);
});

it('uses the current PSB binding for collaboration and keeps discussion on the local task', async () => {
  let remoteHostId = 'psb:remote-before-rebind';
  const resolveLocalSessionInfo = vi.fn<MekaPsbCollabIpcPorts['resolveLocalSessionInfo']>(
    async (localId, assertCurrent) => {
      assertCurrent();
      return remoteInfo(parsePsbRemoteHostId(remoteHostId) ?? localId);
    },
  );
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    const [, , , , sessionId, action] = path.split('/');
    if (action === 'invite-link') {
      return Response.json({ data: { linkJoinEnabled: true, inviteUrl: origin + '/collab/join#token=' + sessionId } });
    }
    if (action === 'invites') return Response.json({ data: [{ ...invite, sessionId, userId: 2 }] });
    if (action === 'collaborators') return Response.json({ data: { sessionId, personId: 2 } });
    return Response.json({ data: { sessionId, collaborators: [2], linkJoinEnabled: true } });
  }, resolveLocalSessionInfo);
  await test.call(channels.setInviteLink, 'local-task', true);
  remoteHostId = 'psb:remote-after-rebind';
  await expect(test.call(channels.getSession, 'local-task')).resolves.toMatchObject({ inviteLink: null, inviteLinkEnabled: true });
  await expect(test.call(channels.invite, 'local-task', ['2'])).resolves.toBeUndefined();
  await expect(test.call(channels.removeCollaborator, 'local-task', '2')).resolves.toBeUndefined();
  const inviteUrl = origin + '/collab/join#token=remote-after-rebind';
  await expect(test.call(channels.setInviteLink, 'local-task', true)).resolves.toBe(inviteUrl);
  await expect(test.call(channels.getSession, 'local-task')).resolves.toMatchObject({ mode: 'group', inviteLink: inviteUrl });

  const sessionRequests = test.fetch.mock.calls.map(([url, init]) => [init?.method, new URL(String(url)).pathname])
    .filter(([, path]) => path?.startsWith('/api/collab/sessions/'));
  expect(sessionRequests).toEqual([
    ['PATCH', '/api/collab/sessions/remote-before-rebind/invite-link'],
    ['GET', '/api/collab/sessions/remote-after-rebind'],
    ['POST', '/api/collab/sessions/remote-after-rebind/invites'],
    ['DELETE', '/api/collab/sessions/remote-after-rebind/collaborators/2'],
    ['PATCH', '/api/collab/sessions/remote-after-rebind/invite-link'],
    ['GET', '/api/collab/sessions/remote-after-rebind'],
  ]);
  expect(new Set(resolveLocalSessionInfo.mock.calls.map(([id]) => id))).toEqual(new Set(['local-task']));
  expect(resolveLocalSessionInfo).toHaveBeenLastCalledWith('local-task', expect.any(Function));
  expect(test.readDiscussionState).toHaveBeenCalledTimes(2);
  expect(test.readDiscussionState.mock.calls.map(([id]) => id)).toEqual(['local-task', 'local-task']);
});


it('rejects an in-flight session read that completes after the same local task rebinds', async () => {
  let psbId = 'old';
  let finishOldRead!: (response: Response) => void;
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    if (path.endsWith('/old')) return new Promise(resolve => { finishOldRead = resolve; });
    return Response.json({ data: { sessionId: 'new', collaborators: [3], linkJoinEnabled: false } });
  }, async () => remoteInfo(psbId));

  const oldRead = test.call(channels.getSession, 'local-task');
  const rejected = expect(oldRead).rejects.toThrow('PSB_COLLAB_BINDING_CHANGED');
  await vi.waitFor(() => expect(finishOldRead).toBeTypeOf('function'));
  psbId = 'new';
  await expect(test.call(channels.getSession, 'local-task')).resolves.toMatchObject({ sessionOwnerId: '3' });
  finishOldRead(Response.json({ data: { sessionId: 'old', collaborators: [2], linkJoinEnabled: false } }));
  await rejected;
});

it('rejects an old link receipt after rebind and preserves the new binding’s cached URL', async () => {
  let psbId = 'old';
  let finishOldWrite!: (response: Response) => void;
  const newLink = origin + '/collab/join#token=new';
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    if (path.endsWith('/old/invite-link')) return new Promise(resolve => { finishOldWrite = resolve; });
    if (path.endsWith('/new/invite-link')) return Response.json({ data: { linkJoinEnabled: true, inviteUrl: newLink } });
    return Response.json({ data: { sessionId: 'new', collaborators: [2], linkJoinEnabled: true } });
  }, async () => remoteInfo(psbId));

  const oldWrite = test.call(channels.setInviteLink, 'local-task', true);
  const rejected = expect(oldWrite).rejects.toThrow('PSB_COLLAB_BINDING_CHANGED');
  await vi.waitFor(() => expect(finishOldWrite).toBeTypeOf('function'));
  psbId = 'new';
  await expect(test.call(channels.setInviteLink, 'local-task', true)).resolves.toBe(newLink);
  finishOldWrite(Response.json({ data: { linkJoinEnabled: true, inviteUrl: origin + '/collab/join#token=old' } }));
  await rejected;
  await expect(test.call(channels.getSession, 'local-task')).resolves.toMatchObject({ inviteLink: newLink });
});

it.each([true, false])('serializes a slow PATCH and a fast PATCH, with version fields=%s', async versioned => {
  let finishFirst!: (response: Response) => void;
  let enteredSecondBinding!: () => void;
  const secondBinding = new Promise<void>(resolve => { enteredSecondBinding = resolve; });
  let writes = 0;
  let currentVersion = 0;
  const urlAt = (version: number) => origin + '/collab/join#token=' + version;
  const receipt = (version: number) => Response.json({ data: {
    linkJoinEnabled: true, inviteUrl: urlAt(version), ...(versioned ? { linkVersion: version } : {}),
  } });
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    if (path.endsWith('/invite-link')) {
      currentVersion = ++writes;
      if (writes === 1) return new Promise(resolve => { finishFirst = resolve; });
      return receipt(writes);
    }
    return Response.json({ data: {
      sessionId: 'task', collaborators: [2], linkJoinEnabled: true,
      ...(versioned ? { linkVersion: currentVersion } : {}),
    } });
  }, async localId => {
    if (localId === 'second-local-task') enteredSecondBinding();
    return remoteInfo('task');
  });

  const first = test.call(channels.setInviteLink, 'first-local-task', true);
  await vi.waitFor(() => expect(finishFirst).toBeTypeOf('function'));
  const second = test.call(channels.setInviteLink, 'second-local-task', true);
  await secondBinding;
  // The second caller has already resolved the same PSB ID. Its network write waits for the first.
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(writes).toBe(1);
  finishFirst(receipt(1));
  await expect(first).resolves.toBe(urlAt(1));
  await expect(second).resolves.toBe(urlAt(2));
  expect(writes).toBe(2);
  await expect(test.call(channels.getSession, 'first-local-task')).resolves.toMatchObject({ inviteLink: urlAt(2) });
});


it('rechecks a queued link write before sending when its local task rebinds', async () => {
  let secondPsbId = 'old';
  let firstWrite!: (response: Response) => void;
  let capturedSecond!: () => void;
  const secondBound = new Promise<void>(resolve => { capturedSecond = resolve; });
  let writes = 0;
  const firstLink = origin + '/collab/join#token=first';
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    writes++;
    return new Promise(resolve => { firstWrite = resolve; });
  }, async localId => {
    if (localId !== 'second-local-task') return remoteInfo('old');
    const capturedId = secondPsbId;
    capturedSecond();
    return remoteInfo(capturedId);
  });

  const first = test.call(channels.setInviteLink, 'first-local-task', true);
  await vi.waitFor(() => expect(firstWrite).toBeTypeOf('function'));
  const second = test.call(channels.setInviteLink, 'second-local-task', false);
  const rejected = expect(second).rejects.toThrow('PSB_COLLAB_BINDING_CHANGED');
  await secondBound;
  secondPsbId = 'new';
  firstWrite(Response.json({ data: { linkJoinEnabled: true, inviteUrl: firstLink } }));
  await expect(first).resolves.toBe(firstLink);
  await rejected;
  expect(writes).toBe(1);
});

it.each([
  ['linkVersion', 7, 8],
  ['linkUpdatedAt', '2026-12-07T08:00:00Z', '2026-12-07T08:01:00Z'],
] as const)('evicts a cached URL when PSB returns a different %s', async (field, issued, rotated) => {
  let serverRevision: string | number = issued;
  const inviteUrl = origin + '/collab/join#token=issued';
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    const data = path.endsWith('/invite-link') ? { inviteUrl } : { sessionId: 'task', collaborators: [2] };
    return Response.json({ data: { ...data, linkJoinEnabled: true, [field]: serverRevision } });
  });
  await expect(test.call(channels.setInviteLink, 'task', true)).resolves.toBe(inviteUrl);
  await expect(test.call(channels.getSession, 'task')).resolves.toMatchObject({ inviteLink: inviteUrl, inviteLinkEnabled: true });
  serverRevision = rotated;
  await expect(test.call(channels.getSession, 'task')).resolves.toMatchObject({ inviteLink: null, inviteLinkEnabled: true });
  serverRevision = issued;
  await expect(test.call(channels.getSession, 'task')).resolves.toMatchObject({ inviteLink: null, inviteLinkEnabled: true });
});

it('keeps a regenerated URL in cache when an older session read finishes late', async () => {
  let finishOldRead: ((response: Response) => void) | undefined;
  const inviteUrl = origin + '/collab/join#token=regenerated';
  const details = (linkVersion: number) => Response.json({ data: { sessionId: 'task', collaborators: [2], linkJoinEnabled: true, linkVersion } });
  const test = fixture(async url => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/pending')) return Response.json({ data: [] });
    if (path === '/api/people') return Response.json({ data: { items: [] } });
    if (path.endsWith('/invite-link')) return Response.json({ data: { linkJoinEnabled: true, linkVersion: 2, inviteUrl } });
    if (finishOldRead) return details(2);
    return new Promise(resolve => { finishOldRead = resolve; });
  });

  const oldRead = test.call(channels.getSession, 'task');
  await vi.waitFor(() => expect(finishOldRead).toBeTypeOf('function'));
  await expect(test.call(channels.setInviteLink, 'task', true)).resolves.toBe(inviteUrl);
  finishOldRead!(details(1));
  await expect(oldRead).resolves.toMatchObject({ inviteLink: null });
  await expect(test.call(channels.getSession, 'task')).resolves.toMatchObject({ inviteLink: inviteUrl });
});

it('rejects stale generations, child frames, foreign windows and malformed inputs before PSB calls', async () => {
  const test = fixture();
  await vi.waitFor(() => expect(test.frame.send).toHaveBeenCalled());
  test.fetch.mockClear();
  const get = test.handlers.get(channels.getSession)!;
  await expect(get(test.event, 0, 'task')).rejects.toThrow('PSB_COLLAB_SCOPE_CHANGED');
  const child = { ...test.event, senderFrame: { ...test.frame, parent: test.frame } } as unknown as IpcMainInvokeEvent;
  const other = { ...test.event, sender: { ...test.event.sender } } as IpcMainInvokeEvent;
  await expect(get(child, 1, 'task')).rejects.toThrow('PSB_COLLAB_MAIN_WINDOW_REQUIRED');
  await expect(get(other, 1, 'task')).rejects.toThrow('PSB_COLLAB_MAIN_WINDOW_REQUIRED');
  await expect(test.call(channels.joinLink, '../token')).rejects.toThrow('PSB_COLLAB_INVALID_PARAMS');
  await expect(test.call(channels.invite, 'task', ['9007199254740992'])).rejects.toThrow('PSB_COLLAB_INVALID_PARAMS');
  await expect(test.call(channels.removeCollaborator, 'task', '../2')).rejects.toThrow('PSB_COLLAB_INVALID_PARAMS');
  expect(test.fetch).not.toHaveBeenCalled();
});

it('cancels the old inbox poll and drops its late reply on owner switch', async () => {
  let complete!: (response: Response) => void;
  let signal: AbortSignal | null | undefined;
  let requests = 0;
  const test = fixture(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path !== '/api/collab/invites/pending') throw new Error('unexpected directory lookup');
    if (++requests > 1) return Response.json({ data: [] });
    signal = init?.signal;
    return new Promise(resolve => { complete = resolve; });
  });
  await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
  test.switchOwner();
  expect(signal?.aborted).toBe(true);
  complete(pendingResponse());
  await vi.waitFor(() => expect(test.frame.send).toHaveBeenCalledExactlyOnceWith(channels.pendingInvitesUpdated, {
    dataOwnerId: 'owner-2', ownerGeneration: 2, invites: [],
  }));
  test.stop();
  expect(test.listeners.size).toBe(0);
  expect(test.handlers.size).toBe(0);
});

it('aborts live streams on lock, owner switch and dispose, dropping a late event refresh', async () => {
  vi.useFakeTimers();
  const streams: { signal: AbortSignal; controller: ReadableStreamDefaultController<Uint8Array>; cancel: ReturnType<typeof vi.fn> }[] = [];
  let nextPending: (() => Promise<Response>) | undefined;
  const test = fixture(async url => {
    expect(String(url)).toBe(origin + '/api/collab/invites/pending');
    const read = nextPending;
    nextPending = undefined;
    return read ? read() : Response.json({ data: [] });
  }, undefined, async (_url, init) => {
    const cancel = vi.fn();
    return new Response(new ReadableStream({
      start(controller) { streams.push({ signal: init!.signal!, controller, cancel }); }, cancel,
    }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(streams).toHaveLength(1);
  test.setLocked(true);
  expect(streams[0].signal.aborted).toBe(true);
  expect(streams[0].cancel).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(streams).toHaveLength(1);
  test.setLocked(false);
  await vi.advanceTimersByTimeAsync(200);
  expect(streams).toHaveLength(2);

  let finishStaleRead: ((response: Response) => void) | undefined;
  nextPending = () => new Promise(resolve => { finishStaleRead = resolve; });
  streams[1].controller.enqueue(new TextEncoder().encode('event: invite.created\ndata: {}\n\n'));
  await vi.advanceTimersByTimeAsync(200);
  expect(finishStaleRead).toBeTypeOf('function');
  test.frame.send.mockClear();
  test.switchOwner();
  expect(streams[1].signal.aborted).toBe(true);
  expect(streams[1].cancel).toHaveBeenCalledOnce();
  finishStaleRead!(pendingResponse());
  await vi.advanceTimersByTimeAsync(200);
  expect(streams).toHaveLength(3);
  expect(test.frame.send).toHaveBeenCalledExactlyOnceWith(channels.pendingInvitesUpdated, {
    dataOwnerId: 'owner-2', ownerGeneration: 2, invites: [],
  });
  test.stop();
  expect(streams[2].signal.aborted).toBe(true);
  expect(streams[2].cancel).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(streams).toHaveLength(3);
});

it('drops a PSB response after the initiating frame navigates away', async () => {
  let finish!: (value: Response) => void;
  const test = fixture(async url => new URL(String(url)).pathname.endsWith('/pending')
    ? Response.json({ data: [] }) : new Promise(resolve => { finish = resolve; }));
  const result = test.call(channels.joinLink, 'fixture');
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  test.frame.url = 'https://other.example.invalid';
  finish(Response.json({ data: { sessionId: 'task', userId: 1 } }));
  await expect(result).rejects.toThrow('PSB_COLLAB_SCOPE_CHANGED');
});
