import { describe, expect, it, vi } from 'vitest';

import type { AuthState } from '../../authManager.js';
import type { MekaPsbModelAccessDeps } from '../mekaPsbModelAccess.js';
import {
  createMekaSessionPromptReader,
  parseMekaSessionPrompts,
} from '../mekaPsbSessionPrompts.js';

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
    expect(
      parseMekaSessionPrompts({ data: { prompts: [{ id: 1, title: 't', content: 'a\u202eb' }] } }),
    ).toBeNull();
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

    await reader.read({});
    expect(String(fetch.mock.calls[1]?.[0])).toBe(`${ORIGIN}/api/meka/session-prompts`);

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
