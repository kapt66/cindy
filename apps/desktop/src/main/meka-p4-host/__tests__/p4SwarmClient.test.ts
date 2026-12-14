import { describe, expect, it, vi } from 'vitest';
import { assertSwarmReviewOpen, ensureSwarmReview, matchSwarmReviewer, readSwarmReviewState, swarmReviewerLookup } from '../p4SwarmClient.js';
import type { P4Record, Run } from '../p4AtomicRunner.js';

const origin = 'https://p4swarm.xindong.com';
const ticket = 'a'.repeat(32);
const input = { changelist: 6612134, description: 'SAGA-30 Update data\n- Apply changes' };
const proxyInfo = { userName: 'dev', configuredP4Port: 'ssl:alias-p4:1666', serverAddress: 'real-p4:1666',
  'serverLicense-ip': '192.0.2.1:1666', proxyAddress: '192.0.2.2:1666' };

function fixture(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const run = vi.fn<Run>(async ([command]): Promise<P4Record[]> => {
    switch (command) {
      case 'info': return [proxyInfo];
      case 'tickets': return [{ Host: 'elsewhere:1666', User: 'dev', Ticket: 'b'.repeat(32) }, { data: 'alias-p4:1666 (dev) ' + ticket }];
      case 'property': return [{ name: 'P4.Swarm.URL', value: origin + '/' }];
      default: throw new Error('Unexpected command');
    }
  });
  const beforeWrite = vi.fn(async () => {});
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe(origin);
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('authorization')).toBe('Basic ' + Buffer.from('dev:' + ticket).toString('base64'));
    return handler(parsed, init!);
  });
  return { run, fetch, beforeWrite };
}

function review(id: number, changes: number[] = [input.changelist]) {
  return { id, changes };
}

describe('Swarm reviewer identity', () => {
  const email = 'zhouwenkang@xd.com';

  it('matches accounts without an email by PSB alias or unique local-part', () => {
    expect(matchSwarmReviewer([{ User: 'zhouwenkang', email: null }], { email })).toEqual(['zhouwenkang']);
    expect(matchSwarmReviewer([{ User: 'Zhou.PIN' }, { User: 'zhouwenkang' }], { email, assignee: 'zhou.pin' })).toEqual(['Zhou.PIN']);
    expect(matchSwarmReviewer([{ User: 'zhouwenkang.pin' }], { email })).toEqual(['zhouwenkang.pin']);
  });

  it('prioritizes email and detects ambiguity within the highest matching tier', () => {
    const users = [{ User: 'verified', Email: 'ZHOUWENKANG@xd.com' }, { User: 'zhouwenkang' }, { User: 'zhouwenkang.pin' }];
    expect(matchSwarmReviewer(users, { email, assignee: 'zhouwenkang' })).toEqual(['verified']);
    expect(matchSwarmReviewer(users.slice(1), { email })).toEqual(['zhouwenkang', 'zhouwenkang.pin']);
    expect(matchSwarmReviewer([{ User: 'zhouwenkang', Email: 'other@xd.com' }], { email })).toEqual([]);
  });

  it('matches placeholder P4 emails by exact account identity and rejects ambiguous fallbacks', () => {
    const account = { User: 'zhoufuxing.wb', Email: 'zhoufuxing.wb@p4d' };
    expect(matchSwarmReviewer([account], { email, assignee: 'ZHOUFUXING.WB' })).toEqual([account.User]);
    const workEmail = 'zhoufuxing.wb@xd.com';
    expect(matchSwarmReviewer([account], { email: workEmail })).toEqual([account.User]);
    expect(matchSwarmReviewer([account, { User: 'zhoufuxing.wb.pin', Email: 'other@internal' }], { email: workEmail }))
      .toEqual([account.User, 'zhoufuxing.wb.pin']);
  });
});

describe('Swarm review state', () => {
  it('reads the exact review state with a read-only request', async () => {
    const deps = fixture((url, init) => {
      expect(url.pathname + url.search).toBe('/api/v9/reviews/56?fields=id,state,pending');
      expect(init.method).toBe('GET');
      return Response.json({ data: { review: { id: 56, state: 'approved:commit', pending: false } } });
    });
    await expect(readSwarmReviewState('56', deps)).resolves.toEqual({ state: 'approved:commit', pending: false });
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });

  it('ignores invalid IDs and refuses state for a different review', async () => {
    const deps = fixture(() => Response.json({ review: { id: 57, state: 'archived' } }));
    for (const id of ['0', '56/57', ' 56', '9007199254740992']) await expect(readSwarmReviewState(id, deps)).resolves.toBeNull();
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
    await expect(readSwarmReviewState('56', deps)).resolves.toBeNull();
  });

  it('aborts the status fetch after two seconds and returns null', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const started = Promise.withResolvers<AbortSignal | null | undefined>();
      const deps = fixture((_url, init) => { started.resolve(init.signal); return new Promise(() => {}); });
      const status = readSwarmReviewState('56', deps);
      const signal = await started.promise;
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(status).resolves.toBeNull();
      expect(signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});

describe('Swarm review write preflight', () => {
  it.each(['missing', 'expired'])('retains the p4 login guidance for a %s ticket', async ticketState => {
    const deps = fixture(() => { throw new Error('Unexpected network request'); });
    deps.run.mockResolvedValueOnce([proxyInfo]);
    if (ticketState === 'expired') deps.run.mockRejectedValueOnce(new Error('P4 session expired'));
    else deps.run.mockResolvedValueOnce([]);
    await expect(assertSwarmReviewOpen('56', deps)).rejects.toThrow('Run p4 login and retry');
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it.each([3_000, 12_001])('starts a 12 second HTTP budget after slow P4 discovery (%i ms HTTP)', async responseDelay => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    try {
      const deps = fixture((_url, { signal }) => new Promise((resolve, reject) => {
        const response = setTimeout(() => resolve(Response.json({ review: { id: 56, state: 'needsReview', pending: true } })), responseDelay);
        signal?.addEventListener('abort', () => {
          clearTimeout(response);
          reject(signal.reason);
        }, { once: true });
      }));
      deps.run.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve([proxyInfo]), 13_000)));
      const preflight = assertSwarmReviewOpen('56', deps);
      const checked = responseDelay > 12_000
        ? expect(preflight).rejects.toMatchObject({ code: 'P4_TIMEOUT', message: expect.stringContaining('timed out') })
        : expect(preflight).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(12_999);
      expect(timeout).not.toHaveBeenCalled();
      expect(deps.fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(12_000);
      expect(deps.fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(Math.min(responseDelay, 12_000));
      await checked;
    } finally { timeout.mockRestore(); vi.useRealTimers(); }
  });
});

describe('Swarm review publication', () => {
  it.each([false, true])('looks up reviewer addresses and tolerates P4 lookup failure (%s)', async unavailable => {
    const deps = fixture((url, init) => {
      if (init.method === 'GET') return Response.json({ reviews: [] });
      if (url.pathname === '/api/v9/reviews/') {
        const form = init.body as URLSearchParams;
        expect(form.getAll('reviewers[]')).toEqual(unavailable ? ['explicit'] : ['explicit', 'alice']);
        return Response.json({ review: review(56) });
      }
      return new Response(null, { status: 200 });
    });
    const run = deps.run.getMockImplementation()!;
    deps.run.mockImplementation(async args => {
      if (args[0] !== 'users') return run(args);
      if (unavailable) throw new Error('P4 users not available');
      return [
        { User: 'alice', Email: 'ALICE@example.test' },
        { User: 'bob', Email: 'ambiguous@example.test' },
        { User: 'chris', Email: 'ambiguous@example.test' },
      ];
    });
    await expect(ensureSwarmReview({ ...input, reviewers: [swarmReviewerLookup('direct@example.test', 'explicit'),
      swarmReviewerLookup('alice@example.test'), swarmReviewerLookup('ambiguous@example.test')] }, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.run.mock.calls.filter(([args]) => args[0] === 'users')).toEqual([[['users']]]);
  });

  it('creates the review when the P4 users lookup times out and handles a late rejection', async () => {
    const deps = fixture((_url, init) => {
      if (init.method === 'GET') return Response.json({ reviews: [] });
      expect((init.body as URLSearchParams).getAll('reviewers[]')).toEqual([]);
      return Response.json({ review: review(56) });
    });
    let rejectUsers!: (error: Error) => void;
    const users = new Promise<P4Record[]>((_resolve, reject) => { rejectUsers = reject; });
    const run = deps.run.getMockImplementation()!;
    deps.run.mockImplementation(args => args[0] === 'users' ? users : run(args));
    const unhandled = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    process.on('unhandledRejection', unhandled);
    try {
      const published = ensureSwarmReview({ ...input, reviewers: [swarmReviewerLookup('alice@example.test')] }, deps);
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(published).resolves.toMatchObject({ reviewId: '56' });
      expect(deps.run).toHaveBeenCalledWith(['users']);
      rejectUsers(new Error('P4 users rejected after timeout'));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      vi.useRealTimers();
    }
  });

  it('checks every candidate and fetches details when the filtered list omits changes', async () => {
    const deps = fixture((url, init) => {
      expect(init.method).toBe('GET');
      if (url.pathname === '/api/v9/reviews') {
        expect(url.searchParams.get('change[]')).toBe(String(input.changelist));
        expect(url.searchParams.getAll('fields[]')).toEqual(['id', 'changes']);
        return Response.json({ data: { reviews: [review(55, [54321]), { id: 56 }], lastSeen: 56 } });
      }
      expect(url.pathname).toBe('/api/v9/reviews/56');
      return Response.json({ review: review(56) });
    });
    await expect(ensureSwarmReview(input, deps)).resolves.toEqual({ reviewId: '56', reviewUrl: origin + '/reviews/56' });
    expect(deps.fetch).toHaveBeenCalledTimes(2);
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });

  it('follows lastSeen before creating a review', async () => {
    const deps = fixture(url => url.searchParams.has('lastSeen')
      ? Response.json({ reviews: [review(56)] })
      : Response.json({ reviews: [review(55, [54321])], lastSeen: 55 }));
    await expect(ensureSwarmReview(input, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.fetch).toHaveBeenCalledTimes(2);
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });

  it('creates a review only after an unmatched lookup and tolerates participant API failure', async () => {
    const deps = fixture((url, init) => {
      if (init.method === 'GET') return Response.json({ reviews: [review(55, [54321])] });
      if (url.pathname === '/api/v9/reviews/') {
        expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
          change: String(input.changelist), description: input.description, 'reviewers[]': 'alice',
        });
        return Response.json({ review: review(56) });
      }
      expect(url.pathname).toBe('/api/v11/reviews/56/participants');
      expect(JSON.parse(String(init.body))).toEqual({ participants: { users: { alice: {} } } });
      return new Response(null, { status: 403 });
    });
    await expect(ensureSwarmReview({ ...input, reviewers: ['alice'] }, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.beforeWrite).toHaveBeenCalledTimes(2);
  });

  it('creates a review after a single v9 lookup when the filtered list is empty', async () => {
    const deps = fixture((url, init) => {
      if (init.method === 'GET') {
        expect(url.pathname).toBe('/api/v9/reviews');
        expect(url.searchParams.get('change[]')).toBe(String(input.changelist));
        expect(url.searchParams.has('lastSeen')).toBe(false);
        return Response.json({ reviews: [], lastSeen: null, totalCount: 0 });
      }
      expect(url.pathname).toBe('/api/v9/reviews/');
      return Response.json({ review: review(56) });
    });
    await expect(ensureSwarmReview(input, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.fetch).toHaveBeenCalledTimes(2);
    expect(deps.beforeWrite).toHaveBeenCalledOnce();
  });

  it('replaces the bound review with the requested CL and checks its association', async () => {
    const deps = fixture((url, init) => {
      if (init.method === 'GET') {
        expect(url.pathname).toBe('/api/v9/reviews/56');
        if (url.search) {
          expect(url.search).toBe('?fields=id,state,pending');
          return Response.json({ review: { id: 56, state: 'needsReview', pending: true } });
        }
        return Response.json({ review: review(56) });
      }
      expect(url.pathname).toBe('/api/v9/reviews/56/changes/');
      expect(String(init.body)).toEqual('change=6612134&mode=replace');
      return new Response(null, { status: 204 });
    });
    await expect(ensureSwarmReview({ ...input, existingReviewId: '56' }, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.beforeWrite).toHaveBeenCalledOnce();
    expect(deps.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET']);
  });

  it('updates the leading metadata on an existing review after confirming the shelf', async () => {
    const description = 'Meka-Meta: jira=GAME-12 | summary=Fix%7Cstartup ---\n\nKeep the body.';
    const deps = fixture((url, init) => {
      if (init.method === 'PATCH') {
        expect(url.pathname).toBe('/api/v9/reviews/56');
        expect(JSON.parse(String(init.body))).toEqual({ description });
        return new Response(null, { status: 204 });
      }
      if (init.method === 'POST') return new Response(null, { status: 204 });
      return Response.json({ review: { ...review(56), state: 'needsReview', pending: true } });
    });
    await expect(ensureSwarmReview({ ...input, description, existingReviewId: '56', updateDescription: true }, deps))
      .resolves.toMatchObject({ reviewId: '56' });
    expect(deps.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST', 'GET', 'PATCH']);
  });

  it.each([
    { id: 56, state: 'archived', pending: true },
    { id: 56, state: 'approved:commit', pending: true },
    { id: 56, state: 'rejected', pending: true },
    { id: 56, state: 'needsReview', pending: false },
    { id: 56, state: 'needsReview' },
    { id: 56, pending: true },
    { id: 57, state: 'needsReview', pending: true },
    null,
  ])('blocks updating an existing review with an unconfirmed open state: %j', async review => {
    const deps = fixture(() => review ? Response.json({ review }) : new Response(null, { status: 404 }));
    await expect(ensureSwarmReview({ ...input, existingReviewId: '56', reviewers: ['alice'] }, deps))
      .rejects.toMatchObject({ code: 'P4_COMMAND_FAILED', message: expect.stringContaining('Create a new review') });
    expect(deps.fetch.mock.calls.map(([, init]) => init?.method)).toEqual(['GET']);
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });

  it('recovers a lost create response via a verified lookup without a second write', async () => {
    let created = false;
    const deps = fixture((url, init) => {
      if (init.method === 'GET') return Response.json({ reviews: created ? [review(56)] : [] });
      expect(url.pathname).toBe('/api/v9/reviews/');
      created = true;
      throw new Error('Connection closed');
    });
    await expect(ensureSwarmReview(input, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.beforeWrite).toHaveBeenCalledOnce();
  });

  it.each([
    ['configuredP4Port', ['real-p4:1666', proxyInfo['serverLicense-ip'], proxyInfo.proxyAddress]],
    ['serverAddress', [proxyInfo['serverLicense-ip'], proxyInfo.proxyAddress]],
    ['serverLicense-ip', [proxyInfo.proxyAddress]],
    ['proxyAddress', []],
  ] as const)('matches the p4proxy ticket using %s before lower-priority addresses', async (field, lowerPriority) => {
    const deps = fixture((url, init) => {
      expect(init.method).toBe('GET');
      expect(url.pathname).toBe('/api/v9/reviews');
      expect(url.searchParams.get('change[]')).toBe(String(input.changelist));
      return Response.json({ reviews: [review(56)], lastSeen: null, totalCount: 1 });
    });
    deps.run.mockImplementationOnce(async () => [proxyInfo]);
    deps.run.mockImplementationOnce(async () => [
      { data: 'elsewhere:1666 (dev) ' + 'b'.repeat(32) },
      ...lowerPriority.map(address => ({ data: address + ' (dev) ' + 'b'.repeat(32) })),
      { data: proxyInfo[field].replace(/^ssl:/u, '') + ' (dev) ' + ticket },
    ]);
    await expect(ensureSwarmReview(input, deps)).resolves.toMatchObject({ reviewId: '56' });
    expect(deps.fetch).toHaveBeenCalledOnce();
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });

  it('rejects tickets for unrelated servers or users in a p4proxy workspace', async () => {
    const deps = fixture(() => { throw new Error('Unexpected network request'); });
    deps.run.mockImplementationOnce(async () => [proxyInfo]);
    deps.run.mockImplementationOnce(async () => [
      { Host: 'elsewhere:1666', User: 'dev', Ticket: ticket },
      { Host: proxyInfo['serverLicense-ip'], User: 'other-user', Ticket: ticket },
    ]);
    await expect(ensureSwarmReview(input, deps)).rejects.toThrow('current P4 ticket for this server');
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('refuses an unapproved Swarm origin', async () => {
    const deps = fixture(() => { throw new Error('Unexpected network request'); });
    deps.run.mockImplementationOnce(async () => [{ userName: 'dev', serverAddress: 'alias-p4:1666' }]);
    deps.run.mockImplementationOnce(async () => [{ data: 'alias-p4:1666 (dev) ' + ticket }]);
    deps.run.mockImplementationOnce(async () => [{ data: 'P4.Swarm.URL = https://elsewhere.example' }]);
    await expect(ensureSwarmReview(input, deps)).rejects.toThrow('approved HTTPS Swarm service');
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('retains Swarm error fields and redacts echoed ticket values', async () => {
    const deps = fixture(() => Response.json({ error: { code: 'ACCESS_DENIED', message: 'Reviewers cannot include alice (' + ticket + ')' } },
      { status: 403 }));
    await expect(ensureSwarmReview(input, deps)).rejects.toMatchObject({
      structuredError: { layer: 'swarm', cause: { httpStatus: 403, upstreamCode: 'ACCESS_DENIED' },
        summary: expect.stringContaining('Reviewers cannot include alice ([redacted])') },
    });
  });

  it('reports auth failure without exposing the response body or P4 ticket', async () => {
    const deps = fixture(() => new Response(ticket, { status: 401 }));
    await expect(ensureSwarmReview(input, deps)).rejects.toMatchObject({ structuredError: { summary: expect.stringContaining('HTTP 401'), cause: { httpStatus: 401 } } });
    expect(deps.beforeWrite).not.toHaveBeenCalled();
  });
});

