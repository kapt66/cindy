# Desktop 数据库与 Migration 安全

> **状态**：权威开发规则（authoritative）
> **读取时机**：修改 `apps/desktop/src/main/localDb/`、数据库 schema、Drizzle migration、
> migration companion script 或运行期数据库访问之前（新增表／列／migration 前先核对「Schema 变更克制原则」）
> **适用路径**：`apps/desktop/src/main/localDb/**`、`apps/desktop/drizzle/**`、
> `apps/desktop/drizzle.config.ts`、`apps/desktop/scripts/validate-migrations.mjs`、
> `apps/desktop/scripts/lib/migration-freeze.mjs`、`scripts/ci-database-tests.mjs`、
> `scripts/dev-migration-policy.mjs`

本文只治理 Desktop 的 Drizzle／SQLite。本仓不包含服务端数据库；服务端 migration 以
对应服务端仓规则为准。

多账号场景下的 Profile、Machine Registry、Runtime Lease 与表级 ownership 约束见
[`multi-account-database-architecture.md`](multi-account-database-architecture.md)。该文档
是架构基线；在它的所有权边界确认前，不要通过批量增加 `owner_id` 来改造存量业务表。

> **增量适用原则**：本规则约束新数据库改动，不要求为统一形式专项改造存量代码。
> 不得借普通功能修改重写历史 migration 或批量迁移旧数据库访问方式。

## 事实来源

| 内容                                | 权威来源                                                          |
| ----------------------------------- | ----------------------------------------------------------------- |
| 当前 schema                         | `apps/desktop/src/main/localDb/schema.ts`                         |
| Drizzle 生成配置                    | `apps/desktop/drizzle.config.ts`                                  |
| SQL、snapshot、journal 与 companion | `apps/desktop/drizzle/`                                           |
| 静态完整性与历史冻结                | `apps/desktop/scripts/validate-migrations.mjs`                    |
| 实际执行顺序与事务语义              | `apps/desktop/src/main/localDb/migrationRunner.ts`                |
| 空库与历史库升级验证                | `apps/desktop/src/main/localDb/__tests__/migrationReplay.test.ts` |

文档与实现冲突时先停下核对，不根据旧手册猜测命令或迁移语义。

发行包保留 SQL、companion、journal 与其余迁移资源；仅在 extraResource 复制完成后，
从打包副本移除 `meta/NNNN_snapshot.json`（Drizzle 开发生成输入）。源码中的 snapshot
保持完整，生成与静态校验照常使用。运行期 `listMigrations` 和 migration runtime manifest
只依赖 SQL 与 companion；打包回归检查裁剪前后运行期指纹相同、其余文件字节不变。
实现见 `apps/desktop/forge-prune-runtime.ts`，回归见
`apps/desktop/scripts/runtime-deps-packaging.test.mjs`。

## Schema 变更克制原则（避免数据库膨胀）

本地 SQLite migration 进入 `main` 即永久冻结、不可回退。每新增一张表、一列或一条
migration，都会永久沉淀在所有用户的数据库、`drizzle/meta/*_snapshot.json`、迁移回放
链路、存量升级兼容面，以及配套的状态同步、IPC、跨版本能力探测与测试里。

新增或修改持久 schema 前，必须同时满足以下四项判据；任一项不成立，就不要改数据库：

1. **有明确且持续使用的真实读写闭环**：必须同时存在已落地的生产写入方与消费方（用户可见
   入口或稳定自动流程）。不为“顺手预留”“以防万一”或“仅靠人工排障时可选传参”提前加表
   或加列。
2. **无法用现有结构或运行期机制合理替代**：先评估能否通过修根因消除该状态、复用已有字段、
   保持在内存／派生状态（例如只做表单来源标注而不落库的临时意图），或放入已有配置文件／
   JSON 存储。仅当数据必须跨重启持久化，且确需 SQL 查询、索引或事务一致性时才进 SQLite
   schema。
3. **收益大于全链路维护成本**：评估的不只是“加一两列 DDL”，要一并计入因此引入的平行
   状态机、周期扫库、并发 CAS／竞态防护、跨端版本兼容位以及迁移序号冲突成本。
4. **先说明理由与替代方案再动手**：若任务本身未明确要求改动数据库，在生成 migration 之前
   必须先向用户或需求方说明为何无法不改表及取舍依据，取得确认后再实施。

## Append-only 不变量

- 已进入 canonical 产品分支的 `NNNN_*.sql` 及其同名
  `drizzle/scripts/NNNN_*.ts` 永久冻结：不得修改、删除、改名、换序号或事后补
  companion。Cindy Meka 使用 `meka/main`，上游 checkout 使用 `origin/main`；修复只能
  追加新 migration。
- 旧仓迁入的 SQL、迁仓首个 commit 已存在的 companion script 由
  `drizzle/migration-baseline.json` 固定 SHA256；新仓已进入 canonical 产品分支的
  migration 继续由 Git 基线冻结。两部分都由 `db:validate` 检查。
- `drizzle/meta/_journal.json` 与 `*_snapshot.json` 只能由 Drizzle 生成，不得手工修改。
- migration 序号必须从 `0000` 连续递增，不得重复或跳号。
- **Meka 谱系 `0082`–`0095` 的形态与本仓约定不同，不要当垃圾清理**：这一段是迁仓时导入的
  XDMaker Meka 谱系，既有真实 SQL（`0089`、`0090`、`0091`、`0092`），也有**占位谱系槽**。
  占位槽分两类，都必须留在链上：
  - `.sql` 内容为 `SELECT 1;` **且带同名 runtime script**（`0082_meka_product_schema.ts` 建
    `meka_projects` / `meka_roles` 与 `sessions` 的 meka 列；`0088_bridge_meka_0_0_11_lineage.ts`
    做 0.0.11 谱系桥接；`0093`–`0095` 各自有脚本）—— 真实工作由脚本做，SQL 只是占位；
  - `.sql` 为 `SELECT 1;` **且无任何配套脚本**（`0083`–`0087` 的 `*_meka_lineage_slot_*`）——
    纯粹的编号占位，用来保持与已发布 Meka 链的序号一致。
  它们必须原样保留：序号连续是对已升级用户的 `migration_history` 承诺，删掉或换号会让存量
  Meka 安装的迁移历史对不上。
  **编号现状（2026-12-02 第九轮上游同步后；本轮前已发布 `0000`–`0152`）**：历史上看，第三轮同步**之前**的
  Meka 已发布谱系是 `0000`–`0112`（其中 `0110`–`0112` 是 Meka 自有增量），第三轮同步把上游 `0110`–`0114` 顺移追加为 Meka 的 **`0113`–`0117`**
  （`0113_abandoned_scarlet_witch`、`0114_messy_newton_destine`、`0115_backfill_task_tag_order`、
  `0116_grey_cannonball`、`0117_shared_task_events`），第四轮把上游新增的
  `0115`–`0119` 顺移追加为 Meka 的 **`0118`–`0122`**（`0118_silky_power_man`、
  `0119_last_the_watchers`、`0120_spicy_valkyrie`、`0121_cynical_thunderball`、
  `0122_hard_vindicator`），第五轮又把上游新增的 `0120`–`0123` 顺移追加为 Meka 的
  **`0123`–`0126`**（`0123_neat_war_machine`、`0124_plugin_task_requests`、
  `0125_auto_review_projections`、`0126_wonderful_oracle`）；SQL 正文取上游逐字节内容，
  snapshot 由上游同编号 snapshot 叠加 Meka delta 变换得到，`_journal.json` 追加 4 条、`prevId` 链重连
  （本仓 `0122` 的 snapshot `id` 恰好等于上游 `0119` 的 `id`，上游 `0120` 的 `prevId` 正是它，
  因此链天然接上）。
  **companion script**：`0125_auto_review_projections` 带同名配套脚本
  `drizzle/scripts/0125_auto_review_projections.ts`（上游 `scripts/0122_auto_review_projections.ts`
  的逐字节副本，只换文件名），它在 SQL 建表之外创建 4 个持久触发器；`migrationRunner` 按
  basename 配对，序号不对齐就会出现「表建了、触发器永不创建」的静默功能缺失。
  **第六轮（2026-10-16）**：上游新增 `0124`–`0128` 五条顺移追加为 Meka 的 **`0127`–`0131`**
  （`0127_funny_glorian`、`0128_magical_night_thrasher`、`0129_melodic_toxin`、
  `0130_bot_group_task_posts`、`0131_demonic_odin`）；其中两条带 companion script
  （`scripts/0127_funny_glorian.ts` 建 `orca_remote_opens` 并给 `orca_workers` 加列、
  `scripts/0128_magical_night_thrasher.ts` 给 `orca_workers` 补列）。六处硬编码上游原号的
  测试（`drizzle-split.spike`、`botGroupTaskPostSnapshot`、`DbClient.inproc`、
  `plugin-usage/service`、`migrationReplay`）与三份文档引用已同步 +3 顺移；逐条见
  `docs/migrations/2026-10-16-origin-main-to-meka-main.md` §3。
  **第七轮（2026-11-06）**：上游本轮新增 `0129`–`0147` **19 条**，顺移追加为 Meka 的 **`0132`–`0150`**
  （+3，与第三/四/五/六轮同一偏移；后缀不变）。SQL 正文与 5 条 companion **逐字节取自上游**：
  `scripts/0133_parallel_devos.ts`、`scripts/0137_schedule_model_location.ts`、
  `scripts/0141_talented_blacklash.ts`、`scripts/0143_schedule_pre_run_plugin.ts`、
  `scripts/0148_bizarre_tinkerer.ts`。上游原号 19 个 SQL + 5 个 script 已从工作区消失；上游 `0129`–`0131`
  与本仓已占用的 Meka `0129`–`0131` **撞号**（后缀完全不同），只有 3 份 `meta/0NNN_snapshot.json` 产生
  `AA`，按 Meka 已发布内容取 `:2:`（实测与合并前 `HEAD` 逐字节相同），上游内容改写进新号 `0132`/`0133`/`0134`。
  新 snapshot `0132`–`0150` = 上游同内容 snapshot + **Meka delta（每份恰 15 项）**：2 张整表
  （`meka_projects` 8 列、`meka_roles` 12 列）+ `sessions` 10 列（`meka_role`、`meka_target_json`、
  `meka_project_id`、`meka_role_id`、`is_formal`、`formal_type`、`formal_link`、`formal_ref`、
  `formal_content_json`、`capability_snapshot_json`）+ 2 索引（`idx_sessions_meka_project_id`、
  `idx_sessions_meka_role_id`）+ 1 外键（`sessions_meka_role_id_meka_roles_id_fk`，`onDelete: set null`）；
  剥掉 delta 后与上游 `JSON.stringify` 逐字符相等，`id`/`prevId` 沿用上游，链从 Meka `0131` 的
  `779b3cd5-66b5-40e9-a391-bacb00957c6f` 天然接上；`meta/_journal.json` `132` → **`151`** 条
  （`idx 0..150` 连续无重复，既有 `0..131` 段逐字节保留，新增段 `when` 沿用上游且严格单调）。
  **`0139_bizarre_pet_avengers` 依赖 Meka 历史对象的特殊点**：该 SQL 会 `DROP TRIGGER`
  三个 `hook_group_message_stats_*` 再重建，而这三个触发器在 Meka 谱系里由**同名 companion**
  `scripts/0092_sync_upstream_20260821.ts`（`tableExists('hook_group_messages')` 守卫内）创建，
  SQL 本身没有 ⇒ 真实回放与 `migrationReplay` 的历史夹具必须按
  「`0089` 建群表 + `0092` SQL + `0092` companion + `0139`」的顺序准备，否则会以 `no such trigger` 失败。
  同批顺移的硬编码原号（`drizzle-split.spike` sync/async 两处、`migrationReplay`、
  `DbClient.inproc`、`chatCacheTx`、`plugin-usage/service`）已全部改到 Meka 号；
  `botGroupTaskPostSnapshot` / `autoReviewProjection` / `pluginReviewSnapshotFreshness` 实测**本就是** Meka 号，未改。
  逐条证据见 `docs/migrations/2026-11-06-origin-main-to-meka-main.md` §2.1。
  **第八轮（2026-11-17）**：上游本轮新增 `0148_schedule_webhook_trigger` / `0149_damp_wind_dancer`
  **2 条**，顺移追加为 Meka 的 **`0151` / `0152`**（+3，与第三～七轮同一偏移；后缀不变）。
  偏移用 **blob 相等**证明（上游 `0145`≡Meka `0148`、`0146`≡`0149`、`0147`≡`0150`）。
  SQL 与 companion **逐字节取自上游**（`0151_schedule_webhook_trigger.sql` +
  `scripts/0151_schedule_webhook_trigger.ts`；上游 `0149` **无 companion**，未凭空补造）。
  本仓已占用的 Meka `0148`/`0149` 与上游原号撞号，只有 2 份 `meta/0NNN_snapshot.json` 产生 `AA`，
  按 Meka 已发布内容取 `:2:`（实测与合并前 `HEAD` 逐字节相同），上游内容改写进新号 `0151`/`0152`。
  新 snapshot = 上游同内容 + **Meka delta（每份恰 15 项，与第七轮同一组表/列/索引/外键）**；
  变换用三重对照验证（上游 `0145`→Meka `0148`、`0146`→`0149`、`0147`→`0150` 全部逐字节相同），
  `0151.prevId` = `0150.id`、`0152.prevId` = `0151.id`，链自然接上。合并态的
  `meta/_journal.json` 是**无效中间态**（153 条但 idx `148`/`149` 各出现两次），已重建为
  **153 条、idx `0..152` 连续无重复**，既有 `0..150` 段逐字节取自 `HEAD`。
  **对象碰撞核对**：`schedules.webhook_trigger`、`schedule_runs.trigger_source`、`mcp_app_view_states`
  在 Meka 已发布 schema 与全部历史 SQL/companion 中**零命中**，两条新 migration 全文**无 `DROP`**
  ⇒ 不需要像第七轮 `0139` 那样为 Meka companion 创建的对象打补丁。
  逐条证据见 `docs/migrations/2026-11-17-origin-main-to-meka-main.md` §2.1。
  **第九轮（2026-12-02）**：上游本轮新增 **21 条**（上游 `0150`–`0170`），顺移追加为 Meka 的
  **`0153`–`0173`**（+3，与第三～八轮同一偏移；后缀不变）。偏移用 **blob 相等**证明
  （上游 `0147`/`0148`/`0149` ≡ Meka `0150`/`0151`/`0152`，旁证 `0144`≡`0147`）。SQL 与 companion
  **逐字节取自上游**：**21 SQL + 15 companion**（上游 `0150`/`0151`/`0154`/`0155`/`0169`/`0170` 无 companion，
  未凭空补造）。Meka 已占用的 `0150`–`0152` 与上游原号撞号，3 份 `meta/0NNN_snapshot.json` 产生 `AA`，
  按 Meka 已发布内容取 `:2:`（实测与合并前 `HEAD` 逐字节相同），上游内容改写进新号 `0153`–`0173`。
  新 snapshot = 上游同内容 + **Meka delta（每份恰 15 项，与第七/八轮同一组表/列/索引/外键）**，
  变换用三重对照验证（上游 `0147`→Meka `0150`、`0148`→`0151`、`0149`→`0152` 全部逐字节相同），
  `0152.id` → `0153.prevId` 链自然接上；合并态的 `meta/_journal.json` 重建为
  **174 条、idx `0..173` 连续无重复、tag 唯一**，既有 `0..152` 段逐字节取自 `HEAD`。
  **对象碰撞核对：无** —— 新 21 条全文**无 `DROP`、无 `meka_`**，新增列与 Meka 15 项 delta 名称零交集
  ⇒ 不需要为 Meka companion 创建的对象打补丁。`db:validate` 实跑 **6/6 PASS**（真实输出）：
  `174 sql / seq 0000..0173`、journal/snapshot 对齐且 `id`/`prevId` 链连续、`drizzle-kit check` 无 drift、
  `174 snapshot`、**68 个 companion 全 CommonJS**、固定 SHA256 基线冻结 80 SQL + 23 script、
  canonical 基线冻结 153 SQL + 53 script、`violations=0`。
  逐条证据见 `docs/migrations/2026-12-02-origin-main-to-meka-main.md` §2.1。
  **因此「已发布（值得冻结）的 Meka 编号」：第七轮后为 `0000`–`0131`（132 条），第七轮新增到 `0150`，
  第八轮新增到 `0152`，第九轮新增到 `0173`。** 第九轮结束时 canonical 基线（`meka/main@c349c22493`）
  冻结的是 `0000`–`0152` 共 153 条 SQL + 53 条 runtime script；本轮新增 `0153`–`0173` 不在冻结集合内，
  下一轮才冻结。
  更早几轮同步落的是 `0096`–`0107`；处理方式同源，见
  `docs/migrations/2026-10-08-origin-main-to-meka-main.md`、
  `docs/migrations/2026-09-25-origin-main-to-meka-main.md` §4 与
  `docs/migrations/2026-09-origin-main-to-meka-main.md` 的 D4。
  这段编号不在 `migration-baseline.json` 的 SHA256 清单里（该清单只覆盖迁仓前的
  `0000`–`0079`，实测 80 条 SQL + 23 条脚本），由上面第 3 段的 **Git 基线冻结** 保护。
  `db:validate` 第 6 步报出的 canonical 基线条数是**动态值**，随每次追加而变化：第九轮实测为
  **固定 SHA256 基线 80 条 SQL + 23 条 runtime script、canonical 基线冻结 153 条 SQL + 53 条 runtime script**
  （`153` = 本轮结束时的 `0000`–`0152`，本轮新增的 `0153`–`0173` 不在冻结集合内；
  第八轮该值是 `151` SQL + `52` script，第七轮 `132` SQL + `47` script，第六轮 `127` SQL + `45` script）。
  同一次 `db:validate` 的 6 步实测（第九轮）：`174 sql / seq 0000..0173`、`174 snapshot 与 journal 对齐且
  `id`/`prevId` 链连续`、`drizzle-kit check` 无 drift、**68 个 companion 全 CommonJS**。
  该数字随每轮同步变化，改动 migration 时**以命令实际输出为准，不要把这里的数字当断言**。
- 生成 migration 前先基于最新 canonical 产品分支：Cindy Meka 使用 `meka/main`，上游
  checkout 使用 `origin/main`。同步上游时还要显式检查 `origin/main` 的新编号是否与
  Meka 已发布 lineage 冲突。多人分支撞号时，保留自己的 schema 意图，以最新产品分支
  migration 链重新生成；不得手改文件名、journal 或 snapshot 强行换号。
- `db:validate` 的 Git 冻结基线与产品发布分支一致：显式
  `XDT_MIGRATION_BASE_REF`／PR base 优先，其后依次尝试 `meka/main`、
  `origin/meka/main`、`origin/main`、`main`。仅 fetch 上游不得让 Meka 已发布 lineage
  被误判为改写。
- **migration 文件本体（`NNNN_*.sql` 与同名 companion）不写注释**。这些文件进入
  canonical 产品分支即永久冻结，事后连注释都无法修改或删除——写进去的任何内部系统名、
  内部链接、评审编号、人名都会永远留在公开仓里。背景与动机写在 PR 描述或 `docs/`；存量
  migration 里已有的注释按冻结不变量原样保留，不得回头清理。

## 标准变更流程

1. 核对工作区与最新 canonical 产品分支，确认没有把任务混入他人的 schema／migration
   改动；同步上游时额外核对最新 `origin/main`。
2. 修改 `apps/desktop/src/main/localDb/schema.ts`。
3. 通过 Drizzle 生成 SQL、snapshot 与 journal 条目：

```bash
pnpm --filter desktop db:generate
```

纯数据迁移或只由 companion 执行的迁移也必须让 Drizzle 建立合法链条，使用 custom
migration，不要手工创建序号、SQL 和元数据：

```bash
pnpm --filter desktop db:generate --custom --name <migration-name>
```

4. Review 生成结果，确认 SQL 与目标 schema 一致。不得手工新建 migration 或伪造元数据。
5. 如历史数据清理、幂等 DDL 或执行顺序无法安全地只靠生成 SQL 表达，可以调整**当前分支
   尚未进入 `main` 的最新 migration**并添加同名 companion；不得修改更早的 migration。
6. 运行静态完整性与冻结校验，再执行真实回放：

```bash
pnpm --filter desktop db:validate
pnpm --filter desktop test:migration-replay
```

`db:validate` 已包含序号连续性、journal／snapshot 对齐、`drizzle-kit check`、孤儿 snapshot、
companion CommonJS 格式和历史 runtime identity 冻结；不能用单独 typecheck 代替。回放测试
验证空库与历史 fixture 能实际升级到 HEAD；高风险历史兼容改动应补对应 fixture。

CI 在 `windows-runner-checks` 中按相关路径运行完整 `migration` tier 与核心 DB 回归
（迁移兼容、schema 租约与漂移、连接初始化），复用 Windows 的原生 SQLite、LFS
sqlite-vec 与依赖准备。普通数据库源码变化（含 `db` tier 测试直接 import 的 localDb 外源码，如
`git-context/prRefsStore.ts`）再按 Vitest import graph 选择既有 `db`
tier 中的相关测试；删除源码、fixture 变化或无法确定事件基准时回退完整 DB 层。
无关改动不执行这两层，严格性能计时仍留在 `db-perf`。路径和事件基准判定见
`scripts/ci-database-tests.mjs`，涵盖 PR、merge queue 与 main push。执行入口拒绝
不支持的平台，并校验 migration replay 报告确有通过用例、没有跳过。
该步骤沿用 `Windows unit tests` 汇总门禁，静态 `db:validate`、既有伴侣 DB 回归
与 guard 保持各自覆盖。回放只使用临时数据库，不读取用户 profile。

## Companion script

- 路径和 basename 必须与 SQL 对齐：`drizzle/scripts/NNNN_name.ts` 对应
  `drizzle/NNNN_name.sql`。
- 脚本以 raw TS 随包发布，生产环境通过 CommonJS `require()` 加载。使用
  `function run(db) { ... }` 与 `module.exports = { run }`；只允许顶层 `import type`，
  禁止顶层 `export` 和 value `import`。
- SQL、companion、`schema_version` 与 migration history 在同一事务中提交。脚本应保持
  确定性，并为历史 fixture、部分旧 schema 和重复存在的列／索引设计必要的幂等守卫。
- companion 接收同步 `better-sqlite3` 实例，在受控 migration 事务内使用 `.get()`、
  `.all()`、`.run()` 是契约的一部分；不要把这种同步写法复制到运行期业务代码。

### 历史用量估值的原币修复

0159 纠正旧客户端按固定 6.7 折算的订阅估值。能从旧版内置美元报价或明确换汇标记判断来源的记录在升级时自动恢复。后期的人民币参考估值也可能来自用户自填单价。对这类记录，先核实当时的供应商、模型及原始报价，再由账号所有者确认具体记录。

支持人员可在升级前将确认清单保存为该账号 SQLite 文件旁的 `<数据库文件名>.native-usd-estimates.json`，限制为本人可读写。清单为版本 1 的 JSON 对象，`records` 中每项包含 `id`、毫秒时间戳 `createdAt`、折算后的人民币 `amount`、当轮 `provider` 和按原顺序排列的 `models`。升级逐条复核快照和估值类型。模型日汇总仅在原金额可与已恢复的明细完整对账时迁移；token 计数随原行保留。真实费用和无法核实的币种保留原值。确认清单仅限本机，不进入 Git、日志或支持工单。

## 未合入 Migration 与本地数据

- 未进入 `main` 的 migration 禁止连接共享 Cindy userData 运行；否则分支换号或回退后会让
  本地 `schema_version` 与真实结构永久分叉。
- **即使 migration 已进入当前产品主分支，只要安装包尚未包含它，也不得写进正式 profile。**
  unpackaged writer 在 CindyMeka / CindyMekaDev 上发现 pending migration 就 fail closed；
  append-only 只保证向前升级，不保证旧二进制向前兼容。要验证新 schema 必须使用
  `--isolated[=<名字>]`，等正式版发布后再用共享目录。
- 需要启动验证时，按照 `desktop-development.md` 的参数说明使用显式
  `--isolated[=<名字>]` 沙箱。migration replay 自身使用临时数据库，不污染用户数据。
- 不得为了测试 migration 临时改写、降级或删除用户数据库；需要历史状态时新增最小 fixture。
- Cindy Make 托管个人版沿用来源原版的日常 profile，但对已有数据库使用同一严格
  `checkMigrationCompatibility` 只读准入，禁止个人版迁移／修复共享 schema。全新账号
  的数据库可以按与原版一致的 schema 初始化。版本切换比较已保存的 SQL＋companion
  指纹，并以窗口及认证／数据库共同就绪作为启动成功，失败不恢复旧数据库覆盖用户记录。

## 运行期数据库访问

### 删除任务与归档

桌面删除任务时保留任务 ID 和删除状态，供同步与定时任务识别。正文、标题、列表预览、摘要、全文搜索记录和向量任务关联随删除事务一起清除。归档保留这些数据，可以恢复。0163 对历史上已标为删除的任务执行同样清理。若写入连接未加载 sqlite-vec，仅暂存待清理的向量行号，下次加载扩展时清除对应的索引行。此操作只涉及 Cindy 本机聊天数据库。

### Schema 租约的发布与故障恢复（#7135）

`localDb/schemaMigrationLease.ts` 保留既有 writer 文件与多 reader 目录契约；完整记录先在
目录外的独占候选文件写入并刷盘，再用不覆盖目标的 hard link 发布。reader 候选、恢复记录
和隔离备份不进入 reader 目录，旧客户端仍能识别正式租约。文件系统不支持该发布方式时
明确阻断，不回退到直接写半成品锁。租约获取为异步，退出／切账号必须取消在途 reader。

同一数据库的新版租约获取与回收通过原子发布的非空目录串行化：候选目录先包含唯一
PID＋UUID 文件名及可信内核启动代次的摘要，再 rename 到正式 gate。不同启动代次的
残留 gate 可回收，即使旧 PID 已被其他进程复用；同一代次、旧格式 marker 或无法取得
当前启动代次时，继续保守检查 PID。释放／回收只删该 owner 的精确 marker，
再非递归 rmdir；暂停的清理者不能删除后继 owner 的非空目录。中断释放留下的空目录可
重试回收，不引入会被原地写坏的辅助 JSON 锁。未证实跨启动的存活 PID 不回收，不可读文件
不当作损坏记录移走。
损坏且未知 owner 的记录可能是暂停中的旧版发布者，因此不得按文件年龄或解析失败抢锁。
首次观察时持久化文件身份／内容指纹和内核 boot generation；只有之后确认系统已跨过一次
启动、且原锁指纹未变，才备份隔离它。应用重启、时间跳变、文件被替换都不授予恢复权限。
Windows 用内核 boot GUID，macOS 用 `kern.bootsessionuuid`，Linux 用 `boot_id`；无法取得
启动标识时保留锁，显示支持指引，不推算启动时间。旧版首次遇到的新损坏记录需要在新版
记录证据后重启电脑一次；不能承诺安装更新后的第一次启动就自动恢复。

保留原 reader/writer 双向检查与旧版记录格式。隔离后再次校验文件身份与内容；若发现被
替换则拒绝新租约，并尝试不覆盖地恢复原路径。但旧版自身的「读死 owner → unlink」
不参与新版 gate，旧进程持有过期检查结果时仍可能删掉后继锁；无法在新版单侧消除该既有
竞态。恢复时应退出共用此数据目录的旧客户端；混合版本不能承诺任意并发恢复安全。

开库前租约故障返回 `DB_SCHEMA_LOCKED`，按真实原因显示重试或重启电脑指引，不归为
schema 版本不兼容，也不触发安装更新。恢复只操作当前账号的租约及其备份，不修改 DB、
WAL 或聊天数据。生产入口、发布中断与竞争回归见 `schemaMigrationLease.test.ts`，界面
重新打开当前账号的回归见 `LocalDbGate.retry.test.tsx`。

- Main 运行期业务代码使用 `DbClient`／`getDbClient()` 的异步 API，并 `await` Drizzle query
  或使用 `query`、`queryOne`、`exec`、`tx`。
- 不把异步 Drizzle proxy 当成同步 `better-sqlite3` 使用，也不在 Main 业务路径新增直接
  `prepare(...).all()` 之类的同步查询。
- 多步骤写操作需要原子性时使用已有命名事务／worker transaction，不在 Renderer 拼装
  数据库流程。
- **新客户端写 `messages` 的连接必须先注册 `cjk_seg`。** SQLite 自定义函数是连接级的，
  不进 schema。0103 起持久 `messages_fts` insert/update 触发器只写原文，并在
  `cjk_seg` 已注册时跳过；新连接打开后由 `registerCjkSeg` 挂 TEMP 触发器按字写入。
  旧客户端看不到 TEMP、也不会注册该函数，插入仍成功，只是新行不再按字切。生产
  worker、migration runner、漂移修复都经由 `createBetterSqliteDatabase` /
  `createWorkerDatabase` 注册。分词规格冻结在 `cjkSeg.ts`（只收
  `\p{Script=Han}`）；改这个函数必须配新的重建 migration。

### 启动时的依赖就绪

认证可用不代表 `DbClient` 已接管。主窗常驻角标与项目自动化通知桥跟随
`LocalDbGate` 的账号代次就绪状态挂载／查询；自动化 IPC 提前注册，项目加载器和目标
控制器尚未可用时分别等待 scheduler 和 Goal 的 30 秒 readiness 信号，等待期间切账号的请求拒绝继续。
自定义 MCP 的首轮读取在无 DB 时延后，由已有 account-provider readiness 流程补刷。

历史插件卡片的改名修复在 `localDb.onReady` 取得当前 owner 的 client 后等待完成，
再放行历史读取；成功写入才记录完成日志。更新仅命中旧 id、可重复执行，失败进入已有
ensure-ready 重试流程，不凭插件播种完成或之后没有警告推断数据已迁移。
保存点清理随已有 worktree maintenance 就绪点执行，避免启动时查询失败后整轮丢失。
实现见 `bootstrap-electron.ts`、`cindy-brain/cardStoreDb.ts`；回归见
`cardStoreDb.test.ts`、`scheduleReadiness.test.ts`、`AppWindowSync.test.tsx`。

## SQLite 语义避坑清单

这些是真实踩过、且失败形态全部是「无报错静默出错」的 SQLite 语义。命中相关场景时
先读本节；修复某条时必须在测试里锁定对应不变量（现有范例：
`cjkTempTriggersSurvival.test.ts`）。

### TEMP 对象 vs `PRAGMA temp_store`（#3841）

**规则：连接上任何 TEMP 对象（TEMP TABLE / TEMP TRIGGER / TEMP VIEW / TEMP INDEX）
的创建，必须排在该连接最后一次 `temp_store` 相关 pragma 执行之后。**

SQLite 官方语义（[PRAGMA 文档](https://www.sqlite.org/pragma.html#pragma_temp_store)）：

> "When the temp_store setting is changed, all existing temporary tables, indices,
> triggers, and views are immediately deleted."

即 **变更 `temp_store` 会立即、无报错地删除连接上全部现有 TEMP 对象**。这不是某个
驱动的 bug，纯 Node、worker_threads、Electron、`:memory:` 与文件库行为一致。

事故形态（#3841，v0.1.72）：`createWorkerDatabase` 先 `registerCjkSeg`（挂 TEMP 触发器）
后 `applyPragmas`（含 `temp_store = MEMORY`），触发器被静默清空；持久触发器又因
`cjk_seg` 函数守卫同时跳过 → 增量消息写入两条路都不进 FTS → 升级用户侧栏搜索按内容
完全打不中新消息。全库 310 行漏索引，无任何 error 日志。

**硬性约定**：

1. 连接初始化顺序必须是「pragma → 注册 UDF → 挂 TEMP 对象」。worker 两条路径
   （`worker/runtime.ts` 的 `createWorkerDatabase`、`client/WorkerThreadTransport.ts`
   的 `createDatabase`）直接按此顺序执行。主进程 `openWithPragmas` 因工厂承担
   native binding 解析与权限收紧，实际是「工厂（注册 UDF + 挂 TEMP）→ pragma →
   `ensureCjkFtsTempTriggersInstalled` 重挂」；pragma 会清掉工厂刚挂的 TEMP 对象，
   由收口函数重挂。新增路径优先按 worker 顺序写，不得在 TEMP 对象创建之后再
   执行 `temp_store` pragma 而不收口。
2. 新增连接级初始化代码时，禁止在 TEMP 对象创建之后再插入任何 `temp_store` pragma；
   需要调整 temp 存储策略时，必须同步审计所有 TEMP 对象的创建时机。
3. 挂载后必须经 `ensureCjkFtsTempTriggersInstalled` 收口：自检不在 → 重挂一次 →
   仍不在则抛错拒绝启动。宁可 init 失败，不可静默漏索引。
4. 复现极轻量：`:memory:` 单测里「`registerCjkSeg` → `temp_store` pragma → 断言
   触发器消失」即可稳定复现（见 `cjkTempTriggersSurvival.test.ts`）。若某个疑似
   SQLite 状态类 bug 在最小单测里复现不了，先怀疑自己的复现序列不对，再怀疑环境。

### 持久 schema 不得引用连接级 UDF

**规则：写入 `drizzle/` 的持久触发器/视图/生成列，函数引用只能是 SQLite 内建函数；
自定义函数（UDF）只允许出现在连接级 TEMP 对象里。**

UDF 是连接级的、不进 schema。持久触发器体内引用 UDF 时，任何未注册该 UDF 的连接
（回退的旧客户端、维护脚本、只读分析工具）在 prepare 阶段就会报
`no such function` —— 注意 **`WHEN` 守卫防不住这一条**：函数解析发生在语句编译期，
`WHEN` 是运行期判断。`messages_fts` 的持久触发器因此只写原文并用 `pragma_function_list`
守卫跳过，按字写入交给 TEMP 触发器；这个双层结构是被迫的，不要"简化"成持久触发器
直调 UDF。

### 通用教训

- 「CREATE/写入了」≠「生效了」。凡是创建后依赖它工作的东西（触发器、函数、虚拟表
  扩展），创建动作本身必须紧跟一条存在性/行为断言，断言失败 fail-loud。
- 失败形态是「无报错 + 功能静默缺失」的 SQLite 交互，review 和测试都拦不住直觉盲区；
  涉及 schema 联动的新设计，先在最小 `:memory:` 单测里验证「创建 → 生效 → 持久存在」
  完整链条，再落实现。

## 工具结果归档诊断

`toolResults.compactSession` 仍使用 version 1 的 `tool_result_compacted` 标记；可选
`diagnostics` 只保留 `maker-shared/tool-result-compaction` 白名单中的布尔值、固定状态和
已知错误码。动作结果、Computer Use 的 observation、Browser Use 的 afterSnapshot
和后置条件分别记录，不能相互替代或从自由文本推断。
错误正文、输入、窗口信息与媒体不得进入该摘要；新增字段或错误码需显式扩展白名单。

长结果在 8K 字符持久化截断前提取摘要，将有限摘要放在截断后缀前；卡片结果仍为含引用与摘要的合法 JSON。
解析只接受完整 JSON（包括数据库再次编码的字符串）、工具错误包装、单块 MCP 文本结果或该有界后缀；超过
1 Mi 字符的 JSON 不解析，缺失、未知或损坏的字段直接省略，不能声称全部结果都有摘要。
归档通过运行时 SQL UDF 复用同一提取器，两条 worker 路径保持一致，不改持久 schema。
已归档记录不回填；共享读取器继续接受旧四字段标记，新摘要字段由同一白名单清洗。

## Review 清单

1. 是否通过「Schema 变更克制原则」四项判据（真实读写闭环、无法用现有结构或运行期机制合理替代、
   全链路收益大于成本、未明确要求改库时已先确认），而不是把可由运行时逻辑解决的状态塞进永久 schema？
2. migration 是否基于最新主干生成，且只追加未合入的新序号？
3. SQL、snapshot、journal、schema 与可选 companion 是否表达同一最终结构？
   新增 migration 文件本体是否零注释？
4. companion 是否为 CommonJS、确定性且具备必要的历史兼容守卫？
5. 是否只在隔离数据库或 replay fixture 上运行了未合入 migration？
6. `db:validate` 与 migration replay 是否都通过？未执行时是否明确说明原因？
7. 是否新增或调整了连接初始化顺序（pragma / UDF 注册 / TEMP 对象）？若是，是否
   经 `ensureCjkFtsTempTriggersInstalled` 收口？worker 路径是否保持「pragma →
   UDF → TEMP」；主进程若必须「工厂 → pragma」，pragma 后是否立即重挂？
