# PSB 远程工作区跨仓契约（脱敏摘要）

> **性质**：本文是 PSB 远程工作区跨仓契约的**仓库内稳定引用锚点**。字段级正本仍在 PSB 仓根目录
> `协作需求.md`；本仓不再把不入库的跨仓联调流水当事实源，产品/工程文档统一用本文的章节号或
> `CINDY-RW-xx` 编号引用契约事实。
>
> **脱敏边界**：本文不写本机绝对路径、内部主机名、真实人名 / 邮箱、账号或会话 id，也不复制帧体与
> 凭据。需要逐字节形状时读 PSB 仓 `协作需求.md` 与双方已提交的实现 / 测试。
>
> **维护约定**：PSB 侧形状变化先改 PSB 仓正本并双侧确认，再同批改本文与客户端；本文与代码 / 测试
> 冲突时以代码与测试为准，并修本文。Cindy 侧最终有效行为仍以
> [产品规则](../product-rules/psb-remote-workspace-sessions.md)与
> [工程契约](../dev-rules/psb-remote-session-transport.md)为准，本文只记跨仓确认的事实与适配状态。

## 1. 双方已确认的契约事实

### 1.1 身份、鉴权与端点

- **身份**：`remoteHostId = psb:<PSB sessionId>` 是第三种远端身份，与 `mcpr:`、SSH 并列互不混用；
  id 由 PSB 生成、Cindy 原样保存，`workingDir` 只是展示用的虚拟引用。
- **鉴权**：Cindy 宿主直签 **Connection JWT**，与「Meka 提交 / 项目管理」同一条 OIDC 链路，复用
  audience `<orgSlug>:meka-submit`，**不新增 audience**；仅企业组织成员可签。token 只在 main 内存，
  不落盘、不进渲染层 / IPC / 日志；401 只重签一次，403 `IDENTITY_NOT_LINKED` 不重签。
- **端点**：正式 / 测试部署由启动期环境变量白名单切换（与 Meka 提交插件同一份解析），HTTP、两条
  WebSocket 与网页跳转一起改道；不做 `http` / `ws` 明文降级。HTTP 走系统代理
  （`outboundFetch`），两条 WS 经 `agentForUrl` 注入出站 agent，**隧道与 HTTP 同一份代理语义**。
  需要认证的系统代理仍不支持（明确失败，不静默直连）。
- **HTTP 外壳**：`/api/cindy/remote/**` 精确白名单；成功 `{ data: … }`，失败
  `{ error: { code, message, details? } }`；工作区单行 GET 在 Cindy 身份下恒 403，工作区事实只从
  **列表口**读（单行仅作 403/404/405 兜底并视为「该读口没有答案」）。

#### 工作区占用转移（加性）

PSB 支持时，列表在当前占用人这一侧返回 `occupancy.canTransfer: true`。仅当前占用人可对
`/api/cindy/remote/workspaces/:workspaceId/occupancy/transfer` 用同一个 Connection JWT 发
GET（只读候选稳定 ID 和名称）及 POST（`expectedPersonId`、`expectedOccupiedAt`、`recipientId`）。
PSB 原子替换占用并回传新占用；冲突、活跃控制或在途工作不会隐式释放。PSB 先部署，旧双方都
不要求新字段，不回退为释放后再占用。字段级正本见 PSB `协作需求.md` §9.3.1；未做跨仓真机验收。

### 1.2 隧道（`agent-tunnel`）

- 帧契约与 MCPRouter `agent-tunnel` **逐字节一致**；`mode` ∈ `cc-mgr` / `codex-appserver` / `pi` /
  `exec`，**必须显式写**（PSB 不接受缺省 `cc-mgr`）；`bundleVersion` 只在 `cc-mgr` /
  `codex-appserver` 上携带，值取客户端 pin 常量。
- 关闭码：`4003` 鉴权、`4004` 未就绪（排队期 close reason 是整段 JSON，含
  `cause=ATTACH_TIMEOUT|BUFFER_OVERFLOW|SESSION_STOPPED|CLIENT_OFFLINE` 等）；握手 401/403 鉴权、
  404 不可见、409 未就绪/占用/离线、429 限流。
- **就绪帧**：PSB 0.1.159+ 提供文本帧 `{"type":"agent-tunnel.ready",…}`，0.1.160+ 起改为 **opt-in**
  （客户端必须在隧道 URL 显式带 `readyFrame=1` 才发，默认不发；恰一条且在业务字节之前）。
  Cindy 的 `buildPsbTunnelUrl` **固定带 `readyFrame=1`**；等待是**进程级能力探测**：第一次超时
  （exec 1.2s、其它 5s）后判定该站点不支持、后续连接不再等待（老服务端的兜底行为就是直接发），
  就绪期字节有界回放；文本帧一律不进业务字节流（2026-11-26 复审，见工程契约 §15.5）。
- **cwd 归属**：远端进程的工作目录由 PSB 按工作区 / 会话记录决定，Cindy **不得下发虚拟路径**
  （`psb:` 的 cc-mgr `cwd='.'`、pi 不写 `cd`、codex 传 `.`）；`stream/status` 不暴露
  `workspacePath`（避免第二种事实源）。
- **凭据零接触**：模型凭据只走隧道内既有 Harness 的应用层 RPC（cc `query/start.env`、pi
  `ensure.env`、codex bridge 首行 `env`），PSB 不落库、不写日志 / 缓存，也不新增凭据 DTO。
  2026-11-30 起 codex bridge 首行 `env` 还可携带**本次 route** 的 provider key / headers——
  仍是隧道内 Harness 应用层 RPC，PSB 依旧零接触、不落库、不写日志；不新增凭据字段或 DTO，
  也不把密钥放进 URL、argv 或隧道元数据。

### 1.3 工作区、占用与会话

- **工作区与占用归 PSB**：协作锁是「人 vs 人」的独占，无自动过期（本轮无 TTL）；写操作（建会话 /
  启动串流 / 发送消息）要求「工作区由自己占用」，由服务端做最终判定。
- **会话记录懒创建**：Cindy 选中工作区即占用，但 PSB 会话记录在**首条消息发送时**才创建（此时引擎
  已选定）；弹窗 / 草稿阶段不要求引擎。
- **会话用途 `purpose`（2026-11-26，PSB 0.1.172）**：`POST …/workspaces/:id/sessions` 新增可选 body
  字段。省略 = `agent`（用户任务，进列表）；`internal` = 接入端服务用途（**默认不进会话列表、不增加
  工作区 `sessionCount`**，详情 / 停止 / 转录照旧可用）；其它值（含空串、大小写不对）PSB 回 400。
  `GET …/sessions` 默认只返回 `purpose='agent'`，`?includeInternal=1` 仅排障。
  **Cindy 的用户任务创建路径从不显式传 `purpose`**（与旧服务端逐字节一致）；只有旧 PSB 的过渡回退
  才传 `internal`（见 §3.2）。
- **状态词**：`starting` / `running` / `idle` / `stopped` / `failed`；`starting` / `running` / `idle`
  都允许输入，**终态永不逆转**（PSB 状态机显式保证，`stop()` 对终态幂等）。
- **终态语义**：Cindy 侧产品裁决是「终态不等于任务结束」——下一次发送在同一工作区新建 PSB 会话并
  透明重绑本地任务，不把输入锁死；PSB 不需要为 Cindy 实现 resume（会话记录是全新的）。
- **归档与占用相互独立**：Cindy 本地归档关闭该任务的 Agent 隧道，不调用解除占用或停止会话接口。
  PSB 按原规则处理隧道断开与回答中断，不因 Cindy 侧隧道关闭解除工作区占用；不需要变更跨仓协议。
- **停止串流 ≠ 销毁环境**：关观看 WS / 断网只让观看者数归零，桌面会话继续运行；需要收掉环境时走
  PSB 的显式访问接口（销毁要带 `confirm:"destroy-unsaved-content"`，会丢未保存内容）。

### 1.4 串流观看端

- **协议**：观看端 WS 连上即订阅、断开即退订；上行**只有** `{kind:'input', event}`，不发
  `{kind:'open'}` / `{kind:'close'}`（会被计为非法消息）。服务端 → Cindy 的二进制帧是
  **4 字节帧头** `type(1)+flags(1)+seq(2,BE)` + H.264 载荷（客户端上行 C 通道那套 5 字节信封在
  中继侧剥掉 tag，不是观看端链路）；已用真机首帧与中继侧记录逐字节对齐。
- **名额**：观看名额与浏览器页面**共用同一套**，默认 4（部署级可配 1–16）；Cindy 观看端占 1 个。
- **`subscriberId`**：客户端生成 UUIDv4，一个观看端实例一个；重连复用同一 id = 替换旧订阅、不占新
  名额；换 id 才占新名额。
- **`errors=frame`（可选协商）**：不带参数时行为与旧版逐字节一致；带上后 PSB 先回 101 再发
  `stream.reject` 原因帧并按 `4409`（名额满）/ `4001`（会话停止）/ `4404`（会话不存在）等关闭。
  当前 Cindy **未启用**该参数（见 §3.2）。
- **`stream/status`**：`capability` = 这台客户端能不能串流，`active` = 此刻那台机器有没有在采集
  （有没有可看的画面）；`desktopSession` / `reasonCode` / `lastErrorZh` 是加性字段，缺字段是
  「未知」而不是 `none`。`active` 的语义是「当前是否有采集在跑」，**不是**「中继里有没有订阅者」；
  Cindy 不把它改写成 true。
- **4004 的两种含义**：未就绪（`reasonCode` / `desktopSession` 结构前缀优先）与慢订阅者被断开
  （只会在收到过帧之后出现）；Cindy 按「结构前缀 + 是否收过帧」归因。
- **4008 = 心跳超时**：中继判定观看端已失联后的关闭。Cindy 归因成稳定 token
  `heartbeat-timeout`（不是裸 `ws-4008`）；它与「慢订阅者」不同，用户可行动的是重新「启动」观看
  （桌面会话通常还在），面板优先显示 PSB 给的中文 reason。
- **宿主光标（`stream.cursor`）**：PSB 把客户端上报的宿主光标形状作为文本帧转发给同会话所有
  观看者。Cindy **只用 `name`**（XFixes 光标名）映射成 **CSS 关键字**（外观永远本机指针主题，与
  PSB 网页 `system` 模式同款；不用位图、不画假指针），且只在鼠标位于画面区域时生效；
  `serial` 不严格单调，Cindy 只去重连续重复形状、不按序号丢弃。
  **当前依赖（变更需双方同步）**：帧里的 `imageBase64` / `width` / `height` / `xhot` / `yhot` 虽不
  参与渲染，Cindy 解析器仍**强制要求并校验**它们（尺寸 1..64、热点在形状内、base64 ≤ 48 KiB 且
  只含 base64 字符集）；PSB 若停发位图字段或改边界，Cindy 会把整条 cursor 帧判为非法丢弃（不是
  静默降级）。PSB 侧改契约前双方确认，再同批改 Cindy 解析 / 测试 / 工程契约 §12.9。
- **映射语义已对齐共享核心（CINDY-RW-09，2026-11-26）**：X11 `name` → CSS 关键字的映射以 PSB
  `@psb/shared` 的 `packages/shared/src/stream-cursor.ts` 为权威来源（`remoteStreamCursorKeywordOf` /
  `remoteStreamCursorCssOf` / `remoteStreamCursorStyleOf`）；Cindy 的副本与之**逐条一致**（PSB
  源检出 0.1.127，2026-11-26 工作区快照：36 个 CSS 关键字 / 64 条 X11 别名，归一化顺序与
  未知/缺名 → `default` 相同；PSB 记录里的 `0.1.17x` 是**部署版本号**，不是源检出
  `package.json` 的版本）。`host` 位图只是 PSB 的**可选**外观策略，Cindy 固定 `system`
  （宿主风格），不渲染位图；未知 / 缺名 → `default`，**绝不 `none`**。Cindy 不 import PSB 包，
  表是带版本注明的只读副本；漂移检查与后续替换点见工程契约 §12.9。

从 2026-12-03 起，Cindy 在 `POST access/start` 遇到 HTTP 409 `UNITY_VERSION_UNSET`
（可在 `error.details.code`）时只投影本地化的缺配置原因。兼容没有业务码、只有完整历史固定提示的旧返回；
其他 409 不因文本提到 Unity 被归入此类。本次失败不产生订阅，也不改变工作区的可见性。

### 1.5 串流输入与权限模型（2026-11-26，PSB 0.1.172）

- **单控制者仲裁已取消**：PSB 删除了 `role=control` 互斥、`takeover=1` 抢断与
  `CONTROL_CONFLICT`(4413) / `CONTROL_LOST`(4412) 的拒绝 / 踢人路径；这两个码与 `role` /
  `takeover` 参数**协议保留、产品不再使用**（参数仍被解析，`takeover` 只进审计）。
- **改成服务端权限模型**：工作区被占用 → 占用人可控制；工作区未被占用 → 已登录用户可控制；其它
  情况**只丢弃输入**、画面照旧。协商了 `errors=frame` 时会收到
  `{"type":"stream.control","allowed":false,"code":"CONTROL_FORBIDDEN"|"AUTH_EXPIRED",…}` 原因帧。
- **多观看者可同时注入输入**（有权限时），不再有「只读观看 / 接管」提示；Cindy 不在客户端做互斥。

### 1.6 工作区级服务接口（串流 / 工作区读取，2026-11-26）

- **模型边界**：Agent 会话只装用户任务（有对话、有转录、出现在会话列表、可停止）；**串流 / 工作区
  读取是服务接口**，与网页调同一套接口，**不创建任何 Agent 会话**。
- **工作区级订阅**：`POST /api/cindy/remote/workspaces/:workspaceId/stream/subscribe`，Bearer 鉴权，
  `subscriberId`（建议 UUIDv4）与 `errors` 原样透传到观看端 WS URL；返回
  `{ workspaceId, sessionId, streamPath, subscriberId }`。**没有 `expiresAt`**：订阅生命周期 = 观看端
  WS 连接；桌面访问被重建后要按工作区语义重新调一次拿新 `sessionId`，不当长期句柄保存。
- **没有 running 桌面访问时**：`409`，`details.code = "NO_RUNNING_SESSION"`、`details.state` ∈
  `none` / `starting` / `stopping` / `stopped` / `failed`；**不会**因订阅自动拉起桌面（先显式启动）。
- **兼容期**：旧 `WS …/sessions/:id/stream` 与 `…/stream/status` 仍可用，且现在也接受桌面访问会话
  id；但 PSB 要求**新代码只走工作区级端点**，并**删除「Cindy 观看端」内部 Agent 会话**。
- **Cindy 已适配（2026-11-26）**：`main/remote-workspace/psbClient.ts` 新增
  `subscribeWorkspaceStream(workspaceId)`（`POST`，解析 `{ sessionId, streamPath?, subscriberId?,
  expiresAt? }`，缺 `sessionId` 判协议错）；`adminService.streamStart` 先过占用闸门，再调它拿桌面
  访问会话 id 起观看端，**不创建 Agent 会话**；绑定（workspace → 桌面会话 id）持久化在本机记录
  （JSON 键 `desktopSessions`），重复启动先读一次 `stream/status` 复用、失效再重订阅；读路径只用
  绑定 id 只读 HTTP，**不订阅、不建会话、不占名额**。旧 PSB（订阅端点 404/405/`UNSUPPORTED`）才
  过渡回退到内部 Agent 会话，且必须带 `purpose:'internal'` + 内部用途标题 + warn 日志。
- **订阅 409 的处置（2026-11-26 真机修复）**：`NO_RUNNING_SESSION` 会被解析成
  `PsbRemoteFailure{ code:'PSB_STREAM_NO_RUNNING_SESSION', streamAccessState }`，并按 `state`
  跨 IPC 翻成三条码（`PSB_STREAM_NO_RUNNING_SESSION` / `PSB_STREAM_ACCESS_STARTING` /
  `PSB_STREAM_ACCESS_STOPPING`）；界面按 state 给可行动文案（去网页启动访问 / 等启动 / 等结束）、
  「在网页启动访问」按钮与 `starting` 的一次自动重试，PSB 中文原话保留为诊断行。
- **访问生命周期**：`GET /api/cindy/remote/workspaces/:id/access` 读
  `state` / `session` / `stream`；`POST …/access/stop` 显式销毁（需
  `{"confirm":"destroy-unsaved-content"}`，缺参数 400、幂等 200 `requested:false`、真正下发 202
  `requested:true`）。
- **启动访问（CINDY-RW-17，PSB 0.1.183，2026-11-27 测试环境已上线）已放行并给出最终契约**：
  `POST /api/cindy/remote/workspaces/:workspaceId/access/start`（Cindy Bearer 已放行；幂等 ensure，
  **不自动占用**；空闲未占用 → `403 WORKSPACE_NOT_OCCUPIED`，需 Cindy 先弹窗确认占用再 occupy
  再重试；被他人占用 → `409 WORKSPACE_OCCUPIED_BY_OTHER`）。成功响应（真实序列化）：
  - 202（从「没在运行」开始启动）：
    `{"data":{"access":{"state":"starting","session":{"id":"<sessionId>","state":"starting","display":90}},"state":"starting","sessionId":"<sessionId>","attached":false}}`；
  - 200（重复调用 / 已在 starting，或 running）：`attached:true`；running 时
    `{"data":{"access":{"state":"running","session":{"id":"…","state":"running"}},"state":"running","sessionId":"…","attached":true}}`。
  失败外壳是 `{error:{code,message,details}}`，**可读中文在 `error.message`**（不是 `messageZh`）；
  `GET /api/cindy/remote/workspaces/:id/access` 返回 `data.access.state`
  （`none/starting/running/stopping/stopped/failed`）。Cindy 已按此实现网页同款状态机（读 access →
  终态才 start → 轮询到 running → 订阅），**不需要用户再去网页**；此前借用的通用网页
  `/api/remote/**` 例外已从 `resolvePsbUrl` 删除。详见工程契约 §11.8。

### 1.7 2026-12-03 增补：P4V/CLI、服务器管理、VCS 同步与 Diff

> **编号说明**：任务书原定新增 `CINDY-RW-18..20`；但 `CINDY-RW-18` 已被 2026-12-01 的「Meka 会话
> 提示词读取口」占用（编号一次分配后不复用）。经协调，本轮顺延为 **CINDY-RW-19/20/21**，PSB 侧对应的
> **PSB-RW-12/13/14 不变**。

| Cindy | PSB | 主题 | 已落地的契约事实 | 真机 |
| --- | --- | --- | --- | --- |
| CINDY-RW-19 | PSB-RW-12 | P4V + 原生 CLI 鉴权 | PSB `session.start` 加性可选 `p4`/`credentials`；**PSB 远程客户端**在会话启动把 P4 票据（`p4 login` stdin）与 Git SSH 私钥物化到 `<workspace>/.psb/tmp/session-<id>/`，`P4PORT/P4USER/P4CLIENT/P4CONFIG/P4TICKETS/GIT_SSH_COMMAND` 进桌面 env；`P4PASSWD` 不留会话 env；`PSB_SESSION_CREDENTIALS=off|0|false` 只关物化；P4V 快捷方式只在「有 P4 上下文 + 已装 P4V」时出现。Cindy 不落库、不把凭据送渲染层/日志；审计副本由 PSB 脱敏。 | 待真机（P4V 自动定位当前 client、真实票据/Git 远端） |
| CINDY-RW-20 | PSB-RW-13 | `saga2_server` 服务器管理 | `workspace.server` kind；PSB 三条 Cindy 路由 `GET …/server`、`POST …/server/actions`、`GET …/server/operations/:id`；Cindy 三条 IPC `SERVER_STATUS/SERVER_ACTION/SERVER_OPERATION`；动作 `build/start/stop/configure/set-unity-address`，状态八态；空闲 30s、动作 2s、整体 15min；旧 PSB/旧客户端整组空态；写动作占用门禁在 PSB，Cindy 只做确认→占用→重试一次。 | 待真机（真实构建/启停、并行端口、Redis/Unity 地址） |
| CINDY-RW-21 | PSB-RW-14 | VCS 同步与 Diff | 现代目录 `repositorySyncActions`/`fileDiff`/`aheadBehind`；单仓快照 `snapshot.ahead/behind/upstream`；Git `fetch/pull/push`（push 必须 confirm，P4 无 fetch/push）；文件 `diff` 只读，202 后轮询 Cindy `GET …/vcs/operations/:id`；面板 ≥720px 右侧 Diff，2000 行上限，二进制/截断分开；方向键行不画蓝框。 | 待真机（真实 SSH 远端、超大 P4 depot） |

## 2. 跨仓确认项（稳定编号 `CINDY-RW-*`）

编号一次分配后不复用；`CINDY-RW-11` 未使用。本表是这些确认项的**最终结论**，旧问答以本表为准。

| 编号 | 主题 | 最终结论（2026-11-26） | Cindy 适配 |
| --- | --- | --- | --- |
| CINDY-RW-01 | 鉴权 issuer / audience / claims | 复用 Meka 提交那条 Connection JWT（`<orgSlug>:meka-submit`），组织成员；claims 含 `iss`/`aud`/`org`/`email`/`sub`/`identities`；401 只重签一次。测试部署已实测 200 | 已实现 |
| CINDY-RW-02 | 模型凭据由谁注入 | 凭据不经 PSB、不进 HTTP / 隧道 URL；只在隧道内 Harness 应用层 RPC 里。PSB 零接触、不落库 / 日志 / 缓存 | 已实现 |
| CINDY-RW-03 | 隧道最小帧样例 | 与 MCPR 逐字节一致；`mode` 必填；exec 帧 NDJSON、`truncated:true` 当失败；pi 两阶段握手；cc-mgr hello 协商 `bundleVersion` | 已实现 |
| CINDY-RW-04 | 工作区选择弹窗交互 | 占用失败刷新列表 + 可读错误、**不进入草稿**；新建工作区弹窗保持并禁用、`provisioning` 不可开会话；只选工作区，引擎在草稿页选、首条消息时建会话 | 已实现 |
| CINDY-RW-05 | 串流连接上限与「停止」语义 | **旧答复（每会话 1 条 WS / 上限 2 / stop=close）已作废**。现行：名额与浏览器共用默认 4、`subscriberId` UUIDv4 重连复用、停止 = 断开 WS、桌面会话继续运行 | 已实现 |
| CINDY-RW-06 | 会话状态机映射 | **旧答复（只读观看 + 发 `open`/`close` + 四类输入禁用含终态）已作废**。现行：可交互观看；上行只有 `input`，订阅靠 WS 升级、退订靠断开；输入只由「他人占用 / 客户端离线 / 工作区未就绪」三种外部条件阻断；终态不锁输入、下一次发送透明重建；PSB 确认终态永不逆转 | 已实现 |
| CINDY-RW-07 | `psb:` transport 接入点 | 分类单一入口 + 渲染层镜像判据，`psb:` 不得进 SSH pool / SSH-only 探针；侧栏独立分组、i18n 12 locale | 已实现 |
| CINDY-RW-08 | 真机联调顺序 | 测试部署按「列表 / 占用 / 建会话 → exec → 三种 Harness → 串流」逐段取证；四阶段均已在测试部署走通（见 §3.3） | 已完成（测试部署） |
| CINDY-RW-09 | 宿主光标形状复用共享核心 | 映射语义以 PSB `@psb/shared` 的 `packages/shared/src/stream-cursor.ts` 为准（PSB 0.1.127，2026-11-26 工作区快照）：36 个 CSS 关键字 / 64 条 X11 别名、归一化与未知 → `default` 逐条一致；`host` 位图是可选策略（Cindy 固定 `system`，不渲染位图）；Cindy 不 import PSB 包。**跟进项**：请 PSB 给出版本化快照（当前 PSB 侧该文件尚未提交），拿到后改为 pinned 快照对照测试 | 已对齐 |
| CINDY-RW-10 | 占用 / 解除占用时的版本控制检查（含 P4 reconcile） | **两代口径并存（以 2026-11-26 20:4x 再更正为准）**：① PSB 0.1.180 起占用 / 释放**恒成功**（除权限 / 被他人占用 / 工作区不存在），2xx 响应里带**建议性** `data.vcs`（`advisory:true`，`dirty:true` 才有）与 actions `inspect-vcs` / `clean-workspace`（`POST …/vcs/revert`，**202 + operationId** 异步执行）/ `continue`（不发请求）；② 旧版 PSB（<0.1.180）的 `409 WORKSPACE_VCS_*` + `error.details.vcs` 仍作为**兼容路径**处置（`inspect-vcs` / `revert-then-*` / `retry`，更早还有 `revert-vcs`）。**没有 force 分支**（旧 `force-release` 已删除，收到不执行不渲染）。`messageZh` / `descriptionZh` 可直接展示；不可逆动作（clean / revert）需二次确认。**跟进项**：`clean-workspace` 202 之后若 PSB 有轮询 / 查询端点，请给最终形状（Cindy 当前只给「清理已开始 + 刷新」，不猜路径） | 已实现（advisory 主路径 + 旧 409 兼容） |
| CINDY-RW-12 | Harness 宿主层抽取与产物契约 | PSB 从 Cindy CDN 按 `bundleVersion` 物化 `cc-mgr` / `claude-code` / `codex` / `pi` 产物；`codexPackage` 优先、`ccMgr` 段缺失回退、CLI 形状冻结；`pins.json` 仍待发布流水线（维护者待办） | Cindy 侧无需改 |
| CINDY-RW-13 | CDN 产物契约与协议冻结 | 与 CINDY-RW-12 同一组事实；协议 / 关闭码按 MCPR 逐字节对齐；平台范围与 `pi` 保活语义以 PSB 部署为准 | Cindy 侧无需改 |
| CINDY-RW-14 | `pi-manager.mjs` 纳入 CDN | 仍未发布（维护者待办）；PSB 暂时内联产物并校验 sha256。Cindy 源码已修 pi 子进程 cwd，需 PSB 更新 vendored bundle / pin 后生效，期间 PSB 侧用 `cd` 前缀缓解 | 源码已修，发布待办 |
| CINDY-RW-15 | 会话消息推给 PSB | **已作废**：PSB 从自己的会话链路取内容，不要求 Cindy 额外上报转录 | 无需实现 |
| CINDY-RW-16 | 串流停止 ≠ 销毁；显式销毁接口 | 停止观看不影响桌面会话；销毁走 `access/stop`（`confirm` 必须，二次确认文案要写明未保存内容会丢失） | 停止语义已实现；显式销毁入口未接入（产品无此入口，有意） |
| CINDY-RW-17 | 启动桌面访问的 Cindy 入口与最终响应形状 | PSB 0.1.183（测试环境 0.1.183 / 提交 0b7f6a3）起在 Cindy 命名空间放行 `POST …/workspaces/:id/access/start`（幂等 ensure，**不自动占用**：空闲 403 `WORKSPACE_NOT_OCCUPIED` / 他人占用 409 `WORKSPACE_OCCUPIED_BY_OTHER`）；202 = 开始启动、200 = 已 starting 或 running（`attached:true`）；`GET …/access` 返回 `data.access.state`；错误外壳 `{error:{code,message,details}}`、可读中文在 `error.message`。占用守卫同码同形（创建/继续 Agent 会话空闲 403 / 他人占用 409），**agent-tunnel 建连外层码是 `FORBIDDEN`/`CONFLICT`、业务码在 `error.details.code`**，释放占用时有会话输出 409 `AGENT_SESSION_ACTIVE`，还有 `TOO_MANY_TUNNELS`（隧道容量）需要可行动文案 | 已实现（状态机 + 错误码提升 + 12 locale 文案 + toast 呈现）；真机未复验 |
| CINDY-RW-18 | Meka 会话提示词读取口（Cindy → PSB，2026-12-01） | `GET /api/meka/session-prompts`，**只带一个可选参数 `workspaceType`**：`local` / `remote` / **不传 = 不区分**（无法判定类型的将来分支）；项目维度不传、由 PSB 决定适用范围。鉴权复用 Meka 提交那条 Connection JWT（audience `<orgSlug>:meka-submit`，不新增 audience/header），只读；成功 `200 {data:{prompts:[{id,title,content,…}]}}`，空数组也是 200，`Cache-Control: no-store`，无分页 / ETag；**PSB 演进（2026-12-01 核对）**：0.1.147 起行内范围字段可为 `null`、并带 `createdAt`/`updatedAt`，Cindy **忽略范围字段与时间戳**、只读 `id/title/content`；0.1.148 正式部署起 GET 不传参数也可读（`workspaceType` 只是可选过滤，不传 = 不过滤），**项目维度已退休**（部署级单条，页面在 0.1.149 改名「提示词注入」，URL/API 不变）；0.1.150 起 `workspaceType` 是真实过滤值，非法值才 400——Cindy 只发 `local`/`remote`/不传，不会触发。旧版（0.1.146 及以前）若要求必填参数会 400，Cindy 按 fail-soft 忽略。 | Cindy 已实现（客户端只发 `workspaceType`、2s 超时、512 KiB、所有异常忽略）；PSB 侧改动由 PSB 负责，**真实 Cindy JWT 的 200 未验证** |
| CINDY-RW-19 | P4V + 原生 CLI 鉴权（Cindy → PSB，2026-12-03；任务书原写 CINDY-RW-18，因 18 已占用顺延） | PSB `session.start` 新增加性可选 `p4?: {port,user,clientName,password|null}` 与 `credentials?: {git?:{privateKey}}`；来源「设置 › 项目」，无 P4/Git 检出不下发、空密码/空私钥不伪造。**PSB 远程客户端**在会话启动把 P4 票据与 Git SSH 私钥物化到 `<workspace>/.psb/tmp/session-<id>/`（0700/0600），`P4TICKETS`/`GIT_SSH_COMMAND` 进桌面 env，停止/失败清理；`P4PASSWD` 不入会话 env；`PSB_SESSION_CREDENTIALS=off|0|false` 只关物化，连接上下文仍给。P4V 能力包（Linux x64 上游 tarball，`install/update/remove/verify`）与桌面快捷方式只在有 P4 上下文时出现。 | 契约/物化/快捷方式已实现并有单测；**P4V 自动定位当前 client、真实 P4 票据/Git 远端、Windows P4V 待真机/待实现** |
| CINDY-RW-20 | `saga2_server` 服务器管理（Cindy → PSB，2026-12-03；顺延前为 19） | PSB `workspace.server` kind 与三条 Cindy 路由：`GET …/server`（5s 缓存，`?refresh=1` 跳过）、`POST …/server/actions`（202+operationId）、`GET …/server/operations/:id`（operationId→workspaceId，未知/跨工作区 404）。动作 `build/start/stop/configure/set-unity-address`，状态八态；`capabilities.server` 旧端缺省 false，读口 200 unsupported、写口 409 `UNSUPPORTED`。Cindy IPC `SERVER_STATUS/SERVER_ACTION/SERVER_OPERATION`，空闲 30s、动作 2s、整体 15min；写动作占用门禁在 PSB，Cindy 只做确认→占用→重试一次；Redis 密码读口恒 null。 | 契约/服务/客户端/面板已实现并有定向单测；**真实 `make localserver`、11 服务 `daemon ping`、并行端口、Unity 地址刷新待真机** |
| CINDY-RW-21 | VCS 同步与 Diff（Cindy → PSB，2026-12-03；顺延前为 20） | 现代目录 `repositorySyncActions`/`fileDiff`/`aheadBehind`；单仓快照 `snapshot.ahead/behind/upstream`（P4 的 `behind` 来自单仓 `readRepository`，opened-only 不从 `snapshots[]` 推断）；Git `fetch/pull/push`（push 必须 `confirm:true`），P4 无 fetch/push（400）。文件 `diff` 只读，`POST …/vcs/files` 202 后轮询 `GET …/vcs/operations/:id`（前 5s 每 250ms、之后 1s，整体 65s）；同步终态观察预算 320s，覆盖 PSB `repositoryActionWaitMs=300s`；Cindy 面板 ≥720px 右侧 Diff（2000 行、二进制/截断区分），方向键行不画蓝框。 | 契约/主进程/面板已实现并有定向单测；**真实 SSH 远端 fetch/push、超大 P4 depot 待真机** |

> **跟进项（CINDY-RW-09，2026-11-26）**：请 PSB 提供 `packages/shared/src/stream-cursor.ts` 的
> **版本化快照**（或发布共享包；PSB 在 CINDY-RW-09 第 4 点已表示可发布到共享包或给出版本化
> 快照）。原因是该文件目前只在 PSB 工作区（未提交），Cindy 只能按「PSB 0.1.127 + 2026-11-26
> 工作区快照」标注来源、靠人工逐条比对防漂移。拿到快照后：Cindy 把
> `apps/desktop/src/shared/psb-remote-workspace.ts` §5b 的表与归一化改为「对照 pinned 快照的差异
> 测试」；若后续允许跨仓依赖，则改为 import PSB 共享包。本项不阻塞当前口径（映射已逐条对齐）。

> **2026-11-30 remote Codex BYOK 回执（PSB 侧只读核实）**：PSB 实装
> `cc-mgr 0.0.12 / protocol 5`、`codex-package 0.166.0`，与 Cindy pin 一致；codex 0.166 已实测
> 支持 `base_url` / `wire_api` / `env_key` / `supports_websockets` / `http_headers` /
> `env_http_headers`，Cindy BYOK route 的完整 `-c` 形状通过 `--print-startup-config`。PSB
> **不需要改代码或部署**：`$codexBridge` v1、`mode=codex-appserver`、帧契约与 `bundleVersion`
> 协商均未变；模型请求由远程客户端的 `codex app-server` 发起。已观测网关
> `https://llm-api.cindy.com.cn/v1` 从 test/prod 客户端可达；BYOK provider 的具体
> `inferenceBase/v1` 与改后一轮 **2xx** 仍需 Cindy/持有组织 BYOK 的账号发起后验证。

## 3. Cindy 侧适配状态

### 3.1 已适配（可复核证据在测试与两份正本）

- 身份 / 分类 / 隧道 / 三引擎真实回合 / 发送前透明重建 / 占用闸门 / 系统代理 / 就绪帧等待 /
  4004 两种归因 / 可交互观看与全屏捕获 / 宿主光标形状（**宿主风格 CSS 关键字、只在画面区域**；
  映射语义 CINDY-RW-09 已与 PSB 共享核心逐条对齐）/
  极简全屏 + 性能 HUD + 停止清屏 / 工作区级管理页（页面按工作区工作）/ 串流名额与 `subscriberId`
  语义。
- 工作区级 `stream/subscribe` 已适配（2026-11-26）：串流观看端不再创建 Agent 会话；绑定持久化、
  重复启动复用、失效重订阅、读路径不订阅不建会话；旧 PSB 的过渡回退带 `purpose:'internal'`。
  证据入口：工程契约 §11、产品规则 §2.4；定向测试
  `apps/desktop/src/main/remote-workspace/__tests__/psbWorkspaceAdminService.test.ts` 与
  `psbClient.test.ts`。
- **Meka 版控页只读快照（2026-12-02）**：`GET …/vcs?snapshot=1` 返回同一工作区仓库列表与逐仓变更；
  按工作区合并，不走旧 `refresh`、不轮询、不调用更新/还原/占用。旧端缓存响应或不支持回执不会显示为干净，
  后续重新打开可再试。操作确认和权限见[传输契约 §4.1](../dev-rules/psb-remote-session-transport.md#41-meka-仓库管理)。
- **版本控制检查（CINDY-RW-10，2026-11-26）已适配**：0.1.180 的 2xx `data.vcs`（advisory）被解析为
  非阻塞提示（查看详情 / 一键清理（二次确认）/ 继续）；旧版 409 `details.vcs` 保留兼容处置
  （`retry` / 旧 `revert-*`）；无 force 分支，action 的 method/path/body 由 main 的
  kind → 固定目标表决定（本地拼 `encodeURIComponent(workspaceId)`），服务端下发的形状只用于
  确认（方法 / pathname 不一致或形状越界整条丢弃）。
  证据入口：工程契约 §13.5；定向测试
  `shared/__tests__/psbWorkspaceVcs.test.ts`、`main/remote-workspace/__tests__/vcsNotice.test.ts`、
  `psbRemoteVcsService.test.ts`、`renderer/features/remote-workspace/vcs/__tests__/`。
- **订阅 409 `NO_RUNNING_SESSION` 三档处置（2026-11-26 真机修复）已适配**：客户端解析
  `details.code/state` → 三条 IPC 码 → 按 state 的可行动文案 + 「在网页启动访问」+ `starting`
  自动重试一次；PSB 中文原话保留为诊断行。证据入口：工程契约 §11.8、产品规则 §2.4；定向测试
  `main/remote-workspace/__tests__/psbClient.test.ts`、
  `psbWorkspaceAdminService.test.ts`、
  `renderer/features/remote-workspace/admin/__tests__/RemoteWorkspaceAdminPanel.test.tsx`。
- **启动访问（CINDY-RW-17，2026-11-27）已适配**：`psbClient.ensureWorkspaceAccess` 是网页同款
  状态机（读 `GET …/access` → 终态才 `POST …/access/start` → 轮询到 running，总预算 90s），
  `adminService.streamStart` 把它作为**必经路径**（占用闸门 → ensure → 订阅 → 起观看端），
  `WORKSPACE_NOT_OCCUPIED` / `WORKSPACE_OCCUPIED_BY_OTHER` / `TOO_MANY_TUNNELS` 都有可行动码与
  文案；agent-tunnel Upgrade 的 `details.code` 提升为业务码；渲染层临时失败改走不占布局的
  toast（`starting` 显示「正在启动桌面访问…」）。证据入口：工程契约 §11.8 / §13.2 / §13.4；
  跨仓 §1.6；定向测试 `psbClient.test.ts` / `psbTunnel.test.ts` / `psbWorkspaceAdminService.test.ts` /
  `psbRemoteWorkspaceParsing.test.ts` / `psbFailureText.test.ts` / `RemoteWorkspaceAdminPanel.test.tsx`。
- **服务器管理（CINDY-RW-20，2026-12-03）已适配**：三条 IPC `SERVER_STATUS/SERVER_ACTION/SERVER_OPERATION`
  接 PSB `server/*`；共享 `psb-workspace-server.ts` 做形状校验；面板空闲 30s、动作 2s、整体 15min，
  写动作过「确认 → 占用 → 只重试一次」，旧端整组空态。证据入口：工程契约 §4.3、产品规则 §2.9；
  定向测试 `RemoteWorkspaceAdminServer.test.tsx`、`psbWorkspaceServer.test.ts`、
  `psb-workspace-server.test.ts`、`psbWorkspaceAdminBridge.test.ts`、IPC guard。
- **VCS 同步与 Diff（CINDY-RW-21，2026-12-03）已适配**：目录 `repositorySyncActions`/`fileDiff`/
  `aheadBehind` 与单仓 `snapshot.ahead/behind/upstream` 已解析；Git fetch/pull/push（push 确认）、
  P4 拒绝由 main 先挡；右侧 Diff ≥720px、2000 行上限、二进制/截断区分，树/平铺与去蓝框在
  `MekaVcsChangeTree`。证据入口：工程契约 §4.1、产品规则 §2.8；定向测试
  `mekaWorkspaceVcsSync.test.ts`、`MekaWorkspaceVcsPanel.test.tsx`、`MekaVcsChangeTree.test.tsx`、
  `MekaVcsDiffPane.test.tsx`。
- 证据入口：工程契约 §5、§6.1、§10–§12 的定向测试清单；产品规则 §2.4、§8.1–§8.2；测试命令形如
  `pnpm --filter desktop exec vitest run <file>`（具体文件见工程契约 §8 与各小节「验证方式」）。

### 3.2 已知偏差 / 未适配（不得按最终设计描述）

1. **`errors=frame` 未启用**：协议可选、不加参数行为与旧版逐字节一致；当前没有消费
   `stream.reject` / `stream.control` 的界面文案，启用前先补渲染层归因。
2. **权限模型拒绝帧未消费**：PSB 0.1.172 的 `stream.control` `CONTROL_FORBIDDEN` /
   `AUTH_EXPIRED` 只在协商 `errors=frame` 时出现；Cindy 当前默认允许交互，只在失焦 / 退出全屏 /
   断连时补发 release-all，不做客户端权限闸门。
3. **显式销毁入口未接入（有意）**：Cindy 没有「结束远程工作区」按钮，不调用 `access/stop`；如将来
   要做，必须单独入口 + 二次确认，不能和「停止串流」共用按钮。
4. **`pi-manager` CDN 发布与 PSB pin 更新未完成**：见 CINDY-RW-14；发布后 PSB 才可去掉 `cd` 前缀。
5. **旧 PSB 的过渡回退仍保留（临时）**：工作区级订阅端点不可用（404/405/`UNSUPPORTED`）时，
   Cindy 会创建一条 `purpose:'internal'` 的内部 Agent 会话充当观看端，并记 warn 日志。这是红线
   之外的**临时止血**，PSB 新端点在 0.1.172 已上线，新版客户端正常路径永不触发；等灰度面收窄后
   删除回退与 `PSB_ADMIN_INTERNAL_STREAM_SESSION_TITLE`。
6. **启动访问的自动拉起已接入，真机未复验（CINDY-RW-17）**：PSB 0.1.183 已放行 Cindy 的
   ccess/start，Cindy 的「启动串流」必经 ensure 状态机（90s 预算）并删除旧的「能力位 / 后台
   预热」编排；旧 PSB（404/405）仍退回直接订阅。**真机证据未取**：测试部署虽已上线 0.1.183，但
   「点启动 → PSB 侧拉起访问 → 出画面」的端到端尚未复验（产品规则 §8.2 已登记）。
### 3.3 未验证（真机 / 环境）

- Windows 远端的 `SendInput` 注入路径：PSB 未做生产验证，Cindy 不按「已支持」承诺。
- 多观看者同时注入输入（权限模型下）：未构造真机场景；`CONTROL_*` 码与 `errors=frame` 未实测。
- 慢订阅者（收帧后 4004）的弱网 / 积压真机复现：只有单测。
- 宿主光标形状的真机复验（文本区 I-beam / 窗口边缘 resize / 忙碌 loading、移出画面恢复宿主默认、
  HUD / 按钮不受影响、全屏内只在画面区域生效）：进行中。
- 正式部署复测：测试部署与正式部署同一份代码，差异只在端点开关；正式环境只读链路尚未复跑。
- 「进入页面不自动启动 / 离开页面自动停止」的新口径真机复验（旧「进页自动出画面 / 切回自动重订」
  结论已随口径作废）。
- 串流改工作区级订阅后的真机复验（2026-11-26 交付待办）：① 启动串流后 PSB 会话列表只有用户任务
  （无「Cindy 观看端」行）；② 重启 Cindy 后仍能读桌面会话状态并复用绑定；③ 旧 PSB / 灰度前服务端
  的过渡回退路径（端点 404/405/`UNSUPPORTED` → `purpose:'internal'`，列表不可见、`sessionCount`
  不增加）。
- **CINDY-RW-17 启动访问的真机复验**：① 点「启动」→ PSB 侧桌面访问被拉起（`starting` 期间显示
  「正在启动桌面访问…」）→ 出画面；② 工作区空闲时弹「占用工作区」确认框、确认后只占用一次并重试
  同一次启动、取消后无常驻错误；③ 临时失败只出现浮动 toast（页面布局不被顶）；④
  `TOO_MANY_TUNNELS` / 隧道 `details.code` 提升的可行动文案。当前只有单测与 0.1.183 契约级证据。
- **版本控制检查（CINDY-RW-10）两代形态的真机复验**：① 旧版 409 兼容路径（<0.1.180）可在当前
  测试部署直接构造（故意弄脏工作区 → 占用/释放 → 409 + actions → retry/旧 revert）；② 0.1.180
  advisory 主路径（2xx `data.vcs`、`clean-workspace` 202 + `operationId`、「清理已开始 + 刷新」）
  **需要 PSB 0.1.180 已上线后真机联调**，当前只有单测；③ `clean-workspace` 后的刷新/轮询端点
  形状待 PSB 给出（Cindy 未猜路径）。
- **CINDY-RW-19 真机**：P4V 在远程桌面（Xvfb/LXQt）启动、自动定位当前 client、真实 P4 票据与 Git
  SSH 远端；Windows P4V 尚未实现。
- **CINDY-RW-20 真机**：真实 `saga2_server` 的 `make localserver`、11 服务 `daemon ping`、并行工作区
  端口、Redis 与 Unity 地址刷新；当前只有 Cindy 面板/主进程单测和 PSB 侧单测。
- **CINDY-RW-21 真机**：真实 SSH 远端 fetch/push、超大 P4 depot 的 `p4 sync -n` 耗时、Cindy 真机
  轮询与右栏 Diff。
