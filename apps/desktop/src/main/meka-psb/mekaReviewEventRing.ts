import { homedir } from 'node:os';
import type { MekaReviewDiagnosticEventEntry } from '../../shared/meka-review-diagnostics.js';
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
  // Keep delimiters used by prose outside the parsed URL.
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
    .replace(/\b([a-z][a-z0-9+.-]*):\/\/[^\s"<>]+/giu, (url, scheme: string) =>
      /^https?$/iu.test(scheme) ? redactHttpUrl(url) : '<redacted:url>')
    .replace(/\b(?:authorization|set-cookie|cookie|p4passwd|p4tickets|p4loginsso|lease[ _-]?token)[\\"'\s]*[:=][^\r\n]*/giu, '<redacted:credential>')
    .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/giu, '<redacted:authorization>')
    .replace(/\beyJ[A-Za-z0-9_=-]+(?:\.[A-Za-z0-9_=-]+){0,2}/gu, '<redacted:jwt>')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, email => maskEmail(email))
    .replace(/(?:(?<![A-Za-z0-9_.:/-])[A-Z]:(?!\/{2})[\\/]|\\{2}|(?<![\w.:/])\/(?!\*))[^\r\n"'<>|,;}\])]+/giu, '<path>');
  const clean = redact(text, home).replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
  return clean.slice(0, (clean.codePointAt(limit - 1) ?? 0) > 0xffff ? limit - 1 : limit);
}

const eventSources = new Set<MekaReviewDiagnosticEventEntry['source']>(['ipc', 'meka-p4', 'shared-proxy', 'plugin']);

export function recordMekaReviewEvent(entry: MekaReviewDiagnosticEventEntry): void {
  if (!eventSources.has(entry.source) || !/^[a-z0-9_./:-]{1,128}$/iu.test(entry.action)) return;
  const time = Date.parse(entry.ts);
  const event: MekaReviewDiagnosticEventEntry = {
    ts: new Date(Number.isFinite(time) ? time : Date.now()).toISOString(), source: entry.source, action: entry.action, ok: entry.ok === true,
    ...(Number.isFinite(entry.durationMs) && entry.durationMs! >= 0 ? { durationMs: entry.durationMs } : {}),
    ...(entry.timedOut === true ? { timedOut: true } : {}),
    ...(typeof entry.errorCode === 'string' && /^[a-z0-9_.:-]{1,96}$/iu.test(entry.errorCode) ? { errorCode: entry.errorCode } : {}),
    ...(typeof entry.message === 'string' ? { message: redactMekaReviewDiagnosticText(entry.message) } : {}),
    ...(typeof entry.sessionId === 'string' && /^[a-z0-9_.:-]{1,128}$/iu.test(entry.sessionId) ? { sessionId: entry.sessionId } : {}),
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
