import {
  isPsbDesktopSessionState,
  isPsbStreamReasonCode,
} from './psb-remote-workspace';
import type {
  PsbDesktopSessionState,
  PsbRemoteWorkspace,
  PsbSessionStreamStatus,
  PsbStreamEvent,
  PsbStreamReasonCode,
  PsbWorkspaceState,
} from './psb-remote-workspace';

export const PSB_ADMIN_CHANNELS = {
  CONTEXT: 'psb-remote:admin-context',
  MEKA_TRANSFER_RECIPIENTS: 'psb-remote:admin-meka-transfer-recipients',
  MEKA_TRANSFER_OCCUPANCY: 'psb-remote:admin-meka-transfer-occupancy',
  CONTEXT_CHANGED: 'psb-remote:admin-context-changed',
  STREAM_START: 'psb-remote:admin-stream-start',
  STREAM_STOP: 'psb-remote:admin-stream-stop',
  STREAM_STATUS: 'psb-remote:admin-stream-status',
  STREAM_EVENT: 'psb-remote:admin-stream-event',
  STREAM_INPUT: 'psb-remote:admin-stream-input',
  STREAM_CAPTURE: 'psb-remote:admin-stream-capture',
  SERVER_STATUS: 'psb-remote:admin-server-status',
  MEKA_SERVER_LOGS: 'psb-remote:meka-server-logs',
  MEKA_SERVER_LOGS_CANCEL: 'psb-remote:meka-server-logs-cancel',
} as const;

export type PsbAdminChannel = keyof typeof PSB_ADMIN_CHANNELS;

export interface PsbWorkspaceAdminOccupancy {
  readonly occupied: boolean;
  readonly byMe: boolean;
  readonly personName: string;
  readonly mekaTransferSnapshot?: MekaWorkspaceTransferSnapshot;
}

export type MekaAdminOtherWorkspace = Pick<
  PsbRemoteWorkspace,
  'id' | 'title' | 'directoryName' | 'clientName' | 'clientOnline' | 'state' | 'usable' | 'unusableReason'
> & {
  readonly note?: string;
  readonly occupancy: PsbWorkspaceAdminOccupancy & { readonly occupiedAt: number | null };
};

export interface MekaWorkspaceTransferSnapshot {
  readonly expectedPersonId: string;
  readonly expectedOccupiedAt: number;
}

export interface MekaWorkspaceTransferRequest extends MekaWorkspaceTransferSnapshot {
  readonly workspaceId: string;
  readonly recipientId: string;
  readonly force?: boolean;
}

export interface MekaWorkspaceTransferRecipient {
  readonly personId: string;
  readonly name: string;
}

export type MekaWorkspaceTransferCandidates =
  | readonly MekaWorkspaceTransferRecipient[]
  | { readonly kind: 'pending' | 'meka-cleared' };

export type MekaWorkspaceTransferResult =
  | { readonly kind: 'transferred' }
  | { readonly kind: 'rejected'; readonly reason:
      | 'occupancy-changed' | 'busy' | 'unavailable'
      | 'unsupported' | 'forbidden' | 'release-failed' | 'force-in-progress' }
  | { readonly kind: 'pending' };

export type PsbWorkspaceAdminDesktopSession = PsbDesktopSessionState | null;

export type PsbWorkspaceAdminContextSource = 'session' | 'last-used';

export type PsbWorkspaceAdminAvailability = 'live' | 'unavailable' | 'missing';

export type PsbWorkspaceAdminStaleReason =
  | 'list-failed'
  | 'workspace-missing'
  | 'session-unreadable'
  | 'snapshot-only'
  | 'unknown-workspace';

export interface PsbWorkspaceAdminContext {
  readonly workspaceId: string;
  readonly mekaClientId?: string;
  readonly clientName: string;
  readonly clientOnline: boolean;
  readonly title: string;
  readonly note?: string;
  readonly templateTitle: string | null;
  readonly directoryName: string;
  readonly state: PsbWorkspaceState | null;
  readonly occupancy: PsbWorkspaceAdminOccupancy;
  readonly mekaOverview?: {
    readonly readsAvailable?: boolean;
    readonly occupiedAt: number | null;
    readonly sessionCount: number | null;
    readonly captureActive: boolean | null;
    readonly otherWorkspaces?: readonly MekaAdminOtherWorkspace[] | null;
  };
  readonly desktopSession: PsbWorkspaceAdminDesktopSession;
  readonly reasonCode: PsbStreamReasonCode | null;
  readonly lastErrorZh: string | null;
  readonly source: PsbWorkspaceAdminContextSource;
  readonly viewerSessionId: string | null;
  readonly stale: boolean;
  readonly availability?: PsbWorkspaceAdminAvailability;
  readonly staleReason?: PsbWorkspaceAdminStaleReason | null;
  readonly snapshotSavedAt?: string | null;
  readonly workspaceIdKnown?: boolean;
}

export interface PsbWorkspaceAdminContextResult {
  readonly context: PsbWorkspaceAdminContext | null;
  readonly mekaViewerCount?: {
    readonly workspaceId: string;
    readonly subscribers: number | null;
  };
  readonly mekaOtherWorkspaces?: {
    readonly workspaceId: string;
    readonly workspaces: readonly MekaAdminOtherWorkspace[] | null;
  };
}

export interface MekaWorkspaceAdminContextRequest {
  readonly localSessionId?: string | null;
  readonly mekaReadViewerCount?: boolean;
  readonly mekaReadOtherWorkspaces?: boolean;
}

export interface PsbWorkspaceAdminContextChangedEvent {
  readonly context: PsbWorkspaceAdminContext | null;
  readonly localSessionId: string | null;
}

export type PsbWorkspaceAdminStreamStatus = PsbSessionStreamStatus;

export interface PsbWorkspaceAdminStreamStatusResult {
  readonly status: PsbWorkspaceAdminStreamStatus | null;
  readonly viewerSessionId: string | null;
}

export interface PsbWorkspaceAdminStreamStartResult {
  readonly status: PsbWorkspaceAdminStreamStatus;
  readonly workspaceId: string;
  readonly viewerSessionId: string;
}

export const PSB_ADMIN_INTERNAL_STREAM_SESSION_TITLE = 'Cindy 观看端 · 内部串流订阅';

export function psbAdminStreamStatusFallback(): PsbWorkspaceAdminStreamStatus {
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

export function psbAdminStreamStatusFromPsb(
  status: PsbSessionStreamStatus,
): PsbWorkspaceAdminStreamStatus {
  return {
    ...status,
    capability: status.capability === true,
    active: status.active === true,
    desktopSession: status.desktopSession ?? null,
    reasonCode: status.reasonCode ?? null,
  };
}

export function readPsbAdminStreamStatus(value: unknown): PsbWorkspaceAdminStreamStatus | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const status = value as Partial<Record<keyof PsbSessionStreamStatus, unknown>>;
  if (typeof status.capability !== 'boolean' || typeof status.active !== 'boolean') return null;
  return {
    capability: status.capability,
    active: status.active,
    width: typeof status.width === 'number' ? status.width : null,
    height: typeof status.height === 'number' ? status.height : null,
    fps: typeof status.fps === 'number' ? status.fps : null,
    encoder: typeof status.encoder === 'string' ? status.encoder : null,
    lastErrorZh: typeof status.lastErrorZh === 'string' ? status.lastErrorZh : null,
    desktopSession: isPsbDesktopSessionState(status.desktopSession) ? status.desktopSession : null,
    reasonCode: isPsbStreamReasonCode(status.reasonCode) ? status.reasonCode : null,
  };
}

export type PsbAdminStreamEvent = PsbStreamEvent;

export const PSB_ADMIN_STALE_COPY_KEYS = {
  missing: {
    title: 'remoteWorkspace.admin.staleMissingTitle',
    hint: 'remoteWorkspace.admin.staleMissingHint',
    action: 'remoteWorkspace.admin.staleMissingAction',
  },
  unavailable: {
    title: 'remoteWorkspace.admin.staleUnavailableTitle',
    hint: 'remoteWorkspace.admin.staleUnavailableHint',
    action: 'remoteWorkspace.admin.staleUnavailableAction',
  },
} as const;

export type PsbAdminStaleCopyKind = keyof typeof PSB_ADMIN_STALE_COPY_KEYS;

export function psbAdminContextAvailability(
  context: PsbWorkspaceAdminContext,
): PsbWorkspaceAdminAvailability {
  const availability = context.availability;
  if (availability === 'live' || availability === 'unavailable' || availability === 'missing') {
    return availability;
  }
  return context.stale === true ? 'unavailable' : 'live';
}

export function psbAdminContextIsStale(context: PsbWorkspaceAdminContext): boolean {
  return psbAdminContextAvailability(context) !== 'live';
}

export function psbAdminContextCanOperate(context: PsbWorkspaceAdminContext | null): boolean {
  if (!context) return false;
  if (context.workspaceIdKnown === false) return false;
  return psbAdminContextAvailability(context) === 'live';
}

export function psbAdminContextStaleCopyKind(
  context: PsbWorkspaceAdminContext,
): PsbAdminStaleCopyKind | null {
  const availability = psbAdminContextAvailability(context);
  if (availability === 'missing') return 'missing';
  if (availability === 'unavailable') return 'unavailable';
  return null;
}

export function psbAdminContextActionBlockedKey(
  context: PsbWorkspaceAdminContext | null,
): string | null {
  if (psbAdminContextCanOperate(context)) return null;
  if (context && context.workspaceIdKnown === false) {
    return 'remoteWorkspace.admin.staleUnknownWorkspaceAction';
  }
  const kind = context ? psbAdminContextStaleCopyKind(context) : null;
  return kind ? PSB_ADMIN_STALE_COPY_KEYS[kind].action : 'remoteWorkspace.admin.staleUnavailableAction';
}


export const PSB_STREAM_INPUT_KINDS = [
  'pointermove',
  'pointerdown',
  'pointerup',
  'wheel',
  'keydown',
  'keyup',
  'relative',
] as const;

export type PsbStreamInputKind = (typeof PSB_STREAM_INPUT_KINDS)[number];

export const PSB_STREAM_INPUT_MAX_FRAME_BYTES = 4096;

export interface PsbWorkspaceAdminStreamInputRequest {
  readonly workspaceId: string;
  readonly event: Record<string, unknown>;
}

export type PsbStreamInputEventValidation =
  | { readonly ok: true; readonly event: Record<string, unknown> }
  | { readonly ok: false; readonly reason: string };

const streamInputTextEncoder = new TextEncoder();

export function validatePsbStreamInputEvent(raw: unknown): PsbStreamInputEventValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'event must be an object' };
  }
  const event = raw as Record<string, unknown>;
  const kind = event['kind'];
  if (typeof kind !== 'string' || !(PSB_STREAM_INPUT_KINDS as readonly string[]).includes(kind)) {
    return {
      ok: false,
      reason: `event.kind must be one of ${PSB_STREAM_INPUT_KINDS.join(' | ')}`,
    };
  }
  let frame: string | undefined;
  try {
    frame = JSON.stringify({ kind: 'input', event });
  } catch {
    return { ok: false, reason: 'event is not JSON serializable' };
  }
  if (typeof frame !== 'string') {
    return { ok: false, reason: 'event is not JSON serializable' };
  }
  const bytes = streamInputTextEncoder.encode(frame).byteLength;
  if (bytes > PSB_STREAM_INPUT_MAX_FRAME_BYTES) {
    return {
      ok: false,
      reason: `input frame is ${bytes} bytes (limit ${PSB_STREAM_INPUT_MAX_FRAME_BYTES})`,
    };
  }
  return { ok: true, event };
}

export interface PsbWorkspaceAdminStreamCaptureRequest {
  readonly active: boolean;
  readonly workspaceId?: string;
}

export const PSB_STREAM_CAPTURE_PASSTHROUGH_KEYS = ['Escape', 'F5', 'F11', 'F12'] as const;

export const PSB_STREAM_CAPTURE_PASSTHROUGH_CODES = ['KeyI', 'KeyJ', 'KeyC'] as const;

export interface PsbStreamCaptureKeyInput {
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const passthroughKeySet: ReadonlySet<string> = new Set<string>(PSB_STREAM_CAPTURE_PASSTHROUGH_KEYS);

export function psbStreamCaptureIsPassthroughInput(
  input: PsbStreamCaptureKeyInput,
  platform: string,
): boolean {
  if (passthroughKeySet.has(input.key) || passthroughKeySet.has(input.code)) return true;
  const darwin = platform === 'darwin';
  const modifiersMatch = darwin
    ? input.meta && input.alt && !input.control && !input.shift
    : input.control && input.shift && !input.meta && !input.alt;
  if (!modifiersMatch) return false;
  return (PSB_STREAM_CAPTURE_PASSTHROUGH_CODES as readonly string[]).includes(input.code);
}
