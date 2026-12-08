import { afterEach, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createCollabInviteSync, createMekaPsbCollabClient } from '../mekaPsbCollabClient.js';

const origin = 'https://psb.example.invalid';
const pending = { id: 'invite-1', sessionId: 'task', inviterId: 1, userId: 2, status: 'pending' as const };
const inviteUrl = origin + '/invite#token=fixture';
const data = (value: unknown) => Response.json({ data: value });
function setup() {
  let generation = 1;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const tokens = { getToken: vi.fn(async () => 'fixture-bearer'), invalidate: vi.fn() };
  const deps = { getAuthState: () => ({ mode: 'cloud', isAuthenticated: true, dataOwnerId: 'owner', ownerGeneration: generation,
    user: { id: 'member', orgSlug: 'org', membershipKind: 'org' } }) as AuthState, getPsbOrigin: () => origin,
    isOwnerTransitioning: () => false, tokens, fetch };
  return { deps, client: createMekaPsbCollabClient(deps), fetch, tokens, switchOwner: () => { generation++; } };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('uses the PSB routes and response envelopes', async () => {
  const { fetch, client, tokens } = setup();
  const people = [{ id: 1, name: 'Design', email: 'first@example.invalid', disciplines: ['Art'], subject: 'private' }, { id: 2, name: 'Sam', email: '' }];
  for (const response of [{ items: people }, { sessionId: 'task', collaborators: [1], linkJoinEnabled: true },
    [pending], { linkJoinEnabled: true, inviteUrl }, [pending], { ...pending, status: 'declined' }, { sessionId: 'task', userId: 2 }]) fetch.mockResolvedValueOnce(data(response));
  expect(await client.listPeople(' ART ')).toEqual([{ id: 1, name: 'Design', email: 'first@example.invalid', disciplines: ['Art'] }]);
  expect(await client.getSessionCollab('task')).toEqual({ sessionId: 'task', collaborators: [1], linkJoinEnabled: true });
  expect(await client.inviteMembers('task', [2, 2])).toEqual([pending]);
  expect(await client.setInviteLink('task', true)).toEqual({ enabled: true, inviteUrl });
  expect(await client.listPendingInvites()).toEqual([pending]);
  expect(await client.respondInvite('invite-1', 'decline')).toMatchObject({ status: 'declined' });
  expect(await client.joinByInviteLink('fixture')).toEqual({ sessionId: 'task', userId: 2 });
  expect(tokens.getToken).toHaveBeenCalledWith({ membershipId: 'member', audience: expect.stringMatching(/^org:/) });
  expect(fetch.mock.calls.map(([url, init]) => {
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-bearer');
    expect(init).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    return [new URL(String(url)).pathname, init?.method, init?.body && JSON.parse(String(init.body))];
  })).toEqual([
    ['/api/people', 'GET', undefined], ['/api/collab/sessions/task', 'GET', undefined],
    ['/api/collab/sessions/task/invites', 'POST', { userIds: [2] }],
    ['/api/collab/sessions/task/invite-link', 'PATCH', { linkJoinEnabled: true }],
    ['/api/collab/invites/pending', 'GET', undefined], ['/api/collab/invites/invite-1/respond', 'POST', { response: 'decline' }],
    ['/api/collab/invite-links/fixture/join', 'POST', undefined],
  ]);
});

it('sends a bodyless same-origin DELETE and binds the receipt to the removed collaborator', async () => {
  const { client, fetch } = setup();
  fetch.mockResolvedValueOnce(data({ sessionId: 'task', personId: 2 }));
  await expect(client.removeCollaborator('task', 2)).resolves.toEqual({});
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe(origin + '/api/collab/sessions/task/collaborators/2');
  expect(init).toMatchObject({ method: 'DELETE', redirect: 'manual', credentials: 'omit' });
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-bearer');
  expect(init?.body).toBeUndefined();
  fetch.mockResolvedValueOnce(data({ sessionId: 'other', personId: 2 }));
  await expect(client.removeCollaborator('task', 2)).rejects.toThrow('PSB_INVALID_RESPONSE');
  fetch.mockResolvedValueOnce(data({ sessionId: 'task', personId: 3 }));
  await expect(client.removeCollaborator('task', 2)).rejects.toThrow('PSB_INVALID_RESPONSE');
  await expect(client.removeCollaborator('task', -1)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('sends bridge data only on the matching PSB request and checks the member binding receipt', async () => {
  const { client, fetch } = setup();
  fetch.mockResolvedValueOnce(data([pending]))
    .mockResolvedValueOnce(data({ linkJoinEnabled: true, inviteUrl }))
    .mockResolvedValueOnce(data({ ...pending, status: 'accepted', sharedTaskId: 'shared', sharedTaskInvitation: 'fixture-ticket' }))
    .mockResolvedValueOnce(data({ ok: true, sessionId: 'task', sharedTaskId: 'shared', memberId: 'member' }))
    .mockResolvedValueOnce(data({ sessionId: 'task', personId: 2, sharedTaskId: 'shared', sharedTaskMemberId: 'member' }));
  await client.inviteMembers('task', [2], { sharedTaskId: 'shared', sharedTaskInvitations: { '2': 'fixture-ticket' } });
  await client.setInviteLink('task', true, { sharedTaskId: 'shared' });
  await expect(client.respondInvite('invite-1', 'accept')).resolves.toMatchObject({ sharedTaskId: 'shared', sharedTaskInvitation: 'fixture-ticket' });
  await client.bindSharedTaskMember('task', 'shared', 'member');
  await expect(client.removeCollaborator('task', 2)).resolves.toEqual({ sharedTaskId: 'shared', sharedTaskMemberId: 'member' });
  expect(fetch.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.body && JSON.parse(String(init.body))])).toEqual([
    ['/api/collab/sessions/task/invites', { userIds: [2], sharedTaskId: 'shared', sharedTaskInvitations: { '2': 'fixture-ticket' } }],
    ['/api/collab/sessions/task/invite-link', { linkJoinEnabled: true, sharedTaskId: 'shared' }],
    ['/api/collab/invites/invite-1/respond', { response: 'accept' }],
    ['/api/collab/sessions/task/shared-task-member', { sharedTaskId: 'shared', memberId: 'member' }],
    ['/api/collab/sessions/task/collaborators/2', undefined],
  ]);
  fetch.mockResolvedValueOnce(data({ ...pending, status: 'accepted', sharedTaskInvitation: 's'.repeat(8193) }));
  await expect(client.respondInvite('invite-1', 'accept')).rejects.toThrow(/^PSB_INVALID_RESPONSE$/);
});

it('uses the Collab V2 wire shapes and rejects a summary for an unrequested session', async () => {
  const { client, fetch } = setup();
  const enabled = { sessionId: 'task', accessMode: 'free' };
  const row = { accessMode: 'free', memberCount: 2 };
  fetch.mockResolvedValueOnce(data({ ...enabled, collaborators: [2], ownerId: 2, currentUser: 2, linkJoinEnabled: false }))
    .mockResolvedValueOnce(data(enabled)).mockResolvedValueOnce(data(enabled))
    .mockResolvedValueOnce(data({ sessionId: 'task', ok: true }))
    .mockResolvedValueOnce(data({ items: { task: row } })).mockResolvedValueOnce(data({ items: { other: row } }));
  await expect(client.getSessionCollab('task')).resolves.toMatchObject({ accessMode: 'free', isOwner: true });
  await client.registerLocalSession('task', { accessMode: 'free' });
  await client.setAccessMode('task', 'free');
  await client.leaveSession('task');
  await expect(client.getSessionsSummary(['task', 'task'])).resolves.toEqual(new Map([['task', row]]));
  await expect(client.getSessionsSummary(['task'])).rejects.toThrow('PSB_INVALID_RESPONSE');
  expect(fetch.mock.calls.slice(1, 5).map(([url, init]) => [new URL(String(url)).pathname, init?.method, init?.body])).toEqual([
    ['/api/collab/sessions/task/register', 'POST', '{"accessMode":"free"}'],
    ['/api/collab/sessions/task/access-mode', 'PATCH', '{"accessMode":"free"}'],
    ['/api/collab/sessions/task/leave', 'POST', undefined],
    ['/api/collab/sessions/summary', 'POST', '{"sessionIds":["task"]}'],
  ]);
  fetch.mockResolvedValueOnce(Response.json({ error: { details: { code: 'COLLAB_SESSION_OFF' } } }, { status: 403 }));
  await expect(client.getSessionCollab('task')).rejects.toMatchObject({ code: 'PSB_COLLAB_SESSION_OFF' });
});

it('parses bounded access and membership SSE frames with a split delimiter', async () => {
  const { client, fetch } = setup();
  const encoder = new TextEncoder();
  fetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) {
    stream.enqueue(encoder.encode('event: session.access_changed\r'));
    stream.enqueue(encoder.encode('\ndata: {"sessionId":"task","accessMode":"off","memberCount":1}\r\n\r\n'));
    stream.enqueue(encoder.encode('event: session.members_changed\ndata: invalid\n\nevent: session.members_changed\ndata: {"sessionId":"task","accessMode":"free","memberCount":2,"personId":5}\n\n'));
    stream.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } }));
  const onSession = vi.fn();
  await client.streamInviteChanges(new AbortController().signal, vi.fn(), vi.fn(), onSession);
  expect(onSession.mock.calls).toEqual([
    [{ sessionId: 'task', accessMode: 'off', memberCount: 1, reason: 'access_changed' }],
    [{ sessionId: 'task', accessMode: 'free', memberCount: 2, reason: 'members_changed' }],
  ]);
});

it('rejects invalid paths, redirects, uncorrelated responses and off-origin links', async () => {
  const { client, fetch, tokens } = setup();
  await expect(client.getSessionCollab('..')).rejects.toThrow();
  await expect(client.joinByInviteLink('../another')).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.redirect('https://other.example.invalid/api/people'));
  await expect(client.listPeople()).rejects.toThrow('PSB_REDIRECT');
  fetch.mockResolvedValueOnce(data({ sessionId: 'other', collaborators: [], linkJoinEnabled: false }));
  await expect(client.getSessionCollab('task')).rejects.toThrow('PSB_INVALID_RESPONSE');
  fetch.mockResolvedValueOnce(data({ linkJoinEnabled: true, inviteUrl: 'https://other.example.invalid/token' }));
  await expect(client.setInviteLink('task', true)).rejects.toThrow('PSB_INVALID_RESPONSE');
  fetch.mockResolvedValueOnce(new Response('', { status: 401 }));
  await expect(client.listPeople()).rejects.toMatchObject({ code: 'PSB_COLLAB_UNAUTHORIZED' });
  expect(tokens.invalidate).toHaveBeenCalledWith(expect.objectContaining({ expectedToken: 'fixture-bearer' }));
});

it('falls back only when PSB explicitly rejects optional invitation metadata before admission', async () => {
  const { client, fetch } = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'BAD_REQUEST', details: [
    "<query>: Unrecognized key(s) in object: 'sessionTitle', 'jiraKey'",
  ] } }, { status: 400 })).mockResolvedValueOnce(data([pending]));
  await expect(client.inviteMembers('task', [2], { sessionTitle: 'Review', jiraKey: 'ABC-1' })).resolves.toEqual([pending]);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { userIds: [2], sessionTitle: 'Review', jiraKey: 'ABC-1' }, { userIds: [2] },
  ]);
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'BAD_REQUEST' } }, { status: 400 }));
  await expect(client.inviteMembers('task', [2], { jiraKey: 'ABC-1' })).rejects.toThrow('PSB_COLLAB_UNAVAILABLE');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('fences signing and delivery across account changes and supports cancellation', async () => {
  const first = setup();
  let issue!: (token: string) => void;
  first.tokens.getToken.mockImplementationOnce(() => new Promise(resolve => { issue = resolve; }));
  const result = first.client.listPeople();
  first.switchOwner();
  issue('old-token');
  await expect(result).rejects.toThrow('PSB_SCOPE_CHANGED');
  expect(first.fetch).not.toHaveBeenCalled();
  expect(() => createMekaPsbCollabClient(first.deps, 'obsolete')).toThrow('PSB_SCOPE_CHANGED');
  const second = setup();
  const abort = new AbortController();
  second.fetch.mockImplementationOnce(async () => { abort.abort(); return data([pending]); });
  await expect(second.client.listPendingInvites(abort.signal)).rejects.toThrow('PSB_REQUEST_CANCELLED');
  second.fetch.mockImplementationOnce(async () => { second.switchOwner(); return data([pending]); });
  await expect(second.client.listPendingInvites()).rejects.toThrow('PSB_SCOPE_CHANGED');
});

it.each([
  [404, { error: { details: { code: 'COLLAB_SESSION_UNINITIALIZED' } } }, 'PSB_COLLAB_UNINITIALIZED'],
  [404, { error: { code: 'COLLAB_SESSION_UNINITIALIZED' } }, 'PSB_COLLAB_NOT_FOUND'],
  [403, {}, 'PSB_COLLAB_FORBIDDEN'],
  [401, {}, 'PSB_COLLAB_UNAUTHORIZED'],
  [503, {}, 'PSB_COLLAB_UNAVAILABLE'],
] as const)('maps a collaboration HTTP %s response to its safe structured error', async (status, body, code) => {
  const { client, fetch } = setup();
  fetch.mockResolvedValueOnce(Response.json(body, { status }));
  await expect(client.getSessionCollab('task')).rejects.toMatchObject({ code });
});

it('classifies network and timeout failures as unavailable', async () => {
  const { client, fetch } = setup();
  fetch.mockRejectedValueOnce(new TypeError('network error'));
  await expect(client.getSessionCollab('task')).rejects.toMatchObject({ code: 'PSB_COLLAB_UNAVAILABLE' });
  const expired = AbortSignal.abort();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expired);
  await expect(client.getSessionCollab('task')).rejects.toMatchObject({ code: 'PSB_COLLAB_UNAVAILABLE' });
});

it('decodes an explicit owner, accepts legacy collaborator entries and correlates registration receipts', async () => {
  const { client, fetch } = setup();
  fetch.mockResolvedValueOnce(data({ sessionId: 'task', ownerId: 2, collaborators: [1, { personId: 2 }], linkJoinEnabled: false }));
  await expect(client.getSessionCollab('task')).resolves.toMatchObject({ ownerId: 2, collaborators: [1, 2] });
  fetch.mockResolvedValueOnce(data({ sessionId: 'task' }));
  await expect(client.registerLocalSession('task', { sessionTitle: 'Review', jiraKey: 'ABC-1' })).resolves.toBeUndefined();
  expect(fetch).toHaveBeenLastCalledWith(new URL(origin + '/api/collab/sessions/task/register'), expect.objectContaining({
    method: 'POST', body: '{"sessionTitle":"Review","jiraKey":"ABC-1"}',
  }));
  fetch.mockResolvedValueOnce(data({ sessionId: 'other' }));
  await expect(client.registerLocalSession('task')).rejects.toThrow('PSB_INVALID_RESPONSE');
});

it('starts with a snapshot, coalesces SSE invalidations and reconciles at 60 seconds', async () => {
  vi.useFakeTimers();
  const { client, fetch } = setup();
  let pipe!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ start: controller => { pipe = controller; }, cancel: cancelled });
  let rows: unknown[] = [];
  fetch.mockImplementation(async url => String(url).endsWith('/pending') ? data(rows) :
    new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }));
  const receive = vi.fn();
  const stop = createCollabInviteSync(client, receive);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/api/collab/invites/pending', '/api/collab/invites/stream',
  ]);
  const init = fetch.mock.calls[1][1];
  expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
  expect(new Headers(init?.headers).get('Accept')).toBe('text/event-stream');
  expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-bearer');
  await vi.advanceTimersByTimeAsync(200);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(receive).toHaveBeenCalledExactlyOnceWith([]);
  const write = (text: string) => pipe.enqueue(new TextEncoder().encode(text));
  rows = [pending];
  write(': ready\r\nevent: invite.cre');
  write('ated\r\ndata: {}\r\n\r');
  write('\nevent: invite.updated\ndata: {}\n\n: heartbeat\n\n');
  await vi.advanceTimersByTimeAsync(200);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(receive.mock.calls).toEqual([[[]], [[pending]]]);
  rows = [];
  await vi.advanceTimersByTimeAsync(59_599);
  expect(fetch).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(receive).toHaveBeenLastCalledWith([]);
  stop();
  expect(init?.signal?.aborted).toBe(true);
  expect(cancelled).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it.each([404, 405, 200])('falls back to a 15 second reconciliation when SSE is unsupported (%s)', async status => {
  vi.useFakeTimers();
  const { client, fetch } = setup();
  fetch.mockImplementation(async url => String(url).endsWith('/pending') ? data([]) :
    new Response('old server', { status, headers: { 'content-type': 'text/plain' } }));
  const receive = vi.fn();
  const stop = createCollabInviteSync(client, receive);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(15_001);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(receive).toHaveBeenCalledExactlyOnceWith([]);
  stop();
});

it('reconnects transient disconnections with exponential backoff and jitter', async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.75);
  const streamInviteChanges = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('disconnected')
    .mockResolvedValue('unsupported');
  const stop = createCollabInviteSync({ isCurrent: () => true, listPendingInvites: async () => [],
    streamInviteChanges }, vi.fn());
  await vi.advanceTimersByTimeAsync(1_124);
  expect(streamInviteChanges).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(streamInviteChanges).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2_249);
  expect(streamInviteChanges).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(streamInviteChanges).toHaveBeenCalledTimes(3);
  stop();
});
