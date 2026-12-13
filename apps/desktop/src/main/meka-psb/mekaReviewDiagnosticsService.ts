import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  renderMekaReviewDiagnosticsMarkdown,
  type MekaReviewDiagnosticBottleneck,
  type MekaReviewDiagnosticEventEntry,
  type MekaReviewDiagnosticsReport,
  type MekaReviewDiagnosticsRequest,
  type MekaReviewDiagnosticSection,
  type MekaReviewConnectivityHealth,
  type MekaReviewScopeTranscript,
} from '../../shared/meka-review-diagnostics.js';
import type { MekaManagedAutomationHealth } from '../../shared/meka-managed-automation.js';
import { MAIN_LOG_RECORD_HEAD_RE } from '../../shared/mainLogRecordFormat.js';
import { readPluginRuntimeDiagnostics, type HostDiagnosticsCoreDeps } from '../diagnostics/hostDiagnosticsCore.js';
import { startsWithFormatSentinel, type RandomAccessFile } from '../log-upload/mainLogReader.js';
import { listMekaReviewEvents, MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH, redactMekaReviewDiagnosticText } from './mekaReviewEventRing.js';
import { redactMekaReviewScopePaths } from './mekaReviewScopeTranscriptStore.js';

type Snapshot = Record<string, unknown>;
type Sections = MekaReviewDiagnosticsReport['sections'];
type Scope = MekaReviewDiagnosticsReport['scope'];
type Collector<T = unknown> = (request: MekaReviewDiagnosticsRequest, signal: AbortSignal) => T | Promise<T>;

export interface MekaReviewDiagnosticsDeps {
  environment?: Collector;
  sessionAndRepos?: Collector;
  p4Cli?: Collector;
  recentEvents?: Collector;
  hostLogs?: Collector;
  pluginRuntime?: Collector;
  psbRuns?: Collector;
  guestLocal?: Collector;
  managedAutomation?: Collector<MekaManagedAutomationHealth>;
  mcprAndGit?: Collector<MekaReviewConnectivityHealth>;
  aiScopeAnalysis?: () => MekaReviewScopeTranscript[];
  hostDiagnostics?: HostDiagnosticsCoreDeps;
  homeDir?: string;
}

export interface MekaReviewDiagnosticsOptions { scope?: Scope; signal?: AbortSignal }

export const MEKA_REVIEW_DIAGNOSTICS_TIMEOUT_MS = 15_000;
const sectionTimeouts = {
  environment: 3000, sessionAndRepos: 8000, p4Cli: 3000, recentEvents: 1000,
  hostLogs: 2000, pluginRuntime: 1500, psbRuns: 3500, guestLocal: 2000, aiScopeAnalysis: 1000,
  managedAutomation: 2500, mcprAndGit: 3000,
} satisfies Record<keyof Sections, number>;

function object(value: unknown): Snapshot {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Snapshot : {};
}

function rows(value: unknown, limit: number): Snapshot[] {
  return Array.isArray(value) ? value.slice(0, limit).map(object) : [];
}

function failureText(value: unknown, homeDir?: string) {
  const text = value instanceof Error ? value.message : typeof value === 'string' ? value : '';
  return safeText(text, homeDir) || '诊断采集失败';
}

function safeText(value: unknown, homeDir?: string, limit = 320): string | undefined {
  if (typeof value !== 'string') return;
  const result = redactMekaReviewDiagnosticText(value, homeDir, limit);
  return result || undefined;
}

function fields(value: unknown, keys: readonly string[], homeDir?: string): Snapshot {
  const input = object(value);
  return Object.fromEntries(keys.flatMap(key => {
    const property = input[key];
    const safe = typeof property === 'string' ? safeText(property, homeDir) : property;
    return typeof safe === 'string' || typeof safe === 'boolean' || safe === null ||
      (typeof safe === 'number' && Number.isFinite(safe)) ? [[key, safe]] : [];
  }));
}

const sessionFields = ['eligible', 'canStartReview', 'active', 'shared', 'collabAccessMode', 'accessMode', 'authorized', 'sessionId', 'reviewScope'] as const;
const repoFields = ['targetType', 'repoKind', 'sourceKind', 'vcsState', 'changeCount', 'changedFileCount', 'fileCount', 'conflictCount',
  'lockedCount', 'lockCount', 'shelvedCount', 'numberedCount', 'defaultCount', 'unopenedCount', 'hasChanges', 'detachedHead', 'truncated'] as const;
const runFields = ['id', 'runId', 'jiraKey', 'pipelineStage', 'riskLevel', 'autoMerge', 'manualApprovalReason', 'paused', 'revision', 'status', 'updatedAt'] as const;
const logScopes = new Set(['brain', 'cindy-brain', 'device-link', 'device-link:ipc-diagnostics',
  'device-link:execution-diagnostics', 'meka-p4', 'meka-review-submit', 'meka-workspace', 'ghosts:meka-workspace', 'psb-remote', 'psb-tunnel']);
const HOST_LOG_LINES = 80;
const DEVICE_LINK_LOG_LINES = 15;
const HOST_LOG_TAIL_BYTES = 512 * 1024;
const MAX_HOST_LOG_FILE_BYTES = 256n * 1024n * 1024n;

const reviewLogTopic = /(?:^|[^a-z0-9])(?:meka|review|psb|p4)(?![a-z0-9])/iu;
const hostLogEvents = [
  /^(?:Meka PSB test host override enabled for local testing|Meka development Plugin (?:IPC|operation) failed)\b/iu,
  /^psb (?:workspace vcs (?:advisory received|notice failed validation|action succeeded but the workspace refresh failed)|tunnel dropped pre-ready frames beyond the buffer budget)\b/iu,
  /^(?:transport (?:first failure|summary(?: ok| overflow)?)|ghost harness spawn rejected|tunnel disconnected|stopAndWait timed out)\b/iu,
  /^(?:PSB (?:candidates resolve|request)|P4 scan|scan|review (?:request|submit)|collect_workspaces|p4_scan|psb_resolve|scan-repo)(?: timed out| failed| completed| started)?\b/iu,
];
const hostLogMetadata = [
  /\b(?:stage|pipelineStage)["']?\s*[:=]\s*["']?(?:collect_workspaces|p4_scan|p4_fast_scan|p4_deep_scan|psb_resolve|collecting|waiting_human_approval|scanning|resolving|submitting|reconcile)\b/giu,
  /\b(?:code|errorCode)["']?\s*[:=]\s*["']?(?:(?:MEKA_REVIEW|P4|DEVICE_LINK|PSB)_[A-Z0-9_]{1,64}|LINK_NOT_OPEN|ETIMEDOUT|ECONNREFUSED|OK)\b/gu,
  /\b(?:(?:status|statusCode|httpStatus)["']?\s*[:=]\s*["']?|HTTP(?:\/\d(?:\.\d)?)?\s+)[1-5]\d{2}\b/giu,
  /\b(?:(?:durationMs|elapsedMs|latencyMs)["']?\s*[:=]\s*\d{1,10}(?:\.\d{1,3})?|\d{1,10}(?:\.\d{1,3})?\s*ms)\b/giu,
];
const hostLogFieldPath = /\b(?:fieldPath|path)["']?\s*[:=]\s*\[([^\]]{1,96})\]/iu;
const fieldPathSegment = /^(?:\d{1,5}|input|body|data|candidates|localCandidates|linkedRemoteWorkspaces|projectKey|jiraKey|workspaceId|repoKey|targetKey|p4Client|p4DepotRoot|items|action|files|scope|mode|reviewers|selectedPaths)$/u;

function summarizeHostLog(message: string, homeDir?: string) {
  const clean = safeText(message, homeDir, 280) ?? '';
  const event = hostLogEvents.map(pattern => pattern.exec(clean)?.[0]).find(Boolean) ?? (/\b(?:timed out|timeout)\b/iu.test(clean) ? 'timeout'
    : /\b(?:unauthorized|unauthenticated)\b/iu.test(clean) ? 'auth-required'
      : /\b(?:failed|failure|error)\b/iu.test(clean) ? 'failed' : '');
  const metadata = new Set(hostLogMetadata.flatMap(pattern => clean.match(pattern) ?? [])
    .map(part => part.replace(/["']?\s*[:=]\s*["']?/u, '=')));
  const detail = (hostLogFieldPath.exec(clean)?.[1] ?? '').split(',').map(segment => segment.trim().replace(/^["']|["']$/gu, ''));
  return [event, ...metadata,
    detail.every(segment => fieldPathSegment.test(segment)) ? 'path=' + detail.join('.') : '',
  ].filter(Boolean).join(' ');
}

async function collectHostLogs(deps: HostDiagnosticsCoreDeps, signal: AbortSignal, homeDir?: string) {
  const logDir = deps.getLogDir();
  if (!logDir) return null;
  const files = await fsp.readdir(logDir, { withFileTypes: true });
  const name = files.filter(file => file.isFile() && /^main-\d{4}-\d{2}-\d{2}\.log$/u.test(file.name))
    .map(file => file.name).sort().at(-1);
  if (!name) return null;
  signal.throwIfAborted();
  const target = path.join(logDir, name);
  const entry = await fsp.lstat(target, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n) return null;
  const handle = await fsp.open(target, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== entry.dev || stat.ino !== entry.ino) return null;
    if (stat.size > MAX_HOST_LOG_FILE_BYTES) return { status: 'partial', data: { lines: [], truncated: true }, error: '宿主日志超出读取上限' };
    const fileSize = Number(stat.size);
    const file: RandomAccessFile = {
      size: async () => fileSize,
      read: async (offset, length) => {
        signal.throwIfAborted();
        const bytes = Buffer.alloc(length);
        const { bytesRead } = await handle.read(bytes, 0, length, offset);
        return bytes.subarray(0, bytesRead);
      },
    };
    if (!await startsWithFormatSentinel(file)) return null;
    const start = Math.max(0, fileSize - HOST_LOG_TAIL_BYTES);
    const tail = await file.read(start, fileSize - start);
    if (tail.length !== fileSize - start) return null;
    const firstLineEnd = start > 0 ? tail.indexOf(10) : -1;
    if (start > 0 && firstLineEnd < 0) return { lines: [], truncated: true };
    type LogLine = { order: number; text: string };
    const reviewLines: LogLine[] = [];
    const deviceLinkLines: LogLine[] = [];
    const records = tail.subarray(firstLineEnd + 1).toString('utf8').split('\n');
    let truncated = start > 0;
    let seekingRecordHead = start > 0;
    let current: { order: number; ts: string; level: string; scope: string; message: string } | undefined;
    const finishRecord = () => {
      if (!current) return;
      const { order, ts, level, scope, message } = current;
      const summary = summarizeHostLog(message, homeDir);
      const lines = scope.startsWith('device-link') ? deviceLinkLines : reviewLines;
      lines.push({ order, text: [ts, level.trim(), scope, summary].filter(Boolean).join(' ') });
      current = undefined;
    };
    for (const [index, record] of records.entries()) {
      const head = MAIN_LOG_RECORD_HEAD_RE.exec(record);
      if (!head) {
        if (seekingRecordHead) continue;
        if (record.startsWith(' ')) {
          if (current && current.message.length < 4096) current.message = (current.message + '\n' + record).slice(0, 4096);
          continue;
        }
        if (!record && index === records.length - 1) continue;
        truncated = true;
        break;
      }
      seekingRecordHead = false;
      finishRecord();
      const [, ts, level, scope] = head;
      if (!logScopes.has(scope) || (scope.startsWith('device-link') && level === 'DEBUG')) continue;
      const message = record.slice(head[0].length, head[0].length + 4096);
      if ((scope === 'brain' || scope === 'cindy-brain') &&
          level !== 'WARN ' && level !== 'ERROR' && level !== 'FATAL' && !reviewLogTopic.test(message)) continue;
      current = { order: index, ts, level, scope, message };
    }
    finishRecord();
    const auxiliary = deviceLinkLines.slice(-DEVICE_LINK_LOG_LINES);
    const core = reviewLines.slice(-(HOST_LOG_LINES - auxiliary.length));
    const lines = [...core, ...auxiliary].sort((a, b) => a.order - b.order).map(line => line.text);
    return { lines, truncated: truncated || lines.length < reviewLines.length + deviceLinkLines.length };
  } finally {
    await handle.close();
  }
}

function projectLogs(value: unknown, homeDir?: string) {
  const input = object(value);
  const lines = Array.isArray(input.lines) ? input.lines : [];
  const safe: string[] = [];
  let bytes = 0;
  for (const line of lines.slice(-HOST_LOG_LINES).reverse()) {
    const clean = safeText(line, homeDir, 768);
    if (!clean) continue;
    const size = Buffer.byteLength(clean) + 1;
    if (bytes + size > 16_000) break;
    safe.push(clean);
    bytes += size;
  }
  return { lines: safe.reverse(), truncated: input.truncated === true || safe.length < lines.length };
}

function blockedFilePath(value: unknown, homeDir?: string) {
  if (typeof value !== 'string' || value.length > 320 || /[:\\%\p{Cc}\p{Cf}]/u.test(value) ||
      value.split('/').some(part => !part.trim() || part.trim() === '.' || part.trim() === '..')) return;
  return safeText(value, homeDir, 192);
}

function projectSession(value: unknown, sessionId: string | null | undefined, guest: boolean, homeDir?: string) {
  const input = object(value);
  const session = Object.keys(object(input.session)).length ? object(input.session) : input;
  if (guest && (!sessionId || (session.sessionId != null && session.sessionId !== sessionId))) return {};
  const repos = rows(input.candidates ?? input.repos ?? input.repositories, 48).filter(repo =>
    !guest || repo.sessionId === sessionId ||
    (Array.isArray(repo.sourceSessionIds) && repo.sourceSessionIds.includes(sessionId)));
  let blockedSampleBudget = 10;
  return { ...fields(session, sessionFields, homeDir), ...fields(session, guest ? ['reasonCode'] : ['reasonCode', 'reason'], homeDir),
    ...(!guest && Array.isArray(input.warnings) && input.warnings.length
      ? { warnings: input.warnings.slice(0, 12).map(item => safeText(item, homeDir)).filter(Boolean) } : {}),
    ...(guest ? { sessionId } : {}), candidates: repos.map(repo => {
      const files = rows(repo.changedFiles, 400);
      const unresolved = files.filter(file => file.conflict === true || file.unresolved === true);
      const otherLocks = files.filter(file => file.otherLock === true ||
        (typeof file.lockedBy === 'string' && file.lockedBy.length > 0));
      const blockedFileSamples: Array<{ path: string; unresolved: boolean; otherLock: boolean }> = [];
      if (!guest) {
        const unresolvedSet = new Set(unresolved);
        const lockedSet = new Set(otherLocks);
        for (const file of files) {
          if (!blockedSampleBudget) break;
          if (!unresolvedSet.has(file) && !lockedSet.has(file)) continue;
          const filePath = blockedFilePath(file.path, homeDir);
          if (!filePath) continue;
          blockedFileSamples.push({ path: filePath, unresolved: unresolvedSet.has(file), otherLock: lockedSet.has(file) });
          blockedSampleBudget--;
        }
      }
      return {
        ...fields(repo, guest ? repoFields : ['displayName', ...repoFields], homeDir),
        ...fields(repo, guest ? ['errorCode'] : ['repoKey', 'branch', 'canonicalDir', 'scanError', 'errorCode'], homeDir),
        ...(guest && repo.scanError ? { scanError: '仓库扫描失败' } : {}),
        ...(Array.isArray(repo.changedFiles) ? { changedFileCount: repo.changedFiles.length,
          conflictCount: unresolved.length,
          lockedCount: otherLocks.length,
          shelvedCount: files.filter(file => file.shelved === true).length,
          numberedCount: files.filter(file => typeof file.changelist === 'number' || /^\d+$/u.test(String(file.changelist))).length,
          defaultCount: files.filter(file => file.changelist === 'default').length,
          unopenedCount: files.filter(file => file.changelist === null).length } : {}),
        ...(blockedFileSamples.length ? { blockedFileSamples } : {}),
        ...(repo.existingActiveRun ? { existingActiveRun: fields(repo.existingActiveRun, runFields, homeDir) } : {}),
        ...(!guest && Array.isArray(repo.scanWarnings) ? { scanWarnings: repo.scanWarnings.slice(0, 8).map(item => safeText(item, homeDir)).filter(Boolean) } : {}),
      };
    }) };
}

function projectRuns(value: unknown, sessionId: string | null | undefined, guest: boolean, homeDir?: string) {
  const input = object(value);
  return { ...fields(input, guest ? ['reachable', 'authenticated', 'errorCode', 'statusCode'] : ['reachable', 'authenticated', 'errorCode', 'statusCode', 'error'], homeDir),
    runs: rows(input.runs ?? input.items ?? value, 100).filter(run => !guest || !!sessionId &&
      (run.originSessionId ?? run.sessionId) === sessionId).slice(0, 3).map(run => ({
      ...fields(run, [...runFields, ...(guest ? [] : ['sessionId', 'originSessionId', 'pauseReason'])], homeDir),
      ...(run.pauseReason && (guest || typeof run.pauseReason !== 'string') ? { paused: true } : {}),
      ...(run.activeLease ? { activeLease: fields(run.activeLease, ['kind', 'status', 'expiresAt'], homeDir) } : {}),
      ...(run.cloudReviewRecovery ? { cloudReviewRecovery: fields(run.cloudReviewRecovery, ['status', 'updatedAt', 'attempts'], homeDir) } : {}),
      ...(!guest && Array.isArray(run.auditEvents) ? { auditEvents: rows(run.auditEvents, 10).map(event =>
        fields(event, ['ts', 'createdAt', 'type', 'action', 'status', 'pipelineStage', 'errorCode'], homeDir)) } : {}),
    })) };
}

function projectPlugin(value: unknown, guest: boolean, homeDir?: string) {
  const input = object(value);
  const snapshot = object(input.snapshot ?? input.pluginSnapshot ?? value);
  const polling = object(snapshot.polling);
  const plugins = rows(input.plugins ?? input.instances, 10);
  const installed = typeof input.installed === 'boolean' ? input.installed
    : Array.isArray(input.plugins ?? input.instances) ? plugins.length > 0 : undefined;
  return {
    ...fields(input, ['ready', 'installed', 'enabled', 'approved', 'brokerDestroyed', 'duplicateInstall', 'marketInstalled', 'devInstalled'], homeDir),
    ...(installed !== undefined ? { installed } : {}),
    plugins: plugins.map(plugin => ({
      ...fields(plugin, ['id', 'instanceId', 'version', 'enabled', 'approved', 'hasNode', 'approvalState', 'pageState', 'source'], homeDir),
      runtime: fields(plugin.runtime, ['harnessProcessCount', 'harnessSpawnBlocked', 'stopped', 'liveProcessCount'], homeDir),
    })),
    ...(!guest ? { snapshot: {
      ...fields(snapshot, ['collectedAt', 'pluginVersion', 'endpoint', 'ownedRunsCount', 'ready', 'polling', 'pollInFlight', 'lastPollAt', 'lastPollStartedAt', 'lastPollFinishedAt', 'lastPollOkAt',
        'consecutiveFailures', 'lastError', 'heartbeatAt'], homeDir),
      ...fields(polling, ['active', 'lastTickAt', 'consecutiveFailures', 'lastError'], homeDir),
      events: rows(snapshot.events ?? snapshot.recentEvents, 60).map(event => fields(event,
        ['ts', 'source', 'kind', 'action', 'ok', 'durationMs', 'timedOut', 'errorCode', 'message', 'runId', 'jiraKey', 'stage'], homeDir)),
      ownedRuns: rows(snapshot.ownedRuns ?? snapshot.activeRuns ?? snapshot.runs, 10).map(run => fields(run,
        [...runFields, 'repoKey', 'pauseReason', 'journalStep', 'localJournalStage', 'activeLeaseOwner'], homeDir)),
    } } : {}),
  };
}

function projectEnvironment(value: unknown, guest: boolean, homeDir?: string) {
  const input = object(value);
  const psb = object(input.psb ?? input.psbHealth ?? input.health);
  return {
    ...fields(input, ['appVersion', 'version', 'platform', 'os', 'runtime', 'collabAccessMode', 'accessMode', 'authorized', 'loggedIn', 'signedIn', 'oidcReady', 'psbReachable', 'psbStatus'], homeDir),
    psb: fields(psb, [...(guest ? [] : ['host']), 'env', 'environment', 'ok', 'reachable', 'authenticated', 'status', 'statusCode', 'version', 'latencyMs', 'errorCode'], homeDir),
    ...(!guest ? fields(input, ['email', 'accountEmail', 'psbHost', 'psbEnvironment'], homeDir) : {}),
  };
}

function projectEvents(value: unknown, sessionId: string | null | undefined, guest: boolean, homeDir?: string): NonNullable<Sections['recentEvents']['data']> {
  if (guest && !sessionId) return [];
  return rows(value, 100).flatMap(event => {
    if (guest && event.sessionId !== sessionId) return [];
    const { ts, source, action, ok, durationMs, timedOut, errorCode } = event;
    if ((source !== 'ipc' && source !== 'meka-p4' && source !== 'shared-proxy' && source !== 'plugin') ||
      typeof ts !== 'string' || typeof action !== 'string' || !/^[a-z0-9_./:-]{1,128}$/iu.test(action) || typeof ok !== 'boolean') return [];
    const timestamp = Date.parse(ts);
    if (!Number.isFinite(timestamp)) return [];
    const item: MekaReviewDiagnosticEventEntry = { ts: new Date(timestamp).toISOString(), source, action, ok };
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) item.durationMs = durationMs;
    if (typeof timedOut === 'boolean') item.timedOut = timedOut;
    if (typeof errorCode === 'string' && /^[a-z0-9_.:-]{1,96}$/iu.test(errorCode)) item.errorCode = errorCode;
    if (typeof event.sessionId === 'string' && /^[a-z0-9_.:-]{1,128}$/iu.test(event.sessionId)) item.sessionId = event.sessionId;
    if (!guest) item.message = safeText(event.message, homeDir,
      source === 'ipc' && action === 'analyze-scope-trace' ? MEKA_REVIEW_SCOPE_TRACE_MAX_LENGTH : undefined);
    return [item];
  });
}

export function inferBottlenecks(input: Sections | Pick<MekaReviewDiagnosticsReport, 'sections' | 'scope'>): MekaReviewDiagnosticBottleneck[] {
  const sections = 'sections' in input ? input.sections : input;
  const guest = 'scope' in input && input.scope === 'shared_guest';
  const findings: MekaReviewDiagnosticBottleneck[] = [];
  const add = (severity: MekaReviewDiagnosticBottleneck['severity'], code: string, title: string, evidence: string, suggestion: string,
    recoveryAction?: NonNullable<MekaReviewDiagnosticBottleneck['recoveryAction']>) => {
    findings.push({ severity, code, title, evidence, suggestion, ...(!guest && recoveryAction && { recoveryAction }) });
  };
  const env = object(sections.environment.data);
  const health = object(env.psb);
  const session = object(sections.sessionAndRepos.data);
  const runs = object(sections.psbRuns.data);
  const p4 = object(sections.p4Cli.data);
  const plugin = object(sections.pluginRuntime.data);
  const candidates = rows(session.candidates, 48);
  const instances = rows(plugin.plugins, 10);
  const activeRuns = rows(runs.runs, 3);
  const psbAuthFailed = env.loggedIn === false || env.signedIn === false || env.oidcReady === false || health.authenticated === false ||
    runs.authenticated === false || [health.statusCode, health.status, env.psbStatus, runs.statusCode].includes(401);
  if (psbAuthFailed) add('critical', 'PSB_AUTH_REQUIRED', 'PSB 登录或授权未就绪', '登录状态或 PSB 响应显示当前授权不可用。', '重新登录 Cindy 并检查企业连接授权后重试。',
    { kind: 'relogin', label: '重新登录' });
  else if (env.psbReachable === false || health.reachable === false || health.ok === false || runs.reachable === false ||
    ['error', 'timeout'].includes(sections.environment.status)) {
    add('critical', 'PSB_UNREACHABLE', 'PSB 连接异常', '健康探测失败或超时。', '确认网络与当前 PSB 端点可用后重试。',
      { kind: 'retry_diagnostics', label: '重新诊断' });
  }
  const mode = env.collabAccessMode ?? env.accessMode ?? session.collabAccessMode ?? session.accessMode;
  if ((guest || session.shared === true) && ((typeof mode === 'string' && mode !== 'free') || env.authorized === false || session.authorized === false)) {
    add('critical', 'SHARED_REVIEW_NOT_FREE', '共享会话缺少提审权限', '会话权限检查未通过或当前为只读共享。', '请房主确认访客权限并将该会话切换到自由模式。');
  } else if (session.eligible === false || session.canStartReview === false) {
    add('critical', 'SESSION_NOT_ELIGIBLE', '当前会话无法提审', '会话资格检查未通过。', '检查会话状态、项目绑定及工作区归属。');
  }
  if (plugin.duplicateInstall === true || (plugin.devInstalled === true && plugin.marketInstalled === true) ||
    (instances.some(row => String(row.instanceId ?? row.id).startsWith('meka-dev-') || row.source === 'dev') &&
      instances.some(row => (row.instanceId ?? row.id) === 'meka-workspace' || row.source === 'market'))) {
    add('warning', 'PLUGIN_DUPLICATE_INSTALL', '开发版和市场版同时安装', '宿主发现两个来源的 Meka 工作区插件。', '确认当前任务使用的插件实例并检查启用状态。',
      { kind: 'open_plugin_settings', label: '打开插件设置' });
  } else if (plugin.ready === false || plugin.enabled === false || plugin.approved === false || plugin.installed === false ||
    plugin.brokerDestroyed === true || (instances.length > 0 && instances.every(row => row.enabled === false ||
      (typeof row.approvalState === 'string' && row.approvalState !== 'approved'))) || ['timeout', 'error'].includes(sections.pluginRuntime.status)) {
    add('warning', 'PLUGIN_NOT_READY', 'Meka 工作区插件未就绪', '插件启用、批准或运行态探测未通过。', '检查插件是否已启用和批准，并刷新工作区。',
      { kind: 'open_plugin_settings', label: '打开插件设置' });
  }
  const automation = sections.managedAutomation?.data;
  if (automation && automation.status !== 'healthy') {
    const repair = { kind: 'ensure_managed_automation', label: '一键修复' } as const;
    const model = { kind: 'open_model_settings', label: '打开模型设置' } as const;
    const history = { kind: 'open_automation_runs', label: '查看运行记录' } as const;
    const automationFindings: Array<[string, string, string, NonNullable<MekaReviewDiagnosticBottleneck['recoveryAction']>]> = [];
    if (automation.status === 'missing') automationFindings.push(['AUTOMATION_MISSING', '自动本地初检尚未创建', '当前账号未绑定初检自动化。', repair]);
    if (automation.status === 'disabled') automationFindings.push(['AUTOMATION_DISABLED', '自动本地初检已停用', '对应自动化当前未启用。', repair]);
    const issues = {
      MODEL_UNAVAILABLE: ['自动初检模型不可用', '当前绑定的模型未通过运行校验。', model],
      TRIGGER_MISMATCH: ['自动初检触发器不匹配', '触发器未绑定当前插件实例声明的事件。', repair],
      PRESET_OUTDATED: ['自动初检预设需更新', '自动化配置与当前宿主预设不同。', repair],
      EVENT_SOURCE_ERROR: ['自动初检事件监听异常', '插件未就绪或事件订阅未生效。', repair],
      RECENT_RUN_FAILURES: ['自动本地初检连续失败', '最近运行记录中存在连续失败。', history],
    } as const;
    for (const issue of automation.issues) {
      const [title, evidence, action] = issues[issue];
      automationFindings.push([issue, title, evidence, action]);
    }
    for (const [code, title, evidence, action] of automationFindings) add('warning', code, title, evidence, action.label + '后复检。', action);
  }
  const connectivity = sections.mcprAndGit?.data;
  if (connectivity?.mcpr === 'unavailable') add('warning', 'MCPR_OFFLINE', 'MCPR 连接异常', 'MCPR 宿主能力探测未通过。', '检查连接后重新诊断。',
    { kind: 'retry_diagnostics', label: '重新诊断' });
  if (connectivity?.mcpr === 'expired') add('warning', 'MCPR_AUTH_REQUIRED', 'MCPR 授权已过期', 'MCPR 拒绝了当前凭证。', '重新登录后复检。',
    { kind: 'relogin', label: '重新登录' });
  if (connectivity?.gitlab === 'auth_required') add('warning', 'GITLAB_AUTH_REQUIRED', 'GitLab 需要授权', '已配置的 GitLab 凭证未通过校验。', '更新 GitLab 插件授权后复检。',
    { kind: 'open_plugin_settings', label: '打开插件设置' });
  const needsP4 = candidates.some(repo => repo.repoKind === 'p4' || repo.targetType === 'local_p4');
  const canUseLocalP4 = session.reviewScope !== 'remote_workspace' && session.reviewScope !== 'remote_project';
  if (canUseLocalP4 && (p4.found === false || p4.installed === false || p4.errorCode === 'P4_CLI_NOT_FOUND')) {
    add(needsP4 ? 'critical' : 'warning', 'P4_CLI_NOT_FOUND', '未找到 Perforce CLI', 'P4 CLI 探测未找到可用的安装。', '检查受信任的 P4 安装路径与启动环境。');
  } else if (canUseLocalP4 && (p4.configValid === false || p4.configured === false || p4.ok === false ||
    ['P4_CLIENT_UNCONFIGURED', 'P4_NOT_IN_CLIENT_VIEW', 'P4_AUTH_REQUIRED', 'P4_CONNECT_FAILED', 'P4_TIMEOUT'].includes(String(p4.errorCode)) ||
    ['error', 'timeout'].includes(sections.p4Cli.status))) {
    add(needsP4 ? 'critical' : 'warning', 'P4_CONFIGURATION_INVALID', 'Perforce 配置或连接异常', 'P4 健康探测未通过。', '检查工作区的客户端绑定、服务器地址和登录状态。');
  }
  const failed = candidates.filter(repo => repo.scanError || repo.vcsState === 'error' || repo.vcsState === 'offline').length;
  if (failed || (session.eligible === true && ['error', 'partial'].includes(sections.sessionAndRepos.status))) {
    add('critical', 'REPO_SCAN_FAILED', '仓库扫描失败', failed ? String(failed) + ' 个候选仓库报告错误或离线。' : '候选仓库快照未能完整采集。',
      '检查对应工作区是否在线、映射是否正确，并刷新候选仓库。');
  }
  const scanning = candidates.filter(repo => repo.vcsState === 'scanning').length;
  if (scanning) add('warning', 'REPO_SCANNING', '候选仓库仍在扫描', String(scanning) + ' 个候选仓库处于扫描中。', '刷新扫描状态，确认工作区和版本控制服务有响应。');
  const blocked = candidates.filter(repo => Number(repo.conflictCount ?? 0) > 0 || Number(repo.lockedCount ?? repo.lockCount ?? 0) > 0).length;
  if (blocked) add('warning', 'REPO_FILES_BLOCKED', '候选仓库存在待 Resolve 或被他人锁定的文件',
    String(blocked) + ' 个候选仓库含受影响的文件。只有选中这些文件才会影响本次提审。',
    '如需提审这些文件，请先完成 Resolve 或联系锁持有人，再重新扫描。');
  const ipcTimeouts = sections.recentEvents.data?.filter(event => event.timedOut || /TIMED?_?OUT|TIMEOUT/iu.test(event.errorCode ?? '')).length ?? 0;
  if (ipcTimeouts) add('warning', 'IPC_TIMEOUT', '近期提审调用超时', String(ipcTimeouts) + ' 条调用事件报告超时。', '检查主进程、共享连接与仓库扫描状态后重试。');
  if (activeRuns.some(run => run.paused === true || run.pauseReason || run.status === 'paused' || /^paused(?:_|$)/u.test(String(run.pipelineStage)))) {
    add('warning', 'RUN_PAUSED', '提审单已暂停', 'PSB 返回当前提审单处于暂停状态。', '查看提审单的暂停原因，处理后恢复流程。');
  }
  if (activeRuns.some(run => run.riskLevel === 'low' && (run.autoMerge === false || run.manualApprovalReason === 'auto_merge_disabled') &&
    run.pipelineStage === 'waiting_human_approval')) {
    add('info', 'RUN_AWAITING_MANUAL_REVIEW', '低风险提审单等待人工终审', '该单未启用自动合并。', '由有权限的评审人在提审单完成终审。');
  }
  if (!findings.length) {
    const incomplete = Object.values(sections).some(section => section && ['error', 'timeout', 'partial', 'unavailable'].includes(section.status));
    add('info', incomplete ? 'DIAGNOSTICS_PARTIAL' : 'NO_KNOWN_BOTTLENECK', '暂未定位到明确卡点',
      incomplete ? '部分诊断信息不可用。' : '可用的诊断项中未发现已知异常。', '如问题仍可复现，可在相关操作后重新采集。');
  }
  const rank = { critical: 0, warning: 1, info: 2 };
  return findings.sort((a, b) => rank[a.severity] - rank[b.severity]).slice(0, 5);
}

function collectSection<T>(name: keyof Sections, collector: Collector | undefined, project: (value: unknown) => T,
  request: MekaReviewDiagnosticsRequest, signal: AbortSignal, guest: boolean, homeDir?: string): Promise<MekaReviewDiagnosticSection<T>> {
  if (!collector) return Promise.resolve({ status: 'unavailable', durationMs: 0, data: null });
  const started = Date.now();
  const controller = new AbortController();
  const localSignal = AbortSignal.any([signal, controller.signal]);
  return new Promise(resolve => {
    const finish = (section: Omit<MekaReviewDiagnosticSection<T>, 'durationMs'>) => {
      clearTimeout(timer);
      localSignal.removeEventListener('abort', onAbort);
      resolve({ ...section, durationMs: Math.max(0, Date.now() - started) });
    };
    const onAbort = () => finish({ status: 'timeout', data: null, error: '诊断采集超时或已取消' });
    const timer = setTimeout(() => controller.abort(), sectionTimeouts[name]);
    localSignal.addEventListener('abort', onAbort, { once: true });
    if (localSignal.aborted) { onAbort(); return; }
    void Promise.resolve().then(() => collector(request, localSignal)).then(value => {
      if (localSignal.aborted) return;
      const envelope = object(value);
      const status = envelope.status;
      if (Object.hasOwn(envelope, 'data') && ['ok', 'partial', 'error', 'timeout', 'skipped', 'unavailable'].includes(String(status))) {
        const error = envelope.error == null ? undefined : guest ? '诊断采集未完成' : failureText(envelope.error, homeDir);
        finish({ status: status as MekaReviewDiagnosticSection<T>['status'], data: envelope.data == null ? null : project(envelope.data), ...(error ? { error } : {}) });
      } else finish(value == null ? { status: 'unavailable', data: null } : { status: 'ok', data: project(value) });
    }).catch(error => {
      if (!localSignal.aborted) finish({ status: 'error', data: null, error: guest ? '诊断采集失败' : failureText(error, homeDir) });
    });
  });
}

export async function collectMekaReviewDiagnostics(request: MekaReviewDiagnosticsRequest, deps: MekaReviewDiagnosticsDeps,
  { scope = 'local', signal }: MekaReviewDiagnosticsOptions = {}): Promise<MekaReviewDiagnosticsReport> {
  const started = Date.now();
  const overallTimeout = AbortSignal.timeout(MEKA_REVIEW_DIAGNOSTICS_TIMEOUT_MS);
  const overallSignal = signal ? AbortSignal.any([overallTimeout, signal]) : overallTimeout;
  const guest = scope === 'shared_guest';
  const homeDir = deps.homeDir ?? deps.hostDiagnostics?.homeDir;
  const host = deps.hostDiagnostics;
  const collect = <T>(name: keyof Sections, collector: Collector | undefined, project: (value: unknown) => T) =>
    collectSection(name, collector, project, request, overallSignal, guest, homeDir);
  const skipped = { status: 'skipped' as const, durationMs: 0, data: null };
  const sessionSnapshot = collect('sessionAndRepos', deps.sessionAndRepos, value => projectSession(value, request.sessionId, guest, homeDir));
  const recentEventSnapshot = () => collect('recentEvents', deps.recentEvents ?? (() => listMekaReviewEvents({ sessionId: request.sessionId })),
    value => projectEvents(value, request.sessionId, guest, homeDir));
  const projectAnalysis = (value: unknown): MekaReviewScopeTranscript[] => {
    const transcripts = (value as MekaReviewScopeTranscript[]).filter(row => !request.sessionId || row.sessionId === request.sessionId);
    if (!guest) return transcripts;
    return JSON.parse(JSON.stringify(transcripts, (_, field: unknown) =>
      typeof field === 'string' ? redactMekaReviewScopePaths(field, homeDir) : field)) as MekaReviewScopeTranscript[];
  };
  const [environment, sessionAndRepos, p4Cli, recentEvents, hostLogs, pluginRuntime, psbRuns, guestLocal, aiScopeAnalysis, managedAutomation, mcprAndGit] = await Promise.allSettled([
    collect('environment', deps.environment, value => projectEnvironment(value, guest, homeDir)),
    sessionSnapshot,
    collect('p4Cli', deps.p4Cli, value => fields(value, [
      'found', 'installed', 'configured', 'configValid', 'ok', 'errorCode',
      ...(!guest ? ['executable', 'executablePath', 'source', 'version', 'P4PORT', 'P4CLIENT', 'P4USER', 'P4IGNORE', 'ignoreSource', 'error'] : []),
    ], homeDir)),
    deps.recentEvents ? recentEventSnapshot() : sessionSnapshot.then(recentEventSnapshot, recentEventSnapshot),
    guest || !request.includeLogs ? Promise.resolve(skipped) : collect('hostLogs', deps.hostLogs ?? (host &&
      ((_, sectionSignal) => collectHostLogs(host, sectionSignal, homeDir))),
      value => projectLogs(value, homeDir)),
    collect('pluginRuntime', deps.pluginRuntime ?? (host && (() => readPluginRuntimeDiagnostics(host, 'meka-workspace'))),
      value => projectPlugin(value, guest, homeDir)),
    collect('psbRuns', deps.psbRuns, value => projectRuns(value, request.sessionId, guest, homeDir)),
    guest && deps.guestLocal ? collect('guestLocal', deps.guestLocal, value => fields(value, ['appVersion', 'platform', 'connected', 'deviceLinkConnected', 'errorCode'], homeDir)) : Promise.resolve(skipped),
    collect('aiScopeAnalysis', deps.aiScopeAnalysis && (!guest || request.sessionId) ? deps.aiScopeAnalysis : undefined, projectAnalysis),
    guest ? Promise.resolve(skipped) : collect('managedAutomation', deps.managedAutomation, value => {
      const snapshot = value as MekaManagedAutomationHealth;
      return { ...snapshot, name: safeText(snapshot.name, homeDir) ?? '',
        model: snapshot.model && { ...snapshot.model, warning: safeText(snapshot.model.warning, homeDir) },
        recentRuns: snapshot.recentRuns.slice(0, 3).map(run => ({ ...run, errorMsg: safeText(run.errorMsg, homeDir) })) };
    }),
    guest ? Promise.resolve(skipped) : collect('mcprAndGit', deps.mcprAndGit, value => {
      const { mcpr, gitlab } = value as MekaReviewConnectivityHealth;
      return { mcpr, gitlab };
    }),
  ] as const);
  const settled = <T>(result: PromiseSettledResult<MekaReviewDiagnosticSection<T>>): MekaReviewDiagnosticSection<T> => result.status === 'fulfilled'
    ? result.value : { status: 'error', durationMs: 0, data: null, error: '诊断采集失败' };
  const sections: Sections = { environment: settled(environment), sessionAndRepos: settled(sessionAndRepos), p4Cli: settled(p4Cli),
    recentEvents: settled(recentEvents), hostLogs: settled(hostLogs), pluginRuntime: settled(pluginRuntime), psbRuns: settled(psbRuns),
    ...(deps.aiScopeAnalysis && (!guest || request.sessionId) ? { aiScopeAnalysis: settled(aiScopeAnalysis) } : {}),
    ...(!guest && deps.managedAutomation ? { managedAutomation: settled(managedAutomation) } : {}),
    ...(!guest && deps.mcprAndGit ? { mcprAndGit: settled(mcprAndGit) } : {}),
    ...(guest && deps.guestLocal ? { guestLocal: settled(guestLocal) } : {}) };
  const report: MekaReviewDiagnosticsReport = { schemaVersion: 1, generatedAt: new Date().toISOString(), scope,
    totalDurationMs: Math.max(0, Date.now() - started), timedOut: overallTimeout.aborted || Object.values(sections).some(section => section?.status === 'timeout'),
    bottlenecks: inferBottlenecks({ sections, scope }), sections, markdown: '' };
  return { ...report, markdown: renderMekaReviewDiagnosticsMarkdown(report) };
}

export function createMekaReviewDiagnosticsService(deps: MekaReviewDiagnosticsDeps) {
  return { collect: (request: MekaReviewDiagnosticsRequest = {}, options?: MekaReviewDiagnosticsOptions) => collectMekaReviewDiagnostics(request, deps, options) };
}
