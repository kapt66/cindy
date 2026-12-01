import { describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager.js';
import type { MekaPsbModelAccessDeps } from '../mekaPsbModelAccess.js';
import {
  createMekaSessionPromptReader,
  parseMekaSessionPrompts,
} from '../mekaPsbSessionPrompts.js';

/**
 * PSB 会话提示词读取口（`GET /api/meka/session-prompts`）。
 *
 * 测试价值
 * - 生产入口与可观察结果：`createMekaSessionPromptReader().read()` 是首次启动注入的唯一数据源；
 *   它必须只带可选 `workspaceType`（`local` / `remote` / 不传）、用 Connection Bearer 鉴权，
 *   并在任何异常下返回 `null`（fail-open）。
 * - Bug／规则依据：PSB 查询口历史上要求 `workspace`/`workspaceType` 必填；产品定稿改为
 *   「带工作区类型、不传项目」。传错参数会 400，而 400 若被当成错误抛出，每次首次启动
 *   都会被拦住；401 若重放会把签发链路的 15s 级超时带进会话创建。
 * - 现有覆盖缺口：仓内没有这条 `/api/meka/**` 读口的任何用例。
 * - 最小失败输入：fetch stub 返回任意形态；实现发错 query、把 400 当致命、或把 `null`
 *   范围字段当字符串处理时转红。
 * - tier：unit（纯内存 fetch stub，无网络）。
 */

const ORIGIN = 'https://psb.example.test';
const TOKEN = 'synthetic-connection-token';

function fixture(fetch: typeof globalThis.fetch, authOverrides: Partial<AuthState> = {}) {
  const auth = {
    mode: 'cloud',
    isAuthenticated: true,
    dataOwnerId: 'owner-fixture',
    ownerGeneration: 7,
    user: { id: 'membership-fixture', orgSlug: 'org-fixture', membershipKind: 'org' },
    ...authOverrides,
  } as AuthState;
  const tokens = { getToken: vi.fn(async () => TOKEN), invalidate: vi.fn() };
  const deps: MekaPsbModelAccessDeps = {
    fetch,
    getAuthState: () => auth,
    getPsbOrigin: () => ORIGIN,
    isOwnerTransitioning: () => false,
    tokens,
  };
  return { deps, tokens, auth };
}

describe('parseMekaSessionPrompts', () => {
  it('keeps only id/title/content and tolerates null scope fields (PSB 0.1.147+)', () => {
    expect(
      parseMekaSessionPrompts({
        data: {
          prompts: [
            { id: 2, workspace: null, workspaceType: null, title: ' T ', content: 'C' },
            { id: 1, workspace: 'SAGA2', workspaceType: 'remote', title: '', content: 'C2' },
          ],
        },
      }),
    ).toEqual([
      { id: 2, title: 'T', content: 'C' },
      { id: 1, title: '', content: 'C2' },
    ]);
  });

  it('drops structurally invalid responses but skips blank-content rows', () => {
    expect(
      parseMekaSessionPrompts({ data: { prompts: [{ id: 0, title: 't', content: 'c' }] } }),
    ).toBeNull();
    expect(parseMekaSessionPrompts({ data: { prompts: 'nope' } })).toBeNull();
    expect(parseMekaSessionPrompts({ error: { code: 'X' } })).toBeNull();
    // 内容级问题只跳过该条，不让一条脏数据吞掉整份配置。
    expect(
      parseMekaSessionPrompts({
        data: {
          prompts: [
            { id: 1, title: 't', content: '   ' },
            { id: 2, title: 't2', content: 'c2' },
          ],
        },
      }),
    ).toEqual([{ id: 2, title: 't2', content: 'c2' }]);
  });

  it('rejects control characters, line-breaking titles and reflected bearer tokens', () => {
    expect(
      parseMekaSessionPrompts({ data: { prompts: [{ id: 1, title: 't', content: 'a\u0000b' }] } }),
    ).toBeNull();
    // C1 与双向控制符同属不可见字符，不允许进入 system 段。
    expect(
      parseMekaSessionPrompts({ data: { prompts: [{ id: 1, title: 't', content: 'a\u202eb' }] } }),
    ).toBeNull();
    // 标题按单行渲染：带换行（可伪造 marker 行）一律整包丢弃。
    expect(
      parseMekaSessionPrompts({ data: { prompts: [{ id: 1, title: 'a\nb', content: 'c' }] } }),
    ).toBeNull();
    expect(
      parseMekaSessionPrompts(
        { data: { prompts: [{ id: 1, title: 't', content: `leak ${TOKEN}` }] } },
        TOKEN,
      ),
    ).toBeNull();
  });
});

describe('createMekaSessionPromptReader', () => {
  it('passes workspaceType explicitly and uses Connection Bearer auth', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({
        data: {
          prompts: [{ id: 7, workspace: null, workspaceType: 'remote', title: 't', content: 'c' }],
        },
      }),
    );
    const { deps } = fixture(fetch);

    await expect(
      createMekaSessionPromptReader(deps).read({ workspaceType: 'remote' }),
    ).resolves.toEqual([{ id: 7, title: 't', content: 'c' }]);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${ORIGIN}/api/meka/session-prompts?workspaceType=remote`);
    expect(init?.method).toBe('GET');
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
  });

  it('sends local explicitly and omits the parameter when the type is unknown or invalid', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ data: { prompts: [] } }),
    );
    const { deps } = fixture(fetch);
    const reader = createMekaSessionPromptReader(deps);

    await reader.read({ workspaceType: 'local' });
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      `${ORIGIN}/api/meka/session-prompts?workspaceType=local`,
    );

    // 无法判定类型（其它远端 transport 的将来分支）⇒ 不传参数，由 PSB 按「不区分」处理。
    await reader.read({});
    expect(String(fetch.mock.calls[1]?.[0])).toBe(`${ORIGIN}/api/meka/session-prompts`);

    // 运行期白名单：被 `as` 绕过的脏值同样按「不传」处理，不把非法参数发出去。
    await reader.read({ workspaceType: 'desktop' as never });
    expect(String(fetch.mock.calls[2]?.[0])).toBe(`${ORIGIN}/api/meka/session-prompts`);
  });

  it('treats an empty list as "no prompts"', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ data: { prompts: [] } }),
    );
    const { deps } = fixture(fetch);

    await expect(createMekaSessionPromptReader(deps).read()).resolves.toEqual([]);
  });

  it('fails open on 400 (old PSB still requires query params) and on malformed responses', async () => {
    const badRequest = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ error: { code: 'BAD_REQUEST' } }, { status: 400 }),
    );
    const { deps: badRequestDeps } = fixture(badRequest);
    await expect(createMekaSessionPromptReader(badRequestDeps).read()).resolves.toBeNull();

    const malformed = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: {} }));
    const { deps: malformedDeps } = fixture(malformed);
    await expect(createMekaSessionPromptReader(malformedDeps).read()).resolves.toBeNull();
  });

  it('invalidates the exact Connection token on 401 without replaying', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ error: { code: 'AUTH_EXPIRED' } }, { status: 401 }),
    );
    const { deps, tokens } = fixture(fetch);

    await expect(createMekaSessionPromptReader(deps).read()).resolves.toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    // audience 必须与签发同源：`<orgSlug>:meka-submit`（错一个字符就失效不掉缓存）。
    expect(tokens.invalidate).toHaveBeenCalledWith({
      membershipId: 'membership-fixture',
      audience: 'org-fixture:meka-submit',
    });
  });

  it('never touches the network when identity is not ready', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ data: { prompts: [] } }),
    );
    const { deps } = fixture(fetch, { user: undefined });

    await expect(createMekaSessionPromptReader(deps).read()).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('caps the total wait at 2s even when the token never resolves', async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn<typeof globalThis.fetch>();
      const { deps } = fixture(fetch);
      vi.mocked(deps.tokens.getToken).mockImplementation(
        () => new Promise<string>(() => {}),
      );

      const promise = createMekaSessionPromptReader(deps).read();
      await vi.advanceTimersByTimeAsync(2_000);

      await expect(promise).resolves.toBeNull();
      // 到点后不再发请求（后台取到的 token 会被 signal.aborted 拦下）。
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('drops the result when the identity scope changes while the request is in flight', async () => {
    let release: ((response: Response) => void) | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { deps, auth } = fixture(fetch);

    const promise = createMekaSessionPromptReader(deps).read();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    // 响应回来前换了账号（scope.key 含 ownerGeneration）⇒ 旧账号的配置不得注入。
    auth.ownerGeneration = 8;
    release?.(Response.json({ data: { prompts: [{ id: 1, title: 't', content: 'c' }] } }));

    await expect(promise).resolves.toBeNull();
  });

  it('passes the bearer token to the response validator', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ data: { prompts: [{ id: 1, title: 't', content: `leak ${TOKEN}` }] } }),
    );
    const { deps } = fixture(fetch);

    await expect(createMekaSessionPromptReader(deps).read()).resolves.toBeNull();
  });

  it('fails open when the request throws', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error('network down');
    });
    const { deps } = fixture(fetch);

    await expect(createMekaSessionPromptReader(deps).read()).resolves.toBeNull();
  });
});
