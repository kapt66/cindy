# 线 2：CindyMeka 宿主方案（清旧底座 + 共享命令 + 群聊与 PSB 协同 + 远程工作区承接）

> 返回总纲：[00-overview.md](./00-overview.md)  
> 归属仓库：`cindy`（当前 worktree 分支 `cindy/quirky-mirzakhani`，基于 `meka/main`）  
> 核心原则：**宿主只做「插件做不到、且长期稳定」的内核底座**；优先复用 Cindy 既有「群聊 / 伙伴」组件与上下文机制，不重复造轮子；旧 `meka-submit` 彻底清零不留死角。

---

## 1. 线 2 要做的 5 件事（已对齐）

1. **彻底清零旧原生 `meka-submit`**：全部删除，**连同老会话的历史回执卡片一并清除**，不留任何旧痕迹弄脏环境。
2. **宿主内置受控共享 P4 原子命令**：将本机 P4 原子能力（查改动/独占锁 `+l`/二进制、算 SHA-256、建独立 CL、`shelve`、按 hash 安全收尾）做成宿主共享能力，新插件和手动 `meka-p4` 都只做薄调用——**零「插件调插件」、零两份 P4 代码维护**。
3. **Meka 工作区提审入口**按房主宿主持久化会话身份展示和执行。共享访客须获房主明确的 `free` 和当前成员写权限。普通会话及普通 `psb:` 会话不提供发起入口。
4. **右上角伙伴风格协同菜单 + 会话↔群聊模式**（界面完全纯 Cindy + PSB 闭环，**不强绑飞书**）：
   - **邀请用户（人+ 图标）**：从 PSB 通讯录选人 → 经 PSB 实时推送到对方 Cindy 界面弹出确认框加入；也可开启「允许链接加入」生成链接，两条路径底层**统一经过 PSB**，绝不分叉；
   - **设置（滑块图标）**：简化版「伙伴」设置菜单，将 **「AI 会话模式 ↔ 团队群聊模式」切换**、固定 AI 执行角色等收纳其中；
   - **展开侧栏（分屏图标）**：保持现有不变。
5. **远程服务器收敛（Phase 4 专项）**：基于现有 `apps/desktop/src/main/remote-workspace/` 承接原 MCPR 远程服务器管理能力，MCPR 留作备用，**不动 MCPR 仓库**。

---

## 2. 每一件事「怎么用」和「怎么实现」

### 2.1 彻底清零旧原生 `meka-submit`（H1-A）

- **完全清理、零残留**：
  - 主进程：`apps/desktop/src/main/meka-submit/**`、`apps/desktop/src/main/mcp-integrations/mekaSubmitMcpProvider.ts`、`apps/desktop/src/main/cindy-brain/mekaSubmitFlow.ts` 及 `meka-runtime-mcp.ts` 中的 `meka_submit_*` 注册；
  - 共享类型：`apps/desktop/src/shared/mekaHostSubmit.ts`、`mekaSubmitCard.ts`、`mekaSubmitFlow.ts`、`mekaSubmitScope.ts`；
  - 渲染层：`apps/desktop/src/renderer/features/meka-submit/**`、`apps/desktop/src/renderer/components/chat/MekaSubmit*.tsx`，以及 `MessageStream.tsx` 中的旧历史提交回执卡片渲染（**彻底删除，不保留兼容壳**）；
  - 提示词与单测：清理 `apps/desktop/src/main/meka-injection/mekaPrompts.ts` 中旧 `meka.submit-intent` 约束与对应测试/死代码；
  - **保留共用底座**：`apps/desktop/src/main/meka-psb/mekaPsbModelAccess.ts`、`remote-workspace/`、PSB Connection JWT 签发链路不动。

---

### 2.2 宿主内置 P4 命令与 Meka 提审授权

1. **宿主共享命令服务（本机 P4 原子原语）**：
   - 在 Desktop Main 提供受控的共享 P4 原子能力（经 manifest 显式 slot 授权给受信任的 Meka 插件薄调用）：
     - `inspectWorkspace`（`p4 opened`、pending CL、filetype 二进制/`+l` 独占锁、SHA-256 指纹）；
     - `prepareCl`（建独立编号 CL 并原子 `reopen`）；
     - `shelveForReview`（`p4 shelve` 锁快照）；
     - `cleanupAfterSubmit`（按 hash 分文件安全收尾、备份与续接 CL）。
   - 统一由宿主校验工作区边界与当前账号代次（`ownerGeneration`），新插件和 `meka-p4` 都不必重复实现一套 `p4` CLI 包装，也绝不出现插件调插件。
2. **先确认发起会话**。房主主进程从当前档案读取原会话持久化行，在本机和共享入口复用现有 `isMekaAssistantSession`。完整 `mekaProjectId` 与 `mekaRoleId` 成对绑定可识别，兼容旧 `workspaceKind:'meka'` 和 `mekaRole`，沿用对有效 `psb:` 正常会话的排除。顶栏、面板加载新建表单、解析候选和写入均使用同一判据。已授权 Orca 工作目录、个人远程项目和远程工作区可进入候选集合。
3. **房主提供共享入口和表单**。房主明确 `free`，访客是当前成员且拥有写权限时，房主宿主从当前已批准的 `meka-workspace` 实例提供入口和表单，访客得到与房主本机一致的发起结果。访客本机的插件安装状态不参与授权。制表、扫描与送审由房主电脑执行，PSB 请求使用房主当前已连接的账号。Cindy 宿主使用本次 Device Link 调用中核验的 `accountId`、`memberId` 及返回的 `runId` 记录实际点击者。PSB 仍按现有会话和权限校验记录 `owner`、`actor`，`approver` 仍来自现有个人终审流程。写入请求中的自报身份不授予权限。
4. **每次使用都检查当前状态**。在展示、打开表单和执行写入前重读房主模式、成员权限、账号代次、本地原会话及已批准插件实例。切模式、撤权、掉线失去授权、切号、会话切换或插件更新后，过期投影与请求作废。写入前经过异步步骤时重新核验。两端协商此入口的版本化能力，旧端缺能力、状态不可确认或只有原 `discussion-mode-v1` 时隐藏提审并拒绝相应调用。其他插件的 `PluginUiSlot` 和手动 `meka-p4` 继续原有授权检查。
5. **合成双端验证**。用两个合成成员核验 React、回环 WebSocket、两端 Main IPC、获批冻结 0.2.3 与 `GhostNetworkSlot` 的调用。覆盖无本机插件的访客、`free` 有写权限、`exclusive`/`off`、只读、撤权、切号、原会话/插件变化、旧端缺能力和普通 `psb:`。验收查看单次建单请求、合成 PSB 的 201 回执、房主宿主执行及实际点击者的审计关联。现场继续用真实 PSB 回执对账。独立合成链已通过，真人双账号、相关移动端和 dev2 安装授权暂跳，见 [06 执行计划](./06-multi-repo-decoupled-execution-plan.md#本轮验收记录)。

---

### 2.3 右上角伙伴风格交互 + 「AI 会话 ↔ 团队群聊」动态切换（H1-B）

#### 用户怎么用
每个会话（优先全会话，至少覆盖全部 Meka 助理的本地与远程会话）右上角对齐「伙伴」界面，固定展示极简按钮组：
1. **邀请用户（`人+` 图标）**：
   - 点击弹出选人框（数据源走 **PSB 通讯录 `/api/people`**，支持搜索与单选/多选）；
   - **路线一（选人直推）**：选中同事确认后，经 **PSB 实时推送**，对方 Cindy 客户端直接弹出「XXX 邀请你加入协作会话」确认框，点同意即进入同一会话；
   - **路线二（链接加入）**：同一弹窗内可打开「允许链接加入」开关，由 PSB 生成受控加入链接，对方在 Cindy 打开链接即可加入；
   - **统一收口不绑飞书**：两条路线底层全部统一走 **PSB 同一套会话协作邀请/准入模型**，界面交互纯在 Cindy 内闭环，不强绑飞书（后续若需离线飞书提醒，由 PSB 服务端按需补发，Cindy 端无飞书耦合）。
2. **设置（`滑块` 图标）**：
   - 复用简化版「伙伴」设置菜单风格，收纳：
     - **模式切换：「AI 会话模式」↔「团队群聊模式」**（实时同步全员、不重启 AI、不丢上下文）；
     - 群聊模式下的 **固定 AI 执行角色** 展示与开关；
     - 协作成员管理（查看/移除成员、链接加入开关状态）。
3. **展开侧栏（`分屏` 图标）**：保持现有不变。

#### 群聊模式行为定义（对齐现有「伙伴群聊」）
- **AI 会话模式**：纯粹的会话模式，发送即由 Agent 执行（与现有 100% 一致）。
- **团队群聊模式**（= 团队讨论 + 固定 AI 执行角色共存，类似带伙伴的群聊）：
  - 成员直接发消息仅作为团队讨论同步给所有在线人（`role = 'human_chat'`），**不触发 AI、不扣 Token**；
  - 群聊里固定存在一个 **AI 执行角色**，**任何成员 `@该执行角色`**（或点击单条消息「转给 AI 执行」）都可以通知 Agent 干活；
  - 后台自动提审触发 AI 修复时，同样作为执行角色任务入队干活，**不强行切走群聊模式**，在时间线清晰标注来源（如「自动提审修复（第 x 轮）」），团队继续讨论互不打断。

#### 怎么实现（优先复用 Cindy 既有「群聊 / 伙伴」代码，零 DB Migration）
1. **复用现有 `@mention` 与上下文窗口核心**（不另起一套规则）：
   - `@执行角色` 文本解析与选人弹层：直接复用 `@cindy/maker-shared/botGroupMentions` 及 `apps/desktop/src/renderer/features/bots/BotGroupMentionCard.tsx` 的解析与交互规范；
   - `@执行角色` 带入的群聊增量上下文窗口：优先复用 `apps/desktop/src/main/im/shared/groupWindowCore.ts` 引用的 **`@cindy/slack-hook-protocol`（`selectChannelHistory` / `truncateChannelHistory` / 条数与字符预算常量）** 与 **`@cindy/im`（`GROUP_HISTORY_NOTE`）**，仅在无法直接复用处做极小适配（按「上次 AI 回复后的 `human_chat` 增量段」喂给复用函数）。
2. **零 DB Migration 存储与隔离**：
   - 会话模式（`discussionMode: 'agent' | 'group'`）存会话可扩展配置字段，缺省 `'agent'`；
   - 群聊消息存 `messages` 表独立 **`role = 'human_chat'`**（已核实 SQLite 无 `CHECK(role)` 约束）；严格测试确保 `agentHandoffHistory`、`autoReviewProjection`、`contextRebuildQueries`、rewind/FTS 全部忽略 `human_chat`；
   - 实时同步直接复用既有 `local-db:messages:changed` 广播与 `sharedTaskDispatch.ts`。
3. **PSB 统一邀请与实时弹窗（H2-A）**：
   - Cindy 客户端维持轻量 PSB 协作事件订阅/长连（复用现有 PSB WS/轮询基础设施），收到 PSB 下发的邀请事件后，在主壳窗口弹出原生「加入协作会话确认框」；
   - 点击「同意」或通过「邀请链接」加入时，统一向 PSB 校验邀请票据并换取既有 `SharedTask` 准入凭证，保证选人直推与链接加入走**完全同一条后端状态机**；
   - `packages/device-link` & `sharedTaskDispatch.ts` 新增向后兼容能力位 `discussion-mode-v1`，放行 `maker:discussion:post` / `maker:discussion:set-mode`。

---

### 2.4 远程服务器向 PSB 远程工作区收敛（Phase 4 专项）

- 基于 `apps/desktop/src/main/remote-workspace/` 补齐原 MCPR 的远程服务器管理能力（GitLab 根仓/子仓查看、PSB 托管启停服与日志），原 MCPR 保留作降级备用，不动 MCPR 仓库；
- Mobile 端（`apps/mobile/`）在 Phase 4 对齐 `discussion-mode-v1` 能力位与群聊视图。

---

## 3. 线 2 分阶段子代理拆分一览

| 阶段 | 子代理任务包 | 核心产出与验证 |
| --- | --- | --- |
| **H1（Phase 1）** | **H1-A（清零旧 `meka-submit`、宿主共享 P4 命令、Meka 提审资格）** | 内置受控共享 P4 命令。仅合格 Meka 原会话提供提审，合成双端验证访客展示、授权、执行和失效。普通会话拒绝发起，手动 `meka-p4` 继续原行为。通过 `typecheck`、`check:host-channels` 与 `check:engineering-guards` |
| **H1（Phase 1）** | **H1-B（右上角伙伴风格菜单 + 会话↔群聊模式 MVP）** | 右上角 `[邀请 / 设置 / 侧栏]` 交互骨架 + 设置内模式切换；`human_chat` 零迁移读写与隔离单测；复用 `botGroupMentions` 与 `selectChannelHistory` 实现 `@AI执行角色` 增量上下文；`db:validate` + 单测全绿 |
| **H2（Phase 2）** | **H2-A（PSB 统一选人直推弹窗 + 链接加入 + `discussion-mode-v1` 跨端协议）** | 对接 PSB 通讯录选人、Cindy 端实时邀请确认弹窗、链接加入开关（同源走 PSB、零飞书耦合）；`device-link` 能力协商与旧端降级测试 |
| **H4（Phase 4）** | **H4-A（PSB 远程工作区承接远程服务器 + Mobile 对齐）** | 补齐 PSB 远程工作区服务器管理（MCPR 备用）；Mobile 群聊与状态对齐 |
