import { describe, expect, it, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import { buildUserProvider, mergeDiscoveredRuntimeModels } from '@cindy/model-providers';
import {
  buildMekaLocalCodexDecision,
  buildMekaManagedProvider,
  setMekaManagedSupplyReader,
} from '../meka-model-provider.js';
import {
  getActiveCatalog,
  notifyMekaManagedProviderChanged,
  readMekaProviderGate,
  setCustomProviderConfigs,
  setCustomProviders,
} from '../active-catalog.js';
import { createProviderService } from '../provider-service.js';
import { buildRouteDecision, inferProviderIdForModel } from '../provider-route.js';
import { fetchProviderModels } from '../provider-model-fetch.js';
import type { AuthState } from '../../authManager.js';
import { deriveModelsDiscoveryUrl } from '../generic-oauth.desktop.js';
import { createMekaModelSupplyService, mekaRejectedKeysRetryAt, rememberMekaRejectedKey } from '../meka-model-supply.js';
import { ConnectionTokenProvider } from '../../cindy-brain/connectionTokenProvider.js';
import { buildLocalProviderRoutingContext } from '../../maker-ipc/orcaProviderRoutingContext.js';
import { resolveSendToSessionExecutionConfig } from '../../maker-ipc/sendToSessionExecutionConfig.js';
import { PSB_FORMAL_HOST, PSB_TEST_HOST } from '../../remote-workspace/psbEndpoint.js';

const MEKA_MOCK_PSB = 'https://psb.example.test';
const MEKA_MOCK_GATEWAY = 'https://models.office.example.test/v1';
const MEKA_MOCK_CONNECTION = 'synthetic-connection-token';
const MEKA_MOCK_SUB2API_KEY = 'synthetic-supply-token';

function mekaFixture(
  { tokens: suppliedTokens, ...opts }: Partial<Pick<
    Parameters<typeof createMekaModelSupplyService>[0],
    'readMekaProviderGate' | 'onMekaChanged' | 'onMekaDiagnostic' | 'tokens'
  >> = {},
) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const auth = {
    mode: 'cloud',
    isAuthenticated: true,
    dataOwnerId: 'owner-fixture',
    ownerGeneration: 7,
    user: { id: 'membership-fixture', orgSlug: 'org-fixture', membershipKind: 'org' },
  } as AuthState;
  let origin = MEKA_MOCK_PSB;
  const tokens = { getToken: vi.fn(async () => MEKA_MOCK_CONNECTION), invalidate: vi.fn() };
  const deps = {
    fetch,
    getAuthState: () => auth,
    getPsbOrigin: () => origin,
    isOwnerTransitioning: () => false,
    tokens: suppliedTokens ?? tokens,
    deriveModelsUrl: deriveModelsDiscoveryUrl,
    mekaRandom: () => 0,
    ...opts,
  };
  const supply = createMekaModelSupplyService(deps);
  return {
    fetch,
    auth,
    tokens,
    supply,
    setPsbOrigin: (value: string) => {
      origin = value;
    },
  };
}

function mekaCredential(
  baseUrl = MEKA_MOCK_GATEWAY,
  apiKey = MEKA_MOCK_SUB2API_KEY,
  expiresAt: unknown = null,
) {
  return Response.json({ data: { baseUrl, apiKey, keyId: 42, config: { expiresAt } } });
}

function mekaResponsesCatalog() {
  return Response.json({ data: [{ id: 'fixture-response', native_api: 'openai-responses' }] });
}

describe('Meka PSB model supply (unit)', () => {
  it('admits bare and chat modes without dropping or masking a raw conflicting mode', async () => {
    const meka = mekaFixture();
    meka.fetch
      .mockResolvedValueOnce(mekaCredential())
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: 'bare' },
            { id: 'top-chat', mode: 'chat' },
            { id: 'nested-chat', model_info: { mode: 'chat' } },
            { id: 'agreed-chat', mode: 'chat', model_info: { mode: 'chat' } },
            {
              id: 'invalid-top',
              mode: 'image-generation',
              model_info: { mode: 'image_generation' },
            },
            { id: 'masked-image', mode: 'chat', model_info: { mode: 'image_generation' } },
            { id: 'masked-invalid', mode: 'chat', model_info: { mode: 'image-generation' } },
            { id: 'unknown-top', mode: 'future-mode' },
            { id: 'null-top', mode: null, model_info: { mode: 'chat' } },
            { id: 'nested-non-chat', model_info: { mode: 'embedding' } },
            { id: 'chat-with-wrong-api', mode: 'chat', api: 'openai-completions' },
          ],
        }),
      );
    await meka.supply.connect();
    expect(buildMekaManagedProvider(meka.supply).models.codex?.map((model) => model.id)).toEqual([
      'bare',
      'top-chat',
      'nested-chat',
      'agreed-chat',
    ]);
    expect(meka.fetch).toHaveBeenCalledTimes(2);
  });

  it('gets only the caller key once, scopes each Bearer to its endpoint and keeps wire metadata explicit', async () => {
    const meka = mekaFixture();
    meka.fetch.mockResolvedValueOnce(mekaCredential()).mockResolvedValueOnce(
      Response.json({
        data: [
          { id: 'codex-looking-id', display_name: 'Synthetic', context_window: 32_768 },
          { id: 'opaque-model-id', native_api: 'openai-responses' },
        ],
      }),
    );
    expect(meka.supply.readSnapshot()).toEqual({ state: 'idle', source: 'meka' });
    expect(meka.fetch).not.toHaveBeenCalled();
    const first = meka.supply.connect();
    expect(meka.supply.connect()).toBe(first);
    expect(meka.supply.refresh()).toBe(first);
    expect(await first).toMatchObject({
      source: 'meka',
      state: 'ready',
      models: [
        { id: 'codex-looking-id', contextWindow: 32_768 },
        { id: 'opaque-model-id', discoveredMetadata: { nativeApi: 'openai-responses' } },
      ],
    });
    const snapshot = meka.supply.readSnapshot();
    expect(snapshot.state === 'ready' && snapshot.models.map((model) => model.id)).toEqual([
      'codex-looking-id',
      'opaque-model-id',
    ]);
    expect(JSON.stringify(snapshot)).not.toContain(MEKA_MOCK_SUB2API_KEY);
    expect(meka.supply.readCredentials()).toEqual({
      baseUrl: MEKA_MOCK_GATEWAY,
      apiKey: MEKA_MOCK_SUB2API_KEY,
      source: 'meka',
    });
    expect(meka.tokens.getToken).toHaveBeenCalledWith({
      membershipId: 'membership-fixture',
      audience: 'org-fixture:meka-submit',
    });
    expect(
      meka.fetch.mock.calls.map(([url, init]) => [
        String(url),
        init?.method,
        new Headers(init?.headers).get('authorization'),
        init?.redirect,
        init?.credentials,
      ]),
    ).toEqual([
      [
        MEKA_MOCK_PSB + '/api/meka/sub2api/key',
        'POST',
        'Bearer ' + MEKA_MOCK_CONNECTION,
        'manual',
        'omit',
      ],
      [MEKA_MOCK_GATEWAY + '/models', 'GET', 'Bearer ' + MEKA_MOCK_SUB2API_KEY, 'manual', 'omit'],
    ]);
    await meka.supply.connect();
    expect(meka.fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    'http://models.example.test/v1',
    'https://user:password@models.example.test/v1',
    'https://models.example.test/v1?',
    'https://models.example.test/v1#',
    MEKA_MOCK_PSB + '/v1',
  ])('does not transmit the supply key to unsafe URL %s', async (unsafe) => {
    const meka = mekaFixture();
    meka.fetch.mockResolvedValueOnce(mekaCredential(unsafe));
    expect(await meka.supply.connect()).toEqual({
      source: 'meka',
      state: 'unavailable',
      stage: 'psb',
      reason: 'invalid-url',
    });
    expect(meka.fetch).toHaveBeenCalledOnce();
    expect(meka.supply.readCredentials()).toBeNull();
  });

  it.each([
    `https://${PSB_FORMAL_HOST}./v1`,
    `https://${PSB_FORMAL_HOST}%2E/v1`,
    `https://${PSB_FORMAL_HOST}../v1`,
    `https://${PSB_TEST_HOST}./v1`,
  ])('fails closed on a trailing-dot PSB host %s without sending the key to it', async (unsafe) => {
    const meka = mekaFixture();
    meka.fetch.mockResolvedValueOnce(mekaCredential(unsafe));
    expect(await meka.supply.connect()).toEqual({
      source: 'meka',
      state: 'unavailable',
      stage: 'psb',
      reason: 'invalid-url',
    });
    expect(meka.fetch.mock.calls.map(([url]) => String(url))).toEqual([
      MEKA_MOCK_PSB + '/api/meka/sub2api/key',
    ]);
    expect(meka.supply.readCredentials()).toBeNull();
  });

  it.each([
    [403, 'forbidden'],
    [302, 'redirect'],
    [429, 'rate-limited'],
    [503, 'unavailable'],
  ])(
    'returns a safe %s outcome, never follows redirects or automatically reissues after failure',
    async (status, reason) => {
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(
          new Response(MEKA_MOCK_CONNECTION, {
            status,
            headers: { location: 'https://elsewhere.example.test' },
          }),
        )
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json({ data: [] }));
      const outcome = { state: 'unavailable', source: 'meka', stage: 'psb', reason };
      expect(await meka.supply.connect()).toEqual(outcome);
      expect(await meka.supply.connect()).toEqual(outcome);
      expect(meka.fetch).toHaveBeenCalledOnce();
      expect(await meka.supply.refresh()).toEqual(outcome);
      expect(meka.fetch).toHaveBeenCalledOnce();
      expect(meka.supply.readCredentials()).toBeNull();
      expect(meka.tokens.invalidate).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ data: [{ id: 'same' }, { id: 'same' }] }, 'duplicate-model-id'],
    [{ data: [{ model: 'missing id' }] }, 'malformed'],
    [{ data: [{ id: MEKA_MOCK_SUB2API_KEY }] }, 'malformed'],
    [{ data: [], error: 'synthetic raw error' }, 'malformed'],
  ])(
    'rejects ambiguous or unsafe catalog payloads without exposing credentials',
    async (payload, reason) => {
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json(payload));
      expect(await meka.supply.connect()).toEqual({
        state: 'unavailable',
        source: 'meka',
        stage: 'models',
        reason,
      });
      expect(meka.supply.readCredentials()).toBeNull();
    },
  );

  it('aborts on a PSB deployment change and discards a late key before any models request', async () => {
    const meka = mekaFixture();
    const requested = Promise.withResolvers<AbortSignal | undefined>();
    const pending = Promise.withResolvers<Response>();
    meka.fetch.mockImplementationOnce((_url, init) => {
      requested.resolve(init?.signal ?? undefined);
      return pending.promise;
    });
    const result = meka.supply.connect();
    const signal = await requested.promise;
    meka.setPsbOrigin('https://other-psb.example.test');
    meka.supply.syncScope();
    expect(signal?.aborted).toBe(true);
    pending.resolve(mekaCredential());
    expect(await result).toMatchObject({ state: 'unavailable', reason: 'scope-changed' });
    expect(meka.supply.readSnapshot()).toEqual({ source: 'meka', state: 'idle' });
    expect(meka.fetch).toHaveBeenCalledOnce();
  });

  it.each(['1700000000000', -1, 1.5, 8_640_000_000_000_001])(
    'rejects malformed PSB credential expiry %s without contacting the supplied endpoint',
    async (expiresAt) => {
      const meka = mekaFixture();
      meka.fetch.mockResolvedValueOnce(
        mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, expiresAt),
      );
      expect(await meka.supply.connect()).toMatchObject({ stage: 'psb', reason: 'invalid-expiry' });
      expect(meka.fetch).toHaveBeenCalledOnce();
    },
  );

  // 供应合同：单次签发、领取、发现共用 40 秒预算。超时不能重放领钥 POST。
  it('times out the whole claim at the 40-second budget without a second PSB request', async () => {
    vi.useFakeTimers();
    try {
      const onMekaDiagnostic = vi.fn();
      const meka = mekaFixture({ onMekaDiagnostic });
      const claimStarted = Promise.withResolvers<AbortSignal | undefined>();
      meka.fetch.mockImplementationOnce((_url, init) => {
        claimStarted.resolve(init?.signal ?? undefined);
        return new Promise<Response>(() => {});
      });
      const result = meka.supply.connect();
      const claimSignal = await claimStarted.promise;
      expect(claimSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(39_999);
      expect(meka.fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toEqual({
        source: 'meka',
        state: 'unavailable',
        stage: 'psb',
        reason: 'timeout',
      });
      expect(meka.fetch.mock.calls.map(([url]) => String(url))).toEqual([
        MEKA_MOCK_PSB + '/api/meka/sub2api/key',
      ]);
      expect(claimSignal?.aborted).toBe(true);
      expect(meka.supply.readCredentials()).toBeNull();
      expect(onMekaDiagnostic.mock.calls).toEqual([
        [{ phase: 'token', event: 'started' }],
        [{ phase: 'psb', event: 'started' }],
        [{ phase: 'psb', event: 'failed', reason: 'timeout' }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  // F2 unit：旧 Connection JWT 被 PSB 拒绝时，首次连接应在一轮内恢复。超时用例覆盖的是未确认结果。
  it.each([true, false])('makes one PSB 401 replay with a newly issued JWT (accepted: %s)', async (accepted) => {
    const meka = mekaFixture();
    const mekaFreshConnection = 'synthetic-fresh-connection-token';
    meka.tokens.getToken.mockResolvedValueOnce(MEKA_MOCK_CONNECTION).mockResolvedValueOnce(mekaFreshConnection);
    meka.fetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(accepted ? mekaCredential() : new Response(null, { status: 401 }))
      .mockResolvedValueOnce(mekaResponsesCatalog());

    expect(await meka.supply.connect()).toMatchObject(accepted
      ? { state: 'ready' }
      : { state: 'unavailable', stage: 'psb', reason: 'unauthorized' });
    expect(meka.tokens.invalidate).toHaveBeenCalledWith({
      membershipId: 'membership-fixture', audience: 'org-fixture:meka-submit', expectedToken: MEKA_MOCK_CONNECTION,
    });
    if (!accepted) expect(meka.tokens.invalidate).toHaveBeenLastCalledWith({
      membershipId: 'membership-fixture', audience: 'org-fixture:meka-submit', expectedToken: mekaFreshConnection,
    });
    expect(meka.fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'))).toEqual([
      `Bearer ${MEKA_MOCK_CONNECTION}`,
      `Bearer ${mekaFreshConnection}`,
      ...(accepted ? [`Bearer ${MEKA_MOCK_SUB2API_KEY}`] : []),
    ]);
  });

  // F2 unit: model supply and another caller share the production JWT cache.
  it('replays a late PSB 401 using the JWT another caller already replaced', async () => {
    let serial = 0;
    const tokens = new ConnectionTokenProvider({
      issue: async audience => ({ audience, token: `synthetic-connection-${++serial}`, expiresIn: 1_800 }),
    });
    const meka = mekaFixture({ tokens });
    const firstPost = Promise.withResolvers<void>();
    const firstResponse = Promise.withResolvers<Response>();
    meka.fetch.mockImplementationOnce(() => {
      firstPost.resolve();
      return firstResponse.promise;
    }).mockResolvedValueOnce(mekaCredential()).mockResolvedValueOnce(mekaResponsesCatalog());
    const claim = meka.supply.connect();
    await firstPost.promise;
    const scope = { membershipId: 'membership-fixture', audience: 'org-fixture:meka-submit' };
    tokens.invalidate(scope);
    const replacement = await tokens.getToken(scope);
    firstResponse.resolve(new Response(null, { status: 401 }));
    await expect(claim).resolves.toMatchObject({ state: 'ready' });
    expect(new Headers(meka.fetch.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(`Bearer ${replacement}`);
    expect(serial).toBe(2);
  });

  // F2 unit: the old timeout test stalls before the 401. Stalling issuance of the
  // replacement must preserve the original deadline and stop further POST on owner change.
  it.each(['timeout', 'scope-changed'])('ignores a second JWT that arrives after %s', async reason => {
    vi.useFakeTimers();
    const meka = mekaFixture();
    try {
      const firstPost = Promise.withResolvers<void>();
      const firstResponse = Promise.withResolvers<Response>();
      const issuingAgain = Promise.withResolvers<void>();
      const fresh = Promise.withResolvers<string>();
      meka.tokens.getToken.mockResolvedValueOnce(MEKA_MOCK_CONNECTION).mockImplementationOnce(() => {
        issuingAgain.resolve();
        return fresh.promise;
      });
      meka.fetch.mockImplementationOnce(() => {
        firstPost.resolve();
        return firstResponse.promise;
      });
      const result = meka.supply.connect();
      await firstPost.promise;
      await vi.advanceTimersByTimeAsync(39_000);
      firstResponse.resolve(new Response(null, { status: 401 }));
      await issuingAgain.promise;
      if (reason === 'timeout') {
        await vi.advanceTimersByTimeAsync(1_000);
      } else {
        meka.auth.ownerGeneration += 1;
        meka.supply.syncScope();
      }
      await expect(result).resolves.toMatchObject({ state: 'unavailable', reason });
      fresh.resolve('synthetic-late-jwt');
      await vi.advanceTimersByTimeAsync(0);
      expect(meka.fetch).toHaveBeenCalledOnce();
      expect(meka.supply.readCredentials()).toBeNull();
    } finally {
      meka.supply.clear();
      vi.useRealTimers();
    }
  });

  // `expiresAt` 只接受 number 或 null；字段缺失与整个 config 缺失都必须 fail-closed。
  it.each([
    [
      'config without expiresAt',
      { baseUrl: MEKA_MOCK_GATEWAY, apiKey: MEKA_MOCK_SUB2API_KEY, keyId: 42, config: {} },
    ],
    [
      'credential without config',
      { baseUrl: MEKA_MOCK_GATEWAY, apiKey: MEKA_MOCK_SUB2API_KEY, keyId: 42 },
    ],
  ])('fails closed with invalid-expiry for %s', async (_label, credential) => {
    const meka = mekaFixture();
    meka.fetch.mockResolvedValueOnce(Response.json({ data: credential }));
    expect(await meka.supply.connect()).toEqual({
      source: 'meka',
      state: 'unavailable',
      stage: 'psb',
      reason: 'invalid-expiry',
    });
    expect(meka.fetch).toHaveBeenCalledOnce();
    expect(meka.supply.readCredentials()).toBeNull();
  });

  it('separates host token issuance from the PSB POST and never emits raw errors', async () => {
    const onMekaDiagnostic = vi.fn();
    const meka = mekaFixture({ onMekaDiagnostic });
    meka.tokens.getToken.mockRejectedValueOnce(new Error(MEKA_MOCK_CONNECTION));
    expect(await meka.supply.connect()).toMatchObject({ stage: 'token', reason: 'unavailable' });
    expect(meka.fetch).not.toHaveBeenCalled();
    expect(onMekaDiagnostic.mock.calls).toEqual([
      [{ phase: 'token', event: 'started' }],
      [{ phase: 'token', event: 'failed', reason: 'unavailable' }],
    ]);
  });
});

describe('Meka background model supply (unit)', () => {
  const minute = 60_000;
  const mekaRotatedKey = 'synthetic-rotated-supply-token';

  it('projects a connected empty catalog without overriding protocol conflicts, admitting media or retrying PSB', async () => {
    vi.useFakeTimers();
    const onMekaDiagnostic = vi.fn();
    const meka = mekaFixture({ onMekaDiagnostic, onMekaChanged: notifyMekaManagedProviderChanged });
    const providers = createProviderService({
      getCatalog: getActiveCatalog,
      connection: {
        xd: () => false,
        openai: () => false,
        anthropic: () => false,
        xai: () => false,
      },
    });
    setMekaManagedSupplyReader(() => meka.supply);
    try {
      meka.fetch.mockResolvedValueOnce(mekaCredential()).mockResolvedValueOnce(
        Response.json({
          object: 'list',
          data: [
            { id: 'gpt-looking-fixture', native_api: 'openai-completions' },
            { id: 'conflicting-fields', nativeApi: 'openai-responses', api: 'anthropic-messages' },
            {
              id: 'conflicting-aliases',
              nativeApi: 'openai-responses',
              native_api: 'openai-completions',
            },
            { id: 'unrecognized-explicit', wire_protocol: 'unsupported-protocol' },
            { id: 'explicitly-unknown', nativeApi: null },
            { id: 'media-model', native_api: 'openai-responses', mode: 'image_generation' },
          ],
        }),
      );
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.supply.readSnapshot()).toEqual({ source: 'meka', state: 'empty' });
      expect(meka.supply.readCredentials()).toBeNull();
      expect(
        (await providers.listProviders()).find((provider) => provider.id === 'meka'),
      ).toMatchObject({
        connected: true,
        models: { codex: [] },
      });
      expect(inferProviderIdForModel('gpt-looking-fixture', 'codex')).toBeNull();
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      expect(onMekaDiagnostic.mock.calls).toEqual([
        [{ phase: 'token', event: 'started' }],
        [{ phase: 'psb', event: 'started' }],
        [{ phase: 'models', event: 'started' }],
        [{ phase: 'models', event: 'discovered', total: 6, responses: 0 }],
      ]);
    } finally {
      meka.supply.setMekaBackgroundEnabled(false);
      setMekaManagedSupplyReader(undefined);
      notifyMekaManagedProviderChanged();
      vi.useRealTimers();
    }
  });

  it('starts once only after both organization identity and the collision-free owner catalog are ready', async () => {
    vi.useFakeTimers();
    try {
      const gate = vi.fn<(ownerId: string) => 'unavailable' | 'provider-conflict' | undefined>();
      gate.mockReturnValue('unavailable');
      const onMekaChanged = vi.fn();
      const meka = mekaFixture({ readMekaProviderGate: gate, onMekaChanged });
      meka.auth.isAuthenticated = false;
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).not.toHaveBeenCalled();
      meka.auth.isAuthenticated = true;
      meka.auth.user!.membershipKind = 'personal';
      gate.mockReturnValue(undefined);
      meka.supply.syncScope();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).not.toHaveBeenCalled();
      meka.auth.user!.membershipKind = 'org';
      gate.mockReturnValue('unavailable');
      meka.supply.syncScope();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).not.toHaveBeenCalled();
      gate.mockReturnValue('provider-conflict');
      meka.supply.syncScope();
      expect(await meka.supply.refresh()).toMatchObject({ reason: 'provider-conflict' });
      gate.mockReturnValue(undefined);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.syncScope();
      meka.supply.syncScope();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.supply.readSnapshot()).toMatchObject({ state: 'ready' });
      expect(onMekaChanged).toHaveBeenCalled();
      expect(await meka.supply.refresh()).toMatchObject({ state: 'ready' });
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      const lease = meka.supply.readCredentialSignal();
      gate.mockReturnValue('provider-conflict');
      meka.supply.syncScope();
      expect(lease?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-claim a healthy non-expiring key; manual refresh keeps the lease until a different usable key is verified', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      const lease = meka.supply.readCredentialSignal();
      expect(lease).not.toBeNull();
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      expect((await meka.supply.refresh()).state).toBe('ready');
      expect(meka.supply.readCredentialSignal()).toBe(lease);
      await vi.advanceTimersByTimeAsync(minute);
      meka.fetch.mockResolvedValueOnce(new Response('', { status: 503 }));
      expect((await meka.supply.refresh()).state).toBe('ready');
      expect(meka.supply.readCredentialSignal()).toBe(lease);
      expect(meka.supply.readSnapshot()).toMatchObject({ state: 'ready' });
      expect((await meka.supply.refresh()).state).toBe('ready');
      expect(meka.fetch).toHaveBeenCalledTimes(5);
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(5);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      expect((await meka.supply.refresh()).state).toBe('ready');
      expect(meka.supply.readCredentialSignal()).toBe(lease);
      expect(meka.supply.readCredentials()?.apiKey).toBe(MEKA_MOCK_SUB2API_KEY);
      await vi.advanceTimersByTimeAsync(minute);
      const pendingDirectory = Promise.withResolvers<Response>();
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockImplementationOnce(() => pendingDirectory.promise);
      const requestedRefresh = meka.supply.refresh();
      await vi.advanceTimersByTimeAsync(0);
      expect(meka.fetch).toHaveBeenCalledTimes(9);
      expect(meka.supply.readCredentials()?.apiKey).toBe(MEKA_MOCK_SUB2API_KEY);
      expect(meka.supply.readCredentialSignal()).toBe(lease);
      pendingDirectory.resolve(mekaResponsesCatalog());
      expect((await requestedRefresh).state).toBe('ready');
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
      expect(lease?.aborted).toBe(true);
      const rotated = meka.supply.readCredentialSignal();
      meka.supply.setMekaBackgroundEnabled(false);
      expect(rotated?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(9);
    } finally {
      vi.useRealTimers();
    }
  });

  // F2 unit：自动预算耗尽且最后一轮带 Retry-After 时，恢复入口只在冷却后重启一轮。
  it('caps automatic retries and allows one recovery after the final Retry-After', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      meka.fetch
        .mockImplementation(async () => new Response('', { status: 503 }))
        .mockResolvedValueOnce(
          new Response('', { status: 429, headers: { 'retry-after': '180' } }),
        );
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(2 * minute);
      expect(await meka.supply.refresh()).toMatchObject({ reason: 'rate-limited' });
      expect(meka.fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(minute);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(3);
      meka.fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '120' } }));
      await vi.advanceTimersByTimeAsync(15 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(2 * minute - 2);
      meka.supply.recoverIfUnavailable();
      meka.supply.recoverIfUnavailable();
      expect(meka.fetch).toHaveBeenCalledTimes(4);
      meka.fetch.mockResolvedValueOnce(mekaCredential()).mockResolvedValueOnce(mekaResponsesCatalog());
      // The resume that arrived during cooldown is sufficient to restart once it elapses.
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.supply.readSnapshot().state).toBe('ready');
      expect(meka.fetch).toHaveBeenCalledTimes(6);
      await vi.advanceTimersByTimeAsync(7 * 24 * 60 * minute);
      meka.supply.recoverIfUnavailable();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves an already-loading recovery as one claim across repeated wakeups', async () => {
    vi.useFakeTimers();
    const meka = mekaFixture();
    try {
      const started = Promise.withResolvers<void>();
      const claimResponse = Promise.withResolvers<Response>();
      meka.fetch.mockImplementationOnce(() => {
        started.resolve();
        return claimResponse.promise;
      }).mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      const claim = meka.supply.connect();
      await started.promise;
      expect(meka.supply.readSnapshot().state).toBe('loading');
      meka.supply.recoverIfUnavailable();
      meka.supply.recoverIfUnavailable();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(meka.fetch).toHaveBeenCalledOnce();
      claimResponse.resolve(mekaCredential());
      await expect(claim).resolves.toMatchObject({ state: 'ready' });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
    } finally {
      meka.supply.clear();
      vi.useRealTimers();
    }
  });

  // F2 unit: hit the actual cooldown bookkeeping with two in-flight completions
  // for the last slot. Service rate limits make preloading 31 live entries impractical.
  it('keeps the 32-key cooldown circuit breaker bounded when two rejections arrive at capacity', () => {
    const rejected = new Map<string, number>();
    const start = 10_000;
    for (let i = 0; i < 31; i++) rememberMekaRejectedKey(rejected, `fingerprint-${i}`, start + i);
    rememberMekaRejectedKey(rejected, 'current-lease', start + 31);
    rememberMekaRejectedKey(rejected, 'in-flight-claim', start + 32);
    expect(rejected.size).toBe(32);
    expect(rejected.has('fingerprint-0')).toBe(false);
    expect(rejected.has('current-lease')).toBe(true);
    expect(rejected.has('in-flight-claim')).toBe(true);
    const cooldownEnd = start + 1 + 5 * minute;
    expect(mekaRejectedKeysRetryAt(rejected, cooldownEnd - 1)).toBe(cooldownEnd);
    expect(mekaRejectedKeysRetryAt(rejected, cooldownEnd)).toBe(0);
    expect(rejected.size).toBe(31);
  });

  // F2 unit：Responses 的过期 lease 与当前 lease 都可能返回 401。只撤销当前，且同一 Key 冷却后可恢复。
  it('revokes only the matching Responses lease and reuses a recovered Key after its 401 cooldown', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      const lease = meka.supply.readCredentialSignal();
      const runMekaTurn = async () => {
        const reply = mekaRuntimeResponse();
        await buildMekaLocalCodexDecision(
          meka.supply,
          'fixture-response',
          () => true,
          meka.fetch,
        ).localHandler?.({
          parsedBody: { model: 'fixture-response' },
          rawBody: Buffer.alloc(0),
          res: reply.res,
          ctx: { reqId: 1, method: 'POST', url: '/responses', headers: {} },
        });
        return reply;
      };
      meka.fetch.mockResolvedValueOnce(new Response('', { status: 403 }));
      expect((await runMekaTurn()).writeHead).toHaveBeenCalledWith(502, expect.anything());
      expect(meka.supply.readCredentialSignal()).toBe(lease);
      const late = Promise.withResolvers<Response>();
      meka.fetch.mockImplementationOnce(() => late.promise);
      const previousTurn = runMekaTurn();
      await vi.advanceTimersByTimeAsync(minute);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      await meka.supply.refresh();
      const rotatedLease = meka.supply.readCredentialSignal();
      expect(lease?.aborted).toBe(true);
      late.resolve(new Response('', { status: 401 }));
      await previousTurn;
      expect(meka.supply.readCredentialSignal()).toBe(rotatedLease);
      meka.fetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(new Response('', { status: 401 }));
      await Promise.all([runMekaTurn(), runMekaTurn()]);
      expect(rotatedLease?.aborted).toBe(true);
      expect(meka.supply.readCredentials()).toBeNull();
      await vi.advanceTimersByTimeAsync(minute - 1);
      expect(meka.fetch).toHaveBeenCalledTimes(8);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).toHaveBeenCalledTimes(9); // PSB only during the rejected Key's cooldown.
      expect(meka.supply.readCredentials()).toBeNull();
      await vi.advanceTimersByTimeAsync(6 * minute);
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
      expect(meka.fetch).toHaveBeenCalledTimes(12);
      expect(
        meka.fetch.mock.calls.filter(([url]) => String(url).endsWith('/responses')),
      ).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes at the actual expiry, rejects the same expired key, and retries for a verified replacement', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const expiresAt = Date.now() + 5 * minute;
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, expiresAt))
        .mockResolvedValueOnce(mekaResponsesCatalog())
        .mockResolvedValueOnce(
          mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, expiresAt + 60 * minute),
        )
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(5 * minute - 1);
      const lease = meka.supply.readCredentialSignal();
      expect(lease).not.toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(lease?.aborted).toBe(true);
      expect(meka.supply.readCredentials()).toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(minute);
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
      expect(meka.fetch).toHaveBeenCalledTimes(5);
      await vi.advanceTimersByTimeAsync(24 * 60 * minute);
      expect(meka.fetch).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails closed on a read after sleep without starting any network request from that read', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const expiresAt = Date.now() + minute;
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, expiresAt))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      const lease = meka.supply.readCredentialSignal();
      vi.setSystemTime(expiresAt + 1);
      expect(meka.supply.readSnapshot()).toMatchObject({ state: 'unavailable', reason: 'expired' });
      expect(lease?.aborted).toBe(true);
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.syncScope();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies an earlier PSB expiry to the live key even if its manual discovery fails', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(minute);
      const originalLease = meka.supply.readCredentialSignal();
      meka.fetch
        .mockResolvedValueOnce(
          mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, Date.now() + minute),
        )
        .mockResolvedValueOnce(new Response('', { status: 503 }));
      expect((await meka.supply.refresh()).state).toBe('ready');
      expect(meka.supply.readCredentialSignal()).toBe(originalLease);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      await vi.advanceTimersByTimeAsync(minute);
      expect(originalLease?.aborted).toBe(true);
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
      expect(meka.fetch).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces a rejected lease without waiting for its original expiry', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const expiresAt = Date.now() + 5 * minute;
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, expiresAt))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      const lease = meka.supply.readCredentialSignal()!;
      meka.supply.rejectMekaCredential(lease);
      await vi.advanceTimersByTimeAsync(minute - 2);
      expect(lease.aborted).toBe(true);
      expect(meka.supply.readCredentials()).toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(2);
      meka.fetch
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, mekaRotatedKey))
        .mockResolvedValueOnce(mekaResponsesCatalog());
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.supply.readCredentials()?.apiKey).toBe(mekaRotatedKey);
      expect(meka.fetch).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

function mekaRuntimeResponse() {
  const parts: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      parts.push(Buffer.from(chunk));
      done();
    },
  });
  const writeHead = vi.fn();
  const res = Object.assign(stream, { writeHead, headersSent: false }) as unknown as ServerResponse;
  return { res, writeHead, response: () => Buffer.concat(parts).toString() };
}

async function mekaActivateFixture(meka: ReturnType<typeof mekaFixture>) {
  meka.fetch.mockResolvedValueOnce(mekaCredential()).mockResolvedValueOnce(
    Response.json({
      data: [
        { id: 'fixture-response', native_api: 'openai-responses' },
        { id: 'fixture-other-agent', native_api: 'anthropic-messages' },
        { id: 'codex-looking-conflict', native_api: 'openai-completions' },
      ],
    }),
  );
  await meka.supply.connect();
}

describe('Meka managed Codex provider (unit)', () => {
  it('publishes a successful empty catalog for the same lease without interrupting traffic already sent', async () => {
    vi.useFakeTimers();
    try {
      const meka = mekaFixture();
      const mekaExpiresAt = Date.now() + 4 * 60_000;
      const mekaModelId = 'fixture-response';
      const mekaSameCredential = () =>
        mekaCredential(MEKA_MOCK_GATEWAY, MEKA_MOCK_SUB2API_KEY, mekaExpiresAt);
      meka.fetch
        .mockResolvedValueOnce(mekaSameCredential())
        .mockResolvedValueOnce(mekaResponsesCatalog());
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      const mekaLease = meka.supply.readCredentialSignal();
      expect(mekaLease).not.toBeNull();
      const mekaHandle = async (
        method: 'GET' | 'POST',
        prepare?: Parameters<typeof buildMekaLocalCodexDecision>[4],
      ) => {
        const reply = mekaRuntimeResponse();
        await buildMekaLocalCodexDecision(meka.supply, mekaModelId, () => true, meka.fetch, prepare)
          .localHandler!({
          parsedBody: { model: mekaModelId },
          rawBody: Buffer.alloc(0),
          res: reply.res,
          ctx: { reqId: 1, method, url: method === 'GET' ? '/models' : '/responses', headers: {} },
        });
        return reply;
      };
      const mekaUpstreamReply = Promise.withResolvers<Response>();
      meka.fetch.mockImplementationOnce(() => mekaUpstreamReply.promise);
      const mekaInFlight = mekaHandle('POST');
      const mekaPreparation = Promise.withResolvers<{ model: string }>();
      const mekaWaitingToDispatch = mekaHandle('POST', () => mekaPreparation.promise);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(meka.fetch).toHaveBeenCalledTimes(3);
      meka.fetch.mockResolvedValueOnce(mekaSameCredential()).mockResolvedValueOnce(
        Response.json({
          data: [{ id: mekaModelId, nativeApi: 'openai-completions' }],
        }),
      );
      expect(await meka.supply.refresh()).toEqual({ source: 'meka', state: 'empty' });
      expect(buildMekaManagedProvider(meka.supply).models.codex).toEqual([]);
      expect(meka.supply.readCredentialSignal()).toBe(mekaLease);
      expect(mekaLease?.aborted).toBe(false);
      expect(meka.supply.readCredentials()).toBeNull();
      expect(JSON.parse((await mekaHandle('GET')).response())).toEqual({
        object: 'list',
        data: [],
      });
      expect((await mekaHandle('POST')).writeHead).toHaveBeenCalledWith(403, expect.anything());
      mekaPreparation.resolve({ model: mekaModelId });
      expect((await mekaWaitingToDispatch).writeHead).toHaveBeenCalledWith(403, expect.anything());
      mekaUpstreamReply.resolve(Response.json({ id: 'meka-already-sent' }));
      expect(JSON.parse((await mekaInFlight).response())).toEqual({ id: 'meka-already-sent' });
      expect(await meka.supply.connect()).toEqual({ source: 'meka', state: 'empty' });
      expect(meka.fetch).toHaveBeenCalledTimes(5);
      vi.setSystemTime(mekaExpiresAt);
      expect(meka.supply.readSnapshot()).toMatchObject({ state: 'unavailable', reason: 'expired' });
      expect(mekaLease?.aborted).toBe(true);
      expect(meka.fetch).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes a separate connected provider without changing upstream views, defaults or authentication', async () => {
    const meka = mekaFixture();
    const providerService = createProviderService({
      getCatalog: getActiveCatalog,
      connection: { xd: () => true, openai: () => false, anthropic: () => false, xai: () => false },
    });
    const before = await providerService.listProviders();
    setMekaManagedSupplyReader(() => meka.supply);
    notifyMekaManagedProviderChanged();
    try {
      expect(
        (await providerService.listProviders()).find((item) => item.id === 'meka'),
      ).toMatchObject({
        connected: false,
        models: { codex: [] },
      });
      expect(meka.fetch).not.toHaveBeenCalled();
      await mekaActivateFixture(meka);
      notifyMekaManagedProviderChanged();
      const after = await providerService.listProviders();
      expect(after.filter((item) => item.id !== 'meka')).toEqual(before);
      const mekaView = after.find((item) => item.id === 'meka');
      expect(mekaView).toMatchObject({
        connected: true,
        auth: { method: 'managed' },
        models: { codex: [{ id: 'fixture-response', nativeApi: 'openai-responses' }] },
      });
      expect(mekaView?.models.codex).toHaveLength(1);
      expect(JSON.stringify(mekaView)).not.toContain(MEKA_MOCK_SUB2API_KEY);
      expect(JSON.stringify(mekaView)).not.toContain(MEKA_MOCK_GATEWAY);
      expect(inferProviderIdForModel('fixture-response', 'codex')).toBeNull();
      const mekaProvider = getActiveCatalog().providers.find((item) => item.id === 'meka')!;
      expect(readMekaProviderGate('owner-fixture')).toBe('unavailable');
      setCustomProviderConfigs([], 'owner-fixture');
      expect(readMekaProviderGate('owner-fixture')).toBeUndefined();
      expect(readMekaProviderGate('different-owner')).toBe('unavailable');
      setCustomProviders([{ ...mekaProvider, name: 'Existing provider' }]);
      expect(readMekaProviderGate('owner-fixture')).toBe('provider-conflict');
      expect(
        (await providerService.listProviders()).find((item) => item.id === 'meka'),
      ).toMatchObject({
        name: 'Existing provider',
        connected: false,
      });
      setCustomProviders([]);
      const oldLease = meka.supply.readCredentialSignal();
      meka.auth.ownerGeneration += 1;
      meka.supply.syncScope();
      notifyMekaManagedProviderChanged();
      expect(oldLease?.aborted).toBe(true);
      expect(
        (await providerService.listProviders()).find((item) => item.id === 'meka'),
      ).toMatchObject({
        connected: false,
        models: { codex: [] },
      });
    } finally {
      setCustomProviders([]);
      setMekaManagedSupplyReader(undefined);
      notifyMekaManagedProviderChanged();
    }
  });

  it('projects exact public reasoning defaults without copying subscription settings or overriding discoveries', async () => {
    const meka = mekaFixture();
    const providerService = createProviderService({
      getCatalog: getActiveCatalog,
      connection: {
        xd: () => false,
        openai: () => false,
        anthropic: () => false,
        xai: () => false,
      },
    });
    meka.fetch
      .mockResolvedValueOnce(mekaCredential())
      .mockResolvedValueOnce(
        Response.json({
          data: [
            { id: 'gpt-6-sol' },
            { id: 'openai/gpt-6-sol', supported_efforts: ['low', 'high'], default_effort: 'high' },
            { id: 'gpt-6.1-sol', reasoning: false },
            { id: 'openai/gpt-6.1-sol', supported_efforts: ['low', 'high'], default_effort: null },
            { id: 'unknown/gpt-6-sol', name: 'GPT-6 Sol' },
          ],
        }),
      );
    await meka.supply.connect();
    setMekaManagedSupplyReader(() => meka.supply);
    notifyMekaManagedProviderChanged();
    try {
      const providers = await providerService.listProviders();
      const provider = providers.find((item) => item.id === 'meka');
      expect(provider?.models.codex).toMatchObject([
        {
          id: 'gpt-6-sol',
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort: 'medium',
          effortsUnknown: false,
        },
        {
          id: 'openai/gpt-6-sol',
          efforts: ['low', 'high'],
          defaultEffort: 'high',
          effortsUnknown: false,
        },
        { id: 'gpt-6.1-sol', efforts: [], defaultEffort: null, effortsUnknown: false },
        {
          id: 'openai/gpt-6.1-sol',
          efforts: ['low', 'high'],
          defaultEffort: null,
          effortsUnknown: false,
        },
        { id: 'unknown/gpt-6-sol', efforts: [], defaultEffort: null, effortsUnknown: true },
      ]);
      const mekaExecution = {
        source: {
          agentKind: 'codex',
          providerId: 'meka',
          model: 'gpt-6-sol',
          fastMode: false,
        } as const,
        availableModels: provider?.models.codex ?? [],
        providerRouting: buildLocalProviderRoutingContext(
          providers,
          getActiveCatalog().modelRegistry,
        ),
        hasCindyAiApiKey: false,
      };
      expect(
        resolveSendToSessionExecutionConfig({ ...mekaExecution, overrides: { effort: 'high' } }),
      ).toMatchObject({
        ok: true,
        config: { providerId: 'meka', model: 'gpt-6-sol', effort: 'high' },
      });
      expect(
        resolveSendToSessionExecutionConfig({ ...mekaExecution, overrides: { effort: 'ultra' } }),
      ).toMatchObject({ ok: false, errorCode: 'INVALID_ARGS' });
      expect(meka.fetch).toHaveBeenCalledTimes(2);
    } finally {
      setMekaManagedSupplyReader(undefined);
      notifyMekaManagedProviderChanged();
    }
  });

  it('admits the same bare models as a manual Codex connection and sends the exact ID with only the supplied credentials', async () => {
    const meka = mekaFixture();
    const mekaModelId = 'codex/vendor.fixture-v2';
    const mekaBareCatalog = {
      object: 'list',
      data: [{ id: mekaModelId, object: 'model', owned_by: 'gateway', created: 123 }],
    };
    const mekaManualFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json(mekaBareCatalog));
    const mekaDiscovery = await fetchProviderModels(
      {
        agent: 'codex',
        baseUrl: MEKA_MOCK_GATEWAY,
        apiKey: MEKA_MOCK_SUB2API_KEY,
      },
      mekaManualFetch,
    );
    expect(mekaDiscovery).toMatchObject({ ok: true, models: [{ id: mekaModelId }] });
    expect(new URL(String(mekaManualFetch.mock.calls[0]?.[0])).pathname).toBe('/v1/models');
    expect(new Headers(mekaManualFetch.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(
      'Bearer ' + MEKA_MOCK_SUB2API_KEY,
    );
    const mekaManualProvider = buildUserProvider({
      id: 'meka-manual-fixture',
      name: 'Manual fixture',
      runtimes: {
        codex: {
          baseUrl: MEKA_MOCK_GATEWAY,
          models: mergeDiscoveredRuntimeModels([], mekaDiscovery.models ?? []),
        },
      },
    });
    const mekaManualRouting = mekaManualProvider.routing?.codex;
    expect(mekaManualProvider.models.codex?.map((model) => model.id)).toEqual([mekaModelId]);
    expect(mekaManualRouting?.supportsResponsesCustomTools).toBe(false);
    expect(
      buildRouteDecision(mekaManualRouting!, null, 'codex', MEKA_MOCK_SUB2API_KEY),
    ).toMatchObject({
      upstreamOverride: MEKA_MOCK_GATEWAY,
      headerOverride: { authorization: 'Bearer ' + MEKA_MOCK_SUB2API_KEY },
    });

    meka.fetch
      .mockResolvedValueOnce(mekaCredential())
      .mockResolvedValueOnce(Response.json(mekaBareCatalog));
    expect(await meka.supply.connect()).toMatchObject({
      state: 'ready',
      models: [{ id: mekaModelId }],
    });
    const mekaProvider = buildMekaManagedProvider(meka.supply);
    expect(mekaProvider.models.codex).toMatchObject([{ id: mekaModelId, opaqueModelId: true }]);
    expect(mekaProvider.models.codex?.[0]?.nativeApi).toBeUndefined();

    meka.fetch.mockResolvedValueOnce(Response.json({ id: 'fake-response' }));
    const reply = mekaRuntimeResponse();
    const decision = buildMekaLocalCodexDecision(meka.supply, mekaModelId, () => true, meka.fetch);
    await decision.localHandler?.({
      parsedBody: { model: mekaModelId },
      rawBody: Buffer.alloc(0),
      res: reply.res,
      ctx: {
        reqId: 1,
        method: 'POST',
        url: '/responses',
        headers: {
          authorization: 'Bearer unrelated-local-credential',
          cookie: 'ignored',
          'openai-account-id': 'ignored',
        },
      },
    });
    expect(reply.response()).toBe('{"id":"fake-response"}');
    const [url, init] = meka.fetch.mock.calls[2] ?? [];
    expect(String(url)).toBe(MEKA_MOCK_GATEWAY + '/responses');
    expect(init).toMatchObject({
      redirect: 'manual',
      credentials: 'omit',
      body: JSON.stringify({ model: mekaModelId }),
    });
    expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
      authorization: 'Bearer ' + MEKA_MOCK_SUB2API_KEY,
      accept: 'text/event-stream, application/json',
      'content-type': 'application/json',
    });
  });

  it('drops redirect details and fails closed after owner change or incompatible model selection', async () => {
    const meka = mekaFixture();
    await mekaActivateFixture(meka);
    meka.fetch.mockResolvedValueOnce(
      new Response(MEKA_MOCK_SUB2API_KEY, {
        status: 302,
        headers: { Location: 'https://not-the-supply.example.test' },
      }),
    );
    const run = async (model: string) => {
      const reply = mekaRuntimeResponse();
      await buildMekaLocalCodexDecision(meka.supply, model, () => true, meka.fetch).localHandler?.({
        parsedBody: { model },
        rawBody: Buffer.alloc(0),
        res: reply.res,
        ctx: { reqId: 1, method: 'POST', url: '/responses', headers: {} },
      });
      return reply;
    };
    expect((await run('fixture-other-agent')).writeHead).toHaveBeenCalledWith(
      403,
      expect.anything(),
    );
    expect(meka.fetch).toHaveBeenCalledTimes(2);
    const redirected = await run('fixture-response');
    expect(redirected.writeHead).toHaveBeenCalledWith(502, expect.anything());
    expect(redirected.response()).not.toContain(MEKA_MOCK_SUB2API_KEY);
    meka.auth.ownerGeneration += 1;
    expect((await run('fixture-response')).writeHead).toHaveBeenCalledWith(503, expect.anything());
    expect(meka.fetch).toHaveBeenCalledTimes(3);
  });

  it('refreshes Sub2API models in place without re-claiming PSB key and preserves LKG on failure', async () => {
    const onMekaChanged = vi.fn();
    const meka = mekaFixture({ onMekaChanged });
    meka.fetch
      .mockResolvedValueOnce(mekaCredential())
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'model-v1' }] }));
    expect(await meka.supply.connect()).toMatchObject({ state: 'ready', models: [{ id: 'model-v1' }] });
    const leaseBefore = meka.supply.readCredentialSignal();
    onMekaChanged.mockClear();

    meka.fetch.mockResolvedValueOnce(
      Response.json({ data: [{ id: 'model-v1' }, { id: 'model-v2' }] }),
    );
    expect(await meka.supply.refreshModels()).toMatchObject({
      state: 'ready',
      models: [{ id: 'model-v1' }, { id: 'model-v2' }],
    });
    expect(meka.fetch).toHaveBeenCalledTimes(3);
    expect(String(meka.fetch.mock.calls[2]?.[0])).toBe(MEKA_MOCK_GATEWAY + '/models');
    expect(meka.tokens.getToken).toHaveBeenCalledTimes(1);
    expect(meka.supply.readCredentialSignal()).toBe(leaseBefore);
    expect(leaseBefore?.aborted).toBe(false);
    expect(buildMekaManagedProvider(meka.supply).models.codex?.map((m) => m.id)).toEqual([
      'model-v1',
      'model-v2',
    ]);
    expect(onMekaChanged).toHaveBeenCalledTimes(1);

    // Transient /models failure reports failure to caller while preserving the healthy LKG catalog.
    meka.fetch.mockResolvedValueOnce(new Response('busy', { status: 503 }));
    expect(await meka.supply.refreshModels()).toMatchObject({
      state: 'unavailable',
      stage: 'models',
      reason: 'unavailable',
    });
    expect(meka.supply.readSnapshot()).toMatchObject({
      state: 'ready',
      models: [{ id: 'model-v1' }, { id: 'model-v2' }],
    });
    expect(meka.supply.readCredentials()?.apiKey).toBe(MEKA_MOCK_SUB2API_KEY);
  });

  it('recovers via PSB claim when refreshModels hits 401 and throttles stale focus refreshes', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-07T00:00:00Z'));
      const meka = mekaFixture();
      // Disconnected: stale focus refresh is a no-op and never claims from PSB.
      expect(await meka.supply.refreshModelsIfStale(5 * 60_000)).toBeNull();
      expect(meka.fetch).not.toHaveBeenCalled();

      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'initial-model' }] }));
      expect(await meka.supply.connect()).toMatchObject({ state: 'ready' });
      expect(meka.fetch).toHaveBeenCalledTimes(2);

      // Within the 5-minute window: stale focus refresh is skipped.
      vi.advanceTimersByTime(5 * 60_000 - 1);
      expect(await meka.supply.refreshModelsIfStale(5 * 60_000)).toBeNull();
      expect(meka.fetch).toHaveBeenCalledTimes(2);

      // At 5 minutes: refreshes /models directly without re-claiming PSB.
      vi.advanceTimersByTime(1);
      meka.fetch.mockResolvedValueOnce(
        Response.json({ data: [{ id: 'initial-model' }, { id: 'focus-model' }] }),
      );
      expect(await meka.supply.refreshModelsIfStale(5 * 60_000)).toMatchObject({
        state: 'ready',
        models: [{ id: 'initial-model' }, { id: 'focus-model' }],
      });
      expect(meka.fetch).toHaveBeenCalledTimes(3);
      expect(meka.tokens.getToken).toHaveBeenCalledTimes(1);

      // If /models returns 401 after PSB cooldown has passed, revokes the old lease and re-claims.
      meka.fetch
        .mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
        .mockResolvedValueOnce(mekaCredential(MEKA_MOCK_GATEWAY, 'synthetic-rotated-token'))
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'rotated-model' }] }));
      expect(await meka.supply.refreshModels()).toMatchObject({
        state: 'ready',
        models: [{ id: 'rotated-model' }],
      });
      expect(meka.supply.readCredentials()?.apiKey).toBe('synthetic-rotated-token');
    } finally {
      vi.useRealTimers();
    }
  });

  it('bypasses local backoff on manual refreshModels and network-restored recovery while honoring Retry-After', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-07T00:00:00Z'));
      const meka = mekaFixture();
      meka.fetch
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(new Response('down', { status: 503 }));
      meka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1); // initial attempt -> 1m backoff
      expect(meka.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000); // retry #1 -> 5m backoff
      expect(meka.fetch).toHaveBeenCalledTimes(2);

      // Inside the 5-minute backoff: manual refreshModels bypasses local backoff and recovers immediately.
      meka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'recovered-manual' }] }));
      expect(await meka.supply.refreshModels()).toMatchObject({
        state: 'ready',
        models: [{ id: 'recovered-manual' }],
      });
      expect(meka.fetch).toHaveBeenCalledTimes(4);

      // Healthy connection: recoverOnNetworkRestored is a no-op (never re-claims PSB key).
      meka.supply.recoverOnNetworkRestored();
      await vi.advanceTimersByTimeAsync(1);
      expect(meka.fetch).toHaveBeenCalledTimes(4);

      // Fresh unavailable fixture: network-restored breaks out of 5m backoff immediately,
      // unless server explicitly returned Retry-After.
      const netMeka = mekaFixture();
      netMeka.fetch
        .mockResolvedValueOnce(new Response('down', { status: 503 }))
        .mockResolvedValueOnce(new Response('down', { status: 503 }));
      netMeka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(netMeka.fetch).toHaveBeenCalledTimes(2);

      netMeka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'recovered-online' }] }));
      netMeka.supply.recoverOnNetworkRestored();
      await vi.advanceTimersByTimeAsync(1);
      expect(netMeka.supply.readSnapshot()).toMatchObject({
        state: 'ready',
        models: [{ id: 'recovered-online' }],
      });

      // Server Retry-After is still honored by both manual refreshModels and network-restored.
      const rateLimitedMeka = mekaFixture();
      rateLimitedMeka.fetch.mockResolvedValueOnce(
        new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }),
      );
      rateLimitedMeka.supply.setMekaBackgroundEnabled(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(rateLimitedMeka.fetch).toHaveBeenCalledTimes(1);
      expect(await rateLimitedMeka.supply.refreshModels()).toMatchObject({
        state: 'unavailable',
        reason: 'rate-limited',
      });
      expect(rateLimitedMeka.fetch).toHaveBeenCalledTimes(1);
      rateLimitedMeka.supply.recoverOnNetworkRestored();
      await vi.advanceTimersByTimeAsync(119_000);
      expect(rateLimitedMeka.fetch).toHaveBeenCalledTimes(1);
      rateLimitedMeka.fetch
        .mockResolvedValueOnce(mekaCredential())
        .mockResolvedValueOnce(Response.json({ data: [{ id: 'after-retry-after' }] }));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(rateLimitedMeka.supply.readSnapshot()).toMatchObject({
        state: 'ready',
        models: [{ id: 'after-retry-after' }],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('classifies PSB 403 IDENTITY_NOT_LINKED separately from generic forbidden without leaking body text', async () => {
    const diagnostics: unknown[] = [];
    const unlinked = mekaFixture({ onMekaDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    unlinked.fetch.mockResolvedValueOnce(
      Response.json(
        { error: { code: 'IDENTITY_NOT_LINKED', message: 'secret-raw-body-do-not-leak' } },
        { status: 403 },
      ),
    );
    expect(await unlinked.supply.refresh()).toMatchObject({
      state: 'unavailable',
      stage: 'psb',
      reason: 'identity-not-linked',
    });
    expect(diagnostics.at(-1)).toEqual({
      phase: 'psb',
      event: 'failed',
      reason: 'identity-not-linked',
    });
    expect(JSON.stringify(diagnostics)).not.toContain('secret-raw-body-do-not-leak');
    const provider = buildMekaManagedProvider(unlinked.supply);
    const { getMekaManagedProviderUnavailableReason } = await import('../meka-model-provider.js');
    expect(getMekaManagedProviderUnavailableReason(provider)).toBe('identity-not-linked');

    const genericForbidden = mekaFixture();
    genericForbidden.fetch.mockResolvedValueOnce(
      Response.json({ error: { code: 'FORBIDDEN' } }, { status: 403 }),
    );
    expect(await genericForbidden.supply.refresh()).toMatchObject({
      state: 'unavailable',
      stage: 'psb',
      reason: 'forbidden',
    });
  });
});
