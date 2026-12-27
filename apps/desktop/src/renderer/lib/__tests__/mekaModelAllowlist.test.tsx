// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  unifiedModelEntries,
  type AgentKind,
  type CatalogModel,
  type ProviderView,
} from '@cindy/model-providers';
import { mekaFavoriteHasCandidate, resolveMekaPickerAllowlist } from '../mekaModelAllowlist';
import { useMekaModelAllowlist, __testing as mekaAllowlistTesting } from '../useMekaModelAllowlist';
import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

function mekaModel(id: string, props: Partial<CatalogModel> = {}): CatalogModel {
  return { id, name: id, contextWindow: 100_000, efforts: ['low'], defaultEffort: 'low', ...props };
}

function mekaProvider(
  id: string,
  models: Partial<Record<AgentKind, CatalogModel[]>>,
  connected = true,
  overrides: Partial<ProviderView> = {},
): ProviderView {
  const agents = Object.keys(models) as AgentKind[];
  return {
    id,
    name: id,
    connected,
    models,
    agents,
    source: 'builtin',
    auth: { method: 'oauth' },
    routing: Object.fromEntries(
      agents.map((agent) => [
        agent,
        { upstream: 'https://example.test', authStrategy: 'oauth-passthrough' },
      ]),
    ),
    ...overrides,
  };
}

const mekaSelection = { xd: ['native-wire'], 'openai-codex': ['pi-allowed'] };
const nativeWireModel = mekaModel('registry-key', {
  selectedInterface: {
    profileId: 'native',
    providerId: 'xd',
    revision: '1',
    wireModelId: 'native-wire',
    api: 'openai-responses',
    route: { baseUrl: 'https://example.test', wireProtocol: 'openai-responses' },
    defaults: {},
    compatibility: [],
    preferred: true,
  },
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, 'electronAPI');
  __testing.reset();
  mekaAllowlistTesting.reset();
});

describe('Meka picker allowlist', () => {
  it('uses the exact native model identity and limits only XD and the OpenAI-Codex providers', () => {
    const blocked = mekaModel('blocked');
    const options = {
      providers: [
        mekaProvider('xd', { pi: [nativeWireModel, blocked] }),
        mekaProvider('openai-codex', { pi: [mekaModel('pi-allowed'), blocked], codex: [blocked] }),
        mekaProvider('openai', { codex: [blocked] }),
        mekaProvider('byok-openai-codex', { pi: [blocked] }),
        mekaProvider('meka', { pi: [blocked] }),
      ],
      scope: 'draft' as const,
    };
    const projection = resolveMekaPickerAllowlist(mekaSelection, options);
    expect(projection).not.toBeNull();
    expect(projection?.('xd', nativeWireModel, 'pi')).toBe(true);
    expect(projection?.('xd', mekaModel('registry-key'), 'pi')).toBe(false);
    expect(projection?.('xd', blocked, 'pi')).toBe(false);
    expect(projection?.('openai-codex', blocked, 'pi')).toBe(false);
    expect(projection?.('openai-codex', blocked, 'codex')).toBe(false);
    expect(projection?.('openai', blocked, 'codex')).toBe(true);
    expect(projection?.('byok-openai-codex', blocked, 'pi')).toBe(true);
    expect(projection?.('meka', blocked, 'pi')).toBe(true);
  });

  it('filters XD BYOK OpenAI-Codex rows under both xd and the dedicated BYOK provider', () => {
    const providers = [
      mekaProvider('xd', {
        pi: [
          mekaModel('gpt-6-luna'),
          mekaModel('byok-openai-codex/gpt-6-luna'),
          mekaModel('byok-openai-codex/gpt-6.2-sol'),
        ],
      }),
      mekaProvider('byok-openai-codex', {
        pi: [mekaModel('byok-openai-codex/gpt-6-sol'), mekaModel('byok-openai-codex/gpt-6.2-sol')],
      }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: ['gpt-6-luna'], 'openai-codex': ['gpt-6.2-sol'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('xd', mekaModel('gpt-6-luna'), 'pi')).toBe(true);
    expect(projection('xd', mekaModel('byok-openai-codex/gpt-6-luna'), 'pi')).toBe(false);
    expect(projection('xd', mekaModel('byok-openai-codex/gpt-6.2-sol'), 'pi')).toBe(true);
    expect(projection('byok-openai-codex', mekaModel('byok-openai-codex/gpt-6-sol'), 'pi')).toBe(
      false,
    );
    expect(projection('byok-openai-codex', mekaModel('byok-openai-codex/gpt-6.2-sol'), 'pi')).toBe(
      true,
    );
  });

  it('governs multi-account ChatGPT subscription providers by source identity', () => {
    const providers = [
      mekaProvider(
        'openai-work',
        { pi: [mekaModel('chatgpt/gpt-6-astra')], codex: [mekaModel('gpt-6-luna')] },
        true,
        { id: 'openai-work', source: 'user', auth: { method: 'oauth', native: 'codex' } },
      ),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['gpt-6-astra'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('openai-work', mekaModel('chatgpt/gpt-6-astra'), 'pi')).toBe(true);
    expect(projection('openai-work', mekaModel('gpt-6-luna'), 'codex')).toBe(false);
  });

  it('governs aggregated organization providers by byok-openai-codex model prefix', () => {
    const providers = [
      mekaProvider(
        'org-acme',
        {
          pi: [
            mekaModel('byok-openai-codex/gpt-6.2-sol'),
            mekaModel('byok-openai-codex/gpt-6-luna'),
          ],
        },
        true,
        { source: 'organization', auth: { method: 'managed' } },
      ),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['gpt-6.2-sol'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('org-acme', mekaModel('byok-openai-codex/gpt-6.2-sol'), 'pi')).toBe(true);
    expect(projection('org-acme', mekaModel('byok-openai-codex/gpt-6-luna'), 'pi')).toBe(false);
  });

  it('normalizes PSB list ids with chatgpt/ and byok-openai-codex/ prefixes', () => {
    const providers = [
      mekaProvider('openai', { pi: [mekaModel('gpt-5.6-sol')] }),
      mekaProvider('xd', { pi: [mekaModel('byok-openai-codex/gpt-6.2-sol')] }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['chatgpt/gpt-5.6-sol', 'byok-openai-codex/gpt-6.2-sol'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('openai', mekaModel('gpt-5.6-sol'), 'pi')).toBe(true);
    expect(projection('xd', mekaModel('byok-openai-codex/gpt-6.2-sol'), 'pi')).toBe(true);
  });

  it('governs subscriptionPool providers but not ordinary openai api-key sources', () => {
    const providers = [
      mekaProvider(
        'openai-pool',
        { codex: [mekaModel('gpt-6-astra'), mekaModel('gpt-blocked')] },
        true,
        { source: 'user', auth: { method: 'oauth' }, subscriptionPool: 'openai' },
      ),
      mekaProvider(
        'openai-api',
        { codex: [mekaModel('gpt-6-astra'), mekaModel('gpt-blocked')] },
        true,
        { source: 'user', auth: { method: 'apiKey' } },
      ),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['gpt-6-astra'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('openai-pool', mekaModel('gpt-6-astra'), 'codex')).toBe(true);
    expect(projection('openai-pool', mekaModel('gpt-blocked'), 'codex')).toBe(false);
    expect(projection('openai-api', mekaModel('gpt-blocked'), 'codex')).toBe(true);
  });

  it('fails open per provider when its non-empty list has no local match', () => {
    const providers = [
      mekaProvider('xd', { pi: [mekaModel('xd-allowed')] }),
      mekaProvider('openai', { pi: [mekaModel('chatgpt/gpt-6-astra')] }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: ['xd-allowed'], 'openai-codex': ['gpt-not-in-catalog'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('xd', mekaModel('xd-allowed'), 'pi')).toBe(true);
    expect(projection('openai', mekaModel('chatgpt/gpt-6-astra'), 'pi')).toBe(true);
  });

  it('does not govern a remote/encoded provider that is not in the local catalog', () => {
    const contains = resolveMekaPickerAllowlist(
      { xd: ['xd-allowed'], 'openai-codex': ['gpt-6-astra'] },
      {
        providers: [mekaProvider('xd', { pi: [mekaModel('xd-allowed')] })],
        scope: 'draft',
      },
    )!;
    expect(
      mekaFavoriteHasCandidate(
        [],
        [mekaProvider('xd', { pi: [mekaModel('xd-allowed')] })],
        contains,
        'remote-device:xd',
        'byok-openai-codex/gpt-6-astra',
        'pi',
      ),
    ).toBe(true);
  });

  it('governs the desktop OpenAI subscription rows whose catalog ids carry the chatgpt/ prefix', () => {
    const providers = [
      mekaProvider('openai', {
        pi: [mekaModel('chatgpt/gpt-5.6-sol'), mekaModel('chatgpt/gpt-6-astra')],
        codex: [mekaModel('gpt-5.6-sol'), mekaModel('gpt-6-astra')],
        'claude-code': [mekaModel('chatgpt/gpt-5.6-sol')],
      }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['gpt-5.6-sol'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('openai', mekaModel('chatgpt/gpt-5.6-sol'), 'pi')).toBe(true);
    expect(projection('openai', mekaModel('chatgpt/gpt-6-astra'), 'pi')).toBe(false);
    expect(projection('openai', mekaModel('gpt-5.6-sol'), 'codex')).toBe(true);
    expect(projection('openai', mekaModel('gpt-6-astra'), 'codex')).toBe(false);
    expect(projection('openai', mekaModel('chatgpt/gpt-5.6-sol'), 'claude-code')).toBe(true);
  });

  it('fails open if the only matches are paid, disabled, disconnected, invisible, or outside the picker engines', () => {
    const defaultOptions = {
      scope: 'draft' as const,
      agents: ['pi'] as const,
      providers: [
        mekaProvider('xd', {
          pi: [
            mekaModel('available'),
            mekaModel('native-wire', { availability: 'requires_payment' }),
          ],
        }),
        mekaProvider('openai-codex', { pi: [mekaModel('pi-allowed')] }, false),
        mekaProvider('meka', { pi: [mekaModel('independent')] }),
      ],
    };
    expect(resolveMekaPickerAllowlist(mekaSelection, defaultOptions)).toBeNull();
    const eligible = {
      ...defaultOptions,
      providers: [mekaProvider('xd', { pi: [nativeWireModel] })],
    };
    expect(
      resolveMekaPickerAllowlist(mekaSelection, { ...eligible, isDisabled: () => true }),
    ).toBeNull();
    expect(
      resolveMekaPickerAllowlist(mekaSelection, { ...eligible, isVisible: () => false }),
    ).toBeNull();
    expect(
      resolveMekaPickerAllowlist(mekaSelection, { ...eligible, agents: ['codex'] }),
    ).toBeNull();
    expect(resolveMekaPickerAllowlist({ ...mekaSelection, xd: [] }, eligible)).toBeNull();
  });

  it('fails open only for the provider whose fetched list is empty', () => {
    const providers = [
      mekaProvider('xd', { pi: [mekaModel('xd-allowed'), mekaModel('xd-blocked')] }),
      mekaProvider('openai-codex', { pi: [mekaModel('pi-allowed'), mekaModel('pi-blocked')] }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { xd: [], 'openai-codex': ['pi-allowed'] },
      { providers, scope: 'draft' },
    )!;
    expect(projection('xd', mekaModel('xd-blocked'), 'pi')).toBe(true);
    expect(projection('openai-codex', mekaModel('pi-blocked'), 'pi')).toBe(false);
    expect(projection('openai-codex', mekaModel('pi-allowed'), 'pi')).toBe(true);
  });

  it('does not reintroduce hidden draft favorites, but leaves the exact running selection available', () => {
    const providers = [
      mekaProvider('xd', {
        pi: [mekaModel('native-wire'), mekaModel('blocked')],
        codex: [mekaModel('blocked')],
      }),
    ];
    const visible = resolveMekaPickerAllowlist(mekaSelection, { providers, scope: 'draft' })!;
    const draft = unifiedModelEntries({ providers, scope: 'draft', isVisible: visible });
    expect(mekaFavoriteHasCandidate(draft, providers, visible, 'xd', 'blocked', 'codex')).toBe(
      false,
    );
    expect(mekaFavoriteHasCandidate(draft, providers, visible, 'xd', 'native-wire', 'pi')).toBe(
      true,
    );
    const session = unifiedModelEntries({
      providers,
      scope: 'session',
      isVisible: visible,
      keepModel: { providerId: 'xd', modelId: 'blocked', agent: 'codex' },
    });
    expect(session.some((entry) => entry.capabilities.codex?.wireModelId === 'blocked')).toBe(true);
    expect(session.some((entry) => entry.capabilities.pi?.wireModelId === 'blocked')).toBe(false);
  });

  it('does not let a surviving normalized row revive a governed favorite with a different wire ID', () => {
    const providers = [
      mekaProvider('xd', {
        pi: [mekaModel('gpt-5.5'), mekaModel('codex/gpt-5.5')],
      }),
    ];
    const projection = resolveMekaPickerAllowlist(
      { ...mekaSelection, xd: ['codex/gpt-5.5'] },
      { providers },
    )!;
    const draft = unifiedModelEntries({ providers, isVisible: projection });
    expect(draft[0]?.capabilities.pi?.wireModelId).toBe('codex/gpt-5.5');
    expect(mekaFavoriteHasCandidate(draft, providers, projection, 'xd', 'gpt-5.5', 'pi')).toBe(
      false,
    );
    expect(
      mekaFavoriteHasCandidate(draft, providers, projection, 'xd', 'codex/gpt-5.5', 'pi'),
    ).toBe(true);
  });
});

describe('Meka model read lifecycle', () => {
  it('does not read for ordinary tasks, coalesces on opening, and does not read on a rerender', async () => {
    const readForSession = vi.fn(async () => mekaSelection);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const first = renderHook<ReturnType<typeof useMekaModelAllowlist>, { scope: string | null }>(
      ({ scope }) => useMekaModelAllowlist(scope),
      { initialProps: { scope: null } },
    );
    await act(async () => {});
    expect(readForSession).not.toHaveBeenCalled();
    await act(async () => {
      first.rerender({ scope: 'draft:psb' });
      renderHook(() => useMekaModelAllowlist('session:meka'));
    });
    expect(readForSession).toHaveBeenCalledTimes(1);
    expect(first.result.current.selection).toEqual(mekaSelection);
    await act(async () => {
      first.rerender({ scope: 'draft:psb' });
    });
    expect(readForSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.rerender({ scope: 'draft:meka:project:role' });
    });
    expect(readForSession).toHaveBeenCalledTimes(2);
  });

  it('refreshes when the picker opens, keeping the previous selection until the new one arrives', async () => {
    const firstRead = Promise.withResolvers<typeof mekaSelection>();
    const secondRead = Promise.withResolvers<typeof mekaSelection>();
    const nextSelection = { ...mekaSelection, xd: ['refreshed'] };
    const readForSession = vi
      .fn<() => Promise<typeof mekaSelection>>()
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const hook = renderHook(() => useMekaModelAllowlist('session:meka'));
    await act(async () => {});
    expect(hook.result.current.selection).toBeNull();
    await act(async () => {
      firstRead.resolve(mekaSelection);
    });
    expect(hook.result.current.selection).toEqual(mekaSelection);
    await act(async () => {
      hook.result.current.refresh();
    });
    expect(readForSession).toHaveBeenCalledTimes(2);
    expect(hook.result.current.selection).toEqual(mekaSelection);
    await act(async () => {
      secondRead.resolve(nextSelection);
    });
    expect(hook.result.current.selection).toEqual(nextSelection);
  });

  it('discards a late prior-owner response instead of overwriting the next owner result', async () => {
    const oldRead = Promise.withResolvers<typeof mekaSelection>();
    const nextRead = Promise.withResolvers<typeof mekaSelection>();
    const nextSelection = { ...mekaSelection, xd: ['next-account'] };
    const readForSession = vi
      .fn<() => Promise<typeof mekaSelection>>()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(nextRead.promise);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const hook = renderHook(({ scope }) => useMekaModelAllowlist(scope), {
      initialProps: { scope: 'session:first' },
    });
    await act(async () => {});
    await act(async () => {
      setDataOwnerGeneration('new-account');
      hook.rerender({ scope: 'session:second' });
    });
    await act(async () => {
      nextRead.resolve(nextSelection);
    });
    expect(hook.result.current.selection).toEqual(nextSelection);
    await act(async () => {
      oldRead.resolve(mekaSelection);
    });
    expect(hook.result.current.selection).toEqual(nextSelection);
    expect(readForSession).toHaveBeenCalledTimes(2);
  });

  it('keeps the account-level selection across Meka scopes and clears only on account change', async () => {
    const firstRead = Promise.withResolvers<typeof mekaSelection>();
    const secondRead = Promise.withResolvers<typeof mekaSelection>();
    const nextRead = Promise.withResolvers<typeof mekaSelection>();
    const nextSelection = { ...mekaSelection, xd: ['next-account'] };
    const readForSession = vi
      .fn<() => Promise<typeof mekaSelection>>()
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise)
      .mockReturnValueOnce(nextRead.promise);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const hook = renderHook(({ scope }) => useMekaModelAllowlist(scope), {
      initialProps: { scope: 'session:first' },
    });
    await act(async () => {});
    await act(async () => {
      firstRead.resolve(mekaSelection);
    });
    expect(hook.result.current.selection).toEqual(mekaSelection);
    await act(async () => {
      hook.rerender({ scope: 'session:second' });
    });
    expect(hook.result.current.selection).toEqual(mekaSelection);
    await act(async () => {
      setDataOwnerGeneration('new-account');
      hook.rerender({ scope: 'session:second' });
    });
    expect(hook.result.current.selection).toBeNull();
    await act(async () => {
      nextRead.resolve(nextSelection);
    });
    expect(hook.result.current.selection).toEqual(nextSelection);
  });

  it('replays the last account selection on remount and keeps accounts isolated', async () => {
    const firstRead = Promise.withResolvers<typeof mekaSelection>();
    const secondRead = Promise.withResolvers<typeof mekaSelection>();
    const nextSelection = { ...mekaSelection, xd: ['refreshed'] };
    const otherAccountSelection = { ...mekaSelection, xd: ['other-account'] };
    const otherAccountRead = Promise.withResolvers<typeof mekaSelection>();
    const readForSession = vi
      .fn<() => Promise<typeof mekaSelection>>()
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise)
      .mockReturnValueOnce(otherAccountRead.promise);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const draft = renderHook(() => useMekaModelAllowlist('draft:psb'));
    await act(async () => {
      firstRead.resolve(mekaSelection);
    });
    expect(draft.result.current.selection).toEqual(mekaSelection);
    draft.unmount();

    const session = renderHook(() => useMekaModelAllowlist('session:meka'));
    expect(session.result.current.selection).toEqual(mekaSelection);
    await act(async () => {});
    expect(readForSession).toHaveBeenCalledTimes(2);
    await act(async () => {
      secondRead.resolve(nextSelection);
    });
    expect(session.result.current.selection).toEqual(nextSelection);
    session.unmount();

    await act(async () => {
      setDataOwnerGeneration('other-account');
    });
    const otherAccount = renderHook(() => useMekaModelAllowlist('session:meka'));
    expect(otherAccount.result.current.selection).toBeNull();
    await act(async () => {
      otherAccountRead.resolve(otherAccountSelection);
    });
    expect(otherAccount.result.current.selection).toEqual(otherAccountSelection);
    expect(readForSession).toHaveBeenCalledTimes(3);
  });

  it('does not read when refresh is called outside a Meka scope', async () => {
    const readForSession = vi.fn(async () => mekaSelection);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { mekaModelFilters: { readForSession } },
    });
    const hook = renderHook(() => useMekaModelAllowlist(null));
    await act(async () => {});
    await act(async () => {
      hook.result.current.refresh();
    });
    expect(readForSession).not.toHaveBeenCalled();
  });

  it('exempts PSB shared provider sources and shared favorites from mekaModelAllowlist filtering', () => {
    const blocked = mekaModel('blocked-shared');
    const providers = [
      mekaProvider('xd', { pi: [nativeWireModel, blocked] }),
      mekaProvider('openai-codex', { pi: [mekaModel('pi-allowed'), blocked] }),
    ];
    const contains = resolveMekaPickerAllowlist(mekaSelection, { providers, scope: 'draft' })!;
    expect(contains('xd', blocked, 'pi')).toBe(false);
    expect(contains('xd', blocked, 'pi', { mekaProviderHubShared: true })).toBe(true);
    expect(contains('openai-codex', blocked, 'pi', { deviceId: 'share:sh-1' })).toBe(true);

    const entries = unifiedModelEntries({ providers, scope: 'draft' });
    expect(
      mekaFavoriteHasCandidate(entries, providers, contains, 'xd', 'blocked-shared', 'pi', {
        mekaProviderHubShared: true,
      }),
    ).toBe(true);
    expect(
      mekaFavoriteHasCandidate(
        entries,
        providers,
        contains,
        'share:cn:sh-1:mem-1:xd',
        'blocked-shared',
        'pi',
      ),
    ).toBe(true);
  });
});
