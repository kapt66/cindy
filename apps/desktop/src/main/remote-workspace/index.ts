import type { AuthState } from '../authManager.js';
import { getAuthState } from '../authManager.js';
import { activeOwnerScopeKey, getDataOwnerLifetime, isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { createLogger } from '../logger.js';
import { createOutboundHttpAgent, outboundFetch } from '../maker-host/outbound-fetch.desktop.js';

import type {
  PsbCreateSessionRequest,
  PsbCreateSessionResult,
  PsbCreateWorkspaceRequest,
  PsbProjectTemplate,
  PsbRemoteClient,
  PsbRemoteSession,
  PsbRemoteStatus,
  PsbRemoteWorkspace,
  PsbWorkspaceIsolationMode,
  PsbWorkspaceNoteUpdateRequest,
  PsbWorkspaceNoteUpdateResult,
  PsbWorkspaceP4FileActionRequest,
  PsbWorkspaceP4FileActionResult,
  PsbWorkspaceP4QueryRequest,
  PsbWorkspaceP4QueryResult,
  PsbWorkspaceSyncRequest,
  PsbWorkspaceSyncResult,
  PsbWorkspaceUnityPlaymodeRequest,
  PsbWorkspaceUnityPlaymodeResult,
  PsbSessionStatusResult,
  PsbSessionStreamStatus,
  PsbStreamEvent,
  PsbWorkspaceChangedEvent,
  PsbWorkspaceStreamSubscription,
} from '../../shared/psb-remote-workspace.js';
import type {
  PsbRunWorkspaceVcsActionResponse,
  WorkspaceVcsActionKind,
  WorkspaceVcsNotice,
  WorkspaceVcsOperation,
} from '../../shared/psb-workspace-vcs.js';
import { workspaceVcsActionIsIrreversible } from '../../shared/psb-workspace-vcs.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import {
  createPsbApi,
  PsbClientError,
  readWorkspaceVcsOperationId,
  readWorkspaceWebUrl,
} from './psbClient.js';
import type { MekaTransferAttempts, PsbApi, PsbWorkspaceAccessEnsureOutcome } from './psbClient.js';
import type {
  MekaWorkspaceTransferCandidates,
  MekaWorkspaceTransferRequest,
  MekaWorkspaceTransferResult,
} from '../../shared/psb-workspace-admin.js';
import {
  getPsbConnectionToken,
  invalidatePsbConnectionToken,
  resolvePsbConnectionIdentity,
  type PsbConnectionTokenPort,
} from './psbAuth.js';
import { resolvePsbEndpoint } from './psbEndpoint.js';
import { createMekaTaskClient, type MekaTaskClient } from './mekaTaskClient.js';
import { createMekaTaskStream, type MekaTaskStream } from './mekaTaskStream.js';
import {
  broadcastPsbWorkspaceChanged,
  broadcastPsbWorkspaceVcsNotice,
} from './push.js';
import { recordPsbSessionWorkspace, recordPsbWorkspaceSeen } from './adminRecentRuntime.js';
import { clearPendingWorkspaceReleases } from '../maker-host/psb-workspace-session-release.js';
import { createPsbStreamViewer } from './streamViewer.js';
import type { MekaVcsRequest, MekaVcsResult } from '../../shared/meka-workspace-vcs.js';
import type {
  PsbWorkspaceServerActionInput,
  PsbWorkspaceServerActionResult,
  PsbWorkspaceServerOperationViewResult,
  PsbWorkspaceServerStatusResult,
  MekaWorkspaceServerLogsRequest,
  MekaWorkspaceServerLogsResult,
} from '../../shared/psb-workspace-server.js';
import { createPsbRemoteProjectClient, type PsbRemoteProjectClient } from './projectClient.js';
import type { MekaWorkspaceReleaseBridge } from '../../shared/meka-workspace-release.js';
import {
  createWorkspaceVcsNoticeCache,
  sanitizeWorkspaceVcsNotice,
} from './vcsNotice.js';
import {
  createPsbWorkspaceLock,
  psbWorkspaceLockFailure,
  type PsbWorkspaceLockEnsureSessionOptions,
  type PsbWorkspaceLockResult,
} from './workspaceLock.js';

interface PsbServiceLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbRemoteServiceDeps {
  mekaTransferAttempts?: MekaTransferAttempts;
  getAuthState(): AuthState;
  getConnectionTokenProvider(): PsbConnectionTokenPort;
  fetch(input: string, init: RequestInit): Promise<Response>;
  createHttpAgent(url: string): Promise<unknown>;
  logger: PsbServiceLogger;
  emitWorkspaceChanged(event: PsbWorkspaceChangedEvent): void;
  emitWorkspaceVcsNotice(event: {
    workspaceId: string;
    operation: WorkspaceVcsOperation;
    notice: WorkspaceVcsNotice | null;
  }): void;
}

export interface PsbWorkspaceContext {
  readonly workspaceId: string;
  readonly isolationMode?: PsbWorkspaceIsolationMode;
  readonly ephemeral?: boolean;
}

function toPsbWorkspaceContext(workspace: PsbRemoteWorkspace): PsbWorkspaceContext {
  return {
    workspaceId: workspace.id,
    ...(workspace.isolationMode === undefined ? {} : { isolationMode: workspace.isolationMode }),
    ...(workspace.ephemeral === undefined ? {} : { ephemeral: workspace.ephemeral }),
  };
}

export interface PsbRemoteService {
  sessionTarget: PsbApi['getSessionTarget'];
  readonly remoteProjects: PsbRemoteProjectClient;
  readonly mekaTaskClient: MekaTaskClient;
  readonly mekaTaskStream: MekaTaskStream;
  mekaWorkspaceTransferRecipients(workspaceId: string, mekaReconcile?: boolean): Promise<MekaWorkspaceTransferCandidates>;
  mekaTransferWorkspace(input: MekaWorkspaceTransferRequest): Promise<MekaWorkspaceTransferResult>;
  status(): PsbRemoteStatus;
  listWorkspaces(input?: { clientId?: string; readyOnly?: boolean }): Promise<PsbRemoteWorkspace[]>;
  listClients(): Promise<PsbRemoteClient[]>;
  listProjectTemplates(): Promise<PsbProjectTemplate[]>;
  createWorkspace(input: PsbCreateWorkspaceRequest): Promise<PsbRemoteWorkspace>;
  occupyWorkspace(workspaceId: string, note?: string): Promise<PsbRemoteWorkspace>;
  releaseWorkspace(workspaceId: string): Promise<PsbRemoteWorkspace>;
  updateWorkspaceNote(input: PsbWorkspaceNoteUpdateRequest): Promise<PsbWorkspaceNoteUpdateResult>;
  unityPlaymode(input: PsbWorkspaceUnityPlaymodeRequest): Promise<PsbWorkspaceUnityPlaymodeResult>;
  readMekaWorkspaceRelease: MekaWorkspaceReleaseBridge['readMekaWorkspaceRelease'];
  releaseMekaWorkspaceWithTeardown: MekaWorkspaceReleaseBridge['releaseMekaWorkspaceWithTeardown'];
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
  readPsbWorkspaceContext(psbSessionId: string): PsbWorkspaceContext | null;
  resolvePsbWorkspaceContext(psbSessionId: string): Promise<PsbWorkspaceContext | null>;
  workspaceServerStatus(workspaceId: string): Promise<PsbWorkspaceServerStatusResult>;
  mekaWorkspaceServerLogs(input: MekaWorkspaceServerLogsRequest, signal?: AbortSignal): Promise<MekaWorkspaceServerLogsResult>;
  workspaceServerAction(input: PsbWorkspaceServerActionInput): Promise<PsbWorkspaceServerActionResult>;
  workspaceServerOperation(input: {
    workspaceId: string;
    operationId: string;
  }): Promise<PsbWorkspaceServerOperationViewResult>;
  readWorkspaceVcsNotice(workspaceId: string): WorkspaceVcsNotice | null;
  runWorkspaceVcsAction(input: {
    workspaceId: string;
    kind: WorkspaceVcsActionKind;
    confirm?: boolean;
  }): Promise<PsbRunWorkspaceVcsActionResponse>;
  ensureWorkspaceLocked(
    workspaceId: string,
    options?: { allowAutoOccupy?: boolean },
  ): Promise<void>;
  ensureWorkspaceLockedForSession(
    psbSessionId: string,
    options?: PsbWorkspaceLockEnsureSessionOptions,
  ): Promise<void>;
  createSession(input: PsbCreateSessionRequest): Promise<PsbCreateSessionResult>;
  subscribeWorkspaceStream(workspaceId: string): Promise<PsbWorkspaceStreamSubscription>;
  ensureWorkspaceAccess(workspaceId: string): Promise<PsbWorkspaceAccessEnsureOutcome>;
  readMekaWorkspaceViewerCount(workspaceId: string): Promise<number | null>;
  listSessions(workspaceId: string): Promise<PsbRemoteSession[]>;
  sessionStatus(sessionId: string, onMekaWorkspaceList?: (rows: readonly PsbRemoteWorkspace[]) => void): Promise<PsbSessionStatusResult>;
  stopSession(sessionId: string): Promise<void>;
  resolveWorkspaceWebUrl(workspaceId: string): Promise<string | null>;
  getStreamStatus(sessionId: string): Promise<PsbSessionStreamStatus>;
  startStream(sessionId: string): Promise<PsbSessionStreamStatus>;
  stopStream(sessionId: string): Promise<void>;
  sendStreamInput(sessionId: string, event: Record<string, unknown>): Promise<void>;
  onStreamEvent(listener: (event: PsbStreamEvent) => void): () => void;
  dispose(): void;
}

function emitWorkspaceSnapshot(
  deps: PsbRemoteServiceDeps,
  workspace: PsbRemoteWorkspace | null,
): void {
  if (!workspace) return;
  deps.emitWorkspaceChanged({ workspaceId: workspace.id, workspace });
}

export function createPsbRemoteService(deps: PsbRemoteServiceDeps): PsbRemoteService {
  const tokens: PsbConnectionTokenPort = {
    getToken: (input) => deps.getConnectionTokenProvider().getToken(input),
    invalidate: (input) => {
      deps.getConnectionTokenProvider().invalidate(input);
    },
  };

  const mekaAuthDeps = { getAuthState: deps.getAuthState, tokens };
  let mekaTasksDisposed = false;
  const mekaTaskDeps = {
    getScope() {
      if (mekaTasksDisposed || isAppSessionBoundaryPending()) return null;
      const auth = resolvePsbConnectionIdentity(deps.getAuthState());
      return auth.kind === 'ready'
        ? JSON.stringify([activeOwnerScopeKey(), resolvePsbEndpoint().origin, auth.identity.orgSlug, auth.identity.membershipId])
        : null;
    },
    getToken: () => getPsbConnectionToken(mekaAuthDeps),
    invalidateToken: () => invalidatePsbConnectionToken(mekaAuthDeps),
  };
  const mekaTaskClient = createMekaTaskClient({
    ...mekaTaskDeps, fetch: deps.fetch, prepareMekaDispatch: (input) => api.prepareMekaDispatch(input),
  });
  const mekaTaskStream = createMekaTaskStream({
    ...mekaTaskDeps,
    createHttpAgent: deps.createHttpAgent,
    getTaskLogs: mekaTaskClient.getTaskLogs,
  });
  const workspaceContextsBySession = new Map<string, PsbWorkspaceContext>();
  const workspaceContextInFlight = new Map<string, Promise<PsbWorkspaceContext | null>>();
  let contextGeneration = 0;

  function recordWorkspaceContext(
    psbSessionId: string,
    workspace: PsbRemoteWorkspace,
    expectedGeneration: number,
  ): void {
    if (expectedGeneration !== contextGeneration) return;
    const id = psbSessionId.trim();
    if (!id) return;
    workspaceContextsBySession.set(id, toPsbWorkspaceContext(workspace));
  }

  function updateContextsFromWorkspaces(
    rows: readonly PsbRemoteWorkspace[],
    expectedGeneration: number,
  ): void {
    if (expectedGeneration !== contextGeneration || rows.length === 0) return;
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const [sessionId, existing] of workspaceContextsBySession) {
      const fresh = byId.get(existing.workspaceId);
      if (fresh) workspaceContextsBySession.set(sessionId, toPsbWorkspaceContext(fresh));
    }
  }

  function clearWorkspaceContexts(): void {
    contextGeneration += 1;
    workspaceContextsBySession.clear();
    workspaceContextInFlight.clear();
  }

  const vcsNotices = createWorkspaceVcsNoticeCache();

  const mekaStopTaskInvalidation = onAppSessionInvalidated(() => {
    clearWorkspaceContexts();
    vcsNotices.clearAll();
    mekaTaskStream.dispose();
  });

  const api: PsbApi = createPsbApi({
    fetch: deps.fetch,
    mekaTransferAttempts: deps.mekaTransferAttempts,
    getAuthState: deps.getAuthState,
    tokens,
    logger: deps.logger,
  });
  const captureProjectScope = () => {
    const scope = mekaTaskDeps.getScope();
    const lifetime = getDataOwnerLifetime();
    const canSend = () => scope !== null && scope === mekaTaskDeps.getScope() && lifetime === getDataOwnerLifetime();
    if (!scope) throw createIpcError('PSB_AUTH_REQUIRED', 'Sign in to use remote projects');
    return canSend;
  };
  const remoteProjects = createPsbRemoteProjectClient(async input => {
    const canSend = captureProjectScope();
    const result = await api.remoteProjectRequest({ ...input, canSend });
    if (!canSend()) throw createIpcError('PRECONDITION_FAILED', 'PSB identity changed');
    return result;
  }, (path, signal) => api.streamRemoteProjectArtifact(path, signal, captureProjectScope()));

  const streamListeners = new Set<(event: PsbStreamEvent) => void>();

  function clearWorkspaceVcsNotice(workspaceId: string): void {
    const entry = vcsNotices.readEntry(workspaceId);
    if (!vcsNotices.clear(workspaceId)) return;
    deps.emitWorkspaceVcsNotice({
      workspaceId,
      operation: entry?.operation ?? 'ensure',
      notice: null,
    });
  }

  function rememberWorkspaceVcsAdvisory(
    workspaceId: string,
    raw: WorkspaceVcsNotice | null | undefined,
    operation: WorkspaceVcsOperation,
  ): void {
    if (!raw) return;
    const notice = sanitizeWorkspaceVcsNotice(workspaceId, raw, operation);
    if (!notice || !notice.dirty) return;
    if (!vcsNotices.remember(workspaceId, { ...notice, advisory: true }, operation)) return;
    deps.logger.info('psb workspace vcs advisory received', {
      workspaceId,
      operation,
      code: notice.code,
    });
    deps.emitWorkspaceVcsNotice({ workspaceId, operation, notice: { ...notice, advisory: true } });
  }

  function captureWorkspaceVcsFailure(
    error: unknown,
    workspaceId: string,
    operation: WorkspaceVcsOperation,
  ): void {
    if (!(error instanceof PsbClientError) || !error.failure.vcs) return;
    const notice = sanitizeWorkspaceVcsNotice(workspaceId, error.failure.vcs, operation);
    if (!notice) {
      deps.logger.warn('psb workspace vcs notice failed validation; not cached', {
        workspaceId,
        code: error.failure.code,
      });
      return;
    }
    if (!vcsNotices.remember(workspaceId, notice, operation)) return;
    deps.emitWorkspaceVcsNotice({ workspaceId, operation, notice });
  }

  async function occupyWithVcsNotice(
    workspaceId: string,
    note: string | undefined,
    operation: WorkspaceVcsOperation,
  ): Promise<PsbRemoteWorkspace> {
    try {
      const outcome = await api.occupyWorkspace(workspaceId, note);
      if (outcome.vcs) rememberWorkspaceVcsAdvisory(workspaceId, outcome.vcs, operation);
      else clearWorkspaceVcsNotice(workspaceId);
      return outcome.workspace;
    } catch (error) {
      captureWorkspaceVcsFailure(error, workspaceId, operation);
      throw error;
    }
  }

  const workspaceLock = createPsbWorkspaceLock({
    listWorkspaces: () => api.listWorkspaces(),
    occupyWorkspace: async (workspaceId) => {
      const workspace = await occupyWithVcsNotice(workspaceId, undefined, 'ensure');
      return { workspace, vcs: null };
    },
    readSession: (psbSessionId) => api.getSessionTarget(psbSessionId),
    logger: deps.logger,
  });

  function throwIfWorkspaceLockFailed(result: PsbWorkspaceLockResult): void {
    const failure = psbWorkspaceLockFailure(result);
    if (failure) throw failure;
  }

  async function ensureWorkspaceLocked(
    workspaceId: string,
    options?: { allowAutoOccupy?: boolean },
  ): Promise<void> {
    throwIfWorkspaceLockFailed(
      await workspaceLock.ensure(workspaceId, {
        allowAutoOccupy: options?.allowAutoOccupy === true,
      }),
    );
  }

  async function ensureWorkspaceLockedForSession(
    psbSessionId: string,
    options?: PsbWorkspaceLockEnsureSessionOptions,
  ): Promise<void> {
    throwIfWorkspaceLockFailed(
      await workspaceLock.ensureForSession(psbSessionId, {
        requireAuthoritative: options?.requireAuthoritative === true,
        allowAutoOccupy: options?.allowAutoOccupy === true,
      }),
    );
  }

  const viewer = createPsbStreamViewer({
    getToken: () => getPsbConnectionToken({ getAuthState: deps.getAuthState, tokens }),
    fetchStatus: (sessionId) => api.getStreamStatus(sessionId),
    createHttpAgent: (url) => deps.createHttpAgent(url),
    emit: (event) => {
      for (const listener of streamListeners) {
        try {
          listener(event);
        } catch {
        }
      }
    },
    logger: deps.logger,
  });

  return {
    remoteProjects,
    async sessionTarget(sessionId) {
      const gen = contextGeneration;
      const result = await api.getSessionTarget(sessionId);
      if (result.workspace) recordWorkspaceContext(result.session.id, result.workspace, gen);
      return result;
    },
    status() {
      const endpoint = resolvePsbEndpoint();
      const resolution = resolvePsbConnectionIdentity(deps.getAuthState());
      if (resolution.kind !== 'ready') {
        return {
          ready: false,
          reasonKey: resolution.reasonKey,
          host: endpoint.host,
          testHost: endpoint.testHost,
        };
      }
      return { ready: true, reasonKey: null, host: endpoint.host, testHost: endpoint.testHost };
    },

    async listWorkspaces(input) {
      const gen = contextGeneration;
      const rows = await api.listWorkspaces(input);
      updateContextsFromWorkspaces(rows, gen);
      return rows;
    },
    listClients: () => api.listClients(),
    listProjectTemplates: () => api.listProjectTemplates(),

    async createWorkspace(input) {
      const workspace = await api.createWorkspace(input);
      emitWorkspaceSnapshot(deps, workspace);
      return workspace;
    },

    async occupyWorkspace(workspaceId, note) {
      const workspace = await occupyWithVcsNotice(workspaceId, note, 'occupy');
      workspaceLock.invalidate(workspaceId);
      emitWorkspaceSnapshot(deps, workspace);
      recordPsbWorkspaceSeen(workspace);
      return workspace;
    },

    async updateWorkspaceNote(input) {
      const result = await api.updateWorkspaceNote(input);
      if (result.kind === 'updated') {
        emitWorkspaceSnapshot(deps, result.workspace);
        recordPsbWorkspaceSeen(result.workspace);
      }
      return result;
    },

    async unityPlaymode(input) {
      return api.unityPlaymode(input);
    },

    async releaseWorkspace(workspaceId) {
      try {
        const workspace = await api.releaseWorkspace(workspaceId);
        if (workspace.vcs) {
          rememberWorkspaceVcsAdvisory(workspaceId, workspace.vcs, 'release');
        } else {
          clearWorkspaceVcsNotice(workspaceId);
        }
        workspaceLock.invalidate(workspaceId);
        emitWorkspaceSnapshot(deps, workspace.workspace);
        recordPsbWorkspaceSeen(workspace.workspace);
        return workspace.workspace;
      } catch (error) {
        captureWorkspaceVcsFailure(error, workspaceId, 'release');
        throw error;
      }
    },

    async readMekaWorkspaceRelease(input) {
      const result = await api.readMekaWorkspaceRelease(input);
      if (result.kind === 'ready' && (result.release?.state === 'running' || !result.occupancy.isMine)) {
        workspaceLock.invalidate(input.workspaceId);
      }
      return result;
    },
    async releaseMekaWorkspaceWithTeardown(input) {
      workspaceLock.invalidate(input.workspaceId);
      const result = await api.releaseMekaWorkspaceWithTeardown(input);
      workspaceLock.invalidate(input.workspaceId);
      return result;
    },
    mekaWorkspaceTransferRecipients: (workspaceId, mekaReconcile) =>
      api.mekaWorkspaceTransferRecipients(workspaceId, mekaReconcile),
    async mekaTransferWorkspace(input) {
      workspaceLock.invalidate(input.workspaceId);
      const result = await api.mekaTransferWorkspace(input);
      workspaceLock.invalidate(input.workspaceId);
      return result;
    },
    mekaWorkspaceVcs: (input) => api.mekaWorkspaceVcs(input),
    mekaWorkspaceP4Query: (workspaceId, body, signal) => api.mekaWorkspaceP4Query(workspaceId, body, signal),
    mekaWorkspaceSync: (workspaceId, body, signal, options) =>
      api.mekaWorkspaceSync(workspaceId, body, signal, options),
    mekaWorkspaceP4FileAction: (workspaceId, body, signal) =>
      api.mekaWorkspaceP4FileAction(workspaceId, body, signal),
    mekaWorkspaceAgentFileDiff: (workspaceId, input, signal) =>
      api.mekaWorkspaceAgentFileDiff(workspaceId, input, signal),
    readPsbWorkspaceContext(psbSessionId) {
      const id = psbSessionId.trim();
      if (!id) return null;
      return workspaceContextsBySession.get(id) ?? null;
    },
    resolvePsbWorkspaceContext(psbSessionId) {
      const id = psbSessionId.trim();
      if (!id) return Promise.resolve(null);
      const cached = workspaceContextsBySession.get(id);
      if (cached) return Promise.resolve(cached);
      const existing = workspaceContextInFlight.get(id);
      if (existing) return existing;
      const gen = contextGeneration;
      const pending = api.getSession(id, (rows) => {
        updateContextsFromWorkspaces(rows, gen);
      }).then((result) => {
        if (gen !== contextGeneration) return null;
        if (result.session.id !== id) {
          recordWorkspaceContext(result.session.id, result.workspace, gen);
          return null;
        }
        const context = toPsbWorkspaceContext(result.workspace);
        workspaceContextsBySession.set(id, context);
        return context;
      }).finally(() => {
        if (workspaceContextInFlight.get(id) === pending) {
          workspaceContextInFlight.delete(id);
        }
      });
      workspaceContextInFlight.set(id, pending);
      return pending;
    },
    workspaceServerStatus: (workspaceId) => api.workspaceServerStatus(workspaceId),
    mekaWorkspaceServerLogs: (input, signal) => api.mekaWorkspaceServerLogs(input, signal),
    workspaceServerAction: (input) => api.workspaceServerAction(input),
    workspaceServerOperation: (input) => api.workspaceServerOperation(input),
    readWorkspaceVcsNotice: (workspaceId) => vcsNotices.read(workspaceId),

    async runWorkspaceVcsAction(input) {
      const id = input.workspaceId.trim();
      if (!id) throw createIpcError('INVALID_PARAMS', 'workspaceId is required');
      if (workspaceVcsActionIsIrreversible(input.kind)) {
        throw createIpcError(
          'PSB_WORKSPACE_VCS_UNSUPPORTED',
          'Legacy restore is unavailable; use the verified workspace management flow',
        );
      }

      async function refreshAfterAction(kind: WorkspaceVcsActionKind): Promise<void> {
        clearWorkspaceVcsNotice(id);
        try {
          const workspaces = await api.listWorkspaces();
          emitWorkspaceSnapshot(deps, workspaces.find((entry) => entry.id === id) ?? null);
        } catch (error) {
          deps.logger.warn('psb workspace vcs action succeeded but the workspace refresh failed', {
            workspaceId: id,
            kind,
            detail: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (input.kind === 'continue') {
        workspaceLock.invalidate(id);
        clearWorkspaceVcsNotice(id);
        return {
          workspaceId: id,
          kind: input.kind,
          accepted: false,
          operationId: null,
          data: null,
        } satisfies PsbRunWorkspaceVcsActionResponse;
      }

      const action = vcsNotices.findAction(id, input.kind);
      if (!action || !action.method || !action.path) {
        throw createIpcError(
          'PRECONDITION_FAILED',
          'no actionable PSB workspace vcs action is cached for this workspace',
        );
      }
      let data: unknown;
      try {
        data = await api.runRemoteAction({
          method: action.method,
          path: action.path,
          ...(action.body === undefined ? {} : { body: action.body }),
        });
      } catch (error) {
        captureWorkspaceVcsFailure(
          error,
          id,
          input.kind === 'revert-then-release' ? 'release' : 'occupy',
        );
        throw error;
      }
      workspaceLock.invalidate(id);
      const operationId = readWorkspaceVcsOperationId(data);
      if (input.kind !== 'inspect-vcs') {
        await refreshAfterAction(input.kind);
      }
      return {
        workspaceId: id,
        kind: input.kind,
        accepted: operationId !== null,
        operationId,
        data: data ?? null,
      } satisfies PsbRunWorkspaceVcsActionResponse;
    },

    ensureWorkspaceLocked,

    async ensureWorkspaceLockedForSession(psbSessionId, options) {
      await ensureWorkspaceLockedForSession(psbSessionId, options);
    },

    async createSession(input) {
      const gen = contextGeneration;
      await ensureWorkspaceLocked(input.workspaceId, { allowAutoOccupy: false });
      const result = await api.createSession(input);
      recordWorkspaceContext(result.session.id, result.workspace, gen);
      emitWorkspaceSnapshot(deps, result.workspace);
      recordPsbWorkspaceSeen(result.workspace);
      recordPsbSessionWorkspace(result.session.id, result.workspace.id);
      return result;
    },

    subscribeWorkspaceStream: (workspaceId) => api.subscribeWorkspaceStream(workspaceId),

    ensureWorkspaceAccess: (workspaceId) => api.ensureWorkspaceAccess(workspaceId),
    readMekaWorkspaceViewerCount: (workspaceId) => api.readMekaWorkspaceViewerCount(workspaceId),

    async sessionStatus(sessionId, onMekaWorkspaceList) {
      const gen = contextGeneration;
      const result = await api.getSession(sessionId, (rows) => {
        updateContextsFromWorkspaces(rows, gen);
        onMekaWorkspaceList?.(rows);
      });
      recordWorkspaceContext(result.session.id, result.workspace, gen);
      return result;
    },
    listSessions: (workspaceId) => api.listSessions(workspaceId),
    stopSession: (sessionId) => api.stopSession(sessionId),

    async resolveWorkspaceWebUrl(workspaceId) {
      return readWorkspaceWebUrl(api, workspaceId);
    },

    mekaTaskClient,
    mekaTaskStream,
    getStreamStatus: (sessionId) => api.getStreamStatus(sessionId),
    startStream: (sessionId) => viewer.start(sessionId),
    stopStream: (sessionId) => viewer.stop(sessionId),
    sendStreamInput: (sessionId, event) => viewer.sendInput(sessionId, event),
    onStreamEvent(listener) {
      streamListeners.add(listener);
      return () => {
        streamListeners.delete(listener);
      };
    },
    dispose: () => {
      mekaTasksDisposed = true;
      clearWorkspaceContexts();
      mekaStopTaskInvalidation();
      mekaTaskStream.dispose();
      streamListeners.clear();
      workspaceLock.clear();
      viewer.dispose();
    },
  };
}

const mekaTransferAttempts: MekaTransferAttempts = new Map();

function createDefaultDeps(): PsbRemoteServiceDeps {
  return {
    getAuthState,
    mekaTransferAttempts,
    getConnectionTokenProvider,
    fetch: outboundFetch,
    createHttpAgent: createOutboundHttpAgent,
    logger: createLogger('psb-remote'),
    emitWorkspaceChanged: broadcastPsbWorkspaceChanged,
    emitWorkspaceVcsNotice: broadcastPsbWorkspaceVcsNotice,
  };
}

let serviceSingleton: PsbRemoteService | null = null;

export function getPsbRemoteService(): PsbRemoteService {
  if (!serviceSingleton) serviceSingleton = createPsbRemoteService(createDefaultDeps());
  return serviceSingleton;
}

export function readOrResolvePsbWorkspaceContext(
  psbSessionId: string,
): PsbWorkspaceContext | Promise<PsbWorkspaceContext | null> | null {
  const id = psbSessionId.trim();
  if (!id) return null;
  const service = getPsbRemoteService();
  return service.readPsbWorkspaceContext(id) ?? service.resolvePsbWorkspaceContext(id);
}

export function disposePsbRemoteService(): void {
  const current = serviceSingleton;
  serviceSingleton = null;
  current?.dispose();
  clearPendingWorkspaceReleases();
}
