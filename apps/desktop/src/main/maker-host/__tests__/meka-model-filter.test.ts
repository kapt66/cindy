import { describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createMekaModelFilterReader } from '../meka-model-filter-reader.js';

const MEKA_MOCK_PSB = 'https://psb.example.test';
const MEKA_MOCK_CONNECTION = 'synthetic-connection-token';

function mekaFixture(membershipKind = 'org') {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const auth = {
    mode: 'cloud',
    isAuthenticated: true,
    dataOwnerId: 'owner-fixture',
    ownerGeneration: 7,
    user: { id: 'membership-fixture', orgSlug: 'org-fixture', membershipKind },
  } as AuthState;
  const tokens = {
    getToken: vi.fn(async () => MEKA_MOCK_CONNECTION),
    invalidate: vi.fn(),
  };
  const deps = {
    fetch,
    getAuthState: () => auth,
    getPsbOrigin: () => MEKA_MOCK_PSB,
    isOwnerTransitioning: () => false,
    tokens,
  };
  return { fetch, auth, tokens, filters: createMekaModelFilterReader(deps) };
}

function mekaFilterResponse(category: string, modelId: string, selected = true) {
  return Response.json({ data: { category, models: [{ modelId, selected, displayName: 'unneeded' }] } });
}

/** `?selected=1` 未选中任何模型是合法状态：category 正确、models 为空。 */
function mekaEmptySelection(category: string) {
  return Response.json({ data: { category, models: [] } });
}

describe('Meka PSB per-session filter (unit)', () => {
  it('coalesces a parallel pair, maps only exact provider IDs, and never uses a previous selection', async () => {
    const meka = mekaFixture();
    const dispatched = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<Response>();
    meka.fetch
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(async () => {
        dispatched.resolve();
        return mekaFilterResponse('openai-codex', 'vendor/codex');
      });
    const result = meka.filters.readForSession();
    expect(meka.filters.readForSession()).toBe(result);
    await dispatched.promise;
    expect(
      meka.fetch.mock.calls.map(([url, init]) => [
        String(url),
        init?.method,
        new Headers(init?.headers).get('authorization'),
      ]),
    ).toEqual([
      [MEKA_MOCK_PSB + '/api/meka/model-filters/cindy-ai?selected=1', 'GET', 'Bearer ' + MEKA_MOCK_CONNECTION],
      [MEKA_MOCK_PSB + '/api/meka/model-filters/openai-codex?selected=1', 'GET', 'Bearer ' + MEKA_MOCK_CONNECTION],
    ]);
    pending.resolve(mekaFilterResponse('cindy-ai', 'vendor/chat'));
    expect(await result).toEqual({ xd: ['vendor/chat'], 'openai-codex': ['vendor/codex'] });
    meka.fetch
      .mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'vendor/codex'));
    expect(await meka.filters.readForSession()).toEqual({
      xd: [],
      'openai-codex': ['vendor/codex'],
    });
    expect(meka.fetch).toHaveBeenCalledTimes(4);
  });

  it.each([
    () => mekaFilterResponse('cindy-ai', 'valid-but-unchecked', false),
    () => mekaFilterResponse('cindy-ai', 'not a valid/id'),
    () => mekaFilterResponse('openai-codex', 'wrong-category'),
    () => Response.json({ data: { category: 'cindy-ai', models: [] } }),
    () =>
      Response.json({
        data: {
          category: 'cindy-ai',
          models: Array.from({ length: 501 }, (_, modelIndex) => ({
            modelId: 'model-' + modelIndex,
            selected: true,
          })),
        },
      }),
    () => new Response('x'.repeat(512 * 1024 + 1)),
  ])('keeps filtering the other product when one list is unusable', async (invalid) => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(invalid())
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'valid'));
    expect(await meka.filters.readForSession()).toEqual({ xd: [], 'openai-codex': ['valid'] });
  });

  it('returns no restriction only when both product lists are unusable', async () => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'unchecked', false));
    expect(await meka.filters.readForSession()).toBeNull();
  });

  it('returns no restriction when both selected sets are legal but empty', async () => {
    // 合法的空选中集等于该供应商放开全部模型；两路都空就是整张菜单回退原状。
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(mekaEmptySelection('cindy-ai'))
      .mockResolvedValueOnce(mekaEmptySelection('openai-codex'));
    expect(await meka.filters.readForSession()).toBeNull();
    expect(meka.tokens.invalidate).not.toHaveBeenCalled();
  });

  it('keeps the successful product when the other times out', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const pending = Promise.withResolvers<Response>();
      meka.fetch
        .mockImplementationOnce(async () => mekaFilterResponse('cindy-ai', 'vendor/chat'))
        .mockImplementationOnce(() => pending.promise);
      const result = meka.filters.readForSession();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await result).toEqual({ xd: ['vendor/chat'], 'openai-codex': [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps filtering cindy-ai when openai-codex is unavailable', async () => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(mekaFilterResponse('cindy-ai', 'vendor/chat'))
      .mockResolvedValueOnce(new Response('', { status: 403 }));
    expect(await meka.filters.readForSession()).toEqual({ xd: ['vendor/chat'], 'openai-codex': [] });
  });

  it('treats an empty selected set as no restriction and keeps the token on 403', async () => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(mekaEmptySelection('cindy-ai'))
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'vendor/codex'));
    expect(await meka.filters.readForSession()).toEqual({
      xd: [],
      'openai-codex': ['vendor/codex'],
    });
    meka.fetch
      .mockResolvedValueOnce(mekaFilterResponse('cindy-ai', 'vendor/chat'))
      .mockResolvedValueOnce(new Response('', { status: 403 }));
    expect(await meka.filters.readForSession()).toEqual({
      xd: ['vendor/chat'],
      'openai-codex': [],
    });
    // 403 不是凭证失效：只有 401 才 invalidate（见上一条用例），否则每次打开菜单都会重签。
    expect(meka.tokens.invalidate).not.toHaveBeenCalled();
  });

  it('invalidates the PSB token on 401 and keeps the other product', async () => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'valid'));
    expect(await meka.filters.readForSession()).toEqual({ xd: [], 'openai-codex': ['valid'] });
    expect(meka.tokens.invalidate).toHaveBeenCalledTimes(1);
  });

  it.each([
    () => new Response('', { status: 302 }),
    () =>
      Response.json({
        error: { code: 'x' },
        data: { category: 'cindy-ai', models: [{ modelId: 'ok', selected: true }] },
      }),
    () =>
      Response.json({
        data: {
          category: 'cindy-ai',
          models: [
            { modelId: 'dup', selected: true },
            { modelId: 'dup', selected: true },
          ],
        },
      }),
    () =>
      Response.json({
        data: { category: 'cindy-ai', models: [{ modelId: MEKA_MOCK_CONNECTION, selected: true }] },
      }),
  ])('keeps the other product when the first response is unsafe', async (invalid) => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(invalid())
      .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'valid'));
    expect(await meka.filters.readForSession()).toEqual({ xd: [], 'openai-codex': ['valid'] });
  });

  it('does not expose a late result after identity change or a network stall', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const pending = Promise.withResolvers<Response>();
      meka.fetch.mockImplementation(() => pending.promise);
      const previous = meka.filters.readForSession();
      await vi.advanceTimersByTimeAsync(0);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.auth.ownerGeneration += 1;
      meka.filters.syncScope();
      expect(meka.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      expect(await previous).toBeNull();
      const stalled = meka.filters.readForSession();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await stalled).toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(4);
      expect(meka.fetch.mock.calls[3]?.[1]?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops a pending response that resolves after the identity switch', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const pending = Promise.withResolvers<Response>();
      meka.fetch
        .mockImplementationOnce(() => pending.promise)
        .mockImplementationOnce(() => pending.promise);
      const previous = meka.filters.readForSession();
      await vi.advanceTimersByTimeAsync(0);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.auth.ownerGeneration += 1;
      meka.filters.syncScope();
      // 旧请求的响应在身份切换之后才真正到达：不能落进任何一次读取。
      pending.resolve(mekaFilterResponse('cindy-ai', 'late/chat'));
      await vi.advanceTimersByTimeAsync(0);
      expect(await previous).toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.fetch
        .mockResolvedValueOnce(mekaFilterResponse('cindy-ai', 'fresh/chat'))
        .mockResolvedValueOnce(mekaFilterResponse('openai-codex', 'fresh/codex'));
      expect(await meka.filters.readForSession()).toEqual({
        xd: ['fresh/chat'],
        'openai-codex': ['fresh/codex'],
      });
      expect(meka.fetch).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not contact PSB without an organization identity', async () => {
    const meka = mekaFixture('personal');
    expect(await meka.filters.readForSession()).toBeNull();
    expect(meka.fetch).not.toHaveBeenCalled();
  });
});
