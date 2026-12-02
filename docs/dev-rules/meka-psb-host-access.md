# Meka：PSB 宿主接入

## 职责划分

Desktop 主进程拥有 PSB 部署选择、Connection 身份与凭证、请求超时、取消和日志脱敏。
业务按提交台账、远程工作区、模型供应和会话名单分开维护接口、参数、返回值及失败策略；
不能为了借用 HTTP 或鉴权而引用另一个业务。保持既有正式／联调地址开关与 audience，
不添加一个可由调用者选择任意地址或身份的 PSB 代理。模型供应返回的 Sub2API 凭证
和 PSB Connection JWT 是两条独立边界，跨边界不得转发。

模型供应和名单维护自己的固定操作；提交插件的 `mekaPsbPluginAccess` 只复用低层身份快照、
Connection 取令牌、Bearer HTTP 与限量 JSON 读取。远程工作区仍走既有 HTTP／隧道装配；
不改变会话、隧道、串流、Device Link 或 PSB 服务端协议。

## 插件迁移边界

### 第一批（只读）

| 操作 | 固定请求 | 插件调用点 |
| --- | --- | --- |
| `submissions.capabilities` | `GET /api/submissions/capabilities` | `capabilities`、`environment_check` |
| `submissions.detail` | `GET /api/submissions/<JiraKey>` | `get`、`reviewer_candidates` 的历史增强 |

路径参数只能是至多 64 个字符的大写 Jira key。Desktop 逻辑页复用已有 `cindy.request`
管子，不开放给面板或随包 Node；宿主用发送源查物理实例，要求当前启用、批准且现有
Connection resolver 认定逻辑身份为 Meka 提交、允许当前部署、允许当前组织 membership。
逻辑身份以 Connection audience（`<orgSlug>:meka-submit`）为准；Meka 开发渠道安装采用的
`pluginSlug` 是物理 runtime id（`meka-dev-<pluginId>-<8hex>`），不得用它与 `meka-submit`
比较来判否，否则开发安装会被一律拒绝。
每单还要求同一物理实例的在途本机模型调用，或由真实卡片派发器绑定到原卡及衍生卡的
60 秒凭据；仅重开卡片更新窗口不会产生凭据。安装、账号或调用归属失效后不交付结果。
插件不能选 URL、方法、路径、身份、audience、请求头或令牌，也不能调模型凭证接口。
旧插件网络槽即使命中正式或联调 PSB 的主机批准，也不能请求模型领钥端点；
宿主在首跳及重定向逐跳检查，阻断后不注入该跳凭证、不派发。此保留端点不改变
现有插件包、批准记录或工单读写路由。

部署仍由启动期 `CINDY_MEKA_PSB_HOST` 白名单决定，audience 仍为
`<orgSlug>:meka-submit`。同一请求最多 30 秒，不跟随重定向或自动重发；401 只失效现有
令牌缓存。成功 JSON 限量（能力 32 KiB、详情 1 MiB）且验证信封与最小业务形状；
上游错误最多返回 HTTP 状态及白名单错误码，不返回原始消息、详情、响应头或凭证。

新宿主在插件逻辑页的 `app-context` 信封声明 `mekaPsbPluginReads: 1`。只有成功识别既有
上下文格式、且发现该字段不存在，插件才在派发前选已批准的直连。未知版本、上下文失败、
宿主拒绝、超时或结果不明一律不直连重发；历史增强失败仍显示原目录候选并附 `historyError`。
存量插件原 `network` 批准保持可用，不需要重新授权。

## Meka 会话提示词（2026-12-01 新增，只读）

固定操作：`GET /api/meka/session-prompts`，**只带一个可选参数 `workspaceType`**：
`local`（本地 Meka 会话）/ `remote`（PSB 远程工作区会话）/ **不传 = 不区分**（其它远端 transport
的将来分支）。项目维度不传、PSB 侧也没有项目维度了：0.1.148 起该配置是**部署级单条** + 适用
工作区类型（页面在 0.1.149 改名「提示词注入」，URL/API 不变）；0.1.150 起 `workspaceType` 是
真实过滤值（非法值才 400，Cindy 只发 `local`/`remote`/不传）。它与 `/api/cindy/remote/**` 是两回事：路径在 `/api/meka/**` 命名空间，
所以**不能**复用 `resolvePsbUrl`（那条只允许 `/api/cindy/remote/`），URL 由
`new URL('/api/meka/session-prompts', resolvePsbEndpoint().origin)` 拼；base 与模型供应 /
过滤共用同一站点根与同一个 `CINDY_MEKA_PSB_HOST` 开关，不新增开关、不新增 audience。

- **消费者**：Meka 注入层（`meka-injection/mekaSessionPromptSource.ts`），只在
  **Meka 助理会话 / PSB 远程工作区会话的首次启动**调用一次（本地 `/clear`、切引擎、PSB
  会话透明重建后的再次启动会重新判为首次；worker / fork 不调用）。
- **客户端模块**：`meka-psb/mekaPsbSessionPrompts.ts` + `maker-host/meka-session-prompts.desktop.ts`；
  复用 `mekaPsbModelAccess.ts` 的身份快照、Connection JWT、Bearer HTTP、有界 JSON 读取。
- **边界**：**2s 是这次读取的总等待上限（含取 Connection 令牌）**——签发不可取消、请求到点
  会被 abort，到点即返回「没有提示词」并由后台自行收尾，绝不把会话创建阻塞在签发链路的
  15s 级超时上；响应 512 KiB、条目 ≤ 200、单条正文 ≤ 20,000（PSB 校验上限）。400 / 401 /
  403 / 404 / 5xx / 畸形 / 空 → **一律视为「没有提示词」**，不重试、不重放、不阻断会话启动；
  401 只失效现有 token 缓存（与模型领钥同口径；模型过滤读口 401 不失效缓存）。
- **响应校验**：结构错误（信封、`prompts` 形状、条目类型、`id` 非正整数、字段超长、控制字符 /
  C1 / 双向控制符 / Unicode 行分隔符、带换行的标题、正文/标题反射本次 Bearer token）⇒
  **整包丢弃**；只有空白正文的单条 ⇒ 跳过该条（单条脏数据不让整个功能失效）。注入层还会把
  正文与标题里的**平台 marker token**（含闭合形式、大小写 / 全角括号 / 内部空白变体）删掉并
  保留其余文本——只挡朴素伪造，不是语义注入防线。
- **前向兼容**：PSB 0.1.147 起行内 `workspace` / `workspaceType` 可为 `null`、并带
  `createdAt` / `updatedAt`；客户端忽略范围字段与时间戳，只读 `id` / `title` / `content`。
- **出网**：沿用 `/api/meka/**` 既有两条业务（模型供应 / 过滤）的 `globalThis.fetch`
  （不走 `outboundFetch` 系统代理）；这是既有不一致，未在本批改动。
- **验证**：`meka-psb/__tests__/mekaPsbSessionPrompts.test.ts`（13 例：`workspaceType` 三态与
  脏值白名单 / Bearer / 空 / 400 与畸形 fail-open / 401 只失效精确 audience 且不重放 /
  身份未就绪零请求 / **2s 总等待上限（含取令牌）** / 请求在途换账号丢弃结果 / 控制字符与换行
  标题与 token 反射拒绝）+ 注入层 `PSB session prompt segment (order 75)` 组（13 例）。
  **未验证**：真实 PSB 的 200（需 PSB 侧参数改动上线）、真实 Cindy JWT、企业代理网络。

### 仍走既有插件网络通道

`auth_me`、`list`、`timeline`、`jira_issues`（包括带精确关键词的 Jira 搜索）、
`reviewer_candidates` 的目录部分（`GET /api/people?discipline=program`）、
`search_p4` 与 `settings_get`。所有现有写操作（`ensure`、`refresh`、
`refresh_artifact`、`scan_commits`、`link_p4`、`register_artifact`、`link_gitlab`、
`discover`）保留原授权、重试与登记约束，不通过新入口。

### 验证

- Unit：`meka-psb/__tests__/mekaPsbPluginAccess.test.ts`（14 例）生产 handler 验证固定走向、
  伪造调用、换号、卡片过期及恶意或畸形响应；dev 渠道物理 `pluginSlug` + 逻辑 audience 可通过、
  audience／membership 不匹配拒绝，及固定 `GET /api/submissions/...` 路径的 origin／pathname
  断言均有覆盖。最小反例是合法调用加入原本可由插件指定的请求头或跨账号签发，
  旧网络槽测试不覆盖新宿主路由。单跑 2.18 秒（Vitest 统计）。
- 插件 VM unit：`meka-submit.host.test.ts` 从真实打包入口验证 `get`、能力探针、
  评审人历史与直连分支；最小反例是已声明能力的宿主拒绝后仍回落，旧测试只模拟直连。
  四个插件测试文件合计 255 例，Vitest 统计 2.65 秒。
- Unit：`networkSlot.test.ts` 经真实通用代理 handler 验证已批准的 PSB 插件不能
  直接访问领钥端点，也不能从已有工单路由重定向到它；旧覆盖只验证改写后仍能访问
  普通 PSB 路由。最小反例是市场插件直接向 PSB 提交领取请求。单跑 2.73 秒（Vitest）。
- 当前只用合成 PSB 和 host；未安装、未请求生产／联调、未操作真实登记。
