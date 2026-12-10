/**
 * PSB HTTP 客户端（main 进程）—— Cindy「远程工作区」的唯一出口。
 *
 * 契约正本在 PSB 仓根目录 `协作需求.md`（§4 接口附录）；本文件是它在 Cindy 侧的**唯一实现**：
 * 路径、外壳、错误码、重试策略都在这里收敛一次，renderer 只消费 `PsbRemoteFailure`（可翻译的键 + 原始码）。
 *
 * ## 三条不变式
 *
 * 1. **Bearer 只进请求头**：token 不进 URL、不进日志、不进 IPC 返回值。日志里最多出现
 *    "audience 已解析" 这类不含凭据的字段。
 * 2. **401 只重签一次**：`AUTH_INVALID` / `AUTH_EXPIRED` 说明内存缓存里那条 token 不能用了（时钟漂移、
 *    组织切换、云端轮换）。失效缓存 + 重新签发一次；再失败就是真的不能用了，不再循环
 *    （否则 401 会变成对云端签发接口的放大攻击）。
 * 3. **网络失败与业务失败分开**：`PSB_UNREACHABLE`（连不上 / 超时）与 PSB 返回的 `{error:{code}}`
 *    是两类事实——前者让用户查网络，后者让用户看工作区。混成一个码会让"为什么不能开会话"
 *    永远只有一句"操作失败"。
 */

import { createHash, randomUUID } from 'node:crypto';
import { isPsbProjectErrorCode, readPsbSessionProjectId, readUnverifiedPsbProjectRepos } from '../../shared/psb-remote-project.js';
import { buildMekaVcsFileCommandTargetKey, type MekaRemoteTaskDispatchInput } from '../../shared/meka-remote-tasks.js';
import type { AuthState } from '../authManager.js';
import type {
  MekaWorkspaceTransferRecipient,
  MekaWorkspaceTransferCandidates,
  MekaWorkspaceTransferRequest,
  MekaWorkspaceTransferResult,
} from '../../shared/psb-workspace-admin.js';
import type {
  PsbAgentKind,
  PsbCreateSessionRequest,
  PsbCreateWorkspaceRequest,
  PsbProjectTemplate,
  PsbRemoteClient,
  PsbRemoteFailure,
  PsbRemoteSession,
  PsbRemoteWorkspace,
  PsbSessionStreamStatus,
  PsbWorkspaceAccessStartResult,
  PsbWorkspaceAccessState,
  PsbWorkspaceNoteUpdateRequest,
  PsbWorkspaceNoteUpdateResult,
  PsbWorkspaceUnityPlaymodeRequest,
  PsbWorkspaceUnityPlaymodeResult,
  PsbWorkspaceUnityPlaymodeView,
  PsbWorkspaceStreamSubscription,
  PsbFailureFields,
} from '../../shared/psb-remote-workspace.js';
import {
  PSB_CINDY_API_PREFIX,
  PSB_CINDY_WS,
  PSB_CINDY_ROUTES,
  PSB_CINDY_FAILURE_CODES,
  PSB_ERROR_CODES,
  PSB_FAILURE_DESCRIPTORS,
  PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
  PSB_LOCAL_DIAGNOSTIC_CODES,
  PSB_NO_RUNNING_SESSION_CODE,
  isPsbWorkspaceAccessState,
  parsePsbProjectTemplate,
  parsePsbRemoteClient,
  parsePsbRemoteSession,
  parsePsbRemoteWorkspace,
  parsePsbSessionStreamStatus,
  parsePsbWorkspaceAccessStartResult,
  parsePsbWorkspaceUnityPlaymodeView,
  parsePsbWorkspaceStreamSubscription,
  psbFailureMessageKeyForPsbCode,
  psbNoRunningSessionIpcCode,
  psbNoRunningSessionMessageKey,
  readPsbFailureFields,
  readPsbWorkspaceAccessState, readMekaWorkspaceStreamSubscribers,
  resolvePsbFailureCode,
} from '../../shared/psb-remote-workspace.js';
import { parseWorkspaceVcsNotice, readAdvisoryWorkspaceVcs } from '../../shared/psb-workspace-vcs.js';
import type { WorkspaceVcsNotice } from '../../shared/psb-workspace-vcs.js';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import {
  isMekaVcsRevisionRequest,
  mekaVcsRecord,
  mekaVcsRevisionView,
  parseMekaVcsCatalogue,
  parseMekaVcsFileDiffOperationResult,
  parseMekaVcsRepositorySnapshot,
  parseMekaVcsRevisionResult,
  parseMekaVcsWorkspaceSnapshot,
  readMekaVcsRequest,
  type MekaVcsBranchEvent,
  type MekaVcsRequest,
  type MekaVcsRepository,
  type MekaVcsSnapshot,
  type MekaVcsResult,
  type MekaVcsRevisionRequest,
} from '../../shared/meka-workspace-vcs.js';
import {
  readPsbWorkspaceServerAcceptedFor,
  readMekaWorkspaceServerLogsRequest,
  readMekaWorkspaceServerLogsResult,
  readPsbWorkspaceServerActionInput,
  readPsbWorkspaceServerOperation,
  readPsbWorkspaceServerOperationId,
  readPsbWorkspaceServerStatus,
  type PsbWorkspaceServerActionInput,
  type PsbWorkspaceServerActionResult,
  type PsbWorkspaceServerOperation,
  type PsbWorkspaceServerOperationViewResult,
  type PsbWorkspaceServerStatusResult,
  type MekaWorkspaceServerLogsRequest,
  type MekaWorkspaceServerLogsResult,
} from '../../shared/psb-workspace-server.js';
import {
  isMekaVcsExecutionRequest, isMekaVcsExecutionTerminal, isMekaVcsManagedRestorePath, MEKA_VCS_EXECUTION_LOG_LIMIT,
  MEKA_VCS_BATCH_CONFIRM_MS, parseMekaVcsBatchExecutionPlan, parseMekaVcsExecutionPlan, parseMekaVcsExecutionView,
  type MekaVcsBatchImpact, type MekaVcsExecutionTarget,
  type MekaVcsExecutionAction, type MekaVcsExecutionLog, type MekaVcsExecutionRequest,
  type MekaVcsExecutionRow, type MekaVcsExecutionView,
} from '../../shared/meka-workspace-vcs-execution.js';
import {
  getPsbConnectionToken, invalidatePsbConnectionToken, psbAuthFailure, resolvePsbConnectionIdentity,
} from './psbAuth.js';
import type { PsbConnectionTokenPort } from './psbAuth.js';
import { PsbUrlRejectedError, resolvePsbEndpoint, resolvePsbUrl } from './psbEndpoint.js';
import type { MekaWorkspaceReleaseBridge } from '../../shared/meka-workspace-release.js';
import { createMekaWorkspaceRelease, readMekaWorkspaceReleaseConfirmation } from './mekaWorkspaceRelease.js';
import { retryAfterDelayMs } from '../host-settings/retryAfter.js';

/** 单次 HTTP 调用的默认预算。列表类接口都不该更久；超时按网络失败处理。 */
const DEFAULT_HTTP_TIMEOUT_MS = 20_000;
// The PSB waits up to 30s for the first node chunk before sending HTTP headers.
const PROJECT_ARTIFACT_HEADER_TIMEOUT_MS = 45_000;
const MEKA_VCS_SNAPSHOT_TIMEOUT_MS = 55_000;
const MEKA_VCS_CATALOGUE_TIMEOUT_MS = 10_000;
const MEKA_VCS_REPOSITORY_TIMEOUT_MS = 30_000;
const MEKA_VCS_CATALOGUE_TTL_MS = 5 * 60_000;
const MEKA_VCS_CATALOGUE_LIMIT = 64;
const MEKA_VCS_REVISION_TIMEOUT_MS = 10_000;
const MEKA_VCS_BRANCH_CONFIRMATION_MS = 60_000;
const MEKA_VCS_BRANCH_RECEIPT_LIMIT = 24;
const MEKA_VCS_BRANCH_RECEIPT_INTERVAL_MS = 1_000;
const MEKA_VCS_REVISION_LIMIT = 32;
const MEKA_VCS_CURSOR_LIMIT = 512;
const MEKA_VCS_EXECUTION_CONFIRM_MS = 120_000;
const MEKA_VCS_MANAGED_RESTORE_EVIDENCE_MS = 60_000;
const MEKA_VCS_EXECUTION_PREPARE_MS = 65_000;
const MEKA_VCS_EXECUTION_OBSERVE_MS = 15 * 60_000;
const MEKA_VCS_EXECUTION_READ_MS = 18_000;
const MEKA_VCS_EXECUTION_CHECK_LIMIT = 180;
const MEKA_VCS_EXECUTION_INTERVAL_MS = 1_000;
/** 服务器管理的只读/短动作预算；构建/启停的进度靠操作轮询，不占这条预算。 */
/**
 * PSB `GET …/server` 是长读口：服务端无缓存时最多等 `read` 20s，外加 5s 兜底。
 * 客户端预算必须覆盖 25s，否则服务端正要返回 `reasonZh` 时先被本地 abort。
 */
const PSB_WORKSPACE_SERVER_STATUS_TIMEOUT_MS = 30_000;
const MEKA_WORKSPACE_SERVER_LOGS_TIMEOUT_MS = 12_000;
const MEKA_WORKSPACE_SERVER_LOGS_DEFAULT_RATE_LIMIT_MS = 30_000;
const PSB_WORKSPACE_SERVER_ACTION_TIMEOUT_MS = 30_000;
const PSB_WORKSPACE_SERVER_OPERATION_TIMEOUT_MS = 20_000;
/**
 * 仓库同步（fetch/pull/push）202 后的终态观察预算。
 *
 * PSB `WORKSPACE_VCS_LIMITS.repositoryActionWaitMs = 300_000`（P4 大 sync、Git hook 都吃这个窗口）。
 * 客户端必须覆盖它再加 margin，否则服务端仍在执行、页面先冻结写入。前 5s 用 500ms 保住小动作
 * 的手感，之后 1s，避免为一条慢 pull 打上千次轮询。
 */
const MEKA_VCS_REPOSITORY_SYNC_OBSERVE_MS = 320_000;
const MEKA_VCS_REPOSITORY_SYNC_FAST_POLL_MS = 500;
const MEKA_VCS_REPOSITORY_SYNC_SLOW_POLL_MS = 1_000;
const MEKA_VCS_REPOSITORY_SYNC_FAST_WINDOW_MS = 5_000;
const MEKA_VCS_REPOSITORY_SYNC_OP_TIMEOUT_MS = 5_000;
/** rescan 只读扫描；PSB `repositoryScanWaitMs = 180_000`，留 margin。 */
const MEKA_VCS_RESCAN_OBSERVE_MS = 200_000;
const MEKA_VCS_RESCAN_POLL_MS = 500;
const MEKA_VCS_RESCAN_OP_TIMEOUT_MS = 5_000;
/**
 * diff 只读操作：提交后轮询到终态的总预算与节奏。
 *
 * PSB `WORKSPACE_VCS_LIMITS.fileDiffWaitMs = 60s`（P4 大文件 `diff -f` 可能接近这个窗口）。
 * 预算必须覆盖它，否则服务端仍在生成、页面先报「暂时读不到」；前 5s 用 250ms 保住小 diff 的
 * 手感，之后降到 1s，避免为一次大 diff 打 240 次轮询。
 */
const MEKA_VCS_FILE_DIFF_OBSERVE_MS = 65_000;
const MEKA_VCS_FILE_DIFF_POLL_MS = 250;
const MEKA_VCS_FILE_DIFF_SLOW_POLL_MS = 1_000;
const MEKA_VCS_FILE_DIFF_FAST_POLL_WINDOW_MS = 5_000;
const MEKA_VCS_FILE_DIFF_OP_TIMEOUT_MS = 5_000;
/** 文件级 delete：PSB `fileActionWaitMs = 120_000`，留 margin。 */
const MEKA_VCS_FILE_DELETE_OBSERVE_MS = 140_000;
const MEKA_VCS_FILE_DELETE_POLL_MS = 500;
const MEKA_VCS_FILE_DELETE_OP_TIMEOUT_MS = 5_000;

type MekaVcsOccupation = { key: string; clientId: string };
type MekaVcsExecutionCatalogue = { version: number; binding: string; repositories: ReadonlyMap<string, 'p4' | 'git'>;
  actions: readonly MekaVcsExecutionAction[]; inventory: ReadonlyMap<string, MekaVcsRepository> };
type MekaVcsRestoreSnapshot = {
  version: number; expiresAt: number; snapshot: MekaVcsSnapshot;
};
type MekaVcsRestoreProof = {
  snapshot: MekaVcsRestoreSnapshot; occupation: MekaVcsOccupation; relativePath: string; version: number;
  localProof: string; remoteProof: string;
};
type MekaVcsExecutionPlan = {
  scope: string; version: number; occupation: MekaVcsOccupation; action: MekaVcsExecutionAction;
  confirmationId: string; confirmationToken: string; expiresAt: number; rows: readonly MekaVcsExecutionRow[];
  restore?: { key: string; proof: MekaVcsRestoreProof };
};
type MekaVcsExecutionAttempt = {
  scope: string; occupation: MekaVcsOccupation; action: MekaVcsExecutionAction; rows: readonly MekaVcsExecutionRow[];
  executionId?: string; logLines: readonly MekaVcsExecutionLog[]; after: number;
  view?: MekaVcsExecutionView;
  expiresAt: number; checks: number; checkedAt: number; canCancel?: boolean;
  cancelSent?: boolean; cancelRequested?: boolean; cancel?: Promise<MekaVcsResult>;
  read?: { after: number; pending: Promise<MekaVcsResult> };
};

type MekaVcsGitBranches = Extract<MekaVcsResult, { kind: 'gitBranches' }>;
type MekaVcsGitBranchSwitch = Extract<MekaVcsRevisionRequest, { action: 'switchGitBranch' }>;
type MekaVcsBranchAttempt = {
  readonly actor: string;
  readonly scope: string;
  readonly target: MekaVcsGitBranchSwitch;
  readonly events: MekaVcsBranchEvent['code'][];
  operationId?: string;
  checks: number;
  checkedAt: number;
  observedEvents?: boolean;
  canCancel?: boolean;
  cancelRequested?: boolean;
  cancelSent?: boolean;
  cancel?: Promise<MekaVcsResult>;
  receipt?: { after: number; result: Promise<MekaVcsResult> };
};

/**
 * 单次 HTTP 响应体的读取上限（4 MiB）。
 *
 * PSB 的 Cindy 入口都是列表/单行 DTO，正常响应远小于它；无上限时一个畸形/异常大的响应会被
 * 整段读进 main 内存再进 JSON 解析。有 `content-length` 时在读取前就拒绝；chunked 响应只能
 * 读完后按字节数拒绝（仍会先分配一次，但不会进入解析与下发）。
 */
export const PSB_HTTP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Main-process-only authority carried through the workspace server adapter. */
export const PSB_WORKSPACE_SERVER_START_GUARD = Symbol('psb-workspace-server-start-guard');

/** 响应体超限：不是网络失败，调用方按 `PSB_PROTOCOL` 归因（不重试）。 */
class PsbResponseTooLargeError extends Error {
  constructor(readonly bytes: number) {
    super(`PSB response is too large (${bytes} bytes, limit ${PSB_HTTP_MAX_RESPONSE_BYTES})`);
    this.name = 'PsbResponseTooLargeError';
  }
}

interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

interface MekaTransferAttempt {
  readonly expectedOccupiedAt: number;
  phase: 'meka-in-flight' | 'meka-pending' | 'meka-cleared' | 'meka-rejected';
}

export type MekaTransferAttempts = Map<string, MekaTransferAttempt>;

export interface PsbApiDeps {
  mekaTransferAttempts?: MekaTransferAttempts;
  /** 出网实现（生产 = `outboundFetch`，走系统代理；单测注入假实现）。 */
  fetch(input: string, init: RequestInit): Promise<Response>;
  getAuthState(): AuthState;
  tokens: PsbConnectionTokenPort;
  logger: Logger;
  timeoutMs?: number;
  /**
   * `ensureWorkspaceAccess` 轮询 `GET …/access` 到 `running` 的预算（CINDY-RW-17）。
   *
   * **总预算是 deadline 语义**（`totalMs`），不是「次数 × 单次超时」：每次请求的超时会被压到
   * 「剩余预算」以内，所以最坏等待时间恒为 `totalMs`。生产默认
   * {@link PSB_ACCESS_POLL_DEFAULT}（90s，覆盖 Unity / 虚拟桌面的冷启动）；单测注入
   * `intervalMs: 0` 与短 `totalMs` 避免真实等待（测试卫生要求不做 ≥100ms 真实等待）。
   */
  accessPoll?: { attempts?: number; intervalMs?: number; totalMs?: number };
}

/** 失败：`failure.messageKey` 是 i18n 键，`failure.message` 是 PSB 原文（兜底显示，不含凭据）。 */
export class PsbClientError extends Error {
  constructor(
    readonly failure: PsbRemoteFailure,
    readonly status: number | null,
    /** PSB 业务细码（`error.details.code`）；外层 code 常是泛化的 CONFLICT，不能覆盖它。 */
    readonly detailsCode: string | null = null,
    readonly retryAfterMs?: number,
    details?: unknown,
  ) {
    // `message` 允许为 null（例如只给 i18n 键的失败）；Error.message 需要字符串，空串即"没有可读原文"。
    super(failure.message ?? '');
    this.name = 'PsbClientError';
    this.details = safeFailureDetails(details);
  }
  readonly details?: Record<string, unknown>;
}

function safeFailureDetails(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, unknown> = {};
  const fields = ['dirtyRepoCount', 'uncommittedFileCount', 'unpushedCommitCount', 'uncommittedFiles', 'unpushedCommits', 'ahead', 'used', 'limit'];
  for (const field of fields) {
    const count = value[field];
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) result[field] = count;
  }
  if (Array.isArray(value.repos)) {
    result.repos = value.repos.slice(0, 200).filter(isRecord).map(repo => {
      const row = safeFailureDetails(Object.fromEntries(fields.map(field => [field, repo[field]]))) ?? {};
      for (const field of ['path', 'submodulePath', 'name', 'repoId', 'repositoryId']) {
        const label = repo[field];
        if ((field === 'submodulePath' && label === null) ||
            (typeof label === 'string' && label.length <= 512 && (label === '.' || isSafeProjectDetailLabel(label)))) row[field] = label;
      }
      return row;
    });
  }
  if (Array.isArray(value.unverifiedRepos)) {
    result.unverifiedRepos = readUnverifiedPsbProjectRepos(value.unverifiedRepos);
  }
  return Object.keys(result).length ? result : undefined;
}

function isSafeProjectDetailLabel(label: string): boolean {
  return /^[\p{L}\p{N}_. /-]+$/u.test(label) && !label.startsWith('/') &&
    !label.split('/').includes('..') && !/\b(?:Bearer|Basic)\b/iu.test(label) &&
    !/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/u.test(label);
}

/**
 * 把 PSB 原始错误码翻成本地化文案键（§4b 失败单表的投影；客户端不手写 switch / 字面键）。
 *
 * 未知码落到通用文案，但原始码仍留在 `failure.code`（诊断用）。
 */
export function psbMessageKeyForErrorCode(code: string): string {
  return psbFailureMessageKeyForPsbCode(code) ?? PSB_FAILURE_UNKNOWN_MESSAGE_KEY;
}

/** 被他人占用时，`details.name`（或 `occupiedByName`）里带占用人名，用于文案插值。 */
export function readOccupiedByName(details: unknown): string | null {
  if (typeof details !== 'object' || details === null) return null;
  const record = details as Record<string, unknown>;
  for (const key of ['name', 'occupiedByName', 'personName']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `details.code` 的业务细码；外层 `code` 可能是泛化的 CONFLICT/FORBIDDEN。 */
function readFailureDetailsCode(details: unknown): string | null {
  return isRecord(details) && typeof details['code'] === 'string' ? details['code'] : null;
}

/** `details` 里给用户看的中文原话（PSB 两种拼写都见过：`messageZh` / `message`）。 */
function readDetailsMessageZh(details: unknown): string | null {
  if (!isRecord(details)) return null;
  const messageZh = details['messageZh'];
  if (typeof messageZh === 'string' && messageZh.trim()) return messageZh.trim();
  const message = details['message'];
  if (typeof message === 'string' && message.trim()) return message.trim();
  return null;
}

/**
 * 把「订阅串流时没有 running 桌面访问」的 409 收敛成 Cindy 的结构化失败。
 *
 * PSB 0.1.180 的形态（`packages/server/src/http/routes/cindy-remote-access.ts`）：
 * `409 { error: { code, message?, details: { code:'NO_RUNNING_SESSION', workspaceId, state } } }`
 * ——`details.state ∈ none/starting/stopping/stopped/failed`，`message` 是可行动中文。
 *
 * 这里只认这一个机器码；其它 409 仍走通用失败映射（不能让别的冲突被误标成「去网页启动」）。
 * `state` 未知时归一成 `null`（渲染层落「去网页启动」那一档），**不猜**。
 */
export function readNoRunningSessionFailure(input: {
  code: string;
  message: string;
  details: unknown;
}): PsbRemoteFailure | null {
  const detailsCode = isRecord(input.details) ? input.details['code'] : undefined;
  const isNoRunningSession =
    detailsCode === PSB_NO_RUNNING_SESSION_CODE || input.code === PSB_NO_RUNNING_SESSION_CODE;
  if (!isNoRunningSession) return null;
  const rawState = isRecord(input.details) ? input.details['state'] : undefined;
  const state: PsbWorkspaceAccessState | null = isPsbWorkspaceAccessState(rawState)
    ? rawState
    : null;
  const message = input.message.trim() || readDetailsMessageZh(input.details) || null;
  return {
    code: PSB_CINDY_FAILURE_CODES.streamNoRunningSession,
    messageKey: psbNoRunningSessionMessageKey(state),
    message,
    streamAccessState: state,
  };
}

function psbFailureFromResponse(input: {
  status: number;
  code: string;
  message: string;
  details: unknown;
  /**
   * 这是**订阅串流**的失败：把 409「没有 running 桌面访问」解析成结构化失败。
   *
   * 只在订阅那条调用上开启：其它端点的 409 有不同的含义（占用冲突等），不能让它们被
   * 误标成「去 PSB 网页启动访问」。
   */
  mapNoRunningSession?: boolean;
}): PsbRemoteFailure {
  if (input.status === 409 && input.mapNoRunningSession === true) {
    const noRunning = readNoRunningSessionFailure(input);
    if (noRunning) return noRunning;
  }
  // CINDY-RW-17：业务码可能只出现在 `details.code`（外层是泛化的 FORBIDDEN / CONFLICT）。
  // 提升判据在共享契约（命中失败单表才算），两边只读这一份。
  const code = resolvePsbFailureCode(input) ?? input.code;
  const occupiedName = readOccupiedByName(input.details);
  const messageKey = psbMessageKeyForErrorCode(code);
  const vcs = readWorkspaceVcsNotice(input.details);
  return {
    code,
    messageKey,
    // 占用失败的 `message` **只放占用人名**（拿不到就空串）：IPC 只能跨进程带 code+message，
    // 渲染层据此回填 `{{name}}`；混进 PSB 的中文原文会让「人名」变成一整句话。
    //
    // 版本控制检查失败相反：`details.vcs.messageZh` 才是给用户看的事实（「工作区有未提交
    // 修改：2 个检出」），PSB 的 `error.message` 常常是空的，所以这里用它兜底。
    // 其它可行动失败（如 WORKSPACE_NOT_OCCUPIED / TOO_MANY_TUNNELS）的 `error.message` 是
    // PSB 的可读中文原话，保留为兜底 / 诊断行。
    message:
      messageKey === PSB_FAILURE_DESCRIPTORS.PSB_WORKSPACE_OCCUPIED_BY_OTHER.messageKey
        ? (occupiedName ?? '')
        : vcs
          ? input.message.trim() || vcs.messageZh
          : input.message,
    ...(vcs ? { vcs } : {}),
  };
}

/**
 * 从 PSB 错误 `details` 里读 `vcs`（CINDY-RW-10）。
 *
 * 只做形状解析；「路径是否属于同一工作区 / body 是否合法」由 `vcsNotice.ts` 在缓存与执行前
 * 校验（那需要 workspaceId）。这里返回 `undefined` 表示这次失败与版本控制检查无关。
 */
function readWorkspaceVcsNotice(details: unknown) {
  if (typeof details !== 'object' || details === null) return undefined;
  const raw = (details as Record<string, unknown>)['vcs'];
  if (raw === undefined) return undefined;
  return parseWorkspaceVcsNotice(raw) ?? undefined;
}

function unreachableFailure(detail: string): PsbRemoteFailure {
  return {
    code: PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.psbCode,
    messageKey: PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.messageKey,
    message: detail,
  };
}

/** 处置动作允许的方法（与共享契约 `WORKSPACE_VCS_ACTION_METHODS` 同口径；这里独立兜底）。 */
const REMOTE_ACTION_METHODS: readonly string[] = ['GET', 'POST', 'DELETE'];

/**
 * 服务端给的 action 路径在**发请求前**的本地校验（第二道，第一道在 `vcsNotice.ts`）。
 *
 * 只允许 Cindy 命名空间的相对路径：绝对 URL / 协议 / 反斜杠 / `..` / `#` / 控制字符全部拒绝，
 * 且**按 URL 归一化后的结果**判定（`%2e%2e` 会被 URL 解析器当作 `..`，只查字面 `..` 会漏）。
 * 这条判断必须与 workspaceId 无关地生效——即使上层漏了工作区绑定校验，也不能被指去任意主机。
 */
export function isAllowedPsbRemoteActionPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2_048) return false;
  if (!path.startsWith(`${PSB_CINDY_API_PREFIX}/`)) return false;
  // 归一化判据唯一来源：`resolvePsbUrl`（origin / 归一化 pathname / 命名空间三道）。
  try {
    resolvePsbUrl(path);
    return true;
  } catch {
    return false;
  }
}

function assertRemoteAction(input: { method: string; path: string }): void {
  if (!REMOTE_ACTION_METHODS.includes(input.method)) {
    throw createIpcError('INVALID_PARAMS', `unsupported remote action method: ${input.method}`);
  }
  if (!isAllowedPsbRemoteActionPath(input.path)) {
    throw createIpcError('INVALID_PARAMS', 'remote action path is not an allowed PSB path');
  }
}

/**
 * 占用 / 释放响应解析：工作区行 + 建议性 VCS 通知（0.1.180）。
 *
 * 外壳兼容 `{ workspace, vcs }` 与「工作区行内嵌 `vcs`」；`vcs` 只在 `dirty:true` 时返回。
 */
function parseWorkspaceOperation(data: unknown): PsbWorkspaceOperationOutcome | null {
  if (typeof data !== 'object' || data === null) return null;
  const row = data as Record<string, unknown>;
  const workspace = parsePsbRemoteWorkspace(row['workspace'] ?? row);
  if (!workspace) return null;
  return { workspace, vcs: readAdvisoryWorkspaceVcs(row) };
}

/**
 * 从处置动作的响应体里取**异步执行 id**（0.1.180 `clean-workspace` 返回 202 + operationId）。
 *
 * 形状宽松（`operationId` / `operation.id` / `id`）：PSB 只需给出稳定标记，Cindy 不解析它，
 * 只用来说明「清理已开始」；**不猜轮询端点**（见 `shared/psb-workspace-vcs.ts`）。
 */
export function readWorkspaceVcsOperationId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  const direct = record['operationId'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (typeof direct === 'number' && Number.isFinite(direct)) return String(direct);
  const operation = record['operation'];
  if (typeof operation === 'object' && operation !== null) {
    const nested = (operation as Record<string, unknown>)['id'];
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
    if (typeof nested === 'number' && Number.isFinite(nested)) return String(nested);
  }
  return null;
}

function mekaTransferRecord(input: unknown): Record<string, unknown> | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? input as Record<string, unknown>
    : null;
}

interface ResponseEnvelope {
  readonly data?: unknown;
  readonly error?: { readonly code?: unknown; readonly message?: unknown; readonly details?: unknown };
  /**
   * 平铺失败外壳：`{ code, message?, details? }`（PSB 0.1.180 的 409 在 Cindy 入口上可能这样
   * 直接给，契约摘要写的是 `{ code/error, … }`）。只作为 `error` 缺席时的兜底，不猜第三种形状。
   */
  readonly code?: unknown;
  readonly message?: unknown;
  readonly details?: unknown;
}

/**
 * 从失败外壳取 `code` / `message` / `details`：**唯一实现在共享契约**
 * （`readPsbFailureFields`，`streamViewer` 的 WS 升级失败也用它）。
 *
 * 两种外壳都是 PSB 侧真实存在过的形状（Cindy 入口统一 `{error}`；0.1.180 的 access 路由
 * 在网页命名空间上见过平铺），所以两种都读——但**只读这两种**，不递归猜。
 */
function readFailureFields(envelope: ResponseEnvelope | null): PsbFailureFields {
  return readPsbFailureFields(envelope);
}

function mekaVcsHttpFailure(
  status: number,
  envelope: ResponseEnvelope | null,
  workspaceId: string,
): 'auth-rejected' | 'rejected' | 'unknown' {
  const receipt = mekaVcsRecord(envelope?.error);
  if (!receipt || typeof receipt.message !== 'string' || !receipt.message.trim()) return 'unknown';
  const { code } = receipt;
  if (status === 401 && (code === PSB_ERROR_CODES.authRequired ||
    code === PSB_ERROR_CODES.authExpired || code === PSB_ERROR_CODES.authInvalid)) {
    return 'auth-rejected';
  }
  if (status === 403 && code === PSB_ERROR_CODES.identityNotLinked) return 'rejected';
  const details = mekaVcsRecord(receipt.details);
  if (details?.workspaceId !== workspaceId) return 'unknown';
  if (status === 400 && code === 'BAD_REQUEST' && details.code === 'BAD_REQUEST') return 'rejected';
  if (status === 403 && code === PSB_ERROR_CODES.workspaceNotOccupied) return 'rejected';
  if (status === 409 && (code === PSB_ERROR_CODES.occupiedByOther ||
    code === PSB_ERROR_CODES.clientOffline ||
    (code === 'CONFLICT' && details.code === 'WORKSPACE_NOT_READY'))) return 'rejected';
  return 'unknown';
}

function parseEnvelope(text: string): ResponseEnvelope | null {
  if (text.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as ResponseEnvelope;
  } catch {
    return null;
  }
}

export interface PsbApi {
  /** Generic JSON request within the Cindy remote-project namespace. */
  remoteProjectRequest(input: {
    method: 'GET' | 'POST' | 'DELETE';
    path: string;
    body?: unknown;
    artifact?: boolean;
    canSend?: () => boolean;
  }): Promise<unknown>;
  streamRemoteProjectArtifact(path: string, signal: AbortSignal, canSend: () => boolean): Promise<Response>;
  prepareMekaDispatch(input: MekaRemoteTaskDispatchInput): Promise<{
    input: MekaRemoteTaskDispatchInput;
    canSend: () => boolean;
    mekaOnRejected?: () => void;
  } | undefined>;
  mekaWorkspaceTransferRecipients(workspaceId: string, mekaReconcile?: boolean): Promise<MekaWorkspaceTransferCandidates>;
  mekaTransferWorkspace(input: MekaWorkspaceTransferRequest): Promise<MekaWorkspaceTransferResult>;
  listWorkspaces(input?: {
    clientId?: string;
    readyOnly?: boolean;
  }): Promise<PsbRemoteWorkspace[]>;  listClients(): Promise<PsbRemoteClient[]>;
  listProjectTemplates(): Promise<PsbProjectTemplate[]>;
  createWorkspace(input: PsbCreateWorkspaceRequest): Promise<PsbRemoteWorkspace>;
  getWorkspace(workspaceId: string): Promise<PsbRemoteWorkspace>;
  mekaWorkspaceVcs(input: MekaVcsRequest): Promise<MekaVcsResult>;
  /**
   * 读某工作区的服务器现场（`GET …/workspaces/:id/server`）。
   *
   * 返回值区分 `unsupported`（旧 PSB 没有路由）/ `unavailable`（这次没读到）——页面据此决定
   * 是「降级成不支持」还是「保留上一次状态」，不把网络抖动画成「没有服务器」。
   */
  workspaceServerStatus(workspaceId: string): Promise<PsbWorkspaceServerStatusResult>;
  mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest, signal?: AbortSignal): Promise<MekaWorkspaceServerLogsResult>;
  /**
   * 发起一条服务器动作（`POST …/server/actions`）。
   *
   * 受理返回 `{kind:'accepted', operationId}`；**写失败不重放**，非 2xx 只映射成
   * rejected/unsupported/unavailable（未占用 / 被他人占用 / BUSY / 旧端）。
   */
  workspaceServerAction(input: PsbWorkspaceServerActionInput): Promise<PsbWorkspaceServerActionResult>;
  /** 轮询一次服务器动作的进度/终态（只读，不重发动作）。 */
  workspaceServerOperation(input: {
    workspaceId: string;
    operationId: string;
  }): Promise<PsbWorkspaceServerOperationViewResult>;
  /**
   * 占用工作区（PSB 侧幂等）。
   *
   * 0.1.180 起占用**恒成功**（除权限 / 被他人占用 / 不存在等原有错误）；成功响应里可能带
   * 一份**建议性**版本控制通知（`data.vcs`，`advisory:true`）。旧版 PSB 仍可能用
   * `409 WORKSPACE_VCS_*` 拒绝，那条兼容路径由 `PsbClientError.failure.vcs` 承载。
   */
  occupyWorkspace(workspaceId: string, note?: string): Promise<PsbWorkspaceOperationOutcome>;
  releaseWorkspace(workspaceId: string): Promise<PsbWorkspaceOperationOutcome>;
  updateWorkspaceNote(input: PsbWorkspaceNoteUpdateRequest): Promise<PsbWorkspaceNoteUpdateResult>;
  unityPlaymode(input: PsbWorkspaceUnityPlaymodeRequest): Promise<PsbWorkspaceUnityPlaymodeResult>;
  readMekaWorkspaceRelease: MekaWorkspaceReleaseBridge['readMekaWorkspaceRelease'];
  releaseMekaWorkspaceWithTeardown: MekaWorkspaceReleaseBridge['releaseMekaWorkspaceWithTeardown'];
  /**
   * 执行 PSB 下发的一条处置动作（CINDY-RW-10 版本控制 notice 的 `actions[]`）。
   *
   * 这是**唯一**按「服务端给的 method/path」发请求的入口：调用方（`index.ts`）已用
   * `vcsNotice.ts` 校验过路径属于同一个工作区、body 在白名单内；这里再兜一次形状校验，
   * 绝不放行绝对 URL / 跨域 / 非 Cindy 命名空间。Bearer、401 单次重签、20s 超时与 4MiB
   * 响应上限与其它调用同一口径。
   *
   * 返回 `data` 原值（`inspect-vcs` 是详情对象，其余通常是 `null`）；业务失败照常抛
   * `PsbClientError`（带 `vcs` 时由调用方重新缓存）。
   */
  runRemoteAction(input: {
    method: 'GET' | 'POST' | 'DELETE';
    path: string;
    body?: Readonly<Record<string, unknown>>;
  }): Promise<unknown>;
  listSessions(workspaceId: string): Promise<PsbRemoteSession[]>;
  /**
   * 新建会话。返回里的 `workspace` 是**创建前读到的**那一行：读工作区失败会发生在创建之前，
   * 绝不会「会话建好了却拿不到工作区，于是把 sessionId 丢掉」（见实现注释）。
   */
  createSession(input: PsbCreateSessionRequest): Promise<{
    session: PsbRemoteSession;
    workspace: PsbRemoteWorkspace;
  }>;
  getSession(sessionId: string, onMekaWorkspaceList?: (rows: readonly PsbRemoteWorkspace[]) => void): Promise<{
    session: PsbRemoteSession;
    workspace: PsbRemoteWorkspace;
  }>;
  getSessionTarget(sessionId: string): Promise<{ session: PsbRemoteSession; workspace: PsbRemoteWorkspace | null }>;
  /**
   * 订阅某工作区的串流（PSB 0.1.172 工作区级服务接口）。
   *
   * 只解析该工作区当前 `running` 的**桌面访问会话**并返回它的 id：**不创建任何 Agent 会话**。
   * 没有 running 访问会话时 PSB 回 **409**，body 里带
   * `error.details.code='NO_RUNNING_SESSION'` + `details.state`（none/starting/stopping/
   * stopped/failed）与可行动中文；本函数把它解析成
   * `failure.code='PSB_STREAM_NO_RUNNING_SESSION'` + `failure.streamAccessState`，调用方据此
   * 选文案与是否重试（见 `readNoRunningSessionFailure`）。**不要**在这里自动拉访问：CINDY-RW-17
   * 起拉起访问是启动串流的**必经步骤**，由调用方先调 `ensureWorkspaceAccess`（失败带码）。
   */
  subscribeWorkspaceStream(workspaceId: string): Promise<PsbWorkspaceStreamSubscription>;
  /**
   * **幂等 ensure** 该工作区的桌面访问（CINDY-RW-17，PSB 0.1.183）。
   *
   * `POST /api/cindy/remote/workspaces/:id/access/start`：工作区空闲未占用 → 403
   * `WORKSPACE_NOT_OCCUPIED`（用户确认占用后重试）；被他人占用 → 409
   * `WORKSPACE_OCCUPIED_BY_OTHER`；成功 202（开始启动）/ 200（已在 starting 或 running，
   * `attached:true`）。解析见 {@link PsbWorkspaceAccessStartResult}。
   */
  startWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessStartResult>;
  /**
   * 读该工作区桌面访问的当前状态（`GET …/access` 的 `data.access.state`）。
   *
   * `null` = PSB 没给 / 给了 Cindy 不认识的词（不猜成某个已知状态）。
   */
  readWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessState | null>;
  readMekaWorkspaceViewerCount(workspaceId: string): Promise<number | null>;
  /**
   * **网页同款状态机**确保桌面访问到 `running`：读 access → 终态（none/stopped/failed）
   * 才 `POST access/start` → 轮询 `GET access` 到 running。
   *
   * - `running` → 直接返回，**不 POST**；
   * - `starting` → 只轮询（不重复 POST，重复 POST 在 PSB 是幂等 attach，但没必要）；
   * - `stopping` → 先等它落定，再 POST start，再轮询；
   * - `none` / `stopped` / `failed` / 未知词 → POST start（幂等）→ 轮询到 running。
   *
   * ## fatal 语义（调用方决定是否致命）
   *
   * 本函数**不抛异常**，把失败收敛成可行动的失败码：403 `WORKSPACE_NOT_OCCUPIED` →
   * `reason:'not-occupied'`；409 `WORKSPACE_OCCUPIED_BY_OTHER` → `reason:'occupied-by-other'`；
   * 404/405/`UNIMPLEMENTED`（旧 PSB）→ `reason:'unsupported'`（调用方退回直接订阅）；
   * 预算用尽 → `reason:'timeout'`（`failure` 带 `PSB_STREAM_ACCESS_STARTING` 等可行动码）。
   * 调用方（`adminService.streamStart`）在启动串流这条路径上把它当**闸门**：除 `unsupported`
   * 外一律带码抛出。
   *
   * 轮询预算默认 {@link PSB_ACCESS_POLL_DEFAULT}（90s，覆盖 Unity / 虚拟桌面冷启动），
   * 单次请求超时被压到剩余预算内（总预算 = deadline）。
   */
  ensureWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessEnsureOutcome>;
  stopSession(sessionId: string): Promise<void>;
  getStreamStatus(sessionId: string): Promise<PsbSessionStreamStatus>;
}

/**
 * `ensureWorkspaceAccess` 失败时的可归因分类（**调用方决定是否致命**）。
 *
 * - `unsupported`：旧 PSB 没有这条路由（404/405/`UNIMPLEMENTED`）→ **不致命**，退回直接订阅
 *   （订阅的 409 会给出可行动文案）；
 * - `not-occupied`：工作区空闲未占用（403 `WORKSPACE_NOT_OCCUPIED`）→ 由用户确认占用后重试；
 * - `occupied-by-other`：被他人占用（409）→ 等待 / 换工作区；
 * - `timeout`：预算内没到 `running`（`failure` 带按最后观察状态的 wait 文案码）；
 * - `failed`：其它业务 / 网络 / 协议失败（`failure` 为可归因形状或本地诊断码）。
 */
export type PsbWorkspaceAccessEnsureReason =
  | 'unsupported'
  | 'not-occupied'
  | 'occupied-by-other'
  | 'timeout'
  | 'failed';

export type PsbWorkspaceAccessEnsureOutcome =
  | {
      readonly ok: true;
      readonly state: 'running';
      /** `true` = 是这次调用把它从非 running 拉到 running（发出了 start 或等待它落定）。 */
      readonly startedByThisCall: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: PsbWorkspaceAccessEnsureReason;
      /** `unsupported` 时为 `null`；其余原因带可归因失败（跨 IPC 前由调用方 `PsbClientError` 抛出）。 */
      readonly failure: PsbRemoteFailure | null;
    };

/**
 * 占用 / 释放的返回值：工作区行 + （0.1.180）建议性版本控制通知。
 *
 * `vcs` 只在服务端说「检出脏」时是非空；`dirty:false` / 字段缺省都是 `null`（不提示）。
 */
export interface PsbWorkspaceOperationOutcome {
  readonly workspace: PsbRemoteWorkspace;
  readonly vcs: WorkspaceVcsNotice | null;
}

/**
 * `ensureWorkspaceAccess` 的**总预算**（生产默认，CINDY-RW-17）。
 *
 * `totalMs` 是硬 deadline：无论轮询次数与单次请求超时怎么配，整条「启动访问」最多占用这么久。
 * 90s 覆盖 Unity / 虚拟桌面的冷启动（旧值 5s 在真机上几乎必然超时，那时它还只是可选增强）；
 * `attempts` / `intervalMs` 只是节奏上限（短预算时提前结束）。
 */
export const PSB_ACCESS_POLL_DEFAULT = {
  attempts: 180,
  intervalMs: 500,
  totalMs: 90_000,
} as const;

/**
 * 「拉起访问」失败的归因：哪些算「旧 PSB 没有这条路由」（非致命、退回直接订阅）。
 *
 * 只有 404 / 405 与它们的等价业务码。**403 不再算**：CINDY-RW-17 起 Cindy Bearer 已放行，
 * 403 是 PSB 的业务守卫（`WORKSPACE_NOT_OCCUPIED`）或真实鉴权失败，必须原样交给上层。
 */
function isAccessEnsureRouteUnavailable(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  if (error.status === 404 || error.status === 405) return true;
  switch (error.failure.code) {
    case PSB_ERROR_CODES.notFound:
    case 'UNSUPPORTED':
    case 'NOT_IMPLEMENTED':
    case 'ROUTE_NOT_FOUND':
    case 'HTTP_404':
    case 'HTTP_405':
      return true;
    default:
      return false;
  }
}

/** 预算用尽 / access 落回非 running 时的可行动失败（复用「没有 running 访问」三档单表）。 */
function accessStateFailure(state: PsbWorkspaceAccessState | null): PsbRemoteFailure {
  return {
    code: psbNoRunningSessionIpcCode(state),
    messageKey: psbNoRunningSessionMessageKey(state),
    message: null,
    streamAccessState: state,
  };
}

/** 轮询间隔（尊重 `unref`：主进程退出时不该被一条等待拖住）。 */
function waitForAccessPoll(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function createPsbApi(deps: PsbApiDeps): PsbApi {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const mekaVcsReads = new Map<string, Promise<MekaVcsResult>>();
  const mekaVcsRevisionReads = new Map<string, { key: string; result: Promise<MekaVcsResult> }>();
  const mekaVcsCursors = new Map<string, { binding: string; expiresAt: number }>();
  const mekaVcsBranchCandidates = new Map<string, {
    result: MekaVcsGitBranches; workspace: { key: string; clientId: string }; expiresAt: number; binding: string;
  }>();
  const mekaVcsBranchAttempts = new Map<string, MekaVcsBranchAttempt>();
  const mekaVcsExecutionPlans = new Map<string, MekaVcsExecutionPlan>();
  const mekaVcsExecutionPrepares = new Set<string>();
  const mekaVcsExecutionAttempts = new Map<string, MekaVcsExecutionAttempt>();
  const mekaVcsRestoreSnapshots = new Map<string, MekaVcsRestoreSnapshot>();
  const mekaVcsRestoreProofs = new Map<string, MekaVcsRestoreProof>();
  /** 同一身份/仓库/快照/文件的 diff 读取去重：选中抖动只保留一条 POST。 */
  const mekaVcsFileDiffReads = new Map<string, Promise<MekaVcsResult>>();
  /** 每个 workspace 只保留一条 diff 轮询；选中新文件时取消上一条的后续 PSB 请求。 */
  const mekaVcsFileDiffControllers = new Map<
    string,
    { readonly key: string; readonly controller: AbortController }
  >();
  /** 服务器管理路由能力证据：成功读过状态/动作/操作后才把后续 404 视为「已过期」。 */
  const workspaceServerEvidence = new Set<string>();
  const mekaWorkspaceLogReads = new Map<string, Promise<MekaWorkspaceServerLogsResult>>();
  const mekaWorkspaceLogRetryAt = new Map<string, number>();
  /** 文件 diff 提交已被 202 受理过的 workspace：轮询 404 是过期，不是旧端。 */
  const mekaVcsFileDiffEvidence = new Set<string>();
  const mekaVcsCatalogues = new Map<string, {
    verifiedGitRevert: boolean; filesSupported: boolean; expiresAt: number;
    /**
     * 客户端上报的同步能力；`undefined` = 旧客户端没上报（**能力未知**），不能当成空数组。
     *
     * 未知时让 PSB server 决定（它会按平台/版本拒绝不支持的写）；只有服务端明确给出
     * 不含该动作的列表时才在本地拦下。把未知当成 `[]` 会让 UI 降级后按钮可见但点击
     * 永远 rejected，请求根本到不了已修好的服务端。
     */
    syncActions: readonly ('fetch' | 'pull' | 'push')[] | undefined;
    fileDiff: boolean;
    aheadBehind: boolean;
    execution?: MekaVcsExecutionCatalogue;
    repositories: ReadonlyMap<string, {
      binding: string; version: number; kind: 'p4' | 'git'; mekaP4OpenedOnly: boolean;
      revisionVersion: number; revisions: boolean; verifiedBranchSwitch: boolean;
    }>;
  }>();
  let mekaVcsCatalogueVersion = 0;
  const mekaAttempts = deps.mekaTransferAttempts ?? new Map<string, MekaTransferAttempt>();

  function mekaExecutionCatalogue(
    repositories: readonly MekaVcsRepository[],
    actions: readonly MekaVcsExecutionAction[],
    previous: { expiresAt: number; execution?: MekaVcsExecutionCatalogue } | undefined,
    now: number,
  ): MekaVcsExecutionCatalogue {
    const binding = JSON.stringify([[...actions].sort(), repositories.map((repo) =>
      JSON.stringify([repo.id, repo.kind, repo.relPath, repo.rootCheckout, repo.available])).sort()]);
    if (previous && previous.expiresAt > now && previous.execution?.binding === binding) return previous.execution;
    return { version: ++mekaVcsCatalogueVersion, binding, actions,
      repositories: new Map(repositories.map((repo) => [repo.id, repo.kind])),
      inventory: new Map(repositories.map((repo) => [repo.id, repo])) };
  }

  function storeMekaWorkspaceEvidence<T>(entries: Map<string, T>, key: string, value: T) {
    entries.delete(key);
    if (entries.size >= MEKA_VCS_CATALOGUE_LIMIT) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    entries.set(key, value);
  }

  function hasMekaRestoreEvidence(key: string, proof: MekaVcsRestoreProof) {
    return mekaVcsRestoreSnapshots.get(key) === proof.snapshot && proof.snapshot.expiresAt > Date.now();
  }

  /**
   * 旧 PSB 没有这条路由：404/405 与它们的等价业务码。
   *
   * 这是 `psbClient` 内**跨能力**的降级判据：服务器管理把整个分类降成「不支持」，文件 diff
   * 把面板降成「这版客户端看不了差异」；两者都不该被画成「读取失败 / 文件坏了」。
   */
  function isPsbRouteUnsupported(error: unknown): boolean {
    if (!(error instanceof PsbClientError)) return false;
    if (error.status === 404 || error.status === 405) return true;
    switch (error.failure.code) {
      case PSB_ERROR_CODES.notFound:
      case 'UNSUPPORTED':
      case 'NOT_IMPLEMENTED':
      case 'ROUTE_NOT_FOUND':
      case 'HTTP_404':
      case 'HTTP_405':
        return true;
      default:
        return false;
    }
  }

  /**
   * 旧 PSB 的 `onRequest` 白名单在路由匹配前就拒绝未注册的 Cindy 路径：403 + `FORBIDDEN`。
   * 它不是业务权限（业务权限走 WORKSPACE_NOT_OCCUPIED 等 details.code），只在**没有成功证据**时
   * 当作「这版 PSB 没有该接口」。
   */
  function isPsbOldRouteForbidden(error: unknown): boolean {
    return error instanceof PsbClientError && error.status === 403 &&
      error.failure.code === PSB_ERROR_CODES.forbidden;
  }

  function workspaceServerEvidenceKey(workspaceId: string): string {
    const auth = deps.getAuthState();
    const identity = resolvePsbConnectionIdentity(auth);
    return JSON.stringify([
      resolvePsbEndpoint().origin,
      auth.dataOwnerId ?? null,
      identity.kind === 'ready' ? identity.identity.orgSlug : null,
      identity.kind === 'ready' ? identity.identity.membershipId : null,
      workspaceId,
    ]);
  }

  /** 网络 / 协议失败：保留上次状态或给「暂时读不到」，不当作业务拒绝。 */
  function isPsbTransportFailure(error: unknown): boolean {
    return error instanceof PsbClientError &&
      (error.failure.code === PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.psbCode ||
        error.failure.code === PSB_LOCAL_DIAGNOSTIC_CODES.protocol);
  }

  /** 服务器动作里可行动的拒绝码：未占用 / 被他人占用 / 客户端离线 / BUSY / 参数错。 */
  function workspaceServerRejectedResult(error: PsbClientError): PsbWorkspaceServerActionResult {
    return {
      kind: 'rejected',
      code: error.failure.code,
      message: error.failure.message ?? null,
    };
  }

  /** 读 `{data:{status}}` 或 `{data: status}`（旧/新服务端两种外壳都见过）。 */
  function readWorkspaceServerStatusPayload(data: unknown) {
    if (isRecord(data) && 'status' in data) return readPsbWorkspaceServerStatus(data['status']);
    return readPsbWorkspaceServerStatus(data);
  }

  /** 读操作记录：PSB Cindy 入口可能包一层 `{operation}`；两种都认。 */
  function readWorkspaceOperationPayload(data: unknown): PsbWorkspaceServerOperation | null {
    if (isRecord(data) && isRecord(data['operation'])) {
      return readPsbWorkspaceServerOperation(data['operation']);
    }
    return readPsbWorkspaceServerOperation(data);
  }

  async function workspaceServerStatus(workspaceId: string): Promise<PsbWorkspaceServerStatusResult> {
    const evidenceKey = workspaceServerEvidenceKey(workspaceId);
    const known = workspaceServerEvidence.has(evidenceKey);
    try {
      const result = await call<PsbWorkspaceServerStatusResult>(
        'workspace-server-status',
        PSB_CINDY_ROUTES.workspaceServer(workspaceId),
        {
          timeoutMs: PSB_WORKSPACE_SERVER_STATUS_TIMEOUT_MS,
          parse: (data) => {
            const status = readWorkspaceServerStatusPayload(data);
            return status ? { kind: 'ready', status } : null;
          },
        },
      );
      if (result.kind === 'ready') workspaceServerEvidence.add(evidenceKey);
      return result;
    } catch (error) {
      // 旧 PSB 没有这条路由时通常是 403（Bearer 白名单）+ FORBIDDEN；有成功证据后才是真权限失败。
      if (isPsbOldRouteForbidden(error)) {
        if (!known) return { kind: 'unsupported' };
        throw error;
      }
      if (isPsbRouteUnsupported(error)) {
        // 曾成功过说明路由存在：这次 404 更像是工作区已删除/操作过期，保留上次现场。
        return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      }
      if (isPsbTransportFailure(error)) return { kind: 'unavailable' };
      // 鉴权 / 权限 / 未知业务失败照常抛给 IPC：轮询钩子保留上次状态，不把账号问题画成「没服务器」。
      throw error;
    }
  }

  async function mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest, signal?: AbortSignal): Promise<MekaWorkspaceServerLogsResult> {
    const request = readMekaWorkspaceServerLogsRequest(input);
    if (!request) throw createIpcError('INVALID_PARAMS', 'Invalid workspace server logs request');
    const { workspaceId, service, ownerGeneration } = request;
    if (signal?.aborted || deps.getAuthState().ownerGeneration !== ownerGeneration) return { kind: 'failed', reason: 'auth' };
    const scope = mekaVcsReadKey(workspaceId);
    if (scope === null) return { kind: 'failed', reason: 'auth' };
    const sameIdentity = () => !signal?.aborted && mekaVcsReadKey(workspaceId) === scope;
    const now = Date.now();
    for (const [key, retryAt] of mekaWorkspaceLogRetryAt) {
      if (retryAt <= now) mekaWorkspaceLogRetryAt.delete(key);
    }
    const retryAt = mekaWorkspaceLogRetryAt.get(scope);
    if (retryAt !== undefined) return { kind: 'failed', reason: 'rate-limited', retryAt };
    const key = JSON.stringify([scope, service]);
    const existing = signal ? undefined : mekaWorkspaceLogReads.get(key);
    if (existing) return existing;

    const mekaPath = PSB_CINDY_ROUTES.mekaWorkspaceServerLogs(workspaceId, service);
    const read = call<MekaWorkspaceServerLogsResult>('meka-workspace-server-logs', mekaPath, {
      canSend: sameIdentity,
      signal,
      redirect: 'error',
      timeoutMs: MEKA_WORKSPACE_SERVER_LOGS_TIMEOUT_MS,
      parse: (data, status) => status === 200 ? readMekaWorkspaceServerLogsResult(data, service) : null,
      mekaParseExpectedFailure: (status, envelope) => {
        const error = envelope?.error;
        if (status === 404 && isRecord(error) && error.code === PSB_ERROR_CODES.notFound &&
            error.message === `No route for GET ${mekaPath}.`) return { kind: 'unsupported' };
        if (status === 400 && isRecord(error) &&
            (error.code === 'UNKNOWN_SERVICE' || (isRecord(error.details) && error.details.code === 'UNKNOWN_SERVICE') ||
              (error.code === 'BAD_REQUEST' && error.message === '未知的服务器进程。'))) {
          return { kind: 'failed', reason: 'unknown-service' };
        }
        // PSB's old Cindy route allowlist runs after identity verification and before routing.
        if (status === 403 && isRecord(error) && error.code === PSB_ERROR_CODES.forbidden &&
            error.message === '这个 Cindy 身份不能访问该接口。' && error.details === undefined) {
          return { kind: 'unsupported' };
        }
        return null;
      },
    }).then((result): MekaWorkspaceServerLogsResult => {
      return sameIdentity() ? result : { kind: 'failed', reason: 'auth' };
    }).catch((error: unknown): MekaWorkspaceServerLogsResult => {
      if (!sameIdentity()) return { kind: 'failed', reason: 'auth' };
      if (!(error instanceof PsbClientError)) return { kind: 'failed', reason: 'invalid' };
      const { status, failure, detailsCode } = error;
      if (status === 401 || failure.code === PSB_ERROR_CODES.authRequired) return { kind: 'failed', reason: 'auth' };
      const hasCode = (code: string) => failure.code === code || detailsCode === code;
      if (status === 403 && hasCode(PSB_ERROR_CODES.workspaceNotOccupied)) return { kind: 'failed', reason: 'not-occupied' };
      if (status === 409 && (hasCode(PSB_ERROR_CODES.occupiedByOther) || hasCode('RELEASE_IN_PROGRESS') ||
          hasCode('WORKSPACE_RESIDUAL_UNRESOLVED'))) {
        return { kind: 'failed', reason: 'forbidden' };
      }
      if (status === 403) return { kind: 'failed', reason: 'forbidden' };
      if (status === 404) {
        if (hasCode(PSB_ERROR_CODES.notFound)) return { kind: 'failed', reason: 'not-found' };
        if (!detailsCode && ['HTTP_404', 'ROUTE_NOT_FOUND'].includes(failure.code)) return { kind: 'unsupported' };
      }
      if (status === 429) {
        const retryAt = Math.max(mekaWorkspaceLogRetryAt.get(scope) ?? 0,
          Date.now() + Math.max(2_000, error.retryAfterMs ?? MEKA_WORKSPACE_SERVER_LOGS_DEFAULT_RATE_LIMIT_MS));
        storeMekaWorkspaceEvidence(mekaWorkspaceLogRetryAt, scope, retryAt);
        return { kind: 'failed', reason: 'rate-limited', retryAt };
      }
      if (failure.code === PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.psbCode ||
          failure.code === PSB_ERROR_CODES.clientOffline || status === 408 || status === 409 ||
          (status !== null && status >= 500)) return { kind: 'failed', reason: 'unavailable' };
      return { kind: 'failed', reason: 'invalid' };
    }).finally(() => { if (!signal) mekaWorkspaceLogReads.delete(key); });
    if (!signal) mekaWorkspaceLogReads.set(key, read);
    return read;
  }

  async function workspaceServerAction(
    input: PsbWorkspaceServerActionInput & { [PSB_WORKSPACE_SERVER_START_GUARD]?: () => boolean },
  ): Promise<PsbWorkspaceServerActionResult> {
    const request = readPsbWorkspaceServerActionInput(input);
    if (!request) throw createIpcError('INVALID_PARAMS', 'invalid workspace server action');
    const admitted = deps.getAuthState();
    const identity = resolvePsbConnectionIdentity(admitted);
    if (identity.kind !== 'ready') {
      return { kind: 'rejected', code: PSB_FAILURE_DESCRIPTORS.PSB_AUTH_REQUIRED.psbCode, message: null };
    }
    const guard = input[PSB_WORKSPACE_SERVER_START_GUARD];
    const canSend = () => {
      const state = deps.getAuthState();
      const current = resolvePsbConnectionIdentity(state);
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId &&
        (!guard || (guard() && !state.ownerBoundaryPending && state.dataOwnerId === admitted.dataOwnerId &&
          state.ownerGeneration === admitted.ownerGeneration));
    };
    let dispatched = false;
    const denied = { kind: 'rejected', code: 'PRECONDITION_FAILED', message: null } as const;
    if (guard && !canSend()) return denied;
    const evidenceKey = workspaceServerEvidenceKey(request.workspaceId);
    const known = workspaceServerEvidence.has(evidenceKey);
    try {
      const result = await call<PsbWorkspaceServerActionResult>(
        'workspace-server-action',
        PSB_CINDY_ROUTES.workspaceServerActions(request.workspaceId),
        {
          method: 'POST',
          body: {
            action: request.action,
            ...('config' in request ? { config: request.config } : {}),
            ...('address' in request ? { address: request.address } : {}),
          },
          timeoutMs: PSB_WORKSPACE_SERVER_ACTION_TIMEOUT_MS,
          canSend,
          ...(guard ? { redirect: 'error' as const, onDispatch: () => { dispatched = true; } } : {}),
          parse: (data) => {
            const operationId = readPsbWorkspaceServerAcceptedFor(data, request);
            return operationId ? { kind: 'accepted', operationId } : null;
          },
        },
      );
      workspaceServerEvidence.add(evidenceKey);
      return result;
    } catch (error) {
      if (guard && !dispatched && !canSend()) return denied;
      if (isPsbOldRouteForbidden(error) && !known) return { kind: 'unsupported' };
      if (isPsbRouteUnsupported(error)) return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      if (isPsbTransportFailure(error)) return { kind: 'unavailable' };
      if (error instanceof PsbClientError &&
        (error.status === 400 || error.status === 403 || error.status === 409)) {
        return workspaceServerRejectedResult(error);
      }
      throw error;
    }
  }

  async function workspaceServerOperation(input: {
    workspaceId: string;
    operationId: string;
  }): Promise<PsbWorkspaceServerOperationViewResult> {
    if (!readPsbWorkspaceServerOperationId(input.operationId)) {
      throw createIpcError('INVALID_PARAMS', 'invalid server operation id');
    }
    const evidenceKey = workspaceServerEvidenceKey(input.workspaceId);
    const known = workspaceServerEvidence.has(evidenceKey);
    try {
      const result = await call<PsbWorkspaceServerOperationViewResult>(
        'workspace-server-operation',
        PSB_CINDY_ROUTES.workspaceServerOperation(input.workspaceId, input.operationId),
        {
          timeoutMs: PSB_WORKSPACE_SERVER_OPERATION_TIMEOUT_MS,
          parse: (data) => {
            const view = readWorkspaceOperationPayload(data);
            // 回执必须还是本次请求的那条操作；坏代理/错路由不能把别的终态画到这次动作上。
            if (!view || view.operationId !== input.operationId) return null;
            return { kind: 'operation', view };
          },
        },
      );
      if (result.kind === 'operation') workspaceServerEvidence.add(evidenceKey);
      return result;
    } catch (error) {
      if (isPsbOldRouteForbidden(error)) return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      if (isPsbRouteUnsupported(error)) {
        // 曾成功读过 server 说明路由存在；404 是操作过期/PSB 重启，不是「版本不支持」。
        return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      }
      if (isPsbTransportFailure(error)) return { kind: 'unavailable' };
      throw error;
    }
  }

  /**
   * 读仓库同步动作的终态；`null` = 形状不认识（不能猜成功）。
   *
   * PSB 真实 `done.result` 形如 `{action, outcome:{repositoryId,kind,action,ok,affected,
   * resultZh}, errorZh}`：`repositoryId/ok/affected` 在嵌套 `outcome`，**顶层不必有**。
   * 顶层字段只作为旧服务端的兼容回退，不能因此把真实成功判成 unknown。
   */
  function mekaRepositorySyncOutcome(
    value: unknown,
    input: Extract<MekaVcsRequest, { action: 'fetch' | 'pull' | 'push' }>,
  ): {
    readonly ok: boolean;
    readonly resultZh?: string;
    readonly errorZh?: string | null;
    readonly affected?: number;
  } | null {
    const row = mekaVcsRecord(value);
    if (!row) return null;
    const outcome = mekaVcsRecord(row.outcome) ?? row;
    const repositoryId = outcome.repositoryId ?? row.repositoryId;
    const action = outcome.action ?? row.action;
    if (repositoryId !== input.repositoryId || action !== input.action) return null;
    if (typeof outcome.ok !== 'boolean') return null;
    const affected = typeof outcome.affected === 'number' &&
      Number.isSafeInteger(outcome.affected) && outcome.affected >= 0
      ? outcome.affected
      : undefined;
    const resultZh = typeof outcome.resultZh === 'string' && outcome.resultZh.trim()
      ? outcome.resultZh
      : undefined;
    const errorZh = row.errorZh === undefined
      ? (typeof outcome.errorZh === 'string' ? outcome.errorZh : null)
      : (typeof row.errorZh === 'string' ? row.errorZh : null);
    return { ok: outcome.ok, ...(resultZh ? { resultZh } : {}), errorZh, ...(affected === undefined ? {} : { affected }) };
  }

  /** rescan 终态里的改动数：PSB 扫描结果 `{action:'scan', scan:{total,...}}`。 */
  function mekaRescanAffected(value: unknown): number | undefined {
    const row = mekaVcsRecord(value);
    if (!row || row.action !== 'scan') return undefined;
    const scan = mekaVcsRecord(row.scan);
    const total = scan?.total;
    return typeof total === 'number' && Number.isSafeInteger(total) && total >= 0
      ? total
      : undefined;
  }

  /**
   * 重新发现 + 扫描改动（PSB `POST …/vcs/actions {action:'rescan'}`，只读）。
   *
   * 不自己实现 p4 reconcile / git status；只接 PSB 已有动作并轮询终态。省略 repositoryId
   * 表示全仓重新发现，成功后清掉本地 catalogue，让下一次读取重新拿仓库列表。
   */
  async function mekaWorkspaceRescan(
    input: Extract<MekaVcsRequest, { action: 'rescan' }>,
  ): Promise<MekaVcsResult> {
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    if (identity.kind !== 'ready') return { kind: 'rejected' };
    const canSend = () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
    let operationId: string;
    try {
      operationId = await call<string>(
        'meka-vcs-rescan',
        PSB_CINDY_ROUTES.workspaceVcsActions(input.workspaceId),
        {
          method: 'POST',
          body: { action: 'rescan', ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}) },
          canSend,
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt &&
              receipt.workspaceId === input.workspaceId &&
              receipt.action === 'rescan' &&
              (receipt.repositoryId === null || receipt.repositoryId === undefined ||
                receipt.repositoryId === input.repositoryId) &&
              typeof receipt.operationId === 'string' &&
              receipt.operationId.trim() !== '' &&
              receipt.operationId.length <= 64
              ? receipt.operationId
              : null;
          },
        },
      );
    } catch (error) {
      if (isPsbRouteUnsupported(error) || isPsbOldRouteForbidden(error)) {
        return { kind: 'mekaReadUnsupported' };
      }
      if (error instanceof PsbClientError &&
        (error.status === 400 || error.status === 409)) return { kind: 'rejected' };
      return { kind: 'unknown' };
    }

    const startedAt = Date.now();
    const deadline = startedAt + MEKA_VCS_RESCAN_OBSERVE_MS;
    while (Date.now() < deadline) {
      if (!canSend()) return { kind: 'unknown' };
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: PsbWorkspaceServerOperation | null = null;
      try {
        view = await call<PsbWorkspaceServerOperation | null>(
          'meka-vcs-rescan-operation',
          PSB_CINDY_ROUTES.workspaceVcsOperation(input.workspaceId, operationId),
          {
            timeoutMs: Math.min(MEKA_VCS_RESCAN_OP_TIMEOUT_MS, Math.max(1, remaining)),
            parse: (data) => readWorkspaceOperationPayload(data),
          },
        );
      } catch (error) {
        // 旧端没有 operations 读口：动作可能已执行，给 unknown 让用户刷新确认，不谎报「不支持」。
        if (isPsbOldRouteForbidden(error) || isPsbRouteUnsupported(error)) return { kind: 'unknown' };
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) return { kind: 'unknown' };
        if (view.state === 'succeeded') {
          const affected = mekaRescanAffected(view.result);
          // 扫描结果会改变仓库列表/改动清单：清掉本地目录缓存，下一次读取重新发现。
          const scope = mekaVcsReadKey(input.workspaceId);
          if (scope) mekaVcsCatalogues.delete(scope);
          return {
            kind: 'accepted',
            operationId,
            ...(affected === undefined ? {} : { affected }),
            ...(view.errorZh ? { errorZh: view.errorZh } : {}),
          };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          return { kind: 'rejected', ...(view.errorZh ? { errorZh: view.errorZh } : {}) };
        }
      }
      await waitForAccessPoll(MEKA_VCS_RESCAN_POLL_MS);
    }
    return { kind: 'unknown' };
  }

  /**
   * 仓库同步动作（fetch / pull / push）：`POST …/vcs/actions`。
   *
   * 与服务端同一张闭集：`fetch`/`push` 只给 Git；`push` 必须 `confirm:true`。P4 的 `fetch`/`push`
   * 在这里就按已读到的 catalogue 拒绝，不把一条注定 400 的请求发出去。
   */
  async function mekaWorkspaceRepositorySync(
    input: Extract<MekaVcsRequest, { action: 'fetch' | 'pull' | 'push' }>,
  ): Promise<MekaVcsResult> {
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    if (identity.kind !== 'ready') return { kind: 'rejected' };
    const canSend = () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
    const scope = mekaVcsReadKey(input.workspaceId);
    const capability = scope ? mekaVcsCatalogues.get(scope) : undefined;
    if (!scope || !capability || capability.expiresAt <= Date.now()) {
      // 没有当前目录 = 页面还没读到这台客户端能做什么：不发一条注定被服务端拒绝的写。
      return { kind: 'rejected' };
    }
    const repository = capability.repositories.get(input.repositoryId);
    if (!repository) return { kind: 'rejected' };
    if (capability.syncActions !== undefined && !capability.syncActions.includes(input.action)) {
      // 服务端**明确**上报了不含这个动作的列表：按钮不该出现，本地再挡一次。
      // 只有 `undefined`（旧客户端没有这个字段）才放行给 PSB server 判定。
      return { kind: 'rejected' };
    }
    if (input.action !== 'pull' && repository.kind !== 'git') {
      // P4 没有独立的「获取」概念，也没有「推送」；服务端 400，页面按钮本就不该出现。
      return { kind: 'rejected' };
    }
    const body = {
      repositoryId: input.repositoryId,
      action: input.action,
      ...(input.action === 'push' ? { confirm: true as const } : {}),
    };
    let operationId: string;
    // `call<string>` 的失败回调必须回字符串；用一个不会成为合法 operationId 的哨兵把「旧端不支持」
    // 从 callback 带到 try 之后，避免把对象当 operationId 去拼 URL。
    const unsupportedSentinel = '\u0000unsupported';
    const rejectedSentinel = '\u0000rejected';
    const unknownSentinel = '\u0000unknown';
    try {
      operationId = await call<string>(
        'meka-vcs-repository-sync',
        PSB_CINDY_ROUTES.workspaceVcsActions(input.workspaceId),
        {
          method: 'POST',
          body,
          canSend,
          mekaVcsFailure: (status, envelope) => {
            // 旧 PSB 在路由匹配前用 403 FORBIDDEN 拒绝新路径；能力未知时按「不支持」处理。
            // 能力已明确上报的客户端/service 不会被本地降级，业务 403 仍能照常显示。
            if ((status === 404 || status === 405 || status === 403) &&
              capability.syncActions === undefined) {
              return { result: unsupportedSentinel, invalidateToken: false };
            }
            const failure = mekaVcsHttpFailure(status, envelope, input.workspaceId);
            return {
              result: failure === 'unknown' ? unknownSentinel : rejectedSentinel,
              invalidateToken: failure === 'auth-rejected',
            };
          },
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt &&
              receipt.workspaceId === input.workspaceId &&
              receipt.repositoryId === input.repositoryId &&
              receipt.action === input.action &&
              typeof receipt.operationId === 'string' &&
              receipt.operationId.trim() !== '' &&
              receipt.operationId.length <= 64
              ? receipt.operationId
              : null;
          },
        },
      );
    } catch (error) {
      if (isPsbOldRouteForbidden(error) && capability.syncActions === undefined) {
        return { kind: 'mekaReadUnsupported' };
      }
      return { kind: 'unknown' };
    }
    if (operationId === unsupportedSentinel) return { kind: 'mekaReadUnsupported' };
    if (operationId === rejectedSentinel) return { kind: 'rejected' };
    if (operationId === unknownSentinel) return { kind: 'unknown' };

    /**
     * 202 只代表「已受理」，不是成功：pull 会改工作区，push 是外部不可逆动作。
     * 轮询同一条 `/vcs/operations/:id` 到终态；失败/取消给 rejected（UI 的 warning 路径），
     * 超时/结果丢失给 unknown（用户可重试），绝不把 202 当成功。
     */
    const startedAt = Date.now();
    const deadline = startedAt + MEKA_VCS_REPOSITORY_SYNC_OBSERVE_MS;
    while (Date.now() < deadline) {
      if (!canSend()) return { kind: 'unknown' };
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: PsbWorkspaceServerOperation | null = null;
      try {
        view = await call<PsbWorkspaceServerOperation | null>(
          'meka-vcs-repository-operation',
          PSB_CINDY_ROUTES.workspaceVcsOperation(input.workspaceId, operationId),
          {
            timeoutMs: Math.min(MEKA_VCS_REPOSITORY_SYNC_OP_TIMEOUT_MS, Math.max(1, remaining)),
            parse: (data) => readWorkspaceOperationPayload(data),
          },
        );
      } catch (error) {
        // 老服务端没有 operations 读口：动作可能已执行，不能谎报「不支持」；给 unknown 让用户确认。
        if (isPsbOldRouteForbidden(error) || isPsbRouteUnsupported(error)) return { kind: 'unknown' };
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) return { kind: 'unknown' };
        if (view.state === 'succeeded') {
          const outcome = mekaRepositorySyncOutcome(view.result, input);
          if (!outcome) return { kind: 'unknown' };
          const fields = {
            ...(outcome.resultZh ? { resultZh: outcome.resultZh } : {}),
            errorZh: outcome.errorZh,
            ...(outcome.affected === undefined ? {} : { affected: outcome.affected }),
          };
          return outcome.ok
            ? { kind: 'accepted', operationId, ...fields }
            : { kind: 'rejected', ...fields };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          return {
            kind: 'rejected',
            ...(view.errorZh ? { errorZh: view.errorZh } : {}),
          };
        }
      }
      await waitForAccessPoll(
        Date.now() - startedAt < MEKA_VCS_REPOSITORY_SYNC_FAST_WINDOW_MS
          ? MEKA_VCS_REPOSITORY_SYNC_FAST_POLL_MS
          : MEKA_VCS_REPOSITORY_SYNC_SLOW_POLL_MS,
      );
    }
    return { kind: 'unknown' };
  }

  /**
   * 文件差异：`POST …/vcs/files {action:'diff'}` → 202 + operationId → 轮询
   * `GET …/vcs/operations/:id` 到终态，再解析 `done.result.diff`。
   *
   * 去重按 (workspace, repository, path)：用户快速点选多个文件时，同一文件只发一条 POST；
   * 轮询只读、不重放；总预算覆盖 PSB 的 60s 生成窗口，超时给 `unavailable`（页面可重试，
   * 不当作空 diff）。旧 PSB 没有 `diff` / operations 路由时给 `mekaReadUnsupported`，不画成
   * 「文件读失败」。
   */
  async function mekaWorkspaceFileDiff(
    input: Extract<MekaVcsRequest, { action: 'readFileDiff' }>,
  ): Promise<MekaVcsResult> {
    const scope = mekaVcsReadKey(input.workspaceId);
    if (!scope) return { kind: 'rejected' };
    const capability = mekaVcsCatalogues.get(scope);
    // 目录明确说没有 diff 就不发：旧客户端/旧 PSB 的按钮本就不该出现，main 再挡一层。
    if (capability && capability.expiresAt > Date.now() && capability.fileDiff !== true) {
      return { kind: 'mekaReadUnsupported' };
    }
    // key 带身份/仓库快照代次：换账号或刷新扫描后不能复用旧 in-flight 结果。
    const repoVersion = capability?.repositories.get(input.repositoryId)?.version;
    const key = JSON.stringify([scope, input.repositoryId, input.path, repoVersion ?? null]);
    const existing = mekaVcsFileDiffReads.get(key);
    if (existing) return existing;
    // 同一 workspace 只保留最新一条 diff 轮询；选中新文件时取消上一条的后续请求。
    const previous = mekaVcsFileDiffControllers.get(scope);
    if (previous && previous.key !== key) previous.controller.abort();
    const controller = new AbortController();
    mekaVcsFileDiffControllers.set(scope, { key, controller });
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    if (identity.kind !== 'ready') {
      mekaVcsFileDiffControllers.delete(scope);
      return { kind: 'rejected' };
    }
    const canSend = () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
    const pending = (async (): Promise<MekaVcsResult> => {
      let operationId: string;
      try {
        operationId = await call<string>(
          'meka-vcs-file-diff-submit',
          PSB_CINDY_ROUTES.workspaceVcsFiles(input.workspaceId),
          {
            method: 'POST',
            body: { repositoryId: input.repositoryId, action: 'diff', paths: [input.path] },
            canSend,
            parse: (data) => {
              const receipt = mekaVcsRecord(data);
              return receipt &&
                receipt.workspaceId === input.workspaceId &&
                receipt.repositoryId === input.repositoryId &&
                receipt.action === 'diff' &&
                typeof receipt.operationId === 'string' &&
                receipt.operationId.trim() !== '' &&
                receipt.operationId.length <= 64
                ? receipt.operationId
                : null;
            },
          },
        );
      } catch (error) {
        if (controller.signal.aborted) return { kind: 'unavailable' };
        // 旧 PSB 没有 `/vcs/files` 的 diff 受理口（404/405 或白名单 403）：这是「不支持」。
        return isPsbRouteUnsupported(error) || isPsbOldRouteForbidden(error)
          ? { kind: 'mekaReadUnsupported' }
          : { kind: 'readFailed' };
      }
      mekaVcsFileDiffEvidence.add(scope);
      const startedAt = Date.now();
      const deadline = startedAt + MEKA_VCS_FILE_DIFF_OBSERVE_MS;
      while (Date.now() < deadline) {
        if (controller.signal.aborted || !canSend()) return { kind: 'unavailable' };
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        let view: PsbWorkspaceServerOperation | null = null;
        try {
          view = await call<PsbWorkspaceServerOperation | null>(
            'meka-vcs-file-diff-operation',
            PSB_CINDY_ROUTES.workspaceVcsOperation(input.workspaceId, operationId),
            {
              timeoutMs: Math.min(MEKA_VCS_FILE_DIFF_OP_TIMEOUT_MS, Math.max(1, remaining)),
              parse: (data) => readWorkspaceOperationPayload(data),
            },
          );
        } catch (error) {
          if (controller.signal.aborted) return { kind: 'unavailable' };
          // 旧服务端没有 operations 读口（白名单 403）：目录明确支持 diff 时才是权限/过期，
          // 否则快速降级「不支持」，不重试到预算耗尽。
          if (isPsbOldRouteForbidden(error)) {
            return capability?.fileDiff === true ? { kind: 'readFailed' } : { kind: 'mekaReadUnsupported' };
          }
          // 受理已成功说明路由存在：404 只可能是操作过期/重启，不是「这版看不了 diff」。
          if (isPsbRouteUnsupported(error) && mekaVcsFileDiffEvidence.has(scope)) {
            return { kind: 'readFailed' };
          }
          if (isPsbRouteUnsupported(error)) return { kind: 'mekaReadUnsupported' };
          // 其它单次轮询失败（网络抖动 / 坏回包）不重发 POST，按节奏再试到预算耗尽。
          view = null;
        }
        if (view) {
          if (view.operationId !== operationId) return { kind: 'unknown' };
          if (view.state === 'succeeded') {
            return parseMekaVcsFileDiffOperationResult(view.result, input) ?? { kind: 'readFailed' };
          }
          if (view.state === 'failed' || view.state === 'cancelled') {
            return { kind: 'readFailed' };
          }
        }
        await waitForAccessPoll(
          Date.now() - startedAt < MEKA_VCS_FILE_DIFF_FAST_POLL_WINDOW_MS
            ? MEKA_VCS_FILE_DIFF_POLL_MS
            : MEKA_VCS_FILE_DIFF_SLOW_POLL_MS,
        );
      }
      return { kind: 'unavailable' };
    })().finally(() => {
      mekaVcsFileDiffReads.delete(key);
      const current = mekaVcsFileDiffControllers.get(scope);
      if (current?.controller === controller) mekaVcsFileDiffControllers.delete(scope);
    });
    mekaVcsFileDiffReads.set(key, pending);
    return pending;
  }

  /**
   * 移除一个新增/未跟踪文件：`POST …/vcs/files {action:'delete'}` + `expected[]` + confirm，
   * 202 后轮询终态。PSB 的 `outcomes[]` 是逐路径证词：只有目标路径 `ok:true` 才算成功。
   */
  async function mekaWorkspaceDeleteFile(
    input: Extract<MekaVcsRequest, { action: 'deleteFile' }>,
  ): Promise<MekaVcsResult> {
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    if (identity.kind !== 'ready') return { kind: 'rejected' };
    const canSend = () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
    let operationId: string;
    try {
      operationId = await call<string>(
        'meka-vcs-delete-submit',
        PSB_CINDY_ROUTES.workspaceVcsFiles(input.workspaceId),
        {
          method: 'POST',
          body: {
            repositoryId: input.repositoryId,
            action: 'delete',
            paths: [input.path],
            expected: [{
              path: input.path,
              action: input.expectedAction,
              ...(input.expectedCode === undefined ? {} : { code: input.expectedCode }),
            }],
            confirm: true,
          },
          canSend,
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt &&
              receipt.workspaceId === input.workspaceId &&
              receipt.repositoryId === input.repositoryId &&
              receipt.action === 'delete' &&
              typeof receipt.operationId === 'string' &&
              receipt.operationId.trim() !== '' &&
              receipt.operationId.length <= 64
              ? receipt.operationId
              : null;
          },
        },
      );
    } catch (error) {
      if (isPsbRouteUnsupported(error)) return { kind: 'mekaReadUnsupported' };
      if (isPsbOldRouteForbidden(error)) {
        // 403 外层可能是旧 PSB 白名单，也可能是业务占用码被提升到 failure.code：后者要可行动。
        const code = error instanceof PsbClientError ? error.failure.code : null;
        return code === PSB_ERROR_CODES.workspaceNotOccupied ||
          code === PSB_ERROR_CODES.occupiedByOther ||
          code === PSB_ERROR_CODES.identityNotLinked
          ? { kind: 'rejected', errorZh: error instanceof PsbClientError ? error.failure.message ?? null : null }
          : { kind: 'mekaReadUnsupported' };
      }
      if (error instanceof PsbClientError &&
        (error.status === 400 || error.status === 403 || error.status === 409)) {
        return { kind: 'rejected', errorZh: error.failure.message ?? null };
      }
      return { kind: 'unknown' };
    }

    const startedAt = Date.now();
    const deadline = startedAt + MEKA_VCS_FILE_DELETE_OBSERVE_MS;
    while (Date.now() < deadline) {
      if (!canSend()) return { kind: 'unknown' };
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: PsbWorkspaceServerOperation | null = null;
      try {
        view = await call<PsbWorkspaceServerOperation | null>(
          'meka-vcs-delete-operation',
          PSB_CINDY_ROUTES.workspaceVcsOperation(input.workspaceId, operationId),
          {
            timeoutMs: Math.min(MEKA_VCS_FILE_DELETE_OP_TIMEOUT_MS, Math.max(1, remaining)),
            parse: (data) => readWorkspaceOperationPayload(data),
          },
        );
      } catch (error) {
        if (isPsbOldRouteForbidden(error) || isPsbRouteUnsupported(error)) return { kind: 'unknown' };
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) return { kind: 'unknown' };
        if (view.state === 'succeeded') {
          const result = mekaVcsRecord(view.result);
          if (!result || result.action !== 'delete' || result.repositoryId !== input.repositoryId) {
            return { kind: 'unknown' };
          }
          const outcomes = Array.isArray(result.outcomes) ? result.outcomes : [];
          const target = outcomes
            .map((item) => mekaVcsRecord(item))
            .find((item) => item?.path === input.path);
          const resultZh = typeof result.resultZh === 'string' ? result.resultZh : undefined;
          const outcomeError = typeof target?.errorZh === 'string' ? target.errorZh : null;
          const ok = target ? target.ok === true && result.stale !== true : result.errorZh == null && result.stale !== true;
          const errorZh = outcomeError ?? (typeof result.errorZh === 'string' ? result.errorZh : null);
          const fields = {
            ...(resultZh ? { resultZh } : {}),
            errorZh,
            affected: ok ? 1 : 0,
          };
          return ok ? { kind: 'accepted', operationId, ...fields } : { kind: 'rejected', ...fields };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          return { kind: 'rejected', ...(view.errorZh ? { errorZh: view.errorZh } : {}) };
        }
      }
      await waitForAccessPoll(MEKA_VCS_FILE_DELETE_POLL_MS);
    }
    return { kind: 'unknown' };
  }

  function mekaVcsReadKey(workspaceId: string): string | null {
    const auth = deps.getAuthState();
    const identity = resolvePsbConnectionIdentity(auth);
    if (identity.kind !== 'ready' || !auth.dataOwnerId) return null;
    return JSON.stringify([resolvePsbEndpoint().origin, auth.dataOwnerId, auth.ownerGeneration,
      identity.identity.orgSlug, identity.identity.membershipId, workspaceId]);
  }

  function mekaTransferKey(workspaceId: string): string | null {
    const auth = deps.getAuthState();
    const identity = resolvePsbConnectionIdentity(auth);
    if (identity.kind !== 'ready' || !auth.dataOwnerId) return null;
    return JSON.stringify([
      resolvePsbEndpoint().origin, auth.dataOwnerId, identity.identity.orgSlug,
      identity.identity.membershipId, workspaceId,
    ]);
  }
  const mekaAccessReads = new Map<string, {
    deadline: number;
    pending: Promise<{ state: PsbWorkspaceAccessState | null; subscribers: number | null }>;
  }>();
  const mekaAccessSnapshots = new Map<string, { receivedAt: number; subscribers: number | null }>();

  async function readMekaWorkspaceAccess(
    workspaceId: string,
    options: { readonly reuseSnapshot?: boolean; readonly timeoutMs?: number } = {},
  ): Promise<{ state: PsbWorkspaceAccessState | null; subscribers: number | null }> {
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    const key = identity.kind === 'ready'
      ? JSON.stringify([identity.identity.orgSlug, identity.identity.membershipId, workspaceId])
      : null;
    const canSend = () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return identity.kind === 'ready' && current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
    const now = Date.now();
    const deadline = now + (options.timeoutMs ?? timeoutMs);
    const existing = key ? mekaAccessReads.get(key) : undefined;
    if (existing && (options.timeoutMs === undefined || existing.deadline <= deadline)) {
      return existing.pending;
    }
    const cached = key && options.reuseSnapshot ? mekaAccessSnapshots.get(key) : undefined;
    if (cached && now - cached.receivedAt <= 1_000) {
      return { state: null, subscribers: cached.subscribers };
    }
    const pending = call('workspace-access-status', PSB_CINDY_ROUTES.workspaceAccess(workspaceId), {
      timeoutMs: options.timeoutMs,
      ...(key ? { canSend } : {}),
      parse: (data) => ({
        state: readPsbWorkspaceAccessState(data),
        subscribers: readMekaWorkspaceStreamSubscribers(data),
      }),
    }).then((result) =>
      key && !canSend() ? { state: null, subscribers: null } : result,
    );
    if (key) mekaAccessReads.set(key, { deadline, pending });
    try {
      const result = await pending;
      if (key && !canSend()) return { state: null, subscribers: null };
      if (key && mekaAccessReads.get(key)?.pending === pending) {
        mekaAccessSnapshots.delete(key);
        mekaAccessSnapshots.set(key, { receivedAt: Date.now(), subscribers: result.subscribers });
        if (mekaAccessSnapshots.size > 32) {
          const oldest = mekaAccessSnapshots.keys().next().value;
          if (oldest !== undefined) mekaAccessSnapshots.delete(oldest);
        }
      }
      return result;
    } finally {
      if (key && mekaAccessReads.get(key)?.pending === pending) mekaAccessReads.delete(key);
    }
  }

  async function requestOnce(
    path: string,
    init: {
      method: string;
      body?: unknown;
      token: string;
      timeoutMs?: number;
      redirect?: RequestRedirect;
      signal?: AbortSignal;
      artifact?: boolean;
      streamArtifact?: boolean;
    },
  ): Promise<{ response: Response; text: string; artifact?: unknown }> {
    // URL 解析与越界判定只走 `resolvePsbUrl`（origin / 归一化 pathname / 命名空间三道）：
    // 外部下发的路径（VCS actions）不能靠字符串白名单拦，归一化会把 `%2e%2e` 变成 `..`。
    let url: string;
    try {
      url = resolvePsbUrl(path);
    } catch (error) {
      if (error instanceof PsbUrlRejectedError) {
        deps.logger.warn('psb request path was rejected before sending', {
          label: init.method,
          reason: error.reason,
        });
        throw new PsbClientError(
          {
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
            message: `rejected PSB path (${error.reason})`,
          },
          null,
        );
      }
      throw error;
    }
    const budgetMs = Math.max(1, init.timeoutMs ?? timeoutMs);
    const controller = new AbortController();
    const mekaSignal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), budgetMs);
    timer.unref?.();
    try {
      mekaSignal.throwIfAborted();
      const response = await deps.fetch(url, {
        method: init.method,
        ...(init.redirect === undefined ? {} : { redirect: init.redirect }),
        headers: {
          authorization: `Bearer ${init.token}`,
          accept: init.artifact || init.streamArtifact ? 'application/octet-stream, application/json' : 'application/json',
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: mekaSignal,
      });
      if (init.streamArtifact && response.ok) return { response, text: '' };
      if (init.artifact && response.ok && response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/octet-stream') {
        const bytes = await readResponseBytes(response, 64 * 1024 * 1024);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const expected = response.headers.get('x-content-sha256');
        const size = response.headers.get('content-length');
        if ((expected !== null && expected.toLowerCase() !== sha256) || (size !== null && Number(size) !== bytes.length)) {
          throw createIpcError('PRECONDITION_FAILED', 'Remote project artifact integrity check failed');
        }
        return { response, text: '', artifact: { contentBase64: bytes.toString('base64'), contentType: 'application/octet-stream', size: bytes.length, sha256 } };
      }
      const text = await readResponseText(response);
      return { response, text };
    } finally {
      clearTimeout(timer);
    }
  }

  async function readResponseBytes(response: Response, limit: number): Promise<Buffer> {
    const declared = Number(response.headers.get('content-length'));
    if (declared > limit) {
      await response.body?.cancel().catch(() => undefined);
      throw new PsbResponseTooLargeError(declared);
    }
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => undefined);
          throw new PsbResponseTooLargeError(size);
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks, size);
    } finally {
      reader.releaseLock();
    }
  }

  /** 在读流过程中执行字节上限，覆盖无 Content-Length 的响应。 */
  async function readResponseText(response: Response): Promise<string> {
    const declaredHeader = response.headers?.get?.('content-length') ?? null;
    if (declaredHeader !== null) {
      const declared = Number(declaredHeader);
      if (Number.isFinite(declared) && declared > PSB_HTTP_MAX_RESPONSE_BYTES) {
        // 不读 body（读就等于先把攻击面分配出来）；best-effort 取消流，避免连接停在半读状态。
        void response.body?.cancel?.().catch(() => undefined);
        throw new PsbResponseTooLargeError(declared);
      }
    }
    const mekaReader = response.body?.getReader?.();
    if (mekaReader) {
      const mekaDecoder = new TextDecoder();
      const mekaParts: string[] = [];
      let mekaBytes = 0;
      try {
        for (;;) {
          const { value, done } = await mekaReader.read();
          if (done) break;
          mekaBytes += value.byteLength;
          if (mekaBytes > PSB_HTTP_MAX_RESPONSE_BYTES) {
            void mekaReader.cancel().catch(() => undefined);
            throw new PsbResponseTooLargeError(mekaBytes);
          }
          const mekaText = mekaDecoder.decode(value, { stream: true });
          if (mekaText) mekaParts.push(mekaText);
        }
        return mekaParts.join('') + mekaDecoder.decode();
      } finally {
        mekaReader.releaseLock();
      }
    }
    const text = await response.text();
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > PSB_HTTP_MAX_RESPONSE_BYTES) throw new PsbResponseTooLargeError(bytes);
    return text;
  }

  const mekaWorkspaceRelease = createMekaWorkspaceRelease({
    scope: mekaVcsReadKey,
    async request(path, canSend, expected) {
      if (!canSend()) return 'scope-changed';
      const auth = await getPsbConnectionToken(deps).catch(() => null);
      if (!canSend()) return 'scope-changed';
      if (!auth) return 'unavailable';
      if (!auth.ok) return auth.kind === 'unreachable' ? 'unavailable' : 'auth';
      try {
        const { response, text } = await requestOnce(path, expected === undefined
          ? { method: 'GET', token: auth.token, redirect: 'error' }
          : { method: 'POST', token: auth.token, redirect: 'error', body: { confirm: 'release-with-teardown', expected } });
        if (response.status === 401 && canSend()) invalidatePsbConnectionToken(deps);
        const envelope = parseEnvelope(text);
        if (!envelope) return 'invalid';
        return { status: response.status, data: envelope.data, error: envelope.error };
      } catch (error) {
        return error instanceof PsbResponseTooLargeError ? 'invalid' : 'unavailable';
      }
    },
  });

  /**
   * 带一次重签的请求。`parse` 决定成功响应的形状；`parse` 返回 `null` 视为协议错。
   */
  async function call<T>(
    label: string,
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      parse: (data: unknown, status: number) => T | null;
      allowEmptyResult?: boolean;
      /** 订阅串流专用：把 409「没有 running 桌面访问」解析成结构化失败（见 `call` 的调用点）。 */
      mapNoRunningSession?: boolean;
      canSend?: () => boolean;
      onDispatch?: () => void;
      redirect?: 'error';
      mekaVcsFailure?: (status: number, envelope: ResponseEnvelope | null) => {
        result: T;
        invalidateToken: boolean;
      };
      mekaParseExpectedFailure?: (status: number, envelope: ResponseEnvelope | null) => T | null;
      signal?: AbortSignal;
      artifact?: boolean;
      streamArtifact?: (response: Response) => T;
      /**
       * 本次请求的超时上限（毫秒）。生产只有「拉起桌面访问」的轮询会传：它必须服从一个
       * **总预算**，不能让每次请求各自吃满 20s（见 `ensureWorkspaceAccess`）。
       */
      timeoutMs?: number;
    },
  ): Promise<T> {
    const method = options.method ?? 'GET';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      options.signal?.throwIfAborted();
      const authState = deps.getAuthState();
      const auth = await getPsbConnectionToken({ tokens: deps.tokens, getAuthState: () => authState });
      if (options.canSend && !options.canSend()) {
        throw createIpcError('PRECONDITION_FAILED', 'PSB identity changed');
      }
      if (!auth.ok) {
        // 取 token 失败的归因只有一份（`psbAuthFailure`）：未登录 / 非企业组织 → AUTH_REQUIRED，
        // 签发通道抖动 → PSB_UNREACHABLE。**不失效缓存**（见 psbAuth 的说明）。
        throw new PsbClientError(psbAuthFailure(auth), null);
      }
      let outcome: Awaited<ReturnType<typeof requestOnce>>;
      try {
        options.onDispatch?.();
        outcome = await requestOnce(path, {
          method,
          ...(options.body === undefined ? {} : { body: options.body }),
          token: auth.token,
          ...(options.redirect === undefined ? {} : { redirect: options.redirect }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          signal: options.signal,
          artifact: options.artifact,
          streamArtifact: options.streamArtifact !== undefined,
        });
      } catch (error) {
        options.signal?.throwIfAborted();
        // 已经是可归因失败（例如 URL 越界被判协议违约）：原样上抛，不再包成网络失败。
        if (error instanceof PsbClientError || isIpcError(error)) throw error;
        if (error instanceof PsbResponseTooLargeError) {
          // 超限不是网络失败：用户查网络没有意义，按契约违约归因，也不重试。
          deps.logger.warn('psb response exceeded the size limit', {
            label,
            bytes: error.bytes,
            limit: PSB_HTTP_MAX_RESPONSE_BYTES,
          });
          throw new PsbClientError(
            {
              code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
              messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
              message: `response from ${label} is too large`,
            },
            null,
          );
        }
        const detail = error instanceof Error ? error.message : String(error);
        deps.logger.warn('psb request failed at the network layer', { label, detail });
        throw new PsbClientError(unreachableFailure(detail), null);
      }

      if (outcome.response.ok && options.streamArtifact) {
        if (options.signal?.aborted || (options.canSend && !options.canSend())) {
          void outcome.response.body?.cancel().catch(() => undefined);
          options.signal?.throwIfAborted();
          throw createIpcError('PRECONDITION_FAILED', 'PSB identity changed');
        }
        return options.streamArtifact(outcome.response);
      }
      const envelope = outcome.artifact === undefined ? parseEnvelope(outcome.text) : { data: outcome.artifact };
      const status = outcome.response.status;
      if (!outcome.response.ok && options.mekaVcsFailure) {
        const failure = options.mekaVcsFailure(status, envelope);
        if (failure.invalidateToken && options.canSend?.()) invalidatePsbConnectionToken(deps);
        return failure.result;
      }
      if (!outcome.response.ok) {
        const expected = options.mekaParseExpectedFailure?.(status, envelope);
        if (expected != null) return expected;
      }
      const fields = readFailureFields(envelope);

      if (status === 401 || status === 403) {
        const code =
          fields.code ?? (status === 401 ? PSB_ERROR_CODES.authRequired : PSB_ERROR_CODES.forbidden);
        // 403 `IDENTITY_NOT_LINKED` 不是"token 坏了"，重签没有意义 —— 只有鉴权类 401 才重试。
        const retriable =
          attempt === 0 &&
          status === 401 &&
          (code === PSB_ERROR_CODES.authInvalid ||
            code === PSB_ERROR_CODES.authExpired ||
            code === PSB_ERROR_CODES.authRequired);
        const currentAuth = deps.getAuthState();
        if (retriable && (!options.canSend || options.canSend()) &&
            authState.dataOwnerId === currentAuth.dataOwnerId && authState.ownerGeneration === currentAuth.ownerGeneration &&
            authState.user?.id === currentAuth.user?.id && authState.user?.orgSlug === currentAuth.user?.orgSlug) {
          deps.logger.info('psb rejected the connection token; reissuing once', {
            label,
            code,
          });
          invalidatePsbConnectionToken({ tokens: deps.tokens, getAuthState: () => currentAuth });
          continue;
        }
        throw new PsbClientError(
          psbFailureFromResponse({
            status,
            code,
            message: fields.message,
            details: fields.details,
            mapNoRunningSession: options.mapNoRunningSession,
          }),
          status,
          readFailureDetailsCode(fields.details),
          undefined,
          isPsbProjectErrorCode(code) || isPsbProjectErrorCode(readFailureDetailsCode(fields.details)) ? fields.details : undefined,
        );
      }

      if (!outcome.response.ok) {
        const code = fields.code ?? `HTTP_${status}`;
        throw new PsbClientError(
          psbFailureFromResponse({
            status,
            code,
            message: fields.message,
            details: fields.details,
            mapNoRunningSession: options.mapNoRunningSession,
          }),
          status,
          readFailureDetailsCode(fields.details),
          status === 429 ? retryAfterDelayMs(outcome.response) ?? undefined : undefined,
          isPsbProjectErrorCode(code) || isPsbProjectErrorCode(readFailureDetailsCode(fields.details)) ? fields.details : undefined,
        );
      }

      if (options.allowEmptyResult === true && outcome.artifact === undefined && outcome.text.trim().length === 0) {
        return undefined as T;
      }
      // 外壳缺失 = 契约违约，必须响亮失败：PSB 的 Cindy 入口统一是 `{ data: … }`。
      // 2026-11-26 的联调就撞过这个坑——`stream/status` 少包一层 `data` 时，宽松的解析器把
      // `undefined` 静默回落成默认值（`capability:false` + 空错误），HTTP 200 却看不出任何异常，
      // 只能靠人肉比对 `/clients` 才发现。这里把「没有 data 键」当协议错抛出，同类问题不再被掩盖。
      if (envelope === null || !('data' in envelope)) {
        deps.logger.warn('psb response is missing the data envelope', { label, status });
        throw new PsbClientError(
          {
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
            message: `missing data envelope from ${label}`,
          },
          status,
        );
      }
      const parsed = options.parse(envelope.data, status);
      if (parsed === null) {
        deps.logger.warn('psb returned an unexpected payload', { label, status });
        throw new PsbClientError(
          {
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
            message: `unexpected payload from ${label}`,
          },
          status,
        );
      }
      return parsed;
    }
    // 循环只有两轮且第二轮不会 continue；走到这里说明重签后仍被判 401 却没有抛错，属实现错误。
    throw new PsbClientError(
      {
        code: PSB_LOCAL_DIAGNOSTIC_CODES.authLoop,
        messageKey: PSB_FAILURE_DESCRIPTORS.PSB_AUTH_REQUIRED.messageKey,
        message: null,
      },
      401,
    );
  }

  /**
   * 列表外壳解析：`{ data: { <key>: [...] } }`。
   *
   * **返回 `null` = 协议错**（外壳 / 键不是数组），由 `call` 统一抛 `PSB_PROTOCOL`：旧实现把
   * 缺键 / 畸形外壳静默变成 `[]`，界面显示「没有工作区」，而真实原因是服务端契约违约——
   * 这正是 2026-11-26 联调里「列表永远空」类问题的温床。单行格式不对（缺 id）仍按行丢弃，
   * 但会记一条 warn（行级容错与整表契约违约是两类事实）。
   */
  const readArray = <T,>(
    key: string,
    parseItem: (value: unknown) => T | null,
  ): ((data: unknown) => T[] | null) => {
    return (data: unknown): T[] | null => {
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
      const list = (data as Record<string, unknown>)[key];
      if (!Array.isArray(list)) return null;
      const parsed: T[] = [];
      let dropped = 0;
      for (const entry of list) {
        const item = parseItem(entry);
        if (item === null) dropped += 1;
        else parsed.push(item);
      }
      if (dropped > 0) {
        deps.logger.warn('psb list contained rows that could not be parsed', {
          key,
          dropped,
          total: list.length,
        });
      }
      return parsed;
    };
  };

  /**
   * 会话行解析：兼容两种外壳。
   *
   * PSB 的 Cindy 入口（`/api/cindy/remote/sessions…`）回答的是**单条会话行** `{ data: <row> }`
   * （见 PSB 仓 `packages/shared/src/cindy-remote.ts` 的 `CindyRemoteAgentSessionRow`），
   * 不夹带工作区。早期契约草稿写的是 `{ session, workspace }`，所以这里两种都认：
   * 先取 `data.session ?? data`，工作区统一按 `session.workspaceId` 从列表补（见
   * `requireWorkspaceById`）——**不要**让渲染层去处理"有时有工作区、有时没有"。
   */
  function parseSessionRow(data: unknown): PsbRemoteSession | null {
    if (typeof data !== 'object' || data === null) return null;
    const row = data as Record<string, unknown>;
    return parsePsbRemoteSession(row['session'] ?? row);
  }

  /**
   * 会话所属工作区：PSB 没有「读单个工作区」路由（只有列表），所以从列表里按 id 取。
   *
   * **真实请求数 = 1 次列表 HTTP**（调用方自己的会话请求另算）：`getSession` 实际是
   * 2 次请求（会话行 + 工作区列表），`createSession` 是 2 次（工作区列表 + 建会话，见该方法）。
   * `unusableReason` / 占用是**列表的视角**，与创建/读会话时同一时刻的数据可能差几十毫秒；
   * 这一点可以接受（渲染层本来也在轮询），不允许的是"拿不到工作区就静默返回半个结果"。
   */
  async function requireWorkspaceById(
    workspaceId: string,
    label: string,
    onMekaWorkspaceList?: (rows: readonly PsbRemoteWorkspace[]) => void,
  ): Promise<PsbRemoteWorkspace> {
    const list = await call('list-workspaces-for-session', PSB_CINDY_ROUTES.workspaces, {
      parse: readArray('workspaces', parsePsbRemoteWorkspace),
    });
    const found = list.find((item) => item.id === workspaceId);
    if (!found) {
      deps.logger.warn('psb session references a workspace that is not in the visible list', {
        label,
        workspaceId,
      });
      throw new PsbClientError(
        {
          code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
          messageKey: PSB_FAILURE_DESCRIPTORS.PSB_NOT_FOUND.messageKey,
          message: `workspace ${workspaceId} is not visible`,
        },
        null,
      );
    }
    onMekaWorkspaceList?.(list);
    return found;
  }

  async function mekaBranchOccupancy(
    workspaceId: string, canSend: () => boolean, clientId?: string,
  ): Promise<MekaVcsOccupation | null> {
    const query = clientId ? '?' + new URLSearchParams({ clientId }).toString() : '';
    return call<{ workspace: { key: string; clientId: string } | null }>(
      'meka-vcs-branch-occupancy', PSB_CINDY_ROUTES.workspaces + query, {
      canSend,
      redirect: 'error',
      timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS,
      parse: (data) => {
        const rows = mekaVcsRecord(data)?.workspaces;
        if (!Array.isArray(rows)) return null;
        const matching = rows.filter((row: unknown) => mekaVcsRecord(row)?.id === workspaceId);
        const raw = matching.length === 1 ? matching[0] : null;
        const workspace = parsePsbRemoteWorkspace(raw);
        const rawOccupancy = mekaVcsRecord(mekaVcsRecord(raw)?.occupancy);
        const occupancy = workspace?.occupancy;
        if (!workspace?.clientId || !workspace.clientOnline || workspace.state !== 'ready' ||
          (clientId && workspace.clientId !== clientId) || rawOccupancy?.occupied !== true ||
          !occupancy?.byMe ||
          !occupancy.personId || occupancy.occupiedAt === null || !Number.isSafeInteger(occupancy.occupiedAt) ||
          occupancy.occupiedAt <= 0) return { workspace: null };
        return { workspace: { key: JSON.stringify([workspace.clientId, occupancy.personId, occupancy.occupiedAt]),
          clientId: workspace.clientId } };
      },
      mekaVcsFailure: () => ({ result: { workspace: null }, invalidateToken: false }),
    }).then(({ workspace }) => canSend() ? workspace : null, () => null);
  }

  async function mekaWorkspaceVcsExecution(input: MekaVcsExecutionRequest): Promise<MekaVcsResult> {
    const { workspaceId } = input;
    const scope = mekaVcsReadKey(workspaceId);
    if (!scope) return { kind: 'unavailable' };
    const writeScope = JSON.stringify([resolvePsbEndpoint().origin, workspaceId]);
    const sameIdentity = () => mekaVcsReadKey(workspaceId) === scope;
    const path = PSB_CINDY_ROUTES.workspace(workspaceId) + '/vcs/executions';
    const attempt = mekaVcsExecutionAttempts.get(writeScope);
    const catalogue = mekaVcsCatalogues.get(scope);
    const execution = catalogue?.execution;
    const ready = () => {
      const current = mekaVcsCatalogues.get(scope);
      return sameIdentity() && !!execution && !!current && current.expiresAt > Date.now() &&
        current.execution?.version === execution.version;
    };
    const requestOptions = { redirect: 'error', timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS } as const;

    if (input.action === 'prepareVcsExecution') {
      const action = input.intent.action;
      if (!execution?.actions.includes(action) || !ready()) return { kind: 'unavailable' };
      if (attempt || mekaVcsBranchAttempts.has(writeScope)) return { kind: 'unknown' };
      if (mekaVcsExecutionPrepares.has(writeScope) || mekaVcsExecutionPrepares.size >= MEKA_VCS_REVISION_LIMIT) {
        return { kind: 'unavailable' };
      }
      const intent = input.intent;
      const restoreKey = intent.action === 'restore-file' ? JSON.stringify([scope, intent.repositoryId]) : undefined;
      const proof = restoreKey ? mekaVcsRestoreProofs.get(restoreKey) : undefined;
      if (intent.action === 'restore-file' && (!proof || !restoreKey || proof.localProof !== intent.proofId ||
        proof.version !== execution.version || !hasMekaRestoreEvidence(restoreKey, proof))) return { kind: 'stale' };
      const restore = proof && restoreKey ? { key: restoreKey, proof } : undefined;
      if (restore) mekaVcsRestoreProofs.delete(restore.key);
      mekaVcsExecutionPrepares.add(writeScope);
      mekaVcsExecutionPlans.delete(writeScope);
      const canPrepare = () => ready() && (!restore || hasMekaRestoreEvidence(restore.key, restore.proof)) &&
        !mekaVcsExecutionAttempts.has(writeScope) && !mekaVcsBranchAttempts.has(writeScope);
      try {
        const occupation = await mekaBranchOccupancy(workspaceId, canPrepare, proof?.occupation.clientId);
        if (!occupation || !canPrepare() || (proof && occupation.key !== proof.occupation.key)) return { kind: 'unavailable' };
        const body = intent.action === 'restore-file' && proof
          ? { action, repositoryId: intent.repositoryId, proofId: proof.remoteProof } : intent;
        const startedAt = Date.now();
        type Prepared = {
          rows: readonly MekaVcsExecutionRow[]; confirmationToken: string | null; expiresAt: number | null;
          target?: MekaVcsExecutionTarget | undefined; batchImpact?: MekaVcsBatchImpact;
        };
        const response = await call<{ plan: Prepared | null }>(
          'meka-vcs-execution-prepare', path + '/prepare', {
          ...requestOptions, method: 'POST', body, canSend: canPrepare,
          timeoutMs: deps.timeoutMs ?? MEKA_VCS_EXECUTION_PREPARE_MS,
          parse: (data, status) => {
            if (status !== 200) return null;
            const plan = action === 'restore-file'
              ? parseMekaVcsExecutionPlan(data, workspaceId, action)
              : parseMekaVcsBatchExecutionPlan(data, workspaceId, action, execution.inventory);
            return plan ? { plan } : null;
          },
          mekaVcsFailure: () => ({ result: { plan: null }, invalidateToken: false }),
        });
        const plan = response.plan;
        if (!plan || !canPrepare() || (!restore && plan.rows.length !== execution.repositories.size) ||
          plan.rows.some((row) => execution.repositories.get(row.repositoryId) !== row.kind)) return { kind: 'unavailable' };
        if (intent.action === 'restore-file' && (plan.target?.repositoryId !== intent.repositoryId ||
          plan.target?.relativePath !== proof?.relativePath)) return { kind: 'unavailable' };
        const projection = {
          ...(plan.target ? { target: plan.target } : {}),
          ...(plan.batchImpact ? { batchImpact: plan.batchImpact } : {}),
        };
        if (!plan.confirmationToken || plan.expiresAt === null) {
          return { kind: 'mekaVcsExecutionPlan', workspaceId, action, confirmationId: null, expiresAt: null,
            rows: plan.rows, ...projection };
        }
        const expiresAt = Math.min(plan.expiresAt, action === 'restore-file' ? Date.now() + MEKA_VCS_EXECUTION_CONFIRM_MS
          : startedAt + MEKA_VCS_BATCH_CONFIRM_MS,
          proof?.snapshot.expiresAt ?? Infinity);
        if (expiresAt <= Date.now()) return { kind: 'stale' };
        if (mekaVcsExecutionPlans.size >= MEKA_VCS_CATALOGUE_LIMIT) {
          const oldest = mekaVcsExecutionPlans.keys().next().value;
          if (oldest !== undefined) mekaVcsExecutionPlans.delete(oldest);
        }
        const confirmationId = randomUUID();
        mekaVcsExecutionPlans.set(writeScope, { scope, action, version: execution.version, occupation,
          confirmationId, confirmationToken: plan.confirmationToken, expiresAt, rows: plan.rows, restore });
        return { kind: 'mekaVcsExecutionPlan', workspaceId, action, confirmationId, expiresAt, rows: plan.rows, ...projection };
      } catch {
        return { kind: 'unavailable' };
      } finally {
        mekaVcsExecutionPrepares.delete(writeScope);
      }
    }

    if (input.action === 'submitVcsExecution') {
      if (attempt || mekaVcsBranchAttempts.has(writeScope)) return { kind: 'unknown' };
      if (!execution || !ready() || mekaVcsExecutionAttempts.size >= MEKA_VCS_CATALOGUE_LIMIT) return { kind: 'unavailable' };
      const plan = mekaVcsExecutionPlans.get(writeScope);
      if (!plan || plan.scope !== scope || plan.confirmationId !== input.confirmationId ||
        plan.version !== execution.version || !execution.actions.includes(plan.action) || plan.expiresAt <= Date.now() ||
        (plan.restore && !hasMekaRestoreEvidence(plan.restore.key, plan.restore.proof))) return { kind: 'stale' };
      const reserved: MekaVcsExecutionAttempt = { scope, occupation: plan.occupation, action: plan.action, rows: plan.rows,
        logLines: [], after: 0, checks: 0, checkedAt: 0, expiresAt: 0 };
      mekaVcsExecutionAttempts.set(writeScope, reserved);
      mekaVcsExecutionPlans.delete(writeScope);
      let dispatched = false;
      const canSubmit = () => ready() && plan.expiresAt > Date.now() &&
        (!plan.restore || hasMekaRestoreEvidence(plan.restore.key, plan.restore.proof));
      try {
        const current = await mekaBranchOccupancy(workspaceId, canSubmit, plan.occupation.clientId);
        if (current?.key !== plan.occupation.key || !canSubmit()) return { kind: 'stale' };
        const result = await call<MekaVcsResult>('meka-vcs-execution-submit', path, {
          ...requestOptions, method: 'POST', body: { confirmationToken: plan.confirmationToken }, canSend: canSubmit,
          onDispatch: () => { dispatched = true; },
          parse: (data, status) => {
            const view = status === 202 ? parseMekaVcsExecutionView(data, workspaceId, plan.action, plan.rows, 0) : null;
            return view?.state === 'running' &&
              (plan.action === 'restore-file' || (view.rows.every((row) => row.state === 'pending' &&
                row.progress === undefined && row.reason === undefined) && !view.logLines.length && !view.logsTruncated))
              ? { ...view, kind: 'mekaVcsExecutionAccepted' } : null;
          },
          mekaVcsFailure: (status, envelope) => {
            const code = mekaVcsRecord(readFailureFields(envelope).details)?.code;
            return { result: { kind: status === 409 && (code === 'BUSY' || code === 'INVALID_CONFIRMATION' || code === 'UNSUPPORTED')
              ? 'rejected' : 'unknown' }, invalidateToken: false };
          },
        });
        if (result.kind === 'mekaVcsExecutionAccepted') {
          reserved.executionId = result.executionId;
          reserved.logLines = result.logLines;
          reserved.after = result.nextAfter;
          reserved.view = result;
          reserved.expiresAt = Date.now() + MEKA_VCS_EXECUTION_OBSERVE_MS;
        } else if (result.kind === 'rejected') {
          mekaVcsExecutionAttempts.delete(writeScope);
        }
        return sameIdentity() ? result : { kind: 'unknown' };
      } catch {
        return { kind: dispatched ? 'unknown' : 'stale' };
      } finally {
        if (!dispatched) mekaVcsExecutionAttempts.delete(writeScope);
      }
    }

    if (!attempt?.executionId || attempt.executionId !== input.executionId || attempt.scope !== scope) {
      return { kind: 'unavailable' };
    }
    const canObserve = () => sameIdentity() && mekaVcsExecutionAttempts.get(writeScope) === attempt &&
      attempt.expiresAt > Date.now();
    const target = path + '/' + encodeURIComponent(input.executionId);
    const requestView = (after: number, canSend: () => boolean, method: 'GET' | 'POST') =>
      call<{ view: MekaVcsExecutionView | null }>('meka-vcs-execution-observe',
        method === 'POST' ? target + '/cancel' : target + (after ? '?after=' + after : ''), {
          ...requestOptions, method, canSend,
          timeoutMs: deps.timeoutMs ?? (method === 'GET' ? MEKA_VCS_EXECUTION_READ_MS : MEKA_VCS_REVISION_TIMEOUT_MS),
          parse: (data, status) => {
            const view = status === 200
              ? parseMekaVcsExecutionView(data, workspaceId, attempt.action, attempt.rows, after, input.executionId) : null;
            return view ? { view } : null;
          },
          mekaVcsFailure: () => ({ result: { view: null }, invalidateToken: false }),
        }).then(({ view }) => canObserve() ? view : null, () => null);

    if (input.action === 'cancelVcsExecution') {
      if (attempt.cancel) return attempt.cancel;
      if (!attempt.canCancel || attempt.cancelSent || attempt.cancelRequested || !canObserve()) return { kind: 'unavailable' };
      attempt.cancelSent = true;
      const canCancel = () => canObserve() && attempt.canCancel === true && !attempt.cancelRequested;
      const pending = (async (): Promise<MekaVcsResult> => {
        const current = await mekaBranchOccupancy(workspaceId, canCancel, attempt.occupation.clientId);
        if (current?.key !== attempt.occupation.key || !canCancel()) return { kind: 'unknown' };
        const view = await requestView(0, canCancel, 'POST');
        if (!view || view.state !== 'stopping') return { kind: 'unknown' };
        attempt.cancelRequested = true;
        return { kind: 'mekaVcsExecutionCancelRequested', workspaceId, executionId: input.executionId };
      })().finally(() => { delete attempt.cancel; });
      attempt.cancel = pending;
      return pending;
    }

    const after = input.after ?? 0;
    if (after > attempt.after) return { kind: 'unavailable' };
    if (attempt.read) return attempt.read.after === after ? attempt.read.pending : { kind: 'unavailable' };
    if (!canObserve() || attempt.checks >= MEKA_VCS_EXECUTION_CHECK_LIMIT) return { kind: 'unknown' };
    const now = Date.now();
    if (attempt.checks > 0 && now - attempt.checkedAt < MEKA_VCS_EXECUTION_INTERVAL_MS) return { kind: 'unavailable' };
    attempt.checks++;
    attempt.checkedAt = now;
    const pending = requestView(after, canObserve, 'GET').then((view): MekaVcsResult => {
      if (!view || view.nextAfter < attempt.after ||
        (attempt.view?.state === 'unknown' && (view.state === 'running' || view.state === 'stopping')) ||
        attempt.view?.rows.some((previous, index) =>
          ['succeeded', 'failed', 'cancelled', 'blocked', 'skipped'].includes(previous.state) &&
          (view.rows[index]?.state !== previous.state || view.rows[index]?.reason !== previous.reason)) ||
        view.logLines.some((line) => {
        const previous = attempt.logLines.find((known) => known.sequence === line.sequence);
        return previous && (previous.code !== line.code || previous.repositoryId !== line.repositoryId);
      })) {
        attempt.canCancel = false;
        return { kind: 'unknown' };
      }
      attempt.after = view.nextAfter;
      attempt.view = view;
      attempt.logLines = [...attempt.logLines.filter((old) => !view.logLines.some((line) => line.sequence === old.sequence)),
        ...view.logLines].sort((left, right) => left.sequence - right.sequence).slice(-MEKA_VCS_EXECUTION_LOG_LIMIT);
      attempt.cancelRequested ||= view.state === 'stopping';
      attempt.canCancel = view.state === 'running' && !attempt.cancelRequested;
      if (isMekaVcsExecutionTerminal(view.state)) mekaVcsExecutionAttempts.delete(writeScope);
      return { ...view, kind: 'mekaVcsExecutionStatus', cancelRequested: attempt.cancelRequested,
        canCancel: attempt.canCancel && !attempt.cancelSent };
    }).finally(() => { delete attempt.read; });
    attempt.read = { after, pending };
    return pending;
  }

  async function mekaPrepareManagedRestoreProof(input: Extract<MekaVcsRequest, { action: 'prepareRevert' }>): Promise<MekaVcsResult> {
    const { workspaceId, repositoryId, snapshot } = input;
    const scope = mekaVcsReadKey(workspaceId);
    if (!scope) return { kind: 'unavailable' };
    const writeScope = JSON.stringify([resolvePsbEndpoint().origin, workspaceId]);
    const catalogue = mekaVcsCatalogues.get(scope);
    const execution = catalogue?.execution;
    if (!execution?.actions.includes('restore-file') || execution.repositories.get(repositoryId) !== 'git') {
      return { kind: 'unavailable' };
    }
    const key = JSON.stringify([scope, repositoryId]);
    const evidence = mekaVcsRestoreSnapshots.get(key);
    const selected = snapshot.changes[0];
    const change = evidence?.snapshot.changes.find((row) => row.path === selected?.path);
    if (!evidence || evidence.version !== execution.version || evidence.snapshot.scannedAt !== snapshot.scannedAt ||
      snapshot.changes.length !== 1 || !selected || !change || !isMekaVcsManagedRestorePath(selected.path) ||
      change.kind !== 'file' || selected.kind !== change.kind || selected.action !== change.action ||
      selected.code !== change.code || selected.previousPath !== undefined || change.previousPath !== undefined ||
      ['move', 'conflicted', 'untracked', 'add'].includes(change.action) || change.code?.includes('A')) {
      return { kind: 'stale' };
    }
    const canSend = () => {
      const current = mekaVcsCatalogues.get(scope);
      return mekaVcsReadKey(workspaceId) === scope && !!current && current.expiresAt > Date.now() &&
        current.execution?.version === execution.version && mekaVcsRestoreSnapshots.get(key) === evidence &&
        evidence.expiresAt > Date.now() && !mekaVcsExecutionAttempts.has(writeScope) && !mekaVcsBranchAttempts.has(writeScope);
    };
    if (!canSend() || mekaVcsExecutionPrepares.has(writeScope) || mekaVcsExecutionPrepares.size >= MEKA_VCS_REVISION_LIMIT) {
      return { kind: 'stale' };
    }
    mekaVcsExecutionPrepares.add(writeScope);
    mekaVcsRestoreProofs.delete(key);
    mekaVcsExecutionPlans.delete(writeScope);
    try {
      const occupation = await mekaBranchOccupancy(workspaceId, canSend);
      if (!occupation || !canSend()) return { kind: 'stale' };
      const { proofId } = await call<{ proofId: string | null }>('meka-vcs-managed-proof',
        PSB_CINDY_ROUTES.workspace(workspaceId) + '/vcs/files', {
          method: 'POST', redirect: 'error', canSend,
          body: { action: 'meka-preview-git-revert', repositoryId, paths: [change.path],
            expected: [{ path: change.path, action: change.action, ...(change.code === undefined ? {} : { code: change.code }) }] },
          parse: (data, status) => {
            const row = mekaVcsRecord(data);
            return status === 200 && row && Object.keys(row).length === 3 && row.workspaceId === workspaceId &&
              row.repositoryId === repositoryId && typeof row.proofId === 'string' && /^[a-f0-9-]{36}$/u.test(row.proofId)
              ? { proofId: row.proofId } : null;
          },
          mekaVcsFailure: () => ({ result: { proofId: null }, invalidateToken: false }),
        });
      if (!proofId || !canSend()) return { kind: 'stale' };
      const localProof = 'meka-managed-' + randomUUID();
      storeMekaWorkspaceEvidence(mekaVcsRestoreProofs, key, {
        snapshot: evidence, occupation, relativePath: change.path, version: execution.version, localProof, remoteProof: proofId,
      });
      return { kind: 'prepared', proofId: localProof };
    } catch {
      return { kind: 'stale' };
    } finally {
      mekaVcsExecutionPrepares.delete(writeScope);
    }
  }

  async function mekaWorkspaceRevision(input: MekaVcsRequest & MekaVcsRevisionRequest, base: string): Promise<MekaVcsResult> {
    const scope = mekaVcsReadKey(input.workspaceId);
    const actor = mekaTransferKey(input.workspaceId);
    if (!scope || !actor) return { kind: 'unavailable' };
    const writeScope = JSON.stringify([resolvePsbEndpoint().origin, input.workspaceId]);
    const sameIdentity = () => mekaVcsReadKey(input.workspaceId) === scope;
    const { repositoryId } = input;
    const attempt = mekaVcsBranchAttempts.get(writeScope);
    const branchPath = base + '/branch-switch';
    const query = new URLSearchParams({ repositoryId });

    if (input.action === 'readGitBranchSwitchReceipt' || input.action === 'cancelGitBranchSwitch') {
      if (!attempt?.operationId || attempt.operationId !== input.operationId ||
        attempt.actor !== actor || attempt.scope !== scope || attempt.target.repositoryId !== repositoryId) {
        return { kind: 'unavailable' };
      }
      const canSend = () => sameIdentity() && mekaVcsBranchAttempts.get(writeScope) === attempt;
      const receiptPath = branchPath + '/' + encodeURIComponent(input.operationId);
      if (input.action === 'cancelGitBranchSwitch') {
        if (attempt.cancel) return attempt.cancel;
        if (!attempt.canCancel || attempt.cancelSent || attempt.cancelRequested) return { kind: 'unavailable' };
        attempt.cancelSent = true;
        const pending = call<MekaVcsResult>('meka-vcs-branch-cancel', receiptPath + '/cancel?' + query.toString(), {
          method: 'POST',
          canSend: () => canSend() && attempt.canCancel === true && !attempt.cancelRequested,
          timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS,
          parse: (data, status) => status === 200 ? parseMekaVcsRevisionResult(data, input, 'git', attempt.target) : null,
          mekaVcsFailure: () => ({ result: { kind: 'unknown' }, invalidateToken: false }),
        }).then((result): MekaVcsResult => {
          if (!canSend() || result.kind !== 'gitBranchSwitchReceipt' || result.cancelRequested !== true) {
            return { kind: 'unknown' };
          }
          attempt.cancelRequested = true;
          return { kind: 'gitBranchSwitchCancelRequested', workspaceId: input.workspaceId,
            repositoryId, operationId: input.operationId };
        }, (): MekaVcsResult => ({ kind: 'unknown' })).finally(() => { delete attempt.cancel; });
        attempt.cancel = pending;
        return pending;
      }

      const after = input.after ?? 0;
      if (after > attempt.events.length) return { kind: 'unavailable' };
      if (attempt.receipt) return attempt.receipt.after === after ? attempt.receipt.result : { kind: 'unavailable' };
      const now = Date.now();
      if (attempt.checks >= MEKA_VCS_BRANCH_RECEIPT_LIMIT) return { kind: 'unknown' };
      if (attempt.checks > 0 && now - attempt.checkedAt < MEKA_VCS_BRANCH_RECEIPT_INTERVAL_MS) {
        return { kind: 'unavailable' };
      }
      attempt.checks += 1;
      attempt.checkedAt = now;
      const unknownReceipt = (): MekaVcsResult => {
        if (canSend()) attempt.canCancel = false;
        return { kind: 'unknown' };
      };
      if (after > 0) query.set('after', String(after));
      const pending = call<MekaVcsResult>('meka-vcs-branch-receipt', receiptPath + '?' + query.toString(), {
          canSend,
          timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS,
          parse: (data, status) => status === 200 ? parseMekaVcsRevisionResult(data, input, 'git', attempt.target) : null,
          mekaVcsFailure: () => ({ result: { kind: 'unknown' }, invalidateToken: false }),
        }).then((result): MekaVcsResult => {
          if (!canSend() || result.kind !== 'gitBranchSwitchReceipt') return unknownReceipt();
          if (result.events && result.nextAfter !== undefined) {
            const observed = [...attempt.events];
            if (result.nextAfter < observed.length) return unknownReceipt();
            for (const event of result.events) {
              const existingCode = observed[event.sequence - 1];
              if (existingCode ? existingCode !== event.code : observed.includes(event.code)) return unknownReceipt();
              if (!existingCode) observed.push(event.code);
            }
            attempt.events.splice(0, attempt.events.length, ...observed);
            attempt.observedEvents = true;
            attempt.cancelRequested ||= result.cancelRequested === true;
          } else if (attempt.observedEvents) {
            return unknownReceipt();
          }
          attempt.canCancel = result.events !== undefined && result.status === 'pending' && !attempt.cancelRequested;
          if (result.status === 'succeeded' || result.status === 'rejected') mekaVcsBranchAttempts.delete(writeScope);
          return result.events ? { ...result, cancelRequested: attempt.cancelRequested === true,
            canCancel: attempt.canCancel && !attempt.cancelSent } : result;
        }, unknownReceipt).finally(() => { delete attempt.receipt; });
      attempt.receipt = { after, result: pending };
      return pending;
    }

    const capability = mekaVcsCatalogues.get(scope);
    const repository = capability?.repositories.get(repositoryId);
    if (!capability || capability.expiresAt <= Date.now() || !repository) return { kind: 'unavailable' };
    if (!repository.revisions || (input.action === 'readGitBranches' && repository.kind !== 'git')) {
      return { kind: 'mekaReadUnsupported' };
    }
    const binding = JSON.stringify([scope, repositoryId, repository.revisionVersion]);
    const stillCurrent = () => {
      const current = mekaVcsCatalogues.get(scope);
      return sameIdentity() && !!current && current.expiresAt > Date.now() &&
        current.repositories.get(repositoryId)?.revisionVersion === repository.revisionVersion;
    };
    const candidateKey = JSON.stringify([scope, repositoryId]);

    if (input.action === 'switchGitBranch') {
      if (!repository.verifiedBranchSwitch) return { kind: 'rejected' };
      if (attempt || mekaVcsExecutionAttempts.has(writeScope)) return { kind: 'unknown' };
      const candidate = mekaVcsBranchCandidates.get(candidateKey);
      const { expectedHead, expectedBranch, targetRef, targetOid } = input;
      if (!candidate || candidate.binding !== binding || candidate.expiresAt <= Date.now() ||
        expectedHead !== candidate.result.head || expectedBranch !== candidate.result.branch ||
        'refs/heads/' + expectedBranch === targetRef ||
        !candidate.result.branches.some((branch) => branch.ref === targetRef && branch.oid === targetOid)) {
        return { kind: 'stale' };
      }
      if (mekaVcsBranchAttempts.size >= MEKA_VCS_CATALOGUE_LIMIT) return { kind: 'unavailable' };
      const reserved: MekaVcsBranchAttempt = { actor, scope, target: input, events: [], checks: 0, checkedAt: 0 };
      mekaVcsBranchAttempts.set(writeScope, reserved);
      mekaVcsBranchCandidates.delete(candidateKey);
      let dispatched = false;
      const canSend = () => stillCurrent() && candidate.expiresAt > Date.now();
      try {
        const current = await mekaBranchOccupancy(input.workspaceId, canSend, candidate.workspace.clientId);
        if (!current || current.key !== candidate.workspace.key || !canSend()) return { kind: 'stale' };
        const result = await call<MekaVcsResult>('meka-vcs-branch-switch', branchPath, {
          method: 'POST',
          body: { repositoryId, expectedHead, expectedBranch, targetRef, targetOid },
          canSend,
          onDispatch: () => { dispatched = true; },
          timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS,
          parse: (data, status) => status === 202 ? parseMekaVcsRevisionResult(data, input, 'git') : null,
          mekaVcsFailure: (status, envelope) => {
            const code = mekaVcsRecord(readFailureFields(envelope).details)?.code;
            const rejected = status === 409 &&
              (code === 'WORKSPACE_BUSY' || code === 'WORKSPACE_NOT_READY' || code === 'UNSUPPORTED');
            return { result: { kind: status === 409 && code === 'STALE_BRANCH_SELECTION' ? 'stale'
              : rejected ? 'rejected' : 'unknown' }, invalidateToken: status === 401 };
          },
        });
        if (result.kind === 'gitBranchSwitchAccepted') {
          mekaVcsBranchAttempts.set(writeScope, { ...reserved, operationId: result.operationId });
        } else if (result.kind === 'rejected' || result.kind === 'stale') {
          mekaVcsBranchAttempts.delete(writeScope);
        }
        return sameIdentity() ? result : { kind: 'unknown' };
      } catch {
        return { kind: dispatched ? 'unknown' : 'stale' };
      } finally {
        if (!dispatched) mekaVcsBranchAttempts.delete(writeScope);
      }
    }

    const view = mekaVcsRevisionView(input.action);
    query.set('view', view);
    if (input.action === 'readRevisionHistory' && input.cursor !== undefined) {
      const issued = mekaVcsCursors.get(input.cursor);
      if (!issued || issued.binding !== binding || issued.expiresAt <= Date.now()) return { kind: 'unavailable' };
      query.set('cursor', input.cursor);
    }
    const key = JSON.stringify([binding, query.toString()]);
    const existing = mekaVcsRevisionReads.get(writeScope);
    if (existing) return existing.key === key ? existing.result : { kind: 'unavailable' };
    if (mekaVcsRevisionReads.size >= MEKA_VCS_REVISION_LIMIT) return { kind: 'unavailable' };
    const startedAt = Date.now();
    const pending = (async (): Promise<MekaVcsResult> => {
      const workspace = view === 'branches' && repository.verifiedBranchSwitch && !attempt
        ? await mekaBranchOccupancy(input.workspaceId, stillCurrent)
        : null;
      if (!stillCurrent()) return { kind: 'unavailable' };
      const result = await call<MekaVcsResult>('meka-vcs-revisions', base + '/revisions?' + query.toString(), {
        canSend: stillCurrent,
        timeoutMs: deps.timeoutMs ?? MEKA_VCS_REVISION_TIMEOUT_MS,
        parse: (data, status) => status === 200
          ? parseMekaVcsRevisionResult(data, input, repository.kind, undefined, 'psb') : null,
        mekaVcsFailure: (status, envelope) => {
          const failure = readFailureFields(envelope);
          return { result: { kind: status === 404 || status === 405 ||
            mekaVcsRecord(failure.details)?.code === 'UNSUPPORTED' ? 'mekaReadUnsupported' : 'readFailed' },
            invalidateToken: status === 401 };
        },
      });
      if (!stillCurrent()) return { kind: 'unavailable' };
      if (result.kind === 'revisionHistory' && result.nextCursor) {
        if (mekaVcsCursors.has(result.nextCursor)) return { kind: 'readFailed' };
        if (mekaVcsCursors.size >= MEKA_VCS_CURSOR_LIMIT) {
          const oldest = mekaVcsCursors.keys().next().value;
          if (oldest !== undefined) mekaVcsCursors.delete(oldest);
        }
        mekaVcsCursors.set(result.nextCursor, { binding, expiresAt: startedAt + MEKA_VCS_CATALOGUE_TTL_MS });
      }
      if (result.kind === 'gitBranches') {
        mekaVcsBranchCandidates.delete(candidateKey);
        const expiresAt = startedAt + MEKA_VCS_BRANCH_CONFIRMATION_MS;
        if (workspace && Date.now() < expiresAt && !mekaVcsBranchAttempts.has(writeScope) &&
          !mekaVcsExecutionAttempts.has(writeScope)) {
          if (mekaVcsBranchCandidates.size >= MEKA_VCS_CATALOGUE_LIMIT) {
            const oldest = mekaVcsBranchCandidates.keys().next().value;
            if (oldest !== undefined) mekaVcsBranchCandidates.delete(oldest);
          }
          const available = { ...result, canSwitch: true };
          mekaVcsBranchCandidates.set(candidateKey, { result: available, workspace, expiresAt, binding });
          return available;
        }
      }
      return result;
    })().catch((): MekaVcsResult => ({ kind: 'readFailed' })).finally(() => mekaVcsRevisionReads.delete(writeScope));
    mekaVcsRevisionReads.set(writeScope, { key, result: pending });
    return pending;
  }

  return {
    async prepareMekaDispatch(input) {
      const { commandId, workspaceId } = input;
      if (commandId === 'workspace.release') {
        const payload = mekaVcsRecord(input.payload);
        const confirmation = payload && readMekaWorkspaceReleaseConfirmation({ ...payload, workspaceId });
        if (input.confirm !== true || !confirmation || input.targetKey != null) {
          throw createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_CONFIRMATION_STALE');
        }
        return {
          input: { ...input, payload: { expected: confirmation.expected } },
          ...await mekaWorkspaceRelease.prepareMekaTaskRelease(confirmation),
        };
      }
      const action = commandId === 'workspace.vcs.pullAll' ? 'pull-all'
        : commandId === 'workspace.vcs.resetAll' ? 'reset-all'
          : commandId === 'workspace.vcs.fileRevert' ? 'restore-file' : null;
      if (!action && commandId !== 'workspace.vcs.switchBranch') return;
      const stale = () => createIpcError('PRECONDITION_FAILED', 'PSB 版本或占用已变化，请重新检查并确认。');
      if (!workspaceId) throw stale();
      const scope = mekaVcsReadKey(workspaceId);
      if (!scope) throw stale();
      const workspaceKey = JSON.stringify([resolvePsbEndpoint().origin, workspaceId]);
      const payload = mekaVcsRecord(input.payload);
      if (!payload || mekaVcsBranchAttempts.has(workspaceKey) || mekaVcsExecutionAttempts.has(workspaceKey)) throw stale();
      const currentCatalogue = () => mekaVcsReadKey(workspaceId) === scope ? mekaVcsCatalogues.get(scope) : undefined;

      if (action) {
        const plan = mekaVcsExecutionPlans.get(workspaceKey);
        const confirmationId = payload.confirmationId;
        const target = plan?.restore ? {
          repositoryId: plan.rows[0]?.repositoryId,
          relativePath: plan.restore.proof.relativePath,
        } : undefined;
        if (!plan || plan.scope !== scope || plan.action !== action || plan.confirmationId !== confirmationId ||
          (action === 'restore-file' && (!target?.repositoryId || input.targetKey !== buildMekaVcsFileCommandTargetKey({
            repositoryId: target.repositoryId, path: target.relativePath,
          })))) throw stale();
        const ready = () => {
          const catalogue = currentCatalogue();
          return mekaVcsExecutionPlans.get(workspaceKey) === plan &&
            !!catalogue && catalogue.expiresAt > Date.now() && catalogue.execution?.version === plan.version &&
            catalogue.execution.actions.includes(action) && plan.expiresAt > Date.now() &&
            (!plan.restore || hasMekaRestoreEvidence(plan.restore.key, plan.restore.proof));
        };
        const occupation = await mekaBranchOccupancy(workspaceId, ready, plan.occupation.clientId);
        if (occupation?.key !== plan.occupation.key || !ready()) throw stale();
        return {
          input: {
            ...input, confirm: true,
            payload: { confirmationToken: plan.confirmationToken, ...(target ? { target, confirm: true } : {}) },
          },
          canSend: () => {
            if (!ready()) return false;
            mekaVcsExecutionPlans.delete(workspaceKey);
            return true;
          },
        };
      }

      const { repositoryId, branch, expectedHead, expectedBranch, targetRef, targetOid } = payload;
      const branchRequest = readMekaVcsRequest({ action: 'switchGitBranch', workspaceId, repositoryId,
        expectedHead, expectedBranch, targetRef, targetOid });
      if (!branchRequest || branchRequest.action !== 'switchGitBranch' || input.targetKey !== repositoryId) throw stale();
      const candidateKey = JSON.stringify([scope, repositoryId]);
      const candidate = mekaVcsBranchCandidates.get(candidateKey);
      if (!candidate || candidate.result.head !== expectedHead || candidate.result.branch !== expectedBranch ||
        'refs/heads/' + expectedBranch === targetRef ||
        !candidate.result.branches.some((choice) => choice.name === branch && choice.ref === targetRef && choice.oid === targetOid)) throw stale();
      const ready = () => {
        const catalogue = currentCatalogue();
        const repository = catalogue?.repositories.get(branchRequest.repositoryId);
        return !!catalogue && catalogue.expiresAt > Date.now() && repository?.verifiedBranchSwitch === true &&
          candidate.binding === JSON.stringify([scope, repositoryId, repository.revisionVersion]) &&
          candidate.expiresAt > Date.now() && mekaVcsBranchCandidates.get(candidateKey) === candidate;
      };
      const occupation = await mekaBranchOccupancy(workspaceId, ready, candidate.workspace.clientId);
      if (occupation?.key !== candidate.workspace.key || !ready()) throw stale();
      return {
        input: { ...input, payload: { repositoryId, branch, expectedHead, expectedBranch, targetRef, targetOid } },
        canSend: () => {
          if (!ready()) return false;
          mekaVcsBranchCandidates.delete(candidateKey);
          return true;
        },
      };
    },
    async listWorkspaces(input) {
      const params = new URLSearchParams();
      if (input?.clientId) params.set('clientId', input.clientId);
      if (input?.readyOnly === true) params.set('readyOnly', '1');
      const query = params.toString();
      const path = query.length > 0
        ? `${PSB_CINDY_ROUTES.workspaces}?${query}`
        : PSB_CINDY_ROUTES.workspaces;
      return call('list-workspaces', path, {
        parse: readArray('workspaces', parsePsbRemoteWorkspace),
      });
    },
    async listClients() {
      return call('list-clients', PSB_CINDY_ROUTES.clients, {
        parse: readArray('clients', parsePsbRemoteClient),
      });
    },
    async listProjectTemplates() {
      return call('list-templates', PSB_CINDY_ROUTES.projectTemplates, {
        parse: readArray('templates', parsePsbProjectTemplate),
      });
    },
    async createWorkspace(input) {
      return call('create-workspace', PSB_CINDY_ROUTES.workspaces, {
        method: 'POST',
        body: input,
        parse: (data) => {
          if (typeof data !== 'object' || data === null) return null;
          return parsePsbRemoteWorkspace((data as Record<string, unknown>)['workspace']);
        },
      });
    },
    async getWorkspace(workspaceId) {
      return call('get-workspace', PSB_CINDY_ROUTES.workspace(workspaceId), {
        parse: (data) => {
          if (typeof data !== 'object' || data === null) return null;
          const row = data as Record<string, unknown>;
          return parsePsbRemoteWorkspace(row['workspace'] ?? row);
        },
      });
    },
    async occupyWorkspace(workspaceId, note) {
      const trimmed = note?.trim();
      return call('occupy-workspace', PSB_CINDY_ROUTES.occupy(workspaceId), {
        method: 'POST',
        ...(trimmed ? { body: { note: trimmed } } : {}),
        parse: parseWorkspaceOperation,
      });
    },
    async updateWorkspaceNote(input) {
      try {
        const workspace = await call<PsbRemoteWorkspace>(
          'update-workspace-note',
          PSB_CINDY_ROUTES.workspaceNote(input.workspaceId),
          {
            method: 'PATCH',
            body: { note: input.note },
            parse: (data) => parsePsbRemoteWorkspace(data),
          },
        );
        return { kind: 'updated', workspace };
      } catch (error) {
        if (!(error instanceof PsbClientError)) return { kind: 'rejected', reason: 'unavailable' };
        if (isPsbRouteUnsupported(error) || isPsbOldRouteForbidden(error)) {
          return { kind: 'unsupported' };
        }
        const code = error.detailsCode ?? error.failure.code;
        if (code === PSB_ERROR_CODES.workspaceNotOccupied ||
            code === 'WORKSPACE_NOT_OCCUPIED' || code === 'NOT_OCCUPIED') {
          return { kind: 'rejected', reason: 'not-occupied' };
        }
        if (error.status === 403) return { kind: 'rejected', reason: 'forbidden' };
        if (error.status === 400 || code === 'BAD_REQUEST' || code === 'NOTE_INVALID' ||
            code === 'INVALID_NOTE') {
          return { kind: 'rejected', reason: 'invalid' };
        }
        return { kind: 'rejected', reason: 'unavailable' };
      }
    },
    async unityPlaymode(input) {
      const failed = (kind: 'rejected' | 'unavailable', failureCode: string | null): PsbWorkspaceUnityPlaymodeResult => ({
        kind,
        workspaceId: input.workspaceId,
        action: input.action,
        state: null,
        isPlaying: null,
        projectPath: null,
        reasonZh: null,
        durationMs: null,
        changed: null,
        operationId: null,
        reportedAt: null,
        failureCode,
      });
      try {
        const view = await call<PsbWorkspaceUnityPlaymodeView>(
          'unity-playmode',
          PSB_CINDY_ROUTES.workspaceUnityPlaymode(input.workspaceId),
          {
            method: 'POST',
            body: { action: input.action },
            timeoutMs: deps.timeoutMs ?? 45_000,
            parse: (data) => parsePsbWorkspaceUnityPlaymodeView(data),
          },
        );
        if (view.workspaceId !== input.workspaceId || view.action !== input.action) {
          return failed('unavailable', null);
        }
        return {
          kind: 'completed',
          workspaceId: view.workspaceId,
          action: view.action,
          state: view.state,
          isPlaying: view.isPlaying,
          projectPath: view.projectPath,
          reasonZh: view.reasonZh,
          durationMs: view.durationMs,
          changed: view.changed,
          operationId: view.operationId,
          reportedAt: view.reportedAt,
          failureCode: null,
        };
      } catch (error) {
        if (!(error instanceof PsbClientError)) return failed('unavailable', null);
        if (error.status === 404 || error.status === 405 || isPsbRouteUnsupported(error)) {
          return {
            kind: 'unsupported',
            workspaceId: input.workspaceId,
            action: input.action,
            state: null,
            isPlaying: null,
            projectPath: null,
            reasonZh: null,
            durationMs: null,
            changed: null,
            operationId: null,
            reportedAt: null,
            failureCode: null,
          };
        }
        const code = error.detailsCode ?? error.failure.code;
        if (error.status === 403 || error.status === 409 || error.status === 400) {
          return failed('rejected', code);
        }
        return failed('unavailable', null);
      }
    },
    async releaseWorkspace(workspaceId) {
      return call('release-workspace', PSB_CINDY_ROUTES.occupy(workspaceId), {
        method: 'DELETE',
        parse: parseWorkspaceOperation,
      });
    },
    ...mekaWorkspaceRelease,
    async mekaWorkspaceTransferRecipients(workspaceId, mekaReconcile) {
      const mekaKey = mekaTransferKey(workspaceId);
      if (!mekaKey) return { kind: 'pending' };
      const mekaAttempt = mekaAttempts.get(mekaKey);
      if (mekaReconcile) {
        if (!mekaAttempt || mekaAttempt.phase === 'meka-in-flight') return { kind: 'pending' };
        if (mekaAttempt.phase === 'meka-cleared' || mekaAttempt.phase === 'meka-rejected') {
          return { kind: 'meka-cleared' };
        }
        const mekaStillCurrent = () => mekaTransferKey(workspaceId) === mekaKey;
        try {
          const mekaChanged = await call('meka-transfer-check', PSB_CINDY_ROUTES.workspaces, {
            canSend: mekaStillCurrent,
            parse: (data) => {
              const rows = mekaTransferRecord(data)?.['workspaces'];
              if (!Array.isArray(rows)) return null;
              const row = rows.find((entry) => mekaTransferRecord(entry)?.['id'] === workspaceId);
              const occupancy = mekaTransferRecord(mekaTransferRecord(row)?.['occupancy']);
              const occupiedAt = occupancy?.['occupiedAt'];
              return (occupancy?.['occupied'] === false && occupancy['personId'] === null &&
                  occupiedAt === null) ||
                (occupancy?.['occupied'] === true && typeof occupancy['personId'] === 'string' &&
                  /^[1-9][0-9]{0,18}$/.test(occupancy['personId']) &&
                  typeof occupiedAt === 'number' && Number.isSafeInteger(occupiedAt) &&
                  occupiedAt > mekaAttempt.expectedOccupiedAt);
            },
          });
          if (mekaChanged && mekaStillCurrent() && mekaAttempts.get(mekaKey) === mekaAttempt) {
            mekaAttempt.phase = 'meka-cleared';
            return { kind: 'meka-cleared' };
          }
        } catch {
          return { kind: 'pending' };
        }
        return { kind: 'pending' };
      }
      if (mekaAttempt?.phase === 'meka-in-flight' || mekaAttempt?.phase === 'meka-pending') {
        return { kind: 'pending' };
      }
      return call('meka-transfer-recipients', PSB_CINDY_ROUTES.mekaOccupancyTransfer(workspaceId), {
        parse: (data) => {
          const entries = mekaTransferRecord(data)?.['recipients'];
          if (!Array.isArray(entries)) return null;
          const recipients: MekaWorkspaceTransferRecipient[] = [];
          const seen = new Set<string>();
          for (const entry of entries) {
            const record = mekaTransferRecord(entry);
            const personId = record?.['personId'];
            const name = record?.['name'];
            if (typeof personId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(personId) ||
                typeof name !== 'string' || !name.trim() || seen.has(personId)) return null;
            seen.add(personId);
            recipients.push({ personId, name: name.trim().slice(0, 256) });
          }
          return recipients;
        },
      });
    },
    async mekaTransferWorkspace(input) {
      const { workspaceId, ...body } = input;
      const mekaKey = mekaTransferKey(workspaceId);
      if (!mekaKey) return { kind: 'rejected', reason: 'unavailable' };
      const mekaPrevious = mekaAttempts.get(mekaKey);
      if (mekaPrevious?.phase === 'meka-in-flight' || mekaPrevious?.phase === 'meka-pending') {
        return { kind: 'pending' };
      }
      if (mekaPrevious?.phase === 'meka-cleared' && input.expectedOccupiedAt <= mekaPrevious.expectedOccupiedAt) {
        return { kind: 'rejected', reason: 'occupancy-changed' };
      }
      const mekaAttempt: MekaTransferAttempt = {
        expectedOccupiedAt: input.expectedOccupiedAt,
        phase: 'meka-in-flight',
      };
      mekaAttempts.set(mekaKey, mekaAttempt);
      const canSend = () => mekaTransferKey(workspaceId) === mekaKey;
      try {
        const mekaResult = await call<MekaWorkspaceTransferResult>(
          'meka-transfer-occupancy', PSB_CINDY_ROUTES.mekaOccupancyTransfer(workspaceId), {
            method: 'POST',
            body,
            canSend,
            parse: (data) => {
              const receipt = mekaTransferRecord(data);
              const occupancy = mekaTransferRecord(receipt?.['occupancy']);
              const occupiedAt = occupancy?.['occupiedAt'];
              return receipt?.['workspaceId'] === workspaceId &&
                occupancy?.['personId'] === input.recipientId &&
                typeof occupiedAt === 'number' && Number.isSafeInteger(occupiedAt) &&
                occupiedAt > input.expectedOccupiedAt
                ? { kind: 'transferred' }
                : null;
            },
          },
        );
        mekaAttempt.phase = 'meka-cleared';
        return mekaResult;
      } catch (error) {
        if (error instanceof PsbClientError && error.status !== null &&
            error.status >= 400 && error.status < 500 && error.status !== 408) {
          const code = error.detailsCode ?? error.failure.code;
          if (input.force === true) {
            // task-79：force 的 409 各有可行动阶段，不能一律画成 busy。
            const forceReason =
              code === 'FORCE_TRANSFER_UNAVAILABLE' ? 'unsupported' as const
                : code === 'FORCE_TRANSFER_TEARDOWN_FAILED' ? 'release-failed' as const
                  : code === 'FORCE_TRANSFER_IN_PROGRESS' ? 'force-in-progress' as const
                    : code === 'OCCUPANCY_CHANGED' ? 'occupancy-changed' as const
                      : error.status === 403 ? 'forbidden' as const
                        : error.status === 409 ? 'busy' as const : 'unavailable' as const;
            mekaAttempt.phase = forceReason === 'occupancy-changed' ? 'meka-cleared' : 'meka-rejected';
            return { kind: 'rejected', reason: forceReason };
          }
          mekaAttempt.phase = code === 'OCCUPANCY_CHANGED' ? 'meka-cleared' : 'meka-rejected';
          return {
            kind: 'rejected',
            reason: code === 'OCCUPANCY_CHANGED'
              ? 'occupancy-changed'
              : error.status === 409 ? 'busy' : 'unavailable',
          };
        }
        mekaAttempt.phase = 'meka-pending';
        return { kind: 'pending' };
      }
    },
    async runRemoteAction(input) {
      assertRemoteAction(input);
      const result = (await call<{ value: unknown }>('workspace-vcs-action', input.path, {
        method: input.method,
        ...(input.body === undefined ? {} : { body: input.body }),
        allowEmptyResult: true,
        parse: (data) => ({ value: data }),
      })) as { value: unknown } | undefined;
      return result === undefined ? null : result.value;
    },
    async remoteProjectRequest(input) {
      if (!/^\/api\/cindy\/remote\/projects(?:\/|$)/u.test(input.path) || !isAllowedPsbRemoteActionPath(input.path)) {
        throw createIpcError('INVALID_PARAMS', 'remote project path is not an allowed PSB path');
      }
      const result = await call<{ value: unknown }>('remote-project', input.path, {
        method: input.method,
        ...(input.body === undefined ? {} : { body: input.body }),
        allowEmptyResult: true,
        redirect: 'error',
        artifact: input.artifact,
        canSend: input.canSend,
        parse: (data) => ({ value: data }),
      });
      return result?.value ?? null;
    },
    async streamRemoteProjectArtifact(path, signal, canSend) {
      if (!/^\/api\/cindy\/remote\/projects\/[\w.-]+\/builds\/[\w.-]+\/artifact\?file=/u.test(path) ||
          !isAllowedPsbRemoteActionPath(path)) {
        throw createIpcError('INVALID_PARAMS', 'Invalid remote project artifact route');
      }
      return call('remote-project-artifact', path, {
        redirect: 'error',
        timeoutMs: PROJECT_ARTIFACT_HEADER_TIMEOUT_MS,
        signal,
        canSend,
        parse: () => null,
        streamArtifact(response) {
          if (response.status !== 200 || !response.body ||
              response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/octet-stream') {
            void response.body?.cancel().catch(() => undefined);
            throw createIpcError('PRECONDITION_FAILED', 'Invalid remote project artifact response');
          }
          return response;
        },
      });
    },
    async mekaWorkspaceVcs(input) {
      if (input.action === 'prepareRevert' && input.managed === true) {
        const request = readMekaVcsRequest(input);
        return request?.action === 'prepareRevert' && request.managed === true
          ? mekaPrepareManagedRestoreProof(request) : { kind: 'rejected' };
      }
      if (isMekaVcsExecutionRequest(input)) {
        const request = readMekaVcsRequest(input);
        return request && isMekaVcsExecutionRequest(request)
          ? mekaWorkspaceVcsExecution(request) : { kind: 'rejected' };
      }
      if (isMekaVcsRevisionRequest(input)) {
        const request = readMekaVcsRequest(input);
        return request && isMekaVcsRevisionRequest(request)
          ? mekaWorkspaceRevision(request, PSB_CINDY_ROUTES.workspace(request.workspaceId) + '/vcs')
          : { kind: 'rejected' };
      }
      if (input.action === 'readFileDiff') {
        const request = readMekaVcsRequest(input);
        return request?.action === 'readFileDiff'
          ? mekaWorkspaceFileDiff(request) : { kind: 'rejected' };
      }
      if (input.action === 'rescan') {
        const request = readMekaVcsRequest(input);
        return request?.action === 'rescan' ? mekaWorkspaceRescan(request) : { kind: 'rejected' };
      }
      if (input.action === 'deleteFile') {
        const request = readMekaVcsRequest(input);
        return request?.action === 'deleteFile' ? mekaWorkspaceDeleteFile(request) : { kind: 'rejected' };
      }
      if (input.action === 'fetch' || input.action === 'push' || input.action === 'pull') {
        const request = readMekaVcsRequest(input);
        return request && (request.action === 'fetch' || request.action === 'push' || request.action === 'pull')
          ? mekaWorkspaceRepositorySync(request) : { kind: 'rejected' };
      }
      const identity = resolvePsbConnectionIdentity(deps.getAuthState());
      const canSend = () => {
        const current = resolvePsbConnectionIdentity(deps.getAuthState());
        return identity.kind === 'ready' && current.kind === 'ready' &&
          current.identity.orgSlug === identity.identity.orgSlug &&
          current.identity.membershipId === identity.identity.membershipId;
      };
      const base = PSB_CINDY_ROUTES.workspace(input.workspaceId) + '/vcs';
      if (input.action === 'read' || input.action === 'readCatalogue' || input.action === 'readRepository') {
        const scope = mekaVcsReadKey(input.workspaceId);
        if (!scope) return { kind: 'readFailed' };
        const repositoryId = input.action === 'readRepository' ? input.repositoryId : undefined;
        const catalogue = input.action === 'readCatalogue';
        const capability = mekaVcsCatalogues.get(scope);
        const repository = repositoryId === undefined ? undefined : capability?.repositories.get(repositoryId);
        if (repositoryId !== undefined &&
          (!capability || capability.expiresAt <= Date.now() || !repository)) {
          return { kind: 'unavailable' };
        }
        if (repository?.kind === 'p4' && !repository.mekaP4OpenedOnly) return { kind: 'mekaReadUnsupported' };
        const mekaCoverage = repository?.mekaP4OpenedOnly ? 'opened-only' : undefined;
        const key = JSON.stringify([scope, input.action, repositoryId, repository?.version]);
        const existing = mekaVcsReads.get(key);
        if (existing) return existing;
        const restoreVersion = capability?.execution?.actions.includes('restore-file') ? capability.execution.version : undefined;
        const restoreKey = repository?.kind === 'git' && restoreVersion !== undefined && repositoryId !== undefined
          ? JSON.stringify([scope, repositoryId]) : undefined;
        const startedAt = Date.now();
        const stillCurrent = () => {
          if (mekaVcsReadKey(input.workspaceId) !== scope) return false;
          if (repositoryId === undefined) return true;
          const mekaCurrentCapability = mekaVcsCatalogues.get(scope);
          return !!repository && !!mekaCurrentCapability && mekaCurrentCapability.expiresAt > Date.now() &&
            mekaCurrentCapability.repositories.get(repositoryId)?.version === repository.version;
        };
        const pending = call<MekaVcsResult>('meka-vcs-read', catalogue ? base + '?catalog=1'
          : repositoryId === undefined ? base + '?snapshot=1'
            : base + '?snapshot=1&repositoryId=' + encodeURIComponent(repositoryId) +
              (mekaCoverage ? '&coverage=' + mekaCoverage : ''), {
          canSend: stillCurrent,
          timeoutMs: deps.timeoutMs ?? (catalogue ? MEKA_VCS_CATALOGUE_TIMEOUT_MS
            : repositoryId === undefined ? MEKA_VCS_SNAPSHOT_TIMEOUT_MS : MEKA_VCS_REPOSITORY_TIMEOUT_MS),
          parse: (data) => catalogue ? parseMekaVcsCatalogue(data, input.workspaceId)
            : (repositoryId !== undefined && capability
              ? parseMekaVcsRepositorySnapshot(data, input.workspaceId, repositoryId, capability, mekaCoverage)
              : parseMekaVcsWorkspaceSnapshot(data, input.workspaceId)),
          mekaVcsFailure: (status, envelope) => {
            const failure = readFailureFields(envelope);
            return {
              result: { kind: status === 409 && (failure.code === 'UNSUPPORTED' ||
                mekaVcsRecord(failure.details)?.code === 'UNSUPPORTED')
                ? input.action === 'read' ? 'unavailable' : 'mekaReadUnsupported'
                : 'readFailed' },
              invalidateToken: status === 401,
            };
          },
        }).then((result): MekaVcsResult => {
          if (!stillCurrent()) return { kind: 'readFailed' };
          if (restoreKey && restoreVersion !== undefined && mekaVcsCatalogues.get(scope)?.execution?.version === restoreVersion) {
            if (result.kind === 'repository' && result.filesSupported && result.verifiedGitRevert &&
              result.mekaGitRevertContentProof && !result.snapshot.truncated && result.snapshot.scannedAt) {
              storeMekaWorkspaceEvidence(mekaVcsRestoreSnapshots, restoreKey, {
                version: restoreVersion, expiresAt: startedAt + MEKA_VCS_MANAGED_RESTORE_EVIDENCE_MS, snapshot: result.snapshot,
              });
            } else {
              mekaVcsRestoreSnapshots.delete(restoreKey);
            }
          }
          if (catalogue) {
            if (result.kind === 'catalogue' && result.singleRepositorySnapshot) {
              const now = Date.now();
              const previous = mekaVcsCatalogues.get(scope);
              const equivalent = previous && previous.expiresAt > now &&
                previous.filesSupported === result.filesSupported && previous.verifiedGitRevert === result.verifiedGitRevert;
              const repositories = new Map(result.repositories.filter((repo) => repo.available).map((repo) => {
                const mekaP4OpenedOnly = repo.kind === 'p4' && result.p4OpenedOnly === true;
                const binding = JSON.stringify([repo.kind, repo.relPath, repo.rootCheckout, mekaP4OpenedOnly]);
                const prior = equivalent ? previous.repositories.get(repo.id) : undefined;
                const current = prior?.binding === binding ? prior : {
                  binding, version: ++mekaVcsCatalogueVersion, kind: repo.kind, mekaP4OpenedOnly,
                };
                const revisions = result.repositoryRevisions === true;
                const verifiedBranchSwitch = revisions && repo.kind === 'git' && result.verifiedGitBranchSwitch === true;
                return [repo.id, { ...current, revisions, verifiedBranchSwitch,
                  revisionVersion: prior?.binding === binding && prior.revisions === revisions &&
                    prior.verifiedBranchSwitch === verifiedBranchSwitch
                    ? prior.revisionVersion : ++mekaVcsCatalogueVersion,
                }] as const;
              }));
              mekaVcsCatalogues.delete(scope);
              if (mekaVcsCatalogues.size >= MEKA_VCS_CATALOGUE_LIMIT) {
                const oldest = mekaVcsCatalogues.keys().next().value;
                if (oldest !== undefined) mekaVcsCatalogues.delete(oldest);
              }
              const actions = [...(result.mekaVcsExecutionActions ?? []), ...(result.mekaVcsBatchExecutionActions ?? [])];
              mekaVcsCatalogues.set(scope, {
                expiresAt: now + MEKA_VCS_CATALOGUE_TTL_MS, repositories,
                filesSupported: result.filesSupported, verifiedGitRevert: result.verifiedGitRevert,
                syncActions: result.repositorySyncActions,
                fileDiff: result.fileDiff === true,
                aheadBehind: result.aheadBehind === true,
                ...(actions.length > 0 ? { execution: mekaExecutionCatalogue(result.repositories, actions, previous, now) } : {}),
              });
            } else if (result.kind === 'catalogue' || result.kind === 'unavailable' || result.kind === 'mekaReadUnsupported') {
              mekaVcsCatalogues.delete(scope);
            }
          }
          return result;
        })
          .catch((): MekaVcsResult => {
            if (restoreKey && mekaVcsCatalogues.get(scope)?.execution?.version === restoreVersion) {
              mekaVcsRestoreSnapshots.delete(restoreKey);
            }
            return { kind: 'readFailed' };
          })
          .finally(() => mekaVcsReads.delete(key));
        mekaVcsReads.set(key, pending);
        return pending;
      }
      if (identity.kind !== 'ready') return { kind: 'rejected' };
      const legacyScope = mekaVcsReadKey(input.workspaceId);
      const mayUseLegacyRevert = () => legacyScope !== null && mekaVcsReadKey(input.workspaceId) === legacyScope &&
        !mekaVcsCatalogues.get(legacyScope)?.execution?.actions.includes('restore-file');
      if (!mayUseLegacyRevert() || (input.action === 'revert' && input.proofId?.startsWith('meka-managed-'))) {
        return { kind: 'gitRevertUnavailable' };
      }
      const noPendingExecution = () =>
        !mekaVcsExecutionAttempts.has(JSON.stringify([resolvePsbEndpoint().origin, input.workspaceId]));
      if (!noPendingExecution()) return { kind: 'unknown' };

      const path = base + '/files';
      let body: Record<string, unknown> = {
        action: input.action,
        ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
      };
      if (input.action === 'revert' || input.action === 'prepareRevert') {
        if (!input.repositoryId.startsWith('git:') ||
          (input.action === 'revert' && !input.proofId)) return { kind: 'gitRevertUnavailable' };
        const snapshot = input.snapshot;
        body = {
          ...body,
          action: input.action === 'revert' ? 'meka-apply-git-revert' : 'meka-preview-git-revert',
          ...(input.action === 'revert' ? { confirm: true, mekaProofId: input.proofId } : {}),
          paths: snapshot.changes.map((change) => change.path),
          expected: snapshot.changes.map(({ path: filePath, action, code }) =>
            ({ path: filePath, action, ...(code === undefined ? {} : { code }) })),
        };
        if (input.action === 'prepareRevert') {
          const key = mekaVcsReadKey(input.workspaceId);
          if (!key) return { kind: 'gitRevertUnavailable' };
          const stillCurrent = () => mekaVcsReadKey(input.workspaceId) === key && noPendingExecution() && mayUseLegacyRevert();
          try {
            const prepared = await call<MekaVcsResult>('meka-vcs-revert-proof', path, {
              method: 'POST', body, canSend: stillCurrent,
              mekaVcsFailure: () => ({ result: { kind: 'stale' }, invalidateToken: false }),
              parse: (data) => {
                const receipt = mekaVcsRecord(data);
                const proofId = receipt?.proofId;
                return receipt?.workspaceId === input.workspaceId && receipt.repositoryId === input.repositoryId &&
                  typeof proofId === 'string' && /^[a-f0-9-]{36}$/u.test(proofId)
                  ? { kind: 'prepared', proofId } : null;
              },
            });
            return stillCurrent() ? prepared : { kind: 'stale' };
          } catch {
            return { kind: 'stale' };
          }
        }
      }
      if (!canSend()) return { kind: 'rejected' };
      try {
        return await call<MekaVcsResult>('meka-vcs-action', path, {
          method: 'POST',
          body,
          canSend: () => canSend() && noPendingExecution() && mayUseLegacyRevert(),
          mekaVcsFailure: (status, envelope) => {
            if (input.action === 'revert' && status === 409) {
              const receipt = readFailureFields(envelope);
              const details = mekaVcsRecord(receipt.details);
              if (details?.workspaceId === input.workspaceId) {
                if (receipt.code === 'WORKSPACE_VCS_STALE') {
                  return { result: { kind: 'stale' }, invalidateToken: false };
                }
                const error = mekaVcsRecord(envelope?.error);
                if (error?.code === 'CONFLICT' && details.code === 'OPERATION_BUSY' &&
                  typeof error.message === 'string' && error.message.trim() !== '') {
                  return { result: { kind: 'rejected' }, invalidateToken: false };
                }
              }
            }
            const failure = mekaVcsHttpFailure(status, envelope, input.workspaceId);
            return {
              result: { kind: failure === 'unknown' ? 'unknown' : 'rejected' },
              invalidateToken: failure === 'auth-rejected',
            };
          },
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt?.workspaceId === input.workspaceId &&
              receipt.repositoryId === (input.repositoryId ?? null) &&
              receipt.action === body.action && (input.action !== 'revert' || receipt.attached !== true) &&
              typeof receipt.operationId === 'string' && receipt.operationId.trim() !== '' &&
              receipt.operationId.length <= 64
              ? { kind: 'accepted', operationId: receipt.operationId } : null;
          },
        });
      } catch {
        return { kind: 'unknown' };
      }
    },
    workspaceServerStatus,
    mekaWorkspaceServerLogs,
    workspaceServerAction,
    workspaceServerOperation,
    async listSessions(workspaceId) {
      return call('list-sessions', PSB_CINDY_ROUTES.sessions(workspaceId), {
        parse: readArray('sessions', parsePsbRemoteSession),
      });
    },
    /**
     * 新建会话。
     *
     * **先读工作区快照、再建会话**：PSB 的会话响应只有单行（不带工作区），而工作区行是
     * createSession 返回值的一部分。旧实现「先建、后补列表」在列表请求失败时会把**已经建好
     * 的 PSB 会话丢掉**（抛错 → 调用方认为没建成 → 远端留下一条没人认领的会话，本地也不落
     * `remoteHostId`）。现在查询失败发生在创建**之前**：读不到工作区就一个请求都不发；
     * 读到了就带着快照建，创建失败照常抛（不产生任何本地副作用）。
     *
     * 请求数：新建会话固定 2 次 HTTP（列表 + 创建）。会话创建是用户点一次的动作，不是热路径；
     * 用一次额外读换「绝不产生孤儿会话」是划算的。
     */
    async createSession(input) {
      const workspace = await requireWorkspaceById(input.workspaceId, 'create-session-preflight');
      const session = await call('create-session', PSB_CINDY_ROUTES.sessions(input.workspaceId), {
        method: 'POST',
        body: {
          agentKind: input.agentKind satisfies PsbAgentKind,
          ...(input.title === undefined ? {} : { title: input.title }),
          clientRequestId: input.clientRequestId,
          // 省略 = `agent`（用户任务）。只有过渡兜底的内部串流会话传 `internal`：PSB 默认
          // 不把它列进会话列表、不增加 `sessionCount`。其它值 PSB 会 400，所以这里不做猜测。
          ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
        },
        parse: parseSessionRow,
      });
      if (session.workspaceId !== workspace.id) {
        // 服务端把会话建到了别的工作区：契约违约，但会话已经存在——不能在这里抛错把它变成
        // 「没建成」（否则又回到「丢 sessionId」）。保留创建前读到的工作区行并留诊断。
        deps.logger.warn('psb returned a session for a workspace other than requested', {
          requestedWorkspaceId: workspace.id,
          sessionWorkspaceId: session.workspaceId,
          sessionId: session.id,
        });
      }
      return { session, workspace };
    },
    async subscribeWorkspaceStream(workspaceId) {
      // 工作区级服务接口：解析当前 running 桌面访问会话，返回 `{ sessionId, streamPath?, … }`。
      // 不传订阅参数（`subscriberId` 由观看端实例自己稳定生成并拼到 WS URL，见 `streamViewer`；
      // `errors=frame` 等参数本轮不加，保持与旧版逐字节一致）。
      //
      // `mapNoRunningSession`：没有 running 访问会话是 PSB 这里唯一的 409 形状（details.code
      // ='NO_RUNNING_SESSION' + details.state），要解析成可行动失败，而不是落回「操作失败」。
      return call(
        'stream-subscribe',
        PSB_CINDY_ROUTES.streamSubscribe(workspaceId),
        {
          method: 'POST',
          mapNoRunningSession: true,
          parse: (data) => parsePsbWorkspaceStreamSubscription(data),
        },
      );
    },
    async startWorkspaceAccess(workspaceId) {
      // CINDY-RW-17 幂等 ensure 的写入口（Cindy 命名空间，Bearer 已放行）。
      // 202 = 开始启动；200 = 已 starting / running（`attached:true`）。业务失败
      // （403 WORKSPACE_NOT_OCCUPIED / 409 WORKSPACE_OCCUPIED_BY_OTHER）由调用方按可行动失败处理。
      return call('workspace-access-start', PSB_CINDY_ROUTES.accessStart(workspaceId), {
        method: 'POST',
        parse: parsePsbWorkspaceAccessStartResult,
      });
    },
    async readWorkspaceAccess(workspaceId) {
      const read = await readMekaWorkspaceAccess(workspaceId);
      return read.state;
    },
    async readMekaWorkspaceViewerCount(workspaceId) {
      const read = await readMekaWorkspaceAccess(workspaceId, { reuseSnapshot: true });
      return read.subscribers;
    },
    /**
     * 网页同款「启动访问」状态机（CINDY-RW-17）。**永不抛异常**，失败收敛成可行动结果。
     *
     * 顺序刻意固定（与 Cindy 网页接入口径一致）：
     *   读 `GET …/access` → `running` 直接返回（不 POST）；`starting` 只轮询（不重复 POST）；
     *   `stopping` 等落定再 POST；`none` / `stopped` / `failed` / 未知词 POST `access/start`
     *   （幂等 ensure）→ 轮询到 `running`。
     *
     * 请求数：running / starting 只读；终态 = 1 次 POST + N 次读。所有请求的超时都被压到
     * 「剩余总预算」以内（见 {@link PSB_ACCESS_POLL_DEFAULT}，生产 90s 覆盖 Unity 冷启动）。
     */
    async ensureWorkspaceAccess(workspaceId) {
      const pollAttempts = Math.max(
        1,
        deps.accessPoll?.attempts ?? PSB_ACCESS_POLL_DEFAULT.attempts,
      );
      const pollIntervalMs = Math.max(
        0,
        deps.accessPoll?.intervalMs ?? PSB_ACCESS_POLL_DEFAULT.intervalMs,
      );
      const totalMs = Math.max(1, deps.accessPoll?.totalMs ?? PSB_ACCESS_POLL_DEFAULT.totalMs);
      const deadline = Date.now() + totalMs;
      /** 剩余预算；每次请求的超时都压到它以内，保证整条流程不越过 deadline。 */
      const remainingBudgetMs = (): number => Math.max(1, deadline - Date.now());
      /** 最后一次观察到的状态（预算用尽时据它选「等启动 / 等结束」文案）。 */
      let lastState: PsbWorkspaceAccessState | null = null;

      /** 一次 access 相关请求的结果。 */
      type AccessStep =
        | { readonly kind: 'state'; readonly state: PsbWorkspaceAccessState | null }
        | { readonly kind: 'unsupported' }
        | {
            readonly kind: 'blocked';
            readonly reason: 'not-occupied' | 'occupied-by-other';
            readonly failure: PsbRemoteFailure;
          }
        | { readonly kind: 'error'; readonly failure: PsbRemoteFailure };

      function classify(error: unknown): AccessStep {
        const failure = toPsbRemoteFailure(error);
        const unavailable = isAccessEnsureRouteUnavailable(error);
        deps.logger.info('psb workspace access request failed', {
          workspaceId,
          unavailable,
          code: failure.code,
          status: error instanceof PsbClientError ? error.status : null,
        });
        if (unavailable) return { kind: 'unsupported' };
        // PSB 的守卫契约：空闲未占用 / 被他人占用是两个不同下一步（确认占用 / 等对方释放）。
        if (failure.code === PSB_ERROR_CODES.workspaceNotOccupied) {
          return { kind: 'blocked', reason: 'not-occupied', failure };
        }
        if (failure.code === PSB_ERROR_CODES.occupiedByOther) {
          return { kind: 'blocked', reason: 'occupied-by-other', failure };
        }
        return { kind: 'error', failure };
      }

      /** 非 state 步骤 → 最终结果（state 步骤返回 `null`，由调用方继续状态机）。 */
      function settle(step: AccessStep): PsbWorkspaceAccessEnsureOutcome | null {
        if (step.kind === 'unsupported') return { ok: false, reason: 'unsupported', failure: null };
        if (step.kind === 'blocked') {
          return { ok: false, reason: step.reason, failure: step.failure };
        }
        if (step.kind === 'error') return { ok: false, reason: 'failed', failure: step.failure };
        return null;
      }

      async function readState(): Promise<AccessStep> {
        try {
          const read = await readMekaWorkspaceAccess(workspaceId, { timeoutMs: remainingBudgetMs() });
          if (read.state !== null) lastState = read.state;
          return { kind: 'state', state: read.state };
        } catch (error) {
          return classify(error);
        }
      }

      async function startAccess(): Promise<AccessStep> {
        try {
          const result = await call<PsbWorkspaceAccessStartResult>(
            'workspace-access-start',
            PSB_CINDY_ROUTES.accessStart(workspaceId),
            {
              method: 'POST',
              timeoutMs: remainingBudgetMs(),
              parse: parsePsbWorkspaceAccessStartResult,
            },
          );
          const state = result.state ?? result.access?.state ?? null;
          if (state !== null) lastState = state;
          return { kind: 'state', state };
        } catch (error) {
          const failure = error instanceof PsbClientError ? error.failure : null;
          if (
            error instanceof PsbClientError &&
            error.status === 409 &&
            (failure?.code === 'UNITY_VERSION_UNSET' ||
              (failure?.code === 'CONFLICT' &&
                /^还没有配置 Unity 编辑器版本：请到「远程工作区 › 通用配置」填写版本(?:（如 [0-9]+\.[0-9]+\.[0-9]+[a-z][0-9]+）)?，会话才能启动。$/u.test(failure.message?.trim() ?? '')))
          ) {
            const descriptor = PSB_FAILURE_DESCRIPTORS.PSB_UNITY_VERSION_UNSET;
            return {
              kind: 'error',
              failure: { code: descriptor.psbCode, messageKey: descriptor.messageKey, message: null },
            };
          }
          return classify(error);
        }
      }

      /** 在预算内按节奏等待；返回 `false` = 预算已用尽。 */
      async function sleepWithinBudget(): Promise<boolean> {
        if (Date.now() >= deadline) return false;
        if (pollIntervalMs > 0) {
          await waitForAccessPoll(Math.min(pollIntervalMs, remainingBudgetMs()));
        }
        return Date.now() < deadline;
      }

      /** 轮询到 running；终态 / 超时给可行动失败（不会在终态上继续空转到预算用尽）。 */
      async function pollToRunning(
        startedByThisCall: boolean,
      ): Promise<PsbWorkspaceAccessEnsureOutcome> {
        for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
          if (attempt > 0) {
            if (!(await sleepWithinBudget())) break;
          } else if (Date.now() >= deadline) {
            break;
          }
          const step = await readState();
          const settled = settle(step);
          if (settled) return settled;
          if (step.kind !== 'state') continue;
          if (step.state === 'running') {
            return { ok: true, state: 'running', startedByThisCall };
          }
          if (step.state === 'starting' || step.state === 'stopping' || step.state === null) {
            continue;
          }
          // none / stopped / failed：start 没有生效（访问被回收 / 启动失败），继续等不会变好。
          deps.logger.info('psb workspace access left the running path while polling', {
            workspaceId,
            state: step.state,
          });
          return { ok: false, reason: 'failed', failure: accessStateFailure(step.state) };
        }
        deps.logger.info('psb workspace access did not reach running within the poll budget', {
          workspaceId,
          attempts: pollAttempts,
          lastState,
        });
        return { ok: false, reason: 'timeout', failure: accessStateFailure(lastState) };
      }

      /**
       * 等 `stopping` 落定：running → 直接可用；落定到终态 → `null`（由调用方 POST start）；
       * 预算内没落定 → 可行动「正在结束」失败（不笼统报失败，也不重复 POST）。
       */
      async function waitUntilSettled(): Promise<PsbWorkspaceAccessEnsureOutcome | null> {
        for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
          if (!(await sleepWithinBudget())) break;
          const step = await readState();
          const settled = settle(step);
          if (settled) return settled;
          if (step.kind !== 'state') continue;
          if (step.state === 'stopping' || step.state === null) continue;
          if (step.state === 'running') {
            return { ok: true, state: 'running', startedByThisCall: false };
          }
          return null;
        }
        deps.logger.info('psb workspace access was still stopping when the poll budget ran out', {
          workspaceId,
          lastState,
        });
        return { ok: false, reason: 'timeout', failure: accessStateFailure(lastState ?? 'stopping') };
      }

      // ── 1) 先读 access（Cindy 口径：只有终态才 POST start）──
      const initial = await readState();
      const initialSettled = settle(initial);
      if (initialSettled) return initialSettled;
      if (initial.kind === 'state') {
        if (initial.state === 'running') {
          return { ok: true, state: 'running', startedByThisCall: false };
        }
        if (initial.state === 'starting') return pollToRunning(false);
        if (initial.state === 'stopping') {
          const waited = await waitUntilSettled();
          if (waited) return waited;
        }
      }

      // ── 2) 终态 / 未知状态词：幂等 start，再轮询到 running ──
      const started = await startAccess();
      const startedSettled = settle(started);
      if (startedSettled) return startedSettled;
      const startedState = started.kind === 'state' ? started.state : null;
      if (startedState === 'running') {
        return { ok: true, state: 'running', startedByThisCall: true };
      }
      if (startedState === 'stopping') {
        // start 撞上另一条正在停止的访问（PSB 幂等 ensure 只调用一次，不在这里重试 start）。
        const waited = await waitUntilSettled();
        if (waited) return waited;
      }
      return pollToRunning(true);
    },
    async getSession(sessionId, onMekaWorkspaceList) {
      const session = await call('get-session', PSB_CINDY_ROUTES.session(sessionId), {
        parse: parseSessionRow,
      });
      const workspace = await requireWorkspaceById(session.workspaceId, 'get-session', onMekaWorkspaceList);
      return { session, workspace };
    },
    async getSessionTarget(sessionId) {
      const session = await call('get-session-target', PSB_CINDY_ROUTES.session(sessionId), {
        parse: data => {
          const parsed = parseSessionRow(data);
          return parsed?.id === sessionId ? parsed : null;
        },
      });
      const workspace = readPsbSessionProjectId(session) ? null : await requireWorkspaceById(session.workspaceId, 'get-session-target');
      return { session, workspace };
    },
    async stopSession(sessionId) {
      await call('stop-session', PSB_CINDY_ROUTES.session(sessionId), {
        method: 'DELETE',
        allowEmptyResult: true,
        parse: (data) => (data ?? {}),
      });
    },
    async getStreamStatus(sessionId) {
      return call('stream-status', PSB_CINDY_ROUTES.streamStatus(sessionId), {
        parse: (data) => parsePsbSessionStreamStatus(data),
      });
    },
  };
}

/** 交给渲染层的失败形状（IPC 错误里只出现在 `message` 与 payload，不抛异常对象本身）。 */
export function toPsbRemoteFailure(error: unknown): PsbRemoteFailure {
  if (error instanceof PsbClientError) return { ...error.failure, ...(error.details === undefined ? {} : { details: error.details }) };
  return {
    code: PSB_LOCAL_DIAGNOSTIC_CODES.unknown,
    messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
    message: error instanceof Error ? error.message : String(error),
  };
}

/* ============================== 工作区网页地址 ============================== */

/**
 * 「在网页打开」要用的工作区网页地址；**列表口优先**，单行口只作兜底。
 *
 * ## 为什么不能先读单行（2026-11-26 真机事故）
 *
 * PSB 的 Cindy 命名空间**只承诺列表路由**（PSB 仓 `协作需求.md` §4；他们文档也写明没有
 * 「读单个工作区」路由）。Cindy JWT 白名单里同样没有放行单行 GET，于是 `GET /workspaces/:id`
 * 恒返回 **403**（PSB 侧 `app.ts` 的 Cindy 白名单 → `这个 Cindy 身份不能访问该接口`）。
 * 旧实现把 404/405 当「单行路由不存在」兜底到列表、却把 403 当真实失败抛出，结果用户点
 * 「在网页打开」只看到一句误导的「找不到/操作失败」——**而列表里明明带着完整 `webUrl`**。
 *
 * 所以顺序固定为：**列表快照 → 单行兜底（旧服务端也许实现过）→ `null`**。
 *
 * ## 失败口径（不静默、也不误报）
 *
 * - 列表**鉴权 / 组织 / 网络**失败 → 原样抛：用户要看到真实原因（未登录、非企业组织、连不上），
 *   不能换成「找不到工作区」；
 * - 列表里没有这个工作区 → 再试单行；单行 **403 / 404 / 405** 都表示「单行路由不可用或工作区
 *   不可见」→ 返回 `null`，由调用方给「找不到工作区」的可行动错误；
 * - 其它失败（协议错等）→ 原样抛，交给上层当契约违约处理。
 */
export async function readWorkspaceWebUrl(
  api: PsbApi,
  workspaceId: string,
): Promise<string | null> {
  // ── 1) 列表口优先：这是 Cindy 命名空间**唯一承诺**的工作区读口 ──
  try {
    const workspaces = await api.listWorkspaces();
    const found = workspaces.find((entry) => entry.id === workspaceId);
    if (found) return found.webUrl ?? null;
  } catch (error) {
    if (isUserActionablePsbFailure(error)) throw error;
    // 列表读不了（协议错等）：单行口也许还能答，别在这里把整件事判死。
  }

  // ── 2) 单行 GET 兜底；403 与 404/405 同义（Cindy 白名单不放行这条路由） ──
  try {
    const workspace = await api.getWorkspace(workspaceId);
    return workspace.webUrl ?? null;
  } catch (error) {
    if (isSingleWorkspaceRouteUnavailable(error)) return null;
    throw error;
  }
}

/** 鉴权 / 组织 / 网络失败：这些必须让用户看到真实原因，不能兜底成「找不到工作区」。 */
function isUserActionablePsbFailure(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  switch (error.failure.code) {
    case PSB_ERROR_CODES.authRequired:
    case PSB_ERROR_CODES.authInvalid:
    case PSB_ERROR_CODES.authExpired:
    case PSB_ERROR_CODES.identityNotLinked:
    case PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.psbCode:
      return true;
    default:
      return false;
  }
}

/**
 * 单行工作区路由「不可用」的形态：403 = Cindy 白名单不放行（真机事实）、404/405 = 路由不存在
 * 或工作区不可见。三种都按「这条读口没有答案」处理，不当作需要展示给用户的失败。
 */
function isSingleWorkspaceRouteUnavailable(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  if (error.status === 403 || error.status === 404 || error.status === 405) return true;
  return (
    error.failure.code === PSB_ERROR_CODES.notFound ||
    error.failure.code === PSB_ERROR_CODES.forbidden
  );
}

/** 隧道/串流 WS 地址（供 main 侧隧道与串流观看端使用，避免两处各拼一次）。 */
export function psbAgentTunnelPath(sessionId: string): string {
  return PSB_CINDY_WS.agentTunnel(sessionId);
}

export function psbStreamPath(sessionId: string): string {
  return PSB_CINDY_WS.stream(sessionId);
}
