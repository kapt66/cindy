import { parsePsbRemoteHostId } from '../../../../shared/psb-remote-workspace';

export { isRemoteWorkspaceSession } from '../../../../shared/mekaAssistantSession';

export interface RemoteWorkspaceSessionIdentityLike {
  readonly remoteHostId?: string | null;
}

export function remoteWorkspacePsbSessionId(
  session: RemoteWorkspaceSessionIdentityLike | string | null | undefined,
): string | null {
  const remoteHostId = typeof session === 'string' ? session : session?.remoteHostId;
  return parsePsbRemoteHostId(remoteHostId);
}
