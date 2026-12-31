import { describe, expect, it, vi } from 'vitest';
import type { MekaPsbModelAccessDeps } from '../../meka-psb/mekaPsbModelAccess.js';
import { createMekaProviderHubPsbClient, MekaProviderHubPsbError } from '../psbClient.js';

function makeJsonResponse(body: unknown, url: string, status = 200): Response {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function makeDeps(fetcher: typeof fetch): MekaPsbModelAccessDeps {
  return {
    getAuthState: () => ({
      isAuthenticated: true,
      dataOwnerId: 'owner-1',
      ownerGeneration: 1,
      ownerBoundaryPending: false,
      user: {
        id: 'mem-1',
        membershipKind: 'org',
        orgSlug: 'meka',
      },
    } as never),
    getPsbOrigin: () => 'https://psb.example.test',
    isOwnerTransitioning: () => false,
    tokens: {
      getToken: vi.fn(async () => 'jwt-token-1'),
      invalidate: vi.fn(),
    },
    fetch: fetcher,
  };
}

describe('createMekaProviderHubPsbClient response envelope unwrapping', () => {
  it('unwraps PSB { data: T } envelopes across catalog, pending pairings, sources sync, and DELETE', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/catalog')) {
        return makeJsonResponse({
          data: {
            ok: true,
            generatedAt: 1_700_000_000_000,
            sub2apiPolicy: { models: [] },
            sharedSources: [{ sourceId: 'mhs_1', providerName: 'Anthropic' }],
            managedShareIds: ['sh-1'],
          },
        }, url);
      }
      if (url.includes('/pairings/pending')) {
        return makeJsonResponse({
          data: {
            ok: true,
            jobs: [{ jobId: 'mhp_1', sourceId: 'mhs_1' }],
          },
        }, url);
      }
      if (url.includes('/sources/sync')) {
        return makeJsonResponse({
          data: {
            ok: true,
            syncedAt: 1_700_000_000_123,
            sources: [{ sourceId: 'mhs_1' }],
            desiredMemberships: [],
            pendingInviteJobs: [{ jobId: 'mhp_2' }],
          },
        }, url);
      }
      if (init?.method === 'DELETE') {
        return makeJsonResponse({
          data: { ok: true, sourceId: 'mhs_1', deleted: true },
        }, url);
      }
      return makeJsonResponse({ ok: true, sources: [{ sourceId: 'mhs_unwrapped' }] }, url);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));

    const catalog = await client.getCatalog({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(catalog.ok).toBe(true);
    expect(catalog.managedShareIds).toEqual(['sh-1']);
    expect(catalog.sharedSources).toHaveLength(1);

    const pending = await client.getPendingPairings({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(pending.ok).toBe(true);
    expect(pending.jobs[0]?.jobId).toBe('mhp_1');

    const synced = await client.syncSources({
      ownerCindyAccountHash: 'h1',
      authRealm: 'cn',
      controllerDeviceId: 'dev-1',
      sources: [],
    });
    expect(synced.syncedAt).toBe(1_700_000_000_123);
    expect(synced.pendingInviteJobs[0]?.jobId).toBe('mhp_2');

    const deleted = await client.deleteSource('mhs_1');
    expect(deleted).toEqual({ ok: true, sourceId: 'mhs_1', deleted: true });

    const mySources = await client.getMySources();
    expect(mySources.sources[0]?.sourceId).toBe('mhs_unwrapped');
  });

  it('normalizes quotaSummary in getCatalog and getMySources while stripping sensitive fields', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/catalog')) {
        return makeJsonResponse({
          data: {
            ok: true,
            generatedAt: 1_700_000_000_000,
            sub2apiPolicy: { models: [] },
            sharedSources: [
              {
                sourceId: 'mhs_1',
                providerName: 'Claude',
                quotaSummary: {
                  state: 'available',
                  updatedAt: 1_700_000_000_100,
                  accountCount: 2,
                  email: 'leak@example.com',
                  windows: [
                    {
                      kind: 'session',
                      label: '5h',
                      remainingPercent: 142,
                      resetsAt: '2026-12-27T12:00:00.000Z',
                      windowMinutes: 300,
                      models: ['claude-sonnet-4-5', 'claude-sonnet-4-5'],
                      accountId: 'secret-id',
                    },
                  ],
                },
              },
            ],
            managedShareIds: ['sh-1'],
          },
        }, url);
      }
      return makeJsonResponse({
        data: {
          ok: true,
          sources: [
            {
              sourceId: 'mhs_1',
              quotaSummary: {
                state: 'disabled',
                updatedAt: 1_700_000_000_200,
                windows: [
                  {
                    kind: 'week',
                    label: '7d',
                    remainingPercent: 50,
                    resetsAt: null,
                    windowMinutes: 10080,
                    models: [],
                  },
                ],
              },
            },
          ],
        },
      }, url);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));
    const catalog = await client.getCatalog({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(catalog.sharedSources[0]?.quotaSummary).toEqual({
      state: 'available',
      updatedAt: 1_700_000_000_100,
      accountCount: 2,
      windows: [
        {
          kind: 'session',
          label: '5h',
          remainingPercent: 100,
          resetsAt: '2026-12-27T12:00:00.000Z',
          windowMinutes: 300,
          models: ['claude-sonnet-4-5'],
        },
      ],
    });
    expect(JSON.stringify(catalog.sharedSources[0]?.quotaSummary)).not.toContain('leak@example.com');
    expect(JSON.stringify(catalog.sharedSources[0]?.quotaSummary)).not.toContain('secret-id');

    const mySources = await client.getMySources();
    expect(mySources.sources[0]?.quotaSummary).toEqual({
      state: 'disabled',
      updatedAt: 1_700_000_000_200,
      windows: [],
    });
  });

  it('posts sanitized quota to /sharer/quota and gracefully degrades on 404 with a 10-minute cooldown', async () => {
    let nowMs = 1_700_000_000_000;
    let statusToReturn = 200;
    const requests: Array<{ url: string; method?: string; body?: string }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push({
        url,
        method: init?.method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (statusToReturn === 404) {
        return makeJsonResponse({ error: 'Not Found' }, url, 404);
      }
      return makeJsonResponse({ data: { ok: true, updated: 1 } }, url, 200);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher), { now: () => nowMs });
    const item = {
      hostDeviceId: 'dev-1',
      localProviderId: 'anthropic',
      quotaSummary: {
        state: 'available' as const,
        updatedAt: nowMs,
        windows: [
          {
            kind: 'session' as const,
            label: '5h',
            remainingPercent: 80,
            resetsAt: '2026-12-27T12:00:00.000Z',
            windowMinutes: 300,
            models: ['claude-sonnet-4-5'],
          },
        ],
      },
    };

    const okResult = await client.reportSharerQuota([item]);
    expect(okResult).toEqual({ supported: true, updated: 1 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://psb.example.test/api/meka/provider-hub/sharer/quota');
    expect(requests[0]?.method).toBe('POST');
    expect(JSON.parse(requests[0]!.body!)).toEqual({ sources: [item] });

    statusToReturn = 404;
    const unsupported1 = await client.reportSharerQuota([item]);
    expect(unsupported1).toEqual({ supported: false });
    expect(requests).toHaveLength(2);

    nowMs += 5 * 60_000;
    const unsupported2 = await client.reportSharerQuota([item]);
    expect(unsupported2).toEqual({ supported: false });
    expect(requests).toHaveLength(2);

    nowMs += 5 * 60_000;
    statusToReturn = 200;
    const recovered = await client.reportSharerQuota([item]);
    expect(recovered).toEqual({ supported: true, updated: 1 });
    expect(requests).toHaveLength(3);
  });

  it('gracefully degrades on 403 from legacy PSB Bearer route allowlist with a 10-minute cooldown', async () => {
    let nowMs = 1_700_000_000_000;
    let statusToReturn = 403;
    let calls = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls += 1;
      if (statusToReturn === 403) {
        return makeJsonResponse({ error: 'Forbidden' }, url, 403);
      }
      return makeJsonResponse({ data: { ok: true, updated: 1 } }, url, 200);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher), { now: () => nowMs });
    const item = {
      hostDeviceId: 'dev-1',
      localProviderId: 'anthropic',
      quotaSummary: {
        state: 'available' as const,
        updatedAt: nowMs,
        windows: [],
      },
    };

    expect(await client.reportSharerQuota([item])).toEqual({ supported: false });
    expect(calls).toBe(1);

    nowMs += 9 * 60_000;
    expect(await client.reportSharerQuota([item])).toEqual({ supported: false });
    expect(calls).toBe(1);

    nowMs += 60_000;
    statusToReturn = 200;
    expect(await client.reportSharerQuota([item])).toEqual({ supported: true, updated: 1 });
    expect(calls).toBe(2);
  });

  it('clamps windowMinutes and accountCount to PSB Zod limits and chunks reportSharerQuota into batches of 100', async () => {
    const batchSizes: number[] = [];
    const firstBatchBodies: unknown[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { sources: unknown[] };
      batchSizes.push(parsed.sources.length);
      if (firstBatchBodies.length === 0) {
        firstBatchBodies.push(parsed.sources[0]);
      }
      return makeJsonResponse({ data: { ok: true, updated: parsed.sources.length } }, url, 200);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));
    const items = Array.from({ length: 205 }, (_, idx) => ({
      hostDeviceId: `dev-${idx}`,
      localProviderId: 'anthropic',
      quotaSummary: {
        state: 'available' as const,
        updatedAt: 1_700_000_000_000,
        accountCount: 9_999,
        windows: [
          {
            kind: 'week' as const,
            label: 'long',
            remainingPercent: 75,
            resetsAt: null,
            windowMinutes: 999_999,
            models: [],
          },
        ],
      },
    }));

    const result = await client.reportSharerQuota(items);
    expect(result).toEqual({ supported: true, updated: 205 });
    expect(batchSizes).toEqual([100, 100, 5]);
    expect(firstBatchBodies[0]).toMatchObject({
      hostDeviceId: 'dev-0',
      quotaSummary: {
        accountCount: 1_000,
        windows: [{ windowMinutes: 525_600 }],
      },
    });
  });

  it('safely parses optional localProviderId in getPendingPairings', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return makeJsonResponse({
        data: {
          ok: true,
          jobs: [
            {
              jobId: 'mhp_1',
              sourceId: 'mhs_1',
              localProviderId: '  anthropic  ',
              providerName: 'Anthropic',
              cindyShareId: 'sh-1',
            },
            {
              jobId: 'mhp_2',
              sourceId: 'mhs_2',
              localProviderId: '   ',
              providerName: 'OpenAI',
              cindyShareId: null,
            },
            {
              jobId: 'mhp_3',
              sourceId: 'mhs_3',
              providerName: 'Gemini',
              cindyShareId: null,
            },
          ],
        },
      }, url);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));
    const pending = await client.getPendingPairings({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(pending.jobs[0]?.localProviderId).toBe('anthropic');
    expect(pending.jobs[1]?.localProviderId).toBeUndefined();
    expect('localProviderId' in pending.jobs[1]!).toBe(false);
    expect(pending.jobs[2]?.localProviderId).toBeUndefined();
  });

  it('supports adoptMembership and retryMembershipConflict with separate cooldowns, MEKA_HUB_SOURCE_NOT_FOUND preservation, and resetCooldowns', async () => {
    let nowMs = 1_700_000_000_000;
    let adoptStatus = 200;
    let adoptBody: unknown = { data: { ok: true, sourceId: 'mhs_1', membershipState: 'guest_joined', adopted: true } };
    let retryStatus = 200;
    let retryBody: unknown = { data: { ok: true, sourceId: 'mhs_1', reset: true, membershipState: 'need_invite' } };
    let quotaStatus = 403;
    let adoptCalls = 0;
    let retryCalls = 0;
    let quotaCalls = 0;

    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/api/meka/provider-hub/memberships/adopt')) {
        adoptCalls += 1;
        expect(init?.method).toBe('POST');
        return makeJsonResponse(adoptBody, url, adoptStatus);
      }
      if (url.endsWith('/api/meka/provider-hub/memberships/retry')) {
        retryCalls += 1;
        expect(init?.method).toBe('POST');
        return makeJsonResponse(retryBody, url, retryStatus);
      }
      if (url.endsWith('/api/meka/provider-hub/sharer/quota')) {
        quotaCalls += 1;
        return makeJsonResponse(
          quotaStatus === 200 ? { data: { ok: true, updated: 1 } } : { error: 'Forbidden' },
          url,
          quotaStatus,
        );
      }
      return makeJsonResponse({ ok: true }, url, 200);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher), { now: () => nowMs });

    const adoptOk = await client.adoptMembership({
      sourceId: 'mhs_1',
      cindyShareId: 'sh-1',
      cindyMemberId: 'mem-1',
      cindyAccountHash: 'hash-1',
      authRealm: 'cn',
    });
    expect(adoptOk).toEqual({
      supported: true,
      sourceId: 'mhs_1',
      membershipState: 'guest_joined',
      adopted: true,
    });

    const retryOk = await client.retryMembershipConflict({
      sourceId: 'mhs_1',
      cindyAccountHash: 'hash-1',
      authRealm: 'cn',
    });
    expect(retryOk).toEqual({
      supported: true,
      sourceId: 'mhs_1',
      reset: true,
      membershipState: 'need_invite',
    });

    adoptStatus = 404;
    adoptBody = {
      error: {
        code: 'NOT_FOUND',
        message: 'Source not found',
        details: { code: 'MEKA_HUB_SOURCE_NOT_FOUND' },
      },
    };
    await expect(
      client.adoptMembership({
        sourceId: 'mhs_deleted',
        cindyShareId: 'sh-deleted',
        cindyMemberId: 'mem-deleted',
      }),
    ).rejects.toSatisfy((error: unknown) => (
      error instanceof MekaProviderHubPsbError
      && error.status === 404
      && error.code === 'MEKA_HUB_SOURCE_NOT_FOUND'
    ));

    adoptStatus = 409;
    adoptBody = {
      error: {
        code: 'CONFLICT',
        message: 'Member already bound',
        details: { code: 'MEMBER_ALREADY_BOUND' },
      },
    };
    await expect(
      client.adoptMembership({
        sourceId: 'mhs_bound',
        cindyShareId: 'sh-bound',
        cindyMemberId: 'mem-bound',
      }),
    ).rejects.toSatisfy((error: unknown) => (
      error instanceof MekaProviderHubPsbError
      && error.status === 409
      && error.code === 'MEMBER_ALREADY_BOUND'
    ));

    adoptStatus = 200;
    adoptBody = { data: { ok: true, sourceId: 'mhs_2', membershipState: 'guest_joined', adopted: true } };
    const afterSourceNotFound = await client.adoptMembership({
      sourceId: 'mhs_2',
      cindyShareId: 'sh-2',
      cindyMemberId: 'mem-2',
    });
    expect(afterSourceNotFound).toEqual({
      supported: true,
      sourceId: 'mhs_2',
      membershipState: 'guest_joined',
      adopted: true,
    });
    expect(adoptCalls).toBe(4);

    retryStatus = 404;
    retryBody = {
      error: {
        code: 'NOT_FOUND',
        message: 'Source not found',
        details: { code: 'MEKA_HUB_SOURCE_NOT_FOUND' },
      },
    };
    await expect(
      client.retryMembershipConflict({ sourceId: 'mhs_deleted' }),
    ).rejects.toSatisfy((error: unknown) => (
      error instanceof MekaProviderHubPsbError
      && error.status === 404
      && error.code === 'MEKA_HUB_SOURCE_NOT_FOUND'
    ));

    adoptStatus = 404;
    adoptBody = { error: { code: 'NOT_FOUND', message: 'Route not found' } };
    expect(
      await client.adoptMembership({
        sourceId: 'mhs_1',
        cindyShareId: 'sh-1',
        cindyMemberId: 'mem-1',
      }),
    ).toEqual({ supported: false });
    expect(adoptCalls).toBe(5);

    nowMs += 5 * 60_000;
    expect(
      await client.adoptMembership({
        sourceId: 'mhs_1',
        cindyShareId: 'sh-1',
        cindyMemberId: 'mem-1',
      }),
    ).toEqual({ supported: false });
    expect(adoptCalls).toBe(5);

    retryStatus = 200;
    retryBody = { data: { ok: true, sourceId: 'mhs_1', reset: false, membershipState: 'need_invite' } };
    expect(
      await client.retryMembershipConflict({ sourceId: 'mhs_1' }),
    ).toEqual({
      supported: true,
      sourceId: 'mhs_1',
      reset: false,
      membershipState: 'need_invite',
    });
    expect(retryCalls).toBe(3);

    retryStatus = 403;
    retryBody = { error: 'Forbidden' };
    expect(await client.retryMembershipConflict({ sourceId: 'mhs_1' })).toEqual({ supported: false });
    expect(retryCalls).toBe(4);
    expect(await client.retryMembershipConflict({ sourceId: 'mhs_1' })).toEqual({ supported: false });
    expect(retryCalls).toBe(4);

    const quotaItem = {
      hostDeviceId: 'dev-1',
      localProviderId: 'anthropic',
      quotaSummary: {
        state: 'available' as const,
        updatedAt: nowMs,
        windows: [],
      },
    };
    expect(await client.reportSharerQuota([quotaItem])).toEqual({ supported: false });
    expect(quotaCalls).toBe(1);
    expect(await client.reportSharerQuota([quotaItem])).toEqual({ supported: false });
    expect(quotaCalls).toBe(1);

    client.resetCooldowns();
    adoptStatus = 200;
    adoptBody = { data: { ok: true, sourceId: 'mhs_1', membershipState: 'guest_joined', adopted: true } };
    retryStatus = 200;
    retryBody = { data: { ok: true, sourceId: 'mhs_1', reset: true, membershipState: 'need_invite' } };
    quotaStatus = 200;

    expect(
      await client.adoptMembership({
        sourceId: 'mhs_1',
        cindyShareId: 'sh-1',
        cindyMemberId: 'mem-1',
      }),
    ).toEqual({ supported: true, sourceId: 'mhs_1', membershipState: 'guest_joined', adopted: true });
    expect(await client.retryMembershipConflict({ sourceId: 'mhs_1' })).toEqual({
      supported: true,
      sourceId: 'mhs_1',
      reset: true,
      membershipState: 'need_invite',
    });
    expect(await client.reportSharerQuota([quotaItem])).toEqual({ supported: true, updated: 1 });
    expect(adoptCalls).toBe(6);
    expect(retryCalls).toBe(5);
    expect(quotaCalls).toBe(2);
  });

  it('normalizes optional source customName in getCatalog and getMySources safely', async () => {
    const emojiOverflow = `${'a'.repeat(63)}🚀tail`;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/my-sources')) {
        return makeJsonResponse({
          data: {
            ok: true,
            sources: [
              {
                sourceId: 'mhs_1',
                hostDeviceId: 'dev-1',
                hostDeviceName: 'Oregon',
                isRemoteUpstream: true,
                controllerDeviceId: 'dev-1',
                localProviderId: 'openai',
                providerName: 'OpenAI',
                customName: '  OpenAI\n主力  ',
                providerKind: 'subscription',
                cindyShareId: 'sh-1',
                shareEnabled: true,
                hostOnline: true,
                remoteControlReady: true,
                lastSeenAt: 1,
                revision: 2,
                models: [],
                memberCount: 1,
                syncedMemberCount: 1,
              },
              {
                sourceId: 'mhs_2',
                hostDeviceId: 'dev-2',
                hostDeviceName: 'intlubtu',
                isRemoteUpstream: true,
                controllerDeviceId: 'dev-2',
                localProviderId: 'openai',
                providerName: 'OpenAI',
                providerKind: 'subscription',
                cindyShareId: null,
                shareEnabled: true,
                hostOnline: true,
                remoteControlReady: true,
                lastSeenAt: 1,
                revision: 1,
                models: [],
                memberCount: 0,
                syncedMemberCount: 0,
              },
            ],
          },
        }, url);
      }
      return makeJsonResponse({
        data: {
          ok: true,
          generatedAt: 1,
          sharedSources: [
            {
              sourceId: 'mhs_1',
              ownerPersonId: 1,
              ownerName: 'Alice',
              hostDeviceId: 'dev-1',
              hostDeviceName: 'Oregon',
              localProviderId: 'openai',
              providerName: 'OpenAI',
              customName: emojiOverflow,
              providerKind: 'subscription',
              cindyShareId: 'sh-1',
              bindMode: 'share',
              membershipState: 'synced',
              hostOnline: true,
              sourceStatus: 'open',
              models: [],
            },
            {
              sourceId: 'mhs_2',
              ownerPersonId: 1,
              ownerName: 'Alice',
              hostDeviceId: 'dev-2',
              hostDeviceName: 'intlubtu',
              localProviderId: 'openai',
              providerName: 'OpenAI',
              customName: '   ',
              providerKind: 'subscription',
              cindyShareId: 'sh-2',
              bindMode: 'share',
              membershipState: 'synced',
              hostOnline: true,
              sourceStatus: 'open',
              models: [],
            },
          ],
          managedShareIds: ['sh-1', 'sh-2'],
        },
      }, url);
    }) as unknown as typeof fetch;

    const client = createMekaProviderHubPsbClient(makeDeps(fetcher));
    const mySources = await client.getMySources();
    expect(mySources.sources[0]?.customName).toBe('OpenAI 主力');
    expect(mySources.sources[1]?.customName).toBeNull();

    const catalog = await client.getCatalog({ cindyAccountHash: 'h1', authRealm: 'cn' });
    expect(catalog.sharedSources[0]?.customName).toBe('a'.repeat(63));
    expect(catalog.sharedSources[1]?.customName).toBeNull();
  });
});
