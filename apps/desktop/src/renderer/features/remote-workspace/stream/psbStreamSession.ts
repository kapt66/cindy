import { remoteWorkspacePsbSessionId } from '../sidebar/isRemoteWorkspaceSession';

export function shouldShowRemoteWorkspaceAdminEntry(input: {
  readonly sessionId: string | null | undefined;
  readonly remoteHostId: string | null | undefined;
}): boolean {
  return Boolean(input.sessionId) && remoteWorkspacePsbSessionId(input.remoteHostId) !== null;
}
