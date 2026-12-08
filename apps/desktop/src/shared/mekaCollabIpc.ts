import type { DataOwnerPushStamp } from './dataOwnerPush.js';

export const MEKA_COLLAB_IPC = {
  getSession: 'meka-collab:get-session',
  listPeople: 'meka-collab:list-people',
  invite: 'meka-collab:invite',
  setInviteLink: 'meka-collab:set-invite-link',
  removeCollaborator: 'meka-collab:remove-collaborator',
  listPendingInvites: 'meka-collab:list-pending-invites',
  respondInvite: 'meka-collab:respond-invite',
  joinLink: 'meka-collab:join-link',
  pendingInvitesUpdated: 'meka-collab:pending-invites-updated',
} as const;

export interface MekaCollabIpcPerson {
  id: string;
  name: string;
  email?: string;
  disciplines?: readonly string[];
  avatarUrl?: string;
}

export interface MekaCollabIpcSession {
  collabState: 'initialized' | 'uninitialized';
  mode: 'agent' | 'group';
  aiRoleName: string;
  members: readonly MekaCollabIpcPerson[];
  sessionOwnerId?: string;
  inviteLink: string | null;
  /** PSB can report an enabled link even when its URL is no longer recoverable. */
  inviteLinkEnabled: boolean;
}

export interface MekaCollabIpcInvite {
  id: string;
  inviterName: string;
  sessionTitle: string;
  jiraKey?: string;
}

export interface MekaCollabPendingInvites extends DataOwnerPushStamp {
  invites: readonly MekaCollabIpcInvite[];
}

/** Invoke arguments begin with the renderer's current owner generation. */
export interface MekaCollabInvoke {
  getSession(ownerGeneration: number, sessionId: string): Promise<MekaCollabIpcSession>;
  listPeople(ownerGeneration: number, query?: string): Promise<readonly MekaCollabIpcPerson[]>;
  invite(ownerGeneration: number, sessionId: string, personIds: readonly string[], meta?: { sessionTitle?: string; jiraKey?: string }): Promise<void>;
  setInviteLink(ownerGeneration: number, sessionId: string, enabled: boolean): Promise<string | null>;
  removeCollaborator(ownerGeneration: number, sessionId: string, personId: string): Promise<void>;
  listPendingInvites(ownerGeneration: number): Promise<readonly MekaCollabIpcInvite[]>;
  respondInvite(ownerGeneration: number, inviteId: string, decision: 'accept' | 'decline'): Promise<{ sessionId: string } | null>;
  joinLink(ownerGeneration: number, token: string): Promise<{ sessionId: string }>;
}
