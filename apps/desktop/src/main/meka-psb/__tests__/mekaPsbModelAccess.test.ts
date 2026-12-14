import { expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { readMekaPsbModelScope, requestMekaPsbWithRefresh, type MekaPsbModelAccessDeps } from '../mekaPsbModelAccess.js';

const origin = 'https://psb.example.invalid';
const workspace = { membershipId: 'member', audience: 'org:meka-workspace' };
const legacy = { membershipId: 'member', audience: 'org:meka-submit' };
const people = '/api/people?discipline=program';
const jira = '/api/submissions/jira/issues?q=SAGA';

function fixture() {
  const auth = { isAuthenticated: true, dataOwnerId: 'owner', ownerGeneration: 1,
    user: { id: 'member', orgSlug: 'org', membershipKind: 'org' } } as AuthState;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: {} }));
  const getToken = vi.fn<MekaPsbModelAccessDeps['tokens']['getToken']>(async () => 'workspace-token');
  const invalidate = vi.fn<MekaPsbModelAccessDeps['tokens']['invalidate']>();
  const deps = { getAuthState: () => auth, getPsbOrigin: () => origin, isOwnerTransitioning: () => false,
    tokens: { getToken, invalidate }, fetch };
  const scope = readMekaPsbModelScope(deps);
  if (!('key' in scope)) throw new Error('Expected an authenticated PSB test fixture');
  const controller = new AbortController();
  return { auth, fetch, getToken, invalidate, controller, request: (path: string, body?: string) =>
    requestMekaPsbWithRefresh(deps, scope, new URL(path, origin), controller.signal, () => {}, body) };
}

it.each([
  [people, undefined], [jira, undefined], ['/api/auto-review/runs', undefined], ['/api/auto-review/runs/batch', '{}'],
] as const)('uses the workspace audience for %s with body %s', async (path, body) => {
  const { request, fetch, getToken } = fixture();
  await expect(request(path, body)).resolves.toMatchObject({ ok: true });
  expect(getToken).toHaveBeenCalledExactlyOnceWith(workspace);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(path, origin), expect.objectContaining({
    method: body === undefined ? 'GET' : 'POST', body, headers: expect.objectContaining({ Authorization: 'Bearer workspace-token' }),
  }));
});

it.each([people, jira])('accepts the existing legacy picker connection if workspace token issuance fails for %s', async path => {
  const { request, fetch, getToken } = fixture();
  getToken.mockRejectedValueOnce(new Error('Workspace connection missing')).mockResolvedValueOnce('legacy-token');
  await expect(request(path)).resolves.toMatchObject({ ok: true });
  expect(getToken.mock.calls).toEqual([[workspace], [legacy]]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL(path, origin),
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer legacy-token' }) }));
});

it('keeps the legacy audience for other PSB routes', async () => {
  const { request, getToken } = fixture();
  await expect(request('/api/collab/sessions')).resolves.toMatchObject({ ok: true });
  expect(getToken).toHaveBeenCalledExactlyOnceWith(legacy);
});

it('refreshes a rejected picker token using the same audience and trace ID', async () => {
  const { request, fetch, getToken, invalidate } = fixture();
  getToken.mockResolvedValueOnce('expired-token');
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(request(jira)).resolves.toMatchObject({ ok: true });
  expect(getToken.mock.calls).toEqual([[workspace], [workspace]]);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith({ ...workspace, expectedToken: 'expired-token' });
  const traceIds = fetch.mock.calls.map(([, options]) => new Headers(options?.headers).get('X-Meka-Trace-Id'));
  expect(traceIds[0]).toMatch(/^mk-[a-f0-9]{16}$/u);
  expect(traceIds[1]).toBe(traceIds[0]);
});

it('returns a forbidden picker response without requesting a legacy token', async () => {
  const { request, fetch, getToken } = fixture();
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(request(people)).resolves.toMatchObject({ status: 403 });
  expect(getToken).toHaveBeenCalledExactlyOnceWith(workspace);
});

it('does not retry a review write with legacy credentials when workspace issuance fails', async () => {
  const { request, fetch, getToken } = fixture();
  getToken.mockRejectedValueOnce(new Error('Workspace connection missing'));
  await expect(request('/api/auto-review/runs/batch', '{}')).resolves.toBeNull();
  expect(getToken).toHaveBeenCalledExactlyOnceWith(workspace);
  expect(fetch).not.toHaveBeenCalled();
});

it('checks the account boundary before attempting the legacy picker connection', async () => {
  const { auth, request, fetch, getToken } = fixture();
  getToken.mockImplementationOnce(async () => {
    auth.ownerGeneration++;
    throw new Error('Workspace connection missing');
  });
  await expect(request(people)).rejects.toThrow('PSB account changed');
  expect(getToken).toHaveBeenCalledExactlyOnceWith(workspace);
  expect(fetch).not.toHaveBeenCalled();
});
