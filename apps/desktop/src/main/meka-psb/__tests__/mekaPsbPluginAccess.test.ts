import { describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createMekaPsbPluginAccess } from '../mekaPsbPluginAccess.js';

const mekaId = '_root__meka-submit';
const mekaDevId = '_root__meka-dev-meka-submit-1a2b3c4d';
const mekaDevPluginSlug = 'meka-dev-meka-submit-1a2b3c4d';
const mekaOrigin = 'https://psb-test.example.test';
const mekaToken = 'synthetic-connection-token';
const mekaDetail = {
  type: 'host-request', kind: 'meka-psb', operation: 'submissions.detail', callId: 'call-1', jiraKey: 'SAGA-123',
};
const mekaCapabilities = {
  type: 'host-request', kind: 'meka-psb', operation: 'submissions.capabilities', callId: 'call-1',
};

function mekaAccessFixture(instanceId = mekaId) {
  const auth = {
    isAuthenticated: true, dataOwnerId: 'owner-1', ownerGeneration: 1,
    user: { id: 'membership-1', orgSlug: 'test-org', membershipKind: 'org' },
  } as AuthState;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const tokens = { getToken: vi.fn(async () => mekaToken), invalidate: vi.fn() };
  const modelCall = new AbortController();
  let clock = 0;
  const deps = {
    fetch, tokens, getAuthState: () => auth, getPsbOrigin: () => mekaOrigin, isOwnerTransitioning: () => false,
    captureInstallation: vi.fn((id: string) => id === instanceId ? () => {} : null),
    resolvePluginAuthorization: vi.fn(() => ({
      membershipId: 'membership-1', audience: 'test-org:meka-submit', pluginSlug: 'meka-submit',
      allowedHosts: ['psb-test.example.test'],
    })),
    getModelCallSignal: vi.fn((id: string, callId: string): AbortSignal | null =>
      id === instanceId && callId === 'call-1' ? modelCall.signal : null),
    now: () => clock,
  };
  return { auth, deps, access: createMekaPsbPluginAccess(deps), advance: () => { clock += 60_001; } };
}

describe('Meka PSB Host plugin read', () => {
  it('uses the deployment and current approved audience only for the exact GET routes', async () => {
    const { access, deps } = mekaAccessFixture();
    const capabilities = { jira: {}, gitlab: {}, p4: {}, syncEnabled: false };
    const detail = { jiraKey: 'SAGA-123', artifacts: [{ reviewers: ['reviewer@example.test'] }] };
    deps.fetch.mockResolvedValueOnce(Response.json({ data: capabilities })).mockResolvedValueOnce(Response.json({ data: detail }));
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaCapabilities, () => true)).toEqual({ ok: true, status: 200, data: capabilities });
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toEqual({ ok: true, status: 200, data: detail });
    expect(deps.tokens.getToken).toHaveBeenCalledWith({ membershipId: 'membership-1', audience: 'test-org:meka-submit' });
    expect(deps.fetch.mock.calls.map(([url, init]) => [String(url), init?.method, init?.redirect, new Headers(init?.headers).get('authorization')])).toEqual([
      [mekaOrigin + '/api/submissions/capabilities', 'GET', 'manual', 'Bearer ' + mekaToken],
      [mekaOrigin + '/api/submissions/SAGA-123', 'GET', 'manual', 'Bearer ' + mekaToken],
    ]);
  });

  it('reads a Meka dev install whose physical pluginSlug is the derived runtime id', async () => {
    const { access, deps } = mekaAccessFixture(mekaDevId);
    // Dev-channel installs resolve `pluginSlug` to the physical `meka-dev-*` runtime id while
    // the audience is still the logical `<orgSlug>:meka-submit`; the read must behave like a
    // market install (same fixed route, same Connection audience), not be denied.
    deps.resolvePluginAuthorization.mockReturnValue({
      membershipId: 'membership-1', audience: 'test-org:meka-submit', pluginSlug: mekaDevPluginSlug,
      allowedHosts: ['psb-test.example.test'],
    });
    const detail = { jiraKey: 'SAGA-123', artifacts: [{ reviewers: ['reviewer@example.test'] }] };
    deps.fetch.mockResolvedValueOnce(Response.json({ data: detail }));
    expect(await access.handleMekaPsbPluginRead(mekaDevId, mekaDetail, () => true)).toEqual({ ok: true, status: 200, data: detail });
    expect(deps.tokens.getToken).toHaveBeenCalledWith({ membershipId: 'membership-1', audience: 'test-org:meka-submit' });
    expect(deps.fetch.mock.calls.map(([url, init]) =>
      [String(url), init?.method, new Headers(init?.headers).get('authorization')])).toEqual([
      [mekaOrigin + '/api/submissions/SAGA-123', 'GET', 'Bearer ' + mekaToken],
    ]);
  });

  it('denies impostors, stale senders, wrong memberships and missing authenticated call context before token issuance', async () => {
    const { access, deps } = mekaAccessFixture();
    const denied = { ok: false, errorCode: 'PERMISSION_DENIED' };
    expect(await access.handleMekaPsbPluginRead('_root__copied-plugin', mekaDetail, () => true)).toEqual(denied);
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => false)).toEqual(denied);
    expect(await access.handleMekaPsbPluginRead(mekaId, { ...mekaDetail, callId: 'stale-card' }, () => true)).toEqual(denied);
    deps.resolvePluginAuthorization.mockImplementationOnce(() => ({
      membershipId: 'membership-2', audience: 'test-org:meka-submit', pluginSlug: 'meka-submit', allowedHosts: ['psb-test.example.test'],
    }));
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toEqual(denied);
    // The logical plugin identity is carried by the audience; any other logical slug is denied.
    deps.resolvePluginAuthorization.mockImplementationOnce(() => ({
      membershipId: 'membership-1', audience: 'test-org:other-plugin', pluginSlug: 'meka-submit', allowedHosts: ['psb-test.example.test'],
    }));
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toEqual(denied);
    expect(deps.tokens.getToken).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { ...mekaDetail, jiraKey: 'SAGA-123/refresh' },
    { ...mekaDetail, jiraKey: 'SAGA-123%2F..' },
    { ...mekaDetail, headers: { Authorization: 'caller value' } },
    { ...mekaCapabilities, operation: 'model-supply.credential' },
  ])('rejects an untyped operation or caller-controlled HTTP input', async raw => {
    const { access, deps } = mekaAccessFixture();
    expect(await access.handleMekaPsbPluginRead(mekaId, raw, () => true)).toEqual({ ok: false, errorCode: 'INVALID_PARAMS' });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('requires a fresh Host-authenticated card action and drops an old-owner response', async () => {
    const { access, auth, deps, advance } = mekaAccessFixture();
    const card = { ...mekaDetail, callId: 'card-spawn' };
    access.noteAuthenticatedMekaCardAction(mekaId, ['card-original', card.callId], () => {});
    deps.fetch.mockResolvedValueOnce(Response.json({ data: { jiraKey: card.jiraKey, artifacts: [] } }));
    expect(await access.handleMekaPsbPluginRead(mekaId, card, () => true)).toMatchObject({ ok: true });
    advance();
    expect(await access.handleMekaPsbPluginRead(mekaId, card, () => true)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    deps.fetch.mockImplementationOnce(async () => {
      auth.ownerGeneration += 1;
      return Response.json({ data: { jiraKey: card.jiraKey, artifacts: [] } });
    });
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
  });

  it.each([
    () => Response.redirect('https://other.example.test'),
    () => Response.json({ data: { jiraKey: 'OTHER-123', artifacts: [] } }),
    () => Response.json({ data: { jiraKey: 'SAGA-123', artifacts: [], secret: mekaToken } }),
    () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    () => Response.json({ data: 'x'.repeat(1_048_576) }),
  ])('rejects redirects, malformed data, oversize data and credential echoes', async response => {
    const { access, deps } = mekaAccessFixture();
    deps.fetch.mockResolvedValueOnce(response());
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toEqual({ ok: false, errorCode: 'INVALID_RESPONSE' });
    expect(deps.fetch).toHaveBeenCalledTimes(1);
  });

  it('preserves known PSB error codes without returning messages, headers or details', async () => {
    const { access, deps } = mekaAccessFixture();
    deps.fetch.mockResolvedValueOnce(Response.json({ error: { code: 'AUTH_EXPIRED', details: mekaToken } }, { status: 401 }));
    expect(await access.handleMekaPsbPluginRead(mekaId, mekaDetail, () => true)).toEqual({
      ok: false, errorCode: 'UNAVAILABLE', status: 401, psbCode: 'AUTH_EXPIRED',
    });
    expect(deps.tokens.invalidate).toHaveBeenCalledWith({ membershipId: 'membership-1', audience: 'test-org:meka-submit' });
    expect(deps.fetch).toHaveBeenCalledTimes(1);
  });
});
