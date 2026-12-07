import { afterEach, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createCollabInvitePoller, createMekaPsbCollabClient } from '../mekaPsbCollabClient.js';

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
afterEach(() => vi.useRealTimers());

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
  await expect(client.removeCollaborator('task', 2)).resolves.toBeUndefined();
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
  await expect(client.listPeople()).rejects.toThrow('PSB_UNAUTHORIZED');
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
  await expect(client.inviteMembers('task', [2], { jiraKey: 'ABC-1' })).rejects.toThrow('PSB_UNAVAILABLE');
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

it('backs off, collapses unchanged polls and aborts on account change', async () => {
  vi.useFakeTimers();
  let ready = true;
  let changed!: () => void;
  const unsubscribe = vi.fn();
  const receive = vi.fn();
  let active: AbortSignal | undefined;
  const list = vi.fn<(signal?: AbortSignal) => Promise<typeof pending[]>>()
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce([pending]).mockResolvedValueOnce([pending])
    .mockImplementation(signal => { active = signal; return new Promise(() => {}); });
  const stop = createCollabInvitePoller({ isCurrent: () => ready, listPendingInvites: list }, receive,
    listener => { changed = listener; return unsubscribe; });
  await vi.advanceTimersByTimeAsync(9999);
  expect(list).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10001);
  expect(list).toHaveBeenCalledTimes(4);
  expect(receive).toHaveBeenCalledExactlyOnceWith([pending]);
  ready = false;
  changed();
  expect(active?.aborted).toBe(true);
  stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(list).toHaveBeenCalledTimes(4);
});
