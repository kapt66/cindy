import { describe, expect, it, vi } from 'vitest';
import type { MekaPsbModelAccessDeps } from '../../meka-psb/mekaPsbModelAccess.js';
import { createMekaProviderHubPsbClient } from '../psbClient.js';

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
});
