import { parsePsbRemoteHostId } from './psb-remote-workspace';

export interface MekaAssistantSessionLike {
  workspaceKind?: string | null;
  mekaProjectId?: string | null;
  mekaRoleId?: string | null;
  mekaRole?: string | null;
  remoteHostId?: string | null;
}

export function isRemoteWorkspaceSession(
  session: Pick<MekaAssistantSessionLike, 'remoteHostId'> | null | undefined,
): boolean {
  return parsePsbRemoteHostId(session?.remoteHostId) !== null;
}

export function hasMekaAssistantBinding(session: MekaAssistantSessionLike | null | undefined): boolean {
  if (!session) return false;
  return Boolean(session.mekaProjectId) && Boolean(session.mekaRoleId);
}

export function isMekaAssistantSession(session: MekaAssistantSessionLike | null | undefined): boolean {
  if (!session) return false;
  if (isRemoteWorkspaceSession(session)) return false;
  if (hasMekaAssistantBinding(session)) return true;
  return session.workspaceKind === 'meka' || Boolean(session.mekaRole);
}
