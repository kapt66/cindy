# 分层状态机 AI 自动审查工作流 — 分阶段并行执行计划与需求台账

> **文档编号**：`14-hierarchical-auto-review-execution-plan`
>
> **对应设计文档**：[13-hierarchical-auto-review-workflow-design.md](./13-hierarchical-auto-review-workflow-design.md)
>
> **执行原则**
>
> 1. 先确定流程和完整流程图，再按真实提交路径逐步联验。
> 2. Git 与 P4 同步交付，均须通过闭环验收。
> 3. **Lead 设计拆包 + 并行开发 + 快速流转**：Lead 负责精确设计、零歧义任务包拆解与节奏把控；开发 Worker 做完定向核心验证即回报；Lead 立即通知用户人工复测并同步启动后台 Reviewer 并行审查与全量回归。

---

## 1. 总体里程碑节奏（M0 → M5）

| 里程碑 | 阶段目标 | 已交付能力 | 收口验收 | 当前状态（2026-12-17） |
| --- | --- | --- | --- | --- |
| **M0** | 设计定稿、执行计划与需求台账 | 两份文档同步最终设计与 CR-001～CR-037 | 文档、术语和差异检查 | `已完成` |
| **M1** | v2 版本化接口与完整流程图 | PSB 测试服采用单画布新版流程。具体节点驱动流转，四阶段按实时就绪状态分桶并显示当前执行方。历史单通过版本映射展示 | 核对认领、恢复、就绪分桶、旧链接及历史单映射 | `新版流程图已部署测试服` |
| **M2** | 建单、阻塞评估、同 Jira 上下文与就绪心跳 | 新单默认指派提交人，缺评审人只阻塞人工终审。就绪心跳使用共享模型偏好。独立飞书包、数据变化推送规则与配置页已进入测试环境 | 验证建单、就绪解锁、策略与规则投递。飞书测试通道已实测成功 | `核心功能已部署测试服` |
| **M3** | Git/P4 热母版隔离环境与受控更新 | PSB 及节点已实现临时分身、目标写入、同 Jira 只读上下文与资源回收。Git CAS、Swarm 版本核验、P4 独占锁与防回环进入统一提交更新链路 | 用真实测试 Git MR 和 Swarm 单联验环境准备、基线漂移、受控更新和回收 | `代码与定向核验完成，待端到端复测` |
| **M4** | 四引擎独立会话、远端收尾上报与内建调度 | 四引擎共用执行与回传契约。调度器按首审加 N 轮修改复查执行。AI 执行异常退回原自动审查经办人并保留原因，支持重新 AI 审查 | 联验认领、轮次、槽位、异常暂停及重启、切号、方式 B 回写及 Git/P4 全链路 | `运行时挂载完成，真实单端到端验收待记录` |
| **M5** | 薄看板、统一发起提审与存量兼容 | 插件瘦身、旧初检与旧云审退役、网页 v2 筛选均已完成。看板可就地配置并显示实时调度状态，飞书回执卡片纳入防轰炸策略 | 三仓终验涵盖 CR-019 建单回归、看板实时状态与飞书投递守卫 | `实现已完成，三仓终验待记录` |

状态按当前代码、测试环境回报和联调证据登记。真实测试单的人工复测与三仓终验单独记录。

---

## 2. 分阶段并行任务包拆解（零歧义、互不冲突写边界）

### M1：分层状态机 v2 定义 + 版本化接口 + 网页新版完整流程图

**并行拆分（3 个独立任务包，零文件写冲突）**：

- **WP1.1（PSB Shared — `packages/shared`）**：
  - 新增 `src/auto-review-workflow-spec-v2.ts`：定义 `v2` 上层 4 阶段（`intake` / `ai_review` / `human_gate` / `merge_finish`）、`phaseEdges`、各阶段 `subMachines`（`main` / `exception` 双轨，零像素坐标）、`blockerCatalog`、`deprecatedStageMap`（完整覆盖 29 个现有/历史阶段）与 `buildVersionedWorkflowSpecPayload()`；
  - 导出至 `src/index.ts`（冻结 v1 导出零改动）；补 `src/auto-review-workflow-spec-v2.test.ts`（含 `reviewCopyViolation` 无技术词校验与 29 阶段 100% 映射覆盖断言）。
- **WP1.2（PSB Server — `packages/server`）**（待 WP1.1 接口契约落地或按约定接口并行）：
  - 新增 `src/domain/auto-review-workflow-v2.ts`：实现 `projectAutoReviewWorkflowV2(...)`，从现有单据字段、审计事件、关联信息、`upstreamIngest`、`statusGuidance`、`policy` 投影 `runWorkflowVersion`、`phaseId`、`substateId`、`phases[4]` 与结构化 `activeBlockers[]`；
  - 在 `src/http/review-collab-contract.ts`、`src/http/docs-catalog.ts`、`src/http/auth-route-groups.ts` 与 `src/http/routes/auto-review.ts` 注册 `GET /api/auto-review/workflow-spec`（支持 `?version=v1|v2`），并在 `GET /api/auto-review/runs/:runId` 保留原 `workflow` 不动、增量返回 `workflowV2`；补路由鉴权与投影定向单测。
- **WP1.3（PSB Web — `packages/web`）**：
  - 在 `src/lib/query-keys.ts`、`src/lib/api.ts` 新增 `fetchAutoReviewWorkflowSpec` 并透传 `workflowV2`；新增 `src/features/auto-review/use-auto-review-workflow-spec.ts`；
  - 原完整流程图原地渲染 v2 节点与连线。保留拖拽、缩放、标记、轨迹高亮和详情面板，默认适配全图。版本切换外壳与独立新版画布按 CR-002 / CR-008 退场。
  - `AutoReviewWorkflowDiagram.tsx` 和详情页渲染四阶段归属、当前节点及 `activeBlockers[]`。历史单通过服务端版本映射落位。

**M1 交付与复测动作**：部署 PSB 测试服 → 通知用户人工查验新版流程图与单据详情映射 → 同步派 `reviewer` 审查代码合规与回归测试。

---

### M2：提交流程、分级阻塞评估、同 Jira 聚合与自动化就绪心跳

**并行拆分（4 个独立任务包，跨 PSB 后端 / PSB Web / CindyMeka 客户端同步推进）**：

- **WP2.1（PSB Server — 就绪心跳存储 + 迁移 `099` + 分级阻塞评估器）**：
  - 新增迁移 `099_auto_review_v2_readiness_and_indexes.ts`：新增 `auto_review_automation_readiness` 表（按用户 + `device_id` 记录在线、开关、可用引擎、槽位与心跳时间），并为 `p4_hub_reviews(issue_key)` 与 `auto_review_runs(jira_key, pipeline_stage)` 补索引；
  - 新增 `POST /api/auto-review/automation-readiness` 与 `GET /api/auto-review/automation-readiness/me`；
  - 升级 `projectAutoReviewWorkflowV2` 与流转前置评估器：接入真实就绪心跳、热母版状态、工作区/Jira/评审人/经办人校验，严格落位「缺评审人不阻塞 AI 审查、仅阻塞 `human_gate`」。
- **WP2.2（PSB Server — 按 Jira 统一聚合未合并提交）**：
  - 新增 `GET /api/auto-review/issues/:projectKey/:jiraKey/unmerged-context`：聚合 `auto_review_runs`（非终态）+ `submissions`/`submission_artifacts` + `p4_hub_reviews`，输出目标提交与全部同 Jira 未合并 Git MR / Swarm CL 清单及版本指纹，补定向单测。
- **WP2.3（PSB Web — 项目级策略与阻塞门槛配置页）**：
  - 在 PSB 设置/项目配置页接入既有 `GET/PUT /api/auto-review/policies/:projectKey`（扩展 v2 策略字段：启用 AI 审查开关、`maxReviewRounds`、各阻塞条件门槛如 `jira_missing`、`reviewers_missing`、自动合并与风险规则），让规则真正可配可维护。
- **WP2.4（CindyMeka Desktop — 经办人自动化就绪心跳服务）**：
  - `mekaAutomationReadinessService.ts` 监听鉴权、开关和模型变更，定时发送心跳，退出主动上报下线。客户端设置与插件详情共享模型和思考强度，心跳根据统一准入结果派生执行引擎。并发上限由客户端设置管理。

**M2 交付与复测动作**：部署 PSB 测试服 + 产出 CindyMeka 客户端本地验证包 → 通知用户人工复测（建单缺失分级、缺评审人直通 AI、客户端开关联动等待就绪自动解锁、网页策略配置）→ 同步派 `reviewer` 并行审查。

---

### M3：统一热母版无头隔离环境 + Git/P4 拉取与防覆盖原子回写

**并行拆分（4 个独立任务包，节点端沙箱 / 服务端生命周期 / Git 回写 / P4 回写齐头并进）**：

- **WP3.1（PSB Remote Client — 无头 `bwrap` 沙箱 + 并发 lane + Submodules & P4 清理）**：
  - 新增 `isolation/headless-sandbox.ts`（无头 OverlayFS 沙箱，支持 `--ro-bind` 挂载 `.psb-review-context/` 与 `ephemeral` Agent 隧道安全放行）；
  - 在 `operations/client.ts` 新增按 `runId` 隔离的有界并发 `ephemeral_review` lane；
  - 补齐 `base-refresh.ts` 的 `initGitSubmodules`；新增 `workspace-vcs/p4-client-cleanup.ts` 补齐 `revert -k` + 清临时 CL + `p4 client -d <eph>`。
- **WP3.2（PSB Server — `ephemeral` 自动 TTL 回收 + 统一审查环境编排接口）**：
  - 新增迁移 `100_ephemeral_workspace_ttl_and_p4_cleanup_queue.ts`：给 `remote_workspaces` 增 `expires_at`（epoch 毫秒）、`last_activity_at`、`purpose`、`owner_run_id` 及部分索引，新增离线 `p4_client_cleanup_queue`；
  - 在 `createEphemeral` 补齐独立并发配额护栏；新增 `EphemeralWorkspaceRecycleClock`（60s 四重防误删回收）；
  - 新增 `POST /api/auto-review/runs/:runId/workspace/prepare` 与 `release` 编排接口。
- **WP3.3（PSB Remote Client + Server — Git 目标可写拉取 + 同 Jira 只读导出 + GitLab CAS 回写与防回环）**：
  - 新增 `workspace-vcs/review-prepare.ts`（Git 分支/MR ref 拉取 + `expectedHeadSha` 强校验）与 `workspace-vcs/review-context-export.ts`（同仓/跨仓其他 MR `git archive` + `diff.patch` 导出至只读目录）；
  - 新增既有 MR 源分支严格快进 CAS 推送器（`--force-with-lease=<ref>:<expectedHeadSha>` + 先登记 `writebackCommits` + `Meka-Auto-Review-Writeback` trailer）；
  - 在 `auto-review-ingest.ts` 落双保险防回环识别。
- **WP3.4（PSB Remote Client + Server — P4 目标可写 unshelve + 同 Jira 只读导出 + Swarm 2025.5 新版本回写与防回环）**：
  - 在 `review-prepare.ts` / `review-context-export.ts` 补齐 P4 侧：基准版本 sync + `exclusiveOpens()` `+l` 独占锁预检 + 临时 CL `unshelve` + 其他 Shelf `p4 describe -S -du` & `p4 print` 只读导出；
  - 在 `pcrn-swarm-client` 封装 `addChangeToReview(reviewId, { change, mode: 'replace' })`（先在测试服实测验证 2025.5 接口与权限）；
  - 实现 Swarm 安全回写（`reconcile` → `shelve -f` → `revert` → 持锁核验 version/digest → 追加版本 → 预登记 `writebackRevisions` 防回环 → 删临时 CL）。

**M3 交付与复测动作**：部署 PSB 测试服 + 远端节点更新 → 分别用真实测试 Git MR 与 P4 Swarm 单定向实测环境准备、只读上下文与防覆盖回写 → 通知用户人工复测 + 同步派 `reviewer` 并行审查。

---

### M4：AI 独立会话循环 + 跨引擎统一回传 + 客户端内建调度引擎

**并行拆分（4 个独立任务包，PSB 状态流转 / PSB MCP / 桌面端 4 引擎接线 / 桌面端主进程调度器同步开跑）**：

- **WP4.1（PSB Server — 无状态 Streamable-HTTP MCP 端点 + 短时受限令牌）**：
  - 新增 `POST /api/auto-review/mcp`（无状态 JSON-RPC 2.0 `initialize`/`tools/list`/`tools/call`），仅暴露 `meka_report_review_result`（审查态）或 `meka_report_fix_result`（修改态）；
  - 令牌绑定 `(runId, phase, attemptId, leaseToken)` + 短时 TTL + 单次幂等消费。
- **WP4.2（PSB Server — 分层状态机运行流转 + 旧云审/旧本地初检调度下线 + 在途单迁移）**：
  - 新增迁移 `101_auto_review_v2_runtime_columns.ts`（如引入新 `manual` 子态/状态组列则严格遵循 `095` 索引与触发器重建规范，绝不破坏 `073` `NOT NULL` 列）；
  - 实现状态机推进接口。首次审查从第 0 轮开始，修改完成回到 `pending_review` 复查。按 `maxReviewRounds` 判断剩余修改复查轮次。末轮复查未通过或 AI 执行异常时进入 `ai_review_paused`，附意见和原因交回原自动审查经办人。程序介入由用户主动发起。
  - 下线 `AutoReviewCloudJobStore`/`Nova` 1s 轮询与旧 `local_checking` 调度（解耦合并校验对 `cloudReview` 的隐式依赖），提供带 `origin: 'migration'` 静默标记的在途单平滑迁移服务。
- **WP4.3（CindyMeka Desktop — 底层会话底座补强 + 4 引擎远端 HTTP MCP 接线）**：
  - 补强自动化会话支持绑定 `psb:<sessionId>` 远端隔离工作区、单次硬超时中止与按次动态注入 `userPrompt` + 远端 HTTP MCP；
  - 打通 4 引擎精确门禁：`claude-code`（`allowedTools` 放行）、`codex`（per-session `thread/start` HTTP MCP 注入）、`pi`（拆分 loopback 跳过门禁 + 放行受信任 PSB origin）、`acp`（透传 PSB HTTP MCP + 补入 `mekaAgentMatrix`）。
- **WP4.4（CindyMeka Desktop — 主进程内建自动化调度引擎）**：
  - 新增主进程 `mekaAutoReviewScheduler.ts`：定时拉取可处理单 → 原子 `claim` & 30s 续期 → 调 PSB 准备热母版分身 → 启动全新独立审查/修改会话并注入短时 PSB MCP 令牌 → 监听 4 路终态（正常完成/硬超时/崩溃静默停/手停与退出）执行未上报兜底写回 → 审查通过后驱动受控回写并释放锁与临时分身；
  - 严格对齐 `check:engineering-guards`、`check:host-channels`、`db:validate`。
- **WP4.5（CindyMeka Desktop — 启动挂载与诊断，已完成）**：
  - 调度器已挂载到桌面启动生命周期。按账号作用域复用 PSB 客户端，把活跃槽位同步回就绪心跳，开关关闭、账号切换或退出时中止在途操作并释放租约与工作区。
  - 方式 B 通过单据限定的一次性授权调用统一提交更新。诊断展示模型、可用性、槽位和脱敏后的具体故障。真实 Git/P4 端到端复测列入最终验收。

**M4 交付与复测动作**：部署 PSB 测试服 + 产出 CindyMeka 客户端包 → 端到端实测 Git MR 与 P4 Swarm 单的完整「审查① → 修改② → 复查③ → 安全回写 → 后续流转」（覆盖 Claude/Codex/Pi/ACP）→ 通知用户人工复测 + 同步派 `reviewer`/`reviewer-2` 并行审查。

---

### M5：看板服务端驱动升级 + 旧机制彻底清理收口

**并行拆分（3 个独立任务包）**：

- **WP5.1（Meka 插件仓 — `meka-workspace` 瘦身与服务端驱动看板，已完成）**：
  - 删除 `ghost.json`/`main.js`/`panel.js` 全部旧本地初检（~900+ 行）与 v1 `agent.targets` 死代码；
  - 看板消费 PSB `workflow-spec`、`workflowV2`、`activeBlockers[]` 与动态 `availableActions`。保留插件内「发起提审」。全流程右侧按服务端动作展示「转派」，通过宿主原生选人。紧急介入态展示对应动作，审查中的旧初检文案退场。
- **WP5.2（CindyMeka Desktop — 旧托管初检退役，已完成）**：
  - 退役旧托管本地初检调度，启动时按账号幂等清理旧计划。旧插件请求保留只读停用状态或明确退役提示。共享 P4 命令、原生提审弹窗与历史记录兼容继续可用。
- **WP5.3（PSB Web — 列表筛选与看板升级，已完成）**：
  - `AutoReviewFilterBar` 与 PSB 列表接口统一按 `phase`、`substate`、`blockerCode` 筛选，兼容旧 `?stage=` 书签。单条、批量外部提审及快照复推沿用新流程规则，上游同步独立于旧云审载荷。三仓执行全量门禁与打包回归。

---

## 3. 快速流转与并行复测 SOP（每里程碑强制执行）

1. **开发 Worker 交付标准**：只改任务包授权范围内的文件；跑通本包定向核心单测与类型检查即立刻回报 Lead，**不把时间耗在全仓慢速回归或细枝末节测试上**。
2. **Lead 汇总与并行双轨复测**：
   - Lead 合并验收本里程碑所有并行包 → 部署 PSB 测试服（仅 `mekabot-test`）或打出桌面验证包；
   - **立即通知用户人工复测**（附清晰的产品级验收步骤与预期效果）；
   - **同一时刻启动 `reviewer` / `reviewer-2` 在后台并行执行**：代码质量审查、架构/安全/迁移门禁检查、跨引擎一致性核查与全量相关测试；
   - 后台发现的问题与用户人工复测反馈统一汇入下一次迭代修复，绝不空等阻塞。

---

## 4. 主计划与增量需求台账（Requirement & CR Ledger）

> 所有主计划需求与后续新增/变更需求统一登记于此，由 Lead 持续维护，确保零遗漏、不打乱当前里程碑闭环。

| 编号 | 来源 | 需求摘要 | 归属里程碑 | 状态 |
| --- | --- | --- | --- | --- |
| `REQ-01` | 主计划 | 取消独立本地初检，改为「审查 → 修改 → 复查」独立新会话循环，通过后再更新提交单 | M1 / M4 | `已定稿` |
| `REQ-02` | 主计划 | PSB 唯一状态大脑，本地自动化仅按状态分派动作，工具与会话每步均有 PSB 状态更新 | M1 / M4 | `已定稿` |
| `REQ-03` | 主计划 | 分层状态机（上层 4 阶段 × 子状态机）+ 独立分级阻塞条件清单 + 版本化定义与废弃映射（应对增/删/改） | M1 / M2 | `已定稿` |
| `REQ-04` | 主计划 | 缺评审人不阻塞 AI 自动审查，仅阻塞后续人工终审；低风险免审全程畅通 | M1 / M2 | `已定稿` |
| `REQ-05` | 主计划 | 自动化调度内建于 CindyMeka 主程序（复用底层通用底座），插件瘦身为薄看板 | M2 / M4 / M5 | `已定稿` |
| `REQ-06` | 主计划 | 统一基于热母版派生临时隔离工作区（含 Git + P4 全部仓库），本单可写 + 同 Jira 其他未合并提交只读上下文 | M2 / M3 | `已定稿` |
| `REQ-07` | 主计划 | Git 与 P4 同等身份、首期齐头并进；复查通过后复用统一提交流程 `meka_git`/`meka_p4`（方式 B）更新提交单，防覆盖/防撞锁/防重入作为固有护栏固化于统一提交与同步链路 | M3 / M4 | `已定稿` |
| `REQ-08` | 主计划 | 跨引擎（Claude/Codex/Pi/ACP）统一远端收尾上报通道 + 外层调度器 4 路终态兜底 | M4 | `已定稿` |
| `REQ-09` | 主计划 | 经办人自动化就绪态心跳上报 + 网页策略配置页 + 网页/看板全量服务端驱动流程图 | M1 / M2 / M5 | `已定稿` |
| `CR-001` | 2026-12-16 对齐 | 方式 B。复查通过后用单据限定授权调用 CindyMeka `meka_git` / `meka_p4` 统一提交流程更新原单 | M3 / M4 | `受控更新已实现，随 WP4.5 端到端验收` |
| `CR-002` | 2026-12-16 M1 复测 | 沿用原完整流程图的单画布、四列阶段标题、节点、决策分支、底部紧急与中止通道及默认全图适配。画布内容切换为新版审查、修改、复查、更新、人工终审与合入 | M1 | `已定型并部署测试服` |
| `CR-003` | 2026-12-16 架构收敛 | 具体动作、状态与出口驱动唯一执行图。上层四阶段为节点归属投影，用于列表、详情和完整图分组 | M1 / M4 | `规格与服务端投影已落地` |
| `CR-004` | 2026-12-16 M2 启动 | 新单默认指派提交人为 AI 审查经办人，`meka-workspace` 移除独立本地初检触发。桌面宿主的旧计划退役和兼容见 WP5.2 | M2 / M5 | `建单、插件触发切换及宿主退役已完成` |
| `CR-005` | 2026-12-16 新增需求 | PSB 使用独立飞书机器人包。网页提供机器人配置、真实调用开关和执行记录，停用旧提审飞书通知以避免双发。后续演进见 CR-010、CR-011、CR-017 | M2.5（独立并行线） | `已部署测试服` |
| `CR-006` | 2026-12-16 新增需求 | 将「自动提审」更名为「提交工作流」，并将「提交工作流」「通用配置」两个子页面统一移动至「项目管理」菜单下（保留旧路径兼容跳转） | M2.5（独立并行线） | `已部署测试服` |
| `CR-007` | 2026-12-16 新增需求 | 基于提交单数据变化驱动的飞书消息推送规则引擎（多条件 AND、支持多人、按规则/人/指纹去重 + 状态重置接口、强制附 PSB 提交单地址、流程图点击节点可查看关联推送规则）；首期共 6 条已确认规则（1.提交人已解析且缺必要信息推提交人 2.指定评审人推对应评审人 3.单据已合并且提交人存在推提交人 4.单据已终止/关闭且提交人存在推提交人 5.转入程序介入且已指派程序负责人推负责人 6.单据长时间停在等待就绪推经办人开启自动化） | M2.5（独立并行线） | `已部署测试服` |
| `CR-008` | 2026-12-16 流程图定型 | 彻底删除「新版分层流程(v2) / 历史旧版全图(v1)」切换及独立 V2 组件，直接在原旧版完整流程图基础上保留全部既有高级交互（拖拽、缩放、标记、轨迹高亮、详情面板），仅将画布内的节点与连线内容替换为新版 4 阶段工作流 | M2 | `已完成` |
| `CR-009` | 2026-12-16 M2 客户端复测 | 「设置 → Meka 助理 → AI 自动审查」和 Meka 工作区插件详情共用原生模型选择器与同一份模型偏好，包含思考强度。变更即时同步并触发就绪更新 | M2 | `已完成并同步桌面开发版` |
| `CR-010` | 2026-12-16 飞书配置复测 | 独立机器人配置页左对齐、使用全宽。初版移除「发送测试消息」入口，以全局「覆写测试邮箱」重定向机器人投递，并在正文顶部注记原目标邮箱。发送入口后由 CR-017 以管理员测试通道恢复 | M2.5 | `配置与覆写规则已部署测试服` |
| `CR-011` | 2026-12-16 飞书记录复测 | 执行记录统一为通用机器人记录，展示时间、来源模块、消息内容、收件人和结果。记录界面移除「演练 / 实发」分类与提审业务专属字段 | M2.5 | `已部署测试服` |
| `CR-012` | 2026-12-16 导航调整 | 将「远程项目」归入「远程工作区」菜单组，旧顶层路由兼容跳转 | M5 | `已部署测试服` |
| `CR-013` | 2026-12-16 客户端复测 | CindyMeka 托管供应商、模型组、BYOK / xd / OAuth 来源、自有设备 ACP、跟随辅助模型共用执行目标准入。选择、保存、就绪和调度使用同一策略，Host 保存装配可脱离 Electron。PSB 执行阶段排除 OAuth 等不可达候选，混合模型组仍可选用符合条件的后续候选 | M2 / M4 | `客户端与 Host 复核通过，四引擎端到端随 WP4.5 验收` |
| `CR-014` | 2026-12-16 看板连接诊断 | `meka-workspace` 全部请求统一纳入有界并发调度，避免触发宿主上限后误报连接失败。宿主 `networkSlot` 对 HTTP、WebSocket 和媒体限流记录脱敏诊断 | M5 | `插件修复已同步测试环境，宿主日志通过定向验证` |
| `CR-015` | 2026-12-16 提审入口对齐 | 移除会话顶栏「手动提交」，永久屏蔽旧插件顶栏贡献。统一从插件「发起提审」打开原生弹窗，按当前活跃主会话选择本地、远程或共享协作协助提交路线，切换账号时隔离会话上下文 | M5 | `桌面与 Host 复核通过，已同步测试环境` |
| `CR-016` | 2026-12-16 看板复测 | Meka 看板滚动条常显，流程图右侧增加由服务端驱动的「转派」通道，复用宿主原生选人并联动飞书通知。统一 `in_emergency` 介入态，隐藏重复入口，清理旧初检文案。介入命名后续按 CR-036 收口 | M2.5 / M5 | `核心交互已同步测试环境` |
| `CR-017` | 2026-12-16 飞书联调 | 配置页恢复管理员「测试通道」发送测试消息。测试通道遵循全局真实调用开关、收件邮箱覆写和原目标邮箱注记规则 | M2.5 | `测试服实测成功` |
| `CR-018` | 2026-12-16 三仓错误扫雷 | PSB 服务端和网页端、Meka 插件、CindyMeka 客户端及 Host 保留失败环节、错误码、HTTP 状态和具体原因。日志和界面脱敏凭据，消除错误泛化、静默吞错与重复句号 | M2 / M4 / M5 | `核心修复已复核并同步测试环境，最终清单随 M5 核对` |
| `CR-019` | 2026-12-16 上游丢单排查 | GitLab / P4 同步建单脱离旧云审 32 KB 文本封包，使用版本、文件清单和摘要验证。兼容 GitLab 生成文件及折叠 diff，P4 大文件采用流式摘要。上游验证失败保留具体诊断并可重试 | M3 / M5 | `实现与定向用例已落地，待回归验收` |
| `CR-020` | 2026-12-16 三仓旧机制退役 | 删除旧云审 7 个文件、`remote-review-check.ts`、旧自动提审飞书通知 3 个文件，以及旧 `localCheckRunner`、`mekaManagedAutomation` 和 `mekaLocalCheckExecutions`。移除旧云审恢复、初检硬拦截和旧文案。历史已归档单据保留被动只读展示，存量旧插件保留防崩溃兼容桩 | M4 / M5 | `三仓清理与兼容收口已完成` |
| `CR-021` | 2026-12-16 飞书回执卡片 | 规则通知与配置页「测试通道」统一使用 Feishu Card JSON 2.0。卡片依次展示来源或状态标签和单号、粗体标题、紧凑摘要、最多三个动态链接按钮（PSB、Swarm 或 MR、Jira）。按规则分色，保留测试邮箱覆写置顶注记和可读执行记录摘要。兼容性热修显式设置 `config.update_multi: true` | M2.5 / M5 | `卡片与兼容性热修已完成` |
| `CR-022` | 2026-12-16 转派与介入交互对齐 | PSB Server/Web、CindyMeka 宿主与 `meka-workspace` 共用结构化确认弹窗。转派使用中性主色，保持流程状态，默认未选且禁止转派给当前经办人，可选填最多 512 字原因并落库。主动介入使用琥珀警示色，确认后跳过剩余自动流程，按钮命名见 CR-036。动作 ID `assign_local_check` / `assign_program_intervention`（`reassign`）与 `escalate_to_program_intervention` 沿用现有契约，`force_merge` 对应「紧急放行」。保留旧宿主与旧插件的 `pick_person` 双向兼容 | M5 | `确认交互已同步` |
| `CR-023` | 2026-12-16 飞书测试卡预览 | 测试通道可根据当前请求经校验的 Host 与协议推导 PSB 公开地址。推导时遇到非法 Host 返回 HTTP 400。测试卡展示双标签、粗体工单标题、灰色小号元数据、多行正文引导、分隔线及 PSB、Swarm 或 MR、Jira 三个横向按钮。业务卡按实际链接动态展示 | M2.5 / M5 | `实现已落地` |
| `CR-024` | 2026-12-16 工作区看板配色 | `meka-workspace` 明暗双主题采用低饱和三层配色。普通等待归 `attention` / `waiting`，使用柔和暖砂色。实际故障与硬阻塞归 `error` / `blocked`，辅助提示归 `advisory`。2 px 进度条以中性色为主，避免绿红对撞。执行方胶囊、提示块采用中性微底与细标记，次操作及警示、危险按钮降低静息态权重，悬停或键盘聚焦时轻显语义色 | M5 | `实现已落地` |
| `CR-025` | 2026-12-16 投影与恢复 | v2 的 AI 运行态须有租约或真实自动化执行状态。未分配自动审查经办人的主按钮统一为「认领审查」，完成认领即回队。已绑 MR 的 MCPR 单据可恢复，启动时归一无租约的旧 `gate_checking` | M1 / M4 | `实现已落地` |
| `CR-026` | 2026-12-16 子模块监控与配置页 | `gitmodule-config.ts` 加入 `stderr` 守卫，子模块发现失败时保留现有监控。修复测试服 Git 只读包装脚本，统一 PSB 三个配置页的全宽布局 | M2 / M3 | `实现已落地` |
| `CR-027` | 2026-12-16 审查轮次定义 | `maxReviewRounds = N` 表示首审后最多 N 轮修改和复查，正常路径最多 `2N+1` 次独立会话。后续修改沿用上一轮复查意见，末轮未通过时随意见交回原自动审查经办人。用户可见轮次单调推进 `0 → 1..N` | M1 / M4 | `实现已落地` |
| `CR-028` | 2026-12-16 就绪与提审刷新 | 已认领单据保留自动审查经办人。所有看板和运行入口（`/dashboard`、`/runs`、`POST /runs` 与 `POST /runs/:runId/actions`）从第 0 秒按实时就绪分桶，消除 120 秒假进行中。宿主提供 `inspect_auto_review_readiness`、`enable_auto_review` 和 `open_auto_review_settings`，聊天直提 P4 或 Git 后秒级唤醒看板 | M2 / M4 / M5 | `实现已落地` |
| `CR-029` | 2026-12-16 看板原地配置 | `configure_auto_review` 在配置齐备时一键开启，缺配置时原地打开轻弹窗，复用 `PluginTaskPrefs` 和同一模型偏好，完成后留在看板 | M2 / M5 | `实现已落地` |
| `CR-030` | 2026-12-16 飞书集中投递治理 | 四道防线覆盖历史补录静默与基线、终态无跃迁静默、重启宽限与按人汇总冷却、30 秒短窗合并清单卡、单人滚动频控和全局突发熔断。SQLite 迁移 `103_feishu_bot_guard_policy` 保存策略和冷却记录，「飞书机器人 → 配置」开放全部守卫参数 | M2.5 / M5 | `实现已落地` |
| `CR-031` | 2026-12-16 四阶段职责显示 | PSB Server 在已知姓名时返回「AI 自动审查（姓名）」。Web 各处和插件详情、卡片独立呈现提交人、自动审查经办人、程序介入经办人、评审人，移除「检查经办人」和泛化职责名称 | M1 / M5 | `实现已落地` |
| `CR-032` | 2026-12-16 认领查询与调度诊断 | 修复生产 `/automation/claimable` 引用不存在的 `r.owner_email` 导致 HTTP 500，核查全仓同类 SQL。 `/dashboard` 与 `/runs` 直出实时 `workflowV2`。插件清理失效缓存，采用 15 秒有效期，同一 `revision` 可用实时投影覆盖。客户端调度器错误脱敏落盘，看板顶部以实时胶囊显示调度状态 | M4 / M5 | `实现已落地` |
| `CR-033` | 2026-12-16 热母版门禁与人工交接 | 就绪、领单和工作区准备统一核验节点在线状态，离线立即排除领单并展示 `warm_base_unavailable`。工作区准备暂不可用（`BASE_UNAVAILABLE`、配额已满或 HTTP 503）时释放租约，执行失败计数和人工介入状态保持原样。客户端退避 30 秒后单探针，将脱敏原因写入日志与看板顶栏。交接明细由 `workflowV2.advisoryBlockers` 和插件兜底展示，AI 暂停卡片的阶段归属见 CR-036 | M2 / M3 / M4 / M5 | `实现已落地` |
| `CR-034` | 2026-12-17 重新 AI 审查 | `local_check_failed` / `ai_review_paused` 和既有 `program_intervention` 阶段复用 `resume_local`，沿用现有 IPC。异常回退时为主按钮，主动升级后为次按钮。三端确认弹窗支持选填 512 字符原因，省略选人。确认后重置审查轮次和运行失败次数，清空旧审查与介入暂停状态，缺自动审查经办人时补为操作人并完整审计。保留活跃租约、入库回执、未绑 MR 的 MCPR 拦截。热母版节点全平台可见，排除本机占位和已吊销节点 | M2 / M4 / M5 | `实现已落地` |
| `CR-035` | 2026-12-17 飞书审查周期通知 | 规则目录 6 → 8。`run_json.aiReviewCycle` 保存 `active`、`finished`、`superseded`，沿用现有数据库结构。上游变更、人工介入或重启使旧周期失效。`ai_review_started` 在首次进入周期时通知，`ai_review_finished` 覆盖通过转终审、AI 失败或受阻、超轮次暂停回退和跳过后直接合并。取消（`cancelled`）由规则 4 `run_closed_to_submitter` 通知，主动程序介入（`emergencyEscalation`）由规则 5 `program_intervention_assigned` 通知，结束规则排除这两类事件以避免重复发卡。内部修改和复查不重复触发。提交人和自动审查经办人按 `cycle:<cycleId>:<normalizedLowercaseEmail>` 去重，同一人每条规则仅收到一次 | M2.5 / M4 / M5 | `周期规则与专项通知分工已复审确认` |
| `CR-036` | 2026-12-17 权威流程与介入语义 | 流程先改 `@psb/shared` 权威模型、生成文档 `docs/cindy-meka-auto-review-workflow.md` 与 Web 完整流程图 `AutoReviewWorkflowGuide.tsx`，再对齐服务端、飞书、网页与插件。阶段 2 的 `ai_review_paused`（待经办人处理）映射 `local_check_failed` / `paused_local_limit`，无需 DB 迁移。9 类 AI 异常释放租约、退出领单队列并带脱敏原因退回原自动审查经办人。`local_check_failed` / `ai_review_paused` 单据转派（`assign_local_check`）仅变更自动审查经办人，维持暂停且不回队，由新经办人查看原因后显式选择「重新 AI 审查」或「程序介入」。常规终审归「人工介入与终审」，主动升级归「程序介入」，原「申请介入」按钮更名。PSB、CindyMeka 13 语种和插件统一职责称谓，保留 `program_intervention` / `escalate_to_program_intervention` 等线协议 ID，修正 3 处历史倒置展示 | M1 / M4 / M5 | `模型与交互已落地` |
| `CR-037` | 2026-12-17 提交工作区级飞书推送 | 「项目管理 → 通用配置」沿用「远程工作区 → 通用配置」的顶部下划线页签。默认「审查配置」（`/project-management/settings`）包含原有四块配置，「推送配置」（`/project-management/settings/push`）管理提交工作区开关 `auto_review_policies.notifications.feishuPushEnabled`，默认 `false`，无需 DB 迁移，独立于飞书全局真实调用总控和管理员测试通道。生产推送读取最新策略，关闭时静默拦截实时、巡检和短窗通知，仅记录 `handled` 基线，执行记录与熔断计数均保持原样。由关闭转为开启时，同一 SQLite 事务更新开关、为该工作区全部非终态存量单据写入基线并清理残留短窗队列，失败则回滚开关，避免升级或开启时补推存量单据 | M2.5 / M5 | `配置与推送门禁已落地` |
