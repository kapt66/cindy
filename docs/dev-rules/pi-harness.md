# PI harness 集成规则与上线清单

> 修改 `packages/maker-core/src/agents/pi/**`、`apps/desktop/src/main/maker-host/pi-host.ts`、
> `apps/desktop/src/main/mcp-integrations/piEnvironment.ts`,或任何 PI 会话行为、权限、
> 配置、system prompt 之前必读本文件。PI(github.com/earendil-works/pi)被定位为 Cindy
> 未来的基座 harness,集成原则与其余 harness 有别 —— 详见「设计原则」。
>
> **读取时机**：修改 PI harness 集成、PI 会话权限／配置／system prompt／桥接，或做 PI 相关的上线判断之前
> **适用路径**：`packages/maker-core/src/agents/pi/**`、`packages/maker-core/src/types/pi-*`、
> `packages/maker-pi-manager/**`、`apps/desktop/src/main/maker-host/**/pi*`、
> `apps/desktop/src/main/mcp-integrations/**/pi*`、
> `apps/desktop/src/main/maker-ipc/**/pi{-kernel,IdleReleaseWatcher,PackageMutationIpc,UsageReceipts}*`、
> `apps/desktop/src/main/agent-binaries/**/pi-*`、`apps/host/src/agent/pi-*`、
> `apps/desktop/src/shared/pi{Packages,Kernel,RuntimeInitialization}.ts`、
> `apps/desktop/src/renderer/components/settings/**/Pi*`、
> `packages/lizi-mcps/src/xdt-helper/pi_runtime.ts`、`tools/pi/**`
> **要点**：**Pi 原生能力非退化是红线**（§3.1）：Pi 原生允许的安装、更新、扩展加载与 Agent 自助修复，
> Cindy 不得以静态分析、TUI／RPC 兼容提示、内容指纹、宿主审批或新增的“安全增强”为由拒绝、停用或变成
> 不可逆流程；显式用户命令即授权。Cindy 只能增加可跳过的提示和更顺畅的 GUI，不能让 Cindy Pi 比同版本
> 原生 Pi 更难用。

## 1. 架构总览

Cindy 以 `pi --mode rpc` spawn pi 二进制(JSONL/stdio),`translator.ts` 把 pi 事件映射进
统一 `AgentEvent`。关键装配点:

- **provider/model**:`index.ts writeModelsJson` 把 host 注入的模型清单挂在单一自建
  provider `cindy` 下,写进 `<agentHome>/models.json`。`baseUrl = runtimeConfig.endpoint`
  —— Desktop 与 Host 的本地代理路由使用 anthropic-compat proxy(loopback)。实际启动和
  live-refresh 等待在途创建；未就绪时明确失败，不把真上游写入启动快照、静默丢失选定来源。
  失败后的下一次显式启动可重新创建，关闭期间的旧创建结果会回收，不增加后台重试。
  原生 API/keyless BYOM 仍使用自身端点，远程端点与目录预览不依赖本机代理。
  同步 endpoint getter 为辅助读取保留上游回退，不能代替启动就绪检查。
  凭证走 `$CINDY_PI_API_KEY` env 插值,不落盘。共享生命周期及启动边界回归见
  `anthropicCompatProxyInboundPort.test.ts`、`piByomNoCindyAuth.test.ts` 与
  `hostPiNativeProvidersParity.test.ts`。
- **system prompt**:`--append-system-prompt` 追加 host 产品段 + 用户段,**保留 pi 默认
  prompt**(不用 `--system-prompt` 整体替换 —— 那会丢掉 pi 自己调好的工具用法/工程约定)。
  追加段的文本写在会话 `configHome/append-system-prompt.md`,命令行只传该文件路径(pi 接受
  `<text|path>`):伙伴提示词轻易两三万字符,内联会顶穿 Windows 的 spawn 命令行预算。
- **权限执行**:pi 原生无工具审批(security.md 明确:非沙箱、不限制工具)。Cindy 用注入的
  `cindy-bridge.ts` 扩展在 pi 进程内 `pi.on('tool_call')` 拦截,经 `extension_ui_request`
  子协议冒泡到 `index.ts handleExtensionUiRequest`,映射成 `InteractionRequest` 交 Cindy
  审批 UI。档位写 `<agentHome>/runtime/perm-<sessionId>.json`,bridge 每次 tool_call 现读
  (热切换)。
- **Full access(`bypassPermissions`)契约(务必如实理解,勿夸大)**:该档与原生 Pi 对齐,
  **不得**用凭证路径 / `/proc/*/environ` 文本硬拦拒绝原生允许的读、搜、bash。Ask/Auto
  仍把这类调用升级为审批;Full access 选择即接受父进程环境里的代理 token / 网关 key /
  BYOM key / 外部 MCP header **可能被读取**。允许保留的机械隔离仅限 Cindy 自身运行所必需:
  模型写 agent home(`models.json` / 权限档 / subagent 快照)必须强制用户确认,即使
  Full Access 也不得静默放行或静默拒绝。Extra Dirs 的结构化写跟随会话权限:本地
  Full Access 放行,Auto 交审阅,Ask 确认,禁止再在 bridge 里悄悄硬断。
  bash 写入 Extra Dirs 仍非 OS 强制。真正的强隔离需要 OS 级手段(macOS `sandbox-exec`、
  Linux 只读 bind mount / seccomp),**本阶段未接入**。需要硬边界时用 ask/auto 档,或等 OS
  沙箱落地。改动权限相关代码时不要再堆「看起来能拦」的正则并当成安全边界。
  与 Claude Code／Codex 一致，Pi 会话的 Full Access 也会让插件 `ghost_call` 的
  `attachments`／`dir`／`save_dir`，以及 Forge 在工作目录外的 scaffold／pack／install
  在 Host 侧免去额外确认；实现必须现读活跃 Session
  的稳定状态并同时匹配其 runtime instance identity；权限切换或关闭在途、远程／缺会话／
  实例不匹配／查询失败均 fail closed。工作区草稿、工作目录写入和媒体路径揭示等操作审批
  同样沿用会话权限；MCP 逐次审批标记不得覆盖 Full Access。Host 已按当前档位放行后，
  不得再因「不在会话工作目录内」悄悄硬断，把 Agent 晾在空转里。  cindy-docs 与电脑截图 /
  录制路径同样走这条会话权限，不得在工具层再静默 PATH_NOT_ALLOWED。  授权卡片与后续
  I/O 绑定已解析的规范路径，工作目录里的 symlink 不能把越界目标藏成相对路径。电脑
  驱动契约只丢掉 Cindy 后加的兼容字段（目前是 `delivery_mode`），其它未知参数仍拒。Setup、OAuth、Secret 的信息
  输入与安装／更新策略保持原边界。instance 仅作为 opaque query 写入 Host 生成的 Pi MCP URL；桥接
  注册表不匹配时返回 401。旧 URL 缺 instance 时可兼容普通会话工具，但必须向工具隐藏
  instance，使 Full Access 自动交接保持 fail closed。
  会话审批及切档回归见 [pi-auto-review-dispatch.test.ts](../../packages/maker-core/src/agents/pi/__tests__/pi-auto-review-dispatch.test.ts)。
- **MCP 桥**:`piEnvironment.ts` 把 in-process MCP providers 暴露成 localhost streamable-HTTP，
  并把用户显式配置的外部 HTTP / Streamable HTTP MCP 作为 direct remote server 装入；旧式
  SSE transport 不在此链支持（但 Streamable HTTP 的 SSE response framing 受支持）。外部 URL
  要求 HTTPS，只有明确 loopback endpoint 可用 HTTP；认证 header
  真值仅经 Pi 父进程专用 env 传递，`CINDY_PI_MCP_BRIDGE` 只存 env 引用；这些 env 与描述符
  都会在 bash spawn 边界剥离。bridge 并行执行外部 server 启动探测，每个 server 的
  `initialize + tools/list` 总预算为 10s（低于 Pi RPC 30s ready 门槛）；探测完成后实际工具
  调用保留 600s 长预算。SSE response 按 event 增量消费，不等待 server 关闭持续流。Pi 模型侧
  始终只注册 `cindy_mcp_list_tools` 与 `cindy_mcp_call_tool` 两个稳定网关 schema；完整工具目录与
  input schema 留在 bridge 内部。名称／描述发现每页最多 50 项，说明预览最多 240 字符；
  可按 server 或 query 检索完整说明，并用 nextOffset 翻页，工具不会因分页丢失。
  再按具体 server + tool 取完整说明及单个 schema，
  未检查 schema 的调用在 bridge 内 fail closed，不会触达 MCP 或弹权限框。门按会话与
  当前工具 schema 指纹记账：Pi 升级不再作废未变 schema 的披露，schema 真变动时门重新武装。
  首次未披露的调用在**发起权限询问之前**被拦下。工具说明和输入 schema 序列化后合计不超过
  2048 个 UTF-16 代码单元时，回执给出完整定义，模型可以直接修正参数后重发；较大的定义仍按
  server／tool 定向查询。发出该回执时没有执行工具，重发时正常审批。上下文压缩成功后，
  bridge 会在下一次运行开始前注入一条一次性的已披露
  工具清单提醒（display:false 常驻上下文，只列仍存在且指纹仍匹配的工具），避免模型因压缩
  失忆而重跑 `cindy_mcp_list_tools`；这是提示卫生，不改变门的任何判定。Host 审批、策略与变更捕获仍使用真实
  `mcp__<server>__<tool>` identity 和真实参数，不能退化成对网关包装器授权。Claude Code 与
  Codex 保持各自的直接 MCP 注册方式，不经过此 Pi 专属网关。配置新增、修改、禁用或删除对
  下一新建/重启会话生效；旧活动会话保留启动时 generation 快照至 close。

  **Meka 侧保留的补充不变量（2026-11-06 第七轮核对，代码锚点为准）**：
  - 「是否已连接」按**三集合并集**判定（连接路径登记的 server 名 ∪ 已注册但不可用的 server 名 ∪
    工具表），所以「连上了但当前 0 个工具」的 server **不是**未知 server——答成 `UNKNOWN_SERVER`
    并附插件课是事实错误。`UNKNOWN_SERVER` 只给从未连接的 server（含把插件 id 当 server 的写法），
    `reason` 里说明插件（ghost）只能经 `{server:"cindy", tool:"ghost_call"}` 调用。
  - 已登记但当前不可用的 server 走「已注册但不可用 + 原因」的有界文案，**不贴**与该事实无关的
    插件课；Bot memory facade 打开时 `cindy_memory` 的工具从网关目录摘掉，但它仍是已连接 server，
    `list` 带 `tool` 与不带 `tool` 都给出同一条准确 `reason`，答案有界、不含 `inputSchema`。
  - 披露记账键仍是 `(server, tool)` 加 schema 指纹：只传 server、缺 tool、传空 tool 名、传错
    tool 名都不构成披露，也不执行、不弹权限框。实现见 `cindy-bridge-source.ts` 的
    `isSchemaDisclosed` / `markSchemaDisclosed` / `disclosedKeysForPrompt` 与
    `unavailableServers` / `availableServers()` 注释；回归见
    `mcpDisclosureFingerprint.test.ts`、`pi-mcp-client.test.ts`、`pi-mcp-bridge.integration.test.ts`。
  - **披露回执（`disclosureSignpost`）的最终口径（第九轮同步，2026-12-02 采纳上游
    `c429873117`）**：小工具（工具说明与 input schema 序列化后合计 ≤2048 个 UTF-16 代码
    单元）的回执内联完整定义并写「retry directly」，模型可直接修正参数重发；大工具改回
    「先 `cindy_mcp_list_tools` 定向查询该 `{server, tool}`，再原样重发」，该阈值用于限制
    未经请求的工具结果体积。**权衡如实登记**：大工具的首发可能多一轮——2026-10-30 Meka
    实测「要求先查」会给每个工具首发多一轮，当时以「回执复用 `schemaHint`（16k 截断）」改掉了
    它；本轮以上游为宿主，接受「结果体积有界」换这一轮，Meka 的 16k 内联文案不再保留。
    仍成立的不变量：拦截发生在**权限询问之前**（不弹权限框、不触达 MCP）、**拦下即记账**
    （`markSchemaDisclosed`）、记账键为 `(server, tool)` + schema 指纹、schema 真变更时门
    重新武装。改这段文案或阈值时按「模型能否一次重发就带对参数」复核，并跑
    `pi-mcp-bridge.integration` 与 `mcpDisclosureFingerprint` 定向用例。
  展示层通过共享 `parseMessageToolUse` 将网关调用还原为既有 MCP 工具名与参数；实时事件、
  Pi 分支历史和旧持久化消息共用此解析，保留 toolUseId，不改变 Pi 原生 transcript 或授权路径。
  MCP 请求接入 Pi 的取消信号；Bun fetch 的独立空闲计时关闭，由既有请求期限统一约束响应头与
  正文。取消会中止本次 HTTP 等待，并通过独立、限时的请求尽力发送 `notifications/cancelled`；
  不重放调用，也不承诺撤销服务端已执行的动作。网络错误只附白名单错误码，
  仅 JSON-RPC `-32602` 明确参数错误附 schema，工具业务错误保留原反馈。
  启动失败、传输断开、请求超时或已建立的 MCP session 返回 404 后，下一次定向发现／调用
  按服务重新 initialize + tools/list，复用既有启动期限；并发等待共享一次握手，取消只退出
  当前等待。恢复不自动重放 tools/call，不重启 Pi 或其它服务；新工具表替换旧表，定义改变
  或删除时拒绝用旧定义继续调用。只恢复启动快照里的服务，不热加载配置变更。
  工具批准按 toolCallId 绑定审批时的定义指纹；即使同批前面的发现已披露新定义，也不得
  沿用旧批准。SSE 在匹配响应前结束或失效时同样标记连接需恢复，不重放原操作。
- **plan 模式**:自动挂载 Pi 分发包自带的 plan-mode 扩展，无需用户另装。UI 勾选是下一条
  消息的一次性意图，与原生运行态分开；`StartSessionOptions.planMode` 设置起始档，
  `SendOptions.planMode` 快照决定本轮，切档与 prompt 在同一 RPC 串行段执行。发送后消耗
  勾选不关闭在途计划轮；下一条普通消息恢复普通工具。扩展缺失或切档失败时拒绝计划请求，
  不悄悄按普通模式执行。缺失扩展不阻止会话启动，启动计划意图保留到发送时拒绝；
  取消计划后普通消息仍可发送。resume 和原生 Execute/Refine 续轮从本机 session JSONL
  校正运行态；远端仍走 `get_entries`。原生续轮校正期间 Host 写操作保持不可用。
  启动校正失败且没有显式计划意图时，发送前重新读取原生状态；仍未知则拒绝发送及包变更，
  读回后沿用原生档位并按正常接受边界消耗一次性计划意图，不默认关闭计划模式。

> Cindy 自有子代理的委派、控制、结果收口与测试边界见 [Pi 子代理设计](../research/pi-subagent-delegation.md)。与 Orca 协作模式分别维护。

### Chat 网关工具 ID 与子代理兼容配置

Chat Completions 网关在 Gemini 工具 ID 中携带签名时，切到受限后端可能超过
下游的 64 字符限制。仅在目标模型配置显式声明 `compat.maxToolCallIdLength: 64` 时，
bridge 才在 `openai-completions` 请求投影中缩短超长 ID，调用与结果使用同一映射，
并避开已有短 ID；不写回会话历史。这是 Cindy bridge 消费的兼容选项，经过原生
`models.json` 的模型 `compat` 传递，不作为 HTTP 请求字段发送；生产投影为官方
OpenAI Chat 端点默认声明此约束。自定义网关通过持久 `perAgent.pi.maxToolCallIdLength`
覆盖声明（见 [配置规则](configuration-and-overrides.md#pi-chat-工具-id-上限)），不编辑临时
`models.json`。只给已确认允许重写
ID 且要求 64 字符上限的目标线路配置，不给依赖签名 ID 的 Gemini 线路配置。
未声明该选项的线路保留原 ID，包括 `production-flash`、`gemini` 等部署别名；
不依据用户可自定义的模型名推断能力。自定义 GPT 网关也须显式声明，不能自动猜测。
Responses 沿用 Pi 原生归一化。子代理自带 bridge，
并在启动与恢复时继承父模型配置中的 `compat`（含 `supportsStore: false`），无需
为此转发用户扩展或放开 `--no-extensions`。真实 Pi 回归见
`pi-agent.integration.test.ts` 的 Gemini 切模与 Chat 子代理恢复用例。

### 原生请求 Fast 偏好

支持 Fast 的原生模型在 `before_provider_request` 中经现有 RPC 通道发出
`cindy:request-preferences` 只读查询。宿主按当前运行实例、精确 provider/model 与
内存中的 Fast 开关返回结果，不接受查询传入的开关值；不弹用户确认，不增加模型工具。
开关不再写入 `runtime/request-prefs-*.json`，遗留文件不参与判定。关闭实例、查询失败、
超时或回复无效时使用普通档；已开启的正常请求仍发送 `service_tier: priority`。
这修复偏好文件被改写或重放的路径，不改变 Pi Full Access 的原生 shell 权限边界。

### 普通提问与操作交接

同步提问继续使用 `ask_user_question`；异步提问直接展示 `ask_user_question_async`，
从宿主 `cindy_helper` 已注册的定义获取说明与参数，执行仍走同一 MCP 通道及真实权限身份。
宿主未提供时不注册，不另建卡片或答案队列。独立的 `request_input_handoff` 直接注册并复用宿主 schema，处理窗口与截图二维码；
不承接普通提问。异步问题随本轮结束或被替换而失效，用户答案经同轮 steer 交回。

**Pi 问答多选（2026-11-19）。** Pi RPC 的 `select` 只能带 `title` + `options`，没有多选标志，
因此多选走「固定机器前缀」单通道：`ask_user_question` 每个 question 可带可选
`multiSelect: boolean` 与可选 `header`（≤80 字符）；bridge 对 `multiSelect:true` 的题把
`CINDY_PI_MULTI_SELECT_PREFIX`（`__CINDY_MULTI__`）加在传给 `ctx.ui.select` 的 title 前
（多选且带 `header` 时 header 作为首行并入 title），Host 的 `handleExtensionUiRequest` 识别
该前缀后构造 `multiSelect: true` 的 `AskUserQuestionItem`、剥掉前缀再展示；不带前缀的
select title、options 与返回值完全不变，单选路径不消费 `header`。**保留字防御（2026-11-19
终审补）**：Host 只凭 title 前缀判定多选，因此 bridge 对 `multiSelect !== true` 的 question
文本做校验——若它以 `__CINDY_MULTI__` 开头则**拒绝**并抛 `INVALID_ARGS` 风格错误（说明该前缀
是保留机器标记、单选会被误渲染成多选），绝不静默当单选存答案；`multiSelect:true` 的 question
文本不受此限。**长度（2026-11-19 终审补）**：多选 title 是 `prefix + header(≤80) + '\n' +
question(≤512)`，Host 剥掉前缀后按 `512 + 80 + 1 = 593` 上限裁剪（`MAX_PI_MULTI_SELECT_DIALOG_TITLE_LENGTH`），
合法多选问题不再被 512 截断；无前缀的普通 select title 仍按 512 裁剪，未放宽。
Host 把 renderer 的决定
原样作为 `value` 回给 Pi（多选是 `JSON.stringify(labels)` 字符串），bridge 对多选做
`JSON.parse`：数组放进 `answers[question]`，同时给出 `answerText[question]`（顿号连接文本）；
自定义输入就是数组里的一个元素，不过滤；解析失败（非数组／空数组／非字符串元素）按
`cancelled: true` 返回并附 `error` 说明，不猜测答案。`multiSelect:true` 必须带 `options`
（Pi 的 `input` 通道没有多选语义）。回归见
[`cindyBridgeSource.test.ts`](../../packages/maker-core/src/agents/pi/__tests__/cindyBridgeSource.test.ts)
与
[`pi-auto-review-dispatch.test.ts`](../../packages/maker-core/src/agents/pi/__tests__/pi-auto-review-dispatch.test.ts)。

## 2. 配置面:Cindy 显式设置 vs 放任 pi 默认

### 请求计时与档位核验

`pi startup stage` 的 `first-prompt-rpc` 只测第一次 prompt RPC 发出至回执／失败，
不再使用容易误解的 `first-model-request` 名称。RPC 接受不等于 HTTP 已发送或整轮完成。

本机 Pi bridge 在原生 `before_provider_request` 处理后，通过既有单向通知发送白名单
请求摘要。宿主以 `startupTraceId + requestSequence` 记录 debug 级 `pi request stage`：
`provider-request-prepared`（本桥处理后的工具数、消息数、wire effort、`preparationMs`）、`first-output`
（首个文本／推理增量或工具调用开始／增量）、`agent-settled`（原生整轮终态，不能用 `agent_end` 替代）。
请求阶段时长用宿主单调时钟，`elapsedMs` 从最近一次请求摘要到达起算；终态另有
`turnElapsedMs`，从本轮第一次请求摘要到达起算，包含重试／工具等后续处理。
原生 `agent_start` 清空上一轮遗留计时，即使上一轮因中止／重试耗尽缺少终态，
下一轮也不继承旧起点；同轮请求重试保留本轮起点。
这是请求构造钩子的观测时间，不是 socket 发出时间、上游接收时间或插件收到答复时间；
后加载的用户扩展仍可能改写请求。没有测点的 SSH/旧运行时不编造该阶段。
只记录有界计数和已知档位名，无法识别的请求字段省略，不把未知工具数当成零。
不记录请求正文、工具定义、模型 ID、凭据或任意上游字符串；
诊断失败不能阻止发送，也不出现在聊天里，不增加需要宿主应答的 RPC。
`preparationMs` 单独记录本桥 `before_provider_request` 的单调时钟耗时，包含 Fast 偏好
查询的等待；它不包含此前 Pi 构造上下文及此后网络传输，也不改变既有 `elapsedMs` 起点。

升级官方 Pi 后可运行 `node scripts/pi-healthcheck.mjs --binary /absolute/path/to/pi`。
省略参数使用仓库分发二进制；脚本不安装或替换运行时、不读取正式任务或配置、不启用扩展。
它启动临时 PiAgent 与本机协议端点，逐项检查 Fast、窗口与恢复、线上请求档位投影、图片与
历史、MCP 批准／拒绝、多服务、结构化结果、SSE 和分页。JSON 报告输出到 stdout，测试输出
到 stderr；任一必需项失败、跳过或未发现都返回非零。它验证接线兼容性，不证明在线模型
质量、上游服务可用性或真实网络速度。

Gateway 的档位成员仍以供应商实报为准。目录支持 low 时，Cindy 能传 low；不支持时，
启动选择按现有默认档收敛，不能把直接调用 SDK 的 low→medium 结果冒充完整宿主路径。
bundled map 对已支持档位的 remap 保留，medium 可能映射为 high，因此不能仅凭档位名称
声称推理强度降低。`pi-agent.integration.test.ts` 用真实 Pi 和 loopback 假网关验证
low→low、声明的 medium→high，以及不支持 low→默认 high；它验证客户端传输，
不代表 XD 线上目录已开放 low 或已完成真实模型质量／速度评测。

主干已有 `SendOptions.toolsDisabled`，通过 host-owned 输入标记阻止本轮工具执行；
它不是移除请求工具 schema 的优化，不能描述成“只给模型两个工具”或“无工具请求”。
是否精简工具与 system prompt 需实际请求单变量对照；不借诊断改动删掉 Pi 原生能力。

Pi 的答案交付说明常驻可直接执行的基础协议，覆盖图表、媒体、布局、统计与 Mermaid，
基础富媒体不依赖模型主动读取。交互控件、计算、SVG 等进阶能力使用前经现有 MCP 网关调用
`cindy_helper.call_tool({name:"get_capabilities",args:{key:"rich-answers"}})` 获取完整协议；
完整协议仍由 `RICH_ANSWER_GUIDE` 维护，常驻子集需与其保持一致；普通 Markdown 和基础
组件无需读取。只调整 Pi 的 Host 追加段，不替换 Pi 原生提示词、不裁剪用户／项目规则、
不增减工具。新运行实例采用精简协议；
不为精简而重启活动实例或改写原生历史。

上下文详情的 `textEstimate` 是可选诊断：按需读取原生 `get_messages` 的活动投影，合并
system section 与工具增删，按启动时实际追加文本匹配来源；匹配不到的追加段归其他指令。
分项采用 ASCII 四字符／非 ASCII 一字符一 token 的粗估，明确排除图片和供应商格式开销；
不与原生总量强行配平，不参与计费、压缩或窗口判断。仅返回来源类别与数值，不将提示词／
工具正文传到界面。旧 Pi 缺 system 快照或诊断读取失败时保留原生总量，不伪造分项。

图片能力未声明时，Pi 的模型配置与发送校验默认允许图片输入，不因新型号缺少能力资料而
提前拦截。目录、原生模型资料或用户配置明确声明 `supportsImageInput: false` / `input: ['text']`
时仍保持仅文本；此默认值不写回用户配置，也不代表上游接口保证支持图片。活动任务沿用启动时
能力快照。回归见 `pi-provider-routing.test.ts` 与 `piNativeProviders.test.ts`。

Codex / Claude Code 复用的 `pi-provider-transport.ts` 原生桥接也沿用此缺省口径：
活动目录的显式图片开关或模态声明优先于原生兜底资料，只有均未声明时才允许图片。
此行为只决定图片是否进入原生 SDK 请求，不保证上游识图；回归见 `piProviderTransport.test.ts`。

Cindy 显式设置:models.json、`settings.json` 的 `transport:sse` 与 `retry.maxRetries=6`
（`retry.provider.maxRetries` 保持 0）、`--append-system-prompt`、`--session-dir`、启动时 RPC
`set_auto_compaction{enabled:true}` / `set_thinking_level`。切换模型成功后按目标模型的思考意图
再下发一次 `set_thinking_level`（Pi 的 `set_model` 不重置 level；不收敛会让上一个模型的 off/旧档位
漂移给新模型——实测推理模型在 off 下把思考写进正文）。思考意图由 renderer 的原子 selection 携带
（主进程只对 Pi 转成 `thinkingEnabled`，点选暂存与 deferred 重放一并回放）；目标档位不在启动快照内时
按默认档/首档回落（同 `reconcilePiStartupEffort` 口径），目标声明不支持思考时明确 `off`，能力未知
则不动。**载体缺失（旁路入口热切模型）时同样按目标快照收敛**：目标支持思考就按会话档位重新下发一次，
否则保留现有档位——历史实现的「无意图就不动」会让这类切换静默丢思考通道（2026-10-06 实报：Orca lead
切到 `commandcode/deepseek-v4.1-flash` 后 `usage.reasoning` 归零、推理整段写进正文，Pi 侧无任何
`set_thinking_level` 记录，直到用户手动改一次档位才恢复）。实现见
`packages/maker-core/src/agents/pi/index.ts` 的 `switchModel` 末尾，
回归见 `pi-provider-routing.test.ts` 的 thinking-level 用例。跨引擎切换提交时还会把这次选择写进
本机偏好镜像（普通 send 走 lazy-create 只读镜像、不经过 bootstrap），避免远端推送未回流时新建会话
用旧值。**仍未覆盖**：Bot 设置保存、agent/scheduler/IM 回滚等**旁路入口**热切 Pi 模型时没有 thinking
载体（`SessionRuntimeProfile` 不含该字段）。按目标快照收敛保证推理模型不丢通道；用户明确关过的
思考（`setThinkingEnabled(false)` / 显式 `thinkingEnabled:false` / 启动关闭）由运行期意图标记
保护，无载体切换不会重新开启。剩下的是本机偏好镜像里的 per-model 开关意图（记忆里关了、运行期
从未显式下发过）仍无法携带，要完全对齐需给这些入口补载体（镜像已有 `getThinkingEnabledFromMemory`，
目前只在会话启动钩子接入）。
Pi 原生负责 threshold 与 overflow 压缩；
Cindy 消费 compaction 事件做 UI、usage、digest 投影，并只在本机原生自动压缩确定性失败后锁存
下一次发送前换窗。Desktop 按供应商与模型提供统一压缩比例（默认 90%，所有 Harness 共用），
在每次启动或恢复 Pi 任务时写入原生设置（`capacity - budget * pct/100`），
模型覆盖写进 `compaction.modelOverrides`；旧 Pi 全局偏好不再参与 Desktop 运行时计算。
模型容量用于 Pi 原生请求长度裁剪，不能随小预算缩到 1K；工作预算只调整原生压缩阈值，
并作为已应用预算进入 Cindy 的用量快照。
大窗切小窗先由 Desktop 的统一目标窗口事务按目标窗口 90% 固定压力线评估（独立于 Pi
日常自动压缩百分比），命中时复用既有上下文接续事务；未命中时，已加载的 Pi 1.0 模型使用启动时写入的
`compaction.modelOverrides["provider/modelId"].reserveTokens`，再用原生 `set_model` 与
`get_state` 确认 provider／model／contextWindow。压缩比例与工作预算均按来源和模型解析，
与运行时快照不同则按既有预览结果重建，不把偏好更新冒充原生内存已更新。
如果新目录或工作预算要求的保留量与运行中 Pi 实际配置不同，预览返回既有 `rebuild`，
由宿主恢复流程加载配置；不得谎称文件改写已更新 Pi 内存。旧 Pi 不支持按模型配置时，
同保留量的选择仍可热切，需变化时走同一预览分支。
普通切模不得用 `switch_session` 或扩展 `/reload` 重读压缩配置：两者会重建会话或扩展状态，
不能当成无损配置刷新。忙时选择必须在回合结束后走同一切换与容量事务，不能由延后服务
直接关闭 Pi。原生校验完成前，子代理 route 保持 pending；确认并持久化目标路由后才放行
排队消息。
Claude Code、Codex 共用同一模型比例，各自适配原生参数。env:`CINDY_PI_API_KEY`、
`CINDY_PI_SESSION_ID`、`PI_CODING_AGENT_DIR`、`CINDY_PI_PERMISSION_FILE`、`CINDY_PI_MCP_BRIDGE`、
外部 MCP 专用动态 env、`PI_OFFLINE=1`(关启动期联网)、`NO_PROXY` 兜底 loopback(防全局代理
打穿本地 proxy 与 MCP bridge)。

桌面本机启动的 Pi（含在该电脑上托管的分享任务）保留显式代理环境。未设置代理变量时，
其 HTTPS 连接使用桌面回环 CONNECT 桥，按每个目标主机和端口查询执行电脑的系统代理或 PAC。
切换模型或系统代理后，新连接沿用桌面解析器的短时缓存；已建立的连接继续使用原路径。
本机地址沿用 Pi 的 `NO_PROXY`，SSH 会话独立使用已配置的远端转发。

用户重试已被 Pi 接受但零产出的失败输入时，用持久化的原生 user entry id 精确定位当前
分支；确认后续只有空的错误响应及模型／推理档位变更记录，再通过原生树导航回到输入之前重发。
导航只回退消息，保留当前模型和推理档位；重新打开任务时仍由 Cindy 已保存的选择恢复设置。
回归见 `session-tree.test.ts` 与 `pi-provider-routing.test.ts`。旧失败分支完整保留，
不按文本去重，也不重放已有工具结果。若该轮明确遇到请求体超限拒收（HTTP 413，或网关以 400
`BadRequest.TooLarge` / `Exceeded limit on max bytes to request body` 拒收），用户这次重试在重发前
调用一次原生 compact；压缩失败（包括 RPC 超时、普通错误或无法压缩）时，沿用原请求的
字节超限证据，本机锁存下一次发送前换窗，并在持久错误中记录专用恢复失败标记，关闭运行时后
仍能恢复。用户取消不触发换窗，SSH 保留错误。
这一恢复由用户重试触发，不改变正常轮次由 Pi 自己管理自动压缩的约定。

Pi 同样消费 `AgentRuntimeConfig.behaviorFlags`（静态对象或按来源、凭证形态、执行位置求值）。
Desktop 复用既有工具链并行度设置，向本机 Pi 注入 `VITEST_MAX_FORKS`、`VITEST_MAX_THREADS`、
`CARGO_BUILD_JOBS` 与非 Windows 的 `MAKEFLAGS`；用户已有 env 优先，关闭设置后新进程不注入，
SSH 不套用本机限核值。沿用现有默认值与 override 存储，不新增 PI 专属开关。

放任 pi 默认(未写 settings.json):`httpIdleTimeoutMs=300000`、`websocketConnectTimeoutMs`、
`compaction.keepRecentTokens`、`defaultProjectTrust`。Cindy 会在每次 startSession 覆写
`transport`、`retry.maxRetries=6`（provider 级保持 0）与 `compaction.reserveTokens`；
非 Desktop 宿主未提供百分比且未缩小工作预算时不写 `reserveTokens`，沿用 Pi 默认 16384；
Desktop 始终提供模型比例，未自定义为 90%。

### 运行中的模型目录与凭据更新

模型目录更新沿用 Cindy 的统一目录和 Pi 的原生 provider 配置，不能另建一份模型权威表。
先预览目标资料和容量，再在现有串行切换边界应用配置；扩展调用公开的
`ctx.modelRegistry.refresh({ allowNetwork: false })` 刷新目录，
即使 provider/model ID 未变也须通过 `set_model` 应用新 descriptor。刷新结果中的
`aborted` 或 provider errors 表示未完整成功，不能仅凭 RPC `success: true` 继续。

新增原生适配器使用 Pi 公开的 `unregisterProvider`／`registerProvider` 与模型目录刷新，
不重建用户扩展。模型凭据仅通过宿主发起、绑定本次运行实例和随机 nonce 的私有交接进入
Pi 内存，不进入 prompt、聊天历史、日志或明文配置文件。交接同时维护 bash 凭据剥离名单、
后续子代理的启动配置和来源专用授权；已运行子代理仍保留其独立身份。私有命令的 prompt
响应不等于配置成功，必须收到对应 nonce 的完成回执。来源一致性检查不可因热切而删除。

**只适配官方 Pi，不修改 Pi 源码或二进制。** `refresh_models` 与
`set_compaction_reserve_tokens` 不是官方 RPC，不得作为 Cindy 的运行依赖，也不再维护
配套补丁。Pi 上游缺陷与 Cindy 适配缺陷分别记录；不得为了使检查变绿而定制 runtime。

同一私有桥接的只读 `inspect` 操作通过运行期 `pi.getSettings()` 返回配置副本与 Pi
版本；不修改凭据、不重载扩展。旧版没有该 API 时使用启动时读取的私有设置快照。
Pi action API 不能在扩展加载期间调用。查询命令的归属与 nonce 必须验证，避免未知 slash
命令变成实际模型输入；设置回执确认后才继续切模。官方接口与恢复边界见
[`../research/pi-native-model-refresh.md`](../research/pi-native-model-refresh.md)。


Skill 停用适配同时保存物理身份与管理页已扫描的词法发现入口；启动前只采用仍指向该
物理身份的入口，直接加入 Pi 排除配置，不依赖重新遍历宽目录。旧偏好没有发现入口时
仍保留物理路径，并尽力解析发现目录中的符号链接别名；该额外扫描
共享 2048 个条目、16 层深度和 100ms 的遍历预算，先检查各发现根的直接入口，再逐层
进入子目录，避免无关子树抢先耗尽预算；目录流逐项读取并在退出时关闭。
启动时将额外发现的别名绑定到冻结的物理身份。会话内模型目录刷新、模型切换及上下文
窗口重新校准都传递这份映射和原生包配置；写 settings 前剔除改指向路径，不从旧 JSON
中的负路径重新推导物理身份。
预算耗尽后保留已解析路径，不继续扫描；原生 Pi 仍负责资源加载，不能因 Cindy 的扫描
截断而拒绝加载其它资源。时间预算在文件系统调用之间检查，不是对单次系统调用的超时。

### 全局约定入口

普通 Pi 任务从执行设备用户的 `~/.pi/agent` 继承约定，按 Pi 原生顺序选择首个文件：
`AGENTS.override.md` → `AGENTS.md` → `AGENTS.MD` → `CLAUDE.md` → `CLAUDE.MD`。
本机尊重启动 Cindy 时的 `PI_CODING_AGENT_DIR`
覆写（支持 `~`）。SSH 使用远端 `$HOME/.pi/agent`，不读取控制端个人文件；手机／设备互联
控制本机任务复用桌面链路。Bot 保持 `--no-context-files`，不读取或复制这些全局约定。
例外（2026-11-08，伙伴 V2）：主人私聊在伙伴自己项目里运行时（`botRuntimeProfile.projectContext`），
按同目录普通任务加载说明文件与项目资源；IM、群专线等其它伙伴会话仍按 Bot 隔离（`isolatedBotProfile`）。

每次启动读取软链目标并复制内容到独立 `configHome`，不建立指向用户文件的可写链接。
用户更新约定后，新启动的任务读取新版；运行中的任务保留启动快照。SSH 的配置目录身份
包含约定内容哈希，内容不变可以 attach，变化或删除不能覆盖仍存活的旧运行时快照。
只继承上述约定文件，不整目录复制 settings、auth、extensions，也不复制会替换 Pi 默认
系统提示词的 `SYSTEM.md`。远端沿用文件读取通道的 4 MiB 上限，触及上限明确报错，不能
静默截断。文件不存在允许正常启动，读取／写入失败须报错，不能假称约定已加载。
远端探测使用系统 `stat`（GNU／BSD，固定 C locale）区分明确缺失与权限／探测失败，
不能用 shell `-f`／`-e` 的 false 推断文件不存在，也不能依赖首次启动尚未安装的 Node。
内建 Pi 子代理从父任务 `configHome` 复制选中的约定快照到自己的持久运行目录；
不重读用户原文件，父任务卸载后子代理仍保留同一份约定。

## 3. 设计原则(Chris 2026-07-30 裁决)

- PI 是 Cindy 未来的基座 harness。
- **桥接/模型接入必须充分利用 pi 自身兼容层**(models.json 四种 api 形态 + per-model compat
  开关),**禁止「先转成 Claude 格式再转 pi 兼容」的双重转义**。BYOM 用户自定义/本地模型直接
  写 models.json 走 pi 原生 provider,不过 anthropic-compat 代理。

### 3.1 Pi 上游 GUI 非退化红线（Chris 2026-08-19 裁决）

Cindy 是 Pi 的上游 GUI，不是 Pi 的二次安全产品。Cindy 的 Pi 集成验收基线首先是：**不得让
同版本 Pi 原本能完成的事情，因为 Cindy 控制层新增的判断而失败、停用或无法由 Agent 恢复。**

1. **原生成功是成功真源**：`pi install/update/remove` 的退出结果是包 mutation 的成功真源。
   命令成功后，Cindy 的检查器、指纹器、快照器、兼容解析器或 UI 投影失败，不得把它改判成
   安装失败，不得回滚或自动停用。宿主自己的分析失败只能显示为 Cindy 诊断不可用。
2. **兼容检查永不阻断**：TUI API、RPC、静态语法、runtime range、未知资源及未来 Pi 格式的
   检查只用于详情提示。`partial`、`unsupported`、`unknown`、超时和解析异常都不能影响安装、
   更新、启用或运行；Pi 能加载就交给 Pi 加载，运行错误再按 Pi 原始错误呈现。
3. **显式操作零附加审批**：用户直接发送完整确定性的 Pi 包命令，或在设置页点击明确的
   安装／更新／启用／停用／移除，即完成对应授权，不得再弹宿主确认。Agent 自主发起的工具
   调用可以沿用通用工具批准，但批准后不得再加第二层包审批。
4. **宿主不确定时退回 Pi**：Cindy 无法识别 manifest、filter、symlink、构建产物、资源类型或
   新版包格式时，必须优先使用 Pi 原生包发现／加载路径；禁止因 Cindy 未覆盖全部情况而
   fail closed。Cindy 可以隔离自己的内部桥接文件，但不能据此隔离用户明确安装的 Pi 包。
5. **Agent 必须有恢复路径**：失败回执至少区分 Pi 原生命令失败与 Cindy 辅助分析失败；前者
   提供脱敏、可行动的错误类别，后者不得阻断。不得把原始可修复错误吞成只有“操作失败”的
   死路，也不得禁止 Agent 在用户授权后换 source/version、补构建或重试。
6. **对等测试是硬门**：包管理改动必须覆盖“Pi 原生命令成功 + Cindy 分析失败／超时／未知格式”
   仍安装并加载，以及失败后 Agent 可继续重试。任何以“安全增强”为理由接受 Cindy Pi 低于
   原生 Pi 能力的测试预期都应删除或改写。

允许保留的边界仅限 Cindy 自身运行所必需、且不改变 Pi 用户包结果的机械隔离（例如不把远端
会话指向控制端本地路径、保护 Cindy 内部凭证不被写入包目录）。这类边界也不能被描述成
Cindy 对 Pi 的产品安全升级，更不能拿来扩大阻断范围。

Full access 读/搜/bash 与原生对齐的需求正本见 [`pi-full-access-native-parity.md`](pi-full-access-native-parity.md)。

Pi CLI 管理入口、内核自更新与旧工具兼容的执行边界见
[`pi-managed-commands.md`](pi-managed-commands.md)。

扩展 UI 能力清单、RPC 静默过滤与设置兼容提示的统一合同见
[`pi-extension-ui.md`](pi-extension-ui.md)。

## 4. 维护不变量(改动时不得破坏)

1. **权限档从严到宽**:`capabilities.permissionModes` 必须 `[ask, auto, bypassPermissions]`
   顺序,`[0]` 是最严档 —— 无人值守链路(`hook-control/defaults.ts`)在「显式档不被支持」时
   回落 `[0]`,顺序错了会把更严选择静默放宽成完全访问。由 `pi-capabilities.test.ts` 守。
2. **凭证路径判定三处同步**:`shared/auto-review.ts CREDENTIAL_PATH_PATTERNS`、
   `cindy-bridge-source.ts touchesCredentialPath`、`auto-review-policy.ts` 只读分支全字段扫描
   必须同口径。bridge 自包含不能 import,改一处记得改三处。
3. **斜杠命令转义**:`escapeLeadingSlashCommand` 对 `/` 开头用户输入前置空格转字面。仅放行
   `/skill:`、本次 `get_commands` 证明 provenance 落在 Cindy-managed package 根内的命令，以及
   本次显式传入的项目 Skill/prompt/extension 路径所证明的命令。`/` 面板用同一套
   `authorizedSlashCommandNames`，不单看 managed package。其余扩展命令(如 `/plan`)
   转义成字面，避免 Cindy 状态镜像脱同步，也堵住未装配来源的命令攻击面。
4. **auto 档 dispatcher fail-closed**:分类抛错 / 无 resolver 一律不放行。
5. **成本计量**:models.json 的 cost 来自 host 模型目录(`ModelDescriptor.cost`),缺省按 0;
   派生链 `catalog-to-descriptors.ts` → `capabilities.availableModels` → `writeModelsJson`。
6. **权限弹窗正文**:`PermissionPrompt.formatToolInput` 必须 harness 无关(pi 小写工具名 +
   path/command 字段,CC 大写 + file_path),由 `formatToolInput.test.ts` 守。
7. **统一会话树真相**:Cindy `parentSessionId` 是外层独立会话分叉;Pi JSONL entry tree 是当前
   Pi 会话内分支。Pi 导航后必须通过 `session.treeRehydrate` 原子替换 SQLite 可见投影,旧行仅
   soft-hide;切换只改对话上下文,不得声称或尝试回滚工作区文件。
8. **项目资源显式装配**:root、只读 subagent 与离线 fork 启动 Pi 时都必须显式传
   `--no-approve`;没有 Cindy-managed 本机用户包根时同时传 `--no-extensions`。本机普通 runtime
   存在明确安装且未停用的用户包根时，为保留 Pi 原生 package discovery 可以只省略
   `--no-extensions`：包根只能来自 Main 生成的 runtime `settings.json`，`--no-approve` 仍禁止
   读取项目 `.pi/settings.json` 与自动安装项目 packages，不得因此传 `--approve`。
   本地非 Review、非隔离 Bot（V2 伙伴项目里的主人私聊按普通任务）、非 SSH 的 root 任务用重复 `--skill` / `--prompt-template` /
   `--extension` 把仓库原路径交给 Pi：`.pi/skills` 与 cwd→git root 内 `.agents/skills`
   的目录型 Skill、`.pi/prompts/*.md`、`.pi/extensions/*.ts` 与 `*/index.ts`。越界 symlink
   不传入。root 仍回装 Cindy 自有 bridge/subagent 与 pinned plan-mode；按普通任务装配的伙伴会话另挂伙伴自有技能（`ownSkills`）。Review、Bot、子代理、
   离线 `forkSdkSession` 克隆进程与远端会话不带这些项目资源。离线 fork 只读写会话历史，
   另传 `--no-skills`、`--no-prompt-templates` 关闭隐式发现（#14457）。随后以 `resumeSessionId`
   恢复的本地根任务（含 fork 之后的恢复）与普通本地任务相同，加载项目资源。
   不得读取/复制项目 `.pi/settings.json`，不得传 `--approve`，
   不得依赖 `PI_OFFLINE=1` 代替该 settings 硬门。root 不传 `--no-skills`，以保留现有
   user/global skill 行为；项目 skill 的 `loaded` 由当前会话 `get_commands` 对原路径 provenance
   证明。运行时空闲且盘上资源集合相对启动快照漂移时，host 可在发送前回收进程
   （经 Maker `closeSessionIfCurrent(session, 'runtime-refresh')`，让 session:closed
   带上 IM runner 认识的刷新原因；直接 Session.close 会被按 unexpected 丢弃排队回合。
   空闲口径与 closeIfIdle 一致：turn 运行中、结束未收口的 turn、换代续接、手动压缩 /
   rewind 等宿主排他操作、已跟踪后台任务及待续报 continuation 存续时绝不回收；
   后台状态读取失败也保留运行时），由既有 lazy bootstrap
   以相同的显式装配语义重扫重建 —— 资源集合是 spawn argv 的输入，只能进程重建时重算；
   远端/Bot/受邀者会话无启动快照，不参与漂移检测。
   **宿主冻结的技能快照（2026-09-22 起）**：本地 root 任务还会额外收到宿主为**该会话**冻结的技能
   快照根——`opts.nativeSkillPluginPath` 的 `<path>/skills/<id>` 逐个作为显式 `--skill` 传入
   （`packages/maker-core/src/agents/pi/host-skill-mount.ts:69`，注入点在
   `packages/maker-core/src/agents/pi/index.ts:3764`），排列在**项目 Skill 之前**，与
   「自己的 → 用户的 → 项目的」优先级一致。同一条 `--skill` 通道，**没有**第二套加载机制、
   不复制快照、不新增审批面。只挂直接含 `SKILL.md` / `skill.md` 的真实目录（隐藏项与 symlink
   跳过）；**远端会话（`remoteHostId`）与 review 会话不挂**（不把本地路径透传给远端 harness）；
   根不可用或一个可挂 Skill 都没有时降级为**不带** `--skill` 启动并 `logger.warn` 留痕，不抛错。
   新增的是**路径**不是正文，不变量 12 的 argv 预算与判据不变。
9. **Pi bash bounded timeout**:Cindy 覆盖的模型可调 `bash` 在 execute 入口强制默认
   `300s`、上限 `1800s`。缺省或非正数用默认;大于上限或非有限数字 fail-fast(参数错误,
   不是 `Command timed out`);合法秒数原样交给 Pi 原生执行器。不另起 timer / AbortController。
   覆盖范围是 Cindy 当前可达的模型 bash 路径(本地新进程、SSH 新进程、ask/auto/Full access)。
   Pi RPC `{type:'bash'}` 与 MCP 工具不在此契约内。tool schema / description 必须与上述语义一致。
10. **Pi 会话 spawn env 稳定性(轮 41,2026-08-12)**:同一 `sessionId` 的重建(断链重连 /
   恢复 / 重启挂回)spawn env 必须**逐字节稳定**(除显式换代)。远端 daemon 的
   `pi/ensure` 以 envHash 全量对比判定条件 restart——**任何 per-call 随机值
   (`randomBytes` / 时间戳 / 计数器)进入 spawn env 都会让 envHash 必变 → 重连即
   kill + 全新建,毁掉「断链保活 / 纯 attach」语义**。轮 41 实锤:pi session bridge
   token 曾每次 `randomBytes` 新生成,正常对话中 SSH 闪断一次就杀一次 pi。规则:
   新增 spawn env 键前先问「同 session 重建时这个值变不变?」——会变就必须确定性派生
   (如 `HMAC(进程级key, sessionId)`),或走非 env 通道(文件 / RPC 参数)。由
   `piEnvironment.test.ts` 的 token 稳定性断言守;`session-registry` 的 envHash
   机制测试只守「mismatch 会 restart」,守不住「env 不会自己 mismatch」。远端 Cindy-owned
   extension(`cindy-bridge` / `cindy-subagent`)源码字节必须进入 launch identity:
   `CINDY_PI_EXTENSION_BUNDLE_HASH` 只由源码确定,禁止随机数或时间戳;字节不变可 reattach,
   字节变化必须 restart。
11. **正式包后台脚本启动边界**:Desktop 正式包保持 `RunAsNode=false`,因此 Main 的
   `process.execPath` 是 Cindy 应用程序,**不是 Node 可执行文件**。Pi Subagent 的 durable
   runner 必须经 host 注入的 `spawnPiSubagentRunner` 交给 Desktop
   `utilityProcess.fork` 固定入口执行;扩展与 maker-core 不得再拼
   `ELECTRON_RUN_AS_NODE=1` 或把 `process.execPath` 写入子代理 env。开发版 / Vitest 里
   `process.execPath` 恰好可执行 JavaScript 不构成生产证据。打包契约测试必须同时断言
   `RunAsNode=false`、固定 utility-process 入口在 forge 清单中、Pi host 使用该入口，避免
   两份各自正确的测试再次掩盖跨模块矛盾。身份校验必须读未截断命令行（POSIX `ps -ww`
   / Linux `/proc/<pid>/cmdline`）；成功读到的命令行不含本 run 的 `runnerScript` 即
   视为 gone，只有读失败才 unverifiable。紧急停止和就绪超时都先对 runner pid 发 SIGTERM
   再 SIGKILL，禁止 `kill(-pid)` 把 utility-process 当成独立进程组。未确认退出不得写
   failed 终态（控制协议要带回 unconfirmed），否则 quit / 账号边界 sweep 会跳过仍可能活着的 runner。
   真正 spawn 前必须再读一次账号边界，并把在途 launch 纳入 teardown 收敛。Host 只用
   realpath 校验包含关系，传给 runner 的 argv 必须与 `config.runDir` 同一套原始绝对路径。
   dispose 未确认 runner 退出必须失败；Host 观察到的退出要能通过控制协议通知前台等待，不能只靠 status.json。
   Windows 上 SIGTERM 不得带 taskkill /F；前台若已读到终态必须先返回，不得被 Host 退出通知盖成失败。
12. **spawn argv 受平台命令行长度限制,host 注入的 prompt 不得整篇内联(2026-09-18,同步实测)**:
   Pi root 任务的 system prompt 追加段是经 **`--append-system-prompt <正文>` 作为命令行参数**
   传给子进程的（`packages/maker-core/src/agents/pi/index.ts`）。命令行有平台硬上限
   （Windows `CreateProcess` 32767 字符），上游因此新增保守预算
   `PI_WINDOWS_SPAWN_ARGV_BUDGET = 30_000` 并在 spawn 前调
   `assertPiSpawnArgvFitsPlatform(args)` 拦截（`project-resource-cli.ts`）。
   **后果**:任何把大段文本(**尤其是长 Skill 正文**)塞进 `userPrompt`/`runtimeConfig.systemPrompt`
   的 host 侧注入,都会让 argv 逼近上限;超限时抛出的文案是
   「This project has too many Pi skills, prompts, or extensions to start a task」——
   **与真实原因(某个参数太长)无关**,按该文案去删项目 Skill 不会解决问题。
   实测:战斗总控 Skill 正文 24,027 字符 ⇒ argv 30,497 > 预算 30,000 ⇒ Meka 战斗角色会话被拒。
   （该战斗总控 Skill 与战斗角色已随 2026-09-29 的随包内容收敛删除；这条实测仍是本不变量的
   **来源证据**，不因载体消失而失效。）
   **规则**:host 要注入大段静态文本时,必须走**非 argv 载体**(文件路径 / 运行期已授权的目录),
   prompt 里只放**唯一绝对路径 + 读取指令**;禁止整篇内联。这条同时是 Meka 侧硬约束,
   见 `docs/dev-rules/meka-whitelist-verification.md` 的 **WL-15**。
   诊断建议:守卫超限时打印各参数长度(本轮曾用临时插桩定位,见同步报告 §7.8.6)。
   **2026-09-23 的量化事实(规范类元数据,Meka 默认角色)**:同一规则换到项目规范类元数据
   (`agents-md` / `rule`)上后,该样本的 `promptText` 从约 **42,600 字符降到约 4,900 字符**
   (真实项目样本:6 条 `agents-md` 正文合计 **95,418 B**;正文改为「作用范围 + 绝对路径 + 描述」
   的引用后不再进 prompt)。**据此按 win32 预算做一次算术推演**(⚠️ **算术推演,非实测**):
   基础 argv ≈ **1,500** 字符 + `--append-system-prompt` ≈ **6,400** 字符(即约 4,900 字符的
   `promptText` 加上 flag 与包装) ⇒ 留给逐条 `--skill` 的余量约 **22,100** 字符;单条快照 skill
   的路径参数(含 `--skill` flag 与分隔)≈ **193** 字符 ⇒ **约 114 个 skill 才越界**;本批实际规模
   **42–51 条** ⇒ 余量约 **2×**。这三个数字**全部是算术推演,没有任何一次 argv 实测**;
   判据仍以 argv 实测总长为准(见上),**不得**把它们当作「预算余量已被自动守住」的证据。
   **超过该量级时的两条 Pi 载体优化**(与本次改动解耦,可独立提交):① `--append-system-prompt`
   改**传文件**而不是正文(本仓 pin 的 0.85.1 二进制 `--help` 写明支持 `text or file contents`,
   见下方的取证纪律);② `--skill` 改**传目录/根**而不是逐条叶子路径(同一份 `--help` 写明接受
   `a skill file or directory`)。两条都能把对应参数从 O(N) 降为 O(1);改载体前必须实测
   「路径不存在时是否被静默当作正文字符串」等判定启发式。
   **2026-11-02 进展**:② 已落地——Meka 宿主快照 Skill 与托管 Skill 合并进同一个 session 级
   `cindy-managed-skills` 根目录(junction 按发现顺序编号,托管在前、快照在后),整次启动只传
   一个 `--skill`;同一快照 60 个 Skill 实测由 11,548 字符降为 172 字符,`LAZY_CREATE_FAILED`
   不再由 Skill 数量触发(回归用例:`pi-startsession-cleanup.test.ts` 的
   "folds dozens of host snapshot Skills into one argv-safe skill root")。守卫超限时新增
   `piSpawnArgvOverflowReport`,把总长、超限值与最长的几个参数(带 80 字符前缀)写进 main 日志,
   避免下一次仍只能看到「删项目 Skill」这句误导性文案。① `--append-system-prompt` 文件载体
   仍未做,继续按「超限时的下一步」处理。
   **argv 预算的现行机制（2026-09-29 订正，取代原「战斗角色的 argv 代价」段）**：原段落写
   「`workflow === 'saga2-combat-development-v1'` 的角色，其 `agents-md` / `rule` 仍按改动前内联
   进 `promptText`，因此上面对默认角色算出的余量**不适用于战斗角色**」。**该 workflow 判据已整体
   删除**（`MekaRoleWorkflow` / `roleFile.workflow` / `MekaRuntimeConfig.workflow` 与
   `combatWorkflowPolicy.ts` 都不在仓内），所以**不存在**「某个角色仍内联规范正文」这类例外。
   现在起作用的 argv 预算机制就是 order 65 的**项目参考引用投递**：`agents-md` / `rule` 一律只进
   「作用范围 + 绝对路径 + 描述」清单（段文本构建器 `mekaPrompts.ts:55-73`，清单产出在
   `runtimeConfig.ts:909-921`），正文永不进 `promptText`。落在 `promptText` 上的只剩
   「角色 prompt + `roleDefaults.rules[].text` + `promptFragments`」（`runtimeConfig.ts:801-810`），
   而随包默认角色的 prompt 已压缩为两段厂商中立文本（`shared/meka-projects.ts:168-170`）。
   ⇒ 上面那段算术推演（余量约 **2×**）现在**适用于所有 Meka 角色**，不再有例外；判据与
   「全部是算术推演、未实测」的免责说明照旧。**仍然没有体积安全阀**：角色/项目自己写的长
   `prompt` / `rules` / `promptFragments` 仍有内联通道（`runtimeConfig.ts:801-810`），
   逼近上限时按下面的非 argv 载体优化处理，判据一律以 argv 实测总长为准。

   **取证纪律(2026-09-23 登记):「Pi 是否支持某形态」一律以 pin 的二进制 `--help` 为准。**
   本仓 pin 的 Pi **0.85.1** 发行包(`apps/pi-bin/win32-x64/`,`.version = 0.85.1`)自带
   `apps/pi-bin/win32-x64/docs/**`,而这些文档**滞后于同一个包里的二进制**:
   `apps/pi-bin/win32-x64/docs/usage.md:243-244` 写的是
   `--system-prompt <text>` / `--append-system-prompt <text>`(只暗示纯文本),
   而同一个包的 `pi.exe --help` 写的是 `Append text or file contents to the system prompt`
   (即**也接受文件路径**)。⇒ 任何「Pi 支不支持传文件路径 / 传目录 / 重复 flag」的判断,
   必须以**该包二进制自己的 `--help`** 为准;包内 `docs/**` 只能当参考,不得据它否掉一个
   二进制已经提供的能力。若两者冲突,以二进制为准,并在改动说明里登记该冲突。

### 4.1 包变更与执行终态

- 工具或原生包命令的回执写入队列、`extension_ui_response` 发出，只表示发送，不能据此
  关闭正在消费结果的调用者。包变更仍推进原有 generation 并捕获准确 runtime 实例；
  空闲实例退役，忙碌调用者和同一快照里的兄弟实例保留当前执行，产品终态送达后再退役。
  `runtimeConvergence=deferred` 表示旧快照暂时服务在途工作，不表示新包已经加载。
  provider 已空闲但 Session 尚未消费终态时，待退役实例仍拒绝新 turn；
  仅当前 generation 已由 Host 明确 claim 的 silent-stop continuation 可继续发送。
  调用者的现有 Host lease 必须覆盖兄弟关闭结果汇总及准确收敛回执的 Session 分发；
  不能把回执入队当作已分发。交付等待有界，显式关闭仍可结束旧实例。
  内部退役尚未真正开始关闭时，显式 Agent 切换／关闭可接管关闭原因；一旦开始关闭
  （包括退出未确认而失败），原因固定，不得被迟到操作改写。IM 切换保护继续匹配准确实例与原因。
  Host 已放弃续跑时，即使 turn lease 记账失败，也应按原实例与 generation 释放退役等待；
  记账失败仍不得据此派发后续工作或重放副作用。只有 Host 实际登记续跑的 generation
  才能阻止空闲关闭；远端／无 observer 接管的 silent-stop 不得凭终态自行占有续跑门。
  用户 Stop 发出 abort 后、等待 RPC 回执前即按 generation 撤销 Host 续跑门；
  挂起的 abort 不得阻止已结算工作的待退役 runtime 关闭，迟到返回不得复活旧实例。
  延迟退役的实际关闭若失败，应在该实例的监听器清理前补发 `partial` 与
  `restart-cindy-to-refresh-packages` 恢复回执；不改判此前成功结果，不自动重放工作。
  恢复回执只走 Session 的 `onRuntimeRecovery`，不得进入产品 `onEvent` 正文流；
  Desktop 与 IM 显式订阅，Goal／Learn／Orca 等消费者不逐个追加过滤。
  IM 已在 done 退订时，恢复回执须走独立渠道通知，不能把 post-terminal text fan-out
  当作已交付。通知保留准确实例和包退役发起 generation，渠道发送与送达确认分开；
  不借通知重开已完成 turn。官方 Telegram 复用协商后的 msg.op；旧 hook、Slack／X
  的独立出站缺口及离线／拒收／超时限制见 Telegram 能力台账，不扩大现有 wire 契约。
- 设置页明确要求停用／移除的即时失效路径仍可关闭运行时；Session 必须在清除监听器和
  当前 turn 归属前给未结算工作发明确失败。用户 Stop 则保持取消，不触发重放。
- provider idle、进程退出、事件流结束都不是成功证明。Session 用已有 turn generation／
  control 判断未结算工作，保留缺终态时的有界 watchdog；已送达的成功终态不能被后续退出
  改判成失败，provider continuation claim 也不能被当作最终结束。
- 本机 stdio 的 stdout EOF／关闭／错误或 stdin 错误是明确 RPC 失联，不等同于
  正常长工具静默，也不是进程退出证明。EOF 的写栅栏先于 JSONL reader 的无换行尾帧
  flush 生效，尾帧不得再写响应或启动 Host 包 mutation。在 250ms 退出确认窗口内
  继续读取已写出的 stdout 尾帧；未确认退出且轮次仍未结算时才报 `pi-rpc-disconnected`，
  工具结果保持未知。待开始的新 prompt 不继承上一轮 retry 耗尽的终态判重标记；
  窗口内 Stop 仍登记对应 generation 的取消意图，不向失联管道写 abort。
  已收到的 settled 成功结果、最终正文与用量不改判。管道失联／关闭中的 executor
  即使已送达成功或取消尾帧，也保持 Session 下一轮准入关闭，直到退出或显式 close
  完成；用户跟发与 Host 续跑沿用既有排队／重建流程。此清理栅栏不是 steer 准入：
  steer 在准备前、异步准备后和串行 RPC 边界检查可用性，Host 包 mutation 不得先行。
  已 settled 的不可用 turn 用既有 `NO_ACTIVE_TURN` 路径回到普通排队／重建；仍未结算
  的 turn 保留失联失败，不仅凭断管道宣称已结束。派发准备或串行 RPC 等待后
  若已确定管道不可用且未接受任何工作，按未派发拒绝，不伪报接受结果未知；pending
  轮次标记仅在实际 prompt RPC 边界登记。已完成的 Host 包 mutation 不退回可重放状态。
  复用原退出确认流程退役 root Pi，不重放输入、不重跑构建、不杀后代进程树；
  退出未确认时仍保留进程登记和 runtime 文件。SSH daemon 断链保活语义不变。
  缺 settled 且没有明确失败终态但 RPC 仍通的情况仍走已有有界 watchdog，丢失工具结果不伪造。
  回归见 `pi-long-tool-lifecycle.test.ts`、`transport.test.ts` 与 `rpc-client.test.ts`。
- Pi 的 `Request was aborted` 只在无当前 generation 的 Host Stop 时归入请求断流失败；
  无错误正文的 bare abort 仍保持取消。复用既有错误收口及重试预算，不重放包命令或工具。
  但**整轮零用户可见正文、且不是 Host Stop 的收尾**不得静默收尾。共同条件是
  `finalAssistantText.trim()` 为空、`pendingAssistantError === null`、没有已发出的终态 error，
  且本 turn **没有** Host abort 请求（`isCurrentTurnHostAbortRequested`）；`outcome` 上再分两支：
  `completed`（上游用空正文 assistant 消息正常收尾）**无条件**进入该判定；`cancelled`
  （`stopReason='aborted'` 且非 Host Stop）额外要求本 turn **没有出现过** Host 停止登记
  （`isCurrentTurnHostStopSeen` 为假）。**seen 锁存只收紧 `cancelled`**：它的用途是「不回放用户
  明确停掉的 turn」，该关切只存在于 `cancelled`；套到 `completed` 上会让「abort RPC 报错回滚 +
  上游正常空收尾」这个既有自愈形态退回零输出（无正文、无终态 error、也不补发「继续」）——
  这正是本批第一版实现过的回归，改动时不得重犯。
  两个标记的寿命**刻意不同**：`markPiHostAbortRequested` 与 abort 标记同点写入
  `hostStopSeenGeneration`，而 `rollbackPiHostAbortRequest`（abort RPC 未被接受）**只**回滚 abort
  标记、**不**回滚 seen 锁存——用户确实按下过的 Stop 是既成事实，不能被一次 RPC 失败抹掉，
  否则那次空 `cancelled` 会被补发「继续」重新跑起来。锁存只按代际存活：`agent_start` 的代际前滚
  清掉上一代的锁存、`rollbackPiHostTurnStart` 撤销从未启动代际（`turnGeneration + 1`）的锁存、
  `disposePiTranslateContext` 做会话级清理；这几个清除点各自承重，删掉任何一个都不应让测试变绿。
  `isCurrentTurnHostStopSeen` 是 translator **模块私有**判定（`agents/index.ts` 只导出 `PiAgent`，
  它不属于公开 API）；回归用例一律钉行为（`done.data.silentStop`）而不探这个布尔——锁存未被清理时
  该布尔同样可能为假（旧代际值 ≠ 当前代际），只断言布尔等于凭空给测试以虚假的承重感。
  `stopReason` **是**判定条件，不只是日志字段：`aborted` 决定 `outcome` 落 `cancelled`，
  `length` 落终态 output-limit error；它同时作为诊断写进那条 WARN。
  命中后 translator 在 `done` 上附 `silentStop`，交既有 silent-stop 自愈（补发「继续」；
  额度／熔断耗尽时弹 `silent-stop-exhausted` 终态横幅），而不是补一条裸 error——
  `empty-response` 那类 reason 的自动重试会克隆原文，只对零副作用 turn 安全。
  Host Stop（用户 Stop 与 stall watchdog 共用 `abort()`）及已有正文的收尾仍不附标记，
  `outcome` 也保持各自的 `cancelled` / `completed`。
  **验证现状（2026-09-22）**：`packages/maker-core` 无 `typecheck` script，用
  `npx tsc --noEmit -p packages/maker-core/tsconfig.json`（exit 0）；
  `pi-translator` / `cindyBridgeSource` / `pi-mcp-client` 三文件 145 passed / 4 skipped，
  `pi-mcp-bridge.integration.test.ts`（真 pi 二进制）15 passed。上述锁存与两支判定均有红→绿
  变异证据；`completed + 锁存命中 + 空正文` 这一格此前零覆盖，现已有回归用例。
  **未实机验证**：真实网络断流下「用户一个字都没拿到」的场景未复现。
- Pi 未归类的缺码临时服务故障（如 `Service temporarily unavailable` 或明确的模型
  availability degraded）由 Cindy 的既有有界续跑守卫兜底；结构化状态／错误类别优先，
  不把裸 `unavailable`／`degraded` 当重试依据，不伪造 HTTP 503。已有正文或工具结果时
  发送续跑指令，保留已有结果；用户 Stop 取消待续跑。Pi `auto_retry_end(success=false)`
  已用尽原生预算时保持 `pi-gateway-drop` 终态，不再叠加 Host 重试。本规则不修改受管
  Pi 二进制、版本或原生重试上限；原生分类兼容需由 Pi 上游独立修正。
  重试耗尽即释放运行标记并发布失败收尾与空闲状态，Host Stop 则保留取消结果；
  不依赖可能缺席的 `agent_settled`，不把失败伪装成原生成功。新 `agent_start` 前
  到达的旧终态不重复结算，也不清除下一条已准备消息的逐轮权限策略；队列中的旧
  `done`／空闲状态仍属于旧轮次。Stop 的异步成功回执也只清理发起停止时的策略归属；
  归属从新消息准备发送时建立，不能只比较原生 `agent_start` 代次或策略对象引用。
  回归见 `pi-long-tool-lifecycle.test.ts`、
  `pi-translator.test.ts` 与 `pi-auto-review-dispatch.test.ts`。
- SDK 成功与正文入库／交付分开取证。只见 JSONL 成功但 SQLite 缺正文时，不能自动重跑
  已成功的工作；应沿 RPC → translator → Session → persistence 查丢失边界。
- 工具结果改写按**协议能力**判定，不按引擎名字：只有能把宿主下发的内容交回模型的引擎才
  允许替换（Pi 的 `pi.on('tool_result')` 返回值、Claude Code 的 `updatedToolOutput`）；
  Codex app-server 只有 `accept|decline` 与观察通道，裁决必须显式拒绝而不是半合并或静默
  丢弃（`packages/maker-core/src/agents/shared/tool-lifecycle.ts` 的
  `TOOL_RESULT_REPLACEMENT_ENGINES`）。Claude Code 的替换值必须是该工具的原生输出对象
  （Bash 为 `{stdout,stderr,interrupted,isImage}`），字符串会被原生静默忽略，校验层因此
  显式拒绝非对象形状。
- 超过钩子帧预算的工具结果不随帧传输：Pi 侧把原文写到 agent home 的
  `tool-retention/<token>.txt`（UTF-16LE），宿主只持有句柄并按页读取；页边界不得切开
  UTF-16 代理对，最多 256 条、超出先淘汰最旧并删除文件，会话结束随目录回收。

- 代输入 askpass(2026-10-13):Pi 本机任务的 Agent 进程 env 合入 `runtimeConfig.taskShellEnv`,
  只在 `!remote && !hosted && !reviewMode` 时合入,且按 sessionId 确定(respawn 字节一致)。这只是给
  sudo/ssh/git 提供口令来源,不改 Pi 原生命令、扩展或权限行为;Pi 自身的 bash 工具照常执行,口令由宿主
  核验进程链后写回发起进程。见 [`maker-core-and-agent-behavior.md`](maker-core-and-agent-behavior.md)
  「代输入：任务 shell 环境与工具说明」。

## 5. 已交付(2026-07 里程碑)

- redacted thinking 不再显示为空卡片;PI 会话图标(π);Auto-review 核心 + pi adapter + auto 档;
  PI_OFFLINE / NO_PROXY;`--append-system-prompt`;斜杠转义 + 只读工具凭证收口;成本计量真值;
  权限档四语 i18n + 弹窗正文归一化 + 能力契约测试。
- 自动化安全网:maker-core PI 定向 + 端到端集成(真 pi 二进制 + 真 bridge + 假模型工具调用)
  覆盖安全命令静默执行 / 危险命令升级并 deny 拦截 / 区内写落盘 / 凭证读升级 / 普通读直通 /
  斜杠转义 / models.json 计费透传。
- PR4 项目资源桥(2026-07,已废止):当时只装配 Cindy 明确批准的 Skill，项目 packages/extensions
  不执行。现行口径见 §8：本地根任务用 `--skill` / `--prompt-template` / `--extension` 原地加载
  仓库原路径，不走批准快照；项目 `.pi/extensions` 会进入该会话。项目 packages 仍不自动安装。
  同一条 `--skill` 通道现也承接**宿主冻结的技能快照**（2026-09-22 起，见不变量 8）：本地 root
  任务把快照的每个 `skills/<id>` 作为显式 `--skill` 挂入并排在项目 Skill 之前；远端会话不挂，
  review 会话保持 hermetic。

### SSH 远端能力(2026-08 里程碑,轮 39 补记)

- **形态**:SSH remote 已交付。远端 daemon 唯一形态是 `packages/maker-pi-manager/`
  (TS 单例 Node daemon,NDJSON RPC over unix socket,per-host 常驻);Python per-session
  daemon(`pi-daemon.py`)已完全退役并从仓库移除。新增 `PiTransport` 抽象(本地
  `createPiStdioTransport` / 远端 `createSshPiDaemonTransport` 双实现,PiRpcProcess
  感知不到差异)。
- **关键组件**:`maker-pi-manager`(protocol/codec/server/client/session-registry/bin)、
  `pi-manager-installer.ts`(probe/install/ensure/uninstall)、desktop 侧
  `pi-manager-client.ts` / `pi-remote-transport.ts` / `pi-host.ts` 装配。
- **凭证面**:网关 key/BYOM key 经 SSH 加密通道传远端,落 per-session env-file(0600);
  kill/空闲回收(30min)/daemon 重启(cleanupStaleState)三路径清理。Full Access 下
  bash 可读父进程 env 的已知风险(见上文 §3)同样适用于远端会话 —— 远端会话的
  ask/auto 档同样受限。BYOM key 落远端机器是设计语义(远端 pi 直连 BYOM endpoint),
  用户可见性由 i18n 文案覆盖。
- **受限能力(有意)**:远端会话不支持本地 fork(`forkSdkSession` 抛 remoteFork);
  `/review` 对 SSH 远端会话前置拦截(device-link 同款);无自动重连(用户手动 Retry,
  与 CC/Codex 对齐);版本差 + daemon 活着时 defer 并显示 UpgradeBanner, 用户确认
  后才 kill + 重装(daemon 已死则静默升级磁盘 bundle)。
- **MCPRouter 远端(MCPR)已支持 Pi(2026-10-09)**:MCPRouter 侧新增两条 agent-tunnel mode,
  客户端接缝收在**一个文件** `apps/desktop/src/main/maker-host/pi-mcpr-remote.ts`:
  - **数据面 `mode=pi`**:runtime 把隧道接到 `pi-manager bridge --socket <受管 socket>` 的
    stdio。客户端先在这条隧道上跑 pi-manager **既有 RPC**(`protocol/hello` +
    `pi/ensure(sessionId, cmd, env, envHash)`;启动身份与 SSH 完全同形),ensure 响应之后的字节
    就是该 session 的 pi JSONL —— 所以 **Pi 协议实现与 SSH 共用同一份**
    (`pi-remote-transport.ts` 的 `createPiTransportFromProvider` 核心 + SSH/ MCPR 两个
    `PiByteChannelProvider`)。`packages/maker-pi-manager` **一字未改**(不新增 wire 协议)。
  - **执行面 `mode=exec`**:单连接单次执行,语义等价 SSH 的 `remoteHost.exec`
    (实例容器内、runtime 同一非 root 用户)。Pi 与 Claude 的远端 file ops **原样复用**
    `createRemotePiFileOps` 的那批 bash 脚本(内容仍只经 stdin,不进命令行);客户端
    **不**加路径/命令白名单 —— 真正的边界是容器与用户身份,客户端加白名单既拦不住也偏离
    「只换字节通道」的口径。wire v1 末帧 `{exitCode, signal, durationMs}` 有一个**加性可选**
    字段 `truncated:true`(只在服务端输出触顶其 16 MiB 上限时出现);客户端把它当**失败**
    (`[MCPR_EXEC_TRUNCATED]`),绝不把截断输出当完整数据 —— 一次被截断的 `readFile` 若被当成
    完整文件会静默污染 agentHome / 技能正文,事后极难回溯;末帧的未知字段一律忽略(加性演进基线)。
  - **cwd 归宿主时不写 `cd`（`psb:`，2026-11-26）**：PSB 远程工作区按会话记录里的服务端工作区
    spawn pi，Cindy 手里的 `/psb-remote/<目录>` 是**本机虚拟路径**。`pi/ensure` 的 `cmd` 里拼
    `cd "<虚拟路径>"` 会让 `bash -c` 立即 `exit 1`（表象是 `pi process exited (code=null,
    signal=null)`）。因此 `buildPiLaunchCommand` 接受 `cwd: string | null`：`psb:` 传 `null`
    （不写 `cd`，由宿主的 spawn cwd 决定），SSH / MCPR 保持原语义。判定走能力表
    `remoteSessionHostOwnsCwd`（`maker-host/remote-session-routing.ts`），不在钩子里手写
    `startsWith('psb:')`；回归见 `piRemoteTransport.test.ts` 与 `pi-mcpr-remote.ts` 的注释。
    Codex 侧同一裁决见 `docs/dev-rules/psb-remote-session-transport.md` §2。
  - **`pi/ensure` 的 cwd 契约（2026-11-26 r7，显式化）**：`PiEnsureParams` 新增类型化
    `cwdPolicy: 'host' | 'command' | 'explicit'`（可选 `cwd`，`'explicit'` 时必须给绝对且存在
    的目录，否则 `INVALID_PARAMS` fail-closed，绝不把 pi 静默跑在 `/` 里）。daemon 侧唯一判定
    点是 `resolvePiEnsureChildCwd`（`session-registry.ts`），**不再**由 registry 用进程 cwd /
    启动目录隐式兜底；`spawn` 的 cwd 由它解析结果决定。各 transport 显式传：SSH / MCPR 传
    `'command'`（`cmd` 自带 `cd <绝对路径>`，spawn cwd 与它无关，行为不变），PSB 传 `'host'`
    （daemon 在其**启动工作区**里 spawn，宿主按 PSB 会话记录拉起 daemon）；缺省（旧客户端）
    等价 `'host'`，保持兼容。回归：`packages/maker-pi-manager/src/__tests__/session-registry.test.ts`
    的 cwdPolicy 三态用例。
  - **归因码跟着 transport 走**：`pi-mcpr-remote.ts` 不再固定写 `[MCPR_PI_*]`；改用
    `remoteTransportErrorCode(remoteHostId, code)` —— `psb:` 会话得到 `[PSB_PI_*]`、`mcpr:` 得到
    `[MCPR_PI_*]`、SSH / 本地得到中性的 `[REMOTE_PI_*]`，文案只描述「远端没有暴露该运行时 /
    能力」。PSB 会话上冒 `[MCPR_*]` 会把运维指向错误系统（审查 r7 P2）。
  - **二进制路径**:runtime 自己物化 pi。客户端解析顺序 =
    `CINDY_PI_AGENT_BIN`(runtime 注入,零协议新增)→ 实例 PATH 上的 `pi` → 与 SSH 安装布局
    同约定的 `$HOME/.xdt-server/v1/pi/pi`;三者都不可执行才抛
    `[<TAG>_PI_BINARY_MISSING]`（`<TAG>` 随 transport，见上条；不静默回落本机路径）。
  - **有意不投影的 Cindy 能力**(都是「该 transport 没有对应通道」,不是新增拒绝):
    ① 控制端 in-process MCP bridge(ghost / cindy_memory / orca / 电脑驱动等)——
    agent-tunnel 只有正向字节流,没有 `-R` 反向转发(Claude 走的是 cc-mgr 自己的
    capability MCP 回呼);用户显式配置的**外部 HTTP / Streamable HTTP MCP 仍直连可用**。
    ② `Agent 流量走本地 Proxy` 的 `tunnel` 模式 —— `getRemotePiAgentProxyEnv` 在 `mcpr:` 上
    返回 `null`(不注入代理 env),与 Claude 的 MCPR 分支同口径。
  - **Provider / 凭证语义沿用 SSH**(2026-10-09 裁决):Pi 在 MCPR 上**不**新增「远端不得用 X
    供应商」的门禁,也不把本机 OAuth/keychain 搬到实例。跑在实例容器里的 pi 若拿不到只存在于
    控制端的凭证(本机 loopback 代理 / keychain),表现是**普通的连接/鉴权失败**,不是新的
    类型化拒绝(与 §3.1 的红线一致)。
  - **渲染层**:MCPR 位置**不再**收窄引擎面 —— 曾经的 `renderer/lib/mcprEngineSurface.ts`
    纯函数与它的两个消费点(`NewMakerDraftRoute` 的 `effectiveAvailableVendors` /
    `ChatInput` 的 `unifiedAgents`)、以及 `MCPR_AGENT_UNSUPPORTED` 这个 IPC 码与 5 语言文案
    一并删除(不再可达的键不留死键)。
  - **Orca Worker(2026-10-30)**:`create_worker` 的 `mcpr:` 目标同样不再按引擎收窄 ——
    `maker-ipc/mekaWorkerTarget.ts` 的 `MCPR_WORKER_AGENTS` 含 `pi`。此前
    `agent: 'pi'` + `remoteHostId: 'mcpr:<id>'` 会被入口直接以
    `INVALID_PARAMS: MCPRouter Workers support Claude Code and Codex only` 拒绝,而 Pi 的
    MCPR 会话本身早已可用(见本节上一条):那条闸是 Claude→Codex 逐引擎放开时的历史残留,
    不是 transport 能力差异。代价与上面「有意不投影」同源 —— Pi 远端 Worker **没有**
    `orca_worker_bridge`,手动 `send_to_lead` 不可用,回报靠 Host 侧 auto-bridge;SAGA2 战斗
    服务器只读核查链仍只映射 Claude/Codex(`workerAgentForInstance`),Pi 不进入自动选路。
    **回报契约(2026-11-02 修正)**:既然这条 transport 上永远没有桥接工具,worker 系统提示
    就不能再要求 `send_to_lead` —— 之前它按显式桥接写,worker 会白花一轮去找不存在的工具。
    `applyOrcaInstructions` 现在按**传输能力**选 `reportDelivery`:
    `agentKind === 'pi' && remoteHostId.startsWith('mcpr:')` ⇒ `auto-bridge`(提示词明确
    "NO Orca bridge tools",要求把最终结果写成答复、由宿主自动转给 Lead),其余一律保持
    `explicit-bridge`。判定函数 `orcaWorkerReportDeliveryForSession` 与回归用例在
    `maker-ipc/__tests__/orcaSessionStartOptions.test.ts`;`create_worker` 描述同步提示
    "远端 Pi worker 无法中途反问,派单时把验收标准一次写清"。
  - 回归:`apps/desktop/src/main/maker-host/__tests__/` 的 `mcprPiTransport.test.ts`
    (8 个钩子在 `mcpr:` 上零次触碰 pool + 走隧道实现 + 源码级分类不变量)、
    `piMcprRemote.test.ts`(接缝:file ops 复用 / ensure 形状 / envHash 确定性 / 前缀字节交接)、
    `mcprExec.test.ts`(`mode=exec` 冻结帧形状)、`mcprRemoteFileOps.test.ts`(Claude 侧)。
    **未验证**:需要 MCPRouter 侧部署 `mode=pi` / `mode=exec` 并装有 pi 运行时资产的实例才能
    做端到端验证(见「上线清单」的「MCPR 上的 Pi」条目)。

### 本机会话空闲回收(2026-10，2026-11 补齐伙伴与自动化)

- **动机**：`pi --mode rpc` 每个约 150~300MB，普通会话此前只有退出应用/切换 Agent
  才回收（Orca 工人另有 `workerIdleReleaseMinutes`，默认关闭），长时间使用进程与内存
  持续累积（upstream #5830）。
- **实现**：`apps/desktop/src/main/maker-ipc/piIdleReleaseWatcher.ts`（30min TTL /
  5min 扫描）。候选取本机桌面普通任务、插件、伙伴及自动化来源、无 Orca 角色、非远程的 Pi 会话；
  插件、伙伴及自动化包含隐藏任务，其余隐藏任务仍排除
  （归档也纳入——归档不会关运行时）；释放前在发送锁内复查回合/后台任务/silent-stop
  续跑/自动续跑/排队输入，并重读最新活动时间复核阈值；有未答异步问题时保留运行时，
  避免关闭使问题失效。最后由
  Maker 的 `closeSessionIfCurrent(..., 'runtime-refresh', { onlyIfIdle: true })` 在既有
  rehydrate 抑制窗口内调用 `Session.closeIfIdle()`，保留暂存附件、工作区和输入边界。
  `closeIfIdle()` 做同步的检查+关闭预约——它同时拒绝关闭宿主独占 RPC 操作
  （手动压缩 / rewind / 切模）在途的会话（pi 侧由 `runExclusivePiRpc` 计数，
  见 `hasPendingHostOperation`）。
- **重建语义**：释放不影响会话数据；下一次发送走既有 lazy create-session，resume 自
  `sdk_session_id`，与冷启动一致。闲置后首次发送因此可能多等一次冷启动。
  伙伴的 canonical link、产品任务和完整历史保持不变，不因闲置换窗或新建主任务。
- **回归**：`apps/desktop/src/main/maker-ipc/__tests__/piIdleReleaseWatcher.test.ts`。

## 6. 上线门禁

- [x] **平台分发**:pin 已升级到 Pi `v0.84.3`，darwin arm64/x64、linux arm64/x64、
      win32 arm64/x64 六份官方资产都进入 digest pin；下载器兼容 Unix `pi/` 嵌套包与
      Windows 根目录平铺 zip。当前 Mac 已完成六资产 SHA-256 下载验收；非本机 OS 的
      最终启动 smoke 仍由对应发布 runner 执行。2026-08 起 pi 与 cc/codex 一样只走
      CDN 运行时分发链(`agent-binaries` + splash prepare):CDN manifest 的可选 `pi`
      字段指向整包 tar.gz(归档根即完整目录分发,SHA256 为 tar.gz 的),启动时按
      manifest 版本下载到 `userData/pi/<version>/` 并清理更旧版本。用户通过 About／受管
      命令选择版本后，`pi/selected.json` 的显式选择优先于 manifest 版本与高版本残留；
      该路径不清理旧目录。没有显式选择时，常规 prepare 会先对所有带
      `.verified` 的本地候选执行有界 `--version` 探针，真实 semver 不低于 manifest 时直接
      保留该安装（包括原地自更新后目录名仍旧的情况），不下载也不清理。只有 manifest
      版本更高，或探针没有得到可用候选时，才沿用原 CDN 安装流程。正式安装包不内置 Pi；
      未安装且无法下载时**不阻塞启动**，本次不注册 Pi，但其它本地功能仍可用。
      **离线启动（2026-11-11 用户确认）**：启动使用 `prepare(..., { localOnly: true })`，
      不以 CDN 可达作为已安装 Pi 的使用条件。显式选择先由内核管理器验证；未选择时
      复用带 `.verified` 且通过版本探针的本地安装，也可采用已下载并验证的更新。
      `pi-host.resolvePiBinaryPath` 仍只读本次准备成功回填的 `getReadyBinaryPath('pi')`，
      不直接绕到 `getCachedBinaryStatus`。选定版本缺失或损坏时不偷偷换成更高残留版本。
      常规安装与更新仍走原 manifest 验证链；本地启动语义覆盖原先“离线不注册 Pi”的裁决。
      回归见 `agent-binaries/__tests__/startup-policy.test.ts` 的本地发现与显式选择用例。
      离线可用还要求运行环境本身完整：发行验收不能只跑 `--version`，需在无外部
      `node_modules` 的干净 Windows 环境启动 RPC，加载使用 `typebox` 的 TypeScript
      扩展并注册工具，检查 `jiti` / Babel 转换器等随包依赖。此验收不需要调用云端模型；
      修改安装包或关闭 Electron ASAR 完整性校验不属于正式修复路径。
      发布入口：**Cindy Meka 桌面渠道**的 pi 段由本仓发布链路发布（`pi-host` / `agent-binaries`
      的消费端不变）：`apps/desktop/scripts/ci/runtime-release.mjs` 的 `PI_DIR_DIST_DEFINITION`
      从 `tools/pi/latest.json` 直链下载上游归档 → 按 pin sha256 校验 → 归一布局 → 补主题 →
      确定性 tar.gz → `pi/<ver>/<platform>/pi.dist.tar.gz` + manifest `pi` 段。上游 Cindy 渠道的
      二进制发布仍走 cindy 同级目录的独立工程 `cindy-binary-release`
      (`pnpm release:pi -- --region cn|global`)。本仓另外保留版本 pin 与暂存
      (`pnpm update:pi` / `install:pi`)。
      **回归红线**：`pi` 段是 packaged 用户拿到 Pi 的**唯一**途径（安装包不内置、客户端无本地回退），
      漏发就等于 Pi agent 在正式包里不存在。验证方式：装包后日志出现
      `pi agent enabled { binaryPath: ... }`（而不是 `pi runtime not ready: asset_missing`），
      且 `maker:get-capabilities` 回报三个 agent（含 `pi`）；清单与语义检查见
      `meka-whitelist-verification.md`。历史事实：0.0.21 / 0.0.22 两个正式包都因漏发该段而
      Pi agent 不可用（表现为只在 pi 路由上默认开启的模型集体消失）。
- [x] **协议/模型兼容自动矩阵**:Anthropic Messages、OpenAI Responses、OpenAI Chat 三种
      Pi 原生 BYOM 映射均有契约测试；真实 Pi + fake gateway 覆盖 thinking/tool streaming、
      MCP bridge、redacted/usage 翻译，ChatGPT 订阅已做真实请求与 cacheRead 验收。发布账号的
      每个真实模型(chatgpt/、xai/、glm、deepseek、kimi…)仍建议在 release candidate 上
      anthropic-compat 下至少跑一轮**带工具调用**的回合,逐个确认 thinking 格式 / tool
      streaming / redacted thinking 正确；这是额度/账号发布 smoke，不再是功能缺口。
- [x] **compaction**:启动显式开启 Pi 原生 auto-compaction；threshold／overflow 压缩及续接由 Pi
      负责，Cindy 只投影事件并在本机确定性失败后换窗。手动 compact、boundary/usage 翻译、
      compaction digest 写入与缓存命中仍有测试。
- [x] **无人值守**:scheduler 对 `agentKind=pi` 使用 Pi 默认模型与
      `bypassPermissions` 的契约测试已补；Pi bridge 的 auto allow/deny 也用真二进制覆盖。
- [x] **resume 边界**:已用 Pi v0.82.1 真二进制创建 JSONL，再由 v0.83.0 恢复；
      invalid resume 在适配层先校验文件存在并遵守 CAS，precise rewind/fork 后 resume 有真二进制测试。
- [x] **prompt cache**:Pi 子进程默认注入 `PI_CACHE_RETENTION=long`；明确拒收该可选字段的
      provider 由 compat 自愈学习并关掉该字段(见下条)。已用 ChatGPT 订阅实例确认 `cacheRead`
      命中会端到端落库与展示。
- [x] **provider compat 自愈**：缓存字段恢复中，Chat Completions / Responses 的最终请求实际含
      `prompt_cache_key` 或 `prompt_cache_retention`，且收到可靠的 HTTP 400 时，原生请求
      wrapper 可只移除这两个字段对照一次。明确拒收缓存字段与未知原因的可靠 400 均可进入；
      明确的鉴权、限流、上下文、模型、缺必填、类型或其他字段错误不试，不追逐厂商名单。
      对照前再次核对最终请求体与认证/路由身份，除两个缓存字段外必须相同；输入尚无
      文字/思考/工具调用或执行，未取消、未切路由且仍属于原输入，才允许对照。
      缓存恢复与下述 strict 恢复共用同一输入的一次对照预算；第二次仍失败就返回错误，
      不重复用户输入或工具副作用，也不串联两种试探。
      **成功完成生成后才学习**，仅 HTTP 200、断流或取消均不学习；明确拒收记为
      `explicit`、有效期 **7 天**，未知原因记为 `opaque`、有效期 **24 小时**。
      成功对照不是因果证明，未知原因记录只是精确线路的短期性能提示，不是永久能力判定。
      缓存学习记录位于执行端的 `pi-native-compat-overrides.json`，键为 JSON 数组
      `[连接 ID, wire 模型 ID, SHA256(协议 + 真实端点)]`，端点包含路径、端口、查询参数；
      不保存原始 URL、凭证或错误正文，身份不完整不学习，连接/端点/协议变化不复用。
      旧无期限记录按原文件 mtime 固定给予 7 天期限，写其他线路不续期；无端点旧记录不套用。
      损坏文件保留原样，不把其内容当作已学习或已应用的依据。Pi 与 Desktop 遵循同一普通
      advisory `.lock` /
      reclaim gate 协议，持锁后重读、合并，再原子替换，拿锁有界等待。原生 wrapper 写盘
      失败时保留内存提示，不撤销成功响应，后续输入可重试持久化。释放失败有界退避重试，
      耗尽后记住自己拥有的
      nonce，在后续输入/写入补释放；每次删除前核对 nonce，不误删后继锁。该协议不替代安全锁。
      普通 provider 仅包装 Pi runtime 的 `prepareRequest` 结果，不重新注册或恢复原 provider；
      原认证、headers、模型定义、serializer 和后来替换/移除的注册保持原生行为。
      正常输入或已确认 followUp **真正开始**时才建立预算；排队接受立即使旧试探失效，
      不等于新输入开始。来源确认复用原生队列与宿主/runner 私有 RPC，不产生审批或用户转录；
      来源不明保守不开放试探，原生执行照常进行。steer、工具续轮和原生重试不补预算。
      整条输入冻结有效学习记录和线路规则，工具续轮跨 TTL 不重新带回字段；下一独立输入
      或已确认 followUp 才重新检查到期，无后台探测，不新增用户开关。
      原生 wrapper 已处理的错误不再叠加 Desktop 第三次重放。旧 registry 保留不接管
      provider 的 `before_provider_request` hook，按精确线路应用有效记录，并保留既有
      Desktop 显式拒收恢复：核对已应用快照、原生 user entry 与输入/实例身份后，才允许
      原生分支重试一次；不能确认就保留原错误，不追加输入，不停用旧运行时能力。
      SSH 使用执行端独立记录，不消费本地 Desktop 的记录；原生子代理保留有界恢复，
      不将子错误归给父任务学习/重放。子代理恢复和模型刷新时，模型与线路规则保持同代；
      旧快照缺规则不借历史规则，刷新失败回滚模型/设置和规则文件。设备互联/手机控制
      同一执行端路径，不重启应用、连接或其他任务。
      **strict 工具混用恢复**仅适用于 `api === 'openai-completions'`、
      `compat.supportsStrictMode === true`，且最终函数工具实际同时含 `strict: true` 与
      非 strict 声明的请求。尚无同身份提示时，首个请求保留原声明；只有生成开始前收到可靠 HTTP 400，且 JSON
      错误的 `message` 精确为 `Cannot use strict tool with non-strict tool in the same request`，
      `param` 未指定、为空或为 `tools`，才允许使用上述共享预算移除函数工具的 `strict` 标志
      对照一次。对照前请求体及认证/路由身份须保持不变；任何已开始的响应事件、输出、
      工具动作、取消、插话或输入/线路切换均不开放重放。工具、schema、动态参数及其它请求
      字段保留，缓存字段仅沿用该输入已经生效的缓存规则；其它 strict 能力及模型默认值不变。
      strict 对照成功完成生成（`stop` 或 `toolUse`）后才记忆，失败、断流或取消不学习。
      对照若遇到可重试的 502 等错误，同一输入内保留已确认的 strict-free 投影供 Pi 原生
      重试使用，仍核对完整请求体与身份、输入有效且尚无响应进度；不增加或重置重试预算。
      该输入临时标记不跨输入复用；只有后续原生尝试成功完成生成后，才升级为进程内提示。
      提示只存在于当前包装器进程内，最多 **128** 条，满时淘汰最早加入项；不写入上述缓存
      记录、不设缓存 TTL、不跨进程复用。键包含精确缓存线路键及请求身份摘要，隔离连接、
      wire 模型、完整端点、协议、provider、认证和模型/请求 headers；凭证仅参与内存摘要。
      后续只有相同身份、仍明确启用 strict 且工具实际混用时才应用提示。行为回归见
      [`cache-recovery.test.ts`](../../packages/maker-core/src/agents/pi/__tests__/cache-recovery.test.ts)
      及下列真实 Pi 集成测试；合成端点覆盖不代表报告者原网关与完整工具集合已验收。
      实现见 [`cache-recovery-source.ts`](../../packages/maker-core/src/agents/pi/cache-recovery-source.ts)、
      [`native-provider-adapter-source.ts`](../../packages/maker-core/src/agents/pi/native-provider-adapter-source.ts)；
      真实 Pi 回归见 [`cache-compatibility.integration.test.ts`](../../packages/maker-core/src/agents/pi/__tests__/cache-compatibility.integration.test.ts)，
      并发/失败语义见 [`pi-native-compat-overrides-store.test.ts`](../../apps/desktop/src/main/maker-host/__tests__/pi-native-compat-overrides-store.test.ts)。
- [ ] **MCPRouter 上的 Pi（`mode=pi` + `mode=exec`，2026-10-09）**：客户端侧已全量落地
      （隧道接缝、8 个远端钩子、渲染层引擎面、回归测试、文档），**端到端未验证**：
      - **未验证 + 原因**：本机没有已部署 `mode=pi` / `mode=exec` 且装有 pi 运行时资产的
        MCPRouter 实例，无法启动真实会话。跨仓依赖：MCPRouter 侧实现两种 mode（数据面接到
        `pi-manager bridge --socket <受管 socket>` 的 stdio；执行面按冻结帧形状执行
        `bash -c`）并从 CDN `pi` 段物化 pi 运行时。
      - **落地后必须跑的上线判据**（四条，缺一条不算通过）：
        ① 新建 MCPR 位置 + Pi 引擎任务能启动（日志无 `LAZY_CREATE_FAILED`、
        `remote SSH host … not found in pool`、`[MCPR_PI_BINARY_MISSING]`）；
        ② 首次发送能落正文与工具调用；`CINDY_PI_PERMISSION_FILE` 档位切换在实例内生效
        （Ask 档危险命令必须弹卡 —— 这是**安全面**判据，不是体验判据）；
        ③ 远端 `models.json` / `settings.json` / `cindy-bridge` 扩展确实写在实例内
        （`mode=exec` 读回，或让模型 `bash` 读一次），模型切换与压缩预算改写生效；
        ④ 用户显式配置的外部 HTTP MCP 仍可用，且**不**出现指向实例自身 loopback 的
        连接尝试（in-process bridge 已跳过）。
      - **未验证的已知边界**：① 不投影控制端 in-process MCP bridge（ghost / cindy_memory /
        orca 等在该 transport 上不可用）；② `Agent 流量走本地 Proxy` 不生效（无反向转发）；
        ③ 实例内 pi 拿不到只存在于控制端的凭证时表现为普通连接/鉴权失败（不是新拒绝）。

## 7. 上线后路线图(已与 Chris 对齐)

项目 trust 的输入/输出契约见 [`pi-project-trust.md`](pi-project-trust.md)。PR4 已按该契约
收缩为 skills-only 显式装配；它不授权 `--approve`、trust.json、项目原始 settings 或用户
Pi home 复用。settings/packages/extensions 仍属于后续独立安全评审范围。

> 续做指南(每项怎么接着做 + file:line 锚点 + 坑)见 `docs/dev-rules/pi-remaining-work.md`。

- ✅ **HTML 导出**(已交付):`export_html` RPC 全链路仍在。会话头部 overflow 菜单入口暂隐
  (Pi 专属项先不进 `···`)。见 `Capabilities.sessionHtmlExport` /
  `Session.exportSessionHtml` / `MAKER_INVOKE.EXPORT_SESSION_HTML`。
- ✅ **手动压缩**(已交付):`compact` RPC 全链路仍在。头部 overflow 菜单入口暂隐;对话区
  context ring 仍可点按压缩。良性「nothing to compact / too small」→ `noop`(不报失败)。
  见 `Capabilities.manualCompact` / `Session.compactSession` / `MAKER_INVOKE.COMPACT_SESSION`。
  注:pi 斜杠转义后用户无法手输 `/compact`,context ring 是当前 Pi 会话手动压缩入口。
- ✅ **subagent 接 pi 轻量引擎**(已交付):Orca worker 可选 `pi` 引擎。核心链路(MCP
  schema / worker 创建服务 / 默认模型 claude-sonnet-4-6 / PiAgent 注册)本已按 AgentKind
  接通;本次补齐 UI(CreateWorkerPopover / composer「+」菜单协同项 / draft 映射)、两个
  main IPC coercion(WORKER_CREATE / SESSION_ENABLE_ORCA)、worker 展示(π 而非 Claude 脸)。
  注:pi 二进制缺失时 buildPiAgent 返回 null,pi 不进 agents map,建 pi worker 会抛错。
- ✅ **压缩即记忆**(已交付):新增 `digest` 记忆类型(与 curated 解耦)。pi `compaction_end`
  带 `result.summary` 时经 `deps.makerMemory.write` 写 digest —— 进 FTS 可 `memory_search`,
  但排除出 MEMORY.md / system prompt / LLM 的 memory_write 工具,**不污染 curated 记忆**。
  gate 同 CC(makerMemoryEnabled + manager),fire-and-forget。见 `memory/types.ts`
  (MEMORY_TYPES / CURATED_MEMORY_TYPES)、`memory/storage.ts rebuildIndex`、`pi/index.ts`
  writeCompactionDigest。
- ✅ **BYOM / 本地模型**(已交付):自定义/本地模型走 pi 原生 provider 块直连,不过 compat 代理。
  链路:ProviderConnectionDialog 连接设置(模型能力来自统一目录)→ custom-provider-store(pi runtime)→
  user-provider 派生 → pi-host `resolvePiNativeProviders` → PiAgent writeModelsJson 原生块 +
  provider 感知 setModel。真二进制测试证明直连原生端点、网关零请求。
- ✅ **统一会话树**(已交付):Cindy session fork 与 Pi append-only entry tree 的后端/
  对话框实现仍在。**桌面头部 overflow 的「任务分支」入口已在本轮上游同步中有意移除**
  (上游 `cd0574251f`,2026-09-23「统一任务菜单并收起共享入口」):
  `SessionContentHeader.tsx` 现在统一渲染 `SessionTaskMenu`(侧栏 `SessionItem` / `SessionCard`
  与头部共用同一实现),上游门禁
  `apps/desktop/src/renderer/__tests__/sessionHeaderMenuParity.test.ts` 显式断言四处菜单源码
  都**不含** `sessionBranches`;`SessionBranchTreeDialog.tsx` 与其单测仍在仓内(树组件与切换
  能力保留),但**已无渲染点**——不要再按「只在存在 Cindy 分叉家族时显示」理解它,那是已被删除
  的旧行为。**这只是 Cindy 侧 GUI 入口的删除,不涉及 Pi 原生能力**:append-only entry tree、
  原生分支切换与 device-link / mobile transport 契约照旧开放,红线(见 §3.1「Pi 上游 GUI 非退化
  红线」)不受影响,也不得借这次删除收紧它。手机版同样暂隐该入口
  (`PiSessionTreeSheet.tsx` 目前只被自己的单测引用,`SessionMenuSheet.tsx` 里已无入口),
  保留树组件与 transport 能力。支持原生分支切换、可选分支摘要、选中 user entry 回填原 prompt、
  SQLite 可见时间线原子重投影与上下文 usage 恢复;device-link / mobile transport
  contract 同步开放。切换不回滚工作区文件。
