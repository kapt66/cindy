# 远程项目双轨制（PSB / MCPR）+ Orca Worker PSB 绑定 — 执行计划与联调验收方案

> **文档编号**：`08-remote-project-dual-track-plan`  
> **对应设计文档**：`docs/plans/auto-review-collab/07-remote-project-dual-track-design.md`  
> **整体规划衔接**：接续 `06-multi-repo-decoupled-execution-plan.md` 中的 **WP1 ~ WP4**，新增 **WP5** 与 **WP6**，全 6 个工作包文件 100% 互斥，支持并行施工与统一实测验收。

---

## 1. 全量 6 工作包零冲突矩阵（WP1~WP4 + WP5~WP6）

| 工作包 | 所属仓库 | 独占文件范围 | 与其他 WP 交集 |
| :--- | :--- | :--- | :---: |
| **WP1** | PSB (`runtime-17`) | `packages/server/src/**`（`081` 迁移 + 候选仓解析 + 批量建单 + 原子 Claim/Lease） | **0 冲突** |
| **WP2** | Cindy 主仓 | `main/cindy-brain/mekaP4Slot.ts`、`mekaP4HostRoute.ts`、`cindy-brain/index.ts` + 对应单测 | **0 冲突** |
| **WP3** | Plugins (`runtime-16`) | `meka-workspace/main.js` + `meka-workspace.test.ts` | **0 冲突** |
| **WP4** | Plugins (`runtime-16`) | `meka-workspace/panel.{html,js,css}`、`locales/*` + `meka-workspace-panel.test.ts` | **0 冲突** |
| **WP5** | Cindy 主仓 | `packages/plugin-protocol/src/mcpr-plugin-capability.ts`、`shared/remoteProjectBackend.ts`、`shared/meka-settings.ts`、`main/meka-settings/*`、`main/maker-ipc/mekaWorkerTarget.ts`、`main/maker-ipc/register.ts`、`main/cindy-brain/psbRemoteProjectBridge.ts`、`main/cindy-brain/mcprSlot.ts`、`preload/ghostPreload.ts` + 对应单测 | **0 冲突**（不碰 `cindy-brain/index.ts`、`mekaP4Slot.ts`、`mekaP4HostRoute.ts`） |
| **WP6** | Plugins (`runtime-16`) | `mcpr-project-manager/**`（严格基于现有未提交 `v1.0.71` 改动增量演进） | **0 冲突** |

> **PSB 服务端说明（无需 WP5b）**：经源码核查，WP5 所需的全部 PSB 远程工作区列表、模板、创建、占用、VCS 目录/单仓/diff/文件与分支动作、项目服务器状态/启停/日志、新建 Agent 会话接口均已在 PSB `/api/cindy/remote/*` 与 Cindy `getPsbRemoteService()` 中完整实现，**PSB 服务端无需为双轨制新增任何接口**。

---

## 2. 冻结 Wire 契约（WP5 实现，WP6 消费）

### 2.1 双轨开关契约（`apps/desktop/src/shared/remoteProjectBackend.ts`）

```ts
export type RemoteProjectBackend = 'psb' | 'mcpr';
export const DEFAULT_REMOTE_PROJECT_BACKEND: RemoteProjectBackend = 'psb';
export const REMOTE_PROJECT_BACKEND_ENV = 'CINDY_MEKA_REMOTE_PROJECT_BACKEND';
export const PSB_WORKSPACE_HOST_PREFIX = 'psb-workspace:';

export function parsePsbWorkspaceHostId(value: string | null | undefined): string | null;
export function buildPsbWorkspaceHostId(workspaceId: string): string;
```

- IPC 读写通道（挂载在 `apps/desktop/src/main/meka-settings/ipc.ts`，复用现有设置通道）：
  - `MekaP4Settings` 新增只读派生字段：`remoteProjectBackend: RemoteProjectBackend`、`remoteProjectBackendSource: 'env' | 'config' | 'default'`；
  - 新增 `meka:settings:set-remote-project-backend`（写 `meka-p4-settings.json` 中的 `remoteProjectBackend`，保持 `schemaVersion: 1` 兼容）。

### 2.2 插件 `cindy.mcpr` 扩展协议（`packages/plugin-protocol/src/mcpr-plugin-capability.ts` + `ghostPreload.ts`）

1. **`cindy.mcpr.status()` 返回增量字段**（旧字段原样保留）：
   ```ts
   export interface McprStatus {
     // ...既有字段全部保留
     backend?: 'psb' | 'mcpr';
     psb?: {
       available: boolean;
       authenticated: boolean;
       endpoint: string;
       error?: string;
     };
   }
   ```
2. **`cindy.mcpr.psb(request)`**（经 `ghost-pipe:send` `{ type: 'mcpr-request', operation: 'psb', input }` 路由至 `GhostMcprSlot`）：
   - 请求形状：
     ```ts
     export type PsbRemoteProjectAction =
       | 'workspaces.list'
       | 'templates.list'
       | 'workspaces.create'
       | 'workspaces.occupy'
       | 'vcs.directory'
       | 'vcs.repository'
       | 'vcs.revisions'
       | 'vcs.file_action'
       | 'vcs.repository_action'
       | 'vcs.branch_switch'
       | 'vcs.operation'
       | 'server.status'
       | 'server.action'
       | 'server.operation'
       | 'server.logs'
       | 'worker.target';

     export interface PsbRemoteProjectRequest {
       action: PsbRemoteProjectAction;
       input?: Record<string, unknown>;
     }
     ```
   - 响应形状（与 `McprCallResponse` 同构，方便插件统一错误处理）：
     ```ts
     | { ok: true; contractVersion: 1; action: PsbRemoteProjectAction; output: unknown }
     | { ok: false; contractVersion: 1; code: string; message: string; details?: Record<string, unknown> }
     ```

---

## 3. 工作包详细实施清单

### WP5：Cindy 客户端宿主（双轨开关 + Orca Worker PSB 绑定 + 远程项目 Host 桥接）

- **负责人角色**：Cindy 宿主工程师（与 WP2 独立并行）
- **独占修改/新建文件清单**：
  1. `apps/desktop/src/shared/remoteProjectBackend.ts`（新建：双轨类型、常量与 `psb-workspace:` 解析纯函数）
  2. `apps/desktop/src/shared/meka-settings.ts`（扩展 `MekaP4Settings` 增加 `remoteProjectBackend` 字段）
  3. `apps/desktop/src/main/meka-settings/remoteProjectBackend.ts`（新建：环境变量 > 配置文件 > 默认 `'psb'` 统一解析与变更通知）
  4. `apps/desktop/src/main/meka-settings/service.ts` & `apps/desktop/src/main/meka-settings/ipc.ts`（读写 `remoteProjectBackend`）
  5. `apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts`（核心改造：支持 `psb:<psbSessionId>` 继承与 `psb-workspace:<workspaceId>` 显式目标，校验占用门禁并调用 `createSession` 分配独立 Worker PSB 会话；支持三引擎 `claude-code`/`codex`/`pi`；`resolveUniqueBoundMekaServerTarget` 按双轨开关分发；老 `mcpr:` 会话按自身 transport 免疫兼容）
  6. `apps/desktop/src/main/maker-ipc/register.ts`（仅 `createMekaWorkerTargetResolver` 装配区块：注入 `psb` 适配器与 `getBackend` 读取器）
  7. `packages/plugin-protocol/src/mcpr-plugin-capability.ts`（扩展 `McprStatus` 与 `operation: 'psb'` 协议类型）
  8. `apps/desktop/src/main/cindy-brain/psbRemoteProjectBridge.ts`（新建：封装 `getPsbRemoteService()` 的 16 个最小白名单动作与错误码映射，供 `mcprSlot.ts` 默认懒加载，**不改 `cindy-brain/index.ts`**）
  9. `apps/desktop/src/main/cindy-brain/mcprSlot.ts`（`status` 附带 `backend` 与 `psb` 就绪态；新增 `operation === 'psb'` 严格限定 `ghost.manifest.id === 'mcpr-project-manager'`）
  10. `apps/desktop/src/preload/ghostPreload.ts`（在 `cindy.mcpr` 对象上暴露 `psb(input)`）
  11. 单测：`apps/desktop/src/main/maker-ipc/__tests__/mekaWorkerTarget.test.ts`、`apps/desktop/src/main/cindy-brain/__tests__/mcprSlot.test.ts`、`apps/desktop/src/main/cindy-brain/__tests__/psbRemoteProjectBridge.test.ts`（新建）
- **禁止触碰**：`apps/desktop/src/main/cindy-brain/mekaP4Slot.ts`、`mekaP4HostRoute.ts`、`cindy-brain/index.ts`（均归 WP2）、`apps/desktop/src/main/localDb/schema.ts`。
- **必过单测清单**：
  1. 双轨开关优先级：`ENV > config > default('psb')`；非法环境变量值安全回退。
  2. Orca Worker PSB 绑定：
     - PSB Lead 继承自身 `psb:<leadId>` 创建 Worker → 查出 `workspaceId`、校验已占用、调用 `createSession` 生成**不同于 Lead 的新 `psb:<workerId>`** 与虚拟 `workingDir`；
     - 本地 Meka Lead 显式传 `psb-workspace:<wsId>` 在 `claude-code`/`codex`/`pi` 三引擎均放行；
     - 未占用工作区返回 `PSB_WORKSPACE_NOT_OCCUPIED`（绝不自动占用）；
     - 切到 `'psb'` 轨后，存量 `mcpr:` Lead 仍可正常在其 `mcpr:` 实例上建 Worker（存量免疫）；
     - 切回 `'mcpr'` 轨后，`mcpr:` 路径 100% 回归通过。
  3. `GhostMcprSlot` 安全闸门：非 `mcpr-project-manager` 插件调用 `operation: 'psb'` 返回 `PERMISSION_DENIED`；未知 `action` 返回 `INVALID_REQUEST`；合法 16 个白名单动作准确路由至 `PsbRemoteProjectBridge`。
  4. `pnpm --filter desktop typecheck`、`pnpm check:host-channels`、`pnpm check:brand-terminology` 全绿。

### WP6：`runtime-16/mcpr-project-manager/` 更名「远程项目」与双轨制适配

- **负责人角色**：远程项目插件工程师
- **前置铁律**：**严格保留当前工作区已有的 `v1.0.71` 未提交改动（精简 MR 提交栏、去除旧 `meka-submit` 耦合、新增单测）**，在此基础上增量施工，绝不执行 `git checkout --` 或覆盖丢失既有改动。
- **独占修改文件清单**：
  1. `mcpr-project-manager/ghost.json`（**保留 `"id": "mcpr-project-manager"`** 与 `"slots"` 不变；`name` 与 `panel.title` 改为 `"远程项目"`；版本号升至 `1.1.0`；描述与工具说明改为后端无关的「远程项目」口径）
  2. `mcpr-project-manager/locales/zh-CN.json`（`name` / `panel.title` 改为 `"远程项目"`，更新文案）
  3. `mcpr-project-manager/locales/en.json`（`name` / `panel.title` 改为 `"Remote Project"`，更新文案）
  4. `mcpr-project-manager/main.js`（在现有 `v1.0.71` 基础上抽离 `RemoteProjectProvider` 统一接口 + `PsbProjectProvider` + `McprProjectProvider` 两套完整实现；根据 `cindy.mcpr.status().backend` 自动选轨并支持运行时面板切换预览/跟随宿主开关；PSB 轨下 `git_submit` 清晰引导走 `meka-workspace` 多仓提审，新增 `worker_target` 能力返回 `psb-workspace:<workspaceId>`；MCPR 轨 100% 保持既有行为）
  5. `mcpr-project-manager/panel.html`、`panel.js`、`panel.css`（`<title>` 改为 `远程项目`；保留 `v1.0.71` 精简 MR 面板，在 PSB 轨增加后端标识徽章、工作区占用态提示与「占用工作区」显式按钮、PSB 远程服务器启停/日志视图以及「在 Meka 工作区发起多仓提审」引导；MCPR 轨 UI 行为不变）
  6. `mcpr-project-manager/skills/submit-flow/SKILL.md`（同步补充双轨说明：MCPR 轨走 `git_submit`，PSB 轨走 `meka-workspace` 多仓自动提审）
  7. `mcpr-project-manager/.dev/tests/mcpr-project-manager.test.ts`（在现有 `v1.0.71` 测试之上补充双轨路由、PSB Provider 映射、MCPR 回归、更名断言测试）
- **禁止触碰**：`runtime-16/meka-workspace/*`（归 WP3/WP4）、`runtime-16/meka-p4/*`。
- **必过单测清单**：
  1. Manifest 与 i18n 断言：`id === 'mcpr-project-manager'`（防 P0 重复插件）、`zh-CN` 标题为「远程项目」、`en` 标题为 `Remote Project`、不新增高危 `slots`、零禁用品牌词。
  2. `backend === 'psb'` 时：工作区列表/VCS 预览与 diff/子仓切换/远程服务器启停与日志/`worker_target` 均走 `cindy.mcpr.psb`，不触发 `cindy.mcpr.call` / `cindy.mcpr.local`；未占用工作区写操作清晰提示需先确认占用；`git_submit` 返回清晰 PSB 自动提审引导。
  3. `backend === 'mcpr'` 时：既有 `v1.0.71` 全套单测 100% 零回归通过。

---

## 4. 合并进统一实测验收阶段（衔接 `06-multi-repo-decoupled-execution-plan.md` §4）

在完成 `06` 文档中的阶段 1~3 实测基础上，追加以下 **双轨制与 PSB Orca Worker 专项实测用例**（均需真实启动程序与测试服联调，留存日志/截图/响应证据）：

### 阶段 2 补充（PSB 测试服 `https://mekabot-test.meka.pawdy.fun/` 真实接口实测）

| 用例编号 | 真实操作 | 预期硬验收标准 |
| :--- | :--- | :--- |
| **API-8** | 在测试服已占用工作区上调用 `POST /api/cindy/remote/workspaces/:id/agent-sessions` 连续创建 2 条独立 Agent 会话（模拟 Lead + Orca Worker） | 两条会话均返回 `201` 且拥有不同 `session.id` 与同一 `workspaceId`，互不覆盖 |
| **API-9** | 对该测试工作区调用 `GET /api/cindy/remote/workspaces/:id/server` 与 `GET /api/cindy/remote/workspaces/:id/vcs` | 返回真实服务器状态与主仓/子仓目录，确认无需新增任何 PSB 服务端路由即可支撑 WP5/WP6 |

### 阶段 3 补充（本地 Cindy Dev 实启端到端验证）

1. **PSB 轨全链路验证（`CINDY_MEKA_PSB_HOST=mekabot-test.meka.pawdy.fun`，`CINDY_MEKA_REMOTE_PROJECT_BACKEND=psb`）**：
   - 打开左侧/面板列表，确认原「Meka 服务器管理」已原地更新为 **「远程项目」**（无重复插件、无重新授权弹窗），与 Cindy 内置「远程工作区」清晰区分；
   - 打开「远程项目」面板：加载测试服 PSB 工作区列表、查看主仓/子仓 Git 状态与文件 diff、在已占用工作区执行远程服务器状态查看/启停与日志查看；
   - 在 Meka 会话中启动 Orca 协同模式，创建绑定到该 PSB 工作区的子 Worker（验证 `remoteHostId = "psb:<workerPsbSessionId>"` 且不与 Lead 会话冲突），让 Worker 在远端工作区做一处测试改动；
   - 回到主会话打开「Meka 工作区」面板执行 **多仓扫描 → 批量建单（衔接 WP1~WP4）**：确认主会话本地 P4 + PSB Orca Worker 所在远程工作区同时出现在候选列表中，过滤空仓后成功一仓一单批量建单并由消费者自动认领推进。
2. **MCPR 轨一键回切与存量免疫回归（`CINDY_MEKA_REMOTE_PROJECT_BACKEND=mcpr`）**：
   - 切换环境变量/配置为 `mcpr` 重启 Cindy Dev；
   - 打开「远程项目」面板：确认平滑回切到 `McprProjectProvider`，MCPR 实例列表、Git 状态、本机服务器控制与 `v1.0.71` 精简 MR 面板行为 100% 正常；
   - 打开前一步在 PSB 轨创建的 `psb:` 历史会话：确认历史会话按自身 transport 照常可读可用，不因切换开关而损坏。
