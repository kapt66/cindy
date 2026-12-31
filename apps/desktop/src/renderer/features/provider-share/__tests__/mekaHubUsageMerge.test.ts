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
    expect(keys).toContain('person:global:alice');
    expect(keys).toContain('relay:relay-1');
    expect(keys).toContain('src-b:member:shared-id');
    expect(keys).toContain('src-b:relay:relay-1');

    const aliceA = result.usage?.parties.find((p) => p.key === 'person:global:alice');
    const aliceB = result.usage?.parties.find((p) => p.key === 'src-b:member:shared-id');
    expect(aliceA?.displayName).toBe('Design');
    expect(aliceB?.displayName).toBe('Alice (Claude B · Box B)');
    const relayA = result.usage?.parties.find((p) => p.key === 'relay:relay-1');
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
    expect(filtered.usage?.parties.map((p) => p.key)).toEqual(['person:global:bob']);
    expect(filtered.usage?.parties[0]?.displayName).toBe('Bob');

    const fallback = mergeMekaHubUsageSources([
      { source, status: 'ready', history, members: null },
    ]);
    expect(fallback.usage?.parties.map((p) => p.key)).toEqual([
      'src-filter:member:active-member',
      'src-filter:member:removed-uuid-999',
    ]);
  });

  it('merges same person across multiple own_device sources into one row without source suffix, preferring real note and non-null avatar across history and legacyOwn', () => {
    const srcOpenAi = makeSource({
      sourceId: 'src-openai',
      bindMode: 'own_device',
      providerName: 'OpenAI',
      hostDeviceName: 'intlubtu',
      localProviderId: 'openai',
    });
    const srcGemini = makeSource({
      sourceId: 'src-gemini',
      bindMode: 'own_device',
      providerName: 'Google Gemini',
      hostDeviceName: 'Oregon',
      localProviderId: 'acp-plugin:gemini:default',
    });
    const srcLegacy = makeSource({
      sourceId: 'src-legacy',
      bindMode: 'own_device',
      providerName: 'Claude Legacy',
      hostDeviceName: 'Old Mac',
      localProviderId: 'anthropic',
    });

    const result = mergeMekaHubUsageSources(
      [
        {
          source: srcOpenAi,
          status: 'ready',
          members: [
            {
              memberId: 'm-openai-1',
              displayName: 'XiaJingJing',
              note: null,
              avatarUrl: null,
              status: 'active',
              joinedAt: '2026-10-01T00:00:00Z',
              lastUsedAt: 1200,
              runningTasks: 0,
              region: 'cn',
              models: [],
            },
          ],
          history: {
            providerId: 'openai',
            todayKey: '2026-10-20',
            coverageStart: '2026-10-01',
            self: { lastUsedAt: null, days: [] },
            members: [
              {
                shareId: 'sh-openai',
                memberId: 'm-openai-1',
                lastUsedAt: 1200,
                days: [
                  {
                    providerId: 'openai',
                    memberKey: null,
                    day: '2026-10-20',
                    kind: 'codex',
                    model: 'gpt-5-codex',
                    turns: 2,
                    inputTokens: 1000,
                    outputTokens: 500,
                    cacheReadTokens: 0,
                    cacheCreateTokens: 0,
                    amount: { amount: 0.4, currency: 'USD' },
                  },
                ],
              },
            ],
            relays: [],
          },
        },
        {
          source: srcGemini,
          status: 'ready',
          members: [
            {
              memberId: 'm-gemini-9',
              displayName: '  xiajingjing  ',
              note: '夏静静',
              avatarUrl: 'https://cdn.example.com/xjj.png',
              status: 'active',
              joinedAt: '2026-10-02T00:00:00Z',
              lastUsedAt: 3500,
              runningTasks: 0,
              region: 'cn',
              models: [],
            },
          ],
          history: {
            providerId: 'acp-plugin:gemini:default',
            todayKey: '2026-10-20',
            coverageStart: '2026-10-05',
            self: { lastUsedAt: null, days: [] },
            members: [
              {
                shareId: 'sh-gemini',
                memberId: 'm-gemini-9',
                lastUsedAt: 3500,
                days: [
                  {
                    providerId: 'acp-plugin:gemini:default',
                    memberKey: null,
                    day: '2026-10-20',
                    kind: 'plugin',
                    model: 'gemini-3.5-pro',
                    turns: 3,
                    inputTokens: 2000,
                    outputTokens: 800,
                    cacheReadTokens: 0,
                    cacheCreateTokens: 0,
                    amount: null,
                  },
                ],
              },
            ],
            relays: [],
          },
        },
        {
          source: srcLegacy,
          status: 'ready',
          members: [
            {
              memberId: 'm-legacy-7',
              displayName: 'xiajingjing',
              note: null,
              avatarUrl: null,
              status: 'active',
              joinedAt: '2026-10-03T00:00:00Z',
              lastUsedAt: 4200,
              runningTasks: 0,
              region: 'cn',
              models: [
                {
                  providerId: 'anthropic',
                  memberKey: null,
                  kind: 'anthropic',
                  model: 'claude-sonnet-4-5',
                  turns: 1,
                  inputTokens: 300,
                  outputTokens: 100,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: { amount: 0.1, currency: 'USD' },
                },
              ],
            },
          ],
          legacyOwn: {
            providerId: 'anthropic',
            local: null,
            devices: [],
            relays: [],
          },
        },
      ],
      { fallbackTodayKey: '2026-10-20' },
    );

    expect(result.usage?.parties).toHaveLength(1);
    const merged = result.usage!.parties[0]!;
    expect(merged.key).toBe('person:cn:xiajingjing');
    expect(merged.displayName).toBe('夏静静');
    expect(merged.displayName).not.toContain('(');
    expect(merged.avatarUrl).toBe('https://cdn.example.com/xjj.png');
    expect(merged.lastUsedAt).toBe(4200);
    expect(merged.days).toHaveLength(3);
  });

  it('splits same region and displayName into distinct slots when both have different non-null avatars and keeps different regions separate', () => {
    const src1 = makeSource({ sourceId: 'src-1', providerName: 'OpenAI', hostDeviceName: 'Host 1' });
    const src2 = makeSource({ sourceId: 'src-2', providerName: 'Gemini', hostDeviceName: 'Host 2' });
    const src3 = makeSource({ sourceId: 'src-3', providerName: 'Claude', hostDeviceName: 'Host 3' });

    const makeMemberHistory = (memberId: string, tokens: number): ProviderUsageHistoryView => ({
      providerId: 'p1',
      todayKey: '2026-10-20',
      coverageStart: '2026-10-10',
      self: { lastUsedAt: null, days: [] },
      members: [
        {
          shareId: 'sh-1',
          memberId,
          lastUsedAt: tokens,
          days: [
            {
              providerId: 'p1',
              memberKey: null,
              day: '2026-10-20',
              kind: 'codex',
              model: 'gpt-5-codex',
              turns: 1,
              inputTokens: tokens,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreateTokens: 0,
              amount: null,
            },
          ],
        },
      ],
      relays: [],
    });

    const result = mergeMekaHubUsageSources([
      {
        source: src1,
        status: 'ready',
        members: [
          {
            memberId: 'm1',
            displayName: 'Alex',
            note: null,
            avatarUrl: 'https://cdn.example.com/alex-1.png',
            status: 'active',
            joinedAt: '2026-10-01T00:00:00Z',
            lastUsedAt: 300,
            runningTasks: 0,
            region: 'cn',
            models: [],
          },
        ],
        history: makeMemberHistory('m1', 300),
      },
      {
        source: src2,
        status: 'ready',
        members: [
          {
            memberId: 'm2',
            displayName: 'Alex',
            note: 'Alex B',
            avatarUrl: 'https://cdn.example.com/alex-2.png',
            status: 'active',
            joinedAt: '2026-10-01T00:00:00Z',
            lastUsedAt: 200,
            runningTasks: 0,
            region: 'cn',
            models: [],
          },
        ],
        history: makeMemberHistory('m2', 200),
      },
      {
        source: src3,
        status: 'ready',
        members: [
          {
            memberId: 'm3',
            displayName: 'Alex',
            note: null,
            avatarUrl: 'https://cdn.example.com/alex-1.png',
            status: 'active',
            joinedAt: '2026-10-01T00:00:00Z',
            lastUsedAt: 100,
            runningTasks: 0,
            region: 'global',
            models: [],
          },
        ],
        history: makeMemberHistory('m3', 100),
      },
    ]);

    const parties = result.usage?.parties ?? [];
    expect(parties).toHaveLength(3);
    expect(parties.map((p) => p.key)).toEqual([
      'person:cn:alex',
      'person:cn:alex#1',
      'person:global:alex',
    ]);
    for (const party of parties) {
      expect(party.displayName).not.toContain('(');
    }
    expect(parties[1]?.displayName).toBe('Alex B');
  });

  it('merges owned relays with the same deviceId across multiple sources and keeps owned-failure members isolated', () => {
    const src1 = makeSource({ sourceId: 'src-r1', providerName: 'OpenAI', hostDeviceName: 'Box 1' });
    const src2 = makeSource({ sourceId: 'src-r2', providerName: 'Gemini', hostDeviceName: 'Box 2' });

    const result = mergeMekaHubUsageSources([
      {
        source: src1,
        status: 'ready',
        members: null,
        history: {
          providerId: 'openai',
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          self: { lastUsedAt: null, days: [] },
          members: [
            {
              shareId: 'sh-1',
              memberId: 'same-raw-id',
              lastUsedAt: 100,
              days: [
                {
                  providerId: 'openai',
                  memberKey: null,
                  day: '2026-10-20',
                  kind: 'codex',
                  model: 'gpt-5-codex',
                  turns: 1,
                  inputTokens: 100,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
          relays: [
            {
              deviceId: 'relay-shared-dev',
              deviceName: 'Office Mac',
              lastUsedAt: 500,
              days: [
                {
                  providerId: 'openai',
                  memberKey: null,
                  day: '2026-10-20',
                  kind: 'codex',
                  model: 'gpt-5-codex',
                  turns: 2,
                  inputTokens: 400,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
        },
      },
      {
        source: src2,
        status: 'ready',
        members: null,
        history: {
          providerId: 'gemini',
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          self: { lastUsedAt: null, days: [] },
          members: [
            {
              shareId: 'sh-2',
              memberId: 'same-raw-id',
              lastUsedAt: 200,
              days: [
                {
                  providerId: 'gemini',
                  memberKey: null,
                  day: '2026-10-20',
                  kind: 'plugin',
                  model: 'gemini-3.5-pro',
                  turns: 1,
                  inputTokens: 150,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
          relays: [
            {
              deviceId: 'relay-shared-dev',
              deviceName: 'Office Mac',
              lastUsedAt: 900,
              days: [
                {
                  providerId: 'gemini',
                  memberKey: null,
                  day: '2026-10-20',
                  kind: 'plugin',
                  model: 'gemini-3.5-pro',
                  turns: 3,
                  inputTokens: 600,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
        },
      },
    ]);

    const parties = result.usage?.parties ?? [];
    expect(parties.map((p) => p.key)).toEqual([
      'relay:relay-shared-dev',
      'src-r2:member:same-raw-id',
      'src-r1:member:same-raw-id',
    ]);
    const relay = parties[0]!;
    expect(relay.isRelay).toBe(true);
    expect(relay.displayName).toBe('Office Mac');
    expect(relay.lastUsedAt).toBe(900);
    expect(relay.days).toHaveLength(2);
  });

  it('keeps non-self consumer share anonymized parties isolated with multi-source suffixes', () => {
    const share1 = makeSource({
      sourceId: 'src-s1',
      bindMode: 'share',
      providerName: 'OpenAI',
      hostDeviceName: 'Alice Mac',
      cindyShareId: 'sh-1',
    });
    const share2 = makeSource({
      sourceId: 'src-s2',
      bindMode: 'share',
      providerName: 'Claude',
      hostDeviceName: 'Bob Studio',
      cindyShareId: 'sh-2',
    });

    const result = mergeMekaHubUsageSources([
      {
        source: share1,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [
            {
              key: 'member-1',
              displayName: '成员 1',
              avatarUrl: null,
              isYou: false,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 100,
              days: [
                {
                  day: '2026-10-20',
                  kind: 'codex',
                  model: 'gpt-5-codex',
                  turns: 1,
                  inputTokens: 300,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
        },
      },
      {
        source: share2,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [
            {
              key: 'member-1',
              displayName: '成员 1',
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
                  turns: 1,
                  inputTokens: 200,
                  outputTokens: 0,
                  cacheReadTokens: 0,
                  cacheCreateTokens: 0,
                  amount: null,
                },
              ],
            },
          ],
        },
      },
    ]);

    const parties = result.usage?.parties ?? [];
    expect(parties).toHaveLength(2);
    expect(parties.map((p) => p.key)).toEqual(['src-s1:member-1', 'src-s2:member-1']);
    expect(parties[0]?.displayName).toBe('成员 1 (OpenAI · Alice Mac)');
    expect(parties[1]?.displayName).toBe('成员 1 (Claude · Bob Studio)');
  });

  it('uses disambiguated source customName in multi-source party labels when configured', () => {
    const named1 = makeSource({
      sourceId: 'src-c1',
      ownerName: 'Alice',
      hostDeviceName: 'Oregon',
      providerName: 'OpenAI',
      customName: 'OpenAI 主力',
      bindMode: 'share',
    });
    const named2 = makeSource({
      sourceId: 'src-c2',
      ownerName: 'Alice',
      hostDeviceName: 'intlubtu',
      providerName: 'OpenAI',
      customName: 'OpenAI 备用',
      bindMode: 'share',
    });
    const result = mergeMekaHubUsageSources([
      {
        source: named1,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [
            {
              key: 'member-1',
              displayName: '成员 1',
              avatarUrl: null,
              isYou: false,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 100,
              days: [],
            },
          ],
        },
      },
      {
        source: named2,
        status: 'ready',
        sharedUsage: {
          todayKey: '2026-10-20',
          coverageStart: '2026-10-10',
          parties: [
            {
              key: 'member-1',
              displayName: '成员 1',
              avatarUrl: null,
              isYou: false,
              isOwner: false,
              isRelay: false,
              lastUsedAt: 200,
              days: [],
            },
          ],
        },
      },
    ]);

    const parties = result.usage?.parties ?? [];
    expect(parties.map((p) => p.displayName)).toEqual([
      '成员 1 (OpenAI 备用)',
      '成员 1 (OpenAI 主力)',
    ]);
  });
});
