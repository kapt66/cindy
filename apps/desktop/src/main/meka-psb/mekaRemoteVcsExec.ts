import path from 'node:path';
import type { MekaGitExecInput, MekaP4ExecInput } from '../mcp-integrations/mekaVcsMcpCore.js';
import { relativeFile } from '../meka-p4-host/p4Guards.js';
import { spec } from '../meka-p4-host/p4AtomicRunner.js';
import type { MekaVcsChange, MekaVcsRepository, MekaVcsResult } from '../../shared/meka-workspace-vcs.js';
import type {
  PsbWorkspaceP4FileActionRequest,
  PsbWorkspaceP4FileActionResult,
  PsbWorkspaceP4QueryRequest,
  PsbWorkspaceP4QueryResult,
  PsbWorkspaceSyncRequest,
  PsbWorkspaceSyncResult,
} from '../../shared/psb-remote-workspace.js';
import { canonicalLocalCwd, execFailure, readRemoteWorkspaceRoot, redactToolOutput, requireWritableReviewWorkspace,
  runLocalWorkspaceExec, translateRemoteCwd, workspaceCommandEnv, type WorkspaceExec } from './mekaExecRuntimePort.js';

const p4Writes = new Set(['add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync', 'shelve', 'unshelve']);
const p4Previews = new Set(['reconcile', 'revert', 'sync']);
const p4RequiresChangelist = new Set(['describe', 'reopen', 'shelve', 'unshelve']);
const REMOTE_P4_FILE_ACTION_BATCH_SIZE = 32;
const REMOTE_P4_DIFF_DEFAULT_LIMIT = 20;
const REMOTE_P4_DIFF_MAX_BYTES = 256 * 1024;
const REMOTE_P4_CHANGES_MAX_PATHS = 20;
const LEGACY_P4_QUERY_TRANSIENT_CODES = new Set([
  'UNSUPPORTED',
  'UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'WORKSPACE_VCS_UNAVAILABLE',
  'PSB_WORKSPACE_VCS_UNAVAILABLE',
  'WORKSPACE_VCS_UNSUPPORTED',
  'PSB_WORKSPACE_VCS_UNSUPPORTED',
  'PSB_UNREACHABLE',
  'MEKA_VCS_UNAVAILABLE',
  'TIMEOUT',
  'UPSTREAM_TIMEOUT',
  'BAD_GATEWAY',
  'GATEWAY_TIMEOUT',
  'NETWORK_ERROR',
  'READ_FAILED',
  'CLIENT_OFFLINE',
  'INTERNAL_ERROR',
  'UNKNOWN',
]);

function canFallbackLegacyP4QueryFailure(
  response: Extract<PsbWorkspaceP4QueryResult, { readonly ok: false }>,
): boolean {
  if (response.unsupported) return true;
  if (
    typeof response.status === 'number' &&
    (response.status === 408 || response.status === 429 || response.status >= 500)
  ) {
    return true;
  }
  return LEGACY_P4_QUERY_TRANSIENT_CODES.has(response.code.trim().toUpperCase());
}

function p4FileSpec(file: string): string {
  if (['.', '...', './...'].includes(file)) return './...';
  const subtree = file.endsWith('/...');
  const name = relativeFile(subtree ? file.slice(0, -4) : file);
  return './' + spec(name) + (subtree ? '/...' : '');
}

export function buildRemoteP4Command(input: MekaP4ExecInput): string[] {
  const { subcommand, changelist, targetChangelist, preview } = input;
  const files = [...new Set(input.files?.map(p4FileSpec))];
  if (preview && !p4Previews.has(subcommand)) execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作不支持预览。');
  if (p4RequiresChangelist.has(subcommand) && !changelist) execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作需要 changelist。');
  if (targetChangelist && subcommand !== 'unshelve') execFailure('MEKA_VCS_INVALID_INPUT', 'targetChangelist 只适用于 unshelve。');
  if (p4Writes.has(subcommand) && !files.length && !(subcommand === 'reconcile' && preview)) {
    execFailure('MEKA_VCS_INVALID_INPUT', '请明确指定要操作的 Perforce 文件。');
  }
  if (subcommand === 'info') return ['info'];
  if (subcommand === 'client') return ['client', '-o'];
  if (subcommand === 'describe') return ['describe', '-s', changelist!];
  const scope = files.length ? files : ['./...'];
  if (subcommand === 'changes') return ['changes', '-m', '50', ...scope];
  if (subcommand === 'unshelve') return ['unshelve', '-s', changelist!, ...(targetChangelist ? ['-c', targetChangelist] : []), ...scope];
  const cl = changelist && (changelist !== 'default' || subcommand === 'reopen') &&
    (p4Writes.has(subcommand) || subcommand === 'opened' || subcommand === 'status') ? ['-c', changelist] : [];
  const command = subcommand === 'status' && (!files.length || files.includes('./...')) ? 'opened' : subcommand;
  return [command, ...(preview ? ['-n'] : []), ...cl, ...scope];
}

export async function executeRemoteP4(input: MekaP4ExecInput, context: {
  run: WorkspaceExec;
  workspacePath: string;
  signal: AbortSignal;
  headless: boolean;
}) {
  const args = buildRemoteP4Command(input);
  const { run, signal } = context;
  if (context.headless && p4Writes.has(input.subcommand) && !input.preview) await requireWritableReviewWorkspace(run, signal);
  const root = input.workspacePath ? await readRemoteWorkspaceRoot(run, signal) : undefined;
  const cwd = root ? translateRemoteCwd(root, context.workspacePath, input.workspacePath) : undefined;
  const result = await run({ cmd: 'p4', args, cwd: cwd === root ? undefined : cwd, timeoutMs: 60_000 }, signal);
  return { ...result, ok: result.exitCode === 0, stdout: redactToolOutput(result.stdout), stderr: redactToolOutput(result.stderr),
    ...(input.subcommand === 'status' && { scope: args[0] === 'opened' ? 'opened' : 'files' }) };
}

export interface IsolatedRemoteP4Context {
  readonly workspaceId: string;
  readonly psbSessionId: string;
  readonly workspaceRoot: string;
  readonly isIsolated: boolean;
  readonly signal: AbortSignal;
  readonly assertCurrent: () => void;
  readonly readCatalogue: () => Promise<MekaVcsResult>;
  readonly readRepository: (repositoryId: string) => Promise<MekaVcsResult>;
  readonly rescanRepository?: (repositoryId: string) => Promise<MekaVcsResult>;
  readonly readAgentFileDiff: (repositoryId: string, filePath: string) => Promise<MekaVcsResult>;
  readonly p4Query: (body: PsbWorkspaceP4QueryRequest) => Promise<PsbWorkspaceP4QueryResult>;
  readonly syncWorkspace: (body: PsbWorkspaceSyncRequest) => Promise<PsbWorkspaceSyncResult>;
  readonly p4FileAction: (body: PsbWorkspaceP4FileActionRequest) => Promise<PsbWorkspaceP4FileActionResult>;
  readonly fallbackExec?: () => Promise<unknown>;
}

function normalizePosixRoot(raw: string): string {
  const normalized = path.posix.normalize(raw.replaceAll('\\', '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/u, '') : normalized;
}

function normalizeRepoRelPath(raw: string): string {
  const cleaned = raw.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  return cleaned === '.' ? '' : cleaned;
}

function resolveRemoteP4SubDir(workspaceRoot: string, selected?: string): string {
  if (!selected) return '';
  const cleaned = selected.trim().replaceAll('\\', '/');
  if (!cleaned) return '';
  if (path.posix.isAbsolute(cleaned)) {
    const trimmedRoot = workspaceRoot.trim();
    if (!trimmedRoot) {
      execFailure('MEKA_REVIEW_SELECTION_CHANGED', '无法确认当前远程工作区根目录，请省略 workspacePath 或传入相对路径。');
    }
    const root = normalizePosixRoot(trimmedRoot);
    const target = normalizePosixRoot(cleaned);
    const rel = path.posix.relative(root, target);
    if (rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
      execFailure('MEKA_REVIEW_SELECTION_CHANGED', '指定的 workspacePath 超出当前 PSB 远程工作区根目录。');
    }
    return rel === '.' ? '' : rel;
  }
  const normalized = cleaned.replace(/^\.\//u, '').replace(/\/+$/u, '');
  if (!normalized || normalized === '.') return '';
  return relativeFile(normalized);
}

function pickP4Repository(
  repositories: readonly MekaVcsRepository[],
  subDir: string,
): { readonly repo: MekaVcsRepository; readonly repoSubDir: string } {
  const p4Repos = repositories.filter(repo => repo.kind === 'p4');
  if (!p4Repos.length) {
    execFailure('MEKA_VCS_UNAVAILABLE', '当前 PSB 远程工作区未发现可用的 P4 仓库。');
  }
  const matching = p4Repos
    .map(repo => ({ repo, rel: normalizeRepoRelPath(repo.relPath) }))
    .filter(({ rel }) => rel === '' || subDir === rel || subDir.startsWith(rel + '/'))
    .sort((left, right) => right.rel.length - left.rel.length);
  if (matching.length > 0) {
    const chosen = matching[0]!;
    const repoSubDir = chosen.rel === ''
      ? subDir
      : subDir === chosen.rel
        ? ''
        : subDir.slice(chosen.rel.length + 1);
    return { repo: chosen.repo, repoSubDir };
  }
  const rootRepo = p4Repos.find(repo => repo.rootCheckout);
  if (rootRepo && !subDir) {
    return { repo: rootRepo, repoSubDir: '' };
  }
  if (p4Repos.length === 1 && !subDir) {
    return { repo: p4Repos[0]!, repoSubDir: '' };
  }
  const choices = p4Repos.map(repo => repo.relPath || repo.label).join(', ');
  execFailure(
    'MEKA_VCS_INVALID_INPUT',
    `无法将目录 ${subDir || '.'} 匹配到唯一 P4 仓库。候选仓库：${choices}。请传入对应子目录 workspacePath。`,
  );
}

function normalizeRemoteP4PathList(
  files: readonly string[] | undefined,
  repoSubDir: string,
  allowWildcard: boolean,
): string[] | undefined {
  if (!files) return undefined;
  const result: string[] = [];
  for (const raw of files) {
    const trimmed = raw.trim().replaceAll('\\', '/');
    if (['.', '...', './...'].includes(trimmed)) {
      if (!allowWildcard) {
        execFailure('MEKA_VCS_INVALID_INPUT', '此操作需要明确指定文件路径，不接受整仓通配符。');
      }
      result.push(repoSubDir ? repoSubDir + '/...' : '...');
      continue;
    }
    const subtree = trimmed.endsWith('/...');
    if (subtree && !allowWildcard) {
      execFailure('MEKA_VCS_INVALID_INPUT', '此操作需要明确指定文件路径，不接受目录通配符 /...。');
    }
    const body = relativeFile(subtree ? trimmed.slice(0, -4) : trimmed);
    const alreadyScoped = !repoSubDir || body === repoSubDir || body.startsWith(repoSubDir + '/');
    const resolved = alreadyScoped ? body : repoSubDir + '/' + body;
    result.push(subtree ? resolved + '/...' : resolved);
  }
  return [...new Set(result)];
}

function matchesRemoteP4Scope(
  rawPath: string,
  repoSubDir: string,
  scopedFiles: readonly string[] | undefined,
): boolean {
  const normalized = rawPath.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (scopedFiles && scopedFiles.length > 0) {
    return scopedFiles.some(entry => {
      if (entry === '...') return true;
      if (entry.endsWith('/...')) {
        const prefix = entry.slice(0, -4);
        return normalized === prefix || normalized.startsWith(prefix + '/');
      }
      return normalized === entry;
    });
  }
  if (!repoSubDir) return true;
  return normalized === repoSubDir || normalized.startsWith(repoSubDir + '/');
}

function toChangeRecord(change: MekaVcsChange) {
  return {
    path: redactToolOutput(change.path),
    action: change.action,
    ...(change.code ? { code: change.code } : {}),
    ...(change.kind ? { kind: change.kind } : {}),
    ...(change.previousPath ? { previousPath: redactToolOutput(change.previousPath) } : {}),
    changelist: 'default',
  };
}

function toChangesQueryPaths(repoSubDir: string, scopedFiles: readonly string[] | undefined): string[] {
  const source = scopedFiles?.length ? scopedFiles : repoSubDir ? [repoSubDir] : [];
  const cleaned = [...new Set(
    source
      .filter(entry => !['.', '...', './...'].includes(entry))
      .map(entry => (entry.endsWith('/...') ? entry.slice(0, -4) : entry))
      .filter(Boolean),
  )];
  if (cleaned.length > REMOTE_P4_CHANGES_MAX_PATHS) {
    execFailure(
      'MEKA_VCS_INVALID_INPUT',
      `changes 查询最多支持 ${String(REMOTE_P4_CHANGES_MAX_PATHS)} 条路径，当前传入 ${String(cleaned.length)} 条，请合并为更上层目录后重试。`,
    );
  }
  return cleaned;
}

function countUnifiedDiffLines(diffText: string): { addedLines: number; deletedLines: number } {
  let addedLines = 0;
  let deletedLines = 0;
  for (const line of diffText.split(/\r?\n/u)) {
    if (line.startsWith('+') && !line.startsWith('+++')) addedLines += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) deletedLines += 1;
  }
  return { addedLines, deletedLines };
}

function chunkPaths(paths: readonly string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += size) {
    chunks.push(paths.slice(i, i + size));
  }
  return chunks;
}

function formatSyncSummaryResponse(result: PsbWorkspaceSyncResult, extraNote?: string) {
  if (result.ok && result.inProgress) {
    const text = redactToolOutput(result.messageZh);
    return {
      ok: true,
      exitCode: 0,
      inProgress: true,
      operationId: result.operationId,
      phase: result.phase,
      syncedFileCount: result.syncedFileCount,
      totalFiles: result.totalFiles,
      syncedBytes: result.syncedBytes,
      totalBytes: result.totalBytes,
      messageZh: text,
      stdout: text,
      stderr: '',
    };
  }
  if (result.ok && !result.inProgress) {
    const summaryZh = redactToolOutput(extraNote ? `${result.summaryZh} ${extraNote}` : result.summaryZh);
    return {
      ok: true,
      exitCode: 0,
      inProgress: false,
      operationId: result.operationId,
      syncState: result.syncState,
      ...(result.effectiveP4Revision !== undefined ? { effectiveP4Revision: result.effectiveP4Revision } : {}),
      ...(result.effectiveGitRevisions !== undefined ? { effectiveGitRevisions: result.effectiveGitRevisions } : {}),
      ...(result.syncedFileCount !== undefined ? { syncedFileCount: result.syncedFileCount } : {}),
      ...(result.syncedBytes !== undefined ? { syncedBytes: result.syncedBytes } : {}),
      ...(result.skippedDirtyFiles !== undefined ? { skippedDirtyFiles: result.skippedDirtyFiles } : {}),
      ...(result.warningZh !== undefined ? { warningZh: result.warningZh ? redactToolOutput(result.warningZh) : null } : {}),
      ...(result.gitResults !== undefined ? { gitResults: result.gitResults } : {}),
      summaryZh,
      stdout: summaryZh,
      stderr: '',
    };
  }
  const message = redactToolOutput(result.message);
  return {
    ok: false,
    exitCode: 1,
    code: result.code,
    message,
    ...(result.operationId ? { operationId: result.operationId } : {}),
    ...(result.syncState ? { syncState: result.syncState } : {}),
    ...(result.warningZh !== undefined ? { warningZh: result.warningZh ? redactToolOutput(result.warningZh) : null } : {}),
    ...(result.gitResults !== undefined ? { gitResults: result.gitResults } : {}),
    stdout: '',
    stderr: message,
  };
}

export function formatRemoteGitSyncResult(result: PsbWorkspaceSyncResult) {
  return { executed: true, ...formatSyncSummaryResponse(result) };
}

export async function executeIsolatedRemoteP4(
  input: MekaP4ExecInput,
  context: IsolatedRemoteP4Context,
): Promise<unknown> {
  const { subcommand, changelist, targetChangelist, preview } = input;
  if (preview && !p4Previews.has(subcommand)) {
    execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作不支持预览。');
  }
  if (p4RequiresChangelist.has(subcommand) && !changelist) {
    execFailure('MEKA_VCS_INVALID_INPUT', '此 Perforce 操作需要 changelist。');
  }
  if (targetChangelist && subcommand !== 'unshelve') {
    execFailure('MEKA_VCS_INVALID_INPUT', 'targetChangelist 只适用于 unshelve。');
  }

  const subDir = resolveRemoteP4SubDir(context.workspaceRoot, input.workspacePath);
  const canFallback = !context.isIsolated && context.fallbackExec !== undefined;
  const hasNumberedChangelist = Boolean(
    changelist && changelist.trim().toLowerCase() !== 'default',
  );
  if (canFallback && hasNumberedChangelist && subcommand !== 'describe') {
    return context.fallbackExec!();
  }
  const isLegacyFallbackReadKind = (kind: MekaVcsResult['kind']): boolean =>
    kind === 'mekaReadUnsupported' || kind === 'readFailed' || kind === 'unavailable';

  const ensureCatalogue = async (): Promise<
    { readonly kind: 'fallback'; readonly value: unknown } | { readonly kind: 'ready'; readonly repo: MekaVcsRepository; readonly repoSubDir: string }
  > => {
    context.signal.throwIfAborted();
    context.assertCurrent();
    const catalogue = await context.readCatalogue();
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (catalogue.kind === 'mekaReadUnsupported') {
      if (canFallback) return { kind: 'fallback', value: await context.fallbackExec!() };
      execFailure('MEKA_VCS_UNAVAILABLE', '当前 PSB 服务端暂不支持隔离工作区 P4 控制面接口，请先升级 PSB 服务端。');
    }
    if (canFallback && isLegacyFallbackReadKind(catalogue.kind)) {
      return { kind: 'fallback', value: await context.fallbackExec!() };
    }
    if (catalogue.kind !== 'catalogue') {
      execFailure('MEKA_VCS_UNAVAILABLE', `无法读取远程工作区仓库目录（${catalogue.kind}）。`);
    }
    const { repo, repoSubDir } = pickP4Repository(catalogue.repositories, subDir);
    return { kind: 'ready', repo, repoSubDir };
  };

  const readScopedChanges = async (
    repo: MekaVcsRepository,
    repoSubDir: string,
    scopedFiles: readonly string[] | undefined,
  ): Promise<
    { readonly kind: 'fallback'; readonly value: unknown } | { readonly kind: 'ready'; readonly changes: readonly MekaVcsChange[] }
  > => {
    context.signal.throwIfAborted();
    context.assertCurrent();
    let repoResult = await context.readRepository(repo.id);
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (repoResult.kind === 'repository' && repoResult.snapshot.scannedAt === null && context.rescanRepository) {
      await context.rescanRepository(repo.id);
      context.signal.throwIfAborted();
      context.assertCurrent();
      repoResult = await context.readRepository(repo.id);
      context.signal.throwIfAborted();
      context.assertCurrent();
    }
    if (repoResult.kind === 'mekaReadUnsupported') {
      if (canFallback) return { kind: 'fallback', value: await context.fallbackExec!() };
      execFailure('MEKA_VCS_UNAVAILABLE', '当前 PSB 服务端暂不支持隔离工作区 P4 状态读取接口，请先升级 PSB 服务端。');
    }
    if (canFallback && isLegacyFallbackReadKind(repoResult.kind)) {
      return { kind: 'fallback', value: await context.fallbackExec!() };
    }
    if (repoResult.kind !== 'repository') {
      execFailure('MEKA_VCS_UNAVAILABLE', `无法读取远程 P4 仓库状态（${repoResult.kind}）。`);
    }
    const changes = repoResult.snapshot.changes.filter(change =>
      matchesRemoteP4Scope(change.path, repoSubDir, scopedFiles),
    );
    return { kind: 'ready', changes };
  };

  if (subcommand === 'shelve') {
    const message = '隔离远程工作区不直接执行 p4 shelve；请调用 meka_pick_review_info 确认范围、Jira 与评审人，再调用 meka_p4_request_review 发起 Swarm 评审。';
    return { ok: false, exitCode: 1, code: 'MEKA_P4_USE_REVIEW_TOOL', message, stdout: '', stderr: message };
  }

  if (subcommand === 'unshelve') {
    const message = '隔离远程工作区不支持直接 p4 unshelve；请先用 meka_p4_exec(subcommand: "describe", changelist: "' + (changelist ?? '') + '") 查看该变更单内容。';
    return { ok: false, exitCode: 1, code: 'MEKA_P4_ISOLATED_UNSHELVE_UNSUPPORTED', message, stdout: '', stderr: message };
  }

  if (subcommand === 'reopen') {
    if (changelist === 'default') {
      const stdout = 'Isolated workspace keeps all edits in the default scope; reopen to default is a no-op.';
      return { ok: true, exitCode: 0, stdout, stderr: '' };
    }
    const message = '隔离远程工作区不维护本地编号 pending changelist；请按 files 分批调用 meka_pick_review_info + meka_p4_request_review 拆分提审。';
    return { ok: false, exitCode: 1, code: 'MEKA_P4_ISOLATED_CL_UNSUPPORTED', message, stdout: '', stderr: message };
  }

  if (subcommand === 'edit' || subcommand === 'add' || subcommand === 'reconcile') {
    if (subcommand === 'reconcile' && preview) {
      const cat = await ensureCatalogue();
      if (cat.kind === 'fallback') return cat.value;
      const scopedFiles = normalizeRemoteP4PathList(input.files, cat.repoSubDir, true);
      const scanned = await readScopedChanges(cat.repo, cat.repoSubDir, scopedFiles);
      if (scanned.kind === 'fallback') return scanned.value;
      const records = scanned.changes.map(toChangeRecord);
      const stdout = records.map(row => `${row.action} ${row.path}`).join('\n');
      return { ok: true, exitCode: 0, preview: true, records, stdout, stderr: '', scope: 'files' };
    }
    if (!input.files || input.files.length === 0) {
      execFailure('MEKA_VCS_INVALID_INPUT', '请明确指定要操作的 Perforce 文件。');
    }
    const normalized = normalizeRemoteP4PathList(input.files, subDir, false) ?? [];
    const records = normalized.map(file => ({
      path: redactToolOutput(file),
      action: subcommand === 'reconcile' ? 'tracked' : subcommand,
      changelist: 'default',
    }));
    const stdout = 'Isolated overlayfs tracks workspace edits automatically; explicit p4 ' + subcommand + ' is a no-op.';
    return { ok: true, exitCode: 0, records, stdout, stderr: '' };
  }

  if (subcommand === 'revert' || subcommand === 'delete') {
    if (!input.files || input.files.length === 0) {
      execFailure('MEKA_VCS_INVALID_INPUT', '请明确指定要操作的 Perforce 文件。');
    }
    const cat = await ensureCatalogue();
    if (cat.kind === 'fallback') return cat.value;
    const normalized = normalizeRemoteP4PathList(input.files, cat.repoSubDir, false) ?? [];
    if (subcommand === 'revert' && preview) {
      const scanned = await readScopedChanges(cat.repo, cat.repoSubDir, normalized);
      if (scanned.kind === 'fallback') return scanned.value;
      const records = scanned.changes.map(toChangeRecord);
      const stdout = records.length
        ? records.map(row => `${row.action} ${row.path}`).join('\n')
        : 'No matching modified files to revert.';
      return { ok: true, exitCode: 0, preview: true, records, stdout, stderr: '' };
    }
    const succeededPaths: string[] = [];
    const failedPaths: Array<{ readonly path: string; readonly code: string; readonly errorZh: string }> = [];
    for (const batch of chunkPaths(normalized, REMOTE_P4_FILE_ACTION_BATCH_SIZE)) {
      context.signal.throwIfAborted();
      context.assertCurrent();
      const response = await context.p4FileAction({
        repositoryId: cat.repo.id,
        action: subcommand,
        paths: batch,
        confirm: true,
      });
      context.signal.throwIfAborted();
      context.assertCurrent();
      if (!response.ok) {
        if (response.unsupported && canFallback && succeededPaths.length === 0 && failedPaths.length === 0) {
          return context.fallbackExec!();
        }
        const byPath = new Map((response.outcomes ?? []).map(outcome => [outcome.path, outcome]));
        for (const filePath of batch) {
          const outcome = byPath.get(filePath);
          if (outcome?.ok) {
            succeededPaths.push(redactToolOutput(filePath));
          } else {
            failedPaths.push({
              path: redactToolOutput(filePath),
              code: outcome?.code ?? response.code,
              errorZh: redactToolOutput(outcome?.errorZh || response.errorZh || response.message),
            });
          }
        }
        continue;
      }
      const outcomeMap = new Map(response.outcomes.map(outcome => [outcome.path, outcome]));
      for (const filePath of batch) {
        const outcome = outcomeMap.get(filePath);
        if (outcome?.ok) {
          succeededPaths.push(redactToolOutput(filePath));
        } else {
          failedPaths.push({
            path: redactToolOutput(filePath),
            code: outcome?.code ?? 'FAILED',
            errorZh: redactToolOutput(outcome?.errorZh || response.errorZh || response.resultZh || '文件操作失败。'),
          });
        }
      }
    }
    const ok = failedPaths.length === 0;
    const stdout = succeededPaths.length
      ? `${subcommand} succeeded for ${String(succeededPaths.length)} file(s).`
      : '';
    const stderr = failedPaths.length
      ? failedPaths.map(item => `${item.path}: ${item.errorZh} (${item.code})`).join('\n')
      : '';
    return {
      ok,
      exitCode: ok ? 0 : 1,
      succeededPaths,
      failedPaths,
      stdout,
      stderr,
    };
  }

  if (subcommand === 'sync') {
    if (preview) {
      let checkoutPath: string | undefined;
      let repoSubDir = subDir;
      const cat = await ensureCatalogue();
      if (cat.kind === 'fallback') return cat.value;
      const rel = normalizeRepoRelPath(cat.repo.relPath);
      checkoutPath = rel || undefined;
      repoSubDir = cat.repoSubDir;
      const scopedFiles = normalizeRemoteP4PathList(input.files, repoSubDir, true);
      const changesPaths = toChangesQueryPaths(repoSubDir, scopedFiles);
      const info = await context.p4Query({ action: 'info', ...(checkoutPath ? { checkoutPath } : {}) });
      context.signal.throwIfAborted();
      context.assertCurrent();
      if (!info.ok) {
        if (canFallback && canFallbackLegacyP4QueryFailure(info)) return context.fallbackExec!();
        const message = redactToolOutput(info.message);
        return { ok: false, exitCode: 1, code: info.code, message, stdout: '', stderr: message };
      }
      const changes = await context.p4Query({
        action: 'changes',
        ...(checkoutPath ? { checkoutPath } : {}),
        ...(changesPaths.length ? { paths: changesPaths } : {}),
        limit: 10,
      });
      context.signal.throwIfAborted();
      context.assertCurrent();
      if (!changes.ok) {
        if (canFallback && canFallbackLegacyP4QueryFailure(changes)) return context.fallbackExec!();
        const message = redactToolOutput(changes.message);
        return { ok: false, exitCode: 1, code: changes.code, message, stdout: '', stderr: message };
      }
      const stdout = [redactToolOutput(info.stdout), redactToolOutput(changes.stdout)].filter(Boolean).join('\n\n');
      return { ok: true, exitCode: 0, preview: true, info, changes, stdout, stderr: '' };
    }
    const narrowFiles = input.files?.some(entry => !['.', '...', './...'].includes(entry.trim()));
    const note = narrowFiles
      ? '（隔离远程工作区已按安全增量同步执行，本地已修改文件受保护。）'
      : undefined;
    context.signal.throwIfAborted();
    context.assertCurrent();
    const syncResult = await context.syncWorkspace({
      scope: 'p4',
      allowWhileDesktopOpen: true,
      callerAgentSessionId: context.psbSessionId,
    });
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (!syncResult.ok && syncResult.unsupported && canFallback) {
      return context.fallbackExec!();
    }
    return formatSyncSummaryResponse(syncResult, note);
  }

  if (subcommand === 'info' || subcommand === 'client' || subcommand === 'changes' || subcommand === 'describe') {
    if (subcommand === 'describe' && changelist === 'default') {
      execFailure('MEKA_VCS_INVALID_INPUT', 'describe 需要正整数编号的 changelist。');
    }
    let checkoutPath: string | undefined;
    let repoSubDir = subDir;
    if (subcommand === 'changes' || subDir) {
      const cat = await ensureCatalogue();
      if (cat.kind === 'fallback') return cat.value;
      const rel = normalizeRepoRelPath(cat.repo.relPath);
      checkoutPath = rel || undefined;
      repoSubDir = cat.repoSubDir;
    } else {
      context.signal.throwIfAborted();
      context.assertCurrent();
    }
    let queryBody: PsbWorkspaceP4QueryRequest;
    if (subcommand === 'info' || subcommand === 'client') {
      queryBody = { action: subcommand, ...(checkoutPath ? { checkoutPath } : {}) };
    } else if (subcommand === 'describe') {
      queryBody = {
        action: 'describe',
        ...(checkoutPath ? { checkoutPath } : {}),
        changelist: Number(changelist),
      };
    } else {
      const scopedFiles = normalizeRemoteP4PathList(input.files, repoSubDir, true);
      const changesPaths = toChangesQueryPaths(repoSubDir, scopedFiles);
      queryBody = {
        action: 'changes',
        ...(checkoutPath ? { checkoutPath } : {}),
        ...(changesPaths.length ? { paths: changesPaths } : {}),
        limit: 50,
      };
    }
    const response = await context.p4Query(queryBody);
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (!response.ok) {
      if (canFallback && canFallbackLegacyP4QueryFailure(response)) return context.fallbackExec!();
      const message = redactToolOutput(response.message);
      return { ok: false, exitCode: 1, code: response.code, message, stdout: '', stderr: message };
    }
    return { ...response, ok: true, exitCode: 0, stdout: redactToolOutput(response.stdout), stderr: '' };
  }

  const cat = await ensureCatalogue();
  if (cat.kind === 'fallback') return cat.value;
  const scopedFiles = normalizeRemoteP4PathList(input.files, cat.repoSubDir, true);
  const scanned = await readScopedChanges(cat.repo, cat.repoSubDir, scopedFiles);
  if (scanned.kind === 'fallback') return scanned.value;

  if (subcommand === 'status' || subcommand === 'opened') {
    const records = scanned.changes.map(toChangeRecord);
    const scopedWholeRepo = !cat.repoSubDir && (!scopedFiles?.length || scopedFiles.includes('...'));
    const stdout = records.map(row => `${row.action} ${row.path}`).join('\n');
    return {
      ok: true,
      exitCode: 0,
      stdout,
      stderr: '',
      ...(subcommand === 'status'
        ? { records, scope: scopedWholeRepo ? 'opened' : 'files' }
        : { files: records, records }),
      ...(cat.repoSubDir ? { subDir: cat.repoSubDir } : {}),
    };
  }

  const explicitFiles = Boolean(scopedFiles?.length && !scopedFiles.includes('...'));
  const candidates = explicitFiles ? scanned.changes : scanned.changes.slice(0, REMOTE_P4_DIFF_DEFAULT_LIMIT);
  const skippedDiffs: Array<Record<string, unknown>> = [];
  if (!explicitFiles && scanned.changes.length > REMOTE_P4_DIFF_DEFAULT_LIMIT) {
    for (const overflow of scanned.changes.slice(REMOTE_P4_DIFF_DEFAULT_LIMIT)) {
      skippedDiffs.push({ path: redactToolOutput(overflow.path), reason: 'limit_exceeded' });
    }
  }
  const records: Array<Record<string, unknown>> = [];
  const chunks: string[] = [];
  let totalBytes = 0;
  let addedLines = 0;
  let deletedLines = 0;
  let budgetExhausted = false;
  for (const change of candidates) {
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (budgetExhausted) {
      skippedDiffs.push({ path: redactToolOutput(change.path), reason: 'size_limit' });
      continue;
    }
    const diffResult = await context.readAgentFileDiff(cat.repo.id, change.path);
    context.signal.throwIfAborted();
    context.assertCurrent();
    if (diffResult.kind === 'mekaReadUnsupported') {
      if (canFallback) return context.fallbackExec!();
      execFailure('MEKA_VCS_UNAVAILABLE', '当前 PSB 服务端暂不支持隔离工作区 P4 diff 接口，请先升级 PSB 服务端。');
    }
    if (canFallback && isLegacyFallbackReadKind(diffResult.kind)) {
      return context.fallbackExec!();
    }
    if (diffResult.kind !== 'fileDiff') {
      skippedDiffs.push({ path: redactToolOutput(change.path), reason: diffResult.kind });
      continue;
    }
    if (diffResult.diff.binary) {
      skippedDiffs.push({ path: redactToolOutput(change.path), binary: true });
      records.push({ ...toChangeRecord(change), binary: true });
      continue;
    }
    const redacted = redactToolOutput(diffResult.diff.text);
    const bytes = Buffer.byteLength(redacted, 'utf8');
    if (totalBytes + bytes > REMOTE_P4_DIFF_MAX_BYTES && chunks.length > 0) {
      budgetExhausted = true;
      skippedDiffs.push({ path: redactToolOutput(change.path), reason: 'size_limit' });
      continue;
    }
    totalBytes += bytes;
    const stats = countUnifiedDiffLines(redacted);
    addedLines += stats.addedLines;
    deletedLines += stats.deletedLines;
    chunks.push(redacted);
    records.push({ ...toChangeRecord(change), truncated: diffResult.diff.truncated });
  }
  if (skippedDiffs.some(item => item.reason === 'limit_exceeded' || item.reason === 'size_limit')) {
    chunks.push(`[Diff truncated: ${String(skippedDiffs.length)} file(s) skipped. Pass narrow files to inspect them.]`);
  }
  return {
    ok: true,
    exitCode: 0,
    stdout: chunks.join('\n\n'),
    stderr: '',
    diffStats: { addedLines, deletedLines },
    records,
    skippedDiffs,
  };
}

const gitReads = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file',
  'merge-base', 'blame', 'describe', 'shortlog', 'grep', 'name-rev', 'for-each-ref', 'check-ignore']);
const gitWrites = new Set(['add', 'reset', 'restore', 'rm', 'clean', 'checkout', 'switch', 'branch', 'stash', 'commit',
  'merge', 'rebase', 'cherry-pick', 'revert', 'mv', 'tag', 'fetch', 'pull']);
const gitUnsafeOption = /^(?:--(?:output|ext-diff|textconv|filters|no-index|open-files-in-pager|exec|upload-pack|receive-pack|pathspec-from-file|config-env|template|recurse-submodules|submodule|continue|edit-todo)(?:=|$)|-[^-]*[cCoxXe])/u;
const gitOutsidePath = /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/iu;

export function isAllowedGitPullArgs(args?: readonly string[]): boolean {
  return !args?.length || (args.length === 1 && args[0] === '--ff-only');
}

export function buildWorkspaceGitCommand(input: MekaGitExecInput): string[] {
  switch (input.action) {
    case 'status':
    case 'preview': return ['status', '--short', '--branch'];
    case 'fetch': return ['fetch', '--no-recurse-submodules'];
    case 'pull': return ['pull', '--ff-only', '--no-recurse-submodules'];
    case 'compare': return ['log', '--oneline', '-n', '50', (input.targetBranch ?? '@{upstream}') + '...HEAD', '--'];
    case 'diff':
      return ['diff', '--no-ext-diff', '--no-textconv', ...(input.mode && input.mode !== 'patch' ? ['--' + input.mode] : []),
        ...[input.baseRef, input.headRef].filter((value): value is string => value !== undefined), '--', ...input.paths ?? []];
    case 'read':
    case 'write': {
      const { subcommand, args = [] } = input;
      if (input.action === 'write' && subcommand === 'push') {
        execFailure('GIT_COMMAND_FORBIDDEN', 'Git push is disabled in this tool. Use meka_pick_review_info followed by meka_git_request_mr to publish a review.');
      }
      const allowed = input.action === 'read' ? gitReads : gitWrites;
      if (!allowed.has(subcommand) || args.some(arg => gitUnsafeOption.test(arg) || gitOutsidePath.test(arg))) {
        execFailure('GIT_COMMAND_FORBIDDEN', '此 Git 子命令或选项超出当前工作区工具允许的范围。');
      }
      if (input.action === 'write' && subcommand === 'pull') {
        if (!isAllowedGitPullArgs(args)) {
          execFailure('MEKA_VCS_INVALID_INPUT', 'Git pull only accepts empty args or ["--ff-only"].');
        }
        return ['pull', '--ff-only', '--no-recurse-submodules'];
      }
      const readDiff = ['diff', 'show', 'log'].includes(subcommand);
      return [subcommand, ...(readDiff ? ['--no-ext-diff', '--no-textconv'] : []),
        ...(subcommand === 'fetch' ? ['--no-recurse-submodules'] : []), ...args];
    }
  }
}

export async function executeWorkspaceGit(input: MekaGitExecInput, context: {
  workspacePath: string;
  signal: AbortSignal;
  assertCurrent(): void;
  remote?: WorkspaceExec;
  headless: boolean;
}) {
  const command = buildWorkspaceGitCommand(input);
  const { remote, signal, workspacePath } = context;
  const timeoutMs = 'timeoutMs' in input ? input.timeoutMs ?? 30_000 : 30_000;
  if (remote && context.headless && (input.action === 'write' || input.action === 'fetch' || input.action === 'pull')) {
    await requireWritableReviewWorkspace(remote, signal);
  }
  const root = remote
    ? input.submodulePath && await readRemoteWorkspaceRoot(remote, signal)
    : await canonicalLocalCwd(workspacePath);
  const cwd = remote
    ? root ? translateRemoteCwd(root, workspacePath, input.submodulePath) : undefined
    : await canonicalLocalCwd(root!, input.submodulePath);
  const gitArgs = ['--no-pager', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=never'];
  const run = async (args: string[]) => {
    context.assertCurrent();
    const request = { cmd: 'git', args: [...gitArgs, ...args], cwd, timeoutMs };
    return remote ? remote(request, signal) : runLocalWorkspaceExec({ ...request, cwd: cwd!,
      ambientEnv: workspaceCommandEnv(), env: { GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false' },
      maxOutputBytes: 512 * 1024 }, signal);
  };
  if (!remote || input.submodulePath) {
    const probe = await run(['rev-parse', '--show-prefix']);
    if (probe.exitCode !== 0 || probe.stdout.trim()) execFailure('MEKA_GIT_WORKSPACE_REQUIRED', '指定目录必须是会话绑定的 Git 仓库根目录。');
  }
  const result = await run(command);
  return { executed: true, ok: result.exitCode === 0, exitCode: result.exitCode,
    stdout: redactToolOutput(result.stdout), stderr: redactToolOutput(result.stderr) };
}
