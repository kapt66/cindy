# Pi Harness 集成红线

> **读取时机**：修改 Pi harness 集成、权限/配置/system prompt 桥接之前
> **适用路径**：`packages/maker-core/src/agents/pi/**`、`packages/maker-pi-manager/**`、`apps/desktop/src/main/maker-host/**/pi*`

- Pi 原生允许的安装、更新、扩展加载与 Agent 自助修复，Cindy 不得拒绝、停用或变为不可逆流程（Pi 原生能力非退化）；不确定、超时或遇新格式退回上游原生行为，不把 Cindy 失败伪装成上游不兼容。
- **零附加确认边界**：对 Pi 包的安装、更新、启用等操作，用户发出的完整确定性命令或精确点击即授权，不再叠加二次确认（仅限同一已验证身份/任务/安装，不继承给共享访客、非绑定用户 IM 参与者或被替换的插件实例；插件更新扩大权限等其他能力仍按各自规则确认）。
- Pi 的长期记忆沿用 Cindy 记忆开关。压缩摘要不再写入长期记忆，旧 `digest` 数据仍可清空，见 [Cindy 记忆](../product-rules/cindy-memory.md) §5–6。
- **任务进度**：普通任务可调用 Cindy 提供的 `update_plan`，同名 Pi 扩展保留原工具和审批。原生计划开始执行后以 `plan-todos` 挂件为准，首个未勾选步骤显示为进行中。两条路径复用现有计划卡片，同一轮更新同一条记录。取消时保留历史勾选状态，恢复会话时等待 Pi 在当前轮次重新报告进度。

- **Meka 会话注入**：长文本只在 prompt 提供授权路径和读取指令，避免 Windows argv 超限。宿主冻结的 Skill 快照通过现有 `--skill` 提供给本机 root 会话，优先于项目 Skill，不向远端或 review 会话透传本机路径。见[注入层](meka-injection-layer.md)及[白名单](meka-whitelist-verification.md) WL-15。
- Pi 模型成员以实际网关目录的 `agents` 加退役记录为准。Registry 的协议元数据 override 不能把仅支持 Claude 或 Codex 的网关模型补进 Pi；Meka 供应与会话过滤各自沿用[供应契约](meka-model-supply.md)和[过滤契约](meka-model-filter.md)。
