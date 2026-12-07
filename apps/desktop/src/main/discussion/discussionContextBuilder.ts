import { resolveBotGroupMentions } from '@cindy/maker-shared/botGroupMentions';
import { CHANNEL_HISTORY_MAX_MESSAGES, selectChannelHistory, truncateChannelHistory } from '@cindy/slack-hook-protocol';
import { GROUP_HISTORY_NOTE } from '@cindy/im';
import { HOST_ONLY_AGENT_PREFIX } from '../../shared/agentInputQueue.js';
import { DISCUSSION_EXECUTOR_ROLE_NAME } from '../../shared/sessionDiscussionMode.js';
import type { DbClient } from '../localDb/client/DbClient.js';

export function mentionsDiscussionExecutor(text: string): boolean {
  const name = DISCUSSION_EXECUTOR_ROLE_NAME;
  return resolveBotGroupMentions(text, { members: [{ botId: name, name }], allLabels: [] }).botIds.includes(name);
}

export interface DiscussionHistoryEntry {
  id: string;
  author: string;
  text: string;
}

/** Bind the discussion to this turn at admission. Only text is authored/visible and eligible for review. */
export function buildDiscussionInput(text: string, entries: readonly DiscussionHistoryEntry[]) {
  const selected = selectChannelHistory(entries, {
    id: entry => entry.id,
    render: entry => truncateChannelHistory(JSON.stringify({ author: entry.author, text: entry.text })
      .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')),
  });
  const lines = selected.entries.map(entry => entry.text);
  return {
    text, persistedContent: text, autoReviewUserText: text,
    ...(lines.length ? { [HOST_ONLY_AGENT_PREFIX]: ['<group_chat_context>', ...lines,
      '</group_chat_context>', GROUP_HISTORY_NOTE, '', ''].join('\n') } : {}),
  };
}

/** Both arms share scope/visibility. The forward arm deliberately ignores the last turn boundary. */
export async function readDiscussionContext(
  db: Pick<DbClient, 'query'>, sessionId: string, forwardMessageId?: string, afterMessageId?: string,
  retryMessageIds: readonly string[] = [],
): Promise<DiscussionHistoryEntry[]> {
  const scope = forwardMessageId !== undefined ? 'm.id = ?' : `
    ((m.created_at, m.rowid) > (SELECT coalesce(boundary.created_at, -1), coalesce(boundary.sequence, -1)
      FROM (SELECT 1) LEFT JOIN (
        SELECT created_at, rowid AS sequence FROM messages WHERE session_id = ? AND rewind_at IS NULL
          AND (role IN ('assistant','user') OR id = ?)
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      ) AS boundary ON true) OR m.id IN (SELECT value FROM json_each(?)))`;
  const query = `SELECT m.id, json_extract(m.content, '$.author.displayName') AS author,
      json_extract(m.content, '$.text') AS text FROM messages m JOIN sessions s ON s.id = m.session_id
    WHERE s.id = ? AND m.role = 'human_chat' AND m.rewind_at IS NULL
      AND (s.cleared_at IS NULL OR m.created_at > s.cleared_at)
      AND CASE WHEN json_valid(m.content) THEN json_extract(m.content, '$.kind') = 'message'
        AND json_type(m.content, '$.author.displayName') = 'text' AND json_type(m.content, '$.text') = 'text' END
      AND ${scope} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`;
  const rows = await db.query<DiscussionHistoryEntry>(query, forwardMessageId === undefined
    ? [sessionId, sessionId, afterMessageId ?? null, JSON.stringify(retryMessageIds), CHANNEL_HISTORY_MAX_MESSAGES]
    : [sessionId, forwardMessageId, 1]);
  if (forwardMessageId !== undefined && !rows.length) throw new Error('Discussion message is unavailable');
  return rows.reverse();
}

export async function hasDiscussionReply(
  db: Pick<DbClient, 'queryOne'>, sessionId: string, clientId: string, before: number | null,
): Promise<boolean> {
  const reply = await db.queryOne(
    `SELECT 1 FROM messages AS input JOIN messages AS reply ON reply.session_id = input.session_id
     WHERE input.session_id = ? AND input.client_id = ? AND input.role = 'user'
       AND input.rewind_at IS NULL AND reply.role = 'assistant' AND reply.rewind_at IS NULL
       AND (? IS NULL OR reply.created_at < ?)
       AND (reply.created_at, reply.rowid) > (input.created_at, input.rowid) LIMIT 1`,
    [sessionId, clientId, before, before],
  );
  return reply != null;
}
