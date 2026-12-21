import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  type MekaAutoReviewSettings,
} from '../../../shared/meka-automation-readiness.js';
import type { AuthState } from '../../authManager.js';
import { startMekaAutomationReadinessService } from '../mekaAutomationReadinessService.js';

const origin = 'https://psb.example.invalid';
const ok = () => new Response(null, { status: 204 });

function setup(authenticated = true, defaultEngine?: MekaAutoReviewSettings['preferredEngine']) {
  let settings = { ...DEFAULT_MEKA_AUTO_REVIEW_SETTINGS };
  let generation = 1;
  let onAuthChange: () => void = () => {};
  let onRouteChange: () => void = () => {};
  let onRecovery: () => void = () => {};
  const unsubscribe = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => ok());
  const tokens = { getToken: vi.fn(async () => 'fixture-token'), invalidate: vi.fn() };
  const evaluateAutoReviewReadiness = vi.fn(async (settings: MekaAutoReviewSettings) => {
    const selected = settings.modelSelection?.agentKind;
    const preferredEngine = selected === 'cc' ? 'claude-code' : selected ?? defaultEngine ?? settings.preferredEngine;
    const availableEngines: MekaAutoReviewSettings['preferredEngine'][] =
      selected === 'acp' ? ['acp'] : ['claude-code', 'pi'];
    return { preferredEngine, availableEngines };
  });
  const service = startMekaAutomationReadinessService({
    getAuthState: () => ({
      mode: authenticated ? 'cloud' : 'signed-out',
      isAuthenticated: authenticated,
      deviceId: 'test-device',
      dataOwnerId: authenticated ? 'owner' + generation : null,
      ownerGeneration: generation,
      user: authenticated ? { id: 'member' + generation, orgSlug: 'org', membershipKind: 'org' } : null,
    }) as AuthState,
    getPsbOrigin: () => origin,
    isOwnerTransitioning: () => false,
    tokens,
    fetch,
    subscribeScopeChange(listener) {
      onAuthChange = listener;
      return unsubscribe;
    },
    readSettings: () => settings,
    evaluateAutoReviewReadiness,
    subscribeRouteChanges(listener) {
      onRouteChange = listener;
      return () => { onRouteChange = () => {}; };
    },
    subscribeRecovery(listener) {
      onRecovery = listener;
      return () => { onRecovery = () => {}; };
    },
  });
  return {
    service, fetch, tokens, unsubscribe, evaluateAutoReviewReadiness,
    routeChanged() { onRouteChange(); },
    recovered() { onRecovery(); },
    body: (index: number) => JSON.parse(String(fetch.mock.calls[index][1]?.body)),
    setAuthenticated(next: boolean) {
      authenticated = next;
      onAuthChange();
    },
    switchAccount() {
      generation++;
      onAuthChange();
    },
    setSettings(patch: Partial<MekaAutoReviewSettings>, immediate = false) {
      settings = { ...settings, ...patch };
      service.settingsChanged({ immediate });
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it('resets readiness backoff and sends a heartbeat immediately on recovery', async () => {
  const { service, fetch, recovered } = setup();
  fetch.mockRejectedValueOnce(new Error('Network disconnected'));
  await vi.advanceTimersByTimeAsync(0);
  expect(service.getStatus().lastSyncOk).toBe(false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(fetch).toHaveBeenCalledOnce();
  recovered();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(service.getStatus().lastSyncOk).toBe(true);
  service.dispose();
});

it('reports newly enabled settings without a timer and waits for their heartbeat acknowledgment', async () => {
  const { service, fetch, setSettings, body } = setup();
  await vi.advanceTimersByTimeAsync(0);
  const ack = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(ack.promise);
  setSettings({ enabled: true }, true);
  const settled = vi.fn();
  const first = service.reportNow().then(settled);
  const second = service.reportNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(body(1)).toMatchObject({ automationEnabled: true });
  expect(settled).not.toHaveBeenCalled();
  ack.resolve(ok());
  await first;
  await expect(second).resolves.toMatchObject({ settings: { enabled: true }, lastSyncOk: true });
  service.dispose();
});

it('waits for the current settings heartbeat instead of returning the superseded one', async () => {
  const { service, fetch, setSettings, body } = setup();
  const old = Promise.withResolvers<Response>();
  const ack = Promise.withResolvers<Response>();
  fetch.mockReturnValueOnce(old.promise).mockReturnValueOnce(ack.promise);
  await vi.advanceTimersByTimeAsync(0);
  setSettings({ enabled: true }, true);
  const result = service.reportNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(body(0)).toMatchObject({ automationEnabled: false });
  expect(body(1)).toMatchObject({ automationEnabled: true });
  ack.resolve(new Response(null, { status: 503 }));
  await expect(result).resolves.toMatchObject({ settings: { enabled: true }, lastSyncOk: false, lastError: 'serviceUnavailable' });
  old.resolve(ok());
  service.dispose();
});

it('debounces slot changes, normalizes the count, and sends zero on shutdown', async () => {
  const { service, fetch, body } = setup();
  await vi.advanceTimersByTimeAsync(0);
  service.setActiveSlots(1.5);
  service.setActiveSlots(2.8);
  await vi.advanceTimersByTimeAsync(249);
  expect(fetch).toHaveBeenCalledTimes(1);
  service.setActiveSlots(2.1);
  await vi.advanceTimersByTimeAsync(1);
  expect(body(1).activeSlots).toBe(2);
  service.setActiveSlots(-1);
  await vi.advanceTimersByTimeAsync(250);
  expect(body(2).activeSlots).toBe(0);
  service.setActiveSlots(1);
  service.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(body(3)).toMatchObject({ online: false, activeSlots: 0 });
});

it('reports the selected model engine immediately and follows the auxiliary route after reset', async () => {
  const { service, body, fetch, setSettings, evaluateAutoReviewReadiness } = setup(true, 'pi');
  await vi.advanceTimersByTimeAsync(0);
  expect(body(0)).toMatchObject({ preferredEngine: 'pi' });
  const modelSelection = { agentKind: 'acp', model: 'gemini-4-neon', effort: 'high', agentDeviceId: 'peer' } as const;
  setSettings({ modelSelection }, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(evaluateAutoReviewReadiness).toHaveBeenLastCalledWith(expect.objectContaining({ modelSelection }), expect.any(AbortSignal));
  expect(body(1)).toMatchObject({ preferredEngine: 'acp', availableEngines: ['acp'] });
  expect(service.getStatus().settings).toMatchObject({ modelSelection, preferredEngine: 'acp' });
  setSettings({ modelSelection: undefined }, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(body(2)).toMatchObject({ preferredEngine: 'pi' });
});

it('debounces route changes and withholds readiness for an unavailable configured route', async () => {
  const f = setup();
  f.setSettings({ enabled: true });
  await vi.advanceTimersByTimeAsync(250);
  expect(f.body(0)).toMatchObject({ automationEnabled: true });
  f.evaluateAutoReviewReadiness.mockResolvedValue({ preferredEngine: 'acp', availableEngines: [] });
  f.routeChanged();
  f.routeChanged();
  expect(f.service.getStatus().availableEngines).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  expect(f.fetch).toHaveBeenCalledTimes(2);
  expect(f.body(1)).toMatchObject({ preferredEngine: 'acp', availableEngines: [], automationEnabled: false });
  expect(f.service.getStatus().settings.enabled).toBe(true);
  f.service.dispose();
});

it('posts the local device readiness on startup and at 45 second intervals', async () => {
  const { service, fetch, tokens, body } = setup();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe(origin + '/api/auto-review/automation-readiness');
  expect(init).toMatchObject({ method: 'POST', redirect: 'manual', credentials: 'omit' });
  expect(tokens.getToken).toHaveBeenCalledWith({ audience: 'org:meka-workspace', membershipId: 'member1' });
  expect(body(0)).toEqual({
    deviceId: 'test-device', online: true, automationEnabled: false, preferredEngine: 'claude-code',
    availableEngines: ['claude-code', 'pi'], activeSlots: 0, maxSlots: 5,
  });
  expect(service.getStatus()).toEqual({
    lastReportedAt: expect.any(Number), lastSyncOk: true, lastError: null, lastErrorDetail: null,
    availableEngines: ['claude-code', 'pi'], settings: DEFAULT_MEKA_AUTO_REVIEW_SETTINGS,
  });
  await vi.advanceTimersByTimeAsync(44_999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('skips signed-out reporting and debounces login and settings changes into one heartbeat', async () => {
  const { service, fetch, tokens, body, setAuthenticated, setSettings } = setup(false);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(tokens.getToken).not.toHaveBeenCalled();
  expect(service.getStatus()).toMatchObject({ lastReportedAt: null, lastSyncOk: false, lastError: null });
  setAuthenticated(true);
  setSettings({ enabled: true });
  await vi.advanceTimersByTimeAsync(100);
  setSettings({ preferredEngine: 'pi', maxConcurrency: 4 });
  await vi.advanceTimersByTimeAsync(249);
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(body(0)).toMatchObject({ automationEnabled: true, preferredEngine: 'pi', maxSlots: 4 });
  setAuthenticated(false);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(service.getStatus()).toMatchObject({ lastReportedAt: null, lastSyncOk: false, lastError: null });
});

it('refreshes the PSB token and recovers after backing off a failed heartbeat', async () => {
  const { service, fetch, tokens } = setup();
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ error: { code: 'RATE_LIMIT', message: 'Try again later fixture-token' } }, { status: 429 }));
  await vi.advanceTimersByTimeAsync(0);
  expect(tokens.invalidate).toHaveBeenCalledWith({
    audience: 'org:meka-workspace', membershipId: 'member1', expectedToken: 'fixture-token',
  });
  expect(service.getStatus()).toMatchObject({ lastSyncOk: false, lastError: 'rateLimited', lastErrorDetail: 'HTTP 429 · RATE_LIMIT · Try again later [redacted]' });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(service.getStatus()).toMatchObject({ lastSyncOk: true, lastError: null, lastErrorDetail: null });
  await vi.advanceTimersByTimeAsync(45_000);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it('reports the network error code and clears the detail on settings change', async () => {
  const { service, fetch, setSettings } = setup();
  fetch.mockRejectedValueOnce(new Error('fetch failed fixture-token', { cause: { code: 'EAI_AGAIN' } }));
  await vi.advanceTimersByTimeAsync(0);
  expect(service.getStatus()).toMatchObject({ lastError: 'network', lastErrorDetail: expect.stringContaining('EAI_AGAIN') });
  expect(service.getStatus().lastErrorDetail).not.toContain('fixture-token');
  setSettings({ enabled: true });
  expect(service.getStatus().lastErrorDetail).toBeNull();
});

it('serializes a settings change behind an in-flight report and times out a stalled request', async () => {
  const { service, fetch, body, setSettings } = setup();
  fetch.mockImplementationOnce(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  const signal = fetch.mock.calls[0][1]?.signal;
  setSettings({ enabled: true });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(2);
  expect(signal?.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(body(1)).toMatchObject({ automationEnabled: true });
  expect(service.getStatus()).toMatchObject({ lastSyncOk: true, lastError: null });
});

it('clears the previous account’s status and discards its unfinished report', async () => {
  const { service, fetch, tokens, switchAccount } = setup();
  fetch.mockImplementationOnce(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  switchAccount();
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(service.getStatus()).toMatchObject({ lastReportedAt: null, lastError: null, availableEngines: [] });
  await vi.advanceTimersByTimeAsync(250);
  expect(tokens.getToken).toHaveBeenLastCalledWith({ audience: 'org:meka-workspace', membershipId: 'member2' });
  expect(service.getStatus()).toMatchObject({ lastSyncOk: true });
});

it('bounds the entire report when token issuance stalls', async () => {
  const { service, fetch, tokens } = setup();
  tokens.getToken.mockImplementationOnce(() => new Promise(() => {}));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetch).not.toHaveBeenCalled();
  expect(service.getStatus()).toMatchObject({ lastSyncOk: false, lastError: 'timeout' });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(service.getStatus()).toMatchObject({ lastSyncOk: true, lastError: null });
});

it('discards settings that changed while the PSB token was being issued', async () => {
  const { tokens, fetch, body, setSettings } = setup();
  let finishToken!: (value: string) => void;
  tokens.getToken.mockImplementationOnce(() => new Promise(resolve => { finishToken = resolve; }));
  await vi.advanceTimersByTimeAsync(0);
  setSettings({ enabled: true, preferredEngine: 'pi' });
  finishToken('fixture-token');
  await vi.advanceTimersByTimeAsync(250);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(body(0)).toMatchObject({ automationEnabled: true, preferredEngine: 'pi' });
});

it('disposes once and makes a short best-effort offline report', async () => {
  const { service, fetch, body, unsubscribe } = setup();
  await vi.advanceTimersByTimeAsync(0);
  expect(service.dispose()).toBeUndefined();
  service.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(body(1)).toEqual({
    deviceId: 'test-device', online: false, automationEnabled: false, preferredEngine: 'claude-code',
    availableEngines: ['claude-code', 'pi'], activeSlots: 0, maxSlots: 5,
  });
  await vi.advanceTimersByTimeAsync(180_000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('caps consecutive failure backoff at 45 seconds and resets after recovery', async () => {
  const { service, fetch } = setup();
  fetch.mockRejectedValueOnce(new Error('down 1'))
    .mockRejectedValueOnce(new Error('down 2'))
    .mockRejectedValueOnce(new Error('down 3'))
    .mockRejectedValueOnce(new Error('down 4'))
    .mockRejectedValueOnce(new Error('down 5'))
    .mockResolvedValueOnce(ok())
    .mockRejectedValueOnce(new Error('down 6'));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  for (const [index, delay] of [[2, 10_000], [3, 20_000], [4, 30_000], [5, 45_000], [6, 45_000]] as const) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(fetch).toHaveBeenCalledTimes(index - 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(index);
  }
  expect(service.getStatus().lastSyncOk).toBe(true);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(service.getStatus().lastSyncOk).toBe(false);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(fetch).toHaveBeenCalledTimes(7);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(8);
  service.dispose();
});

it('still sends slot updates while lastError is present', async () => {
  const { service, fetch, body } = setup();
  fetch.mockRejectedValueOnce(new Error('transient outage'));
  await vi.advanceTimersByTimeAsync(0);
  expect(service.getStatus().lastError).toBe('network');
  service.setActiveSlots(1);
  await vi.advanceTimersByTimeAsync(249);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(body(1)).toMatchObject({ activeSlots: 1 });
  expect(service.getStatus().lastSyncOk).toBe(true);
  service.dispose();
});

it('updates activeSlots without bypassing rateLimited backoff', async () => {
  const { service, fetch, body } = setup();
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'RATE_LIMIT', message: 'slow down' } }, { status: 429 }));
  await vi.advanceTimersByTimeAsync(0);
  expect(service.getStatus().lastError).toBe('rateLimited');
  service.setActiveSlots(2);
  await vi.advanceTimersByTimeAsync(250);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(9_749);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(body(1)).toMatchObject({ activeSlots: 2 });
  expect(service.getStatus().lastSyncOk).toBe(true);
  service.dispose();
});

it('refreshes immediately on notifyServerReachable when failing, throttles duplicates, and respects rate limits and freshness', async () => {
  const { service, fetch } = setup();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  service.notifyServerReachable();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(44_999);
  fetch.mockRejectedValueOnce(new Error('temporary loss'));
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(service.getStatus().lastError).toBe('network');

  service.notifyServerReachable();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(service.getStatus().lastSyncOk).toBe(true);

  await vi.advanceTimersByTimeAsync(44_999);
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'RATE_LIMIT', message: 'slow down' } }, { status: 429 }));
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(service.getStatus().lastError).toBe('rateLimited');
  service.notifyServerReachable();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(4);

  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(service.getStatus().lastSyncOk).toBe(true);

  await vi.advanceTimersByTimeAsync(44_999);
  fetch.mockRejectedValueOnce(new Error('outage again'));
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(6);
  fetch.mockRejectedValueOnce(new Error('still failing'));
  service.notifyServerReachable();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(7);
  service.notifyServerReachable();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(7);
  service.dispose();
});
