import { createHash, randomUUID } from 'node:crypto';
import { buildMekaVcsFileCommandTargetKey, type MekaRemoteTaskDispatchInput } from '../../shared/meka-remote-tasks.js';
import { isPsbProjectErrorCode, readPsbSessionProjectId, readUnverifiedPsbProjectRepos } from '../../shared/psb-remote-project.js';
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
  PsbWorkspaceIsolationMode,
  PsbWorkspaceNoteUpdateRequest,
  PsbWorkspaceNoteUpdateResult,
  PsbWorkspaceP4FileActionRequest,
  PsbWorkspaceP4FileActionResult,
  PsbWorkspaceP4QueryRequest,
  PsbWorkspaceP4QueryResult,
  PsbWorkspaceSyncGitResult,
  PsbWorkspaceSyncPhase,
  PsbWorkspaceSyncRequest,
  PsbWorkspaceSyncResult,
  PsbWorkspaceUnityPlaymodeRequest,
  PsbWorkspaceUnityPlaymodeResult,
  PsbWorkspaceUnityPlaymodeView,
  PsbWorkspaceVcsFileOutcome,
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
  PSB_TEXT_LIMITS,
  isPsbWorkspaceAccessState,
  isPsbWorkspaceIsolationMode,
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
  sanitizePsbSessionModelMetadata,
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

const DEFAULT_HTTP_TIMEOUT_MS = 20_000;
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
const PSB_WORKSPACE_SERVER_STATUS_TIMEOUT_MS = 30_000;
const MEKA_WORKSPACE_SERVER_LOGS_TIMEOUT_MS = 12_000;
const MEKA_WORKSPACE_SERVER_LOGS_DEFAULT_RATE_LIMIT_MS = 30_000;
const PSB_WORKSPACE_SERVER_ACTION_TIMEOUT_MS = 30_000;
const PSB_WORKSPACE_SERVER_OPERATION_TIMEOUT_MS = 20_000;
const MEKA_VCS_REPOSITORY_SYNC_OBSERVE_MS = 320_000;
const MEKA_VCS_REPOSITORY_SYNC_FAST_POLL_MS = 500;
const MEKA_VCS_REPOSITORY_SYNC_SLOW_POLL_MS = 1_000;
const MEKA_VCS_REPOSITORY_SYNC_FAST_WINDOW_MS = 5_000;
const MEKA_VCS_REPOSITORY_SYNC_OP_TIMEOUT_MS = 5_000;
const MEKA_VCS_RESCAN_OBSERVE_MS = 200_000;
const MEKA_VCS_RESCAN_POLL_MS = 500;
const MEKA_VCS_RESCAN_OP_TIMEOUT_MS = 5_000;
const MEKA_VCS_FILE_DIFF_OBSERVE_MS = 65_000;
const MEKA_VCS_FILE_DIFF_POLL_MS = 250;
const MEKA_VCS_FILE_DIFF_SLOW_POLL_MS = 1_000;
const MEKA_VCS_FILE_DIFF_FAST_POLL_WINDOW_MS = 5_000;
const MEKA_VCS_FILE_DIFF_OP_TIMEOUT_MS = 5_000;
const MEKA_VCS_FILE_DELETE_OBSERVE_MS = 140_000;
const MEKA_VCS_FILE_DELETE_POLL_MS = 500;
const MEKA_VCS_FILE_DELETE_OP_TIMEOUT_MS = 5_000;
const MEKA_WORKSPACE_P4_QUERY_TIMEOUT_MS = 30_000;
const PSB_WORKSPACE_SYNC_DEFAULT_WAIT_BUDGET_MS = 45_000;
const PSB_WORKSPACE_SYNC_MAX_WAIT_BUDGET_MS = 540_000;
const PSB_WORKSPACE_SYNC_FAST_POLL_MS = 250;
const PSB_WORKSPACE_SYNC_SLOW_POLL_MS = 1_000;
const PSB_WORKSPACE_SYNC_FAST_WINDOW_MS = 5_000;
const PSB_WORKSPACE_SYNC_OP_TIMEOUT_MS = 5_000;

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

export const PSB_HTTP_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const PSB_WORKSPACE_SERVER_START_GUARD = Symbol('psb-workspace-server-start-guard');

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
  fetch(input: string, init: RequestInit): Promise<Response>;
  getAuthState(): AuthState;
  tokens: PsbConnectionTokenPort;
  logger: Logger;
  timeoutMs?: number;
  accessPoll?: { attempts?: number; intervalMs?: number; totalMs?: number };
}

export class PsbClientError extends Error {
  constructor(
    readonly failure: PsbRemoteFailure,
    readonly status: number | null,
    readonly detailsCode: string | null = null,
    readonly retryAfterMs?: number,
    details?: unknown,
    readonly rejectedUnknownKeys?: readonly string[],
  ) {
    super(failure.message ?? '');
    this.name = 'PsbClientError';
    this.details = safeFailureDetails(details);
  }
  readonly details?: Record<string, unknown>;
}

function readRejectedUnknownKeys(details: unknown): readonly string[] | undefined {
  if (!isRecord(details) || !Array.isArray(details['unknownKeys'])) return undefined;
  const keys = details['unknownKeys'].filter((entry): entry is string => typeof entry === 'string');
  return keys.length > 0 ? keys : undefined;
}

function isModelMetaUnknownKeysError(error: unknown): boolean {
  if (!(error instanceof PsbClientError) || error.status !== 400) return false;
  if (error.rejectedUnknownKeys && error.rejectedUnknownKeys.length > 0) {
    return error.rejectedUnknownKeys.every((key) => key === 'providerId' || key === 'model');
  }
  const message = error.failure.message ?? '';
  if (!message.includes('不认识的字段')) return false;
  const head = message.split('。')[0] ?? message;
  return (
    /\b(?:providerId|model)\b/.test(head) &&
    !/\b(?:agentKind|title|clientRequestId|purpose)\b/.test(head)
  );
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

export function psbMessageKeyForErrorCode(code: string): string {
  return psbFailureMessageKeyForPsbCode(code) ?? PSB_FAILURE_UNKNOWN_MESSAGE_KEY;
}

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

function readFailureDetailsCode(details: unknown): string | null {
  return isRecord(details) && typeof details['code'] === 'string' ? details['code'] : null;
}

function readDetailsMessageZh(details: unknown): string | null {
  if (!isRecord(details)) return null;
  const messageZh = details['messageZh'];
  if (typeof messageZh === 'string' && messageZh.trim()) return messageZh.trim();
  const message = details['message'];
  if (typeof message === 'string' && message.trim()) return message.trim();
  return null;
}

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
  mapNoRunningSession?: boolean;
}): PsbRemoteFailure {
  if (input.status === 409 && input.mapNoRunningSession === true) {
    const noRunning = readNoRunningSessionFailure(input);
    if (noRunning) return noRunning;
  }
  const code = resolvePsbFailureCode(input) ?? input.code;
  const occupiedName = readOccupiedByName(input.details);
  const messageKey = psbMessageKeyForErrorCode(code);
  const vcs = readWorkspaceVcsNotice(input.details);
  return {
    code,
    messageKey,
    message:
      messageKey === PSB_FAILURE_DESCRIPTORS.PSB_WORKSPACE_OCCUPIED_BY_OTHER.messageKey
        ? (occupiedName ?? '')
        : vcs
          ? input.message.trim() || vcs.messageZh
          : input.message,
    ...(vcs ? { vcs } : {}),
  };
}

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

const REMOTE_ACTION_METHODS: readonly string[] = ['GET', 'POST', 'DELETE'];

export function isAllowedPsbRemoteActionPath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2_048) return false;
  if (!path.startsWith(`${PSB_CINDY_API_PREFIX}/`)) return false;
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

function parseWorkspaceOperation(data: unknown): PsbWorkspaceOperationOutcome | null {
  if (typeof data !== 'object' || data === null) return null;
  const row = data as Record<string, unknown>;
  const workspace = parsePsbRemoteWorkspace(row['workspace'] ?? row);
  if (!workspace) return null;
  return { workspace, vcs: readAdvisoryWorkspaceVcs(row) };
}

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
  readonly code?: unknown;
  readonly message?: unknown;
  readonly details?: unknown;
}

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
  mekaWorkspaceP4Query(
    workspaceId: string,
    body: PsbWorkspaceP4QueryRequest,
    signal?: AbortSignal,
  ): Promise<PsbWorkspaceP4QueryResult>;
  mekaWorkspaceSync(
    workspaceId: string,
    body: PsbWorkspaceSyncRequest,
    signal?: AbortSignal,
    options?: { readonly waitBudgetMs?: number },
  ): Promise<PsbWorkspaceSyncResult>;
  mekaWorkspaceP4FileAction(
    workspaceId: string,
    body: PsbWorkspaceP4FileActionRequest,
    signal?: AbortSignal,
  ): Promise<PsbWorkspaceP4FileActionResult>;
  mekaWorkspaceAgentFileDiff(
    workspaceId: string,
    input: { readonly repositoryId: string; readonly path: string },
    signal?: AbortSignal,
  ): Promise<MekaVcsResult>;
  workspaceServerStatus(workspaceId: string): Promise<PsbWorkspaceServerStatusResult>;
  mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest, signal?: AbortSignal): Promise<MekaWorkspaceServerLogsResult>;
  workspaceServerAction(input: PsbWorkspaceServerActionInput): Promise<PsbWorkspaceServerActionResult>;
  workspaceServerOperation(input: {
    workspaceId: string;
    operationId: string;
  }): Promise<PsbWorkspaceServerOperationViewResult>;
  occupyWorkspace(workspaceId: string, note?: string): Promise<PsbWorkspaceOperationOutcome>;
  releaseWorkspace(workspaceId: string): Promise<PsbWorkspaceOperationOutcome>;
  updateWorkspaceNote(input: PsbWorkspaceNoteUpdateRequest): Promise<PsbWorkspaceNoteUpdateResult>;
  unityPlaymode(input: PsbWorkspaceUnityPlaymodeRequest): Promise<PsbWorkspaceUnityPlaymodeResult>;
  readMekaWorkspaceRelease: MekaWorkspaceReleaseBridge['readMekaWorkspaceRelease'];
  releaseMekaWorkspaceWithTeardown: MekaWorkspaceReleaseBridge['releaseMekaWorkspaceWithTeardown'];
  runRemoteAction(input: {
    method: 'GET' | 'POST' | 'DELETE';
    path: string;
    body?: Readonly<Record<string, unknown>>;
  }): Promise<unknown>;
  listSessions(workspaceId: string): Promise<PsbRemoteSession[]>;
  createSession(input: PsbCreateSessionRequest): Promise<{
    session: PsbRemoteSession;
    workspace: PsbRemoteWorkspace;
  }>;
  getSession(sessionId: string, onMekaWorkspaceList?: (rows: readonly PsbRemoteWorkspace[]) => void): Promise<{
    session: PsbRemoteSession;
    workspace: PsbRemoteWorkspace;
  }>;
  getSessionTarget(sessionId: string): Promise<{ session: PsbRemoteSession; workspace: PsbRemoteWorkspace | null }>;
  subscribeWorkspaceStream(workspaceId: string): Promise<PsbWorkspaceStreamSubscription>;
  startWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessStartResult>;
  readWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessState | null>;
  readMekaWorkspaceViewerCount(workspaceId: string): Promise<number | null>;
  ensureWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessEnsureOutcome>;
  stopSession(sessionId: string): Promise<void>;
  getStreamStatus(sessionId: string): Promise<PsbSessionStreamStatus>;
}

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
      readonly startedByThisCall: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: PsbWorkspaceAccessEnsureReason;
      readonly failure: PsbRemoteFailure | null;
    };

export interface PsbWorkspaceOperationOutcome {
  readonly workspace: PsbRemoteWorkspace;
  readonly vcs: WorkspaceVcsNotice | null;
}

export const PSB_ACCESS_POLL_DEFAULT = {
  attempts: 180,
  intervalMs: 500,
  totalMs: 90_000,
} as const;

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

function accessStateFailure(state: PsbWorkspaceAccessState | null): PsbRemoteFailure {
  return {
    code: psbNoRunningSessionIpcCode(state),
    messageKey: psbNoRunningSessionMessageKey(state),
    message: null,
    streamAccessState: state,
  };
}

function waitForAccessPoll(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return waitForAccessPoll(ms);
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function readOptionalSafeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readOptionalNonEmptyId(value: unknown, maxLength = 128): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
    ? value.trim()
    : null;
}

function readSyncPhase(value: unknown): PsbWorkspaceSyncPhase | null {
  return value === 'p4' || value === 'git' || value === 'baseline' ? value : null;
}

function readSyncGitResults(value: unknown): readonly PsbWorkspaceSyncGitResult[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: PsbWorkspaceSyncGitResult[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (typeof entry.repositoryPath !== 'string') continue;
    if (entry.mode !== 'fetch' && entry.mode !== 'sync') continue;
    if (typeof entry.fastForwarded !== 'boolean') continue;
    parsed.push({
      repositoryPath: entry.repositoryPath,
      mode: entry.mode,
      ...(entry.headBefore === null || typeof entry.headBefore === 'string'
        ? { headBefore: entry.headBefore }
        : {}),
      ...(entry.headAfter === null || typeof entry.headAfter === 'string'
        ? { headAfter: entry.headAfter }
        : {}),
      ...(entry.remoteHead === null || typeof entry.remoteHead === 'string'
        ? { remoteHead: entry.remoteHead }
        : {}),
      fastForwarded: entry.fastForwarded,
      ...(entry.skippedReasonZh === null || typeof entry.skippedReasonZh === 'string'
        ? { skippedReasonZh: entry.skippedReasonZh }
        : {}),
    });
  }
  return parsed;
}

function readSyncGitRevisions(value: unknown): Readonly<Record<string, string>> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 64) break;
    if (!key || key.length > 512) continue;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof raw !== 'string') continue;
    result[key] = raw;
    count += 1;
  }
  return result;
}

interface ParsedSyncOperationView {
  readonly operationId: string;
  readonly state: string;
  readonly progress: {
    readonly phase: PsbWorkspaceSyncPhase | null;
    readonly syncedFileCount: number | null;
    readonly totalFiles: number | null;
    readonly syncedBytes: number | null;
    readonly totalBytes: number | null;
    readonly messageZh: string | null;
  } | null;
  readonly result: Record<string, unknown> | null;
  readonly errorCode: string | null;
  readonly errorZh: string | null;
}

function readWorkspaceSyncOperationView(data: unknown): ParsedSyncOperationView | null {
  if (!isRecord(data)) return null;
  const row = isRecord(data['operation']) ? data['operation'] : data;
  const operationId = readOptionalNonEmptyId(row['operationId']);
  if (!operationId || typeof row['state'] !== 'string') return null;
  const rawProgress = isRecord(row['progress']) ? row['progress'] : null;
  const progress = rawProgress
    ? {
        phase: readSyncPhase(rawProgress['phase']),
        syncedFileCount: readOptionalSafeNumber(rawProgress['syncedFiles'] ?? rawProgress['syncedFileCount']),
        totalFiles: readOptionalSafeNumber(rawProgress['totalFiles']),
        syncedBytes: readOptionalSafeNumber(rawProgress['syncedBytes']),
        totalBytes: readOptionalSafeNumber(rawProgress['totalBytes']),
        messageZh:
          typeof rawProgress['messageZh'] === 'string' && rawProgress['messageZh'].trim()
            ? rawProgress['messageZh'].trim()
            : typeof rawProgress['step'] === 'string' && rawProgress['step'].trim()
              ? rawProgress['step'].trim()
              : null,
      }
    : null;
  return {
    operationId,
    state: row['state'],
    progress,
    result: isRecord(row['result']) ? row['result'] : null,
    errorCode: typeof row['errorCode'] === 'string' && row['errorCode'].trim()
      ? row['errorCode'].trim()
      : null,
    errorZh: typeof row['errorZh'] === 'string' && row['errorZh'].trim()
      ? row['errorZh'].trim()
      : null,
  };
}

function readVcsFileOutcomes(value: unknown): PsbWorkspaceVcsFileOutcome[] | null {
  if (!Array.isArray(value)) return null;
  const outcomes: PsbWorkspaceVcsFileOutcome[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.path !== 'string' || typeof item.ok !== 'boolean') {
      return null;
    }
    const code = item.code === undefined
      ? undefined
      : item.code === 'STALE' || item.code === 'FAILED'
        ? item.code
        : null;
    if (code === null) return null;
    outcomes.push({
      path: item.path,
      ok: item.ok,
      ...(code === undefined ? {} : { code }),
      ...(item.errorZh === null || typeof item.errorZh === 'string' ? { errorZh: item.errorZh } : {}),
    });
  }
  return outcomes;
}

function readP4QueryRecords(value: unknown): readonly Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is Record<string, unknown> => isRecord(entry));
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
  const mekaVcsFileDiffReads = new Map<string, Promise<MekaVcsResult>>();
  const mekaVcsFileDiffControllers = new Map<
    string,
    { readonly key: string; readonly controller: AbortController }
  >();
  const workspaceServerEvidence = new Set<string>();
  const mekaWorkspaceLogReads = new Map<string, Promise<MekaWorkspaceServerLogsResult>>();
  const mekaWorkspaceLogRetryAt = new Map<string, number>();
  const mekaVcsFileDiffEvidence = new Set<string>();
  const mekaVcsCatalogues = new Map<string, {
    verifiedGitRevert: boolean; filesSupported: boolean; expiresAt: number;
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

  function isPsbOperationUnsupported(error: unknown): boolean {
    return isPsbRouteUnsupported(error) ||
      (error instanceof PsbClientError &&
        (error.failure.code === 'UNSUPPORTED' || error.detailsCode === 'UNSUPPORTED'));
  }

  function formatPsbUnsupportedMessage(error: unknown, upgradeGuidance: string): string {
    if (error instanceof PsbClientError) {
      const serverMessage = error.failure.message?.trim() ?? '';
      const isMissingRoute = error.status === 404 || error.status === 405 ||
        error.failure.code === 'ROUTE_NOT_FOUND' || error.failure.code === 'NOT_IMPLEMENTED';
      if (!isMissingRoute && serverMessage) return serverMessage;
    }
    return upgradeGuidance;
  }

  function createIdentityCanSend(): (() => boolean) | null {
    const identity = resolvePsbConnectionIdentity(deps.getAuthState());
    if (identity.kind !== 'ready') return null;
    return () => {
      const current = resolvePsbConnectionIdentity(deps.getAuthState());
      return current.kind === 'ready' &&
        current.identity.orgSlug === identity.identity.orgSlug &&
        current.identity.membershipId === identity.identity.membershipId;
    };
  }

  async function mekaWorkspaceP4Query(
    workspaceId: string,
    body: PsbWorkspaceP4QueryRequest,
    signal?: AbortSignal,
  ): Promise<PsbWorkspaceP4QueryResult> {
    signal?.throwIfAborted();
    const id = workspaceId.trim();
    if (!id) {
      return { ok: false, code: 'INVALID_PARAMS', message: 'workspaceId 不能为空。' };
    }
    const canSend = createIdentityCanSend();
    if (!canSend) {
      return { ok: false, code: PSB_ERROR_CODES.authRequired, message: '请先登录并连接 PSB 账号后再执行远程 P4 查询。' };
    }
    try {
      return await call<PsbWorkspaceP4QueryResult>(
        'meka-workspace-p4-query',
        PSB_CINDY_ROUTES.workspaceVcsP4Query(id),
        {
          method: 'POST',
          body,
          signal,
          timeoutMs: MEKA_WORKSPACE_P4_QUERY_TIMEOUT_MS,
          canSend,
          parse: (data) => {
            if (!isRecord(data) || typeof data['stdout'] !== 'string') return null;
            if (body.action === 'info' || body.action === 'client') {
              const targetWorkspaceId = typeof data['workspaceId'] === 'string' ? data['workspaceId'] : null;
              const depotRoot = typeof data['depotRoot'] === 'string' ? data['depotRoot'] : null;
              if (!targetWorkspaceId || !depotRoot) return null;
              const isolationMode: PsbWorkspaceIsolationMode = isPsbWorkspaceIsolationMode(data['isolationMode'])
                ? data['isolationMode']
                : 'legacy';
              return {
                ok: true,
                action: body.action,
                p4Port: typeof data['p4Port'] === 'string' ? data['p4Port'] : null,
                workspaceId: targetWorkspaceId,
                workspaceTitle: typeof data['workspaceTitle'] === 'string' ? data['workspaceTitle'] : '',
                isolationMode,
                ephemeral: data['ephemeral'] === true,
                depotRoot,
                pathInWorkspace: typeof data['pathInWorkspace'] === 'string' ? data['pathInWorkspace'] : '.',
                effectiveP4Revision: typeof data['effectiveP4Revision'] === 'string'
                  ? data['effectiveP4Revision']
                  : null,
                lastSyncedAt: readOptionalSafeNumber(data['lastSyncedAt']),
                stdout: data['stdout'],
              };
            }
            const describePayload = body.action === 'describe' && isRecord(data['describe'])
              ? data['describe']
              : null;
            const desc = describePayload ?? data;
            const changes = readP4QueryRecords(data['changes']);
            const affectedFiles = readP4QueryRecords(desc['affectedFiles']);
            return {
              ok: true,
              action: body.action,
              stdout: data['stdout'],
              ...(typeof data['depotRoot'] === 'string' ? { depotRoot: data['depotRoot'] } : {}),
              ...(typeof data['pathInWorkspace'] === 'string' ? { pathInWorkspace: data['pathInWorkspace'] } : {}),
              ...(typeof data['truncated'] === 'boolean' ? { truncated: data['truncated'] } : {}),
              ...(typeof desc['changelist'] === 'number' && Number.isSafeInteger(desc['changelist'])
                ? { changelist: desc['changelist'] }
                : {}),
              ...(changes ? { changes } : {}),
              ...(affectedFiles ? { affectedFiles } : {}),
              ...(typeof desc['description'] === 'string' ? { description: desc['description'] } : {}),
              ...(typeof desc['user'] === 'string' ? { user: desc['user'] } : {}),
              ...(typeof desc['client'] === 'string' ? { client: desc['client'] } : {}),
              ...(typeof desc['status'] === 'string' ? { status: desc['status'] } : {}),
              ...(desc['time'] === null || typeof desc['time'] === 'number' ? { time: desc['time'] } : {}),
              ...(typeof desc['diffFiltered'] === 'boolean' ? { diffFiltered: desc['diffFiltered'] } : {}),
              ...(describePayload ? { describe: describePayload } : {}),
              data,
            };
          },
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (isPsbOperationUnsupported(error)) {
        const status = error instanceof PsbClientError ? error.status : null;
        return {
          ok: false,
          code: 'UNSUPPORTED',
          unsupported: true,
          status,
          message: formatPsbUnsupportedMessage(
            error,
            '当前 PSB 服务端不支持隔离工作区 P4 只读查询接口（POST /api/cindy/remote/workspaces/:id/vcs/p4-query），请升级 PSB 服务端后再试。请勿回退执行原生 p4 命令。',
          ),
        };
      }
      if (error instanceof PsbClientError) {
        return {
          ok: false,
          code: error.detailsCode ?? error.failure.code,
          status: error.status,
          message: error.failure.message?.trim() || `远程 P4 只读查询失败（${error.detailsCode ?? error.failure.code}）。`,
        };
      }
      return {
        ok: false,
        code: PSB_LOCAL_DIAGNOSTIC_CODES.unknown,
        message: error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '远程 P4 只读查询失败。',
      };
    }
  }

  async function mekaWorkspaceSync(
    workspaceId: string,
    body: PsbWorkspaceSyncRequest,
    signal?: AbortSignal,
    options?: { readonly waitBudgetMs?: number },
  ): Promise<PsbWorkspaceSyncResult> {
    signal?.throwIfAborted();
    const id = workspaceId.trim();
    if (!id) {
      return { ok: false, code: 'INVALID_PARAMS', message: 'workspaceId 不能为空。' };
    }
    const canSend = createIdentityCanSend();
    if (!canSend) {
      return { ok: false, code: PSB_ERROR_CODES.authRequired, message: '请先登录并连接 PSB 账号后再执行远程工作区同步。' };
    }
    const waitBudgetMs =
      typeof options?.waitBudgetMs === 'number' &&
      Number.isFinite(options.waitBudgetMs) &&
      options.waitBudgetMs > 0
        ? Math.min(options.waitBudgetMs, PSB_WORKSPACE_SYNC_MAX_WAIT_BUDGET_MS)
        : PSB_WORKSPACE_SYNC_DEFAULT_WAIT_BUDGET_MS;
    const requestBody = {
      ...(body.allowWhileDesktopOpen === undefined ? {} : { allowWhileDesktopOpen: body.allowWhileDesktopOpen }),
      ...(body.scope === undefined ? {} : { scope: body.scope }),
      ...(body.gitMode === undefined ? {} : { gitMode: body.gitMode }),
      ...(body.callerAgentSessionId === undefined ? {} : { callerAgentSessionId: body.callerAgentSessionId }),
    };

    type StartOutcome =
      | { readonly kind: 'started'; readonly operationId: string }
      | {
          readonly kind: 'rejected';
          readonly code: string;
          readonly status: number;
          readonly operationId?: string;
          readonly message: string;
        };

    let started: StartOutcome;
    try {
      started = await call<StartOutcome>(
        'meka-workspace-sync-start',
        PSB_CINDY_ROUTES.workspaceSync(id),
        {
          method: 'POST',
          body: requestBody,
          signal,
          canSend,
          mekaParseExpectedFailure: (status, envelope) => {
            if (status !== 409) return null;
            const fields = readFailureFields(envelope);
            const detailsCode = readFailureDetailsCode(fields.details);
            if (fields.code !== 'WORKSPACE_SYNCING' && detailsCode !== 'WORKSPACE_SYNCING') {
              return null;
            }
            const details = isRecord(fields.details) ? fields.details : null;
            const attachedId = readOptionalNonEmptyId(details?.['syncOperationId']) ??
              readOptionalNonEmptyId(details?.['operationId']);
            return {
              kind: 'rejected',
              code: 'WORKSPACE_SYNCING',
              status,
              ...(attachedId ? { operationId: attachedId } : {}),
              message: fields.message.trim() ||
                '工作区当前已有其他范围的同步正在执行，请等待完成后重试。',
            };
          },
          parse: (data) => {
            if (!isRecord(data)) return null;
            const operationId = readOptionalNonEmptyId(data['operationId']);
            if (!operationId) return null;
            return { kind: 'started', operationId };
          },
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (isPsbOperationUnsupported(error)) {
        const status = error instanceof PsbClientError ? error.status : null;
        return {
          ok: false,
          code: 'UNSUPPORTED',
          unsupported: true,
          status,
          message: formatPsbUnsupportedMessage(
            error,
            '当前 PSB 服务端不支持远程工作区同步接口（POST /api/cindy/remote/workspaces/:id/sync），请升级 PSB 服务端后再试。请勿回退执行原生 p4/git 同步命令。',
          ),
        };
      }
      if (error instanceof PsbClientError) {
        return {
          ok: false,
          code: error.detailsCode ?? error.failure.code,
          status: error.status,
          message: error.failure.message?.trim() || `启动远程工作区同步失败（${error.detailsCode ?? error.failure.code}）。`,
        };
      }
      return {
        ok: false,
        code: PSB_LOCAL_DIAGNOSTIC_CODES.unknown,
        message: error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '启动远程工作区同步失败。',
      };
    }

    if (started.kind === 'rejected') {
      return {
        ok: false,
        code: started.code,
        status: started.status,
        ...(started.operationId ? { operationId: started.operationId } : {}),
        message: started.message,
      };
    }

    const { operationId } = started;
    const startedAt = Date.now();
    const deadline = startedAt + waitBudgetMs;
    let seenOperation = false;
    let lastProgress: ParsedSyncOperationView['progress'] = null;

    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (!canSend()) {
        return {
          ok: false,
          code: PSB_ERROR_CODES.authRequired,
          operationId,
          message: 'PSB 登录身份已变更，已停止等待同步操作完成。',
        };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: ParsedSyncOperationView | null = null;
      try {
        view = await call<ParsedSyncOperationView | null>(
          'meka-workspace-sync-operation',
          PSB_CINDY_ROUTES.workspaceSyncOperation(id, operationId),
          {
            signal,
            timeoutMs: Math.min(PSB_WORKSPACE_SYNC_OP_TIMEOUT_MS, Math.max(1, remaining)),
            canSend,
            parse: readWorkspaceSyncOperationView,
          },
        );
        seenOperation = true;
      } catch (error) {
        signal?.throwIfAborted();
        if (!seenOperation && isPsbOperationUnsupported(error)) {
          const status = error instanceof PsbClientError ? error.status : null;
          return {
            ok: false,
            code: 'UNSUPPORTED',
            unsupported: true,
            operationId,
            status,
            message:
              '当前 PSB 服务端不支持同步进度查询接口（GET /api/cindy/remote/workspaces/:id/sync/operations/:operationId），请升级 PSB 服务端后再试。同步任务已在服务端启动，请勿回退执行原生 p4/git 同步命令。',
          };
        }
        if (seenOperation && error instanceof PsbClientError && error.status === 404) {
          return {
            ok: false,
            code: error.detailsCode ?? error.failure.code,
            operationId,
            status: 404,
            message: error.failure.message?.trim() || `同步操作 ${operationId} 已不存在或已过期。`,
          };
        }
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) {
          return {
            ok: false,
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            operationId,
            message: `PSB 返回了不匹配的同步操作 ID（期望 ${operationId}，实际 ${view.operationId}）。`,
          };
        }
        if (view.progress) lastProgress = view.progress;
        if (view.state === 'succeeded') {
          const result = view.result;
          const syncState = result?.['syncState'];
          const gitResults = readSyncGitResults(result?.['gitResults']);
          const warningZh =
            result?.['warningZh'] === null || typeof result?.['warningZh'] === 'string'
              ? result['warningZh']
              : undefined;
          const summaryZh = typeof result?.['summaryZh'] === 'string' ? result['summaryZh'] : '';
          if (syncState === 'synced' || syncState === 'partial') {
            const effectiveGitRevisions = readSyncGitRevisions(result?.['effectiveGitRevisions']);
            const skippedDirtyFiles = Array.isArray(result?.['skippedDirtyFiles'])
              ? result['skippedDirtyFiles'].filter((item): item is string => typeof item === 'string')
              : undefined;
            const syncedFileCount = readOptionalSafeNumber(result?.['syncedFileCount']);
            const syncedBytes = readOptionalSafeNumber(result?.['syncedBytes']);
            const effectiveP4Revision =
              result?.['effectiveP4Revision'] === null || typeof result?.['effectiveP4Revision'] === 'string'
                ? result['effectiveP4Revision']
                : undefined;
            return {
              ok: true,
              inProgress: false,
              operationId,
              syncState,
              ...(effectiveP4Revision !== undefined ? { effectiveP4Revision } : {}),
              ...(effectiveGitRevisions !== undefined ? { effectiveGitRevisions } : {}),
              ...(syncedFileCount !== null ? { syncedFileCount } : {}),
              ...(syncedBytes !== null ? { syncedBytes } : {}),
              ...(skippedDirtyFiles !== undefined ? { skippedDirtyFiles } : {}),
              ...(warningZh !== undefined ? { warningZh } : {}),
              summaryZh,
              ...(gitResults !== undefined ? { gitResults } : {}),
            };
          }
          if (syncState === 'failed' || syncState === 'cancelled') {
            return {
              ok: false,
              code: syncState === 'cancelled' ? 'CANCELLED' : 'SYNC_FAILED',
              operationId,
              syncState,
              message: summaryZh || warningZh || (syncState === 'cancelled' ? '同步已取消。' : '同步失败。'),
              ...(warningZh !== undefined ? { warningZh } : {}),
              ...(summaryZh ? { summaryZh } : {}),
              ...(gitResults !== undefined ? { gitResults } : {}),
            };
          }
          return {
            ok: false,
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            operationId,
            message: '同步操作已结束，但 PSB 返回的结果缺少有效的 syncState 字段。',
          };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          const gitResults = readSyncGitResults(view.result?.['gitResults']);
          return {
            ok: false,
            code: view.errorCode ?? (view.state === 'cancelled' ? 'CANCELLED' : 'SYNC_FAILED'),
            operationId,
            syncState: view.state,
            message: view.errorZh ?? (view.state === 'cancelled' ? '同步已取消。' : '同步失败。'),
            ...(gitResults !== undefined ? { gitResults } : {}),
          };
        }
      }
      const sleepBudget = deadline - Date.now();
      if (sleepBudget <= 0) break;
      const pollDelay = Date.now() - startedAt < PSB_WORKSPACE_SYNC_FAST_WINDOW_MS
        ? PSB_WORKSPACE_SYNC_FAST_POLL_MS
        : PSB_WORKSPACE_SYNC_SLOW_POLL_MS;
      await waitWithSignal(Math.min(pollDelay, sleepBudget), signal);
    }

    return {
      ok: true,
      inProgress: true,
      operationId,
      phase: lastProgress?.phase ?? null,
      syncedFileCount: lastProgress?.syncedFileCount ?? null,
      totalFiles: lastProgress?.totalFiles ?? null,
      syncedBytes: lastProgress?.syncedBytes ?? null,
      totalBytes: lastProgress?.totalBytes ?? null,
      messageZh:
        lastProgress?.messageZh ??
        `工作区同步仍在进行中（${operationId}），再次调用同一同步命令可继续附着等待完成。`,
    };
  }

  async function mekaWorkspaceP4FileAction(
    workspaceId: string,
    body: PsbWorkspaceP4FileActionRequest,
    signal?: AbortSignal,
  ): Promise<PsbWorkspaceP4FileActionResult> {
    signal?.throwIfAborted();
    const id = workspaceId.trim();
    const repositoryId = body.repositoryId.trim();
    if (!id || !repositoryId || body.confirm !== true || !Array.isArray(body.paths) || body.paths.length === 0) {
      return {
        ok: false,
        code: 'INVALID_PARAMS',
        action: body.action,
        repositoryId: body.repositoryId,
        message: '缺少有效的 workspaceId、repositoryId、paths 或 confirm: true。',
      };
    }
    const canSend = createIdentityCanSend();
    if (!canSend) {
      return {
        ok: false,
        code: PSB_ERROR_CODES.authRequired,
        action: body.action,
        repositoryId,
        message: '请先登录并连接 PSB 账号后再执行远程 P4 文件操作。',
      };
    }
    let operationId: string;
    try {
      operationId = await call<string>(
        'meka-workspace-p4-file-action-submit',
        PSB_CINDY_ROUTES.workspaceVcsFiles(id),
        {
          method: 'POST',
          body: {
            repositoryId,
            action: body.action,
            paths: body.paths,
            confirm: true,
          },
          signal,
          canSend,
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt &&
              receipt.workspaceId === id &&
              receipt.repositoryId === repositoryId &&
              receipt.action === body.action &&
              typeof receipt.operationId === 'string' &&
              receipt.operationId.trim() !== '' &&
              receipt.operationId.length <= 64
              ? receipt.operationId
              : null;
          },
        },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (isPsbOperationUnsupported(error)) {
        const status = error instanceof PsbClientError ? error.status : null;
        return {
          ok: false,
          code: 'UNSUPPORTED',
          unsupported: true,
          status,
          action: body.action,
          repositoryId,
          message: formatPsbUnsupportedMessage(
            error,
            '当前 PSB 服务端或节点不支持隔离工作区 P4 文件还原/删除，请升级后再试。请勿回退执行原生 p4 命令。',
          ),
        };
      }
      if (error instanceof PsbClientError) {
        return {
          ok: false,
          code: error.detailsCode ?? error.failure.code,
          status: error.status,
          action: body.action,
          repositoryId,
          message: error.failure.message?.trim() ||
            `提交远程 P4 ${body.action} 操作失败（${error.detailsCode ?? error.failure.code}）。`,
        };
      }
      return {
        ok: false,
        code: PSB_LOCAL_DIAGNOSTIC_CODES.unknown,
        action: body.action,
        repositoryId,
        message: error instanceof Error && error.message.trim()
          ? error.message.trim()
          : `提交远程 P4 ${body.action} 操作失败。`,
      };
    }

    const startedAt = Date.now();
    const deadline = startedAt + MEKA_VCS_FILE_DELETE_OBSERVE_MS;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (!canSend()) {
        return {
          ok: false,
          code: PSB_ERROR_CODES.authRequired,
          operationId,
          action: body.action,
          repositoryId,
          message: 'PSB 登录身份已变更，已停止等待远程 P4 文件操作完成。',
        };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: PsbWorkspaceServerOperation | null = null;
      try {
        view = await call<PsbWorkspaceServerOperation | null>(
          'meka-workspace-p4-file-action-operation',
          PSB_CINDY_ROUTES.workspaceVcsOperation(id, operationId),
          {
            signal,
            timeoutMs: Math.min(MEKA_VCS_FILE_DELETE_OP_TIMEOUT_MS, Math.max(1, remaining)),
            canSend,
            parse: (data) => readWorkspaceOperationPayload(data),
          },
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (isPsbOldRouteForbidden(error) || isPsbOperationUnsupported(error)) {
          const status = error instanceof PsbClientError ? error.status : null;
          return {
            ok: false,
            code: error instanceof PsbClientError ? (error.detailsCode ?? error.failure.code) : 'UNSUPPORTED',
            status,
            operationId,
            action: body.action,
            repositoryId,
            message: error instanceof PsbClientError && error.failure.message?.trim()
              ? error.failure.message.trim()
              : '查询远程 P4 文件操作状态失败。',
          };
        }
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) {
          return {
            ok: false,
            code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
            operationId,
            action: body.action,
            repositoryId,
            message: `PSB 返回了不匹配的操作 ID（期望 ${operationId}，实际 ${view.operationId}）。`,
          };
        }
        if (view.state === 'succeeded') {
          const result = mekaVcsRecord(view.result);
          if (!result || result.action !== body.action || result.repositoryId !== repositoryId) {
            return {
              ok: false,
              code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
              operationId,
              action: body.action,
              repositoryId,
              message: '远程 P4 文件操作返回的结果与请求不匹配。',
            };
          }
          const outcomes = readVcsFileOutcomes(result.outcomes);
          if (!outcomes) {
            return {
              ok: false,
              code: PSB_LOCAL_DIAGNOSTIC_CODES.protocol,
              operationId,
              action: body.action,
              repositoryId,
              message: '远程 P4 文件操作结果缺少有效的 outcomes 列表。',
            };
          }
          const resultZh = typeof result.resultZh === 'string' ? result.resultZh : '';
          const stale = typeof result.stale === 'boolean' ? result.stale : undefined;
          const errorZh = result.errorZh === null || typeof result.errorZh === 'string'
            ? result.errorZh
            : undefined;
          const allOk = outcomes.length > 0 && outcomes.every((item) => item.ok) && stale !== true && !errorZh;
          if (allOk) {
            return {
              ok: true,
              operationId,
              action: body.action,
              repositoryId,
              outcomes,
              resultZh,
              ...(stale !== undefined ? { stale } : {}),
              ...(errorZh !== undefined ? { errorZh } : {}),
            };
          }
          const hasStale = stale === true || outcomes.some((item) => item.code === 'STALE');
          const firstFailure = outcomes.find((item) => !item.ok)?.errorZh;
          return {
            ok: false,
            code: hasStale ? 'STALE' : 'PARTIAL_FAILURE',
            operationId,
            action: body.action,
            repositoryId,
            outcomes,
            resultZh,
            ...(stale !== undefined ? { stale } : {}),
            ...(errorZh !== undefined ? { errorZh } : {}),
            message: errorZh || firstFailure || resultZh || `远程 P4 ${body.action} 操作部分或全部失败。`,
          };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          return {
            ok: false,
            code: view.errorCode ?? (view.state === 'cancelled' ? 'CANCELLED' : 'FAILED'),
            operationId,
            action: body.action,
            repositoryId,
            message: view.errorZh ?? (view.state === 'cancelled' ? '远程 P4 文件操作已取消。' : '远程 P4 文件操作失败。'),
          };
        }
      }
      const sleepBudget = deadline - Date.now();
      if (sleepBudget <= 0) break;
      await waitWithSignal(Math.min(MEKA_VCS_FILE_DELETE_POLL_MS, sleepBudget), signal);
    }
    return {
      ok: false,
      code: 'TIMEOUT',
      operationId,
      action: body.action,
      repositoryId,
      message: '等待远程 P4 文件操作完成超时，请稍后重试或检查工作区状态。',
    };
  }

  async function mekaWorkspaceAgentFileDiff(
    workspaceId: string,
    input: { readonly repositoryId: string; readonly path: string },
    signal?: AbortSignal,
  ): Promise<MekaVcsResult> {
    signal?.throwIfAborted();
    const id = workspaceId.trim();
    if (!id) return { kind: 'rejected' };
    const canSend = createIdentityCanSend();
    if (!canSend) return { kind: 'rejected' };
    let operationId: string;
    try {
      operationId = await call<string>(
        'meka-vcs-agent-file-diff-submit',
        PSB_CINDY_ROUTES.workspaceVcsFiles(id),
        {
          method: 'POST',
          body: { repositoryId: input.repositoryId, action: 'diff', paths: [input.path] },
          signal,
          canSend,
          parse: (data) => {
            const receipt = mekaVcsRecord(data);
            return receipt &&
              receipt.workspaceId === id &&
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
      signal?.throwIfAborted();
      return isPsbRouteUnsupported(error) || isPsbOldRouteForbidden(error)
        ? { kind: 'mekaReadUnsupported' }
        : { kind: 'readFailed' };
    }
    const startedAt = Date.now();
    const deadline = startedAt + MEKA_VCS_FILE_DIFF_OBSERVE_MS;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (!canSend()) return { kind: 'unavailable' };
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let view: PsbWorkspaceServerOperation | null = null;
      try {
        view = await call<PsbWorkspaceServerOperation | null>(
          'meka-vcs-agent-file-diff-operation',
          PSB_CINDY_ROUTES.workspaceVcsOperation(id, operationId),
          {
            signal,
            timeoutMs: Math.min(MEKA_VCS_FILE_DIFF_OP_TIMEOUT_MS, Math.max(1, remaining)),
            canSend,
            parse: (data) => readWorkspaceOperationPayload(data),
          },
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (isPsbOldRouteForbidden(error) || isPsbRouteUnsupported(error)) {
          return { kind: 'readFailed' };
        }
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) return { kind: 'unknown' };
        if (view.state === 'succeeded') {
          return parseMekaVcsFileDiffOperationResult(view.result, {
            workspaceId: id,
            repositoryId: input.repositoryId,
            path: input.path,
          }) ?? { kind: 'readFailed' };
        }
        if (view.state === 'failed' || view.state === 'cancelled') {
          return { kind: 'readFailed' };
        }
      }
      const sleepBudget = deadline - Date.now();
      if (sleepBudget <= 0) break;
      const pollDelay = Date.now() - startedAt < MEKA_VCS_FILE_DIFF_FAST_POLL_WINDOW_MS
        ? MEKA_VCS_FILE_DIFF_POLL_MS
        : MEKA_VCS_FILE_DIFF_SLOW_POLL_MS;
      await waitWithSignal(Math.min(pollDelay, sleepBudget), signal);
    }
    return { kind: 'unavailable' };
  }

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

  function isPsbTransportFailure(error: unknown): boolean {
    return error instanceof PsbClientError &&
      (error.failure.code === PSB_FAILURE_DESCRIPTORS.PSB_UNREACHABLE.psbCode ||
        error.failure.code === PSB_LOCAL_DIAGNOSTIC_CODES.protocol);
  }

  function workspaceServerRejectedResult(error: PsbClientError): PsbWorkspaceServerActionResult {
    return {
      kind: 'rejected',
      code: error.failure.code,
      message: error.failure.message ?? null,
    };
  }

  function readWorkspaceServerStatusPayload(data: unknown) {
    if (isRecord(data) && 'status' in data) return readPsbWorkspaceServerStatus(data['status']);
    return readPsbWorkspaceServerStatus(data);
  }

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
      if (isPsbOldRouteForbidden(error)) {
        if (!known) return { kind: 'unsupported' };
        throw error;
      }
      if (isPsbRouteUnsupported(error)) {
        return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      }
      if (isPsbTransportFailure(error)) return { kind: 'unavailable' };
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
        return known ? { kind: 'unavailable' } : { kind: 'unsupported' };
      }
      if (isPsbTransportFailure(error)) return { kind: 'unavailable' };
      throw error;
    }
  }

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

  function mekaRescanAffected(value: unknown): number | undefined {
    const row = mekaVcsRecord(value);
    if (!row || row.action !== 'scan') return undefined;
    const scan = mekaVcsRecord(row.scan);
    const total = scan?.total;
    return typeof total === 'number' && Number.isSafeInteger(total) && total >= 0
      ? total
      : undefined;
  }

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
        if (isPsbOldRouteForbidden(error) || isPsbRouteUnsupported(error)) return { kind: 'unknown' };
        view = null;
      }
      if (view) {
        if (view.operationId !== operationId) return { kind: 'unknown' };
        if (view.state === 'succeeded') {
          const affected = mekaRescanAffected(view.result);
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
      return { kind: 'rejected' };
    }
    const repository = capability.repositories.get(input.repositoryId);
    if (!repository) return { kind: 'rejected' };
    if (capability.syncActions !== undefined && !capability.syncActions.includes(input.action)) {
      return { kind: 'rejected' };
    }
    if (input.action !== 'pull' && repository.kind !== 'git') {
      return { kind: 'rejected' };
    }
    const body = {
      repositoryId: input.repositoryId,
      action: input.action,
      ...(input.action === 'push' ? { confirm: true as const } : {}),
    };
    let operationId: string;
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

  async function mekaWorkspaceFileDiff(
    input: Extract<MekaVcsRequest, { action: 'readFileDiff' }>,
  ): Promise<MekaVcsResult> {
    const scope = mekaVcsReadKey(input.workspaceId);
    if (!scope) return { kind: 'rejected' };
    const capability = mekaVcsCatalogues.get(scope);
    if (capability && capability.expiresAt > Date.now() && capability.fileDiff !== true) {
      return { kind: 'mekaReadUnsupported' };
    }
    const repoVersion = capability?.repositories.get(input.repositoryId)?.version;
    const key = JSON.stringify([scope, input.repositoryId, input.path, repoVersion ?? null]);
    const existing = mekaVcsFileDiffReads.get(key);
    if (existing) return existing;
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
          if (isPsbOldRouteForbidden(error)) {
            return capability?.fileDiff === true ? { kind: 'readFailed' } : { kind: 'mekaReadUnsupported' };
          }
          if (isPsbRouteUnsupported(error) && mekaVcsFileDiffEvidence.has(scope)) {
            return { kind: 'readFailed' };
          }
          if (isPsbRouteUnsupported(error)) return { kind: 'mekaReadUnsupported' };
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

  async function readResponseText(response: Response): Promise<string> {
    const declaredHeader = response.headers?.get?.('content-length') ?? null;
    if (declaredHeader !== null) {
      const declared = Number(declaredHeader);
      if (Number.isFinite(declared) && declared > PSB_HTTP_MAX_RESPONSE_BYTES) {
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

  async function call<T>(
    label: string,
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      parse: (data: unknown, status: number) => T | null;
      allowEmptyResult?: boolean;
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
        if (error instanceof PsbClientError || isIpcError(error)) throw error;
        if (error instanceof PsbResponseTooLargeError) {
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
          status === 400 ? readRejectedUnknownKeys(fields.details) : undefined,
        );
      }

      if (options.allowEmptyResult === true && outcome.artifact === undefined && outcome.text.trim().length === 0) {
        return undefined as T;
      }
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
    throw new PsbClientError(
      {
        code: PSB_LOCAL_DIAGNOSTIC_CODES.authLoop,
        messageKey: PSB_FAILURE_DESCRIPTORS.PSB_AUTH_REQUIRED.messageKey,
        message: null,
      },
      401,
    );
  }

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

  function parseSessionRow(data: unknown): PsbRemoteSession | null {
    if (typeof data !== 'object' || data === null) return null;
    const row = data as Record<string, unknown>;
    return parsePsbRemoteSession(row['session'] ?? row);
  }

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
          const row = data as Record<string, unknown>;
          return parsePsbRemoteWorkspace(row['workspace'] ?? row);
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
    mekaWorkspaceP4Query,
    mekaWorkspaceSync,
    mekaWorkspaceP4FileAction,
    mekaWorkspaceAgentFileDiff,
    workspaceServerStatus,
    mekaWorkspaceServerLogs,
    workspaceServerAction,
    workspaceServerOperation,
    async listSessions(workspaceId) {
      return call('list-sessions', PSB_CINDY_ROUTES.sessions(workspaceId), {
        parse: readArray('sessions', parsePsbRemoteSession),
      });
    },
    async createSession(input) {
      const workspace = await requireWorkspaceById(input.workspaceId, 'create-session-preflight');
      const providerId = sanitizePsbSessionModelMetadata(
        input.providerId,
        PSB_TEXT_LIMITS.providerId,
      );
      const model = sanitizePsbSessionModelMetadata(input.model, PSB_TEXT_LIMITS.model);
      const baseBody = {
        agentKind: input.agentKind satisfies PsbAgentKind,
        ...(input.title === undefined ? {} : { title: input.title }),
        clientRequestId: input.clientRequestId,
        ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
      };
      const hasModelMetadata = providerId !== undefined || model !== undefined;
      const postSession = (includeModelMetadata: boolean) =>
        call('create-session', PSB_CINDY_ROUTES.sessions(input.workspaceId), {
          method: 'POST',
          body: {
            ...baseBody,
            ...(includeModelMetadata && providerId !== undefined ? { providerId } : {}),
            ...(includeModelMetadata && model !== undefined ? { model } : {}),
          },
          parse: parseSessionRow,
        });
      let session: PsbRemoteSession;
      try {
        session = await postSession(hasModelMetadata);
      } catch (error) {
        if (!hasModelMetadata || !isModelMetaUnknownKeysError(error)) throw error;
        deps.logger.info(
          'psb server rejected session model metadata as unknown fields; retrying without metadata',
          { workspaceId: input.workspaceId },
        );
        session = await postSession(false);
      }
      if (session.workspaceId !== workspace.id) {
        deps.logger.warn('psb returned a session for a workspace other than requested', {
          requestedWorkspaceId: workspace.id,
          sessionWorkspaceId: session.workspaceId,
          sessionId: session.id,
        });
      }
      return { session, workspace };
    },
    async subscribeWorkspaceStream(workspaceId) {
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
      const remainingBudgetMs = (): number => Math.max(1, deadline - Date.now());
      let lastState: PsbWorkspaceAccessState | null = null;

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
        if (failure.code === PSB_ERROR_CODES.workspaceNotOccupied) {
          return { kind: 'blocked', reason: 'not-occupied', failure };
        }
        if (failure.code === PSB_ERROR_CODES.occupiedByOther) {
          return { kind: 'blocked', reason: 'occupied-by-other', failure };
        }
        return { kind: 'error', failure };
      }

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

      async function sleepWithinBudget(): Promise<boolean> {
        if (Date.now() >= deadline) return false;
        if (pollIntervalMs > 0) {
          await waitForAccessPoll(Math.min(pollIntervalMs, remainingBudgetMs()));
        }
        return Date.now() < deadline;
      }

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

      const started = await startAccess();
      const startedSettled = settle(started);
      if (startedSettled) return startedSettled;
      const startedState = started.kind === 'state' ? started.state : null;
      if (startedState === 'running') {
        return { ok: true, state: 'running', startedByThisCall: true };
      }
      if (startedState === 'stopping') {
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

export function toPsbRemoteFailure(error: unknown): PsbRemoteFailure {
  if (error instanceof PsbClientError) return { ...error.failure, ...(error.details === undefined ? {} : { details: error.details }) };
  return {
    code: PSB_LOCAL_DIAGNOSTIC_CODES.unknown,
    messageKey: PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
    message: error instanceof Error ? error.message : String(error),
  };
}

export async function readWorkspaceWebUrl(
  api: PsbApi,
  workspaceId: string,
): Promise<string | null> {
  try {
    const workspaces = await api.listWorkspaces();
    const found = workspaces.find((entry) => entry.id === workspaceId);
    if (found) return found.webUrl ?? null;
  } catch (error) {
    if (isUserActionablePsbFailure(error)) throw error;
  }

  try {
    const workspace = await api.getWorkspace(workspaceId);
    return workspace.webUrl ?? null;
  } catch (error) {
    if (isSingleWorkspaceRouteUnavailable(error)) return null;
    throw error;
  }
}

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

function isSingleWorkspaceRouteUnavailable(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  if (error.status === 403 || error.status === 404 || error.status === 405) return true;
  return (
    error.failure.code === PSB_ERROR_CODES.notFound ||
    error.failure.code === PSB_ERROR_CODES.forbidden
  );
}

export function psbAgentTunnelPath(sessionId: string): string {
  return PSB_CINDY_WS.agentTunnel(sessionId);
}

export function psbStreamPath(sessionId: string): string {
  return PSB_CINDY_WS.stream(sessionId);
}
