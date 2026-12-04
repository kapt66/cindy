import { isMekaVcsBatchInventory, isMekaVcsExecutionAction, readMekaVcsBatchExecutionActions, readMekaVcsExecutionActions, readMekaVcsExecutionRequest,
  type MekaVcsBatchExecutionAction, type MekaVcsExecutionAction, type MekaVcsExecutionRequest, type MekaVcsExecutionResult } from './meka-workspace-vcs-execution';

export const MEKA_WORKSPACE_VCS_CHANNEL = 'psb-remote:meka-workspace-vcs';
const MEKA_VCS_ACTIONS = [
  'add', 'edit', 'delete', 'move', 'untracked', 'modified', 'deleted', 'staged', 'conflicted',
] as const;

/** 删除请求里可回传的「用户看到的那一行」动作闭集（不含 UI 内部动作）。 */
export type MekaVcsDeleteExpectedAction = (typeof MEKA_VCS_ACTIONS)[number];

export interface MekaVcsRepository {
  readonly id: string;
  readonly kind: 'p4' | 'git';
  readonly label: string;
  readonly relPath: string;
  readonly rootCheckout: boolean;
  readonly available: boolean;
  /**
   * 与 upstream 的提交数之差（2026-12-03 加性；Git 才有）。`null` = 没有 upstream / 不知道；
   * 缺省 = 旧 PSB 没给。页面不把缺省画成 0。
   */
  readonly ahead?: number | null;
  /** 落后 upstream 的提交数（Git）/ `p4 sync -n` 会拉的文件数（P4）；未知为 `null`。 */
  readonly behind?: number | null;
  readonly upstream?: string | null;
}

export interface MekaVcsChange {
  readonly path: string;
  readonly action: (typeof MEKA_VCS_ACTIONS)[number] | 'mekaStagedModified';
  readonly code?: string;
  readonly kind?: 'file' | 'dir';
  readonly previousPath?: string;
}

export interface MekaVcsView {
  readonly repositories: readonly MekaVcsRepository[];
  readonly selectedRepositoryId: string | null;
  readonly scanState: 'idle' | 'scanning' | 'ok' | 'failed';
  readonly scannedAt: string | null;
  readonly changes: readonly MekaVcsChange[];
  readonly total: number;
  readonly truncated: boolean;
  readonly coverage?: 'opened-only';
  readonly filesSupported: boolean;
  readonly verifiedGitRevert?: boolean;
  readonly mekaGitRevertContentProof?: boolean;
  /** 仓库快照的 ahead/behind/upstream（2026-12-03 加性）。 */
  readonly ahead?: number | null;
  readonly behind?: number | null;
  readonly upstream?: string | null;
}

export type MekaVcsSnapshot = Pick<MekaVcsView, 'scannedAt' | 'changes'>;
export type MekaVcsRepositorySnapshot = Pick<
  MekaVcsView,
  'scannedAt' | 'changes' | 'total' | 'truncated' | 'coverage' | 'ahead' | 'behind' | 'upstream'
> & {
  readonly repositoryId: string;
};
export interface MekaVcsWorkspaceSnapshot {
  readonly repositories: readonly MekaVcsRepository[];
  readonly snapshots: readonly MekaVcsRepositorySnapshot[];
  readonly filesSupported: boolean;
  readonly verifiedGitRevert: boolean;
  readonly mekaGitRevertContentProof?: boolean;
}
export type MekaVcsRequest = { readonly workspaceId: string } & (
  | { readonly action: 'read'; readonly repositoryId?: never }
  | { readonly action: 'readCatalogue'; readonly repositoryId?: never }
  | { readonly action: 'readRepository'; readonly repositoryId: string }
  /** 重新发现并扫描改动（PSB `POST …/vcs/actions` 的 `rescan`）；省略仓库 = 全部仓库。 */
  | { readonly action: 'rescan'; readonly repositoryId?: string }
  | { readonly action: 'pull'; readonly repositoryId: string }
  /** `git fetch --prune`（P4 不支持；PSB 400，main 映射成 rejected）。 */
  | { readonly action: 'fetch'; readonly repositoryId: string }
  /** `git push`；必须显式确认（外部不可逆）。 */
  | { readonly action: 'push'; readonly repositoryId: string; readonly confirm: true }
  /** 看一个文件的差异（只读；PSB 走 `workspace.vcs.files` 的 `diff` + 操作轮询）。 */
  | { readonly action: 'readFileDiff'; readonly repositoryId: string; readonly path: string }
  /**
   * 移除一个新增/未跟踪文件（PSB `POST …/vcs/files` 的 `delete`；会删工作区文件，必须确认）。
   *
   * `expectedAction/expectedCode` 是用户确认时看到的那一行的事实；main 原样放进 PSB 的
   * `expected[]`，让客户端执行前靶向复核。
   */
  | { readonly action: 'deleteFile'; readonly repositoryId: string; readonly path: string;
      readonly expectedAction: MekaVcsDeleteExpectedAction; readonly expectedCode?: string }
  | { readonly action: 'prepareRevert'; readonly repositoryId: string; readonly snapshot: MekaVcsSnapshot; readonly managed?: true }
  | { readonly action: 'revert'; readonly repositoryId: string; readonly snapshot: MekaVcsSnapshot; readonly proofId?: string }
  | MekaVcsRevisionRequest
) | MekaVcsExecutionRequest;

export type MekaVcsRevisionRequest =
  | { readonly action: 'readRevisionSummary'; readonly repositoryId: string }
  | { readonly action: 'readGitBranches'; readonly repositoryId: string }
  | { readonly action: 'readRevisionHistory'; readonly repositoryId: string; readonly cursor?: string }
  | { readonly action: 'switchGitBranch'; readonly repositoryId: string; readonly expectedHead: string;
      readonly expectedBranch: string | null; readonly targetRef: string; readonly targetOid: string }
  | { readonly action: 'readGitBranchSwitchReceipt'; readonly repositoryId: string; readonly operationId: string;
      readonly after?: number }
  | { readonly action: 'cancelGitBranchSwitch'; readonly repositoryId: string; readonly operationId: string };

const MEKA_VCS_BRANCH_EVENT_TEXT = {
  'scope-verified': '执行端已核验工作区写入权限。',
  'checkout-ready': '执行端已通过写前检查，正在确认切换许可。',
  'result-observed': '执行端已完成仓库现况复核。',
} as const;

export interface MekaVcsBranchEvent {
  readonly sequence: number;
  readonly code: keyof typeof MEKA_VCS_BRANCH_EVENT_TEXT;
}

export interface MekaVcsRevision {
  readonly id: string;
  readonly title: string;
  readonly author?: string;
  readonly committedAt?: string;
}

export interface MekaVcsGitBranch {
  readonly name: string;
  readonly ref: string;
  readonly oid: string;
  /** 缺省 = local；remote 的 name/ref 形如 origin/feature、refs/remotes/origin/feature。 */
  readonly kind?: 'local' | 'remote';
}

/** 一个文件的统一 diff（PSB `workspace.vcs.files` 的 `done.result.diff`）。 */
export interface MekaVcsFileDiff {
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
  readonly binary: boolean;
  readonly lines: number;
}

/** 仓库同步动作的能力闭集（与 PSB `REMOTE_WORKSPACE_VCS_REPOSITORY_SYNC_ACTIONS` 同词）。 */
export const MEKA_VCS_REPOSITORY_SYNC_ACTIONS = ['fetch', 'pull', 'push'] as const;

export type MekaVcsRepositorySyncAction = (typeof MEKA_VCS_REPOSITORY_SYNC_ACTIONS)[number];

type MekaVcsRevisionTarget = { readonly workspaceId: string; readonly repositoryId: string };

export type MekaVcsRevisionResult = MekaVcsRevisionTarget & (
  | { readonly kind: 'revisionSummary'; readonly head: MekaVcsRevision; readonly branch?: string | null;
      readonly observedAt?: string; readonly coverage?: 'p4-have-latest' }
  | { readonly kind: 'revisionHistory'; readonly entries: readonly MekaVcsRevision[];
      readonly nextCursor?: string; readonly truncated?: true }
  | { readonly kind: 'gitBranches'; readonly branches: readonly MekaVcsGitBranch[]; readonly head: string;
      readonly branch: string | null; readonly truncated?: true; readonly canSwitch: boolean }
  | { readonly kind: 'gitBranchSwitchAccepted'; readonly operationId: string }
  | { readonly kind: 'gitBranchSwitchCancelRequested'; readonly operationId: string }
  | { readonly kind: 'gitBranchSwitchReceipt'; readonly operationId: string;
      readonly status: 'pending' | 'succeeded' | 'rejected' | 'unknown';
      readonly events?: readonly MekaVcsBranchEvent[]; readonly nextAfter?: number;
      readonly cancelRequested?: boolean; readonly canCancel?: boolean }
);

export type MekaVcsResult =
  | { readonly kind: 'snapshot'; readonly snapshot: MekaVcsWorkspaceSnapshot }
  | { readonly kind: 'catalogue'; readonly repositories: readonly MekaVcsRepository[];
      readonly singleRepositorySnapshot: boolean; readonly filesSupported: boolean;
      readonly verifiedGitRevert: boolean; readonly p4OpenedOnly?: true; readonly partial?: true;
      readonly repositoryRevisions?: true; readonly verifiedGitBranchSwitch?: true; readonly mekaVcsExecutions?: true;
      readonly mekaVcsBatchExecutionActions?: readonly MekaVcsBatchExecutionAction[];
      readonly mekaVcsExecutionActions?: readonly MekaVcsExecutionAction[];
      /** 这台客户端真正支持的同步动作（缺省 = 旧 PSB/旧客户端，不显示按钮）。 */
      readonly repositorySyncActions?: readonly MekaVcsRepositorySyncAction[];
      /** 文件级 diff 可用（缺省 = 不显示右侧 Diff 面板）。 */
      readonly fileDiff?: true;
      /** 仓库快照带 ahead/behind/upstream（缺省 = 计数不带数字）。 */
      readonly aheadBehind?: true }
  | MekaVcsExecutionResult
  | MekaVcsRevisionResult
  | { readonly kind: 'repository'; readonly workspaceId: string; readonly snapshot: MekaVcsRepositorySnapshot;
      readonly filesSupported: boolean; readonly verifiedGitRevert: boolean; readonly mekaGitRevertContentProof?: boolean }
  | { readonly kind: 'fileDiff'; readonly workspaceId: string; readonly repositoryId: string;
      readonly path: string; readonly diff: MekaVcsFileDiff }
  | { readonly kind: 'accepted'; readonly operationId: string;
      /** 动作终态的一句话（PSB `outcome.resultZh`）；旧服务端可能缺省。 */
      readonly resultZh?: string;
      readonly errorZh?: string | null;
      readonly affected?: number }
  | { readonly kind: 'rejected';
      /** 用户级失败原因（PSB `outcome.resultZh` / 操作记录 `errorZh`）。 */
      readonly resultZh?: string;
      readonly errorZh?: string | null;
      readonly affected?: number }
  | { readonly kind: 'prepared'; readonly proofId: string }
  | { readonly kind: 'stale' | 'unknown' | 'gitRevertUnavailable' | 'readFailed' | 'unavailable' |
      'mekaReadUnsupported' | 'mekaReadTimeout' };

export function mekaVcsRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mekaVcsText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

function mekaVcsExact(row: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(row).every((key) => keys.includes(key));
}

function mekaVcsOid(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}

function mekaVcsBranch(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,159}$/u.test(value) &&
    !value.includes('..') && !value.endsWith('.') &&
    value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

function mekaVcsCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/u.test(value);
}

function mekaVcsOperationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{48}$/u.test(value);
}

function mekaVcsBranchCursor(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 9999;
}

function readMekaVcsBranchEvents(value: unknown, after: number): MekaVcsBranchEvent[] | null {
  if (!Array.isArray(value) || value.length > Object.keys(MEKA_VCS_BRANCH_EVENT_TEXT).length) return null;
  const events: MekaVcsBranchEvent[] = [];
  for (const item of value as unknown[]) {
    const row = mekaVcsRecord(item);
    if (!row || !mekaVcsExact(row, ['sequence', 'code', 'text']) ||
      row.sequence !== after + events.length + 1 ||
      typeof row.code !== 'string' || !Object.hasOwn(MEKA_VCS_BRANCH_EVENT_TEXT, row.code)) return null;
    const code = row.code as MekaVcsBranchEvent['code'];
    if (row.text !== MEKA_VCS_BRANCH_EVENT_TEXT[code] || events.some((event) => event.code === code)) return null;
    events.push({ sequence: row.sequence, code });
  }
  return events;
}

export function isMekaVcsRevisionRequest(input: MekaVcsRequest): input is MekaVcsRequest & MekaVcsRevisionRequest {
  return input.action === 'readRevisionSummary' || input.action === 'readRevisionHistory' ||
    input.action === 'readGitBranches' || input.action === 'switchGitBranch' ||
    input.action === 'readGitBranchSwitchReceipt' || input.action === 'cancelGitBranchSwitch';
}

export function mekaVcsRevisionView(
  action: 'readRevisionSummary' | 'readRevisionHistory' | 'readGitBranches',
): 'summary' | 'history' | 'branches' {
  return action === 'readRevisionSummary' ? 'summary' : action === 'readRevisionHistory' ? 'history' : 'branches';
}

function mekaVcsRevisionTime(value: unknown): value is string {
  return mekaVcsText(value, 48) && Number.isFinite(Date.parse(value));
}

function readMekaVcsRevision(value: unknown, kind: MekaVcsRepository['kind']): MekaVcsRevision | null {
  const row = mekaVcsRecord(value);
  if (!row || !mekaVcsExact(row, ['id', 'title', 'author', 'committedAt']) ||
    !(kind === 'git' ? mekaVcsOid(row.id) : typeof row.id === 'string' && /^[1-9][0-9]{0,9}$/u.test(row.id) &&
      Number(row.id) <= 2_147_483_647) ||
    typeof row.id !== 'string' || typeof row.title !== 'string' ||
    (row.title !== '' && (!mekaVcsText(row.title, 300) || row.title.includes('\uFFFD'))) ||
    (row.author !== undefined && (!mekaVcsText(row.author, 96) || row.author.includes('\uFFFD'))) ||
    (row.committedAt !== undefined && !mekaVcsRevisionTime(row.committedAt))) return null;
  return { id: row.id, title: row.title,
    ...(typeof row.author === 'string' ? { author: row.author } : {}),
    ...(typeof row.committedAt === 'string' ? { committedAt: row.committedAt } : {}),
  };
}

export function parseMekaVcsRevisionResult(
  value: unknown, input: MekaVcsRevisionTarget & MekaVcsRevisionRequest, kind: MekaVcsRepository['kind'],
  branchTarget?: Pick<Extract<MekaVcsRevisionRequest, { action: 'switchGitBranch' }>, 'targetRef' | 'targetOid'>,
  source: 'bridge' | 'psb' = 'bridge',
): MekaVcsResult | null {
  const row = mekaVcsRecord(value);
  if (!row || row.workspaceId !== input.workspaceId || row.repositoryId !== input.repositoryId) return null;
  const target = { workspaceId: input.workspaceId, repositoryId: input.repositoryId };
  const scopeKeys = ['workspaceId', 'repositoryId'];
  if (input.action === 'switchGitBranch' || input.action === 'readGitBranchSwitchReceipt' ||
    input.action === 'cancelGitBranchSwitch') {
    if (kind !== 'git' || !mekaVcsOperationId(row.operationId)) return null;
    if (input.action === 'switchGitBranch') {
      return mekaVcsExact(row, [...scopeKeys, 'operationId'])
        ? { ...target, kind: 'gitBranchSwitchAccepted', operationId: row.operationId } : null;
    }
    if (row.operationId !== input.operationId) return null;
    const keys = [...scopeKeys, 'operationId', 'status'];
    const after = input.action === 'readGitBranchSwitchReceipt' ? input.after ?? 0 : 0;
    const modern = row.events !== undefined || row.cancelRequested !== undefined;
    if (!modern && (input.action === 'cancelGitBranchSwitch' || after > 0)) return null;
    const events = modern ? readMekaVcsBranchEvents(row.events, after) : undefined;
    if (modern && (!events || typeof row.cancelRequested !== 'boolean')) return null;
    if (modern) keys.push('events', 'cancelRequested');
    const { status } = row;
    const remoteTarget = branchTarget?.targetRef.startsWith('refs/remotes/') === true;
    const localNameOfRemoteTarget = remoteTarget
      ? branchTarget!.targetRef.slice('refs/remotes/'.length).split('/').slice(1).join('/')
      : '';
    const valid = status === 'succeeded'
      ? branchTarget && mekaVcsExact(row, [...keys, 'head', 'branch']) && row.head === branchTarget.targetOid &&
        mekaVcsBranch(row.branch) &&
        ('refs/heads/' + row.branch === branchTarget.targetRef ||
          (remoteTarget && localNameOfRemoteTarget !== '' && row.branch === localNameOfRemoteTarget))
      : status === 'pending' ? mekaVcsExact(row, keys)
        : (status === 'rejected' || status === 'unknown') && mekaVcsExact(row, [...keys, 'code']) &&
          (row.code === undefined || typeof row.code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(row.code));
    return valid && (status === 'pending' || status === 'succeeded' || status === 'rejected' || status === 'unknown')
      ? { ...target, kind: 'gitBranchSwitchReceipt', operationId: row.operationId, status,
        ...(events ? { events, nextAfter: events.at(-1)?.sequence ?? after,
          cancelRequested: row.cancelRequested === true } : {}) } : null;
  }
  if (row.view !== mekaVcsRevisionView(input.action)) return null;
  const revisionKeys = [...scopeKeys, 'view', 'status'];
  if (row.status !== 'ready') {
    return mekaVcsExact(row, revisionKeys) ? mekaVcsReadStatus(row.status) : null;
  }
  switch (input.action) {
    case 'readRevisionSummary': {
      const head = readMekaVcsRevision(row.head, kind);
      if (!head || !mekaVcsExact(row, [...revisionKeys, 'head', 'branch', 'coverage', 'observedAt']) ||
        ((source === 'psb' || row.observedAt !== undefined) && !mekaVcsRevisionTime(row.observedAt)) ||
        (kind === 'p4' ? (row.branch !== undefined || row.coverage !== 'p4-have-latest')
          : (row.coverage !== undefined || (row.branch !== undefined && row.branch !== null && !mekaVcsBranch(row.branch))))) return null;
      return { ...target, kind: 'revisionSummary', head,
        ...(typeof row.branch === 'string' || row.branch === null ? { branch: row.branch } : {}),
        ...(typeof row.observedAt === 'string' ? { observedAt: row.observedAt } : {}),
        ...(row.coverage === 'p4-have-latest' ? { coverage: row.coverage } : {}) };
    }
    case 'readRevisionHistory': {
      if (!mekaVcsExact(row, [...revisionKeys, 'entries', 'nextCursor', 'truncated']) ||
        !Array.isArray(row.entries) || row.entries.length > 20 ||
        (row.truncated !== undefined && (row.truncated !== true || row.nextCursor !== undefined)) ||
        (row.nextCursor !== undefined && (!mekaVcsCursor(row.nextCursor) || row.nextCursor === input.cursor ||
          row.entries.length !== 20))) return null;
      const entries = row.entries.map((entry: unknown) => readMekaVcsRevision(entry, kind));
      if (!entries.every((entry) => entry !== null) ||
        new Set(entries.map((entry) => entry.id)).size !== entries.length) return null;
      return { ...target, kind: 'revisionHistory', entries,
        ...(typeof row.nextCursor === 'string' ? { nextCursor: row.nextCursor } : {}),
        ...(row.truncated === true ? { truncated: true } : {}) };
    }
    case 'readGitBranches': {
      const head = source === 'bridge' && mekaVcsOid(row.head) ? row.head : readMekaVcsRevision(row.head, 'git')?.id;
      const keys = [...revisionKeys, 'branches', 'head', 'branch', 'truncated'];
      if (source === 'bridge') keys.push('canSwitch');
      if (kind !== 'git' || !mekaVcsExact(row, keys) ||
        !head || (row.branch !== null && !mekaVcsBranch(row.branch)) ||
        !Array.isArray(row.branches) || row.branches.length > 20 ||
        (row.canSwitch !== undefined && typeof row.canSwitch !== 'boolean') ||
        (row.truncated !== undefined && row.truncated !== true)) return null;
      const branches = row.branches.map((entry: unknown): MekaVcsGitBranch | null => {
        const candidate = mekaVcsRecord(entry);
        if (!candidate || !mekaVcsExact(candidate, ['name', 'ref', 'oid', 'kind']) ||
          !mekaVcsBranch(candidate.name) || !mekaVcsOid(candidate.oid) ||
          (candidate.kind !== undefined && candidate.kind !== 'local' && candidate.kind !== 'remote')) {
          return null;
        }
        const kind = candidate.kind ?? 'local';
        if (kind === 'remote') {
          // remote 短名必须形如 origin/feature，ref 必须严格对应 refs/remotes/<name>；
          // origin/HEAD 这类远端符号引用不进入可切换候选。
          const parts = candidate.name.split('/');
          if (parts.length < 2 || parts[parts.length - 1] === 'HEAD' ||
            candidate.ref !== 'refs/remotes/' + candidate.name) return null;
          return { name: candidate.name, ref: candidate.ref, oid: candidate.oid, kind: 'remote' };
        }
        return candidate.ref === 'refs/heads/' + candidate.name
          ? { name: candidate.name, ref: candidate.ref, oid: candidate.oid } : null;
      });
      if (!branches.every((branch) => branch !== null) ||
        new Set(branches.map((branch) => branch.ref)).size !== branches.length) return null;
      return { ...target, kind: 'gitBranches', branches, head, branch: row.branch,
        canSwitch: source === 'bridge' && row.canSwitch === true,
        ...(row.truncated === true ? { truncated: true } : {}) };
    }
  }
}

function readMekaVcsChange(value: unknown): MekaVcsChange | null {
  const row = mekaVcsRecord(value);
  if (!row || !mekaVcsText(row.path, 4096) ||
    !MEKA_VCS_ACTIONS.includes(row.action as (typeof MEKA_VCS_ACTIONS)[number])) return null;
  if (row.code !== undefined && !mekaVcsText(row.code, 64)) return null;
  if (row.kind !== undefined && row.kind !== 'file' && row.kind !== 'dir') return null;
  if (row.previousPath !== undefined && !mekaVcsText(row.previousPath, 4096)) return null;
  return {
    path: row.path,
    action: row.action as MekaVcsChange['action'],
    ...(typeof row.code === 'string' ? { code: row.code } : {}),
    ...(row.kind === 'file' || row.kind === 'dir' ? { kind: row.kind } : {}),
    ...(typeof row.previousPath === 'string' ? { previousPath: row.previousPath } : {}),
  };
}

/**
 * 读 ahead/behind：`undefined` = 旧 PSB 没给；`null` = 明确「不知道」（没有 upstream）；
 * 数字 = 真实计数。坏值整条快照判不合法，不把字符串塞进按钮。
 */
function readMekaVcsCountField(value: unknown): { readonly ok: boolean; readonly value?: number | null } {
  if (value === undefined) return { ok: true };
  if (value === null) return { ok: true, value: null };
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return { ok: true, value };
  }
  return { ok: false };
}

/** 读 Git upstream 短名：`undefined` = 旧 PSB 没给；`null`/空串 = 没有 upstream。 */
function readMekaVcsUpstreamField(
  value: unknown,
): { readonly ok: boolean; readonly value?: string | null } {
  if (value === undefined) return { ok: true };
  if (value === null || value === '') return { ok: true, value: null };
  return mekaVcsText(value, 512) ? { ok: true, value } : { ok: false };
}

function readMekaVcsChanges(value: unknown, limit: number): MekaVcsChange[] | null {
  if (!Array.isArray(value) || value.length > limit) return null;
  const changes = value.map(readMekaVcsChange);
  return changes.every((change) => change !== null) ? changes : null;
}

function readMekaVcsRepository(value: unknown): MekaVcsRepository | null {
  const row = mekaVcsRecord(value);
  if (!row || !mekaVcsText(row.id, 1024) || !mekaVcsText(row.label, 4096) ||
    !mekaVcsText(row.relPath, 4096) || (row.kind !== 'p4' && row.kind !== 'git')) return null;
  const ahead = readMekaVcsCountField(row.ahead);
  const behind = readMekaVcsCountField(row.behind);
  const upstream = readMekaVcsUpstreamField(row.upstream);
  if (!ahead.ok || !behind.ok || !upstream.ok) return null;
  return {
    id: row.id, label: row.label, relPath: row.relPath, kind: row.kind,
    rootCheckout: typeof row.rootCheckout === 'boolean' ? row.rootCheckout : row.relPath === '.',
    available: row.state === 'ok',
    ...(ahead.value === undefined ? {} : { ahead: ahead.value }),
    ...(behind.value === undefined ? {} : { behind: behind.value }),
    ...(upstream.value === undefined ? {} : { upstream: upstream.value }),
  };
}

/**
 * 读客户端上报的同步能力数组：`undefined` = 旧 PSB 没给；`null` = 形状不合法（整条目录判不合法）。
 * 服务端与页面只认闭集里的三个词，且不允许重复。
 */
function readMekaVcsRepositorySyncActions(
  value: unknown,
): readonly MekaVcsRepositorySyncAction[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MEKA_VCS_REPOSITORY_SYNC_ACTIONS.length) return null;
  const actions: MekaVcsRepositorySyncAction[] = [];
  for (const item of value) {
    if (
      typeof item !== 'string' ||
      !(MEKA_VCS_REPOSITORY_SYNC_ACTIONS as readonly string[]).includes(item) ||
      actions.includes(item as MekaVcsRepositorySyncAction)
    ) {
      return null;
    }
    actions.push(item as MekaVcsRepositorySyncAction);
  }
  return actions;
}

function mekaVcsReadStatus(status: unknown): MekaVcsResult | null {
  if (status === 'timeout') return { kind: 'mekaReadTimeout' };
  if (status === 'unsupported') return { kind: 'mekaReadUnsupported' };
  if (status === 'unavailable') return { kind: 'unavailable' };
  return status === 'failed' ? { kind: 'readFailed' } : null;
}

export function parseMekaVcsCatalogue(value: unknown, workspaceId: string): MekaVcsResult | null {
  const body = mekaVcsRecord(value);
  if (!body || (body.workspaceId !== undefined && body.workspaceId !== workspaceId)) return null;
  const mekaStrict = body.readMode === 'catalog' && body.singleRepositorySnapshot === true;
  if (body.readMode !== undefined || body.singleRepositorySnapshot !== undefined) {
    if (!mekaStrict || body.workspaceId !== workspaceId ||
      (body.partial !== undefined && body.partial !== true)) return null;
    if (body.status !== 'ready') return mekaVcsReadStatus(body.status);
  }
  const row = mekaStrict ? body : mekaVcsRecord(body.repositoryManagement);
  if (!row) return { kind: 'unavailable' };
  if (!Array.isArray(row.repositories) || row.repositories.length > 64) return null;
  const repositories = row.repositories.map(readMekaVcsRepository);
  if (!repositories.every((repo) => repo !== null) ||
    new Set(repositories.map((repo) => repo.id)).size !== repositories.length) return null;
  if (repositories.length === 0 && !mekaStrict) return { kind: 'readFailed' };
  if (mekaStrict && row.partial === true && repositories.length === 0) return null;
  const mekaActions = mekaStrict && body.partial !== true && Object.hasOwn(body, 'mekaVcsExecutionActions')
    ? (readMekaVcsExecutionActions(body.mekaVcsExecutionActions) ?? []).filter((action) => action === 'restore-file') : undefined;
  const batchActions = mekaStrict && body.partial !== true && isMekaVcsBatchInventory(repositories)
    ? readMekaVcsBatchExecutionActions(body.mekaVcsBatchExecutionActions) : null;
  /**
   * 能力标志在 `partial:true` 时也必须保留。
   *
   * `partial` 只描述**仓库/改动清单被截断**；`repositoryRevisions` / `verifiedGitBranchSwitch` /
   * `repositorySyncActions` / `fileDiff` / `aheadBehind` 是客户端能力事实，PSB 的目录响应在
   * partial 时同样会带它们。此前把它们一起丢掉，会让大工作区（partial）里的 Git 版本/分支/历史
   * 全部显示「不可用」，而 PSB 实际支持。
   */
  const syncActions = mekaStrict ? readMekaVcsRepositorySyncActions(body.repositorySyncActions) : undefined;
  if (syncActions === null) return null;
  return { kind: 'catalogue', repositories, singleRepositorySnapshot: mekaStrict,
    filesSupported: mekaStrict && body.filesSupported === true,
    verifiedGitRevert: mekaStrict && body.verifiedGitRevert === true,
    ...(syncActions === undefined ? {} : { repositorySyncActions: syncActions }),
    ...(mekaStrict && body.fileDiff === true ? { fileDiff: true } : {}),
    ...(mekaStrict && body.aheadBehind === true ? { aheadBehind: true } : {}),
    ...(mekaStrict && body.p4OpenedOnly === true ? { p4OpenedOnly: true } : {}),
    ...(mekaStrict && body.repositoryRevisions === true ? { repositoryRevisions: true } : {}),
    ...(mekaActions !== undefined ? { mekaVcsExecutionActions: mekaActions } : {}),
    ...(batchActions?.length ? { mekaVcsBatchExecutionActions: batchActions } : {}),
    ...(mekaStrict && body.repositoryRevisions === true && body.verifiedGitBranchSwitch === true
      ? { verifiedGitBranchSwitch: true } : {}),
    ...(mekaStrict && body.partial === true ? { partial: true } : {}),
  };
}

export function parseMekaVcsRepositorySnapshot(value: unknown, workspaceId: string, repositoryId: string,
  catalogue: Pick<Extract<MekaVcsResult, { kind: 'catalogue' }>, 'filesSupported' | 'verifiedGitRevert'>,
  mekaExpectedCoverage?: MekaVcsRepositorySnapshot['coverage'],
): MekaVcsResult | null {
  const body = mekaVcsRecord(value);
  if (!body || body.readMode !== 'repository' || body.workspaceId !== workspaceId ||
    body.repositoryId !== repositoryId) return null;
  if (body.status !== 'ready') return mekaVcsReadStatus(body.status);
  const row = mekaVcsRecord(body.snapshot);
  if (!row || row.repositoryId !== repositoryId) return null;
  /**
   * `coverage` 与 `ahead/behind` 是**互相独立**的加性事实：P4 的 opened-only 扫描可以同时给出
   * 「这次只读了已打开文件」（coverage）和「落后多少文件」（behind）。旧实现把 coverage 只当作
   * 调用方传进来的期望值，导致「响应里明明有 coverage:'opened-only'、却因为期望值缺省被丢弃」。
   */
  const coverage =
    row.coverage === undefined ? undefined
      : row.coverage === 'opened-only' ? ('opened-only' as const) : null;
  if (coverage === null) return null;
  if (mekaExpectedCoverage !== undefined && coverage !== mekaExpectedCoverage) return null;
  if (!mekaVcsText(row.scannedAt, 80) ||
    !Number.isFinite(Date.parse(row.scannedAt)) || typeof row.total !== 'number' ||
    !Number.isSafeInteger(row.total) || row.total < 0 || typeof row.truncated !== 'boolean') return null;
  const changes = readMekaVcsChanges(row.changes, 500);
  if (!changes || changes.length > row.total || (!row.truncated && changes.length !== row.total) ||
    (coverage && row.truncated !== (changes.length < row.total))) return null;
  const ahead = readMekaVcsCountField(row.ahead);
  const behind = readMekaVcsCountField(row.behind);
  const upstream = readMekaVcsUpstreamField(row.upstream);
  if (!ahead.ok || !behind.ok || !upstream.ok) return null;
  return {
    kind: 'repository', workspaceId,
    filesSupported: !coverage && catalogue.filesSupported,
    verifiedGitRevert: !coverage && catalogue.verifiedGitRevert,
    mekaGitRevertContentProof: !coverage && body.mekaGitRevertContentProof === true,
    snapshot: { repositoryId, scannedAt: row.scannedAt, total: row.total, truncated: row.truncated, changes,
      ...(coverage ? { coverage } : {}),
      ...(ahead.value === undefined ? {} : { ahead: ahead.value }),
      ...(behind.value === undefined ? {} : { behind: behind.value }),
      ...(upstream.value === undefined ? {} : { upstream: upstream.value }),
    },
  };
}

/**
 * 读 `workspace.vcs.files` 的 `diff` 结果；`null` = 形状不合法 / 不是这个文件的差异。
 *
 * 文本上限比 PSB 的 8 KiB 更宽（PSB 已截断）；这里只防「一整本文件穿越 IPC」的意外，
 * 不把正常大的 diff 判坏。
 */
export function parseMekaVcsFileDiffOperationResult(
  value: unknown,
  input: { readonly workspaceId: string; readonly repositoryId: string; readonly path: string },
): MekaVcsResult | null {
  const row = mekaVcsRecord(value);
  if (!row || row.action !== 'diff' || row.repositoryId !== input.repositoryId) return null;
  if (row.errorZh !== undefined && row.errorZh !== null && row.errorZh !== '') return null;
  const diff = mekaVcsRecord(row.diff);
  if (!diff || !mekaVcsExact(diff, ['path', 'text', 'truncated', 'binary', 'lines'])) return null;
  if (diff.path !== input.path || typeof diff.text !== 'string' || diff.text.length > 65_536 ||
    typeof diff.truncated !== 'boolean' || typeof diff.binary !== 'boolean' ||
    typeof diff.lines !== 'number' || !Number.isSafeInteger(diff.lines) || diff.lines < 0) return null;
  if (diff.binary && diff.text !== '') return null;
  return {
    kind: 'fileDiff', workspaceId: input.workspaceId, repositoryId: input.repositoryId,
    path: input.path,
    diff: { path: input.path, text: diff.text, truncated: diff.truncated, binary: diff.binary,
      lines: diff.lines },
  };
}

export function parseMekaVcsView(value: unknown): { kind: 'view'; view: MekaVcsView | null } | undefined {
  const body = mekaVcsRecord(value);
  if (!body) return undefined;
  if (body.repositoryManagement === undefined) return { kind: 'view', view: null };
  const row = mekaVcsRecord(body.repositoryManagement);
  if (!row || !Array.isArray(row.repositories) || row.repositories.length > 64 ||
    (row.scanState !== 'idle' && row.scanState !== 'scanning' && row.scanState !== 'ok' &&
      row.scanState !== 'failed') ||
    (row.scannedAt !== null && !mekaVcsText(row.scannedAt, 80)) ||
    typeof row.total !== 'number' || !Number.isSafeInteger(row.total) || row.total < 0 ||
    typeof row.truncated !== 'boolean') return undefined;
  const repositories = row.repositories.map(readMekaVcsRepository);
  if (!repositories.every((repo) => repo !== null) ||
    new Set(repositories.map((repo) => repo.id)).size !== repositories.length) return undefined;
  const changes = readMekaVcsChanges(row.changes, 500);
  if (!changes || changes.length > row.total ||
    (row.selectedRepositoryId !== null && !mekaVcsText(row.selectedRepositoryId, 1024)) ||
    (row.scanState === 'ok' &&
      (!repositories.some((repo) => repo.id === row.selectedRepositoryId) || row.scannedAt === null))) {
    return undefined;
  }
  return {
    kind: 'view',
    view: {
      repositories, changes, selectedRepositoryId: row.selectedRepositoryId,
      scanState: row.scanState, scannedAt: row.scannedAt, total: row.total,
      truncated: row.truncated, filesSupported: mekaVcsRecord(body.capabilities)?.files === true,
      verifiedGitRevert: body.verifiedGitRevert === true,
    },
  };
}

export function parseMekaVcsWorkspaceSnapshot(value: unknown, workspaceId: string): MekaVcsResult | null {
  const body = mekaVcsRecord(value);
  if (!body) return null;
  if (body.status === undefined && Array.isArray(body.checkouts)) return { kind: 'unavailable' };
  if (body.workspaceId !== workspaceId) return null;
  if (body.status === 'failed') return { kind: 'readFailed' };
  if (body.status === 'unsupported') return { kind: 'unavailable' };
  if (body.status !== 'ready' || !Array.isArray(body.repositories) ||
    body.repositories.length > 64 || !Array.isArray(body.snapshots) ||
    body.repositories.length !== body.snapshots.length) return null;
  const repositories = body.repositories.map(readMekaVcsRepository);
  if (!repositories.every((repo) => repo !== null)) return null;
  const ids = new Set(repositories.map((repo) => repo.id));
  if (ids.size !== repositories.length) return null;
  const snapshots: MekaVcsRepositorySnapshot[] = [];
  for (const entry of body.snapshots) {
    const row = mekaVcsRecord(entry);
    if (!row || typeof row.repositoryId !== 'string' || !ids.delete(row.repositoryId) ||
      (row.scannedAt !== null && !mekaVcsText(row.scannedAt, 80)) ||
      typeof row.total !== 'number' || !Number.isSafeInteger(row.total) || row.total < 0 ||
      typeof row.truncated !== 'boolean') return null;
    const changes = readMekaVcsChanges(row.changes, 500);
    if (!changes || changes.length > row.total || (!row.truncated && changes.length !== row.total) ||
      (row.scannedAt === null && (row.total !== 0 || row.truncated))) return null;
    const ahead = readMekaVcsCountField(row.ahead);
    const behind = readMekaVcsCountField(row.behind);
    const upstream = readMekaVcsUpstreamField(row.upstream);
    if (!ahead.ok || !behind.ok || !upstream.ok) return null;
    snapshots.push({ repositoryId: row.repositoryId, scannedAt: row.scannedAt,
      truncated: row.truncated, changes, total: row.total,
      ...(ahead.value === undefined ? {} : { ahead: ahead.value }),
      ...(behind.value === undefined ? {} : { behind: behind.value }),
      ...(upstream.value === undefined ? {} : { upstream: upstream.value }) });
  }
  return { kind: 'snapshot', snapshot: {
    repositories, snapshots, filesSupported: body.filesSupported === true,
    verifiedGitRevert: body.verifiedGitRevert === true,
    mekaGitRevertContentProof: body.mekaGitRevertContentProof === true,
  } };
}

export function mekaVcsRepositoryView(
  workspace: Pick<MekaVcsWorkspaceSnapshot, 'repositories' | 'filesSupported' | 'verifiedGitRevert' | 'mekaGitRevertContentProof'>,
  snapshot: MekaVcsRepositorySnapshot,
): MekaVcsView {
  /**
   * 单仓快照里的 ahead/behind 也要落到**仓库行**上。
   *
   * P4 的 opened-only 扫描不会出现在 `snapshots[]`，页面「拉取（落后条数）」读的是当前视图；
   * 但仓库选择器/其它消费方拿的是 `repositories[]` 行。两处都从同一份 `snapshot` 透出，
   * 避免「视图有数字、行上没有」取决于调用方读了哪个字段。
   */
  const repositories = workspace.repositories.map((repository) =>
    repository.id === snapshot.repositoryId
      ? {
          ...repository,
          ...(snapshot.ahead === undefined ? {} : { ahead: snapshot.ahead }),
          ...(snapshot.behind === undefined ? {} : { behind: snapshot.behind }),
          ...(snapshot.upstream === undefined ? {} : { upstream: snapshot.upstream }),
        }
      : repository,
  );
  return {
    ...workspace, repositories, ...snapshot, selectedRepositoryId: snapshot.repositoryId,
    scanState: snapshot.scannedAt === null ? 'failed' : 'ok',
  };
}

/**
 * 仓库相对路径（diff 的目标）：非空、≤4096、正斜杠、不是绝对路径、不含 `.`/`..` 段。
 *
 * 这里**不**沿用 {@link mekaVcsLiteralPath}：那个是「还原/提交」对 P4 特殊字符的更严规则；
 * diff 只读，Git 文件名里的 `#`/`@` 是合法的，不能因为看不了差异就拒掉。
 */
function mekaVcsRelativePath(value: unknown, repositoryId: string): value is string {
  if (!mekaVcsText(value, 4_096) || value.includes('\\')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(value)) return false;
  const parts = value.split('/');
  if (parts.length > 64) return false;
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false;
  const p4 = repositoryId.startsWith('p4:');
  return parts.every((part) => {
    // 内部目录 / Windows 保留名 / 尾点尾空格 / ADS 冒号：PSB 服务端也会拒绝，Cindy 先挡一层。
    const lower = part.toLowerCase();
    if (lower === '.git' || lower === '.psb' || lower === 'psb-share') return false;
    if (part !== part.trimEnd() || part.endsWith('.')) return false;
    if (part.includes(':')) return false;
    const base = part.split('.')[0]!.toUpperCase();
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(base)) return false;
    // P4 的仓库相对路径还有 `# @ % *` 与 `...` 的额外限制；Git 文件名允许它们。
    return !(p4 && (/[#@%*]/u.test(part) || part === '...'));
  });
}

function mekaVcsLiteralPath(path: string): boolean {
  return path.trim() === path && !/[\\:*?[\]#%@]/u.test(path) &&
    !path.split('/').some((part) => !part || part === '.' || part === '..' || part === '...');
}

export function mekaVcsRevertBlocked(
  repository: MekaVcsRepository,
  view: Pick<MekaVcsView, 'verifiedGitRevert' | 'mekaGitRevertContentProof'> | null | undefined,
): boolean {
  return repository.kind === 'p4' || view?.verifiedGitRevert !== true || view.mekaGitRevertContentProof !== true;
}

export function mekaVcsRevertSnapshot(view: MekaVcsView, repositoryId: string): MekaVcsSnapshot | null {
  const repo = view.repositories.find((entry) => entry.id === repositoryId);
  if (!repo?.available || mekaVcsRevertBlocked(repo, view) || !view.filesSupported ||
    view.selectedRepositoryId !== repositoryId ||
    view.scanState !== 'ok' || view.coverage || view.truncated || !view.scannedAt || view.changes.length === 0 ||
    view.changes.length !== view.total || view.changes.length > 32 ||
    new Set(view.changes.map((change) => change.path)).size !== view.changes.length ||
    view.changes.some((change) => change.kind !== 'file' || change.previousPath !== undefined ||
      change.action === 'move' || change.action === 'conflicted' || !mekaVcsLiteralPath(change.path) ||
      change.action === 'untracked' ||
      (repo.kind === 'git' && (change.action === 'add' || change.code?.includes('A'))))) return null;
  return { scannedAt: view.scannedAt, changes: view.changes };
}

export function readMekaVcsRequest(value: unknown): MekaVcsRequest | null {
  const body = mekaVcsRecord(value);
  if (!body || typeof body.workspaceId !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(body.workspaceId) ||
    (body.repositoryId !== undefined && !mekaVcsText(body.repositoryId, 1024))) return null;
  const { workspaceId, repositoryId, action } = body;
  if (isMekaVcsExecutionAction(action)) return readMekaVcsExecutionRequest(body, workspaceId);
  if (action === 'read' || action === 'readCatalogue') {
    return repositoryId === undefined ? { workspaceId, action } : null;
  }
  if (action === 'rescan') {
    if (!mekaVcsExact(body, ['workspaceId', 'action', 'repositoryId'])) return null;
    if (repositoryId !== undefined && !mekaVcsText(repositoryId, 512)) return null;
    return { workspaceId, action, ...(typeof repositoryId === 'string' ? { repositoryId } : {}) };
  }
  if (typeof repositoryId !== 'string') return null;
  const scope = { workspaceId, repositoryId };
  const base = ['workspaceId', 'repositoryId', 'action'];
  if ((action === 'readRevisionSummary' || action === 'readRevisionHistory' || action === 'readGitBranches' ||
    action === 'switchGitBranch' || action === 'readGitBranchSwitchReceipt' || action === 'cancelGitBranchSwitch') &&
    (!mekaVcsText(repositoryId, 512) || repositoryId.includes('\uFFFD'))) return null;
  if (action === 'readRevisionSummary' || action === 'readGitBranches') {
    return mekaVcsExact(body, base) ? { ...scope, action } : null;
  }
  if (action === 'readRevisionHistory') {
    if (!mekaVcsExact(body, [...base, 'cursor']) ||
      (body.cursor !== undefined && !mekaVcsCursor(body.cursor))) return null;
    return { ...scope, action, ...(typeof body.cursor === 'string' ? { cursor: body.cursor } : {}) };
  }
  if (action === 'readGitBranchSwitchReceipt') {
    return mekaVcsExact(body, [...base, 'operationId', 'after']) && mekaVcsOperationId(body.operationId) &&
      (body.after === undefined || mekaVcsBranchCursor(body.after))
      ? { ...scope, action, operationId: body.operationId,
        ...(typeof body.after === 'number' ? { after: body.after } : {}) } : null;
  }
  if (action === 'cancelGitBranchSwitch') {
    return mekaVcsExact(body, [...base, 'operationId']) && mekaVcsOperationId(body.operationId)
      ? { ...scope, action, operationId: body.operationId } : null;
  }
  if (action === 'switchGitBranch') {
    const { expectedHead, expectedBranch, targetRef, targetOid } = body;
    const prefix = typeof targetRef === 'string' && targetRef.startsWith('refs/heads/') ? 'refs/heads/'
      : typeof targetRef === 'string' && targetRef.startsWith('refs/remotes/') ? 'refs/remotes/' : null;
    const targetName = prefix && typeof targetRef === 'string' ? targetRef.slice(prefix.length) : null;
    return mekaVcsExact(body, [...base, 'expectedHead', 'expectedBranch', 'targetRef', 'targetOid']) &&
      mekaVcsOid(expectedHead) && (expectedBranch === null || mekaVcsBranch(expectedBranch)) &&
      targetName !== null && targetName !== '' && mekaVcsBranch(targetName) &&
      !(prefix === 'refs/remotes/' && targetName.endsWith('/HEAD')) &&
      mekaVcsOid(targetOid) ? {
        ...scope, action, expectedHead, expectedBranch, targetRef: targetRef as string, targetOid,
      } : null;
  }
  if (action === 'readRepository') return mekaVcsText(repositoryId, 512) ? { workspaceId, repositoryId, action } : null;
  if (action === 'pull' || action === 'fetch') {
    return mekaVcsExact(body, base) && mekaVcsText(repositoryId, 512)
      ? { workspaceId, repositoryId, action } : null;
  }
  if (action === 'push') {
    return mekaVcsExact(body, [...base, 'confirm']) && body.confirm === true &&
      mekaVcsText(repositoryId, 512)
      ? { workspaceId, repositoryId, action, confirm: true } : null;
  }
  if (action === 'readFileDiff') {
    if (!mekaVcsExact(body, [...base, 'path']) || !mekaVcsText(repositoryId, 512) ||
      !mekaVcsRelativePath(body.path, repositoryId)) return null;
    return { workspaceId, repositoryId, action, path: body.path };
  }
  if (action === 'deleteFile') {
    if (!mekaVcsExact(body, [...base, 'path', 'expectedAction', 'expectedCode']) ||
      !mekaVcsText(repositoryId, 512) || !mekaVcsRelativePath(body.path, repositoryId) ||
      typeof body.expectedAction !== 'string' ||
      !(MEKA_VCS_ACTIONS as readonly string[]).includes(body.expectedAction) ||
      (body.expectedCode !== undefined && !mekaVcsText(body.expectedCode, 64))) {
      return null;
    }
    return {
      workspaceId, repositoryId, action, path: body.path,
      expectedAction: body.expectedAction as MekaVcsDeleteExpectedAction,
      ...(body.expectedCode === undefined ? {} : { expectedCode: body.expectedCode }),
    };
  }
  if (action !== 'revert' && action !== 'prepareRevert') return null;
  const proofId = body.proofId;
  if (action === 'prepareRevert' && proofId !== undefined) return null;
  if (body.managed !== undefined && (action !== 'prepareRevert' || body.managed !== true ||
    !mekaVcsExact(body, [...base, 'snapshot', 'managed']))) return null;
  if (proofId !== undefined && (typeof proofId !== 'string' || !/^[a-f0-9-]{36}$/u.test(proofId))) return null;
  const snapshot = mekaVcsRecord(body.snapshot);
  if (!snapshot || !mekaVcsText(snapshot.scannedAt, 80)) return null;
  const changes = readMekaVcsChanges(snapshot.changes, 32);
  return changes && changes.length > 0
    ? { workspaceId, repositoryId, action, snapshot: { scannedAt: snapshot.scannedAt, changes },
      ...(body.managed === true ? { managed: true } : {}),
      ...(typeof proofId === 'string' ? { proofId } : {}) }
    : null;
}
