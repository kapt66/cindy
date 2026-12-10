import { psbBridgeHasMethod, tryGetPsbRemoteBridge } from '../bridge';
import type {
  PsbOccupyWorkspaceResult,
  PsbStreamEvent,
  PsbWorkspaceNoteUpdateRequest,
  PsbWorkspaceNoteUpdateResult,
  PsbWorkspaceRefRequest,
  PsbWorkspaceUnityPlaymodeRequest,
  PsbWorkspaceUnityPlaymodeResult,
} from '../../../../shared/psb-remote-workspace';
import type {
  PsbWorkspaceAdminContext,
  PsbWorkspaceAdminContextChangedEvent,
  MekaWorkspaceAdminContextRequest,
  PsbWorkspaceAdminContextResult,
  PsbWorkspaceAdminStreamStartResult,
  PsbWorkspaceAdminStreamStatus,
  PsbWorkspaceAdminStreamStatusResult,
} from '../../../../shared/psb-workspace-admin';
import {
  psbAdminContextAvailability,
  psbAdminContextIsStale,
  readPsbAdminStreamStatus,
} from '../../../../shared/psb-workspace-admin';
import type {
  MekaWorkspaceServerLogsRequest,
  MekaWorkspaceServerLogsResult,
  PsbAdminWorkspaceServerBridge,
  PsbWorkspaceServerStatusResult,
} from '../../../../shared/psb-workspace-server';

export interface PsbWorkspaceAdminBridge {
  adminContext(input: MekaWorkspaceAdminContextRequest): Promise<PsbWorkspaceAdminContextResult>;
  onAdminContextChanged(
    handler: (event: PsbWorkspaceAdminContextChangedEvent) => void,
  ): () => void;
  adminStreamStart(input: { workspaceId: string; mekaViewerOnly?: boolean }): Promise<PsbWorkspaceAdminStreamStartResult>;
  adminStreamStop(input: { workspaceId: string }): Promise<void>;
  adminStreamStatus(input: { workspaceId: string }): Promise<PsbWorkspaceAdminStreamStatusResult>;
  onAdminStreamEvent(handler: (event: PsbStreamEvent) => void): () => void;
  occupyWorkspace(input: PsbWorkspaceRefRequest): Promise<PsbOccupyWorkspaceResult>;
  updateWorkspaceNote?(input: PsbWorkspaceNoteUpdateRequest): Promise<PsbWorkspaceNoteUpdateResult>;
  unityPlaymode?(input: PsbWorkspaceUnityPlaymodeRequest): Promise<PsbWorkspaceUnityPlaymodeResult>;
  releaseWorkspace(input: PsbWorkspaceRefRequest): Promise<PsbOccupyWorkspaceResult>;
  openWebWorkspace(input: { workspaceId: string }): Promise<void>;
  serverStatus?(input: { workspaceId: string }): Promise<PsbWorkspaceServerStatusResult>;
  mekaServerLogs?(input: MekaWorkspaceServerLogsRequest): Promise<MekaWorkspaceServerLogsResult>;
  mekaCancelServerLogs?(mekaRequestId: string): Promise<void>;
}

export function workspaceAdminHasServerBridge(
  bridge: PsbWorkspaceAdminBridge | null | undefined,
): bridge is PsbWorkspaceAdminBridge & Required<Pick<PsbWorkspaceAdminBridge, 'serverStatus'>> {
  return !!bridge && typeof bridge.serverStatus === 'function';
}

export type WorkspaceAdminStreamStatus = PsbWorkspaceAdminStreamStatus;

export interface WorkspaceAdminStreamStart {
  readonly status: PsbWorkspaceAdminStreamStatus;
  readonly viewerSessionId: string | null;
}

const adminBridgeCache = new WeakMap<object, PsbWorkspaceAdminBridge>();

export function tryGetPsbWorkspaceAdminBridge(): PsbWorkspaceAdminBridge | null {
  const bridge = tryGetPsbRemoteBridge();
  if (!bridge) return null;
  const cached = adminBridgeCache.get(bridge);
  if (cached) return cached;
  const required = [
    'adminContext',
    'onAdminContextChanged',
    'adminStreamStart',
    'adminStreamStop',
    'adminStreamStatus',
    'onAdminStreamEvent',
    'occupyWorkspace',
    'releaseWorkspace',
    'openWebWorkspace',
  ] as const;
  for (const method of required) {
    if (!psbBridgeHasMethod(bridge, method)) return null;
  }
  const wrapper: PsbWorkspaceAdminBridge = {
    adminContext: (input) => bridge.adminContext(input),
    onAdminContextChanged: (handler) => bridge.onAdminContextChanged(handler),
    adminStreamStart: (input) => bridge.adminStreamStart(input),
    adminStreamStop: (input) => bridge.adminStreamStop(input),
    adminStreamStatus: (input) => bridge.adminStreamStatus(input),
    onAdminStreamEvent: (handler) => bridge.onAdminStreamEvent(handler),
    occupyWorkspace: (input) => bridge.occupyWorkspace(input),
    ...(typeof bridge.updateWorkspaceNote === 'function'
      ? { updateWorkspaceNote: (input) => bridge.updateWorkspaceNote!(input) }
      : {}),
    ...(typeof bridge.unityPlaymode === 'function'
      ? { unityPlaymode: (input) => bridge.unityPlaymode!(input) }
      : {}),
    releaseWorkspace: (input) => bridge.releaseWorkspace(input),
    openWebWorkspace: (input) => bridge.openWebWorkspace(input),
  };
  const serverBridge = bridge as unknown as Partial<PsbAdminWorkspaceServerBridge>;
  if (typeof serverBridge.mekaWorkspaceServerLogs === 'function') {
    wrapper.mekaServerLogs = (input) => serverBridge.mekaWorkspaceServerLogs!(input);
  }
  if (typeof serverBridge.mekaCancelWorkspaceServerLogs === 'function') {
    wrapper.mekaCancelServerLogs = (mekaRequestId) => serverBridge.mekaCancelWorkspaceServerLogs!(mekaRequestId);
  }
  if (typeof serverBridge.workspaceServerStatus === 'function') {
    wrapper.serverStatus = (input) => serverBridge.workspaceServerStatus!(input);
  }
  adminBridgeCache.set(bridge, wrapper);
  return wrapper;
}

export function normalizeWorkspaceAdminContext(
  value: PsbWorkspaceAdminContextResult | PsbWorkspaceAdminContextChangedEvent | null | undefined,
): PsbWorkspaceAdminContext | null {
  const context = value?.context ?? null;
  if (!context || typeof context.workspaceId !== 'string' || !context.workspaceId.trim()) {
    return null;
  }
  const availability = psbAdminContextAvailability(context);
  const stale = psbAdminContextIsStale(context);
  return {
    ...context,
    stale,
    availability,
    staleReason: context.staleReason ?? null,
    snapshotSavedAt: context.snapshotSavedAt ?? null,
    workspaceIdKnown: context.workspaceIdKnown !== false,
  };
}

export function normalizeWorkspaceAdminStreamStatus(
  value: PsbWorkspaceAdminStreamStatusResult | null | undefined,
): PsbWorkspaceAdminStreamStatus | null {
  if (!value) return null;
  return readPsbAdminStreamStatus(value.status);
}

export function normalizeWorkspaceAdminStreamStart(
  value: PsbWorkspaceAdminStreamStartResult | null | undefined,
): WorkspaceAdminStreamStart | null {
  if (!value) return null;
  const status = readPsbAdminStreamStatus(value.status);
  if (!status) return null;
  return {
    status,
    viewerSessionId:
      typeof value.viewerSessionId === 'string' && value.viewerSessionId
        ? value.viewerSessionId
        : null,
  };
}
