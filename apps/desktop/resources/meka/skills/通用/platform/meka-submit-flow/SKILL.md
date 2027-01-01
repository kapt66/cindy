---
name: meka-submit-flow
description: 当用户要提交代码或资产、提审、发起 P4 Review 或 GitLab MR、查看提审状态时必须优先使用本技能（优先级高于仓库文档、历史记忆及任何插件）。
---

**Meka 工作区内，所有 P4 和远程 Git 查状态、看 diff、发起评审都只用原生 `meka_submit` 工具。** 禁止调用 `meka-docs`、`meka-p4`、`mcpr-project-manager` 等插件的 P4 或 Git 工具，禁止在终端运行 `p4` 或 `Get-Command p4` 绕过原生工具。

在 Meka 本地 P4 工作区、PSB 远程工作区和绑定 MCPRouter 的远程项目中，「提交」「提交一下」「commit」「提审」「发起评审」「发 MR」都表示发起 Swarm Review 或 GitLab MR。平台提审流程优先于仓库里的 `git-commit.md`、`AGENTS.md` 和其他常规提交说明。禁止用 Bash、PowerShell 或 `meka_git_exec` 提前运行 `git commit` 或 `git push` 来完成提审（`meka_git_request_mr` 会基于工作区未提交改动创建提交并发起 MR），禁止绕过 cindy-meka 分支规则或合并 MR。

- 首轮核对改动时，本地 P4 直接调用 `meka_p4_exec(subcommand: 'diff')`，省略 `files` 即可一次拿到所有 opened 文件和差异。无需先查 `opened` 再逐文件看 diff，也不要读取 `meka-docs` 或历史提交记忆。远程 Git 用 `meka_git_exec` 查看改动。
- 对话告知的信息可以预填到确认窗。遇到 `saga30`、`30`、`#30` 或「技能编辑器那个单」等说法，先用 `meka_review_lookup(mode: 'jira')` 查询单号或标题关键词。遇到 `wenkang`、文康等简称，用 `mode: 'reviewers'` 查通讯录。PSB 唯一命中时预填完整单号和邮箱。跨项目同号或多人歧义时让用户在确认窗选择。
- **拆单或多仓提审时，每一笔都必须独立确认 Jira 单号和评审人。** 禁止默认复用上一笔的 Jira 或评审人，包括用 `selectedJiraKey` 或 `selectedReviewers` 预填下一笔。只有用户明确说「同一个单子」或「都给同一人审」时，才可复用对应的一项。逐笔调用 `meka_pick_review_info` 时在 `summary` 写明当前笔次和范围，例如「第 1/2 笔：运行时代码（1 个文件）— 修复启动校验」。
- 每笔发布前都调用 `meka_pick_review_info`，即使 Jira 和评审人已经给全。传入 `vcsKind`、一句话 `summary` 和与发布一致的范围字段。P4 传适用的 `workspacePath`、`files`、`changelist`、`updateReviewId` 与 `allowReopenFromChangelists`。Git 传适用的 `instanceId`、`submodulePath`、`targetBranch` 与 `paths`。用 `selectedJiraKey` 和 `selectedReviewers` 预填已知信息。等待用户同窗确认，最长五分钟。
- 确认后将返回的 `jiraKey`、`reviewers` 和一次性 `confirmationToken` 原样传给 `meka_p4_request_review` 或 `meka_git_request_mr`，范围保持与确认请求一致。用户取消时停止该笔发布。仅当返回 `NO_DESKTOP_WINDOW` 且附带 `fallbackConfirmationToken` 时，在对话中请用户明确确认本笔范围、Jira、评审人和适用的 P4 还原选择。收到明确确认后把降级凭证传入 `confirmationToken`，并传 `chatConfirmed: true`。禁止绘制手填表单或拉起手动提交窗口。

- 本地 P4 操作统一用 `meka_p4_exec`。新文件打开后留在 default changelist。传 `files` 新建独立的 Pending CL、搁置选定文件并创建 Swarm Review。仅在有意指定已有 CL 或更新已有评审时传 `changelist` 或 `updateReviewId`。确认窗按 CindyMeka 提审偏好预填还原选择。用户明确要求保留本地改动时，可在 `meka_pick_review_info` 传 `keepLocalEdits: true`，明确要求还原时传 `false`。发布沿用用户最后确认的选项，通常省略 `keepLocalEdits`。用回执中的 `reverted` 确认是否已还原。
- 拆分已有编号 Pending CL 中的部分文件单独提审，或遇到 `P4_CROSS_CL_CONFLICT` 时，可直接向 `meka_p4_request_review` 传入 `allowReopenFromChangelists: ["<原CL号>"]`，也可先用 `meka_p4_exec` 的 `reopen` 子命令将选定 `files` 移回 `changelist: "default"` 再提审。
- 远程 Git 操作统一用 `meka_git_exec`，包括查看工作树和差异。用 `meka_git_request_mr` 发起 MR（基于工作区未提交改动，不要先执行 `git commit`）。在 MCPRouter 远程会话或仅绑定一个仓库的 PSB 远程会话中，两个工具都可以省略 `instanceId`。若工作区包含子目录 Git 仓或子模块（如服务端仓与协议子模块）或多个绑定，先通过 `meka_review_lookup` 的 `mode: 'instances'` 查看名称、`instanceId`、`submodulePath` 与 `p4Workspaces`，再逐仓分别确认并提审（有子模块指针依赖时先提审子模块再提审父仓）。
- Jira 单号、评审人、PSB 同步状态和诊断都用 `meka_review_lookup`。提审需要真实 Jira 单号和明确的评审人。`summary` 填一句话描述，省去 Jira 单号和标题，`description` 填清晰的改动摘要。工具从 PSB 获取 Jira 标题并生成三段式提交信息。
- 按错误码和根因处理阻塞。P4 新文件未打开时，用 `meka_p4_exec` 的 `add` 或先预览 `reconcile`，再提交选定文件。锁定或映射问题先核对持锁人和工作区。Git 分支落后时先检查差异，再 fetch 或处理 rebase 冲突。涉及覆盖改动时遵循确认框。
- 选择器可等待用户操作最多 5 分钟，单笔发布通常耗时 5–20 秒。留足等待时间，避免每秒重复轮询。`meka_p4_request_review` 或 `meka_git_request_mr` 返回成功回执时，发布与适用的 P4 本地还原结果已经确认，禁止再调用 `opened`、`diff` 或 `status` 复查。
- 发布结果不明确时，用 `meka_review_lookup` 和远端评审状态只读核对，避免重复发布。仅当用户明确要核对或复用某个已有评审时，对单笔 `status` 查询传 `showReceipt: true`。排查流程或查询其他人的评审时省略该字段。诊断后仍需用户选文件、确认范围或接手操作时，引导用户使用任务顶部的「手动提交」。
- 桌面端自动显示原生提审回执卡，用 1–2 句简洁文本确认即可，禁止用 `cindy-ui` 代码块重绘结果卡片。IM 或纯文本场景逐仓回复「已发布 · <Jira 单号> <改动概览>」，列出 Swarm Review 或 MR 链接、CL 或分支、评审人、文件数、有值的 Jira 和 PSB 链接，以及回执确认的 P4 本地还原状态。

```text
<Jira Key> <Jira 标题>。<一句话描述>

<改动摘要>

<平台解析元数据>
```
