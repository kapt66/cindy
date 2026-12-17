# 分层状态机 AI 自动审查工作流架构设计（总方案）

> **文档编号**：`13-hierarchical-auto-review-workflow-design`
>
> **状态**：架构定稿，已同步 CR-001～CR-037。交付和验收状态见配套执行计划。
>
> **配套执行计划**：[14-hierarchical-auto-review-execution-plan.md](./14-hierarchical-auto-review-execution-plan.md)
>
> **适用仓库**
>
> - CindyMeka 客户端仓（`meka/main`）
> - Meka 插件仓（`cindy-meka-plugins`）
> - PSB 服务端与 Web 仓（`project_steward_bot`，仅部署测试服 `https://mekabot-test.meka.pawdy.fun/`，严禁触碰正式环境）

---

## 1. 设计目标与已锁定核心决策

把现有割裂的「本地初检（0/3）+ 等待关联就绪 + 云端合并审查（0/3）」双循环体系，重构为**面向长期演进的分层状态机（HSM）自动审查闭环**：

1. **统一为「首审 → 修改 → 复查」**。先进行一次独立首审，发现可修问题后最多进行 `maxReviewRounds` 轮修改与复查。默认 2 轮，对应最多 5 次正常路径下的独立会话。各会话回写 PSB 状态，复查通过后再更新原单并进入终审或合入。
2. **PSB 唯一状态大脑 + 本地无状态执行器**：所有状态流转、轮次裁决、锁管理、规则与阻塞门槛全部收口在 PSB；CindyMeka 本地只按 PSB 当前状态分派单步原子动作并回传客观事实。
3. **单一具体节点图 + 大阶段只读归属投影（四维正交模型）**：运行时只有一份真实状态——由**具体行为/状态节点（带确定性多入口/多出口连线）**构成的单一执行图；每个具体节点显式声明其确定归属的「上层大阶段（`phaseId`）」。**上层大阶段不再是另一套需同步维护的状态机，而是由当前具体节点自动派生/汇总出的辅助分类视图**：PSB 主列表与详情顶部展示极简的大阶段概览，完整流程图以全部具体细节节点（多入口/多出口蓝图连线）为核心、大阶段作柔和辅助分类与下钻分组。配合独立分级阻塞条件清单、不可变步骤流水与版本化废弃映射，增删改节点或重分大阶段均零破坏。
4. **本地自动化调度内建于 CindyMeka 主程序**：复用 CindyMeka 底层通用会话/远端连接/工具注入底座（顺手补强远端工作区挂载与硬超时中止），将业务调度、配置、心跳与异常兜底内建于桌面主进程；`meka-workspace` 瘦身为纯薄展示看板与发起入口。
5. **统一隔离工作环境（Warm Base 热母版临时分身）**：不拆 Git/P4 两套环境，统一基于 PSB 热母版（A/B 双槽）通过 Linux 无头 `bwrap` OverlayFS 沙箱派生 `ephemeral` 临时隔离工作区（同一分身内天然包含项目所需 Git 主仓/子仓/子模块与 P4 仓库）；目标提交可写，同 Jira 其他未合并提交只读隔离挂载。
6. **跨引擎统一远端收尾上报**：采用 **PSB 无状态 Streamable-HTTP MCP 端点**（签发绑定单次尝试的短时受限令牌）+ **外层客户端调度器 4 路终态兜底**，确保 `claude-code`、`codex`、`pi`、`acp` 四大引擎 100% 对等且断线不卡单。
7. **复用统一提交流程（方式 B）+ Git/P4 首期同等齐头并进**：修改会话仅在热母版临时隔离工作区修改并自检（不提前推送）；**仅在独立复查会话通过后**，统一复用 CindyMeka 现有 `meka_git` / `meka_p4` 提交流程（通过外层调度器签发单据限定无人值守授权）将最终改动更新回原 MR / Swarm Review；基线防覆盖校验、P4 `+l` 独占锁预检与防重入标记全部作为固有护栏固化在 `meka_git` / `meka_p4` 与 PSB 同步链路中，**不另起额外回写机制**。Git 与 P4 首期同步交付、同等身份。
8. **权威模型与完整流程图先行（CR-036）**。流程变更先更新 `@psb/shared` 的权威模型、生成文档 `docs/cindy-meka-auto-review-workflow.md` 和 Web `AutoReviewWorkflowGuide.tsx` 的完整流程图，再对齐 PSB 服务端、飞书规则、Web 与插件的状态、动作和文案。

---

## 2. 分层状态机（HSM）与四维正交数据模型

### 2.1 四维正交数据建模

| 维度 | 存储与边界 | 核心内容 | 演进优势 |
| --- | --- | --- | --- |
| **1. 版本化流程定义** | PSB Shared 注册表 + `GET /api/auto-review/workflow-spec` | 冻结 `v1`（原 15 阶段 + 14 别名，保持既有文档与生成列门禁零破坏）；新增 `v2` 定义：4 个上层阶段、阶段边、每阶段独立子状态机（`main` / `exception` 双轨）、结构化阻塞目录、`deprecatedStageMap`（100% 映射 29 个历史/现状阶段） | 增删改上下层流程只发新版本并维护废弃映射，历史单原样还原，在途单平滑迁入 |
| **2. 执行节点与阶段归属** | 单据快照（`workflowVersion`, `phaseId`, `substateId`, `ownerKind`, `activeLease`） | 具体节点和确定性出口构成唯一执行图。按当前节点投影为 `intake`（提交建单）、`ai_review`（AI 自动审查与修复）、`human_gate`（人工介入与终审）、`merge_finish`（合并入库）四个阶段 | 列表、详情和完整流程图共用节点归属与进度 |
| **3. 独立分级阻塞条件清单** | `activeBlockers[]`（实时按规则评估，不混入主状态枚举） | 每条包含：`code`、`label`、`severity`（`blocking` / `advisory`）、`blocksPhase`（阻塞门槛阶段）、`ownerHint`、`remediation`、`resolvedAt` | 新增“合入前必须过 CI”“必须绑测试单”等规则零改状态机，只加一条条件规则 |
| **4. 不可变步骤流水** | 追加事件表（`auto_review_audit_events` + `auto_review_transition_events` + `attempts`） | 每次环境准备、每次独立审查/修改会话（会话引用、结论、问题清单、摘要）、每次回写、条件补齐、上游对账与版本迁移 | 主单快照保持轻量极速；完整审计、复盘与 AI 修复率统计零负担 |

### 2.2 四阶段主流程示意（`v2`）

PSB 网页在原有单画布上渲染新版节点与连线。四列阶段标题保留，默认适配全图，拖拽、缩放、标记、轨迹高亮、节点详情和底部紧急与中止通道沿用原交互。历史 v1 由服务端映射到当前画布。以下为主路径示意，节点、阻塞项和动作以 PSB 下发的版本化规格及单据状态为准。

```mermaid
flowchart LR
    subgraph P1 ["阶段 1：提交建单 (intake)"]
        I1["同步纳管中\n(syncing)"]
        I2["待补全基础信息\n(missing_required_info)"]
        I3["建单就绪\n(intake_ready)"]
        I1 --> I2
        I1 --> I3
        I2 -->|"补齐阻塞项"| I3
    end

    subgraph P2 ["阶段 2：AI 自动审查与修复 (ai_review)"]
        A0["等待就绪\n(awaiting_automation)"]
        A1["待审查\n(pending_review)"]
        A2["AI 审查中\n(ai_reviewing)"]
        A3["待修改\n(pending_fix)"]
        A4["AI 修改中\n(ai_fixing)"]
        A5["回写提交单中\n(updating_submission)"]
        A6["审查通过\n(review_passed)"]
        A7["待经办人处理\n(ai_review_paused)"]

        A0 -->|"自动审查经办人和自动化就绪"| A1
        A1 -->|"认领本次审查"| A2
        A2 -->|"中断/锁超时（不扣轮次）"| A1
        A2 -->|"可修问题且还有修改复查轮次"| A3
        A3 -->|"认领"| A4
        A4 -->|"中断/锁超时"| A3
        A4 -->|"修改完成 · 下一次会话复查"| A1
        A2 -->|"通过且有修改"| A5
        A5 -->|"回写成功"| A6
        A2 -->|"通过且无修改"| A6
        A0 -->|"确认条件无法就绪"| A7
        A1 -->|"无法开始审查或已达轮次上限"| A7
        A2 -->|"审查失败、受阻或末轮未通过"| A7
        A4 -->|"修改失败或受阻"| A7
        A5 -->|"回写失败、受阻或基线漂移"| A7
        A7 -->|"重新 AI 审查 / 修改并重新提审"| A1
    end

    subgraph P3 ["阶段 3：人工介入与终审 (human_gate)"]
        H1["待指派人工介入经办人或评审人\n(awaiting_assignee)"]
        H2["待人工处理\n(human_reviewing)"]
        H3["程序介入\n(in_emergency)"]
        H1 -->|"认领/指派"| H2
    end

    subgraph P4 ["阶段 4：合并入库 (merge_finish)"]
        M1["自动合并中\n(auto_merging)"]
        M2["合并失败\n(merge_failed)"]
        M3(["已完成\n(completed)"])
        M4(["已中止\n(cancelled)"])
        M1 -->|"成功"| M3
        M1 -->|"失败"| M2
        M2 -->|"重试"| M1
        M2 -->|"确认已入库"| M3
    end

    I3 -->|"启用 AI 审查"| A1
    I3 -->|"有 AI 阻塞项"| A0
    I3 -->|"未启用 AI 审查"| H1
    A0 -->|"人工跳过 AI"| H1
    A7 -->|"主动选择程序介入"| H3
    A6 -->|"低风险且自动合并"| M1
    A6 -->|"高风险/未开自动合并"| H1
    H2 -->|"人工放行"| M1
    H3 -->|"人工放行"| M1
    H2 -->|"重新 AI 审查 / 更新提审"| A1
    H3 -->|"重新 AI 审查 / 更新提审"| A1
    H2 -->|"确认已手动入库"| M3
    M2 -->|"多次失败"| H1
    M2 -->|"修复重提"| A1
```

### 2.3 首审与修改复查轮次（CR-027）

- 项目级 `maxReviewRounds = N` 只计算「修改 → 复查」轮次，默认 2。首审单独进行，正常路径最多 `2N+1` 次独立会话。例如 `N=2` 时，首审、第一轮修改、第一轮复查、第二轮修改、第二轮复查共 5 次。
- 第一次修改消费首审意见，后续修改复用上一轮复查意见。末轮复查仍未通过时，PSB 将摘要及未解决问题随单交回原自动审查经办人，作为附加交接条件。
- 用户可见轮次从首审的 0 单调推进到 1～N。认领、状态刷新和重试时沿用同一轮次投影。网络、沙箱及租约故障由独立的技术失败计数处理。

### 2.4 分级阻塞条件清单（`blockerCatalog`）

| 条件编码 | 含义 | 默认阻塞门槛（可按项目策略覆盖） | 实际行为 |
| --- | --- | --- | --- |
| `workspace_unresolved` | 仓库/工作区无法定位 | `intake`（阻塞进入 AI 审查） | 停在 `intake · missing_required_info`，等待补齐归属 |
| `warm_base_unavailable` | 热母版未配置、未就绪，或承载节点离线 | `ai_review`（阻塞 AI 执行） | 停在 `ai_review · awaiting_automation`。离线立即排除领单，看板显示具体阻塞项 |
| `assignee_missing` | 缺少自动审查经办人（含外部待认领） | `ai_review`（阻塞 AI 执行） | 展示「认领审查」。认领或指派后按实时自动化就绪状态入队 |
| `automation_not_ready` | 自动审查经办人的设备离线、自动化未启用或执行条件不具备 | `ai_review`（阻塞 AI 执行） | 停在 `ai_review · awaiting_automation`。心跳就绪或转派后重新评估 |
| `jira_missing` | 缺少唯一关联 Jira 单号 | `none`（默认仅提醒，可配阻塞 `intake` 或 `merge_finish`） | 默认照常审当前单（不拉同 Jira 其他提交），界面显著提示补绑 |
| `reviewers_missing` | 缺少评审人或账号未映射 | **`human_gate`（仅阻塞人工终审）** | **不阻塞 AI 审查！** 正常跑完 AI 审查与修改；若低风险自动合入则全程畅通，仅在需人工终审时落入 `human_gate · awaiting_assignee` |
| `exclusive_p4_lock` | P4 文件被他人/原开发者 `+l` 独占锁持有 | `ai_review`（仅降级自动修改与回写） | 允许审查并输出修改建议。锁导致自动修改或回写受阻时，交回原自动审查经办人 |
| `upstream_drift` | 审查/修改期间上游提交单被人工更新 | `ai_review`（中断当前回写） | 拒绝覆盖。已登记的上游变更新开审查周期，当前回写因基线漂移失败时退回原自动审查经办人 |
| `related_merge_pending` | 同 Jira 强耦合关联单尚未就绪（可选策略） | `merge_finish`（仅阻塞合入，不阻塞审查） | 保留现有 `auto_review_joint_groups` 跨仓有序合入与防半成品能力 |

### 2.5 认领、实时就绪与恢复（CR-025、CR-028、CR-032、CR-033）

- v2 投影只在有租约或真实自动化执行状态时显示 AI `running`。启动迁移把无租约的旧 `gate_checking` 记录归一到可恢复的队列状态。已绑定 MR 的 MCPR 单据沿用原绑定进入恢复通道。
- 未分配自动审查经办人的单据以「认领审查」为主操作。认领一次写入经办人并回到待审队列，之后的展示依据实时就绪状态。已认领的单据保留当前经办人。
- `GET /dashboard`、`GET /runs` 和 `POST /runs`、`POST /runs/:runId/actions` 从第 0 秒按实时就绪分桶，消除旧的 120 秒假进行中窗口。看板和列表直接消费 PSB 返回的实时 `workflowV2`。
- 热母版就绪评估、可领单查询和工作区准备均要求承载节点在线。已经就绪的母版在节点离线后立即退出可领单范围，若节点在认领后掉线，工作区准备仍会拦截。

### 2.6 自动审查暂停、重新审查与介入（CR-034、CR-036）

阶段 2 的「待经办人处理」是独立子态 `ai_review_paused`，通过既有 `local_check_failed` 和 `paused_local_limit` 投影，沿用现有数据库结构。审查、修复、回写、超时和超轮次等 9 类 AI 执行异常统一释放租约、退出领单队列、保留脱敏原因并交回原自动审查经办人。点击「程序介入」才会主动升级。

`local_check_failed` / `ai_review_paused` 单据执行「转派」（`assign_local_check`）时，仅变更自动审查经办人，保持暂停态和暂停原因，继续排除在领单队列之外。新经办人查看原因后，再显式选择「重新 AI 审查」或「程序介入」。

「重新 AI 审查」在 `local_check_failed`、`ai_review_paused` 和既有 `program_intervention` 场景复用 `resume_local`，沿用现有 IPC。异常回退时为主按钮，主动升级后为次按钮。PSB Web、CindyMeka 宿主和 `meka-workspace` 共用确认结构，原因选填且最多 512 字符，弹窗省略选人字段。

确认后归零审查轮次与运行失败次数，清空旧审查和介入暂停状态，缺少自动审查经办人时补登记为操作人，并写入完整审计。活跃租约、已有入库回执、未绑定 MR 的 MCPR 单据继续拦截重启。

---

## 3. 统一隔离工作环境：PSB 热母版（Warm Base）+ 无头 `bwrap` OverlayFS 沙箱

热母版承载节点为平台全员可见资源。节点目录排除保留的本机占位节点与已吊销节点（CR-034）。

### 3.1 为什么用无头 `bwrap` OverlayFS 沙箱

实勘确认：`remote_workspaces` 中 `ephemeral=1` 的行指向共享只读热母版槽 `<root>/.psb-bases/<slug>/slot-{a|b}`，此前 `assertRemoteWorkspaceHostWriteAllowed` 封堵了全部宿主机写与 Agent 隧道。采用**无头 `bwrap` OverlayFS 沙箱**（复用现有 `isolation/sandbox.ts` 的 `--overlay-src <slotPath> --overlay <upper> <work> <slotPath>`，剥离 Xvfb/XFCE/Unity）：
- **零拷贝秒级启动**：不复制十几 GB 仓库与热母版；
- **Git + P4 天然一体**：同一热母版同时包含项目 Git 主仓/nested 仓/子模块与 P4 仓库，首期同步平等支持；
- **内核级只读上下文**：通过 `--ro-bind <ctxHostDir> <workspacePath>/.psb-review-context` 物理保证 AI 绝不可能改动同 Jira 其他未合并提交；
- **零污染瞬时清理**：结束直接 `rm -rf <stateDir>/headless-review/<runId>-<attempt>`，绝不污染热母版槽。

### 3.2 4 处已定位的必解工程缺口

1. **热母版补齐 Git Submodules 初始化**：在 `base-refresh.ts` 及审查准备阶段调用 `initGitSubmodules`。
2. **补齐 Perforce 临时 client 彻底回收（`p4 client -d`）**：为临时分身生成 `psb_eph_<shortId>` 后，在释放与异常回收时强制执行 `p4 -c <eph> revert -k //...` + 清临时 CL + `p4 client -d <eph>`；若节点离线则记入待回收队列待重连补删。
3. **独立有界并发 `ephemeral_review` 通道 + 独立并发配额**：不占用现有 B 通道 `user` 单槽队列（上限仅 4），在 `remote-client` 新增按 `runId` 隔离的有界并发 lane（可配并发数）并在 `createEphemeral` 层施加独立并发配额检查。
4. **自动 TTL 回收定时器（`EphemeralWorkspaceRecycleClock`）**：
   - 迁移给 `remote_workspaces` 增加 `expires_at`（**epoch 毫秒，严格与 `auto_review_run_leases.expires_at` 的 epoch 秒区分**）、`last_activity_at`、`purpose`（`'interactive'|'auto_review'`）、`owner_run_id` 及部分索引 `WHERE ephemeral = 1`；
   - 每 60s 扫描过期临时分身，执行四重防误删判定（无活跃 `auto_review_run_leases` 且非回写/合入临界态、无运行中 release 任务、无活跃串流/输出中 Agent 会话、离线则挂起 `p4 client -d` 队列）后调用 `RemoteWorkspaceReleaseService.release`。

### 3.3 同一分身内「目标可写 + 同 Jira 其他未合并提交只读上下文」机制

- **聚合源（PSB 新增统一查询）**：新增 `GET /api/auto-review/issues/:projectKey/:jiraKey/unmerged-context`，聚合 `auto_review_runs`（非终态）+ `submissions`/`submission_artifacts` + `p4_hub_reviews`（为其 `issue_key` 补索引），返回目标提交与全部同 Jira 未合并 GitLab MR / Swarm CL 清单及版本基线。
- **目标提交检出（可写）**：
  - **Git**：物化一次性 SSH 凭证 → `git fetch --no-tags -- origin <sourceBranch>`（或 `refs/merge-requests/<iid>/head`）→ 强校验 `FETCH_HEAD^{commit} === expectedHeadSha` → `git checkout -B <sourceBranch> <expectedHeadSha>` → `initGitSubmodules`；
  - **P4**：初始化 `psb_eph_<shortId>` + `p4 flush @<seed>` → 按 Shelf 文件基准版本 `p4 -c <eph> sync <depotFile>#<baseRev>` → 预检 `exclusiveOpens()`（命中 `+l` 独占锁记 `exclusive_p4_lock` 降级）→ 建服务账号临时 CL `<newCl>` → `p4 -c <eph> unshelve -s <shelfCl> -c <newCl>` → `p4 resolve -n`。
- **同 Jira 其他未合并提交导出（只读 `.psb-review-context/`）**：
  - 先写 `.git/info/exclude` 与 `P4IGNORE` 排除 `.psb-review-context/`，沙箱内以 `--ro-bind` 只读挂载；
  - **其他 Git MR**：直接 `git fetch` 到对象库（不碰工作树）→ `git archive <otherHeadSha> | tar -x` + `git diff <baseSha>...<otherHeadSha> > diff.patch` 导出（跨仓未含在热母版内则在沙箱外临时 bare 仓浅拉导出）；
  - **其他 P4 Shelf**：严禁 `unshelve`，统一 `p4 describe -S -du <otherShelfCl> > diff.patch` + 对非删除文件 `p4 print -q -o <file> <depotFile>@=<otherShelfCl>`。

---

## 4. 复查通过后复用统一提交流程（`meka_git` / `meka_p4`）更新提交单（方式 B）

**核心原则：零新增独立回写体系，100% 复用 CindyMeka 现有 `meka_git` / `meka_p4` 统一提交流程。**
- **时机锁定（方式 B）**：修改会话只在热母版临时隔离工作区修改并验证，不提前推送；仅当独立复查会话判定**审查通过**且本轮存在 AI 代码修改时，由自动化调度器签发**单据限定无人值守授权令牌**（替代人工弹窗确认，仅限当前已登记 PSB 单与隔离工作区，绝不越权），通过统一的 `meka_git`（追加提交到原 MR）或 `meka_p4`（`updateReviewId` 更新原 Swarm Review）完成更新。
- **固有安全护栏（直接固化进 `meka_git` / `meka_p4` 与 PSB 同步，人工与自动化共用）**：

### 4.1 `meka_git` 固有护栏：原 MR 分支 CAS 快进追加 + 防重入双保险

1. **前置核验**：核对目标 MR 仍为 `opened`、非 fork MR 且 `mr.sha === expectedHeadSha`（启动锁定基线）。
2. **受控快进提交**：基于 `expectedHeadSha` 构造严格快进 commit（验证 `newHeadSha^ === expectedHeadSha` 且改动非空），附加防重入 trailer `Meka-Auto-Review-Writeback: <runId>:<writebackId>`。
3. **先登记再推送**：把 `{ headSha: newHeadSha, expectedHeadSha, writebackId }` 预登记至 `run_json.upstreamIngest.writebackCommits`。
4. **CAS 原子推送**：推前 `git ls-remote` 校验（已等于 `newHeadSha` 幂等成功；不等于 `expectedHeadSha` 立即 `409 MR_HEAD_DIVERGED` 拒绝覆盖）→ 执行 `git push --porcelain --no-verify --force-with-lease=refs/heads/<sourceBranch>:<expectedHeadSha> -- <remote> <newHeadSha>:refs/heads/<sourceBranch>` → 推后复核。
5. **`auto-review-ingest` 防重入双保险**：同时校验 `commitSha` 命中预登记 `writebackCommits` **且** trailer 匹配 `<runId>:<writebackId>`（防止手工抄 trailer 绕审），命中时仅平滑推进 `revision`/`headSha`/`verifiedSnapshotRevision`，绝不重触发审查死循环。

### 4.2 `meka_p4` 固有护栏：远端临时工作区 `updateReviewId` 安全更新 + 防重入 + `+l` 独占锁预检

1. **锁冲突前置兜底**：启动修改前调 `exclusiveOpens()`，若目标文件被 `+l` 独占打开，降级为只输出审查意见与建议补丁，不强行回写。
2. **复用 `meka_p4` 远端临时工作区更新既有 Review**：在热母版临时分身 `psb_eph_<shortId>` 内建服务账号临时 pending CL `<newCl>` → `p4 reconcile -e -a -d -c <newCl>` → `p4 shelve -f -c <newCl>` → 立即 `p4 revert -c <newCl> //...` 释放打开锁。
3. **持锁核验并追加版本**：在 `auto_review_run_leases` 串行保护下，复核 `getReviewV11` 的 `pending === true`、`versions.length === expectedVersion`、`versions.at(-1).change === expectedChange` 与文件摘要清单 100% 一致；通过后调 `swarm.addChangeToReview(reviewId, { change: newCl, mode: 'replace' })` 追加为该 Review 新版本（不碰原开发者本机 pending CL，历史版本可回滚）。
4. **防重入与清理**：立即读取最新 `versions.at(-1)` 算出 `writebackRevision` 预登记至 `upstreamIngest.writebackRevisions` 并推进 `shelfRevision`（`ingestTarget` 命中且 `latest.user === swarmServiceUser` 不重触发审查），随后清理 `<newCl>` 与 `psb_eph_<shortId>`。

### 4.3 上游同步建单验证（CR-019）

GitLab 和 P4 同步以提交版本、文件清单和内容摘要验证可审核的上游快照。旧云审使用的 32 KB 文本封包限制从建单及更新路径退场。工作区准备和审查阶段按需读取实际内容。

- GitLab 允许生成文件及折叠 diff，按 MR 的目标版本核验文件身份与清单。缺少内联差异时仍可按版本读取对应内容。
- P4 按 Swarm Review 当前版本及搁置清单校验，通过流式计算摘要支持大文件。版本漂移或内容校验失败时保留具体原因供重试和对账。
- 单条、批量外部提审与快照复推沿用同一入单原则，原 MR 或 Swarm 单的身份及幂等边界贯穿同步和回写。

子模块发现按 `gitmodule-config.ts` 的退出状态、标准输出和 `stderr` 区分未配置与执行失败。发现失败时保留已有子模块监控，避免误删。测试服 Git 只读包装脚本已修复，以便使用同一发现链路验证（CR-026）。

---

## 5. 跨引擎统一远端收尾上报 + CindyMeka 客户端内建自动化调度

### 5.1 统一远端回传通道：PSB 无状态 Streamable-HTTP MCP（`POST /api/auto-review/mcp`）

- **单次短时受限令牌**：PSB 在认领/启动某步会话时签发绑定 `(runId, phase: 'review'|'fix', attemptId, leaseToken)` 的短时 Bearer Token（仅允许调用当前步骤对应的唯一工具：`meka_report_review_result` 或 `meka_report_fix_result`，单次幂等写回）。
- **无状态 JSON-RPC 2.0**：实现 MCP `2025-03-26` 的 `initialize` / `notifications/initialized` / `tools/list` / `tools/call`，单次 POST 返回 `application/json`（零 SSE 长连接反代超时风险，无需升级 `remote-client` / `cc-mgr` / `pi-manager`）。
- **4 引擎 100% 对等接线**（补平实勘发现的 4 个精确门禁）：
  1. **`claude-code`**：原生直通 `type: 'http'`，在 `allowedTools` 显式放行 `mcp__meka_auto_report__*`，避免阻断自动批准模式；
  2. **`codex`**：通过 `thread/start` 的会话级 `config` 注入 `url` 和 `http_headers`，仅对经校验的 PSB 回报服务设置 `default_tools_approval_mode: 'approve'`；
  3. **`pi`**：拆分 `shouldSkipMcprPiMcpBridge`，仅跳过本机 loopback bridge，保留外部受信任 PSB HTTP MCP 配置注入（同时允许测试环境受信任 PSB origin）；
  4. **`acp`**：在会话启动时透传受控 PSB HTTP MCP，加入 Meka 能力矩阵。自有远程设备通过既有反向 HTTP 隧道访问回报服务，桌面侧持有令牌并在会话结束时释放绑定。

### 5.2 CindyMeka 主程序三层复用架构

1. **底层通用底座补强**：复用 `Maker.createSession` + `observeHookTurn` + `PsbRemoteService`，补齐自动化会话绑定 `remoteHostId`（`psb:<sessionId>`）、单次硬超时中止（`Promise.race` + `abort + closeSession`）与按次注入 `userPrompt` + 远端 HTTP MCP 配置。
2. **中层主进程业务调度与心跳（新增常驻服务）**：
   - **就绪心跳服务**：启动、开关/引擎/鉴权变更、定时 30–60s 与退出时，向 PSB 上报 `POST /api/auto-review/automation-readiness`（`{ deviceId, online, automationEnabled, availableEngines, activeSlots, maxSlots }`）；
   - **自动化调度引擎**已挂载到桌面启动与退出生命周期。定时查 PSB 可认领单（`pending_review` / `pending_fix` / `updating_submission`），原子认领和续租，准备热母版临时分身，再启动独立会话并传入短时 MCP 令牌。正常完成、硬超时、进程崩溃、用户取消或退出均走会话收尾。PSB 缺少本次 MCP 结论时，由调度器兜底写回失败状态并释放资源。
   - **统一配置与状态管理**：内置开关、模型和思考强度、并发上限。就绪心跳与运行时从同一模型选择派生执行引擎，活跃槽位由调度器反馈。
3. **上层 `meka-workspace` 薄插件**：删除 900+ 行旧本地初检与 v1 死代码，全面消费 PSB 下发的版本化 `workflow-spec`、`workflowV2`、`activeBlockers[]` 与动态 `availableActions`（去除前端 17-action 白名单拦截与四处 stage 硬编码）。

### 5.3 五类模型来源与统一准入（CR-009、CR-013）

桌面设置与 Meka 工作区详情共享原生模型选择器和模型偏好。渲染层选择、主进程保存、就绪评估与调度执行使用同一 PSB 准入策略，零 Electron Host 复用保存校验契约。执行前重新核验实时目录、凭据、设备和会话作用域。

| 来源 | PSB 自动审查准入 |
| --- | --- |
| CindyMeka 托管供应商 | 供应商已连接、未停用且有可用 Codex 模型即可选，无需本机安装 Codex CLI |
| 模型组 | 展开合并来源，逐候选筛选。组内保留至少一个可用来源时可保存组标识，执行时按组策略选取 |
| BYOK / xd / OAuth | BYOK 与 xd 须具备可从 PSB 使用的连接与凭据。排除 OAuth 订阅、回环地址、chat-bridged Codex 和远程设备上的内置引擎 |
| 自有设备 ACP | 支持本机以及在线且开启远程使用的自有设备。排除共享设备和 ACP 宿主供应商转发组合 |
| 跟随辅助模型 | 按现有辅助模型链解析候选并逐项准入，链上没有可用来源时由心跳标记未就绪 |

### 5.4 看板就地配置与调度诊断（CR-028、CR-029、CR-032、CR-033）

- 宿主提供 `inspect_auto_review_readiness`、`enable_auto_review` 与 `open_auto_review_settings`。聊天直提 P4 或 Git 后触发看板刷新，及时展示当前审批单和就绪状态。
- 新宿主上的 `configure_auto_review` 在看板原地完成设置。配置齐备时一键开启。需要补配置时打开轻弹窗，复用 `PluginTaskPrefs` 和同一模型偏好，保存后留在看板。
- `/automation/claimable` 查询按实际数据库列读取可认领单。CR-032 修复引用不存在的 `r.owner_email` 导致的 HTTP 500，并核查同类 SQL 查询。客户端将脱敏后的调度器错误写入诊断日志，看板顶部实时状态胶囊呈现调度状态与可用的错误详情。
- 工作区准备遇到 `BASE_UNAVAILABLE`、配额已满或 HTTP 503 时，按基础设施暂不可用处理。服务端释放租约，单据留待重试，执行失败计数和人工介入状态保持原样。客户端调度器退避 30 秒，到期只发起一次探测，并在日志与看板顶栏显示脱敏后的具体原因。

---

## 6. 兼容性、迁移安全与旧机制退场红线

1. **PSB SQLite 护栏**：严禁修改 `001..098` 历史迁移；所有新增表/列以 `099_*` 起递增；绝不破坏 `073` 13 个 `NOT NULL` 生成列与 `095` `status_group` / `INDEXED BY auto_review_runs_list_counts`（阶段 1 冻结 v1 29 阶段枚举，阶段 4 如新增状态须同步迁移更新索引与查询）。
2. **历史单与接口兼容**。保持 v1 数据映射和 `GET /runs/:runId` 的 `workflow` 字段，增量输出 `workflowV2`。完整流程图与生成文档随权威 v2 模型更新。历史完结单及合并在途单（`auto_submitting`、`outcome_unknown` 或已有 `submitIdempotencyKey`）维持原状态。在途单批量迁移使用 `origin: 'migration'` 静默处理。
3. **旧机制退役（CR-020）**：
   - 三仓移除旧云审的 7 个文件、`remote-review-check.ts`、旧自动提审飞书通知的 3 个文件，以及旧 `localCheckRunner`、`mekaManagedAutomation`、`mekaLocalCheckExecutions`。旧云审恢复路径、初检硬拦截、v1 插件触发配置及相关文案同步移除。
   - 历史已归档单据仅作被动只读展示。存量旧插件由最小兼容桩返回停用状态或明确的退役提示，旧计划按账号幂等退役。
   - 当前流程继续复用 `auto_review_run_leases` 租约、`auto_review_joint_groups` 有序合入账本、`AutoReviewMergeService` / `Worker` 幂等执行器及紧急介入与中止通道。
4. **环境与数据红线**：全程仅部署与联调测试环境 `mekabot-test.meka.pawdy.fun`，Jira 仅通过 PSB 只读查询，绝不写 Jira，绝不碰正式环境。

## 7. 产品入口、通知与诊断

### 7.1 独立飞书机器人与数据变化推送（CR-005、CR-007、CR-010、CR-011、CR-017、CR-021、CR-023、CR-030、CR-035）

PSB 负责把提交单的数据变化转换为通知意图。规则支持多条件同时满足、多人收件、按规则／收件人／变化指纹去重与状态重置。通知附提交单地址，流程图节点可查看关联规则。首批规则覆盖信息待补齐、评审人指派、合并、关闭、程序介入或转派、等待就绪超时。

规则目录由 6 条扩至 8 条。每个 AI 审查周期在 `run_json.aiReviewCycle` 保存 `active`、`finished` 或 `superseded`，沿用现有数据库结构。修改与复查属于当前周期。上游变更、人工介入、重新审查等使旧周期失效，下一次启动使用新周期标识。

- 「已进入 AI 自动审查」（`ai_review_started`）只在从非审查状态首次进入当前周期时触发。
- 「AI 自动审查结束」（`ai_review_finished`）覆盖闭环自然结束的情形，包括通过后进入终审、AI 失败或受阻、超轮次后暂停回退，以及跳过后直接合并。周期内的修改和复查不重复触发。

取消（`cancelled`）由规则 4 `run_closed_to_submitter` 专项通知，主动发起程序介入（`emergencyEscalation`）由规则 5 `program_intervention_assigned` 专项通知。`ai_review_finished` 排除这两类事件，避免同一次用户动作投递两张卡片。

两条周期规则均通知提交人与自动审查经办人，各按 `cycle:<cycleId>:<normalizedLowercaseEmail>` 去重。同一邮箱兼任两种角色时，每条规则只投递一次。

独立飞书包负责真实调用开关、投递、测试邮箱覆写和执行记录。配置页左对齐、使用全宽。覆写生效时，实际发送至测试邮箱，消息正文顶部注记原目标邮箱。管理员「测试通道」通过同一投递链发测试消息。通用执行记录统一展示时间、来源模块、消息内容、收件人及结果。旧提审通知通道停用以避免重复投递。

规则通知和配置页「测试通道」共用 Feishu Card JSON 2.0 回执卡片，按规则分色。卡片依次展示四层内容：

1. 来源或状态标签与单号。
2. 粗体标题。
3. 紧凑摘要行。
4. 底部最多三个按钮，按可用链接显示「在 PSB 查看」「打开 Swarm」或「打开 MR」「查看 Jira」。

卡片配置显式设置 `config.update_multi: true`，兼容飞书 Card JSON 2.0 接收校验。测试邮箱覆写时，卡片顶部仍显示原目标邮箱。执行记录保存可读摘要，便于按消息内容回查投递结果。

测试通道优先使用已配置的合法 PSB 公开地址。缺少有效配置时，服务端从当前请求经校验的 Host 与协议推导公开地址。推导时遇到非法 Host，返回 HTTP 400，拒绝发送该测试卡。

全要素测试卡展示来源与状态双标签、粗体工单标题、灰色小号元数据、多行正文引导和分隔线。底部横排三个按钮，分别为「在 PSB 查看」「打开 Swarm」或「打开 MR」「查看 Jira」。未配置有效上游或 Jira 地址时，相应测试按钮使用 PSB 链接，保留完整的三按钮预览。业务卡仍按实际可用链接动态渲染。

推送使用四道防线降低集中投递：

1. 历史补录静默，并为规则建立基线。终态单据只有在发生符合规则的跃迁时才产生通知。
2. 启动宽限期内暂停等待就绪提醒。宽限后按收件人汇总，并按人应用冷却，冷却记录跨重启保留。
3. 30 秒短窗内按人合并通知，以清单卡一次投递。
4. 以单人滚动频控限制持续发送，以全局突发熔断保护整体投递。

SQLite 迁移 `103_feishu_bot_guard_policy` 保存策略与冷却记录。「飞书机器人 → 配置」提供全部守卫参数。PSB 三个配置页统一使用全宽布局（CR-026）。

#### 提交工作区级飞书业务推送（CR-037）

「项目管理 → 通用配置」沿用「远程工作区 → 通用配置」的顶部下划线页签与子路径路由。默认页签「审查配置」对应 `/project-management/settings`，收纳原有四块配置。「推送配置」对应 `/project-management/settings/push`，提供当前提交工作区的飞书业务推送开关。

开关保存在 `auto_review_policies.notifications.feishuPushEnabled`，默认 `false`，无需数据库迁移。工作区业务开关与「飞书机器人 → 配置」的全局真实调用总控和管理员「测试通道」独立。

生产推送实时读取最新工作区策略。关闭时静默拦截实时事件、巡检和短窗合并产生的通知，仅记录 `handled` 基线，执行记录与熔断计数均保持原样。由 `false` 切换到 `true` 时，在同一 SQLite 事务中更新开关、为该工作区全部非终态存量单据写入基线，并清理该工作区残留的短窗队列。任一步失败则回滚整个事务，开关保持关闭。该基线阻止跨版本升级或开启开关时补推存量单据。

### 7.2 薄看板、统一发起提审、转派与程序介入（CR-012、CR-014～CR-016、CR-022、CR-034、CR-036）

`meka-workspace` 从 PSB 读取流程节点、阻塞项和可用动作，保持看板滚动条常显。全请求复用有界并发调度，宿主在 HTTP、WebSocket 和媒体并发限流时记录可定位的脱敏日志。「远程项目」归入「远程工作区」菜单组，兼容旧顶层路由。

插件刷新时清理失效流程缓存，`workflowV2` 缓存有效期为 15 秒。同一 `revision` 收到更新的实时投影时覆盖缓存，及时反映就绪与执行状态（CR-032）。

插件内「发起提审」调用宿主原生弹窗，由宿主识别当前活跃主会话和对应的本地、远程或共享协作提交环境。账号切换时清除原会话绑定。会话顶栏「手动提交」入口及旧插件顶栏贡献退场。

全流程右侧的「转派」通道消费 PSB 动作，使用原生选人并按规则通知新经办人。主动程序介入落位 `in_emergency`，界面根据服务端动作隐藏重复入口。旧初检文案与触发器退场，历史单缺失新版字段时仍可读取既有记录。

PSB Server/Web、CindyMeka 宿主和 `meka-workspace` 共用结构化确认契约。Web 与宿主原生弹窗按动作配置显示受影响的单据、选人和原因字段，插件复用宿主能力。

- 「转派」使用中性主色，保持当前流程状态。新经办人默认未选，确认前须选人，服务端校验目标与当前经办人为不同人员。可附最多 512 字的原因，提交后由服务端落库。底层沿用 `assign_local_check` 或 `assign_program_intervention`，模式为 `reassign`。
- 「程序介入」沿用原「申请介入」确认流程与琥珀警示色。确认后跳过剩余自动流程，交程序介入经办人处理。底层动作仍为 `escalate_to_program_intervention`，处置阶段保留 `program_intervention` 线协议值。`force_merge` 对应「紧急放行」。
- 宿主声明 `confirm_review_action` 时，新插件打开结构化弹窗。旧宿主继续走 `pick_person` 兼容选人路径，新宿主也继续接受旧插件的 `pick_person` 请求。

#### 经办人与执行方显示（CR-031、CR-036）

四阶段按当前动作标注执行方。PSB Server 在已知人员姓名时将 AI 执行方投影为「AI 自动审查（姓名）」。Web 和插件分别呈现提交人、自动审查经办人、人工介入经办人、程序介入经办人和评审人。合并阶段沿用服务端输出的当前执行方。

「人工介入」「人工介入经办人」和阶段标题「人工介入与终审」用于常规终审与人工处理。「程序介入」及「程序介入经办人」用于用户主动点击按钮升级的流程。PSB 模型、服务端、飞书、Web、CindyMeka 13 语种与插件统一此口径，并修正三处历史倒置展示。

#### 看板状态与操作配色（CR-024）

明暗两种主题使用低饱和配色，按三类状态区分提示强度：

- `attention` / `waiting` 用柔和暖砂色表示普通等待，例如等待就绪或人工处理。
- `error` / `blocked` 专用于实际故障或硬阻塞。
- `advisory` 用于辅助提示。

四阶段进度条使用 2 px 细线，已完成与当前阶段使用中性色，等待用暖砂色，实际阻塞用低饱和错误色，避免绿红对撞。执行方胶囊与提示块回归中性微底，用小标记或细侧线区分状态。次操作及警示、危险按钮降低静息态的视觉权重，悬停或键盘聚焦时以浅底和细边轻显语义色。

### 7.3 具体错误与凭据脱敏（CR-018、CR-033）

服务端响应、调度兜底、诊断记录和界面提示保留错误发生环节、错误码或 HTTP 状态，以及上游真实消息、网络原因或参数校验字段。错误详情可定位到单次尝试。用户界面保留英文等原始技术信息，并直接显示详情或用独立文本块显示，避免拼接重复句号。

日志与界面只接收脱敏过的详情。复用既有脱敏逻辑替换令牌、授权头、密钥、凭据参数及其他真实敏感值，保留能够指导修复的语义。缺少可用详情时使用原有通用提示。

阶段 2 的 `ai_review_paused` 卡片从 `workflowV2.advisoryBlockers` 展示 AI 回退、暂停与末轮复查原因。阶段 3 的人工介入与终审卡片继续展示交接说明。服务端投影缺少对应明细时，插件从已有单据字段补充展示。
