import { extractIpcError } from './ipcError';
import type { WorkspaceVcsNotice } from './psb-workspace-vcs';

export const PSB_REMOTE_HOST_PREFIX = 'psb:';

export function buildPsbRemoteHostId(sessionId: string): string {
  return `${PSB_REMOTE_HOST_PREFIX}${sessionId}`;
}

export function parsePsbRemoteHostId(value: string | null | undefined): string | null {
  if (!value?.startsWith(PSB_REMOTE_HOST_PREFIX)) return null;
  const id = value.slice(PSB_REMOTE_HOST_PREFIX.length);
  return id ? id : null;
}

export function isPsbSessionHeaderTransport(value: string): boolean {
  const id = parsePsbRemoteHostId(value);
  return id !== null && !/[\s\u0000-\u001f\u007f]/u.test(id);
}

export function buildPsbVirtualWorkingDir(input: {
  workspaceId: string;
  directoryName?: string | null;
}): string {
  const name = input.directoryName?.trim();
  return `/psb-remote/${name && name.length > 0 ? name : input.workspaceId}`;
}

export const PSB_AGENT_KINDS = ['claude-code', 'codex', 'pi'] as const;

export type PsbAgentKind = (typeof PSB_AGENT_KINDS)[number];

export function isPsbAgentKind(value: unknown): value is PsbAgentKind {
  return typeof value === 'string' && (PSB_AGENT_KINDS as readonly string[]).includes(value);
}

export const PSB_TUNNEL_MODES = ['cc-mgr', 'codex-appserver', 'codex-exec-server', 'pi', 'exec', 'host-egress'] as const;

export type PsbTunnelMode = (typeof PSB_TUNNEL_MODES)[number];

export function psbTunnelModeForAgent(kind: PsbAgentKind): PsbTunnelMode {
  switch (kind) {
    case 'claude-code':
      return 'cc-mgr';
    case 'codex':
      return 'codex-appserver';
    case 'pi':
      return 'pi';
  }
}

export function psbTunnelNeedsBundleVersion(mode: PsbTunnelMode): boolean {
  return mode === 'cc-mgr' || mode === 'codex-appserver';
}

export const PSB_TUNNEL_FAILURE_CODES = [
  'PSB_SESSION_INVALID',
  'PSB_AUTH_REQUIRED',
  'PSB_TUNNEL_AUTH',
  'PSB_TUNNEL_MODE_UNSUPPORTED',
  'PSB_SESSION_NOT_FOUND',
  'PSB_SESSION_NOT_READY',
  'PSB_SESSION_STOPPED',
  'PSB_CLIENT_OFFLINE',
  'PSB_RATE_LIMITED',
  'PSB_TUNNEL_UNREACHABLE',
] as const;

export type PsbTunnelFailureCode = (typeof PSB_TUNNEL_FAILURE_CODES)[number];

export type PsbTunnelErrorCode = PsbTunnelFailureCode | PsbIpcFailureCode;

export const PSB_CINDY_API_PREFIX = '/api/cindy/remote';

export const MEKA_REMOTE_TASK_CHANNELS = {
  CATALOG: 'psb-remote:meka-task-catalog',
  LIST: 'psb-remote:meka-task-list',
  DISPATCH: 'psb-remote:meka-task-dispatch',
  DETAIL: 'psb-remote:meka-task-detail',
  LOGS: 'psb-remote:meka-task-logs',
  CANCEL: 'psb-remote:meka-task-cancel',
  SUBSCRIBE: 'psb-remote:meka-task-subscribe',
  UNSUBSCRIBE: 'psb-remote:meka-task-unsubscribe',
  EVENT: 'psb-remote:meka-task-event',
} as const;

export const PSB_CINDY_ROUTES = {
  workspaces: `${PSB_CINDY_API_PREFIX}/workspaces`,
  workspace: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}`,
  occupy: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/occupy`,
  workspaceNote: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/note`,
  workspaceUnityPlaymode: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/unity-playmode`,
  mekaWorkspaceOccupancy: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/occupancy`,
  mekaWorkspaceRelease: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/release`,
  mekaOccupancyTransfer: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/occupancy/transfer`,
  sessions: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/sessions`,
  streamSubscribe: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/stream/subscribe`,
  workspaceAccess: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/access`,
  workspaceServer: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/server`,
  mekaWorkspaceServerLogs: (workspaceId: string, service?: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/server/logs` +
    (service === undefined ? '' : `?${new URLSearchParams({ service })}`),
  workspaceServerActions: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/server/actions`,
  workspaceServerOperation: (workspaceId: string, operationId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/server/operations/` +
    encodeURIComponent(operationId),
  workspaceVcsOperation: (workspaceId: string, operationId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/vcs/operations/` +
    encodeURIComponent(operationId),
  workspaceVcsActions: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/vcs/actions`,
  workspaceVcsFiles: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/vcs/files`,
  workspaceVcsP4Query: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/vcs/p4-query`,
  workspaceSync: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/sync`,
  workspaceSyncOperation: (workspaceId: string, operationId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/sync/operations/` +
    encodeURIComponent(operationId),
  accessStart: (workspaceId: string): string =>
    `${PSB_CINDY_API_PREFIX}/workspaces/${encodeURIComponent(workspaceId)}/access/start`,
  clients: `${PSB_CINDY_API_PREFIX}/clients`,
  projectTemplates: `${PSB_CINDY_API_PREFIX}/project-templates`,
  session: (sessionId: string): string =>
    `${PSB_CINDY_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}`,
  streamStatus: (sessionId: string): string =>
    `${PSB_CINDY_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}/stream/status`,
} as const;

export const PSB_CINDY_WS = {
  agentTunnel: (sessionId: string): string =>
    `${PSB_CINDY_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}/agent-tunnel`,
  stream: (sessionId: string): string =>
    `${PSB_CINDY_API_PREFIX}/sessions/${encodeURIComponent(sessionId)}/stream`,
} as const;

export const PSB_WORKSPACE_STATES = [
  'planned',
  'provisioning',
  'ready',
  'failed',
  'deleting',
] as const;

export type PsbWorkspaceState = (typeof PSB_WORKSPACE_STATES)[number];

export function isPsbWorkspaceState(value: unknown): value is PsbWorkspaceState {
  return typeof value === 'string' && (PSB_WORKSPACE_STATES as readonly string[]).includes(value);
}

export const PSB_WORKSPACE_UNUSABLE_REASONS = [
  'occupied-by-other',
  'workspace-not-ready',
  'client-offline',
  'agent-unsupported',
] as const;

export type PsbWorkspaceUnusableReason = (typeof PSB_WORKSPACE_UNUSABLE_REASONS)[number];

export function isPsbWorkspaceUnusableReason(
  value: unknown,
): value is PsbWorkspaceUnusableReason {
  return (
    typeof value === 'string' &&
    (PSB_WORKSPACE_UNUSABLE_REASONS as readonly string[]).includes(value)
  );
}

export interface PsbWorkspaceOccupancy {
  readonly occupied: boolean;
  readonly byMe: boolean;
  readonly personId: string | null;
  readonly personName: string;
  readonly occupiedAt: number | null;
  readonly mekaCanTransfer?: true;
}

export const PSB_WORKSPACE_NOTE_MAX_CODE_POINTS = 30;

export function isPsbWorkspaceNoteWithinLimit(note: string): boolean {
  return Array.from(note).length <= PSB_WORKSPACE_NOTE_MAX_CODE_POINTS;
}

export const PSB_WORKSPACE_ISOLATION_MODES = ['isolated', 'legacy'] as const;

export type PsbWorkspaceIsolationMode = (typeof PSB_WORKSPACE_ISOLATION_MODES)[number];

export function isPsbWorkspaceIsolationMode(value: unknown): value is PsbWorkspaceIsolationMode {
  return (
    typeof value === 'string' &&
    (PSB_WORKSPACE_ISOLATION_MODES as readonly string[]).includes(value)
  );
}

export const PSB_WORKSPACE_SYNC_STATES = [
  'pending',
  'syncing',
  'synced',
  'partial',
  'cancelled',
  'failed',
] as const;

export type PsbWorkspaceSyncState = (typeof PSB_WORKSPACE_SYNC_STATES)[number];

export function isPsbWorkspaceSyncState(value: unknown): value is PsbWorkspaceSyncState {
  return (
    typeof value === 'string' &&
    (PSB_WORKSPACE_SYNC_STATES as readonly string[]).includes(value)
  );
}

export type PsbWorkspaceSyncPhase = 'p4' | 'git' | 'baseline';

export interface PsbWorkspaceSyncGitResult {
  readonly repositoryPath: string;
  readonly mode: 'fetch' | 'sync';
  readonly headBefore?: string | null;
  readonly headAfter?: string | null;
  readonly remoteHead?: string | null;
  readonly fastForwarded: boolean;
  readonly skippedReasonZh?: string | null;
}

export type PsbWorkspaceP4QueryRequest =
  | {
      readonly action: 'info' | 'client';
      readonly checkoutPath?: string;
      readonly projectId?: number;
    }
  | {
      readonly action: 'changes';
      readonly checkoutPath?: string;
      readonly projectId?: number;
      readonly paths?: readonly string[];
      readonly limit?: number;
      readonly status?: 'submitted' | 'pending';
    }
  | {
      readonly action: 'describe';
      readonly checkoutPath?: string;
      readonly projectId?: number;
      readonly changelist: number;
      readonly diff?: boolean;
    };

export type PsbWorkspaceP4QueryResult =
  | {
      readonly ok: true;
      readonly action: 'info' | 'client';
      readonly p4Port: string | null;
      readonly workspaceId: string;
      readonly workspaceTitle: string;
      readonly isolationMode: PsbWorkspaceIsolationMode;
      readonly ephemeral: boolean;
      readonly depotRoot: string;
      readonly pathInWorkspace: string;
      readonly effectiveP4Revision: string | null;
      readonly lastSyncedAt: number | null;
      readonly stdout: string;
    }
  | {
      readonly ok: true;
      readonly action: 'changes' | 'describe';
      readonly stdout: string;
      readonly depotRoot?: string;
      readonly pathInWorkspace?: string;
      readonly truncated?: boolean;
      readonly changelist?: number;
      readonly changes?: readonly Record<string, unknown>[];
      readonly affectedFiles?: readonly Record<string, unknown>[];
      readonly description?: string;
      readonly user?: string;
      readonly client?: string;
      readonly status?: string;
      readonly time?: number | null;
      readonly diffFiltered?: boolean;
      readonly describe?: Readonly<Record<string, unknown>>;
      readonly data?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly unsupported?: true;
      readonly status?: number | null;
    };

export interface PsbWorkspaceSyncRequest {
  readonly allowWhileDesktopOpen?: boolean;
  readonly scope?: 'all' | 'p4' | 'git';
  readonly gitMode?: 'sync' | 'fetch';
  readonly callerAgentSessionId?: string;
}

export type PsbWorkspaceSyncResult =
  | {
      readonly ok: true;
      readonly inProgress: true;
      readonly operationId: string;
      readonly phase: PsbWorkspaceSyncPhase | null;
      readonly syncedFileCount: number | null;
      readonly totalFiles: number | null;
      readonly syncedBytes: number | null;
      readonly totalBytes: number | null;
      readonly messageZh: string;
    }
  | {
      readonly ok: true;
      readonly inProgress: false;
      readonly operationId: string;
      readonly syncState: 'synced' | 'partial';
      readonly effectiveP4Revision?: string | null;
      readonly effectiveGitRevisions?: Readonly<Record<string, string>>;
      readonly syncedFileCount?: number;
      readonly syncedBytes?: number;
      readonly skippedDirtyFiles?: readonly string[];
      readonly warningZh?: string | null;
      readonly summaryZh: string;
      readonly gitResults?: readonly PsbWorkspaceSyncGitResult[];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly unsupported?: true;
      readonly operationId?: string;
      readonly syncState?: 'failed' | 'cancelled';
      readonly status?: number | null;
      readonly warningZh?: string | null;
      readonly summaryZh?: string;
      readonly gitResults?: readonly PsbWorkspaceSyncGitResult[];
    };

export interface PsbWorkspaceVcsFileOutcome {
  readonly path: string;
  readonly ok: boolean;
  readonly code?: 'STALE' | 'FAILED';
  readonly errorZh?: string | null;
}

export interface PsbWorkspaceP4FileActionRequest {
  readonly repositoryId: string;
  readonly action: 'revert' | 'delete';
  readonly paths: readonly string[];
  readonly confirm: true;
}

export type PsbWorkspaceP4FileActionResult =
  | {
      readonly ok: true;
      readonly operationId: string;
      readonly action: 'revert' | 'delete';
      readonly repositoryId: string;
      readonly outcomes: readonly PsbWorkspaceVcsFileOutcome[];
      readonly resultZh: string;
      readonly stale?: boolean;
      readonly errorZh?: string | null;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly unsupported?: true;
      readonly operationId?: string;
      readonly action: 'revert' | 'delete';
      readonly repositoryId: string;
      readonly outcomes?: readonly PsbWorkspaceVcsFileOutcome[];
      readonly resultZh?: string;
      readonly stale?: boolean;
      readonly errorZh?: string | null;
      readonly status?: number | null;
    };

export interface PsbRemoteWorkspace {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly clientOnline: boolean;
  readonly clientPlatform: string | null;
  readonly state: PsbWorkspaceState | null;
  readonly templateKey: string | null;
  readonly templateTitle: string | null;
  readonly directoryName: string | null;
  readonly clientPath: string | null;
  readonly isolationMode?: PsbWorkspaceIsolationMode;
  readonly ephemeral?: boolean;
  readonly syncState?: PsbWorkspaceSyncState | null;
  readonly syncOperationId?: string | null;
  readonly effectiveP4Revision?: string | null;
  readonly effectiveGitRevisions?: Readonly<Record<string, string>> | null;
  readonly syncWarningZh?: string | null;
  readonly lastSyncedAt?: number | null;
  readonly occupancy: PsbWorkspaceOccupancy;
  readonly usable: boolean;
  readonly unusableReason: PsbWorkspaceUnusableReason | null;
  readonly sessionCount: number | null;
  readonly webUrl: string | null;
  readonly sessionsWebUrl: string | null;
}

export interface PsbRemoteClientAgent {
  readonly kind: PsbAgentKind;
  readonly available: boolean;
  readonly version: string | null;
}

export interface PsbRemoteClient {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly platform: string | null;
  readonly capabilities: {
    readonly workspace: boolean;
    readonly agent: boolean;
    readonly streaming: boolean;
    readonly exec: boolean;
    readonly windows: boolean;
    readonly codexExecServer?: boolean;
  };
  readonly agents: readonly PsbRemoteClientAgent[];
}

export interface PsbProjectTemplate {
  readonly key: string;
  readonly title: string;
  readonly description: string | null;
  readonly checkoutCount: number;
}

export const PSB_SESSION_STATUSES = ['starting', 'running', 'idle', 'stopped', 'failed'] as const;

export type PsbSessionStatus = (typeof PSB_SESSION_STATUSES)[number];

export function isPsbSessionStatus(value: unknown): value is PsbSessionStatus {
  return typeof value === 'string' && (PSB_SESSION_STATUSES as readonly string[]).includes(value);
}

export function psbSessionIsTerminal(status: PsbSessionStatus): boolean {
  return status === 'stopped' || status === 'failed';
}

export function psbSessionNeedsRebind(status: PsbSessionStatus | null | undefined): boolean {
  return typeof status === 'string' && psbSessionIsTerminal(status);
}

export const PSB_SESSION_SOURCES = ['cindy', 'web'] as const;

export type PsbSessionSource = (typeof PSB_SESSION_SOURCES)[number];

export interface PsbRemoteSession {
  readonly id: string;
  readonly workspaceId: string;
  readonly remoteProjectId?: string;
  readonly clientId: string;
  readonly title: string | null;
  readonly agentKind: PsbAgentKind | null;
  readonly status: PsbSessionStatus | null;
  readonly statusMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: {
    readonly personId: string | null;
    readonly personName: string;
    readonly source: PsbSessionSource;
  };
  readonly webUrl: string | null;
}

export const PSB_DESKTOP_SESSION_STATES = ['none', 'starting', 'running'] as const;

export type PsbDesktopSessionState = (typeof PSB_DESKTOP_SESSION_STATES)[number];

export function isPsbDesktopSessionState(value: unknown): value is PsbDesktopSessionState {
  return (
    typeof value === 'string' &&
    (PSB_DESKTOP_SESSION_STATES as readonly string[]).includes(value)
  );
}

export const PSB_WORKSPACE_ACCESS_STATES = [
  'none',
  'starting',
  'running',
  'stopping',
  'stopped',
  'failed',
] as const;

export type PsbWorkspaceAccessState = (typeof PSB_WORKSPACE_ACCESS_STATES)[number];

export function isPsbWorkspaceAccessState(value: unknown): value is PsbWorkspaceAccessState {
  return (
    typeof value === 'string' &&
    (PSB_WORKSPACE_ACCESS_STATES as readonly string[]).includes(value)
  );
}

export interface PsbWorkspaceAccessStartResult {
  readonly state: PsbWorkspaceAccessState | null;
  readonly sessionId: string | null;
  readonly attached: boolean;
  readonly access: { readonly state: PsbWorkspaceAccessState | null } | null;
}

export const PSB_NO_RUNNING_SESSION_CODE = 'NO_RUNNING_SESSION';

export const PSB_STREAM_REASON_CODES = [
  'NO_DESKTOP_SESSION',
  'CAPTURE_NOT_READY',
  'CLIENT_NO_STREAMING',
] as const;

export type PsbStreamReasonCode = (typeof PSB_STREAM_REASON_CODES)[number];

export function isPsbStreamReasonCode(value: unknown): value is PsbStreamReasonCode {
  return (
    typeof value === 'string' &&
    (PSB_STREAM_REASON_CODES as readonly string[]).includes(value)
  );
}

export interface PsbSessionStreamStatus {
  readonly capability: boolean;
  readonly active: boolean;
  readonly width: number | null;
  readonly height: number | null;
  readonly fps: number | null;
  readonly encoder: string | null;
  readonly lastErrorZh: string | null;
  readonly desktopSession?: PsbDesktopSessionState | null;
  readonly reasonCode?: PsbStreamReasonCode | null;
}

export interface PsbWorkspaceStreamSubscription {
  readonly sessionId: string;
  readonly streamPath: string | null;
  readonly subscriberId: string | null;
  readonly expiresAt: string | null;
}

export interface PsbApiErrorShape {
  readonly code: string;
  readonly message: string;
  readonly details?: unknown;
}

export const PSB_ERROR_CODES = {
  authRequired: 'AUTH_REQUIRED',
  authInvalid: 'AUTH_INVALID',
  authExpired: 'AUTH_EXPIRED',
  identityNotLinked: 'IDENTITY_NOT_LINKED',
  occupiedByOther: 'WORKSPACE_OCCUPIED_BY_OTHER',
  workspaceNotOccupied: 'WORKSPACE_NOT_OCCUPIED',
  agentSessionActive: 'AGENT_SESSION_ACTIVE',
  tooManyTunnels: 'TOO_MANY_TUNNELS',
  clientOffline: 'CLIENT_OFFLINE',
  notFound: 'NOT_FOUND',
  forbidden: 'FORBIDDEN',
  workspaceVcsDirty: 'WORKSPACE_VCS_DIRTY',
  workspaceVcsUnavailable: 'WORKSPACE_VCS_UNAVAILABLE',
  workspaceVcsUnsupported: 'WORKSPACE_VCS_UNSUPPORTED',
  noRunningSession: 'NO_RUNNING_SESSION',
} as const;

export const PSB_CINDY_FAILURE_CODES = {
  streamNoRunningSession: 'PSB_STREAM_NO_RUNNING_SESSION',
} as const;

export type PsbFailureNextStep =
  | 'inspect-vcs'
  | 'retry'
  | 'open-web-access'
  | 'wait'
  | 'sign-in'
  | 'upgrade-client'
  | 'refresh'
  | 'start-stream'
  | 'confirm-occupy'
  | 'stop-session'
  | 'open-web'
  | 'none';

export type PsbStreamAccessFailureState = 'none' | 'starting' | 'stopping';

export interface PsbFailureDescriptor {
  readonly psbCode: string;
  readonly alsoPsbCodes?: readonly string[];
  readonly noticeCode: string | null;
  readonly messageKey: string;
  readonly state: PsbStreamAccessFailureState | null;
  readonly nextStep: PsbFailureNextStep;
  readonly whenMessageKey?: string;
  readonly writableReason?: PsbWorkspaceWritabilityReason;
  readonly inputMessageKey?: string;
  readonly occupantName?: true;
}

export const PSB_FAILURE_DESCRIPTORS = {
  PSB_WORKSPACE_VCS_DIRTY: {
    psbCode: PSB_ERROR_CODES.workspaceVcsDirty,
    noticeCode: PSB_ERROR_CODES.workspaceVcsDirty,
    messageKey: 'remoteWorkspace.vcs.dirty',
    state: null,
    nextStep: 'inspect-vcs',
  },
  PSB_WORKSPACE_VCS_UNAVAILABLE: {
    psbCode: PSB_ERROR_CODES.workspaceVcsUnavailable,
    noticeCode: PSB_ERROR_CODES.workspaceVcsUnavailable,
    messageKey: 'remoteWorkspace.vcs.unavailable',
    state: null,
    nextStep: 'retry',
  },
  PSB_WORKSPACE_VCS_UNSUPPORTED: {
    psbCode: PSB_ERROR_CODES.workspaceVcsUnsupported,
    noticeCode: PSB_ERROR_CODES.workspaceVcsUnsupported,
    messageKey: 'remoteWorkspace.vcs.unsupported',
    state: null,
    nextStep: 'retry',
  },
  PSB_STREAM_NO_RUNNING_SESSION: {
    psbCode: PSB_ERROR_CODES.noRunningSession,
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.streamAccessNone',
    state: 'none',
    nextStep: 'open-web-access',
  },
  PSB_STREAM_ACCESS_STARTING: {
    psbCode: PSB_ERROR_CODES.noRunningSession,
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.streamAccessStarting',
    state: 'starting',
    nextStep: 'wait',
  },
  PSB_STREAM_ACCESS_STOPPING: {
    psbCode: PSB_ERROR_CODES.noRunningSession,
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.streamAccessStopping',
    state: 'stopping',
    nextStep: 'wait',
  },
  PSB_UNITY_VERSION_UNSET: {
    psbCode: 'UNITY_VERSION_UNSET',
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.streamUnityVersionUnset',
    state: null,
    nextStep: 'none',
  },
  PSB_AUTH_REQUIRED: {
    psbCode: PSB_ERROR_CODES.authRequired,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.auth',
    state: null,
    nextStep: 'sign-in',
  },
  PSB_ORG_REQUIRED: {
    psbCode: PSB_ERROR_CODES.authRequired,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.orgRequired',
    state: null,
    nextStep: 'sign-in',
    whenMessageKey: 'remoteWorkspace.status.needOrg',
  },
  PSB_AUTH_EXPIRED: {
    psbCode: PSB_ERROR_CODES.authExpired,
    alsoPsbCodes: [PSB_ERROR_CODES.authInvalid],
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.authExpired',
    state: null,
    nextStep: 'sign-in',
  },
  PSB_IDENTITY_NOT_LINKED: {
    psbCode: PSB_ERROR_CODES.identityNotLinked,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.identityNotLinked',
    state: null,
    nextStep: 'none',
  },
  PSB_WORKSPACE_OCCUPIED_BY_OTHER: {
    psbCode: PSB_ERROR_CODES.occupiedByOther,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.occupiedByOther',
    state: null,
    nextStep: 'open-web',
    writableReason: 'occupied-by-other',
    inputMessageKey: 'remoteWorkspace.error.workspaceOccupied',
    occupantName: true,
  },
  PSB_CLIENT_OFFLINE: {
    psbCode: PSB_ERROR_CODES.clientOffline,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.clientOffline',
    state: null,
    nextStep: 'retry',
    writableReason: 'client-offline',
  },
  PSB_WORKSPACE_NOT_READY: {
    psbCode: 'WORKSPACE_NOT_READY',
    noticeCode: null,
    messageKey: 'remoteWorkspace.input.workspaceNotReady',
    state: null,
    nextStep: 'wait',
    writableReason: 'workspace-not-ready',
  },
  PSB_WORKSPACE_NOT_OCCUPIED: {
    psbCode: PSB_ERROR_CODES.workspaceNotOccupied,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.occupyRequired',
    state: null,
    nextStep: 'confirm-occupy',
  },
  PSB_AGENT_SESSION_ACTIVE: {
    psbCode: PSB_ERROR_CODES.agentSessionActive,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.agentSessionActive',
    state: null,
    nextStep: 'stop-session',
  },
  PSB_TOO_MANY_TUNNELS: {
    psbCode: PSB_ERROR_CODES.tooManyTunnels,
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.tooManyTunnels',
    state: null,
    nextStep: 'stop-session',
  },
  PSB_AGENT_UNSUPPORTED: {
    psbCode: 'UNSUPPORTED_CAPABILITY',
    noticeCode: null,
    messageKey: 'remoteWorkspace.badge.agentUnsupported',
    state: null,
    nextStep: 'upgrade-client',
    writableReason: 'agent-unsupported',
  },
  PSB_WORKSPACE_MISSING: {
    psbCode: 'WORKSPACE_MISSING',
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.staleMissingAction',
    state: null,
    nextStep: 'refresh',
  },
  PSB_WORKSPACE_UNREACHABLE: {
    psbCode: 'WORKSPACE_UNREACHABLE',
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.staleUnavailableAction',
    state: null,
    nextStep: 'retry',
  },
  PSB_WORKSPACE_ID_UNKNOWN: {
    psbCode: 'WORKSPACE_ID_UNKNOWN',
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.staleUnknownWorkspaceAction',
    state: null,
    nextStep: 'refresh',
  },
  PSB_NOT_FOUND: {
    psbCode: PSB_ERROR_CODES.notFound,
    alsoPsbCodes: [PSB_ERROR_CODES.forbidden],
    noticeCode: null,
    messageKey: 'remoteWorkspace.admin.staleMissingTitle',
    state: null,
    nextStep: 'refresh',
  },
  PSB_UNREACHABLE: {
    psbCode: 'PSB_UNREACHABLE',
    noticeCode: null,
    messageKey: 'remoteWorkspace.error.unreachable',
    state: null,
    nextStep: 'retry',
  },
  PSB_STREAM_UNAVAILABLE: {
    psbCode: 'PSB_STREAM_UNSUPPORTED',
    alsoPsbCodes: ['PSB_STREAM_NOT_READY'],
    noticeCode: null,
    messageKey: 'remoteWorkspace.session.streamUnsupported',
    state: null,
    nextStep: 'upgrade-client',
  },
  PSB_STREAM_NOT_ACTIVE: {
    psbCode: 'PSB_STREAM_NOT_ACTIVE',
    noticeCode: null,
    messageKey: 'remoteWorkspace.session.streamIdle',
    state: null,
    nextStep: 'start-stream',
  },
} as const satisfies Record<string, PsbFailureDescriptor>;

export type PsbDescribedIpcCode = keyof typeof PSB_FAILURE_DESCRIPTORS;

interface PsbFailureEntry {
  readonly ipcCode: PsbDescribedIpcCode;
  readonly descriptor: PsbFailureDescriptor;
}

const PSB_FAILURE_ENTRY_BY_IPC_CODE: ReadonlyMap<string, PsbFailureEntry> = new Map(
  Object.entries(PSB_FAILURE_DESCRIPTORS).map(([ipcCode, descriptor]) => [
    ipcCode,
    { ipcCode: ipcCode as PsbDescribedIpcCode, descriptor: descriptor as PsbFailureDescriptor },
  ]),
);

const PSB_FAILURE_ENTRY_BY_PSB_CODE: ReadonlyMap<string, PsbFailureEntry> = (() => {
  const entries = new Map<string, PsbFailureEntry>();
  for (const [ipcCode, descriptor] of Object.entries(PSB_FAILURE_DESCRIPTORS) as Array<
    [PsbDescribedIpcCode, PsbFailureDescriptor]
  >) {
    if (descriptor.whenMessageKey !== undefined) continue;
    if (descriptor.state !== null && descriptor.state !== 'none') continue;
    const entry: PsbFailureEntry = { ipcCode, descriptor };
    for (const psbCode of [descriptor.psbCode, ...(descriptor.alsoPsbCodes ?? [])]) {
      if (!entries.has(psbCode)) entries.set(psbCode, entry);
    }
  }
  return entries;
})();

const PSB_FAILURE_ENTRY_BY_PSB_CODE_AND_MESSAGE_KEY: ReadonlyMap<
  string,
  ReadonlyMap<string, PsbFailureEntry>
> = (() => {
  const byPsbCode = new Map<string, Map<string, PsbFailureEntry>>();
  for (const [ipcCode, descriptor] of Object.entries(PSB_FAILURE_DESCRIPTORS) as Array<
    [PsbDescribedIpcCode, PsbFailureDescriptor]
  >) {
    if (descriptor.whenMessageKey === undefined) continue;
    const entry: PsbFailureEntry = { ipcCode, descriptor };
    for (const psbCode of [descriptor.psbCode, ...(descriptor.alsoPsbCodes ?? [])]) {
      const byMessageKey = byPsbCode.get(psbCode) ?? new Map<string, PsbFailureEntry>();
      byMessageKey.set(descriptor.whenMessageKey, entry);
      byPsbCode.set(psbCode, byMessageKey);
    }
  }
  return byPsbCode;
})();

const PSB_VCS_FAILURE_ENTRY_BY_PSB_CODE: ReadonlyMap<string, PsbFailureEntry> = new Map(
  Object.entries(PSB_FAILURE_DESCRIPTORS).flatMap(([ipcCode, descriptor]) =>
    descriptor.noticeCode === null
      ? []
      : [[descriptor.psbCode, {
          ipcCode: ipcCode as PsbDescribedIpcCode,
          descriptor: descriptor as PsbFailureDescriptor,
        }] as const],
  ),
);

const PSB_STREAM_ACCESS_IPC_CODE_BY_STATE: ReadonlyMap<
  PsbStreamAccessFailureState,
  PsbDescribedIpcCode
> = new Map(
  Object.entries(PSB_FAILURE_DESCRIPTORS).flatMap(([ipcCode, descriptor]) =>
    descriptor.state === null
      ? []
      : [[descriptor.state, ipcCode as PsbDescribedIpcCode] as const],
  ),
);

export const PSB_NO_RUNNING_SESSION_IPC_CODES: Readonly<
  Record<PsbStreamAccessFailureState, PsbDescribedIpcCode>
> = {
  none: psbStreamAccessIpcCode('none'),
  starting: psbStreamAccessIpcCode('starting'),
  stopping: psbStreamAccessIpcCode('stopping'),
};

function psbStreamAccessIpcCode(state: PsbStreamAccessFailureState): PsbDescribedIpcCode {
  const ipcCode = PSB_STREAM_ACCESS_IPC_CODE_BY_STATE.get(state);
  if (!ipcCode) throw new Error(`PSB stream access state has no descriptor: ${state}`);
  return ipcCode;
}

export function vcsIpcCodeForPsbCode(psbCode: string): PsbDescribedIpcCode | null {
  return PSB_VCS_FAILURE_ENTRY_BY_PSB_CODE.get(psbCode)?.ipcCode ?? null;
}

export function psbFailureDescriptorForIpcCode(code: string): PsbFailureDescriptor | null {
  return PSB_FAILURE_ENTRY_BY_IPC_CODE.get(code)?.descriptor ?? null;
}

export function psbFailureDescriptorForPsbCode(psbCode: string): PsbFailureDescriptor | null {
  return PSB_FAILURE_ENTRY_BY_PSB_CODE.get(psbCode)?.descriptor ?? null;
}

export function psbFailureMessageKeyForPsbCode(psbCode: string): string | null {
  return psbFailureDescriptorForPsbCode(psbCode)?.messageKey ?? null;
}

export function psbNoRunningSessionMessageKey(
  state: PsbWorkspaceAccessState | null | undefined,
): string {
  return PSB_FAILURE_DESCRIPTORS[psbNoRunningSessionIpcCode(state)].messageKey;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function readBoolean(value: unknown): boolean {
  return value === true;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export const PSB_TEXT_LIMITS = {
  identity: 128,
  engine: 64,
  providerId: 128,
  model: 160,
  name: 256,
  message: 2048,
  url: 4096,
  code: 64,
} as const;

const PSB_MODEL_META_SECRET_PATTERN =
  /(?:(?:^|[/:=])sk-[A-Za-z0-9_-]{8,}|(?:^|[/:=])pk-[A-Za-z0-9_-]{8,}|(?:^|[/:=])gh[pousr]_[A-Za-z0-9]{8,}|(?:^|[/:=])glpat-[A-Za-z0-9_-]{8,}|(?:^|[/:=])xox[baprs]-[A-Za-z0-9-]{8,}|(?:^|[/:=])AKIA[0-9A-Z]{12,}|(?:^|[/:=])AIza[0-9A-Za-z_-]{16,}|^[A-Za-z0-9+/_-]*token[A-Za-z0-9+/_-]*=|(?:api[_-]?key|secret|password|passwd|credential|access[_-]?token|auth[_-]?token)\s*[:=]|\/\/[^/\s]+@)/iu;

export function sanitizePsbSessionModelMetadata(
  value: unknown,
  maxLength: number,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return undefined;
  if (/[\u0000-\u001F\u007F\s]/u.test(trimmed)) return undefined;
  if (PSB_MODEL_META_SECRET_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export interface PsbRuntimeMeta {
  readonly engine?: string;
  readonly providerId?: string;
  readonly model?: string;
}

export function sanitizePsbRuntimeMeta(
  meta?: { readonly engine?: unknown; readonly providerId?: unknown; readonly model?: unknown },
): PsbRuntimeMeta | undefined {
  if (!meta) return undefined;
  const engine = sanitizePsbSessionModelMetadata(meta.engine, PSB_TEXT_LIMITS.engine);
  const providerId = sanitizePsbSessionModelMetadata(meta.providerId, PSB_TEXT_LIMITS.providerId);
  const model = sanitizePsbSessionModelMetadata(meta.model, PSB_TEXT_LIMITS.model);
  if (engine === undefined && providerId === undefined && model === undefined) return undefined;
  return {
    ...(engine !== undefined ? { engine } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

export function readBoundedString(value: unknown, max: number): string | null {
  const text = readString(value);
  if (text === null) return null;
  return text.length > max ? text.slice(0, max) : text;
}

function readIdentityString(value: unknown): string | null {
  const text = readString(value);
  if (text === null || text.length === 0 || text.length > PSB_TEXT_LIMITS.identity) return null;
  return text;
}

function readOccupancy(value: unknown): PsbWorkspaceOccupancy {
  if (!isRecord(value)) {
    return { occupied: false, byMe: false, personId: null, personName: '', occupiedAt: null };
  }
  const personId = readIdentityString(value['personId']);
  return {
    occupied: readBoolean(value['occupied']) || personId !== null,
    byMe: readBoolean(value['byMe']),
    personId,
    personName: readBoundedString(value['personName'], PSB_TEXT_LIMITS.name) ?? '',
    occupiedAt: readNumber(value['occupiedAt']),
    ...(value['canTransfer'] === true ? { mekaCanTransfer: true as const } : {}),
  };
}

function readOptionalGitRevisions(value: unknown): Readonly<Record<string, string>> | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  let count = 0;
  for (const [key, raw] of Object.entries(value)) {
    if (count >= 64) break;
    if (key.length === 0 || key.length > 512) continue;
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const rev = readBoundedString(raw, PSB_TEXT_LIMITS.code);
    if (rev === null) continue;
    result[key] = rev;
    count += 1;
  }
  return result;
}

function readOptionalSyncFields(value: Record<string, unknown>): Partial<Pick<
  PsbRemoteWorkspace,
  | 'isolationMode'
  | 'ephemeral'
  | 'syncState'
  | 'syncOperationId'
  | 'effectiveP4Revision'
  | 'effectiveGitRevisions'
  | 'syncWarningZh'
  | 'lastSyncedAt'
>> {
  const fields: {
    isolationMode?: PsbWorkspaceIsolationMode;
    ephemeral?: boolean;
    syncState?: PsbWorkspaceSyncState | null;
    syncOperationId?: string | null;
    effectiveP4Revision?: string | null;
    effectiveGitRevisions?: Readonly<Record<string, string>> | null;
    syncWarningZh?: string | null;
    lastSyncedAt?: number | null;
  } = {};
  if (isPsbWorkspaceIsolationMode(value['isolationMode'])) {
    fields.isolationMode = value['isolationMode'];
  }
  if (typeof value['ephemeral'] === 'boolean') {
    fields.ephemeral = value['ephemeral'];
  }
  if (value['syncState'] === null) {
    fields.syncState = null;
  } else if (isPsbWorkspaceSyncState(value['syncState'])) {
    fields.syncState = value['syncState'];
  }
  if (value['syncOperationId'] === null) {
    fields.syncOperationId = null;
  } else {
    const syncOperationId = readIdentityString(value['syncOperationId']);
    if (syncOperationId !== null) fields.syncOperationId = syncOperationId;
  }
  if (value['effectiveP4Revision'] === null) {
    fields.effectiveP4Revision = null;
  } else if (typeof value['effectiveP4Revision'] === 'string') {
    fields.effectiveP4Revision = readBoundedString(value['effectiveP4Revision'], PSB_TEXT_LIMITS.code);
  }
  const effectiveGitRevisions = readOptionalGitRevisions(value['effectiveGitRevisions']);
  if (effectiveGitRevisions !== undefined) {
    fields.effectiveGitRevisions = effectiveGitRevisions;
  }
  if (value['syncWarningZh'] === null) {
    fields.syncWarningZh = null;
  } else if (typeof value['syncWarningZh'] === 'string') {
    fields.syncWarningZh = readBoundedString(value['syncWarningZh'], PSB_TEXT_LIMITS.message);
  }
  if (value['lastSyncedAt'] === null) {
    fields.lastSyncedAt = null;
  } else {
    const lastSyncedAt = readNumber(value['lastSyncedAt']);
    if (lastSyncedAt !== null && lastSyncedAt >= 0) fields.lastSyncedAt = lastSyncedAt;
  }
  return fields;
}

export function parsePsbRemoteWorkspace(value: unknown): PsbRemoteWorkspace | null {
  if (!isRecord(value)) return null;
  const id = readIdentityString(value['id']);
  if (!id) return null;
  const state = isPsbWorkspaceState(value['state']) ? value['state'] : null;
  const unusableReason = isPsbWorkspaceUnusableReason(value['unusableReason'])
    ? value['unusableReason']
    : null;
  return {
    id,
    title: readBoundedString(value['title'], PSB_TEXT_LIMITS.name) ?? '',
    note: Array.from(readBoundedString(value['note'], PSB_TEXT_LIMITS.name) ?? '')
      .slice(0, PSB_WORKSPACE_NOTE_MAX_CODE_POINTS).join(''),
    clientId: readIdentityString(value['clientId']) ?? '',
    clientName: readBoundedString(value['clientName'], PSB_TEXT_LIMITS.name) ?? '',
    clientOnline: readBoolean(value['clientOnline']),
    clientPlatform: readBoundedString(value['clientPlatform'], PSB_TEXT_LIMITS.code),
    state,
    templateKey: readIdentityString(value['templateKey']),
    templateTitle: readBoundedString(value['templateTitle'], PSB_TEXT_LIMITS.name),
    directoryName: readIdentityString(value['directoryName']),
    clientPath: readBoundedString(value['clientPath'], PSB_TEXT_LIMITS.url),
    ...readOptionalSyncFields(value),
    occupancy: readOccupancy(value['occupancy']),
    usable: readBoolean(value['usable']),
    unusableReason,
    sessionCount: readNumber(value['sessionCount']),
    webUrl: readBoundedString(value['webUrl'], PSB_TEXT_LIMITS.url),
    sessionsWebUrl: readBoundedString(value['sessionsWebUrl'], PSB_TEXT_LIMITS.url),
  };
}

export function parsePsbRemoteClient(value: unknown): PsbRemoteClient | null {
  if (!isRecord(value)) return null;
  const id = readIdentityString(value['id']);
  if (!id) return null;
  const capabilities = isRecord(value['capabilities']) ? value['capabilities'] : {};
  const agents = Array.isArray(value['agents'])
    ? value['agents'].flatMap((entry): PsbRemoteClientAgent[] => {
        if (!isRecord(entry) || !isPsbAgentKind(entry['kind'])) return [];
        return [
          {
            kind: entry['kind'],
            available: readBoolean(entry['available']),
            version: readBoundedString(entry['version'], PSB_TEXT_LIMITS.code),
          },
        ];
      })
    : [];
  return {
    id,
    name: readBoundedString(value['name'], PSB_TEXT_LIMITS.name) ?? '',
    online: readBoolean(value['online']),
    platform: readBoundedString(value['platform'], PSB_TEXT_LIMITS.code),
    capabilities: {
      workspace: readBoolean(capabilities['workspace']),
      agent: readBoolean(capabilities['agent']),
      streaming: readBoolean(capabilities['streaming']),
      exec: readBoolean(capabilities['exec']),
      windows: readBoolean(capabilities['windows']),
      ...(capabilities['codexExecServer'] !== undefined
        ? { codexExecServer: readBoolean(capabilities['codexExecServer']) }
        : {}),
    },
    agents,
  };
}

export function parsePsbProjectTemplate(value: unknown): PsbProjectTemplate | null {
  if (!isRecord(value)) return null;
  const key = readIdentityString(value['key']);
  if (!key) return null;
  return {
    key,
    title: readBoundedString(value['title'], PSB_TEXT_LIMITS.name) ?? key,
    description: readBoundedString(value['description'], PSB_TEXT_LIMITS.message),
    checkoutCount: readNumber(value['checkoutCount']) ?? 0,
  };
}

export function parsePsbRemoteSession(value: unknown): PsbRemoteSession | null {
  if (!isRecord(value)) return null;
  const id = readIdentityString(value['id']);
  const workspaceId = readIdentityString(value['workspaceId']);
  const remoteProjectId = readIdentityString(value['remoteProjectId']);
  if (!id || !workspaceId) return null;
  const agentKind = isPsbAgentKind(value['agentKind']) ? value['agentKind'] : null;
  const status = isPsbSessionStatus(value['status']) ? value['status'] : null;
  const createdBy = isRecord(value['createdBy']) ? value['createdBy'] : {};
  const source = createdBy['source'] === 'web' ? 'web' : 'cindy';
  return {
    id,
    workspaceId,
    ...(remoteProjectId ? { remoteProjectId } : {}),
    clientId: readIdentityString(value['clientId']) ?? '',
    title: readBoundedString(value['title'], PSB_TEXT_LIMITS.name),
    agentKind,
    status,
    statusMessage: readBoundedString(value['statusMessage'], PSB_TEXT_LIMITS.message),
    createdAt: readBoundedString(value['createdAt'], PSB_TEXT_LIMITS.code) ?? '',
    updatedAt: readBoundedString(value['updatedAt'], PSB_TEXT_LIMITS.code) ?? '',
    createdBy: {
      personId: readIdentityString(createdBy['personId']),
      personName: readBoundedString(createdBy['personName'], PSB_TEXT_LIMITS.name) ?? '',
      source,
    },
    webUrl: readBoundedString(value['webUrl'], PSB_TEXT_LIMITS.url),
  };
}

export function parsePsbSessionStreamStatus(value: unknown): PsbSessionStreamStatus {
  if (!isRecord(value)) {
    return {
      capability: false,
      active: false,
      width: null,
      height: null,
      fps: null,
      encoder: null,
      lastErrorZh: null,
      desktopSession: null,
      reasonCode: null,
    };
  }
  const desktopSession = value['desktopSession'];
  const reasonCode = value['reasonCode'];
  return {
    capability: readBoolean(value['capability']),
    active: readBoolean(value['active']),
    width: readNumber(value['width']),
    height: readNumber(value['height']),
    fps: readNumber(value['fps']),
    encoder: readBoundedString(value['encoder'], PSB_TEXT_LIMITS.code),
    lastErrorZh: readBoundedString(value['lastErrorZh'], PSB_TEXT_LIMITS.message),
    desktopSession: isPsbDesktopSessionState(desktopSession) ? desktopSession : null,
    reasonCode: isPsbStreamReasonCode(reasonCode) ? reasonCode : null,
  };
}

export function parsePsbWorkspaceStreamSubscription(
  value: unknown,
): PsbWorkspaceStreamSubscription | null {
  if (!isRecord(value)) return null;
  const sessionId = readIdentityString(value['sessionId']);
  if (!sessionId) return null;
  return {
    sessionId,
    streamPath: readBoundedString(value['streamPath'], PSB_TEXT_LIMITS.url),
    subscriberId: readIdentityString(value['subscriberId']),
    expiresAt: readBoundedString(value['expiresAt'], PSB_TEXT_LIMITS.code),
  };
}

export function readMekaWorkspaceStreamSubscribers(value: unknown): number | null {
  if (!isRecord(value) || !isRecord(value.stream)) return null;
  const subscribers = value.stream.subscribers;
  return typeof subscribers === 'number' && Number.isSafeInteger(subscribers) && subscribers >= 0
    ? subscribers
    : null;
}

export function readPsbWorkspaceAccessState(value: unknown): PsbWorkspaceAccessState | null {
  if (!isRecord(value)) return null;
  const nested = isRecord(value['access']) ? value['access']['state'] : undefined;
  for (const candidate of [value['state'], nested]) {
    if (isPsbWorkspaceAccessState(candidate)) return candidate;
  }
  return null;
}

export function parsePsbWorkspaceAccessStartResult(
  value: unknown,
): PsbWorkspaceAccessStartResult | null {
  if (!isRecord(value)) return null;
  const access = isRecord(value['access']) ? value['access'] : null;
  const accessSession = access !== null && isRecord(access['session']) ? access['session'] : null;
  const topSession = isRecord(value['session']) ? value['session'] : null;
  const sessionId =
    readIdentityString(value['sessionId']) ??
    (topSession === null ? null : readIdentityString(topSession['id'])) ??
    (accessSession === null ? null : readIdentityString(accessSession['id']));
  return {
    state: readPsbWorkspaceAccessState(value),
    sessionId,
    attached: readBoolean(value['attached']),
    access:
      access === null
        ? null
        : {
            state: isPsbWorkspaceAccessState(access['state']) ? access['state'] : null,
          },
  };
}

export interface PsbFailureFields {
  readonly code: string | null;
  readonly message: string;
  readonly details: unknown;
}

export function readPsbFailureFields(envelope: unknown): PsbFailureFields {
  if (isRecord(envelope)) {
    const nested = envelope['error'];
    if (isRecord(nested)) {
      return {
        code: readBoundedString(nested['code'], PSB_TEXT_LIMITS.code),
        message:
          readBoundedString(nested['message'], PSB_TEXT_LIMITS.message) ?? '',
        details: nested['details'],
      };
    }
    return {
      code: readBoundedString(envelope['code'], PSB_TEXT_LIMITS.code),
      message: readBoundedString(envelope['message'], PSB_TEXT_LIMITS.message) ?? '',
      details: envelope['details'],
    };
  }
  return { code: null, message: '', details: undefined };
}

export function readPsbFailureFieldsFromText(text: string): PsbFailureFields | null {
  if (text.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return readPsbFailureFields(parsed);
}

export function readPsbFailureDetailsCode(details: unknown): string | null {
  if (!isRecord(details)) return null;
  return readBoundedString(details['code'], PSB_TEXT_LIMITS.code);
}

export const PSB_GENERIC_OUTER_FAILURE_CODES: ReadonlySet<string> = new Set([
  PSB_ERROR_CODES.forbidden,
  'CONFLICT',
]);

export function resolvePsbFailureCode(fields: PsbFailureFields): string | null {
  const detailsCode = readPsbFailureDetailsCode(fields.details);
  if (detailsCode && psbFailureDescriptorForPsbCode(detailsCode) !== null) {
    const top = fields.code;
    if (
      top === null ||
      top === detailsCode ||
      PSB_GENERIC_OUTER_FAILURE_CODES.has(top) ||
      top.startsWith('HTTP_')
    ) {
      return detailsCode;
    }
  }
  return fields.code;
}

export const PSB_GUARD_FAILURE_CODES = [
  PSB_ERROR_CODES.workspaceNotOccupied,
  PSB_ERROR_CODES.occupiedByOther,
  PSB_ERROR_CODES.agentSessionActive,
  PSB_ERROR_CODES.tooManyTunnels,
] as const;

export type PsbGuardFailureCode = (typeof PSB_GUARD_FAILURE_CODES)[number];

export function isPsbGuardFailureCode(value: unknown): value is PsbGuardFailureCode {
  return (
    typeof value === 'string' && (PSB_GUARD_FAILURE_CODES as readonly string[]).includes(value)
  );
}

export interface PsbGuardFailurePromotion {
  readonly businessCode: PsbGuardFailureCode;
  readonly ipcCode: PsbIpcFailureCode;
  readonly failure: PsbRemoteFailure;
}

export function readPsbGuardFailurePromotion(
  fields: PsbFailureFields,
): PsbGuardFailurePromotion | null {
  const detailsCode = readPsbFailureDetailsCode(fields.details);
  if (!isPsbGuardFailureCode(detailsCode)) return null;
  const failure: PsbRemoteFailure = {
    code: detailsCode,
    messageKey: psbFailureMessageKeyForPsbCode(detailsCode) ?? PSB_FAILURE_UNKNOWN_MESSAGE_KEY,
    message: fields.message.trim() || null,
  };
  const ipcCode = psbIpcCodeForFailure(failure);
  if (!ipcCode) return null;
  return { businessCode: detailsCode, ipcCode, failure };
}

export interface PsbStreamCursorShape {
  readonly serial: number;
  readonly width: number;
  readonly height: number;
  readonly xhot: number;
  readonly yhot: number;
  readonly imageBase64: string;
  readonly name?: string;
}

export const PSB_STREAM_CURSOR_MAX_SIZE = 64;

export const PSB_STREAM_CURSOR_MAX_BASE64_LENGTH = 48 * 1024;

export const PSB_STREAM_CURSOR_TEXT_FRAME_TYPE = 'stream.cursor';

export const PSB_STREAM_CURSOR_MAX_NAME_LENGTH = 64;

const PSB_CURSOR_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function isCursorDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= PSB_STREAM_CURSOR_MAX_SIZE
  );
}

function readCursorShape(value: unknown): PsbStreamCursorShape | null {
  if (!isRecord(value)) return null;
  const serial = value['serial'];
  if (!isUint32(serial)) return null;
  const width = value['width'];
  const height = value['height'];
  if (!isCursorDimension(width) || !isCursorDimension(height)) return null;
  const xhot = value['xhot'];
  const yhot = value['yhot'];
  if (!isUint32(xhot) || !isUint32(yhot) || xhot >= width || yhot >= height) return null;
  const imageBase64 = value['imageBase64'];
  if (typeof imageBase64 !== 'string') return null;
  if (imageBase64.length === 0 || imageBase64.length > PSB_STREAM_CURSOR_MAX_BASE64_LENGTH) {
    return null;
  }
  if (imageBase64.length % 4 === 1 || !PSB_CURSOR_BASE64_PATTERN.test(imageBase64)) return null;
  const rawName = value['name'];
  const name =
    typeof rawName === 'string' && rawName.length > 0
      ? rawName.slice(0, PSB_STREAM_CURSOR_MAX_NAME_LENGTH)
      : undefined;
  return { serial, width, height, xhot, yhot, imageBase64, ...(name ? { name } : {}) };
}

export function parsePsbStreamCursorTextFrame(record: unknown): PsbStreamCursorShape | null {
  if (!isRecord(record)) return null;
  if (record['type'] !== PSB_STREAM_CURSOR_TEXT_FRAME_TYPE) return null;
  return readCursorShape(record);
}

export const PSB_STREAM_CURSOR_CSS_KEYWORDS: ReadonlySet<string> = new Set([
  'auto',
  'default',
  'none',
  'context-menu',
  'help',
  'pointer',
  'progress',
  'wait',
  'cell',
  'crosshair',
  'text',
  'vertical-text',
  'alias',
  'copy',
  'move',
  'no-drop',
  'not-allowed',
  'grab',
  'grabbing',
  'all-scroll',
  'col-resize',
  'row-resize',
  'n-resize',
  'e-resize',
  's-resize',
  'w-resize',
  'ne-resize',
  'nw-resize',
  'se-resize',
  'sw-resize',
  'ew-resize',
  'ns-resize',
  'nesw-resize',
  'nwse-resize',
  'zoom-in',
  'zoom-out',
]);

export const PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME: Readonly<Record<string, string>> = {
  xterm: 'text',
  text: 'text',
  vertical_text: 'vertical-text',
  default: 'default',
  left_ptr: 'default',
  arrow: 'default',
  top_left_arrow: 'default',
  hand1: 'pointer',
  hand2: 'pointer',
  pointer: 'pointer',
  pointing_hand: 'pointer',
  crosshair: 'crosshair',
  cross: 'crosshair',
  tcross: 'crosshair',
  cell: 'cell',
  left_side: 'ew-resize',
  right_side: 'ew-resize',
  sb_h_double_arrow: 'ew-resize',
  size_hor: 'ew-resize',
  top_side: 'ns-resize',
  bottom_side: 'ns-resize',
  sb_v_double_arrow: 'ns-resize',
  size_ver: 'ns-resize',
  top_left_corner: 'nwse-resize',
  bottom_right_corner: 'nwse-resize',
  fd_double_arrow: 'nwse-resize',
  size_fdiag: 'nwse-resize',
  top_right_corner: 'nesw-resize',
  bottom_left_corner: 'nesw-resize',
  bd_double_arrow: 'nesw-resize',
  size_bdiag: 'nesw-resize',
  up_arrow: 'n-resize',
  down_arrow: 's-resize',
  left_arrow: 'w-resize',
  right_arrow: 'e-resize',
  fleur: 'move',
  move: 'move',
  grabbing: 'grabbing',
  openhand: 'grab',
  grab: 'grab',
  not_allowed: 'not-allowed',
  forbidden: 'not-allowed',
  crossed_circle: 'not-allowed',
  no_drop: 'no-drop',
  help: 'help',
  question_arrow: 'help',
  whats_this: 'help',
  wait: 'wait',
  watch: 'wait',
  progress: 'progress',
  left_ptr_watch: 'progress',
  half_busy: 'progress',
  zoom_in: 'zoom-in',
  zoom_out: 'zoom-out',
  col_resize: 'col-resize',
  row_resize: 'row-resize',
  all_scroll: 'all-scroll',
  context_menu: 'context-menu',
  copy: 'copy',
  alias: 'alias',
  dnd_copy: 'copy',
  dnd_move: 'move',
  dnd_link: 'alias',
  dnd_no_drop: 'no-drop',
};

export const DEFAULT_PSB_STREAM_CURSOR_KEYWORD = 'default';

const PSB_CURSOR_KEYWORD_BY_X11_NAME_MAP: ReadonlyMap<string, string> = new Map(
  Object.entries(PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME),
);

export function psbStreamCursorName(shape: PsbStreamCursorShape): string | null {
  const name = shape.name;
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed === '' ? null : trimmed;
}

export function psbStreamCursorKeyword(shape: PsbStreamCursorShape): string | null {
  const valid = readCursorShape(shape);
  if (!valid) return null;
  const name = psbStreamCursorName(valid);
  if (name === null) return DEFAULT_PSB_STREAM_CURSOR_KEYWORD;
  const normalized = name.toLowerCase();
  if (PSB_STREAM_CURSOR_CSS_KEYWORDS.has(normalized)) return normalized;
  const aliased = normalized.replaceAll('-', '_').replaceAll(' ', '_');
  if (PSB_STREAM_CURSOR_CSS_KEYWORDS.has(aliased)) return aliased;
  return PSB_CURSOR_KEYWORD_BY_X11_NAME_MAP.get(aliased) ?? DEFAULT_PSB_STREAM_CURSOR_KEYWORD;
}

export interface PsbStreamCloseReasonDetails {
  readonly reasonCode: PsbStreamReasonCode | null;
  readonly desktopSession: PsbDesktopSessionState | null;
  readonly messageZh: string | null;
}

export const PSB_STREAM_CLOSE_REASON_DETAILS_SEPARATOR = '|';

export function parsePsbStreamCloseReason(
  reason: string,
): PsbStreamCloseReasonDetails | null {
  const trimmed = reason.trim();
  if (!trimmed.startsWith('{')) return null;
  const separator = trimmed.indexOf(PSB_STREAM_CLOSE_REASON_DETAILS_SEPARATOR);
  const jsonPart = separator < 0 ? trimmed : trimmed.slice(0, separator);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonPart);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const hasReasonCode = 'reasonCode' in parsed;
  const hasDesktopSession = 'desktopSession' in parsed;
  if (!hasReasonCode && !hasDesktopSession) return null;
  const tail = separator < 0 ? '' : trimmed.slice(separator + 1).trim();
  return {
    reasonCode: isPsbStreamReasonCode(parsed['reasonCode']) ? parsed['reasonCode'] : null,
    desktopSession: isPsbDesktopSessionState(parsed['desktopSession'])
      ? parsed['desktopSession']
      : null,
    messageZh: tail.length > 0 ? tail.slice(0, PSB_TEXT_LIMITS.message) : null,
  };
}

export type PsbWorkspaceTone = 'ok' | 'warn' | 'bad' | 'idle';

export type PsbWorkspaceLockState = 'none' | 'mine' | 'other';

export interface PsbWorkspaceHealth {
  readonly tone: PsbWorkspaceTone;
  readonly lock: PsbWorkspaceLockState;
  readonly canStartSession: boolean;
  readonly badgeKey: string;
}

export function psbWorkspaceLockState(
  occupancy: Pick<PsbWorkspaceOccupancy, 'occupied' | 'byMe'>,
): PsbWorkspaceLockState {
  if (!occupancy.occupied) return 'none';
  return occupancy.byMe ? 'mine' : 'other';
}

export function psbWorkspaceHealth(workspace: PsbWorkspaceWritabilityInput): PsbWorkspaceHealth {
  const lock = psbWorkspaceLockState(workspace.occupancy);
  const writable = psbWorkspaceWritable(workspace, { requireAgentRuntime: true });
  switch (writable.reason) {
    case 'agent-unsupported':
      return {
        tone: 'idle',
        lock,
        canStartSession: false,
        badgeKey: 'remoteWorkspace.badge.agentUnsupported',
      };
    case 'occupied-by-other':
      return { tone: 'warn', lock, canStartSession: false, badgeKey: 'remoteWorkspace.badge.occupied' };
    case 'client-offline':
      return { tone: 'bad', lock, canStartSession: false, badgeKey: 'remoteWorkspace.badge.offline' };
    case 'workspace-not-ready':
      return workspace.state === 'failed'
        ? { tone: 'bad', lock, canStartSession: false, badgeKey: 'remoteWorkspace.badge.failed' }
        : { tone: 'idle', lock, canStartSession: false, badgeKey: 'remoteWorkspace.badge.pending' };
    case null:
      return { tone: 'ok', lock, canStartSession: writable.ok, badgeKey: 'remoteWorkspace.badge.online' };
  }
}

export type PsbWorkspaceWritabilityReason =
  | 'occupied-by-other'
  | 'client-offline'
  | 'workspace-not-ready'
  | 'agent-unsupported';

export interface PsbWorkspaceWritability {
  readonly ok: boolean;
  readonly reason: PsbWorkspaceWritabilityReason | null;
  readonly ipcCode: PsbIpcFailureCode | null;
  readonly messageKey: string | null;
  readonly personName: string;
  readonly state: PsbWorkspaceState | null;
  readonly inputMessageKey: string | null;
}

export type PsbWorkspaceWritabilityInput = Pick<
  PsbRemoteWorkspace,
  'state' | 'clientOnline' | 'usable' | 'unusableReason'
> & {
  readonly occupancy: Pick<PsbWorkspaceOccupancy, 'occupied' | 'byMe' | 'personName'> &
    Partial<Pick<PsbWorkspaceOccupancy, 'personId' | 'occupiedAt'>>;
};

const PSB_WORKSPACE_WRITABLE_FAILURES: Record<
  PsbWorkspaceWritabilityReason,
  { readonly ipcCode: PsbIpcFailureCode; readonly messageKey: string; readonly inputMessageKey: string }
> = (() => {
  const failures = Object.fromEntries(
    Object.entries(PSB_FAILURE_DESCRIPTORS).flatMap(([ipcCode, rawDescriptor]) => {
      const descriptor = rawDescriptor as PsbFailureDescriptor;
      return descriptor.writableReason === undefined
        ? []
        : [[descriptor.writableReason, {
            ipcCode: ipcCode as PsbIpcFailureCode,
            messageKey: descriptor.messageKey,
            inputMessageKey: descriptor.inputMessageKey ?? descriptor.messageKey,
          }] as const];
    }),
  ) as Record<
    PsbWorkspaceWritabilityReason,
    { readonly ipcCode: PsbIpcFailureCode; readonly messageKey: string; readonly inputMessageKey: string }
  >;
  for (const reason of [
    'occupied-by-other',
    'client-offline',
    'workspace-not-ready',
    'agent-unsupported',
  ] as const) {
    if (!failures[reason]) throw new Error(`PSB writable failure has no descriptor: ${reason}`);
  }
  return failures;
})();

function psbUnwritable(
  reason: PsbWorkspaceWritabilityReason,
  input: PsbWorkspaceWritabilityInput,
): PsbWorkspaceWritability {
  const failure = PSB_WORKSPACE_WRITABLE_FAILURES[reason];
  return {
    ok: false,
    reason,
    ipcCode: failure.ipcCode,
    messageKey: failure.messageKey,
    personName: reason === 'occupied-by-other' ? input.occupancy.personName.trim() : '',
    state: input.state,
    inputMessageKey: failure.inputMessageKey,
  };
}

export function psbWorkspaceWritable(
  workspace: PsbWorkspaceWritabilityInput,
  options: { requireAgentRuntime?: boolean } = {},
): PsbWorkspaceWritability {
  const requireAgentRuntime = options.requireAgentRuntime ?? true;
  const reason = workspace.unusableReason;
  if (reason === 'agent-unsupported') {
    if (requireAgentRuntime) return psbUnwritable('agent-unsupported', workspace);
  } else if (reason === 'occupied-by-other') {
    return psbUnwritable('occupied-by-other', workspace);
  } else if (reason === 'client-offline') {
    return psbUnwritable('client-offline', workspace);
  } else if (reason === 'workspace-not-ready') {
    return psbUnwritable('workspace-not-ready', workspace);
  } else if (!workspace.usable && requireAgentRuntime) {
    return psbUnwritable('workspace-not-ready', workspace);
  }

  if (psbWorkspaceLockState(workspace.occupancy) === 'other') {
    return psbUnwritable('occupied-by-other', workspace);
  }
  if (!workspace.clientOnline) return psbUnwritable('client-offline', workspace);
  if (workspace.state !== 'ready') return psbUnwritable('workspace-not-ready', workspace);
  return {
    ok: true,
    reason: null,
    ipcCode: null,
    messageKey: null,
    personName: '',
    state: workspace.state,
    inputMessageKey: null,
  };
}

export function psbSessionInputAllowed(input: {
  readonly session: PsbRemoteSession;
  readonly workspace: PsbWorkspaceWritabilityInput;
}): { readonly allowed: boolean; readonly reason: string | null } {
  const writable = psbWorkspaceWritable(input.workspace, { requireAgentRuntime: false });
  return { allowed: writable.ok, reason: writable.inputMessageKey };
}

export const PSB_REMOTE_CHANNELS = {
  STATUS: 'psb-remote:status',
  LIST_WORKSPACES: 'psb-remote:list-workspaces',
  LIST_CLIENTS: 'psb-remote:list-clients',
  LIST_TEMPLATES: 'psb-remote:list-templates',
  CREATE_WORKSPACE: 'psb-remote:create-workspace',
  OCCUPY_WORKSPACE: 'psb-remote:occupy-workspace',
  UPDATE_WORKSPACE_NOTE: 'psb-remote:update-workspace-note',
  UNITY_PLAYMODE: 'psb-remote:unity-playmode',
  RELEASE_WORKSPACE: 'psb-remote:release-workspace',
  CREATE_SESSION: 'psb-remote:create-session',
  REFRESH_WORKSPACES: 'psb-remote:refresh-workspaces',
  SESSION_STATUS: 'psb-remote:session-status',
  STOP_SESSION: 'psb-remote:stop-session',
  OPEN_WEB_WORKSPACE: 'psb-remote:open-web-workspace',
  RELEASE_SESSION_WORKSPACE: 'psb-remote:release-session-workspace',
  PENDING_RELEASES_GET: 'psb-remote:pending-releases:get',
  PENDING_RELEASES_RETRY: 'psb-remote:pending-releases:retry',
  PENDING_RELEASES_CHANGED: 'psb-remote:pending-releases-changed',
  WORKSPACE_CHANGED: 'psb-remote:workspace-changed',
  WORKSPACE_VCS_NOTICE: 'psb-remote:workspace-vcs-notice',
  WORKSPACE_VCS_NOTICE_GET: 'psb-remote:workspace-vcs-notice:get',
  WORKSPACE_VCS_ACTION: 'psb-remote:workspace-vcs-action',
  SESSIONS_REBOUND: 'psb-remote:sessions-rebound',
} as const;

export interface PsbRemoteStatus {
  readonly ready: boolean;
  readonly reasonKey: string | null;
  readonly host: string;
  readonly testHost: boolean;
}

export interface PsbRemoteFailure {
  readonly code: string;
  readonly messageKey: string;
  readonly message: string | null;
  readonly details?: unknown;
  readonly vcs?: WorkspaceVcsNotice;
  readonly streamAccessState?: PsbWorkspaceAccessState | null;
}

export interface PsbStreamAccessFailureCopy {
  readonly state: PsbStreamAccessFailureState;
  readonly messageKey: string;
  readonly offerOpenWeb: boolean;
  readonly retryOnce: boolean;
}

export function psbStreamAccessFailureCopyForIpcCode(
  code: string,
): PsbStreamAccessFailureCopy | null {
  const descriptor = psbFailureDescriptorForIpcCode(code);
  if (!descriptor || descriptor.state === null) return null;
  return {
    state: descriptor.state,
    messageKey: descriptor.messageKey,
    offerOpenWeb: descriptor.nextStep === 'open-web-access',
    retryOnce: descriptor.nextStep === 'wait',
  };
}

export function psbNoRunningSessionIpcCode(
  state: PsbWorkspaceAccessState | null | undefined,
): PsbDescribedIpcCode {
  if (state === 'starting') return psbStreamAccessIpcCode('starting');
  if (state === 'stopping') return psbStreamAccessIpcCode('stopping');
  return psbStreamAccessIpcCode('none');
}

export interface PsbListWorkspacesResult {
  readonly workspaces: readonly PsbRemoteWorkspace[];
}

export interface PsbListClientsResult {
  readonly clients: readonly PsbRemoteClient[];
}

export interface PsbListTemplatesResult {
  readonly templates: readonly PsbProjectTemplate[];
}

export interface PsbCreateWorkspaceRequest {
  readonly clientId: string;
  readonly templateKey: string;
  readonly title?: string;
}

export interface PsbCreateWorkspaceResult {
  readonly workspace: PsbRemoteWorkspace;
}

export interface PsbWorkspaceRefRequest {
  readonly workspaceId: string;
  readonly note?: string;
  readonly localSessionId?: string | null;
}

export interface PsbOccupyWorkspaceResult {
  readonly workspace: PsbRemoteWorkspace;
}

export interface PsbWorkspaceNoteUpdateRequest {
  readonly workspaceId: string;
  readonly note: string;
}

export type PsbWorkspaceNoteUpdateResult =
  | { readonly kind: 'updated'; readonly workspace: PsbRemoteWorkspace }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'rejected'; readonly reason:
      | 'forbidden' | 'not-occupied' | 'invalid' | 'unavailable' };

export const PSB_UNITY_PLAYMODE_ACTIONS = ['status', 'start', 'stop'] as const;
export type PsbUnityPlaymodeAction = (typeof PSB_UNITY_PLAYMODE_ACTIONS)[number];

export const PSB_UNITY_PLAYMODE_STATES = [
  'started',
  'stopped',
  'already-playing',
  'already-stopped',
  'playing',
  'not-playing',
  'editor-not-running',
  'editor-not-ready',
  'command-missing',
  'timeout',
  'cancelled',
  'unsupported-client',
  'error',
] as const;
export type PsbUnityPlaymodeState = (typeof PSB_UNITY_PLAYMODE_STATES)[number];

export interface PsbWorkspaceUnityPlaymodeRequest {
  readonly workspaceId: string;
  readonly action: PsbUnityPlaymodeAction;
}

export interface PsbWorkspaceUnityPlaymodeView {
  readonly workspaceId: string;
  readonly operationId: string | null;
  readonly action: PsbUnityPlaymodeAction;
  readonly state: PsbUnityPlaymodeState;
  readonly isPlaying: boolean | null;
  readonly projectPath: string | null;
  readonly reasonZh: string;
  readonly durationMs: number;
  readonly changed: boolean;
  readonly reportedAt: number;
}

export interface PsbWorkspaceUnityPlaymodeResult {
  readonly kind: 'completed' | 'unsupported' | 'rejected' | 'unavailable';
  readonly workspaceId: string;
  readonly action: PsbUnityPlaymodeAction;
  readonly state: PsbUnityPlaymodeState | null;
  readonly isPlaying: boolean | null;
  readonly projectPath: string | null;
  readonly reasonZh: string | null;
  readonly durationMs: number | null;
  readonly changed: boolean | null;
  readonly operationId: string | null;
  readonly reportedAt: number | null;
  readonly failureCode: string | null;
}

function isPsbUnityPlaymodeAction(value: unknown): value is PsbUnityPlaymodeAction {
  return typeof value === 'string' && (PSB_UNITY_PLAYMODE_ACTIONS as readonly string[]).includes(value);
}

function isPsbUnityPlaymodeState(value: unknown): value is PsbUnityPlaymodeState {
  return typeof value === 'string' && (PSB_UNITY_PLAYMODE_STATES as readonly string[]).includes(value);
}

export function parsePsbWorkspaceUnityPlaymodeView(
  value: unknown,
): PsbWorkspaceUnityPlaymodeView | null {
  if (!isRecord(value)) return null;
  const workspaceId = readIdentityString(value['workspaceId']);
  if (!workspaceId || !isPsbUnityPlaymodeAction(value['action'])) return null;
  if (!isPsbUnityPlaymodeState(value['state'])) return null;
  const isPlaying = value['isPlaying'];
  if (isPlaying !== null && typeof isPlaying !== 'boolean') return null;
  const projectPath = value['projectPath'];
  if (projectPath !== null && (typeof projectPath !== 'string' ||
      projectPath.length > PSB_TEXT_LIMITS.url || projectPath.trim() === '')) return null;
  const reasonZh = readBoundedString(value['reasonZh'], PSB_TEXT_LIMITS.name);
  if (reasonZh === null || !Number.isFinite(value['durationMs']) ||
      typeof value['durationMs'] !== 'number' || value['durationMs'] < 0 ||
      typeof value['changed'] !== 'boolean') return null;
  const operationId = value['operationId'];
  if (operationId !== null && (typeof operationId !== 'string' || operationId.length > 64)) return null;
  if (typeof value['reportedAt'] !== 'number' || !Number.isFinite(value['reportedAt'])) return null;
  return {
    workspaceId,
    operationId: operationId as string | null,
    action: value['action'],
    state: value['state'],
    isPlaying: isPlaying as boolean | null,
    projectPath: projectPath as string | null,
    reasonZh,
    durationMs: value['durationMs'],
    changed: value['changed'],
    reportedAt: value['reportedAt'],
  };
}

export const PSB_SESSION_PURPOSES = ['agent', 'internal'] as const;

export type PsbSessionPurpose = (typeof PSB_SESSION_PURPOSES)[number];

export interface PsbCreateSessionRequest {
  readonly workspaceId: string;
  readonly agentKind: PsbAgentKind;
  readonly title?: string;
  readonly clientRequestId: string;
  readonly purpose?: PsbSessionPurpose;
  readonly providerId?: string;
  readonly model?: string;
}

export interface PsbCreateSessionResult {
  readonly session: PsbRemoteSession;
  readonly workspace: PsbRemoteWorkspace;
}

export interface PsbSessionStatusResult {
  readonly session: PsbRemoteSession;
  readonly workspace: PsbRemoteWorkspace;
}

export interface PsbStreamCloseDetail {
  readonly reasonCode: PsbStreamReasonCode | null;
  readonly desktopSession: PsbDesktopSessionState | null;
  readonly messageZh: string | null;
}

export type PsbStreamEvent =
  | { readonly type: 'frame'; readonly sessionId: string; readonly payload: ArrayBuffer }
  | { readonly type: 'status'; readonly sessionId: string; readonly status: PsbSessionStreamStatus }
  | {
      readonly type: 'cursor';
      readonly sessionId: string;
      readonly cursor: PsbStreamCursorShape;
    }
  | {
      readonly type: 'closed';
      readonly sessionId: string;
      readonly reason: string | null;
      readonly detail?: PsbStreamCloseDetail;
    }
  | { readonly type: 'error'; readonly sessionId: string; readonly failure: PsbRemoteFailure };

export interface PsbWorkspaceChangedEvent {
  readonly workspaceId: string;
  readonly workspace: PsbRemoteWorkspace | null;
}

export interface PsbSessionsReboundEvent {
  readonly localSessionId: string;
  readonly previousRemoteHostId: string;
  readonly remoteHostId: string;
}

export const PSB_SESSION_RELEASE_REASONS = [
  'session-archived',
  'session-deleted',
  'session-stopped',
  'app-quit',
] as const;

export type PsbSessionReleaseReason = (typeof PSB_SESSION_RELEASE_REASONS)[number];

export interface PsbSessionWorkspaceReleaseRequest {
  readonly sessionId: string;
  readonly remoteHostId: string | null;
  readonly reason: PsbSessionReleaseReason;
}

export interface PsbSessionWorkspaceReleaseResult {
  readonly ok: boolean;
  readonly released: boolean;
  readonly reason: 'not-psb' | 'not-wired' | 'not-held' | 'released' | 'retained' | 'workspace-in-use';
  readonly failureCode: string | null;
  readonly message: string | null;
}

export interface PsbPendingWorkspaceReleaseInfo {
  readonly key: string;
  readonly psbSessionId: string;
  readonly remoteHostId: string;
  readonly workspaceId: string | null;
  readonly reason: PsbSessionReleaseReason;
  readonly attempt: number;
  readonly lastError: string;
  readonly failureCode: string | null;
  readonly updatedAt: number;
}

export interface PsbPendingWorkspaceReleasesResult {
  readonly releases: readonly PsbPendingWorkspaceReleaseInfo[];
}

export interface PsbPendingWorkspaceReleasesRetryResult extends PsbPendingWorkspaceReleasesResult {
  readonly attempted: number;
  readonly released: number;
  readonly failed: number;
}

export const PSB_IPC_FAILURE_CODE_PREFIX = 'PSB_';

export const PSB_LOCAL_DIAGNOSTIC_CODES = {
  protocol: 'PSB_PROTOCOL',
  unknown: 'PSB_UNKNOWN',
  authLoop: 'PSB_AUTH_LOOP',
} as const;

export const PSB_FAILURE_UNKNOWN_MESSAGE_KEY = 'remoteWorkspace.error.unknown';

export const PSB_IPC_FAILURE_MESSAGE_KEYS: Readonly<Record<PsbDescribedIpcCode, string>> =
  Object.fromEntries(
    Object.entries(PSB_FAILURE_DESCRIPTORS).map(([ipcCode, descriptor]) => [
      ipcCode,
      descriptor.messageKey,
    ]),
  ) as Readonly<Record<PsbDescribedIpcCode, string>>;

export type PsbIpcFailureCode = PsbDescribedIpcCode;

export function psbIpcCodeForFailure(failure: PsbRemoteFailure): PsbIpcFailureCode | null {
  const vcsIpcCode = vcsIpcCodeForPsbCode(failure.code);
  if (vcsIpcCode) return vcsIpcCode;
  const discriminated = PSB_FAILURE_ENTRY_BY_PSB_CODE_AND_MESSAGE_KEY
    .get(failure.code)
    ?.get(failure.messageKey);
  if (discriminated) return discriminated.ipcCode;
  const byIpcCode = PSB_FAILURE_ENTRY_BY_IPC_CODE.get(failure.code);
  if (byIpcCode) return psbIpcCodeForEntry(byIpcCode, failure);
  const byPsbCode = PSB_FAILURE_ENTRY_BY_PSB_CODE.get(failure.code);
  if (!byPsbCode) return null;
  return psbIpcCodeForEntry(byPsbCode, failure);
}

function psbIpcCodeForEntry(
  entry: PsbFailureEntry,
  failure: PsbRemoteFailure,
): PsbIpcFailureCode {
  return entry.descriptor.state === null
    ? entry.ipcCode
    : psbNoRunningSessionIpcCode(failure.streamAccessState);
}

export function psbFailureMessageKeyForIpcCode(code: string): string | null {
  return psbFailureDescriptorForIpcCode(code)?.messageKey ?? null;
}

const PSB_IPC_BANNER_MESSAGE_KEY_OVERRIDES: Readonly<Record<string, string>> = {
  PSB_WORKSPACE_OCCUPIED_BY_OTHER: 'remoteWorkspace.error.workspaceOccupied',
};

export function psbBannerMessageKeyForIpcCode(code: string): string | null {
  if (Object.hasOwn(PSB_IPC_BANNER_MESSAGE_KEY_OVERRIDES, code)) {
    return PSB_IPC_BANNER_MESSAGE_KEY_OVERRIDES[code] ?? null;
  }
  return psbFailureMessageKeyForIpcCode(code);
}

export function psbRemoteFailureFromIpcError(error: unknown): PsbRemoteFailure | null {
  const ipcError = extractIpcError(error);
  if (!ipcError) return null;
  const messageKey = psbFailureMessageKeyForIpcCode(ipcError.code);
  if (!messageKey) return null;
  const message = ipcError.message.trim();
  return {
    code: ipcError.code,
    messageKey,
    message: message.length > 0 ? message : null,
  };
}
