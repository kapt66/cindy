import type { StructuredSubmitError } from './meka-submit-error';
import type { MekaAutoReviewEngine, MekaAutomationReadinessError } from './meka-automation-readiness';

export type MekaReviewDiagnosticSectionStatus = 'ok' | 'partial' | 'error' | 'timeout' | 'skipped' | 'unavailable';

export type MekaReviewRecoveryKind = 'open_auto_review_settings' | 'open_plugin_settings' | 'relogin' | 'retry_diagnostics';

export interface MekaAutoReviewDiagnosticStatus {
  enabled: boolean;
  running: boolean;
  ready: boolean;
  reason: 'disabled' | 'account_unavailable' | 'route_checking' | 'route_unavailable' | 'stopped' | null;
  preferredEngine: MekaAutoReviewEngine;
  modelLabel: string | null;
  activeSlots: number;
  maxConcurrency: number;
  lastReportedAt: number | null;
  lastSyncOk: boolean;
  lastError: MekaAutomationReadinessError | null;
  lastErrorDetail: string | null;
}

export interface MekaReviewConnectivityHealth {
  mcpr: 'authenticated' | 'unauthenticated' | 'expired' | 'unavailable';
  gitlab: 'authenticated' | 'auth_required' | 'unverified';
}

export const isMekaTraceId = (value: unknown): value is string => typeof value === 'string' && /^mk-[a-f0-9]{12,32}$/u.test(value);

export interface MekaReviewDiagnosticBottleneck {
  severity: 'critical' | 'warning' | 'info';
  code: string;
  title: string;
  evidence: string;
  suggestion: string;
  recoveryAction?: { kind: MekaReviewRecoveryKind; label: string };
}

export interface MekaReviewDiagnosticEventEntry {
  traceId?: string;
  reviewRunId?: string;
  ts: string;
  source: 'ipc' | 'meka-p4' | 'shared-proxy' | 'plugin';
  action: string;
  durationMs?: number;
  ok: boolean;
  timedOut?: boolean;
  cancelled?: boolean;
  errorCode?: string | null;
  message?: string | null;
  sessionId?: string | null;
}

export interface MekaReviewDiagnosticSection<T = unknown> {
  errorDetails?: StructuredSubmitError;
  status: MekaReviewDiagnosticSectionStatus;
  durationMs: number;
  error?: string | null;
  data: T | null;
}

export interface MekaReviewScopeTranscript {
  ts: string;
  sessionId: string;
  durationMs: number;
  mode: 'tool-loop' | 'one-shot';
  status: 'OK' | 'EMPTY' | 'FAILED' | 'NO_MODEL' | 'PARSE_ERROR' | 'ABORTED' | 'TIMEOUT';
  jiraKey: string;
  analysisHint: string;
  providerId?: string;
  model?: string;
  routeSource?: 'plugin' | 'session' | 'utility';
  routeSkips: string[];
  inRepos: number;
  inFiles: number;
  outRepos: number;
  outFiles: number;
  systemPrompt?: string;
  userPrompt?: string;
  turns: Array<{
    round: number;
    durationMs: number;
    mode: MekaReviewScopeTranscript['mode'];
    routeSource?: MekaReviewScopeTranscript['routeSource'];
    providerId?: string;
    model?: string;
    systemPrompt?: string;
    userPrompt?: string;
    text?: string;
    thinking?: string;
    toolCalls: Array<{ name: string; arguments: string }>;
    toolResults: Array<{ name: string; ok: boolean; content: string }>;
  }>;
  result: {
    summary?: string;
    errorCode?: string;
    repos: Array<{ repoKey: string; selectedPaths: string[]; summary: string; detail: string }>;
  };
  truncated?: '[truncated]';
}

export interface MekaReviewDiagnosticsRequest {
  sessionId?: string | null;
  deviceId?: string | null;
  runId?: string | null;
  jiraKey?: string | null;
  includeLogs?: boolean;
  ownerApprovalRequested?: boolean;
  requestId?: string;
}

export interface MekaReviewDiagnosticsReport {
  schemaVersion: 1;
  generatedAt: string;
  scope: 'local' | 'shared_guest';
  totalDurationMs: number;
  timedOut: boolean;
  bottlenecks: MekaReviewDiagnosticBottleneck[];
  sections: {
    environment: MekaReviewDiagnosticSection<Record<string, unknown>>;
    sessionAndRepos: MekaReviewDiagnosticSection<Record<string, unknown>>;
    p4Cli: MekaReviewDiagnosticSection<Record<string, unknown>>;
    recentEvents: MekaReviewDiagnosticSection<MekaReviewDiagnosticEventEntry[]>;
    hostLogs: MekaReviewDiagnosticSection<{ lines: string[]; truncated: boolean }>;
    pluginRuntime: MekaReviewDiagnosticSection<Record<string, unknown>>;
    psbRuns: MekaReviewDiagnosticSection<Record<string, unknown>>;
    aiScopeAnalysis?: MekaReviewDiagnosticSection<MekaReviewScopeTranscript[]>;
    guestLocal?: MekaReviewDiagnosticSection<Record<string, unknown>>;
    autoReviewAutomation?: MekaReviewDiagnosticSection<MekaAutoReviewDiagnosticStatus>;
    mcprAndGit?: MekaReviewDiagnosticSection<MekaReviewConnectivityHealth>;
  };
  markdown: string;
}

export interface MekaReviewSaveDiagnosticsRequest {
  format: 'markdown' | 'json';
  content: string;
  suggestedFileName?: string;
}

export interface MekaReviewSaveDiagnosticsResponse {
  saved: boolean;
  cancelled?: boolean;
  filePath?: string | null;
}

export function renderMekaReviewDiagnosticsMarkdown(report: MekaReviewDiagnosticsReport): string {
  const rows = Object.entries(report.sections).flatMap(([key, section]) => {
    if (!section) return [];
    const error = section.error?.replace(/[<>]/gu, character => character === '<' ? '&lt;' : '&gt;');
    const data = section.data === null ? '' : JSON.stringify(section.data, null, 2);
    return ['', '## ' + key, '', section.status + ' · ' + section.durationMs + ' ms',
      ...(error ? ['', error] : []), ...(data ? ['', '~~~~json', data, '~~~~'] : [])];
  });
  return ['# 提审诊断', '', report.generatedAt + ' · ' + report.scope + ' · ' + report.totalDurationMs + ' ms',
    '', '## 卡点', '', ...report.bottlenecks.flatMap(item => [
      '- **' + item.title + '** (' + item.severity + ', ' + item.code + ')', '  - ' + item.evidence, '  - ' + item.suggestion,
    ]), ...rows].join('\n');
}

export function formatMekaReviewDiagnosticsForAgent(report: MekaReviewDiagnosticsReport): string {
  const { aiScopeAnalysis: _aiScopeAnalysis, ...sections } = report.sections;
  const markdown = renderMekaReviewDiagnosticsMarkdown({ ...report, sections });
  const encoder = new TextEncoder();
  const byteLimit = 48_000;
  const { schemaVersion, scope, timedOut, bottlenecks } = report;
  const size = (text: string) => encoder.encode(JSON.stringify({ schemaVersion, scope, timedOut, bottlenecks, markdown: text })).length;
  if (size(markdown) <= byteLimit) return markdown;
  const suffix = '\n\n（诊断内容已截断）';
  const prefix = (end: number) => markdown.slice(0, (markdown.codePointAt(end - 1) ?? 0) > 0xffff ? end - 1 : end);
  let low = 0;
  let high = Math.min(markdown.length, byteLimit);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (size(prefix(middle) + suffix) <= byteLimit) low = middle;
    else high = middle - 1;
  }
  return prefix(low) + suffix;
}

export function formatMekaReviewDiagnosticsForChat(report: MekaReviewDiagnosticsReport): string {
  const { bottlenecks, sections } = report;
  const { autoReviewAutomation, mcprAndGit, p4Cli, psbRuns, recentEvents, environment, pluginRuntime, sessionAndRepos, guestLocal, hostLogs } = sections;
  const markdown = '请根据以下提审诊断分析卡点，并给出下一步建议。\n\n' + renderMekaReviewDiagnosticsMarkdown({
    ...report, bottlenecks, sections: { autoReviewAutomation, mcprAndGit, p4Cli, psbRuns, recentEvents,
      environment, pluginRuntime, sessionAndRepos, guestLocal, hostLogs },
  });
  const limit = 12_000;
  if (markdown.length <= limit) return markdown;
  const suffix = '\n\n（诊断内容已截断）';
  const closingFence = '\n~~~~';
  const fences = [...markdown.matchAll(/^~~~~(json)?$/gmu)];
  const clip = (end: number) => {
    let openFence = false;
    for (const fence of fences) {
      if (fence.index >= end) break;
      if (fence.index + fence[0].length > end) return { end: fence.index, openFence };
      openFence = fence[1] === 'json';
    }
    return { end, openFence };
  };
  const initial = clip(limit - suffix.length);
  const { end, openFence } = initial.openFence ? clip(limit - suffix.length - closingFence.length) : initial;
  const prefix = markdown.slice(0, (markdown.codePointAt(end - 1) ?? 0) > 0xffff ? end - 1 : end);
  return prefix + (openFence ? closingFence : '') + suffix;
}
