import { describe, expect, it, vi } from 'vitest';
import { createSharedMekaReview, disposeSharedMekaReviewServices, readSharedMekaReviewProxy, SHARED_MEKA_REVIEW_PROXY_OP, type SharedMekaReviewProxyAction } from '../sharedMekaReview';
import { createMekaReviewSubmitService } from '../../meka-psb/mekaReviewSubmitService';
import { authorizeSharedReviewRegistration, readSharedReviewCall, withSharedReviewCall, type PluginPageCall } from '../pluginPageCall';

const first = { peer: 'guest-a:device', accountId: 'guest-a', memberId: 'a', sharedTaskId: 'shared', sessionId: 'task' };
const request = (action: SharedMekaReviewProxyAction, input: object) => {
  const parsed = readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action, input });
  if (!parsed) throw new Error('Invalid review fixture');
  return parsed;
};

function activeSearchService(current: () => boolean, started: () => void, aborted = () => {}) {
  return createMekaReviewSubmitService({
    scopeKey: () => current() ? 'owner' : null,
    readOrigin: async () => ({ projectKey: 'PSBQA', originScope: { kind: 'local_session' } }),
    collectCandidateWorkspaces: async () => null,
    scanCandidateChanges: async () => null,
    readCandidateDiff: async () => ({ diff: '' }),
    scopeAnalyzerDeps: () => ({ loadRecentSessionSummary: async () => '', requestAuxiliaryText: async () => null }),
    notifySubmitted: () => {},
    request: async (_route, { signal }) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted(); reject(signal.reason); }, { once: true });
      started();
    }),
  });
}

describe('shared native workspace review', () => {
  it.each(['free', 'exclusive'] as const)('requires explicit restore approval intent in %s mode', async mode => {
    const create = vi.fn(async (current: () => boolean) => activeSearchService(current, () => {}));
    const invoke = vi.fn(async () => ({}));
    const review = createSharedMekaReview({ create, invoke, authorize: async (_, current) => current, audit: vi.fn() });
    const scope = { ...first, isCurrent: () => true, collabAccessMode: () => mode };
    const input = { sessionId: first.sessionId, runId: 'run-1', clNumber: 42 };
    await expect(review(scope, request('unshelve-review', input))).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
    expect(create).not.toHaveBeenCalled();
    await review(scope, request('unshelve-review', { ...input, ownerApprovalRequested: true }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'unshelve-review', { ...input, ownerApprovalRequested: true });
    disposeSharedMekaReviewServices({ peer: first.peer });
  });
  it('requires explicit guest intent before a host-log request reaches the service', async () => {
    const create = vi.fn(async (current: () => boolean) => activeSearchService(current, () => {}));
    const invoke = vi.fn(async () => ({}));
    const review = createSharedMekaReview({ create, invoke, authorize: async (_, current) => current, audit: vi.fn() });
    const scope = { ...first, isCurrent: () => true, collabAccessMode: () => 'exclusive' as const };
    const input = { sessionId: first.sessionId, includeLogs: true };
    await expect(review(scope, request('diagnose', input))).rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
    expect(create).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    await review(scope, request('diagnose', { ...input, ownerApprovalRequested: true }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'diagnose', { ...input, ownerApprovalRequested: true });
    disposeSharedMekaReviewServices({ peer: first.peer });
  });

  it('isolates active requests by verified peer and invalidates the concurrent operation after approval changes', async () => {
    let started = Promise.withResolvers<void>();
    let revision = 1;
    const create = vi.fn(async (current: () => boolean) => activeSearchService(current, () => started.resolve()));
    const review = createSharedMekaReview({
      authorize: async (_sessionId, current) => {
        const approved = revision;
        return () => current() && revision === approved;
      },
      create,
      invoke(service, action) {
        if (action === 'availability') return service.availability({ sessionId: 'task' });
        if (action === 'cancel') return service.cancel({ requestId: 'active' });
        return service.searchJira({ requestId: 'active' });
      },
      audit: vi.fn(),
    });
    const requester = { ...first, isCurrent: () => true };
    const other = { ...requester, peer: 'guest-b:device', accountId: 'guest-b', memberId: 'b' };
    const cancel = request('cancel', { requestId: 'active' });
    const search = request('search-jira', { requestId: 'active', sessionId: 'task' });
    const availability = request('availability', { sessionId: 'task' });
    const pending = review(requester, search);
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    await expect(review(other, cancel)).resolves.toEqual({ cancelled: false });
    expect(create).toHaveBeenCalledOnce();
    await expect(review(requester, cancel)).resolves.toEqual({ cancelled: true });
    await rejected;

    started = Promise.withResolvers<void>();
    const stale = review(requester, search);
    const denied = expect(stale).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    revision += 1;
    await expect(review(requester, availability)).resolves.toEqual({ available: true });
    await denied;
    expect(create).toHaveBeenCalledTimes(2);
    disposeSharedMekaReviewServices({ peer: first.peer });
  });

  it.each(['peer disconnect', 'session access revoke'])('disposes only the matching active service immediately on %s', async event => {
    const requester = { ...first, isCurrent: () => true };
    const other = { ...requester, peer: 'guest-b:device', accountId: 'guest-b', memberId: 'b',
      sessionId: event === 'peer disconnect' ? requester.sessionId : 'other-task' };
    const started = Promise.withResolvers<void>();
    const otherStarted = Promise.withResolvers<void>();
    const aborted = vi.fn();
    const otherAborted = vi.fn();
    const create = vi.fn<(current: () => boolean) => Promise<ReturnType<typeof activeSearchService>>>()
      .mockImplementationOnce(async current => activeSearchService(current, started.resolve, aborted))
      .mockImplementationOnce(async current => activeSearchService(current, otherStarted.resolve, otherAborted));
    const review = createSharedMekaReview({
      authorize: async (_sessionId, current) => current,
      create,
      invoke: service => service.searchJira({ requestId: 'active' }),
      audit: vi.fn(),
    });
    const search = (sessionId: string) => request('search-jira', { requestId: 'active', sessionId });
    const pending = expect(review(requester, search(requester.sessionId))).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    const otherPending = expect(review(other, search(other.sessionId))).rejects.toMatchObject({ name: 'AbortError' });
    await otherStarted.promise;
    try {
      disposeSharedMekaReviewServices(event === 'peer disconnect' ? { peer: requester.peer } : { sessionId: requester.sessionId });
      expect(aborted).toHaveBeenCalledOnce();
      expect(otherAborted).not.toHaveBeenCalled();
      await pending;
    } finally {
      disposeSharedMekaReviewServices({ peer: requester.peer });
      disposeSharedMekaReviewServices({ peer: other.peer });
      await otherPending;
    }
  });

  it('disposes a service that finishes creating after the peer disconnects', async () => {
    const creating = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<ReturnType<typeof activeSearchService>>();
    const service = activeSearchService(() => true, () => {});
    const dispose = vi.spyOn(service, 'dispose');
    const invoke = vi.fn();
    const review = createSharedMekaReview({
      authorize: async (_sessionId, current) => current,
      create: () => { creating.resolve(); return ready.promise; },
      invoke,
      audit: vi.fn(),
    });
    const rejected = expect(review({ ...first, isCurrent: () => true }, request('search-jira', { sessionId: 'task' })))
      .rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    await creating.promise;
    disposeSharedMekaReviewServices({ peer: first.peer });
    ready.resolve(service);
    await rejected;
    expect(dispose).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects review admission when the peer disconnects during authorization', async () => {
    const authorized = Promise.withResolvers<void>();
    const create = vi.fn();
    const review = createSharedMekaReview({
      authorize: async (_sessionId, current) => { await authorized.promise; return current; },
      create,
      invoke: vi.fn(),
      audit: vi.fn(),
    });
    const result = review({ ...first, isCurrent: () => true }, request('availability', { sessionId: 'task' }));
    disposeSharedMekaReviewServices({ peer: first.peer });
    authorized.resolve();
    await expect(result).resolves.toEqual({ available: false });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects attempts to supply a peer, an installation, or a mismatched task', async () => {
    expect(readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'availability', input: { deviceId: 'other' } })).toBeNull();
    expect(readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'availability', input: {}, instanceId: 'other' })).toBeNull();
    const authorize = vi.fn();
    const review = createSharedMekaReview({ authorize, create: vi.fn(), invoke: vi.fn(), audit: vi.fn() });
    const requester = { ...first, isCurrent: () => true };
    await expect(review(requester, request('submit-batch', { originSessionId: 'another-task' }))).rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
    await expect(review({ ...requester, isCurrent: () => false }, request('availability', { sessionId: 'task' })))
      .resolves.toEqual({ available: false });
    expect(authorize).not.toHaveBeenCalled();
  });

  it('allows exclusive preparation while keeping protected actions closed for legacy service ports', async () => {
    const invoke = vi.fn(async () => ({ available: true }));
    const review = createSharedMekaReview({ authorize: async (_id, current) => current,
      create: async current => activeSearchService(current, () => {}), invoke, audit: vi.fn() });
    const guest = { ...first, isCurrent: () => true, collabAccessMode: () => 'exclusive' as const };
    try {
      await expect(review(guest, request('availability', { sessionId: 'task' }))).resolves.toEqual({ available: true });
      await expect(review(guest, request('submit-batch', { originSessionId: 'task' })))
        .rejects.toMatchObject({ code: 'MEKA_REVIEW_APPROVAL_REQUIRED' });
      await expect(review(guest, request('submit-batch', { originSessionId: 'task', ownerApprovalRequested: true })))
        .rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
      await expect(review(guest, request('add-repo', { sessionId: 'task', remoteProjectId: 'repo', ownerApprovalRequested: true })))
        .rejects.toThrow('MCP_APP_SOURCE_UNAVAILABLE');
      expect(invoke).toHaveBeenCalledOnce();
    } finally { disposeSharedMekaReviewServices({ peer: first.peer }); }
  });

  it('aborts the approval context immediately when the sharing session is revoked', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const review = createSharedMekaReview({ authorize: async (_id, current) => current,
      async create(current, _canSubmit, { signal }) {
        started.resolve(signal);
        return activeSearchService(current, () => {});
      }, invoke: async () => ({ available: true }), audit: vi.fn() });
    await review({ ...first, isCurrent: () => true }, request('availability', { sessionId: 'task' }));
    const signal = await started.promise;
    expect(signal.aborted).toBe(false);
    disposeSharedMekaReviewServices({ sessionId: 'task' });
    expect(signal.aborted).toBe(true);
  });

  it('checks the exact review operation again immediately before the host PSB registration', async () => {
    let current = true;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const assertCurrent = vi.fn(async () => { if (!current) throw new Error('revoked'); });
    const grant: PluginPageCall = { instance: 'host-install', revision: 'receipt-1', sessionId: 'task', clientId: 'review',
      tool: 'auto_review_start', assertCurrent, sharedReview: { isCurrent: () => current, jiraKey: 'PSBQA-1', psbSessionId: 'psb-task' } };
    await withSharedReviewCall('trusted-call', grant, async () => {
      expect(readSharedReviewCall('guest-install', 'trusted-call')).toBeUndefined();
      const active = readSharedReviewCall('host-install', 'trusted-call')!;
      const request = { pathname: '/api/auto-review/runs', sessionId: 'psb-task', approvalRevision: 'receipt-1',
        body: '{"jiraKey":"PSBQA-1"}', assertCurrent: vi.fn() };
      for (const unexpected of [
        { ...request, sessionId: 'another-task' }, { ...request, pathname: request.pathname + '/batch' },
        { ...request, approvalRevision: 'receipt-2' }, { ...request, body: '{"jiraKey":"PSBQA-2"}' },
      ]) await expect(authorizeSharedReviewRegistration(active, unexpected)).resolves.toBe(false);
      assertCurrent.mockImplementationOnce(async () => wait);
      const pending = authorizeSharedReviewRegistration(active, request);
      current = false;
      release();
      await expect(pending).resolves.toBe(false);
    });
    expect(readSharedReviewCall(grant.instance, 'trusted-call')).toBeUndefined();
  });
});
