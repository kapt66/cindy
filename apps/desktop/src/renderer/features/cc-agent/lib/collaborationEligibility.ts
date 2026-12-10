import type { OrcaRole, WorkspaceKind } from '@/lib/ccAgent.types';
import { isMekaAssistantSession } from '../../../../shared/mekaAssistantSession';

export interface CollabEligibleSessionLike {
  workingDir?: string | null;
  workspaceKind?: WorkspaceKind | null;
  remoteHostId?: string | null;
  orcaRole?: OrcaRole | null;
  mekaProjectId?: string | null;
  mekaRoleId?: string | null;
  mekaRole?: string | null;
}

export interface CollabEligibleDraftLike {
  workingDir?: string | null;
  remoteHostId?: string | null;
  deviceLinkDeviceId?: string | null;
  workspaceKind?: WorkspaceKind | null;
}

export function isLocalCollabWorkspaceKind(
  workspaceKind: WorkspaceKind | null | undefined,
): boolean {
  return workspaceKind === 'project' || workspaceKind === 'meka';
}

export function canShowCollabToggleForSession(
  session: CollabEligibleSessionLike | null | undefined,
): boolean {
  return Boolean(
    session
      && session.orcaRole !== 'worker'
      && session.remoteHostId == null
      && (isMekaAssistantSession(session) || isLocalCollabWorkspaceKind(session.workspaceKind))
      && session.workingDir,
  );
}

export function canShowMekaCollabToggleForDraft(draft: CollabEligibleDraftLike): boolean {
  if (draft.remoteHostId != null || draft.deviceLinkDeviceId != null) return false;
  if (draft.workspaceKind === 'meka') return true;
  return draft.workspaceKind === 'project' && draft.workingDir != null;
}
