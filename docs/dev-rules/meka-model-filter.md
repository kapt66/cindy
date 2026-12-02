# Meka 会话模型过滤

## 边界

本功能只读消费 PSB 的模型过滤读口，不做模型供应、领钥、目录写入或执行授权。
主进程的 `main/maker-host/meka-model-filter-reader.ts` 负责请求、响应校验与单路/整次
回退；`meka-model-filter.desktop.ts` 注入 PSB 身份、端点、token 与 fetch；
`meka-model-filter-ipc.ts` 只向本机受信主界面暴露一个只读 IPC。

读口固定为：

- `GET /api/meka/model-filters/cindy-ai?selected=1`
- `GET /api/meka/model-filters/openai-codex?selected=1`

两路都使用当前组织身份的 Connection JWT（audience `<orgSlug>:meka-submit`），
`credentials: omit`、`redirect: manual`、`cache: no-store`，不重试、不领取 Sub2API Key。
每路回包最多 512 KiB、500 个模型；ID 按客户端判据校验：长度 ≤200（下界由非空正则保证）、
字符集 `[A-Za-z0-9._:/@+-]`；PSB 共享合同的完整字符集不在本仓，待与服务端 DTO 对齐。
重复 ID、未选中行、类别不符、错误外壳、超长响应、redirect 或 token 子串一律视为该路不可用。

## 配置与 override

本功能没有独立的配置项、开关或按账号的 override，也不读任何本地设置。PSB 站点固定复用
启动期 `CINDY_MEKA_PSB_HOST` 白名单解析出的当前部署（正式或唯一联调主机），与「远程工作区」
是同一份解析：`resolvePsbEndpoint()` 在进程内只解析一次，环境变量只在启动期生效、改了要
重启；白名单只接受联调主机（显式写正式主机等于没开），未设置、被拒绝或写正式主机时
`origin` 恒为正式部署，不存在第三种「未知地址」分支。`meka-model-filter.desktop.ts` 只把
该 `origin` 注入 reader，没有第二套 URL 或本地开关。

## 读取与回退

进入本机或远端 **Meka** 会话/草稿时调用
`window.electronAPI.mekaModelFilters?.readForSession()`。相同账户代次、身份、部署的
在途请求合并；2 秒总预算。每一路独立回退：

- 某一路为空（`models: []`）、非法、失败或超时：按「该路没有名单」处理，只放开该
  供应商；另一路仍按拉到的名单过滤。聚合结果里该路表现为空数组。
- 两路都没有名单：返回 `null`，整张菜单回退原状（对菜单等价于放开全部）——包括两路
  都是合法的空选中集这种情形。
- 身份/账号/部署变化：作废在途读取；迟到回包不落到新范围。
- PSB 明确 401：失效本进程缓存的 Connection token，下一次打开菜单重签；403 不失效。

结果形态为 `{xd:string[], 'openai-codex':string[]}`：某一路是空数组表示该路没有名单
（该供应商不受名单约束），两路都有名单时才返回非 null 对象。PSB 的 `?selected=1` 未
选中任何模型是合法状态，客户端按「该路没有名单」处理（保留该供应商全部模型）。

## 受约束的来源

按 provider 身份而不是只按 provider id 判断：

- `xd`（Cindy AI）行消费 `cindy-ai` 名单；其中带 `byok-openai-codex/` 前缀的行归
  `openai-codex` 名单。
- 内置 `openai`（ChatGPT 订阅）、Pi 原生 `openai-codex`、组织 BYOK
  `byok-openai-codex`，以及多账号 ChatGPT 订阅来源（`auth.native='codex'` 或
  `subscriptionPool='openai'`）消费 `openai-codex` 名单。
- 独立 `meka` 来源、普通 `openai` API-key 来源、其它供应商和模型组不受约束。

模型匹配同时接受目录 id 与真实 `wireModelId`；有 `selectedInterface.wireModelId` 时以
wire id 为准，没有接口声明时退回目录 id。PSB 名单与目录两侧都接受原 id、去掉
`chatgpt/`、去掉 `byok-openai-codex/` 的裸 id，因此 PSB 的裸型号（如 `gpt-6.2-sol`）
能命中 `chatgpt/gpt-6.2-sol` 或 `byok-openai-codex/gpt-6.2-sol`。显示名、归一化别名、
`codex/` / `openai-codex/` 等其它前缀不作为名单依据。

先按菜单原有的引擎、来源、可见性与可用性规则求候选；只认已连接、未停用、未隐藏且
可选的行。某个受约束供应商在本地没有任何命中时，该供应商回退全部模型；所有受约束
供应商都没有命中时整张菜单回退。因此名单版本漂移不会把单个供应商整段清空。

## 已知边界：1M 变体与名单 ID

名单 ID 的客户端校验是长度 ≤200、字符集 `[A-Za-z0-9._:/@+-]`（下界由非空正则保证）；
空格、`[`、`]` 都不通过，任一行不合法即整路作废，该路 fail-open 放开对应供应商。桌面目录
存在 1M 长上下文变体（如 `openai/gpt-5.6-sol[1m]`、`chatgpt/gpt-5.6-sol[1m]`），它们在
目录里是独立条目，名单匹配也不剥 `[1m]` 后缀。因此：

- PSB 名单若下发带 `[`/`]` 的 ID：该路整路作废，菜单 fail-open 放开该供应商，而不是按名单过滤。
- PSB 名单若只下发裸型号：受限组织菜单里的 1M 变体不会命中名单，因此被隐藏。

这是客户端与 PSB 名单合同之间的**已知边界**，尚未与服务端 DTO 合同对齐，也未在真实部署
验证；不能靠客户端剥 `[1m]` 后缀绕开（那会把 1M 变体并回基础型号，改变目录与选路口径）。

## 进入范围与刷新

Desktop 草稿在以下范围进入时读取：

- 显式本机 Meka 草稿，且项目与角色绑定已就绪；
- 选择 PSB 远程工作区渠道（不等远端会话 ID，后续选工作区沿用本次名单）；
- 带远端目标与工作目录的 MCPRouter 项目草稿。

已建任务只在视图可见、可编辑且本任务记录已加载时读取，包括本机 Meka 身份（含旧字段
兼容）、PSB 远程工作区及 MCPRouter 远程项目。不用于普通本机、普通 SSH、Device Link、
Agent 在另一台电脑运行（`agentDeviceId`，菜单来自远端目录）或只读/共享访客视图。

进入或切换范围时读一次；每次打开模型菜单再刷新一次；普通渲染不读。名单是账号/组织级
数据，同一账号换 session/项目/角色时先沿用上次成功名单，避免菜单短暂放开全部模型；
缓存按 `dataOwnerId` 分桶，切回同一账号（含 session ↔ 草稿跨路由重挂载）时先回放该
账号最近一次的名单、再按需刷新，账号切换不会串用旧账号的缓存。打开菜单期间名单更新会
直接反映到已展开列表。

Meka 范围（本机 Meka 草稿/会话、首次渲染时已选中的 PSB 渠道、已选中的 MCPR 目标）不投放
`newSessionDefault` 的一次性种子收藏：名单可能晚于首帧到达，或在打开菜单刷新时变化，先投放
会写入一条菜单里永远看不到、且已消耗一次性标记的收藏。普通草稿先投放种子、之后才切到
PSB/MCPR 的路径不做追溯删除（一次性标记已消耗），这是已知边界；普通任务保持原有种子行为，
本功能不改写其它收藏。已有收藏按过滤后的行解析展示：名单外的收藏本轮不显示、也不会被
解析到同名的另一条路线，但收藏条目本身不被过滤改写（名单回来后恢复）；已建任务当前正在
用的路线经既有选中行豁免（`keepModel` / `keepSelected`）保留，不因名单把它排除而从列表
消失。

## 验证边界

- `meka-model-filter.test.ts`：URL/方法/Bearer、并行合并、单路 403/空/非法/超时、
  反向回退、两路都坏、401 失效、redirect/错误外壳/重复 ID/token、身份切换、非组织身份。
- `mekaModelAllowlist.test.tsx`：`xd`/内置 `openai`/`byok-openai-codex`/多账号来源、
  `chatgpt/` 与 `byok-openai-codex/` 前缀、按供应商零命中回退、远端 encoded 来源、
  收藏/运行中路线、scope 保留、打开菜单刷新、账号切换。
- `modelSelectorCustomProviderCodexGate.test.tsx`：打开菜单触发 refresh、草稿默认隐藏、
  搜索与零交集回退。
- 未对齐：名单 ID 的完整字符集与 1M 变体名单口径（见「已知边界」）需要与服务端 DTO 合同
  对齐后确认；客户端目前只做单方面校验，`meka-model-filter.test.ts` 未覆盖带 `[1m]` 的名单 ID。
- 未验证：真实 PSB 部署 + 真实 Connection JWT 的端到端调用；正式 PSB 尚未部署该读口时
  404 会 fail-open（菜单不过滤），这是预期的未部署状态，不是客户端错误。
