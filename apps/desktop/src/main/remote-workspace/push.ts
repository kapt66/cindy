import { BrowserWindow, webContents } from 'electron';

import {
  PSB_REMOTE_CHANNELS,
  type PsbPendingWorkspaceReleasesResult,
  type PsbSessionsReboundEvent,
  type PsbStreamEvent,
  type PsbWorkspaceChangedEvent,
} from '../../shared/psb-remote-workspace.js';
import {
  PSB_ADMIN_CHANNELS,
  type PsbWorkspaceAdminContextChangedEvent,
} from '../../shared/psb-workspace-admin.js';
import type { PsbWorkspaceVcsNoticeEvent } from '../../shared/psb-workspace-vcs.js';
import { isTrustedAppRendererWindow } from '../security/trustedAppRenderer.js';
import { createPsbStreamOwnerRegistry } from './streamOwners.js';

function broadcastToTrustedWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!isTrustedAppRendererWindow(win)) continue;
    win.webContents.send(channel, payload);
  }
}

function sendToTrustedWebContents(
  webContentsId: number,
  channel: string,
  payload: unknown,
): void {
  const contents = webContents.fromId(webContentsId);
  if (!contents || contents.isDestroyed()) return;
  const win = BrowserWindow.fromWebContents(contents);
  if (!win || !isTrustedAppRendererWindow(win)) return;
  contents.send(channel, payload);
}

const adminStreamFrameOwners = createPsbStreamOwnerRegistry();

export function registerPsbAdminStreamOwner(viewerSessionId: string, ownerId: number): void {
  adminStreamFrameOwners.add(viewerSessionId, ownerId);
}

export function releasePsbAdminStreamOwner(viewerSessionId: string, ownerId: number): void {
  adminStreamFrameOwners.remove(viewerSessionId, ownerId);
}

export function releasePsbStreamFrameOwnersForWebContents(ownerId: number): string[] {
  return adminStreamFrameOwners.removeOwner(ownerId);
}

export function broadcastPsbWorkspaceChanged(event: PsbWorkspaceChangedEvent): void {
  broadcastToTrustedWindows(PSB_REMOTE_CHANNELS.WORKSPACE_CHANGED, event);
}

export function broadcastPsbWorkspaceVcsNotice(event: PsbWorkspaceVcsNoticeEvent): void {
  broadcastToTrustedWindows(PSB_REMOTE_CHANNELS.WORKSPACE_VCS_NOTICE, event);
}

export function broadcastPsbSessionsRebound(event: PsbSessionsReboundEvent): void {
  broadcastToTrustedWindows(PSB_REMOTE_CHANNELS.SESSIONS_REBOUND, event);
}

export function broadcastPsbPendingReleasesChanged(
  event: PsbPendingWorkspaceReleasesResult,
): void {
  broadcastToTrustedWindows(PSB_REMOTE_CHANNELS.PENDING_RELEASES_CHANGED, event);
}

export function broadcastPsbAdminContextChanged(
  event: PsbWorkspaceAdminContextChangedEvent,
): void {
  broadcastToTrustedWindows(PSB_ADMIN_CHANNELS.CONTEXT_CHANGED, event);
}

const LOCAL_INTENT_STREAM_CLOSE_REASONS: ReadonlySet<string> = new Set([
  'client-stopped',
  'superseded',
]);

export function broadcastPsbAdminStreamEvent(event: PsbStreamEvent): void {
  if (event.type === 'frame' || event.type === 'cursor') {
    const owners = adminStreamFrameOwners.owners(event.sessionId);
    if (owners.length > 0) {
      for (const ownerId of owners) {
        sendToTrustedWebContents(ownerId, PSB_ADMIN_CHANNELS.STREAM_EVENT, event);
      }
      return;
    }
  }
  if (
    event.type === 'closed' &&
    event.reason !== null &&
    LOCAL_INTENT_STREAM_CLOSE_REASONS.has(event.reason)
  ) {
    for (const ownerId of adminStreamFrameOwners.owners(event.sessionId)) {
      sendToTrustedWebContents(ownerId, PSB_ADMIN_CHANNELS.STREAM_EVENT, event);
    }
    return;
  }
  broadcastToTrustedWindows(PSB_ADMIN_CHANNELS.STREAM_EVENT, event);
}
