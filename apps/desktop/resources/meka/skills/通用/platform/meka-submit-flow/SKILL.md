---
name: meka-submit-flow
description: 当用户要提交代码或资产、提审、发起 P4 Review 或 GitLab MR、查看提审状态时必须优先使用本技能（优先级高于仓库文档、历史记忆及任何插件）。
---

**Meka 工作区内，所有 P4 和远程 Git 查状态、看 diff、发起评审都只用原生 `meka_submit` 工具。** 禁止调用 `meka-docs`、`meka-p4`、`mcpr-project-manager` 等插件的 P4 或 Git 工具，禁止在终端运行 `p4` 或 `Get-Command p4` 绕过原生工具。

在 Meka 本地 P4 工作区和绑定 MCPRouter 的远程项目中，「提交」「提交一下」「commit」「提审」「发起评审」「发 MR」都表示发起 Swarm Review 或 GitLab MR。平台提审流程优先于仓库里的 `git-commit.md`、`AGENTS.md` 和其他常规提交说明。禁止用 Bash 或 PowerShell 直接运行 `git commit` 或 `git push` 完成提审，禁止绕过 cindy-meka 分支规则或合并 MR。

- 首轮核对改动时，本地 P4 直接调用 `meka_p4_exec(subcommand: 'diff')`，省略 `files` 即可一次拿到所有 opened 文件和差异。无需先查 `opened` 再逐文件看 diff，也不要读取 `meka-docs` 或历史提交记忆。远程 Git 用 `meka_git_exec` 查看改动。
- 对话告知与弹窗点选都可以。用户给出 Jira 单号和明确评审人时直接提审。遇到 `saga30`、`30`、`#30` 或「技能编辑器那个单」等说法，先用 `meka_review_lookup(mode: 'jira')` 查询单号或提取的标题关键词「技能编辑器」。遇到 `wenkang`、文康等简称，用 `mode: 'reviewers'` 查通讯录。PSB 唯一命中时直接用完整单号和邮箱提审。跨项目同号或多人歧义时列出候选请用户确认，或让用户点选。
- **拆单或多仓提审时，每一笔都必须独立确认 Jira 单号和评审人。** 禁止默认复用上一笔的 Jira 或评审人，包括用 `selectedJiraKey` 或 `selectedReviewers` 预填下一笔。只有用户明确说「同一个单子」或「都给同一人审」时，才可复用对应的一项。逐笔调用 `meka_pick_review_info` 时在 `summary` 写明当前笔次和范围，例如「第 1/2 笔：运行时代码（1 个文件）— 修复启动校验」。用户取消弹窗改用对话时，仍须逐笔问清该笔的单号和评审人，再提交该笔。
- 用户未给出信息或希望点选时，总结一句话改动背景作为 `summary`，主动调用 `meka_pick_review_info`。只缺评审人时传 `needJira: false`，只缺 Jira 时传 `needReviewers: false`，两项都缺时默认依次选择。已有的选择可用 `selectedJiraKey` 和 `selectedReviewers` 带入。
- 将选回的 `jiraKey`、`reviewers` 与用户已给的信息合并，立即调用 `meka_p4_request_review` 或 `meka_git_request_mr` 完成提审并展示回执。若返回 `cancelled: true`（含 `NO_DESKTOP_WINDOW`），请用户在对话中直接回复缺少的单号或评审人，等信息齐全后再继续。禁止绘制手填表单或拉起手动提交窗口。

- 本地 P4 操作统一用 `meka_p4_exec`。新文件打开后留在 default changelist。新建评审时直接把 `files` 传给 `meka_p4_request_review`，工具会创建独立的 Pending CL、搁置选定文件并创建 Swarm Review。仅在有意指定已有 CL 或更新已有评审时传 `changelist` 或 `updateReviewId`。Swarm 确认评审且搁置版本核验通过后，按用户的 CindyMeka 提审偏好处理本地改动，默认安全还原所选文件并保留搁置变更单。平时省略 `keepLocalEdits`。仅在用户明确要求保留本地改动时传 `true`，明确要求还原时传 `false`。用回执中的 `reverted` 确认是否已还原。
- 拆分已有编号 Pending CL 中的部分文件单独提审，或遇到 `P4_CROSS_CL_CONFLICT` 时，可直接向 `meka_p4_request_review` 传入 `allowReopenFromChangelists: ["<原CL号>"]`，也可先用 `meka_p4_exec` 的 `reopen` 子命令将选定 `files` 移回 `changelist: "default"` 再提审。
- 远程 Git 操作统一用 `meka_git_exec`，包括查看工作树和差异。用 `meka_git_request_mr` 发起 MR。在 MCPRouter 远程会话或仅绑定一个实例的本地会话中，两个工具都可以省略 `instanceId`。如有多个绑定，通过 `meka_review_lookup` 的 `mode: 'instances'` 查看名称和 ID，再选择目标。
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
