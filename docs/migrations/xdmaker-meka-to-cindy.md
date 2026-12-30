# XDMaker Meka → Cindy Meka 严格迁移总账

> 状态：`origin/main@2db5c6280641` 正在同步到 `meka/main@58edde41c7c`；当前工作树已完成
> 冲突语义收敛，尚未创建 merge commit，等待本轮迁移、类型与单测门禁
> 最后更新：2026-09-23
> 目标仓库：`C:\Workspace\cindy`，分支 `meka/main`
> 来源仓库：远端 `xdmaker`（`git@github.com:kapt66/XDMaker.git`），分支
> `xdmaker/meka/main`
> 目标基线：Cindy `origin/main` 的自然演化，不把 XDMaker 仓库整体合并进来

## 1. 迁移目标

本次不是 Git 意义上的整分支合并，而是一次按产品模块审核的严格迁移：

1. 保持 Cindy 在仓库拆分、前后端边界、协议子仓库和现有 UI/架构上的自然演化。
2. 只迁移 XDMaker `meka/main` 中属于 Meka 产品意图的新增、修改和删除。
3. 不恢复已经从 Cindy 客户端仓迁出的服务器代码，不覆盖 Cindy 后续演化。
4. 不把 XDMaker 历史合并、上游漂移和非主观修改当成 Meka 功能迁入。
5. 每个进入 Cindy 的模块都按大模块确认；确认需要后再细分到具体实现。
6. Cindy Meka 使用新的应用、数据和更新渠道身份，从 `xdmaker-meka` 只读迁移用户数据。

因此，`xdmaker/meka/main` 只作为对照源和功能证据，不作为可直接 merge/cherry-pick
的目标。来源分支相对 XDMaker 自身基线包含数百个提交和大量仓库演化，直接合并会把
无关代码、已拆出的服务端和旧架构重新引入 Cindy。

## 2. 已确认的顶层决策

| 决策项             | 结论                     | 当前实现                                                              |
| ------------------ | ------------------------ | --------------------------------------------------------------------- |
| S1 通用能力包      | 暂不迁移，后续按需迁移   | 不引入 Meka 内置插件/能力包运行时和整套 capability snapshot 系统      |
| S3 主观改动        | 没有 Meka 主观修改，丢弃 | 不迁移 XDMaker 的移动端/device-link 主观改造                          |
| Meka 设置          | 迁移                     | P4、MCPRouter、MekaDesign 兼容设置                                    |
| Meka 会话          | 迁移                     | 独立 workspace、项目/角色绑定、正式流程、侧栏分组                     |
| 远程 MCPR          | 迁移                     | Router 登录、实例、绑定、隧道和 Worker 目标                           |
| 远程 Codex Worker  | 已恢复                   | MCPRouter protocol 3 / bundle 0.0.7 控制通道与 app-server 隧道        |
| Orca Worker 微调   | 迁移                     | 仅迁入 Meka 目标选择和远程约束所需改动                                |
| 打包发布           | 已迁移                   | 打包/发布分层；RustFS 上传、canary、stable promote 与 rollback 已接入 |
| 项目与角色         | 迁移                     | 项目、角色、元数据、内置 SAGA2；每个项目 1 个共享默认角色（出厂全量、渐进披露）+ SAGA2 的战斗开发 1 个业务角色（通用开发已于 2026-09-23 退役并入默认角色） |
| 原 Meka 用户数据   | 必须兼容                 | 新建 `CindyMeka`，从 `xdmaker-meka` 只读复制并运行 lineage bridge     |
| Windows/macOS 签名 | 沿用原证书/服务          | Windows 原签名服务；macOS 原证书私钥和 self-signed 模式               |
| 热更新             | 新建 Cindy Meka 渠道     | 不承诺旧 Meka 原地热更新；新应用安装后迁移旧数据                      |
| device-link        | 继续使用 `cindy://`      | OS 应用身份独立，跨端 wire protocol 不分叉                            |
| 本地 Desktop 深链  | 使用 `cindy-meka://`     | 只有带 `deviceId` 的跨设备链接切换到 `cindy://`                       |
| 默认区域/占位版本  | 跟随上游                 | 默认 `global`；`apps/desktop/package.json` 使用 `0.0.0`               |
| 项目协同策略       | Meka 例外                | 普通 Cindy 项目遵守策略开关；Meka 保持既有协同行为并绕过该开关        |
| 服务端             | 不在本仓迁移             | 保持 Cindy 已拆分后的仓库边界和协议子仓库                             |

## 3. 当前总体状态

- Cindy Meka Desktop 安全重启的就绪等待覆盖冷启动 main/preload 编译及窗口、认证、数据库
  初始化，默认门槛为 600 秒；Windows 冷缓存编译超过五分钟时不再被 120 秒误判为启动失败。
  已确认高负载机器仍不足时可为单次诊断设置有界的
  `XDT_DESKTOP_STARTUP_TIMEOUT_MS`（30 秒至 30 分钟），明确构建或数据库错误仍立即失败。

### 3.0 本轮同步状态

- merge-base：`e4b464a2efcc56110dd71251c654eab72e9b70b0`。
- 本轮采用语义双向合并：上游 Cindy 的通用能力、协议安全和 UI/市场改动保留；Meka
  的项目/角色、MCPRouter、Meka 市场、Meka 会话与身份兼容保留；不存在未解决的 Git
  冲突标记。
- 数据库采用追加 lineage：保留 Meka `0082` 至 `0089`，上游 `0082`/`0083` 的同义
  变更由 Meka `0089` 覆盖，不重复应用；新增 `0090_rich_phalanx` 只承接两边均需要
  的新字段，nullable `cost_currency` 用 `COALESCE(..., 'USD')` 回填后再设约束。
- 冲突逐项记录、处理方式、决策人与验证现状见
  `docs/migrations/2026-08-origin-main-to-meka-main.md`。
  > **注明（2026-09-24）**：上面这段记的是早期一轮（对应 `2026-08-origin-main-to-meka-main.md`），
  > 其 merge-base 与 migration 编号均已过期，**不再是当前状态**。现行一轮为**第三轮上游同步**
  > （`origin/main@2f169d6aeb` → `meka/main@09e8bb6132`，merge-base `0f65d9823`）：
  > D4 顺移追加（`0113..0117`）与三处实质发现登记在 §11.29，逐组解决结果与交付状态见
  > [`2026-09-24-origin-main-to-meka-main.md`](./2026-09-24-origin-main-to-meka-main.md)。

### 3.1 已实现

- Meka 应用安装身份、userData、DB lineage，以及本地打包身份和 Windows 产物命名。
- Cindy Meka Desktop 的服务端 deviceId 使用 `cindy-meka-` 产品前缀；普通 Cindy、
  旧 XDMaker Meka 与显式隔离 sandbox 各占独立设备槽，登录/续期不会互相轮换
  refresh token。
- Meka 设置：P4、MCPRouter、MekaDesign。
- MCPRouter 自动恢复失败而需要用户登录时，登录弹窗事件只投递到 Cindy 主壳窗口；当前聚焦的
  独立右侧栏、资源用量窗、utility、插件面板或会话副窗不会再被误当成登录承载窗口。
- Meka 项目、角色、项目元数据和内置 SAGA2 数据。
- SAGA2 内置项目在没有项目文件时使用包内基线；首次编辑后将完整项目配置和 2 个内置
  角色快照写入已配置 P4 根目录下的 `.meka/project.json`，该文件存在期间作为可编辑运行时
  数据源。唯一例外是旧版内置战斗角色快照缺少 Host `workflow` 版本标记时，启动阶段在内存中
  恢复当前包内战斗流程、提示词和必需 Skill/MCP，同时保留项目额外项且不改写文件；否则产品
  升级后旧快照会永久绕过新门禁。删除项目文件仍可完整重置并回退到包内项目和角色。
- 项目/角色配置直达 Agent 运行时：项目默认项、角色提示词/规则、Skill、项目元数据和
  MCP 均从当前项目与角色配置解析，不经过 capability snapshot。
- Meka 项目配置支持 `basic.additionalPaths` 作为额外的只读绝对路径（最多 10 个，规范化
  后去重并排除主项目路径）。项目元数据重新扫描时会遍历主路径和全部额外路径；额外根下
  的条目持久化 `rootPath`，因此不同根目录中的同名相对路径不会互相覆盖。旧项目缺少该
  可选字段时按空列表兼容。
- 新建或恢复 Meka 任务时，项目的 `additionalPaths` 会与任务请求的 `extraDirs` 合并并
  作为只读引用目录传给 Agent；formal 任务、lazy-create 和 idle worker 恢复均保留这组
  目录。运行期读取元数据会校验 `rootPath` 属于当前项目配置的根集合，并拒绝路径逃逸。
- 内置项目、角色与 Skill 统一从 `resources/meka/` 分发；正式包使用
  `process.resourcesPath/meka`，并在 Forge 打包后校验源码树与包内树的文件和内容一致。
- Meka 默认插件改为**随包清单**（`resources/meka/default-plugins.json`，2026-11-20）：
  当前 4 个（Meka 服务器管理 / Meka 提交 / Meka Unity / Meka P4）。启动/登录/回前台/周期对账
  只按清单补齐或更新，不接服务端 `defaultInstall`；清单条目仍从 Meka 市场下载并走完整
  校验，显式卸载写下的 opt-out 优先，清单删除条目不自动卸载。dev 默认关闭（本地 dev 插件
  与稳定 id 会重复），`CINDY_MEKA_BUNDLED_DEFAULTS=1` 可验证；打包构建始终启用。
- Meka 普通会话与 Jira/GitLab 正式流程会话。
- Meka 会话侧栏、项目层级、正式流程/普通会话二级分组。
- Meka 会话启动阶段不执行战斗环境聚合检查；`saga2_json`/P4 配置提交不触发 MCPRouter
  登录引导，普通任务也不主动点名未安装插件。
- Meka 会话侧栏沿用 Cindy 的主列表显示偏好：文字/列表形态和任务信息复选同时作用于
  Meka 的正式流程、普通会话和旧项目会话；Meka 自己的项目及正式流程分组树保持不变。
- 侧栏“Meka 助理”区固定在滚动列表首位；会话顶部的项目/角色绑定胶囊只显示角色名，
  点击后携带冻结的项目与角色 ID 直达角色配置。
- 侧栏新建 Meka 会话入口和按项目新建入口。
- 项目/角色管理详情页按 Cindy 插件详情页的页面层级和视觉语言重构。
- 项目详情页的规则与 MCP 默认配置使用项目根 `.meka/project.json` 的
  `roleDefaults.rules` / `roleDefaults.mcp` 作为唯一数据源；启用项目默认值的角色在运行时
  按 ID 合并项目默认项与角色自身覆盖，角色可通过 `excludeDefaults.rules` / `mcp` 排除默认项。
  项目详情录入 MCP 时支持粘贴单个 server、数组或 `mcpServers` 容器 JSON，解析后保存 inline
  `transport`、`command`/`url`、`args` 和受限 `env`；`providerId` 仅用于兼容引用 Main
  已注册的宿主 provider。
- 远程 MCPRouter 项目实例绑定和会话隧道。
- MCPRouter Codex 远端任务固定使用 Cindy AI Gateway key：Desktop OAuth 不复制到远端，
  maker-core 由 Host 按 transport 显式取得 `gateway-key` 鉴权模式。本机 Codex OAuth 即使因
  `token_revoked` 进入恢复态，也不会再阻断 Gateway key 有效的远端 lazy-create；SSH Codex
  保持隔离 `CODEX_HOME` 的既有 fallback 语义。
  **2026-11-30 更新**：该「固定 gateway key」限制已退场——route 由 Host 解析，gateway route
  仍是默认，组织 BYOK / 用户 API key 在可表达时经 route 物化；订阅 / OAuth / `openai-chat`
  桥 / loopback 仍排除。见 §11.46 与 [`remote-model-route.md`](../dev-rules/remote-model-route.md)。
- MCPRouter 模板级本地服务器能力已接入 Cindy Main 生命周期管理：本机配置表目录由宿主
  选择并私有持久化，远端构建产物显式下载后才能启动；已下载产物保留编译时间、HEAD SHA
  和提交标题并可跨应用重启恢复，重启时只保留文件并强制终止残留进程。该机制只解释模板
  `runtimeContract`，不包含 SAGA2 或其它业务项目分支。
- `runtimeContract.config.inputs` 的文本输入可携带模板定义的 `suggestions`；Cindy Main 对建议值
  做有界校验后原样投影给插件，默认值、建议值和实际输入都由模板与用户决定，Host 不写入项目
  或数据库特判。目录绝对路径及文本配置仍仅在本机按实例持久化。
- MCPRouter 插件 Slot 对 `git.preview` 的成功响应只在结构变化时写入一次脱敏摘要；日志仅含
  route、字段类型、变更计数和尾斜杠计数，不含文件路径、提交值、实例值、URL 或凭证，便于
  定位 Router/插件契约漂移而不扩大插件可见数据面。
- Orca Worker 的本地 P4/远程 MCPRouter 目标解析与安全约束。
- XDMaker Meka 0.0.11 数据库 migration lineage 兼容桥。
- 已完成 `origin/main@24604ae4b` 向本地 `meka/main@33348870c` 的同步冲突裁决；
  结果由 2026-07-27 的本地 merge commit 收口，未推送。
- Meka 开发启动跟随上游默认使用产品 userData；未 canonical 的 migration 开发才显式
  使用命名隔离 sandbox，避免触碰共享数据。
- Cindy Meka Desktop 发布侧已补齐 RustFS(S3 API)上传、版本化产物 immutable guard、
  canary manifest、stable promote/备份与 rollback；发布配置和凭证与 Cindy 渠道隔离。
- Meka 本地 canary 名单已迁入 Cindy 当前的异步 feature-flags 同步链：最终通道取
  “服务端标记或本地名单”的并集，本地名单命中不会被服务端 `false` 降级。
- 更新链已补严格 SemVer 只升不降、Windows 解压后主程序校验，以及 macOS bundle
  身份/架构/签名校验和启动失败回滚。

### 3.2 明确未迁移

- XDMaker 原有服务端及任何已从 Cindy 客户端仓迁出的服务端代码。
- S1 通用能力包：
  - `resources/builtin-plugins/meka/`
  - capability pack loader/activation/recovery/snapshot/inspector
  - 通用 capability pack 的 Claude/Codex delivery 全链
  - Meka 插件化能力包 UI

这里的“暂不迁移 S1”不包括项目和角色配置。项目/角色是 Meka 核心配置，已用独立的
直接运行时链路接入；被排除的只是通用能力包注册、激活、状态、白名单、快照、恢复和
检查器体系。

- S3 移动端/device-link 主观改造。
- 与 Meka 无关的 XDMaker 历史合并、通用修复、旧 UI 和仓库基础设施改动。
- XDMaker 中已有但 Cindy 已采用不同实现的模块。

### 3.3 等待手测或发布环境验证

- 真实 Jira/GitLab 账号和 Issue 创建流程。
- 真实 MCPRouter 登录、实例创建、绑定和远程会话。
- Orca Worker 对真实 P4 根目录和远程实例的运行。
- Windows 原签名服务产出的安装包升级。
- macOS 原证书私钥签名后的升级与钥匙串体验。
- Cindy Meka 新安装包与独立更新渠道的完整升级。
- 同机同时运行普通 Cindy 与 Cindy Meka，分别登录同一账号并跨越至少一个 token
  刷新周期，确认两边登录态都保持有效。
- 本轮新会话入口、二级分组和项目/角色详情页的视觉、交互手测。
- 修复后的 pi 运行时段（`manifest.pi`）在真实 canary/stable 渠道的下发与 packaged 客户端
  Pi agent 注册：本轮只完成本地链路验证 + 单测/静态检查，**未跑真实发布流水线**。

## 4. 各模块迁移明细

### 4.1 应用身份、安装与本地数据

目标是“安装不与原版 Cindy 冲突、数据目录独立，同时认领原 Meka 用户”。

当前身份锚点：

- Windows/macOS 可执行文件名：`CindyMeka`
- 固定 appId/AUMID/bundle id：`com.xd.cindy.meka`
- userData：`CindyMeka`
- CN / Global 构建复用同一正式安装身份；dev 保持独立开发身份。
- Desktop deviceId：正式包与普通 dev 为 `cindy-meka-<machineId>`；显式隔离 sandbox
  为 `cindy-meka-dev-[<sandbox>-]<machineId>`，统一限制在 64 字符内。普通 Cindy
  继续使用裸机器指纹，旧 XDMaker Meka 使用 `meka-`，三者互不覆盖服务端
  `(userId, deviceId)` 设备槽。
- 启动器显式传入的 `XDT_DEVICE_ID_OVERRIDE` 仍支持开发多实例联调，但 Meka 主进程会在
  加载认证模块前把裸值和已带前缀的值统一归一化为 `cindy-meka-*`；该环境变量不能覆盖
  产品命名空间。官方 profile 判定同时保护 Cindy 与 Cindy Meka 的正式目录，避免隔离
  启动误用另一产品的 refresh token。
- 自动验证：身份派生与启动顺序回归、Desktop typecheck、Desktop 变更文件 ESLint、
  Prettier、根目录 `pnpm test:unit` 及 61 项身份/profile 定向测试已通过；maker-shared
  全文件 ESLint 仍报告 HEAD 已存在的 `_region` 未使用告警（`brandIdentity.ts:316`），
  本轮未扩大范围修复。仍需用正式 Cindy 与 Cindy Meka 同账号跨 token 刷新周期完成一次
  双开实机验证。
- DB 文件前缀：`cindy-meka`
- 更新器名：`cindy-meka-updater`
- 更新/CDN 前缀：`cindy-meka`
- `.cindy` 文件关联固定使用 `CindyMeka.CindyGhost`。
- Desktop 正式应用图标使用 Cindy 原画叠加左上 `MEKA` 斜角标签：荧光黄绿
  `#C7FF00`、深海军蓝 `#10182F`，标签顶边固定为画布宽度 50%、左边固定为画布高度
  44%（三角区域约 11%），所有尺寸共享同一几何比例。权威母版为
  `apps/desktop/resources/icon-master-1024.png`；Windows 由
  `scripts/generate-win-ico.mjs` 派生 16/24/32/48/64/128/256 七档 ICO 和 512 PNG，
  并同步 updater 的 PNG/ICO；macOS 由 `scripts/generate-mac-icns.mjs` 生成十档 ICNS
  与 Dock PNG。小尺寸仅允许像素取整和抗锯齿差异，不另设角标占比。

旧数据迁移锚点：

- 来源目录：`xdmaker-meka`，全程只读、不删除。
- 已登录用户可从「设置 → 通用」个人信息卡退出当前账号，再在登录页选择 CN / Global；
  该入口复用统一登出流程，不改动固定安装身份。
- 企业 SSO 沿用双区 home-realm 发现：Global edition 输入 CN 企业时显示跨区确认，确认后
  认证与账号业务端点使用 CN，但产品版别不变。登录页显式选择 CN / Global 则是更高优先级
  的 edition override，不等同于企业自动发现。
- 未显式注入 `VITE_CINDY_AUTH_REGION` 或未传 `--region` 时，Desktop 登录页与 Main
  认证端点均默认 Global；只有显式 CN 构建（内部 `dev` 构建沿用 CN auth 语义）才以
  CN 作为启动认证服务区。登录页的 CN / Global 选择仍可在运行期覆盖当前服务区。
- 认证快照向 Renderer 暴露有效 `edition`；Cindy AI 模型/媒体能力和 dev 侧栏标识跟随该值。
  默认 Global 启动后在登录页显式选择 CN 会得到 CN 模型目录；Global 选择后因企业 SSO
  登录 CN 仍保留 Global 模型目录。edition 随认证会话单独保存；登出、会话失效或其它
  未登录清理路径会同时清除持久化值和进程内存中的运行期覆盖，下一次登录立即回到安装包
  的构建默认区域，无需重启应用。
- 插件 `cindy.image` / `cindy.video` 的详情配置、override 校验、实际代办和派发前复查共用
  同一媒体目录，并按上述运行期 edition 投影。`0.0.8` 曾误用构建区域，导致 CN 构建切到
  Global 后插件仍显示“暂无可用模型”；当前修复同时覆盖图像和视频，并保留供应商／模型
  停用过滤。回归测试锁定该目录不得退回 `CURRENT_CINDY_REGION`。
- 同轮审计发现供应商空态引导、IM 机器人可见性，以及计费／用量币种仍有构建期区域引用；
  本轮不修改。前两项后续按运行期 edition 收敛；计费项须先裁决本地账本币种生命周期与
  混币迁移，再决定实现。完整待办和构建身份排除项见
  `docs/product-rules/region-and-editions.md` §4.1。
- 本次不增加跨区 UID 映射、凭证分槽或数据库迁移。两区账号仍按服务端 UID 使用既有本地
  owner 机制；需要合并两区历史数据时必须另做显式迁移，不得按邮箱自动合并。
- 来源数据库：`xdt-maker-<userId>.db`（包含 `-wal` / `-shm`）。
- 目标数据库：`cindy-meka-<userId>.db`。
- 新旧账号系统 UID 不同时，优先复用 `xdmaker/meka/main` 已落盘的
  `migration/identity-anchor.json`，按当前 email 唯一匹配旧 UID；没有身份锚时只接受
  唯一一个非 smoke 主库。多账号、损坏锚或多候选均失败并保留重试，不按 mtime 猜测。
- `xdt-maker-__smoke_test__.db` 永不参与真实用户迁移；早期测试包若已误迁该库，会在
  目标库、sidecar 与 migration runtime identity 文件留下
  `*.before-smoke-repair.bak` 后重新认领真实旧库。
- 主库使用 SQLite online backup 复制，把 WAL 中已提交事务合入完整目标库，并在落位前
  通过 `quick_check` 和核心表检查；不把旧 WAL/SHM 与新主库直接拼接。
- 同步迁移媒体、dialogues、受管浏览器 profile、`meka-assistant-settings.json` 与
  `meka-roles/`；目标已有配置不覆盖。
- `safe-storage` 不跨应用身份复制；用户在 Cindy Meka 中重新登录/授权。
- 早期 Cindy Meka 测试包曾使用裸机器指纹；升级到产品前缀后，旧 refresh token
  不能跨 deviceId 续期，测试用户可能需要一次重新登录。Cindy Meka 尚未正式发布，
  首发必须直接携带新 deviceId 身份，不能继续发行裸指纹版本。

深链边界：

- Desktop 主 scheme 为 `cindy-meka://`。
- OS 注册 `cindy-meka://`、`xdmaker-meka://`、`xdt-maker://`，不注册 `cindy://`。
- 内部解析额外兼容 `cindy://`，复用上游链接语义且不抢占同机 Cindy 的协议关联。
- device-link 和移动端跨端 wire protocol 固定使用 Cindy 互操作常量，不随 Desktop
  安装身份变化。

关键实现：

- `packages/maker-shared/src/brandIdentity.ts`
- `packages/maker-shared/src/branding.ts`
- `apps/desktop/forge.config.ts`
- `apps/desktop/src/main/bootstrap-electron.ts`
- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/shared/deepLinkSchemes.ts`

### 4.2 发布、签名与热更新

新 Cindy Meka 渠道的产物语义：

- 版本产物基名：`cindy-meka-<version>`
- Windows 安装包：`cindy-meka-<version>-Setup.exe`
- Windows 热更 ZIP：`cindy-meka-<version>.zip`
- macOS DMG/ZIP：`cindy-meka-<version>-<arch>.dmg/.zip`
- 构建信息 product：`cindy-meka-desktop`
- CN 有版本构建要求显式提供 Cindy Meka CDN 基地址。

Windows：

- 支持原 `NPKG_TOKEN` 签名服务。
- Token 只从环境读取，不进入命令行参数、仓库或构建产物。
- 包内 exe、installer 和 uninstaller 走统一签名入口。
- NPKG 签名状态最多轮询 200 次、每次间隔 3 秒（正常响应下约 10 分钟）；单次 HTTP
  请求超时仍为 60 秒，超出轮询上限则 fail closed，不生成未签名发布产物。

macOS：

- 支持 `developer-id`、`self-signed`、`adhoc` 三种模式。
- 原 Meka 证书可通过 `APPLE_SIGN_IDENTITY` 继续使用。
- `self-signed` 模式关闭 timestamp，不要求 notarization 账号。
- 有版本发布默认不允许无意间产出未签名包；显式放行需使用对应参数。
- macOS 交叉构建的启动型门禁只在物理宿主能原生执行目标架构时运行；跨架构时以 `lipo`
  验证主 Mach-O 后跳过 packaged smoke / iOS Simulator release gate，并保留目标架构真机
  安装、启动与热更新验收。宿主/目标四象限由 `package-lib.mjs` 纯函数测试覆盖。
- iOS Simulator release gate runner 继续由 `ci/lib.mjs` 统一实现，`package-desktop.mjs`
  必须显式导入后在最终签名之后、DMG/ZIP 之前调用；源码契约测试同时锁定导入和阶段顺序，
  防止上游同步只保留调用或只保留实现。
- 保持线上正式版的 make → drizzle 校验 → packaged smoke → 最终签名／公证 → iOS gate →
  DMG/ZIP 顺序。macOS smoke 与签名后的 iOS Simulator release gate 使用独立临时 userData
  - `--use-mock-keychain`，不访问产品 Safe Storage 条目；该开关仅限测试子进程，不进入
    正常启动参数；签名、归集、上传和 manifest 写入流程不调整。

打包入口只产出本地安装包、热更 ZIP 和 `build-info.json`，不会上传 OSS/CDN。发布侧由
`publish-desktop.mjs` 读取该文件，重新校验签名状态、文件大小与 SHA256 后，把 installer/
hotfix 上传到 Cindy Meka 独立 RustFS bucket，最后写 canary manifest；经真实验收后由
`promote-desktop.mjs` 备份并推进 stable，`rollback-desktop.mjs` 可恢复指定 stable 备份。
版本化产物在正常发布链路中保持不可变；同路径内容不同的同版本重发会被拒绝。

Cindy Meka 的公开 `endpoint.json` 可以有意留空 `cdnBaseUrl`，以隔离上游 Cindy 更新渠道；
应用热更新与 Agent 运行时下载依次使用显式 `XDT_CDN_BASE_URL`、清单非空 `cdnBaseUrl`、
构建期 `VITE_ENDPOINT_MANIFEST_BASE_URL`。2026-08-24 的 0.0.17 Canary 暴露出同步后服务层
漏接最后一级回退，已按线上 0.0.16 正式版 `d17186e42` 的行为恢复；更新器替换/回滚、
发布分发流程和存量数据库均未改变。
内网 RustFS 撤回 canary 时，`reset-canary-desktop.mjs` 会先校验 stable 引用资产，按
版本与内容哈希备份当前 canary manifest，将 canary 指针对齐到 stable 并完成反向校验，
再删除被撤回版本的 installer/hotfix；删除前确认最终 stable/canary 均不引用目标，且
Claude/Codex/ripgrep/codex-package runtime 不参与清理。脚本自动扫描并清理当前架构中版本高于 stable 的标准
installer/hotfix，因此指针已提前对齐时仍可直接重复运行同一 reset 命令处理遗留对象。
该操作不会让已安装更高 canary 的客户端降级。
Claude、Codex 与 ripgrep 三个 agent runtime 也按 pin 版本写入独立的 immutable 路径；
其中 ripgrep 使用 `ripgrep/<version>/<platform>/rg[.exe].gz`，manifest 同时记录压缩对象
和裸二进制 SHA-256。macOS CI 在依赖安装前直接校验官方 ripgrep 静态归档，避开
GitHub Releases API 限流；客户端仍保留 RustFS/CDN fallback，发现同版本对象内容冲突时
拒绝覆盖。官方静态资产网络不可用时，macOS CI 也只接受 manifest 中 pin、规范路径、
gzip SHA-256 与裸二进制 SHA-256 全部匹配的 fallback。更新 pin 或首次补齐 CDN 时必须
重新走官方 checksum 验证和上传后 HEAD 校验，不得把临时下载结果或未经校验的对象写入
release storage。
桌面端 ≥0.0.21 的 Codex 走**目录分发**：应用 manifest 除单文件 `codex` 外还必须带
`codexPackage` 段（`codex-package/<pin 版本>/<platform>/codex-package.tar.gz`，字节取自
`tools/codex-package/latest.json` 的 pin 直链并按其 sha256 校验），单文件段保留给
≤0.0.20 客户端与 MCPRouter 的 linux runtime manifest。2026-09-16 的 0.0.21 Canary
漏发该段，热更后新进程卡在「环境初始化失败」（`asset_missing`），已更新用户只能重装；
不变量与发布自检见 `docs/dev-rules/agent-runtime-release.md`「应用 manifest 必须同时
记录 codex 与 codexPackage」。
正式 S3 API 与公开对象入口为 `https://s3.meka.pawdy.fun/`，管理控制台为
`https://s3-admin.meka.pawdy.fun/`；控制台地址不进入客户端或发布脚本配置。发布 S3 与
客户端下载均强制 HTTPS，不再保留内网 HTTP 放行开关。
Windows 热更不会重新执行 NSIS；为使图标资源替换后任务栏 AppUserModelID 分组与文件
关联不继续显示旧缓存，更新器只在新进程启动验证成功后 best-effort 发送
`SHChangeNotify(SHCNE_ASSOCCHANGED)`。通知不改变更新成功判定，失败／回滚路径不发送。
热更由更新前版本的 updater 执行，首次引入该通知的版本被旧 updater 安装时不会触发；
验证和发布评估必须覆盖“已带新 updater 的版本再更新到更高版本”的第二跳。
详细配置和操作见 `docs/migrations/cindy-meka-release.md`。

关键实现：

- `apps/desktop/scripts/package-desktop.mjs`
- `apps/desktop/scripts/ci/package-lib.mjs`
- `apps/desktop/scripts/sign.py`
- `apps/desktop/.env.example`
- `scripts/__tests__/meka-release-identity.test.mjs`

旧 XDMaker Meka 不直接热更新到 Cindy Meka；用户安装新应用后由首次登录迁移接走数据。
新渠道发布代码已补齐，但首次正式发布仍必须在真实 RustFS/CDN、Windows 原签名服务和
macOS 原证书环境做 canary → stable 全链验收；代码级门禁不能替代真实安装升级验证。

### 4.3 Meka 设置

已迁移：

- 插件界面显示方式（2026-11-23 已移除）：Meka 曾提供「设置 → Meka 助理 → 插件默认打开方式」
  全局开关、插件详情三态选择器与 `GhostPanelModal` 覆盖主页面 90% 宽高的弹窗宿主，并在
  localStorage 写入 `xdt:ghostPanelPresentation:v1` / `xdt:ghostPanelPresentationOverrides:v1`。
  这套呈现覆盖已整套删除：插件界面显示方式完全跟随上游 manifest（停靠面板 = 右侧栏全局页签，
  `panel.position: "tab"` = 插件页宿主），不再有宿主级默认或插件级覆盖。存量已装插件无需
  重装/重确认；`panel.allowUserPresentationOverride` 仍被 manifest 校验接受，仅作存量声明
  往返兼容，不再驱动界面；两个旧偏好键成为孤儿数据，不主动删除（删键属数据操作需单独批准）。
  详情见 §11.41。
- P4 根目录读取、保存和 `saga2_design` / `saga2_json` / `saga2_unity` /
  `saga2_pm` 目录发现。`saga2_pm` 是项目管理工作区，包含长期 PM 治理规范、
  AI 开发流程看板、用于交付评估的可复用 Agent Skill，以及版本交付和收尾记录。
  已经保存过 P4 根目录的用户无需重新选择路径，读取设置时会补充识别
  `saga2_pm`，且不会因此改写配置文件。
- MCPRouter 登录、断开、工具路由、项目实例和项目绑定。
- MCPRouter 地址默认预填经 Caddy 终止 TLS 的正式域名
  `https://mcpr.meka.pawdy.fun/`，并允许通过 `VITE_MEKA_MCPROUTER_URL` 覆盖为另一个
  无凭据 HTTPS 地址；HTTP 或非法 override 会回落正式域名。Caddy
  使用 DNS-01 为该仅解析到内网地址的域名申请公开信任证书，Cindy 与浏览器无需安装私有
  根 CA。MCPRouter 已全面停用 HTTP 与裸 IP 入口；任何历史 HTTP 或裸 IP base 都在
  运行期统一迁移到该生产 HTTPS 地址，其他 HTTPS 域名 endpoint 仍保持原值。登录继续
  使用 Electron Chromium 网络栈，使系统代理、公开证书校验与插件 API 保持一致，不关闭
  或绕过全局证书验证。
- MekaDesign 支持不依赖 MCPRouter 的独立 HTTP(S) endpoint 配置；完整 endpoint
  （包括 query 中的授权参数）只持久化在 OS 加密存储。
- 登录或刷新已认证的 MCPRouter 时读取 Router 中已有的 MekaDesign 路由作为地址候选：
  本地未配置时自动采用；与本地地址不一致时由设置页询问“替换地址/保留当前地址”，
  未确认前不覆盖本地配置。路由读取失败不影响 Router 登录，保留本地状态并在后续刷新
  重试。
- MekaDesign 和 MCPRouter 的连接生命周期相互独立：断开 Router 保留 MekaDesign；
  主动断开 MekaDesign 后记录本地 override，不会在下一次刷新时被同一 Router 路由
  自动恢复。
- OS 加密存储中的 Router 凭证。
- 旧 Meka 设置文件形状兼容。
- 新版本配置文件的只读保护，避免旧客户端降级覆盖未来 schema。

边界：

- 保存 P4 字段时不覆盖 Router/Design 或未知字段。
- Router 写入不覆盖 P4 和未知字段。
- 非敏感配置文件中的 `mekadesignConfigured` 只表示 endpoint 是否已配置；
  `mekaDesignRouterSyncSuppressed=true` 表示用户曾主动断开并覆盖 Router 自动同步。
  该字段缺失/`false` 时允许自动采用候选，重新手工配置或确认替换后恢复为 `false`；
  两个字段都不保存 endpoint 或凭证。
- MekaDesign 的本地 endpoint 是代理会话唯一使用的设计工具入口。MCPRouter 只提供
  地址发现候选和其他 Router 工具，不能作为第二条 MekaDesign 调用通道。
- 地址冲突状态只向 Renderer 返回不可逆 conflict ID；确认替换时由 Main 重新读取
  Router 候选，不为本功能新增将候选完整 endpoint 下放 Renderer 的路径。
- 原始凭证不进入 renderer、项目文件或 Git。

关键实现：

- `apps/desktop/src/main/meka-settings/`
- `apps/desktop/src/renderer/components/settings/MekaAssistantSettingsSection.tsx`
- `apps/desktop/src/shared/meka-settings.ts`
- `apps/desktop/src/shared/meka-router.ts`

### 4.4 项目、角色和内置内容

已迁移：

- `meka_projects` / `meka_roles` 注册表。
- 项目配置的加载、原子保存、路径校验和身份校验。
- 新建项目先在弹窗中选择至少一个本地目录；第一项是不可变主路径，后续项为可编辑的只读
  引用路径。已有主路径下的 `.meka/project.json` 作为可移植配置导入，用户不需要接触内部
  项目 ID；每次在新目录登记都会生成新的项目身份，并统一改写顶层 `projectId`、内嵌角色的
  `projectId` 归属和当前绝对主路径，不沿用来源项目身份。路径检查只做内存预览，即使来源
  文件含空路径、旧签出路径或不一致的角色归属也不会提前改盘；只有项目及其角色注册成功后
  才原子回写归一化文件。导入的完整角色快照会逐个克隆为新项目的可编辑自定义角色并生成新
  角色 ID；复制 bundled 内置项目且文件不含角色快照时先恢复 bundled 角色。
  **每个项目（含导入与新建）都会有共享默认角色 `<projectId>-default-role`**，见 §6.50。
  导入的完整角色快照（若存在）会克隆成该项目的可编辑角色，与共享默认角色并存；而文件不含
  角色快照的项目**只**得到共享默认角色——它取代了旧的“通用”空角色，不再额外补建那个角色
  （旧实现会同时创建两者，见 §6.50 的 P1 修复记录）。导入显示名与已登记项目冲突时改用
  主目录名称（仍冲突则追加序号）。角色克隆顺序以已登记来源项目为准，优先按原角色 ID、再按
  显示名匹配，避免项目文件的快照排列改变角色顺序；同一配置复制到不同目录后仍保持列表可辨识。
  > 术语：本节历史文字中的“默认角色”若出现在本次改动之前的描述里，指已废弃的旧“通用”空角色；
  > 本次改动之后一律指**共享内置默认角色**（`<projectId>-default-role`，只读、不注入角色级
  > 内容）。已废弃的旧行不再自动创建，但存量数据库里已有的该行不会被删除。
- 项目 ID 是本地数据库内部唯一键，不是用户可见身份。已登记项目以数据库行 ID 为唯一
  权威；读取时若项目文件来自复制目录、顶层或内嵌角色仍带来源 ID，运行时只在内存中
  归一化为登记项目 ID 与当前绝对主路径，用户实际保存前不得改写项目文件。项目、角色和
  会话关联不因配置 ID 重复阻断。项目列表对单个损坏配置逐项容错，不能让内置 SAGA2 或其他
  项目历史一起消失；内置项目根目录覆盖无法校验时保留覆盖文件并回退完整 bundled
  项目/角色，后续保存或重置可恢复。项目 JSON 兼容 UTF-8 BOM；若去除 BOM 后仍无法解析或
  校验，读取阶段不改写原文件，详情页使用内置配置并保持可编辑，只有用户实际修改并保存时
  才以完整有效配置原子覆盖项目根文件。
- `is_builtin` 只表示应用是否提供了 bundled fallback；项目目录一旦存在 `.meka/project.json`，
  内置 SAGA2 与自定义项目统一按项目文件读取、保存和角色覆盖处理。唯一的路径差异是 SAGA2
  的项目根来自 Meka 助理设置中的 P4 根目录。
- 编辑采用“有效值 + 草稿”双状态：项目与角色详情的“保存”“取消”只在草稿相对上次读取／
  保存的有效值**确有变更**时出现，未编辑时两个按钮都不呈现（全新角色的空草稿自创建起即算
  有变更）。取消丢弃草稿并恢复有效值，保存完整 `project.json` 或角色 manifest 后重新读取
  并刷新有效值，并把保存结果安装为新的有效值，使按钮回到未编辑状态。草稿比较对属性顺序
  不敏感，避免同值不同键序被误判成“有变更”。内置回退配置即使没有改动，也可由用户显式
  修改后保存为项目根配置。新建角色的必填项由保存动作明确校验，不能用禁用按钮隐藏错误。
  项目与角色保存均避免 Renderer 分两步写出项目表和配置文件的不一致中间态。项目
  详情标题区显示当前有效配置来源；回退或尚未生成项目文件时显示内置配置，项目根配置成功
  读取或保存后显示项目配置。
- SAGA2 主路径永远解析为设置中的 P4 根目录，不能在项目编辑页修改；名称、描述、正式流程、
  学科/领域、引用路径、元数据和项目文件中的内置角色快照均可编辑。项目文件存在时，内置
  角色快照直接可编辑；首次编辑会创建项目文件。重置动作只删除
  `<P4 根>/.meka/project.json`，项目源码和数据库中的内置
  注册表均保留。
- 角色 manifest 的创建、读取、更新和删除。
- 角色左侧导航只显示标题；内置角色编辑首次保存时将完整 bundled 快照写入项目文件，
  自定义角色 manifest 仍保存在应用 userData，内置角色删除仍受 bundled 角色完整性约束。
- 项目元数据扫描：rules、skills、MCP、`AGENTS.md`。扫描器通过 ripgrep include glob 只枚举
  元数据候选和用于判断 P4 归属的 `.p4ignore`，并排除 Unity `Library`、`Temp` 等生成目录，
  不再复用大项目完整文件列表的前 30000 条截断结果；如果元数据候选自身触发上限则失败
  关闭，不得用不完整发现结果覆盖项目文件。
- 角色技能恢复为 XDMaker 的内置技能目录选择，不再要求手工输入 Skill ID；旧版路径引用
  和目录中无法识别的历史 ID 仍可见、可保留或移除。
- 项目正式流程配置恢复 Jira 链接剪贴板识别和 GitLab URL 从项目 Git Remote 读取。
- 项目配置文本框统一使用 Cindy Settings 输入 token；静止状态只显示普通边框，只有
  获得焦点时使用 focus border，Light/Dark 共用设计变量。
- 原始 MCP 凭证拒绝写入；只允许 `{{secret:name}}` 引用。
- 内置 SAGA2 项目。其内置基线的 `workflowType` 为 `none`（即**默认不启用正式流程**）：
  内置基线下侧栏不出现「正式流程 / 普通对话」子分组，新建入口只有普通对话。用户仍可在项目
  详情页把工作流类型改为 `jira` / `gitlab` 启用正式流程；`jiraProjectKey: "SAGA"` 作为
  可复用配置保留在基线里，`none` 状态下不下发、界面也不显示，改回 `jira` 时立即可用。
  `formalWorkflowEnabled` 由 `workflowType` 派生（见 `projectConfig.ts` 的
  `normalizeMekaProjectFile`），因此两者不需要分别维护。
- 每个项目（含内置 SAGA2 和用户新建项目）都有 1 个共享“默认角色”，另有 SAGA2 的 1 个
  业务内置角色（**2026-09-23 起**；原「通用开发」已退役，见 §11.26）：
  - 默认角色（稳定 ID `<projectId>-default-role`，内置、只读、不可删除）：**出厂即全量**
    —— `useProjectDefaults: true` + `includeAllProjectMetadata: true` +
    `includeAllBundledSkills: true`（第三个开关是 2026-09-23 第二批追加的，见 §11.27 F4），
    吸收项目 `roleDefaults`、项目当前全部有效元数据与**包内 catalog 扫描到的全部 skill**；
    `skills` / `rules` / `promptFragments` / `projectMetadataSelection` 的显式列表刻意留空，
    **唯一的显式项是 `mcp: [{ id: 'meka-design' }]`**——它来自项目侧推导不出来，必须显式声明。
    规范类元数据（`agents-md` / `rule`）
    **不内联正文**（战斗 workflow 角色例外，见下一条），由 order 65 段
    `[MEKA_PROJECT_REFERENCES]` 投递「作用范围 + 绝对路径 + 描述」，
    正文按需读取；不带 `workflow`、不注入战斗 promptFragments。它是新建 Meka 会话的默认选中项。
  - 战斗开发：只选择战斗设计、SkillEditor、战斗客户端与数据相关知识，挂载 Meka Unity 官方 CLI、
    MCPRouter 和项目管理能力；模块配置按服务端执行契约处理，不能用 Unity 编辑能力推断
    服务端已经支持；生产流程先执行 P4、Meka Unity 官方 CLI、MCPR 三项环境门，再进入只读探索、集中
    澄清、方案确认、执行验证，目标技能 ID 和修改范围未由用户明确确认前不得从 Unity 当前
    窗口、选中项、缓存或历史技能推断。**规范类元数据（`agents-md` / `rule`）对战斗角色保持
    改动前的内联投递**、不产出地址型引用（战斗参考路径是封闭精确白名单，策略层会拒绝读取
    工作区根 `AGENTS.md`；见 §11.27 F3）。
- `combat-config` / `combat-debug` 历史会话迁移到 `combat-development`；`general-development` /
  `system-development` / `system-overview` / `system-debug` 历史会话重绑到**会话所属项目的**
  `<projectId>-default-role`（别名表与固定目标映射表分工见 §11.26）。该重绑 SQL 带
  `AND meka_project_id IN (SELECT id FROM meka_projects)` 守卫：目标行只对**已登记项目**存在，
  而 `sessions.meka_project_id` 没有外键，项目登记被删后会话可以合法存活；不加守卫会让这类
  孤儿会话改绑到不存在的角色行，触发 FK violation 并使整个播种事务失败（详见 §11.27 F2）。
  项目文件中的这些旧内置
  快照**只在 `saga2` 的项目文件里**从有效配置中过滤，但其他自定义角色保留不变。
- 内置项目/角色幂等播种。
- 启动播种同时为**所有已登记项目**补齐共享默认角色行（用户新建项目不在内置项目播种范围内），
  新建项目时通过 `ensureMekaDefaultRoleRow()` 立即建行，无需等到下次重启。冲突子句只在
  `is_builtin = 1` 时生效，绝不接管或覆盖同名用户自有角色行。
- 旧 Meka 会话缺少项目绑定时回填到 SAGA2。

项目与角色配置的运行时契约：

- SAGA2 包内 `project.json` 保留当前项目基线；**包内业务角色只剩 `combat-development`**
  （2026-09-23 起；原 `general-development.json` 已删除），不再与 `xdmaker/meka/main` 的历史角色
  清单逐字节一致。共享默认角色没有包内 manifest 文件，由
  `mekaDefaultRoleManifest()` 在内存与建行时生成，避免任何项目文件携带它、也避免它被
  用户编辑后写回。`<projectId>-default-role` 行是 DB 上的内置行，`meka-role:update`
  对它返回 `MEKA_BUILTIN_READ_ONLY`；`meka-role:read-manifest` 自 2026-09-23 第二批起走
  **配置 IO 路径**、返回**展开后的有效清单**（首轮「对它不展开」的结论已被反转，反转理由与
  三层回退口径见 §11.27 W10）。展开只对清单里那三个 opt-in 开关任一为 `true` 的角色生效，
  其余角色原样返回、连项目配置都不读；面板因此能同时显示「继承而来的条目」与角色自己声明的
  条目。展开结果在**确有派生项时**还会附带一个**只用于展示、绝不落盘**的
  `derivedEntryKeys: { rules, skills, mcp, metadata }`（= 展开态与 `stripSelectAllDerivedEntries`
  剥离结果的差集）；面板据此**对派生行不渲染删除按钮**（rules / mcp / 技能 legacy 与未识别项四处）——
  派生行在每次解析时都会被项目默认值 / 元数据 / catalog 展开**重新加回**，删除只改草稿、保存后还会
  回来，**唯一有效的排除方式是勾选框的 `enabled: false`**（2026-09-23 W25 批次落地，见 §11.28）。
- 原 Meka 的 6 个内置 Skill 继续保留；稳定英文 `name` / `skillId` 继续作为运行时契约，
  中文名称和中文描述写入标准 Skill frontmatter，其中展示名位于
  `metadata.display-name`。角色编辑器优先显示中文名，不再直接把 `remote-operations` 等
  英文 ID 当作用户可见标题。其中 P4 Skill 的操作约束与历史版本一致，其余
  Skill 只保留 Cindy 架构所需的最小术语适配（capability/snapshot → 当前项目与角色配置，
  allowlist → 当前项目实例绑定）。远程操作 Skill 的实例发现、创建模板、绑定确认、
  Remote Orca Worker 目标校验、报告和失败分支已完整保留，不能再压缩成摘要。
- 项目 `roleDefaults` 先与角色 manifest 合并；角色同 id 配置覆盖项目默认项，
  `excludeDefaults` 可精确排除项目默认 Skill、MCP 和项目元数据。
- 角色 `prompt` 与 `promptFragments` 直接追加到该 Meka 会话的 per-session system prompt。
  **规范类元数据（`agents-md` / `rule`）自 2026-09-23 起不再追加正文**：它们只以
  「作用范围 + 绝对路径 + 描述」进入 order 65 段 `[MEKA_PROJECT_REFERENCES]`，正文由 Agent
  按需读取（原因与边界见 §11.26）。**例外**：`workflow === 'saga2-combat-development-v1'`
  的角色（战斗开发，以及任何声明同一 workflow 的自定义角色）保持改动前的**内联正文**投递、
  不产出引用条目 ⇒ 段 65 对它们拿到空集合、整段不渲染（见 §11.27 F3）。
  另外 `roleDefaults.rules[].text`（角色默认提示词）**始终内联**，它不是 `rule` 类元数据；
  因此「零规范正文内联」只对**元数据通道**成立，不得读成「角色配置里没有任何内联正文」
  （见 §11.27）。
- 旧 path-based 角色 Skill 与 `promptFragments` 仅作为历史角色文件兼容输入，仍从角色
  manifest 相对目录安全解析；它们不会转换成 snapshot。
- 内置 Meka Skill 与项目内选中的 `SKILL.md` 都由当前项目/角色配置解析。正常的
  P4/自定义项目会话直接把完整 Skill 内容投影到该会话 prompt，不向用户项目写入
  `.claude`、`.agents` 或其他生成文件；只有应用托管的历史兼容 workspace 才投影到
  Claude 的 `.claude/skills` 和 Codex 的 `.agents/skills`，并清理上一版由 Meka
  生成的同类投影。
- 项目元数据总开关优先于角色选择；项目禁用的条目不能被角色重新启用。项目 Skill id
  使用与原版一致的确定性规范化和冲突后缀规则，中文目录名不会导致会话启动失败。
- 角色可用 `includeAllProjectMetadata` 选择项目当前全部有效元数据，显式角色选择仍按
  `rootPath + sourcePath + itemType` 覆盖自动选择。**2026-09-23 起由共享默认角色开启**
  （`includeAllProjectMetadata: true`；原开启者「通用开发」已退役）；战斗开发继续
  使用精确选择，避免无关知识占用上下文。选中的 `agents-md` / `rule` 只投递地址与描述，
  正文不内联（见 §11.26；战斗 workflow 角色例外，见上文）。
- 角色可用 `includeAllBundledSkills`（通用开关，**不枚举任何 skill id**）选择包内 catalog
  扫描到的全部 skill，显式选择按 `skillId` 覆盖它，`enabled: false` 可精确排除单个。
  该开关与 `includeAllProjectMetadata` 都属于「白名单式重建」的 manifest 字段：**新增字段必须
  同时在 `normalizeMekaRoleManifest` 里透传**，否则经「复制角色」与项目文件读写的角色会静默
  丢字段（维护不变量，见 §11.27 F4）。
- 全量展开项与作者显式选择的容错口径**不同**（见 §11.27 F1）：`rootPath` 不在允许根、`..`
  逃逸项目根、未知 `itemType` **任何来源都抛错**；作者显式选择（角色清单 + 项目
  `roleDefaults.projectMetadataSelection`）解析失败**仍 fail-closed 上抛**；只有
  `includeAllProjectMetadata` 自动展开出来的项在解析失败时 `warn` + 跳过。
- 普通 Meka 任务由 Host 动态挂载 `mcp-router`，不受项目默认项、角色 provider 选择或旧任务
  角色配置影响；角色与项目默认项只决定额外业务 provider。项目绑定继续限制实例类 Router
  工具，项目元数据中的 MCP 配置也参与解析。专用 MCPR 远端 Worker 保留窄能力隔离。
- Meka 外部能力现分为平台层与业务层：平台 Skill 负责本地、MCP、MCPRouter 远程项目、
  远程 Agent 和 Orca Worker 的选择、配置与恢复；业务 Skill 负责项目工作面和证据优先级。
  SAGA2 的 `saga2-server` 是绑定 MCPRouter 的远程项目参考工作面。服务器请求先由 Host 自动
  恢复已保存登录、复用/绑定唯一匹配实例，或从唯一匹配模板创建并绑定，然后直接走远程项目
  只读能力；自动恢复只有在返回 `fallbackUserAction` 或失败时才提示用户。不再把创建只读 Orca
  Worker 作为默认入口；Worker 仅在只读能力不足或用户明确要求独立远程执行时升级使用。远程项目只读能力与远程 Agent runtime 分开判断，服务器写入、
  分支、服务管理和部署仍保持独立权限边界。战斗环境不在 Host 启动阶段聚合检查；实际工具
  调用失败时再按具体依赖返回引导或阻塞。普通 Meka 任务不注入业务插件主动指引，插件信息
  通过 Ghost 发现链被动提供。
- 普通 Meka Lead 会话、lazy resume、context-usage lazy create、scheduler/IM 等所有经
  `bootstrapSession` 的启动入口，都会在 `maker.createSession` 前解析当前
  `mekaProjectId`/`mekaRoleId`，把角色 prompt 与 MCP provider 选择写入本次
  create opts；`projectRemoteInstanceIds` 只表示当前项目可通过 MCPRouter/Worker 访问的
  远程实例，不会被塞进 `extraDirs`，也不会伪装成本机 workspace root。
- 角色选择 `meka-design` 时挂载独立的 `meka_design` provider，并从 OS 加密存储读取
  当前唯一 endpoint。即使同一角色也启用了 `mcp-router`，Router 的项目级工具发现会
  过滤其 MekaDesign 静态路由，直接调用同类 Router 工具也会拒绝，避免同一会话同时
  访问两个设计地址。
- Claude 会话直接使用 HTTP provider；Codex 的进程级 MCP 集合在首个 thread 前冻结，
  因此无论启动时是否已配置 endpoint 都预注册本地 `meka_design` 动态代理，并在每次
  `tools/list` / `tools/call` 时读取最新加密配置和可信 thread context；运行中新增或替换
  endpoint 不需要重启 Codex host。非 Meka 会话或未选择 `meka-design` 的角色只得到空
  工具列表，不能借进程级 bridge 越权访问 endpoint。
- SAGA2 当前项目元数据基线按实际工作区完整发现 55 项：48 个项目 Skill、7 个 Agent
  入口。每项都保存内容指纹、子项目归属、中文展示名与描述、职能、领域和启用状态；
  `CLAUDE.md` 重复入口、Codex alias 镜像与 Unity 侧旧战斗设计镜像保留发现记录但默认禁用，
  避免共享默认角色的全量元数据注入产生重复或非权威上下文。后续发现按
  `rootPath + sourcePath + itemType` 刷新文件来源字段和内容指纹，同时保留项目人工维护的
  中文展示名、描述、备注、职能、领域与启用状态；新文件再进入人工归类流程。
- 两个 SAGA2 内置角色都显式挂载 Meka Unity 官方 CLI；连接失败只表示本机 Meka Unity
  官方 CLI 不可用，不得转而手写 EditorScript 绕过项目 Skill 的工具边界。
  战斗角色在自身 manifest 中显式选择 `remote-operations`、`orca-coordination`、
  `saga2-overview`、`p4-operations`、`safety-boundaries`，并显式挂载业务层
  `project-agent`；平台层 `platform-capabilities` / `mcp-router` 由 Host 动态注入，不出现在
  项目或角色开关中。服务端
  仓库内容检查走已绑定 MCPR 远程项目，不能把本地 Unity 文件或 Meka Unity 官方 CLI 查询当作服务端
  实现证据。
- `combat-development` 绑定 `saga2-combat-development-v1` Host 工作流。任务启动时 Main
  实际检查 P4 映射/写权限、Meka Unity 官方 CLI 项目发现/进程与健康状态、MCPRouter 服务器项目绑定/
  可用性；任一项失败时返回预警与恢复指引，但不停止业务探索。Host 在具体工具实际使用时只按
  该工具依赖的 P4、Meka Unity 官方 CLI 或 MCPRouter 状态裁决，并返回原因与解决方案。运行中通过自动挂载的
  `mcp_router.check_combat_environment` 重跑同一检查并刷新各依赖状态；不新增插件选择步骤。
- 战斗模块配置每次都执行服务端契约门，但远程代码实查采用分级策略：完全复用既有模块
  契约时，可引用与当前远程项目同一基线、能定位到具体服务器路径或符号的既有证据；新增或
  改变模块类型、字段编码、参数形态、执行语义，或证据缺失、过期、基线不明时，必须通过
  MCPR 读取当前服务器实现。需要实查而 MCPR 不可用或无授权时，在 Unity 资产写入前停止。
  Unity 类型表、资产保存和 JSON 导出成功都不能替代服务端证据。
- 战斗角色中的资料与 Agent Skill 只用于定位；能力语义仍需以权威表/Schema 和导出格式、
  客户端运行时消费代码、当前服务器实现组成确定性证据链。首次只读探索不得绑定 Unity 当前
  窗口技能；探索后集中澄清技能 ID、修改模式、修改范围和未决业务语义。目标确认后完成专属
  取证，明确给出模块/Timeline/客户端/配置的组合方案，并把服务器代码仅作为现有能力证据；
  取得用户同意后才允许修改本地资产、表格、JSON、P4 或客户端代码。服务器能力证据不足或
  明确缺失时停止并转交服务器程序，不得把需求硬套进可编辑的
  Timeline 或既有模块。远端实例标识按不透明值处理，回复与项目内容均不得泄露 endpoint、
  API key 或凭证。
- 战斗角色在任何需求探索前必须用当前只读证据确认三条执行链：Meka P4 或命令行 `p4` 能
  覆盖当前 SAGA2 客户端工作区并提供 edit/checkout，Meka Unity 官方 CLI 连接正确 Unity 项目，已绑定的
  SAGA2 服务器 MCPR 远程项目可达且可用。配置存在、缓存状态、可见窗口和历史成功都不能代替
  当次检查。任一项失败时先协助完成设置、启动、绑定或诊断，不得继续战斗业务，也不得换用
  直接文件写入、本地服务器猜测或 SSH。阶段切换与首次写操作前重新检查；中途出现断连、过期、
  不可用或项目错配时，立即回到环境门并重跑全部三项，完整恢复后才继续，同时刷新可能因中断
  而过期的 revision 与运行时证据。普通业务查询无匹配、路径/引号错误、文件缺失、非零退出或
  Unity 临时锁文件读取失败不表示三条链路断开，不得据此重复环境复检。
- 战斗策划需要核对服务器能力时，战斗角色的远端任务必须先读取服务器仓 `AGENTS.md`，并由
  Host 永久限制为只读；不加载战斗策划服务器 Skill，只允许文件读取和 Host 可证明只读的命令，
  不修改文件或分支、不改 Excel、不生成文件。服务器 Worker 不继承 Lead 角色的 Meka Skill、
  Skill snapshot 或项目 MCP，业务/项目 MCP 全部拒绝。服务器 Worker 不依赖
  `orca_worker_bridge`；专用提示词要求 Worker 不搜索或重试该工具，只输出一次结构化
  终态报告，由 Orca auto-bridge 可靠投递给 Lead。Host 仍保留精确的 `send_to_lead` 白名单供未来
  显式暴露该工具的传输使用；这样既避免 Windows
  本地 Skill 根路径被错误注册到远端 Linux Runtime。Worker 返回简短
  `serverCapabilityReport`，由
  `mcp_router.validate_server_capability_report` 校验。`supported` 可作为当前 HEAD 的能力证据；
  `unsupported` 或 `uncertain` 立即停止当前实现并生成程序交接报告，服务器程序在独立流程中
  实现。战斗方案的实施面不得包含 `server`。
- 战斗 Lead 与服务器 Worker 的 Shell 探索只使用单一只读命令，本地允许 `rg`、`rg --files`、
  `Get-Content`、`cat` 或 `git status/diff/show`，远端优先使用 `git grep`，不假设安装 `rg`；禁止
  变量、管道、重定向、命令串联或自行拼装脚本。战斗策略已覆盖标准 `/bin/bash -c`、
  `/bin/bash -lc` 包装和严格 `git grep` 的分类测试，但普通 Shell 执行路径尚未生产接入
  `evaluateCombatToolExecution`，所以这一层当前是 prompt/权限契约而非 Host 硬门禁；MCP 与公共
  Ghost 路径仍由 Host 确定性拒绝越界调用。
  需求足以描述服务器语义后，Lead 在读取最少必要规则和本地证据后立即创建 Host 注入 Agent 的远端 Worker，
  不等待本地穷尽扫描；本地查询限定文本文件和具体目录，不递归扫描 Unity 根目录、Library、Temp、
  Logs、二进制资源或锁文件。
- MCPR Worker 工具获准时先进入 `dispatching`；只有 `create_worker` 返回真实 dispatched/queued
  信号，或 `send_to_worker` 返回成功唤醒状态后，Host 才进入 `pending`。工具失败、首任务未派发
  或调用异常会回滚为 `retry-required`，不会永久锁死任务。`dispatching` / `pending` 拒绝实施调用、
  客户端读取、Shell、业务 MCP 和 Orca 主动轮询，但始终允许 `check_combat_environment` 清理旧
  派发并重跑 P4、Meka Unity 官方 CLI、MCPR 三项门禁；环境恢复后必须重新派发。
- Worker 完成后输出可直接 `JSON.parse` 的原始报告对象，由 Orca auto-bridge 以新消息唤醒 Lead。
  auto-bridge 实际成功投递后，Host 才按 Lead、Worker ID、Worker session 和本次派发记录进入
  `report-ready`。`validate_server_capability_report` 只接受与实际回传 JSON 结构完全一致的报告并
  一次性消费；回传前伪造、改写、串用其它 Worker 报告或重复提交均拒绝，无效 JSON 则进入
  `retry-required`。Lead 不得自行代写报告；报告 `head` 必须是远端真实 Git SHA，“未取得回执”
  等占位内容不能通过。
- 服务器核查 Worker 使用 Host 从唯一合格 MCPRouter 实例解析的真实 Agent 类型：Claude 映射为
  `claude-code`，Codex 映射为 `codex`，并使用对应 Host 默认模型路由；Host 会拒绝 Agent 与实例
  或任务注入值不一致的创建。核查改为最小充分证据：任一必要语义明确不支持时立即
  返回 `unsupported`，不再穷尽其它能力；只有证据冲突或读取失败时返回 `uncertain`。
- 战斗角色只加载策划库中的权威 `saga2-project-battle-designer`，不再同时加载 Unity 工程内
  被其标记为历史副本的同名 Skill；具体 Unity 模块、Timeline、特效和代码 Skill 仍从
  `saga2_unity/.agents/skills/` 精确选择。
- `meka-host-risk-policy` 与 `meka-p4-boundary-policy` 是当前内置角色允许的 Host
  policy 引用；未知 policy 引用会阻断启动，避免配置被静默忽略。MCPRouter 每次调用
  都重新核对工具、项目实例绑定和风险元数据，高风险调用复用 Cindy permission
  interaction 且每次都需用户显式允许。
- 新建 SAGA2 会话时，项目路径标记 `saga2` 必须解析成当前设置中的绝对 P4 根目录；
  自定义项目也必须提供绝对路径。P4 根目录未配置时阻断创建，不能把 `saga2` 当作相对
  目录启动。某个已选择项目元数据文件在本机缺失时仅记录警告并跳过该条，避免部分仓库
  未同步就阻断所有会话；未知内置 Skill、项目/角色错配、缺失 manifest 等核心配置错误
  则阻断启动，避免静默降级。
- SAGA2 普通会话发送和创建目标前还会先检查 P4 根目录及至少一个已识别子目录；缺失时
  恢复 XDMaker 原确认弹窗，并可跳转“设置 → Meka 助理”。设置 IPC 自身异常沿用原版
  fail-open，避免读取故障误阻断全部会话。
- 配置在每次 session bootstrap 时直接读取，没有 capability snapshot、激活状态或
  白名单作为第二真相源。P4/自定义项目和远程会话都将同一批已解析 Skill 内容随该会话
  prompt 下发。

关键实现：

- `apps/desktop/src/main/meka-projects/runtimeConfig.ts`
- `apps/desktop/src/main/mcp-integrations/meka-runtime-mcp.ts`
- `apps/desktop/resources/meka/skills/`
- `apps/desktop/src/main/maker-ipc/register.ts`
- 保留用户自有的保留 ID，不用内置播种覆盖用户数据。

关键实现：

- `apps/desktop/src/shared/meka-projects.ts`
- `apps/desktop/src/main/meka-projects/`
- `apps/desktop/src/main/localDb/ipc/mekaProjects.ts`
- `apps/desktop/src/main/localDb/ipc/mekaRoles.ts`
- `apps/desktop/src/main/localDb/ipc/mekaProjectMetadata.ts`
- `apps/desktop/resources/meka/projects/`
- `apps/desktop/resources/meka/roles/`
- `apps/desktop/src/main/meka-projects/resourcePaths.ts`
- `apps/desktop/forge-meka-resources.ts`

### 4.5 Meka 会话与正式流程

已迁移的会话字段：

- `workspace_kind = 'meka'`
- `meka_project_id`
- `meka_role_id`
- 旧版 `meka_role`
- `is_formal`
- `formal_type`
- `formal_link`
- `formal_ref`
- `formal_content_json`
- 历史 schema 中仍保留 `capability_snapshot_json` 兼容列，但应用 DTO、创建参数和
  Renderer Session 类型已移除 snapshot 字段；Main 不读取或写入该列，新会话依赖数据库
  默认 `NULL`，项目/角色运行时也不把该列作为配置来源。
- 历史四角色会话没有 `meka_role_id` 时，不改写旧数据库行；启动时按**会话所属项目**的共享默认
  角色（`<projectId>-default-role`）派生运行期角色，避免把历史程序角色误解释成新的战斗开发角色
  （2026-09-23 之前派生的是 saga2 的 `general-development`，该角色已退役，见 §11.26）。新会话仍必须显式
  提交项目和角色。

创建时冻结项目、角色和正式流程数据，后续普通 session patch 不能偷偷替换这些身份字段。

正式流程：

- Jira 链接必须属于项目配置的 Jira Key。
- GitLab 链接必须属于项目配置的 HTTPS host/project。
- Issue 内容做大小和结构校验后冻结到会话。
- 首条消息由 provider 以确定性方式生成。
- 兼容旧 Jira 字段向 provider-neutral formal 字段迁移。

侧栏：

- Meka 是 Projects / Dialogues 的同级产品区。
- 项目即使尚无会话也会显示。
- 启用且配置完整的正式流程项目固定显示：
  - 正式流程
  - 普通会话
- 历史 `is_formal = 1` 会话直接归入“正式流程”。
- 正式流程未启用时保持扁平显示，避免旧 formal 标记制造虚假分组。
- 删除或暂时不可用的项目绑定仍显示在“不可用项目”分组。
- 旧版无项目绑定会话保留在“旧版 Meka 会话”分组。
- 项目注册表删除不会删除历史会话，也不会把 `meka_project_id` 清空；该字段是保留历史
  分组所需的软引用。项目表删除后，会话按原 ID 显示为“不可用项目”，新建会话仍必须
  通过 Main 侧校验绑定到当前存在的项目和角色。
- 置顶和活动时间排序语义沿用 Cindy 现有会话列表。
- 「Meka 助理」段头右侧与主列表「全部任务」段头对齐：同一套「收起所有分组」与
  「侧边栏显示设置」按钮（2026-09-15 用户裁决）。收起按钮只作用于 Meka 自己的项目分组
  （含「不可用项目」/「旧版 Meka 会话」孤儿桶），再点一次展开项目行与二级子分组；
  整段收起仍由标题旁箭头负责，整段已收起或没有项目分组时该按钮退场。显示设置打开的
  是**侧栏级那一份全局菜单**，不是 Meka 专属菜单：Meka 段本就消费其中的 Agent 筛选、
  最近活跃、文字/列表形态与任务信息复选，而分组三开关、任务排序与项目顺序按既有的
  有意分歧不作用于 Meka 段（依据
  `docs/dev-rules/meka-whitelist-verification.md` WL-3.4）。

新建入口：

- Meka 只作为一级产品分类，SAGA2 与用户新建项目是其下平级项目。
- 未配置正式流程时，项目行悬浮提供普通会话新建入口。
- 已配置正式流程时，项目行不再提供含糊的新建动作；“正式流程”和“普通会话”
  二级分组各自悬浮提供对应的新建入口。
- 普通会话沿用 XDMaker Meka 原流程，进入 Cindy 统一 `/cc-agent/new` 草稿页，而不是
  在项目/角色管理页直接建空会话。
- 直接改造并复用草稿页右上角原有的项目/对话选择控件，在同一个弹层中提供普通对话、
  Cindy 项目和 Meka 项目普通会话；Meka 项目不是第二套项目按钮，也不在此暴露正式流程。
  角色选择仅在 Meka 草稿中新增到原项目选择器左侧，保证项目选择器及其右侧
  branch/worktree 控件位置不因会话类型变化；角色控件复用原控件的尺寸、token 和
  Cindy 模型选择弹层的搜索、列表、选中态与空结果交互。正式流程锁定项目但仍允许
  选择角色。
- 正式流程先打开 Jira/GitLab 事项选择器；Main 校验账号、项目归属并冻结事项快照成功后，
  才进入同一个 `/cc-agent/new` 草稿页。
- 正式草稿预填 provider 生成的确定性首条消息，并显示事项 ref；退出正式流程后退回同项目的
  普通 Meka 草稿。
- 项目/角色管理页只负责配置，不再提供普通/正式会话的旁路创建入口。
- Cindy 原有草稿页内容保持不动：顶部模式/分支/worktree、底部模型与权限、快速开始和
  “新建目标”等保留原位置与原行为；Meka 只增加必要的项目/角色上下文。

关键实现：

- `apps/desktop/src/main/localDb/mapper.ts`
- `apps/desktop/src/main/localDb/ipc/sessions.ts`
- `apps/desktop/src/main/localDb/ipc/mekaFormal.ts`
- `apps/desktop/src/main/meka-formal/`
- `apps/desktop/src/renderer/features/cc-agent/MekaFormalIssueModal.tsx`
- `apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx`
- `apps/desktop/src/renderer/features/cc-agent/sidebar/sections/MekaAssistantSection.tsx`
- `apps/desktop/src/renderer/features/cc-agent/useMekaSessionScope.ts`

### 4.6 项目/角色管理 UI

初次迁移把项目切换、项目表单、全部角色、远程 MCPR、项目知识和正式流程一次性铺在
同一长页面中，不符合 Cindy 已有管理页面的渐进式层级。本轮改为：

- 左侧 Meka 入口默认进入 Meka 插件目录；Meka 列表页顶部固定为“插件 / 技能 / 项目”三个
  同级页签，复用上游插件管理页的宽度、胶囊 Tab、搜索／动作区与窄宽堆叠布局。
  > **后续修订（2026-09-24 第三轮上游同步）**：上游本轮把该页的胶囊 Tab 换成共享控件
  > `SegmentedControl`（`apps/desktop/src/renderer/features/plugin/PluginManagementLayout.tsx:17,192`）；
  > Meka 的三个页签已整体**重挂到上游共享 `SegmentedControl`**，不自建平行控件。页签位次、
  > 「插件 / 技能 / 项目」三个列表入口与 `/cc-agent/meka*` 路由不变；该控件只属于三个列表入口，
  > 仍不侵入详情页。证据：`PluginManagementLayout.test.tsx` 21/21、`MekaSkillMarketListView.test.tsx` 2/2，
  > 详见 [`2026-09-24-origin-main-to-meka-main.md`](./2026-09-24-origin-main-to-meka-main.md) §6.9。
- “插件”只展示现有 MCPRouter Meka 插件目录及其本机归属项；“技能”使用 Cindy 上游
  技能首页、推荐卡、本地分组、预览侧板和安装目标选择器，只把远端目录／预览／安装适配到
  MCPRouter；首页保留 Skill Hub 下钻入口并进入 MCPRouter 驱动的 Meka Skill Hub，本地
  分组只显示 registry `origin = installed` 且 provenance 为 `meka` 的下载技能；“项目”进入原项目库，
  不默认选中第一个项目、不展示任何配置表单。带 `projectId` / `roleId` 的角色配置直达
  URL 继续落在项目页，不因默认入口改为插件而改变。
- Meka 插件与项目列表页使用同一内容层级：28px 大标题、14px 副标题、下方 20px
  内容分区标题及一致的垂直留白；项目页复用现有“Meka 项目 / 管理项目角色与正式流程”
  四语言文案，不再以较小的项目列表标题直接开场。
- Meka 技能不得保留自定义卡片、详情 Dialog 或另一套安装交互；共享组件的变化必须同步
  生效，渠道差异只能进入数据适配器和必要的 MCPRouter 来源文案。
- 点击具体插件或项目后继续使用各自原有详情布局；Meka 顶部页签只属于三个列表入口，
  不侵入详情页。Meka 本地技能进入 Cindy 现有技能详情链路。
- 项目库复用插件页的居中宽度和标题层级；项目卡片直接同步本地 Skill 卡片的网格、
  尺寸、图标容器、阴影、hover、标题行、描述行与右侧进入箭头，不单独设计 Meka 卡片变体。
- 项目卡片展示项目名称与描述/路径；内置项目在 Skill 卡片“本地”来源标识的同一位置
  显示“内置”，当前内置 SAGA2 通过项目数据的 `isBuiltin` 字段识别，不按名称硬编码。
- 项目卡片在“内置”标识之后追加配置状态标识：项目目录或 `.meka/project.json` 已不可读时
  显示「配置不可用」胶囊，卡片副标题改用注册路径而不是项目描述——此时描述已不可信，
  路径才是用户识别“哪个目录不见了”的唯一线索。状态来自项目投影的 `configUnavailable`，
  Renderer 不自行探测文件系统。
- 配置不可用的项目进入详情页后不再落入死页面：该页给出原因与下一步（说明目录被移动或
  删除会导致此状态、移除注册后可以重新选择目录创建），并提供「移除项目注册」按钮；
  内置项目不提供该按钮。该按钮只移除应用内的注册行，不删除项目文件与历史会话。
- 项目详情页在配置不可用时的兜底动作只有“移除注册”，不提供原地改路径：项目主路径的
  原地移动仍由数据层按既有约定拒绝。
- 项目详情复用 Skill 详情页的 72px 顶栏与“左侧导航 + 右侧内容”骨架。
- 顶栏固定展示返回入口、项目名称、路径与当前内容对应的保存/删除操作。
- 左栏上方固定为“项目信息”，下方为角色列表和新建角色入口。
- 选择“项目信息”时，右侧按 XDMaker 原流程顺序显示：基础信息 → 项目信息
  （项目路径、工作流类型和 Jira/Gitlab 项目标识）→ 远程 MCPR → 职能 / 领域 → 元数据发现。
  正式流程配置属于靠前的“项目信息”，不能放在元数据之后。
- 新建项目时必须在弹窗中选择至少一个本地目录；第一项是不可变主路径，后续项是可编辑的
  只读引用路径。取消选择或选择器异常不会改变草稿。项目保存后主路径保持只读，原地移动由
  数据层拒绝；SAGA2 主路径始终来自设置中的 P4 根目录。
- “职能 / 领域”沿用原版标题与说明：「通用」是职能兜底且只读不可删，领域与职能交叉
  打标并允许为空；不得改写成含义不同的“学科”等新文案。
- 元数据发现按原版固定分为 Skill、规则、MCP、`AGENTS.md` 四组，各组独立显示数量、
  空状态和条目编辑，不能把不同来源类型混排成一个项目知识列表。
- 选择某个角色时，右侧按原流程显示基础信息 → 提示词 → 全局规则 → 技能 → MCP；
  规则/技能/MCP 对应位置可选择项目元数据。内置角色可直接编辑，删除仍保留 bundled 基线
  的完整性约束；自定义角色可复制、编辑和删除。
- 角色页面与运行时完整使用项目/角色 manifest；不恢复已明确排除的通用 S1 capability
  pack catalog、激活、状态、白名单、快照或 inspector。
- 单行输入和按钮使用 pill；textarea 使用 8px 内层圆角；容器使用 12px 圆角。
- 所有颜色来自 Cindy token，未增加硬编码颜色。
- Light/Dark 共用语义 token。
- 五语言文案同步。
- 移除页面结构层级的阴影，遵循 Cindy flat Surface 规则。

Meka 会话侧栏不建立独立视觉规范，项目行、会话行、二级分组、缩进、hover 和悬浮
动作均复用 Cindy 现有 Projects/SessionItem 的尺寸与 token。

迁移 UI 的长期约束：

- 所有 Meka 页面优先复用 Cindy 已有布局、组件和交互，不建立平行设计系统。
- 新增 Meka 列表页、详情页或配置页前，先在 Cindy 中寻找同层级的现有布局类型：
  集合入口优先复用 Plugin/Skill 卡片列表，单对象配置优先复用 Skill detail 左右分栏，
  不得因来源实现是 XDMaker 就把表单平铺成独立页面。
- 不为了容纳 Meka 而删除、移动或替换 Cindy 页面已有内容；确需增加上下文时，放入
  Cindy 已有的同语义位置。例如草稿页右上角原项目选择器只增补 Meka 项目数据源，
  仍统一负责普通对话/Cindy 项目/Meka 项目普通会话切换；角色选择只能加在其左侧，
  复用相同视觉与弹层语义，不得改变原项目选择器的右侧锚点。
- 新增页面同时使用 Light/Dark 语义 token；不得用只适配单主题的硬编码颜色。
- XDMaker 仅作为产品流程与数据语义的事实来源；呈现层以 Cindy 当前 `DESIGN.md` 为准。

**台账（design-inventory）登记（2026-09-24，第三轮上游同步）**：
`docs/design-rules/design-inventory.md` 的 GENERATED 区在本轮同步后**重新生成**，登记 surface 数
**55**（上游基底 **51** + Meka 4 个 `desktop.meka.*` surface：`desktop.meka.plugins` /
`desktop.meka.projects` / `desktop.meka.skills` / `desktop.meka.skills-market`）。
四个 surface **均存在于生产路由上**（`/cc-agent/meka/plugins`、`/cc-agent/meka`、
`/cc-agent/meka/skills`、`/cc-agent/meka/skills/market`），「生产路由覆盖」表与「排除的 redirect」
两处的 Meka 行同时补回；上一轮 Meka 侧为 54（本轮取上游基底后补回 4 个 Meka surface → 55）。
四个 surface 的人工区 owner 仍是 `unassigned`（未认领），本轮只做机械重生成与人工区事实登记，
**未做 Light / Dark 目检**；校验入口 `pnpm check:design-inventory`（生成器 `pnpm design:inventory`，
本轮未复跑生成器）。上游同批把 `SkillhubMarketPreviewPanel` 改名为 `SkillhubMarketDetailView`，
GENERATED 区的可达组件名随之更新；该改名的 7 处悬挂引用收尾见
[`2026-09-24-origin-main-to-meka-main.md`](./2026-09-24-origin-main-to-meka-main.md) §5.2（`UP-06`）。

关键实现：

- `apps/desktop/src/renderer/features/cc-agent/MekaProjectRoleEditorRoute.tsx`
- `apps/desktop/src/renderer/features/cc-agent/MekaProjectRemoteInstances.tsx`
- `apps/desktop/src/renderer/i18n/locales/*/common.json`

仍待手测：

- 窄窗口响应式布局。
- 项目/角色数量较多时的导航密度。
- Light/Dark 的视觉层级。
- 从侧栏新建、切换角色、保存、创建会话的完整交互。

### 4.7 远程 MCPRouter

已迁移：

- Router 账号连接和 cookie 安全存储。
- 静态工具/路由读取。
- 设置页按 MCP endpoint 聚合并展示“客户端”，不暴露具体工具名称；同一客户端下的
  静态路由按组启停，内置/Worker 工具只读。
- Router 返回的 `clientName=MekaDesign` 元数据用于识别候选 endpoint；兼容旧版没有
  clientName、但保留了唯一 `?key=mcp_...` endpoint 的历史路由。
- Cindy 配置 MekaDesign 时只保存独立 endpoint，不再向 Router discover 或删除
  Router 路由。代理会话通过独立 `meka_design` provider 使用该 endpoint；Router
  provider 会过滤已识别的 MekaDesign 工具名称并拒绝旁路调用。
- 项目实例和模板读取。
- 设置页只读展示“远程模板 → 实例 → 可用状态”概览；创建实例和项目绑定仍归项目详情，
  不在全局设置中修改项目归属。
- 从模板创建实例。
- 项目与实例绑定。
- 经授权 cookie 建立 agent tunnel WebSocket。
- 远程实例的可用性、支持状态和绑定校验。
- 不接受 renderer 伪造的远程目标。

远程任务路由的维护不变量：`mcpr:<instanceId>` 是 MCPRouter 账号隧道身份，不是 SSH
host。会话创建、lazy resume、send 前置和恢复路径必须先分类 `remoteHostId`，只有 SSH
身份才能调用 `ensureRemoteHostReady` 或查询 SSH pool；MCPRouter 身份必须交给
`openMcprTunnel` / `createMcprCodexTransport`。分类实现与合并防回归清单见
`docs/dev-rules/mcpr-remote-session-routing.md`。

2026-08-05 回归修复：`4d1e01b7f`（`origin/main -> meka/main`）曾覆盖掉已有的
MCPRouter session-start preflight 分支，导致 `mcpr:<instanceId>` 抛出
`SSH_HOST_NOT_FOUND`。当前已恢复启动分流，并让 SSH-only recovery 路径过滤 MCPRouter
身份；`remote-session-routing` 与 `remoteSessionMakerMemory` 测试锁住该契约。

未迁移 S1 的通用 capability bundle。MCPRouter provider 由项目/角色配置直接选择，
并按当前项目的实例绑定过滤工具；这条链路不依赖通用能力包状态或快照。Router
声明高风险或 Host 根据工具名/结构化 action、environment 判定为高风险的调用，会进入
Cindy 现有权限确认；无窗口、无会话监听或未明确允许时一律拒绝。

关键实现：

- `apps/desktop/src/main/meka-settings/routerClient.ts`
- `apps/desktop/src/main/meka-settings/routerService.ts`
- `apps/desktop/src/main/maker-host/mcpr-tunnel.ts`
- `apps/desktop/src/renderer/components/settings/MekaAssistantSettingsSection.tsx`
- `apps/desktop/src/renderer/components/settings/mekaRouterSettingsModel.ts`
- `apps/desktop/src/renderer/features/cc-agent/MekaProjectRemoteInstances.tsx`
- 外部配套仓 `C:\Workspace\ttdbl3\agentic-os\mcp-router`：
  `packages/server/src/management/route-routes.ts`、
  `packages/server/src/db/repos/static-routes.ts`、`packages/server/src/db/schema.ts`、
  `packages/server/src/routing/loader.ts`、`packages/server/src/management/worker-routes.ts`
  和 `packages/web/src/api/workers.ts`

2026-08-05 新增跨仓 `mcpr` 插件能力契约：所有显式声明该 slot 的插件可申请 Host 固定的
`status` / `configure-login`，以及 manifest 白名单内的逻辑 route。Cindy 不维护业务 URL；
MCPRouter 通过 server-owned capability registry 持续扩展 route。manifest 校验、权限投影、
作者手册、Host IPC 和 Router HTTP gateway 均按该 contract 接线；不允许插件把 `mcpr`
当作任意网络代理。事实契约见 Cindy
`docs/dev-rules/mcpr-plugin-capability.md` 与 MCPRouter `docs/mcpr-plugin-capability-gateway.md`。

2026-08-05 同步完成首条运行时链路：Desktop preload/Main `GhostMcprSlot` 使用 Host
保存的 MCPRouter session 调用 Router session-only capability gateway，首个业务 route
为 `other-configs.get`。插件只提交 owner username、配置名与 `account` scope；Router
沿用 existing other-config private/shared/public 权限，并把无权与不存在统一映射为
`ROUTE_NOT_FOUND`。`meka-capability-check` `0.4.0` 提供登录状态与读取真人验收入口。
宿主通用登录窗口仍只能从 Cindy 设置打开，插件 `configureLogin()` 暂不主动拉起窗口。

#### 4.7.1 MCPRouter Meka 插件仓库

2026-08-03 Desktop 与 Meka 插件作者契约新增 `reveal` 能力槽：插件可通过
`cindy.reveal({ path })` 请求宿主在 Explorer/Finder 中选中一个已存在的本机文件或文件夹。
文件夹由系统文件管理器打开父目录并选中。该能力独立于 `fs`，由 Main 重新执行 realpath/stat 校验并限速，结果不回传路径，也不支持
SSH 远程工作区路径；Meka 插件仓同步 `ghost.json` slot、Forge 手册快照和示例用法。

2026-08-03 `pick` 槽扩展为 `file` / `directory` 两种系统选择模式。用户亲选文件或文件夹后，
仅声明 `node` 或 `reveal` 的插件获得绝对路径；`file` 模式不支持目录过户票据，目录票据仍只
适用于 `directory` 模式。该能力不进入远程/移动端，Host 继续负责窗口挂靠、取消、限速和权限校验。

本轮新增的 Meka 插件分发不依赖上游 Cindy 服务端。公开目录只依赖 MCPRouter 部署地址，
个人与指定用户分享目录复用已绑定 MCPRouter 的身份：

- MCPRouter 同进程加载独立 `@mcp-router/meka-plugin-registry` package；后台新增
  “Meka 插件”页签，普通用户可上传自己的 `.cindy` Release、切换仅自己／公开／指定用户
  分享，并软删除自己的插件。
- 后台管理继续使用 MCPRouter Session Cookie。未绑定客户端使用独立的
  `/api/public/plugins*` 列表、详情和下载授权接口，不发送任何凭证且只能观察
  `visibility=public`；已绑定客户端使用 `/api/plugins*`，携带 Meka 绑定时自动创建并保存到
  OS 加密存储的 client key，可观察公开、自己拥有及明确分享给当前 Router 用户的插件。
  Cindy 登录 access token、Router Session Token 和密码均不进入插件交付请求。
- MCPRouter 内部 `private / shared / public` 对 Cindy plugin delivery v2 分别投影为
  `personal / personal / public`；分享 ACL 不进入 wire protocol。
- `.cindy` 原始字节按 SHA-256 内容寻址写入 MCPRouter 的持久化数据目录；Release
  不可覆盖，修改包内容必须上传新版本。下载继续遵守客户端既有 HTTPS、短期过期、
  Content-Length 和 SHA-256 校验。上游 Cindy 市场继续保持 8 MiB 上限；Meka 市场仅在
  Release manifest 已通过共享校验且声明 `node` 时允许最多 128 MiB，普通 Meka 插件仍为
  8 MiB。该渠道策略只注入 Meka 的独立 service 实例；下载按流写入排他创建的临时文件并
  增量计算 SHA-256，失败清理未验证文件，不在 Main 内存聚合完整大包。内网部署由 Caddy
  在标准 443 端口为
  `https://mcpr.meka.pawdy.fun` 终止 TLS，MCPRouter 容器内的 HTTP 只用于反向代理和部署机
  本地诊断；证书通过 DNS-01 签发且公开受信。客户端继续直接复用
  `@cindy/plugin-protocol` 的单参数、HTTPS-only parser，不修改协议 submodule，也不为
  Meka 渠道增加明文 HTTP 例外。
- Meka 市场显式安装／更新使用 Desktop-local 的 operation-scoped 进度事件：Renderer
  生成 UUID，Main 只向发起安装的可信 WebContents 回传准备完成后的下载字节与安装阶段，
  preload 校验 payload；市场详情安装／更新按钮以及已安装插件详情、列表更新按钮都展示
  准备、下载百分比和安装／更新状态。事件不携带签名 URL、临时路径、凭证或包内容，页面
  关闭不会取消已经开始的安装。Mobile／device-link 不提供插件市场管理入口，因此该事件
  不加入远程 invoke／push allowlist。
- Cindy 原插件市场继续使用 `pluginApiBaseUrl`；Meka 插件市场始终使用 MCPRouter 地址。
  客户端每次请求都重新读取当前绑定状态：完整绑定存在时走鉴权接口，未绑定或断开后走
  匿名公开接口，不以 401 自动回退，也不复用过期的个人目录结果。未保存 Router 地址时使用
  当前版本的 `DEFAULT_MEKA_MCPROUTER_URL`（支持既有构建期 override）；自定义地址在登录
  配置存在期间继续作为 registry origin。两条市场渠道共用 v2 parser、完整
  manifest/runtime 校验、权限扩张确认和原子替换，但使用相互独立的 owner-scoped ledger；
  从页签顶部导入的本地包另由 host 侧渠道账本记录用户选择，
  避免本机插件或 Cindy 市场插件被误归为 Meka，且不信任 `ghost.json` 自报来源。
- Renderer 复用同一插件管理页时，共享市场操作统一由当前 surface 选择渠道：普通插件页走
  `pluginMarket`，Meka 插件页走 `mekaPluginMarket`。2026-08-06 修复了推荐卡片快捷安装在
  预取详情时硬编码 Cindy `plugin-market:detail`、导致 MCPRouter 插件 ID 被送到 Cindy
  registry 并返回 `PLUGIN_NOT_FOUND` 的问题；卡片快捷安装、详情页、单项更新、批量更新和
  卸载现在共用同一 surface 适配器。定向测试锁定两种 surface 的映射，并禁止双市场页面的
  `snapshot`／`detail`／`uninstall`／`markLocalInstall` 绕开适配器。Meka 安装包装层只追加
  operation-scoped 进度 ID，完整透传共享更新控制器已经绑定的安装事务 options；批量更新与
  真实包复核重试都会保留 `expectedInstalledApproval`、目标 manifest 和来源替换约束，避免
  Main 因批准态未绑定而安全拒绝更新，也不放宽 Main 的 receipt 新鲜度检查。
- Meka 插件目录从上游“插件 / 技能”管理入口移回左侧 Meka 产品入口，作为 Meka
  “插件 / 技能 / 项目”中的“插件”页；上游插件入口只保留“插件 / 技能”。两个入口继续复用
  同一管理页骨架，但不把 Meka 市场混入上游插件分类。
- 普通“插件”显示手动安装与 Cindy 市场归属项；Meka“插件”只显示 MCPRouter 目录和
  由其独立账本确认安装的项。两者都保留本机插件的导入、创建、启停与配置，差异只在
  分发渠道。从 Meka“插件”页“创建 Meka 插件”时，创作任务明确标记为 Meka 渠道并提示
  打包后到 MCPRouter 上传。创建提示要求 `ghost_forge_pack` 显式传
  `channel: "meka"`；该一次性渠道上下文
  随待安装事件进入标准确认／安装流程，只有安装或更新成功后才写入 Meka 的
  owner-scoped ledger。它不进入 `ghost.json`，普通 Forge、拖入和双击安装也不会推断为
  Meka。“技能”保持原 SkillHub 页面。
- Meka 分类的“添加插件”菜单另提供“从目录加载（开发模式）”。该入口独立于 Cindy 与
  MCPRouter 两套市场：用户选择源码目录并确认 manifest、信任和权限后，客户端将目录登记
  到当前 data owner 的本地开发注册表，并由隔离 watcher 持续监听。首次确认同时绑定排序
  后的包内路径／逐文件内容指纹、data owner 和 session generation；确认后目录内容变化或
  换号／重新登录均拒绝安装并要求重新选择。每次变更先在 OS 临时目录生成 `.cindy`，再
  复用现有包校验与原子 install/update；运行时仍只执行安装快照，不直接执行源码目录。
  原始源码包先完成签名／信任检查；Host 派生身份后移除已失效的源码签名，再把派生包按
  未签名开发快照重新完整校验。开发包使用由原始 plugin ID 派生的独立
  `meka-dev-*` runtime ID；
  slash command 同样派生 DEV 别名，展示仍保留原始 ID，并在卡片、快捷入口和详情图标上
  覆盖斜向 `DEV` 角标。失败保留最后可用快照，源码改 ID 则拒绝自动迁移。
  远端未安装版本、原始 ID 的正式安装版本和开发 runtime 可以同时存在：原市场仍只按原始
  ID 执行“未安装显示远端卡、安装后以安装卡替换远端卡”的规则，开发卡始终作为额外条目，
  不改变远端／正式版本状态。成功同步会重启对应开发运行时并刷新已打开的
  panel/settings WebView。
  移除开发条目会停止监听并走标准卸载；data owner 边界 teardown 会等待开发安装／同步
  mutation，并在切换前停止旧 owner watcher。普通“插件”分类、两套远端 API 和渠道
  ledger 均不感知此注册表，减少后续合并上游时的交叉修改。
- 开发卡右侧动作按能力声明收敛：`panel`、`command` 分别控制“打开界面”和“使用”，
  无直接能力时回落“详情”；开发卡额外提供“打包”。打包弹窗生成保留源码原始
  plugin ID／command 的正式 `.cindy`，可保存到本地；完整 MCPRouter 绑定存在时还可直接
  用 Main 持有的 session cookie 上传不可变 Release。弹窗在登录前后保持同一组动作；
  未配置 MCPRouter 时上传置灰，并原位复用“设置 → Meka 助理”的既有 MCPRouter 配置
  弹窗。登录完成后保留打包流程并立即启用上传，不跳转设置页。Renderer 不接触包字节、
  Router cookie 或密码。弹窗展示源码 manifest 版本，并通过 owner management API 回填、
  编辑和同步 `private / shared / public` 权限及 shared 用户名。远端存在旧版本时显示当前
  与目标版本并在发布前二次确认；相同版本遵守 Release 不可变约束，不覆盖包内容，只同步
  权限并提示先提升版本号再发布新内容。owner API 空列表按首次发布处理；已保存 session
  返回 401 时按登录失效处理，保留当前弹窗和本地打包，并原位提供重新登录入口。Router
  返回 409（例如插件 ID 已被其他账号认领）时，Main 映射为 `ALREADY_EXISTS` 并保留
  截断的服务端原因；其它可读异常也沿 IPC 传递原因，只有无原因时才泛化为内部错误。
- 未发布的 v1 开发注册表若已在手测环境产生，会在首次加载时迁移为同时记录
  `pluginId/runtimeId` 的 v2：先装入独立开发 runtime，再清理曾占用原始 ID 的旧开发快照。
- Cindy 与 MCPRouter 市场并存时，详情、安装、更新和卸载请求始终绑定当前页签对应的
  API 与 ledger；跨源 `ghostId` 冲突继续由既有本机安装冲突检查 fail closed。
- Meka 的插件协议已回迁上游 OAuth scope 上限：
  `network.secrets[].oauth.scopes` 接受 0–256 条，协议包是唯一数值正本；Desktop
  `shared/ghost.ts` 只 re-export 该常量，市场详情 parser、运行时校验和 Forge 作者手册不再
  各自维护 32 条副本。该放宽不改变 schema v2，也不影响已装插件的批准或凭证；旧 Meka
  客户端仍会拒绝 33–256 条的 Release，发布顺序必须保持客户端先行。

服务端落地契约见 MCPRouter 仓 `docs/meka-plugin-registry.md`；客户端关键实现：

2026-08-04 起，本仓 `cindy-protocol` submodule 固定使用
`https://github.com/kapt66/cindy-protocol.git`。Meka 插件的共享 manifest slot 白名单同步加入
`reveal` 与 `cindy.media: ["deposit"]`，使 MCPRouter 市场详情响应与 Desktop 已落地的
文件定位、媒体寄存运行时契约一致；父仓只能
锁定已经提交并可从该 fork 拉取的协议提交，客户端与 MCPRouter 服务端需同步升级 parser。
2026-08-25 进一步把 Desktop 已落地的 `confirm` slot 补入同一共享白名单，并以
`MekaPluginMarketApi.detail()` 回归锁定带该 slot 的 `currentRelease.manifest` 可通过详情响应
解析；否则协议 parser 会在 Desktop 本地权限校验之前先抛
`response.plugin.currentRelease.manifest 不合法`。该枚举扩展不提升 schema v2，旧客户端仍会
fail closed，因此必须先升级协议消费方，再发布依赖确认槽的插件版本。

- `apps/desktop/src/main/meka-settings/routerService.ts`
- `apps/desktop/src/main/plugin-market/api.ts`
- `apps/desktop/src/main/plugin-market/service.ts`
- `apps/desktop/src/main/cindy-brain/mekaDevPlugins.ts`
- `apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx`

验证覆盖 `ghost_forge_pack` 渠道参数透传、pending 安装请求原子消费、普通安装不推断
Meka、安装与更新成功后写入独立账本、Meka 创建提示的渠道约束，以及开发目录登记、
owner 级持久化、自动同步、失败保留、双 ID 派生、v1 注册表迁移，以及远端／正式／开发
版本共存；Desktop 与 `cindy-tools` 均有对应定向单测和类型检查。

OAuth scope 上限回迁的验证覆盖协议包 256/257 边界、Desktop 共享校验器 256/257 边界、
协议包构建与 Desktop typecheck；真实 Cindy 市场中超过旧 32 条的默认插件仍需在客户端
更新后手测详情和自动安装。

2026-07-29 开发目录模式定向验证：Desktop typecheck 通过；Forge、开发注册表双 ID
迁移、远程／正式／开发版本共存、移除与同步串行、DEV 角标、内容刷新、插件卡片／详情
与 Modal 的定向测试通过；变更文件 ESLint、`pnpm check:i18n` 与
`pnpm check:i18n-glossary` 通过，无新增术语违规。Light／Dark 实机与真实目录热更新仍待
开发者手测。

2026-08-05 合并后 UI 回审补齐一处功能断链：插件卡片重构曾漏传开发身份到图标，且漏掉
开发卡“打包”入口、同步失败状态文案和 Meka 列表更新进度展示。现已恢复；开发插件仍在
卡片、快捷入口和详情图标上显示 `DEV`，同步失败仍保留最后可用快照并显示失败状态，列表
更新按钮继续显示准备／下载／安装阶段。新增卡片回归测试；Desktop typecheck 与真实目录
热更新仍待开发者手测。

2026-08-24 修复 Meka 开发插件卡片动作冒泡：卡片本身点击进入插件详情，但“打包”按钮此前
未像更新、管理和主动作一样阻止事件冒泡，导致打开打包弹窗后又进入详情页。现统一复用卡片
动作隔离处理，一次点击只打开打包弹窗；Renderer 回归测试同时锁定打包回调执行与详情回调
不执行。该修复不改变插件权限、打包内容、市场来源、文案或 Light/Dark 样式。

2026-08-05 跨卷开发目录回归修复：`4d1e01b7f` 合并曾把旧 `packGhostDir({ outputDir })`
契约错改成“先在源码目录打包，再 `rename` 到 OS 临时目录”。Windows 源码在 `D:`、
系统临时目录在 `C:` 时因 `EXDEV` 无法登记或同步开发插件，失败还会污染源码
目录。现恢复打包器的独立输出目录能力：字节直接落入该次唯一临时目录，不依赖
跨卷搬运，不改写源码目录；原 manifest／签名检查、内容指纹确认、派生开发身份
与原子 install/update 链路均不变。定向 Forge 回归测试锁定输出位置与源码目录无污染。

2026-08-24 上游 Forge workdir 安全门接纳后，Meka 开发目录仍沿用旧的
`packGhostDir({ outputDir })` 接线，导致设置页在没有活动任务时选择任何目录都会以
`Forge pack requires an active session workdir` 失败。当前以用户显式选择并经 Main
`realpath` 校验的源码目录作为开发模式专属打包根，同时继续传入安装内容、批准状态与随包
seed 禁区；因此检查、登记、监听同步和发布打包不依赖活动任务，Agent Forge 的会话 workdir
门禁没有放宽。定向测试锁定无任务成功路径与受管根拒绝路径；仍需在真实 Meka 插件页完成
一次目录选择、权限确认、安装和热更新手测。

2026-08-05 第二轮插件/技能映射回审：Meka 插件列表补回与 Cindy 一致的更新横幅和“全部更新”
入口，并复用批量权限复核弹窗；批次启动时绑定 Meka 独立 market adapter，不混用 Cindy API 或
ledger。Meka IPC 同步透传共享安装服务已有的 `reviewedBaseline` 与
`approvedPackageSha256`；2026-08-24 补齐同一适配器对完整安装事务 options 的透传，修复批量
更新及真实包复核重试丢失 `expectedInstalledApproval` 后被 Main fail closed 的回归，同时保留
目标 manifest 和来源替换约束。因此扩权和实际包权限复核仍由用户明确确认。Meka 技能首页与市场页
已覆盖 Cindy 基础推荐、本地分组、预览、安装目标、工具栏和筛选，Meka 独立目录、发布、访问
范围、删除等管理能力继续保留。Cindy 首页“导入本地技能”仍未接入 Meka；因 Meka 独立目录
授权/安装 IPC 尚不存在，且本节已将独立 ZIP 安装、本地卸载和持久开发来源列为后续增量，
本轮不把 Cindy import IPC 误用于 Meka，待产品决定是否扩大范围。插件批量/市场定向测试与
Desktop typecheck 通过；共享详情返回 Meka 首页且不再显示 Cindy 市场动作，真实 Router 数据
和 Light/Dark 实机检查仍待开发者手测。

2026-08-24 市场账本隔离修复：Meka 服务虽然注入了 `meka-ledger.v1.json`，旧的
`PluginMarketService.ledgerForOwner()` 却在 owner 绑定时硬编码回 `ledger.v1.json`，导致
上游 Cindy 企业市场的历史默认安装被错误投影到 Meka 已安装集合。现改为使用服务实例注入的
ledger resolver，在操作开始时完成 owner-safe bind；普通 Cindy 仍使用 `ledger.v1.json`，
Meka 只使用 `meka-ledger.v1.json`，且继续关闭 Meka defaultInstall 与 legacy adoption。
两份账本交叉写入的隔离回归已加入 Desktop plugin-market service tests。该修复不迁移、不删除
已有插件目录或凭证；存量 Cindy 安装继续由原账本读取，Meka 历史误读不会被自动复制到 Meka
账本。

2026-08-05 Meka 插件来源筛选回审补齐动态 `all` 选项的四语文案；页面使用上游来源筛选并集，
Meka locale 需同步提供 `settings.ghosts.meka.origin.all`，避免把 i18n key 直接显示给用户。

2026-07-29 未提交交付审查补充：开发目录首次确认已绑定稳定内容指纹与 app session，
data owner teardown 会等待安装／同步并停止旧 watcher；派生 runtime 包移除已失效的源码
签名后按未签名开发快照重新校验。Watcher client singleton 改为无副作用静态模块，由
Desktop bootstrap 在 `before-quit` 释放。渠道归属 IPC 仅接受已安装且合法的插件 ID；
MCPRouter 默认地址和 Meka 插件下载均保持 HTTPS-only。相关定向测试、Desktop typecheck
与 `cindy-tools` build 通过；协议 submodule 无修改。

2026-07-29 MCPRouter 公开目录补充：服务端把匿名 public 与 client-key 用户目录拆为独立
API；Desktop 每次列表、详情和下载授权请求前重新读取绑定状态，已绑定走用户目录，未绑定
或断开后走匿名公开目录且不发送凭证。client key 只有在对应 Router origin 已原子持久化后
才允许使用，避免连接自定义 Router 的保存窗口把 key 误发到默认 origin。Desktop
plugin-market／Router service 共 7 个测试文件、70 个测试及 Desktop typecheck 通过；
MCPRouter registry 24 个测试、Server 72 个测试及两个 package typecheck 通过。两种状态下
真实 Router 的列表切换与安装仍待开发者手测。

2026-07-30 Meka Node 插件大包补充：Meka 独立市场在共享 manifest 校验通过后允许
`node` 插件下载最多 128 MiB，普通 Meka 插件与上游 Cindy 市场继续保持 8 MiB。下载器改为
排他创建临时文件、流式写盘并增量校验大小与 SHA-256，任何未验证结果都在失败路径清理；
不修改协议或服务端。Meka 安装与更新按钮进一步按单次 UUID 隔离展示准备、下载百分比和
安装／更新阶段，覆盖市场详情、已安装插件详情及列表更新入口；Main push 仅返回非敏感字节
状态且不进入 device-link。定向测试、i18n／glossary、变更文件 ESLint 与 Desktop typecheck
均通过；完整 plugin-market 加 shared payload validator、renderer 进度按钮共 9 个测试文件、
67 个测试通过。真实 MCPRouter 下载 Meka Docs 并完成安装仍待开发者手测。

2026-08-25 Meka P4 插件补齐 Agent 侧的 `p4_revert`、`p4_clean` 与 `p4_force_sync`，解决
正式任务只能检查状态、却在明确还原或强制恢复请求前因能力缺失而停止的问题。实现归属独立
`cindy-meka-plugins` 仓；为使 MCPRouter 市场能够分发该 manifest，本轮同步修改
`cindy-protocol` 的 `confirm` slot 白名单与 Desktop 详情响应回归，但不修改 Cindy Host
运行时或服务端。三项恢复能力与既有 `p4_submit` 都要求用户当前消息明确提出对应动作，并
逐次通过 Host `confirm` 槽；文字授权不能替代真实点击，
取消、超时、无窗口、限速或 Host 错误一律 fail closed。revert 复用既有工作区、启用子目录、
当前 P4 状态复验与审计边界；新增文件默认保留，只有用户明确要求时才永久删除。clean 和
force sync 在确认前只做无副作用预检，确认后重新预检并核对目标指纹，状态变化则拒绝执行。
submit 同样先预检，再把规范化提交信息、文件路径和当前 P4 action 写入稳定指纹；确认后只有
复验完全一致才创建临时 changelist 并提交。面板内由用户直接点击的提交入口保持原流程，
新增 Host 确认只约束 Agent 工具路径。
普通 `p4_sync` 保持非强制语义。插件版本升至 `1.0.59`，新增 `confirm` 权限会在更新确认中
如实展示；插件 id、command、安装身份、KV、设置与其它既有批准数据不迁移、不清空。
首次导入 `1.0.59` 包时发现英文 locale 顶层 `description` 为 334 字符，超过 Host 的 300
字符上限，插件在安装前被拒。英文摘要已压缩为 267 字符，并补充双语 locale 顶层
`description`／`whenToUse` 1–300、工具描述 1–1024 的自动化门禁；当前 Cindy 正式
`validateGhostManifest` 与 `validateGhostLocaleResourcesInDirectory` 已对源码目录验证通过。

#### 4.7.2 MCPRouter Meka 技能仓库

2026-07-31 起新增 Meka 技能独立分发链。Meka 技能复用 Cindy 上游 Agent Skill 的
`SKILL.md` 文件夹格式、`.agents/skills` 安装目标和 Claude Code／Codex 发现机制，但不
复用上游 SkillHub 的账号、团队、部门、资源 ID、市场 API 或发布记录。

- Meka 顶部导航目标顺序为“插件 / 技能 / 项目”；技能页直接复用 Cindy 上游技能首页的
  推荐卡、本地全局／项目分组、右侧预览侧板和全局／项目／其他目录安装选择器，禁止维护
  Meka Renderer 变体；Meka Skill Hub 复用上游市场工具栏、筛选、市场卡、预览与安装交互，
  目录、文件预览和安装调用绑定 MCPRouter 渠道。本地分组只认 Meka 安装 provenance，
  不混入 Cindy SkillHub 或用户手写技能。
- ZIP 根目录直接包含 `SKILL.md`；Meka 渠道、远端资源和 release provenance 只进入
  MCPRouter 数据库及客户端 owner-scoped registry，不写进技能内容。
- 创建、目录来源、打包、上传、私有／指定用户／公开权限、不可变 release 和下载授权
  参照 Meka 插件实现，但技能拥有独立表、API 和对象空间。
- 第一阶段不把市场技能混入 Meka 项目角色的内置技能目录。安装后的技能由 Agent 原生
  发现；将来如增加角色绑定，必须保存渠道、资源 ID 和 release／版本约束。
- 本轮不修改 maker-core system prompt，不修改 `cindy-protocol`，不增加自动安装、
  自动更新或权限撤销后的本地自动删除。

目标架构、包限制、安全要求与分阶段验收见
[`../product-rules/meka-skills.md`](../product-rules/meka-skills.md)。实现状态以该文档和
本节后续验证记录为准。

当前浏览安装切片已接通 Meka 三页签、Meka Skill Hub、MCPRouter 独立目录、Meka 渠道
本地技能、共享详情预览、全局／项目／其他目录安装和渠道 provenance。一次性目录授权、
打包以及版本／访问范围发布已通过首页“添加技能”按钮暴露；该按钮复用 Meka 插件的动作
按钮与菜单布局，提供 Cindy 创建任务和“发布”。“发布”先打开窗口，再在窗口内选择目录、
私有／指定用户／公开权限、版本与可选额外描述；首次发布建议 `1.0.0`，远端已存在时自动
建议下一 patch。标准 Cindy Skill 的源 `SKILL.md` 不要求 `version`，Main 只向上传 ZIP
注入所选版本且不改写源文件；额外描述作为 MCPRouter 版本级元数据保存。访问范围改用与
Meka 插件相同的下拉控件及指定用户输入样式，目录审查成功后可选仅自己、指定用户或公开。
自己发布的技能现已在“可获取／全部／我的发布”卡片和预览侧板提供直接“管理”动作，
本地管理弹窗可发布新版本、修改访问范围或停止远端分发。新版本继续复用既有发布窗口与
一次性目录授权，并要求所选目录解析到同一远端技能资源；同版本重试只同步权限，不覆盖
不可变 release。目录授权在打包前后校验目录哈希并持有该次 ZIP，实际上传只使用这份已
审查字节，不会重新打包已变化的目录；权限修改和停止分发在 Main 侧
重新校验 Router owner 身份及弹窗加载时的 current release ID，避免越权或覆盖并发发布。
RustFS 签名 URL 的直接 PUT 与 finalize 统一受上传超时约束，网络停滞会中止本次发布。
Meka 的目录授权、安装和预览统一执行 10 MiB 压缩、50 MiB 解压及 1000 文件上限；安装
下载授权的大小和 SHA-256 还必须与用户确认的 current release 完全一致。
停止分发只移除远端发布，不卸载或自动删除任何已安装本地副本。独立 ZIP 安装、本地卸载和
持久开发来源管理仍待后续增量。管理弹窗各操作区按钮统一右对齐；停止分发入口不额外显示
按钮上方说明，点击后才显示不可撤销确认。
首页推荐与 Skill Hub 现在共用详情侧板内的同一动作推导，不再由页面按入口或筛选传入
互斥主操作：本人发布的技能详情同时显示 Clone 与管理，其他技能只显示 Clone。新版本目录
选择、同资源校验和发布弹窗也收回同一个 Meka 管理组件，两个页面只负责打开该共享流程。
Desktop 定向
覆盖页签与搜索、目录校验、无版本标准 Skill、发布包版本注入、公开／登录目录分流、Router
管理 API、发布并发前提和安全安装回滚；
MCPRouter 定向覆盖标准包、不可变 release、共享可见性、会话／client-key／匿名边界与
下载授权，并为 `meka_skill_releases` 增加可空 `publish_description` 兼容列。2026-07-31
本轮 Desktop 4 个定向文件 40 项、MCPRouter registry 9 项与 server route 3 项测试通过，
两仓 typecheck、Desktop 变更文件 ESLint、i18n／glossary 均通过。2026-08-03 提交前第二次
根级 `pnpm test:unit` 完整通过，所有可运行 workspace 成功；其中 Desktop 1386 个测试文件
共 15903 项通过、16 项跳过。第一次全量运行仅有未改动的 `codexHttpBridge.test.ts` 因
随机分配到 Fetch 禁止端口产生 2 项 `bad port`，该文件单独复跑 17 项通过，随后第二次全量
通过。本轮最终 Desktop typecheck、变更文件 ESLint、i18n、glossary 与 `git diff --check`
均通过；仍未完成真实 Router、Light／Dark 和 Windows／macOS 双平台手测。

2026-08-03 owner 管理增量的 Desktop 定向覆盖管理信息、权限更新、owner／release 并发
防护、删除路由、管理按钮与弹窗交互；删除客户端当前按 MCPRouter
`DELETE /api/meka-skills/:id` 契约实现。本仓未修改或检查独立服务端仓，真实 Router 是否
部署该路由，以及管理弹窗的 Light／Dark、Windows／macOS 双平台实机表现仍待联调手测。

2026-07-31 修复首个真实发布包的预览回归：早期 Meka 适配只把 detail manifest 重建为
`SKILL.md` frontmatter，随后上游共享预览按设计隐藏 frontmatter，导致正文看似为空，其他
文件则始终返回空字符串。当前 Main 改为下载并校验当前不可变 release ZIP，读取真实文件，
按访问身份缓存单个 release，并对包与文件分别校验大小／SHA-256；Renderer 仍只接收最多
1 MiB 的单文件文本。Desktop typecheck、变更文件 ESLint，以及预览 adapter／共享正文处理／
Meka 首页与市场共 4 个文件 19 项定向测试通过。

客户端与服务端允许错峰上线：旧 MCPRouter 缺少 `/api/skills` 并返回 404 时，Meka 技能页
显示“服务端需要升级”，不再把该兼容状态包装成通用 IPC 加载错误；该分支不得回退或混入
上游 SkillHub。网络失败、5xx 与响应结构异常继续作为真实错误上报。

生产技能包与 Meka 插件一样使用 RustFS 预签名直传，但落在独立的
`mcp-router-skills` bucket：`staging/<owner-sha256>/<upload-id>.zip` 仅用于短期上传，
finalize 校验后提升为 `<package-sha256>.zip` 并删除 staging。Desktop 不持有 RustFS
凭证；MCPRouter session 只用于申请 grant 与 finalize，安装下载使用短期预签名 GET。

2026-10-09 起 **Pi 引擎也能跑在 MCPRouter 远端任务上**（此前是「引擎级静态拒绝」）。
MCPRouter 侧新增两条 agent-tunnel mode，客户端接缝收在
`apps/desktop/src/main/maker-host/pi-mcpr-remote.ts`：`mode=pi` 承载 pi-manager 既有 RPC
（`protocol/hello` + `pi/ensure(sessionId, cmd, env, envHash)`，与 SSH 同一启动方式）并在
ensure 响应之后把同一条连接当 pi JSONL（与 SSH 逐字节同源，所以 Pi 协议实现共用同一份）；
`mode=exec` 提供与 SSH `remoteHost.exec` 同形的实例内执行，Pi 与 Claude 的远端 file ops
原样复用 SSH 那批 bash 脚本（Claude 侧原先的 `[MCPR_FILE_OPS_UNAVAILABLE]` 缺口一并修掉）。
因此渲染层不再按位置收窄引擎面（`renderer/lib/mcprEngineSurface.ts` 与
`MCPR_AGENT_UNSUPPORTED` 文案/码一并删除）。**客户端侧已落地并通过定向门禁；端到端未验证**
——需要 MCPRouter 侧部署两种 mode 并从 CDN `pi` 段物化 pi 运行时，判据见
`docs/dev-rules/pi-harness.md`「上线门禁」的「MCPRouter 上的 Pi」。有意不投影的能力：
控制端 in-process MCP bridge（无反向转发）与 `Agent 流量走本地 Proxy` 的 tunnel 模式；
provider/凭证语义沿用 SSH，不为该位置新增任何供应商门禁。

2026-11-23 修复一处 Meka 位置回归（两个用户可见症状同源）：2026-11-02 新增的「SSH 草稿
Codex 目录」在新建任务草稿里把任意 `remoteHostId`（含 `mcpr:<instanceId>`）当成 SSH 执行主机。
① MCPRouter 远程项目一打开模型选择器就向 SSH-only 的
`maker:remote-ssh:list-codex-models` 探针发请求，主进程按 transport 分类抛
`INVALID_PARAMS`，选择器顶部因此显示「无法读取远程设备上的模型。请检查连接后重试。」
——远端请求从未发出；② `ChatInput` 给「模型面就是本机目录」的目标挂了空的 SSH Codex 目录，
`mergeSshCodexCatalog(本机目录, [])` 把本机目录里所有 codex 型号（及只有 codex 的来源）当成
「远端没有」剥掉，表现为「用 MCPR 时 Codex 相关模型一个都不显示」。修复把 transport 判据收成
渲染层唯一入口 `renderer/lib/remoteCodexModelHost.ts`（品牌类型 `SshRemoteHostId` +
探针判据 + 目录判据），钩子只接受品牌类型并在发 IPC 前复核，`ChatInput` 的两处派生也以目录
判据为门（非 SSH 目标完全不挂该目录、直接用本机目录）；错误横幅里 SSH 专属的「同步
Codex 登录」同样改用品牌 host（MCPR 会话不再把 `mcpr:` 送进 `checkCodexAuth`/`syncCodexAuth`，
保留普通 Retry）。另加 guard tier 接线契约与白名单 WL-29 作为合并验收项。MCPRouter 的模型面继续是本机 AI Gateway 目录，不改任何远端协议或
服务端行为；订阅直连与仅本机可桥接的 codex 来源在该路由上本就不可用（gateway-key only），
保持既有排除口径。**2026-11-30 更新**：「gateway-key only」只适用于订阅 / `openai-chat` 桥 /
loopback 这些远端不可表达的来源；组织 BYOK / 用户 API key 已可由 Host route materialization
下发（见 §11.46 与 [`remote-model-route.md`](../dev-rules/remote-model-route.md)）。

### 4.8 Orca Worker 微调

本模块不能只按“目标选择器”迁移。XDMaker `meka/main` 的 Meka Orca 是一条完整链路：
会话入口 → 建队 → Worker 目标选择 → Main 侧重校验 → Worker 项目/角色继承 →
本地或远程 transport → Worker/Lead 双向桥接 → UI 状态与恢复。以下清单以
`docs/meka-remote-orca-worker-phase2.md`、`docs/meka-remote-codex-worker-transport.md`、
`docs/meka/2026-07-22-project-role-defaults-and-remote-dispatch-design.md` 以及
XDMaker `meka/main` 对应实现为核对正本。

#### 4.8.1 XDMaker 功能清单与 Cindy 迁移核对

| 功能                   | XDMaker 行为                                                                                                                                            | 本轮核对时 Cindy 状态                                           | 迁移动作                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Meka 会话协同入口      | 已有 Meka Lead 会话显示协同开关                                                                                                                         | 缺失：仅允许 `workspaceKind=project`                            | 恢复 Meka 会话资格，继续排除 Worker、远程 Lead 和 device-link                  |
| Meka 草稿协同入口      | Meka 新会话草稿可直接开启协同，发送前完成 Lead/首个 Worker 建立                                                                                         | 缺失：草稿因无本地 `workingDir` 被隐藏并强制关闭                | 允许 Meka 草稿显示和启用；由 Main 为 Meka 会话分配工作区                       |
| 首个 Worker 目标       | 开启协同时可把本地目录或远程实例交给首个 Worker                                                                                                         | 部分：选择器能产出参数，但 `enableOrca` 调用链丢弃参数          | 补齐 Renderer、preload、IPC、lifecycle 全链透传                                |
| 后续 Worker 目标       | 协同侧栏新建 Worker 可选择目标                                                                                                                          | 已有 UI 和调用，但需连同 Main/运行时复核                        | 保留 Cindy 现有侧栏布局与选择器                                                |
| 本地 P4 目标           | 默认 P4 根；可选受设置管理的 SAGA2 子目录                                                                                                               | 已有 Main allowlist；当前包括 `saga2_design/json/unity/pm`      | 保留绝对路径归一化和 Main 侧精确白名单                                         |
| 远程 MCPRouter 目标    | 仅当前项目已绑定、受支持且 available 的实例可选；远端物理路径不暴露给 Agent                                                                             | Main 校验已有；MCP 工具回执缺失                                 | 保留项目绑定重校验，恢复 `remote_host_id` 和安全回执                           |
| Agent 主动建 Worker    | `create_worker` 支持 `working_dir` / `remote_host_id`                                                                                                   | 缺失：schema 和 adapter 均未暴露目标字段                        | 恢复参数并复用同一个 Main 创建服务                                             |
| 执行位置回执           | `create_worker` 返回 `execution_target`，防止远程请求静默落到本地                                                                                       | 缺失                                                            | 恢复 local/remote 结构化回执；远程不返回物理路径                               |
| Worker 项目/角色继承   | Worker 继承 Lead 的 Meka 项目、角色和冻结能力                                                                                                           | 严重缺失：Worker 只继承 cwd，未继承 `workspaceKind`、项目和角色 | 按 Cindy 已移除 snapshot 的现状，继承项目/角色绑定并重新解析同一直接运行时配置 |
| Worker 目录展示        | Meka Worker 列表显示 P4 根、子目录或远程实例标签                                                                                                        | 缺失：Worker view model 未带 cwd/remoteHostId                   | 恢复字段和标签；普通 Cindy Worker 不显示 Meka 目录标签                         |
| Worker→Lead 桥接       | 远程 Claude Worker 注入 `orca_worker_bridge`，结果可回传 Lead                                                                                           | 需复核：本地 bridge 已有，MCPRouter transport 投影需核对        | 以 XDMaker `8d2354939` 和 Cindy 当前 transport 对照                            |
| Lead→Worker 调度与队列 | `send_to_worker`、busy queue、恢复、状态广播、错误可见                                                                                                  | Cindy 上游实现已存在                                            | 不覆盖 Cindy 新实现，只做 Meka 回归                                            |
| 远程 Claude Worker     | 经 MCPRouter tunnel + cc-manager 运行                                                                                                                   | 已有 tunnel 基础，需端到端复核 bridge/runtime config            | 补定向测试，保留 Main fail-closed                                              |
| 远程 Codex Worker      | Phase 4 经 cc-manager `codex-bridge`、bundle revision、thread routing 运行                                                                              | 已恢复；使用直接运行时 Skill 构造最小冻结 bundle                | 保留 gateway-key fail-closed；不为此恢复整套 S1 snapshot                       |
| 远程操作 Skill         | 先发现项目绑定实例；没有匹配实例时走实例/模板/绑定确认链；创建远程 Worker 前再征得用户确认，随后 `start_team` 并以 `remote_host_id` 建 Worker、核对回执 | 文案已在，但底层目标参数/回执缺失                               | 底层修复后同步文案和测试                                                       |
| 重启与 idle resume     | 重建 Lead/Worker 关系；Worker resume 保留目标目录和远程宿主                                                                                             | Cindy 通用 Orca 已有，Meka 身份继承需补                         | 增加 Meka Worker 持久化/恢复定向测试                                           |

#### 4.8.2 已确认的目标边界

- Meka 会话可选择已配置 P4 根目录或已识别的
  `saga2_design` / `saga2_json` / `saga2_unity` / `saga2_pm` 子目录作为本地
  Worker 目标。
- 可选择当前项目已绑定、可用且受支持的 MCPRouter 实例作为远程目标。
- 远程 MCPRouter Claude Worker 与 Codex Worker 都必须保持完整 transport 契约；
  Codex 使用独立 `codex-appserver` 隧道和 cc-manager 控制通道。
- Worker 创建继续复用 Cindy 标准 `VendorSegmentedSwitcher`；选择 MCPRouter 远程目标
  时 Claude Code 与 Codex 均可选择，不恢复旧的手写 Agent 按钮组。
- 普通 Cindy 会话默认仍不显示 Meka 自定义目录；已登录 MCPRouter 时，新建任务项目选择器
  可选择账号可访问且可用的远程项目实例，或从可访问模板创建实例后立即使用。该入口只传
  Host 投影的远程实例身份，Main 继续做归属、状态和隧道校验；device-link 与 MCPRouter
  目标互斥，手机版不新增独立入口。详见 `docs/product-rules/mcpr-remote-project-sessions.md`。
- 不信任 renderer 提供的任意本地目录或远程实例 ID；Main 重新解析并校验。
- Worker 创建、session request 和 agent input projection 透传 Main 解析后的目标。
- Cindy 已移除 capability snapshot，因此不能照搬旧快照字段；Worker 必须继承 Lead 的
  `workspaceKind`、`mekaProjectId`、`mekaRoleId`，并从同一项目/角色配置重新生成直接运行时。
- 远程 Worker 不向模型暴露服务端物理路径，只返回经过验证的 `remote_host_id`。

关键实现：

- `apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts`
- `apps/desktop/src/main/maker-ipc/orcaWorkerCreationService.ts`
- `apps/desktop/src/main/maker-ipc/orcaLifecycleService.ts`
- `apps/desktop/src/main/maker-ipc/sessionCreateHandler.ts`
- `apps/desktop/src/main/maker-ipc/sessionRequest.ts`
- `apps/desktop/src/renderer/features/cc-agent/lib/collaborationEligibility.ts`
- `apps/desktop/src/renderer/features/cc-agent/CreateWorkerPopover.tsx`
- `apps/desktop/src/renderer/features/cc-agent/OrcaWorkerPanel.tsx`
- `apps/desktop/src/renderer/features/cc-agent/hooks/useWorkerDirectoryLabel.ts`
- `packages/lizi-mcps/src/xdt-helper/create_worker.ts`

#### 4.8.3 本轮实际落地结果（2026-07-27）

以下项目已按 XDMaker `meka/main` 的功能文档和对应提交逐项复核，不再只把 Orca
理解成一个目录选择器：

1. **协同入口恢复**
   - 已有 Meka Lead 会话重新显示 Cindy 原协同按钮。
   - Meka 新会话草稿可开启协同；草稿阶段尚未分配 `workingDir` 不再导致按钮消失。
   - Worker、device-link、普通远程会话仍按 Cindy 既有资格规则排除。
2. **首个与后续 Worker 共用同一目标链**
   - `enableOrca` 的首个 Worker 与侧栏后续 `create_worker` 都透传
     `workingDir` / `remoteHostId`。
   - Renderer 只表达选择；Main 重新解析 P4 根、四个识别子目录及当前项目绑定的
     MCPRouter 实例，拒绝任意路径和伪造实例。
3. **Agent 主动创建能力恢复**
   - `create_worker` / `create_workers` 恢复 `working_dir`、`remote_host_id`。
   - 创建结果恢复结构化 `execution_target`；远程结果只返回
     `remote_host_id`，不返回远端物理目录。
4. **项目/角色直接运行时继承**
   - Worker 继承 `workspaceKind=meka`、`mekaProjectId`、`mekaRoleId`，并在
     session 行持久化。
   - Cindy 不恢复 XDMaker 已被本次迁移明确排除的 capability snapshot；Worker
     由相同项目/角色 manifest 重新解析 prompt、规则、Skill、MCP 和项目元数据。
   - Meka Lead 缺少完整项目或角色绑定时创建失败，不静默降级为空配置。
5. **Worker 目标展示**
   - Meka Worker 的列表、tab 与提示显示 P4 根/子目录名或
     “远程：实例名”；普通 Cindy Worker 不新增目录标签。
6. **远程 Claude 协同工具隧道**
   - Cindy 的 cc-manager bundle `0.0.7` 自报最高 protocol v3：v2 保留 Claude
     query/session 与 host `toolGuards`，v3 才开放 tunneled MCP、immutable bundle 和
     Codex revision/thread routing。
   - 远端 daemon 为白名单服务建立 stdio `mcp-shim`，经 reverse request 回到
     desktop 的同一个 in-process MCP 实例。
   - 白名单与 XDMaker 最终状态一致：Worker 侧 `orca_worker_bridge`
     （`send_to_lead` / `read_lead` / `lead_status`）和远程 Lead 侧
     `lizi_orca`（建队、建 Worker、派活及诊断工具）。其他 desktop in-process
     MCP 继续被过滤。
   - 未声明服务名、非法名称、与普通 MCP 同名冲突均 fail closed。
7. **远程工作区约束**
   - Router 实例列表、创建回执和 Agent 回执不暴露远端 `workingDir`。
   - 远程 Worker prompt 明确禁止越出 cwd、探测或回传绝对路径，并要求报告使用
     相对路径；这属于 prompt 约束，不宣称为 OS 沙箱。
8. **消息、队列和失败恢复**
   - 保留 Cindy 当前 `OrcaLifecycleService`、`OrcaWorkerCreationService`、
     `OrcaTeamService` 与 dispatcher 的统一边界，不复制旧状态机。
   - Worker 回报可以越过 Lead 失败 turn 的 recovery 门派发，但不会清除用户仍需
     处理的错误横幅和 Retry 入口；普通用户消息仍遵循原 recovery 语义。
   - busy queue、accepted 后副作用、主动 `send_to_lead` 与 auto-bridge 去重、
     手动中断不 auto-bridge、idle resume 和重启关系重建继续复用 Cindy 现有实现。
9. **远程操作 Skill**
   - 先发现项目绑定实例，必要时完成实例/模板/绑定确认链；远程文件、命令或代码任务需要
     新建 Worker 时，先向用户说明目标实例并征得创建确认。确认后直接 `start_team`
     （该动作不另加确认），再以精确 `remote_host_id` 创建 Worker、核对
     `execution_target` 并派发具体任务；禁止把 MCPRouter 实例误当 SSH 主机。

#### 4.8.4 普通 Cindy 对话入口边界回审（2026-08-05）

Meka 专用的 `canShowMekaCollabToggleForDraft` 只负责 `workspaceKind=meka` 草稿在 Main 分配
工作目录前的资格。普通 Cindy 的项目/对话草稿与会话继续由共享
`resolveCollabEntryPolicy` 判定；其中无项目目录的 `dialogue` 草稿也必须在 ChatInput 的
`+` 菜单显示协同入口，并按 `skipProjectQuery` 只读取用户/全局策略。合并时若把 Meka
helper 套到普通草稿，会造成入口消失；该断链已修复并由策略测试锁定。Worker 子会话、
不满足远程边界的目标和 Main 最终授权规则不变。

远程 Codex Worker 已按完整 transport 契约恢复，而不是单独放开 UI：Desktop 使用
`mode=codex-appserver` 隧道发送 spawn header，并通过独立 cc-manager 控制通道执行
`bundle/ensure`、revision register 和 thread register/unregister。远程侧只允许
gateway-key；本地 OAuth、`auth.json` 与 loopback proxy 不跨机器分发。

本次没有因此恢复 S1 capability snapshot/activation 系统。Cindy 直接运行时已经解析出的
项目/角色 Skill 会以任务为单位冻结完整目录，revision 对排序后的路径和文件 SHA-256 做
内容寻址；本地 Claude/Codex 通过原生 Skill 接口按需加载，MCPRouter 收到同一组快照字节。
`maker-cc-manager` 现在是 MCPRouter 完整版 bundle 的源码真源，并同时携带
`codex-bridge`、daemon loopback capability MCP 与 immutable Skill bundle 缓存；这些能力
只投递 Cindy 已解析的项目/角色 Skill，不恢复 S1 的 activation 体系。MCPRouter 构建从
`CINDY_SRC` 重建并探测 `0.0.7/protocol 3`；按需下载的 runtime
manifest/cache 链路另行拒绝低于 `0.145.0` 的 Codex，并校验压缩包与裸二进制哈希。

### 4.9 Mobile 与 device-link

本次不迁移 XDMaker S3 主观改动，但需要让 Mobile 识别 Meka 会话这个既成 workspace：

- 对话/会话共享模型可识别 `workspaceKind = 'meka'`。
- 不建立 Meka 专属 device-link wire protocol。
- device-link 继续使用 `cindy://`。
- 不把 Desktop 的 `cindy-meka` OS 身份传播到移动端协议。

这属于最小兼容适配，不表示 S3 已迁移。

## 5. 数据库 migration 与旧数据兼容

### 5.1 为什么不能直接复用 XDMaker 的 migration 编号

Cindy 和 XDMaker 在共同历史之后分别继续增加 migration。XDMaker Meka 0.0.11 的
73–87 与 Cindy 当前 73–79 已经是不同文件和 hash。直接复制或重编号会产生两类风险：

- 旧 Meka DB 的 `migration_history` 与 Cindy migration 文件不匹配，启动被拒绝。
- 为了“跑起来”修改既有历史 migration，会破坏 Cindy 已发布数据库的不可变历史。

### 5.2 Meka 项目删除与历史会话引用

`sessions.meka_project_id` 记录的是历史项目身份，不是项目注册表的生命周期所有权。
项目删除后必须保留该值，侧栏才能把既有会话投影到“不可用项目”分组；因此该列不再声明
指向 `meka_projects` 的 SQLite 外键。新会话创建仍由 Main 查询项目和角色并拒绝未知绑定，
所以移除外键不会放宽新会话输入校验。

2026-08-05 追加 migration `0091_meka_project_history_reference`，通过 SQLite 表重建
移除历史外键，保留全部会话数据；删除项目时仍在同一事务中先删角色、再删项目注册行，
项目目录、`.meka/project.json`、源码和历史会话均不删除。表重建会暂时停用外键约束，
如果存量库存在旧版 `meka_roles_delete_null_session_role` trigger，则保存并恢复其原始定义；提交后执行
`foreign_key_check`，避免级联删除消息、Orca 或侧栏子表。验证覆盖带旧 trigger 和
依赖 `sessions` 的子表的 migration replay，以及历史引用保留语义。该 migration 尚未进入
canonical 发布基线，可在本分支修正；已失败的运行会由 migration 备份自动回滚后重试。

项目投影新增 `configUnavailable`：非内置项目读不到有效配置（文件缺失、不可读或非法）时为
`true`。它就是 `MEKA_PROJECT_LOAD` 抛 `NOT_FOUND` 的同一条件；显式暴露后 Renderer 才能在
列表标记状态、并在详情页给出可退出的恢复动作，而不是把陈旧的 `name` / `description`
当作已加载的项目继续展示（`toProject` 的 `file === null` 与 `fallbackForRow` 两条路径都
置位，前者对应文件缺失，后者对应读取抛错）。

`meka_projects.name` 只是“项目文件读不出来时的显示兜底”，不是项目身份，也不参与任何
匹配：项目去重按路径、角色排序按显示名。因此注册行一律写用户可见名称
（`shared/meka-projects.ts` 的 `mekaProjectRegistrationName`），创建与保存两条写入路径共用
同一函数，避免字段在保存后被改写回生成的 id。

### 5.3 当前方案

Cindy Meka 尚未正式发布，因此本次上游同步允许重排本产品线尚未发布的临时编号，以
`origin/main` 的 canonical migration 为主；本地临时开发数据可以清理，但首发版本仍须
完整支持从 XDMaker Meka 0.0.11 迁移。

- `0080_regional_money.sql` 和 `0081_preserve_gateway_currency.sql` 完整保留上游编号、
  snapshot 和 companion script。
- `0082_meka_product_schema.sql` 是 no-op SQL，由 companion script 幂等补齐 Meka
  表、字段和索引。
- `0083`–`0087` 是 Meka lineage 保留槽，不重复执行旧 XDMaker migration。
- `0088_bridge_meka_0_0_11_lineage` 只在检测到**完全匹配**的 Meka 0.0.11
  migration 历史时运行：
  1. 验证所需表和字段确实存在。
  2. 对旧库补跑上游 `0080/0081` 的区域金额字段与币种保留语义。
  3. 补齐 Cindy 当前 schema 语义。
  4. 规范 Orca Worker label 和必要索引。
  5. 将 73–87 的 migration history 精确映射到 Cindy canonical 文件/hash。
- 未知、部分匹配或被修改过的 lineage 保持原样并拒绝猜测，避免静默损坏数据。

### 5.4 启动时遇到的问题

曾出现：

```text
Shared Cindy userData cannot run migration artifacts that are not canonical on origin/main.
```

原因不是 migration SQL 失败，而是开发启动器的共享数据保护策略：未进入
`origin/main` 的 migration 不允许直接作用于共享 userData。这项保护应保留。

处理：

- Cindy Meka 已使用独立的应用身份和 `%APPDATA%\CindyMeka` userData；开发启动与
  正式安装默认共享这份产品数据，与上游 Cindy 的开发启动语义一致。
- 只有在开发未合入 migration 时才显式传入命名 sandbox；启动器保留共享数据库
  migration 安全门禁，但不再自动切换 sandbox。
- 本私有产品线以 `meka/main` 作为 migration canonical 基线；`origin/main` 继续作为
  上游 Cindy 同步分支。`db:validate` 与共享开发启动保护均优先解析该产品分支；tag 等
  detached checkout 可回退到 `origin/meka/main`。没有 Meka 产品分支的上游 checkout
  仍使用 `origin/main`，单纯 fetch 上游不会改变 Meka 的冻结基线。
- 2026-07-30 复盘：migration freeze 自 Cindy 初始开源提交起只解析 `origin/main`；
  Meka 开发启动保护在 2026-07-27 已切到 `meka/main`，release 校验器当时漏同步。此前
  本地 `origin/main` 尚未包含上游 0082/0083，问题未显现；一次不含 merge 的
  `fetch --prune` 推进远端跟踪引用后才触发误报。修复仅统一 canonical baseline 解析，
  没有恢复、删除、重编号或改写任何 migration runtime identity。

注意：

- 显式隔离 sandbox 只用于未合入 migration 等高风险开发，不等于完成旧用户数据升级验收。
- 真正验收旧数据时，应使用备份副本或签名测试包，不应取消共享数据保护。
- 0080–0088 一旦发布，不得重编号、改内容、改 hash 或删除 companion script。

关键实现：

- `apps/desktop/drizzle/0080_regional_money.sql`
- `apps/desktop/drizzle/scripts/0080_regional_money.ts`
- `apps/desktop/drizzle/0081_preserve_gateway_currency.sql`
- `apps/desktop/drizzle/scripts/0081_preserve_gateway_currency.ts`
- `apps/desktop/drizzle/0082_meka_product_schema.sql`
- `apps/desktop/drizzle/scripts/0082_meka_product_schema.ts`
- `apps/desktop/drizzle/0083_meka_lineage_slot_83.sql` … `0087_*`
- `apps/desktop/drizzle/0088_bridge_meka_0_0_11_lineage.sql`
- `apps/desktop/drizzle/scripts/0088_bridge_meka_0_0_11_lineage.ts`
- `scripts/desktop-restart-runner.mjs`
- `scripts/dev-migration-policy.mjs`

## 6. 迁移过程中遇到的问题与处理

### 6.1 两个仓库已经独立演化

问题：XDMaker 与 Cindy 拆仓、改目录、改进程边界后，文件路径相似不等于职责相同。

处理：以 Cindy 当前代码和规则为宿主，按行为重新接线，不使用整分支 merge 结果作为
最终 diff。

### 6.2 直接合并会恢复已迁出的服务器

问题：XDMaker 的旧单仓内容包含 Cindy 已移出的服务端和旧协议实现。

处理：服务端完全排除；只在 Desktop/Mobile/shared packages 内做最小客户端接线；
协议继续依赖 Cindy 当前协议边界。

### 6.3 历史提交包含大量非 Meka 改动

问题：`xdmaker/meka/main` 相对其共同基线包含大量通用功能、修复、合并提交和基础设施
变化，无法把“分支 diff”直接当成 Meka 主观修改。

处理：建立模块白名单；未在用户确认模块中的文件不因来源分支存在差异而自动迁入。

### 6.4 原 Meka 用户数据与 Cindy 身份冲突

问题：如果沿用 Cindy appId/userData，安装会和原 Cindy 冲突；如果全换新身份，又无法
认领原 Meka 数据和更新链。

处理：显示与互操作仍遵循 Cindy，OS 安装身份和 userData 认领原 Meka。

### 6.5 device-link scheme 与应用唯一化被混在一起

问题：应用安装身份独立并不要求跨端协议也分叉。

处理：拆成两组常量：Desktop identity 生成 `cindy-meka://` 并兼容
`xdmaker-meka://`，跨端 interop 固定 `cindy://`。

### 6.6 migration 编号与共享数据保护冲突

问题：旧 Meka lineage、Cindy canonical history 和开发启动保护同时存在。

处理：上游编号优先 + no-op 槽 + 精确 lineage bridge；未 canonical migration 显式使用
隔离 sandbox，不放宽共享数据保护。

### 6.7 初迁 UI 与 Cindy 当前视觉不一致

问题：项目/角色页沿用了工程设置页式布局，侧栏缺少新建入口，正式/普通分组还被
“有会话才显示”的条件隐藏。

处理：恢复旧 Meka 的产品语义，同时使用 Cindy 当前 Plugin detail 视觉骨架重写呈现。

### 6.9 管理页曾一次性暴露全部配置

问题：进入 Meka 页签即默认选中首个项目，并把项目、全部角色、远程 MCPR、项目知识和
正式流程表单全部摊开。信息层级过深，也与 Cindy 插件卡片列表、Skill 详情的渐进式浏览
方式不一致。

处理：入口改为项目卡片库；点击项目后进入详情。项目详情顶栏展示项目名称，左栏只保留
“项目信息”和角色列表，右栏按当前选择显示单一配置上下文。布局骨架直接对齐 Cindy
Plugin list 与 Skill detail，XDMaker 只提供字段和流程语义。项目库顶部不再重复显示
“Meka”标题，只保留项目列表标题和新建项目操作。

### 6.8 会话创建流程曾被误接到管理页

问题：初次接线让普通/正式会话先进入项目角色管理页，并从管理页直接创建 session，
偏离 `xdmaker/meka/main` 的真实流程，也绕开 Cindy 统一草稿页。

处理：重新逐段核对来源分支。普通会话改回统一草稿；正式流程改回“选择事项 → Main
冻结快照 → 统一草稿”；管理页移除创建旁路。右上角原项目选择器增补 Meka 项目数据源，
角色选择紧邻进入同一控件区，同时保留 Cindy 草稿页原有分支/worktree、快速开始和
底部工具栏。

### 6.10 项目/角色配置初迁曾过度简化

问题：初迁把 SAGA2 项目整体设成只读、把角色 Skill 退化为手填 ID，同时项目保存先改
数据库再写配置文件；这些都与 XDMaker 的实际配置语义不一致。GitLab Remote 读取、
Jira Key 剪贴板识别和本地 Worker 子目录选择也在简化过程中遗漏。

处理：重新以 `xdmaker/meka/main` 的项目/角色编辑器、配置边界和 Worker 选择器逐项核对。
恢复有效值/草稿/取消/完整保存机制、内置技能目录、SAGA2 项目覆盖层、Jira/Git 辅助入口
和 P4 子目录 Worker 目标。内置资源继续作为只读基线，用户改动只落在配置的 P4 项目根。

### 6.11 项目配置输入框出现“未编辑也高亮”

问题：迁入页面混用了普通输入 token、focus ring 和设置页输入 token，导致静止文本框也
看起来像选中或错误状态。

处理：项目与角色页面所有 input/textarea/select 统一到 Cindy Settings 输入 token，
移除常驻 ring，只在实际 focus 时切换边框。该约束作为后续 Meka UI 迁移规则：优先复用
Cindy 已存在布局、组件与状态样式，XDMaker 只作为产品字段和流程语义来源。

### 6.12 MCPRouter 设置曾把工具误当成客户端

问题：初迁直接逐条渲染 `/api/routes`，页面显示的是具体工具名和 endpoint；这既偏离
`xdmaker/meka/main` 的客户端级管理语义，也遗漏了原设置页的远程模板、实例与可用状态
概览。MekaDesign 断开和 MCPRouter 断开还缺少原流程的影响确认。

处理：保留 Main 侧工具列表供运行时调用和项目权限过滤，Renderer 只把静态路由按
endpoint 聚合成客户端；客户端开关一次更新其全部路由，系统内置/Worker 工具作为只读
客户端显示，不再展示具体工具名称。恢复远程模板及实例只读概览，并恢复 MCPRouter /
MekaDesign 断开确认、连接状态、账号和刷新交互。实例创建、绑定仍只在项目详情中操作，
避免全局设置改变项目配置。

追加发现：原 XDMaker 和 MCPRouter 的 `/api/routes/discover` 都只传/收
`endpoint + protocol`，静态路由模型没有客户端名称、描述字段；设置页即使按 endpoint
正确聚合，也只能本地猜测显示名，Router 管理端看到的元数据仍为空。现已同步修改外部
MCPRouter：新增向后兼容的 `client_name/client_description` 可空列，discover 和普通
route API 支持 `clientName/clientDescription`，已有 endpoint 重复 discover 时也更新
旧路由。旧版 Cindy 配置 MekaDesign 时曾固定注册名称 `MekaDesign` 和描述
`MekaDesign 设计平台 MCP 工具`。元数据同时贯穿静态路由启动加载、运行时 RoutingTable、
`/api/workers` 客户端列表和 Router Web 管理页；名称只用于展示，不替换 endpoint 分组键，
避免改变批量暂停、重试和删除语义。当前 Cindy 不再主动 discover MekaDesign，但设置页
仍优先使用 Router 返回的真实元数据识别历史路由并提供地址同步候选。

### 6.13 MekaDesign discover 曾误删 endpoint 授权参数

问题：Cindy 初迁把 MCPRouter 基地址和 MekaDesign MCP endpoint 共用同一个 URL
归一化函数。Router 基地址需要删除 query，但 MekaDesign 链接通常把访问凭证放在
`?key=mcp_XXX`；归一化后 Router 收到的是无 key endpoint，MCP `initialize` 因此返回
HTTP 401，并由 discover 包装为 502。

处理：拆分两套 URL 规则。MCPRouter 基地址继续移除 query/hash；MCP endpoint 只允许
无 URL 用户名/密码的 HTTP(S)，保留完整 pathname 和 query，仅删除不会发送到服务端的
fragment。当前 MekaDesign endpoint 用于独立保存和直接运行时连接；Router 历史路由同步
也按完整 endpoint 比较，不能因丢失 query 而误判成另一地址。

### 6.14 内置 Meka 资源分散导致安装包漏带 Skill

问题：内置项目、角色和 Skill 曾分别位于 `resources/meka-projects`、
`resources/meka-roles`、`resources/meka-skills`。运行时代码和 Forge 打包清单各自拼接
这些目录；项目与角色进入安装包后，新增 Skill 目录没有同步加入 `extraResource`，导致
安装版能读到 SAGA2 默认 Skill ID，却在首次创建会话时报告
`unknown bundled Meka skill`。

处理：所有只读内置内容统一到 `resources/meka/`，下分 `projects/`、`roles/`、
`skills/`；正式包固定读取 `process.resourcesPath/meka`，开发态读取
`<appPath>/resources/meka`，两者由唯一的 Main 路径模块解析。Forge 只复制整个
`resources/meka` 根；打包前只确认源码资源树可读且非空，打包后递归比较源码树与包内树
的相对文件清单和 SHA-256，避免遗漏、夹带或内容不一致。项目、角色与 Skill 的产品语义
继续由运行时及其集成测试验证，不在 Forge 中重复定义。用户自定义角色继续保存在
userData 的 `meka-roles/`，不迁移、不改写。现有热更新 ZIP 包含完整 packaged 目录，
更新器也会递归覆盖全部新文件，因此
`resources/meka` 会随热更新落地；旧版三个分散目录可能作为未删除的孤儿保留，但新运行时
不再读取它们。本轮不修改更新器或更新服务。

### 6.15 2026-07-27 本地同步 `origin/main`

本地从 `meka/main@33348870c` 合并 `origin/main@24604ae4b`。本节记录冲突裁决的事实，
并随本次本地 merge commit 一并提交；当前结果未推送。

1. **migration 与首发兼容**
   - Cindy Meka 尚未正式发布，本地临时数据库不作为编号冻结依据；上游
     `0080_regional_money`、`0081_preserve_gateway_currency` 保持原编号。
   - Meka schema 顺延到 `0082`，`0083`–`0087` 作为 lineage 槽，
     `0088_bridge_meka_0_0_11_lineage` 负责 XDMaker Meka 0.0.11 精确桥接。
   - bridge 会先补齐上游区域金额语义，再补当前 schema 并 canonicalize 历史；未知或
     部分匹配 lineage 不做猜测。
2. **上游默认值**
   - Desktop 默认区域跟随上游为 `global`。
   - `apps/desktop/package.json` 版本跟随上游占位值 `0.0.0`；Meka 的独立
     productName、appId、userData、更新渠道和旧数据迁移锚保持不变。
3. **协同策略**
   - 普通 Cindy 项目继续受上游“项目协同策略”开关控制。
   - `workspaceKind=meka` 保持既有协同入口与 Main 侧创建能力，不经过该开关。
4. **Worker Agent 选择**
   - UI 同步上游标准 Agent/模型选择组件和 provider/effort/Fast 行为。
   - MCPRouter 目标允许选择 Codex；Main 强制 AI Gateway key 与 `xd` gateway
     provider 路由，其他 provider/OAuth 路由 fail closed。
   - transport 包含 `codex-bridge` spawn header、capability bundle/revision、
     thread routing 和 MCPRouter app-server 字节隧道全链。
5. **深链协议**
   - 本机 Desktop 对话链接使用 `cindy-meka://`。
   - 带 `deviceId` 的跨设备链接使用 `cindy://`；Meka 只解析该互操作 scheme，不向
     OS 注册并抢占普通 Cindy 的协议所有权。
6. **机械合并**
   - 侧栏保留 Meka 独立分组，同时接入上游项目置顶、加载态和键盘操作。
   - 数据映射、preload/IPC 类型、Orca 生命周期、移动端引用测试及四语言新增键均取
     两侧并集；Meka 中文 UI 文案同步上游术语表，将产品 Session 统一为“对话”。

本轮验证结果：migration 结构校验与完整 replay 通过；完整 `pnpm test:unit` 通过；
受影响且提供 `typecheck` script 的 package（Desktop、Mobile 及三个 bridge package）
typecheck 通过；旧 Meka lineage、区域身份、深链、协同策略、Orca Worker
创建/生命周期和 Worker 选择器相关测试通过；术语门禁通过。打包 smoke 与真实环境验收
尚未执行。

### 6.16 MekaDesign 与 MCPRouter 曾形成两个运行时入口

问题：MekaDesign 独立配置后，启用了项目默认 `mcp-router` 的角色会同时得到
`meka_design` 直连工具和 Router 中聚合的 MekaDesign 工具。地址不一致时，即使设置页
选择“保留当前地址”，模型仍可能经 Router 调用另一个地址，实际入口不确定。

处理：把 OS 加密存储中的 MekaDesign endpoint 定义为代理会话唯一入口。设置页的冲突
确认只决定是否用 Router 候选替换该 endpoint；`mcp_router` 的项目工具列表过滤所有已识别
MekaDesign 路由，`call_tool` 也在 Main 边界拒绝同名旁路调用。内置
`meka-design-handbook` 同步要求只使用 Host 提供的 `meka_design` 工具。Codex 通过
thread-context gated 的本地动态代理投影这条唯一入口，Claude 继续直连 HTTP endpoint。
冲突确认只携带不可逆 ID，确认替换由 Main 重新读取候选，避免为本功能新增 Router
候选 endpoint 下放。

### 6.17 2026-07-30 本地同步 `origin/main`

本地从 `meka/main@9ddf4d662` 合并 `origin/main@e4b464a2e`。本节记录本轮冲突处理后的
有效行为；冲突解析与提交前门禁已经完成，本轮只创建本地 merge commit，不推送。

1. **产品身份与能力边界**
   - Desktop 继续从 `BRAND_IDENTITY` 读取 Cindy Meka 的 productName、描述与安装身份，
     不接受上游普通 Cindy 的字面量覆盖。
   - 上游新增的微信 IM、provider 刷新、设备项目选择和插件市场恢复能力按当前架构合入；
     Meka 市场 surface、开发插件面板、项目/角色绑定和正式流程保持独立语义。
2. **migration 编号碰撞**
   - `meka/main` 已发布并冻结的 `0082`–`0088` 历史不改写；上游同号的微信与群消息表
     migration 不直接进入 Meka lineage。
   - 使用 Drizzle custom migration 从最新 Meka snapshot 生成
     `0089_upstream_wechat_and_group_messages`；生成器负责 snapshot 与 journal，SQL 只承载
     上游两条 migration 的等价 DDL，避免重复执行既有 Meka schema。
3. **新建草稿与协同**
   - 普通 Cindy 草稿接入上游 device scope、远程项目浏览、发送中互斥和协同策略刷新；
     `workspaceKind=meka` 继续要求项目与角色，保留正式目标创建，不展示普通 Cindy 的
     DeviceSwitcher。
   - 上游统一的目标解析器成为工作目录与 `remoteHostId` 的事实来源；普通远程 Lead 的
     Worker 继承 SSH host，Meka Worker 继续使用显式 P4/MCPRouter 目标。
4. **插件与远程运行时**
   - 插件页保留 Meka surface、开发态安装和打开面板动作，同时接入上游 locale、
     foreground refresh、同版本更新识别与图标失效恢复。
   - Claude/Codex 远程查询同时保留 Meka 的进程内 MCP/MCPRouter 投影，并接入上游
     provider options、Maker Memory、fresh query 与远程 host 生命周期。
5. **协议子模块**
   - 父仓指针前进到 `cindy-protocol@2520a40`；该提交是 `8303c39` 的后代。
   - 上游父仓提交 `c098d544f` 已记录配套 server 同步到同一指针；最新一步只补
     `turn.reopen` 契约文档，不改变 wire shape 或导出 API，因此不存在单端协议漂移。
6. **冷启动 owner boundary**
   - 合并后的首次 CN remote 启动暴露出 device-link busy timer 仍直接读取动态 Maker
     facade；冷启动 refresh 更换 data owner 时，facade 按新隔离契约抛出的
     `PRECONDITION_FAILED` 逃逸为 `uncaughtException`，导致主进程在窗口 ready 前退出。
   - 对照 merge 两边父提交确认：上述 busy probe 与动态 facade 的组合在合并前的 Meka
     与上游父提交都已存在，owner-boundary fail-closed facade 也已同时存在；因此这是
     原有竞态在合并后首次冷启动时被时序触发，不是冲突解析时误选一侧。
   - busy probe 现以 `null` 表达 owner boundary 期间暂不可读：轮询跳过本拍且不改
     dedupe 基线，握手沿用最后稳定值；Renderer IPC 仍继续收到可重试的
     `PRECONDITION_FAILED`，没有放宽 owner 隔离。
7. **0089 与已发布 0.0.4 的共享数据库边界**
   - 合并后开发版在共享 Cindy Meka userData 执行新增
     `0089_upstream_wechat_and_group_messages` 后，0.0.4 内置 runtime 只到 0088；
     旧版再次启动会因 sidecar 已冻结的 seq 89 在自身 runtime 中不存在而报
     `MIGRATE_FAILED`。这是防止旧二进制读取新 schema 的预期 fail-closed 行为，不是
     0089 执行失败，也不能通过改写、删除或降级数据库规避。
   - 在包含未发布 migration 的开发版与旧发布版之间切换时，开发启动使用
     `--isolated[=<名字>]`；已经升级的共享库只能由包含相同 migration runtime identity
     的后续版本继续使用。恢复页四语品牌文案改用 `{{appName}}`，由
     `BRAND_NAME` 注入为 `Cindy Meka`，不再显示上游硬编码 `Cindy`。

本轮自动化验证结果：

- `pnpm test:unit` 通过，包括根级 runner、Desktop、Mobile、maker-core 及其余 unit
  workspace；Windows `%TEMP%` 位于用户目录所导致的 subagent fixture 污染，以及超大
  64-bit inode 使测试中的 `ino + 1` 失去差异，均仅在测试隔离/断言层修正，未改变生产
  扫描和 netlog 校验语义。
- `pnpm -r --if-present run typecheck` 通过。
- `pnpm --filter desktop db:validate` 与
  `pnpm --filter desktop test:migration-replay` 通过，确认冻结的 `0082`–`0088` 未被
  改写，`0089` 可从当前 Meka lineage 顺序回放。
- `pnpm test:runner` 通过；协议子模块指针祖先关系与最终无 wire/API 漂移已人工核对。
- owner-boundary 回归修复补跑
  `pnpm --filter desktop exec vitest run src/main/__tests__/busyReporter.test.ts --pool=threads --maxWorkers=1`
  （7/7）与 Desktop typecheck；随后以
  `pnpm restart:desktop:remote --region=cn` 重现相同 CN remote 冷启动路径，主进程完成
  owner 切换、`0089` migration、主窗口 ready 与 device-link 上线，未再出现
  `uncaughtException` / `DEV_PROCESS_EXITED`。

真实账号、MCPRouter、远程设备和双主题 UI 仍需后续手测。

## 7. 当前未解决问题与风险

### 7.1 功能未迁移

- S1 通用能力包仍未迁移；这不影响项目/角色配置的 prompt、规则、Skill、项目元数据和
  MCP 直接生效。未迁移的是独立 capability pack 的注册、激活、恢复、快照、检查器及
  插件化 UI。
- 如果未来某个 Meka 角色依赖项目/角色配置之外的 capability pack hook/tool，必须按
  具体需求逐个迁移，不能把整个 S1 目录无审查复制进来。
- 远程 Codex Worker 已恢复，但当前只支持 MCPRouter + AI Gateway key；OAuth、
  provider OAuth、自定义 provider 与 SSH Codex 不在本次扩展范围。能力交付只冻结
  Cindy 直接项目/角色运行时的 Skill，不等同于恢复 S1 通用 capability snapshot。
  **2026-11-30 更新**：P1 起普通任务支持 route materialization——组织 BYOK / 用户 API key
  可用于 `psb:` / `mcpr:` Codex；订阅 / OAuth / `openai-chat` 桥 / loopback 仍排除，
  Orca 远端 Worker 在 P1 仍 gateway-only。P2 待办：服务端 scoped credential、渲染层矩阵、
  route refresh。详见 §11.46。
- 内联 MCP 中带 `{{secret:name}}` 的环境变量目前会因没有对应的 Meka secret 解析器而
  阻断会话启动，避免把占位符或明文当凭证下发。内置角色使用 Host provider 引用；
  `mcp-router` 读取 Router 加密凭证，`meka-design` 读取独立加密 endpoint，均不经过
  内联环境变量。自定义内联 MCP 的凭证配置仍需后续补齐正式密钥入口。

### 7.2 尚未真实环境验收

- 旧 Meka 安装包热更升级。
- 原 Windows 签名服务。
- 原 macOS 证书私钥、自签名和钥匙串行为。
- 真实 MCPRouter、Jira、GitLab、P4 网络和权限环境。
- Remote Orca Worker 的完整运行。
- MCPRouter 服务端需要以本仓 cc-manager protocol v2 / bundle `0.0.5` 重新构建并部署
  托管 bundle 后，才能真实验收远程 `orca_worker_bridge` / `lizi_orca` 隧道；本轮没有
  发布服务端。
- MCPRouter 客户端名称/描述需要部署
  `C:\Workspace\ttdbl3\agentic-os\mcp-router` 本轮 schema/API/Web 变更后才会持久化；
  服务启动时会给旧数据库自动增加两个可空列。当前 Cindy 不再向 Router discover
  MekaDesign；已有命名路由可直接作为地址候选，旧版无名称路由只在唯一 endpoint
  符合历史 `?key=mcp_...` 形状时兼容识别。
- 正式流程选择器当前复用 Cindy Main 侧内置 Ghost 的 Jira/GitLab 授权；未连接时会提示
  先完成对应 Ghost 配置再重试。XDMaker 原选择器内嵌连接入口没有迁入，是否需要补回
  应由真实账号手测后决定。

### 7.3 UI 待手测

- 普通 Meka 新建是否直接进入统一草稿，且预选项目正确。
- 右上角原项目选择器是否能统一切换普通对话、Cindy 项目和 Meka 项目普通会话，且不
  暴露正式流程；角色是否位于项目左侧，搜索框、列表滚动、选中态和空结果是否与
  Cindy 模型选择弹层一致。
- Cindy 原有顶部模式/分支/worktree、快速开始、底部工具栏是否保持原布局和行为。
- 正式流程事项选择、首条消息预填、项目锁定、角色切换和退出正式流程是否正确。
- 正式流程/普通会话分组是否覆盖用户现有会话。
- 会话顶部角色名是否正确，点击后是否直接打开该项目下的对应角色配置。
- 空项目、删除项目、旧版无绑定会话的侧栏表现。
- 配置不可用的项目（目录或 `.meka/project.json` 已不可读）在列表里的「配置不可用」标识、
  详情页的说明文案与「移除项目注册」入口，含 Light/Dark 两种模式与移除后的侧栏表现
  （WL-11.9，见 §6.48）。
- 项目/角色详情页的 Light/Dark、窄窗口和大量项目/角色场景。
- 左侧 Meka 入口是否默认打开“插件”，顶部是否只显示“插件 / 技能 / 项目”；切到“技能”
  后是否使用与 Cindy 上游技能一致的推荐卡、本地分组、右侧预览和安装目标选择，仅目录、
  预览和安装数据来自 MCPRouter；Skill Hub 入口是否进入 Meka 自有市场，本地分组是否只
  显示 Meka Skill Hub 安装项；切到“项目”后
  是否只显示项目卡片。进入项目、返回项目库以及项目信息/角色切换时，是否没有旧表单
  闪现或状态串位。
- 左侧上游“插件”入口顶部是否只保留“插件 / 技能”，不再混入 Meka 插件目录。
- 2026-08-03 已修复项目/角色创建流程退化：Cindy `meka/main` 原有行为是点击“新建”后
  直接进入完整配置页的内存草稿，项目或角色只在点击“保存”后创建，取消或返回不落库；
  当前实现恢复该语义，并保留项目正式流程、职能/领域及角色 prompt、规则、Skill、项目
  元数据、MCP 等完整配置。项目保存后再显示依赖真实项目 ID 的角色、元数据发现和 Router
  绑定。退化代码改用了 Electron 不支持的同步 `window.prompt()`，本次已全部替换为上述
  应用内创建流程。
- Router 实例创建恢复为应用内模板选择、实例名称输入和 2–64 位格式校验；Renderer 与 Main
  共用 shared 名称规则，创建成功后自动绑定当前项目。该 Dialog 只用于 Router 实例的局部
  操作，不替代项目/角色的完整配置页创建流程。
- Renderer 同步禁止浏览器 `prompt()` 的直接、对象属性与计算属性调用；ESLint 在开发期
  报错，TypeScript AST 单测扫描产品 Renderer 源码，第三方 `vendor/` 明确排除。
- SAGA2 的完整项目快照写在已配置 P4 根目录的 `.meka/project.json`；首次保存、角色编辑
  和元数据重新发现都会更新该文件。手测前应确认 P4 根目录正确；删除该文件后重启或
  重新加载项目，应回退到包内配置和内置角色基线。
- 2026-08-07 已使用修复后的发现链刷新生产 SAGA2 项目文件：连续扫描稳定得到 52 条项目
  自有元数据，全部补齐名称、展示名、描述、职能、领域并启用；4 个已删除的 Unity 旧 Skill
  路径迁移到新的细分路径。通用开发角色显式选择全部 52 条元数据，并启用全部项目默认
  Skill/MCP 与角色自有的 Meka Design 能力。刷新前文件以同目录 `.bak` 保留，便于生产
  配置人工回退。

### 7.4 当前工作树状态

- 本次迁移尚未提交，工作树包含大量已确认迁移文件和 migration 文件。
- 在进入最终提交前，不应把 `git status` 中所有差异机械视为同一模块。
- 应按本文模块分批 review，特别警惕来源分支带入的通用能力包、服务端和 S3 改动。

### 7.5 存量风险台账：Meka 插件分发版本语义审计（2026-09-24 只读审计）

本节登记一轮围绕「Meka 插件分发版本语义」的多路只读审计确认的**存量**问题。严重度沿用
`docs/dev-rules/development-workflow.md` §3 的 P0／P1／P2 口径；状态取「待裁决／本轮已修／
部分缓解」三值。**本表只登记事实与影响，不构成动手授权**：按 `AGENTS.md`「审查与问题范围」，
存量问题未获维护者确认前一律保持现状。

| # | 摘要 | 触发条件 | 用户可见后果 | 严重度 | 状态 | 锚点 |
| --- | --- | --- | --- | --- | --- | --- |
| 已修1 | Meka 独立插件渠道恒发 `x-cindy-version: 0.0.0`（协议判 versionless ⇒ 无条件放行），该渠道版本兼容门整体失效 | Meka 渠道的目录／详情／下载请求 | 不兼容插件对该渠道照装 | — | 本轮已修 → §6.62 | `apps/desktop/src/main/plugin-market/registerIpc.ts:56`、`packages/plugin-protocol/src/manifest.ts:1087,1131` |
| 已修2 | 无资产／版本无关包的手动「检查更新」曾答「已经是最新版本了」 | 清单版本更新但无匹配资产，或版本无关包 | 用户被误导为无须更新 | — | 本轮已修 → §6.61 | `apps/desktop/src/main/updateService.ts`（结论码）、`renderer/lib/checkForUpdateWithToast.ts` |
| R1 | dev 与发布版上报的客户端版本语义相反：dev 报 `0.0.0` 命中 protocol 的 versionless 无条件放行（拿最宽投影），发布版报 `0.0.x` 被上游下限挡住 | 本地 dev 运行 vs 发布版校验 `minCindyVersion` | 版本门类缺陷在本地无法复现，只在发布后暴露 | P1 | 待裁决 | `apps/desktop/package.json:4`、`apps/desktop/logs/main-2026-09-24.log:2`、`apps/desktop/src/main/plugin-market/service.ts:646`、`packages/plugin-protocol/src/manifest.ts:1087,1125-1131` |
| R2 | `minCindyVersion` 双向错配：它是全仓唯一的客户端版本下限，而 Forge 生成插件脚手架时默认写入当前 App 版本 | Meka 侧写 `0.0.x`（对上游客户端恒满足）；上游侧写 `0.1.x`（对 Meka 恒不满足） | 两侧插件互相「永远兼容／永远不兼容」，下限被低估 | P1 | 待裁决 | `apps/desktop/src/main/mcp-integrations/ghost.ts:2439-2480`、`apps/desktop/src/main/mcp-integrations/mcp-providers.ts:106` |
| R3 | 客户端对「更高 release 被服务端扣下」零可见：wire 只下发单个 `currentRelease`，无候选列表 | 服务端因客户端版本不兼容而回退历史 release | 用户无法知道为何停在旧版，也无自救入口 | P2 | 部分缓解（插件详情已展示 `minCindyVersion`，根治依赖服务端） | `packages/plugin-protocol/src/delivery.ts:125-127` |
| R4 | 市场响应 `schemaVersion` 严格相等，失配即静默降级为「只剩自定义源」 | 客户端与市场 schemaVersion 不同步 | 官方目录整片消失，只看到通用「市场不可用」横幅 | P1 | 待裁决 | `packages/plugin-protocol/src/delivery.ts:448-449,469-470`、`apps/desktop/src/main/plugin-market/service.ts:800-811`、`apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx:2341-2348` |
| R5 | 无兼容 release 时插件直接消失（无错误、无提示），且客户端**有意**不做二次筛选 | 服务端投影不出兼容版本 | 插件在市场里无声消失 | P2 | 待裁决（明文不变量，仅登记） | `docs/dev-rules/plugin-security-and-authoring.md:155-157`、`packages/plugin-protocol/src/delivery.ts:125-127` |
| R6 | `config/endpoint*.json` 的 `review`（送审版本号）与移动端二进制版本同值；Meka 不发移动端、完全复用上游移动端，故该字段当前是**惰性残留** | 一旦 Meka 自建移动端并沿用同值 | 同版本 iOS 非 TestFlight 装机恒进审核模式，静默关闭全部更新检查与强更 | P2 | 待裁决（**不加门禁**：为不存在的产品面加校验属投机复杂度，仅登记触发条件） | `config/endpoint.json:21`、`config/endpoint.global.json:21`、`apps/mobile/app.json:6`、`packages/maker-shared/src/clientEndpoints.ts:165,229-230`、`apps/mobile/src/config/env.ts:305-346` |
| R7 | 构建期 endpoint 自举基址守门只覆盖 cn | versioned **global** 包未显式设置 cn 口径的 `XDT_CDN_BASE_URL` | 会把**上游 Cindy** 的 endpoint 与应用更新 manifest 烘焙进一个 Meka 发布版 | P1 | 待裁决 | `apps/desktop/scripts/package-desktop.mjs:387-395`、`apps/desktop/scripts/release-regions.json.example:23-27`（`release-regions.json` 真文件被 gitignore，不入仓） |
| R8 | 老数据库血缘桥只认一个精确上游派生点：`0088` 桥接仅在恰好命中 XDMaker Meka 0.0.11 的精确文件/hash 集合时生效，`0074` 同形 | 老数据来源版本不受限，但未精确命中该集合（含 hash 变体）时静默 no-op | 可能留下混合 history、金额／币种语义缺失 | P1 | 待裁决 | `apps/desktop/drizzle/scripts/0088_bridge_meka_0_0_11_lineage.ts:168-194,400-401`、`apps/desktop/drizzle/scripts/0074_bridge_legacy_migration_lineage.ts:68,157` |
| R9 | 本地 DB 迁移链多处静默点，且 `schema_version` 无条件前进 | 冻结守卫整条跳过 SQL 本体；`migration_history` 写失败（`no such table` 时连回调都不调） | 迁移实际未生效但版本照进，后续无法重放 | P1 | 待裁决 | `apps/desktop/src/main/localDb/migrationRunner.ts:440-482,565-571,573-591` |
| R10 | agent runtime 双 pin 落差：单文件 codex 与目录分发 codexPackage 相差多个 minor，且无一致性门禁 | 远程 Worker 用单文件 runtime、本地会话用目录分发 | 同一用户远程与本地跑不同 Codex | P1 | 待裁决 | `tools/codex/latest.json:2`（0.145.0）对 `tools/codex-package/latest.json:2`（0.153.4）、`apps/desktop/scripts/ci/runtime-release.mjs:61-85` |
| R11 | runtime pin 由发布侧无条件覆盖 | 任一 Meka 发布重写 manifest 的 runtime 段 | 不发 App 更新也能换掉全体已装客户端的 agent runtime | P1 | 待裁决 | `apps/desktop/scripts/ci/release-lib.mjs:192-221` |
| R12 | agent runtime 静默陈旧窗口：启动二进制检查标记按 app 版本一次性 | 标记已消费后上游又发布新 runtime | 新 pin 不与 manifest 比对、被静默忽略，直到下次 App 升级 | P1 | 待裁决 | `apps/desktop/src/main/agent-binaries/index.ts:55-59`、`.../startup-update.ts:33-39`、`.../factory.ts:346-354` |
| R13 | 「漏传默认值」模式：微信 iLink 传输未传 `clientVersion`（落成 `unknown`／0）；移动端 device-link 回退到 OTA 可变版本 | 构造 iLink 传输时不传 `clientVersion`；device-link hello／openLink 用 `expoConfig.version` | 上游看到错误的客户端版本，与同仓「用原生二进制版本」的约定冲突 | P2 | 待裁决 | `packages/wechat-ilink/src/apiClient.ts:192,203-204`、`apps/desktop/src/main/im/host.ts:274-283`、`apps/mobile/src/device-link/DeviceLinkContext.tsx:818,1724`（同文件 `:858-859` 已用 `nativeAppVersion`） |
| R14 | 移动端整包更新对「带后缀版本」静默失效 | `/latest` 的 `minVersion` 格式非法 | 整条记录被丢弃，连普通 OTA 提示与强更门槛一起消失 | P1 | 待裁决 | `apps/mobile/src/update/bundleUpdate.ts:73,90-93,119` |
| R15 | 更新说明历史静默退化 | 按 app 版本取 CDN notice／索引缺失或非 200 | 更新说明显示为空历史，无任何提示 | P2 | 待裁决 | `apps/desktop/src/main/releaseNotesService.ts:179-191,226-230`、`apps/desktop/src/renderer/hooks/useUpdateNotice.ts` |
| R16 | 成组的静默 no-op 点 | 市场 `not-configured` 在后台对账路径被判成功；DB 未就绪时自定义 MCP 全消失；包内 Meka Skill 目录读不到；角色 manifest 展开失败降级为「什么都没配」 | 角色编辑器选择器整片消失、自定义 MCP 全无，均无错误提示 | P2 | 待裁决 | `.../plugin-market/registerIpc.ts:118-135`、`.../mcp-integrations/custom-mcp-registry.ts:93-98`（+ `.../maker-host/custom-mcp-store.ts:179-186`）、`.../meka-projects/skillCatalog.ts:24-28`、`.../localDb/ipc/mekaRoles.ts:348-355` |
| R17 | 文档 pin／计数漂移（已复发过） | 维护者按文档值判断现状 | 判断依据与实际不符 | P2 | 待裁决 | 见下方「R17 本轮实读值」 |
| R18 | 命名歧义：`0088_bridge_meka_0_0_11_lineage` 指的是 **XDMaker Meka 0.0.11**，而 Cindy Meka 自身版本线也经过 0.0.11 | 后续维护者按文件名推断桥接对象 | 误读谱系、误判影响面 | P2 | 待裁决 | `apps/desktop/drizzle/scripts/0088_bridge_meka_0_0_11_lineage.ts:1-6`、`docs/dev-rules/database-and-migrations.md:45` |
| R19 | `PI_MANAGER_BUNDLE_VERSION` 仍写在上游 0.1.x 线（同仓 cc-manager 已迁到 0.0.x） | bump 漏掉 pi manager bundle | 存量远端静默跳过新 bundle | P1 | 待裁决 | `packages/maker-pi-manager/src/protocol.ts:44`（`0.1.5`）对 `packages/maker-cc-manager/src/protocol.ts:51`（`0.0.10`） |
| R20 | 测试／证据脚本把机器状态当不变量 | `meka-ui-smoke.mjs` 把「站点」写进侧栏序列断言集合 | 已装插件版本不同即假失败或假通过；两份 migration 文档把该位次记为不变量 | P2 | 待裁决 | `scripts/meka-ui-smoke.mjs:200-203,243-251`、`docs/migrations/2026-09-origin-main-to-meka-main.md:787`、`docs/migrations/2026-09-18-origin-main-to-meka-main.md:773` |

**R17 本轮实读值（2026-09-24，静态读码核对，未跑任何门禁）**：

- `docs/dev-rules/agent-runtime-release.md:19-20` 写 cc-manager 为 `0.0.9/protocol 4`；代码实为
  `packages/maker-cc-manager/src/protocol.ts:42,51` 的 `PROTOCOL_VERSION = 5` 与
  `CC_MGR_BUNDLE_VERSION = '0.0.10'`——**bundle 与 protocol 各落后一版**。
- `docs/dev-rules/database-and-migrations.md:53-54` 写「上游 schema 追加为 `0096`–`0107`」与
  「canonical 基线 108 条 SQL + 43 条脚本」；HEAD 实读 `apps/desktop/drizzle` 为最新
  `0112_deep_wolfpack.sql`、**113 条 SQL + 44 条脚本**（同段「固定基线 `0000`–`0079`：
  80 条 SQL + 23 条脚本」一栏与 `drizzle/migration-baseline.json` 一致，仍准确）。step 6 的
  精确真值需跑 `db:validate`，本轮**未跑**。
- `docs/product-rules/local-model-selection.md:62` 写客户端请求 `registrySchemaVersion=4`；
  代码实为 `packages/model-providers/src/source.ts:26,128` 的 `5`。
- `docs/dev-rules/meka-whitelist-verification.md` 行号锚点抽样 10 处、**4 处已漂移**：
  `localDb/ipc/sessions.ts:1385-1386`（现为 formal workflow 报错行，当前正确锚点为 `:1419`
  的 Meka workingDir 分支）、`localDb/mapper.ts:447`（现为注释，当前正确锚点为 `:452` 的
  `source: body?.source ?? 'desktop'`）、`hook-control/ipc.ts:596`、`hook-control/manager.ts:2445`；
  其余 6 处（`im/shared/controlProjects.ts:26,186,229`、`im/shared/slashCommands.ts:480`、
  `hook-control/recentSessions.ts:37`、`legacyUserDataMigration.ts:955`）抽样仍成立。

## 8. 手测建议

本轮完整代码门禁已经执行；以下真实环境与 UI 手测仍待开发者完成。

### 8.1 启动和数据

1. 使用默认隔离 sandbox 启动开发版。
2. 确认 userData 与原 Cindy 独立。
3. 不要用未 canonical 的 migration 直接写共享生产 userData。
4. 准备旧数据验收时，先完整备份原 Meka userData。

### 8.2 Meka 设置

1. 配置 P4 根目录，确认四类 SAGA2 子目录发现正确；对已经保存过的根目录，确认
   无需重新选择即可补充出现 `saga2_pm`。
2. 重启后确认配置保留。
3. 打开 MCPRouter 登录窗口，确认默认地址已预填；登录/断开后确认凭证不显示在
   renderer 日志。
4. 未连接 MCPRouter 时，用包含 `?key=...` 的 MekaDesign 链接独立配置；确认完整 query
   被保留，新建启用 `meka-design` 的代理会话后只出现 `meka_design` 设计工具。
5. 登录包含 MekaDesign 历史路由的 MCPRouter：本地未配置时确认自动同步 endpoint；
   本地地址不同时确认弹出“替换/保留”，选择保留不改本地地址，选择替换后唯一入口改为
   Router 候选地址。
6. 连接后确认“客户端”列表按 endpoint 每个客户端只显示一行，不出现具体工具名称；
   MekaDesign 显示真实名称和描述；切换一个客户端时，其下全部静态路由同步启停，
   系统内置/Worker 客户端不可切换。
7. 确认远程模板按模板分组显示实例数量、实例 ID 和可用状态；未关联模板的实例进入
   独立分组，设置页不提供创建或绑定操作。
8. 同时配置 MekaDesign 和 MCPRouter 后，在启用两者的 Meka 角色会话中确认 Router
   `list_tools` 不返回 MekaDesign 工具，直接要求 Router 调用同类工具也会被拒绝。
9. 断开 MCPRouter 后确认 MekaDesign 仍保持连接；主动断开 MekaDesign 后刷新设置，
   确认不会被 Router 中仍存在的历史路由立即恢复。
10. 分别创建 Claude 与 Codex Meka 会话，确认两者都能通过唯一 `meka_design` 入口列出
    工具；普通 Codex 会话以及未选择 `meka-design` 的 Meka 角色不能列出或调用这些工具。
11. 检查冲突确认 IPC 回执：不应包含 Router 候选的完整 URL 或 `?key=`；确认替换后由
    Main 重新读取候选并更新唯一入口。

### 8.3 项目、角色和会话

1. 侧栏 Meka 标题右侧能看到新建入口。
2. 项目行右侧能按项目新建。
3. 普通会话入口直接打开 Cindy 统一草稿页并选中预期项目。
4. 草稿页右上角原项目选择器可切换普通对话、Cindy 项目和 Meka 项目普通会话，但不
   出现正式流程入口；Meka 草稿中可切换相邻角色后发送首条消息。
5. 新会话显示在对应项目下。
6. 正式流程项目始终显示“正式流程/普通会话”两组，即使某组为空。
7. 旧 `is_formal` 会话在“正式流程”，普通和无标记会话在“普通会话”。
8. 关闭正式流程后会话保持可见，不因分组消失。
9. 复制一个内置角色，分别修改角色提示词、启用规则、Skill、项目元数据选择和 MCP，
   用该角色新建会话；确认 Agent 行为能体现提示词/规则，且对应 Skill 可被 Claude/Codex
   发现，不能只验证表单保存成功。
10. 修改项目 `roleDefaults` 后，用启用了“使用项目默认项”的角色新建会话；确认项目默认
    prompt、Skill、MCP 和项目元数据生效，角色同 id 覆盖与 `excludeDefaults` 排除正确。
11. 清空 P4 根目录后创建 SAGA2 会话必须明确报错；恢复配置后，新会话的工作目录必须是
    实际 P4 根目录，不能是字面量 `saga2`，且 P4 根目录中不能出现 Meka 生成的
    `.claude/skills` 或 `.agents/skills`。
12. 临时缺少一条已选择元数据时，会话应记录跳过警告但仍可启动；把角色改成未知内置
    Skill 或错配到别的项目时，会话必须明确报错，不能静默以空配置运行。
13. 编辑 SAGA2 的正式流程、学科/领域、引用路径、元数据和一个内置角色后保存并重启；确认
    `<P4 根>/.meka/project.json` 保存了完整项目与角色快照，应用资源未变化，运行时只使用
    保存后的数据源。
14. 在 SAGA2 项目页执行重置；确认只删除 `<P4 根>/.meka/project.json`，项目主路径仍由
    P4 设置提供，内置项目和角色恢复包内基线版本。
15. 清空 P4 配置后从 SAGA2 草稿发送或创建目标，确认出现跳转设置提示；取消时不发送，
    确认跳转后进入 Meka 助理设置。
16. 在包含超过 30000 个文件的 SAGA2 根目录连续执行三次元数据重新发现；确认三次结果
    均为 52 条项目自有元数据、不包含 Unity `Library/PackageCache` 内容，共享默认角色保持
    52 条全选（`includeAllProjectMetadata: true`），且任一截断错误都不会改写现有
    `.meka/project.json`。
17. 悬浮「Meka 助理」段头，确认右侧出现与「全部任务」段头同款的两个按钮：点「收起所有
    分组」后项目行（含「不可用项目」/「旧版 Meka 会话」）全部收起、按钮变「展开所有
    分组」，再点全部展开；点「侧边栏显示设置」出现的是主列表段头那一份全局菜单（改
    Agent 筛选 / 最近活跃 / 文字列表形态 / 任务信息后，Meka 段与会话行同步变化），
    且菜单展开期间该排按钮保持可见。

### 8.4 正式流程

1. Jira Key/GitLab URL 保存后重启仍存在。
2. 从“正式流程”入口先出现事项选择器，不直接创建空 session。
3. 非本项目 Issue 链接被拒绝。
4. 正确链接冻结后进入统一草稿，项目不可切换、角色仍可切换。
5. 草稿预填正式流程首条消息并显示 Issue ref。
6. 关闭 Issue ref 后回到同项目普通草稿。
7. 发送后会话归入“正式流程”分组。

### 8.5 远程和 Orca

1. 列出 Router 实例和模板。
2. 创建实例并绑定到当前项目。
3. 不可用/不支持实例不可选择。
4. Meka Orca Worker 可选 P4 根、四个已识别子目录或已绑定远程实例。
5. 普通 Cindy 会话不能伪造 Meka Worker 目标。
6. 已有 Meka 会话和 Meka 草稿均显示 Cindy 原协同按钮；开启草稿协同时首个 Worker
   使用草稿中选择的本地/远程目标。
7. 从侧栏新建本地 Worker，确认回执 `execution_target.type=local` 且目录只可能是
   P4 根或四个识别子目录；从 Agent 调 `create_worker` 也满足同一规则。
8. 请求远程代码/命令且没有匹配 Worker 时，Lead 必须先展示目标实例并询问是否创建；确认后
   新建远程 Worker，回执必须为 `type=remote` 和精确 `remote_host_id`，随后才派发原任务。
   回执、Router 工具结果及模型消息中都不出现远端物理绝对路径；拒绝创建时不产生 team/Worker。
9. Meka Worker 重启/idle 后继续保留项目、角色、目标和 Lead 关系；项目/角色 prompt、
   Skill、MCP 与元数据仍按同一 manifest 生效。
10. 在项目详情中添加两个额外绝对路径，重新扫描后确认两处根目录的元数据都能选择；
    新建、formal、idle 恢复和 lazy-create 的 Meka 任务均包含这些目录作为只读 `extraDirs`。
    旧项目配置没有 `additionalPaths` 时仍可正常打开和创建任务；Windows 路径大小写变体
    不会造成重复扫描或误拒绝。
11. 远程 Claude Worker 可调用 `send_to_lead`，远程 Claude Lead 可调用
    `start_team/create_worker/send_to_worker`；未在白名单的 desktop MCP 不应出现在远端。
12. 让 Lead turn 进入失败 Retry 状态后送达 Worker 报告；报告必须及时派发，同时原错误
    横幅和 Retry 入口不能被清除。
13. 远程 Worker 尝试要求 cwd 外路径时应被 prompt 约束拒绝；这项只验证 Agent 行为，
    不把它误记为 OS 沙箱验收。

本轮额外路径交付后，根级 `pnpm test:unit` 的源码契约测试已同步到当前实现：Worker ready
使用运行期 `liveSession`，preload Worker adapter 的多行函数签名使用结构化匹配，避免仅因
格式化或变量重命名误报。

### 8.6 UI

1. Light/Dark 各检查一次。
2. 首次打开左侧 Meka，确认默认进入“插件”；顶部只显示“插件 / 技能 / 项目”，并与上游插件页
   的宽度、Tab、搜索和动作区布局一致。
3. 切到“技能”后确认布局、推荐卡、本地分组、右侧预览和安装目标选择与 Cindy 上游技能
   一致，且远端数据和安装均走 MCPRouter；点击 Skill Hub 后确认市场工具栏、筛选、卡片、
   预览和安装交互与上游一致，“本地技能”不出现 Cindy SkillHub 或手写技能；切到“项目”
   后只显示项目卡片，不自动打开首个项目；切回“插件”仍显示原 Meka 插件目录和原有操作。
4. 打开左侧上游“插件”，确认顶部只显示“插件 / 技能”，且两个入口的选中态不会串位。
5. 点击项目后，顶栏展示项目名称；左栏为项目信息和角色列表；右栏只显示当前选择内容。
6. 检查返回项目库、切换项目信息/角色、长项目名、长路径和长角色名。
7. 检查窗口较窄时卡片网格、详情分栏、顶栏操作和正式流程输入。
8. 检查项目/角色保存、删除、新建、加载、错误提示和空状态。

## 9. 最终提交前门禁

本轮未提交改动已完成代码审查、本地自动化门禁、Windows UI 与真实旧数据临时副本验收；
macOS、正式签名安装升级和外部服务验收仍待完成。

最终至少需要：

1. review 全部迁移 diff，按本文模块确认归属。
2. `pnpm test:unit`
3. 对受影响 package 执行 `typecheck`。
4. `pnpm check:i18n`
5. migration validate/replay/lineage 专项测试。
6. release identity、签名配置和产物命名专项测试。
7. Windows 与 macOS 打包 smoke。
8. Light/Dark UI 验收。
9. 真实旧 Meka 数据副本升级测试（2026-08-22 已完成）。
10. 旧签名版本 → 新版本热更新测试。

本轮最终代码门禁结果：

- `pnpm test:unit` 通过：根级 315 项（308 通过、7 跳过）无失败，Desktop、Mobile 与
  所有 unit workspace 通过。
- `pnpm --filter desktop run --if-present typecheck`、`cindy-tools` build、
  `pnpm check:i18n` 和父仓 `git diff --check` 通过；协议 submodule 无修改。
- `pnpm check:i18n-glossary` 通过，术语表生成物与四语言文案无新增违规。
- 变更文件 ESLint 在排除 HEAD 已存在的 `SupportedLocale` 未使用与
  `throwInstallError`／`throwUninstallError` fallthrough 告警后通过；这些存量问题不是
  本次未提交 diff 引入，未擅自纳入。
- 当前功能尚未 commit，因此不能声称已有 DCO trailer。后续提交必须使用 `git commit -s`；
  当前 `pnpm check:dco` 仍报告本次未提交 diff 之前已有的 6 个 Meka 历史 commit 缺签，
  本轮未重写已发布历史；最终仍以真实提交范围与 PR 上 DCO App 为准。

本轮项目/角色直接运行时接线后的定向结果：

- Desktop TypeScript typecheck 通过。
- 项目/角色解析、默认项合并、项目工作目录、Skill 非污染投影、项目配置、MCPRouter
  client/service、会话映射与创建参数共 10 个测试文件、45 个测试通过。
- 最新项目/角色配置补漏后再次执行 Desktop typecheck 通过；项目覆盖层、运行时解析、
  内置 Skill 目录、P4 会话门禁、MCPRouter 默认地址、Worker 根/子目录目标及 Worker UI
  共 8 个测试文件、32 个测试通过。
- 内置资源统一到 `resources/meka` 后，Desktop typecheck 与定向 lint 通过；开发态/
  安装态根路径、Forge 清单、源码与包内资源树一致性、项目/角色解析和内置播种均有定向
  测试覆盖；侧栏 `workspacePrompt='meka'` 源码契约断言已经同步，当前根级
  `pnpm test:unit` 不再被该项阻断。
- Orca 补漏后 Desktop typecheck、`@cindy/maker-core` build、
  `@cindy/maker-cc-manager` build 通过。
- 协同资格、首个/后续 Worker 目标、Main 校验、项目/角色继承、MCP
  `execution_target`、Worker 目录 UI、远程 MCP tunnel、远程投影白名单、远程路径
  prompt 和 recovery 队列均已有定向测试通过；这些结果是实现阶段验证，不替代真实
  MCPRouter、重启恢复、Light/Dark 和最终全量门禁。
- 项目/角色完整创建草稿、取消不落库、保存后创建，以及 Router 模板创建与绑定的 2 个
  定向测试文件、5 个测试通过；变更文件 ESLint 通过。
- Renderer 禁用浏览器 `prompt()` 的 AST 检测与产品源码扫描共 1 个测试文件、2 个测试通过。

### 6.18 2026-08-05 MCPRouter Codex bootstrap 身份回归

用户反馈 `MCPR_INSTANCE_NOT_READY`，错误实例值形如 `mcpr:<uuid>`。排查确认这不是
SSH 路由回归：请求已经进入 MCPRouter Codex capability，但 bridge 用 `instanceId`
查实例，而 Desktop 的 `remoteHostId` 是用 API 返回的 `id` 构造的；当两字段不同时，
真实实例会被误判不存在。同期发现 `routerService.normalizeInstance()` 只支持
`agentType=claude`，也会把服务端合法的 Codex 实例标记为 unsupported。

修复内容：统一 `instance.id` 为 MCPRouter transport 身份；`claude` 与 `codex` 都可用；
新建任务按实例类型选择 `cc` 或 `codex`；Codex Worker 目标不再被错误拒绝。回归测试覆盖
`id` 与 `instanceId` 分离时的 bridge 查找，以及 Codex 远程目标解析。相关工程契约见
[`docs/dev-rules/mcpr-remote-session-routing.md`](../dev-rules/mcpr-remote-session-routing.md)。

### 6.19 2026-08-05 远程 cc-mgr/Codex 版本契约

后续现场反馈暴露两条版本问题：Claude 远程 cc-mgr 新版要求
`protocol/hello.params.bundleVersion`，而 Desktop 的 SSH/MCPRouter Claude factory 曾省略
该参数；Codex MCPRouter Worker 当前仍可能打包 `cindy/0.144.1`，低于 Cindy capability
routing 的 `0.145.0` 最低版本。

处理：Desktop Claude/SSH/MCPRouter 共用的 `openCcManagerSession` 固定发送
`CC_MGR_BUNDLE_VERSION`，但不要求旧 daemon 回显，以保持旧 SSH 主机可升级；Codex 继续
fail closed，要求 MCPRouter 发布包含 `0.145.0+` 的 remote runtime。不得在客户端静默关闭
capability routing，也不得把 MCPRouter 服务端版本问题伪装成普通 GPT 切换建议。

### 6.20 2026-08-05 MCPRouter Linux runtime 按需交付

为避免 MCPRouter 镜像继续内置数百 MB Claude/Codex 裸二进制，Cindy Meka 发布层增加
独立的 Linux runtime 入口。它按 Cindy 当前 pin 准备 `linux-x64` Claude/Codex，将 gzip
以版本化 immutable 路径上传到公开 `cindy-meka` bucket，最后更新并公开回读校验
`runtime-manifest-linux-x64.json`。该入口既可由 `runtime-assets` 单独执行，也作为完整
`release` 的阻断前置；相同对象复用、相同 manifest 不重写。桌面 Windows/macOS 发布契约
不变。

MCPRouter 不持有 RustFS 凭证；它从公开 CDN 读取 manifest 和资产，完成 gzip 与裸二进制
双 SHA-256 校验后缓存在持久数据卷。远程实例启动时预热当前 agent，tunnel 打开前再次
ensure，避免构建机缓存或旧镜像决定线上 CLI 版本。完整发布契约见
[`docs/dev-rules/agent-runtime-release.md`](../dev-rules/agent-runtime-release.md)。

### 6.21 2026-08-05 cc-manager bundle protocol pin 回归

现场 runtime 报错 `expected 0.0.6/protocol 3, got 0.0.6/protocol 2`。根因是 Cindy 迁移时
只带入了 protocol 3 的部分客户端类型和调用点，`maker-cc-manager` 实际 daemon 仍自报
protocol 2；manager version 没有同步表达这一能力差异，因此旧 bundle 直到真实 tunnel
启动才被识别。

修复把 XDMaker 的 protocol 3 服务端能力迁入 Cindy 当前 cc-manager 基线，并保留 Cindy
后续新增的 `toolGuards`、`query/stopTask`、OAuth refresh 与 kill pending/timeout。daemon
严格校验 bundle pin，按 v2/v3 协商隔离 Claude 与 Codex 能力；回归覆盖 v2 Claude 主链、
v3 MCP tunnel、bundle 缓存、Codex bridge 和按 thread 路由的远程 Skill 读取。MCPRouter
构建新增同一 bundle pin 探测，运行时 manifest/cache 链路锁定 Codex `0.145.0+`，并在
daemon spawn 前再次复核 bundle；部署新 bundle 后必须重启 runtime，避免旧镜像/旧进程
继续服务。

### 6.22 2026-08-06 新建任务 MCPR 位置渠道

用户反馈 MCPRouter 实例混入普通项目列表，且创建页在未连接 Router 时没有明确恢复入口。
处理为一级位置菜单的独立“MCPR远程”渠道，位置固定在本机下方；进入该渠道后，二级项目菜单
只投影 MCPR 实例/模板，标题只出现一次，并隐藏本地文件夹浏览和其它远程项目入口；未选实例
时右侧项目胶囊显示统一的“选择项目”占位，不显示“MCPR远程”或“对话”。MCPR 项目菜单不
提供“对话”，位置渠道由左侧菜单独立切换，切回本机后按本机项目菜单的统一逻辑选择对话。未连接时
二级菜单提供“连接 MCPRouter”，直接打开与设置页共用的 MCPRouter 连接窗口并保留当前草稿，
不在创建页新增凭证落盘或连接协议。普通本地/设备项目列表不再包含 MCPR 实例。验证：MCPR/项目 picker 定向
单测、Desktop typecheck、i18n key 与术语表检查通过；真实 Electron 双主题与连接后端仍待手测。

### 6.23 2026-08-06 MCPRouter 通用连接窗口注册与键盘流程

新建任务入口复用通用连接窗口后，现场发现应用级 Tab 拦截导致窗口内输入框无法键盘切换，
且窗口缺少用途说明和账号注册入口。处理为仅在该 Dialog 边界内阻止 Tab 继续冒泡到全局拦截，
保留 Radix 焦点圈和原生表单顺序；登录与注册模式均显示完整标题和说明，底部左侧用文本按钮
切换模式，注册模式增加确认密码并以“注册并连接”提交。

客户端 Main 新增 `/api/auth/register` 调用和 `meka-settings:router:register` IPC。注册成功返回的
session 直接复用登录后的 client key 初始化、MekaDesign 路由发现与 OS 加密存储收尾逻辑，
不会重复登录，也不会把 session 或持久凭证暴露给 Renderer。HTTP client、Main service 和
Dialog 定向测试覆盖注册请求、直接连接、共享持久化与 Tab 事件边界；真实 MCPRouter 注册、
Electron 焦点顺序及 Light/Dark 仍待手测。

### 6.24 2026-08-07 Meka Lead 启动曾漏接项目/角色 runtime

问题：普通 SAGA2 Meka Codex 会话虽然持久化了 `workspaceKind=meka`、`mekaProjectId=saga2`
和角色 ID，但 `bootstrapSession` 只执行 Orca/project-context 注入，没有调用项目/角色
runtime 解析器。结果新会话只看到本地 P4 工作目录；即使项目配置勾选了 MCPRouter 远程实例，
角色中关于 `saga2-server`、MCPRouter 和 project-agent 的说明与 MCP provider 选择也没有进入
本次 Agent 启动上下文。

当时的处理是新增 `maker-ipc/mekaRuntimeInjection.ts`，并在 `bootstrapSession` 的
`maker.createSession` 前单点调用。该 helper 只消费当前项目/角色已有配置：把解析出的
prompt 前置到本次 `userPrompt`，保留用户自定义 prompt 的末段优先级；把 `source=meka`、
`mekaProjectId`、`mekaRoleId`、`mekaMcpProviderIds` 和 inline MCP 配置写入
`vendorOptions`，从而让 `meka-runtime-mcp` 按角色选择挂载 `mcp_router`、`project_agent`
或 `meka_design`。应用托管的历史兼容 workspace 会物化 runtime skills；普通 P4/自定义项目
不会写 `.agents` 或 `.claude` 生成目录，而是把当前角色已选择的完整 Skill 正文内联到本次
冻结 prompt，不能只注入项目/角色 prompt 后静默丢掉 Skill。

上述“项目目录物化／正文内联”是 2026-08-07 的过渡实现，已由 6.32 的任务级原生 Skill
快照替代；保留本段只用于解释当时事故与修复顺序，不代表当前行为。

本次回归覆盖：`mekaRuntimeInjection.test.ts` 验证 Meka 会话会注入 prompt/MCP、非托管项目
内联 Skill、非 Meka 会话不变、只有本机 app-managed workspace 才物化 runtime skills；
bootstrap 会优先用已持久化的项目/角色绑定恢复 lazy resume，并兼容旧四角色 SAGA2 会话，
同一 create opts 重试不会重复注入；项目/角色与 MCP 解析失败继续以 `INVALID_PARAMS` 明确阻断。
同时复跑
`runtimeConfig.test.ts` 与 `runtimeConfig.integration.test.ts`，确认 SAGA2 角色默认项合并仍能
解析出 MCPRouter/project-agent/MekaDesign 等配置。真实 MCPRouter 工具列表和已绑定服务器仓库
访问仍需开发者在 Electron 内手测。
> **（2026-09-23 W25 批次追加标注，原句不改写）**：该文件**已于 2026-09-23 更名为**
> `runtimeConfigProjectFiles.test.ts`（`git mv`），目的是让它真正进入 desktop `unit` tier——
> 旧名 `*.integration.test.ts` 在 desktop 7 个 tier 里**没有任何 include 匹配**，`unit` 层还显式
> exclude 该后缀，`--all` 也只纳入 manual tier ⇒ 连 `test:all` 都不执行它。上面这条 2026-08-07 的
> 当日记录保留为历史事实。

### 6.25 2026-08-07 SAGA2 远程实例到 Orca Worker 链路回归

实测任务 `dae68138-fa0f-4f53-92da-53fb6720dc4a` 证明 6.24 的 runtime/MCP 修复已让 Lead
正确调用 `list_project_remote_instances` 并识别已绑定的「SAGA2服务器」；继续请求服务器根目录
时又暴露两个后续断点：

1. `assertCollabProjectEnabled` 只接受 `project/dialogue`，而 Renderer 和 Meka 产品契约都允许
   `workspaceKind=meka` 成为 Lead，导致 `start_team` 返回
   `collaboration requires a supported lead session`。Main 现将 `meka` 纳入支持类型，并继续按
   真实 P4 根目录读取项目级 collab 开关；未知类型、空目录和禁用状态仍 fail closed。
2. 6.24 初版 helper 只在 app-managed workspace 物化 Skill，却漏掉当时对普通 P4/自定义
   项目的 prompt 内联兜底。结果 `remote-operations` 没进入会话，模型绕去 Router 通用工具和
   Ghost 查目录。当时恢复了“托管目录物化、真实项目内联”的双路径，并记录
   `didMaterializeSkills/didInlineSkills` 便于日志核对。

远程操作 Skill 同步收敛为用户确认链：无匹配绑定实例时依次检查已有实例和模板，创建实例与
绑定分别取得明确确认；需要新建远程 Orca Worker 时，再说明精确 `mcpr:<instanceId>` 目标并
询问是否创建。用户确认后，`start_team` 不重复询问，`create_worker` 必须返回相同的 remote
`execution_target`，随后才向该 Worker 派发具体任务。拒绝创建时不得改走本地目录、SSH、
Router 管理工具或 native subagent 冒充远程仓库访问。

### 6.26 2026-08-07 远程 Worker 确认回答后的 turn 中断

实测任务 `34f01193-0f55-4011-806d-963ef927381c` 中，MCPRouter 实例发现和动态
`ask_user_question` 均成功，用户答案也已落库为“同意创建并读取”。但 Codex 动态工具此前
只返回裸答案 JSON，模型收到结果后重新生成了一段确认文案并结束 turn，未调用
`start_team`、`create_worker` 或 `send_to_worker`；因此断点在 Lead 的确认结果消费，不在
MCPRouter 实例绑定或 Orca Host。

处理：动态 `cindy:ask_user_question` 结果现在保留结构化答案，并明确标记问题已解决、应
继续挂起的工作流且不得重复同一确认；工具描述和 Meka 远程操作 Skill 同步声明同一规则。
该提示不绕过 Host 独立权限校验。验证覆盖 Codex 动态回答、同一 turn 的答案复用、工具描述
契约；真实 MCPRouter/远程 Worker 创建仍需在 Electron 内用新任务手测。

### 6.27 2026-08-07 Meka 远程 Worker 派发后未收口

后续复测发现，Meka 远程操作 Skill 在确认创建 Worker 后只规定了“创建并派发”，没有把
Orca 的异步终止语义作为 Meka 流程的硬规则。通用 Orca prompt 虽然已有派发后结束要求，
但 Meka Skill 是同一会话中后置加载的项目流程，模型可能在 send_to_worker 成功后继续
输出确认、等待或处理下一步；Lead 保持 running 时，Worker 的 send_to_lead / auto-bridge
只能进入输入队列。

修复仅调整 Meka 远程操作 Skill：任务已知时优先使用带 initial_task 的 create_worker，
并明确约束 create_worker / send_to_worker 的成功派发信号。一旦信号成立，当前 Lead 任务
必须立即结束，禁止再次确认、调用工具、等待、睡眠或轮询；Worker 报告由系统作为新消息唤醒
Lead。确认回答仍是一次性门禁，负面或无派发结果不触发静默结束。SAGA2 runtime 集成测试
锁定这些关键约束，避免后续远程 Skill 改写时再次丢失该生命周期规则。该修复不修改
maker-core、Orca Host 或 MCPRouter 底层运行时；真实远程实例与 Electron 交互仍需手测。

### 6.28 2026-08-07 SAGA2 项目管理误路由至 Worker

实测任务 `8345bdab-e1eb-4b02-853e-58c4bdb8a9e2` 中，用户请求“启动服务器”时，Lead 已识别
到可用的「SAGA2服务器」实例，却错误地规划创建远程 Orca Worker，并把进程检查、启动和健康
验证交给 Worker。原因不是 MCPR 实例绑定或远程会话路由故障，而是远程操作 Skill 同时描述了
“服务器远程操作”和“Worker 执行”两套边界，缺少项目管理与仓库内容的确定性分流。

现已收敛为专用能力优先：已有 MCPR 远程任务／会话承接远程 Agent 上下文；远程 Orca Worker
只负责远程仓库目录列表、文件读取和文件写入；服务器启停、健康状态、部署、更新同步、推送、
分支、合并、回滚等项目管理必须使用配置好的 MCPRouter `project-agent` 工具。通用
`mcp_router` MCP 只用于实例发现、模板配置等控制面步骤，或没有专用能力时的明确兜底，不能
因为它能提供更宽的底层接口就替代上述专用路线。Skill、Orca 架构文档和 SAGA2 runtime 集成
测试已同步这一契约。

真实 MCPRouter 工具清单、远程会话复用、`project-agent` 管理工具调用和 Electron 端手测仍待
验证；本轮不执行真实远程启停或其它生产状态变更。

> **就地更正（2026-09-29，不改写上文原句）**：上文把「MCPRouter `project-agent` 工具」与
> 「通用 `mcp_router` MCP」写成两条**可分的工具族**，并据此要求「项目管理必须使用
> `project-agent` 工具」。**实现里这个分层不成立**：
> - `apps/desktop/src/main/mcp-integrations/meka-runtime-mcp.ts:16` 的
>   `ROUTER_PROVIDER_IDS = new Set(['mcp-router','project-agent'])` 让两个 id 命中**同一个**
>   `mcp_router` server（该文件只构造 `mcp_router` / `meka_design` / inline 三个 server），
>   11 个工具完全相同 —— 声明 `project-agent` 与声明 `mcp-router` 等价。
> - 上文所说的「`project-agent` 管理工具」实际是**远端 MCPRouter 的 route**，经
>   `call_tool` → `service.callProjectTool(...)` 抵达；全仓（`meka-runtime-mcp.ts` 与
>   `runtimeConfig.ts`）**没有任何 route 级白名单**，唯一闸门是 `authorizeHighRiskCall`。
> - 因此上文那条「专用能力优先」契约今天靠的是**提示词纪律**，不是 provider 门禁；它是有效的行为
>   约束，但不是能力边界。
>
> **现行口径**（见 `meka-capability-layers.md` §3 与 `meka-skills.md`）：`project-agent` 是
> `mcp_router` 的**兼容别名**，无独立语义，新配置不得再声明；该 id 因存量角色/项目仍在声明而
> **必须继续被接受**。若日后要真正实现「项目管理走专用路线」的最小权限，落点是 `call_tool` 的
> route 白名单或高风险授权，**不是 provider id 别名** —— 且需先从 MCPRouter 仓确认 route 命名空间。

### 6.29 2026-08-07 SAGA2 Agent 本地服务器启动与面板状态脱节

实测任务 `1206e12c-e1ab-460d-9611-7f5f332f7aa8` 的本地工作目录为
`C:/Workspace/saga2/saga2_project`。新建的 MCPRouter 实例尚未配置配置表目录，Agent 没有
先识别项目内已有的 `saga2_json`，而是走 Host 目录选择框；选完后又手工枚举并逐个
prepare 9 个程序，最后才执行 start-all。Host 中的目录配置和进程状态均已正确更新，但这条
Agent 工具路径没有通知已打开的插件面板，因此配置 UI 仍为空，9 个服务已运行时 UI 状态仍无变化。

修复后，SAGA2 Skill 在调用高层 `start_servers` 时指定安全相对子目录 `saga2_json`。Host 使用
当前在途 tool call 的归属账本反查本地任务，校验候选是非空直接子目录且 realpath 不逃逸。
找到候选时 Agent 必须先询问用户是否采用；用户拒绝或未找到候选时复用原 Host 系统目录选择框。插件只得到
相对目录名和已配置投影，不接收、保存或广播任务绝对路径。该能力沿用已批准的 `mcpr` 槽和
服务器 runtime route，不新增 manifest 权限，存量已安装插件无需重新授权或重新配置。

`start_servers` 在插件内复用面板一键启动语义：配置、创建并等待本次构建、下载校验产物、
核对 taskId/HEAD SHA，然后准备并启动全部程序；底层工具只保留给插件面板实现和断线恢复，
不再进入 Agent 操作目录。配置、
启动、停止成功或构建终止后，插件 brain 通过同源 BroadcastChannel 发送仅含 `instanceId` 的
`local-state-changed`；面板收到后从 Host 重新读取活动构建、配置和所有程序状态，不信任广播负载作为
状态源。构建失败/取消，或后续准备、身份核对、启动失败，会清除活动任务标记；等待超时则保留 taskId 供面板恢复后续。

本轮只做自动化定向验证，不再次启动真实 SAGA2 服务器。真实 Electron 中的目录候选确认、系统选择框、
已打开面板热刷新和 Light/Dark 实机目检仍待补充。本次命中 `main/cindy-brain/` 插件基座路径，合并前必须由指定
放行人明确 Approve；存量插件影响为无，无新 slot、无 manifest 变更、无授权数据 migration。

### 6.30 2026-08-07 重启后开发插件旧快照重复启动服务器

复测任务 `fbe3956a-fbd1-429b-adae-21762ab5b298` 中，Host 的
`local-server-supervisor.json` 已持久化实例 `87d8e9bf-a5da-4069-b8d8-111fce67f794` 的 9 个
程序为 `running`，配置表目录也已正确保存为项目内 `saga2_json`；但开发插件安装目录仍停在
`mcpr-project-manager` `1.0.44`，源码已经是后续版本。开发注册表虽然正确指向源码目录，Desktop
启动时却没有初始化该 owner 的 watcher，只有打开“Meka 插件”页触发 list 后才会同步。于是新任务
拿到旧工具描述，继续绕过高层入口枚举通用 Router 工具；旧面板也不具备 Host 状态刷新，重复点击后
进入 prepare，最终被 Supervisor 以 `A local server program is already active` 正确拒绝。
后续恢复 watcher 时还暴露出第二个独立问题：英文 locale 的 `whenToUse` 为 358 个字符，超过 Host
允许的 300 字符，导致新开发快照校验失败并按 fail-safe 继续保留 `1.0.44`。因此启动恢复不能只证明
watcher 已建立，还必须让每个源码包通过完整 manifest／locale 校验并完成原子更新；locale 回归测试
同时约束中英文 `whenToUse` 不超过 Host 上限。

修复分三层。开发插件管理器在 Desktop 启动和 owner 切换稳定后，先恢复 watcher 并等待已登记源码
完成一次正常打包、校验和原子更新，再开放后续 Agent 唤醒；单插件失败继续保留最后可用快照。
`start_servers` 每次先读取 Host：全部程序已运行时幂等返回 `already-running`，部分活动时返回
`LOCAL_PROGRAMS_ACTIVE`，两者都不构建、不 prepare、不改进程。面板冷打开与点击启动前也重新读取
Host，陈旧投影只会被刷新，不会把一次“启动”点击解释为停止。SAGA2 Skill 进一步固定为先发现 MCPR
项目管理插件并按用户意图走 `account_overview → start_servers/update_servers/stop_servers`，不先枚举
通用 MCPRouter、实例工具或 Worker。

本轮不停止或重启真实 SAGA2 进程，也不再次执行真实构建。自动化覆盖开发快照启动同步、全部已运行
幂等、部分活动保护和面板点击前复核。实机中开发插件已由正常 watcher 链路更新到 `1.0.46`，已打开
面板加载同版本资源；面板与 Host 均显示目标实例的 9 个程序为 `running`。验证期间出现的停止与再次
启动由用户手动操作，不归因于开发快照热更新。Light/Dark 仍需手测。开发插件基座改动继续受白名单
确认门约束，合并前需指定放行人明确 Approve。

### 6.31 2026-08-07 MCPR 服务器操作接口按人工意图收敛

项目管理插件此前虽然补了高层 `start_servers`，但 Agent 目录仍同时暴露远端构建创建、状态、事件、
取消、产物索引，以及本地 prepare、单程序/全部程序启停等底层原语。用户提出“更新服务器”时，模型
仍需自行拼接停止、构建、taskId 轮询、产物准备与启动，容易漏停、复用旧任务或偏离面板实际操作。

现将 Agent 目录从 `account/git/build/server` 四类收敛为 `account/git/server` 三类。服务器只保留
`update_servers`、`start_servers`、`stop_servers`、`server_status`、`server_configure` 和
`server_logs`。`update_servers` 固定执行人工语义“停止全部并复查退出 → 触发面板同款一键构建、
下载校验、准备和启动”；`start_servers` 与 `stop_servers` 分别对应面板的启动和停止动作。远端构建
route、taskId、事件轮询、产物索引及 Host prepare/start-all/stop-all 仍保留在插件内部供面板与恢复
逻辑使用，但 `list_tools` 不再返回，直接经 `call_tool` 调用会作为未知操作拒绝。Git 操作继续按面板
按钮粒度暴露，标准工作流不再要求模型机械执行前后状态步骤。

SAGA2 内置 Skill 同步区分更新、启动和停止意图，分别指向 `update_servers`、`start_servers` 与
`stop_servers`。本次不修改 `cindy-protocol`、MCPRouter registry、Host slot、manifest routes 或授权
数据；已安装插件无需重新授权或重新配置。自动化验证覆盖更新时的“停止 → 构建 → 准备 → 启动”顺序、
Agent 目录不再出现底层操作，以及 SAGA2 Skill 的意图分流。真实服务器更新和 Electron 面板联动未在
本轮执行，避免改变现有开发服务器状态。

### 6.32 2026-08-18 Meka 角色 Skill 改为任务级原生渐进加载

定位两个新任务的上下文差异后确认：通用角色选择了 36 个项目 Skill，加上 6 个内置 Skill，
完整正文约 258k 字符；过渡实现为避免写入真实 P4／自定义项目，把所有正文内联到
`userPrompt`，Claude/Codex 最终把它放入 system/developer 上下文。空任务约 5.2k tokens，
通用角色因此达到约 149.8k system tokens。Skill 的 `description` 本应只用于初始匹配，完整
`SKILL.md` 应在选中后读取。

当前实现以 `<userData>/meka-skill-snapshots` 为宿主：首次启动按完整 Skill 目录生成内容寻址
revision，并用原子 session binding 固定任务选择；空 catalog 同样冻结。快照保留脚本、引用、
资产和二进制文件，只把稳定 Skill 名称／角色描述结构化写入入口 frontmatter，不写用户 workspace。
恢复时按 binding 读取并逐文件验证大小、SHA-256、文件集合和路径安全；源角色后来变化或消失
不改变已冻结字节，快照缺失、损坏或多出文件则明确阻断，绝不重新解析当前角色替代。

Claude 使用 SDK local plugin；Codex 使用 app-server `skills/extraRoots/set`，并因该状态属于
进程级而按 revision 隔离 host。两者都只在初始上下文暴露原生 catalog，完整 Skill 在选择后
按需加载，不再存在正文 prompt fallback。MCPRouter Worker 通过 cc-manager
`0.0.7/protocol 3` 的 `bundle/ensure` 接收同一快照字节，支持规范 base64 二进制文件并在
会话生命周期成对 retain/release；空选择只冻结绑定而不投递空 bundle，普通 SSH 仅在实际
含角色 Skill 时因没有等价投影而明确失败。单任务上限为 4096 个文件／64 MiB。本轮不修改
数据库 schema、`cindy-protocol`、市场 Skill 绑定模型或用户项目。

自动化覆盖完整目录和二进制资源、结构化 frontmatter、空 catalog、并发首次绑定、角色源消失
后的恢复、快照篡改／额外文件／符号链接失败、Claude plugin 注入、Codex 注册时序与 revision
host 隔离、注册失败早于 `thread/start`、MCPRouter 原始字节投递和远端引用释放；跨平台集成断言
按 LF 规范化后兼容 Windows CRLF checkout。真实 Electron 任务的 `/context` 前后对比、macOS
文件系统和真实 MCPRouter Worker 仍需发布前手测。

### 6.33 2026-08-19 Codex 错误任务恢复保持原 thread

任务 `c53d6e8d-198d-4588-aff8-81a6c305414c` 在流错误后继续时，错误 Session 被送入
lazy-create；当 DB reconciliation 短暂失败时，旧实现会吞掉异常并使用缺少
`resumeSessionId` 的排队快照，最终调用 `thread/start`，再用新 thread ID 覆盖任务的
`sdk_session_id`，导致 Agent 看不到此前上下文。原 rollout 仍在用户目录，丢失的是任务到
原生 thread 的关联。

当前恢复链路改为 fail-closed：lazy-create 的权威 DB 读取失败时不启动 Agent；明确处于错误
恢复的 Session 还要求任务行必须存在。真正的新任务在确认 DB 无行后仍可创建。错误 Codex
Session 的重建显式要求原 thread ID，只允许
`thread/resume`。maker-core 在持久化前再次核对返回 handle ID，发现与预期不一致时关闭该
handle 并保留旧关联。主动 `/clear`、Agent 切换、消息删除后的显式上下文重建和新任务不带
错误恢复标记，仍可合法 `thread/start`。定向验证覆盖 DB ID 覆盖陈旧快照、`SQLITE_BUSY`
早停、恢复只调用 resume、返回 ID 不一致不覆写，以及 Agent 切换继续允许新建。

### 6.34 2026-08-19 SAGA2 战斗开发改为 Host 强制工作流

战斗开发此前主要依赖角色 prompt 和 Skill 自觉遵循环境门与阶段顺序，Full access、远端
daemon 权限路径、Codex 进程级 HTTP MCP 冻结及远端 Worker 状态复用都可能绕开约束。本次在
maker-core 增加通用 Host 工具/方案裁决接口，由 Desktop 以任务 `vendorOptions` 实现
`saga2-combat-development-v1` 状态机；普通任务和通用开发角色不启用该门禁。

本地 Lead 启动时实际检查 P4、Meka Unity 官方 CLI、MCPR，并固定进入原生计划模式。环境失败只能恢复，
环境通过后只读探索；方案卡必须提供目标技能 ID、修改方式、实现面、表/客户端/服务器证据、
验证和剩余未知项，用户批准后每次写入前复检三项环境。Meka Unity 官方 CLI HTTP 入口改为会话感知代理，
Codex 冻结桥只保留代理定义，实际调用按当前任务选择和阶段裁决；连接异常回退环境恢复。
方案字段使用占位值、非法修改模式或不含实际实现面时不能进入审批。

> **时效（2026-09-22）**：本节（含首段的「方案卡 / 用户批准 / 方案字段校验」，以及后文
> 「方案前后永久只读」里对方案阶段的表述）是 2026-08-19 的当日事实。其中的「方案卡 / 用户批准 /
> 方案字段校验」机制已于 2026-09-22 **删除**（零生产调用方 + deny 不可达），现行为见 **§6.53**。
> 「环境失败只能恢复、环境通过后只读探索、CLI 代理会话感知、远端 Worker 永久只读」等其余内容
> 仍然成立。

服务器探索通过带固定标记的 MCPR Orca Worker，远端 Worker 使用独立
`saga2-combat-server-worker-v1`，不继承或伪造本地主任务环境状态。当前最终契约已收敛为
方案前后永久只读，并通过 `validate_server_capability_report` 消费简短能力报告；不再加载
服务器 Skill，也不存在服务器分支、Excel、生成物或实施完成回执。Worker 创建成功不等于
能力核查完成。本轮未新增用户需选择的插件，未修改 system prompt、translator、事件映射、
数据库 schema 或 `cindy-protocol`。

实际旧进程任务暴露出 `mekaRoleId=combat-development` 已持久化、但衍生 `mekaWorkflow`
漏注入时门禁会 fail-open，模型随后扫描用户数据中的无关自定义角色并把当前角色误报成
“通用开发”。当前改为以 SAGA2 战斗角色稳定 ID 兜底激活门禁；workflow 缺失时忽略任何残留
ready 状态，只允许环境恢复，`check_combat_environment` 实查后修复标准 workflow。新任务从
已解析角色配置注入 `[MEKA_ROLE_CONTEXT]`；环境回执也固定返回项目、角色、展示名、workflow
恢复状态和三条链路结果，因此无须也不得再扫描角色缓存确认身份。服务器 Worker workflow
仍优先于 Lead 兜底识别，避免把远端 Worker 套入本地 P4/Meka Unity 官方 CLI 门禁。

后续会话复盘又发现两个门禁缺口：完全访问下，`ghost_list` 和 Unity `telemetry_ping` 被
误判成业务高风险调用；MCPR `call_tool(mcp_instance_tools)` 也因控制面工具未在项目工具表
中而被拒绝，模型于是错误地改走本地技能扫描。当前补充启动诊断与 Router 控制面只读白名单，
并在 MCPR 列表/调用失败或只读策略探针异常时立即清除 `mekaCombatEnvironmentReady`，只允许
重新执行环境恢复，不允许继续本地业务探索。Claude Host 工作流任务继续先执行不可绕过的
Host 与 capability 门禁；门禁允许后，Full access 不再进入普通 MCP 权限审批。

真实 Codex 任务 `dc48d8c9-6fcd-4054-bf1e-9f622cffa289` 进一步证明 Codex 的
`mcpServerElicitation` 仍让 `prompt-each-time` 覆盖 Full access，导致
`mcp_router.check_combat_environment` 在用户已选完全访问且再次明确允许后仍连续被拒绝；同时
实际 SAGA2 `.meka/project.json` 中的战斗角色是早于 workflow 字段的旧快照，运行时仍会读取旧
英文提示。当前 Codex 改为先执行 capability route 与 Host workflow 裁决，二者允许后按 Full
access 静默接受普通 MCP elicitation；Host deny 仍不可绕过。内置战斗角色旧快照在 agent 启动
前按稳定 ID 进行只读内存迁移，并在 Main 日志记录 workflow 恢复状态与环境门总体结果。定向
回归使用真实 `mcp_router/check_combat_environment` 元数据形态，另覆盖 Host deny 的反向边界。
同一任务的运行态复测进一步发现 app-server 的实际 elicitation `_meta` 可能没有 `tool_name`；
此时从同一 turn、同一 server 的唯一活动 `mcpToolCall` 补全后再执行 Host 裁决，匹配不唯一则
保持未知并安全拒绝，避免把环境检查误判为方案前写操作。运行态连续调用进一步证明已完成的
MCP item 不能残留到 turn 结束，否则后续 `list_tools`/复检会因多候选再次被拒；当前在 item
完成边界立即清理。Windows 只读探索中的纯 `Select-String` 也纳入战斗 Host 白名单，但只接受
无变量展开、命令串联、管道、重定向或敏感 PowerShell provider 的单一查询，不能放大为通用
PowerShell 免审入口。

第三次真实任务复测还显示，Host 启动 preflight 虽然先于 Agent 且三项均为 ready，模型仍会
先加载 Skill、创建本地子任务，之后才在对话中报告环境；Codex 读取完整 Skill 时生成的
`$s=Get-Content ...; $s.Length; $s` 只读探针也会被误显示为用户拒绝；同时通用远程 Skill
又要求用户重复授权战斗流程强制的只读 MCPR Worker。当前启动回执改为要求首条可见消息先回显
“战斗开发”与 P4、Meka Unity 官方 CLI、MCPR 三项状态，回显前禁止 Skill/Worker/其它工具；战斗 Lead
不再创建本地 Worker 代替服务器核对。Host 仅对白名单快照内单个 `SKILL.md` 的上述固定只读
探针，以及固定 `$paths` / `Test-Path` / `Get-Content | Measure-Object -Line` 的多入口行数统计
循环放行；所有路径仍必须是内容寻址快照内的 `SKILL.md`，并继续拒绝其它文件、路径穿越、写入、
重定向、任意附加命令和脚本变体。已绑定可用实例上的、带
`[SAGA2_SERVER_EXPLORATION_READ_ONLY]` 且由 Host 限制为只读的 MCPR Worker 不再重复询问
授权；绑定实例仍保持原确认边界，服务器写入、分支与服务管理则不属于战斗开发流程。

第五次真实任务 `31daa9cc-bff2-464e-8f02-f6ef7e0d4023` 的启动身份、三项环境回显和 Full
access 首轮行为已经正确，但继续暴露两条运行时竞态。第一，Codex 原生子任务的
`collab_spawn` 请求早于 app-server `thread/started` 时，proxy 虽已继承业务任务与产品 prompt，
app-server 审批路由尚不知道 child lineage，因而把只读 `Get-Content` 记为
`approval without subscriber` 并拒绝。当前 proxy 在确认父任务 owner 后同步通知
`CodexAgent`，由持有父订阅的 Host 幂等登记后代；未知父和 owner 冲突仍 fail-closed。

第二，Codex code mode 调用 `cindy_orca.create_worker` 和 `cindy.ghost_call` 时，真实
elicitation 缺少 `tool_name`，完整实参只存在 `toolParams`。战斗 Host 现在只按第一方 schema 的
唯一形态识别带只读标记的 MCPR `create_worker` 与 `meka-p4/p4_status`，不按 server 名整体放行；
缺标记、远端目标错误、P4 写操作和未知结构继续拒绝。角色同时固定方案前本地 Skill/规则/表格/
客户端代码由 Lead 自己读取，禁止本地原生子任务；服务器证据仍只走 MCPR Worker。环境 ready
回执不再诱导逐项重复探针，阶段切换和故障恢复统一使用 `check_combat_environment`。

第六次真实任务 `615bb372-dc3c-466d-9367-e2bb2de7b9b1` 验证了三项启动门和角色身份回显均已
正确，但也暴露“禁止本地原生子任务”仅靠角色 prompt 无法生效：Codex 的 Multi-Agent V2
developer 段要求优先委派仓库规则读取，模型因此创建本地只读子任务；子任务的组合命令随后进入
只读审批并记录为 `exec command rejected by user`，与用户选择的完全访问不一致。当前把该约束
下沉到 Host：战斗 runtime 注入 `codexNativeSubagentsDisabled`，maker-core 将它纳入 Host 隔离键，
Desktop 对该 Host 启动参数注入 `agents.enabled=false`。普通角色仍保留全局按需委派，不受影响。

第七次真实任务 `8d710e7b-5cbe-4298-9223-21b9e3a0d47b` 验证了战斗角色、完全访问、三项
启动回显和 `agents.enabled=false` Host 隔离，但继续发现两项真实环境缺口。其一，Codex 读取
内置 Skill 快照时生成 `(Get-Content -LiteralPath '<snapshot>/SKILL.md').Count`，原白名单未覆盖，
因此被错误记录为 `exec command rejected by user`；当前仅对内容寻址快照内单个 `SKILL.md` 的
这一精确形态静默放行，继续拒绝其它文件、路径逃逸、写入和附加命令。其二，MCPR 实例虽在线
且已绑定，创建远端 Worker 时 capability 返回客户端 bundle `0.0.7`、服务端 `0.0.6` 不匹配；
旧环境复检只看在线/绑定，错误地重新报告 ready 并允许继续澄清需求。当前启动和运行期环境门
都会对候选服务器执行真实 capability hello，只有 cc-manager bundle/protocol 精确匹配且支持
原生 Skill 投递才算 MCPR ready。版本错配在 Skill、Worker 和业务探索前进入环境恢复，并以
不含 endpoint、实例 ID、路径或凭证的回执明确显示两端 bundle 版本；不允许客户端降级绕过。

第八次真实任务 `af0c3b1c-7e24-42d0-a3ab-60e4ea1cf145` 的首条回复已正确回显战斗开发、
P4/Meka Unity 官方 CLI ready、MCPR blocked 及客户端 `0.0.7`/远端 `0.0.6`，且没有加载 Skill、创建
Worker 或进入需求澄清；但模型随后在环境恢复阶段调用 `mcp_router.list_tools` 时仍收到
`user rejected MCP tool call`。根因不是 Full access 映射或 elicitation 血缘，而是状态机只在
环境 ready 分支把 `list_tools` 识别为只读，blocked 分支的恢复白名单漏了同一工具。当前将
`list_tools` 纳入环境恢复窄白名单并增加 blocked + `mcp:mcp_router` 实际元数据形态回归；它只
允许查询可用恢复能力，不放行远端升级、重启或其它副作用操作。

第九次真实任务 `106d9dfb-5065-46d4-b1e9-e548db1803b5` 证明 `list_tools` 已在 Full access
下静默成功，启动身份、版本阻断和统一复检也正确；随后 `call_tool(mcp_list_instances)` 仍被
记录为 `user rejected MCP tool call`。原因是恢复白名单只检查外层 `call_tool` 名称，没有复用
ready 分支已有的内层 `READ_ONLY_ROUTER_CONTROL_TOOLS` 分类。当前 blocked 分支仅对该固定集合
中的 `mcp_list_instances`、`mcp_instance_tools` 等只读查询放行；`mcp_create_key` 等变更调用仍
被拒绝，并以真实 code-mode `toolParams.name` 形态覆盖正反向测试。

第十次真实任务 `306a01d1-3e05-4a3c-b5d3-d486f81111e9` 首轮已正确在版本错配处停止，补充
环境诊断时也证明 `call_tool(mcp_list_instances)` 可静默通过 Host；但上游原始结果把静态实例
endpoint 连同可复用 query key 返回给 Agent 并写入本地 rollout。界面未展示该值不构成安全，
因为模型输入和持久任务记录同样是凭证边界。当前战斗环境 blocked 时 `list_tools` 只返回恢复态
说明，不再暴露通用控制面目录；旧上下文直接调用固定只读控制面工具时，客户端返回安全恢复
指引且不访问上游。所有正常 MCPRouter 工具结果再经过递归文本脱敏，包含敏感 query 的 URL
整体替换为 `[REDACTED_ENDPOINT]`。安全项目实例投影继续只返回不透明 ID、可用性和展示信息。

第十一次真实任务 `ccca4ca4-48ee-4325-9654-690f4dd5a1f2` 首轮没有权限弹窗，正确显示
“战斗开发”和 P4/Meka Unity 官方 CLI ready、MCPR `0.0.7/0.0.6` blocked，且 Router 安全回执不再泄露
endpoint/key。但用户要求继续恢复时，Codex 的原生 Skill 触发规则仍自动命中
`remote-operations` / `safety-boundaries`，并将 Host 阶段限制误述为权限拒绝后换参
重试。当前角色增加独立环境恢复 prompt fragment，同时收窄五个内置 Skill 的自然语言
触发条件：blocked 首轮报告后结束，后续恢复只调一次统一复检，仅实例缺失/未绑定
才追加安全实例投影。远端 runtime 版本/协议不匹配明确为部署方升级并重启，客户端
不扫描工具、不加载 Skill、不请求提权、不把 Host 拒绝说成用户拒绝。

第十二次真实任务 `0d7bff0b-da2c-401a-a72f-00dea329a255` 在重启 Desktop 后验证修复生效。
任务明确选择“战斗开发 + 完全访问 + Codex GPT-5.6 Sol（高）”；首轮在 7 秒内回显
正确角色、P4/Meka Unity 官方 CLI ready 和 MCPR `0.0.7/0.0.6` blocked 后立即结束，rollout 为零工具
调用。用户再要求继续恢复后，第二轮只调用一次
`mcp_router.check_combat_environment`，再次确认版本错配并结束。两轮均没有 Skill 读取、
`ALL_TOOLS`、`list_tools`、通用实例控制面、Worker、业务探索、权限弹窗、拒绝误报或
`sandbox_permissions` 调用；本地 rollout 检查也未命中敏感 URL、Bearer 或 key。

### 6.35 2026-08-20 SAGA2 战斗能力核查改为模块优先

真实任务 `3ca8f77f-90f2-40d6-a29a-9828aaed4e60` 暴露了第 6.34 节状态机的判断缺口：Lead 在
没有读取 `skill-entry-model` 导出、模块资产或同类配置的情况下直接派发 MCPR Worker；Worker
因找不到一个覆盖完整需求的专用服务器函数而返回 `unsupported`，Host 随即把整组技能阻断。
这错误地把“被动不走主动 Timeline”解释成“被动模块不可执行”，也漏掉了现有模块组合已经覆盖
入口、周期、随机点、延迟、范围伤害和位置特效的证据。

战斗开发现在明确以 `skill-entry-model` 为默认逻辑实现面：Lead 必须先建立模块优先证据包，
按原子能力标记模块直接支持、模块组合支持、剩余服务器核查或未知；服务器 Worker 只核对剩余
窄缺口。新增 `[SAGA2_MODULE_FIRST]` 派发标记，Host 拒绝没有模块证据和原子能力矩阵的服务器
Worker 任务。方案审批卡新增 `moduleEvidence` 与 `capabilityMatrix` 字段，防止只凭“有/无完整函数”
通过审批。服务器报告只有在具体剩余原子语义缺失时才可标记 `unsupported`；模块组合已覆盖时应
标记 `supported`。本轮未修改服务器仓库、技能资产或协议。

> **时效（2026-09-22）**：本节是 2026-08-20 的当日事实。其中「方案审批卡新增
> `moduleEvidence` 与 `capabilityMatrix` 字段」「防只凭有/无完整函数通过审批」，以及后文
> 「**方案批准后**，未识别 Orca 变更……也不再落入普通复检后放行路径」所描述的方案审批机制，
> 已于 2026-09-22 **删除**（`[SAGA2_COMBAT_SOLUTION]` 包络契约与
> `evaluateCombatPlanReview` 一并消失，零生产调用方；见 **§6.53**）。
> `[SAGA2_MODULE_FIRST]` 派发标记、「服务器 Worker 只核对剩余窄缺口」、「未识别 Orca 变更、
> 批量/本地 Worker 和非只读 MCPRouter 调用永久拒绝」的语义**仍然成立**，它们不依赖方案审批。

最终交付审查又补齐三条 Host 边界。服务器 Worker 目标不再只校验 `mcpr:` 前缀：创建前必须
精确匹配当前 SAGA2 绑定、在线服务器实例并重新通过对应 Agent 的 capability hello；`send_to_worker`
只能复用当前 Lead 已在合格实例上记录过的 worker/session，未知或本地 Worker 直接拒绝。方案
批准后，未识别 Orca 变更、批量/本地 Worker 和非只读 MCPRouter 调用也不再落入普通复检后放行
路径。auto-bridge 回调新增 terminal status，只有 `done` 且实际投递 accepted 的 JSON 才能进入
`report-ready`；`error` 终态即使包含合法 JSON 也转入重试，临时投递失败则保留 pending 等待 Orca
重试。本轮仍未修改服务器仓库、数据库 schema、协议或插件权限。

### 6.36 2026-08-21 SAGA2 战斗环境门改为依赖级提示与工具时阻断

真实战斗任务表明，原 Host 把 P4、Meka Unity 官方 CLI、MCPR 三项聚合 `ready` 当作任务总开关：任一项
失败都会禁止 Skill、AGENTS、代码、表格、需求澄清和所有业务工具，导致与故障链路无关的工作
也无法推进。当时保留了启动实查和三项状态回显，并把 `ready=false` 改为只预警、不再结束回合
或冻结任务；2026-08-24 的远程项目自动确保收口继续移除了固定首轮回显，只保留 Host 内部实查。

Host 在任务运行态保存三条链路各自不含凭证的状态、原因与恢复动作。具体工具实际调用时才按
依赖裁决：受管本地写入和 P4 工具检查 P4，Unity 工具检查 Meka Unity 官方 CLI，服务器查询与远程 Worker
检查 MCPRouter。某条链路 blocked 时只拒绝该次调用，回执明确说明依赖、原因、解决方案及其它
独立工作仍可继续；其余 Skill、本地只读探索、需求澄清和状态为 ready 的工具不受影响。方案
审批、服务器 Worker 永久只读、MCPR 凭证脱敏和禁止 SSH/本地路径替代服务器证据等边界保持
不变。定向回归覆盖聚合预警不阻止读取、P4 故障不阻止 Unity、Meka Unity 官方 CLI 故障不阻止 MCPR、
MCPR 故障只在实际远程调用时返回对应恢复方案。

普通角色或缺少战斗 workflow 的任务调用 `check_combat_environment` 也不再返回
`SAGA2 combat workflow is not enabled` 错误：Host 返回未执行三项探针的 advisory，明确该结果
不代表任一依赖不可用且不冻结任务。真实依赖仍在 P4、Meka Unity 官方 CLI、MCPRouter 或 Worker 工具实际
使用时分别校验和拦截。

### 6.37 2026-08-21 MCPRouter 具体调用失败后的主动恢复

任务 `7c97e9a6-038e-49a1-a7c9-672ae58f1069` 证明只把聚合门改成预警仍不够：该任务实际是
`general-development`（`workflow=null`），P4 `info/status` 已成功，但
`list_project_remote_instances` 返回 `MCPRouter is not configured` 后，Agent 仍把服务器证据
缺失提升成整个客户端写入前置，只给方案草稿和笼统的“恢复或绑定 MCPRouter”，没有定位连接
入口、给出重试点或继续独立本地工作。因此该问题不能只在战斗 Host 门内修复。

当前 MCPRouter facade 新增不联网的本地连接状态投影和
`diagnose_mcp_router_connection`。远程实例、模板、项目工具、创建与绑定入口真实失败时，Main
自动把安全脱敏后的错误分类为未连接、认证失效、项目未绑定、Runtime 不兼容或暂不可用，返回只阻止当前
调用的结构化回执、已执行诊断、精确用户动作和原工具 `retryTool`。未连接与认证问题明确引导
“设置 → Meka 助理”，不会索取或回显凭证；Agent 继续不依赖 MCPR 的 P4、Unity、表格、澄清和
方案工作。通用开发 prompt、远程操作 Skill、P4 Skill 和战斗恢复 fragment 同步要求先做安全
诊断，只有登录、网络、客户端映射或部署方升级确实无法代办时才停在对应依赖边界。本轮未修改
服务器仓、协议、数据库 schema 或真实 P4/MCPRouter 状态。

任务 `971e5726-33c1-4671-848c-2c5831ade4dd` 进一步暴露恢复入口仍只存在于文字说明：产品已有
MCPRouter 登录框，但 Agent 的 Router facade 没有接线，用户只能看到 blocked。现在启动预检仍
保持无打扰预警；具体 Router 工具失败或显式 `check_combat_environment` 复检确认未配置/认证
失效时，Main 会聚焦可信 Cindy 主窗口并打开现有登录框；恢复诊断确认未配置时同样直接弹框，
避免 Agent 在诊断后再次只给手动设置说明。回执同步返回弹框结果和原工具重试点。
项目实例未绑定时不会误弹登录，而是返回 `MCPR_PROJECT_NOT_BOUND` 并继续实例列表、模板、创建与
绑定流程；Runtime 不兼容和网络故障仍分别要求部署升级或网络恢复。本改动不把凭证、URL、用户名
或 endpoint 暴露给 Agent/Renderer 新边界，也不在启动预检阶段抢焦点。

2026-08-24 实机进一步证明“成功发送打开事件”仍不是完整恢复：登录框虽能落到主壳，MCP 工具却
立即返回失败，Agent 在用户提交账号前结束本轮，登录成功也不会恢复原调用。现在 Main 为显式
Router 工具维护单个可等待登录请求，Renderer 在弹窗实际展示和取消时回传请求状态，连接或注册
成功则直接完成该请求；原始目录/文件/搜索工具随后在同一调用中继续实例发现、唯一模板创建、
项目绑定和真实读取。并发调用共用一次请求；取消、五分钟超时或主壳不可用才返回 fallback。
凭证仍只经过既有加密存储链，Renderer 回传不含账号、密码、Router 地址或令牌。定向测试覆盖
主壳/独立侧栏选择、展示确认、并发去重、取消、成功唤醒以及登录后继续创建和绑定；共享实例的
真实 Router 连接与服务器读取另做 Desktop 实机验证。

### 6.38 2026-08-21 Cindy 上游同步

在隔离 worktree 将 `origin/main@625a7d714f199cb6770b5d1f556bb1f0322e9fbb` 语义合并到
`meka/main@d17186e42b724791b212bc55437587ce84069c2e`。139 个 Git 冲突已清空；上游的
Agent/Provider、输入队列、Worker 权限、route owner、remote worktree、Composer、正式 profile
写保护、更新器 SemVer、插件 receipt/package review 和五语 UI 已接纳，同时保留 Meka 项目/
角色/正式事项、MCPRouter 远程目标、combat Host 门禁、插件独立 channel/ledger/SHA/staged
review、技能 provenance、`CindyMeka` 身份和旧数据只读迁移。

用户明确决定保留 Meka `cindy-protocol` submodule，gitlink 为
`35fe6bfca4f24046eba0a3ba2826a5079eb0cb8e`；不接入上游同名本地协议包，也未修改协议子仓或
服务端。数据库继续冻结 Meka `0082`-`0091`，上游新增 schema 与 guarded companion 追加为
`0092`-`0095`；`db:validate` 与 migration replay 8/8 通过。上游新增 `zh-TW` 后，Meka 独有键
已补齐台湾繁中投影，五语 8232 个 key 和术语门禁通过。详细能力审计、决定归属与验证见
[`2026-08-origin-main-to-meka-main.md`](./2026-08-origin-main-to-meka-main.md) §5.11。

远程 Agent 合并结果继续保留 Meka capability bundle、revision/thread register、MCP tunnel、
`CapabilityMcpRouter`、`mcp-shim` 与 `codex-bridge`，同时接纳上游 protocol v4、provider
routing 和远程环境准备；Worker 创建同时携带上游 `provider_id` 与 Meka execution target。
Claude 本地 runtime 恢复 native Skill plugin，远端只投影 Orca bridge MCP。Orca 自动报告只可
穿过 `active-turn` Retry，不能消费 Retry/error，`queue-head` recovery 继续严格阻塞。上游
Mobile session-switch loading、conversation-share footer 与 approved 尺寸契约也已完整恢复。
对应定向测试分别为 maker-cc-manager 120/120、lizi-mcps 18/18、maker-core 24/24、Orca 队列
294/294、Mobile 设计契约 10/10；Desktop、Mobile 及所有带脚本的受影响 package typecheck
结果以本期同步报告最终门禁记录为准。

合并后回审继续采用上游共享 session header/menu、archived-inclusive fork family、协同
disabled/retry 和 worktree fail-closed 行为；Meka 只保留角色 scope、MCPRouter-only 项目目标、
侧栏独立分组和草稿占位等明确投影。Login 已由运行时 edition selector 决定身份，不再保留旧的
build-region pill 消费断言。Windows 无文件 symlink 权限时，PI package-store 安全测试使用 hard
link 继续验证 TOCTOU identity replacement，不跳过安全覆盖；runner 真实锁测试也恢复上游的
测试专用分散端口范围，生产锁策略不变。

最终根 `pnpm test:unit` 完整通过，runner 454 项以及全部 required unit workspace 均 PASS；
`db:validate`、migration replay 8/8、五语/i18n 术语门禁、Desktop、Mobile 和四个受影响 bridge
package 的 typecheck 通过。末轮 Renderer/Main 定向回归 302 项通过、3 项平台 skip，PI
package-store security 66 项通过、3 项平台 skip。

Windows 隔离 profile 的真实 Electron 启动回审又发现三项仅在运行期可见的合并断链：未登录
xAI discovery 后台 Promise 未收口、Remote SSH pending-upgrade snapshot 早于 handler 注册、
以及 Meka 项目/角色/元数据/技能目录/正式流程五组 `localDb` preload bridge 遗漏。当前分别以
未登录 no-op + 后台异常边界、窗口创建前注册 Remote SSH IPC、恢复 Meka 父线 bridge 并增加
source contract 回归修复。再次完整重启得到 `DESKTOP_DEV_VERDICT=ready`，日志不再出现对应
FATAL、unhandled rejection、缺 handler 或 renderer crash；CDP 实测本地模式可见 Meka 助理、
SAGA2 和正式/普通对话入口，项目页成功读取内置 SAGA2，Light/Dark 1280x800 均无可见重叠或
renderer console error。

最终又以 `merge-base..origin/main` 的 3352 条变化路径做完整接纳审计：首次分类为 3055 条
原样接纳、212 条语义整合、85 条仍等于旧 Meka HEAD；补接 Settings 双栏导航与 Pi/catalog、
hook-control 非协议能力、`original-fs` 真实 `.asar` 迁移、开发 profile override 及 Forge 安全
实现并将 legacy migration demo 适配到当前技能快照 worker 后，最终 index 的可复现三树
比对为 3060 条上游等值、231 条同时不同于两父线的适配接纳、61 条 Meka 等值例外；该结果
取代处理过程中的中间计数。例外只包含 17 条冻结
migration 历史、36 条用户决定的 protocol submodule/本地包拓扑、6 条受缺失 wire 符号门控的
hook-control 路径、MCPRouter transport 不走 SSH preflight 的测试，以及 submodule 权威规则。

Forge 已采用上游受管根双向隔离、workdir/realpath、stable-parent scaffold、TOCTOU、Unix mode、
required node/icon 与 Manual 校验，同时保留 Meka 开发目录 `outputDir`、`reveal` 和
`channel: 'meka'`；对应 Forge/市场边界 78 项通过、2 项平台 skip。hook-control 已接入 replacement、
共享交互卡/TurnPresenter、provider 受理后提交 cursor、同 session 串行、lane-only 群历史、计划
对账、审批回退、Slack retry 与 Pi 命令，18 个文件 477 项通过。message operations、durable
request ledger 与 `turn.delivery` 因当前保留的 Meka protocol 未导出所需六个符号而未接入；
本轮没有修改协议子仓、服务端或在 Desktop 私造 wire adapter。

补接及 demo 修复后再次运行根 `pnpm test:unit`，runner 454 项（447 pass、7 skip）及全部 required workspace
均 PASS；串行全仓 typecheck 的 8 个带脚本 workspace、96 条 SQL（`0000..0095`）数据库验证、
migration replay 8/8、i18n 与术语门禁通过。i18n 的 851 条存量提示和术语表 6 处
`status=proposed` 命中均为非阻塞，本次同步没有新增违规。最终隔离 Electron 再次得到
`DESKTOP_DEV_VERDICT=ready`；Settings 通用、Meka 助理、插件、
Pi 扩展及主任务页在 1280×800 的 Dark/Light 下无可见重叠或 renderer error，Meka 助理、SAGA2、
正式流程与普通对话入口仍在。

发布与升级补充验收：Meka 发布身份/写入门 50 项、插件与技能平行投影 116 项通过。隔离
`pnpm demo:legacy-migration` 发现并修复 CLI 未接入正式技能快照 worker 而产生的假阴性，现由
同一 `ghostSnapshotWorkerProcess` 处理器执行并硬断言；市场插件、用户停用插件和带技能插件
均无感迁移，技能快照可验证，一次性门与回滚目录不变性成立。Windows x64 版本无关
`CindyMeka` 本地产物在 8 GB Node heap 下构建成功，标准 packaged smoke 与 plugin-storage
smoke 均通过 schema 95 和 owner-scoped 插件存储检查；未签名开发包不替代正式签名验收。

2026-08-22 又以真实旧 `xdmaker-meka` 为只读来源、系统临时目录为目标完成数据副本升级：
生产 SQLite online backup 合入 WAL 后，以精确旧 user ID 运行正式首登迁移，再连续执行 8 条
migration 到 schema 95。`quick_check=ok`；迁移前后 118 个任务、1848 条消息、2 个 Meka 项目、
7 个角色、109 个 Meka 工作区任务和 15 个正式流程任务计数一致；非敏感设置与角色文件迁移
成功，smoke DB 排除成立。验证未读取或输出消息、凭证、邮箱或身份锚内容，未写真实旧目录，
临时副本已删除。该结果关闭数据兼容验证门；旧安装包到正式签名新包的原地升级仍保留为发布
验收项。

2026-08-22 完成性复审确认重新 fetch 后 `origin/main` 仍等于本次 `MERGE_HEAD`；三树重新复算
的 3352 条路径仍为 3060 条原样接纳、231 条适配接纳和 61 条已分类 Meka 例外。插件/技能
直接覆盖复测 131/131、发布与跨平台打包契约复测 66/66 通过；Windows ASAR 身份、updater、
标准及 plugin-storage packaged smoke 均再次通过。最后一次隔离 Desktop 启动返回
`DESKTOP_DEV_VERDICT=ready`，CDP 主窗口保持 1280×800 无横向溢出，并同时显示 Meka、插件、
SAGA2、正式流程和普通对话入口；启动日志无致命、未处理拒绝、缺 handler、renderer crash
或数据库 migration 错误。

本轮同步已合并到本地 `meka/main`，合并提交为
`7eb9757ea61803a9c7c72c39e750681c35c68a8b`。2026-08-24 在该提交上以共享现有
`%APPDATA%\CindyMeka` profile 执行 `pnpm restart:desktop:remote --wait-ready`，
`desktop:whoami` 为 `MATCH`、`DESKTOP_DEV_VERDICT=ready`；只读数据库核验为
`migration_meta.schema_version=95`、0092-0095 全部在 `migration_history`，原有 6 个任务和
782 条消息仍可读取，证明共享数据目录迁移已实际生效。macOS 尚未实测；插件基座改动仍需
指定放行人明确 `Approve`，满足前不得声称已完成插件基座交付。

### 6.39 2026-08-24 MCPRouter 远程参考接口与跨仓版本收口

真实任务反复询问“你能访问服务器吗”时，原链路把远程项目读取错误升级为 Orca Worker，或在
MCPRouter 未登录时先结束 Agent 回复；上游同步还把 Cindy cc-manager 升到
`0.0.9/protocol 4`，而 MCPRouter 生产 bundle 仍是 `0.0.7/protocol 3`。此前同步报告用
“协商版本 `>=3`”描述通过条件也不准确：可部署条件始终是 manager/protocol 精确 pin。

当前平台基线由 Host 动态注入普通 Meka 任务，不受项目和角色能力选择影响。Desktop 新增
`list_remote_directory`、`read_remote_file`、`search_remote_files` 一方工具；每次调用内部自动
恢复登录、复用或创建实例并绑定当前项目，模型不接收实例 ID。MCPRouter 对应新增
`git.tree`、`git.read`、`git.search`，固定读取 Git `HEAD` 快照并返回 commit SHA，不暴露未提交、
未跟踪或二进制内容。用户问能否访问服务器时直接列根目录，成功路径不再先发连接/绑定提示，
也不创建 Worker；只有明确需要远端命令、持续上下文、独立可见历史或异步回传时才升级 Orca。

首次生产实测发现 Desktop 曾错误地通过通用 `/mcp/:clientKey` 的 `tools/list` 查找上述三条
route，因而即使 Router 已注册 capability 也恒定返回 `MCPRouter tool is not available:
git.tree`。当前实现改为走 session-authenticated `POST /api/plugin-capabilities/call`，使用
`selected-instance` scope，并在 Router 请求前再次校验实例属于当前项目绑定。通用 MCP 工具
仍走 `/mcp`，两类能力不共享发现清单。`ROUTE_NOT_FOUND` 现在稳定映射为
`MCPR_CAPABILITY_NOT_DEPLOYED`，只提示更新并重启 MCPRouter 服务，不再误导用户检查网络、
Cindy 设置或 SSH。

登录弹窗由主壳展示后保持原工具等待，登录成功继续原调用；自动恢复失败才返回最小
`fallbackUserAction`。`create_worker` 在没有 active team 时由 Host 自动启动 team，远端 preflight
或创建失败会回滚该自动 team，不再向用户暴露 `no active team for this lead`。MCPRouter 的
构建脚本、daemon 启动探针和 tunnel smoke 现统一到 `0.0.9/protocol 4`，完整构建先静态核对
三处 pin，再对指定 `CINDY_SRC` 构建出的 bundle 执行真实版本探针；发布后仍必须部署新镜像并
重启 runtime。真实构建还发现上游 v4 合并时丢失了 daemon 将
`CC_MGR_CLAUDE_BIN` 传给 SDK `pathToClaudeCodeExecutable` 的接线；当前恢复该 daemon-owned
覆盖，避免远端误用镜像内不存在的默认 Claude CLI。服务端发布由维护者手工执行，本轮 Agent
不 push、不部署。

验证：maker-cc-manager 120/120、Desktop 远程能力/登录/Orca 定向 131/131、MCPRouter
capability 16/16、remote runtime Git 13/13 通过；Desktop、maker-cc-manager 与 MCPRouter
server/runtime typecheck 通过。MCPRouter 从当前 Cindy 源码真实构建 bundle 成功，tunnel smoke
确认 `0.0.9/protocol 4`、远程 Skill 读取和 Codex app-server 初始化；Windows 隔离 Desktop
启动得到 `DESKTOP_DEV_VERDICT=ready`。

新 Router 镜像部署后又以共享正式 `%APPDATA%\\CindyMeka` profile 完成两轮真实任务。任务
`2e2a0724-4591-42d5-b599-e84d2085736e` 虽回复可访问，但 rollout 只调用准备/绑定探测，没有读取
仓库，按验收规则判定为假成功；随后从 Agent 可见工具中删除独立准备探测，保留三条读取工具
内部的自动恢复、实例复用/创建和绑定。最终任务
`87724f03-4603-4df4-8f57-bf9d9af44659` 的 rollout 真实调用
`list_remote_directory=1`、`read_remote_file=1`、`search_remote_files=1`，准备探测和 Worker 均为
0；根目录列出 `cmd`、`internal`、`pkg`、`proto`、`tests` 等条目，`AGENTS.md` 第一行为
`# AGENTS`，固定字符串 `package main` 返回 3 条结果。三次调用均返回仓库 HEAD
`565cc7ab89d088d48f5c0777e129804b04d0f716`，回复未提示 SSH、设置、手工连接或 Worker。
由此关闭“你能访问服务器吗”的生产端到端验收项；后续变更仍必须以真实任务 rollout 为证，
不得以准备状态、UI 回显或单元测试替代。

### 6.40 2026-08-25 MCPRouter 会话 lazy create 路由回归

真实新建任务选择 MCPRouter 远程项目后，Claude 首次发送返回
`LAZY_CREATE_FAILED: remote ssh host not ready: mcpr:<id>`。上游同步后的 IPC preflight 仍能
正确识别 `mcpr:`，但 maker-host 的最终 Claude query factory 已丢失 MCPRouter 分支，直接把
逻辑实例身份查询 SSH pool；同批结果还覆盖了 `cc-manager-client` 的 byte-stream transport、
Codex MCPRouter transport、远端 Gateway 凭证模式和 capability thread 路由接线。

当前恢复发生在 Cindy 客户端仓，不修改 MCPRouter 服务端、`cindy-protocol`、数据库或用户数据。
Claude 在任何 SSH 查询前打开账号隧道，复用同一 cc-manager 协议并保留 approval、原生 MCP
投影、OAuth refresh 与 protocol 4 subagent model access；Codex 同样先分流到 app-server
tunnel，并继续只使用 Cindy AI Gateway key 和远端 capability thread registration。普通 SSH
仍走原连接池、代理与 daemon 安装链路。Desktop MCPRouter 定向回归共 6 个文件、46 项通过，
maker-core 远端凭证回归 2 项通过，`desktop` 与 `@cindy/maker-core` typecheck 均通过；提交前
完整 `pnpm test:unit` 全部通过，其中 Desktop 与 maker-core unit workspace 分别耗时约
243 秒和 144 秒。

Codex 修复后的实机链路也已单独复验：相同 MCPRouter 实例、Gateway key、
`codex/gpt-5.6-sol` 与 Linux Codex 0.145.0 下，app-server tunnel 的最小请求、
`lizi_capabilities`（`list_skills` / `read_skill`）、canonical dynamic tool 以及生产
`Full access` thread/turn 配置均成功完成。此前两个任务在同一时间窗同时出现的
`/v1/responses` stream disconnect 随后无法复现，归为 Gateway/网络瞬时故障，不扩大本次合并
回归的代码范围，也不修改 MCPRouter 服务端或远端 runtime pin。

### 6.41 2026-08-25 MCPRouter 本地服务器入口路径稳定化

Windows 防火墙按可执行文件路径识别应用；本地服务器之前从每次 `prepare` 生成的随机运行目录
启动，同一实例的新构建因此可能再次触发防火墙弹窗。本次仅在 Desktop Main 的
`LocalServerSupervisor` 中将每个声明的服务器入口复制到
`userData/local-server-binaries/<instanceId>/<programId>/...` 的稳定路径后启动，运行目录、
工作目录、配置适配器、端口监听和 MCPRouter 插件协议均保持不变。稳定副本在新构建准备时刷新，
不增加防火墙规则写入、管理员权限或插件授权；首次允许该稳定路径及对应网络配置后，后续构建
不会因为随机 exe 路径变化而重复触发同一确认。定向回归覆盖不同构建任务复用同一稳定入口路径；
真实 Windows 防火墙首次确认仍需在 Electron 环境手测。

### 6.42 2026-08-26 Meka 市场真实包复核桥接修复

Meka 市场安装已经下载到 100% 但回到“安装”图标且没有错误时，日志会出现
`market package requires permission review`。根因是 Meka 专用安装 IPC 没有把真实包权限复核
请求接入共享的 Main ↔ Renderer bridge；服务层在没有 reviewer 的情况下会按设计返回
`{ cancelled: true }`，Renderer 因而把它显示成普通取消。该路径不代表下载失败，也不代表
S3 或平台二进制不兼容。

现已与 Cindy 市场安装保持同一行为：Meka 安装登记发起窗口的销毁／导航清理，并把真实包
复核请求投递到现有 `PluginMarketPermissionReviewHost`；用户确认后服务层继续绑定实际包
SHA-256 的提交，用户取消时才返回取消结果。Meka Renderer 原有的权限复核与二次安装流程、
`approvedPackageSha256`、owner/session 防漂移约束均保持不变。回归测试锁定 Meka IPC 不得
遗漏复核 bridge；最终验收需在 Windows 与 macOS 各安装一次，并确认 100% 后出现权限复核或
明确错误，不能静默回到安装按钮。

## 10. 后续继续迁移时的硬性注意事项

### 9.1 `origin/main` → `meka/main` 同步报告

2026-08-21 的最新上游同步、冲突逐项说明、用户决策归属和本次验证状态见
[`docs/migrations/2026-08-origin-main-to-meka-main.md`](./2026-08-origin-main-to-meka-main.md)。
该报告的当前结论优先于本文较早阶段记录的“全量门禁通过”描述：本次同步已完成文件级
冲突收敛并修复合并结构断裂；首次并发门禁中的浏览器 prompt 扫描测试出现资源时延超时，
单测单跑、官方串行复跑及随后默认并发门禁复跑均已通过，因此代码测试门禁已达到通过状态。
真实 Windows Electron、Light/Dark 与真实旧数据临时副本升级已按 6.36 及本节记录完成；当前
交付前置条件为命中插件基座路径的改动必须取得指定放行人的明确 `Approve`，另需在 macOS
完成平台验收。在这些条件满足前不得声称已达到可合并状态。

1. 不直接 merge `xdmaker/meka/main`。
2. 不以“文件有差异”为迁移理由，必须说明 Meka 产品意图。
3. 不恢复服务端代码。
4. 不复制旧协议实现覆盖 Cindy 当前协议/子仓库。
5. 不把 S1 能力包当成“插件目录复制”处理；它涉及 prompt、tool/MCP、权限、快照和恢复。
6. 不改已发布 migration；当前 `0080`–`0091` 视为冻结历史，只能从 `0092` 以后追加。
7. 不用开发版未 canonical migration 直接写共享 userData。
8. 不把 Desktop 安装身份和 device-link wire protocol 再次耦合。
9. 不把 Windows/macOS 证书、Token、密码或授权文件写入仓库。
10. 不因 UI 来自 Meka 就保留旧视觉；进入 Cindy 后必须遵循 `DESIGN.md` 和五语言要求。
11. 不因 Meka 新需求删除、移动或替换 Cindy 页面原有内容；优先在现有同语义布局中增量接入。
12. 新增 Meka IPC、文件落盘、凭证、远程工具或协议字段时，先核对对应 dev rules。
13. 每次手测反馈修复后同步更新本文的状态、风险和验收结果。

## 11. 维护方式

### 11.1 2026-09-01 SAGA2 战斗技能配置角色增强

战斗开发角色新增内置 `combat-skill-configuration` Skill，并在角色 prompt 中明确四阶段
配置闭环：理解客户端/服务器模块消费者，集中澄清并提交机器可校验方案，生成并通过老版模块
编辑器导入 `skill_entry_model_editor.json`，再用老版导出 round-trip、客户端消费者和
MCPRouter 绑定服务器 HEAD 逐字段验证。该 Skill 不复制 Unity 项目模块类型字典，也不授权
服务器写入；字段、目标类型和执行语义继续以 `editor-skill-editor-module` 与服务器代码为准。
当前闭环不使用其它编辑器、旧 Unity 桥接或未登记的模块查询接口，也不进入游戏、Play Mode
或启动服务器；静态证据不足时必须按 `[SAGA2_COMBAT_CONFIG_RESULT]` 记录未验证项。

### 11.3 2026-09-01 黑盒验收发现：明确实施请求被错误挡在方案审批

基于截图对应的真实 SAGA2 会话发送了明确的 1010 增量配置请求。角色已成功使用 Meka Unity
官方 CLI 和服务器只读能力完成取证，但在首次写入前错误地要求“变更确认单/方案审批”，导致
流程停在对话而没有执行。根因是角色 prompt 和 Host `combatWorkflowPolicy` 同时把结构化方案
审批当作用户二次授权；这与“Cindy 完成真实工作、用户明确要求即可执行”的产品目标冲突。

现已增加本地战斗角色专用 `mekaCombatExecutionMode=autonomous-user-request`：用户明确要求
实施时直接进入执行阶段，方案回执仍保留为内部审计检查点。服务器 Worker 不继承该标记，普通
角色和未带该运行时标记的战斗策略测试仍要求显式方案审批。Host 仍强制 P4、服务器只读、范围
边界、禁止手改 JSON/.asset，并保持 Meka Unity 官方 Unity CLI 唯一路由。定向回归为 43/43
通过；已补充已解析会话的 resume 路径：只要既有 vendorOptions 标记
`mekaWorkflow=saga2-combat-development-v1`，恢复时也会幂等注入执行授权并设置
`mekaCombatExecutionMode`，不会因 lazy resume 再次落回方案审批门。真实会话复测需在 Desktop
重启后继续观察是否进入 P4 与 Unity CLI 写入阶段。

> **时效（2026-09-22）**：本段是 2026-09-01 的当日事实。其中「方案回执仍保留为内部审计检查点」
> 「普通角色和未带该运行时标记的战斗策略测试仍要求显式方案审批」「不会再次落回方案审批门」
> 所引用的方案审批机制已于 2026-09-22 **彻底删除**：`evaluateCombatPlanReview` /
> `markCombatPlanApproved` 与写操作前的方案审批 deny 分支都不复存在（零生产调用方，且那条
> deny 因 `mekaCombatExecutionMode` 被强制写而**不可达**；见 **§6.53**）。
> 本段记录的执行授权结论（`mekaCombatExecutionMode=autonomous-user-request` 在新建与 resume
> 两条路径上都注入）**仍然成立**，且正是它让那条 deny 不可达。

### 11.2 2026-09-01 SAGA2 战斗开发草稿真实探查

已在隔离 Desktop 进程中基于用户截图对应的 SAGA2 普通 Meka 草稿实际创建并运行“战斗开发”
任务；启动输出为 `DESKTOP_DEV_VERDICT=ready`，并通过 Desktop IPC 配置了
`C:\Workspace\saga2\saga2_project` P4 根目录。真实任务未修改文件、未导入 JSON、未创建
Worker。`mcp_router.check_combat_environment` 返回 P4 `ready`、Meka Unity 官方 CLI `blocked`
（健康检查 `fetch failed`）、MCPRouter 初始绑定数为 0；随后仍按降级探索契约调用了远端只读
读取。MCPRouter 的 `list_remote_directory`、`read_remote_file(AGENTS.md)`、
`search_remote_files` 和 `read_remote_file(internal/data/skill_entry_model.go)` 均成功，
返回远端服务器 HEAD `3cf1064f1ddfe1d9960d913b3fbeef4d398b528d`，并确认 EntryModel 字段、
`time` 长度校验和四类 `skill_entry_model_*.json` 加载契约。旧模块查询接口的实际尝试未成功，
不能把本地静态扫描当作 Unity 运行时证据。该结果证明角色绑定和 MCPRouter 只读降级路径已在
真实会话中生效，但当时 Meka Unity 官方 CLI 服务恢复、目标技能 ID 确认、JSON 导入、客户端
运行和服务器逐字段联调仍未完成。

### 11.4 2026-09-01 SAGA2 1010 技能真实导入闭环

已在用户常驻的 SAGA2 Unity Editor（PID 32192，工程 `saga2_unity`）上通过 Meka Unity
官方 CLI 完成老版模块编辑器 JSON 导入、资产回读和正式服务器 JSON 导出。1010 当前正式图为
`101011 -> 101015(20007 冲刺时) -> 101016(30003 前方有目标吗) -> 101017(10701 嘲讽目标)`，
原有 `101012/101013/101014` 伤害序列保留；正式导出包含 7 个节点，`time/target/data/next/trigger/`
`elseTrig/is_clear_model` 与导入 JSON 逐字段一致。20007 采用服务器确认的永久监听
`time=[-1,-1,0,0]`，嘲讽采用 3000ms，未伪造自动清理位。

真实导入同时发现并修复老版协议桥的两个生命周期缺陷：`RemoveTransition`/`DestroySubAsset` 后重复
调用 Unity Undo 会抛出已销毁对象异常；导入成功后隐式 `ModuleEditorAPI.Open` 会重载常驻窗口并造成
节点 ID 漂移、数据回退。现在导入不再打开或重启 Unity，窗口只由用户保持常驻，导出命令直接读取
当前资产。定向 Desktop 策略测试 28/28、Desktop typecheck 已通过；当前验收以客户端消费者、
老版 JSON round-trip 和服务器静态权威语义为准，不要求进入游戏或 Play Mode。

### 11.5 2026-09-01 Meka Unity 常驻进程公共门禁

真实会话复测发现 Unity 已由用户保持常驻时，普通 Meka 会话仍可能经公共 `ghost_call` 入口发起
`meka-unity/unity_execute(action=open)`，导致 Unity 弹出“项目已有进程”提示。此前仅有战斗工作流
门禁和插件运行时的 status 复用，覆盖面不完整。现已在 `apps/desktop/src/main/mcp-integrations/ghost.ts`
的总机入口统一拒绝该请求，返回 `UNITY_EDITOR_OPEN_FORBIDDEN`，且在 setup、附件交接、卡片登记和
插件派发前短路；`meka-unity/main.js` 与 Worker 的 status 后复用/失效 fail-closed 保护继续保留。
回归测试覆盖非战斗会话，验证 `ensureReady`、派发器均不被触碰。真实验证要求保持 Unity 进程不动，
仅重启 Cindy 并通过官方 Unity CLI `status` 和普通 `ghost_call` 检查调用前后进程数不变。

### 11.6 2026-09-02 战斗任务技能 ID 绑定

真实 Cindy 回放中，用户明确要求检查技能 1019，Agent 已从老版模块编辑器导出正确的 1019
节点，却在服务器核查前又读取了 `skill_entry_model_1010_static.json`。这证明仅靠角色提示要求
“原样记录 ID”不能防止旧样例或相似技能污染当前证据。

战斗任务现在由 Host 从用户当前消息中提取明确标注的正整数技能 ID，并保存为任务运行时目标；
伤害、时长、次数等普通数字不会被猜作 ID，缺少 ID、别名 ID 或多个 ID 时仍由 Agent 用业务
语言向用户确认。所有显式技能文件、老版模块导入/导出参数、服务器 Worker 任务和结构化方案
必须与该目标一致，否则在执行前拒绝；老版模块命令不允许依赖 Unity 当前选中项。该门禁只在
SAGA2 战斗角色生效，不减少通用工具接口，也不改变服务器 Worker 的永久只读边界。

目标绑定同时覆盖在线续聊：首轮缺少 ID 时可以只追问，用户下一条消息补充唯一 ID 后，Main 在
该消息进入模型前按数据库项目/角色身份更新当前 Session 的 `vendorOptions`，Codex MCP thread
context 随即重注册。缺少新 ID 的普通续聊保留原目标，多个 ID 清空唯一目标并进入歧义态；非
SAGA2 战斗任务不更新该状态。用户不需要为了补 ID 重开任务或重复完整业务需求。

### 11.7 2026-09-02 公共 Ghost 战斗门禁

真实战斗任务表明，Codex 会优先使用公共 `cindy.ghost_call` 调用 Meka Unity；仅在直连
`meka-runtime-mcp` 代理执行战斗策略会留下旁路，使已绑定技能 `1019` 的任务仍能导出 `1010`，
也能发出缺少 JSON 路径或把临时产物写到共享导出目录的老版模块命令。

Cindy 现在在公共 Ghost 分发的任何插件 setup、文件交接与派发副作用之前，使用当前任务的
`sessionId`、`workingDir`、`remoteHostId` 和实时 `vendorOptions` 执行同一
`combatWorkflowPolicy`。该门只对 SAGA2 战斗 workflow 激活，拒绝结果使用独立错误码；通用
角色和其它插件保持原有能力与兼容性。

### 11.8 2026-09-02 技能 ID 续聊与服务器证据闭环

真实 Cindy 任务 `759f1d70-1471-4c11-a479-80bd3bb2a5c5` 复测了策划自然表达“技能 ID 就是
1019，继续完成刚才的修改”。原解析器只接受“是/为/冒号”，导致 Host 连续返回“缺少明确技能
ID”；现已在消息进入模型前识别“就是”，并真实观察到 Main 日志记录 `state=confirmed`、
`targetSkillId=1019`。同轮 Meka Unity 官方 CLI 复用常驻 Unity PID 86752，成功执行 status 与
`legacy_module_export_json`，没有调用 `open`、没有重启 Unity，也没有进入 Play Mode。

该轮同时暴露新的质量缺口：Agent 从老版编辑器导出到 4 个正确节点后，只读取本地客户端代码和
历史参考 JSON，没有访问当前远端服务器 HEAD，却在最终结果中宣称
`serverCompatibility: supported` 和 `remainingRisks: none`。现在战斗任务新建/恢复时把服务器
能力状态初始化为 `unchecked`；当前技能导出和本地只读取证仍可进行，但 P4 写入、资产创建、老版
JSON 导入和方案通过都要求先派发只读 MCPR 服务器 Worker、由 auto-bridge 回传，并用
`validate_server_capability_report` 得到 Host 验证的 `supported`。Skill 不再把历史上的
`dataFunRoleAtk=4` / `[4,p,1]` 当作免检事实，只作为当前远端 HEAD 的核查候选。最终 supported
结论必须附本轮远端 SHA 和代码证据；否则按 uncertain 收口，不得声称无风险。

### 11.9 2026-09-02 服务器报告受信时序与证据预算

真实 Cindy 任务 `fba732e3-7d02-4c3c-97df-66d754da3d5a` 已验证无技能 ID 时只追问且不调用
工具，用户补充技能 ID `1019` 后也能正确绑定并从常驻 Unity 导出当前模块图。但服务器 Worker
的 auto-bridge 已把完整报告投递给 Lead，`validate_server_capability_report` 仍返回“没有可信
报告”。根因是 Host 在跨任务发送调用返回后才登记报告；该调用可能等待 Lead 本轮结束，导致
Lead 在同一轮先执行校验。现在报告在目标任务真正接受消息的回调中登记，确保模型看到消息前
已经进入 `report-ready`；若接受动作随后回滚，只回滚身份和内容完全匹配的本次回执。

同轮 Worker 被任务文字限制为“一次搜索 + 一次读取”，只确认了 `dataFunRoleAtk=4`，未读到目标
选择、伤害尾字段和时间解析消费者，因而输出不必要的 `uncertain`。Host 仍保留每个服务器 Worker
最多 6 次只读调用的硬上限，但角色提示改为在该预算内覆盖当前原子能力矩阵的全部直接消费者，
不再用人为的一查一读上限牺牲结论质量。真实复测仍需重启 Cindy 后重新派发 1019 核查，确认
报告一次校验成功，并在 `supported` 时继续老版编辑器静态回读闭环。

目标技能 ID 是所有生成、修改、检查和最终报告的唯一绑定值。此前允许导出一个参考技能的窄例外
已取消：参考技能、第二个 ID 和 reference marker 都会被拒绝，模块组合判断只使用当前目标导出、
最窄客户端消费者及当前服务器 HEAD。

> **时效注记（2026-09-22，见 §6.56）**：本节最后这条「一个任务只允许一个目标技能 ID」的裁决
> **已被两请求类契约取代**，不再是当前产品规则。取代后的事实：`single-skill` 仍是单目标且仍
> 禁止参考技能 / 第二个 ID / reference marker；**新增的 `table-scope` 类允许一个由配置表或规则
> 决定的目标集合**（`mekaCombatScopeSkillIds`，用户确认后逐目标执行），它既不适用「只允许一个
> ID」，也不允许把范围降维成单个技能。**同一条注记也适用于本节那句「Host 仍保留每个服务器
> Worker 最多 6 次只读调用的硬上限」**：该硬上限已随整套证据预算删除，现行事实是只读调用次数
> **不设上限**、由定性纪律约束。本节正文保留为 2026-09-02 当日事实。

### 11.10 2026-09-02 战斗角色输入与证据链收敛

生成、修改和检查战斗技能现在统一要求用户在当前任务中明确提供一个正整数技能 ID；缺少 ID
时运行契约要求零项目工具调用，Agent 只追问 ID，不读取客户端、模块、服务器或历史配置；MCP
和公共 Ghost、Orca 直接工具、普通 Shell 调用均由 Host 在执行前按同一战斗策略兜底拒绝。
战斗角色的原生 Skill 选择收敛为单个 `combat-skill-configuration` 总控 Skill，旧快照中的
`saga2-overview`、P4、Orca、远程操作、服务器参考、EntryModel 等辅助 Skill 和模块编辑器元数据
选择只在内存中移除，项目文件不被后台改写；P4、MCPRouter、Orca、Meka Unity 官方 CLI 及其它
通用工具接口仍完整暴露。

真实任务 `865a9eb0-999c-4fe4-a012-b6a8a4f2ff7f` 已验证无 ID 时约 4.3 秒只返回 ID 追问且零工具
调用，补充 ID `1020` 后正确绑定并把不存在的目标识别为新技能；服务器 Worker 在当前 HEAD
`cc8e05f66dcd45899e3ee289f1e30b787f152b5c` 返回 `uncertain` 后没有写入资产。该轮也暴露派发正文
边界空白/换行可能令 Host 结算无法命中、Agent 自行猜错 Unity 路径，以及 6 次 Worker 预算先读
通用文件而未命中具体消费者。当前状态机对派发正文统一规范换行与边界空白，Host 从真实任务
`workingDir` 注入 `projectRoot`/`unityClientRoot`，Worker 默认按“AGENTS、HEAD、全部具体符号一次
聚合搜索、最多三份直接消费者”取证。后续真实回放必须继续验证首次 auto-bridge 校验、路径零
试错和单 Skill 加载；Unity 常驻进程不得重启。

### 11.11 2026-09-02 战斗技能 ID 与首证据硬化

无 ID 回应收敛为唯一业务句“请提供要生成、修改或检查的正整数技能 ID。”，避免漏掉检查场景
或附加面向非技术策划无价值的实现说明。ID 确认后先校验常驻 Unity CLI，第一条内容证据必须是
目标技能的老版编辑器导出；只有该结构化回执可以判定资产不存在。历史导出、共享服务器 JSON、
文件搜索和当前选中项均不能替代。

总控 Skill 不再引导读取 `saga2_unity/.agents/skills` 的模块、Timeline 或 Effect 辅助 Skill；Host
同时拒绝战斗任务读取任何其它 `SKILL.md`，避免只靠提示词约束。战斗服务器核查 Team 固定以
`auto` 权限启动，`start_team` 即使收到 `bypassPermissions` 也在 workflow 边界收敛为 `auto`，
不触发 Full access 确认；通用工具与其它角色的权限偏好保持完整。回归覆盖精确项目 Skill 读取和
战斗 `start_team` 权限降级；生产接线完成后必须用全新 Cindy 战斗任务复测。

### 11.12 2026-09-02 战斗目标首证据 Host 门禁

真实 Cindy 任务 `83e6a6a6-fdd5-4be0-aa42-105132d5ad9e` 首轮使用纯业务需求且不含 ID，约
4.2 秒后只返回“请提供要生成、修改或检查的正整数技能 ID。”，工具调用数为 0。第二轮补充
`技能 ID 是 1020，请生成` 后，Agent 正确加载唯一的
`combat-skill-configuration` 快照、复用常驻 Unity、通过老版编辑器结构化确认 1020 资产不存在；
但在正确调用前仍执行了 `get_workspace_info`、环境重复复检和两个 `ghost_info`，导出后又枚举
`AGENTS.md`、资产目录，读取共享 `skill_entry_model_editor.json` 与 `ModuleV2`，并自行选择
2012 作为参考。这些调用没有修改资产，但使证据来源和流程质量不达标。

战斗 Host 现新增 MCP/公共 Ghost 目标首证据状态：目标导出尝试前只放行总控 Skill、
`unity_inspect(action=status)` 和带绑定 ID、绝对临时路径的
`legacy_module_export_json`。战斗 workflow 在 MCP/公共 Ghost 路径永久拒绝上述工作区、插件和工具
发现及 ready 状态下的重复环境复检；内容寻址 Skill 快照也只允许战斗总控入口。Shell 侧的
`AGENTS.md` 枚举、开发中编辑器目录和共享 JSON 排除目前仍由 prompt/权限契约约束，不能宣称已有
Host 生产硬拦截。通用工具没有删除，普通角色行为不变；Cindy 全仓不再保留旧 Unity 接入术语，
当前连接语义只保留 Meka Unity 官方 CLI。Host 策略定向测试 39/39 通过，仍需重载 Cindy 后用
新任务验证真实调用链。

### 11.13 2026-09-02 战斗总控 Skill 正文注入

后续真实任务确认，Cindy 虽已挂载只含 `combat-skill-configuration` 的原生 Skill 快照，但模型
启动时只得到目录项，没有得到正文；角色提示同时声称正文“已注入”并禁止读取 `SKILL.md`，形成
自相矛盾的契约。Codex 最终尝试的完整读取命令又省略 `-Raw`，而 Host 只接受带 `-Raw` 的形态，
导致正确的总控入口也被中断。

战斗任务现在从自身冻结快照中提取唯一总控 Skill 正文，以
`[SAGA2_COMBAT_CONTROLLER_SKILL]` 可信段直接注入新建和恢复消息。原生 Skill 挂载和 Cindy
通用工具集合不变；Agent 无需调用 `get_workspace_info`、`ghost_info` 或 Skill 发现接口即可获得
status、目标导出和后续静态闭环顺序。兼容白名单同时接受唯一快照入口的完整
`Get-Content '<path>'` 与 `Get-Content -Raw '<path>'`，继续拒绝 `-First`、管道、命令串联、
通配符、路径穿越和其它 Skill。追问 ID 后，用户只回复一个正整数也能直接绑定；业务描述中的
其它未标注数字仍不会被猜作技能 ID。定向回归为战斗 Host `42/42`、Meka 运行时注入 `25/25`、
maker-core Codex `493/493`；完整重建后的全新 Cindy 对话仍需验证。

> **时效注记（2026-09-22，见 §6.56）**：本节标题与「正文…直接注入」是 2026-09-02 当日事实。
> 2026-09-18 起注入载体已改为**只注入冻结快照里 `SKILL.md` 的绝对路径 + 必须先完整读完**
> （上游 argv 预算守卫拒绝大正文内联，见 §6.43 与
> [`2026-09-18-origin-main-to-meka-main.md`](./2026-09-18-origin-main-to-meka-main.md) §7.8.3），
> **正文不再内联**。本节正文保留为当日事实。

### 11.14 2026-09-03 战斗客户端权威文件读取兼容

全新 Cindy 战斗任务 `83c727a6-72bf-4fbc-9fa5-7e5ae048a3e6` 已再次验证：首轮纯业务需求且
没有技能 ID 时，Agent 只返回固定 ID 追问且工具调用为零；用户下一条只回复 `1021` 后即可
绑定目标，并严格按 `unity_inspect(status)`、目标 `legacy_module_export_json` 的顺序复用常驻
Unity PID 86752，未调用 `open`。目标资产不存在后，Agent 成功完整读取了
`saga2_unity/AGENTS.md`，但读取 Host 注入的 `SkillModuleProtocolCodec.cs` 时使用 Windows
Codex Code Mode 的 `Get-Content -LiteralPath '<file>'`；命令审批事件中的路径保留了 JavaScript
字符串的重复反斜杠，而旧协议文件白名单没有像 `AGENTS.md` 白名单一样先规范化分隔符，导致
第二层审批误拒并终止任务。

战斗 Shell 门禁现只对这一个权威协议文件补齐重复反斜杠规范化、后置 `-Raw` 及
`pwsh -Command` 包装兼容；路径、完整读取和无副作用约束不变，管道、命令串联、重定向、通配符
和其它文件继续拒绝。定向测试覆盖实际双反斜杠包装命令形态；真实对话必须在 Desktop 重启后从
新任务继续验证服务器 Worker、P4、老版导入和 round-trip，不能把本次读取修复提前记为配置闭环
完成。

### 11.15 2026-09-03 战斗客户端证据到服务器 Worker 的阶段交接

修复协议文件读取后，全新任务 `b52af5ba-5863-4822-af44-c833556ea2fc` 已真实通过
`unity_inspect(status)`、目标 `legacy_module_export_json`、`saga2_unity/AGENTS.md` 和
`SkillModuleProtocolCodec.cs`；常驻 Unity 仍为 PID 86752，且没有 `open`、V2、共享 JSON 或根
目录搜索。协议读取后，Agent 又试图在整个 `Assets/Editor/SkillEditor` 下搜索
`dataFunRoleAtk|ModuleType|Damage|damage`，Host 正确拒绝并中止本轮，说明客户端证据向服务器
核查的阶段交接仍过度依赖模型自行收敛。

总控 Skill 现将协议读取后的下一项项目动作固定为创建 `auto` 权限 Team 并派发只读 MCPR
服务器 Worker；服务器报告回来前禁止搜索 SkillEditor 或模块目录来发现伤害编码、目标和枚举。
通用工具保持完整暴露，Host 的搜索拒绝继续作为战斗 workflow 兜底。只有服务器报告明确留下
具体客户端消费者缺口时才允许单文件定向读取。该调整必须通过下一条全新 Cindy 对话验证，重点
检查首次 Worker 派发、auto-bridge 报告校验及后续 P4/老版导入链。

### 11.16 2026-09-03 战斗服务器 Worker 目标注入

全新任务 `7dba21c7-e91f-41d4-b59d-2e034c336db9` 已验证协议读取后不再搜索客户端目录，并成功以
`worker_permission_mode=auto` 创建 Team；但 Lead 先调用了被禁止的 `get_workspace_info`，随后把
项目 ID 猜成 `remote_host_id=mcpr:saga2`。Host 正确拒绝 Worker 创建，任务以
`serverCompatibility: uncertain` 收口且没有写入 1021 资产。根因是 Host 能读取项目绑定，却只
向模型提供“存在可用实例”的摘要；`create_worker` 又要求精确稳定实例 ID，形成接口缺口。

Cindy 现在只在用户已绑定技能 ID 后解析当前 SAGA2 项目绑定：筛选 available/supported 的服务器
实例，按实例类型执行 Claude cc-manager 或 Codex 控制通道 capability hello，并且仅在结果唯一时
把真实 `remoteHostId` 与匹配的 `workerAgent` 一起注入 `[SAGA2_COMBAT_SERVER_TARGET]` 和任务
`vendorOptions`。Lead 必须原样使用，禁止发现、猜测或替换 Agent；零个或多个 ready 目标均返回
unavailable。Worker 创建入口继续二次校验绑定、在线状态、服务器身份、Agent 类型和 capability，
因此模型可见字段不扩大权限。定向路由、注入和战斗策略测试 `75/75`，Desktop typecheck 通过；
仍需重启 Cindy 用全新任务验证真实 Worker、auto-bridge 和老版导入闭环。

### 11.17 2026-09-03 战斗服务器 Worker 取证与终态回传收敛

真实任务 `7b22e48c-d1aa-4034-b39f-fdcbbc9e23e2` 已通过“首轮纯业务零工具追问、第二轮只回复
`1021`”绑定技能，并正确完成常驻 Unity status、目标老版导出、两份限定客户端文件读取及
`auto` Team/真实 MCPRouter Claude Worker 派发。Unity 继续复用 PID 86752，没有 `open`、V2、
Play Mode、服务器运行或资产写入。

该轮 Worker 的第 3 次搜索错误加入 `time/target/Skill/damage/next/trigger` 等通用词，产生
374.1 KB 输出；模型随后猜测三个不存在的消费者路径，并尝试用 `Read` 打开 Claude 自动保存的
输出文件，最终只能返回 `uncertain`。它还受到普通 Orca Worker 系统提示中“必须调用
`send_to_lead`”的高优先级影响，违背战斗角色正文并主动调用 bridge，导致终态交付没有按预期
立即结算。这些是工具链与提示契约缺陷，不能归因为服务器不支持需求。

当前修复只作用于 `saga2-combat-server-worker-v1`：专用系统提示要求唯一终态回复并禁止 bridge；
Host 拒绝 `Read`、`orca_worker_bridge` 和其它 MCP，只允许受 6 次预算约束的单条 Git 查询；第 3
次搜索只允许精确 typ 数字、枚举名和数据函数名，后续 `git show` 必须使用搜索回执里的真实路径。
普通 Orca Worker 与通用角色的工具暴露和手动 `send_to_lead` 行为不变。下一轮全新 Cindy 对话
必须验证搜索输出可直接消费、三份消费者路径真实、Worker 终态 auto-bridge 一次到达、报告一次
校验成功，并在 `supported` 时继续 P4、老版导入和逐字段 round-trip。

### 11.18 2026-09-03 战斗服务器当前 HEAD 消费者取证

真实任务 `9f631b4a-5898-45a4-9d25-d56e09bb59c0` 再次验证技能 ID 硬入口：首轮纯业务输入没有
技能 ID 时约 5 秒只返回固定追问且零工具，第二轮只回复 `1021` 后正确绑定目标。Lead 按固定顺序
复用常驻 Unity PID 86752、导出不存在的 1021、读取两份限定客户端文件，并以 `auto` 权限派发
真实 MCPRouter Claude Worker；Worker 6 次调用中没有 `Read`、bridge 或其它 MCP，唯一终态 JSON
由 auto-bridge 投递，Lead 的 `validate_server_capability_report` 一次返回
`reportValidated=true`。Unity 没有重启、没有 `open`、V2、Play Mode、服务器运行或资产写入。

该轮仍以 `uncertain` 正确阻止写入，但原因是取证模板不足，而不是已经证明服务器能力缺失：第 3
次 `git grep` 未显式指定 `HEAD`，只搜索 `dataFunRoleAtk`，后三次又用 `git show` 打开类型、数据
和大型模块文件；大型文件被工具层截断，未取得伤害执行、目标继承和时序分支。现在 Host 要求
所有 Worker `git grep` 显式绑定 `HEAD`，允许 `-l` 和不超过 40 行的上下文；默认流程改为一次
精确符号路径检索加最多三次 `-C 24` 消费者上下文检索，不再用 `git show` 打开大型实现文件。
总控 Skill 为普通伤害、攻击力百分比、等待/重复和技能目标锁定提供候选符号锚点，但每轮仍以
当前远端 HEAD 为准。定向 Host/运行时注入测试 `73/73` 通过；重载后的全新真实对话仍需验证
服务器报告能覆盖全部原子能力，并仅在 `supported` 时继续 P4、老版导入和逐字段 round-trip。

第一次重载后的任务 `f6d282a7-da09-4a76-88c8-6681a7a8a5c0` 又暴露模块优先判定器只识别
“待核查/剩余/缺口”，不识别 Agent 自然生成的“需核实”；Host 因固定措辞拒绝了字段完整的
派发。判定器现在只扩展为明确未决同义词“需/需要/尚需/必须核实”，仍不接受“已核实”。第二次
重载后的任务 `fd3a3b89-ee70-4ba3-a6f9-665f6fff51d2` 成功派发 Worker；6 次调用全部绑定 HEAD，
按路径检索后读取类型、行为、数据函数和伤害消费者，返回 `supported`。随后校验工具又因 Worker
主动附带正确的 `targetSkillId: 1021` 而触发严格 schema 的未知字段错误。

服务器报告契约现将正整数 `targetSkillId` 设为必填，并在 Host 消费可信回执前与当前任务绑定值
比对；错误或缺失 ID 会被拒绝且不消费回执。定向服务器状态、Host 策略、运行时注入和 Meka
Router 测试合计 `106/106` 通过。仍需第三次重载后的完整真实回放证明 supported 报告能够解锁
P4、老版导入和 round-trip。

### 11.19 2026-09-03 服务器报告 schema 归一化

定向测试发现，MCP 报告 schema 会把 `codeEvidence` 中的结构化条目投影为字符串，而
auto-bridge 可信状态保存的是 Worker 原始 JSON；两条路径因此会把同一份报告判为不一致，阻止
`supported` 报告消费。可信状态层现在在保存、回滚和一次性消费前使用与 MCP schema 相同的
`path`、`symbols`、`details` 拼接规则归一化 `codeEvidence`，同时保留完整 canonical 比对，
因此错误目标、字段篡改和重放仍会被拒绝。相关 Desktop MCP 集成与服务器状态测试 `33/33`
通过；全仓脚本测试 `450` 通过、`7` 跳过、`0` 失败。真实服务器 Worker、P4、老版导入和
round-trip 的实机回放仍待 CDP/桌面实例可用后完成。

### 11.20 2026-09-03 Meka Unity 未启动的通用恢复流程

真实 Cindy 回放 `bd5d208e-a8dc-43b3-baf5-fd455ef22492` 已改用可见 Composer 发送完整业务需求，
再发送 `1021`；两条用户消息均出现在任务时间线中。回放确认首次 Unity 调用返回
`STATUS_NO_INSTANCES` 后，战斗角色直接把任务收口为阻塞，用户无法选择让 Cindy 启动 Unity。

恢复责任由 Meka Unity 插件与 Host 共同承担：Unity 依赖调用遇到无 Editor/Pipeline 实例时，插件的
open 调用返回结构化 `UNITY_EDITOR_START_CONFIRM_REQUIRED`；Host 在公共 `ghost_call` 入口调用
Cindy 已有的通用确认框，确认框不写入 Agent 对话正文。用户点击同意后 Host 在同一工具调用内补做一次
`unity_execute(action=open)`，成功后**重放原调用一次**（原调用本身就是 open 时直接重放它一次；
open 失败则不重放原调用，直接把失败回执作为结果）；取消、超时、启动失败或 status 无法证明
“无实例”时均 fail closed（**2026-09-22 精确化**：原文写「只重试一次 `action=open`」，
实际重试的是**原调用**，`action=open` 只是原调用不是 open 时由 Host 补做的那一步；
实现见 `mcp-integrations/ghost.ts:2291-2343`，插件侧说明见 `cindy-meka-plugins` 的
`meka-unity/manual/unity-cli/MANUAL.md:28-33`「Host open the project and retry the original call once」）。
Host 不再在 `ghost_call` 入口提前拒绝 `action=open`，战斗 Host 策略也不再单独禁止该恢复动作；
插件仍通过 status 和 Worker 双层按工程路径复用 ready 实例，避免重复启动。插件单测覆盖无实例
错误归一化和 open 派发，Desktop 定向测试覆盖 Host 确认桥接与取消收口；本次交付还需通过真实
Cindy 回放验证通用确认框、单次 open、Pipeline 就绪及原任务继续链路。

### 11.21 2026-09-03 战斗开发客户端只读 Shell 误报修复

真实战斗开发任务中，Agent 对 `saga2_unity` 热更消费者使用单条 PowerShell
`Get-Content` 或 `Select-String` 时，通用 Shell 分类器返回 `prompt`，战斗 Host 随后把未命中
的兜底分支误报为“战斗开发的 Shell 只用于……”，使正常静态取证在用户未执行任何写入时中断。

Host 现在在战斗流程的工具执行和原生 Shell 审批两条路径统一识别窄形只读查询：单个
`Assets/Scripts/Hot/**/*.cs` 或 `Assets/Editor/SkillEditor/Common/**/*.cs` 文件的完整读取，
以及单路径、字面模式的 `Select-String`。路径先按当前任务 workingDir 解析并限制在
`saga2_unity` 内；通配符、目录枚举、其它 Skill、路径穿越、管道、重定向、命令串联、环境变量
和写入仍拒绝，P4、Unity 官方 CLI 与老版模块编辑器写入边界未改变。Desktop 定向策略测试
覆盖直接/`pwsh -Command` 包装形态及拒绝变体；重启后的 SAGA2 战斗开发新任务仍需做一次自然语言
回放，确认用户不再看到 Shell 门禁误报。

### 11.22 2026-09-04 中文“数字+技能”输入识别

真实用户输入“检查下1009技能”未被首轮技能 ID 解析器识别：原规则只匹配“技能 1009”及
“技能 ID/编号 1009”，导致 Host 错误进入无 ID 追问。解析器现在接受紧邻或空格分隔的
“1009技能”作为明确目标标注，同时继续只接受正整数，并保持未标注的伤害、时长、次数数字不
参与绑定。运行时注入回归测试新增中英文空格两种后置写法；需要在重启后的 SAGA2 战斗开发
新任务中用该原句确认首轮直接绑定 1009 且不出现 ID 追问。

### 11.22 2026-09-04 开发插件授权与战斗续聊事务硬化

Agent 可控的 `ghost_forge_pack channel:"meka"` 不再把 Meka 开发源码根加入会话外白名单；
会话外开发目录只由 Host 的 `MekaDevPluginManager` 根据当前 data owner 的注册表条目托管打包。
插件运行时解析先匹配正式安装的精确 ID，只有注册表明确记录逻辑 ID 到 runtime ID 的绑定时才
回落开发副本，不再通过计算 `meka-dev-*` 猜测身份。该边界避免模型把业务 channel 当成文件系统
授权，也避免跨 owner 的陈旧开发身份遮蔽正式插件。

SAGA2 战斗 follow-up 的目标补丁改为消息事务：纯准备阶段只生成候选上下文；用户消息持久化
成功后才提交技能绑定与在线 `vendorOptions`。vendor 未实际派发时按本次 token fail closed，清空
目标、完成／尝试证据和补丁，不恢复旧证据；已派发时仅释放 token。歧义输入也会使当前证据代次
立即失效，因此重新选择旧技能 ID 后必须重新取得该目标的首导出证据，不能复用历史完成态。

### 11.23 2026-09-04 Meka Unity 对齐官方 CLI beta.8 与只读查询面

Meka Unity 插件继续以 Unity 官方 CLI 为唯一 Unity 连接实现；本机官方 `unity skill install codex`
已处于 `up-to-date`，其完整命令手册作为 CLI 语义参考，但不会由插件改写 Codex 的全局 Skill，也
不会把全局 `unity` PATH 当作运行时回退。插件工具仍只通过包内固定二进制和 Host/Node 边界执行。

随包 CLI 从官方 `1.0.0-beta.6` 升级到 `1.0.0-beta.8`，六个平台 pin、响应配置和 SHA-256 均已同步；
发布前必须重新运行插件仓的 `prepare:unity-cli`，并在最终 staging 目录复验六个平台文件。插件的
`unity_inspect` 现在覆盖官方 beta.8 的 `logs`、`changelog`、`templates` 只读查询；Worker 对
`projects`、`editors`、`templates`、`license` 下的写入型子命令 fail closed，写入仍必须显式选择
`unity_execute`。Meka Unity 版本升至 `1.0.15`，其设计、手册和 23 项插件定向测试已同步更新。
本次尚未完成 Cindy 内 `ghost_forge_pack(channel:"meka")` 的真实试装；需在正式发布前补做包级
校验与安装后版本/Worker 内容哈希检查。

### 11.24 2026-09-04 SAGA2 导出结果改由 Meka Unity 插件交接

SAGA2 战斗配置的 `legacy_module_export_json` 成功回执现在由 Meka Unity Node worker 在插件内
读取本次命令生成的绝对 JSON 文件，并以 `data.legacyModuleExport.payload`、`skillId`、
`targetPath` 和 `byteLength` 随结构化工具结果返回。战斗 Skill 必须直接消费该回执，不得再用
通用 Shell 回读操作系统临时目录；Cindy Host 的 Shell 白名单保持不变。文件缺失、超过 192 KiB
或不是有效 JSON 时，插件调用失败，不得把导出当作完成证据。该业务交接属于 Meka Unity 插件
适配，不新增 Host 对 SAGA2 的业务特判。

### 11.25 2026-09-10 Cindy 上游同步（origin/main → meka/main）

本轮把 `origin/main@4f03ea9a7b5f6425e517acd91071df6d397c6079` 合并进
`meka/main@5917437271f29eb97b0a36d828430020e17d7176`（merge-base
`625a7d714f199cb6770b5d1f556bb1f0322e9fbb`，即上一轮同步的上游来源）。目标侧独有 112 个
提交，上游侧独有 1383 个，Git 报告 133 个冲突路径，全部已解除。完整能力审计、逐文件
分类与验证记录见 [`2026-09-origin-main-to-meka-main.md`](./2026-09-origin-main-to-meka-main.md)。

用户裁决的四个方向已落地：

- **D1 协议包归属**：`cindy-protocol` **没有特意处理**，按上游做——移除 submodule
  （`.gitmodules`、gitlink、`pnpm-workspace.yaml` 的 `cindy-protocol/packages/*`），改用上游
  仓内 `packages/plugin-protocol`、`packages/slack-hook-protocol`、
  `packages/device-link-protocol` 与 `packages/design-tokens`。协议包权威来源与修改准入已同步
  改写为仓内 workspace（`docs/dev-rules/protocol-and-submodules.md`、根 `AGENTS.md`）。
  全仓已无代码级 `cindy-protocol` 路径引用，`pnpm-lock.yaml` 已按新 workspace 重新生成。
- **D2 启动／区域策略**：**身份保留**，启动语义同步上游。`BRAND_IDENTITY` 仍为
  `CindyMeka`／`CindyMekaDev`（cn 与 global 同目录，dev 独立）、主深链 `cindy-meka`、
  兼容 `xdmaker-meka`/`xdt-maker` 与只解析不注册的 `cindy`、`cdnPrefix`/`dbFilePrefix` =
  `cindy-meka`、`updaterName` = `cindy-meka-updater`、`desktopDeviceIdPrefix` =
  `cindy-meka-`；旧目录 `xdmaker-meka` 仍是只读迁移来源。
- **D3 插件市场能力与安装批准解耦**：同步上游，客户端市场权限二次确认（`approveUpdateExpansion`
  / `skipUpdateExpansion` / `diffMarketUpdatePermissionItems`）随上游删除；Meka 开发模式装载保留
  自有 `MekaDevInstallReview` 确认面。该项属插件基座，仍需仓库白名单批准门。
- **D4 migration 编号**：冻结 Meka 已发布 `0082`–`0095`，上游 schema 顺移追加为
  `0096`–`0107`（与上游 `0093`–`0104` 一一对应），不手改 snapshot。
  `pnpm --filter desktop run db:validate` 6/6 步通过（108 个 SQL、journal/snapshot 对齐、
  无 schema drift、历史身份冻结）。

**本轮合并产物缺陷（非产品决策，已修复）**：本轮 merge 在若干能力组上解成了「上一轮同步前」
的旧世代，且 Git 因上游未触碰这些文件而**静默接受删除、不报冲突**。已确认并修复：

- `apps/desktop/src/main/hook-control/**`：整组被解成旧世代，上游的 request ledger /
  ack reactions / turn delivery（`ackReactions.ts`、`requestLedger.ts`、
  `dispatcher.ts` 的 `setEmojiReactionsMode`/`settleAckReactions`/`onMessageOpResult`/
  `handleTurnDelivery`/`terminalLedger`）被丢掉，而 `manager.ts` 是完整上游版本仍在调用它们
  → `pnpm --filter desktop typecheck` 必然失败，且 X 渠道 `turn.delivery` 每帧抛
  TypeError、`deactivateAccount()` 中断、Telegram 表情档位与 👀 收口整体缺失。
  逐行集合比对确认**上游是这些文件的严格超集**（Meka 相对上一轮 HEAD 新增的行全部已在上游
  存在），故按上游恢复；仅保留两处 Meka 分歧：`recentSessions.ts` 的
  `workspaceKind: 'meka'` 跳过（Meka 项目工作区不得投影进 IM `/sessions` 选择器）与
  `__tests__/groupWindow.test.ts` 的 Meka migration 谱系夹具。恢复后
  `vitest run src/main/hook-control` 22 文件 627 测试通过。
- **并发编辑竞态**：过程中发现工作区文件被多个并行 workstream 同时修改，一度出现
  「typecheck 先 0 错、后又有错」的假象。所有结论最终以 index blob 与最新一次全量
  验证为准。
- **i18n**：合并丢掉了 4 条 Meka 独有的 SkillHub i18n key（`skillhub.home.browseTitle` /
  `recommended` / `recommendedEmpty`、`skillhub.market.chipAvailable`，五语全缺，消费方是
  Meka 独有组件 `MekaSkillHomeView.tsx`／`MekaSkillMarketListView.tsx`）；另有 19 条
  `zh-TW` 条目因 locale 文件按 Meka 侧解决而落后于其余四语。均已按合并前 Meka 值补回
  （不自造译法），`pnpm check:i18n` 恢复为五语 9946 key 全一致。
- 其余按能力组修复的合并断链（session binding registry、edition 持久化 key、
  `workspaceKind: 'meka'` 的上游 tx 类型、`BROKER_FORBIDDEN` 错误联合、
  Meka 开发插件包接上游 `buf` 契约、登录页两输入框显式 key 防 DOM 复用等）见本期同步报告。
- **模型可见性整张清空（用户报告的产品回归，属上游覆盖 Meka 分歧）**：上游 2026-09-05
  `053b000be7` / 09-07 `b91b78c507` / 09-10 `54bbf3abca` 把 `isModelEnabled` 改成
  「没有初始化清单的路线一律不显示」，而该清单只发给 Main 判定的全新配置。Meka 谱系在
  本轮同步之前完全没有这套机制（`eligibleForDefaults` / `INITIALIZATION_KEY_PREFIX` /
  `profileOrigin` 在合并前的 `meka/main` 中出现 0 次），**没有任何既有 Meka 配置可能持有
  清单**，于是整个存量用户群一起落到「无清单」分支 ⇒ **既没有清单也没有任何显式 override
  ⇒ 新建任务草稿的模型选择器整张为空**（设置 → 模型供应商页不受影响：行是否渲染只看准入轴）。
  这与库名前缀无关：`ownerDatabasePath` 两端用同一个 `dbFilePrefix`，上游同形态的老配置
  同样被判成 `existing`；差异只在机制的到达时间。合并前 Meka 的判定是
  `override ?? defaultEnabled !== false`，不依赖清单。
  修复：`migrateModelVisibilityDefaults` 增加一次性补种 —— 对 `existing`/`adopted-local`
  且清单为空(含被合并后版本写成空清单)的配置，按首次观察到的目录冻结一份
  `defaultEnabled !== false` 基线；显式 override 优先级、`followCatalogKeys` 语义与
  「新增模型不自动开启」的冻结语义全部保持。同一根因的第二个受害面一并修：main 侧快照由
  `initialization.defaults` 派生且 `load()` 置 cache 后不再镜像，补种只落盘会让 IM
  `/model` 继续按空快照判成不显示，故在清单写入成功后重推一次。详见
  [`2026-09-origin-main-to-meka-main.md`](./2026-09-origin-main-to-meka-main.md) §4.6，
  以及 `docs/dev-rules/configuration-and-overrides.md` §2 的 Meka 谱系条款。
  > **后续修订（2026-09-18 同步，用户裁决 A —— 本条部分表述已被取代）**：本轮同步接纳了
  > 上游的可见性语义 `override ?? 目录 defaultEnabled`（初始化清单 `defaults` **不再参与
  > 可见性判定**）。该语义**逐字等于 Meka 在本段所述那次同步之前**的原生口径，因此本节
  > 的**首要不变量**（存量用户升级后仍看到合并前的可见集合）由上游原生满足，上面那起 P0
  > 不会复现。补种机制**保留但已降级为「基线留痕」**：它写补种标记与 `initialization.defaults`
  > 基线快照，**不参与可见性判定**；`effectiveMap` 现为恒等（`map => ({...map})`），故
  > 「main 侧快照由 `defaults` 派生」与「新增模型不自动开启」两句**已过时**。现行事实以
  > [`2026-09-18-origin-main-to-meka-main.md`](./2026-09-18-origin-main-to-meka-main.md)
  > §6.1 D1 与 `docs/dev-rules/meka-whitelist-verification.md` 的 WL-10 为准。
- **开发插件「从目录加载」整条链路失效（用户报告的产品回归，同属上游覆盖 Meka 分歧）**：
  上游本轮把 v2 的 `slots` 从 `validateGhostManifest` 的**归一化**产物里移除（只保留
  `tools` / `panel` / `notify` / `reveal` 等直接字段），而 Meka 的
  `mekaDevPlugins.createDevelopmentPackage` 一直把归一化清单当作者清单二次校验
  （合并前后该函数逐字节相同，差异全在 `ghost.ts`）。于是选中源码目录即报
  `无法生成独立开发身份：schemaVersion 2 的 slots 必须是数组`，开发插件无法登记。
  修复：派生包改以包内**作者格式**的 `ghost.json`（`packed.buf` 内存快照，不回读磁盘）
  为基底，只叠加派生的 `id` / `command`；不用 `ghostManifestToAuthorFormat` 反向重建，
  以免丢掉没有能力详单的槽与未识别的历史槽。全 `src/main` 仅此一处把归一化清单当作者
  清单用。详见 [`2026-09-origin-main-to-meka-main.md`](./2026-09-origin-main-to-meka-main.md)
  §4.7，规则落在 `docs/dev-rules/plugin-security-and-authoring.md` §4.1（该文件属插件基座，
  改动需白名单 Approve）。

**保留的 Meka 分歧**（本轮逐条核对仍在，均写在本期同步报告）：Meka 原生项目会话与
角色／正式事项（schema 列、`'meka'` workspace kind、scheduler 域排除、IM `/sessions`
排除）、Meka 技能链独立 provenance 与 MCPRouter 市场、Meka 渠道独立账本与「忽略本轮」分桶键
（保持旧键 `cindy.pluginUpdates.ignoredRound.<mode>.<owner>` 不变，插件基座向下兼容）、
Meka 插件/Skill 管理入口与 `/cc-agent/meka/*` 路由、`meka-formal` 正式工作流、
Meka 开发插件链路、插件市场独立 endpoint/凭证、`edition` 运行期区域选择器，以及
`onLocalRenamed` 的 Meka 改名实现。

- **Meka 能力白名单与合并后验证清单（新增，权威）**：本轮同步暴露出一类结构审计抓不到的
  回归——**代码都在、语义被上游覆盖**（模型可见性整张清空、开发插件从目录加载失败，两边
  各自自洽、冲突标记为零）。因此新增
  [`../dev-rules/meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md)，
  把 Meka 专属能力登记为 **WL-1…WL-14** 白名单（设置页 Meka 设置、左侧栏 Meka 入口、
  Meka 代理对话单独分类、MCPRouter 远程会话含 ORCA worker、登录页 CN/GLOBAL 与实际链路、
  构建更新链路与项目标识，外加坡口补齐的技能链 / 插件链 / 模型可见性 /
  项目角色正式事项 / 横切域守卫 / 文案 i18n / 同步工具链）。每一项给出保护的不变量、
  可核实代码锚点、现有自动化门禁与可操作实机步骤；**清单内全绿即判定可以安全接纳上游**。
  与 `pnpm audit:merge`（结构层）、`pnpm test:unit`（实现自洽）互补，三者不可互相替代。
  结构由 `scripts/__tests__/meka-whitelist-contract.test.mjs` 强制；同次把此前无人引用的
  `scripts/__tests__/meka-release-identity.test.mjs` 登记进 `pnpm test:runner`。
  清单 §8 汇总当前无自动化覆盖的条目与一处已核实的存量缺陷（隐藏项目会把 Meka 会话降级成
  普通对话，未擅自修复）。
  **编号 WL-7 留空**：初版曾把「Meka 数据谱系与 migration 冻结」列为 WL-7，2026-09-11 复核
  后移除 —— 它不是 Meka 业务能力，而是谱系导入形态（运行时 TS 脚本 + `SELECT 1;` 占位槽），
  保护它的是上游自带机制（`db:validate` + `migration-baseline.json` + Git 基线冻结）与本仓
  `docs/dev-rules/database-and-migrations.md`，且上游仓根本没有这些文件故不存在被覆盖风险；
  业务实质（meka 表与列）已并入 WL-11。判定判据与结论见清单 §7、§8.3。
- **cc-mgr 协议 pin 的规则正文漂移（本轮合并引入，已修）**：
  `docs/dev-rules/mcpr-remote-session-routing.md` §4 曾写 bundle `0.0.9` / protocol `4`，
  而本轮接纳的上游代码已是 bundle `0.0.10` / `PROTOCOL_VERSION = 5`。合并前两侧一致，
  漂移由「接纳上游代码但未更新 Meka 独有规则正文」造成；已按实际 pin 改写并加同步后复核提醒。
  详见 [`2026-09-origin-main-to-meka-main.md`](./2026-09-origin-main-to-meka-main.md) §4.8。
- **2026-09-11 三条裁决**（用户）：
  1. **提交前测试门禁按上游**：Meka 从未改过这条门禁的核心语义，两边写法不一致只是
     `AGENTS.md` 没跟着上游更新。以上游为准 —— 无参数跑 `pnpm test:unit:related`，改到测试
     调度/依赖清单/workspace 或 Vitest 配置/单测 CI 时自动退回全量 `pnpm test:unit`。
     `AGENTS.md` 已逐字对齐，同步 skill 已同步改写。**上游同步必然改 `package.json` 与
     lockfile，即必然触发退回全量**，所以同步交付仍按全量安排时间。日常 `meka/main` 开发
     的 related 基准已于 2026-09-21 改为 `origin/meka/main` / `meka/main`，不再拿上游
     `origin/main` 把整条产品线 delta 当成这次改动；详见
     [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) §8.1。
  2. **运行期切区是 Meka 的刻意分歧，必须保留**：上游区域是构建期维度、运行期不可切换；
     Meka 必须允许登录页切换，因为**不同区暴露的模型能力不同**。已在
     `region-and-editions.md` §1.2 补上理由、分歧保护条款与配套不变量（`authRealmPolicy`
     恒允许跨区既有会话恢复，否则切区会静默作废另一区凭证），并登记为白名单 WL-5.6 ——
     上游若把区域消费点收回构建期常量即为回归。
  3. **两处待裁决登记在白名单 §8.2**：IM `/session` + `/ctr` 是否应排除 Meka 会话（`hook-control`
     侧已有守卫，IM 侧没有，属同一类面上的一致性问题）；旧数据迁移的构建区门是否应改为跟随
     首次登录生效的 edition（运行期可切区后「global 构建 = global 身份」已不成立）。
- **2026-09-11 白名单实跑带出：Codex 子代理策略被上游重设计取代（未登记的能力移除，待裁决）**：
  合并前 Meka 的 `SubagentModelSettings` 有 7 个字段（锁定模型/来源/effort、子代理总开关
  `codexSubagentsEnabled` 默认 **true**、Cindy 策略开关 `codexUseCindySubagentPolicy` 默认
  **true**、并发上限、嵌套开关），现在只剩 `codexSmartSubagentRouting`（默认 **false** =
  Codex 原生 Sol/Terra 调配）；`maker-host/codex-subagent-config.ts` 由 203 行缩到 68 行
  （= 上游版本），`resolveCodexSubagentHostCredentialPlan`（oauth-passthrough 路由的 fail-fast
  凭据闸）、`forceDisableSubagents`、`MODEL_OVERRIDE_PREFIX` 全仓归零。
  **迁移本身刻意且有测试**（`subagent-model-settings-store.test.ts`
  「removes retired Codex fixed-route and guardrail keys when settings are opened」断言旧键被丢弃、
  仅含旧键时设置文件被删除），**但此前没有任何文档登记**。用户可见影响：已配置项被静默丢弃、
  默认行为翻转、`agents.enabled=false` 硬闸与并发上限不再可注入。**未受影响**：SAGA2 远端只读
  worker 的硬禁用仍在链路里（`meka-injection/mekaResolvePlan.ts:531-533` → `maker-host/index.ts:1618` →
  `buildCodexSubagentSpawnArgs`）。需裁决「接受并补登」或「移植回上游新机制」，
  详见 [`2026-09-origin-main-to-meka-main.md`](./2026-09-origin-main-to-meka-main.md) §7.1 与
  白名单清单 §8.2 第 5 条。

本文是本次严格迁移的事实正本。后续变更应在同一次代码调整中同步更新：

- 模块状态变化：更新第 3、4、7 节。
- 新的迁移事故或兼容处理：更新第 5、6 节。
- 手测完成：在第 7、8 节标记结果和剩余问题。
- S1 某一子模块获批迁移：明确列出子模块，不能把 S1 整体直接改成“已迁移”。
- 最终提交：记录 commit/PR、完整门禁结果和真实升级验证版本。

### 6.43 2026-09-18 上游同步：Pi argv 预算守卫拒绝战斗角色会话（已修，改注入载体）

- **来源**：把 `origin/main`（`0f65d98231`）同步进 `meka/main` 时接纳了上游**新增**的
  Pi spawn argv 守卫（`packages/maker-core/src/agents/pi/project-resource-cli.ts` 的
  `assertPiSpawnArgvFitsPlatform`，Windows 保守预算 30,000 字符）——该文件与守卫在
  `meka/main` 上**原本不存在**。
- **现象**：战斗角色（`combat-development`）会话发送消息被拒，
  `[maker-input-coordinator] code:'LAZY_CREATE_FAILED'`，报文为
  「This project has too many Pi skills, prompts, or extensions to start a task」。
- **真实原因（实测）**：该报文与项目 Skill 数量**无关**（实测项目 Pi 资源收集结果为 0）。
  真实原因是 host 注入的 system prompt 经 `--append-system-prompt` 作为**命令行参数**传递，
  而 Meka 把**战斗总控 Skill 正文（24,027 字符）整篇内联**进该 prompt ⇒
  argv 30,497 超预算 30,000。**该 24,027 的准确身份**：`2026-09-18-origin-main-to-meka-main.md`
  §7.8.6 的插桩输出把 `[SAGA2_COMBAT_CONTROLLER_SKILL]` 段的长度记为 24,027（同一测量里
  `--append-system-prompt` 总长 29,860 = 该段 + 其余 4 段），所以它是**注入段的字符长度**，
  **不是文件大小**：同一路径的 `HEAD` blob 只有 21,622 B / 10,990 字符，装不下 24,027 个字符
  ⇒ 当日被内联的正文与当前提交版本不同（本文无法复原当时的快照 revision），因此这个数字
  **既不能反推文件大小、也不能与交付后的 16,396 B 直接比较**。正文所指文件是
  `apps/desktop/resources/meka/skills/程序/unity/combat-skill-configuration/SKILL.md`
  （快照物化后为 `skills/combat-skill-configuration/SKILL.md`；`skillCatalog.ts` 取叶子目录名作
  `skillId`，`combatControllerSkillPrompt` 再 `path.join(pluginPath, …)`）。**2026-09-22 19:34 实测**：
  交付前 `HEAD` 版本 **21,622 B / 10,990 字符**（`git cat-file -s`；字符数为字节精确取回后计数），
  交付后 **16,396 B / 9,006 字符**（该文件由资源重写工作流在同一批内继续改动，这两个数是
  **时点测量值**）。
- **修法**：`mekaRuntimeInjection.ts` 的 `combatControllerSkillPrompt()`（该文件已于
  2026-09-20 拆分，现位于 `meka-injection/mekaCombatPrompts.ts:73-86`（2026-09-22 复核锚点；
  §6.49 时记为 `:69-82`），见 §6.49）改为只注入
  「冻结正文的**唯一绝对路径**（`snapshot.pluginPath` 下，已作为 `nativeSkillPluginPath` 授权给运行期）
  + 必须先完整读完该文件的指令」，不再注入正文本身。**语义不变**：正文仍是该任务 revision 级
  冻结的唯一权威正文，仍禁止探索/枚举其它 `SKILL.md`。argv 由 30,497 降至约 6.5KB。
- **影响面**：仅战斗角色会话的 prompt 组成；`nativeSkillPluginPath`、技能快照 revision 契约、
  角色级 MCP 与 workflow 均未改动。
- **验证**：`mekaRuntimeInjection.test.ts` 30/30（含反向防线：正文不得出现在 prompt）；
  `meka-projects` 连带 196 passed；**`pnpm desktop:session-smoke` 9/9 PASS**
  （WL-11.4 `回复="收到"`、WL-11.5 角色上下文回显）；`pnpm desktop:ui-smoke` 15/15。
- **未验证的残余风险**：模型「未读该文件即执行」时会退化，尚无负向实机断言。
- **规则落点**：`docs/dev-rules/pi-harness.md` 第 4 节不变量 12（新增）；
  白名单清单 **WL-15**（新增）；同步报告
  [`2026-09-18-origin-main-to-meka-main.md`](./2026-09-18-origin-main-to-meka-main.md)
  §7.8.3（发现）/§7.8.3.1（修复）/§7.8.6（精确测量）。

### 6.44 2026-09-18 canary 打包阻断：上游新更新器代码在 Windows 上无法编译（已修）

- **来源**：`origin/main@0f65d98231`（`feat(updater): add safe manual retry after failure (#4502)`）
  在 `apps/desktop/cindy-updater/src-tauri/src/installer.rs` 新增的「安装目录身份钉住」代码
  用了 stable 工具链编译不过的 API。该提交正是 2026-09-18 同步的来源 commit。
- **现象**：`release:windows:canary` 在 `cargo build --release` 失败（`prePackage` hook），
  **整个 Windows 打包中止**（canary 与正式发布同链路）。3 个错误：
  `E0432 OWNER_SECURITY_INFORMATION` 从 `Security::Authorization` 导入、
  2× `E0658 windows_by_handle`（`MetadataExt::volume_serial_number()` / `file_index()`）。
- **修法**（`installer.rs`）：
  1. `OWNER_SECURITY_INFORMATION` 改从 `windows_sys::Win32::Security` 导入；
  2. `device` / `inode` 合并为一个 `install_dir_file_identity(path, meta) -> io::Result<(u64,u64)>`：
     Windows 走 `CreateFileW(FILE_FLAG_BACKUP_SEMANTICS)` + `GetFileInformationByHandle`
     （读 `BY_HANDLE_FILE_INFORMATION`，与 std 内部同源），Unix 保持 `dev()` / `ino()`；
  3. 取身份失败返回 `Err`（原意图 `unwrap_or(0)`）—— 全 0 身份会把「目录已被换成 junction」
     的比较命中 `0 == 0` 误判成「没变」，属安全退化；现为 fail closed。
- **影响面**：仅 Windows 更新器的编译方式与身份获取路径；`InstallDirIdentity` 对外形状、
  重解析点拒绝逻辑、回滚与 Shell 刷新均未改。**唯一行为差异是失败时更严格**。
- **验证**：`cargo check --release` 3 errors → **0 errors**；`cargo build --release` **exit 0**
  并产出 `cindy-updater.exe`；stash 对照实验重现原 3 错；
  `node apps/desktop/scripts/check-windows-installer.mjs` **PASS**（生产安装器/卸载器编译 +
  6 个 native preflight 场景全 exit 0）；`meka-release-identity`/`meka-release-flow`/
  `brand-identity-sync`/`third-party-notices`/`migration-freeze` 全绿。
- **未修**：同批引入的 3 处 `#[test]` 用了未加 `#[cfg(unix)]` 的
  `std::os::unix::fs::symlink`（Windows 上 `cargo test` 编译不过；`cargo build` 与打包不受影响，
  无门禁跑它）。
- **审批门**：属 `cindy-updater` 更新链路改动，按 `docs/dev-rules/cindy-updater.md`
  **push / PR / 发布前需维护者确认**。
- **规则落点**：`docs/dev-rules/cindy-updater.md` 新增「Windows 安装目录身份必须用 stable
  工具链可编译的 API」一节；同步报告
  [`2026-09-18-origin-main-to-meka-main.md`](./2026-09-18-origin-main-to-meka-main.md) §7.9。

### 6.45 2026-09-20 CI `verify:windows` 整段超时：3 处 flake + CI 预算/重试判据（已修）

- **背景**：6.44 修完编译后重跑发布流水线，`verify:windows`（**不是** `resolve:release-version`，
  两者是不同 job）以 `ERROR: Job failed: execution took longer than 1h0m0s` 结束。
  实测公网三个 canary 已复位到 stable 0.0.21（`reset-canary` 生效），所以阻塞点是 verify，
  不是版本解析。`release:windows:canary` 需要 `verify:windows`，因此它同样被挡住。
- **失败清册（`apps/desktop unit`：6 failed / 39424 passed，3 个文件）**，逐个定性：

  | 文件 | 合并是否改过 | 本机实跑 | 根因 |
  | --- | --- | --- | --- |
  | `mcp-integrations/__tests__/codexHttpBridge.test.ts` | 否 | 26/26 通过 | 生产代码 `listen(0)` 命中 Fetch bad port（见下） |
  | `mcp-integrations/browser-real-profile/__tests__/snapshot.test.ts` | **是**（上游本轮 +116/−7） | 37/37 通过 | 两个用例超时余量过窄（本机 1.4s vs 20s 上限、7.5s vs 自设 10s）；超时后后台仍持句柄，`afterEach` 删临时目录连锁 `EBUSY` ⇒ 1 个超时放大成 4 个 FAIL |
  | `cindy-brain/__tests__/mekaDevPlugins.test.ts`（Meka 自有） | 否 | 13/13 通过 | `vi.waitFor` **默认只等 1000ms**，而它等的是 zip 打包 + 真实文件 IO 的迁移链 |

- **根因（生产代码，非测试问题）**：`codexHttpBridge.ts` 用 `listen(0)` 让内核选端口，
  而 undici 的全局 `fetch` 会按 Fetch 标准拒绝对一批 **bad port** 发请求
  （`TypeError: fetch failed` + `cause: bad port`）。本机动态端口段是 **1024-15000**
  （非默认 49152+），段内实测 18 个 bad port，命中率约 1/777；命中后交 codex 子进程的 URL
  **每个请求都失败**。这不是新问题：2026-08-03 的全量运行就出现过
  「`codexHttpBridge.test.ts` 随机分配到 Fetch 禁止端口产生 2 项 `bad port`」，当时的处置是
  **单独复跑**（见上文 2026-08-03 段），本次改为修根。
- **修法**：
  1. `packages/anthropic-compat-proxy/src/index.ts` 导出既有的 `isFetchBlockedPort`
     （原本只在包内使用），把它确立为判据 **SSoT**；
  2. `codexHttpBridge.ts` import 同一判据，`listen(0)` 后校验内核分配的端口：命中就
     `close()` 重新 `listen(0)`，最多 `FETCH_SAFE_PORT_MAX_ATTEMPTS = 8` 次，仍命中则抛错
     —— **宁可 bridge 启动失败，也不交出一个全局 fetch 打不通的 URL**。原 30s listen
     watchdog 逻辑整体提为 `listenOnce()` 保持不变；permanent `'error'` handler 提到绑定
     循环**之前**注册（循环里会 close + re-listen，期间没有 listener 的异步 error 会升级成
     进程级 uncaughtException）。
  3. `snapshot.test.ts`：`it.each` 显式 `60_000`（不再吃全局 win32 20s）、
     `fails closed…` 由 `10_000` 放宽到 `30_000`。
  4. `mekaDevPlugins.test.ts`：用**确定性完成信号**替换 `vi.waitFor` —— `manager.syncRegistered()`
     会先取消 pending debounce 再 await 同一条同步链；迁移（装新 runtimeId → 卸 legacy →
     落盘 v2）全部发生在该链内。断言未削弱（仍逐字段校验注册表写成 v2）。
  5. `cindy-meka-cicd/.gitlab-ci.yml`：`verify:windows: timeout` `60m → 120m`，
     并把重试判据由「整段输出 `-notmatch 'Test timed out'`」改为
     **仅纯超时才重试**（含 `AssertionError|TypeError|ReferenceError|Error: E[A-Z]+:`
     一律立即 fatal）。
- **验证**：三个测试文件本机合跑 **75/75 通过**；新增回归用例
  `rebinds when the kernel assigns a Fetch-blocked loopback port`（mock `isFetchBlockedPort`
  令内核首次分配即命中，断言端口确实换了、warn 已发、重绑后的 URL 能被全局 `fetch`
  成功 initialize）后该文件 **26/26 通过**；
  `pnpm test:unit:related` 实跑 **`apps/desktop unit` PASS（481.0s）**（此前为
  `FAIL TEST_ASSERTION_FAILED`，642.9s）；
  `@cindy/anthropic-compat-proxy`、`desktop`、`@cindy/file-browser-core`、
  `@cindy/maker-core` 的 `typecheck` 与变更文件 ESLint 均通过。
- **顺带修掉的第二类环境性红旗（本轮一并处理）**：非 desktop tier 有 2 个**上游本轮新增**的
  用例在 Windows 上以 `EPERM` 失败 ——
  `packages/file-browser-core/src/__tests__/completeDirectory.test.ts`（`retains realpath
  boundaries…`）与 `packages/maker-core/src/agents/pi/__tests__/project-resource-cli.test.ts`
  （`skips escaped symlinks…`）。二者都用裸 `fs.symlink(dirTarget, link)` 造**目录**链接，
  而 Windows 默认的 `type: 'file'` 需要 `SeCreateSymbolicLinkPrivilege`（交互账号没有；
  以 LocalSystem 运行的 runner 是否具备**未验证**）。改为按仓库既有约定分派
  `process.platform === 'win32' ? 'junction' : 'dir'`：junction 是同一类重解析点、同样指到
  目标树之外，「指向仓库外的链接必须被跳过」的语义不变。两个文件各自复跑
  **2/2**、**8/8** 通过。
- **未验证**：CI 侧 120m 预算与新版判据尚未在 GitLab 上实跑（本机无 GitLab 访问权限，
  也无法本地复现 22 分钟的 CI 时序）。
- **规则落点**：`docs/dev-rules/engineering-conventions.md` §4 新增「loopback 端口必须避开
  Fetch 标准 bad port」（含 SSoT、禁用 `netsh dynamicport` 当修复）；CI 侧时序与重试语义
  记入 `cindy-meka-cicd/docs/setup.md`。
- **续修（同轮，已提交 `7a465342e9` 之后的第二次提交）**：上面只修了 `codexHttpBridge`
  一处，重跑 CI 立刻在**另一个** `listen(0)` 站点复现同一 `bad port`
  （`src/main/maker-host/__tests__/outboundFetch.test.ts`，用
  `packages/browser-control-runtime/node_modules/undici` 的 fetch —— 与全局 fetch 同判据）。
  这证明它不是单点缺陷而是**一类**：任何"起本地服务再把 URL 交给 fetch"的地方都会以
  1/777 概率红。因此改为系统性收敛：
  1. 名单与绑定工具抽成独立模块 `packages/anthropic-compat-proxy/src/fetch-blocked-ports.ts`
     （`isFetchBlockedPort` + `listenOnFetchSafePort(server, host?)`），`server.ts` 改为
     import + re-export 以保持既有导入路径；`index.ts` 对外导出两者。独立成模块也让消费方
     不必为一份端口名单加载整个代理实现。
  2. 扫出**全部**同时含 `listen(0)` 与 `fetch`、且用该端口的测试文件共 **9 个**（另 1 个
     `anthropic-responses-bridge/src/__tests__/live-bridge.test.ts` 由
     `describe.skipIf(!LIVE)` 门控、CI 不跑），全部改用 `listenOnFetchSafePort`：
     `outboundFetch`、`codexProxyHost`（4 处）、`claudeProxyScopeGate`（2 处）、
     `claudeProviderBridge`、`claudeProxyImplicitRoute`、`piResponsesVerbosity`、
     `codexTextOnlyPolicy`（本地 `listen()` helper）、`ghostOauthFlow`（含
     `probeFreePort` —— **自造端口探测**同样要过判据，否则"钉死端口 + fetch"的 OAuth 用例
     整段红）、`ghostOauthAccounts`（2 处）。
  3. 新增 `packages/anthropic-compat-proxy/src/fetch-blocked-ports.test.ts`：钉住名单覆盖
     低段位 bad port 且不误判相邻可用端口，并端到端断言**绑定出来的端口上的一次真实 fetch
     必须成功**。
  4. CI 判据验证：新版「仅纯超时才重试」在本轮正确生效 —— 输出里是
     `TypeError: fetch failed` 而非超时，job 于是**立即 fatal（521s 结束）而不是再花 22 分钟
     重跑**，不再把确定性缺陷藏进第二次运行。
- **验证（续修）**：9 个改动文件合跑 **514/514 通过**；代理包
  `fetch-blocked-ports.test.ts` + `server.test.ts` **162/162 通过**；
  `@cindy/anthropic-compat-proxy` 与 `desktop` 的 typecheck、变更文件 ESLint 全绿。
- **第三轮：把 `verify:windows` 的每一步在本地实跑到全绿（不再逐个等 CI 报错）**。
  `verify:windows` 共有 14 个步骤，此前只实测过其中 3 个（typecheck / desktop unit /
  runner），其余从未跑过 —— 这正是"改一次、CI 再报一次"的根因。逐条补齐后的结果：

  | 步骤 | 结果 |
  | --- | --- |
  | `pnpm install --frozen-lockfile`（CI 原样） | exit 0（**移除了 100 个包**，说明此前本机 `node_modules` 与冻结锁不一致 —— 修正后所有结论都在冻结树上重新取） |
  | `test:runner`（根 `node --test --test-concurrency=1`） | exit 0，`# tests 652 / # pass 645 / # fail 0` |
  | `desktop typecheck` / `mobile typecheck` | exit 0 |
  | `check:endpoints` / `check:i18n` / `check:brand-terminology` / `check:i18n-glossary` | 全 exit 0 |
  | `desktop db:validate` | exit 0 |
  | `unit: desktop`（`test-workspaces`） | **PASS 581.6s** |
  | `unit: non-desktop`（27 个 workspace） | **PASS 488s**，全部 workspace PASS |
  | `ci:scheduler-guard` / `mobile test:scope` | exit 0 |
- **复现这事本身有两个坑，已固化进 `.tmp` 之外的判断**：
  1. **必须清掉 `npm_execpath`**。本机 shell 宿主本身跑在 npm 下，而
     `scripts/shared/pnpm-invocation.mjs` 优先使用 `$npm_execpath`；继承到 npm 路径后
     workspace runner 会用 `npm --dir <ws> exec vitest` 驱动，每个 vitest 步骤都以
     `Unknown command: "<ws>"` 秒挂（**这是复现环境的假红，不是仓库问题**）。CI 没有
     这个变量，会回落到 `<node>/pnpm.cmd`。
  2. Git for Windows 的 `bin` 必须在 PATH 前部（CI 的 `.windows-base` 显式这么做），否则
     仓库契约里 `bash -e -c` 会命中 WSL 启动器并丢环境变量。
- **第三轮顺带修掉的生产代码缺陷（本次同步引入，故在本交付内修）**：
  `apps/desktop/src/main/file-browser/html-preview.ts` 由上游 `0a104b5ae9`
  （`feat(files): 统一远程文件读取并按需预览 HTML (#4346)`）引入 —— 该文件在合并前的
  `meka/main` **不存在**。它 `listen(0)` 起本地预览服务，产生的 URL 交给两条消费路径：
  in-app 侧栏与 `openExternal`（**系统浏览器**）。两边都是 Chromium，端口落在非安全端口上
  时用户只会看到 `ERR_UNSAFE_PORT`，而预览内容本身是好的 —— 一个"看起来像渲染 bug"的
  假红。改用 `listenOnFetchSafePort`；同文件的 `html-preview.test.ts`（直接
  `fetch(preview.url)`，端口由生产代码绑）已在用例里补上
  `expect(isFetchBlockedPort(port)).toBe(false)` 的显式断言。
- **第三轮发现但**未**在本交付内修（存量，非本次引入，按 `AGENTS.md`「审查与问题范围」
  报告待裁决）**：另外 4 处生产 `listen(0)` 同样是这条链路的候选，均已在合并前的
  `meka/main` 存在：`authManager.ts`（loopback 回调，URL 交系统浏览器）、
  `maker-host/claude-oauth-login.ts`（OAuth `redirect_uri`，同上）、
  `cindy-brain/localServerSupervisor.ts`（probe-then-pin 取端口）、
  `packages/ios-simulator-runtime/src/wda/process-manager.ts`（probe-then-pin）。
  后两者属"钉死端口"型（命中后无重选机会）；`ios-simulator-runtime` 还是**独立 package**，
  要修得先决策依赖方向（`architecture-invariants.md` §1），不适合夹带。
  > **已闭合（2026-10-08 第五轮上游同步）**：上游提交 `757d9797d5` 把内置 iOS 模拟器整体下线
  > （删除 `packages/ios-simulator-runtime`、`packages/lizi-mcps/src/ios-simulator/**`、
  > `apps/desktop/src/main/mcp-integrations/ios-simulator*.ts` 与 `maker-host/ios-simulator-codex-dynamic-tools.ts`，
  > 共 322 文件 / +1865 −89863），本仓按用户裁决**接纳该退役**并保留上游的存量用户迁移引导
  > （退役登记 + `Baguette` 替代插件推荐，见 `docs/product-rules/feature-retirements.md`）
  > ⇒ 这一条 `listen(0)` 候选随包整体消失，不再是缺口；同类候选由 4 处减为 3 处
  > （`authManager.ts`、`maker-host/claude-oauth-login.ts`、`cindy-brain/localServerSupervisor.ts`）。
  另：`browser-real-profile/launch.ts` 的 `pickManagedCdpPort` 用的是固定段
  `18800-18819`，**不含**任何 bad port，无需处理。

### 6.46 2026-09-20 Windows 打包阻断：NSIS 同级 `!include` 在生产配置下无法解析（已修）

- **现象**：`release:windows:canary` 在 `npx electron-forge make` 失败：
  `makensis.exe process failed ERR_ELECTRON_BUILDER_CANNOT_EXECUTE`，错误输出
  `!include: could not find: "winget-shortcuts.nsh"` /
  `installer.nsh on line 9`。**整个 Windows 打包中止**。
- **根因（不是缺文件，是 include 解析基准错了）**：`resources/installer.nsh` 用裸
  文件名 include 同目录的 `winget-shortcuts.nsh` / `installer-directory.nsh`，而
  NSIS 解析相对 `!include` 只看 makensis 工作目录、`!addincludedir`、`NSISDIR\Include`，
  **不看包含方所在目录**（本机实测：同目录文件就在旁边仍报 `could not find`）。
  app-builder-lib 只加 `buildResourcesDir` 一个 include 目录
  （`NsisTarget.js` `addIncludeDir(packager.info.buildResourcesDir)`），而生产
  `directories.buildResources` 未设 ⇒ 取默认 `apps/desktop/build` ⇒ CI 日志里的
  `BUILD_RESOURCES_DIR=...\apps\desktop\build`，该目录从未存在。
- **为什么“之前好的”**：`cindy-meka-v0.0.21` 的 `resources/` 只有 `installer.nsh`，
  **一处同级 include 都没有**，所以 0.0.21 及以前根本不走这条路径。上游
  `553816b98d`（09-17 12:03，安装目录预检查）首次加入
  `!include "installer-directory.nsh"`，同日 `2379c2d242`（09-17 22:24，winget 入口）
  又在其上方插入 `!include "winget-shortcuts.nsh"`；两个 commit **都不在任何 tag 内**，
  0.0.22 是第一个真正编译它们的 Windows 发布。**上游 `origin/main` 同样未设
  `buildResources`、同样没有 `apps/desktop/build`，即这是上游同源缺陷，不是 Meka 合并引入。**
- **两道检查为何全绿（掩盖层）**：`check-windows-installer.mjs` 与
  `test-winget-shortcuts.mjs` 都把 `directories.buildResources` 指到 `resources/`，
  等于替生产补了一个生产并不存在的 `!addincludedir`。已实测：把生产配置形状
  （不覆盖 `buildResources`）喂给 electron-builder，复现 CI 逐字相同报错。
- **修法**：
  1. `installer.nsh` / `installer-directory.nsh` 的同级 include 改
     `!include "${__FILEDIR__}\x.nsh"`（自定位，不依赖调用方搜索路径）；
  2. `installer-directory-messages.nsh` 从 `customHeader` **宏体内移到顶层**：实测宏体
     里的 `${__FILEDIR__}` 在展开时指向**插入方**（`templates/nsis/include/common.nsh`
     所在目录）而非定义方，留宏内必错；该文件只定义宏与常量，顶层 include 等价，
     且仍在 `!ifndef BUILD_UNINSTALLER` 保护内（卸载器不定义未用常量）；
  3. 两个 native 检查脚本去掉 `buildResources` 覆盖，按生产形状编译。
- **影响面**：仅 include 解析方式与 `installer-directory-messages.nsh` 的 include 位置。
  三个 `.nsh` 的宏名、常量名、语言目录与全部注册表/快捷方式/UAC 行为未变。
- **验证**：生产形状 `electron-builder` 编译 **FAILED → compiled**；把 `installer.nsh`
  的缺陷临时改回，生产形状检查复现 CI 原报错（`could not find: "winget-shortcuts.nsh"`），
  证明该检查是**真门禁**而非空跑；`check-windows-installer.mjs` PASS（含 6 个 native
  preflight 场景）；`test-winget-shortcuts.mjs` PASS；`test-login-item-uninstall.mjs`
  PASS 8 场景；新增 `scripts/installer-include-resolution.test.mjs`（纯路径规则，无需
  NSIS 工具链，Linux CI 亦可跑）在修复前 **列出全部 3 处**违规、修复后转绿。
- **存量用户更新安全（本次最关键）**：修复本身**不改变安装器/卸载器的任何行为**，
  已用「编译期等价」实证，而非仅凭 diff 判断：
  1. 用 electron-builder 以 `DEBUG=electron-builder` 分别产出「HEAD 旧脚本 + `buildResources=resources`」
     与「修复后脚本 + 生产形状（不设 buildResources）」两份**生成脚本**，逐行 diff：除刻意变化的
     `!addincludedir` 一行与随机临时目录路径外**完全一致**，`!include "<RES>\installer.nsh"` 两处同值；
  2. 对两个变体跑 `makensis -V4`，**installer 与 uninstaller(`-DBUILD_UNINSTALLER`) 两个 pass**
     的 include 解析图逐条相同（`winget-shortcuts.nsh` / `installer-directory.nsh` 解析到同一文件），
     uninstaller pass 中消息目录仍**未被**包含（`!ifndef BUILD_UNINSTALLER` 守卫两侧等价）；
  3. 修复后新增的顶层 include 落在与旧版宏内 include **同一守卫内**，且
     `installer-directory-messages.nsh` 全文只有 `!define` 常量与一个 `!macro`，无语句执行，
     提前定义不产生副作用；生产以 `-WX`（warnings as errors）编译成功，说明**无宏/常量重定义**
     与顺序问题（若有会直接编译失败）。
  结论：makensis 收到的指令流等价 ⇒ 不会因为本修复改变任何已发布用户升级时的安装器行为。
- **顺带确认的升级面事实**：0.0.22 相对 0.0.21 新增了安装目录 UAC 预检查
  （`installer-directory.nsh`）、winget 快捷方式备份/恢复（`winget-shortcuts.nsh`）、
  登录项保留与 `--keep-shortcuts` 卸载守卫（`installer.nsh`）。这些是**上游同源**行为
  （`553816b98d` / `2379c2d242`），**不是本修复引入**；且 `winget-shortcuts.nsh` 的
  备份失败为 fail-closed（`SetErrorLevel 1` + `Quit`，在旧卸载器动手前中止，用户留在旧版可用），
  有 `test-winget-shortcuts.mjs` / `test-login-item-uninstall.mjs` 的 3+8 个场景覆盖并通过。
  **本修复的作用是让 0.0.22 第一次真正可编译**，因此这批行为将随 0.0.22 首次面向存量用户生效——
  这属于既定版本内容，非本次修改范围。
- **规则落点**：`docs/dev-rules/desktop-development.md` 新增「NSIS 脚本自带的
  `!include` 必须用 `${__FILEDIR__}`」一节，含宏体展开语义与两层验证分工。

### 6.47 2026-09-21 发布链路漏发 pi 运行时段：packaged 包 Pi agent 缺失、模型列表被砍到零星几个（已修）

- **现象**：用户报告"本地 `pnpm restart:desktop:remote` 跑起来模型供应商有很多模型，
  但发布版本（0.0.21 与 0.0.22 都一样）只有少量的几个模型可用"，参照模型
  `deepseek-v4.1-flash`。用户明确要求本轮**只定位根因、不动代码**，随后确认按推荐方案修复。
- **根因（发布侧漏段，不是客户端 bug）**：客户端早在 `4c94194709`（2026-08-02）就把 Pi
  接进 CDN 运行时分发链——`agent-binaries` 的 `CONFIG.pi` = `manifestField: 'pi'` +
  `tar-gz-dir` + `optionalAsset`，并同步改成**正式安装包不内置 `resources/pi`**。但本仓
  发布链路（`runtime-release.mjs` 的 `RUNTIME_DEFINITIONS` / `buildCanaryManifest` /
  `PUBLISHED_RUNTIME_KINDS`）从来没有发过这一段，Meka 渠道的线上 manifest
  （`s3.meka.pawdy.fun/cindy-meka/manifest-win32-x64[-canary].json`）只有
  `app/claudeCode/codex/ripgrep/codexPackage`——对照上游 `hotfix.cindy.app/cindy/` 的 manifest
  是**有** `pi` 段的。
- **后果链条**（每步都有本机日志实证）：packaged 启动 `prepare('pi')` →
  `asset_missing (manifest field "pi")` → `pi-host` 记
  `pi binary unavailable after managed prepare; pi agent disabled for this launch` →
  `maker:get-capabilities` 只报 `available: claude-code, codex`。而 XD 网关（32 个网关门
  模型）里多数模型**只在 `pi` 路由上默认开启**（其它 agent 与模型原生协议不兼容，
  `active-catalog.ts` 判 `defaultEnabled=false`；profile 的可见性表里
  `pi:xd:deepseek/deepseek-v4.1-flash=true` 而 `claude-code/codex:xd:...=false`），
  于是 packaged 用户看到的模型列表被砍到零星几个。dev 不受影响：dev 短路读
  `apps/pi-bin/<platform>/pi.exe`（`ensure-dev-runtime-assets.mjs` 从 `tools/pi/latest.json` 暂存），
  日志是 `pi agent enabled { binaryPath: ... }`。
- **为什么不可自愈**：`updateReadyPiBinary()` 在无 ready 路径时直接抛
  `Pi is not installed in Cindy`，packaged 用户无法用 `update:pi` 补回；`resolvePiBinaryPath`
  只认受管安装版（不回退 `resources/pi`，安装包也确实没有该目录）。
- **修法（发布侧补齐，客户端零改动）**：
  1. `apps/desktop/scripts/ci/runtime-release.mjs` 新增 `PI_DIR_DIST_DEFINITION`
     （`field: 'pi'`、对象 `pi/<ver>/<platformKey>/pi.dist.tar.gz`，pin = `tools/pi/latest.json`，
     平台映射只读复用安装侧 `PI_RUNTIME_PLATFORMS`）并进入
     `DIR_DIST_RUNTIME_DEFINITIONS` / `RELEASE_RUNTIME_DEFINITIONS`；`buildCanaryManifest`
     无条件覆盖/删除 `pi` 段；`reset-canary-desktop.mjs` 的 `allowMissing` 增列 `pi`
     （0.0.23 之前的 stable 本来就没发过它）。
  2. pi 的发布物**不能原样转发上游归档**（与 `codexPackage` 的三点差异）：上游 win32 是
     `.zip`、unix 是带 `pi/` 壳目录的 `.tar.gz`，而客户端只认 `tar-gz-dir`；上游归档不含
     `theme/`（缺它 Pi 的 RPC 模式启动即崩），必须补本仓 `tools/pi/theme/*`；客户端要求解包后
     主执行文件在目录根。因此走 `repack: 'pinned-archive'`：pin 直链下载 → pin sha256 校验 →
     解包 → `flattenExtractedDir` 归一布局 → `ensurePiThemeAssets` → **确定性 tar.gz**
     （新增 `tools/shared/dir-dist-archive.mjs`：条目按字节序排序、mtime/owner 抹平、
     权限位归一；版本化对象不可覆盖，重跑必须逐字节相同）。
  3. 来源可验证性：manifest 记的是重打包产物的 sha256，故上传时把 pin 归档摘要写进对象元数据
     `pinned-sha256`；重跑（含 canary 被 reset 回上一版 stable 的场景）据此判定"在线对象确实
     由当前 pin 字节重打包而来"，同版本上游字节被替换时 fail closed 拒绝覆盖。
- **验证**：`node --test scripts/__tests__/pi-cdn-release.test.mjs` 10/10（pin 锚定与 fail
  closed、重打包布局/主题/确定性、`pinned-sha256` 元数据、幂等复用、拒绝覆盖、win32 平铺 zip、
  齐备断言）；同步更新 `codex-package-cdn-release.test.mjs` / `meka-release-flow.test.mjs`
  的 manifest 夹具（`pi` 段缺失必须报错）；`pnpm test:runner` 全绿。
- **未验证**：真实 canary/stable 发布流水线（补 `pi` 段后需要一次真实发布才能确认客户端拿到
  该段），见 §3.3 新增条目；`cindy-meka-cicd` 的 canary 作业注释仍写着"pi is not a desktop
  release artifact"，属另一仓的事实性陈述，需在该仓单独更新。
- **规则落点**：`docs/dev-rules/agent-runtime-release.md`（新增「`pi` 段的特殊契约：发布侧
  重打包」与 manifest 字段表行）、`docs/dev-rules/pi-harness.md`（发布入口与回归红线）、
  `docs/dev-rules/meka-whitelist-verification.md`（WL-6.5 五段齐备与实机验证）。

### 6.48 2026-09-21 项目目录被移走后项目页卡死且无法删除（已修）

- **现象**：用户报告自己添加过的一个 Meka 项目在其目录被删除后，从「Meka / 项目」点进去
  只有“操作失败”，该项目既不能删除也不能修改，且项目卡片标题显示成一串无法辨认的乱码。
  用户明确要求本轮只定位根因，确认根因后再修复。
- **根因（三层叠加，任一层单独都不致命）**：
  1. `readProjectConfigState` 对非内置项目在 `.meka/project.json` 缺失时返回
     `{ file: null, source: 'project' }` 而**不抛错**，`toProject` 于是正常返回，并把
     `displayName` 回退到注册行的 `name`；而新建项目写入该列的是生成的 cuid。列表里因此
     出现一个看起来正常、名字却是乱码的项目，`listProjects` 的兜底分支与告警**根本不触发**。
  2. 详情页的 `mekaProjectMetadata.loadProject` 对空文件抛 `NOT_FOUND`，Renderer 置
     `projectLoadFailed` 并渲染失败分支——该分支当时只有返回箭头和一行“操作失败”。
  3. 保存/删除按钮都长在加载成功的分支里，`saveProject` 自身还有 `!project` 前置返回，全仓
     `mekaProjects.delete` 又只有这一个调用点。失败分支因而成为没有出口的死页面。
- **本机实证**：`CindyMeka` userData 的 `meka_projects` 存在该脏行
  （id `jbbacl6h1wqxkhtmdvu0w2gp`、`name` 与 id 相同、`path` 指向已不存在的
  `C:\Workspace\ttdbl3\c3-editor`），`sessions.meka_project_id` 有 3 条指向它；
  `docs` 侧的 `meka_roles` 另有 1 条角色行。删除路径本身完好（`mekaProjects.delete` 只删
  注册行，`sessions.meka_project_id` 无外键），因此这是纯 UI 可达性问题，不是数据或权限问题。
- **修法**：主进程显式投影 `configUnavailable`（`toProject` 的 `file === null` 与
  `fallbackForRow` 两条路径），渲染层据此在卡片标记「配置不可用」并以注册路径作副标题；
  失败分支补上原因说明与「移除项目注册」按钮（内置项目按 `isBuiltin` 排除）。删除语义不变
  ——仍只删注册行，`sessions.meka_project_id` 按 §5.2 保留，既有会话继续投影到“不可用的
  Meka 项目”分组，因此**没有**顺手清理会话引用。注册行的 `name` 改由
  `mekaProjectRegistrationName` 写用户可见名称，创建与保存两条写入路径共用，避免保存后
  回退成 id（否则修了创建侧也会被保存侧改回来）。
- **教训**：**“读取不到配置”必须是显式状态，不能降级成一个看起来正常的对象**。静默兜底
  让调用方的错误分支永远不执行，问题推迟到用户界面上才暴露，而且暴露成一个无法自救的死胡同。
- **验证**：`mekaProjectsImport.test.ts`（缺失配置的投影、不可读配置的列表兜底、新建项目的
  注册名）、`MekaProjectRoleEditorRoute.test.tsx`（列表标记、失败分支移除注册、内置项目不
  提供移除）全部通过；`pnpm --filter desktop run typecheck` 通过。删除后的会话投影由既有
  `mekaSessionPresentation.test.ts` 的“项目删除后进不可用组”用例继续锁定。
- **未验证**：界面实机路径（把项目目录移走后走一遍「配置不可用 → 移除项目注册」）与
  Light/Dark 目检均未执行；双模式实现按语义 token 落地（`--warning-bg-soft` /
  `--text-secondary` / 既有 `buttonClass`），无新增硬编码颜色（`pnpm check:design-colors` 通过）。
- **规则落点**：`docs/dev-rules/meka-whitelist-verification.md`（新增 WL-11.9 不变量、
  代码锚点与自动化门禁，并把界面实机路径登记进未自动化清单）。
### 6.49 2026-09-20 Meka 会话注入层显式分层（重构落地，行为零变化）

> **编号**：本节原为 §6.47，与上游 `origin/meka/main` 同日新增的
> 「§6.47 2026-09-21 发布链路漏发 pi 运行时段」撞号，先改号为 §6.48；合入 `meka/main` 时
> 本地 `meka/main` 的「§6.48 2026-09-21 项目目录被移走后项目页卡死」已在位，故最终定为
> **§6.49**（本节随合并落到 `meka/main`，编号以 `meka/main` 上的最终顺序为准）。

- **背景**：`apps/desktop/src/main/maker-ipc/mekaRuntimeInjection.ts`（688 行单文件）同时承担
  解析（含全部 I/O）、落地（写 opts）、注入文本常量、战斗技能 ID 解析与进程级 MCP 注册；
  三类入口形态（会话创建/恢复、每轮续聊、进程级注册）没有共同结构，而「注入段顺序」是
  7 次 `prependPromptSection` 调用次序**涌现**出来的 —— 只有调用顺序表达语义，改动极易静默重排。
- **改动**：搬迁并拆成显式三层，原文件**删除且不留 re-export**（避免双入口），目录变为
  `apps/desktop/src/main/meka-injection/`：
  - `index.ts` 对外唯一入口；`mekaInjectionTypes.ts` 计划类型 + `MEKA_PROMPT_SEGMENT_ORDER`（`:90`，10/20/…/80）；
  - `mekaCombatPrompts.ts` 注入文本与战斗 ID 解析的**唯一来源**（**零文本改动**）；
  - `mekaResolvePlan.ts` 第 2 层解析（**全部 I/O**）→ `MekaInjectionPlan`；`mekaApplyPlan.ts` 第 3 层
    落地（只写 opts、无 I/O），按 order 升序渲染后一次性 prepend；
  - `mekaAgentMatrix.ts` 能力矩阵；`mekaMcpRegistration.ts` 形态 B 注册。
  - `maker-ipc/register.ts` 仅改 import 路径（`:583-584`）；对外导出名与签名不变。
  - 模块文件名带 `meka` 前缀依据 `engineering-conventions.md` §8（`meka/main` 上的新命名规则），
    例外与理由见 `meka-injection-layer.md` §0。
- **段落 order 表**：10 战斗总控 Skill → 20 服务器目标 → 30 项目路径 → 40 战斗目标 →
  50 执行授权 → 60 角色上下文 → 70 角色 prompt → 80 worker 独占段。新增段落**只能插空档**
  （如 15/25），不得重排既有段落。
- **D1（用户裁决）**：Pi **有意不支持**技能快照与 Meka 运行时 MCP，
  `MEKA_AGENT_CAPABILITIES.pi = { skillSnapshot: false, runtimeMcp: false }`（`mekaAgentMatrix.ts:28`）；
  依据是 `packages/maker-core/src/agents/pi/**` 对 `nativeSkillPluginPath` 与 Meka 运行时 MCP
  零引用（`claude-code/index.ts:3327,3900`、`codex/index.ts:4852` 才是消费方）。本轮**不补齐**
  Pi 能力，只把「意外缺失」改写成「声明式缺失」；Pi 实际行为与改动前逐字节一致。
  > **时效（2026-09-22）**：本条的 D1 裁决**已被取代**。矩阵现为
  > `mekaAgentMatrix.ts:38`（pi 两列都是 `true`，条目在 `:59`），Pi 不再被声明为不支持。
  > 「零引用」的观察本身是对的，但它描述的是**装配缺口**而不是产品裁决——缺的是 Pi 侧的快照
  > 落地形态与 bridge 工厂阶段的豁免。改动内容、取代理由、仍存在的边界（远端 Pi 无技能快照）
  > 与验证现状见 **§6.54**。
- **D2（顺手修缺口）**：进程级注册由 `registerMekaRuntimeMcpArrays(claudeMcpProviders,
  codexMcpProviders)`（手工枚举数组、漏传 Pi 不报错）改为 `registerMekaCapabilities({ get })`
  （`maker-host/index.ts:2308`，位于 `_mcpProviders.pi` 赋值 `:2303` 之后）；矩阵声明
  `runtimeMcp: true` 却取不到数组 ⇒ **装配期硬失败**；`declareMekaRuntimeMcpAgents`
  （`mcp-integrations/meka-runtime-mcp.ts:1446`，2026-09-22 由 `:1433` 平移，见 §6.54）要求声明覆盖全量 `AgentKind` 且与矩阵一致，否则抛错。
- **D3**：形态 B 一并收编（同上）。
- **影响面**：Meka 会话注入的实现形态与入口结构。注入文本、注入顺序、`vendorOptions` 键值
  （含键插入顺序）、技能快照 revision 契约、角色级 MCP 与 workflow **均未改动**；非 Meka
  会话零写入不变。
- **行为零变化证据**：`maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts` 中的 **10 条快照用例**
  是在**未改动** `mekaRuntimeInjection.ts` 时捕获的现状快照，逐字段钉住 `opts.userPrompt`
  全文、`opts.vendorOptions` 全量键值（含键顺序）与 `nativeSkillPluginPath`/
  `nativeSkillRevision`；重构后这 10 条**断言一个字符未改**（该文件仅有 import 路径那一行更新）
  继续通过。既有
  `mekaRuntimeInjection.test.ts`（30 用例，含 WL-15 正向 + 反向断言）断言未动，仅 import 路径更新。
- **验证（本轮实跑）**：`pnpm --filter desktop exec vitest run src/main/meka-injection
  src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts
  src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts` ⇒ **4 文件 / 56 用例全绿**
  （agentMatrix 4、mcpRegistration 12、baseline 10、mekaRuntimeInjection 30）；
  `pnpm test:runner` ⇒ 652 用例 / 644 pass / 8 skipped / 0 fail；
  `pnpm check:dev-docs` ⇒ 9/9 pass；`pnpm check:i18n-glossary` ⇒ 无新增违规（20 处
  status=proposed 告警不阻断）。
  环境备注：本仓 worktree 的 msys `bash` 会把 `tar` 解析到 GNU tar，遮蔽 Windows 自带的
  bsdtar，导致 `scripts/__tests__/pi-update-layout.test.mjs` 的 ZIP 用例（
  `tar: Cannot connect to C: resolve failed`）假红；让 `C:\Windows\System32\tar.exe`
  先生效即为全绿。
- **未验证**：`pnpm desktop:session-smoke`（WL-11.1–WL-11.8）**本轮未实机跑** —— worktree 内
  无宿主运行实例，登记为「未验证 + 原因」，需合入后在 base repo 实跑。
- **规则落点**：`docs/dev-rules/meka-injection-layer.md`（新增，含分层、命名、三个入口形态与
  I1–I8，并记录计划文本「四种入口」与实现的差异）；
  白名单清单 **WL-16**（新增）+ WL-11 / WL-15 / WL-4.2.3 的代码锚点（旧路径失效，已重定位）；
  根 `AGENTS.md`「当前规则索引」新增触发条件。
- **对抗性审查修复（同日追加）**：
  - **P1-A（声明修正，不改行为）**：原先写在 `mekaApplyPlan.ts` 与规则文档里的「`opts` 键插入顺序
    可观测」是**错的**。事实：重构前 resume 短路路径把快照键夹在早段 prompt 写入与尾段
    controller prompt 写入**之间**（原 `mekaRuntimeInjection.ts:501-502` 早于 `:505`），
    新实现统一放到最后 ⇒ 在「只有 controller 段会写 prompt」的输入下 `Object.keys(opts)`
    与重构前不同（新 `userPrompt → nativeSkillPluginPath → nativeSkillRevision`；
    旧 `nativeSkillPluginPath → nativeSkillRevision → userPrompt`）。该差异**不可观测**
    （全仓无代码枚举 `opts` 的键），注释与文档已改写为诚实描述；
    **`opts.vendorOptions` 自身的键序仍是契约**，那条未改。
  - **P1-B（有意行为差异，登记为 D2.1）**：非字符串 `opts.userPrompt`（如 `123`）在重构前
    有三种不一致结果：战斗工作流在 `(opts.userPrompt ?? '').includes(marker)` guard 处抛
    无错误码的 `TypeError`；新建非战斗会话不跑 guard，`123` 被当空串**丢弃**；resume 非战斗
    会话不写 prompt，`123` 原样**透传**。现改为 Meka 路径（新建与
    resume、战斗与非战斗）统一 `throwIpcError('INVALID_PARAMS', …)`，文案为
    `Meka session userPrompt must be a string when provided`；非 Meka 会话零行为变化（校验位于
    `workspaceKind === 'meka'` 判定之后 / `resolveFrozenInjection` 开头）。理由：IPC 是无
    类型边界，`readCreateSessionOpts` 不校验 `userPrompt`。
  - **P1-C（防线 + 基线补口）**：`renderMekaPromptSegments` 新增「同一批段落 `id` 必须唯一」
    只读断言（`order` 并列时 `sort` 稳定与旧 prepend 语义方向相反，重复 id 会静默反转整组
    次序）；`mekaRuntimeInjectionBaseline.test.ts` 新增 4 组用例（第 11/12 组钉 D2.1 与 I6、
    第 13 组钉 resume 短路下 `Object.keys(opts)` 新增键顺序 = D2.2、第 14 组补 frozen + target
    补丁的 `vendorOptions` 键序），**原有 10 条快照用例一个字符未改**。
  - **验证（审查修复轮实跑）**：baseline **15 用例全绿**；
    `src/main/meka-injection` 16 用例、`mekaRuntimeInjection.test.ts` 30 用例、
    `src/main/meka-projects` 105 pass / 1 skipped 全绿；`pnpm --filter desktop run typecheck`
    通过；`pnpm test:runner` ⇒ 652 用例 / 644 pass / 8 skipped / 0 fail（同样需要上方
    bsdtar 环境备注）。审查修复的事实登记在
    `docs/dev-rules/meka-injection-layer.md` §7「与重构前的有意差异（D2）」。
- **同日追加：修复两处存量平台可移植性缺陷（测试数据写死 Windows 路径）**

  背景：`mekaRuntimeInjection.test.ts` 与 `meka-projects/__tests__/combatWorkflowPolicy.test.ts`
  里大量把项目路径写死成 `C:\Workspace\saga2\…`，而实现用 `path.resolve` / `path.join`
  推导权威路径再比较。Linux 上 `path.resolve('C:\\Workspace\\…')` 得到 posix 路径（且后续
  `path.join` 产生混合分隔符），因此这些断言在 Linux 上必然失败；两个文件都**无平台守卫**、
  也**不被 CI 排除**，而 `.github/workflows/ci.yml` 的 Linux unit shards（`ubuntu-latest`，
  `pnpm run test:workspaces --tier unit`）会跑 `apps/desktop` 单测。
  这是本次重构之前就存在的存量问题（两者都不在重构触及的文件清单里），经维护者确认后
  纳入本次交付。

  修法：测试内改为从模块级的 `path.resolve('C:/Workspace/saga2/saga2_project')` 基准根用
  同一套 `path.resolve` / `path.join` 链推导所有项目路径（`mekaRuntimeInjection.test.ts`
  新增 `saga2ProjectPaths()`；`combatWorkflowPolicy.test.ts` 新增 `SAGA2_*` 派生常量），
  **不降低断言强度、不跳过用例、不引入分隔符归一化**。

  验证：两文件在 Windows 上仍全绿（30 / 47）；用「`node:path` → `path.posix` +
  `process.platform = 'linux'` + `os.tmpdir() → '/tmp'」的语义模拟，
  `mekaRuntimeInjection.test.ts` 由 **3 失败 → 0**，
  `combatWorkflowPolicy.test.ts` 由 **11 失败 → 0**（均 47/47 / 30/30）。
  另有两处保留字面量并已核对原因：`C:\Program Files\PowerShell\7\pwsh.exe`（仅被正则识别
  程序名，从不 `path.resolve`）、Meka 技能快照根与 `.codex` 插件路径（纯字符串判据）。

  本次一并记录两个**未处理**的存量事实：
  1. `combatWorkflowPolicy.test.ts` 里以反斜杠形态给出的相对路径
     （`saga2_unity\Assets\…`）在 posix 语义下是**单个路径段**，
     `isTargetedCombatClientReadPath` 会相对 unity 根多出一层而误判 deny。实测中已用
     `path.relative` 派生绕开，但**实现未改**：真实 Linux 输入不会是反斜杠形态，实际影响
     待确认（属产品语义判断，不在本次范围）。
  2. `packages/maker-pi-manager` 的
     `session-registry.test.ts > env-file > spawn failure with survivor` 在完整门禁中稳定失败
     （期待 5s `KILL_CONFIRM_MS` 后 SIGKILL）。该包对 desktop 零依赖、与本次改动零引用，
     且在**未改动的 base repo（`meka/main`）**上同一用例 3/3 同样失败 ⇒ 存量问题，按
     「非本次修改引入的存量问题不得擅自修复」保持现状。
  3. 同期用 GitHub API 核实：**`meka/main` 的 `client-ci` 最近 4 次 push 均为 failure**，
     Linux unit shards（1/2、2/2）与 Windows unit shards（1/2、2/2）都失败在
     `Run client and package unit tests` 步骶。上面两处修复只消除本机可复现的 Linux 路径
     失败，**不保证 CI 转绿**（Windows 分片同样红，另有其它原因）。
- **规则落点（追加）**：上述两处平台可移植性修复属纯测试改动，按「文档同步」规则在本文登记
  验证现状；`mekaRuntimeInjection.test.ts` 所属注入层的契约见
  `docs/dev-rules/meka-injection-layer.md` 与白名单 **WL-16**。

- **交付前审查修复（同日追加，本节第二组）**：对最终 diff 做对抗性复核时用「把已删除的旧实现
  临时放回，与新实现跑同一套输入」的**差分**方式独立验证「行为零变化」，并顺带修掉若干非行为问题。

  - **P1-1（有意行为差异，登记为 D2.3）**：差分在 **1204 个输入组合**上发现 **39 例**不一致，
    全部集中在**抛错路径**且根因同一 —— 旧实现是**增量写**（持久绑定一读到就写 opts、resume
    短路的 `vendorOptions` 补丁与早段 prompt 在快照物化前就写），新实现是**原子写**（只有解析与
    物化全部成功才在 `mekaApplyPlan` 落地）⇒ 抛错时旧实现会留下"半个注入结果"，新实现 opts
    与调用前逐字节一致。**成功路径零差异**（不抛错的组合没有一个字节不同）。
    处置：判定原子写为本层有意语义（恢复增量写等于把 I/O 与写入重新交织，推翻解析/落地分层），
    登记为 D2.3 并新增 `mekaRuntimeInjectionBaseline.test.ts` 第 15 组 3 例（bootstrap 运行时配置
    抛错 / bootstrap 物化抛错 / frozen 物化抛错）钉住「抛错 ⇒ opts 零写入（键集合、键序、
    `vendorOptions` 对象引用、原始 prompt 全不变）」。`I6` 的有意副作用不受影响：非 Meka 的
    「只回填绑定后早返回」是**成功返回**路径，绑定照旧写入。
  - **P1-2（文档锚点失准）**：`meka-injection-layer.md` / WL-11 / WL-15 / WL-16 与本节里指向
    `mekaResolvePlan.ts` / `mekaApplyPlan.ts` / `mekaAgentMatrix.ts` 的**行号锚点大面积偏移**
    （根因：P1-B 把 `assertMekaUserPromptType` 插在文件顶部，之后又做过模块改名，插入前的行号
    被整体推后 18–24 行；例如形态 C 实际在 `:643` 而文档写 `:616`、`applyMekaInjection` 实际在
    `:82` 而文档写 `:67`）。`check:dev-docs` 与 WL 结构契约**都不校验行号**，指错了不会有任何
    自动化变红。处置：按实际实现逐条重算全部锚点，并在 `meka-injection-layer.md` 开头补
    「行号锚点的维护约定」说明其强度与维护责任。`mekaCombatPrompts.ts` 的锚点经核对全部正确。
  - **P2-1（命名对齐 §8）**：按 `engineering-conventions.md` §8「`meka/main` 上新引入的命名一律带
    `meka`」，把 6 个模块文件名改为 `mekaResolvePlan.ts` / `mekaApplyPlan.ts` /
    `mekaCombatPrompts.ts` / `mekaInjectionTypes.ts` / `mekaAgentMatrix.ts` /
    `mekaMcpRegistration.ts`；跨模块导出名原本已全部带 `meka`，层内私有 helper 有意保留短名
    （不跨模块、且逐行对照旧实现是本次重构的 review 方式）。例外面与理由见
    `meka-injection-layer.md` §0。
  - **P2-2（编号撞号）**：本节由 §6.47 改为 §6.48（与 `origin/meka/main` 的 §6.47 撞号），
    合入 `meka/main` 时因本地 §6.48 已被「项目目录被移走后项目页卡死」占用，最终定为
    **§6.49**；本节内与 `meka-injection-layer.md` / `meka-whitelist-verification.md` /
    §6.43 的交叉引用一并更新。
  - **P2-3（同义别名）**：删除 `MekaInjectionDeps` / `MekaInjectionResult` / `MekaTurnInjection`
    三个同义别名（真名被架空、别名只在本层内部流通），统一用
    `ApplyMekaRuntimeConfigDeps` / `AppliedMekaRuntimeConfig` / `CombatFollowupRuntimeContext`；
    `MaterializeSkillSnapshot` 改为从 deps 契约派生（`NonNullable<ApplyMekaRuntimeConfigDeps['materializeSkillSnapshot']>`），
    不再手抄同形签名。
  - **P2-4（冻结名副其实）**：`MEKA_AGENT_CAPABILITIES` 原先只在注释/测试里宣称「冻结」，
    实际只冻结了键数组；现补 `Object.freeze`（矩阵对象 + 每个能力条目），`agentMatrix.test.ts`
    的不可变用例同时断言三层。
  - **P2-5（接线断言脆弱）**：maker-host 接线契约原先用单行精确字面量 `toContain`，改个换行或
    逗号就误红、而真正的回归（改回枚举数组）并不会更早被发现；现改为「先剥注释、再归一化空白、
    按**调用形状**正则匹配」，并要求 `_mcpProviders` 的三个赋值**都**先于注册点（原先只查 `pi`）。
    它仍是源码级、非行为级判据，WL-16 已登记。
  - **P2-6（导出面收紧）**：`index.ts` 不再转出形态 A 的两个子步骤与层内计划类型
    （`MekaInjectionPlan` / `MekaInjectionInput` / `MekaSessionBindingPatch` /
    `MekaNativeSkillMount` / `MekaInlineMcpConfig`）—— 生产与测试都只走 `applyMekaRuntimeConfig`，
    转出去只会长出第二入口；保留的只有两个形态入口、两个 ID 解析口子与公共签名类型。
  - **验证（本节第二组实跑）**：`pnpm --filter desktop exec vitest run src/main/meka-injection
    src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts
    src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts
    src/main/meka-projects/__tests__/combatWorkflowPolicy.test.ts` ⇒ **5 文件 / 111 用例全绿**
    （agentMatrix 4、mcpRegistration 12、baseline 18、mekaRuntimeInjection 30、
    combatWorkflowPolicy 47）；`pnpm --filter desktop run typecheck` 通过；
    `pnpm check:dev-docs` 9/9；`node --test scripts/__tests__/meka-whitelist-contract.test.mjs` 5/5。
  - **环境性失败（登记，非本次引入）**：`pnpm test:unit:related` 报 **2 例失败**，均在
    `scripts/__tests__/hardcoded-color-audit.test.mjs`（第 11、14 例）。原因**不是代码**：本机
    `bash` 解析到 `C:\Windows\system32\bash.exe`（WSL bash，`x86_64-pc-linux-gnu`），WSL 侧
    默认**不继承 Windows 进程的环境变量**，而这两例把 `.github/workflows/ci.yml` 的 verify 汇总
    脚本（`test "$VERIFY_CHECKS_RESULT" = "success"`）交给 `spawnSync('bash', …)` 执行并断言
    退出码 —— 环境变量在 Linux 侧为空，因此 `success/success` 也返回 1。实测
    `bash -e -c 'test "$VERIFY_CHECKS_RESULT" = "success"'` 在本机对三种组合**全部返回 1**；
    在**未改动的 base repo（`meka/main`、工作区干净）**上同一文件同样 12 pass / 2 fail ⇒
    存量环境问题，按「非本次修改引入的存量问题不得擅自修复」保持现状。要本机跑绿需用 Git for
    Windows 的 bash（`C:\Program Files\Git\bin\bash.exe`）而不是 WSL bash。
  - **未处理（登记，不在本次范围）**：P2-1 的改名只覆盖本层新引入的文件名与跨模块导出名；
    上游 `origin/meka/main` §8 的完整准入核对（连同落后的 4 个提交 `7bc770ea2a` /
    `5b13bc9b4d` / `12ef942900` / `0601f7b8eb`）需要在把上游同步进 `meka/main` 时按
    `development-workflow.md` 第 4 节走一遍。

### 6.50 2026-09-22 项目/角色编辑改为「有变更才出现保存/取消」，并新增共享默认角色

**背景（两项用户可见调整）**

1. 项目详情和角色详情原先**常驻**呈现“保存”“取消”，即使没有任何编辑。用户看到两个永远
   可点的按钮，无法从界面判断“当前有没有未保存的改动”，也容易把一次无意义的保存当成必须
   动作。
2. 缺少一个“不做任何注入”的角色：用户想在项目里开一个和普通会话一样干净的对话时，只能选
   通用开发（自动挂载项目全部元数据、MekaDesign、Unity CLI、MCPRouter）或战斗开发（强制
   战斗 workflow），两者的提示词、技能和 MCP 都不是用户想要的。

**处理：编辑态由草稿与有效值的真实差异决定**

- 项目草稿新增独立基线 `projectBaseline`（上次读取或保存的有效值），与角色侧已有的
  `roleEffective` 对称。`stableKey()` 做**键序无关**的稳定序列化后再比较，因为草稿由项目文件、
  项目行和元数据列表多源拼装，键序不保证一致；用 `JSON.stringify` 直接比会把同值不同键序
  误判成“有变更”。
- `canSaveDraft = 角色侧 ? 角色有变更 : 项目有变更`；`canCancelDraft` 同口径。二者都只在
  **确有变更**时渲染。全新角色的空草稿自 `createRole()` 起即算有变更，新建流程不受影响。
- 所有结束编辑的路径都改走 `applyLoadedProject()`：加载、保存、元数据重新发现、取消。保存
  成功后用服务端返回的 `savedFile` 安装为新基线，按钮随即回到未编辑状态；取消用基线整体
  覆盖草稿并恢复元数据有效值。项目保存仍是一次 `saveProject` 写完整 `project.json`，不引入
  两阶段中间态。
- 元数据（`metadata` vs `metadataEffective`）只要有差异同样算项目有变更，因为元数据是项目
  保存载荷的一部分。

**处理：共享默认角色**

> ⚠️ **本小节以下几条 bullet 描述的旧契约已于 2026-09-23 被反转（以下为当日原状，保留不改写）**：
> 现状是默认角色**出厂全量** —— `useProjectDefaults` / `includeAllProjectMetadata` /
> `includeAllBundledSkills` 三个开关**全为 `true`**，且 `mcp` 显式含 `meka-design`；
> `meka-role:read-manifest` 走配置 IO 路径并返回**展开后的有效清单**（三层回退、不抛错），
> **不再是**「直接返回内存 manifest」。下文原句里的「不设置 `useProjectDefaults` 与
> `includeAllProjectMetadata`」「连项目级默认项都不会并入」「`read-manifest` 直接返回内存 manifest」
> 都只描述**当时**的契约，已被 **§11.26 / §11.27** 取代（反转的落点见 §11.27 **W10** 与 **F4**）。
> 本节**只追加本标注**，正文一个字未改。

- 稳定 ID 为 `<projectId>-default-role`（`mekaDefaultRoleId()`），`meka_roles.id` 是主键，
  因此“所有项目共用的默认角色”落成每个项目一行确定性 id 的内置行；SAGA2 的内置行 id 是
  `saga2-default-role`。
- manifest 由 `mekaDefaultRoleManifest()` 生成：无 `prompt` / `rules` / `skills` / `mcp` /
  `promptFragments` / `projectMetadataSelection`，且**不设置** `useProjectDefaults` 与
  `includeAllProjectMetadata`。后者是关键：项目 `roleDefaults` 仍然存在，只有显式 opt-in 的
  角色才会继承；默认角色因此连项目级默认项都不会并入。`runtimeConfig.resolveRoleFile()`
  对它短路，`migrateSAGA2CombatRoleSkills()` 等承载业务语义的迁移不作用于它。
- 它**没有包内 manifest 文件**：不给任何项目的 `.meka/project.json` 携带它，也就没有“用户
  编辑后写回项目文件”的路径。`meka-role:read-manifest` 直接返回内存 manifest；
  `meka-role:update` 对它返回 `MEKA_BUILTIN_READ_ONLY`（错误信息说明应复制成项目角色）。
  渲染侧 `roleReadOnly` 把角色面板全部字段置为 `disabled`，并**不渲染**保存按钮；内置角色
  本就不渲染删除按钮。基础信息区改用 `meka.defaultRoleDescription` 说明其语义。
- 可见性与默认选中：`meka_roles.sort_order` 用 `-1`（项目自有角色一律 `>= 0`），所以
  `ORDER BY sort_order, display_name` 让它排第一；同时 `pickDefaultMekaRole()` 在
  `NewMakerDraftRoute` 里**显式**优先选择它，不依赖排序在每条写入路径上都被保留。
  角色切换器仍列出该项目全部角色。
- 播种与迁移：`seedBuiltinMekaProjects()` 在播种内置项目后，为**所有**已登记项目补齐该行
  （用户新建项目不经过内置项目 upsert），语句与参数由 `MEKA_DEFAULT_ROLE_UPSERT_SQL` /
  `mekaDefaultRoleUpsertParams()` 单一来源提供，新建项目走
  `ensureMekaDefaultRoleRow()` 立即建行。冲突子句带 `meka_roles.is_builtin = 1` 守卫，用户
  自有的同名行不会被接管或覆盖；重复播种幂等。
- 会话语义：仍是 Meka 任务——`workspace_kind=meka`、绑定项目与工作目录，`[MEKA_ROLE_CONTEXT]`
  照常注入角色 id 与展示名；只有角色级注入为空。这是“最接近普通会话”的做法，同时不破坏
  项目分组和既有 Meka 会话的持久绑定链路。**平台基线仍然存在**：`platform-capabilities`
  平台技能与 `mcp-router` 平台 MCP 由 Host 对每个普通 Meka 任务注入，因此运行期的技能快照
  与 MCP 集合不是空的；「默认角色生效」的判据是**总集合等于平台基线**，不是集合为空。
  对应用户可见文案也据此措辞（写“角色本身不附带任何提示词/技能/MCP”，不写“运行期没有
  技能/MCP”），否则会与实测行为矛盾。

**修复记录（P1，本轮审查发现后已修）**

- 问题：初版把共享默认角色**加在**新建项目的旧起始角色旁边。`createProject` 在项目目录没有
  `.meka/project.json` 角色快照时调用 `ensureDefaultMekaRole(id)`，创建了一个**可编辑、空**、
  展示名为“通用”的自定义角色；随后又插入共享默认角色。结果是每个新建项目出现两个几乎相同
  的空角色，其中“通用”是本次改动后的遗留物（改动前它才是该项目的默认角色），且新建时会
  `pickDefaultMekaRole()` 选中“默认角色”，用户不会去用“通用”。
- 修复：删除 `createProject` 里的 `else { ensureDefaultMekaRole(id) }` 分支，并删除随之失去
  引用的 `ensureDefaultMekaRole()`、`createDefaultMekaRoleManifest()` 与
  `DEFAULT_MEKA_PROJECT_ROLE_DISPLAY_NAME`（全仓再无引用，已 grep 确认）。共享默认角色是
  每个项目唯一的起始角色保证，因此“项目一定有至少一个角色”的不变量不受影响。
- 兼容边界：**不改动也不删除存量数据库里已有的“通用”角色行**——它可能已被用户编辑过，
  静默删除等于丢用户数据。只有“今后不再自动创建”这一条变化。
- 回归防护：`mekaProjectsImport.test.ts` 断言新建项目时 `ensureMekaDefaultRoleRow` 被调用、
  而 `ensureDefaultMekaRole` 未被调用（该导出已从模块删除，但 mock 刻意保留同名导出，使
  「旧分支被加回来」这种回归由断言直接失败，而不是靠 undefined 调用的 TypeError 兜住）。
  `createMekaRole` 未被删除，导入带快照的项目仍会调用它。

**验证（本次实跑）**

- `pnpm --filter desktop run typecheck` 通过。
- 定向实跑（第二轮审查修复后）：`vitest run --project standard` 覆盖
  `builtinMekaSeed` / `mekaDefaultRole`（新增）/ `mekaProjectsImport` /
  `runtimeConfig.integration` / `MekaProjectRoleEditorRoute` ⇒ **39 用例全绿**
  （6+3+6+6+18；无 skip）。
  > **（2026-09-23 W25 批次追加标注，原句不改写）**：这是**当次实跑**的历史记录，不是当前规模。
  > 其中 `runtimeConfig.integration` **已于 2026-09-23 更名为 `runtimeConfigProjectFiles.test.ts`**；
  > 各文件当前条数（W25 逐条重数）：`builtinMekaSeed.test.ts` **11 条**、
  > `mekaDefaultRole.test.ts` **7 条**、`runtimeConfigProjectFiles.test.ts` **7 条**、
  > `MekaProjectRoleEditorRoute.test.tsx` **25 条**（`mekaProjectsImport.test.ts` 未在本轮重数，
  > 当次记录为 6 条）。**W25 批次未跑任何门禁**，上面的 39 用例全绿不构成本批证据。
- 新增回归测试（补第一轮审查指出的「不变量无守护」）：
  - `builtinMekaSeed.test.ts` 新增守卫分支用例：在派生 id 上放一个 `is_builtin = 0`
    的用户自有行，播种**不得**接管或改写它（旧用例只覆盖 INSERT 与「已是内置行」的
    DO UPDATE 两条分支，保护分支从未被执行）；
  - 新增 `src/main/meka-projects/__tests__/mekaDefaultRole.test.ts`：通过**真实注册的 IPC
    handler** 验证默认角色的只读契约——`read-manifest` 返回内存 manifest 且不触碰缺失的
    包内文件、`update` 抛 `MEKA_BUILTIN_READ_ONLY` 且不落盘、`delete` 按内置角色拒绝。此前
    这两处拦截器完全没有测试，而它们都是承重的（包内 `<id>.json` 不存在，
    `readBuiltinRoleManifest` 会抛错）。**位置是刻意的**：`src/main/localDb/**` 被 desktop
    `unit` tier 排除、`db` tier 又是 `status: 'manual'`，放在模块旁边会让该不变量在 CI 与
    提交前门禁里无人守护，因此放在 unit tier 的 `meka-projects/__tests__/`（与
    `mekaProjectsImport.test.ts` 同款 mock 手法）。
- 逐项测试证据：
  - `builtinMekaSeed.test.ts` 断言 SAGA2 三行（默认角色排第一）、用户自有项目拿到默认角色行、
    自有角色行不被改写、重复播种幂等、保留项目 id 仍不被内置角色污染；
  - `runtimeConfig.integration.test.ts` 新增「共享默认角色不产生任何角色级注入」：同一份带
    `roleDefaults.rules` 与项目元数据的 `project.json` 下，默认角色解析出
    `promptText: ''`、`skills: []`、`mcp: []`、`policyProviderRefs: []`，而
    `general-development` 仍能读到 `# Project default rule` —— 反向对照证明该空结果不是空跑；
    > **（2026-09-23 W25 批次追加标注，原句不改写）**：该文件**已于 2026-09-23 更名为**
    > `runtimeConfigProjectFiles.test.ts`（同一次改动里另一部分生产侧 `projectReferences` 断言
    > 被拆到 unit 层新文件 `runtimeConfig.projectReferences.test.ts`）。上面这条当日记录里写的
    > 「默认角色解析出 `promptText: ''`、`skills: []`、`mcp: []`」是**改动前**的默认角色契约，
    > **已被反转**（现为出厂全量，见 §11.26 / §11.27 D2.4），此处只作历史保留、不得当现状读。
  - `MekaProjectRoleEditorRoute.test.tsx` 覆盖：未编辑时没有保存/取消按钮、编辑后出现、
    取消恢复并回到无按钮状态、角色取消不写库、默认角色全部字段 `disabled` 且无保存/取消
    按钮、以及从新建角色草稿切到只读默认角色后不留任何按钮。**已登记限制**：最后一条断言
    的是**稳定态**（放弃的新角色草稿不得留下按钮）；点击与 role effect 之间那一帧虽然由
    `canCancelDraft` 的 `!roleReadOnly` 覆盖，但 testing-library 会先 flush effect，
    该帧无法从 DOM 断言，故未作为可判别用例——不要把它当成「该帧已被测试」。
  - `mekaProjectsImport.test.ts` 断言新建项目即调用 `ensureMekaDefaultRoleRow(created.id)`，
    且旧的 `ensureDefaultMekaRole` 未被调用（它已从模块删除，mock 仍保留该导出，因此一旦
    有人重新加回旧分支，断言会直接失败而不是抛 undefined）。注意 `createMekaRole` **没有**
    被删除：导入带角色快照的项目时仍走它；只有「无快照的新建项目」这一条路径不再创建那个
    额外的空角色。
- 文档与文案门禁：`node --test scripts/__tests__/meka-whitelist-contract.test.mjs
  scripts/__tests__/dev-docs-contract.test.mjs` 14/14 通过；`pnpm check:i18n` 五语 10308 key 一致；
  `pnpm check:i18n-glossary` 无新增违规；`pnpm check:design-colors` `unexpected: 0`（1 例
  `report/visible-layer-radius` 是既有「配置不可用」徽章的**非阻断报告项**
  ——`disposition: 'report'`，`unexpected: 0`；该徽章在本次改动前就位于同一行
  （`git show HEAD:…MekaProjectRoleEditorRoute.tsx`），非本次引入。**注意**：它没有单独的
  登记台账文件，此前写成“已登记报告项”不准确，故按报告项口径如实描述）。
- `scripts/meka-session-smoke.mjs` 增加默认角色识别：`WL-11.6` 过去把“找不到包内角色清单”
  当失败；默认角色刻意没有清单，现改为按其契约断言。**断言口径**：默认角色没有的是*角色级*
  注入，Host 平台基线照旧存在（`mergePlatformMcp` 注入 `mcp-router`、
  `resolveMekaPlatformRuntimeSkills` 提供平台技能，因此仍会冻结一份技能快照），所以断言是
  「`workflow=null`、`skillsCount === platformSkillsCount`、MCP 集合除平台基线外为空、
  快照技能数等于 `platformSkillsCount`」，**不是**「mcp/skills 为空、无快照」——后者会误报。
  `WL-11.1` 同步改为断言默认角色的**身份**（库里存在 `<projectId>-default-role` 且 chip 等于
  其展示名），不再断言「列表第一项」，其余按位置取角色的回退改用 `defaultRoleOf()`。
  **触发默认角色反向断言需要显式指定角色**：`WL-11.6` 取
  `ctx.role ?? defaultRoleOf(catalog)`，而 `ctx.role` 由 `WL-11.2` 从
  `--role` 或 `roles[1]` 决定；默认执行路径落到「通用开发」，因此要实跑默认角色契约必须用
  `--role 默认角色`（见 `meka-whitelist-verification.md` WL-11 的重跑命令）。
  该脚本本次**未实跑**（需要真实已登录 Electron + 真实模型轮次）。

**第二轮审查（修复后再审）**

对第一轮修复做独立复验：**无 P0/P1**，6 项修复均被确认正确（P1 去重角色、五语文案口径、
渲染侧注释/只读/import 合并、smoke 脚本、新增测试、文档）。第二轮另指出 10 项 P2，已按
「能验证的就修，不能验证的就如实登记」处理：

- **已修**：
  - _tier 覆盖（最重要）_：新增的只读契约测试原放在 `src/main/localDb/ipc/__tests__/`，
    而 `src/main/localDb/**` 被 desktop `unit` tier 排除、`db` tier 是 `status: 'manual'`
    ⇒ 该不变量在 CI 与 `test:unit:related` 里都无人守护。已移到 unit tier 的
    `src/main/meka-projects/__tests__/mekaDefaultRole.test.ts`。
  - `mekaProjectsImport.test.ts` 的 mock 不再导出 `ensureDefaultMekaRole`，导致
    `not.toHaveBeenCalled()` 永不失败；已恢复该 mock 导出，使断言重新承重。
  - WL-11.10 的「必须对所有已登记项目存在」与守卫用例（派生 id 被用户自有行占用时
    静默跳过）冲突；已补例外说明，并把新测试补进锚点列表。
  - 台账汇总表仍写「通用开发/战斗开发 2 个角色」；已改为「每项目 1 个共享默认角色 +
    SAGA2 的 2 个业务角色」。
  - `NewMakerDraftRoute.tsx` 的引用行号偏移（`865-918` → 实际 `868-887` / `893-918`）；
    已更正。
  - 用例总数 `38` → `39`（6+3+6+6+18）。
  - `ensureDefaultMekaRole` / `createMekaRole` 被并列为「均未被调用」，而后者未删除且仍被
    导入路径调用；已拆开表述。
  - smoke 脚本 `pick()` 改为按键边界锚定正则（原写法在字段名大小写变化或出现以
    `skillsCount` 结尾的新字段时会误配）；删除只赋值不读取的 `ctx.defaultRole`。
    > 注：复核后确认原正则**当前并不误配**（日志字段是 `platformSkillsCount`，大写 S），
    > 故这是防御性加固而非现存缺陷——已在代码注释里按此口径写明，不夸大。
- **如实登记、未改**：
  - 渲染侧「切到只读默认角色时不留 Cancel」这条用例断言的是稳定态，无法判别
    `!roleReadOnly`（testing-library 先 flush effect）；已改测试名与注释说明限制，
    并把该限制登记进「逐项测试证据」。
  - `apps/desktop/src/main/maker-ipc/register.ts:11069` 仍把 SAGA2 Orca-lead 会话的
    null 角色兜底为 `general-development`，**不使用共享默认角色**。这是**存量行为**、
    与草稿路径不同，按「非本次引入不得擅自扩大范围」保持现状并在此登记，供后续裁决。

**存量失败（登记，非本次引入，未修复）**

按「非本次修改引入的存量问题不得擅自修复」保持现状，仅报告证据与影响：

| 失败文件 | 现象 | 归因 |
| --- | --- | --- |
| `localDb/__tests__/drizzle-proxy-perf.test.ts` | `SqliteError: no such column: "context_window_runtime"` | 该 benchmark 用手写 `CREATE TABLE sessions` 夹具且不跑 migration；`context_window_runtime` 是上游新增列，其夹具未跟上。已在 `2026-09-18-origin-main-to-meka-main.md` 以同一根因登记过（那次修的是另一个夹具）。与 Meka 无关（该文件 Meka 引用数 0）。 |
| `cindy-make/__tests__/runtimeVersion.git-integration.test.ts` | `git` 子进程退出码 128 | `git-integration` project，需要专用资源锁与真实 Git 状态；不走 `test:unit` 门禁。与 Meka 无关（Meka 引用数 0）。 |
| `cindy-make/__tests__/sourceRevisions.git-integration.test.ts` | `Git source operation failed` | 同上。 |
| `reviewer/__tests__/reviewSubmoduleIdentity.git-integration.test.ts`（3 例） | submodule 指纹与预算断言失败 | 同上；依赖真实 submodule 工作区状态。 |

**环境性失败（登记，非本次引入）**

- `pnpm test:unit:related` 仍在 `scripts/__tests__/hardcoded-color-audit.test.mjs` 的第 11、14 例
  失败，原因与 §6.49 已登记的一致：本机 `bash` 是 WSL bash，不继承 Windows 环境变量，而这两例
  把 `ci.yml` 的 verify 汇总脚本交给 `spawnSync('bash', …)` 并断言退出码。两项检查只读
  `.github/workflows/ci.yml`、`package.json` 与设计令牌，本次改动均未触及。因 `test:runner`
  先失败，`test:unit:related` 没有继续跑 desktop 单测层，故本次以直跑 desktop vitest（上条全量
  套件）作为桌面层证据。

**未验证（如实登记）**

- 未在真实 Electron 里目检 Light/Dark 下按钮的出现/消失与默认角色面板；`desktop:session-smoke`
  （WL-11.1/WL-11.2/WL-11.6/WL-11.8）未实跑。`meka-whitelist-verification.md` 的 WL-11 系列
  已按新契约更新期望值并新增 WL-11.10 不变量，但**尚未重新实跑取得新证据**。
- 升级用户的既有库：默认角色行由启动播种补齐，未做“升级后首次启动”的实机验证。

### 6.51 2026-09-22 内置 SAGA2 默认关闭正式流程（`workflowType: jira` → `none`）

**变更**：`apps/desktop/resources/meka/projects/saga2/project.json` 的内置基线由
`workflowType: "jira"` / `formalWorkflowEnabled: true` 改为 `workflowType: "none"` /
`formalWorkflowEnabled: false`。即**默认的 Meka 助理只在 SAGA2 下提供普通对话**。

**为什么两处都要改**：`formalWorkflowEnabled` 并不独立生效——`projectConfig.ts` 的
`normalizeMekaProjectFile` 用 `formalWorkflowEnabled = workflowType !== undefined &&
workflowType !== 'none'` **派生**它（读取时覆盖文件里的值）。所以功能上只需改 `workflowType`；
文件里同时把 `formalWorkflowEnabled` 改为 `false` 是为了让基线自身不出现
「启用=true ／ 类型=none」这种自相矛盾的状态，避免读原始 JSON 的人（含测试与后来维护者）
被误导。二者不会漂移：前者是唯一真值源，后者是派生结果。

**用户可见后果**（`MekaAssistantSection` 的 `formalWorkflowActive` 判据要求
`formalWorkflowEnabled === true` 且类型带对应标识）：

- SAGA2 项目行不再出现「正式流程 / 普通对话」子分组，其会话回到扁平列表；
- 项目作用域新建入口只剩「在 SAGA2 中新建普通对话」，「在 SAGA2 中新建正式流程对话」消失；
- 正式会话创建被 Main 拒绝（`sessions.ts` 校验 `project.workflowType === provider.type`，
  `mekaFormal.ts` 显式拒绝 `workflowType === 'none'`）——这是**一致的**拒绝，不是半开状态；
- 已存在的正式会话数据不受影响（`is_formal` 与冻结事项仍在库中），只是在侧栏不再单独分组。

**兼容边界**：

- **只改内置基线**。用户若已在 `<P4 根>/.meka/project.json` 保存过 SAGA2 配置，该文件优先
  （`readProjectConfigState` 返回 `source: 'project'`），其 `workflowType` **不会**被本次改动
  覆盖；要跟随基线需用户显式保存或执行「重置项目」。因此本改动不等同于「所有现有用户立刻
  失去正式流程」，需在验收时区分 fresh 与已有覆盖两种 profile。
- `jiraProjectKey: "SAGA"` **保留**在基线里：`none` 状态下不下发、界面不显示（Jira Key 输入框
  只在 `workflowType === 'jira'` 时渲染），用户改回 `jira` 时立即可用，无需重新填写。
- 未改 schema、未改 migration、未改 provider 合同，因此不需要 DB migration，也不影响
  「正式流程选择器 / 事项冻结 / 快照」链路本身的能力。

**同步的文档与测试**：

- `apps/desktop/src/main/meka-projects/__tests__/projectConfig.test.ts` 的
  「loads bundled SAGA2 …」用例原先钉住 `workflowType: 'jira'`，已改为断言
  `workflowType: 'none'` **并同时断言 `formalWorkflowEnabled: false`**——后者锁住「派生」这条
  约定，避免将来有人只改 `workflowType` 而误以为派生会失效。
- `docs/dev-rules/meka-whitelist-verification.md` WL-3.2 补「基线变更」说明，保留 2026-09-14
  改动前的实机证据并标注其时效。
- `docs/product-rules/meka-skills.md` 不含该项目的正式流程开关描述，无需改动。

**验证（本次实跑）**：`pnpm --filter desktop run typecheck` 通过；
`vitest run --project src/main/meka-projects/__tests__/projectConfig.test.ts` **19/19 通过**。

**未验证（如实登记）**：未在真实 Electron 中目检 SAGA2 侧栏子分组消失与新建入口收敛；
`pnpm desktop:session-smoke` 未实跑（其 `WL-3.2` 只断言「至少有一个入口」，预计不会变红，
但记录的入口清单会收敛为只剩普通对话，重跑时需按新证据更新）。

### 6.52 2026-09-22 `.cshare` 分享包携带 Meka 绑定身份，导入端在本机重新解析

**背景/问题**：Meka 任务此前**无法**通过会话分享（`.cshare`）留住项目/角色绑定。
`manifest.json` 里没有承载绑定身份的段，导入端只能按普通项目任务落库——导出方是
「SAGA2 / 战斗开发」的任务，导入方拿到的是没有角色、没有角色技能、没有角色 MCP 的普通任务，
而且**没有任何提示**（静默降级）。同一份包里两个文件还互相矛盾：`manifest.json` 写
`workspaceKind: 'project'`，而 `session.json` 快照写原始 `'meka'`。

**处理**：

- 格式定义：`session-share/xdtshareFormat.pure.ts:260` 新增**可选**顶层段
  `XdtshareMekaManifest`（`projectId` / `roleId` / `legacyRole` / 可选 `target` / 可选
  `formal`）；`:243` 定义 `XdtshareMekaLegacyRole`（`planner`/`artist`/`programmer`/`tester`），
  `:246` 定义正式流程快照类型，`:297` 把它挂进 `XdtshareManifest`。
  `validateMekaSection:438` 按与 `orca` 段同口径做字段级校验，坏字段 ⇒ `SHARE_FILE_INVALID`
  拒整包——绑定身份读错比拒读危险得多。
- 导出：`sessionShareExport.ts:694-695` 只对 `workspace_kind === 'meka'` 的行构造该段
  （`buildMekaSection:827`）。`coarseWorkspaceKind:817` 把 `'meka'` 归一成 `'project'`，
  于是 `manifest.json:711` 与 `session.json:786` **写同一口径**，矛盾消失。
- 版本：`formatVersion` 标记 **2**（`sessionShareExport.ts:699-701`：orca 段**或** meka 段存在
  即取 `XDTSHARE_FORMAT_VERSION`）；`minReaderVersion` **刻意不抬**（`:705` 只看
  `orcaSection`，普通包与 Meka 包都保持 `XDTSHARE_MIN_READER_VERSION = 1`）。
- 导入解析：新增 `session-share/mekaShareBinding.ts`。`resolveShareMekaBinding:125` 在
  **导入机**重新解析（只读，不写库）：同一个 `getMekaProjectById` 读项目（`:150`，含
  `additionalPaths`），角色必须存在**且属于该项目**（`:155-171`），工作目录用同一个
  `resolveMekaProjectWorkspacePath` 算（`:175-177`，内置 SAGA2 项目走 meka-settings 的
  P4 根目录）。
- 预览同源：`sessionShareImport.ts:151-155` 让 inspect / unlock 也走同一次解析
  （调用点 `:229`、`:238`、`:247`），向导据此显示本机解析结果
  （`SessionShareImportWizard.tsx:200-203`、`:362-400`）。
- **全有或全无**：解析失败按 `ShareMekaUnavailableReason`（`mekaShareBinding.ts:32-42`：
  `project-missing` / `role-missing` / `workspace-unresolved` / `legacy-scope` / `error`）
  降级为**普通任务**，并把丢什么作为 note 回传（`sessionShareImport.ts:1466` 的
  `SHARE_MEKA_LOSS_NOTES`，push 于 `:630`）。**绝不半绑定**：运行期
  （`meka-injection/mekaResolvePlan.ts:448-450`）对 `workspace_kind='meka'` 但缺
  project/role 的行直接抛 `Meka session requires a project and role`。
- 落库：导入事务里的 INSERT 保持粗粒度 `'project'`，提交后由**一条 UPDATE**
  `applySharedMekaBinding`（`sessionShareImport.ts:1483`，调用点 `:992`）一次性写
  `workspace_kind='meka'` + `meka_project_id` + `meka_role_id` + 本机解析出的 `extra_dirs`
  + 冻结的 `is_formal`/`formal_*` + `meka_target_json`，并把 `meka_role` 遗留列显式清空。
  写失败不回滚已提交的导入（历史已在库里），只降级成普通任务并改记 `mekaBindingFailed`
  （`:993-1003`）。

**兼容边界**：

- 包内**只有身份**（project/role id 与历史事实）。**不携带**：每会话技能快照、项目/角色
  配置内容、P4 绝对路径、MCPRouter 凭证——随包携带会把导出机的目录结构与密钥一并带出去。
  导入机按本机角色重新取值；**首次启动时会按本机角色重新冻结技能快照**
  （`meka-injection/mekaResolvePlan.ts:506` 物化、`:593` `nativeSkillMount`）。
- `additionalPaths`（额外只读目录）不随包携带，导入机按**本机**项目配置重取
  （`mekaShareBinding.ts:203-211`），与新建 Meka 任务时 `sessions:create` 的合并语义一致。
- 工作目录不再要求用户选：绑定可恢复时 `needWorkdir === false`
  （`SessionShareImportWizard.tsx:202`），main 侧忽略传入的 `workingDir`
  （`sessionShareImport.ts:429-430`），且**不套 worktree**（`:660`：Meka 任务被排除在
  `opts.useWorktree` 之外——它跑在 P4 视图目录上，套 worktree 会让 P4 视图与任务目录不一致）。
- **旧读端照常可读**（这是刻意的）：不认识 `meka` 段的读端把包读成普通任务，
  **这正是本次要消除的静默降级**。故意不抬 `minReaderVersion` 的理由：该段只带身份、
  不带配置内容与绝对路径，旧读端跳过它不引入错路径或凭证，抬门槛换不来安全、只会让旧版本
  拒读。对照：`orca` 段必须抬到 2，否则旧读端会静默丢掉全部 Worker。
- **Orca 协同包只绑 lead**：`meka` 段描述顶层会话，Worker 会话行不带各自绑定
  （`xdtshareFormat.pure.ts:294-297`）。**Meka lead 的 Orca Worker 因此不被绑定**——
  现状事实，不是遗漏。
- `legacyRole` **携带但不恢复**：运行期无法安全重建遗留四角色会话；`saga2` 且没有角色时
  运行期会**自行派生** `general-development`（`mekaResolvePlan.ts:444-447`），
  导入端**刻意不复制**这条派生（`mekaShareBinding.ts:134-147` 只把它记成 `legacy-scope`
  降级原因）。

**已知限制（有意取舍 + 可选后续项）**：绑定由导入事务**提交之后**的一条 `UPDATE` 写入
（`sessionShareImport.ts:990-1004`，仍在同一会话 route lock 内，`:960`）。让它成为事务的一部分
需要改动三个 DB 入口点，而它们都在本次改动范围之外：

- `localDb/worker/opHandlers/tx.ts:2731-2737`（`session.importShare` 的 INSERT 固定列清单）；
- 它的孪生 `localDb/client/WorkerThreadTransport.ts:1181-1182`（同一条 INSERT 的 worker 线程版）；
- `localDb/client/tx/types.ts:482-513`（`SessionImportShareSessionRow`）。

取舍理由：在那条 UPDATE 与事务提交之间崩溃，留下的是一个**完整的普通任务**，不是半绑定行，
也不会留下损坏数据（运行期只拒绝半绑定行，不拒绝普通任务）。把它原子化（把 Meka 身份列加进
INSERT 的固定列清单）列为**可选后续项**，未纳入本次。

**验证现状**：

- 本节全部代码级断言来自**阅读当前工作树源码与 diff**，属于 documented-only。
- 随改动**新增**的自动化用例（**已存在但本节登记人未运行**，不对其结果做断言）：
  `session-share/__tests__/sessionShareImport.test.ts`（`:1731` 起 10 条：可解析包导入真 Meka
  任务 / 项目缺失 / 角色缺失 / 角色属于别的项目 / P4 根未配置 / 遗留包 / 绑定写入失败 /
  无 `meka` 段的包行为不变 / 导出→导入往返保住绑定 / 协同包只绑 lead）、
  `sessionShareExport.test.ts`（3 条）、`xdtshareFormat.pure.test.ts`（2 条）。
- 本节登记人**只运行了两个文档契约测试**（`scripts/__tests__/dev-docs-contract.test.mjs` 与
  `scripts/__tests__/meka-whitelist-contract.test.mjs`，14/14 通过），**没有运行**任何仓库门禁
  （typecheck / 单测 / lint），也没有跑 `test:unit:related`。

**未验证项**：

- 上面新增的单测是否全绿：**未运行**。
- 真实 Electron 里的端到端往返（导出一个真 Meka 任务 → 另一 profile 导入 → 首次启动确认
  绑定到本机项目/角色并重新冻结技能快照）：**未实机验证**。
- 「旧版本客户端读同一 Meka 包得到普通任务、新版本得到 Meka 任务」的跨版本对比：**未验证**
  （需要两个客户端版本）。
- `desktop:session-smoke`：**未实跑**。

### 6.53 2026-09-22 删除已死的战斗「方案审批」机制（零生产调用方，行为不变）

**背景/问题**：`meka-projects/combatWorkflowPolicy.ts` 里有一整套「方案审批」机制：
`evaluateCombatPlanReview` / `markCombatPlanApproved` 两个导出、`[SAGA2_COMBAT_SOLUTION]`
包络契约（8 个必填字段）、以及工具执行路径上的方案审批 deny 分支。它是**死代码**：
`apps/**` 与 `packages/**` 的生产代码**零调用方**，只有它自己的单测 import 过；而且那条
deny 在运行期**不可达**。

**处理**（删除范围全部在 `apps/desktop/src/main/meka-projects/combatWorkflowPolicy.ts`）：

- `markCombatPlanApproved`（原 `:185`）与 `evaluateCombatPlanReview`（原 `:196`）导出函数**删除**；
- `PLACEHOLDER_VALUE` 占位词正则（原 `:78-79`）删除——只被 `evaluateCombatPlanReview` 使用；
- `CombatVendorOptions` 的 `mekaCombatExecutionMode` 字段声明（原 `:89-90`）删除
  （该键仍由注入层写在 `vendorOptions` 上，但本文件不再有读取方）；
- 工具执行路径上的方案审批 deny 分支（原 `:1819-1824`：`mekaCombatPlanApproved !== true &&
  mekaCombatExecutionMode !== 'autonomous-user-request'` ⇒ deny）**删除**；
- `__tests__/combatWorkflowPolicy.test.ts` 里对应用例删除/改写，文件用例数
  **47 → 46**（**本节删除动作完成时的 `it(` 计数 46**，2026-09-22；同日后续批次把该文件推到
  **55 项**，见 §6.57——「46」是本节时点的事实，不是当前值）。

**为什么那条 deny 不可达**：`mekaCombatExecutionMode` 在会话创建与 resume 两条路径上都被
**强制写**成 `'autonomous-user-request'`：bootstrap 路径
`meka-injection/mekaResolvePlan.ts:548-553`、resume 短路路径 `:306-317`。因此那个 `&&` 的右项
恒为 false，deny 永不触发。

**为什么可以删（生产行为不变）**：

- 被删的两个导出：在 `HEAD` 上 `git grep` 只命中
  `apps/desktop/src/main/meka-projects/__tests__/combatWorkflowPolicy.test.ts`
  （import 于 `:40`/`:45`，调用在 `:912`/`:1857`/`:1906-1933`/`:1961`/`:2182-2187`/`:2493`），
  生产代码零引用；
- 被删的 deny 分支不可达（见上），删除它不改变任何可达输入下的返回值。

**`mekaCombatPlanApproved` 保留**（不是同一次删除）：该键仍被注入层写入——
`mekaResolvePlan.ts:311`、`:738`、`:768` 在切换目标 / 进入表范围 / 歧义态时把它写回 `false`。
**2026-09-22 现状更正**：本节原文写「`combatWorkflowPolicy.ts:1422-1427` 的
`shouldBoundLeadEvidence` 以 `options.mekaCombatPlanApproved === true` 作为『不再限制 Lead 取证
预算』的条件之一，调用方是 `leadEvidenceBudgetDecision:1429`」——**这两个函数与整套 Lead 取证
预算门禁已在 §6.56 中整体删除**，策略层对 `mekaCombatPlanApproved` 只剩
`CombatVendorOptions` 的类型声明（`combatWorkflowPolicy.ts:83`），**没有任何读取方**。该键因此
既不是写操作审批，也不再是任何预算的放行条件；保留它只是为了避免改动注入层补丁形状（I2 键序
契约）。**删掉的只是「写它的那个函数」与「读它做写操作门禁的那条 deny」，以及后来的预算读取方，
不是这个键。**

**删除导致的锚点失效（已按当前文件重新推导，前移 114 行）**：

| 文档 | 原锚点 | 现锚点 |
| --- | --- | --- |
| `meka-whitelist-verification.md` WL-4.2.3 | `combatWorkflowPolicy.ts:1405-1441` | `:1291-1327` |
| 同上（三者全等判定） | `:1425-1435` | `:1311-1321` |
| 同上（`combatServerDispatchRequest` 尾部） | `:1384-1389` | `:1270-1275` |
| `meka-whitelist-verification.md` WL-15（冻结路径形状门） | `combatWorkflowPolicy.ts:779` | `:665` |
| `meka-injection-layer.md` §5 I5（同上） | `combatWorkflowPolicy.ts:779` | `:665` |

（`looksLikeCombatServer` 现为 `:1291`；`authorizeCombatServerDispatch` 现为 `:1297-1333`，
三者全等判定现为 `:1321-1327`；冻结路径形状门 `isMekaSkillSnapshotEntrypoint` 现为
`:662-668`，其中正则 `:665`。）

> **2026-09-22 二次漂移更正**：上表与上面这段是 §6.53 删除动作完成时的锚点；同日 §6.56 批次又在
> `combatWorkflowPolicy.ts` 上增删了约 500 行，这些锚点**第二次失效**。按当前工作树复核（2026-09-22）：
> `isMekaSkillSnapshotEntrypoint` 在 `:784`（原记 `:662-668`，正则原记 `:665`）、
> `looksLikeCombatServer` 在 `:1779`（原记 `:1291`）、`authorizeCombatServerDispatch` 在 `:1785`
> 起、三者全等判定在 `:1805-1815`（原记 `:1297-1333` / `:1321-1327`）、
> `combatServerDispatchRequest` 尾部在 `:1730` 起（原记 `:1270-1275`）。引用这些位置时以本段为准；
> 上表保留为 §6.53 当时的推导记录，**表里给 `meka-whitelist-verification.md` / `meka-injection-layer.md`
> 的「现锚点」列同样已失效**，改动这两份文档的锚点需按同一批重新推导。

**同步修正的失效描述**（原文把已删除的机制当成活的行为）：

- `docs/product-rules/meka-skills.md` 的 Host 门禁段（原 `:488-502`）：删除
  `[SAGA2_COMBAT_SOLUTION]` 包络与 8 个必填字段、「方案未批准时仍只允许只读」、
  「方案批准只解锁批准范围内的写入」、「方案卡批准后每次写前复检三项环境」等已不存在的门禁，
  改写为现行事实：写操作门禁由**第一条证据顺序（老版技能导出回执）→ 环境三链路依赖门 →
  服务器能力状态机 → 范围与只读边界**构成，没有「方案批准」这一环。
- `docs/product-rules/meka-skills.md:433`：`dispatching` / `pending` 状态下被拒的清单里
  「方案审批」已不存在，改为准确的「实施与探索调用」表述。
- `docs/product-rules/meka-skills.md:679`：切换技能 ID 时被清空的旧目标状态里
  「方案批准」已不存在，改为实际被清空的键（导出尝试 / 导出完成 / 服务器能力状态）。
- `docs/dev-rules/maker-core-and-agent-behavior.md:432`：「门禁只位于工具和**方案审批**边界」
  → 「门禁只位于**工具裁决**边界」；`:435` 的测试要求里「方案缺失结构不能批准、批准事件只在
  用户允许后发生」两条随机制消失，改写为现行需覆盖的判据。
- `docs/migrations/xdmaker-meka-to-cindy.md` §4.4（`:647`，**活文档**）：
  `dispatching` / `pending` 拒绝项里的「方案审批」→「实施调用」。
- `docs/migrations/xdmaker-meka-to-cindy.md` §6.34（`:2350`/`:2353`）与 §6.35（`:2488`）
  以及 §11.3（`:2797-2811`）：这三段是**历史记录**（2026-08-19 / 08-20 / 09-01 当日事实），
  原文保留，各加一条时效注记指向本节。
- `docs/product-rules/saga2-design-combat-skill-followups.md:239`：该行是 2026-09-02 的定向
  验证记录，原文写 `combatWorkflowPolicy` **31 项**。2026-09-22 复核该文件实为 **46 项**
  （`it(` 计数，见上），已就地更正为「31 项（2026-09-02 当日计数；2026-09-22 复核为 46 项）」；
  **同日后续批次复核为 55 项**（`Select-String -Pattern '^\s*it\('`，见 §6.57），已在同一处
  并列登记为第三个带日期的计数。

**验证现状**：

- 代码级断言（零生产调用方、deny 不可达、`mekaCombatPlanApproved` 仍被读取）来自**阅读当前
  工作树与 `HEAD` 的源码**（`git grep` 核对调用方），属于 documented-only。
- 「删除前测试 47 项、删除后 46 项」由 `git show HEAD:<test>` 与**本节时点**的当前文件
  `it(` 计数得出（2026-09-22；该文件随后在同日交付批次里增到 55 项，见 §6.57）。
- 本节登记人**没有运行** `combatWorkflowPolicy.test.ts`（当时 46 项）、**没有跑** typecheck，
  只运行了两个文档契约测试（14/14）。

**未验证项**：

- 删除后的 `combatWorkflowPolicy.test.ts`（本节时点 46 项；同日后续批次后为 55 项，见 §6.57）
  与相关战斗门禁用例是否全绿：**未运行**。
- 「生产行为不变」的运行时证据（真实战斗任务在环境 ready 后能直接进入写操作）：
  **未实机验证**；本节的等价性论据是**静态的**（调用方为零 + deny 不可达），不是实测差分。
- `desktop:session-smoke`：**未实跑**。

### 6.54 2026-09-22 Pi 补齐 Meka 运行时 MCP 与宿主技能快照（§6.49 的 D1 裁决被取代）

**背景/问题**：§6.49 登记的 **D1**（用户裁决，2026-09-20）声明「Pi **有意不支持**技能快照与
Meka 运行时 MCP」，矩阵写死 `pi: { skillSnapshot: false, runtimeMcp: false }`。事实是 Pi 并非
「有意不用」，而是**两处装配缺口**：

- 进程级 MCP bridge 的 provider 集合在**工厂阶段**（一个 session 都还没有时）冻结，而当时的
  豁免只认 codex（`mcp-integrations/meka-runtime-mcp.ts` 的 `isCodexBridgeBootstrapContext`）。
  Pi 的工厂 ctx 拿不到 Meka facade，之后无论会话怎么声明 `mekaMcpProviderIds` 都取不到——
  这就是 Pi 静默缺 Meka MCP 的机制；
- Pi 侧对 `opts.nativeSkillPluginPath` **零引用**，宿主的技能快照根本没有落地形态。

**处理**：

- **矩阵翻转**：`mekaAgentMatrix.ts:38` 仍是三层冻结的 `Readonly<Record<AgentKind, …>>`，
  `:59` 改为 `pi: Object.freeze({ skillSnapshot: true, runtimeMcp: true })`
  （`:71` `MEKA_AGENT_KINDS`、`:76` `mekaRuntimeMcpAgentKinds` 的语义不变）。
  `mekaInjectionTypes.ts:117-123`（`MekaNativeSkillMount` 的落地形态按 harness 分述）与
  `mekaMcpRegistration.ts:26-52` 的注释块同步改写；`runtimeMcp: false` 的 `skipped` 分支
  **保留**（`mekaMcpRegistration.ts:60-63`），只是当前矩阵里没有 agent 走它。
- **Pi 的 Meka 运行时 MCP**：`meka-runtime-mcp.ts:180` 把 codex-only 的工厂阶段豁免
  `isCodexBridgeBootstrapContext` 泛化成 `isHarnessBridgeBootstrapContext`，显式包含
  `agentKind === 'pi'`。两个 ctx 形状**完全同构**：`agentKind` 是 harness 自己、没有
  `sessionId`、带 `getSessionContext`。`routerProvider:1193`、`mekaDesignProvider:1254`、
  `InlineMekaMcpProvider:1274` 的 `isEnabled` / `toClaudeSdkConfig` 全部改调它。
  `maker-host/index.ts:2303-2308` 的注册注释同步（注册点本身未变，仍在 `_mcpProviders.pi`
  赋值 `:2303` 之后的 `:2308`）。
- **Pi 的宿主技能快照**：**新文件** `packages/maker-core/src/agents/pi/host-skill-mount.ts`。
  `resolvePiHostSkillMount:69` 把 `opts.nativeSkillPluginPath` 翻译成 Pi 的**既有原生载体**
  ——重复的显式 `--skill <目录>`（伙伴自有 Skill 走的就是这条），返回
  `PiHostSkillMount`（`skillDirs` + `status`，`:29-45`）。它只做「一层布局翻译」：不新造加载
  机制、不复制快照、不产生第二份审批面。`pi/index.ts:205` 引入、`:3727` 调用、
  `:3764` 把结果摊进 argv。
- **顺序**：宿主自己的 Skill 在前（`pi/index.ts:3764`），项目 Skill 随后仍由既有
  `piProjectResourceCliArgs(...)` / `botSkillSelection.explicitSkillPaths` 传入
  （`:3765-3767`），与「自己的 → 用户的 → 项目的」优先级一致。

**行为细节与边界（刻意设计，不是遗漏）**：

- **远端会话（SSH / MCPRouter worker）不挂任何 Pi 技能快照**：
  `host-skill-mount.ts:76` 对 `remoteHostId` 直接返回 `status: 'remote-session'` 与空
  `skillDirs`。理由写在 `:16-17`：harness 跑在另一台机器上，本地路径毫无意义——这个 guard
  把「静默把本地路径透传给远端 harness」变成**显式**不挂。Meka 的远端技能投递
  （`buildMekaRemoteCodexBundle` / `ensureRemoteCodexCapability`）目前**只有 codex 通道**，
  **Meka 远端能力因此仍是 codex-only**。
- **Review 会话保持 hermetic**：`reviewMode` 时同样不挂（`host-skill-mount.ts:77`）。
- 只挂**直接含** `SKILL.md` 或 `skill.md` 的真实目录（`:51-60`）；隐藏项跳过；symlink 因
  `isDirectory()` 为 false 被自然跳过（`:83-85`）。
- 根不可读 / 一个可挂 Skill 都没有 ⇒ `status: 'unavailable'` 并**降级为不带 `--skill` 启动**，
  不抛错（`:89`、`:94-96`）；但 `pi/index.ts:3732-3738` 会 `logger.warn` 留痕
  （注释原话：「避免又一次静默缺能力」）。
- 解析是**纯同步**的，同一次启动内结果稳定（`host-skill-mount.ts:62-68`）：否则同一输入两次
  spawn 会得到不同 argv。
- **facade 是进程级、provider 列表在工厂阶段冻结**：因此**没有**「按会话收窄 facade」这回事。
  普通（非 Meka）Pi 会话**仍会看到** `mcp_router` / `meka_design` facade，但工具调用
  **fail closed**——与 codex 今天的形态完全相同，不是 Pi 独有。
- **bridge 启动之后才准备好的 inline Meka MCP 不会被追溯注入**（工厂阶段冻结的必然结果，
  对 codex 同样成立）。
- `mekaPolicyProviderRefs` **仍然没有消费者**（写入方
  `meka-injection/mekaResolvePlan.ts:533`，全仓无读取方）；本次不动它。
- **argv 预算守卫不变**：新增的 `--skill` 是**路径**不是正文，`pi-harness.md` §4 不变量 12 的
  `PI_WINDOWS_SPAWN_ARGV_BUDGET = 30_000` / `assertPiSpawnArgvFitsPlatform`
  （`pi/index.ts:3770`）照旧生效，判据与预算都没有放宽。

**兼容边界**：只有 `skillSnapshot` / `runtimeMcp` 两列的声明与实际装配变化；
`MEKA_PROMPT_SEGMENT_ORDER`、注入文本、`vendorOptions` 键集合与键序、claude-code / codex
拿到的 provider 集合与顺序**均未改动**。远端（SSH / MCPRouter worker）Pi 会话仍不获得任何
Meka 技能投递，这是**平台事实而非缺口**。

**同步修正的文档**：

- `docs/dev-rules/meka-injection-layer.md` §4 矩阵表 pi 两列 `false` → `true`；原
  「D1（用户裁决，本轮生效）… 翻转这两行 = 改产品裁决」段落改写为「D1 已被 §6.54 取代」并
  记录取代理由与仍然存在的边界；§6 测试清单里「D1 的 Pi `false` 断言」→ Pi `true` 断言；
  §8「Pi 能力缺口（D1）」一行改为「已闭环；剩余边界是远端 Pi 无技能快照」。
  同时按本次改动重新推导该文件里失效的锚点（矩阵 `:28,48,53` → `:38,71,76`；
  `meka-runtime-mcp.ts:1433` / `:1445-1452` / `:1453-1464` → `:1446` / `:1458-1465` /
  `:1466-1475`；`mekaMcpRegistration.ts:55-61` → `:65-72`；`mekaResolvePlan.ts:530` → `:533`）。
- `docs/dev-rules/meka-whitelist-verification.md` WL-16 里「Pi 显式为 `false`」的三处
  （不变量段、代码锚点、自动化门禁）全部翻转，并新增 **WL-18** 登记这两条能力。
- `docs/dev-rules/pi-harness.md` §4 不变量 8 与 §5 的 PR4 条补「本地 root 任务还会收到宿主
  冻结的技能快照根（重复 `--skill`，排在项目 Skill 之前）」。
- 本文件 §6.49 的 D1 条目（`:3703-3707`）加时效注记指向本节。

**验证现状**：

- 本节全部断言来自**阅读当前工作树源码**，属于 documented-only。
- 随改动新增/改写的用例（**已存在但本节登记人未运行**）：
  `packages/maker-core/src/agents/pi/__tests__/host-skill-mount.test.ts`（**新文件**，7 条：
  逐目录解析并排序 / 小写 `skill.md` 与隐藏项与无入口目录 / 未传根时零挂载 / 远端会话不挂 /
  review 保持 hermetic / 根不可用降级不抛错 / 重复解析结果稳定）；
  `pi-startsession-cleanup.test.ts`（新增 1 条：宿主 Skill 根排在项目 Skill 之前）；
  `pi-rpc-resource-discovery.integration.test.ts`（新增 1 条 **真 Pi 二进制**集成用例：
  宿主快照的每个 `skills/<id>` 都被加载为独立 Skill、快照里的非 Skill 文件不参与发现、
  且**没有**被隐式复制进 `configHome/skills`）；
  `mcp-integrations/__tests__/meka-runtime-mcp.test.ts:1277` 起 3 条（Pi bridge 真 HTTP 往返 /
  普通 Pi 会话 facade 在但工具 fail closed / 工厂 ctx 与会话 ctx 的放行区别）；
  `meka-injection/__tests__/agentMatrix.test.ts`（4 条，含 pi 在 `runtimeMcp` 集合里）；
  `meka-injection/__tests__/mcpRegistration.test.ts`（12 条，含「三个 agent 都拿到两个 Meka
  provider」「inline 扇出到 pi」「没有 agent 走 `skipped` 分支」）。
- 本节登记人**只运行了两个文档契约测试**（14/14），**没有运行**上述任何单测 / typecheck /
  lint。真 Pi 二进制集成用例是否真绿**未验证**。

**未验证项**：

- 上述单测与集成用例的实际结果：**未运行**。
- 真实 Electron 里跑一个 Pi 的 Meka 战斗角色任务，确认角色技能快照真的被 Pi 加载、
  `mcp_router` 工具真能调用：**未实机验证**（`desktop:session-smoke` 未跑）。
- 远端（SSH / MCPRouter worker）Pi 会话不挂快照：**只在单测层断言，未在真实远端实机确认**。
- 普通（非 Meka）Pi 会话调用 `mcp_router` 工具 fail closed 的实际报错文案：**未实机确认**。

### 6.55 2026-09-22 Unity 只能走 Meka Unity 官方 CLI（客户端无 Unity MCP 实现）；SAGA2 工作区清理待放行

**背景/问题**：客户端**从来没有** Unity MCP 实现。历史上存在的是三道 **fail-closed 守卫**，
它们**拒绝**任何 Unity MCP 配置；另有一批 Unity 侧 MCP 资产
（`Assets/Editor/EditorSkillMcpTools/` 自定义工具程序集）与 10 个仍教 Agent 走 `unity-editor`
MCP server 的技能/文档。守卫此前被当成「遗留实现待删」，实际是「Unity 只能走 CLI」这条边界的
**执行点**。

**处理（客户端，本仓）**：

- **三道守卫保留**（有意，不是遗漏），只把错误文案与注释改成明确表达 CLI-only 边界：
  `meka-projects/runtimeConfig.ts:403-409`（项目 metadata 条目）、`:644-647`（角色 manifest
  条目）、`mcp-integrations/meka-runtime-mcp.ts:1496-1500`（inline transport 条目，注释在
  `:1496-1497`）。三者都是**加载期直接抛错**，因此不存在把 Unity 工作路由回 MCP 的配置入口。
- 能力诚实声明（正文在 `docs/product-rules/meka-skills.md` 的 Unity 段）：Meka Unity 官方 CLI
  目前注册的是**九条 Pipeline command**——`legacy_module_import_json` /
  `legacy_module_export_json` / `legacy_module_migrate_layers` /
  `module_v2_component_catalog` / `module_v2_pattern_catalog` / `module_v2_snapshot` /
  `module_v2_arrange` / `module_v2_validate_all` / `module_v2_capture`——加上
  `unity_inspect(action=status|list)` 与 `unity_execute(action=open|command)`。
  **不得声称 CLI 是旧 MCP 的超集**：旧 Unity MCP 的编辑器控制面（控制台日志、包管理、菜单项、
  任意 GameObject / 场景 / 预制体 / 脚本操作，以及旧的 `skill_module` / `skill_effect` /
  `skill_timeline` 自定义工具）**没有 CLI 等价物**；控制台输出从
  `%LOCALAPPDATA%\Unity\Editor\Editor.log` 读（上一会话用 `Editor-prev.log`）。

**处理（SAGA2 Perforce 工作区，`C:\Workspace\saga2\saga2_project`，不在本仓）**：
待提交 changelist **6055799** 暂存：

- 删除已死的 `Assets/Editor/EditorSkillMcpTools/` MCP 自定义工具程序集（**94 个文件**）。
  它由 `defineConstraints: MCP_FOR_UNITY_PRESENT` 门控，而 manifest 里**没有**
  `com.coplaydev.unity-mcp` 包，因此**早已不参与编译**且无引用；
- 删除两个未被跟踪的 `unity-mcp-window*.png` 截图；
- 10 个此前指示 Agent 通过 `unity-editor` MCP server 驱动 Unity 的技能/文档文件的编辑。

**未完成（登记为待队友放行，不得当已完成）**：**4 个文件仍未编辑**，因为它们被其它 Perforce
客户端 open for edit：

- `saga2_unity/AGENTS.md`
- `.agents/skills/editor-unity-mcp/SKILL.md`
- `.agents/skills/editor-skill-editor-timeline/SKILL.md`
- `Assets/Editor/EditorMekaDesignImport/docs/2026-08-10-unity-authoritative-prefab-export-design.md`

这 4 个文件**仍指示旧 MCP 路径**；需要其它客户端释放文件所有权（teammate clearance）后才能
收口。在它们改完之前，「SAGA2 不再指示 Agent 走 Unity MCP」这一结论**不成立**。

**验证现状**：

- 客户端部分（三道守卫与文案）来自**阅读当前工作树源码与 diff**；
  能力面（九条 Pipeline command 与两个动作）来自**任务下发方提供的插件侧事实**，本仓**没有**任何
  代码锚点可核对——它定义在 Meka Unity 插件侧，不在本仓。
- SAGA2 工作区部分（changelist 6055799、94 个文件、10 个改写文件、4 个阻塞文件）来自
  **任务下发方**；本节登记人**没有连接该 Perforce 工作区核对**，属于 documented-only。
- **未找到**覆盖三道 Unity 守卫的自动化断言：全仓测试没有触发 `Unity is CLI-only; …` 文案、
  也没有断言 metadata / role / inline 三条拒绝路径的用例（已按「无自动化覆盖」登记到 WL-19）。
- 本节登记人**只运行了两个文档契约测试**（14/14），没有运行任何仓库门禁。

**未验证项**：

- 三道守卫的实际行为（拿一份带 Unity metadata / 角色 manifest / inline 条目的配置触发加载期
  抛错，确认拒绝而不是静默忽略）：**未实跑**。
- 官方 CLI 的九条 Pipeline command 与 `unity_inspect` / `unity_execute` 的实际注册面：
  **未对照 CLI 帮助输出逐项确认**。
- 旧 MCP 编辑器控制面「无 CLI 等价物」的清单：**未逐项验证**。
- SAGA2 changelist 6055799 的内容与那 94 个文件：**未核对**。
- 4 个被他人 open for edit 的文件何时可收口：**未确认**。

### 6.56 2026-09-22 删除证据预算、新增表范围请求类、修正冻结 Skill 三处 P0 契约错误、只读查询通道与 Pi 空回合兜底

**背景（触发事故）**：真实 CindyMeka 会话 `db6e3993-e47d-4323-ad12-ccbab3ce9493`
（项目 `saga2`、角色 `combat-development`、workdir `C:/Workspace/saga2/saga2_project`）的
用户输入是一句表级规范化需求（「把目前所有怪物技能(怪物配置表里配置的正在使用的)使用的伤害行为
10000 的 data 都改成取 100% 的怪物攻击力」，补充说明里的 `-101 技能表参数1` 指**技能表参数 1**、
`10000` 指 **moduleType**）。该会话结果是 **约 180 秒、0 次写入、0 条用户可见回复**：用户什么都
没看到，也没有任何改动。同批的对照会话 `df5fec33`（默认角色）成功，但暴露出工具发现摩擦
（网关 schema 披露舞蹈、`list_tools {server:"meka-p4"}` 死路、全量 roster dump 约 30 KB、
meka-p4 缺「谁锁了这个文件」能力而逼 Agent 绕行 raw `p4` CLI）。

**根因（逐条）**：

1. **假阳性技能 ID 绑定**：旧标注模式 `/(?:^|[^\d])([1-9]\d*)\s*技能/g` 从
   `-101 技能表参数1` 抽出 `targetSkillId=101`，又从 `伤害行为10000 技能表参数1` 抽到 `10000`，
   并把它当**用户已确认绑定**注入。`-101` 是负号编码的技能参数引用，`10000` 是模块类型，
   二者都不是技能 ID。
2. **没有表范围请求类**：整条链路假设「一个任务一个技能 ID」，表级/批量请求没有存在形式，
   于是要么被降维成单个技能、要么卡在缺 ID 追问。
3. **首证据门禁堵死范围发现**：第一内容证据被钉死为「目标技能的老版导出」，而表范围没有单值
   目标、永远产生不了该回执 ⇒ 范围解析在最外层就被拒绝。
4. **证据预算既无效又有害**：Lead「最多 8 次成功证据调用 / 约 3 分钟」与 Worker「最多 6 次只读
   调用」既不覆盖真实工具面，又诱导人为缩成「一次搜索 + 一次读取」而输出不必要的 `uncertain`。
5. **`status: unavailable` 死路**：`[SAGA2_COMBAT_SERVER_TARGET]` 为 `unavailable` 时没有恢复
   出口，项目侧权威参考本已覆盖该语义却仍被要求服务器回执。
6. **Pi 缺空回合兜底**：一个 turn 以「无任何用户可见 assistant 正文」结束（`cancelled` +
   `stopReason='aborted'` + 非 Host abort）既不报错也不触发宿主自愈 ⇒ 用户侧表现为「发了消息
   什么也没发生」（见 §6.54 与 `pi-harness.md`）。
7. **架构反模式**：Cindy 把项目领域事实硬编码进冻结 Skill（**2026-09-22 复核实测**：交付前
    `HEAD` 版本 `apps/desktop/resources/meka/skills/程序/unity/combat-skill-configuration/SKILL.md`
    = **21,622 B / 10,990 字符**（`git cat-file -s` + 字节精确取回计数），交付后 **16,396 B /
    9,006 字符**（2026-09-22 19:34 时点值；该文件仍在被资源重写工作流改动）；本节初次登记时写的
    21,915 B 已在本轮**复现其来源**：把同一 blob 经 PowerShell
    管道 + `Set-Content` 重编码（行尾被改写）恰好得到 **21,915 B**，所以那是**测量产物的字节数、
    不是文件大小**），
   同时**禁止** Agent 读
   项目自己维护的 31,173 B `saga2_unity/.agents/skills/editor-skill-editor-module/SKILL.md`
   ⇒ 必然漂移（已证：冻结文本要求远端核实 `dataFunRoleAtk=4`，而项目自有专业规则
   `ModuleDesignKnowledge.md:153` 本就逐字写明 `[4,-101,1]` 与该编码）。

**处理（客户端，本仓）**：

- **删除证据预算**（`combatServerCapabilityState.ts`、`combatWorkflowPolicy.ts`、Worker 提示词、
  角色片段、两个 SKILL.md、相关测试）：`workerReadCounts` / `leadEvidenceCounts` /
  `COMBAT_LEAD_EVIDENCE_READ_LIMIT` / `COMBAT_SERVER_WORKER_READ_LIMIT` / `consume*Budget` 与
  `shouldBoundLeadEvidence` / `leadEvidenceBudgetDecision` **全部删除**，无悬空 helper。
  取代它的是定性纪律；角色片段 `roles/prompts/combat-evidence-budget.md` 标题改为
  **`## 证据纪律与收敛`**（文件名保留，避免改动角色 manifest 与快照 revision 形状）。
- **修假阳性提取**：`mekaCombatPrompts.ts` 的第三个标注模式改为
  `/(?<![-+.\d])([1-9]\d*)\s*技能(?!表|参数|模块)/g`。负号/加号/小数/数字紧邻的前缀与
  `技能表` / `技能参数` / `技能模块` 后缀都不再绑定。
- **新增两请求类**：`mekaCombatRequestScope`（`single-skill|table-scope`）、
  `mekaCombatRequestScopeState`（现行取值 **`missing|proposed|confirmed`**；本节初次登记时写的
  `declined` **从来没有生产者、已随本批删除**，见 §6.57）、
  `mekaCombatScopeSelection` / `mekaCombatScopeSourceTables` / `mekaCombatScopeSkillIds` /
  `mekaCombatScopeApproved` / `mekaCombatEvidenceBasis`（`project-reference|server-report`）。
  表范围形状（「所有/全部/每个/各… + 技能/模块」或「范围由…表/配置/清单/规则」）且无标注 ID
  ⇒ `table-scope` + `proposed`，并**显式置空** `mekaCombatTargetSkillId` /
  `mekaCombatTargetSkillIds`；用户在提案后回一句肯定（`确认/可以/同意/执行/继续/没问题`…）
  ⇒ `confirmed` + `approved=true` + `evidenceBasis=project-reference`。
  **不变量**：启发式永远不能产出 `confirmed`；整条消息只有一个裸正整数仍算用户明确提供
  （`confirmed` 单技能），不要求重复「技能 ID」标签；**审批只决定写入**，有界的只读范围解析
  不受审批位约束（否则确认范围反而会把范围级只读发现锁死）。
- **架构反转（流程/权限 vs 域事实）**：`[SAGA2_PROJECT_PATHS]` 新增 `moduleEditorSkillPath`、
  `damageEncodingRulePath` 及其 `...ReadCommand`；策略层新增精确路径白名单
  `vendorOptions.mekaCombatProjectRefPaths` 与只读命令白名单
  `vendorOptions.mekaCombatReadOnlyUnityCommands`。新段 `meka.combat.scope` 占
  `MEKA_PROMPT_SEGMENT_ORDER` 的 **35**（30 与 40 之间的唯一空档；新增段仍只许插空档，
  不得重排既有 order）。
- **修正冻结 Skill 的三处 P0 契约错误**（`skills/程序/unity/combat-skill-configuration/SKILL.md`，
  领域表移出；**2026-09-22 19:34 实测**：交付前 `HEAD` 21,622 B / 10,990 字符，交付后
  16,396 B / 9,006 字符（时点值，该文件由资源重写工作流在同批内继续改动）——
  本节初次登记的「21.9 KB → 13.3 KB」为写作期估算，与两次实测都不符）：① 导入回执**不含** `persistenceVerified` /
  `persistedNodeCount`，真实字段是
  `success / skillId / importedNodeCount / clearExisting / sourcePath / message`（导出：
  `success / skillId / exportedNodeCount / targetPath / message`），旧文本按不存在的字段判定
  「导入失败」会让**每一次成功导入都被判失败**；② `legacy_module_prepare_asset` **在插件仓与
  Unity 工程里都不存在**，旧文本却把它当已登记命令并规定「新资产先用它创建空白 `.asset`」；
  ③ 声明参数名改为 `skill_id` / `path` / `clear_existing`。
- **新增只读查询通道**（跨仓，Cindy 侧只登记契约）：meka-unity 插件新增
  `unity_inspect(action="command")`，配一份 **9 项**硬编码只读命令白名单
  （`legacy_module_query_nodes`、`legacy_module_audit_coverage`、`module_v2_snapshot`、
  `module_v2_component_catalog`、`module_v2_pattern_catalog`、`find_assets`、
  `get_serialized_fields`、`get_console_logs`、`editor_status`；`legacy_module_export_json` 与
  `module_v2_arrange/capture/validate_all`、`eval`、`run_script` **有意不列入**）；
  meka-p4 插件新增只读 `p4_opened` / `p4_fileinfo` 并修复被丢弃的 `type` 字段（丢它会连带丢掉
  「文件被独占锁」这一事实）。**版本订正（2026-09-22 复核插件仓工作树）**：初次登记写的
  `1.0.62` 已过时 —— `meka-p4/ghost.json` 现为 **1.0.63**（其 changelog 条目
  「1.0.63 锁与文件元信息查询」正是 `p4_opened` / `p4_fileinfo` 的落点），
  `meka-unity/ghost.json` 现为 **1.0.20**（含本批只读命令白名单，以及
  `unity_inspect(action="command")` 的首参校验：`args[0]` 以 `-` 开头直接拒绝，防止
  `['--caller','legacy_module_query_nodes','delete_asset']` 这类「选项值顶到首参位」把写命令
  当只读命令执行）。Cindy 侧只放行其中两条命令用于表范围解析。
- **Pi 空回合兜底**：`silentStop` 覆盖 `outcome === 'cancelled'` 且非 Host abort、无正文、
  无终态 error 的形态，交既有 silent-stop 自愈（补发「继续」），额度/熔断耗尽时弹白名单 reason
  `silent-stop-exhausted`。Host Stop（用户 Stop 与 stall watchdog）与已有正文的取消不附标记。
- **网关工具发现**：未披露就执行的错误**自带目标工具 input schema**（复用 `schemaHint`，超
  16,000 字符按既有策略截断），因此模型不必再单独调一次 `cindy_mcp_list_tools` 去取 schema；
  **Host 不重试任何失败的调用**（`executeCall` 直接抛错，见
  `packages/maker-core/src/agents/pi/cindy-bridge-source.ts:3158-3172`），纠正是模型自己发起的下一次
  工具调用（2026-09-22 修正：原文写「模型一轮即可带正确参数重试」，容易被读成 Host 在同一轮内自动
  重试，代码里没有这条路径）；未知 server 的回答优先于 per-tool
  查询，并明说**插件（ghost）不是 MCP server**，只能经
  `{server:"cindy", tool:"ghost_call", args:{ghost_id, tool, args}}` 调用。**战斗流程里插件 id
  不从 `ghost_list` 发现**（2026-09-22 修正：本节初次登记写的「插件 id 用 `ghost_list` 发现」
  在战斗任务里**根本不可执行** —— `combatWorkflowPolicy.ts:1616-1617` 的
  `combatDiscoveryMcpReason` 在只读放行之前就恒定拒绝 `ghost_info` / `ghost_list`，理由是
  Meka Unity 与 Meka P4 已由角色 manifest 直接暴露；新冻结 SKILL.md 也明写「不得用 `ghost_info`、
  `ghost_list` 或 Skill 列表发现辅助 Skill 或其它插件」）：直接用已登记的 `meka-unity` /
  `meka-p4`。
- **多 ID / 批量口径**：旧文档的绝对禁令「多个 ID 必须先确认范围，禁止擅自批量处理 / 不批量处理」
  **被两请求类契约取代**——`single-skill` 下多个标注 ID 仍是歧义并只回同一句单目标追问；
  `table-scope` 下则按范围解析 + 一次性用户确认处理（见
  [`../product-rules/meka-skills.md`](../product-rules/meka-skills.md) 的请求分类与 §8）。

**设计库数据丢失事故（项目侧，不在本仓，本节只登记事实）**：P4 change **`6056279`**
（`saga2_design_01@litai`，2026-09-22 15:20:46，描述「SAGA-130【V0.3】【策划】女武神-瓦尔基里
关卡策划提交单」）只修改了 `Modules/3001206.asset`，却把导出表
`//saga2/saga2_project/saga2_json/skill_entry_model_editor.json#237` 里属于**没有 `.asset` 的技能**
的 **27 个模块节点**（`3001013` / `3001064`）一并删除（696 → 669 节点）。根因是导出管线按
「存在的资产」全量重写共享 JSON，无资产的技能节点被静默丢弃；这正是新 SKILL.md 把「**导出动作**」
列为最高风险额外内容、必须由用户单独拍板的原因，也是新增
`legacy_module_audit_coverage`（`jsonOnlySkillIds` + `exportChecked`，省略 `export_json_path`
时为 `exportChecked=false`，不得据此声称覆盖已全清）的直接动机。**事件取证（`p4 describe -du
6056279`、节点清单 diff 696 → 669）来自会话期检索材料，本节登记人未连接 Perforce 独立复核。**

**同步修正的失效描述**：

- `docs/product-rules/meka-skills.md`：导入回执字段（原 `:245-249`）、单 ID/批量禁令
  （原 `:260-262`）、无 ID 锁定（原 `:338-343`）、首证据顺序（原 `:351-359`）、
  Worker 6 次预算（原 `:465`/`:469`/`:481-484`）、「总控 Skill **正文**直接注入」
  （原 `:670-675`，**事实错误**：`combatControllerSkillPrompt` 只注入**绝对路径** +
  「必须先完整读完」，正文不内联）、解析/负数段落（原 `:685-693`）、
  `mekaCombatPlanApproved` 的「取证预算放行条件」说法（原 `:693`）、网关调用形态与只读通道。
- `docs/dev-rules/meka-injection-layer.md`：order 表新增 35 与「只插空档」规则、
  `[SAGA2_PROJECT_PATHS]` 两条新键、新增 `vendorOptions` 键表、精确路径白名单的五层分层。
- `docs/dev-rules/orca-team-architecture.md:585`：Worker 6 次预算 → 取证顺序固定 + 次数不设上限。
- `docs/migrations/xdmaker-meka-to-cindy.md`：§6.53 里把已删除的 `shouldBoundLeadEvidence` /
  `leadEvidenceBudgetDecision` 当现行事实的那句改为现状更正；§11.9 的单 ID 唯一性裁决加时效注记
  （被两请求类取代，原文保留为 2026-09-02 当日事实）。
- `docs/dev-rules/pi-harness.md`：条目 7/8 已由并行工作流写入，本轮**只核对不改写**
  （与 `translator.ts` / `cindy-bridge-source.ts` 的实际行为一致）。
- `docs/dev-rules/meka-whitelist-verification.md`：新增 **WL-11.11 / WL-11.12 / WL-11.13 /
  WL-11.14 / WL-11.15** 及语义验收步骤。

**已知不一致与强度提醒（2026-09-22 初次登记）**：

> **同日解决注记（2026-09-22 后续修订）**：下面**第 1 条已解决并作废**——owner 裁决两类请求类
> 共用同一 basis 语义，实现已随同批次落地（见本节末「同日修订：证据依据口径统一」）。第 1 条的原始
> 观察文字**原样保留**为历史，不得再读成现行事实；第 2 条（`mekaCombatScopeSkillIds` 无生产写入方）
> **也已由同日的 A4 修订解决**（成员清单现在确有生产写入方），见下条与 §6.57。

- **【已解决（2026-09-22 后续修订），历史观察】项目参考豁免只覆盖 `table-scope`，`single-skill`
  仍被要求服务器回执，而提示词说不用。**
  Host 门禁的实际条件是 `combatEvidenceBasisIsProjectReference`
  （**当时锚点** `combatWorkflowPolicy.ts:1038-1046`，使用点 `:2013-2018`；**2026-09-22 复核当前锚点为
  `:1203-1209`，使用点 `:2186`**）：要求
  `mekaCombatEvidenceBasis === 'project-reference'` **且** `table-scope` **且**
  `mekaCombatScopeApproved === true` **且** 两条参考路径已注入。而
  `combatSkillIdVendorPatchFromUserPrompt` 对 `single-skill` 显式把
  `mekaCombatEvidenceBasis` 置为 `undefined`（**当时锚点** `mekaCombatPrompts.ts:535-543`；
  **当前为 `:609`**），
  `combatSkillIdVendorPatchFromUserPrompt` 之外也没有第二条生产者。结果是：
  `single-skill` 任务里项目参考已覆盖语义时，角色 prompt / 片段 / SKILL.md 都要求
  「直接引用资料、不派发 Worker」，但 Host 在 `mekaCombatServerCapabilityStatus !== 'supported'`
  时仍然拒绝写入 ⇒ **单技能任务可能既不允许派发 Worker、又不允许写入**。
  本次文档（初次登记时）**照实记录**这一矛盾，没有把它写成「已解决」；`single-skill` 当时唯一可执行
  路径仍是派发一次只读 Worker 取回 `supported`，或由维护者裁决是否把豁免扩到单技能。
  **⇒ 该裁决已作出，第 1 条作废；现行事实见下方「同日修订：证据依据口径统一」。**
- **`mekaCombatScopeSkillIds` 目前没有生产写入方**（**2026-09-22 初次登记时的观察，已作废**）：
  当时审批补丁（`combatRequestScopeApprovalPatch`）只写 `requestScopeState` / `scopeApproved` /
  `evidenceBasis` 三个键，不写成员清单，因此 `isApprovedCombatTableScopeWithoutList`
  是**唯一**会走到的形态。**同日的 A4 修订补上了生产写入方**：`combatWorkflowPolicy.ts` 的
  `recordCombatScopeSkillIds`（`:1165-1188`）在**用户批准前**把 Agent 自己带显式 `skill_ids` 的
  `legacy_module_query_nodes` 只读范围查询结果登记进 `mekaCombatScopeSkillIds`（去重、数值升序、
  上限 `COMBAT_SCOPE_SKILL_IDS_LIMIT = 200`，超出置 `mekaCombatScopeSkillIdsTruncated = true`），
  批准后冻结（`if (options.mekaCombatScopeApproved === true) return;`）。因此逐目标成员比对真的
  生效，`withoutList` 只在「用户直接批准、Agent 没走过范围查询」或清单被截断时出现（截断按
  「无清单」处理，见 `approvedCombatScopeSkillIds` 的 `:1080`）。
  **强度仍然低于字面**：该清单是「Agent 自己的只读查询 + 用户确认」推导出的**一致性 guard**，
  **不是授权边界**——它不证明这些 ID 属于业务范围，真正的边界仍是 P4、路径白名单、审批位与
  证据依据门禁（详见 `docs/product-rules/meka-skills.md` §5 与 §6.57）。

**同日修订：证据依据口径统一（2026-09-22 后续修订；本节第 1 条由此解决）**

**裁决**：两类请求类**共用同一 basis 语义** —— 当 Host 注入的项目权威参考覆盖本轮运行时语义时，
`table-scope` 与 `single-skill` **都不要求**服务器 `supported` 回执。

**实现（客户端，本仓；仅改代码/资源/测试，本节登记人只改 `docs/**`）**：

- **新增 `combatEvidenceBasisPatch(patch, workingDir, baseVendorOptions)`**
  （`meka-injection/mekaResolvePlan.ts:281-301`（2026-09-22 复核锚点；初次登记写的 `:278-292`
  已偏移））作为 `mekaCombatEvidenceBasis` 的**唯一写方**：
  - `resolveCombatProjectRefPaths(workingDir) === null`（两条参考**未注入**）⇒ 不写
    `project-reference`；本次确有范围/目标补丁时显式写回 `undefined`（清旧值）⇒ **fail-closed**，
    回落到服务器 `supported` 回执；
  - `table-scope` ⇒ 返回 `{}`，依据由漏斗补丁（`mekaCombatPrompts.ts:576-590`，basis 在 `:589`）
    与审批补丁（`:536-543`，basis 在 `:542`）自带，避免第二套口径（初次登记写的 `:518-520` /
    `:476-478` 已偏移）；
  - `single-skill` 且 `mekaCombatTargetSkillIdState === 'confirmed'` ⇒ `'project-reference'`
    （漏斗补丁先写 `undefined`（当前 `:609`），依据补丁在后覆盖 ⇒ patch 顺序敏感）；
  - 本次消息**没有改目标**时读会话现状（`baseVendorOptions`），因此本改动之前创建的会话在下一次
    续聊/恢复时也会拿到依据。
- **三处定稿入口**：`pushCombatTargetPatches`（`mekaResolvePlan.ts:346-400`；被 bootstrap `:698` 与
  resume 短路路径 `resolveFrozenInjection` `:442` 两条路径共用；初次登记写的 `:321-326` /
  `:652` / `:400` 已偏移）与 `prepareCombatFollowupRuntimeContext`（`:805` 起，依据补丁在
  `:831-835`；初次登记写的 `:767-771` 已偏移）。键插入位置受 **I2 键序契约**
  约束，基线用例的 `Object.keys` 期望已同步。
- **策略谓词改为**（`combatWorkflowPolicy.ts:1203-1209`（2026-09-22 复核锚点；初次登记写的
  `:1042-1048` 已偏移），使用点 `:2186`）：`mekaCombatEvidenceBasis ===
  'project-reference'` **且** 两条参考路径**确实已注入** **且**（`table-scope` ⇒
  `mekaCombatScopeApproved === true`，否则 ⇒ `mekaCombatTargetSkillIdState === 'confirmed'`）。
- **代码注释与消费面都写明**该键是 **Host 依据注入状态写入的事实，不是 Agent 判断**；Agent 仍必须在
  PLAN/RESULT 原样声明 `evidenceBasis` 与所依赖的注入路径（`damageEncodingRulePath` /
  `moduleEditorSkillPath`）。
- **仍然关闭、未因本次修订松动**：`unsupported` / `uncertain` 仍阻断写入；环境门禁（P4 / Unity /
  MCPR）；P4 写边界；legacy-JSON 路径白名单；`create_workers` 拒绝；deny-by-default；其它
  `SKILL.md` 与 `01-治理规范` 读禁；服务器 Worker 只读边界与派发协议；
  `validate_server_capability_report` 的字段校验（`server-report` 单技能路径仍走它）。

**新登记的已知边界（不是 bug）：`table-scope` 无法派发服务器 Worker。** 参考未覆盖语义或与需求
冲突时，表范围没有可达的服务器核查出口：`resolveCombatServerTargetInjection`
（`mekaResolvePlan.ts:229-255`（2026-09-22 复核锚点；初次登记写的 `:226-252` 已偏移））只在有唯一
合法 `mekaCombatTargetSkillId` 时才注入
`mekaCombatServerRemoteHostId` / `WorkerAgent`，而 `authorizeCombatServerDispatch`
（`combatWorkflowPolicy.ts:1785` 起，注入值全等判定在 `:1805-1815`（2026-09-22 复核锚点；初次登记
写的 `:1640-1650` 已偏移））要求请求的 `remote_host_id` 与该注入值**全等**（表范围为空）
⇒ `create_worker` 恒被拒；即使绕过派发，`validate_server_capability_report` 的期望目标也是空串
（`mcp-integrations/meka-runtime-mcp.ts:881-893`，2026-09-22 复核仍准确）⇒ 报告必然不匹配。今天的出口只有两条：
① 回到单技能流程绑定一个 ID 后再核查（该路径完整可用）；② 由 owner 决定在 `meka-runtime-mcp.ts`
增加**按目标**的派发/回报通道，并在 plan 层补服务器路由注入。详见
`docs/dev-rules/meka-injection-layer.md` §3.2，以及 **`docs/dev-rules/meka-whitelist-verification.md`
的 WL-11.12**（2026-09-22 修正：原句写成「`meka-injection-layer.md` §3.2 与 WL-11.12」，把 WL 条目
误挂在 injection-layer 文档下，按字面找不到）。

**同一修订下的往返事实（代码可证，非实跑）**：`project-reference` 依据下，已批准的表范围往返在代码上
成立 —— 确认范围 → 逐目标 `legacy_module_export_json`（建立首个证据状态，必须发生在 P4 编辑之前）
→ 经 meka-p4 插件做 P4 编辑 → `unity_execute(legacy_module_import_json, <单个 ID>, <绝对 tmp /
saga2_unity 下的 JSON 路径>, true)` → 重新导出/原生回读。**未对真实 SAGA2 工作区实跑。**

**本次修订的文档落点**：`docs/product-rules/meka-skills.md` §5/§8（单技能措辞改为两类同口径）、
`docs/dev-rules/meka-whitelist-verification.md` WL-11.12（谓词、两类验收步骤与表范围边界）与
WL-11.11 的引用、`docs/dev-rules/meka-injection-layer.md` §3.1 键表 + 新增 §3.2 + §8 边界行。

**本次修订的验证现状（如实）**：改动由**阅读当前工作树源码**（`mekaCombatPrompts.ts`、
`mekaResolvePlan.ts`、`combatWorkflowPolicy.ts`、`mcp-integrations/meka-runtime-mcp.ts`）核对；
**实现者运行过定向单测并通过**（`mekaRuntimeInjection` + `mekaRuntimeInjectionBaseline` +
`combatWorkflowPolicy`，**3 个文件 / 106 个用例通过**）；本节登记人**未复跑**这些用例，也**没有**
任何**端到端**运行（真实 SAGA2 工作区零覆盖）。因此本次修订的结论级别是：**代码与单测级已核对、
端到端未验证**。

**验证现状（如实；指本节初次登记的那一批改动，不含上方同日修订）**：

- 上述所有代码/文本事实来自**阅读当前工作树源码、`git diff`、角色/Skill 资源与插件仓
  （`C:\Workspace\cindy-meka-plugins`）实际 diff**；本节登记人**只改 `docs/**`**，
  没有改任何代码、资源或测试。
- **实现者运行过定向单测**（非本节登记人运行）：`combatWorkflowPolicy.test.ts`、
  `combatServerCapabilityState.test.ts`、`mekaRuntimeInjection.test.ts`、
  `mekaRuntimeInjectionBaseline.test.ts`、`pi-translator.test.ts`、`pi-mcp-client.test.ts`、
  `cindyBridgeSource.test.ts`。本节**没有**独立复跑这些用例。
- **跨仓编译/发布**：meka-unity 与 meka-p4 的改动来自阅读插件仓当前工作树与 diff；
  **2026-09-22 复核版本**：`meka-unity/ghost.json` = **1.0.20**、`meka-p4/ghost.json` =
  **1.0.63**（初次登记写的 1.0.19 / 1.0.62 已过时）；**未运行插件测试、未打包、未装载**。
- **未验证**：① 任何**端到端**跑（真实 SAGA2 工作区里走一遍表范围请求：解析范围 → 用户确认 →
  逐目标写入 → 回读）**零覆盖**；② 仓库门禁在本文写作时**尚未运行**，交付前已一次性执行，
  结果见下条；③ 三处 P0 契约错误的正文本节依据对
  `saga2_unity/Assets/Editor/SkillEditor/Module/Editor/Diagnostics/Cli/LegacyModuleCliCommands.cs`
  的检索结论，本节登记人**未直接打开 Unity 工程源码复核**（受「不触碰 `C:\Workspace\saga2`」约束）；
  ④ 设计库 27 节点的删除**未连接 Perforce 独立复核**；⑤ `desktop:session-smoke` **未跑**。
- **门禁结果（交付前一次性执行）**：`pnpm --filter desktop run typecheck` 通过；
  `packages/maker-core`（仓内无 `typecheck` script）以 `tsc --noEmit -p packages/maker-core/tsconfig.json`
  复核通过；受影响 vitest 套件全绿——desktop 10 文件 / 364 用例，maker-core 6 文件 / 257 通过 + 4 跳过，
  以及真实 pi 子进程的 `pi-mcp-bridge.integration.test.ts` 15 用例。
  **`pnpm test:unit:related` 无法跑完**：驱动器 `scripts/test-workspaces.mjs` 在 `--related` 模式下
  先跑 `pnpm run test:runner`（`runRootTestRunner` 在 `:983-1006`，调用点 `:1079-1085`），
  **runner 失败即 `process.exitCode = 1` 并直接 return，后面的 workspace 单测根本不执行**；是否跑
  runner 由 `scripts/test-related.mjs` 的 `shouldRunTestRunner` 决定 —— 只要本次 diff 含 `apps/`、
  `packages/` 之外的任何文件（本批含 `docs/**`）就为 true。该套件在本机存在 **3 例存量红灯**
  （`scripts/__tests__/design-inventory.test.mjs:1158` 的 CLI `--check`、
  `hardcoded-color-audit.test.mjs:216`、`:372`），
  已用 `git stash` 在基线上复现同样 3 条失败 ⇒ **存量红灯，不是本批引入**；因此改用逐 workspace 的
  vitest 套件作为本次证据（2026-09-22 修正：原文写「会先**无条件**执行 `test:runner`」，实际是
  「`--related` + 本次 diff 含非 `apps`/`packages` 文件」触发，且失败会**短路**掉 workspace 单测）。
- 因此本文的结论级别是：**源码与资源级已核对、插件仓 diff 已核对、单元测试已实跑通过、跨仓编译与端到端未验证**。

### 6.57 2026-09-22 本批删除项墓碑（预算计数、范围状态死成员、不可达漏斗分支）与产品侧同步落点

本节是 §6.56 那批改动的**删除清单（tombstone）**：把「有意删除」与「丢了」分开，避免后来者按旧
文档把已经裁决取消的机制加回来。所有「已删除」结论由**阅读当前工作树 + `git grep` 计数 + `git diff`**
得出（下表每个符号在生产代码里的计数都为 0），**没有运行任何测试或门禁**。

| 删除对象 | 原位置（`HEAD`） | 删除理由 | 替代物 / 现行事实 |
| --- | --- | --- | --- |
| Lead 证据预算：`COMBAT_LEAD_EVIDENCE_READ_LIMIT = 8`、`leadEvidenceCounts`、`consumeCombatLeadEvidenceBudget`、`shouldBoundLeadEvidence`、`leadEvidenceBudgetDecision` | `combatServerCapabilityState.ts`、`combatWorkflowPolicy.ts`（HEAD `:1422-1438`；三个消费点 `:1609` / `:1646` / `:1651`） | owner 裁决（2026-09-22）：「"预算限制"这个逻辑我觉得没有必要，可以直接删除」。它**在生产上从未触发**：计数只挂在 Host 工具执行点的 read / exec / 只读 MCP 三条返回路径上，Pi 原生文件读取不经过该执行点、完全不受限；真实会话只累计到 **3 次**，而回归用例假设的是「第 8 次放行、第 9 次拒绝」。它既不覆盖真实工具面，又诱导模型人为缩成「一次搜索 + 一次读取」而输出不必要的 `uncertain` | 定性证据纪律（每个未决业务原子最多两轮定向核查、不重复读同一文件、不递归扫描、足够即收口）+ **只读调用不设次数上限**；`meka-whitelist-verification.md` **WL-11.14**「证据预算已删除（不得复活）」 |
| Worker 只读预算：`COMBAT_SERVER_WORKER_READ_LIMIT = 6`、`workerReadCounts`、`consumeCombatServerWorkerReadBudget` | `combatServerCapabilityState.ts`（HEAD `:342` 起）；唯一消费点在 `combatWorkflowPolicy.ts` HEAD `:1456` | 同上：只读调用次数不是判据 | 固定取证顺序（`git show HEAD:AGENTS.md` → 固定 HEAD → 一次精确符号搜索 → 命中路径的小段上下文）；不重复请求、不换同类命令、不靠新建 Worker 延长探索 |
| 「约 3 分钟」探索时限 | **从来没有代码实现**，只写在 Lead 提示词与角色片段里 | 与上两条同批删除；删除前它也没有任何执行点，属「只写在文案里的门禁」 | —— |
| 范围状态值 `'declined'` | `meka-injection/mekaInjectionTypes.ts` 的历史联合类型 | **从来没有生产者**：`classifyCombatRequestScope` 永不返回它、也没有任何地方写它（战斗范围状态里 grep 不到该值；全局 `declined` 的其它命中都在审批回执、上游错误等**无关域**） | 现行取值 `missing` / `proposed` / `confirmed`（`mekaCombatRequestScopeState`） |
| `MekaCombatRequestScope` / `MekaCombatRequestScopeState` 两个导出 | 同上 | 去掉 `'declined'` 与不可达分支后**零引用**，留着只会让死成员自己长回来 | 三成员联合类型 `CombatRequestScopeClassification`（`mekaInjectionTypes.ts:193-201`） |
| 不可达漏斗分支：`single-skill/proposed`（上下文推断的候选）的分类成员及其映射 | 同上 + `mekaCombatPrompts.ts` | 没有生产者：漏斗只有「一个标注 ID」「多个标注 ID」「表范围特征且无 ID」「整条消息只有一个正整数」四种出口 | 将来真要引入启发式候选，必须**把成员和它的生产分支一起加回来**，且不得复用它写成 `confirmed`（`mekaInjectionTypes.ts:187-191`） |

**降级但未删除（不是墓碑）**：`parseCombatSkillIdFromUserPrompt` 保留导出（`meka-injection/index.ts`
的对外面），但**不再是生产路径**——唯一生产漏斗是 `combatSkillIdVendorPatchFromUserPrompt`，
回归用例必须走漏斗（`mekaCombatPrompts.ts:546-561`，A6）。

**有意不做（不是遗漏）**：`legacy_module_batch_set_data`（批量写入）**没有实现**——它就是 27 节点
丢失事故里那个批量形态的另一半；Cindy 仓与插件仓（`C:\Workspace\cindy-meka-plugins`）都查不到该
命令名。技能模块的写入面保持「单技能 `legacy_module_import_json` + 显式 `clear_existing=true`」。

**产品侧同步落点（本批文档改动）**：

- `docs/product-rules/meka-skills.md` §5：请求分类与「审批只决定写入」保留，补 **A3 会话级镜像的
  重启边界**、**A4 成员清单的一致性 guard 语义（200 上限 / 截断标记 / 批准后冻结）**、
  **A10 范围段持续注入**、**零输出回合的岛面挂起（`AGENT_ISLAND_SILENT_STOP_HOLD_MS = 10_000`，
  标记同时挂在 `done` 与配对的 turn-end `status` 上 ⇒ 判定与 provider 事件顺序无关；另有单调锚点
  `silentStopHoldMonoUntil` 与非 `Done` 尾巴加固）**；
  同一节修正 `p4_add` 误述、战斗流程 `ghost_list` 发现误述，以及「模型一轮即可重试」的措辞。
- `docs/product-rules/saga2-design-combat-skill-followups.md`：2026-09-22 复盘节的改动清单补齐
  A3 / A4 / A6 / A7 / A10 与岛面挂起；两节 2026-09-02 证据预算原文加时效注记（已删除 + 从未触发）；
  `it(` 计数、Skill 文件大小、插件版本按 2026-09-22 实测更新并**保留历史计数**。
- 本节与 §6.56 的锚点：§6.53 / §6.56 里写下的 `file:line` 在本批改动后又漂移过一次，已在各处以
  「2026-09-22 复核锚点」就地更正；`combatWorkflowPolicy.ts` 的 §6.53 锚点表另见 §6.53 末尾的
  「二次漂移更正」（**表里给 `meka-whitelist-verification.md` / `meka-injection-layer.md` 的锚点列
  同样失效，改这两份文档时需按同一批重新推导**）。

**验证现状（如实）**：本节全部结论是**源码级**（工作树阅读 + `git grep` 计数 + `git diff`）；
**没有**实机运行，**没有**跑 `test:unit*`、`typecheck` 或任何门禁。生产上「预算从未触发、真实会话
累计 3 次」来自本批事故会话的复盘材料，**本节登记人没有独立复算**该会话的工具调用计数。

### 6.58 2026-09-22 卡片答案不被识别为表范围审批：用户给了确认，门禁看不见（D8）与方案块仪式清除

**背景/问题（owner 报告）**：owner 在真实使用后报告「流程门禁拦截了。体验很不顺滑」。复盘到两个真实
CindyMeka 战斗会话：

- `6811f297-9e32-4d8d-b5d0-0e2be39184b4`（「怪物技能伤害改取攻击力」）：Agent 已**只读**解析出表范围，
  按契约用 `ask_user_question` 卡片请用户确认，用户**确实点了**确认项
  （`确认：只改这 15 个伤害节点，技能表参数先不动`）。此后每一次工具调用仍被拒，理由固定为
  「本轮是表范围请求…（**尚未确认任何技能**）」——**包括门禁自己要求的那两次
  `legacy_module_export_json`**。该会话里用户**全程只发过最初那一条聊天消息**，Agent 没有任何办法
  让那次卡片确认生效，最后只能结束回合请用户把同一句话再打一遍。
- `a262a888-9db2-45cf-9741-e1463806481b`（另一个真实战斗会话）：同一形态，2 / 2 命中。

**根因**：Host 的表范围审批门禁**只**从用户的**手打聊天消息**取信号
（`input.prompt` → `combatRequestScopeApprovalPatch`，判据是「整条消息只由肯定词与标点组成」）。
`ask_user_question` 的卡片答案是**另一条通道**：renderer → `RESOLVE_INTERACTION` →
`register.ts` 的 `resolvePendingInteraction`，它从不流经计划层 / 续聊口子的 `input.prompt`。
于是「用户已经明确确认过范围」这一事实**在 Host 侧不存在**，范围成员为空、审批位为 false，
门禁按既有语义（正确地）拒绝每一次写入与取证调用，而提示词又禁止向表范围请求索要单个技能 ID ⇒
用户与 Agent 被夹在两条都忠于契约的规则之间，唯一出路是让用户重打一遍同一句话。

**处理（客户端，本仓）**：

- **新增卡片路径的判定与转换**（`meka-injection/mekaCombatPrompts.ts`）：
  `isCombatScopeAnswerApproval`（`:592-598`）用**首词锚定**判定——拒绝词（
  `先不|暂不|不要|不|否|取消|停止|算了|稍后|再想|no`，`:580-581`）**优先且锚定在开头**，否则看首词
  是否肯定（`:582-583`）；`combatRequestScopeAnswerApprovalPatch`（`:668-683`）把「用户点了确认项」
  转成**与聊天路径逐键相同**的范围确认补丁。聊天路径的尾部被抽成共用 helper
  `combatScopeApprovedVendorPatch`（`:606-615`），两条路径产出的补丁逐键相同。
- **为什么必须首词锚定、不能用聊天判据**：卡片选项标签**必然**带业务内容，真实确认项
  `确认：只改这 15 个伤害节点，技能表参数先不动` 在「整条消息只由肯定词组成」的判据下会被判成新指令；
  而同一张卡片的拒绝项是 `先不执行，我要调整范围或数值`，确认项自身又含「参数先不动」——用**子串**
  搜索「先不」会把确认项本身判成拒绝。锚定首词后两者互不干扰。
- **卡片路径额外强制表范围前提**：`combatRequestScopeAnswerApprovalPatch` 要求
  `previousVendorOptions.mekaCombatRequestScope === 'table-scope'`（`:675`）才产出补丁，镜像缺失或
  非表范围一律返回 null。聊天路径由「整条消息只由肯定词组成」挡住误判，卡片标签不可能满足那条判据，
  所以少了这道前提，任何一张选项恰好以「确认 / 好 / OK」开头的卡片都会写出范围审批——那是**放宽**门禁。
- **接线**（`maker-ipc/register.ts:2846-2887`）：在 `resolvePendingInteraction` 里、**紧跟**既有的
  `goalAskAnswerObserver` 块（同一处 resolve 收口、同一套 catch 口径）追加卡片答案观察者：先排除
  `decision.dismissed === true`（系统空答不算用户确认），再从 `readCombatVendorOptions(sessionId)` 取
  会话现状、逐个答案求补丁、命中即 `rememberCombatVendorOptions(...)` **并**把同一份补丁写进实时
  Session。用模块级 `getMakerIfReady()?.getSession(...)` 而不是 `maker`：`resolvePendingInteraction`
  是模块级函数，`maker` 不在它的作用域里。判定与前提全在注入层，接线处不推断、也不代表 Agent 批准。
- **同一轮可见性（核实过，不是假设）**：策略层读的是 `context.vendorOptions`，即 codex MCP 上下文按
  **引用**持有的那个 `vo` 对象（`packages/maker-core/src/agents/codex/index.ts:5422`），引用同一由
  `packages/maker-core/src/agents/codex/index.test.ts:20343-20373` 的
  `expect(secondCtx?.vendorOptions).toBe(firstCtx?.vendorOptions)`（`:20366`）钉住；
  `Session.setVendorOptions` 虽声明为 async，但三个 runtime 都在**第一个 `await` 之前**就地
  `Object.assign(vo, patch)`（codex `index.ts:13930-13941`、claude-code `index.ts:7015-7025`、
  pi `index.ts:7225-7230`），且 `resolver.resolve(decision)` 先于该块执行 ⇒ 同一轮没有竞态，
  fire-and-forget 调用也已同步生效。
- **提示词正文同步**（`mekaCombatPrompts.ts:171`，`[SAGA2_COMBAT_SCOPE]` 未批准分支）：明写以肯定词
  开头的卡片答案**就是**确认、Host 会**即时**登记、**不得**要求用户把同一句确认再手打一遍，也**不得**
  因为该段是在提问**之前**渲染的（`scopeApproved` 仍读 false）就重复追问同一件事。这处改动**改变了
  注入字节**，但**没有任何逐字节断言覆盖表范围段**：`mekaRuntimeInjectionBaseline.test.ts` 只钉
  controller / server-target / project-paths / target / execution-authorization / server-worker 六段
  与 `vendorOptions` 键序（该文件里**没有** `combatScopeSection` 期望函数，也没有任何 `table-scope`
  的整段 prompt 快照），`mekaRuntimeInjection.test.ts` 对表范围段只断言
  `toContain('[SAGA2_COMBAT_SCOPE]')` 与 `scopeApproved:` 行文本 ⇒ 新措辞**没有**基线期望值需要同步，
  也**没有**测试钉住它。
- **方案块仪式清除**（Fix 2）：`[SAGA2_COMBAT_CONFIG_PLAN]` **不是** Host 门禁——`apps/desktop/src`
  下没有任何代码读它（`grep` 无命中），它只是 controller skill 声明的**内部**检查点。交付后
  `resources/meka/skills/程序/unity/combat-skill-configuration/SKILL.md:156-158` 明写该区块是内部
  检查点、除非用户明确要求看它**不得**抄进对话、且**从来不是**用户需要批准的关口；
  `saga2-entry-model/SKILL.md:49-52` 同步对齐（「`table-scope` 的写入前确认是范围确认，不是方案审批」）。
- **工作树里同批（未提交）改掉的两条拒绝文案**（`meka-projects/combatWorkflowPolicy.ts:2001`、`:2458`
  的 deny 文案，**只有文案**、无门禁语义变化）：把「第一条项目内容证据必须是…」改写为「——先做这一步」，
  并把当时允许的只读动作三类（读注入的总控 Skill / 项目参考、`unity_inspect(action=status)`、
  表范围解析用的白名单只读 Unity 查询）与「P4 写入等要等导出回执到手之后」写清。动因同 owner 的
  「不顺滑」反馈：原文读起来像「什么都不能做」，与门禁实际放行的集合不一致。本项**没有**新增用例。

**验证现状（数字由实现者运行；本节登记人复核了源码与行号，未复跑）**：
`pnpm --filter desktop run typecheck` exit 0；`mekaRuntimeInjection` + `mekaRuntimeInjectionBaseline` +
`combatWorkflowPolicy` + `runtimeConfig.integration` = **137 passed**（更早一次只跑前三个再加
`permissionInteractionPause` = **146 passed**）；读 `register.ts` 源码的 19 个测试文件 =
**487 passed \| 12 skipped**；`permissionInteractionPause.test.ts` 在 harness 依赖注入补齐后
**15 passed**（见下）。**红→绿证据**：把卡片判据换回聊天判据，新用例即以 `expected null to match
object` 转红。**连带修好的存量回归**：`permissionInteractionPause.test.ts` 的 harness 用
`new Function(...)` 编译 `register.ts`，被抽取的卡片审批块新引用的五个模块级名字
（`log` / `readCombatVendorOptions` / `rememberCombatVendorOptions` /
`combatRequestScopeAnswerApprovalPatch` / `getMakerIfReady`）必须一并注入——不注入时命中该分支抛
`is not defined`，而 catch 里记日志又会再抛一次；该测试的注入被扩展（审批判定恒返回 null ⇒ 分支
no-op，暂停 / 迁移 / 超时语义不受影响）。**逐字节基线**：`mekaRuntimeInjectionBaseline.test.ts`
**一行未改**——方案块那两个 `SKILL.md` 经文件载体读取、注入字节不变，而 `[SAGA2_COMBAT_SCOPE]`
正文那处改动本来就不在该文件的断言范围内（见上），因此基线未改**不能**当作这处正文改动的验证。

**未验证项（如实）**：

- **没有 live / Electron 端到端实跑**，也没有读 owner 的实时会话 DB；缺陷的两个会话是 owner 侧的
  复盘材料，本节登记人**没有独立复算**其中的工具调用序列。
- `renderer → RESOLVE_INTERACTION → resolvePendingInteraction → agent 继续` 这条真实链路**没有**现成
  harness；卡片路径的验证是**单测**（注入层判据 + 前提、`combatWorkflowPolicy` 的 D8 端到端策略用例）
  加一条 `register.ts` 的**源码形状断言**，不是行为级集成验证。
- 多问题卡片只要**任一**答案文本以肯定词开头即可批准（**问题文本不过滤**，与聊天路径同样的松度）；
  本轮把这条松度**首次登记**在案（不是本轮引入的行为，也没有收紧计划）。
- resolve 时 `getMakerIfReady()` 取不到实时 Session ⇒ **只写镜像**，同一轮可见性顺延到下一次派发。
- 每个 runtime「`Object.assign` 早于首个 `await`」是**源码阅读**结论，没有集成用例把它钉死。
- 首词启发式对畸形输入 **fail-closed**（`No problem` 会被当成拒绝），词表与聊天路径同一份
  中文 / 英文清单，未扩表。
- 那两条 deny 文案改动**没有**任何新增自动化断言（只由人工阅读 diff 核对为纯文案）。

### 6.59 2026-09-22 事故：Windows 更新永远升不上去 + 无限重下（0.0.22 → 0.0.23，2026-09-23 已修）

- **来源**：线上 0.0.22 客户端同一天内约四小时里的三次失败尝试（14:59 / 15:02 / 18:52，+08:00）
  与其 `cindy-update.log`。根因是 §6.44 同一批代码（`origin/main@0f65d98231`，#4502）。
- **影响面**：仅 Windows 应用内热更；macOS/Linux 走各自的执行器（shell 脚本 / `.deb`），不受影响。
  判据是**「更新器进程最终持有提权令牌」且 `install_writable` 为真**（旧判据
  `may_relaunch_with_current_integrity = !(install_writable && (cli_elevated || process_elevated))`
  为假时才走反提权启动），不是安装路径本身。事故机的链路（逐步对应故障机日志）：
  1. Cindy 本身**以管理员身份运行**，于是更新器**继承**了高完整性令牌却没有 `--elevated`
     （`args.elevated=false`、`process_elevated=true`）——`self_elevate` 只在
     `Ok(true) if !process_elevated` 时才触发（`installer.rs:1496-1511`），故本次**没有 UAC 环节**；
  2. `pin_install_writable()`（`installer.rs:948-957`）在提权进程里走
     `probe_medium_integrity_needs_elevation()` 的 `with_medium_integrity()` 分支
     （impersonate linked medium token）真正探测；模拟态下 `needs_elevation()` 返回
     `Err(1346)`（`ERROR_BAD_IMPERSONATION_LEVEL`，即日志里的
     `[probe] unexpected error writing to …`），而 `medium_integrity_needs_elevation()` 是
     `matches!(probe, Ok(true))` ⇒ **fail-open 成 false**；
  3. 于是 `install_writable_for_staging(cli_elevated=false, needs_elevation=false, _)` = true
     （`installer.rs:558-564`）⇒ `install_writable` 被钉成 true；
  4. 旧判据 `!(true && (false || true))` = false ⇒ 成功路径改走 `launch_de_elevated`
     ⇒ `CreateProcessWithTokenW` 返回 os error 87 ⇒ 日志 `skip elevated CreateProcess of
     writable exe` ⇒ 失败被升级成安装失败。
  因此受影响的是 **0.0.22 且 Cindy 以管理员身份运行**的机器（本次事故机是 all-users 安装被提权
  启动）；**未提权运行的 Cindy 不受影响**：per-user 安装下旧判据因 `process_elevated=false`
  直接为真（走 `launch_detached`），需要 UAC 的保护目录则会先 `self_elevate`，其子进程带
  `--elevated` ⇒ `install_writable_for_staging(true, …) = false` ⇒ 同样走 `launch_detached`。
  这也是「多数用户没被卡住」的原因。
- **现象**：325 MB 热更包每次都下载成功，更新器每次都存活到「重启应用」，但版本永远停在
  0.0.22；三次 `pre-update stat` 的 exe `size/mtime` 完全一致；日志里
  `applyAttempts incremented to 1` 三次都是 1。
- **根因（两层）**：
  1. **替换成功却被回滚**：文件替换完成后，成功路径必须用
     `CreateProcessWithTokenW`「反提权」启动新版；该调用在这些机器上返回
     `ERROR_INVALID_PARAMETER`（os error 87），同一进程的完整性探测写出
     `[probe] unexpected error writing to …: 未提供所需的模拟级别… (os error 1346)`
     （故障机 `cindy-update.log` 第 108/111/114/119/123/126/131 行）。失败被升级成
     `install failed: 已替换文件，但无法在不继承管理员权限的情况下启动 Cindy` →
     回滚一份**已经替换成功**的安装目录。
  2. **放弃闸门永远打不到**：同一次失败把暂存 ZIP 移出 `updates/`（`retry.zip`），主进程
     冷启动发现孤儿 patch-info 后静默 `removePatchInfo()`；下次下载的 `writePatchInfo()`
     重写 patch-info 时**不带 `applyAttempts`**（`cleanOldFiles()` 本身是保留 patch-info 的，
     见 `updateArtifacts.ts`）→ 计数恒为 1，`attempts >= 3` 永不触发 ⇒ 每次失败都整包重下。
- **修法**（对齐上游 `5b10e9babc`「恢复原更新权限流程并保留失败重试」的语义）：
  - `installer.rs`：成功路径与两条失败重启路径一律改回 `launch_detached`；删除
    `launch_de_elevated` / `launch_with_linked_medium_token` /
    `may_relaunch_with_current_integrity` / `AppLaunch::Skipped` 与其致命失败分支。
    **保留**安装目录身份钉扎、`.updating` 独占锁、`SHChangeNotify` Shell 刷新与热更包结构校验
    （上游回退会连这些一起删掉，故当时不采用整体 pick；**该判断已于 2026-09-24 被取代，见下**）。
    > **后续修订（2026-09-24 第三轮上游同步，用户裁决方案 A）**：本轮同步已**整体接纳**上游
    > `5b10e9babc` 的回退，`installer.rs` 取上游版本，因此上面那句「**保留**」**只对后两项成立** ——
    > 保留的是 `notify_shell_associations_changed()`（`SHChangeNotify` Shell 刷新）与
    > `validate_extracted_main_executable()`（热更包结构校验）两项 Meka 投影；
    > `InstallDirIdentity` / `capture_install_dir_identity` / `install_dir_identity_unchanged` /
    > `copy_tree_into_pinned` / `pinned_join` 与 `.updating` 独占锁（`acquire_update_lock`）
    > 已随上游回退一并删除。本条 `updateService.ts` 侧的重试预算与状态机结论**不受影响**。
    > 现行契约以 `docs/dev-rules/cindy-updater.md` 与
    > [`2026-09-24-origin-main-to-meka-main.md`](./2026-09-24-origin-main-to-meka-main.md)
    > §5.2（`UP-05`）与 §6.4（UPD）为准。
  - `updateService.ts`：新增 `updates/apply-state.json` 持久计数（按目标版本归属，
    跨重下存活），`incrementApplyAttempts()` 镜像写入；`checkExistingPatch` 与「下载前闸门」
    两处共用 `spentApplyAttemptsFor()` 判定 `MAX_APPLY_ATTEMPTS=3` 耗尽（放弃动作两处一致：
    删暂存包与 patch-info、清匹配的 relogin 标记），**终态由闸门统一置**
    `error` + `errorCode: 'update_apply_exhausted'` 并广播。新版本广告时预算自然重置，
    版本真正装上后由冷启动 reconcile 清掉该文件。
  - 渲染端 `UpdateBanner`：`update_apply_exhausted` 弹出手动安装引导——主按钮「手动下载新版本」
    （复用 `websiteUrl()`），次按钮「稍后」收起（`dismiss`）。该弹窗是此状态下**唯一** UI
    （`isErrorOnly` 分支不再渲染横幅主体），所以「稍后」之后由侧栏火焰唤回；
    主进程在耗尽后**保持终态**、不再每轮广播 `checking`，避免弹窗被反复拆装/抢焦点。
- **安全取舍（显式登记）**：「提权更新器 + 中等完整性可写安装目录」下重新启动的 Cindy 会继承
  更新器令牌，与 #4502 之前的长期行为一致；上游回退后即为此现状。收紧该组合必须以
  「不把启动失败升级为安装失败」为前提，见 `docs/dev-rules/cindy-updater.md` 的新章节。
- **已发布版本的升级路径（重要，发布侧必须处理）**：0.0.22 → 任意新版本执行的都是
  **0.0.22 自带的更新器**，所以**在 0.0.22 上运行 Cindy 时被提权的那些机器**无法通过应用内更新
  拿到修复（本事故机即此类：all-users 安装 + 以管理员身份启动）。它们只能靠手动运行
  `cindy-meka-<ver>-Setup.exe` 脱困——发布说明与安装包入口需覆盖。
  未提权运行的 0.0.22 不受影响（判据见上文「影响面」）。
- **验证**：`cargo build --release` **exit 0**（仅既有 test-only dead-code 警告）；
  `node apps/desktop/scripts/check-windows-installer.mjs` **PASS**（含 14 个 native 场景）；
  `pnpm --filter desktop run typecheck` **exit 0**；
  `updateService.test.ts` **106/106**（HEAD 基线 **88**：本次纯新增 18 个用例位，含
  耗尽即停、新版本重置预算、达上限不重下、
  每次交付镜像持久计数、**计数跨「重新下载」存活**——最后一条把 `cleanOldFiles` 的保留登记
  去掉后会以 ENOENT 失败，已实测确认它真能抓住该缺陷；另有跨版本不误删、patch-info 单侧计数
  也收口、冷启动自清、启动路径不下载不重启，以及后两轮替换/新增的用例：
  终态跨轮询与离线轮询保持、**终态在 manifest 换版本时释放并广播**、reconcile 正负分支与
  semver 等价形态、in-flight 不宣告放弃、启动路径放弃时清 relogin flag、
  **原子写被打失败时预算仍累积**——这几组断言都做了变异验证）；
  `updateBannerRelaunchEntry.test.tsx` **27/27**（HEAD 基线 **24**；含新增手动安装引导 +
  「稍后后保持关闭」「用户唤回后必须能重开」）；`localDbFatalView.test.ts` **5/5**（终态视图映射）
  与 `localDbFatalScreen.test.tsx` **2/2**（新增，render 级接线：手动下载 / 保留既有重试路径）、
  `updateBannerExhaustedReopen.test.tsx` **1/1**（新增，用真 store 跑「稍后 → 火焰 restore → 重开」）、`i18nBrandPlaceholder.test.ts` **3/3**（新增一条：终态文案按 `BRAND_NAME` 渲染）、
  `userInfoSectionUpdateFlame.test.tsx` **5/5**（HEAD 基线 2；新增终态火焰、其它 error 态不误触发、
  rail 态无入口）；
  更新相关定向套件 **39 文件 / 551 通过 / 5 跳过**——命令为
  `pnpm --dir apps/desktop exec vitest run update windowsInstallationVersion useSplash
  userInfoSectionUpdateFlame localDbFatal`（**手挑的更新相关文件清单，不是
  `pnpm test:unit:related`**；后者在本机跑不到工作区单测，见下）；
  `check:i18n` 5 语言一致（10329 key）；`check:i18n-glossary` 无新增违规；
  `check:brand-terminology`、`check:endpoints`、`ci:scheduler-guard` 均 PASS；
  `node --test scripts/__tests__/dev-docs-contract.test.mjs` 9/9。
- **本机既有失败（非本次引入，已用 stash 基线对照确认）**：`test:runner` 3 条
  （`not ok 136 - CLI`、`not ok 338 - worktree includes staged, unstaged and untracked source;
  commit mode excludes them`、`not ok 341 - CI design commands feed the existing verify job and
  preserve Windows aggregation`，665 项中 655 通过 / 3 失败 / 7 跳过）。
  其中 338/341 是 `spawnSync('bash', ['-e','-c', <CI step>])` 断言；**136 不是** ——
  它是 `scripts/__tests__/design-inventory.test.mjs` 里 `CLI --check` 那条
  （`spawnSync(process.execPath, [CLI_PATH, '--check'])`），失败信息即下面的
  GENERATED 区块漂移，与本条单列的 `check:design-inventory --check` 是**同一处**，
  不要重复计数。干净基线上失败集合**完全一致**，
  故未纳入本次范围。**注意**：本次改了 `docs/` ⇒ `test-related.mjs` 会置 `shouldRunTestRunner`，
  而 `test-workspaces.mjs` 在 test:runner 非 0 时直接 return ⇒ **`pnpm test:unit:related` 在本机
  根本不会执行工作区单测**；因此它的非 0 不能作为本次改动的判据，也不得据此声称门禁通过。
- **未验证**：真机复现（0.0.22 + 提权运行）**未做**；`check-windows-installer.mjs` 的 PASS
  **只覆盖 NSIS 安装器/卸载器编译与 native 目录权限场景，不覆盖任何 Rust 代码**。
- **外部证据（本仓不可复核）**：故障机 `cindy-update.log` 的行号（108/111/114/119/123/126/131）、
  三次失败的时刻（14:59/15:02/18:52 +08:00）、325,203,329 字节的包、`pre-update stat` 的
  `size/mtime`，以及上游提交 `5b10e9babc` 的正文，都来自本仓以外的来源（故障机日志与
  `origin/main`）；本仓只能核对「这些引用与代码路径自洽」，不能独立验证原始记录。
- **审批门**：属 `cindy-updater` 更新链路改动，按 `docs/dev-rules/cindy-updater.md`
  **push / PR / 发布前需维护者确认**；本次修复由用户（维护者）直接指示，提交说明需记录该确认。
- **规则落点**：`docs/dev-rules/cindy-updater.md` 新增「Windows 热更的启动与重试契约」
  （`launch_detached` 不变量 + 重试边界 + 重试预算跨重下存活 + 预算口径 + 发布纪律 + 安全取舍 +
  UI 双模式落点 + 威胁模型）。

### 6.60 2026-09-23 §6.59 修复的对抗性评审轮（5 路并行）与其闭合

- **方式**：按用户要求铺开 5 路**只读**对抗性审查（Rust 更新器 / 主进程状态机 / 渲染端与
  i18n / 端到端事故场景 / 文档与规则合规），各自独立复算并给 file:line 证据；作者汇总后修复，
  再进入第二轮复审。**R1 与 R2 独立复现出同一个阻断缺陷**，说明该轮不是走过场。
- **阻断（已修，第二轮又加固一次）**：新增的 Rust 守卫测试
  `successful_launch_uses_the_current_token_and_is_never_gated_on_integrity` **必然 panic**——
  它用 `source.find("#[cfg(test)]")` 截「生产代码」，而该串**首次出现在 `retry_cli_args` 上**
  （`#[cfg(test)] pub(crate) fn retry_cli_args`），位置在生产启动路径**之前** ⇒
  `production.len() < needle 位置` ⇒ `.expect()` panic；且禁用词扫描只覆盖该锚之前的部分、
  **根本没扫到它声称守住的启动路径**。最终形态：锚改为 `"\nmod tests {"` 并断言全文
  **只出现一次**（测试模块在文件末尾，且它自身含禁用词字面量，必须排除在扫描范围外）；
  切片上界加 `production.len().min(start + 800)` 保护；两条守卫都先做 `include_str!` 的
  **CRLF 归一**（`replace("\r\n", "\n")`）——本 worktree 以 `core.autocrlf=true` 检出，
  含 `\n` 的 needle 在 Windows 上会静默失配（该陷阱正是下面 4 条既有失败里第 1 条的成因）；
  第二条测试不再对共享窗口整体计数，而是**逐个 helper 切片**，各自断言 `launch_detached`
  存在且禁用词不存在（整体计数既指不出是哪一条退化，也无法在新增第三条 helper 时报警）。
- **其余已修（高/中）**：
  1. 终态下点「检查更新」会弹绿色 **「已经是最新版本了」**（闸门返回 `'idle'`）→
     `CheckForUpdateResult` 增独立值 `'apply_exhausted'`，同步 preload / vite-env 类型与
     `checkForUpdateWithToast` + 5 语言文案；
  2. 终态弹窗**不可关闭**且因每轮 `checking→error` **每 30 分钟自动重弹抢焦点** →
     加「稍后」按钮 + 侧栏火焰唤回，并把终态改为**主进程粘滞**（第二轮 N0，见下）：
     `applyExhaustedVersion` 记录被放弃的版本，只要 `status`/`lastErrorCode` 仍指向它，
     该轮就**不广播 `checking`**、也不把 `currentStatus` 悄悄降回 `idle`（含 manifest 拉取
     失败等所有「无事可做」出口）⇒ 渲染端始终停在同一个 `error`，弹窗不再被拆装；
     manifest 改投别的版本时释放。注意 `UserInfoSection` 用的是新增的 `hasBlockedUpdate`，
     不是把 `hasPendingUpdate` 扩义；
  3. 新增的 `discardStagedPatchOnDiskFor` **缺 `isUpdateApplyCommitted()` 保护**，会在
     spawn 窗口内删掉更新器正在读的 ZIP（同文件其它清理都有该保护）→ 已补；
  4. `clearApplyStateFor` 只在 patch-info 存在时可达，而放弃路径已删 patch-info ⇒
     **用户按引导手动安装后记录永久残留** → 增冷启动
     `reconcileApplyStateWithInstalledVersion()`；
  5. 闸门只看持久记录、放弃分支内联 `max(patch-info, durable)` ⇒ **两处口径不一致**
     （内联版还缺 `Number.isFinite` 过滤，畸形/手改计数下会出现「闸门放行、放弃分支放弃」，
     正是要闭合的组合）→ 两处都改为调用 `spentApplyAttemptsFor(version)`；
  6. 下载失败走直接赋值 `currentStatus='error'` ⇒ 防御性地补了「清 `lastErrorCode`」。
     **取证结论（第二轮）**：该行在当前调用链上**不可达**（走到这里之前必先
     `setStatus('downloading')`，而它每次都重置 `lastErrorCode`），因此它是**防御性**而非
     修一个可达缺陷；原有那条「无鉴别力」的测试已删除（见第二轮）。保留它的价值是：将来若在
     下载路径插入新的失败出口，不会把已放弃版本的码带到下载失败上，同时释放粘滞终态；
  7. `discardStagedPatchOnDiskFor` 未清 `relogin-required.flag`（其它 discard 路径都清）
     → 已补，避免手动安装后白挨一次强制重新登录；
  8. 文档不变量**强于代码**（「替换完成后任何重启问题都不得回滚」，但 `launch_detached` 失败与
     3 秒 poll 超时仍 `bail!` 回滚，与上游同形）→ 收窄为「启动的完整性决策不得被令牌编排门控」，
     并显式登记两条残留回滚点；
  9. `cindy-updater/README.md:171-174` 与 `Cargo.toml` 注释仍在描述**已删除**的反提权行为
     （AGENTS.md 文档同步硬要求）→ 已改；
  10. `--install-writable` 的启动侧语义随函数删除而消失 → 已在规则文档写明它现在只影响
      staging。
- **登记为接受/跟进（未改代码，理由在案）**：
  - **预算口径**：计数发生在「已交给更新器」（`spawn` 前，沿用 #3697 意图以封顶 relaunch
    循环），故 UAC 取消 / spawn 失败 / 主程序 60 秒未退出也各消耗 1 次；环境性故障可能把某
    版本推到终态，出路是**等下一个版本号**或手动安装。要区分需更新器写「替换已尝试」收据，
    属独立交付（R2 建议 ①~③、R4 建议拆分 `handedOff`/`confirmedFailed`）。
  - **`forceQuit()` 的 `uncaughtException`**（`process.exit(0)` 不可达 → 16–36s 才退出）：
    与预算口径耦合（>60s 会删包并烧 1 次），但它是**独立既有缺陷**，且源码里的
    `try/catch` 与线上堆栈（异常自 `BrowserWindow.emit` 同步逃逸）**对不上**，需单独定位后
    再修，不在本次外科移植内。
  - **无 in-app 复位入口**：记录只按版本号归属 ⇒ **同一版本号重新出包（repack）会被永久拒绝
    自动更新**。已把「任何 repack 必须递增版本号」写进规则文档的发布纪律。
    （**降级不受影响**：记录在该版本成为*已安装*版本时就被清 —— `clearApplyStateFor` 用
    `compareAppUpdateVersions === 'same'`，冷启动 `reconcileApplyStateWithInstalledVersion()`
    负责触发。）
  - **提权启动的安全取舍**：上游回退后重新启动的 Cindy 继承更新器令牌（提权更新器 ⇒ 提权
    常驻）。R4 建议「尽力反提权 + 失败退化、永不升级为失败」，但那要把已删除的 ~100 行
    unsafe Win32 重新引入（且在被影响机器上必然先失败一次），属新设计决策，不夹在本次移植里；
    现状与取舍已写入规则文档。
  - **Rust 守卫测试的执行面（本轮已解锁）**：§6.44 登记的既有缺陷（`installer.rs` 内 3 处未加
    `#[cfg(unix)]` 的 symlink 测试：`install_dir_identity_rejects_a_swapped_reparse_point`、
    `copy_tree_into_pinned_rejects_a_swapped_destination`、`pinned_join_rejects_a_descendant_junction`，
    属性行 `:3380` / `:3444` / `:3466`，函数体 `:3382-3406` / `:3446-3464` / `:3468-3483`）
    会让 `cargo test -p cindy-updater` 在 Windows 上**编译不过**，而 `cargo build` 不编译
    `#[cfg(test)]`、CI 也不跑 cargo ⇒ 两条守卫此前**任何门禁都不会编译它**。本轮给那 3 条
    Unix-only 测试补了 `#[cfg(unix)]`，现在 `cargo test --lib` 在 Windows 可编译并执行
    **65 项**：本次新增的两条守卫
    （`successful_launch_uses_the_current_token_and_is_never_gated_on_integrity`、
    `abandon_and_early_failure_relaunch_with_the_current_token`）**均 ok**。
  - **同一次执行暴露 4 条既有失败**（与本改动无关，已用 stash 基线对照证明）：把本次改动 stash
    掉、只补那 3 个 `#[cfg(unix)]` 属性后重跑，得到**完全相同的 4 条失败**（60 passed /
    4 failed / 1 ignored）。逐条原因已定位，**并非同一类成因**（只有第 1 条是源码形状/CRLF），
    且都属「套件此前不可编译、从未被执行」的既有问题，**未纳入本次范围**，需另立交付修复：
    1. `protected_staging_is_created_with_the_security_descriptor`——**唯一**的源码形状/CRLF
       问题：needle `#[cfg(target_os = "windows")]\nfn create_directory_with_high_integrity`
       在 CRLF 检出下永不匹配（文件里是 `]\r\nfn`），于是 `unwrap_or(start)` 退回**第一处**
       `fn create_directory_with_high_integrity`，其后 900 字节窗口内没有 `CreateDirectoryW` /
       `SECURITY_ATTRIBUTES` ⇒ 断言失败；
    2. `protected_staging_tree_creates_missing_directories`——`installer.rs:4795` **os error
       1314**（客户端没有所需的特权）：`create_protected_staging_tree` 会走 Win32 安全描述符
       路径（`D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)S:(ML;;NW;;;HI)`），非提权测试进程拿不到
       `SeSecurityPrivilege`；
    3. `program_data_sweep_keeps_unrelated_cindy_update_prefix_dirs`——`installer.rs:3146`
       **os error 5**（拒绝访问）：`fs::File::open(&stale_staging).set_modified(..)` 打开的是
       **目录**，Windows 上不允许；
    4. `busy_lock_does_not_delete_the_active_updater_archive`——fixture 用 `args.pid = 0`，
       而 Windows 的 PID 0 是真实存在的 Idle 进程，更新器的父进程等待循环因此记录
       `[pid-wait] pid 0 still alive after 60s, giving up` → `主程序在 60 秒内没有退出，更新中止`
       （`installer.rs:1444-1448`）→ 这次被判为终态并 discard，ZIP 因此被删掉，
       `installer.rs:3783` 的断言失败（**不是**「锁被占用所以拒绝」那条路径）。
  - **命名（`engineering-conventions.md` §8）取舍**：新增名 `apply-state.json`、
    `UPDATE_APPLY_EXHAUSTED_ERROR_CODE`、`update_apply_exhausted`、`update.applyExhausted.*`、
    `titleBar.updateCheckToast.applyExhausted` **均不带 `meka`**。理由是它们与同子系统的既有名
    保持一致（同目录已有 `patch-info.json`、`.updating`，日志为 `cindy-update.log`），属「层内
    实现名」而非安装身份／用户数据目录／协议／更新渠道这类需要 Meka 词面的标识；沿用 §6.49 P2-1
    的实际口径（模块名与跨模块导出名带 meka，层内私有名保留短名）。如需改名请在评审中提出。
  - **日志口径无新增落点**：新增的 `durable apply attempts for v%s: %d/%d`、
    `Update to v%s already failed %d times …`、`Patch v%s failed to apply %d times …`
    只含版本号与计数，**无路径、无用户内容、无凭证**；`log-upload-and-redaction.md` 的白名单按
    scope 放行（`updateService` 属放行 scope），故**无需**脱敏规则变更，本判断已复核。
- **第二轮复审（R2 主进程+渲染端 / R6 文档，均为只读）的新发现与本轮闭合**：
  - **N0【必修】「每版本最多自动弹一次」当时并不成立**：终态下每轮轮询都会先广播 `checking`
    （渲染端把 `checking` 渲染成「无事可跟」并卸载弹窗），下一个 `error` 再以旧的 `open=true`
    重挂 ⇒ 每 30 分钟重放开场动画、把焦点抢回主按钮；且 manifest 拉取失败时 `currentStatus`
    会**静默**回到 `idle`（不广播），渲染端停在 `checking`、连火焰入口一起消失。
    → 改为**主进程粘滞终态**（`applyExhaustedVersion` + `heldApplyExhaustedVersion()`：仅在
    `status==='error'` 且 `lastErrorCode` 仍为该专用码时生效）：该轮不广播 `checking`，
    所有「无事可做」出口（manifest 失败 / invalid / same / older / 无资产）改走 `settleIdle()`，
    并在**算出 `latestVersion` 之后、那三个 early-return 之前**释放终态（清
    `applyExhaustedVersion` / `lastErrorCode` 并广播 `idle`）——放在它们之后会让终态永久留在
    进程里（只能重启恢复）而 `checkForUpdate` 已返回 `'idle'`，弹窗说「请手动安装」、toast 说
    「已经是最新版本」，自相矛盾。渲染端**不再有独立的一次性 ref**（它当时是惰性的，也拦不住
    拆装重放）：自动弹只由 `dismissed` 门控 —— `dismissed === false` 时重新挂载会重新自动弹，
    `dismissed === true`（用户点过「稍后」）时**不会**（该标记在模块级 store 里跨卸载存活），
    此时唯一回入口是侧栏火焰，第三轮已把这条真值表写进规则文档。
  - **N1【应修】新增结果值漏了一个消费点**：`LocalDbFatalScreen`（本地库被更高版本升级后的
    强制更新界面）把任何 `error` 都映射成 `no-update`，主按钮「检查更新」的返回值被
    `.catch(()=>{})` 吞掉 ⇒ 终态下它是**死按钮**，而该界面通常正是唯一出路 →
    `resolveLocalDbFatalView(status, errorCode)` 增 `apply-exhausted` 视图，主按钮改为打开官网
    手动下载（+ 5 语言 `localDbFatal.applyExhausted.*`，并补 render 级接线用例）。
  - **N2【应修】预算在交付时计费，所以「3/3」可能包含正在飞的这一次**：原实现会在一次
    **可能马上成功**的 apply 之上宣告版本死亡并把它钉成 `abandoned` → 闸门在
    `isUpdateApplyCommitted()` 时改为**推迟到下一轮**再判定（成功则重启，失败则下轮照常放弃）。
  - **N3【应修】两条放弃路径对 `relogin-required.flag` 口径不一致**：冷启动先到
    `checkExistingPatch` 的放弃分支（只删 zip + patch-info），轮询路径才会走闸门（会清 flag）
    ⇒ 手动安装后是否被要求重登取决于先跑到哪条 → 放弃分支改用同一
    `discardExistingPatch(..., true)`，并补测试。
  - **N4/N5/N6【建议】一并收紧**：`checkExistingPatch` 与闸门共用 `spentApplyAttemptsFor`
    （含 `Number.isFinite` 过滤）；`reconcile`/`clearApplyStateFor` 的版本比较改用
    `compareAppUpdateVersions`（`v0.0.64` / `0.0.64+build` 都判 same，字符串相等会漏清）；
    `writeApplyState` 直接改用仓内共享的 `atomicWriteFileSync` / `readAtomicFileSync`
    （Windows 上 AV/索引器会让裸 `rename` 抛 EBUSY/EACCES；写丢一次镜像就少一次投递，
    持续写丢就复现本次要修的无限重下），并把 `apply-state.json.bak` 一并列入
    `cleanOldFiles()` 保留名单；终态弹窗不再调用 `markAutoShown`
    （那个 `decidedVersion` 属 ready 横幅的探针语义，在终态里写它反而可能让同一版本的
    ready 横幅跳过 busy 探针）。
  - **第三轮（主进程 / 渲染端+i18n / 文档事实核对）的新发现与闭合**：
    - **终态无法释放（必修，已修）**：释放点原先排在 `invalid`/`same`/`older` 三个 early-return
      之后，而 `settleIdle()` 捕获的是入口快照 ⇒ 运营撤包或回退到已装版本后，终态与
      「不再广播 `checking`」会永久留在进程里（只能重启恢复），而 `checkForUpdate` 返回
      `'idle'`。已把释放点前置并**广播** `idle`，新增用例
      `releases the terminal state once the manifest stops advertising that version` 钉住
      （含「释放后下一轮轮询恢复 `checking`」）。
    - **`writeApplyState` 低于仓内原子写基线（必修，已修）**：见上 N5/N6 条。
    - **渲染端「验证口径失真」（必修，已修）**：原先那条「重复同态广播不重开弹窗」的
      3 次 rerender 断言**恒真**（依赖不变、组件未重挂、也没有模拟任何广播），且它声称保护的
      `applyExhaustedShownForRef` 在当时的关闭路径下**是惰性的**。已删除该 ref 与该断言，
      改为如实描述「主进程保证不被拆装 + 渲染端只由 `dismissed` 门控」，并把用例改名成
      `stays closed after "later" until the user reclaims the entry`（对「删掉 `|| dismissed`」
      具有鉴别力，已实测）。
    - **`update-get-status` 的 version（应修，已修）**：终态下 `readyVersion` 已被清空，
      渲染端 remount 时拿到 `errorCode` 却拿不到版本号；快照改为
      `applyExhaustedVersion ?? readyVersion`。
    - **放弃记录的落盘条件（应修，已修）**：`state?.abandoned !== true` 在记录属于**另一版本**
      时也会跳过写入，使终态只存在于内存；改为「同版本且已 abandoned 才跳过」。
    - **品牌串写死（必修，已修）**：`update.applyExhausted.description` 在 5 语言里把品牌写成
      字面量 `Cindy`，而 `BRAND_NAME = 'Cindy Meka'`、同族 `update.translocated.description`
      用的是 `{{appName}}` ⇒ 同组件内出现两个产品名，且改名单一事实源覆盖不到它
      （`check:brand-terminology` **不会**拦这种「写对了但写死了」的情况，它只拦禁用拼写）。
      5 语言统一改为 `{{appName}}`。
    - **火焰唤回链（应修，已补测）**：新增
      「`hasBlockedUpdate` 时渲染火焰并触发 `restore`」「其它 error 态不得变成唤回火焰」
      两条 `UserInfoSection` 用例，以及 `LocalDbFatalScreen` 的 render 级接线用例。
    - **提交前发现的孤儿包（既有，仅登记）**：`handleApplyFailure` 先删 patch-info，随后放弃
      路径的 `discardStagedPatchOnDiskFor` 已无 patch-info 可读 ⇒ 那份 325 MB 暂存 ZIP 要等
      下一次（别的版本）下载时的 `cleanOldFiles` 才被清掉。修前就存在，未纳入本次。
    - **`apply-state.json` 写失败会让预算不累积（必修，已修，第五轮补齐）**：增量的基准原先
      取自磁盘读值，而 `writeApplyState` 吞掉写异常 ⇒ 写路径退化时读值停旧、每轮交付都只算
      1 次，上限打不到、终态永不建立，同一会话里连续重试就会退回「无限重下」——正是本次要消灭
      的形态。第五轮又指出：**「文件可读但写被拒绝」**（AV/EDR 只锁写、只读属性）这个更常见的
      形状下，`state ?? mirror` 仍会让基准停在盘上旧值（每次都算「1+1」）。最终形态：
      写成功与否都把值留在**进程内镜像**（`applyStateMirror`），增量基准取同版本
      `max(磁盘, 镜像) + 1`（单调，不再信任「能读就够新」），读侧 `spentApplyAttemptsFor()`
      取 `max(磁盘, 镜像, patch-info)`。两条同形用例钉住：①主文件与 `.bak` 都是非空目录
      （读也失败），3 次交付后给出终态；②主文件**可读**（预置 `attempts: 1`）、只让对
      `apply-state.json` 的 rename 抛 EBUSY（读成功但写被拒），2 次交付后给出终态
      ——去掉镜像或退回「读成功即信磁盘」都会实测失败。注意镜像随进程结束消失，跨重启仍只有
      持久化文件能记数（该边界已写进规则文档的「不变量」小节）。
    - **持有时仍答 `'idle'` 的两处出口（应修，已修+已补测）**：manifest 无资产、以及跨实例
      渠道变更这两条「本轮没有可装的更新」出口，在持有终态时回车 `'idle'`，会让 toast 说
      「已经是最新版本」而弹窗说「请手动安装」；改为回答 `'apply_exhausted'`（状态保持终态），
      并各补一条断言（此前无任何覆盖）。
    - **版本身份口径统一（应修，已修）**：记录归属、`patch-info` 匹配、`discardStagedPatchOnDiskFor`、
      放弃时的 `readyVersion` 比较与释放判断原先用字符串相等，而 `clearApplyStateFor` 用 semver
      等价 ⇒ 同一版本号的另一种拼法会被当成新版本、白送一份预算；现统一为
      `isSameVersionRecord()`（semver 等价）。（`relogin-required.flag` 与 patch-info 的比较
      也一并统一。）
    - **`clearApplyStateFor` 的 fail-open 删除（应修，已修）**：读失败时 `state === null` 会直接
      删文件，可能删掉**另一版本**的记录；现按 `unreadable` 标记区分，读失败一律不删。
    - **文档事实漂移（第三轮，已改）**：真值表原写「重新挂载会再自动弹一次」——对
      `dismissed === true` 这一行是**假的**（该标记在模块级 store 里跨卸载存活，effect 直接早退），
      已改为「重新挂载不会重开；唯一回入口是侧栏火焰（rail 态需先展开）」；
      §6.59 的 HEAD 基线数字改为实测的 **88 / 24**（原先误把本次改动后的 98 / 25 当成 HEAD），
      并删掉一句编辑残留。
  - **第六轮（只读，冻结树验 delta）结论：可交付，0 必修**；3 条应修已一并闭合：
    ①「可读但不可写」用例补上**前提断言**（盘上仍为 `attempts: 1` 且 rename spy 确被调用），
    否则将来原子写改用 `copyFile` 会让 spy 静默失效、用例退化成 sibling 的副本；
    ②渠道变更出口改用**另一个版本**的 manifest，避免「整段 early-return 被删」时因随后撞上
    同一版本的闸门而**为错理由通过**；③规则文档补上增量基准的精确定义
    （同版本 `max(磁盘, 镜像) + 1`，磁盘可读不等于够新）。
    另补一条用例：盘上记录属于**别的版本**且写被拒时，预算仍必须靠镜像累积（旧写法会把镜像
    整个丢掉、`attempts` 恒为 1）；rail 态用例里删除的
    `expect(restore).not.toHaveBeenCalled()` 是**恒真**断言（rail 不渲染该按钮），
    删除不损失覆盖，此处登记。
  - **测试鉴别力（逐条变异验证）**：原「下载失败不被旧预算顶替」一条**无鉴别力**（已删除，
    理由见条目 6）；本轮替换/新增的断言都注入反向改动确认必然失败并实测失败——终态不广播
    `checking`、离线轮询不降级、**终态在 manifest 换版本时释放并广播**、in-flight 不宣告放弃、
    启动路径放弃时清 relogin flag、reconcile 的 semver 等价形态；渲染端「稍后之后保持关闭」
    （删掉 effect 里的 `|| dismissed` 即失败）也实测过；「用户唤回后必须能重开」那条是**直接改
    mock 的 `dismissed`**，能抓的是「删掉 effect 的重开 / 去掉 deps 里的 `dismissed`」，**不是**
    「删掉 `restore()` 里的重置」——真 store 的 `restore → 弹窗重开` 链路由新增的
    `updateBannerExhaustedReopen.test.tsx`（不 mock store）覆盖。
  - **文档漂移（R6，已逐条回改）**：`cindy-updater.md` 仍写那 3 条 symlink 测试「已知未修、
    Windows 无法编译」（与代码相反）；§6.59 仍写渲染端「只给一条出路」（实际两个按钮）；
    §6.60 仍写第二条守卫是「计数 == 2」并引陈旧字节锚点（均已改为按 helper 切片 + 锚点唯一性
    断言的描述，并删除会漂移的字节数字）；`hasPendingUpdate` 纳入终态的旧措辞、
    `dev-rules` 里「重下会删 patch-info」的错误归因、「降级回该版本也会被永久拒绝」
    （reconcile 会清）、预算判据表述均已修正。
  - **UI 证据落点**：本次 UI 改动只有「新增一个 `ConfirmDialog` + 一个 toast 文案 + 侧栏火焰既有
    唤回路径 + `LocalDbFatalScreen` 的一个新视图态（复用同一个 `ConfirmDialog`、主按钮改走
    `window.open(websiteUrl())`）」，**零新增样式／颜色／圆角／尺寸硬编码**，浅深色均走既有语义
    token（依据 `docs/design-rules/DESIGN.md` §5、`design-governance.md` §13）。文案键为
    `update.applyExhausted.{title,description,download,later}`、
    `titleBar.updateCheckToast.applyExhausted`、`localDbFatal.applyExhausted.{title,description,download}`
    （均 5 语言）。**未做实机双模式目检**，如实登记为未验证。
    `check:design-inventory --check` 在本机干净基线上即失败（GENERATED 区块漂移），无法用它判定
    本次 renderer 改动是否引入库存偏差——已单独核对新增 `ConfirmDialog` 用法与既有
    `translocated` / `spawnFailed` 弹窗同形。
- **本机既有失败（同上，用 stash 基线对照确认非本次引入）**：`test:runner` 3 条
  （`not ok 136 CLI`、`338`、`341`）与 `check:design-inventory --check`（GENERATED 区块不同步）。

### 6.61 2026-09-24 无资产 / 版本无关包的手动「检查更新」不再说「已经是最新版本了」（§6.60 条目 1 的遗漏分支）

- **问题（与 §6.60 条目 1 同一形态的遗漏分支，不是新问题类型）**：§6.60 已为「耗尽预算」补了
  独立结论码 `'apply_exhausted'`，但 `doCheckForUpdate()` 里另外两个「确实有新版、只是这一轮
  拿不到」的出口仍返回 `'idle'`，`checkForUpdateWithToast.ts` 照旧弹绿色「已经是最新版本了」：
  ①清单广告的版本**严格新于**已装版本、但 `resolveUpdateAsset()` 为空（Linux 清单无
  `installer`、其它平台无 `hotfix`）；②版本无关包（占位 `0.0.0` / `0.0.0-*`）被有意短路禁用
  应用内更新。代码里 `:1553` 的注释早已识别过同类风险（`apply_exhausted` 特意返回非 `idle`
  的理由就是「不能一边弹手动安装、一边说已是最新」），本次是把同一个理由补齐到这两个出口。
- **改动**：`CheckForUpdateResult` 增两个独立值 `'no_asset'` 与 `'versionless'`
  （与 `'apply_exhausted'` 同形，**不是** `'idle'` 的变体）；`checkForUpdateWithToast` 分别映射到
  新文案 `titleBar.updateCheckToast.noAsset` / `.versionless`（5 语言）；
  preload / `vite-env.d.ts` 的 `checkForUpdate` 返回类型同步。
  **未新增 `UpdateStatus`**：两处都没有横幅/弹窗要显示，主进程状态照旧停在 `idle`，
  只有「手动检查的答复」变了——为它们新增状态值等于给同一个事实造第二套重复概念。
  **versionless 的禁用语义一字未动**：不拉清单、不下载、不 relaunch，
  `isVersionlessAppVersion` 与启动 handler 的短路均保持原样，唯一变化是结论码。
- **优先级**：若这一轮仍持有被放弃版本的终态（`heldApplyExhaustedVersion()` 命中同一版本），
  无资产出口继续答 `'apply_exhausted'`（终态是更强的结论，且渲染端此刻正显示手动安装弹窗）。
- **启动链路不受影响**：`update-check-startup` 在 versionless 与无资产两处都**先于**任何 toast
  返回 `hasUpdate: false`，splash 直接进第二阶段，没有对用户说反话的出口。因此新结论码只出现在
  `update-check-now`（**用户手动检查**）与 30 分钟后台轮询（轮询忽略返回值）。
- **文档与测试**：`docs/dev-rules/cindy-updater.md` 新增「手动「检查更新」的结论码必须与真值
  一致」一节（三类结论码真值表 + 优先级 + 「改动词表要同步三处」）；
  `updateService.test.ts` 的 Linux 无 installer 用例改为断言 `'no_asset'`，版本无关豁免两条改为
  断言 `'versionless'` **且** `getUpdateStatus()` 仍为 `idle`（钉住禁用行为不变，此前的
  `expect(result).toBe('idle')` 已不再成立），新增两条用例：darwin 下无 hotfix 的 no-asset 分支，
  以及 `update-check-now` reply `= { result: 'no_asset' }`（渲染端 toast 的唯一来源）；
  新增 `renderer/lib/__tests__/checkForUpdateWithToast.test.ts`（此前不存在该映射的测试），
  断言 `no_asset` / `versionless` / `apply_exhausted` 都不再落到「已经是最新版本了」。
- **术语**：新文案不出现「任务／对话／消息」，`task-and-conversation-naming.md` 无适用面；
  中文沿用 `i18n/GLOSSARY.md` 既有的「安装包」译法；英文源刻意不含 `Dev`，避免落入 Dev 徽标
  术语的条件禁用集（`开发版` / `開発版` / `개발판`，禁用条件是 en 含 Dev）。
- **验证现状（如实，不得写强）**：按仓库「门禁留到交付时一次跑完」的规则，本次**只做一次定向
  取证**：`pnpm exec vitest run src/main/__tests__/updateService.test.ts` → **1 file passed /
  108 tests passed，exit 0**（覆盖 apply_exhausted 全部既有用例、patch 应用、失败重试计数与
  versionless 豁免，证明状态机语义未被破坏）。**未跑** `test:unit:related` / 任何 `typecheck` /
  `check:i18n` / `check:i18n-glossary` / `check:brand-terminology`；**新增的
  `checkForUpdateWithToast.test.ts` 本次未执行**（受「最多一个针对性单测文件」约束），
  交付时会随门禁首跑。**未做实机双模式目检**——本次只改 toast 文案，未新增样式或颜色。
- **并发工作区提示**：本次交付时工作区里另有未提交的 `plugin-market/**` 与
  `meka-whitelist-verification.md` 改动（非本次产生），上面的定向取证只涉及 updateService 链路。

### 6.62 2026-09-24 Meka 独立插件渠道恒发 `x-cindy-version: 0.0.0`，该渠道的服务端版本兼容门整体失效（上游渠道未受影响）

- **现象**：Meka 独立插件渠道（`meka-plugin-market:*`，走 MCPRouter registry）的目录 / 详情 / 下载
  请求**一律**带 `x-cindy-version: 0.0.0`，发布包里也一样。
- **根因（两句）**：`MekaPluginMarketApi` 构造时只传了 `mekaFetcher`，第二个参数落到父类
  `PluginMarketApi` 的构造默认值（`plugin-market/api.ts:67-74` 的版本读取器默认 `() => '0.0.0'`），
  于是恒发 `0.0.0`。协议把 `0.0.0` 判成 **versionless ⇒ 无条件放行**
  （`packages/plugin-protocol/src/manifest.ts:1087-1089,1131`），所以这个渠道的**版本兼容门整体失效**，
  连正式 `0.0.x` 包也被当成 dev 占位；上游 Cindy 渠道（`plugin-market:*`）在 `service.ts` 早已显式传
  真实版本，故**只有 Meka 渠道**受影响。
- **改动**：`MekaPluginMarketApi` 的版本读取器改为**必填**构造参数（`api.ts:210-211`：
  `constructor(identityVersionReader: () => string)` + `super(mekaFetcher, identityVersionReader)`），
  "漏传 ⇒ 落到默认 `0.0.0`"这条路径在结构上不再存在；`isConfigured()` 覆写为 `mekaConfigured()` 的
  语义**一字未动**。身份解析同时收口到 `plugin-market/clientIdentity.ts`——**它是 `app.getVersion()`
  在本仓的唯一读取处**——两个渠道的构造点改为 `pluginClientVersionReader('meka')`
  （`registerIpc.ts:62`）与 `pluginClientVersionReader('cindy')`（`service.ts:649`）。兼容下限自此在
  **Meka 自己的版本空间**里表达，不借用上游渠道的读取器。
- **影响面**：**仅** Meka 插件分发渠道（MCPRouter registry 三个请求的版本头）；**上游 Cindy 渠道的
  请求头行为未变**，且这一点在同一轮用例里被一并钉住。不改任何跨端协议（`0.0.0` 的 versionless 语义
  是上游既有契约，只读引用）。
- **验证方式**：新增两条用例——`apps/desktop/src/main/plugin-market/__tests__/api.test.ts`
  （Meka 渠道 listAll + download 的 `x-cindy-version` 等于读取器给的真实版本且**不是** `0.0.0`；同一轮里
  Cindy 渠道仍由自己的读取器决定版本头；另断言 Meka `isConfigured()` 仍只认 MCPRouter 绑定）与
  `apps/desktop/src/main/plugin-market/__tests__/ipcErrorBoundary.test.ts`（**源码级守卫**：
  `mekaService()` 构造点必须传 `pluginClientVersionReader('meka')` 形态的身份——`mekaService` 未导出、
  单测不可达，源码断言是防「退回无参构造或退回自写字面量 getter」的门禁）。
  **门禁尚未统一跑**：按仓库「门禁留到交付时一次跑完」的规则，本次只做**一次定向取证**
  （`pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/api.test.ts
  src/main/plugin-market/__tests__/ipcErrorBoundary.test.ts` → **2 files / 26 tests passed**，
  含上述 3 条新增断言）；`test:unit:related` / 任何 `typecheck` / 其余门禁**留待交付时一次性执行**。
- **兼容边界（不得写强）**：源码仓与「版本无关打包」按设计就是 `0.0.0` 占位
  （`isVersionlessAppVersion`；`apps/desktop/package.json` 跟随上游占位值，见 §6.15 的「上游默认值」），
  此时**两个渠道都发 `0.0.0` 是预期行为**；本条保证的是**发布包**（打包时已写入真实版本）不再
  「恒发 `0.0.0`」。**未做实机抓包或服务端日志确认**——该实证登记在
  `meka-whitelist-verification.md` WL-9 的实机验证项，本轮**未执行**。
- **白名单落点**：`docs/dev-rules/meka-whitelist-verification.md` WL-9 新增**不变量 5**（含代码锚点、
  上述自动化门禁与「`0.0.0` 占位构建」边界说明）。

### 11.26 2026-09-23 默认角色承接「通用开发」职能：出厂全量 + 规范类元数据渐进披露 + 移除通用开发

> 本条是**新条目**（不改写历史）。**更正（2026-09-23 第二批）**：本句原先写「上文 §6.50 与 §5
> 里描述旧契约的行已在本次一并更新」，其中 **§5 部分成立、§6.50 部分不成立** —— `git diff` 证明
> §6.50 的正文**一行未改**（本次只改写了 §5「项目与角色配置的运行时契约」里描述现状的契约句）。
> §6.50 的**历史台账条目一律保留原样**，它描述的旧契约已由 §11.26 / §11.27 取代，并**已在 §6.50
> 原处追加「已被反转」标注**（只追加、不改原句）；与之相关的两处冲突在下文「与既有裁决的冲突」里
> 如实说明。上一句之所以必须更正：把「未改」写成「已一并更新」是**假陈述**，且会让读者以为 §6.50
> 的现在时旧契约句已被就地修正。

- **默认角色的职能变更（本次核心）**：共享默认角色（`<projectId>-default-role`）由
  「**不做任何角色级注入**」改为「**出厂即默认包含该项目的全部技能、提示词与规范**」。
  实现是 manifest 置 `useProjectDefaults: true` + `includeAllProjectMetadata: true`，
  并承接原「通用开发」的行为契约 prompt（**已删除其中面向 SAGA2 战斗流程升级的整段**）；
  `skills` / `rules` / `promptFragments` / `mcp` / `projectMetadataSelection` 的显式列表
  **刻意留空**（避免「显式列表」与「全量展开」两套来源漂移）；**不带 `workflow`**、
  **不注入任何战斗 promptFragments**（进入战斗的唯一判据仍是
  `runtime.workflow === 'saga2-combat-development-v1'`）。
  > ⚠️ **同日第二批的两处修正**（本段不删除，保留为当轮记录）：manifest 另加
  > `includeAllBundledSkills: true`（第三个全量开关），且 `mcp` 不再留空 ——
  > 显式恢复原「通用开发」pin 的 `meka-design`。二者原因见 §11.27 F4。
  它仍然**只读、不可删除**：`meka-role:update` 继续抛 `MEKA_BUILTIN_READ_ONLY`，
  删除守卫仍是「所有 `is_builtin = 1` 都不可删」；`meka-role:read-manifest` 对它**仍返回内存
  manifest、不做运行期展开**（只读角色没有「可写一致」要求，展开会把项目文件与 bundled catalog
  的 IO 拉进 IPC 读路径）。
  > ⚠️ **该句已于同日第二批被反转**（不删除，保留为当轮结论）：现状是 `read-manifest` 走配置 IO
  > 路径并返回展开后的有效清单 —— 见 §11.27 W10 与 §5「项目与角色配置的运行时契约」。
- **规范类元数据的交付形态（渐进披露）**：`agents-md` / `rule` 不再把正文内联进 prompt，
  改为 `MekaRuntimeConfig.projectReferences`（`MekaProjectReference{ scope, path, description,
  itemType }`，**正文刻意不在其中**），由**新增注入段** `meka.project-references`
  （**order 65**、marker `[MEKA_PROJECT_REFERENCES]`）投递「**作用范围 | 绝对路径 | 描述**」清单，
  正文由 Agent 在工作涉及该目录时用原生 read 工具按需读取。
  - 段文本常量唯一来源：`apps/desktop/src/main/meka-injection/mekaCombatPrompts.ts` 的
    `mekaProjectReferencesPrompt`。
  - **战斗 workflow 角色不走这条通道**（§11.27 F3）：`workflow === 'saga2-combat-development-v1'`
    时 `agents-md` / `rule` 保持改动前的内联正文、不产出引用条目 ⇒ 段 65 拿到空集合、整段不渲染。
  - **空集合 ⇒ 整段不渲染**；排序 = `scope` 升序 → `path` 升序（确定性 ⇒ 前缀稳定）；
    `scope === ''` 渲染为 `(项目根)`。
  - **只在 bootstrap 路径注入**；`resolveFrozenInjection`（resume）**不注入该段** ——
    它与角色段 60 / 70 同进同出（I4：resume 不重解析项目/角色）。
  - 描述来源是**扫描期确定性产出**（frontmatter `description` → `title` → 正文首个**结构元素**，
    即先出现的 ATX 标题；若先出现的是非空段落则取该段首句、其后的标题**不顶掉**它 ——
    `metadataScanner.ts` 的 `probeReferenceBody`；折叠空白、≤300 字符、按码点截断），
    运行期再按 `description → displayName → name →
    相对 sourcePath` 兜底并同样有界化；**绝不由模型生成**（会破坏 system 前缀稳定性与缓存率）。
  - 动机是**体积与 argv**：某真实项目 6 条 `agents-md` 正文合计 95,418 B，引用化后该样本
    `promptText` 从约 42,600 字符降到约 4,900 字符；内联会把默认角色（新建会话的默认选中项）
    的 system 前缀推到 Pi 的 win32 argv 预算（30,000 字符）之外，而超限报文误指「Pi skills 太多」
    （规则见 `docs/dev-rules/pi-harness.md` §4 不变量 12 与白名单 WL-15）。
- **移除「通用开发」（D4 = A：直接重绑 + 删旧行/旧文件）**：删除包内
  `apps/desktop/resources/meka/roles/general-development.json`；新增
  `RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES = ['general-development', 'system-development',
  'system-overview', 'system-debug']`。启动播种事务内的顺序是**承重的**：
  为所有项目建/收敛默认角色行 → `backfillSessions`（`meka_project_id IS NULL` → `'saga2'`）→
  别名会话重绑到 `meka_project_id || '-default-role'` + 删 saga2 旧内置行 → 固定目标映射
  （`combat-config` / `combat-debug` → `combat-development`）。两张表的分工必须保持：
  别名依赖会话所属项目、表达不成 `[旧 id, 新 id]` 二元组，因此不能扩 `RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS`。
  两处硬编码兜底改指默认角色：`meka-injection/mekaResolvePlan.ts` 的历史会话派生、
  `maker-ipc/register.ts` 的 Orca lead 兜底。
  > 方案稿 §3.4 曾把这里记作「**三处**硬编码兜底」，其中第三处是 `maker-ipc/register.ts` 的
  > 冷启动前置校验（`!workingDir || !mekaProjectId || !mekaRoleId` 直接抛错）——它是 **fail-closed
  > 守卫，本次刻意未动**（放宽它等于让缺绑定的会话带空配置启动）。因此实际改动是**两处**；
  > 并且因为该守卫先于注入层兜底抛错，注入层那条「历史会话派生默认角色」在**冷启动路径上不可达**，
  > 其可达范围限于**已有角色列的会话**（详见 §11.27 F5）。
- **退役过滤口径**：`mergeBundledRoleFallbacks` 仍**只在 `projectFile.projectId === 'saga2'` 生效**，
  但过滤集合改为 `RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS` ∪ `RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES`
  的**旧 id**。项目导入路径（`readProjectConfigAtRoot`）**不跑**该过滤 ⇒ 导入含旧角色的配置会克隆成
  **新 cuid、`is_builtin = 0`、显示名仍是「通用开发」**的自定义角色，**属用户数据、必须保留**。
- **五语文案**：`meka.defaultRoleDescription` 已按新语义重写（zh-CN / zh-TW / ja / ko `:13250`、
  en `:13267`），文案**刻意不点名角色**（角色显示名是数据侧硬编码简中，既有裁决不引入 per-locale 名）；
  新增 `meka.roleInheritsProjectDefaults` / `meka.roleIncludesAllProjectMetadata` /
  `meka.roleInheritedSourcesNote` 三个键用于只读面板的来源标识。
  > ⚠️ **同日第二批起为四个逻辑键**（本句不删除，保留为当轮记录）：新增
  > `meka.roleIncludesAllBundledSkills`（第三枚来源徽标）与 `meka.roleInheritedSourcesNoteEditable`
  > （可编辑副本用的通知文案）；通知按 `roleReadOnly` 在 `meka.roleInheritedSourcesNote` 与
  > `…Editable` 之间**二选一取键**。见 §11.27 W17 / W18。
- **与既有裁决的冲突（如实登记，不粉饰）**：
  1. **用户可见文案**：§6.50 的历史条目（实际行号 `:4034-4035`，即「对应用户可见文案也据此措辞
     （写“角色本身不附带任何提示词/技能/MCP”…）」那两句；原先写「约 `:3992-3993`」是**错的**，
     已订正 —— 这两个数字指向的是本节开头的“背景”段，不是该裁决）当时要求文案写「角色本身不附带任何
     提示词/技能/MCP」。该句随本次改动**已被替换**（五语文案不再这么说）。**该历史条目本身不改写**，
     本次以新文案为准。
  2. **存量「通用」角色行**：§6.50 的裁决（实际行号 `:4048-4049`，即「**不改动也不删除存量数据库里
     已有的“通用”角色行**」那条“兼容边界”；原先写「约 `:4006-4007`」是**错的**，已订正）是「**不改动也不删除存量数据库里已有的
     『通用』角色行** —— 它可能已被用户编辑过，静默删除等于丢用户数据」。本次 D4 = A **确实与之冲突**：
     `general-development` 可被用户编辑（编辑写 `.meka/project.json` 的 `builtinRoles`），
     重绑 + 删行 + 删资源文件正是那条裁决要避免的动作。**该冲突已由用户裁决接受**（方案 §0 的
     D4 = A / D5 = A）—— 这里**不**声称「不违反既有裁决」。
  3. saga2 项目文件里用户编辑过的 `general-development` 快照会在**下次保存项目时从盘上永久移除**
     （退役过滤使其从有效配置消失，`saveProjectConfig` 随后重写文件），不可回退。这是第 2 条冲突的
     具体丢数据面，已随 D4 = A 一并接受。
- **接受边界与已知缺口（登记，不粉饰）**：
  - **非 saga2 的残留内置别名行不清理**：`deleteRetiredBuiltinRole` 限定
    `project_id = 'saga2' AND is_builtin = 1`。这类行**不存在合法来源**（只播种 saga2；
    `createMekaRole` 恒 `is_builtin = 0` + 新 cuid；导入克隆成新 id）⇒ 放宽 DELETE 收益为零、风险非零，
    故保持现状。
    > ⚠️ **口径更正（2026-09-23 第二批，只追加不改原句）**：「**不存在合法来源**」说得**过强**，
    > 与本文件新增的接受边界条目（§11.27「本批新增登记的接受边界与用户可见影响」第 1 条）正面冲突。
    > 准确表述是：这类行**没有正常路径产生**（只播种 saga2；`createMekaRole` 恒 `is_builtin = 0` +
    > 新 cuid；导入克隆成新 id），但**在升级库里与 `XDT_PASSIVE_SHARED_USER_DATA` 场景下确实可能存活**，
    > 且**在 UI 里仍然可选**（选中建会话会失败）。⇒ 结论仍是「不放宽 DELETE」，但理由必须是
    > 「没有正常产生路径、放宽收益为零而风险非零」，**不是**「这类行不存在」。
  - **存量项目若从未重跑「发现」，`agents-md` / `rule` 可能只有文件名或相对路径、没有描述**
    （描述只在发现流程落盘，且既有 `mergeDiscoveredMekaProjectMetadata` 会保留旧描述 ⇒ 不会自愈）。
    **刻意不**在项目打开时自动跑发现：`metadata: discovered.map(...)` 是整体替换，会让文件已消失的条目
    连同人工维护的 `displayName` / `notes` / `disciplines` / `domains` 一起丢失 = 静默数据丢失。
  - **resume 的旧会话拿不到项目参考清单**（frozen 不注入 order 65），与既有「角色修改只影响新任务」
    同源，属预期语义。
  - `meka.builtinRoleReadOnly` 是**不可达死文案**（`selectionReadOnly` 恒 `false` ⇒
    `roleReadOnly ≡ isMekaDefaultRole`），本次**刻意保留**。
  - **角色显示名不进 i18n**（`MEKA_DEFAULT_ROLE_DISPLAY_NAME` 硬编码简中）⇒ 五语界面标签都是
    「默认角色」，属既有缺口。
  - `normalizeMekaRoleManifest` 是白名单式重建：**将来新增角色 manifest 字段必须同时在该处加透传**，
    否则经 `createMekaRole` / 项目文件读写的角色会静默丢字段。
  - `mergeBundledRoleFallbacks` 的 `includeAllProjectMetadata` 回填分支（`projectConfig.ts:555-558`）
    **当前不可达**（唯一带该字段的 `general-development.json` 已删除，在役的 `combat-development.json`
    不带该字段），**刻意保留**为「bundled 清单覆盖项目自有快照」的通用规则。
- **验证现状（如实）**：本次交付**没有实跑任何门禁**（未跑 `pnpm test:unit` /
  `test:unit:related`、未跑任何 package 的 `typecheck`、未跑 `pnpm test:db`、
  未跑 `pnpm check:i18n-glossary`、未跑白名单实跑），**也没有跑** `pnpm desktop:session-smoke`。
  用例期望**已同步**：注入层基线新增 `meka project references segment (order 65)` 一组 9 条
  （**W25 批次终核：该组现为 10 条（8 个逐个 `it` + 1 组 `it.each`（2 条）），该文件合计 28 条**）
  （原有 10 条逐字节期望**一个字符未改** —— 唯一改动是给 `runtime()` 夹具补上新必填字段
  `projectReferences: []`，空集合 ⇒ 该段不渲染 ⇒ **R5「改基线前必须先在有意差异表新增条目」
  的门槛未被触发**，本批是「新增段 + 角色样本期望值更新」而非「既有段文本变化」）；
  `mekaRuntimeInjection.test.ts` 另补**两条**用例（**不是一条**；
  `git diff` 实测新增两个 `it(`）——① `resolves the legacy-role fallback target through the real
  runtime resolver`：走真实 `resolveMekaRuntimeConfig` 的历史四角色兜底用例（防 fake resolver 假绿）；
  ② `mounts the platform skills exactly once when a role already selects the same id`：角色已显式选中的
  平台技能**只挂一次**（防平台基线与角色选择集重复挂载）。`scripts/meka-session-smoke.mjs` 也按新契约重写（WL-11.6 新口径 +
  WL-11.17 两行检查）。**但这些都还没跑过一次。** 另需注意：退役迁移、重绑顺序与幂等断言由
  `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 覆盖，而它被
  `scripts/test-workspaces.config.mjs` 归入 `status: 'manual'` 的 **`db` 层**（`unit` 层 exclude）
  ⇒ **`test:unit:related`、`test:unit` 与 CI 都不会执行它**，必须显式跑 `pnpm test:db`。
  > ⚠️ **W25 批次更正（2026-09-23，只追加不改原句）**：末句「CI 都不会执行它」**已过期**——
  > `.github/workflows/ci.yml` 的两处「Run companion database regressions」步骤（linux shard 1 /
  > windows shard 1 各一处）已把 `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 加进写死路径
  > 清单 ⇒ **CI 会执行它**。准确表述是「**`pnpm test:unit` / `pnpm test:unit:related` 不执行它
  > （它不属于 desktop `unit` tier）；CI 通过那条写死路径执行它；本地要单独跑仍应显式
  > `pnpm test:db` 或直接 `vitest run <该文件>`**」。
  **owner 确认未取得**：本改动改变最常见角色（默认角色）的新会话 system 前缀，属
  `docs/dev-rules/maker-core-and-agent-behavior.md` §4 的 system prompt 改动门禁，
  **尚未取得 owner 书面确认**。白名单落点：**WL-11.10 重写** + **WL-11.17 新增**（含上面全部未验证项）。
  > ⚠️ **口径更正（2026-09-23 第二批，只追加不改原句）**：上面那两句写于当轮，**与同批的
  > `maker-core-and-agent-behavior.md` §4.1 / `meka-whitelist-verification.md` WL-11.17「owner 确认」
  > 项口径冲突**（那两处写的是「**维护者已直接指示提交并推送本次改动（授权本次交付）**、
  > **没有书面签名**」）。**以「维护者直接指示提交与推送，无书面签名」为准**：
  > 本改动确实触发了 §4 的 system prompt 改动门禁，处置是「按维护者直接指示提交/推送」，
  > **既不是**「已取得正式签核」，**也不是**「完全没有授权」——原文的「尚未取得 owner 书面确认」
  > 只应读成「没有书面签名这一件事成立」，**不得**读成「授权未取得」。
  > 缓存率影响**仍未实测**，这一点不因维护者的指示而消失。

### 11.27 2026-09-23 默认角色批次的对抗审查修复（F1–F5）、面板/文案反转与新增接受边界

> 本条是**新条目**（不改写 §11.26 与更早的历史条目）。§11.26 里与现状矛盾的三处**规范陈述**
> 已在原处加「已被反转」标注（不删除），§5「项目与角色配置的运行时契约」的现在时契约句已直接
> 改写为现状。本批**未跑任何门禁**，详见本条末尾「验证现状」。
>
> **WS ↔ 发现映射（由维护者确认，本文件不自行推断）**：**W11 = 修 F1 / F3 / F5**；
> **W12 = 修 F2 + order 65 段末行文本重写**；**W16 = 修 F4**（`includeAllBundledSkills` 展开点 +
> 恢复 `meka-design` MCP）；**W10 = 面板显示有效清单**；**W17 = 修 R5 的 P1**（含术语/键值口径）；
> **W18 = 第三枚来源徽标 + 五语新键**；W13 / W14 分别是测试同步与文档同步。
>
> **行号纪律**：本条引用的代码行号在本条写入时**重新打开文件核对过**；维护者分派 W11 时给出的
> `runtimeConfig.ts` 锚点（`:744-753` / `:916-931`）与写入时的文件状态不一致 —— 同一批次内
> `runtimeConfig.ts` 与 `localDb/ipc/mekaRoles.ts` 都仍在被改动，行号会继续漂移。
> **引用请以符号名为准，并重新核对行号。**
>
> **行号复核之二（2026-09-23 第二批文档同步时逐条重核，本条优先）**：本批继续在
> `runtimeConfig.ts` / `mekaRoles.ts` / `mekaCombatPrompts.ts` / `mekaResolvePlan.ts` 里新增代码，
> 上文各 F 项里写的行号**多数已再次漂移**。本次打开文件按符号名重核后的当前值（供换算与引用；
> **`runtimeConfig.ts` 在本次文档同步期间仍被并发编辑**，观测到其 mtime 继续前进，
> 行号**只保证「指向哪个符号」正确**）：
> `resolveBundledSkillSelections` `:676`（`stripSelectAllDerivedEntries` 内调用 `:761`、
> 运行期调用 `:960`）、`resolveRoleRelativePath` `:636`、`explicitMetadataKeys` `:924`、
> `isExplicitSelection` `:1015`（F1 `catch` 内判据 `:1122`）、
> `inlineProjectDocumentation` `:1009`、F1 容错边界 `catch` `:1120`（`log.warn` `:1129`）、
> `resolveProjectMetadataAbsolutePath` `:407`、`itemType` 穷尽性校验 `:1022-1031`、
> `rootPath` 分流的调用点 `:1040-1049`、`roleDefaults.rules[].text` 内联 `:938-940`。
> `localDb/ipc/mekaRoles.ts`：`projectFileForRole` `:177`、`expandRoleManifest` `:213-243`、
> `stripSelectAllDerivedForSave` `:267` 起、`createMekaRole` `:349`、`updateMekaRole` `:385`、
> `deleteMekaRole` `:446`、`readRoleManifest` `:500-515`（默认角色分支 `:506`）。
> **免责说明**：以上锚点在 2026-09-23 之后可能继续漂移；**引用时以符号名为准**。

- **F1 容错边界（严重度 P1，已修；归 W11）**：`includeAllProjectMetadata` 的**全量展开项**解析失败时
  `log.warn` + 跳过；**作者显式选择仍 fail-closed 上抛**。落地位置：
  `meka-projects/runtimeConfig.ts` 在合并 `roleDefaults` 之后、`resolveRoleProjectMetadataSelections`
  之前拍下「显式选择 key 快照」`explicitMetadataKeys`（**现为 `:924`**；原先写的 `:842-844` /
  注释 `:830-841` 已随第二批新增代码漂移），
  元数据循环里按该快照分流（`isExplicitSelection` **现为 `:1015`**，原先写的 `:920`），
  `try/catch`（`catch` **现为 `:1120`**、`log.warn` **现为 `:1129`**；原先写的 try `:942` /
  catch `:1007-1022` / warn `:1016`）只在非显式项上吞错并 warn。
  **原因（必须记住）**：默认角色是**新建会话的默认选中项**，失败半径 = 该项目**所有新建会话**；
  自动展开项由项目扫描产生，可能包含无法解析的第三方文件（frontmatter 非法的 `SKILL.md`、
  声明不全的 `.mcp.json`），一个坏文件就会把整个项目的建会话顶成 `INVALID_PARAMS`。
  反过来，显式选择是作者意图，静默跳过会把「配置写错了」变成「配置生效了但什么都没有」。
  **不放宽的三种错误**（`rootPath` 不在允许根 / `..` 逃逸项目根 / 未知 `itemType`）**任何来源都抛**：
  它们校验的是「寻址是否合法」而不是「内容能否解析」，因此刻意留在容错边界**之外**
  （`resolveProjectMetadataAbsolutePath` **现为 `:407`**，原先写的 `:376`；穷尽性校验 **现为
  `:1022-1031`**，原先写的 `:925-933`）。
- **F2 重绑守卫（严重度 P0，已修；归 W12）**：别名重绑 SQL 增加
  `AND meka_project_id IN (SELECT id FROM meka_projects)`
  （`shared/meka-projects.ts` 的 `rebindRetiredSessionToDefaultRole` `:536-543`）。
  **原因与失败链**：目标 `<projectId>-default-role` 只对**已登记项目**存在，而
  `sessions.meka_project_id` **没有外键**（项目登记被删后 Meka 会话历史可以合法存活 ——
  该语义按 `shared/meka-projects.ts` 的注释由 `migrationReplay.test.ts` 钉住，**本轮未实跑**，
  且该用例属 `status: 'manual'` 的 `migration` 层）⇒ 孤儿项目会话若被改绑就是 FK violation ⇒
  整个播种事务失败 ⇒ `localDb` 启动 fail-closed ⇒ **应用无法启动**。
  加守卫后这类会话的角色列由 `sessions.meka_role_id` 的 `ON DELETE SET NULL` 置空
  （删项目/删角色的**既有语义**，不是新行为）。
- **F3 战斗内联（严重度 P1，已修/有意差异；归 W11）**：`workflow === 'saga2-combat-development-v1'`
  的角色，`agents-md` / `rule` **保持改动前的内联投递**、不产出 `projectReferences`
  ⇒ 段 65 拿到空集合、整段不渲染（`runtimeConfig.ts` 的 `inlineProjectDocumentation`
  **现为 `:1009`**，原先写的 `:914`；`agents-md`/`rule` 内联分支 **现为 `:1061-1063`**，
  原先写的 `:946-954`；段构建器空集合返回 `null`）。判据用 `workflow` 而不是角色 id。
  **理由**：战斗参考路径是一套**封闭且精确的白名单**契约——`[SAGA2_PROJECT_PATHS]` 逐条给出
  ReadCommand，同一份解析结果写进 `vendorOptions.mekaCombatProjectRefPaths` 供策略层精确放行，
  而策略层**拒绝**读取工作区根 `AGENTS.md`。再叠加一份「必须读取这些路径」的开放清单，等于让
  指令与 Host 策略正面冲突（模型被要求读、读取被拒绝），且规范正文在改动前是可用的内联形态。
  **代价（如实登记）**：战斗角色勾选大体积 `AGENTS.md` 时仍可能逼近 Pi argv 预算（win32
  30,000 字符），即首轮想消掉的那类风险在战斗角色上**依然存在**；本批未做 argv 实测。
- **F4 能力面回归修复（严重度 P1，已修；归 W16）**：新增通用开关 **`includeAllBundledSkills`**
  （`shared/meka-projects.ts:127` 的契约字段、`mekaDefaultRoleManifest` `:214` 置 `true`、
  展开点 `runtimeConfig.ts` 的 `resolveBundledSkillSelections` **现为 `:676`**（原先写的 `:633`）
  + 调用 **现为 `:761` / `:960`**（原先写的 `:871`）），
  **不枚举任何 skill id**；同时默认角色**恢复 `meka-design` MCP**（`:221`）。
  **原因**：退役的 `general-development` 曾显式 pin 3 个内置 skill + `meka-design`；
  「出厂全量」若只含项目元数据而不含包内 catalog 全量，会**静默丢掉能力面**（
  `p4-operations` / `orca-coordination` / `safety-boundaries` / `meka-design-handbook` 等
  未被项目元数据覆盖的内置 skill）。
  **必须同时记住的维护不变量**：`normalizeMekaRoleManifest` 是**白名单式重建**
  （`meka-projects/projectConfig.ts:372-377` 是本批新增的透传），
  **将来新增任何角色 manifest 字段都必须在该处同步透传**，否则经「复制角色」与项目文件读写的
  角色会**静默丢字段**。
- **F5 `scope` 校验 + 参照系注释（严重度 P2，已修；归 W11）**：`MekaProjectReference.scope` 的文档注释
  改为「**参照系是该条目自己的 root**」——主项目元数据（未写 `rootPath`）的原点是 `projectRoot`，
  来自 `additionalPaths` 的条目原点则是该附加根；作用范围只描述相对位置，文件位置一律以 `path`
  为准（`shared/meka-projects.ts:52-60`）。运行期新增 `projectReferenceScope`
  （`runtimeConfig.ts`，**符号名定位**；本次核对在 `:495-516`）
  与 `isUsableScopePath`（同文件，**符号名定位**；本次核对在 `:475` 附近）：`subProjectPath` 只在它是**根内相对路径**时才采用，
  绝对路径（含 `C:\x`、`\\srv\share`、`/x`）或任何含 `..` 段的值一律不采用、回落文档所在目录并
  `warn` —— 该字符串会被逐字写进注入文本并当作「从项目根可解析的目录」使用。
  **F5 的连带事实**：方案稿 §3.4 记的「**三处**硬编码兜底」实为**两处**；第三处
  `maker-ipc/register.ts:8470-8473` 是 **fail-closed 守卫、本次未动**，且它**先于**注入层兜底抛错，
  因此注入层那条「历史会话派生默认角色」（`meka-injection/mekaResolvePlan.ts:583-586`，
  已改为按 `mekaDefaultRoleId(projectId)` 派生、并回写 `sessionBindingPatch`）在**冷启动路径上
  不可达**——其可达范围必须限定为「**已有角色列的会话**」。
- **W10 面板显示有效清单（已修；该项反转了首轮结论）**：`meka-role:read-manifest` 现在是
  **配置 IO 路径**：`localDb/ipc/mekaRoles.ts` 新增 `projectFileForRole`（`:177`）与
  `expandRoleManifest`（`:213`），`readRoleManifest`（`:500`，默认角色分支 `:506`）对
  **三个 opt-in 开关任一为 true** 的角色复用运行期两个既有纯函数
  （`mergeMekaProjectRoleDefaults` → `resolveRoleProjectMetadataSelections`）外加
  `resolveBundledSkillSelections` 展开技能，**三层回退不抛错**（无项目行/无路径/无项目文件/
  catalog 扫不动 ⇒ `warn` + 返回存储的 manifest）。
  **这是一次明确的反转**：首轮结论是「默认角色只读 ⇒ 无一致性要求 ⇒ 不展开」，把「读清单」
  与「运行期解析」拆成了两套真相；实际后果是只读面板对出厂全量角色**看起来什么都没选**，
  与角色契约正好相反。**反转理由**：面板是用户判断「这个角色到底挂了什么」的唯一入口，
  显示存储值等于系统性误导；展开只发生在 opt-in 角色上，普通角色连项目配置都不读。
- **W17 只读文案修正（已修；修 R5 的 P1，含术语/键值口径）**：通知里「本角色只读」不再与来源徽标绑定，改为按 `roleReadOnly`
  在 `meka.roleInheritedSourcesNote` 与**新增的** `meka.roleInheritedSourcesNoteEditable`
  之间**二选一取键**（`MekaProjectRoleEditorRoute.tsx` 的 `InheritedRoleSourcesNotice`）。
  **原因**：`useProjectDefaults` / `includeAllProjectMetadata` / `includeAllBundledSkills`
  这三个开关**会被「复制默认角色」的副本继续携带**，而副本是**可编辑**的；把「只读」挂在开关上会
  告诉用户一个能保存的面板「不能保存」。措辞同时改为指代**上方徽标**的「带以上标记的条目…」，
  因为下方列表是继承项与显式项**混排**。
  > **W25 批次语义修正（2026-09-23，追加不改写上面的原句）**：`meka.roleInheritedSourcesNote` /
  > `…Editable` 两句现在写「来自**项目配置或应用内置技能目录**、随**项目或应用版本**变化」。
  > 当轮措辞只说「项目配置」，对**第三枚**「已包含全部内置技能」徽标**说错了**（内置 catalog 技能
  > 来自包内 `resources/meka/skills/**`，不来自项目配置）；可编辑变体另给出「**取消勾选即可排除
  > 对应条目**」的指引（与 §11.28 / WL-11.10 第 8 条的「只有 `enabled: false` 才是有效排除」一致）。
  > 五语（zh-CN / zh-TW / en / ja / ko）均已改。
- **W12 重绑守卫（F2）+ 段 65 段末行文本重写（已修）**：除 F2 的范围守卫（见上一条）外，本项还把
  order 65 段的**末行**整句重写为三条并列约束：「不要读取、枚举或发现本清单未列出的
  `AGENTS.md` / `.cursorrules` / `rules.md`」「**技能正文（`SKILL.md`）按技能目录正常按需读取**」
  「不要根据项目根目录二次拼接或猜测其它路径」。要点是**禁止句只约束规范文件**，
  `SKILL.md` 明确不受该句约束（`mekaCombatPrompts.ts` 的 `mekaProjectReferencesPrompt` 是文本唯一来源）。
  首轮从 WL-15 的「只读我给你的这一份冻结正文」语境直接搬运，语义被放大成「不要读任何其它
  `SKILL.md`」，与技能通道自相矛盾。段文本仍是 `6 + N` 行形态（末行仍是**单行**禁止句，未拆成多行）。
- **W18 第三枚来源徽标 + 五语新键（已落地）**：`meka.roleIncludesAllBundledSkills`
  （five locales `zh-CN/zh-TW/en/ja/ko`），与 `roleInheritsProjectDefaults` /
  `roleIncludesAllProjectMetadata` 并列显示。
- **既有记录不准处的修正（只改规范陈述，不改历史条目）**：
  1. §11.26 的「新增 …**三个键**用于只读面板的来源标识」→ 现为**四个逻辑键**（三个徽标键 +
     通知键，通知键按 `roleReadOnly` 与其 `…Editable` 变体二选一）；原句保留并加标注。
  2. §11.26 的「`read-manifest` 对它**仍返回内存 manifest、不做运行期展开**」→ 原句保留并加
     「已被反转」标注；§5 的现在时契约句已改写为现状（W10）。
  3. 方案稿 §3.4 的「**三处**硬编码兜底」→ **两处**；第三处是 fail-closed 守卫、本次未动，
     并因此把「历史会话派生默认角色」的表述限定为「仅对已有角色列的会话」（F5）。
  4. §11.26 的「`skills` / `rules` / `promptFragments` / `mcp` / `projectMetadataSelection`
     的显式列表**刻意留空**」→ `mcp` 不再留空（`meka-design` 一处显式项，F4）；原句保留并加标注。
- **本批新增登记的接受边界与用户可见影响（首轮遗漏）**：
  1. **非 saga2 存活的 `is_builtin = 1` 别名行**：不仅「不清理」（`deleteRetiredBuiltinRole`
     限定 `project_id = 'saga2' AND is_builtin = 1`），而且**在 UI 里仍然可选**；用户一旦选中
     它建会话，会话会以 `builtin Meka role <id> not found` 失败。绑定它的历史会话（在其项目
     仍处于已登记状态时）已被重绑到默认角色，因此该行实际上是**死行**；项目登记已被删除的孤儿
     会话则不受重绑守卫影响（F2），会继续持有这个已无 manifest 的角色、在冷启动时自行失败。
     放宽 DELETE 的收益为零、风险非零，故保持现状。
  2. **`.cshare` 旧分享包**：包内只带 identity（`legacyRole` / `projectId` / `roleId`）。
     导出的 `roleId = 'general-development'` 在升级机上按**既有** `role-missing` 门槛
     （`session-share/mekaShareBinding.ts:163-171`）降级为**普通任务 + note**，**不半绑定**。
  3. **`passiveSharedUserData` 跳过播种**（dev-only，`XDT_PASSIVE_SHARED_USER_DATA=1`，
     packaged 无条件排除）：该模式下启动不播种 ⇒ 库里可能仍留着 `general-development` 行，
     而包内已无对应 manifest 文件 ⇒ 该角色的会话与只读面板读清单**都会抛**
     `builtin Meka role ... not found`（`meka-projects/projectConfig.ts:719`），
     且该角色**既不可用也不可编辑**——面板要先把清单读出来才谈编辑，而读清单本身就会走到
     `readBuiltinRoleManifest`（`localDb/ipc/mekaRoles.ts:510` 的调用点，符号名 `readRoleManifest` 的内置分支）并在 `projectConfig.ts:719` 抛错。
  4. **扫描派生描述有粘性**：`mergeDiscoveredMekaProjectMetadata`
     （`meka-projects/metadataScanner.ts:21`，描述保留在 `:41`）**保留旧描述**、
     无法区分「扫描产出」与「人工填写」⇒ 正文改动后描述**不刷新**。
     这是为确定性（不覆盖人工 `displayName` / `notes`）付出的代价，权衡见 §11.26。
  5. **既有（非本次引入）缺口**：`createMekaRole`（`localDb/ipc/mekaRoles.ts:349`）
     只写 manifest、**不复制 `prompts/*.md`**，而 `promptFragments.path` 相对**角色清单目录**解析
     （`meka-projects/runtimeConfig.ts` 的 `resolveRoleRelativePath`，**符号名定位**；本次核对
     `:636` —— 原先写的 `:593-605` 已漂移）⇒ 项目导入时克隆出来的内置角色一旦被会话使用，
     解析 fragment 时会抛 `ENOENT`（角色带的 fragment 文件没有跟着落到 userData）。
     **本次只登记，不作为本批修复对象** —— 属既有缺口，需单独决策（修法涉及「克隆时复制资源」
     与「fragment 解析回落 bundled 目录」两条不同方向）。
  6. **`roleDefaults.rules[].text` 仍有内联通道**（`runtimeConfig.ts` 的
     `prompts.push(rule.text.trim())`，**现为 `:938-940`**，原先写的 `:858`）把 `rule.text` push 进
     prompt，写入时核对）：它属**角色默认提示词**、不是 `rule` 类元数据。因此文档里「零规范正文内联」的宣称
     必须限定为**元数据通道**，不得读成「角色配置里没有任何内联正文」。
- **W19 展开清单回流物化（P1，本批第二轮自查发现并修复）**：W10 让 `meka-role:read-manifest`
  返回**展开态**（`expandRoleManifest`），而渲染层把这个对象当草稿、保存时经 `mekaRoles.ts` 的
  `createMekaRole` / `updateMekaRole` **原样回传**；两条写盘入口原本只做 `normalizeMekaRoleManifest`
  ⇒ 派生项被**物化**成磁盘上的显式清单。后果是 **F1 被重新引入**：运行期的
  `explicitMetadataKeys` 快照（`runtimeConfig.ts`，符号名定位）取自角色清单**自己声明**的
  `projectMetadataSelection`，只对**作者显式选择** fail-closed；物化后全部全量展开项都成了
  「显式选择」⇒ 项目里任何一个无法解析的第三方 `SKILL.md` / `.mcp.json` 会把该角色的**新建会话**
  顶成 `INVALID_PARAMS`。**这条路径是被官方文案引导的**：`MEKA_BUILTIN_READ_ONLY` 让用户
  「copy it to a project role instead」，而复制的正是三个开关全 `true` 的默认角色，因此「复制默认
  角色 → 保存」必然触发。修法：新增导出纯函数 `stripSelectAllDerivedEntries`
  （`meka-projects/runtimeConfig.ts`）——以「**开关保持不变、四个列表清空**」的清单走与运行期
  **同一条**展开漏斗得到 `derived`，再对四个列表删除**与 `derived` 同 key 且深度相等
  （`isDeepStrictEqual`）**的条目；**不等价条目一律保留**（作者改成 `enabled: false` = 精确排除意图，
  `derived` 里没有的 key = 作者新增项）；**除四个列表之外，`prompt` 上由项目
  `roleDefaults.promptFramework` 派生的前缀**（2026-09-23 第二批修复）也要剥——只对
  `useProjectDefaults === true` 生效：`prompt === framework` ⇒ 作者 own 为空 ⇒ 写回空串，以
  `framework + '\n\n'` 开头 ⇒ 剥掉该前缀，其余（作者改写过的前缀、framework 为空/纯空白）原样保留；
  剥掉后运行期 `mergeMekaProjectRoleDefaults` 会**再前置一次** ⇒ 有效 prompt 与第一次展开逐字相等
  （幂等），故「打开面板 → 保存」不再每次再叠一份 framework（出厂 saga2 的 framework
  **实测 3,925 字符 / UTF-8 3,995 字节 ≈ 3.9 KiB**；原先写的「约 3.5 KB」是估值、偏小，已按
  `apps/desktop/resources/meka/projects/saga2/project.json` 的 `roleDefaults.promptFramework`
  实测订正），
  Pi win32 的 argv 预算只有 30,000 字符）；其余字段一律不动。写盘入口有三个：`createMekaRole` 与
  `updateMekaRole`（后者两个分支共用同一个 manifest，只剥一次），都在
  `normalizeMekaRoleManifest` **之前**；另有**项目导入/克隆路径**（`localDb/ipc/mekaProjects.ts` 的角色
  克隆循环）对写进新项目文件 `builtinRoles` 的那份快照直接用同一个纯函数剥离（用当前作用域的 `file`
  作 projectFile；**不能**复用需要读盘的 `stripSelectAllDerivedForSave`，此刻新项目配置尚不可读）。
  降级契约：三开关全非 `true` ⇒ 零 IO 早退；项目配置或
  catalog 取不到 / 抛错 ⇒ `log.warn` + **原样落盘，保存不失败**。有界副作用：对必然被
  `MEKA_BUILTIN_READ_ONLY` 拒绝的更新（如默认角色），若草稿带开关会先白做一次项目配置读取 +
  catalog 扫描再抛错，**错误码与结果不变**。渲染层**一行未改** ⇒ 面板勾选状态与行为完全不变，
  只是磁盘上不再留派生副本。
  > **⚠️ W25 批次更正（2026-09-23，只追加不改原句）**：上面「渲染层**一行未改**」**只对当轮成立**——
  > W25 批次**改动了渲染层**（`MekaProjectRoleEditorRoute.tsx`）：新增 `derivedEntryKeys` 消费、
  > **对派生行的四处删除按钮不渲染**（rules / mcp / 技能 legacy 与未识别项），并把新增说明句的
  > `leading-5` 改为 `leading-[1.67]`。**面板勾选状态与保存行为仍不变**，变的是派生行的删除入口与一处
  > 行高类名。详见本节 §11.28。
  回归锁是 **unit 层**新文件
  `apps/desktop/src/main/meka-projects/__tests__/mekaRoleSelectAllPersistence.test.ts`
  （**本轮逐条重数（2026-09-23，打开文件数 `it(`）为 20 条 `it` / 3 个 `describe`** ——
  `stripSelectAllDerivedEntries` 6 条 + `select-all persistence at the write boundaries` 7 条 +
  `derived prompt framework is stripped before it can stack up` 7 条；**此前登记的「原 12 条 +
  第二批 7 条 = 19 条」与本次重数不符**，该文件在本批中仍被继续编辑，**一律以文件实际为准**）；
  > **W25 批次终核（2026-09-23，只追加不改原句）**：该文件**当前为 23 条 `it` / 4 个 `describe`** ——
  > 新增第 4 组 `describe('derived entry keys are reported for the panel and never persisted')`（3 条），
  > 锁住 `derivedEntryKeys` 的展示语义与「绝不落盘」两条写盘入口。逐组为 6 / 7 / 3 / 7。
  它**刻意不放在被测模块旁边的 `localDb/ipc/__tests__/`**——该目录被 desktop `unit` 层 exclude
  （`scripts/test-workspaces.config.mjs:161`）且 `db` 层是 `status: 'manual'`（同文件 `:190-193`），
  放在那里**提交前门禁与 CI 都不会执行**；同仓先例与逐字理由见
  `meka-projects/__tests__/mekaDefaultRole.test.ts` 的头部注释。
  **第二批实跑（定向取证，非门禁）**：`pnpm --filter desktop exec vitest run
  src/main/meka-projects/__tests__/mekaRoleSelectAllPersistence.test.ts` ⇒ **19 passed / 0 failed**
  （原有 12 条仍全绿 + 新增 7 条全绿）；另跑了 `mekaProjectsImport.test.ts` ⇒ **6 passed**
  （确认克隆路径改为剥离后导入行为不变）。**门禁仍未跑**，且该 19 passed 记录对应的是**重数出 20 条
  之前**的文件状态 ⇒ **当前条数下没有实跑证据**。
  > **W25 批次补充（2026-09-23，只追加不改原句）**：该文件现已增至 **23 条**，19 passed 的记录
  > **更加不构成当前条数下的证据**；W25 批次**同样未跑任何门禁**。
- **2026-09-23 第二批登记：新增风险与边界（B1–B8）**（对应派单里的 F1–F8；**为避免与上文首轮
  对抗审查的 F1–F5 撞号，本条改用 B1–B8**。下列结论**全部由打开当前工作树的源码逐条核对得出**
  （核对时间 2026-09-23，见本节「行号纪律」），**本批未跑任何门禁** ⇒ 下面凡写「已修」的都是
  **代码级证据，不是实跑证据**。）
  - **B1 `prompt` 派生 framework 前缀的物化（已修）**：面板拿到的是**展开态**（W10），
    而展开态里的 `prompt` 已经被 `mergeMekaProjectRoleDefaults` 前置了项目 `roleDefaults.promptFramework`
    （`runtimeConfig.ts` 的 `mergeMekaProjectRoleDefaults`，其 `framework` 合并式在**函数体末**：
    `prompt: ownPrompt ? `${framework}\n\n${ownPrompt}` : framework`）。渲染层把这个对象当草稿原样回传、
    写盘入口原样落盘 ⇒ 运行期**再前置一次** ⇒ 每次「打开面板 → 保存」就叠一份 framework。
    出厂 saga2 的 framework 实测 **3,925 字符 / 3,995 字节 ≈ 3.9 KiB**，而 Pi win32 的 argv 预算只有
    30,000 字符 ⇒ 叠几轮就会把新会话顶出预算。**已修**：`stripSelectAllDerivedEntries`
    （`meka-projects/runtimeConfig.ts`）在剥四个列表之外**同时剥这个派生前缀**，口径为
    **仅 `useProjectDefaults === true` 且 framework 非空时**：`prompt === framework` ⇒ 写回**空串**；
    以 `framework + 两个换行` 开头 ⇒ **剥掉该前缀**；**其它一律不动**（作者改写过的前缀、framework
    为空/纯空白、空串）。剥掉后运行期会**再前置一次** ⇒ 有效 prompt 与第一次展开**逐字相等**（幂等）。
    这与上文 **W19** 是同一落点，本项只补「数值实测 + 口径复述」。
    > 更正：本文件与 `docs/product-rules/meka-skills.md` 原先把该 framework 写成「约 3.5 KB」，
    > **偏小**；按项目文件实测应为 ≈3.9 KiB。**本次只改本文档**，`meka-skills.md` 的同一处
    > **仍未更正**（不在本次允许改动的文件清单内），登记为待办。
  - **B2 两条不在 F1 容错边界内的失败半径（已修）**：两项都与「默认角色出厂全量 ⇒ 失败半径 = 该项目
    **所有新建会话**」同源，**修法都是「只对派生项降级，作者显式选择仍 fail-closed」**：
    1. **全量展开项的 `rootPath` 不在允许根**：原先直接抛
       `Meka project metadata root is not configured` ⇒ 一个历史残影（用户先配过 `additionalPaths`
       并跑过「发现」，之后删掉该附加路径并保存，元数据项仍 enabled 且带旧 `rootPath`）就把该项目的
       所有新会话打死。**现在**：`resolveProjectMetadataAbsolutePath` 改为返回**可判别结果**
       （`{ path }` / `{ failure: 'root-not-configured' | 'escapes-root'; message }`，`runtimeConfig.ts`），
       由**调用点按来源分流** —— 元数据循环里 `root-not-configured` **且非显式选择** ⇒ `log.warn`
       + `continue`（跳过该条），**作者显式选择仍 `throw`**；**`..` 逃逸（`escapes-root`）与未知
       `itemType` 对任何来源都仍抛错**（`itemType` 的穷尽性校验前置在同一边界之外）——
       **红线未放宽**。跳过在安全上**严格优于**抛错：它**根本不访问那个根**，不可能读出允许根之外的内容。
    2. **技能快照物化**：`collectSkillFiles`（`meka-projects/skillSnapshot.ts`）原先**没有排除名单**，
       且遇 symlink / 超限即抛（`MAX_FILES` / `MAX_TOTAL_BYTES`）。若某个 `SKILL.md` 落在**项目根**
       （此时派生 skill 的 `sourceDirectory` 就是**整个项目树**），递归几乎必然超限或撞上 symlink
       ⇒ 该项目所有新建会话失败。**现在**：遍历复用**与项目扫描器同一份**排除目录名单
       （`SKILL_SNAPSHOT_EXCLUDED_DIRECTORIES` = `METADATA_SCAN_EXCLUDED_DIRECTORIES`；「不下降」
       的判定排在 symlink / 非普通文件之前），并且**仅对派生（非作者显式选择）的 skill**
       在收集失败时 `log.warn` + **跳过该 skill**（它在快照里**完全不存在**：既没有 `skills/<dir>/**`，
       也没有 `catalog.json` 里的那一条），**作者显式选择仍抛错**。`derivedOnly` 只由
       `includeAllProjectMetadata` / `includeAllBundledSkills` 全量展开产生，**不随磁盘清单落盘**
       （B1 的剥离保证这一点）。
       > **W25 批次补计数（2026-09-23）**：本项的回归锁是
       > `apps/desktop/src/main/meka-projects/__tests__/skillSnapshot.test.ts` —— **15 条声明**
       > （12 条常规用例 + 3 条 `it.runIf(process.platform !== 'win32')` 的 symlink 用例，
       > **Windows 上不执行**；W25 逐条重数）。**本批未跑任何门禁**，该文件未实跑。
  - **B3 接受边界：物化的「显式选择」会丢失 fail-closed 意图（反面代价）**：B1 的剥离按
    「与 `derived` **同 key 且深度相等**」删除；因此**作者若把某条全量派生项手写成显式选择**
    （哪怕逐字相同），其意图恰恰是「**这条解析失败要抛错**」，剥离会把它**退回「warn + 跳过」**。
    更关键的是**面板从此再也无法表达这种 fail-closed** —— 三个全量开关一开，该条目就必然是派生项；
    要恢复 fail-closed 只能**关掉全量开关、改成显式枚举**。**如实登记为接受边界**：这是「消除 F1、
    且让磁盘清单保持『开关即真相』」的代价，**不能只从消除 F1 一侧论证**。
  - **B4 降级路径下 F1 会复现（取舍已登记）**：`stripSelectAllDerivedEntries` 的降级契约是
    「项目配置 / catalog 取不到或抛错 ⇒ `log.warn` + **原样落盘**，保存不失败」。而**原样落盘**
    意味着**展开态被物化**（派生项变成磁盘上的显式条目）⇒ 运行期的 `explicitMetadataKeys` 快照
    随之变成全量 ⇒ **F1 回归**：该项目里任何一个无法解析的第三方 `SKILL.md` / `.mcp.json` 都会把
    该角色的**新建会话**顶成 `INVALID_PARAMS`。**取舍（必须连起来读）**：用「**降级发生后的极窄窗口内**
    该项目新会话可能失败」换「**保存永不因为剥离失败而失败**」—— 保存失败会让用户丢草稿，
    而这是更常见、更不可接受的路径。两条事实写在一起，不要只读其中一句。
  - **B5 老会话重绑后注入内容会变化**：历史 `general-development` 会话经退役迁移**重绑**到
    `<projectId>-default-role`；若它走 bootstrap **重新解析**（`mekaRuntimeResolved !== true`，
    即 `resolveBootstrapInjection`，其中「hydrated 持久会话有项目无角色 ⇒ 按
    `mekaDefaultRoleId(projectId)` 派生并回写 `sessionBindingPatch`」），**注入内容随之变化**，
    不只是「换了个角色 id」：
    - **角色 prompt 换成新契约**：退役角色的 prompt 含一整段「SAGA2 战斗请求即按战斗开发流程处理」
      （`general-development.json` 已删除，可在 `HEAD` 取回），默认角色的三段契约 prompt
      **刻意删掉了那一段**；
    - **技能从「项目默认 + 3 个显式」变成「项目默认 + 内置 catalog 全量」**：退役角色显式 pin
      `meka-design-handbook` / `combat-skill-configuration` / `saga2-entry-model` 三个 skill
      （且 `useProjectDefaults: true`），默认角色改为 `includeAllBundledSkills: true`；
    - **`projectMetadataSelection` 从空变成全量**：退役角色是 `[]` 且
      `includeAllProjectMetadata: false`，默认角色是 `true` ⇒ order 65 段**从「不出现」变成出现**；
    - **丢失原 `combat-evidence-budget` promptFragment**：退役角色带
      `promptFragments: [{ id: 'combat-evidence-budget', path: 'prompts/combat-evidence-budget.md' }]`，
      默认角色**不带任何 promptFragment**。
    ⇒ 文档原来只写「会话重绑到默认角色」，**必须补上这层后果**：重绑**不是**等价替换，注入内容
    （含 system 前缀）会变。**未实测**：没有在真实实例里对比重绑前后的注入文本。
  - **B6 Orca lead 兜底对「项目登记已被删除」的 lead 会换错误码（行为变化，如实登记）**：
    `maker-ipc/register.ts` 给 `createOrcaWorkerCreationService` 注入的 `getLeadSessionRow` 里，
    兜底由「saga2 才派生 / 其它为 `null`」改成「**按 lead 自己项目**派生 `<projectId>-default-role`」
    （`mekaRoleId: leadRow.mekaRoleId ?? (leadRow.mekaProjectId ? mekaDefaultRoleId(leadRow.mekaProjectId) : null)`）。
    对**ghost 项目**（项目登记已被删除、但历史会话行合法存活）的 lead：目标角色行**不存在**
    ⇒ 兜底给出的 id 解析时以 `Meka role not found` 失败，**错误码变成 `INTERNAL`**；
    而改动前的干净失败是 `INVALID_PARAMS`。**两条路径都失败，变的只是错误码与错误面**
    ⇒ 登记为**行为变化**（不是修好，也不是修坏）。
    **同时如实写明**：为该兜底新增的测试
    `apps/desktop/src/main/maker-ipc/__tests__/mekaOrcaLeadRoleFallback.test.ts` 是
    **源码锚点断言**（`readFileSync` 读 `register.ts` 源码文本、正则/字面量匹配兜底表达式与排序），
    **不是行为测试** ⇒ 它**锁不住运行时行为**，只能防止「兜底被改回硬编码角色 id / 硬编码 saga2」。
    **（W25 批次补计数：该文件为 2 条 `it`；本批未跑，仅代码级核对。）**
  - **B7 坏交互（已知、未修、登记为后续项）**：面板对**派生**条目（继承自项目 `roleDefaults` /
    内置 catalog，即第 5 条来源徽标覆盖的那些）的 rules / mcp 列表也渲染「删除」按钮
    （`MekaProjectRoleEditorRoute.tsx` 里 `aria-label={t('meka.remove')}` 的 `Trash2` 按钮，
    rules / skills / mcp 三个列表同一形状）。**删除只从草稿里移除该行，不写成任何排除标记**
    ⇒ 保存后磁盘清单里没有「排除」这回事 ⇒ 下次展开（运行期与面板读清单都会）
    由 `mergeMekaProjectRoleDefaults` **重新加回** ⇒ 用户看到「**删了又回来**」。
    **只有勾选框的 `enabled: false` 才是有效排除**（它与 `derived` 条目**不深度相等**，
    因此会被 `stripSelectAllDerivedEntries` 保留下来）。这是**本次交付（面板改为展示展开态之后）
    新暴露的坏交互** —— 面板展示的是「展开态」，而「删除」在展开态上语义不成立。
    **本批不修**，登记为后续项；修法方向（任选其一，需单独裁决）：对派生项隐藏删除按钮、
    或把删除改写成写 `enabled: false` 的排除项、或对派生项禁用删除并给出提示。
    > **⚠️ W25 批次已修（2026-09-23，原句保留为当轮记录）**：已按上面**第一个**修法方向落地 ——
    > `meka-role:read-manifest` 现在在**有派生项时**额外返回**只用于展示**的
    > `derivedEntryKeys: { rules, skills, mcp, metadata }`（派生 key 的差集，算法 = 用
    > `stripSelectAllDerivedEntries` 剥离后取差集；无派生项则该字段不出现），面板据此
    > **对派生行不渲染删除按钮**，落地四处：rules、mcp、技能 **legacy** 项与技能**未识别/普通**项
    > （`MekaProjectRoleEditorRoute.tsx`）。**该字段绝不落盘**（`normalizeMekaRoleManifest` 是白名单
    > 式重建；`update` 与 `create` 两条写盘入口各有用例锁住）。⇒ 现在**唯一有效的排除方式就是
    > 勾选框的 `enabled: false`**。完整登记见 `meka-whitelist-verification.md` WL-11.10 第 8 条与
    > 本节 §11.28。**仍需人工目检，Light / Dark 两种模式都未目检；W25 未跑任何门禁。**
  - **B8 旧战斗快照的「有效清单」显示不实**：面板读清单（`localDb/ipc/mekaRoles.ts` 的
    `expandRoleManifest`）只走 `mergeMekaProjectRoleDefaults` → `resolveRoleProjectMetadataSelections`
    → `resolveBundledSkillSelections`，**不跑** `upgradeLegacyBundledWorkflowRole` /
    `migrateSAGA2CombatRoleSkills`；而运行期 `resolveRoleFile` 对内置角色**会跑**这两个升级
    （先 `upgradeLegacyBundledWorkflowRole(manifest, bundled)`，再
    `migrateSAGA2CombatRoleSkills(upgraded.role, …)`）。⇒ 对**旧版 saga2 战斗快照**
    （项目文件 `builtinRoles` 里缺 `workflow` 的历史条目），面板展示的「有效清单」与运行期实际
    生效的清单**不一致**（`workflow` / `promptFragments` / `skills` 等会被运行期就地升级）。
    **仅显示层，无数据损失**：不写盘、不落库、不参与运行期解析。登记为**已知显示不一致**。
- **验证现状（如实）**：本批**未跑任何门禁**（`test:unit:related` / `test:unit` / 任何 package 的
  `typecheck` / `pnpm test:db` / `check:i18n-glossary` / 白名单实跑全部未跑），
  **未跑** `pnpm desktop:session-smoke`，**未做 Light/Dark 实机目检**，
  Pi argv 余量是**算术推演、不是实测**（F3 的代价就建立在推演之上）。
  两条会改变「能验到什么」的调度事实仍然成立：`scripts/test-workspaces.config.mjs` 把
  `**/*.integration.test.ts` 从 `unit` 层 exclude（`:157-159`）且 CI 不跑该后缀，
  `src/main/localDb/**` 被 exclude 并把 `builtinMekaSeed.test.ts` 归入 `status: 'manual'`
  的 `db` 层（`:190-201`）⇒ 退役迁移、重绑守卫与 F2 的幂等断言**必须显式跑 `pnpm test:db`**
  才能被执行。对抗审查另登记了 3 个 P1：`.integration.` 后缀无 tier 归属、db 层需显式跑、
  Orca lead 兜底（`register.ts` 的 `getLeadSessionRow`，兜底表达式在 `:11133-11135`）
  **零行为测试覆盖**；以及 1 个 P1：只读文案（本批 W17 已修）。
  > **两处更正（2026-09-23 第二批）**：① 原先写的「`register.ts:11131-11135` 零测试覆盖」
  > **部分过期** —— 本批已新增 `apps/desktop/src/main/maker-ipc/__tests__/mekaOrcaLeadRoleFallback.test.ts`，
  > 但它是**源码锚点断言**（读 `register.ts` 源码文本做字面量/正则匹配），**不是行为测试**
  > ⇒ 准确表述是「**零行为测试覆盖，只有源码锚点断言**」，见上面 B6。
  > ② 「`**/*.integration.test.ts` …后果」的**完整事实**比这里写得更强：desktop 的 7 个 tier
  > （unit / git-integration / e2e / db / migration / db-perf / guard）**没有任何一个**的 include
  > 匹配该后缀（`matchedTiers = (NONE — never runs)`），`--all` 也只是把 manual tier 纳入
  > ⇒ **`test:all` 同样不执行它**；唯一执行途径是人工 `pnpm --filter desktop test`（无参全量）
  > 或显式 `vitest run <路径>`。详见 WL-11.10「tier 提醒」的更正。
  > ③ **末态补充（本次文档同步进行中该交付又被改动，以下为核对到的事实）**：
  > `src/main/meka-projects/__tests__/runtimeConfig.integration.test.ts` **已不再存在**
  > （该文件**已于 2026-09-23 更名为** `runtimeConfigProjectFiles.test.ts`；另一部分生产侧断言
  > 被拆到 unit 层的 `runtimeConfig.projectReferences.test.ts`）；
  > `runtimeConfig.projectReferences.test.ts` 的 `it` 数
  > **已从 16 增至 19**。⇒ 凡本文与 WL-11.10 里写着「把断言从 `runtimeConfig.integration.test.ts`
  > 移到 unit 层新文件」的地方，**目标文件已变成上面两个**，引用时以目录实际清单为准。
  > ④ **CI 不再完全不跑 `builtinMekaSeed.test.ts`**：`.github/workflows/ci.yml` 的
  > 「Run companion database regressions」步骤（linux shard 1 与 windows shard 1 各一处）已把
  > `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 加进写死路径清单 ⇒
  > 「`test:unit` / `test:unit:related` 不跑它、**必须显式 `pnpm test:db`**」仍然成立，
  > 但**不能再说「CI 也不跑它」**。该 CI 改动同样发生在本次文档同步过程中。
  > ⑤ **W25 批次终核（2026-09-23）**：用 runner 自己的 `selectFilesForTier` 逐 tier 实测——
  > `runtimeConfigProjectFiles.test.ts` = desktop **`unit`(required)** ⇒ **会被** `pnpm test:unit` /
  > `test:unit:related` 与 CI 的 unit 分片执行（改名的目的正是这个；旧名后缀不属于任何 tier）；
  > `builtinMekaSeed.test.ts` = `db`(**manual**)（CI 另经写死路径跑它）；
  > `apps/desktop/src/main/maker-host/__tests__/modelMetadataLayers.integration.test.ts` 与
  > `.../piRemoteFileOps.integration.test.ts` = **无任何 tier**（存量孤儿，见白名单 §8.7，
  > **本次未修 runner**）。
  > ① ② 里「唯一执行途径是人工 `pnpm --filter desktop test`」这句**对旧名的 `*.integration.` 后缀仍
  > 成立**，但**不适用于已更名的 unit 层文件**——引用时请以文件当前名与实测 tier 为准。
  未跑即不得记成通过。

- **2026-09-23 第二批：`scripts/meka-session-smoke.mjs` 的「未覆盖」与「不安全」事实（如实登记，
  本批不改脚本）**
  1. **它不被任何自动化门禁执行**。根 `package.json` 只有 `desktop:session-smoke` 别名；
     `apps/desktop/package.json`、`.github/workflows/**`、`scripts/__tests__/**`、
     `test-workspaces*.mjs`、`test-related.mjs` 里**零引用** ⇒ 它是**人工实机验收命令**，
     **没有任何自动化执行它**。本文档里凡把它列进「自动化门禁 / 最小自动化集合」的说法都已改为
     「人工实机验收命令」。
  2. **`--dry-run` 不是安全空跑**：脚本只给 6 处检查加了 `dryRun` 守卫，而 **`WL-3.2` / `WL-11.1` /
     `WL-11.2` / `WL-11.8` 四处没有守卫**，会经 `createMekaDraft()` 派发**真实 CDP 鼠标事件并改
     hash**。因此**不得**把 `--dry-run` 说成「只读预览 / 安全空跑」。**并如实注明：本次交付过程中
     曾执行过一次 `--dry-run`，按上述事实它并非纯只读。**
     > **⚠️ W25 批次已修（2026-09-23，原句保留为当轮记录）**：`WL-3.2` / `WL-11.1` / `WL-11.2` /
     > `WL-11.8` **四处现已补上 `dryRun` 守卫**，dry-run 下这四项返回 **`unverified`**，证据串以
     > 「`--dry-run：未执行`」开头，**不再伪造 PASS**。⇒ 把 `--dry-run` 描述成「只读预览 / 安全
     > 空跑」的说法**现在成立**，但必须写清：dry-run 下**真正执行的只剩只读检查**
     > （`WL-11.17/退役重绑`：只读库与清单），上述四项一律是 **UNVERIFIED**（dry-run 仍会读库、
     > 读项目配置与包内清单）。**仍存在的三个缺口**（本批登记、**未修**）：① `main()` 末尾仍
     > **无条件**执行 `session.pressEscape()` 与设置 `location.hash`（dry-run 下也会派发一次输入
     > 事件并改 renderer hash；不写库、不写文件）——**这一条上面第 1–5 项都没记，W25 补记**；
     > ② 下面第 3 条的 marker 漂移「漏报」路径；③ 下面第 4 条的陈旧实例 preflight 降级。
  3. **marker 漂移走的是「漏报」路径**：若会话回声里没有 `[MEKA_PROJECT_REFERENCES]` marker，
     脚本走 `ctx.unverified` ⇒ **退出码仍为 0、横幅仍打印 `PASSED`**（`failed.length` 是唯一决定
     退出码的量，`unverified` 不计入）。段文本校验同样对空白不敏感、把条目当**无序集合**、
     并明写「多于期望不算违规」。⇒ **该脚本的「通过」不等于「已核对」**：必须**一并读
     `unverified=N`**，真实核对依赖 **`unverified === 0`**。
  4. **陈旧实例 preflight 已被降级**：脚本对「找不到版本行」的情形返回 **ok**（原注释声称
     「陈旧实例是硬 preflight（exit 2）」）⇒ **对着旧构建也可能打印 PASSED**。登记为**已知缺口**
     （本批不改脚本）。
  5. **PASS 证据串里硬编码了「（新期望，待实跑）」「（新增检查，本轮未实跑）」**：真实跑完也**照原样
     打印** ⇒ 文档**不得**把这些字样当作「已跑证据」；反过来说，脚本输出里出现这些字样**不能**
     证明已实跑。
     > **⚠️ W25 批次已修（2026-09-23，原句保留为当轮记录）**：这 6 处 PASS 证据串里的
     > 「（新期望，待实跑）」「（新增检查，本轮未实跑）」**已被移除**（改为脚本内注释）⇒
     > **不得再说「脚本输出里会打印『待实跑』」**；同时，输出里**没有**这些字样**也不能**证明已实跑
     > （它从来不打印）。W25 批次**未实跑**该脚本。

### 11.28 2026-09-23 W25 批次：面板派生行删除入口、五语说明句语义、行高合规、tier/CI 对账（本文档终态登记）

> 本条是**新条目**，不改写任何带日期的历史原句；历史条目里与现状冲突的规范陈述一律**在原处追加**
> 标注（见上文本节各处的「W25 批次…」注）。**本批未跑任何门禁**，也未实跑 `desktop:session-smoke`，
> **Light / Dark 均未目检**，Pi argv 余量仍是算术推演。

**1. `derivedEntryKeys` 展示字段（W25 落地，取代 B7 的「本批不修」）**

- `meka-role:read-manifest` 在**展开确有派生项时**额外返回**只用于展示**的
  `derivedEntryKeys: { rules, skills, mcp, metadata }`；算法 = 以「开关不变、显式列表清空」的清单跑
  与运行期**同一个** `stripSelectAllDerivedEntries`，取**展开态与剥离结果的差集**（key 口径一致：
  rules `rule.id` / skills `isLegacySkill ? id : skillId` / mcp `entry.id` / metadata `metadataKey`）。
  **无派生项时该字段整体不出现**；两条降级路径（flag 门不命中 / 项目配置或 catalog 取不到）同样**不带**它。
- 源码：`apps/desktop/src/main/localDb/ipc/mekaRoles.ts`（`MekaRoleDerivedEntryKeys` /
  `derivedEntryKeysOf` / `hasDerivedEntryKeys`、`expandRoleManifest`）与
  `apps/desktop/src/renderer/features/cc-agent/MekaProjectRoleEditorRoute.tsx`。
- **面板据此对派生行不渲染删除按钮**，落地**四处**：rules（`!roleReadOnly &&
  !derivedRuleKeys.has(ruleItem.id)`）、mcp（`!disabled && !derivedEntryIds.has(entry.id)`）、
  技能 **legacy** 项（`!disabled && !derivedSkillKeys.has(item.skillId)`）与技能**未识别/普通**项
  （`!disabled && !derivedSkillKeys.has(item.id)`）。同文件项目 `roleDefaults` 编辑区的两个同名
  `Trash2` 按钮**不属于**这四处。
- **理由（必须记住）**：派生行在每次解析时都会被运行期 `mergeMekaProjectRoleDefaults`（以及元数据 /
  catalog 展开）**重新加回** ⇒ 删除只改草稿、保存后行还会回来（删了等于没删）。
- **唯一有效的排除方式是勾选框的 `enabled: false`**（它与派生条目**不深度相等**，会被剥离函数保留）。
- **该字段绝不落盘**：`normalizeMekaRoleManifest`（`meka-projects/projectConfig.ts`）是**白名单式
  重建**，即使 payload 带着它也不会写盘；**update 与 create 两条写盘入口各有用例锁住**
  （`mekaRoleSelectAllPersistence.test.ts` 第 4 组
  `derived entry keys are reported for the panel and never persisted`，3 条）。
- **验证现状**：只有**代码级证据 + 用例声明**（该组 3 条用例**未跑**）；面板删按钮的实机目检**未做**
  （Light / Dark 均未目检）。**不得**声称「已实机确认派生行没有删除入口」。

**2. 五语说明句语义修正（W25）**

`meka.roleInheritedSourcesNote` / `meka.roleInheritedSourcesNoteEditable` 现在写「来自**项目配置或
应用内置技能目录**、随**项目或应用版本**变化」，可编辑变体另给出「**取消勾选即可排除对应条目**」的
指引。原文只说「项目配置」，对**第三枚**「已包含全部内置技能」徽标**说错了**（内置 catalog 技能来自
包内 `resources/meka/skills/**`）。五语（zh-CN / zh-TW / en / ja / ko）**均已改**。
**验证现状**：只核对了五个 locale 文件的实际取值；**未做界面目检**，也未跑 `check:i18n`。

**3. 行高合规：`leading-5` → `leading-[1.67]`（W25）**

本轮新增的说明句 `<p>` 由 `text-12 leading-5` 改为 `text-12 leading-[1.67]`
（`MekaProjectRoleEditorRoute.tsx`）。理由是 `docs/design-rules/DESIGN.md` §3 要求**新增 `text-<n>`
不得再配固定行高**，而机器守卫 `typographyDiscipline.test.ts` 的 `fixed-leading` 规则**只匹配
`leading-[Npx]`**（`leading-5` 是无单位档位，机器不拦）—— 属「**机器未拦 ≠ 合规**」的边界，按规则正文
主动改。登记落点：`docs/design-rules/design-inventory.md` 的**人工区**（`desktop.meka.projects` 行）。
**验证现状**：只核对了源码里的类名与 `DESIGN.md` §3 的口径；**未跑 `pnpm design:inventory`**、
未跑任何门禁、未目检两种模式。

**4. `runtimeConfig.integration.test.ts` → `runtimeConfigProjectFiles.test.ts` 改名（tier 对账）**

- 现状陈述已全部改为新路径；旧路径的**历史条目**保留原句并加「已于 2026-09-23 更名」标注。
- **实测 tier 归属**（用仓内 `selectFilesForTier` 逐 tier 试配）：
  `runtimeConfigProjectFiles.test.ts` = desktop **`unit`(required)** ⇒ 会被 `pnpm test:unit` /
  `test:unit:related` 与 CI 执行；旧名后缀不属于任何 tier（`NO TIER`，文件已不存在）。
- 计数：`runtimeConfigProjectFiles.test.ts` **7 条 `it`**；`runtimeConfig.projectReferences.test.ts`
  **19 条 `it`**。

**5. CI 覆盖对账（`builtinMekaSeed.test.ts`）**

`.github/workflows/ci.yml` 的**两处**「Run companion database regressions」步骤（linux shard 1 /
windows shard 1，均 `if: matrix.shard == 1`）把
`src/main/localDb/__tests__/builtinMekaSeed.test.ts` 写进了硬编码路径清单 ⇒ **CI 会执行它**。
但它**仍不属于** desktop `unit` tier（`src/main/localDb/**` 被 unit 层 exclude，它归
`status: 'manual'` 的 `db` 层）⇒ `pnpm test:unit` / `test:unit:related` **不执行**它；本地要单独跑
仍应显式 `pnpm test:db` 或直接 `vitest run <该文件>`。**不得**再写「CI 完全不跑它」。

**6. 存量孤儿测试文件（机制缺口，非本次引入、本次未修）**

`scripts/test-workspaces.mjs` 的覆盖校验只报「既没被选中、也没被 `exclude` 命中」的文件 ⇒
**被 `exclude` 但没有任何 tier 接管的文件被静默放过**。实测清单：
`maker-host/__tests__/modelMetadataLayers.integration.test.ts` 与
`maker-host/__tests__/piRemoteFileOps.integration.test.ts` = **无任何 tier**；
`localDb/__tests__/cjkFtsMatch.integration.test.ts` = `db`(**manual**)。**本次未改 runner**（改动会
影响全仓，需单独决策）。完整登记见 `meka-whitelist-verification.md` §8.7。

**7. 会话分享夹具不再手写字面量（W25 修掉的假绿）**

`session-share` 的角色行测试夹具原先**手写字面量**（硬编码可能已不存在的角色行），掩盖了「角色被删/
改名后导入应走 `role-missing`」这条行为。现改为**从包内注册表派生**
（`BUILTIN_MEKA_PROJECTS` + `mekaDefaultRoleId`）。登记的是**夹具现在派生自注册表**，
**不声称这些用例已实跑**。

**8. 本批（W25）验证现状（如实，不得写强）**

**未跑任何门禁**：`pnpm test:unit` / `test:unit:related` / `test:all` / 任何 package 的 `typecheck` /
`pnpm test:db` / `check:*` / 白名单实跑**全部未跑**；`pnpm desktop:session-smoke`**未跑**；
`pnpm design:inventory`**未跑**；**Light / Dark 两种模式均未目检**；**Pi argv 余量是算术推演，不是
实测**。上面各条的「已修 / 已落地」一律是**代码级证据 + 用例声明**，不是实跑证据。
**owner 口径**：本改动触及 system prompt 相关门禁的部分，仍按「**维护者直接指示提交与推送，
无书面签名**」登记。

**9. 门禁实跑结果（2026-09-23 交付时一次性执行，权威；上文各处「本批未跑任何门禁」指写作时状态）**

- `pnpm --filter desktop run typecheck` → **exit 0**。**首跑失败**（12 个类型错误：`runtimeConfig.ts`
  用了未导入的 `MekaRoleManifestFile` 与需要 `Partial` 的 `Pick<…,'prompt'>`；`mekaRoles.ts` 两处
  implicit any 是它的级联；新测试文件 shared 导入少一层、mock `source` 联合类型过窄、夹具 `MekaRoleRule`
  缺 `enabled`、`prompt` 可能为 undefined 等 7 处）。全部修复后复跑 **exit 0**，定向测试仍 23/23 通过
  （证明类型修复未改动运行时语义）。
- `pnpm run test:workspaces --tier unit` → **exit 0**（全部 `required` workspace PASS，含
  `apps/desktop unit`）。
- `pnpm run test:workspaces --tier db` → **exit 1**：`Test Files 1 failed | 119 passed (120)`、
  `Tests 2 failed | 1538 passed | 6 skipped`，两个失败**都在** `src/main/__tests__/codexLocalSessions.test.ts`
  （写 1001 个 thread 的用例）。**单独跑该文件 122 passed / 0 failed** ⇒ 并行负载下的超时抖动，
  **与本次 diff 无关**。`builtinMekaSeed.test.ts`（CI 新纳入那条硬编码路径）单独跑 **11 passed**。
- `pnpm test:runner` → **exit 1**：`# pass 656 / # fail 2`，两个失败都在
  `scripts/__tests__/hardcoded-color-audit.test.mjs` 的 `:287` 与 `:405`——两处都断言
  `spawnSync('bash', …)` 的退出码。该文件本次**未改动**（`git status` 与 HEAD 一致）；最小复现
  证明本机 `bash` 是 **WSL 启动器且不继承 Windows 环境变量**（传入 `PROBE=success` 后
  `test "$PROBE" = "success"` 仍退出 1）⇒ **纯环境性**；CI 在 ubuntu 运行 bash，不受影响。该文件里
  全部 `ci.yml` 结构断言（含 `:401` 对本次改过的 `Run companion database regressions` 步骤的断言）
  **通过** ⇒ 本次 `ci.yml` 改动没有破坏它。
- `pnpm check:design-inventory` → **exit 0**（`GENERATED 区块最新（54 个 surface）`）。
- `node scripts/hardcoded-color-audit.mjs --base-ref HEAD --worktree` → **exit 0**，
  `{"raw":0,"allowed":0,"unexpected":0,"report":2}`；2 条 `report/visible-layer-radius` 是治理 §13
  第 4 条的**未决分类上报**（不阻断、不自行裁决、不用改形状代替裁决）。
- `pnpm check:i18n` → **exit 0**（五语 10334 key 一致）；`pnpm check:i18n-glossary` → **exit 0**
  （20 处 `proposed` 告警，不阻断）；`pnpm check:brand-terminology` → **exit 0**；
  `pnpm check:dev-docs` → **exit 0**。
- **仍未验证（不得写强）**：`pnpm desktop:session-smoke` **未跑**；**Light / Dark 两种模式均未目检**；
  **Pi argv 余量仍是算术推演、不是实测**；`pnpm design:inventory` 生成器未复跑（`--check` 已通过）。

### 11.29 2026-09-24 第三轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句；历史条目里与现状冲突的规范陈述一律**在原处追加**标注
> （本轮已就 §6.59 的更新器「保留项」追加后续修订标注）。**本轮未跑全量门禁、未做实机验收**：
> 语义验收（白名单 WL-1…WL-18）、门禁与实机结果由调度者一次性执行，登记在
> [`2026-09-24-origin-main-to-meka-main.md`](./2026-09-24-origin-main-to-meka-main.md) §7、§8。

- **基线**：来源 `origin/main` = `2f169d6aeb4428ab57020cf925e10a3a80414391`；目标 `meka/main`
  合并前 `09e8bb613247d03478cba2b58170d2d48e9e48e8`；merge-base
  `0f65d982317d81f979d0c4de4b66606c21c8bc60`（= 第二轮同步带上来的上游提交）。
- **范围**：上游独有 **476** 提交 / 新增 **1016** 路径 / 删除 **22** 路径；两侧都改过 **182** 条
  （Git 冲突 **65**，自动合并 **118**，跳过 2 个生成物）；Meka 独有 **164** 提交。冲突已全部解除；
  结构审计结论见本期报告 §4 —— 上游新增文件除 D4 有意改号的 5 条外全部在位、且无一条同时被 Meka
  改动过，上游删除的 22 条逐条无悬挂引用，**自动合并面上游新增内容被静默丢弃 = 0**。
- **D4 顺移追加（数据库）**：Meka 已发布谱系 `0000..0112` **冻结不变**（其中 `0082`–`0088` 为 Meka
  迁仓谱系槽：`.sql` 为 `SELECT 1;`、部分带 runtime script；`0089`–`0092` 为 Meka 真实 SQL；
  `0093..0112` 为上游内容，Meka 编号 = 上游编号 + 3，自上游 `0090` 起）。上游本轮**真正新增**
  `0110..0114` 共 5 条（`0110_abandoned_scarlet_witch` 建 `session_task_tags`、
  `0111_messy_newton_destine` 加 `task_tags.sort_order`、`0112_backfill_task_tag_order` 纯数据回填、
  `0113_grey_cannonball` 加 `task_tags.name_customized`、`0114_shared_task_events` 建
  `shared_task_events`），已按 D4 **删除上游原号 5 个 `.sql`、以 Meka 号 `0113..0117` 重建**
  （SQL 正文取上游逐字节内容；上游这 5 条本身没有 companion，故无新增 companion）；
  `meta/0113..0117_snapshot.json` 由上游同序号 snapshot 经 **Meka delta 变换**得到
  （delta 由 `MEKA 0112` vs `UP 0109` 结构化比对推出，**纯增量**：新增表 `meka_projects` / `meka_roles`，
  `sessions` 新增 10 列 —— `meka_role`、`meka_target_json`、`meka_project_id`、`meka_role_id`、`is_formal`、
  `formal_type`、`formal_link`、`formal_ref`、`formal_content_json`、`capability_snapshot_json` ——
  + 2 索引 `idx_sessions_meka_project_id` / `idx_sessions_meka_role_id` + 1 外键
  `sessions_meka_role_id_meka_roles_id_fk`；`_meta` 与 `views` 无差异；变换脚本对每个目标快照**断言**
  「`sessions` 去掉 Meka 增量后与上游 `0109` 的 `sessions` 规范化后相等」）；journal 追加 5 条
  （`idx` 113–117），snapshot 链 `id/prevId` 重连。**实跑验证**：
  `pnpm --filter desktop db:validate` **6/6 步全过**（`0000..0117` 118 个 SQL、journal/snapshot 全对齐、
  `drizzle-kit check` 通过、44 个 companion 均 CommonJS、固定基线 80 条 SQL + 23 脚本、
  canonical 基线 113 条 SQL + 44 脚本）；`pnpm --filter desktop exec drizzle-kit generate`
  → **`No schema changes, nothing to migrate`**（证明 `0117_snapshot.json` 与合并后 `schema.ts` 完全一致）。
  注意：Meka 的 drizzle `*_snapshot.json` 因 `core.autocrlf=true` 在磁盘上是 CRLF、blob 是 LF，
  写盘按目录既有风格写 CRLF。
- **三处实质发现（详细口径与验证见本期报告 §5.2、§6.14）**：
  1. **共享下载器缺省上限被上游从 8 MiB 提到 128 MiB**（`packages/plugin-protocol/src/memberUpload.ts:24`），
     使 Meka 侧「普通插件返回 `undefined` 交给缺省」的调用点前提失效 ⇒ 普通 Meka 插件下载上限被
     **静默放宽**。已按 `docs/dev-rules/plugin-security-and-authoring.md` §4.2 的既有口径改回**显式注入**：
     `MEKA_PLUGIN_MAX_DOWNLOAD_BYTES` = 8 MiB（普通）/ `MEKA_NODE_PLUGIN_MAX_DOWNLOAD_BYTES` = 128 MiB（node），
     `resolveMekaPluginMaxDownloadBytes` 总是返回数值（`main/plugin-market/mekaDownloadPolicy.ts`）；并删掉
     `download.test.ts` 里与上游新语义互斥的 `keeps the default 8 MiB ceiling before starting a download`
     用例（上游自己的 `accepts a package above the former 8 MiB market limit` 覆盖新缺省）。
  2. **上游 `5b10e9babc` 把 #4502 的 Windows 热更机制整体回退**，用户裁决**方案 A：完整接纳** ——
     见 §6.59 的**后续修订**标注：`installer.rs` 取上游，仅保留 `SHChangeNotify` Shell 刷新与热更包结构校验
     两项 Meka 投影；安装目录身份钉扎与 `.updating` 独占锁随上游回退删除。
  3. **`SkillhubMarketListView` 取上游路由化重构**后，Meka 曾给「Cindy 市场列表」加的页内预览与选中态
     （`hooks/useMarketSelection.ts`、`lib/marketPreviewSelection.ts`、`lib/marketPreviewSync.ts`）
     在该列表上**不再有生产消费方**（只剩各自单测）；Meka 自己的 Skill Hub 仍用同一详情组件做页内预览，
     功能未丢 —— 登记为**有意接纳的上游重构**。
- **插件基座（存量插件兼容红线）**：本轮上游**无** receipt schema（`RECEIPT_SCHEMA_VERSION = 2` 未动）、
  **无**指纹编码（`cindy-ghost-content-v2` 未动）、**无**安装布局 / 包格式（尺寸常量数值不变）变更，
  `validateGhostManifest` 仅放宽（新增 `ok:false` 拒绝点 = 0）⇒ **存量插件无需迁移**，
  用户升级后什么都不做，已装 / 已批准 / 已启用的插件照旧可用。上游 `b8b90eb536` 新增的 remote 私有
  setup 卡 / 设备码属插件基座**新面**，仍需白名单放行门。
- **台账与页面控件登记**：`docs/design-rules/design-inventory.md` 的 GENERATED 区本轮重新生成，
  surface **51**（上游基底）→ **55**（补回 4 个 `desktop.meka.*` surface），见 §4.6 的台账登记；
  项目 / 角色管理页的三页签控件已换成上游共享 `SegmentedControl`，同见 §4.6。
- **交付门禁实跑中又发现并修复 6 处缺陷**（typecheck 8 错、Windows 安装器两处、`test:runner` 两处 i18n 术语、
  插件下载缺省上限被静默放宽、入库的 `cindy-meka-updater.exe`、zh-TW 品牌占位），逐条登记在本期报告
  **§6.15**；其中「插件下载缺省上限被静默放宽」与「Windows 安装器 `buildResources` / 宏内 `!include`」
  两处是**上游改语义后 Meka 侧调用点前提被静默覆盖**的典型形态（白名单清单 §1 点名的失败模式）。
- **身份字面值硬编码（WL-6.1）**：上游本轮新增/大改的子系统在 `meka/main` 上零适配，把上游身份名当唯一
  合法值；**配套测试也写死上游名而自洽通过 ⇒ 门禁不报**。已修四处（`cindy-make/versionStartup.ts`、
  `cindy-make` 的 `personalBuild.test.ts`、`main/linuxInstallation.ts`、`main/index.ts` 处置文案），统一为
  「从 `brandExecutableName()` 正本派生 + 上游名仅 legacy 只读」，各自补了反例断言与回归守卫实证，
  见本期报告 **§6.17**。
  **已知未修（存量、用户裁决只登记）**：**Linux 用户级安装链路在 Meka 下会直接装不上** ——
  `forge-linux.ts:14` 的 build-info executable 写死 `Cindy`/`CindyDev`，`resources/linux/install-user.sh`
  与 `install-omarchy.sh` 要求 `$payload/Cindy`，而打包产物是 `CindyMeka` ⇒
  `Incomplete application.` / `Unexpected executable identity.`；`brand-identity-sync` 的镜像断言未覆盖
  `forge-linux.ts` 与这两个脚本。修复方向与证据链见本期报告 §6.17。
- **白名单四阶段已全部实跑**（本期报告 §7）：阶段 A `pnpm audit:merge` **PASS**
  （blockers/dropped/review 全 0）；阶段 B 最小自动化集合逐项实跑，`pnpm test:unit` 独占串行
  **exit 0**、`pnpm test:db` 仅剩 `backup.test.ts` 的 3 条**宿主磁盘 `ENOSPC`**；
  阶段 C 实机验收：应用以合并提交 `1d42753a22` 启动（`ready`）、**真实建会话并跑通一轮
  （模型回复「收到」）**、15 项程序化 GUI 检查 **13 PASS**；阶段 D 结论已写明
  「结构 / 实现 / 语义三层未发现 Meka 能力丢失」，同时逐条登记需维护者书面接受的「未验证 + 原因」。
- **阶段 C 顺带修复 3 处门禁脚本自身缺陷**（合并引入或本轮首次暴露，见本期报告 §7.3）：
  ① 上游新增的设置搜索框也是 `role=combobox`，遮蔽了语言选择器 ⇒ `ui-smoke` 的 WL-13 五语横切
  整段失效（改为 `[role=combobox]:not(input)`）；② 裸 i18n key 检测正则误报域名
  （`mcpr.meka.pawdy.fun` ⇒ `meka.pawdy.fun`），改为与语言目录真实 key 集合求交；
  ③ 两个 smoke 脚本的主窗口识别漏 `remoteDesktopViewer` 窗口（`2026-09-18` 报告 §7.8.7 已登记、
  当时「未改」并建议改为「URL 无 query = 主窗口」）——**本轮按该建议实现**。
- **未完成项（不得宣告收敛）**：**`pnpm-lock.yaml` 已由 `pnpm install` 重建**（原列此处，已完成，
  见本期报告 §7.1/§8）、插件基座白名单放行门、以及 §8 列出的 4 组
  「未验证 + 原因」（`ENOSPC`、`ui-smoke` 的 WL-1.2/1.3 前置、`session-smoke` 的 WL-11.x 前置、
  WL-4 端到端与视觉目检）—— 逐项登记在本期报告 §7、§8，**均需维护者书面接受**。

### 11.30 2026-09-25 第四轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、审查—修复记录、白名单四阶段实跑
> 与「未验证 + 原因」登记全部写在
> [`2026-09-25-origin-main-to-meka-main.md`](./2026-09-25-origin-main-to-meka-main.md)（§3、§4、§5、§6、§7）。

- **基线**：来源 `origin/main` = `fd73bc91fd3d2dabe680876f5271027630c68752`（上游独有 **214** 提交 /
  **1554** 文件 / +150405 −19883）；目标 `meka/main` 合并前 `08dd93c4e8`；merge-base `2f169d6aeb`。
  Git 冲突 **29**（26 `UU` + 3 `AA`），按能力组并行解决，0 冲突标记残留。
- **D4 顺移追加（数据库）**：已发布谱系 `0000..0117` **零改动**（`0113..0117` 是第三轮追加的，
  同样冻结）；上游本轮新增 `0115..0119` 五条落为 Meka **`0118..0122`**（`0118_silky_power_man`、
  `0119_last_the_watchers`、`0120_spicy_valkyrie`、`0121_cynical_thunderball`、`0122_hard_vindicator`）；
  **SQL 正文逐字节取上游**（`git hash-object` 五项与 `origin/main` 原号完全一致）；snapshot =
  上游同序号 snapshot + Meka delta（`meka_projects` / `meka_roles` 两表、`sessions` +10 列 / +2 索引 / +1 外键），
  `prevId` 链从 Meka `0117` 重连；`_journal.json` 去掉上游原号、追加 5 条（123 entries、idx 0..122 连续无重复、
  尾部 `when` 逐值等于上游原值且单调）。**实跑**：`db:validate` **6/6**（seq `0000..0122`、123 snapshot、
  `drizzle-kit check` 无 drift、固定基线 80+23 / canonical **118+44**）、`drizzle-kit generate`
  **无 schema 变更且未写盘**（跑前后 294 文件 SHA256 清单一致）。
- **结构审计**：`pnpm audit:merge` **PASS**（blockers 0 / dropped 0 / review 0），首跑 6 项 `dropped`
  逐条核实后带证据豁免（5 条 = D4 有意改号且字节同一；1 条 = `scripts/test-related.mjs` 的 Meka 英文
  注释被改写为同义中文注释，行为零丢失）。另用**两道机械化行级审计**覆盖 126 个「双方都改过」的文件
  （Meka 新增行存活 115/124、上游新增行存活 111/125，其余逐条核实为刻意重实现 / D4 改号 / 生成物）。
- **本轮引入、已在交付内修复的缺陷**（详细证据见本期报告 §5.1）：
  1. **Meka 开发目录插件「用户发起安装」必然失败**（P0）：确认按**源码包**身份求得、锁内却按**派生包**
     身份复核 ⇒ 稳定 `PRECONDITION_FAILED`，首装与扩权更新全部装不上；`meka-dev-plugins:install` 还**零测试**。
     修法：授权类型改为**策略**（`{mode:'prompt',…} | {mode:'automatic'}`），确认在**派生包 inspection** 上求得；
     源码快照指纹仍是求确认的前置条件；后台 sync 保持 fail-closed；补 6 条回归用例（含「未扩权不弹窗」红线）。
  2. **Meka 市场页每次安装/更新都会崩**：上游把 `install()` 第三参改为**必填** `PluginMarketInstallContext`，
     Meka 入口仍只传 2 个实参 ⇒ `TypeError`。已补齐 consent 上下文并保留 operationId 进度与全部事务 options。
  3. **Meka 开发目录通道缺上游新必填 `consent`**（两处 typecheck 报错）⇒ 按市场同口径补齐。
  4. **「任务迁移 / 复制任务」对 Meka 零适配**：会把**整个 Perforce 工作区**打包（内置 Meka 项目的工作目录
     即 P4 根）、目标机还会**静默丢项目/角色绑定** ⇒ main 侧权威准入拒绝 `workspace_kind='meka'`
     （新错误码 `MIGRATION_MEKA_UNSUPPORTED`，五语齐备）、renderer 不再提供该入口。
  5. 本轮新增文案写死上游品牌名（40 处 locale + 4 处代码 + 3 处模型可见群聊头）⇒ 改 `{{appName}}` / `BRAND_NAME`；
     镜像一致性断言 5 → 10，7 个桌面 key 纳入 `i18nBrandPlaceholder.test.ts`（3 条已知缺口用 known gap 断言锁死）。
  6. **静态门禁真实缺陷**：`resources/${UPDATER_EXE}` 被声明为随包资源，而 `cindy-meka-updater.exe` 依
     2026-09-24 裁决有意不入仓（`.gitignore:48-51`）却**未进** `BUILD_TIME_GENERATED_RESOURCES` 白名单
     ⇒ **干净 checkout（CI）必红**。已补白名单条目（写明 `prePackage` 现场构建的机制与 `.gitignore` 出处）。
  7. `docs/legal/notices/**` 随新增生产依赖（`dotenv` / `json5`）重生成；`database-and-migrations.md`
     的「编号现状」更新为第四轮口径。
- **存量红线（用户裁决「两处都修」，见本期报告 §5.2 A）**：**codex 原生子代理硬关**在
  custom-context 主路径（`usesCustomContextHost` 为真时 flag 不上报）与远端（早返回 + 当年那行
  thread config 在 `7eb9757ea6` 合并中丢失）**均失效** ⇒ 把该 flag 从 hostPurpose 三元树里拆出独立传递，
  并恢复 thread config 的 `'agents.enabled': false` 重申（形状取自 `2fa5f3e4ee`）；补 5 条用例（含
  `thread/start` 与 `thread/resume`）+ 变异复核。**附带更正**：白名单里「远端只读 worker 的硬禁用仍在链路里」
  那句对远端**不成立**（该读取点在 remote early-return 之后）。
- **刻意偏离上游（已登记）**：`.github/workflows/**` 恢复为 wide 文件（`meka/main` 是直推分支、
  `client-ci` 的 push 触发是唯一门禁 ⇒ `AGENTS.md`「改到单测 CI 会退回全量」必须成立）；
  `AGENTS.md` 与 `development-workflow.md` 保留 Meka 的提交前门禁口径（不采纳上游的「提交前验证」放宽）。
- **未完成 / 未验证（不得宣告收敛）**：真机 codex 硬关取证（读 `codex app-server` 完整命令行）、远端
  thread-config 是否真被远端 codex 遵守、开发目录装入的真实 Electron 端到端、移动冷更指纹需把关人确认、
  本机 Windows 符号链接权限缺失导致的 2 条单测（CI 在 `ubuntu-latest` 不受影响）、以及 §5.2 登记的
  一系列**存量缺口**（Linux 用户级安装链路含渠道根与公开文档、`dev-embed-search` 的 DB 前缀、
  `permissionItemIcon` 与 `MekaDevInstallReview` 的图标分叉、进度分支 `aria-label` 分叉、
  `aria-busy` 空闲态恒真、上游自带的空断言等）—— 逐条登记在本期报告 §5.2、§6。

### 11.31 2026-09-25 第四轮同步「推送后 client-ci 红点（存量）」的修复

> 详细根因、逐条证据与双平台验证见
> [`2026-09-25-origin-main-to-meka-main.md`](./2026-09-25-origin-main-to-meka-main.md) §5.3、§7.2、§7.3。

- **起因与授权**：第四轮合并 commit（`6749aacfab`）推送后按 `AGENTS.md`「推送后确认 `client-ci` 通过」核查，
  发现分支头是红的；逐条 CI 注解对照证明这批失败在**推送前**的 `1b4f6a7c91`（自 2026-09-21 起连续 5 次推送）
  就已存在 ⇒ **存量**、非本轮引入。按「审查与问题范围」向用户报告证据并取得**「全部修」的明确授权**后修复。
- **当时 CI 的分工**：`verify-checks`（typecheck desktop/mobile、`db:validate`、i18n、品牌术语、术语表、
  设计清单、端点、scheduler guard、mobile scope）与 `Desktop Git integration` **本来就是绿的**；
  红的只有 4 个单元测试分片与汇总作业 `verify`。
- **产品行为变更（Linux，必须记账）**：`apps/desktop/resources/linux/register-desktop.sh` 原先向系统注册
  **上游 `cindy://`** 且只带 `xdt-maker`，**漏了 Meka 主 scheme `cindy-meka://` 与 `xdmaker-meka://`**
  （桌面条目 `MimeType=` 与 `xdg-mime default` 两处）。这既让 Linux 上 Meka 深链无法唤起，又违反
  `AGENTS.md`「主深链为 `cindy-meka://`，内部兼容解析但**不向 OS 注册上游 `cindy://`**」的不变量。
  已改为身份正本的 `allDeepLinkSchemes()`（`cindy-meka` / `xdmaker-meka` / `xdt-maker`），
  并在 `scripts/__tests__/brand-identity-sync.test.mjs` 增加**双向镜像断言 + 负向断言**
  （不得注册 `acceptedUnregisteredSchemes`），镜像点 5 → 11。
- **生产代码第二处**：`apps/desktop/src/main/cindy-brain/localServerSupervisor.ts` 的运行期配置越界守卫
  改为**两侧都规范化**（`canonicalManagedRoot`）—— Windows 上同一目录可经 8.3 短名 / 大小写别名 /
  junction 到达，而 `fs.realpath` 一律回长名，原先「realpath 目标 vs 入参原样根」会把受管目录内的合法目标
  误判为越界。**语义一字未改**（严格子路径 / 允许等于根两条口径保持），并新增 2 条 junction 反例
  （受管目录内的链接指向目录外必须被拒、外部文件字节不变），变异复核证明守卫未被削弱。
- **测试侧修复（同类根因）**：`revealSlot.test.ts`、`forge.test.ts`、`localServerRuntime.test.ts`
  （期望改为规范化后严格相等，`forge` 另加 `access()` 证明真实落盘）；
  `unsupportedBrowserPrompt.test.ts`（遍历 renderer 源码树的用例给显式 60s 预算）；
  `codex/index.test.ts`（Skill 根注册用例的路径按平台用 `path.join` 构造，与生产同构）；
  `mekaDefaultRole.test.ts`（项目路径夹具改 `path.resolve(...)`，否则 POSIX 上命中
  `mekaRoles.ts:185` 的 `isAbsolute` 守卫、调用数恒为 0）；
  `meka-settings/service.test.ts` 与 `meka-projects/combatEnvironmentGate.test.ts`（改用真实
  `os.tmpdir()` 夹具并**移除** `statDirectory`/`readdir` 两个 stub，让生产校验与子目录发现真的被测，
  另补「不存在目录/相对路径必须被拒」「映射越界必须 blocked」用例）；
  `bot-import/host.test.ts`（28 处 `vi.waitFor` 加显式 10s 预算，只加预算、断言语义零改动）。
- **验证**：Linux 侧用 WSL 真实 Linux（Linux Node 22 + vitest 3.2.7，整棵 `apps/desktop/src` 镜像）
  before/after 对照 + 变异复核；Windows 侧用本机**真实 8.3 短名**（含中段短名）注入 `TEMP`，
  4 种形态实跑。**结果**：修复后 `client-ci` run **#39「completed successfully」**，
  两个 Linux 分片由「有失败锚点」变为 **clean**、`verify` 转绿。
- **本轮新登记、未修的同类隐患**（均有实测证据）：`combatWorkflowPolicy.test.ts:70` 的
  `path.resolve('C:/Workspace/saga2/saga2_project')`（cwd 落在 `os.tmpdir()` 下时 2 条会红，
  修的时候**不能用 tmpdir 做根**）；`localDb/ipc/mekaRoles.ts:169` 的真实逻辑两平台都无覆盖
  （测试用 mock 替换了 `readProjectConfigState`）；`bot-import` 生产侧「回执 `complete` 先于删除检查点」
  的有界快照泄漏（崩溃落在 30–160 ms 窗口内会留下无人回收的检查点）。
- **复现边界（如实登记）**：Windows 侧结论建立在「本机造真实 8.3 短名」的同类错配复现 + CI 注解逐字对齐，
  未在真实 GitHub Windows runner 上直跑；CI 结论通过 GitHub 公开网页解析获得（本机无 `gh`、无令牌、
  `origin` 走 SSH，且未认证 API 有限流）。

### 11.32 2026-09-29 Meka 最小随包内核：删除 workflow 机制与内置提示词/技能内容（范围裁决「除 workflow 机制外，只动内容」）

> 本条是**新条目**，不改写任何带日期的历史原句。它登记的是**当前工作区尚未提交**的一次交付，
> 因此下面的「验证现状」与「待办」都是**写作时**的事实。本批的施工契约是工作区里的
> `_analysis/meka-minimal-bundle-spec.md`（**未跟踪的分析件**，其 **§7 覆盖前面所有冲突段落**、
> 是权威范围裁决；若要长期引用它，需先决定是否入库 —— 本条刻意**不做 Markdown 链接**，
> 以免在干净 checkout 上成为死链）；
> 能力清单侧的退役条目 / 空缺编号 / 新增容错项的集中登记见
> [`../dev-rules/meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) **§8.12**。

- **范围裁决与授权来源（如实登记：这是维护者的直接指示，不是签名的书面批准）**：维护者在会话中的
  **直接指示**原话是 ①**「可以说除了 workflow 机制，其他的机制完全不动，只是动内容。」**
  ②**「saga2/project.json 需要继续随包。其他的移除」** ③**「你理解偏差了，后续审查要更严格，
  避免动了不该动的内容」**。⇒ 本批**只删三类**：**workflow 机制**、**内置提示词正文**、
  **bundled skill 文件**；**项目/角色机制一律不动**。该指示是本次交付的**唯一授权来源**，
  **没有任何书面签名**；`plugin-security-and-authoring.md` 的插件基座放行门在本批**不被触发**
  （本批未改插件基座——`ghost.ts` / `mcp-providers.ts` 的改动是删除战斗对账块与战斗调用点，
  属 workflow 机制删除）。**若评审认为该判断有误，应补走放行门，不得用本条当作已放行的证明。**

- **删掉的东西（workflow 机制）**：三个整文件（`meka-projects/combatWorkflowPolicy.ts`、
  `combatEnvironmentGate.ts`、`combatServerCapabilityState.ts`，合计约 3,276 行，按施工契约统计）
  及其全部引用点：`MekaRoleWorkflow` / `roleFile.workflow` / `MekaRuntimeConfig.workflow` /
  `workflowRecoveredFromRole` / `combatEnvironmentReady`、`unknown Meka role workflow` 校验、
  `upgradeLegacyBundledWorkflowRole`、两段 SAGA2 内存迁移、`injectProjectDocumentation` 的 workflow
  内联分支、战斗工具 `check_combat_environment` / `validate_server_capability_report`、战斗 IPC
  follow-up 口子、战斗能力 auto-bridge 回执、`maker-ipc/register.ts` 里的
  `probeRemoteCodexCapability` / `probeRemoteClaudeCapability` 调用点，以及注入层产出的
  `codexNativeSubagentsDisabled` 补丁（**消费侧保留**：`packages/maker-core/src/agents/codex/index.ts`
  与 `maker-host/index.ts` 仍认该键，但**当前无仓内生产者**，生产者交还宿主策略）。

- **删掉的东西（内置提示词正文 + bundled skill）**：`resources/meka/roles/combat-development.json`、
  `resources/meka/roles/prompts/*.md`（5 份）、`shared/meka-projects.ts` 的 `MEKA_DEFAULT_ROLE_PROMPT`
  SAGA2 段、`resources/meka/projects/saga2/project.json` 的 `roleDefaults.promptFramework`
  （3,925 字符提示词正文）与 `roleDefaults.skills`；随包 `SKILL.md` 10 份删 9 份，只留
  `通用/platform/platform-capabilities/SKILL.md`（压到 36 行 / ~1,349 字符）。规模：随包注入
  6,177 → ≤700 字符、随包 Skill 10 → 1、注入段 10 → 3（60 `meka.role-context` /
  65 `meka.project-references` / 70 `meka.role-prompt`）、运行期 MCP 工具 13 → 8。
  `meka-injection/mekaCombatPrompts.ts` **改名为 `mekaPrompts.ts`**（只剩 `roleContextPrompt` 与
  `mekaProjectReferencesPrompt` 两个纯函数，全文件 73 行）。

- **有意不动的东西（用户裁决「机制完全不动」；逐条实测未改，可作为下一轮的对照）**：项目/角色 DB
  机制与 `drizzle/**`（**不新增 migration**）、`localDb/schema.ts`、启动 seed、
  `RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS`、`migrateRetiredSessionRole`、
  `RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES`、`rebindRetiredSessionToDefaultRole`、
  `projectConfig.ts` 的退役角色过滤闸门（含只对 `saga2` 生效的作用域）、`'saga2'` → P4 根
  workspace sentinel（`runtimeConfig.ts` + `localDb/mekaWorkspace.ts`）、`policyProviderRefs`、
  `maker-ipc/mekaWorkerTarget.ts`（**整个文件**，含已无生产调用方的服务器目标解析）、P4 子目录
  设置机制（`shared/meka-settings.ts` + `meka-settings/service.ts` + renderer UI + 五语 i18n 键）、
  `metadataScanner.ts` 的排除列表、导出的严格 `readBuiltinRoleManifest`、`resolveFrozenInjection`
  与 `mekaRuntimeResolved === true` 的 resume 短路分流、`MekaInjectionPlan.diagnostics` 容器、
  Unity CLI-only 三道守卫（项目 metadata / 角色 manifest / inline transport）。

- **为什么没有 DB migration（用户裁决，不是遗漏）与孤儿行的处置**：裁决要求「项目、角色机制不动」，
  因此本批**不迁移、不删行、不降级任何存量行**。代价：`seedBuiltinMekaProjects` 只 upsert、从不删除
  不在注册表里的行 ⇒ 存量库里 `is_builtin = 1` 的 `saga2` 项目行与 `combat-development` 等角色行
  **必然残留**，而它们的随包清单文件已经不存在；读取侧若照旧 fail-closed，结果是**会话打不开**
  （不是降级）。⇒ 本批新增两条**读时容错**（不是迁移、不是反向清理用户数据）：
  - **T2**：内置角色清单文件缺失时**回落到该项目的 `<projectId>-default-role`** + `log.warn`。
    实现 `meka-projects/projectConfig.ts` 的 `readBuiltinRoleManifestOrProjectDefault`，接到
    **两条硬失败**上：会话解析（`runtimeConfig.ts` 的 `resolveRoleFile`）与面板读清单
    （`localDb/ipc/mekaRoles.ts` 的 `readRoleManifest`）。**只对「文件不存在」回落**：文件在而内容
    非法仍抛错。
  - **T3**：`readBundledRoleManifests` 的 `readdir` 遇 `ENOENT` 返回 `[]` + `log.warn`；其余 errno
    照旧上抛。必需原因：`resources/meka/roles/` 现在为空，而 **git 不跟踪空目录** ⇒ 新 clone / CI /
    干净 checkout 下该目录不存在。
  两条在能力清单里登记为 **WL-20（T2）/ WL-21（T3）**；**T1（未知 bundled skill 跳过）也在本交付内落地**
  （同批恢复）：非平台 skill id 在 catalog 里查不到时跳过 + `log.warn`，平台基线 id 仍硬失败。
  **为什么它不能省**：`resolveRoleFile` 里**用户项目文件的 `builtinRoles` 快照优先于 T2 回落**，而
  旧版角色编辑器会把编辑结果写进该快照 ⇒ 一个仍列着已删 skill（如 `combat-skill-configuration`）的
  存量快照会让会话 fail-closed 打不开 —— 与 T2/T3 同属「用户数据里残留对已删随包资产的引用」。
  **T4（prompt fragment 读失败跳过）也已落地**（对抗审计发现原判断有误）：`readRoleRelativeFile`
  抛 **ENOENT** 时跳过该条 + `log.warn`，路径逃逸 / 非法编码等真实错误仍上抛。**为什么它不能省**：
  `combat-development` 的内置快照携带 5 条 `promptFragments`（`prompts/combat-*.md`，已随包删除），
  快照优先于 T2 且按「内置行」解析 ⇒ fragment 根仍是 `resources/meka/roles/` ⇒ ENOENT ⇒ 该类项目
  **新会话建不出、存量会话也打不开**。原理由「唯一声明 fragment 的角色已随包删除 ⇒ 没有触发路径」
  只考虑了随包角色行，**漏了用户项目文件里的快照**，故该判断作废。
  **只有 T5（合成默认项目配置）没有落地**，这是有意的：`saga2/project.json` 继续随包 ⇒ 项目配置
  缺失不触发，且合成默认项目配置属「动机制」。引用本批容错层时写 **T1 + T2 + T3 + T4**。

  四项的共同判据：**只容忍「用户数据里对已删随包资产的引用」，不容忍真实配置错误**。机制
  （解析顺序、fail-closed 口径、退役过滤闸门、快照优先级）一律未动 —— 这是内容移除的必要配套，
  不是机制改动。

- **升级后用户会看到什么**：**存量战斗角色会话**（`meka_roles` 里的 `combat-development` 行仍在，
  `sessions.meka_role_id` 仍指向它）打开时，角色 manifest 由 **T2 回落到该项目的共享默认角色**
  （`saga2-default-role`）⇒ 注入形态退化为「**默认角色 prompt + 平台基线（`mcp-router` +
  `platform-capabilities`）+ order 65 的项目参考清单（作用范围 + 绝对路径 + 描述）**」：
  不再有战斗段、不再有 `[SAGA2_PROJECT_PATHS]`、不再有 workflow 门禁与两个战斗工具。
  会话**能正常打开、能继续跑**，但**业务契约与战斗流程约束整体消失**——这正是「删内容」的预期结果。
  面板上该角色行仍可见（内置行不可删），点开显示的是回落后的默认角色清单（无报错）；
  `scripts/meka-session-smoke.mjs` 的战斗角色分支因此会自报「未找到角色清单」（见「待办」第 1 条）。
  **新会话完全不受影响**：默认选中的是共享默认角色，角色机制与面板行为未变。

- **不可逆点（必须写清楚的只有一条）**：**DB 侧零不可逆点** —— 没有 migration、没有删除或降级任何行、
  没有改 schema，因此不存在「因为本批而永久丢失的实现数据」。**唯一对用户可见且不可逆的面是注入的
  system prompt 前缀**：段集合 10 → 3、随包正文清空、默认角色 prompt 变短 ⇒ **每个项目的 system
  前缀都变了**，且**旧前缀无法恢复**（承载它的随包文件已从仓内删除，只存在于 Git 历史）。
  按 `maker-core-and-agent-behavior.md` §4 这属需要 owner 确认的改动：**本次是维护者的直接指示**
  （授权本次交付），**没有书面签名**；**缓存率影响未实测**。

- **验证现状（2026-09-29 交付收口时的最终如实登记）**：上面那段「零门禁 + 必然红」记录的是**写作时**
  的状态。**收口时已全部实跑并通过**：`pnpm --filter desktop run typecheck`（exit 0）、
  `pnpm test:unit:related`（desktop 3144 文件 / 44834 例通过；唯一失败是
  `background-task-output/__tests__/reader.test.ts` 的 `EPERM symlink`，Windows 符号链接权限、与本批无关）、
  `pnpm test:runner`（706 tests / 699 pass / 0 fail）、`check:i18n` / `check:i18n-glossary` /
  `check:brand-terminology` / `check:design-colors` / `check:design-inventory` / `check:dev-docs`
  （全部 exit 0）；`packages/lizi-mcps` 全量并发下的超时/`COMMAND_FAILED` **单独重跑 67 文件 / 904 例全过**。
  **测试侧残留已按白名单 §8.12 第 4 条逐条清理完毕**（三个战斗测试文件删除、其余按新契约重写），
  并新增 T1/T4 回归用例（走真实 `builtinRoles` 快照优先级，23 例全过）。
  **白名单实机清单也已实跑并通过**：`pnpm desktop:session-smoke` 在真实 Desktop dev 实例上给出
  **`SESSION_SMOKE PASSED — checks=11 pass=11 fail=0 unverified=0`**；其中 WL-11.5 真实回显
  `[MEKA_ROLE_CONTEXT]`、WL-11.6 实测 **`workflow键=不存在`** 且 `platformSkillsCount=1`、
  WL-11.17 实测 order 65 段只投地址不内联正文。T2/T3 亦取得运行期日志证据
  （`falling back to the project default role` / `bundled Meka role directory is missing`）。
  **仍未验证**：prompt 缓存率影响（`maker-core-and-agent-behavior.md` §4）。
  **本次实跑暴露的一条既定后果（不是缺陷）**：战斗写入门禁随 workflow 机制删除后，**存量 SAGA2 会话
  不再受原写入门禁约束**，现以「默认角色 + 平台基线」运行；若要恢复写入约束，须由 SAGA2 侧经角色/插件
  重新表达。另：实跑还定位并修好了一个**与本批无关的存量脚本缺陷** ——
  `scripts/meka-session-smoke.mjs` 原先无条件假定侧栏有「正式流程 / 普通对话」双子组头，而按维护者口径
  子组头只在项目配了正式工作流时出现（`saga2` 的 `formalWorkflowEnabled: false` 走扁平是预期行为）；
  脚本已改为运行时 DOM 探测布局并按该布局断言正确契约。

- **必须由别人完成的后续项（本批未做，逐条点明性质）**：
  1. **`scripts/meka-session-smoke.mjs` 的战斗角色分支（脚本不属本次文档/实现范围）**：脚本仍硬编码
     `COMBAT_ROLE_ID = 'combat-development'`（`:415`；其上方 `:409` 的注释还在引用已删除的
     `BUILTIN_MEKA_ROLES`）与退役左值表（`:422-429`）、`combatRoleOf()`（`:448-450`）、项目内置阵容
     期望（`:875-888`）、切换目标（`:901-903`）。`--role 战斗开发`（或任何落到该角色的分支）会因
     `declaredRoleSkills()`（`:573-586`）读不到
     `apps/desktop/resources/meka/roles/combat-development.json` 而 push「未找到角色清单」并 **FAIL**；
     同时「默认角色绝不带 workflow」这条断言会**假通过**（`config.workflow` 已不在运行期日志块里）。
     **待改**：把战斗角色分支按 `defaultRoleOf()` 重指到共享默认角色（或直接删掉战斗相关分支与
     `COMBAT_ROLE_ID` / `combatRoleOf` / 阵容期望里的战斗项），并把 workflow 断言改成
     「运行期配置里**不存在** workflow 字段」。**脚本改完并实跑之前，WL-11.1–11.8 不得记为通过。**
  2. **SAGA2 侧的正文重写（跨仓/跨项目，不是本仓的活）**：本批删掉的业务内容（战斗总控 Skill 正文、
     5 份角色 prompt 片段、9 份随包 `SKILL.md`、`roleDefaults.promptFramework`、
     `MEKA_DEFAULT_ROLE_PROMPT` 的 SAGA2 段）**没有搬迁到任何地方**（裁决是「彻底删除、不搬迁」）。
     若 SAGA2 仍需要这些契约，必须由 **SAGA2 项目侧**（`<project-root>/.meka/project.json` 的
     `roleDefaults` / `builtinRoles` 角色快照，或 Meka 插件 / Skill 渠道）重新表达；
     **Cindy 仓不再承载它们**，也不得为了让旧会话「看起来没变」把它们搬回随包资源。
  3. **交付前的白名单实跑**：按根 `AGENTS.md` 的硬性要求，推送 / 交付前必须**实际运行**并逐项走完
     [`../dev-rules/meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md)。
     本批在该清单里做的事：**退役 7 条并保留空号不复用**（WL-4.2.3 / WL-11.11 / WL-11.12 / WL-11.13 /
     WL-11.14 / WL-11.16 / WL-15）、**新增 WL-20（T2）/ WL-21（T3）**、并就地更正了
     WL-4.1.2 / 4.1.3 / 4.1.4 / 4.1.5 / 4.1.8 / 4.2.2 / 11.10 / 11.17 / 16 / 18 / 19 的锚点
     （`mekaCombatPrompts.ts` → `mekaPrompts.ts`；`meka-runtime-mcp.ts`、`register.ts`、
     `maker-host/index.ts`、`meka-projects/runtimeConfig.ts`、`shared/meka-projects.ts`、
     `localDb/ipc/mekaRoles.ts` 的行号按符号名重新核对后的当前值）；**明确没有退役 WL-8**
     （其 provenance / 渠道账本机制与全部锚点逐条实测仍在）。
  4. **测试侧残留清理**（同上「验证现状」与白名单 §8.12 第 4 条的 7 条清单）。
  5. **同一交付内还需同步的事实文档（不是本次文档同步的范围，由其他 worker 负责；此处只登记以免漏项）**：
     `docs/dev-rules/meka-injection-layer.md`（段序表 10 → 3、形态 C 退役、§7 有意差异）、
     `docs/product-rules/meka-skills.md`（默认角色 / 技能包契约去 SAGA2 化）、
     `docs/product-rules/meka-capability-layers.md`、`docs/dev-rules/maker-core-and-agent-behavior.md` §4.1
     （system prompt 改动 + 缓存率未实测）、`docs/dev-rules/pi-harness.md`（战斗 argv 代价那条）、
     `docs/dev-rules/orca-team-architecture.md`（worker 只读裁决的判据已换键）。
     **本次交付只改了两份文档：白名单清单与本条总账。**

- **本批登记的两处「有意保留」（都不是回归）**：
  1. `packages/lizi-mcps/src/xdt-helper/start_team.ts` 的 workflow 判据改成**平台中立键**
     `mekaLockWorkerPermissionMode`（常量 `:53`、读键门 `:95-98`）：语义仍是「Host 声明的只读工作流
     下，worker 永不因用户偏好拿到 Full access」，**当前仓内没有任何写入方**——这是**预期**状态
     （外部宿主策略 / 项目角色配置可写该键），不是死代码。
  2. `maker-ipc/orcaSessionStartOptions.ts` 的 `reportDelivery` 由「workflow 条件」变成**恒
     `'explicit-bridge'`**（`:124`）：workflow 删除后条件真分支不可达，因此与原「假分支」行为等价；
     登记为 workflow 机制删除的**必然结果**，不是另一次行为变更。

- **一句话结论**：本批把「随包随附的战斗业务内容」彻底清空（机制不动、DB 不动），代价是**注入内容
  缩到平台基线**、存量战斗角色会话降级到共享默认角色；**DB 零不可逆、system 前缀改动不可逆**。

### 11.33 随包 SAGA2 元数据出厂基线重核（2026-09-29，同一交付内追加）

**背景**：维护者指出「发现元数据，项目可能增加了很多新的技能，要对搜集到的 skill、已有的 skill
重新检查、标记、更新描述」，裁决为**只更新随包出厂基线，不碰本机 override**、**66 条逐条重核**。

**改了什么**：`apps/desktop/resources/meka/projects/saga2/project.json` 的 `metadata[]` 由 **54 条扩到
66 条**（+12 条此前未随包的新 skill），并把全部 66 条的 `displayName` / `description` /
`disciplines` / `domains` / `notes` 依据**磁盘现行文件**逐条重写。

| 维度 | 改动前 | 改动后 |
|---|---|---|
| 条目数 | 54（agents-md 7 + skill 47） | **66**（agents-md 7 + skill 59） |
| 机械字段来源 | 旧扫描快照，**28/54 的 `contentFingerprint` 已与磁盘不符** | 真实扫描器产物的当前值，**66/66 与磁盘 `sha256` 一致** |
| `description` 长度 min/avg/max | 33 / 103 / **405**（11 条 >300 会被运行期截断） | 115 / 166 / **237**（**0 条超限**） |
| 含换行 / 竖线 / 反引号的描述 | 3 条 | **0 条** |
| `displayName` | 54/54 | 66/66（12 条新增全部补齐） |
| `enabled:false` | 5 条 | **5 条不变**（重扫保留语义，未被翻回 true） |
| `notes` | 5 条（其中 2 条与磁盘事实不符） | 36 条（含对 2 条失真 notes 的字节级更正） |
| `basic.path` | token `saga2` | **token `saga2` 不变**（不得写成绝对路径） |
| `roleDefaults.projectMetadataSelection` | 4 条 | **逐字不变** |
| `roleDefaults.mcp` | `[project-agent]` | **清空**（2026-09-29 紧随其后的小提交；它是 `mcp-router` 的冗余别名，见 §6.28 就地更正与 `meka-capability-layers.md` §3） |

**为什么必须做**：`description` 是 order-65 段注入给模型的「用途」文本，属**随包注入内容**；旧基线的
28 条指纹失效意味着「内容已变但描述还是旧的」，11 条超 300 字意味着注入时被截断成死文本。

**这次重核**同时按维护者「如果是事实失真，应该调整为正确的方式」的口径修正了若干**文件正文自身失真**
被基线照抄的问题，并用实测证据裁定了 Unity 编辑器通道的口径：**项目编辑器通道（当前入口为 Unity 官方
CLI）是主路径**；`editor-unity-mcp` 所述的 `unity-editor` MCP **服务未监听、工程未装 MCP 包、所述
`SkillTimelineBridge.cs` 桥接文件不存在**，属不可用的遗留候选路径 —— 其基线描述已据此改写，
`saga2_unity/AGENTS.md` 行也一并按项目编辑器通道口径修正（**该 AGENTS.md 文件正文仍残留旧口径，
属 SAGA2 侧内容，未在本仓修改**）。

**顺带查清的一条事实（`project-agent`）**：维护者问「MCP 中的 `project-agent` 是什么，为什么固定存在」。
结论：它是 **同一个 `mcp_router` server 的别名 provider id**，不是独立 MCP server ——
`meka-runtime-mcp.ts:16` 的 `ROUTER_PROVIDER_IDS = new Set(['mcp-router','project-agent'])` 让两者命中
同一个 provider（该文件只构造 `mcp_router` / `meka_design` / inline 三个 server，工具面 11 个完全相同），
`mcpRegistration.test.ts:117-121` 把该别名写成契约。它**不在平台强制基线里**
（`MEKA_PLATFORM_MCP` 只有 `mcp-router`），而是来自**项目 manifest 的 `roleDefaults.mcp`**（被
`useProjectDefaults: true` 的共享默认角色吸收）；因为 `mergePlatformMcp` 的去重键是
`providerId === 'mcp-router'`、认不出别名，所以 `mcp-router` 与 `project-agent` 会同时留在解析结果里，
看起来像「固定项」。**该 id 必须作为兼容别名保留**：存量用户项目/角色仍在声明它，从
`ROUTER_PROVIDER_IDS` 删除会让 `prepareMekaRuntimeMcp` 抛 `unknown Meka MCP provider` ⇒
`INVALID_PARAMS` ⇒ 那些项目的新会话全部打不开。
**待维护者裁决的产品口径问题**：`docs/product-rules/meka-capability-layers.md:82-83` 与
`docs/product-rules/meka-skills.md:765-768` 把 `project-agent` 描述成**独立的业务层能力**（区别于平台层
`mcp-router`），但实现里两者同源、同 server、同工具面 —— 该分层意图**没有落到实现上**。二选一：
承认现状并改文档，或保留意图并为 `project-agent` 实现差异化工具面（新功能）。**本次未改这两份文档。**

**本机 override 未被触碰**：`C:\Workspace\saga2\saga2_project\.meka\project.json`（66 条，由应用
「发现元数据」链路于 2026-09-29 14:52 写出）**属用户数据**，本次只读、未修改。注意其存在会**整体遮蔽**
随包基线（metadata 数组不合并），因此**改随包文件对本机不产生运行时效果** —— 想让本机也更新，
须在面板逐条编辑后保存（重扫保留 `description`/`displayName`/`notes`/`enabled`）。

**仍待 SAGA2 侧自行处理的内容缺陷（本仓只报告，不改别人的工作区）**：`saga2_design/CLAUDE.md` 与
`AGENTS.md` 已不同步（2397 B vs 5259 B）；`script-game-play-capture` 技能正文仍写 `Play/Capture`
与 `CaptureManager`，实机目录与类名已是 `Play/Mimoo` 与 `MimooManager`；`artist-Environment` /
`artist-UI` / `artist-FX` / `artist-Model` / `artist-shader` / `script-game-play-build` 的目录清单与磁盘
不符（含引用了不存在的 `Assets/Art/UIDesign`）；`Play/Bubble` 玩法无任何技能覆盖；
`script-game-play-capture` 与 `script-game-ui` 的 `UICapture` 应为 `UIMimoo`。

- **一句话结论（本条）**：随包出厂基线与真实工作区重新对齐（54→66 条、指纹 66/66 一致、描述 0 条超限），
  **不改任何机制、不改任何运行期代码、不改用户数据**；`basic.path` 与 `roleDefaults` 逐字保留。

### 11.34 项目元数据与别名治理：从人工纪律改为机械守卫（2026-09-29）

**起因**：维护者追问「为什么看起来启用了全部，但个别又没启用」。查清后确认 `enabled: false` 是
`includeAllProjectMetadata`（`runtimeConfig.ts:164-175` 的 `if (item.enabled === false) continue`）
唯一盖不住的例外；而它被用来长期遮盖**真正的重复**，有三个已知失效模式：① 匹配键是
`${rootPath ?? ''}\0${sourcePath}\0${itemType}`，文件改名/移动即静默失效；② 只对 Cindy 生效 ——
Codex/Claude/Pi 原生读 `AGENTS.md`/`CLAUDE.md`/`SKILL.md`，不看我们的 manifest；
③ 它要么在随包基线（每包一份）要么在项目根 override（每机一份），两台机器可给出不同答案。

**同时查实两处机制事实**（此前无人登记）：
- **重名 skill 不会被拦，会被静默改名**：`normalizeDiscoveredSkillId`（`runtimeConfig.ts:204-226`）
  对同名 id 依次加 `-2`/`-3`。**维护者裁决：同名不同路径是合法的**（同一 skill 名在两个子项目
  可以是两个不同用途的实体）⇒ 这是**设计行为，不是缺陷**，不为此加跨目录同名检查。
- **`notes` 不注入 prompt**：全仓只有面板 IPC（`localDb/ipc/mekaProjectMetadata.ts:103`）、重扫保留
  （`metadataScanner.ts:42`）与可编辑字段表在读它，`runtimeConfig` 无任何读取方 ⇒ 它是记录
  「为什么禁用 + 权威副本在哪」的正确位置（面板可见、重扫保留、不花 token）。

**改了什么**（能力不变，只把纪律变成守卫）：

1. **新规范** `docs/product-rules/meka-project-metadata-governance.md`（并由根 `AGENTS.md` 索引）：
   区分「文件该不该存在」与「该不该注入」；`enabled:false` 的适用边界与三个失效模式；
   四类判据（指针 / 内容副本 / 无独立理由 / 别名触发入口）；硬规矩（别名只写 include、禁用必须
   留痕、权威条目描述标注关系、**同名不同路径合法**、描述 ≤300 且不含 `|`/反引号、
   `basic.path` 保持 token）。
2. **新增别名漂移检测**（`metadataScanner.ts:293`/`:309`/`:329`/`:420` + 测试 9 例）：扫描到
   `CLAUDE.md` 时与其**同目录** `AGENTS.md` 比对，既非逐字节相同、也非「内容仅 `@AGENTS.md` 一行」
   即告警，并给出三种处置建议。**纯检测**：不写任何 manifest 字段、不自动禁用/合并、失败不抛错、
   复用已读正文（零额外读）。已对**真实 SAGA2 工作区只读实跑**谓词：`saga2_design/CLAUDE.md`
   （2397 B vs 5259 B）**告警**、`世界观-worldbuilding/CLAUDE.md`（37755 B 逐字相同）与
   `saga2_unity/CLAUDE.md`（15 B include）**不告警** —— 恰好一个真阳性、零假阳性。
3. **新增随包基线不变量守卫**（`__tests__/saga2BundledBaseline.test.ts`，8 例）：严格 `JSON.parse`、
   头部身份、`basic.path` 非绝对、逐条字段完整性（含 `enabled` 必须 boolean、`rootPath` 必须缺省
   —— 绝对 `rootPath` 会让全量展开项被**静默跳过**）、键唯一、描述 ≤300 码点且不含
   `|`/反引号/换行、**禁用条目必须带 `notes`**、`projectMetadataSelection` 无悬空引用。
   已做变异咬合证明（指向坏副本 ⇒ 相应断言变红并点名条目）。
4. **随包基线自身遵守新规矩**：5 条 `enabled:false` 全部补齐 `notes`，写清「为什么禁用 + 权威副本
   在哪」；其中 `saga2-alias-skill` 标注为**待维护者复核**（它是 `$saga2` 转接触发入口，按治理文档
   §3 属「应当启用」的类别），`saga2_unity/.agents/skills/saga2-project-battle-designer` 标注为
   「应删除文件的旧版副本，`enabled:false` 只是过渡」。

**待 SAGA2 侧处理（本仓只报告，未改用户工作区一行）**：
- `saga2_design/CLAUDE.md` 落后于其 `AGENTS.md`，缺「三级复核边界」与「配置表普通生产单次授权例外」
  —— 按治理文档应收敛为 `@AGENTS.md` include；该目录未声明权威方向，而同仓 `世界观-worldbuilding/`
  声明「CLAUDE.md 为源」，若沿用则**领的是镜像、落后的是源**，需项目侧定夺。
- `世界观-worldbuilding/` 的 `CLAUDE.md` 与 `AGENTS.md` 各 37755 B **逐字相同**，靠人工同步 ⇒
  应改为单向 include。
- `saga2_unity/.agents/skills/saga2-project-battle-designer/SKILL.md` 是旧版副本（写死旧机绝对路径、
  所列 `Game/Battle` 下 `BattleRole*` 已不存在）⇒ 应删文件而非长期 `enabled:false`。
- 根因：`tool-skill-refresh` 只覆盖 `script-*`，`artist-*` / `editor-*` / `doc-*` 仍是「仅预留」
  ⇒ 这几族的正文与清单**最容易腐坏**，是上述漂移的结构性来源。

- **一句话结论（本条）**：**能力零变化**；把「靠人记」的四条元数据纪律（别名形态、禁用留痕、
  描述边界、基线身份）变成三道机械守卫 + 一份规范文档，并首次对真实工作区拿到了「一个真阳性、
  零假阳性」的别名漂移检测证据。

### 11.35 2026-10-08 第五轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、白名单四阶段实跑与
> 「未验证 + 原因」登记写在
> [`2026-10-08-origin-main-to-meka-main.md`](./2026-10-08-origin-main-to-meka-main.md)。

- **基线**：来源 `origin/main` = `c940ab1903e16f24b249a06857afb27632693237`（上游独有 **630**
  提交 / **2833** 文件 / `+230571 −118110`）；目标 `meka/main` 合并前 `20d1f27a9f`；
  merge-base `fd73bc91fd`（= 第四轮的上游端点）。Git 冲突 **93**（87 `UU` + 3 `AA` + 3 `UD`），
  按 **14 个并行任务包**按能力组解决。
- **本轮主导上游改动 = 内置 iOS 模拟器整体退役**（用户 2026-10-08 裁决「接纳」）：
  上游 `757d9797d5 refactor(plugins): 移除内置 iOS 模拟器并引导存量用户迁移 (#5412)`
  （**322 文件 / `+1865 −89863`**，93 个冲突里 35 个被它触及）删除
  `packages/ios-simulator-runtime/**`（整个 package）、`packages/lizi-mcps/src/ios-simulator/**`、
  `apps/desktop/src/main/mcp-integrations/ios-simulator*.ts`（含 `ios-simulator.ts` 7895 行）、
  `cindy-brain/{iosSimulatorSlot,iosSimulatorPluginGate}.ts`、`shared/iosSimulatorIpc.ts`、
  `apps/desktop/scripts/ci/lib.mjs`、`forge-ios-simulator-helper.ts`、
  `ios-simulator-release-gate{,.test}.mjs`、`.github/workflows/ios-simulator-compatibility.yml`
  与三份 `docs/ios-simulator-*.md`；同时**引入通用「功能退役」基础设施**
  （`shared/featureRetirements.ts`、`cindy-brain/featureRetirementStore.ts`、
  `features/plugin/RetiredFeatureDetail.tsx`、右栏 `retired-feature` 页签、
  `docs/product-rules/feature-retirements.md`）并给出存量用户迁移引导（替代插件 `Baguette`；
  退役 receipt 仍 approved，靠 `migrateLegacyApprovalsOnce` 自动补批准）。
  **连带效果**：第三轮登记的「`ios-simulator-runtime` 里一处 `listen(0)` 候选端口缺口」随包整体
  消失、不再是缺口（已在本文 §6.45 就地补注），同类候选由 4 处减为 3 处。
- **D4 顺移追加（数据库）**：已发布谱系 `0000..0122` **零改动**；上游本轮新增
  `0120..0123` 四条落为 Meka **`0123..0126`**
  （`0123_neat_war_machine`、`0124_plugin_task_requests`、`0125_auto_review_projections`、
  `0126_wonderful_oracle`）；**SQL 正文逐字节取上游**（`git hash-object` 四项与 `origin/main`
  原号完全一致）；snapshot = 上游同编号 snapshot + **Meka delta（15 项：`meka_projects` 8 列 +
  `meka_roles` 12 列含索引与外键 + `sessions` 10 列 / 2 索引 / 1 外键）**，`prevId` 链从 Meka
  `0122`（id 恰等于上游 `0119` 的 id）自然接上。**新增 companion script**
  `drizzle/scripts/0125_auto_review_projections.ts`（上游 `scripts/0122_auto_review_projections.ts`
  逐字节，只换文件名，建 4 个持久触发器）；三个硬编码上游原号路径的测试
  （`autoReviewProjection.test.ts`、`pluginReviewSnapshotFreshness.test.ts`、`tx.test.ts`）
  已改指向 `0125`。**实跑**：`validate-migrations.mjs` 6/6
  （seq `0000..0126`、127 snapshot、`drizzle-kit check` 无 drift、固定基线 80+23、
  canonical **123+44**）。**更正一条旧推断**：`_meta.columns`/`_meta.tables`/`_meta.schemas`
  在全部 127 份 snapshot 里**都是空对象**，Meka delta 从来没有也不需要有 `_meta` 条目。
- **结构审计与语义未退化**：见本期报告 §5；`pnpm audit:merge` 与
  `meka-whitelist-verification.md` 四阶段结论逐项登记在那里。
- **本轮新登记的 Meka 能力**：**WL-25**（Meka 项目首次派发 Worker 时**就地开团队** ——
  来自 `aa930890ab fix(meka): make MCPRouter projects directly usable`，上游同点是 `NOT_FOUND`；
  本轮把它与上游新增的授权 guard 链合成单一实现，两侧测试语义同时成立）。
  按白名单机制，清单外的差异**必须先登记才构成「需要保留的差异」**。
- **本轮更新的白名单锚点**：WL-2.1 / WL-2.2 随上游 `24551276ff`（#5472 侧栏导航改**偏好驱动
  注册表**）迁移 —— `mekaRow` 改为 splice 进 `orderedNavigationRows`；rail 态 Meka 图标改为
  `mekaEntry` prop 注入、位次规则变为「紧随自动任务之后」（旧口径「在 `GhostMainViewNavEntries`
  之后、插件 rail 入口之前」在 tile 顺序归用户偏好的新结构下不可表达）；
  **「伙伴图标 `Bot` 的实体存在」不变量仍在**，只是承载文件从 `SidebarTopNav.tsx` 变成共享的
  `sidebar/sidebarNavigationPrefs.ts`（`SIDEBAR_NAVIGATION_ITEM_ICONS.bots = Bot`）。
- **刻意偏离上游（已登记）**：
  1. `AGENTS.md` 与 `development-workflow.md` 继续保留 Meka 的提交前门禁口径
     （不采纳上游「提交前验证」放宽）—— 第四轮口径维持不变；
  2. `docs/dev-rules/plugin-security-and-authoring.md` 的 **Review 清单取 Meka 侧**：
     它是上游版本的**严格超集**（多出 Renderer 字段 id 不得当 Secret key／路径、
     保险库写失败不 emit 且成功后重新 assessment、以及 **6.5a 路径式 worker 的
     「操作前检查 → 原子操作 → 操作后复验 → identity-guarded cleanup」与 TOCTOU 边界**），
     不采纳上游对清单的篇幅收敛；
  3. `settings.ghosts.contents.slotIOSSimulator` 在五语里删除，但
     `taskMigration.defaultFolder` 作为**有意保留的孤儿 key** 留下（上游已删）——
     因为 `i18nBrandPlaceholder.test.ts:80` 断言它五语渲染含 `BRAND_NAME`；删 key 必须同批改该测试。
  4. 三个 `UD` 文件（`ios-simulator-release-gate{,.test}.mjs`、`ios-simulator-artifact.test.ts`）
     **接受删除**；`apps/desktop/package.json` 保留 Meka 的 `release:*` 家族（上游该文件只有
     `release:package`）。
- **跨端协议变化（登记，非本仓自行修改）**：上游本轮改了 `packages/device-link-protocol`
  （`NotifyPayload.sender?: NotifySender` 可选增补 + `NOTIFY_AVATAR_JPEG_MAX_LENGTH`，
  注释明示旧 relay 忽略该可选字段）、`packages/plugin-protocol/src/manifest.ts`
  （skill 槽改为投影到**账号隔离目录**而非共享 `~/.agents/skills`；新增可选 `mobile?` 与
  `agent.tasks?`；`iosSimulator` 标记为仅用于退役识别）与 `packages/slack-hook-protocol`
  （仅注释）。三者均为**可选增补 / 注释 / 兼容标记**，本仓按既定接纳策略原样接受，
  未新增本仓自有的 wire 变更。
- **未完成 / 未验证（不得宣告收敛）**：全部本地门禁与 `pnpm audit:merge` 的实跑结果、
  以及 `meka-whitelist-verification.md` 的阶段 C 实机项（WL-1.2/1.3 需真实 MCPRouter 账号、
  WL-4 端到端需 MCPRouter 实例 + Gateway key、Light/Dark 目检等）逐项登记在本期报告 §5/§7；
  另登记两项**存量缺口**（`sessionsRestoreIfArchived.test.ts` 的 `ExpectedIdentity.workspaceKind`
  联合不含 `'meka'`；`MekaDevInstallReview.tsx` 与 `permissionItemIcon()` 的图标映射分叉）与
  一项**存量文档失真**（`plugin-security-and-authoring.md` 里已不存在的 `errandPrefsStore.ts`）。
- **冻结态一次性门禁实跑（本轮交付证据）**：绿 = `test:runner`、`check:design-inventory`、
  `check:design-colors`、`check:endpoints`、`check:i18n`、`check:brand-terminology`、
  `check:i18n-glossary`、`ci:scheduler-guard`、`mobile test:scope`、`desktop db:validate`、
  **`test:unit`（全量，desktop unit 529s PASS / mobile unit 127s PASS / 各 package 全绿）**、
  `test:device-link`、`desktop typecheck`、`mobile typecheck`；
  红 = `test:db`（1 条 **Windows 预算性超时**）与 `test:git-integration`（5 条，全是
  **Windows 平台能力/超时**，相关生产代码与上游**逐字节一致**）。逐条取证见本期报告 §5.2.3/§5.2.5。
- **本轮上游新守卫打红、已在交付内修掉的 6 个测试文件**（其中 5 个在合并前的 `meka/main` 上
  **根本不存在**）：`orcaLifecycleService`（合并语法破坏 + 两侧实参形状）、
  `deepLinkWindowsRegistration`（硬编码上游品牌名 `Cindy` ⇒ 改走 `BRAND_IDENTITY.displayName`）、
  `authCredentialLoginRecovery`（源码切片 harness 缺 Meka 新增的 `authRealmForEdition` ⇒
  按源码切片补进前言）、`remoteAgentSetModelWiring`（源码文本断言锚点随 Meka 的
  `bootstrapSessionOnce` 改名迁移）、`dialogScrimDismissal` + `modalSurfaceContract`
  （**10 个 Meka 弹窗**迁移到共享 `.modal-scrim` / `.modal-panel` + 补无条件
  `onPointerDownOutside`；**0 条例外登记**，两个守卫测试文件逐字节未改）。
  另有主代理自查修掉的 `messagesWriteReadback`（两侧各插一个 `tx:` + `CREATE TABLE` 重复列）
  与 `orcaWorkerCreationService`（fixture 缺 Meka 必填 `mekaProjectId`）。
- **本轮新增的白名单条目**：**WL-5.7**「历史 userData 目录**不按区域闸门**」——
  上游 `a5467dc0c1` 起的 `legacyUserDataDirNamesByRegion`（`global: []`）与它的新守卫
  `does not implicitly adopt China-edition legacy state in the Global edition`
  撞上本仓 **WL-6.1 已登记的兼容红线**（`legacyUserDataDirNames = ['xdmaker-meka','xdt-maker']`
  平铺、cn/global 取同一组）。按白名单口径**保留本仓行为**，把上游该用例改为显式锁定本仓语义
  （用例名 `scans the same Meka legacy Codex HOME in the Global edition as in the CN edition`），
  **不静默删除上游用例**；裁决入口写在 WL-5.7。
- **阶段 C 实机（本轮实跑）**：`pnpm restart:desktop:remote`（区域 global、隔离沙盒 userData
  `CindyMeka-dev2-dev`）→ `pnpm desktop:ui-smoke` **13 PASS / 2 FAIL / 0 UNVERIFIED**；
  `pnpm desktop:session-smoke` **11 PASS / 0 FAIL**（首轮 WL-11.17「未能发送探针」属操作抖动，
  重跑全绿，含「段命中：条目 4 条、格式行在场、无 `#` 标题行」实证）。
  ui-smoke 的 2 条 FAIL 是 **WL-1.2 / WL-1.3 的「配置」needle**：CDP 实证该沙盒的 MCPRouter
  **已连接**（卡片文案 `已连接 | 断开 | https://mcpr.meka.pawdy.fun | 账号：zhouwenkang`，
  面板按钮 `["选择目录","断开","断开"]`），按产品设计此时按钮是「断开」而非「配置」⇒
  **检查前提（未连接态）在当前沙盒不成立**，不是能力回归；未在沙盒里断开用户真实 MCPRouter
  凭证去造前提（避免改动用户数据）。旁证比原检查更强：四卡齐全且 MCPRouter 卡片显示
  已连接、**46 个 MekaDesign 工具 + 15 个系统工具 + 2 个远程模板实例**（`zhouwenkang/saga2-server`、
  `zhouwenkang/muffin-server`）。建议（存量工具缺口，本轮不改）把这两条检查扩成
  「已连接→断言『断开』／未连接→断言『配置』且能开对话框」双态覆盖。
- **待放行批准**：本轮的插件基座改动（`main/cindy-brain/**`、`main/plugin-market/**`、
  `shared/ghost.ts`、`features/plugin/**`）命中
  `plugin-security-and-authoring.md` 的白名单确认门 ⇒ 需放行人明确 Approve 才能合并/推送；
  存量插件兼容红线核对结论为「无需重装、无需重新确认、无需重新配置」。
- **仍需维护者裁决**（本轮新增两项）：① WL-5.7 的区域闸门口径（Global 是否该读 `xdt-maker`）；
  ② WL-1.2/WL-1.3 的 smoke 检查是否按「双态覆盖」改造（改造前这两条只能登记为「未验证 + 前提不成立」）。

### 11.36 2026-10-16 第六轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、白名单四阶段实跑与
> 「未验证 + 原因」登记写在
> [`2026-10-16-origin-main-to-meka-main.md`](./2026-10-16-origin-main-to-meka-main.md)。

- **基线**：来源 `origin/main` = `53b2c99854ddea4ead1868e3477e830f66f20800`（上游独有 **184**
  提交 / **3629** 文件 / `+417302 −31007`）；目标 `meka/main` 合并前 `4fa3b253d6`；
  merge-base `c940ab1903`（= 第五轮的上游端点）。Git 冲突 **80**（76 `UU` + 3 `AA` + 1 `UD`），
  按 **8 个并行任务包** + 主代理直接处理两组（身份/构建、治理文档与生成物）解决。
- **本轮主导上游改动**：`93f1393143 feat(plugins): 按 namespace 识别并隔离插件实例 (#5753)`
  （插件基座最大一笔，`GhostManager.ts` +1134 行，并**删除** Filo Google 自动搬账与构建期
  OAuth client 注入）、`2ce5ab565e`（伙伴并入侧栏第一层，侧栏第二次重构）、
  `24320dc07e`（标准交互视图）、供应商分享/供应商组三笔
  （`ae54765a32` / `4f26df40fa` / `2c1d7e54c4`）、`58761bbac0`（安装包裁剪与运行依赖去重，
  `forge.config.ts` 新增 `prunePackagedRuntime` / `forge-runtime-deps`）、`f2f5ba54ed`（Linux 托盘）、
  Orca 供应商切换一组（`5f89c8c711` / `d7ac0545f5` / `3c2af7b5e5` / `8b7e52204c` / `158122c02e`）、
  `68d62d3d9f`（**Cindy Make 产品面整体关闭**，`CINDY_MAKE_ENABLED = false`）。
- **D4 顺移追加（数据库）**：已发布谱系 `0000..0126` **零改动**（`0124`/`0125`/`0126` 三份 snapshot
  实测 `HEAD = worktree = index`）；上游本轮新增 `0124..0128` 五条落为 Meka **`0127..0131`**
  （`0127_funny_glorian`、`0128_magical_night_thrasher`、`0129_melodic_toxin`、
  `0130_bot_group_task_posts`、`0131_demonic_odin`），2 条 companion 落为
  `scripts/0127/0128`；7 个文件 `git hash-object` 与上游原号 **逐字节同一**；新 snapshot =
  上游同内容 snapshot + **Meka delta（每份恰 15 项）**，`prevId` 链从 Meka `0126` 的
  `d06b22f6-…` 自然接上；`meta/_journal.json` 127 → **132 条**（idx `0..131` 连续无重复）。
  **6 处硬编码上游原号的测试 + 3 份文档引用同批 +3 顺移**（不改则 `drizzle-split.spike` 的
  按文件名派发会**静默不建** `orca_remote_opens` 与 `orca_workers` 列）。
  **实跑**：`db:validate` **6/6**（132 sql、seq `0000..0131`、journal↔sql↔snapshot 对齐、
  `drizzle-kit check` 无 drift、47 companion 全 CommonJS、固定基线 80+23、
  canonical 冻结 **127 SQL + 45 runtime script**）。
- **结构审计与语义未退化**：`pnpm audit:merge` = **blockers 0 / dropped 0 / review 12 / generated 18，
  verdict PASS**（4 条 DROPPED 全部逐条书面确认后用 `--allow` 记账：3 条属 WL-26 的刻意移除面、
  1 条属插件实例身份的跨包契约把 Meka 的 `resolveGhostId` 别名从 deps 迁到调用侧）；
  12 条 REVIEW 逐条确认（5 条 SQL + 2 条 companion 的顺移逐字节一致、3 条 Meka snapshot `== ours`
  正确、`ghostVisibility.ts == theirs` 正确、2 条 mobile 生成物由生成器重写）。
  白名单四阶段结论见本期报告。
- **本轮**无新增** Meka 白名单条目；**更新的条目**：WL-2.1 / WL-2.2 / WL-2.5（锚点与注入结构随上游
  `2ce5ab565e` 重写为「非偏好槽位表 `SidebarNavigationSlot` + `renderRows` 三处共用」）、
  WL-4.1.6（**存量文档漂移就地更正**：cc-mgr pin 自第五轮起已是 `0.0.11`，清单/规则正文仍写 `0.0.10`）、
  WL-6.5（Agent 侧更新入口扩到三工具 + 品牌要求扩写到整条链路的主进程文案）、
  WL-26（本轮收口代码 + i18n 五语 + 文档三面，含反回归自检）。
- **刻意偏离上游（已登记）**：
  1. `AGENTS.md` 与 `development-workflow.md` 继续保留 Meka 的提交前门禁口径（第四轮裁决不变）；
  2. **WL-26 维持**：不启用客户端日志上报 —— 上游 `ac7be9f736 (#5970)` 新增的
     `main/logSupport.ts` + `renderer/components/log-support/**` 只保留「打开本地日志目录」面
     （`OpenLogsRow`），删除 `UploadLogsRow` / `UploadLogsActionRow` / `useManualLogUpload.ts`
     与启动面板上传行；`logSupport.*` 六键切分为保留三键、删除三个上传专用键；
     19 条 `settings.about.logUpload.*` 保持删除；
  3. 品牌：把上游本轮新写死的 **6 处主进程文案**改为 `${BRAND_NAME}`
     （`agentAppUpdateService.ts:170/:414/:462`、`updateService.ts:2726/:2734/:2774`）；
     另有 **34 条五语文案**（指应用自身）登记为**下一批品牌收敛**，本轮不动；
  4. `docs/dev-rules/plugin-security-and-authoring.md` 的 Review 清单继续取 Meka 侧（严格超集，
     第四/五轮口径不变）；
  5. `GhostPluginCard.test.tsx` 的版本行断言按上游改成正向断言（接受 `73b7cfc5a1` 的产品决定），
     但**两条「不得声称已是最新」的真实不变量原样保留**。
- **跨端协议变化（登记，非本仓自行修改）**：`packages/plugin-protocol` 接纳上游自身变更 ——
  namespace 投递（`internal/namespace.ts` 的 `parseOptionalNamespace`：**缺字段 = 旧协议**，
  不当作 root）、`usage.ts` 的 `PluginUsageAck`、`manifest.ts` 新增可选 `agent.hiddenTasks`
  （仅在 `tasks: true` 前提下生效）；`src/index.ts` 只多一条 `export * from './usage.js'`。
  本仓**未新增**任何 wire 字段；跨仓（MCPRouter / plugin-server）的对应部署由发布流程处理。
- **未完成 / 未验证（不得宣告收敛）**：WL-4 端到端 V1–V4（缺 MCPRouter 账号/实例/Gateway key）、
  WL-1.2/1.3 的 smoke 前提（沙盒已连接真实 MCPRouter）、Light/Dark 与五语**实机目检**、
  真机更新验收、移动端冷更实机 —— 逐项登记在本期报告 §6.1。
- **交付前置批准门（2026-10-16 已由维护者批准）**：① 插件基座白名单**放行人 Approve** = 已获批
  （`cindy-brain/**`、`plugin-market/**`、`mcp-integrations/ghost.ts`、`features/plugin/**`、
  `renderer/cindy-brain/**`、`packages/plugin-protocol/**`；存量兼容结论「无需重装/重新确认/重新配置」，
  唯一用户可见影响 = 极老 Google 集成账号需手动重新授权一次）；② **移动端冷更门** = 已确认接受
  （`apps/mobile` 改动含指纹输入：`app.json`、`modules/**` 原生源码与 gradle/podspec、
  `plugins/with-android-release-optimization.js`；实测指纹 `ios=4b20dcf9…` / `android=f203410a…`，
  全部来自上游）。**提交范围**：维护者选择「提交但不推送」⇒ 交付 `git commit -s` 的 merge commit，
  `push meka/main` 与 `client-ci` 验证另行授权。
- **待裁决（本轮按接纳策略先行落地，均列出回退点）**：① MCPRouter 远程目标的**路径型附件缺口**
  （上游钉了整文件断言，未做等价替代，三选一见报告 §6.3 第 1 条）；② **Cindy Make 整体关闭**
  （回退点是一行 `CINDY_MAKE_ENABLED`）；③ 快问快答选型改为「插件详情模型 > 身份卡 > 系统链」
  （代码已随自动合并采用）；④ 极老 Google 集成账号不再自动搬账（需手动重新授权一次，
  插件本体与凭证不受影响）；⑤ WL-5.7 区域闸门（第五轮遗留）；⑥ 34 条品牌收敛批次。
- **存量缺口（非本轮引入，未擅自扩大范围）**：`workerSessionId` 无读取方、
  `sessionsRestoreIfArchived` 的 `workspaceKind` 联合不含 `'meka'`、`MekaDevInstallReview`
  图标映射分叉、`errandPrefsStore.ts` 文档失真、`meka-session-smoke.mjs` 战斗角色硬编码、
  `maker-host/index.ts:3303 canUseRemote` 未登记进旁路清单、三处未使用 import、
  `agentProcessPriority.test.ts:222` 注释仍写 `CindyGlobal` —— 逐条见报告 §6.4。
### 11.37 2026-11-06 第七轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、验证实跑与「未验证 + 原因」登记写在
> [`2026-11-06-origin-main-to-meka-main.md`](./2026-11-06-origin-main-to-meka-main.md)。

- **基线**：来源 `origin/main` = `b69985e79b31b557acc1de1797b13ad64fe32a7a`（上游独有 **6417** 提交 /
  **9726** 文件，约 3 周）；目标 `meka/main` 合并前 `a0bf8d19ab`（本轮前真实增量 21 提交 / 64 文件）；
  merge-base `53b2c99854`（= 第六轮的上游端点）。Git 冲突 **169**（158 `UU` + 3 `AA` + 5 `DU` + 3 `UD`），
  按 9 个并行能力组 + 主代理（身份/构建、生成物）解决；并对「两侧同改的 36 个冲突候选面之外」的
  静默断连（0 冲突但被上游语义顶掉的文件）逐条扫描与修复。
- **本轮主导上游改动**：`0ece30efb4 feat(plugins): 统一能力授权与 local 开发安装`（插件基座最大一笔：
  移除名称/官方来源门禁、本地与 Forge 新装默认 `namespace:"local"`、`source:"gh-cli"` 按声明开放；
  并删除保留 ID 前缀的开发闸与共享层 `layoutWithGhostPanel`）、`abb83fa21c`（**插件停靠面板收束为右侧栏
  全局页签**，96 文件 `+1272 −5917`，本域唯一删除源）、上游 `0129`–`0147` 19 条 migration、
  `0f2fd465b7`（`cindy://plugins[/<ghostId>]` 深链）、i18n 扩语（`2b771422a2` / `378820a7fe` /
  `3019820b8f` / `986a748f22`，本仓实测 12 个 locale）、`36a333ac18`（内置智能通讯录退役，由通讯录插件承接）、
  伙伴/Orca 一组（`44ac8fccf3` / `f1ad8475e7` / `98767bbbe3` / `65e3f2f1e1` / `72c6890c18`）。
- **D4 顺移追加（数据库）**：已发布谱系 `0000`–`0131` **零改动**（3 个 `AA` snapshot 取 Meka 侧，实测与合并前
  `HEAD` 逐字节相同）；上游 `0129`–`0147` 落为 Meka **`0132`–`0150`**（+3，后缀不变），19 条 SQL 与
  **5 条 companion**（`scripts/0133/0137/0141/0143/0148`）逐字节取自上游；新 snapshot = 上游同内容 + 
  **Meka delta（每份恰 15 项：2 张整表 + sessions 10 列 + 2 索引 + 1 外键）**，剥 delta 后与上游逐字符相等，
  `prevId` 链从 Meka `0131` 接上；`meta/_journal.json` 132 → **151 条**（idx `0..150` 连续，既有段逐字节保留）。
  上游 `0139_bizarre_pet_avengers` 会重建三个 `hook_group_message_stats_*` 触发器，而这三个对象在 Meka 谱系里由
  **`0092` 的 companion 脚本**创建 ⇒ 真实回放与测试夹具必须按「`0089` + `0092` SQL + `0092` companion + `0139`」
  准备（不改已发布 migration）。**实跑**：`db:validate` **6/6**（151 sql、seq `0000..0150`、journal↔sql↔snapshot
  对齐、`drizzle-kit check` 无 drift、52 companion 全 CommonJS、canonical 冻结 **132 SQL + 47 script**）。
- **插件面板最终形态（第二阶段收敛定稿，取代旧三件套）**：`docked` = **上游右侧栏全局页签** `plugin-view`
  （`view:'panel'`，落边 = 页签组记忆 > `panel.position`；Meka 三插件声明 `left` ⇒ 聊天区左侧页签组）；
  `modal` = **Meka `GhostPanelModal`**（同页覆盖层，不是独立窗口、不是第三种页签）；`position:'tab'` **回上游
  `GhostPagePanelHost`**（取消旧 Modal 兜底）。「布局树停靠 pane + 面板独立窗口 + 气泡/恢复入口」整条链路
  **随上游删除**，`xdt:ghostPanelBubble:v1` 只作旧状态**只读**迁移源（命中实例记 `dismissed` ⇒ 升级后右栏不自动
  出现，但详情页状态行可发现）。三态优先级、`allowUserPresentationOverride`、关页签=`dismissed` / 关 Modal=仅隐藏
  的语义不变；`panel.systemButtons` 退化为**声明数据**（校验不变、无 UI 消费方）。**唯一新增拒绝点**：
  `position:'tab'` 声明 `allowUserPresentationOverride`（或 `minWidth`/`defaultFraction`/`systemButtons`）⇒ 拒装，
  影响面当前 **0 个**插件；存量已装插件无需重装/重确认/重配置。
- **本轮无新增 Meka 白名单条目**；**更新的条目**：WL-1.5（按上述最终形态重写，含新拒绝点与旧 bubble 键只读迁移）、
  WL-5.5（上游已删除 `userInfoSectionHover.test.ts`（`UD`）⇒ 门禁改指 `userInfoSectionMobileDownload.test.tsx` /
  `userInfoSectionUpdateFlame.test.tsx`，断言形态由源码扫描改为行为用例；并更正已随 WL-26 消失的「日志上报目标」
  消费面）、WL-26（**第二次收口**：不启用上报；`performance-trace` 保留本地录制/保存/查看并**去上传**
  （`upload` / `artifacts` / `restore` / `traceRedactionWorker` 与 `restore-performance-report.ts` 删除，
  `reportId.ts` 改本地 ID）；`log-upload` 上报模块删除、本地采集/脱敏/「打开日志目录」保留
  （`types` / `limits` 只留采集形状与上限）；**移动端漏面已清**：`apps/mobile/src/debug/diagnosticUpload.ts`
  与其测试删除，`git grep diagnosticUpload` 只应命中历史文档；补 `check:test-hygiene` 与
  `performance-trace` 验证锚点与反回归搜索清单）。
- **刻意偏离上游（已登记）**：
  1. `AGENTS.md` 与 `development-workflow.md` 继续保留 Meka 的提交前门禁口径（第四轮裁决不变）；
  2. **WL-26 维持**：不启用客户端日志上报 —— 上游本轮新增的 `logSupport` 上传行、`useManualLogUpload`、
     `main/log-upload` 上报三文件与 `performance-trace` 的上传接线全部移除/不接线，只保留本地面；
  3. **面板 Modal 保留**为停靠宿主的替代呈现（上游只有全局页签）；但**不保留**独立窗口/气泡/布局树 pane；
  4. `panel.position` 五值跟上游，**删除**「`right`→`left` 归一化」（声明 `right/top/bottom` 的旧包真的落该边）；
  5. `taskView` 协议接受、UI 层不主动开放（新增产品面另立裁决）；
  6. 冷启动端点清单取上游**可重试**流程（删除 Meka「失败即登出」早退），WL-5.6 运行期版别语义不变；
  7. 十二语中 de/es/fr/pt-BR/pt-PT 与文言为**占位**（英文/现代底本），登记为翻译债。
- **跨端协议变化（登记，非本仓自行修改）**：`packages/plugin-protocol` 接纳上游 `manifest.taskView`、
  `mainView.open|side|icon|multiple`、`readme`（+1937 行）等；`packages/device-link*`（自建 relay、LAN 直连、
  direct-first）与 `slack-hook-protocol` 亦为上游大改。本仓**未新增**任何 wire 字段（Meka 侧仅 4 文件加性改动，
  `mcpr-plugin-capability.ts` 保持加性）。**用户已于 2026-11-12 确认本次协议变更**；跨仓（MCPRouter / plugin-server）
  部署由发布流程协调。
- **未完成 / 未验证（不得宣告收敛）**：`pnpm test:unit` **已跑完但不是全绿**，剩余**仅两类环境项** ——
  ① **8 个 desktop 文件**因本机 **Windows symlink EPERM**（CI Linux 不受限）；② **`cindySubagentRunner` 1 例**
  Windows OS inventory 超时（环境）。原始失败中的 desktop 12 文件（`RemoteSkillsPage` **18/18** + 11 文件
  **190/190**）、mobile `mobileAndroidSimulator` **16/16**、maker-core `codex/index.test.ts` + `device-hosted-guest.test.ts`
  **1077/1077** 均已修复复跑（明细见本期报告 §4.6，**不得写成 PASS**）；真机更新、移动端冷更**实机**
  （批准门已过、本轮 mobile 全量复用上游）、Light/Dark 与十二语**人工目检**、WL-4 端到端 V1–V4
  （缺 MCPRouter 账号/实例/Gateway key）未验证 —— 逐项见本期报告 §4.2 / §6.1。
  （`audit:merge` PASS、desktop `typecheck` exit 0、`test:db` / `test:device-link` / `ui-smoke` / `session-smoke`、
  `test:runner` 781/770/0、`check:test-hygiene` 372 PASS、`check:settings-search` PASS、`check:design-inventory` exit 0、
  `gen:help-kb:check` PASS 均已实跑，不在此列。）
- **收口修复（2026-11-12，交付前最后一轮）**：① `NewMakerDraftRoute` 的 Meka 草稿**不再预建 provisional
  dialogue 会话**（WL-11.3 的真实根因：预建行让草稿先以非 meka 身份落库/落分组）；② `maker-ipc` 的
  `send_to_session` create 分支**完整保留 `'meka'` 绑定**（`workspace_kind` + project + role 缺一即降级为普通会话）；
  ③ `authColdStartRecovery.test.ts` 在 `manualLogin` 后**清 provider spy**（测试隔离；断言未弱化）；
  ④ `check:settings-search` 加 **`--merge-parent` 双父判据 + 33 条 Meka 定义**；⑤ `desktop:ui-smoke` 的
  MCPRouter/MekaDesign 检查改为**按连接状态分支**。逐条见本期报告 §4.5。
- **交付前置批准门（2026-11-12：三项均已获用户确认）**：① **插件基座白名单 Approve —— ✅ 已获用户批准
  （2026-11-12）**，批准时已特别知悉「gh-cli 权限扩大（上游删除『仅官方 cindy-github』拒绝面，改为按声明开放 +
  更新确认补偿）」与「Meka 新增 1 个 `panel` 拒绝点」；存量兼容结论「无需重装 / 重新确认权限 / 重新配置」
  （`RECEIPT_SCHEMA_VERSION=2`、指纹 `cindy-ghost-content-v2`、安装布局常量、已装读取路径均未变）。
  ② **移动端冷更确认门 —— ✅ 已获用户确认（2026-11-12）**：用户原话「cindy/meka 没有主观动过任何 mobile 内容，
  所以全部接纳上游即可（复用上游的 mobile）」⇒ 本轮 `apps/mobile` **全部复用上游、不做 Meka 分叉**
  （含 `app.json` / `modules/**` 原生源码与 gradle/podspec/expo-module.config.json / `plugins/**` 的
  **115 个指纹输入路径**），用户已接受「装新包才拿热更」的存量代价；**真机冷更实机与指纹前后值仍未做**。
  ③ **协议确认门 —— ✅ 已获用户确认（2026-11-12）**：`plugin-protocol` / `device-link*` /
  `slack-hook-protocol` 为上游变更（本仓未新增 wire 字段），确认后跨仓部署仍由发布流程协调。
- **生成物已重建（2026-11-06，不手改）**：`docs/design-rules/design-inventory.md`（63 surface、
  GENERATED 区块最新）、`docs/legal/notices/**` 与 `THIRD-PARTY-*`（19 个产物，复跑哈希一致）、
  `maker-ipc/helpKnowledge.generated.ts`（`gen:help-kb` 33 篇，`--check` PASS）。
- **收口追加（同日 / 2026-11-12 补记）**：**阶段 A `pnpm audit:merge` 已跑 PASS（有待确认项）** ——
  `blockers=0`、首跑 20 条 DROPPED 已消除（**18 条逐条 `--allow`**）后 `dropped=0`、`review=31`（19 条 drizzle SQL 顺移 +
  12 条 snapshot/其它，DB 组已逐字节确认）、`generated=34`（20 drizzle + 13 notices + lockfile），
  日志见 `_analysis/wp7-audit-index.log`、`wp7-audit-allow.log`；**最终门禁实跑**：
  `pnpm --filter desktop typecheck` **exit 0 / 0 error**（11:33 最终树）、`pnpm test:db` **exit 0**
  （788 例 / 777 pass / 0 fail，`PASS apps/desktop db (390.6s)`，含 `migrationReplay`）、
  `pnpm test:device-link` **10/10**、`pnpm desktop:ui-smoke` **PASS 15 checks = 13 pass / 0 fail / 2 unverified**
  （2 项为 MCPRouter/MekaDesign 已连接态下的「配置」对话框；脚本已按状态分支，不再误报 FAIL）、
  `pnpm desktop:session-smoke` **PASS 11/11**（WL-11.3 `workspace_kind=meka / project=saga2 /
  role=saga2-default-role`）、Phase 2 面板 CDP 实测（docked `modal=0` → 选「弹窗打开」`modal=1` 且 header=Meka P4 →
  切回 inherit `modal=0`）；`pnpm check:test-hygiene` **exit 0 / PASS 372 files**（本地基准改为当前分支
  `origin/<branch>`，可用 `--base` 显式指定；21 个 Meka 存量缺口按规则分类处置：就地豁免 2 文件 4 处、
  删除 1 处无效重置、19 文件 27 处 `sourceReads` 首轮登记，拒绝上调语义未动）；`pnpm test:runner`
  **781 例 / 770 pass / 0 fail / 11 skip**；`@cindy/maker-shared` 的 `lib` 修正为 ES2023 后
  `build`（`tsc --noEmit`）exit 0；`@jackwener/opencli/catalog` 已由 `packages/opencli-vendor` 的
  `exports` 提供并在 `packages/lizi-mcps/node_modules` 下 link（不是缺链）。`check:settings-search` **PASS**
  （`--merge-parent` 双父判据 + 33 条 Meka 定义）。
- **`test:unit` 收口（2026-11-12，结果不是全绿）**：desktop tier 原始 `Test Files 20 failed | 3978 passed |
  11 skipped (4009)`、`Tests 80 failed | 68567 passed | 194 skipped`（1078.1s）。**已修复复跑**：desktop
  12 文件（`RemoteSkillsPage` **18/18** —— 生产修复：`SkillhubMarketDetailView` 默认 `loadSkillFiles`/`readFile`
  改走 `SkillhubBrowseApi`（目标 Hub）、不再直连 `window.electronAPI.skillhub`；另 11 文件 **190/190**：
  `newMakerDraftSubmission`〔Meka 草稿三字段 + 真实 `messageToSend` 首条 pending 别名〕、dingtalk/wecom fixture
  改 Meka 谱系、`pluginMarketSurface`、`marketPluginInstallProgress`、`tabAvailability`、`textTierDiscipline`、
  `makerEventHotPathOrdering`、`packagedResourceDeclarations`、`built-in-skills`、`foreignSourceAdapters`）；
  mobile `mobileAndroidSimulator` **16/16**（Windows 参数断言改用解析后的 `pnpm.cmd` 路径）；
  maker-core `codex/index.test.ts`（Codex 断言改用恒在的 `features.goals:false`）+ `device-hosted-guest.test.ts`
  （mock 掉开发机 `~/.claude/agents` 泄漏）**1077/1077**（仅测试，无生产行为变化）。
  **剩余仅：8 个 desktop 文件本机 Windows symlink EPERM（CI Linux 不受限）+ `cindySubagentRunner` 1 例
  Windows OS inventory 超时（环境）**。逐条见本期报告 **§4.6**，**不得写成 PASS**。
- **存量缺口（非本轮引入，未擅自扩大范围）**：`workerSessionId` 死字段、`sessionsRestoreIfArchived` 的
  `workspaceKind` 联合不含 `'meka'`、`MekaDevInstallReview` 图标映射分叉、`errandPrefsStore.ts` 文档失真、
  `meka-session-smoke.mjs` 战斗角色硬编码、三个上游段头的 hover 规则内联副本 ——
  逐条见本期报告 §6.4。

### 11.38 2026-11-17 第八轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、验证实跑与「未验证 + 原因」登记写在
> [`2026-11-17-origin-main-to-meka-main.md`](./2026-11-17-origin-main-to-meka-main.md)。

- **基线**：来源 `origin/main` = `e8b5e2fd965c70c30959fca3f1b3449b299ae61a`（上游独有 **5047** 提交 /
  **8280** 文件 / `+972067 −201117`，约 11 天）；目标 `meka/main` 合并前 `74dd61d10f`（本轮前真实增量
  **212** 提交 / 1100 文件）；merge-base `b69985e79b`（= **第七轮登记的上游端点**，第三～七轮裁决继续有效）。
  Git 冲突 **139**（130 `UU` + 2 `AA` + 6 `DU` + 1 `UD`），按 9 个并行能力组解决（数据库谱系、插件基座/面板/市场、
  maker-ipc/Orca、maker-core/Pi/host、UI、身份/构建/更新/脚本、i18n、治理文档、WL-26 日志面）；
  另有 1 个未分组 `UD`（`botGroupTaskPostSnapshot.test.ts`）按上游接受删除。
- **本轮主导上游改动（非穷举）**：`maker-ipc/{modelRouteAdmission,sessionRuntimeSelectionApply,sessionOptionsReconciler}`、
  `mcp-integrations/{codexEnvironment,piEnvironment}.ts` 与 `serverApiClient.ts` 三处**工厂化重构**
  （模块级函数改为 `createXxx(ports)` + `*.desktop.ts` 适配器）、`crash-diagnosis`（纯本地崩溃诊断）、
  `maker-ipc/sessionHandoffIpc` + `mcp-integrations/sessionHandoffRemote`（跨端会话交接新链路）、
  `packages/agent-net-core`（可靠 UDP 协议层 + 预编译 wasm）、`startup-diagnostics`（启动尸检）、
  Orca auto-bridge 收敛为 `(lead, message, workerId, report?, reportClientId?)`、上游新增
  `0148`/`0149` 两条 migration、上游 `activity`/`extensions` 侧插件基座与市场继续演进。
- **D4 顺移追加（数据库）**：已发布谱系 `0000`–`0150` **零改动**（2 个 `AA` snapshot 取 Meka 侧，实测与合并前
  `HEAD` 逐字节相同）；上游 `0148_schedule_webhook_trigger` / `0149_damp_wind_dancer` 落为 Meka
  **`0151` / `0152`**（+3，与第三～七轮同一偏移；后缀不变），SQL 与 companion 逐字节取自上游
  （上游 `0149` 无 companion，未凭空补造）。偏移用 **blob 相等**证明（上游 `0145/0146/0147` ≡ Meka `0148/0149/0150`）。
  新 snapshot = 上游同内容 + **Meka delta（每份恰 15 项）**，变换用三重对照验证；`prevId` 链自然接上；
  `meta/_journal.json` 重建为 **153 条、idx `0..152` 连续无重复**（合并自动结果是 153 条但 idx 148/149 各重复一次的
  **无效中间态**）。对象碰撞核对：`schedules.webhook_trigger` / `schedule_runs.trigger_source` /
  `mcp_app_view_states` 在 Meka 已发布 schema 与历史 SQL/companion 中零命中，两条新 migration 全文无 `DROP`
  ⇒ 无需像第七轮 `0139` 那样给上游 SQL 打补丁。**实跑**：`db:validate` **6/6**（153 sql、seq `0000..0152`、
  journal↔sql↔snapshot 对齐、`drizzle-kit check` 无 drift、53 companion 全 CommonJS、canonical 冻结
  **151 SQL + 52 script**）；`migrationReplay` / `DbClient.inproc` 在 db tier 内实跑。
- **工厂化重构的 Meka 重挂（本轮最容易静默失效的一类）**：上游把「模块级单例」改成「工厂 + desktop 适配器」，
  Meka 的调用点按**适配器入口**重挂，不保留第二份实现 —— `meka-skills/api.ts` 改走
  `serverApiClient.desktop.js`；`mcp-environment` 的 Meka 测试改走 `codexEnvironment.desktop` /
  `piEnvironment.desktop`；`mcpr-codex-capability.ts` 改走 `codex-gateway-config.desktop.js`
  （`buildCodexGatewayBaseUrl()` 的 0 参形态只在该适配器上成立）。
- **上游搬家 ⇒ Meka 不变量跟着搬（范围外但必须改，已登记）**：`maker-ipc/modelRouteAdmission.ts` 与
  `sessionRuntimeSelectionApply.ts` 各补 `classifyRemoteSessionTransport(...) === 'ssh'`（WL-4 的
  「SSH-only 探针不得吃 `mcpr:`」若不搬会重新落 `SSH_EXEC_FAILED`）；`sessionOptionsReconciler.ts` 承接
  WL-3 归属身份守卫（`workspace_kind='meka'` + project + role 三键 + `extraDirs`）与 `requirePersistedSession`
  fail-closed；`localDb/ipc/createUserSession.ts`（上游新增）承接 Meka 会话创建校验与工作目录解析；
  `mcp-integrations/ghost.desktop.ts`（上游新增网关装配器）补 Meka 端口，否则 meka-unity / 开发目录映射在 Desktop 静默失效；
  `codexSpawnConfigCore.ts` / `localDb/sessionStorageAdapter.ts` / `mcp-integrations/codexEnvironment.ts` /
  `codexHttpBridge.ts` 各 1–6 行补回 Meka 语义（原生子代理硬关、`workspaceKind:'meka'`、module exports）。
- **WL-3.6 跨层身份契约的**两处**上游新联合缺 `'meka'`**（typecheck 抓到，非冲突面）：
  `shared/remoteSessionCreation.ts` 的 `RemoteSessionCreated.workspaceKind` 与
  `packages/lizi-mcps/src/xdt-helper/send_to_session.ts` 的回执 `workspaceKind` —— 不补则跨端创建/回执把 Meka 任务
  降级成 project/dialogue。已按 WL-3.6 补 `'meka'` 并注明理由。
- **WL-26（第三次核对，**新增两处边界**）**：① 上游新增的 `main/crash-diagnosis.ts` 是**纯本地**崩溃诊断
  （无网络、无上报目标），它只消费 `isFatalCrashReason` ⇒ `main/log-upload/crashTriggers.ts` 以**极窄形态**保留
  （**只含该函数**，补传三函数 `shouldBackfillForReportKind` / `crashAtFromMarker` / `selectBackfillGrouping`
  **禁止加回**），`bootstrap-electron.ts` 只接 `initCrashDiagnosisService()`、**不接** `initLogUploadService()` /
  `scheduleStartupBackfill()`；② 上游给上传编号加区域前缀（`formatUploadCode` / `isFormattedUploadCode`）并让
  清理识别前缀目录 —— **不接**：本地报告编号仍是 `generateTraceReportId()` 的无前缀形状，
  `performance-trace/{index,retention}.ts` 与 `performanceTrace.test.ts` 的上游前缀用例都不采纳（已写入 WL-26 与
  `performance-tracing.md` §3、`log-upload-and-redaction.md` §4.1）。上报面 5 个 preload API 继续不声明；
  采集/脱敏 9 模块保留（`redact.ts` 本轮 0 diff），上游新增 `device-link:*` 精确 scope 收下。
- **刻意偏离上游（已登记）**：① `AGENTS.md` 与 `development-workflow.md` 继续保留 Meka 的提交前门禁口径
  （第四轮裁决不变；上游同一时期放宽为「提交前验证」，本仓不采纳）；② **WL-26 维持**（见上）；
 ③ Meka 面板 Modal 保留为停靠宿主的替代呈现；④ `taskView` 协议接受、UI 不主动开放；
  ⑤ 冷启动端点清单取上游可重试流程（WL-5.6 运行期版别语义不变）；⑥ 十二语中 de/es/fr/pt-BR/pt-PT 与文言
  为**占位**（翻译债继续挂账，见下）；⑦ **删除 Meka 上一轮在 `scripts/desktop-whoami.mjs` 的一处偏离**
  （「跳过 crashpad 子进程」）—— 上游 `desktop whoami` 用例要求 crashpad 的 `--user-data-dir` 就是 profile 来源，
  尾部 `/prefetch:N` 由 `extractArgumentPath` 的边界正则剥掉；保留旧过滤会让 `userDataDir` 变 `null`（实跑见红）。
- **i18n**：desktop 12 语按「上游结构为宿主 + Meka 自有键按锚点回插」解决，**Meka 自有键 6868 leaves 零丢失**
  （`missing 0 / value-changed 0`）；采纳上游新增 2217~2255 leaves、删除 305/309 leaves；同 key 双侧改 18 条中
  16 条为品牌/任务通用文案（取上游新文案 + `Cindy`→`{{appName}}`，WL-3.7）。WL-26 面上 desktop 22 leaves +
  mobile 7 leaves **保持删除**（脚本加 deny 前缀防复活）。`i18n/glossary.json` 取上游宿主（225 条）。
  **实跑**：`check:i18n` **exit 0**（17662 key × 12 语一致，警告 7806 不阻断）、`check:i18n-glossary` **exit 0**
  （35 裁决 / 190 待讨论 / 无新增违规）、`check:brand-terminology` **exit 0**。
  **代价如实登记**：上游新增英文写法规则把 **12 处 Meka 自有存量文案**判为新增违规 ⇒ 3 处机器字面量登记
  `englishCopyExempt`、9 处按 `DESIGN.md` §11 修 en 源（弯引号 7 / 去 "Please" 1 / 去 "successfully" 1）。
- **生成物**：`docs/design-rules/design-inventory.md` 已用 `pnpm design:inventory` 重建（63 surface）；
  `maker-ipc/helpKnowledge.generated.ts` 已用 `gen:help-kb` 重建（33 篇）；`docs/legal/notices/**` 与 SBOM
  未重建 —— `licenses:generate` 在本机**跑不动**（缺 `cargo`，环境），其登记闸要求的两枚上游新二进制
  （`packages/agent-net-core/prebuilt/core.wasm` 本仓 Apache-2.0 构建、插件作者手册自带 OFL 字体）已补登记；
  产物同步性由 `third-party-notices.test.mjs` **14/14** 证明。
- **验证（实跑）**：`audit:merge` **PASS**（`blockers=0` / `dropped=0`（5 条逐条 `--allow`）/ `review=15` /
  `generated=17`）；desktop **两个 typecheck 分片均 exit 0**（main 6389 + renderer 4571 = 10481 文件）；
  `@cindy/maker-shared` / `@cindy/maker-core` / `cindy-tools` 的 `tsc --noEmit` 均 exit 0；
  `db:validate` **6/6**；`test:db`、`test:runner`、`desktop:ui-smoke`、`desktop:session-smoke`、
  `check:test-hygiene`、`check:dev-docs` 见本期报告 §3（逐条命令 + 结果）。
- **未验证 / 风险（不得读成通过）**：真机打包 / 真机更新 / 移动端冷更**实机**、Light/Dark 与十二语**人工目检**、
  WL-4 端到端 V1–V4（缺 MCPRouter 账号/实例/Gateway key）、`licenses:generate`（缺 cargo）—— 逐项见本期报告 §4。
- **存量缺口（非本轮引入，未擅自扩大范围）**：`maker-ipc/scheduledModelSelection.ts:211` 的
  `readSshCodexProviders` 仍缺 `classifyRemoteSessionTransport(...) === 'ssh'` 守卫（`HEAD` 同形，WL-4 §3 第 7 条
  应补但不在本轮 diff 内）；`packages/lizi-mcps/src/__tests__/sessionContext.test.ts` 用例名仍写 "21-tool"
  （断言 22、文档 22 均正确，属上一轮遗留文案漂移）；`deepLink.ts` 若干存量注释仍写 `cindy://`（两侧一致）。
- **收口修复（2026-11-17 交付前；全量与实机跑完后逐条修）**：① 上游把 `prepareCodexExtraSpawnConfig`
  收敛成 `createCodexSpawnConfig(ports)` 工厂 ⇒ Meka 的「原生子代理硬关」测试从**源码 AST 提取**
  改为**直接驱动工厂**（硬关/放行两侧 argv 与智能调配互为正反证据，5/5）；② 上游 `detailCache` 四处
  直接读 `window.electronAPI.pluginMarket.detail` ⇒ 新增 `marketApiRef` 让市场详情请求永远走**当前
  surface 的 API**（否则 Meka 前台请求被打回 Cindy 渠道，WL-9）；③ 新增的「随包资源声明」静态门禁
  把 Meka 个人版构建产物 `resources/personal-plugins` 与 `resources/personal-native.json` 判为未声明 ⇒
  按门禁既有契约登记进 `NON_EXTRA_RESOURCE_ROOTS`（每条写清理由与读点；它们不是 extraResource）；
  ④ `MarketPluginDetailView` 的 busy 态文案结构按上游 `opacity-0` 遮罩契约收成单一文案节点；
  ⑤ 上游把 `serverApiClient` / `codexEnvironment` / `piEnvironment` 工厂化后，Meka 调用点与 mock 全部
  改挂 `*.desktop.ts` 适配器；⑥ 上游新用例里的 `drizzle/0092_fixed_zeigeist.sql` 按「Meka 里哪条
  migration 建了 `media_invocations` 表」改指 `0092_sync_upstream_20260821.sql`（不是盲目顺移）；
  ⑦ `agent-island` 的本机深链断言改 `cindy-meka://`（跨设备 interop 链接仍是 `cindy://`，保持上游）；
  ⑧ 三处源码锚点（`bootstrapSessionOnce` / `createSessionWithRuntimePlugins` /
  `resolveSendToSessionCreateRoute`）改按符号名定位；⑨ 一处测试夹具补 `writable: true`；
  ⑩ `PerformanceTrace` / WL-26 的上游区域前缀编号**不接**（已在 WL-26 与两份文档登记）。
- **实机验收（2026-11-17，真跑）**：合并后代码在本机以 `pnpm restart:desktop:remote` 启动
  （`DESKTOP_DEV_VERDICT=ready`、`commit=96bda3761e`），`desktop:ui-smoke` **13 pass / 0 fail / 2 unverified**
  （WL-1.2/WL-1.3 因本机 MCPRouter/MekaDesign 已连接，入口被「断开」替代），
  `desktop:session-smoke` **11/11**（`workspace_kind=meka / saga2 / saga2-default-role / is_formal=0`，
  真实 Agent 回复「收到。」，`[MEKA_ROLE_CONTEXT]` 回显正确，`mcp=mcp-router,meka-design`、`skillsCount=51`）。
  `ui-smoke` 首跑 5 FAIL 全部是**脚本锚点随上游 UI 漂移**（lazy 分区缺等待、`button[role=switch]`
  实际是 `[role=switch]`、版本行正则写死 `meka/main@`、模型下拉首次展开只等 900ms）—— 按 DOM 事实修锚点后转绿，
  **断言口径未放宽**。

### 11.39 2026-11-20 Meka 助理会话身份改为持久化绑定 + 工作区路径隐式绑定

> 本条是**新条目**，不改写任何带日期的历史原句。规则正本
> [`docs/dev-rules/meka-assistant-session-binding.md`](../dev-rules/meka-assistant-session-binding.md)、
> 产品口径 [`docs/product-rules/meka-assistant-session.md`](../product-rules/meka-assistant-session.md)；
> 白名单落点 **WL-3.9**（新增）与 WL-3.6 / WL-12 / WL-3.1 / WL-3.5 / WL-3.8 / §8.2 第 1 条（更新）。

- **裁决（2026-11-20）**：Meka 助理会话的身份 = `sessions` 表的 `(meka_project_id, meka_role_id)`
  **成对绑定**；`workspace_kind` 降级为展示归类，新会话写普通 `'project'` / `'dialogue'`，
  旧 `'meka'` 行双读兼容。**存量普通会话不回填**（不按路径追溯绑定），`workspace_kind='meka'`
  旧行保持原样。
- **隐式路径绑定**：会话工作区根（`projectDir` 优先，其次 `workingDir`）规范化后**精确等于**
  已注册 Meka 项目路径时，创建时隐式绑定该项目**默认角色**（`mekaDefaultRoleId`）。子目录 /
  前缀 / `additionalPaths` / `meka-assistants/<日期>/<id>` 兜底目录不参与；`remoteHostId` /
  `agentDeviceId` 不解析；`configUnavailable` 的项目跳过；解析端口未安装或异常按「不绑定」
  兜底（`localDb` / Host 不直接依赖 Meka 设置）。生效缝：`localDb/sessionOpening.ts` 的
  `openSession`、`localDb/sessionStorageAdapter.ts` 的 `OwnerSessionStorage.create`、
  `im/shared/sessionRepo.ts` 的手工 INSERT / `switchSessionWorkingDir`、
  `localDb/ipc/sessions.ts` 的 `sessions:update`（未绑定会话移入 Meka 目录时补绑定；已有绑定
  拒绝改目录，避免半身份行）。解析实现 `meka-projects/workspaceBinding.ts` 的
  `resolveMekaWorkspaceBinding`，端口 `localDb/workspaceBindingResolver.ts`，组合根安装点
  `localDb/ipc/registerAll.ts` 的 `registerLocalDbIpc`。
- **显式创建与写入侧**：`localDb/ipc/createUserSession.ts` 把显式 Meka 创建归一成普通
  `workspace_kind` + `mekaProjectId` / `mekaRoleId` / `projectDir`（不再写第三态），正式流程
  仍只能从桌面显式创建；`localDb/mapper.ts` 的 `sessionCreateToRow` 把绑定与 kind 解耦并对
  半绑定直接抛错。身份判定唯一 helper：`apps/desktop/src/shared/mekaAssistantSession.ts` 的
  `hasMekaAssistantBinding` / `isMekaAssistantSession`。
- **对外可见性（2026-11-20 裁决，取代 §8.2 原「建议排除 Meka」）**：Meka 项目目录是**保留目录**，
  不提供「在该目录按普通任务运行」的逃生口；但对个人 IM、伙伴、手机与远程调用方，绑定会话
  **就是普通会话**——个人 IM 的 `/session` 与 `/ctr` 可以列出并接管，项目清单把 Meka 项目
  路径作为普通项目目录提供（`hook-control/projectCatalog.ts` 与
  `maker-ipc/botLinkedProjects.ts` 合并 `meka-projects/workspaceCatalog.ts` 的
  `listMekaProjectWorkspaceEntries`），**不新增跨端字段**。官方飞书仍不声明
  `session-picker-v1`（`hook-control/manager.ts` 的 `feishuProviderFeatures`），因此**没有**
  会话选择器；要正式支持需跨端协议改动，本轮不做。接管 / 冷启动的注入保真是前提：桌面
  `bootstrapSessionOnce`（新会话行尚未落库时先用创建侧解析端口按 `workingDir` 补绑定）、
  IM `im/shared/turnRunner.ts` 的 `wireSessionInternal` 与延迟 agent switch 冷重建、个人 IM
  卡片 `im/shared/cardActionHandler.ts` 的 `control:new`、官方 hook
  `hook-control/session-runner.ts` 的 `createMakerHookSessionRunner` 都调用**同一个**
  `applyMekaRuntimeConfig`（hook **新建任务轮**先用创建侧同一解析端口
  `resolveSessionWorkspaceBinding` 解析绑定，行随后由
  `maker.createSession → OwnerSessionStorage.create` 落库），IM / 官方 hook 的持久行数据源
  统一 `meka-injection/persistedBinding.ts` 的 `readPersistedMekaSessionBinding`（桌面
  `bootstrapSessionOnce` 仍内联同一段只读查询，行为等价）
  （见 `meka-injection-layer.md` §2）。`/new` 轮换在 `im.rotateSession` 同一个 INSERT 里
  继承上一行成对绑定，不在 Meka 保留目录里造普通任务。
- **跨切面收口**：resume / lazy 重建按绑定还原（`maker-ipc/sessionOptionsReconciler.ts`）；
  send_to_session 子任务继承成对绑定（`maker-ipc/register.ts`）；fork 仅继承成对绑定、kind
  按源行复制（`maker-orchestration/fork.ts`）；`.cshare` 按绑定导出 / 导入
  （`session-share/sessionShareExport.ts` / `sessionShareImport.ts`）；Orca Lead / Worker 与
  Meka worker target 按绑定判断（`maker-ipc/orcaWorkerCreationService.ts`、
  `maker-ipc/mekaWorkerTarget.ts`）；任务迁移遇到 Meka 助理会话显式拒绝
  （`task-migration/service.ts` 改用 `isMekaAssistantSession`）；侧栏隐藏项目不再把 Meka
  会话降级成对话（`renderer/features/cc-agent/lib/sidebarProjectVisibility.ts` 补绑定豁免）。
- **兼容与不迁移**：旧 `workspace_kind='meka'` 行（含 `meka_project_id IS NULL` 的历史 backfill
  形态，见 `apps/desktop/src/shared/meka-projects.ts` 的 `backfillSessions`）继续被识别，不写
  migration、不回填 role；`WorkspaceKind` 跨进程联合继续接受 `'meka'`（旧行 / 旧 tx 参数），
  但新写入不再产生该值；`send_to_session` 回执对模型 / 跨端仍投影
  `'project' | 'dialogue'`（不扩共享枚举）。
- **验证现状（交付时实跑）**：`pnpm --filter desktop run typecheck` **PASS**（2026-11-20 最终代码）；
  受影响测试用单次 Vitest 调用实跑 **PASS**（20 个本轮新增/修改测试文件 1209 passed / 3 skipped，
  外加 14 个受影响的既有套件 389 passed；覆盖 `sessionOpening`、`mekaRuntimeInjection`、
  `mapperMekaFormal`、`createUserSessionMekaBinding`、`workspaceBinding`、
  `mekaAssistantSession`、`im.rotateSession`、session-repo / turnRunner / session-runner /
  cardAction / session-share / fork / task-migration / sessionsUpdate / transport-manager /
  renderer Meka 分组等）；`pnpm check:dev-docs` **PASS**；`check:test-hygiene --base HEAD`
  **PASS**（裸命令因本机 `origin/meka/main` 基准落后于当前分支而报基线抬高，属环境基准问题，
  不是本 diff 引入）。**未跑**：完整 `pnpm test:unit:related`（本机把 desktop related 切成
  57 个串行 chunk，预估数小时，交付时中止；以受影响文件单次调用替代）与全量 `test:unit`；
  **未跑实机**（普通入口选 Meka 项目目录、个人 IM 列出并接管、重启后 IM / hook 冷启动注入、
  fork / `.cshare` / 协同保真均无实机证据）。
- **风险 / 未验证项**：① 官方 hook 新建任务首轮注入**已实现**（新建轮先经创建侧同一解析
  端口 `resolveSessionWorkspaceBinding` 解析绑定，再走同一个 `applyMekaRuntimeConfig`；
  行落库仍由 `maker.createSession → OwnerSessionStorage.create` 完成），与后续冷启动复用
  同一注入入口，但**未实机验证**；② 仍按 `workspaceKind === 'meka'` 判断的存量守卫
  （`hook-control/recentSessions.ts` 旧行跳过、`scheduler-host/storage.ts` 旧数据别名扫描）
  不会再命中新绑定会话——前者是有意的旧行兼容，后者是否误认领**未验证**；③ 路径匹配依赖
  `workingDirComparisonKey` 规范化，符号链接 realpath、跨电脑同名路径、P4 根变化后的旧会话
  未覆盖；④ 官方飞书正式支持仍需协议改动（本轮明确不做）。

### 11.40 2026-11-23 Orca Worker「did not persist as a Meka workspace」：身份只靠启动后补写的根因与创建 / 启动统一收口（row-first）

> 本条是**新条目**，不改写任何带日期的历史原句；§11.39 的结论仍然成立（身份 = 成对绑定），
> 本条修的是**写入时机**。规则正本
> [`docs/dev-rules/meka-assistant-session-binding.md`](../dev-rules/meka-assistant-session-binding.md)
> §2 / §3 与 [`docs/dev-rules/meka-injection-layer.md`](../dev-rules/meka-injection-layer.md) §1 / §2；
> 白名单落点 **WL-3.9** 的 2026-11-23 追加块。

- **现象（回归报告）**：Orca 创建 Worker 时 `create_worker` 失败并回滚 / 归档，报
  `Worker session <sessionId> did not persist as a Meka workspace`。触发面是**会走
  `bootstrapSession` + 启动后补绑定的 Worker 分支**：本机 Worker 与带 `remoteHostId` 的
  远端 Worker（SSH / MCPRouter）。普通本地 Meka 会话（桌面显式创建的行本来就带绑定）不受
  影响，因此最初看起来像「Worker 专属」问题。
- **根因链（按当前 `meka/main` 的 2026-11-20 实现逐环还原）**：
  1. §11.39 把身份改成成对绑定后，Worker 的 Lead 绑定只被塞进 `createOpts`
     （`orcaWorkerCreationService` 继承 `lead.mekaProjectId` / `lead.mekaRoleId`），而
     `sessions` 行的落库仍发生在 `maker.createSession → OwnerSessionStorage.create`。
  2. `OwnerSessionStorage.create` 收到的是 maker-core 的 `SessionMeta`，**它不携带显式
     Meka 绑定**（`packages/maker-core/src/maker.ts` 只传 `workspaceKind` / `projectDir` 等），
     所以 storage 只能按工作区路径推断身份。Worker 的实际工作目录是 Host 解析出来的目标
     （MCPRouter 实例目录 / SSH 远端目录 / P4 子目录 / 自动 worktree），通常**不是本机 Meka
     项目根**；带 `remoteHostId` 时路径推断更是被直接跳过 ⇒ 行落库时没有成对绑定。
  3. `bootstrapSessionOnce` 当时直接按 `createOpts` 里的绑定注入，并把这行留给启动后的
     `deps.persistMekaWorkerBinding` 补写；注入本身成功，所以运行期一度像 Meka 会话。
  4. `bootstrapSession` 返回后 `persistMekaWorkerBinding` 读回该行，用
     `hasMekaAssistantBinding` 判「有没有持久化为 Meka」，读到空抛
     `Worker session <id> did not persist as a Meka workspace`；创建服务随即
     `cleanupBootstrappedWorkerSession` 归档任务并返回 `INTERNAL`。
  5. **结构性根因**：身份有两条写入路径（创建缝 INSERT / 启动后 UPDATE），而显式身份在
     `SessionMeta` 这一层丢失 ⇒ 「先按 opts 运行、再补写行」的两段式在任何「工作区路径不是
     本机 Meka 项目根」的入口上都会失败。Orca Worker 只是最先被用户看到的那条。
     「另一台电脑执行」的远端 Worker 分支不经过这段补写，但它另有「协议无 Meka 字段、
     无身份传递」的缺口（见下方风险 1）。
- **修复（本批，row-first + 创建侧统一身份入口）**：
  - **唯一创建侧身份入口** `localDb/sessionIdentity.ts` 的 `resolveSessionIdentityForCreate`：
    显式成对绑定优先；半绑定直接抛错；`remoteHostId` 不做本机路径推断；`agentDeviceId`
    仍参与（工作区在本机）；旧 `kind='meka'` 命中路径时归一 `project`。
  - **启动前建行** `localDb/sessionProvisioning.ts` 的 `insertProvisionedSessionRow`：
    `bootstrapSessionOnce` 在 Agent 启动前把解析出的身份随 `sessions` 行**一次 INSERT** 落库
    （`onConflictDoNothing` 幂等），覆盖远端 Worker / worktree / device-link / scheduler 等
    「路径不是本机 Meka 项目根」的入口；随后 `maker.createSession` 命中已有行（跳过
    `storage.create`，只回写 `sdkSessionId`）。
  - **启动失败清理**：本次先建的行在 Agent 启动前失败时删除，条件 `sdkSessionId IS NULL`
    （绝不删已挂 Agent 的行），删除失败只 `log.warn`。
  - **Orca Worker**：删除 `OrcaWorkerCreationDeps.persistMekaWorkerBinding` 与启动后补写；
    Worker 行由上面 row-first 保证，绑定来自 Lead；新 Worker 的 `workspaceKind` 归一
    `'project'`（旧 Lead 的 `'meka'` 只作历史展示，不再复制给新行）；Lead 缺完整成对绑定
    仍直接拒绝创建 Worker（既有守卫不变）。
  - **运行期注入数据源统一**：`applyMekaRuntimeConfig` 仍是唯一入口，`deps.readPersistedSession`
    换成 `meka-injection/persistedBinding.ts` 的 `ensurePersistedMekaSessionBinding`：读持久行 +
    「本地工作区命中 Meka 项目但未绑定」的行按路径升级一次并写回（`IS NULL` 条件 UPDATE；
    半绑定 / 远端行不修；已绑定行零写入；账号切换中途抛错）。桌面不再内联只读查询。
  - **其它创建缝统一**：`openSession`、`OwnerSessionStorage.create`、IM `sessionRepo` 的手工
    INSERT / `/new` 轮换 / `switchSessionWorkingDir`、`sessions:update`、伙伴群 lane
    (`bots.ts` + `createGroupLane` tx)、Cindy Make、会话导入 / `relocateImportedSession`、
    fork、Orca Worker（经 bootstrap）都走同一身份规则；无法在 worker/tx 内解析的路径
    （导入 worker、群 lane tx）在 main 侧解析好再带进同一次 INSERT。
  - **非 bootstrap 启动路径收口**：休眠 Goal 恢复在 `maker.createSession` 前先 ensure 再走同一
    注入入口；scheduler 的 Pi runtime 漂移重建改回 `bootstrapSession` funnel（不再裸
    `createSession`）；Pi runtime 预启动经 renderer `maker:create-session` →
    `registerMakerSessionCreateHandler` → `bootstrapSessionOnce`。**均未实机验证。**
- **兼容与不迁移**：普通存量行**不批量回填、不写 migration、不扫全库**；一条历史普通行只有
  在**被首次启动**时（桌面 / IM / hook / Goal / 调度）才按本地工作区升级成 Meka 会话；未启动
  的行保持原样。半绑定行**不自动修**（新写入已拒绝产生）；`remoteHostId` 行不由本机升级。
  旧 `workspace_kind='meka'` / 旧 `mekaRole` 行继续按 §11.39 兼容双读。
- **验证现状（如实登记）**：
  - **本轮门禁由 lead 在交付时最终执行，写作时尚未运行**：`pnpm test:unit:related`、
    desktop typecheck、`pnpm check:test-hygiene`、`pnpm test:runner` 与白名单实机清单
    都**没有**本轮结果；不得把本条读成「已通过」。
  - 已写 / 改的自动化覆盖：新增 `localDb/__tests__/sessionIdentity.test.ts`；更新
    `sessionOpening` / `goal-host/sessionRestore` / `hook-control/session-runner` /
    `im/shared/turnRunner*` / `orcaWorkerCreationService` / 伙伴 lane（`botCanonicalSession`、
    `botGroupLaneTx`、`botTx`）/ `cindy-make`（`taskRuntime`、`upstreamMergeSession`）/
    `session-import` / `fork` 等受影响用例。
  - **实机未跑**：没有真实 Desktop 上的「Meka Lead 建远端 Worker / 重启后接管 / 历史普通行
    首次启动升级」证据。
- **风险 / 未覆盖**：
  1. **Orca 跨设备（另一台电脑执行 Worker）没有身份传递**：`OrcaRemoteWorkerOpenRequest` /
     `Result`（`packages/device-link/src/orcaRemoteWorker.ts`）没有 Meka 字段；运行设备的
     Worker 身份由那台自己的目录 / 注册表解析（可能是默认角色），发起端本机代理行也不带
     Meka 身份。**跨端协议改动 + 产品裁决，需用户明确决定。**
  2. **`apps/host`（cindy-host）不装解析端口、无注入**：host 上既不做隐式绑定也不做启动期
     升级，Meka 目录任务仍是普通任务。
  3. **半绑定行启动不自动修**；**启动期升级只处理本地工作区**；存量普通行只在首次启动时
     升级，不追溯未启动的行。
  4. **Pi runtime 预启动 / Goal 恢复 / scheduler 重建**虽已接同一入口，但**未实机验证**；
     以后新增绕过 bootstrap 的启动路径必须同样接入，否则会重现「库里/运行期不一致」。
  5. 路径匹配仍是规范化后的精确比较：符号链接 realpath、跨电脑同名路径、P4 根变化后的旧
     会话**未覆盖**（按「不批量回填 + 启动时按当前路径解析」接受）。
  6. **`persistMekaWorkerBinding` 类后置补写被移除后没有替代的「二次校验」**：row-first 只
     保证创建缝不丢身份；若将来又有路径绕过 bootstrap 直接 `maker.createSession` 且不建行，
     运行期会按普通会话启动（不会报错）。发现后按规则 §3.3 接同一入口，不要恢复后置补写。

### 6.63 2026-10-08 MCPRouter 的 linux runtime manifest 从来没有目录分发段：远端 Codex 命令执行起不来（已修）

- **现象**：MCPRouter（远程 agent 宿主）会话里远端 Codex 的 code-mode（命令执行）起不来，
  报「命令执行环境因缺少 `codex-code-mode-host` 无法启动」；模型只能让用户手动 `ls -la`。
- **根因**：MCPRouter 只从 `runtime-manifest-linux-x64.json` 取 runtime，而这份 manifest 只有
  `claudeCode` + **单文件** `codex` 两段。`bin/codex-code-mode-host`（命令执行宿主 sidecar）是
  **目录发行包**的组成部分（安装侧 `tools/codex-package/update.mjs` 的
  `validateCodexPackageDirectory` 要求它与 `bin/codex`、`rg` 同时在包内），单文件 gz 里没有它。
  桌面端 ≥0.0.21 早已改用目录分发（`agent-binaries` 的 `CONFIG.codex` = `manifestField:
  'codexPackage'` + `tar-gz-dir`），`publish-desktop.mjs` 也确实在发；但 `DIR_DIST_RUNTIME_DEFINITIONS`
  只接在**应用 canary/stable manifest** 上，**linux 的 agent runtime manifest 从来没有带过这一段**
  （`publish-agent-runtimes.mjs` 只调 `buildAgentRuntimeManifest(platform, assets, ccMgr)`）。
  `pi` 段同理从未发过，而 MCPRouter 还需要能跑 Pi。
- **修法（复用现成机制，客户端零改动）**：
  1. `runtime-release.mjs` 的 `buildAgentRuntimeManifest` 增加**可选**第 4 参 `dirDistAssets`
     （`publishDirDistAssets` 的 `manifestAssets`）：只写 `codexPackage` / `pi` 的
     `version`/`file`/`sha256`/`size` 四字段（与 `dirDistManifestAsset` 同形；pin 侧的
     `url` / `platformKey` / `upstreamAssetName` **绝不**进 manifest），并对**存在**的段做
     `assertRuntimeManifestAssets({ required: false })` —— 缺失对消费端合法，存在即 fail closed。
  2. 新增 `formatMekaDirDistManifestPreview`（dry-run 预览）：打印两段的对象路径与段形状；
     `pi` 是重打包，`sha256`/`size` 打 `null` 占位并注明 `--execute` 时填写，**不把 pin（上游
     归档）的摘要冒充成段摘要**。
  3. `publish-agent-runtimes.mjs` 串起 `collectPinnedDirDistAssets(platform)` →
     `publishDirDistAssets` → `buildAgentRuntimeManifest`（**不可变对象先上传，mutable manifest
     最后写**），并在写盘前用 `DIR_DIST_RUNTIME_DEFINITIONS` 要求**发布侧齐备** —— 消费端的
     「缺失合法」不是发布端的「可以不发」，2026-10-08 的形态正是「链路里从来没有这段」。
- **两段的摘要来源故意不同**（沿用各自既有实现，不混）：`codexPackage` **原样转发** pin 的
  官方整包 ⇒ manifest 段的 sha256/size 与 `tools/codex-package/latest.json` **同源**；
  `pi` 是**确定性重打包**（解包 → 补 `theme/` → tar.gz）⇒ 段记重打包产物，pin 摘要留在对象
  元数据 `pinned-sha256`。
- **向后兼容（红线）**：`claudeCode` 与单文件 `codex` 的字段、对象路径、`binarySha256` 语义
  **一字未改**（≤0.0.20 客户端与**未重建的旧 MCPRouter 镜像**仍只认 `codex`：删掉它等于让这些
  消费方这次更新后再也取不到 codex），`schemaVersion` 仍为 `1`；两个新段缺失对消费端合法。
- **验证（本机实跑）**：`node --test scripts/__tests__/codex-package-cdn-release.test.mjs`
  **11/11**（含 4 条新增：linux 段原样转发与 pin 同源、两段写入形状 + 老契约键集逐字不变 +
  深拷贝 + 发布侧齐备、存在即 fail closed、dry-run 预览）；`node --test
  scripts/__tests__/pi-cdn-release.test.mjs` **11/11**（含 1 条新增：`pi` 段摘要与 pin 摘要
  **不同**且 `pinned-sha256` 留证、单文件段不变）；`node --test
  scripts/__tests__/cc-mgr-cdn-release.test.mjs scripts/__tests__/meka-release-flow.test.mjs`
  **9/9 + 24/24**（linux 用例新增「不传段时键集逐字等于老契约」）。另用真实 pin 实跑
  `collectPinnedDirDistAssets('linux-x64')` + `formatMekaDirDistManifestPreview`（不触网）得到
  `codexPackage@0.159.2`（`codex-package/0.159.2/linux-x64/codex-package.tar.gz`，摘要
  `9e2d29a7…37a6b`）与 `pi@1.0.2`（`pi/1.0.2/linux-x64/pi.dist.tar.gz`，pin 摘要
  `0d7687a6…5d18`）。
- **未验证**：① 真实 `runtime-assets` / `release` 流水线尚未发过带这两段的 manifest（需一次
  真实发布 + MCPRouter 镜像重建后实机确认 code-mode 可用）；② CLI 端到端 dry-run 未跑
  （本机 `apps/{claude-code-bin,codex-bin}/linux-x64` 落后于 pin，`ensurePublishedRuntimes` 会去
  下载 linux runtime，按「只跑定向验证」的范围未执行；dry-run 的打印路径由上述单测与真实 pin
  的实跑覆盖）；③ MCPRouter 侧「**优先取 `codexPackage`、缺段才回落单文件 `codex`**」的取用
  顺序在**另一个仓**，本仓未实现也未验证 —— 只要远端仍优先取单文件 `codex`，code-mode 就仍然
  缺 sidecar；④ `cindy-meka-cicd` 的「公共 manifest 已跟上源码 pin 就跳过发布」快路径是否已把
  这两段纳入 pin 比对未核对（按指示本轮不改该仓）。
- **规则落点**：`docs/dev-rules/agent-runtime-release.md`（新增「linux runtime manifest 也必须带
  `codexPackage` 与 `pi`」，并更新「Linux 交付」与「验证」）、
  `docs/dev-rules/meka-whitelist-verification.md`（新增 **WL-4.1.12**）。

### 6.64 2026-10-08 第五轮同步悄悄带进一条**新的构建机依赖**：版本化桌面打包开始硬要求 `config/log-upload.json`

- **现象**：`release:windows:canary`（0.0.26）跑到 `electron-forge make` 才失败：
  `Error: 缺少日志上报配置: ...\cindy-source\config\log-upload.json`。
- **溯源（这是本轮同步的后果，不是存量问题）**：上游 #1661（2026-08-06）早就写好
  `package-desktop.mjs` 读 `desktopLogUploadBuildEnv({ allowMissing: versionless })`，但
  **meka/main 侧该文件长期是 Meka 自己的版本、没有这段接线**。实测三处：`1b4f6a7c9`
  （= `cindy-meka-v0.0.25` tag 提交）与 `bf3835f0ab^1`（同步前的 meka/main）里该文件的
  log-upload 痕迹 **0 行**；`bf3835f0ab^2`（上游一侧）与合并结果 **3 行** ⇒ **第 5 轮同步
  把上游那版合了进来**，从那以后**版本化**桌面打包必须能解析到该文件（版本无关/开源构建不受影响）。
- **旁证**：0.0.25 的 cn 安装版（`CindyMeka.exe` FileVersion `0.0.25`）里 `injectedRaw()`
  返回**空串**（日志上报整体关闭）⇒ 那次打包根本没读这份配置、也不会硬失败，与「之前构建是好的」
  完全一致；而该文件是 gitignore 的真值，打包机此前从未被任何流水线步骤准备过。
- **处置**：`cindy-meka-cicd` 增了统一前置解析与开跑即失败（`Resolve-DesktopReleaseConfig` /
  `resolve_desktop_release_config`：工作区已有 → `XDT_LOG_UPLOAD_CONFIG_FILE`（File 类型变量）→
  `CINDY_RELEASE_KIT_DIR`；三个桌面打包 job 设 `XDT_REQUIRE_DESKTOP_RELEASE_CONFIG=1`），
  文档见该仓 `docs/setup.md` §2.5；**不放宽 `allowMissing`**（发行包必须烘焙上报目标）。
- **仍未闭合（需外部输入）**：真值只存在于 `cindy-build-scripts` 仓根，本机没有该仓、
  也没有 `sync-desktop-release-kit.sh`；本机全部 checkout 与安装版都不含该文件 ⇒ **必须由真值
  持有方补一次通道**（推荐 File 类型变量）。在补上之前，任何版本化桌面打包（含本地）都会硬失败。
- **规则落点**：`docs/dev-rules/log-upload-and-redaction.md` 新增 **§4.1**（把「何时变成硬前置、
  本地/CI 各自怎么解析、为什么不能放宽」写死）。

### 6.65 2026-10-08 Meka 明确不启用客户端日志上报：移除构建期要求、运行时通道与用户入口（保留 issue 诊断的采集/脱敏）

> 本条**取代 §6.64 末尾那条「仍未闭合（需外部输入）」**：不再需要任何人补那份真值。

- **裁决**：§6.64 暴露的「版本化桌面打包硬要求 `config/log-upload.json`」不按「补真值」处理，而是**移除该能力** ——
  Meka 不需要客户端日志上报（SLS）。
- **移除面**：构建侧（`package-desktop.mjs` / `vite.main.config.ts` / `apps/mobile/metro.config.js` 不再读配置、
  不再注入 `XDT_LOG_UPLOAD_TARGET`；`scripts/shared/log-upload-build-env.mjs` 与其 runner 测试删除）；
  运行期（`main/log-upload/` 的上报模块与测试、`initLogUploadService()`、preload 五个 API、IPC 错误码
  `LOG_UPLOAD_*` / `PRIVACY_CONSENT_REQUIRED` 全部撤掉）；界面（设置 → 关于 两行 + 五语 19 个键）；
  mobile（「上传日志」行与其模块）。
- **明确保留**：`main/log-upload/` 的**采集与脱敏**（`redact`/`collect`/`collectRuntime`/`mainLogReader`/
  `agentLogReader`/`sourceAllowlist`/`limits`/`types`）与 `shared/logUpload.ts` 的 `LogUploadReason` ——
  「报告问题」流程与 `pi-package-diagnostic` 仍在用；**后续同步不要把这块一起删**。
- **连带撤回**：`cindy-meka-cicd` 里为它加的两侧前置解析闸门（`Resolve-DesktopReleaseConfig` /
  `resolve_desktop_release_config` 与 `XDT_REQUIRE_DESKTOP_RELEASE_CONFIG`）已撤（该仓提交 `32e13ca`），
  `docs/setup.md` §2.5 改为「已移除」。
- **规则落点**：`docs/dev-rules/log-upload-and-redaction.md` §4.1；`docs/dev-rules/meka-whitelist-verification.md`
  **WL-26**（含「保留边界」与反回归自检）。
- **未验证**：尚无一次真实版本化桌面打包实跑（判据见 WL-26 的「实机验证」）。

### 6.66 2026-10-30 Orca 的 `mcpr:` 远程 Worker 无法用 Pi（已修）；`list_available_models` 的 pi 面缺 `deepseek/deepseek-v4.1-flash`（定位为目录数据面，未改客户端）

- **现象（用户原话）**：「为什么 orca worker 协同无法使用 pi 的 deepseek 4.1 flash 模型？甚至看不到这个模型？
  我记得之前已经实现了 pi 的 mcpr 链路」。现场：本地 Lead = `agent_kind=pi` +
  `deepseek/deepseek-v4.1-flash` + `provider_id=xd` 正常跑；`cindy_orca.list_available_models`
  的 `pi` 列表里没有该 id（`codex` 列表有）；`create_worker({agent:'pi', model:…,
  provider_id:'xd', remote_host_id:'mcpr:<id>'})` 返回
  `INVALID_PARAMS: MCPRouter Workers support Claude Code and Codex only`。
- **根因 A（已修，`mekaWorkerTarget.ts`）**：修前 `apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts:117-123`
  在 `requestedRemoteHostId` 分支上对 `agent !== 'claude-code' && agent !== 'codex'` 直接拒绝。
  该闸是 `35c8f12355`（restore MCPRouter remote runtime routing）把 `codex` 加进白名单时形成的：
  那次提交只做了 `claude-code` → `+codex` 的逐引擎放开，**代码里没有判据注释**，产品侧也只被
  记录成事实（`docs/product-rules/meka-capability-layers.md` §2 的表格「agent 限
  `claude-code` / `codex`」）。而 Pi 的 MCPR 会话**早已实现**：数据面 `mode=pi`、执行面
  `mode=exec`，客户端接缝 `maker-host/pi-mcpr-remote.ts`；`maker-ipc/register.ts:8987-8993` 的
  `ensureRemoteReadyForSessionStart` 对三个引擎在 `mcpr:` 上一律早返回
  （`MCPR_AGENT_UNSUPPORTED` 引擎级门禁已在 2026-10-09 撤除）。**结论：这是历史残留的入口白名单，
  不是 transport 能力差异，也不是本轮新引入的问题。**
- **根因 B（定位，未改客户端；属 Cindy Server 目录数据面）**：三个引擎共用同一份
  `deriveAvailableModels(catalog, agent)`（`maker-host/catalog-to-descriptors.ts:126`），
  `list_available_models` 只是 `maker.getCapabilities(a).availableModels`
  （`maker-ipc/register.ts:16261-16268`）。codex 有而 pi 没有 ⇒ 差异只能落在 `xd.models.pi` 成员，
  而该成员**自 `7ab191d61b`（use server-directed Responses routing）起只读服务端 `/models`
  的 `agents`**：`active-catalog.ts:452-461` 的 `xdGatewayTargetAgents` 在那次提交里删掉了旧的
  「`claude-code` 可达面自动镜像给 pi」逻辑（改前 `agents` 非空时会把 `pi` 补进 claude-code 条目），
  另外 `piGatewayAuthorityCatalog` 的 retired tombstone 也会把 pi 剔除。本机取证（临时
  vitest 探针，已删除）：同一目录 fixture 下 `agents` 含 `pi` 时 `deriveAvailableModels('pi')`
  确实产出该 id 且 `piApi=openai-completions`，`resolveXdPiGatewayApi` 也返回
  `openai-completions`；`resolveBundledPiGatewayCatalogIdentity` 对该 id 是 `undefined`
  （`pi-gateway-model-catalog.ts:115-160` 的 identity overrides 有 v4-flash /
  v4-flash-vision-exp / v4-pro，没有 v4.1-flash），但 canonical Registry 规则兜住了 `piApi`，
  **所以它不影响成员，只影响 compat/sampling 元数据**。客户端按
  `docs/product-rules/model-metadata-precedence.md` 的权威顺序**不得**用 Registry agents 或
  perAgent 给 Pi 加成员 ⇒ 要修就在 Server 目录修 `agents`（或解除 retired）。
- **改动（客户端，仅一处进门禁 + 测试）**：`mekaWorkerTarget.ts` 新增
  `MCPR_WORKER_AGENTS: ReadonlySet<AgentKind> = { 'claude-code', 'codex', 'pi' }`，错误文案改为
  `MCPRouter Workers support Claude Code, Codex and Pi only`；其余判定一字未改（稳定 `id`、
  项目绑定、`supported/available`、`workingDir` 由实例记录决定）。**SAGA2 战斗服务器只读核查链
  不放开 Pi**：`workerAgentForInstance` 仍只映射 `claude`→`claude-code` / `codex`→`codex`，
  即 `orca-team-architecture.md` 里「Pi 不进入这条远端核查链」的产品裁决不变。
- **验证（都实跑过）**：`mekaWorkerTarget.test.ts` **7/7**（含新增 pi 用例）、
  `orcaWorkerCreationService.test.ts` **384/384**、`orcaTeamService.test.ts` **191/191**；
  Pi 侧 MCPR 能力证据 `mcprPiTransport.test.ts` **25/25** + `piMcprRemote.test.ts` **12/12** +
  `mcprExec.test.ts` **11/11**；`pnpm --filter desktop run typecheck` 通过。
- **已知能力差异（不是 bug，但必须知道）**：`mode=pi` **有意不投影**控制端 in-process MCP
  bridge（agent-tunnel 没有 `-R` 反向转发），所以 Pi 远端 Worker 拿不到
  `orca_worker_bridge` / `cindy_orca`：**手动 `send_to_lead` 不可用**，完成/失败回报走 Host 侧
  auto-bridge；用户显式配置的外部 HTTP/Streamable HTTP MCP 仍直连可用。与 Pi 的 MCPR 普通会话
  完全同源，所以这是「与现有 pi 远程会话能力一致」的代价，不是本次改动引入的新缺口。
- **未验证**：① 真实 MCPRouter 实例上的 Pi 远端 Worker 端到端（需要部署 `mode=pi` / `mode=exec`
  且装有 pi 运行时资产的实例；与 `pi-harness.md` 上线清单里「MCPR 上的 Pi」同一条待验收项）；
  ② 根因 B 的**最终**数据面判据 —— 需要线上 `/models` 该 id 的 `agents` 与对应 Registry 条目
  `status`（本仓无该 payload，无网络直连实例故未取）；诊断口径已写进
  `docs/dev-rules/model-catalog-maintenance.md`「XD Gateway 的 Pi 成员」段。
- **规则落点**：`docs/dev-rules/orca-team-architecture.md`（远端 Worker 引擎面 + MCPR 与 SSH 的
  能力差异）、`docs/dev-rules/mcpr-remote-session-routing.md` §8 补记、`docs/dev-rules/pi-harness.md`
  「MCPRouter 远端(MCPR)」新增 Orca Worker 条、`docs/product-rules/meka-capability-layers.md` §2 表格、
  `docs/dev-rules/model-catalog-maintenance.md`（Pi 成员只读服务端 `agents` 的诊断口径）。

### 6.67 2026-10-30 fork 出的 Meka 会话丢失归属身份，被侧栏归进「旧版 Meka 对话」（已修）

- **现象（用户原话）**：「fork Meka 会话后，新会话会被归到"旧 Meka 会话"中」。现场（dev 实例 DB）：
  父会话 `01df60b8…`（`workspace_kind=meka`、`meka_project_id=saga2`、
  `meka_role_id=saga2-default-role`）在一次 fork 后产生子会话 `f89baeff…`（`[Fork] New Maker`，
  `parent_session_id` 指父会话，99 条消息与父会话同量）：**子行出生于 `meka_project_id=NULL`**
  （同一行在 17:29 的只读抽样仍是 NULL，17:30 才变成 `saga2`），`meka_role_id` 至今 NULL。
- **根因**：fork 只继承了 `workspace_kind`，没有继承 `(mekaProjectId, mekaRoleId)`。
  `maker-orchestration/fork.ts` 的两处 `newSession`（`forkSessionAtMessage` / `forkSessionStripEncrypted`）
  与两份落库 INSERT（`worker/opHandlers/tx.ts` 的 `forkSession`、`client/WorkerThreadTransport.ts`
  的同名实现）的列清单里都**没有**这三列 ⇒ 派生行是「半绑定」Meka 行。两个可见后果：
  ① 侧栏 `MekaAssistantSection.buildMekaProjectSessionGroups` 只按 `mekaProjectId` 建桶，NULL 落进
  标题为 `meka.legacySessions`（「旧版 Meka 对话」）的孤儿桶 —— 即用户看到的分组错位；
  ② 运行期 `mekaResolvePlan.resolveBootstrapInjection` 对缺 project/role 的 Meka 行直接
  `INVALID_PARAMS`（「Meka session requires a project and role」）。**排除的替代假设**：transcript
  没有共用 —— 子会话的 `sdk_session_id` 指向独立的 pi jsonl（`2026-10-30T09-26-09-415Z_…jsonl`，
  首行 `parentSession` 指父会话那份），消息行也是子会话自己的；分组也没有用 `working_dir`
  （两侧 `working_dir` 相同，但 Meka 段的分组键是 `mekaProjectId`）；渲染层 `client_id`/`parentSessionId`
  只用于卡片内「fork 起点」提示与分支树弹窗，不并入同一线程。
- **改动（不改 schema、不改存量数据）**：① `maker-orchestration/fork.ts` 两处 `newSession` 增
  `mekaProjectId` / `mekaRoleId` / `mekaRole`（三键原样继承）；② `localDb/client/tx/types.ts` 的
  `ForkSessionArgs.newSession` 补三个可选字段并注明「必须与 workspace_kind 同批写入」；
  ③ `worker/opHandlers/tx.ts` 与 `client/WorkerThreadTransport.ts` 两份 `forkSession` INSERT 各加三列
  （同列序、同 `nullableString` 归一）。**刻意不继承** `is_formal`/`formal_*`（正式流程快照绑定
  Jira/GitLab 事实，派生分支不得变成同一 MR 的第二条正式会话）与 `meka_target_json`（历史冻结列，
  无消费者）；`parent_session_id`/`forked_at_message_id`、历史消息、provider、模型、effort、
  permissionMode、`remote_host_id` 语义不变。
- **验证（实跑）**：`src/main/__tests__/fork.test.ts` **69/69**（新增「inherits the whole Meka identity」
  一条，断言编排层把源会话 project/role/旧版标记原样写进 `newSession`、子主键为新生成的 UUID）；
  `src/main/localDb/client/__tests__/tx.test.ts` **118/118**（新增 `fork.session writes the inherited
  Meka identity onto the child`，`it.each` 覆盖 inline 与 file worker 两条路径：子行三列落库、源行不被改写）；
  `src/main/localDb/client/__tests__/WorkerThreadTransport.test.ts` **19/19**（内联回退的 INSERT 仍可执行）；
  `pnpm --filter desktop run typecheck` **exit 0**。均在本机 Windows 实跑，未使用 mock 掉列语义的假 DB。
- **未验证 / 风险**：① **未做 UI 实机复现**（客户端正在使用、按任务约束不重启），结论建立在「代码锚点 +
  dev 实例 DB 字段对比」上；`desktop:session-smoke` 未跑。② **存量半绑定行不回填**：`seedBuiltinMekaProjects`
  的 `backfillSessions`（`shared/meka-projects.ts:474-478`）只补 `meka_project_id='saga2'`，role 留 NULL，
  由运行期派生 `<projectId>-default-role`；若要修旧行需单独裁决（会改用户数据，本轮不做）。
  ③ 用户项目自定义角色（非默认角色）的存量 fork 行在修后仍显示默认角色，直到重建会话。
- **规则落点**：`docs/dev-rules/meka-whitelist-verification.md` **WL-3.8**（新登记：fork 必须继承
  Meka 归属身份，含反例与门禁）、`docs/dev-rules/meka-injection-layer.md` §5（写入方不变量：
  `workspace_kind='meka'` 的行必须同时带 project+role，bootstrap 硬校验）。

### 6.68 2026-11-13 Meka 开发目录插件从详情页卸载恒报「开发插件 … 未登记」（已修）

- **现象（用户原话）**：「我添加了本地插件，然后卸载的时候报错」，截图文案
  `开发插件 _root__meka-dev-mcpr-project-m-541d7a2d 未登记`。现场（生产 profile
  `CindyMeka`）`owners/459233d71ccd3e1a2a9b/cindy-brain/.meka-dev-plugins.json` 里该登记
  **存在且合法**（`runtimeId=meka-dev-mcpr-project-m-541d7a2d`、`pluginId=mcpr-project-manager`），
  开发副本也已落位 `cindy-brain/_ns/_root/meka-dev-mcpr-project-m-541d7a2d`。
- **根因**：混用两种身份。渲染层 `toGhostPluginListItem.id` 自 namespace 隔离起就是**物理实例键**
  （`installedGhostStoragePart` → `_root__<id>` / `_ns__<ns>__<id>`），而开发注册表按
  **runtime ID**（`meka-dev-*`，等于 `manifest.id`）建索引。`GhostPluginPage.handleUninstall`
  把 `selectedDetail.id`（物理键）直接交给 `meka-dev-plugins:remove`，`records.get()` 永远取不到
  → 稳定抛 `not-found`。页面里其它开发副本查询早已按 `detail.ghostId` 取（第 956-962 行的注释
  就是这么写的），只有这一处漏改；因为开发副本固定落 root，`_root__` 前缀必然存在，所以是
  **每次都失败**，不是偶发。
- **改动**：① 渲染层改传 `selectedDevPlugin.runtimeId`（与 dev 抽屉、打包/上传对话框同一口径）；
  ② Host 侧 `MekaDevPluginManager.remove` 增加入口归一：`parsePluginStoragePart` 解析出 root 身份
  （`_root__<runtimeId>`）时回落成 `runtimeId`，随后停监听／卸载／删登记全部使用**登记里的**
  `runtimeId`（原实现把入参直接传给 `stopWatching`／`uninstallPackage`，只做查表归一仍会漏掉
  watcher 退订）；其它形状仍 `not-found`。路由、manifest、批准状态、owner 校验与 `provisioning`
  均未改。
- **验证（实跑）**：`src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts` **20/20**（新增
  「接受物理实例键移除开发副本，并按 runtime ID 停监听与卸载」，含二次移除仍 `not-found`）；
  `src/renderer/features/plugin/__tests__/GhostPluginPage.navigation.test.tsx` **83/83**
  （新增「removes a development copy by its logical runtime id, not the physical instance key」：
  真实 `GhostPluginPage` + ⋮ 菜单 → 卸载 → 断言收到 `meka-dev-*`，且不收到 `_root__meka-dev-*`）。
- **未验证 / 风险**：① 未启动 Electron 实机点一次卸载（本会话不重启客户端）；② **存量不可移除状态
  不回填**：生产 0.0.29 没有本次修复，用户现场的开发副本仍留下登记 + 已装目录 + 批准 receipt
  三件产物，要清掉只能等含修复的构建，或退出应用后手工删除
  `owners/<owner>/cindy-brain/.meka-dev-plugins.json` 的对应条目、
  `cindy-brain/_ns/_root/meka-dev-mcpr-project-m-541d7a2d/`、
  `ghost-install-state/_ns/_root/meka-dev-mcpr-project-m-541d7a2d.json`
  （`plugin-instances.v2.json` 的对应行由下次登记/核对收敛）；本轮未替用户执行任何删除。
- **规则落点**：`docs/dev-rules/plugin-security-and-authoring.md` §4.1（新登记：开发注册表按
  runtime ID 定位，Host 移除入口必须同时接受 root 物理实例键，并按登记里的 runtime ID 执行）。

### 6.69 2026-11-17 Meka 市场插件的企业身份 JWT 被两道门挡住：新增「Meka 内部渠道」签发基座（已修，Meka 私有差异）

- **现象**：Meka 插件（如 `meka-submit`）声明 `network.secrets[].source: "oidc-token"`
  后，在 Meka→插件 里**列表能看到、点安装失败**；即使装上，插件的网络请求也拿不到
  Host 注入的企业 JWT。历史用户从旧 XDMaker Meka 迁移过来的插件同样如此。
- **根因（两道门，各自独立成立）**：
  1. **协议解析门**：`packages/plugin-protocol/src/delivery.ts` 的详情解析
     `parseVisiblePluginDetail` 规定「manifest 声明 `oidc-token` 时 `scope` 必须是
     `organization`」。Meka 插件来自 MCPRouter 的 Meka 注册表，其可见性只有
     `private / public / shared`，投影到 Cindy `scope` 只有 `personal / public`
     （`organization` 是 MCPR 未来预留，`organizationId` 恒 `null`）⇒ 永远过不了。
  2. **签发资格门**：`apps/desktop/src/main/cindy-brain/connectionAudienceResolver.ts`
     只认「组织 Market 安装记录」或「agent-forge 安装」。Meka 市场安装落的是 Meka
     **独立**账本 `meka-ledger.v1.json`（`installed:true` 但 `scope=public`、
     `organizationId=null`），Cindy 账本里没有记录 ⇒ 落到
     `market-installation-missing` / `market-installation-not-organization`。
- **裁决（维护者）**：MCPR 的 Meka 市场是 **Meka 内部市场**，为它开这个口子，**不做
  插件白名单**；发布流程不变（打包 → 发 MCPR → 别人在 Meka→插件 安装）。这是与上游
  Cindy 的**刻意差异**：上游没有 Meka 渠道、没有 Meka 账本，`oidc-token` 只允许
  organization scope。
- **改动**：
  1. `packages/plugin-protocol/src/delivery.ts` 新增可选
     `MekaPluginDetailParseOptions.oidcTokenScope?: 'organization-only' | 'meka-internal'`
     （经 `parseGetPluginResponse(value, options)` 传入）。**默认严格**（缺省即今天行为），
     只有 Meka 渠道传 `'meka-internal'`；其余校验（manifest 结构、namespace、展示字段
     一致性）一条不变，`parseListPluginsResponse` 的 summary 解析不加检查。
  2. `apps/desktop/src/main/plugin-market/api.ts`：基类新增覆写点
     `mekaDetailParseOptions()`（返回纯对象地址策略），`MekaPluginMarketApi` 覆写为
     `{ ...pluginObjectUrlOptions(), oidcTokenScope: 'meka-internal' }`，只作用于它的
     `detail()` / `listAll()`；Cindy 渠道与其它构造点保持严格。
  3. `apps/desktop/src/main/plugin-market/mekaLedger.ts`（新文件）：Meka 账本的只读
     访问点（`getMekaLedger` / `readMekaMarketInstallation`），`registerIpc.ts` 的
     `mekaService()` 改为注入同一实例，**两渠道账本主文件仍不合并**；读侧复用
     `lookupInstallationForOidc` 的 fail-closed（损坏 = `invalid`，不是 `absent`）。
     抽出去的原因：① 两渠道账本不合并，Meka 需要不依赖 IPC 注册的共用 loader；②
     cindy-brain 的 Connection 签发资格判定要**只读注入**同一实例，不能反向 import
     IPC 注册模块（否则第二份实例会让写入与读到的记录分叉）。
     **已知边界**：`custom-ledger.v1.json` / `ns-ledger.v1.json` 由主账本 dirname 派生，
     `meka-ledger.v1.json` 与 `ledger.v1.json` 同目录 ⇒ 两渠道实际共用这两个 sidecar
     （主账本与语义不合并），消费方必须按来源判定；不改文件名（会丢存量溯源），见
     [`plugin-distribution-and-version-compat.md`](../dev-rules/plugin-distribution-and-version-compat.md) §3.2。
  4. `connectionAudienceResolver.ts` 新增第三条基座 `resolveMekaChannelInstall`：
     组织身份 **且**（Meka 账本 `installed:true` 记录 **或** root 实例命中可信随包种子
     `isTrustedBundledId`）**且** 已批准包 sha256 合法 **且** manifest 声明了精确
     `oidc-token` host。audience 推导**不变**（`<orgSlug>:<pluginSlug>`）。新增注入项
     `readMekaMarketInstallation` / `isTrustedBundledGhostId`；账本 `invalid` / 读取抛错
     fail-closed。基座只在 Cindy 账本无记录时生效，既有三条判据（组织 Market、
     agent-forge、`mivo-canvas` 临时例外）优先级与结果不变。
- **独立审查后的修正（2026-11-17 同一交付内）**：
  1. **补摘要一致性**：账本记录非空时复用 `verifyInstalledMarketManifest(record, installed)`；
     `rawManifestSha256` / `manifestDigest` 与当前已装 `ghost.json` 不一致 → reject
     （`meka-market-manifest-identity-mismatch`），修复「本地替换字节、账本记录过期但
     installed:true 被放行」的漏洞。两个摘要字段都缺的旧记录显式拒绝
     （`meka-market-manifest-identity-missing`），不静默放行。
  2. **种子分支加 namespace 门**：只对 root 实例（namespace 为 null）生效，与
     `GhostManager` 的 builtin 判定（`identity.namespace === null`）同口径；带组织
     namespace 的同名实例不得借该分支签发（当前种子集为空，属预防）。
  3. **三态返回避免双日志**：`resolveMekaChannelInstall()` 用 `undefined` 表示「非 Meka
     来源」、`null` 表示「已判定并拒绝」；已拒绝时不再追加 `market-installation-missing`。
  4. **共用 sidecar 的来源过滤**：Meka 基座只认 `source: 'market'` 且不带组织 namespace
     的记录，另一渠道经共用 sidecar 带出的 custom / ns 记录不构成资格。
  5. **测试补齐**：账本摘要不一致 / 缺摘要 → reject，一致 → resolve；Cindy 账本
     `invalid` / `found` 时不得落入 Meka 基座；种子分支的 namespace 用例；拒绝日志无
     双条；契约测试增加「cindy-brain 不得自拼 Meka 账本路径」断言。
- **风险（如实登记，不美化）**：MCPR 的 Meka 市场允许**任何账号**发布 public 插件。
  放开后这些插件只要声明 `oidc-token`，其声明的域名就能拿到用户的企业 JWT；这个信任
  边界实际由 **MCPR 的发布权限**承担，而不是客户端审查。当前按维护者裁决接受（内部
  市场、内部使用、不做插件白名单）。**收紧方式（不是一行判定）**：账本记录与批准证据
  里都没有发布者/账号事实，无法只加一条比较。要收紧必须新增事实并让批准与签发都读它，
  例如在 Meka 账本记录里增加 MCPR 发布者/账号标识（`recordFrom` 写入 + 装入批准边界
  复核），或引入 MCPR 签名元数据；协议 wire 与注入层可不变，但**账本记录 / 批准证据
  schema 要变**，且没有该字段的存量记录必须 fail-closed。
  **回滚方式**：删掉 `resolveMekaChannelInstall` 与其两项注入即回到三条既有判据，不需要
  迁移已装插件、批准状态或数据；协议侧把 Meka 渠道的 `oidcTokenScope` 覆写删掉即回到
  严格解析（随后 Meka 插件详情会重新装不上）。
- **验证（实跑）**：见本节末尾「当前验证状态」（审查修正后重跑）。
- **未验证 / 风险**：① 真实 MCPRouter Meka 市场安装 → JWT 注入的端到端实机（需真实
  绑定与组织账号）；② `mekaLedger.ts` 与 `mekaService()` 共用实例的写读联动无直接单测；
  ③ 随包种子分支当前是空集（仓内不随包分发种子，见
  [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) §8.10），
  只有将来重新随包分发种子后才可能生效；届时必须复核 root namespace 门（该门已补）。
- **当前验证状态（2026-11-17，审查修正后重建）**：实跑 `@cindy/plugin-protocol` 的
  `delivery.test.ts`（36/36）、桌面定向组（`connectionAudienceResolver.test.ts` +
  `src/main/plugin-market/__tests__/` + `forge.connection.test.ts`：27 文件 / 893 passed /
  5 skipped）、`pnpm --filter desktop run typecheck`、`pnpm check:dev-docs`、
  `pnpm check:test-hygiene`，全部通过；全量门禁未跑（本次按维护者要求只做定向验证）。
  已知未覆盖：真实 MCPR 安装 → JWT 注入的端到端实机；共用 sidecar 的跨渠道写入联动无
  直接单测；随包种子分支实机不可复现（单测已钉 root namespace 门）。
- **规则落点**：[`plugin-security-and-authoring.md`](../dev-rules/plugin-security-and-authoring.md)
  的 `oidc-token` 节（条件 / 风险 / 收紧 / 回滚）、
  [`protocol-and-submodules.md`](../dev-rules/protocol-and-submodules.md) §1.4 与
  [`protocol-compatibility.md`](../dev-rules/protocol-compatibility.md) 顶部条目（无 wire
  变更登记）、[`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md)
  的 WL-27。


- **收口再合并（2026-11-17）**：同步执行期间 `meka/main` 前进了维护者提交 `7f6d828622`
  （Meka 内部渠道 `oidc-token` 签发基座 + `MekaPluginDetailParseOptions.oidcTokenScope`，登记 WL-27），
  因此最终结果 = `3c9e1806`（上游同步合并，父 `74dd61d10f` + `origin/main@e8b5e2fd96`）
  → `fe77c857`（并入 `7f6d828622`；冲突 3：`plugin-market/api.ts` 两侧成员并存、
  `cindy-brain/index.ts` 取上游新双回调签名 + Meka 等价判定、`protocol-compatibility.md` 并集）。
  `meka/main` 已 `--ff-only` 到 `fe77c857`；再合并后 `tsc -p tsconfig.main.json` exit 0、
  插件/Meka 定向 **28 files / 942 passed**，且 `ui-smoke` **13 pass / 0 fail / 2 unverified**、
  `session-smoke` **11/11** 在该结果上重跑通过。**未推送** `origin/meka/main`（见本期报告 §6 结尾的推送前待确认项）。

### 6.70 2026-11-18 开发插件打包弹窗把运行版本当成上传版本，读不到发布信息时只有一句泛化报错（已修）

- **症状（用户报告）**：打开「打包开发插件」对话框，界面显示 `v0.9.1` 并出现红字
  「无法读取 MCPRouter 中的版本和权限，请稍后重试」，上传按钮不可用。实际源码目录
  已经是 `0.11.1`，`meka-dev-plugins:upload-info` 打包的也是源码。
- **根因（两条）**：
  1. **版本口径错**：对话框显示的版本来自**已装 dev 实例**（`MekaDevPluginItem` 当时没有
     版本字段，页面传的是已装 ghost 的 manifest version），与实际上传的源码版本无关。
  2. **失败被吞**：读取链 `getMekaPluginUploadInfo` → `auth()`（未配置时抛普通 Error）→
     `client.listOwnedMekaPlugins`（非 2xx 抛 `MekaRouterRequestError`）只把 401 映射成
     `PERMISSION_DENIED`，其余原因在 Renderer 里合并成布尔 `uploadInfoFailed`，于是登录
     过期、Router 不支持接口、网络不可达、回包非法都渲染同一句文案，也没有重试入口。
- **改动**：
  1. `apps/desktop/src/main/meka-settings/mekaRouterFailure.ts`（新文件）把读取链失败分类成
     `MEKA_ROUTER_NOT_CONFIGURED` / `MEKA_ROUTER_SESSION_EXPIRED`（401/403）/
     `MEKA_ROUTER_ENDPOINT_UNSUPPORTED`（404/405）/ `MEKA_ROUTER_UNREACHABLE` /
     `MEKA_ROUTER_RESPONSE_INVALID`，其余 HTTP 状态回落到 `INTERNAL`；码集中在
     `shared/ipc-errors.ts` 的 `MEKA_ROUTER_ERROR_CODES`。补充信息只含 HTTP 状态码与端点
     路径，**不含** token、cookie、完整 URL 查询串或响应体原文。
     `auth()` / `sessionAuth()` 改抛 `MekaRouterNotConfiguredError`（message 不变，
     `mcprSlot` 的既有判定继续成立）；`listOwnedMekaPlugins` 的回包形状失败改抛
     `MekaRouterResponseInvalidError`。
  2. 弹窗把布尔换成结构化 `{ code, detail? }`：每类原因各自中文引导 + 「重试」，凭证类额外
     给「配置登录」（原位复用既有 MCPRouter 配置弹窗）；**本地打包按钮在任何失败下都可用**；
     打开对话框仍静默预读，成功只回填可见性/共享用户名，不额外弹提示。
  3. 版本口径：`MekaDevPluginItem` 新增 `sourceVersion` / `installedVersion`（Main 侧读源码
     `ghost.json` 与已装 manifest，读不到就省略），弹窗展示 `upload-info.version`（源码打包
     结果），与运行版本不同时标出「当前运行 vX → 将上传 vY」。
  4. 开发卡版本漂移提示（**2026-11-18 用户实测后修正**）：两个版本都存在且不同 ⇒ 卡片显示
     「源码 vX，运行中 vY，尚未同步」这条**纯信息**。第一版曾附带「同步」按钮与
     `meka-dev-plugins:resync` IPC，用户裁决删除——本地（dev）插件与线上插件本来就是分开的，
     源码变更由 watcher 自动打包安装，不应该让用户手点。现在同步只由 watcher/启动对账驱动
     （成功后 `meka-dev-plugins:changed` 广播刷新，不新增轮询）；`MekaDevPluginManager.resync`、
     preload/`vite-env.d.ts` 暴露与 `syncingNow`/`syncFailed` 文案 key 一并删除，
     `mekaDevPlugins.test.ts` 的漂移用例改走 `syncRegistered()`（watcher 同一条链）。
  5. 同步失败原因可见：状态行标「开发模式 · 同步失败」时，把 `MekaDevPluginItem.error` 以两行
     小字（`line-clamp-2`）原样渲染、`title` 保留全文（新增 `data-testid="meka-dev-sync-error"`）。
     本次真实失败根因在插件清单元数据校验（`meka-submit` 的 `description` 超过 300 字符），
     属插件仓侧问题，本仓不修。
  6. 卡片布局：**不改**通用栅格与卡片样式（`items-stretch` / `h-full` / 等高 / `auto-rows-fr`
     曾试过并已全部回退，见 6.72）；卡片只按既有样式渲染，另在开发卡上**追加**「版本漂移提示」
     与「同步失败原因」两行元素，复用既有间距与语义 token。
  7. i18n：上一版新增的文案已落到全部 12 个 locale（孤儿 key
     `settings.ghosts.meka.dev.versionLabel` 也在那时删除）；本次把只服务于手动同步的
     `syncNow` / `syncingNow` / `syncFailed` 从 12 个 locale 一并删除，保留 `sourceOutOfSync`
     与 `syncError`，`check:i18n` 的 key 集合重新回到一致。
- **验证（实跑）**：`GhostPluginCard.test.tsx`（57，含「漂移只提示、不出现同步按钮」与
  「失败原因可见」两条）、`mekaDevPlugins.test.ts`（22）、
  `pnpm --filter desktop exec vitest run src/renderer/features/plugin/__tests__/`
  → 32 files / 680 passed / 1 failed（`GhostPluginPage.navigation.test.tsx`
  「prefetches only a sustained hover…」；已用 `git checkout` 还原本次改动的两个 Renderer
  文件在同一 HEAD 上复跑，**同样失败**，属本机存量问题，见根 `AGENTS.md`「审查与问题范围」）；
  `pnpm --filter desktop run typecheck`、`pnpm check:i18n`（17670 key 一致）、
  `pnpm check:i18n-glossary` 通过。
- **未验证 / 风险**：① Light/Dark 与 12 语种**人工目检**未做（视觉上只新增「尚未同步」一行
  提示与失败原因两行小字，卡片与栅格布局保持既有样式，复用既有语义 token 与间距体系）；
  ② 真实 MCPRouter 的 404/405 与超时端到端未实测（分类逻辑由注入 client 的单测覆盖）；
  ③ 卡片布局只做了类名与既有栅格测试核对（本轮已回退等高改动，jsdom 不计算布局）；
  ④ `GhostPluginPage.navigation.test.tsx` 的「prefetches only a sustained hover…」用例在本机
  基线（未含本次改动）同样失败，属存量问题，未纳入本次范围（见根 `AGENTS.md`
  「审查与问题范围」）。

### 6.71 2026-11-18 开发插件打包弹窗把**回退版本**当成「更新」上传，服务端 409 把响应体 JSON 原样抛给用户（已修）

- **症状（用户实测）**：本地源码 v1.0.65、MCPRouter 线上当前为 v1.0.66 时，弹窗同时显示
  「将上传版本 v1.0.65 / 当前运行 v1.0.61」与「MCPRouter 当前为 v1.0.66，将发布 v1.0.65」，
  上传按钮可用；点上传后被服务端拒绝，toast 原文是
  `MCPRouter upload Meka Plugin failed (409): {"error":"This plugin version is already published"}`。
- **根因（两条）**：
  1. Renderer 只用 `uploadInfo.existing.currentVersion === uploadInfo.version` 判「同版本」，
     其余一律当「更新」——于是本地版本**低于**线上已发布版本时也发起上传。MCPRouter 的
     Release 不可覆盖，回退发布必然 409。
  2. Main 的 `uploadMekaPlugin` 没有「目标版本必须高于当前发布版本」的前置校验；并且
     `MekaRouterRequestError.message` 把响应体切片（含 `{"error": …}` 包装）一路带到 Renderer
     的 toast，用户看到的是 JSON 而不是该做什么。
- **改动**：
  1. `apps/desktop/src/shared/mekaDevPlugin.ts` 新增 `compareMekaPluginVersion`（按点分段数值
     比较，`v` 前缀／前导零不影响；非数字段按 0，因此**不能**用返回值 0 判「同一版本」，
     字符串相等才是）。Main 与 Renderer 共用这一个比较，不新增依赖。
  2. Renderer 三态（`MekaDevPluginPackageDialog.tsx`）：更高 → 保留既有更新确认；相等 → 走
     既有「仅同步权限」（原逻辑不动）；更低 → **上传按钮 disabled** + 红字可操作文案
     `publishVersionTooOld`（说明当前线上 vX、本地要发布的是 vY、必须提升版本号，不编造
     下一个版本号），不再显示「将发布更低版本」这种自相矛盾的更新提示；「打包到本地」在
     回退状态下仍可用。不同字符串但数值段相同（如 `1.0.0-beta` 与 `1.0.0`）仍按「更新」
     处理——只有能证明更低才拦，不改旧行为。
  3. Main（`main/meka-settings/routerService.ts`）：`uploadMekaPlugin` 拿到 `existing` 后，
     目标版本低于 `currentRelease.version` 时**不发起上传请求**，抛
     `MEKA_ROUTER_VERSION_NOT_NEWER`（message 同时给出当前线上版本与目标版本）；上传 409
     `already published` 映射成 `MEKA_ROUTER_VERSION_ALREADY_PUBLISHED`（其它 409 仍是
     `ALREADY_EXISTS`）。`routerClient.readError` 从回包体里只取 `error` 文本
     (`MekaRouterRequestError.errorText`)，message 不再带 JSON 包装。两个新码登记在
     `shared/ipc-errors.ts` 的 `MEKA_ROUTER_ERROR_CODES`，沿用既有 `MEKA_ROUTER_*` 风格。
  4. 上传失败 toast 按稳定码走本地化文案（`publishVersionTooOld` /
     `publishVersionAlreadyPublished`），其余失败仍显示 Main 的说明（网络、未知原因信息更多）。
  5. i18n：两个新文案落到全部 12 个 locale（MCPRouter 保持专有名词原样；de / es / fr /
     pt-BR / pt-PT 本次给出真正译文，未沿用该子树既有的英文回退）。
  6. 事实文档：`docs/dev-rules/plugin-security-and-authoring.md` §4.1 与
     `docs/dev-rules/meka-whitelist-verification.md` WL-9 第 5 条同步改写为三态 + 前置拒绝 +
     409 稳定码口径。
- **边界（有意）**：判据只有「低于 current 一律禁止」。即使该低版本历史上**曾经**发布过
  （MCPRouter 上历史 Release 不可变，但 `current` 只指向最新），本轮也不放行回退发布；
  回退内容的再次上线只能把插件版本号提升到 current 之上重新发布。另：`expectedCurrentReleaseId`
  的并发前置仍先于版本判定，两者都失败时用户看到的是 `PRECONDITION_FAILED`（预览已过期）。
- **验证（实跑）**：`pnpm --filter desktop exec vitest run
  src/renderer/features/plugin/__tests__/MekaDevPluginPackageDialog.test.tsx
  src/main/meka-settings/__tests__/routerService.test.ts
  src/main/meka-settings/__tests__/routerClient.test.ts` → **3 files / 74 passed**；
  `pnpm --filter desktop run typecheck` 通过（main 6391 + renderer 4571 文件）；
  `pnpm check:i18n`（**17672 key** 一致，警告为既有「与默认语言相同」清单）、
  `pnpm check:i18n-glossary`（35 条已裁决术语无新增违规）通过。
- **未验证 / 风险**：① 真实 MCPRouter 的 409 端到端未复测（本地版本回退后服务端行为未知，
  客户端已在上传前拦住；映射逻辑由注入 client 的单测覆盖）；② 「预览后该版本被另一处发布」
  的并发窗口无法本机复现，只由错误码映射单测覆盖；③ 新增红字文案的 Light/Dark 与 12 语种
  **人工目检**未做（只复用既有 `--error-fg` 语义 token 与既有 11px 排版，无新增布局）；
  ④ 回退状态下权限下拉框仍可改但上传禁用（本轮只改上传路径，未改权限同步入口）。


### 6.72 2026-11-18 Meka 插件页收口：卡片回到「只加元素」、面板入口回上游语义、恢复被误删的来源文案（已修）

**背景**：用户指出 Meka 插件卡片与 Cindy 上游原版差距过大、且在详情页点「打开界面」后看不到面板
（实际已停靠进右侧栏）。核对上游后发现：面板停靠右侧栏**就是上游默认行为**（上游没有独立「打开界面」按钮，
面板型插件的主动作即 `openPluginInSidebar(ghost,'panel')`），Meka 后加的独立按钮与措辞造成了期望错位；
另外我们上一批顺手改动还误伤了共享卡片的既有来源文案。

**改动**：
1. **卡片只加元素、不改通用样式**：`GhostPluginCard` 骨架与上游一致（`article` 尺寸/间距/图标/内容列/
   右列 primaryControl 位置）；Meka 增量信息（来源标记、「同步失败」、「源码 vX，运行中 vY，尚未同步」、
   同步失败原因、「打包」）改为标题行小标签与元信息行行内小字/图标按钮，正常态与上游等高。曾短暂引入的
   栅格 `items-stretch` / `h-full` / `auto-rows-fr` 已全部回退（净零）。
2. **修复共享卡来源文案丢失**：`installationLabel` 恢复对 `sourceLabel` 的回退；`plugins` 页已装卡恢复
   `sourceLabel` 传参；Meka 侧改由独立 `sourceTag` 承担标题行徽标，避免同一来源在标题行与元信息行重复。
3. **面板入口回上游语义（方案 A）**：详情页**删除**独立「打开界面」按钮，面板型插件主动作统一为
   「使用面板」，与卡片主动作共用 `useGhostPanelLauncher`。`openPanel` 返回可判定结果
   （`modal` / `docked` / `page` / `unavailable`）：停靠成功 toast「已在右侧栏打开」，失败 toast 可读错误；
   不再 `.catch(() => undefined)` 静默吞错。上游「停靠到右侧栏」的默认行为保持不变。

**验证**（提交前统一跑）：`GhostPluginCard.test.tsx` 58 passed；`GhostPluginPage.navigation.test.tsx`
132 passed + 1 既有失败（sustained-hover 预取用例，回退本次改动同样失败）；`pnpm --filter desktop run typecheck`、
`pnpm check:i18n` 通过。**未验证**：Light/Dark 与 12 语种实机目检；`ui:check --changed` 因存量 `UNCOVERED`
列表退出码 1。

### 6.73 2026-11-18 Meka 渠道账本参与发布来源判定：MCPR 装的插件不再出现「发布插件」（已修）

**背景**：`publishingSource` 的投影只读 Cindy 账本（`plugin-market/ledger.v1.json`），而 Meka 渠道
（MCPRouter）的安装只写 `plugin-market/meka-ledger.v1.json`。Cindy 账本里没有这条记录时，实例注册表
里的 `source:'manual'` 被投影成 `local`，详情页因此出现「发布插件」按钮（用户实测截图）；反过来若
来源被记成 `market`，又会因 Cindy 账本无记录落到 `unavailable`，本地分享／本地更新语义连带失真。

**改动**：
1. **判定链**：`projectPluginPublishingSource` 增加第四参数（第二渠道账本懒读取器）。先查 Cindy 账本；
   仅当它 `absent` 时才读 Meka 账本。命中 `found` 且 `installed:true`、`source:'market'`、root
   namespace（`public` 不带组织；`personal` 的自然人 id 不视为组织身份）、同 ghostId、与已批准
   receipt 相同包 sha256、实例未绑定冲突 `pluginId` 时，投影成
   `{ kind:'public-market', pluginId, channel:'meka' }`。
2. **共享类型**：`InstalledGhost['publishingSource']` 的 `public-market` 变体加可选 `channel?:'meka'`
   （缺省 = Cindy 渠道）。**复用 `kind` 而不新增 `meka-market`**：现有消费方（本地更新覆盖、本地分享、
   发布入口、安装来源标签）都按 `kind` 判定；新增 kind 会让 `GhostPluginDetailView.tsx` 的
   `kind !== 'public-market'` 判据把 Meka 市场安装当成「可本地更新覆盖」，属真实回归，且该文件由并行
   改动负责。`channel` 只做渠道区分，不改既有语义。
3. **fail-closed**：任一侧账本 `invalid`（文件存在但不可读／不合法）或读取抛错 → `unavailable`；
   Meka 账本有记录但对不上这次已批准安装 → 同样 `unavailable`（既不冒充市场安装，也不退回 `local`）。
   两边都无记录时既有语义不变（`manual` / `agent-forge` 仍 `local`，`legacy` 仍 `unavailable`）；
   `agent-forge` 显式自测安装与 `namespace:'local'` 的本地开发副本不被 Meka 账本覆盖。
4. **接线**：`index.ts` 的 `sourcesForInstance`（逐实例实时查询）与 `prepareListingSources`（列表快照，
   `isCurrent` 同时核对两份账本）都接入 Meka 账本；Meka 账本读不到时只让依赖它的实例 fail-closed，
   不连带作废 Cindy 已确认的来源。
5. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` §5.3 补充两渠道来源事实合并规则。

**验证**（定向，未跑提交前门禁）：
`vitest run src/main/cindy-brain/__tests__/pluginPublishingSource.test.ts` → 1 file / **12 tests**
（计数为第九轮同步收口后按文件实计：10 个 `it` 声明 + 1 个 `it.each` 展开 2 例；2026-11-18 首次记录为
11 tests。第九轮 UU 收口曾丢失 Meka 账本行为用例，随后按 `HEAD` 恢复 —— 现该 describe 共 5 例，含 reviewer
点名的 4 个 Meka 用例：账本记录匹配 → 市场安装 / invalid 与读取抛错 fail-closed / 记录不匹配不退回 `local` /
Cindy 有记录时不读 Meka；另补入上游新增的 display-source 用例）
（Meka 匹配 → 市场安装；`invalid`／抛错 → `unavailable`；两边无记录 → `local`；记录不匹配不退回
`local`；Cindy 有记录时不读 Meka；以及两处生产接线的源码级 guard）。
**未验证**：`pnpm --filter desktop run typecheck`；`GhostPluginPage` / `GhostPluginDetailView` 等 renderer
测试与实机目检（renderer 由并行改动负责）；i18n / dev-docs 门禁。

**遗留（未在本次范围）**：
- Renderer 展示：Meka 渠道安装现在与 Cindy 市场安装同 `kind`，`ghostPluginViewModel` 的来源标签会是
  `publicInstall`、`ghostFallbackDisplayAuthor` 会取不到 manifest author。要显示 Meka 渠道专属文案需
  renderer 读 `channel:'meka'`（本次未改 renderer 页面）。
- `plugin-contributions/prepared.ts` 的 Host 发布准备入口仍只按 Cindy 账本 + `kind` 判定：Meka 渠道
  安装目前仅靠 renderer 隐藏「发布插件」入口挡住。建议 main 侧对 `channel:'meka'` 显式拒绝——跨渠道
  发布属产品边界，需要单独裁决后再改。

### 6.74 2026-11-18 Meka 插件页列表误用 Cindy 渠道快照导致列表偏少（已修）

**背景**：Meka 插件管理页的目录快照由 `pluginCatalogMemory.readLocalPluginSnapshot` 读取，但该函数硬编码
`window.electronAPI.pluginMarket.snapshot()`（Cindy 渠道）；Meka 渠道的 `mekaPluginMarket.snapshot()`
（preload `preload.ts:1914`，IPC `meka-plugin-market:snapshot` → `plugin-market/registerIpc.ts:433`）
在 Renderer 从未被调用。Meka 页的列表与计数只来自这份快照（Meka 渲染分支不渲染分页的
`PluginCatalogBrowser`），所以看到的是 Cindy 目录；原有守卫只扫 `GhostPluginPage.tsx`，看不到 `lib/` 里的旁路。

**改动**：
1. **目录快照按 surface 选渠道**：`pluginCatalogMemory` 的缓存槽改为按 `[target, surface]` 分区，槽内
   `surface` 是快照读取的唯一渠道来源；`readLocalPluginSnapshot` 改走
   `pluginMarketApiForSurface(memory.surface, window.electronAPI).snapshot()`。Meka 页创建缓存时传
   `'meka'`（调 `mekaPluginMarket.snapshot`），`plugins` 页、远端目录页与登录预热继续传 `'plugins'`
   （Cindy 渠道，行为不变）。同一 owner 下两个 surface 的 `snapshot` / `snapshotFlight` / `snapshotAt`
   不再共用——先打开的页面不会决定另一个页面的数据。
2. **守卫与回归**：`pluginMarketSurface.test.ts` 从只扫 `GhostPluginPage.tsx` 扩展为扫页面 + `lib/**`
   生产源码：直接 `window.electronAPI.<渠道>.<method>` 调用必须命中每文件显式白名单，`snapshot` 一律
   不得在适配器之外出现（两条渠道都覆盖）；`pluginCatalogPrewarm.test.ts` 用 mock electronAPI 断言
   Meka surface 调 `mekaPluginMarket.snapshot`、plugins surface 调 `pluginMarket.snapshot`，且两份缓存
   互不污染；`GhostPluginPage.navigation.test.tsx` 用真实 Meka 路由页面断言目录读 Meka 渠道、
   Cindy 缓存槽原样保留。
3. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` §4.2 写明目录快照按 surface 选渠道、
   缓存按 surface 隔离，以及 Meka 无等价端点的能力仍只服务 Cindy 面。

**验证**（定向，未跑提交前门禁）：`vitest run pluginMarketSurface.test.ts pluginCatalogPrewarm.test.ts`
→ 2 files / 10 tests passed；`vitest run GhostPluginPage.navigation.test.tsx -t 'Meka page catalog'`
→ 1 passed（其余 133 跳过）。**未验证**：navigation 全文件、`typecheck`、i18n。

**遗留（main 侧，未在本次改动范围）**：Meka `snapshot` 仍继承 `PluginMarketService` 的
`loadMaintenanceCatalog`（`service.ts:1275-1340`），只返回「默认目录 + 已安装核对」的维护型目录，
不是全量目录；`MekaPluginMarketApi` 也未覆写 `snapshot`（`api.ts:534`）。因此只换渠道只能让 Meka 页
读对渠道，列表仍可能比 MCPRouter 少。需要 main 侧为 Meka 提供全量目录读取（例如新增
`meka-plugin-market:query` 走 `mekaService().query`，或提供全量快照），Renderer 再按分页/全量消费；
另 `meka-plugin-market:snapshot` 未像 Cindy `plugin-market:snapshot` 那样传 `discoveryOnly`
（`registerIpc.ts:433-435` vs `241-248`），前台打开页面会顺带跑对账，建议 main 侧一并核对。

### 6.75 2026-11-18 Meka 渠道的 private/shared 发布在「全部插件」里被显示成「本地」（已修）

**背景**：用户实测 Meka 插件页「全部插件」里两个都还没安装的 Meka 市场插件：「Meka Docs」显示「公开」、
无标签；「Meka 提交」显示「**本地**」标签，元信息行写「本地 · Cindy Meka」。根因是两条渠道共用一套
来源分类：MCPRouter Meka 注册表的可见性只有 `private / public / shared`，Main 的
`MekaPluginMarketApi` 把它投影成协议 scope（`public → public`，`private/shared → personal`，
**永远到不了 `organization`**，见 `main/plugin-market/api.ts:558-565`）；而渲染层
`pluginPresentationOrigin` 对「不是 public/organization」的服务端来源统一返回 `local` ——
那条注释写的是 Cindy 渠道「个人发布不对外暴露」的封闭分类。Meka 渠道的 `personal` 是**已发布的
Meka 市场条目**，不是「从本机安装」，落到 `local` 是错标。

**改动**（只动 renderer 展示层、文案与测试；`main/plugin-market/api.ts` 的 scope 投影不动）：
1. **分类按渠道拆开**：`pluginPresentationOrigin(item, surface = 'plugins')` 增加可选 surface；
   `surface === 'meka' && scope === 'personal'` → 新分类 `personal-meka`。缺省仍是 Cindy 口径
   （`personal → local`），`public / organization / custom` 行为不变。
2. **文案**：新增 `settings.ghosts.page.origin.personal-meka`（卡片与徽标）、
   `settings.ghosts.market.scope.personal-meka`（市场详情元信息行）与
   `settings.ghosts.market.publisherDescription.personal-meka`（徽标 tooltip 与详情来源说明）
   三个 key，落全部 12 个 locale（zh-CN「Meka 私有」、lzh「Meka 私」，其余按各语言译
   Meka private；说明句「仅自己或指定成员可见」）。`PluginPublisherBadge` 增加
   `personal-meka` identity：Lock 图标，沿用 `local` 的中性 `--surface-chip` 配色，
   **不新增 design token**，Light/Dark 自动适配。
3. **调用点传 surface**：`GhostPluginPage.tsx` 的 `MarketPluginCard`（新增 `surface` prop，
   compact 与非 compact 两条渲染分支共用同一个 `origin`，不再各自重算）、`GhostPluginCard`、
   已安装条目的 `origin` 计算、「全部插件」的市场过滤、`MarketPluginDetailView`、
   `GhostPluginDetailView` / `PluginDetailHeader`（详情头部）。Meka 渲染分支传 `'meka'`；
   `plugins` 页、远端插件页与推荐位传 `'plugins'`（与缺省值相同，Cindy 展示一行未变）。分页浏览
   `PluginCatalogBrowser` 的 `scope` 参数把新分类映射回协议 `personal`，不把渲染层分类
   带进市场查询参数。
4. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` 新增 §1.3「来源展示分类」。
5. **测试**：`pluginMarketPresentation.test.ts` 锁定同一 personal scope 在 `plugins` 面 →
   `local`、`meka` 面 → `personal-meka`，以及 public 在 meka 面仍为 `public`；
   `GhostPluginCard.test.tsx` 用真实 `MarketPluginCard` 锁定两条 surface × compact 组合的
   标签（徽标与元信息行同源、不出现另一面的分类）。

**验证**（定向，未跑提交前门禁）：
`pnpm --filter desktop exec vitest run src/renderer/features/plugin/__tests__/GhostPluginCard.test.tsx`
→ 1 file / 62 tests passed（本次新增 4 条）。**未验证**：`typecheck`、其余 renderer 测试、
Light/Dark 与 12 语种实机目检、i18n / i18n-glossary 门禁；`pluginMarketPresentation.test.ts`
新增的 3 条用例未单独运行（同一函数已由上述卡片用例执行）。

**遗留（需要协议补字段）**：MCPRouter 只有 private / public / shared 三档可见性，协议投影把
private 与 shared 合并成 `personal`，客户端拿不到区分事实。所以本轮两者共用中性文案
「Meka 私有」，**没有**按「仅自己 / 部分可见」分别展示（MCPRouter 自己的权限页用的是
「仅自己 / 部分可见 / 公开」三档）。要精确区分，需要服务端在详情/列表投影里补一个可见性字段
（例如 `visibility: 'private' | 'shared'`），渲染层再把 `personal-meka` 细分为两种文案；
本轮不猜。另外 Meka 页的来源筛选目前只有「全部 / 公开」两档（`settings.ghosts.meka.origin`），
新分类暂不进筛选项。


### 6.76 2026-11-18 本地验收测试 PSB：启动期环境变量把正式 PSB 域名换成测试域名（已实现）

**背景**：Meka 插件包（`meka-submit` 0.12.5 等）把正式 Project Steward Bot 主机
`mekabot.meka.pawdy.fun` 硬编码在源码里，manifest 的 `network.hosts` 与
`network.secrets[].inject.hosts` 也只声明它；沙箱 renderer 只有 `window.cindy`、没有
`process.env`，插件自己无法读环境变量。维护者要求「默认读正式域名，启动时带环境变量在
运行时替换成 `mekabot-test.meka.pawdy.fun`，这样发布后也不用改插件」——即插件包保持正式
域名不变、发布后不再改，由 Cindy Host 在启动期做替换。

**改动**（只动 Cindy 仓；插件仓零改动）：
1. **新模块 `apps/desktop/src/main/cindy-brain/mekaPsbHostOverride.ts`**：环境变量
   `CINDY_MEKA_PSB_HOST` 的**白名单解析**（只接受 `mekabot-test.meka.pawdy.fun`；显式写正式
   主机等于没开；其它值 ignored + warn）、`rewriteMekaPsbHost`（只改写逐字等于正式 PSB 主机
   且 HTTPS 默认端口的目标）、`manifestDeclaresMekaPsbHost` 与
   `withMekaPsbHostDeclarations`（内存补声明，不原地修改入参）。纯函数、不依赖 Electron。
2. **启动期只读一次**：`cindy-brain/index.ts` 的 `mekaPsbHostOverrideHost()` 首次调用时解析
   （白名单外 warn、生效 info），结论同时交给两个消费者；未设置时为 null。
3. **dev 派生清单补声明**（`mekaDevPlugins.ts` 的 `createDevelopmentPackage`，install 与目录
   监听同步共用）：覆盖生效且插件声明了正式 PSB 主机时，给内存派生清单追加测试主机到
   `network.hosts` 与所有 `network.secrets[].inject.hosts`（正式主机保留，`gh-cli` 不补），
   源目录/源包/已发布包不动；补完后仍通过严格 `validateGhostManifest`。
4. **请求改写**（`networkSlot.ts` 的 `handleFetchRequest`）：命中「正式 PSB 主机 + HTTPS 默认
   端口」且该实例 manifest 已声明测试主机时改道，身份注入按改写后的 host 命中；重定向回到
   正式 PSB 主机同样改道；WebSocket 不动。日志只记 host + pathname。
5. **启动器透传**：`scripts/restart-desktop-remote.mjs` 的 `devEnvPrefix()` 白名单加入该变量
   （Windows dev 在新 cmd 窗口里跑，不透传则用户值进不去）。
6. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` 新增 §4.4（白名单、精确启动
   命令、只影响 dev 插件、未设置时零影响、派生包权限差异副作用、未验证项）。

**零影响证明**：未设置环境变量时，两个消费者拿到 `null` —— 派生清单走原对象、请求不改写，
测试 `mekaPsbHostOverride.test.ts`（off/formal/rejected 全部 host=null）、
`networkSlot.test.ts`（未设置时正式 PSB 请求原样派发）与 `mekaDevPlugins.test.ts`
（无覆盖时既有派生行为不变）覆盖。

**验证**（定向，未跑提交前门禁）：
`vitest run src/main/cindy-brain/__tests__/mekaPsbHostOverride.test.ts` → 1 file / 8 passed；
`vitest run src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts` → 1 file / 23 passed（新增 1）；
`vitest run src/main/cindy-brain/__tests__/networkSlot.test.ts -t PSB` → 5 passed / 200 skipped；
`node --test --test-name-pattern="PSB" scripts/__tests__/restart-desktop-remote.test.mjs` →
2 passed。**未验证**：`typecheck`、全量单测、`check:test-hygiene`、i18n、真实测试 PSB 端到端
（含真实 JWT 注入与部署方数据边界）；也**没有**重建/启动 dev 实例——`apps/desktop/.vite/build`
仍早于本次改动，必须按 §4.4 的命令 restart 一次才会带上新代码。

**风险 / 遗留**：① 覆盖启用后的下次 dev 同步会在更新确认里出现派生清单多出的那条已批准网络
主机（派生包摘要与已批准记录因此与源码不同；刻意、仅限设置变量的本地环境）；② 不做
`app.isPackaged` 门禁，安全性来自白名单取值 + 「只对声明了测试主机的实例生效」；③ WebSocket
来源不参与覆盖（当前 PSB 插件不用 WS），如以后需要必须在同一开关下补对称测试。

### 6.77 2026-11-18 Meka 开发插件同步按内容指纹幂等 + 市场安装的 PSB 测试域覆盖（已实现）

**背景（两个用户实测缺陷，同一天报出）**：
① 主进程日志每 3 秒一轮 `ghost updated { id: 'meka-dev-meka-p4-...', version: '1.2.3' }`，
Meka P4 面板一直「正在连接…」，`p4_status` 返回 `GHOST_ASLEEP`。根因链：`ghost.ts` 的
`callGhostTool` **每次工具调用**都 `await ensureMekaDevPluginsReady()` →
`MekaDevPluginManager.syncRegistered()` → 每个登记源无条件 `updatePackage()`（没有任何「源
没变就跳过」判断）⇒ 每轮都产生一次安装更新 → 面板 webview reload + 沙箱重启 → 在途工具调用
被 `pipeDispatcher.onRuntimeState` 收成 `GHOST_ASLEEP`。
② 市场安装的 `meka-submit` 0.12.6 仍打正式 PSB（`environment_check` 里 `/capabilities` 404）：
旧覆盖实现只在 **dev 派生清单**里补测试主机声明，而被改道的前提被写成「manifest 已声明测试
主机」；普通/市场安装的 manifest 只声明正式主机 ⇒ 不改写、身份注入也不命中。

**改动（只动 Cindy 仓；插件仓/PSB/MCPRouter 零改动）**：
1. **同步幂等**（`apps/desktop/src/main/cindy-brain/mekaDevPlugins.ts`）：注册表新增持久化字段
   `syncedPackageSha256`（派生包内容指纹，复用 `fingerprintPackageContents`：排序条目名 + 逐
   文件字节，规避 JSZip 时间戳）。`sync()` 先打包算指纹：与登记相同且 `isInstalled()` 时只刷
   新 `status`/`updatedAt`/版本事实，**不调 `updatePackage`/`installPackage`、不调
   `onContentReloaded`、不写 `ghost updated`**；不同或旧登记无指纹才走原原子更新路径并在成功
   后写回指纹（含 legacy 迁移清理）。`install()` 成功写同一指纹，`remove()` 随登记删除。
2. **对账节流**：`syncRegistered()` 增加 3 秒内存级节流（复用同一次对账 promise/结果），
   `suspend()`（换 data owner）时清空；watcher 触发的 `scheduleSync`/`enqueueSync` 不走节流。
3. **请求改写判据放宽**（`mekaPsbHostOverride.ts` + `networkSlot.ts`）：生效条件从「目标逐字
   正式 PSB 主机 + HTTPS 默认端口 + manifest 已声明**测试**主机」改为「开关生效 + 目标逐字正式
   PSB 主机 + HTTPS 默认端口 + manifest 声明了**正式** PSB 主机」；市场安装因此可被改道。
4. **运行时等价声明**（新纯函数 `withMekaPsbHostRuntimeDeclarations`）：开关生效且清单声明
   正式 PSB 主机时，覆盖主机在运行时等价于该实例已声明/可注入 host，同一判据用于
   `networkSlot` 的出网白名单（含 nodeAuth 声明判定与重定向逐跳）、每条凭证的注入 scope 与
   `connectionAudienceResolver` 的 `allowedHosts`（`loadConnectionAudienceResolver` 新选项
   `mekaPsbHostOverride`，由 `index.ts` 启动期解析值注入）。**只改运行时视图**：manifest、
   批准记录、回执与包字节都不动，其它 host 的注入面不放宽。
5. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` §4.1 补同步幂等/节流条款，
   §4.4 改写覆盖范围（dev 派生包 + 市场安装）、身份注入与零影响口径。

**零影响证明（未设置 `CINDY_MEKA_PSB_HOST` 时逐字节等价）**：
- `mekaPsbHostOverrideHost()` 返回 null → `networkSlot` 的 `mekaPsbOverrideHost = null`，
  `rewriteMekaPsbHost(target, null)` 返回**同一个 URL 实例**（不改写、不记日志）；
  `withMekaPsbHostRuntimeDeclarations(declaredHosts, null)` 返回**同一个数组引用** ⇒
  `hostDeclared`/`nodeAuth` 判定与 `injectSecrets` 的 scope 逐字节不变。
- `loadConnectionAudienceResolver` 的 `mekaPsbHostOverride` 为 null ⇒ `allowedHosts` 与以前
  **同一个数组**；resolver 的其它分支（org market / forge / mivo-canvas / Meka 渠道）零改动。
- 同步幂等只依赖注册表里新增的可选字段：旧注册表没有 `syncedPackageSha256` 时下一次同步仍走
  原更新路径一次并补齐；写入的是原原子 install/update 路径，不改变批准、包格式或运行时形态。

**验证**（定向，未跑提交前门禁）：`vitest run src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts`
→ 通过（新增同步幂等/指纹持久化/节流用例，更新注册表形状与「内容变了才更新」的既有用例）；
`vitest run src/main/cindy-brain/__tests__/networkSlot.test.ts -t PSB` → 通过（新增市场安装
开关关闭/开启/未声明正式主机三态用例）；`vitest run src/main/cindy-brain/__tests__/connectionAudienceResolver.test.ts`
→ 通过（新增 `allowedHosts` 三态用例）。**未验证**：`typecheck`、全量单测、`check:test-hygiene`、
真实测试 PSB 端到端（含市场安装包 + 真实 JWT）；也**没有**重启 dev 实例做实测。

**风险 / 遗留**：① 同步幂等后「正在更新时」的在途工具调用仍可能收到 `GHOST_ASLEEP`——那是
真实内容变更导致的沙箱重启，本次不加重试；② 覆盖仍不做 `app.isPackaged` 门禁，安全性来自白名单
取值 + 只对声明正式 PSB 主机的实例生效；③ WebSocket 来源不参与覆盖（当前 PSB 插件不用 WS）；
④ dev 杠杆：dev 派生包仍会补声明测试主机（§4.4 已知副作用），市场安装不补声明。

### 6.78 2026-11-18 Meka 开发安装拿不到 Connection 身份 JWT（dev 插件 audience 用物理 runtime id）：新增 Meka 开发安装签发基座（已实现）

**背景（真实日志）**：把 `meka-submit` 0.12.8 作为 **dev 插件**装入后，提交流程里 Host 身份
签发被拒：

```
ghost Connection audience resolution rejected {
  ghostId: '_root__meka-dev-meka-submit-6953b2fd',
  pluginSlug: 'meka-dev-meka-submit-6953b2fd',
  reason: 'market-installation-missing'
}
ghost Connection audience resolution returned no result { host: 'mekabot-test.meka.pawdy.fun' }
```

结果 `environment_check` 报「Host 未返回响应」、台账未参与，用户看到「PSB 还是没通」；同一插件
按市场安装（0.12.6）是通的。根因两处：① `connectionAudienceResolver` 的既有基座全部要求市场／
Forge／Meka 账本记录，而开发目录装入只落 `_root__meka-dev-<pluginId>-<8位hex>` 物理副本，没有
任何市场记录 ⇒ 必然 `market-installation-missing`；② 即使放行，dev 实例的 `pluginSlug` 是物理
runtime id，audience 会变成 `xd:meka-dev-meka-submit-...`，与 PSB 侧配置的 `xd:meka-submit` 不匹配。
维护者裁决：**不要环境变量特例**——Meka 渠道的 dev 安装与市场安装一样具备身份签发资格；此前
「仅当 `CINDY_MEKA_PSB_HOST` 生效才放行」的方案整体作废，代码/测试/文档只保留渠道策略这一套。

**改动（只动 Cindy 仓；插件仓/PSB/MCPRouter 零改动）**：
1. **resolver 第四条基座**（`apps/desktop/src/main/cindy-brain/connectionAudienceResolver.ts`）：
   Cindy 账本无记录、实例是 root 的 `meka-dev-*` 时，满足以下**全部**条件即签发：
   ① 组织 membership（个人号仍拒绝）；② `parsePluginInstanceId(ghostId)` 的 namespace 为 null 且
   runtime id 以 `meka-dev-` 开头（带来 namespace 的同名实例不命中）；③ approved receipt 的包摘要
   存在且形状合法（`readApprovedPackageSha256`，与 Meka 渠道／Forge 基座同一份批准证据，不新增
   门槛）；④ 已装 `ghost.json` 的 `id` 与实例 runtime id 一致（沿用既有核对写法）；⑤ manifest 声明
   了至少一个精确 `oidc-token` 注入 host（不要求是 PSB 主机；JWT 仍只注入这些已声明 host）；
   ⑥ Host 的 Meka 开发注册表能把该 runtime id 映射回逻辑插件 id
   （`MekaDevPluginManager.logicalPluginIdForRuntime`，只读内存记录）。**id 形状本身不是资格**：
   结构解析（`meka-dev-<pluginId>-<8位hex>`）只用于拒绝日志
   （`logicalIdSource: 'parsed'` → `meka-dev-logical-id-unregistered`），不据此签发。
   audience 用逻辑插件 id（`<orgSlug>:<meka-submit>`）；`finish(manifest, audiencePluginSlug)`
   只改 audience，返回的 `pluginSlug` 仍是物理实例身份。
2. **接线**（`cindy-brain/index.ts`）：`loadConnectionAudienceResolver` 新增
   `mekaDevPluginLogicalId` 选项，接到 `MekaDevPluginManager.logicalPluginIdForRuntime(runtimeId)`
   （`mekaDevPlugins.ts` 新增的同步方法：只读内存 `records`，无 IO、不触发对账）。
3. **日志**：放行一条 info（`ghost Connection audience resolved`，含 `ghostId` / `pluginId` /
   `audiencePluginSlug` / `allowedHostCount` / `logicalIdSource: 'registry'` /
   `reason: 'meka-dev-install-eligible'`）；拒绝一条 warn
   （原 `reject()` 体系，新增 `meka-dev-logical-id-unavailable` / `meka-dev-logical-id-unregistered` /
   `meka-dev-install-not-approved` / `meka-dev-install-oidc-host-missing`）。不写 token/claims。
4. **文档**：`docs/dev-rules/plugin-security-and-authoring.md` §4 新增「`oidc-token` 的 Meka 开发
   安装基座」并同步 §4.4 第 5 条、日志与回归清单。

**安全边界（如实表述，2026-11-19 审查修正）**：这条基座**确实放宽了**一处口径——此前只有市场／
Forge／Meka 账本记录或可信随包种子能拿到企业 JWT，现在 Meka 渠道的**开发目录装入**也能；因此
不能写「没有放宽」。当前的收紧点与剩余边界：
- 可签发集合由 Host 的**开发注册表**定义（用户通过 Meka 插件页显式选择源码目录后由
  `MekaDevPluginManager` 登记），不再由 id 形状定义。手工导入的 `.cindy` 即使把 manifest id
  起成 `meka-dev-*` 也不签发（`meka-dev-logical-id-unregistered`），2026-11-19 起结构回退已从
  签发表决里移除，只保留在拒绝日志中；
- 未批准、无 `oidc-token` host、找不到逻辑 id 的 dev 实例一律拒绝；JWT 注入目标仍只认 manifest
  自己声明的精确 host；非 dev 安装的 reason 与日志逐字节不变；Cindy 渠道与上游口径不动；无
  `CINDY_MEKA_PSB_HOST` 依赖（开关只继续负责请求改道与运行时 host 等价声明）；
- **未核验**：注册表记录本身是 Host 本地事实（用户选择的开发目录），不含签名或发布者身份；
  也不核对 Meka 市场账本（dev 安装本来不写账本）。信任边界落在「用户亲手选择的开发源码目录」
  与「该安装已被用户批准」两条上，而不是 MCPR 发布权限；
- 启动早期（开发注册表尚未加载）的 dev 实例会 fail closed，下一次调用（`ensureMekaDevPluginsReady`
  对账后）恢复；不存在按结构猜测的窗口。

**验证（如实记录，2026-11-19 审查修正）**：
- 本次交付时实际跑过：`pnpm --filter desktop exec vitest run
  src/main/cindy-brain/__tests__/connectionAudienceResolver.test.ts src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts`
  → 2 files / 75 tests passed；`pnpm --filter desktop run typecheck` **PASS**（main 6393 + renderer 4571 =
  10485 个文件，exit 0）；`pnpm check:test-hygiene` **PASS**（基线随之收紧到 353 files）。
  此前提交说明里「未验证 typecheck / check:test-hygiene」的写法不准确：两者当时都已跑过并通过。
- 2026-11-19 加固后重跑：`connectionAudienceResolver.test.ts` → 51 tests passed（结构回退已改为
  「形状合法但注册表无记录 → `meka-dev-logical-id-unregistered` 拒绝」用例）；
  `mekaDevUpdateLifecycle.test.ts` → 4 tests passed（本次同批修复的运行实例生命周期回归）。
- **未验证**：全量 `pnpm test:unit`（迭代期未跑）；真实 PSB 端到端（dev 安装包 + 真实 JWT + 台账参与）；
  也没有重启 dev 实例实测（`apps/desktop/.vite/build` 早于本次改动，需按 §4.4 命令 restart 一次）。

**风险 / 遗留**：
① 该基座只按「root + `meka-dev-` 前缀 + 已批准 + 声明 oidc host + **开发注册表命中**」判定，不额外核对
Meka 账本（dev 安装本来不写账本）；注册表是 Host 本地事实，信任边界是「用户亲手选择的开发源码目录 +
该安装已被批准」，不含发布者签名；
② 启动早期（owner 提交完成前）开发注册表尚未加载时 fail closed（拒绝日志
`meka-dev-logical-id-unregistered`）；`stableOwnerPostCommitTask`（owner 提交后）与工具调用前的
`ensureMekaDevPluginsReady` 都会执行 `syncRegistered` 对账，之后恢复；不再有按 id 结构猜测的签发窗口；
③ 真实测试 PSB 的 audience 校验仍以部署方配置为准。

### 6.79 2026-11-18 dev 目录同步热更新后旧运行实例未退役，`/kv` 永久 403（已修；2026-11-19 审查补齐生命周期同口径与生产判据回归）

用户在会话进行中修改 Meka 开发插件源码触发自动同步，随后该会话的工具调用持续返回
`STATE_UNAVAILABLE`，插件自报「读取运行账本失败：GET /kv 被宿主拒绝（HTTP 403）」，
连试两次仍 403，只有重启 Cindy 才恢复。日志证据：`main-2026-11-18.log` 中
`Meka development Plugin sync failed`／`ghost updated`（如 22:49:44 的
`meka-dev-meka-submit-6953b2fd`）之后，会话后续调用反复 `STATE_UNAVAILABLE`，期间没有
任何 `ghost sandbox restarts for the updated install` 或 `spawn ghost sandbox` 记录。

根因是 `cindy-brain/index.ts` 里 dev 更新路径（`updateDevelopmentPackage`）用**逻辑
runtimeId**（`meka-dev-*`）去停 `GhostRuntime`／`GhostNodeRuntimeBroker`／
`GhostAgentSlot`，而开发副本固定落 root，这三处生命周期账本键都是物理实例键
（`_root__meka-dev-*`）⇒ 停止全部落空。更新事务提交后 receipt 换新，`cindy-ghost://`
分区名（`owner:mode:ownerKey:storagePart:receipt:<hash>`）随之改变，旧沙箱却仍在
`running` 并服务活跃会话；协议目标守卫按 `installedGhostMutationTargetToken` 判旧注册
「目标已变」，`/kv`（以及同源 `/secrets`、`/oauth`、`/connections`）持续 403，直到重启
后才按新记录注册。市场/普通插件更新路径一直使用 `installedGhostStoragePart`，因此只有
dev 目录通道受影响。

修复分两批：
1. **2026-11-18 代次退役**：dev 更新路径改用 `installedGhostStoragePart(previousGhost)` 停旧
   代次并在更新成功后按同一键 `resetFuse`；管子派发器新增代次对齐
   （`GhostRuntime.isCurrentInstall`：沙箱报 `running` 但不是当前安装记录时先 `spawn`），
   让活跃会话在下一次调用自动 rebind 到新实例。
2. **2026-11-19 审查补齐「与市场更新同口径」**：dev 更新此前只 `runtime.stop` +
   非 await 的 broker `stop`，没有 `await stopPluginAppInstance` / `stopAndWait`，也没有
   清理 errand 槽、暂停浏览器扩展槽。现在与市场更新（`applyMarketGhostUpdate`）逐项对齐：
   先 `getGhostBrowserExtensionSlot().prepareUpdate(instanceKey)` 暂停并在途作业结束 →
   `runtime.stop` → `await stopPluginAppInstance(instanceKey)` →
   `await getGhostNodeRuntimeBroker().stopAndWait(instanceKey)` → 清 `GhostAgentSlot` 与
   `GhostErrandSlot` → `manager.update` → `resetFuse` / `spawnIfResident`，`finally` 释放
   浏览器扩展槽（失败路径同样释放，旧版本恢复 resident）。

安全语义不放宽：目标守卫仍按 owner／目录／物理实例键／批准 receipt／namespace 的当前目标
令牌判定，换账号、换实例、卸载或旧 receipt 仍 403；更新后第一次调用可能因旧代次被收成
`GHOST_ASLEEP` 而需重试一次，但不再有长期失败。

回归测试（`apps/desktop/src/main/cindy-brain/__tests__/`）：
- `mekaDevUpdateLifecycle.test.ts`：抽取并**执行生产** `updateDevelopmentPackage`，锁住按物理
  实例键停旧代次、以及「浏览器扩展槽暂停 → 停沙箱/等退出 → 清 Agent/errand 槽 → 提交更新 →
  释放浏览器扩展槽」的不可交换顺序（失败路径锁「旧版本恢复 resident + 槽位释放」）；
  `/kv` 部分改用**生产** `setGhostKvStore` 回调（`captureTarget` / `isTargetCurrent`）与生产
  `createGhostProtocolTargetGuard`（`runtime/electronSandboxAdapter.ts`，真正产生 403 的守卫）
  驱动真实 `handleGhostKvRequest`，不再用手写同形谓词：更新后旧代次 GET/PUT 403、重绑新
  receipt 后 200/204；换账号、换实例、卸载仍 403。
- `pipeDispatcher.test.ts`：派发前代次对齐（沙箱报 `running` 但落后于当前安装记录时先重启）。
- 端点目标语义的既有回归仍是 `ghostProtocolTargetLookup.test.ts`（卸载／换账号／换实例），
  本项不重复声称覆盖它。

未做/未验证：真实 dev 实例上的重启内复验（用户正在用该实例跑 E2E，本轮不重启）；全量
`pnpm test:unit`（由维护者统一跑）。本项已在 `meka-whitelist-verification.md` 的 WL-9 登记
（不变量 7、门禁与实机验证步骤）。

### 6.80 2026-11-19 Meka 会话缺少「提交意图 ⇒ 插件优先」的硬顺序：新增注入段 `meka.submit-intent`（order 55）（已实现）

> **2026-11-30 注**：`meka-submit` 已重设计为单入口 `submit`，本节记录的是 2026-11-19 的段正文
> （「工具发现优先」）与当日依据，保留为历史；**当前正文与验证见 §11.44**。

**问题（真实会话，不是推测）**：会话 `4f09d41f-a5f7-4572-8fbd-a88cd81a4d76`（Pi harness，
Meka 项目 saga2，用户输入「帮我提交模块表定义」）里，系统提示**已经**带着插件花名册
（addendum 含 `meka-submit` 的 recall），但模型先跑了 **13 次 `bash`**（全盘 find 找 memory、
探测 p4 CLI）、**2 次 `read`**、**1 次 `grep`**（全仓 grep「模块定义」），**0 次**
`cindy_mcp_list_tools` / `ghost_info` / `ghost_call`，直到 turn 被 abort（转录末
`stopReason:"aborted"`）都没发出插件调用；thinking 原话已经知道「应该走 meka-submit 插件」。
同一 harness 里用户**明确点名插件**的另一会话第一反应就是 `cindy_mcp_list_tools` ⇒
**不是工具不可用，缺的是「提交意图 ⇒ 插件优先」的顺序规则**。

**修法（客户端注入层，Meka-only）**：`meka-injection` 在 order 空档 **55** 新增固定文本段
`meka.submit-intent`（文本唯一来源 `meka-injection/mekaPrompts.ts` 的
`mekaSubmitIntentPrompt`，marker `[MEKA_SUBMIT_INTENT]`），推入点
`mekaResolvePlan.ts` 的 `resolveBootstrapInjection`。内容四条：① 用户说「提交 / 提交代码 /
提交改动 / 提交服务器 / 推送建 MR」时第一步固定是工具发现（`cindy_mcp_list_tools` →
`ghost_info(meka-submit)` → `ghost_call` 调插件 `list_tools`），拿到流程前**禁止** p4/git CLI
探测与全仓 find/grep 猜要提交什么；② 提交对象是「已存在的改动」：P4 项目用 `meka-p4` 的
`p4_status`、远程 Git 项目用 MCPRouter 的 `mcpr-project-manager` 的 `git_status` 先定来源再谈
范围；③ 文件名词先在改动清单里模糊匹配，匹配不到问用户，不得全仓 grep；④ **插件缺失兜底**
（2026-11-19 终审补）：`meka-submit` 默认由 Meka 随包清单自动安装（包仍从市场下载，不随安装包分发）；自动安装失败/用户卸载后不装回，确认清单时没有该插件必须如实告知
用户并按用户确认改用本机 CLI/既有流程，不得假装插件可用，也不得把「提交」挡成死路。兜底与
①同句并入第 3 行，段总行数仍为 7，逐行散文契约与 §3.3 同步更新。

**边界与语义**：order 55 落在角色上下文（60）之前，**60 / 65 / 70 的数值与文本一个字符未改**，
新段与 order 65 一样不参与 I1 的「与重构前逐字节一致」对照；只在 `workspaceKind === 'meka'`
的 bootstrap（新建）路径注入，`resolveFrozenInjection`（resume 短路）仍 push 零个段落
⇒ **旧 Meka 会话前缀不变**，存量会话要等下一次新建任务才拿到该规则；非 Meka 会话零影响（I6）。
本层只加 prompt 顺序，不加任何 Host 门禁或工具权限变化（提交仍由插件自身的流程与既有审批约束）。

**回归测试**（`apps/desktop/src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts`）：
新增第 17 组 1 例（Meka bootstrap 前缀含该段、逐行散文契约（含插件缺失兜底的两句）、段内工具名先后
`cindy_mcp_list_tools < ghost_info < meka-submit`、`p4_status`/`git_status` 在场、段只出现一次且
在 `[MEKA_ROLE_CONTEXT]` 之前）；非 Meka 零写入用例追加 `not.toContain(marker)`；
order 表用例加入 `'meka.submit-intent': 55`。既有 60/65/70 的逐字节期望文本未改，三处
`opts.userPrompt` 全文期望只多出该段（取自共享构建器）。本次定向实跑：注入层 4 个测试文件
**55 例通过**、`tsc --noEmit -p tsconfig.main.json` **exit 0**、`pnpm check:test-hygiene` **PASS**。

**未做/未验证**：① 真机行为未验证 —— 这是 prompt 规则，模型是否真的按该顺序行动只能在真实
会话里观察，本批**未跑** `desktop:session-smoke`，smoke 也没有为该段加回显探针；② 缓存率未实测
（改动性质与 §4.x 前两批同源，前缀稳定但既有会话与新前缀不再命中同一缓存条目）；
③ 未新增独立 WL 编号 —— 本项按「注入链既有条目」登记在 `meka-whitelist-verification.md` 的
WL-11 代码锚点与 `meka-injection-layer.md` §3.3，白名单覆盖现状是「单测已落地、实机未跑」；
④ 全量 `test:unit` / `test:unit:related` 由维护者在交付时统一跑。

### 11.41 2026-11-23 删除「插件默认打开方式」与 Meka 面板呈现覆盖：插件界面完全回到上游

> 本条是**新条目**，不改写任何带日期的历史原句；§4.3 的旧口径已按本条更正。产品裁决：
> 「设置 → Meka 助理 → 插件默认打开方式」删除，插件的界面显示方式完全使用上游方式。

- **删除范围**：设置页的全局默认开关（`settings.meka.pluginPanel.*`）、插件详情「配置」区的
  「跟随默认／停靠在对话窗口／弹窗打开」三态选择器、有效呈现 resolver 与偏好 store
  （`renderer/lib/ghostPanelPresentationPreference.ts`）、全局页签投影收敛
  （`features/plugin/lib/panelTabProjection.ts`、`globalTabs.ts` 的 `[MEKA]` seam 与
  `setGlobalPanelAutoTabEnabled`）、`cindy-brain/GhostPanelModal.tsx`、
  `cindy-brain/ghostPanelBody.tsx` 的 `autoFocusWebview` 抢焦点分支，以及配套 12 语 i18n 键
  （`pluginPanel.*` / `panelPresentation.*` / `panelModal` / `closePanel`）。
- **保留的兼容面**：manifest 的 `panel.allowUserPresentationOverride` 仍被
  `shared/ghost.ts` 接受并校验（布尔值；`position:'tab'` 下仍拒装），只为存量已装插件
  （含 Meka P4）保留往返兼容；**宿主不再读取它决定界面**。已装插件无需重装、重确认或
  重新配置。旧 localStorage 键 `xdt:ghostPanelPresentation:v1` /
  `xdt:ghostPanelPresentationOverrides:v1` 成为孤儿数据，不主动删除（删键属数据操作）。
- **行为变化（有意）**：升级前把全局默认或某个插件设成「弹窗打开」的用户，升级后插件面板
  一律按 manifest 回到上游宿主（停靠面板 = 右侧栏全局页签；`position:'tab'` = 插件页
  宿主），不再出现 Meka Modal。Meka P4 声明了 `allowUserPresentationOverride: true`，
  升级后同样回到右侧栏页签，这是本裁决的直接结果。
- **作者契约**：`cindy-plugin-creator` 的 `SKILL.md` 与 `references/plugin-manifest.md`
  不再宣传该字段；`main/cindy-brain/forgeGuide.ts` 的 `MEKA_FORGE_GUIDE` 删除「面板呈现方式」
  小节，只保留 `mcpr`（4.25）与 `reveal`（4.26）。
- **白名单**：删除 WL-1.5 条目并写明理由，编号不复用；WL-1 的不变量与
  `desktop:ui-smoke` 清单同步去掉该能力（15 项 → 14 项，四卡检查改为三卡）。
- **验证（2026-11-23 实跑）**：
  - `pnpm --filter desktop run typecheck` → **exit 0**（`tsconfig.main.json` + `tsconfig.renderer.json`
    分片覆盖 10495 个文件）。
  - 定向与相关目录 vitest → **269 files / 3883 tests passed**（`src/renderer/features/plugin`、
    `src/renderer/features/right-sidebar`、`src/renderer/cindy-brain`、
    `src/renderer/components/settings` + `shared/__tests__/ghost.test.ts`）；其中
    `useGhostPanelLauncher` 5/5、`ghostPanels` 5/5、`globalTabs` 11/11、`ghost.test` 233/233、
    `GhostPluginDetailSections` 87/87、`GhostPluginPage.navigation` 134/134、`forge.test` 115/115。
  - `pnpm check:i18n` → **PASS**（12 语 17664 key 一致）；`pnpm check:settings-search` → **PASS**；
    `pnpm check:dev-docs` → **11/11 PASS**；`pnpm check:test-hygiene` → **PASS（353 files）**。
  - `pnpm test:unit:related`：两次全量运行暴露的失败项均已定位并修复 ——
    ① `sessionStorageRemoteHostId.test.ts` 的 `getDbClient` mock 每次返回新对象，被创建侧
    身份解析误判为「换账号」（17 例红）；改为稳定 client 后 **22/22**。
    ② `ghostOauthAccounts.test.ts` 的 identity 用例在残留 Electron 进程抢占 CPU 时 60s 超时；
    清理后 **111/111**。
    ③ `@cindy/maker-pi-manager` 的 `session-registry.test.ts` 用固定 5000 次 `setImmediate`
    等待真实 fs 链，在 Windows 慢盘上提前失败；改为真实时间上限后整包 **PASS**。
    按维护者要求，失败修复后只复跑失败目标，不再重复跑全量；最后一次合并全量运行未完成，
    因此**不写** `pnpm test:unit:related` PASS。
  - `pnpm desktop:ui-smoke` **未跑**（需要运行中的 Desktop 实例）；Light/Dark 与真实插件
    面板的实机目检也**未做**，登记为「未验证 + 原因」。

### 11.42 2026-11-23 声明 skill 的插件能力批准恒失败：纯状态写入不再要求技能快照源目录

> 本条是**新条目**，不改写任何带日期的历史原句。现象：Meka Docs 0.3.591
> （`agent.tasks: true` + `skill.items`）点「确认任务权限」弹「操作失败，请稍后重试」，
> 宿主日志留下 `approved skill snapshot is missing`。

- **根因**：`approveTaskCapability` / `approveUiCapability` 写 receipt 时只带 `relId`，
  没有 `skillSourceDir`；`GhostSnapshotWorker` 在 `lstat` 已有快照**之前**就判
  `!sourceDir` 抛错，已发布且指纹匹配的快照走不到 fast path；`write()` 在 receipt
  rename 前退出，批准不落盘。安装／更新／启停不受影响，因为它们本来就传源目录。
- **修复**：① worker 先按 receipt 校验已存在快照，只有确实需要重建时才要求源目录；
  快照缺失／不匹配且无源目录时仍 fail closed。② 两条批准路径统一经
  `GhostManager.approvalStateWriteOptions` 传当前安装目录，快照被外部删除时按批准
  receipt 逐字节校验后重建，不要求用户重装。
- **兼容面**：receipt schema、快照路径与指纹、manifest 校验、授权字段均未改；已装插件
  无需重装、重确认或重配，旧 receipt 按原语义读取；停用方向仍永远可成功
  （`setEnabled` 的 `requireSkillSnapshot:false` 未改）。
- **测试**：`ghostInstallReceipt.test.ts` 覆盖无 `sourceDir` 复用匹配快照、需要重建时
  fail closed；`GhostManager.test.ts` 覆盖任务批准落盘、快照删除后批准自愈、页面能力
  批准落盘。其中 store 用例在回退 worker 修复后实测变红，确认钉住原缺陷。
- **验证（2026-11-23 实跑）**：
  - `pnpm --filter desktop run typecheck` → **exit 0**（分片覆盖 10495 个文件）。
  - `pnpm test:unit:related` → **PASS**（`apps/desktop unit`，4 chunks，2036.8s）。
  - `pnpm check:test-hygiene` → **PASS（353 files）**；`pnpm check:dev-docs` → **11/11 PASS**。
  - 定向 vitest：`ghostInstallReceipt.test.ts` 49/49；`GhostManager.test.ts` 新用例 3/3。
  - 定向 `eslint` 只报 `GhostManager.test.ts` 既有的 4064/5172/6785 三处，均不在本次 diff。
- **未验证**：Windows 实机点击 Meka Docs「确认任务权限」的 UI 端到端未在本次跑（需要
  真实安装与账号），登记为「未验证 + 原因」。
- **白名单**：未新增／删除 Meka 能力，WL 清单不变。

### 11.43 2026-11-25 远程工作区（PSB 远程 Agent 会话）：第三种远端 transport `psb:` 与「Meka 助理 › 远程工作区」入口（2026-11-26 联调后回填最终行为）

**背景**：用户要求在 Cindy 左侧「Meka 助理」分类下新增「远程工作区」：从列出的工作区里选一个
（或当场建一个），选定后占用该工作区（无人占用时先弹一次占用确认，见产品规则 §2.3），会话跑在
PSB 远端客户端机器的**工作区目录**里。工作区、
占用（协作锁）、会话记录、字节流转发与串流中继都由 PSB 负责；Cindy 只做客户端。这是 Meka 私有
产品线在「远程能力」上的第二个外部后端（第一个是 MCPRouter），所以它按 transport 身份接入，
而不是按「另一种远程项目」接入。

**跨仓契约（稳定引用，不再引用不入库的协调流水）**：字段级正本仍在 PSB 仓根目录
`协作需求.md`；双方已确认的契约事实、`CINDY-RW-*` 最终结论（含已作废旧口径）与 Cindy 当前适配
状态，统一记在[PSB 跨仓契约摘要](../collaboration/psb-remote-workspace-contract.md)（脱敏、入仓，
是本仓文档的稳定引用锚点）。当地跨仓协调流水含本机路径与真实身份，已加入 `.gitignore` 不入库、
也不是事实源。**任何一侧都不能单方面改形状**：先改对方正本并双侧确认，再同批改本仓客户端与文档。

**本轮新增能力（Cindy 侧最终状态）**：

1. **`psb:<PSB sessionId>` 是第三种远端身份**，与 `mcpr:<instanceId>`、SSH host 并列；共享契约
   （`apps/desktop/src/shared/psb-remote-workspace.ts`）定身份前缀、PSB 路径与 DTO、IPC 通道与
   展示纯函数。`remoteHostId` 由 PSB 会话 id 拼成、Cindy 原样保存；`workingDir` 是虚拟引用
   （`/psb-remote/…`），不参与本机路径解析。
2. **PSB 客户端在 main**（`apps/desktop/src/main/remote-workspace/`）：
   - 鉴权 `psbAuth.ts`：宿主**直签** Cindy Connection JWT，与「Meka 提交 / 项目管理」同一条 OIDC
     链路，audience 复用现网 `<orgSlug>:meka-submit`（**不新增 audience**），只有组织成员可签，
     token 只在 main 内存缓存、不落盘、不进渲染层 / IPC / 日志；401 只重签一次。
   - 端点 `psbEndpoint.ts`：正式 / 测试部署，**复用 Meka 提交那条启动期环境变量
     `CINDY_MEKA_PSB_HOST`**（同一份白名单解析，不是第二个开关），HTTP / 两条 WS / 网页跳转一起
     改道，WSS 不做明文降级，PSB 下发的网页地址按生效站点根纠正主机。
   - HTTP 客户端 `psbClient.ts`：`/api/cindy/remote/**` 唯一出口，Bearer 只进请求头，401 只重签
     一次，网络失败与业务失败分开，409（占用 / 离线 / 未就绪 / 终态）分别可归因，统一失败形状
     `PsbRemoteFailure`；工作区单行 GET 在 Cindy 身份下恒 403，工作区事实只从**列表口**读。
   - agent-tunnel `psbTunnel.ts`：与 MCPRouter `agent-tunnel` **同一份帧契约**（`mode` 四选一且
     必须显式写，`bundleVersion` 只在 `cc-mgr` / `codex-appserver` 上且取自
     `CC_MGR_BUNDLE_VERSION`，**URL 固定带 `readyFrame=1`** 以启用就绪文本帧——PSB 0.1.159+ 引入
     `agent-tunnel.ready`，0.1.160+ 起改为 opt-in、默认不发（超时兜底保留给老服务端），关闭码
     `4003` / `4004`（含 JSON `cause`）与握手状态
     分类归因），`agent-tunnel.ready` 只做控制面、不进业务字节流；系统代理经
     `agentForUrl` 注入（与 HTTP 的 `outboundFetch` 同一份代理语义）。PSB 侧只换地址与鉴权
     （`Authorization: Bearer` 取代 cookie session）。
3. **IPC 面与渲染层单一入口**：共享通道常量分为两组——会话级 `PSB_REMOTE_CHANNELS`（21 条 =
   17 invoke + 4 推送 `workspace-changed` / `workspace-vcs-notice` / `sessions-rebound` /
   `pending-releases-changed`）与工作区级
   `PSB_ADMIN_CHANNELS`（8 条 = 6 invoke + 2 推送 `admin-context-changed` / `admin-stream-event`），
   合计 **23 invoke / 6 推送**。会话级 4 个串流 invoke（`STREAM_STATUS` / `STREAM_START` /
   `STREAM_STOP` / `STREAM_INPUT`）与 `STREAM_EVENT` 推送**已删除**（渲染层零消费，串流只走
   工作区级管理页通道；r10 死面清理）。渲染层只经
   `features/remote-workspace/bridge.ts` 的
   `PsbRemoteBridge` 访问；失败跨 IPC 用 **21 个** `PSB_*` 命名空间码（`ipc-errors.ts` 单表派生，
   单表 `IPC_ERROR_CODES` 是唯一手写清单；含 `PSB_WORKSPACE_NOT_READY` /
   `PSB_AGENT_UNSUPPORTED` / `PSB_WORKSPACE_MISSING` / `PSB_WORKSPACE_UNREACHABLE` /
   `PSB_WORKSPACE_ID_UNKNOWN` / `PSB_WORKSPACE_VCS_DIRTY` / `PSB_WORKSPACE_VCS_UNAVAILABLE` /
   `PSB_WORKSPACE_VCS_UNSUPPORTED` / `PSB_STREAM_NOT_ACTIVE` / `PSB_STREAM_NO_RUNNING_SESSION` /
   `PSB_STREAM_ACCESS_STARTING` / `PSB_STREAM_ACCESS_STOPPING`），渲染层按码翻译、不判 HTTP 状态。
   main 侧由 `remote-workspace/index.ts` 一处装配（HTTP 走 `outboundFetch`、WS 走
   `createOutboundHttpAgent`），推送只经 `push.ts`。
4. **串流观看端与交互**：main 在 `streamViewer.ts` 打开观看端 WS（客户端生成 UUIDv4
   `subscriberId`，一个观看端一个、重连复用；名额与浏览器共用、默认 4）；渲染层解析 **4 字节
   观看端信封**（`type(1)+flags(1)+seq(2)`）并把 H.264 载荷交给 WebCodecs（配置兼容 avcC 与
   Annex-B），用 push 式播放器画到 canvas。**串流是可交互观看**（不是只读）：指针 / 键鼠 / 滚轮经
   **工作区级** `admin-stream-input` 发到同一条观看端 WS，全屏时键鼠捕获并让 main 抑制宿主快捷键；
   上行只有 `{kind:'input'}`（不发 `open` / `close`，订阅 = 升级、退订 = 断开）。4004 按「结构
   前缀 + 是否收过帧」区分未就绪与慢订阅者；「进入页面不自动启动、离开自动停止」由用户手动启动。
5. **工作区级「远程工作区」页**：入口在会话标题行「…」之后的文字按钮，页签在插件页签同一排且
   全局单例；页面按**工作区**工作（不依赖当前任务 PSB 会话，任务终态 / 删除 / 切换不影响），
   单行页头（名称 → 模板 · 机器 → 占用，≤40px）+ 三分类（远程连接 / 版本控制 / 设置）+ 手动
   启动 / 停止 / 详情浮层 / 串流信息 HUD / 极简全屏 / 停止清屏；输入仲裁改由 **PSB 0.1.172 权限
   模型**判定（`role` / `takeover` 单控制者仲裁已取消），Cindy 默认允许交互并在失焦 / 退出全屏 /
   断连时补发 release-all。**读状态不订阅、不建会话、不占用工作区**：打开页签 / `adminContext` /
   `adminStreamStatus` 只借**观看端绑定**里的会话 id 做只读 HTTP，没有绑定就是未知。
   **串流观看端已改走服务接口（2026-11-26，PSB 0.1.172）**：`POST /api/cindy/remote/workspaces/
   :id/stream/subscribe` 返回**桌面访问会话** id，Cindy 用它起观看端，**不再创建「Cindy 观看端」
   内部 Agent 会话**（Agent 会话只装用户任务）；绑定落本机记录（JSON 键 `desktopSessions`），
   重复「启动」先读状态复用、失效再重新订阅，读路径不订阅不建会话。旧 PSB（端点 404/405/
   `UNSUPPORTED`）保留过渡回退，必须带 `purpose:'internal'` + 内部用途标题 + warn 日志，灰度面
   收窄后删除。工程细节见工程契约 §11.3 / §11.7。
6. **发送前透明重建与占用闸门**：PSB 会话终态（`stopped` / `failed`）不锁输入；用户下一次发送时
   主进程在同一工作区新建 PSB 会话、先落库新 `remote_host_id` 再推送 `sessions-rebound`，继续这一轮
   （远端原生上下文不延续、文案只写「可能不会延续」）。新建会话 / 启动串流都过
   `workspaceLock.ts` 的占用闸门（其它调用方 TTL 只缓存成功）；**每条用户消息发送前固定做权威
   校验**（读 PSB 会话行 + 工作区列表；mine 放行、**free 不占用**（返回 `PSB_WORKSPACE_NOT_OCCUPIED`，渲染层确认后显式占用并重试）、他人占用 / 离线 / 未就绪 /
   读不到一律不发送并给可行动失败；非 `psb:` 会话 0 次 PSB 请求）。占用无 TTL，退出登录不释放
   （见产品规则 §2.5）。
7. **maker-host 的接入形状**：`remote-session-routing.ts` 新增 `'psb'` 分类与
   `isTunnelRemoteSessionTransport`（隧道 transport 的公共门禁，不再由各钩子手写前缀判断）；
   `maker-host/psb-agent-tunnel.ts` 是三种 Harness 共用的唯一取 token 处；
   `maker-host/remote-tunnel-dispatch.ts` 是「transport → 字节流」的唯一分派点（本地 / SSH 是
   编程错误，不回落 SSH pool）。三种 Harness 的客户端实现与 `remoteTransportRegistry` 零改动；
   `psb:` 的 cwd 由 PSB 工作区决定（cc `'.'`、pi 不写 `cd`、codex `.`），不下发虚拟路径。
   **cwd 所有权收口（2026-11-26 独立审查修正）**：判定只在 `remote-session-routing.ts` 的
   `remoteSessionHostOwnsCwd`（内部走唯一分类器），由 maker-core `lifecycleHooks.prepareStartOptions`
   对**所有** `createSession` 入口打标（`maker-ipc/register.ts` 不再单独打标，否则 Goal 恢复 /
   IM / hook-control 冷启动会漏）；codex 的 `runtimeWorkspaceRoots` / named permission profile /
   `sandboxPolicy.writableRoots` 与 pi 的 `cd` 都按该标记处理。Codex 的 `psb:<sessionId>` 控制隧道
   在 data-plane transport 终态时经 `releaseTunnelCodexControlChannel` 释放（不再只靠流 close）。
8. **UI**：左侧「Meka 助理 › 远程工作区」节点与会话列表（状态标签 + 锁 + 网页图标按钮）、新建会话
   弹窗（选工作区 / 新建工作区两页签；行按在线 / 离线与占用分可选性，**无人占用先确认占用、mine
   直接可选、他人占用 / 离线禁用**）、草稿页位置渠道 + 工作区下拉（保持原布局，引擎与模型同本地
   任务在草稿页选）、三种外部条件的输入禁用（他人占用 / 客户端离线 / 未就绪）、会话页标题行末尾的
   「远程工作区」文字按钮与工作区级页签；文案走 i18n `remoteWorkspace` 命名空间
   （`SUPPORTED_LOCALES` 的全部 12 种语言）。
9. **文档**：新增产品正本 `docs/product-rules/psb-remote-workspace-sessions.md`、工程契约
   `docs/dev-rules/psb-remote-session-transport.md` 与脱敏协作文档
   `docs/collaboration/psb-remote-workspace-contract.md`；根 `AGENTS.md` 两条索引、
   `docs/dev-rules/repo-map.md` 行为导航一行、产品 / 工程规则 README、白名单 WL-30。
   文档不再引用不入库的当地协调流水。

**跨仓边界**：PSB 负责工作区与检出、协作锁、会话记录与状态、`agent-tunnel` 转发、串流中继与
输入授权（权限模型）、网页工作区 / 会话页签、归属与审计、统一错误码；Cindy 负责 UI、选择与占用
触发、本地会话行、三引擎隧道客户端、串流观看端与输入采集、鉴权签发与端点解析。**不恢复任何服务端
代码到本仓**：Cindy 只是 PSB 的客户端，不实现转发、不落会话数据。

**验证与证据**：文档侧 `pnpm check:dev-docs` 已实跑（本次修复后另行记录结果）；代码侧门禁
（`typecheck`、定向 vitest、`pnpm test:unit:related`）由实现任务在各自交付中实跑并登记，本条不代写
PASS。真机结论以产品规则 §8.2 与工程契约 §10–§12 为准（测试部署多轮：三引擎真实回合、串流首帧
与解码、4004 归因、终态重建、可交互输入 / 全屏捕获、极简全屏 + HUD、工作区级页面）；不入库的截图
与当地联调流水不作为引用锚点。

**2026-11-26 独立审查阻断项修复（本批，实现事实）**：9 个阻断项（就绪帧 opt-in、codex 虚拟 roots、
假阳性测试、fork 死代码、cwd 所有权旁路恢复路径、psb codex 控制隧道残留、pi 手写前缀分类、读路径
静默占用工作区、按标题认领观看端会话）的修法、测试证据与真机复测点见工程契约 §14 与产品规则
§2.4 / §2.6；定向 vitest（`remote-workspace/__tests__`、`maker-host/__tests__`、
`packages/maker-core` codex 用例）与 `desktop` / `@cindy/maker-core` typecheck 由本批实现任务实跑
（结果见对应交付说明，本条不代写 PASS）。

**2026-11-26 渲染层独立审查阻断项修复（本批，实现事实）**：7 项必修 + 6 项建议全部落地 —— 工作区
次要行「目录」前缀改 i18n（`remoteWorkspace.dialog.directorySecondary`，12 locale）、停止失败同样
清屏并复位（手动 + 自动停止，`remoteWorkspace.session.stopFailed`）、输入边沿经 `pump.sendEdge`
保序（先移动后按下）、`streaming` 只由首帧置位（PSB `active` 仅用于提示 / 详情，订阅成功到首帧显示
「已连接，等待画面…」）、psb 草稿收掉「另一台电脑上的模型」与本机引用目录（不伪造 `remoteHostId`）、
未选工作区用专用提示 key `remoteWorkspace.draft.selectWorkspaceFirst`、在途时工作区下拉整块禁用、
侧栏交接 effect 去重键改 `location.key`（跳过也消费 state）、放弃草稿一并复位 `explicitNoProject`、
侧栏进入草稿去掉 `replace`、`CONTEXT_CHANGED` 载荷带 `localSessionId` 供渲染层按窗口过滤、清理
12 个未消费 i18n key 与 glossary 中已不存在的 exempt。**同日复审补 5 项**：项目 picker 的源码快照
断言改为「条件集合」语义断言（旧字面量会红门禁）、被拒绝的 psb 换目标释放刚占用的工作区并提示
（`remoteWorkspace.draft.actionBusy`）、交接重进同工作区沿用已懒建的 `sessionId`、Codex 模型选择的
SSH 分支判据改 `sshRemoteHostId`（PSB 懒建 / 重试窗口不再静默丢弃）。测试证据：`vitest run
src/renderer/features/remote-workspace`（15 files / 144 tests）与 main + renderer remote-workspace /
草稿相关合并运行（29 files / 470 tests）通过；`pnpm --filter desktop run typecheck`、`pnpm check:i18n`、
`pnpm check:i18n-glossary` 实跑通过。真机复测点见产品规则 §8.2 与工程契约 §12.8。

**2026-12-03 Meka 工作区确认释放**：桌面 Main 使用 Connection 身份接入与网页共用的 PSB 收尾服务。
纯读占用与显式确认分离；确认绑定占用锁与本端见到的释放轮次，202 不等同于完成，未知结果不重放，
旧部署未注册路由不触发降级写入。草稿与归档的非收尾释放路径保留。
接口、兼容与合成 HTTP 验证见[传输契约 §4.2](../dev-rules/psb-remote-session-transport.md#42-meka-工作区确认释放)。

**2026-11-26 占用/释放版本控制检查（CINDY-RW-10，实现事实）**：PSB 0.1.180 起占用/释放恒成功并在
2xx `data.vcs` 带**建议性**版本控制通知（advisory：查看详情 / 一键清理（202 异步 + operationId）/
继续）；旧版 409 `WORKSPACE_VCS_*` 保留为兼容路径（retry / 旧 revert，无 force）。Cindy 新增
`shared/psb-workspace-vcs.ts`（形状 + action 白名单）、main `vcsNotice.ts`（同工作区路径 / body /
force 校验 + ≤32 有界缓存 + 广播）、`runWorkspaceVcsAction`（渲染层只传 kind）、
`renderer/features/remote-workspace/vcs/`（store + View/Host，二次确认与「清理已开始 + 刷新」），
12 locale `remoteWorkspace.vcs.*`。工程契约 §13.5、产品规则 §2.7、跨仓摘要 §2 `CINDY-RW-10` 已同步。
测试证据：`vitest run src/shared/__tests__/psbWorkspaceVcs.test.ts src/main/remote-workspace/__tests__/vcsNotice.test.ts src/main/remote-workspace/__tests__/psbRemoteVcsService.test.ts src/main/remote-workspace/__tests__/workspaceLock.test.ts src/main/remote-workspace/__tests__/psbRemoteIpcWiring.guard.test.ts src/renderer/features/remote-workspace/vcs`。

**2026-11-26 实例标签改显示工作区名称（用户实机反馈，实现事实）**：用户截图指出新建任务首页 / 草稿里的
具体实例标签显示 `打包机-11ae7ab5…`（客户端名-工作区短 id），要求「具体的实例显示为工作区名称即可」。
`psbWorkspaceDisplayName` 口径改为**工作区名称优先**（PSB `workspace.title`）：草稿页项目胶囊、选择
工作区弹窗行、草稿页工作区下拉主标题都显示名称（如 `saga2_project`）；名称 trim 为空才回退
`<客户端名>-<短 id>`，再回退短 id。列表次要行同步去重：目录与名称不同时显示
`目录：<directoryName>`（i18n key 不变），名称与目录同名（模板建出的工作区常态）退回 `clientName`，
同名工作区跨机器仍可区分，且不把同一个词写两遍。产品规则 §2.3 / §7-5 与迁移账本本条已同步。测试证据：
`vitest run src/renderer/features/remote-workspace src/renderer/__tests__/newMakerProjectPicker.test.ts`
（18 files / 257 tests）与 `pnpm --filter desktop run typecheck` 实跑通过；i18n 无新增 key。
**真机复测待做**（新建任务首页胶囊显示 `saga2_project`、选工作区弹窗主标题同名、缺名回退机器-短 id）。

**2026-11-27 实例名改显示工作区目录名（人工复测修正，实现事实）**：上一条的「主标签 = `workspace.title`」
在真机数据上仍显示模板名——`title` 与 `templateTitle` 同词，同一模板的多个工作区（`saga2_project-3` /
`saga2_project-4`）在主标签上完全一样。用户口径：工作区实例的显示名应该是工作区自己的名称（PSB
`directoryName`），不是模板名。实现：`psbWorkspaceDisplayName` / `psbWorkspaceRowDisplayName` 主标签
优先级改为 `directoryName`（trim 非空）→ `title` → `<客户端名>-<短 id>` → 短 id（新增
`psbWorkspaceInstanceName` 单点取实例名，管理页页头 / VCS 横幅共用）；新增
`psbWorkspaceTargetDisplayName(psbTarget)` 作为草稿页项目胶囊的唯一入口（接整个 PSB 目标载荷，路由
里不再手写第二份拼接）；`psbWorkspaceSecondaryText` 改为 **模板名 · 机器名**
（`psbWorkspaceTemplateMachineText`：去重、单行、中性 `' · '`、不翻译），不再输出「目录：<同一个
目录名>」（`directorySecondary` key 不再被引用），没有实例名时机器名含在主标签里也不再重复。管理页
页头主标题 = `directoryName`（缺失回退 `title`）、第二段 = `templateTitle · clientName`（去重），
不再有独立目录段；同名冲突消歧（主标题 + 次要行都撞才追加短 id）保留。**字段链路无需改协议**：
`RemoteWorkspacePickerCreated` / `psbTarget` / 路由 state / 草稿持久化本来都带 `directoryName`
（加性可空，旧数据缺失时回退 `title`），本批只补胶囊调用点。产品规则 §2.3 / §3 / §7-5 / §8.1 与工程
契约 §9.7 / §11.2 已同步。测试证据：
`vitest run src/renderer/features/remote-workspace src/renderer/features/cc-agent src/renderer/__tests__/newMakerProjectPicker.test.ts`
（158 files / 2284 tests 全绿）与 `pnpm --filter desktop run typecheck` 实跑通过；`pnpm check:i18n` /
`pnpm check:i18n-glossary` / `pnpm check:dev-docs` 实跑通过；i18n 无新增 key。**真机复测待做**（胶囊 /
选择器行 / 管理页页头显示 `saga2_project-3` 而不是模板名）。

**2026-11-26 订阅 409 `NO_RUNNING_SESSION` 的处置（真机事故修复，实现事实）**：真机在工作区访问
未运行时点「启动串流」只得到「串流失败：操作失败，请稍后重试。」（PSB 0.1.180 的 409
`details.code/state` 未被解析）。现在 main 把 `details.code='NO_RUNNING_SESSION'` +
`details.state`（`none`/`starting`/`stopping`/`stopped`/`failed`）解析成
`PsbRemoteFailure{ code:'PSB_STREAM_NO_RUNNING_SESSION', streamAccessState }`，按 state 跨 IPC 翻成
三条码（`PSB_STREAM_NO_RUNNING_SESSION` / `PSB_STREAM_ACCESS_STARTING` / `PSB_STREAM_ACCESS_STOPPING`）；
渲染层横幅给按状态分开的可行动文案（去 PSB 网页「远程控制」启动访问 / 等启动 / 等结束）+ PSB 中文
原话诊断行，`none` 家族给「在网页启动访问」（复用 `openWebWorkspace`），`starting` 自动重试一次
（~2s，不循环）。订阅前新增**非致命**的 `ensureWorkspaceAccess`（通用网页
`POST /api/remote/workspaces/:id/access/start` + 轮询 `GET /api/cindy/remote/workspaces/:id/access`
到 running，总预算 deadline 5s）：因 Cindy 的 Bearer 白名单尚未放行 `/api/remote/**`（恒 403），它当前
只预埋、不阻断，用户下一步仍是网页启动访问。12 locale 新增 4 个 `remoteWorkspace.admin.streamAccess*`
key。工程契约 §11.8、产品规则 §2.4 / §6、跨仓摘要 §1.6 / §3.2 已同步。测试证据：`vitest run src/main/remote-workspace/__tests__/psbClient.test.ts
src/main/remote-workspace/__tests__/psbWorkspaceAdminService.test.ts
src/renderer/features/remote-workspace/admin/__tests__/RemoteWorkspaceAdminPanel.test.tsx`。

**2026-11-26 复审收口（r1–r10 wave1，实现事实）**：会话级 5 条串流死面通道（4 invoke + 1 push）
已删，`PSB_REMOTE_CHANNELS` 由 17（14 invoke + 3 push）扩到 **21（17 invoke + 4 push）**（跨组集成
波次新增会话结束释放 3 个 invoke + 待释放账本变更 1 个 push，见工程契约 §16.4），加管理页 8（6+2）
= **23 invoke / 6 push**；
`ipc-errors.ts` 单表派生、`PSB_*` 23 码（第三轮复测新增 2 条「占用待确认 / 会话输出中禁止释放」），`PSB_FAILURE_DESCRIPTORS` 派生失败文案 / banner / VCS /
串流访问；`resolvePsbUrl` 是唯一出网 URL 判据（origin + 归一化 pathname + `/api/cindy/remote/`
前缀），VCS action 按 kind 走固定 path+method；agent-tunnel 就绪帧改**进程级能力探测** + 就绪期
有界回放，失败抛 `PsbTunnelError`；`createSession` 先读工作区再建、`getSession` / `ensureForSession`
如实 2 次 HTTP，`deriveRebindRequestId` 确定性去重键；管理页观看端多窗口 owner 引用计数 + frame /
cursor 定向 + 主动关闭补发 `closed(superseded/client-stopped)`，重启预检通过后原子替换、失败保留旧
连接；面板显式状态机 + 分类切换保活 + 首帧 20s watchdog；任务删除 / 正常退出应用时按规则释放 PSB 占用
（main 端口 + 渲染层事件账本，IPC 接线同批完成）；渲染层失败文案单源 `psbFailureText(t,error)`、
新建任务目标单判据 `resolveDraftTargetKind`、右栏页签单入口 `openRemoteWorkspaceAdminTab`。
详见工程契约 §9.7 / §11.3 / §13.4 / §13.5.3 / §15 / §16 与产品规则 §2.3–§2.7。

**2026-11-27 第二轮复审残余修复（wave2，实现事实，文档已同步）**：

- **失败码映射收敛为单表**：`PSB_FAILURE_DESCRIPTORS` 是唯一手写处（第三轮复测后 **23 行** = 23 个 `PSB_*` 码，
  新增 `PSB_WORKSPACE_NOT_OCCUPIED` / `PSB_AGENT_SESSION_ACTIVE`），
  `PSB_IPC_FAILURE_MESSAGE_KEYS`（旧名保留，由单表 `Object.fromEntries` 生成）/ 可写判据表 /
  串流访问分档 / `psbIpcCodeForFailure` 反查全是它的投影；`alsoPsbCodes`（历史别名）、
  `whenMessageKey`（AUTH 鉴别）、`writableReason` / `inputMessageKey` / `occupantName` 把原来散在代码
  if 里的判据登记成数据；本地诊断码（`PSB_PROTOCOL` / `PSB_UNKNOWN` / `PSB_AUTH_LOOP`）不入表；
  PSB 原始码反查 `psbFailureDescriptorForPsbCode` 供 main 账本失败码归一使用（工程契约 §9.2）。
- **字节工具三处合一**：`main/maker-host/mcpr-tunnel.ts` 已改 import `remote-workspace/wsFrames.ts`
  （`toBuffer` / `createExecByteStream`），MCPRouter 与 PSB 两条 WS 共用一份，不再有「第三份副本待切
  换」（工程契约 §15.5 / §16.3）。
- **会话结束释放收敛为 main 单权威**：删除由 main 的终态 observer 发起，渲染层
  `psbOccupancyRelease.ts` 降为旧 main / 旧 preload 的兼容账本（能力探测 `releaseWorkspaceForSession`）；
  **同工作区还有活动 `psb:` 任务时跳过且不入账**（`workspace-in-use`）；失败账本条目带
  `workspaceId`（重试按工作区直接释放、不依赖 PSB 会话行）、终止归因出账、带 dataOwner 印记
  （切号不替旧账号归还）；**重试前两道复核**（终局复审 P1）：会话被恢复成活动任务 → 只出账、
  不释放也不收隧道；读不到活动列表、或同工作区「是否在用」结论为 `unknown` → **保留条目**等
  下次重试（工程契约 §16.4 / 产品规则 §2.5）。
- **远程工作区归档保留占用**：本地任务归档只清状态缓存、收该任务的隧道，不调用 PSB 解除占用
  或停止会话；旧渲染层归档释放记录不再重投。删除、正常退出对活动任务的释放、用户显式解除
  及草稿创建失败回滚不变。无配置或协议变更；定向回归覆盖主进程归档 / 删除、旧 IPC 与账本
  重投、界面归档和草稿回滚。未联调真实 PSB。
- **待释放占用常驻提示条落地（T3）**：主窗右下角非阻塞提示，合并 main 账本与工作区级账本展示，
  计数徽标 + 最多 3 条原因 + 唯一「重试」与「关闭」（只隐藏当前这一批）；**展示按 `workspaceId`
  跨源去重**（main 条目优先，计数 = 可能被占住的工作区数；main 内部同一工作区取最近失败那条），
  「重试」先 main、再未被 main 覆盖的工作区级条目（不双打同一把锁）；main 账本的 PSB 原始失败码
  经共享单表 `psbFailureDescriptorForPsbCode` 归一，不在渲染层另抄码表；重试后仍失败用
  `releaseRetained` 文案；12 locale 的 `releasePending` / `releaseRetained` 已有
  （产品规则 §2.5 / §8.1）。**真机未验证**。
- **右栏页签落点收敛（T5）**：「+」菜单 / 空面板标签栏把显式落点交给单入口
  `openRemoteWorkspaceAdminTab`（`targetGroup`），组只由 `addRemoteWorkspaceAdminTab({groupId})`
  写一次；dock 展开判定按最终组，调用方不得事后 `setTabGroup` 覆盖（工程契约 §5 / §9.7；产品规则 §7）。
- **串流多窗口误杀与僵尸订阅（T1，2026-11-27 复审 P1）**：管理页 `streamStart` 发现已有健康观看
  连接（绑定上的 `viewerActive`）时**复用**（返回当前状态、不重连、不产生 `closed(superseded)`）；
  本端主动关闭的 `closed(client-stopped|superseded)` 只定向发给该 `viewerSessionId` 的 owner，
  `closed(superseded)` 在渲染层是**非终态**（同会话新连接继续送帧，保留画面）；`starting` 相位
  卸载的停止由 `ipc.ts` 的「启动在途停止」标记在启动落定时收掉，不留僵尸 owner / 观看名额；
  main 内部收尸补发的 `closed(client-stopped)` 不转发（`quietStreamStops`）。定向测试
  `streamOwners.test.ts` / `psbAdminStreamOwnership.test.ts`（真实 handler + 推送）；工程契约
  §11.3 / §15.3、产品规则 §2.4 已同步，**真机未验证**。
- **文档死引用清理**：`remoteWorkspace.admin.streamReasonNoStreaming` → 现存
  `remoteWorkspace.session.streamUnsupported`；`remoteWorkspace.input.occupiedByOther` → 输入禁用的
  真实映射（`PSB_WORKSPACE_WRITABLE_FAILURES.inputMessageKey`：`error.workspaceOccupied` /
  `error.clientOffline` / `input.workspaceNotReady`）（产品规则 §2.4 / 工程契约 §13.4）。

**2026-11-27 第三轮人工复测：占用一律用户确认，禁止自动占用（实现事实，文档已同步）**：

- **隐式写路径不再自动占用**：`workspaceLock` 的 `ensure()` / `ensureForSession()` 新增
  `allowAutoOccupy`（**默认 `false`**）；工作区空闲且不允许自动占用 → 返回
  `{ ok:false, reason:'occupy-required' }`，映射 `PSB_WORKSPACE_NOT_OCCUPIED`（与 PSB 2026-11-27
  守卫契约 `403 WORKSPACE_NOT_OCCUPIED` **同码同形**：`PsbRemoteFailure.code` 直接用
  `WORKSPACE_NOT_OCCUPIED`）+ `remoteWorkspace.error.occupyRequired`（12 locale），且**不发任何
  `POST …/occupy`**。三个接入点（发送闸门 `preparePsbWorkspaceLock`、管理页 `streamStart`、
  `createSession`）一律 `allowAutoOccupy:false`；只有**用户确认后**的显式占用入口
  （`psb-remote:occupy-workspace`，含选择流程确认）才产生占用。顺带修正
  `PsbRemoteService.ensureWorkspaceLockedForSession` 未把 `requireAuthoritative` 转发到锁的接线
  漏洞（此前发送闸门实际退回 1.5s 乐观缓存）。
- **PSB `AGENT_SESSION_ACTIVE` 纳入单表**：释放占用时 PSB 返回 `409 AGENT_SESSION_ACTIVE` →
  `PSB_AGENT_SESSION_ACTIVE` + `remoteWorkspace.error.agentSessionActive`（12 locale，语义「这个
  工作区里还有任务正在输出，先结束或停止它，再释放占用」）；不自动重试、不新增「去 PSB」降级提示
  （用户明确反对用提示掩盖契约缺口）。`PSB_FAILURE_DESCRIPTORS` 由 21 行增到 **23 行**。
- **渲染层三条入口统一「确认 → 显式占用 → 重试同一次动作」**：唯一实现
  `renderer/features/remote-workspace/occupyRequired.ts` + 宿主
  `PsbOccupyRequiredConfirmation.tsx`（App 主窗、`ConfirmDialogProvider` 内；确认框复用
  `remoteWorkspace.dialog.confirmOccupy.*` 五键，z-index 修复不变）。发送（`makerChatStore` 的
  enqueue / steer catch，**同一 `clientId` 载荷重发一次**）、启动串流（`useAdminStreamSession.start`
  以 `resume` 重跑一次）、懒建会话（`psbDraftSession.ensure`，**同一 `clientRequestId`**）都只调用
  它；取消不占用不执行，占用失败不重试（按既有 `PSB_*` 文案）。没有宿主（旧 preload / 副窗 /
  单测）时 resolver 返回 `false`：失败落横幅，不静默占用、不假装成功。
- 文档：产品规则 §2.2 / §2.5 / §2.6、工程契约 §9.7 / §13（13.1–13.4 + 新增 §13.6）与验证清单已改；
  定点校验见下方「验证证据」。

**验证证据（2026-11-27 第三轮，实跑）**：
`pnpm --filter desktop exec vitest run src/main/remote-workspace/__tests__/workspaceLock.test.ts
src/main/remote-workspace/__tests__/psbRemoteVcsService.test.ts
src/main/remote-workspace/__tests__/psbRemoteIpcWiring.guard.test.ts
src/main/maker-ipc/__tests__/makerSendTransaction.test.ts
src/renderer/features/remote-workspace/__tests__/occupyRequired.test.ts
src/renderer/features/remote-workspace/__tests__/psbFailureText.test.ts
src/renderer/features/remote-workspace/admin/__tests__/RemoteWorkspaceAdminPanel.test.tsx
src/renderer/features/remote-workspace/draft/__tests__/psbDraftSession.test.ts
src/renderer/__tests__/remoteErrorDecode.test.ts` + `pnpm --filter desktop run typecheck` +
`check:i18n` / `check:i18n-glossary` / `check:dev-docs` / `check:test-hygiene`（结果以本轮报告为准）。

**2026-11-27 第四轮人工复测：发送前预检占用，取消就不发送（实现事实，文档已同步）**：

- **检查点从「失败后」提前到「发送前」**：旧链路消息先进入对话、主进程占用闸门拒绝后才弹确认，
  用户看到「回复未完成 / `[PSB_WORKSPACE_NOT_OCCUPIED]`」。新增渲染层唯一预检
  `renderer/features/remote-workspace/psbSendPreflight.ts`：每条 psb 消息发送前读一次
  `psbRemote.sessionStatus`（不用本地缓存），按与主进程同一判据 `psbWorkspaceWritable` 分流——
  byMe 直接发；空闲先复用既有确认框，确认并**显式占用成功后**才发送；取消 / 占用失败 / 他人占用 /
  离线 / 未就绪一律**不发送**（取消静默、其余给共享单表可行动提示，不产生对话内失败气泡）；
  读取失败不放拦，交给主进程权威闸门。
- **零写入**：预检在 `makerChatStore.sendMessageCore` / `steerMessageCore` 的乐观气泡、队列项与
  `input.enqueue`/`steer` 之前完成；非 psb 会话零 PSB 请求、不引入 await。`resumeQueue` /
  `retryLastError` / `steerQueuedMessage` 同样预检（队列消息不会被自动发出去变失败气泡）；
  主进程回合结束后的自动 drain 没有渲染层插入点，仍以主进程闸门为准（已登记边界）。
- **失败后确认只作竞态兜底**：预检已确认并占用成功的同一次发送，被主进程闸门再拒绝时不再弹
  第二次确认；`occupyRequired` 增加详细结果（取消 / 占用失败可区分），按工作区 resolver 从
  boolean 改为详细结果，启动串流 / 懒建会话行为不变。
- 文档：产品规则 §2.2 / §2.6、工程契约新增 §13.6.1；定点测试见下方「验证证据」。

**验证证据（2026-11-27 第四轮，实跑）**：
`pnpm --filter desktop exec vitest run src/renderer/__tests__/makerChatStorePsbSendPreflight.test.ts
src/renderer/__tests__/localSentUserMessage.test.ts src/renderer/__tests__/pendingQueueDefer.test.ts
src/renderer/__tests__/remoteErrorDecode.test.ts
src/renderer/features/remote-workspace/__tests__/occupyRequired.test.ts
src/renderer/features/remote-workspace/draft/__tests__/psbDraftSession.test.ts`（结果以本轮报告为准）；
另跑 `src/renderer/__tests__/makerChatStore*` + `features/remote-workspace/**/__tests__` +
`renderer/hooks` 共 85 文件 / 1118 用例全 PASS。按交付口径未跑长门禁与全量 `typecheck`（本批为
渲染层局部改动，与另一代理的串流 / access-start 改动并行）。

**2026-11-27 CINDY-RW-17：Cindy 启动串流自动拉起桌面访问（实现事实，文档已同步）**：

PSB 测试环境已上线 **0.1.183**（提交 `0b7f6a3`），在 Cindy 命名空间放行
`POST /api/cindy/remote/workspaces/:id/access/start`（幂等 ensure，**不自动占用**），Cindy 与网页
同一口径，**不再需要用户去网页点「启动访问」**：

- **状态机**（`main/remote-workspace/psbClient.ts`）：`ensureWorkspaceAccess` 重写为
  「读 `GET …/access` → `running` 直接返回（不 POST）/ `starting` 只轮询 / `stopping` 等落定再
  POST / `none`·`stopped`·`failed`·未知词 POST start → 轮询到 running」，总预算
  **90s deadline**（`PSB_ACCESS_POLL_DEFAULT={attempts:180,intervalMs:500,totalMs:90_000}`，单次请求
  超时压到剩余预算内）。失败收敛成 `{ok:false, reason:'not-occupied'|'occupied-by-other'|
  'unsupported'|'timeout'|'failed', failure}`（**不抛异常，fatal 语义由调用方决定**）；404/405/
  `UNIMPLEMENTED` → `unsupported`，调用方退回直接订阅。新增 `startWorkspaceAccess`
  （202/200 真实外壳：`data.access.state` / `sessionId` / `attached`）与 `readWorkspaceAccess`
  （`data.access.state`；未知词 `null`）。
- **必经路径**（`main/remote-workspace/adminService.ts`）：`streamStart` 顺序固定为
  「占用闸门（mine）→ `ensureWorkspaceAccess`（失败带码抛出、不订阅、不起观看端）→
  `stream/subscribe` → `streamViewer.start`」；旧的「能力位 / 后台预热 / 不阻塞启动」编排与
  能力位类型全部删除（它建立在「Cindy 入口恒 403」的历史事实上）。`starting` 期间渲染层显示
  「正在启动桌面访问…」。
- **失败码与提升**：403 `WORKSPACE_NOT_OCCUPIED`（用户确认占用后重试）；409
  `WORKSPACE_OCCUPIED_BY_OTHER`（带人名）/ `TOO_MANY_TUNNELS`（新增
  `PSB_TOO_MANY_TUNNELS` + `remoteWorkspace.error.tooManyTunnels` × 12 locale，下一步「关闭或停止
  其它远程会话」）；错误外壳 `{error:{code,message,details}}` 的**可读中文取 `error.message`**，
  `details.code` 命中单表时提升为业务码（`resolvePsbFailureCode`）。agent-tunnel Upgrade 的
  外层 `FORBIDDEN`/`CONFLICT` 用同一份 `readPsbGuardFailurePromotion` 把业务码提升成
  `[PSB_*]`（不再显示泛化 FORBIDDEN）。`ipc-errors.ts` 新增 `PSB_TOO_MANY_TUNNELS`。
- **呈现（2026-11-27 用户口径：临时提示不得占布局）**：渲染层删掉控制条下方
  `border-b` + `shrink-0` 的内联失败条与「被 PSB 关闭」内联说明，临时失败 / 中性关闭一律走全局
  toast（`@/lib/toast`，绝对定位、自动消失）；「在网页启动访问」降为 toast 上的动作按钮；
  `WORKSPACE_NOT_OCCUPIED` 直接弹既有「占用工作区」确认框（`occupyRequired`），确认 → 占用 →
  重试同一次启动，取消 → 不发请求、不留常驻错误、状态回「串流未启动」。布局里只保留持久状态
  （串流未启动 / 正在启动桌面访问… / 等待画面 / 串流中、详情字段与画面）。
- **旧 PSB 兼容**：`access/start` 返回 404/405/`UNIMPLEMENTED` 时退回「直接 subscribe + 409
  文案」；旧装配端口没有 `ensureWorkspaceAccess` 时按旧路径订阅。
- **路径收口**：此前借用的通用网页 `/api/remote/**` 例外已从 `resolvePsbUrl` 删除
  （`PSB_WEB_ROUTES` / `allowPsbWebNamespace` 一并删除），只允许 `/api/cindy/remote/**`。
- 文档：工程契约 §11.8 / §13.2 / §13.4 / §15.1 / §15.7，产品规则 §2.4 / §6 / §8.2，跨仓摘要
  §1.6 / §2（CINDY-RW-17 行）/ §3.1 / §3.2 / §3.3 已同步。

**验证证据（2026-11-27 CINDY-RW-17，实跑）**：
`pnpm --filter desktop exec vitest run src/shared/__tests__/psbRemoteWorkspaceParsing.test.ts
src/main/remote-workspace/__tests__/psbClient.test.ts
src/main/remote-workspace/__tests__/psbTunnel.test.ts
src/main/remote-workspace/__tests__/psbWorkspaceAdminService.test.ts
src/main/remote-workspace/__tests__/streamViewer.test.ts
src/main/remote-workspace/__tests__/psbRemoteIpcWiring.guard.test.ts
src/renderer/features/remote-workspace/__tests__/psbFailureText.test.ts
src/renderer/features/remote-workspace/admin/__tests__/RemoteWorkspaceAdminPanel.test.tsx`
（全绿；结果以本轮报告为准）+ `pnpm --filter desktop run typecheck` + `check:i18n` /
`check:i18n-glossary` / `check:dev-docs`。按用户要求只跑改动测试，未跑整目录 / 长门禁；未重启 dev。

**未验证 / 风险（如实登记）**：

- **串流改工作区级订阅后的真机复验（P0 已适配，待真机）**：启动串流后 PSB 会话列表只有用户任务
  （无「Cindy 观看端」行、`sessionCount` 不增加）、重启后仍能读状态并复用同一条桌面访问会话、
  `409 NO_RUNNING_SESSION` 可行动文案、旧 PSB 回退路径 `purpose:'internal'` 列表不可见。单测覆盖见
  工程契约 §11.6 与迁移记录下方证据。
- **订阅 409 可行动文案的真机复验（待做）**：访问未运行时点「启动」→ 三档文案 / 诊断行 /
  「在网页启动访问」动作 / `starting` 一次自动重试；访问 running 时正常出画面与输入。
  CINDY-RW-17 起「启动访问」由 Cindy 自动拉起（PSB 0.1.183 已放行 `access/start`），**放行后的
  成功路径仍待真机**（见下一条）。
- **CINDY-RW-17 自动拉起桌面访问的真机复验（2026-11-27，待做）**：点「启动」→ PSB 侧桌面访问被
  拉起（读 access → 终态才 start → 轮询到 running）、`starting` 显示「正在启动桌面访问…」、
  空闲工作区弹「占用工作区」确认框（确认后只占用一次并重试同一次启动；取消无占位、无常驻错误）、
  临时失败只出现浮动 toast（页面布局不被顶）、`TOO_MANY_TUNNELS` / 隧道 `details.code` 提升的
  文案可行动。测试部署已上线 0.1.183，但上述路径**尚未真机复验**，只有单测与契约级证据。
- **宿主光标形状同步**：现行口径是「**只同步形状、外观永远宿主风格**」（远端 `name` → CSS
  关键字，只在画面区域生效，不用位图；旧「CSS 自定义位图光标」口径已作废），未真机复验（需要
  running 桌面会话；双方已安排取证）；映射 / 未知回退 / 只在画面区域 / 停止与 `closed` 恢复有单测。
- **「进入页面不自动启动 / 离开自动停止」新口径**：旧「进页自动出画面 / 切回自动重订」结论已作废，
  新口径真机复验未完成（判据有单测）。
- **多观看者输入（0.1.172 权限模型）**：未构造真机场景；`errors=frame` 未启用，`stream.control`
  拒绝帧未消费。
- **发送前占用预检的真机复验（2026-11-27 第四轮，待做）**：空闲工作区发消息 → 先弹占用确认
  （取消不出气泡、草稿在；确认后先占用再发送）、他人占用 / 离线 → 发送前可行动提示、队列「继续」
  与失败重试同样先预检。单测只到桥替身层，未接真实 PSB；**主进程回合结束后的队列自动 drain**
  没有渲染层插入点，仍以主进程闸门为准（不改主进程闸门的前提）。
- **Windows `SendInput`**：PSB 未生产验证；**慢订阅者（收帧后 4004）**：弱网 / 积压未构造，仅单测。
- **正式部署**：只读链路未复测（同一份代码，差异只在 `CINDY_MEKA_PSB_HOST`）。
- **新页完整目检**：Light / Dark 颜色用模拟媒体切换验证过，窄窗口 / 全屏 / 真实鼠标走查与终态
  轻提示的 Dark 目检未完成；F5/F11/F12 与开发者工具组合放行、退出全屏后宿主快捷键恢复只部分覆盖。
- **既有边界**：分离侧栏窗口不暴露 `psbRemote` 桥、无「请求关键帧」通道；显式 `access/stop`
  销毁入口未接入（产品无此入口，有意）。
- **版本控制检查（CINDY-RW-10）两代形态**：旧版 409 兼容路径可在当前测试部署构造复验；0.1.180
  advisory 主路径（2xx `data.vcs`、`clean-workspace` 202 + `operationId`）需 PSB 0.1.180 上线后
  真机联调。`clean-workspace` 之后的刷新/轮询端点形状待 PSB 给出（Cindy 未猜路径）。
- **`pi-manager` CDN 发布与 PSB pin / vendored bundle 更新未完成**（CINDY-RW-14）：Cindy 源码已修
  pi 子进程 cwd，发布后 PSB 才可去掉 `cd` 前缀缓解。
- **门禁口径**：`meka/main` 是直推分支，推送前仍必须一次性跑完 `pnpm test:unit:related` 与相关
  package `typecheck`；本条只登记文档落点与语义验收范围。

**2026-12-02 工作区管理共用入口**：标题入口统一命名「工作区管理」；本地 Meka 与 PSB 共用单例与
管理外壳，内容和数据来源仍独立。本地概览使用可信任务目录、项目绑定及现有 MCPRouter 查询；不新增配置、
IPC、账号授权或服务端协议，未接通的分类不提供操作。验收见产品 §2.4 与 WL-30，真实实例及主题目检未验证。

**2026-12-02 本地审查只读接入**：本地管理页签以当前任务 ID 调用既有本地审查面板，按需读取 Jira 与
P4/Git 关联，未新增协议、配置或授权。暂不连接执行端，不开放预览、拉取应用或反向清理；离线验证见 WL-30。

**2026-12-02 本地概览启动入口**：仅本机 Meka 的可见概览挂出「启动服务器」，按当前任务和项目读取状态，
不因挂载启动，也不在 PSB 分支复用。本地绑定必须唯一且插件状态工具明确给出可用；旧插件不支持时按钮可见
但不可点击。接线与离线复验见 WL-30。

**2026-12-02 占用转移待核对**：没有明确回执时由桌面主进程按来源、登录主体、工作区和锁代次阻止重发；
关窗与渲染重载不丢状态，整进程退出后不持久化。仍可手动刷新，只凭明确回执或同源新鲜的锁变化解除，
未改 PSB 接口、授权或存储。复现与边界见 WL-30。

**2026-12-02 Meka 选择窗口占用展示**：新建远程工作区任务时，已占用行直接显示占用人和秒级经过时长，
旧 PSB 列表无有效起点时只显示占用人。时长消费列表已有的毫秒起点，开窗只用一个本地时钟，
关闭停止，不增加列表请求、端点/配置、IPC 或数据迁移；草稿下拉与 PSB 锁判据不变。
参见[产品规则 §2.2](../product-rules/psb-remote-workspace-sessions.md#22-新建任务只选工作区或当场建一个)
与[白名单 WL-30](../dev-rules/meka-whitelist-verification.md#wl-30-远程工作区psb-第三种远端-transportpsb-鉴权与端点2026-11-25-登记2026-11-26-联调后按最终行为重写)。
回归覆盖秒级推进、缺起点回退、不轮询及卸载清理；亮暗模式实机目检与真实 PSB 复验未完成，
可复现命令及限制见 WL-30。
同日增加侧栏「工作区列表」：即使没有本机任务也可只读打开，与新建选择窗口共用读取、刷新和显示，
没有选择、占用、释放或创建入口，无新增服务端接口或配置。新建选择项的可访问名称不含秒级时长，
两种模式不逐秒主动播报。相关回归入口和亮暗模式、系统读屏的实机验证边界亦见 WL-30。
同日调整两种窗口共用行布局：宽窗分开工作区信息、占用人、计时与徽标；窄窗按列表实际宽度将人名与时长
移至第二层，长名可查看全文，在线未占用行不填假数据。只变布局，不调整计时、键盘、占用或创建行为。

**2026-12-02 仓库管理**：桌面版本控制分类打开即读取 PSB 当前仓库和变更快照，区分 P4、Git 根仓和子仓；
无检查按钮、无轮询，不自动更新或占用。支持按仓更新；还原仅处理确认过的文件。Git 根仓和子仓需要 PSB 明确支持执行时验根，只还原
HEAD 已跟踪文件；旧版本按仓跳过或拒绝，不回落整仓清理。执行授权仍在 PSB，
仅展示按仓受理结果，未验证生产执行。边界见[远程工作区版本控制分类](../product-rules/psb-remote-workspace-sessions.md#28-版本控制分类按仓库查看和操作)。

**2026-12-02 按需读取**：桌面先读 PSB 仓库目录，明确支持严格单仓扫描才读所选仓实时变更；
换仓丢弃晚回包，不刷新或回退到全仓扫描。旧服务保留已有目录，不提供详情和写操作。

### 11.44 2026-11-30 `meka-submit` 重设计为单入口 `submit`：Meka 提交意图段（order 55）正文随之重写

> 本条是**新条目**，不改写任何带日期的历史原句；§6.80 记录的是 2026-11-19 的段正文与依据，
> 保留为历史，**当前正文以本条为准**。

- **背景**：`meka-submit` 插件重设计，取消原 13 步 prompt 驱动流程（`list_tools` →
  `submit_start` → `submit_check` → `submit_confirm` → …），改为单一确定性入口工具 `submit`；
  选 Jira 单、选新提交/追加评审、选 1–3 位评审人由插件自己的聊天卡片完成（外加一次原生确认）。
  模型侧只需先取改动清单、再调 `submit`、之后跟随插件返回值行动。
- **改动（客户端注入层，Meka-only）**：`meka-injection/mekaPrompts.ts` 的
  `mekaSubmitIntentPrompt()` 正文重写。段 id `meka.submit-intent`、order **55**、marker
  `[MEKA_SUBMIT_INTENT]`、推入点（`mekaResolvePlan.ts` 的 `resolveBootstrapInjection`）与注入
  条件（只 Meka 助理会话 bootstrap；`resolveFrozenInjection` 不注入；非 Meka 零影响）**均未变**。
  段仍是固定常量（不读 deps、无 I/O、无时间/随机值）、**7 行**（marker + 5 条正文 + 闭合
  marker）。新正文四条：① 提交意图（提交 / 提交代码 / 推送 / 建 MR）⇒ 先用**一次只读调用**取
  改动清单——本机 P4 项目用 `meka-p4` 的 `p4_status`、远程 Git 项目用 `mcpr-project-manager` 的
  `git_status`，取清单前不得用 p4 / git 等 CLI 探测、不得全仓 find / grep；② 把清单原文作为
  `changes`、用户原话作为 `hint` 交给 `meka-submit` 的 `submit`；③ 之后卡片提问与提交通道归
  插件：模型不得自己问、不得用 `ask_user_question` 替代、不得改用其它工具或旧流程提交，只按
  `need_facts` / `awaiting_user` / `need_execution` 继续（`need_execution` 只调用结果点名的那
  一个执行调用，并把原样结果作为 `execution` 传回）；④ 没有 `meka-submit` 插件时（市场安装、
  不随包）如实告知用户并按用户确认改用本机 CLI 或既有流程、不得假装插件可用（沿用 2026-11-19
  终审补的兜底）。`list_tools` / `call_tool` 仍存在只为兼容，不得用于提交。
- **测试**：`mekaRuntimeInjectionBaseline.test.ts` 第 17 组的逐步散文期望替换为新正文（组数与
  用例条数不变、断言强度未降）：仍逐行字面量钉散文、仍钉段内先后（改为 `p4_status` <
  `git_status` < `meka-submit` 的 `submit`、`changes` < `hint`、`need_facts` <
  `awaiting_user` < `need_execution`）、仍钉插件缺失兜底、段只出现一次且在
  `[MEKA_ROLE_CONTEXT]` 之前；并**新增**「旧 13 步入口名（`list_tools` / `call_tool` /
  `submit_start` / `submit_check` / `submit_confirm`）不在段内」的负向断言。order 表用例、非
  Meka 零写入负向断言与 60 / 65 / 70 的逐字节期望均未改。
- **定向实跑（2026-11-30）**：`pnpm --filter desktop exec vitest run
  src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts
  src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts` → **2 文件 / 44 例通过**
  （baseline 19 + injection 25）。
- **未做/未验证**：① 全量 `pnpm test:unit:related` / `pnpm test:unit`、desktop `typecheck`、
  `check:test-hygiene` 未跑（按本轮任务要求只跑定向单测）；② 真机行为未验证——prompt 规则的
  实际效果只能在真机会话观察，`desktop:session-smoke` 未跑且没有为该段加回显探针；③ 缓存率未
  实测（前缀稳定、既有会话与新前缀不再命中同一缓存条目，属任何 system 文本改动的固有代价）。
- **文档**：`meka-injection-layer.md` §1 / §3 / §3.3 / §6，`maker-core-and-agent-behavior.md`
  §4.3（历史指针）/ §4.4，`meka-capability-layers.md` §1，`meka-whitelist-verification.md`
  WL-11 代码锚点已同步。

### 11.45 2026-11-30 开发副本权限扩张不再停在死路：一次性「同步」+ 目录级预授权（收窄 2026-11-18「不给同步入口」裁决）

> 本条是**新条目**，不改写带日期的历史原句；11.44 与 §6.80 保留为历史。**当前口径以本条与
> `plugin-security-and-authoring.md` §3.1 / §4.1 为准。**

- **背景**：本轮 `meka-submit@0.14.0` 新增 `card` + `session-context` 两个 slot，watcher 的
  `automatic` 同步按 §3.1 的确认门 **fail closed**（`GhostInstallConsentRequiredError`），
  `markError` 把条目记成 `status: 'error'`，卡片只显示「同步失败 + 一行英文原因」。
  2026-11-18 的裁决（版本漂移只是信息、不给手动同步按钮、不加同步 IPC）让这种状态**没有出口**：
  watcher 永远不会自行成功，用户只能靠“重新走一遍安装开发目录”绕过去。用户 2026-11-30 明确：
  “Dev 模式的目的就是始终用最新版；自动同步不合适时也应该给一个按钮”。
- **改动（插件基座，Meka-only）**：
  1. `MekaDevPluginItem` 新增 `errorCode?: 'CONSENT_REQUIRED'` 与
     `autoAcceptPermissionChanges?: boolean`；`markError` 用 `isGhostInstallConsentRequiredError`
     标出分类，成功路径清掉。
  2. 新增 IPC `meka-dev-plugins:sync`（用户发起的一次性同步：`prompt` 授权、只投给发起窗口、
     取消返回 `MUTATION_CANCELLED`）与 `meka-dev-plugins:set-auto-accept`（给单条开发登记写
     目录级授权）。`MekaDevPluginManager` 相应新增 `syncNow()` 与
     `setAutoAcceptPermissionChanges()`；`install()` 重建登记时保留该授权。
  3. `ghostInstallConsent.ts` 新增授权策略 `pre-authorized`（`reason: 'dev-directory-opt-in'`）
     与 `GhostInstallConsentDecision.preAuthorized`：**不弹窗，但仍算确认事实**，结论照常经
     `ghostInstallConsentKey` 绑定包摘要/受体，落位前 `assertGhostInstallConsent` 同一把锁复核；
     权限面、已装版本或包字节变化照样拒绝。下游授权派生（控制点 / 免确认工具 / 页面能力 /
     任务能力）与真实确认等价。
  4. Renderer：`GhostPluginCard` 在 `CONSENT_REQUIRED` 时显示「待确认新增权限」（与普通
     「同步失败」分开）+「同步」按钮 +「以后自动」；开启后元信息行显示可点关闭的
     「权限变化自动同步」。普通版本漂移仍然没有任何按钮。
  5. 12 个 locale 各加 7 个 key（`consentRequired` / `consentSync` / `consentSyncAria` /
     `consentAutoAccept` / `autoAcceptOn` / `autoAcceptOffHint` / `syncFailedToast`）。
  6. 三处**稳定性**收口（都是先在真机/定向用例里看到过失败才加的）：
     - `syncNow()` 先核对源码 `id` 仍等于登记的 `pluginId`；否则 `install()` 会当成新插件
       **再装一份**开发副本（两个 `meka-dev-*` 并存）。用例见 `mekaDevPlugins.test.ts`
       「手动同步时源码把插件 ID 改掉」。
     - `meka-dev-plugins:sync` 不持 owner 租约与安装锁（与 `install` 同口径），确认框等几分钟
       时不会把账号切换等无关操作一起卡住。
     - 开启目录级授权时由 Main 立刻补一轮**后台**同步（`scheduleSync`），renderer 不再自己
       追一次用户态同步；否则「以后自动」点完不会发生任何事（watcher 只在内容变化时同步），
       或者和后台那一轮抢同一次落位。用例的 `afterEach` 也因此要先 `suspend()` 排空同步链，
       否则删临时目录会随机 `ENOTEMPTY`。
- **红线的处理**：这不是「静默扩权」。默认仍 fail closed；自动落位只在用户对**这一个目录**显式
  授权后发生，且绑定事实与包摘要；授权随登记存在、删除即失效、重新登记默认关闭。设置页与其它
  装入路径（市场 / `.cindy` / Forge / Agent 安装）不受影响。
- **测试**：`ghostInstallConsent.test.ts` 新增 pre-authorized 3 例（新增权限不弹窗但绑定生效；
  授权派生与真实确认一致；无新增权限时为 `unprompted`）；`mekaDevPlugins.test.ts` 新增 3 例
  （预授权开启后 watcher 自动落位、用户 sync 取消/确认、授权跨实例读写），并把后台 fail-closed
  用例补上 `errorCode: 'CONSENT_REQUIRED'`；`GhostPluginCard.test.tsx` 新增 1 例（两个出口的
  出现/不出现与回调）。定向单测已跑：`ghostInstallConsent` 47、`mekaDevPlugins` 28、
  `GhostPluginCard` 63、`marketGhostSessionBoundary` + `i18nCompleteness` 通过。
- **未验证 / 遗留**：① 真机没有实测（Dev 实例里需要重新装载开发目录才会走新代码）；
  ② `pnpm --filter desktop typecheck`、`pnpm test:guard`、`check:i18n` 等长门禁按本轮要求未跑；
  ③ `typographyDiscipline` 在本次改动**之前**就已对 `features/skillhub/*` 报既有违规（本次未触碰
  这些文件，也未新增 `leading-*`），属存量问题，未修。
- **文档**：`plugin-security-and-authoring.md` §3.1（策略枚举）与 §4.1（开发副本一节）、
  `meka-whitelist-verification.md` WL-9（第 5 条例外 + 代码锚点）已同步。
- **2026-11-30 追加（提交流程 v3，插件侧 0.15.0）**：`meka-submit` 的 `submit` 改为**非阻塞**（画完卡立即返回
  `awaiting_user`，卡片点击走账本路径推进；同 run+step 的卡 10 分钟内复用、重复 `submit` 不重画；推进中
  到达的点击进收件箱；run 被清掉时回「本次提交流程已结束」）；`/kv` 写入改为**锁内读-合并-写**；
  `awaiting_user` 带 `question` / `options` 供无卡片端使用；新增 `agent` 槽（权限项 `agent:user-action`）：
  真实卡片点击带一次性票，插件点击后用 `cindy.agent.run({mode:'continue',trigger:'user-action'})` 起一轮
  新回合，模型直接调 `submit` 从账本继续（拿不到票回退成「回一句继续提交」；同一张卡上的多次勾选不唤醒）。
  插件 `meka-submit` 171→172 例、全仓 442 例全绿；dev 首次同步会因新增 `agent` 槽停在
  `CONSENT_REQUIRED`，需在插件页点「同步」确认一次（旧版 0.14.0 继续运行）。
- **2026-11-30 再追加（0.16.0 + 宿主 executor 槽）**：插件在原生确认通过后直接发 `executor-request`
  调执行器（`meka-p4/p4_submit`、`mcpr-project-manager/git_submit`），成功即当场登记出回执，
  **执行不再经过模型**；旧宿主/被拒时退回 `need_execution` 兼容。宿主侧新增可选 manifest 字段
  `executor: { targets: [{ ghostId, tools[] }] }`（逐工具一条权限项 `executor:<ghost>:<tool>`，
  12 份 locale 已补 `settings.ghosts.perm.executorTool{,Detail}`），派发复用模型 `ghost_call` 的
  完整授权链（`getCindyGhostsMcpDeps(...).callGhostTool`），新模块 `ghostExecutorSlot` 只做授权面收窄  （只认声明过的目标工具、禁自调用、深度 1）。同轮修正：宿主归一化出的 `agent: {}` 不再被写入路径拒绝  （原会报 `refusing to write invalid ghost receipt`）；开发副本同步失败时卡片也给出「同步」重试入口。

### 11.46 2026-11-30 远程 Codex 支持组织 BYOK / 用户 API key 的 route materialization（P1）

> 本条是**新条目**，不改写带日期的历史原句；§3.1 与 §4.7.2 的旧「固定 gateway key」表述
> 保留为历史，当前口径以本条与 [`remote-model-route.md`](../dev-rules/remote-model-route.md) 为准。

- **背景**：远程工作区（`psb:`）/ MCPRouter（`mcpr:`）的 Codex 会话此前把远端 app-server
  固定钉在 Cindy AI 网关，`buildTunnelRemoteCodexBridgeHeader` 无条件读本机 `xd` gateway key。
  用户在远程工作区选择组织 BYOK 模型（`byok-openai-codex/...`）时，网关收到「平台 key + 另一个
  usage source 的模型」返回
  `403 platform key cannot call a model from another usage source`。2026-11-26 第五轮 PSB
  复验曾把该 403 归因为「选错模型行」，该归因已由本条更正（见 PSB 传输契约 §10.7）。
- **P1 范围与实现要点**（以契约为准）：
  - 新增 Host-owned route handle（`RemoteCodexRouteHandle` / `RemoteCodexRouteInput`，
    `packages/maker-core/src/interfaces/remote-codex-route.ts`）：**不含密钥**，只带
    `routeKey` 与 `credentialMode`；endpoint / key / headers 由 Host 内存 material 持有。
  - `maker-core` 在 `startSessionInternal` 最早阶段解析并冻结 route，`getHost` 通过
    `keyOverride` 把 `routeKey` 放进远端 host 身份；同一 `remoteHostId` 不同 routeKey 不共享
    host。`getRemoteCodexTransport` 只收 handle，Host 按 routeKey 取 material 构造 bridge header。
  - `xd` / 未指定 Provider：gateway route 保持现有字节行为，endpoint 用
    `buildCodexGatewayBaseUrl()`（不能用 `routing.upstream`），`credentialMode='gateway-key'`。
  - 组织 BYOK（`organization` + managed）与用户 API key：`api-key-header` +
    `openai-responses`、无 `requestPath` / `modelIdRewrite` 时允许，`credentialMode='provider-oauth'`；
    key 只进 bridge `env`（`env_http_headers` 引用），非密钥 header 可进 `http_headers`（P1 仅
    `originator` 走字面头，其余头保守走 env），不声明 summary / codex / openai 网关块，provider
    块 `name` 不能是 `"OpenAI"`。
  - 订阅 OAuth、`oauth-*`、`openai-chat` 本地桥、loopback、自定义 `requestPath` /
    `modelIdRewrite`：**启动前**类型化拒绝，复用既有 `REMOTE_NATIVE_OAUTH_UNAVAILABLE` /
    `REMOTE_LOCAL_ONLY_PROVIDER` / `REMOTE_PROVIDER_UNSUPPORTED` / `REMOTE_PROVIDER_UPDATING`；
    跨 routeKey 切模型复用既有 `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`，不新增 `REMOTE_MODEL_*` 码。
- **明确边界（P1 不做）**：
  - Orca 远端 Worker 仍 gateway-only（`orcaWorkerCreationService` 现有 `xd` 强制），非网关来源
    给既有 `PROVIDER_ROUTE_UNAVAILABLE`；P2 与普通任务统一。
  - 渲染层置灰矩阵 / 原因文案不做，主进程准入是最终裁决方；P2 与 Claude / Pi 共用 placement 矩阵。
  - Provider 分享不进入该矩阵（Agent 仍在分享者电脑运行）；服务端 scoped credential 与
    route refresh 留 P2/P3。
  - 不新增「允许被远程调用」开关：组织 BYOK / 用户 API key 是 Provider 级长期 key，用户在远程
    工作区显式选择即视为同意；轮换 / 撤销在 P1 需重建任务。
- **文档落点**：[`remote-model-route.md`](../dev-rules/remote-model-route.md)（新契约）、
  [`psb-remote-session-transport.md`](../dev-rules/psb-remote-session-transport.md) §2 / §10.7、
  [`mcpr-remote-session-routing.md`](../dev-rules/mcpr-remote-session-routing.md) 合并防回归
  第 7 条 / 远端运行时版本门禁的 Codex 来源条、
  [`psb-remote-workspace-sessions.md`](../product-rules/psb-remote-workspace-sessions.md)
  §2.3 / §7、[Meka 远程执行与模型选择](../dev-rules/remote-and-mobile-adaptation.md#meka-远程执行与模型选择)、
  [`credentials-and-local-storage.md`](../dev-rules/credentials-and-local-storage.md)（远程工作区
  模型凭据委托）、
  [`psb-remote-workspace-contract.md`](../collaboration/psb-remote-workspace-contract.md) §1.2、
  [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) WL-4.1.15 /
  WL-4.2.2。
- **验证与未验证**：
  - 自动化：route 解析 / bridge header 形状 / 准入 / 切模型 / 无密钥泄漏的定向单测按契约 §7；
    交付门禁 `pnpm test:unit:related`、涉及 package `typecheck`、`pnpm check:dev-docs`、
    `pnpm check:test-hygiene`。**本条登记时未跑**（文档子代理只做文档同步）。
  - 真机：**未验证**。需要在真实 PSB / MCPRouter 上用组织 BYOK 模型发一轮并确认上游 2xx（不能
    只验「不出现 403」）；另需核实部署侧 codex 二进制对 `http_headers` / `env_http_headers` 的
    支持，以及 `originator: cindy` 与 Codex 自带 originator 的叠加行为。

### 11.47 2026-11-30 新建本机 Meka 助理会话前提示 Meka 插件更新

- **背景**：Meka 渠道**不启用自动更新**（`applyAutomaticUpgrades: false`）；用户若长期不打开
  Meka 插件页，已装插件会一直停留在旧版本。需求是在**准备新建**一条本机 Meka 助理会话时，
  若有可用更新，先问一句「是否先更新插件」：`去更新` 跳到 Meka 插件页并停止本次新建，
  `继续` 按原流程继续新建。
- **实现要点**：
  - 触发：只认新建入口——侧栏 Meka 项目行的普通 / 正式流程「新建对话」
    （`handleCreateRegularMeka` / `handleCreateFormalMeka`），以及草稿页工作区选择器选中
    Meka 项目（`source === 'meka-project'`）。**切换、返回或重新打开已有会话不触发**。
  - 数据：新增 IPC `meka-plugin-market:pending-updates` →
    `PluginMarketService.pendingInstalledUpdates()`。Meka 账本里已装的 pluginId 走批量
    `resolve`，只返回 `{ pluginId, name, version }`；**不读全量目录、不跑默认安装／自动更新
    对账**。Renderer 按 owner 缓存 60 秒并合并并发调用，订阅 `ghosts:changed` 在已装插件
    变化时立即作废缓存与在途结果；检查失败或 2 秒内无结论时 fail-open。
  - UI：复用共享 `useConfirmDialog`（`去更新` / `继续`），不新增安装或更新动作；继续走
    Meka 插件页现有包校验、权限确认与安装事务。
- **明确边界**：不提供「以后不再提示」，不持久化「忽略本轮」；已有会话被打开 / 返回时
  不提示；检查失败不阻断新建。
- **文档落点**：[`meka-assistant-session.md`](../product-rules/meka-assistant-session.md) §4、
  [`plugin-security-and-authoring.md`](../dev-rules/plugin-security-and-authoring.md) §5.4、
  [`meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) WL-31。
- **验证与未验证**：新增渲染层 hook 用例、主进程 pending updates 用例与 i18n 全量文案；
  **未实机验证**（新建前弹窗、跳转、继续新建、断网不阻断均待实机确认），提交前门禁按本轮
  交付统一执行。
- **2026-11-30 实机反馈修正**：首版按「切换到已有会话」触发，用户实测后明确要求改为
  「准备新建会话」时触发；同时修正点「去更新」并在插件页更新后返回原会话仍弹窗的问题
  （已装插件变化与选择「去更新」时立即作废 Renderer 缓存与在途结果）。

### 11.48 2026-12-01 Meka P4 Review 回执与追加校正

- 插件仓 `meka-p4@1.2.9`：按 CL 复用不覆盖既有描述；Swarm 已接收的新建保留 Review ID，描述差异另报。
- 文件追加使用确认过的范围准备独立 CL，Swarm 确认关联到选中的 Review 才报追加；Swarm 用户名的添加与文件回执分别核实。
- 不迁移存量插件数据、不改宿主协议、权限、安装和更新渠道；工单追踪邮箱不自动映射成 Swarm 用户名。
- 验证以插件仓的离线回归与包级校验为准；未操作生产 Review。

**本地工作区管理的 Git 审查预览**：Desktop 宿主按本机 Meka 任务绑定项目与 MCPRouter 实例；
PSB 通过原关联读取口签发实时固定 GitLab MR 版本，MCPRouter 验签、核验当前实例归属后只读目标仓。
预览始终不可应用；不兼容或缺版本时保持不可用，不走已有 Git 写接口。验证和部署边界见
[Git 审查执行边界](../dev-rules/meka-workspace-git-review.md)。

### Meka 模型供应与会话菜单筛选现状（2026-12-01）

Meka Desktop 主进程提供独立 `meka` 模型来源的供应发现服务，以及给本机/远端
Meka 会话菜单用的只读 PSB 筛选入口。合格组织账号登录后自动首次领取，无需手动连接；
只有显式调用兼容激活入口或到期才会重新领取，有效密钥不定期轮换；设置页无重新领取或刷新按钮，
Meka 不可通过菜单或双击重命名，保留停用和恢复。
本机 Codex 的 Meka 连接使用 Responses；目录未声明 API 的聊天条目按该连接协议可选，
不伪造逐模型元数据，不接入冲突 API 或非聊天条目，也不新增跨协议回退。
原始顶层和嵌套模式都参与准入；同一凭证成功发现无可路由模型时发布空目录，撤下旧候选，
已发出的请求不因目录变化被取消。真正的发现失败或不同凭证仅返回空目录时保留仍健康的旧连接。
客户端不替 PSB 强制生成或撤销密钥；上游供应商、默认模型、用户设置及 Device Link
线协议不变。复用现有 PSB HTTPS 部署选择与本人 Connection Bearer，
Sub2API Key 不落盘。插件通用网络继续访问原有工单路由，但不能调用模型领钥端点。
接口、并发与回退边界见
[Meka 会话模型过滤](../dev-rules/meka-model-filter.md)。领取、租约与到期、本机 Responses
边界见 [Meka 模型供应](../dev-rules/meka-model-supply.md)，插件 PSB 只读接入见
[PSB 宿主接入](../dev-rules/meka-psb-host-access.md)。会话菜单的只读名单覆盖本机 Meka、
PSB 远程工作区与 MCPRouter 远程项目的草稿/会话，进入/切换范围读一次、每次打开模型菜单刷新；
`xd` 消费 cindy-ai 名单，内置 `openai`、Pi 原生 `openai-codex`、组织 BYOK
`byok-openai-codex` 与多账号 ChatGPT 订阅来源消费 openai-codex 名单，兼容 `chatgpt/`、
`byok-openai-codex/` 与裸 id。任一路失败/为空/超时只放开该供应商，某个受约束供应商本地
零命中时只回退该供应商，所有受约束供应商都无命中或两路都不可用时回退原菜单。
已有客户端合成用例；
2026-12-01 默认 dev 自动领取后曾遇到目录 403；原密钥补组后 14:00:27 与 14:01:49 两次发现
均为 8 条、0 条 Responses 候选，设置与选择器均正常连接但三个引擎模型数为零。14:05:30
的另一次 403 未确认对应密钥，和前两次成功目录被旧规则过滤是独立问题。
新常用 dev 两次停在领钥阶段，未请求目录；另有时间相符的发钥分组 503 证据，未逐请求核对。
裸目录不会触发重领；现已用同地址、密钥和裸目录的合成手动添加入口验证模型可选及精确发送
Responses。

本机 Codex 的 Meka 思考强度优先使用供应端的有效声明，保留明确无档位和无指定默认。
缺项只按原始模型 ID 或已登记的精确别名，从当前生效 Registry 的公共型号读取；不剥前缀，
不按显示名猜测，也不借订阅专属档位。合成测试验证了供应商视图和本机 Responses 请求：
所选有效档位原样发出，未知或不支持的 `reasoning.effort` 不发送，也不自动换档。
常用 dev 实测仍是旧构建，列出的 8 条模型档位均未知。将这批条目离线与随包 Registry
比对，只有 7 条可按新规则补齐；尚未辨认运行时生效的 Registry，不能断言新构建会补齐全部
8 条。新构建的实机滑块和真实推理仍待验收。

PSB 远程工作区可显式选择内置 Cindy Meka 的 Codex 路线，仅限本人创建并占用的会话。
Host 核验当前供给、精确型号及档位，通过既有 BYOK 隧道和 spawn env 把实际 Key 注入
远端 Codex，不新增 PSB 代理、领钥或协议。远端沿用原生 BYOK 重定向行为，本机仍不跟随；
停止无法撤销已复制的 Key。其它 transport 与来源不变，真实工作区启动和推理由用户验收。

Desktop 设置与任务选择器共用用户选定的 C「橙色伙伴」彩色供应商标记，仅内置托管路由显示。
标记保留原构图与固有配色，浅色和深色界面都不改成单色；只收紧透明边，不放大点击区域；不替换
Cindy Meka 应用图标、型号商标或自定义同名供应商的图标。图标的识别边界与验证见上面的
Meka 模型供应文档。

### 11.49 2026-12-01 Meka 提交英文简介超限修正

- 插件仓 `meka-submit@0.19.0` 草稿的英文简介从 339 字符压到 300 字符以内，恢复宿主清单校验兼容。
- 不更改宿主的长度限制、插件分发、权限或提交行为。验证使用插件仓文案校验与 Forge 打包。

### Meka 提交的 PSB 宿主只读接入（2026-12-01）

- 能力和单工单详情（含历史评审人）由独立 Desktop 宿主入口发送；复用既有部署开关、
  Connection audience 和插件批准，不改 PSB、跨端协议、安装或存量权限。
- 旧宿主只在识别到未声明该能力的公开上下文后使用原查询；宿主拒绝、超时和结果未知
  不重发。登记、关联及其它未列入的操作仍使用原插件通道。详细边界、响应预算与检验步骤见
  [PSB 宿主接入](../dev-rules/meka-psb-host-access.md)和白名单 WL-27.1。
- 已用合成响应完成 Host handler 与插件产物离线回归；未在正式或联调环境请求。

### 2026-12-01 Meka 提交：底部卡片和多仓批次

- 桌面为同一次提交在输入框上方保留一个进行中的操作卡；完成后历史只留一份回执。
  等待原工具调用的累计预算为 180 秒（此句为 0.19 旧 HTML 卡路径；0.20 新宿主已改为每次
  等待独立，见文末「11.50」）；调用关闭后仍可点原卡，不自动发消息或启动 Agent。
  Jira 等分区卡根据内容与输入框上方的实际余量决定高度；有余量时多显示候选，窄窗压缩
  页头页脚的留白而保留操作，只有正文滚动。旧卡仍可滚动到原操作，历史回执不变。
- 插件 `meka-submit@0.19.0` 逐仓选择后展示一张总单。本机原生表单只接收完整范围、稳定顺序、
  短令牌与净化后声明的动作；普通聊天卡保留完整分页。缺少批次批准能力的旧宿主阻断多仓执行，
  保留原有单仓确认。已完成的目标不重复执行，结果未知时停住。
- 文件选择的平铺和树状共用项目文件页的行样式与选择状态；当前仓最多 12 项默认平铺，
  更多默认树状。切换保留勾选；树状每级独立缩进，不因窗口变窄合并层级。长文件名和深层
  缩进可在文件区横向滚动，标题、筛选和操作固定。短窗口采用紧凑固定控件，文件区优先收缩，
  不遮挡草稿或底部操作。360×360、390×480 亮／暗原生夹具均通过。
- 合并请求创建不等于已合并；当前远端接口不能证明所选子仓引用可以精确更新，依赖它的父仓仍等待。
  不自动合并、不扩大权限、不改远端协议或服务器。宿主接口见
  `Meka 提交流程卡`、`Meka 提交卡位（旧卡兼容）`和插件仓提交流程。
- 夹具验证涵盖原生范围、卡片复用、批准链与未知结果；未安装、未做真实 P4/Git 写入，
  未验证真实会话等待及亮／暗模式实机效果。
- 交棒后本机确认锁定原卡上的精确世代，拒绝旧按钮、并发重复批准及未认证的旧供片；旧
  `:cx` 仅用于未进入交棒保护的老卡。Host Stop 已撤销该任务的已登记等待和旧调用回包，
  不取消插件账本或已发起写入。显式交回可恢复待人决策；自然结束、错误或停止后不能伪造
  自动交回，现有管子也不发布可排序的逐卡序号。

### 11.50 2026-12-01 Meka 提交流程卡：宿主权威两态卡 + 声明式卡面（已实现，未实机验收）

- **背景**：0.19 的提交流程依赖旧 HTML 卡位与「点击后同一轮继续 / 累计 180s 等待」，
  卡片布局、可操作性与动作世代都由插件 HTML 表达，宿主只能猜。0.20 把控制权收回宿主：
  插件只声明阶段 / 状态 / 正文 / 动作（`card-update.ui`），宿主按 `phase` 渲染两态卡并
  裁决可操作性；等待改为每次独立，普通步骤点击不返回模型。
- **最终裁决（本仓 Desktop Host / Renderer 侧）**：
  - 两态卡：`user` 展开 `min(48dvh,440px)`（窗口高 <400px 时 `calc(100dvh-96px)`）、
    `agent` 44px 不可操作、`receipt` 历史回执 `clamp(200px,45dvh,420px)`；footer ≤4 直出 +
    「更多操作」，body 唯一滚动区。
  - `shared/mekaSubmitFlow.ts`：`MekaFlowUi / MekaFlowView / MekaFlowAction`（含
    `prompt`/`intent`）、`cardSeq` 上限、动作 id `:r<seq>` 正则、持久化 meta 标记与
    `readMekaFlowMeta`。
  - 宿主状态机（`cardService`）：只接受真实 `submit` 调用的 `ui`；`runId`/`cardSeq` 严格
    递增、动作修订与 phase 一致性校验；点击校验来源/在途/phase/动作/修订后投递，投递成功
    才乐观收起并记录 `lastAction`；工具结束停在 `phase:user` 收墓碑、`phase:agent` 正常
    接力；回执每 run 一张、settle 后 5 分钟宽限内只收 receipt；持久化先写
    `cindy:meka-flow` meta 再写旧 `meka-submit` 标记，不持久化动作。
  - 等待（`registerMekaSubmitWait`）：新增 `flowCard:1` 能力应答与已接受卡 `revision`；
    不再要求窗口聚焦当前会话，只要求可信主窗 + 精确插件/任务/在途调用；旧宿主
    累计 180s 语义保留在插件侧。
  - 动作派发（`cardActionDispatch` + `index.ts`）：新流程动作走
    `prepareMekaFlowAction`；`reopenForAction` 对在途 `phase:user` 流程卡只清供片限速、
    不置 `reopenedAt`，settle/墓碑/回执不复活。批次批准 `revision` 用被点击确认卡的
    `r<seq>`，宿主核对内存 `lastAction`、runId、来源与精确参数；15 分钟、单次消费、
    不跨重启、失败不消耗。旧 `:cx:<handoffRevision>` 链与旧 HTML 卡不变。
  - 原生 scope：`ui.body.kind:'scope'` 复用 `MekaSubmitScope` 校验与原生选择器 body，
    `actions[].intent` 驱动 `{scopeToken,selection,intent}` 一次性派发；读取仅在
    `phase:user`、无乐观收起、未 settle/墓碑且 owner 代次当前时开放，窗口/会话切换后
    fail-closed。`index.ts` 的 owner 采集已同时识别旧 `meka-submit-scope` 与新
    `meka-submit-flow` 的 scope body。
  - Renderer：`MekaSubmitComposerCard` 有 `mekaFlow` 时渲染流程卡、否则保留旧 HTML 卡；
    `MessageStream` 在时间线渲染每 run 一张回执并在回执存在时移除卡位；`ghostCardStore`
    从持久化 meta 重建墓碑/回执（不恢复动作）；`MekaFlowHtmlBody` 量高并隐藏插件正文按钮。
  - i18n：`mekaSubmitFlow.*` 现为 **17 个 key × 12 locale**（第一屏：步骤、等待、处理中、
    暂停、回执、更多操作、卡/正文/动作无障碍名、发送中、失败、加载、清单不可读；迭代二新增
    `choicesLabel` / `choicesEmpty` / `selectedCount` / `confirmSelection`），复用
    `chat.mivoAction.promptSend/promptCancel/promptPlaceholder` 作为输入槽按钮与占位。
  - 文档与术语：新增 dev-rules 契约 `meka-submit-flow-card.md`；旧
    `design-rules/meka-submit-composer-card.md` 收口为「旧 HTML 卡兼容段」；白名单新增
    WL-33；本迁移总账补本条；`i18n/glossary.json` 为 Submission flow / Submission receipt
    登记 `proposed` 条目；设计证据见
    `2026-12-01 流程卡证据`。
- **兼容边界**：旧插件 / 旧宿主 / 升级前已落库的卡继续走旧 HTML 卡位、旧 `wait-request`
  与 180s 累计等待、旧确认链；不新增 manifest 权限槽、不改跨端协议、不要求重装或重新
  授权。手机 / IM / 远端观看端不渲染流程卡 footer，也不新增跨端字段。
- **验证与未验证（迭代二实跑口径）**：Host 定向 3 文件 **81 例**通过（flow-card 14、
  cardService 41、cardActionDispatch 26）；Renderer 定向 **48 例**（flow card 14 /
  ghostCardStore 23 / scope chooser 11；复核含 layout/tree 共 55 例）；`ui:check`
  `ticket-choices,reviewers-choices,prompt-input` **18/18**、`flow-*` 回归 **30/30**
  （zh-CN、Light/Dark、360×360/390×480/900×720，Electron，commit `704b511e2c` dirty）；
  插件 `meka-submit@0.20.0` **307 测试**通过，`main.js` 854,629B / SHA-256
  `05E155E7…B912A1`；`check:i18n` / `check:dev-docs` 通过。**未验证**：真机 E2E（同一运行
  多步点击、会话 running、回执单张、交棒后同轮接力）、真实插件 + 原生批次批准 + 执行器 /
  P4 / Git 写入、`/kv` 64KB 修复后的真实 Host 复验、重启与历史回放、11 语言目检、
  macOS/Linux、手机/IM/远端观看端；PSB 结算后的卡片点击授权不覆盖声明式卡，index 侧 flow
  scope owner 接线只有单测。完整契约与未验证清单见
  `Meka 提交流程卡` §9。

#### 2026-12-01 迭代二：第一屏候选、固定输入槽、`/kv` P0

- `body.kind:'choices'`：宿主原生候选正文 `{mode:'single'|'multi', note?, options[]}`，
  选项 ≤12 / label ≤120 / detail ≤200 / note ≤400；`single` 每行带本卡修订的 `actionId`
  （迭代三起改为本地单选 + footer `choice:true` 确定，见下节）；`multi` 本地勾选、footer
  确认动作 `selection:true` 把 `{selected:[optionId...]}` JSON 放进 `card-action.prompt`
  一次性派发。工单 / 评审方式 / 评审人候选从 footer 候选按钮迁到 body；Agent 解读进
  `choices.note`；候选只在新宿主 + 新插件出现，旧 HTML 卡路径不变。
- prompt 输入改为**固定输入槽**（`MekaFlowCardShell.footerInput`）：位于 footer 按钮行
  上方，按需出现，Enter 发送 / Esc 取消；按钮行保留、其余动作在输入槽打开时禁用；不再
  替换 footer，卡片高度维持两态契约。
- `/kv` P0：v1 `state` + v2 `flow` 共用 64KB 单 blob。真机案例「第一会话取消后第二会话
  submit 66,152B 被拒」已修：v2 终态落盘即压最小回执摘要（清 facts/targets/scopes/
  analysis 等）；整包 >48KB 常规压缩、仍超则激进压缩（v2 终态只留最新 1 条、全部未收口
  原样保留；v1 历史/僵尸清理，只留 6h 内 active 现场）；仍 >64KB 才报 `STATE_TOO_LARGE`，
  details 写明已自动清理内容并给 `submit_cancel`/`submit_prune` 出口，本次不写入；v2 未收口
  默认保留（第五轮修正：只有比最新 active 早 30 分钟的非最新 active 会自动收口，见下）。
  插件 307 测试覆盖该链路；修复后未真机复验。
- 取消/终态回执现状：仍渲染在 `MessageStream` 历史区域（时间线或视口末尾 detached 回执，
  随历史滚动）；输入框上方只固定当前活动卡。本项未改，如实登记。

#### 2026-12-01 迭代三：footer 固定位、scope 相对路径与默认勾选、Agent 建议预选

- **footer 固定位**：声明式 `actions[]` 新增可选 `role`（`cancel|secondary|advice|back|
  primary`）与 `choice`。可操作态最左固定 `cancel`「暂不提交」（红色、零选中仍可点），右侧
  按 `secondary（跳过本仓/保存选择/手输单号）→ advice（请 Agent 给建议）→ back（上一步）→
  primary（确定）` 固定顺序排列（迭代五把直出上限从 4 改到 6，并允许同 role 多个直出，见
  下节）。无 role 的旧载荷保留旧顺序；任一动作带 role 时缺 role 按 secondary。宿主只按
  role 布局/着色，不改动作 id、校验与批准链。
- **第一屏 trunk（单/多选与 scope 勾选）**：`choices.single` 行点击改为**本地单选**
  （高亮、不派发），footer `choice:true`「确定」派发当前选中行的 `actionId`；可用选项唯一
  或插件 `selected:true` 时默认预选。`multi` 仍为本地勾选 + `selection:true` 确认 JSON。
  scope 扁平列表显示**工作区相对路径**（目录 muted + 文件名，title/无障碍名仍是完整仓内
  路径），文件夹树保留层级；搜索仍按完整 path。scope 初始勾选 `selected || suggested`
  （建议文件默认勾选，手动取消保持）。
- **scope「继续」不可点根因与修复**：插件声明式 `fl:done` 曾按旧持久化 `selected` 带
  `disabled`，用户在宿主勾选后下一版卡仍灰；现插件移除该 `disabled`，宿主按本地勾选
  （`selection.canContinue`）裁决；旧 HTML 路径保留原语义。
- **Agent 建议直接预选**：插件新增 `flow/advice.js`；交棒 `resume:true + analysis.hints`
  交回后，命中的 scope 文件合并进各目标选择、命中评审人加入已选（≤3、不移除已选）、命中
  ticket 候选设为当前单；`adviceFilesApplied` / `adviceTicketApplied` /
  `adviceReviewersApplied` 各自只应用一次，不覆盖用户后续改选。匹配是启发式（hints 切
  ASCII ≥3 / 中文 ≥2 token 做子串包含），中文短 token 可能多命中：ticket 取第一个命中、
  评审人按候选顺序取满 3 位；该风险已登记，不能当成事实判定。
- **验证（迭代三）**：Host 3 文件 **82 例**通过（flow-card **15**、cardService 41、
  cardActionDispatch 26）；Renderer 实现批次记录 **51/66（含旧 HTML 路径 18 例）**，
  本次文档同步复核 5 文件 **58 例**通过；`ui:check` 8 case × 3 视口 × 亮/暗
  **48/48**（`artifacts/ui-check/meka-submit-dock-BfzyxT`，commit `704b511e2c` dirty，
  zh-CN）；插件 `meka-submit@0.20.0` **311 测试**通过、`main.js` **861,358 字节**、
  SHA-256 `2EF8D9B050D03FCB0AE6F0143B146CEEC30BE6813604136733AC9D7366D447DA`（迭代三时点；
  第五轮已升到 **313 测试 / 864,025 字节 / 5B2CDDD0…054A90**；第六轮 `main.js` 变为
  **863,927 字节 / 1D4864B5…604E0FDA2**；交付审查后曾为 **864,217 字节 / 7130522A…12F094E**；
  迭代七当前为 **877,966 字节 / 7400FED3…1F7B9B**（历史 877,635 / 4D7BB066… 仅记录），
  见下多节）。
  **未验证**：footer/相对路径/建议预选与 Agent hints 的真实会话效果、真实插件/批准/执行器、
  `/kv` 修复后的真实 Host 复验、重启与历史回放、11 语言目检、macOS/Linux、手机/IM/远端；
  PSB 结算后点击不覆盖声明式卡、index flow-scope owner 仅单测；取消/终态回执仍留历史
  （未改）。完整契约见 `Meka 提交流程卡` §9。

#### 2026-12-01 迭代四（第五轮 P0）：v2 active 草稿 30 分钟自动收口

- **真机根因更正**：修复终态立即压缩与 v1 僵尸清理后，真机仍出现 KV overflow；根因是
  **v2 `flow` 按会话各留一条 active run**——用户切会话不点「先不提交」时旧 run 永远停在
  active（真机备份 65KB / 10 条 active），不是 v1 僵尸。
- **修复**：插件 `host/kv-compact.js` 增加 `FLOW_ACTIVE_STALE_MS = 30 分钟`；`kvPutInner`
  **每次 KV 写都先调用** `compactStaleActiveFlowRuns`（不等 48KB 软上限）：把「不是最新
  一条、且 `updatedAt` 比最新 active 早 30 分钟以上」的 active run 标成 `cancelled`、
  `step:'done'`、追加 history note，并 `compactFlowRunForLedger` 压成最小回执摘要；
  `v2ActiveCancelled` 计入自动清理结论。**最新一条 active 永久保护**（可能正是当前等待
  用户的卡），**唯一一条 active 不处理**；随后常规压缩按 2 条上限裁掉过期终态。
- **口径修正**：此前「v2 未收口永远不自动删」改为「v2 未收口**默认保留**；只有比最新
  active 早 30 分钟的非最新 active 才自动收口为 cancelled 摘要」。v1 未收口但非 active 的
  残留仍不永久免删。
- **facts 绝对路径评估（未实施）**：`facts.files[].path` 仍是绝对路径（单 run 约 4–8KB）；
  改「相对路径 + 每目标 root」需同时改 facts 归一、执行参数、指纹/去重、旧账本读取与跨平台
  展示，执行器也要求绝对路径，风险高于本轮收益；本轮不改路径格式，只先治理 active run 数量。
- **风险（如实登记）**：最新 active 的保护只按 `updatedAt` 选一条；用户同时开多个会话、较旧
  会话 30 分钟没有触发 KV 写时，可能被当作超时草稿自动取消（回来看到「已自动取消」回执，
  重新发起创建新草稿）。不能把它理解成「所有打开中的会话都不会被自动收口」。
- **验证现状（第五轮）**：插件 **313 测试**通过；`main.js` **864,025 字节** / SHA-256
  `5B2CDDD0D0D7C00270E90CC2B638D8B7EAFB3A46134BCFCDF7A1779839054A90`（第五轮时点；第六轮
  曾变为 **863,927 / 1D4864B5…604E0FDA2**，交付审查后曾为 **864,217 / 7130522A…12F094E**；
  迭代七当前为 **877,966 / 7400FED3…1F7B9B**（历史 877,635 / 4D7BB066… 仅记录），见下节）；
  Host/Renderer/ui:check 本轮无变化
  （沿用迭代三：Host 82 例、Renderer 51/66 含旧路径 18、ui:check 48/48）。
  **未验证**：修复后的真机备份/真实 Host `/kv` 未复测；多会话并发自动取消的实际体验、
  facts 路径体积未处理；取消/终态回执仍留历史（未改）。

#### 2026-12-01 迭代五：真机 E2E、dev 来源门禁、footer 直出 6、P0/P1 交付审查修复

- **真机 E2E 口径（交付审查后修正）**：dev Desktop 真实会话（session `ef977d8e`）曾走完
  ticket → scope → reviewers → confirm → 原生确认 → executor，P4 新建 CL **6531353**
  （只含 `Assets/Editor/SkillEditor/Skill/Editor/Audio/AudioGroupItem.cs`，default 从 10 降到
  9，其余 9 个未动），P4 Code Review **#6531354**
  （https://p4swarm.xindong.com/reviews/6531354），评审人周文康，工单追踪已登记——**但这次
  P4 写入发生在 P0 修复前**，不能当作修复后验证。P0 修复后在 dev 实例重跑
  `ticket → scope(仓1) → scope(仓2) → reviewers → confirm`，确认卡正常出现（截图
  `artifacts/meka-submit-e2e/p0-confirm-card.png`），未点最终提交、随后「暂不提交」；
  **完整 submit-through-native 未在 P0 修复后重跑**（避免重复 P4 写入）。Git 批次、多仓库/
  多评审人、失败回滚未覆盖。**不得写成「P0 修复后的完整提交流已重跑」**。
- **P0**：`cardService` 新 `cardSeq` 卡片不再继承上一世代 `lastAction`（否则第二步起
  `prepare` 被误判 stale、多步流程会死）；新增 host 用例「keeps the next user generation
  actionable after recording the previous click」。
- **P1-1**：`mekaSubmitApproval` 对 P4/Git 执行参数加 allowlist（未知键拒绝），`message`
  纳入批准弹窗展示（`ghostExecutorSlot.test.ts` 新增「rejects executor args that the
  confirmation plan does not display」「shows the commit message in the plan it will
  execute」）。**展示 = 执行参数，未知键 fail-closed**。
- **P1-2**：`DIRECT_RIGHT_LIMIT` 死常量删除；契约是「取消单独最左 + 右侧 role 排序直出最多
  6（整行最多 7 个按钮）」，renderer 新增「keeps six right-side role actions direct next to
  cancel」。**不再每个 role 只留一个**。
- **P1-3**：评审人 >3 位时插件在卡面 note 明确「最多 3 位…请取消多余勾选」并停在评审人步骤，
  不再静默 slice；Host 不新增 max 契约。
- **dev 来源门禁（用户明确要求，仅 `app.isPackaged === false`）**：非打包 dev 宿主不校验
  Meka 提交批次安装来源；dev 插件直接 `cindy.send` 的 `meka-submit-batch-approve` 由
  `mekaSubmitApproval.ts:mekaDevSyntheticConfirmActionId` 用 `runId+revision` 合成动作 id
  登记来源；执行器逻辑 id（`meka-p4` / `mcpr-project-manager`）在 dev 由
  `index.ts:mekaDevBatchIdentity` / `mekaBatchExecutorIdentity` 重映射到开发实例并返回
  `{instanceId, receipt:'dev'}`。**正式包完全保留市场身份/来源校验**
  （`mekaBatchMarketIdentity`），行为不变；不能据此放宽正式包或让调试副本继承市场资格。
  *（第五轮时点；迭代七已按用户裁决整体移除安装来源校验、正式包也接受本机已启用副本，
  见下节。）*
- **footer 固定位修正**：`DIRECT_ACTION_LIMIT` 4→**6**；取消单独占最左（整行最多 7 个按钮）；
  右侧按 role 排序后不再每个 role 只留一个，功能按钮可多个直出；右侧
  `secondary → advice → back → primary`；主操作始终直出。声明式文案统一
  `cancel`=「暂不提交」、`back`=「上一步」、`primary`=「确定」（工单/范围/评审人/确认单
  一致，确认单不再显示「确认并提交 N 个文件」）。
- **中断与恢复实测**：Agent 回复期间点停止 → 输入队列暂停 → 点「继续发送」后新流程卡正常
  出现；卡片等待期间重启 Desktop 后重新发起流程正常；插件 KV 清理后 12 个旧 active 清到
  2 个，新提交可写（不再 64KB 拒绝）。
- **验证现状（第六轮/迭代五 + 交付审查）**：插件 **313 测试**；`main.js` **864,217 字节** /
  SHA-256 `7130522A4DA15DC1B7C0EF85EA5BEFAB2C321EAABED8FA766CEF0A03312F094E`（迭代七当前
  877,966 / 7400FED3…1F7B9B（历史 877,635 / 4D7BB066…、864,217 / 7130522A… 仅记录）；
  Host
  flow-card **17 例** + ghostExecutorSlot **15 例**；Renderer flow-card **18 例**（本轮新增
  1 条）；ui:check `flow-user-html,flow-user-scope,ticket-choices` 900×720 × Light/Dark
  **6/6**（`artifacts/ui-check/meka-submit-dock-B8NmzV`）。
  **未验证**：P0 修复后的完整 submit-through-native（避免重复 P4 写入）、多仓库/Git 批次、
  失败回滚；正式打包安装来源路径；真实 hints 预选效果；完整 360×360/390×480 矩阵（沿用
  迭代三 48/48）；11 语言目检、macOS/Linux、手机/IM/远端；取消/终态回执仍留历史（未改）。

#### 2026-12-02 迭代七：批次批准来源门禁移除、仓库单位/跳过、富文本确认/回执

- **批次批准不再校验安装来源（用户明确裁决）**：`MekaSubmitApproval.approve` 无卡片
  `noteMekaAction` 时，只要 `mekaSourceEligible` 为本机已启用、逻辑身份为 `meka-submit`
  的实例（含 packaged 里的 dev / 手动副本），就用 `runId+revision` 合成 action 继续走原生
  确认；`MEKA_BATCH_SOURCE_UNTRUSTED` 分支删除，不再作为用户可见失败。`index.ts` 的
  `mekaIsDevPluginInstance/mekaLooksLikeDevInstance` 不再只看 `app.isPackaged` 或
  `ghost.manifest.id==='meka-submit'`（dev 运行时 manifest 常是 `meka-dev-*`）；
  `mekaBatchExecutorIdentity` 不再要求市场身份，只要求本机启用 + 版本，dev 运行时优先映射；
  正式包也接受本机已启用副本。**保护点**改为原生确认框 + 精确执行计划 + P4/Git args
  allowlist。**风险**：失去安装来源证明，本机任何已启用且自称 `meka-submit` 的副本都能发起
  批准请求，安全依赖真人点击原生确认；不得据此弱化确认框/计划/allowlist，也不得给其它插件
  补批次能力。
- **旧 packaged 宿主兼容（插件侧单仓回退）**：旧 asar 仍会对单仓批次返回
  `MEKA_BATCH_SOURCE_UNTRUSTED` / `MEKA_BATCH_TARGET_UNSUPPORTED`；插件
  `flowHostBatchApprove` 对单仓、非交棒场景把这两个 code 当 `unsupported`，退回既有的
  「原生确认 → 一个 `executor-request`」链路（`flowExecuteLegacySingle`），旧宿主也能完成
  单仓提交；**多仓/交棒仍 fail closed**，不拆多次确认。**新宿主根修在 host；旧宿主靠插件
  回退**，这是兼容降级，不是宿主安全门放宽。单测「旧宿主单仓来源拒绝：退回旧原生确认链并
  完成单仓提交」已加（313 全过）。
- **仓库单位与跳过**：插件 `flowRepoKey` 按 P4 工作区根 / Git instance+submodulePath 去重；
  `flowCanSkipTarget = flowRepoCount>1`——单仓库不显示「跳过此仓库」，多仓库按仓库组跳过；
  scope 页 `仓库 N/M` 按实际仓库计数（P4 同根多 CL 算一个仓库）。
- **确认/回执卡样式重做**：新增 `flowRichHero/flowRichSection/flowRichRepoCard/
  flowRichDefinition/flowRichMessage`；确认卡改为 hero + 仓库卡片 + 提交信息 + 评审/追踪 +
  Agent 解读，回执/失败/取消改为结果 hero + 仓库结果/原因 + 下一步，去掉旧表格式整串行。
  Host `MekaFlowCardShell` 高度改内容自适应（user `min-h-160px/max-h-48dvh/440`、
  receipt `max-h-clamp(200,45dvh,420)`），body `px-3 py-2`，footer 固定；ui fixture 高度
  断言改为「内容适配且不超上限」。
- **验证（迭代七）**：插件 **313 测试**（含旧宿主单仓回退）；`main.js` **877,966 字节** /
  SHA-256 `7400FED34BA17D62B3647C965B996C80A518003976C01DE1B1737C2A941F7B9B`（历史旧值
  877,635 / 4D7BB066…、864,217 / 7130522A… 仅作记录）；Host ghostExecutorSlot **15**、
  flow-card **17**、ghostCardStore **24**、Renderer flow-card **18** 通过；ui:check
  `flow-user-html,flow-user-scope,ticket-choices` 900×720 × Light/Dark **6/6**
  （`artifacts/ui-check/meka-submit-dock-pZrd8C`，commit `dadda08dae` dirty）；富文本预览
  `artifacts/ui-check/meka-rich-preview.png`；stale-card 实机证据见其任务报告
  （`artifacts/meka-stale-card/`）。
  **未验证**：**没有**在新代码上重跑完整 submit-through-native（用户截图 #6533100 是用户
  环境事件，不当作本仓实机步骤）；正式打包安装来源路径/打包版真实 E2E、Git 批次、多仓库/
  多评审人、同根多 CL、按仓库组跳过、失败回滚、11 语言/窄窗目检等仍未覆盖。

### 11.51 2026-12-01 Meka 会话提示词注入（order 75，PSB「会话管理」读取口）

- **背景**：PSB 侧新增「提示词注入」配置（0.1.149 前页面名为「CindyMeka · 会话管理」；
  0.1.148 起收敛为**部署级单条 + 适用工作区类型**、项目维度退休），并提供只读接口
  `GET /api/meka/session-prompts`（Cindy Bearer 白名单只放行 GET；写口只给网页管理员）。
  产品要求：**启动 Meka 助理会话时取一次、有内容就追加到 system prompt，取不到就忽略**。
- **本仓改动（Cindy 端）**：
  - 注入层新增第 5 段 `meka.session-prompt`（`MEKA_PROMPT_SEGMENT_ORDER` 的 order **75**，
    角色段之后；未重排任何既有段）。文本唯一来源 `meka-injection/mekaPrompts.ts` 的
    `mekaSessionPrompt`（marker `[MEKA_SESSION_PROMPT]`、段首安全边界声明、整段 20,000
    UTF-16 上限、多条按返回顺序全部保留）。
  - 判据 `mekaResolvePlan.ts` 的 `isFirstTopLevelLaunch`：没有 `resumeSessionId`、持久行
    `sdkSessionId` 为空（含 `'<pending>'` / `'<failed>'` 占位）、非 worker（opts / vendorOptions
    / 行三处）、非 `parentSessionId` 派生的 fork / side-chat。**不做持久标记**（产品口径
    「启动会话时传一次」；`/clear`、切引擎、PSB 会话透明重建后再次启动会重新判为首次）。
    同一份 opts 二次 bootstrap 用 marker 去重（psb 分支是真正走到该保护的路径）。
  - 适用范围：带 Meka 成对绑定的会话（Meka 分支，四段之后追加）+ PSB 远程工作区会话
    （`opts.remoteHostId` 为 `psb:` 的 **transport 级窄分支**：即使意外带绑定也只追加本段，
    **不写**绑定 / vendorOptions / 技能快照 / MCP；`didApply` 仍为 false）。其它会话零请求零写入。
  - 数据源：`meka-psb/mekaPsbSessionPrompts.ts`（只带 `workspaceType` 三态参数 `local` /
    `remote` / 不传 = 不区分、Connection JWT、**2s 是含取令牌的总等待上限**、512 KiB、
    条目 ≤200、只读 `id/title/content`、忽略 0.1.147 起可空的 `workspace` / `workspaceType`
    与时间戳；401 只失效精确 audience 缓存、不重放；响应结构错误整包丢弃、空白正文单条跳过，
    拒绝控制字符 / C1 / 双向控制符 / 行分隔符 / 换行标题 / 反射 Bearer token）+
    `maker-host/meka-session-prompts.desktop.ts` 启动期注册进
    `meka-injection/mekaSessionPromptSource.ts`。未注册（mock / 被动实例 / 测试）⇒ 零影响。
  - fail-soft：400（现网 0.1.146 仍要求 `workspace`/`workspaceType` 必填）/ 401 / 403 / 404 /
    5xx / 超时 / 畸形 / 空 → 整段不渲染，会话照常启动；日志只记阶段 / 状态码 / 条数 / 字符数 /
    工作区类型，不记正文与标题。
- **契约与跨仓**：PSB 侧目标形状是「只带可选 `workspaceType`、不传项目、默认拉取」；客户端已
  按此实现并忽略范围字段（无参请求同样兼容「不区分」）。跨仓条目登记为
  `docs/collaboration/psb-remote-workspace-contract.md` 的 **CINDY-RW-18**；接口工程口径见
  `docs/dev-rules/meka-psb-host-access.md`。system prompt 改动登记（含「机制确认 ≠ 内容确认」的
  治理前提）见 `docs/dev-rules/maker-core-and-agent-behavior.md` §4.5；注入层契约见
  `docs/dev-rules/meka-injection-layer.md` §3.4；产品口径见
  `docs/product-rules/psb-remote-workspace-sessions.md` §2.4。
- **兼容边界**：不改身份层（`psb:` 仍不是 Meka 绑定会话、`isMekaAssistantSession` 仍返回 false）、
  不改 DB schema、不加 vendorOptions 键、不挂技能 / MCP、不新增 audience / 端点开关；旧 PSB
  （0.1.146）请求 400 ⇒ 功能自然不生效，不报错、不影响会话。
- **已知边界**：同一 bootstrap 内 resume→fresh 回退（供应商组换机重试等）不会重新判首启 ⇒
  新原生会话没有本段；Review 会话的 `userPrompt` 被 harness 丢弃，本段不达模型。
- **验证**：定向实跑 `meka-psb/__tests__/mekaPsbSessionPrompts.test.ts`（13 例）+
  `mekaRuntimeInjection.test.ts`（含本段 13 例，共 38 例）+ `mekaRuntimeInjectionBaseline.test.ts`
  （19 例）= **3 文件 / 70 例通过**；主进程 `tsc --noEmit -p tsconfig.main.json` exit 0；
  `pnpm check:dev-docs` 通过。**未验证**：PSB 侧可选参数查询上线后的真实 200、真实 Cindy JWT、
  真实 Electron 会话里模型对这段配置的行为影响、跨电脑（`agentDeviceId`）会话。

### 11.52 2026-12-02 第九轮上游同步（`origin/main` → `meka/main`）

> 本条是**新条目**，不改写任何带日期的历史原句。逐组解决结论、阶段 A/B/C 实跑与「未验证 + 原因」登记写在
> [`2026-12-02-origin-main-to-meka-main.md`](./2026-12-02-origin-main-to-meka-main.md)。

- **基线**：上游最终端点 `a53521456b`（merge1 目标 `c429873117`；同步期间上游又前进 2 提交
  `60d94489a0`/`a53521456b`，由 merge2 并入）；`merge-base` = `e8b5e2fd965c70c30959fca3f1b3449b299ae61a`
  （= **第八轮登记的上游端点**，第三～八轮裁决继续有效）。上游独有 **5576** 提交（merge1；+2 = merge2）/
  **9849** 文件 / `+1511809 −175906`；本仓合并前 `c349c22493`（Meka-only 共 264 提交，其中**本轮真实增量 51**
  提交 / 631 文件：A250 M370 D9，覆盖 12 个能力域）。Git 冲突 **238**（**229 `UU` + 4 `AA` + 5 `DU`**），按
  10 个并行能力组解决（g-core/g-db/g-docs/g-i18n/g-identity/g-makeripc/g-plugins/g-uichat/g-uinav/g-wl26）；
  合并提交：**merge1 `5dc2c1491c`**（父 `c349c22493` + `c429873117`）、**merge2 `ae7b50c25c`**
  （父 `5dc2c1491c` + `a53521456b`）；随后修复批次：**集成修复 `f84fda6b68`**（父 `ae7b50c25c`，
  typecheck / guard / 构建元数据，**67 文件**）；**guard 收口 `092235cc3d`**（父 `f84fda6b68`，4 测试）；
  **测试轨回归修复 `2d0b432f67`**（父 `092235cc3d`，**39 文件**：4 处生产修复 + 测试/夹具适配 +
  `scripts/meka-*-smoke.mjs` 与 shared 模块 + mobile `cindy://` 深链；**产品代码冻结**）；
  **smoke 取证修复 `99268cba71`**（父 `2d0b432f67`，**2 个 smoke 脚本**，产品/测试代码未变）；
  **收口修复 `7aba6246ee`**（父 `99268cba71`，**3 文件**：确认框键盘守卫状态泄漏**产品修复** 2 文件 +
  maker-cc-manager `remote-query` 测试契约对齐 1 文件；**最终代码 HEAD**）。
- **DB 顺移追加**：上游新增 **21 条**（`0150`–`0170`）→ Meka **`0153`–`0173`**（21 SQL + 15 companion +
  21 snapshot + `_journal.json` 174 条 idx `0..173`；已发布 `0000`–`0152` 零改动）；偏移用 blob 相等 +
  三重对照证明。**实跑**：`db:validate` **6/6 PASS**（174 sql / seq `0000..0173` / 174 snapshot /
  68 companion 全 CommonJS / `drizzle-kit check` 无 drift / canonical 冻结 153 SQL + 53 script / `violations=0`）。
- **跨组裁决（必须知悉）**：① Pi 披露回执改为上游新语义（≤2048 内联 / 大工具定向查阅 `cindy_mcp_list_tools`；
  披露门判定、记账、指纹与拒绝时机不变；「大工具首发可能多一轮」已登记权衡）；② 收下上游新增第 13 语 `id`
  （Meka 专有 key 英文兜底 940 条，登记为本地化后续项）；③ `buildTaskDeepLink` 的 Meka interop 修正
  （带 `deviceId` → 上游 wire `cindy://`，3 个消费点统一 + 2 条断言）；④ `glossary.json` 按 id 重排并回插
  Meka 独有 `vision-bridge`（246 条升序），`glossary-baseline` 交集为 0 故恢复 0 条；⑤ WL-26 的 host-settings
  上报域裁剪（frozen v2 wire 叶子 `logUpload.crashAutoUploadEnabled` 保留为 `{status:'unsupported'}`）；
  ⑥ 结构审计 8 条 `--allow`（5 条 WL-26 有意不接 + `AGENTS.md` 搬迁 + `bots.ts` / `projectManagement.ts`
  上游重构后语义重挂）。
- **验证状态**：阶段 A **实跑 PASS**（merge1：`blockers=0` / `dropped=0`（8 条逐条 `--allow`）/ `review=54` /
  `generated=33`；merge2：`blockers=0` / `dropped=0` / `review=0` / `generated=0`）。阶段 B **静态/轻量门禁已定稿**
  （终轮 SHA `f84fda6b68`）：desktop typecheck 四片 **exit 0 / 0 error**（首轮 72 错误 → 0）、3 个 package build 3/3、
  `db:validate` 6/6（174 sql / 174 snapshot / 68 companion / 无 drift）、lockfile frozen PASS、i18n exit 0（20932 key × 13 语）、
  glossary exit 0、brand/endpoints/design-inventory exit 0（67 surface）、dev-docs 15/15、notices 15/15、
  restart-remote 105 pass/5 skip、whitelist-contract 5/5、test-hygiene 343 files、built-in-skills version 280；
  `test:guard` 首轮 21 failed → `092235cc3d` 复跑 **PASS**（exit 0 / 0 failed）。
  **测试轨终轮（HEAD `2d0b432f67`）**：`test:runner` **PASS**（940 tests / 920 pass / 0 fail / 20 skip；atomic rename PASS）；
  db tier **仅 1 条已知环境项**（zh-CN `botRemoteEditors`；合计 2701 tests / 1 failed / 2694 passed / 6 skipped，
  chunk2 单跑 865 passed / 6 skipped / exit 0）；unit tier 终轮（HEAD `2d0b432f67`，1769s）exit 1、**8 files / 11 tests**
  （环境 symlink EPERM 6 tests/5 files + F7/F8 4 tests + F6 1；mobile 整 workspace PASS）；F6（上游契约与 Meka
  `onSessionClosed` 回调并存 → 测试对齐后 16 passed）与 F7/F8（`confirmDialogKeyboardGuard` 模块级状态跨 render tree
  泄漏吞 `Esc` → **产品修复**后 106 passed、回归 6 files/104 passed）已由 `7aba6246ee` 收口 ⇒ **除环境项外 unit tier 已无
  可复现非环境红**；**如实登记：unit tier 未在最终 HEAD 全量重跑**（只重跑失败部分，全量绿以 CI 为准；报告 §3.3.1/§4）。
  **阶段 C（HEAD `99268cba71`；产品代码=冻结 `2d0b432f67`）**：C1 restart/verdict **PASS**、C2 whoami **PASS**、
  C3 ui-smoke **PASS 2/2**（`checks=14 pass=12 fail=0 unverified=2`；WL-10 两次 25 options）、C5 self-test **PASS 37/37**；
  C4 session-smoke `checks=11 pass=9 fail=2 unverified=0`，fail 仅 **WL-11.5/WL-11.17**，登记为
  「未验证（模型拒绝输出探针；探针只索取 projectId/roleId 与清单绝对路径，默认 claude-code 引擎拒答）+ 原因 + 证据」，
  **维护者 2026-12-02 22:05 书面接受**；C7 无授权未跑（本期报告 §3.4/§3.4.1）。
  **阶段 C/SHA 说明**：smoke 与阶段 C 证据采集于 `99268cba71`（产品代码=冻结 `2d0b432f67`）；最终 HEAD
  `7aba6246ee` 新增的 2 个 renderer 产品修复未重跑 smoke（由 F7/F8 定向 106 passed 覆盖，登记见报告 §4）。
  reviewer 独立语义复核 **0 BLOCKER**；RISK-1（`pluginPublishingSource` 的 Meka 用例在 UU 收口被误丢）已恢复
  （现 **12 tests**，旧文档「11 tests」已更正）；RISK-2 的覆盖缺口已收口 —— `service.test`（409 tests）与
  `ghostWorkdirGate.test`（317）恢复，`GhostPluginCard`/`api.test`/`GhostPluginPage.navigation` 修复，
  `GhostManager` 账本替身按「懒加载可接受」登记。
- **未验证 / 风险（不得读成通过）**：真机打包 / 真机更新 / 移动端冷更**实机**；Light/Dark 与 13 语**人工目检**；
  WL-4 端到端 V1–V4 与三引擎实机（缺 MCPRouter 账号/实例/Gateway key）；WL-27/27.1/28/30 正式部署与
  PSB/device-link 实机；macOS 更新脚本行为层（需 macOS CI/真机）；`licenses:generate` **未跑**（会写 tracked
  生成物，一致性由 notices 15/15 证明）；新增白名单项 WL-36/WL-37 的实机步骤；**WL-11.5 / WL-11.17**
  （C4 session-smoke 两项：未验证＝模型拒绝输出探针，探针已按契约只索取 `projectId`/`roleId` 与清单绝对路径，
  维护者 2026-12-02 22:05 书面接受，不再复跑）；**unit tier 未在最终 HEAD 全量重跑**（按用户要求只重跑失败部分；
  全量绿以 CI 为准）；**阶段 C 未在最终 HEAD `7aba6246ee` 上重跑**（证据采集于 `99268cba71`，最终 HEAD 的确认框
  键盘守卫产品修复由 F7/F8 定向 106 passed 覆盖）—— 逐项见本期报告 §4。
- **文档收口**：`database-and-migrations.md` 已补第九轮编号现状；白名单新增 **WL-36**（app-context 当前用户）、
  **WL-37**（插件执行器直调 + 会话忙态），并补 WL-26 的 host-settings 边界；本条目与当期报告互相链接。

### 11.53 2026-12-07 第十轮上游同步（`origin/main` → `meka/main`）

- **基线与提交**。将 `origin/main@52c5547b5b` 合入 `meka/main@6e4646e68f`，merge-base 为 `a53521456b`。203 个冲突路径由 8 路并行解决。双父合并为 `846652cf24`，最终代码 HEAD 为 `ed9e000b89`。
- **保留的 Meka 边界**。Drizzle 冻结 `0000`–`0174`，上游增量 +4 追加为 `0175`–`0180`。接纳 Condition B+ 并保留 Meka 专属约束，维持 WL-26 禁用 SLS 上报，更新 Cindy 插件市场同步基线至 `0.1.160`。
- **验证与待验收**。结构审计零 blocker，静态和类型门禁通过。最终代码完成 unit 回归定向复验，未重跑完整 unit tier。Windows 环境失败与未执行的阶段 C 验收逐项登记，记录时尚未推送 `origin/meka/main`。见[第十轮同步报告](2026-12-07-origin-main-to-meka-main.md)。

### 11.54 2026-12-08 MCPRouter 远端 Codex 隧道统一纳入主机级释放生命周期

- **背景**：线上排查 MCPRouter 远程会话连接冲突（`cc-manager Claude runtime changed while another tunnel is active`）发现：除 MCPRouter 服务端自身缺陷外，Cindy 客户端仅将 `psb:` Codex app-server 隧道接入 `registerRemoteHostTransport` 与 `releaseTunnelCodexControlChannel`，`mcpr:` Codex 隧道与控制通道未纳入主机级生命周期管理，导致退出/归档会话后仍长期占用远端 `codex-bridge` 隧道。
- **变更**：
  1. `remoteTransportRegistry.ts`：`createMekaRemoteTransportLifecycle()` 升级为按 host 引用计数（支持同 `mcpr:`/`psb:` 多 Codex 会话并发互不误伤），新增 `releaseMcprSessionTransportsIfUnused()`。
  2. `maker-host/index.ts` 与 `mcpr-codex-capability.ts`：`mcpr:` 与 `psb:` Codex transport 统一登记 `registerRemoteHostTransport` 并在终态释放缓存的 `mode=cc-mgr` 控制通道；`onStartFailed(!runtimeMayBeAlive)` 释放残留隧道；新增 `releaseAllTunnelCodexControlChannels()`。
  3. `localDb/ipc/sessions.ts`、`maker-ipc/register.ts` 与 `bootstrap-electron.ts`：会话归档/删除、worker 回收时按活跃 Codex 判据收口空闲 `mcpr:` 主机隧道；账号切换与退出应用时统一清空全部远端隧道与 Codex 控制通道。
- **边界**：MCPRouter 服务端四项缺陷（`ccMgrDaemon` 启停竞态、`capability-only` 阻塞 `cc-mgr`、`proxyAgentTunnel` 缺客户端心跳、`assertCcMgrBundlePin` 拦 CDN `0.0.13`）属独立服务端仓范围，本次未跨仓改动。

### 11.55 2026-12-10 第十一轮上游同步（`origin/main` → `meka/main`）

- **基线与并行合并**：将 `origin/main@d84f8278c16` 合入 `HEAD@de9eb864787`（merge-base `52c5547b5ba`，新增 721 提交含 `#16487` 零普通注释门禁），450 个冲突路径由 6 路 Orca Worker 零重叠并行解决并经 `audit:merge` 去注释逐项审计确认无实质代码丢失。
- **关键边界与修复**：Drizzle 保留冻结 `0000`–`0174` 与 `0175`–`0180`，上游 `0177_review_start_receipts` 顺移为 `0181_review_start_receipts`，并在 `localDb/migrate.ts` 补齐 `0091` 外层事务外键守卫；清理全部 Desktop/Mobile 上游新增 WL-26 SLS 结构化诊断上报链并独立保留启动反馈官方群入口；通过 Desktop 边界端口注入恢复 Node Host 零 Electron 依赖（60/60）并补齐 123 个 Meka 通道债务基线；同步上游插件市场基线至 `0.1.172`（`d84f8278c16`）；全量 13 项静态门禁、45 workspace 类型检查与 `test:guard` 通过。见[第十一轮同步报告](2026-12-10-origin-main-to-meka-main.md)。

### 11.56 2026-12-10 PSB 个人项目与 Meka 提审

- Desktop 从 PSB 读取个人远程项目，提供独立的任务和 Worker 目标，并可流式下载构建产物供本机启动。
  详见[轻量远程项目设计](../plans/auto-review-collab/11-lightweight-remote-projects-design.md)。
- Meka 工作区提审入口随活动 Meka 会话的权限显示。自由共享会话的获准成员可使用房主宿主提供的提审表单，
  房主宿主记录发起成员与运行编号。旧端缺少这项协议能力时，协作仍沿用既有通路。
- 试验环境已用 PSB 0.1.181 验证个人项目、本机节点与 GitLab 子仓目标。提审按钮与房主表单已通过合成双端联验。
  真人安装授权、真人双端与现场云审的待验条件见[验收和硬阻塞记录](../plans/auto-review-collab/06-multi-repo-decoupled-execution-plan.md)。

### 11.57 2026-12-12 Meka 本地初检宿主桥接

- 插件可以用 `requestSchedule({ name, prompt, routineEventTrigger: { eventName } })` 预填自己的已声明事件。
  Desktop 调度表单预选该安装实例和事件，用户仍可选择模型并确认保存。已有定时草稿和运行前检查继续使用原字段。
- `meka-p4.local_check` 接受 `{ runId, targetType?, directory?, callId? }`。`targetType` 可为
  `local_p4`、`local_git`、`mcpr_remote_git` 或 `psb_remote_git`，省略时沿用 P4。
  PSB 绑定运行、选区和规则版本，宿主读取文件证据。远程 Git 初检按指派人和现有租约校验，可在接手人的设备执行。
  明确取消指派会停用原提交人的初检权限，历史缺少指派字段的运行仍按原提交人校验。结果提供 `passed`、`durationMs`、`summary` 和 `items`，
  保留 `checkRevision`、`issues`、`policyTampered` 供旧调用方使用。插件上报 PSB 时取报告字段并补 `round` 和 `checkedAt`。
- `prepare_cl`、`shelve_for_review` 和 `repush_mcpr_review` 接受 `source`、`leaseToken` 和 `expectedDigests`。
  写入请求仅在 `source: 'local_fix'` 时接受租约和预期摘要，并要求 PSB 运行处于 `local_fixing`、当前设备持有效执行租约，以及修复预期字节的 SHA-256
  映射（删除为 `null`）。P4 使用 CL 完整选区的原始字节摘要，MCPR 使用本次修复改动路径的摘要。插件应在修复时保留
  预期摘要，写入或重推前复核失败时桥接返回 `LOCAL_FIX_DIGEST_DRIFT` 或 `LOCAL_FIX_SCOPE_VIOLATION`。
  shelf 和 MCPR 重推成功后返回执行来源及租约供插件随 PSB 刷新请求提交，MCPR 追加同时检查原评审分支的提交号。
- PSB 远程工作区现有 VCS 读口提供限长 diff，宿主遇到内容不完整时会返回失败检查项。MCPR 初检查阅 PSB 固定提交的
  可用文件内容。 `local_git` 需要 PSB 返回该类型的可信运行绑定。跨仓部署以及真实仓库联调待验证。

### 11.58 2026-12-13 发起提审时指定本地初检经办人

- 新建提审默认指派当前登录人。更新时沿用开放提审回执中的经办人，显式空值继续显示待认领。
  多仓提审沿用各仓库的经办人，用户显式选择经办人或留空时应用到本批所选仓库。
- 选人窗沿用 `MekaPersonPickerDialog` 的单选模式。`list-reviewers` 的
  `purpose: 'local_check_assignee'` 读取各职能成员。程序评审人仍按程序职能筛选。
- PSB 批量登记的每个提审项接收 `localCheckAssignee` 对象或显式 `null`。PSB 提交 `6fd437b7d4c`
  提供批量登记写入和开放提审回执契约，客户端部署依赖该服务端版本。

### 11.59 2026-12-13 Meka 托管本地初检与诊断修复

- Desktop 为已批准的 Meka 工作区安装实例管理本机事件驱动的初检自动化。插件使用
  `meka-p4.capabilities` 核验四个托管动作，读健康态后由用户发起创建、修复、停启和查看运行记录。
- 每账号保存托管绑定和预设版本，沿用现有调度表。旧预填弹窗创建的单条匹配任务可认领。
  模型配置继续可在自动化页维护，默认模型同步由用户显式触发，已失效绑定在修复时重新解析。
- 本机提审诊断包含健康态、模型、事件和最近运行，以及 MCPR 和本机已配置 GitLab 凭证探针。
  修复完成后重采集，设置和登录类动作返回原页面时复检。共享访客沿用只读诊断。
- 托管预设及原生预填都以合法占位 cron 保存纯事件触发，关闭定时触发。获批工作区面板可经 `meka-p4.show_toast` 显示宿主全局反馈。
- 参见[宿主白名单 WL-36](../dev-rules/meka-whitelist-verification.md#wl-36-meka-托管本地初检自动化2026-12-13)。实机联验待执行。

### 11.60 2026-12-13 Meka 提审文案

- 提审、文件选择、提交结果和诊断使用易懂的中英文说明。常用的 Git、P4 和 Jira 名称保留。
- 诊断摘要复制面向用户的检查结论。完整数据、导出文件和折叠的技术详情保留排障信息。
- 文案门禁遍历中英文提审翻译和诊断检查结果，检测误用的代码字段、工程术语和中文界面里的英文原错。

### 11.61 2026-12-13 自动初检启动状态和排队提示

- 修复、启用或暂停自动初检后，Cindy 等到该任务的事件订阅更新完毕，再返回健康状态。
- 提审诊断显示当前待检查的事件数，避免把等待启动看成没有任务。处理自动初检设置时，诊断卡片保留当前信息并禁用重复操作。
- 诊断卡片列出需要处理的问题、模型提示和最近运行记录。操作完成后用全局提示显示结果，插件看板同时刷新自动初检状态。

### 11.62 2026-12-13 提审动作原生确认

- Cindy 通过 `confirm_review_action` 展示中止提审、紧急介入、直接合并、批准合并和退回修改的确认弹窗。
- 弹窗复用原生选人界面，按操作展示原因、关联提审和单独合并确认。确认结果返回调用方，业务动作仍由插件和 PSB 校验。
- 原生确认支持重试合并与 P4、GitLab 的提交和合并选项。项目默认值供用户编辑，确认后的每项选择回传给插件用于 PSB 审计。
- 仓库详细说明采用固定大小的输入框，诊断中的技术详情沿用原生箭头。

### 11.63 2026-12-13 多仓合并预览

- 合并前在 Cindy 展示相关仓库、文件和检查结果，允许逐仓调整提交选项。已入库的仓库只读跳过。
- 确认时回传所选范围、逐仓版本与选项。可拆出的直接合并操作须单独确认风险。
- 文件清单移入独立的只读弹窗，支持列表、目录树与按需查看改动。P4 合并只显示提交说明和清理开关。
- 合并确认窗可从标题行打开当前提审关联的 Jira 需求。

### 11.64 2026-12-13 提审看板快捷入口

- 本机可提审时，已启用且已批准的 Meka 工作区插件在会话顶部「提审」左侧提供「提审看板」。按钮打开或选中左侧的现有插件页签。
- 支持正式版和开发版，两者同时可用时优先正式版。共享访客沿用房主侧的提审入口，看板快捷入口仅适用于本机插件。

### 11.65 2026-12-13 中止提审可同时关闭关联评审

- 插件提供关联评审时，原生中止确认窗可预选同时关闭 Swarm Review 或 GitLab MR，用户可取消勾选。
- 确认和宿主代提交保留用户的布尔选择。省略选项的旧插件沿用原流程。同步关闭依赖新版 PSB。

### 11.66 2026-12-14 提审错误与本机执行记录

- 发布和 PSB 回执附带凭证脱敏后的结构化根因，保留 P4 trigger、Git hook、路径和上游错误码。
- 使用既有 `meka_submit_runs` 记录提交草稿、执行状态、自动修复次数和待补登请求。发布结果未知时
  保留现场，已发布的评审按原幂等请求补登。客户端与真实 PSB、Swarm 及 MCPRouter 实例的联调尚待验证。

### 11.67 2026-12-22 第十二轮上游同步（`origin/main` @ `c2753dc8cbcd`）

- 详录见[第十二轮上游同步报告](2026-12-22-origin-main-to-meka-main.md)。
- **基线与冲突**：合并前 `HEAD`（与 `meka/main` 对齐）`6f988977cef9` ← 上游 `origin/main` `c2753dc8cbcd`（相对 merge-base `d84f8278c166` 新增 2,889 个提交，HEAD 独有 564 个提交）；285 冲突路径（265 `UU`、6 `AA`、14 `DU`、0 `UD`）按 6 路零重叠分片并行解决，提交链路 `1656c02164ec` → `d2836a04de11` → `c867c5f1d64d` → `4e285b39e823`（均含 DCO）。
- **核心边界与升级**：Drizzle 顺移 +4（`0000`–`0181` 冻结，上游 `0178`–`0182` → `0182`–`0186`，保留 3 张 Meka 表 snapshot 链与 0091 外键保护，`db:validate` 7/7）；WL-26 清除 14 个 `DU` 与 12 处新增断链上报调用方；抽离 `mekaShareBindingTypes.ts` 守住 Host 零 Electron 边界，冻结 Host 通道 v2 `mekaCutover`（2,018 通道 / 229 债务，`229 ⊂ 832`）；上游插件市场同步基线更新至 `0.1.198`（`23943ceee2a7` / `c2753dc8cbcd` / `2026-12-22`，`PLUGIN_SPACE_HEADER_ENABLED = false`），`plugin-protocol` 推进至 `v3.13.0-meka.1`；另收口 Zod `4.6.7`、`loudness` 移除适配、9 处 Meka 弹窗契约、13 语种 25,430 key 与法语复数 `sessions Agent`、`pnpm-invocation.mjs` 同级 `pnpm.cmd` 存在性回退、`built-in-skills` v425 与 `windows-directory-pin`。
- **审计与验证**：`audit:merge` `blockers=0`，逐条三方裁决修复 4 处遗漏（`inlineDbWorkerCode.ts`、`GhostFormDialog.tsx`、`PluginModelPickerViews.tsx`、`ScheduleFormDialog.tsx`），7/7 高危 Meka 不变量无损，Wave 3 独立复审 **PASS**；14/14 静态门禁（含 `pluginDistributionContract.test.ts` 30/30 与 `check:test-hygiene` PASS / 485 files）、44/44 workspace typecheck、`test:guard`、DB tier 197/198、`test:runner` 1,277 pass / 34 skip / 1 fail（3 处失败均为已知 Windows 非管理员 symlink `EPERM`）；阶段 C 桌面端实机验收、完整 `--tier unit`、签名打包产物与远端 `client-ci` 待后续执行。

### 11.68 MCPRouter 登录资料升级迁移

- 自 0.0.61 开始，MCPRouter 登录资料按 Cindy 账号隔离。本次将旧资料迁移移到连接读取前的准备流程，归属可验证后重试，读取失败的旧文件留待后续恢复。
- 当前账号的重新登录、注册和主动断开优先，迁移在写入前检查当前配置及凭证。迁移等待或本地文件不可用时，宿主和插件沿用不可用状态，设置和项目选择器提供恢复提示。
- 回归覆盖延迟迁移、部分文件迁移后恢复和换号隔离。受影响环境的实机升级仍待验证。
- 旧版配置先迁而凭证未迁的状态通过用户主动重连修复。账号归属和连接身份不明确时保留旧文件，外部账号相关的项目绑定和 MekaDesign 鉴权材料不合并。
