# 远程模型路由与来源可委托矩阵（计划草案）

> 状态：**已独立审查并修订**；P1 实施契约见
> [`docs/dev-rules/remote-model-route.md`](../dev-rules/remote-model-route.md)。
> 产品行为已同步到 `docs/product-rules/psb-remote-workspace-sessions.md` 与相关专题。
> 本文保留计划与决策背景；与契约冲突处以契约文档为准（§2.1 的 `apiKey` 草案已作废）。
>
> 背景问题：远程工作区（`psb:`）/ MCPRouter（`mcpr:`）的 Codex 会话使用组织 BYOK
> Provider（模型 ID 形如 `byok-openai-codex/...`）时，网关返回
> `403 platform key cannot call a model from another usage source`。本地同一模型可用，
> 因为本地 Codex 走 Provider route；远程 Codex 固定 `gateway-key`，只带本机 `xd` key。

## 1. 目标

1. 建立一套**由本机 Host 拥有**的远程模型路由契约：本地、SSH、MCPR、PSB 与
   Claude Code / Codex / Pi 共用同一套 route 解析与准入。
2. 让可委托的来源（`xd` 网关、组织 BYOK、用户 API Key）在 `psb:` / `mcpr:`
   上真正可用：Codex 不再硬编码 gateway key，而是使用该来源的 endpoint、鉴权与
   模型 ID。
3. 让不可委托的来源在**选模型 / 启动**阶段得到可行动拒绝，而不是把请求打到网关才
   出现 403。尤其：
   - Provider 分享：Agent 必须在分享者电脑运行，PSB 工作区天然不可用（不在本机
     Provider 目录 / 矩阵内，不需要靠前缀识别）；
   - 本机订阅 OAuth / 本机登录：不复制 token；
   - loopback / 仅本机可达 Provider：远端不可达；
   - 远端无法表达的 wire protocol / requestPath / modelIdRewrite。
4. 凭据最小化：远端只拿到本次 route 所需 key；P1 使用现有 Provider 级 key（用户在远程
   工作区显式选择即同意，不新增「允许被远程调用」开关），只在隧道内下发、不落 PSB、
   不进日志；服务端 scoped credential 留 P2。
5. 路由变更可诊断：切换来源/模型导致 credential family 或 endpoint 变化时，重建
   远端 host 或明确要求重建任务，不能继续用旧 key 打新模型。

非目标（本阶段不做）：

- 不把 BYOK 行简单隐藏来"消掉 403"。
- 不把 Desktop OAuth / refresh token 复制到 PSB。
- 不实现 Provider 分享的跨电脑凭据代理；分享仍按"Agent 在分享者电脑运行"。
- 不在 P1 完成服务端 scoped credential；但契约必须为它留出口。
- 不改网关 usage source 校验（那是正确的安全边界）。

## 2. 核心设计

### 2.1 单一 route 契约

新增 transport-neutral 的 route **handle**。草案里的 `RemoteModelRoute` 含
`auth.apiKey`，**已作废**：密钥不进 maker-core，也不经 IPC / handle 传递，只留在 Host 内存
material 里。

```ts
export interface RemoteCodexRouteHandle {
  /** 不含密钥的稳定指纹：providerId / endpoint / auth 家族 / key 摘要 / credential revision。 */
  routeKey: string;
  /** Host 解析出的凭据家族；真实 key 只在 Host 的 material 里。 */
  credentialMode: 'gateway-key' | 'provider-oauth';
}

export interface RemoteCodexRouteInput {
  remoteHostId: string;
  sessionId?: string;
  providerId?: string | null;
  model: string;
}
```

约束：

- `endpoint`、`auth`、`headers`、`wireModel` 全部由 Host 的 route 解析器物化并保存在 Host
  内存（按 `routeKey` 索引），不在 transport 适配层重复判断 Provider 前缀。
- `routeKey` **不含 model**（同一 provider / endpoint / key 上换模型可复用 host），含
  providerId、endpoint、auth kind、key 摘要与 credential revision；只用于比较，不含明文 key。
- 远端只消费 Host 给出的 spawn 配置，不读 Provider 目录、不决定用哪个 key。
- 实际类型定义见 `packages/maker-core/src/interfaces/remote-codex-route.ts`。

### 2.2 来源可委托矩阵

矩阵是主进程的权威判据。**P1 不做渲染层矩阵**（不新增置灰原因通道，不可表达来源由主进程在
启动 / 切模型时给既有错误码）；渲染层统一投影留到 P2。维度：

- 来源类型：`gateway` / `organization-byok` / `user-api-key` / `subscription-oauth` /
  `local-loopback` / `unknown`。`provider-share` **不在本机 Provider 目录 / 本矩阵内**
  （见下方说明）。
- 执行位置：`local` / `ssh` / `mcpr` / `psb`。
- 引擎：`claude-code` / `codex` / `pi`。

P1 结论（Codex 远端）：

| 来源 | `psb:` / `mcpr:` Codex | 说明 |
| --- | --- | --- |
| `xd` 网关 | 允许 | 现有 gateway-key 路径保留，但改由 route 生成（字节不变） |
| 组织 BYOK / `organization` + managed | 允许（可表达时） | `api-key-header` + `openai-responses` + 无 requestPath/modelIdRewrite；**用户在远程工作区显式选择即同意，不新增「允许被远程调用」开关** |
| 用户自定义 API Key | 允许（可表达时） | 同上；Provider 级长期 key，选择即同意 |
| Provider 分享 | 不允许 | Agent 在分享者电脑运行；给"运行位置"错误；**不在 `ProviderView` / 本矩阵内**（PSB/MCPR 草稿已结构排除） |
| 本机订阅 OAuth | 不允许 | 不复制 token；给"仅本机"错误 |
| loopback / 仅本机 | 不允许 | 远端不可达 |
| `openai-chat` 桥接 | 不允许 | 远端没有本地 translator |

SSH 不受本矩阵改变：SSH Codex 有自己的 `CODEX_HOME` 与远端登录，继续走既有远端清单。

**Provider 分享不需要靠模型前缀识别**：分享是 `agentDeviceId='share:<id>'` 的运行位置，不会
出现在本机 Provider 目录，因此不在 P1 的矩阵判定里；Provider 分享代理属 P3。

### 2.3 准入先于传输

所有入口在创建 / 变更远程 Codex 任务前执行同一判定：

- `maker:create-session`（含草稿懒建）
- `maker:set-model`
- `maker:switch-session-agent`
- resume / lazy-create / Goal 恢复 / IM / hook-control
- Orca 远端 worker 创建

失败必须是类型化、可行动的。**审查后决定复用既有 IPC 码，不新增 `REMOTE_MODEL_*` 系列**
（见 §7 第 1 条）：

- `[REMOTE_PROVIDER_UNSUPPORTED]`：来源 / 模型不可在远端使用，或 route 无法物化；
- `[REMOTE_PROVIDER_UPDATING]`：route 解析撞上 Provider 更新窗口；
- `[REMOTE_NATIVE_OAUTH_UNAVAILABLE]`：订阅 / 本机登录（不复制 token）；
- `[REMOTE_LOCAL_ONLY_PROVIDER]`：loopback / 仅本机可达；
- `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`：切模型需要新的 route / host（已存在，复用）。

渲染层统一矩阵 / 置灰原因留到 P2；P1 由主进程（`startSession` / `setModel` /
`sessionRuntimeSelectionApply`）给上述错误码，主进程仍是最终裁决方。

### 2.4 Codex 适配

`buildTunnelRemoteCodexBridgeHeader` 从写死 gateway 参数改为消费 Host material：

- gateway route 继续复用现有 `cindy_gateway` / `cindy_summary` / `cindy_codex` 装配，
  **字节不变**；endpoint 用 `buildCodexGatewayBaseUrl()`（不能用 `routing.upstream`）。
- 非 gateway route **仍用 `cindy_gateway` 作为 `model_provider` id**（兼容已有远端 thread
  元数据），只替换 target，且**只声明一个 provider 块**：
  - `name = "Cindy Provider"`（**不能是 `"OpenAI"`**，否则 Codex 会尝试远端压缩）
  - `base_url = route.endpoint`、`wire_api = "responses"`、`supports_websockets = false`
  - `env_key = XDT_CODEX_ROUTE_API_KEY`（值只在 bridge `env`）
  - 不声明 `cindy_summary` / `cindy_codex` / `cindy_openai` 网关块
- `http_headers` / `env_http_headers`：非密钥 header 可进 `http_headers`（P1 仅
  `forceCindyCodexOriginator` 的 `originator` 走字面头），其余 header 用
  `env_http_headers` 指向 env var；**任何 key 不得进 `extraArgs`**（bridge 会打印完整 args）。
- capability MCP 参数、`features.code_mode_only` 与 request compression 配置保持不变。

`CodexAgent` 在 `createHost` 前通过 Host dep `resolveRemoteCodexRoute` 解析 route，并只把
opaque handle 传给 `getRemoteCodexTransport`。`getHost` 通过 `keyOverride` 把 `routeKey`
放进远端 host 身份（同一 `remoteHostId` 不同 routeKey 不共享 host）。切模型守卫：

- P1：`setModel` 重新解析并比较 `routeKey`，不同即 `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`，
  提示重建任务；同一 route 只换模型放行；
- P2 再做 route 刷新 / host 重建。

### 2.5 凭据策略

- `xd` 网关：继续使用本机 `xd` gateway key；P2 改服务端 scoped credential。
- 组织 BYOK：使用 `/api/model-access/byok/credentials` 下发的 **provider 级 member key**
  （该 Provider 下所有模型直到轮换）；**不新增「允许被远程调用」开关**，用户在远程工作区
  显式选择该来源即同意；只在 bridge header env 中出现，不写 PSB 文件。
- 用户自定义 API Key：同样是 provider 级长期 key 与「选择即同意」；只下发本次 route 所需 key。
- Provider 分享：不下发；Agent 在来源电脑运行；不在本机 Provider 目录 / 矩阵内。
- 订阅 OAuth / refresh token：永不下发。
- 所有日志只记录 provider/model/endpoint host/auth kind，不记录 key/header 值。
- 会话结束/失败：远端进程结束即 env 失效；key 轮换 / 撤销在 P1 需重建任务，P2 的
  scoped credential 支持显式撤销。

### 2.6 文档落点

- 新工程契约：`docs/dev-rules/remote-model-route.md`（route 契约、矩阵、准入、凭据）。
- 产品规则：更新 `docs/product-rules/psb-remote-workspace-sessions.md`
  （模型可用性、错误文案、Provider 分享边界）。
- 传输专题：更新 `docs/dev-rules/psb-remote-session-transport.md` 与
  `docs/dev-rules/mcpr-remote-session-routing.md`，删除"远端 Codex 仅 gateway key"
  的旧限制，改为 route 口径。
- 模型选择器：在 `docs/product-rules/model-selector-unified.md` §4 登记「P1 由主进程准入、
  P2 再做渲染层矩阵」的口径（P1 不改渲染层实现）。
- 迁移总账：`docs/migrations/xdmaker-meka-to-cindy.md` 登记旧限制退场。
- 白名单：`docs/dev-rules/meka-whitelist-verification.md` 增加语义验收项。

## 3. 分阶段

### P1（本交付）

1. `RemoteCodexRouteHandle` 契约（opaque handle，不含 key）+ Host 解析器 + 内存 material。
2. Codex 远端 route materialization（gateway + 组织 BYOK / 用户 API key）。
3. 主进程准入（创建 / 切模型 / 切引擎）；复用既有错误码，不做渲染层矩阵、不新增 12 locale。
4. route change 守卫（`routeKey` 进 host key；拒绝跨 routeKey 切模型）。
5. 单元/守卫/集成测试 + 文档。

### P2（后续）

- 渲染层统一矩阵 / 置灰原因 / 可行动文案（与 Claude / Pi 共用 placement 矩阵）。
- 服务端签发 scoped credential（TTL、撤销、按模型/来源限定）。
- route refresh / 远端 host 重建，无需重建任务。
- 远端 Provider 分享（如产品需要）使用 scoped share token 或来源电脑代理。

### P3（统一）

- 远端 Claude / Pi 迁到同一 route 契约。
- 删除各 transport 的 gateway-only 特判。
- 用量记账按 route 的 `credentialSource` 归属。

## 4. 代码落点

| 区域 | 变更 |
| --- | --- |
| `packages/maker-core/src/interfaces/` | 新增 `RemoteCodexRouteHandle` / `RemoteCodexRouteInput`（opaque，不含 key，不新增错误码） |
| `packages/maker-core/src/agents/codex/index.ts` | `createHost` 前解析 route、只传 handle、`routeKey` 进 host key、切模型守卫 |
| `apps/desktop/src/main/maker-host/` | 新 `remote-codex-route.ts`（解析 + 内存 material）；`getRemoteCodexTransport` 接收 handle |
| `apps/desktop/src/main/maker-host/mcpr-codex-capability.ts` | bridge header 消费 material；gateway 字节不变；删除硬编码 gateway key |
| `apps/desktop/src/main/maker-ipc/` | 创建 / 切模型 / 切引擎准入；复用既有错误码映射 |
| `apps/desktop/src/renderer/lib/` + `ModelSelector.tsx` | **P2**：矩阵投影、禁用原因、toast |
| `packages/model-providers/` | **P2**：若需要，共享纯 capability 判定（source/auth/wire） |
| `apps/desktop/src/renderer/i18n/locales/*` | **P2**：矩阵 / 置灰文案所需的 locale |
| tests | route 解析、header 形状、准入、切模型、无 key 泄漏 |
| docs | 上述文档落点 |

## 5. 测试与验收

必须覆盖（P1 以主进程 route 解析器为入口；渲染层矩阵在 P2）：

1. route 解析矩阵：`ssh | mcpr | psb` × `gateway | organization BYOK | user API key |
   subscription / oauth | openai-chat | loopback | requestPath / modelIdRewrite` ×
   `可表达 / 不可表达`；SSH 返回 `null` 且行为不变。
2. Codex bridge header：gateway route 仍生成原参数（逐字节）；BYOK / 用户 key route 只声明
   一个 provider 块、`name ≠ "OpenAI"`、endpoint/key 来源正确，不再读 gateway key。
3. BYOK / 用户 key 的 route 能被 `psb:` / `mcpr:` 消费；单测断言 header 形状与 key 去向；
   真实 PSB 上的上游 2xx **登记为未验证**（见契约 §6），不把「不出现 403」当通过。
4. 准入：订阅 / chat 桥 / loopback / requestPath / modelIdRewrite 在创建和切模型时给既有
   类型化错误；不发出远端请求、不出现网关 403。
5. 切模型：跨 routeKey 被拒绝（`[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`）；同 route 只换模型
   放行；同一 remoteHostId 不同 routeKey 不共享 host。
6. 安全：key 不进 `extraArgs` / 日志 / IPC 返回值 / session 行 / PSB 文件；错误只含
   provider/model/endpoint host/auth kind。
7. 回归：本地 Codex、SSH Codex、远端 Claude/Pi、Meka 注入、模型选择器现有测试。

交付门禁：

- `pnpm test:unit:related`
- 涉及的每个 package `pnpm --filter <name> run --if-present typecheck`
- 纯文档改动 `pnpm check:dev-docs`
- 风险触发时补充 `pnpm test:unit` / guard / UI 检查
- 最终 review 整体 diff。

## 6. 风险与开放问题（2026-11-30 审查时提出；裁决见 §7）

> 下列问题保留为决策背景；逐条结论见 §7，与
> [`remote-model-route.md`](../dev-rules/remote-model-route.md) 冲突时以契约为准。

1. **组织 BYOK key 下发安全**：P1 用现有 member key 是否可接受？是否必须等 P2 的
   scoped credential？是否要求 Provider 的"允许被远程调用"开关？
2. **Provider 分享识别**：如何从 ProviderView 稳定区分"本机组织 BYOK"与"别人电脑
   分享来的 Provider"？是否已有 device/share 元数据可复用，避免用模型前缀猜？
3. **host 复用 / 切模型**：P1 拒绝跨 route family 切模型是否足够？routeKey 是否应
   进入 host key，避免同一 remoteHostId 复用旧 transport？
4. **Codex app-server 配置**：非 gateway provider 的 `model_provider` / summary /
   compaction / capability MCP 参数如何组合？是否需要禁用远端压缩？
5. **自定义 header**：`env_http_headers` 能表达哪些 Provider header？`headerDelete`、
   `x-api-key`、`authorization` 在 codex provider 配置中的映射是否完整？
6. **SSH 边界**：矩阵是否只对隧道 transport 生效，避免影响 SSH 自己的远端登录？
7. **文案/交互**：置灰 + 原因 vs 隐藏；Provider 分享的"运行于某电脑"文案如何与
   现有"允许被远程调用"设置一致；12 locale 的术语是否已存在。
8. **旧 PSB bundle**：PSB 侧 codex bridge 是否支持新增的 `http_headers` /
   `env_http_headers` / 自定义 provider id？需要跨仓确认还是只改协议内部参数？
9. **离线自治**：P1 下发凭据后，本地 Cindy 关闭时远端模型调用是否继续工作？
   是否需要在文档中明确（应继续，因为 key 在远端进程内）。
10. **服务端配合**：P2 scoped credential 需要 Server 仓改动；本仓是否先留接口、
    不阻塞 P1？

## 7. 审查结论（2026-11-30）

独立审查后，P1 以 [`docs/dev-rules/remote-model-route.md`](../dev-rules/remote-model-route.md)
为实施契约。与本文草案的差异：

1. **错误码复用，不新增 `REMOTE_MODEL_*` 系列**：使用既有 `REMOTE_PROVIDER_UNSUPPORTED` /
   `REMOTE_PROVIDER_UPDATING` / `REMOTE_NATIVE_OAUTH_UNAVAILABLE` /
   `REMOTE_LOCAL_ONLY_PROVIDER`；跨 routeKey 切模型复用已存在的
   `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`。因此 P1 不改 12 locale、不加新错误码文案。
2. **route handle 不含密钥**：maker-core 只持有 opaque handle（`routeKey` +
   `credentialMode`），endpoint / key / headers 留在 Host 内存，按 `routeKey` 取用；§2.1 的
   `auth.apiKey` 草案作废。
3. **`routeKey` 进 host key**：`getHost` 通过 `keyOverride` 把 `routeKey` 放进远端 host
   身份，同一 `remoteHostId` 不同 routeKey 不共享 host；`routeKey` 不含 model，同一
   provider / endpoint / key 上换模型可复用 app-server。
4. **`xd` endpoint 用 `buildCodexGatewayBaseUrl()`，不能用 `routing.upstream`**
   （`xd` 的 upstream 是占位 `xd-gateway.invalid`）。
5. **非 gateway route 的 provider 块**：仍用 `cindy_gateway` 作为 `model_provider` id
   （兼容已有远端 thread 元数据），只替换 target；`name="Cindy Provider"`（不能是
   `"OpenAI"`，否则 Codex 会尝试远端压缩）、`wire_api="responses"`、
   `env_key="XDT_CODEX_ROUTE_API_KEY"`、`supports_websockets=false`；不声明
   `cindy_summary` / `cindy_codex` / `cindy_openai`；key 只进 bridge `env`，非密钥 header
   优先字面 `http_headers`（P1 仅 `originator`），其余 header 走 `env_http_headers`。
6. **Orca 远端 Worker P1 仍 gateway-only**：保留现有 `xd` 强制，非网关来源给既有
   `PROVIDER_ROUTE_UNAVAILABLE`；登记为明确边界，P2 与普通任务统一。
7. **密钥同意语义**：不新增「允许被远程调用」开关。组织 BYOK / 用户 API key 是 Provider
   级长期 key；用户在远程工作区显式选择该来源即视为同意，产品与凭证文档必须说明 key 会
   下发到远端工作区；P1 轮换 / 撤销需重建任务。
8. **Provider 分享不在 `ProviderView` / 矩阵内**：分享是 `agentDeviceId='share:<id>'` 的
   运行位置，已结构排除，不需要靠模型前缀识别；分享代理留 P3。
9. **P1 不做渲染层矩阵**：主进程在启动 / 切模型 / 切引擎时是最终裁决方；置灰原因、Provider
   分享代理、服务端 scoped credential、route refresh 均为 P2/P3。
10. **能力表口径**：`remote-session-routing.ts` 的 `codexCredentialMode='gateway-key'` 保留为
    **无 route 时的 fallback**，route 解析后以 `credentialMode` 覆盖。
