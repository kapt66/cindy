# 线 3：PSB 服务端中枢方案与接口契约

> 返回总纲：[00-overview.md](./00-overview.md)  
> 归属仓库：`project_steward_bot`（PSB 服务端仓）  
> **环境红线**：可直接开发修改 PSB 代码，**只允许部署和联调 `xdintl` 测试环境（`https://mekabot-test.meka.pawdy.fun/`），严禁触碰正式环境**。

---

## 1. PSB 在整个体系里的角色（5 大中枢职责）

把容易变、需要全局统一、需要跨端共享的能力全部收口在 PSB：

1. **统一规则中心**：本地初检与云端评审使用送审锁定的 `policyRevision`。放行时同时应用锁定规则和当前规则，终审按当前程序负责人授权。
2. **提审状态机与台账中枢（复用 PSB 既有「项目管理」基座）**：负责绑定会话与需求单（`JiraKey`）、单飞锁（防多人同时重复发起）、保存双循环实时进度、记录三方真实身份（`owner / actor / approver`）、为新插件控制面板提供权威只读视图、归档全链路回执。
3. **云端独立 AI 评审、风险终审与合入**
   - 本轮由 PSB 异步读取并复核真实 Swarm shelf 或 GitLab MR 快照、调用已配置的模型、落权威回执。提交与终审继续由既有权限和合入服务控制。
   - **二次风险裁决与程序终审**：低风险自动触发合入，高风险等程序个人身份批准（兼容 PSB/插件面板直批与 Swarm/GitLab 原生 Approve）；
   - **合并能力（服务端优先，客户端兼备）**：**优先在 PSB 服务端实现 P4 Swarm 与 GitLab MR 的合入能力**（绑唯一幂等键防重提交）；同时协议层兼容客户端新插件侧执行合并的可选路径。
4. **统一协作邀请中枢（不绑飞书）**：统一管理会话协作的「选人直推实时确认」与「链接加入开关」两条入口，经 PSB 实时推给目标用户的 Cindy 客户端弹出确认框，后续按需由 PSB 服务端补发飞书离线提醒。
5. **远程服务器工作区执行中心（替代 MCPR 主路径）**：直接管理远程服务器工作区的 GitLab 根仓与子仓（初检、推分支建/更新 MR、子仓依赖排序合入、合入后清理，以及后续承接服务器启停管理）。

---

## 2. 关键业务规则设计（简单直白对齐）

### 2.1 统一规则中心（本地 + 云端 + 风险）
按 `projectKey / repoKey` 维护带版本号（`policyRevision`）的配置：
- **本地初检策略（下发给新插件/远程工作区）**：
  - 声明式检查项（路径命名、编码、文件大小上限、禁改门禁配置清单、二进制资源元数据校验、受项目白名单允许的确定性检查命令标识，**不下发任意未校验 shell 脚本**）；
  - 双循环默认上限（默认本地小循环 `3` 次、云端大循环 `3` 轮，可按项目配置）。
- **云端独立评审规则**随同锁定的 `policyRevision` 和受控的提示词版本进入每轮评审。模型只提供发现与建议，风险分级、受保护路径和终审资格由 PSB 判定。
- **高低风险分级策略（程序负责人维护）**：

| 风险等级 | 典型命中条件（可按项目配置） | 评审与合入动作 |
| --- | --- | --- |
| **低风险（`low`）** | 仅改白名单内的独立活动脚本/表现层/文档注释；文件数与总行数均在阈值内；无删除关键文件或二进制资产 | 云端 AI 评审通过 → **免程序人工审批，PSB 自动合入正式库**（进入每周抽检清单） |
| **高风险（`high`）** | 命中任一条即升级：<br>1. 触及核心框架、网络协议、战斗/经济/支付/存档、安全鉴权、构建或门禁配置；<br>2. 文件数或变更行数超阈值；<br>3. 含删除文件、跨模块依赖或关键二进制/蓝图资源；<br>4. 云端 AI 标记 `requiresHumanDecision = true` 或低置信度 | 云端 AI 仅做预审输出摘要 → **必须由对应模块程序以个人身份在 PSB/Swarm/GitLab 终审批准**，批准后才自动合入；退回则流转回人工协同暂停 |

- **二次裁决防绕过**：发起提审时预判一次给前端提示；**入库前再拿最终待合入快照的真实文件列表与 diff 统计重算一次**，防止 AI 在第 2、3 轮修复里悄悄动了高风险文件却沿用第一轮的低风险放行！

### 2.2 三方身份审计与单飞锁（防越权、防并发）
PSB 所有接口统一基于已校验的 OIDC / 登录 Token 识别调用人，**绝不信任客户端自报的用户字段**：
- **`owner`（发起人）**：创建该开发会话/工作区的房主（通常为策划）；
- **`actor`（操作人）**：实际点击「一键提审 / 继续 / 重推 / 中止」的人（策划或协同程序）；
- **`approver`（终审批准人）**：高风险单最终点批准的程序负责人（强制校验具备程序职能，且走审批人个人账号直连 PSB，绝不借道策划电脑）。
- **单飞锁 + 乐观锁**：
  - 同一 `(jiraKey, repoKey, targetKey)` 同时只允许存在一条活跃（非终态）提审单，重复发起直接返回已有 `runId` 供前端附着查看；
  - 所有进度更新和人工动作携带 `expectedRevision`，过期请求直接拒绝，防止策划和程序同时点按钮把状态写乱。

### 2.3 远程工作区 GitLab 根仓 + 子仓闭环
当目标为 **PSB 远程工作区（远程服务器 GitLab）** 时：
1. **统一扫描**：PSB 远程工作区端扫描根仓和全部子仓的未提交改动，识别根仓 `gitlink` 与子仓的依赖拓扑；
2. **分别初检与建 MR**：按同一套本地初检规则在远程工作区执行初检；通过后分别推送分支并建/更新子仓 MR 与根仓 MR（同一 `jiraKey` 下拆分子 `target`）；
3. **依赖顺序合入**：各仓独立跑完云端 AI 评审（高风险需程序批准）；根仓保持 `waiting_dependency`，待被依赖的子仓确认合入并拿到新 commit SHA、根仓更新子仓指针并复核后，再自动合入根仓；已合入的子仓永久保留回执绝不重提；
4. **离线无阻塞**：因为代码在 PSB 远程工作区，即使发起人关闭 Cindy 客户端，审批、自动合入与工作区清理照常在 PSB 完成。

### 2.4 事后抽检闭环
PSB 每周汇总「低风险免审自动合入清单」（优先标出经过 2~3 轮才过审的单子），推送对应模块程序做轻量抽检；发现的新问题反哺进 PSB 规则中心或调整高风险路径，越用越稳。

---

## 3. 对外核心接口契约（供线 1 新插件 & 线 2 宿主对接）

全部接口复用现有 PSB 鉴权与响应外壳（成功 `{ data }`，失败 `{ error: { code, message, details? } }`），对旧接口完全增量向后兼容：

| 类别 | 方法与路径 | 用途与核心字段 |
| --- | --- | --- |
| **拉取项目规则包** | `GET /api/auto-review/policies/:projectKey` | 返回 `policyRevision`、本地初检声明式规则、双循环默认上限、风险提示规则与 `codeOwners` |
| **发起提审（绑定 + 单飞锁）** | `POST /api/auto-review/runs` | 入参：`jiraKey`、`sessionId`、`sharedTaskId?`、`targetType ('local_p4' \| 'psb_remote_git')`、`workspaceId?`、`selectedPaths`、`fileDigests`、`idempotencyKey`。<br>返回：`runId`、`revision`、初始 `riskLevel` 与候选审批人（同目标已有活跃单时返回已有句柄） |
| **同步本地小循环 / 送审快照** | `PATCH /api/auto-review/runs/:runId/progress` | 带 `expectedRevision` 上报：`pipelineStage`、`localRound`、`clNumber`、`reviewId?`、`fileDigests`、`checkSummary`、`pauseReason?` |
| **锁定快照送审** | `POST /api/auto-review/runs/:runId/submit-review` | 沿用 `{ expectedRevision, snapshot, reviewId?, shelfRevision?, leaseToken? }`。P4 由现有宿主链路生成真实 shelf 和 Swarm Review 后传 `reviewId`。远程 Git 持有效租约和初检回执，由 PSB 按仓发布。PSB 核验上游，在同一事务写 `remote_reviewing` 和锁定的作业输入，HTTP 仍返回 `200 { data: { run, reviewId, remote? } }` |
| **查询全链路权威状态** | `GET /api/auto-review/runs/:runId`（及按 `sessionId` / `jiraKey` 列表） | 插件与网页继续消费原状态和 `reviewVerdict`。详情的 `history` 增量提供 PSB 生成的模型审计与失败原因。入库以核验后的 CL 或 merge SHA 为准 |
| **读取已有验收工单** | `GET /api/submissions/:jiraKey` | 使用获授权的 PSB 登录只读台账。只需编号和标题时，可由实名 Cindy Connection 调 `GET /api/submissions/workspace-review/jira?projectKey=<key>&q=<工单号>`，结果须精确匹配已经授权的键。缺字段按实际接口结果记录，继续其他验证 |
| **人工动作与终审** | `POST /api/auto-review/runs/:runId/actions` | 带 `expectedRevision`，支持 `resume_local`（重置小循环）、`resume_remote`（授权继续大循环）、`repush_snapshot`、`approve_high_risk`、`reject_high_risk`、`cancel`（已入库时拒绝假取消并返回实际单号）。服务端校验真实 `actor` / `approver` 权限并写审计日志 |
| **回报本地安全收尾结果** | `POST /api/auto-review/runs/:runId/cleanup-receipt` | 客户端汇报收尾状态：`completed`（附 `continuationCl?`、`preservedFiles`）或 `blocked`（附占用原因）；终态触发归档与通知 |
| **统一协作邀请（直推 + 链接）** | `POST /api/collab/sessions/:sessionId/invites`<br>`PATCH /api/collab/sessions/:sessionId/invite-link`<br>`POST /api/collab/invites/:inviteId/respond` | 统一承载「选 PSB 通讯录成员直推 Cindy 实时弹窗」与「开启/关闭链接加入」两条入口，同源鉴权、签发协作准入凭证、记录协作者列表 |

### 3.1 结构化云端评审结论
```json
{
  "round": 1,
  "verdict": "rejected",
  "requiresHumanDecision": false,
  "summary": "发现 2 处空指针与异步竞态风险",
  "issues": [
    {
      "file": "Game/Scripts/Quest/DailyReward.lua",
      "lineRange": { "start": 42, "end": 58 },
      "category": "bug",
      "severity": "high",
      "message": "回调触发时对象可能已销毁，需先判空",
      "suggestion": "在回调入口校验 self:IsValid()"
    }
  ]
}
```

### 3.2 从上游锁定补丁

复用 PSB 的 `auto-review-providers.ts` 与 `verifySnapshot`。将读口扩展为同一次读取返回 `{ snapshot, revision, patchSha256, patch }`，事务按现有 `fingerprintSnapshot` 比对路径、动作、内容 SHA-256 和统计，并额外锁定 `patchSha256`。补丁按规范仓库相对路径排序，包含两侧不可变版本、动作、重命名、文本 hunks 或二进制元数据；同一输入重读得到同一摘要。旧 `snapshotFingerprint` 仍供客户端对账。

| 来源 | 读取及验真 |
| --- | --- |
| **Swarm / P4** | 用配置的 Swarm session 读取 `getReview` 和 `getReviewFileManifest`，对照项目、pending、原 CL、末版本 `change`、版本数及完整文件清单。用 P4 只读账号执行 `describe -s -S`、`describe -S -du` 与 `print -q //path@=<shelfChange>`。edit/delete 的旧侧只读明确的 depot `#rev`，从上游的文件级 base 证据与 shelf 元数据核验，禁止用当前 head 或按数字盲减。必要时用已核验的两侧文本生成未包含的 add/delete hunks。读完重查 Review 头及 shelf 指纹，防止同号重新 shelve。既有 `revision` 锁定 P4 instance、Swarm site、reviewId、shelfChange、版本数，补丁摘要再锁定逐文件 base 与 shelf 字节 |
| **GitLab** | 从 `RemoteSubmitStore` 和 PSB 分配的 `repoKey` 拿已推的 GitLab project、MR IID、source/target branch 和发布证据。按现有 `GitLabReviewTransport.diffPage` 分页读取 `/diffs`，仅在现有回退条件下读 `/changes?access_raw_diffs=true`。用 `repository/files` 的 `ref=baseSha/headSha` 读取两侧文本字节并核验路径、commit、SHA-256 和发布证据。在内存验证 hunks 对旧侧的投影等于已核验的新侧，收齐后重读 MR 比对 `diff_refs.base_sha/head_sha`、分支、项目及状态。合入前另读锁定的目标分支 tip，基线推进要求重审 |

文件数、字节和模型上下文按上游限制与送审策略预检。分页缺失、无法证明的 base、hunk 不完整、超过预算或无法可靠解码时进入可见阻断。二进制只提供已校验元数据并走高风险终审，纯二进制或无可审正文标明人工处理。补丁只在进程内读取，回执保留摘要、版本和受限 findings。

### 3.3 作业、认证与权威回执

1. **入队与恢复**：`AutoReviewRunService.submitForReview` 在 `AutoReviewStore.write` 内写入运行阶段与不可变评审输入，已锁定的运行就是持久队列。沿用工作树中的 `083_auto_review_cloud_jobs` 和 `AutoReviewCloudJobStore` 记录首次 claim、后续尝试与完成，唯一键是 `(run_id, run_revision)`。送审锁定 `remoteRound, reviewId, verifiedSnapshotRevision, snapshotFingerprint, patchSha256, policyRevision, promptRevision, providerId, modelId`。同轮重放返回原运行或其已推进状态。PSB 启动和定时扫描新作业、到期重试及失效租约，原子更新 claim token。网络 I/O 在事务外，回写事务核验 claim token、运行版本、阶段和快照。最后一次尝试在进程退出时耗尽，也要由恢复扫描判为明确异常。电脑休眠、浏览器退出及插件租约过期后任务仍可执行。
2. **真实模型**：明确选择 PSB 测试部署 `agent_providers` 已配置的 `nova / deepseek/deepseek-flash:discount`，通过 `openai-responses` 调用公司网关 `https://llm-proxy.tapsvc.com/v1/responses`。服务端按 provider ID 取该行密钥，优先已有受管密钥，其次该行的 `apiKeyEnv`，精确限定网关和型号，禁止跨 origin 跟随跳转。独立请求 `store: false`、`tools: []`、严格 JSON Schema；无 ACP 会话、工具、shell、工作区挂载、原任务历史或 VCS 凭据。补丁与注释是数据。只发送明确用于验收的项目补丁和版本化规则。模型单次响应只能给 `passed` / `rejected`，服务器校验路径、实际行段、长度及 JSON，填入 `round`；服务器负责产生 `error`。
3. **谁能写回**：Cloud worker 通过进程内服务持有效 job claim 写一个 `remote_review` 事件，保留 run 的发起人、操作人及审批人。审计记录用途明确的模型执行者、上游版本、补丁摘要、用量、脱敏请求标识，以及实际应用的规则版本。模型与普通身份均无合入和审批权限。保留既有个人登录和 Cindy Connection Token 业务入口，工作区请求继续验 audience，程序员终审必须用个人登录并校验当前 `codeOwners`。启用真实模型后，旧 `remote-review-placeholder` 路由不接受人员或 API 凭据写入；开发夹具保留在隔离测试注入。历史占位结论仅供追溯，未入库旧轮次走重新锁定；已经真实入库的旧单走回执核验与收尾。
4. **异常和竞争**：先重读上游并比对快照，收到模型结果后再复核，成功落库前检查运行仍在同一轮。取消、重推、上游漂移或旧 claim 回包废弃该结果，状态明确提示重检。429、短暂 5xx、超时和暂时未就绪用有界退避，重试属于同一轮；鉴权失败、模型拒答、非完整 JSON、结构不符或补丁不完整时按原因阻断，耗尽后落 `error` 且 `requiresHumanDecision: true`。崩溃后可能再发一次模型请求，唯一作业与围栏保证只有一条生效的权威结论。单轮作业失败不会多扣业务轮次。旧结果不能被轮询、迟到回调或管理员请求覆盖。
5. **风控与合入**：`rejected` 继续走 `gate_checking` 及插件三闸门。合法 `passed` 按锁定及当前规则再裁决，命中受保护路径停住，高风险进入 `waiting_human_approval`，低风险进入 `auto_submitting`。终审和合入前都复核锁定的 provider 版本与补丁。复用既有 `AutoReviewMergeService`、提交幂等键和上游回读，崩溃恢复从权威已提交状态继续；`outcome_unknown` 只核实回执。当前 Swarm 集成没有绑定不可变 shelf 的原子提交接口（`allowSwarmWrite: false`），本轮用授权验收 CL 的原生终审或提交与 PSB 只读核验实证闭环。PSB 无条件重试提交不能用于验收。GitLab 使用现有带 source SHA 的条件合入，并对目标基线移动失败关闭；目标分支可并发移动时，验收落在专用限写目标分支，其他场景须由上游合入门禁保证基线。

作业写回继续使用 `remote_review` 事件。结果审计包含经过校验的 `verdict`、`round`、provider/model、上游版本、`snapshotFingerprint`、`patchSha256`、提示词与策略版本。失败沿用样板中 `SNAPSHOT_UNAVAILABLE`、`MODEL_UNAVAILABLE` 和 `INVALID_VERDICT`，摘要区分快照变化、补丁不完整及模型故障。对当前轮的错误走 `gate_checking` 并写 `pauseReason`，插件据此转人工。旧轮作废只更新作业记录。合入执行器恢复扫描与云审 claim 独立，凭已生效的通过回执恢复 `auto_submitting`，凭真实上游回执处理 `outcome_unknown`。

Jira 验收只用 PSB 已有工单或隔离 fixture 中的合成 JiraKey。PSB 既有后端集成保留，真人及自动化取工单信息用获授权的 PSB GET。验收链上的建单只建立自动提审 run，任何入口均不得创建、修改、评论或流转 Jira 工单。

### 3.4 测试模型已实测

在 `mekabot-test` 0.1.177 容器用既有 `nova` 连接直接调用两次 Responses。测试只含合成的 `fixtures/clamp.ts`，契约是将数值限制到 `[0, 100]`，初始代码为 `return value`。请求未携带仓库代码。

| 合成候选 | HTTP 与模型结论 | 补丁 SHA-256 | 网关响应标识前缀 |
| --- | --- | --- | --- |
| `return Math.min(100, Math.max(0, value))` | 200，`completed / passed`，无 finding | `b29f940612c7d411b05a6263d8f87ae73042f1de06af7bc84da2887ddc2de531` | `resp_uJLIYz3xdwU` |
| `return value + 100` | 200，`completed / rejected`，定位该文件第 3 行 | `fff3f5d341f411a39b2200d94015e656e5b1fe678b0ed098e4b892b9d01271b8` | `resp_K3eXbpMDT0e` |

上述证据确认了模型路由、鉴权和结构化返回，真实 Swarm/GitLab 取证和 `GET /api/auto-review/runs/:runId` 的权威回执由本轮施工完成后复测。最终样本归属和责任人见 [三线实证清单](./06-multi-repo-decoupled-execution-plan.md#阶段-4-三线最终实证)。

---

## 4. 线 3 分阶段落地节奏（全程仅部署测试环境 `mekabot-test.meka.pawdy.fun`）

| 阶段 | PSB 服务端交付内容 |
| --- | --- |
| **S1（Phase 1）** | 规则中心（本地初检策略配置与查询接口）、`auto-review/runs` 建单/单飞锁/乐观锁进度同步、复用「项目管理」基座输出控制面板看板视图 |
| **S2（本轮）** | Swarm / GitLab 锁定补丁、持久评审作业、真实模型通过和拒绝、重启恢复与权威回执；同时验收协作邀请、远程按仓初检与送审 |
| **S3（Phase 3）** | 二次风险分级裁决、程序个人身份终审与三方审计日志、**优先落地 PSB 服务端 P4 Swarm / GitLab 合入能力**（幂等防重 + 多仓依赖推进，并兼容客户端插件侧合入回执）、归档与每周低风险抽检汇总 |
| **S4（Phase 4）** | PSB 远程工作区补齐原 MCPR 的服务器启停/状态查看等管理接口，支撑 Cindy 端完成 MCPR 退场为备用 |
