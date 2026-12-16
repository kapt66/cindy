import { parseSharedTaskPeer } from '@cindy/device-link';
import { matchPath } from 'react-router-dom';
import { subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { resolveAgentIslandVisibleSessionIdFromPath } from '@/lib/agentIslandVisibleSessionRoute';
import type { Session } from '@/lib/ccAgent.types';
import { isArchivedOrcaWorkerSession } from '@/lib/orcaSessionIdentity';

interface ActiveMekaReviewSession {
  sessionId: string;
  deviceId: string | null;
  status: Session['status'];
  readOnly: boolean;
  remoteHostId: string | null;
}

let activeSession: ActiveMekaReviewSession | null = null;
subscribeDataOwnerGeneration(() => setActiveMekaReviewSession(null));

export function setActiveMekaReviewSession(session: ActiveMekaReviewSession | null): void {
  activeSession = session;
}

export function getActiveMekaReviewSession(): ActiveMekaReviewSession | null {
  return activeSession;
}

export function activeMekaReviewSessionId(pathname: string): string | undefined {
  const orcaSessionId = matchPath('/cc-agent/orca/:sessionId', pathname)?.params.sessionId;
  if (orcaSessionId === 'new') return undefined;
  return orcaSessionId ?? resolveAgentIslandVisibleSessionIdFromPath(pathname) ?? undefined;
}

export function deriveActiveMekaReviewSession(
  sessionId: string | undefined,
  requestedDeviceId: string | null,
  stickyDeviceId: string | undefined,
  localSession: Session | null,
  remoteSessions: readonly Session[],
): ActiveMekaReviewSession | null {
  if (!sessionId || (requestedDeviceId === 'local' && stickyDeviceId)) return null;
  const localOnly = requestedDeviceId === 'local';
  const deviceId = localOnly ? undefined : requestedDeviceId || stickyDeviceId;
  const localRow = localSession?.id === sessionId ? localSession : null;
  const remoteRow = localOnly ? undefined : remoteSessions.find(row => row.id === sessionId &&
    (!deviceId || row.deviceLinkDeviceId === deviceId));
  const session = deviceId ? remoteRow : localRow ?? remoteRow;
  return session ? {
    sessionId,
    deviceId: deviceId ?? session.deviceLinkDeviceId ?? null,
    status: session.status,
    readOnly: Boolean(session.taskMove) || isArchivedOrcaWorkerSession(session),
    remoteHostId: session.remoteHostId ?? null,
  } : null;
}

export function resolveActiveMekaReviewTarget(session: ActiveMekaReviewSession | null):
  | { ok: true; payload: { sessionId: string; deviceId?: string } }
  | { ok: false; reason: 'no_active_session' | 'inactive_session' | 'unsupported_device_mirror' } {
  if (!session) return { ok: false, reason: 'no_active_session' };
  if (session.readOnly || session.status !== 'active') return { ok: false, reason: 'inactive_session' };
  const { sessionId, deviceId } = session;
  if (deviceId && parseSharedTaskPeer(deviceId)?.role !== 'host') {
    return { ok: false, reason: 'unsupported_device_mirror' };
  }
  return { ok: true, payload: { sessionId, ...(deviceId && { deviceId }) } };
}
