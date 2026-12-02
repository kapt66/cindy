# 区域与版本关系

> Cindy Meka 例外：`meka/main` 的 Desktop 使用单一安装身份、固定更新渠道和登录时可选
> 服务区。本文件的构建版别命名规则仍适用于普通 Cindy，不应用来重新派生 Cindy Meka
> 的 exe、appId 或 userData。

> **状态**：权威产品规则（authoritative）
> **适用范围**：所有涉及区域分支的产品行为、身份命名、默认值、UI 标注与对外表述
> **读取时机**：新增或修改区域分支逻辑、构建身份、端点选择、区域相关 UI 或对外
> 文案之前
> **适用路径**：`apps/desktop/src/shared/{brandRegion,regionCode}.ts`、`packages/maker-shared/src/brandIdentity.ts`、
> `packages/maker-shared/src/{clientEndpoints,clientEndpointSchema}.ts`、`config/endpoint*.json`、
> `scripts/shared/{client-endpoint-build-env.cjs,desktop-dev-region.mjs}`、
> `apps/desktop/src/main/{clientEndpointsService,regionUserData}.ts`、
> `apps/desktop/scripts/package-desktop.mjs`、`apps/mobile/app.config.js`、
> `apps/mobile/src/config/clientEndpointStartup.ts`、`apps/mobile/scripts/lib/mobile-dev-region.mjs`、
> `scripts/brand-terminology-guard.mjs`

## 1. 基本关系

Cindy 是一个面向全球的产品。中国大陆版是它为当地法规、网络与服务依赖单独构建的
版本，不是主版本，也不是唯一基线。

这不是"国内版 + 出海版"的关系。产品叙事、命名、默认值和界面表达都应体现同一个
结构：**Cindy 本身就是全球产品，被单独标注出来的是中国大陆版**。

原因：

- 产品定位如此。Cindy 从第一天就面向全球用户构建，不是先做国内、再做海外输出。
- 相反的结构会主动触发"某中国公司的海外版"这一联想，与产品实际定位不符。
- 工程侧的区域标识本来就是 `global` / `cn`（`config/endpoint.global.json`、
  `CINDY_AUTH_REGION`、`--region=global`），产品口径与工程标识一致，减少歧义。

### 1.1 两个发行版本与第三个构建身份

`CindyRegion` 有三个值（`packages/maker-shared/src/brandIdentity.ts`）：

- `global` 与 `cn` 是**面向用户的两个发行版本**，本文的全部条款针对它们。
- `dev` 是**内部开发构建身份**，不是发行版本：它有自己的标识符（`CindyDev`）与端点
  清单（`config/endpoint.dev.json`），行为语义归 cn 系。

本文涉及对外表达的条款（§2.1 的无限定词归属、§2.3 的标注规则、§2.5 的对外口径）
**不适用于 `dev`**——它不面向用户发行，带 `dev` 限定是其身份本身而非"被标注的变体"。
§2.2 的缺省方向对它适用：未显式指定区域时落在 `global`，不落在 `dev`。

新增区域相关判断时，不要把三个值当作并列的三个版本处理。

### 1.2 Cindy Meka 的运行期 edition 例外

Cindy Meka 使用单一安装身份，并允许用户在登录页选择 CN / Global 服务区。对该产品线，
`CURRENT_CINDY_REGION` 只表示安装包构建区域以及未登录时的启动默认值；登录后有效产品能力
必须读取认证快照的 `edition`。企业 SSO home-realm 发现只改变认证与账号业务端点，不改变
用户显式选择的 edition。

**为什么这条例外必须存在（2026-09-11 裁决）**：上游把区域当**构建期**维度、运行期不可切换
（本文 §2.4）；但 Cindy Meka 的**不同服务区暴露的模型能力不同**，用户需要按自己可用的模型
选择服务区，因此运行期切换是产品需求而非实现选择。**上游同步时不得把区域收敛回「只由安装包
决定」**：删掉登录页服务区选择器、把 `activeProductEdition` 退回只读构建常量、或把区域消费点
改回 `CURRENT_CINDY_REGION`，都属于回归，必须拒绝。核对清单见
[`../dev-rules/meka-whitelist-verification.md`](../dev-rules/meka-whitelist-verification.md) WL-5.6。

**配套不变量**：跨区（personal / org）既有会话一律可恢复 —— 见
`apps/desktop/src/main/authRealmPolicy.ts`（恒返回 `true`）。少了它，用户切区后另一区凭证会被
静默作废、被迫重新登录；它使 `authManager.ts` 的跨区拒绝分支成为有意保留的死代码。
跨区恢复**不做 UID 映射**，同一时刻的登录态属于单一 realm。

**冷启动端点清单必须走可重试流程，不得用「加载失败即登出」代替（2026-11-06 第七轮同步采纳上游）**：
上游把客户端端点 discovery 从登录/启动的线性步骤移进 `authManager.ts` 的
`runColdStartRefreshFlow`（约 `:4987`），失败只做退避重试，**绝不把凭证发给另一个区域（fallback realm）的
refresh／端点**；`authColdStartRecovery.test.ts:508`
（`retries endpoint discovery without sending the credential to a fallback realm`）钉住这条语义。
Meka 原实现在 `initialize()` 里提前 `loadClientEndpointsForRealm(persistedSession.realm)`，失败即
`finishColdStartSignedOut('cold-start-realm-manifest-unavailable')`；该早退**已删除**，只保留
`activeProductEdition = readPersistedProductEdition() ?? CURRENT_CINDY_REGION`（约 `:4905`）。
理由：清单**暂时**不可用不该把有效会话判成未登录（那会把离线/弱网用户踢出登录），而重试路径既不跨区
发凭证、也不改变 WL-5.6 的运行期版别语义（`select-realm`、`authRealmForEdition(activeProductEdition)`、
`selectedRealm`、`buildRegion` 全部在位，`authLoginFlowReset.contract.test.ts` 37 例锁定）。
**区域回归判据不变**：删选择器、把 `activeProductEdition` 退回只读构建常量、把区域消费点改回
`CURRENT_CINDY_REGION`，才算回归；「冷启动端点暂时不可用 → 重试而不是登出」是本条要求的行为。
> 已知 1 例红（**非本轮身份裁决引入**）：`authColdStartRecovery.test.ts` 的
> `continues a retry requested before the stopped request fails without offering new login`，用上游
> `:3:authManager.ts` 复现同样失败，属上游新增用例与 `auth/startup-gate` 组合的缺口，待 auth 领域跟进；
> 逐条登记见 `docs/migrations/2026-11-06-origin-main-to-meka-main.md` §6.1。

**凭证库不可用态下运行期切区不可达——这不是 WL-5.6 的回归（2026-09-23 登记）**：上游的
凭证库健康守卫（`CREDENTIAL_STORE_UNAVAILABLE` 早退）位于 `select-realm` **之前**：
`apps/desktop/src/main/authManager.ts` 的 `runLoginAction` 里
`if (!accessToken && credentialStoreHealth.unavailable) return getLoginState();`（约 `:5375`）
先于 `if (action.type === 'select-realm')`（约 `:5376`），而 `getLoginState()` 在该态返回
`state: { step: 'error', code: 'CREDENTIAL_STORE_UNAVAILABLE', recoverTo: 'identifier' }`（约 `:5100-5106`）。
登录页只在 `step === 'error'` 时渲染**恢复面板**（`LoginPage.tsx` 的 `renderContent` 分支，约 `:1244`），
而 `LoginRealmSelector` 只在 `renderIdentifier`（`step === 'identifier'`）里渲染（约 `:674`）
⇒ 该错误态下服务区选择器**不可达**，用户看到的是「重试恢复」面板。这是**上游既有的错误态顺序**，
只影响「凭证库已不可用」这一个异常态，**不构成运行期切区能力的缺失或回退**；回到
`step === 'identifier'` 后切换照旧可用。判定回归仍以 WL-5.6 的判据为准（删掉选择器、
把 `activeProductEdition` 退回只读构建常量、或把区域消费点改回 `CURRENT_CINDY_REGION`）。

以下能力必须跟随运行期 edition：普通供应商可选目录、插件 `cindy.image` / `cindy.video`
媒体目录，以及后续明确归类为“产品能力”的区域分支。安装身份、appId、userData、更新渠道、
文件关联和插件 app-context 中作者契约定义的“宿主构建身份”仍保持构建期静态，不得因服务区
切换而重派生。

**尚未收敛到运行期 edition 的消费点**（已知缺口，改它们前先确认产品意图）：供应商空态引导
（`apps/desktop/src/renderer/hooks/useProviderOnboarding.ts`）与 IM 机器人可见性
（`apps/desktop/src/renderer/components/settings/ImBotSection.tsx`）仍读构建期
`CURRENT_CINDY_REGION`。

**旧数据迁移的构建区门待裁决**：`apps/desktop/src/main/legacyUserDataMigration.ts` 的
`if (CURRENT_CINDY_REGION !== 'cn') return;` 只看构建区。既然允许运行期切到 CN，
「global 构建 = global 身份」的前提不再成立（Global 包 + 选 CN 的用户其库就是 CN 库，
却既不迁移也无提示）。跟构建区还是跟首次登录生效的 edition 需维护者裁决，见清单 §8.2 第 2 条。

## 2. 产品不变量

### 2.1 无限定词身份归 Global

**按区域派生的标识符**——无后缀的可执行名、appId、配置文件名、产物名、目录名——
无后缀的那个归 `global`，中国大陆版带 `cn` 限定。

- **共享展示名是本条的例外**：展示名两版同为 `Cindy`，不随区域变化，也不需要给
  中国大陆版加后缀（2026-07-26 决策，见 `brandIdentity.ts` 的
  `executableNameByRegion`）。本条约束的是**按区域取不同值**的标识符，不约束两版
  共用的名字。
- 新增任何按区域派生的标识符时，`global` 取无后缀值，`cn` 取带限定值。
- **日志上传编号是用途限定例外**：2026-10-26 用户明确选择所有区域均带前缀的方案
  （[PR #7284](https://github.com/makecindy/cindy/pull/7284)，讨论见
  [#7324](https://github.com/makecindy/cindy/issues/7324)）。Desktop / Mobile 的
  `uploadCode` 使用 `GLOBAL-XXXX-XXXX` / `CN-XXXX-XXXX`，内部 Dev 使用
  `DEV-XXXX-XXXX`，让排障人员按完整编号确定 SLS 查询区域。该前缀是诊断编号的检索
  命名空间，不是产品展示身份或版本标签；例外只适用于上传编号及其显示、复制、上报，
  不扩展到可执行名、appId、目录名或产品区域徽标。编号兼容边界见
  [日志上传规则 §4](../dev-rules/log-upload-and-redaction.md#4-上报目标与区域)。

### 2.2 默认值落在 global

新增区域维度分支时，**如果该处允许省略区域**，缺省必须落在 `global`。

不允许"未指定 → cn"、"cn 为基线、global 为覆盖"或"global 走特例分支"的写法。

**本条不要求把"必须显式指定"改成有默认值。** 发布与打包入口（
`apps/mobile/scripts/build-ios.mjs`、`build-android.mjs`、`resolveSelfHostRegion()`、
`apps/desktop/scripts/package-desktop.mjs` 的带版本路径）**故意拒绝省略 region**，
这是防止误发错版本的 fail-closed 保护，属于本条的正当例外，不得以本条为由移除。
本条约束的是"有默认值时默认哪一个"，不是"处处都要有默认值"。

### 2.3 只标注中国大陆版

需要在界面上区分两个版本时，只标注中国大陆版；Global 构建不加版本标签。

日志上传编号中的区域命名空间按 §2.1 的用途限定例外处理，不作为界面版本标签。

用户看到的默认形态就是 Cindy 本身，不需要向用户证明"这是全球版"。当前存在与本条
冲突的既有实现，见 §4。

### 2.4 区域是构建期维度，不是用户可选项

用户不在产品内选择"我属于哪个版本"。安装包所属的区域（更新通道、默认登录服务、
构建身份）由所安装的构建决定，运行期不可切换。

产品不应出现"请选择你的版本 / 地区"这类入口。需要向用户说明差异时，说明的是当前
构建连接的服务，而不是让用户自行归类。

**登录态所属区域可以跟随一个已确认的账号**，这不是让用户自选版本：

- 企业 SSO 跨区登录：按组织所在区域登录（既有行为）。
- 扫码登录跨版本（2026-11-26 用户决策：扫码时提示并真正切换；2026-11-27 明确扫码只有
  「已登录电脑出码、手机扫码登录」一个方向）：手机扫已登录电脑「远程控制 Cindy」里的二维码，
  电脑装的是另一个版本时，手机先说明「两个版本的账号和数据不互通」，用户点「切换并登录」后
  才向电脑所在版本的服务发请求，电脑允许后登录电脑上的同一个身份（个人或企业）；不切换则返回用其他方式登录。
  只在扫码这一步出现，不提供常驻的版本选择入口；两区之间不传邮箱、手机号等个人信息。
  只有手机会因此切换登录态所属区域（重启后按保存的区域恢复），安装包的更新通道与构建身份
  不随之改变；电脑登录页不出码，电脑不会因扫码切换版本。

### 2.5 对外口径（版本叫法）

- 中文叫「国际版」与「中国版」，不说「中国大陆版」（2026-11-27 用户决策）。
- 英文使用 `Global` 与 `China`（如 `the Global edition` / `the China edition`）；其他语言
  同样不加「大陆 / mainland / continental / 本土」一类限定。
- 禁用 `overseas`、`international edition`、`domestic` 等表述——它们都在暗示存在一个
  本土主场版本。
- 本条只管「版本」叫法。企业服务所在区域的名称（术语表 `中国大陆区`）描述的是服务区域，
  不是安装的版本，不在本条范围。存量的「中国大陆版 / Mainland China edition」文案见 §4。

与术语表的分工：`i18n/glossary.json` 的机制约束的是**同一英文源词的各语言译法**，
它无法表达"英文该选哪个源词"——`overseas` / `international edition` 与 `Global`
是不同的英文词，不是同一个词的不同译法。因此本条的英文源词选择由本文约束、由 review
把关；只有当这些词**作为 UI 文案落地**时，才按 `i18n/GLOSSARY.md` 的流程登记译法。

当前两版关系没有稳定的 UI 文案形态：登录页原有的 `login.globalRegion` 正由 PR #554
替换为四语同文的 `login.regionPill.{cn,dev}`（区域代号不翻译），Global 侧不再有标签。
在 UI 形态定下来之前提前登记译法，会把一个尚未存在的用法写成裁决。

### 2.6 中国大陆特有的服务不作为全球默认

中国大陆特有的第三方连接、生态入口和服务依赖，不应在 Global 构建里作为默认项或
唯一选项呈现。

接入这类服务时，同时确认 Global 构建里的对应形态：使用该服务的国际版本、提供等价
的替代项，或在 Global 构建中不呈现该入口。三者都做不到时，属于需要产品决策的事项，
不要默认让 Global 用户看到一个只对中国大陆有意义的入口。

## 3. 验收方法

新增或修改区域相关实现时，逐条自查：

1. 新增的区域分支若允许省略区域，缺省是否落在 `global`？（若该处是发布 / 打包入口，
   是否保持了"必须显式指定"的 fail-closed 行为，没有为满足本文而引入默认值？）
2. 新增的标识符、文件名、产物名、目录名中，无后缀的那个是否归 Global？两版共用的
   展示名不受此约束（§2.1 例外）。
3. 新增的界面区分，是否只标注了中国大陆版，而没有给 Global 加标签？
4. 新增文案的版本叫法是否为「国际版 / 中国版」、英文 `Global` / `China`，而不是「中国大陆版」或 §2.5 的禁用词？若该
   文案进入 UI，是否已按 `i18n/GLOSSARY.md` 流程登记译法？
5. 新接入的外部服务，在 Global 构建里是否有合适的对应形态（§2.6）？
6. 是否引入了让用户自行选择版本或地区的入口（§2.4 禁止）？跨区域登录是否只发生在
   企业 SSO 或扫码确认之后，且先说明两版账号与数据不互通、用户同意后才向另一区域发请求？
7. 改动是否把 `dev` 当成第三个发行版本处理？它是内部构建身份，对外表达条款不适用
   （§1.1）。

具体命令、构建脚本与区域参数的用法见 `docs/dev-rules/desktop-development.md` 与
`docs/dev-rules/mobile-development.md`；本文只约束产品判断。

## 4. 已知例外与待收敛项

下表除明确登记的用途限定产品裁决外，均为与 §2 冲突的既有实现。按
[产品原则与现状](core-product-principles.md#原则与现状)，历史实现遗留**不构成对新代码的豁免**：
新增代码一律按 §2 执行，既有项按用户影响与迁移风险分阶段收敛；用途限定例外不能外推到其他功能。

| 项 | 现状 | 冲突条款 | 收敛难点 |
| --- | --- | --- | --- |
| 日志上传编号 | 2026-10-26 用户选择所有区域均带前缀：`GLOBAL-` / `CN-` / 内部 `DEV-`，用于按编号定位 SLS 查询区域；见 [PR #7284](https://github.com/makecindy/cindy/pull/7284) 与 [#7324](https://github.com/makecindy/cindy/issues/7324) | §2.1 明示的用途限定例外，§2.3 按检索命名空间处理 | 有意保留，仅适用于 `uploadCode` 的生成、显示、复制和上报；不改变产品命名或 Global 区域徽标规则 |
| 登录页区域徽标 | 原设计规范规定国际区在标题旁显示红色 `Global` pill、中国大陆版不标。规范原散落三处：`docs/design-rules/DESIGN.md` §16.1、`docs/design-rules/figma-component-spec.md` §4.10、`docs/design-rules/token-decision-table.md`（§3 的 `#df0c27` 语义与 `login-global-badge-bg` token）；其中 `figma-component-spec.md` 已于 2026-10-23 随该文档移除，不再是设计源。落码在 `apps/desktop/src/renderer/components/login/LoginControls.tsx` 的 `LoginTitleBlock`（`LoginPage.tsx` 只负责传入） | §2.3 | **正在收敛**：PR #554 已将徽标翻转为 global 不标、`cn` / `dev` 标注，并同步修订 `DESIGN.md`。但它只改了现存两份设计源中的一份——`token-decision-table.md` 仍规定 `Global` pill 可见。**本行的删除条件是实现与剩余设计源（`DESIGN.md`、`token-decision-table.md`）全部收敛，而不是 #554 单独合并** |
| 侧栏与移动端的区域标签 | 桌面侧栏 `apps/desktop/src/renderer/components/sidebar/UserInfoSection.tsx` 的 **§2.3 部分已收敛**：区域代号统一走 `apps/desktop/src/shared/regionCode.ts` 的 `CINDY_REGION_CODE`（cn → `CN`、dev → `Dev`、global 为 `null` 不标），Global 构建的版本行只剩版本号。**§2.5 部分未收敛**：cn 构建仍渲染代号 `CN`，不是本文规定的版本叫法（中国版 / `China`）。`apps/mobile/src/settings/mobileSettings.ts:124` 的 debug 项两条都未收敛，仍输出 `Global` / `CN` | §2.5（桌面）；§2.3、§2.5（移动端） | 属于调试 / 身份自查信息而非产品叙事表达，收敛优先级低于登录页。**`CN` → 版本叫法是待产品裁决项**，不是单纯落码：术语表把 `CN` / `Dev` 登记为 `proposed`（`i18n/GLOSSARY.md` region-code-cn / region-code-dev），且 `DESIGN.md` §16.3 现规定徽标值就是四语同文的区域代号——改判要同时动设计规范、术语表与三条消费链路（登录页徽标、侧栏版本行、issue 正文）。本行的删除条件是移动端补上 §2.3、且 `CN` 措辞冲突被裁决或重新归类 |
| 版本叫法存量文案 | 2026-11-27 前落地的用户可见文案仍写「中国大陆版」/「Mainland China edition」：礼品卡 `wrongRegionCn`（桌面 `common.json`、手机 `giftCard.json`）、帮助知识 `apps/desktop/help-knowledge/mobile-app.md`、`shared-tasks.md` | §2.5 | 需同步各语言译文与帮助知识生成物，按功能逐处改；新增文案不得沿用 |
| 端点清单文件名 | `config/endpoint.json` 是中国大陆版，`config/endpoint.global.json` 才是 Global | §2.1 | 改名牵动构建脚本与发布链路 |
| Electron userData 目录名 | `cn` 为 `Cindy`、`global` 为 `CindyGlobal` | §2.1 | 已发布客户端的数据目录不能直接改名，需要迁移方案 |
| Mobile 构建的 region 缺省 | `apps/mobile/app.config.js` 的 `resolveRegion()` 与 `scripts/shared/client-endpoint-build-env.cjs` 的 `resolveRegion()` 在未注入 `EXPO_PUBLIC_CINDY_AUTH_REGION` 时缺省为 `cn` | §2.2 | **有意保留的兼容基线**：这是 mobile 原生指纹基线，翻转默认值即触发一次全量冷更（`app.config.js` 顶部注释已写明）。日常开发脚本都显式注入 `global`，该缺省只在无 env 时兜底。收敛会触发冷更，须按 `docs/dev-rules/mobile-development.md` 的「冷更边界」在 PR 中简明说明影响平台、体验／能力变化与旧原生包兼容／降级表现 |

### 4.1 Cindy Meka 运行期 edition 审计待办

2026-08-04 对 Desktop 的构建期区域引用完成一轮只读审计。插件媒体目录已按 §1.2 收敛；
下列候选不在该修复中顺手替换，后续须按各自产品语义单独处理：

| 候选 | 当前风险 | 后续处理边界 |
| --- | --- | --- |
| 供应商空态引导（`renderer/hooks/useProviderOnboarding.ts`） | CN 构建切到 Global 后仍可能优先展示 CN preset，而不是 Global OAuth 渠道 | 改为运行期 edition，并补 CN ↔ Global 双向空态测试 |
| IM 机器人可见性（`renderer/components/settings/ImBotSection.tsx`） | CN 构建切到 Global 后仍可能隐藏 Cindy 分栏与 Discord | 改为运行期 edition，并复用 `imBotVisibility` 的区域矩阵测试 |
| 计费、模型报价与用量账本币种（`BillingPage.tsx`、`main/usage/`、`shared/regionalMoney.ts`、`maker-ipc/register.ts`） | 界面、报价缓存与写入币种仍可能跟随构建区域；直接动态切换会让同一数据库出现混合币种 | 先裁决账本是安装级固定币种还是 edition/session 级币种，再设计缓存 scope、历史行读取和切区迁移；裁决前禁止机械替换 |

已核对为构建身份、无需纳入上述待办的引用包括 appId／AUMID／exe、userData 与旧数据迁移、
更新器、文件关联、快捷方式、About 安装包标识，以及插件 app-context 的宿主构建区域。

新增或收敛任一项时同步更新本表；涉及设计规范的项，必须与 `docs/design-rules/`
对应条款同时修订，不允许两处并存互相矛盾的规定。当同一项的规范散落在多份设计文档
时，**全部收敛后才能从本表删除该行**——只改其中一份会让本表失去它唯一记录的那条例外。

## 5. 规则变更

修改本文意味着改变 Cindy 的对外定位表达，必须先获得明确的产品决策，再与相关实现、
设计规范和开发规则同步更新。
