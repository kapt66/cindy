import type {
  PsbCreateSessionRequest,
  PsbCreateSessionResult,
  PsbCreateWorkspaceRequest,
  PsbCreateWorkspaceResult,
  PsbListClientsResult,
  PsbListTemplatesResult,
  PsbListWorkspacesResult,
  PsbOccupyWorkspaceResult,
  PsbPendingWorkspaceReleasesResult,
  PsbPendingWorkspaceReleasesRetryResult,
  PsbRemoteStatus,
  PsbSessionStatusResult,
  PsbSessionWorkspaceReleaseRequest,
  PsbSessionWorkspaceReleaseResult,
  PsbSessionsReboundEvent,
  PsbStreamEvent,
  PsbWorkspaceChangedEvent,
  PsbWorkspaceNoteUpdateRequest,
  PsbWorkspaceNoteUpdateResult,
  PsbWorkspaceRefRequest,
  PsbWorkspaceUnityPlaymodeRequest,
  PsbWorkspaceUnityPlaymodeResult,
} from '../../../shared/psb-remote-workspace';
import type {
  PsbRunWorkspaceVcsActionRequest,
  PsbRunWorkspaceVcsActionResponse,
  PsbWorkspaceVcsNoticeEvent,
  PsbWorkspaceVcsNoticeResult,
} from '../../../shared/psb-workspace-vcs';
import type {
  MekaWorkspaceTransferCandidates,
  MekaWorkspaceTransferRequest,
  MekaWorkspaceTransferResult,
  PsbAdminStreamEvent,
  PsbWorkspaceAdminContextChangedEvent,
  MekaWorkspaceAdminContextRequest,
  PsbWorkspaceAdminContextResult,
  PsbWorkspaceAdminStreamCaptureRequest,
  PsbWorkspaceAdminStreamInputRequest,
  PsbWorkspaceAdminStreamStartResult,
  PsbWorkspaceAdminStreamStatusResult,
} from '../../../shared/psb-workspace-admin';

import type { MekaVcsRequest, MekaVcsResult } from '../../../shared/meka-workspace-vcs';
import type { MekaWorkspaceReleaseBridge } from '../../../shared/meka-workspace-release';
import type { MekaRemoteTaskBridge } from '../../../shared/meka-remote-tasks';

export interface PsbRemoteBridge {
  mekaTaskCatalog?: MekaRemoteTaskBridge['mekaTaskCatalog'];
  mekaTaskList?: MekaRemoteTaskBridge['mekaTaskList'];
  mekaTaskDispatch?: MekaRemoteTaskBridge['mekaTaskDispatch'];
  mekaTaskDetail?: MekaRemoteTaskBridge['mekaTaskDetail'];
  mekaTaskLogs?: MekaRemoteTaskBridge['mekaTaskLogs'];
  mekaTaskCancel?: MekaRemoteTaskBridge['mekaTaskCancel'];
  mekaTaskSubscribe?: MekaRemoteTaskBridge['mekaTaskSubscribe'];
  mekaTaskUnsubscribe?: MekaRemoteTaskBridge['mekaTaskUnsubscribe'];
  onMekaTaskEvent?: MekaRemoteTaskBridge['onMekaTaskEvent'];
  readMekaWorkspaceRelease?: MekaWorkspaceReleaseBridge['readMekaWorkspaceRelease'];
  releaseMekaWorkspaceWithTeardown?: MekaWorkspaceReleaseBridge['releaseMekaWorkspaceWithTeardown'];
  mekaWorkspaceVcs(input: MekaVcsRequest): Promise<MekaVcsResult>;
  status(): Promise<PsbRemoteStatus>;
  listWorkspaces(input?: { clientId?: string; readyOnly?: boolean }): Promise<PsbListWorkspacesResult>;
  listClients(): Promise<PsbListClientsResult>;
  listProjectTemplates(): Promise<PsbListTemplatesResult>;
  createWorkspace(input: PsbCreateWorkspaceRequest): Promise<PsbCreateWorkspaceResult>;
  occupyWorkspace(input: PsbWorkspaceRefRequest): Promise<PsbOccupyWorkspaceResult>;
  updateWorkspaceNote(input: PsbWorkspaceNoteUpdateRequest): Promise<PsbWorkspaceNoteUpdateResult>;
  unityPlaymode(input: PsbWorkspaceUnityPlaymodeRequest): Promise<PsbWorkspaceUnityPlaymodeResult>;
  releaseWorkspace(input: PsbWorkspaceRefRequest): Promise<PsbOccupyWorkspaceResult>;
  workspaceVcsNotice(input: PsbWorkspaceRefRequest): Promise<PsbWorkspaceVcsNoticeResult>;
  runWorkspaceVcsAction(
    input: PsbRunWorkspaceVcsActionRequest,
  ): Promise<PsbRunWorkspaceVcsActionResponse>;
  onWorkspaceVcsNotice(handler: (event: PsbWorkspaceVcsNoticeEvent) => void): () => void;
  createSession(input: PsbCreateSessionRequest): Promise<PsbCreateSessionResult>;
  refreshWorkspaces(input?: { workspaceIds?: readonly string[] }): Promise<PsbListWorkspacesResult>;
  sessionStatus(input: { sessionId: string }): Promise<PsbSessionStatusResult>;
  stopSession(input: { sessionId: string }): Promise<void>;
  openWebWorkspace(input: { workspaceId: string }): Promise<void>;
  onWorkspaceChanged(handler: (event: PsbWorkspaceChangedEvent) => void): () => void;
  onSessionsRebound(handler: (event: PsbSessionsReboundEvent) => void): () => void;

  releaseWorkspaceForSession(
    input: PsbSessionWorkspaceReleaseRequest,
  ): Promise<PsbSessionWorkspaceReleaseResult>;
  pendingWorkspaceReleases(): Promise<PsbPendingWorkspaceReleasesResult>;
  retryPendingWorkspaceReleases(): Promise<PsbPendingWorkspaceReleasesRetryResult>;
  onPendingWorkspaceReleasesChanged(
    handler: (event: PsbPendingWorkspaceReleasesResult) => void,
  ): () => void;

  adminMekaTransferRecipients?(input: PsbWorkspaceRefRequest & { mekaReconcile?: true }): Promise<MekaWorkspaceTransferCandidates>;
  adminMekaTransferOccupancy?(input: MekaWorkspaceTransferRequest): Promise<MekaWorkspaceTransferResult>;
  adminContext(input?: MekaWorkspaceAdminContextRequest): Promise<PsbWorkspaceAdminContextResult>;
  onAdminContextChanged(
    handler: (event: PsbWorkspaceAdminContextChangedEvent) => void,
  ): () => void;
  adminStreamStart(input: PsbWorkspaceRefRequest & { mekaViewerOnly?: boolean }): Promise<PsbWorkspaceAdminStreamStartResult>;
  adminStreamStop(input: PsbWorkspaceRefRequest): Promise<void>;
  adminStreamStatus(input: PsbWorkspaceRefRequest): Promise<PsbWorkspaceAdminStreamStatusResult>;
  adminStreamInput(input: PsbWorkspaceAdminStreamInputRequest): Promise<void>;
  setAdminStreamCaptureActive(input: PsbWorkspaceAdminStreamCaptureRequest): Promise<void>;
  onAdminStreamEvent(handler: (event: PsbAdminStreamEvent) => void): () => void;
}

interface ElectronApiWithPsbRemote {
  readonly psbRemote?: PsbRemoteBridge;
}

export function tryGetPsbRemoteBridge(): PsbRemoteBridge | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { electronAPI?: ElectronApiWithPsbRemote }).electronAPI;
  return api?.psbRemote ?? null;
}

export function psbBridgeHasMethod<K extends keyof PsbRemoteBridge>(
  bridge: PsbRemoteBridge | null | undefined,
  method: K,
): bridge is PsbRemoteBridge & Required<Pick<PsbRemoteBridge, K>> {
  if (!bridge) return false;
  return typeof (bridge as unknown as Record<string, unknown>)[method] === 'function';
}

export function getPsbRemoteBridge(): PsbRemoteBridge {
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge) {
    throw new Error('[PSB_REMOTE_BRIDGE_MISSING] the PSB remote workspace bridge is unavailable');
  }
  return bridge;
}
