# Desktop 数据库与 Migration 安全

> **读取时机**：修改 `apps/desktop/src/main/localDb/`、schema 或 Drizzle migration 之前
> **适用路径**：`apps/desktop/src/main/localDb/**`、`apps/desktop/drizzle/**`、`apps/desktop/drizzle.config.ts`

（序号连续、journal/snapshot 对齐、schema drift、companion CJS/基名对齐、历史冻结、持久 DDL 禁连接级 UDF、新 migration 零注释、Main 业务禁同步 `prepare()` 均已由 `db:validate` 与 `check:engineering-guards` 强制。）

- **迁移失败后的数据保全**：会改写、删除、重命名、回填已有数据或含触发器/未知脚本的迁移、`< 110` 旧版初始化以及尚未钉选首次回退快照的 Beta 升级，迁移前保留在线备份；经保守白名单静检确认为纯新增（新增表/列/索引）的小升级可跳过整库备份，并在拿写锁后复核迁移文件哈希防中途变更。拿到业务库写锁后复核起始版本，将整批迁移及首次标签初始化放在同一 SQLite 事务中。启动失败只回滚本连接的事务，保留原库、WAL 与诊断备份；用迁移前快照在线覆盖原库会抹去其他进程已经提交的消息。下次启动从实际版本重新规划。
- **Schema 变更克制**：SQLite migration 入产品主线即永久冻结（Meka 为 `meka/main`，上游为 `main`）。仅当同时满足「真实生产读写闭环 + 无法由内存/派生/现有结构替代 + 收益大于跨版本维护成本 + 未明确要求改库时已先确认」才允许改表。
- **持久 DDL 禁用连接级 UDF**：校验覆盖 `.sql` 文件及 companion 中直接传给 `db.exec`/`db.prepare` 的字符串或普通模板的静态 SQL；括号和类型包装不改变校验结果。请把 DDL 关键字和函数调用写在静态部分，不要用运行时片段或标签模板生成。一次性回填和 TEMP 对象不受 UDF 限制。
- **新增迁移零注释**：同时检查 companion 的 TS 注释和上述静态 SQL 注释；Drizzle 分隔标记只在 `.sql` 文件中放行，历史迁移不受零注释检查。
- **待发布 migration 禁连共享 userData**：正式安装包含 migration 前，验证新 schema 必须用 `--isolated=<name>` 或临时库。发现 pending migration 的 unpackaged writer 对正式 profile 拒绝启动。
- **SQLite `PRAGMA temp_store` 语义（#3841）**：变更 `temp_store` 会静默删除连接上全部 TEMP 对象（含 `cjk_seg` FTS TEMP 触发器）。连接初始化必须遵循「pragma → 注册 UDF → 挂 TEMP 对象」，并以 `ensureCjkFtsTempTriggersInstalled` fail-loud 收口。

## Meka 迁移谱系

- 第十轮同步前的 `meka/main@6e4646e68f` 冻结 `0000`–`0174`，含同名 companion。保留 `0082`–`0095` 的历史 SQL 和有／无 companion 两类占位槽；`0000`–`0079` 另有 SHA256 基线。上游同步前核对 Git 冻结基线，显式 `XDT_MIGRATION_BASE_REF`／PR base 优先，其后为 `meka/main`、`origin/meka/main`、`origin/main`、`main`。
- 同步只追加上游增量。保留 SQL 和 companion 内容，按相同偏移调整基名，以 Meka schema delta 生成新 snapshot 并接续既有 `id`／`prevId`，追加连续 journal，同步按编号定位的测试与文档。第十轮将上游 `0171`–`0176` 的 6 个 SQL 与 5 个 companion 顺移为 Meka `0175`–`0180`（+4）。`validate-migrations.mjs` 实跑 7/7 通过，`migrationReplay` 实跑 42/42 通过。见[第十轮同步报告](../migrations/2026-12-07-origin-main-to-meka-main.md)。本轮将上游 `0177_review_start_receipts` 的 SQL 与 companion 顺移为 Meka `0181_review_start_receipts`，保留 `0000`–`0180` 的历史并接续 `0180_snapshot.json`。
- 历史对照见[迁移总账](../migrations/xdmaker-meka-to-cindy.md)及[第九轮报告](../migrations/2026-12-02-origin-main-to-meka-main.md)。旧文档使用的上游 `0114_shared_task_events`、`0126_melodic_toxin`、`0127_bot_group_task_posts`、`0128_demonic_odin`、`0148_schedule_webhook_trigger`、`0165_whole_nemesis` 对应 Meka 的 `0117`、`0129`、`0130`、`0131`、`0151`、`0168`。
