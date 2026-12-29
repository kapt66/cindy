// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  __testing as dataOwnerTesting,
  setDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import {
  createEmptyMekaProviderHubCatalogSnapshot,
  type MekaHubQuotaSummary,
  type MekaProviderHubCatalogSnapshot,
  type MekaProviderHubSharedSource,
} from '../../../shared/mekaProviderHub';
import { RESET_PENDING_MAX_MS } from '@/components/status/quotaResetRollup';
import {
  normalizePluginUsageToQuotaSummary,
  normalizeShareInsightsToQuotaSummary,
  normalizeSubscriptionPoolToQuotaSummary,
  resetMekaHubSourceQuotasCacheForTest,
  resolveMekaHubModelQuota,
  summarizeMekaHubQuotas,
  useMekaHubSourceQuotas,
} from '../useMekaHubSourceQuotas';

const readPluginEngineUsageMock = vi.fn();

vi.mock('@/hooks/pluginEngineUsage', () => ({
  readPluginEngineUsage: (...args: unknown[]) => readPluginEngineUsageMock(...args),
}));

function makeSource(overrides: Partial<MekaProviderHubSharedSource> = {}): MekaProviderHubSharedSource {
  return {
    sourceId: 'src_1',
    ownerPersonId: 1,
    ownerName: 'Alice',
    hostDeviceId: 'dev-alice',
    hostDeviceName: 'Alice Mac',
    localProviderId: 'openai',
    providerName: 'OpenAI',
    providerKind: 'subscription',
    cindyShareId: 'sh-alice-openai',
    deviceKey: 'share:sh-alice-openai',
    bindMode: 'share',
    membershipState: 'synced',
    hostOnline: true,
    sourceStatus: 'open',
    models: [
      {
        modelId: 'm1',
        modelKey: 'gpt-5.4',
        displayName: 'GPT-5.4',
        agents: { codex: { wireModelId: 'gpt-5.4' } },
        effectiveStatus: 'open',
      },
    ],
    ...overrides,
  };
}

function makeCatalog(sources: MekaProviderHubSharedSource[]): MekaProviderHubCatalogSnapshot {
  return {
    ...createEmptyMekaProviderHubCatalogSnapshot(),
    status: 'ready',
    fetchedAt: Date.now(),
    assignedGroup: { groupId: 'g1', name: 'Default', status: 'open' },
    sharedSources: sources,
    managedShareIds: sources.map((s) => s.cindyShareId).filter((id): id is string => Boolean(id)),
  };
}

describe('useMekaHubSourceQuotas', () => {
  let providerShareCommand: ReturnType<typeof vi.fn>;
  let subscriptionAccountsCommand: ReturnType<typeof vi.fn>;
  let deviceLinkInvoke: ReturnType<typeof vi.fn>;
  let getCodexRateLimits: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetMekaHubSourceQuotasCacheForTest();
    readPluginEngineUsageMock.mockReset();
    providerShareCommand = vi.fn();
    subscriptionAccountsCommand = vi.fn().mockResolvedValue({ configured: false, accounts: [] });
    deviceLinkInvoke = vi.fn();
    getCodexRateLimits = vi.fn();
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      providerShare: { command: providerShareCommand },
      subscriptionAccounts: { command: subscriptionAccountsCommand },
      deviceLink: { invoke: deviceLinkInvoke },
      maker: {
        usage: {
          getCodexRateLimits,
        },
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetMekaHubSourceQuotasCacheForTest();
    dataOwnerTesting.reset();
  });

  it('fetches once per unique active online sourceId, skips non-ready sources, and respects enabled=false', async () => {
    const futureMs = Date.now() + 4 * 24 * 60 * 60 * 1000;
    providerShareCommand.mockImplementation(async ({ shareId }: { shareId: string }) => ({
      version: 1,
      capabilities: { quota: true, usage: false },
      status: { quota: 'ready', usage: 'not-requested' },
      quota: {
        group: false,
        partial: false,
        accounts: [
          {
            state: 'ready',
            updatedAt: Date.now(),
            windows: [
              {
                kind: 'week',
                label: shareId === 'sh-openai' ? null : 'Gemini',
                remainingPercent: shareId === 'sh-openai' ? 82 : 100,
                resetsAt: futureMs,
                windowMinutes: 10080,
                ...(shareId === 'sh-ag' ? { models: ['gemini-3.5-pro'] } : {}),
              },
            ],
            balance: null,
          },
        ],
      },
      usage: null,
    }));

    const catalog = makeCatalog([
      makeSource({
        sourceId: 'src_openai',
        cindyShareId: 'sh-openai',
        models: Array.from({ length: 10 }, (_, idx) => ({
          modelId: `o${idx}`,
          modelKey: `gpt-5-${idx}`,
          displayName: `GPT-5-${idx}`,
          agents: { codex: { wireModelId: `gpt-5-${idx}` } },
          effectiveStatus: 'open',
        })),
      }),
      makeSource({
        sourceId: 'src_ag',
        localProviderId: 'plugin-engine:antigravity',
        providerName: 'Google Gemini',
        providerKind: 'plugin',
        cindyShareId: 'sh-ag',
        deviceKey: 'share:sh-ag',
      }),
      makeSource({ sourceId: 'src_offline', cindyShareId: 'sh-off', hostOnline: false }),
      makeSource({ sourceId: 'src_paused', cindyShareId: 'sh-paused', sourceStatus: 'paused' }),
      makeSource({ sourceId: 'src_pairing', cindyShareId: 'sh-pair', membershipState: 'invite_issued' }),
      makeSource({ sourceId: 'src_conflict', cindyShareId: 'sh-conf', membershipState: 'manual_conflict' }),
      makeSource({ sourceId: 'src_closed', cindyShareId: 'sh-closed', sourceStatus: 'closed' }),
    ]);

    const { rerender, result } = renderHook(
      ({ enabled }) => useMekaHubSourceQuotas({ catalog, enabled }),
      { initialProps: { enabled: false } },
    );
    expect(providerShareCommand).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => {
      expect(result.current.quotaBySourceId.get('src_openai')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_ag')?.state).toBe('available');
    });

    expect(providerShareCommand).toHaveBeenCalledTimes(2);
    expect(providerShareCommand).toHaveBeenCalledWith({
      action: 'insights',
      shareId: 'sh-openai',
      includeUsage: false,
    });
    expect(providerShareCommand).toHaveBeenCalledWith({
      action: 'insights',
      shareId: 'sh-ag',
      includeUsage: false,
    });

    const secondMount = renderHook(() => useMekaHubSourceQuotas({ catalog, enabled: true }));
    await waitFor(() => {
      expect(secondMount.result.current.quotaBySourceId.get('src_openai')?.windows[0]?.remainingPercent).toBe(82);
    });
    expect(providerShareCommand).toHaveBeenCalledTimes(2);
  });

  it('enforces max concurrency of 4 across many active sources', async () => {
    let active = 0;
    let peak = 0;
    const resolvers: Array<() => void> = [];
    providerShareCommand.mockImplementation(
      () =>
        new Promise((resolve) => {
          active++;
          peak = Math.max(peak, active);
          resolvers.push(() => {
            active--;
            resolve({
              version: 1,
              capabilities: { quota: true, usage: false },
              status: { quota: 'ready', usage: 'not-requested' },
              quota: {
                group: false,
                partial: false,
                accounts: [
                  {
                    state: 'ready',
                    updatedAt: Date.now(),
                    windows: [
                      {
                        kind: 'week',
                        label: null,
                        remainingPercent: 75,
                        resetsAt: Date.now() + 86_400_000,
                        windowMinutes: 10080,
                      },
                    ],
                    balance: null,
                  },
                ],
              },
              usage: null,
            });
          });
        }),
    );

    const sources = Array.from({ length: 6 }, (_, idx) =>
      makeSource({
        sourceId: `src_${idx}`,
        cindyShareId: `sh-${idx}`,
        deviceKey: `share:sh-${idx}`,
      }),
    );
    const catalog = makeCatalog(sources);

    const { result } = renderHook(() => useMekaHubSourceQuotas({ catalog, enabled: true }));

    await waitFor(() => expect(resolvers.length).toBe(4));
    expect(peak).toBe(4);

    while (resolvers.length > 0) {
      const next = resolvers.shift()!;
      next();
      await Promise.resolve();
    }

    await waitFor(() => expect(result.current.quotaBySourceId.size).toBe(6));
    expect(peak).toBe(4);
  });

  it('falls back to PSB quotaSummary on failure and strictly suppresses windows when disabled', async () => {
    const futureIso = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    providerShareCommand.mockImplementation(async ({ shareId }: { shareId: string }) => {
      if (shareId === 'sh-fallback') {
        throw new Error('offline');
      }
      return {
        version: 1,
        capabilities: { quota: false, usage: false },
        status: { quota: 'disabled', usage: 'disabled' },
        quota: null,
        usage: null,
      };
    });

    const fallbackSummary: MekaHubQuotaSummary = {
      state: 'available',
      updatedAt: Date.now() - 10_000,
      windows: [
        {
          kind: 'week',
          label: null,
          remainingPercent: 64,
          resetsAt: futureIso,
          windowMinutes: 10080,
          models: [],
        },
      ],
    };
    const staleBeforeDisabled: MekaHubQuotaSummary = {
      state: 'available',
      updatedAt: Date.now() - 10_000,
      windows: [
        {
          kind: 'week',
          label: null,
          remainingPercent: 90,
          resetsAt: futureIso,
          windowMinutes: 10080,
          models: [],
        },
      ],
    };

    const catalog = makeCatalog([
      makeSource({
        sourceId: 'src_fallback',
        cindyShareId: 'sh-fallback',
        quotaSummary: fallbackSummary,
      }),
      makeSource({
        sourceId: 'src_live_disabled',
        cindyShareId: 'sh-live-disabled',
        quotaSummary: staleBeforeDisabled,
      }),
      makeSource({
        sourceId: 'src_psb_disabled',
        cindyShareId: 'sh-psb-disabled',
        quotaSummary: { state: 'disabled', updatedAt: Date.now(), windows: [] },
      }),
    ]);

    const { result } = renderHook(() => useMekaHubSourceQuotas({ catalog, enabled: true }));

    await waitFor(() => {
      expect(result.current.quotaBySourceId.get('src_live_disabled')?.state).toBe('disabled');
    });

    expect(result.current.quotaBySourceId.get('src_fallback')?.windows[0]?.remainingPercent).toBe(64);
    expect(result.current.quotaBySourceId.get('src_live_disabled')?.windows).toEqual([]);
    expect(result.current.quotaBySourceId.get('src_psb_disabled')?.state).toBe('disabled');
    expect(
      resolveMekaHubModelQuota(result.current.quotaBySourceId.get('src_live_disabled'), {
        wireModelId: 'gpt-5.4',
        nowMs: Date.now(),
      }),
    ).toBeNull();
  });

  it('reads local_self subscription, own_device subscription, and local_self ACP quotas', async () => {
    const resetsAtSec = Math.floor((Date.now() + 4 * 60 * 60 * 1000) / 1000);
    getCodexRateLimits.mockResolvedValue({
      account: { email: null, accountId: null, planType: 'pro' },
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 20, windowMinutes: 300, resetsAt: resetsAtSec },
        secondary: { usedPercent: 18, windowMinutes: 10080, resetsAt: resetsAtSec + 86400 },
      },
      rateLimitsByLimitId: null,
      rateLimitResetCredits: null,
      resetOffer: null,
    });
    deviceLinkInvoke.mockResolvedValue({
      fiveHour: { utilization: 10, resetsAt: resetsAtSec },
      sevenDay: { utilization: 35, resetsAt: resetsAtSec + 86400 },
    });
    const agUsage = {
      updatedAt: Date.now(),
      windows: [
        {
          label: 'Gemini 3.5',
          remainingPercent: 100,
          resetsAt: Date.now() + 4 * 60 * 60 * 1000,
          windowMinutes: 300,
          models: ['gemini-3.5-pro'],
        },
      ],
    };
    readPluginEngineUsageMock.mockReturnValue({
      result: Promise.resolve(agUsage),
      freshUntil: Date.now() + 60_000,
      value: agUsage,
    });

    const catalog = makeCatalog([
      makeSource({
        sourceId: 'src_local_codex',
        bindMode: 'local_self',
        membershipState: 'self_account',
        cindyShareId: null,
        deviceKey: null,
        localProviderId: 'openai',
        providerKind: 'subscription',
      }),
      makeSource({
        sourceId: 'src_own_claude',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostDeviceId: 'dev-mini',
        cindyShareId: null,
        deviceKey: 'dev-mini',
        localProviderId: 'anthropic',
        providerName: 'Anthropic',
        providerKind: 'subscription',
      }),
      makeSource({
        sourceId: 'src_local_ag',
        bindMode: 'local_self',
        membershipState: 'self_account',
        cindyShareId: null,
        deviceKey: null,
        localProviderId: 'plugin-engine:antigravity',
        providerName: 'Google Gemini',
        providerKind: 'plugin',
      }),
    ]);

    const { result } = renderHook(() => useMekaHubSourceQuotas({ catalog, enabled: true }));

    await waitFor(() => {
      expect(result.current.quotaBySourceId.get('src_local_codex')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_own_claude')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_local_ag')?.state).toBe('available');
    });

    const codexResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_local_codex'),
      { wireModelId: 'gpt-5.4', nowMs: Date.now() },
    );
    expect(codexResolved?.remainingPercent).toBe(82);

    const claudeResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_own_claude'),
      { wireModelId: 'claude-sonnet-4-6', nowMs: Date.now() },
    );
    expect(claudeResolved?.remainingPercent).toBe(65);

    const agResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_local_ag'),
      { wireModelId: 'gemini-3.5-pro', isAcp: true, nowMs: Date.now() },
    );
    expect(agResolved?.remainingPercent).toBe(100);
  });

  it('resolves Antigravity per-model pools precisely and flags short-term limit and rollup warnings', () => {
    const nowMs = Date.now();
    const summary: MekaHubQuotaSummary = {
      state: 'available',
      updatedAt: nowMs,
      windows: [
        {
          kind: 'pool',
          label: 'Gemini Pro',
          remainingPercent: 95,
          resetsAt: new Date(nowMs + 4 * 60 * 60 * 1000).toISOString(),
          windowMinutes: 300,
          models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
        },
        {
          kind: 'pool',
          label: 'Claude Pool',
          remainingPercent: 0,
          resetsAt: new Date(nowMs + 2 * 60 * 60 * 1000).toISOString(),
          windowMinutes: 300,
          models: ['claude-opus-4-6'],
        },
      ],
    };

    const gemini = resolveMekaHubModelQuota(summary, {
      wireModelId: 'gemini-3.5-pro',
      isAcp: true,
      nowMs,
    });
    expect(gemini?.remainingPercent).toBe(95);
    expect(gemini?.isExhausted).toBe(false);

    const claude = resolveMekaHubModelQuota(summary, {
      wireModelId: 'claude-opus-4-6',
      isAcp: true,
      nowMs,
    });
    expect(claude?.remainingPercent).toBe(0);
    expect(claude?.isExhausted).toBe(true);
    expect(claude?.isShortTermLimited).toBe(true);

    const rollup = summarizeMekaHubQuotas(
      [makeSource({ sourceId: 'src_ag', providerKind: 'plugin', providerName: 'Google Gemini' })],
      new Map([['src_ag', summary]]),
      nowMs,
    );
    expect(rollup.hasAnyQuota).toBe(true);
    expect(rollup.hasExhausted).toBe(true);
    expect(rollup.warningKind).toBe('limited');
  });

  it('aggregates multi-account share insights by window key using 1-decimal mean and earliest future reset', () => {
    const nowMs = Date.now();
    const earlierResetMs = nowMs + 2 * 60 * 60 * 1000;
    const laterResetMs = nowMs + 5 * 60 * 60 * 1000;
    const weekEarlierMs = nowMs + 2 * 24 * 60 * 60 * 1000;
    const weekLaterMs = nowMs + 6 * 24 * 60 * 60 * 1000;

    const summary = normalizeShareInsightsToQuotaSummary(
      {
        version: 1,
        capabilities: { quota: true, usage: false },
        status: { quota: 'ready', usage: 'not-requested' },
        quota: {
          group: true,
          partial: false,
          accounts: [
            {
              state: 'ready',
              updatedAt: nowMs - 5_000,
              windows: [
                {
                  kind: 'session',
                  label: null,
                  remainingPercent: 0,
                  resetsAt: earlierResetMs,
                  windowMinutes: 300,
                },
                {
                  kind: 'week',
                  label: null,
                  remainingPercent: 40,
                  resetsAt: weekLaterMs,
                  windowMinutes: 10080,
                },
              ],
              balance: null,
            },
            {
              state: 'ready',
              updatedAt: nowMs,
              windows: [
                {
                  kind: 'session',
                  label: null,
                  remainingPercent: 60.5,
                  resetsAt: laterResetMs,
                  windowMinutes: 300,
                },
                {
                  kind: 'week',
                  label: null,
                  remainingPercent: 80.2,
                  resetsAt: weekEarlierMs,
                  windowMinutes: 10080,
                },
              ],
              balance: null,
            },
          ],
        },
        usage: null,
      },
      nowMs,
    );

    expect(summary).toEqual({
      state: 'available',
      updatedAt: nowMs,
      accountCount: 2,
      windows: [
        {
          kind: 'session',
          label: null,
          remainingPercent: 30.3,
          resetsAt: new Date(earlierResetMs).toISOString(),
          windowMinutes: 300,
          models: [],
        },
        {
          kind: 'week',
          label: null,
          remainingPercent: 60.1,
          resetsAt: new Date(weekEarlierMs).toISOString(),
          windowMinutes: 10080,
          models: [],
        },
      ],
    });

    const resolved = resolveMekaHubModelQuota(summary, {
      wireModelId: 'gpt-5.4',
      nowMs,
    });
    expect(resolved?.isExhausted).toBe(false);
    expect(resolved?.remainingPercent).toBe(60);
  });

  it('reads Antigravity 3-account pool and OpenAI subscription pool with codex buckets via maker:subscription-accounts on own_device and local_self, and falls back when unconfigured', async () => {
    const nowMs = Date.now();
    const agReset1 = nowMs + 2 * 24 * 60 * 60 * 1000;
    const agReset2 = nowMs + 5 * 24 * 60 * 60 * 1000;
    const codexResetSec = Math.floor((nowMs + 4 * 24 * 60 * 60 * 1000) / 1000);

    const antigravityPool = {
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      configured: true,
      strategy: 'balanced',
      accounts: [
        {
          id: 'ag-1',
          paused: false,
          limit: 0,
          weight: 1,
          directory: '/a1',
          status: 'ready',
          running: 0,
          usage: {
            plugin: {
              updatedAt: nowMs - 2_000,
              windows: [
                {
                  label: 'Gemini Models · weekly',
                  remainingPercent: 99.69,
                  resetsAt: agReset2,
                  windowMinutes: 10080,
                  models: ['gemini-3.5-pro'],
                },
              ],
            },
          },
        },
        {
          id: 'ag-2',
          paused: false,
          limit: 0,
          weight: 1,
          directory: '/a2',
          status: 'ready',
          running: 0,
          usage: {
            plugin: {
              updatedAt: nowMs - 1_000,
              windows: [
                {
                  label: 'Gemini Models · weekly',
                  remainingPercent: 77.32,
                  resetsAt: agReset1,
                  windowMinutes: 10080,
                  models: ['gemini-3.5-pro'],
                },
              ],
            },
          },
        },
        {
          id: 'ag-3',
          paused: false,
          limit: 0,
          weight: 1,
          directory: '/a3',
          status: 'ready',
          running: 0,
          usage: {
            plugin: {
              updatedAt: nowMs,
              windows: [
                {
                  label: 'Gemini Models · weekly',
                  remainingPercent: 85.55,
                  resetsAt: agReset2,
                  windowMinutes: 10080,
                  models: ['gemini-3.5-pro'],
                },
              ],
            },
          },
        },
      ],
    };

    const openAiPool = {
      providerId: 'openai',
      kind: 'openai',
      configured: true,
      strategy: 'balanced',
      accounts: [
        {
          id: 'default',
          paused: false,
          limit: 0,
          weight: 1,
          directory: '/o-default',
          status: 'unavailable',
          running: 0,
        },
        {
          id: 'member-1',
          paused: false,
          limit: 0,
          weight: 1,
          directory: '/o-member-1',
          status: 'ready',
          running: 0,
          usage: {
            codex: {
              planType: 'pro',
              credits: null,
              buckets: {
                codex: {
                  limitId: 'codex',
                  limitName: null,
                  updatedAt: nowMs,
                  primary: { usedPercent: 12, windowMinutes: 300, resetsAt: codexResetSec },
                  secondary: { usedPercent: 9, windowMinutes: 10080, resetsAt: codexResetSec },
                },
              },
            },
          },
        },
      ],
    };

    deviceLinkInvoke.mockImplementation(async (_deviceId: string, channel: string, args?: unknown[]) => {
      if (channel === 'maker:subscription-accounts') {
        const cmd = args?.[0] as { providerId?: string } | undefined;
        if (cmd?.providerId === 'acp-plugin:_root__cindy-antigravity-acp:agy') return antigravityPool;
        if (cmd?.providerId === 'openai') return openAiPool;
        return { configured: false, accounts: [] };
      }
      if (channel === 'maker:usage:codex-rate-limits') {
        throw new Error('rate-limits unsupported');
      }
      if (channel === 'maker:usage:account') {
        return {
          limitId: 'codex',
          primary: { usedPercent: 15, windowMinutes: 300, resetsAt: codexResetSec },
          secondary: { usedPercent: 25, windowMinutes: 10080, resetsAt: codexResetSec },
        };
      }
      return null;
    });

    subscriptionAccountsCommand.mockImplementation(async (cmd: { providerId?: string }) => {
      if (cmd.providerId === 'openai') return openAiPool;
      return { configured: false, accounts: [] };
    });

    const catalog = makeCatalog([
      makeSource({
        sourceId: 'src_oregon_ag',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostDeviceId: 'dev-oregon',
        cindyShareId: null,
        deviceKey: 'dev-oregon',
        localProviderId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        providerName: 'Antigravity',
        providerKind: 'plugin',
      }),
      makeSource({
        sourceId: 'src_oregon_openai',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostDeviceId: 'dev-oregon',
        cindyShareId: null,
        deviceKey: 'dev-oregon',
        localProviderId: 'openai',
        providerName: 'OpenAI',
        providerKind: 'subscription',
      }),
      makeSource({
        sourceId: 'src_local_openai_pool',
        bindMode: 'local_self',
        membershipState: 'self_account',
        hostDeviceId: 'dev-self',
        cindyShareId: null,
        deviceKey: null,
        localProviderId: 'openai',
        providerName: 'OpenAI Local',
        providerKind: 'subscription',
      }),
      makeSource({
        sourceId: 'src_remote_fallback_codex',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostDeviceId: 'dev-legacy',
        cindyShareId: null,
        deviceKey: 'dev-legacy',
        localProviderId: 'openai-sub-legacy',
        providerName: 'OpenAI Legacy',
        providerKind: 'subscription',
      }),
    ]);

    const { result } = renderHook(() => useMekaHubSourceQuotas({ catalog, enabled: true }));

    await waitFor(() => {
      expect(result.current.quotaBySourceId.get('src_oregon_ag')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_oregon_openai')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_local_openai_pool')?.state).toBe('available');
      expect(result.current.quotaBySourceId.get('src_remote_fallback_codex')?.state).toBe('available');
    });

    const agSummary = result.current.quotaBySourceId.get('src_oregon_ag')!;
    expect(agSummary.accountCount).toBe(3);
    expect(agSummary.windows).toHaveLength(1);
    expect(agSummary.windows[0]!.remainingPercent).toBe(87.5);
    expect(agSummary.windows[0]!.resetsAt).toBe(new Date(agReset1).toISOString());
    expect(readPluginEngineUsageMock).not.toHaveBeenCalled();

    const openAiResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_oregon_openai'),
      { wireModelId: 'gpt-5.4', nowMs },
    );
    expect(openAiResolved?.remainingPercent).toBe(91);

    const localPoolResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_local_openai_pool'),
      { wireModelId: 'gpt-5.4', nowMs },
    );
    expect(localPoolResolved?.remainingPercent).toBe(91);

    const legacyFallbackResolved = resolveMekaHubModelQuota(
      result.current.quotaBySourceId.get('src_remote_fallback_codex'),
      { wireModelId: 'gpt-5.4', nowMs },
    );
    expect(legacyFallbackResolved?.remainingPercent).toBe(75);
  });

  it('skips quota IPC fetches for own_device sources blocked by DeviceLink status or reachability', async () => {
    const catalog = makeCatalog([
      makeSource({
        sourceId: 'src_own_stopped',
        bindMode: 'own_device',
        membershipState: 'self_account',
        hostDeviceId: 'dev-oregon',
        cindyShareId: null,
        deviceKey: 'dev-oregon',
        localProviderId: 'openai',
        providerName: 'OpenAI',
        providerKind: 'subscription',
        hostOnline: true,
      }),
    ]);

    const { result } = renderHook(() =>
      useMekaHubSourceQuotas({
        catalog,
        enabled: true,
        deviceLink: {
          linkStatus: 'stopped',
          selectableDevicesLoaded: true,
          selectableDeviceIds: new Set<string>(),
          onlineDeviceIds: new Set<string>(),
          selfDeviceId: 'dev-self',
        },
      }),
    );

    await waitFor(() => {
      expect(result.current.quotaBySourceId.size).toBe(0);
    });
    expect(deviceLinkInvoke).not.toHaveBeenCalled();
  });

  it('merges 2-account Gemini pool windows with differing models into 4 unique rows and unions models accurately', () => {
    const nowMs = Date.now();
    const reset5hEarly = nowMs + 2 * 60 * 60 * 1000;
    const reset5hLate = nowMs + 4 * 60 * 60 * 1000;
    const resetWeekEarly = nowMs + 2 * 24 * 60 * 60 * 1000;
    const resetWeekLate = nowMs + 5 * 24 * 60 * 60 * 1000;

    const summary = normalizeSubscriptionPoolToQuotaSummary(
      {
        providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
        configured: true,
        strategy: 'balanced',
        accounts: [
          {
            id: 'gem-1',
            paused: false,
            limit: 0,
            weight: 1,
            directory: '/g1',
            status: 'ready',
            running: 0,
            usage: {
              plugin: {
                updatedAt: nowMs - 2_000,
                windows: [
                  {
                    label: 'Gemini Models · weekly',
                    remainingPercent: 90,
                    resetsAt: resetWeekLate,
                    windowMinutes: 10080,
                    models: ['gemini-3.5-pro'],
                  },
                  {
                    label: 'Gemini Models · 5h',
                    remainingPercent: 100,
                    resetsAt: reset5hLate,
                    windowMinutes: 300,
                    models: [],
                  },
                  {
                    label: 'Claude and GPT models · weekly',
                    remainingPercent: 50,
                    resetsAt: resetWeekLate,
                    windowMinutes: 10080,
                    models: ['claude-opus-4-6'],
                  },
                  {
                    label: 'Claude and GPT models · 5h',
                    remainingPercent: 20,
                    resetsAt: reset5hLate,
                    windowMinutes: 300,
                    models: ['claude-opus-4-6'],
                  },
                ],
              },
            },
          },
          {
            id: 'gem-2',
            paused: false,
            limit: 0,
            weight: 1,
            directory: '/g2',
            status: 'ready',
            running: 0,
            usage: {
              plugin: {
                updatedAt: nowMs,
                windows: [
                  {
                    label: ' gemini models · weekly ',
                    remainingPercent: 70,
                    resetsAt: resetWeekEarly,
                    windowMinutes: 10080,
                    models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
                  },
                  {
                    label: 'Gemini Models · 5h',
                    remainingPercent: 60,
                    resetsAt: reset5hEarly,
                    windowMinutes: 300,
                    models: ['gemini-3.5-flash'],
                  },
                  {
                    label: 'Claude and GPT models · weekly',
                    remainingPercent: 30,
                    resetsAt: resetWeekEarly,
                    windowMinutes: 10080,
                    models: ['gpt-5.4'],
                  },
                  {
                    label: 'Claude and GPT models · 5h',
                    remainingPercent: 80,
                    resetsAt: reset5hEarly,
                    windowMinutes: 300,
                    models: ['gpt-5.4'],
                  },
                ],
              },
            },
          },
        ],
      } as never,
      true,
      nowMs,
    );

    expect(summary).toEqual({
      state: 'available',
      updatedAt: nowMs,
      accountCount: 2,
      windows: [
        {
          kind: 'pool',
          label: 'Gemini Models · weekly',
          remainingPercent: 80,
          resetsAt: new Date(resetWeekEarly).toISOString(),
          windowMinutes: 10080,
          models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
        },
        {
          kind: 'pool',
          label: 'Gemini Models · 5h',
          remainingPercent: 80,
          resetsAt: new Date(reset5hEarly).toISOString(),
          windowMinutes: 300,
          models: ['gemini-3.5-flash'],
        },
        {
          kind: 'pool',
          label: 'Claude and GPT models · weekly',
          remainingPercent: 40,
          resetsAt: new Date(resetWeekEarly).toISOString(),
          windowMinutes: 10080,
          models: ['claude-opus-4-6', 'gpt-5.4'],
        },
        {
          kind: 'pool',
          label: 'Claude and GPT models · 5h',
          remainingPercent: 50,
          resetsAt: new Date(reset5hEarly).toISOString(),
          windowMinutes: 300,
          models: ['claude-opus-4-6', 'gpt-5.4'],
        },
      ],
    });
  });

  it('keeps unlabeled windows with different model lists in separate buckets and deduplicates stale PSB fallback summaries', async () => {
    const nowMs = Date.now();
    const resetIsoA = new Date(nowMs + 2 * 60 * 60 * 1000).toISOString();
    const resetIsoB = new Date(nowMs + 4 * 60 * 60 * 1000).toISOString();

    const unlabeled = normalizeShareInsightsToQuotaSummary(
      {
        version: 1,
        capabilities: { quota: true, usage: false },
        status: { quota: 'ready', usage: 'not-requested' },
        quota: {
          group: true,
          partial: false,
          accounts: [
            {
              state: 'ready',
              updatedAt: nowMs,
              windows: [
                {
                  kind: 'scoped',
                  label: null,
                  remainingPercent: 80,
                  resetsAt: nowMs + 2 * 60 * 60 * 1000,
                  windowMinutes: 300,
                  models: ['gemini-3.5-pro'],
                },
                {
                  kind: 'scoped',
                  label: null,
                  remainingPercent: 20,
                  resetsAt: nowMs + 4 * 60 * 60 * 1000,
                  windowMinutes: 300,
                  models: ['claude-opus-4-6'],
                },
              ],
              balance: null,
            },
          ],
        },
        usage: null,
      },
      nowMs,
    );
    expect(unlabeled?.windows).toHaveLength(2);
    expect(unlabeled?.windows.map((w) => w.models)).toEqual([['gemini-3.5-pro'], ['claude-opus-4-6']]);

    const staleFallbackCatalog = makeCatalog([
      makeSource({
        sourceId: 'src_stale_gemini',
        providerKind: 'plugin',
        providerName: 'Google Gemini',
        quotaSummary: {
          state: 'available',
          updatedAt: nowMs,
          accountCount: 2,
          windows: [
            { kind: 'pool', label: 'Gemini Models · weekly', remainingPercent: 100, resetsAt: resetIsoB, windowMinutes: 10080, models: ['gemini-3.5-pro'] },
            { kind: 'pool', label: 'Gemini Models · weekly', remainingPercent: 60, resetsAt: resetIsoA, windowMinutes: 10080, models: ['gemini-3.5-flash'] },
          ],
        },
      }),
    ]);

    const { result } = renderHook(() =>
      useMekaHubSourceQuotas({ catalog: staleFallbackCatalog, enabled: false }),
    );
    const deduped = result.current.quotaBySourceId.get('src_stale_gemini');
    expect(deduped?.windows).toEqual([
      {
        kind: 'pool',
        label: 'Gemini Models · weekly',
        remainingPercent: 80,
        resetsAt: resetIsoA,
        windowMinutes: 10080,
        models: ['gemini-3.5-pro', 'gemini-3.5-flash'],
      },
    ]);
  });

  it('preserves past resetsAt across PSB fallback and plugin single/multi-account windows for resetPending and RESET_PENDING_MAX_MS eviction', () => {
    const nowMs = Date.now();
    const justExpiredMs = nowMs - 60_000;
    const staleExpiredMs = nowMs - RESET_PENDING_MAX_MS - 60_000;
    const justExpiredIso = new Date(justExpiredMs).toISOString();
    const staleExpiredIso = new Date(staleExpiredMs).toISOString();

    const pluginJustExpired = normalizePluginUsageToQuotaSummary(
      {
        updatedAt: nowMs - 10_000,
        windows: [
          {
            label: 'Gemini Models · 5h',
            remainingPercent: 0,
            resetsAt: justExpiredMs,
            windowMinutes: 300,
            models: ['gemini-3.5-pro'],
          },
        ],
      },
      nowMs,
    );
    expect(pluginJustExpired?.windows[0]?.resetsAt).toBe(justExpiredIso);
    const resolvedJustExpired = resolveMekaHubModelQuota(pluginJustExpired, {
      wireModelId: 'gemini-3.5-pro',
      isAcp: true,
      nowMs,
    });
    expect(resolvedJustExpired?.resetPending).toBe(true);
    expect(resolvedJustExpired?.isExhausted).toBe(false);

    const pluginStaleExpired = normalizePluginUsageToQuotaSummary(
      {
        updatedAt: nowMs - 10_000,
        windows: [
          {
            label: 'Gemini Models · 5h',
            remainingPercent: 0,
            resetsAt: staleExpiredMs,
            windowMinutes: 300,
            models: ['gemini-3.5-pro'],
          },
        ],
      },
      nowMs,
    );
    expect(pluginStaleExpired?.windows[0]?.resetsAt).toBe(staleExpiredIso);
    expect(
      resolveMekaHubModelQuota(pluginStaleExpired, {
        wireModelId: 'gemini-3.5-pro',
        isAcp: true,
        nowMs,
      }),
    ).toBeNull();

    const psbFallbackCatalog = makeCatalog([
      makeSource({
        sourceId: 'src_psb_just_expired',
        providerKind: 'plugin',
        providerName: 'Google Gemini',
        quotaSummary: {
          state: 'available',
          updatedAt: nowMs - 5_000,
          accountCount: 2,
          windows: [
            { kind: 'pool', label: 'Gemini Models · 5h', remainingPercent: 0, resetsAt: staleExpiredIso, windowMinutes: 300, models: ['gemini-3.5-pro'] },
            { kind: 'pool', label: 'Gemini Models · 5h', remainingPercent: 0, resetsAt: justExpiredIso, windowMinutes: 300, models: ['gemini-3.5-flash'] },
          ],
        },
      }),
      makeSource({
        sourceId: 'src_psb_stale_expired',
        providerKind: 'plugin',
        providerName: 'Google Gemini',
        quotaSummary: {
          state: 'available',
          updatedAt: nowMs - 5_000,
          windows: [
            { kind: 'pool', label: 'Gemini Models · 5h', remainingPercent: 0, resetsAt: staleExpiredIso, windowMinutes: 300, models: ['gemini-3.5-pro'] },
          ],
        },
      }),
    ]);

    const { result } = renderHook(() =>
      useMekaHubSourceQuotas({ catalog: psbFallbackCatalog, enabled: false }),
    );
    const mixedSummary = result.current.quotaBySourceId.get('src_psb_just_expired');
    expect(mixedSummary?.windows[0]?.resetsAt).toBe(justExpiredIso);
    const mixedResolved = resolveMekaHubModelQuota(mixedSummary, {
      wireModelId: 'gemini-3.5-pro',
      isAcp: true,
      nowMs,
    });
    expect(mixedResolved?.resetPending).toBe(true);
    expect(mixedResolved?.isExhausted).toBe(false);

    const staleSummary = result.current.quotaBySourceId.get('src_psb_stale_expired');
    expect(staleSummary?.windows[0]?.resetsAt).toBe(staleExpiredIso);
    expect(
      resolveMekaHubModelQuota(staleSummary, {
        wireModelId: 'gemini-3.5-pro',
        isAcp: true,
        nowMs,
      }),
    ).toBeNull();
  });

  it('preserves effective pool accountCount and sanitized accountsBySourceId for share with unavailable slots and own_device with limited slots', async () => {
    const nowMs = Date.now();
    const futureMs = nowMs + 4 * 60 * 60 * 1000;
    const futureSec = Math.floor(futureMs / 1000);

    providerShareCommand.mockResolvedValue({
      version: 1,
      capabilities: { quota: true, usage: false },
      status: { quota: 'ready', usage: 'not-requested' },
      quota: {
        group: true,
        partial: true,
        accounts: [
          {
            state: 'ready',
            updatedAt: nowMs - 1_000,
            windows: [
              { kind: 'week', label: null, remainingPercent: 80, resetsAt: futureMs, windowMinutes: 10080 },
            ],
            balance: null,
          },
          {
            state: 'unavailable',
            updatedAt: null,
            windows: [],
            balance: null,
          },
          {
            state: 'unsupported',
            updatedAt: null,
            windows: [],
            balance: null,
          },
        ],
      },
      usage: null,
    });

    deviceLinkInvoke.mockResolvedValue({
      providerId: 'openai',
      configured: true,
      strategy: 'least-used',
      accounts: [
        {
          id: 'secret-acct-1',
          identity: 'alice@example.com',
          signedInIdentity: 'alice@example.com',
          directory: '/secret/dir-1',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'ready',
          usage: {
            codex: {
              buckets: {
                codex: {
                  limitId: 'codex',
                  limitName: null,
                  updatedAt: nowMs - 2_000,
                  primary: { usedPercent: 20, windowMinutes: 300, resetsAt: futureSec },
                  secondary: null,
                },
              },
              credits: null,
            },
          },
        },
        {
          id: 'secret-acct-2',
          identity: 'bob@example.com',
          directory: '/secret/dir-2',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'limited',
          usage: {
            codex: {
              buckets: {
                codex: {
                  limitId: 'codex',
                  limitName: null,
                  updatedAt: nowMs - 1_500,
                  primary: { usedPercent: 100, windowMinutes: 300, resetsAt: futureSec },
                  secondary: null,
                },
              },
              credits: null,
            },
          },
        },
        {
          id: 'secret-acct-3',
          identity: 'cara@example.com',
          directory: '/secret/dir-3',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'unavailable',
        },
        {
          id: 'paused-acct',
          identity: 'paused@example.com',
          directory: '/secret/dir-4',
          paused: true,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'ready',
        },
        {
          id: 'signed-out-acct',
          identity: 'out@example.com',
          directory: '/secret/dir-5',
          paused: false,
          limit: 5,
          weight: 1,
          running: 0,
          status: 'signed-out',
        },
      ],
    });

    const shareSource = makeSource({
      sourceId: 'src_share_partial',
      bindMode: 'share',
      cindyShareId: 'sh-partial',
    });
    const ownSource = makeSource({
      sourceId: 'src_own_mixed',
      bindMode: 'own_device',
      cindyShareId: null,
      deviceKey: 'dev-own',
      hostDeviceId: 'dev-own',
      membershipState: 'self_account',
    });

    const { result } = renderHook(() =>
      useMekaHubSourceQuotas({
        catalog: makeCatalog([shareSource, ownSource]),
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.accountsBySourceId.get('src_share_partial')).toHaveLength(2);
      expect(result.current.accountsBySourceId.get('src_own_mixed')).toHaveLength(3);
    });

    const shareSummary = result.current.quotaBySourceId.get('src_share_partial');
    expect(shareSummary?.accountCount).toBe(2);
    expect(shareSummary?.windows[0]?.remainingPercent).toBe(80);
    const shareAccounts = result.current.accountsBySourceId.get('src_share_partial')!;
    expect(shareAccounts.map((a) => a.state)).toEqual(['ready', 'unavailable']);

    const ownSummary = result.current.quotaBySourceId.get('src_own_mixed');
    expect(ownSummary?.accountCount).toBe(3);
    expect(ownSummary?.windows[0]?.remainingPercent).toBe(40);
    const ownAccounts = result.current.accountsBySourceId.get('src_own_mixed')!;
    expect(ownAccounts.map((a) => a.state)).toEqual(['ready', 'limited', 'unavailable']);
    for (const acct of ownAccounts) {
      expect(Object.keys(acct).sort()).toEqual(['state', 'updatedAt', 'windows']);
    }

    const rollup = summarizeMekaHubQuotas(
      [shareSource, ownSource],
      result.current.quotaBySourceId,
      nowMs,
    );
    expect(rollup.sources.find((s) => s.source.sourceId === 'src_share_partial')?.accountCount).toBe(2);
    expect(rollup.sources.find((s) => s.source.sourceId === 'src_own_mixed')?.accountCount).toBe(3);

    const resolvedModel = resolveMekaHubModelQuota(ownSummary, {
      wireModelId: 'gpt-5.4',
      nowMs,
    });
    expect(resolvedModel?.accountCount).toBe(3);
  });

  it('never exposes accountCount or accountsBySourceId when quota is disabled and clears live data on account switch', async () => {
    const nowMs = Date.now();
    const futureMs = nowMs + 4 * 60 * 60 * 1000;

    setDataOwnerGeneration('owner-a', 1);

    providerShareCommand.mockImplementation(async ({ shareId }: { shareId: string }) => {
      if (shareId === 'sh-disabled') {
        return {
          version: 1,
          capabilities: { quota: false, usage: false },
          status: { quota: 'disabled', usage: 'disabled' },
          quota: null,
          usage: null,
        };
      }
      return {
        version: 1,
        capabilities: { quota: true, usage: false },
        status: { quota: 'ready', usage: 'not-requested' },
        quota: {
          group: true,
          partial: false,
          accounts: [
            {
              state: 'ready',
              updatedAt: nowMs,
              windows: [{ kind: 'week', label: null, remainingPercent: 90, resetsAt: futureMs, windowMinutes: 10080 }],
              balance: null,
            },
            {
              state: 'ready',
              updatedAt: nowMs,
              windows: [{ kind: 'week', label: null, remainingPercent: 70, resetsAt: futureMs, windowMinutes: 10080 }],
              balance: null,
            },
          ],
        },
        usage: null,
      };
    });

    const disabledSource = makeSource({
      sourceId: 'src_disabled',
      cindyShareId: 'sh-disabled',
      quotaSummary: {
        state: 'available',
        updatedAt: nowMs - 10_000,
        accountCount: 3,
        windows: [
          { kind: 'week', label: null, remainingPercent: 50, resetsAt: new Date(futureMs).toISOString(), windowMinutes: 10080, models: [] },
        ],
      },
    });
    const activeSource = makeSource({
      sourceId: 'src_active_pool',
      cindyShareId: 'sh-active',
    });

    const catalog = makeCatalog([disabledSource, activeSource]);
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useMekaHubSourceQuotas({ catalog, enabled }),
      { initialProps: { enabled: true } },
    );

    await waitFor(() => {
      expect(result.current.quotaBySourceId.get('src_disabled')?.state).toBe('disabled');
      expect(result.current.accountsBySourceId.get('src_active_pool')).toHaveLength(2);
    });

    const disabledEffective = result.current.quotaBySourceId.get('src_disabled');
    expect(disabledEffective?.state).toBe('disabled');
    expect(disabledEffective?.accountCount).toBeUndefined();
    expect(disabledEffective?.windows).toEqual([]);
    expect(result.current.accountsBySourceId.has('src_disabled')).toBe(false);

    rerender({ enabled: false });
    act(() => {
      setDataOwnerGeneration('owner-b', 2);
    });

    expect(result.current.accountsBySourceId.size).toBe(0);
    expect(result.current.quotaBySourceId.has('src_active_pool')).toBe(false);
  });
});
