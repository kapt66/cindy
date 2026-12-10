import { getDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { getLastCreatedTaskWorkspace } from '@/state/lastCreatedTaskWorkspace';
import type { DialogueDeviceTarget } from './dialogueCreateTarget';

export interface NewMakerDialogueTargetRequest {
  requestId: string;
  deviceId: string | null;
  deviceName: string | null;
  preserveWorkspaceIfSameDevice?: boolean;
  workingDir?: string | null;
  explicitNoProject?: boolean;
}

export type NewMakerLegacyDialogueTargetRequest = Partial<NewMakerDialogueTargetRequest>;

export interface NewMakerWorkspaceTargetRequest {
  requestId: string;
  deviceId: string | null;
  deviceName: string | null;
  remoteHostId?: string | null;
  workingDir: string | null;
  explicitNoProject: boolean;
  preserveWorkspaceIfSameDevice?: boolean;
  rememberDeviceWorkspace?: boolean;
}

export interface NewMakerFolderPickerRequest {
  requestId: string;
}

export interface NewMakerPsbRouteTarget {
  workspaceId: string;
  clientId: string;
  clientName: string;
  workspaceTitle: string;
  directoryName: string | null;
}

export type NewMakerNavigationIntent =
  | ({ kind: 'dialogue' } & NewMakerDialogueTargetRequest)
  | ({ kind: 'folderPicker' } & NewMakerFolderPickerRequest)
  | ({ kind: 'psbTarget'; requestId: string } & NewMakerPsbRouteTarget);

export interface NewMakerRouteState {
  workspacePrompt?: 'generic' | 'dialogue' | 'meka' | 'project';
  newMakerIntent?: NewMakerNavigationIntent;
  dialogueTargetRequest?: NewMakerLegacyDialogueTargetRequest;
  workspaceTargetRequest?: NewMakerWorkspaceTargetRequest;
  restoreLastCreatedWorkspace?: true;
  folderPickerRequest?: NewMakerFolderPickerRequest;
  psbTarget?: NewMakerPsbRouteTarget;
}

export function shouldPrefillDefaultNewTaskWorkingDir(
  state: unknown,
  draft: {
    workingDir: string | null;
    explicitNoProject?: boolean;
    remoteHostId?: string | null;
    deviceLinkDeviceId?: string | null;
    psbTarget?: unknown;
    psbChannelSelected?: boolean;
  },
): boolean {
  if (
    !state ||
    typeof state !== 'object' ||
    (state as NewMakerRouteState).workspacePrompt !== 'generic'
  ) {
    return false;
  }
  if (readNewMakerWorkspaceTargetRequest(state) || readNewMakerNavigationIntent(state)?.kind === 'psbTarget') {
    return false;
  }
  const request = readNewMakerDialogueTargetRequest(state);
  return (
    (!request || request.deviceId === null) &&
    !draft.workingDir &&
    !draft.explicitNoProject &&
    !draft.remoteHostId &&
    !draft.deviceLinkDeviceId &&
    !draft.psbTarget &&
    draft.psbChannelSelected !== true
  );
}


let dialogueTargetRequestSequence = 0;
let workspaceTargetRequestSequence = 0;
let folderPickerRequestSequence = 0;
let psbTargetRequestSequence = 0;

export function isSameNewMakerDevice(
  deviceId: string | null,
  draft: { deviceLinkDeviceId?: string | null; remoteHostId?: string | null },
  remoteHostId: string | null = null,
): boolean {
  return (draft.remoteHostId ?? null) === remoteHostId && deviceId === (draft.deviceLinkDeviceId ?? null);
}

function readRequestId(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const requestId = (value as Record<string, unknown>).requestId;
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : null;
}

function parsePsbRouteTarget(value: unknown): NewMakerPsbRouteTarget | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const text = (input: unknown): string => (typeof input === 'string' ? input.trim() : '');
  const workspaceId = text(record.workspaceId);
  if (!workspaceId) return null;
  return {
    workspaceId,
    clientId: text(record.clientId),
    clientName: text(record.clientName),
    workspaceTitle: text(record.workspaceTitle),
    directoryName: text(record.directoryName) || null,
  };
}

export function makeEntryNewMakerRouteState(
  ownerId: string | null = getDataOwnerGeneration().dataOwnerId,
): NewMakerRouteState {
  if (getLastCreatedTaskWorkspace(ownerId)) {
    return { workspacePrompt: 'generic', restoreLastCreatedWorkspace: true };
  }
  return { workspacePrompt: 'generic' };
}

function parseDialogueIntent(value: unknown): NewMakerNavigationIntent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const requestId = readRequestId(value);
  if (!requestId) return null;
  const deviceId = record.deviceId;
  const deviceName = record.deviceName;
  if (deviceId !== null && (typeof deviceId !== 'string' || deviceId.length === 0)) return null;
  if (deviceName !== null && typeof deviceName !== 'string') return null;
  if (deviceId === null && deviceName !== null) return null;
  const rawWorkingDir = record.workingDir;
  if (rawWorkingDir !== undefined && rawWorkingDir !== null) {
    if (deviceId === null || typeof rawWorkingDir !== 'string' || rawWorkingDir.trim().length === 0) {
      return null;
    }
  }
  const workingDir = typeof rawWorkingDir === 'string' ? rawWorkingDir : null;
  if (record.explicitNoProject !== undefined && typeof record.explicitNoProject !== 'boolean') {
    return null;
  }
  if (record.explicitNoProject === true && (deviceId === null || workingDir !== null)) {
    return null;
  }
  return {
    kind: 'dialogue',
    requestId,
    deviceId,
    deviceName,
    ...(record.preserveWorkspaceIfSameDevice === true
      ? { preserveWorkspaceIfSameDevice: true }
      : {}),
    ...(workingDir ? { workingDir } : {}),
    ...(record.explicitNoProject === true ? { explicitNoProject: true } : {}),
  };
}

function parseIntent(value: unknown): NewMakerNavigationIntent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const kind = (value as Record<string, unknown>).kind;
  if (kind === 'dialogue') return parseDialogueIntent(value);
  if (kind === 'folderPicker') {
    const requestId = readRequestId(value);
    return requestId ? { kind: 'folderPicker', requestId } : null;
  }
  if (kind === 'psbTarget') {
    const target = parsePsbRouteTarget(value);
    if (!target) return null;
    const requestId = readRequestId(value) ?? `psb:${target.workspaceId}`;
    return { kind: 'psbTarget', requestId, ...target };
  }
  return null;
}

export function makeProjectNewMakerRouteState(target: {
  deviceId?: string | null;
  deviceName?: string | null;
  remoteHostId?: string | null;
  workingDir: string;
  rememberDeviceWorkspace?: boolean;
}): NewMakerRouteState & { workspaceTargetRequest: NewMakerWorkspaceTargetRequest } {
  workspaceTargetRequestSequence += 1;
  const deviceId =
    typeof target.deviceId === 'string' && target.deviceId.trim().length > 0
      ? target.deviceId.trim()
      : null;
  const deviceName =
    deviceId !== null
      ? (typeof target.deviceName === 'string' && target.deviceName.trim().length > 0
          ? target.deviceName.trim()
          : deviceId)
      : null;
  const workingDir = target.workingDir.trim();
  const remoteHostId =
    deviceId === null && typeof target.remoteHostId === 'string' && target.remoteHostId.trim().length > 0
      ? target.remoteHostId.trim()
      : null;
  return {
    workspacePrompt: 'project',
    workspaceTargetRequest: {
      requestId: `${Date.now()}-${workspaceTargetRequestSequence}`,
      deviceId,
      deviceName,
      ...(remoteHostId ? { remoteHostId } : {}),
      workingDir,
      explicitNoProject: false,
      ...(target.rememberDeviceWorkspace !== false ? { rememberDeviceWorkspace: true } : {}),
    },
  };
}

export function makeExplicitDialogueWorkspaceRouteState(target: {
  deviceId?: string | null;
  deviceName?: string | null;
  preserveWorkspaceIfSameDevice?: boolean;
  rememberDeviceWorkspace?: boolean;
}): NewMakerRouteState & { workspaceTargetRequest: NewMakerWorkspaceTargetRequest } {
  workspaceTargetRequestSequence += 1;
  const deviceId =
    typeof target.deviceId === 'string' && target.deviceId.trim().length > 0
      ? target.deviceId.trim()
      : null;
  const deviceName =
    deviceId !== null
      ? (typeof target.deviceName === 'string' && target.deviceName.trim().length > 0
          ? target.deviceName.trim()
          : deviceId)
      : null;
  return {
    workspacePrompt: 'dialogue',
    workspaceTargetRequest: {
      requestId: `${Date.now()}-${workspaceTargetRequestSequence}`,
      deviceId,
      deviceName,
      workingDir: null,
      explicitNoProject: true,
      ...(target.preserveWorkspaceIfSameDevice === true ? { preserveWorkspaceIfSameDevice: true } : {}),
      ...(target.rememberDeviceWorkspace === true ? { rememberDeviceWorkspace: true } : {}),
    },
  };
}

export function readNewMakerWorkspaceTargetRequest(
  state: unknown,
): NewMakerWorkspaceTargetRequest | null {
  if (!state || typeof state !== 'object') return null;
  const request = (state as Record<string, unknown>).workspaceTargetRequest;
  if (!request || typeof request !== 'object') return null;
  const record = request as Record<string, unknown>;
  if (typeof record.requestId !== 'string' || record.requestId.length === 0) return null;
  const deviceId = record.deviceId;
  const deviceName = record.deviceName;
  if (deviceId !== null && (typeof deviceId !== 'string' || deviceId.trim().length === 0)) return null;
  if (deviceName !== null && typeof deviceName !== 'string') return null;
  if (deviceId === null && deviceName !== null) return null;
  const rawWorkingDir = record.workingDir;
  if (rawWorkingDir !== null && (typeof rawWorkingDir !== 'string' || rawWorkingDir.trim().length === 0)) {
    return null;
  }
  const workingDir = typeof rawWorkingDir === 'string' ? rawWorkingDir.trim() : null;
  if (typeof record.explicitNoProject !== 'boolean') return null;
  if (workingDir !== null && record.explicitNoProject) return null;
  const rawRemoteHostId = record.remoteHostId;
  if (rawRemoteHostId !== undefined && rawRemoteHostId !== null) {
    if (
      deviceId !== null ||
      workingDir === null ||
      typeof rawRemoteHostId !== 'string' ||
      rawRemoteHostId.trim().length === 0
    ) {
      return null;
    }
  }
  const remoteHostId = typeof rawRemoteHostId === 'string' ? rawRemoteHostId.trim() : null;
  return {
    requestId: record.requestId,
    deviceId: deviceId === null ? null : deviceId.trim(),
    deviceName: deviceId === null ? null : (deviceName?.trim() || deviceId.trim()),
    ...(remoteHostId ? { remoteHostId } : {}),
    workingDir,
    explicitNoProject: record.explicitNoProject,
    ...(record.preserveWorkspaceIfSameDevice === true ? { preserveWorkspaceIfSameDevice: true } : {}),
    ...(record.rememberDeviceWorkspace === true ? { rememberDeviceWorkspace: true } : {}),
  };
}

export function consumeNewMakerWorkspaceTargetRequest(state: unknown): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  if (!Object.prototype.hasOwnProperty.call(state, 'workspaceTargetRequest')) return state;
  const remainingState = { ...(state as Record<string, unknown>) };
  delete remainingState.workspaceTargetRequest;
  return remainingState;
}

export function readNewMakerNavigationIntent(state: unknown): NewMakerNavigationIntent | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const record = state as Record<string, unknown>;
  const written = parseIntent(record.newMakerIntent);
  if (written) {
    if (written.kind === 'dialogue' && record.dialogueTargetRequest
      && typeof record.dialogueTargetRequest === 'object' && !Array.isArray(record.dialogueTargetRequest)) {
      const legacy = record.dialogueTargetRequest as Record<string, unknown>;
      return {
        ...written,
        ...(!written.preserveWorkspaceIfSameDevice && legacy.preserveWorkspaceIfSameDevice === true
          ? { preserveWorkspaceIfSameDevice: true }
          : {}),
        ...(!written.workingDir && typeof legacy.workingDir === 'string' && legacy.workingDir.trim().length > 0
          ? { workingDir: legacy.workingDir }
          : {}),
        ...(!written.explicitNoProject && legacy.explicitNoProject === true
          ? { explicitNoProject: true }
          : {}),
      };
    }
    return written;
  }
  const dialogue = parseDialogueIntent(record.dialogueTargetRequest);
  if (dialogue) return dialogue;
  const folderRequestId = readRequestId(record.folderPickerRequest);
  if (folderRequestId) return { kind: 'folderPicker', requestId: folderRequestId };
  const psb = parsePsbRouteTarget(record.psbTarget);
  if (psb) return { kind: 'psbTarget', requestId: `psb:${psb.workspaceId}`, ...psb };
  return null;
}

export function consumeNewMakerNavigationIntent(
  state: unknown,
  intent: NewMakerNavigationIntent,
): unknown {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return state;
  const record = { ...(state as Record<string, unknown>) };
  let changed = false;
  const written = record.newMakerIntent;
  if (readRequestId(written) === intent.requestId) {
    delete record.newMakerIntent;
    changed = true;
  }
  const legacyKey =
    intent.kind === 'dialogue'
      ? 'dialogueTargetRequest'
      : intent.kind === 'folderPicker'
        ? 'folderPickerRequest'
        : 'psbTarget';
  const legacy = record[legacyKey];
  if (legacy !== undefined) {
    const matches =
      intent.kind === 'psbTarget'
        ? written === undefined
        : readRequestId(legacy) === intent.requestId;
    if (matches) {
      delete record[legacyKey];
      changed = true;
    }
  }
  return changed ? record : state;
}

function makeIntentRequestId(prefix: string, sequence: number): string {
  return `${prefix}:${Date.now()}-${sequence}`;
}

export function makeDialogueNewMakerRouteState(
  target: DialogueDeviceTarget | null,
): NewMakerRouteState & { newMakerIntent: NewMakerNavigationIntent } {
  dialogueTargetRequestSequence += 1;
  return {
    workspacePrompt: 'dialogue',
    newMakerIntent: {
      kind: 'dialogue',
      requestId: makeIntentRequestId('dialogue', dialogueTargetRequestSequence),
      deviceId: target?.deviceId ?? null,
      deviceName: target?.deviceName ?? null,
    },
  };
}

export function makeFolderPickerNewMakerRouteState(): NewMakerRouteState {
  folderPickerRequestSequence += 1;
  return {
    workspacePrompt: 'generic',
    newMakerIntent: {
      kind: 'folderPicker',
      requestId: makeIntentRequestId('picker', folderPickerRequestSequence),
    },
  };
}

export function makePsbTargetNewMakerRouteState(
  target: NewMakerPsbRouteTarget,
): NewMakerRouteState & { newMakerIntent: NewMakerNavigationIntent } {
  return {
    workspacePrompt: 'generic',
    newMakerIntent: {
      kind: 'psbTarget',
      requestId: makeIntentRequestId(`psb:${target.workspaceId}`, (psbTargetRequestSequence += 1)),
      ...target,
    },
  };
}

export function readNewMakerFolderPickerRequest(
  state: unknown,
): NewMakerFolderPickerRequest | null {
  const intent = readNewMakerNavigationIntent(state);
  return intent?.kind === 'folderPicker' ? { requestId: intent.requestId } : null;
}

export function consumeNewMakerFolderPickerRequest(state: unknown): unknown {
  const intent = readNewMakerNavigationIntent(state);
  return intent?.kind === 'folderPicker' ? consumeNewMakerNavigationIntent(state, intent) : state;
}

export function readNewMakerDialogueTargetRequest(
  state: unknown,
): NewMakerDialogueTargetRequest | null {
  const intent = readNewMakerNavigationIntent(state);
  if (intent?.kind !== 'dialogue') return null;
  return {
    requestId: intent.requestId,
    deviceId: intent.deviceId,
    deviceName: intent.deviceName,
    ...(intent.preserveWorkspaceIfSameDevice ? { preserveWorkspaceIfSameDevice: true } : {}),
    ...(intent.workingDir ? { workingDir: intent.workingDir } : {}),
    ...(intent.explicitNoProject ? { explicitNoProject: true } : {}),
  };
}

export function consumeNewMakerDialogueTargetRequest(state: unknown): unknown {
  const intent = readNewMakerNavigationIntent(state);
  return intent?.kind === 'dialogue' ? consumeNewMakerNavigationIntent(state, intent) : state;
}

