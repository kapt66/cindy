# 第九轮上游同步：`origin/main` → `meka/main`（2026-12-02）

> 本轮把上游 `origin/main` 的最新提交语义合并进本仓 `meka/main`。
> 上一轮（2026-11-17）报告见 [`2026-11-17-origin-main-to-meka-main.md`](2026-11-17-origin-main-to-meka-main.md)；
> 迁移总账见 [`xdmaker-meka-to-cindy.md`](xdmaker-meka-to-cindy.md)（本轮登记为 **§11.52**，阶段 2 回填）。
> 接纳策略与四阶段验收判定见 [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md)；
> 结构层静默丢失门禁见 [`development-workflow.md`](../dev-rules/development-workflow.md) §4。
>
> **状态（阶段 2 收口，2026-12-02）**：**最终代码 HEAD = `7aba6246ee`**（父 `99268cba71`；含 F6–F8 收口：
> 确认框键盘守卫状态泄漏**产品修复** 2 文件 + cc-manager 测试契约对齐 1 文件）。提交链：merge1 `5dc2c1491c` →
> merge2 `ae7b50c25c` → 集成修复 `f84fda6b68`（67 文件）→ guard 收口 `092235cc3d`（4 测试）→ 测试轨回归修复
> `2d0b432f67`（39 文件）→ smoke 取证修复 `99268cba71`（2 脚本）→ **收口修复 `7aba6246ee`（3 文件）**。
> §1/§2/§3.1–§3.4/§4/§5/§6 已全部填写；阶段 C 两项失败登记为「未验证（模型拒绝输出探针）+ 原因 + 证据」并经维护者
> 书面接受（§3.4.1）；unit tier 终轮 residual 仅环境项、F6–F8 定向全绿（未做最终 HEAD 全量 tier，如实登记于 §4）。
> 未验证项见 §4，**不得读成通过**。
>
> **本轮收口形态**：merge1 = `c429873117`（238 冲突在此解决）；merge2 并入同步期间上游前进的 `a53521456b` 端点（0 冲突）；
> 随后三个修复批次 + 1 个 smoke 取证修复收口 typecheck/guard/测试轨/验收脚本。`meka/main` 在验证通过后
> fast-forward 到 **`99268cba71`**；**未推送**（push 即门禁）。
>
> **文档侧已完成**：迁移总账 **§11.52**、白名单 **WL-36/WL-37** 与 WL-26 边界、`database-and-migrations.md` 第九轮段、
> reviewer 两处文档计数/引用；剩余仅 unit tier 复跑数字（收到后回填）。

## 1. 基线

| 项 | 值 | 说明 / 证据 |
| --- | --- | --- |
| 本仓合并前 `HEAD`（`meka/main`） | `c349c22493`（2026-12-02 14:20 +0800） | lead 实测；本文件在合并 worktree 复核 `git rev-parse HEAD` 一致 |
| 上游 `origin/main`（**merge1 合并目标 = 当时的 `MERGE_HEAD`**） | `c429873117cf57f4adf934e14d7d3c76ef798cf8`（2026-12-02 16:53） | 复核 `git rev-parse MERGE_HEAD` 一致（`fix(mobile): decouple pasted images from pickerBusyRef lock (#14679)`）；**同步期间上游又前进 2 提交，已由 merge2 并入**（§1.1） |
| 上游最终端点（**merge2 目标**） | `a53521456bf7d9db22ee42d2bed64fc3f8cba1bc`（2026-12-02 17:15） | merge2 并入；`git rev-list --count c429873117..a53521456b` = 2（§1.1） |
| `merge-base` | `e8b5e2fd965c70c30959fca3f1b3449b299ae61a`（**= 第八轮登记的上游端点**） | `git merge-base HEAD MERGE_HEAD`；区间无跳跃，merge1 接纳 5576 个上游提交 |
| 上游独有提交 | **5576**（3968 非 merge + 1608 merge；`e8b5e2fd..c429873117`）；merge2 再 +2 → **5578**（`e8b5e2fd..a53521456b`） | 复核 `git rev-list --count`（5576 / 5578） |
| 本仓独有提交 | **264**（`e8b5e2fd..HEAD`）；其中**真增量 51**（`3c9e1806e5..HEAD`，2026-11-17..12-02，49 非 merge + 2 merge） | 复核 `git rev-list --count`；其余 213 个是第 1–8 轮已并入的历史 Meka 工作（08/09/10 月），不会产生新的冲突面 |
| 上游本轮改动规模 | **9849 文件 / +1511809 −175906**（merge1 基线 `e8b5e2fd..c429873117`）；merge2 另并入 2 提交 4 文件 | 复核 `git diff --shortstat`；merge2 净改动 6 文件（4 上游 + 2 处 `downloadVerifiedPlugin` 签名收口，见 §1.1） |
| 本仓合并前自 base 改动规模 | 1514 文件 / +291230 −45929（`e8b5e2fd..c349c22493`） | 复核 `git diff --shortstat e8b5e2fd c349c22493`（本轮真增量 51 提交 = 631 文件：A250 / M370 / D9） |
| Git 冲突路径 | **238**（**229 `UU` + 4 `AA` + 5 `DU`**，merge1） | 复核 `git diff --name-only --diff-filter=U` = 238；`UU` = 229；`AA`/`DU` 与工作包清单逐个核对（见 §1.2） |
| merge 命令 / 语义 | merge1/merge2 均 `git merge --no-commit --no-ff`（**无** `-X ours` / `-X theirs`）；**merge2 自动合并成功、0 冲突** | `_analysis/merge2-attempt.log`：「Automatic merge went well」 |
| 合并 worktree / 分支 | `C:\Workspace\cindy-sync-1202` / `sync/origin-main-20261202` | — |
| 合并提交（双父） | **merge1 `5dc2c1491c`**（父 `c349c22493` + `c429873117`）；**merge2 `ae7b50c25c`**（父 `5dc2c1491c` + `a53521456b`） | 复核 `git log -4 --format='%H %P %s'`；均 DCO 签名（`Signed-off-by: zhouwenkang`） |
| 集成修复提交（单父） | **`f84fda6b68`**（父 `ae7b50c25c`）：`fix(sync): 第九轮同步合并收口（typecheck / guard / 构建元数据）`，**67 文件**；首轮 typecheck 72 错误 → 0 | `git show --stat f84fda6b68`；`_analysis/verify-stage-b-static.md` §0 |
| guard/测试收口提交（单父） | **`092235cc3d`**（父 `f84fda6b68`）：`fix(sync): guard 期望同步与插件测试收口`，**4 文件**（`mobileClientPromptNote.contract` / `plugin-market/api.test` / `projectsSidebarSection` / `GhostPluginPage.tsx`） | `git show --stat 092235cc3d` |
| 测试轨回归修复提交（单父，**产品代码冻结**） | **`2d0b432f67`**（父 `092235cc3d`）：`fix(sync): 阶段 B 测试轨回归修复（unit/db/runner）+ 验收脚本与移动端深链`，**39 文件**（4 处生产修复 + 测试/夹具/锚点适配 + `scripts/meka-{session,ui}-smoke.mjs` 与 shared 模块 + mobile `cindy://` 深链） | `git show --stat 2d0b432f67`；修复清单见 §3.3.1 |
| smoke 取证修复提交（单父，**代码最终 HEAD**） | **`99268cba71`**（父 `2d0b432f67`）：`fix(smoke): 会话验收脚本按真实回复行取证、探针只索取标识符`，**2 文件**（`scripts/meka-session-smoke.mjs` 重写 + 新增 `scripts/shared/meka-smoke-messages.mjs`；**产品代码与测试代码未变**） | `git show --stat 99268cba71`；verify-stage-c §12.1 |
| 收口修复提交（单父，**最终代码 HEAD**） | **`7aba6246ee`**（父 `99268cba71`）：`fix(sync): 收口确认框键盘守卫状态泄漏与 cc-manager 测试契约`，**3 文件**（产品 2：`confirm-dialog-provider.tsx`、`confirmDialogKeyboardGuard.ts`；测试 1：`maker-cc-manager/__tests__/remote-query.test.ts`） | `git show --stat 7aba6246ee`；F6–F8 归因见 §3.3.1 |
| `meka/main` 状态 | 待在**最终代码 HEAD `7aba6246ee`** 上 fast-forward；验证已终验（`99268cba71` 阶段 C + F6–F8 定向，§3.4/§3.3.1） | 未推送，未改写维护者提交 |
| DB 迁移 | 上游本轮新增 **21 条**（上游编号 `0150..0170`）→ Meka 谱系顺移为 **`0153..0173`**；`db:validate` **6/6 PASS**（174 sql / 174 snapshot / 68 companion） | 见 §2.1（g-db 报告已确认） |
| 上轮裁决继承 | 第三～八轮裁决继续有效 | `merge-base` 恰为第八轮上游端点，本轮区间不覆盖已裁决变化的历史 |

### 1.1 上游端点在 merge1 后前进 2 个提交（已由 merge2 并入）

本地 `origin/main` 在 merge1 开始后指向 **`a53521456b`**（2026-12-02 17:15），比 merge1 目标 `c429873117` **多 2 个提交**：

| 提交 | 主题 | 触碰文件（`git diff --name-status c429873117 a53521456b`） |
| --- | --- | --- |
| `60d94489a0` | `fix(desktop): 修复多图长会话解码缓存溢出导致本地图片误判损坏的问题 (#14727)` | `renderer/components/chat/ChatLoadingImage.tsx`、`renderer/__tests__/chatImageView.test.ts` |
| `a53521456b` | `fix(mobile): 补齐印尼语目录缺失的 12 个翻译键，修复 main 上 i18n parity 失败 (#14749)` | `apps/mobile/src/i18n/locales/id/{deviceLink,session}.json` |

- 这 4 个文件**都不在 238 个冲突路径清单内**（merge1 不含这 2 个提交）。
- **处置（已执行）**：merge1 收口后以 `a53521456b` 为端点再合并 → **merge2 `ae7b50c25c`，自动合并成功、0 冲突**
  （`_analysis/merge2-attempt.log`：「Automatic merge went well」）。merge2 相对 merge1 的净改动为 **6 文件**：
  上表 4 个上游文件 + `plugin-market/{download,service}.ts` 各 1 行（`downloadVerifiedPlugin` 参数顺序恢复上游签名：
  `progress` 在前、`options` 在后）。merge2 的 `audit:merge --merge-commit HEAD` **PASS（全 0）**，见 §3.1。
- 因此**最终上游端点是 `a53521456b`**；阶段 B/C 以**代码冻结 HEAD `2d0b432f67`**（含后续三个修复批次）为准（§1 / §6）。

### 1.2 冲突分组与工作包

按能力组路由给 10 个并行解决工作包（组清单 `_analysis/wp9/g-*.txt`，原始报告 `_analysis/wp9/wp9-g-*-report.md`；
`_analysis/` 由 `.git/info/exclude` 排除，不入库）。**10 组清单合计恰为 238 个路径，与 Git 冲突全量一一对应。**

| 工作包 | 冲突路径 | 形态 | 代表路径 | 原始报告 | 本文件 §2 状态 |
| --- | --- | --- | --- | --- | --- |
| g-core（maker-core / Pi / maker-host） | 22 | 22 `UU` | `maker-host/{index,active-catalog}`, `maker-core/agents/{codex,pi,base-agent}`, `maker-core/types/common.ts` | `wp9-g-core-report.md` | 已填 |
| g-db（数据库谱系） | 18 | 15 `UU` + **3 `AA`** | `drizzle/meta/{0150,0151,0152}_snapshot.json`, `localDb/ipc/{sessions,createUserSession}`, `localDb/{mapper,sessionOpening}` | `wp9-g-db-report.md` | 已填 |
| g-docs（治理规则与设计文档） | 24 | 24 `UU` | `AGENTS.md`, `docs/dev-rules/*`（11 份）, `docs/design-rules/*`, `docs/legal/notices/**` | `wp9-g-docs-report.md` | 已填 |
| g-i18n（12 语 + 新增 `id` + GLOSSARY） | 13 | 13 `UU` | desktop 12 语 `common.json` + `i18n/GLOSSARY.md` | `wp9-g-i18n-report.md` | 已填 |
| g-identity（身份 / 构建 / 更新 / 脚本 / 生成物） | 26 | 26 `UU` | `package.json`, `pnpm-lock.yaml`, `authManager.ts`, `bootstrap-electron.ts`, `deepLink.ts`（main + renderer）, `restart-desktop-remote.mjs` | `wp9-g-identity-report.md` | 已填 |
| g-makeripc（maker-ipc / Orca / lizi-mcps） | 38 | 38 `UU` | `maker-ipc/{register,makerSendTransaction,agent-input-coordinator,orcaWorkerCreationService}`, `hook-control/session-runner.ts`, `im/shared/*`, `lizi-mcps/src/orca/server.ts` | `wp9-g-makeripc-report.md` | 已填 |
| g-plugins（插件基座 / 面板 / 市场） | 45 | 45 `UU` | `cindy-brain/{index,pipeDispatcher}`, `plugin-market/*`, `preload/preload.ts`, `renderer/features/plugin/*`, `shared/ghost.ts`, `plugin-protocol/src/index.ts` | `wp9-g-plugins-report.md` | 已填 |
| g-uichat（对话 / 设置 / 杂项 UI） | 16 | 16 `UU` | `chat/{MessageStream,ErrorBanner}.tsx`, `new-chat/{ModelSelector,UnifiedModelPanel}.tsx`, `settings/ProvidersSection.tsx`, `shared/ipc-errors.ts` | `wp9-g-uichat-report.md` | 已填 |
| g-uinav（侧栏 / 新会话 / UI 导航） | 28 | 27 `UU` + **1 `AA`** | `SidebarTopNav.tsx`, `CCAgentSidebarUpper.tsx`, `NewMakerDraftRoute.tsx`, `ChatInput.tsx`, `router.tsx`, `new-chat/__tests__/DeviceSwitcherPill.test.tsx`（`AA`） | `wp9-g-uinav-report.md` | 已填 |
| g-wl26（日志上报退役） | 8 | 3 `UU` + **5 `DU`** | `main/log-upload/{index,logUploadSettingsStore,uploadRunner}.ts`, `performance-trace/restore.ts`, `renderer/hooks/useLogUploadSettings.ts`, `shared/logUpload.ts` | `wp9-g-wl26-report.md` | 已填 |
| **合计** | **238** | 229 `UU` + 4 `AA` + 5 `DU` | — | **10/10 已产出** | **10 已填** |

## 2. 逐组解决结论

> 本节只记「**最终有效行为 + 保留的 Meka 不变量 + 跨组收口 + 残留风险**」，不复制工作包流水账。
> 原始报告在 `_analysis/wp9/wp9-g-<group>-report.md`；**10 份工作包报告已全部产出并归纳入本节**，
> 各组「定向验证」只代表工作包内单文件/小批量实跑，**不是**阶段 A/B/C 门禁结论。各组报告里写的「未 stage」是**解决当时**的状态；合并内容已由 lead 以 merge1/merge2 与后续修复批次提交（§1），**代码冻结 HEAD 为 `2d0b432f67`**。

### 2.1 数据库谱系（g-db，18 路径：15 `UU` + 3 `AA`）

- **结论**：18/18 清单文件 0 冲突标记（15 `UU` + 3 `AA`，`AA` 按 Meka 已发布内容取 `:2:`）；解决当时未 stage。
- **谱系顺移**：上游本轮新增 **21 条** migration（上游 `0150..0170`）整体 +3 为 Meka **`0153..0173`**：
  21 SQL + 15 companion + 21 snapshot + `_journal.json` 全部顺移/重建；journal **174 条、idx `0..173` 连续、
  tag 唯一**，既有 `0..152` 段逐字节保留；工作树内无上游原号文件残留。
- **偏移证明（blob 相等）**：上游 `0147/0148/0149` ≡ Meka `0150/0151/0152`（`HEAD` 与 `MERGE_HEAD` blob SHA
  完全相同）；旁证 `0144≡0147`。结论与第三～八轮一致：上游 `N` ≡ Meka `N+3`。
- **snapshot（三重对照）**：`merge(Meka0150, 上游0147)===Meka0150` 等 3/3 **BYTE-IDENTICAL**；随后生成的
  21 份 = 上游 snapshot + **恰 15 项 Meka delta**（2 表 + sessions 10 列 + 2 索引 + 1 外键），`extras=15` 逐份核验
  21/21 通过、`id/prevId` 链自然接上；`0171/0172/0173_snapshot.json` 为全新文件。
- **companion / 冻结**：15 条 companion 逐字节取自上游（上游 6 条无 companion，未凭空补造）；`db:validate` 实测
  **174 sql（0000..0173）/ 174 snapshot / 68 companion 全 CJS**；固定基线 80 SQL + 23 script、canonical 基线
  `meka/main@c349c2249` 冻结 153 SQL + 53 script、`violations=0`。
- **对象碰撞：无**：`0153..0173` 的 SQL + companion **`DROP` 0 命中、`meka_` 0 命中**；新增列与 Meka 15 项 delta
  名称零交集，不需要像第七轮 `0139` 那样给 Meka companion 建的对象打补丁。
- **localDb 语义重挂（上游宿主 + Meka 语义）**：`mapper.ts` 保留 `normalizeScheduleWorkspaceKind` + 上游
  `inheritedProjectDir`；`index.ts` 并集 `seedBuiltinMekaProjects`（删 HEAD 死 `BRAND_IDENTITY` import）；
  `createUserSession.ts` 取上游新结构（`projectForNewTask`/`membership`/`admitRuntime`/`deferGitInit`），Meka 显式
  创建归一普通 kind + `projectDir`、显式绑定优先并跳过 membership、`ALLOWED_WORKSPACE_KINDS` 保留 `'meka'`；
  `sessionOpening.ts` 收上游 `!isPluginEngineKind` + `admitRuntime`，保留 `resolveSessionIdentityForCreate` 隐式绑定；
  `sessions.ts` 先走上游 `assertSessionWorkspaceKindPatch`，再接 Meka 不可变守卫与隐式绑定（同一 UPDATE 写成对绑定）；
  `bots.ts` 取上游 thin wrapper（实现移至 `botGroupLaneCore.ts`），Meka 群 lane 绑定改由 `openSession` 创建缝承担。
- **保留的 Meka 不变量**：WL-3.9（四个写入侧锚点：mapper 成对校验、createUserSession 归一、sessionOpening 创建缝、
  sessions:update 不可变 + 隐式绑定；群 lane 经创建缝 + 清单外 `botSessionCore.ts` 补成对 payload 转发）；
  WL-3.6（`sessions:update` 拒绝语义不变，仅错误文案改为上游 `invalid workspaceKind`；DB enum/旧行读取不变）；
  WL-11（新迁移不 DROP/不改 Meka 对象，已发布 `0147..0152` 链零字节改动）；WL-30 交叉（PSB 终态观察者 +
  `listActiveRemoteSessions` 保留）。
- **定向验证（报告 §5，非全量门禁）**：`db:validate` **6/6 PASS**（真实输出 174 sql / journal 对齐 / 无 drift /
  174 snapshot / 68 companion CJS / 冻结与 canonical 基线）；定向 vitest：`migrationReplay` 38、`sessionsUpdate` 199、
  `botCanonicalSession` 362、`dbSlimmingUpgradeOrder` 2、`botTx` 44、`drizzle-split+sessionOpening+migrationCompatibility+
  dbMigrationStartupState` 54、host `raw-hook.test.mjs` 3/3；16 个被编辑 TS 文件 `ts.transpileModule` 全 OK。
- **风险 / 待收口（报告 §6）**：① docs 上游原号引用**已在 stage 1.6 修复**：
  `protocol-compatibility/task-inbox-snooze.md` 的「迁移 0165（`0165_whole_nemesis`）」已改为 Meka 实际编号
  **0168（`0168_whole_nemesis`，文件与 companion 均存在）**；`database-and-migrations.md` 已补第九轮段
  （已发布 `0000`–`0152`、第九轮追到 `0173`、db:validate 实测 174 sql / `0000..0173` / 174 snapshot /
  68 companion / canonical 冻结 153 SQL + 53 script）；
  ② `bots.ts` 取单侧需 lead 在 `audit:merge` 按「上游重构 + 语义重挂」解释；③ 未跑 typecheck（lead 统一）；
  ④ `drizzle-proxy-perf.bench.ts` 只做列并集与语法核验，未跑性能门禁；⑤ 本轮 21 SQL/15 script 尚未进 canonical
  冻结集（下一轮冻结，符合 append-only）；⑥ lockfile 需 lead `pnpm install` 重生成。

### 2.2 插件基座 / 面板 / 市场（g-plugins，45 路径，全 `UU`）

- **结论**：45/45 文件 0 冲突标记、TypeScript 语法解析 0 错（`parse-check.cjs`）；以上游为宿主（`cindy-brain/index`、
  `plugin-market/{service,api,download,registerIpc}`、`mcp-integrations/ghost`、`shared` 契约与渲染页面结构全部接纳上游
  重构），Meka 语义重挂；两侧纯数据/常量/注册项做并集。未跑 vitest / typecheck。
- **协议与共享契约**：`plugin-protocol/src/index.ts` 保留 `mcpr-plugin-capability` + 补上游 `visibilityAudience` /
  `managedRelease`；`shared/pluginMarket.ts` 保留 `PluginPendingUpdate`（WL-31 前置更新提示）+ 上游默认排序；
  `shared/ghost.ts` 的整文件冲突是 **CRLF 假冲突**（ours 侧 blob 全 CRLF），按 LF 归一后 `git merge-file` 三方合并，
  真实冲突只有 2 处：`GhostPermissionItem['kind']` 并集 `'mcpr'/'live-screen'/'executor'/'file-opener'`；`agent` 空详单
  拒绝保留 Meka `!preserveHistoricalTasks` 护栏（2026-11-30 真机回归）+ 上游 `modelPreferences/checks/checkSources` 校验。
- **plugin-market（main）**：`api.ts` 收上游 `rateLimitHooks`/`detail({includeUpdates,usage})`，保留 Meka 双形态身份参数、
  `pluginEdition()`、`MekaPluginMarketApi`（身份读取器必填）与 `mekaDetailParseOptions()`→`oidcTokenScope:'meka-internal'`
  （WL-27）；`download.ts` 保留 Meka 双档上限 8/128 MiB 与百分比节流，并集上游 `progress`；`service.ts` 构造器并集
  （Meka `PluginMarketServiceOptions` + 上游 rate limit tracker）、`reconcileMarketInstallations` 以上游宿主包住 Meka
  `applyDefaultInstalls` / `applyAutomaticUpgrades` 与 WL-28 独立路径 `applyBundledDefaultInstalls`。
- **cindy-brain / ghost 网关**：`index.ts` 并集上游 authManager/form 槽/`getGhostFormSlot` 与 Meka 导入块、
  `publishingSource` 第 4 参 `readMekaMarketInstallation`、`requestGhostHostConfirmation`；`ghostInstallConsent` 并集
  Meka `preAuthorized`（WL-9 目录级预授权）+ 上游 `freshGrant`；`pipeDispatcher` 保留 `mekaPsbModelCall`（WL-27.1）+
  上游 `isCurrent`；`GhostRuntime` 保留 `isCurrentInstall`（WL-9.7 代次核对）+ 上游 `isRunningInstall`；
  `ghost.ts` **接受上游本轮删除**工具结果图文字描述（`buildToolResultImageDescriptions` 等），无残留引用。
- **preload / vite-env**：保留 Meka `ackConfirm` 回执与 confirm 桥；**WL-26 五个上报 API 继续不暴露**
  （`log-upload:` channel 计数 0，仅注释说明）。
- **渲染层**：`pluginCatalogMemory` 保留 Meka `surface` 维度（默认 `'plugins'`）；`GhostPluginPage` 保留 Meka 三态页/
  开发卡/渠道账本过滤，以 `/plugins` 目录模型上游 `PluginCatalogView` + `detail cache` 为宿主（`relatedCatalog` 在 Meka
  面为 `undefined`，不跨渠道读 Cindy 目录）；`MarketPluginDetailView` 以上游 install-ring 为宿主并并入 Meka `progress`；
  `GhostPluginDetailView` 以上游 hero 组件为宿主、保留 DEV/`displayId`/`minCindyVersion` 只读事实与「更多操作」菜单；
  `GhostToolCard`/`MessageStream` 保留 Meka 提交坞/流程卡/回执（WL-33）。15 个测试文件以上游为宿主，2 个保留 Meka
  显式调用（`ghostLocalFileIpc`、`pluginCatalogPrewarm`）。
- **保留的 Meka 不变量**：WL-9（渠道 API 选择/`channel:'meka'`/`meka-ledger`/忽略本轮旧键/开发三态卡/派生 runtime id/
  8·128 MiB）、WL-27（必填身份读取器 + oidc 解析钩子 + 独立账本）、WL-27.1（`mekaPsbModelCall`）、WL-28（`applyBundledDefaultInstalls`
  独立路径 + `defaultInstallSource`/`bundledDefaultGhostIds`）、WL-26、私有插件标签 `personal-meka`。
- **存量插件兼容自检**：`RECEIPT_SCHEMA_VERSION=2`、内容指纹 `cindy-ghost-content-v2`、普通包 8 MiB、Meka 双档
  8/128 MiB、`x-cindy-version` 真实版本头、独立账本注入、**未新增任何 `ok:false` 拒绝点**。
- **定向验证（报告 §5）**：45 文件 parse errors **0**；45 文件冲突标记 **0**；WL-26 channel/API 残留仅注释。
- **风险 / 待收口（报告 §6）**：① 未跑 vitest/typecheck（预计有 unused import，尤其 `GhostPluginPage` /
  `GhostPluginDetailView` 旧布局符号），建议 lead 定向跑 `src/main/plugin-market`、`src/renderer/features/plugin`、
  `src/main/cindy-brain`；② 15 个测试 hunk 基本取上游，本组 Meka 断言覆盖弱于上一轮；③ `PluginDetailHeader` 重构后
  DEV 角标从图标角标变成 hero `status` 文案（产品若要保留原形态需跨包改动）；④ Meka 面 `relatedCatalog` 关闭（缺 query
  读口）；⑤ `GhostPluginPage` 两套外壳的滚动/样式需实机验证；⑥ 上游删除工具结果图文字描述若 Meka 产品仍依赖，需单独立项。

### 2.3 maker-ipc / Orca / lizi-mcps（g-makeripc，38 路径，全 `UU`）

- **结论**：38/38 文件 0 冲突标记、可被 TypeScript transpile 解析；解决当时未 stage。其中 4 个测试文件因其他工作包正在
  收口的 `cindy-brain/index.ts`（另有 `scheduleSlot.ts` 历史残留）仍有语法级冲突而**无法收集**（见风险 1）；
  其余能独立收集的 15 个测试文件 **1091 例全绿**。
- **`register.ts`（16 处冲突，本轮最重文件）**：以上游 27k 行结构为宿主逐 hunk 语义解决 —— MCPRouter 早返回仍先于
  `ensureRemoteHostReady`（WL-4.1.2/4.1.3）；Meka 远端 Skill bundle 块（WL-4.1.8）整体留在上游「供应商组换电脑重试」
  循环**之前**一次，并把上游新增 `reconnect` / `relocateForFreshStart` / `claimedReconnectToken` / `preserveStartupStoppedError`
  包进同一 try：成功释放旧 revision、失败 unbind + 恢复旧 handle；`bootstrapSessionOnce` 保留 Meka row-first 身份收口
  （`ensurePersistedMekaSessionBinding` → `resolveSessionIdentityForCreate` → `insertProvisionedSessionRow` →
  `applyMekaRuntimeConfig`），上游 shared-task `assertAccess` 穿透、ACP role briefing、`await applyOrcaInstructions` 全收；
  失败 finally 同时撤销未绑定行 + 上游 reconnect handoff 恢复/计时/guest token 释放；`assertMekaManagedPsbOwnerInput`
  （WL-35）与 PSB 发送前重建/占用闸门保留。
- **其他关键重挂**：`orcaWorkerCreationService` 以上游 `finishWorkerCreation` 为宿主，Meka Host 目标解析/远程 access
  升级/成对绑定继承移植进新函数；`makerSendTransaction` 上游收窄事务 + Meka prepared hooks 与 PSB 重建/占用闸门；
  `sessionOptionsReconciler` 接上游 `sessionCreateReconciliation` 契约 + Meka 持久绑定三键恢复；`sessionRepo`/`turnRunner`/
  `session-runner` 并集上游 runtime ports/ACP 重构与 Meka 冷启动注入；`fork.ts` 保留 Meka 未绑定源行创建侧解析补绑定
  + 上游 `commitForkSession`；`projectCatalog` 上游抽 core 后外包 Meka 目录追加（不复制实现）；`session-share` 版本口径
  合并（acp → v3、meka 段 formatVersion 2/minReader 1）；`task-migration` 保留 `MIGRATION_MEKA_UNSUPPORTED`。
- **Orca 工具口径 23（与 g-docs/g-uichat 对齐）**：`packages/lizi-mcps/src/orca/server.ts` 收上游 `set_worker_runtime` +
  保留 Meka `wait_for_worker` = **23** 工具（18 内置 team + `set_worker_runtime` + 3 诊断 + `wait_for_worker`），头部注释
  改为准确口径；`sessionContext.test.ts` 工具数 22→23 并同时断言两者。
- **生成物**：`helpKnowledge.generated.ts` 用 `pnpm --filter desktop gen:help-kb` 重新生成（`wrote 33 docs`），未手解（LF 写入，
  CRLF 归一由 lead 收口处理）。
- **保留的 Meka 不变量**：WL-3.9（register 身份收口/先落行后启动、reconciler 三键、IM/`hook-control` 冷启动同一注入入口、
  Worker 按绑定继承、Meka 目录外部投影）、WL-3.8（fork 继承）、WL-17（`.cshare` 往返）、WL-25、WL-29/30（三 transport /
  PSB 发送前重建/占用/释放）、WL-31（创建入口语义不变）、WL-34、WL-35（本机用户输入边界三路径共用判据）、WL-4.1.8（bundle
  revision 成对 release）、Orca 23 工具口径。
- **定向验证（报告 §5）**：冲突标记 38/38 = 0；transpile 38/38 OK；`gen:help-kb` 33 docs；vitest 汇总 **1091 passing**
  （`makerSendToSessionOrdering` 36、`orcaSessionStartOptions` 78、`orcaLifecycle+botGroupChat` 166、`task-migration` 69、
  `sessionShareImport` 85、`lizi sessionContext+createWorkerTool` 72、`orca-bridge-prompt` 19、`projectCatalog+session-runner`
  255、`sessionRepo/turnRunner` 4 文件 262、reconciler 7、`sessionCreateHandler+sessionRequest` 42）。
- **风险 / 待收口（报告 §4）**：① **4 个测试未验证（非失败）**：`fork.test.ts`、`goal-host/__tests__/sessionRestore.test.ts`、
  `makerSendTransaction.test.ts`、`maker-ipc/__tests__/agent-input-coordinator.test.ts` 被 `cindy-brain/index.ts:2523`
  的 esbuild 解析错误阻塞，`cindy-brain` 收口后须重跑这 4 个文件；② 未跑 typecheck（`register.ts`/`makerSendTransaction.ts`/
  `orcaWorkerCreationService.ts` 的类型层交 lead 门禁）；③ `projectCatalog` 上游删除了 teammate 项目过滤（本包按宿主接纳；
  若属上游误删需 lead 决定 core 侧补回）；④ `helpKnowledge.generated.ts` LF/CRLF 归一化由 lead 收口。

### 2.4 maker-core / Pi / maker-host（g-core，22 路径 + lead 追加授权 3 个 Pi 测试文件）

- **结论**：22 个清单文件 + 3 个授权测试文件共 25 个文件 **0 冲突标记**；解决当时未 stage、未改 merge 元数据。
  以上游为宿主，把 Meka 语义**等价重挂**到上游新结构，不做机械并集。
- **视觉桥退役（按上游）**：`maker-host/index.ts` 接受上游 `docs/plans/vision-bridge-removal.md` 的整段删除
  （`VISION_BRIDGE_DEDUP_MS` / `broadcastVisionBridgeEvent`），合并结果全文 `vision-bridge` 零命中；保留 `AgentDeps`
  并收下上游 `EngineKind`；Codex thread ctx 保留 Meka `routeCodexThreadRegister/Unregister` 包装，并合入上游
  `startupCatalogKey` 与 `closeCodexMcpSessionInstance`。属上游特性退役，不涉及 Meka 能力项。
- **maker-host 工厂链（WL-10.1 重挂点）**：`active-catalog.ts` / `createDesktopProviderService.ts` /
  `provider-route.ts` / `codex-proxy-host.ts` 以上游新结构为宿主，Meka 托管模型供应端口全部保留：
  `setMekaManagedSupplyReader(getMekaModelSupplyService)`、`active-catalog` 的 supply 注入与
  `MEKA_MODEL_SUPPLY_SOURCE_ID` 冲突 gate、`readMekaProviderGate` / `notifyMekaManagedProviderChanged`、
  `isMekaManagedProvider` / `buildMekaLocalCodexDecision`。
- **Codex 宿主重构**：保留 Meka `appServerCwd`（PSB 宿主 cwd）、`mekaWireModel`（精确 wire model）、
  原生子代理硬关（`codexNativeSubagentsDisabled` → thread 级 `agents.enabled=false`，覆盖 thread/start、
  thread/resume 与 workspace-routing reload）；合入上游 resume `useTargetBudget` /
  `currentThreadWorkspaceConfig(...)` 与 `captureThreadResumeOwnership`。
- **Pi（WL-16 / WL-18）**：披露门行为不变 —— 拦下发生在权限询问之前、不弹权限、不触达 MCP、拦下即
  `markSchemaDisclosed`；记账键 `(server, tool)` + schema 指纹与「schema 真变更重新武装」由
  `mcpDisclosureFingerprint.test.ts` 全绿佐证；`UNKNOWN_SERVER` 仍按
  `connectedServers ∪ unavailableServers ∪ tools` 三集合并集判定，只对从未连接的名字贴插件课；
  unavailable 有界文案、facade 隐藏 server 的准确 reason、多选前缀常量与 header 上限均保留。
  唯一行为变化是 `disclosureSignpost` 按 lead 裁决改为上游语义（见 §2.11-①）。
- **跨层身份（WL-3.6）**：`packages/maker-core/src/types/common.ts` 取上游 `EngineKind` /
  `BUILTIN_AGENT_KINDS_LIST` / `matchEngineKind`，同时恢复旧持久化值 `'meka'`（附理由注释）；未新增以
  `workspaceKind === 'meka'` 作身份判断的代码。
- **其他重挂**：`codexHttpBridge.ts` 收上游 `getLiziMcpSessionContext` + 回执，保留 Meka Fetch-safe 端口重绑循环
  （`isFetchBlockedPort` / `FETCH_SAFE_PORT_MAX_ATTEMPTS`）+ `listenOnce` watchdog + 上游 `orphanSweepTimer`；
  `projectManagement.ts` 取上游 re-export shim（实现搬到 `projectManagementCore.ts` / `projectTools.desktop.ts`）；
  `browser-extension/native-binding.test.ts` 保留 Meka Windows junction 说明注释；`send-outcome.ts` 依次叠加
  Meka L1.3 版本错配 marker 与上游 `accountReadRetryAt` / `startupAdmission`。
- **保留的 Meka 不变量**：WL-3.6（旧 `'meka'` 值可读）、WL-16（披露门/记账/文案，按裁决更新 signpost）、
  WL-18（`nativeSkillPluginPath` + `nativeSkillRevision`；claude-code 本地 plugin 挂载；codex 本地技能宿主分区）、
  WL-10.1（托管供应全链）、Codex 原生子代理硬关、PSB 远端 cwd、maker-host 端口注入。
- **组内定向取证（报告 §4，非全量门禁）**：codex 套件 **1367 例**；Pi 披露/网关/translator 批次修正 3 个测试断言后
  **3 文件 149 例**；`maker-pi-manager/session-registry` **61 例**；`anthropic-compat-proxy/server` **206 例**；
  `maker-shared/agentInputProjection` **20 例**；desktop `send-outcome` + `native-binding` **32 例**；
  25 文件冲突标记扫描 0、22 文件 TS 解析 OK。
- **风险 / 待收口（报告 §5）**：
  1. 5 个 desktop 定向测试当时因 `apps/desktop/src/shared/ipc-errors.ts`（**g-uichat** 清单）仍有 30 个冲突标记而
     无法加载：`maker-host/__tests__/piProviderTransport.test.ts`、`mcp-integrations/__tests__/codexHttpBridge.test.ts`、
     `activeCatalog*.test.ts`、`providerRoute.test.ts`、`codexProxyHost.test.ts`。**该阻塞源已由 g-uichat 收口**
     （见 §2.6），合并结果上仍**必须补跑**这 5 个文件。
  2. 真 Pi 二进制集成测试 `pi-mcp-bridge.integration.test.ts` 被 `packages/lizi-mcps/src/xdt-helper/create_worker.ts`
     （**g-makeripc**）的冲突标记阻塞；该文件已收口（§2.3），仍须在合并结果上补跑（覆盖真实 Pi + 真 bridge 的披露门/权限链）。
  3. maker-core 无 `typecheck` script，类型级验证依赖 lead 统一门禁。

### 2.5 侧栏 / 新会话 / UI 导航（g-uinav，28 路径：27 `UU` + 1 `AA`）

- **结论**：28/28 文件 0 冲突标记（27 `UU` + 1 `AA`）；决策：union/两侧合并 20、ours 适配 3、theirs 宿主 + Meka 重挂 5
  （含 2 个 test rewrite）。单测定向约 **560 例**；未跑 typecheck / 全量门禁 / 实机。
- **`AA` 合并**：`new-chat/__tests__/DeviceSwitcherPill.test.tsx` 两侧合成一份 —— 保留 Meka 渠道/`radiogroup`/离线断言
  （4 例）+ 上游排序/离线分组断言（3 例），渠道行加入期望序列，**7/7 pass**。
- **侧栏与 rail（WL-2.x）**：`SidebarTopNav` 全收上游新骨架（`ReactMouseEvent`/rail `onIntent`/`z-page-overlay`/`pr-0 pl-3`），
  保留 Meka 槽位表 `SidebarNavigationSlot`/`mekaRow`/`mekaEntry`/`mekaTileIndex`，三处渲染路径（整段 + 搜索前后两段）共用
  同一张槽位表；`CCAgentSidebarUpper` 保留 `visibleMekaSessions`/`nonMeka*`/`RemoteWorkspaceSection`，并入上游 `taskListMode`/
  `pinnedSourceSessions`，并新增 `nonMekaStatusIndependentSessions` 让上游 inbox 模式也保持互斥（两分支都过滤 Meka/PSB）。
- **路由与会话头**：`router.tsx` 全收上游 lazy/`HydrateFallback` + pathless `CCAgentFeatureLayout` 嵌套，四条 `meka/*` 路由
  在 `:sessionId` 之前、`/meka-plugins` 重定向保留、Meka 三页仍具名 element（设计台账 `surface="meka"`）；
  `SessionContentHeader` 保留 WL-3.5 角色 chip/只读 legacy chip + 上游 snooze/notifications；`RolePillDropdown` 以上游
  WorkerMenu* 新结构为宿主、把 Meka `directoryLabels` 重挂进菜单行/详情卡/触发块；`MainListScopeHeader` 保留 WL-3.3 单一
  `SidebarHeaderActions` 实现 + 上游 `useTaskListMode`/`SidebarPluginHarness`。
- **新会话 / 草稿（Meka 重挂重点）**：`NewMakerDraftRoute` 以上游 9005 行结构为宿主（alternate model、plugin engines、
  remote creation preview、project settings、device workspace memory、goal 路由），重挂 MCPR 渠道、PSB 三件/懒建/占用、
  Meka 项目+角色+formal、`mekaModelAllowlist`、`rightOfPermissionControl`、Meka 协同资格；删除 ours 与上游重复的 model-group
  派生（12 个 `applyDraftTarget` 调用点）。`ChatInput` 接受上游「删除空输入 sole-queue 快捷插话」，PSB 门禁随 canonical send
  生效。`newMakerRouteState.ts` 以 Meka `newMakerIntent` 单一读写口为骨架 + 上游 `restoreLastCreatedWorkspace`，并为上游生产方
  同时写的新/旧两种形状加读取兜底（§4.4）。`newMakerDraft.ts` 保留 Meka `rawRemoteHostId` + 畸形 `psb:` 归一。
- **其他**：`CCAgentSessionView` 保留 Meka 模型过滤/`mekaSubmitDock`/PSB 排队只读，并入上游 `retainedUnsent`/`quoteDraftKey`/
  `sendBlocked` 等（composer 禁用/设置锁仍以 `composerDisableGate` 为唯一来源，上游新增状态在调用点 OR 入）；
  `makerChatStore` 接受上游 `retryLastError` 重写并保留 Meka PSB 占用预检包装；`useTabCreationMenu` 保留远程工作区管理页签；
  `errorMessageRestore.test.ts` 保留 WL-3.7 五语断言。
- **保留的 Meka 不变量**：WL-2/2.1/2.2（侧栏三路径 + rail，Meka 槽位不占偏好 id）、WL-2.4（路由次序与旧深链）、
  WL-3.1（互斥取数，含新增 `nonMekaStatusIndependentSessions`）、WL-3.3（共享段头实现）、WL-3.5/3.6/3.7、WL-4（MCPR 渠道）、
  WL-30 面（PSB 三件/懒建/占用/发送前拦截/管理页签）、WL-11（项目/角色/formal）、WL-4.1.9（引擎面收敛）、WL-32（模型过滤接线）。
- **定向验证（报告 §3）**：esbuild 语法 28/28 OK、冲突标记 28/28 = 0；定向 vitest：`DeviceSwitcherPill` 7、
  `machineSwitcherMenu` 36、`newMakerProjectPicker`+`newMakerDraftTargetCatalog` 186 过（1 例仅因外部 `FolderPickerPopover`
  冲突标记，三侧真实计数均为 8）、`newMakerRouteState` 17 + `genericNewMakerRouteState` 41、`useSessionLifecycleActions` 50、
  `mekaSessionPresentation` 10、`RolePillDropdown` 42、`errorMessageRestore` 20、`SidebarTopNav` 55、`mekaSidebarOrder` 1、
  `conversationSearch*` 43、dragRegion/workerCount 5。
- **风险 / 跨组（报告 §4）**：① 收口时 `new-chat/ModelSelector.tsx` 曾阻断 `chatInputAnnotationAbort`/`useTabCreationMenu`/
  `CreateWorkerPopover` 部分用例（该文件已由 g-uichat 收口，**需复跑**）；② `FolderPickerPopover` 冲突标记导致的 1 例既有断言
  已随其 owner 收口解除（测试期望不改）；③ `composerDisableGate` helper 未含上游三项新输入（建议其 owner 扩展并入参）；
  ④ `newMakerIntent` 与 legacy `dialogueTargetRequest` 并存是跨组生产方问题，本包只在读取端兜底（建议生产方统一）；
  ⑤ `NewMakerDraftRoute` 删重复派生、`ChatInput` 删快捷插话路径均属「不保留死代码」的取舍，供复核；⑥ 未 typecheck / 未实机。

### 2.6 对话 / 设置 / 杂项 UI（g-uichat，16 路径，全 `UU`）

- **结论**：16/16 文件 0 冲突标记；决策：ours 结构 + 上游语义并入 4（`ipc-errors`、`confirm-dialog-provider`、
  `ModelSelector` 接口/钩子、`ProvidersSection` 部分）、rewrite/union 12、纯 theirs 3、delete 0。未跑 typecheck。
- **`shared/ipc-errors.ts`（跨组阻塞源，已收口）**：保留 Meka 单表 `IPC_ERROR_CODES`（`IpcErrorCode = keyof`）+ 并入上游本轮
  新增 18 个错误码与 `CLOUD_CLIENT_ERRORS`/`PLUGIN_AUTHOR_IPC_ERROR_CODES` 两个域数组，保留上游新 helper；**继续不引入**
  `LOG_UPLOAD_*` / `PRIVACY_CONSENT_REQUIRED`（WL-26 上报退役）。静态核对 386 codes 无缺码。
- **模型面（WL-32 / WL-10.1 / WL-29）**：`ModelSelector` 接受上游 `purpose` 必填口/`switchWaitingForCompaction`/
  `remoteAgentLocalRailItems` 准入，并在 rail 内叠加 WL-32 过滤（`mekaPickerContains`）与 WL-10.1 托管来源隐藏
  （`isMekaManagedPickerProvider`/`mekaManagedSelectionBlocked`），删除重复声明；`UnifiedModelPanel` 收上游 rail/推荐/已隐藏区
  重构，并**新增** `filteredByMeka` 使上游新「已隐藏」区不得回灌被 WL-32 名单剔除的模型；`ProvidersSection` 收上游
  `ProviderListEntry`/外观弹窗，保留 Meka 托管来源不可重命名/改写入口拦截/`mekaSupplyStatusKey`；`ProviderLogoMark` 保留
  `isMekaProviderLogo` 精确托管 Codex Responses 路由判定。
- **远程与确认框（WL-30）**：`FolderPickerPopover` 以上游结构为底重挂 Meka `mekaProjectOptions`/`mcprRemoteOnly`/
  `psbRemoteOnly` 分支与「远程渠道隐藏浏览/对话/加远程项目入口」；`confirm-dialog.tsx` 保留 Meka 默认 `zIndex=10090`
  （>10020 普通模态内容、<10100 Toast）；`confirm-dialog-provider` 保留 Meka 键盘独占守卫 + `noteConfirmDialogOpened/Settled`
  + `restoreConfirmDialogFocus`，并与上游 blocking 槽位双 focus ref 并存。
- **其他**：`MessageStream` 并集 Meka `mekaSubmitDock`（WL-33 卡位）+ 上游 `errorProviderDirectory`；`ErrorBanner` 保留
  「同步登录态只对真 SSH host」= `sshRemoteHostId != null`（mcpr 不适用）；`SessionShareImportWizard` 以上游 `isAcp` +
  Meka `needWorkdir` 表达「绑定可恢复时由 main 解析工作目录」；`localDbFatalView` 两侧新增状态都保留；`SkillhubMarketListView`
  取上游（无 Meka 特有语义）。
- **保留的 Meka 不变量**：WL-32（rail/sections/flat 三路径过滤 + 收藏过滤）、WL-10.1（托管来源 UI 口径）、WL-30（PSB 渠道分支 +
  占用确认 + 确认框键盘/焦点/层级）、WL-33（确认框通用语义 + `mekaSubmitDock`）、WL-26、WL-10（未改 `isModelVisible`/override）。
- **定向验证（报告 §4）**：`confirmDialogA11y` 11、`confirmDialogBlocking`+`modalBlockingLayer.guard` 20、`confirmDialogFocus`+
  `useComposerSendFocusRestore` 15、`ErrorBannerCodexOAuth` 115、`providersSectionUnavailableModels` 75、`modelSelectorCustomProviderCodexGate`
  9（首红后修 `filteredByMeka` 转绿，不放宽断言）、`mekaModelAllowlist` 19、`unifiedModelPanelRendering` 253、`unifiedModelList` 27、
  `ProviderLogoMark`+`localDbFatalView` 16、`modelMarkSemantics` 7、`FolderPickerPopoverSearch` 22 过 1 失败（见风险）、
  `MekaSkillMarketListView` 2、`sessionImportAutoScan` 3、`buildRenderItemsKeyStability` 125、`ipcErrorToastText`+`hostProfileInUse` 6。
- **风险 / 待收口（报告 §5）**：① `FolderPickerPopoverSearch.test.tsx` 1 例「PSB workspace picker」失败在合并前 HEAD 即复现
  （测试未包 `ConfirmDialogProvider`，属既有问题，文件不在本组清单）⇒ 需 lead 决定「给测试补 provider 包装」或「调整 picker 依赖」；
  ② `ipc-errors` 与 log-upload 跨组耦合：上游新增 `main/log-upload/__tests__/manualUploadIpc.test.ts` 引用已删码 —— 已由 g-wl26
  §8 授权删除该测试，收口时确认 log-upload 组维持 `DU` 删除；③ 未做类型检查（重点：`ModelSelector` 合并 rail 依赖数组、
  `UnifiedModelPanel` 的 `filteredByMeka` 类型、`ipc-errors` 不再需要的类型导出）；④ 确认框层级仍用字面量 10090（改用
  `modal-blocking` token 需同步改 DESIGN §6 与层级契约测试）；⑤ 被 WL-32 剔除且被收藏/最近使用的模型不会出现在上游「已隐藏」区，
  若产品需要「收藏仍可解析」需单独裁决；⑥ 自定义供应商改名并入「外观」弹窗（上游结构变化，Meka 托管来源仍不可改名）。

### 2.7 身份 / 构建 / 更新 / 脚本 / 生成物（g-identity，26 路径，全 `UU`）

- **结论**：26/26 文件 0 冲突标记；决策：整份取上游 3（2 个第三方披露生成物 + `pnpm-lock.yaml`）、
  整份/等价取我方 3（`AboutSection.tsx`、`renderer/lib/deepLink.ts` 主体、`restart-desktop-remote.test.mjs` 部分）、
  其余 union/rewrite。未跑 install / 全量门禁 / dev。
- **身份字面值零改动**：`CindyMeka` / `com.xd.cindy.meka` / `cindy-meka` / `x-cindy-version` / `cindy-meka-updater`
  逐文件比 `:2:` 与结果 **新增 0 / 删除 0**（唯一变化是 `main/deepLink.ts` 文档注释新增一条上游新路由
  `cindy-meka://public-group/<address>`，非身份值）。
- **根 `package.json`**：脚本 109 → **115** —— Meka 独有 16 条全留（丢失 0），上游新增 6 条全收
  （`rules:index|for|changed`、`eval:voice-harness`、`test:e2e:side-chat-orca`、`test:personal-database`）；
  两侧都改的 3 条按语义裁决；`test:runner` 并集 **57** 项（ours 53 + 上游新 5 − 随 WL-26 删除的
  `log-upload-build-env.test.mjs`），57 项全部存在、无重复。
- **身份/登录/更新（WL-5.4、WL-5.6、WL-6.x）**：`authManager.ts` 只保留一份 Meka `PRODUCT_EDITION_KEY`，
  删除被上游搬到 `authRefreshCommit` 的本地副本（消除重复声明）；`discoverOrganizationRealm` 同时带 Meka
  `selectedRealm` 与上游 `allowPartialSuccess`。`LoginPage.tsx` 收上游「初始化」标题，**不加回** `regionPill`
  （Meka 运行期选区替代 build-region 徽标）。`AboutSection.tsx` 保持我方：不渲染崩溃自动上传开关、不 import
  `useLogUploadSettings` / `UploadLogsRow`（WL-26）。`package-desktop.mjs` 收上游 WeAuthn/Team ID 门控，
  Meka 签名模式（`MAC_SIGNING_MODE`）、RustFS 发布流保留。
- **深链跨组收口**：`main/deepLink.ts` 回到上游单源结构（删除本地 `buildSessionDeepLink`，改为从
  `./sessionDeepLink` import 并 re-export）；`renderer/lib/deepLink.ts` 的 `buildSessionDeepLink` 改调同一
  `buildTaskDeepLink`（helper 已按 Meka interop 口径修正，见 §2.11-③）；`buildSessionMessageDeepLink` 因带
  message 参数且 Meka 要求 device 时仍为 `cindy://`，保留本地 interop 实现；mobile 无 device 链接仍手写 `cindy://`。
- **生成物（不手解）**：`apps/desktop/resources/THIRD-PARTY-{NOTICES,RESTRICTED}.txt`、`pnpm-lock.yaml` 整份取上游，
  `git hash-object` 与 `:3:` 逐字节相同（`4cdf62c2c888` / `41068349bc72` / `6c8d05fe0726`）。
- **脚本**：`dev-migration-policy.mjs` 保留 Meka `resolveMigrationBaseRef` 优先 `meka/main`；
  `restart-desktop-remote.mjs` 保留 Meka 600s 启动等待 + 30s/30min 夹取 + `resolveStartupReadyTimeoutMs`，
  收上游 `coldBuildTimeoutMs`；`test-hygiene-baseline.json` 并集 344 条（Meka 两条保留 + 上游 ratchet 收敛 27 行）。
- **保留的 Meka 不变量**：WL-6.1/6.2/6.3/6.4/6.5（身份单点、深链注册/解析、产物名与更新器身份、签名模式、更新渠道）、
  WL-5.4/5.6（运行期 edition）、WL-26（不上报）、Meka 私有渠道/技能 IPC（`registerMekaSkillIpc` /
  `registerMekaSettingsIpc` / `registerCindyFileIpc`）、`generate-third-party-notices.mjs` 的 Meka 二进制/字体登记。
- **定向验证（报告 §4，真实执行）**：`third-party-notices.test.mjs` **15/15**；`restart-desktop-remote.test.mjs`
  **110（105 pass / 5 skip）**；8 个 `.mjs` `node --check` + 11 个 `.ts` strip-types 语法检查 OK；3 个 JSON 解析 OK；
  26 文件冲突标记 0；3 个生成物 hash 与 `:3:` 相同。跨组收口追加：`brandIdentity.test.ts` **24/24**（含 2 条新增
  `buildTaskDeepLink` 断言）、desktop 4 文件 **156 passed / 2 skipped**。`agent-input-coordinator.test.ts` 因
  `shared/ipc-errors.ts`（g-uichat）未收口而**未能执行**。
- **风险 / 需 lead 收口（报告 §5–§6）**：
  1. `pnpm-lock.yaml` 取上游整份，但本组 union 新增依赖边（`@cindy/maker-shared`、保留 `@modelcontextprotocol/sdk`/`zod`）
     需 lead 执行 `pnpm install --no-frozen-lockfile` 重生成；`--frozen-lockfile` 会失败。
  2. `updateScriptMacOS.test.ts` 行为层在 Windows 上 `describe.runIf(isDarwin)` 跳过，只做语法/结构审查；
     需 macOS CI/真机跑一次（Meka 身份闸 lipo/codesign/plist 与 rollback 路径）。
  3. `check:test-hygiene -- --base origin/meka/main` 未实跑；`pnpm licenses:generate` 未重建（cargo 口径见 §5.2-⑦，
     lead 收口时确认）；WL-26 实机打包验收未做。
  4. `scripts/__tests__/dev-migration-policy.test.mjs` 保留 1 条 Meka 专属用例（`meka/main` canonical baseline），
     上游 ref/history 矩阵已迁到 integration tier（新文件不在本组清单）；若 lead 要求该 Meka 用例也进 integration
     tier 需单独立项。

### 2.8 WL-26 日志上报退役（g-wl26，8 路径：3 `UU` + 5 `DU`）

- **结论**：8/8 文件 0 冲突标记；**5 个 `DU` 维持删除**、3 个 `UU` 写入我方去上报版；决策 delete 5 / ours 2 / rewrite 1。
  未跑全量门禁 / install / dev；只跑单文件级校验。
- **删除（维持）**：`main/log-upload/{index,logUploadSettingsStore,uploadRunner}.ts`、`main/performance-trace/restore.ts`、
  `renderer/hooks/useLogUploadSettings.ts` —— 工作区不存在、索引无 stage 2（`DU`），未为合并通过而复活上报面。
- **保留（去上报版）**：`LogSupportActions.tsx` 只导出 `OpenLogsRow`（删 `UploadLogsRow`/`UploadLogsActionRow`/内联隐私同意流与
  `useManualLogUpload`）；`shared/logUpload.ts` 只留 divergence 注释 + `LogUploadReason`（不引入上游 `LogUploadSettingsPayload`/
  `UPLOAD_CODE_*`/`formatUploadCode`/`isFormattedUploadCode`）；`StartupLogSupport.test.tsx` 按无上报面重写 —— 删掉上游本轮
  新增 13 个上传前提用例与 5 个上传 mock，保留并加强本地 14 例（启动入口 8 + 启动门快照 6），并保留上游删掉的本地失败/对话框/
  brand-stage 用例（只增不弱化）。
- **保留面（删了就是诊断能力回归）**：`main/log-upload/` 现存 9 个采集/脱敏模块（`redact`/`collect`/`collectRuntime`/
  `mainLogReader`/`agentLogReader`/`sourceAllowlist`/`limits`/`types` + 窄 `crashTriggers`）；`performance-trace/` 只剩 8 个
  本地模块；`main/logSupport.ts` 的 `openLogsDirectory()`；消费方 `github-issue/index.ts`、`github-issue/issueDiagnostics.ts`、
  `performance-trace/report.ts` 均在位；`crashTriggers` 只留 `isFatalCrashReason()`（补传三函数 0 命中）。
- **跨组 P0（lead 授权，报告 §8，已在本轮修掉）**：上游本轮新增 `main/host-settings/**` 直接 import 已删的
  `logUploadSettingsStore`（否则合并态 typecheck 必红）+ 上游新增 `log-upload/__tests__/manualUploadIpc.test.ts` 测已退役上报 IPC。
  处置：**15 改 + 1 删** —— `readers/core.ts` 删 logUpload store，但 **frozen v2 wire 叶子 `logUpload.crashAutoUploadEnabled`
  保留为 `{ status:'unsupported' }`**（`SETTINGS_SNAPSHOT_V2_FIELD_IDS` 是与 CIS 冻结的接口，删除会让 snapshot projection 抛
  `MISSING_SETTINGS_FIELD_READER`；沿用 `visionBridge`/`contacts`/`iosSimulator` 退役先例）；`coreRuntime`/`additional.ts`
  的 `diagnostics` 域改 retired（恒 unavailable、拒写，保留 wire 域表）；`appSettingsSections` 删该段；`settingsEditableCatalog`
  加 `RETIRED_ADDITIONAL_SETTINGS_DOMAINS('diagnostics')`；`cloudSettings.about` 去 `diagnostics`；`NativeCloudSections`/
  `cloud-settings/search.ts`/`trialClient.ts`/`panel.test.tsx` 删上报 UI/默认值/用例；`manualUploadIpc.test.ts` 删除；
  `bootstrap-electron.ts` verify-only（0 改动，不接上报 service）。
- **保留的 Meka 不变量（WL-26 逐条）**：无上报通道/设置存储/上传编号生成器/崩溃补传；反回归符号
  （`uploadPerformanceTraceReport`/`generateUploadCode`/`submitPerformanceReport`/`traceRedactionWorker`/`restore-performance-report`/
  `diagnosticUpload`/`formatUploadCode`/`isFormattedUploadCode`/`LogUploadTarget`）在**本组文件与已解析文件代码路径 0 非注释命中**；
  无上传 UI/IPC；启动对话框断言只有「打开日志目录 + 关闭」且 `electronAPI.uploadLogsNow === undefined`。
- **定向验证（报告 §6/§8.5）**：`StartupLogSupport.test.tsx` **14/14**；`git diff --no-index` 证明 3 个落盘文件与 `:2:` 逐字节等价；
  P0 补丁后 `node --experimental-strip-types --check` **13/13 OK**、esbuild tsx **3/3 OK**；vitest：host-settings+log-support
  **3 文件 222 例**、追加 host-settings 5 文件 50 例、cloud-settings 2 文件 69 例、cloud-settings 5 文件 73 例；
  `src/main/host-settings/__tests__` + `src/main/cloud-settings-client/__tests__` 整目录 **826 passed / 1 failed（EPERM symlink，环境）**；
  定向 tsc 分片（临时 tsconfig）：改动文件 **0 error**（42/15 条 error 均在别组未收口文件）。
- **风险 / 待收口（报告 §7/§8.6）**：① 整仓 typecheck 仍非绿（其他组未收口），本组不能宣称全绿；② `interactionCollectionsReaders`
  1 例 EPERM 属 Windows 无 symlink 权限（CI/Linux 预期通过）；③ `AboutSection.settings-search.ts` 的上传搜索项仍「定义 + filter
  排除」（运行时 0 命中，Meka 既有 divergence 形态）；④ `AboutSection.legalLinks.test.tsx` 仍 mock 已删模块（两侧 blob 相同、非本轮
  引入）；⑤ 云设置 wire 保留 `diagnostics` retired 域，服务端若推送按 unavailable 返回；⑥ 上游删除的 3 条本地守门用例 Meka 有意不跟随
  （保留）。

### 2.9 i18n（g-i18n，13 冲突路径 + lead 授权追加的工作区文件）

- **做法（可复现）**：`git show :N:<path>` 以原始字节导出三方 JSON → node 三方合并（`_analysis/wp9/_tmp/merge-i18n.mjs`）：
  上游键序/结构为宿主；`ours===base` 且上游改 → 取上游文案；`ours!==base` 且 `theirs===base` → 保留 Meka 文案；
  双改（真冲突 **0**）；上游删除 + Meka 保留 → 按 ours 相对位置锚点回插；上游删除 + Meka 已删 → 保持删除。
  逐语校验 JSON 合法、无重复 key、13 语 key 集合一致、Meka 叶子零丢失、WL-26 零残留、占位符 parity。
- **12 语落地**：merged leaves **251925**（20696–21217/语）；上游新增 2810–2882/语全收；Meka 自有 794–798/语回插；
  上游删除 146/语被 Meka **保留**（依据：Meka HEAD 代码仍引用）；WL-26 23/语 **保持删除**（12 语 276 leaf 零残留）；
  **Meka key 零丢失**（逐语 `ours ⊆ merged`，`mekaLost=0`）。另修 **90 处** glossary 新增违规（42 本语言引号 /
  34 `id` 术语大小写 / 10 ja-ko Buddy 禁用译法 / 4 zh Session 禁用译法），全部落在 Meka 自有/保留文案，
  未改 baseline、未改术语裁决。
- **第 13 语 `id`（lead 裁决，见 §2.11-②）**：以上游 `id` 为宿主 → merged **20696** leaf；**Meka 专有 key 英文兜底
  940 条**；`Cindy`→`{{appName}}` 修正 8 条；按 `Intl.PluralRules('id')=['other']` 只保留 `_other` 复数（跳过
  267 个 en 复数变体）；丢弃 24 条上游 key（23 WL-26 + `settings.ghosts.detail.useAction`）。
- **术语表与基线**：`i18n/glossary.json` 按 `id` 升序重排 + **回插 Meka 独有术语 `vision-bridge`** → **246 条**升序
  （§2.11-④）；`i18n/GLOSSARY.md` 由最终 glossary 重生成（246 条）；`glossary-baseline.json` 保持合并结果
  （`entries: []`）——HEAD 41 条冻结项全为 `en`，本轮取上游新文案后违规已消除，与最终违规集**交集 0 ⇒ 恢复 0 条**
  （违反「只减不增」的恢复会报 baseline 失效）。
- **生成物/测试**：`crossLocaleStrings.generated.json` 重生成（13 语 × 27 key）；`i18nPlaceholderParity.test.ts`
  `CATALOGS.size` 12→13（lead 授权，断言语义不变）。
- **保留的 Meka 不变量**：WL-3.7（`meka.*` 202 key 在 12 语 + `id` 齐备、`{{appName}}` 品牌占位、`meka.*` 不并入
  `sidebar.*`/`settings.ghosts.*`、`logic.errors.hostShellCommandBlocked` 保持任务通用文案）；WL-13（13 语 key 一致、
  GLOSSARY 与 glossary.json 同步、Meka 已裁决术语 Provider 保留）；WL-26。
- **定向验证（报告 §5，真实执行）**：`node scripts/check-i18n.mjs` **exit 0**（13 语 **20932** key 一致，警告为预期）；
  `node scripts/check-i18n-glossary.mjs` **exit 0**（63 裁决 / 183 待讨论 / 无新增违规）；`i18n-cross-locale.mjs`
  **exit 0**（13 语 × 27 key）；13/13 JSON 合法、19 个触碰文件冲突标记 0、缺失 0、WL-26 残留 0。
  **未运行**：vitest/tsc/dev/UI smoke（任务约束）；`i18nBrandPlaceholder` 与 `i18nPlaceholderParity` 为静态验证。
- **风险（报告 §6）**：R4 —— 146 个上游已删 key 被 Meka 保留，后续清理需先做「引用 → key」抽查；
  R7 —— 根 `package.json` 当时 UU（g-identity），`pnpm` 不可用，glossary 检查改用等价 `node` 命令，收口后应改用 pnpm 复跑；
  R5/R6 —— 两个 i18n 测试未执行，收口后随 B 组门禁实跑。

### 2.10 治理 / 规则文档（g-docs，24 路径，全 `UU`）

- **结论**：24/24 文件 0 冲突标记；决策：**theirs 整份 12**（11 个生成物 + `docs/design-rules/README.md`）、
  **ours 2**（`protocol-compatibility.md`、`sidebar-redesign-plan.md`）、两侧拼接/改写 8、
  上游宿主 + Meka 段落 1（`DESIGN.md`）、结构重写 1（`AGENTS.md`）。11 份生成物（`docs/legal/notices/**` 10 份 +
`design-inventory.md`）与上游 `:3:` **逐字节相同**。
- **关键落地**：
  - `AGENTS.md`：取上游本轮精简结构（「找到要读的规则」按路径提示 + 条目/字节预算），新增极简「Meka 私有产品线」段；
    把文档同步、审查与问题范围、`meka/main` 直推与 `client-ci` 唯一门禁移入 `development-workflow.md` §7；
    实测 10 486 B ≤ 10 500、24 条 ≤ 25（余量仅 14 B）。
  - `development-workflow.md`：保留 Meka 严格「提交前测试门禁」（related 基准 `origin/meka/main`、外层超时、
    有界并行、如实记录），收下上游新增子项；新增 **§7「Meka 私有产品线的交付约定」**。
  - `pi-harness.md`：按 lead 裁决采用上游 2048 语义并**如实登记权衡**（披露门不变量全部保留，见 §2.11-①）。
  - `protocol-compatibility.md`：保留 Meka「前页规则 + 每能力一条记录」拆分（前页 13 118 B < 16 KiB），
    不把上游逐项明细堆回必读页；上游 `control/delete_session` 文案更新**已在 stage 1.5 搬入**
    `protocol-compatibility/plugin-control-delete-session.md`（§5.2-③ 已结）。
  - `log-upload-and-redaction.md`：收上游头部声明（含「适用路径」），保留 WL-26 口径；stage 1.5 已删除
    `useLogUploadSettings.ts` 等已不存在路径声明，并把最终删除清单补进「已删除的上报侧真值」（§5.2-⑥ 已结）。
  - `orca-team-architecture.md`：工具口径由两侧各 22 统一为**最终 23**（上游 `set_worker_runtime` + Meka
    `wait_for_worker`），编号重排并保留 Meka 远程项目裁决；代码侧注释/测试计数已由 g-makeripc 同步（§5.2-④ 已结）。
  - `DESIGN.md`：收上游 §15.7 瘦身；stage 1.5 已把 Meka 应用图标段迁入
    `exceptions/brand-surfaces.md`（§5.2-⑤ 已结）。
- **保留的 Meka 不变量**：WL-26、`meka/main` 直推 + `client-ci` push 唯一门禁 + 测试门禁不放宽、文档同步（硬性）与
  审查问题范围、Meka 私有产品线身份、WL-27/WL-27.1 `oidc-token` scope 口径、插件存量兼容/作者契约、Pi 不变量
  （按裁决更新）、Orca 23 工具口径、Meka 提交卡设计专题索引。
- **定向验证（报告 §5，真实执行）**：24 文件冲突标记 0；11/11 生成物 hash 与 `:3:` 相同；13 份 Markdown +
  `AGENTS.md` 共 **580 条本地链接 0 断链**；AGENTS 预算与 protocol 前页预算达标；重复段落扫描无合并重复段；
  Meka 关键词计数 13 份中 9 份完全一致（4 份变化均有解释：AGENTS 预算收编、design README 条目迁入、
  development-workflow 新增 §7、pi-harness 按裁决补写）。
- **风险 / 需 lead 收口（报告 §6 A–J + stage 1.5 收口）**：见 §5.2 —— A/B 规则索引与 11 条「适用路径」缺失
  **已在 stage 1.5 修复**（`pnpm rules:index` 重生成、`node scripts/rule-index.mjs check` exit 0）；C/D/E/F/H 也已结；
  仍待收口的是 notices/lockfile 复算（G）、`AGENTS.md` 预算余量（I）与内部编号引用（J）。

### 2.11 跨组裁决与追加授权（必须知悉）

| # | 裁决 / 授权 | 落点与证据 | 状态 |
| --- | --- | --- | --- |
| ① | **Pi 披露回执改为上游新语义**（lead 裁决选项①）：序列化 ≤2048 UTF-16 单元的小定义**内联完整定义**并提示「retry directly」；大工具改为按 `server/tool` 定向 `cindy_mcp_list_tools` 查阅后原样重发，用于限制未经请求的工具结果体积。**披露门判定、记账（`markSchemaDisclosed`）、指纹重新武装与拒绝时机全部不变**；Meka 2026-10-30 的 16k `schemaHint` 内联文案不再保留。**已登记权衡**：大工具首发可能多一轮往返 | 代码 `packages/maker-core/src/agents/pi/cindy-bridge-source.ts`；测试 `pi/__tests__/cindyBridgeSource.test.ts`、`pi/__tests__/pi-mcp-client.test.ts`（保留 Meka WL-16 网关分类用例，仅改旧文案断言）；文档 `docs/dev-rules/pi-harness.md`（g-docs） | 已完成落地；**需维护者确认权衡**（§5.1-2） |
| ② | **新增第 13 语 `id`**（lead 授权）：以上游 `id` 为宿主，Meka 专有 key 用**英文兜底 940 条**；`i18nPlaceholderParity.test.ts` 12→13 | `locales/id/common.json`、`crossLocaleStrings.generated.json`、`i18n/glossary.json`、parity test | 已完成（g-i18n §3.3）；940 条属预期未翻译，登记为本地化后续项（§5.1-3） |
| ③ | **`buildTaskDeepLink` 的 Meka interop 修正**（lead 2026-12-02 授权）：上游新增的 `buildTaskDeepLink()` 无条件用 `BRAND_IDENTITY.primaryScheme`，会让带 `?device=` 的跨设备链接变成 `cindy-meka://…?device=`，违反 WL-6.2 / 第八轮 §3.3 已登记口径。修正为 `deviceId ? CINDY_INTEROP_PRIMARY_SCHEME : BRAND_IDENTITY.primaryScheme`；编码规则与 `?device=` 形态不变；3 个消费点统一到该 helper，新增 2 条断言（未弱化既有 22 条） | `packages/maker-shared/src/brandIdentity.ts` + `src/__tests__/brandIdentity.test.ts`（**清单外授权**）、`main/deepLink.ts`、`renderer/lib/deepLink.ts` | 已完成：`brandIdentity.test.ts` 24/24；desktop 4 文件 156 passed / 2 skipped（g-identity §6） |
| ④ | **glossary `vision-bridge` 回插 + baseline 恢复 0 条**（lead 授权）：`glossary.json` 按 `id` 重排并回插 Meka 独有术语 `vision-bridge`（246 条、升序）；`glossary-baseline.json` 的 HEAD 冻结项与最终违规集交集为 0，**不恢复任何条目**（恢复即报 baseline 失效，违反「只减不增」） | `i18n/glossary.json`、`i18n/GLOSSARY.md`、`i18n/glossary-baseline.json` | 已完成（`check:i18n-glossary` exit 0） |
| ⑤ | **清单外追加授权的文件改动**：合计 5 个编辑 + 1 个已等上游 —— g-core 的 `pi/__tests__/{cindyBridgeSource,pi-mcp-client}.test.ts`（`mcpDisclosureFingerprint.test.ts` 工作树已与 `:3:` 逐字节相同，无需动作）；g-identity 的 `brandIdentity.ts` + `brandIdentity.test.ts`；g-i18n 的 `i18nPlaceholderParity.test.ts` | 各工作包报告已登记 | lead 收口时需与清单内文件一并 stage（完整清单见 §2.12） |
| ⑥ | **WL-26 host-settings P0 裁剪**（lead 追加授权，g-wl26 §8）：上游新增 `main/host-settings/**` 直接 import 已删模块 ⇒ 合并态 typecheck 必红；处置 **15 改 + 1 删**。关键决策：frozen v2 wire 叶子 `logUpload.crashAutoUploadEnabled` **保留为 `{ status:'unsupported' }`**（`SETTINGS_SNAPSHOT_V2_FIELD_IDS` 与 CIS 冻结，删除会抛 `MISSING_SETTINGS_FIELD_READER`；沿用 `visionBridge`/`contacts`/`iosSimulator` 退役先例），`diagnostics` 域 retire 但保留 wire schema | `main/host-settings/**`、`shared/{settingsEditableCatalog,cloudSettings}.ts`、`renderer/features/cloud-settings/**`、删除 `log-upload/__tests__/manualUploadIpc.test.ts`；`bootstrap-electron.ts` verify-only | 已完成（g-wl26 §8.5：反回归 0 残留、定向 tsc 分片改动文件 0 error、826+ 例通过） |
| ⑦ | **本轮形态改为「merge1 + 再合并」**（lead 2026-12-02 裁决）：merge1 = `c349c22493` + `c429873117`（238 冲突在此解决）；随后再合并 `a53521456b` 端点（同步期间上游前进 2 提交，§1.1），基线表在其后更新 | §1 / §6 | **已完成**（merge2 `ae7b50c25c` 已提交） |
| ⑧ | **mobile 接收 `cindy://` 互操作深链（WL-6.2 口径补强，2026-12-02）**：本轮裁决③把 `buildTaskDeepLink` 统一为「带 `deviceId` → `cindy://`」，但 mobile `redirectSystemPath` 仍只识别 `cindy-meka://`，导致 Meka 生成的分享链接在手机上**打不开**（verify-tests MO2，P0/P1）。补强：mobile `app/+native-intent.ts` 接受 `cindy://` 互操作 scheme；`session/sessionLinks.ts` 严格编码（guest link 不再丢 `device`/`focusClientId`）。这是对裁决③的**跨端补全**，不是新分歧；WL-6.2 的「注册/解析互操作 scheme」范围随之覆盖 mobile | `apps/mobile/app/+native-intent.ts`、`apps/mobile/src/session/sessionLinks.ts`；证据 `2d0b432f67`（提交体）与 verify-tests §3.2 MO2 | 已完成（`2d0b432f67`；定向用例复跑绿） |

### 2.12 清单外授权 / 必要改动清单（lead 收口时需一并 stage）

> 均非原 10 组冲突清单内文件；每项都有工作包报告或 lead 书面授权作依据。文档类 stage 1.5 修复见 §5.2 状态列，不在此表重复。

| 组 | 文件 | 原因 | 依据 |
| --- | --- | --- | --- |
| g-core | `packages/maker-core/src/agents/pi/__tests__/{cindyBridgeSource,pi-mcp-client}.test.ts` | 披露语义改上游后更新断言；保留 Meka WL-16 网关分类用例与 fixture | g-core §1.1（lead 追加授权） |
| g-identity | `packages/maker-shared/src/brandIdentity.ts`、`src/__tests__/brandIdentity.test.ts` | `buildTaskDeepLink` 的 Meka interop 修正（§2.11-③） | g-identity §6（lead 2026-12-02 授权） |
| g-i18n | `apps/desktop/src/renderer/__tests__/i18nPlaceholderParity.test.ts` | 13 语（`CATALOGS.size` 12→13） | g-i18n §2（lead 授权） |
| g-db | `apps/desktop/src/main/localDb/ipc/botSessionCore.ts` | 群 lane 改由创建缝解析绑定后，worker payload 补 `mekaProjectId/mekaRoleId` 成对转发（否则 WL-3.9 静默降级） | g-db §2.4（必要重挂） |
| g-db | `localDb/__tests__/{piUsageTx,schedulePrimaryHostMigration,subagentRuns}.test.ts`、`localDb/client/__tests__/tx.test.ts`、`product-token-usage/__tests__/reporting.test.ts`、`apps/host/src/loaders/raw-hook.test.mjs` | 指向被顺移 migration 的活跃引用（0167→0170 等） | g-db §2.3 |
| g-db | `apps/desktop/drizzle/**`（21 SQL + 15 script + 21 snapshot + journal + 上游原号文件删除/重命名） | 谱系顺移重建（生成物按规则不手解） | g-db §2 / §5.4 |
| g-wl26 | `main/host-settings/**`（15 文件改）、`log-upload/__tests__/manualUploadIpc.test.ts`（删） | WL-26 零上报面 + 合并态可编译（§2.11-⑥） | g-wl26 §8（lead 授权） |
| g-wl26 | `shared/{settingsEditableCatalog,cloudSettings}.ts`、`renderer/features/cloud-settings/**` | 同上（`diagnostics` 域 retire、云设置 UI/搜索/试用默认值去上报） | g-wl26 §8（lead 授权） |
| 修复批（`2d0b432f67`） | `scripts/meka-session-smoke.mjs`、`scripts/meka-ui-smoke.mjs`、新增 `scripts/shared/meka-smoke-{support,dialogs}.mjs` | **验收脚本属本轮交付（scripts 层）**：按冻结语义修复 DB 解析链（`--db`/main log/mtime）、恢复弹窗确定性处置、WL-11.3 成对绑定硬断言、按 `role=assistant` 查回复（去 `agent_kind=pi` 假红）、版本行去 `meka/main@` 写死 | `2d0b432f67` 提交体；verify-tests §4.3 |
| 修复批（`2d0b432f67`） | 生产/内容修复 4+1 处（`maker-host/index.ts`、`maker-ipc/agent-input-coordinator.ts`、`GhostPluginPage.tsx`+`pluginMarketSurface`、mobile `+native-intent.ts`/`sessionLinks.ts`、`forgeGuide.ts`）与测试/夹具适配（跨 cindy-brain / maker-host / maker-ipc / plugin-usage / renderer / mobile / i18n） | 测试轨首轮 74 条本轮新增红的修复（生产优先、断言未放宽）；明细见 §3.3.1 | `2d0b432f67`；verify-tests §4.2 |

## 3. 验证

> **口径**：**已实跑** = 确有一次真实执行并给出结果；**进行中** = 已开始但报告未出，本文件不写结论；
> **未验证** = 未跑或受限环境，逐条登记在 §4，不得读成通过。
> 阶段 B/C 由 verify 工作包执行，证据落 `_analysis/verify-stage-b-static.md`、`verify-stage-b-checks.md`、
> `verify-stage-b-tests.md`、`verify-stage-c.md`（陆续产出）；本文件在 lead 触发后按最终报告回填。

### 3.1 阶段 A —— 结构审计（**已实跑**）

实跑口径：「结果」与 allow 明细落 `_analysis/audit-merge1-commit.log`、`_analysis/audit-merge2-commit.log`、
`_analysis/audit-allow.md`。

| 项 | 命令 | 结果 | 判定 |
| --- | --- | --- | --- |
| A1 merge1 结构审计（含 8 条 allow） | `node scripts/audit-merge-resolution.mjs -- --merge-commit 5dc2c1491c` + 8 × `--allow` | `paths=25647`、`hand-merged=552`、`took-ours=6`、`took-theirs=16`、`additive-ours=949`、`additive-theirs=9192`、`dropped-by-result=216`、`added-by-result=40`；**`blockers=0` / `dropped=0` / `review=54` / `generated=33`** | **PASS（有待确认项）** |
| A2 merge2 结构审计（当时的合并提交，非代码冻结 HEAD） | 同上 `-- --merge-commit ae7b50c25c` | `paths=25588`、`hand-merged=2`；**`blockers=0` / `dropped=0` / `review=0` / `generated=0`** | **PASS** |
| A3 DROPPED 逐条确认 | 8 条 `--allow`，逐条见 §3.1.1 | 5 条 WL-26 有意不接 + `AGENTS.md` 搬迁 + `bots.ts` / `projectManagement.ts` 上游重构语义重挂 | 通过（8/8 有书面理由+证据） |
| A4 REVIEW 逐条确认 | merge1 54 条 | 21 条为 drizzle 顺移（g-db 用 blob 相等 + 三重对照证明同一份内容，`db:validate` 6/6）；其余为「结果整体等于某一侧/疑似搬迁」提示，明细见 `_analysis/audit-merge1-commit.log`；无 BLOCKER | 待确认（不阻断交付；逐条确认结论以本表+各组报告为准） |
| A5 GENERATED 处置 | 33 条生成物 | **未手解**：drizzle 22（g-db 按迁移谱系规则重建，`db:validate` 6/6 PASS）、notices 10（取上游整份，`third-party-notices.test.mjs` 15/15）、`pnpm-lock.yaml` 1（`pnpm install --no-frozen-lockfile` 重生成，frozen 校验见阶段 B） | 通过 |

#### 3.1.1 8 条 `--allow` 逐条（来源 `_analysis/audit-allow.md`）

| 路径 | 侧 | 理由 | 证据 |
| --- | --- | --- | --- |
| `main/log-upload/__tests__/manualUploadIpc.test.ts` | upstream | 测的是已按 WL-26 退役的上报 IPC（`initLogUploadService` / `log-upload:accept-manual-consent`），测试随设施删除 | 5 个 `DU` 维持删除；g-wl26 §4 反回归 grep（上报符号非注释 2 条均为反断言、构建期注入 0） |
| `preload/preload.ts` | upstream | 上游新增 manual upload consent 5 个 API；对应 IPC 不存在，按 WL-26 不接 | 该文件 `log-upload:` channel 计数 0（g-plugins） |
| `renderer/components/log-support/LogSupportActions.tsx` | upstream | 上游上传行/法律同意流程整体不接，保留本地「打开日志目录」 | 只导出 `OpenLogsRow`；无 `UploadLogsRow`/`useManualLogUpload` |
| `renderer/components/log-support/__tests__/StartupLogSupport.test.tsx` | upstream | 上游 13 个上传前提用例不接，重写为 14 例本地能力断言（含「对话框只有打开日志目录+关闭」与 `uploadLogsNow===undefined`） | 单文件实跑 **14/14 passed**（g-wl26 §6） |
| `renderer/components/settings/AboutSection.tsx` | upstream | 上游 `CrashAutoUploadToggleView`（崩溃自动上传开关）按 WL-26 不接 | AboutSection 无上报 UI/import（g-identity）；反回归 grep 干净 |
| `AGENTS.md` | ours | 上游把根文件改成「预算 + 按路径索引」结构；Meka 硬规则**原文**迁入 `development-workflow.md` §7，背景精简进「Meka 私有产品线」段，索引/README/白名单链接均在 | g-docs §7 内容去向映射表；`check:dev-docs` **15/15 pass** |
| `main/localDb/ipc/bots.ts` | ours | 上游把 bot canonical 会话逻辑抽到 `botCanonicalSessionCore.ts`/`botSessionCore.ts`，群 lane 改由 `openSession` 创建缝；Meka 成对绑定经 `resolveSessionIdentityForCreate` + `botSessionPayload` 成对转发保留 | `sessionOpening.ts` 创建缝；`botCanonicalSession.test.ts` **362/362**（g-db） |
| `main/mcp-integrations/projectManagement.ts` | ours | 上游把实现搬到 `projectManagementCore.ts` 并由本文件 re-export；core 原样返回持久化 `workspace_kind`（含 `'meka'`），`resolveSessionProject` fail-closed 分支保留 | 符号级核对（g-core/audit-allow）；re-export 覆盖全部导入方 |

> REVIEW 54 与 GENERATED 33 的逐条明细在 `_analysis/audit-merge1-commit.log`；本报告按「有书面确认的合理形态」登记，
> 不视为静默丢失（`dropped=0`）。

### 3.2 阶段 B —— 自动化验收（**静态/轻量/guard/runner/db 已定稿；unit tier residual 仅环境项**）

> 证据：`_analysis/verify-stage-b-static.md`（静态，终轮 SHA `f84fda6b68`）与
> `_analysis/verify-stage-b-checks.md` §0（轻量门禁终轮复跑，SHA `f84fda6b68`）；
> 单元 / runner / db 等 test tier 待 `verify-stage-b-tests.md`。未标注 SHA 的项按报告首轮 `ae7b50c25c` 起算。

| # | 命令 | 结果（SHA） | 判定 |
| --- | --- | --- | --- |
| B0 | `node scripts/check-typecheck-shards.mjs` | exit 0；4 分片覆盖原 `tsconfig.json` 的 **12222** 文件（main 6177 + main-tests 785 + main-tests-b 552 + renderer 5286） | PASS |
| B3a–d | `node scripts/typecheck-shard.mjs { tsconfig.main, tsconfig.main-tests, tsconfig.main-tests-b, tsconfig.renderer }.json` | **4/4 exit 0、0 error**：main 10737 文件 148s / main-tests 9128 / main-tests-b 8752（CI 第 4 片，单跑 106s）/ renderer 13394 文件 216s；全程 `grep "error TS"` = 0 行 | PASS |
| B3 | `pnpm --filter desktop run typecheck`（整体口径） | **四片全绿**：首轮 `ae7b50c25c` 有 **72 条**（去重后，99 行原始）错误 / 26 文件 → 修复提交 `f84fda6b68` 后 **0 error** | **PASS**（静态，SHA `f84fda6b68`） |
| B★build | `pnpm --filter {@cindy/maker-shared,@cindy/maker-core,cindy-tools} run build` | 3/3 exit 0（`tsc --noEmit`：6s / 28s / 3s） | PASS（`f84fda6b68`） |
| B4 | `pnpm --filter desktop run db:validate` | **6/6 步 PASS**：174 sql（seq `0000..0173`）、journal/snapshot 对齐且 `id`/`prevId` 链连续、`drizzle-kit check` 无 drift、174 snapshot、**68 companion 全 CommonJS**、固定基线 80 SQL + 23 script / canonical 153 SQL + 53 script、`violations=0` | PASS（`f84fda6b68`） |
| B★lock | `pnpm install --frozen-lockfile --lockfile-only` | exit 0（44 projects；`Lockfile passes supply-chain policies`） | PASS（`f84fda6b68`） |
| B7 | `node scripts/check-i18n.mjs` | exit 0；`共 20932 个 key 全部一致（警告 10103 处）` | PASS（`f84fda6b68`） |
| B8 | `node scripts/check-i18n-glossary.mjs` | exit 0；`63 条已裁决 / 183 条待讨论 … 无新增违规` | PASS（`f84fda6b68`） |
| B9 | `pnpm check:brand-terminology` | exit 0 | PASS（`f84fda6b68`） |
| B10 | `pnpm check:endpoints` | exit 0 | PASS（`f84fda6b68`） |
| B11 | `node scripts/design-inventory.mjs --check` | exit 0；`GENERATED 区块最新（67 个 surface）` | PASS（`f84fda6b68`） |
| B12 | `node --test scripts/__tests__/dev-docs-contract.test.mjs` | exit 0；`# tests 15 / # pass 15 / # fail 0` | PASS（`f84fda6b68`） |
| B14 | `pnpm check:test-hygiene -- --base origin/meka/main` | exit 0；`[test-hygiene] PASS (343 files within baseline)`；按 lead 追加任务用脚本 `--update` **收紧 1 条 stale 条目**（只删 stale，基线只减不增） | PASS（`f84fda6b68`） |
| B★skills | `node scripts/check-built-in-skills.mjs` | exit 0；`Built-in Skill bundle verified: { version: 280, checkedCommits: 3264, comparedTrees: 1 }`（首轮 279 撞号 → 按提示新增记录修复为 280） | PASS（`f84fda6b68`） |
| B★settings | settings-search 专项检查 | PASS（`_analysis/logs/b-checks-settings-search.log`） | PASS |
| B15 | `node --test scripts/__tests__/third-party-notices.test.mjs` | **15/15 pass** | PASS |
| B16 | `node --test scripts/__tests__/restart-desktop-remote.test.mjs` | **105 pass / 5 skip** | PASS |
| B17 | `node --test scripts/__tests__/meka-whitelist-contract.test.mjs`（含在 B2） | **5/5 pass** | PASS |
| B13 | `pnpm test:guard` | **PASS（lead 定稿；最后复跑 SHA `092235cc3d`）：exit 0 / 0 failed** —— desktop **148s**、mobile **12s**、maker-core **2.8s**；首轮（`ae7b50c25c`）**21 failed 全清零**；同树 `check:test-hygiene` PASS（**343 files within baseline**）。日志：`_analysis/logs/b13-test-guard-final-092235cc.log`、`b14-test-hygiene-final-092235cc.log`。说明：`2d0b432f67` 的测试轨修复未再重跑该命令，按 lead 定稿口径引用 `092235cc3d` 结果 | **PASS** |
| B2 | `pnpm test:runner` | **终轮 PASS（HEAD `2d0b432f67`）**：`# tests 940 / # pass 920 / # fail 0 / # skipped 20`（268s）；末步 `Windows atomic rename check passed.`；日志 `_analysis/logs/b24-runner-rerun-2d0b432f67.log`；首轮 R1/R2 全转绿 | **PASS** |
| B5 | `pnpm test:db` | **终轮（HEAD `2d0b432f67`）**：**2701 tests / 1 failed（仅环境项 D1 zh-CN `botRemoteEditors`）/ 2694 passed / 6 skipped**；chunk1 `1 failed | 1829 passed (1830)`，chunk2 全量日志刷写丢失（非失败）→ 同命令单跑 **66/66 files 通过、865 passed / 6 skipped、exit 0**（`b25b`）；首轮 D2/D3/D4 共 24 条新增红全转绿 | **PASS（除已知环境项外 0 fail）** |
| B6 | `pnpm test:unit` | **终轮（HEAD `2d0b432f67`）**：exit 1；8 files / 11 tests（desktop 6/9、maker-core 1、maker-cc-manager 1；mobile 整 workspace PASS）——环境项 6 tests/5 files（symlink EPERM）+ F6–F8。**F6–F8 修复后定向复跑全绿**（F6 16 passed；F7/F8 两测试文件 106 passed；回归 6 files/104 passed；105 目标用例实跑绿）。**residual 仅环境项**；**如实登记：未见完整 unit tier 全量复跑**（修复为 3 文件定向改动，未重跑 28 分钟全量 tier，全量绿以 CI 为准） | **PASS（除环境项外；全量未复跑，见 §4）** |
| B1 | `pnpm audit:merge -- --merge-commit <sha>` | merge1 / merge2 已实跑 PASS（§3.1）；修复批次 `f84fda6b68` / `092235cc3d` **未重跑**（仅类型/guard/测试修复，未改合并内容） | 说明项（见 §3.1） |
| B18 | `pnpm licenses:generate` | **未跑**：会写 tracked 生成物；披露产物一致性由 B15 15/15 证明（登记见 §4） | 未验证（登记） |

> 执行口径：本地 `typecheck` 脚本只串行 3 片（main / main-tests / renderer）；CI 的 `Typecheck (Desktop main)`
> job 额外跑第 4 片 `main-tests-b`，本轮按 CI 口径单跑补齐（`verify-stage-b-static.md` §1）。
> **SHA 覆盖范围**：静态与轻量门禁定稿于 `f84fda6b68`；`test:guard` 在 `092235cc3d` 复跑 PASS；测试轨终轮在
> `2d0b432f67`（runner PASS、db tier 仅环境项、unit residual 仅环境项 + F6–F8 定向修复全绿）；阶段 C 终验在
> `99268cba71`；**最终 HEAD `7aba6246ee`** 又含 F6–F8 修复（2 产品 + 1 测试），全量 unit/阶段 C 未在其上重跑（§4）。

### 3.3 `test:unit` 逐条归因（**首轮归因已定稿；终轮复跑已完成，residual 仅环境项**）

> 单元层最终结果由 `_analysis/verify-stage-b-tests.md` 定稿；下表先登记**已由定向实跑确认**的归因，
> 不预判全量结论。

| 类别 | 文件 / 用例 | 结论与证据 |
| --- | --- | --- |
| 本轮合并引入（已修） | 插件域：`GhostPluginCard` 结构口径 6 例、`plugin-market/api.test` 顺序依赖 7 例、`pluginPublishingSource` / `service.test` / `ghostWorkdirGate` / `GhostPluginDetailSections` / `GhostPluginPage.navigation` 的 Meka 用例丢失 | 已按「先修生产、再恢复用例」收口：定向 `GhostPluginCard` **73/73**、`api.test` **64/64**、5 文件 **1009 passed / 1 skipped**、5 文件组合 **396 passed**（g-plugins §7/§9）；最终 unit tier 待 verify-tests |
| 修复批次引入的 guard 期望（已修） | `mobileClientPromptNote.contract`（`prepareWireMessage` 包装）、`projectsSidebarSection`（`duration-[var(--motion-fast)]`） | `092235cc3d` 同步这 2 处期望后复跑 **PASS**（`test:guard` exit 0 / 0 failed，B13） |
| 环境（Windows symlink EPERM / zh-CN locale / DSH 变量污染） | F1–F5（含 maker-core `acp-session`）= symlink EPERM **6 tests / 5 files**；db tier D1 = zh-CN `botRemoteEditors` 1 例；DSH 污染本轮未命中 | **环境已知，非本轮回归**（§4.2） |
| 并发负载抖动（单独复跑转绿） | **无**：首轮 29 个失败文件全部 `--maxWorkers=1` 稳定复现；终轮 F1–F8 同为确定性失败 | 无抖动类 |
| 仍未修（登记） | **无未修非环境红**：F6–F8 已由 `7aba6246ee` 收口（F6 16 passed；F7/F8 106 passed）；residual 仅环境项 | 已收口（§3.3.1） |

### 3.3.1 测试轨首轮结果与修复（来源 `_analysis/verify-stage-b-tests.md`）

**首轮（HEAD `092235cc3d`，代码树 = 提交内容）三条命令均 exit 1**：

| 命令 | 首轮结果 | 其中环境已知 | 其中本轮新增红 |
| --- | --- | --- | --- |
| `pnpm test:runner` | `# tests 940 / # pass 918 / # fail 2`（4m25s）；末步 `check-windows-atomic-rename.mjs` 单跑 **exit 0** | 0 | **2**：R1 `glossary-rules`（第 13 语 `id` 后 Meka 已裁决术语 `remote-workspace-admin` 缺 `id` 译法）、R2 `meka-release-identity`（`runForgeMake` 改多行对象后单行锚点失效；功能不变量实测仍在） |
| `node scripts/test-workspaces.mjs --tier db` | `2701 tests / 25 failed / 2670 passed / 6 skipped`（127s，2 chunk） | 1（zh-CN `botRemoteEditors`） | **24**：D2 `discordContext` 按上游 0083/0086… 前缀造库（Meka 为空占位）、D3 `runtimeOptimize` 未 mock Meka `seedBuiltinMekaProjects`（空库 `no such table: meka_projects`）、D4 `wechatDelayedReply` 读上游 `0082_daffy_calypso.sql` |
| `node scripts/test-workspaces.mjs --tier unit` | `114425 tests / 80 failed / 29 files`（28.5min；desktop 69 / mobile 9 / maker-core 1 / maker-cc-manager 1） | **6**（Windows symlink EPERM：DE21/22/23×2/24 + PK1） | **74**：全部在 `--maxWorkers=1` 单文件隔离下稳定复现，**无并发抖动** |

**归因分布（按 verify-tests §4.2 三档）**：
- **① 本轮回归候选（9 类，优先）**：MO2 mobile `redirectSystemPath` 不识别 `cindy://`（分享链接打不开，P0/P1）；DE1 `subscription-accounts/runtime` 28 例（poolHarness 源码切片未随 `register.ts` 新 `inFlightSessionBootstraps` 同步）；DE2 `probeRemotePiProviderEndpoint` 未先分类就查 SSH pool（WL-29/30）；DE3 `GhostManager` publishingSource 回退 `unavailable`；DE4 `agent-input-coordinator` 用户接管后 `isAutoResumePending` 未清；DE5 `pluginMarketSurface` 9 处绕过 Meka surface（WL-9）；MO1+R1 第 13 语 `id` 缺口；DE14/DE15/DE17/DE12/DE13+PK2（确定性失败，产品行为 vs 测试适配待 owner 判定）；MO3 guest link 取同账号历史能力。
- **② 环境已知（6+1）**：Windows 无符号链接权限（6 tests / 5 files）+ zh-CN locale（db tier 1 例，与上一轮登记一致）。
- **③ 测试适配/夹具缺口**：D2–D4、DE6–DE11、DE16、DE18–DE20、R2（断言未放宽，只改夹具/锚点/包装）。

**修复提交 `2d0b432f67`（39 文件，代码冻结 HEAD；断言未放宽）**：
- **生产修复 4 处**：`maker-host/index.ts` 的 `probeRemotePiProviderEndpoint` 先分类 transport 再查 SSH pool（WL-29/30）；`maker-ipc/agent-input-coordinator.ts` 并回用户接管时清除 `autoResumePending`/`autoResumeAttemptToken`（Meka 原语义）；`GhostPluginPage.tsx` + `pluginMarketSurface` 的 update-notes/install 收敛到 `marketApiRef`/`installFromActiveMarket`（WL-9）；mobile `app/+native-intent.ts` 接受 `cindy://` 互操作 scheme + `session/sessionLinks.ts` 严格编码（guest link 不再丢 device）。
- **内容修复**：`forgeGuide` 章号顺延（4.25→4.27/4.28、4.7.3→4.7.4）并同步 SKILL / manifest / `_versions`。
- **测试/夹具/锚点适配**：poolHarness 切片与 bindings、mcpr/agent-input 相关、`GhostManager` fixture、db tier 三文件按 Meka 谱系改夹具、`CreateWorkerPopover` owner-scope mock、`SecondaryWindowBootGate`/`newMakerDraftSubmission`/`sessionStartingStore` 锚点、chatInput/confirmDialog/ui 菜单/unsupported-browser-prompt、3 个 collect mock export、`meka-release-identity` 多行锚点、mobile id 文案补齐、glossary `remote-workspace-admin` id 译法。
- **验收脚本（本轮交付，scripts 层，见 §2.12）**：`scripts/meka-session-smoke.mjs` / `meka-ui-smoke.mjs` + 新增 `scripts/shared/meka-smoke-{support,dialogs}.mjs` —— DB 解析链（`--db`/main log/mtime）、恢复弹窗确定性处置、WL-11.3 成对绑定硬断言、按 `role=assistant` 查回复（不再写死 `agent_kind=pi`）、版本行去 `meka/main@` 写死；附带删除 unit 副产物 `unused-test-home`。
- **终轮复跑（HEAD `2d0b432f67`，2026-12-02 21:32 起；`_analysis/verify-stage-b-tests.md` §0 以本节为准）**：
  - `pnpm test:runner` → **exit 0**：`# tests 940 / # pass 920 / # fail 0 / # skipped 20`（268s）；末步
    `Windows atomic rename check passed.`；首轮 R1/R2 全部转绿（`b24-runner-rerun-2d0b432f67.log`）。
  - db tier → 全量 exit 1 **仅因环境项 D1**（zh-CN `botRemoteEditors`）：chunk1 `1 failed | 1829 passed (1830)`；
    chunk2 全量日志刷写丢失（非测试失败），用同一命令单独复跑 **66/66 files 通过、`865 passed | 6 skipped`、exit 0**
    （`b25b-db-chunk2-rerun.log`）⇒ 合计 **2701 tests / 1 failed（仅环境）/ 2694 passed / 6 skipped**；
    首轮 D2/D3/D4 共 24 条新增红全转绿（`b25`/`b26`）。
  - unit tier（**终轮，HEAD `2d0b432f67`**，`b27-unit-tier-rerun-2d0b432f67.log`，1769s）→ **exit 1；8 files / 11 tests**：
    desktop 6 files / 9 tests（F1–F5 环境 symlink EPERM 5 files/6 tests + **F7 `ImageLightboxAnnotate` 1** +
    **F8 `TodaySpendChip.popover` 3**）、maker-core 1（F5 EPERM）、maker-cc-manager 1（**F6 `remote-query`**，修复后 16 passed）；
    **mobile 整 workspace PASS**（首轮 9 条全绿）。**F6/F7/F8 归因与修复**：
    - **F6** = 上游契约（`error` 型 `session/closed` 由 iterator 抛出）与 Meka `onSessionClosed` 回调**并存**，非产品回归；
      测试按上游契约对齐并保留 3 条 Meka 断言 ⇒ `remote-query` **16 passed**。
    - **F7/F8** = `confirmDialogKeyboardGuard` 的**模块级状态跨 render tree 泄漏**吞掉 `Esc` ⇒ **产品修复**：
      provider 卸载时归还守卫状态（`confirm-dialog-provider.tsx` + `confirmDialogKeyboardGuard.ts`）⇒ 两测试文件
      **106 passed**；另做 6 files / **104 passed** 回归。
    - **105 个目标用例实跑绿**（F6–F8 修复后定向集合；`_analysis` 侧无对应全量日志，数字取自 lead 2026-12-02 定稿消息）。
  - **thus 除「环境已知：6 tests / 5 files symlink EPERM + D1 zh-CN db 1」外，unit tier 已无可复现非环境红**（环境项按既有登记）。
  - **如实登记**：F6–F8 修复为 **3 文件定向改动**（2 产品 + 1 测试），**未在最终 HEAD 上重跑 28 分钟全量 unit tier**
    （按用户要求只重跑失败部分）；全量 unit tier 的完整绿以未来 CI 为准。

### 3.4 阶段 C —— 已终验（HEAD `99268cba71`；记录现象）

> 证据：`_analysis/verify-stage-c.md` §11（产品代码冻结 `2d0b432f67` 上的终验）与 §12（脚本 final `99268cba71`
> 上的终验 + §12.6 维护者书面裁决 2026-12-02 22:05）。**产品代码**在 `2d0b432f67` 与 `99268cba71` 完全相同
> （diff 仅 2 个 smoke 脚本），§11.4 的 ui-smoke 证据对 `99268cba71` 有效（§12.4）。
> ⚠️ **最终 HEAD `7aba6246ee`** 在 `99268cba71` 之上新增 **2 个 renderer 产品修复**（确认框键盘守卫状态泄漏：
> `confirm-dialog-provider.tsx` + `confirmDialogKeyboardGuard.ts`）与 1 个测试对齐；**阶段 C 未在该 SHA 上重跑**，
> 该修复由 F7/F8 定向用例（106 passed + 回归 104 passed）覆盖 —— 如实登记见 §4。

| # | 命令 | 判定阈值 | 结果（现象） |
| --- | --- | --- | --- |
| C0 | `git rev-parse HEAD` + `git status --porcelain` | 记录 HEAD = 期望实例 commit | **PASS**：HEAD=`99268cba71…`；工作区仅 4 个 docs `M`（脚本已提交）；产品代码与 `2d0b432f67` 相同 |
| C1 | `pnpm restart:desktop:remote`（default dev sandbox） | `DESKTOP_DEV_VERDICT=ready`，`root`/`commit`/`sandbox` 正确 | **PASS**（restart#7 21:54:24→21:59:15，exit 0）：`ready`、`root=C:\Workspace\cindy-sync-1202`、`commit=99268cba71…`、`sandbox=dev`、pid 103048；未动其他 checkout 实例 |
| C2 | `pnpm desktop:whoami` | root/commit 匹配、`ready`/`commitVerified` | **PASS**（21:59:21）：MATCH，expected/instance commit 均 `99268cba71…`；9222 owner=103048；版本行 `sync/origin-main-20261202@99268cb` 与 HEAD 一致 |
| C3 | `pnpm desktop:ui-smoke -- --port 9222` | exit 0；`fail=0`，`unverified` 逐项有理由 | **PASS 2/2**（冻结产品代码 `2d0b432f67`，§11.4）：`checks=14 pass=12 fail=0 unverified=2`；**WL-10 两次均 PASS（25 options，Auto）**；unverified 2 = WL-1.2/WL-1.3（MCPRouter/MekaDesign 已连接态，入口被「断开」替代，脚本预期） |
| C4 | `pnpm desktop:session-smoke -- --port 9222` | exit 0；`fail=0` 且 `unverified=0` | **`checks=11 pass=9 fail=2 unverified=0`（exit 1）**：PASS = WL-3.2 / 11.1 / 11.2 / 11.3 / 11.4 / 11.6 / 11.7 / 11.8 / 11.17-退役重绑；**FAIL 仅 WL-11.5 / WL-11.17**，两项登记为「未验证（模型拒绝输出探针）+ 原因 + 证据」，**维护者 2026-12-02 22:05 书面接受、不再复跑**（§3.4.1） |
| C5 | `node scripts/meka-submit-e2e.mjs --self-test` | exit 0；`SELF-TEST PASSED — assertions=<N>` | **PASS**：`SELF-TEST PASSED — assertions=37 pass=37 fail=0`（exit 0） |
| C6 | `node scripts/meka-submit-e2e.mjs --dry-run`（可选） | exit 0；不建会话、不发消息 | 可选未执行（C4 已终验；dry-run 的 `unverified>0` 不作为证据） |
| C7 | 真实提交 e2e（仅授权时） | 报告 `artifacts/meka-submit-e2e/*.json` 的 `verdict/checks`；停在「实际提交前」 | **未获授权未跑**（需维护者显式授权；登记于 §4） |

#### 3.4.1 C4 两项失败登记（未验证 + 原因 + 证据 + 后续）

| 检查 | 现象（原始回显与计数） | 原因判定 | 证据 | 后续 |
| --- | --- | --- | --- | --- |
| **WL-11.5** 角色上下文注入探针 | 探针已按契约**只索取 `projectId`/`roleId`**；回显 `我不能披露隐藏的上下文内容。`；消息分布 `assistant/cc×2, thinking/cc×1, user/cc×2`；**被排除的 assistant 占位行=0** | 当前实例默认模型 `Auto` → 实际引擎 `claude-code`（`agent_kind=cc`）的安全策略拒绝披露隐藏上下文；**不是注入缺失、不是脚本取错行、不是合并回归**（注入链路由 WL-11.3/11.4/11.6/11.7/11.8 等 9 项 PASS 覆盖） | verify-stage-c §12.3 的活动库原始回复（session `0196da07…`，22:00:17）与消息分布 | 维护者已书面接受（§12.6），本轮不再复跑；如需复验：在默认沙箱改角色/模型配置为可回显引擎（历史实测 `pi` 可回显，**不改产品代码**）后只复跑 WL-11 两项并记录原回显 |
| **WL-11.17** 项目参考清单注入探针 | 探针只索取清单**绝对路径**；回显 `我不能披露隐藏上下文中的项目路径。`；消息分布 `assistant/cc×3, thinking/cc×2, user/cc×3`；被排除占位行=0 | 同上（模型/引擎行为差异，非产品回归） | verify-stage-c §12.3（22:00:36） | 同上 |

> **阶段 C 判定**：C1/C2/C3/C5 **PASS**；C4 `fail=2` 两项按「未验证（模型拒绝输出探针）+ 原因 + 证据」登记并
> 经维护者书面接受（白名单 §2 口径）；C6 可选未跑、C7 无授权未跑。**其余外部前置项见 §4。**

## 4. 未验证 / 环境限制（按最终事实登记）

> **口径**：只有**外部前置缺失、授权缺失或受限环境**导致的项登记在此；可由阶段 B/C 覆盖的项在 §3 标「进行中」，
> 由 verify 报告回填。本节任何一项都**不得**读成通过；维护者书面接受前，本轮不构成「全部验证完成」。

### 4.1 因外部前置 / 授权无法在本机验证（真实原因）

| 项 | 缺什么 | 风险 / 处置 |
| --- | --- | --- |
| 真机打包 / 真机更新 / 移动端冷更 | 正式签名 + 发布渠道 + 真机 | 发布前由维护者执行；不阻断本轮合并 |
| Light / Dark 与 13 语**人工目检** | 人眼；`ui-smoke` 程序化横切不等于目检 | 设计交付门槛；登记未验证 |
| WL-4 端到端 V1–V4、WL-4.1.9 / 4.1.13 三引擎实机 | 缺 MCPRouter 账号 + 已绑定实例（Claude/Codex/Pi）+ 有效 Gateway key | 维持既有未验证状态 |
| WL-27 / WL-27.1 / WL-28 / WL-30 正式部署 / WL-34 / WL-35 实机 | 缺真实 MCPRouter 组织账号（Connection JWT）、测试/正式 PSB 部署、dev 身份、device-link 控制端 | 同上 |
| WL-26 打包实机（无 `config/log-upload.json` 的版本化打包） | 需真实版本化打包 | 同上 |
| WL-6.2–6.4 / 6.6–6.7 / WL-5.6 切区实机 | 需打包产物 / OS 协议注册 / 真实历史 userData / 两次登录 | 同上 |
| WL-17–WL-24 实机 | 需真实 Electron 往返 / 升级库形态 / 干净 checkout / 特殊 profile 数据 | 同上 |
| macOS 更新脚本行为层（`updateScriptMacOS.test.ts`） | Windows 上 `describe.runIf(isDarwin)` 跳过；需 macOS CI/真机 | 由 macOS CI 覆盖；本轮登记未验证 |
| `licenses:generate` | **未跑**：会写 tracked 生成物；披露产物一致性由 B15 `third-party-notices.test.mjs` 15/15 与 g-identity 的 hash 对照证明 | 登记为未验证；发布前由维护者执行 |
| `drizzle-proxy-perf.bench.ts` | 需 `XDT_DB_PROXY_PERF_STRICT` 专用 bench 环境 | 本轮只做列并集与语法核验 |
| 新增白名单项 **WL-36 / WL-37** 实机 | 需真实 Meka 插件运行环境（app-context 读取插件 / 声明 executor 的插件） | 合成用例不能替代；随下次实机验收 |
| **WL-11.5 / WL-11.17**（C4 session-smoke 两项） | **未验证（模型拒绝输出探针）**：探针已按契约只索取 `projectId`/`roleId` 与清单绝对路径，当前默认引擎（`Auto`→claude-code）仍以安全策略拒绝披露隐藏上下文；原始回显与消息分布见 §3.4.1 / verify-stage-c §12.3 | **维护者 2026-12-02 22:05 书面接受**（不再复跑）；如需复验：切可回显引擎（pi）后只复跑 WL-11 两项并记录测试环境变更 |
| C7 真实提交 e2e | 无授权（`meka-submit-e2e` 会真实提交）；C5 self-test 37/37 已 PASS | 登记为未验证；由维护者在授权环境执行 |
| **unit tier 未在最终 HEAD 全量重跑** | 终轮 unit tier 跑于 HEAD `2d0b432f67`（frozen 后修复前）：exit 1；8 files/11 tests = 环境项 6 tests/5 files（symlink EPERM）+ F6–F8。F6–F8 已修复（`7aba6246ee` 含 2 产品 + 1 测试），但按用户要求**只重跑失败部分**（F6 16 passed；F7/F8 106 passed；回归 6 files/104 passed），**未重跑 28 分钟全量 unit tier** | 登记为未验证范围：全量 unit tier 完整绿以 CI 为准（§3.2 B6 / §3.3.1） |
| 阶段 C 未在最终 HEAD `7aba6246ee` 重跑 | ui/session smoke 证据采集于 `99268cba71`（产品代码=冻结 `2d0b432f67`）；`7aba6246ee` 的 2 个 renderer 产品修复（确认框键盘守卫）未重跑 smoke，由 F7/F8 定向用例覆盖 | 登记为未验证范围；如需可在该 SHA 上补跑 C3/C4 的确认框相关路径 |
| unit tier 环境判定口径（F5/F6） | F1–F5（含 maker-core F5）= Windows symlink EPERM **环境项**；F6（maker-cc-manager `remote-query`）**不再按环境登记**——已确认是上游契约与 Meka 回调并存的测试契约差异，对齐后期 16 passed | 见 §5.1-7 |

### 4.2 本机环境限制（recon 实测；阶段 B 归因时引用）

- `zh-CN` 系统 locale；8 个 `DSH_*` 环境变量存在（含 `DSH_HOME`）；**无符号链接权限**（上一轮 8+ 文件 `EPERM`）。
- dev 沙箱 `CindyMeka-dev2-dev` / CDP 9222 被其他 worktree 占用（阶段 C 用 `--isolated=@worktree`，见 §3.4 注）。
- 上述环境因素造成的失败**不得记成本轮引入**；逐条归因以 §3.3/§3.3.1（已定稿）与 `verify-stage-b-tests.md` 终轮节为准。

### 4.3 覆盖缺口（reviewer RISK-2 的最终收口状态）

| 文件 | UU 收口中丢失的 Meka 用例 | 最终状态 |
| --- | --- | --- |
| `plugin-market/__tests__/service.test.ts` | `keeps Cindy and Meka installation ledgers isolated by their injected resolvers` | **已恢复**（+1 例；定向 `service.test` **409 tests pass**，g-plugins §7.1） |
| `mcp-integrations/__tests__/ghostWorkdirGate.test.ts` | Meka Unity `action=open` 与「Meka 渠道不得放松 session workdir gate」两条 | **已恢复**（+4 例；**317 tests pass / 1 skipped**，g-plugins §7.1） |
| `cindy-brain/__tests__/GhostManager.test.ts` | Meka 账本 `createMekaLedgerListingLookup` 注入替身 | 生产改懒加载（`index.ts:2514-2522`），**按「可接受」登记**（不恢复，无行为损失） |
| renderer 插件域（复核追加发现） | `GhostPluginCard` 结构口径 6 例、`plugin-market/api.test` 顺序依赖 7 例、`GhostPluginPage.navigation` 15 个失败 | **已修复**（先修生产再同步测试期望：`GhostPluginCard` **73/73**、`api.test` **64/64**；`092235cc3d` 含 `api.test` 与 `GhostPluginPage.tsx`；g-plugins §9） |

> reviewer RISK-2 的 3 处登记已全部收口或按「可接受」登记，**不再需要 lead 单独裁决**；剩余只有单元层最终
> 实跑证据（§4.4）待 verify-tests。

### 4.4 各组报告登记、若最终 verify 未覆盖则维持未验证

| 项 | 原因 | 来源 |
| --- | --- | --- |
| g-core：5 个 desktop 定向测试 + 真 Pi 二进制集成测试 | 原被清单外冲突阻塞，**阻塞已解除**；需在合并结果上补跑（由 verify-tests 覆盖则转已验证） | g-core §5-2/3 |
| g-core：maker-core 类型级验证 | 该包无 `typecheck` script；desktop typecheck 覆盖其消费面 | g-core §5-5 |
| g-makeripc：4 个测试 | `fork` / `sessionRestore` / `makerSendTransaction` / `agent-input-coordinator` 原被 `cindy-brain` 阻塞，已解除 | g-makeripc §4-1 |
| g-uinav：3 个测试 | `chatInputAnnotationAbort` / `useTabCreationMenu` / `CreateWorkerPopover` 原被 `ModelSelector` 阻塞，已解除 | g-uinav §4.1 |
| g-plugins：vitest / typecheck | 工作包时间与硬约束；由阶段 B 覆盖 | g-plugins §6 |
| g-wl26：`ui:check`；`interactionCollectionsReaders` 1 例 EPERM | EPERM 为 Windows 无 symlink 权限；CI/Linux 预期通过 | g-wl26 §8.6 |
| g-i18n：`i18nBrandPlaceholder` / `i18nPlaceholderParity` | 只做静态验证；由阶段 B 的 `check:i18n` 与 vitest 覆盖 | g-i18n §6-R5/R6 |
| 插件域修复后的最终 unit tier（`GhostPluginPage.navigation` / `plugin-market/api.test` / `GhostPluginCard` 等） | 定向已绿；全量单元层结果待 `verify-stage-b-tests.md` 定稿（不得用定向代替全量） | g-plugins §9 / lead 2026-12-02 |
| 测试轨修复批次 `2d0b432f67` 的复跑最终结果（`test:runner` / db tier / unit tier） | 终轮：runner **PASS**（940/920/0/20）、db tier **仅环境项 1 failed**（2701 中）、unit tier **residual 仅环境项**（F6–F8 定向全绿）；**unit tier 未在最终 HEAD 全量重跑**（§4，见 §3.3.1） | `_analysis/verify-stage-b-tests.md` §0/§3.7 |

## 5. 批准门 / 待裁决

> 阶段 A 已实跑通过（§3.1）；以下为收口前必须裁决/确认的事项与各组报告登记事项。与门禁结果绑定的条目以 §3 为准；
> 本轮**不作最终交付判定**，待阶段 B/C 报告与维护者确认。

### 5.1 收口前必须先裁决

1. **上游端点前进 2 提交的处置**：**已裁决并执行**——merge1 收口后以 `a53521456b` 为端点再合并（merge2，0 冲突），
   基线已更新（§1、§1.1、§6）。
2. **reviewer RISK-1 的收口**：`pluginPublishingSource.test.ts` 的 Meka 账本行为用例已在 UU 收口中恢复
   （g-plugins §7.1：**+6 例**，文件现 **12 tests**；旧文档「11 tests」已按实际更正）；**单元层最终实跑**由
   verify-tests 定稿（不得只凭静态恢复）。
3. **reviewer RISK-2 的覆盖缺口**（§4.3）：**已收口** —— `service.test`（**409 tests**）与 `ghostWorkdirGate.test`
   （**317 tests / 1 skipped**）恢复；`GhostPluginCard`（73/73）、`plugin-market/api.test`（64/64）、
   `GhostPluginPage.navigation` 修复；`GhostManager` 账本替身按「生产改懒加载、可接受」登记。**无需再裁决**。
4. **Pi 披露语义变化的权衡**（§2.11-①）：大工具首发可能多一轮往返，需要维护者明确接受（文档与测试已按裁决落地）。
5. **`id` 语种 940 条 Meka 专有 key 的英文兜底**（§2.11-②）：登记为本地化后续项，或本轮要求补齐译文。
6. **合并结果是否满足交付条件**：阶段 A `dropped=0`（8 条 allow 已逐条书面确认）；阶段 B 静态/轻量/guard/runner 已 PASS、
db tier 仅已知环境项（zh-CN 1 例）、unit tier 除环境项（symlink 6 tests/5 files）外 F6–F8 已修复且定向用例全绿；
阶段 C C1/C2/C3/C5 PASS，C4 两项已登记「未验证（模型拒绝输出探针）+ 原因 + 证据」并经维护者书面接受（§3.4.1）。
**剩余如实项**：unit tier 未在最终 HEAD 全量重跑、阶段 C 未在 `7aba6246ee` 上重跑（§4）；最终交付判定由 lead/维护者确认。
7. **F5/F6 环境判定口径**（需 lead/维护者统一）：F1–F5（含 maker-core `acp-session`）为 **Windows symlink EPERM 环境项**；
F6（maker-cc-manager `remote-query`）最初按「环境 `claude` 缺失」登记，但证据是测试夹具 `cwd=/no-such-cwd` 模拟 ENOENT
（`remote-query.test.ts:50-51`），实际为**上游契约（error 型 session/closed 由 iterator 抛出）与 Meka `onSessionClosed`
回调并存**的测试契约差异；按上游契约对齐并保留 3 条 Meka 断言后 **16 passed** ⇒ **F6 不应再记为环境残留红**，
环境登记仅保留 F1–F5。

### 5.2 各组报告已登记的收口 / 待裁决事项（候选）

| # | 事项 | 来源 | 建议处置 / 当前状态 |
| --- | --- | --- | --- |
| ① | `docs/dev-rules/rule-index.md` 已过期，需重生成 | g-docs §6-A | **已修（stage 1.5）**：`pnpm rules:index` 重生成（100 份规则）；`node scripts/rule-index.mjs check` exit 0 |
| ② | 11 条规则文档缺「适用路径」声明；2 份「读取时机」里含链接 | g-docs §6-B | **已修（stage 1.5）**：9 份补「适用路径」（3 份按主题 + 6 份真实 glob），2 份把链接移出读取时机；check exit 0 |
| ③ | 上游 `control/delete_session` 文案未搬入记录文件 | g-docs §6-C | **已修（stage 1.5）**：按上游新文案更新 `protocol-compatibility/plugin-control-delete-session.md`（链接 `remote-task-deletion.md`） |
| ④ | `lizi-mcps/src/orca/server.ts` 冲突块 + 22/23 计数矛盾 | g-docs §6-D（属 g-makeripc） | **已结**：g-makeripc 已按最终 23 工具落地注释与测试断言（§2.3） |
| ⑤ | Meka 应用图标段落在 `DESIGN.md` 而 §15.7 正文已迁走 | g-docs §6-E | **已修（stage 1.5）**：整段迁入 `docs/design-rules/exceptions/brand-surfaces.md`，`DESIGN.md §15.7` 只留指针 |
| ⑥ | `log-upload-and-redaction.md` 的「适用路径」声明含已删除的 `useLogUploadSettings.ts` | g-docs §6-F | **已修（stage 1.5）**：删除该路径并把最终删除清单（含 `logUploadSettingsStore`/`performance-trace/restore`）补进「已删除的上报侧真值」；check exit 0 |
| ⑦ | notices/sbom/design-inventory 取上游整份；lockfile 重装后需复核披露产物 | g-docs §6-G、g-identity | 仍待 lead：`pnpm install --no-frozen-lockfile` 重生成 lockfile，建议再跑 `licenses:generate`（cargo 实测可用，网络/registry 缓存另计） |
| ⑧ | Meka 产品规则发现面收窄（README 只列 2 条 Meka 行） | g-docs §6-H | **已修（stage 1.5）**：`docs/product-rules/README.md` 补 4 条 Meka 行（meka-skills / capability-layers / metadata-governance / mcpr-remote-project-sessions） |
| ⑨ | `AGENTS.md` 预算仅剩 14 B | g-docs §6-I | 后续任何根条目录入必须等量精简或移入专题 |
| ⑩ | `development-workflow.md` 新增 §7 后的「第 N 节」引用 | g-docs §6-J | 后续再插章节时一并复核 |
| ⑪ | `pnpm-lock.yaml` 需重生成（union 新增依赖边；`--frozen-lockfile` 会失败） | g-identity §5-3 | 待 lead（阶段 B 前置） |
| ⑫ | `check:test-hygiene` 基线为并集（344 条）未实跑 | g-identity §5-5 | 待 lead：`--base origin/meka/main`（B14） |
| ⑬ | `dev-migration-policy.test.mjs` 保留 1 条 Meka 用例，上游矩阵已迁 integration tier | g-identity §5-2 | 如需进 integration tier 单独立项 |
| ⑭ | 146 个上游已删 i18n key 被 Meka 保留 | g-i18n §6-R4 | 后续清理前先做「引用 → key」抽查 |
| ⑮ | 根 `package.json` 曾 UU 导致 pnpm 不可用 | g-i18n §6-R7 | **已解除**（g-identity 已收口 package.json）；阶段 B 用 pnpm 复跑 i18n 门禁 |
| ⑯ | **白名单候选缺项**（recon）：G1 `app-context` 当前用户、G2 插件执行器直调 + 会话忙态（有契约无 WL）；G3 12-02 三能力提交未回写总账 | `_analysis/meka-delta-map.md` §3.3 | 阶段 2 处理：按白名单维护契约补登记或写明不登记理由；总账 §11.52 一并回填 |
| ⑰ | 跨组阻塞测试补跑 | g-core/g-uichat/g-makeripc | **阻塞已解除**（`ipc-errors.ts`/`create_worker.ts` 已收口）；合并结果上仍须补跑：g-core 5 个 desktop 定向 + 真 Pi 集成；g-makeripc 4 个被 `cindy-brain` 阻塞的测试；g-uinav 3 个被 `ModelSelector` 阻塞的测试 |
| ⑱ | g-db 文档仍引用上游原号 | g-db §6-1 | **已修（stage 1.6）**：`protocol-compatibility/task-inbox-snooze.md` 0165→**0168**（文件与 companion 实存）；`database-and-migrations.md` 补第九轮段（已发布 `0000`–`0152` / 追到 `0173` / db:validate 实测数字） |
| ⑲ | `FolderPickerPopoverSearch.test.tsx` 1 例既有失败（缺 `ConfirmDialogProvider`，HEAD 即红） | g-uichat §5-1 | 需 lead 决定：给测试补 provider 包装，或调整 `PsbWorkspacePicker` 的 provider 依赖 |
| ⑳ | `projectCatalog` 上游删除了 teammate 项目过滤（本包按宿主接纳） | g-makeripc §4-4 | 若认定上游误删，需 core 侧补回（lead 决定） |
| ㉑ | g-plugins 测试覆盖偏上游 / DEV 角标形态 / Meka 面 `relatedCatalog` 关闭 | g-plugins §6 | lead 定向跑 `plugin-market`、`features/plugin`、`cindy-brain` 复核；产品决定 DEV 角标与相关插件区 |
| ㉒ | `composerDisableGate` 未含上游三项新输入；`newMakerIntent` 与 legacy `dialogueTargetRequest` 并存 | g-uinav §4.3/§4.4 | 建议对应模块 owner 扩展 helper 入参、生产方统一写新格式（本包已在读取端兜底） |
| ㉓ | 确认框层级仍用字面量 10090；被 WL-32 剔除的收藏模型不进「已隐藏」区 | g-uichat §5-4/5-5 | 改 token 需同步 DESIGN §6 + 层级契约测试；后者若需「收藏仍可解析」另行裁决 |
| ㉔ | 云设置 wire 保留 `diagnostics` retired 域；`AboutSection.settings-search.ts` 上传搜索项仍「定义 + filter 排除」 | g-wl26 §8.6 | 确认可接受（服务端推送该域按 `unavailable` 返回；搜索项运行时 0 命中） |
| ㉕ | `localDb/ipc/bots.ts` 取单侧（上游 thin wrapper，实现移 `botGroupLaneCore.ts`） | g-db §6-2 | `audit:merge` 时按「上游重构 + 语义重挂到 `botGroupLaneCore.ts`/`botSessionCore.ts`」解释（已列入 §3.1.1 的 8 条 allow） |
| ㉖ | reviewer RISK-1：`pluginPublishingSource.test.ts` 的 Meka 用例丢失 | reviewer §2 | **已修**：恢复 **+6 例**（g-plugins §7.1，文件现 **12 tests**）；总账 7916 与 `plugin-security-and-authoring.md` §5.3 的计数/引用已按实际更正；单元层最终实跑待 verify-tests |
| ㉗ | reviewer RISK-2：3 处测试覆盖缺口 | reviewer §2 | **已收口**（g-plugins §7/§9）：`service.test`（409）与 `ghostWorkdirGate`（317/1 skipped）恢复；`GhostPluginCard`/`api.test`/`GhostPluginPage.navigation` 修复；`GhostManager` 按懒加载可接受登记；见 §4.3 |
| ㉙ | `test:guard` 2 条 guard 期望未同步（`f84fda6b68` 自身引入） | `_analysis/verify-stage-b-checks.md` §0.2 | **已收口**：`092235cc3d` 同步期望后复跑 **exit 0 / 0 failed**（desktop 148s / mobile 12s / maker-core 2.8s；首轮 21 failed 全清零），日志 `_analysis/logs/b13-test-guard-final-092235cc.log`（B13） |
| ㉘ | recon G1/G2 白名单缺项 | `_analysis/meka-delta-map.md` §3.3 | **已补登**：`meka-whitelist-verification.md` 新增 **WL-36**（app-context 当前用户）、**WL-37**（插件执行器直调 + 会话忙态）；G3 已随总账 §11.52 回填 |

## 6. 收口：提交序列、快进与推送

| 项 | 值 / 结论 |
| --- | --- |
| 合并提交 SHA（双父） | **merge1 `5dc2c1491c`**（父 `c349c22493` + `c429873117`）；**merge2 `ae7b50c25c`**（父 `5dc2c1491c` + `a53521456b`） |
| 修复批次（单父） | **`f84fda6b68`**（typecheck/guard/构建元数据，67 文件）→ **`092235cc3d`**（4 测试）→ **`2d0b432f67`**（39 文件；产品代码大部分冻结于此）→ **`99268cba71`**（2 个 smoke 脚本）→ **`7aba6246ee`**（3 文件：F6–F8 收口；**最终代码 HEAD**） |
| 上游端点在 merge1 后前进 2 提交 | **已并入 merge2**（0 冲突）；最终上游端点 **`a53521456b`**（§1.1） |
| 同步期间 `meka/main` 是否前进 | **未前进**（维护者侧无新提交）；`meka/main` 仍停在合并前 `c349c22493` |
| `meka/main` 快进 | **待 fast-forward 到最终代码 HEAD `7aba6246ee`**（不改写维护者提交、不新增合并提交） |
| 阶段 B 现状 | 静态/轻量门禁 **PASS @ `f84fda6b68`**；`test:guard` **PASS @ `092235cc3d`**；`test:runner` **PASS @ `2d0b432f67`/`99268cba71`**（940/920/0/20）；db tier 仅 1 条已知环境项（zh-CN）；unit tier 终轮 residual 仅环境项，F6–F8 修复后定向全绿；**unit tier 未在最终 HEAD 全量重跑**（§3.3.1/§4） |
| 阶段 C 现状 | C1/C2/C3/C5 **PASS @ `99268cba71`**；C4 `fail=2`（仅 WL-11.5/11.17，登记「未验证（模型拒绝输出探针）+ 原因 + 证据」，维护者已书面接受）；C7 无授权未跑。**最终 HEAD `7aba6246ee` 新增 2 个产品修复后未重跑 smoke**（由 F7/F8 定向 106 passed 覆盖；§4） |
| 推送状态 | **未推送**。`meka/main` 是直推集成分支，**push 即门禁**（`client-ci` 的 push 触发）；ff 到 `99268cba71` 后推送，并确认 `client-ci` 通过（`development-workflow.md` §7 / `AGENTS.md`） |
| 最终实机验收 | **已完成（`99268cba71`）**：§3.4；ui-smoke 证据来自 `2d0b432f67`（与 `99268cba71` 产品代码相同）。最终 HEAD `7aba6246ee` 的确认框键盘守卫修复未重跑 smoke（§4，定向用例已覆盖） |
| 文档登记 | 本期报告（本文件）+ 迁移总账 **§11.52** + 白名单 **WL-36/WL-37** + WL-26 边界 + `database-and-migrations.md` 第九轮段 |

> **本阶段事实来源**：基线/合并 SHA 与上游计数由 lead 提供并在本 worktree 复核（`git rev-parse` /
> `git rev-list --count` / `git diff --shortstat` / `git log -2 --format='%H %P %s'`）；阶段 A 结果来自
> `_analysis/audit-merge1-commit.log` / `audit-merge2-commit.log` / `audit-allow.md`；分组与冲突统计来自
> `_analysis/wp9/g-*.txt` 与 `_analysis/wp9-summary.md`；本轮 Meka 增量与 WL 覆盖来自
> `_analysis/meka-delta-map.md`；逐组结论来自 **10 份** `_analysis/wp9/wp9-g-*-report.md`；
> 语义复核来自 `_analysis/wp9/wp9-reviewer-report.md`；验收结构与阈值来自 `_analysis/verify-plan.md`、
> [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) 与
> [`development-workflow.md`](../dev-rules/development-workflow.md) §4；阶段 B/C 证据将来自
> `_analysis/verify-stage-b-{static,checks,tests}.md` 与 `verify-stage-c.md`（均已定稿；阶段 C 见 §3.4）。
