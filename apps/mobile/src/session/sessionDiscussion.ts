import { isInFlightDeviceLinkError, isSameWolPeerLink, SHARED_TASK_DISCUSSION_MODE_CAPABILITY } from '@cindy/device-link';
import { resolveBotGroupMentions } from '@cindy/maker-shared/botGroupMentions';
import type { DeviceLinkContextValue } from '@/device-link/DeviceLinkContext';

export const discussionChannels = {
  getMode: 'maker:discussion:get-mode',
  setMode: 'maker:discussion:set-mode',
  post: 'maker:discussion:post',
  modeChanged: 'maker:discussion:mode-changed',
} as const;

export type DiscussionMode = 'agent' | 'group';
export type DiscussionAccessMode = 'off' | 'exclusive' | 'free';
export type DiscussionState = { mode: DiscussionMode; executorRoleName: string; accessMode?: DiscussionAccessMode };
export type DiscussionAccessErrorCode = 'COLLAB_ACCESS_OFF' | 'COLLAB_EXCLUSIVE_OWNER_ONLY' | 'ACCESS_REVOKED';

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function supportsSessionDiscussion(capabilities?: readonly string[]): boolean {
  return capabilities?.includes(SHARED_TASK_DISCUSSION_MODE_CAPABILITY) === true;
}

export function parseDiscussionState(value: unknown): DiscussionState | null {
  const state = record(value);
  if (state?.mode !== 'agent' && state?.mode !== 'group') return null;
  return {
    mode: state.mode,
    executorRoleName: typeof state.executorRoleName === 'string' && state.executorRoleName.trim() ? state.executorRoleName : 'AI',
    ...(state.accessMode === 'off' || state.accessMode === 'exclusive' || state.accessMode === 'free'
      ? { accessMode: state.accessMode } : {}),
  };
}

export function discussionAccessErrorCode(error: unknown): DiscussionAccessErrorCode | null {
  const value = record(error);
  const detail = record(value?.error);
  for (const field of [error, value?.code, value?.message, detail?.code, detail?.message]) {
    if (typeof field !== 'string') continue;
    const code = field.match(/\b(COLLAB_ACCESS_OFF|COLLAB_EXCLUSIVE_OWNER_ONLY|(?:DEVICE_LINK_)?ACCESS_REVOKED)\b/)?.[1];
    if (code) return code === 'DEVICE_LINK_ACCESS_REVOKED' ? 'ACCESS_REVOKED' : code as DiscussionAccessErrorCode;
  }
  return null;
}

export function discussionSendRefusal(
  state: DiscussionState | null | undefined, mode: DiscussionMode, text = '',
): 'COLLAB_ACCESS_OFF' | 'COLLAB_EXCLUSIVE_OWNER_ONLY' | null {
  if (state?.accessMode === 'off') return 'COLLAB_ACCESS_OFF';
  if (state?.accessMode !== 'exclusive') return null;
  const name = state.executorRoleName;
  if (mode === 'agent' || resolveBotGroupMentions(text, { members: [{ botId: name, name }], allLabels: [] }).botIds.includes(name)) {
    return 'COLLAB_EXCLUSIVE_OWNER_ONLY';
  }
  return null;
}

type DiscussionPush = (peer: string, sessionId: string, state: DiscussionState) => void;
const listeners = new Set<DiscussionPush>();

export function subscribeDiscussionMode(listener: DiscussionPush) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function receiveDiscussionMode(peer: string, payload: unknown) {
  const value = record(payload);
  const state = parseDiscussionState(value);
  if (typeof value?.sessionId !== 'string' || !state) return;
  for (const listener of listeners) listener(peer, value.sessionId, state);
}

export function discussionMessageChannel(channel: string, payload: unknown): string {
  return channel === 'local-db:messages:changed' && record(record(payload)?.message)?.role === 'human_chat'
    ? 'local-db:messages:created' : channel;
}

export function readHumanChat(value: unknown) {
  const row = record(value);
  if (row?.kind === 'mode-changed' && (row.mode === 'agent' || row.mode === 'group')) {
    return { kind: 'mode-changed' as const, mode: row.mode };
  }
  const author = record(row?.author);
  let text = typeof row?.text === 'string' ? row.text : typeof value === 'string' ? value : '';
  if (typeof row?.text !== 'string' && value != null && typeof value !== 'string') {
    try { text = JSON.stringify(value) ?? ''; } catch { /* Non-serializable values have no display text. */ }
  }
  return { kind: 'message' as const, text, author: typeof author?.displayName === 'string' ? author.displayName.trim() : '' };
}

export class DiscussionModeChangedError extends Error {}

/** A queued Agent send can outlive the screen and its subscription. Check the
 * host again, then fence the actual send against pushes and link replacement. */
export async function guardedDiscussionAgentSend<T>(
  link: Pick<DeviceLinkContextValue, 'openLink' | 'getPeerLinkIdentity' | 'invoke'>,
  peer: string,
  sessionId: string,
  send: (preSend: () => void) => Promise<T>,
): Promise<T> {
  let pushed: DiscussionState | undefined;
  const off = subscribeDiscussionMode((source, id, state) => {
    if (source === peer && id === sessionId) pushed = state;
  });
  try {
    const accepted = await link.openLink(peer);
    const acceptedLink = link.getPeerLinkIdentity?.(peer) ?? null;
    const supported = supportsSessionDiscussion(accepted.capabilities);
    pushed = undefined;
    const state = supported
      ? parseDiscussionState(await link.invoke(peer, discussionChannels.getMode, [sessionId], { noResultCache: true }))
      : null;
    const preSend = () => {
      const latest = supported ? (pushed ?? state) : null;
      const latestMode = supported ? latest?.mode : 'agent';
      if (!isSameWolPeerLink(acceptedLink, link.getPeerLinkIdentity?.(peer) ?? null) || latestMode !== 'agent') {
        throw new DiscussionModeChangedError();
      }
      const refusal = discussionSendRefusal(latest, 'agent');
      if (refusal) throw new DiscussionModeChangedError(refusal);
    };
    preSend();
    return await send(preSend);
  } catch (error) {
    const refusal = discussionAccessErrorCode(error);
    if (refusal && !isInFlightDeviceLinkError(error)) throw new DiscussionModeChangedError(refusal);
    throw error;
  } finally {
    off();
  }
}

export function isDiscussionPostAccepted(value: unknown, clientId: string): boolean {
  const result = record(value);
  return (result?.kind === 'queued' && result.clientId === clientId)
    || (result?.kind === 'human_chat' && typeof result.messageId === 'string' && result.messageId.length > 0);
}
