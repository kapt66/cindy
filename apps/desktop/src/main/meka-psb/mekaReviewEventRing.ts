import { homedir } from 'node:os';
import { isMekaTraceId, type MekaReviewDiagnosticEventEntry } from '../../shared/meka-review-diagnostics.js';
import { maskEmail } from '../logger.js';
import { redact } from '../log-upload/redact.js';

const MAX_EVENTS = 100;
const MAX_BYTES = 64_000;
const entries: { event: MekaReviewDiagnosticEventEntry; bytes: number }[] = [];
let totalBytes = 0;

const diagnosticUrlPaths = [
  '/api/auto-review/candidates/resolve', '/api/auto-review/runs/batch', '/api/auto-review/runs',
  '/api/submissions/jira/issues', '/api/people', '/api/health', '/health',
];

function redactHttpUrl(value: string): string {
  const punctuation = /['),.;}]+$/u.exec(value)?.[0] ?? '';
  const url = URL.parse(value.slice(0, value.length - punctuation.length));
  if (!url || !/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])$/iu.test(url.hostname)) return '<redacted:url>' + punctuation;
  const route = diagnosticUrlPaths.find(path => url.pathname === path || url.pathname.startsWith(path + '/')) ?? '';
  return url.origin + route + (url.pathname !== '/' && url.pathname !== route ? ' <redacted:url-path>' : '') +
    (url.username || url.password ? ' <redacted:url-userinfo>' : '') +
    (url.search ? ' <redacted:url-query>' : '') + (url.hash ? ' <redacted:url-fragment>' : '') + punctuation;
}

export function redactMekaReviewDiagnosticText(value: string, home = homedir(), limit = 1024): string {
  if (value.length > 64 * 1024) return '<redacted:oversized>';
  if (/(?:^|[\r\n])\s*(?:diff --git |@@ |[+-]{3} )|\b(?:prompt|transcript|conversation|messages|changedFiles|fileContent|patch|diff)[\\"'\s]*[:=]/iu.test(value)) {
    return '<redacted:content>';
  }
  const text = value.replace(/-----BEGIN[^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END[^\r\n]*PRIVATE KEY-----|$)/giu, '<redacted:private-key>')
    .replace(/\b(?:P4USER|P4CLIENT|P4PORT|P4IGNORE|P4CONFIG)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;]+)/giu, '<redacted:p4-env>')
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s"<>]+/giu, (url, scheme: string) =>
      /^https?$/iu.test(scheme) ? redactHttpUrl(url) : '<redacted:url>')
    .replace(/\b(?:authorization|set-cookie|cookie|p4passwd|p4tickets|p4loginsso|lease[ _-]?token)[\\"'\s]*[:=][^\r\n]*/giu, '<redacted:credential>')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/giu, '<redacted:authorization>')
    .replace(/\bglpat-[A-Za-z0-9_-]{16,}/gu, '<redacted:gitlab-token>')
    .replace(/\beyJ[A-Za-z0-9_=-]+(?:\.[A-Za-z0-9_=-]+){0,2}/gu, '<redacted:jwt>')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, email => maskEmail(email))
    .replace(/(?:(?<![A-Za-z0-9_.:/-])[A-Z]:(?!\/{2})[\\/]|\\{2}|(?<![\w.:/])\/(?!\*))[^\r\n"'<>|,;}\])]+/giu, '<path>');
  const user = home.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1);
  const clean = redact(text, home).replace(/[\p{Cc}\p{Cf}]+/gu, ' ');
  const sanitized = user && user.length >= 3
    ? clean.replace(new RegExp('(?<![\\p{L}\\p{N}-])' + RegExp.escape(user) + '(?![\\p{L}\\p{N}-])', 'giu'), '<redacted:user>').trim()
    : clean.trim();
  return sanitized.slice(0, (sanitized.codePointAt(limit - 1) ?? 0) > 0xffff ? limit - 1 : limit);
}

const eventSources = new Set<MekaReviewDiagnosticEventEntry['source']>(['ipc', 'meka-p4', 'shared-proxy', 'plugin']);

export type MekaReviewScopeRouteSource = 'plugin' | 'session' | 'utility';
export type MekaReviewScopeRouteSkipReason =
  | 'unconfigured' | 'unavailable' | 'unsupported' | 'remote-device' | 'local-acp-unsupported' | 'failed' | 'duplicate';
export type MekaReviewScopeRouteSkip = `${Exclude<MekaReviewScopeRouteSource, 'utility'>}:${MekaReviewScopeRouteSkipReason}`;
export const MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH = 640;

export interface MekaReviewScopeTrace {
  mode: 'tool-loop' | 'oneshot-fallback';
  route?: string;
  routeSource?: MekaReviewScopeRouteSource;
  routeSkips?: MekaReviewScopeRouteSkip[];
  hintLen?: number;
  sessionLen?: number;
  inRepos?: number;
  inFiles?: number;
  outRepos?: number;
  outFiles?: number;
  fallback?: 'no-native-route';
  prefetch?: { reads: number; bytes: number };
  retries?: number;
  rounds: Array<{ started: number; ms?: number; reads: number; bytes: number; repos: number; submit: number; rejected: boolean }>;
}

export function mekaReviewTraceRoute(provider: string, model: string): string {
  const safeLabel = (value: string) => /^[a-z0-9][a-z0-9_.:/-]{0,79}$/iu.test(value) &&
    !/\.\.|^[a-z]:\/|[:][/]{2}|(?:^|[/_:])(?:sk-|eyJ|gh[pousr]_|github_pat_|xox[bpars]-|AKIA)|[a-z0-9_=-]{32,}/iu.test(value)
    ? value : '<redacted>';
  return safeLabel(provider) + '/' + safeLabel(model);
}

export function recordMekaReviewScopeTrace(trace: MekaReviewScopeTrace, sessionId: string, durationMs: number,
  status: 'OK' | 'ABORTED' | 'TIMEOUT' | 'FAILED' | 'PARSE_ERROR' | 'NO_MODEL'): void {
  const rounds = trace.rounds.slice(0, 8).map(({ started, ms, reads, bytes, repos, submit }) =>
    [ms ?? Math.round(performance.now() - started), reads, bytes, repos, submit]);
  const summary = { mode: trace.mode, status, turns: rounds.length, rounds, fallback: trace.fallback,
    retry: trace.rounds.some(round => round.rejected) ? 'invalid_scope' : undefined,
    retries: trace.retries || undefined, pre: trace.prefetch ? [trace.prefetch.reads, trace.prefetch.bytes] : undefined,
    routeSource: trace.routeSource, routeSkips: trace.routeSkips?.slice(0, 4),
    hintLen: trace.hintLen ?? 0, sessionLen: trace.sessionLen ?? 0, inRepos: trace.inRepos ?? 0,
    inFiles: trace.inFiles ?? 0, outRepos: trace.outRepos ?? 0, outFiles: trace.outFiles ?? 0 };
  const remaining = MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH - JSON.stringify({ ...summary, route: '' }).length;
  const message = JSON.stringify({ ...summary, route: trace.route && remaining > 0 ? trace.route.slice(0, remaining) : undefined });
  recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'analyze-scope-trace', sessionId, durationMs,
    ok: status === 'OK', cancelled: status === 'ABORTED', timedOut: status === 'TIMEOUT', errorCode: status === 'OK' ? undefined : status, message });
}

export function recordMekaReviewEvent(entry: MekaReviewDiagnosticEventEntry): void {
  if (!eventSources.has(entry.source) || !/^[a-z0-9_./:-]{1,128}$/iu.test(entry.action)) return;
  const time = Date.parse(entry.ts);
  const event: MekaReviewDiagnosticEventEntry = {
    ts: new Date(Number.isFinite(time) ? time : Date.now()).toISOString(), source: entry.source, action: entry.action,
    ok: entry.ok === true || entry.cancelled === true,
    ...(Number.isFinite(entry.durationMs) && entry.durationMs! >= 0 ? { durationMs: entry.durationMs } : {}),
    ...(entry.cancelled === true ? { cancelled: true } : entry.timedOut === true ? { timedOut: true } : {}),
    ...(typeof entry.errorCode === 'string' && /^[a-z0-9_.:-]{1,96}$/iu.test(entry.errorCode) ? { errorCode: entry.errorCode } : {}),
    ...(typeof entry.message === 'string' ? { message: redactMekaReviewDiagnosticText(entry.message) } : {}),
    ...(typeof entry.sessionId === 'string' && /^[a-z0-9_.:-]{1,128}$/iu.test(entry.sessionId) ? { sessionId: entry.sessionId } : {}),
    ...(typeof entry.reviewRunId === 'string' && /^[a-z0-9_.:-]{1,128}$/iu.test(entry.reviewRunId) ? { reviewRunId: entry.reviewRunId } : {}),
    ...(isMekaTraceId(entry.traceId) ? { traceId: entry.traceId } : {}),
  };
  const bytes = Buffer.byteLength(JSON.stringify(event)) + 1;
  while (entries.length >= MAX_EVENTS || totalBytes + bytes + 2 > MAX_BYTES) totalBytes -= entries.shift()!.bytes;
  entries.push({ event, bytes });
  totalBytes += bytes;
}

export function listMekaReviewEvents({ sessionId, limit = MAX_EVENTS }: { sessionId?: string | null; limit?: number } = {}): MekaReviewDiagnosticEventEntry[] {
  const count = Number.isFinite(limit) ? Math.max(0, Math.min(MAX_EVENTS, Math.floor(limit))) : MAX_EVENTS;
  if (!count) return [];
  return entries.filter(({ event }) => sessionId == null || event.sessionId === sessionId)
    .slice(-count).reverse().map(({ event }) => ({ ...event }));
}

export async function observeMekaPsbRequest<T extends Response | null>(action: string, traceId: string, request: () => Promise<T>,
  context?: Pick<MekaReviewDiagnosticEventEntry, 'sessionId' | 'reviewRunId'> & { signal?: AbortSignal }): Promise<T> {
  const start = performance.now();
  const { signal, ...eventContext } = context ?? {};
  let response: Response | null = null;
  let timedOut = false;
  let errorCode: string | undefined;
  try {
    const result = await request();
    response = result;
    return result;
  } catch (error) {
    const reason = signal?.aborted ? signal.reason : error;
    timedOut = reason?.name === 'TimeoutError' || reason?.code === 'MEKA_REVIEW_TIMEOUT';
    errorCode = timedOut ? 'TIMEOUT' : signal?.aborted || reason?.name === 'AbortError' ? 'ABORTED' : 'NETWORK_ERROR';
    throw error;
  } finally {
    const redirected = response && (response.redirected || response.type === 'opaqueredirect' ||
      (response.status >= 300 && response.status < 400));
    recordMekaReviewEvent({ ...eventContext, ts: new Date().toISOString(), source: 'ipc', action, traceId,
      durationMs: Math.round(performance.now() - start), ok: response?.ok === true && !redirected, timedOut, cancelled: errorCode === 'ABORTED',
      errorCode: errorCode ?? (redirected ? 'HTTP_REDIRECT' : response && !response.ok ? 'HTTP_' + response.status : undefined) });
  }
}
