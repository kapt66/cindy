# 多仓「一仓一单」与建单/处理彻底分离架构设计

> **文档编号**：`05-multi-repo-decoupled-design`  
> **适用仓库**：Cindy 客户端仓（`meka/main`）、Meka 插件仓（`meka-workspace/`）、PSB 服务端仓（测试服 `https://mekabot-test.meka.pawdy.fun/`）  
> **前置基线**：`00-overview.md` ~ `04-safety-conflict-and-recovery.md`、PSB 迁移 `073_auto_review` ~ `080_collab_shared_task_bridge`  
> **核心原则**：一仓一单、PSB 唯一真源 Key 分配、建单与执行彻底解耦、原子租约防多人并发重复处理、100% 向后兼容存量接口与单据。

---

## 1. 背景与现状缺口（基于三仓真实代码实勘）

经过对三仓现行实现的逐行核查，当前自动提审链路在多仓库研发与多人协作场景下存在 5 处结构性缺口：

| # | 现状位置 | 缺口描述 | 业务影响 |
| :--- | :--- | :--- | :--- |
| **1** | `meka-workspace/main.js:836` | `owned().find(r => !finished(r) && r.sessionId === sessionId)` 将「一个会话」与「一条活跃提审单」强绑定互斥 | 同一次需求改了客户端本地 P4 + 服务端 PSB 远程 Git（含子仓）或多个 Orca Worker 工作区时，无法一次批量提审 |
| **2** | `meka-workspace/main.js:924` | `start()` 在建单成功后同步调用 `await policy(r); await advance(r);`，将「提交建单」与「流程执行」耦合在同一请求链路中 | 多仓建单阻塞超时；若中途断网或多人同时打开面板，易产生重复触发或半完成状态 |
| **3** | `PSB/packages/server/src/infrastructure/review-route-inputs.ts:12-119` | `remoteReviewSessionOwner` 仅认 `remote_agent_sessions` 里的会话且硬编码 `binding.targetKey === 'psb:' + row.workspace` 与单 `profile.gitlabProject`；客户端/插件自行拼接 `repoKey`/`targetKey` | ① 无法把「本地主会话 + 账号名下 PSB 远程工作区 + 远程工作区子仓」纳入同一次提审；② 客户端自拼 Key 存在口径漂移与子仓冲突风险 |
| **4** | `Cindy/apps/desktop/src/main/cindy-brain/mekaP4HostRoute.ts:167-206` | Host 仅提供单会话 `focused_session` / `session_binding` / 单目录 `inspect_workspace`，不感知同 Orca 协同团队下的 Worker 工作区 | 协同模式下多个 Worker 在不同本地目录或 PSB 远程工作区完成的改动无法自动汇总发现 |
| **5** | `PSB/packages/server/src/infrastructure/auto-review-store.ts` & `routes/auto-review.ts` | 仅有乐观锁 `revision`，缺少「执行者认领租约（Claim / Heartbeat / Release）」机制 | 多人协作会话或同一用户多设备同时轮询时，多个消费者会同时对同一条 Run 执行初检、唤醒 AI 或推快照，造成重复 CL / 冲突 / 覆盖 |

---

## 2. 总体架构与端到端流程

将自动提审彻底拆分为两条独立链路：
1. **建单链路（Producer，3 步即止）**：仓库发现与去重 → 确定性变更探测 + 基于 `jiraKey` 和会话历史的 AI 相关性分析与人工勾选 → 过滤空仓并按「一仓一单」批量注册到 PSB（**注册即结束，绝不在建单接口内同步推进执行**）。
2. **消费链路（Consumer，后台持续轮询）**：插件常驻页定时拉取当前账号名下活跃 Run 清单 → 判定本机可执行性 → 向 PSB 发起原子 `claim` 获取 `leaseToken` → 持有租约期间定时 `heartbeat` 续约并推进当前阶段状态机 → 完成后 `release` 释放租约（异常断电后到期自动回收防死锁）。

```mermaid
flowchart TD
    subgraph S1 ["阶段 A：新建提审（Producer，建单即止）"]
        A1["Step 1：三类候选工作区发现与去重\n① 主会话工作区\n② 同 Orca 协同团队 Worker 工作区\n③ 当前账号已有 PSB 远程工作区"]
        A2["PSB 权威解析 POST /api/auto-review/candidates/resolve\n由 PSB 统一分配 repoKey / targetKey（唯一真源）"]
        A3["Step 2：两阶段变更探测与相关性筛选\n2a. 确定性扫描真实改动，直接剔除空仓\n2b. 基于 JiraKey + 会话历史判断各仓相关文件与描述\n2c. 面板多仓勾选/微调确认"]
        A4["Step 3：过滤空仓，一仓一单批量注册\nPOST /api/auto-review/runs/batch\n写入 batchId / 每仓 idempotencyKey / 操作人与协作人 / 权威 Key"]
        A5["建单完成：刷新看板，立即返回"]
        A1 --> A2 --> A3 --> A4 --> A5
    end

    subgraph S2 ["阶段 B：后台轮询消费（Consumer，彻底分离）"]
        B1["定时拉取名下活跃 Run 清单\nGET /api/auto-review/dashboard"]
        B2{"本机可执行且\n处于自动推进阶段？"}
        B3["原子认领租约\nPOST /api/auto-review/runs/:runId/claim"]
        B4{"抢锁结果？"}
        B5["跳过本轮（展示他人处理中状态）"]
        B6["后台定时续约（每 30s）\nPOST /api/auto-review/runs/:runId/heartbeat"]
        B7["执行单步推进\norganizing_cl / local_checking / gate_checking / local_cleaning\n所有写接口携带 leaseToken + expectedRevision"]
        B8["释放租约\nPOST /api/auto-review/runs/:runId/release"]
        B1 --> B2
        B2 -->|"否（暂停/终态/非本机 local_p4）"| B5
        B2 -->|"是"| B3 --> B4
        B4 -->|"409 LEASE_HELD"| B5
        B4 -->|"200 拿到 leaseToken"| B6
        B4 -->|"200 拿到 leaseToken"| B7
        B7 --> B8
        B6 -.->|"断线/崩溃超时自动过期"| B8
    end

    A5 -.->|"异步解耦：由下一拍轮询接管"| B1
```

---

## 3. Step 1：三类候选仓库发现与去重规则

### 3.1 三类合法来源与严格排除边界

发起提审时以当前焦点/选定会话 `originSessionId` 为锚点，仅收集以下 **3 类** 候选工作区：

| 来源类别 | `sourceKind` | 数据来源（真实代码表/接口） | 包含目标类型 |
| :--- | :--- | :--- | :--- |
| **1. 主会话工作区** | `main_session` | Cindy 本地 SQLite `sessions`（`id = originSessionId`） | 本地 P4（`workingDir` 且无 `remoteHostId`）或 PSB 远程工作区（`parsePsbRemoteHostId(remoteHostId)`） |
| **2. 同 Orca 协同团队 Worker 工作区** | `orca_worker` | Cindy 本地 SQLite `orca_teams` + `orca_workers` + `sessions`：<br>• 若 `originSessionId` 是 Lead（`orca_teams.lead_session_id = originSessionId`），取该团队全部未删除 Worker；<br>• 若 `originSessionId` 是 Worker（`orca_workers.session_id = originSessionId`），反查 `team_id` 取同队 Lead 与全部兄弟 Worker | 本机本地 P4 工作区（`execution_device_id IS NULL` 且无 `remoteHostId`）或 PSB 远程工作区（`parsePsbRemoteHostId(remoteHostId)`） |
| **3. 当前账号已有 PSB 远程工作区** | `account_remote_workspace` | PSB 服务端直接按 `authenticatedPerson(req)` 查询当前账号可见且处于可用状态的 `remote_workspaces`（复用 `CindyRemoteService.listWorkspaces` 同源权限口径） | PSB 远程工作区（含主检出仓 `rootCheckout = true` 与其下全部 Git 子仓 `repositoryId`） |

**严格排除边界（安全红线）**：
- **禁止**读取跨人 Device Link 共享会话（`sessions.device_link_device_id IS NOT NULL`）的本地目录——绝不跨账号探测他人电脑磁盘。
- **禁止**把运行在同账号另一台设备上的远端 Orca Worker（`orca_workers.execution_device_id IS NOT NULL`）的本地路径当成本机目录扫描。
- **禁止**接受插件传入任意未授权路径；所有本地目录必须由 Cindy Host 依据 `originSessionId` 及其同队 Orca 关系在 Main 进程内实时查库派生并经 `workspaceDirectory()` 规范化验证。

### 3.2 去重优先级与归并规则

同一仓库可能同时命中多个来源（例如主会话绑定了远程工作区 `ws-1`，同时 `ws-1` 又出现在账号远程工作区列表中；或 Lead 与某 Worker 共用同一本地 P4 目录）：

1. **本地 P4 候选去重键**：Cindy Host 通过 `workspaceDirectory(workingDir)`（含 realpath 与 Windows 大小写归一化）得到规范目录 `canonicalDir`，相同 `canonicalDir` 合并为一条，优先级：`main_session > orca_worker`，并在 `sourceSessionIds[]` 保留全部关联会话 ID（主执行会话取优先级最高者）。
2. **PSB 远程工作区候选去重键**：PSB 服务端按 `(workspaceId, repositoryId)` 去重（其中主检出仓 `rootCheckout = true` 对应主条目，子仓按 `repositoryId` 展开为独立候选条目），来源优先级：`main_session > orca_worker > account_remote_workspace`。
3. **跨源最终去重键**：PSB 在分配权威 Key 后，按 `(targetType, repoKey, targetKey)` 执行最终去重，确保候选列表中**每个目标仓库严格唯一**。

---

## 4. PSB 唯一真源 Key 分配协议

**核心约束**：客户端（Cindy Host）与插件（`meka-workspace`）**绝不**自行拼接、猜测或构造 `repoKey`、`targetKey`、`depotRoot`；所有标识均由 PSB 服务端作为唯一链路管理真源统一解析、校验并下发。

### 4.1 权威解析接口：`POST /api/auto-review/candidates/resolve`

注册于 `packages/server/src/http/review-collab-contract.ts`（自动纳入 Cindy Bearer 白名单与文档目录）。

**请求体**：
```json
{
  "projectKey": "SAGA",
  "jiraKey": "SAGA-1234",
  "originSessionId": "a1b2c3d4-...",
  "localCandidates": [
    {
      "sourceKind": "main_session",
      "sessionId": "a1b2c3d4-...",
      "canonicalDir": "D:/work/saga-client",
      "p4DepotRoot": "//saga/main",
      "p4Client": "alice_saga_win"
    }
  ],
  "linkedRemoteWorkspaces": [
    {
      "sourceKind": "orca_worker",
      "sessionId": "e5f6g7h8-...",
      "psbSessionId": "ras_01...",
      "workspaceId": "ws_01..."
    }
  ],
  "includeAccountRemoteWorkspaces": true,
  "refreshRemoteVcs": false
}
```

**PSB 权威 Key 分配规则**：
1. **本地 P4 候选（`targetType = 'local_p4'`）**：
   - PSB 根据 `projectKey` 与可选 `p4DepotRoot` 查询 `project_profiles` + `projects (kind = 'p4')`，验证 `depotRoot` 合法性（`//` 开头且无通配符）；
   - 统一分配 `repoKey = normalizeRepoKey(resolvedP4ProjectKey, 'p4')`（保持与存量 `review-route-inputs.ts:97` 100% 兼容；若未来同一 Jira 项目下配置多 P4 项目/流，由 PSB `project_profiles` 映射表区分）；
   - 统一分配 `targetKey = canonicalDir`（与存量 `local_review_sessions.target_key`、`mekaP4HostRoute.ts:232` 绝对路径校验完全兼容），并随候选返回 `depotRoot`。
2. **PSB 远程工作区候选（`targetType = 'psb_remote_git'`）**：
   - PSB 核验 `authenticatedPerson(req)` 对该 `workspaceId` 的访问权限（`RemoteWorkspaceService` 同源校验）；
   - 从 `RemoteWorkspaceVcsService` 读取该工作区的仓库清单（主检出仓 `rootCheckout = true` + 全部 Git 子仓 `repositoryId`）：
     - **主检出仓**：`repoKey = normalizeRepoKey(repoGitlabPath, 'gitlab')`，`targetKey = "psb:" + workspaceId`（与存量单仓 `remoteReviewSessionOwner` 100% 兼容）；
     - **子仓**：`repoKey = normalizeRepoKey(subRepoGitlabPath, 'gitlab')`，`targetKey = "psb:" + workspaceId + "::" + repositoryId`（严格由 PSB 按已发现缓存的 `repositoryId` 派生，客户端永不自拼）；
   - 随候选一并返回当前缓存的 VCS 变更状态：`vcsState: 'ready' | 'stale' | 'never_checked' | 'scanning'`、`changedFiles[]`、`hasChanges`、`existingActiveRun`（若该 `(jiraKey, repoKey, targetKey)` 已有活跃单，直接标出以便前端展示「已存在活跃单」而非重复建单）。
3. **签发防篡改上下文**：
   - 响应返回服务端生成的 `batchId`（建议 UUID）与每个候选的只读权威对象 `candidateToken`（或由服务端在建单时重新按 `projectKey / workspaceId / repositoryId / canonicalDir` 查库核验，不信任客户端传回的任何未核验 Key）。
   - **安全原则**：建单接口 `POST /api/auto-review/runs/batch` **二次权威校验**每项的 `(repoKey, targetKey, depotRoot)`，即便客户端被篡改也无法伪造跨项目或跨工作区 Key。

---

## 5. Step 2：两阶段变更探测与 AI 相关性分析

严格遵循「**先确定性过滤，再 AI 语义筛选，最后人工可控确认**」的三级漏斗：

### 5.1 阶段 2a：确定性变更探测（零 AI 成本，直接剔除空仓）

1. **本地 P4 候选**：插件调用 Cindy Host 新增只读动作 `meka-p4:scan_candidate_changes({ sessionId: originSessionId, directories })`：
   - Host 内部重新执行 `collect_candidate_workspaces(originSessionId)` 验证所有 `directories` 均属于该会话或其 Orca 团队的合法目录；
   - 对每个目录执行只读 `inspectWorkspace({ directory, includeDiff: false })`，返回 `{ directory, hasChanges, files: [{ path, action, isBinary, changelist }], p4Client, p4DepotRoot }`；
   - `files.length === 0` 的空仓直接标为 `unchanged` 剔除，不进入 AI 分析也不建单。
2. **PSB 远程工作区候选**：
   - 遵循 `remote-workspace-vcs-service.ts` 既定红线（页面访问不自动盲目下发客户端命令，避免占满单槽）：
     - `candidates/resolve` 默认读取缓存的 VCS 快照（`refreshRemoteVcs = false`）；
     - 若某些远程工作区处于 `never_checked` 或 `stale`，面板明确标出并提供「刷新云端工作区变更」显式按钮（触发 `refreshRemoteVcs = true` 或逐个调用既有 `GET /api/cindy/remote/workspaces/:id/vcs?refresh=1`）；
     - 确认 `changedFiles.length === 0` 的主仓/子仓直接剔除。

### 5.2 阶段 2b：基于 `jiraKey` 与会话历史的 AI 相关性判断与描述生成

对所有 `hasChanges === true` 的有改动仓库，汇总以下结构化摘要交由会话上下文（或受控单轮轻量分析）生成建议：
- 输入：`jiraKey` + 主会话（及关联 Worker 会话）最近对话意图与修改文件记录 + 各有改动仓库的 `{ repoKey, targetKey, targetType, changedFiles[] }`。
- 输出（每仓一份建议草稿）：
  - `suggestedPaths: string[]`（必须是该仓真实 `changedFiles` 的子集，程序硬过滤剔除任何幻觉路径）；
  - `suggestedDescription: string`（格式如 `[SAGA-1234] 修复 XXX 逻辑并补充单测`，上限 1000 字符）；
  - `relevanceReason: string`（简短说明为何判定这些文件与本单相关，供用户审核）。
- **优雅降级**：若当前会话无 AI 上下文或分析超时，默认全选该仓所有 `changedFiles` 并生成基础描述 `[jiraKey] 自动提审（N 个文件）`，绝不阻断用户建单。

### 5.3 阶段 2c：建单确认视图（多仓勾选与微调）

用户在 `meka-workspace` 面板（或 `auto_review_open` 入口）看到「候选仓库确认清单」：
- 仅默认勾选「有改动且命中相关文件」的仓库；
- 每个仓库卡片可展开：勾选/取消勾选整个仓库、勾选/取消勾选单个文件、编辑该仓库提交描述；
- 无改动空仓折叠在底部「已自动跳过 N 个无改动仓库」提示区；
- 已存在同 `(jiraKey, repoKey, targetKey)` 活跃单的仓库自动标为「已存在活跃单（将自动附着/跳过）」。

---

## 6. Step 3：过滤并「一仓一单」批量注册到 PSB

点击「确认批量建单」后，插件仅对 **已勾选且 `selectedPaths.length > 0`** 的仓库构造批量注册请求，调用：

### 6.1 批量建单接口：`POST /api/auto-review/runs/batch`

**请求体**：
```json
{
  "projectKey": "SAGA",
  "jiraKey": "SAGA-1234",
  "originSessionId": "a1b2c3d4-...",
  "batchId": "b9f2c8d0-...",
  "sourceDeviceId": "dev_win_01...",
  "items": [
    {
      "idempotencyKey": "batch:b9f2c8d0-...:p4:SAGA:sha256_target",
      "sourceKind": "main_session",
      "sessionId": "a1b2c3d4-...",
      "targetType": "local_p4",
      "repoKey": "p4:SAGA",
      "targetKey": "D:/work/saga-client",
      "selectedPaths": ["src/combat/skill.cpp", "src/combat/skill.h"],
      "description": "[SAGA-1234] 调整技能冷却判定"
    },
    {
      "idempotencyKey": "batch:b9f2c8d0-...:gitlab:meka/server:sha256_target",
      "sourceKind": "account_remote_workspace",
      "sessionId": "a1b2c3d4-...",
      "targetType": "psb_remote_git",
      "repoKey": "gitlab:meka/server",
      "targetKey": "psb:ws_01::repo_sub_1",
      "workspaceId": "ws_01",
      "repositoryId": "repo_sub_1",
      "selectedPaths": ["pkg/battle/cooldown.go"],
      "description": "[SAGA-1234] 同步服务端冷却校验"
    }
  ]
}
```

**服务端落库语义（一仓一单）**：
1. 校验 `items` 长度 `1..32`，且单批次内 `(repoKey, targetKey)` 无重复，每项 `selectedPaths.length >= 1`。
2. 在单个 `store.write()` 事务内写入 `auto_review_batches` 批次头记录。
3. 对每个 item 独立执行「幂等检查 → 权威权限与 Key 核验 → 存在活跃单则 `attached: true`，否则创建独立 `AutoReviewRun`（`pipelineStage = 'collecting'`，预填 `authorizedPaths = canonical(selectedPaths)`、`description`、`batchId`、`originSessionId`、`sourceKind`、`sourceDeviceId`、`repositoryId`、`collaborators` 快照）→ 写入 `auto_review_batch_items` 与 `auto_review_create_requests`」。
   - **操作人与协作人信息**：`ownerEmail`/`ownerName` 与 `actorEmail`/`actorName` 严格由 PSB 从 `authenticatedPerson(req)` 与会话归属解析，`collaborators[]` 由 PSB 从 `collab_member` + `people` 服务端查表填充，**绝不信任前端伪造人员字段**。
   - **部分失败与重试语义**：默认整批校验参数与权限通过后在原子事务内落库；若存在单仓业务冲突（如某仓无权限），返回结构化 `400/403` 指明具体 `repoKey`；网络超时重试同一 `batchId` + 每仓 `idempotencyKey` 100% 幂等返回同一批 `runId`，绝不重复建单。
4. **响应体**：
   ```json
   {
     "data": {
       "batchId": "b9f2c8d0-...",
       "runs": [
         { "run": { "...AutoReviewRun..." }, "attached": false },
         { "run": { "...AutoReviewRun..." }, "attached": false }
       ]
     }
   }
   ```
5. **建单到此结束**：插件收到响应后仅刷新看板展示与轻量通知「已创建 N 个仓库的提审单」，**不调用 `advance(r)`**。

---

## 7. PSB 原子认领与租约协议（Claim / Heartbeat / Release）

为彻底解决「建单与处理分离」后的多人/多设备并发消费冲突，PSB 引入数据库级原子租约表 `auto_review_run_leases`。

### 7.1 数据结构（Migration `081_auto_review_multi_repo_lease.ts`）

**不改动存量 `auto_review_runs` 表 DDL**（避免 SQLite 生成列修改风险与存量迁移回归），仅新增 3 张轻量伴生表 + `local_review_sessions` 多目标扩展（或独立映射表）：

```sql
-- 1. 提审批次头表（用于看板按批次/Jira 聚合与审计追溯）
CREATE TABLE IF NOT EXISTS auto_review_batches (
  id TEXT PRIMARY KEY,
  project_key TEXT NOT NULL,
  jira_key TEXT NOT NULL,
  origin_session_id TEXT NOT NULL,
  creator_email TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auto_review_batches_jira
  ON auto_review_batches(project_key, jira_key, created_at DESC);

-- 2. 批次与 Run 关联表
CREATE TABLE IF NOT EXISTS auto_review_batch_items (
  batch_id TEXT NOT NULL REFERENCES auto_review_batches(id),
  run_id TEXT NOT NULL REFERENCES auto_review_runs(id),
  repo_key TEXT NOT NULL,
  target_key TEXT NOT NULL,
  PRIMARY KEY (batch_id, run_id)
);
CREATE INDEX IF NOT EXISTS idx_auto_review_batch_items_run
  ON auto_review_batch_items(run_id);

-- 3. 原子执行租约表（与 run.revision 解耦，续约/释放不污染业务版本号）
CREATE TABLE IF NOT EXISTS auto_review_run_leases (
  run_id TEXT PRIMARY KEY REFERENCES auto_review_runs(id),
  lease_token TEXT NOT NULL UNIQUE,
  owner_email TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  claimed_stage TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auto_review_run_leases_expires
  ON auto_review_run_leases(expires_at);
```

> **关于 `local_review_sessions` 的多仓兼容**：存量 `077_local_review_sessions` 以 `id`（即 `sessionId`）为主键。在 Orca 多 Worker 场景下，Lead 与每个 Worker 各自拥有独立的 `sessionId`（各自对应自己的 `workingDir`），可直接沿用 `local_review_sessions`；若未来同一 `sessionId` 需要绑定多个本地目录，通过 `081` 新增 `local_review_session_targets(session_id, target_key, person_id, project_key, repo_key, depot_root, PRIMARY KEY(session_id, target_key))`，`reviewSessionOwner` 先查新表再回退查 `local_review_sessions`，实现 100% 向后兼容。

### 7.2 为什么租约不递增 `run.revision`？

- 业务状态变迁（`PATCH /progress`、`POST /submit-review`、`POST /actions`、`POST /cleanup-receipt`）继续受 `expectedRevision` 乐观锁保护。
- `claim` / `heartbeat` / `release` 仅操作 `auto_review_run_leases` 表，**不递增 `run.revision`**——避免每 30 秒续约一次导致看板上用户的「中止 / 批准高风险」按钮频繁撞 `409 版本冲突`。
- **互斥守门**：当 `PATCH /progress`、`POST /submit-review`、`POST /cleanup-receipt` 到达时：
  - 若 `auto_review_run_leases` 中存在**未过期**租约（`expires_at > now`）：
    - 调用方提供了匹配的 `leaseToken` → 放行，并在同一事务内顺延 `heartbeat_at` / `expires_at`；
    - 调用方未提供 `leaseToken` 或 `leaseToken` 不匹配 → 若租约属于其他 `(owner_email, device_id)`，返回 `409 Conflict { code: 'LEASE_CONFLICT' }`；若无活跃租约（如旧客户端），保持 100% 向后兼容放行！
  - 人工决策动作（`POST /actions`，如 `cancel`、`approve_high_risk`、`reject_high_risk`）：不受执行租约阻塞，执行后若进入终态（`cancelled` / `completed`）同步清理 `auto_review_run_leases`。

### 7.3 租约 HTTP 协议

全部新增路由统一注册在 `packages/server/src/http/review-collab-contract.ts`：

| 路由 | 方法 | 请求体 | 成功响应 | 冲突/失败码 |
| :--- | :--- | :--- | :--- | :--- |
| `/api/auto-review/runs/:runId/claim` | `POST` | `{ deviceId, expectedRevision?, expectedStage?, ttlSeconds?: 30..300 (默认 90) }` | `200 { run, lease: { leaseToken, ownerEmail, ownerName, deviceId, claimedStage, claimedAt, heartbeatAt, expiresAt } }` | `409 LEASE_HELD`（返回当前持有人摘要，**不含 `leaseToken`**）；`409 STAGE_NOT_CLAIMABLE`；`409 REVISION_CONFLICT` |
| `/api/auto-review/runs/:runId/heartbeat` | `POST` | `{ leaseToken, deviceId, ttlSeconds?: 30..300 (默认 90) }` | `200 { lease: { ... } }` | `409 LEASE_LOST`（已过期/被释放/被抢占） |
| `/api/auto-review/runs/:runId/release` | `POST` | `{ leaseToken, deviceId, reason? }` | `200 { released: boolean }`（幂等） | `403/409`（token 不属于该设备且租约仍由他人持有） |

**读接口投影**：`GET /runs`、`GET /runs/:runId`、`GET /dashboard` 在返回每条 Run 时附带只读投影字段 `activeLease: { ownerEmail, ownerName, deviceId, claimedStage, expiresAt } | null`（仅当 `expires_at > now` 非空，**绝不暴露 `leaseToken`**），便于所有协作者的看板实时看到「当前由谁正在处理」。

### 7.4 多人并发与异常恢复状态机

```mermaid
stateDiagram-v2
    [*] --> Idle: Run 处于可推进阶段\n(collecting/organizing_cl/local_checking/gate_checking/local_cleaning)
    Idle --> Claimed: 节点 A 原子 claim 成功\n(写入 leaseToken, TTL=90s)
    Claimed --> Claimed: 节点 A 每 30s heartbeat 续约\n(同时推进 progress/submit/cleanup)
    Claimed --> Claimed: 节点 B 尝试 claim → 409 LEASE_HELD (跳过)
    Claimed --> Idle: 节点 A 完成本步并显式 release
    Claimed --> Expired: 节点 A 离线/崩溃超过 90s 无续约
    Expired --> Claimed: 节点 B 原子 claim 接管\n(覆盖过期租约, 签发新 leaseToken)
    Claimed --> Terminal: 人工 cancel 或流转到 completed
    Terminal --> [*]: 自动清理租约行
```

---

## 8. 消费者轮询调度与执行边界

在 `meka-workspace/main.js` 中，将原 `refresh()` 内联推进拆分为清晰的消费者循环：

1. **身份与设备 ID**：启动时通过 Cindy Host `app-context`（或 `meka-p4:collect_candidate_workspaces` 返回的稳定本机 `deviceId`）获得当前设备标识，**不随页面刷新随机漂移**。
2. **拉取待处理清单**：每拍先读 `GET /api/auto-review/dashboard`（同时支持按 `batchId` / `jiraKey` / 当前用户活跃单过滤），把 PSB 作为唯一真相源合并到内存视图（不再仅依赖本地 `kv.runs`！）。
3. **本机可执行性判定**：
   - 跳过终态（`completed` / `cancelled`）与人工等待态（`paused_local_limit` / `paused_remote_manual` / `waiting_human_approval` / `paused_cleanup_blocked` / `outcome_unknown`）。
   - `targetType === 'local_p4'`：**仅当**该单的 `sourceDeviceId === selfDeviceId`（或本机 `readSessionBinding(run.sessionId)` 存在且 `workingDir === run.targetKey` 且非远程/非只读）时才尝试 `claim`；其它设备/协作者绝不抢占本机 P4 盘上操作。
   - `targetType === 'psb_remote_git'`：发起人或已授权协作者均可尝试 `claim`，由 PSB 原子锁保证任意时刻全局仅 1 个消费者推进。
4. **租约包裹执行**：
   ```text
   claim(runId, deviceId)
     ├─ 409 LEASE_HELD → 跳过本单，不报错
     └─ 200 { leaseToken } →
          启动 30s heartbeat 定时器（若收到 409 LEASE_LOST 则置 aborted=true 中止当前步骤）
          try { advanceSingleStep(run, leaseToken) }
          finally { clearInterval(hb); await release(runId, leaseToken, deviceId).catch(() => {}) }
   ```
5. **多仓并发度控制**：消费循环按仓顺序或有界并发（建议并发度 = 2，同本地 `workingDir` 串行）推进，互不阻塞，单个仓库卡住或报错不会拖垮同批次其他仓库。

---

## 9. 安全边界与向后兼容策略

| 维度 | 约束与保障措施 |
| :--- | :--- |
| **Host 权限闸门** | `mekaP4HostRoute.ts` 新增的 `collect_candidate_workspaces` 与 `scan_candidate_changes` 严格限定 `approved.id === 'meka-workspace'`，且仅只读；**绝不**对 `meka-p4` 或其他插件开放；`meka-workspace/ghost.json` 无需新增高危权限声明，老用户升级零弹窗。 |
| **路径越权防护** | `scan_candidate_changes` 忽略外部目录信任，始终由 Host 现场重新查询 `originSessionId` 及其 Orca Team 合法本地目录白名单，再经 `workspaceDirectory()` + `containsPath()` 校验后调用只读 `inspectWorkspace`。 |
| **存量接口兼容** | 既有 `POST /api/auto-review/runs`、`GET /api/auto-review/runs`、`PATCH /progress`、`POST /submit-review`、`POST /actions`、`POST /cleanup-receipt` 保持 100% 签名与行为兼容；新字段均为可选；未传 `leaseToken` 且当前无他人活跃租约时照常放行。 |
| **存量数据兼容** | Migration `081_auto_review_multi_repo_lease.ts` 仅 `CREATE TABLE IF NOT EXISTS` 与 `CREATE INDEX IF NOT EXISTS`，零破坏存量 `073-080` 表结构与历史单据；存量 `auto_review_runs` 无需回填即可正常展示与推进。 |
| **禁改文件红线** | 严禁触碰 `runtime-16/mcpr-project-manager/*`、`runtime-16/meka-p4/*`、`runtime-17/packages/remote-client/src/stream/{capture,encoders}.ts`；严禁碰 PSB 生产环境。 |
| **日志与隐私脱敏** | 租约 `leaseToken` 绝不写入服务端日志、审计明细或广播给其他客户端；`scan_candidate_changes` 审计仅记录目录数/文件计数，不打完整 diff 正文。 |
