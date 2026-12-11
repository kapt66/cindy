import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir } from 'node:os';
import type { MekaReviewScopeTranscript } from '../../shared/meka-review-diagnostics.js';
import type { MekaReviewScopeAnalyzeResult } from '../../shared/meka-review-submit.js';
import { getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import type { MekaReviewScopeTrace } from './mekaReviewEventRing.js';

const MAX_RECORDS = 5;
const MAX_BYTES = 48 * 1024;
const TRUNCATED = '[truncated]';
const FIELD = /(?:^|[^\w-])((?:\\?['"])?(?:proxy[-_]?authorization|authorization|(?:set[-_]?)?cookie|(?:x[-_]?)?api[-_ ]?key|(?:client[-_ ]?)?secret|(?:p4)?passw(?:or)?d|passwd|pwd|p4tickets?|p4loginsso|(?:access|refresh|id|session|lease)[-_ ]?token|token|credentials?|private[-_ ]?key|aws_secret_access_key)(?:\\?['"])?\s*[:=]\s*)/giu;
const FIELD_VALUE = /(?:\[redacted\]|"(?:[^"\\\r\n]|\\.)*(?:"|(?=[\r\n]|$))|'(?:[^'\\\r\n]|\\.)*(?:'|(?=[\r\n]|$))|\\"[^\r\n]*?(?:\\"|(?=\\[rn]|[\r\n]|$))|(?:Bearer|Basic)\s+[^\s"',;<>]+|[^\s,;}\]"'<>]+)/iu;
const CREDENTIAL_FIELD = new RegExp(FIELD.source + FIELD_VALUE.source, FIELD.flags);
const SENSITIVE_KEY = /^(?:.*(?:password|passwd|secret|token|credential|cookie|authorization)|(?:x[-_]?)?api[-_ ]?key|pwd|p4tickets?|p4loginsso|private[-_ ]?key)$/iu;
const ABSOLUTE_PATH = /(?:\bfile:[\\/]+|(?<![\p{L}\d_])[a-z]:[\\/]+|(?<!\\)\\{2,}[^\\/\s"'<>]+\\+|(?<![\w/:])\/\/(?=[^/\s*"'<>])|(?<![\w/])\/(?=[^/\s*"'<>])(?!\/?(?:untrusted-data|user-analysis-hint)>))(?:[^\r\n"'\x60<>|,;}\])\\]|\\(?!["']))*/giu;

export function redactMekaReviewScopePaths(value: string, homeDir = homedir()): string {
  let clean = value.replace(ABSOLUTE_PATH, '<path>');
  if (!homeDir || homeDir.length < 4) return clean;
  for (const home of new Set([homeDir, homeDir.replaceAll('\\', '/'), homeDir.replaceAll('\\', '\\\\')])) {
    clean = clean.replaceAll(home, '<path>');
  }
  return clean;
}

function redactCredentials(raw: string): string {
  return raw.replace(/-----BEGIN[^\r\n]*?PRIVATE KEY-----[\s\S]*?(?:-----END[^\r\n]*?PRIVATE KEY-----|$)/giu, '[redacted]')
    .replace(/\b((?:set-cookie|cookie|(?:proxy-)?authorization)[ \t]*:[ \t]*)[^\r\n]*?(?=\\[rn]|[\r\n]|$)/giu, '$1[redacted]')
    .replace(CREDENTIAL_FIELD, (match, field: string) => {
      const start = match.indexOf(field) + field.length;
      const value = match.slice(start);
      const quote = value.match(/^(?:\\"|["'])/u)?.[0] ?? '';
      const closing = value.length > quote.length && value.endsWith(quote) ? quote : '';
      return match.slice(0, start) + quote + '[redacted]' + closing;
    })
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z\d._~+/=-]+/giu, '[redacted]')
    .replace(/\b(?:sk-[\w-]{6,}|(?:glpat-|github_pat_|gh[pousr]_|xox[bpars]-)[\w-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[\w-]+(?:\.[\w-]+){1,2})\b/gu, '[redacted]')
    .replace(/\b[0-9a-f]{32}\b/giu, '[redacted]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?::[^\s/@]*)?@/giu, '$1[redacted]@');
}

function boundedText(raw: string, limit: number, pathHome?: string): string {
  const source = raw.length > 256 * 1024 ? raw.slice(0, 256 * 1024) : raw;
  const text = source.replace(/[^\P{Cc}\n\r\t]/gu, '').replace(/\p{Cf}/gu, '');
  const clean = redactCredentials(pathHome === undefined ? text : redactMekaReviewScopePaths(text, pathHome));
  if (Buffer.byteLength(JSON.stringify(clean)) <= limit && raw === source) return clean;
  let low = 0;
  let high = Math.min(clean.length, limit);
  const prefix = (length: number) => clean.slice(0, length).replace(/[\uD800-\uDBFF]$/u, '');
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(JSON.stringify(prefix(middle) + TRUNCATED)) <= limit) low = middle;
    else high = middle - 1;
  }
  return prefix(low) + TRUNCATED;
}

type Transcript = MekaReviewScopeTranscript;
type Turn = Transcript['turns'][number];
type Route = Pick<Turn, 'providerId' | 'model' | 'routeSource'>;
type Input = { sessionId: string; jiraKey: string; analysisHint?: string };

const records: { scope: string; sessionId: string; transcript: Transcript }[] = [];
const transcriptAccess = new AsyncLocalStorage<string>();
let generation = 0;
onAppSessionInvalidated(() => { generation++; records.length = 0; });

export function withMekaReviewScopeTranscriptAccess<T>(scope: string, run: () => T): T {
  return transcriptAccess.run(scope, run);
}

function ownerKey(): string | null {
  if (isAppSessionBoundaryPending()) return null;
  const { dataOwnerId, generation } = getActiveAppSession();
  return dataOwnerId === null ? null : JSON.stringify([dataOwnerId, generation]);
}

let storedOwner: string | null = null;
function currentOwner(): string | null {
  const owner = ownerKey();
  if (owner !== storedOwner) { records.length = 0; storedOwner = owner; }
  return owner;
}

export function listMekaReviewScopeTranscripts(sessionId?: string | null, scope = 'local'): Transcript[] {
  if (!currentOwner() || (scope !== 'local' && !sessionId)) return [];
  return records.filter(row => row.scope === scope && (sessionId == null || row.sessionId === sessionId))
    .slice().reverse().map(row => structuredClone(row.transcript));
}

export function beginMekaReviewScopeTranscript(input: Input) {
  const owner = currentOwner();
  const scope = transcriptAccess.getStore() ?? 'local';
  const epoch = generation;
  const started = performance.now();
  let closed = false;
  let route: Route = {};
  let turn: Turn | undefined;
  let turnStarted = 0;
  const pathHome = scope === 'local' ? undefined : homedir();
  const sanitize = (value: string, limit: number) => boundedText(value, limit, pathHome);
  const transcript: Transcript = {
    ts: new Date().toISOString(), sessionId: sanitize(input.sessionId, 256), durationMs: 0, mode: 'tool-loop', status: 'FAILED',
    jiraKey: sanitize(input.jiraKey, 256), analysisHint: sanitize(input.analysisHint ?? '', 4096), routeSkips: [],
    inRepos: 0, inFiles: 0, outRepos: 0, outFiles: 0, turns: [], result: { repos: [] },
  };
  const active = () => !closed && owner !== null && generation === epoch && owner === currentOwner();
  const size = () => Buffer.byteLength(JSON.stringify(transcript, null, 2));
  const fit = (remaining: number) => size() <= MAX_BYTES - remaining;
  const mark = () => { transcript.truncated = TRUNCATED; };
  const clean = (value: string, limit: number) => {
    const text = sanitize(value, limit);
    if (text.endsWith(TRUNCATED)) mark();
    return text;
  };
  const turnText = (target: Turn, key: 'text' | 'thinking' | 'systemPrompt' | 'userPrompt', text: string, limit: number) => {
    const remaining = MAX_BYTES - size() - 8192;
    target[key] = clean(text, Math.max(16, Math.min(limit, remaining)));
  };
  return {
    route(providerId: string, model: string, source?: Route['routeSource']) {
      if (!active()) return;
      const provider = clean(providerId, 160);
      const modelName = clean(model, 256);
      route = { providerId: provider, model: modelName,
        routeSource: source ?? (route.providerId === provider && route.model === modelName ? route.routeSource : undefined) };
      Object.assign(transcript, route);
      if (turn?.mode === 'one-shot') Object.assign(turn, route);
    },
    skip(skip: string) {
      if (!active()) return;
      const value = clean(skip, 128);
      if (!transcript.routeSkips.includes(value)) transcript.routeSkips.push(value);
    },
    oneShot() {
      if (!active()) return;
      transcript.mode = 'one-shot';
      route = {};
      delete transcript.providerId;
      delete transcript.model;
      delete transcript.routeSource;
    },
    startTurn(mode: Turn['mode'], systemPrompt: string, userPrompt: string) {
      const start = performance.now();
      const next: Turn = { round: transcript.turns.length + 1, durationMs: 0, mode,
        ...(mode === 'tool-loop' ? route : {}), toolCalls: [], toolResults: [] };
      const previous = transcript.turns.at(-1);
      if (active() && transcript.turns.length < 12 && fit(7168)) {
        transcript.turns.push(next);
        turn = next;
        turnStarted = start;
        if (transcript.systemPrompt === undefined) {
          transcript.systemPrompt = clean(systemPrompt, 8192);
          transcript.userPrompt = clean(userPrompt, 24 * 1024);
        } else if (mode !== previous?.mode) {
          if (systemPrompt !== transcript.systemPrompt) turnText(next, 'systemPrompt', systemPrompt, 8192);
          if (userPrompt !== transcript.userPrompt) turnText(next, 'userPrompt', userPrompt, 24 * 1024);
        }
      } else if (active()) mark();
      const recording = () => active() && turn === next;
      return {
        response(text: string, thinking?: string) {
          if (!recording()) return;
          turnText(next, 'text', text, 4096);
          if (thinking) turnText(next, 'thinking', thinking, 3072);
        },
        call(name: string, args: unknown) {
          if (!recording()) return;
          if (next.toolCalls.length >= 16 || !fit(9000)) { mark(); return; }
          let json: string | undefined;
          try { json = JSON.stringify(args, (key, value: unknown) => SENSITIVE_KEY.test(key) ? '[redacted]' : value); }
          catch { mark(); }
          next.toolCalls.push({ name: clean(name, 160), arguments: clean(json ?? 'null', 3072) });
        },
        reply(name: string, ok: boolean, content: string) {
          if (!recording()) return;
          if (next.toolResults.length >= 16 || !fit(9000)) { mark(); return; }
          next.toolResults.push({ name: clean(name, 160), ok, content: clean(content, 4096) });
        },
        finish() {
          if (!recording()) return;
          next.durationMs = Math.round(performance.now() - start);
          turn = undefined;
        },
      };
    },
    finish(trace: MekaReviewScopeTrace, status: Transcript['status'], result?: MekaReviewScopeAnalyzeResult) {
      if (!active()) return;
      closed = true;
      transcript.durationMs = Math.round(performance.now() - started);
      if (turn) turn.durationMs = Math.round(performance.now() - turnStarted);
      transcript.status = status === 'OK' && !result?.repos.some(repo => repo.selectedPaths.length) ? 'EMPTY' : status;
      transcript.inRepos = trace.inRepos ?? 0;
      transcript.inFiles = trace.inFiles ?? 0;
      transcript.outRepos = trace.outRepos ?? 0;
      transcript.outFiles = trace.outFiles ?? 0;
      transcript.result.errorCode = status !== 'OK' ? clean(result?.errorCode ?? status, 128) : undefined;
      transcript.result.summary = result?.suggestedSummary && clean(result.suggestedSummary, 768);
      for (const repo of result?.repos ?? []) {
        if (!repo.selectedPaths.length) continue;
        if (!fit(3500)) { mark(); break; }
        const row = { repoKey: clean(repo.repoKey, 512), selectedPaths: [] as string[],
          summary: clean(repo.suggestedSummary ?? '', 512), detail: clean(repo.suggestedDetail ?? '', 2000) };
        transcript.result.repos.push(row);
        for (const path of repo.selectedPaths) {
          if (!fit(1024)) { row.selectedPaths.push(TRUNCATED); mark(); break; }
          row.selectedPaths.push(clean(path, 768));
        }
      }
      while (size() > MAX_BYTES) {
        if (transcript.result.repos.length) transcript.result.repos.pop();
        else if (transcript.turns.length) transcript.turns.pop();
        else return;
        mark();
      }
      while (records.length >= MAX_RECORDS) records.shift();
      records.push({ scope, sessionId: input.sessionId, transcript });
    },
  };
}

export type MekaReviewScopeTranscriptRecorder = ReturnType<typeof beginMekaReviewScopeTranscript>;
