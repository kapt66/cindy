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
- 其它来源（订阅 OAuth、`oauth-*`、`openai-chat` 本地桥、loopback、自带 requestPath /
  modelIdRewrite）继续拒绝，复用既有错误码；
- Orca 远端 Codex Worker 在 P1 仍保持 gateway-only（现有 `xd` 强制不放开），并在文档中
  登记为已知边界；
- 渲染层的“置灰 + 原因”矩阵、Provider 分享代理、服务端 scoped credential、route refresh
  留到 P2/P3。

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
4. 用 `resolveProviderRouteDecision(providerId, 'codex', readClaudeApiKey(), model, sessionId)`
   取得 `decision`：   - 返回 null 且 route mutation 窗口 → `[REMOTE_PROVIDER_UPDATING]`；
   - 无 `decision` / 无 `upstreamOverride` / 无 Bearer key → `[REMOTE_PROVIDER_UNSUPPORTED]`；
   - endpoint 取 `decision.upstreamOverride`（BYOK 为 `inferenceBase/v1`）；
   - key 从 `decision.headerOverride.authorization` 的 `Bearer ` 取出；
   - 其余 `headerOverride` 作为远端额外 header（密钥走 env）；
   - `forceCindyCodexOriginator` 为真时补 `originator: cindy`；
   - `credentialMode='provider-oauth'`。
5. `routeKey`：`hash(providerId | endpoint | authKind | keyFingerprint | headerFingerprint |
   credentialRevision)`，**不含 model**；key 只以 SHA-256 摘要参与，不进日志/错误。
6. Material 存在 Host 内存（有界，按 `routeKey`），`getRemoteCodexTransport` 按 handle 取用；
   进程重启后重新解析。

### 3.3 准入与错误

- 主进程是最终裁决方：`startSession` / `setModel` / `sessionRuntimeSelectionApply` 都走同一
  解析器；P1 不在渲染层新增第二套矩阵。
- 复用既有 IPC 码：`REMOTE_PROVIDER_UNSUPPORTED`、`REMOTE_PROVIDER_UPDATING`、
  `REMOTE_NATIVE_OAUTH_UNAVAILABLE`、`REMOTE_LOCAL_ONLY_PROVIDER`、
  `REMOTE_MODEL_SWITCH_ROUTE_CHANGE`；不新增 `REMOTE_MODEL_*` 码。
  进程重启 / material 缓存淘汰后旧 handle 失效时，`[REMOTE_CODEX_ROUTE_NOT_MATERIALIZED]`
  在 `sessionCreateHandler` 归到 `REMOTE_PROVIDER_UPDATING`，提示重试或重建任务。
- 路由变更：`setModel` 重新解析并比较 `routeKey`；不同则抛
  `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`，由 `runtimeSetModel` / `register` 映射；同 route
  只换模型放行。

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
- Provider 分享不在本矩阵内：分享是 `agentDeviceId='share:<id>'` 的运行位置，PSB/MCPR 草稿
  已结构排除，不会出现在本机 Provider 目录。
- key 生命周期 = 远端进程生命周期：本机关闭不影响已建立隧道里的远端进程；key 轮换/撤销没有
  远端刷新通道，P1 需要重建任务才生效（P2 scoped credential 再补）。
- 日志/错误只含 provider id、model、endpoint host、auth kind；不记录 key、header 值。

## 6. 已知边界与后续

- **Orca 远端 Worker**：P1 继续 gateway-only（`orcaWorkerCreationService` 现有 `xd` 强制），
  非网关来源返回既有 `PROVIDER_ROUTE_UNAVAILABLE`；P2 与普通任务统一。
- **渲染层矩阵**：P1 不新增置灰原因通道；不可表达来源由主进程在启动/切模型时给既有 IPC
  文案。P2 再与 Claude/Pi 共用 placement 矩阵。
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
- `mcprCodexCapability`：gateway route 参数逐字节不变；BYOK route 只含一个 provider 块、
  name≠OpenAI、key 只在 `env`、`extraArgs` 不含 key；`originator` 只进 `http_headers`。
- `maker-core`：route handle 传到 transport；同一 remoteHostId 不同 routeKey 不共享 host；
  切模型跨 routeKey 抛 `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`；BYOK 走 `provider-oauth`。
- 交付门禁：`pnpm test:unit:related`、涉及 package 的 `typecheck`、`pnpm check:dev-docs`、
  `pnpm check:test-hygiene`；真实 PSB 验收按 §6 未验证项登记。

### 7.1 本轮验证现状（2026-11-30）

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
