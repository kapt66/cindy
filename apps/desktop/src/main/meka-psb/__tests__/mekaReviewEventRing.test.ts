import { describe, expect, it } from 'vitest';
import { listMekaReviewEvents, MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH, mekaReviewTraceRoute, observeMekaPsbRequest, recordMekaReviewEvent,
  recordMekaReviewScopeTrace, redactMekaReviewDiagnosticText } from '../mekaReviewEventRing.js';
import type { MekaReviewDiagnosticEventEntry } from '../../../shared/meka-review-diagnostics.js';

const entry: MekaReviewDiagnosticEventEntry = {
  ts: '2026-12-10T08:00:00.000Z', source: 'ipc', action: 'list-candidates', sessionId: 'session-a', ok: false,
};

describe('Meka review event ring', () => {
  it.each([
    ['ABORTED', new DOMException('Cancelled', 'AbortError')],
    ['TIMEOUT', new DOMException('Timed out', 'TimeoutError')],
    ['NETWORK_ERROR', new TypeError('fetch failed')],
  ])('records %s when the PSB request rejects', async (errorCode, error) => {
    await expect(observeMekaPsbRequest('test-psb', 'mk-0123456789abcdef', async () => { throw error; })).rejects.toBe(error);
    expect(listMekaReviewEvents({ limit: 1 })[0]).toMatchObject({
      errorCode, ok: errorCode === 'ABORTED', ...(errorCode === 'ABORTED' && { cancelled: true }),
    });
  });

  it('records abort signals with custom reasons and distinguishes manual redirects', async () => {
    const signal = AbortSignal.abort(new Error('Cancelled'));
    await expect(observeMekaPsbRequest('test-psb', 'mk-0123456789abcdef', async () => {
      signal.throwIfAborted();
      return null;
    }, { signal })).rejects.toBe(signal.reason);
    expect(listMekaReviewEvents({ limit: 1 })[0].errorCode).toBe('ABORTED');
    await observeMekaPsbRequest('test-psb', 'mk-0123456789abcdef', async () => new Response(null, { status: 302 }));
    expect(listMekaReviewEvents({ limit: 1 })[0]).toMatchObject({ errorCode: 'HTTP_REDIRECT', ok: false });
  });
  it('keeps the newest 100 entries and filters before applying the limit', () => {
    for (let index = 0; index < 105; index++) {
      recordMekaReviewEvent({ ...entry, action: 'request-' + index, sessionId: index % 2 ? 'session-a' : 'session-b' });
    }
    const events = listMekaReviewEvents();
    expect(events).toHaveLength(100);
    expect(events[0].action).toBe('request-104');
    expect(events.at(-1)?.action).toBe('request-5');
    const scoped = listMekaReviewEvents({ sessionId: 'session-a', limit: 1 });
    expect(scoped.map(event => event.action)).toEqual(['request-103']);
    scoped[0].action = 'mutated';
    expect(listMekaReviewEvents({ sessionId: 'session-a', limit: 1 })[0].action).toBe('request-103');
  });

  it('evicts by UTF-8 bytes, including JSON escaping overhead', () => {
    for (let index = 0; index < 100; index++) {
      recordMekaReviewEvent({ ...entry, action: 'request-' + index, message: '诊断🛠"'.repeat(220) });
    }
    const events = listMekaReviewEvents();
    expect(events.length).toBeLessThan(100);
    expect(events[0].action).toBe('request-99');
    expect(Buffer.byteLength(JSON.stringify(events))).toBeLessThanOrEqual(64_000);
    expect(events.every(event => !/[\uD800-\uDBFF]$/u.test(event.message ?? ''))).toBe(true);
  });

  it('redacts credentials and content before recording a message', () => {
    const values = [
      'Bearer hidden-bearer', 'eyJhidden.jwt.secret', 'Cookie: hidden-cookie', 'P4PASSWD=hidden-pass',
      'P4TICKETS=/home/hidden-user/hidden-tickets', '{\\"leaseToken\\":\\"hidden-lease\\"}',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nhidden-key\n-----END OPENSSH PRIVATE KEY-----',
      'https://hidden-user:hidden-password@example.com/health', 'hidden-email@example.com',
      'failed opening C:\\hidden-user\\Workspace\\game', 'messages: hidden-chat', 'diff --git hidden-patch',
    ];
    for (const message of values) recordMekaReviewEvent({ ...entry, message });
    const result = JSON.stringify(listMekaReviewEvents());
    expect(result).not.toContain('hidden-');
    expect(result).toContain('example.com');
    expect(result).toContain('<redacted:content>');
  });

  it('keeps an eight-turn analysis trace readable in diagnostics and masks unsafe route IDs', () => {
    const route = mekaReviewTraceRoute('cindy-ai', 'git/path/sk-fixture');
    expect(route).toBe('cindy-ai/<redacted>');
    expect(mekaReviewTraceRoute('xd', 'C:/private-model')).toBe('xd/<redacted>');
    recordMekaReviewScopeTrace({ mode: 'tool-loop', route, routeSource: 'utility', routeSkips: ['plugin:unavailable', 'session:unsupported'],
      hintLen: 1000, sessionLen: 3072, inRepos: 12, inFiles: 100, outRepos: 0, outFiles: 0, prefetch: { reads: 6, bytes: 12000 }, retries: 2,
      rounds: Array.from({ length: 8 }, (_, i) => ({ started: 0, ms: 9999, reads: 2, bytes: 6400, repos: 3, submit: 1, rejected: i === 3 })),
    }, 'session-a', 80_000, 'TIMEOUT');
    const [event] = listMekaReviewEvents({ sessionId: 'session-a' });
    expect(event).toMatchObject({ ok: false, timedOut: true, durationMs: 80000 });
    expect(JSON.parse(redactMekaReviewDiagnosticText(event.message!, undefined, MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH))).toMatchObject({
      mode: 'tool-loop', route, routeSource: 'utility', routeSkips: ['plugin:unavailable', 'session:unsupported'],
      hintLen: 1000, sessionLen: 3072, inRepos: 12, inFiles: 100, outRepos: 0, outFiles: 0,
      retry: 'invalid_scope', retries: 2, status: 'TIMEOUT', turns: 8,
    });
    expect(JSON.stringify(event)).not.toContain('sk-fixture');
  });

  it.each([
    'glpat-A1b2C3d4E5f6G7h8',
    'glpat-AbCd12_efGh34-Ij_-',
  ])('redacts a standalone GitLab token while preserving the surrounding message', token => {
    expect(redactMekaReviewDiagnosticText('GitLab rejected ' + token + ', retry later')).toBe(
      'GitLab rejected <redacted:gitlab-token>, retry later');
  });

  it('preserves HTTP origins and known routes while masking URL secrets and filesystem paths', () => {
    const clean = (value: string) => redactMekaReviewDiagnosticText(value, 'C:\\Users\\person');
    const origin = 'https://mekabot-test.meka.pawdy.fun';
    expect(clean(origin)).toBe(origin);
    expect(clean('PSB ' + origin + ':8443/api/health')).toBe('PSB ' + origin + ':8443/api/health');
    const signed = clean('https://hidden-user:hidden-pass@mekabot-test.meka.pawdy.fun/api/health?token=hidden-token#hidden-fragment');
    expect(signed).toContain(origin + '/api/health');
    expect(signed).toContain('<redacted:url-userinfo>');
    expect(signed).toContain('<redacted:url-query>');
    expect(signed).toContain('<redacted:url-fragment>');
    expect(clean(signed)).toBe(signed);
    expect(signed).not.toContain('hidden-');
    expect(clean("https://hidden-user:p'hidden-suffix@localhost")).toBe('https://localhost <redacted:url-userinfo>');
    expect(clean(origin + '/api/auto-review/runs/hidden-run')).toBe(origin + '/api/auto-review/runs <redacted:url-path>');
    expect(clean('http://localhost:3000/path/hidden-id?hidden-query')).toBe('http://localhost:3000 <redacted:url-path> <redacted:url-query>');
    expect(clean('read D:\\Projects\\foo')).toBe('read <path>');
    expect(clean('read d:/Projects/foo')).toBe('read <path>');
  });
});
