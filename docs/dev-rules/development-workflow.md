# 开发工作流与文档治理

> **读取时机**：新建 worktree（含对照检出）、worktree 会话开发、准备提交/直推或修改规则文档之前
> **适用路径**：`AGENTS.md`、`{apps,packages}/**/AGENTS.md`、`REVIEW.md`、`docs/dev-rules/**`、`scripts/rule-index.mjs`

- 手动新建 worktree（含验收用的 baseline/candidate）只放 `<主检出>/.cindy-worktrees/<任务短名>`，禁止使用平行目录、`~/Library`、系统临时目录或嵌套在其他 linked worktree 内。复用已有任务 worktree，用完用 `git worktree remove` 清理，保留活跃会话目录和带 `.worktree-keep` 的目录。启用自动清理后，Cindy 可回收闲置达阈值、干净且无保护的 worktree，前提是已合入或无未推送提交。需长期保留的放 `.worktree-keep`。
- 新工作从最新 `origin/main` 切出；PR 默认 squash 合并（判断已合入看 PR 状态而非 `git branch --merged`）。
- 规则触发写在规则文档开头引用块（`读取时机`/`适用路径`），跑 `pnpm rules:index` 生成索引，不往根 `AGENTS.md` 堆条目；能机判的规则直接写代码/CI 门禁而非散文。

## 2. 提交前测试门禁

- 一轮交付在最终待交付状态跑 `pnpm test:unit:related` 和涉及包的 `pnpm --filter <包名> run --if-present typecheck`，全部通过后才能提交。纯文档改动跑 `pnpm check:dev-docs` 等适用检查。用户显式要求验证时按所需范围执行；迭代取证只跑能决定实现的最小检查。
- Meka related 基准优先 `origin/meka/main`，其次 `meka/main`。测试调度、依赖清单、包级配置等触发完整单测时按完整测试安排，资源、并发与执行时机由用户或宿主决定。
- 提交按可独立审查的功能组织，均带 DCO 签名。真实 PR 范围及 DCO App 是 PR 的签名判据。

## 4. 上游同步

- 同步以 `origin/main` 为输入、`meka/main` 为产品基线。运行 `pnpm audit:merge`，逐条核对 DROPPED／REVIEW；同步插件分发配置及 `MEKA_UPSTREAM_CINDY_SYNC_BASELINE` 的基准版本。详见[插件分发与版本兼容](plugin-distribution-and-version-compat.md)。
- 完成同步须实跑[白名单清单](meka-whitelist-verification.md)，各项通过或由维护者书面接受未验证项。同步报告登记基线 SHA、审计的逐条裁决、验证结果与豁免理由。

## 7. Meka 私有产品线的交付约定

- `meka/main` 直推，`client-ci` 的 push 触发是该分支唯一自动化门禁。推送前执行 §2，推送后确认 CI；发布流水线无重复验证。普通上游贡献沿用 PR-first。提交、推送与发布需有单独授权。
- 改实现、测试、配置、资源或产品行为时，同步更新对应事实文档，记录兼容边界及验证现状；私有产品线变更同时更新[迁移总账](../migrations/xdmaker-meka-to-cindy.md)。交付中修复本次引入的问题，发现存量问题时报告影响并维持任务范围。
- 私有工程规则按[规则索引](rule-index.md)定位。产品入口包括 [Meka 助理会话](../product-rules/meka-assistant-session.md)、[Meka 技能](../product-rules/meka-skills.md)、[外部能力分层](../product-rules/meka-capability-layers.md)、[项目元数据](../product-rules/meka-project-metadata-governance.md)、[MCPRouter 远程项目](../product-rules/mcpr-remote-project-sessions.md)与 [PSB 远程工作区](../product-rules/psb-remote-workspace-sessions.md)。
