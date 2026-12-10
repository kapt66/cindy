export type MekaReviewDiagnosticSectionStatus = 'ok' | 'partial' | 'error' | 'timeout' | 'skipped' | 'unavailable';

export interface MekaReviewDiagnosticBottleneck {
  severity: 'critical' | 'warning' | 'info';
  code: string;
  title: string;
  evidence: string;
  suggestion: string;
}

export interface MekaReviewDiagnosticEventEntry {
  ts: string;
  source: 'ipc' | 'meka-p4' | 'shared-proxy' | 'plugin';
  action: string;
  durationMs?: number;
  ok: boolean;
  timedOut?: boolean;
  errorCode?: string | null;
  message?: string | null;
  sessionId?: string | null;
}

export interface MekaReviewDiagnosticSection<T = unknown> {
  status: MekaReviewDiagnosticSectionStatus;
  durationMs: number;
  error?: string | null;
  data: T | null;
}

export interface MekaReviewDiagnosticsRequest {
  sessionId?: string | null;
  deviceId?: string | null;
  runId?: string | null;
  jiraKey?: string | null;
  includeLogs?: boolean;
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
    guestLocal?: MekaReviewDiagnosticSection<Record<string, unknown>>;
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
  const markdown = renderMekaReviewDiagnosticsMarkdown(report);
  const encoder = new TextEncoder();
  const byteLimit = 48_000;
  // The agent tool embeds this text in a compact JSON response. Budget for both the metadata and JSON escaping.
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
