# PSB 轻量「远程项目」独立建模与双轨纠偏执行计划

> **设计依据**：`docs/plans/auto-review-collab/11-lightweight-remote-projects-design.md`（已完整对齐原 MCPR 仓 `runtime-18` 设计并纳入纯个人禁分享、按账户名划分隔离目录、模板 `runtimeContract` 构建缓存与子模块/SSH 传输边界全部细节）
> **拆包原则**：6 个并行工作包（WP9a / WP9b / WP9c / WP10a / WP10b / WP10c）实现 **100% 文件级互斥（File-Disjoint）**，按冻结 Wire 契约分层并行实施与真实环境验收。

---

## 1. 并行编排拓扑与波次依赖

```mermaid
flowchart TD
    Contract["契约冻结\n(11-design §2 & §3.6 & §6.1)"]
    Contract --> WP9a["WP9a: PSB Shared + Server + 迁移 082\n(runtime-17)"]
    Contract --> WP9b["WP9b: PSB Remote-Client 镜像/清理/构建/隔离家目录\n(runtime-17)"]
    Contract --> WP10a["WP10a: Cindy Host + Bridge + WorkerTarget\n(主仓 apps/desktop/src/shared,main,preload)"]

    WP9a --> WP9c["WP9c: PSB Web /remote/projects\n(runtime-17 packages/web)"]
    WP10a --> WP10b["WP10b: Cindy Renderer 并列入口与 Picker\n(主仓 apps/desktop/src/renderer)"]
    WP10a --> WP10c["WP10c: mcpr-project-manager 插件纠偏\n(runtime-16/mcpr-project-manager)"]

    WP9a & WP9b & WP9c --> V1["阶段验证 A: PSB 测试服部署与 API/Web 实测"]
    V1 & WP10b & WP10c --> V2["阶段验证 B: 本地 Cindy Dev 端到端全链路实测"]
```

- **Wave 1（三路完全并行）**：`WP9a`（PSB Shared + Server + `082`）、`WP9b`（PSB Remote-Client）、`WP10a`（Cindy Host 按冻结契约先行实现与单测）；
- **Wave 2（契约与 Host 类型就绪后三路完全并行）**：`WP9c`（PSB Web）、`WP10b`（Cindy Renderer）、`WP10c`（`mcpr-project-manager` 插件）；
- **Wave 3（真实环境联调验收）**：PSB 测试服增量部署 + 本地 Cindy Dev（`--isolated=dev`）全链路实测。

---

## 2. 冻结 Wire 契约清单（跨包零漂移红线）

1. **PSB 节点能力位（`RemoteClientCapabilities`）**：
   - `gitMirrorCache?: boolean`（缺省 `false`，旧节点降级纯 `git clone`）；
   - `projectBuild?: boolean`（缺省 `false`，标识节点支持 `runtimeContract` 远程构建 + 内容寻址缓存 + 产物索引）。
2. **个人账户目录隔离与 Marker 契约**：
   - 宿主机隔离路径：`<projectsRoot>/<accountSlug>/<instanceDir>`（`<projectsRoot>` 默认 `<workspaceRoot>/.psb-projects`）；
   - `accountSlug` 由 PSB 登录账号规范化派生并在建实例时固化到 `remote_project_instances.owner_account_slug`；`instanceDir` 严格匹配 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/`；
   - 共享镜像目录：`<workspaceRoot>/.psb-git-mirrors/<projectSlug>-<sha8>.git` 及 `.submodules/`；
   - 个人持久 Agent 家目录：`<workspaceRoot>/.psb-agent-homes/<accountSlug>/{claude,codex,pi}`；
   - `.psb/workspace.json` 固定包含 `{ kind: 'remote-project', workspaceId: 'proj:' + instanceId, projectInstanceId: instanceId, ownerPersonId, ownerAccountSlug, name }`。
3. **纯个人归属与零分享安全契约**：
   - 所有 `/api/remote/projects/*` 与 `/api/cindy/remote/projects/*` 端点强制校验 `instance.ownerPersonId === actor.id`，非本人返回 `403 PROJECT_FORBIDDEN`；**连管理员也不能绕过伪装他人写入**（管理员仅允许只读排障、策略/配额管理与紧急清理孤儿失败记录，且强制审计）；
   - **严禁注册**任何 `share` / `collaborators` / `occupy` / `release` / `transfer` 路由；既有 `/share/:workspaceId`、`remote-workspace-share` 与协同桥接显式拒绝 `proj:` 与 `remote_project_id != NULL` 会话；
   - **活跃会话保护（`session-open` idle guard）**：当轻量项目下存在正在交换数据的活跃 Agent 隧道（最近 ~10s 有字节流动）时，修改工作树/HEAD 的写操作（`restore`/`commit`/`pull`/`push`/`checkout`/`delete`）先等待短暂 idle（最长 15s），超时返回 `409 PROJECT_SESSION_ACTIVE`；静默常开隧道不阻塞，`stage`/`unstage` 走索引锁允许并发。
4. **PSB HTTP 路由与错误码**：
   - 完整路由见 `11-lightweight-remote-projects-design.md` §3.6（含 `templates`、实例 CRUD、`vcs/*` 全量含 `submodulePath`、`runtime-contract`、`builds/*` 含 `events?afterSeq=` & `artifact?file=`、`server`、`agent-sessions`）；
   - 冻结错误码：`PROJECT_FORBIDDEN`（403）、`PROJECT_NOT_FOUND`（404）、`PROJECT_QUOTA_EXCEEDED`（409）、`PROJECT_NAME_CONFLICT`（409）、`PROJECT_STATE_CONFLICT`（409）、`PROJECT_SESSION_ACTIVE`（409，活跃隧道正在流转数据，等 idle 超时拦截）、`PROJECT_HAS_UNCOMMITTED_CHANGES`（409，附 `{ dirtyRepoCount, uncommittedFileCount, unpushedCommitCount, repos }`）。
5. **Cindy 目标前缀与 Bridge 契约**：
   - 轻量远程项目：`psb-project:<instanceId>`（`PSB_PROJECT_HOST_PREFIX = 'psb-project:'`，免占有锁、禁分享）；
   - 重型远程工作区：`psb-workspace:<workspaceId>`（保留占有锁校验）；
   - 底层 Agent 隧道：`psb:<psbSessionId>`（双类共用唯一字节隧道）；
   - Bridge 动作集：`projects.templates`、`projects.list`、`projects.create`、`projects.delete`、`git.*`、`builds.*`（含 `runtime-contract` 与产物拉取对接 Cindy 本地服 Supervisor）、`server.*`、`worker.target`（彻底移除 `workspaces.occupy`）。
6. **Auto-Review 候选键**：
   - `source: 'account_remote_project'`，`repoKey = normalizeRepoKey(remoteUrl, 'gitlab')`，`targetKey = 'psb-proj:' + instanceId`（子仓追加 `::${repoId}`），仅扫描本人 `ready` 实例。

---

## 3. 严禁触碰清单（Forbidden Files & Environments）

任何 Worker 触及下列任一项即视为违约，合并门禁直接打回：

- **禁止修改**：`runtime-18/**`（原 MCPR 参考仓，仅限只读参考，**绝对禁止写入任何文件**）
- **禁止修改**：`runtime-16/meka-p4/**`（P4 插件仓全部文件）
- **禁止修改**：`runtime-17/packages/remote-client/src/stream/capture.ts`、`runtime-17/packages/remote-client/src/stream/encoders.ts`
- **禁止修改**：`runtime-17/packages/server/src/infrastructure/db/migrations/001_*.ts` ~ `081_*.ts`（历史迁移冻结）
- **禁止破坏**：`runtime-17/packages/server/src/domain/remote-workspaces.ts` 中重型工作区占用/释放/分享核心逻辑
- **禁止变更**：`runtime-16/mcpr-project-manager/ghost.json` 中的 `"id": "mcpr-project-manager"`
- **禁止操作**：PSB 生产环境部署、生产数据库读写、`git push --force`、回退用户未提交改动
- **禁止词汇**：全仓文档、代码、测试、文案严禁出现品牌禁词（过 `pnpm check:brand-terminology`）

---

## 4. 文件互斥所有权矩阵（File-Disjoint Work Packages）

| 工作包 | 所属仓库 | 独占目录 / 文件边界（严禁越界编辑） |
| --- | --- | --- |
| **WP9a** | PSB (`runtime-17`) | `packages/shared/src/cindy-remote-projects.ts`、`cindy-remote.ts`、`remote-client.ts`（仅加 `gitMirrorCache`/`projectBuild`）、`index.ts`；`packages/server/src/infrastructure/db/migrations/082_remote_project_instances.ts` & `migrations/index.ts`；`packages/server/src/domain/remote-project-instances.ts`；`packages/server/src/infrastructure/db/remote-project-instance-repo.ts`、`remote-project-build-repo.ts`；`packages/server/src/application/remote-execution-target.ts`、`remote-project-instance-service.ts`、`remote-project-build-service.ts`、`remote-provision-plan.ts`、`remote-agent-session-service.ts`、`remote-agent-tunnel-session.ts`、`remote-workspace-vcs-service.ts`、`remote-workspace-server-service.ts`、`auto-review-candidate-service.ts`；`packages/server/src/http/routes/remote-projects.ts`、`cindy-remote-projects.ts`、`remote-workspace-share.ts`（仅补拒 `proj:` 守卫）、`request-auth.ts`、`auth-route-groups.ts`、`docs-catalog.ts`、`app.ts` 及对应 `*.test.ts` |
| **WP9b** | PSB (`runtime-17`) | `packages/remote-client/src/capabilities.ts`、`packages/remote-client/src/provision/paths.ts`、`system-dirs.ts`、`native.ts`、`cleanup.ts`、`executor.ts`、`git-remote.ts`（新增）；`packages/remote-client/src/project-build/**`（新增）；`packages/remote-client/src/agent-tunnel/managed-homes.ts`（新增）及对应 `agent-tunnel` 家目录与三层环境变量接线；`packages/remote-client/src/**/*.test.ts`（**严禁触碰 `stream/*` 与 `packages/shared`/`packages/server`**） |
| **WP9c** | PSB (`runtime-17`) | `packages/web/src/app/remote-routes.ts`、`nav.ts`、`router.tsx`；`packages/web/src/api/remote-projects.ts`；`packages/web/src/pages/remote-projects/**` 及 `packages/web/src/**/*.test.ts(x)` |
| **WP10a** | Cindy (`apps/desktop`) | `apps/desktop/src/shared/remoteProjectBackend.ts`、`psb-remote-project.ts`（新增）；`apps/desktop/src/main/remote-workspace/**`；`apps/desktop/src/main/cindy-brain/psbRemoteProjectBridge.ts` & `__tests__/psbRemoteProjectBridge.test.ts`；`apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts`、`orcaWorkerCreationService.ts` & `__tests__/mekaWorkerTarget.test.ts`；`apps/desktop/src/preload/preload.ts`、`apps/desktop/src/renderer/vite-env.d.ts` |
| **WP10b** | Cindy (`apps/desktop`) | `apps/desktop/src/renderer/components/new-chat/DeviceSwitcherPill.tsx`、`FolderPickerPopover.tsx`、`PsbRemoteProjectPicker.tsx`（新增）及对应 `__tests__/*`；`apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx`、`CreateWorkerPopover.tsx` & `__tests__/CreateWorkerPopover.test.tsx`；`apps/desktop/src/renderer/locales/**` |
| **WP10c** | Meka 插件 (`runtime-16`) | `runtime-16/mcpr-project-manager/**`（不含 `node_modules/` 与历史 `.cindy` 归档） |

---

## 5. 各工作包详细交付清单与验收标准

### WP9a：PSB Shared + Server 独立建模、迁移 `082`、构建任务与 Auto-Review 融合

- **核心任务**：
  1. 在 `packages/shared` 冻结 `CINDY_REMOTE_PROJECT_ROUTES`、全套 DTO 与错误码，并在 `RemoteClientCapabilities` 添加 `gitMirrorCache?: boolean`、`projectBuild?: boolean`；
  2. 新增迁移 `082_remote_project_instances.ts`（`remote_project_instances` 含 `owner_account_slug`、`remote_project_template_policies` 含 `runtime_contract_json` 与 `submit_target_branch`、`remote_project_build_tasks`、以及 `remote_agent_sessions.remote_project_id`）；
  3. 实现 `accountSlug` 规范化/防碰撞生成器与 `RemoteProjectInstanceService`：
     - 纯个人鉴权 `assertPersonalProjectOwner`（任何跨人访问返回 `403 PROJECT_FORBIDDEN`，零分享路由，并在共享工作区/协同路由拒绝 `proj:` 目标）；
     - 模板列表、个人配额事务校验、自动择优宿主机、复用 `buildProvisionPlan` 纯 Git 流程（按 `gitMirrorCache` 决定 mirror 步骤）；
     - 4 阶段安全删除（权限与状态闸门 → 脏改动 `409 PROJECT_HAS_UNCOMMITTED_CHANGES` 拦截 → 取消构建 + 停服 + 停活跃 Agent 会话 → `workspace.cleanup` + 删行释放配额）；
  4. 实现 `RemoteExecutionTargetResolver` 与 `RemoteProjectBuildService`，复用并补齐：
     - 全量 Git 读写与浏览操作（含 `submodulePath`、`tree`/`read`/`search`/`diff`/`log`/`show`/`branches`/`stage`/`unstage`/`restore`/`commit`/`pull`/`push`/`checkout`、实例级操作互斥锁、统一 PSB 个人 git 身份）；
     - 模板 `runtimeContract` 读取、远程构建任务创建/取消/事件续传(`afterSeq`)/产物下载；
     - 远端 Linux `workspace.server` 控制与 `remote_agent_sessions` / `remote-agent-tunnel-session.ts`（免占用锁，透传 `ownerAccountSlug` 供节点隔离家目录）；
  5. 注册 `/api/remote/projects/*` 与 `/api/cindy/remote/projects/*` 路由，完整接入 `request-auth.ts`、`auth-route-groups.ts`、`docs-catalog.ts`；
  6. 在 `AutoReviewCandidateService` 接入 `account_remote_project`（仅扫描本人 `ready` 实例，PSB 权威 `repoKey` 去重）。
- **必过验证**：
  - `001`~`082` 迁移测试；`remote-projects.test.ts`、`cindy-remote-projects.test.ts`（覆盖账户目录名生成与防碰撞、跨人 403、管理员写操作拒访 403、零分享拒访、活跃会话 `PROJECT_SESSION_ACTIVE` idle 守卫、配额超限、脏改动 409 拦截与 `confirmDirty: true` 清理释放、构建任务状态与产物索引、Agent 会话免占有锁）；
  - `cindy-proxy-auth.test.ts`、`auth-route-policy.test.ts`、`docs-catalog-wiring.test.ts`、`auto-review-candidate-service.test.ts`、`remote-workspaces*.test.ts`（零回归）；
  - `packages/shared` & `packages/server` `typecheck`。

### WP9b：PSB Remote Client 镜像加速、账户隔离清理、构建缓存与安全家目录

- **核心任务**：
  1. 在 `capabilities.ts` 点亮 `gitMirrorCache: true` 与 `projectBuild: true`（Linux 宿主机按工具链可用性点亮）；
  2. 实现 `git-remote.ts`（`isRemoteGitCommand` 传输边界判定 + 每次调用独立临时 SSH 密钥文件 `<id>.<random8>.key` `0600` + `finally` 清理）与相对 `.gitmodules` URL 解析（`resolveSubmoduleUrl`）；
  3. 在 `provision/native.ts` & `executor.ts` 实现主仓 + 子仓 Bare Mirror 同步（`sync-git-mirror` 单机文件锁 + `--reference-if-able --dissociate` + 有界 `submoduleWarnings`）；
  4. 在 `provision/paths.ts`、`system-dirs.ts`、`cleanup.ts` 中：
     - 放行 `<projectsRoot>/<accountSlug>/<instanceDir>` 隔离路径，严格拦截 `..`、绝对路径逃逸、symlink 穿越、非本人/不匹配 `.psb/workspace.json` marker（回 `WORKSPACE_DIR_NOT_OURS`）；
     - 保护 `.psb-git-mirrors`、`.psb-projects` 根、`.psb-agent-homes` 永不被删；
  5. 实现 `project-build/` 执行器（继承原 MCPR 内容寻址构建缓存 7 天 TTL / 20 条上限 / 同输入并发收敛 / 产物 SHA-256 清单 / 取消进程树回收）；
  6. 实现 `agent-tunnel/managed-homes.ts`：轻量项目按 `<accountSlug>` 持久化隔离 `HOME`/`CLAUDE_CONFIG_DIR`/`CODEX_HOME`，强制三层环境变量清洗，严禁继承控制面 token 或他人密钥。
- **必过验证**：
  - `packages/remote-client` 全套新增单测（相对 `.gitmodules` URL、并发 SSH 密钥无竞态、mirror 首次/更新/降级、账户路径穿越与 symlink 拒删、构建缓存命中/并发收敛/取消、Agent 家目录隔离与控制面 env 过滤）；
  - `git diff --name-only` 确认零触碰 `stream/capture.ts`、`stream/encoders.ts`；
  - `packages/remote-client` `typecheck`。

### WP9c：PSB Web 独立「远程项目」界面

- **核心任务**：
  1. 在 `remote-routes.ts`、`nav.ts`、`router.tsx` 新增 `/remote/projects` 与 `/remote/projects/:projectId`；
  2. 封装 `packages/web/src/api/remote-projects.ts`；
  3. 实现 `packages/web/src/pages/remote-projects/` 列表页（仅个人项目、配额条、新建弹窗、删除含脏改动确认）与详情页（概览与 Git 含子仓/`submoduleWarnings`、构建与服务器、Agent 会话）；
  4. 确认零 `占用`/`释放`/`转移`/`分享`/`Unity`/`串流` 控件，`/remote/workspaces` 原有重型工作区零回归。
- **必过验证**：`packages/web` 路由/页面单测、`typecheck`、`build`。

### WP10a：Cindy Host 轻量项目客户端、Bridge 与 Worker 目标纠偏

- **核心任务**：
  1. 在 `apps/desktop/src/shared/remoteProjectBackend.ts` 新增 `PSB_PROJECT_HOST_PREFIX = 'psb-project:'`、`buildPsbProjectHostId`、`parsePsbProjectHostId`，新增 `psb-remote-project.ts` 类型定义；
  2. 在 `apps/desktop/src/main/remote-workspace/` 新增轻量远程项目全量 HTTP 方法（含 `builds/*` 与 `runtime-contract`）与 IPC 注册，暴露至 `preload.ts` / `vite-env.d.ts`；
  3. 改造 `apps/desktop/src/main/cindy-brain/psbRemoteProjectBridge.ts`：全面切向 `/api/cindy/remote/projects/*`（支持 `projects.create/delete`、`git.*`、`builds.*` 对接 Cindy Main 本地服 Supervisor、`server.*`、`worker.target` 产出 `psb-project:<instanceId>`），**彻底移除** `workspaces.occupy` 与 `ensureWorkspaceLocked`；
  4. 改造 `mekaWorkerTarget.ts` & `orcaWorkerCreationService.ts`：PSB 轨优先匹配本人轻量远程项目（`psb-project:<instanceId>`，免占有锁直建 `psb:<psbSessionId>` 会话），保留 `psb-workspace:<workspaceId>` 既有占有锁保护。
- **必过验证**：`psbRemoteProjectBridge.test.ts`、`mekaWorkerTarget.test.ts`、`remote-workspace/__tests__/*`、`pnpm check:host-channels`、`pnpm --filter desktop typecheck`。

### WP10b：Cindy Renderer 并列入口、`PsbRemoteProjectPicker` 与去 MCPR 文案

- **核心任务**：
  1. 改造 `DeviceSwitcherPill.tsx`、`FolderPickerPopover.tsx`、`NewMakerDraftRoute.tsx`：恢复「本机」「远程项目」「远程工作区」清晰并列入口；PSB 轨「远程项目」使用 `PsbRemoteProjectPicker.tsx`（个人列表 + 模板新建 + 脏改动确认删除，零 `MCPR` 文案），MCPR 轨无缝回退 `MekaRemoteSessionPicker.tsx`；「远程工作区」始终独立存在；
  2. 改造 `CreateWorkerPopover.tsx`：PSB 轨优先列出本人轻量远程项目（`psb-project:<instanceId>`），独立分组展示重型工作区（`psb-workspace:<workspaceId>`）；
  3. 更新 i18n 词条并过 `pnpm check:i18n` 与 `pnpm check:brand-terminology`。
- **必过验证**：`DeviceSwitcherPill.test.tsx`、`FolderPickerPopoverSearch.test.tsx`、`CreateWorkerPopover.test.tsx`、`PsbRemoteProjectPicker.test.tsx`、`pnpm check:engineering-guards`、`pnpm --filter desktop typecheck`。

### WP10c：`mcpr-project-manager` 插件纠偏（`runtime-16/mcpr-project-manager`）

- **核心任务**：
  1. 保持 `ghost.json` `"id": "mcpr-project-manager"` 不变，MCPR 轨行为零退化；
  2. PSB 轨彻底移除「占用/释放/被他人占用」提示与按钮；
  3. PSB 轨补齐自助「新建项目（模板 + 实例名/分支 + 配额）」「切换项目」「删除项目（脏改动明细二次确认）」，完整衔接 Git 主仓/子仓、`runtimeContract` 远程构建+本地服启动与远端服务器启停/日志；
  4. 全面扫描 `ghost.json`、`locales/`、`panel.html`、`panel.js`、`main.js`、`skills/`，确保 PSB 轨零 `/mcpr/i` 可见文案泄露与零品牌禁词。
- **必过验证**：插件单测/语法检查 + PSB 轨可见文案正则扫描 + 双轨对照验收。

---

## 6. 真实环境联调与端到端验收清单

### 阶段验证 A：PSB 测试服增量部署与真实 API/Web 验真

> 严禁触碰 PSB 生产环境与 `runtime-18`。

1. **构建与单测**：在 `runtime-17` 运行 `shared` / `server` / `remote-client` / `web` 全量相关单测与 `typecheck`；
2. **测试服部署**：`node deploy/test-fast.mjs --server --web --client`（验证 `082_remote_project_instances.ts` 自动迁移成功）；
3. **真实 API 端到端链路验证**：
   - **账户目录与隔离验真**：用户 A 调用 `POST /api/cindy/remote/projects` 创建实例，确认磁盘路径精确落在 `<projectsRoot>/<accountSlugA>/<instanceDir>`、不包含 P4/Unity 文件、不出现在 `/api/remote/workspaces` 中；
   - **纯个人禁分享验真**：用户 B 凭有效 OIDC Token 访问用户 A 的实例（GET/VCS/Build/Server/Agent-Session/Delete）全部返回 `403 PROJECT_FORBIDDEN`；尝试 `/share` 或 `/occupy` 路径均被拒；
   - **镜像缓存与子模块验真**：首次创建落盘 `.psb-git-mirrors/`，同模板二次创建命中 `--reference-if-able` 明显提速；含相对 URL `.gitmodules` 的仓库主仓与子仓均可正常 fetch/status/diff；
   - **构建缓存与产物验真**：对配置 `runtimeContract` 的模板调用 `POST .../builds` 两次，验证首次执行构建并生成 SHA-256 产物清单、二次同输入命中 `cacheHit: true` 秒级完成且产物可按路径流式下载；
   - **脏改动删除与配额释放验真**：制造未提交改动后调用 `DELETE`（不带 `confirmDirty`）必须返回 `409 PROJECT_HAS_UNCOMMITTED_CHANGES`；建立 Agent 会话（验证免占有锁）后再以 `confirmDirty: true` 删除，验证构建/服务/会话全部停止、磁盘清理干净、DB 行移除、配额立即回升；
   - **Auto-Review 融合验真**：`POST /api/auto-review/candidates/resolve` 仅发现当前用户的 `account_remote_project` 脏仓并与本机/工作区同仓按 `repoKey` 正确去重；
   - **PSB Web 验真**：浏览器打开 `/remote/projects` 与 `/remote/workspaces`，确认双页完全独立、无交叉污染。

### 阶段验证 B：本地 Cindy Dev 端到端全链路验收

1. **本地门禁**（Cindy 主仓）：`pnpm test:unit:related`、`pnpm --filter desktop typecheck`、`pnpm check:host-channels`、`pnpm check:i18n`、`pnpm check:engineering-guards`、`pnpm check:brand-terminology`；
2. **本地 Cindy Dev 真机实测**（指向 PSB 测试服，启动 `--isolated=dev`）：
   - **并列入口**：新建对话页清晰并列「本机」「远程项目」「远程工作区」，PSB 轨界面零 `MCPR` 文案；
   - **个人自助闭环**：在「远程项目」按模板新建 → 直接对话（经 `psb:<psbSessionId>` 执行代码读写，全程零占用锁弹窗）→ 验证 `HOME` 隔离持久；
   - **重型工作区独立**：切到「远程工作区」，确认原有占有/释放与远程桌面串流完好无损；
   - **Worker 免占有锁**：通过 `CreateWorkerPopover` 与自动匹配服务器目标创建 Worker，直接命中 `psb-project:<instanceId>` 启动远端会话，不触发重型工作区占用；
   - **插件面板与本地服闭环**：打开 `mcpr-project-manager`（显示名「远程项目」），确认无占有锁横幅、可自助建/切/删（含脏改动确认）、Git 主/子仓操作与 `runtimeContract` 远程构建+本地服启动正常；
   - **双轨回退**：切至 `remoteProjectBackend = 'mcpr'`，验证创建页与插件均无缝回退原 MCPR 行为且零报错。
