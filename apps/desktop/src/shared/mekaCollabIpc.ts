import type { DataOwnerPushStamp } from './dataOwnerPush.js';
import type { CollabAccessMode } from './sessionDiscussionMode.js';

export type { CollabAccessMode } from './sessionDiscussionMode.js';

export const MEKA_COLLAB_IPC = {
  getSession: 'meka-collab:get-session',
  listPeople: 'meka-collab:list-people',
  invite: 'meka-collab:invite',
  setInviteLink: 'meka-collab:set-invite-link',
  removeCollaborator: 'meka-collab:remove-collaborator',
  setAccessMode: 'meka-collab:set-access-mode',
  leaveSession: 'meka-collab:leave-session',
  getSessionsSummary: 'meka-collab:get-sessions-summary',
  sessionUpdated: 'meka-collab:session-updated',
  listPendingInvites: 'meka-collab:list-pending-invites',
  respondInvite: 'meka-collab:respond-invite',
  joinLink: 'meka-collab:join-link',
  retryJoinSharedTask: 'meka-collab:retry-join-shared-task',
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
  accessMode: CollabAccessMode;
  isOwner: boolean;
  mode: 'agent' | 'group';
  aiRoleName: string;
  members: readonly MekaCollabIpcPerson[];
  sessionOwnerId?: string;
  inviteLink: string | null;
  /** PSB can report an enabled link even when its URL is no longer recoverable. */
  inviteLinkEnabled: boolean;
}

export type MekaCollabSessionSummary = { accessMode: CollabAccessMode; memberCount: number };

export type MekaCollabSessionUpdatedEvent = {
  sessionId: string;
  accessMode?: CollabAccessMode;
  memberCount?: number;
  reason: 'access_changed' | 'members_changed' | 'left';
};

export interface MekaCollabIpcInvite {
  id: string;
  inviterName: string;
  sessionTitle: string;
  jiraKey?: string;
}

export interface MekaCollabPendingInvites extends DataOwnerPushStamp {
  invites: readonly MekaCollabIpcInvite[];
}

export type MekaCollabJoinStatus = 'local_only' | 'joined' | 'self_owner' | 'join_failed' | 'needs_direct_invite';
export interface MekaCollabRespondResult {
  sessionId: string;
  sharedTaskId?: string;
  hostDeviceId?: string;
  joinStatus: MekaCollabJoinStatus;
  joinErrorCode?: string;
}

/** Invoke arguments begin with the renderer's current owner generation. */
export interface MekaCollabInvoke {
  getSession(ownerGeneration: number, sessionId: string): Promise<MekaCollabIpcSession>;
  listPeople(ownerGeneration: number, query?: string): Promise<readonly MekaCollabIpcPerson[]>;
  invite(ownerGeneration: number, sessionId: string, personIds: readonly string[], meta?: { sessionTitle?: string; jiraKey?: string }): Promise<void>;
  setInviteLink(ownerGeneration: number, sessionId: string, enabled: boolean): Promise<string | null>;
  removeCollaborator(ownerGeneration: number, sessionId: string, personId: string): Promise<void>;
  setAccessMode(ownerGeneration: number, sessionId: string, mode: CollabAccessMode): Promise<void>;
  leaveSession(ownerGeneration: number, sessionId: string): Promise<void>;
  getSessionsSummary(ownerGeneration: number, sessionIds: readonly string[]): Promise<Record<string, MekaCollabSessionSummary>>;
  listPendingInvites(ownerGeneration: number): Promise<readonly MekaCollabIpcInvite[]>;
  respondInvite(ownerGeneration: number, inviteId: string, decision: 'accept' | 'decline'): Promise<MekaCollabRespondResult | null>;
  joinLink(ownerGeneration: number, token: string): Promise<MekaCollabRespondResult>;
  retryJoinSharedTask(ownerGeneration: number, sessionId: string): Promise<MekaCollabRespondResult>;
}
