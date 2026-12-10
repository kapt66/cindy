# PSB 轻量「远程项目」独立建模与双轨纠偏设计方案

> **状态**：架构设计冻结稿（已获用户拍板：方案 A —— 在 PSB 服务端独立建模轻量「远程项目」，与重型「远程工作区」彻底分立；已完整通读并对齐原 MCPR 仓库 `runtime-18` 的全部真实实现）
> **关联文档**：
> - 前置双轨与去 MCPR 基线：`07-remote-project-dual-track-design.md`、`09-web-and-workspace-demcpr-design.md`
> - 配套并行执行计划：`12-lightweight-remote-projects-plan.md`
> **参考只读仓**：原 MCPR 仓库（`runtime-18`，仅只读参考，严禁写入）
> **适用范围**：PSB（`runtime-17`）、Cindy Desktop 客户端（主仓 `apps/desktop`）、远程项目插件（`runtime-16/mcpr-project-manager`）

---

## 1. 背景、核心红线与概念彻底分立

前期双轨切换（WP5~WP8）将 `psbRemoteProjectBridge`、创建页入口与 Worker 目标直接挂接到了 PSB 既有的重型 `remote_workspaces` 资源上，产生了**本质性的模型错配**：

1. **资源语义错位**：PSB 既有的「远程工作区（Remote Workspace）」是带 P4 + Git + Unity 编辑器 + 远程桌面串流的重型共享开发机，属于稀缺共享资源，必须走管理员预配置 → 用户 `Occupy（占用）` → 使用 → `Release（释放）` 的排他锁生命周期；
2. **个人自助与隐私边界缺失**：原 MCPR 承载的「远程项目」是面向个人的轻量纯 Git 代码实例（主仓 + 子仓 + 分支/VCS + 模板构建/服务器运行与日志 + Agent 会话），必须按需自助创建、**纯个人归属且禁止分享**、按个人账户名划分隔离目录、无需占有锁、用完随时删除并释放配额；
3. **入口与 Worker 纠偏**：客户端创建页曾把「远程项目」与「远程工作区」合并，既导致用户无法自助建删项目，也导致启动后端服务器 Worker 时被迫依赖重型共享工作区的占用锁。

### 1.1 四条不可违背的核心红线

1. **彻底分立、永不合并**：PSB **「远程工作区（Remote Workspace）」** 与 **「远程项目（Remote Project）」** 是两个并行的一等公民，在数据表、API、Web 页面、客户端入口与插件中彻底分开。
2. **纯个人归属、绝对禁止分享**：轻量远程项目严格属于创建者个人（`owner_person_id === actor.id`），**不可分享、不可跨人读写、无协作授权/分享链接**。严禁接入 `/share/:workspaceId`、`remote-workspace-share` 或任何跨人协作路由；**连管理员也不能绕过伪装他人写入**（仅允许本人读写、VCS、构建、启停服、Agent 隧道与删除；管理员最多仅允许只读排障、配置模板策略/配额与紧急清理孤儿失败记录，且强制审计）；即使在多人协作会话中提及某用户的轻量远程项目，其他成员对其发起任何请求一律拒绝（`403 PROJECT_FORBIDDEN`）。
3. **按个人账户名划分隔离目录**：在节点工作根目录下严格按个人账户名划分隔离目录（`<projectsRoot>/<accountSlug>/<instanceDir>`，默认 `<workspaceRoot>/.psb-projects/<accountSlug>/<instanceDir>`），与重型远程工作区目录（`<workspaceRoot>/<workspaceName>`）物理彻底隔离，并执行严格的路径安全与防穿越校验。
4. **单点双轨开关归属清晰**：`remoteProjectBackend: 'psb' | 'mcpr'` 仅控制「远程项目」后端（默认 `'psb'`，随时可回退 `'mcpr'`），**绝不吞并或隐藏重型「远程工作区」**；待 MCPR 下线时可沿该开关整块干净移除。

### 1.2 重型「远程工作区」vs 轻量「远程项目」分立对比表

| 维度 | 重型「远程工作区」（Remote Workspace） | 轻量「远程项目」（Remote Project） |
| --- | --- | --- |
| **资源定位** | 稀缺、共享的重型远端开发机 | 轻量、个人自助、可随时销毁的代码与运行实例 |
| **代码与运行栈** | P4 + Git + Unity 编辑器 + 远程桌面串流 + 服务器栈 | 纯 Git（主仓 + 子仓）+ 模板 `runtimeContract` 远程构建/本地服产物通道 + 远端服务器启停/日志 + Agent 会话（**无 P4、无 Unity、无桌面串流**） |
| **归属与分享模型** | 共享排他：`Occupy` 锁定 → 仅占有人可写 → `Release` 释放；支持观摩/串流分享 | **纯个人私有、禁止分享**：仅 `owner_person_id === actor.id` 可读写与开隧道，**零占用锁、零分享路由** |
| **磁盘隔离目录** | `<workspaceRoot>/<workspaceName>` | `<projectsRoot>/<accountSlug>/<instanceDir>`（默认 `<workspaceRoot>/.psb-projects/<accountSlug>/<instanceDir>`） |
| **镜像与 Agent 家目录** | 工作区级独立目录 | 共享 Bare Mirror（主仓 + 子仓 `.psb-git-mirrors/`）+ 按账户隔离持久 Agent 家目录（`.psb-agent-homes/<accountSlug>/`） |
| **删除与配额模型** | 重型管理动作 | 个人自助删除：脏改动确认 → 取消在途构建 + 停服 + 停会话 → marker 校验删目录 → 即时释放配额 |
| **PSB 数据表** | 既有 `remote_workspaces`（零破坏） | 新增 `remote_project_instances` + `remote_project_template_policies` + `remote_project_build_tasks`（迁移 `082`） |
| **PSB API 命名空间** | `/api/remote/workspaces/*` & `/api/cindy/remote/workspaces/*` | `/api/remote/projects/*` & `/api/cindy/remote/projects/*` |
| **PSB Web 路由** | `/remote/workspaces` | `/remote/projects` & `/remote/projects/:projectId` |
| **Cindy 目标标识** | `psb-workspace:<workspaceId>` | `psb-project:<instanceId>`（底层 Agent 隧道统一复用 `psb:<psbSessionId>`） |
| **双轨开关归属** | 不受 `remoteProjectBackend` 影响 | 由 `remoteProjectBackend: 'psb' \| 'mcpr'` 单点控制 |

### 1.3 整体架构与双轨拓扑

```mermaid
flowchart LR
    subgraph Cindy["Cindy Desktop 客户端"]
        DS["DeviceSwitcherPill / FolderPicker / NewMakerDraft"]
        CW["CreateWorkerPopover / mekaWorkerTarget"]
        PL["mcpr-project-manager 插件\n(id 保持不变，PSB 轨零 MCPR 文案)"]
        LS["Cindy Main Local Server Supervisor\n(消费 runtimeContract 产物 & 本地起服)"]
        SW{"remoteProjectBackend\n('psb' | 'mcpr')"}
        BR["psbRemoteProjectBridge\n(无 occupy 锁，含 create/delete/builds)"]
        MCR["MekaRouterService\n(MCPR 兼容回退轨)"]
    end

    subgraph PSB["PSB Server (runtime-17)"]
        RProj["/api/cindy/remote/projects/*\n& /api/remote/projects/*\n(纯个人鉴权，严禁分享路由)"]
        RWs["/api/cindy/remote/workspaces/*\n& /api/remote/workspaces/*"]
        SvcP["RemoteProjectInstanceService\n(082 独立表 + 账户目录 + 配额 + 构建 + 安全删除)"]
        SvcW["RemoteWorkspaceService\n(既有占有锁/释放/串流零改动)"]
        SharedExec["复用底座:\nVcsService / ServerService /\nAgentSessionService / Tunnel /\nAutoReviewCandidateService"]
    end

    subgraph RC["PSB Remote Client 节点"]
        Prov["workspace.provision\n(主仓+子仓 Bare Mirror + 相对 .gitmodules 解析)"]
        Clean["workspace.cleanup\n(accountSlug 隔离路径 + marker 校验)"]
        Build["project.build\n(runtimeContract + 内容寻址构建缓存 + SHA-256 产物)"]
        VcsSrv["workspace.vcs.* & workspace.server\n(传输边界动态 SSH 密钥)"]
        Tunnel["agent-tunnel\n(cc-mgr / codex-appserver / pi / exec / host-egress)"]
    end

    DS -->|"渠道1: 远程工作区\n(psb-workspace:<id>)"| RWs
    DS -->|"渠道2: 远程项目"| SW
    CW --> SW
    PL --> SW
    SW -->|"'psb' (默认)"| BR -->|"psb-project:<instanceId>"| RProj
    BR --> LS
    SW -->|"'mcpr' (兼容)"| MCR
    RProj --> SvcP --> SharedExec
    RWs --> SvcW --> SharedExec
    SharedExec --> Prov & Clean & Build & VcsSrv & Tunnel
```

---

## 2. 原 MCPR 设计 → PSB 轻量远程项目完整对齐映射表

通过完整通读原 MCPR 仓库（`runtime-18` 的 `README.md`、`docs/cindy-remote-runtime.md`、`docs/local-server-runtime-integration-plan.md`、`docs/saga2-runtime-contract.json`、`docs/repository-submit-flow.md`、`docs/mcpr-plugin-capability-gateway.md`、`packages/server/src/db/schema.ts`、`packages/server/src/capabilities/project-management.ts`、`packages/server/src/management/project-agent-routes.ts`、`packages/cindy-remote-runtime/src/{remoteInstances,gitRemote,buildTasks,projectBuildExecutor,managedClaudeHome,managedCodexHome}.ts`），下表逐项对齐全部核心机制并明确划分 **本轮必做（MVP 齐套）** 与 **后续可选增强**：

| 领域 | 原 MCPR (`runtime-18`) 真实设计与实现 | PSB 轻量远程项目对齐决策 | 本轮归属 |
| --- | --- | --- | --- |
| **1. 项目模板定义** | `projects` 表：`slug`, `name`, `description`, `repo_url`, `submit_target_branch`（默认 `develop`）, `runtime_contract`（JSON ≤ 64KB，含 `build` / `run.programs` / `config.inputs` / `config.steps`）, `ssh_key_id`, `is_public`；成员访问由 `project_memberships` 控制 | **升级融合**：复用 PSB 既有纯 Git `projects`（`kind = 'git'`）+ 迁移 `082` 新增 `remote_project_template_policies` 承载 `enabled`、`max_instances_per_user`、`default_client_id`、`default_branch`、`submit_target_branch`、`runtime_contract_json`、`ssh_key_ref`；身份与可见性统一由 PSB 账号体系控制 | **本轮必做** |
| **2. 个人账户目录划分** | `remoteInstances.ts:4421`：`workspaces/<ownerSlug>/<instanceSlug>`，其中 `ownerSlug = safeSegment(owner.username \|\| owner.id)`，`instanceSlug = safeSegment(instanceName \|\| id)`；实例名校验 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/` | **严格继承并加固**：落位在 `<projectsRoot>/<accountName>/<instanceDir>`（默认 `<workspaceRoot>/.psb-projects/<accountName>/<instanceDir>`）；`<accountName>` 优先取 PSB 唯一登录账户名 / 企业邮箱 `@` 前缀规范化（`[a-z0-9][a-z0-9._-]{0,48}`），同名碰撞自动追加 `-p<personId>` 后固化至 DB `owner_account_slug`（不随展示名漂移）；禁止 `.`/`..`/保留名/symlink 穿越，与重型工作区目录彻底物理隔离 | **本轮必做** |
| **3. 纯个人归属、绝对不可分享** | `project_agent_instances.user_id` 强绑定创建者；所有 capability 路由与 build 任务均做 `instance.userId === actor.id` 强校验，无跨人分享通道 | **铁律继承并收紧**：`owner_person_id === actor.id` 强校验；**严禁接入 `/share/:workspaceId`、`remote-workspace-share` 或任何跨人协作路由**；**连管理员也不能绕过伪装他人写入**（管理员仅允许只读排障、策略/配额管理与紧急清理孤儿失败记录，且强制审计）；他人访问一律 `403 PROJECT_FORBIDDEN` | **本轮必做** |
| **4. 实例创建、重用、配额与自动清理** | `find-or-create` 按 `(userId, projectId, name)` 唯一；状态 `provisioning / ready / failed / deleting`；已存在目录安全收养；构建缓存 7 天 TTL / 每工作区 20 条自动 prune | **继承 + 强化配额与安全删**：按 `(client_id, owner_person_id, name)` 与 `(client_id, owner_account_slug, name)` 双重唯一；事务内校验模板配额（默认 5）与全局配额（默认 10），超限 `409 PROJECT_QUOTA_EXCEEDED`；支持省 `clientId` 自动择优分配节点；删除走 4 阶段安全保护（权限闸门 → 脏改动 `409 PROJECT_HAS_UNCOMMITTED_CHANGES` 确认 → 取消构建 + 停服 + 停会话 → marker 校验清盘并即时释放配额）；保留构建缓存 7 天/20 条自动 prune | **本轮必做**（闲置超期自动回收为**后续可选**） |
| **5. Git 克隆、Bare Mirror 缓存与子模块两阶段管理** | `mirrors/<projectSlug>.git` + `<projectSlug>.submodules`；**相对 `.gitmodules` URL（`./`/`../`）先基于真实 `repoUrl` 解析**；`submodule sync` 后重写 `submodule.<name>.url` 指向本地 mirror 加速拉取，推送时恢复真实 URL；子模块失败记录有界 `submoduleWarnings` 不阻塞主仓；子模块提交采用「先子仓、后父仓 gitlink」两阶段模型 | **全量继承 + 能力位协商**：在 PSB `remote-client` 落地主仓 + 子仓 Bare Mirror 缓存（`.psb-git-mirrors/`）、相对 `.gitmodules` 解析、`--reference-if-able --dissociate` 克隆与有界 `submoduleWarnings`；通过能力位 `gitMirrorCache` 兼容旧节点（自动降级普通 `git clone`）；所有 Git 读写 API 均支持 `submodulePath` 实现两阶段子模块管理 | **本轮必做** |
| **6. Git 传输边界凭证注入与防直推防线** | `gitRemote.ts` 精确识别远端命令（`fetch`/`pull`/`push`/`clone`/`ls-remote`/`remote update\|prune`/`submodule update`）；`withProjectGitEnv` 每次调用生成**唯一临时密钥文件**（`<id>.<random8>.key`，`0600`，`GIT_SSH_COMMAND` 带 `IdentitiesOnly=yes`），`finally` 销毁；不把 GitLab 写凭证下放到 Agent 容器/家目录 | **全量继承**：在 PSB `remote-client` 的 Git 执行边界统一按 `isRemoteGitCommand` 挂载单次唯一临时 SSH 密钥文件，消除并发刷新竞态删 key 与子模块公钥报错；Agent 隧道环境绝不暴露项目 SSH 私钥或 GitLab 写 token | **本轮必做** |
| **7. Git 全量操作面、分支规则与统一提审** | `git.preview`（500 变更）、`git.tree`（1000 项）、`git.read`（1MB）、`git.search`（200 命中）、`git.diff`（ignoreWhitespace/fullFile，256KB）、`git.log`、`git.show`、`git.branches`、`git.stage`、`git.unstage`、`git.restore`、`git.commit`、`git.pull`（`fetch`/`pull_ff_only`/`force_reset`）、`git.push`、`git.checkout`；原 MCPR 另有 `git.submit` 强制 `cindy-meka/<type>/<slug>` 分支 + GitLab Push Option 建 MR | **读写全齐 + 提审升级 PSB 真源**：① 完整继承全部 Git 浏览与读写操作（含 `submodulePath`、有界上限、PSB 个人 `git_username`/`git_email`、禁止向受保护默认分支 force push）；② 主提审链路升级为 PSB 统一 `AutoReviewCandidateService`（新增 `account_remote_project` 仅扫描本人 `ready` 实例，PSB 权威 `repoKey` 去重 + `auto_review_multi_repo_lease` 单仓单次提审），保留 `submit_target_branch` 配置 | Git 读写与 PSB 统一提审为**本轮必做**；独立 `git.submit` 规则分支（`cindy-meka/<type>/<slug>` + `dryRun` + `appendBranchGuard`）为**后续可选** |
| **8. `session-open` 活跃会话保护与操作互斥锁** | `mcpr-plugin-capability-gateway.md`：远端任务**正在交换数据**（最近 ~10s 隧道有字节流动）时，变更工作树/HEAD 的写操作（`restore`/`commit`/`pull`/`push`/`checkout`/`delete`）先等 idle（最长 15s），超时返回 `409` 阻止踩坏正在干活的 Agent；静默常开隧道不阻塞；`stage`/`unstage` 仅写 index 允许并发并由 `workspaceOperation` 锁 + `index.lock` 串行化 | **完整继承**：在 PSB 服务端 + `remote-client` 落地实例级 `workspaceOperation` 互斥锁与**活跃会话 idle 守卫（active-session guard）**——隧道活跃期先等待短暂 idle 窗口，仍活跃时拒绝破坏性 Git 切换/重置/删除并返回明确 `409 PROJECT_SESSION_ACTIVE`，静默常开会话不阻塞 | **本轮必做** |
| **9. 服务器构建、多服切换、配置、日志与端口隔离** | ① **模板 `runtimeContract` 远程交叉编译 + 本地 Windows 多程序服**：远程按 `build.command` 构建 + 内容寻址缓存（7 天/20 条/并发收敛）+ `afterSeq` 日志流 + 幂等取消 + SHA-256 产物下载（30m TTL）→ Cindy Main 本地 Supervisor 按 `run.programs[]`（多服独立启停/切换/日志，如 `zbroker`…`zagent`）+ `config.inputs[]`/`steps[]`（`databaseAddress`、`set-toml`、`replace-text`、`mount-config` junction）本地运行与进程树回收；② `project_build_profiles` 通用构建配置 | **双模全兼容**：① 完整继承 `runtimeContract` 远程构建 + 内容寻址缓存 + `afterSeq` 事件 + SHA-256 产物下载通道（`/builds/*` & `runtime-contract`），100% 复用 Cindy Main 既有本地服多程序启停/配置替换/端口与进程树管理；② 复用 PSB 既有 `workspace.server` 远端 Linux 服务器启停/日志（并按实例隔离配置与端口池，避免同节点多用户远端服端口冲突） | `runtimeContract` 构建产物通道 + `workspace.server` 远端服为**本轮必做**；通用 `project_build_profiles`（`shell_then_agent` 自定义构建档）为**后续可选** |
| **10. Agent 挂接、家目录隔离与环境变量安全边界** | 隧道支持 `cc-mgr`（`bundleVersion`）、`codex-appserver`、`pi`、`exec`（NDJSON 单次命令限超时/字节/并发）、`host-egress`；按人持久隔离 `claude-home/users/<owner>`、`codex-home/users/<owner>`；子进程 env 严格三层叠加（受控基线 `HOME`/`PATH` → 清洗后请求 `env` → 运行时锁定变量最后覆盖），绝不继承控制面 token 或他人凭证 | **统一到 PSB Agent Tunnel**：轻量项目创建标准 `remote_agent_sessions`（零占用锁），复用 PSB `psb:<psbSessionId>` 字节隧道与五种模式；`remote-client` 按 `<accountName>` 持久化隔离 `.psb-agent-homes/<accountName>/{claude,codex,pi}` 与三层 env 清洗，绝不泄露 PSB 控制面凭证 | **本轮必做** |
| **11. 插件网关与客户端双轨纠偏** | `mcpr-project-manager` 仅经 Host 调逻辑 route（256 KiB 预算、schema 校验、不持 URL/Cookie/Key）；插件通过 `confirm` 槽位确认高风险动作 | **双轨纠偏**：`psbRemoteProjectBridge` 全面切换 `/api/cindy/remote/projects/*`（移除 `workspaces.occupy`），恢复创建页「远程项目」与「远程工作区」并列入口，Worker 创建免占有锁；插件保留 `id: "mcpr-project-manager"`，PSB 轨零 MCPR 文案，MCPR 轨零退化 | **本轮必做** |

---

## 3. PSB 服务端独立建模与迁移设计（`082_remote_project_instances.ts`）

> **硬约束**：严禁修改任何既有迁移 `001_*.ts` ~ `081_*.ts`；严禁改动 `remote_workspaces` 表的占用（`occupy`/`release`/`transfer`）、分享与权限语义。

### 3.1 数据库 Schema（迁移 `082_remote_project_instances.ts`）

在 `packages/server/src/infrastructure/db/migrations/082_remote_project_instances.ts` 新增三张轻量远程项目专属表，并以幂等 `addColumnIfMissing` 扩展 `remote_agent_sessions`：

```sql
-- 1. 轻量远程项目实例表（纯个人归属、按账户名隔离目录、无占用锁、禁止分享）
CREATE TABLE IF NOT EXISTS remote_project_instances (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  owner_person_id INTEGER NOT NULL,
  owner_account_slug TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  name TEXT NOT NULL,
  project_id INTEGER NOT NULL,
  project_name TEXT NOT NULL,
  template_key TEXT NOT NULL,
  source TEXT NOT NULL,
  branch TEXT NOT NULL DEFAULT '',
  commit_sha TEXT,
  path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'creating', -- 'creating' | 'ready' | 'failed' | 'deleting'
  message_zh TEXT,
  submodule_warnings_json TEXT,
  last_operation_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (client_id) REFERENCES remote_clients(id) ON DELETE CASCADE,
  UNIQUE(client_id, owner_person_id, name),
  UNIQUE(client_id, owner_account_slug, name)
);

CREATE INDEX IF NOT EXISTS idx_remote_project_instances_owner
  ON remote_project_instances(owner_person_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_remote_project_instances_client_state
  ON remote_project_instances(client_id, state);

-- 2. 轻量远程项目模板策略与运行契约表
CREATE TABLE IF NOT EXISTS remote_project_template_policies (
  project_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  max_instances_per_user INTEGER NOT NULL DEFAULT 5,
  default_client_id TEXT,
  default_branch TEXT NOT NULL DEFAULT '',
  submit_target_branch TEXT NOT NULL DEFAULT 'develop',
  runtime_contract_json TEXT, -- 可选：继承 MCPR apiVersion:1 构建与本地服运行契约（<= 64KB）
  ssh_key_ref TEXT,           -- 可选：项目部署密钥引用（覆盖全局默认 Git 凭证）
  updated_by_person_id INTEGER,
  updated_at INTEGER NOT NULL
);

-- 3. 轻量远程项目构建任务表（承载 runtimeContract 远程交叉编译与产物索引）
CREATE TABLE IF NOT EXISTS remote_project_build_tasks (
  id TEXT PRIMARY KEY,
  project_instance_id TEXT NOT NULL,
  owner_person_id INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  operation_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued', -- 'queued'|'running'|'packaging'|'artifact_ready'|'completed'|'cancelling'|'cancelled'|'failed'
  phase TEXT,
  progress INTEGER,
  source_ref TEXT,
  resolved_commit_sha TEXT,
  cache_hit INTEGER NOT NULL DEFAULT 0,
  artifact_json TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  FOREIGN KEY (project_instance_id) REFERENCES remote_project_instances(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_remote_project_build_tasks_instance
  ON remote_project_build_tasks(project_instance_id, created_at DESC);
```

- **Agent 会话表兼容扩展**：调用 `addColumnIfMissing(db, 'remote_agent_sessions', 'remote_project_id', 'TEXT')` 与索引 `idx_remote_agent_sessions_project(remote_project_id)`：
  - 重型工作区会话：`workspace_id = <workspaceId>`，`remote_project_id = NULL`（既有行为零变动）；
  - 轻量远程项目会话：`workspace_id = 'proj:' || <instanceId>`，`remote_project_id = <instanceId>`。

### 3.2 个人账户目录名推导与路径安全规范

借鉴原 MCPR `remoteInstances.ts:4421` 的 `workspaces/<ownerSlug>/<instanceSlug>` 布局并针对多用户场景做冲突与逃逸加固：

1. **账户目录名（`accountSlug`）生成规则**（封装在 `packages/server/src/domain/remote-project-instances.ts` 唯一真源）：
   - 优先取 PSB 个人身份的唯一登录账号名（如 `username` / 企业邮箱 `@` 前缀，统一小写并经 `safeAccountSlug` 清洗为 `[a-z0-9][a-z0-9._-]{0,48}`）；
   - 严禁出现 `.`、`..`、以 `.` 开头的隐藏名（如 `.psb`）、路径分隔符、控制字符或系统保留字（`con`/`prn`/`aux`/`nul`/`shared`/`system`）；
   - **唯一性保障**：若极端情况下两个不同 `personId` 清洗出相同 `accountSlug`（或登录名为空），自动附加短后缀 `<slug>-p<personId>`（登录名为空时兜底 `account-<personId>`），且一旦实例创建即把 `owner_account_slug` 固化到 `remote_project_instances`，确保后续展示名变更不影响既有磁盘目录。
2. **实例目录名（`instanceDir`）校验规则**：
   - 沿用原 MCPR `isValidInstanceName`：严格匹配 `/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/`，拒绝 `.` / `..` / `.git` / `.psb`；未传时按 `<templateSlug>-<shortId>` 派生。
3. **最终宿主机隔离路径**：
   - 固定位于宿主机轻量项目根下：`<projectsRoot>/<accountSlug>/<instanceDir>`；
   - 其中 `<projectsRoot>` 默认取 `<workspaceRoot>/.psb-projects`（亦支持宿主机配置独立 `projectsRoot`），与重型工作区 `<workspaceRoot>/<workspaceName>` 完全分根隔离；
   - 归属标记 `<instancePath>/.psb/workspace.json` 固定写入：
     ```json
     {
       "kind": "remote-project",
       "workspaceId": "proj:<instanceId>",
       "projectInstanceId": "<instanceId>",
       "ownerPersonId": 1001,
       "ownerAccountSlug": "alice",
       "name": "saga2-server-dev"
     }
     ```

### 3.3 绝对禁止分享与纯个人权限模型

- **硬鉴权规则**：`RemoteProjectInstanceService` 中所有业务操作（读详情、列会话、VCS、构建、产物下载、远端服务器、创建 Agent 会话、删除）统一经过单一守卫 `assertPersonalProjectOwner(instance, actor)`：
  - 普通用户访问非本人实例（`instance.ownerPersonId !== actor.id`）→ **一律返回 `403 PROJECT_FORBIDDEN`**（列表接口默认仅返回 `WHERE owner_person_id = ?`）；
  - 运维管理员仅允许通过管理员查询参数只读排障、配置模板策略/配额、以及清理孤儿失败实例，**不允许**以他人身份发起代码写入、构建或 Agent 隧道；
- **零分享面守卫**：
  - 严禁在 `/api/remote/projects/*`、`/api/cindy/remote/projects/*` 下注册任何 `share` / `collaborators` / `transfer` / `occupy` / `release` 路由；
  - 既有工作区分享路由（`remote-workspace-share.ts` / `share-stream.ts`）与协同任务桥接在解析目标时显式拒绝 `proj:` 前缀或 `remote_project_id != NULL` 的会话（防绕道分享）。

### 3.4 复用既有底座：`RemoteExecutionTargetResolver`

在 `packages/server/src/application/remote-execution-target.ts` 抽象目标解析器，让既有服务零复制复用：

- `kind === 'workspace'`：保持重型工作区既有占有锁与权限链路不变；
- `kind === 'project'`：校验 `ownerPersonId === actor.id` + `state === 'ready'` + 实例级 `workspaceOperation` 互斥锁（防止并发 Git 写或并发构建踩坏同一检出），**完全不经过占有锁**；
- **复用面**：
  1. `RemoteWorkspaceVcsService`：支持轻量项目全部 Git 读/写操作（`preview/status`、`tree`、`read`、`search`、`diff`、`log`、`show`、`branches`、`stage`、`unstage`、`restore`、`commit`、`pull(fetch/pull_ff_only/force_reset)`、`push`、`checkout`，全部支持 `submodulePath`）；
  2. `RemoteWorkspaceServerService`：支持轻量项目直接运行远端 Linux 服务器（`status/build/start/stop/restart/logs`）；
  3. `RemoteAgentSessionService` & `remote-agent-tunnel-session.ts`：创建轻量项目专属 Agent 会话（`workspace_id = 'proj:' + instanceId`, `remote_project_id = instanceId`），隧道连接时按 `remoteProjectId` 查 `remote_project_instances` 取 `instance.path` 与 `ownerAccountSlug`，下游 `psb:<psbSessionId>` 字节隧道与五种模式（`cc-mgr`/`codex-appserver`/`pi`/`exec`/`host-egress`）100% 复用。

### 3.5 自助创建与 4 阶段安全删除保护链

1. **自助创建（`POST /api/cindy/remote/projects`）**：
   - 校验模板启用状态与用户配额（单模板默认上限 5、全局默认上限 10，事务内统计 `state IN ('creating','ready','failed')`，超限返回 `409 PROJECT_QUOTA_EXCEEDED`）；
   - 自动择优宿主机（显式 `clientId` → 模板 `default_client_id` → 在线、可见、具备 `workspaces` 能力与授权、优先 Linux `server: true` 且轻量项目负载最轻的节点）；
   - 复用 `remote-provision-plan.ts` 纯 Git 检出计划（若节点具备 `capabilities.gitMirrorCache === true`，注入主仓 + 子仓 Bare Mirror 同步与 `--reference-if-able --dissociate`；旧节点无缝降级纯 `git clone`）；**绝不生成 P4、Unity、桌面或串流步骤**；
   - 检出终态回调更新 `state`、`commit_sha` 与 `submodule_warnings_json`。
2. **4 阶段安全删除（`DELETE /api/cindy/remote/projects/:projectId`）**：
   - **阶段 1（权限与状态闸门）**：仅归属人（或管理员清孤儿）可删；`creating` / `deleting` 返回 `409 PROJECT_STATE_CONFLICT`；
   - **阶段 2（脏改动拦截）**：`state === 'ready'` 且 `confirmDirty !== true` 且宿主机在线时，执行轻量 VCS 快检；主仓或任一子仓存在未提交文件或未推送提交（`ahead > 0`）即拒绝并返回 `409 PROJECT_HAS_UNCOMMITTED_CHANGES`（附 `{ dirtyRepoCount, uncommittedFileCount, unpushedCommitCount, repos[] }`）；
   - **阶段 3（全停收尾）**：取消该实例在途 `remote_project_build_tasks` + 幂等停止远端 `workspace.server` 进程 + 强制终止该 `remote_project_id` 关联的全部活跃 `remote_agent_sessions`；
   - **阶段 4（安全清盘与释放配额）**：置 `state = 'deleting'` → 下发 `workspace.cleanup`（`workspaceId = 'proj:' + instanceId`, `path = instance.path`）→ `onSettled` 清理成功（或目录已不存在）后删除 DB 行并**即时释放配额** + 写审计日志。

### 3.6 完整 HTTP 路由契约（`/api/cindy/remote/projects/*` 与 `/api/remote/projects/*`）

> 遵循 R-ARCH-5：Cindy（OIDC Bearer）与 Web（浏览器登录会话）共享完全一致的服务实现与响应 DTO；在 `packages/shared/src/cindy-remote-projects.ts` 冻结路由常量 `CINDY_REMOTE_PROJECT_ROUTES` 并从 `cindy-remote.ts` re-export。

| 方法 | Cindy 路径（Web 去掉 `/cindy` 前缀） | 用途 | 状态码 & 关键错误码 |
| --- | --- | --- | --- |
| `GET` | `/api/cindy/remote/projects/templates` | 纯 Git 项目模板清单（含配额、默认分支、是否配置 `runtimeContract`、可用节点摘要） | `200` |
| `GET` | `/api/cindy/remote/projects` | 当前用户个人轻量远程项目列表（强制仅本人）与配额统计 | `200` |
| `POST` | `/api/cindy/remote/projects` | 按模板自助创建（`{ templateProjectId, name?, branch?, clientId? }`） | `202` / `400` / `409 (PROJECT_QUOTA_EXCEEDED / PROJECT_NAME_CONFLICT / CLIENT_OFFLINE)` |
| `GET` | `/api/cindy/remote/projects/:projectId` | 个人项目详情（状态、检出进度、`commitSha`、`submoduleWarnings`、活跃会话数、`webUrl`） | `200` / `403` / `404` |
| `DELETE` | `/api/cindy/remote/projects/:projectId` | 4 阶段安全删除（`confirmDirty?: boolean`） | `200` / `202` / `403` / `404` / `409 (PROJECT_HAS_UNCOMMITTED_CHANGES / PROJECT_STATE_CONFLICT)` |
| `GET` | `/api/cindy/remote/projects/:projectId/vcs` | Git 主仓 + 子仓状态快照（支持 `?submodulePath=`） | `200` / `403` / `404` / `409` |
| `POST` | `/api/cindy/remote/projects/:projectId/vcs/check` | 触发 Git 状态刷新（含 `refresh`） | `202` / `403` / `404` / `409` |
| `POST` | `/api/cindy/remote/projects/:projectId/vcs/repository` | 全量 Git 读写与浏览操作（`tree`/`read`/`search`/`diff`/`log`/`show`/`branches`/`stage`/`unstage`/`restore`/`commit`/`pull`/`push`/`checkout`，支持 `submodulePath`） | `200` / `202` / `403` / `404` / `409` |
| `POST` | `/api/cindy/remote/projects/:projectId/vcs/revert` | 文件/目录还原 | `202` / `403` / `404` / `409` |
| `GET` | `/api/cindy/remote/projects/:projectId/runtime-contract` | 读取模板级 `runtimeContract`（供 Cindy Main 本地服 Supervisor 使用；无配置返回 `null`） | `200` / `403` / `404` |
| `POST` | `/api/cindy/remote/projects/:projectId/builds` | 启动一次模板构建任务（内容寻址构建缓存命中即秒返 `cacheHit: true`） | `201` / `202` / `403` / `404` / `409` |
| `GET` | `/api/cindy/remote/projects/:projectId/builds/:taskId` | 查询构建任务快照与产物文件索引（SHA-256、大小、过期时间） | `200` / `403` / `404` |
| `POST` | `/api/cindy/remote/projects/:projectId/builds/:taskId/cancel` | 幂等取消在途构建任务 | `200` / `403` / `404` |
| `GET` | `/api/cindy/remote/projects/:projectId/builds/:taskId/events` | 构建日志与阶段事件增量拉取（`?afterSeq=`） | `200` / `403` / `404` |
| `GET` | `/api/cindy/remote/projects/:projectId/builds/:taskId/artifact` | 按路径流式下载构建产物文件（`?file=`，受限于产物清单白名单） | `200` / `403` / `404` / `410` |
| `GET` | `/api/cindy/remote/projects/:projectId/server` | 读取远端 Linux 服务器状态与日志（复用 `RemoteWorkspaceServerService`） | `200` / `403` / `404` / `409` |
| `POST` | `/api/cindy/remote/projects/:projectId/server` | 执行远端 Linux 服务器动作（`build`/`start`/`stop`/`restart`/`logs`/`cancel`） | `200` / `202` / `403` / `404` / `409` |
| `GET` | `/api/cindy/remote/projects/:projectId/agent-sessions` | 列出该轻量项目下的个人 Agent 会话 | `200` / `403` / `404` |
| `POST` | `/api/cindy/remote/projects/:projectId/agent-sessions` | 创建专属 Agent 会话（**无需占有锁**，返回标准 `session.id` 供 `psb:<session.id>` 隧道复用） | `201` / `403` / `404` / `409` |

#### 安全与文档门禁登记（必过）

- `packages/server/src/http/request-auth.ts`：`isCindyRemoteApiPath` 按**精确方法 + 精确路径**逐条放行上述 `/api/cindy/remote/projects/**` 端点（绝不放宽通配）；
- `packages/server/src/http/cindy-proxy-auth.test.ts`：正反向放行/拒绝单测（含显式断言 `/api/cindy/remote/projects/:id/share`、`/occupy` 返回 `false`）；
- `packages/server/src/http/auth-policy.ts`、`auth-route-groups.ts`、`auth-route-policy.test.ts`：路由鉴权全量对账；
- `packages/server/src/http/docs-catalog.ts` & `docs-catalog-wiring.test.ts`：全量路由文档登记。

### 3.7 `AutoReviewCandidateService` 融合（多仓自动提审）

在 `packages/server/src/application/auto-review-candidate-service.ts` 的 `ReviewCandidatePorts` 中新增只读端口 `listUserRemoteProjects(personId)` 与 `getProjectVcsRepositories(projectInstanceId)`：

- 仅扫描当前登录用户自己名下 `state === 'ready'` 的轻量远程项目实例（严格遵循个人隐私边界，绝不扫描他人项目）；
- 候选标记 `source: 'account_remote_project'`，`repoKey = normalizeRepoKey(remoteUrl, 'gitlab')`，`targetKey = 'psb-proj:' + instanceId`（子仓追加 `::${repoId}`）；
- 天然汇入 PSB 单仓单次提审租约（`auto_review_multi_repo_lease`）与跨端同仓去重。

---

## 4. PSB Remote Client 增强与向后兼容设计

> **硬约束**：`packages/remote-client/src/stream/capture.ts` 与 `packages/remote-client/src/stream/encoders.ts` **严禁触碰**。

在 `packages/remote-client` 中以纯加性、向后兼容方式落地四项轻量远程项目底层能力（全面吸纳原 MCPR `runtime-18` 的实战经验）：

### 4.1 共享 Bare Mirror 缓存与子模块健壮处理（能力位 `gitMirrorCache`）

- **镜像目录**：`<workspaceRoot>/.psb-git-mirrors/<projectSlug>-<sha8(normalizedSource)>.git` 及其子仓镜像 `<...>.submodules/`；
- **相对 `.gitmodules` URL 解析**：完全继承 `runtime-18` 的 `resolveSubmoduleUrl(realParentRepoUrl, subUrl)`，在计算子仓镜像与执行 `git submodule` 前先把 `./`、`../` 解析为真实 GitLab URL；
- **克隆与更新加速**：`provision/native.ts` 新增 `sync-git-mirror` 受控步骤（单机文件锁互斥，首次 `git clone --mirror`，后续 `git remote update --prune`），随后主仓与子仓以 `--reference-if-able <mirrorDir> --dissociate` 秒级检出；子模块拉取失败记录有界 `submoduleWarnings` 不阻断主仓使用；
- **向后兼容**：`@psb/shared` 新增可选能力位 `gitMirrorCache?: boolean`；旧版 `remote-client` 未上报时，服务端自动降级为纯 `git clone -- <source> <target>`，零破坏平滑滚动升级。

### 4.2 Git 传输边界动态 SSH 密钥注入（借鉴 `gitRemote.ts`）

- 引入 `isRemoteGitCommand(args)` 精确判定网络 Git 子命令（`fetch`/`pull`/`push`/`clone`/`ls-remote`/`remote update|prune`/`submodule update`）；
- 所有轻量项目 Git 执行在传输边界统一按需写入**每次调用唯一临时密钥文件**（`<id>.<random8>.key`，`0600`，`GIT_SSH_COMMAND='ssh -i "..." -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new'`），`finally` 立即销毁，彻底根除并发刷新竞态删 key 与子模块 `Permission denied (publickey)` 故障。

### 4.3 按账户名隔离目录清理与系统目录保护

- `provision/paths.ts` & `cleanup.ts` 放行精确匹配 `<projectsRoot>/<accountSlug>/<instanceDir>` 的隔离路径（严格校验 `accountSlug`、`instanceDir` 无 `..`、无绝对路径逃逸、各级父目录经 `lstat` 确认非 symlink）；
- `workspace.cleanup` 强制验证 `<targetPath>/.psb/workspace.json` 的 `workspaceId === payload.workspaceId`（即 `'proj:' + instanceId`）且 `kind === 'remote-project'`，不符立即返回 `WORKSPACE_DIR_NOT_OURS` 一字节不删；
- 将 `.psb-git-mirrors`、`.psb-projects` 根、`.psb-agent-homes` 全部加入 `system-dirs.ts` 保护名单，严禁误删。

### 4.4 模板构建执行器与个人持久 Agent Home（能力位 `projectBuild`）

- **构建执行器（`project.build` 操作，能力位 `projectBuild?: boolean`）**：吸纳原 MCPR `projectBuildExecutor.ts` 的内容寻址构建缓存（`<workspaceRoot>/.psb-build-cache/<workspaceScope>/<cacheKey>`，7 天 TTL、每实例最多 20 条、同输入并发收敛）、构建日志流与 SHA-256 产物文件索引，并通过服务端安全流式回传给 Cindy 本地服 Supervisor；
- **按账户隔离持久 Agent 家目录 + 环境变量清洗**：
  - 轻量项目启动 `agent-tunnel`（`cc-mgr`/`codex-appserver`/`pi`/`exec`/`host-egress`）时，将 `HOME` / `CLAUDE_CONFIG_DIR` / `CODEX_HOME` 定向至 `<workspaceRoot>/.psb-agent-homes/<accountSlug>/{claude,codex,pi}`，既避免容器/进程重启丢失会话历史，又严格隔离不同用户；
  - 子进程环境变量坚持原 MCPR 三层叠加原则（受控基线 `HOME`/`PATH` → 清洗后的请求 `env` → 运行时锁定变量最后覆盖），**绝不泄露 PSB 控制面 token 或他人凭证**。

---

## 5. PSB Web 独立视图设计

> 遵循 `packages/web/src/app/remote-routes.ts`「不同节奏与读者的界面必须独立路由」规范。

- **独立路由**：在 `remote-routes.ts`、`nav.ts`、`router.tsx` 新增 `REMOTE_PROJECTS_PATH = '/remote/projects'`（「远程项目」）与 `/remote/projects/:projectId`；原 `/remote/workspaces`（「工作区」）、`/remote/clients`、`/remote/keys`、`/remote/settings` **100% 保持原样独立**；
- **列表页（`/remote/projects`）**：仅展示当前登录用户本人的轻量项目实例、个人配额条（`已用 X / Y`）与 **「新建远程项目」** 按钮（选纯 Git 模板、填实例名/可选分支/可选节点），展示状态、分支、模板与快捷进入/删除按钮；**严禁出现 `占用`、`释放`、`转移`、`分享`、`Unity`、`串流` 控件**；
- **详情页（`/remote/projects/:projectId`）**：三页签（**概览与 Git**含主仓/子仓/分支/`submoduleWarnings`、**构建与服务器**含 `runtimeContract` 构建历史与远端服务器启停日志、**Agent 会话**）+ 顶部「删除项目」按钮（命中 `409 PROJECT_HAS_UNCOMMITTED_CHANGES` 弹出脏改动明细强确认对话框）。

---

## 6. Cindy Desktop 客户端双轨纠偏设计

### 6.1 三类远端目标标识冻结（`apps/desktop/src/shared/`）

| 前缀格式 | 常量与辅助函数 | 归属概念 | 占有锁 / 分享行为 | 底层 Agent 隧道 |
| --- | --- | --- | --- | --- |
| `psb:<psbSessionId>` | 既有 `parsePsbRemoteHostId` | PSB Agent 会话连接本身 | 不直接判 | `openPsbTunnel('psb:<sessionId>')` |
| `psb-project:<instanceId>` | **新增** `PSB_PROJECT_HOST_PREFIX` / `buildPsbProjectHostId` / `parsePsbProjectHostId` | **轻量「远程项目」** | **永不占用、禁止分享**（按本人直建会话） | 建会话后落为 `psb:<psbSessionId>` |
| `psb-workspace:<workspaceId>` | 既有 `PSB_WORKSPACE_HOST_PREFIX` / `buildPsbWorkspaceHostId` / `parsePsbWorkspaceHostId` | **重型「远程工作区」** | 保持 `ensureWorkspaceLocked(..., { allowAutoOccupy: false })` | 建会话后落为 `psb:<psbSessionId>` |

### 6.2 Host 服务、`psbRemoteProjectBridge.ts` 与本地服联动纠偏

1. **`apps/desktop/src/main/remote-workspace/`**：新增轻量远程项目全套 HTTP 客户端与 Service 方法（`listProjectTemplates`、`listProjects`、`createProject`、`deleteProject`、VCS 读写、`getProjectRuntimeContract`、`startProjectBuild`/`getProjectBuild`/`cancelProjectBuild`/`listProjectBuildEvents`/`downloadProjectBuildArtifact`、远端 `server` 控制、`createProjectAgentSession`），并在 `ipc.ts`、`preload.ts`、`vite-env.d.ts` 暴露受控 IPC；
2. **`apps/desktop/src/main/cindy-brain/psbRemoteProjectBridge.ts`**：
   - 全面切向 `/api/cindy/remote/projects/*`：支持 `projects.templates`、`projects.list`、`projects.create`、`projects.delete`（透传 `PROJECT_HAS_UNCOMMITTED_CHANGES` 走 `confirm` 槽位）、全量 `git.*`、`builds.*`（与 Cindy Main 既有本地服 Supervisor 对接，继续支持跨平台交叉编译 + 本地 Windows 启服）、`server.*`、`worker.target`（返回 `psb-project:<instanceId>`）；
   - **彻底移除** `workspaces.occupy`、`ensureWorkspaceLocked` 与 `buildPsbWorkspaceHostId` 调用。
3. **`mekaWorkerTarget.ts` & `orcaWorkerCreationService.ts`**：
   - `resolveUniqueBoundMekaServerTarget` 在 `'psb'` 轨**优先查询 `service.listProjects()`**，匹配本人 `state === 'ready'` 且在线的轻量服务器项目，产出 `psb-project:<instanceId>`（彻底不再依赖重型工作区占用态）；
   - 遇到 `psb-project:<instanceId>` 直接调用 `createProjectAgentSession` 生成 `psb:<psbSessionId>`（零占有锁）；遇到 `psb-workspace:<workspaceId>` 仍保持 `ensureWorkspaceLocked(..., { allowAutoOccupy: false })` 保护共享工作区。

### 6.3 创建页并列入口与 `CreateWorkerPopover` 纠偏

- **`DeviceSwitcherPill` / `FolderPickerPopover` / `NewMakerDraftRoute`**：
  - 与「本机」/配对设备清晰并列提供 **「远程项目」** 与 **「远程工作区」** 两个独立渠道；
  - 「远程项目」受 `remoteProjectBackend` 单点控制：`'psb'` 轨展示全新 `PsbRemoteProjectPicker.tsx`（本人轻量项目列表 + 按模板自助新建 + 删除含脏改动确认，**严禁出现 `MCPR` 字样**），`'mcpr'` 轨无缝回退 `MekaRemoteSessionPicker.tsx`；
  - 「远程工作区」始终独立对应重型 PSB 工作区（占有/释放/Unity/串流），不受双轨开关影响；
- **`CreateWorkerPopover.tsx`**：`'psb'` 轨优先列出本人轻量远程项目（`psb-project:<instanceId>`，免占有锁），并独立分组列出重型工作区（`psb-workspace:<workspaceId>`）。

---

## 7. `mcpr-project-manager` 插件纠偏设计（`runtime-16/mcpr-project-manager/`）

1. **存量兼容铁线**：保持 `ghost.json` 中 `"id": "mcpr-project-manager"` 绝对不变；`remoteProjectBackend === 'mcpr'` 时全链路零退化；
2. **PSB 轨体验纠偏**：
   - **彻底移除重型工作区占有锁 UI**：删除「占用工作区」「释放工作区」「被他人占用」提示条与按钮；
   - **补齐自助项目管理与完整功能闭环**：顶部/空态新增 **「新建项目」**（选模板、实例名/分支、配额展示），列表支持 **「切换项目」** 与 **「删除项目」**（命中 `PROJECT_HAS_UNCOMMITTED_CHANGES` 弹出脏文件/未推送提交明细二次确认）；完整支持 Git 主仓/子仓浏览与读写、模板远程构建+本地服启动（`runtimeContract`）及远端服务器状态/日志/启停；
   - **Agent 工具**：暴露 `project_templates`、`project_list`、`project_create`、`project_delete`（带 `confirm` 槽位保护）、`git_*`、`server_*`；
   - **零 MCPR 文案泄露**：清查 `ghost.json`、`locales/`、`panel.html`、`panel.js`、`main.js`、`skills/`，确保 PSB 轨所有面向用户文案零 `/mcpr/i` 泄露且无品牌禁词。
