import { SubmitError, readSubmitErrorCause, readStructuredSubmitError, redactSubmitErrorText, toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { StringDecoder } from 'node:string_decoder';
import {
  MCPR_CAPABILITY_CONTRACT_VERSION,
  type McprCallResponse,
} from '../../shared/mcpr-plugin-capability.js';
import { isP4SubmittedReview, maxSelectedFilesForTarget, MEKA_MCPR_REVIEW_DESCRIPTION_LIMIT, type MekaReviewChangedFile, type MekaReviewFileDiffResponse, type MekaReviewFileSubmittedP4Review,
  type MekaReviewFileSubmittedReview } from '../../shared/meka-review-submit.js';
import { mapWithConcurrency } from '../git-review/cappedDiff.js';
import type { MekaRouterService } from '../meka-settings/routerService.js';
import type {
  RemoteProjectReviewCandidate,
  RemoteProjectReviewProvider,
  RemoteProjectReviewPublishItem,
  RemoteProjectReviewReceipt,
  RemoteProjectReviewScan,
} from './remoteProjectReviewProvider.js';

const WORKER_ACTIVE = '请先结束该远程项目上的活跃 Worker 后再提审';
const MAX_DIFF_BYTES = 64 * 1024;
const MAX_SUBMODULES = 64;
const MAX_PREVIEW_FILES = 1000;
const SUBMIT_TYPE = /^[a-z][a-z0-9-]{0,31}$/u;
const COMMIT_SHA = /^[\da-f]{40}$/iu;

type Row = Record<string, unknown>;
type Candidate = RemoteProjectReviewCandidate<'mcpr_remote_git'>;

export interface McprReviewPublishItem extends RemoteProjectReviewPublishItem {
  jiraKey?: string;
  jiraTitle?: string;
  summary?: string;
  reviewers?: readonly string[];
  existingBranch?: string;
  expectedMergeRequestUrl?: string;
  expectedAppendSha?: string;
  requireExpectedAppendSha?: boolean;
}

export interface McprReviewSnapshot {
  files: { path: string; action: 'add' | 'edit' | 'delete'; binary: boolean; digest: string }[];
  diffStats: { addedLines: number; deletedLines: number };
}

interface McprReviewReceipt extends RemoteProjectReviewReceipt {
  snapshot?: McprReviewSnapshot;
}

export type McprGitTarget = { instanceId: string; submodulePath?: string };
export type McprGitCompareInput = McprGitTarget & { targetBranch?: string };
export type McprGitDiffInput = McprGitTarget & {
  path?: string; paths?: readonly string[]; baseRef?: string; headRef?: string; fullFile?: boolean;
  mode?: 'patch' | 'stat' | 'numstat'; ignoreWhitespace?: boolean;
};
export type McprGitExecInput = McprGitTarget & { subcommand: string; args?: readonly string[]; timeoutMs?: number };

export type McprGitExecWriteInput = McprGitExecInput & { confirmedDestructive?: boolean };

export type McprReviewProvider = Omit<RemoteProjectReviewProvider<'mcpr_remote_git'>, 'publishReview' | 'scanProjectRepos'> & {
  publishReview(items: readonly McprReviewPublishItem[]): Promise<McprReviewReceipt[]>;
  scanProjectRepos(instanceId: string, options?: { requireExactScope?: boolean }): Promise<RemoteProjectReviewScan<'mcpr_remote_git'>>;
  compare(input: McprGitCompareInput): Promise<Row>;
  fetch(input: McprGitTarget): Promise<Row>;
  diff(input: McprGitDiffInput): Promise<Row>;
  execRead(input: McprGitExecInput): Promise<Row>;
  execWrite(input: McprGitExecWriteInput): Promise<Row>;
  preview(input: McprGitTarget): Promise<Row>;
  status(input: McprGitTarget): Promise<Row>;
  readFullFileDiff?(instanceId: string, filePath: string, submodulePath?: string): Promise<MekaReviewFileDiffResponse>;
  readHeadFile?(instanceId: string, filePath: string, headSha: string, submodulePath?: string): Promise<Buffer>;
};

function record(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/u.test(value);
}

function assertInstanceId(value: string): void {
  if (!validId(value)) throw new Error('远程项目标识无效');
}

function validPath(value: unknown, maxLength = 1024): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && value === value.trim()
    && !/^(?:[a-z]:|:)|[\\\p{Cc}]/iu.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..');
}

function assertPath(path: string, maxLength?: number): void {
  if (!validPath(path, maxLength)) throw new Error('远程仓库文件路径无效');
}

function truncateText(value: string, max: number): string {
  const last = value.codePointAt(max - 1) ?? 0;
  return value.slice(0, last > 0xffff ? max - 1 : max);
}

function singleLine(value: string, max: number): string {
  return truncateText(value.replace(/[\p{Cc}\s]+/gu, ' ').trim(), max).trimEnd();
}

function multiline(value: string, max: number): string {
  const text = value.replace(/\r\n?/gu, '\n').replace(/[^\P{Cc}\n]/gu, '').trim();
  return truncateText(text, max).trimEnd();
}

function gitlabRepoKey(path: string): string | undefined {
  const parts = path.replace(/^\/+|\/+$/gu, '').replace(/\.git$/u, '').split('/');
  if (parts.length < 2 || !parts.every(part => /^[\w.-]+$/u.test(part) && part !== '.' && part !== '..')) return;
  return 'gitlab:' + parts.join('/');
}

function repoKeyFromOrigin(value: unknown): string | undefined {
  const origin = string(value);
  if (!origin) return;
  const scp = /^[^@/\s]+@[^:/\s]+:([^/].*)$/u.exec(origin);
  if (scp) return gitlabRepoKey(scp[1]);
  try {
    const url = new URL(origin);
    if (['https:', 'http:', 'ssh:'].includes(url.protocol)) return gitlabRepoKey(url.pathname);
  } catch {
  }
}

function targetKey(instanceId: string, submodulePath?: string): string {
  return 'mcpr:' + instanceId + (submodulePath ? '#' + submodulePath : '');
}

const knownChangeKinds = new Set(['added', 'modified', 'deleted', 'renamed', 'untracked', 'conflicted', 'submodule']);

function submittedReviewBranch(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 255 || value === '@' || value.startsWith('-') ||
    value.endsWith('.') || /[\s\p{Cc}\p{Cf}~^:?*\[\\]|\.\.|@\{/u.test(value)) return;
  if (value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'))) return value;
}

function positiveReviewId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[1-9]\d{0,15}$/u.test(value) && Number.isSafeInteger(Number(value)) ? value : undefined;
}

function submittedReviewMetadata(row: Row) {
  const { jiraKey, submittedAt } = row;
  return {
    ...(typeof jiraKey === 'string' && jiraKey.length <= 128 && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u.test(jiraKey) ? { jiraKey } : {}),
    ...(typeof submittedAt === 'number' && Number.isSafeInteger(submittedAt) && submittedAt > 0 ? { submittedAt } : {}),
  };
}

function readP4SubmittedReview(row: Row): MekaReviewFileSubmittedP4Review | undefined {
  const changelistId = positiveReviewId(row.changelistId);
  if (!changelistId) return;
  const reviewId = positiveReviewId(row.reviewId);
  const rawUrl = string(row.reviewUrl);
  const swarmOrigin = 'https://p4swarm.xindong.com';
  const match = rawUrl && rawUrl.length <= 2048 && !/[\\\s\p{Cc}\p{Cf}]/u.test(rawUrl) && rawUrl.startsWith(swarmOrigin)
    ? /^\/reviews\/([1-9]\d*)\/?(?:[?#].*)?$/u.exec(rawUrl.slice(swarmOrigin.length)) : undefined;
  const urlId = positiveReviewId(match?.[1]);
  const reviewUrl = urlId && (!reviewId || reviewId === urlId) ? swarmOrigin + '/reviews/' + urlId : undefined;
  const shelfRevision = string(row.shelfRevision);
  return { kind: 'p4', changelistId, ...submittedReviewMetadata(row), ...(reviewId ? { reviewId } : {}),
    ...(typeof row.psbRegistered === 'boolean' ? { psbRegistered: row.psbRegistered } : {}),
    ...(reviewUrl ? { reviewUrl } : {}), ...(shelfRevision && /^[\da-f]{64}$/iu.test(shelfRevision) ? { shelfRevision } : {}) };
}

export function readMekaReviewSubmittedReview(value: unknown): MekaReviewFileSubmittedReview | undefined {
  const row = record(value);
  if (!row) return;
  if (row.kind === 'p4') return readP4SubmittedReview(row);
  if (row.kind !== undefined && row.kind !== 'git') return;
  const branch = submittedReviewBranch(row.branch);
  const commitSha = string(row.commitSha);
  if (!branch || !commitSha || !COMMIT_SHA.test(commitSha)) return;
  const targetBranch = submittedReviewBranch(row.targetBranch);
  const rawUrl = string(row.mergeRequestUrl);
  const mergeRequest = rawUrl && /^https:\/\/[^/@\s?#]+\//iu.test(rawUrl) && !/[\\\p{Cc}\p{Cf}]/u.test(rawUrl)
    ? readMcprMergeRequestUrl(rawUrl) : undefined;
  const mergeRequestIid = mergeRequest ? String(mergeRequest.mergeRequestIid) : positiveReviewId(row.mergeRequestIid);
  return { ...(row.kind === 'git' ? { kind: row.kind } : {}), branch, commitSha: commitSha.toLowerCase(),
    ...submittedReviewMetadata(row), ...(targetBranch ? { targetBranch } : {}),
    ...(mergeRequest ? { mergeRequestUrl: mergeRequest.mergeRequestUrl } : {}), ...(mergeRequestIid ? { mergeRequestIid } : {}) };
}

function normalizeChanges(changes: unknown[], requireKnownKind = false): MekaReviewChangedFile[] {
  const files = new Map<string, MekaReviewChangedFile>();
  for (const value of changes.slice(0, MAX_PREVIEW_FILES)) {
    const row = record(value);
    if (!row || !validPath(row.path)) continue;
    const kind = row.kind;
    if (requireKnownKind && (typeof kind !== 'string' || !knownChangeKinds.has(kind))) continue;
    const index = row.indexStatus;
    const worktree = row.worktreeStatus;
    const statuses = [index, worktree];
    const conflict = kind === 'conflicted' || statuses.includes('U')
      || (index === worktree && (index === 'A' || index === 'D'));
    const submittedReview = readMekaReviewSubmittedReview(row.submittedReview);
    const reviewMetadata = submittedReview && !isP4SubmittedReview(submittedReview) ? { submittedReview } : {};
    if (kind === 'renamed' && validPath(row.originalPath) && row.originalPath !== row.path) {
      files.set(row.originalPath, { path: row.originalPath, action: 'delete', movedFile: row.path, ...reviewMetadata });
      files.set(row.path, { path: row.path, action: 'add', movedFile: row.originalPath, ...reviewMetadata });
      continue;
    }
    const action = conflict ? 'edit' : kind === 'deleted' || statuses.includes('D') ? 'delete'
      : kind === 'untracked' || kind === 'added' || statuses.includes('A') ? 'add' : 'edit';
    files.set(row.path, { path: row.path, action, ...reviewMetadata, ...(conflict ? { conflict: true } : {}) });
  }
  return [...files.values()];
}

function capabilityGuidance(code: unknown, message: unknown, fallback: string): string {
  if (code === 'session-open' || (typeof message === 'string'
    && /^Close the active Cindy remote task before\b/u.test(message))) return WORKER_ACTIVE;
  switch (code) {
    case 'AUTH_REQUIRED':
    case 'AUTH_EXPIRED':
    case 'AUTH_UNAVAILABLE': return '请重新登录 MCPRouter 后重试';
    case 'FORBIDDEN': return '当前账号无权访问该远程项目';
    case 'TIMEOUT': return '远程项目操作超时';
    case 'workspace-busy': return '远程项目正在执行其他仓库操作，请稍后重试';
    case 'branch-required': return '当前分支不是提审分支，请指定提交类型或提审分支';
    case 'append-branch-required': return '请指定现有合并请求的源分支后重试';
    case 'append-branch-missing': return '远程源分支不存在，请核对合并请求的源分支';
    case 'append-target-mismatch': return '源分支与合并请求不匹配，请核对后重试';
    case 'branch-refs-unavailable': return '无法确认远程分支，请刷新远程分支后重试';
    case 'branch-namespace-occupied':
    case 'branch-name-exhausted':
    case 'branch-already-exists': return '无法使用当前提审分支，请指定其他提审分支';
    case 'nothing-to-submit': return '所选文件没有可提交的改动';
    case 'target-missing': return '远程仓库中找不到提审目标分支，请检查项目的提审策略';
    case 'remote-ahead': return '远程分支已有更新，请同步分支后重新提审';
    case 'submodule-not-initialized': return '子模块尚未初始化，请初始化后重新扫描';
    case 'submodule-target-branch-missing': return '找不到子模块的提审目标分支，请检查子模块默认分支或指定目标分支';
    case 'submodule-dirty': return '子模块仍有未提交的改动，请先提审子模块';
    case 'submodule-commit-unpublished': return '请先提交子模块，再提交包含其引用的父仓';
    case 'submodule-push-denied': return '无法推送子模块，请检查子模块仓库的写权限';
    case 'submodule-host-not-allowed': return '子模块仓库所在的 Git 服务不允许提审，请检查项目配置';
    case 'submodule-unsupported':
    case 'submodule-nested-unsupported': return '当前远程环境不支持此子模块提审';
    case 'submodule-unregistered': return '找不到已登记的子模块，请检查仓库的子模块配置';
    default: {
      const safeReason = typeof code === 'string' && code.length <= 48 && /^[a-z]{2,16}(?:-[a-z]{2,16}){1,4}$/u.test(code)
        && !/(?:^|-)(?:token|secret|password|bearer|credential|authorization|apikey|sk|glpat|ghp)(?:-|$)/u.test(code) ? code : undefined;
      return safeReason ? fallback + '（' + safeReason + '）' : fallback;
    }
  }
}

function capabilityError(route: string, failure: Row, fallback: string, boundary: 'mcpr_gateway' | 'mcpr_runtime', traceId?: string) {
  const original = readStructuredSubmitError(failure);
  if (original) return new SubmitError(original);
  const details = record(failure.details);
  const diagnostics = record(failure.diagnostics);
  const structuredCause = readSubmitErrorCause(details);
  const rawCode = redactSubmitErrorText(failure.code, 128);
  const code = /^[A-Za-z0-9_-]+$/u.test(rawCode) ? rawCode : 'MCPR_CAPABILITY_FAILED';
  const stage: StructuredSubmitError['stage'] = route === 'git.submit' || route === 'git.exec.write' ? 'publish'
    : route === 'git.preview' || route === 'git.diff' ? 'scan' : 'preflight';
  const guidance = capabilityGuidance(code, failure.message, '');
  const summary = redactSubmitErrorText(details?.message) || redactSubmitErrorText(failure.message)
    || redactSubmitErrorText(failure.stderr) || (guidance || fallback) + ' [' + code + ']';
  const uncertain = stage === 'publish' && (boundary === 'mcpr_gateway' || /timeout|outcome.unknown/i.test(code));
  return new SubmitError(toStructuredSubmitError({ ...failure, code, message: summary }, {
    code, layer: boundary, stage, summary,
    cause: { command: route, upstreamCode: code, traceId,
      httpStatus: typeof details?.statusCode === 'number' ? details.statusCode : undefined,
      stdoutTail: redactSubmitErrorText(failure.stdout), ...structuredCause,
      stderrTail: structuredCause?.stderrTail || redactSubmitErrorText(failure.stderr) || redactSubmitErrorText(diagnostics?.rawPushStderrTail),
      remoteNotices: [...new Set([...(structuredCause?.remoteNotices ?? []),
        ...(readSubmitErrorCause(diagnostics)?.remoteNotices ?? [])])] },
    recoveryStrategy: uncertain ? 'readonly_reconcile' : 'user_action',
    suggestedActions: guidance && guidance !== summary ? [guidance] : [],
  }));
}

function submitPolicy(status: Row): RemoteProjectReviewScan['policy'] {
  const rules = record(status.policy);
  return {
    branchPrefix: string(rules?.branchPrefix),
    allowedTypes: Array.isArray(rules?.allowedTypes) ? rules.allowedTypes.filter((value): value is string =>
      typeof value === 'string' && SUBMIT_TYPE.test(value)) : [],
    targetBranch: string(rules?.targetBranch),
  };
}

function checkoutState(row: Row | undefined) {
  return { branch: string(row?.branch), detachedHead: typeof row?.detached === 'boolean' ? row.detached : undefined };
}

function submoduleTarget(row: Row | undefined): string | undefined {
  return string(record(row?.policy)?.targetBranch) || string(row?.targetBranch);
}

export function resolveMcprPublishBranches(item: Pick<RemoteProjectReviewPublishItem, 'type' | 'branch' | 'submodulePath' | 'submoduleTargetBranch'>,
  checkout: NonNullable<RemoteProjectReviewPublishItem['checkout']>) {
  const needsType = !item.type && !item.branch;
  const allowed = checkout.policy.allowedTypes;
  const type = needsType ? (allowed.includes('feature') ? 'feature' : allowed[0] ?? 'feature') : item.type;
  const submoduleTargetBranch = item.submoduleTargetBranch ?? (item.submodulePath ? checkout.targetBranch ?? undefined : undefined);
  return { ...(type ? { type } : {}), ...(submoduleTargetBranch ? { submoduleTargetBranch } : {}) };
}

function preparePublish(item: McprReviewPublishItem) {
  const { remoteProjectId: instanceId, submodulePath, submoduleTargetBranch, existingBranch, expectedMergeRequestUrl } = item;
  const branch = existingBranch ?? item.branch;
  const type = existingBranch === undefined ? item.type : undefined;
  if ((existingBranch === undefined) !== (expectedMergeRequestUrl === undefined) ||
    (existingBranch !== undefined && item.branch !== undefined && existingBranch !== item.branch)) {
    throw new Error('请同时提供原合并请求的源分支和链接');
  }
  const expected = expectedMergeRequestUrl === undefined ? undefined : readMcprMergeRequestUrl(expectedMergeRequestUrl);
  if (expectedMergeRequestUrl !== undefined && (!expected || /[?#]/u.test(expectedMergeRequestUrl))) {
    throw new Error('原合并请求链接无效');
  }
  assertInstanceId(instanceId);
  if (submodulePath !== undefined) assertPath(submodulePath, 512);
  if (submoduleTargetBranch !== undefined && !submodulePath) throw new Error('子模块目标分支缺少对应子模块');
  if (type !== undefined && !SUBMIT_TYPE.test(type)) throw new Error('提审分支类型无效');
  for (const ref of [branch, submoduleTargetBranch]) {
    if (ref !== undefined && (!ref || ref.length > 120 || /[\s\p{Cc}]/u.test(ref))) throw new Error('提审分支无效');
  }
  const paths = [...new Set(item.selectedPaths)];
  const limit = maxSelectedFilesForTarget('mcpr_remote_git');
  if (paths.length === 0 || paths.length > limit) throw new Error('每个远程仓库须选择 1 至 ' + limit + ' 个文件');
  for (const path of paths) assertPath(path);
  const title = singleLine(item.submitTitle, 255);
  if (!title) throw new Error('提审标题不能为空');
  const description = multiline(item.description ?? '', item.jiraKey ? Infinity : MEKA_MCPR_REVIEW_DESCRIPTION_LIMIT);
  if (description.length > MEKA_MCPR_REVIEW_DESCRIPTION_LIMIT) {
    throw new SubmitError(toStructuredSubmitError(undefined, {
      code: 'MCPR_REVIEW_DESCRIPTION_TOO_LONG', layer: 'scope_policy', stage: 'preflight',
      summary: 'MCPRouter accepts at most ' + MEKA_MCPR_REVIEW_DESCRIPTION_LIMIT + ' characters of review description.',
      suggestedActions: ['Shorten the change details and retry.'],
    }));
  }
  const message = item.message === undefined ? title : multiline(item.message, 4096);
  if (!message) throw new Error('提交说明不能为空');
  return {
    instanceId, paths, requireExactScope: true, title, message,
    ...(item.jiraKey ? { jiraKey: item.jiraKey } : {}),
    ...(item.jiraTitle ? { jiraTitle: item.jiraTitle } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    ...(item.reviewers?.length ? { reviewers: item.reviewers } : {}),
    ...(description ? { description } : {}),
    ...(submodulePath ? { submodulePath } : {}),
    ...(submoduleTargetBranch ? { submoduleTargetBranch } : {}),
    ...(type ? { type } : {}),
    ...(branch ? { branch } : {}),
    ...(expected ? { expectedMergeRequestUrl: expected.mergeRequestUrl } : {}),
    expectedAppendSha: undefined as string | undefined,
  };
}

export function readMcprMergeRequestUrl(rawUrl: string) {
  const url = rawUrl.length <= 2048 && rawUrl === rawUrl.trim() ? URL.parse(rawUrl) : null;
  const match = url?.pathname.match(/^\/(.+)\/-\/merge_requests\/([1-9]\d*)\/?$/u);
  const mergeRequestIid = Number(match?.[2]);
  const repoKey = match && gitlabRepoKey(match[1]);
  if (!url || url.protocol !== 'https:' || url.username || url.password || !repoKey || !Number.isSafeInteger(mergeRequestIid)) return;
  return { repoKey, mergeRequestIid, mergeRequestUrl: url.origin + url.pathname.replace(/\/$/u, '') };
}

function readDiffStats(value: unknown): McprReviewSnapshot['diffStats'] | undefined {
  const stats = record(value);
  const addedLines = stats?.addedLines;
  const deletedLines = stats?.deletedLines;
  if (typeof addedLines !== 'number' || typeof deletedLines !== 'number' ||
    !Number.isSafeInteger(addedLines) || !Number.isSafeInteger(deletedLines) || addedLines < 0 || deletedLines < 0) return;
  return { addedLines, deletedLines };
}

function readSnapshotFile(value: unknown): McprReviewSnapshot['files'][number] | undefined {
  const file = record(value);
  if (!file || !validPath(file.path) || typeof file.binary !== 'boolean' ||
    typeof file.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(file.digest) ||
    (file.action !== 'add' && file.action !== 'edit' && file.action !== 'delete')) return;
  return { path: file.path, digest: file.digest, action: file.action, binary: file.binary };
}

function readSnapshot(value: unknown, paths: readonly string[]): McprReviewSnapshot | undefined {
  const snapshot = record(value);
  const diffStats = readDiffStats(snapshot?.diffStats);
  if (!diffStats || !Array.isArray(snapshot?.files) || !snapshot.files.length || snapshot.files.length > MAX_PREVIEW_FILES ||
    snapshot.files.length !== paths.length) return;
  const allowed = new Set(paths);
  const files = new Map<string, McprReviewSnapshot['files'][number]>();
  for (const entry of snapshot.files) {
    const file = readSnapshotFile(entry);
    if (!file || !allowed.has(file.path) || files.has(file.path)) return;
    files.set(file.path, file);
  }
  return { files: [...files.values()], diffStats };
}

export function assertMcprRepushSelection(candidate: Candidate, paths: readonly string[]): void {
  const changes = new Map(candidate.changedFiles.map(file => [file.path, file]));
  const selected = new Set(paths);
  if (!paths.length || selected.size !== paths.length || candidate.vcsState !== 'ready' || candidate.workspaceBusy || candidate.truncated || paths.some(path => {
    const file = changes.get(path);
    return !file || file.conflict || !['add', 'edit', 'delete'].includes(file.action) ||
      (file.movedFile != null && (!selected.has(file.movedFile) || changes.get(file.movedFile)?.movedFile !== path));
  })) throw new Error('原合并请求的选中文件缺失、冲突或工作区状态不完整，无法重推。');
}

function parseReceipt(output: Row, input: ReturnType<typeof preparePublish>): McprReviewReceipt {
  const { instanceId, submodulePath, branch, expectedMergeRequestUrl } = input;
  const failure = expectedMergeRequestUrl !== undefined && output.pushed === true
    ? '远程分支已推送，但未返回可核验的 GitLab 合并请求。请先检查原合并请求的源分支'
    : '远程提审未返回可核验的 GitLab 合并请求，请检查远程项目的提交状态';
  if (output.status !== 'submitted') throw new Error(failure);
  const receipt = submodulePath ? record(output.submodule) : output;
  if (!receipt || (submodulePath && receipt.path !== submodulePath)) throw new Error(failure);
  const mr = record(receipt.mergeRequest);
  const sourceBranch = string(receipt.branch);
  const targetBranch = string(receipt.targetBranch);
  const commitSha = string(receipt.commitSha);
  const rawUrl = mr?.url === undefined && mr?.created === false ? expectedMergeRequestUrl : string(mr?.url);
  const identity = rawUrl && readMcprMergeRequestUrl(rawUrl);
  if (!identity || !sourceBranch || !targetBranch || !commitSha || !COMMIT_SHA.test(commitSha)) throw new Error(failure);
  if (expectedMergeRequestUrl !== undefined) {
    if (identity.mergeRequestUrl !== expectedMergeRequestUrl || sourceBranch !== branch || mr?.created === true ||
      (mr?.iid != null && String(mr.iid) !== String(identity.mergeRequestIid))) {
      throw new Error('远程提审回执与原合并请求不匹配');
    }
    const baseSha = string(output.baseSha);
    if (output.pushed !== true || output.committed !== true || !baseSha || !COMMIT_SHA.test(baseSha) ||
      (input.expectedAppendSha !== undefined && baseSha.toLowerCase() !== input.expectedAppendSha) ||
      baseSha.toLowerCase() === commitSha.toLowerCase() || (submodulePath && string(output.commitSha)?.toLowerCase() !== commitSha.toLowerCase())) {
      throw new Error('远程提审未确认原合并请求源分支的新提交');
    }
  }
  const rawSnapshot = receipt.snapshot ?? output.snapshot;
  const snapshot = expectedMergeRequestUrl ? readSnapshot(rawSnapshot, input.paths) : undefined;
  if (expectedMergeRequestUrl && rawSnapshot !== undefined && !snapshot) throw new Error('MCPRouter 未返回可核验的合并请求快照。');
  return { remoteProjectId: instanceId, ...(submodulePath ? { submodulePath } : {}), ...identity, sourceBranch, targetBranch, commitSha,
    diagnostics: record(output.diagnostics),
    ...(snapshot ? { snapshot } : {}) };
}

export function createMcprReviewProvider(router: Pick<MekaRouterService, 'callPluginCapability'>): McprReviewProvider {
  async function call(route: string, input: Row, fallback: string): Promise<Row> {
    let response: McprCallResponse;
    try {
      response = await router.callPluginCapability({
        contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION, route, input,
        scope: route === 'project-instances.list' ? 'account' : 'selected-instance',
      });
    } catch (error) {
      const original = readStructuredSubmitError(error);
      if (original) throw new SubmitError(original);
      const cause = error instanceof Error ? error : new Error(String(error));
      throw new SubmitError(toStructuredSubmitError(cause, {
        code: 'MCPR_TRANSPORT_FAILED', layer: 'mcpr_gateway',
        stage: route === 'git.submit' || route === 'git.exec.write' ? 'publish' : 'preflight',
        summary: fallback, cause: { command: route },
        recoveryStrategy: route === 'git.submit' || route === 'git.exec.write' ? 'readonly_reconcile' : 'user_action',
      }));
    }
    if (!response.ok) {
      const row = record(response)!;
      throw capabilityError(route, record(row.error) ?? row, fallback, 'mcpr_gateway', response.requestId);
    }
    const output = record(response.output);
    if (response.route !== route || response.contractVersion !== MCPR_CAPABILITY_CONTRACT_VERSION || !output) {
      throw capabilityError(route, { code: 'MCPR_INVALID_RESPONSE', message: 'Invalid MCPR response for ' + route }, fallback, 'mcpr_gateway');
    }
    if (route === 'git.exec.read' || route === 'git.exec.write') {
      if (output.executed === true) return output;
      throw capabilityError(route, { ...output, ...record(output.error) }, fallback, 'mcpr_runtime', response.requestId);
    }
    const blocked = record(output.blocked);
    const failure = record(output.error);
    if (output.status === 'blocked' || output.ok === false || blocked || failure) {
      throw capabilityError(route, { ...output, ...blocked, ...failure,
        code: failure?.code ?? blocked?.code ?? blocked?.reason ?? output.code ?? output.reason
          ?? (output.executed === true ? 'GIT_EXIT_NONZERO' : undefined),
      }, fallback, 'mcpr_runtime', response.requestId);
    }
    return output;
  }

  function callGit(route: string, input: McprGitTarget & Record<string, unknown>) {
    assertInstanceId(input.instanceId);
    if (input.submodulePath !== undefined) assertPath(input.submodulePath, 512);
    return call(route, input, 'MCPR did not complete ' + route);
  }

  function readSubmitStatus(instanceId: string) {
    return call('git.submit.status', { instanceId }, '无法读取远程项目的提审策略');
  }

  async function readFileDiff(instanceId: string, filePath: string, submodulePath?: string, fullFile = false): Promise<MekaReviewFileDiffResponse> {
    assertInstanceId(instanceId);
    assertPath(filePath);
    if (/[*?\[]/u.test(filePath)) throw new Error('远程仓库文件路径无效');
    if (submodulePath !== undefined) assertPath(submodulePath, 512);
    const failure = '无法读取远程文件差异';
    const output = await call('git.diff', { instanceId, path: filePath, ...(submodulePath ? { submodulePath } : {}),
      ...(fullFile ? { fullFile } : {}) }, failure);
    if (typeof output.diff !== 'string' || (output.path !== undefined && output.path !== filePath)) throw new Error(failure);
    if (output.binary === true || /^(?:GIT binary patch|Binary files .+ differ)\r?$/mu.test(output.diff) || output.diff.includes('\0')) {
      return { diff: '', binary: true };
    }
    const bytes = Buffer.from(output.diff);
    const truncated = bytes.length > MAX_DIFF_BYTES || output.truncated === true || /\n\[diff truncated\]\s*$/u.test(output.diff);
    const diff = bytes.length > MAX_DIFF_BYTES
      ? new StringDecoder('utf8').write(bytes.subarray(0, MAX_DIFF_BYTES)) : output.diff;
    return { diff, ...(truncated ? { truncated } : {}) };
  }

  return {
    compare: input => callGit('git.compare', input),
    fetch: input => callGit('git.fetch', input),
    diff: input => callGit('git.diff', input),
    execRead: input => callGit('git.exec.read', input),
    execWrite: input => callGit('git.exec.write', input),
    preview: input => callGit('git.preview', input),
    status: ({ instanceId }) => readSubmitStatus(instanceId),
    async listAddableRoots() {
      const failure = '无法读取 MCPRouter 远程项目列表';
      const output = await call('project-instances.list', {}, failure);
      if (!Array.isArray(output.instances)) throw new Error(failure);
      return output.instances.flatMap(value => {
        const row = record(value);
        if (!row || !validId(row.id) || row.status !== 'ready') return [];
        return [{
          remoteProjectId: row.id,
          displayName: singleLine(string(row.name) || string(row.projectName) || row.id, 200) || row.id,
          repoKey: repoKeyFromOrigin(row.repoUrl) ?? targetKey(row.id),
          branch: string(row.branch) ?? string(row.gitRef),
        }];
      });
    },

    async scanProjectRepos(instanceId, options) {
      assertInstanceId(instanceId);
      const status = await readSubmitStatus(instanceId);
      const current = record(status.current);
      const policy = submitPolicy(status);
      const modules = new Map<string, Row>();
      if (Array.isArray(status.submodules)) {
        for (const value of status.submodules.slice(0, MAX_SUBMODULES)) {
          const row = record(value);
          if (row && validPath(row.path, 512)) modules.set(row.path, row);
        }
      }
      const candidates = await mapWithConcurrency([undefined, ...modules.keys()], 4, async (submodulePath): Promise<Candidate> => {
        const module = submodulePath ? modules.get(submodulePath) : undefined;
        const rootCheckout = !submodulePath;
        const key = targetKey(instanceId, submodulePath);
        const base: Candidate = {
          targetType: 'mcpr_remote_git', repoKind: rootCheckout ? 'git_root' : 'git_submodule',
          targetKey: key, repoKey: repoKeyFromOrigin(module?.url) ?? key, remoteProjectId: instanceId,
          displayName: submodulePath ?? instanceId, rootCheckout, sourceKind: 'account_remote_project',
          ...(submodulePath ? { submodulePath } : {}),
          targetBranch: rootCheckout ? policy.targetBranch : submoduleTarget(module),
          ...checkoutState(rootCheckout ? current : module),
          changedFiles: [], hasChanges: false,
        };
        if (module?.initialized === false) return { ...base, vcsState: 'uninitialized' };
        const failure = '无法读取远程仓库改动';
        try {
          const requireExactScope = options?.requireExactScope === true;
          const preview = await call('git.preview', { instanceId, ...(submodulePath ? { submodulePath } : {}),
            ...(requireExactScope ? { requireExactScope } : {}) }, failure);
          if (!Array.isArray(preview.changes)) throw new Error(failure);
          const changedFiles = normalizeChanges(preview.changes, requireExactScope);
          const instance = record(preview.instance);
          if (requireExactScope && (preview.mekaExactScope !== (submodulePath ?? '.') || instance?.id !== instanceId ||
            !Number.isSafeInteger(preview.mekaTotal) || Number(preview.mekaTotal) < preview.changes.length)) throw new Error(failure);
          return {
            ...base,
            displayName: submodulePath ?? (singleLine(string(instance?.name) || string(instance?.projectName) || instanceId, 200) || instanceId),
            repoKey: repoKeyFromOrigin(preview.repoUrl ?? (rootCheckout ? instance?.repoUrl : undefined)) ?? base.repoKey,
            vcsState: 'ready', changedFiles, hasChanges: changedFiles.length > 0,
            behindCount: Number.isSafeInteger(preview.behind) && (preview.behind as number) >= 0 ? preview.behind as number : undefined,
            headSha: string(preview.commitSha),
            workspaceBusy: preview.workspaceBusy === true || (typeof preview.activeTurnCount === 'number' && preview.activeTurnCount > 0),
            truncated: preview.truncated === true || preview.changes.length >= MAX_PREVIEW_FILES ||
              (requireExactScope && preview.mekaTotal !== preview.changes.length),
          };
        } catch (error) {
          const scanErrorDetails = toStructuredSubmitError(error, {
            code: 'MCPR_SCAN_FAILED', layer: 'mcpr_runtime', stage: 'scan', summary: failure,
          });
          return { ...base, vcsState: 'error', scanError: scanErrorDetails.summary, scanErrorDetails };
        }
      });
      return { policy, candidates };
    },

    readFileDiff: (instanceId, filePath, submodulePath) => readFileDiff(instanceId, filePath, submodulePath),
    readFullFileDiff: (instanceId, filePath, submodulePath) => readFileDiff(instanceId, filePath, submodulePath, true),
    async readHeadFile(instanceId, filePath, headSha, submodulePath) {
      assertInstanceId(instanceId);
      assertPath(filePath);
      if (submodulePath !== undefined) assertPath(submodulePath, 512);
      const output = await call('git.read', { instanceId, path: filePath, maxBytes: 1024 * 1024,
        ...(submodulePath ? { submodulePath } : {}) }, 'Unable to read the remote Git review snapshot');
      if (output.commitSha !== headSha || output.path !== filePath || output.truncated === true ||
        typeof output.content !== 'string' || /[\0\ufffd]/u.test(output.content) ||
        Buffer.byteLength(output.content) !== output.size) throw new Error('Incomplete remote Git file evidence');
      return Buffer.from(output.content);
    },

    async publishReview(items) {
      const prepared = items.map(preparePublish);
      const keys = new Set(prepared.map(item => targetKey(item.instanceId, item.submodulePath)));
      if (keys.size !== prepared.length) throw new Error('同一个远程仓库只能提审一次');
      const statuses = new Map<string, Row>();
      for (const [index, item] of items.entries()) {
        const { instanceId, submodulePath, submoduleTargetBranch, type, branch } = prepared[index];
        let checkout = item.checkout;
        if (!checkout && ((!type && !branch) || (submodulePath && !submoduleTargetBranch))) {
          const status = statuses.get(instanceId) ?? await readSubmitStatus(instanceId);
          statuses.set(instanceId, status);
          const modules = Array.isArray(status.submodules) ? status.submodules.slice(0, MAX_SUBMODULES) : [];
          const module = submodulePath ? modules.map(record).find(row => row?.path === submodulePath) : undefined;
          checkout = { policy: submitPolicy(status), targetBranch: submoduleTarget(module),
            ...checkoutState(submodulePath ? module : record(status.current)) };
        }
        if (checkout) prepared[index] = preparePublish({ ...item, ...resolveMcprPublishBranches({ ...item, branch }, checkout) });
        const { expectedAppendSha } = item;
        if (prepared[index].expectedMergeRequestUrl && expectedAppendSha && /^[0-9a-f]{40}$/u.test(expectedAppendSha)) {
          const status = statuses.get(instanceId) ?? await readSubmitStatus(instanceId);
          statuses.set(instanceId, status);
          if (record(status.capabilities)?.expectedAppendSha === true) {
            prepared[index] = { ...prepared[index], expectedAppendSha };
          }
        }
        if (item.requireExpectedAppendSha && !prepared[index].expectedAppendSha)
          throw new Error('MCPRouter does not support guarded append');
      }
      const depth = (path?: string) => path?.split('/').length ?? 0;
      prepared.sort((a, b) => depth(b.submodulePath) - depth(a.submodulePath));
      const receipts: McprReviewReceipt[] = [];
      const publishedSubmodules = new Map<string, string>();
      for (const item of prepared) {
        const prefix = item.submodulePath ? item.submodulePath + '/' : '';
        const gitlinks = item.paths.flatMap(path => {
          const commitSha = publishedSubmodules.get(targetKey(item.instanceId, prefix + path));
          return commitSha ? [[path, commitSha] as const] : [];
        });
        const { expectedAppendSha, ...submission } = item;
        const output = await call('git.submit', { ...submission, ...(expectedAppendSha ? { expectedAppendSha } : {}),
          ...(gitlinks.length ? { submoduleGitlinks: Object.fromEntries(gitlinks) } : {}) },
          '远程提审失败，请检查远程项目的提交状态');
        const receipt = parseReceipt(output, item);
        receipts.push(receipt);
        if (item.submodulePath) publishedSubmodules.set(targetKey(item.instanceId, item.submodulePath), receipt.commitSha.toLowerCase());
      }
      return receipts;
    },
  };
}
