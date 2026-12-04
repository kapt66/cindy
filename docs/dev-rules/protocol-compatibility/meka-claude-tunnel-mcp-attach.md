# Claude 隧道 MCP 挂载与重连

> 通用规则见[跨端协议兼容](../protocol-compatibility.md)。

Desktop 的 cc-manager 客户端先连接本任务的反向 MCP 代理，再从实际连接成功的服务器生成
`tunneledMcpServers`。普通 SSH 启动参数不携带该列表。代理与现有 PSB／MCPRouter Claude 隧道共用连接。

cc-manager protocol v5 的 `session/attach` 增加可选 `tunneledMcpServers`。缺省保留当前配置，
显式空数组表示此连接无反向代理。支持该字段的 daemon 在同一 SDK Query 上更新 shim，保留启动时的
其他 MCP 配置和任务历史。若有运行中或已入队的输入，仍先接回事件流。等这些输入的 SDK 轮次均结束后，
在下一条输入交给 SDK 前更新一次。
同名集合无需更新。回复可选字段 `mekaTunneledMcpStatus` 表达已同步、延后或不可用。

旧 daemon 忽略附加字段并省略状态。遇到 PSB 已经接入的上一版 bundle 0.0.12，Desktop 可按该精确
版本完成同一连接的握手，保留该 Query 的旧工具。支持重连挂载的 bundle 从 0.0.13 开始交付。
该兼容行为局限于 PSB 的 Claude 字节流。协调只作用于目标 Query，失败时沿用现有会话和发送入口。

回归使用 Desktop 客户端与本机 daemon 的真实 RPC，覆盖 PSB／MCPRouter 冷启动、SSH、不匹配的空闲
和运行中重连，以及旧 daemon 降级。运行中用例还覆盖上一轮结束后，下一轮已在运行而第三条输入到达的竞态。
测试入口为 `mekaCcManagerMcp.test.ts`。
