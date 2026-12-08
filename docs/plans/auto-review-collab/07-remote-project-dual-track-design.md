# 远程项目双轨制（PSB / MCPR 开关）+ Orca Worker PSB 绑定设计文档

> **文档编号**：`07-remote-project-dual-track-design`  
> **适用仓库**：Cindy 客户端仓（`meka/main`）、Meka 插件仓（`runtime-16/mcpr-project-manager/`）；PSB 服务端仓（`runtime-17`）直接复用现有 `/api/cindy/remote/*` 路由，**零服务端侵入改动**  
> **衔接文档**：`05-multi-repo-decoupled-design.md`、`06-multi-repo-decoupled-execution-plan.md`  
> **核心目标**：建立单点可切换的「PSB / MCPR 双轨制开关」，打通 Orca 协同子 Worker 绑定 PSB 远程工作区，并将 `mcpr-project-manager` 在保留存量插件 `id` 零破坏升级的前提下更名为 **「远程项目」**（英文 `Remote Project`），内置统一 `RemoteProjectProvider` 抽象，确保未来下线 MCPR 时可一键零痛移除。

---

## 1. 背景与现状实勘

### 1.1 现状缺口（基于三仓真实源码核查）

| # | 源码位置 | 现状与缺口 |
| :--- | :--- | :--- |
| **1** | `Cindy/apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts:135-239` | `resolveRemoteWorkerTarget` 强校验 `transportKind === 'mcpr'`，遇到 `psb:` 目标直接报错拒绝；`resolveUniqueBoundMekaServerTarget` 仅扫描 `MekaRouterService` 实例，不支持 PSB 远程工作区 |
| **2** | `Cindy/apps/desktop/src/main/maker-ipc/register.ts:13109` & `shared/psb-remote-workspace.ts:88` | 好消息：`ensureRemoteReadyForSessionStart` 的 `isTunnelRemoteSessionTransport` 已对 `mcpr:` 与 `psb:` 一律早返回，且 `PSB_AGENT_KINDS` 已完整支持 `claude-code` / `codex` / `pi` 三引擎——打通 Orca Worker 只需补齐目标解析与 PSB 独立会话分配 |
| **3** | `Cindy/apps/desktop/src/main/remote-workspace/index.ts` | `getPsbRemoteService()` 已具备完整 PSB 远程工作区能力：`listWorkspaces`、`listProjectTemplates`、`createWorkspace`、`occupyWorkspace`、`ensureWorkspaceLocked`、`createSession`、`mekaWorkspaceVcs`、`workspaceServerStatus`、`workspaceServerAction`、`workspaceServerOperation`、`mekaWorkspaceServerLogs`——但尚未向「远程项目」插件暴露受控桥接 |
| **4** | `Cindy/apps/desktop/src/main/cindy-brain/mcprSlot.ts` & `preload/ghostPreload.ts` | `GhostMcprSlot` 目前仅透传 `MekaRouterService` 与本机 `McprLocalServerService`，缺少 PSB 轨桥接与当前双轨后端状态的下发 |
| **5** | `runtime-16/mcpr-project-manager/` | 展示名仍为「Meka 服务器管理」，代码直接耦合 `cindy.mcpr.call` / `cindy.mcpr.local`；工作区当前已有未提交的 `v1.0.71` 改动（详见 §1.2），**必须在已有改动基础上叠加演进，严禁覆盖或回退** |

### 1.2 `runtime-16/mcpr-project-manager/` 既有未提交改动基线（必须完整保留）

实勘 `git diff mcpr-project-manager/`（9 个文件，+232/-197 行，版本号 `1.0.69` → `1.0.71`）：
1. **`ghost.json`、`locales/{zh-CN,en}.json`、`skills/submit-flow/SKILL.md`、`main.js`**：已移除旧 `meka-submit` 执行器耦合，`git_submit` 改为直接面向用户意图的 MR 创建流程（每次弹 Host confirm，绝不直接推目标分支）。
2. **`panel.html`、`panel.js`、`panel.css`**：已精简提交面板——移除了直接 `pushButton`、`commitButton`、`submitType`、`submitPolicy`、`submitSubmodule`、`submitRefreshSubmodules`，改为简洁的 `#commitTitle` + `#commitDescription` + 单按钮 `#submitButton`（「创建 Merge Request」），并新增 `safeHttpsUrl`、`appendResultRow`、`currentSubmoduleStatus` 等安全与子模块能力判断。
3. **`.dev/tests/mcpr-project-manager.test.ts`**：已同步补充约 100 行面板与提交行为单测。

> **硬约束**：后续 WP6 的所有改动必须在上述 `v1.0.71` 工作区状态之上增量开发，保留所有精简后的提交流程与新增测试。

---

## 2. 总体双轨制架构与可移除性设计

```mermaid
flowchart TB
    subgraph CFG ["单点双轨开关（Cindy Host 权威真源）"]
        SW["remoteProjectBackend: 'psb' | 'mcpr'\n优先级：ENV CINDY_MEKA_REMOTE_PROJECT_BACKEND > 用户配置 > 默认 'psb'"]
    end

    subgraph ORCA ["Orca 协同子 Worker 目标解析（mekaWorkerTarget.ts）"]
        W_RES["resolveMekaWorkerTarget(lead, agent, requestedRemoteHostId)"]
        W_PSB["PSB 轨：psb:<sessionId> / psb-workspace:<workspaceId>\n校验占用 → createSession 分配独立 PSB 会话\n返回 remoteHostId='psb:<workerPsbSessionId>'"]
        W_MCPR["MCPR 轨：mcpr:<instanceId>\n保持既有绑定/可用性校验不变"]
        W_RES -->|"psb: / psb-workspace: 或 PSB Lead 继承"| W_PSB
        W_RES -->|"mcpr: 或 MCPR Lead 继承"| W_MCPR
        W_PSB -.->|"被 WP2 collect_candidate_workspaces 自动收集"| WP2["多仓一仓一单自动提审闭环"]
    end

    subgraph HOST ["Cindy Host 桥接（GhostMcprSlot + PsbRemoteProjectBridge）"]
        SLOT["GhostMcprSlot (mcprSlot.ts)\nstatus 返回 backend + psb/mcpr 就绪态"]
        B_PSB["PsbRemoteProjectBridge (psbRemoteProjectBridge.ts)\n仅对 mcpr-project-manager 放行\n复用 getPsbRemoteService()"]
        B_MCPR["MekaRouterService + LocalServerSupervisor\n既有 MCPR 路径 100% 不变"]
        SLOT -->|"operation='psb'"| B_PSB
        SLOT -->|"operation='call' / 'local'"| B_MCPR
    end

    subgraph PLUGIN ["「远程项目」插件（id 保留 mcpr-project-manager）"]
        P_IF["RemoteProjectProvider 统一适配接口"]
        P_PSB["PsbProjectProvider\n走 cindy.mcpr.psb(...)"]
        P_MCPR["McprProjectProvider\n走 cindy.mcpr.call/local(...)"]
        P_UI["panel.html / panel.js / AI tools\n仅依赖 Provider 统一模型"]
        P_UI --> P_IF
        P_IF -->|"backend === 'psb'"| P_PSB
        P_IF -->|"backend === 'mcpr'"| P_MCPR
    end

    SW --> W_RES
    SW --> SLOT
    P_PSB --> SLOT
    P_MCPR --> SLOT
```

### 2.1 单点内部开关：`remoteProjectBackend`

新增共享契约 `apps/desktop/src/shared/remoteProjectBackend.ts` 与主进程读取器 `apps/desktop/src/main/meka-settings/remoteProjectBackend.ts`：

- **取值**：`'psb' | 'mcpr'`。
- **读取优先级**（高 → 低）：
  1. 环境变量 `process.env.CINDY_MEKA_REMOTE_PROJECT_BACKEND`（仅接受 `'psb'` 或 `'mcpr'`，用于测试/紧急回切）；
  2. 用户持久化配置（存入既有 `meka-p4-settings.json` 的可选字段 `remoteProjectBackend`，保持 `schemaVersion: 1` 向后兼容，老版本不报错）；
  3. 默认值：**`'psb'`**。
- **存量历史会话免疫规则（绝不切坏老会话）**：
  - 既有会话一律按其自身 `sessions.remote_host_id` 的 transport（`classifyRemoteSessionTransport`）继续收发消息与执行操作：
    - 已存在的 `mcpr:<instanceId>` 会话，即使开关切到 `'psb'` 仍走 MCPR 隧道正常工作；
    - 已存在的 `psb:<psbSessionId>` 会话，即使开关切回 `'mcpr'` 仍走 PSB 隧道正常工作。
  - 双轨开关只影响：
    1. 「远程项目」插件默认激活的后端轨道（`PsbProjectProvider` vs `McprProjectProvider`）；
    2. 新建 Orca 远端 Worker 时默认候选/解析轨道与 `resolveUniqueBoundMekaServerTarget` 的目标发现源；
    3. 显式跨轨目标策略：当 Lead 自身已是某种远端 transport 时，继承该 Lead 的 transport（保证老 MCPR Lead 与新 PSB Lead 各自内部都能稳定建 Worker）；当本地 Meka Lead 显式传 `requestedRemoteHostId` 时，按开关放行对应轨并允许在显式切换开关后平滑过渡。
- **未来零痛下线 MCPR 路径**：
  - 宿主侧：删除 `MekaRouterService` 注入与 `resolveMcprWorkerTarget` 分支，把 `remoteProjectBackend` 常量收口为 `'psb'`；
  - 插件侧：删除 `McprProjectProvider` 类与 `ghost.json` 中旧 `mcpr.routes`；UI 与全部 Agent 工具描述零重写。

---

## 3. Orca 协同子 Worker 绑定 PSB 远程工作区设计

### 3.1 核心约束：Worker 必须分配独立 PSB 会话 ID，绝不与 Lead 共用同一 `psbSessionId`

实勘 `shared/psb-remote-workspace.ts` 与 `remote-workspace/index.ts`：
- PSB 侧每条 `remote_agent_sessions` 行绑定单条活跃 Agent 隧道（`cc-mgr` / `codex-appserver` / `pi`）。若 Orca Worker 直接复用 Lead 的 `psb:<leadPsbSessionId>`，并发对话会撞 PSB 会话占用/隧道冲突（`PSB_SESSION_BUSY`）。
- **正确绑定机制**：在同一 `workspaceId` 下为每个新创建的 Orca Worker 通过 `getPsbRemoteService().createSession({ workspaceId, agentKind: agent, title })` 分配一条**独立的 `workerPsbSessionId`**，使 Lead 与 Worker 共享同一远端工作区目录，同时各自持有完全独立的 Agent 隧道与转录流！

### 3.2 `resolveMekaWorkerTarget` 的 PSB 目标解析协议

在 `apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts` 中扩展 `createMekaWorkerTargetResolver` 依赖：
- 新增可选依赖 `psb?: PsbWorkerTargetPort`（`sessionStatus`、`listWorkspaces`、`ensureWorkspaceLocked`、`createSession`）与 `getBackend?: () => RemoteProjectBackend`（默认 `'psb'`）。
- 定义统一的 `PSB_WORKSPACE_HOST_PREFIX = 'psb-workspace:'`（仅作为建 Worker 入参的“按工作区新建会话”标识；落库后的 Worker 会话 `remoteHostId` 始终是标准 `psb:<workerPsbSessionId>`，**无需修改任何已有 transport 分类矩阵**！）。

**解析分支（按优先级）**：

1. **解析目标工作区 ID（`workspaceId`）**：
   - 若 `remoteHostId` 为 `psb-workspace:<workspaceId>` → 直接提取 `workspaceId`；
   - 若 `remoteHostId` 为 `psb:<existingPsbSessionId>`（例如从 PSB Lead 继承 `lead.remoteHostId`，或调用方传入已有 PSB 会话引用）→ 调用 `deps.psb.sessionStatus(existingPsbSessionId)` 解析所属 `workspaceId` 与 `directoryName`。
2. **开关与引擎校验**：
   - 引擎门禁：`PSB_WORKER_AGENTS = new Set(['claude-code', 'codex', 'pi'])`（与 `PSB_AGENT_KINDS` 严格一致）。
   - 双轨开关校验：若当前为 `'mcpr'` 轨且 Lead 自身并非 `psb:` 会话，拒绝新建 `psb-workspace:` 目标并提示切换后端开关；若 Lead 自身已是 `psb:` 会话，始终允许在其同一工作区内创建 PSB Worker（存量会话免疫）。
3. **工作区占用闸门（严守用户确认红线）**：
   - 调用 `deps.psb.ensureWorkspaceLocked(workspaceId, { allowAutoOccupy: false })`：
     - 已由当前用户占用 → 放行；
     - 空闲未占用或被他人占用 → 返回明确错误（透传 `PSB_WORKSPACE_NOT_OCCUPIED` / `PSB_WORKSPACE_OCCUPIED_BY_OTHER`），**绝不静默自动占用**（遵循 `remote-workspace/index.ts:188` 硬红线）。
4. **分配独立 PSB 会话并返回标准结果**：
   - 调用 `deps.psb.createSession({ workspaceId, agentKind: agent, title })` 取得新 `session.id`；
   - 返回：
     ```ts
     {
       ok: true,
       remoteHostId: buildPsbRemoteHostId(created.session.id), // 'psb:<workerPsbSessionId>'
       workingDir: buildPsbVirtualWorkingDir({ workspaceId, directoryName }),
     }
     ```
5. **与 `ensureRemoteReadyForSessionStart` 及 WP2 闭环**：
   - `maker-ipc/register.ts:13109` 的 `isTunnelRemoteSessionTransport('psb:...')` 已返回 `true`，无需改动 SSH 逻辑，三引擎直接走 PSB 隧道启动。
   - Worker 落库后 `sessions.remote_host_id = 'psb:<workerPsbSessionId>'`，WP2 的 `collect_candidate_workspaces` 扫描 `orca_workers` → `parsePsbRemoteHostId` → 自动收集该 PSB 远程工作区进入多仓「一仓一单」提审！

### 3.3 `resolveUniqueBoundMekaServerTarget` 双轨适配

- `backend === 'psb'`：从 `deps.psb.listWorkspaces()` 筛选当前用户已占用（`occupancy.byMe === true`）且匹配服务器特征（`looksLikeMekaServer(ws.name, ws.templateName)` 或项目绑定匹配）的在线工作区；若唯一命中，返回 `{ remoteHostId: 'psb-workspace:' + ws.id, workerAgent: 'claude-code' }`（或按模板默认支持引擎）。
- `backend === 'mcpr'`：100% 保持既有 `router.listProjectBindings` + `router.listInstances` + capability probe 行为不变。

---

## 4. 「远程项目」插件改名、存量兼容与双轨适配

### 4.1 更名与存量零破坏策略

| 项目 | 决策 | 原因 |
| :--- | :--- | :--- |
| **插件 ID (`ghost.json.id`)** | **过渡期保持 `"mcpr-project-manager"` 不变** | 宿主安装回执（`ghostInstallReceipt`）、市场记录、`BroadcastChannel`、KV 存储均以 `id` 为主键；原地保留 `id` 可实现老用户升级 100% 无感替换、零重复插件、零 P0 存量兼容风险 |
| **中文展示名 (`name` / `panel.title`)** | 统一改为 **「远程项目」** | 替换原「Meka 服务器管理」，与 Cindy 内置的 **「远程工作区」** 明确区分：远程工作区管桌面/终端/占用，远程项目管 Git 仓库、服务器启停日志与提审流 |
| **英文展示名 (`locales/en.json`)** | 统一改为 **`Remote Project`** | 与中文名称语义一一对应 |
| **工具与文案描述** | 去 MCPR 强绑定词，采用后端无关表述 | 无论处于 PSB 轨还是 MCPR 轨，AI 工具召回说明与面板标题均准确自洽 |
| **Manifest 权限 (`ghost.json.slots`)** | **保持 `["tool", "panel", "mcpr", "skill", "confirm"]` 不变** | 复用既有 `mcpr` 受控槽扩展 `operation: 'psb'`，不新增高危权限槽，老用户升级**零二次授权弹窗** |

### 4.2 Cindy Host 侧最小白名单桥接（`psbRemoteProjectBridge.ts`）

在 `apps/desktop/src/main/cindy-brain/` 新增独立模块 `psbRemoteProjectBridge.ts`（**不触碰 `cindy-brain/index.ts`、`mekaP4Slot.ts`、`mekaP4HostRoute.ts`，与 WP2 零文件冲突！**），并接入 `mcprSlot.ts` 与 `preload/ghostPreload.ts`：

- **强闸门校验**：`GhostMcprSlot` 收到 `operation === 'psb'` 时，**严格校验 `ghost.manifest.id === 'mcpr-project-manager'`**，任何其他插件调用一律返回 `PERMISSION_DENIED`。
- **`cindy.mcpr.status()` 扩展返回**（向后兼容增量字段）：
  ```ts
  {
    ...existingMcprStatus, // 100% 保留旧字段
    backend: 'psb' | 'mcpr',
    psb: {
      available: boolean,
      authenticated: boolean,
      endpoint: string,
      error?: string,
    }
  }
  ```
- **`cindy.mcpr.psb({ action, input })` 最小受控白名单动作（全部复用既有 `getPsbRemoteService()`，PSB 服务端零新增接口）**：

| `action` | 读写 | 底层调用（`getPsbRemoteService()`） | 对应能力与安全约束 |
| :--- | :---: | :--- | :--- |
| `workspaces.list` | 读 | `listWorkspaces()` | 列出当前账号可见的 PSB 远程工作区（含占用态、机器在线态、模板信息） |
| `templates.list` | 读 | `listProjectTemplates()` | 列出可新建工作区的项目模板 |
| `workspaces.create` | 写 | `createWorkspace(input)` | 仅用户显式触发创建新 PSB 工作区 |
| `workspaces.occupy` | 写 | `occupyWorkspace(workspaceId)` | 仅用户显式确认后占用工作区（绝不静默占用） |
| `vcs.directory` | 读 | `mekaWorkspaceVcs({ kind: 'directory', workspaceId, refresh })` | 列出工作区主仓与全部子仓列表及摘要（默认不强制 refresh） |
| `vcs.repository` | 读 | `mekaWorkspaceVcs({ kind: 'repository', workspaceId, repositoryId, refresh })` | 读取单仓分支、HEAD、ahead/behind、变更文件列表 |
| `vcs.revisions` | 读 | `mekaWorkspaceVcs({ kind: 'revisions', workspaceId, repositoryId, ... })` | 读取提交历史 |
| `vcs.file_action` | 读/写 | `mekaWorkspaceVcs({ kind: 'file-action', workspaceId, repositoryId, action, paths })` | `diff`（读）、`stage`/`unstage`/`revert`（写；`revert` 需显式确认且过 PSB 占用门禁） |
| `vcs.repository_action` | 写 | `mekaWorkspaceVcs({ kind: 'repository-action', ... })` | 拉取/同步仓库（过 PSB 占用门禁） |
| `vcs.branch_switch` | 写 | `mekaWorkspaceVcs({ kind: 'branch-switch', ... })` | 切换分支（过 PSB 占用门禁） |
| `vcs.operation` | 读 | `mekaWorkspaceVcs({ kind: 'operation', workspaceId, operationId })` | 轮询异步 VCS 操作回执（如 diff/revert） |
| `server.status` | 读 | `workspaceServerStatus(workspaceId)` | 读取远程工作区项目服务器运行状态与程序列表 |
| `server.action` | 写 | `workspaceServerAction(input)` | 启动/停止/重启/构建服务器（PSB 侧校验占用门禁） |
| `server.operation` | 读 | `workspaceServerOperation({ workspaceId, operationId })` | 轮询服务器操作进度 |
| `server.logs` | 读 | `mekaWorkspaceServerLogs(input)` | 只读拉取服务器有界日志 |
| `worker.target` | 读 | 校验工作区存在且 `occupancy.byMe` | 返回 `{ workspaceId, remoteHostId: 'psb-workspace:' + workspaceId }` 供 Agent 调用 `create_worker` |

### 4.3 插件内部 `RemoteProjectProvider` 抽象（`mcpr-project-manager/main.js`）

在 `main.js` 中抽象统一 Provider 接口，使 UI 面板与所有 `list_tools` / `call_tool` 处理器不感知底层是 PSB 还是 MCPR：

```js
// 统一接口契约（两套实现完全同构）
// - getStatus() -> { backend, connected, endpoint, ... }
// - listOverview() -> { projects, instances } // PSB 轨将 workspaces 映射为统一 instance 视图（带 sourceBackend:'psb', occupancy, clientOnline）
// - createInstance(input)
// - vcsPreview(instanceId, { refresh, submodulePath })
// - vcsDiff(instanceId, { path, submodulePath, ... })
// - vcsLog(instanceId, { limit, submodulePath })
// - vcsBranches(instanceId, { submodulePath })
// - vcsStage / vcsUnstage / vcsRestore / vcsPull / vcsCheckout(...)
// - submitStatus(instanceId) / submitChanges(instanceId, input)
// - serverDescribe / serverStatus / serverStart / serverStop / serverLogs(...)
// - resolveWorkerTarget(instanceId) -> { remoteHostId, backend, occupiedByMe }
```

**两轨差异的显式、诚实处理**：
- **`McprProjectProvider`（`backend === 'mcpr'`）**：100% 委托现有 `cindy.mcpr.call` / `cindy.mcpr.local` 逻辑，零行为变化（完整保留 `v1.0.71` 的精简 MR 提交流程）。
- **`PsbProjectProvider`（`backend === 'psb'`）**：
  - 工作区列表直接映射为统一实例下拉选择器，显示占用态徽章（已占用 / 空闲 / 他人占用）与机器在线状态；空闲工作区在写操作前引导用户点「占用工作区」（调用 `workspaces.occupy`），绝不绕过确认。
  - Git 操作全部映射至 `cindy.mcpr.psb({ action: 'vcs.*' })`（子模块对应 PSB `repositoryId`）。
  - 服务器操作全部映射至 `cindy.mcpr.psb({ action: 'server.*' })`（远端工作区上直接管理服务器，不再走旧 MCPR 本机拉产物流程）。
  - **提审/提交（`submitChanges`）**：PSB 轨下遵循「零插件调插件」与「一仓一单自动提审」总原则——在 `panel.js` 提示并引导使用「Meka 工作区（`meka-workspace`）」发起多仓自动提审（`auto_review_start` / 多仓批量建单），Agent 调用 `git_submit` 时返回结构化引导 `{ handoff: 'meka-workspace', workspaceId, guidance: 'PSB 远程工作区提审请通过 Meka 工作区（auto_review_start）发起' }`，避免与 `meka-workspace` 的 PSB 自动提审状态机分叉冲突！
  - **新建 PSB Orca Worker**：在 `list_tools` / 面板提供明确目标指引（`worker_target`），返回 `remote_host_id: "psb-workspace:<workspaceId>"`，Agent 可直接传给 Orca `create_worker` 在该 PSB 工作区创建协同 Worker。

---

## 5. 安全边界与风险控制

1. **绝不绕过 PSB 工作区占用确认**：无论 Orca Worker 建会话还是「远程项目」插件做 VCS/服务器写操作，均严格传 `allowAutoOccupy: false` 或走 PSB 服务端占用门禁，仅在用户显式点击占用确认后才锁定工作区。
2. **绝不产生插件权限漂移**：`psbRemoteProjectBridge` 挂在既有 `mcpr` 槽内且硬编码核验 `ghost.manifest.id === 'mcpr-project-manager'`，不放宽其他任何插件权限。
3. **绝不触碰禁改文件与生产环境**：不改 `runtime-17/packages/remote-client/src/stream/{capture,encoders}.ts`，不改 `runtime-16/meka-p4/*`，不部署 PSB 生产服；且本次双轨改造对 PSB 服务端 **零代码修改**，风险收敛至最低。
4. **绝不丢失 `mcpr-project-manager` 既有未提交改动**：WP6 必须基于当前 `v1.0.71` 工作区增量施工。
