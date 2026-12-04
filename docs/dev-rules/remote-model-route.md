# 远程 Codex 模型路由（Remote Codex Route）

> 本文是 `psb:` / `mcpr:` 远程 Codex 会话的**模型路由与凭据委托**工程契约。修改
> `apps/desktop/src/main/maker-host/remote-codex-route.ts`、`mcpr-codex-capability.ts`、
> `packages/maker-core/src/agents/codex/index.ts` 的远端 host/credential 分支、或远程模型准入前
> 必须先读本文。产品口径见 [PSB 远程工作区](../product-rules/psb-remote-workspace-sessions.md)；
> 跨仓隧道事实见 [PSB 跨仓契约摘要](../collaboration/psb-remote-workspace-contract.md)。

## 1. 问题与不变式

远端 Codex 的 app-server 只接受**进程级** `model_provider` 配置，没有本地 Codex loopback
proxy 那种“按请求换 upstream / 换鉴权”的能力。此前 `buildTunnelRemoteCodexBridgeHeader`
无条件读取本机 `xd` gateway key，并把远端 app-server 钉在 Cindy AI 网关；选择组织 BYOK
（`byok-openai-codex/...`）或用户 API-key 模型时，网关收到“平台 key + 另一个 usage source
的模型”，返回 403。

本契约的不变量：

1. **Host 拥有 route**：route 的 endpoint、鉴权、模型 ID、可用性只在 Host（本地桌面）
   解析；远端只应用 Host 给出的 spawn 配置。
2. **远端不接触 Provider 目录**：远端模型面仍是本机目录；远端不读 Provider、不决定 key。
3. **密钥只走 tunnel 的 Harness 应用层 RPC**：codex bridge 首行 `env` / `-c` 参数是唯一
   通道；密钥不得进 argv、日志、IPC、session 行或 PSB 存储。
4. **不可表达就拒绝**：远端无法表达的来源在**启动前**给类型化、可行动错误，不把请求打到
   上游碰 401/403。
5. **route 变更必须显式**：换到不同 endpoint/auth 的模型必须重建 host 或重建任务；不得静默
   沿用旧 key。

## 2. P1 范围（本交付）

P1 解决“组织 BYOK / 用户 API key 模型在 `psb:`、`mcpr:` Codex 上不可用”：

- `xd` 网关：保持现有字节行为，只改由 route 生成；
- 组织 BYOK（`source: organization`，`auth.method: managed`）：`api-key-header` +
  `openai-responses` + 无 `requestPath` / `modelIdRewrite` / model-interface 改写时允许；
- 用户自定义 API Key：同上，且没有无法表达的请求头；
- 内置 Cindy Meka 对**两条隧道 transport** 开放（2026-12-04 起）：
  - `psb:`：Host 验证本人会话、现有供给租约、精确线路型号和档位；按任务、远端会话、型号和
    租约分别装配，不与其他来源复用进程；
  - `mcpr:`：不复制 PSB 的 occupancy 语义（MCPR 没有 PSB 会话记录）。改用
    **owner 作用域 + 本地会话 + 精确型号/档位 + 供给租约 + 目标 MCPRouter 实例** 的租约：
    `activeOwnerScopeKey()`（owner/模式/代次）在解析和每次写前复核；`sessionId` 参与
    `routeKey`；型号与档位必须命中当前供给目录；目标实例必须仍在本账号的
    `supported && available` 实例列表里。租约 abort 会关闭已建立的 transport，后续帧不再发送；
  - 两条 transport 都只接受显式选择，不做按模型推断的隐式接管；推理复用现有 BYOK bridge
    与原生 Codex 重定向行为。实际 Key 只走同一 spawn env；本地停止/丢弃租约不等于撤销
    已复制的远端 Key；
- 其它来源（订阅 OAuth、`oauth-*`、`openai-chat` 本地桥、loopback、自带 requestPath /
  modelIdRewrite）继续拒绝，复用既有错误码；
- Orca 远端 Codex Worker 在 P1 仍保持 gateway-only（现有 `xd` 强制不放开），并在文档中
  登记为已知边界；
- 渲染层的“置灰 + 原因”矩阵已完成**隧道 transport 的第一版**：`psb:` / `mcpr:` 上不可
  直接表达的来源在选择前列为 disabled 并给原因（见 §2.1）；Provider 分享代理、服务端
  scoped credential、route refresh 留到 P2/P3。

### 2.1 能力/威胁模型（远端 Codex 表达边界）

远端 Codex app-server 只接受**进程级** `model_provider` 配置；它只能拿到：

- 一个 HTTPS `base_url`（远端机器必须可达）；
- 一个 Bearer key / gateway key（只经 bridge `env`，不进 argv、日志、远端磁盘明文）；
- 非密钥 header（`http_headers`）与密钥 header 的 env 引用（`env_http_headers`）。

因此按“远端能否安全直接表达”分三类。`apps/desktop/src/shared/remoteCodexAvailability.ts`
是唯一分类函数；Host 解析器与渲染层选择器必须消费同一份判据。

| 类别 | 例子 | 远端直接表达？ | 处理 |
| --- | --- | --- | --- |
| 网关 / 组织 BYOK / 用户 API key | `xd`、`byok-*`、用户自建 Responses 供应商 | 是 | Host 物化 endpoint + key；`provider-oauth` 凭证模式 |
| 内置 Cindy Meka | `meka`（PSB supply 短期 key） | 是（仅 `psb:` / `mcpr:`） | 供给租约 + 型号/档位；PSB 另验本人占用；MCPR 用 owner/会话/实例租约 |
| 订阅 OAuth / OAuth token | ChatGPT(`openai`)、Claude 订阅、`oauth-token`、`provider-oauth-header` | 否 | **控制端代理**：远端不接触 token。当前以类型化错误拒绝 |
| 本地协议桥 / 改写 | `openai-chat`、`requestPath`、`modelIdRewrite`、`modelInterface`、Host 保存的自定义 header | 否 | 同上，需要控制端 HTTP 代理或把改写下沉到远端 |
| 仅本机可达 | loopback / `localhost` 上游 | 否 | 控制端代理；或选择远端可达 endpoint |
| 无鉴权 / 未知来源 | `authStrategy: none`、目录外 provider | 禁用 | 明确拒绝，不回落网关 |

威胁模型要点：

1. **OAuth/订阅 token 永不下发**：refresh token 的撤销、账号归属与额度都绑定本机；把
   access token 塞进远端 spawn 会绕过撤销通道，且远端磁盘/argv 会留下明文。需要能力时走
   控制端代理，而不是复制凭证。
2. **Managed supply key 是短期委托，不是 BYOK 长期 key**：PSB 签发的 key 有到期与黑名单
   语义；Host 只在内存 material 里保存，按租约 revision 生成 `routeKey`。租约轮换/到期/
   owner 切换会 abort transport；但已经复制到远端进程的 key 不能被本机撤销——这与 §5 的
   BYOK 边界一致，必须重建远端任务才能换 key。
3. **归属/计费可解释**：route 来源、providerId、model 只进 Host 与错误文案，不进远端；
   PSB supply 的用量归属由 PSB 身份/租约决定；BYOK 用量归属由 Provider 目录决定。
4. **PSB 与 MCPR 的准入事实不同**：PSB 有服务端会话/工作区/占用记录，MCPR 只有本机
   MCPRouter 实例目录。不得把 PSB 的 occupancy 断言复制到 MCPR，也不得因为 MCPR 没有
   occupancy 就删掉 PSB 的校验。
5. **loopback 一定不可达**：远端执行的是另一台机器；`127.0.0.1` / `localhost` /
   `0.0.0.0` / IPv6 loopback 的 endpoint 必须在选择/解析前拒绝。
6. **控制端代理是协议议题**：MCPRouter/PSB 的隧道目前只有 `cc-mgr` / `codex-appserver` /
   `pi` / `exec` 四种 mode，没有把远端 HTTP 请求转回控制端的通道。要实现 OpenAI-Codex
   订阅、openai-chat 桥等来源，需要新增受鉴权的 forward/proxy mode（跨仓协议变更），
   不能在本仓私自发明隧道帧。


## 3. Route 解析

### 3.1 入口

新增 Host dep：

```ts
resolveRemoteCodexRoute?: (input: RemoteCodexRouteInput) => Promise<RemoteCodexRouteHandle | null>;
getRemoteCodexTransport?: (remoteHostId: string, route?: RemoteCodexRouteHandle) => Transport;
```

- `RemoteCodexRouteHandle` / `RemoteCodexRouteInput` 定义在
  `packages/maker-core/src/interfaces/remote-codex-route.ts`；handle **不含密钥**。
- `maker-core` 在 `startSessionInternal` 最早阶段、计算 host key / credential mode 之前解析
  并冻结 route；`getHost` 通过 `keyOverride` 把 `routeKey` 放进远端 host 身份。
- `getRemoteCodexTransport` 的第二参数只传 handle；Host 按 `routeKey` 查内存中的
  material，构造 bridge header。

### 3.2 解析规则

来源是否可表达由唯一纯函数
`apps/desktop/src/shared/remoteCodexAvailability.ts` 的
`remoteCodexProviderAvailability` 判定：`subscription-oauth` / `oauth-token` /
`openai-chat` / `wire-protocol` / `request-path` / `model-id-rewrite` /
`model-interface` / `custom-headers` / `loopback` / `no-auth` / `no-api-key` /
`not-custom-routed` / `unknown-provider`。Host 解析器必须调用它；渲染层 P2 直接消费
同一函数，不再另写过滤。

`apps/desktop/src/main/maker-host/remote-codex-route.ts`：

1. 只处理 `psb:` / `mcpr:`；SSH / local 返回 `null`（SSH 用自己的 `CODEX_HOME` 与远端清单）。
2. `providerId` 为 null 或 `xd`：
   - 未显式指定来源时先按模型的唯一归属推断（`inferProviderIdForModel`）；推断出非 `xd`
     来源时走下面的显式 Provider 分支；推断不出仍回落网关。
   - 读 `readClaudeApiKey()`；缺失抛 `[REMOTE_CODEX_GATEWAY_KEY_REQUIRED]`；
   - endpoint 用 `buildCodexGatewayBaseUrl()`（**不能用** `routing.upstream`；`xd` 的
     `upstream` 是占位 `xd-gateway.invalid`）；
   - `credentialMode='gateway-key'`，`routeKey` 含 endpoint + key 摘要。
3. 显式 Provider：
   - 必须存在、未 `disabled`、属于 `user` / `organization`；
   - `routing.codex.authStrategy === 'api-key-header'`；
   - `routing.codex.wireProtocol === 'openai-responses'`；
   - 无 `requestPath`、无 `modelIdRewrite`、无与所选 model 不一致的 `modelInterface`；
   - `routing.headerOverrideState` 存在时 fail closed（P1 不读取安全存储自定义头）；
   - `auth.method === 'oauth'` → `[REMOTE_NATIVE_OAUTH_UNAVAILABLE]`；
     `authStrategy` 为 `none` 或 loopback → `[REMOTE_LOCAL_ONLY_PROVIDER]`；
     其它不可表达 → `[REMOTE_PROVIDER_UNSUPPORTED]`。
   - 内置 Cindy Meka（`source: builtin` + `auth.method: managed` + 空 upstream 的精确
     `meka` 条目）不走本分支：只接受 `psb:` / `mcpr:` 的显式选择，见 §3.2.1。
4. 用 `resolveProviderRouteDecision(providerId, 'codex', readClaudeApiKey(), model, sessionId)`
   取得 `decision`：   - 返回 null 且 route mutation 窗口 → `[REMOTE_PROVIDER_UPDATING]`；
   - 无 `decision` / 无 `upstreamOverride` / 无 Bearer key → `[REMOTE_PROVIDER_UNSUPPORTED]`；
   - endpoint 取 `decision.upstreamOverride`（BYOK 为 `inferenceBase/v1`）；
   - key 从 `decision.headerOverride.authorization` 的 `Bearer ` 取出；
   - 其余 `headerOverride` 作为远端额外 header（密钥走 env）；
   - `forceCindyCodexOriginator` 为真时补 `originator: cindy`；
   - `credentialMode='provider-oauth'`。
5. **普通 route** 的 `routeKey`：`hash(providerId | endpoint | authKind | keyFingerprint |
   headerFingerprint | credentialRevision)`，**不含 model**；key 只以 SHA-256 摘要参与，不进
   日志/错误。内置 Cindy Meka 的 routeKey 固定含 session／remoteHost／model／lease revision，
   换模型必须重建远端任务（`[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`）。
6. Material 存在 Host 内存（有界，按 `routeKey`），`getRemoteCodexTransport` 按 handle 取用；
   进程重启后重新解析。Meka 的租约句柄在 material 的 `mekaLease`（`remoteHostId` /
   `transport` / `AbortSignal` / `assertWrite`）；`getRemoteCodexTransport` 把它接到隧道
   transport 的 `mekaScope`，租约 abort 时关闭 transport。

#### 3.2.1 内置 Cindy Meka 的两条隧道准入

- 共同的显式性：`resolveRemoteCodexRoute` 只对**显式** `providerId === 'meka'` 走 Meka
  分支；按模型推断出 Meka 时永久拒绝，不静默接管。
- `psb:`：沿用 §3.3 的本人会话/占用/工作区可写校验，不放松。
- `mcpr:`（2026-12-04 新增）：
  - `parseMcprRemoteHostId(remoteHostId)` 必须给出实例 id；`sessionId` 必填；
  - 当前 supply 租约必须存在且未 abort；`activeOwnerScopeKey()` 与解析时一致；
  - 型号与档位必须命中当前供给目录（`mekaEffortMetadata`）；
  - 目标实例必须在本账号的实例列表里为 `supported && available`（`getMekaRouterService()
    .listInstances()`）；读不到列表按瞬时失败，实例不存在/未运行按永久失败；
  - endpoint 必须是远端可达的 HTTPS（拒绝 loopback / localhost / 非 HTTPS / 全尾点变体）；
  - 不读取、也不声称有 PSB 的 occupancy/工作区记录；PSB 分支的校验不得被删。
- 两条 transport 的 `assertWrite` 都在每次 wire 写入前复核租约、owner 会话、型号与档位；
  跨型号/非法档位拒绝该回合（fail-closed），与“本机 Meka 代理舍弃非法档位继续发”有意不同。


### 3.3 准入与错误

- 主进程是最终裁决方：`startSession` / `setModel` / `sessionRuntimeSelectionApply` 都走同一
  解析器；P1 不在渲染层新增第二套矩阵。
- 复用既有 IPC 码：`REMOTE_PROVIDER_UNSUPPORTED`、`REMOTE_PROVIDER_UPDATING`、
  `REMOTE_NATIVE_OAUTH_UNAVAILABLE`、`REMOTE_LOCAL_ONLY_PROVIDER`、
  `REMOTE_MODEL_SWITCH_ROUTE_CHANGE`；不新增 `REMOTE_MODEL_*` 码。
  进程重启 / material 缓存淘汰后旧 handle 失效时，`[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED]`
  在 `sessionCreateHandler` 归到 `REMOTE_PROVIDER_UPDATING`，提示重试或重建任务。
- **内置 Cindy Meka 的准入分档**：Meka 分支（`resolveRemoteCodexRoute` 的 Meka 准入与
  `assertWrite` 写前校验）只复用 `REMOTE_PROVIDER_UPDATING` / `REMOTE_PROVIDER_UNSUPPORTED`
  这两个既有码，不新增 Meka 专用码；`sessionCreateHandler` 把
  `[REMOTE_PROVIDER_UPDATING]` 归为**可重试**、`[REMOTE_PROVIDER_UNSUPPORTED]` 归为**永久
  不可用**：
  - 瞬时／可重试（`[REMOTE_PROVIDER_UPDATING]`）：没有供给服务或当前凭证租约、租约已
    abort（正在重领）、owner 作用域变化 / 正在切号、供给快照非 `ready`（连接中或空目录）、
    PSB 会话状态读取失败／超时／状态 store 未装配、MCPR 实例列表读取失败、读状态期间供给
    被换掉，以及准入或写前校验期间目录里的 Meka provider 消失（来源正在重建）。它们表示
    「这一刻还确认不了」，用户稍后重试即可。
  - 永久（`[REMOTE_PROVIDER_UNSUPPORTED]`）：SSH transport（不回落网关）、未显式选择、
    device-link invoke 来源、PSB 会话非本人创建或非本人当前占用、工作区不可写（他人占用／
    客户端离线／未就绪）、MCPR 实例不属于本账号或未运行、所选型号或档位不在当前供给目录
    （含被停用）、PSB 会话处于需要重绑的终态、endpoint 为 loopback／localhost／非 HTTPS
    （远端一定不可达）。
- **MCPR 与 PSB 是不同准入事实**：MCPR 没有服务端会话/工作区/占用记录，不得为“统一”而
  复制 occupancy 断言；PSB 的本人占用/工作区可写校验也不得因 MCPR 分支而删除。
- `providerId` 先 `trim` 归一化再判来源：显式来源可能是 `" meka "` 这类带空白的输入，入口
  只归一化一次，后续分支、routeKey 与错误信息都使用同一个值；否则会先命中 Meka 分支，再被
  未归一化的字符串比较误拒。
- `session.status === null` 按共享契约视为「未知」并放行（会话状态口径见
  [PSB 远程会话 transport](psb-remote-session-transport.md)）：准入只拒
  `psbSessionNeedsRebind(status)` 为真的终态。真正失效的会话会在建隧道时以
  `[PSB_SESSION_STOPPED]` 等可行动错误 fail closed，因此「PSB 下发了客户端还不认识的
  状态词」不得在准入阶段变成永久拒绝。
- **普通 route** 的路由变更：`setModel` 重新解析并比较 `routeKey`；不同则抛
  `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`，由 `runtimeSetModel` / `register` 映射；同 route
  只换模型放行。内置 Cindy Meka 的 routeKey 固定含 session／remoteHost／model／lease
  revision，换模型必须重建远端任务（`[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`）。
- 档位是两条 Meka transport 的有意差异：本机 Meka Responses 代理遇到不支持的
  `reasoning.effort` 时**舍弃该字段继续发送**（保留其它 `reasoning` 字段）；PSB / MCPR
  远端 Meka 在 `writeLine` 前置校验里对非法档位直接**拒绝该回合**（fail-closed），避免静默
  改变用户已选档位。

## 4. Codex bridge 装载

`buildTunnelRemoteCodexBridgeHeader` 接受 Host 传入的 material（gateway 走旧装配，api-key
分支如下）：

- `model_provider` 继续用 `cindy_gateway` id（兼容已有远端 thread 元数据），只替换 target；
- 只声明一个 provider 块：
  - `name="Cindy Provider"`（**不能是 `"OpenAI"`**，否则 Codex 会尝试远端压缩）；
  - `base_url=<route.endpoint>`；
  - `wire_api="responses"`；
  - `env_key="XDT_CODEX_ROUTE_API_KEY"`（值只在 bridge `env`）；
  - `supports_websockets=false`；
- **不声明** `cindy_summary` / `cindy_codex` / `cindy_openai` 网关块；
- 保留 `features.code_mode_only=true`、`features.enable_request_compression=false` 与
  capability MCP 的 `-c`；
- 非密钥 header → `model_providers.<id>.http_headers.<name>=<value>`；
- 密钥 header → `model_providers.<id>.env_http_headers.<name>="<ENV_NAME>"`，值进 `env`；
- header 名/值用既有 TOML 转义，并剥 CR/LF；
- **任何 key 不得进入 `extraArgs`**（bridge 会打印完整 args；远端 `ps` 可见）。

## 5. 凭据边界

- 组织 BYOK 使用 `/api/model-access/byok/credentials` 下发的 **provider 级 member key**；
  不是“本次模型可用”，而是该 Provider 下所有模型直到轮换。
- 用户 API key 同样是 provider 级长期 key。P1 **不新增**“允许被远程调用”闸门：该开关的
  语义是“别人/我的其他电脑调用这台电脑上的 Provider”，与本场景方向相反；P1 以“用户在远程
  工作区显式选择该来源”为同意，并在产品文档/后续 UI 说明 key 会下发到远端工作区。
- 订阅 OAuth / refresh token 永不下发。
- 内置 Cindy Meka 的 supply key 是 PSB 签发的**短期委托**（带 `expiresAt`、进程内拒绝
  指纹），Host 只留在内存 material；`routeKey` 只含 lease revision 摘要。租约到期/轮换/
  owner 切换会 abort 已建立 transport；已复制到远端进程的 key 仍无法由本机撤销（与 BYOK
  同一边界，重建远端任务才换 key）。
- Provider 分享不在本矩阵内：分享是 `agentDeviceId='share:<id>'` 的运行位置，PSB/MCPR 草稿
  已结构排除，不会出现在本机 Provider 目录。
- key 生命周期 = 远端进程生命周期：本机关闭不影响已建立隧道里的远端进程；key 轮换/撤销没有
  远端刷新通道，P1 需要重建任务才生效（P2 scoped credential 再补）。
- 日志/错误只含 provider id、model、endpoint host、auth kind；不记录 key、header 值。

## 6. 已知边界与后续

- **Orca 远端 Worker**：P1 继续 gateway-only（`orcaWorkerCreationService` 现有 `xd` 强制），
  非网关来源返回既有 `PROVIDER_ROUTE_UNAVAILABLE`；P2 与普通任务统一。
- **渲染层矩阵（2026-12-04 第一版）**：`remoteCodexAvailability.ts` 的 placement 判据已被
  模型选择器消费——`ChatInput` 把 `remoteHostId` 分类成 `psb` / `mcpr` / `ssh`，隧道
  transport 上不可直接表达的来源在列表里置灰并在统一面板给出原因（订阅/代理/loopback
  分别复用既有远端错误文案）。`ssh` 仍按“远端主机有自己的登录态”不套用本机目录矩阵。
  完整 placement 矩阵（Claude/Pi 共用、跨 device-link）仍留到 P2。
- **OpenAI-Codex 订阅来源（ChatGPT/Codex OAuth）**：远端不可直接表达，本轮**不**下发
  OAuth token。选择器在选择前置灰并提示；主进程仍以
  `[REMOTE_NATIVE_OAUTH_UNAVAILABLE]` fail closed。要真正可用，需要 MCPR/PSB 新增受鉴权的
  HTTP forward/proxy mode（或服务端按 provider/model 签发可撤销 scoped credential），
  属于跨仓协议变更；本仓不擅自发明隧道帧。

#### 6.1 订阅/OAuth 来源的控制端代理方案（待协议，未实现）

目标：让远端 Codex 能使用只在控制端成立的鉴权/改写能力（ChatGPT 订阅、`oauth-token`、
openai-chat 桥、requestPath/modelIdRewrite、自定义 header、loopback），同时**不把 token、
refresh token 或自定义 header 值写到远端**。

推荐方案（控制端 egress，需 MCPR/PSB 协议支持）：

1. 远端 capability bundle 启动一个只监听 `127.0.0.1` 的极小 Responses 代理，Codex spawn
   的 `model_providers.<id>.base_url` 指向它；它不是通用 HTTP 代理，只接受
   `POST /responses` 与允许的模型。
2. 代理把请求通过**现有已鉴权 agent tunnel** 转发给控制端（新的 framed RPC，例如
   `http_forward`：requestId / method / path / 受限 header 白名单 / body 流 / cancel）。
   远端→控制端方向用隧道既有身份，不新增可被远端伪造的 bearer。
3. 控制端收到后走本机既有 provider 路由（`resolveSessionRoute` / 本地 bridge），用本机
   OAuth/headers 发真实上游，再把响应流按同一帧回传；连接关闭/租约撤销即中止上游请求。
4. 计费/归属保持在控制端；远端进程只看到 `127.0.0.1` 代理地址，看不到端点、token 或
   header 值。
5. 失败语义：控制端离线/未登录 → 429/503 + 可行动错误；模型未授权 → 403；不支持的方法
   一律拒绝（不是开放正向代理）。

替代方案：服务端签发按 provider/model 限定、短 TTL 可撤销的 scoped credential（P2 已有
`expiresAt` 预留）。对 ChatGPT 订阅后端通常不可行（其鉴权不接受第三方 scoped key），因此
不能替代 egress 代理。

在协议落地前，产品行为保持：隧道远端上的订阅/OAuth 来源在选择器里 disabled + 原因，
主进程 fail closed；**不得**把 OAuth token 塞进 bridge `env` 充数。
- **Provider 分享**：保持“Agent 在分享者电脑运行”；不在 PSB 上委托 key；如产品需要，P3 用
  scoped share token 或来源电脑代理。
- **服务端 scoped credential**：P1 预留 `expiresAt`/失败语义；P2 由 Server 仓签发 TTL、按
  provider/model 限定、可撤销的凭证。
- **未验证项**：
  - 真实 PSB/MCPRouter 上组织 BYOK 的 **2xx** 尚未观测：PSB 回执已确认 `cc-mgr 0.0.12`、
    `codex-package 0.166.0` 与 Cindy pin 一致，`model_providers` 六字段（含
    `http_headers` / `env_http_headers`）在 0.166.0 通过配置解析；PSB 不需要改代码。
    仍需持有组织 BYOK 的账号在 test 客户端发起一轮，确认上游 2xx。
  - BYOK provider 的 `inferenceBase/v1` 实际可达性：回执只验证了网关 host
    `https://llm-api.cindy.com.cn/v1` 可达；BYOK endpoint 由 provider credential 动态给出，
    需在真实会话中从 `codex-bridge.log` 的 `base_url=` 取值后验证；
  - `originator: cindy` 与 Codex 自带 originator 的叠加行为；
  - Windows/macOS 远程客户端的 codex 0.166.0 实装（回执只核了 linux-x64）；
  - 单文件 codex 0.159.2 回落路径（当前 manifest 有 `codexPackage`，未触发）。

## 7. 验证

- `remoteCodexRoute`：gateway / 组织 BYOK / 用户 key / 订阅 / openai-chat / requestPath /
  modelIdRewrite / loopback / mutation / 缺 key；断言 routeKey 不含明文 key、BYOK 不读
  gateway key、错误 marker 正确。
- `remoteCodexRoute` 的本批 Meka 用例（与代码同批交付，按文件登记）：SSH transport 拒绝、
  PSB 上非本人创建或占用的会话拒绝、MCPR 上成功路由与实例/租约/owner 作用域分档、密钥只留
  主进程 material 而不进 handle／routeKey／错误、`assertWrite` 对型号/档位做前置校验
  （跨型号即拒绝该回合）、租约变化后旧 route 失效。本节不列举具体用例名，用例数与通过状态
  见 §7.2 / §7.3。
- `remoteCodexAvailability`：gateway / BYOK / 用户 key / 订阅 / openai-chat / requestPath /
  modelIdRewrite / modelInterface / custom headers / loopback / 缺 key；managed Meka 仅在
  `psb` / `mcpr` 可表达；每个不可用原因映射到 `control-plane-proxy` 或 `disabled`。
- `mcprCodexCapability`：gateway route 参数逐字节不变；BYOK route 只含一个 provider 块、
  name≠OpenAI、key 只在 `env`、`extraArgs` 不含 key；`originator` 只进 `http_headers`。
- `maker-core`：route handle 传到 transport；同一 remoteHostId 不同 routeKey 不共享 host；
  切模型跨 routeKey 抛 `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`；BYOK 走 `provider-oauth`。
- 交付门禁：`pnpm test:unit:related`、涉及 package 的 `typecheck`、`pnpm check:dev-docs`、
  `pnpm check:test-hygiene`；真实 PSB 验收按 §6 未验证项登记。

### 7.1 P1 验证现状（2026-11-30）

- 通过：`remoteCodexRoute` 22 例、`remoteCodexAvailability` 9 例、
  `mcprCodexCapability` 18 例、`remoteCcQueryFactory` 17 例、
  `remote-session-routing` 40 例、`sessionCreateHandler` 21 例、maker-core
  `codex/index.test.ts` 1250 例；desktop / maker-core typecheck；`check:dev-docs`；
  `check:test-hygiene`。
- `pnpm test:unit:related` 未全绿：桌面全量里有 6 个存量/并发失败文件（sessionStartingStore
  源文本、mekaDevPlugins 临时目录、ImageLightbox、FolderPicker ConfirmDialogProvider、
  TodaySpendChip 焦点、sharedMenuCallers 参数），maker-core 的 Pi cleanup 用例并发下偶发失败、
  单文件重跑通过。它们都不在本次模型路由改动路径上，按“存量问题不擅自修复”口径登记。
- 真实 PSB/MCPRouter 的 BYOK 2xx、远端 codex 对 `http_headers` / `env_http_headers` 的支持、
  `originator` 叠加、PSB 网络可达性仍未验证。
- 2026-11-30 PSB 只读回执已确认：`cc-mgr 0.0.12` / `codex-package 0.166.0` 与 Cindy pin
  一致，`model_providers` 六字段通过 0.166.0 配置解析，PSB 不需要改代码；BYOK endpoint 与
  改后一轮 2xx 仍待持有组织 BYOK 的账号在 test 客户端发起。

### 7.2 内置 Cindy Meka 准入验证现状（2026-12-02）

- 通过：`remoteCodexRoute.test.ts` 36 例（§7.1 的 2026-11-30 基线为 22 例；本批 Meka 准入
  13 例，本批加固新增 loopback 双尾点拒绝 1 例）、`codexProxyHost.test.ts` 388 例、
  `pnpm --filter desktop run typecheck`、`pnpm check:test-hygiene`。
- 新增用例已覆盖：分档错误码（瞬时 `[REMOTE_PROVIDER_UPDATING]` 与永久
  `[REMOTE_PROVIDER_UNSUPPORTED]`）；成功路径的 handle 只含 routeKey／credentialMode／
  `mekaExactModel`，`endpoint` 与 `apiKey` 只留在 Host 内存的 material（用于构造 bridge
  header／env），不进 handle、routeKey、错误信息、IPC 与目录；`readRemoteCodexRouteMaterial`
  校验 `remoteHostId` 与 `mekaExactModel`；`assertWrite` 拒绝跨型号，租约 abort 后拒绝继续写
  （归可重试分类）；准入拒绝矩阵——非 `psb:` transport、device-link invoke、他人占用或非本人
  创建、工作区不可写、会话终态、loopback／localhost／非 HTTPS endpoint、目录里没有所选型号。
- loopback／本地主机判定已改为**去掉全部尾点后判定**（`https://localhost../v1` 这类输入在只去
  一个尾点的旧实现里会漏判），与 Meka 供应侧的主机归一化口径一致；新增的 1 例即断言该输入被
  永久拒绝且不物化可用 material。
- **未覆盖（只登记，不得宣称已验证）**：准入与 `assertWrite` 对档位（`mekaSelectedEffort`、
  `effort`／`reasoningEffort`）非法值的拒绝；目录里 Meka provider 被停用／消失的分支。
- **`mekaScope` 交接线**：远端 transport 的消费侧已由 `mcprCodexTransport.test.ts` 覆盖
  （6 例，本批 +2：写前逐行 `assertWrite` 拒绝且不写底层流、租约 abort 后关流恰好一次）；
  但 `maker-host/index.ts` 把路线 material 的 `mekaScope: routeMaterial?.mekaLease` 透传给
  transport 的这一行仍未覆盖——删掉该行不会让任何用例变红（选项 optional，typecheck 也不拦）。
  MCPR 分支本轮同样接线（`mekaLease` → `mekaScope`），同样只有 transport 侧用例。
- `codexProxyHost.test.ts` 388 例是本机 Codex 代理的回归基线，不覆盖 PSB/MCPR 链路。
- **未验证**：真实 PSB Meka 准入（真实 Connection JWT、上游 2xx）仍未实机验证。需在更新后
  的 Desktop 上由持有效 PSB 身份的账号走完「本人占用的 PSB 工作区 → Codex → Cindy Meka
  型号 → 发送」，确认 tunnel 建立且首轮推理 2xx；在此之前只登记合成用例与类型检查结论。

### 7.3 内置 Cindy Meka 的 MCPR 准入验证现状（2026-12-04）

- 通过：`remoteCodexRoute.test.ts` 46 例（含本批 MCPR Meka 10 例与 MCPR BYOK 1 例）、
  `remoteCodexAvailability.test.ts` 26 例（含 managed-supply / placement 新用例）、
  `agent-input-coordinator.test.ts` 的「PSB/MCPR Meka owner input guard」4 例（send/steer/
  enqueue，PSB + MCPR 双路由）、`unifiedModelPanelRendering.test.tsx` 新增 1 例（MCPR
  选择器置灰 + 原因）；`pnpm --filter desktop run typecheck` 通过。
- 新增覆盖：MCPR 成功路径（handle 无秘密、material endpoint/key、`mekaLease.transport ===
  'mcpr'`、实例读取一次）；routeKey 随 session/远端/型号/租约 revision 变化；`assertWrite`
  跨型号、`collaborationMode.settings.model` 跨型号、非法档位拒绝、合法档位放行、租约 abort
  后 `[REMOTE_PROVIDER_UPDATING]`；owner 作用域变化/切号边界；实例 `unavailable` 永久拒绝、
  实例列表读不到可重试；未显式选择不接管；device-link / 缺会话 / 畸形实例 id；目录缺型号
  与 loopback 双尾点；PSB 分支仍拒绝他人占用。
- **未覆盖（只登记，不得宣称已验证）**：
  - `maker-host/index.ts` 的 MCPR `mekaScope` 透传行（同 §7.2 的交接线）；
  - 真实 MCPRouter 实例 + 真实 supply key 的端到端首轮推理 2xx；
  - 目录里 Meka provider 被停用/消失时的 MCPR 分支（PSB 已有同类覆盖）；
  - SSH 主机的旧订阅直连提示文案未改（仍用“SSH 远程会话”口径，属既有行为）。

