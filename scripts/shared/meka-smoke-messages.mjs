/**
 * `scripts/meka-session-smoke.mjs` 读取 `messages` 表时用的 SQL 常量（与离线自检共用）。
 *
 * 为什么单独成模块：2026-12-02 冻结 HEAD 终验发现两个与「哪些 assistant 行算真实回复」有关的
 * 脚本缺陷，SQL 若只内联在 smoke 主脚本里，自检只能靠正则从源码抽字符串（脆弱且覆盖不到
 * 过滤语义）。这里把过滤条件与三条查询固化下来，自检可以 import 后对内存 SQLite 直接执行。
 *
 * **隐藏 turn-envelope 占位行**：`messages.role='assistant'` 里有一类不是模型回复的行，内容形如
 *   `{"version":1,"turnId":"…"}`（拒答 / 中断 turn 的 envelope 快照），`agent_kind` 为 NULL。
 * 终验现场库里共 13 条、7 条 envelope 形状；旧的 role-only 查询会先命中它们（`created_at` 更新），
 * 让 WL-11.5/11.17 拿错取证对象。真实回复行的判据因此是：
 *   - `agent_kind IS NOT NULL`（占位行没有引擎标记）；**且**
 *   - `content` 不以 envelope 前缀开头（用 `instr(..., prefix) <> 1`，比 LIKE 少一层转义歧义）。
 *
 * 只放常量/纯函数，不引入 fs/网络；两个调用方（脚本、自检）都只读地使用。
 */

/** 隐藏 envelope 占位行的 content 前缀（`{"version":1,"turnId":…}`）。 */
export const TURN_ENVELOPE_CONTENT_PREFIX = '{"version":1,"turnId';

/** 把字符串包成 SQLite 字面量（常量里没有单引号，仍做一遍转义以防同步时被改坏）。 */
function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 「真实 assistant 回复行」的 WHERE（参数：`session_id`）。两个查询共用，避免两处判据漂移。
 */
export const REAL_ASSISTANT_REPLY_WHERE = [
  'session_id = ?',
  "role = 'assistant'",
  'agent_kind IS NOT NULL',
  `instr(COALESCE(content, ''), ${sqlString(TURN_ENVELOPE_CONTENT_PREFIX)}) <> 1`,
].join(' AND ');

/** 真实回复行数（WL-11.4 的「回复前/回复后」计数）。 */
export const COUNT_ASSISTANT_REPLIES_SQL =
  `SELECT COUNT(*) AS n FROM messages WHERE ${REAL_ASSISTANT_REPLY_WHERE}`;

/** 最新一条真实回复（WL-11.4/11.5/11.17 取回复正文与 agent_kind）。 */
export const LAST_ASSISTANT_REPLY_ROW_SQL =
  `SELECT content, agent_kind, created_at FROM messages WHERE ${REAL_ASSISTANT_REPLY_WHERE}`
  + ' ORDER BY created_at DESC LIMIT 1';

/**
 * 被排除的 assistant 行数（诊断用）：无引擎标记，或 content 是 envelope 形状。
 * 失败信息里打印它，才能区分「模型没回」与「回的是一条被过滤的占位行」。
 */
export const COUNT_EXCLUDED_ASSISTANT_ROWS_SQL =
  `SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND role = 'assistant'`
  + ` AND (agent_kind IS NULL OR instr(COALESCE(content, ''), ${sqlString(TURN_ENVELOPE_CONTENT_PREFIX)}) = 1)`;

/** 会话消息分布（`role/agent_kind×count`），失败诊断用。 */
export const MESSAGE_KIND_SUMMARY_SQL =
  "SELECT role, COALESCE(agent_kind, '(null)') AS agent_kind, COUNT(*) AS n FROM messages WHERE session_id = ?"
  + ' GROUP BY role, agent_kind ORDER BY role, agent_kind';
