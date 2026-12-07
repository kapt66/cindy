# 线 3：PSB 服务端中枢方案与接口契约

> 返回总纲：[00-overview.md](./00-overview.md)  
> 归属仓库：`project_steward_bot`（PSB 服务端仓）  
> **环境红线**：可直接开发修改 PSB 代码，**只允许部署和联调 `xdintl` 测试环境（`https://mekabot-test.meka.pawdy.fun/`），严禁触碰正式环境**。

---

## 1. PSB 在整个体系里的角色（5 大中枢职责）

把容易变、需要全局统一、需要跨端共享的能力全部收口在 PSB：

1. **统一规则中心**：维护每个项目的「本地初检规则包」「云端评审规则（后期接入）」「高低风险分级表与 `codeOwners`」，改规则后台秒生效，客户端和插件零发版。
2. **提审状态机与台账中枢（复用 PSB 既有「项目管理」基座）**：负责绑定会话与需求单（`JiraKey`）、单飞锁（防多人同时重复发起）、保存双循环实时进度、记录三方真实身份（`owner / actor / approver`）、为新插件控制面板提供权威只读视图、归档全链路回执。
3. **云端独立评审占位 + 风险终审 + 服务端优先合入**：
   - **云端独立 AI 评审（前期先占位，真实 AI 引擎排远期）**：先沉淀标准状态与结构化回调接口，支持测试/模拟/人工写入结构化评审结论，保证大循环与 3 道硬闸门完整联调；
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
- **云端独立评审规则**：供 PSB 云端 AI 审查引擎加载，确保与本地初检同源不打架。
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
| **触发云端独立评审** | `POST /api/auto-review/runs/:runId/submit-review` | 本地 P4 传 `{ changelist, shelfRevision, fileDigests }` 建/更新 Swarm Review 并启动云端独立 AI 评审；PSB 远程工作区直接由服务端推分支建/更新 GitLab MR 并启动评审 |
| **查询全链路权威状态** | `GET /api/auto-review/runs/:runId`（及按 `sessionId` / `jiraKey` 列表） | 供新插件后台低频轮询、控制面板看板、共享访客查看、以及 `outcome_unknown` 时只读核实真实提交回执 |
| **人工动作与终审** | `POST /api/auto-review/runs/:runId/actions` | 带 `expectedRevision`，支持 `resume_local`（重置小循环）、`resume_remote`（授权继续大循环）、`repush_snapshot`、`approve_high_risk`、`reject_high_risk`、`cancel`（已入库时拒绝假取消并返回实际单号）。服务端校验真实 `actor` / `approver` 权限并写审计日志 |
| **回报本地安全收尾结果** | `POST /api/auto-review/runs/:runId/cleanup-receipt` | 客户端汇报收尾状态：`completed`（附 `continuationCl?`、`preservedFiles`）或 `blocked`（附占用原因）；终态触发归档与通知 |
| **统一协作邀请（直推 + 链接）** | `POST /api/collab/sessions/:sessionId/invites`<br>`PATCH /api/collab/sessions/:sessionId/invite-link`<br>`POST /api/collab/invites/:inviteId/respond` | 统一承载「选 PSB 通讯录成员直推 Cindy 实时弹窗」与「开启/关闭链接加入」两条入口，同源鉴权、签发协作准入凭证、记录协作者列表 |

### 结构化云端评审结论格式（供新插件 3 道硬闸门消费）
```json
{
  "round": 1,
  "verdict": "rejected",
  "requiresHumanDecision": false,
  "summary": "发现 2 处空指针与异步竞态风险",
  "issues": [
    {
      "file": "Game/Scripts/Quest/DailyReward.lua",
      "lineRange": "42-58",
      "category": "bug",
      "severity": "error",
      "message": "回调触发时对象可能已销毁，需先判空",
      "suggestion": "在回调入口校验 self:IsValid()"
    }
  ]
}
```

---

## 4. 线 3 分阶段落地节奏（全程仅部署测试环境 `mekabot-test.meka.pawdy.fun`）

| 阶段 | PSB 服务端交付内容 |
| --- | --- |
| **S1（Phase 1）** | 规则中心（本地初检策略配置与查询接口）、`auto-review/runs` 建单/单飞锁/乐观锁进度同步、复用「项目管理」基座输出控制面板看板视图 |
| **S2（Phase 2）** | 统一协作邀请中枢（选人直推实时事件 + 链接加入开关）；Swarm / GitLab 建更新审单；**云端独立评审先做标准接口与结构化结论占位**（支持测试/回调写入拒审与通过结论）；远程工作区 GitLab 根仓/子仓初检与 MR 推送 |
| **S3（Phase 3）** | 二次风险分级裁决、程序个人身份终审与三方审计日志、**优先落地 PSB 服务端 P4 Swarm / GitLab 合入能力**（幂等防重 + 多仓依赖推进，并兼容客户端插件侧合入回执）、归档与每周低风险抽检汇总 |
| **S4（Phase 4）** | PSB 远程工作区补齐原 MCPR 的服务器启停/状态查看等管理接口，支撑 Cindy 端完成 MCPR 退场为备用 |
| **S5（远期）** | 接入真实云端独立 AI 评审引擎替换 S2 占位实现（协议与客户端零改动） |
