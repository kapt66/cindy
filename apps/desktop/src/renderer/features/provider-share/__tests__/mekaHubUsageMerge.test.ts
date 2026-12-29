import { describe, expect, it } from 'vitest';

import type { MekaProviderHubSharedSource } from '../../../../shared/mekaProviderHub';
import type {
  ProviderOwnUsageView,
  ProviderShareMemberView,
  ProviderUsageHistoryView,
} from '../../../../shared/providerShare';
import type { ProviderShareUsageDetails } from '../../../../shared/providerShareInsights';
import {
  MEKA_HUB_SELF_PARTY_KEY,
  mergeMekaHubUsageSources,
  type MekaHubUsageSourceInput,
} from '../mekaHubUsageMerge';
import { summarizeUsageRows } from '../providerUsageStats';

function makeSource(
  overrides: Partial<MekaProviderHubSharedSource> & { sourceId: string },
): MekaProviderHubSharedSource {
  return {
    ownerPersonId: 1,
    ownerName: 'Owner A',
    hostDeviceId: 'dev-1',
    hostDeviceName: 'Mac Studio',
    localProviderId: 'anthropic-1',
    providerName: 'Claude Max',
    providerKind: 'subscription',
    cindyShareId: null,
    deviceKey: null,
    bindMode: 'own_device',
    membershipState: 'synced',
    hostOnline: true,
    sourceStatus: 'open',
    lastError: null,
    quotaSummary: null,
    models: [],
    ...overrides,
  };
}

describe('mergeMekaHubUsageSources', () => {
  it('merges self usage across own_device and share isYou parties into meka:self with max lastUsedAt', () => {
    const ownSource = makeSource({
      sourceId: 'src-own',
      bindMode: 'own_device',
      providerName: 'Claude Own',
      hostDeviceName: 'Workstation',
    });
    const shareSource = makeSource({
      sourceId: 'src-share',
      bindMode: 'share',
      providerName: 'Codex Team',
      hostDeviceName: 'Mac Mini',
      cindyShareId: 'share-1',
    });

    const ownHistory: ProviderUsageHistoryView = {
      providerId: 'anthropic-1',
      todayKey: '2026-10-19',
      coverageStart: '2026-10-05',
      self: {
        lastUsedAt: 1000,
        days: [
          {
            providerId: 'anthropic-1',
            memberKey: null,
            day: '2026-10-19',
            kind: 'anthropic',
            model: 'claude-sonnet-4-5',
            turns: 3,
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 200,
            cacheCreateTokens: 100,
            amount: { amount: 0.12, currency: 'USD' },
          },
        ],
      },
      members: [],
      relays: [],
    };

    const sharedUsage: ProviderShareUsageDetails = {
      todayKey: '2026-10-20',
      coverageStart: '2026-10-01',
      parties: [
        {
          key: 'guest-self',
          displayName: 'Me On Share',
          avatarUrl: 'https://example.com/me.png',
          isYou: true,
          isOwner: false,
          isRelay: false,
          lastUsedAt: 2500,
          days: [
            {
              day: '2026-10-20',
              kind: 'codex',
              model: 'gpt-5-codex',
              turns: 2,
              inputTokens: 400,
              outputTokens: 300,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: { amount: 0.08, currency: 'USD' },
            },
          ],
        },
      ],
    };

    const result = mergeMekaHubUsageSources(
      [
        {
          source: ownSource,
          status: 'ready',
          history: ownHistory,
          selfDisplayName: 'Local User',
        },
        {
          source: shareSource,
          status: 'ready',
          sharedUsage,
        },
      ],
      { fallbackTodayKey: '2026-10-18' },
    );

    expect(result.hasAnyData).toBe(true);
    expect(result.includedCount).toBe(2);
    expect(result.totalCount).toBe(2);
    expect(result.usage?.todayKey).toBe('2026-10-20');
    expect(result.usage?.coverageStart).toBe('2026-10-01');
    expect(result.usage?.parties).toHaveLength(1);

    const selfParty = result.usage?.parties[0];
    expect(selfParty?.key).toBe(MEKA_HUB_SELF_PARTY_KEY);
    expect(selfParty?.isYou).toBe(true);
    expect(selfParty?.isOwner).toBe(true);
    expect(selfParty?.lastUsedAt).toBe(2500);
    expect(selfParty?.avatarUrl).toBe('https://example.com/me.png');
    expect(selfParty?.days).toHaveLength(2);
  });

  it('namespaces non-self parties by sourceId so identical bare memberId or displayName never collide across sources', () => {
    const sourceA = makeSource({
      sourceId: 'src-a',
      bindMode: 'own_device',
      providerName: 'Claude A',
      hostDeviceName: 'Box A',
    });
    const sourceB = makeSource({
      sourceId: 'src-b',
      bindMode: 'share',
      providerName: 'Claude B',
      hostDeviceName: 'Box B',
      cindyShareId: 'share-b',
    });

    const membersA: ProviderShareMemberView[] = [
      {
        memberId: 'shared-id',
        displayName: 'Alice',
        note: 'Design',
        avatarUrl: null,
        status: 'active',
        joinedAt: '2026-10-01T00:00:00Z',
        lastUsedAt: 100,
        runningTasks: 0,
        region: 'global',
        models: [],
      },
    ];

    const historyA: ProviderUsageHistoryView = {
      providerId: 'anthropic-1',
      todayKey: '2026-10-20',
      coverageStart: '2026-10-10',
      self: { lastUsedAt: null, days: [] },
      members: [
        {
          shareId: 'share-a',
          memberId: 'shared-id',
          lastUsedAt: 100,
          days: [
            {
              providerId: 'anthropic-1',
              memberKey: null,
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 1,
              inputTokens: 100,
              outputTokens: 50,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
      ],
      relays: [
        {
          deviceId: 'relay-1',
          deviceName: 'Mac Relay',
          lastUsedAt: 90,
          days: [
            {
              providerId: 'anthropic-1',
              memberKey: null,
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 1,
              inputTokens: 50,
              outputTokens: 20,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
      ],
    };

    const sharedUsageB: ProviderShareUsageDetails = {
      todayKey: '2026-10-20',
      coverageStart: '2026-10-12',
      parties: [
        {
          key: 'member:shared-id',
          displayName: 'Alice',
          avatarUrl: null,
          isYou: false,
          isOwner: false,
          isRelay: false,
          lastUsedAt: 200,
          days: [
            {
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 4,
              inputTokens: 500,
              outputTokens: 200,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
        {
          key: 'relay:relay-1',
          displayName: 'Mac Relay',
          avatarUrl: null,
          isYou: false,
          isOwner: false,
          isRelay: true,
          lastUsedAt: 150,
          days: [
            {
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 2,
              inputTokens: 80,
              outputTokens: 40,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
      ],
    };

    const result = mergeMekaHubUsageSources([
      { source: sourceA, status: 'ready', history: historyA, members: membersA },
      { source: sourceB, status: 'ready', sharedUsage: sharedUsageB },
    ]);

    const keys = result.usage?.parties.map((p) => p.key) ?? [];
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(keys).toContain('src-a:member:shared-id');
    expect(keys).toContain('src-a:relay:relay-1');
    expect(keys).toContain('src-b:member:shared-id');
    expect(keys).toContain('src-b:relay:relay-1');

    const aliceA = result.usage?.parties.find((p) => p.key === 'src-a:member:shared-id');
    const aliceB = result.usage?.parties.find((p) => p.key === 'src-b:member:shared-id');
    expect(aliceA?.displayName).toContain('Claude A · Box A');
    expect(aliceB?.displayName).toContain('Claude B · Box B');
    const relayA = result.usage?.parties.find((p) => p.key === 'src-a:relay:relay-1');
    const relayB = result.usage?.parties.find((p) => p.key === 'src-b:relay:relay-1');
    expect(relayA?.isRelay).toBe(true);
    expect(relayB?.isRelay).toBe(true);
  });

  it('preserves raw mixed-currency days so upstream summarizeUsageRows mixedCurrency guard activates', () => {
    const srcUsd = makeSource({ sourceId: 'src-usd', providerName: 'Anthropic' });
    const srcCny = makeSource({ sourceId: 'src-cny', providerName: 'DeepSeek' });

    const result = mergeMekaHubUsageSources([
      {
        source: srcUsd,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-20',
          parties: [
            {
              key: 'me',
              displayName: 'Me',
              avatarUrl: null,
              isYou: true,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 1000,
              days: [
                {
                  day: '2026-10-20',
                  kind: 'anthropic',
                  model: 'claude-sonnet-4-5',
                  turns: 1,
                  inputTokens: 1000,
                  outputTokens: 500,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: { amount: 1.5, currency: 'USD' },
                },
              ],
            },
          ],
        },
      },
      {
        source: srcCny,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-20',
          parties: [
            {
              key: 'me',
              displayName: 'Me',
              avatarUrl: null,
              isYou: true,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 2000,
              days: [
                {
                  day: '2026-10-20',
                  kind: 'openai',
                  model: 'deepseek-chat',
                  turns: 2,
                  inputTokens: 2000,
                  outputTokens: 1000,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: { amount: 8.0, currency: 'CNY' },
                },
              ],
            },
          ],
        },
      },
    ]);

    const days = result.usage?.parties[0]?.days ?? [];
    expect(days).toHaveLength(2);
    expect(days.map((d) => d.amount?.currency)).toEqual(['USD', 'CNY']);

    const summary = summarizeUsageRows(
      days.map((day) => ({
        ...day,
        providerId: 'meka',
        party: MEKA_HUB_SELF_PARTY_KEY,
        computer: null,
        memberKey: null,
      })),
    );
    expect(summary.turns).toBe(3);
    expect(summary.tokens).toBe(4500);
    expect(summary.amount).toBeNull();
  });

  it('supports legacy own-usage fallback and aggregates non-ready source counters cleanly', () => {
    const legacyOwn: ProviderOwnUsageView = {
      providerId: 'openai-1',
      local: {
        deviceId: 'dev-legacy',
        deviceName: 'Old Box',
        lastUsedAt: 500,
        models: [
          {
            providerId: 'openai-1',
            memberKey: null,
            kind: 'openai',
            model: 'gpt-4.1',
            turns: 2,
            inputTokens: 300,
            outputTokens: 120,
            cacheReadTokens: 0,
            cacheCreateTokens: 0,
            amount: { amount: 0.05, currency: 'USD' },
          },
        ],
      },
      devices: [],
      relays: [],
    };

    const inputs: MekaHubUsageSourceInput[] = [
      { source: makeSource({ sourceId: 's-legacy' }), status: 'ready', legacyOwn },
      { source: makeSource({ sourceId: 's-not-shared', bindMode: 'share' }), status: 'usage-not-shared' },
      { source: makeSource({ sourceId: 's-offline', hostOnline: false }), status: 'offline' },
      { source: makeSource({ sourceId: 's-unavail', bindMode: 'share' }), status: 'unavailable' },
      { source: makeSource({ sourceId: 's-fail' }), status: 'failed' },
    ];

    const result = mergeMekaHubUsageSources(inputs, { fallbackTodayKey: '2026-10-21' });
    expect(result.hasAnyData).toBe(true);
    expect(result.includedCount).toBe(1);
    expect(result.totalCount).toBe(5);
    expect(result.notSharedCount).toBe(1);
    expect(result.offlineCount).toBe(1);
    expect(result.unavailableCount).toBe(1);
    expect(result.failedCount).toBe(1);
    expect(result.usage?.todayKey).toBe('2026-10-21');
    expect(result.usage?.coverageStart).toBeNull();
    expect(result.usage?.parties[0]?.key).toBe(MEKA_HUB_SELF_PARTY_KEY);
    expect(result.usage?.parties[0]?.days[0]?.day).toBe('2026-10-21');
  });

  it('returns null usage and hasAnyData false when zero sources have data', () => {
    const result = mergeMekaHubUsageSources([
      { source: makeSource({ sourceId: 's-1', bindMode: 'share' }), status: 'usage-not-shared' },
      { source: makeSource({ sourceId: 's-2', hostOnline: false }), status: 'offline' },
    ]);

    expect(result.hasAnyData).toBe(false);
    expect(result.usage).toBeNull();
    expect(result.includedCount).toBe(0);
    expect(result.notSharedCount).toBe(1);
    expect(result.offlineCount).toBe(1);
  });

  it('filters removed members when authoritative owned members array is provided, but keeps UUID fallback when members is null', () => {
    const source = makeSource({ sourceId: 'src-filter', bindMode: 'own_device' });
    const history: ProviderUsageHistoryView = {
      providerId: 'anthropic-1',
      todayKey: '2026-10-20',
      coverageStart: '2026-10-10',
      self: { lastUsedAt: null, days: [] },
      members: [
        {
          shareId: 'sh-1',
          memberId: 'active-member',
          lastUsedAt: 200,
          days: [
            {
              providerId: 'anthropic-1',
              memberKey: null,
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 2,
              inputTokens: 200,
              outputTokens: 100,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
        {
          shareId: 'sh-1',
          memberId: 'removed-uuid-999',
          lastUsedAt: 150,
          days: [
            {
              providerId: 'anthropic-1',
              memberKey: null,
              day: '2026-10-20',
              kind: 'anthropic',
              model: 'claude-sonnet-4-5',
              turns: 1,
              inputTokens: 100,
              outputTokens: 50,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
      ],
      relays: [],
    };
    const activeMembers: ProviderShareMemberView[] = [
      {
        memberId: 'active-member',
        displayName: 'Bob',
        note: null,
        avatarUrl: null,
        status: 'active',
        joinedAt: '2026-10-01T00:00:00Z',
        lastUsedAt: 200,
        runningTasks: 0,
        region: 'global',
        models: [],
      },
    ];

    const filtered = mergeMekaHubUsageSources([
      { source, status: 'ready', history, members: activeMembers },
    ]);
    expect(filtered.usage?.parties.map((p) => p.key)).toEqual(['src-filter:member:active-member']);
    expect(filtered.usage?.parties[0]?.displayName).toBe('Bob');

    const fallback = mergeMekaHubUsageSources([
      { source, status: 'ready', history, members: null },
    ]);
    expect(fallback.usage?.parties.map((p) => p.key)).toEqual([
      'src-filter:member:active-member',
      'src-filter:member:removed-uuid-999',
    ]);
  });
});
