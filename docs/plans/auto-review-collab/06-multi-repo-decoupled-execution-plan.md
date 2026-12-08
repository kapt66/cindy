# 多仓「一仓一单」与建单/处理分离 — 分包并行执行计划与实测验收方案

> **文档编号**：`06-multi-repo-decoupled-execution-plan`  
> **对应设计文档**：`docs/plans/auto-review-collab/05-multi-repo-decoupled-design.md`  
> **执行模式**：4 个文件 100% 互斥的并行开发工作包（WP1 ~ WP4）→ 代码审查与定向单测 → PSB 测试服实部署与真实 API 实测 → 本地 Cindy Dev 实启端到端验证。

---

## 1. 跨仓并行工作包总览（零文件冲突矩阵）

| 工作包 | 所属仓库 | 负责人角色 | 核心交付 | 前置依赖 |
| :--- | :--- | :--- | :--- | :--- |
| **WP1** | PSB 服务端（`runtime-17`） | PSB 后端工程师 | Migration `081` + 候选仓权威解析与唯一 Key 分配 + 批量建单（一仓一单）+ 原子 Claim/Heartbeat/Release 租约协议 | 无（立即启动） |
| **WP2** | Cindy 客户端（主仓） | Cindy 宿主工程师 | `meka-p4` Host 只读扩展：`collect_candidate_workspaces`（主会话 + Orca Worker + 关联远程工作区）与 `scan_candidate_changes`（受控本地扫描） | 无（立即启动） |
| **WP3** | Meka 插件（`runtime-16`） | 插件核心工程师 | `meka-workspace/main.js` 重构：解除单会话单单互斥、建单 3 步即止、独立轮询消费者接入 Claim/Heartbeat/Release、多仓变更扫描与相关性分析 | 按冻结 Wire 契约与 WP1/WP2 并行开发 |
| **WP4** | Meka 插件（`runtime-16`） | 插件面板工程师 | `meka-workspace/panel.{html,js,css}` 与 `locales/*.json`：多仓扫描→勾选文件/编辑描述→批量建单交互；看板按批次/Jira 聚合展示与活跃租约持有人状态 | 按冻结 `BroadcastChannel` 契约与 WP3 并行开发 |

**文件互斥性校验**：
- **WP1** 仅修改 `runtime-17/packages/server/**`；
- **WP2** 仅修改 Cindy 仓 `apps/desktop/src/main/cindy-brain/**` 与对应单测；
- **WP3** 仅修改 `runtime-16/meka-workspace/main.js` 及 `meka-workspace/.dev/tests/meka-workspace.test.ts`；
- **WP4** 仅修改 `runtime-16/meka-workspace/panel.{html,js,css}`、`locales/{zh-CN,en}.json` 及 `meka-workspace/.dev/tests/meka-workspace-panel.test.ts`。
- **四个工作包文件清单交集严格为空（0 冲突）**，可 100% 同时派发并行施工。

---

## 2. 冻结 Wire 契约（并行开发唯一真相源）

### 2.1 PSB HTTP 契约（WP1 实现，WP3 消费）

所有新增路由必须登记在 `packages/server/src/http/review-collab-contract.ts` 的 `reviewCollabRoutes`（自动生效于 `auth-route-groups.ts` 与 `docs-catalog.ts`）：

1. **`POST /api/auto-review/candidates/resolve`**（`reviewCollabRoutes.candidatesResolve`）
   - Request:
     ```ts
     {
       projectKey: string;
       jiraKey: string;
       originSessionId: string;
       localCandidates?: Array<{
         sourceKind: 'main_session' | 'orca_worker';
         sessionId: string;
         canonicalDir: string;
         p4DepotRoot?: string;
         p4Client?: string;
       }>;
       linkedRemoteWorkspaces?: Array<{
         sourceKind: 'main_session' | 'orca_worker';
         sessionId: string;
         psbSessionId?: string;
         workspaceId: string;
       }>;
       includeAccountRemoteWorkspaces?: boolean; // 默认 true
       refreshRemoteVcs?: boolean;               // 默认 false
     }
     ```
   - Response (`200 { data: ... }`):
     ```ts
     {
       batchId: string; // PSB 预生成 UUID
       projectKey: string;
       jiraKey: string;
       candidates: Array<{
         targetType: 'local_p4' | 'psb_remote_git';
         repoKey: string;        // PSB 唯一权威分配
         targetKey: string;      // PSB 唯一权威分配
         depotRoot?: string | null;
         workspaceId?: string;
         repositoryId?: string;
         rootCheckout?: boolean;
         displayName: string;
         sourceKind: 'main_session' | 'orca_worker' | 'account_remote_workspace';
         sessionId: string;
         sourceSessionIds: string[];
         vcsState?: 'ready' | 'stale' | 'never_checked' | 'scanning' | 'local_pending';
         hasChanges?: boolean;
         changedFiles?: Array<{ path: string; action: 'add' | 'edit' | 'delete'; binary?: boolean }>;
         existingActiveRun?: { runId: string; pipelineStage: string; revision: number } | null;
       }>;
     }
     ```

2. **`POST /api/auto-review/runs/batch`**（`reviewCollabRoutes.batchCreate`）
   - Request:
     ```ts
     {
       projectKey: string;
       jiraKey: string;
       originSessionId: string;
       batchId: string;
       sourceDeviceId?: string;
       items: Array<{
         idempotencyKey: string;
         sourceKind: 'main_session' | 'orca_worker' | 'account_remote_workspace';
         sessionId: string;
         targetType: 'local_p4' | 'psb_remote_git';
         repoKey: string;
         targetKey: string;
         workspaceId?: string;
         repositoryId?: string;
         selectedPaths: string[]; // min 1
         description?: string;    // max 1000
         bindLocalSession?: true;
       }>; // 1..32
     }
     ```
   - Response (`200 { data: ... }`):
     ```ts
     {
       batchId: string;
       runs: Array<{ run: AutoReviewRun; attached: boolean }>;
     }
     ```

3. **原子租约三接口**：
   - `POST /api/auto-review/runs/:runId/claim`（`reviewCollabRoutes.claim`）
     - Request: `{ deviceId: string; expectedRevision?: number; expectedStage?: PipelineStage; ttlSeconds?: number }`
     - Response `200`: `{ data: { run: AutoReviewRun, lease: { leaseToken, ownerEmail, ownerName, deviceId, claimedStage, claimedAt, heartbeatAt, expiresAt } } }`
     - 冲突 `409`: `{ error: { code: 'CONFLICT', message: '...', details: { code: 'LEASE_HELD' | 'STAGE_NOT_CLAIMABLE' | 'REVISION_CONFLICT', activeLease?: { ownerEmail, ownerName, deviceId, claimedStage, expiresAt } } } }`
   - `POST /api/auto-review/runs/:runId/heartbeat`（`reviewCollabRoutes.heartbeat`）
     - Request: `{ leaseToken: string; deviceId: string; ttlSeconds?: number }`
     - Response `200`: `{ data: { lease: { leaseToken, ownerEmail, ownerName, deviceId, claimedStage, claimedAt, heartbeatAt, expiresAt } } }`
     - 冲突 `409`: `{ error: { code: 'CONFLICT', details: { code: 'LEASE_LOST' } } }`
   - `POST /api/auto-review/runs/:runId/release`（`reviewCollabRoutes.release`）
     - Request: `{ leaseToken: string; deviceId: string; reason?: string }`
     - Response `200`: `{ data: { released: boolean } }`
   - **已有写接口扩展**：`PATCH /progress`、`POST /submit-review`、`POST /cleanup-receipt` 请求体接受可选 `leaseToken?: string`；`GET /runs`、`GET /runs/:runId`、`GET /dashboard` 返回每条 Run 附带只读 `activeLease?: { ownerEmail, ownerName, deviceId, claimedStage, expiresAt } | null`（不含 `leaseToken`）与 `batchId?: string | null`、`description?: string | null`、`sourceDeviceId?: string | null`、`collaborators?: Array<{ email, name, role }>`。

### 2.2 Cindy Host `meka-p4` 契约（WP2 实现，WP3 消费）

仅当 `approved.id === 'meka-workspace'` 时放行以下 2 个只读 `action`：

1. `{ kind: 'meka-p4', action: 'collect_candidate_workspaces', sessionId: string }`
   - Response `{ ok: true, result: ... }`:
     ```ts
     {
       originSessionId: string;
       deviceId: string;
       localCandidates: Array<{
         sourceKind: 'main_session' | 'orca_worker';
         sessionId: string;
         sourceSessionIds: string[];
         canonicalDir: string;
         title?: string;
         workerLabel?: string;
       }>;
       linkedRemoteWorkspaces: Array<{
         sourceKind: 'main_session' | 'orca_worker';
         sessionId: string;
         sourceSessionIds: string[];
         psbSessionId: string;
         workspaceId: string;
         title?: string;
         workerLabel?: string;
       }>;
     }
     ```

2. `{ kind: 'meka-p4', action: 'scan_candidate_changes', sessionId: string, directories: string[] }`（最多 16 个目录）
   - Response `{ ok: true, result: ... }`:
     ```ts
     {
       originSessionId: string;
       results: Array<{
         directory: string;
         hasChanges: boolean;
         p4Client?: string;
         p4DepotRoot?: string;
         files: Array<{ path: string; action: 'add' | 'edit' | 'delete'; isBinary: boolean; changelist?: number }>;
         error?: string;
       }>;
     }
     ```

### 2.3 插件 `main.js` ↔ `panel.js` BroadcastChannel 契约（WP3 实现，WP4 消费）

在现有 `meka-workspace:ui` 通道上新增 2 个 `op`（保持既有 `get_state`/`refresh`/`start`/`action`/`get_settings`/`save_settings` 100% 兼容）：

1. `op: 'discover_candidates'`, payload: `{ sessionId, jiraKey, refreshRemoteVcs?: boolean, expectedEndpoint, expectedSettingsGeneration }`
   - 返回：`{ batchId, projectKey, jiraKey, originSessionId, dirtyCandidates: [...], skippedEmpty: [...], warnings: string[] }`，其中每个 `dirtyCandidate` 包含 `repoKey`、`targetKey`、`targetType`、`sourceKind`、`displayName`、`files[]`、`suggestedPaths[]`、`suggestedDescription`、`relevanceReason`、`existingActiveRun`。
2. `op: 'submit_batch'`, payload: `{ batchId, projectKey, jiraKey, originSessionId, items: [{ repoKey, targetKey, targetType, sourceKind, sessionId, workspaceId?, repositoryId?, selectedPaths, description }], expectedEndpoint, expectedSettingsGeneration }`
   - 返回：`{ batchId, createdCount, attachedCount, runs: ProjectedRun[] }`（建单即返回，随后后台轮询异步推进）。

---

## 3. 各工作包详细实施清单

### WP1：PSB 服务端（`runtime-17`）

- **独占修改/新建文件**：
  - `packages/server/src/infrastructure/db/migrations/081_auto_review_multi_repo_lease.ts`（新建）
  - `packages/server/src/infrastructure/db/migrations/index.ts`
  - `packages/server/src/http/review-collab-contract.ts`
  - `packages/server/src/http/docs-catalog.ts`
  - `packages/server/src/domain/auto-review.ts`
  - `packages/server/src/infrastructure/auto-review-store.ts`
  - `packages/server/src/infrastructure/review-route-inputs.ts`
  - `packages/server/src/application/auto-review-run-service.ts`
  - `packages/server/src/application/auto-review-candidate-service.ts`（新建：候选仓解析、PSB 唯一 Key 分配、账号远程工作区与子仓合并去重）
  - `packages/server/src/http/routes/auto-review.ts`
  - `packages/server/src/index.ts`（仅 `autoReview` 依赖注入区块，接入 `RemoteWorkspaceService` / `RemoteWorkspaceVcsService`）
  - 单测：`packages/server/src/application/auto-review-run-service.test.ts`、`packages/server/src/application/auto-review-candidate-service.test.ts`（新建）、`packages/server/src/http/routes/auto-review.test.ts`、`packages/server/src/http/docs-catalog-wiring.test.ts`、`packages/server/src/http/auth-route-policy.test.ts`
- **禁止触碰**：`packages/remote-client/src/stream/capture.ts`、`packages/remote-client/src/stream/encoders.ts`、既有迁移文件 `001`~`080`、PSB 生产环境配置。
- **必过单测清单**：
  1. 迁移 `081` 幂等升级 + 存量 `073-080` 数据零损坏。
  2. `candidates/resolve`：验证本地 P4 + 关联远程工作区 + 账号远程工作区（含主仓与子仓）三源合并去重，PSB 权威分配 `repoKey`/`targetKey`。
  3. `runs/batch`：单批次同时建本地 P4 + 远程主仓 + 远程子仓共 3 条独立 Run；同 `batchId` + `idempotencyKey` 重试幂等不重单；操作人/协作人由服务端填充。
  4. 原子 Claim/Lease：
     - A/B 并发 `claim` 同一 Run → 严格 1 成功 1 返 `409 LEASE_HELD`（且不泄露 `leaseToken`）；
     - 持有人 `heartbeat` 续约成功且 **不改变 `run.revision`**；
     - 非持有人带无效/无 `leaseToken` 调 `PATCH /progress` 被拒 `409 LEASE_CONFLICT`；
     - `release` 后 B 可立即 `claim`；
     - 租约过期（推进 mock clock > TTL）后 B 可自动抢占接管；
     - 无活跃租约时旧客户端不带 `leaseToken` 调 `PATCH /progress` 仍向后兼容通过。
  5. `auth-route-policy.test.ts` 与 `docs-catalog-wiring.test.ts` 全绿。

### WP2：Cindy 客户端宿主（主仓）

- **独占修改/新建文件**：
  - `apps/desktop/src/main/cindy-brain/mekaP4Slot.ts`（schema 增 `collect_candidate_workspaces` 与 `scan_candidate_changes`，分发给 `deps`）
  - `apps/desktop/src/main/cindy-brain/mekaP4HostRoute.ts`（严格限定 `approved.id === 'meka-workspace'` 实现两项只读能力与目录白名单校验）
  - `apps/desktop/src/main/cindy-brain/index.ts`（仅 `dispatchMekaP4HostRequest` 接线区块：注入 Orca Team/Worker 查询回调与本机稳定 `deviceId` 读取器）
  - 单测：`apps/desktop/src/main/cindy-brain/__tests__/mekaP4Slot.test.ts`、`apps/desktop/src/main/cindy-brain/__tests__/mekaP4HostRoute.test.ts`
- **禁止触碰**：`apps/desktop/src/main/localDb/schema.ts`（零 SQLite 迁移）、非 `mekaP4` 相关业务代码、其他插件宿主通道。
- **必过单测清单**：
  1. 权限隔离：`meka-p4` 或未知插件调用 `collect_candidate_workspaces` / `scan_candidate_changes` 必须返回 `PERMISSION_DENIED`。
  2. Orca 收集与去重：Lead 视角收集全部本机/PSB Worker；Worker 视角反查同队 Lead 与兄弟 Worker；自动剔除 `deviceLinkDeviceId`（跨人共享）与 `executionDeviceId`（他人/异机本地 Worker）；相同 `canonicalDir` 合并去重。
  3. 路径防越权：`scan_candidate_changes` 传入不在该会话或其 Orca 团队内的任意路径（如 `C:/Windows` 或其他无关项目目录）必须拒绝，仅扫描授权目录并准确返回 `hasChanges` 与文件清单。
  4. `pnpm --filter desktop typecheck` + `pnpm check:host-channels` 通过。

### WP3：`meka-workspace` 插件主逻辑（`runtime-16`）

- **独占修改/新建文件**：
  - `meka-workspace/main.js`
  - `meka-workspace/.dev/tests/meka-workspace.test.ts`
- **禁止触碰**：`mcpr-project-manager/*`、`meka-p4/*`、`meka-workspace/panel.*`、`meka-workspace/ghost.json`（不新增需重新授权的权限）。
- **核心改造与必过单测清单**：
  1. **建单 3 步即止**：实现 `discoverCandidates`（调 `collect_candidate_workspaces` → `POST /candidates/resolve` → `scan_candidate_changes` → 剔除空仓 → 基于 `jiraKey` + 会话历史生成 `suggestedPaths`/`suggestedDescription`）与 `submitBatch`（过滤已勾选有文件仓库 → `POST /runs/batch` → **立即返回，绝不调用 `advance`**）；移除 `start()` 中「一会话仅允许一条活跃单」的硬拦截。
  2. **独立轮询消费者 + 租约守门**：`refresh()` 从 PSB 拉取活跃单列表，判定本机可执行性后，对每条待推进 Run 执行 `claim → heartbeat(30s) → advanceSingleStep(带 leaseToken) → release`；遇 `409 LEASE_HELD` 静默跳过，遇 `409 LEASE_LOST` 中止当前步骤，多仓互不阻塞。
  3. **单测覆盖**：
     - 单会话一次建 3 个仓（本地 P4 + 远程主仓 + 远程子仓），验证空仓被过滤且建单过程零调用 `advance`；
     - 两个模拟实例并发轮询同一条 Run，验证仅抢到 `claim` 的实例推进、另一实例收到 `409 LEASE_HELD` 跳过；
     - 验证 `heartbeat` 定时触发、`finally` 必调用 `release`、非本机 `local_p4` 不抢锁。

### WP4：`meka-workspace` 插件面板 UI（`runtime-16`）

- **独占修改/新建文件**：
  - `meka-workspace/panel.html`
  - `meka-workspace/panel.js`
  - `meka-workspace/panel.css`
  - `meka-workspace/locales/zh-CN.json`
  - `meka-workspace/locales/en.json`
  - `meka-workspace/.dev/tests/meka-workspace-panel.test.ts`
- **禁止触碰**：`mcpr-project-manager/*`、`meka-p4/*`、`meka-workspace/main.js`。
- **核心改造与必过单测清单**：
  1. **三步多仓建单交互**：输入 `JiraKey` 点击「扫描待提交仓库」→ 展示多仓确认列表（来源徽章：主会话 / 协同 Worker / 云端工作区；PSB 权威 `repoKey`；可勾选仓库、展开勾选文件、编辑各仓描述；空仓折叠提示；支持显式点「刷新云端工作区变更」）→ 点击「批量建单（N 个仓库）」→ 展示建单回执并切入看板。
  2. **看板按批次/Jira 分组与租约状态**：支持按批次（`batchId`）或 `JiraKey` 归组展示多仓进度卡片；当 `run.activeLease` 非空时显示「处理中 · `<ownerName>`」状态徽章；严禁使用禁用品牌词。
  3. **单测覆盖**：多仓勾选与空仓过滤交互、取消全部文件时禁用提交按钮、批量建单触发 `submit_batch`、看板批次分组与活跃租约徽章渲染。

---

## 4. 真实实测验收方案（绝不口头宣称完成）

全部 WP 合并且各自单测 + 类型检查 + 门禁全绿后，**必须**按以下 3 阶段执行真实环境实测并留存命令输出/日志证据：

### 阶段 1：三仓静态门禁与定向单测

1. **PSB 仓（`runtime-17`）**：
   - 执行 `auto-review-run-service.test.ts`、`auto-review-candidate-service.test.ts`、`auto-review.test.ts`、`auth-route-policy.test.ts`、`docs-catalog-wiring.test.ts` 及包级 `typecheck`。
2. **Cindy 仓**：
   - 执行 `mekaP4Slot.test.ts`、`mekaP4HostRoute.test.ts`、`pnpm --filter desktop typecheck`、`pnpm check:host-channels`、`pnpm check:brand-terminology`。
3. **Meka Plugins 仓（`runtime-16`）**：
   - 执行 `meka-workspace/.dev/tests/meka-workspace.test.ts` 与 `meka-workspace-panel.test.ts`。

### 阶段 2：PSB 测试服部署与真实 HTTP 接口实测

> **红线**：仅部署至测试服 `https://mekabot-test.meka.pawdy.fun/`，**严禁触碰生产环境**。

使用真实测试账号凭证通过 `curl` / `node` 脚本逐项验证并记录 HTTP 状态码与响应体摘要：

| 用例编号 | 真实接口与操作 | 预期硬验收标准 |
| :--- | :--- | :--- |
| **API-1** | `POST /api/auto-review/candidates/resolve`（携带本地 P4 候选 + `includeAccountRemoteWorkspaces: true`） | 返回 `200`，由 PSB 分配权威 `repoKey`/`targetKey` 与 `batchId`，同工作区去重无重复项 |
| **API-2** | `POST /api/auto-review/runs/batch`（同一 `originSessionId` 一次提交 ≥ 2 个不同 `repoKey` 仓） | 返回 `200`，成功创建 N 条独立 `AutoReviewRun`（相同 `batchId`、独立 `id`、均处于 `collecting`、`authorizedPaths` 已写入）；带相同 `batchId`+`idempotencyKey` 重放返回相同 `runId` 且 `attached: true` |
| **API-3** | **并发双 Claim 互斥实测**：`Promise.all` 同时以 `device-A` 与 `device-B` 调 `POST /api/auto-review/runs/:runId/claim` | 严格 1 个返回 `200`（含 `leaseToken`），另 1 个返回 `409 LEASE_HELD`（含 `activeLease` 但**绝不含 `leaseToken`**） |
| **API-4** | `device-A` 调 `POST /heartbeat`，同时 `device-B` 不带有效 `leaseToken` 调 `PATCH /progress` | `device-A` 续约 `200` 且 `run.revision` 保持不变；`device-B` 被拒 `409 LEASE_CONFLICT` |
| **API-5** | `device-A` 调 `POST /release` 后，`device-B` 立即调 `POST /claim` | `release` 返回 `200 { released: true }`，`device-B` 立即 `claim` 成功返回新 `leaseToken` |
| **API-6** | **超时自动接管实测**：`device-B` 以 `ttlSeconds: 30` 认领后不续约，等待 31s 后 `device-A` 调 `POST /claim` | 31s 后 `device-A` 原子接管成功（`200`），旧 `device-B` 再调 `heartbeat` 返回 `409 LEASE_LOST` |
| **API-7** | 存量兼容回归：`POST /api/auto-review/runs` 旧单仓建单 + 无租约 `PATCH /progress` | 100% 保持既有行为返回 `200` |

### 阶段 3：本地 Cindy Dev 实启端到端验证

1. 以 `CINDY_MEKA_PSB_HOST=mekabot-test.meka.pawdy.fun` 启动 Cindy Desktop Dev（连接测试服并加载最新 `meka-workspace` 开发插件）。
2. **单会话 + Orca Worker + 账号 PSB 远程工作区真实联调**：
   - 在主会话下准备本地改动 + 启动至少 1 个不同目录的 Orca Worker 改动 + 确保账号下存在至少 1 个 PSB 远程工作区；
   - 打开「Meka 工作区」面板输入测试 `JiraKey` 点击「扫描待提交仓库」，核验 3 类来源全部出现、空仓被自动剔除、重复工作区已去重、文件清单与描述可勾选微调；
   - 点击「批量建单」，确认界面秒级返回 N 条独立提审单（同一批次聚合展示，建单不卡顿），且主会话不再被「已有活跃提审」互斥锁死；
   - 观察后台轮询自动认领租约并推进各仓进度，面板显示「处理中 · 操作人」租约状态，用第二台设备或并发请求确认不会重复触发执行；
   - 核查 Cindy Main 与 PSB 测试服日志：确认零未捕获异常、零 `leaseToken` 泄露。
