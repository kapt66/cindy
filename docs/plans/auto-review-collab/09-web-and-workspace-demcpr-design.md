# 新工作区彻底去 MCPR 化 + PSB 网页端完善设计文档

> **文档编号**：`09-web-and-workspace-demcpr-design`  
> **适用仓库**：Cindy 客户端仓（`meka/main`）、Meka 插件仓（`runtime-16/mcpr-project-manager/`）、PSB 服务端与网页端仓（`runtime-17/packages/web/` 及最小只读查询扩展）  
> **衔接文档**：`05`~`08` 系列文档（WP1~WP6 已完成底层多仓一仓一单、原子租约与双轨后端骨架）  
> **核心目标**：
> 1. **新的工作区不再带任何 MCPR 相关内容**：在默认 `remoteProjectBackend === 'psb'` 轨道下，Cindy 新建任务/工作区/Worker/项目配置与「远程项目」插件用户可见面 **100% 零 "MCPR" / "MCPRouter" 露出、零 MCPR 元数据写入、零无意义 MCPR 探测请求**；仅当显式切回 `'mcpr'` 兼容轨或打开存量 `mcpr:` 历史会话时保留平滑兼容。
> 2. **PSB 网页端同步完善**：补齐多仓自动提审看板与高风险终审详情页、远程工作区详情页关联提审卡片、以及 `/cindy-meka` 双轨策略可见性，完成「桌面端 + 插件 + 服务端 + 网页端」四端闭环。

---

## 1. 三仓现状审计：残余 MCPR 露出与网页端缺口

### 1.1 Cindy 客户端渲染层（默认 `psb` 轨仍可见的 MCPR 残留）

经逐文件实勘，WP5 已在 Main 层落好 `remoteProjectBackend`（默认 `'psb'`）与 `meka-settings:set-remote-project-backend` IPC，但渲染层与 Preload 存在 **5 处实际露出缺口**：

| # | 源码位置 | 现状问题（在 `remoteProjectBackend === 'psb'` 下仍暴露） |
| :--- | :--- | :--- |
| **1** | `apps/desktop/src/preload/preload.ts:5048-5053` | 仅暴露了 `mekaSettings.getP4()` 与 `setP4Root()`，尚未暴露 `setRemoteProjectBackend()`，渲染层缺少统一的 `useRemoteProjectBackend()` 订阅 Hook |
| **2** | `NewMakerDraftRoute.tsx:1471-1494`、`DeviceSwitcherPill.tsx:8-102`、`FolderPickerPopover.tsx:213-253, 828` | 新建会话/工作区页默认执行 `mekaSettings.router.get()`；`DeviceSwitcherPill` 即使没有对端设备也常驻显示「MCPR 远程」渠道；`FolderPickerPopover` 仍挂载 `MekaRemoteSessionPicker` |
| **3** | `CreateWorkerPopover.tsx:388-397, 1228-1279` | Meka Lead 创建 Orca Worker 弹窗仍硬编码调用 `mekaSettings.router.listInstances()` 列出 MCPRouter 实例，无法在 PSB 轨直接列出并选择 PSB 远程工作区（`psb-workspace:<workspaceId>`） |
| **4** | `MekaProjectRoleEditorRoute.tsx:2600`、`MekaProjectRemoteInstances.tsx` | Meka 项目编辑页无条件渲染 `<MekaProjectRemoteInstances />`，展示 MCPRouter 远程实例绑定与模板创建区块 |
| **5** | `MekaAssistantSettingsSection.tsx:99-445` | 设置页默认展开完整的 MCPRouter 连接、客户端、模板与实例管理卡片，缺少「远程项目后端（PSB / MCPR）」切换入口与 PSB 轨下的自动收起 |

> **存量免疫边界（不动）**：`ChatInput.tsx`、`CCAgentSessionView.tsx`、`ErrorBanner.tsx` 中针对已有 `mcpr:<instanceId>` 历史会话的运行时路由识别（`parseMcprRemoteHostId`）**完整保留**，确保老会话在任何开关状态下均可读可用。

### 1.2 「远程项目」插件（`runtime-16/mcpr-project-manager/`）PSB 轨残余 MCPR 露出

实勘当前 `v1.1.0` 工作区源码，虽已具备 `PsbProjectProvider` / `McprProjectProvider`，但仍有 **4 类用户/Agent 可见的 MCPR 文案泄漏**：

| # | 源码位置 | 残余露出 |
| :--- | :--- | :--- |
| **1** | `panel.html:244-245` | 静态首屏 DOM 写死 `<strong id="authOverlayTitle">需要连接 MCPRouter</strong>` 与 `<button id="connectRouterButton">连接 MCPRouter</button>`，JS 水合前会闪现 MCPRouter |
| **2** | `panel.js:248-249, 258-261, 1867, 2495, 2528` | 错误文案映射硬编码「MCPRouter 登录已失效 / 暂时无法连接 MCPRouter」与 `MCPR_SUBMODULE_HOST_ALLOWLIST`；状态未返 `backend` 时默认兜底 `'mcpr'` 而非 `'psb'` |
| **3** | `main.js:2120-2127, 2151` | `list_tools` 返回给 AI 的操作指引在 `psb` 轨仍写死 `remoteHostId 传 mcpr:<instanceId>`、`MCPR 身份`、`MCPR_PROJECT_REQUIRED`；工具目录仍向 PSB 轨暴露 `mcpr_status` 命名 |
| **4** | `skills/submit-flow/SKILL.md` & `ghost.json` | `SKILL.md` 首段与 `ghost.json` 技能描述仍以 MCPR 规则为主叙事，未将 PSB 远程工作区 + Meka 工作区多仓提审作为主路径 |

### 1.3 PSB 网页端（`runtime-17/packages/web/`）现状与缺口

实勘 `packages/web/src/app/router.tsx`、`nav.ts`、`cindy-meka-routes.ts`、`pages/remote-workspace-overview-page.tsx`：
1. **自动提审网页端完全空白**：`packages/web/src/` 下尚无任何消费 WP1 `/api/auto-review/dashboard`、`/api/auto-review/runs/:runId`、`/api/auto-review/runs/:runId/actions` 的页面与导航入口，程序在浏览器端无法查看多仓批次进度、活跃租约持有人，也无法在网页端完成高风险程序终审（批准 / 退回 / 中止）。
2. **远程工作区详情页缺少提审关联**：`/remote/workspaces/:workspaceId`（`pages/remote-workspace-overview-page.tsx`）尚不展示当前工作区（主仓及子仓）关联的自动提审单与跳转链接；同时需回归核查新建工作区弹窗（`remote-workspace-create-modal.tsx`）保持 **零 MCPR 文案**。
3. **`/cindy-meka` 分组结构高度契合**：现有侧栏分组 `CindyMeka` 包含「模型过滤」「Meka模型供应」「提示词注入」，新增第四叶 **「自动提审」**（`/cindy-meka/auto-review` 及其详情 `/cindy-meka/auto-review/:runId`）完全符合 `nav.ts`「谁的业务归谁、一屏一地址」的设计不变量。

---

## 2. 新工作区彻底去 MCPR 化设计

```mermaid
flowchart LR
    SW["remoteProjectBackend\n(默认 'psb'，ENV > 配置 > 默认)"]
    SW -->|"psb（默认新工作区轨道）"| PSB_UI["Cindy 客户端：\n• 新建页 DeviceSwitcher 隐藏 MCPR 渠道\n• 新建页不请求 router.get()\n• CreateWorkerPopover 选 PSB 工作区\n• Meka 项目编辑页隐藏 MCPR 实例绑定\n• 设置页仅展示 PSB 状态并收起 MCPR 兼容区"]
    SW -->|"psb（默认新工作区轨道）"| PSB_PLUG["远程项目插件：\n• 首屏/错误/空态零 MCPR 文案\n• list_tools 仅输出 psb-workspace: 指引\n• 默认后端兜底为 'psb'"]
    SW -->|"mcpr（显式回切兼容轨）"| MCPR_UI["完整保留旧 MCPR 渠道/实例绑定/登录与 v1.0.71 MR 流程"]
    OLD["存量 mcpr:<instanceId> 历史会话"] -.->|"按自身 transport 免疫路由"| MCPR_UI
```

### 2.1 Cindy 客户端渲染层去 MCPR 规则（WP8a）

1. **统一前端 Hook (`useRemoteProjectBackend`)**：
   - 在 `preload.ts` 补齐 `mekaSettings.setRemoteProjectBackend(backend)`，同步 `vite-env.d.ts`。
   - 新建 `apps/desktop/src/renderer/hooks/useRemoteProjectBackend.ts`：
     - 从 `window.electronAPI.mekaSettings.getP4()` 读取 `remoteProjectBackend` 与 `remoteProjectBackendSource`；
     - 在调用 `setRemoteProjectBackend` 成功后触发模块级订阅广播（同窗口所有组件即时响应，无需整页刷新）；
     - 初始加载未完成前以 `'psb'` 作为安全默认，防止首屏闪烁 MCPR 选项。
2. **新建任务 / 新建工作区（`NewMakerDraftRoute` + `DeviceSwitcherPill` + `FolderPickerPopover`）**：
   - `backend === 'psb'` 时：
     - `NewMakerDraftRoute` 不调用 `mekaSettings.router.get()`，且不传 `onMcpRemoteSelect` 给 `DeviceSwitcherPill`（除非草稿本身被恢复为 `mcprSelected === true`）；
     - `DeviceSwitcherPill` 仅在 `Boolean(onMcpRemoteSelect) || mcprSelected` 时渲染「MCPR 远程」条目——PSB 轨下只显示「本机 / 已配对设备 / 远程工作区」；
     - `FolderPickerPopover` 仅在 `mcprRemoteOnly || Boolean(onSelectRemoteSession)` 时渲染 `MekaRemoteSessionPicker`，PSB 轨完全不渲染 MCPR 选择器与连接提示。
3. **Orca 协同创建 Worker（`CreateWorkerPopover.tsx`）**：
   - 判定 `usePsbWorkerTrack = backend === 'psb' && parseMcprRemoteHostId(leadSession?.remoteHostId) === null`：
     - `usePsbWorkerTrack === true`：**不再调用 `mekaSettings.router.listInstances()`**，改为调用 `window.electronAPI.psbRemote.listWorkspaces()` 展示可用/已占用的 PSB 远程工作区列表（含在线态与占用态提示，未占用项提示先到「远程工作区」确认占用），选中后提交 `remoteHostId = buildPsbWorkspaceHostId(workspace.id)`，并设 `workerRemoteCodexTransport = 'psb'`；
     - `usePsbWorkerTrack === false`（切回 `'mcpr'` 轨或存量 `mcpr:` Lead）：100% 保持原 MCPRouter 实例选择逻辑。
4. **Meka 项目编辑页（`MekaProjectRoleEditorRoute.tsx`）**：
   - `backend === 'psb'` 时隐藏 `<MekaProjectRemoteInstances />`（不加载 MCPR 实例与模板），替换为简洁的「远程工作区」状态说明与快捷跳转提示；仅在 `backend === 'mcpr'` 时渲染原 MCPR 实例绑定区。
5. **Meka 助理设置页（`MekaAssistantSettingsSection.tsx`）**：
   - 顶部增加「远程项目后端」选择器：`PSB 远程工作区（默认推荐）` / `MCPRouter（兼容模式）`；若受环境变量 `CINDY_MEKA_REMOTE_PROJECT_BACKEND` 覆盖，禁用切换并显示「当前由环境变量锁定」。
   - `backend === 'psb'` 时，不再自动展开 MCPRouter 连接/工具/模板/实例区（若检测到本机仍有历史 MCPRouter 已连接凭证，仅提供一行轻量「断开历史 MCPRouter 凭证」按钮，避免残留凭证无法清理）；切到 `'mcpr'` 时完整展开既有 MCPRouter 配置区。

### 2.2 「远程项目」插件 PSB 轨彻底去 MCPR 露出（WP8b）

1. **首屏与运行时文案零泄漏（`panel.html` & `panel.js`）**：
   - `panel.html` 初始认证遮罩文案改为中性「正在连接远程项目…」，`#connectRouterButton` 默认 `hidden`（仅 `state.backend === 'mcpr'` 时显示）。
   - `panel.js` 默认后端兜底改为 `status.backend || 'psb'`；错误格式化函数按 `state.backend` 分流：
     - `psb` 轨：`AUTH_REQUIRED`/`AUTH_EXPIRED` →「Cindy 登录态已失效，请重新登录后重试」；`PSB_UNAVAILABLE`/`MCPR_UNAVAILABLE` →「暂时无法连接远程项目服务，请检查网络后重试」；所有错误与空态**严禁出现 `MCPR` / `MCPRouter`**。
     - `mcpr` 轨：完整保留既有 MCPRouter 提示与登录按钮。
2. **Agent 工具目录与指引动态按轨输出（`main.js`）**：
   - `list_tools` 先解析当前 `provider.backend`：
     - `backend === 'psb'`：
       - `rules` / `guidance` 全部输出 PSB 语义（如「写远端仓库文件使用 Orca worker：`create_worker` 的 `remoteHostId` 传 `psb-workspace:<workspaceId>`」「提审走 Meka 工作区多仓自动提审」），**零出现 `mcpr:` / `MCPRouter` / `MCPR_PROJECT_REQUIRED`**；
       - 工具目录对外展示中性 `remote_status`（`mcpr_status` 仅作 `call_tool` 静默兼容别名，不在 PSB 轨 `list_tools` 暴露）。
     - `backend === 'mcpr'`：完整保留既有 MCPR 规则与工具列表。
3. **Manifest、i18n 与 Skill 文案（`ghost.json`、`locales/*.json`、`skills/submit-flow/SKILL.md`）**：
   - 保留 `ghost.json` 的 `"id": "mcpr-project-manager"` 与 `"slots"`（保证老用户零弹窗原地升级），将 `description`、`whenToUse`、`skill.items[0].description` 中的 "MCPR" 全部替换为「远程项目」/ `Remote Project`。
   - `skills/submit-flow/SKILL.md` 重排结构：首屏讲 PSB 远程工作区 +「Meka 工作区」自动提审主流程，原 MCPR `git_submit` 流程收拢至末尾「兼容模式（MCPR 轨）」小节。

---

## 3. PSB 网页端完善设计（WP7）

### 3.1 路由与侧栏导航设计（严守 PSB Web 路由不变量）

在 `packages/web/src/app/cindy-meka-routes.ts`、`nav.ts`、`router.tsx` 新增：
- 列表/多仓看板路由：**`/cindy-meka/auto-review`**（常量 `CINDY_MEKA_AUTO_REVIEW_PATH`，标题 `自动提审`，`alsoBelow: true`）；
- 单条 Run 详情与终审路由：**`/cindy-meka/auto-review/:runId`**（常量 `CINDY_MEKA_AUTO_REVIEW_DETAIL_PATH`）。
- 权限与可见性策略：与 `CindyMeka` 组内其他叶子保持一致——**菜单叶子对登录用户可见**，写操作（批准高风险 / 退回修改 / 中止 / 重试）由服务端鉴权校验并在页面内诚实标注当前账号权限（符合 PSB `R-UI-5` 原则）。

### 3.2 页面 1：自动提审多仓看板页（`/cindy-meka/auto-review`）

对接 WP1 既有接口 `GET /api/auto-review/dashboard` 与 `GET /api/auto-review/runs`：
1. **顶部筛选栏**：
   - 项目筛选（`projectKey`）、状态分组 Tab（`进行中` / `待人工处理` / `历史回执`）、`JiraKey` 搜索框、聚合模式切换（**按批次 / JiraKey 聚合** vs 平铺列表）+ 手动「刷新」按钮（不静默下发任何客户端命令）。
2. **多仓批次聚合视图（一仓一单）**：
   - 同一 `batchId`（或同 `jiraKey`）下的多个仓库卡片聚合在同一批次容器内，头部展示 `JiraKey`、发起人、协作人摘要、批次总进度（如「2/3 仓库已完成，1 个待终审」）。
   - 每条独立 Run 卡片展示：
     - `repoKey`、`targetType` 徽章（`本地 P4` / `PSB 远程 Git`）、`pipelineStage` 阶段进度条、`riskLevel` 风险徽章；
     - **活跃租约徽章**（当 `run.activeLease` 非空时）：`处理中 · <ownerName>（<deviceId 短码>）` 及租约过期倒计时；
     - **关键快捷动作**：若处于 `waiting_human_approval` 可直接跳转详情页或弹出确认框执行程序终审；所有卡片点击进入 `/cindy-meka/auto-review/:runId`。
3. **部署双轨策略轻量提示条（零迁移）**：
   - 页面顶部信息卡只读展示当前部署的远程项目默认轨（`PSB 远程工作区`）及与 Cindy 客户端环境开关一致的说明，不新增数据库迁移（严守禁止修改 `001`~`081` 迁移红线）。

### 3.3 页面 2：提审单详情与终审页（`/cindy-meka/auto-review/:runId`）

对接 `GET /api/auto-review/runs/:runId` 与 `POST /api/auto-review/runs/:runId/actions`：
1. **概览区块**：`jiraKey`、`batchId`（支持跳回同批次全部仓库）、`repoKey`、`targetKey`（若是 `psb:<workspaceId>` 可直接 `<Link to="/remote/workspaces/:workspaceId">` 跳转远程工作区详情！）、`ownerName`/`actorName`/`collaborators`、`description`、当前活跃租约状态、入库单号（`submittedChangelist` / `mergeCommitSha`）。
2. **圈定文件与初检/云端评审结果**：展示 `authorizedPaths[]`、`checkSummary`、`reviewVerdict`（含 `issues[]` 文件/行号/严重级别/修复建议）。
3. **高风险程序终审与人工决策区**：
   - 根据 `pipelineStage` 呈现精确可用动作（均带 `expectedRevision` 乐观锁与二次确认弹窗，防止并发覆盖）：
     - `waiting_human_approval`：**批准高风险合入（`approve_high_risk`）**、**退回修改（`reject_high_risk`，必填原因）**；
     - `paused_local_limit`：**重置并继续（`resume_local`）**；
     - `paused_remote_manual`：**授权继续云端循环（`resume_remote`）**；
     - 非终态通用：**中止提审（`cancel`，二次确认）**；
   - 若服务端返回 `403`（非程序/无权限）或 `409`（版本冲突），给出清晰中文提示并自动刷新最新权威状态。
4. **完整审计时间线**：渲染 `history[]`（`AutoReviewAuditEvent[]`），含阶段变更、操作人、审批人、时间戳与摘要。

### 3.4 页面 3：远程工作区详情页关联提审（`/remote/workspaces/:workspaceId`）

在 `packages/web/src/pages/remote-workspace-overview-page.tsx` 增加轻量只读卡片 `<WorkspaceAutoReviewCard workspaceId={workspaceId} />`：
- 调用 `GET /api/auto-review/runs?workspaceId=<workspaceId>&limit=20`（服务端在 `routes/auto-review.ts` & `review-route-inputs.ts` 为既有列表接口增加可选 `workspaceId` 与 `batchId` 查询过滤，**零新路由、零迁移**；若服务端尚未带该过滤参数，前端兼容按 `targetKey` 前缀二次过滤）；
- 展示该工作区（主仓 + 全部子仓）最近/进行中的自动提审单列表（`jiraKey`、`repoKey`、阶段徽章、活跃租约状态），点击直达 `/cindy-meka/auto-review/:runId`；
- 无关联提审单时展示简洁空态，**零轮询风暴、零额外客户端命令触发**。
- 同步核查 `remote-workspace-create-modal.tsx` 与模板选择页：确认新建工作区表单无任何 MCPR 残留文案与字段。

---

## 4. 安全边界与兼容性红线

1. **严格禁止修改既有迁移**：`runtime-17/packages/server/src/infrastructure/db/migrations/001`~`081` 任何文件不可修改，本次零新增数据库迁移。
2. **严格遵守品牌术语红线**：三仓新增代码、文档、网页端与插件文案零出现禁用词。
3. **严禁触碰禁改目录**：`runtime-16/meka-p4/*`、`runtime-17/packages/remote-client/src/stream/*`、PSB 生产部署配置一律不碰。
4. **守卫测试零回退**：PSB 网页端 `nav.test.ts` / `primary-nav.test.ts` / `nav-state.test.ts` / `auth-gate.test.ts`、服务端 `docs-catalog-wiring.test.ts` / `auth-route-policy.test.ts`、Cindy `check:host-channels` / `check:brand-terminology` / `dialogScrimDismissal.test.ts` / `modalSurfaceContract.test.ts` 必须全部绿灯。
