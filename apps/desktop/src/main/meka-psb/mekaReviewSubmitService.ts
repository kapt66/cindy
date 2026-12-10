import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import {
  formatMekaReviewTitle, resolveMekaReviewRepoKind,
  type MekaReviewCandidateRepo, type MekaReviewCandidatesResponse, type MekaReviewFileDiffRequest, type MekaReviewFileDiffResponse,
  type MekaReviewScopeAnalyzeRequest, type MekaReviewScopeAnalyzeResult, type MekaReviewSubmitBridge,
} from '../../shared/meka-review-submit.js';
import type { MekaP4CandidateChanges, MekaP4CandidateWorkspaces } from '../cindy-brain/mekaP4Slot.js';
import type { MekaReviewAction } from '../mcp-apps/sharedMekaReview.js';
import type { P4ScanOptions } from '../meka-p4-host/p4AtomicRunner.js';
import { recordMekaReviewEvent } from './mekaReviewEventRing.js';
import { analyzeMekaReviewScope, type MekaReviewScopeAnalyzerDeps } from './mekaReviewScopeAnalyzer.js';

type RepoIdentity = Pick<MekaReviewCandidateRepo, 'targetType' | 'repoKey' | 'targetKey'>;
type ReviewOperations = Omit<MekaReviewSubmitBridge, 'onOpenRequested' | 'analyzeScope'> & {
  analyzeScope(input: Omit<MekaReviewScopeAnalyzeRequest, 'candidates'> & { candidates: RepoIdentity[] }): Promise<MekaReviewScopeAnalyzeResult>;
  listCandidatesForDiagnostics(input: CandidateRequest, signal: AbortSignal): Promise<MekaReviewCandidatesResponse>;
};
type RequestContext = { signal: AbortSignal; beforeDispatch(): void };
type CandidateScanRow = MekaP4CandidateChanges['results'][number] & {
  vcsState?: 'ready' | 'scanning'; errorCode?: string;
};
type CandidateScan = Omit<MekaP4CandidateChanges, 'results'> & { results: CandidateScanRow[] };
type CandidateRequest = Parameters<MekaReviewSubmitBridge['listCandidates']>[0];
type CandidateStage = 'collect_workspaces' | 'p4_scan' | 'psb_resolve';
type StageResult = { message: string; errorCode?: string };
const stageLabels = { collect_workspaces: '工作区发现', p4_scan: '本地 P4 扫描', psb_resolve: 'PSB 仓库查询' };

function candidateFailure(stage: CandidateStage, error: unknown) {
  const code = isIpcError(error) ? error.code : 'MEKA_REVIEW_INTERNAL';
  const reason = code === 'MEKA_REVIEW_TIMEOUT' ? '超时，请重试。'
    : code === 'MEKA_REVIEW_AUTH_REQUIRED' ? '需要登录并授权。' : '失败，请重试。';
  return { code, message: '[' + stage + '] ' + stageLabels[stage] + reason };
}

async function candidateStage<T>(stage: CandidateStage, sessionId: string, parent: RequestContext, limit: number,
  work: (ctx: RequestContext) => Promise<T>, summarize: (value: T) => StageResult): Promise<T> {
  const started = performance.now();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent.signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(createIpcError('MEKA_REVIEW_TIMEOUT', '仓库查询超时，请重试。')), limit);
  const ctx = { signal, beforeDispatch() { signal.throwIfAborted(); parent.beforeDispatch(); } };
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const record = (ok: boolean, message: string, errorCode?: string) => recordMekaReviewEvent({
    ts: new Date().toISOString(), source: 'ipc', action: stage, sessionId, ok,
    durationMs: Math.round(performance.now() - started), message, errorCode, timedOut: errorCode === 'MEKA_REVIEW_TIMEOUT' || errorCode === 'P4_TIMEOUT',
  });
  try {
    const value = await Promise.race([interrupted, Promise.resolve().then(() => { ctx.beforeDispatch(); return work(ctx); })]);
    ctx.beforeDispatch();
    const status = summarize(value);
    record(!status.errorCode, status.message, status.errorCode);
    return value;
  } catch (error) {
    const failure = candidateFailure(stage, error);
    record(false, failure.message, failure.code);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export interface MekaReviewSubmitServiceDeps {
  scopeKey(): string | null;
  request(route: string, context: RequestContext, body?: unknown): Promise<unknown>;
  readOrigin(sessionId: string, context: RequestContext): Promise<{ projectKey?: string | null }>;
  checkAvailability?(sessionId: string, context: RequestContext): Promise<boolean>;
  collectCandidateWorkspaces(sessionId: string, context: RequestContext): Promise<MekaP4CandidateWorkspaces | null>;
  scanCandidateChanges(sessionId: string, directories: string[], context: RequestContext, options: P4ScanOptions): Promise<CandidateScan | null>;
  readCandidateDiff(originSessionId: string, candidate: MekaReviewCandidateRepo, filePath: string,
    context: RequestContext): Promise<MekaReviewFileDiffResponse>;
  scopeAnalyzerDeps(sessionId: string, context: RequestContext): Omit<MekaReviewScopeAnalyzerDeps, 'readCandidateFileDiff'>;
  notifySubmitted(context: RequestContext): void;
}

const jiraSearchSchema = z.object({
  projectKey: z.string(), source: z.enum(['live', 'cache']),
  items: z.array(z.object({
    key: z.string(), summary: z.string(), status: z.string(), statusCategory: z.string().nullish(),
    issueType: z.string().nullish(), assignee: z.string().nullish(), url: z.string().nullish(),
    tracked: z.boolean().optional(), stale: z.boolean().optional(), description: z.string().nullish(),
  })),
});
const peopleSchema = z.object({ items: z.array(z.object({
  id: z.union([z.string(), z.number()]).transform(String), name: z.string(), email: z.string(),
  assignee: z.string().nullish(), disciplines: z.array(z.string()).nullish().transform(value => value ?? undefined),
})) });
const candidateSchema = z.object({
  targetType: z.enum(['local_p4', 'psb_remote_git']), repoKey: z.string(), targetKey: z.string(), displayName: z.string(),
  depotRoot: z.string().nullish(), p4Client: z.string().nullish(), workspaceId: z.string().nullish(),
  repositoryId: z.string().nullish(), remoteProjectId: z.string().nullish(), rootCheckout: z.boolean().optional(),
  sourceKind: z.enum(['main_session', 'orca_worker', 'account_remote_workspace', 'account_remote_project']),
  sessionId: z.string(), sourceSessionIds: z.array(z.string()),
  vcsState: z.enum(['ready', 'stale', 'never_checked', 'scanning', 'local_pending']).optional(),
  scanError: z.string().nullish(),
  branch: z.string().nullish(), detachedHead: z.boolean().optional(), headSha: z.string().nullish(),
  targetBranch: z.string().nullish(), truncated: z.boolean().optional(), scanWarnings: z.array(z.string()).optional(),
  hasChanges: z.boolean().optional(),
  changedFiles: z.array(z.object({ path: z.string(), action: z.enum(['add', 'edit', 'delete']), binary: z.boolean().optional(),
    changelist: z.union([z.literal('default'), z.string().regex(/^[1-9]\d*$/u), z.number().int().positive().transform(String)]).nullish(),
    shelved: z.boolean().optional(), conflict: z.boolean().optional(), lockedBy: z.string().nullish(), movedFile: z.string().nullish(),
  })).default([]),
  existingActiveRun: z.object({ runId: z.string(), pipelineStage: z.string(), revision: z.number().int(), autoMerge: z.boolean().optional() }).nullish(),
});
const candidatesSchema = z.object({
  batchId: z.string().min(1).nullable(), projectKey: z.string(), jiraKey: z.string().nullish(),
  candidates: z.array(z.unknown()), warnings: z.array(z.string()).optional(), remoteScanPending: z.boolean().optional(),
});
const batchSchema = z.object({
  batchId: z.string(), submitTitle: z.string().optional(),
  runs: z.array(z.object({
    run: z.object({ id: z.string(), repoKey: z.string(), targetKey: z.string(), pipelineStage: z.string() }), attached: z.boolean(),
  })),
});

const jiraKeyPattern = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u;
const maxDiffBytes = 128 * 1024;
const aborted = (): MekaReviewScopeAnalyzeResult => ({ ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] });
const repoIdentity = (row: RepoIdentity) =>
  JSON.stringify([row.targetType, row.repoKey, row.targetKey]);
const wireDirectory = (value: string) => /^(?:[A-Za-z]:|\\\\)/u.test(value) ? value.replaceAll('\\', '/') : value;
const directoryKey = (value: string) => process.platform === 'win32' ? wireDirectory(value).toLowerCase() : value;

const reviewTimeouts = {
  'list-candidates': 20_000,
  'list-reviewers': 12_000,
  'search-jira': 12_000,
  'read-file-diff': 12_000,
  'analyze-scope': 55_000,
  'submit-batch': 55_000,
  availability: 12_000,
  cancel: 12_000,
} satisfies Record<MekaReviewAction, number>;

export async function runMekaReviewRequest<T>(action: MekaReviewAction, controller: AbortController, signal: AbortSignal,
  operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const timeout = setTimeout(() => controller.abort(createIpcError('MEKA_REVIEW_TIMEOUT', '提审请求超时，请重试。')), reviewTimeouts[action]);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    // Race the signal even when a dependency cannot cancel its own work.
    return await Promise.race([aborted, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    })]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }
}

function boundedDiff(result: MekaReviewFileDiffResponse): MekaReviewFileDiffResponse {
  if (result.binary || /\0|^(?:Binary files .* differ|GIT binary patch)$/mu.test(result.diff)) {
    return { diff: '', binary: true };
  }
  const bytes = Buffer.from(result.diff, 'utf8');
  if (bytes.length <= maxDiffBytes) return result;
  return { diff: new TextDecoder().decode(bytes.subarray(0, maxDiffBytes), { stream: true }), truncated: true };
}

export function createMekaReviewSubmitService(deps: MekaReviewSubmitServiceDeps, options?: { shared?: boolean }): ReviewOperations & { dispose(): void } {
  const requests = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const discovered = new Map<string, { scope: string; candidates: MekaReviewCandidateRepo[] }>();
  const visibleTarget = (row: RepoIdentity) => options?.shared && row.targetType === 'local_p4'
    ? 'p4:' + createHash('sha256').update(repoIdentity({ ...row, targetKey: directoryKey(row.targetKey) })).digest('hex') : row.targetKey;
  const selectionIdentity = (row: RepoIdentity) => repoIdentity({ ...row, targetKey: visibleTarget(row) });
  function visibleCandidate(candidate: MekaReviewCandidateRepo): MekaReviewCandidateRepo {
    if (!options?.shared) return candidate;
    const { canonicalDir: _directory, depotRoot: _depot, p4Client: _client, ...visible } = candidate;
    return { ...visible, targetKey: visibleTarget(candidate) };
  }

  function context(controller?: AbortController) {
    const scope = deps.scopeKey();
    if (!scope) throw createIpcError('MEKA_REVIEW_AUTH_REQUIRED', '请先登录并授权 Meka 提审。');
    const signal = controller ? AbortSignal.any([controller.signal, lifecycle.signal]) : lifecycle.signal;
    return { scope, signal, beforeDispatch() {
      signal.throwIfAborted();
      if (deps.scopeKey() !== scope) throw new DOMException('Review account changed', 'AbortError');
    } };
  }

  async function withRequest<T>(action: MekaReviewAction, id: string | undefined, operation: (ctx: ReturnType<typeof context>) => Promise<T>) {
    const controller = new AbortController();
    if (id) {
      requests.get(id)?.abort();
      requests.set(id, controller);
    }
    try {
      const ctx = context(controller);
      return await runMekaReviewRequest(action, controller, ctx.signal, () => operation(ctx));
    } finally { if (id && requests.get(id) === controller) requests.delete(id); }
  }

  async function resolveCandidates(params: CandidateRequest, ctx: RequestContext, mode: 'list' | 'diagnostics' | 'submit',
    selected: readonly RepoIdentity[] = []) {
    const { sessionId } = params;
    const jiraKey = params.jiraKey?.trim().toUpperCase() || undefined;
    if (jiraKey && !jiraKeyPattern.test(jiraKey)) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Jira Issue 编号无效。');
    const diagnostics = mode === 'diagnostics';
    const submitting = mode === 'submit';
    const warnings: string[] = [];
    const stage = <T>(name: CandidateStage, limit: number, work: (stageCtx: RequestContext) => Promise<T>,
      summarize: (value: T) => StageResult) => candidateStage(name, sessionId, ctx, limit, work, summarize);
    const [origin, workspaces] = await Promise.allSettled([
      stage('collect_workspaces', diagnostics ? 650 : 2_000, stageCtx => deps.readOrigin(sessionId, stageCtx),
        () => ({ message: '已核验提审任务。' })),
      stage('collect_workspaces', diagnostics ? 650 : 2_000, async stageCtx => {
        const source = await deps.collectCandidateWorkspaces(sessionId, stageCtx);
        if (!source || source.originSessionId !== sessionId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务无法发起提审。');
        return source;
      }, source => ({ message: '本地仓库 ' + source.localCandidates.length + ' 个，关联远程工作区 ' + source.linkedRemoteWorkspaces.length + ' 个。' })),
    ]);
    ctx.beforeDispatch();
    if (origin.status === 'rejected') throw origin.reason;
    if (workspaces.status === 'rejected') {
      if (submitting) throw workspaces.reason;
      warnings.push(candidateFailure('collect_workspaces', workspaces.reason).message);
    }
    const source = workspaces.status === 'fulfilled' ? workspaces.value : undefined;
    const linked = source?.linkedRemoteWorkspaces ?? [];
    const originProject = jiraKey?.slice(0, jiraKey.lastIndexOf('-')) || origin.value.projectKey?.trim().toUpperCase();
    const locals = (source?.localCandidates ?? []).slice(0, 32).filter(local => !submitting || selected.some(row =>
      row.targetType === 'local_p4' && directoryKey(row.targetKey) === directoryKey(visibleTarget({ ...row, targetKey: wireDirectory(local.canonicalDir) }))));
    const localsByDir = new Map(locals.map(row => [directoryKey(row.canonicalDir), row]));
    const scans = new Map<string, CandidateScanRow>();
    const scanFailures = new Map<string, string>();
    const scanning = (row: CandidateScanRow | undefined) => row?.vcsState === 'scanning';
    const scanLocal = async () => {
      const results = await Promise.allSettled(locals.map(local => stage('p4_scan', diagnostics ? 1_500 : 4_500,
        async stageCtx => {
          const result = await deps.scanCandidateChanges(sessionId, [local.canonicalDir], stageCtx, {
            mode: 'fast', forceRefresh: Boolean(params.refreshRemoteVcs),
          });
          const row = result?.originSessionId === sessionId &&
            result.results.find(row => directoryKey(row.directory) === directoryKey(local.canonicalDir));
          if (!row) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '本地 P4 扫描未返回结果。');
          return row;
        }, row => ({
          errorCode: row.error ? row.errorCode ?? 'MEKA_REVIEW_P4_DIAGNOSTIC' : undefined,
          message: '仓库 1 个，' + (row.error ? '扫描失败。' : scanning(row) ? '后台扫描中。' : '已发现 ' + row.files.length + ' 个变更。'),
        }))));
      results.forEach((result, index) => {
        const key = directoryKey(locals[index].canonicalDir);
        if (result.status === 'fulfilled') scans.set(key, result.value);
        else scanFailures.set(key, candidateFailure('p4_scan', result.reason).message);
      });
    };
    const scan = scanLocal();
    // Submission retains the verified depot check. Preview can resolve identities while P4 is scanning.
    if (submitting) await scan;
    const psb = stage('psb_resolve', diagnostics ? 1_500 : 8_000, async stageCtx => {
      const projectKey = originProject || jiraSearchSchema.parse(await deps.request('/api/submissions/jira/issues', stageCtx)).projectKey;
      if (!projectKey) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务没有可用的 Jira 项目。');
      const result = candidatesSchema.parse(await deps.request('/api/auto-review/candidates/resolve', stageCtx, {
        projectKey, jiraKey, originSessionId: sessionId,
        localCandidates: locals.map(({ sourceKind, sessionId: sourceSessionId, canonicalDir }) => {
          const scan = submitting ? scans.get(directoryKey(canonicalDir)) : undefined;
          return { sourceKind, sessionId: sourceSessionId, canonicalDir: wireDirectory(canonicalDir),
            p4Client: scan?.p4Client, p4DepotRoot: scan?.p4DepotRoot };
        }),
        linkedRemoteWorkspaces: linked.slice(0, 32).map(({ sourceKind, sessionId, psbSessionId, workspaceId }) =>
          ({ sourceKind, sessionId, psbSessionId, workspaceId })),
        includeAccountRemoteWorkspaces: !options?.shared, refreshRemoteVcs: Boolean(params.refreshRemoteVcs),
      }));
      if (result.projectKey !== projectKey || (jiraKey && result.jiraKey !== jiraKey)) throw new Error('Invalid PSB review candidates');
      const rows = result.candidates.map(row => candidateSchema.safeParse(row));
      const candidates = rows.flatMap(row => row.success ? [row.data] : []);
      return { ...result, candidates, invalidCount: rows.length - candidates.length };
    }, result => ({ errorCode: result.invalidCount ? 'MEKA_REVIEW_UNAVAILABLE' : undefined, message: '仓库 ' + result.candidates.length + ' 个，扫描中 ' +
      result.candidates.filter(row => row.vcsState === 'scanning').length + ' 个，无效结果 ' + result.invalidCount + ' 个。' }));
    const [, remoteResult] = await Promise.allSettled([scan, psb]);
    ctx.beforeDispatch();
    if (submitting && remoteResult.status === 'rejected') throw remoteResult.reason;
    const psbFailure = remoteResult.status === 'rejected' ? candidateFailure('psb_resolve', remoteResult.reason).message : undefined;
    const resolved = remoteResult.status === 'fulfilled' ? remoteResult.value : undefined;
    warnings.push(...(resolved?.warnings ?? []));
    if (psbFailure) warnings.push(psbFailure);
    if (resolved?.invalidCount) warnings.push('[psb_resolve] 部分远程仓库返回的数据无法读取。');
    const localScanError = (key: string, row: CandidateScanRow | undefined) => scanFailures.get(key) ??
      (!row ? '[p4_scan] 本地 P4 扫描未返回结果，请重试。' : row.errorCode === 'P4_TIMEOUT' ? '[p4_scan] 本地 P4 扫描超时，请重试。'
        : row.errorCode === 'P4_AUTH_REQUIRED' ? '[p4_scan] 请先登录 P4，再重试扫描。'
        : row.error ? '[p4_scan] 本地 P4 扫描失败，请重试。' : undefined);
    const localFiles = (scan: CandidateScanRow | undefined) => scan?.files.map(({ isBinary, changelist, ...file }) => ({
      ...file, binary: isBinary, ...(changelist !== undefined ? { changelist: changelist === null ? null : String(changelist) } : {}),
    })) ?? [];
    const candidates = new Map<string, MekaReviewCandidateRepo>();
    const returnedLocalDirectories = new Set<string>();
    for (const row of resolved?.candidates ?? []) {
      if (options?.shared && (row.sourceKind === 'account_remote_project' ||
          (row.targetType === 'psb_remote_git' && !linked.some(link => link.workspaceId === row.workspaceId)))) continue;
      const kind = resolveMekaReviewRepoKind(row.targetType, row.rootCheckout);
      let candidate: MekaReviewCandidateRepo = { ...row, repoKind: kind, hasChanges: row.hasChanges ?? row.changedFiles.length > 0 };
      if (row.targetType === 'local_p4') {
        const key = directoryKey(row.targetKey);
        const local = localsByDir.get(key);
        if (!local) continue;
        returnedLocalDirectories.add(key);
        const scan = scans.get(key);
        const normalizeDepot = (depot: string) => depot.trim().replace(/\/+$/u, '').toLowerCase();
        const mismatch = scan?.p4DepotRoot && row.depotRoot && normalizeDepot(scan.p4DepotRoot) !== normalizeDepot(row.depotRoot);
        const scanError = localScanError(key, scan) ?? (mismatch ? '[p4_scan] 本地 P4 仓库与 Jira 项目不匹配。' : row.scanError);
        const changedFiles = localFiles(scan);
        candidate = { ...candidate, ...local, p4Client: scan?.p4Client ?? row.p4Client,
          depotRoot: row.depotRoot ?? scan?.p4DepotRoot, displayName: path.basename(local.canonicalDir) || row.displayName,
          scanError, scanWarnings: scan?.warnings?.length ? [...(row.scanWarnings ?? []), ...scan.warnings] : row.scanWarnings,
          vcsState: scanning(scan) ? 'scanning' : scanError ? 'local_pending' : 'ready', hasChanges: changedFiles.length > 0, changedFiles };
      } else {
        if (row.scanError && !row.scanError.startsWith('[psb_resolve]')) candidate.scanError = '[psb_resolve] 远程仓库扫描失败。 ' + row.scanError;
        if (row.sourceKind === 'account_remote_project') candidate.remoteProjectId = row.remoteProjectId ?? /^psb-proj:(.+)$/u.exec(row.targetKey)?.[1];
        const binding = linked.find(entry => entry.workspaceId === row.workspaceId);
        if (binding) candidate.sourceSessionIds = [...new Set([...row.sourceSessionIds, ...binding.sourceSessionIds])];
      }
      candidates.set(repoIdentity(candidate), candidate);
    }
    for (const [key, local] of localsByDir) {
      if (returnedLocalDirectories.has(key)) continue;
      const scan = scans.get(key);
      const changedFiles = localFiles(scan);
      const candidate: MekaReviewCandidateRepo = {
        ...local, targetType: 'local_p4', repoKind: 'p4', targetKey: local.canonicalDir,
        repoKey: 'p4:unresolved:' + createHash('sha256').update(key).digest('hex'),
        displayName: path.basename(local.canonicalDir) || 'P4', p4Client: scan?.p4Client, depotRoot: scan?.p4DepotRoot,
        scanError: localScanError(key, scan) ?? psbFailure ?? '[psb_resolve] PSB 未确认此仓库，请重试。', scanWarnings: scan?.warnings,
        vcsState: scanning(scan) ? 'scanning' : 'local_pending', hasChanges: changedFiles.length > 0, changedFiles,
      };
      candidates.set(repoIdentity(candidate), candidate);
    }
    const rows = [...candidates.values()];
    const remoteScanPending = rows.some(row => row.vcsState === 'scanning') || (!options?.shared && resolved?.remoteScanPending);
    return { deviceId: source?.deviceId, projectKey: resolved?.projectKey ?? originProject ?? '',
      batchId: resolved?.batchId ?? null, candidates: rows, warnings, ...(remoteScanPending ? { remoteScanPending: true } : {}) };
  }

  function candidateResponse({ deviceId: _deviceId, candidates, ...result }: Awaited<ReturnType<typeof resolveCandidates>>): MekaReviewCandidatesResponse {
    return { ...result, candidates: candidates.map(visibleCandidate) };
  }

  async function programReviewers(ctx: RequestContext) {
    const result = peopleSchema.parse(await deps.request('/api/people?discipline=program', ctx));
    ctx.beforeDispatch();
    return result.items.filter(person => person.disciplines?.includes('program'));
  }

  function lookupDiff(params: MekaReviewFileDiffRequest, scope: string) {
    for (const [originSessionId, list] of discovered) {
      if (list.scope !== scope) continue;
      const candidate = list.candidates.find(row => selectionIdentity(row) === repoIdentity(params) &&
        (params.sessionId === originSessionId || (!options?.shared && row.sourceSessionIds.includes(params.sessionId))) &&
        row.changedFiles.some(file => file.path === params.filePath));
      if (candidate) return { originSessionId, candidate };
    }
    throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '文件已不在当前提审范围内，请重新扫描。');
  }

  async function readDiff(originSessionId: string, candidate: MekaReviewCandidateRepo, filePath: string, ctx: RequestContext) {
    ctx.beforeDispatch();
    const file = candidate.changedFiles.find(file => file.path === filePath);
    if (!file) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '文件已不在当前提审范围内，请重新扫描。');
    if (file.binary) return { diff: '', binary: true };
    await deps.readOrigin(originSessionId, ctx);
    ctx.beforeDispatch();
    const result = await deps.readCandidateDiff(originSessionId, candidate, filePath, ctx);
    ctx.beforeDispatch();
    return boundedDiff(result);
  }

  return {
    async availability({ sessionId }) {
      try {
        return await withRequest('availability', undefined, async ctx => {
          const available = deps.checkAvailability ? await deps.checkAvailability(sessionId, ctx) : Boolean(await deps.readOrigin(sessionId, ctx));
          ctx.beforeDispatch();
          return { available };
        });
      } catch { return { available: false }; }
    },
    searchJira: params => withRequest('search-jira', params.requestId, async ctx => {
      const query = new URLSearchParams();
      if (params.query?.trim()) query.set('q', params.query.trim());
      if (params.projectKey?.trim()) query.set('projectKey', params.projectKey.trim().toUpperCase());
      const result = jiraSearchSchema.parse(await deps.request('/api/submissions/jira/issues?' + query, ctx));
      ctx.beforeDispatch();
      return result;
    }),
    listReviewers: params => withRequest('list-reviewers', params?.requestId, async ctx => ({ items: await programReviewers(ctx) })),
    listCandidates: params => withRequest('list-candidates', params.requestId, async ctx => {
      const result = await resolveCandidates(params, ctx, 'list');
      ctx.beforeDispatch();
      discovered.delete(params.sessionId);
      discovered.set(params.sessionId, { scope: ctx.scope, candidates: result.candidates });
      if (discovered.size > 32) discovered.delete(discovered.keys().next().value!);
      return candidateResponse(result);
    }),
    async listCandidatesForDiagnostics(params, signal) {
      const ctx = context();
      const diagnosticContext = { signal: AbortSignal.any([ctx.signal, signal]), beforeDispatch() {
        signal.throwIfAborted();
        ctx.beforeDispatch();
      } };
      return candidateResponse(await resolveCandidates(params, diagnosticContext, 'diagnostics'));
    },
    readFileDiff: params => withRequest('read-file-diff', params.requestId, async ctx => {
      const { originSessionId, candidate } = lookupDiff(params, ctx.scope);
      return readDiff(originSessionId, candidate, params.filePath, ctx);
    }),
    analyzeScope: params => withRequest('analyze-scope', params.requestId, async ctx => {
      await deps.readOrigin(params.sessionId, ctx);
      ctx.beforeDispatch();
      const list = discovered.get(params.sessionId);
      const allowed = list?.scope === ctx.scope ? list.candidates : [];
      const selected = new Set(params.candidates.map(repoIdentity));
      const candidates = allowed.filter(row => selected.has(selectionIdentity(row)));
      const result = await analyzeMekaReviewScope({ ...params, candidates }, {
        ...deps.scopeAnalyzerDeps(params.sessionId, ctx),
        readCandidateFileDiff: async (candidate, filePath) => (await readDiff(params.sessionId, candidate, filePath, ctx)).diff,
      }, ctx.signal);
      ctx.beforeDispatch();
      if (!options?.shared) return result;
      const targetKeys = new Map(candidates.map(row => [row.targetKey, visibleTarget(row)]));
      return { ...result, repos: result.repos.map(row => ({ ...row, targetKey: targetKeys.get(row.targetKey) ?? row.targetKey })) };
    }).catch(error => {
      if (error instanceof Error && error.name === 'AbortError') return aborted();
      throw error;
    }),
    async cancel({ requestId }) {
      const request = requests.get(requestId);
      request?.abort();
      return { cancelled: Boolean(request) };
    },
    submitBatch: params => withRequest('submit-batch', params.requestId, async ctx => {
      const jiraKey = params.jiraKey.trim().toUpperCase();
      if (!jiraKeyPattern.test(jiraKey)) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Jira Issue 编号无效。');
      const emails = [...new Set(params.reviewers?.map(email => email.trim().toLowerCase()))];
      if (!emails.length || emails.some(email => !z.email().max(254).safeParse(email).success)) {
        throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '请选择至少 1 位程序评审人');
      }
      const allowed = new Set((await programReviewers(ctx)).map(person => person.email.trim().toLowerCase()));
      if (emails.some(email => !allowed.has(email))) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '请选择程序评审人。');
      const { projectKey, batchId, candidates, deviceId } = await resolveCandidates({ sessionId: params.originSessionId, jiraKey }, ctx, 'submit', params.items);
      if (!batchId || !batchId.trim()) throw new Error('PSB did not issue a review batch ID');
      const byIdentity = new Map(candidates.map(row => [selectionIdentity(row), row]));
      const submitted = new Set<string>();
      const submitTitle = formatMekaReviewTitle({ ...params, jiraKey, description: params.items[0]?.description });
      const items = params.items.map(item => {
        const identity = repoIdentity(item);
        const candidate = byIdentity.get(identity);
        if (!candidate || submitted.has(identity) || candidate.sessionId !== item.sessionId || candidate.sourceKind !== item.sourceKind ||
            (candidate.targetType === 'local_p4' && candidate.vcsState !== 'ready')) {
          throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已变化，请重新扫描。');
        }
        submitted.add(identity);
        const files = new Set(candidate.changedFiles.map(file => file.path));
        const selectedPaths = [...new Set(item.selectedPaths)];
        if (!selectedPaths.length || selectedPaths.some(file => !files.has(file))) {
          throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选文件已变化，请重新扫描。');
        }
        const { targetType, targetKey, repoKey, sourceKind, sessionId, workspaceId, repositoryId, rootCheckout, displayName } = candidate;
        return { targetType, targetKey, repoKey, sourceKind, sessionId, workspaceId: workspaceId ?? undefined,
          repositoryId: repositoryId ?? undefined, rootCheckout, displayName, selectedPaths,
          description: targetType === 'local_p4' ? submitTitle : item.description,
          idempotencyKey: 'batch:' + createHash('sha256').update(JSON.stringify([batchId, repoKey, targetKey])).digest('hex'),
          ...(targetType === 'local_p4' ? { bindLocalSession: true, allowReopenFromChangelists: item.allowReopenFromChangelists } : {}),
        };
      });
      ctx.beforeDispatch();
      const result = batchSchema.parse(await deps.request('/api/auto-review/runs/batch', ctx, {
        batchId, projectKey, jiraKey, jiraTitle: params.jiraTitle, submitSummary: params.submitSummary, submitTitle,
        reviewers: emails, autoMerge: Boolean(params.autoMerge), originSessionId: params.originSessionId, sourceDeviceId: deviceId || undefined, items,
      }));
      ctx.beforeDispatch();
      if (result.batchId !== batchId || result.runs.length !== items.length) throw new Error('Invalid PSB review batch receipt');
      // The server already accepted the batch. A transient plugin failure cannot turn it into a failed submission.
      try { deps.notifySubmitted(ctx); } catch { /* The plugin's regular polling will reconcile the board. */ }
      const runs = result.runs.map(({ run, attached }) => {
        const item = items.find(row => row.repoKey === run.repoKey && row.targetKey === run.targetKey);
        if (options?.shared && !item) throw new Error('Invalid PSB review batch receipt');
        return { runId: run.id, repoKey: run.repoKey, targetKey: item ? visibleTarget(item) : run.targetKey,
          attached, pipelineStage: run.pipelineStage };
      });
      return { batchId, submitTitle: result.submitTitle ?? submitTitle, runs };
    }),
    dispose() {
      lifecycle.abort();
      discovered.clear();
    },
  };
}
