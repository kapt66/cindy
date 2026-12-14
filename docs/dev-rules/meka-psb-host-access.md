# Meka：PSB 宿主接入

## 职责划分

Desktop 主进程拥有 PSB 部署选择、Connection 身份与凭证、请求超时、取消和日志脱敏。
业务按远程工作区、模型供应和会话名单分开维护接口、参数、返回值及失败策略；
不能为了借用 HTTP 或鉴权而引用另一个业务。保持既有正式／联调地址开关与 audience，
不添加一个可由调用者选择任意地址或身份的 PSB 代理。模型供应返回的 Sub2API 凭证
和 PSB Connection JWT 是两条独立边界，跨边界不得转发。

旧插件网络槽即使命中正式或联调 PSB 的主机批准，也不能请求模型领钥端点；
宿主在首跳及重定向逐跳检查，阻断后不注入该跳凭证、不派发。此保留端点不改变
现有插件包、批准记录或工单读写路由。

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

- Unit：`networkSlot.test.ts` 经真实通用代理 handler 验证已批准的 PSB 插件不能
  直接访问领钥端点，也不能从已有工单路由重定向到它；旧覆盖只验证改写后仍能访问
  普通 PSB 路由。最小反例是市场插件直接向 PSB 提交领取请求。单跑 2.73 秒（Vitest）。
- 当前只用合成 PSB 和 host；未安装、未请求生产／联调、未操作真实登记。

## 提审错误与本机执行记录

提审客户端使用 `StructuredSubmitError` 传递阶段、错误来源、根因和建议动作。P4、Swarm、
MCPRouter 与 PSB 返回的诊断字段经凭证脱敏后进入本机界面和回执。共享提审额外遮盖宿主本机路径。

`createMekaSubmitRunCore(db)` 使用现有 `meka_submit_runs` 表。当前任务的活跃记录由 SQLite
唯一索引约束，状态写入要求调用方提供读到的 `revision`。自动修复计数随记录保存，同错误码连续
最多两次，累计最多三次。完成和取消后，当前任务可以创建另一条记录。

客户端在发布前标记执行中，在调用 PSB 登记前保存已有评审回执和原请求。上次发布结果无法确认时，
记录进入 `outcome_unknown`。补登校验原任务、服务地址和评审信息，沿用原批次和幂等键。
重启后的补登不重放发布或本地文件还原。生产服务与实际账号联调另行验收。
