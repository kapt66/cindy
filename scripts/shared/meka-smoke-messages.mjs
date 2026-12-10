export const TURN_ENVELOPE_CONTENT_PREFIX = '{"version":1,"turnId';

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export const REAL_ASSISTANT_REPLY_WHERE = [
  'session_id = ?',
  "role = 'assistant'",
  'agent_kind IS NOT NULL',
  `instr(COALESCE(content, ''), ${sqlString(TURN_ENVELOPE_CONTENT_PREFIX)}) <> 1`,
].join(' AND ');

export const COUNT_ASSISTANT_REPLIES_SQL =
  `SELECT COUNT(*) AS n FROM messages WHERE ${REAL_ASSISTANT_REPLY_WHERE}`;

export const LAST_ASSISTANT_REPLY_ROW_SQL =
  `SELECT content, agent_kind, created_at FROM messages WHERE ${REAL_ASSISTANT_REPLY_WHERE}`
  + ' ORDER BY created_at DESC LIMIT 1';

export const COUNT_EXCLUDED_ASSISTANT_ROWS_SQL =
  `SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND role = 'assistant'`
  + ` AND (agent_kind IS NULL OR instr(COALESCE(content, ''), ${sqlString(TURN_ENVELOPE_CONTENT_PREFIX)}) = 1)`;

export const MESSAGE_KIND_SUMMARY_SQL =
  "SELECT role, COALESCE(agent_kind, '(null)') AS agent_kind, COUNT(*) AS n FROM messages WHERE session_id = ?"
  + ' GROUP BY role, agent_kind ORDER BY role, agent_kind';
