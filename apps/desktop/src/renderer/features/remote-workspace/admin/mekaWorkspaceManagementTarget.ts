import type { Session } from '@/lib/ccAgent.types';
import { getStickySessionDeviceId } from '@/features/device-link/stickySessionOrigin';

import { hasMekaAssistantBinding, isMekaAssistantSession } from '../../../../shared/mekaAssistantSession';
import { parsePsbRemoteHostId } from '../../../../shared/psb-remote-workspace';

export type MekaWorkspaceManagementSession = Pick<Session,
  'id' | 'remoteHostId' | 'deviceLinkDeviceId' | 'workspaceKind' |
  'mekaProjectId' | 'mekaRoleId' | 'mekaRole' | 'workingDir'
>;

export interface MekaLocalWorkspaceManagementTarget {
  readonly sessionId: string;
  readonly directory: string;
  readonly projectId: string | null;
}

export function resolveMekaWorkspaceManagementTarget(
  session: MekaWorkspaceManagementSession | null | undefined,
): { kind: 'psb' } | (MekaLocalWorkspaceManagementTarget & { kind: 'meka-local' }) | null {
  if (!session?.id.trim()) return null;
  if (parsePsbRemoteHostId(session.remoteHostId) !== null) return { kind: 'psb' };
  if (session.remoteHostId || session.deviceLinkDeviceId || getStickySessionDeviceId(session.id)) return null;
  if (!isMekaAssistantSession(session)) return null;
  const directory = session.workingDir?.trim();
  if (!directory || !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(directory)) return null;
  if (/^\/(?:psb-remote|mcpr)(?:\/|$)/.test(directory)) return null;
  return {
    kind: 'meka-local',
    sessionId: session.id,
    directory,
    projectId: hasMekaAssistantBinding(session) ? session.mekaProjectId?.trim() || null : null,
  };
}
