import { isSharedTaskPeer } from '@cindy/device-link';
import type { Session } from '@/lib/ccAgent.types';
import { PSB_REMOTE_HOST_PREFIX } from '../../../shared/psb-remote-workspace';
import { resolveDraftTargetKind, type DraftTargetKind } from '@/state/newMakerDraft';
import { isRemoteSessionWriteBlocked } from './lib/remoteSessionWriteGuard';

export interface CollabEntryTarget {
  targetKind?: DraftTargetKind;
  workspaceKind?: string | null;
  workingDir?: string | null;
  orcaRole?: string | null;
  orcaRemoteWorker?: boolean;
  remoteHostId?: string | null;
  deviceLinkDeviceId?: string | null;
}

export interface CollabEntryPolicyScope {
  eligible: boolean;
  policyDeviceId?: string;
  skipProjectQuery: boolean;
}

const NOT_ELIGIBLE: CollabEntryPolicyScope = { eligible: false, skipProjectQuery: false };

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function isCollabUnsupportedRemote(remoteHostId: string | null): boolean {
  return remoteHostId !== null && remoteHostId.startsWith(PSB_REMOTE_HOST_PREFIX);
}

function targetKindOf(target: CollabEntryTarget): DraftTargetKind {
  if (target.targetKind) return target.targetKind;
  return resolveDraftTargetKind({
    remoteHostId: target.remoteHostId,
    deviceLinkDeviceId: target.deviceLinkDeviceId,
    workingDir: target.workingDir,
    explicitNoProject:
      target.workspaceKind === 'dialogue' && !nonEmpty(target.workingDir),
  });
}

export function resolveCollabEntryPolicy(target: CollabEntryTarget): CollabEntryPolicyScope {
  if (target.orcaRole === 'worker' || target.orcaRemoteWorker) return NOT_ELIGIBLE;
  if (target.workspaceKind !== 'project' && target.workspaceKind !== 'dialogue') {
    return NOT_ELIGIBLE;
  }
  const remoteHostId = nonEmpty(target.remoteHostId);
  if (targetKindOf(target) === 'psb' || isCollabUnsupportedRemote(remoteHostId)) {
    return NOT_ELIGIBLE;
  }
  const workingDir = nonEmpty(target.workingDir);
  if (target.workspaceKind === 'project' && workingDir === null) {
    return NOT_ELIGIBLE;
  }

  const deviceId = nonEmpty(target.deviceLinkDeviceId);
  return {
    eligible: true,
    ...(deviceId ? { policyDeviceId: deviceId } : {}),
    skipProjectQuery:
      remoteHostId !== null ||
      (target.workspaceKind === 'dialogue' && workingDir === null),
  };
}

export function isRemoteFirstTeamLead(
  session: Pick<Session, 'id' | 'status' | 'workspaceKind' | 'workingDir' | 'orcaRole' | 'orcaRemoteLead'
    | 'remoteHostId' | 'source' | 'deviceLinkDeviceId' | 'deviceLinkConnectionStatus'> | null | undefined,
  sessionId: string | null | undefined,
  deviceId: string,
): boolean {
  return Boolean(session && session.id === sessionId && session.status === 'active'
    && !session.orcaRole && !session.orcaRemoteLead && !session.remoteHostId
    && (!session.deviceLinkDeviceId || session.deviceLinkDeviceId === deviceId)
    && (!session.source || session.source === 'desktop')
    && !isRemoteSessionWriteBlocked(session) && resolveCollabEntryPolicy(session).eligible);
}

export function resolveRemoteFirstTeamDevice({
  session, sessionId, deviceId, mappedDeviceId, writeBlocked, companionChat, hostClientMode,
}: {
  session: Parameters<typeof isRemoteFirstTeamLead>[0];
  sessionId: string | null | undefined;
  deviceId?: string;
  mappedDeviceId: string | null | undefined;
  writeBlocked: boolean;
  companionChat: boolean;
  hostClientMode: boolean;
}): string | undefined {
  return deviceId && deviceId === mappedDeviceId && !isSharedTaskPeer(deviceId)
    && !writeBlocked && !companionChat && !hostClientMode
    && isRemoteFirstTeamLead(session, sessionId, deviceId) ? deviceId : undefined;
}
