import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../schema.js';
import { createDbClientForHandle } from '../client/createDbClientForHandle.js';
import { clearCurrentDbClient, getDbClient, setCurrentDbClient } from '../client/current.js';
import { listMessagesForAgentHandoff, readAutoReviewHistoryPage } from '../agentHandoffHistory.js';
import { findLatestContextRebuildMeta, findLatestUserMessageForRebuild } from '../contextRebuildQueries.js';
import { getMessagesForHistory } from '../chatHistoryReader.js';
import { searchChatHistoryHybrid } from '../chatHistorySearch.js';
import { createReadMessagesList } from '../ipc/localHistoryViewReader.js';
import { registerCjkSeg } from '../registerCjkSeg.js';

let db: Database.Database;
function add(id: string, role: string, text: string, time: number) {
  db.prepare('INSERT INTO messages(id,client_id,session_id,role,content,created_at,agent_meta) VALUES(?,?,?,?,?,?,?)')
    .run(id, id, 's', role, JSON.stringify({ text }), time, JSON.stringify({ autoReviewUserText: text, delivery: 'turn' }));
}
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, working_dir TEXT, project_dir TEXT, workspace_kind TEXT,
      source TEXT, created_at INTEGER, cleared_at INTEGER, agent_kind TEXT, user_send_at INTEGER, updated_at INTEGER,
      context_tokens INTEGER, context_window INTEGER, codex_plan_json TEXT, list_preview TEXT, list_preview_role TEXT, list_message_count INTEGER);
    CREATE TABLE messages(id TEXT PRIMARY KEY,client_id TEXT,session_id TEXT,role TEXT,content TEXT,created_at INTEGER,
      tool_use_id TEXT, agent_meta TEXT, agent_kind TEXT, rewind_at INTEGER, UNIQUE(session_id,client_id));
    CREATE TABLE bot_session_links(session_id TEXT, bot_id TEXT, role TEXT, route_key TEXT);
    CREATE VIRTUAL TABLE messages_fts USING fts5(message_id UNINDEXED, session_id UNINDEXED, role UNINDEXED, content);
    CREATE TABLE messages_fts_rows(fts_rowid INTEGER PRIMARY KEY, message_id TEXT UNIQUE);
    INSERT INTO sessions(id,title,source,created_at,agent_kind) VALUES('s','example','desktop',0,'cc');`);
  registerCjkSeg(db);
  setCurrentDbClient(createDbClientForHandle({ db, drizzle: drizzle(db, { schema }) }), 'owner');
  add('talk1', 'human_chat', 'discussionneedle', 1);
  add('request', 'user', 'anchorword', 2);
  add('talk2', 'human_chat', 'discussionneedle', 3);
});
afterEach(() => { clearCurrentDbClient(); db.close(); });

describe('human chat isolation', () => {
  it('preserves the independent role in the renderer list but excludes it before model history limits', async () => {
    const ui = await createReadMessagesList({})('s', { beforeTs: 10 }, true);
    expect(ui.map(row => row.role)).toEqual(['human_chat','user','human_chat']);
    for (const filter of [undefined, 'replay', 'visible-progress', 'authorization'] as const) {
      expect((await listMessagesForAgentHandoff('s', 1, undefined, filter)).map(row => row.clientId)).toEqual(['request']);
    }
    expect((await readAutoReviewHistoryPage('s')).messages.map(r => r.clientId)).toEqual(['request']);
    const page = await getMessagesForHistory({ sessionIds: ['s'], workdir: null, agentKind: null, roles: null,
      fromMs: null, toMs: null, includeRewound: true, cursor: null, order: 'desc', limit: 1 });
    expect(page.items.map(row => row.id)).toEqual(['request']);
    expect(await findLatestUserMessageForRebuild('s')).toMatchObject({ clientId: 'request' });
    expect(await findLatestContextRebuildMeta('s')).toBeNull();
  });
  it('keeps later discussion rows visible when rewinding the Agent turn', async () => {
    const ids = await getDbClient().tx('rewind.commit', { sessionId: 's', targetCreatedAt: 2, targetClientId: 'request',
      targetMessageId: 'request', requireLatestUser: true, now: 4 });
    expect(ids).toEqual(['request']);
    expect(db.prepare('SELECT id FROM messages WHERE rewind_at IS NULL ORDER BY id').all()).toEqual([{ id: 'talk1' }, { id: 'talk2' }]);
  });
  it('preserves visible discussion and the previous clear boundary when replacing a Pi branch', async () => {
    db.prepare('UPDATE sessions SET cleared_at = 1').run();
    const result = await getDbClient().tx('session.treeRehydrate', { sessionId: 's', now: 8, contextTokens: 0, contextWindow: 0, messages: [] });
    expect(result.hiddenClientIds).toEqual(['request']);
    expect(db.prepare('SELECT id FROM messages WHERE rewind_at IS NULL').all()).toEqual([{ id: 'talk2' }]);
  });
  it('excludes discussion from the FTS index, stale index hits and unfiltered neighboring context', async () => {
    expect(db.prepare('SELECT message_id FROM messages_fts').all()).toEqual([{ message_id: 'request' }]);
    db.prepare('INSERT INTO messages_fts(message_id,session_id,role,content) VALUES(?,?,?,?)').run('talk2','s','human_chat','anchorword');
    const result = await searchChatHistoryHybrid({ query: 'anchorword', sessionIds: ['s'], workdir: null,
      agentKind: null, fromMs: null, toMs: null, roles: null, contextRadius: 3, limit: 10, offset: 0, skipVector: true });
    expect(result.hits.map(row => row.messageId)).toEqual(['request']);
    expect(result.hits[0].context.map(row => row.id)).toEqual(['request']);
  });
});
