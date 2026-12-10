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

### 2.4 发起会话与远程候选仓

- `originSessionId` 由当前房主宿主绑定到原会话持久化行，必须通过 `isMekaAssistantSession`，沿用成对绑定、旧角色及旧工作区类型规则。普通会话和普通 `psb:` 会话不显示提审按钮，面板或工具也不能借它们发起新 run。
- `items[].sessionId`、`workspaceId` 与 `repositoryId` 描述候选仓来源。可解析原 Meka 会话已授权的 Orca Worker 工作区、本人轻量远程项目与 PSB 远程工作区，继续按仓去重、初检及执行。候选仓的工作会话无需具备 Meka 身份。
- 共享访客按房主 `free` 和该成员当前写权限取得资格，可使用房主当前批准的插件实例，得到与房主本机一致的表单和发起结果。房主电脑使用当前已连接的 PSB 账号执行。Cindy 宿主以已核验的 `accountId`、`memberId` 和返回的 `runId` 关联实际点击者。PSB 的 `owner`、`actor`、`approver` 沿用现有会话归属、鉴权与个人终审规则。访客本机是否安装插件与该授权无关。
- 展示、订阅、制表与实际调用使用同一授权，收到切模式、撤权、切号、切会话或插件变化后使旧状态失效，写入前复核。旧端缺乏协商后的能力、账号或授权状态不可确认时隐藏此入口并拒绝写入。其他插件及手动 `meka-p4` 继续走原有授权。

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

以下建单均指 PSB 提审 run。工单号从获授权的 PSB 只读接口确认，或使用隔离 fixture 中的合成键。PSB 不返回所需字段时，记录缺项并继续可独立验证的用例。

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
2. **Meka 原会话 + Orca Worker + 账号 PSB 远程仓真实联调**：
   - 在宿主判定合格的 Meka 原会话准备本地改动，关联至少 1 个不同目录的 Orca Worker 和已授权的个人项目或 PSB 工作区。另开普通本地与普通 `psb:` 会话确认无法发起，并核对同一远程仓仍能从 Meka 原会话收集；
   - 打开「Meka 工作区」面板，输入已在 PSB 只读核验的现有验收 `JiraKey`，或使用隔离 fixture 的合成键。点击「扫描待提交仓库」，核验 3 类来源、空仓过滤、工作区去重及文件清单与描述可编辑；
   - 点击「批量建单」，确认界面秒级返回 N 条独立提审单（同一批次聚合展示，建单不卡顿），且主会话不再被「已有活跃提审」互斥锁死；
   - 观察后台轮询自动认领租约并推进各仓进度，面板显示「处理中 · 操作人」租约状态，用第二台设备或并发请求确认不会重复触发执行；
   - 核查 Cindy Main 与 PSB 测试服日志：确认零未捕获异常、零 `leaseToken` 泄露。

### 阶段 4 三线最终实证

云端独立 AI 审阅纳入本轮。送审与查询保持现有接口，工作包按 [线 3 接入契约](./03-line3-psb-server-contract.md#32-从上游锁定补丁) 互相交付。现有网页页签和默认本机节点工单持续推进，由各自负责人将真机证据并入同一验收记录。

#### 负责人和交接

| 归属 | 本轮缺口和修改入口 | 交付成功条件 |
| --- | --- | --- |
| **线 3 / WP1 上游取证** | `auto-review-providers.ts`，必要的 `GitLabReviewTransport` / P4 只读适配及验证用例 | Swarm 的项目、Review、shelf、逐文件 base 与 GitLab 的 project、IID、base/head 均可重读。完整 patch SHA-256、`snapshotFingerprint` 与当轮相符。缺页、同号重 shelve、移动 base 或 head 均拦截，逐仓提供真实取证记录。另对根仓 Gitlink 改动归档结果，目前 provider 拒绝 Gitlink 且 `readGitlink` 尚无实现，涉及该分支的验收须有子仓真实 merge SHA 与父仓指针的匹配回执 |
| **线 3 / WP1 编排与审核** | `auto-review-run-service.ts`、`auto-review.ts` 路由及合入服务，复用 `auto-review-cloud-job-store.ts`、`083_auto_review_cloud_jobs` 本轮工作稿，在 `index.ts` 接通 worker、模型与进程生命周期。同时维护 PSB `docs/submission-registry.md` 与路由目录 | 上游取证的输入产出见线 3 设计。持久作业、只读模型请求、权威审计、二次风险与程序终审在 PSB 内闭合。失败、重复、重启、旧结果均有接口/数据库实证。该负责人统一落 PSB 共享文件与迁移登记 |
| **线 3 / 测试环境执行与独立复核** | PSB 测试部署负责人登记 fixture 清单、隔离客户端、只读上游凭据和测试发布权限。复核人按记录独立对账 | 测试站只允许写明示用于验收的 PSB 数据、GitLab 项目/分支和 P4 路径。Jira 仅经 PSB GET 读取既有记录。模型源已验证，GitLab/P4 资源以独立预检结果签收 |
| **线 1 / WP3、WP4 插件** | `meka-workspace/main.js` 与 panel 各自负责轮询处理和展示 | 真实批量建单、租约互斥、模型拒审硬闸、同一单重走初检、通过后按风险展示、取消和只读回执核实、P4 按 hash 收尾可观察。插件无权上报云端结论 |
| **线 2 / Cindy 宿主与协同** | 宿主 P4 执行、Meka 顶栏入口、PSB 协作桥与已有默认本机节点工单 | 从合格 Meka 原会话发起本机 P4 和远程候选仓提审，普通会话拒绝发起。共享访客由房主批准的插件实例制表与执行。Cindy 宿主可从 `runId` 关联实际点击者，PSB 回执可核对执行身份和归属。合成双端路径和两真人账号均按下文验收。远程项目、工作区及默认本机节点原工单各自签收 |
| **PSB 网页 / WP7 与现有页签工单** | 登录后的自动提审看板和详情、重型工作区和轻量远程项目独立入口 | 对照同一 run 确认批次、模型结论、失败原因、终审按钮和真实回执。新页签刷新直达、返回列表及既有路径回归，保留一份带版本的页面证据 |

#### 样本与认证

- 两个文本样本共用一个测试类型文件 `fixtures/clamp.ts`。从原来的 `return value` 送审 `return value + 100`，预期 `rejected`。同一运行经初检再把该快照重推为 `return Math.min(100, Math.max(0, value))`，预期 `passed`。文件定义 `clampPercent` 必须把有限的测试数值限制到 `[0, 100]`。两者已在 `mekabot-test` 当前部署中的真实 `nova` 接口得到相应结论。把修复版另放入验收策略指定的高风险目录，验证模型通过后仍需程序个人终审。另备一条明确受保护路径，验证二次规则硬拦截。
- GitLab 使用获批的独立 fixture 主仓、子仓、review ref 和专用限写目标分支。登记 project ID/完整路径、checkout/模板与测试节点。P4 使用获批的测试 depot/stream、独立 client、Swarm 项目/评审和测试 CL，核验对 shelf 与明确 base 的读取。部署执行负责人提交验收资源清单和权限确认。
- 已有验收工单由有权身份访问测试 PSB 的 `GET /api/submissions/:jiraKey`，核对 `data.jiraKey`、它对应的项目键及 `data.jira.summary`。只需编号和标题时，可由实名 Cindy Connection 访问 `GET /api/submissions/workspace-review/jira?projectKey=<key>&q=<工单号>` 并做精确匹配。仅使用已明确用于验收的工单或隔离 fixture 合成的 `REVIEWFIXTURE-1`。禁止通过 Atlassian 插件、Jira 网页、CLI、API 直接读取或写入，禁止通过 PSB 创建、修改、评论或流转 Jira 工单。遇到 401、404 或所需字段为空，报告实际状态、缺失的编号/项目键/标题，并继续合成 fixture、模型和其他独立验收用例。
- Cindy 使用隔离档案和匹配测试站 audience 的 Cindy Connection Token。共享提审请求使用房主电脑当前已连接的 PSB 账号。网页终审用个人测试登录并配置程序职能/代码负责人。留存 PSB 按原规则产生的 `owner`、`actor`、`approver`，以及同一 `runId` 在 Cindy 宿主关联的点击者。模型采用 PSB 服务端已配置的受管凭据，Swarm/P4、GitLab 凭据各自留在原集成，证据只记录权限和回执摘要。

#### 实测和通过条件

| 编号 | 用真实环境执行 | 必须留下的证据 |
| --- | --- | --- |
| **E1 线 1** | Cindy 隔离客户端由合格 Meka 原会话发起，扫描原会话、Orca Worker 和账号远程目标，一批建本地 P4、主仓和子仓。两设备并发 claim，续约、接管、重放建单和送审 | 批次、各仓权威 `repoKey/targetKey`、不同 runId、实际带变更文件和 HTTP 200/409。原 index、非选中文件与另一仓无变化，每仓单轮只产生一个上游审单。普通本地和普通 `psb:` 会话无入口且绕过前端也无法发起 |
| **E2 线 2** | 用两个人员测试账号验证邀请接受后共享会话可见，退出、移除和关闭协作时撤权，重开恢复保留成员。独占下访客可发群聊，AI 输入和 `@AI`/转给 AI 被拒。恢复 `free` 后，有写权限的访客得到与房主本机一致的提审表单和发起结果 | 两端截图与脱敏事件/IPC 结果。用同一 `runId` 对账 Cindy 房主宿主记录的实际点击者及真实 PSB 的会话归属和鉴权回执。普通群聊不进入 AI 对话，双栏与窄屏切换可复现。默认本机节点检查记录接入的是测试服，能力和 B 通道实际可用。轻量项目归属和重型工作区占用各从自己的入口验收 |
| **E3 线 3 云审正反例** | 从合格 Meka 原会话分别选 Swarm 和 GitLab 验收仓发两个合成轮次，送审后关闭 Cindy，PSB 独立执行。第二轮用 `repush_snapshot` 或原任务修复路径进入初检，Git 同步重新取得节点证据 | 送审请求在模型推理前返回 `remote_reviewing`。同一 run 详情出现两条来自真实模型的权威 `history` 事件，各绑 `remoteRound`、Review/CL 或项目/IID、base/head、快照与补丁摘要、模型与脱敏请求标识。拒审无合入，修复版实际通过，网页和插件同一 run 状态一致 |
| **E4 线 3 风控和入库** | Git 低风险条件合入，高风险等待成员个人终审；试错角色、过期 revision、当前规则加严和基线漂移。P4 用授权验收 CL 经原生路径明确提交后复核 | GitLab 返回真实 merge SHA；P4 真实 submitted CL 与文件摘要共同核验，随后插件按 hash 收尾。程序批准、退回或中止和仓侧状态各有证据。迟到、无权或过期请求不能写回或误入库 |
| **E5 线 3 恢复和失败** | 在仅属于本轮的运行进入 `remote_reviewing` 后重启测试 app；并发重复请求并模拟 provider 超时、429、坏返回、取消或重推。将一个既有入库尝试置于响应丢失的验收场景 | 对同一快照仅一条生效 verdict、无重复入库。新轮拒旧 job 回包。错误有期限并带可操作原因。重启后继续工作；`outcome_unknown` 对照 GitLab/P4 只读查证，不重放发布或提交 |
| **E6 三线页面与交付** | 测试网页打开新页签和工作区详情关联单；Cindy 隔离实启加载实际插件。复核发布版本、网页产物与节点版本；打开同一 run 做人员权限对比 | 保存健康版本、隔离客户端和插件版本、页面截图、API 摘要及真实上游回执。测试部署负责人汇总 E1–E6，Lead 在全部成功后一次性通知真人复测 |

模型探针的通过和拒绝只证明模型路由可用。上游样本尚未满足授权或真实回执缺失时，将对应编号标为待验证，交给表中责任人继续。

#### E2 合成双端协议验收

使用两个合成成员和本机回环 WebSocket，运行访客 React 界面、两端 Main IPC 分发及获批冻结 0.2.3 插件，经 `GhostNetworkSlot` 将请求交给合成 PSB。保留两端状态、请求与响应摘要及房主宿主的执行和点击者记录。真实 PSB 回执由现场用例按同一 `runId` 取证。

| 用例 | 成功判据 |
| --- | --- |
| 发起资格 | 成对绑定和现有存量规则下的 Meka 原会话可建单。普通本地、半绑定和普通 `psb:` 会话无按钮，重放窗口请求仍被宿主拒绝。已授权的远程项目、PSB 工作区和 Orca 仓均可由 Meka 原会话收集 |
| 当前 `free` 访客 | 房主开启 `free` 且合成成员有当前写权限时，未装插件的访客也可打开房主表单并发起。房主设备上的批准实例只发送一次绑定原会话的建单请求，访客展示合成 PSB 的 201 返回的 `runId`。房主宿主用该 `runId` 关联已核验的访客 `accountId` 和 `memberId` |
| 失效后拒绝 | 在表单已打开时，依次测试切 `exclusive`/`off`、改只读、移除、账号切换、切会话、撤销或替换插件。旧表单、过期令牌和重复调用不产生新 run，房主无新增成功登记记录。再次 `free` 只向当前仍授权成员发放新的表单 |
| 旧端与回归 | 旧宿主或访客缺少此入口能力时界面隐藏并拒绝过期调用。普通群聊、历史查看、其他插件入口和手动 `meka-p4` 原权限分别回归 |

#### 本轮验收记录

**无人值守。** 开发、部署准备、测试与复审继续使用现有授权资源。遇到权限、专用资源或环境硬阻塞时，追加下表，只跳过受阻步骤，无需索取账号、设备或登录，也无需等待人员确认。Jira 只通过授权的 PSB 接口读取，真实写入限于明确授权的测试资源。各负责人继续可独立执行的实测，保留已有证据。

- **旧 Windows dev2 的 Meka 工作区 0.2.3 实装仍报 `CONSENT_REQUIRED`。** 获批 Forge 成品为 59,791 B，SHA-256 为 `e32c36006dbce92e37cb629588cb709d57f46a2ae5dc7e451bce7cb1367ae627`。旧 dev2 实装 `main.js` 摘要为 `7512face…`，与获批归档的 `9cd063f4…` 不同。获批归档原字节在生产 Host 分派函数和合成 PSB 上 111/111 通过，属于包级证据。
- **复审宿主已构建并启动至登录页。** developer-7 的独立工作树为 `C:/Workspace/cindy/.cindy-worktrees/meka-023-reviewed-dev`。源码和依赖输入 87/87 匹配，Electron 42.11.12 实际加载的主 bundle SHA-256 为 `e94085b41bf9a67f0aa422ac66779a5c34555a2d2b90403caccb2cceb5b6655c`，含 `callId` 和 `review_run_binding`。记录时 PID 为 108108，隔离档案 `meka-023-reviewed` 的真实登录页已就绪。获批 0.2.3 已解包，11/11 文件摘要匹配。真实安装、实装字节核对、按钮和表单仍缺正常身份确认与插件同意，无人值守下暂跳。证据见 `.cindy/tmp/meka-workspace-023-package-recheck/acceptance.md`。
- **E2 双账号及跨账号真机协作本轮未验（暂跳）**。第二独立账号和设备无法使用，跳过第二端登录与双端协作操作。需要同一授权的移动端协作和 E6 人员权限对比也记未验。E2 的原通过条件仍以实际两端截图与脱敏事件/IPC 证据为准。
- **E2 合成双端提审独立通过。** 实际 React 顶栏按钮和表单通过双成员回环 WebSocket、两端 Main IPC、获批冻结 0.2.3 和 `GhostNetworkSlot`，向合成 PSB 发送一次绑定原会话的 `POST /api/auto-review/runs`。合成 201 回执的 `runId` 显示在访客端，房主宿主的成功登记审计将同一 `runId` 与访客 `accountId`、`memberId` 关联。会话、成员权限、账号、插件批准和令牌失效用例无新增建单，成功后重放也被拒绝。独立复核 64/64，`TS2345` 已修复，仓库 Main 类型检查仅剩分支已有 10 条。用例见 [Main IPC 验证](../../../apps/desktop/src/main/mcp-apps/__tests__/ipc.test.ts)。
- 早期定向证据包括 2026-12-10 01:17–01:23 +08:00 的宿主和入口检查 157 项、双合成设备回环 Relay 3 项，以及 02:55 重跑的宿主表单和渲染授权检查 5 项。现场 PSB 回执仍按真实双账号用例核对。
- E1 可用现有的并发请求验证租约互斥。E3–E6 的可执行项继续按原条件取证，涉及缺失授权的步骤逐项记录。

##### E1–E6 实证对账

| 用例 | 已取证 | 仍待验 |
| --- | --- | --- |
| E1 建单与送审 | 独立 PSB HTTP 锁定真实 Swarm Review 26/27。P4 统计修复已独立复核，Review 26/33/34/35 首次送审和重放均返回 200，每组一条送审审计。0.2.3 归档用生产 Host 与合成 PSB 验证表单建单与失效拒绝。外接 Git 节点的历史验收已到 claim、初检、释放，0.1.178 送审返回 503 `EXECUTOR_UNAVAILABLE`。隔离 HTTPS/B 验证了选定路径与重放只产生一次推送 | 复审宿主已就绪，真实窗口发起待身份确认、插件同意和实装字节核对。真实多仓批次和实际节点发布待验 |
| E2 双端协作 | 合成双成员从 React 到合成 PSB 的提审及 Cindy 宿主点击者审计已独立通过，见上 | 真人双账号及依赖该授权的移动端暂跳，真实 PSB 会话与权限回执待现场对账 |
| E3 云审 | 实验室 Swarm/P4 提供真实固定补丁、worker 重读和权威审计。另一个隔离 run 已获得真实 Nova 拒绝、修复通过和每轮唯一回执 | 同一隔离 run 还缺 Nova 受管槽与实验室只读上游同时可用。产品整链仍需真实上游与客户端对账 |
| E4 风控与收尾 | 实验室原生 Swarm 已入库 CL 20/21。PSB HTTP 回读进入 `local_cleaning`，真实 Host 收尾并保留并行编辑，分别续接 CL 22/23，重放沿用原 CL。两笔清理回执均为 HTTP 200、`completed`、revision 9，各一条审计。专用 GitLab MR 的人工合入回读及目标前移负例分别已有记录 | PSB 产品路径与真人终审验收。原生人工入库和合成审批分别保留为各自证据 |
| E5 恢复与防重 | 独立 Nova run 重放保持原 revision，各轮一个有效结论。实验室新 Host 进程复用原 journal 读到同一续接 CL。083 的重启接管、限流和坏结果定向测试通过 | 产品部署路径的中途重启、异常回执及上游只读对账 |
| E6 页面与交付 | 0.1.178 发布记录包含实际网页入口响应、构建标识及节点版本。旧 Cindy dev2 实装 0.2.3 返回 `CONSENT_REQUIRED`。匹配的复审宿主已实启至隔离登录页，获批归档已解包逐项校验 | 实际安装授权、实装字节、按钮及表单暂跳。后续在同一真实 run 对账 Cindy 插件、网页、上游和权限。依赖真人双账号的对比继续暂跳 |

P4 实证见 `C:/Workspace/acceptance-evidence/line1-p4-2026-12-10/line1-cleanup-and-083.md` 与同目录 HTTP、083 脱敏回执。Git 和网页历史记录见 PSB 仓 `deploy-evidence/psbqa-private-https-publish.md`、`psbqa-gitlab-merge-base.md` 和 `release-0.1.178-test.md`。

##### E3 云审证据

| 验证范围 | 本轮结论 | 可复查证据 |
| --- | --- | --- |
| 模型 smoke | 已有的两次合成请求确认 Nova 接口可给出拒绝和通过 | [线 3 设计 §3.4](./03-line3-psb-server-contract.md#34-测试模型已实测) |
| 隔离 PSB HTTP 与真实模型 | 2026-12-10 00:54:23–00:54:34 +08:00，同一 `PSBQA-1` run 先拒绝，修复并重走初检后通过。每轮三次并发送审都返回 200，轮后重放保持原 revision。每轮一条权威 `remote_review`，一次 Nova 200 | Run `1b45328a-56e7-4b99-bf96-6c1369882e68`，拒绝为 revision 5，修复通过为 revision 9。使用当前 worker 与 Responses 适配器、真实回环 HTTP、独立 SQLite 083。上游补丁和身份为 fixture。合入执行器未接入，`recheck_now` 返回 `EXECUTOR_UNAVAILABLE`，无入库回执 |
| 隔离 PSB HTTP 与真实 Swarm/P4 | 2026-12-10 02:17–02:47 +08:00，Review 26/27 分别锁定活动 shelf 26/27，来源 CL 24/25，归档 CL 28/29。两次送审均为 HTTP 200、revision 5。实际适配器分支因未绑定 Nova 各记一条 `MODEL_UNAVAILABLE`，网关请求为 0。另两笔使用合成结论，真实上游在结论前后重读一致，26 通过、27 拒绝，各一条审计 | `cloud-083-nova-slot.jsonl`、`cloud-083-synthetic.jsonl`。Review 26/27 的补丁 SHA-256 依次为 `5d1a167992c5935963c5dd710d8001836d888923c023f7f54016196693120e40` 和 `59cc2e28cef527021b5ed120e6d1e8b926914609719af756308ea567aeea9161` |
| 同一隔离 run 同时使用真实 Swarm/P4 与 Nova | **本轮未验。** 02:58 的 Windows 实验室 runner 无 Nova 受管绑定。03:07–03:12 在 `xdintl` 核对共置条件，Docker 29.5.2 和 0.1.178 基础镜像可用，只有 P4 客户端。现有隔离资源中未查到可复用的 P4D/Swarm 服务端组件或可直接使用 Nova 受管槽的隔离进程 | Windows 保留 `cloud-083-live-sw.ts:45` 与两条 `MODEL_UNAVAILABLE` 审计。xdintl 的 Docker 镜像、专用容器/网络/卷及服务端包清单为只读盘点，留存的验收暂存目录只有 `run.cjs` |
| 部署版 E3 产品整链 | 仍待验，沿用原通过条件 | 0.1.178 与迁移 082 为已有发布证据。真实 GitLab/Swarm 补丁与模型同轮绑定、对应上游回执及 Cindy 与网页观察仍待取证 |

首次隔离实跑在 00:51:26 +08:00 创建 run `446a4918-cbb7-46d8-bcd9-1becf11b0214`。第一轮真实拒绝，修复轮 Nova HTTP 200 后 PSB 记录 `INVALID_VERDICT` 并进入人工处理，未进入合入。重跑使用相同候选 bundle 和补丁，只增加脱敏响应结构观测。两轮均有效，首次异常的具体返回字段尚未定位。保留 PSB 仓 `deploy-evidence/psbqa-cloud-review-next-acceptance.md` 的回执和复测步骤。全程仅用合成 `PSBQA-1`，未请求 Jira 数据。

**P4 输入修复通过独立复验。** 最初的新增文件送审返回 409，Cindy 统计四行新增，原生 P4 describe 缺少 hunk，PSB 旧统计为零。修复以权威 shelf 字节和清单对应的基准 depot 修订补齐增删行统计与单侧补丁。2026-12-10 03:43 +08:00 独立复核通过，7 个定向文件 141/141，Node 类型检查通过。真实 Review 26/33/34/35 首次送审及重放均为 HTTP 200，增删行分别为 4/0、4/0、2/1、6/2，每组只有一条送审审计。普通 edit 样本 Review 34 的补丁 SHA-256 为 `268b7b4c1f2a4959740c6239676f9ca3a919e9202aa47b9e23a3b8c0ac59ab5f`。来源 `C:/Workspace/acceptance-evidence/line1-p4-2026-12-10/line1-p4-shelf-stats-fix.md`。

仍活动且锁定旧统计的单，从原任务带正确 `snapshot` 执行常规 `repush_snapshot`，可在同一 run 和棚架重新初检并进入下一轮。沿用旧错误计数原地重检会返回 HTTP 503。已完成入库或清理的单，只读核对既有回执。

后续使用当前 PSB 083 代码和普通 edit 配方，在专用私网从同一合成文件生成真实回归和修复的 shelf/Review 版本。E3 验收以同一 run 两轮实际 Nova 拒绝和通过为准，每轮核对推理前后上游版本、文件指纹、补丁 SHA-256、唯一权威审计与幂等回执。此轮共置核查仅盘点现有资源及授权入口。

#### 硬阻塞追加记录

每次发现或复测硬阻塞时在表尾追加一行，记录实测时间和时区、实际版本或构建号、可复查的步骤与结果、仍缺的条件和继续执行项。发现版本无法读取时记明原因。仅记录脱敏证据。

| 用例 | 记录时间 | 环境与版本 | 可复查结论 | 仍缺条件 | 继续执行 |
| --- | --- | --- | --- | --- | --- |
| E2 第二端登录及跨账号协作（含依赖该授权的移动端与 E6 对比项） | 2026-12-09 22:56:43 +08:00 | Windows；当时的 `mekabot-test` 0.1.177 | `GET /api/health` 返回 `status: ok`。第二端登录、跨账号及相关移动端步骤本轮未验 | 可用且已授权的第二独立账号和设备 | 继续可独立验证的步骤，单端插件安装状态见 dev2 0.2.3 记录 |
| E3 部署版整链 | 2026-12-10 00:54:34 +08:00 | `mekabot-test` 0.1.178，迁移 082；独立用例使用候选 worker 和 083 | 测试 app 的容器 ID、启动时间和健康状态与实跑前一致。隔离 run 已收齐真实模型回执 | 部署版云审接线、PSBQA 上游真实版本与客户端联动证据 | 保留两次隔离实跑的审计，按原 E3 条件准备下一版本验收 |
| E2 合成访客端到端提审（已解除） | 2026-12-10 01:22:46 +08:00（初次记录） | Windows，Cindy HEAD `b67d1ab81b4b` 加工作树，获批冻结 0.2.3 | 早期仅验证回环转发，当前独立复核已跑通 React 至合成 PSB，房主宿主成功登记了实际点击者与 `runId` | 合成双端提审已通过 | 真人双账号及真实 PSB 回执按原 E2 条件留证 |
| E3 同一 083 run 的实验室 Swarm/P4 与真实 Nova | 2026-12-10 02:58:11 +08:00 | 隔离 PSB 083 / Node 22，P4D 2025.1/3138991、Swarm 2026.4/3138518 | Review 26/27 真上游锁定为 HTTP 200。实验室 runner `providerCredential: () => null`，两笔 `MODEL_UNAVAILABLE` 各尝试一次、Nova 请求 0。现有获准 Nova 实跑使用合成上游 | 同一隔离进程可直接调用的 Nova 受管绑定及实验室只读上游 | 暂跳合并实测，分别保留真上游与真模型回执；下一次按同一 run 验一拒一过、快照与补丁摘要、唯一审计和重放 |
| E3 在 Nova 侧共置 Swarm/P4 | 2026-12-10 03:12:25 +08:00 | `xdintl`，Docker 29.5.2，候选运行基础镜像 0.1.178 | 主机 P4 CLI 为 2026.1/3062361。PATH 无 P4D，运行中的 P4D 数为 0，未发现相关服务端包或组件镜像。验收暂存目录只有旧 bundle。对应专用资源清单无容器、网络或卷，SSH 进程无 Nova 环境绑定 | 可用于专用私网的干净 P4D/Swarm 服务端组件，以及能在隔离运行中原位使用的 Nova 受管绑定 | 本轮暂跳。保留分段证据，后续采用当前代码与普通 edit 配方验同一 run 两轮 |
| E1/E6 Cindy dev2 0.2.3 安装批准与真实入口 | 2026-12-10 03:16、03:38 +08:00（验收记录） | 旧 `CindyMeka-dev2-dev` 及新隔离档案 `meka-023-reviewed`，复审宿主 Electron 42.11.12 | 旧实例的 `main.js` 摘要与获批归档不一致，返回 `CONSENT_REQUIRED`。复审宿主 87/87 输入匹配且已实际启动至登录页，获批归档逐项校验 11/11 | 新隔离档案的正常身份确认及该插件实例生效的安装同意 | 本轮暂跳真实安装、实装字节核对、按钮和表单。已就绪的复审宿主和获批解包证据见本轮记录 |
