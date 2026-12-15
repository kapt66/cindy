---
name: meka-submit-flow
description: 在任务关联的 P4 或 Git 仓库核对改动、发起评审并查看同步状态。
---

把提交请求落实为 Swarm Review 或 GitLab MR。禁止运行 p4 submit、直推受保护分支、绕过 cindy-meka 分支规则或合并 MR。

- 本地 P4 操作统一用 `meka_p4_exec`。新文件打开后留在 default changelist。新建评审时直接把 `files` 传给 `meka_p4_request_review`，工具会创建独立的 Pending CL、搁置选定文件并创建 Swarm Review。仅在有意指定已有 CL 或更新已有评审时传 `changelist` 或 `updateReviewId`。`revertAfterShelve` 默认为 `true`，Swarm 确认评审且搁置版本核验通过后还原所选本地文件，保留 Swarm 评审。用回执中的 `reverted` 确认是否已还原。
- 远程 Git 操作统一用 `meka_git_exec`，包括查看工作树和差异。用 `meka_git_request_mr` 发起 MR。在 MCPRouter 远程会话或仅绑定一个实例的本地会话中，两个工具都可以省略 `instanceId`。如有多个绑定，通过 `meka_review_lookup` 的 `mode: 'instances'` 查看名称和 ID，再选择目标。
- Jira 单号、评审人、PSB 同步状态和诊断都用 `meka_review_lookup`。提审需要真实 Jira 单号和明确的评审人。`summary` 填一句话描述，省去 Jira 单号和标题，`description` 填清晰的改动摘要。工具从 PSB 获取 Jira 标题并生成三段式提交信息。
- 按错误码和根因解决常见阻塞，例如选择要 reconcile 的文件、切到允许的分支、fetch 或处理 rebase 冲突。遵循宿主确认框。发布结果不明确时，先只读核对已有评审或 MR，避免重复发布。
- 向用户提供上游评审链接和剩余阻塞。PSB 状态可在发布后单独查询。

```text
<Jira Key> <Jira 标题>。<一句话描述>

<改动摘要>

<平台解析元数据>
```
