import { BrowserWindow, ipcMain, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

import {
  MEKA_REMOTE_TASK_CHANNELS,
  PSB_AGENT_KINDS,
  PSB_REMOTE_CHANNELS,
  PSB_SESSION_RELEASE_REASONS,
  PSB_TEXT_LIMITS,
  PSB_UNITY_PLAYMODE_ACTIONS,
  PSB_WORKSPACE_NOTE_MAX_CODE_POINTS,
  isPsbWorkspaceNoteWithinLimit,
  psbIpcCodeForFailure,
  sanitizePsbSessionModelMetadata,
  type PsbCreateWorkspaceResult,
  type PsbListClientsResult,
  type PsbListTemplatesResult,
  type PsbListWorkspacesResult,
  type PsbOccupyWorkspaceResult,
  type PsbWorkspaceNoteUpdateResult,
  type PsbWorkspaceUnityPlaymodeResult,
  type PsbPendingWorkspaceReleasesResult,
  type PsbPendingWorkspaceReleasesRetryResult,
  type PsbSessionWorkspaceReleaseResult,
} from '../../shared/psb-remote-workspace.js';
import {
  PSB_ADMIN_CHANNELS,
  validatePsbStreamInputEvent,
  type PsbWorkspaceAdminContextResult,
  type PsbWorkspaceAdminStreamStartResult,
  type PsbWorkspaceAdminStreamStatusResult,
} from '../../shared/psb-workspace-admin.js';
import {
  WORKSPACE_VCS_ACTION_KINDS,
  type PsbRunWorkspaceVcsActionResponse,
  type PsbWorkspaceVcsNoticeResult,
} from '../../shared/psb-workspace-vcs.js';
import {
  readMekaWorkspaceServerLogsRequest,
  isMekaWorkspaceServerLogRequestId,
  readPsbWorkspaceServerWorkspaceId,
  type PsbWorkspaceServerStatusResult,
  type MekaWorkspaceServerLogsResult,
} from '../../shared/psb-workspace-server.js';
import { isPsbProjectErrorCode, isPsbProjectId, isPsbProjectRelativePath, PSB_REMOTE_PROJECT_CHANNELS } from '../../shared/psb-remote-project.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { MEKA_WORKSPACE_VCS_CHANNEL, readMekaVcsRequest } from '../../shared/meka-workspace-vcs.js';
import { MEKA_WORKSPACE_RELEASE_CHANNELS } from '../../shared/meka-workspace-release.js';
import type { MekaRemoteTaskDispatchInput, MekaRemoteTaskListInput } from '../../shared/meka-remote-tasks.js';
import { mekaTaskIdentifier, mekaTaskObject } from './mekaTaskClient.js';
import {
  mekaLegacyReleaseConflict,
  readMekaWorkspaceReleaseConfirmation,
  readMekaWorkspaceReleasePayload,
} from './mekaWorkspaceRelease.js';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from '../security/trustedAppRenderer.js';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending, onAppSessionInvalidated } from '../appSessionState.js';
import {
  optionalString,
  requireBoolean,
  requireEnum,
  requireNullableString,
  requireObject,
  requireString,
  throwIpcError,
} from '../utils/ipcValidate.js';
import { getPsbWorkspaceAdminService } from './adminRuntime.js';
import { PsbClientError, toPsbRemoteFailure } from './psbClient.js';
import { normalizePsbWebUrl } from './psbEndpoint.js';
import { getPsbRemoteService, type PsbRemoteService } from './index.js';
import {
  broadcastPsbPendingReleasesChanged,
  broadcastPsbWorkspaceChanged,
} from './push.js';
import {
  listPendingWorkspaceReleases,
  onPendingWorkspaceReleasesChanged,
  releasePsbWorkspaceForSession,
  retryPendingWorkspaceReleases,
} from '../maker-host/psb-workspace-session-release.js';
import {
  registerPsbAdminStreamOwner,
  releasePsbAdminStreamOwner,
  releasePsbStreamFrameOwnersForWebContents,
} from './push.js';
import { updatePsbStreamCapture } from './streamCaptureRuntime.js';
import { createPsbStreamOwnerRegistry } from './streamOwners.js';

function throwPsbFailure(error: unknown): never {
  if (isIpcError(error)) throw error;
  const failure = toPsbRemoteFailure(error);
  const projectCode = projectFailureCode(error);
  if (projectCode) throwIpcError(projectCode, 'Remote project operation failed');
  throwIpcError(psbIpcCodeForFailure(failure) ?? 'INTERNAL', failure.message ?? '');
}

function projectFailureCode(error: unknown) {
  if (!(error instanceof PsbClientError)) return undefined;
  return [error.detailsCode, error.failure.code].find(isPsbProjectErrorCode);
}

function handleInvoke(
  channel: string,
  handler: (event: IpcMainInvokeEvent, payload: unknown) => unknown,
): void {
  ipcMain.handle(channel, async (event, payload: unknown) => {
    assertTrustedAppRendererEvent(event);
    try {
      return await handler(event, payload);
    } catch (error) {
      throwPsbFailure(error);
    }
  });
}

function readOptionalBody(payload: unknown): Record<string, unknown> {
  if (payload === undefined || payload === null) return {};
  return requireObject(payload);
}

function readWorkspaceRef(payload: unknown): { workspaceId: string } {
  const body = requireObject(payload);
  return { workspaceId: requireString(body['workspaceId'], 'workspaceId') };
}

function readSessionRef(payload: unknown): { sessionId: string } {
  const body = requireObject(payload);
  return { sessionId: requireString(body['sessionId'], 'sessionId') };
}

function readOptionalBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throwIpcError('INVALID_PARAMS', `${name} must be a boolean`);
  return value;
}

function readStringArray(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && entry)) {
    throwIpcError('INVALID_PARAMS', `${name} must be a string array`);
  }
  return value as string[];
}

function readStreamInputEvent(value: unknown): Record<string, unknown> {
  const validation = validatePsbStreamInputEvent(value);
  if (!validation.ok) {
    throwIpcError('INVALID_PARAMS', `invalid stream input event: ${validation.reason}`);
  }
  return validation.event;
}

const adminStreamOwners = createPsbStreamOwnerRegistry();
const adminViewerSessionByWorkspace = new Map<string, string>();
const watchedAdminSenders = new Set<number>();

const adminStreamReleasePending = new Set<string>();

function adminStreamReleaseKey(workspaceId: string, ownerId: number): string {
  return `${workspaceId}\u0000${ownerId}`;
}

function requestAdminStreamRelease(workspaceId: string, ownerId: number): void {
  adminStreamReleasePending.add(adminStreamReleaseKey(workspaceId, ownerId));
}

function consumeAdminStreamRelease(workspaceId: string, ownerId: number): boolean {
  return adminStreamReleasePending.delete(adminStreamReleaseKey(workspaceId, ownerId));
}

function clearAdminStreamReleaseForOwner(ownerId: number): void {
  const suffix = `\u0000${ownerId}`;
  for (const key of [...adminStreamReleasePending]) {
    if (key.endsWith(suffix)) adminStreamReleasePending.delete(key);
  }
}

function trackAdminStreamOwner(
  workspaceId: string,
  viewerSessionId: string,
  event: IpcMainInvokeEvent,
): void {
  const sender = event.sender;
  adminStreamOwners.add(workspaceId, sender.id);
  adminViewerSessionByWorkspace.set(workspaceId, viewerSessionId);
  registerPsbAdminStreamOwner(viewerSessionId, sender.id);
  if (watchedAdminSenders.has(sender.id)) return;
  watchedAdminSenders.add(sender.id);
  sender.once('destroyed', () => {
    watchedAdminSenders.delete(sender.id);
    clearAdminStreamReleaseForOwner(sender.id);
    releasePsbStreamFrameOwnersForWebContents(sender.id);
    for (const workspaceId of adminStreamOwners.removeOwner(sender.id)) {
      const viewerSessionId = adminViewerSessionByWorkspace.get(workspaceId);
      adminViewerSessionByWorkspace.delete(workspaceId);
      if (viewerSessionId) releasePsbAdminStreamOwner(viewerSessionId, sender.id);
      void getPsbWorkspaceAdminService()
        .streamStop(workspaceId)
        .catch(() => {
        });
    }
  });
}

function untrackAdminStreamOwner(workspaceId: string, ownerId: number): boolean {
  const viewerSessionId = adminViewerSessionByWorkspace.get(workspaceId);
  if (viewerSessionId) releasePsbAdminStreamOwner(viewerSessionId, ownerId);
  const shouldStop = adminStreamOwners.remove(workspaceId, ownerId);
  if (shouldStop) adminViewerSessionByWorkspace.delete(workspaceId);
  return shouldStop;
}

async function dropAdminStreamOwner(
  workspaceId: string,
  ownerId: number,
  localSessionId: string | null,
): Promise<boolean> {
  untrackAdminStreamOwner(workspaceId, ownerId);
  if (adminStreamOwners.owners(workspaceId).length > 0) return false;
  adminViewerSessionByWorkspace.delete(workspaceId);
  await getPsbWorkspaceAdminService().streamStop(workspaceId, { localSessionId });
  return true;
}

interface PsbAdminWindowAwarePort {
  context(input: {
    readonly localSessionId: string | null;
    readonly mekaReadViewerCount?: boolean;
    readonly mekaReadOtherWorkspaces?: boolean;
  }): Promise<PsbWorkspaceAdminContextResult>;
  streamStart(
    workspaceId: string,
    options?: { readonly localSessionId?: string | null; readonly mekaViewerOnly?: boolean },
  ): Promise<PsbWorkspaceAdminStreamStartResult>;
  streamStop(
    workspaceId: string,
    options?: { readonly localSessionId?: string | null },
  ): Promise<void>;
  streamStatus(
    workspaceId: string,
    options?: { readonly localSessionId?: string | null },
  ): Promise<PsbWorkspaceAdminStreamStatusResult>;
  streamInput(workspaceId: string, event: Record<string, unknown>): Promise<void>;
}

export function registerPsbRemoteIpc(
  resolveService: () => PsbRemoteService = getPsbRemoteService,
): void {
  const service = (): PsbRemoteService => resolveService();

  const mekaTaskService = () => {
    if (isAppSessionBoundaryPending()) throwIpcError('PSB_AUTH_REQUIRED', '请等待账号切换完成。');
    return service();
  };
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.CATALOG, (_event, payload) => {
    if (payload !== undefined) mekaTaskObject(payload, []);
    return mekaTaskService().mekaTaskClient.fetchCatalog();
  });
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.LIST, (_event, payload) =>
    mekaTaskService().mekaTaskClient.listTasks(payload as MekaRemoteTaskListInput | undefined));
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.DISPATCH, (_event, payload) =>
    mekaTaskService().mekaTaskClient.dispatchTask(payload as MekaRemoteTaskDispatchInput));
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.DETAIL, (_event, payload) => {
    const body = mekaTaskObject(payload, ['taskId']);
    return mekaTaskService().mekaTaskClient.getTask(mekaTaskIdentifier(body.taskId));
  });
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.LOGS, (_event, payload) => {
    const body = mekaTaskObject(payload, ['taskId', 'afterSeq']);
    const afterSeq = body.afterSeq;
    if (afterSeq !== undefined &&
      (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
      throwIpcError('INVALID_PARAMS', 'Invalid PSB task log cursor');
    }
    return mekaTaskService().mekaTaskClient.getTaskLogs(mekaTaskIdentifier(body.taskId), afterSeq);
  });
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.CANCEL, (_event, payload) => {
    const body = mekaTaskObject(payload, ['taskId']);
    return mekaTaskService().mekaTaskClient.cancelTask(mekaTaskIdentifier(body.taskId));
  });
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.SUBSCRIBE, ({ sender }, payload) => {
    const body = mekaTaskObject(payload, ['workspaceId', 'subscriptionId']);
    const workspaceId = mekaTaskIdentifier(body.workspaceId);
    const subscriptionId = mekaTaskIdentifier(body.subscriptionId);
    const frame = sender.mainFrame;
    mekaTaskService().mekaTaskStream.subscribe(workspaceId, subscriptionId, {
      id: sender.id,
      isCurrent: () => !isAppSessionBoundaryPending() && !sender.isDestroyed() && sender.mainFrame === frame &&
        isTrustedAppRendererWindow(BrowserWindow.fromWebContents(sender)),
      send: (taskEvent) => frame.send(MEKA_REMOTE_TASK_CHANNELS.EVENT, taskEvent),
      onDispose: (dispose) => {
        const mekaNavigation = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
          if (isMainFrame && !isInPlace) dispose();
        };
        sender.once('destroyed', dispose);
        sender.once('render-process-gone', dispose);
        sender.on('did-start-navigation', mekaNavigation);
        return () => {
          sender.removeListener('destroyed', dispose);
          sender.removeListener('render-process-gone', dispose);
          sender.removeListener('did-start-navigation', mekaNavigation);
        };
      },
    });
  });
  handleInvoke(MEKA_REMOTE_TASK_CHANNELS.UNSUBSCRIBE, ({ sender }, payload) => {
    const body = mekaTaskObject(payload, ['workspaceId', 'subscriptionId']);
    service().mekaTaskStream.unsubscribe(
      mekaTaskIdentifier(body.workspaceId), mekaTaskIdentifier(body.subscriptionId), sender.id,
    );
  });

  handleInvoke(PSB_REMOTE_CHANNELS.STATUS, () => service().status());

  const safeProjectId = (value: unknown): string => {
    if (!isPsbProjectId(value)) throwIpcError('INVALID_PARAMS', 'projectId is invalid');
    return value;
  };
  const safeTaskId = (value: unknown): string => {
    if (!isPsbProjectId(value)) throwIpcError('INVALID_PARAMS', 'taskId is invalid');
    return value;
  };
  const safeFile = (value: unknown): string => {
    if (!isPsbProjectRelativePath(value)) throwIpcError('INVALID_PARAMS', 'file must be a safe relative path');
    return value;
  };
  const withoutProjectId = (body: Record<string, unknown>): Record<string, unknown> => {
    const { projectId: _projectId, instanceId: _instanceId, ...rest } = body;
    return rest;
  };
  const projectTask = (payload: unknown): { projectId: string; taskId: string } => {
    const body = requireObject(payload);
    return { projectId: safeProjectId(body.projectId), taskId: safeTaskId(body.taskId) };
  };
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.TEMPLATES, () => service().remoteProjects.listRemoteProjectTemplates());
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.LIST, () => service().remoteProjects.listProjects());
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.GET, (_event, payload) => service().remoteProjects.getProject(safeProjectId(requireObject(payload).projectId)));
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.CREATE, (_event, payload) => service().remoteProjects.createProject(withoutProjectId(requireObject(payload))));
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.DELETE, async (_event, payload) => {
    const body = requireObject(payload);
    if (body.confirmDirty !== undefined && typeof body.confirmDirty !== 'boolean') throwIpcError('INVALID_PARAMS', 'confirmDirty must be boolean');
    const id = safeProjectId(body.projectId);
    try {
      return await service().remoteProjects.deleteProject(id, body.confirmDirty as boolean | undefined);
    } catch (error) {
      const code = projectFailureCode(error);
      if (!code || !(error instanceof PsbClientError)) throw error;
      return { ok: false, code, ...(error.details ? { details: error.details } : {}) };
    }
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.VCS, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectVcs(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.VCS_CHECK, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectVcsCheck(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.VCS_REPOSITORY, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectVcsRepository(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.VCS_REVERT, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectVcsRevert(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.RUNTIME_CONTRACT, (_event, payload) => service().remoteProjects.getProjectRuntimeContract(safeProjectId(requireObject(payload).projectId)));
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.BUILD_START, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.startProjectBuild(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.BUILD_GET, (_event, payload) => {
    const input = projectTask(payload);
    return service().remoteProjects.getProjectBuild(input.projectId, input.taskId);
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.BUILD_CANCEL, (_event, payload) => {
    const input = projectTask(payload);
    return service().remoteProjects.cancelProjectBuild(input.projectId, input.taskId);
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.BUILD_EVENTS, (_event, payload) => {
    const body = requireObject(payload);
    const afterSeq = body.afterSeq;
    if (afterSeq !== undefined && (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0)) throwIpcError('INVALID_PARAMS', 'afterSeq must be a non-negative integer');
    return service().remoteProjects.listProjectBuildEvents(safeProjectId(body.projectId), safeTaskId(body.taskId), afterSeq as number | undefined);
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.BUILD_ARTIFACT, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.downloadProjectBuildArtifact(safeProjectId(body.projectId), safeTaskId(body.taskId), safeFile(body.file));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.SERVER, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectServer(safeProjectId(body.projectId), body.action === undefined ? undefined : withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.SERVER_ACTION, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.projectServerAction(safeProjectId(body.projectId), withoutProjectId(body));
  });
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.AGENT_SESSIONS, (_event, payload) => service().remoteProjects.listProjectAgentSessions(safeProjectId(requireObject(payload).projectId)));
  handleInvoke(PSB_REMOTE_PROJECT_CHANNELS.AGENT_SESSION_CREATE, (_event, payload) => {
    const body = requireObject(payload);
    return service().remoteProjects.createProjectAgentSession(safeProjectId(body.projectId), withoutProjectId(body));
  });

  handleInvoke(PSB_REMOTE_CHANNELS.LIST_WORKSPACES, async (_event, payload) => {
    const body = readOptionalBody(payload);
    const clientId = optionalString(body['clientId']);
    const readyOnly = readOptionalBoolean(body['readyOnly'], 'readyOnly');
    const workspaces = await service().listWorkspaces({
      ...(clientId === undefined ? {} : { clientId }),
      ...(readyOnly === undefined ? {} : { readyOnly }),
    });
    return { workspaces } satisfies PsbListWorkspacesResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.LIST_CLIENTS, async () => {
    const clients = await service().listClients();
    return { clients } satisfies PsbListClientsResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.LIST_TEMPLATES, async () => {
    const templates = await service().listProjectTemplates();
    return { templates } satisfies PsbListTemplatesResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.CREATE_WORKSPACE, async (_event, payload) => {
    const body = requireObject(payload);
    const title = optionalString(body['title']);
    const workspace = await service().createWorkspace({
      clientId: requireString(body['clientId'], 'clientId'),
      templateKey: requireString(body['templateKey'], 'templateKey'),
      ...(title === undefined ? {} : { title }),
    });
    return { workspace } satisfies PsbCreateWorkspaceResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.OCCUPY_WORKSPACE, async (_event, payload) => {
    const body = requireObject(payload);
    const note = body['note'];
    const trimmedNote = typeof note === 'string' ? note.trim() : undefined;
    if (note !== undefined && (typeof note !== 'string' ||
        (trimmedNote !== undefined && trimmedNote !== '' && !isPsbWorkspaceNoteWithinLimit(trimmedNote)))) {
      throwIpcError('INVALID_PARAMS', `Workspace note must be at most ${String(PSB_WORKSPACE_NOTE_MAX_CODE_POINTS)} code points`);
    }
    const workspace = await service().occupyWorkspace(
      readWorkspaceRef(payload).workspaceId,
      trimmedNote || undefined,
    );
    return { workspace } satisfies PsbOccupyWorkspaceResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.UNITY_PLAYMODE, async (_event, payload) => {
    const body = requireObject(payload);
    const action = body['action'];
    if (typeof action !== 'string' ||
        !(PSB_UNITY_PLAYMODE_ACTIONS as readonly string[]).includes(action)) {
      throwIpcError('INVALID_PARAMS', 'Invalid Unity PlayMode action');
    }
    return await service().unityPlaymode({
      workspaceId: readWorkspaceRef(payload).workspaceId,
      action: action as (typeof PSB_UNITY_PLAYMODE_ACTIONS)[number],
    }) satisfies PsbWorkspaceUnityPlaymodeResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.UPDATE_WORKSPACE_NOTE, async (_event, payload) => {
    const body = requireObject(payload);
    const note = body['note'];
    if (typeof note !== 'string' || !isPsbWorkspaceNoteWithinLimit(note)) {
      throwIpcError('INVALID_PARAMS', `Workspace note must be at most ${String(PSB_WORKSPACE_NOTE_MAX_CODE_POINTS)} code points`);
    }
    return await service().updateWorkspaceNote({
      workspaceId: readWorkspaceRef(payload).workspaceId,
      note,
    }) satisfies PsbWorkspaceNoteUpdateResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.RELEASE_WORKSPACE, async (_event, payload) => {
    try {
      const workspace = await service().releaseWorkspace(readWorkspaceRef(payload).workspaceId);
      return { workspace } satisfies PsbOccupyWorkspaceResult;
    } catch (error) {
      if (isIpcError(error)) throw error;
      if (error instanceof PsbClientError) {
        const { failure } = error;
        if (error.status === 409) {
          const conflict = mekaLegacyReleaseConflict(failure.code, failure.message);
          if (conflict) throwIpcError('PRECONDITION_FAILED', conflict);
        }
        throwIpcError(psbIpcCodeForFailure(failure) ?? 'INTERNAL', '');
      }
      throwIpcError('INTERNAL', '');
    }
  });

  handleInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.READ, async (_event, payload) => {
    const input = readMekaWorkspaceReleasePayload(payload);
    if (!input) throwIpcError('INVALID_PARAMS', 'Invalid Meka workspace release read');
    try {
      return await service().readMekaWorkspaceRelease(input);
    } catch {
      return { kind: 'rejected', reason: { code: 'UNAVAILABLE' } } as const;
    }
  });

  handleInvoke(MEKA_WORKSPACE_RELEASE_CHANNELS.CONFIRM, async (_event, payload) => {
    const input = readMekaWorkspaceReleaseConfirmation(payload);
    if (!input) throwIpcError('INVALID_PARAMS', 'Invalid Meka workspace release confirmation');
    try {
      return await service().releaseMekaWorkspaceWithTeardown(input);
    } catch {
      return { kind: 'unknown' } as const;
    }
  });

  handleInvoke(PSB_REMOTE_CHANNELS.WORKSPACE_VCS_NOTICE_GET, (_event, payload) => {
    const { workspaceId } = readWorkspaceRef(payload);
    const notice = service().readWorkspaceVcsNotice(workspaceId);
    return { workspaceId, notice } satisfies PsbWorkspaceVcsNoticeResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.WORKSPACE_VCS_ACTION, async (_event, payload) => {
    const body = requireObject(payload);
    const workspaceId = requireString(body['workspaceId'], 'workspaceId');
    const kind = requireEnum(body['kind'], WORKSPACE_VCS_ACTION_KINDS, 'kind');
    const confirm = body['confirm'];
    if (confirm !== undefined && typeof confirm !== 'boolean') {
      throwIpcError('INVALID_PARAMS', 'confirm must be a boolean');
    }
    const result = await service().runWorkspaceVcsAction({
      workspaceId,
      kind,
      ...(confirm === undefined ? {} : { confirm }),
    });
    return result satisfies PsbRunWorkspaceVcsActionResponse;
  });

  handleInvoke(MEKA_WORKSPACE_VCS_CHANNEL, (_event, payload) => {
    const request = readMekaVcsRequest(payload);
    if (!request) throwIpcError('INVALID_PARAMS', 'Invalid Meka workspace VCS request');
    return service().mekaWorkspaceVcs(request);
  });

  handleInvoke(PSB_REMOTE_CHANNELS.CREATE_SESSION, (_event, payload) => {
    const body = requireObject(payload);
    const title = optionalString(body['title']);
    const providerId = sanitizePsbSessionModelMetadata(
      body['providerId'],
      PSB_TEXT_LIMITS.providerId,
    );
    const model = sanitizePsbSessionModelMetadata(body['model'], PSB_TEXT_LIMITS.model);
    return service().createSession({
      workspaceId: requireString(body['workspaceId'], 'workspaceId'),
      agentKind: requireEnum(body['agentKind'], PSB_AGENT_KINDS, 'agentKind'),
      clientRequestId: requireString(body['clientRequestId'], 'clientRequestId'),
      ...(title === undefined ? {} : { title }),
      ...(providerId === undefined ? {} : { providerId }),
      ...(model === undefined ? {} : { model }),
    });
  });

  handleInvoke(PSB_REMOTE_CHANNELS.REFRESH_WORKSPACES, async (_event, payload) => {
    const body = readOptionalBody(payload);
    const workspaceIds = readStringArray(body['workspaceIds'], 'workspaceIds');
    const workspaces = await service().listWorkspaces();
    const filtered =
      workspaceIds === undefined
        ? workspaces
        : workspaces.filter((workspace) => workspaceIds.includes(workspace.id));
    return { workspaces: filtered } satisfies PsbListWorkspacesResult;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.SESSION_STATUS, async (_event, payload) => {
    const result = await service().sessionStatus(readSessionRef(payload).sessionId);
    broadcastPsbWorkspaceChanged({
      workspaceId: result.workspace.id,
      workspace: result.workspace,
    });
    return result;
  });

  handleInvoke(PSB_REMOTE_CHANNELS.STOP_SESSION, async (_event, payload) => {
    const { sessionId } = readSessionRef(payload);
    await service().stopSession(sessionId);
    const after = await service()
      .sessionStatus(sessionId)
      .catch(() => null);
    if (after) {
      broadcastPsbWorkspaceChanged({
        workspaceId: after.workspace.id,
        workspace: after.workspace,
      });
    }
  });

  handleInvoke(PSB_REMOTE_CHANNELS.OPEN_WEB_WORKSPACE, async (_event, payload) => {
    const { workspaceId } = readWorkspaceRef(payload);
    const webUrl = await service().resolveWorkspaceWebUrl(workspaceId);
    if (!webUrl) {
      throwPsbFailure(
        new PsbClientError(
          { code: 'NOT_FOUND', messageKey: 'remoteWorkspace.admin.staleMissingTitle', message: null },
          null,
        ),
      );
    }
    const url = normalizePsbWebUrl(webUrl);
    if (!url) {
      throwPsbFailure(
        new PsbClientError(
          { code: 'PSB_PROTOCOL', messageKey: 'remoteWorkspace.error.unknown', message: null },
          null,
        ),
      );
    }
    await shell.openExternal(url);
  });

  handleInvoke(PSB_REMOTE_CHANNELS.RELEASE_SESSION_WORKSPACE, async (_event, payload) => {
    const body = requireObject(payload);
    const outcome = await releasePsbWorkspaceForSession({
      sessionId: requireString(body['sessionId'], 'sessionId'),
      remoteHostId: requireNullableString(body['remoteHostId'], 'remoteHostId'),
      reason: requireEnum(body['reason'], PSB_SESSION_RELEASE_REASONS, 'reason'),
    });
    return (outcome.ok
      ? {
          ok: true,
          released: outcome.released,
          reason: outcome.reason,
          failureCode: null,
          message: null,
        }
      : {
          ok: false,
          released: false,
          reason: 'retained',
          failureCode: outcome.failureCode,
          message: outcome.message,
        }) satisfies PsbSessionWorkspaceReleaseResult;
  });

  handleInvoke(
    PSB_REMOTE_CHANNELS.PENDING_RELEASES_GET,
    () => ({ releases: listPendingWorkspaceReleases() }) satisfies PsbPendingWorkspaceReleasesResult,
  );

  handleInvoke(PSB_REMOTE_CHANNELS.PENDING_RELEASES_RETRY, async () => {
    const result = await retryPendingWorkspaceReleases();
    return {
      ...result,
      releases: listPendingWorkspaceReleases(),
    } satisfies PsbPendingWorkspaceReleasesRetryResult;
  });

  onPendingWorkspaceReleasesChanged((releases) => {
    broadcastPsbPendingReleasesChanged({ releases });
  });

  const admin = (): PsbAdminWindowAwarePort =>
    getPsbWorkspaceAdminService() as unknown as PsbAdminWindowAwarePort;

  handleInvoke(PSB_ADMIN_CHANNELS.MEKA_TRANSFER_RECIPIENTS, (_event, payload) =>
    service().mekaWorkspaceTransferRecipients(
      readWorkspaceRef(payload).workspaceId,
      requireObject(payload)['mekaReconcile'] === true,
    ));

  handleInvoke(PSB_ADMIN_CHANNELS.MEKA_TRANSFER_OCCUPANCY, (_event, payload) => {
    const body = requireObject(payload);
    const expectedPersonId = requireString(body['expectedPersonId'], 'expectedPersonId');
    const recipientId = requireString(body['recipientId'], 'recipientId');
    const expectedOccupiedAt = body['expectedOccupiedAt'];
    const force = body['force'];
    const personIdPattern = /^[1-9][0-9]{0,18}$/;
    if (!personIdPattern.test(expectedPersonId) || !personIdPattern.test(recipientId) ||
        expectedPersonId === recipientId || typeof expectedOccupiedAt !== 'number' ||
        !Number.isSafeInteger(expectedOccupiedAt) || expectedOccupiedAt < 0 ||
        (force !== undefined && typeof force !== 'boolean')) {
      throwIpcError('INVALID_PARAMS', 'Invalid workspace occupancy transfer');
    }
    return service().mekaTransferWorkspace({
      workspaceId: readWorkspaceRef(payload).workspaceId,
      expectedPersonId,
      expectedOccupiedAt,
      recipientId,
      ...(force === true ? { force: true as const } : {}),
    });
  });

  handleInvoke(PSB_ADMIN_CHANNELS.CONTEXT, async (_event, payload) => {
    const body = readOptionalBody(payload);
    const localSessionId = optionalString(body['localSessionId']) ?? null;
    const result = await admin().context({
      localSessionId,
      ...(body['mekaReadViewerCount'] === true ? { mekaReadViewerCount: true } : {}),
      ...(body['mekaReadOtherWorkspaces'] === true ? { mekaReadOtherWorkspaces: true } : {}),
    });
    return result satisfies PsbWorkspaceAdminContextResult;
  });

  handleInvoke(PSB_ADMIN_CHANNELS.SERVER_STATUS, async (_event, payload) => {
    const workspaceId = readPsbWorkspaceServerWorkspaceId(requireObject(payload)['workspaceId']);
    if (!workspaceId) throwIpcError('INVALID_PARAMS', 'Invalid workspace id');
    return (await service().workspaceServerStatus(workspaceId)) satisfies PsbWorkspaceServerStatusResult;
  });

  const mekaLogRequests = new Map<number, { id?: string; controller: AbortController }>();
  handleInvoke(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS, async ({ sender }, payload) => {
    const input = readMekaWorkspaceServerLogsRequest(payload);
    if (!input) throwIpcError('INVALID_PARAMS', 'Invalid workspace server logs request');
    const mekaOwnerCurrent = () => !isAppSessionBoundaryPending() &&
      getActiveDataOwnerPushStamp().ownerGeneration === input.ownerGeneration;
    if (!mekaOwnerCurrent()) throwIpcError('PRECONDITION_FAILED', 'Workspace server logs owner changed');
    if (sender.isDestroyed()) return { kind: 'failed', reason: 'auth' } satisfies MekaWorkspaceServerLogsResult;
    const mekaRead = { id: input.mekaRequestId, controller: new AbortController() };
    const mekaAbort = () => mekaRead.controller.abort();
    mekaLogRequests.get(sender.id)?.controller.abort();
    mekaLogRequests.set(sender.id, mekaRead);
    sender.once('destroyed', mekaAbort);
    const mekaUnsubscribe = onAppSessionInvalidated(mekaAbort);
    try {
      const result = await service().mekaWorkspaceServerLogs(input, mekaRead.controller.signal);
      return (!mekaOwnerCurrent() || mekaRead.controller.signal.aborted
        ? { kind: 'failed', reason: 'auth' } : result) satisfies MekaWorkspaceServerLogsResult;
    } finally {
      mekaUnsubscribe();
      sender.removeListener('destroyed', mekaAbort);
      if (mekaLogRequests.get(sender.id) === mekaRead) mekaLogRequests.delete(sender.id);
    }
  });
  handleInvoke(PSB_ADMIN_CHANNELS.MEKA_SERVER_LOGS_CANCEL, ({ sender }, payload) => {
    if (!isMekaWorkspaceServerLogRequestId(payload)) throwIpcError('INVALID_PARAMS', 'Invalid workspace server logs request id');
    const mekaRead = mekaLogRequests.get(sender.id);
    if (mekaRead?.id === payload) mekaRead.controller.abort();
  });

  handleInvoke(PSB_ADMIN_CHANNELS.STREAM_START, async (event, payload) => {
    const { workspaceId } = readWorkspaceRef(payload);
    const body = readOptionalBody(payload);
    const localSessionId = optionalString(body['localSessionId']) ?? null;
    const ownerId = event.sender.id;
    consumeAdminStreamRelease(workspaceId, ownerId);
    let result: PsbWorkspaceAdminStreamStartResult;
    try {
      result = await admin().streamStart(workspaceId, { localSessionId, mekaViewerOnly: true });
    } catch (error) {
      consumeAdminStreamRelease(workspaceId, ownerId);
      const code = psbIpcCodeForFailure(toPsbRemoteFailure(error));
      throwIpcError(code ?? 'INTERNAL', '');
    }
    if (event.sender.isDestroyed()) {
      clearAdminStreamReleaseForOwner(ownerId);
      await dropAdminStreamOwner(workspaceId, ownerId, localSessionId);
      return result satisfies PsbWorkspaceAdminStreamStartResult;
    }
    if (consumeAdminStreamRelease(workspaceId, ownerId)) {
      await dropAdminStreamOwner(workspaceId, ownerId, localSessionId);
      return result satisfies PsbWorkspaceAdminStreamStartResult;
    }
    trackAdminStreamOwner(workspaceId, result.viewerSessionId, event);
    return result satisfies PsbWorkspaceAdminStreamStartResult;
  });

  handleInvoke(PSB_ADMIN_CHANNELS.STREAM_STOP, async (event, payload) => {
    const { workspaceId } = readWorkspaceRef(payload);
    const body = readOptionalBody(payload);
    const localSessionId = optionalString(body['localSessionId']) ?? null;
    const wasTracking = adminStreamOwners.owners(workspaceId).includes(event.sender.id);
    requestAdminStreamRelease(workspaceId, event.sender.id);
    if (wasTracking) consumeAdminStreamRelease(workspaceId, event.sender.id);
    await dropAdminStreamOwner(workspaceId, event.sender.id, localSessionId);
  });

  handleInvoke(PSB_ADMIN_CHANNELS.STREAM_STATUS, async (_event, payload) => {
    const { workspaceId } = readWorkspaceRef(payload);
    const body = readOptionalBody(payload);
    const localSessionId = optionalString(body['localSessionId']) ?? null;
    const result = await admin().streamStatus(workspaceId, { localSessionId });
    return result satisfies PsbWorkspaceAdminStreamStatusResult;
  });

  handleInvoke(PSB_ADMIN_CHANNELS.STREAM_INPUT, async (_event, payload) => {
    const body = requireObject(payload);
    const workspaceId = requireString(body['workspaceId'], 'workspaceId');
    const event = readStreamInputEvent(body['event']);
    await admin().streamInput(workspaceId, event);
  });

  handleInvoke(PSB_ADMIN_CHANNELS.STREAM_CAPTURE, (event, payload) => {
    const body = requireObject(payload);
    const active = requireBoolean(body['active'], 'active');
    updatePsbStreamCapture({
      sender: event.sender,
      active,
      workspaceId: optionalString(body['workspaceId']) ?? null,
    });
  });
}
