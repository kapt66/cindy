import type { Session } from '@/lib/ccAgent.types';
import { isAutomationGeneratedSession } from '@/features/cc-agent/lib/scheduledSessionGrouping';
import { isRemoteWorkspaceSession } from '../../../../shared/mekaAssistantSession';
import { parsePsbRemoteHostId } from '../../../../shared/psb-remote-workspace';

export { isRemoteWorkspaceSession };

export interface RemoteWorkspaceSessionIdentityLike {
  readonly remoteHostId?: string | null;
}

export function isRemoteWorkspaceSidebarSession(session: Session): boolean {
  return isRemoteWorkspaceSession(session) && !isAutomationGeneratedSession(session);
}

export function remoteWorkspacePsbSessionId(
  session: RemoteWorkspaceSessionIdentityLike | string | null | undefined,
): string | null {
  const remoteHostId = typeof session === 'string' ? session : session?.remoteHostId;
  return parsePsbRemoteHostId(remoteHostId);
}
