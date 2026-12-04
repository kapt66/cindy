import { describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createMekaPsbSubmitClient } from '../mekaPsbSubmitClient.js';

/**
 * 测试价值
 * - 生产入口与可观察结果：通过 createMekaPsbSubmitClient 的公开方法验证真实 PSB 请求形状、
 *   鉴权失败、响应边界和写入结果未知。只在 Connection 令牌和 fetch 端口注入内存替身。
 * - Bug／规则依据：PSB 宿主接入的固定路由和账号边界。401 只失效缓存；任何写请求重放都会
 *   使用户批准的一次登记产生第二次写入。回包反射凭证会泄露当前组织身份。
 * - 现有覆盖缺口：mekaPsbPluginAccess 只测插件侧两条只读路由，未覆盖原生提交写入。
 * - 最小失败输入：单次提交写入返回 401，或成功 JSON 的任意字段含本次 Connection 令牌。
 * - tier：unit。全部请求在进程内，无网络和计时等待。
 * - 实测耗时：Vitest 单文件 2.35 秒。
 */
const MEKA_PSB_ORIGIN = 'https://psb.example.test';
const MEKA_PSB_TOKEN = 'synthetic-psb-submit-connection-token';
const MEKA_TEST_JIRA = 'SAGA-442';

const mekaTestPerson = { id: 7, name: 'Reviewer', email: 'reviewer@example.test', disciplines: ['program'] };
const mekaTestCapabilities = {
  jira: 'configured', p4: 'configured', gitlab: 'unconfigured', syncEnabled: true,
  contract: {
    version: 3,
    ensure: { targetIdentity: true, nextActionSource: 'unified', reviewCandidates: true },
  },
};
const mekaTestNextAction = {
  mode: 'create', reason: '', kind: null, provider: null, repoKey: null,
  targetBranch: null, artifactId: null, externalId: null, sourceBranch: null,
};
const mekaTestSubmission = {
  id: 'submission-1', jiraKey: MEKA_TEST_JIRA, artifacts: [], nextAction: mekaTestNextAction, stale: false, updatedAt: 123,
  jira: {
    key: MEKA_TEST_JIRA, summary: 'Adjust loading', url: null, status: 'Open', statusCategory: 'todo',
    error: null, observedAt: 120,
  },
};
const mekaTestEnsure = { jiraKey: MEKA_TEST_JIRA, provider: 'p4', repoKey: 'p4:game', idempotencyKey: 'ensure-run-1' } as const;
const mekaTestRegister = {
  kind: 'p4_review', provider: 'p4', repoKey: 'p4:game', externalId: '15', unitKey: 'game',
  reviewId: 15, idempotencyKey: 'register-run-1-game', reviewers: [mekaTestPerson.email],
} as const;
const mekaTestArtifact = {
  ...mekaTestRegister, id: 'artifact-1', externalUrl: 'https://reviews.example.test/reviews/15', title: 'Review',
  sourceBranch: null, targetBranch: null, changeList: null, state: 'open', active: true, committed: false,
  headSha: null, lastError: null, lastObservedAt: 122, providerStateKnown: true,
};
const mekaTestJiraIssue = {
  key: MEKA_TEST_JIRA, summary: 'Adjust loading', status: '', statusCategory: 'unknown',
  issueType: '', assignee: null, url: null, tracked: true,
};

function mekaFixture(fetchImpl: typeof fetch, authOverrides: Partial<AuthState> = {}) {
  const auth = {
    mode: 'cloud', isAuthenticated: true, dataOwnerId: 'owner-fixture', ownerGeneration: 7,
    user: { id: 'membership-fixture', orgSlug: 'org-fixture', membershipKind: 'org' },
    ...authOverrides,
  } as AuthState;
  const fetch = vi.fn(fetchImpl);
  const tokens = { getToken: vi.fn(async () => MEKA_PSB_TOKEN), invalidate: vi.fn() };
  const client = createMekaPsbSubmitClient({
    fetch, tokens, getAuthState: () => auth, getPsbOrigin: () => MEKA_PSB_ORIGIN,
    isOwnerTransitioning: () => false,
  });
  return { fetch, tokens, client, auth, scope: client.captureScope() };
}

describe('Meka host PSB submission client', () => {
  it('returns identity_unavailable without signing or fetching when the current identity is unavailable', async () => {
    const { client, tokens, fetch } = mekaFixture(async () => Response.json({}), { isAuthenticated: false });
    await expect(client.getSubmission(MEKA_TEST_JIRA)).resolves.toEqual({
      ok: false, code: 'identity_unavailable', outcomeKnown: true,
    });
    expect(tokens.getToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses the PSB read and write routes, fixed query and JSON body with the current Connection audience', async () => {
    const cases = [
      { method: 'GET', path: '/api/auth/me', data: { signedIn: true, authEnabled: true, person: mekaTestPerson } },
      { method: 'GET', path: '/api/submissions/capabilities', data: mekaTestCapabilities },
      { method: 'GET', path: '/api/submissions/SAGA-442', data: mekaTestSubmission },
      {
        method: 'GET', path: '/api/submissions?q=login&provider=p4&page=2&pageSize=20',
        data: {
          items: [mekaTestSubmission], capabilities: mekaTestCapabilities,
          page: { index: 2, size: 20, total: 21, totalPages: 2, hasMore: false },
        },
      },
      {
        method: 'GET', path: '/api/submissions/jira/issues?q=SAGA+%26+UI',
        data: {
          source: 'cache', projectKey: 'SAGA', degradedReason: 'jira_unconfigured',
          items: [{ ...mekaTestJiraIssue, stale: true }],
        },
      },
      { method: 'GET', path: '/api/people?discipline=program', data: { items: [mekaTestPerson] } },
      {
        method: 'POST', path: '/api/submissions', body: { ...mekaTestEnsure, clientContractVersion: 3 },
        data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction },
      },
      {
        method: 'POST', path: '/api/submissions/SAGA-442/artifacts', body: mekaTestRegister,
        data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction, artifact: mekaTestArtifact },
      },
      { method: 'POST', path: '/api/submissions/SAGA-442/refresh', data: mekaTestSubmission },
    ];
    let mekaResponseIndex = 0;
    const { client, fetch, tokens, scope } = mekaFixture(async () => Response.json({ data: cases[mekaResponseIndex++]?.data }));
    const replies = [
      await client.getAuthMe(), await client.getCapabilities(), await client.getSubmission(MEKA_TEST_JIRA, undefined, scope!),
      await client.listSubmissions({ provider: 'p4', q: 'login', page: 2, pageSize: 20 }),
      await client.searchJiraIssues('SAGA & UI'), await client.listProgramReviewers(),
      await client.ensureSubmission(mekaTestEnsure, undefined, scope!),
      await client.registerArtifact(MEKA_TEST_JIRA, { ...mekaTestRegister, reviewers: [...mekaTestRegister.reviewers] }, undefined, scope!),
      await client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope!),
    ];
    expect(replies.map(reply => reply.ok)).toEqual(cases.map(() => true));
    expect(replies[4]).toMatchObject({ data: { source: 'cache', degradedReason: 'jira_unconfigured' } });
    expect(replies[7]).toMatchObject({ data: { artifact: { reviewId: 15, reviewers: [mekaTestPerson.email] } } });
    expect(tokens.getToken).toHaveBeenCalledWith({ membershipId: 'membership-fixture', audience: 'org-fixture:meka-submit' });
    expect(fetch).toHaveBeenCalledTimes(cases.length);
    for (const [index, [url, init]] of fetch.mock.calls.entries()) {
      const expected = cases[index]!;
      expect(String(url)).toBe(MEKA_PSB_ORIGIN + expected.path);
      expect(init).toMatchObject({ method: expected.method, credentials: 'omit', redirect: 'manual', cache: 'no-store' });
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer ' + MEKA_PSB_TOKEN);
      if (expected.body === undefined) expect(init?.body).toBeUndefined();
      else {
        expect(headers.get('content-type')).toBe('application/json');
        expect(JSON.parse(String(init?.body))).toEqual(expected.body);
      }
    }
  });

  it('invalidates a 401 for the captured audience and never replays the write', async () => {
    const { client, tokens, fetch, scope } = mekaFixture(async () => Response.json({ error: { message: MEKA_PSB_TOKEN } }, { status: 401 }));
    await expect(client.ensureSubmission(mekaTestEnsure, undefined, scope!)).resolves.toEqual({
      ok: false, code: 'unauthorized', outcomeKnown: true, status: 401,
    });
    expect(tokens.invalidate).toHaveBeenCalledExactlyOnceWith({
      membershipId: 'membership-fixture', audience: 'org-fixture:meka-submit',
    });
    expect(tokens.getToken).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'bad_request'], [409, 'bad_request'], [422, 'bad_request'], [503, 'unavailable'],
  ] as const)('treats POST HTTP %s as an unknown write outcome without replay', async (status, code) => {
    const { client, fetch, scope } = mekaFixture(async () => Response.json({ error: { code } }, { status }));
    await expect(client.ensureSubmission(mekaTestEnsure, undefined, scope!)).resolves.toEqual({
      ok: false, code, status, outcomeKnown: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects the stale confirmation scope for recovery reads and every write before signing', async () => {
    const { client, auth, tokens, fetch } = mekaFixture(async () => Response.json({
      data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction },
    }));
    const scope = client.captureScope()!;
    expect(scope).toEqual({
      dataOwnerId: 'owner-fixture', ownerGeneration: 7, membershipId: 'membership-fixture',
      orgSlug: 'org-fixture', origin: MEKA_PSB_ORIGIN,
    });
    expect(Object.isFrozen(scope)).toBe(true);
    await expect(client.ensureSubmission(mekaTestEnsure, undefined, scope)).resolves.toMatchObject({ ok: true });
    tokens.getToken.mockClear();
    fetch.mockClear();
    Object.assign(auth.user!, { id: 'another-membership' });
    const rejected = { ok: false, code: 'identity_unavailable', outcomeKnown: true };
    await expect(client.getSubmission(MEKA_TEST_JIRA, undefined, scope)).resolves.toEqual(rejected);
    await expect(client.ensureSubmission(mekaTestEnsure, undefined, scope)).resolves.toEqual(rejected);
    await expect(client.registerArtifact(MEKA_TEST_JIRA, { ...mekaTestRegister, reviewers: [] }, undefined, scope))
      .resolves.toEqual(rejected);
    await expect(client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope)).resolves.toEqual(rejected);
    expect(tokens.getToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects runtime writes that omit the confirmation scope before signing', async () => {
    const { client, tokens, fetch } = mekaFixture(async () => Response.json({}));
    const rejected = { ok: false, code: 'identity_unavailable', outcomeKnown: true };
    // Reflect.apply represents callers outside the TypeScript contract.
    await expect(Reflect.apply(client.ensureSubmission, client, [mekaTestEnsure])).resolves.toEqual(rejected);
    await expect(Reflect.apply(client.registerArtifact, client, [MEKA_TEST_JIRA, { ...mekaTestRegister, reviewers: [] }]))
      .resolves.toEqual(rejected);
    await expect(Reflect.apply(client.refreshSubmission, client, [MEKA_TEST_JIRA])).resolves.toEqual(rejected);
    expect(tokens.getToken).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('drops a signed token if membership changes while signing is pending', async () => {
    const { client, auth, tokens, fetch } = mekaFixture(async () => Response.json({}));
    let resolveToken!: (token: string) => void;
    tokens.getToken.mockImplementationOnce(() => new Promise((resolve) => { resolveToken = resolve; }));
    const reply = client.ensureSubmission(mekaTestEnsure, undefined, client.captureScope()!);
    Object.assign(auth.user!, { id: 'another-membership' });
    resolveToken(MEKA_PSB_TOKEN);
    await expect(reply).resolves.toEqual({ ok: false, code: 'identity_unavailable', outcomeKnown: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('aborts a stalled dispatched write at the client deadline and leaves its outcome unknown', async () => {
    vi.useFakeTimers();
    try {
      const { client, fetch, scope } = mekaFixture(() => new Promise(() => {}));
      const finished = vi.fn();
      const reply = client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope!).then(finished);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(fetch).toHaveBeenCalledTimes(1);
      const signal = fetch.mock.calls[0]?.[1]?.signal;
      expect(signal?.aborted).toBe(false);
      expect(finished).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await reply;
      expect(signal?.aborted).toBe(true);
      expect(finished).toHaveBeenCalledExactlyOnceWith({ ok: false, code: 'unavailable', outcomeKnown: false });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves stale Jira and artifact evidence from a successful HTTP refresh', async () => {
    const stale = {
      ...mekaTestSubmission, stale: true,
      jira: { ...mekaTestSubmission.jira, error: 'Jira unavailable', observedAt: 10 },
      artifacts: [{
        ...mekaTestArtifact, headSha: 'a'.repeat(40), lastError: 'Provider unavailable',
        lastObservedAt: 9, providerStateKnown: false,
      }],
    };
    const { client, scope } = mekaFixture(async () => Response.json({ data: stale }));
    await expect(client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope!)).resolves.toMatchObject({
      ok: true, data: {
        stale: true, jira: { error: 'Jira unavailable', observedAt: 10 },
        artifacts: [{
          headSha: 'a'.repeat(40), lastError: 'Provider unavailable', lastObservedAt: 9, providerStateKnown: false,
        }],
      },
    });
  });

  it.each(['gitlab:team/game', 'gitlab:/team/game'])(
    'accepts the canonical GitLab artifact for a bare MR iid and repo alias %s', async (repoKey) => {
      const input = {
        kind: 'gitlab_mr' as const, provider: 'gitlab' as const,
        repoKey, externalId: '15', reviewers: [mekaTestPerson.email],
      };
      const artifact = {
        ...mekaTestArtifact, ...input, reviewId: null,
        repoKey: 'gitlab:git.example.test/team/game',
        externalId: 'gitlab:git.example.test/team/game!15',
        externalUrl: 'https://git.example.test/team/game/-/merge_requests/15',
      };
      const { client, scope } = mekaFixture(async () => Response.json({
        data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction, artifact },
      }));
      await expect(client.registerArtifact(MEKA_TEST_JIRA, input, undefined, scope!)).resolves.toMatchObject({
        ok: true, data: { artifact: { externalId: artifact.externalId, externalUrl: artifact.externalUrl } },
      });
    },
  );

  it.each(['gitlab:other/game', 'gitlab:another.example.test/team/game'])(
    'rejects the same MR iid returned for a different repo or host (%s)', async (repoKey) => {
      const canonicalRepo = 'gitlab:git.example.test/team/game';
      const input = { kind: 'gitlab_mr' as const, provider: 'gitlab' as const, repoKey, externalId: '15' };
      const artifact = {
        ...mekaTestArtifact, ...input, reviewId: null, repoKey: canonicalRepo, externalId: canonicalRepo + '!15',
      };
      const { client, scope } = mekaFixture(async () => Response.json({
        data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction, artifact },
      }));
      await expect(client.registerArtifact(MEKA_TEST_JIRA, input, undefined, scope!)).resolves.toEqual({
        ok: false, code: 'invalid_response', outcomeKnown: false,
      });
    },
  );

  it.each([
    { reviewers: undefined }, { reviewers: [] }, { reviewers: Array.from({ length: 20 }, (_, index) => 'reviewer' + index) },
  ])(
    'forwards the PSB wire reviewer selection %#', async ({ reviewers }) => {
      const { client, fetch, scope } = mekaFixture(async () => Response.json({
        data: { submission: mekaTestSubmission, nextAction: mekaTestNextAction, artifact: mekaTestArtifact },
      }));
      await expect(client.registerArtifact(MEKA_TEST_JIRA, { ...mekaTestRegister, reviewers }, undefined, scope!))
        .resolves.toMatchObject({ ok: true });
      const request = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
      expect(request.reviewers).toEqual(reviewers);
      expect(Object.hasOwn(request, 'reviewers')).toBe(reviewers !== undefined);
    },
  );

  it('supports the existing list filters and a 200-character keyword', async () => {
    const query = 'q'.repeat(200);
    const { client, fetch } = mekaFixture(async () => Response.json({
      data: { items: [], capabilities: mekaTestCapabilities, page: { index: 1, size: 20, total: 0, totalPages: 0, hasMore: false } },
    }));
    const input = { q: query, assignee: 'Reviewer', review: 'has' as const, stale: false, jiraStatus: 'In Progress' };
    await expect(client.listSubmissions(input)).resolves.toMatchObject({ ok: true });
    expect(Object.fromEntries(new URL(String(fetch.mock.calls[0]?.[0])).searchParams))
      .toEqual({ q: query, assignee: 'Reviewer', review: 'has', stale: 'false' });
  });

  it.each([
    ['live', undefined, false], ['cache', 'jira_unconfigured', true],
  ] as const)('supports empty Jira search and normalizes the %s response', async (source, degradedReason, stale) => {
    const { client, fetch } = mekaFixture(async () => Response.json({
      data: { source, projectKey: 'SAGA', degradedReason, items: [mekaTestJiraIssue] },
    }));
    await expect(client.searchJiraIssues()).resolves.toMatchObject({
      ok: true, data: { source, degradedReason: degradedReason ?? null, items: [expect.objectContaining({ stale })] },
    });
    expect(String(fetch.mock.calls[0]?.[0])).toBe(MEKA_PSB_ORIGIN + '/api/submissions/jira/issues');
  });

  it.each([
    [400, 'bad_request'], [403, 'forbidden'], [404, 'not_found'], [429, 'rate_limited'], [503, 'unavailable'],
  ])('maps HTTP %s without returning the raw body', async (status, code) => {
    const { client, tokens } = mekaFixture(async () => Response.json({ data: MEKA_PSB_TOKEN }, { status }));
    await expect(client.getSubmission(MEKA_TEST_JIRA)).resolves.toEqual({ ok: false, code, outcomeKnown: true, status });
    expect(tokens.invalidate).not.toHaveBeenCalled();
  });

  it('rejects a redirect without requesting its Location', async () => {
    const { client, fetch } = mekaFixture(async () => Response.redirect('https://other.example.test/receive', 302));
    await expect(client.getCapabilities()).resolves.toEqual({ ok: false, code: 'invalid_response', outcomeKnown: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['oversized stream', () => new Response(' '.repeat(1_048_577), { headers: { 'content-type': 'application/json' } })],
    ['malformed JSON', () => new Response('{', { headers: { 'content-type': 'application/json' } })],
    ['wrong data shape', () => Response.json({ data: { ...mekaTestSubmission, artifacts: 'unknown' } })],
    ['another Jira', () => Response.json({ data: { ...mekaTestSubmission, jiraKey: 'SAGA-443' } })],
    ['reflected token in a value', () => Response.json({ data: { ...mekaTestSubmission, extra: [MEKA_PSB_TOKEN] } })],
    ['reflected token in a key', () => Response.json({ data: { ...mekaTestSubmission, [MEKA_PSB_TOKEN]: true } })],
  ] as const)('rejects %s before returning data', async (_case, respond) => {
    const { client } = mekaFixture(async () => respond());
    await expect(client.getSubmission(MEKA_TEST_JIRA)).resolves.toEqual({
      ok: false, code: 'invalid_response', outcomeKnown: true,
    });
  });

  it('rejects a Jira path injection and append without a chosen artifact before signing', async () => {
    const { client, fetch, tokens, scope } = mekaFixture(async () => Response.json({}));
    await expect(client.getSubmission('SAGA-442/refresh')).resolves.toMatchObject({ ok: false, code: 'bad_request' });
    await expect(client.ensureSubmission({ ...mekaTestEnsure, reviewSelection: 'append' }, undefined, scope!))
      .resolves.toMatchObject({ ok: false, code: 'bad_request' });
    expect(fetch).not.toHaveBeenCalled();
    expect(tokens.getToken).not.toHaveBeenCalled();
  });

  it('discards a pending write response if the owner changes after dispatch', async () => {
    const { client, auth, fetch, scope } = mekaFixture(async () => {
      auth.ownerGeneration += 1;
      return Response.json({ data: mekaTestSubmission });
    });
    await expect(client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope!)).resolves.toEqual({
      ok: false, code: 'identity_unavailable', outcomeKnown: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the outcome unknown after a lost write response and does not retry', async () => {
    const { client, fetch, scope } = mekaFixture(async () => { throw new Error('stream closed'); });
    await expect(client.refreshSubmission(MEKA_TEST_JIRA, undefined, scope!)).resolves.toEqual({
      ok: false, code: 'unavailable', outcomeKnown: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
