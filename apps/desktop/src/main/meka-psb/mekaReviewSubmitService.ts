import { SubmitError, redactSubmitErrorText, toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import type { MekaReviewDiagnosticsReport, MekaReviewDiagnosticsRequest } from '../../shared/meka-review-diagnostics.js';
import {
  createMekaReviewOwnerApprovalError, formatMekaReviewTitle, isMekaReviewP4TargetType, isP4SubmittedReview, MEKA_REVIEW_OPEN_STAGES, MEKA_REVIEW_VCS_STATES,
  MEKA_REVIEW_TERMINAL_STAGES, maxSelectedFilesForTarget, resolveMekaReviewRepoKind,
  type MekaReviewAddRepoRequest, type MekaReviewAddRepoResponse, type MekaReviewOwnerApprovalRequest,
  type MekaReviewCandidateRepo, type MekaReviewCandidatesResponse, type MekaReviewChangedFile, type MekaReviewFileDiffRequest, type MekaReviewFileDiffResponse,
  type MekaReviewFileSubmittedP4Review, type MekaReviewOpenTarget, type MekaReviewReviewerOption,
  type MekaReviewListAddableReposRequest, type MekaReviewListAddableReposResult, type MekaReviewLocalRevertReceipt,
  type MekaReviewScopeAnalyzeRequest, type MekaReviewScopeAnalyzeResult, type MekaReviewSubmitBatchRunReceipt, type MekaReviewSubmitBridge,
  type MekaReviewScanRepoRequest, type MekaReviewSubmitBatchItem, type MekaReviewSubmitBatchResponse,
  type MekaReviewUnshelveRequest, type MekaReviewUnshelveResult,
} from '../../shared/meka-review-submit.js';
import { isPsbProjectId, PSB_REMOTE_PROJECT_ROUTES } from '../../shared/psb-remote-project.js';
import { DEFAULT_REMOTE_PROJECT_BACKEND, type RemoteProjectBackend } from '../../shared/remoteProjectBackend.js';
import type { MekaP4CandidateChanges, MekaP4CandidateWorkspaces, MekaReviewOriginScope } from '../cindy-brain/mekaP4Slot.js';
import type { NativeP4ReviewInput, NativeP4ReviewResult } from '../cindy-brain/mekaP4HostRoute.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import { createLogger } from '../logger.js';
import { SHARED_MEKA_REVIEW_LOG_APPROVAL_TIMEOUT_MS, SHARED_MEKA_REVIEW_UNSHELVE_TIMEOUT_MS, type MekaReviewAction, type SharedMekaReviewContext } from '../mcp-apps/sharedMekaReview.js';
import { P4_SCAN_TIMEOUT_MS, type P4ScanOptions } from '../meka-p4-host/p4AtomicRunner.js';
import { P4CliDiagnostic, type P4DiagnosticCode } from '../meka-p4-host/p4CliDiscovery.js';
import { MCPR_GIT_LONG_TIMEOUT_MS } from '../meka-settings/routerClient.js';
import { readMcprMergeRequestUrl, readMekaReviewSubmittedReview, resolveMcprPublishBranches, type McprReviewPublishItem } from './mcprReviewProvider.js';
import { formatMekaReviewText } from './mekaReviewFormatCore.js';
import { recordMekaReviewEvent, recordMekaReviewScopeTrace, redactMekaReviewDiagnosticText, type MekaReviewScopeTrace } from './mekaReviewEventRing.js';
import type { MekaReviewOwnerApprovalGate } from './mekaReviewOwnerApproval.js';
import { analyzeMekaReviewScope, type MekaReviewScopeAnalyzerDeps } from './mekaReviewScopeAnalyzer.js';
import { beginMekaReviewScopeTranscript } from './mekaReviewScopeTranscriptStore.js';
import type { RemoteProjectReviewProvider, RemoteProjectReviewReceipt, RemoteProjectReviewScan } from './remoteProjectReviewProvider.js';

import { redactSharedSubmitText, sharedSubmitError } from './mekaReviewErrorText.js';

const log = createLogger('meka-review-submit');

type RepoIdentity = Pick<MekaReviewCandidateRepo, 'targetType' | 'repoKey' | 'targetKey' | 'repositoryId'>;
type WireCandidate = RepoIdentity & Pick<MekaReviewCandidateRepo, 'sourceKind' | 'sessionId' | 'workspaceId' | 'repositoryId'>;
type Candidate = MekaReviewCandidateRepo & { submodulePath?: string; mcprPolicy?: RemoteProjectReviewScan['policy']; workspaceBusy?: boolean };
type RemoteReviewReceipt = Omit<RemoteProjectReviewReceipt, 'remoteProjectId'> & { remoteProjectId?: string };
type McprProvider = Omit<RemoteProjectReviewProvider<'mcpr_remote_git'>, 'publishReview'> & {
  publishReview(items: readonly McprReviewPublishItem[]): Promise<RemoteProjectReviewReceipt[]>;
};
type McprBindings = NonNullable<MekaP4CandidateWorkspaces['linkedMcprProjects']>;
type NativeReviewOptions = {
  signal: AbortSignal; changelist?: number; updateReviewId?: string; targetBranch?: string;
  beginPublication?: () => void;
};
type ReviewOperations = Omit<MekaReviewSubmitBridge, 'onOpenRequested' | 'analyzeScope' | 'submitBatch' | 'listCandidates'> & {
  listCandidates(input: CandidateRequest, nativeP4Signal?: AbortSignal): Promise<MekaReviewCandidatesResponse>;
  submitBatch(input: Parameters<MekaReviewSubmitBridge['submitBatch']>[0], native?: NativeReviewOptions): Promise<MekaReviewSubmitBatchResponse>;
  listNativeReviewers(input: { sessionId: string }): Promise<{ items: MekaReviewReviewerOption[] }>;
  unshelveReview(input: MekaReviewUnshelveRequest): Promise<MekaReviewUnshelveResult>;
  analyzeScope(input: Omit<MekaReviewScopeAnalyzeRequest, 'candidates'> & { candidates: RepoIdentity[] }): Promise<MekaReviewScopeAnalyzeResult>;
  listAddableRepos(input: MekaReviewListAddableReposRequest): Promise<MekaReviewListAddableReposResult>;
  addRepo(input: MekaReviewAddRepoRequest): Promise<MekaReviewAddRepoResponse>;
  listCandidatesForDiagnostics(input: CandidateRequest, signal: AbortSignal): Promise<MekaReviewCandidatesResponse>;
};
type RequestContext = { signal: AbortSignal; beforeDispatch(): void };
type LocalP4Publication = Omit<Extract<NativeP4ReviewResult, { status: 'created' }>, 'revertAfterShelve'> & {
  revertAfterShelve?(ctx: RequestContext): Promise<MekaReviewLocalRevertReceipt>;
};
type FailedLocalP4Publication = Omit<Extract<NativeP4ReviewResult, { status: 'failed' }>, 'error' | 'code'> & { error?: string; code?: string };
type P4SwarmState = { state?: string; pending?: boolean };
type P4ReviewIdentity = { workspaceDir: string; changelist?: number; reviewId?: string };
type CandidateScanRow = MekaP4CandidateChanges['results'][number] & {
  vcsState?: 'ready' | 'scanning'; errorCode?: string; errorDetails?: StructuredSubmitError;
};
type CandidateScan = Omit<MekaP4CandidateChanges, 'results'> & { results: CandidateScanRow[] };
type TimedP4Scan = { row: CandidateScanRow; scannedAt: number };
type CandidateRequest = Parameters<MekaReviewSubmitBridge['listCandidates']>[0];
type CandidateStage = 'collect_workspaces' | 'p4_scan' | 'psb_resolve' | 'mcpr_scan';
type StageResult = { message: string; errorCode?: string };
const stageLabels = { collect_workspaces: '工作区发现', p4_scan: '本地 P4 扫描', psb_resolve: 'PSB 仓库查询', mcpr_scan: '远程项目仓库扫描' };

const p4ScanMessages = {
  P4_CLI_NOT_FOUND: '未找到可用的 P4 工具，请确认已安装 P4，或联系技术支持检查配置。',
  P4_AUTH_REQUIRED: '请先登录 P4，再重试扫描。',
  P4_CLIENT_UNCONFIGURED: '当前目录未关联 P4 工作区，请在 P4V 中确认工作区后重试。',
  P4_CLIENT_AMBIGUOUS: '当前目录匹配到多个 P4 工作区，请在 P4V 中确认要使用的工作区后重试。',
  P4_NOT_IN_CLIENT_VIEW: '当前目录不在 P4 工作区范围内，请切换到正确的工作区目录后重试。',
  P4_CONNECT_FAILED: '无法连接 P4 服务器，请检查网络、服务器地址及登录状态后重试。',
  P4_TIMEOUT: '本地 P4 扫描超时，请重试。',
  P4_BUFFER_OVERFLOW: 'P4 扫描结果超过处理上限，请缩小工作区扫描范围后重试。',
  P4_FILE_LOCKED: 'P4 文件已被锁定，请在 P4V 中确认锁定状态，释放锁后重试。',
  P4_UNRESOLVED_CONFLICT: 'P4 文件存在冲突，请在 P4V 中解决冲突后重试。',
  P4_CHARSET_ERROR: 'P4 无法读取文件的文字编码，请检查工作区设置或联系技术支持。',
  P4_TRIGGER_REJECTED: 'P4 拒绝了操作，请检查项目要求或联系管理员。',
  P4_READONLY_OR_PERMISSION: 'P4 访问权限不足或工作区为只读，请确认账号权限和工作区设置后重试。',
  P4_WORKSPACE_PATH_INVALID: '无法验证 P4 工作区目录，请重新选择有效的工作区目录后重试。',
  P4_WORKSPACE_DRIFT: 'P4 工作区文件已变动，请核对改动后重试。',
  P4_CROSS_CL_CONFLICT: '所选文件分属不同的 P4 变更单，请在 P4V 中确认归属后重新选择。',
  P4_INCOMPLETE_MOVE_PAIR: 'P4 移动记录缺少原路径或目标路径，请确认两侧均在工作区和所选范围内后重试。',
  P4_COMMAND_FAILED: '本地 P4 扫描失败，请重试。',
} satisfies Record<P4DiagnosticCode, string>;

function localScanError(row: CandidateScanRow | undefined) {
  if (row && !row.error && !row.errorCode && !row.errorDetails) return;
  const code = row?.errorCode && Object.hasOwn(p4ScanMessages, row.errorCode) ? row.errorCode : 'P4_COMMAND_FAILED';
  const details = row?.errorDetails ?? toStructuredSubmitError(row?.error, {
    code, layer: 'p4_cli', stage: 'scan', summary: p4ScanMessages[code as P4DiagnosticCode] ?? '本地 P4 扫描未返回结果。',
  });
  return { code, message: '[p4_scan] ' + details.summary, details };
}

function localFiles(scan: CandidateScanRow | undefined): MekaReviewChangedFile[] {
  return scan?.files.flatMap(({ path, action, isBinary, changelist, unopened, shelved, conflict, lockedBy, movedFile, submittedReview: raw }) => {
    if (!changedFilePath.safeParse(path).success) return [];
    const submittedReview = readMekaReviewSubmittedReview(raw);
    return [{ path, action, binary: isBinary,
      ...(unopened !== undefined ? { unopened } : {}), ...(shelved !== undefined ? { shelved } : {}),
      ...(conflict !== undefined ? { conflict } : {}), ...(lockedBy !== undefined ? { lockedBy } : {}),
      ...(movedFile === null || changedFilePath.safeParse(movedFile).success ? { movedFile } : {}),
      ...(changelist !== undefined ? { changelist: changelist === null ? null : String(changelist) } : {}),
      ...(submittedReview && isP4SubmittedReview(submittedReview) ? { submittedReview } : {}),
    }];
  }) ?? [];
}

function candidateFailure(stage: CandidateStage, error: unknown) {
  const layer = stage === 'p4_scan' ? 'p4_cli' : stage === 'mcpr_scan' ? 'mcpr_runtime'
    : stage === 'psb_resolve' ? 'psb' : 'scope_policy';
  const ipcCode = isIpcError(error) ? error.code : undefined;
  const timedOut = ipcCode === 'MEKA_REVIEW_TIMEOUT';
  const details = toStructuredSubmitError(error, { code: 'MEKA_REVIEW_SCAN_FAILED', layer, stage: 'scan',
    summary: stageLabels[stage] + '失败。' });
  const code = stage === 'p4_scan' && timedOut ? 'P4_TIMEOUT' : details.code;
  const summary = timedOut ? stageLabels[stage] + '超时，请重试。' : details.summary.replace(/^\[MEKA_REVIEW_[A-Z_]+\]\s*/u, '');
  return { code, message: '[' + stage + '] ' + summary, details };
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
    durationMs: Math.round(performance.now() - started), errorCode,
    message: stage === 'p4_scan' && !ok && errorCode ? message + ' [' + errorCode + ']' : message,
    timedOut: errorCode === 'MEKA_REVIEW_TIMEOUT' || errorCode === 'P4_TIMEOUT',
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
  request(route: string, context: RequestContext, body?: unknown, extraHeaders?: Readonly<Record<string, string>>): Promise<unknown>;
  readOrigin(sessionId: string, context: RequestContext): Promise<{ projectKey?: string | null; originScope: MekaReviewOriginScope }>;
  checkAvailability?(sessionId: string, context: RequestContext): Promise<boolean>;
  collectCandidateWorkspaces(sessionId: string, context: RequestContext, scope: 'all' | 'local' | 'remote',
    originScope: MekaReviewOriginScope): Promise<MekaP4CandidateWorkspaces | null>;
  scanCandidateChanges(sessionId: string, directories: string[], context: RequestContext, options: P4ScanOptions): Promise<CandidateScan | null>;
  readCandidateDiff(originSessionId: string, candidate: MekaReviewCandidateRepo, filePath: string,
    context: RequestContext): Promise<MekaReviewFileDiffResponse>;
  scopeAnalyzerDeps(sessionId: string, context: RequestContext): Omit<MekaReviewScopeAnalyzerDeps, 'readCandidateFileDiff'>;
  publishLocalP4Review?(candidate: MekaReviewCandidateRepo, input: NativeP4ReviewInput, context: RequestContext):
    Promise<LocalP4Publication | FailedLocalP4Publication>;
  invalidateLocalP4SubmittedReview?(input: P4ReviewIdentity): Promise<void>;
  readLocalP4SwarmReviewState?(input: { workspaceDir: string; reviewId: string }, ctx: { signal?: AbortSignal }): Promise<P4SwarmState | null>;
  notifySubmitted(context: RequestContext): void;
  getRemoteProjectBackend?(): Promise<RemoteProjectBackend>;
  mcprProvider?(context: RequestContext, submoduleGitlinks?: Readonly<Record<string, string>>): McprProvider;
  snapshotLocalFiles?(candidate: MekaReviewCandidateRepo, paths: string[], context: RequestContext): Promise<unknown>;
  assertCanSubmit?(): Promise<void>;
  unshelveLocalP4Review?(sessionId: string, run: P4UnshelveRun, context: RequestContext, revalidateRun: () => Promise<void>): Promise<MekaReviewUnshelveResult>;
  localReviewOwner?(): { email?: string | null; deviceId?: string | null };
}

const responseList = z.array(z.unknown());
const responseId = z.string().min(1).regex(/^[^\p{Cc}]+$/u);
const optionalBoolean = z.boolean().nullish().transform(value => value ?? undefined);

export function readPsbReviewResponse<T>(action: string, sessionId: string | null | undefined,
  parse: (reader: PsbReviewReader) => T): T {
  const fields = new Set<string>();
  let issueCount = 0;
  function report(prefix: string, issues: readonly { path: readonly PropertyKey[]; code: string }[]) {
    issueCount += issues.length;
    for (const issue of issues) {
      if (fields.size >= 6) break;
      const path = [prefix, ...issue.path.map(part => typeof part === 'number' ||
        (typeof part === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/u.test(part)) ? String(part) : '<field>')].filter(Boolean).join('.');
      const label = path.replace(/\b(?:prompt|transcript|conversation|messages|changedFiles|fileContent|patch|diff)$/iu, '<$&>');
      fields.add((label || '<root>') + ':' + issue.code);
    }
  }
  function value<S extends z.ZodType>(schema: S, raw: unknown, prefix = ''): z.output<S> | undefined {
    const result = schema.safeParse(raw);
    if (result.success) return result.data;
    report(prefix, result.error.issues);
  }
  const reader = {
    value,
    require<S extends z.ZodType>(schema: S, raw: unknown, prefix = ''): z.output<S> {
      const result = value(schema, raw, prefix);
      if (result !== undefined) return result;
      throw new SubmitError(toStructuredSubmitError(undefined, {
        code: 'PSB_RESPONSE_SCHEMA', layer: 'psb', stage: action === 'psb_batch_receipt' ? 'register_psb' : 'discover',
        summary: 'PSB response has invalid fields: ' + [...fields].join(', '),
        recoveryStrategy: action === 'psb_batch_receipt' ? 'readonly_reconcile' : 'user_action',
      }));
    },
    optionalFields<S extends z.ZodRawShape>(schema: z.ZodObject<S>, raw: Record<string, unknown>, prefix = '') {
      const result = schema.safeParse(raw);
      if (result.success) return result.data;
      report(prefix, result.error.issues);
      const remaining = { ...raw };
      for (const issue of result.error.issues) {
        if (typeof issue.path[0] === 'string') delete remaining[issue.path[0]];
      }
      return value(schema, remaining, prefix);
    },
    items<U>(raw: readonly unknown[] | null | undefined, prefix: string, read: (item: unknown, field: string) => U | undefined): U[] {
      return (raw ?? []).flatMap((item, index) => {
        const value = read(item, prefix + '.' + index);
        return value === undefined ? [] : [value];
      });
    },
  };
  try { return parse(reader); }
  finally {
    if (issueCount) recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action, sessionId,
      ok: false, errorCode: 'PSB_RESPONSE_SCHEMA', message: [...fields].join(', ') + (issueCount > fields.size ? ' (+' + (issueCount - fields.size) + ')' : '') });
  }
}

type PsbReviewReader = {
  value<S extends z.ZodType>(schema: S, raw: unknown, prefix?: string): z.output<S> | undefined;
  require<S extends z.ZodType>(schema: S, raw: unknown, prefix?: string): z.output<S>;
  optionalFields<S extends z.ZodRawShape>(schema: z.ZodObject<S>, raw: Record<string, unknown>, prefix?: string): z.output<z.ZodObject<S>> | undefined;
  items<T>(raw: readonly unknown[] | null | undefined, prefix: string, read: (row: unknown, field: string) => T | undefined): T[];
};

const jiraSearchSchema = z.object({ projectKey: responseId, source: z.unknown().optional(), items: responseList.nullish() });
const jiraSourceSchema = z.enum(['live', 'cache']).nullish();
const jiraIssueSchema = z.object({ key: responseId, summary: z.string(), status: z.string() });
const jiraIssueMetadata = z.object({
  statusCategory: z.string().nullish(), issueType: z.string().nullish(), assignee: z.string().nullish(),
  url: z.string().nullish(), tracked: optionalBoolean, stale: optionalBoolean, description: z.string().nullish(),
});
function readJiraSearch(raw: unknown, sessionId?: string | null) {
  return readPsbReviewResponse('psb_jira_search', sessionId, reader => {
    const { projectKey, source, items } = reader.require(jiraSearchSchema, raw);
    return { projectKey, source: reader.value(jiraSourceSchema, source, 'source') ?? 'cache',
      items: reader.items(items, 'items', (item, field) => {
        const issue = reader.value(jiraIssueSchema, item, field);
        if (issue) return { ...issue, ...reader.optionalFields(jiraIssueMetadata, item as Record<string, unknown>, field) };
      }) };
  });
}

const peopleSchema = z.object({ items: responseList.nullish() });
const addableProjectsSchema = z.object({ projects: responseList });
const addableProjectSchema = z.object({ id: z.string().refine(isPsbProjectId), name: responseId, state: z.string(),
  branch: z.string().nullish(), templateKey: z.string().nullish() });
const personSchema = z.object({ id: z.union([responseId, z.number()]).transform(String), name: responseId, email: z.email() });
const personMetadata = z.object({ swarmUsername: z.string().max(128).nullish(), gitlabUsername: z.string().max(128).nullish(), assignee: z.string().nullish(), disciplines: responseList.nullish() });

const vcsStateSchema = z.enum(MEKA_REVIEW_VCS_STATES).nullish();
const candidateSchema = z.object({
  targetType: z.enum(['local_p4', 'psb_remote_p4', 'psb_remote_git']), repoKey: responseId, targetKey: responseId, displayName: responseId,
  sourceKind: z.enum(['main_session', 'orca_worker', 'account_remote_workspace', 'account_remote_project']), sessionId: responseId,
}).loose();
const candidateMetadata = z.object({
  depotRoot: z.string().nullish(), p4Client: z.string().nullish(), workspaceId: responseId.nullish(), repositoryId: responseId.nullish(),
  remoteProjectId: responseId.nullish(), rootCheckout: optionalBoolean, behindCount: z.number().int().nonnegative().nullish(),
  scanError: z.string().nullish(), branch: z.string().nullish(), detachedHead: optionalBoolean, headSha: z.string().nullish(),
  targetBranch: z.string().nullish(), truncated: optionalBoolean, hasChanges: optionalBoolean,
  sourceSessionIds: responseList.nullish(), scanWarnings: responseList.nullish(), changedFiles: responseList.nullish(),
});
const changedFilePath = z.string().min(1).max(4096).refine(value => !/^[A-Za-z]:|[\\\p{Cc}]/u.test(value) &&
  value.split('/').every(part => part && part !== '.' && part !== '..'));
const unshelveRunSchema = z.object({ run: z.object({
  id: responseId.max(128), sessionId: responseId.max(200), originSessionId: responseId.max(200).nullish(),
  sourceKind: responseId.max(64).nullish(), sourceDeviceId: responseId.max(200).nullish(),
  ownerEmail: z.email().max(254), targetType: z.literal('local_p4'), targetKey: responseId.max(4096),
  repoKey: responseId.max(512), projectKey: responseId.max(80), clNumber: z.int().positive(),
  revision: z.int().positive(), pipelineStage: z.enum(MEKA_REVIEW_OPEN_STAGES), activeLease: z.unknown().nullish(),
  authorizedPaths: z.array(changedFilePath).min(1).max(4096),
  submissionOrigin: z.object({ kind: z.string() }).loose().nullish(),
}) });
type P4UnshelveRun = z.infer<typeof unshelveRunSchema>['run'];
const changedFileSchema = z.object({ path: changedFilePath }).loose();
const changedFileAction = z.enum(['add', 'edit', 'delete']);
const changedFileMetadata = z.object({
  binary: optionalBoolean, unopened: optionalBoolean, shelved: optionalBoolean, conflict: optionalBoolean,
  lockedBy: z.string().nullish(), movedFile: changedFilePath.nullish(),
  haveRev: z.number().int().nonnegative().nullish(),
  headRev: z.number().int().nonnegative().nullish(),
  otherLock: z.object({
    lockOwner: z.string().nullish(),
    lockClient: z.string().nullish(),
    exclusive: optionalBoolean,
    isOwnWorkspaceLock: optionalBoolean,
  }).nullish().transform(value => value ? {
    ...(value.lockOwner ? { lockOwner: value.lockOwner } : {}),
    ...(value.lockClient ? { lockClient: value.lockClient } : {}),
    ...(value.exclusive !== undefined ? { exclusive: value.exclusive } : {}),
    ...(value.isOwnWorkspaceLock !== undefined ? { isOwnWorkspaceLock: value.isOwnWorkspaceLock } : {}),
  } : undefined),
  changelist: z.union([z.literal('default'), z.string().regex(/^[1-9]\d*$/u), z.number().int().positive().transform(String)]).nullish(),
  submittedReview: z.unknown().nullish().transform((raw, ctx) => {
    if (raw == null) return;
    const review = readMekaReviewSubmittedReview(raw);
    if (!review) ctx.addIssue({ code: 'custom' });
    return review;
  }),
});
const activeRunSchema = z.object({ runId: responseId, pipelineStage: responseId, revision: z.number().int() }).loose().nullish();
const openReviewSchema = z.object({
  runId: responseId.max(200).regex(/^[^\s]+$/u), revision: z.number().int().positive(),
  pipelineStage: z.enum(MEKA_REVIEW_OPEN_STAGES),
  targetType: z.enum(['local_p4', 'mcpr_remote_git']), repoKey: responseId.max(512), updatedAt: z.number().int().nonnegative(),
  authorizedPaths: z.array(changedFilePath).max(4096),
  localCheckAssignee: z.object({ email: z.email().max(254), name: z.string().max(512).optional() }).nullish(),
  changelist: z.number().int().positive().optional(), reviewId: z.string().regex(/^[1-9]\d{0,15}$/u).optional(),
  reviewUrl: z.string().max(2048).optional(), shelfRevision: z.string().max(512).regex(/^[\w.:-]+$/u).optional(),
  mergeRequestIid: z.number().int().positive().optional(), mergeRequestUrl: z.string().max(2048).optional(),
  sourceBranch: z.string().max(120).regex(/^[^\s\\\p{Cc}]+$/u).optional(),
  targetBranch: z.string().max(120).regex(/^[^\s\\\p{Cc}]+$/u).optional(),
  commitSha: z.string().regex(/^[0-9a-fA-F]{40}$/u).transform(value => value.toLowerCase()).optional(),
});
const openReviewList = z.object({ openReviews: z.unknown().optional() });
function readOpenReviews(raw: unknown): MekaReviewOpenTarget[] | undefined {
  if (!Array.isArray(raw)) return;
  return raw.flatMap(value => {
    const { data: target } = openReviewSchema.safeParse(value);
    if (!target) return [];
    if (target.targetType === 'local_p4') {
      const url = receiptUrl(target.reviewUrl);
      if (!target.changelist || !target.reviewId || !Number.isSafeInteger(Number(target.reviewId)) ||
          url?.protocol !== 'https:' || url.search || url.hash || url.pathname !== '/reviews/' + target.reviewId) return [];
      const { mergeRequestIid, mergeRequestUrl, sourceBranch, targetBranch, commitSha, ...p4 } = target;
      return [p4];
    }
    const mr = target.mergeRequestUrl && readMcprMergeRequestUrl(target.mergeRequestUrl);
    if (!mr || mr.repoKey !== target.repoKey || mr.mergeRequestUrl !== target.mergeRequestUrl || !target.sourceBranch ||
        (target.mergeRequestIid !== undefined && target.mergeRequestIid !== mr.mergeRequestIid)) return [];
    const { changelist, reviewId, reviewUrl, shelfRevision, ...git } = target;
    return [{ ...git, mergeRequestIid: mr.mergeRequestIid }];
  });
}

function attachOpenReviews(candidates: readonly Candidate[], reviews: readonly MekaReviewOpenTarget[]) {
  const unique = new Map<string, MekaReviewOpenTarget>();
  for (const review of reviews) {
    const previous = unique.get(review.runId);
    if (!previous || review.revision > previous.revision ||
        (review.revision === previous.revision && review.updatedAt > previous.updatedAt)) unique.set(review.runId, review);
  }
  const grouped = new Map<string, MekaReviewOpenTarget[]>();
  const reviewGroupKey = (row: Pick<MekaReviewCandidateRepo, 'targetType' | 'repoKey'>) =>
    JSON.stringify([isMekaReviewP4TargetType(row.targetType) ? 'p4' : row.targetType, row.repoKey]);
  for (const target of [...unique.values()].sort((left, right) => right.updatedAt - left.updatedAt)) {
    const key = reviewGroupKey(target);
    const group = grouped.get(key);
    if (!group) grouped.set(key, [target]);
    else if (group.length < 5) group.push(target);
  }
  for (const candidate of candidates) {
    const targets = grouped.get(reviewGroupKey(candidate));
    if (targets) candidate.openReviews = targets;
    else delete candidate.openReviews;
  }
}

const candidatesSchema = z.object({ batchId: responseId.nullish(), projectKey: responseId, jiraKey: z.string().nullish(),
  candidates: responseList, warnings: z.unknown().optional(), remoteScanPending: z.unknown().optional(), openReviews: z.unknown().optional() });
function readCandidates(raw: unknown, sessionId: string) {
  return readPsbReviewResponse('psb_candidate_schema', sessionId, reader => {
    const { candidates, warnings, remoteScanPending, openReviews, ...result } = reader.require(candidatesSchema, raw);
    const parsed = reader.items(candidates, 'candidates', (item, field) => {
      const value = reader.value(candidateSchema, item, field);
      if (!value) return;
      const { targetType, repoKey, targetKey, displayName, sourceKind, sessionId } = value;
      const { sourceSessionIds, scanWarnings, changedFiles, ...metadata } = reader.optionalFields(candidateMetadata, value, field) ?? {};
      const vcsState = reader.value(vcsStateSchema, value.vcsState, field + '.vcsState');
      const unknownState = vcsState === undefined && value.vcsState != null;
      const warnings = reader.items(scanWarnings, field + '.scanWarnings', (raw, key) => reader.value(z.string(), raw, key));
      if (unknownState) warnings.push('PSB 返回了当前客户端无法识别的仓库状态。');
      const run = reader.value(activeRunSchema, value.existingActiveRun, field + '.existingActiveRun');
      const existingActiveRun = run ? { runId: run.runId, pipelineStage: run.pipelineStage, revision: run.revision,
        autoMerge: reader.value(optionalBoolean, run.autoMerge, field + '.existingActiveRun.autoMerge') } : run;
      return { ...metadata, targetType, repoKey, targetKey, displayName, sourceKind, sessionId,
        sourceSessionIds: [...new Set([sessionId, ...reader.items(sourceSessionIds, field + '.sourceSessionIds', (raw, key) => reader.value(responseId, raw, key))])],
        vcsState: unknownState ? 'unknown' as const : vcsState ?? undefined, scanWarnings: warnings.length ? warnings : undefined, existingActiveRun,
        changedFiles: reader.items(changedFiles, field + '.changedFiles', (raw, key) => {
          const file = reader.value(changedFileSchema, raw, key);
          if (!file) return;
          const action = reader.value(changedFileAction, file.action, key + '.action');
          const { submittedReview, ...metadata } = reader.optionalFields(changedFileMetadata, file, key) ?? {};
          return { ...metadata, path: file.path, action: action ?? 'edit', ...(!action ? { conflict: true } : {}),
            ...(submittedReview && isP4SubmittedReview(submittedReview) === isMekaReviewP4TargetType(targetType) ? { submittedReview } : {}) };
        }),
      };
    });
    return { ...result, batchId: result.batchId ?? null, candidates: parsed, openReviews: readOpenReviews(openReviews),
      invalidCount: candidates.length - parsed.length,
      warnings: reader.items(reader.value(responseList.nullish(), warnings, 'warnings'), 'warnings', (raw, key) => reader.value(z.string(), raw, key)),
      remoteScanPending: reader.value(optionalBoolean, remoteScanPending, 'remoteScanPending') };
  });
}

const optionalReceiptText = z.union([responseId.max(4096), z.number().int()]).nullish()
  .transform(value => value == null ? undefined : String(value).trim() || undefined);
const terminalPsbP4Stages = new Set<string>([...MEKA_REVIEW_TERMINAL_STAGES, 'abandoned']);
const terminalSwarmP4States = new Set(['rejected', 'archived', 'approved:commit']);
const p4StateLookupTimeout = 2_000;
const p4StateResponseReserve = 500;
const swarmStateTtl = 60_000;
const p4ReconcileRequestTimeout = P4_SCAN_TIMEOUT_MS.reconcile + 2 * p4StateLookupTimeout;
const recentP4RunList = z.object({ items: responseList });
const recentP4Run = z.object({
  pipelineStage: z.string(), targetType: z.string().nullish(), repoKey: z.string().nullish(), targetKey: z.string().nullish(),
  originSessionId: z.string().nullish(), sessionId: z.string().nullish(), changelistId: optionalReceiptText,
  clNumber: optionalReceiptText, sourceChangelistId: optionalReceiptText, reviewId: optionalReceiptText, swarmReviewId: optionalReceiptText,
  externalP4Review: z.object({ changelist: optionalReceiptText, reviewId: optionalReceiptText }).nullish(),
});

function matchesP4Run(run: z.output<typeof recentP4Run>, workspaceDir: string, review: MekaReviewFileSubmittedP4Review) {
  if (run.targetKey && (path.posix.isAbsolute(run.targetKey) || path.win32.isAbsolute(run.targetKey)) &&
      directoryKey(run.targetKey) !== directoryKey(workspaceDir)) return false;
  const changelist = run.externalP4Review?.changelist ?? run.changelistId ?? run.clNumber ?? run.sourceChangelistId;
  const reviewId = run.externalP4Review?.reviewId ?? run.reviewId ?? run.swarmReviewId;
  return changelist === review.changelistId || (review.reviewId !== undefined && reviewId === review.reviewId);
}

function receiptUrl(value: string | undefined): URL | undefined {
  if (!value || !/^https?:\/\/[^/@\s?#]+(?:[/?#]|$)/iu.test(value) || /[\\\p{Cc}]/u.test(value)) return;
  const url = URL.parse(value);
  if (url && !url.username && !url.password) return url;
}

function sharedReceiptText(value: string | undefined, localDirectories: readonly string[]): string | undefined {
  if (!value) return;
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch { }
  const normalized = decoded.replaceAll('\\', '/').toLowerCase();
  if (!localDirectories.some(directory => normalized.includes(directory)) && !/\b[a-z]:\//u.test(normalized) && !decoded.includes('\\\\')) return value;
}

const jiraKeyPattern = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u;
const maxDiffBytes = 128 * 1024;
const approvalText = (text: string, limit: number) => text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').slice(0, limit).trim();
const aborted = (): MekaReviewScopeAnalyzeResult => ({ ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] });
const repoIdentity = (row: RepoIdentity) =>
  JSON.stringify([row.targetType, row.repoKey, row.targetKey, row.repositoryId ?? null]);
function psbSubmodulePath(candidate: Pick<MekaReviewCandidateRepo, 'rootCheckout' | 'repositoryId'>): string | undefined {
  if (!candidate.repositoryId?.startsWith('git:')) return undefined;
  const rel = candidate.repositoryId.slice(4).replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');
  return rel && rel !== '.' ? rel : undefined;
}
const psbGitPublishReceiptSchema = z.object({
  repoKey: responseId.max(512),
  mergeRequestIid: z.number().int().positive(),
  mergeRequestUrl: z.string().min(1).max(2048),
  sourceBranch: z.string().min(1).max(255),
  targetBranch: z.string().min(1).max(255),
  commitSha: z.string().regex(/^[0-9a-fA-F]{40}$/u).transform(value => value.toLowerCase()),
});
const isPsbGitPublishRouteMissing = (details: StructuredSubmitError) =>
  details.cause?.httpStatus === 404
  && (/Route\s+POST:\/api\/auto-review\/psb-git\/publish\s+not\s+found/iu.test(details.summary)
    || (details.code === 'PSB_HTTP_404' && !details.cause.upstreamCode));
const psbRemoteP4PublishReceiptSchema = z.object({
  status: z.enum(['created', 'updated']),
  externalP4Review: z.object({
    changelist: z.number().int().positive(),
    reviewId: z.string().regex(/^[1-9]\d{0,15}$/u),
    reviewUrl: z.string().min(1).max(2048),
    shelfRevision: z.string().min(1).max(512).optional(),
    depotRoot: z.string().min(1).max(4096),
    fileDigests: z.record(z.string().min(1).max(4096), z.string().regex(/^[a-f0-9]{64}$/u)),
  }),
  sourceChangelist: z.number().int().positive().optional(),
  submissionOrigin: z.object({
    kind: z.literal('psb_remote_p4'),
    workspaceId: responseId.max(512),
    repositoryId: responseId.max(512),
    clientId: responseId.max(512),
    changelist: z.number().int().positive(),
  }),
  localRevert: z.object({
    status: z.enum(['reverted', 'partial', 'failed', 'kept', 'reopened']),
    revertedCount: z.number().int().nonnegative(),
    skippedFiles: z.array(z.string()),
    error: z.string().optional(),
  }),
  remoteP4ReceiptToken: responseId.max(512),
  staleBaseFiles: z.array(z.object({
    path: z.string().min(1).max(4096),
    haveRev: z.number().int().nonnegative(),
    headRev: z.number().int().nonnegative(),
  })),
});
type PsbRemoteP4Publication = z.infer<typeof psbRemoteP4PublishReceiptSchema>;
const batchReceiptSchema = z.object({
  batchId: responseId,
  runs: z.array(z.object({
    run: z.object({
      id: responseId,
      repoKey: z.string(),
      targetKey: z.string(),
      pipelineStage: z.string(),
    }).loose(),
    attached: z.boolean(),
    updated: optionalBoolean,
  }).loose()),
});
const isPsbRemoteP4PublishRouteMissing = (details: StructuredSubmitError) =>
  details.cause?.httpStatus === 404
  && (/Route\s+POST:\/api\/auto-review\/remote-p4\/publish\s+not\s+found/iu.test(details.summary)
    || (details.code === 'PSB_HTTP_404' && !details.cause.upstreamCode));
const isBatchRouteMissing = (details: StructuredSubmitError) =>
  details.cause?.httpStatus === 404
  && (/Route\s+POST:\/api\/auto-review\/runs\/batch\s+not\s+found/iu.test(details.summary)
    || (details.code === 'PSB_HTTP_404' && !details.cause.upstreamCode));
const isLegacyExternalGitBatchRejection = (details: StructuredSubmitError) =>
  details.cause?.httpStatus === 400
  && /externalReview|Unrecognized key/iu.test(details.summary)
  && /psb_remote_git|externalReview/iu.test(details.summary);
function projectIdOfCandidate(row: RepoIdentity) {
  const id = row.targetType === 'psb_remote_git' ? /^psb-proj:(.+)$/u.exec(row.targetKey)?.[1] : undefined;
  return isPsbProjectId(id) ? id : undefined;
}
function mcprProjectIdOfCandidate(row: RepoIdentity) {
  return row.targetType === 'mcpr_remote_git' ? /^mcpr:([A-Za-z0-9._-]{1,128})(?:#|$)/u.exec(row.targetKey)?.[1] : undefined;
}
const wireDirectory = (value: string) => /^(?:[A-Za-z]:|\\\\)/u.test(value) ? value.replaceAll('\\', '/') : value;
const directoryKey = (value: string) => process.platform === 'win32' ? wireDirectory(value).toLowerCase() : value;

function localP4ErrorDetail(error: unknown): string | undefined {
  return redactSubmitErrorText(error instanceof Error ? error.message : error) || undefined;
}

type LocalP4PublicationFailure = { errorCode: string; message: string; details: StructuredSubmitError; timedOut?: true };

function localP4PublicationFailure(error: unknown, reportedFailure?: FailedLocalP4Publication): LocalP4PublicationFailure {
  const rawCode = reportedFailure?.code ?? (error instanceof P4CliDiagnostic ? error.code : undefined);
  const timedOut = rawCode === 'MEKA_REVIEW_TIMEOUT' || rawCode === 'P4_TIMEOUT' || (error instanceof Error && error.name === 'TimeoutError');
  const code = timedOut ? 'P4_TIMEOUT' : rawCode ?? 'P4_COMMAND_FAILED';
  const details = reportedFailure?.errorDetails ?? toStructuredSubmitError(error ?? reportedFailure?.error, {
    code, layer: 'p4_cli', stage: 'publish',
    summary: reportedFailure ? '已创建 P4 变更单，Swarm 未确认评审。' : '本地 P4 评审未返回发布结果。',
    recoveryStrategy: 'readonly_reconcile',
  });
  return { errorCode: code, timedOut: timedOut ? true : undefined, message: details.summary, details };
}

function localRevertFailure(error: unknown) {
  const timedOut = (isIpcError(error) && error.code === 'MEKA_REVIEW_TIMEOUT') ||
    (error instanceof Error && error.name === 'TimeoutError');
  const details = toStructuredSubmitError(error, {
    code: timedOut ? 'P4_TIMEOUT' : 'P4_REVERT_FAILED', layer: 'p4_cli', stage: 'cleanup',
    summary: timedOut ? '本地 P4 文件还原超时，请检查工作区。' : '本地 P4 未返回文件还原结果。',
    recoveryStrategy: 'readonly_reconcile',
  });
  const receipt: MekaReviewLocalRevertReceipt = { status: 'failed', revertedCount: 0,
    error: details.summary, errorDetails: details };
  return { receipt, timedOut };
}

type ServiceAction = MekaReviewAction | 'list-addable-repos' | 'add-repo' | 'diagnose' | 'unshelve-review';
const reviewTimeouts = {
  'list-candidates': 20_000,
  'list-addable-repos': 12_000,
  'add-repo': 20_000,
  'scan-repo': P4_SCAN_TIMEOUT_MS.fast,
  'list-reviewers': 12_000,
  'search-jira': 12_000,
  'read-file-diff': 12_000,
  'analyze-scope': 85_000,
  'submit-batch': 115_000,
  availability: 12_000,
  diagnose: 15_000,
  'unshelve-review': 45_000,
  cancel: 12_000,
} satisfies Record<ServiceAction, number>;

export async function runMekaReviewRequest<T>(action: ServiceAction, controller: AbortController, signal: AbortSignal,
  operation: () => Promise<T>, mode?: MekaReviewScanRepoRequest['mode'], timeoutMs?: number): Promise<T> {
  signal.throwIfAborted();
  const limit = timeoutMs ?? (action === 'scan-repo' && mode === 'reconcile' ? p4ReconcileRequestTimeout : reviewTimeouts[action]);
  const timeout = setTimeout(() => controller.abort(createIpcError('MEKA_REVIEW_TIMEOUT', '提审请求超时，请重试。')), limit);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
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

export function createMekaReviewSubmitService(deps: MekaReviewSubmitServiceDeps, options?: {
  shared?: boolean; sharedContext?: SharedMekaReviewContext; ownerApprovalGate?: Pick<MekaReviewOwnerApprovalGate, 'request'>;
  collectDiagnostics?: (input: MekaReviewDiagnosticsRequest, signal?: AbortSignal, allowGuestHostLogs?: true) =>
    Promise<MekaReviewDiagnosticsReport>;
}): ReviewOperations & { dispose(): void } {
  const requests = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const sharedContext = options?.sharedContext;
  const approvedExtraRemoteProjectIds = new Set<string>();
  let approvedScope: string | null = null;
  const projectGrant = (backend: RemoteProjectBackend, id: string) => backend + ':' + id;
  const hasProjectGrant = (sessionId: string, backend: RemoteProjectBackend, id: string) =>
    sharedContext?.sessionId === sessionId && Boolean(sharedContext.collabAccessMode()) && deps.scopeKey() === approvedScope &&
    approvedExtraRemoteProjectIds.has(projectGrant(backend, id));
  type CandidateSnapshot = { candidate: Candidate; projectKey?: string; jiraKey?: string; p4Preflight?: TimedP4Scan & { signal: AbortSignal } };
  const discovered = new Map<string, { scope: string; candidates: Map<string, CandidateSnapshot> }>();
  const workspaceDiffReads = new Map<string, Promise<void>>();
  const swarmStates = new Map<string, { terminal: boolean; expiresAt: number }>();
  let swarmCacheScope: string | null = null;
  const pendingIndexInvalidations = new Set<string>();
  const visibleTarget = (row: RepoIdentity) => options?.shared && row.targetType === 'local_p4'
    ? 'p4:' + createHash('sha256').update(repoIdentity({ ...row, targetKey: directoryKey(row.targetKey) })).digest('hex') : row.targetKey;
  const selectionIdentity = (row: RepoIdentity) => repoIdentity({ ...row, targetKey: visibleTarget(row) });
  async function sendIngestHint(input: { projectKey: string } & (
    { targetType: 'local_p4'; reviewId: string } | { targetType: 'psb_remote_git' | 'mcpr_remote_git'; repoKey: string; mrIid: number; mrUrl: string }
  ), scope: string) {
    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(8_000)]);
    try {
      await deps.request('/api/auto-review/ingest-hint', { signal, beforeDispatch() {
        signal.throwIfAborted();
        if (deps.scopeKey() !== scope) throw createIpcError('MEKA_REVIEW_AUTH_REQUIRED', 'The review account changed.');
      } }, input);
    } catch (error) {
      log.warn('Review ingest hint failed', { message: redactMekaReviewDiagnosticText(localP4ErrorDetail(error) ?? '') });
    }
  }

  function visibleCandidate({ submodulePath: _submodulePath, mcprPolicy: _mcprPolicy, ...candidate }: Candidate): MekaReviewCandidateRepo {
    if (!options?.shared) return candidate;
    const { canonicalDir: _directory, depotRoot: _depot, p4Client: _client, ...visible } = candidate;
    if (visible.targetType !== 'local_p4') return { ...visible,
      scanError: visible.scanError ? redactSharedSubmitText(visible.scanError) : visible.scanError,
      scanErrorDetails: sharedSubmitError(visible.scanErrorDetails),
      scanWarnings: visible.scanWarnings?.map(warning => redactSharedSubmitText(warning)),
      changedFiles: visible.changedFiles.map(file => file.otherLock ? {
        ...file,
        otherLock: {
          ...file.otherLock,
          ...(file.otherLock.lockOwner ? { lockOwner: redactMekaReviewDiagnosticText(file.otherLock.lockOwner) } : {}),
          ...(file.otherLock.lockClient ? { lockClient: redactMekaReviewDiagnosticText(file.otherLock.lockClient) } : {}),
        },
      } : file) };
    return { ...visible, targetKey: visibleTarget(candidate),
      scanError: visible.scanError ? redactMekaReviewDiagnosticText(visible.scanError) : visible.scanError,
      scanErrorDetails: sharedSubmitError(visible.scanErrorDetails),
      scanWarnings: visible.scanWarnings?.map(warning => redactMekaReviewDiagnosticText(warning)),
      changedFiles: visible.changedFiles.map(file => file.lockedBy ? { ...file, lockedBy: redactMekaReviewDiagnosticText(file.lockedBy) } : file),
    };
  }

  function inOriginScope(candidate: MekaReviewCandidateRepo, scope: MekaReviewOriginScope, sessionId: string): boolean {
    if (candidate.targetType === 'local_p4') return scope.kind === 'local_session';
    if (candidate.targetType === 'psb_remote_p4') return scope.kind === 'remote_workspace' &&
      candidate.sourceKind !== 'account_remote_project' && !candidate.remoteProjectId && candidate.workspaceId === scope.workspaceId;
    if (candidate.targetType === 'mcpr_remote_git') return scope.kind === 'local_session' ||
      (scope.kind === 'remote_mcpr_project' && scope.remoteProjectId === candidate.remoteProjectId);
    if (scope.kind === 'remote_workspace') return candidate.sourceKind !== 'account_remote_project' &&
      !candidate.remoteProjectId && candidate.workspaceId === scope.workspaceId;
    if (scope.kind === 'remote_project') return !options?.shared && candidate.remoteProjectId === scope.remoteProjectId;
    return scope.kind === 'local_session' && Boolean(candidate.remoteProjectId &&
      (!options?.shared || hasProjectGrant(sessionId, 'psb', candidate.remoteProjectId))) &&
      (candidate.sourceKind === 'account_remote_project' || candidate.sourceKind === 'orca_worker');
  }

  function assertInOriginScope(candidate: MekaReviewCandidateRepo, scope: MekaReviewOriginScope, sessionId: string) {
    if (!inOriginScope(candidate, scope, sessionId)) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已超出当前任务范围，请重新发现仓库。');
  }

  async function useMcpr(scope: MekaReviewOriginScope, ctx: RequestContext) {
    if (scope.kind === 'remote_mcpr_project') return true;
    if (scope.kind !== 'local_session') return false;
    const backend = await deps.getRemoteProjectBackend?.() ?? DEFAULT_REMOTE_PROJECT_BACKEND;
    ctx.beforeDispatch();
    return backend === 'mcpr';
  }

  async function callMcpr<T>(ctx: RequestContext, operation: (provider: McprProvider) => Promise<T>, submoduleGitlinks?: Readonly<Record<string, string>>): Promise<T> {
    ctx.beforeDispatch();
    if (!deps.mcprProvider) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '远程项目提审服务暂不可用。');
    try {
      const result = await operation(deps.mcprProvider(ctx, submoduleGitlinks));
      ctx.beforeDispatch();
      return result;
    } catch (error) {
      ctx.beforeDispatch();
      if (isIpcError(error)) throw error;
      throw new SubmitError(toStructuredSubmitError(error, { code: 'MCPR_REVIEW_FAILED', layer: 'mcpr_runtime', stage: 'prepare',
        summary: '远程项目提审未返回结果。' }));
    }
  }

  async function scanMcprProject(sessionId: string, remoteProjectId: string, scope: MekaReviewOriginScope, bindings: McprBindings,
    ctx: RequestContext): Promise<Candidate[]> {
    const { candidates, policy } = await callMcpr(ctx, provider => provider.scanProjectRepos(remoteProjectId));
    const worker = bindings.find(row => row.remoteProjectId === remoteProjectId);
    return candidates.filter(row => row.remoteProjectId === remoteProjectId && mcprProjectIdOfCandidate(row) === remoteProjectId).map(row => ({
      ...row, mcprPolicy: policy, sourceKind: worker?.sourceKind ?? (scope.kind === 'remote_mcpr_project' ? 'main_session' : 'account_remote_project'),
      sessionId: worker?.sessionId ?? sessionId, sourceSessionIds: worker?.sourceSessionIds ?? [sessionId],
    }));
  }

  async function currentMcprBindings(sessionId: string, scope: MekaReviewOriginScope, ctx: RequestContext): Promise<McprBindings> {
    if (scope.kind !== 'local_session') return [];
    const source = await deps.collectCandidateWorkspaces(sessionId, ctx, 'remote', scope);
    ctx.beforeDispatch();
    return source?.originSessionId === sessionId ? source.linkedMcprProjects ?? [] : [];
  }

  async function assertMcprCandidate(sessionId: string, candidate: Candidate, scope: MekaReviewOriginScope, ctx: RequestContext) {
    assertInOriginScope(candidate, scope, sessionId);
    if (!candidate.remoteProjectId || !await useMcpr(scope, ctx))
      throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程项目已超出当前任务范围，请重新发现仓库。');
    const bindings = options?.shared ? await currentMcprBindings(sessionId, scope, ctx) : [];
    if (options?.shared && scope.kind === 'local_session' && !hasProjectGrant(sessionId, 'mcpr', candidate.remoteProjectId) &&
        !bindings.some(row => row.remoteProjectId === candidate.remoteProjectId))
      throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程项目已超出当前任务范围，请重新发现仓库。');
    return { remoteProjectId: candidate.remoteProjectId, bindings };
  }

  function context(controller?: AbortController, allowSignedOut = false) {
    const scope = deps.scopeKey();
    if (!scope && !allowSignedOut) throw createIpcError('MEKA_REVIEW_AUTH_REQUIRED', '请先登录并授权 Meka 提审。');
    const signal = AbortSignal.any([lifecycle.signal, ...(controller ? [controller.signal] : []), ...(sharedContext ? [sharedContext.signal] : [])]);
    return { scope: scope ?? '', signal, beforeDispatch() {
      signal.throwIfAborted();
      if (deps.scopeKey() !== scope || (sharedContext && !sharedContext.collabAccessMode())) {
        throw new DOMException('Review access changed', 'AbortError');
      }
    } };
  }

  function remember(sessionId: string, scope: string, projectKey: string | undefined, candidates: readonly Candidate[], jiraKey?: string,
    preflight?: { signal: AbortSignal; scans: ReadonlyMap<string, TimedP4Scan> }) {
    const previous = discovered.get(sessionId);
    const merged = previous?.scope === scope ? previous.candidates : new Map<string, CandidateSnapshot>();
    for (const candidate of candidates) {
      const scan = candidate.targetType === 'local_p4' && candidate.canonicalDir && candidate.vcsState === 'ready' && !candidate.scanError
        ? preflight?.scans.get(directoryKey(candidate.canonicalDir)) : undefined;
      merged.set(selectionIdentity(candidate), { candidate, projectKey, jiraKey,
        ...(scan && preflight && { p4Preflight: { ...scan, signal: preflight.signal } }) });
    }
    discovered.delete(sessionId);
    discovered.set(sessionId, { scope, candidates: merged });
    if (discovered.size > 32) discovered.delete(discovered.keys().next().value!);
  }

  async function withRequest<T>(action: ServiceAction, id: string | undefined, operation: (ctx: ReturnType<typeof context>) => Promise<T>,
    mode?: MekaReviewScanRepoRequest['mode'], timeoutMs?: number, approvalCancellation = timeoutMs !== undefined, externalSignal?: AbortSignal) {
    const controller = new AbortController();
    if (id) {
      requests.get(id)?.abort();
      requests.set(id, controller);
    }
    const abort = () => controller.abort(externalSignal?.reason);
    if (externalSignal?.aborted) abort();
    else externalSignal?.addEventListener('abort', abort, { once: true });
    try {
      const ctx = context(controller, action === 'diagnose');
      return await runMekaReviewRequest(action, controller, ctx.signal, () => operation(ctx), mode, timeoutMs);
    } catch (error) {
      if (approvalCancellation && error instanceof Error && error.name === 'AbortError') {
        throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_CANCELLED');
      }
      throw error;
    } finally {
      externalSignal?.removeEventListener('abort', abort);
      if (id && requests.get(id) === controller) requests.delete(id);
    }
  }

  async function requestOwnerApproval(action: MekaReviewOwnerApprovalRequest['action'], sessionId: string, summary: string, ctx: RequestContext) {
    const gate = options?.ownerApprovalGate;
    if (!gate || !sharedContext || sharedContext.sessionId !== sessionId || !sharedContext.collabAccessMode()) {
      throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_CANCELLED');
    }
    ctx.beforeDispatch();
    await gate.request({ action, sessionId, summary, requesterName: sharedContext.requesterName, peer: sharedContext.peer,
      signal: ctx.signal, isCurrent: () => {
        try { ctx.beforeDispatch(); return sharedContext.collabAccessMode() !== null; } catch { return false; }
      } });
    ctx.beforeDispatch();
  }

  function requireApprovalIntent(input: { ownerApprovalRequested?: boolean }) {
    if (input.ownerApprovalRequested !== true) throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_REQUIRED');
  }

  function runApprovalPhase<T, Context extends RequestContext>(action: ServiceAction, ctx: Context, timeoutMs: number, work: (ctx: Context) => Promise<T>) {
    const controller = new AbortController();
    const signal = AbortSignal.any([ctx.signal, controller.signal]);
    return runMekaReviewRequest(action, controller, signal,
      () => work({ ...ctx, signal, beforeDispatch() { signal.throwIfAborted(); ctx.beforeDispatch(); } }), undefined, timeoutMs);
  }

  async function fetchOpenReviews(projectKey: string | undefined, jiraKey: string, ctx: RequestContext, timeoutMs = 2_500) {
    if (!projectKey || timeoutMs < 1) return;
    const query = new URLSearchParams({ projectKey, jiraKey, updatableOnly: 'true' });
    try {
      const raw = await runApprovalPhase('list-candidates', ctx, timeoutMs, probe =>
        deps.request('/api/auto-review/runs?' + query, probe));
      ctx.beforeDispatch();
      return readOpenReviews(openReviewList.safeParse(raw).data?.openReviews);
    } catch {
      ctx.beforeDispatch();
      return undefined;
    }
  }

  async function refreshLocalSubmittedReviews(candidates: readonly Candidate[], sessionId: string, ctx: RequestContext, refreshSwarm: boolean,
    deadline: number) {
    const invalidate = deps.invalidateLocalP4SubmittedReview;
    if (!invalidate) return;
    const markers = new Map<string, { workspaceDir: string; review: MekaReviewFileSubmittedP4Review }>();
    const markerKey = (workspaceDir: string, review: MekaReviewFileSubmittedP4Review) =>
      JSON.stringify([directoryKey(workspaceDir), review.changelistId, review.reviewId]);
    for (const candidate of candidates) {
      if (candidate.targetType !== 'local_p4' || !candidate.canonicalDir) continue;
      for (const { submittedReview: review } of candidate.changedFiles) {
        if (review && isP4SubmittedReview(review)) markers.set(markerKey(candidate.canonicalDir, review), { workspaceDir: candidate.canonicalDir, review });
      }
    }
    if (!markers.size) return;
    const readState = <T>(work: (probe: RequestContext) => Promise<T>) => {
      const timeout = Math.min(p4StateLookupTimeout, deadline - performance.now());
      return timeout > 0 ? runApprovalPhase('scan-repo', ctx, timeout, work).catch(() => undefined) : Promise.resolve(undefined);
    };
    const terminal = new Set<string>();
    const query = new URLSearchParams({ sessionId, limit: '50' });
    const data = await readState(probe => deps.request('/api/auto-review/runs?' + query, probe));
    ctx.beforeDispatch();
    const runs = recentP4RunList.safeParse(data).data?.items.slice(0, 50).flatMap(item => {
      const run = recentP4Run.safeParse(item).data;
      if (!run || (run.targetType && run.targetType !== 'local_p4') ||
          (run.repoKey && !run.repoKey.startsWith('p4:')) || (run.originSessionId ?? run.sessionId ?? sessionId) !== sessionId) return [];
      return [run];
    }) ?? [];
    for (const [key, { workspaceDir, review }] of markers) {
      const run = runs.find(run => matchesP4Run(run, workspaceDir, review));
      if (run && terminalPsbP4Stages.has(run.pipelineStage)) terminal.add(key);
    }

    const readSwarm = deps.readLocalP4SwarmReviewState;
    const scope = deps.scopeKey();
    if (refreshSwarm && readSwarm && scope) {
      if (swarmCacheScope !== scope) {
        swarmStates.clear();
        swarmCacheScope = scope;
      }
      const reviews = new Map<string, { workspaceDir: string; reviewId: string; keys: string[] }>();
      for (const [key, { workspaceDir, review }] of markers) {
        if (terminal.has(key) || !review.reviewId) continue;
        const swarmKey = JSON.stringify([directoryKey(workspaceDir), review.reviewId]);
        const entry = reviews.get(swarmKey);
        if (entry) entry.keys.push(key);
        else reviews.set(swarmKey, { workspaceDir, reviewId: review.reviewId, keys: [key] });
      }
      if (reviews.size) await readState(probe =>
        mapWithConcurrency([...reviews], 4, async ([key, { workspaceDir, reviewId, keys }]) => {
          probe.beforeDispatch();
          let entry = swarmStates.get(key);
          if (!entry || entry.expiresAt <= Date.now()) {
            const state = await readSwarm({ workspaceDir, reviewId }, probe).catch(() => null);
            probe.beforeDispatch();
            if (!state) return;
            entry = { terminal: state.pending === false || terminalSwarmP4States.has(state.state ?? ''), expiresAt: Date.now() + swarmStateTtl };
            swarmStates.set(key, entry);
            if (swarmStates.size > 256) swarmStates.delete(swarmStates.keys().next().value!);
          }
          if (entry.terminal) for (const marker of keys) terminal.add(marker);
        }));
    }
    ctx.beforeDispatch();
    if (!terminal.size) return;
    void mapWithConcurrency([...terminal], 4, async key => {
      ctx.beforeDispatch();
      const invalidationKey = JSON.stringify([scope, key]);
      if (pendingIndexInvalidations.has(invalidationKey)) return;
      pendingIndexInvalidations.add(invalidationKey);
      const { workspaceDir, review } = markers.get(key)!;
      const changelist = Number(review.changelistId);
      try {
        await invalidate({ workspaceDir, changelist: Number.isSafeInteger(changelist) ? changelist : undefined, reviewId: review.reviewId });
      } catch {
        log.warn('review submit failed to invalidate local P4 submitted review', { errorCode: 'P4_COMMAND_FAILED' });
      } finally {
        pendingIndexInvalidations.delete(invalidationKey);
      }
    }).catch(() => undefined);
    for (const candidate of candidates) {
      const workspaceDir = candidate.canonicalDir;
      if (candidate.targetType !== 'local_p4' || !workspaceDir) continue;
      candidate.changedFiles = candidate.changedFiles.map(file => {
        const { submittedReview: review, ...pending } = file;
        return review && isP4SubmittedReview(review) && terminal.has(markerKey(workspaceDir, review)) ? pending : file;
      });
    }
  }

  async function resolveCandidates(params: CandidateRequest, ctx: RequestContext, mode: 'list' | 'diagnostics' | 'submit',
    selected: readonly RepoIdentity[] = [], filter?: { projectKey?: string },
    previouslyScanned: readonly MekaReviewCandidateRepo[] = [], verifiedOrigin?: Awaited<ReturnType<MekaReviewSubmitServiceDeps['readOrigin']>>,
    reusableScans?: ReadonlyMap<string, TimedP4Scan>) {
    const { sessionId } = params;
    const jiraKey = params.jiraKey?.trim().toUpperCase() || undefined;
    if (jiraKey && !jiraKeyPattern.test(jiraKey)) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Jira Issue 编号无效。');
    const diagnostics = mode === 'diagnostics';
    const submitting = mode === 'submit';
    const stateDeadline = performance.now() + reviewTimeouts['list-candidates'] - p4StateResponseReserve;
    const requestedProject = params.filterRemoteProjectId;
    const candidateScope = requestedProject ? 'remote' : params.scope ?? 'all';
    const localP4Only = submitting && selected.length > 0 && selected.every(row => row.targetType === 'local_p4');
    const warnings: string[] = [];
    const stage = <T>(name: CandidateStage, limit: number, work: (stageCtx: RequestContext) => Promise<T>,
      summarize: (value: T) => StageResult) => candidateStage(name, sessionId, ctx, limit, work, summarize);
    const origin = verifiedOrigin ?? await stage('collect_workspaces', diagnostics ? 650 : 2_000,
      stageCtx => deps.readOrigin(sessionId, stageCtx), () => ({ message: '已核验提审任务。' }));
    const { originScope } = origin;
    const originProject = filter?.projectKey || jiraKey?.slice(0, jiraKey.lastIndexOf('-')) || origin.projectKey?.trim().toUpperCase() || undefined;
    const boundProject = originScope.kind === 'remote_project' || originScope.kind === 'remote_mcpr_project' ? originScope.remoteProjectId : undefined;
    if ((candidateScope === 'local' && originScope.kind !== 'local_session') ||
      (requestedProject && ((options?.shared && !hasProjectGrant(sessionId, 'psb', requestedProject) && !hasProjectGrant(sessionId, 'mcpr', requestedProject)) || originScope.kind === 'remote_workspace' ||
        (boundProject && requestedProject !== boundProject)))) {
      return { deviceId: undefined, projectKey: originProject, batchId: null, candidates: [] as Candidate[], localScans: new Map<string, TimedP4Scan>(), warnings,
        wireCandidates: new Map<string, WireCandidate>(), originScope };
    }
    if (originScope.kind === 'remote_project' && options?.shared) {
      throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '个人远程项目无法通过共享任务提审。');
    }
    const source = await stage('collect_workspaces', diagnostics ? 650 : 2_000, async stageCtx => {
      const source = await deps.collectCandidateWorkspaces(sessionId, stageCtx, localP4Only ? 'local' : candidateScope, originScope);
      if (!source || source.originSessionId !== sessionId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务无法发起提审。');
      return source;
    }, source => ({ message: '本地仓库 ' + source.localCandidates.length + ' 个，关联远程工作区 ' + source.linkedRemoteWorkspaces.length + ' 个。' }))
      .catch(error => {
        if (submitting || filter || originScope.kind !== 'local_session' || (isIpcError(error) && error.code === 'MEKA_REVIEW_UNAVAILABLE')) throw error;
        warnings.push(candidateFailure('collect_workspaces', error).message);
      });
    ctx.beforeDispatch();
    const mcpr = !localP4Only && candidateScope !== 'local' && await useMcpr(originScope, ctx);
    const linked = originScope.kind === 'remote_workspace' ? (source?.linkedRemoteWorkspaces ?? []).filter(link =>
      link.workspaceId === originScope.workspaceId && link.psbSessionId === originScope.psbSessionId && link.sessionId === sessionId).slice(0, 1) : [];
    if (originScope.kind === 'remote_workspace' && !linked.length) {
      throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务的 PSB 仓库绑定不可用。');
    }
    const filterWorkspaceId = originScope.kind === 'remote_workspace' ? originScope.workspaceId : undefined;
    const linkedProjects = originScope.kind === 'local_session' && !options?.shared && !mcpr ? source?.linkedRemoteProjects ?? [] : [];
    const linkedMcpr = mcpr && originScope.kind === 'local_session' ? source?.linkedMcprProjects ?? [] : [];
    const addedProjects = (params.extraRemoteProjectIds ?? []).filter(id => !options?.shared || hasProjectGrant(sessionId, mcpr ? 'mcpr' : 'psb', id));
    const allowedPsb = new Set([...linkedProjects.map(row => row.remoteProjectId), ...addedProjects].filter(isPsbProjectId));
    const allowedMcpr = new Set([...linkedMcpr.map(row => row.remoteProjectId), ...addedProjects]);
    const allowedFilter = !options?.shared || !requestedProject || hasProjectGrant(sessionId, mcpr ? 'mcpr' : 'psb', requestedProject);
    const selectedPsb = selected.filter(row => row.targetType === 'psb_remote_git');
    const selectedMcpr = selected.filter(row => row.targetType === 'mcpr_remote_git');
    const selectedProjectIds = selectedPsb.map(projectIdOfCandidate).filter(isPsbProjectId);
    const selectedMcprIds = selectedMcpr.map(mcprProjectIdOfCandidate).filter((id): id is string => id !== undefined);
    const invalidPsb = originScope.kind === 'local_session' && selectedPsb.length > 0 &&
      (mcpr || selectedProjectIds.length !== selectedPsb.length || selectedProjectIds.some(id => !allowedPsb.has(id)));
    const invalidMcpr = selectedMcpr.length > 0 && (!mcpr || selectedMcprIds.length !== selectedMcpr.length ||
      selectedMcprIds.some(id => originScope.kind === 'remote_mcpr_project' ? id !== boundProject : !allowedMcpr.has(id)));
    const invalidPsbP4 = selected.some(row => row.targetType === 'psb_remote_p4') && originScope.kind !== 'remote_workspace';
    if (submitting && (invalidPsb || invalidMcpr || invalidPsbP4)) {
      throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已超出当前任务范围，请重新发现仓库。');
    }
    const projectIds = originScope.kind === 'remote_project' ? [originScope.remoteProjectId] :
      originScope.kind !== 'local_session' || mcpr || !allowedFilter ? [] : submitting ? [...new Set(selectedProjectIds)] :
      requestedProject ? [requestedProject].filter(isPsbProjectId) : [...allowedPsb];
    const mcprIds = !mcpr ? [] : originScope.kind === 'remote_mcpr_project' ? [originScope.remoteProjectId] :
      submitting ? [...new Set(selectedMcprIds)] : requestedProject ? (allowedFilter ? [requestedProject] : []) : [...allowedMcpr];
    const projectsInScope = new Set(projectIds);
    const locals = (originScope.kind !== 'local_session' || candidateScope === 'remote' ? [] : source?.localCandidates ?? []).slice(0, 32).filter(local => !submitting || selected.some(row =>
      row.targetType === 'local_p4' && directoryKey(row.targetKey) === directoryKey(visibleTarget({ ...row, targetKey: wireDirectory(local.canonicalDir) }))));
    const localsByDir = new Map(locals.map(row => [directoryKey(row.canonicalDir), row]));
    const scans = new Map<string, CandidateScanRow>();
    const localScans = new Map<string, TimedP4Scan>();
    const scanFailures = new Map<string, ReturnType<typeof candidateFailure>>();
    const scanning = (row: CandidateScanRow | undefined) => row?.vcsState === 'scanning';
    const scanLocal = async () => {
      const results = await Promise.allSettled(locals.map(local => {
        const cached = reusableScans?.get(directoryKey(local.canonicalDir));
        if (cached && performance.now() - cached.scannedAt < 5_000) return cached;
        const reconcile = submitting && previouslyScanned.some(candidate => candidate.canonicalDir === local.canonicalDir);
        return stage('p4_scan', diagnostics ? P4_SCAN_TIMEOUT_MS.diagnostics : reconcile ? P4_SCAN_TIMEOUT_MS.reconcile + 5_000 : P4_SCAN_TIMEOUT_MS.fast,
        async stageCtx => {
          const result = await deps.scanCandidateChanges(sessionId, [local.canonicalDir], stageCtx, {
            mode: reconcile ? 'reconcile' : 'fast', forceRefresh: !diagnostics && Boolean(params.refreshRemoteVcs),
            ...(diagnostics ? { diagnostics: true } : {}),
          });
          const row = result?.originSessionId === sessionId &&
            result.results.find(row => directoryKey(row.directory) === directoryKey(local.canonicalDir));
          if (!row) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '本地 P4 扫描未返回结果。');
          return { row, scannedAt: performance.now() };
        }, ({ row }) => {
          const failure = localScanError(row);
          return { errorCode: failure?.code,
            message: '仓库 1 个，' + (failure ? '扫描失败。' : scanning(row) ? '后台扫描中。' : '已发现 ' + row.files.length + ' 个变更。') };
        });
      }));
      results.forEach((result, index) => {
        const key = directoryKey(locals[index].canonicalDir);
        if (result.status === 'fulfilled') {
          scans.set(key, result.value.row);
          localScans.set(key, result.value);
        } else scanFailures.set(key, candidateFailure('p4_scan', result.reason));
      });
    };
    const scan = scanLocal();
    if (submitting) await scan;
    const combined = submitting && (projectIds.length > 1 || (projectIds.length > 0 && locals.length > 0));
    const filters = combined || filterWorkspaceId ? [undefined] : [
      ...(locals.length || (submitting && !projectIds.length && selected.some(row => row.targetType !== 'mcpr_remote_git')) ? [undefined] : []), ...projectIds,
    ];
    const resolveLimit = diagnostics ? 4_000 : params.refreshRemoteVcs ? 13_000 : 8_000;
    const psb = candidateScope === 'local' || !filters.length ? undefined : stage('psb_resolve', resolveLimit, async stageCtx => {
      const projectKey = originProject || readJiraSearch(await deps.request('/api/submissions/jira/issues', stageCtx), sessionId).projectKey.trim();
      if (!projectKey) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务没有可用的 Jira 项目。');
      const results = await mapWithConcurrency(filters, 4, async filterRemoteProjectId => {
        stageCtx.beforeDispatch();
        try {
          const result = readCandidates(await deps.request('/api/auto-review/candidates/resolve', stageCtx, {
            projectKey, jiraKey, originSessionId: sessionId,
            localCandidates: filterRemoteProjectId ? [] : locals.map(({ sourceKind, sessionId: sourceSessionId, canonicalDir }) => {
              const scan = submitting ? scans.get(directoryKey(canonicalDir)) : undefined;
              return { sourceKind, sessionId: sourceSessionId, canonicalDir: wireDirectory(canonicalDir),
                p4Client: scan?.p4Client, p4DepotRoot: scan?.p4DepotRoot };
            }),
            linkedRemoteWorkspaces: linked.slice(0, 32).map(({ sourceKind, sessionId, psbSessionId, workspaceId }) =>
              ({ sourceKind, sessionId, psbSessionId, workspaceId })),
            includeAccountRemoteWorkspaces: false, includeAccountRemoteProjects: combined,
            refreshRemoteVcs: Boolean(params.refreshRemoteVcs), filterWorkspaceId, filterRemoteProjectId,
          }, { 'X-Meka-Submit-Capabilities': 'psb_remote_p4' }), sessionId);
          if (result.projectKey !== projectKey || (jiraKey && result.jiraKey !== jiraKey)) throw new Error('PSB 返回的仓库列表异常，请刷新后重试。');
          const candidates = result.candidates.filter(row => {
            if (row.sourceKind === 'account_remote_project') {
              const remoteProjectId = projectIdOfCandidate(row);
              return Boolean(remoteProjectId && (filterRemoteProjectId ? remoteProjectId === filterRemoteProjectId :
                combined && projectsInScope.has(remoteProjectId)));
            }
            if (filterRemoteProjectId) return false;
            return row.targetType === 'local_p4' || Boolean(filterWorkspaceId);
          });
          return { ...result, candidates };
        } catch (error) {
          if (submitting || filter || requestedProject || filters.length === 1) throw error;
          return { batchId: null, candidates: [], warnings: [candidateFailure('psb_resolve', error).message],
            invalidCount: 0, remoteScanPending: false, openReviews: undefined };
        }
      });
      return { projectKey, batchId: results.length === 1 ? results[0].batchId : null,
        candidates: results.flatMap(result => result.candidates), warnings: [...new Set(results.flatMap(result => result.warnings))],
        openReviews: results.flatMap(result => result.openReviews ?? []),
        openReviewCoverage: new Set(results.flatMap(result => result.openReviews === undefined ? [] : result.candidates.map(repoIdentity))),
        invalidCount: results.reduce((count, result) => count + result.invalidCount, 0), remoteScanPending: results.some(result => result.remoteScanPending) };
    }, result => ({ errorCode: result.invalidCount ? 'MEKA_REVIEW_UNAVAILABLE' : undefined, message: '仓库 ' + result.candidates.length + ' 个，扫描中 ' +
      result.candidates.filter(row => row.vcsState === 'scanning').length + ' 个。' }));
    const mcprScan = !mcprIds.length ? undefined : stage('mcpr_scan', diagnostics ? 5_500 : 16_000, async stageCtx => {
      const results = await mapWithConcurrency(mcprIds, 4, async id => {
        try { return await scanMcprProject(sessionId, id, originScope, linkedMcpr, stageCtx); }
        catch (error) {
          if (submitting || requestedProject || originScope.kind === 'remote_mcpr_project') throw error;
          warnings.push(candidateFailure('mcpr_scan', error).message);
          return [];
        }
      });
      return results.flat();
    }, rows => ({ message: '远程项目仓库 ' + rows.length + ' 个。' }));
    const [, remoteResult, mcprResult] = await Promise.allSettled([scan, psb, mcprScan]);
    ctx.beforeDispatch();
    if ((submitting || filter || requestedProject) && remoteResult.status === 'rejected') throw remoteResult.reason;
    if (mcprResult.status === 'rejected') {
      if (submitting || requestedProject || originScope.kind === 'remote_mcpr_project') throw mcprResult.reason;
      warnings.push(candidateFailure('mcpr_scan', mcprResult.reason).message);
    }
    const psbFailure = remoteResult.status === 'rejected' ? candidateFailure('psb_resolve', remoteResult.reason).message : undefined;
    const resolved = remoteResult.status === 'fulfilled' ? remoteResult.value : undefined;
    warnings.push(...(resolved?.warnings ?? []).filter(warning => warning !== 'Unable to scan a local P4 workspace'));
    if (psbFailure) warnings.push(psbFailure);
    if (resolved?.invalidCount) warnings.push('[psb_resolve] 部分远程仓库返回的数据无法读取。');
    const candidates = new Map<string, Candidate>();
    const wireCandidates = new Map<string, WireCandidate>();
    const returnedLocalDirectories = new Set<string>();
    for (const row of resolved?.candidates ?? []) {
      const kind = resolveMekaReviewRepoKind(row.targetType, row.rootCheckout);
      let candidate: MekaReviewCandidateRepo = { ...row, repoKind: kind, hasChanges: row.hasChanges ?? row.changedFiles.length > 0 };
      if (row.sourceKind === 'account_remote_project') candidate.remoteProjectId = projectIdOfCandidate(row);
      if (!inOriginScope(candidate, originScope, sessionId)) continue;
      if (row.targetType === 'local_p4') {
        const key = directoryKey(row.targetKey);
        const local = localsByDir.get(key);
        if (!local) continue;
        returnedLocalDirectories.add(key);
        const scan = scans.get(key);
        const normalizeDepot = (depot: string) => depot.trim().replace(/\/+$/u, '').toLowerCase();
        const mismatch = scan?.p4DepotRoot && row.depotRoot && normalizeDepot(scan.p4DepotRoot) !== normalizeDepot(row.depotRoot);
        const failure = scanFailures.get(key) ?? localScanError(scan);
        const scanError = failure?.message ?? (mismatch ? '[p4_scan] 本地 P4 仓库与 Jira 项目不匹配。' : row.scanError);
        const changedFiles = localFiles(scan);
        candidate = { ...candidate, ...local, p4Client: scan?.p4Client ?? row.p4Client,
          depotRoot: row.depotRoot ?? scan?.p4DepotRoot, displayName: path.basename(local.canonicalDir) || row.displayName,
          scanError, scanErrorCode: failure?.code, scanErrorDetails: failure?.details, scanWarnings: scan?.warnings?.length ? [...(row.scanWarnings ?? []), ...scan.warnings] : row.scanWarnings,
          vcsState: scanning(scan) ? 'scanning' : scanError ? 'local_pending' : 'ready', hasChanges: changedFiles.length > 0, changedFiles };
      } else {
        if (row.scanError && !row.scanError.startsWith('[psb_resolve]')) candidate.scanError = '[psb_resolve] 远程仓库扫描失败。 ' + row.scanError;
        const binding = linked.find(entry => entry.workspaceId === row.workspaceId);
        const worker = linkedProjects.find(entry => entry.remoteProjectId === candidate.remoteProjectId);
        if (worker) {
          const { sourceKind, sessionId, sourceSessionIds } = worker;
          candidate = { ...candidate, sourceKind, sessionId, sourceSessionIds };
        } else if (binding) candidate = { ...candidate, sourceKind: binding.sourceKind, sessionId, sourceSessionIds: binding.sourceSessionIds };
        else candidate = { ...candidate, sessionId, sourceSessionIds: [sessionId] };
      }
      candidates.set(repoIdentity(candidate), candidate);
      wireCandidates.set(selectionIdentity(candidate), row);
    }
    for (const [key, local] of localsByDir) {
      if (returnedLocalDirectories.has(key)) continue;
      const scan = scans.get(key);
      const changedFiles = localFiles(scan);
      const failure = scanFailures.get(key) ?? localScanError(scan);
      const scanError = failure?.message ?? psbFailure ??
        (candidateScope === 'local' ? undefined : '[psb_resolve] PSB 未确认此仓库，请重试。');
      const candidate: MekaReviewCandidateRepo = {
        ...local, targetType: 'local_p4', repoKind: 'p4', targetKey: wireDirectory(local.canonicalDir),
        repoKey: candidateScope === 'local' && originProject ? 'p4:' + originProject : 'p4:unresolved:' + createHash('sha256').update(key).digest('hex'),
        displayName: path.basename(local.canonicalDir) || 'P4', p4Client: scan?.p4Client, depotRoot: scan?.p4DepotRoot,
        scanError, scanErrorCode: failure?.code, scanErrorDetails: failure?.details, scanWarnings: scan?.warnings,
        vcsState: scanning(scan) ? 'scanning' : scanError ? 'local_pending' : 'ready', hasChanges: changedFiles.length > 0, changedFiles,
      };
      candidates.set(repoIdentity(candidate), candidate);
    }
    if (mcprResult.status === 'fulfilled') {
      for (const candidate of mcprResult.value ?? []) candidates.set(repoIdentity(candidate), candidate);
    }
    const rows = [...candidates.values()];
    const projectKey = resolved?.projectKey ?? originProject;
    if (mode === 'list') {
      const needsLookup = jiraKey && rows.some(row => row.targetType !== 'psb_remote_git' && !resolved?.openReviewCoverage.has(repoIdentity(row)));
      const [additional] = await Promise.all([
        needsLookup ? fetchOpenReviews(projectKey, jiraKey, ctx, Math.min(2_500, stateDeadline - performance.now())) : [],
        refreshLocalSubmittedReviews(rows, sessionId, ctx, params.refreshRemoteVcs === true, stateDeadline),
      ]);
      const openReviews = [...resolved?.openReviews ?? [], ...additional ?? []];
      attachOpenReviews(rows, openReviews);
      if (needsLookup && !additional) {
        for (const row of rows) {
          if (row.targetType !== 'psb_remote_git' && !resolved?.openReviewCoverage.has(repoIdentity(row))) row.openReviewsUnavailable = true;
        }
      }
    }
    const remoteScanPending = rows.some(row => row.vcsState === 'scanning') || (!options?.shared && resolved?.remoteScanPending);
    return { deviceId: source?.deviceId, projectKey,
      batchId: resolved?.batchId ?? null, candidates: rows, localScans, wireCandidates, originScope, warnings, ...(remoteScanPending ? { remoteScanPending: true } : {}) };
  }

  function candidateResponse(result: Awaited<ReturnType<typeof resolveCandidates>>): MekaReviewCandidatesResponse {
    const { projectKey, batchId, warnings, candidates, remoteScanPending } = result;
    return { ...(projectKey && { projectKey }), batchId, warnings, candidates: candidates.map(visibleCandidate), ...(remoteScanPending ? { remoteScanPending } : {}) };
  }

  async function reviewPeople(ctx: RequestContext, sessionId?: string | null) {
    const raw = await deps.request('/api/people', ctx);
    ctx.beforeDispatch();
    return readPsbReviewResponse('psb_review_people', sessionId, reader => {
      const { items } = reader.require(peopleSchema, raw);
      return reader.items(items, 'items', (item, field) => {
        const person = reader.value(personSchema, item, field);
        if (!person) return;
        const metadata = reader.optionalFields(personMetadata, item as Record<string, unknown>, field);
        const disciplines = reader.items(metadata?.disciplines, field + '.disciplines', (raw, key) => reader.value(z.string(), raw, key));
        return { ...person, assignee: metadata?.assignee, ...(metadata?.swarmUsername ? { swarmUsername: metadata.swarmUsername } : {}), ...(metadata?.gitlabUsername ? { gitlabUsername: metadata.gitlabUsername } : {}), disciplines };
      });
    });
  }

  function lookupDiff(params: MekaReviewFileDiffRequest, scope: string) {
    for (const [originSessionId, list] of discovered) {
      if (list.scope !== scope) continue;
      const candidate = list.candidates.get(repoIdentity(params))?.candidate;
      if (candidate && (params.sessionId === originSessionId || (!options?.shared && candidate.sourceSessionIds.includes(params.sessionId))) &&
          candidate.changedFiles.some(file => file.path === params.filePath)) return { originSessionId, candidate };
    }
    throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '文件已不在当前提审范围内，请重新扫描。');
  }

  async function readDiff(originSessionId: string, candidate: Candidate, filePath: string, ctx: RequestContext) {
    ctx.beforeDispatch();
    const file = candidate.changedFiles.find(file => file.path === filePath);
    if (!file) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '文件已不在当前提审范围内，请重新扫描。');
    const { originScope } = await deps.readOrigin(originSessionId, ctx);
    ctx.beforeDispatch();
    if (candidate.targetType === 'mcpr_remote_git') {
      const { remoteProjectId } = await assertMcprCandidate(originSessionId, candidate, originScope, ctx);
      if (file.binary) return { diff: '', binary: true };
      return boundedDiff(await callMcpr(ctx, provider => provider.readFileDiff(remoteProjectId, filePath, candidate.submodulePath)));
    }
    assertInOriginScope(candidate, originScope, originSessionId);
    if (file.binary) return { diff: '', binary: true };
    const result = await deps.readCandidateDiff(originSessionId, candidate, filePath, ctx);
    ctx.beforeDispatch();
    return boundedDiff(result);
  }

  function readAnalysisDiff(originSessionId: string, candidate: Candidate, filePath: string, ctx: RequestContext) {
    if (!candidate.workspaceId || candidate.remoteProjectId || (candidate.targetType !== 'psb_remote_git' && candidate.targetType !== 'psb_remote_p4')) {
      return readDiff(originSessionId, candidate, filePath, ctx);
    }
    const key = candidate.workspaceId;
    const pending = (workspaceDiffReads.get(key) ?? Promise.resolve()).then(() => readDiff(originSessionId, candidate, filePath, ctx));
    const settled = pending.then(() => undefined, () => undefined);
    workspaceDiffReads.set(key, settled);
    void settled.then(() => { if (workspaceDiffReads.get(key) === settled) workspaceDiffReads.delete(key); });
    return pending;
  }

  async function listAddableRoots(params: MekaReviewListAddableReposRequest, ctx: RequestContext): Promise<{
    backend: RemoteProjectBackend | null; result: MekaReviewListAddableReposResult;
  }> {
    const { originScope } = await deps.readOrigin(params.sessionId, ctx);
    ctx.beforeDispatch();
    if (originScope.kind !== 'local_session') return { backend: null, result: { supported: false, items: [] } };
    const source = await deps.collectCandidateWorkspaces(params.sessionId, ctx, 'remote', originScope);
    ctx.beforeDispatch();
    if (source?.originSessionId !== params.sessionId) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务无法发起提审。');
    const mcpr = await useMcpr(originScope, ctx);
    const backend = mcpr ? 'mcpr' : 'psb';
    const linkedProjects = mcpr ? source.linkedMcprProjects : options?.shared ? [] : source.linkedRemoteProjects;
    const included = new Set([...(options?.shared ? [] : params.extraRemoteProjectIds ?? []), ...(linkedProjects ?? []).map(row => row.remoteProjectId)]);
    const alreadyIncluded = (id: string) => included.has(id) || hasProjectGrant(params.sessionId, backend, id);
    if (mcpr) {
      const roots = await callMcpr(ctx, provider => provider.listAddableRoots());
      return { backend, result: { supported: true, items: roots.map(root => ({ ...root, alreadyIncluded: alreadyIncluded(root.remoteProjectId),
        sourceKind: 'account_remote_project' as const })) } };
    }
    const raw = await deps.request(PSB_REMOTE_PROJECT_ROUTES.projects, ctx);
    ctx.beforeDispatch();
    const items = readPsbReviewResponse('psb_addable_repos', params.sessionId, reader => {
      const { projects } = reader.require(addableProjectsSchema, raw);
      return reader.items(projects, 'projects', (raw, field) => reader.value(addableProjectSchema, raw, field))
        .filter(project => project.state === 'ready').map(project => {
          const templateKey = project.templateKey?.trim().replace(/^gitlab:|\/+$/gu, '');
          return { remoteProjectId: project.id, displayName: project.name, branch: project.branch ?? undefined,
            repoKey: templateKey && /^[^\s\p{Cc}]+$/u.test(templateKey) ? 'gitlab:' + templateKey : undefined,
            alreadyIncluded: alreadyIncluded(project.id), sourceKind: 'account_remote_project' as const };
        });
    });
    return { backend, result: { supported: true, items } };
  }

  async function verifyAddableRoot(params: MekaReviewAddRepoRequest, ctx: RequestContext) {
    const { backend, result } = await listAddableRoots(params, ctx);
    const root = result.items.find(row => row.remoteProjectId === params.remoteProjectId);
    if (!backend || !root) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程项目已不可用，请重新选择。');
    return { backend, root };
  }

  return {
    async unshelveReview(input: MekaReviewUnshelveRequest): Promise<MekaReviewUnshelveResult> {
      const { sessionId, runId, expectedRevision, repoKey, targetKey, requestId, clNumber } = input;
      const unshelve = deps.unshelveLocalP4Review;
      if (options?.shared) requireApprovalIntent(input);
      if (!unshelve) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前设备无法恢复搁置改动。');
      const notOwned = { ok: false, errorCode: 'MEKA_REVIEW_P4_CL_NOT_OWNED' } as const;
      return withRequest('unshelve-review', requestId, async ctx => {
        const { originScope } = await deps.readOrigin(sessionId, ctx);
        if (originScope.kind !== 'local_session') return notOwned;
        const readRun = async () => {
          ctx.beforeDispatch();
          const raw = await deps.request('/api/auto-review/runs/' + encodeURIComponent(runId), ctx);
          ctx.beforeDispatch();
          const run = unshelveRunSchema.safeParse(raw).data?.run;
          const owner = deps.localReviewOwner?.();
          if (!run || run.submissionOrigin?.kind === 'psb_remote_p4' || !owner?.email || run.id !== runId || run.ownerEmail.toLowerCase() !== owner.email.trim().toLowerCase() ||
              (run.sourceDeviceId && run.sourceDeviceId !== owner.deviceId) || (run.originSessionId ?? run.sessionId) !== sessionId ||
              (expectedRevision !== undefined && run.revision !== expectedRevision) ||
              run.clNumber !== clNumber || (repoKey && repoKey !== run.repoKey) ||
              (targetKey && directoryKey(targetKey) !== directoryKey(visibleTarget(run))) || run.activeLease ||
              ['collecting', 'organizing_cl', 'local_checking', 'local_fixing', 'remote_fixing'].includes(run.pipelineStage)) return null;
          return run;
        };
        const original = await readRun();
        if (!original) return notOwned;
        if (options?.shared) await requestOwnerApproval('unshelve-review', sessionId,
          '恢复 CL #' + original.clNumber + ' 的搁置改动到本机', ctx);
        const revalidateRun = async () => {
          const latest = await readRun();
          if (!latest || JSON.stringify(latest) !== JSON.stringify(original)) {
            throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '原提审单已更新，请刷新后再恢复搁置改动。');
          }
          await deps.assertCanSubmit?.();
          ctx.beforeDispatch();
        };
        return unshelve(sessionId, original, ctx, revalidateRun);
      }, undefined, options?.shared ? SHARED_MEKA_REVIEW_UNSHELVE_TIMEOUT_MS : undefined);
    },
    diagnose: options?.collectDiagnostics && (async (input = {}) => {
      if (!options.shared || input.includeLogs !== true) return options.collectDiagnostics!(input);
      requireApprovalIntent(input);
      if (!input.sessionId) throw createMekaReviewOwnerApprovalError('MEKA_REVIEW_APPROVAL_CANCELLED');
      const sessionId = input.sessionId;
      return withRequest('diagnose', input.requestId, async ctx => {
        await requestOwnerApproval('share-diagnostic-logs', sessionId,
          '仅发送本次诊断所需的近期 Meka 运行日志，最多 80 行。日志经过脱敏，不包含源码、路径或个人凭证。', ctx);
        const report = await options.collectDiagnostics!(input, ctx.signal, true);
        ctx.beforeDispatch();
        return report;
      }, undefined, SHARED_MEKA_REVIEW_LOG_APPROVAL_TIMEOUT_MS);
    }),
    async availability({ sessionId }) {
      try {
        return await withRequest('availability', undefined, async ctx => {
          const available = deps.checkAvailability ? await deps.checkAvailability(sessionId, ctx) : Boolean(await deps.readOrigin(sessionId, ctx));
          ctx.beforeDispatch();
          return { available };
        });
      } catch (error) {
        const errorDetails = toStructuredSubmitError(error, { code: 'MEKA_REVIEW_UNAVAILABLE', layer: 'scope_policy', stage: 'discover',
          summary: '无法检查当前任务的提审权限。' });
        return { available: false, reason: errorDetails.summary, errorDetails };
      }
    },
    searchJira: params => withRequest('search-jira', params.requestId, async ctx => {
      const query = new URLSearchParams();
      if (params.query?.trim()) query.set('q', params.query.trim());
      if (params.projectKey?.trim()) query.set('projectKey', params.projectKey.trim().toUpperCase());
      const result = readJiraSearch(await deps.request('/api/submissions/jira/issues?' + query, ctx), params.sessionId);
      ctx.beforeDispatch();
      return result;
    }),
    listReviewers: params => withRequest('list-reviewers', params?.requestId, async ctx => ({
      items: await reviewPeople(ctx, params?.sessionId),
    })),
    listNativeReviewers: params => withRequest('list-reviewers', undefined, async ctx => ({
      items: await reviewPeople(ctx, params.sessionId),
    })),
    async listAddableRepos(params) {
      if (params.deviceId != null || (options?.shared && !sharedContext)) return { supported: false, items: [] };
      if (options?.shared) requireApprovalIntent(params);
      return withRequest('list-addable-repos', params.requestId, async ctx => {
        if (!options?.shared) return (await listAddableRoots(params, ctx)).result;
        if ((await deps.readOrigin(params.sessionId, ctx)).originScope.kind !== 'local_session') return { supported: false, items: [] };
        await requestOwnerApproval('list-addable-repos', params.sessionId, '查看可添加的个人远程项目列表', ctx);
        return runApprovalPhase('list-addable-repos', ctx, 15_000, async execution => (await listAddableRoots(params, execution)).result);
      }, undefined, options?.shared ? 80_000 : undefined);
    },
    async addRepo(params) {
      if (options?.shared) requireApprovalIntent(params);
      return withRequest('add-repo', params.requestId, async ctx => {
        const proposed = options?.shared ? await runApprovalPhase('add-repo', ctx, 6_000, preflight => verifyAddableRoot(params, preflight)) :
          await verifyAddableRoot(params, ctx);
        if (options?.shared) {
          const name = approvalText(proposed.root.displayName, 160);
          const repoKey = approvalText(proposed.root.repoKey ?? '', 160);
          await requestOwnerApproval('add-repo', params.sessionId, '添加远程项目 ' + name + (repoKey ? '（' + repoKey + '）' : ''), ctx);
        }
        const execute = async (execution: RequestContext) => {
          const current = options?.shared ? await verifyAddableRoot(params, execution) : proposed;
          if (current.backend !== proposed.backend || current.root.displayName !== proposed.root.displayName || current.root.repoKey !== proposed.root.repoKey) {
            throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程项目已变化，请重新选择。');
          }
          execution.beforeDispatch();
          if (options?.shared) {
            if (approvedScope !== ctx.scope) approvedExtraRemoteProjectIds.clear();
            approvedScope = ctx.scope;
            approvedExtraRemoteProjectIds.add(projectGrant(current.backend, params.remoteProjectId));
          }
          const result = await resolveCandidates({ sessionId: params.sessionId, jiraKey: params.jiraKey, scope: 'remote',
            filterRemoteProjectId: params.remoteProjectId }, execution, 'list');
          execution.beforeDispatch();
          remember(params.sessionId, ctx.scope, result.projectKey, result.candidates, params.jiraKey);
          return { ...candidateResponse(result), remoteProjectId: params.remoteProjectId };
        };
        return options?.shared ? runApprovalPhase('add-repo', ctx, 18_000, execute) : execute(ctx);
      }, undefined, options?.shared ? 85_000 : undefined);
    },
    listCandidates: (params, nativeP4Signal) => withRequest('list-candidates', params.requestId, async ctx => {
      const result = await resolveCandidates(params, ctx, 'list');
      ctx.beforeDispatch();
      remember(params.sessionId, ctx.scope, result.projectKey, result.candidates, params.jiraKey,
        nativeP4Signal && { signal: nativeP4Signal, scans: result.localScans });
      return candidateResponse(result);
    }, undefined, undefined, false, nativeP4Signal),
    scanRepo: params => withRequest('scan-repo', params.requestId, async ctx => {
      const timeout = params.mode === 'reconcile' ? p4ReconcileRequestTimeout : reviewTimeouts['scan-repo'];
      const deadline = performance.now() + timeout - p4StateResponseReserve;
      const list = discovered.get(params.sessionId);
      const identity = repoIdentity(params);
      const known = list?.scope === ctx.scope ? list.candidates.get(identity) : undefined;
      if (!known) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已变化，请重新发现仓库。');
      const previous = known.candidate;
      const origin = await deps.readOrigin(params.sessionId, ctx);
      ctx.beforeDispatch();
      assertInOriginScope(previous, origin.originScope, params.sessionId);
      let candidate: Candidate;
      if (previous.targetType === 'mcpr_remote_git') {
        const { remoteProjectId, bindings } = await assertMcprCandidate(params.sessionId, previous, origin.originScope, ctx);
        const rows = await scanMcprProject(params.sessionId, remoteProjectId, origin.originScope, bindings, ctx);
        const refreshed = rows.find(row => row.targetKey === previous.targetKey && row.submodulePath === previous.submodulePath);
        if (!refreshed) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程仓库已变化，请重新发现仓库。');
        candidate = { ...refreshed, repoKey: previous.repoKey, sourceKind: previous.sourceKind,
          sessionId: previous.sessionId, sourceSessionIds: previous.sourceSessionIds };
      } else if (previous.targetType === 'local_p4' && previous.canonicalDir) {
        const result = await deps.scanCandidateChanges(params.sessionId, [previous.canonicalDir], ctx, {
          mode: params.mode === 'reconcile' ? 'reconcile' : 'fast', forceRefresh: true,
        });
        const row = result?.originSessionId === params.sessionId &&
          result.results.find(row => directoryKey(row.directory) === directoryKey(previous.canonicalDir!));
        if (!row) throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已变化，请重新发现仓库。');
        const failure = localScanError(row);
        const changedFiles = localFiles(row);
        candidate = { ...previous, p4Client: row.p4Client, depotRoot: previous.depotRoot ?? row.p4DepotRoot,
          scanError: failure?.message, scanErrorCode: failure?.code, scanErrorDetails: failure?.details, scanWarnings: row.warnings,
          vcsState: failure ? 'local_pending' : 'ready', hasChanges: changedFiles.length > 0, changedFiles };
        await refreshLocalSubmittedReviews([candidate], params.sessionId, ctx, true, deadline);
      } else {
        const remoteProjectId = previous.remoteProjectId ?? undefined;
        const workspaceId = remoteProjectId ? undefined : previous.workspaceId ?? undefined;
        if ((previous.targetType !== 'psb_remote_git' && previous.targetType !== 'psb_remote_p4') || (!remoteProjectId && !workspaceId))
          throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程仓库已变化，请重新发现仓库。');
        if (await useMcpr(origin.originScope, ctx))
          throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '远程项目后端已变化，请重新发现仓库。');
        const result = await resolveCandidates({ sessionId: params.sessionId, jiraKey: known.jiraKey, scope: 'remote',
          refreshRemoteVcs: true, filterRemoteProjectId: remoteProjectId }, ctx, 'list', [], {
          projectKey: known.projectKey,
        }, [], origin);
        const refreshed = result.candidates.find(row => repoIdentity(row) === identity && (row.repositoryId ?? null) === (previous.repositoryId ?? null) &&
          (row.remoteProjectId ?? null) === (previous.remoteProjectId ?? null) && (row.workspaceId ?? null) === (previous.workspaceId ?? null));
        if (!refreshed) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '远程仓库扫描失败，请重试。');
        candidate = refreshed;
      }
      if (known.jiraKey && candidate.targetType !== 'psb_remote_git') {
        const reviews = await fetchOpenReviews(known.projectKey, known.jiraKey, ctx, Math.min(2_500, deadline - performance.now()));
        if (reviews) attachOpenReviews([candidate], reviews);
      }
      ctx.beforeDispatch();
      remember(params.sessionId, ctx.scope, known.projectKey, [candidate], known.jiraKey);
      return { candidate: visibleCandidate(candidate) };
    }, params.mode),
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
    async analyzeScope(params) {
      const started = performance.now();
      const trace: MekaReviewScopeTrace = { mode: 'tool-loop', rounds: [] };
      let status: Parameters<typeof recordMekaReviewScopeTrace>[3] = 'FAILED';
      const transcript = beginMekaReviewScopeTranscript({ sessionId: params.sessionId, jiraKey: params.jira.key, analysisHint: params.analysisHint });
      let result: Awaited<ReturnType<typeof analyzeMekaReviewScope>> | undefined;
      try {
        result = await withRequest('analyze-scope', params.requestId, async ctx => {
          const { originScope } = await deps.readOrigin(params.sessionId, ctx);
          ctx.beforeDispatch();
          const list = discovered.get(params.sessionId);
          const allowed = list?.scope === ctx.scope ? [...list.candidates.values()].map(row => row.candidate) : [];
          const selected = new Set(params.candidates.map(repoIdentity));
          const extras = params.extraRemoteProjectIds && new Set(params.extraRemoteProjectIds.filter(id => !options?.shared ||
            hasProjectGrant(params.sessionId, 'psb', id) || hasProjectGrant(params.sessionId, 'mcpr', id)));
          const mcpr = allowed.some(row => row.targetType === 'mcpr_remote_git') && await useMcpr(originScope, ctx);
          const sharedBindings = options?.shared && mcpr ? await currentMcprBindings(params.sessionId, originScope, ctx) : [];
          const candidates = allowed.filter(row => inOriginScope(row, originScope, params.sessionId) && selected.has(selectionIdentity(row)) &&
            (row.targetType !== 'mcpr_remote_git' || (mcpr && (!options?.shared || originScope.kind === 'remote_mcpr_project' ||
              (row.remoteProjectId && hasProjectGrant(params.sessionId, 'mcpr', row.remoteProjectId)) ||
              sharedBindings.some(binding => binding.remoteProjectId === row.remoteProjectId)))) &&
            (originScope.kind !== 'local_session' || row.sourceKind !== 'account_remote_project' || !extras ||
              (row.remoteProjectId && extras.has(row.remoteProjectId))));
          const locks = new Map(params.lockedRepos?.map(lock => [lock.targetKey, lock]));
          const lockedRepos = candidates.flatMap(candidate => {
            const lock = locks.get(visibleTarget(candidate));
            if (!lock) return [];
            const changed = new Set(candidate.changedFiles.map(file => file.path));
            return [{ ...lock, targetKey: candidate.targetKey, selectedPaths: lock.selectedPaths.filter(path => changed.has(path)) }];
          });
          const { sessionId, jira, analysisHint, priorAuthorizedPaths } = params;
          if (lockedRepos.length) {
            const textOnly = lockedRepos.filter(lock => lock.selectedPaths.length && !lock.preserveText).length;
            recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'analyze-scope-locks', sessionId, ok: true,
              message: JSON.stringify({ textOnly, skipped: lockedRepos.length - textOnly }) });
          }
          const result = await analyzeMekaReviewScope({ sessionId, jira, analysisHint, priorAuthorizedPaths, candidates, lockedRepos }, {
            ...deps.scopeAnalyzerDeps(params.sessionId, ctx),
            readCandidateFileDiff: (candidate, filePath, signal) => readAnalysisDiff(params.sessionId, candidate, filePath, {
              signal,
              beforeDispatch() { signal.throwIfAborted(); ctx.beforeDispatch(); },
            }),
          }, ctx.signal, trace, transcript);
          ctx.beforeDispatch();
          if (!options?.shared) return result;
          const targetKeys = new Map(candidates.map(row => [row.targetKey, visibleTarget(row)]));
          const errorDetails = sharedSubmitError(result.errorDetails);
          return { ...result, ...(errorDetails && { errorDetails, errorMessage: errorDetails.summary }),
            repos: result.repos.map(row => ({ ...row, targetKey: targetKeys.get(row.targetKey) ?? row.targetKey })) };
        });
        status = result.ok ? 'OK' : result.errorCode ?? 'FAILED';
        return result;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') { status = 'ABORTED'; return aborted(); }
        if (isIpcError(error) && error.code === 'MEKA_REVIEW_TIMEOUT') status = 'TIMEOUT';
        throw error;
      } finally {
        transcript.finish(trace, status, result);
        recordMekaReviewScopeTrace(trace, params.sessionId, Math.round(performance.now() - started), status);
      }
    },
    async cancel({ requestId }) {
      const request = requests.get(requestId);
      request?.abort();
      return { cancelled: Boolean(request) };
    },
    async submitBatch(input, native) {
      const exclusive = sharedContext?.collabAccessMode() === 'exclusive';
      if (exclusive) requireApprovalIntent(input);
      const params = exclusive ? structuredClone(input) : input;
      const revertP4AfterShelve = params.revertP4AfterShelve === true;
      const nativeGit = native && params.items.some(item => item.targetType === 'mcpr_remote_git' || item.targetType === 'psb_remote_git');
      const publishBudget = nativeGit ? MCPR_GIT_LONG_TIMEOUT_MS + 5_000 : 75_000;
      const requestBudget = sharedContext ? 127_000 : nativeGit ? publishBudget + 30_000 : reviewTimeouts['submit-batch'];
      const started = performance.now();
      const deadline = started + requestBudget;
      let localPublicationFailure: LocalP4PublicationFailure | undefined;
      const remainingBudget = (reserve: number, maximum: number) => Math.max(1, Math.min(maximum, deadline - performance.now() - reserve));
      const result = await withRequest('submit-batch', params.requestId, async ctx => {
        const jiraKey = params.jiraKey.trim().toUpperCase();
        if (!jiraKeyPattern.test(jiraKey)) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', 'Jira Issue 编号无效。');
        if (params.items.some(item => item.selectedPaths.length > maxSelectedFilesForTarget(item.targetType))) {
          throw createIpcError('MEKA_REVIEW_SELECTION_LIMIT', '单个仓库所选文件超过上限，请分批提审。');
        }
        const emails = [...new Set(params.reviewers?.map(email => email.trim().toLowerCase()))];
        if (!emails.length || emails.some(email => !z.email().max(254).safeParse(email).success)) {
          throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '请选择至少 1 位评审人');
        }
        const updating = params.items.some(item => item.submissionMode === 'update')
          || (Boolean(native?.updateReviewId) && params.items.some(item => item.targetType === 'psb_remote_p4'));
        const prepare = async (ctx: ReturnType<typeof context>) => {
          if (exclusive) {
            await deps.assertCanSubmit?.();
            ctx.beforeDispatch();
          }
          const allowed = new Map((await reviewPeople(ctx, params.originSessionId)).map(person => [person.email.trim().toLowerCase(), person]));
          if (emails.some(email => !allowed.has(email))) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '请选择项目人员目录中的评审人。');
          let jira;
          if (exclusive || native) {
            const query = new URLSearchParams({ q: jiraKey, projectKey: jiraKey.slice(0, jiraKey.lastIndexOf('-')) });
            jira = readJiraSearch(await deps.request('/api/submissions/jira/issues?' + query, ctx), params.originSessionId).items.find(row => row.key === jiraKey);
            ctx.beforeDispatch();
            if (!jira) throw createIpcError('MEKA_REVIEW_INVALID_INPUT', '找不到可提审的 Jira Issue。');
          }
          const cached = discovered.get(params.originSessionId);
          const snapshot = (item: RepoIdentity) => cached?.scope === ctx.scope ? cached.candidates.get(repoIdentity(item)) : undefined;
          const known = (item: RepoIdentity) => snapshot(item)?.candidate;
          const previouslyScanned = params.items.flatMap(item => {
            const row = known(item);
            return row?.targetType === 'local_p4' && row.changedFiles.some(file => file.unopened && item.selectedPaths.includes(file.path)) ? [row] : [];
          });
          native?.signal.throwIfAborted();
          const reusableScans = new Map<string, TimedP4Scan>();
          if (native && !exclusive) {
            for (const item of params.items) {
              const cached = snapshot(item);
              const preflight = cached?.p4Preflight;
              if (!cached || !preflight || preflight.signal !== native.signal) continue;
              delete cached.p4Preflight;
              if (cached.jiraKey === jiraKey && !previouslyScanned.length) reusableScans.set(directoryKey(preflight.row.directory), preflight);
            }
          }
          const { projectKey, batchId: candidateBatchId, candidates, deviceId, wireCandidates, originScope } = await resolveCandidates({ sessionId: params.originSessionId, jiraKey,
            extraRemoteProjectIds: params.extraRemoteProjectIds, refreshRemoteVcs: exclusive || (Boolean(native) && params.items.some(item => item.targetType === 'psb_remote_p4' || item.targetType === 'psb_remote_git')) }, ctx, 'submit', params.items,
            undefined, previouslyScanned, undefined, reusableScans);
          if (!projectKey) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '当前任务没有可用的 Jira 项目。');
          const batchId = candidateBatchId ?? randomUUID();
          const targets = updating ? await fetchOpenReviews(projectKey, jiraKey, ctx) : [];
          if (!targets) throw createIpcError('MEKA_REVIEW_UNAVAILABLE', '暂时无法核对原提审，请刷新后重试。');
          const byIdentity = new Map(candidates.map(row => [selectionIdentity(row), row]));
          const submitted = new Set<string>();
          const updatedRuns = new Set<string>();
          const selections = params.items.map(item => {
            const cached = known(item);
            const candidate = byIdentity.get(repoIdentity(item)) ?? (cached?.targetType === 'local_p4'
              ? candidates.find(row => row.targetType === 'local_p4' && row.canonicalDir === cached.canonicalDir) : undefined);
            const identity = candidate ? selectionIdentity(candidate) : repoIdentity(item);
            if (!candidate || submitted.has(identity) || candidate.sessionId !== item.sessionId || candidate.sourceKind !== item.sourceKind ||
                (candidate.targetType !== 'psb_remote_git' && candidate.vcsState !== 'ready')) {
              throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '提审仓库已变化，请重新扫描。');
            }
            submitted.add(identity);
            const updatingRemoteP4ByReviewId = candidate.targetType === 'psb_remote_p4' && Boolean(native?.updateReviewId) && item.submissionMode !== 'update';
            const updateTarget = item.submissionMode === 'update'
              ? targets.find(target => target.runId === item.updateRunId &&
                target.repoKey === candidate.repoKey && isMekaReviewP4TargetType(target.targetType) === isMekaReviewP4TargetType(candidate.targetType))
              : updatingRemoteP4ByReviewId
                ? targets.find(target => target.reviewId === native!.updateReviewId &&
                  target.repoKey === candidate.repoKey && isMekaReviewP4TargetType(target.targetType))
                : undefined;
            if ((item.submissionMode === 'update' || updatingRemoteP4ByReviewId) && (!updateTarget || updatedRuns.has(updateTarget.runId) ||
                (item.expectedRevision !== undefined && item.expectedRevision !== updateTarget.revision))) {
              throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '原提审已关闭、发生变更或无法核验。请刷新后重试，或切换为新建评审。');
            }
            if (updateTarget) updatedRuns.add(updateTarget.runId);
            const files = new Set(candidate.changedFiles.map(file => file.path));
            const selectedPaths = [...new Set(item.selectedPaths)];
            if (!selectedPaths.length || selectedPaths.some(file => !files.has(file))) {
              throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选文件已变化，请重新扫描。');
            }
            const selected = candidate.changedFiles.filter(file => selectedPaths.includes(file.path));
            const updateReview = native?.updateReviewId && selected.map(file => file.submittedReview).find(review =>
              review && isP4SubmittedReview(review) && review.reviewId === native.updateReviewId);
            const nativeCl = native?.changelist ?? (updateReview && isP4SubmittedReview(updateReview) ? Number(updateReview.changelistId) : undefined);
            if (candidate.targetType === 'local_p4' && native?.updateReviewId && !nativeCl) {
              throw new SubmitError(toStructuredSubmitError(undefined, { code: 'SWARM_CHANGE_REQUIRED', layer: 'swarm', stage: 'preflight',
                summary: 'Specify the pending changelist that belongs to Swarm review #' + native.updateReviewId }));
            }
            if (isMekaReviewP4TargetType(candidate.targetType) && selected.some(file => file.shelved &&
                (Number(file.changelist) !== (updateTarget?.changelist ?? nativeCl) || (!updateTarget && !native?.updateReviewId)))) {
              throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选文件属于已搁置的变更单。请选择原评审并更新。');
            }
            const outsideApprovedChangelists = (file: MekaReviewChangedFile) => file.changelist && file.changelist !== 'default' &&
              Number(file.changelist) !== updateTarget?.changelist &&
              !item.allowReopenFromChangelists?.includes(Number(file.changelist));
            if (exclusive && ((cached && selectedPaths.some(file => !cached.changedFiles.some(row => row.path === file))) ||
                candidate.scanError || candidate.vcsState !== 'ready' || candidate.workspaceBusy ||
                selected.some(file => file.conflict || file.lockedBy || file.otherLock || outsideApprovedChangelists(file)))) {
              throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选仓库或文件尚未就绪，请检查冲突、锁定或待处理的变更单。');
            }
            const itemSummary = item.submitSummary?.trim() || params.submitSummary?.trim() || undefined;
            return { candidate, identity, selectedPaths, itemSummary, item, updateTarget, nativeCl };
          });
          const fingerprint = exclusive ? JSON.stringify([jira, projectKey, deviceId, Boolean(params.revertP4AfterShelve), await mapWithConcurrency(selections, 4, async row => {
            const { candidate, identity, selectedPaths } = row;
            const { changedFiles, scanWarnings: _warnings, ...state } = candidate;
            const files = [...changedFiles].sort((left, right) => left.path.localeCompare(right.path));
            const digests = candidate.targetType === 'local_p4' ? await deps.snapshotLocalFiles?.(candidate, selectedPaths, ctx)
              : await mapWithConcurrency(selectedPaths, 2, async file => {
                const diff = await readAnalysisDiff(params.originSessionId, candidate, file, ctx);
                return [diff.binary, diff.truncated, createHash('sha256').update(diff.diff).digest('hex')];
              });
            ctx.beforeDispatch();
            const intent = [row.item.submissionMode ?? 'create', row.updateTarget?.runId, row.item.expectedRevision, row.updateTarget,
              row.item.localCheckAssignee];
            return [state, files, selectedPaths, digests, wireCandidates.get(identity), intent];
          })]) : undefined;
          return { projectKey, batchId, deviceId, wireCandidates, selections, fingerprint, originScope, jiraTitle: jira?.summary ?? params.jiraTitle };
        };
        const proposed = exclusive ? await runApprovalPhase('submit-batch', ctx, 23_000, prepare) : await prepare(ctx);
        if (exclusive) {
          const names = proposed.selections.map(({ candidate, selectedPaths, updateTarget }) => {
            const action = !updateTarget ? '新建评审' : isMekaReviewP4TargetType(updateTarget.targetType)
              ? '更新 Swarm #' + updateTarget.reviewId : '更新 MR !' + updateTarget.mergeRequestIid;
            return approvalText(candidate.displayName, 96) + '（' + selectedPaths.length + ' 个文件）' + action;
          });
          const fileCount = proposed.selections.reduce((total, row) => total + row.selectedPaths.length, 0);
          const restoresLocalFiles = revertP4AfterShelve && proposed.selections.some(({ candidate }) => candidate.targetType === 'local_p4');
          const restoresRemoteFiles = revertP4AfterShelve && proposed.selections.some(({ candidate }) => candidate.targetType === 'psb_remote_p4');
          const summary = [jiraKey + ' ' + approvalText(proposed.jiraTitle ?? '', 180),
            ...(restoresLocalFiles ? ['提审后将还原房主本地 P4 文件'] : []),
            ...(restoresRemoteFiles ? ['提审后将还原远程工作区 P4 文件'] : []),
            names.length + ' 个仓库，共 ' + fileCount + ' 个文件', names.join('、'),
            '评审人：' + emails.length + ' 位'].join('｜');
          await requestOwnerApproval('submit-batch', params.originSessionId, summary, ctx);
        }
        const execute = async (ctx: ReturnType<typeof context>) => {
          const verified = exclusive ? await runApprovalPhase('submit-batch', ctx, remainingBudget(22_000, 23_000), prepare) : proposed;
          if (verified.fingerprint !== proposed.fingerprint) {
            throw createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '审批期间 Jira 或仓库状态已变化，请重新发起提审。');
          }
          const { projectKey, batchId, deviceId, selections, jiraTitle } = verified;
          const authorEmail = deps.localReviewOwner?.().email ?? undefined;
          const titleFor = (submitSummary: string | undefined, description: string | undefined) =>
            formatMekaReviewTitle({ jiraKey, jiraTitle, submitSummary, description });
          const textFor = (submitSummary: string | undefined, description: string | undefined) =>
            formatMekaReviewText({ jiraKey, jiraTitle, submitSummary, description, reviewers: emails });
          const submitTitle = titleFor(params.submitSummary, params.items[0]?.description);
          const localReviews = new Map<string, LocalP4Publication>();
          const psbP4Reviews = new Map<string, PsbRemoteP4Publication>();
          const failedChangelists = new Map<string, number>();
          const remoteReviews = new Map<string, RemoteReviewReceipt>();
          const publishErrors = new Map<string, StructuredSubmitError>();
          const localDirectories = options?.shared ? selections.flatMap(({ candidate }) => candidate.targetType === 'local_p4'
            ? [wireDirectory(candidate.canonicalDir || candidate.targetKey).toLowerCase()] : []) : [];
          const visibleText = (value: string | undefined) => options?.shared ? sharedReceiptText(value, localDirectories) : value;
          const visibleError = (details: StructuredSubmitError | undefined) =>
            options?.shared ? sharedSubmitError(details) : details;
          const recordFailure = (phase: 'publish-mcpr' | 'publish-psb', message: string) => recordMekaReviewEvent({
            ts: new Date().toISOString(), source: 'ipc', action: phase, sessionId: params.originSessionId, ok: false, message,
            errorCode: 'MEKA_REVIEW_UNAVAILABLE',
          });
          const recordLocalPublicationFailure = (identity: string, failure: LocalP4PublicationFailure) => {
            if (publishErrors.has(identity)) return;
            publishErrors.set(identity, failure.details);
            localPublicationFailure ??= failure;
            const { message, errorCode, timedOut } = failure;
            recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'publish-local-p4',
              sessionId: params.originSessionId, ok: false, errorCode, timedOut, message });
            log.warn('review submit failed to publish local P4 review', { errorCode, message: redactMekaReviewDiagnosticText(message) });
          };
          const localSelections = selections.filter(({ candidate }) => candidate.targetType === 'local_p4');
          const psbP4Selections = selections.filter(({ candidate }) => candidate.targetType === 'psb_remote_p4');
          const psbSelections = selections.filter(({ candidate }) => candidate.targetType === 'psb_remote_git');
          const mcprProjects = new Map<string, typeof selections>();
          for (const row of selections) {
            const id = row.candidate.targetType === 'mcpr_remote_git' ? row.candidate.remoteProjectId : undefined;
            if (id) mcprProjects.set(id, [...(mcprProjects.get(id) ?? []), row]);
          }
          const work = [
            ...localSelections.map(row => async (publishCtx: RequestContext) => {
              const { candidate, item, itemSummary, selectedPaths, identity, updateTarget, nativeCl } = row;
              if (!candidate.canonicalDir || !deps.publishLocalP4Review) {
                recordLocalPublicationFailure(identity, localP4PublicationFailure(undefined));
                return;
              }
              try {
                const description = textFor(itemSummary, item.description).p4(authorEmail ?? '');
                publishCtx.beforeDispatch();
                native?.beginPublication?.();
                const publication = await deps.publishLocalP4Review(candidate, { originSessionId: params.originSessionId, sessionId: candidate.sessionId,
                  directory: candidate.canonicalDir, batchId, projectKey, jiraKey, paths: selectedPaths, depotRoot: candidate.depotRoot ?? undefined,
                  description, reviewDescription: description,
                  allowReopenFromChangelists: item.allowReopenFromChangelists,
                  ...(updateTarget ? { reuseChangelist: updateTarget.changelist, reuseMode: 'extend', existingReviewId: updateTarget.reviewId,
                    expectedRevision: updateTarget.revision } : nativeCl ? { reuseChangelist: nativeCl,
                    reuseMode: native?.updateReviewId ? 'extend' : 'exact', existingReviewId: native?.updateReviewId,
                    requireExistingReviewChangelist: Boolean(native?.updateReviewId) } : {}),
                }, publishCtx);
                publishCtx.beforeDispatch();
                if (publication.status === 'created') {
                  if (updateTarget && (publication.externalP4Review.changelist !== updateTarget.changelist ||
                      publication.externalP4Review.reviewId !== updateTarget.reviewId || publication.externalP4Review.reviewUrl !== updateTarget.reviewUrl)) {
                    throw new Error('P4 publication did not confirm the original review');
                  }
                  localReviews.set(identity, publication);
                }
                else {
                  failedChangelists.set(identity, publication.changelist);
                  recordLocalPublicationFailure(identity, localP4PublicationFailure(undefined, publication));
                }
              } catch (error) {
                publishCtx.beforeDispatch();
                recordLocalPublicationFailure(identity, localP4PublicationFailure(error));
              }
            }),
            ...psbP4Selections.map(row => async (publishCtx: RequestContext) => {
              const { candidate, selectedPaths, itemSummary, item, identity, updateTarget } = row;
              const p4Title = (titleFor(itemSummary, item.description) ?? '').trim().slice(0, 255).trim();
              const p4Description = textFor(itemSummary, item.description).p4(authorEmail ?? '');
              const workspaceKey = candidate.targetKey.startsWith('psb:') ? candidate.targetKey : candidate.workspaceId ? (candidate.workspaceId.startsWith('psb:') ? candidate.workspaceId : 'psb:' + candidate.workspaceId) : candidate.targetKey;
              try {
                publishCtx.beforeDispatch();
                native?.beginPublication?.();
                const raw = await deps.request('/api/auto-review/remote-p4/publish', publishCtx, {
                  projectKey,
                  workspaceId: workspaceKey,
                  repoKey: candidate.repoKey,
                  ...(candidate.repositoryId ? { repositoryId: candidate.repositoryId } : {}),
                  selectedPaths,
                  ...(p4Title ? { submitTitle: p4Title } : {}),
                  submitDescription: p4Description,
                  jiraKey,
                  ...(jiraTitle ? { jiraTitle: jiraTitle.slice(0, 255) } : {}),
                  ...(itemSummary ? { submitSummary: itemSummary.slice(0, 255) } : {}),
                  reviewers: emails.slice(0, 50),
                  submissionId: batchId + '_' + createHash('sha256').update(identity).digest('hex').slice(0, 24),
                  ...(updateTarget ? {
                    updateRunId: updateTarget.runId,
                    ...(updateTarget.reviewId ? { updateReviewId: Number(updateTarget.reviewId) } : {}),
                  } : native?.updateReviewId && Number.isSafeInteger(Number(native.updateReviewId)) ? {
                    updateReviewId: Number(native.updateReviewId),
                  } : {}),
                  ...(item.allowReopenFromChangelists?.length ? { allowReopenFromChangelists: item.allowReopenFromChangelists } : {}),
                  ...(revertP4AfterShelve !== undefined ? { revertAfterShelve: revertP4AfterShelve } : {}),
                });
                const parsed = psbRemoteP4PublishReceiptSchema.safeParse(raw);
                if (!parsed.success || !receiptUrl(parsed.data.externalP4Review.reviewUrl) ||
                    (updateTarget && (parsed.data.externalP4Review.changelist !== updateTarget.changelist ||
                      parsed.data.externalP4Review.reviewId !== updateTarget.reviewId ||
                      parsed.data.externalP4Review.reviewUrl !== updateTarget.reviewUrl))) {
                  throw new Error('Invalid PSB remote P4 publication receipt');
                }
                psbP4Reviews.set(identity, parsed.data);
              } catch (error) {
                const existing = toStructuredSubmitError(error, {
                  code: 'PSB_REMOTE_P4_PUBLISH_FAILED', layer: 'psb', stage: 'publish',
                  summary: 'PSB 未返回可核对的远程 P4 Swarm 评审回执。', recoveryStrategy: 'readonly_reconcile',
                });
                const details = isPsbRemoteP4PublishRouteMissing(existing)
                  ? toStructuredSubmitError(undefined, {
                    code: 'PSB_REMOTE_P4_PUBLISH_UNSUPPORTED', layer: 'psb', stage: 'publish',
                    summary: '当前 PSB 服务端版本尚未支持远程工作区 P4 提审，请升级 PSB 服务端。',
                    cause: existing.cause, recoveryStrategy: 'user_action',
                  })
                  : existing.cause?.httpStatus === 409 && existing.code === 'UNSUPPORTED'
                    ? toStructuredSubmitError(undefined, {
                      code: 'PSB_REMOTE_P4_UNSUPPORTED', layer: 'psb', stage: 'publish',
                      summary: existing.summary, cause: existing.cause, recoveryStrategy: 'user_action',
                    })
                    : existing.cause?.httpStatus === 409 && existing.code === 'P4_FILE_LOCKED'
                      ? toStructuredSubmitError(undefined, {
                        code: 'P4_FILE_LOCKED', layer: 'psb', stage: 'publish',
                        summary: existing.summary, cause: existing.cause, recoveryStrategy: 'user_action',
                      })
                      : existing.cause?.httpStatus === 503 && existing.cause?.upstreamCode === 'P4_REVIEW_CREATE_OUTCOME_UNKNOWN'
                        ? toStructuredSubmitError(undefined, {
                          code: 'P4_REVIEW_CREATE_OUTCOME_UNKNOWN', layer: 'psb', stage: 'publish',
                          summary: existing.summary, cause: existing.cause, recoveryStrategy: 'readonly_reconcile',
                        })
                        : existing;
                publishErrors.set(identity, details);
                recordFailure('publish-psb', details.summary);
              }
            }),
            ...(psbSelections.length ? [async (publishCtx: RequestContext) => {
              const depth = (row: typeof psbSelections[number]) => psbSubmodulePath(row.candidate)?.split('/').length ?? 0;
              for (const { candidate, selectedPaths, itemSummary, item, identity, updateTarget } of [...psbSelections].sort((a, b) => depth(b) - depth(a))) {
                publishCtx.beforeDispatch();
                const gitText = textFor(itemSummary, item.description).git(authorEmail ?? '');
                const psbSubmitTitle = gitText.title.trim().slice(0, 255).trim();
                try {
                  publishCtx.beforeDispatch();
                  native?.beginPublication?.();
                  const raw = await deps.request('/api/auto-review/psb-git/publish', publishCtx, {
                    projectKey,
                    workspaceId: candidate.targetKey,
                    ...(candidate.repositoryId ? { repositoryId: candidate.repositoryId } : {}),
                    repoKey: candidate.repoKey,
                    selectedPaths,
                    ...(psbSubmitTitle ? { submitTitle: psbSubmitTitle } : {}),
                    submitDescription: gitText.description,
                    submissionId: batchId + ':' + createHash('sha256').update(identity).digest('hex').slice(0, 24),
                    ...(native?.targetBranch ? { targetBranch: native.targetBranch } : {}),
                  });
                  const parsed = psbGitPublishReceiptSchema.safeParse(raw);
                  if (!parsed.success || !parsed.data.repoKey.startsWith('gitlab:') || !receiptUrl(parsed.data.mergeRequestUrl) ||
                      (updateTarget && (parsed.data.repoKey !== updateTarget.repoKey || parsed.data.sourceBranch !== updateTarget.sourceBranch ||
                        parsed.data.mergeRequestUrl !== updateTarget.mergeRequestUrl ||
                        (updateTarget.targetBranch && parsed.data.targetBranch !== updateTarget.targetBranch)))) {
                    throw new Error('Invalid PSB Git publication receipt');
                  }
                  remoteReviews.set(identity, parsed.data);
                } catch (error) {
                  const existing = toStructuredSubmitError(error, {
                    code: 'PSB_GIT_PUBLISH_FAILED', layer: 'psb', stage: 'publish',
                    summary: 'PSB 未返回可核对的合并请求。', recoveryStrategy: 'readonly_reconcile',
                  });
                  const details = isPsbGitPublishRouteMissing(existing)
                    ? toStructuredSubmitError(undefined, {
                      code: 'PSB_GIT_PUBLISH_UNSUPPORTED', layer: 'psb', stage: 'publish',
                      summary: '当前 PSB 服务端版本尚未支持远程工作区 Git 提审，请升级 PSB 服务端。',
                      cause: existing.cause, recoveryStrategy: 'user_action',
                    })
                    : existing;
                  publishErrors.set(identity, details);
                  recordFailure('publish-psb', details.summary);
                }
              }
            }] : []),
            ...[...mcprProjects].map(([remoteProjectId, rows]) => async (publishCtx: RequestContext) => {
              const publishedSubmodules = new Map<string, string>();
              const depth = (row: typeof rows[number]) => row.candidate.submodulePath?.split('/').length ?? 0;
              for (const { candidate, selectedPaths, itemSummary, item, identity, updateTarget } of rows.sort((a, b) => depth(b) - depth(a))) {
                publishCtx.beforeDispatch();
                const { branch, detachedHead, targetBranch, mcprPolicy } = candidate;
                if (native?.targetBranch && !candidate.submodulePath && native.targetBranch !== targetBranch) {
                  publishErrors.set(identity, toStructuredSubmitError(undefined, { code: 'MCPR_TARGET_BRANCH_POLICY', layer: 'scope_policy', stage: 'preflight',
                    summary: 'This project is configured to open merge requests against ' + (targetBranch ?? 'its configured target branch') + '.' }));
                  continue;
                }
                const checkout = mcprPolicy && { branch, detachedHead, targetBranch, policy: mcprPolicy };
                const prefix = candidate.submodulePath ? candidate.submodulePath + '/' : '';
                const links = selectedPaths.flatMap(file => {
                  const sha = publishedSubmodules.get(prefix + file);
                  return sha ? [[file, sha] as const] : [];
                });
                try {
                  const publication: McprReviewPublishItem = { remoteProjectId, submodulePath: candidate.submodulePath, selectedPaths,
                    ...textFor(itemSummary, item.description).git(authorEmail ?? ''),
                    ...(native?.targetBranch && candidate.submodulePath ? { submoduleTargetBranch: native.targetBranch } : {}),
                    ...(updateTarget ? { branch: updateTarget.sourceBranch, existingBranch: updateTarget.sourceBranch,
                      expectedMergeRequestUrl: updateTarget.mergeRequestUrl, expectedAppendSha: updateTarget.commitSha,
                      ...(candidate.submodulePath && updateTarget.targetBranch ? { submoduleTargetBranch: updateTarget.targetBranch } : {}),
                    } : {}),
                  };
                  const publishItem = checkout ? { ...publication, checkout, ...resolveMcprPublishBranches(publication, checkout) } : publication;
                  const published = await callMcpr(publishCtx, provider => {
                    publishCtx.beforeDispatch();
                    native?.beginPublication?.();
                    return provider.publishReview([publishItem]);
                  }, links.length ? Object.fromEntries(links) : undefined);
                  const receipt = published[0];
                  if (published.length !== 1 || receipt.remoteProjectId !== remoteProjectId || receipt.submodulePath !== candidate.submodulePath ||
                      !receipt.repoKey.startsWith('gitlab:') || !receiptUrl(receipt.mergeRequestUrl) ||
                      (updateTarget && (receipt.repoKey !== updateTarget.repoKey || receipt.sourceBranch !== updateTarget.sourceBranch ||
                        receipt.mergeRequestUrl !== updateTarget.mergeRequestUrl ||
                        (updateTarget.targetBranch && receipt.targetBranch !== updateTarget.targetBranch)))) throw new Error('Invalid MCPR publication receipt');
                  remoteReviews.set(identity, receipt);
                  if (receipt.submodulePath) publishedSubmodules.set(receipt.submodulePath, receipt.commitSha.toLowerCase());
                } catch (error) {
                  const details = toStructuredSubmitError(error, { code: 'MCPR_PUBLISH_FAILED', layer: 'mcpr_runtime', stage: 'publish',
                    summary: 'MCPR 未返回可核对的合并请求。', recoveryStrategy: 'readonly_reconcile' });
                  publishErrors.set(identity, details);
                  recordFailure('publish-mcpr', details.summary);
                }
              }
            }),
          ];
          if (work.length) {
            await runApprovalPhase('submit-batch', ctx, remainingBudget(15_000, publishBudget), publishCtx =>
              mapWithConcurrency(work, 4, task => { publishCtx.beforeDispatch(); return task(publishCtx); }))
              .catch(error => {
                ctx.beforeDispatch();
                for (const { identity } of localSelections) {
                  if (!localReviews.has(identity)) recordLocalPublicationFailure(identity, localP4PublicationFailure(error));
                }
              });
          }
          ctx.beforeDispatch();
          const publishedSelections = selections.filter(({ identity }) =>
            localReviews.has(identity) || psbP4Reviews.has(identity) || remoteReviews.has(identity));
          const hasRemoteP4 = publishedSelections.some(({ candidate }) => candidate.targetType === 'psb_remote_p4');
          const hasPsbGit = publishedSelections.some(({ candidate }) => candidate.targetType === 'psb_remote_git');
          const batchCreatedByIdentity = new Map<string, { runId: string; attached: boolean; updated: boolean; pipelineStage: string }>();
          let stage2Succeeded = false;
          let usedLegacyFallback = false;
          let batchErrorDetails: StructuredSubmitError | undefined;
          if (publishedSelections.length) {
            const clipBatchText = (value: string | undefined, max = 1000) => value?.trim().slice(0, max).trim() || undefined;
            const batchJiraTitle = clipBatchText(jiraTitle);
            const batchSubmitSummary = clipBatchText(params.submitSummary);
            const batchSubmitTitle = clipBatchText(submitTitle);
            const batchItems = publishedSelections.map(({ candidate, identity, selectedPaths, itemSummary, item, updateTarget }) => {
              const local = localReviews.get(identity);
              const remoteP4 = psbP4Reviews.get(identity);
              const remote = remoteReviews.get(identity);
              const isP4 = isMekaReviewP4TargetType(candidate.targetType);
              const batchWorkspaceId = remoteP4?.submissionOrigin.workspaceId ?? candidate.workspaceId;
              const batchRepositoryId = remoteP4?.submissionOrigin.repositoryId ?? candidate.repositoryId;
              const itemDisplayName = clipBatchText(candidate.displayName);
              const clippedItemSummary = clipBatchText(itemSummary);
              return {
                idempotencyKey: batchId + ':' + createHash('sha256').update(identity).digest('hex').slice(0, 24),
                sourceKind: candidate.sourceKind,
                sessionId: candidate.sessionId,
                targetType: candidate.targetType,
                repoKey: remote?.repoKey ?? candidate.repoKey,
                targetKey: candidate.targetKey,
                selectedPaths,
                ...(batchWorkspaceId ? { workspaceId: batchWorkspaceId } : {}),
                ...(batchRepositoryId ? { repositoryId: batchRepositoryId } : {}),
                ...(updateTarget ? {
                  updateRunId: updateTarget.runId,
                  expectedRevision: item.expectedRevision ?? updateTarget.revision,
                } : {}),
                ...(item.localCheckAssignee !== undefined ? { localCheckAssignee: item.localCheckAssignee } : {}),
                ...(isP4 && item.allowReopenFromChangelists?.length ? { allowReopenFromChangelists: item.allowReopenFromChangelists } : {}),
                ...(item.description ? { description: item.description } : {}),
                ...(itemDisplayName ? { displayName: itemDisplayName } : {}),
                ...(candidate.rootCheckout !== undefined ? { rootCheckout: candidate.rootCheckout } : {}),
                ...(clippedItemSummary ? { submitSummary: clippedItemSummary } : {}),
                ...(params.autoMerge !== undefined ? { autoMerge: Boolean(params.autoMerge) } : {}),
                ...(local ? { externalP4Review: local.externalP4Review } : {}),
                ...(remoteP4 ? {
                  externalP4Review: remoteP4.externalP4Review,
                  remoteP4ReceiptToken: remoteP4.remoteP4ReceiptToken,
                } : {}),
                ...(remote ? {
                  externalReview: {
                    mergeRequestIid: remote.mergeRequestIid,
                    mergeRequestUrl: remote.mergeRequestUrl,
                    sourceBranch: remote.sourceBranch,
                    targetBranch: remote.targetBranch,
                    commitSha: remote.commitSha,
                  },
                } : {}),
              };
            });
            try {
              const rawBatch = await runApprovalPhase('submit-batch', ctx, remainingBudget(500, 15_000), batchCtx =>
                deps.request('/api/auto-review/runs/batch', batchCtx, {
                  projectKey,
                  jiraKey,
                  originSessionId: params.originSessionId,
                  batchId,
                  ...(deviceId ? { sourceDeviceId: deviceId } : {}),
                  ...(batchJiraTitle ? { jiraTitle: batchJiraTitle } : {}),
                  ...(batchSubmitSummary ? { submitSummary: batchSubmitSummary } : {}),
                  ...(batchSubmitTitle ? { submitTitle: batchSubmitTitle } : {}),
                  ...(params.autoMerge !== undefined ? { autoMerge: Boolean(params.autoMerge) } : {}),
                  reviewers: emails,
                  items: batchItems,
                }));
              const parsedBatch = batchReceiptSchema.safeParse(rawBatch);
              if (!parsedBatch.success || parsedBatch.data.batchId !== batchId) {
                throw new SubmitError(toStructuredSubmitError(undefined, {
                  code: 'PSB_RESPONSE_SCHEMA', layer: 'psb', stage: 'register_psb',
                  summary: 'PSB 批量建单返回了无效回执，请刷新看板核对。', recoveryStrategy: 'readonly_reconcile',
                }));
              }
              publishedSelections.forEach((selection, index) => {
                const expectedRepoKey = remoteReviews.get(selection.identity)?.repoKey ?? selection.candidate.repoKey;
                const match = parsedBatch.data.runs.find(entry =>
                  entry.run.targetKey === selection.candidate.targetKey && entry.run.repoKey === expectedRepoKey)
                  ?? parsedBatch.data.runs[index];
                if (match) {
                  batchCreatedByIdentity.set(selection.identity, {
                    runId: match.run.id,
                    attached: match.attached,
                    updated: match.updated ?? Boolean(selection.updateTarget),
                    pipelineStage: match.run.pipelineStage,
                  });
                }
              });
              stage2Succeeded = batchCreatedByIdentity.size === publishedSelections.length;
              if (!stage2Succeeded) {
                batchErrorDetails = toStructuredSubmitError(undefined, {
                  code: 'PSB_RESPONSE_SCHEMA', layer: 'psb', stage: 'register_psb',
                  summary: 'PSB 未返回全部已发布仓库的提审单回执，请刷新看板核对。', recoveryStrategy: 'readonly_reconcile',
                });
              } else {
                const notificationContext = context();
                try {
                  notificationContext.beforeDispatch();
                  deps.notifySubmitted(notificationContext);
                } catch {}
              }
            } catch (error) {
              const details = toStructuredSubmitError(error, {
                code: 'PSB_BATCH_CREATE_FAILED', layer: 'psb', stage: 'register_psb',
                summary: '上游评审已创建，但 PSB 提审单尚未确认同步，请刷新看板核对。',
                recoveryStrategy: 'readonly_reconcile',
              });
              if (!hasRemoteP4 && (isBatchRouteMissing(details) || (hasPsbGit && isLegacyExternalGitBatchRejection(details)))) {
                usedLegacyFallback = true;
                const ingestHints = publishedSelections.flatMap(({ candidate, identity }) => {
                  const shelf = localReviews.get(identity)?.externalP4Review;
                  if (shelf) return [sendIngestHint({ targetType: 'local_p4', projectKey, reviewId: shelf.reviewId }, ctx.scope)];
                  const remote = remoteReviews.get(identity);
                  return remote ? [sendIngestHint({
                    targetType: candidate.targetType === 'psb_remote_git' ? 'psb_remote_git' : 'mcpr_remote_git',
                    projectKey, repoKey: remote.repoKey,
                    mrIid: remote.mergeRequestIid, mrUrl: remote.mergeRequestUrl,
                  }, ctx.scope)] : [];
                });
                if (ingestHints.length) {
                  const notificationContext = context();
                  void Promise.all(ingestHints).then(() => {
                    try {
                      notificationContext.beforeDispatch();
                      deps.notifySubmitted(notificationContext);
                    } catch {}
                  });
                }
              } else {
                batchErrorDetails = details;
                recordFailure('publish-psb', details.summary);
              }
            }
          }
          const runs = await mapWithConcurrency(selections, 4, async ({ candidate, identity, selectedPaths, itemSummary, item, updateTarget }) => {
            const remote = remoteReviews.get(identity);
            const local = localReviews.get(identity);
            const remoteP4 = psbP4Reviews.get(identity);
            const shelf = local?.externalP4Review ?? remoteP4?.externalP4Review;
            const created = batchCreatedByIdentity.get(identity);
            const repoKey = remote?.repoKey ?? candidate.repoKey;
            const publishStatus = remote || shelf ? 'created' : 'failed';
            const publishErrorDetails = visibleError(publishStatus === 'failed' ? publishErrors.get(identity) ??
              toStructuredSubmitError(undefined, { code: 'REVIEW_PUBLICATION_UNCONFIRMED', layer: 'scope_policy', stage: 'publish',
                summary: '发布结束前未收到上游评审回执，请核对 Swarm 或 GitLab 后再尝试。', recoveryStrategy: 'readonly_reconcile' }) : undefined);
            const psbSyncFailed = publishStatus === 'created' && !usedLegacyFallback && !created && Boolean(batchErrorDetails);
            const psbErrorDetails = psbSyncFailed ? visibleError(batchErrorDetails) : undefined;
            let localRevert: MekaReviewLocalRevertReceipt | undefined = remoteP4?.localRevert;
            if (local?.externalP4Review && revertP4AfterShelve && (stage2Succeeded || usedLegacyFallback)) {
              const revert = local?.revertAfterShelve;
              localRevert = revert ? await runApprovalPhase('submit-batch', ctx, remainingBudget(500, 35_000), async revertCtx => {
                await deps.assertCanSubmit?.();
                revertCtx.beforeDispatch();
                return revert(revertCtx);
              }).catch(error => localRevertFailure(error).receipt)
                : localRevertFailure(new Error('The Swarm review was created but local P4 revert is unavailable.')).receipt;
              const paths = new Set(selectedPaths);
              const skippedFiles = localRevert.skippedFiles?.filter(file => paths.has(file));
              const details = localRevert.errorDetails ?? (localRevert.status === 'reverted' ? undefined :
                toStructuredSubmitError(localRevert.error, {
                  code: 'P4_REVERT_INCOMPLETE', layer: 'p4_cli', stage: 'cleanup',
                  summary: 'Swarm confirmed the review, but some selected files could not be verified for local revert.',
                  cause: { conflictingPaths: skippedFiles }, recoveryStrategy: 'readonly_reconcile',
                  suggestedActions: ['Check the pending changelist and compare the local files with the Swarm shelf before reverting.'],
                }));
              const detail = visibleText(localP4ErrorDetail(localRevert.error ?? details?.summary));
              localRevert = { ...localRevert, skippedFiles, error: detail, errorDetails: visibleError(details) };
              if (localRevert.status !== 'reverted') {
                const timedOut = ['P4_TIMEOUT', 'MEKA_REVIEW_TIMEOUT'].includes(localRevert.errorDetails?.code ?? '');
                const errorCode = timedOut ? 'MEKA_REVIEW_TIMEOUT' : 'MEKA_REVIEW_UNAVAILABLE';
                const message = redactMekaReviewDiagnosticText(detail ?? '');
                recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'revert-local-p4',
                  sessionId: params.originSessionId, ok: false, errorCode, timedOut: timedOut || undefined, message });
                log.warn('Post-shelve P4 revert did not finish', { errorCode, timedOut, detail: message, revertedCount: localRevert.revertedCount,
                  skippedCount: skippedFiles?.length ?? 0 });
              }
            }
            const cl = shelf?.changelist ?? failedChangelists.get(identity);
            return {
              runId: created?.runId ?? '', targetKey: visibleTarget(candidate), repoKey, attached: created?.attached ?? false,
              pipelineStage: created?.pipelineStage ?? (publishStatus === 'created' ? 'published' : 'publish_failed'), publishStatus,
              ...(publishErrorDetails ? { publishError: publishErrorDetails.summary, publishErrorDetails } : {}),
              ...(created ? { psbStatus: 'queued' as const } : psbSyncFailed && psbErrorDetails ? {
                psbStatus: 'failed' as const, psbError: psbErrorDetails.summary, psbErrorDetails,
              } : {}),
              targetType: candidate.targetType, repoKind: resolveMekaReviewRepoKind(candidate.targetType, candidate.rootCheckout),
              displayName: visibleText(candidate.displayName), fileCount: selectedPaths.length, updated: created?.updated ?? Boolean(updateTarget),
              files: selectedPaths.slice(0, 5).flatMap(file => visibleText(file) ?? []),
              submitSummary: visibleText(itemSummary), submitTitle: visibleText(titleFor(itemSummary, item.description)) ?? jiraKey,
              ...(cl !== undefined ? { changelistId: String(cl) } : {}),
              ...(remoteP4?.sourceChangelist !== undefined ? { sourceChangelist: remoteP4.sourceChangelist } : {}),
              ...(shelf ? { reviewId: shelf.reviewId, reviewUrl: receiptUrl(shelf.reviewUrl)?.href, shelfRevision: shelf.shelfRevision } : {}),
              ...(remote ? { mergeRequestIid: String(remote.mergeRequestIid), mergeRequestUrl: receiptUrl(remote.mergeRequestUrl)?.href,
                branch: visibleText(remote.sourceBranch), targetBranch: visibleText(remote.targetBranch), commitSha: remote.commitSha,
                diagnostics: options?.shared ? undefined : remote.diagnostics } : {}),
              ...(localRevert ? { localRevert } : {}),
              ...(remoteP4?.staleBaseFiles.length ? { staleBaseFiles: remoteP4.staleBaseFiles } : {}),
            } satisfies MekaReviewSubmitBatchRunReceipt;
          });
          const failedBatchError = !usedLegacyFallback && !stage2Succeeded ? visibleError(batchErrorDetails) : undefined;
          return { batchId, jiraKey, jiraTitle: visibleText(jiraTitle), reviewers: emails, autoMerge: Boolean(params.autoMerge),
            ...(stage2Succeeded ? { psbStatus: 'queued' as const } : failedBatchError ? {
              psbStatus: 'failed' as const, psbError: failedBatchError.summary, psbErrorDetails: failedBatchError,
            } : {}),
            submitTitle: visibleText(submitTitle) ?? jiraKey, runs };
        };
        return execute(ctx);
      }, undefined, requestBudget, exclusive, native?.signal);
      const failedRun = result.runs.find(run => run.publishStatus === 'failed');
      if (!failedRun) return result;
      const failure = localPublicationFailure ?? { errorCode: 'MEKA_REVIEW_UNAVAILABLE',
        message: redactMekaReviewDiagnosticText(failedRun.publishError ?? '未能创建评审单。', undefined, 320) };
      recordMekaReviewEvent({ ts: new Date().toISOString(), source: 'ipc', action: 'submit-batch',
        sessionId: params.originSessionId, ok: false, durationMs: Math.round(performance.now() - started), ...failure });
      return { ...result, ok: false, errorCode: failure.errorCode, timedOut: 'timedOut' in failure && failure.timedOut === true, errorDetails: failedRun.publishErrorDetails };
    },
    dispose() {
      lifecycle.abort();
      discovered.clear();
      swarmStates.clear();
      approvedExtraRemoteProjectIds.clear();
    },
  };
}
