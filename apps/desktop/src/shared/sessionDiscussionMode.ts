export type SessionDiscussionMode = 'agent' | 'group';
export type CollabAccessMode = 'off' | 'exclusive' | 'free';

export function isCollabAccessMode(value: unknown): value is CollabAccessMode {
  return value === 'off' || value === 'exclusive' || value === 'free';
}
export const DISCUSSION_EXECUTOR_ROLE_NAME = 'AI' as const;
export const HUMAN_CHAT_ROLE = 'human_chat' as const;

export const SESSION_DISCUSSION_IPC = {
  getMode: 'maker:discussion:get-mode',
  setMode: 'maker:discussion:set-mode',
  setAccessMode: 'maker:discussion:set-access-mode',
  post: 'maker:discussion:post',
  modeChanged: 'maker:discussion:mode-changed',
} as const;

export interface SessionDiscussionState {
  mode: SessionDiscussionMode;
  executorRoleName: typeof DISCUSSION_EXECUTOR_ROLE_NAME;
  accessMode?: CollabAccessMode;
  /** The peer treats ordinary legacy post messages as group-only. */
  groupPostGuarded?: true;
}

/** Host-resolved identity, stored with the message as a display snapshot. */
export interface HumanChatAuthor {
  userId: string;
  displayName: string;
  avatarUrl?: string;
}

export type HumanChatContent =
  | { kind: 'message'; author: HumanChatAuthor; text: string }
  | { kind: 'mode-changed'; mode: SessionDiscussionMode };

export type SessionDiscussionPost =
  | { clientId: string; text: string; forwardMessageId?: undefined; expectedMode?: SessionDiscussionMode; channel?: 'group' }
  /** Storage message ID of one visible discussion message in this session. */
  | { clientId: string; text?: string; forwardMessageId: string; expectedMode?: SessionDiscussionMode; channel?: 'group' };

export type SessionDiscussionPostResult =
  | { kind: 'human_chat'; messageId: string }
  | { kind: 'queued'; clientId: string; contextRequiresRetryAfterRestart?: true }
  | { kind: 'mode_mismatch'; mode: SessionDiscussionMode };

export function readSessionDiscussionMode(value: unknown): SessionDiscussionMode | undefined {
  return value === 'agent' || value === 'group' ? value : undefined;
}

export async function resolveSessionDiscussionMode(
  getMode: () => Promise<unknown>,
  supportsDiscussion?: () => Promise<boolean>,
): Promise<SessionDiscussionMode | 'legacy' | undefined> {
  try {
    if (supportsDiscussion && !(await supportsDiscussion())) return 'legacy';
    const state = await getMode() as Partial<SessionDiscussionState> | null;
    if (supportsDiscussion && state?.groupPostGuarded !== true) return undefined;
    return readSessionDiscussionMode(state?.mode);
  } catch {
    return undefined;
  }
}
