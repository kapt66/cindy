import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { MEKA_COLLAB_IPC as channels } from '../../../shared/mekaCollabIpc.js';
import { parsePsbRemoteHostId } from '../../../shared/psb-remote-workspace.js';
import type { AuthState } from '../../authManager.js';
import { registerMekaPsbCollabIpc, type MekaPsbCollabIpcPorts } from '../mekaPsbCollabIpc.js';

const origin = 'https://psb.example.invalid';
const invite = { id: 'invite', sessionId: 'task', inviterId: 2, userId: 1, status: 'pending' };
const pendingResponse = () => Response.json({ data: [invite] });
const stopAll: (() => void)[] = [];
afterEach(() => {
  for (const stop of stopAll.splice(0)) stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture(handler?: typeof fetch, resolvePsbSessionId?: MekaPsbCollabIpcPorts['resolvePsbSessionId']) {
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', 'http://localhost:5173');
  vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main');
  const frame = { url: 'http://localhost:5173/index.html', parent: null, send: vi.fn() };
  const contents = { mainFrame: frame, send: frame.send, isDestroyed: () => false };
  const main = { webContents: contents, isDestroyed: () => false } as unknown as BrowserWindow;
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const listeners = new Set<() => void>();
  let generation = 1;
  let activeLink = false;
  let requestSignal: AbortSignal | null | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(handler ?? (async (url, init) => {
    let body: unknown;
    const path = new URL(String(url)).pathname;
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
  }));
  const readDiscussionState = vi.fn<MekaPsbCollabIpcPorts['readDiscussionState']>(async (_id, assertCurrent) => {
    assertCurrent();
    return { mode: 'group', executorRoleName: 'AI' };
  });
  const stop = registerMekaPsbCollabIpc({
    ipc: { handle: (channel, callback) => { handlers.set(channel, callback); }, removeHandler: channel => { handlers.delete(channel); } },
    getMainWindow: () => main,
    getAuthState: () => ({ mode: 'cloud', isAuthenticated: true, dataOwnerId: 'owner-' + generation, ownerGeneration: generation,
      user: { id: 'member', orgSlug: 'org', membershipKind: 'org' } }) as AuthState,
    getPsbOrigin: () => origin,
    isOwnerTransitioning: () => false,
    subscribeScopeChange: fn => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    ...(resolvePsbSessionId ? { resolvePsbSessionId } : {}), readDiscussionState,
    tokens: { getToken: async () => 'fixture-jwt', invalidate() {} }, fetch,
  });
  stopAll.push(stop);
  return { call: (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, generation, ...args),
    event, frame, listeners, handlers, fetch, stop, readDiscussionState,
    currentSignal: () => requestSignal, switchOwner() {
      generation++;
      for (const listener of [...listeners]) listener();
    } };
}

it('projects the PSB API into the renderer collaboration and inbox contracts', async () => {
  const test = fixture();
  await expect(test.call(channels.listPeople)).resolves.toEqual([{ id: '2', name: 'Lin', email: 'lin@example.invalid' }]);
  await expect(test.call(channels.listPeople, 'lin')).resolves.toHaveLength(1);
  const state = { mode: 'group', aiRoleName: 'AI', sessionOwnerId: '2', members: [{ id: '2', name: 'Lin', email: 'lin@example.invalid' }] };
  await expect(test.call(channels.getSession, 'task')).resolves.toEqual({ ...state, inviteLink: null, inviteLinkEnabled: false });
  const inviteUrl = origin + '/collab/join#token=fixture';
  await expect(test.call(channels.setInviteLink, 'task', true)).resolves.toBe(inviteUrl);
  await expect(test.call(channels.getSession, 'task')).resolves.toEqual({ ...state, inviteLink: inviteUrl, inviteLinkEnabled: true });
  await expect(test.call(channels.setInviteLink, 'task', false)).resolves.toBeNull();
  await expect(test.call(channels.invite, 'task', ['2'])).resolves.toBeUndefined();
  await expect(test.call(channels.removeCollaborator, 'task', '2')).resolves.toBeUndefined();
  expect(test.fetch).toHaveBeenCalledWith(new URL(origin + '/api/collab/sessions/task/collaborators/2'), expect.objectContaining({ method: 'DELETE' }));
  expect(test.fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ method: 'POST', body: '{"userIds":[2]}' }));
  const invites = [{ id: 'invite', inviterName: 'Lin', sessionTitle: 'task' }];
  await expect(test.call(channels.listPendingInvites)).resolves.toEqual(invites);
  expect(test.frame.send).toHaveBeenCalledWith(channels.pendingInvitesUpdated, { dataOwnerId: 'owner-1', ownerGeneration: 1, invites });
  await expect(test.call(channels.respondInvite, 'invite', 'accept')).resolves.toEqual({ sessionId: 'task' });
  await expect(test.call(channels.respondInvite, 'invite', 'decline')).resolves.toBeNull();
  await expect(test.call(channels.joinLink, 'fixture')).resolves.toEqual({ sessionId: 'task' });
});

it('uses the current PSB binding for collaboration and keeps discussion on the local task', async () => {
  let remoteHostId = 'psb:remote-before-rebind';
  const resolvePsbSessionId = vi.fn<NonNullable<MekaPsbCollabIpcPorts['resolvePsbSessionId']>>(
    async (localId, assertCurrent) => {
      assertCurrent();
      return parsePsbRemoteHostId(remoteHostId) ?? localId;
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
  }, resolvePsbSessionId);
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
  expect(resolvePsbSessionId).toHaveBeenCalledTimes(18);
  expect(resolvePsbSessionId).toHaveBeenLastCalledWith('local-task', expect.any(Function));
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
  }, async () => psbId);

  const oldRead = test.call(channels.getSession, 'local-task');
  const rejected = expect(oldRead).rejects.toThrow('PSB_COLLAB_REQUEST_FAILED');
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
  }, async () => psbId);

  const oldWrite = test.call(channels.setInviteLink, 'local-task', true);
  const rejected = expect(oldWrite).rejects.toThrow('PSB_COLLAB_REQUEST_FAILED');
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
    return 'task';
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
    if (localId !== 'second-local-task') return 'old';
    const capturedId = secondPsbId;
    capturedSecond();
    return capturedId;
  });

  const first = test.call(channels.setInviteLink, 'first-local-task', true);
  await vi.waitFor(() => expect(firstWrite).toBeTypeOf('function'));
  const second = test.call(channels.setInviteLink, 'second-local-task', false);
  const rejected = expect(second).rejects.toThrow('PSB_COLLAB_REQUEST_FAILED');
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
