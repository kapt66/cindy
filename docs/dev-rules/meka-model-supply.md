# Meka 模型供应与会话菜单过滤

## PSB 依赖边界

主进程的 `main/meka-psb/mekaPsbModelAccess.ts` 统一处理模型相关 PSB 操作的身份和部署绑定、
固定方法与路径、Bearer 请求和有界响应读取。它复用现有地址与 Connection 身份解析，不指向网页。
模型供应、会话名单各自消费类型化操作，不互相导入；后者不调用领取接口。Sub2API 模型发现仍是
另一个受保护的凭证边界，不能携带 PSB 的 Connection Bearer。

插件侧迁移沿用同一边界，见 [PSB 宿主接入](./meka-psb-host-access.md)。

## 独立供应

Meka 模型来源的固定 ID 是 `meka`。它不改写 Cindy AI（`xd`）、OpenAI-Codex 或其他供应商的
目录、凭证和设置。Desktop 主进程调用 PSB `POST /api/meka/sub2api/key`，没有请求体或
身份参数；它是可能创建 Key 的领取接口，不是 `/cindy-meka/supply` 网页。PSB 路由从
已验签的请求身份取本人；客户端从成功体读取 `data.baseUrl`、`data.apiKey` 和
`data.config.expiresAt`，不把分组 ID 当作模型能力声明。
共用现有 PSB 地址选择（`CINDY_MEKA_PSB_HOST` 启动期白名单）及 Connection audience
`<orgSlug>:meka-submit`，没有新 audience。未登录、非组织身份或账号切换中不能领取。

领取与模型发现是分开的边界：Connection Bearer 只发往所选 PSB 部署；Sub2API Key 只发往
领取回包所给 Base URL 对应的模型发现端点。两边都只允许 HTTPS，不接受重定向、用户信息、
查询串或片段；PSB 正式/联调主机不能作为 Sub2API 目标。该比较在 URL 解析后按归一化主机名
（去掉**全部**尾点（`\.+$`）、统一小写）进行：`https://<PSB_HOST>./v1`、
`https://<PSB_HOST>../v1`（双尾点）、`https://<PSB_HOST>%2E/v1` 等写法仍返回
`psb/invalid-url`，不会把 Key 发往该地址。允许目标是经受信 TLS 验证的内网
HTTPS；没有 HTTP 开发例外。目录复用既有发现地址推导和 metadata 解析器，保留已声明的协议
字段，不按模型名字推断 Responses / Messages 支持；重复 ID 或畸形清单不生成模型。Node
主进程需能访问两个服务并信任它们的 TLS 证书。

**网络边界（当前实现，已知限制）**：领取、模型发现、会话菜单过滤等 PSB／Sub2API 请求，
以及本机 Meka Responses 推理代理的上游请求，都由主进程 Node 直连（`globalThis.fetch`），
不走统一 outbound fetch，因此不受系统代理／PAC 影响；请求目标分别限定为所选 PSB 部署与
领取回包给出的 HTTPS Base URL，本机推理代理也只发往同一 Base URL。若用户依赖系统代理
出网，需要另行改走统一 outbound fetch 才会生效。

`getMekaModelSupplyService()` 是 Desktop 主进程单例。账号生命周期在当前账户的目录就绪后
自动连接；未登录、非组织成员、模拟 UI、共库被动实例和同 ID 冲突都不领取。设置、目录状态
读取和打开任务不会发起领取。首次启动错开 0–30 秒；同一范围连接、复领和兼容旧入口
共用在途请求与冷却窗口。签发 Connection JWT、PSB 领取及模型发现共用 40 秒总预算。
仅首次 PSB 领取明确收到 401 时，清理仍等于本次发送值的缓存 JWT，重新取 JWT 并同轮重放一次。
403、429、5xx、传输异常和超时不重放领取。切换作用域或超时后的签发结果不能继续发起领取。
首次接通、到期或拒签后的恢复失败会安排最多三次后台重试，间隔 1、5、15 分钟并加
0–30 秒抖动，服务端要求等更久时延后。耗尽后，本机唤醒、窗口聚焦或网络恢复可为当前
不可用连接重新拉起恢复（网络恢复还会跳出 5/15 分钟本地退避；手动点击设置页刷新同样不受
本地 5/15 分钟退避阻塞，但均严格尊重服务端 `Retry-After` 与被拒密钥冷却）。健康或加载中
不额外请求领钥。实现和回归见
[供给生命周期](../../apps/desktop/src/main/maker-host/meka-model-supply.ts)与
[单测](../../apps/desktop/src/main/maker-host/__tests__/meka-model-supply.test.ts)。

有效密钥不做周期复领。首次接通后，兼容激活入口、达到 PSB 给定的
`data.config.expiresAt`（Unix 毫秒，`null` 表示无到期时间），或当前租约被明确拒绝时可向 PSB 重领。
模型清单刷新与领钥解耦（对齐 Cindy AI）：已有有效租约时，`refreshModels()` 直接复用当前
Sub2API Key 请求 `GET /models`，**不重复调用 PSB 领钥接口**；若 `/models` 返回临时错误则保留
已有健康目录（LKG）并向上层报错以进入退避；若返回 401 则撤销旧租约并按冷却恢复重领。
`meka` 纳入内置供应商自动刷新名单（打开设置页 / 模型选择器 / 前台恢复 / 系统唤醒 / 解锁 /
网络恢复，按 30 分钟正常冷却与 5 分钟失败冷却，仅对已连接托管实例触发），并在窗口聚焦时按
5 分钟节流（`MEKA_MODELS_FOREGROUND_REFRESH_INTERVAL_MS`）刷新 `/models`。
到期时停止使用旧租约；复领按下发地址与密钥验证候选模型后才启用新租约。
这不是强制换钥 API：显式调用也可能领回同一把有效密钥，客户端不另建第二把、
停用或撤销服务端密钥。临时故障时保留同账号仍可用的旧连接。
账号代次、成员身份、部署变动或进程退出会终止旧请求、清理凭证并丢弃迟到回包。密钥
只由主进程读取，不经过 IPC、不落盘、不进日志；插件通用网络槽也不允许请求领钥端点。

**被拒／过期密钥指纹**。租约到期、目录发现或本机推理收到明确 401 后，主进程为该 Key 的
指纹记 5 分钟冷却。同一 Key 在冷却期间不会进入目录发现。达到 32 条有效指纹时，新领取
等到最早一条过期。两个在途结果同时占满时，保留最新拒绝并淘汰最早过期项，容量最多 32 条。
冷却结束后仍核对服务端的 Key 到期时间，并重新验证目录。

## Desktop 接通与可执行范围

在模型供应商中选择「Cindy Meka」可以查看连接状态，不需要点「连接」或填入密钥。
符合条件的账号登录后自动更新模型列表，不修改当前默认模型或已有供应商。目录已有同 ID
时不接管该条目。设置页详情头不提供手工连接或改钥，只显示状态及登录／组织身份提示；
模型列表区对齐 Cindy AI 等内置供应商提供手动「刷新模型」按钮（组织账号下可用，走
`refreshBuiltinProviderModels('meka')`，已有有效租约时仅刷新 `/models` 不重复领钥；
未登录或个人账号时不显示）。Meka 不提供菜单或双击重命名，原有停用和恢复入口保留。

Desktop 的供应商标记统一从 `ProviderLogoMark` 渲染用户选定的 C「橙色伙伴」彩色矢量图。
橙黄脸、砖红耳、翘毛和笑眼保留原配色，不随浅色、深色或文字前景变成单色。只在供应商 ID 精确为
`meka` 且目录携带托管 Codex Responses 路由时启用（空上游、`api-key-header`）；这是
托管连接的内部表示，自定义供应商必须提供真实 HTTP(S) 上游。没有该路由的同名或同 ID 项
沿用原供应商商标或首字母。图案在同一图标盒内等比收紧透明边，保留紧凑行的小数尺寸，
不调整按钮、文本、行高、选中或停用样式，也不改 App 图标、型号图标、
远端投影或路由。`ProviderLogoMark.test.tsx` 验证内置身份和自定义边界；隔离的设置与
任务选择器组件用模拟目录验证同名自定义兜底，不需要真实账号或模型请求。标记使用固定
品牌色、不随浅色／深色变化，未做两套配色；双模式未实机目检，仓库测试也没有明暗断言。

激活入口 `mekaModelSupply.activate` 作为**预留／诊断 IPC** 暴露给受信主界面，设置页不调用它
（设置页手动刷新走统一 `maker:provider:models-refresh`）；其连接可用回执可能表示健康旧租约仍可用，不代表 PSB 已发新密钥。
手动添加第三方时，「获取模型」共用 `parseModelsListResponse` 解析裸列表；保存后
`buildUserProvider` 按连接的协议选路，无逐模型声明时 Codex 默认 Responses，
Pi 默认 Chat Completions。手动 Codex 可以改选其它已支持的协议，所以同一地址和密钥
在手动模式能调用，不等于已实测 Responses。手动 Codex 发现可带 `client_version`，
Meka 继续请求原 `/models`，不新增 manifest、探测或重试。

Meka 使用同一目录解析和 API→wire 协议归一化。旧实现额外按逐模型 Responses 声明
筛掉了裸条目；现在未声明 API 的聊天条目继承 **该 Meka 本机 Codex 连接**的
Responses 协议，不伪造 `nativeApi` 或改变普通供应商默认。显式 API 字段冲突、无法
识别或为 null 的条目不加入该路线。Meka 同时校验原始 `mode`、`model_info.mode` 和
净化后的模式：缺省可继承，任何声明不是 `chat`（即使未知、为 null 或被共享解析器覆盖／丢弃）
则不列入 Codex 聊天，不修改共享解析器。不按模型名、所属厂商、分组或
PSB 菜单名单猜协议；选择后仍只发 Responses，不自动转 Chat Completions 或其它上游。
wire ID 原样保留；`codex/` 或 `openai-codex/` 前缀不应用 Cindy AI 的折扣或鉴权规则。

**思考强度**：Meka 保持自己的模型成员与路由。对 Responses 模型，优先使用供应接口有效实报的
档位与默认（明确无档位或无指定默认也保留）；缺项只按原始模型 ID 在当前可信 Registry 的公共型号
中做唯一精确匹配，接受已登记的精确别名。不剥前缀、不按显示名／系列猜测、不抄订阅来源的
Codex 专属档位。例如精确的 `gpt-6-sol` 在随包公共 Registry 为
`low / medium / high / xhigh / max`，默认 `medium`，不借用订阅的 `ultra`。
没有明确能力且匹配不到公共型号时不显示可调档位。

供应商视图用现有模型档位字段送到任务选择器；选择后的任务仍走既有 Codex effort 持久化与
`turn/start`。本机 Responses 代理在实际发送前以最新同一来源、同一精确型号的有效档位核验
`reasoning.effort`：合法档位原样透传，不支持／未知档位舍弃而非换成另一档，保留其它
`reasoning` 字段，未传档位不注入。只改变该路由的参数处理，不增加发现、领钥、重试或推理请求。

首次发现或同一 Base URL 与密钥成功刷新后，没有合格模型就发布 `empty`（供应商视图
`connected: true`、`models.codex: []`），本地缓存 `/models` 同样返回空列表。保留
同一健康租约及其到期行为，不因空列表再领钥。旧模型不能发起新推理；已经进到代理但还在准备的
请求在实际发送前重查目录，已向上游发出的流不因同租约目录变化被中断。首次领钥或发现失败
则没有有效连接；后续真实失败或换地址／密钥后只有空目录时，不能覆盖仍有效的上次可用目录。
目录可选不等于推理可用。

本机显式选择 `meka` 来源的 Codex 主任务，经现有 Codex loopback proxy 的本地
handler 发送 HTTP Responses。目录和渲染层拿不到实际上游地址及密钥；Host 从当前代次读取
它们，推理请求只发往该 Base URL 的 Responses 路径，无跨源重定向，无失败重试/网关兜底。
不透传 Codex 的登录头、Cookie 或订阅账号信息。认证或密钥租约变化中止旧流；
当前租约的本机 Responses 请求收到明确 401 时撤销该租约，并按共享冷却窗口安排复领。
403、一般 HTTP 传输失败和旧租约的迟到 401 不触发这条恢复。推理请求仍由用户明确重发，
HTTP 传输失败只回安全分类。
只读 `/models` 查已发现缓存，不领取新 Key。Claude Code、Pi、SSH、MCPRouter、
其他电脑和分享任务、协作子 Agent、WebSocket 及媒体路由未接通**本机这条 loopback 代理**；
MCPRouter 远端 Codex 不走本机代理，而由 Host 的远程 route 单独物化（见下一段）。

**PSB 远程工作区**：工程准入（本人会话／本人占用、瞬时与永久分档、错误码、真实端到端验证
状态）的正本是 [远程 Codex 模型路由](remote-model-route.md) §3.3 / §7.2，本节只保留供应侧
事实。Host 只使用当前租约和目录内的精确模型与有效档位，无默认选择、领钥请求或其他来源
回退。Host 把 PSB 提供的 HTTPS Base URL（而非本机 loopback）用作现有 BYOK Responses
配置，实际 Key 只走已有 bridge 的受保护环境变量。供应租约失效会关闭本次连接；关闭不能
撤销已被复制的 Key。远端按用户确认的现有 BYOK 行为使用原生 Codex（可能跟随重定向并把
正文发到另一地址），本机 handler 的禁重定向行为不变。无新增 PSB 接口、代理或隧道帧。

**MCPR 远程项目（2026-12-04）**：同一条 supply 的 endpoint/key 也可物化成 MCPRouter 远端
Codex 的 route。准入事实与 PSB 不同：不读 PSB 会话/工作区/占用，改用本机 owner 作用域、
本地会话 id、精确型号/档位、供给租约与目标 MCPRouter 实例（`supported && available`）。
具体分档、`routeKey` 与验证状态见 [远程 Codex 模型路由](remote-model-route.md) §3.2.1 /
§3.3 / §7.3。Key 仍只留在 Host material，不进 handle/routeKey/日志；租约轮换/到期会 abort
transport，已建立的远端进程重建任务才换 key。

## 会话菜单：只读附加过滤

进入本机或远端 **Meka** 会话/草稿时，Desktop 可以调用
`window.electronAPI.mekaModelFilters?.readForSession()`。在打开声明的这一次调用里，
Host 用同一 PSB 身份并行读取 `GET /api/meka/model-filters/cindy-ai?selected=1` 与
`GET /api/meka/model-filters/openai-codex?selected=1`，不请求领取接口。相同账户代次、
身份、部署只合并在途请求，2 秒总预算，不重试或沿用旧限制。每个回包最多 512 KiB、
500 行；ID 按客户端判据校验：长度 ≤200、字符集 `[A-Za-z0-9._:/@+-]`（下界由非空正则
保证），PSB 共享合同的完整字符集不在本仓、待与服务端 DTO 对齐。某一路为空、缺失、类别不符、有
unchecked/非法/重复 ID、失败或迟到时，只把该路视为「没有名单」：该供应商保留全部
模型，另一路仍按拉取到的清单过滤；两路都不可用时返回 `null`。身份切换使整次读取作废；
2 秒截止后未完成的那一路视为无名单，已完成的一路仍参与组合。

唯一非空结果形态是 `{xd:string[], 'openai-codex':string[]}`，空数组表示该供应商没有可用
名单。Desktop 草稿在以下范围进入时读取：显式本机 Meka 草稿且已从项目清单解析项目和角色；
选择 PSB 远程工作区渠道（不等远端会话 ID，后续选工作区沿用本次名单）；带远端目标与
工作目录的 MCPRouter 项目草稿。已建任务只在视图可见、可编辑且本任务记录已加载时读取，包括有持久 Meka 身份
（含旧字段兼容）、PSB 远程工作区及 MCPRouter 远程项目。不用于普通本机、普通 SSH 项目、
Device Link 任务、Agent 在另一台电脑运行（`agentDeviceId`）或只读/共享访客视图。
进入或切换范围时读一次；每次打开模型菜单再刷新一次，同一时刻的并发
读取合并，普通渲染不读。范围或账号未变时保留旧名单直到新结果到达；切换范围或账号后不
接收上一范围的回包。IPC 只向本机受信主界面暴露，不新增 Device Link 资源，不读取远端
电脑的凭证或过滤其独立浏览的目录。

先按菜单原有的引擎、来源、可见性与可用性规则求候选。只对来源 ID 为 `xd`、`openai`、
`openai-codex` 或 `byok-openai-codex` 的行，多账号 ChatGPT 订阅来源（`auth.native='codex'`
或 `subscriptionPool='openai'`），以及模型/接口 id 带 `byok-openai-codex/` 前缀的
聚合行匹配。`openai` 是桌面目录里的 ChatGPT 订阅来源：Pi / Claude Code 面的模型 id 带
`chatgpt/` 前缀，Codex 面是裸 id；匹配时同时接受目录 id 与去掉 `chatgpt/` 后的 id，因此
PSB 的裸型号（如 `gpt-5.6-sol`）能命中 `chatgpt/gpt-5.6-sol`。`xd` 下的
`byok-openai-codex/...` 行归 openai-codex 名单，不归 Cindy AI 名单。有接口时精确比较
`wireModelId`，没有接口时比较目录模型 ID；显示名、归一化别名、来源名或其它前缀都不作为
名单依据。某一路没有名单、等待或不可用时该供应商保留原菜单；所有有名单的供应商都没有
**可选**交集时整个菜单回退原状；仅匹配需付费、不可选、断连、隐藏或非当前菜单引擎的行
不足以激活过滤。搜索和草稿收藏使用过滤后行，不能把已过滤的收藏解析到同名的另一条路线；
已建任务保留当前正在用的路线。独立 `meka` 来源、其它供应商和模型组照旧。过滤只投影菜单，
不创建模型，不重写目录、收藏或全局默认，不调整正在运行的路线，也不充当执行授权。

## 验证边界

PSB 远程 Meka 的准入分档（瞬时 / 永久）与真实端到端验证现状以
[远程 Codex 模型路由](remote-model-route.md) §3.3 / §7.2 为正本，本节只登记供应侧
（领钥、发现、租约、本机 Responses 代理与菜单过滤）的证据，不重复分档细节。

与 PSB 服务端仓的 `http/request-auth.ts`、`http/routes/meka-sub2api-supply.ts` 及其
`docs/cindy-meka-model-filter.md` §5.2 对照（这些路径不在本仓）。客户端使用
`meka-model-supply.test.ts` 的合成账号、两套假服务地址及可关停的假请求覆盖边界；
用相同合成地址、密钥和裸目录跑手动发现、运行时模型合并、目录与路由，再跑 Meka 供给、
供应商投影和本机 Responses handler：旧版在 Meka 侧返回 `empty`，修复后用原始 wire ID
发往 Responses 路径，且不转发订阅凭证。新增回归覆盖冲突的顶层和嵌套模式，以及同租约
条目改成 Chat Completions 后发布空目录、拒绝尚未发送的新请求、保留在途响应与后续到期。
换钥空目录不会覆盖旧健康路线。混合协议、重定向拒绝、拒绝旧租约、到期和退避仍由合成用例
检验。另有 4 项合成回归覆盖 PSB 主机归一化：正式主机尾点、正式主机双尾点、正式主机 `%2E`、
联调主机尾点，均返回 `psb/invalid-url`、只调用一次领钥接口且不向该地址发送 Key。本机
`meka-model-supply` 调试日志只记录阶段、事件、有限原因或模型计数，不记录身份、地址、密钥、
模型 ID 或响应正文。
2026-12-01 在默认 Desktop dev 档案，早先自动领钥后目录返回 403，运维界面确认当时新发
密钥未分组。用户给原密钥补组后，14:00:27 与 14:01:49 两次目录发现均记录
`total=8,responses=0`；设置和选择器快照均见 `connected=true,suspended=false`，三个引擎
的模型数均为零。14:05:30 又出现一次目录 `forbidden`；它是另一次鉴权失败，不能解释前两次
成功目录为何没有候选，也未核实失败请求对应哪把密钥。未验证真实推理。

只读 Sub2API 源码快照（`1879038`）的 `GatewayHandler.Models` 返回分组可见的账号模型映射 ID
（未按平台过滤）或默认列表，不声明逐模型 Responses 能力；Responses 路由按分组平台分派。
该列表不证明实际部署中某个 ID 能发 Responses；待常用 dev 领钥恢复后，在确认手动配置协议的前提下，
先验证同一裸目录在 Meka 新本机任务可选，再做一条明确选中 Meka 来源的最小 Responses 回合。
最新常用 dev 两次停在 `psb/failed/unavailable`，未进入 `models/started`；另有时间相符的
PSB 503 未配置发钥分组证据，没有请求 ID 一一对应。不能拿旧实例的目录计数或 403 解释这两次领取。
如需细化客户端排查，可区分 `unavailable` 的 HTTP 非成功与传输异常，仅增加有限枚举，
保留现有失败口径与退避；不要记录地址、请求／响应正文或凭证。未用真实账号完成端到端推理
验证；上列时间线来自 dev 档案日志。

Desktop 的 `mekaModelAllowlist.test.tsx` 使用本机模拟 IPC 检查读取次数、范围、打开菜单
刷新和账号切换，以及 `openai` 的 `chatgpt/` 目录前缀、精确 ID、收藏、运行中路线、
单路为空时另一路继续过滤和零可选交集；
过滤用例见 `meka-model-filter.test.ts`（本文件的过滤副本已删除）；真实菜单测试在
`modelSelectorCustomProviderCodexGate.test.tsx` 验证草稿候选、搜索和付费项不能阻止原菜单回退。
`providersSectionUnavailableModels.test.tsx` 的 Meka 状态投影、无重领或刷新、禁用重命名与
停用/恢复用例通过（本批有新增/改写用例，不登记通过数）；其中「无连接／领钥／刷新按钮」的负向断言此前引用
不存在的 i18n key（`settings.providers.mekaManaged.reclaimKey`），判据恒真，本批改为按真实
渲染判据校验，修复落地前该条不构成有效验证。
