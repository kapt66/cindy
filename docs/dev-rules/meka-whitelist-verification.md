# Meka 能力白名单与合并后验证清单

> **状态**：权威开发规则（authoritative）。本文是「Meka 专属能力」的**唯一验收清单**，
> 也是每次上游同步后的验证范围定义。
> **读取时机**：把 `origin/main` 同步进 `meka/main` 之后、在任何交付或发布结论之前；
> 以及新增、修改或删除任何 Meka 专属能力时。
> **适用路径**：按主题

**占用移交补充验收**：`MekaWorkspaceTransfer` 只对 PSB 明确支持且当前本人占用的工作区开放。
自动化：`pnpm --filter desktop exec vitest run src/main/remote-workspace/__tests__/psbClient.test.ts`
验证只投影必要人员字段、选中 ID 的写入和丢失回包不重发；PSB 镜像部署后，用两个测试身份在隔离工作区
验收转移前后写权反转、活跃控制拒绝、旧 PSB 无入口，核对 Light / Dark 的键盘选择与回执。真机未执行。

## 1. 白名单机制：为什么是「清单内全绿即可接纳上游」

本仓对上游的默认策略是**完整接纳**（重构、重命名、替换、删除都接），只有经审计的 Meka
能力与兼容不变量才保留差异（见 `cindy-meka-upstream-sync` skill 的「执行上游接纳策略」）。
这条策略要成立，前提是能回答一个问题：**接纳之后，怎么知道 Meka 侧没有被打坏？**

Git 的冲突清单回答不了这个问题。本仓 2026-09 同步实测的两类 P0 都不产生冲突：

| 事故 | 形态 |
| --- | --- |
| 合并后 Meka 老用户模型选择器整张清空 | 上游改了决策函数语义（无初始化清单 ⇒ 一律不可见），Meka 侧调用点前提失效。文件全部合并成功，`isModelEnabled` 与上游逐字节相同 |
| 合并后开发插件「从目录加载」直接报错 | 上游把 v2 `slots` 从归一化产物里移除，Meka 侧「把归一化清单当作者清单」的调用点随即失效。两边各自都自洽 |

两者都不是「解冲突解错」，而是**上游改语义、Meka 侧调用点前提被静默覆盖**。这类回归的
特征是：代码都在、测试可能全绿（当实现和它的测试一起被覆盖时）、冲突标记为零。

所以验收范围必须反向定义成**白名单**：

- 清单内的能力，逐项验证；**全部通过即判定「可以安全接纳这批上游」**。
- 清单外的差异一律按上游处理；如果某处差异需要保留，**它必须先被登记成清单项**，
  否则不构成「需要保留的差异」。
- 清单是**工程契约**，不是产品文档：每一项都必须能落到代码锚点、可执行门禁或可操作的
  实机步骤上。无法验证的条目等于没有条目。

### 与既有门禁的分工（不可互相替代）

| 门禁 | 抓什么 | 抓不到什么 |
| --- | --- | --- |
| `pnpm audit:merge` | **结构层面的静默丢失**：上游新增文件/整块代码在解决结果里不存在、整体取了单侧、生成物被手改 | 代码都在但语义被覆盖 |
| 本文清单 | **语义层面的静默覆盖**：行为、契约、持久化语义发生变化 | 文件被整块丢弃 |
| `pnpm test:unit` / `test:db` / `test:guard` | 实现与测试自身的一致性 | 两者一起被覆盖的情况 |

## 2. 每次同步后的执行顺序

> **硬性规范（2026-09-11 定）：合并完成后必须**实际运行**本节的检查，而不是阅读清单或
> 凭印象判断。逐项给出结论并落到当期同步报告；**只有全部通过（或明确登记「未验证 + 原因」
> 并经维护者书面接受）才允许宣告本次合并完成**。只看 diff、只跑 `test:unit`、或把清单当
> 参考资料读过一遍，都不构成完成。没有实跑记录就宣告完成，等同于虚报。

四阶段，顺序固定；每个阶段的证据都写进当期同步报告
（`docs/migrations/<年>-<月>-origin-main-to-meka-main.md`）。

1. **阶段 A — 结构审计**：`pnpm audit:merge -- --merge-commit <merge-sha>`。
   `BLOCKER` / `DROPPED` 必须为 0，或有逐条书面确认（哪些是合理形态、为什么）。
2. **阶段 B — 自动化验收**：跑完 §4 的「最小自动化集合」，全绿。任何一项红都不得进入
   阶段 C 之后的下结论。
3. **阶段 C — 实机验收**：先跑 §5 的一键序列（`desktop:ui-smoke` + `desktop:session-smoke`），
   再按 §3 每一项的「实机验证」逐项走一遍，记录现象而不是结论。
   无法在本机验证的（缺账号、缺远端实例、需正式签名、需特定 profile 数据）必须显式标注
   「未验证 + 原因 + 风险」，不得含糊成「已通过」。
   **「要人手点 GUI」不再是可接受的理由**：GUI 项已有 §5 的程序化驱动工具，应当扩检查表而不是
   退回人工目检（见 §6）。
4. **阶段 D — 结论**：任一项失败 ⇒ 本次同步**不可交付**。要么修，要么在当期报告里登记
   「已知未修 + 用户可见影响 + 是否阻断 + 由谁决定」。不存在「先合了再说」。

证据要求：命令 + 结果 + 现象。不接受「看起来没坏」「复用了同一套实现所以应该没问题」。
报告里的每一行都必须是**跑出来的**，不是推断出来的；跑不动就写跑不动。

## 3. Meka 能力白名单

每一项给出：**保护的不变量**、**代码锚点**、**自动化门禁**、**实机验证**、
**历史回归**（有则写）。编号稳定，删除能力时同步删除条目并写明理由，不得复用编号。

### WL-1 设置页的 Meka 相关设置

**保护的不变量**：设置页有独立的「Meka 助理」分区，承载 MCPRouter 连接、MekaDesign 连接、
P4 项目根等 Meka 专属配置；这些配置落盘在 `userData/meka-assistant-settings.json`
（**设备级**，且旧身份迁移会把它一并带过来），上游同步不得把这套设置面并回上游的
插件/技能设置或改掉落盘文件名。

**已移除（2026-11-23）**：原 WL-1.5「插件面板呈现方式开关」连同插件详情的三态选择器与
`GhostPanelModal` 整套删除，插件界面显示方式完全跟随上游 manifest（右侧栏全局页签 /
`GhostPagePanelHost`）。原 WL-1.5 条目不保留、编号不复用；删除理由与兼容边界见
[`migrations/xdmaker-meka-to-cindy.md`](../migrations/xdmaker-meka-to-cindy.md) §11.41。
`panel.allowUserPresentationOverride` 仍被 manifest 校验接受，仅作存量已装插件的往返兼容。

#### WL-1.1 设置侧栏入口与分区渲染

- **代码锚点**：`apps/desktop/src/renderer/lib/tabLabels.ts:16,39,80`（页签名 `'meka-assistant'` 与 i18n key `settings.tabs.mekaAssistant`）、`apps/desktop/src/renderer/components/settings/SettingsSidebarNav.tsx:76`（图标）、`apps/desktop/src/renderer/components/settings/SettingsView.tsx:572-581`（`activeTab === 'meka-assistant'` 分支渲染 `<MekaAssistantSettingsSection />`，**无任何门控**；组件标签实体在 `:579`）
- **不变量**：「Meka 助理」页签必须留在模型供应商与计费**之间**的固定位次；深链 `?tab=meka-assistant` 可直达
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/lib/__tests__/tabLabels.test.ts`（`keeps the Meka assistant between model providers and billing`）
- **实机验证**：设置 → 左侧可见「Meka 助理」且位次正确；`/settings?tab=meka-assistant` 直达该分区

#### WL-1.2 MCPRouter 连接 / 注册 / 实例 / 工具 / route / 模板

- **代码锚点**：`apps/desktop/src/renderer/components/settings/MekaAssistantSettingsSection.tsx:93`（组件）、`:408-560`（MCPRouter 区块）；`apps/desktop/src/renderer/components/settings/MekaRouterConnectDialog.tsx:27`；`apps/desktop/src/renderer/components/settings/mekaRouterSettingsModel.ts`（客户端分组与模板分组展示）；`apps/desktop/src/main/meka-settings/ipc.ts:19-35`（channel 常量：`get-p4`/`set-p4-root`/`router:{get,connect,register,login-state,disconnect,list-tools,set-route,list-instances,list-templates,create-instance}`/`design:{connect,use-router,disconnect}`/`project:{get-bindings,set-bindings}`）；`apps/desktop/src/main/meka-settings/routerLoginWindow.ts:8`（`meka-settings:router:open-login`）
- **不变量**：未连接时提供原位「配置登录」；连接对话框支持登录与**注册**两种模式；已连接显示账号、客户端工具数与实例/模板分组；系统客户端**只读**；`instanceId` 只作显示
- **安全不变量**：Router 地址必须是**无凭证的 HTTPS**；HTTP / 裸 IP 在运行期被强制迁移到生产域名（`apps/desktop/src/main/meka-settings/config.ts:6` 的 `PRODUCTION_MEKA_MCPROUTER_URL`）；凭证走 OS 加密存储，旧 `.plain` 明文只被一次性消费；断开时清 `routeEnabledCache`
- **登录窗口**：复用受信主壳（校验来源）、并发去重、5 分钟超时（`apps/desktop/src/main/meka-settings/routerLoginWindow.ts:39-58,64-99`）
- **配置落盘**：`userData/meka-assistant-settings.json`（`meka-settings/ipc.ts:97,110`）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/components/settings/__tests__/mekaRouterSettingsModel.test.ts src/main/meka-settings/__tests__/service.test.ts src/main/meka-settings/__tests__/routerService.test.ts src/main/meka-settings/__tests__/routerLoginWindow.test.ts`
- **实机验证**：用真实账号走「连接 → 实例列表出现 → 工具计数正确 → 断开」；注册模式能建号并落盘；重启后仍保持连接。**负向**：把地址改成 `http://` 或裸 IP → 必须被迁移/拒绝，不得带着明文凭证连出去

#### WL-1.3 MekaDesign 连接

- **代码锚点**：`MekaAssistantSettingsSection.tsx:574-600`（MekaDesign 区块：连接/断开/显示 URL）、`:163-176`（`mekaDesignConflict` 冲突提示与「替换/保留」选择）；`apps/desktop/src/main/meka-settings/routerService.ts:86-96,98-127,263-295,370-384`；`apps/desktop/src/main/meka-settings/routerClient.ts:99-111`
- **不变量**：MekaDesign 有**独立 endpoint**，与 MCPRouter 的连接状态分开呈现、生命周期独立；出现冲突时必须让用户选择而不是静默覆盖；**URL 必须保留 query 只删 fragment**（`?key=` 这类参数曾被误删，属真实回归）
- **持久化 key**：`mekadesignConfigured`、`mekaDesignRouterSyncSuppressed`（**都不存 endpoint 与凭证本体**）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-settings/__tests__/routerService.test.ts`（MekaDesign 集群）
- **实机验证**：连接一个 MekaDesign URL → 显示已连接与 URL；制造冲突时出现「替换/保留」对话框；带 query 的 URL 连接后 query 仍在

#### WL-1.4 P4 项目根设置

- **代码锚点**：`MekaAssistantSettingsSection.tsx:331-396`（选择目录、刷新、匹配到的 saga2 子目录、未来 schema 只读提示）；`apps/desktop/src/shared/meka-settings.ts:12`（`MekaP4Settings`）
- **不变量**：目录不存在/无匹配时给明确空态，不留白屏；该根目录是本地开发目录白名单的来源（与 WL-4.2.1 的本地 worker 目标解析同源）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-settings/__tests__/service.test.ts`
- **实机验证**：选一个含 `saga2_*` 子目录的根 → 列表显示匹配项；选空目录 → 显示空态

#### WL-1.6 Meka 工具风险分级策略

- **代码锚点**：`apps/desktop/src/main/meka-settings/mekaRiskPolicy.ts:2,4,28-30,41,45-75`（`MekaToolRisk` 四档；高危动作集合、变更动作、生产环境识别、`classifyMekaRouterToolRisk`）
- **不变量**：风险分级是 MCPRouter 工具调用的**授权前置**（高危/生产环境写入必须触发确认），不能被上游的工具列表覆盖成无分级
- **自动化门禁**：**无独立自动化门禁**（当前无 `mekaRiskPolicy` 专项测试）
- **实机验证**：调用一个带 `action=write` + `environment=prod` 的 MCPRouter 工具 → 必须出现确认；只读工具不得弹确认

#### WL-1.7 P4 未配置时的发送前门

- **代码锚点**：`apps/desktop/src/renderer/hooks/useMekaConfigGate.ts:12`（`isMekaP4ConfigComplete`）、`:22`（`useMekaConfigGate`）、`:46`（`navigate('/settings?tab=meka-assistant')`）
- **不变量**：Meka 会话在 P4 路径未配置时必须**在发送前**拦截并引导到设置，而不是发出去再失败；读取 P4 配置失败时 fail-open（不阻断用户）
- **自动化门禁**：**无自动化覆盖**（确认框文案与跳转行为无用例）
- **实机验证**：清掉 P4 路径 → 在 Meka 草稿里发送 → 出现配置确认框，确认后跳到 `/settings?tab=meka-assistant`

#### WL-1.8 `meka-assistant-settings.json` 多域字段级共存

- **代码锚点**：`apps/desktop/src/main/meka-settings/ipc.ts:97` 与 `:110`（P4 与 Router **共用同一文件路径**）、`meka-settings/service.ts:133-140`、`meka-settings/routerService.ts:212-229,328-335,558-563`
- **不变量**：同一文件承载多域字段，**任何一域写入都不得整表覆写其它域**；`schemaVersion` 是只读闸（未来版本只读、不降级改写）
- **key 全量**：`schemaVersion` / `p4RootPath` / `subfolders` / `routerUrl` / `routerUsername` / `mekadesignConfigured` / `mekaDesignRouterSyncSuppressed` / `routeEnabledCache` / `projectRemoteInstanceIds`
- **交叉风险**：`projectRemoteInstanceIds`（项目 ↔ 实例绑定）的 UI 在**项目详情页**而非设置页 —— 设置侧操作不得覆盖它
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-settings/__tests__/service.test.ts src/main/meka-settings/__tests__/routerService.test.ts`
- **实机验证**：先设 P4 根目录 → 再连接 MCPRouter → 回到 P4 卡片确认根目录**仍在**（反之亦然）

#### WL-1.9 旧 `xdmaker-meka` 设置文件只读迁移

- **代码锚点**：`apps/desktop/src/main/legacyUserDataMigration.ts:63`（`MEKA_SETTINGS_FILE_NAME = 'meka-assistant-settings.json'`）、`:709-723`（目标侧缺失才写、源文件不删不改）
- **不变量**：只在目标不存在时复制；**不删除、不改写**旧文件（与 WL-6.6 同一只读口径）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/__tests__/legacyUserDataMigration.test.ts`
- **实机验证**：见 WL-6.6 的 CN 构建实机步骤（同一前置）

> 交叉引用：更新渠道的渠道身份属 WL-6.5；运行期区域 / `edition` 在**登录页**而非设置页，属 WL-5；
> 设置页里模型开关的开关态与「未启用」沉底区是 WL-10 的表现面，编号归 WL-10。本节不重复。



### WL-2 首页左侧栏 Meka 入口

**保护的不变量**：左侧栏有**常驻且高亮**的 Meka 入口，通往 Meka 插件／技能／项目三个页面；
展开态与收窄（rail）态**都有**入口；旧深链仍能落到新路由。上游侧栏**没有** `mekaRow`、router 里也
没有任何 `meka` 命中——这一整域必须靠并集（不是取单侧）保住。**第六轮（2026-10-16）起**上游已把
「伙伴」并入侧栏第一层（`2ce5ab565e`：`sidebarNavigationPrefs` 删掉 `bots` 条目、rail 伙伴瓷砖改由
`CollapsedView` 承担），因此「上游侧栏只有 `botsRow`」这句描述已过时；不变量本身不变。

- **代码锚点**（**2026-10-16 第六轮同步后逐条打开文件实测；以符号名为准**）：`apps/desktop/src/renderer/components/sidebar/SidebarTopNav.tsx:470`（`onMekaMatch = useMatch('/cc-agent/meka/*')`）、`:501`（`mekaRow` 定义）、`:116`（新增本地联合 `SidebarNavigationSlot = SidebarNavigationEntryId | 'meka'`）、`:583-596`（把偏好行 id 复制成**槽位表**并在「紧随 `automations`」处 `splice` 进 `'meka'`，`:590 renderRows(slots)`）、`:631-632`（搜索前后两段）与 `:643`（整段 `orderedNavigationRows`）**三处共用同一张槽位表** —— 因此三种渲染路径都含 Meka；Meka 槽位**不占偏好 id**，结构性保证不进「更多」/「自定义」面板

- **自动化门禁**：**无自动化覆盖**（`mekaSidebarOrder.test.ts` 只读 `CCAgentSidebarUpper.tsx`，不覆盖 `SidebarTopNav.tsx`）。上游把导航行改成「用户偏好注册表」结构后，Meka 行是**注入式**的（不占偏好 id、不进「更多」/「自定义」面板）；改侧栏结构时必须同时查**全部渲染路径**（第六轮起是「整段 + 搜索前后两段」共三处，见 WL-2.1 锚点）
- **实机验证**：展开左侧栏 → 自上而下可见「新建 / 自动任务 / **Meka 管理**（公文包图标）/ 插件 / 伙伴 / 搜索」；点「Meka 管理」进入 Meka 插件页，该行呈选中态；进入 `/cc-agent/meka/skills`、`/cc-agent/meka` 时**仍保持高亮**
- **历史回归**：2026-09 上一轮同步 `SidebarTopNav.tsx` 的 lucide `Bot` import 丢失 —— 根因就是 `mekaRow`（Meka）与上游新增 `botsRow` 需要**并集**（[`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §4.3）。**第五轮更正**：上游 #5472 已把伙伴图标搬进共享 `sidebar/renderer/components/sidebar/sidebarNavigationPrefs.ts:20`（`SIDEBAR_NAVIGATION_ITEM_ICONS.bots = Bot`），`SidebarTopNav.tsx` 不再直接 import `Bot`（补回会变成未使用 import）；**「实体存在」这一不变量不变，承载文件变了**。文件头 `:29-31` 有对应注释。

- **代码锚点**（**2026-10-16 第六轮同步后逐条打开文件实测；以符号名为准**）：`apps/desktop/src/renderer/features/cc-agent/CCAgentSidebarUpper.tsx:4236`（`onMekaMatch`）、`:4272-4288`（把 `mekaEntry` 注入 `SidebarRailNavigation`：`SidebarIconButton` + `BriefcaseBusiness` + `active={Boolean(onMekaMatch)}` + `aria-current`）；`apps/desktop/src/renderer/components/sidebar/SidebarTopNav.tsx:368`（`mekaEntry` prop 与不占偏好 id 的说明）、`:393`（`mekaTileIndex`）、`:424-426`（按 `mekaTileIndex` 把 `mekaEntry` 插进 tile 序列）

- **不变量**：rail 态**必须有**常驻 Meka 图标，位置紧随「自动任务」tile 之后（与展开态 `mekaRow` 同一规则）；`mekaEntry` 不占偏好 id ⇒ 既不进「更多」也不进「自定义」面板
- **位次变更（2026-10-08 第五轮登记，非回归）**：旧口径「在 `GhostMainViewNavEntries`（rail）之后、插件 rail 入口之前」在**上游新结构下不可表达** —— tile 顺序归用户偏好，插件 tile 已不再是固定邻居。现改为「紧随自动任务之后」，并与展开态 `mekaRow` 用同一条排序规则，两个形态因此保持对称。
- **自动化门禁**：**无自动化覆盖**
- **实机验证**：把左侧栏拖到 rail 态 → 图标列含公文包（Meka）；点击进入 Meka 插件页；处于 `/cc-agent/meka/*` 时为 active 态
- **历史回归**：源码注释记录过「折叠 rail 之前漏了这颗按钮」的对称性缺口（当前在 `SidebarTopNav.tsx:368` 附近与 `CCAgentSidebarUpper.tsx:4272` 附近的注释里）

#### WL-2.3 三页签管理页骨架（插件 / 技能 / 项目）

- **代码锚点**（行号为 2026-09-23 第三轮同步后实测；**以符号名为准**）：`apps/desktop/src/renderer/features/plugin/PluginManagementLayout.tsx:21-22`（`PluginManagementTab` 含 `meka-*` 三项）、`:129-130`（`isMekaTab`）、`:161-189`（`tabItems`：Meka 分支目标路由 `/cc-agent/meka/plugins`、`/cc-agent/meka/skills`、`/cc-agent/meka`；非 Meka 分支才是 `/plugins`、`/skillhub/local`）、`:191-212`（`showPrimaryTabs` 的渲染分支）
- **结构（2026-09-23 第三轮同步更正）**：页签控件**已由 Meka 自建的 `div` pill + 独立 `TabButton` 换成上游共享组件 `SegmentedControl`**（`@/components/ui/segmented-control`，`:17` 导入、`:192-211` 使用；`role="tablist"`、`height={38}`、`optionHeight={32}`、`optionClassName="plugin-management-tab min-w-[88px] px-4 text-13"`）。Meka 三个页签与上游 Plugin / Skill 两个页签**共用同一控件**，只有 `value → 目标路由` 的映射不同：`:202-209` 的 `onValueChange` 里非 Meka 页签先走 `onSelectTab`（设置页内切换），Meka 页签才 `navigate(target.to)`。**不得**退回「Meka 一套 pill、上游一套 pill」的双实现。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/features/plugin/__tests__/PluginManagementLayout.test.tsx`
- **实机验证**：Meka 管理页顶部三个分段控件页签（与插件/技能页同一组件、同一视觉）；逐个点击 URL 依次为三个 Meka 路由；「项目」页先进项目库列表，不默认选中某个项目
- **历史回归**：`xdmaker-meka-to-cindy.md` §4.6（三页签同级、复用上游宽度/胶囊 Tab）

#### WL-2.4 Meka 路由族与旧深链重定向

- **代码锚点**：`apps/desktop/src/renderer/router.tsx:115-118`（四条 `meka/*` 子路由）、`:194-197`（`/meka-plugins` → `/cc-agent/meka/plugins` 重定向）
- **不变量**：四条路由必须排在 `:sessionId` 通配之前
- **自动化门禁**：部分覆盖（`PluginManagementLayout.test.tsx`、`MekaProjectRoleEditorRoute.test.tsx`、`MekaSkillHomeView.test.tsx`、`MekaSkillMarketListView.test.tsx`）；**旧路径 `/meka-plugins` 重定向无用例**
- **实机验证**：直接导航 `/meka-plugins` → 落到 `/cc-agent/meka/plugins`；四个 Meka 页面均正常渲染

- **代码锚点**（**2026-10-16 第六轮同步后实测；以符号名为准**）：`apps/desktop/src/renderer/features/cc-agent/CCAgentSidebarUpper.tsx` 的 `<MekaAssistantSection>`（`:3916`）、`<PinnedSection>`（`:3954`）、`<ProjectsSection>`（`:4020`）

- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/__tests__/mekaSidebarOrder.test.ts`（断言 Meka 段在置顶段与项目段之前）
- **缺口**：该断言**不覆盖** `DialogueSection`（文件仍在但已不在渲染路径）与 `SidebarTopNav section="scrollable"`（约 `:3696`）的相对位次
- **实机验证**：Meka 段位于「置顶」「项目」之上，一级产品区不被挤到 Cindy 任务之后

### WL-3 Meka 代理对话的单独分类

**保护的不变量**：Meka 助理会话**在桌面侧**是与项目/对话同级的一级分类（侧栏「Meka 助理」
段按 `mekaProjectId` 分组，不重复出现在普通项目/对话列表）；**身份自 2026-11-20 起由持久化
绑定 `(mekaProjectId, mekaRoleId)` 决定**，`workspaceKind` 只是展示归类（新会话写普通
`'project'` / `'dialogue'`，旧行 `'meka'` 双读）——旧表述「`workspaceKind === 'meka'` 即身份」
降级为旧数据兼容，见 WL-3.6 与 WL-3.9。**对外**（个人 IM、伙伴）绑定会话按普通会话列出与
接管，见 WL-12 与 §8.2 第 1 条；scheduler 域仍不得把 Meka 会话当待执行任务。

#### WL-3.1 互斥取数（`visibleMekaSessions` / `nonMeka*`）

- **代码锚点**（**以符号名为准**，行号为 2026-09-23 实测、2026-11-20 复核按符号）：`apps/desktop/src/renderer/features/cc-agent/CCAgentSidebarUpper.tsx` 的 `visibleMekaSessions`（2026-11-20 起按 `isMekaAssistantSession` 取——绑定成对 / 旧 `kind='meka'` / 旧 `mekaRole`）、`nonMekaSidebarSessions` / `nonMekaActivitySessions`（同 helper 排除）、普通项目分组派生（`allGroups` / `allProjectGroups` / `groups` / `groupsWithPinnedProjects` **全部**由 `nonMeka*` 派生）、`unfilteredProjectSessions`（排除 Meka 助理会话，使 `projectUniverse` 不含 Meka 项目）
- **自动化门禁**：**无直接自动化覆盖**（`mekaSessionPresentation.test.ts` 只覆盖纯分组函数，不覆盖这两个 filter 的互斥性；2026-11-20 未补）
- **已知边界（2026-11-20 已修）**：`apps/desktop/src/renderer/features/cc-agent/lib/sidebarProjectVisibility.ts` 的 `sidebarSessionsWithHiddenProjectsAsDialogues` 原先把落在**已隐藏项目** key 内的会话整体改写成 `workspaceKind: 'dialogue'`，且只豁免原本就是 `'dialogue'` 的行 ⇒ Meka 会话会被降级、从 Meka 段消失并出现在普通对话分组（见 §8.4 的历史记录）。2026-11-20 起该函数额外用 `isMekaAssistantSession` 豁免 Meka 助理会话，绑定不再被改写；**未验证**：没有新增自动化用例（本轮未跑），实机未复测。
- **实机验证**：同目录下建普通项目会话 + Meka 会话 → Meka 会话**只**出现在「Meka 助理」段；切换侧栏项目筛选不影响 Meka 段、也不产生重复行；`@` 项目引用不指向 Meka 项目。**负向补充**：把 Meka 项目目录加入侧栏「隐藏项目」后再看两段归属（期望：Meka 会话仍在 Meka 段、不出现普通对话重复行——2026-11-20 修复后的预期，**本轮未实机复测**）

#### WL-3.2 项目树与「正式 / 普通」子分组

- **代码锚点**（**认函数体不认行号**——本文件随段头/树渲染改动持续漂移，行号只作参考；以下为 2026-09-23 第三轮同步后实测）：`apps/desktop/src/renderer/features/cc-agent/sidebar/sections/MekaAssistantSection.tsx` 的 `buildMekaProjectSessionGroups`（**符号名优先，约 `:152`**；按 `mekaProjectId` 建桶、已配置项目在前、孤儿桶在后；`formalWorkflowActive` 判据 = 启用且 `jira+jiraProjectKey` 或 `gitlab+gitlabProjectUrl`）、`MekaAssistantSection` 的树渲染 JSX（`return (` 起，约 `:336-552`；段头标题 `meka.sessionListTitle` 约 `:350`）、不可用项目 / 旧版会话分组标题三元（约 `:431`，`meka.unavailableProject` / `meka.legacySessions`）、`resolveMekaFoldState`（约 `:139`）、`sessionActivityMs` 导入（`:28`）
- **不变量**：`mekaProjectId` 是**历史软引用**，项目删除后不清空（否则历史会话整条消失）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/features/cc-agent/__tests__/mekaSessionPresentation.test.ts`（6 条：正式/普通分组、无会话项目可见、无正式流程时扁平、项目删除后进「不可用」组、旧版会话可见且置顶在前、会话头只显示角色名）；**实机项已自动化**：`pnpm desktop:session-smoke` 的 `WL-3.2` 用真实鼠标事件展开 Meka 段与项目行，断言项目行可见、hover 出的项目作用域入口存在且标签带项目名（`在 <项目> 中新建正式流程对话` / `在 <项目> 中新建普通对话`）
- **实机验证**：新建项目（无会话也应显示）→ 配 Jira Key/GitLab URL 并启用正式流程 → 出现「正式 / 普通」子分组；删除项目后其会话仍在「不可用的 Meka 项目」下
- **执行记录**（2026-09-14）：`pnpm desktop:session-smoke` 9/9 PASS，`WL-3.2` 证据 = `项目=SAGA2；新建入口=["在 SAGA2 中新建正式流程对话","在 SAGA2 中新建普通对话"]`
- **基线变更（2026-09-22）**：内置 SAGA2 的 `workflowType` 由 `jira` 改为 `none`（`formalWorkflowEnabled` 随之由派生逻辑变为 `false`），因此**内置基线下 SAGA2 不再有正式流程**：侧栏项目行不再出现「正式流程 / 普通对话」子分组，新建入口只剩「在 SAGA2 中新建普通对话」。
  - 上一条 2026-09-14 的实机证据是**改动前**的事实，已在括号内保留；`WL-3.2` 的**不变量本身未变**（分组/入口仍由 `formalWorkflowEnabled` + `workflowType` 决定），变的是内置项目取到的值。
  - 自动化门禁 `mekaSessionPresentation.test.ts` 使用自带 fixture（`jiraProjectKey: 'APP'`），**不读**内置 SAGA2 配置，因此仍覆盖「启用正式流程 → 分两组」与「未启用 → 扁平」两侧，无需改动。
  - `pnpm desktop:session-smoke` 的 `WL-3.2` 只断言「至少存在一个项目作用域入口」，故不会因该变更变红；但它记录的入口清单会收敛为只剩普通对话，重跑时需按新证据更新。
  - **仅影响内置基线**：若用户已在 `<P4 根>/.meka/project.json` 保存过 SAGA2 项目配置，该文件仍优先（`readProjectConfigState` 的 project 源），其 `workflowType` 不会被本次改动覆盖，需用户显式保存或「重置项目」才会跟随基线。

#### WL-3.3 段头、折叠与管理按钮

- **代码锚点**：`MekaAssistantSection.tsx:338-394`（段头；`:340-351` 标题（`:348` 截断类）、`:352-371` 整段折叠、`:374-376` 「收起所有分组」、`:377-382` 「侧边栏显示设置」、`:383-392` 管理按钮 → `/cc-agent/meka/plugins`）、`:139-151`（`resolveMekaFoldState`）、`:248-256`（四层折叠 state）
- **不变量**：折叠状态是组件内 state、**不持久化**（刻意：重挂载即展开）；段头右侧两个按钮与「全部任务」段头**共用实现**（`sidebar/SidebarHeaderActions.tsx` 的 hover 规则 + `SidebarFoldAllButton`），两处不得各写一套；显示设置打开的是**全局**侧栏菜单（`SidebarFilterPopover`），不是 Meka 专属菜单——它**只**新增入口，不改写分组 / 排序 / 筛选中与 WL-3.4 冲突的语义；「收起所有分组」的作用域只到 Meka 自己的项目分组（含孤儿桶），整段已收起或没有项目分组时退场；段头标题必须带 `min-w-0 truncate`（与「全部任务」标题同款）——右侧三个 28px 动作钮把 Meka 段头压到侧栏最小展开宽（`useSidebarResize` 的 `MIN_WIDTH = 180`，rail 阈值 120）只剩 44px 给标题文案，缺截断就会在 `h-6` 行里折行盖住项目树
- **自动化门禁**：`mekaSessionPresentation.test.ts` 的 `applies the shared sidebar list style without changing Meka grouping`、`mirrors the main-list header actions in the Meka section header`（含父层 prop 传递）、`offers the fold-all action only while Meka project groups are actually visible`（纯函数状态机）；`projectsSidebarSection.test.ts` 的 `only shows project header actions while hovering or focusing the Projects header row`（hover 规则正本在共用模块）
- **实机验证**：段头可见并可整段收起/展开；hover 出的管理按钮进入 `/cc-agent/meka/plugins`；hover 出的「收起所有分组」收齐全部项目行（含「不可用项目」/「旧版 Meka 会话」）后图标与 tooltip 切「展开所有分组」；「侧边栏显示设置」出现主列表段头那一份全局菜单，菜单展开期间该排按钮保持可见

#### WL-3.4 组内排序与置顶语义

- **代码锚点**：`MekaAssistantSection.tsx:171-174`（置顶优先 → 活动时间 → id 稳定序三级排序——行号随段头改动移动，认函数体不认行号）、`:28`（复用 `sessionActivityMs`）
- **不变量**：Meka 段**不消费** `filter.sortBy` 与 `filter.manualPinnedOrder`（有意分歧）。段头新增的「侧边栏显示设置」入口**不改变**这条：那份全局菜单里的分组三开关、任务排序与项目顺序仍不作用于 Meka 段
- **自动化门禁**：`mekaSessionPresentation.test.ts` 的 `keeps legacy sessions visible and pinned sessions first within their project`
- **实机验证**：置顶较早的会话排到最前；切换侧栏排序与手动拖拽序时 Meka 段内顺序**不变**

#### WL-3.5 会话头的角色 scope 与角色编辑直达

- **代码锚点**（**以符号名为准**；行号为 2026-09-23 实测）：`apps/desktop/src/renderer/features/cc-agent/SessionContentHeader.tsx` 的 meka scope 取值与可点 chip（**2026-11-20 起按 `isMekaAssistantSession` 判断**，不再要求 `workspaceKind === 'meka'`：新会话是普通 kind + 成对绑定，只看 kind 会让角色 chip 消失）、旧版只读 chip（`!mekaRoleEditorRoute && legacyMekaRoleLabel`，旧 `mekaRole` 行）；`apps/desktop/src/renderer/features/cc-agent/useMekaSessionScope.ts` 的 `resolveMekaSessionScope` / `buildMekaRoleEditorRoute`
- **不变量**：角色被删/项目为 null → scope 为 `null`，**不显示过期角色名**；旧会话（只有 `mekaRole`）走只读映射
- **自动化门禁**：`mekaSessionPresentation.test.ts` 的 `shows only the role name in the session header`、`builds a direct role-editor route with encoded frozen identities`
- **实机验证**：会话头出现角色名 chip → 点击跳到 `/cc-agent/meka?projectId=…&roleId=…` 且已直选；删角色后 chip 消失

#### WL-3.6 `'meka'` 跨层身份契约（2026-11-20 起降级为旧数据兼容口径）

> **口径变更（2026-11-20）**：`workspaceKind === 'meka'` **不再是身份判断**。新会话写普通
> `'project'` / `'dialogue'`，身份由成对绑定承担（`apps/desktop/src/shared/mekaAssistantSession.ts`
> 的 `hasMekaAssistantBinding` / `isMekaAssistantSession`，规则正本
> [`meka-assistant-session-binding.md`](meka-assistant-session-binding.md)）。本节余下内容
> 只约束「旧行仍可读、新行不得写第三态」。

- **代码锚点**（**以符号名为准**，行号只作参考）：`packages/maker-core/src/types/common.ts`（`WorkspaceKind`）、`apps/desktop/src/renderer/lib/ccAgent.types.ts`（`WorkspaceKind`）、`apps/desktop/src/main/localDb/schema.ts`（`workspace_kind` 枚举）、`apps/desktop/src/main/localDb/client/tx/types.ts`（tx 层联合——本轮同步曾在这里**反向补** `'meka'`，现在仍必须接受旧行/旧 tx 参数）、`apps/desktop/src/shared/conversationSearch.ts`（`WorkspaceKind` 联合）。旧守卫仍在 `apps/desktop/src/main/localDb/ipc/sessions.ts`：`ALLOWED_WORKSPACE_KINDS`、`workspaceKind` 取值联合、resume 期 `expected.workspaceKind` 校验与 `sessions:update` 拒绝把普通会话改成 `'meka'`；**新写入**的成对校验改在 `apps/desktop/src/main/localDb/mapper.ts` 的 `sessionCreateToRow`（与 kind 解耦、半绑定直接拒绝）与 `apps/desktop/src/main/localDb/ipc/createUserSession.ts`（显式 Meka 创建归一成普通 kind + `projectDir`），新会话不可变由绑定守卫承担（WL-3.9）。
- **不变量**：`'meka'` 仍是**旧数据**的合法持久化值（DB enum + 跨进程类型联合），旧行继续按 `workspaceKind === 'meka'` 被识别（也继续要求**同时**带 `mekaProjectId` + `mekaRoleId` 的旧形态）；**新写入**只允许 `'project'` / `'dialogue'` + 成对绑定，不得再产生 `workspace_kind='meka'`；禁止新增以 `workspaceKind === 'meka'` 作**身份判断**的代码（只允许旧数据兼容 / 展示分支并注明理由）。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/localDb/__tests__/mapperMekaFormal.test.ts src/main/maker-ipc/__tests__/sessionCreateHandler.test.ts src/main/maker-ipc/__tests__/sessionRequest.test.ts src/renderer/features/cc-agent/__tests__/collaborationEligibility.test.ts src/shared/__tests__/mekaAssistantSession.test.ts`（最后一项为本轮新增；**本轮未跑**，见 WL-3.9）
- **实机验证**：建 Meka 会话 → 重启仍在 Meka 段且项目/角色不变；IM 侧 `/new` rotate 后该会话**未被截断**成普通会话；旧 `workspace_kind='meka'` 行显示与运行不变。**本轮未跑**。
- **历史回归**：上游新增 `im.rotateSession` tx 的 `workspaceKind` 只写 `'project' | 'dialogue'`，本轮在 `tx/types.ts` 反向补 `'meka'`（[`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §4.1）

#### WL-3.7 Meka 段文案五语齐备

- **代码锚点**：五语 `common.json` 的 `meka.*` 命名空间（`sessionListTitle` / `formalSessions` / `regularSessions` / `noSessions` / `unavailableProject` / `legacySessions` / `legacySessionScope` / `legacyRoles.*` / `openManagement` / `expandSessions` / `collapseSessions`）
- **品牌与通用文案属刻意差异（2026-09-23 第三轮同步登记，本轮合并必须保留 Meka 侧文本）**：`{{appName}}` 占位符的品牌插值结果必须是 Meka 品牌名（`BRAND_NAME`），**不得**被上游文案替换成 `Cindy`；「主机安全策略」类报错是**任务通用**文案（不得夹带 iOS / 模拟器这类平台专属措辞，五语皆然）。这两条各有自动化门禁钉住：`apps/desktop/src/renderer/__tests__/i18nBrandPlaceholder.test.ts`（`{{appName}}` 渲染后不得残留占位符）与 `apps/desktop/src/renderer/__tests__/errorMessageRestore.test.ts:39-45`（`logic.errors.hostShellCommandBlocked` 在五语中均非空且不含 `iOS|模拟器|シミュレータ|시뮬레이터`）。⇒ 合并时若上游改写了同一批 key，**以 Meka 侧文本为准**，并把断言保持在上述两个文件里；把它们当成「上游共有的展示命名」按 §7 处理会直接打破 WL-6/WL-13 的品牌口径。
- **不变量**：`meka.*` **不得**与上游 `sidebar.*` / `settings.ghosts.*` 合并
- **自动化门禁**：`pnpm check:i18n`（无专门针对 `meka.*` 存在性的单测）
- **实机验证**：五语各切一遍，侧栏不出现裸 key
- **历史回归**：本轮合并丢过 4 条 Meka 独有 key + 23 条 zh-TW 条目（`xdmaker-meka-to-cindy.md` §11.25）

#### WL-3.8 fork（派生会话）必须继承 Meka 归属身份

- **代码锚点**（**以符号名为准**，行号为 2026-10-30 实测、2026-11-20 只按符号复核）：`apps/desktop/src/main/maker-orchestration/fork.ts` 的 `forkSessionAtMessage` / `forkSessionStripEncrypted`（`newSession` 构造里**用 `hasMekaAssistantBinding(source)` 判断**是否成对继承 `mekaProjectId` / `mekaRoleId`，`mekaRole` 恒继承；2026-11-20 起不再以 `workspaceKind === 'meka'` 为前提，kind 按源行复制）；tx 参数类型 `apps/desktop/src/main/localDb/client/tx/types.ts` 的 `ForkSessionArgs.newSession`；两份必须同步的落库实现 —— worker 内联副本 `apps/desktop/src/main/localDb/worker/opHandlers/tx.ts` 的 `forkSession` INSERT 与 file worker 副本 `apps/desktop/src/main/localDb/client/WorkerThreadTransport.ts` 的 `forkSession` INSERT；消费方两侧：分组 `MekaAssistantSection.tsx` 的 `buildMekaProjectSessionGroups`（只按 `mekaProjectId` 建桶）与孤儿桶标题三元（`meka.legacySessions` =「旧版 Meka 对话」）、运行期 `meka-injection/mekaResolvePlan.ts` 的 `resolveBootstrapInjection`（持久绑定 hydrate：成对绑定或旧 `kind='meka'` 才回填，缺 project/role 的旧 kind 行由默认角色补齐 / 直接拒绝）
- **不变量**（2026-11-20 口径）：fork 出的子会话是**独立会话行 + 独立 transcript**（`parent_session_id` 只作溯源）；身份判据是**成对绑定**——源会话有完整绑定则 `meka_project_id` / `meka_role_id` 成对写入子行，`workspace_kind` 按源行原样复制（只作展示分类，新会话是普通值、旧行仍是 `'meka'`）；`meka_role`（无绑定的旧版标记）原样继承。**刻意不继承**：`is_formal` / `formal_*`（正式流程快照绑定具体 Jira/GitLab 事实，派生分支不得复制成同一 MR 的第二条正式会话）与 `meka_target_json`（历史冻结列，无消费者）。反例形态：只继承 `workspace_kind` 而不写绑定 ⇒ 子行 `meka_project_id IS NULL` ⇒ ① 侧栏落进「旧版 Meka 对话」孤儿桶（2026-10-30 用户实报「fork Meka 会话后，新会话会被归到『旧 Meka 会话』中」）；② 首次发送被 bootstrap 以「Meka session requires a project and role」拒绝
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/__tests__/fork.test.ts src/main/localDb/client/__tests__/tx.test.ts src/main/localDb/client/__tests__/WorkerThreadTransport.test.ts`（分别钉「编排层把源会话的 project/role/旧版标记写进 `newSession`」「`fork.session` tx 在 inline 与 file 两条 worker 路径上把三列落成子行、且不改写源行」「file worker 内联回退仍能执行该 INSERT」）；`desktop` typecheck 覆盖两份 INSERT 与参数类型的同步
- **实机验证**（**本轮未跑**，只有单测证据）：在 Meka 项目会话的某条消息上 fork → 新会话作为**该项目分组下的新行**出现（不出现「旧版 Meka 对话」分组），会话头角色 chip 与原会话一致，首次发送不再报 `Meka session requires a project and role`
- **存量边界（不改数据）**：修复只影响此后的 fork。已存在的半绑定 fork 行不回填 role —— `seedBuiltinMekaProjects` 的 `backfillSessions`（`apps/desktop/src/shared/meka-projects.ts:474-478`，`WHERE workspace_kind='meka' AND meka_project_id IS NULL`）只补 `meka_project_id='saga2'`，role 仍留 NULL，由运行期派生 `<projectId>-default-role`（`mekaResolvePlan.ts:298-301`）
- **历史回归**：2026-10-30 实报（`xdmaker-meka-to-cindy.md` §6.67）

#### WL-3.9 Meka 助理会话身份=持久化绑定 + 工作区路径隐式绑定（2026-11-20 裁决）

- **保护的不变量**：
  1. **身份 = 成对绑定**：`meka_project_id` 与 `meka_role_id` **同时非空**即 Meka 助理会话
     （唯一判定 `apps/desktop/src/shared/mekaAssistantSession.ts` 的 `hasMekaAssistantBinding`）；
     `workspaceKind === 'meka'` 与旧 `mekaRole` 只用于**旧行兼容 / 展示**，新会话不再写
     `workspace_kind='meka'`。半绑定（只有 project 或只有 role）写入侧直接拒绝，不得落库。
  2. **路径隐式绑定发生在创建时与未绑定会话移动时**：创建 / 移动时解析出的工作区根
     （`projectDir` 优先，其次 `workingDir`）规范化后**精确等于**某个可用 Meka 项目路径时，
     自动绑定该项目**默认角色**（`mekaDefaultRoleId(projectId)`）。不做子目录 / 前缀推断，
     `additionalPaths` 与兜底目录 `meka-assistants/<日期>/<id>` 不参与。**存量普通会话不回填**
     （路径相同也不追溯绑定）；已绑定会话不能再换目录。
  3. **显式优先**：桌面 Meka 入口的显式 `(projectId, roleId)` 不被路径解析覆盖；正式流程
     （`is_formal`）仍只能从桌面显式创建。
  4. **远程 / 跨设备不解析**：`remoteHostId` / `agentDeviceId` 会话与远程模型准入路径跳过
     隐式解析（身份归属于执行的那台电脑）。
  5. **对外是普通会话、启动保真**：绑定会话对 IM / 伙伴 / 手机 / 远程调用方表现为普通会话
     （普通 kind、普通列表与选择器、不新增跨端字段）；冷启动（桌面 `bootstrapSessionOnce`、
     IM / 官方 hook 的直连 `maker.createSession`、个人 IM 卡片 `control:new`、延迟 agent
     switch 的冷重建）必须经**同一个** `applyMekaRuntimeConfig` 入口按绑定注入——复用 / 接管
     取持久行绑定，新会话行尚未落库时用创建侧工作区解析结果补绑定——否则「库里是 Meka、
     进程里跑普通会话」。
  6. **绑定只在创建 / 首次移入时写**：绑定在创建时写入，或未绑定会话首次移入 Meka 项目
     目录时补齐；此后不可改。`fork` 继承、`.cshare` 按绑定往返、lazy/resume 重建与协同
     （Orca）按绑定恢复；不得静默丢成普通会话或半绑定。
- **代码锚点**（**以符号名为准**，行号只作参考；2026-11-20 工作树）：
  - 身份判定唯一定义：`apps/desktop/src/shared/mekaAssistantSession.ts` 的
    `hasMekaAssistantBinding` / `isMekaAssistantSession`。
  - 写入侧：`apps/desktop/src/main/localDb/mapper.ts` 的 `sessionCreateToRow`（成对校验、与
    kind 解耦）、`apps/desktop/src/main/localDb/ipc/createUserSession.ts`（显式 Meka 创建
    归一成普通 kind + `projectDir`）、`apps/desktop/src/main/localDb/sessionOpening.ts` 的
    `openSession`（创建缝隐式绑定）、`apps/desktop/src/main/localDb/sessionStorageAdapter.ts`
    的 `OwnerSessionStorage.create`、`apps/desktop/src/main/im/shared/sessionRepo.ts` 的手工
    INSERT 与 `switchSessionWorkingDir`、`apps/desktop/src/main/localDb/ipc/sessions.ts` 的
    `sessions:update`（已有绑定不可改；未绑定会话移入 Meka 目录时解析绑定）。
  - 解析端口：`apps/desktop/src/main/localDb/workspaceBindingResolver.ts` 的
    `setWorkspaceBindingResolver` / `resolveSessionWorkspaceBinding`（端口未安装返回 `null`，
    异常按「不绑定」兜底，不阻塞普通任务）；实现
    `apps/desktop/src/main/meka-projects/workspaceBinding.ts` 的
    `resolveMekaWorkspaceBinding`（精确匹配、`projectDir` 优先、跳过 `configUnavailable` 与
    远程/跨设备）；安装点在 `apps/desktop/src/main/localDb/ipc/registerAll.ts` 的
    `registerLocalDbIpc`；项目来源 `apps/desktop/src/main/localDb/ipc/mekaProjects.ts` 的
    `listMekaProjectsForRuntime`。
  - 外部项目投影：`apps/desktop/src/main/meka-projects/workspaceCatalog.ts` 的
    `listMekaProjectWorkspaceEntries`（去重、跳过不可用项目），由
    `apps/desktop/src/main/hook-control/projectCatalog.ts` 与
    `apps/desktop/src/main/maker-ipc/botLinkedProjects.ts` 合并进既有项目清单，不新增协议字段。
  - 冷启动注入（唯一入口仍是 `apps/desktop/src/main/meka-injection/index.ts` 的
    `applyMekaRuntimeConfig`）：桌面 `apps/desktop/src/main/maker-ipc/register.ts` 的
    `bootstrapSessionOnce`（新会话行尚未落库时先用 `resolveSessionWorkspaceBinding` 按
    `workingDir` 解析）；IM `apps/desktop/src/main/im/shared/turnRunner.ts` 的
    `wireSessionInternal`（`maker.getSession` 未命中时）与
    `refreshSessionAfterPendingAgentSwitch`（延迟 agent switch 冷重建）；个人 IM 卡片
    `apps/desktop/src/main/im/shared/cardActionHandler.ts` 的 `control:new`（新建轮先解析）；
    官方 hook `apps/desktop/src/main/hook-control/session-runner.ts` 的
    `createMakerHookSessionRunner`（新建任务轮先用创建侧同一解析端口解析绑定，再走同一注入
    入口）。IM / 官方 hook 的持久行数据源统一
    `apps/desktop/src/main/meka-injection/persistedBinding.ts` 的
    `readPersistedMekaSessionBinding`（桌面 `bootstrapSessionOnce` 仍内联同一段只读查询，
    行为等价）；解析侧触发条件在
    `apps/desktop/src/main/meka-injection/mekaResolvePlan.ts` 的 `resolveBootstrapInjection`
    （有会话 id 时读持久行，只有旧 `kind='meka'` 或成对绑定才回填）。
  - 轮换：`apps/desktop/src/main/im/shared/sessionRepo.ts` 的 `createFreshSession` 在
    `im.rotateSession` 同一个 INSERT 里继承上一行成对绑定（tx 参数与 worker INSERT 在
    `localDb/client/tx/types.ts`、`localDb/worker/opHandlers/tx.ts`）。
  - 跨切面：`apps/desktop/src/main/maker-ipc/sessionOptionsReconciler.ts`（lazy/resume 重建
    按绑定还原）、`apps/desktop/src/main/maker-orchestration/fork.ts`（fork 继承）、
    `apps/desktop/src/main/session-share/sessionShareExport.ts` /
    `sessionShareImport.ts`（`.cshare` 按绑定往返）、
    `apps/desktop/src/main/maker-ipc/orcaWorkerCreationService.ts` 与
    `apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts`（协同 lead/worker 与 Meka Worker
    目标按绑定判断）、`apps/desktop/src/main/task-migration/service.ts`（迁移拒绝 Meka
    助理会话）、`apps/desktop/src/renderer/features/cc-agent/lib/sidebarProjectVisibility.ts`
    （隐藏项目不再把 Meka 会话降级成对话）。
- **自动化门禁（2026-11-20 交付时实跑）**：`pnpm --filter desktop run typecheck` **PASS**；
  受影响测试单次 Vitest 调用 **PASS**（20 个本轮新增/修改测试文件 1209 passed / 3 skipped，
  另加 14 个受影响既有套件 389 passed）；`pnpm check:dev-docs` **PASS**；
  `node scripts/check-test-hygiene.mjs --base HEAD` **PASS**（裸命令因本机
  `origin/meka/main` 基准落后于当前分支报「baseline cannot increase」，属环境基准问题）。
  **未跑**：完整 `pnpm test:unit:related`（desktop related 被切成 57 个串行 chunk，预估
  数小时，交付时中止，以受影响文件单次调用替代）与全量 `test:unit`。
  **缺口（如实登记）**：IM / 官方 hook 冷启动与 `control:new` 的调用点行为级用例**没有**——
  现有 `turnRunner*` / `session-runner` 测试把 `applyMekaRuntimeConfig` mock 成
  `didApply:false`，只证明不崩、不证明真注入；外部项目投影（`projectCatalog` 追加 Meka
  目录）也没有测试。
- **实机验证**：**本轮未跑**（只有代码与单测依据；实机需真实 Desktop + 已注册 Meka 项目）。
  待执行判据：① 普通新任务入口把工作目录选到 Meka 项目目录 → 会话出现在「Meka 助理」段、
  角色 chip = 项目默认角色，普通项目/对话分组**不出现**重复行；② 个人 IM `/project` 能看到
  Meka 项目目录、`/session` 能列出并接管该会话，接管后 prompt 段 / MCP / 技能与桌面一致；
  ③ 重启 Desktop 后 IM / 官方 hook 冷启动仍按绑定注入，官方 hook **新建任务首轮**也按
  Meka 运行时启动；④ 旧 `workspace_kind='meka'` 行显示与运行不变；⑤ fork / `.cshare` /
  协同不丢绑定。
- **未验证 / 已知边界**：
  - **完整门禁未跑**：`pnpm test:unit:related` 因本机将 desktop related 切成 57 个串行
    chunk（预估数小时）在交付时中止；已用受影响文件单次 Vitest 调用 + desktop typecheck
    替代（结果见上）。全量 `test:unit` / CI 未跑。
  - **实机未跑**：上面列出的待执行判据没有一条有实机证据。
  - **官方 hook 新建任务首轮注入**：已实现——新建任务轮在 `maker.createSession` 之前先用
    创建侧同一解析端口（`resolveSessionWorkspaceBinding`）解析工作区绑定，再调用同一个
    `applyMekaRuntimeConfig`；与后续冷启动复用同一注入入口，**未实机验证**（本轮未跑）。
  - **残留 kind 判据**：`apps/desktop/src/main/hook-control/recentSessions.ts` 的旧行跳过、
    `apps/desktop/src/main/scheduler-host/storage.ts` 的旧数据别名扫描仍按
    `workspaceKind === 'meka'` 判断。前者是**有意的旧行兼容**（新会话走普通投影）；后者只
    服务历史调度数据扫描，新绑定会话是否可能被误认领**未验证**。
  - **路径匹配**：依赖 `workingDirComparisonKey` 的规范化（Windows 大小写 / 斜杠）；符号
    链接 realpath、跨电脑同名路径、P4 根变化后的旧会话**未覆盖**（按「存量不管」接受）。
  - **配置不可用的项目**不参与隐式解析（按「不绑定」处理，普通任务仍能创建）；显式 Meka
    创建仍返回明确错误。这是**有意行为**，不是静默降级 Meka 身份。
  - **未接入解析的写行路径（已知缺口，登记不改）**：伙伴群 lane
    `localDb/ipc/bots.ts` 的 `ensureBotGroupLaneSession` 仍经 `bots.createGroupLane` 直接
    INSERT，不经两条创建缝；伙伴群项目文件夹若选到已注册 Meka 项目目录，会落成无绑定普通
    行（保留目录的逃生口）。`goal-host/sessionRestore.ts` 的休眠 Goal 恢复与 Pi runtime
    预启动仍直接 `maker.createSession`（非本次引入）。`apps/host`（cindy-host）不安装解析
    端口，Meka 目录里的任务在 host 上仍是普通任务。
  - **外部可见性风险（需产品裁决）**：`hook-control/projectCatalog.ts` 与
    `maker-ipc/botLinkedProjects.ts` 把 Meka 项目目录/显示名并入 IM、官方 hook 与伙伴的
    项目清单，官方 hook（飞书多组织共用服务端）可见绝对路径并可在该目录新建带 Meka 运行时
    的任务。是否允许官方 hook / 群聊看到 Meka 项目清单、外部创建是否授予完整 Meka 运行时，
    目前按 2026-11-20 「对外普通会话」裁决执行，**未单独做安全评审**。
  - **`list_projects`（Agent 工具）未投影 Meka 目录**：它与 IM/伙伴清单口径不一致；
    要补需同时改注册/校验语义，本轮未做。
  - **`.cshare` / 任务迁移口径扩大**：`isMekaAssistantSession` 让旧 `mekaRole`-only 行也
    按 Meka 处理（导出 meka legacy 段 / 迁移拒绝），属行为变化，未实机验证。
  - **`/new` 轮换**：`im.rotateSession` 已在一个 INSERT 里继承成对绑定并有单测；但
    "未绑定 lane 位于 Meka 目录时 `/new`" 仍只按上一行绑定继承、不重新解析工作区，
    存量边界未覆盖。

- **2026-11-23 追加（统一创建 / 启动身份协议 + row-first；本节上方 2026-11-20 的记录原文保留，不改写）**：
  - **保护的不变量（本批新增 / 收紧）**：
    1. **创建侧只有一个身份入口**：任何写 `sessions` 行的通道在 INSERT 前调用
       `localDb/sessionIdentity.ts` 的 `resolveSessionIdentityForCreate`（显式成对绑定优先；
       半绑定直接抛错；`remoteHostId` 不做本机路径推断；`agentDeviceId` 仍参与——工作区与
       文件在本机；旧 `kind='meka'` 命中路径时归一普通 `project`）。身份必须随**同一次
       INSERT** 落库，**不得**在启动后补写身份。
    2. **row-first**：`bootstrapSessionOnce` 在 Agent 启动前，对「还没有行且创建侧解析出成对
       绑定」的会话先用 `localDb/sessionProvisioning.ts` 的 `insertProvisionedSessionRow`
       落库；已有行以持久身份为准，调用方 opts 与行不一致直接报错；本次先建的行在 Agent
       启动失败时删除（仅 `sdkSessionId IS NULL`），不留「可点开但没有 Agent」的空任务。
    3. **运行期注入入口不变**（仍只有 `applyMekaRuntimeConfig`），数据源改为
       `meka-injection/persistedBinding.ts` 的 `ensurePersistedMekaSessionBinding`：读持久行 +
       「本地工作区命中 Meka 项目但未绑定」的行按路径升级一次；**半绑定行不修**、
       `remoteHostId` 行跳过、已绑定行零写入、**不扫全库**。这是**不批量回填、首次启动按行
       升级**，取代 2026-11-20「存量不管」在**启动面**的表述。
    4. **Orca Worker 不再事后补绑定**：删除启动后的 `persistMekaWorkerBinding` 写回；worker
       行由 bootstrap 先 provision，绑定来自 Lead；新 worker 的 `workspaceKind` 归一
       `'project'`（旧 Lead 的 `'meka'` 只作历史展示，不再复制给新行）。
  - **代码锚点**（**以符号名为准**；2026-11-23 工作树）：`localDb/sessionIdentity.ts`
    （`resolveSessionIdentityForCreate`，新增）、`localDb/sessionProvisioning.ts`
    （`insertProvisionedSessionRow`，新增）、`localDb/sessionOpening.ts`（`openSession`）、
    `localDb/sessionStorageAdapter.ts`（`OwnerSessionStorage.create`）、
    `localDb/mapper.ts`（`sessionCreateToRow` 成对校验）、`maker-ipc/register.ts` 的
    `bootstrapSessionOnce`（身份收口 / row-first provision / 启动失败清理）与
    `OrcaWorkerCreationDeps`（`persistMekaWorkerBinding` 已删）、
    `meka-injection/persistedBinding.ts`（`ensurePersistedMekaSessionBinding`）、
    `im/shared/sessionRepo.ts`（手工 INSERT / `/new` 轮换 / `switchSessionWorkingDir`）、
    `im/shared/turnRunner.ts`、`im/shared/cardActionHandler.ts`、`hook-control/session-runner.ts`、
    `goal-host/sessionRestore.ts`、`scheduler-host/runner.ts`（重建回到 bootstrap funnel）、
    `localDb/ipc/sessions.ts`（`sessions:update`）、`localDb/ipc/bots.ts`（群 lane）、
    `cindy-make/taskRuntime.ts` / `cindy-make/upstreamMergeSession.ts`、
    `session-import/executor.ts` / `localDb/worker/opHandlers/sessionImportTx.ts`（main 解析、
    worker 只落库）、`maker-orchestration/fork.ts`、`maker-ipc/orcaWorkerCreationService.ts`。
  - **自动化门禁**（**本轮由 lead 在交付时最终执行，写作时尚未运行**）：新增
    `pnpm --filter desktop exec vitest run src/main/localDb/__tests__/sessionIdentity.test.ts`
    以及受影响文件的定向用例（`sessionOpening` / `sessionRestore` / `session-runner` /
    `turnRunner*` / `orcaWorkerCreationService` / 伙伴 lane / `cindy-make` / `session-import` /
    `fork`）；完整口径以 lead 跑的 `pnpm test:unit:related` + desktop typecheck +
    `pnpm check:test-hygiene` 为准。**既有 WL-3.9 里的 2026-11-20 计数与「桌面内联查询」类
    描述均已被取代，不再代表当前工作树。**
  - **实机验证**：**本轮未跑**。在 2026-11-20 待执行判据之外追加：⑥ 一条历史普通会话
    （本地工作区 = Meka 项目目录）被桌面 / IM / 官方 hook / Goal 恢复任一路径**首次启动**后，
    库里升级为成对绑定且运行期 Meka 注入生效；⑦ 半绑定行启动后不会被自动改成另一个身份；
    ⑧ 一条远端（`remoteHostId`）会话启动不会被本机项目表误绑。
  - **未验证 / 已知边界**：
    - **门禁未跑**：本轮所有自动化结果以 lead 最终门禁为准，不得记成已通过。
    - **Orca 跨设备（另一台电脑执行 Worker）**：`OrcaRemoteWorkerOpenRequest` / `Result`
      （`packages/device-link/src/orcaRemoteWorker.ts`）**没有 Meka 字段**，运行设备的 Worker
      身份只能按它自己的目录 / 注册表解析（可能是默认角色，也可能不是 Lead 的角色）；发起端
      本机代理行也不带 Meka 身份。**尚无身份传递，属跨端协议 / 产品裁决，需用户明确决定。**
    - **`apps/host`（cindy-host）无解析端口 / 无注入**：host 上的 Meka 目录任务仍是普通任务，
      也没有启动期升级。
    - **半绑定行不自动修**；**启动期升级只处理本地工作区**；**存量普通行只在首次启动时升级**，
      不批量迁移、不追溯未启动的行。
    - **Pi runtime 预启动 / Goal 恢复 / scheduler 重建**：代码上已接同一注入入口（见锚点），
      但**未实机验证**；以后新增绕过 bootstrap 的启动路径必须按同一入口接入。
    - **上文 2026-11-20 记录的时效**：`readPersistedMekaSessionBinding` 作为生产
      `deps.readPersistedSession`、「桌面 `bootstrapSessionOnce` 仍内联同一段只读查询」、
      「Goal 恢复与 Pi runtime 预启动未接入」这三条已被 2026-11-23 取代 —— **保留上文作历史**，
      现状以本追加块为准。
  - **历史回归**：`../migrations/xdmaker-meka-to-cindy.md` §11.40（2026-11-23 Orca Worker
    「did not persist as a Meka workspace」根因与 row-first 修复）；§11.39（2026-11-20 身份裁决）。

> 横切域守卫（IM `/sessions` 投影、scheduler 域、协同资格）见 **WL-12**，不在本节重复。

### WL-4 MCPRouter 远程会话

> **实机前置**：本节多数项的端到端验证需要 MCPRouter 账号 + 已绑定到 Meka 项目的实例
> （Claude 与 Codex 各一更佳）+ 有效的 Cindy AI Gateway key，且 MCPRouter 侧部署的 bundle pin
> 与 Cindy 当前 pin 一致。前置不满足时必须标注「未验证 + 缺账号/缺实例」，不得记为通过。
> 规则正本：[`mcpr-remote-session-routing.md`](mcpr-remote-session-routing.md)（含 §3 合并防回归 6 条）。

**保护的不变量**（全节共用）：`remoteHostId` 是**两种 transport 的联合身份**，不是主机名字段；
`mcpr:<instance.id>` 永不进入 SSH pool；分类必须先于任何 transport 专属动作；新增远程路径
必须复用 `classifyRemoteSessionTransport`，不得复制 `startsWith('mcpr:')`。

#### WL-4.1 启动会话支持远程 MCPR 实例会话

##### WL-4.1.1 双 transport 分类

- **代码锚点**：`apps/desktop/src/main/maker-host/remote-session-routing.ts:9-16`（唯一纯函数入口：`'local' | 'ssh' | 'mcpr'`；malformed `mcpr:` 保持 MCPRouter 错误路径）；`apps/desktop/src/shared/meka-router.ts:32-48`（`id` 是唯一 transport 身份，`instanceId` 只是显示名）、`:52-62`（前缀、构造与解析）；`apps/desktop/src/main/meka-settings/routerService.ts:148-173`（supported 判定与 `buildMcprRemoteHostId(id)`）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/remote-session-routing.test.ts src/main/maker-host/__tests__/mcprCodexCapability.test.ts`
- **实机验证**：新建任务 → 位置渠道选 MCPRouter 实例 → 发送；无 `SSH_HOST_NOT_FOUND` / `MCPR_INSTANCE_NOT_READY`。**显示名被改过（`id ≠ instanceId`）仍能启动才算真过**
- **历史回归**：`4d1e01b7f` 把 `mcpr:<id>` 送进 SSH pool → `SSH_HOST_NOT_FOUND`；2026-08-05 `id`/`instanceId` 混用 + 只认 `claude` 为 supported

##### WL-4.1.2 四条路径都先分类（创建 / lazy resume / send 前置 / worker bootstrap）

- **代码锚点**（**2026-09-29 Meka 最小随包交付后逐条打开文件复核**；**以符号名为准**）：`apps/desktop/src/main/maker-ipc/register.ts` 的 `ensureRemoteReadyForSessionStart`（session-start / lazy resume 前置，函数体约 `:7694` 起）内 —— **MCPRouter guard 必须在 `ensureRemoteHostReady` 之前**（mcpr 早返回 `:7758`、`await ensureRemoteHostReady(...)` `:7760`；`:7757` 是「逻辑 `mcpr:<instanceId>` 永远不是 SSH pool key」的原因注释）、`refreshRemoteCodexMcpOnTurnSettledHolder`（turn-settled holder，声明 `:3496`、赋值 `:7942`、mcpr 过滤 `:7950`）、Meka 远端 bundle 块（`mcprInstanceId` / `buildMekaRemoteCodexBundle` / `ensureRemoteCodexCapability` → `bindSessionRemoteCodex` → 成功 `releaseRemoteCodexCapability`、失败 `unbindSessionRemoteCodex` + 恢复，约 `:7145-7205`；`applyMekaRuntimeConfig` 调用在 `:7054`，普通 SSH 明确抛 `Meka native Skills are not available on legacy SSH sessions` 在 `:7159`）；`apps/desktop/src/main/maker-host/index.ts` 的 `remoteCcQueryFactory`（约 `:1309` 起）里 mcpr 分支（约 `:1323-1347`）之后的 SSH pool 查询与 `remote ssh host not ready` 原文（约 `:1348-1350`）
  > **锚点更正（2026-09-29）**：原文的 `:7660-7726` / `:7724` / `:7726` / `:7666-7668` / `:7908` / `:7916` / `:7099-7150` 与 `maker-host/index.ts:1321-1323` / `:1290-1325` 均已过期（`register.ts` 本批删掉战斗 IPC 口子后行号整体移动）。上列是复核后的当前值。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-ipc/__tests__/remoteSessionMakerMemory.test.ts src/main/maker-host/__tests__/remoteCcQueryFactory.test.ts src/main/maker-host/__tests__/mcprRemoteFileOps.test.ts`
- **覆盖缺口**：`register.ts` 侧仍以**源码文本序**（`indexOf`）断言为主。**但 2026-09-18 同步已补上行为级断言**：
  `mcprRemoteFileOps.test.ts` 逐字提取真实的 `getRemoteAgentFileOps` 钩子体、注入 spy 依赖后 `new Function` **实际执行**，
  断言 `mcpr:` 时被 mock 的 SSH pool `get` **零调用**且不抛 `remote SSH host …`，并含反向保护（SSH host 仍走 pool、
  不在 pool 仍 fail loud）。该文件的 `stripTypeScriptSyntax` helper 用 **`ts.transpileModule`** 实现（不要回退成逐条正则，
  否则实现侧写法一改就会假红）。
  **2026-10-09 已修复（原「已知未修复」条目作废）**：MCPRouter 侧新增 agent-tunnel
  `mode=exec`（与 SSH 的 `remoteHost.exec` 同形：实例容器内、runtime 同一非 root 用户执行
  `bash -c`），因此 MCPRouter（`mcpr:`）**Claude** 会话的远端 Skill 发现不再落
  `[MCPR_FILE_OPS_UNAVAILABLE]`，而是走 `createMcprPiFileOps(remoteHostId)`
  （`maker-host/pi-mcpr-remote.ts`）—— **与 SSH 同一份** `createRemotePiFileOps` 实现，
  差别只是 exec 从哪条通道来。客户端不额外加路径/命令白名单：真正的边界是容器与用户身份。
  **新增锚点**：`maker-host/pi-mcpr-remote.ts` 的 `createMcprPiExecHost` /
  `createMcprPiFileOps`；`maker-host/mcpr-tunnel.ts` 的 `McprTunnelMode`（`pi` / `exec`）
  与 `mcprExec`（冻结帧形状：请求首行 + 流帧 + 末帧 + error 行；末帧的**加性可选**
  `truncated:true` 只在服务端输出触顶 16 MiB 时出现，客户端一律当失败抛
  `[MCPR_EXEC_TRUNCATED]` —— 截断结果**不得**当完整数据返回，否则 file-ops 的
  `readFile` 会静默污染 agentHome / 技能正文；未知末帧字段一律忽略）；
  `maker-host/index.ts` 的 Claude `getRemoteAgentFileOps` mcpr 分支。
  **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/mcprRemoteFileOps.test.ts src/main/maker-host/__tests__/mcprExec.test.ts`
  **实机验证：未验证**（需已部署 `mode=exec` 的 MCPRouter 实例；判据是 MCPR 的 Claude 任务里
  远端 `~/.claude/{commands,skills}` 能被发现、且不再出现 `[MCPR_FILE_OPS_UNAVAILABLE]`）。
  **存量残留（2026-09-29 收口归因、2026-10-09 转为隧道实现）**：`maker-host/index.ts` 的
  `readSkillSource` / `fingerprintSkillSource` 过去是 SSH-only（未命中即抛
  `remote SSH host "mcpr:<id>" not found`）。现在两句都先 `classifyRemoteSessionTransport`，
  `mcpr:` 走进 `createMcprPiFileOps(...).readFile / sha256File`（同一批脚本），SSH 分支不变。
  Codex 侧仍按 transport 分类返回空 reader（下游 `hasCurrentTeammateInstructions` 的契约为
  「不可读 ⇒ 重新投递」，安全）—— Codex 的 file-ops 通道本轮**未**接 exec。
- **实机验证**：MCPRouter Claude 任务**首次发送**（lazy create）＋ 重启 Desktop 后续聊（恢复路径），**两条都要走**
- **历史回归**：2026-08-25 `LAZY_CREATE_FAILED: remote ssh host not ready: mcpr:<id>`

##### WL-4.1.3 SSH-only recovery 路径过滤 `mcpr:`

- **代码锚点**（**2026-09-29 逐条打开文件复核**）：`maker-ipc/register.ts` 的三处 mcpr 早返回 ——
  `ensureRemoteReadyForSessionStart` 内（`:7757-7758`，先于 `:7760` 的 pool 前置）、
  `refreshRemoteCodexMcpOnTurnSettledHolder` 内（`:7950`）、模型路由探测旁（`:6991-6997`）；
  `apps/desktop/src/main/maker-host/remote-codex-mcp-recovery.ts`（自身不分类，依赖调用方保证）：
  `refreshRemoteCodexMcpAfterBridgeRecreate`（`:54`）、`invalidateRemoteCcQueriesForMcpGenerationChange`
  （`:110`）、`maybeDetachStaleRemoteCcQuery`（`:144`）
  > **锚点更正（2026-09-29）**：原文的 `register.ts:7471-7476` / `:7409-7419` / `:7443-7463` 与
  > `remote-codex-mcp-recovery.ts:91-116` 均已过期（前者因本批删除整体移动，后者本就该按符号名引用）。
  > `remote-codex-mcp-recovery.ts` **本批未被改动**。
- **自动化门禁**：`remoteCcQueryFactory.test.ts` 的 SSH shutdown 用例；**turn-settled / shutdown 的 mcpr 过滤无自动化覆盖**
- **实机验证**：MCPRouter 任务 turn 运行中触发 bridge 重建（改全局插件或 Maker Memory 开关），turn 结束后无 pool 报错且可继续下一轮

##### WL-4.1.4 Claude 隧道先于 SSH pool，且共享 cc-manager client 双形态

- **代码锚点**（**2026-09-29 逐条打开文件复核**；**以符号名为准**）：`apps/desktop/src/main/maker-host/index.ts` 的 `remoteCcQueryFactory`：`classifyRemoteSessionTransport(remoteHostId) === 'mcpr'` 分支（`:1323`）里 `openMcprTunnel`（`:1324`）→ `openCcManagerSession({ stream, transportId: remoteHostId, … })`（`:1325-1342`），**整体先于** SSH 分支的 `getRemoteSshPool().get(remoteHostId)`（`:1348`；`host?.getStatus() !== 'ready'` 即抛 `remote ssh host not ready`，`:1349-1350`）；`apps/desktop/src/main/maker-host/cc-manager-client.ts:293-294`（`host?` 与 `stream?` 并列）、`:67-92`、`:389-397`（approval request handler；未注册时的拒绝在 `:411`）、`:415`（`SUBAGENT_MODEL_ACCESS`）、`:447`（`MCP_TUNNEL_CALL`）
  > **锚点更正（2026-09-29）**：原文的 `:1296` / `:1297` / `:1298-1315` / `:1321` / `:1322-1324` 均已过期；
  > `cc-manager-client.ts` **本批未被改动**，其锚点未变。
- **不变量**：两种 transport 上都要保留 approval、subagent model access（protocol 4）、bundle hello 与 MCP tunnel 投影
- **自动化门禁**：`remoteCcQueryFactory.test.ts` 的 `routes Claude through the MCPRouter tunnel before any SSH pool lookup` 与 `keeps byte-stream MCP projection and v4 model access on the shared cc-manager client`；`mcprTunnelMeka.test.ts`
- **实机验证**：MCPRouter 实例跑 Claude 任务并触发远端 subagent 与远端 MCP 调用；审批卡正常弹出

##### WL-4.1.5 Codex MCPRouter 分支必须**成组**保留

- **不变量**：transport + remote credential mode + capability thread register/unregister 三项**缺一即在启动鉴权或远端 Skill 路由阶段失败**。credential mode 不再固定为 `gateway-key`：无 route 时（`xd` / 未指定来源）fallback 为 `gateway-key`，组织 BYOK / 用户 API key 由 Host route 物化为 `provider-oauth`（契约见 [远程 Codex 模型路由](remote-model-route.md)）；**Desktop OAuth 仍绝不复制到远端**。不得在 maker-core 解析 `mcpr:` 前缀
- **代码锚点**（**2026-09-29 逐条打开文件复核**；**以符号名为准**）：`apps/desktop/src/main/maker-host/index.ts` 的 `getRemoteCodexTransport`（`:2146`）：mcpr 分支里 `parseMcprRemoteHostId` 失败即抛 `[MCPR_INSTANCE_NOT_READY] Invalid MCPRouter Worker target`（`:2147-2152`，抛点在 `:2151`）、`createMcprCodexTransport({ instanceId, buildHeader, logger })`（`:2154-2158`）、SSH 分支的 `getRemoteSshPool().get` + `createSshDaemonTransport`（`:2171` 起）、`resolveRemoteCodexCredentialMode`（注入同一 deps 对象，`:2194`）；capability thread register/unregister 走 `routeCodexThreadRegister`（`:2022`）/ `routeCodexThreadUnregister`（`:2041`）；`maker-host/remote-session-routing.ts:25`（`resolveRemoteCodexCredentialMode`，同文件的 `classifyRemoteSessionTransport` 在 `:9`）；`maker-host/mcpr-codex-capability.ts:198-217`（`bindSessionRemoteCodex` / `unbindSessionRemoteCodex`）、`:226-262`；`maker-ipc/register.ts:7145-7205`（ensure → bind → 成功 release 旧 handle / 失败 unbind + 恢复）
  > **锚点更正（2026-09-29）**：原文的 `:2122` / `:2124-2129` / `:2127` / `:2130-2134` / `:2136-2168` /
  > `:2170` / `:1998` / `:2016-2019` 与 `register.ts:7102-7152` 均已过期。`mcpr-codex-capability.ts` 与
  > `remote-session-routing.ts` **本批未被改动**，其锚点未变。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/mcprCodexCapability.test.ts src/main/maker-host/__tests__/mcprCodexTransport.test.ts`
- **实机验证**：MCPRouter Codex 实例任务需 `lizi_capabilities` 可用 + 所选 route 的凭据有效（Gateway key，或可表达的组织 BYOK / 用户 API key）。**关键负向**：本机 Codex OAuth 处于 `token_revoked` 恢复态时，gateway route 的 `mcpr:` Codex 任务**仍应正常启动**（证明未回落本机 OAuth）
- **历史回归**：2026-08-25 的 `/v1/responses stream disconnected before completion` 是上游瞬时失败，**不得**归因为 transport 回归或据此回退 capability routing

##### WL-4.1.6 远端运行时版本门禁（pin + protocol 协商 + fail closed）

- **不变量**：`protocol/hello` 必带 `bundleVersion`（可兼容旧 daemon 不回显，但不得省略请求参数）；manager version 相同但 protocol 不同同属不可部署的 pin mismatch
- **当前 pin**：bundle `0.0.11` / protocol `5` —— `packages/maker-cc-manager/src/protocol.ts:42`（`PROTOCOL_VERSION = 5`）与 `:53`（`CC_MGR_BUNDLE_VERSION = '0.0.11'`）；v5 语义 = root-only `toolGuards` 接受原生 `AskUserQuestion`。**数值一律以该文件为准，本节只是复述**（第六轮同步实测：HEAD / `origin/main` / merge-base 三处同值 `0.0.11`，即该 pin 自**第五轮**随上游 `6ed04a977b` 抬到 `0.0.11` 后一直未被本清单跟上，属**存量文档漂移**，本轮就地更正，非本轮引入）
- **代码锚点**：`packages/maker-cc-manager/src/server.ts:215-256`（bundleVersion 必填、`INVALID_BUNDLE_VERSION` / `INVALID_PROTOCOL_VERSION`、protocol ≥ 3 才广告 capability endpoint）；`maker-host/cc-manager-client.ts:369-371,382`；`maker-host/mcpr-codex-capability.ts:33,72-77`；`apps/desktop/src/main/remote-ssh/cc-manager-install.ts:384-391,408-449`
- **自动化门禁**：`pnpm --filter @cindy/maker-cc-manager exec vitest run __tests__/protocol.test.ts __tests__/server.test.ts`（`protocol.test.ts:23,27` 硬断言 5 与 `'0.0.11'`，与 `protocol.ts` 同源）；**错配可诊断**（2026-09-29 新增）：`pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/ccManagerRuntimeVersion.test.ts` + `pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/send-outcome.test.ts src/renderer/components/chat/__tests__/ErrorBannerCodexOAuth.test.tsx`
- **版本错配的可诊断性（2026-09-29 补齐）**：daemon 的 `client bundle X does not match server bundle Y` 过去被拍平成 `LAZY_CREATE_FAILED` 的自由文本，用户看不到「哪边旧 / 该做什么」。现在规约成 `[REMOTE_CC_MGR_VERSION_MISMATCH] client=<X> server=<Y>`
  （线协议与判定在 `packages/maker-shared/src/ccManagerRuntimeVersion.ts`，export `@cindy/maker-shared/cc-manager-runtime-version`），唯一规约点是 `maker-host/send-outcome.ts` 的 `createHostSendFailure`，
  渲染层 `components/chat/ErrorBanner.tsx` 命中 marker 后改用 `chat.errorBanner.ccMgrVersionMismatch`（5 语言、带两边版本插值）。规则正文见 `mcpr-remote-session-routing.md §4.1`。
  **注意**：这只把失败从「不可诊断」变成「可诊断 + 有动作」，`mcpr:` 路径下「客户端送不上去匹配的 daemon + 两侧精确相等」的结构问题仍在（L2/L3）。
- **✅ 已闭合的测试缺口（2026-09-29）**：`mcprCodexCapability.test.ts` 原先把 `CC_MGR_BUNDLE_VERSION`
  mock 成 `'0.0.7'` 并在断言里写同一个字面量 —— 它只能证明「客户端装配形状」，客户端送出的 bundle
  版本漂到 `0.0.11` 它也照样全绿（**自证**）。现在该 mock 用 `importOriginal()` 把真实模块
  `...actual` 透传，断言改成读**真实常量** `CC_MGR_BUNDLE_VERSION`；并补一条「透传拿到的是真实 pin」
  的形状守护，防止 `...actual` 失效后两侧一起变 `undefined` 而假绿（做过去掉 `...actual` 的负向对照：
  9 个用例全红，还原后全绿）。用例名相应改为不再复述版本号。

- **实机验证**：MCPRouter 侧 bundle pin 与 Cindy 一致；**部署新 bundle 后必须重启 runtime**。跨仓：MCPRouter 完整构建会静态核对构建脚本/daemon/smoke 三处 pin 并探测从 `CINDY_SRC` 生成的真实 bundle
- **历史回归**：2026-08-05 三次（漏传 bundleVersion、`cindy/0.144.1`、`expected 0.0.6/protocol 3, got 0.0.6/protocol 2`）；2026-08-24 跨仓发布漏项。**第五轮同步把 pin 提到 `0.0.11/protocol 5`（上游 `6ed04a977b`）时本清单与规则正文都曾落后一版**（第六轮就地更正：见本条第 1 项；`0.0.10` 是更早的值）

##### WL-4.1.7 Codex 最低运行时 fail closed

- **不变量**：远端 `codex-appserver` 低于 `0.145.0` 时必须 fail closed 并提示升级 MCPRouter runtime，**不得为了让会话启动而关闭 capability routing**
- **代码锚点**：`maker-host/mcpr-codex-capability.ts:84-88`（抛 `[MCPR_CAPABILITY_UNAVAILABLE]`）、`:114-116`；`packages/maker-cc-manager/src/server.ts:248-253`；`maker-host/capability-routing.ts:191`
- **自动化门禁**：`mcprCodexCapability.test.ts` 的 probe 用例；**0.145.0 的显式版本比较无自动化覆盖**（当前靠 capability endpoint 缺失副作用 fail closed）
- **实机验证**：远端 `lizi_capabilities` 的 `list_skills` / `read_skill` 与 dynamic tool 均可用；低于 0.145.0 时必须给出明确升级提示

##### WL-4.1.8 远端角色 Skill bundle 的 revision 契约与成对 release

- **不变量**：`bundle/ensure` → 注册 revision → 远端 plugin 路径交原生加载；关闭/失败/revision 替换时**成对 release**；恢复继续用任务绑定的原 revision；Desktop 不在远端重建 `SKILL.md`；普通 SSH + Meka native Skills **明确失败**，不退化成 prompt
- **代码锚点**（**2026-09-29 逐条打开文件复核**；**以符号名为准**）：`maker-host/meka-remote-codex-bundle.ts:13`（`buildMekaRemoteCodexBundle`）；`maker-ipc/register.ts:7145-7205`（远端 bundle 块；普通 SSH 明确抛 `Meka native Skills are not available on legacy SSH sessions`，抛点在 `:7159`；`ensureRemoteCodexCapability` 在 `:7164`、`bindSessionRemoteCodex` 在 `:7169`、失败 `unbindSessionRemoteCodex` 在 `:7197`、成功 `releaseRemoteCodexCapability` 在 `:7199`）；`maker-host/mcpr-codex-capability.ts:118-149`（失败回滚 `bundleRelease`，`:136`）、`:151-165`、`:220-224`
  > **锚点更正（2026-09-29）**：原文的 `register.ts:7102-7132` / `:7106` / `:7107-7110` 已过期。
  > `meka-remote-codex-bundle.ts` 与 `mcpr-codex-capability.ts` **本批未被改动**，其锚点未变。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/mekaRemoteCodexBundle.test.ts src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts`
- **实机验证**：Meka 角色配含脚本/二进制资产的 Skill → MCPRouter 远端任务可原生加载并读取资产；关闭会话后远端 bundle 已释放

##### WL-4.1.9 Pi 引擎进入 MCPR transport（`mode=pi` 数据面 + `mode=exec` 执行面，2026-10-09）

- **不变量（新口径，取代 2026-09-29 的「Pi 不得进入 MCPR」）**：`pi` + `mcpr:` **已实现**：
  - **数据面** `mode=pi`：runtime 把隧道接到 `pi-manager bridge --socket <受管 socket>` 的
    stdio；客户端先跑 pi-manager **既有 RPC**（`protocol/hello` + `pi/ensure(sessionId, cmd,
    env, envHash)`，与 SSH 同一启动方式），ensure 响应之后的字节即该 session 的 pi JSONL ——
    Pi 协议实现与 SSH **共用同一份**（`pi-remote-transport.ts` 的
    `createPiTransportFromProvider`），`packages/maker-pi-manager` 未改任何协议。
  - **执行面** `mode=exec`：单连接单次执行，语义等价 SSH 的 `remoteHost.exec`（实例容器内、
    runtime 同一非 root 用户）。Pi 与 Claude 的远端 file ops **原样复用** SSH 那批 bash 脚本；
    客户端**不**加路径/命令白名单（边界是容器与用户身份）。
  - **不得回归**：8 个 Pi 远端钩子在 `mcpr:` 上**零次**触碰 SSH pool；也不得把
    `mcpr:<id>` 的失败归因成 `remote SSH host "mcpr:<id>" not found in pool`。
  - **有意不投影（是能力边界，不是新增拒绝）**：① 控制端 in-process MCP bridge
    （ghost / cindy_memory / orca / 电脑驱动）—— agent-tunnel 无 `-R` 反向转发；
    外部 HTTP/Streamable HTTP MCP 仍直连可用。② `Agent 流量走本地 Proxy` 的 `tunnel` 模式
    —— `getRemotePiAgentProxyEnv` 在 `mcpr:` 返回 `null`。③ provider/凭证语义沿用 SSH，
    不为 Pi 新增任何「远端不得用 X 供应商」的门禁，也不把本机 OAuth/keychain 搬到实例。
  - **已验证**：SSH 路径（Pi + SSH）行为一字未改（见 `newMakerProjectPicker.test.ts` 的
    「does not hide SSH targets for Pi」与 `mcprPiTransport.test.ts` 的 SSH 分支用例）。
- **代码锚点（以符号名为准）**：
  - `apps/desktop/src/main/maker-host/pi-mcpr-remote.ts`（**唯一接缝**）：
    `createMcprPiExecHost` / `createMcprPiFileOps` / `resolveMcprPiBinaryPath` /
    `openMcprPiSessionChannel` / `createMcprPiTransport` / `resolveMcprPiAgentProxyEnv` /
    `shouldSkipMcprPiMcpBridge` / `mcprPiMcpBridgeUnavailable`；
  - `apps/desktop/src/main/maker-host/pi-remote-transport.ts`：
    `PiByteChannelProvider` / `createPiTransportFromProvider`（共享协议核心）、
    `createSshPiTransport` / `createSshPiDaemonTransport`（SSH 两个 provider）、
    `createRemotePiFileOps`（参数化为 `PiRemoteExecHost`）、`buildPiLaunchCommand` /
    `computePiLaunchEnvHash` / `sanitizePiEnsureEnv`（SSH 与 MCPR 共用）；
  - `apps/desktop/src/main/maker-host/mcpr-tunnel.ts`：`McprTunnelMode`（`pi` / `exec`）、
    `buildMcprTunnelUrl`（pi/exec 不带 `bundleVersion`）、`mcprExec`（冻结帧形状）；
  - `apps/desktop/src/main/maker-host/index.ts`：`getRemotePiTransport` / `getRemotePiFileOps` /
    Pi 侧 `getRemoteAgentFileOps` / `resolveRemotePiBinaryPath` / `rewriteRemotePiMcpBridgeUrl` /
    `getRemotePiAgentProxyEnv` / `remotePiSkipMcpBridge` / `readSkillSource` /
    `fingerprintSkillSource`，以及 Claude deps 的 `getRemoteAgentFileOps`（原
    `[MCPR_FILE_OPS_UNAVAILABLE]` 硬失败已撤除）；
  - `apps/desktop/src/main/maker-ipc/register.ts` 的 `ensureRemoteReadyForSessionStart`：
    `mcpr:` 分支对三个引擎一律早返回（已删除 `agentKind === 'pi'` 的类型化拒绝）；
  - 渲染层：`NewMakerDraftRoute`（`hiddenSwitcherVendors` / `fallbackUnavailableVendor` 只用
    `availableVendors`）与 `ChatInput`（`unifiedAgents` 用 `runtimeAvailableVendors`）；
    **已删除** `renderer/lib/mcprEngineSurface.ts` 及其单测、`MCPR_AGENT_UNSUPPORTED` 这个
    IPC 码（`shared/ipc-errors.ts`）与 5 语言文案 `chat.remoteError.MCPR_AGENT_UNSUPPORTED`、
    `remote-session-routing.ts` 的 `assertMcprHostSupportsAgent` / `McprUnsupportedAgentError` /
    `MCPR_AGENT_UNSUPPORTED_CODE`。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/mcprPiTransport.test.ts src/main/maker-host/__tests__/piMcprRemote.test.ts src/main/maker-host/__tests__/mcprExec.test.ts src/main/maker-host/__tests__/mcprRemoteFileOps.test.ts src/renderer/__tests__/newMakerProjectPicker.test.ts`
  —— 第一条含**行为级**（8 个钩子在 `mcpr:` 上零次触碰 SSH pool、各走隧道实现；SSH 分支不变）
  与**源码级不变量**（`index.ts` 里每个 `getRemoteSshPool().get(remoteHostId)` 所在钩子体内必须
  出现共享分类器，可抓将来新增的未分类钩子）；第二条是接缝行为（file ops 复用 SSH 脚本、
  文件内容只走 stdinBase64、`pi/ensure` 形状与 envHash 确定性、ensure 响应之后的已缓冲字节
  必须交接）；第三条钉住 `mode=exec` 的**冻结帧形状**（跨仓契约）；第四条是 Claude 侧同一缺口；
  第五条锁两个渲染层消费点确实不再按位置收窄。
- **实机验证：未验证 + 原因**：需要已部署 `mode=pi` / `mode=exec` 且装有 pi 运行时资产的
  MCPRouter 实例（MCPRouter 仓另一 workstream + CDN `pi` 段）。判据四条见
  `pi-harness.md`「上线门禁」的「MCPRouter 上的 Pi」条目（启动 / 权限档生效 / 远端
  agentHome 与模型切换生效 / 外部 MCP 可用且不误连实例 loopback）。
- **历史回归**：2026-09-29 实机 —— MCPR 位置 + Pi 引擎，首条消息报
  `LAZY_CREATE_FAILED: remote SSH host "mcpr:f235de4c-…" not found in pool — connect it first under Settings → Remote`
  （会话行 `agent_kind=pi` + `remote_host_id=mcpr:…`；外围 preflight 已跳过 SSH，失败点是 Pi 的
  `getRemotePiTransport` 无分类）。**这条回归的守门方式已从「静态引擎门禁」改为「按 transport
  分派 + 源码级分类不变量」**：门禁撤了，归因错误仍不许回来。

##### WL-4.1.10 cc-mgr bundle 按版本交付（客户端声明 → 服务端物化 → 重启子进程）

- **不变量**：客户端在**开隧道时**声明它要求的 cc-mgr manager 版本（不能等到 `protocol/hello`：
  子进程必须在握手之前就是正确版本）；服务端按该版本从 CDN 物化 bundle（sha256 校验 + 按版本
  缓存）并在版本变化时**重启子进程**；取不到时**回退镜像内那份**并告警（回退不可能静默成功 ——
  `protocol/hello` 的精确相等闸门会拒掉版本不匹配的组合）。`CC_MGR_BUNDLE_PATH` 运维覆盖仍
  优先于按版本物化。**`protocol/hello` 的精确相等闸门不变。**
- **代码锚点**：客户端 `apps/desktop/src/main/maker-host/mcpr-tunnel.ts` 的
  `buildMcprTunnelUrl`（cc-mgr 模式带 `bundleVersion`，值取真实 pin；`codex-appserver` 不带）；
  MCPRouter 仓 `packages/server/src/management/project-agent-routes.ts` 的公开路由
  `/api/project-agent-instances/:id/agent-tunnel`（形状校验 + 传给 `proxyAgentTunnel`）与
  `proxyAgentTunnel`（**必须显式加进 `tunnelQuery`** —— 它只转发自己组装的字段，
  客户端的 querystring 不会自动过桥）；MCPRouter 仓
  `packages/cindy-remote-runtime/src/index.ts` 的 `/workers/:id/agent-tunnel` 路由、
  `src/remoteInstances.ts` 的 `openAgentTunnel`（注入 `ensureCcMgrBundle`）、
  `src/tunnel/ccMgrBundleResolution.ts`（解析优先级与回退的**纯函数**）、
  `src/tunnel/ccMgrDaemon.ts`（`resolveBundlePathFor`、`daemonBundlePath` 参与重启判定）、
  `src/agentBinaryCache.ts`（`ensureCcMgr` + `ccMgr` 段校验）。生产端见
  `docs/dev-rules/agent-runtime-release.md` 的「cc-mgr bundle 的 CDN 段」
- **自动化门禁**：cindy 侧 `pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/mcprTunnelMeka.test.ts` 与
  `node --test scripts/__tests__/cc-mgr-cdn-release.test.mjs`；MCPRouter 侧在**那个仓**跑
  `@mcp-router/cindy-remote-runtime` 的 `test` / `typecheck` 脚本，以及 `@mcp-router/server` 的
  `tests/management/project-agent-routes.test.ts`。跨仓命令在本清单里不写全：清单有一条
  「出现的包管理器命令都必须在本仓真实存在」的门禁，而已知跨仓 workspace 选择器不在本仓。
  命令原文见 `docs/cc-mgr-cdn-delivery.md` §7
- **实机验证**：**未验证**（需先让 CI 的 `runtime-assets` 流水线发一次 `ccMgr` 对象与新 manifest，
  再重建部署 MCPRouter 镜像 —— 镜像那一步仍是人工，CDN 那一步由 CI 自动完成）。
  判据是「客户端 pin 比镜像内 bundle 新」时仍能启动会话，以及 CDN 不可用时退化为可诊断的
  版本错配提示而不是模糊的隧道失败。部署阶段清单见 MCPRouter 仓 `docs/cc-mgr-cdn-delivery.md` §7

##### WL-4.1.11 渲染层同样不得把 `mcpr:` 送进 SSH-only 的模型清单探针

- **不变量**：`readSshCodexModelList`（`remote-ssh/codex-model-list.ts`）只接受**真正的 SSH host**。
  主进程三处调用点已按 transport 分类（路由文档第 7 条），但**渲染层**同样可达：`ChatInput` 曾把
  任意 `remoteHostId` 当成「SSH Codex 主机」，于是 MCPRouter 的 Codex 会话会 ①打出
  `SSH_EXEC_FAILED: Unable to read remote Codex models`、②经 `remoteModelListBlocked` **连发送都被拦下**、
  ③用空清单当远端模型面（模型选择器少掉一大批模型，本机普通会话正常）。**MCPRouter 侧的正确模型面是本机
  目录**：远端 Codex 的模型来源由 Host route 解析——`xd` 默认仍是 gateway-key，组织 BYOK / 用户
  API key 可经 route 物化（见 [远程 Codex 模型路由](remote-model-route.md)）——与 SSH 主机自有登录 /
  `CODEX_HOME` 是两回事；**Desktop OAuth 不复制**不变。
- **代码锚点**：`apps/desktop/src/renderer/lib/remoteCodexModelHost.ts`（唯一判定点：
  `resolveRemoteCodexModelHostId`，判据与主进程 `classifyRemoteSessionTransport` **逐字一致**，
  含「畸形 `mcpr:` 留在 MCPRouter 一侧」）、`apps/desktop/src/renderer/components/new-chat/ChatInput.tsx`
  的 `sshCodexHostId` 与 `remoteModelListBlocked`、`apps/desktop/src/renderer/features/cc-agent/sshSessionModelSelection.ts`
  的 `loadSshSessionModelSelection`（非 SSH 直接回落本机目录）；**第二道保险**：
  `apps/desktop/src/main/remote-ssh/index.ts` 的 `LIST_CODEX_MODELS` handler 先分类，
  非 SSH 抛 `INVALID_PARAMS`（不再把「不是 SSH 主机」折叠成「重连后重试」）
- **与「模型缺失」的边界（有意口径，不是同一个 bug）**：`ChatInput` 的
  `excludeSubscriptionDirect` / `excludeChatBridgedCodex` / `filterChatBridgedCodexProviders(..., !!remoteHostId)`
  对 MCPR 保持 true 仍是**正确**的：它们排的是订阅直连与 `openai-chat` 本地桥这类远端不可表达的
  来源（`mcpr-codex-capability.ts` 明写「Desktop OAuth state and its loopback proxy are never
  copied to another machine」，该不变式不变）；loopback / 自定义 `requestPath` 等由主进程准入拒绝，
  不靠这两个过滤。**2026-11-30 起组织 BYOK 与用户 API key
  不再属于这条边界**：它们由 Host route materialization 下发（契约见
  [远程 Codex 模型路由](remote-model-route.md)），P1 由主进程在启动 / 切模型时准入，渲染层统一
  矩阵与置灰原因在 P2。本条修的是「探针把 payload 打成空清单导致模型几乎全缺 + 禁止发送」，
  别把上面三处一并改掉，也不要据此在 P1 新增第二套过滤。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/lib/__tests__/remoteCodexModelHost.test.ts src/renderer/__tests__/sshCodexModels.test.tsx src/renderer/components/new-chat/__tests__/chatInputModelLoading.test.tsx src/main/remote-ssh/__tests__/remoteHostMutationContract.test.ts`
  （其中 `remoteCodexModelHost.test.ts` 用输入矩阵断言渲染层判定与主进程分类器**永远一致**，
  防止这条规则在两处漂移 —— 这正是本轮故障的形状）
- **实机验证**：**未验证**（需在装有新桌面端的机器上开一个 MCPRouter Codex 会话，确认
  ①模型选择器里模型数与本机普通会话一致、②不再出现「无法读取远程设备上的模型」、
  ③能正常发送）。2026-10-08 的实机现场是本条的证据来源，修复后的复验尚未执行

##### WL-4.1.12 linux runtime manifest 必须带目录分发段（`codexPackage` / `pi`）

- **不变量**：MCPRouter 只从 `runtime-manifest-linux-x64.json` 取 runtime，因此该 manifest
  必须带**可选**的 `codexPackage`（目录发行包，`bin/codex-code-mode-host` sidecar 只在其中）
  与 `pi` 两段；`claudeCode` 与**单文件** `codex` 段的字段、对象路径、`binarySha256` 语义
  一个字不变（≤0.0.20 客户端与**未重建的旧 MCPRouter 镜像**仍只认 `codex`）。两段缺失时
  消费端视为合法（回退镜像内那份），`schemaVersion` 保持 `1`；但**发布侧**必须要求齐备。
- **代码锚点**：`apps/desktop/scripts/ci/runtime-release.mjs` 的 `buildAgentRuntimeManifest`
  （第 4 个参数 `dirDistAssets`，只写 `version`/`file`/`sha256`/`size` 四字段；
  `required: false` 校验）与 `formatMekaDirDistManifestPreview`（dry-run 预览；
  `pi` 的 sha256/size 为 `null` 占位，不与 pin 摘要混淆）；
  `apps/desktop/scripts/publish-agent-runtimes.mjs` 的 `collectPinnedDirDistAssets` →
  `publishDirDistAssets` → `assertRuntimeManifestAssets({ definitions: DIR_DIST_RUNTIME_DEFINITIONS })`
  串接（不可变对象先上传，mutable manifest 最后写）
- **自动化门禁**：`node --test scripts/__tests__/codex-package-cdn-release.test.mjs scripts/__tests__/pi-cdn-release.test.mjs scripts/__tests__/meka-release-flow.test.mjs`
  （用假 storage / 假下载，不触网）。规则正文见
  [`agent-runtime-release.md`](agent-runtime-release.md) 的「linux runtime manifest 也必须带
  `codexPackage` 与 `pi`」
- **实机验证**：**未验证**（需先由 CI 的 `runtime-assets` / `release` 流水线发一次带这两段的
  manifest，再重建部署 MCPRouter 镜像，然后在 MCPRouter 会话里确认远端 Codex 的 code-mode
  （命令执行）可用、不再报「缺少 codex-code-mode-host」）。判据还包含「消费侧优先取
  `codexPackage`、缺段才回落单文件 `codex`」这一取用顺序 —— 它在 MCPRouter 仓，本仓不实现
- **跨仓前置（不在本仓）**：① MCPRouter 侧按版本取用 `codexPackage` 的顺序；②
  `cindy-meka-cicd` 的「公共 manifest 已跟上源码 pin 就跳过发布」快路径必须把这两段纳入
  pin 比对，否则只 bump pin 的改动静默不发布

##### WL-4.1.13 MCPRouter 上的三个引擎都走隧道（Claude / Codex / Pi）—— 端到端验收

- **保护的不变量**：`mcpr:<instanceId>` 上，**三个引擎都只能经 MCPRouter 隧道取远端能力**，
  且**不得**回落成 SSH 语义或静态拒绝。具体三面：
  1. **分类**：`remoteHostId` 是两种 transport 的**联合身份**。任何远端 hook / 探针的第一句
     必须先分类或过引擎门禁；`mcpr:` 不得进入 `getRemoteSshPool()`（历史事故见下）。
     2026-10-09 起 `pi` **不再**被静态拒绝（`assertMcprHostSupportsAgent` /
     `McprUnsupportedAgentError` / `MCPR_AGENT_UNSUPPORTED` 已随门禁一并删除，且**不得**被
     上游合并重新引入）。
  2. **字节通道只有两个**：`mode=pi`（同一条隧道两阶段：`protocol/hello` + `pi/ensure` 的
     **响应帧为阶段边界**，之后同一连接即该会话的 `pi-manager bridge` 原始 stdio；`ensure`
     失败**绝不切换**）与 `mode=exec`（单连接单次执行的三段式 NDJSON；末帧
     `{exitCode, signal, durationMs, truncated?}`，`truncated:true` 是**加性可选**字段且必须
     当**失败**处理）。Pi 与 Claude 的远端 file ops **共用同一份实现**，只按 transport 换
     exec 取道；**不得**为某一个引擎另造文件协议。
  3. **单一真源**：远端 Codex 的运行时取 `codexPackage`（目录分发，sidecar 只在其中），
     缺段才回落单文件 `codex`；远端 Pi 的二进制路径由 **runtime 注入
     `CINDY_PI_AGENT_BIN`**（不可被客户端 env 覆盖），版本由**平台 manifest 的 `pi` 段**决定
     （**不得**把版本钉进部署变量 —— 一个事实两处正是 codex 事故的形状）。
- **代码锚点**：客户端——`apps/desktop/src/main/maker-host/pi-mcpr-remote.ts`（唯一接缝：
  `createMcprPiExecHost` / `createMcprPiFileOps` / `resolveMcprPiBinaryPath` /
  `openMcprPiSessionChannel` / `createMcprPiTransport`）、`pi-remote-transport.ts`
  （`PiRemoteExecHost` + `PiByteChannelProvider` + 共用的 `createRemotePiFileOps` 与
  `buildPiLaunchCommand` / `computePiLaunchEnvHash`）、`mcpr-tunnel.ts`（`McprTunnelMode`
  含 `pi`/`exec`、`mcprExec` 的帧解析）、`maker-host/index.ts`（8 个 Pi 钩子 + Claude
  `getRemoteAgentFileOps` 走同一份 file ops）、`remote-session-routing.ts`（门禁已删的说明）、
  `maker-ipc/register.ts`（`mcpr:` 对三引擎早返回）；
  服务端（MCPRouter 仓，见该仓 `docs/cindy-remote-runtime.md`）——
  `packages/cindy-remote-runtime/src/tunnel/piManagerDaemon.ts`、`tunnel/execTunnel.ts`、
  `remoteInstances.ts`（`CINDY_PI_AGENT_BIN` 注入、cache logger、隧道计数与回收）、
  `index.ts`（mode 白名单）、`packages/server/src/management/project-agent-instances.ts`
  （`ProjectAgentType` 含 `pi`）与 `project-agent-routes.ts`（`parseAgentTunnelQuery`）、
  `pi-manager.pin.json` + `scripts/check-pi-manager-pin{,-drift}.mjs`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/piMcprRemote.test.ts src/main/maker-host/__tests__/mcprExec.test.ts src/main/maker-host/__tests__/mcprPiTransport.test.ts src/main/maker-host/__tests__/piRemoteTransport.test.ts src/main/maker-host/__tests__/mcprRemoteFileOps.test.ts src/main/maker-host/__tests__/remote-session-routing.test.ts src/renderer/__tests__/newMakerProjectPicker.test.ts`
  （`mcprPiTransport` 是**合并防护的主力**：它逐字提取真实钩子体、注入 spy 后实际执行，断言
  `mcpr:` 时 SSH pool 的 `get` **零调用**，并含反向保护「SSH host 仍走 pool」——
  上游合并若把门禁摘掉、或新加未分类钩子，这条会红）＋ `node --test scripts/__tests__/codex-package-cdn-release.test.mjs scripts/__tests__/pi-cdn-release.test.mjs`
  （发布侧两段与 pin 同源、可选段向后兼容）。跨仓命令在本清单里不写全（清单有一条「出现的
  包管理器命令都必须在本仓真实存在」的门禁）；MCPRouter 侧在**那个仓**跑
  `@mcp-router/cindy-remote-runtime` 与 `@mcp-router/server` 的 `test` / `typecheck` 脚本
- **实机验证**：**未验证**（需先发带 `codexPackage`/`pi` 两段的 manifest，再重建部署
  MCPRouter 镜像）。四条判据，逐条留证：
  - **V1 Claude**：MCPR 会话能发消息且**能执行命令**（远端 `ls -la` 有输出）；远端 Skill
    发现可用（不再 `[MCPR_FILE_OPS_UNAVAILABLE]`）；日志无 `SSH_EXEC_FAILED`
  - **V2 Codex**：能执行命令且**不再出现 `codex-code-mode-host`**；模型选择器的模型数与本机
    普通会话一致；无 `INVALID_BUNDLE_VERSION`
  - **V3 Pi**：MCPR 位置能看到 Pi 与 Pi 模型；会话能起（无 `LAZY_CREATE_FAILED` /
    `not found in pool` / `[MCPR_PI_BINARY_MISSING]`）；首次发送能落正文与工具调用；
    **切到 Ask 档、危险命令必须弹卡**（这条同时证明权限档真的写进了实例内 `perm-*.json`）；
    实例内 `models.json`/`settings.json`/权限桥扩展确实被写入；外部 HTTP MCP 可用且**不**出现
    指向实例 loopback 的连接尝试
  - **V4 版本面**：客户端声明 `bundleVersion` 后不再 `INVALID_BUNDLE_VERSION`；真出现错配时
    落到可操作的升级提示而不是模糊隧道失败
- **历史回归**（这三条都是**已发生**的，别重复）：① 2026-08-04 `4d1e01b7f` 把 `mcpr:<id>` 送进
  SSH pool → `SSH_HOST_NOT_FOUND`；② 2026-09-28 `INVALID_BUNDLE_VERSION`（两端 bundle 版本分叉）；
  ③ **2026-10-08** 远端 Codex 只拿到**单文件** `codex`（缺 `bin/codex-code-mode-host`）→
  code-mode 起不来，模型只能请用户手动 `ls -la`；同日另发现 MCPR 的 Codex 会话被当成 SSH 执行
  主机（`SSH_EXEC_FAILED: Unable to read remote Codex models`），并连带**禁止发送**、模型面
  退化成空清单

##### WL-4.1.15 远端 Codex route 语义验收（gateway / BYOK / 拒绝 / 密钥边界，2026-11-30；2026-12-02 补 Meka 准入分档与 routeKey 口径）

- **保护的不变量**（契约正本：[远程 Codex 模型路由](remote-model-route.md)）：
  1. **gateway route 字节不变**：`xd` / 未指定 Provider 时，bridge header 的 gateway 参数
     （base URL、provider 块、capability MCP `-c`、request compression / code-mode 特性）与
     改造前**逐字节一致**；不得借 route 改造顺手改 gateway 形状。
  2. **组织 BYOK / 用户 API key 的 route 可表达**：`api-key-header` + `openai-responses`、
     无 `requestPath` / `modelIdRewrite` 时可下发。BYOK route 只声明**一个** provider 块
     （`name` 不能是 `"OpenAI"`，否则 Codex 会尝试远端压缩），`base_url` 取 route endpoint，
     key 只出现在 bridge 首行 `env` 或 `env_http_headers` 指向的环境变量里；非密钥 header
     可进 `http_headers`（P1 仅 `originator` 走字面头，其余头保守走 `env_http_headers`）。
  3. **不可表达来源启动前拒绝**：订阅 OAuth、`oauth-*`、`openai-chat` 本地桥、loopback、
     自带 `requestPath` / `modelIdRewrite` 在创建任务 / 切模型时给既有类型化错误
     （`REMOTE_NATIVE_OAUTH_UNAVAILABLE` / `REMOTE_LOCAL_ONLY_PROVIDER` /
     `REMOTE_PROVIDER_UNSUPPORTED` / `REMOTE_PROVIDER_UPDATING`），**不得**把请求打到上游
     换 401/403；**Desktop OAuth / refresh token 永不复制**。
  4. **密钥不进 `extraArgs` / 日志 / IPC / session 行 / PSB 存储**：bridge 会打印完整 args，
     远端 `ps` 也可见，因此 key 只能走 `env`；日志与错误只含 provider id、model、endpoint
     host、auth kind。
  5. **跨 `routeKey` 切模型拒绝**：**普通 route** 的 `routeKey` 不含 model，但含 endpoint /
     auth / key 指纹；**内置 Cindy Meka 的 `routeKey` 固定含 session / remoteHost / model /
     lease revision**（不含 key）。`setModel` 重新解析后 `routeKey` 不同 →
     `[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`（提示重建任务），同一 route 只换模型放行。
  6. **Orca 边界**：远端 Worker P1 仍 gateway-only，非网关来源落到既有
     `PROVIDER_ROUTE_UNAVAILABLE`（见 WL-4.2.2）；不得据此认为普通任务也受限。
  7. **内置 Cindy Meka 的 PSB 准入分档**（2026-12-02 补，细则见
     [远程 Codex 模型路由](remote-model-route.md) §3.3）：只复用既有错误码，不新增 Meka
     专用码。瞬时／可重试（`REMOTE_PROVIDER_UPDATING`）：没有供给服务或当前有效租约、
     租约已 abort（重领中）、供给快照非 `ready`、PSB 会话状态读取失败／超时／store 未装配、
     准入或写前校验期间目录里的 Meka 来源消失。永久（`REMOTE_PROVIDER_UNSUPPORTED`）：
     非 `psb:` transport（含 `mcpr:` / SSH，不回落网关）、device-link invoke 来源、PSB 会话
     非本人创建或非本人当前占用、工作区不可写、型号或档位不在当前供给目录、PSB 会话需重绑
     的终态、endpoint 为 loopback／localhost／非 HTTPS。`providerId` 先 `trim` 归一化；
     `session.status === null` 按未知放行，只拒 `psbSessionNeedsRebind` 为真的终态，真失效
     由建隧道时的 `[PSB_SESSION_STOPPED]` fail closed。
- **代码锚点（P1 实现落点，以符号名为准；实施后回填行号）**：
  `apps/desktop/src/shared/remoteCodexAvailability.ts`（来源可表达性唯一纯函数）、
  `packages/maker-core/src/interfaces/remote-codex-route.ts`（opaque handle，不含 key）、
  `apps/desktop/src/main/maker-host/remote-codex-route.ts`（解析 + 内存 material）、
  `apps/desktop/src/main/maker-host/mcpr-codex-capability.ts` 的
  `buildTunnelRemoteCodexBridgeHeader`、`apps/desktop/src/main/maker-host/index.ts` 的
  `getRemoteCodexTransport`。
- **自动化门禁（2026-11-30 基线；2026-12-02 本批更新）**：`remoteCodexRoute` 36 例
  （原 22 例 + 本批 Meka 准入 13 例 + 本批加固新增 loopback 双尾点拒绝 1 例；新增覆盖成功路径
  的 material／handle 字段边界、`readRemoteCodexRouteMaterial` 校验、`assertWrite` 跨型号与
  租约 abort、瞬时／永久准入分档；档位拒绝暂无直接用例，见
  [§7.2](remote-model-route.md)）、`remoteCodexAvailability` 9 例、`mcprCodexCapability`
  18 例、`remoteCcQueryFactory` 17 例、`remote-session-routing` 40 例、
  `sessionCreateHandler` 21 例、maker-core `codex/index.test.ts` 1250 例均通过；
  `pnpm --filter desktop run typecheck`、`pnpm --filter @cindy/maker-core run build`、
  `pnpm check:dev-docs`、`pnpm check:test-hygiene` 通过。
  `pnpm test:unit:related` **未全绿**：桌面全量 6 个文件 / 8 例失败，均为本次未触及的
  存量或并发抖动（`sessionStartingStore` 源文本断言、`mekaDevPlugins` 临时目录、`ImageLightbox`、
  `FolderPicker` 的 `ConfirmDialogProvider`、`TodaySpendChip` 焦点、`sharedMenuCallers` 参数）；
  maker-core 的 `pi-startsession-cleanup` 1 例在并发下失败、单文件重跑 188 例通过。上述失败
  不在本次 diff 的模型路由路径上，未就地修复；交付说明中如实登记。
- **本批 Meka 准入验证（2026-12-02）**：`remoteCodexRoute` 36 例与 `codexProxyHost` 388 例
  通过；`pnpm --filter desktop run typecheck`、`pnpm check:test-hygiene`、`pnpm check:dev-docs`
  通过。真实 PSB + 真实 Connection JWT 的 Meka 准入与首轮 2xx 推理**未实机验证**
  （见 [§7.2](remote-model-route.md) 与 WL-34）。
- **实机验证（2026-11-30 PSB 只读回执）**：PSB test/prod 实装 `cc-mgr 0.0.12` +
  `codex-package 0.166.0`，与 Cindy pin 一致；codex 0.166 已实测识别
  `base_url` / `wire_api` / `env_key` / `supports_websockets` / `http_headers` /
  `env_http_headers`，且 Cindy BYOK route 的完整 `-c` 形状通过
  `--print-startup-config`。PSB 不需要改代码或部署；模型请求由远程客户端
  `codex app-server` 发起。**仍未验证**：具体 BYOK `inferenceBase/v1` 的可达性
  （回执只验证了网关 host）、改后一轮 **2xx**（需持有组织 BYOK 的账号在 test 客户端发起）、
  `originator: cindy` 与 Codex 自带 originator 的叠加。**不得**只凭「换回 gateway 模型
  不报错」判通过。

#### WL-4.2 ORCA worker 支持远程 MCPR 实例会话

##### WL-4.2.1 Host 解析远程 worker 目标（模型不得自拼 `mcpr:`）

- **不变量**：`remoteHostId` 与 `workerAgent` 是**任务级可信字段**，由 Host 注入；模型必须原样传递；创建入口**重新核对**稳定 `id`、项目绑定、在线状态、实例 `agentType` 与 capability，**不得把 prompt 字段当授权事实**；resolver 返回**注册表值而非请求值**（伪造 `workingDir` 被丢弃）
- **代码锚点**：`apps/desktop/src/main/maker-ipc/mekaWorkerTarget.ts:90-195`（仅 claude-code/codex；严格 parse；项目 binding；稳定 id；supported+available；`:159-163` 返回注册表值；本地分支走 P4 root 白名单）、`:32-38`；`maker-ipc/orcaWorkerCreationService.ts:703-709`；`packages/lizi-mcps/src/xdt-helper/create_worker.ts:104-108,206`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-ipc/__tests__/mekaWorkerTarget.test.ts src/main/maker-ipc/__tests__/orcaWorkerCreationService.test.ts`（含伪造 `/forged` 被拒的用例）
- **实机验证**：Meka 项目绑定 MCPRouter 实例 → 发起协同 → Lead 派发远端 worker；worker 在目标实例启动，且 Lead 未自行发现目标。负向：派往未绑定实例必须被拒

##### WL-4.2.2 worker bootstrap 的 remote ensure 与 gateway 路由

- **不变量**：`mcpr:` worker 不做完整 SSH preflight（但 remoteHostId 写入、makerMemory 回填、agentKind 解析仍要执行）。**普通 MCPRouter Codex 任务支持 Host route**：gateway 仍是默认，组织 BYOK / 用户 API key 可表达时经 route 下发（见 [远程 Codex 模型路由](remote-model-route.md)）；**Orca 远端 Worker 在 P1 仍强制 `'xd'`（Gateway key）**，session state 与 UI 都必须显示 gateway 路由。这是**已登记的明确边界**（不是普通任务的能力上限），P2 再与普通任务统一
- **代码锚点**（**2026-09-29 逐条打开文件复核**；`orcaWorkerCreationService.ts` 与
  `mcpr-codex-capability.ts` **本批未被改动**，行号不变）：`maker-ipc/orcaWorkerCreationService.ts:1106-1110`（remoteHostId 存在才 ensure）、`:848-877`（无 key 失败；必须 provider `xd`；强制 `providerId = 'xd'`）、`:1084`、`:1175`；`maker-ipc/register.ts` 的 worker 创建接线 —— `resolveMekaWorkerTarget` 构造点 `:11603`、`resolveWorkerTarget` dep `:11647`、remoteHostId/SSH 分类判据 `:11672`、`persistMekaWorkerBinding` `:11686`（原文的 `:7264-7290` 已过期：那里现在是 worktree 快照回填，与 worker 无关）；`maker-host/mcpr-codex-capability.ts:275-316`（`:289-294` 抛 `[REMOTE_CODEX_GATEWAY_KEY_REQUIRED]`）
- **自动化门禁**：`orcaWorkerCreationService.test.ts` 的四条（gateway 路由 / 缺 key 拒绝 / 远端 lead 才 ensure / remoteHostId 继承）
- **实机验证**：Gateway key 有效时 worker 启动、远端 Skill 与协同工具面可用；清空 key 时必须明确报错，**不得静默回落本机 OAuth**。组织 BYOK / 用户 API key 的远端 Worker 在 P1 不验收（明确边界），P2 统一后再补

##### WL-4.2.3（已退役：2026-09-29 Meka 最小随包交付）

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「SAGA2 战斗 Lead 的服务器只读 Worker（第三条独立通路）」，它是 **workflow 机制**的组成部分，已随该机制整体删除。退役原因与同批退役条目一览见 **§8.12**。
>
> - **删除内容**：`meka-projects/combatWorkflowPolicy.ts` 的派发前再授权、`meka-injection/mekaResolvePlan.ts` 的 `prepareCombatFollowupRuntimeContext` 与 `isCombatServerWorker` 分支、战斗独占注入段、`maker-ipc/register.ts` 的对应调用点；`mekaCombatPrompts.ts`（含 `combatServerTargetPrompt` / `COMBAT_SERVER_WORKER_PROMPT`）整文件删除，存活的两个纯函数改名为 `meka-injection/mekaPrompts.ts`。
> - **残留但已无调用方（如实登记，不是仍生效的能力）**：`maker-ipc/mekaWorkerTarget.ts` 的 `resolveUniqueBoundMekaServerTarget` / `MekaCombatServerWorkerTarget`（`:23-79`）、`maker-host/mcpr-codex-capability.ts` 的 `probeRemoteCodexCapability`（`:114`）、`maker-host/mcpr-claude-capability.ts` 的 `probeRemoteClaudeCapability`（`:43`）都还在文件里，但**生产侧零调用方**（`maker-ipc/register.ts` 已无 import 与调用）⇒ 该通路不可达。
> - **复核方式**：`git grep -nE "resolveUniqueBoundMekaServerTarget|probeRemoteCodexCapability|probeRemoteClaudeCapability" -- apps packages scripts`（2026-09-29 只读复核：命中只剩上述定义处与仍把它们当 deps 注入的单测文件，`maker-ipc/register.ts` 零命中）。
> - **不得据此条目执行任何验证**：原文引用的 `mekaRuntimeInjection.test.ts` / `combatWorkflowPolicy.ts` 路径与断言已不存在或已失效（见 §8.12 的测试侧残留）。

##### WL-4.2.4 实例选择与 `agentType` 决定 vendor

- **不变量**：`agentType` 是契约、`instanceId` 只是显示数据；UI 选中实例后引擎必须与实例类型一致
- **代码锚点**：`apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx:3431-3461`（`:3446` `instance.agentType === 'codex' ? 'codex' : 'cc'`、`:3452` 直接取 `instance.remoteHostId`）、`:1470-1475`、`:1045`、`:6222`；`meka-settings/routerService.ts:157`
- **自动化门禁**：**无自动化覆盖**（未找到覆盖 `handleSelectRemoteSession` 的用例）
- **实机验证**：选 Claude 实例应切到 cc、选 Codex 实例应切到 codex；未连接 Router 时能看到连接恢复入口

### WL-5 登录页 CN / GLOBAL 与实际链路

**保护的不变量**：区域有**三层**语义，必须分清——① 构建期区域（烘焙进包，决定默认
edition 与端点自举）；② 登录页实际认证的 **realm**;③ 运行期产品 **edition**
（决定目录、法务链接、货币、区域标注等产品能力）。**切区不改变安装身份**：
`brandIdentity` 里 cn/global 返回同一 `appId` / `userDataDirName` / `executableName`
（见 WL-6.1），只有 `dev` 独立。规则正本：
[`region-and-editions.md`](../product-rules/region-and-editions.md)（**无限定词身份归 Global，
未显式指定区域一律落 `global`，只标注中国大陆版**）。

> ⚠️ **本节的第 6 项最容易被合并吃掉**：上游把区域当构建期维度、运行期不可切换（该文件 §2.4），
> 而 Meka 必须允许运行期切换（见 WL-5.6）。区域相关的消费点一律走**运行期 edition**，
> 不得回退 `CURRENT_CINDY_REGION`。

#### WL-5.1 构建期区域烘焙与默认落区

- **不变量**：未注入区域一律默认 `global`；非法值**抛错**（宁可构建失败也不打出身份错误的包）
- **代码锚点**：`apps/desktop/src/shared/brandRegion.ts:22`（`CURRENT_CINDY_REGION = resolveCindyRegion(import.meta.env.VITE_CINDY_AUTH_REGION)`）、`:27`（`CURRENT_APP_ID`，AUMID 三位一体）；`packages/maker-shared/src/brandIdentity.ts:44-61`（`DEFAULT_CINDY_REGION = 'global'`、`resolveCindyRegion` 非法值抛错）
- **自动化门禁**：`pnpm test:runner` 内 `scripts/__tests__/desktop-dev-region.test.mjs`；`pnpm --filter desktop exec vitest run src/renderer/components/login/__tests__/LoginPage.region.harness.test.tsx`
- **实机验证**：不传区域起 dev → 落在 global（`DESKTOP_DEV_VERDICT` 的 `region=global`）

#### WL-5.2 端点清单按区域选择（实际链路）

- **不变量**：cn 与 global 走**不同的端点清单文件**，主进程经
  `XDT_ENDPOINT_MANIFEST_FILE` 读文件模式；`dev` 是内部构建身份、行为语义归 cn 系
- **代码锚点**：`scripts/shared/client-endpoint-build-env.mjs:27`（`{ cn: 'endpoint.json', global: 'endpoint.global.json', dev: 'endpoint.dev.json' }`）、`scripts/shared/endpoint-local-file.mjs:38-39`、`scripts/shared/desktop-dev-region.mjs:125-126,138-140`；`config/endpoint.json`（CN 正本：`*.cindy.com.cn`）、`config/endpoint.global.json`（Global 正本：`*.cindy.app`）；`apps/desktop/scripts/publish-desktop.mjs:29-30,117`（发布时把对应清单推到 CDN 根）
- **不变量**：`cdnBaseUrl` 决定更新/hotfix 链，**不同渠道靠不同 OSS bucket 区分、不靠路径前缀**（`brandIdentity.ts:113-119`）
- **自动化门禁**：`pnpm test:runner` 内 `scripts/__tests__/client-endpoint-build-env.test.mjs`、`endpoint-local-file.test.mjs`、`endpoint-consistency.test.mjs`；`pnpm check:endpoints`；`pnpm --filter desktop exec vitest run src/main/__tests__/clientEndpointsService.test.ts`
- **实机验证**：分别以 `--endpoints-cdn` 与仓内清单启动，确认登录请求打到对应域
  （`*.cindy.com.cn` vs `*.cindy.app`）

#### WL-5.3 登录页区域呈现与 SSO 跨区确认

- **不变量**：provider 集合按**发现到的 realm** 呈现（不冒充构建区域）；企业 SSO 跨区发现时
  必须让用户**显式确认**目标区域，不得静默切换；区域徽标**只标注中国大陆版**（无限定词归 Global）
- **代码锚点**：`apps/desktop/src/renderer/components/login/LoginPage.tsx:344`（`loginState.providers.region`）、`:1476`（`realmConfirmation.targetRegion === 'cn'`）；`apps/desktop/src/renderer/components/login/LoginControls.tsx:95-149`（`regionPill` / `data-testid="login-region-pill"`）；Host 侧 `apps/desktop/src/main/authManager.ts:5223`（`pendingAuthRealm !== confirmation.targetRegion`）、`:5296`（`targetRegion: discovery.region`）
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/components/login/__tests__/LoginPage.region.harness.test.tsx src/renderer/components/login/__tests__/LoginPage.regionPill.test.tsx src/renderer/components/login/__tests__/LoginPage.harness.test.tsx`
- **实机验证**：global 构建登录页**无**区域徽标；cn 构建显示「中国大陆版」徽标；
  用跨区 SSO 账号登录时出现区域确认对话框，确认后落到对应 realm

#### WL-5.4 运行期 edition 与安装身份解耦

- **不变量**：`edition` 是**内存态登录会话 override**，随登录所在 realm 落定
  （`global` → global，其余 → cn），成功后持久化供重启恢复；**登出会清掉它并恢复构建区域**；
  企业 SSO 跨区发现**不改变** edition；**安装身份（appId/userDataDirName/executableName）永不随 edition 变化**
- **持久化 key**：`cindy_product_edition_v1`（`PRODUCT_EDITION_KEY`）
- **代码锚点（以符号名为准；行号为本轮合并后实测参考值，`authManager.ts` 已多次漂移）**：
  - key 声明：`apps/desktop/src/main/authManager.ts` 的 `const PRODUCT_EDITION_KEY = 'cindy_product_edition_v1'`（约 `:211`）
  - 初值：模块级 `let activeProductEdition: CindyRegion = CURRENT_CINDY_REGION`（约 `:388`）
  - 读持久化：`readPersistedProductEdition()`（定义约 `:1952-1955`；调用点即重启恢复）
  - 重启恢复：`initialize()` 里的 `activeProductEdition = readPersistedProductEdition() ?? CURRENT_CINDY_REGION`（约 `:4677`）
  - 登录成功写：`acceptLoginOutcome` 里的 `writeSafe(PRODUCT_EDITION_KEY, activeProductEdition)`（约 `:5215`）
  - 登出清 + 恢复构建区：`clearAuth()` 的 `removeSafe(PRODUCT_EDITION_KEY)`（约 `:3733`）与紧随其后的 `resetActiveAuthRealmToBuild()`（约 `:3739`，函数体内 `activeProductEdition = CURRENT_CINDY_REGION` 在 `:3643`；另有 `:4617` 的同一 `removeSafe`）
  - realm ↔ edition：`authRealmForEdition`（约 `:5001`）、`selectLoginRealm`（约 `:5035`，同时落 `pendingAuthRealm` 与 `activeProductEdition`）
  - 渲染侧：`apps/desktop/src/renderer/contexts/AuthContext.tsx:73,138,234`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/__tests__/authLoginFlowReset.test.ts`（含「登出后恢复构建 edition」「成功后写入 edition」「登出清 key」三条源码序断言）
- **实机验证**：global 包 → 登录页选 CN 区域登录 → 重启后仍是 CN edition；
  登出后回到构建区域（global）
- **历史回归**：本轮同步在 `authManager` 的 `PRODUCT_EDITION_KEY` 上出过 typecheck 断链（
  [`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §4.2）

#### WL-5.5 edition 的消费面（切区后真正变的东西）

- **不变量**：edition 影响**产品能力投影**，不影响安装身份与本地数据归属
- **代码锚点（每个消费面）**：
  - 模型/供应商目录投影：`apps/desktop/src/main/cindy-brain/index.ts:3560`（`getAuthState().edition`）、`:8147`；`apps/desktop/src/main/maker-host/active-catalog.ts:1086-1103`
  - 法务链接：`apps/desktop/src/shared/legalLinks.ts:31`
  - 货币/计价：`apps/desktop/src/renderer/features/billing/money.ts:14`、`apps/desktop/src/shared/regionalMoney.ts:81`
  - 版本行区域标注：`apps/desktop/src/renderer/components/sidebar/UserInfoSection.tsx:71-81,147-156`
    （`edition` 作为组件入参、缺省回落 `CURRENT_CINDY_REGION`；版本行展示**有效产品 edition**，dev 构建显式显示
    `Global`）
  - 日志上报目标（**第七轮已随 WL-26 移除**）：原 `main/log-upload/logUploadTarget.ts` 全仓不存在；edition 不再有
    「上报目标」这一消费面，不得据此恢复上报通道
  - 埋点项目：`apps/desktop/src/renderer/analytics/tapdbClient.ts:94`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/cindyMediaCatalogEditionWiring.test.ts src/renderer/__tests__/regionCode.consistency.test.ts src/renderer/__tests__/userInfoSectionMobileDownload.test.tsx src/renderer/__tests__/userInfoSectionUpdateFlame.test.tsx`
  - `cindyMediaCatalogEditionWiring` 显式断言目录投影**必须**用 `getAuthState().edition` 而**不得**用构建常量 `CURRENT_CINDY_REGION`
  - `regionCode.consistency.test.ts` 要求新增区域消费链路时把它的 i18n 命名空间登记进去
  - **2026-11-06 第七轮改动**：`src/renderer/__tests__/userInfoSectionHover.test.ts` 已被上游**删除**（Git `UD`；
    上游不再用源码字面量扫描，改为两个**行为级**用例）⇒ 版本行 / 火焰入口的 edition 断言现由
    `userInfoSectionMobileDownload.test.tsx`（`shows the Global startup edition in the default dev build` + Beta 标签 +
    折叠态入口）与 `userInfoSectionUpdateFlame.test.tsx`（火焰入口与 banner 互斥、rail 态无火焰）承担。
    **不要**把源码形态断言加回来（与 `engineering-conventions.md` §3.2 的「不得复制源码字面量」对撞）。
- **实机验证**：切到 CN edition 后，版本行前缀、货币、法务链接、可用供应商集合同步改变；
  用户数据目录不变（仍是 `CindyMeka`，dev 为 `CindyMekaDev`）
- **已知未收敛的消费点**（上游同步不要误以为它们已改好）：供应商空态引导
  `apps/desktop/src/renderer/hooks/useProviderOnboarding.ts:166,184` 与 IM 机器人可见性
  `apps/desktop/src/renderer/components/settings/ImBotSection.tsx:121` **仍读构建期**
  `CURRENT_CINDY_REGION`。改它们前先按 `region-and-editions.md` §1.2 确认产品意图

#### WL-5.6 运行期切区是 Meka 的刻意分歧（必须保留）

- **不变量**：**上游把区域当构建期维度、运行期不可切换**（`region-and-editions.md` §2.4）；
  **Meka 必须在登录页提供运行期服务区切换**，因为不同区**暴露的模型能力不同**，用户要按
  可用模型选服务区。上游同步若把区域收敛回「只由安装包决定」——例如删掉
  `LoginRealmSelector`、把 `activeProductEdition` 退回只读构建常量、或把
  `getAuthState().edition` 的消费点改回 `CURRENT_CINDY_REGION`——即为**回归**，不得接纳。
- **配套不变量（同一设计）**：跨区既有会话一律可恢复 ——
  `apps/desktop/src/main/authRealmPolicy.ts:7-15` 恒返回 `true`，否则用户切区后另一区凭证
  被静默作废、被迫重新登录；它使 `authManager.ts:4814-4820` 与 `:5712-5717` 的跨区拒绝分支
  成为死代码，这是**有意**的，不是遗漏。
- **代码锚点**：`apps/desktop/src/renderer/components/login/LoginRealmSelector.tsx:5,8,33,41`（只呈现 `cn` / `global`，**不暴露内部 `dev`**）；`LoginPage.tsx:702-710`（`select-realm` 动作）；`authManager.ts:4937-4942`（`selectLoginRealm` 同时落 `pendingAuthRealm` 与 `activeProductEdition`）、`:4944-4979`（企业 SSO 发现**只改 realm、不改 edition**）、`:5219-5255`（确认/取消只回写发现结果与 pending realm）；`authRealmPolicy.ts:7-15`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/renderer/components/login/__tests__/LoginPage.regionPill.test.tsx src/main/__tests__/authRealmPolicy.test.ts src/main/__tests__/authLoginFlowReset.test.ts`（含 `点击另一区派发显式 select-realm 动作`、`requires confirmation only when enterprise discovery crosses the selected realm`、`canRestoreAuthSessionForMembership` 三条恒真断言）
- **覆盖缺口**：现有门禁以**源码形态断言**为主（实现与断言可被同时覆盖）；建议补一条行为级用例：驱动 `select-realm` 后断言 `activeProductEdition`、`pendingAuthRealm`、生效 `authApiBaseUrl` 三者同时变、而 `getBuildClientEndpoint('cdnBaseUrl')` 不变
- **文档落点**：`region-and-editions.md` §1.2（Meka 例外）+ 本节；**改这两处前不要按 §2.4 删掉选择器**
- **实机验证**：① 默认 Global 启动 → 登录页显式选 CN → 登录后得 **CN 模型目录**；
  ② 登录页选 Global 后走**企业 SSO 登录进 CN 组织** → 产品 edition **仍为 Global**（模型目录仍
  Global），只有认证/账号业务端点走 CN；③ 侧栏版本行在 dev 构建显示 `Global · <版本>`，
  正式 Global 构建只有版本号
- **历史回归**：本轮同步后 `UserInfoSection.tsx` 的源码形态断言因 Meka 保留「运行期
  edition 解构」而无法匹配单行 needle，断言被迫改为格式无关 —— 即这条分歧确实会让上游形态的
  断言失败，**不要据此把 Meka 改回构建期常量**

#### WL-5.7 历史 userData 目录**不按区域闸门**（上游新守卫被本仓红线取代）

- **不变量**：Meka 的 `legacyUserDataDirNames` 与 `legacyDialogueUserDataDirNames()` 是
  **与区域无关的同一组历史值**：`['xdmaker-meka','xdt-maker']`，cn / global / dev **都**只读
  扫描同一组来源。这是 WL-6.1 已登记的**兼容红线**（历史用户数据必须能被两个服务区的包接管），
  不是遗漏。
- **上游同期的新模型（本轮不得接纳）**：`a5467dc0c1` 起上游把两者按区域闸门 ——
  `legacyUserDataDirNamesByRegion = { cn: ['xdt-maker'], global: [], dev: [] }`、
  `legacyDialogueUserDataDirNamesByRegion` 同形，`allUserDataDirNames(region)` 取
  `legacyUserDataDirNamesByRegion[region]`，并新增守卫用例
  `codexLocalSessions.test.ts > does not implicitly adopt China-edition legacy state in the Global edition`
  （断言 Global 版**不**接管 `xdt-maker` 历史 Codex HOME）。
- **本仓处置**：**保留本仓行为**（`packages/maker-shared/src/brandIdentity.ts:161` 的平铺列表 +
  `:304-308` 的 `allUserDataDirNames`），因此该上游守卫在 Meka 侧不成立。已把该用例改为
  显式锁定本仓语义（用例名 `scans the same Meka legacy Codex HOME in the Global edition as in the CN edition`，
  文件 `apps/desktop/src/main/__tests__/codexLocalSessions.test.ts`），**不静默删除上游用例**，
  并在用例注释里写明与本仓红线的关系；差异登记见
  [`2026-10-08-origin-main-to-meka-main.md`](../migrations/2026-10-08-origin-main-to-meka-main.md) §5.2.4-D。
- **代码锚点**：`packages/maker-shared/src/brandIdentity.ts:161`（`legacyUserDataDirNames`）、
  `:304-308`（`allUserDataDirNames`，平铺且 `[0]` 为当前身份）、`:315-319`
  （`legacyDialogueUserDataDirNames`）；消费面 `apps/desktop/src/main/maker-host/codex-local-sessions.ts:1417-1423`
  （`legacyBrandedCodexHomes` 取 `.slice(1)`）
- **自动化门禁**：`pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/brandIdentity.test.ts`
  （两条锁死用例：「Cindy Meka 新身份与 XDMaker Meka 迁移锚保持分离」断言
  `legacyUserDataDirNames` 逐元素等于 `['xdmaker-meka','xdt-maker']`；「dialogue cwd 迁移在两服务区只读扫描
  Meka 历史目录」断言 `cn` 与 `global` 返回**同一个**列表）；
  `pnpm --filter desktop exec vitest run src/main/__tests__/codexLocalSessions.test.ts`
- **实机验证**：未实机；未验证原因见同步报告 §7（需要两个服务区的真实历史 userData 目录）
- **维护者裁决入口**：若产品决定采纳上游的区域闸门（Global 不再接管 `xdt-maker`），
  必须**同时**改 `brandIdentity.ts`、上面两条 `brandIdentity.test.ts` 用例、本 WL-5.7 与 WL-6.1，
  并把 `codexLocalSessions` 用例改回上游断言；**不允许只改测试**。

### WL-6 构建、更新链路与项目标识

**保护的不变量**：Cindy Meka 是**独立新应用**——安装身份、磁盘身份、协议身份、更新渠道
全部独立于上游 Cindy；上游同步不得把任何一项改回 `cindy` 系列。身份字面值的**单一事实源**
是 `packages/maker-shared/src/brandIdentity.ts`，脚本侧只能**镜像**（`.mjs` 无法 import TS）。

#### WL-6.1 身份字面值单点与镜像一致性

- **字面值（`brandIdentity.ts:137-172`，改动即兼容红线）**：
  `executableName: 'CindyMeka'`（cn/global 同、dev `'CindyMekaDev'`）；
  `appIdByRegion` cn/global `'com.xd.cindy.meka'`、dev `'com.xd.cindy.meka.dev'`；
  `primaryScheme: 'cindy-meka'`；`legacySchemes: ['xdmaker-meka','xdt-maker']`；
  `acceptedUnregisteredSchemes: ['cindy']`；`userDataDirName: 'CindyMeka'`；
  `legacyUserDataDirNames: ['xdmaker-meka','xdt-maker']`；`desktopDeviceIdPrefix: 'cindy-meka-'`；
  `cdnPrefix: 'cindy-meka'`；`updaterName: 'cindy-meka-updater'`；`dbFilePrefix: 'cindy-meka'`；
  `legacyDbFilePrefixes: ['xdt-maker']`；`fileAssociationProgIdByRegion` `'CindyMeka.CindyGhost'` / dev `'CindyMekaDev.CindyGhost'`
- **不变量**：`legacy*` 三组**只增不减**（老用户机器上的存量注册与文件可能永远带旧值）；
  `cn`/`global` 返回**同一** appId / userDataDirName / executableName（切区不改安装身份）；
  永久不随本配置变化的标识符（`xdtMaker.*` settings 键、`xdt-image://`、`.cshare`、
  localStorage 键）由各自模块维护，**不要从这里派生**
- **代码锚点**：`packages/maker-shared/src/brandIdentity.ts:137-172`、`:44-61`（`DEFAULT_CINDY_REGION='global'` 与 `resolveCindyRegion` 非法值抛错）；消费方 `apps/desktop/forge.config.ts:48,1340-1342,1383`、`apps/desktop/src/main/devKeychainName.ts:191`、`apps/desktop/src/main/legacyUserDataMigration.ts:972-973`、`apps/desktop/src/main/localDb/dialogueWorkdirSelfHeal.ts:67-70`
- **自动化门禁**：`pnpm test:runner` 内的 `scripts/__tests__/brand-identity-sync.test.mjs`（逐个比对 `.mjs` 镜像：`ci/lib.mjs`、`smoke-packaged.mjs`、`restart-desktop-remote.mjs`、desktop dev userData 区域表、`package.json` productName）与 `scripts/__tests__/meka-release-identity.test.mjs`
- **实机验证**：`pnpm restart:desktop:remote` 起的是 `CindyMekaDev` 身份、userData 落在
  `CindyMeka-dev2-*`；打包后产物名为 `CindyMeka`（见 WL-6.3）
- **历史回归**：本轮同步在 main 侧身份/edition 上出过 35 个 typecheck 断链（`PRODUCT_EDITION_KEY`、重复 `BRAND_IDENTITY` 等，[`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §4.2）
- **第三轮同步（2026-09-24）新增同类回归与收口**：上游本轮新增/大改的子系统在 `meka/main` 上**零适配**，
  因而把上游身份字面量当唯一合法值（**测试也写死上游名，自洽通过 ⇒ 只有语义验收能拦**）。已修四处：
  `cindy-make/versionStartup.ts`（身份白名单 + marker 词表 + 默认名，**不修则个人版版本启动/重启整体失效**）、
  `cindy-make/__tests__/personalBuild.test.ts`（上游用例写死 `Cindy-*`/`Cindy.app`）、
  `main/linuxInstallation.ts`（`basename(exe) !== 'Cindy'` ⇒ 用户级安装识别永不命中；**该行 merge-base 已存在，属存量**）、
  `main/index.ts`（钥匙串处置文案指示写上游名）。四处统一为「**从 `brandExecutableName()` 正本派生 +
  上游名仅 legacy 只读闭集**」，并各自补了反例断言与回归守卫实证。逐条见
  [`2026-09-24-origin-main-to-meka-main.md`](../migrations/2026-09-24-origin-main-to-meka-main.md) §6.17。
  **已知未修（存量，用户裁决只登记）**：Linux 用户级安装链路身份不一致——`forge-linux.ts:14` 的 build-info
  executable 仍写死 `Cindy`/`CindyDev`，`resources/linux/install-user.sh:69/:104/:110` 与
  `install-omarchy.sh:61/:69/:194` 要求 `$payload/Cindy`，而打包产物是 `CindyMeka`
  ⇒ **Linux 用户级安装会以 `Incomplete application.` / `Unexpected executable identity.` 失败**。
  `brand-identity-sync` 的镜像断言**未覆盖** `forge-linux.ts` 与这两个脚本，故门禁不报。修复方向见报告 §6.17。

#### WL-6.2 深链：注册主 scheme 与历史 scheme，只解析不注册 `cindy://`

- **不变量**：向 OS 注册 `cindy-meka` **与**两个历史 scheme（老链接仍能唤起新应用）；
  `cindy://` **只解析不注册**——不能抢占同机上游 Cindy 的系统协议所有权
- **代码锚点**：`apps/desktop/src/main/deepLink.ts:27,38,538-554`（packaged 直接 `setAsDefaultProtocolClient(scheme)`，dev 带 execPath 与脚本路径）；`apps/desktop/forge.config.ts:1342`（`allDeepLinkSchemes()` → `x-scheme-handler/*` mimeType 注册）
- **自动化门禁**：`apps/desktop/src/main/__tests__/deepLink.test.ts`；scheme 字面值由 `brand-identity-sync` 与 `brandIdentity.test.ts` 覆盖
- **实机验证**：打包后检查 OS 注册表/`.desktop` 只含 Meka scheme；用 `cindy-meka://` 链接可唤起；
  用 `cindy://` 链接应被**解析**但不构建出注册项

#### WL-6.3 打包产物名与更新器身份

- **不变量**：产物基名 `cindy-meka-<version>`（versionless 为 `cindy-meka-unversioned`）、
  build-info `product = 'cindy-meka-desktop'`；更新器源 bin 名保持 `cindy-updater`（Cargo 产物名）
  但**打包落点**是 `cindy-meka-updater`；ZIP 命名保持 Meka 既有形态（Windows 无 arch 后缀、
  macOS 带 arch 后缀），**不得**重新引入 `-hotfix.zip`
- **代码锚点**：`apps/desktop/scripts/ci/package-lib.mjs`（`artifactBaseName` / `buildBuildInfo`）、`apps/desktop/scripts/ci/lib.mjs`（`PACKAGED_APP_NAME = 'CindyMeka'`）、`apps/desktop/scripts/smoke-packaged.mjs`、`apps/desktop/forge.config.ts`（`cindy-updater.exe` → `resources/${UPDATER_EXE}`）、`apps/desktop/scripts/package-desktop.mjs`（ZIP 命名）
- **自动化门禁**：`scripts/__tests__/meka-release-identity.test.mjs` 的前两条用例（`artifactBaseName` / `buildBuildInfo` / 五个镜像字面量）；`scripts/__tests__/meka-release-flow.test.mjs`（发布顺序、canary manifest、RustFS 前缀与 bucket、HTTPS-only 根、版本不可降级）
- **实机验证**：跑一次 `pnpm release:package`（或读 build-info）确认产物名与 `product` 字段；
  **注意**：真实发布与签名属外部写入操作，需用户明确授权
- **交叉引用（2026-09-23 第三轮同步裁决，方案 A）**：Windows 热更的
  `apps/desktop/cindy-updater/src-tauri/src/installer.rs` 已**完整接纳上游 `5b10e9babc` 对 #4502 的回退**
  （安装目录身份钉扎、`.updating` 独占锁、High-IL staging ACL 等全部随上游删除），只投影回两项自包含
  Meka 能力。**这不是静默回归**；裁决理由、逐项清单与实测行数见 **§8.11**，同批落点还有
  [`cindy-updater.md`](cindy-updater.md) 与
  [`../migrations/2026-09-24-origin-main-to-meka-main.md`](../migrations/2026-09-24-origin-main-to-meka-main.md) UP-05。
  本条的产物名 / 更新器落点不变量**不受该回退影响**

#### WL-6.4 签名：Windows 旧 Meka 签名服务、macOS 既有 Meka 证书

- **不变量**：Windows 走既有 Meka 签名服务且**不把 `NPKG_TOKEN` 泄漏进命令行**
  （token 经环境变量传给 `sign.py`，不得出现在 argv）；macOS 接受既有 Meka 证书、
  **不强制** notarization 凭证（`self-signed` + `timestamp: false`）
- **代码锚点**：`apps/desktop/forge.config.ts:97-111` 一带（`process.env.NPKG_TOKEN?.trim()`、`python "${signScript}" {file}`）、`apps/desktop/scripts/package-desktop.mjs`（`delete forgeEnv.NPKG_TOKEN`；`requestedSigningMode === 'self-signed'`）、`apps/desktop/scripts/sign.py`（`os.environ.get("NPKG_TOKEN")`，不读 `sys.argv[2]`）
- **自动化门禁**：`scripts/__tests__/meka-release-identity.test.mjs` 的后两条用例
- **实机验证**：需真实签名服务/证书与发布授权，**不在沙箱内做**；未验证时必须标注

#### WL-6.5 更新通道的 Meka 渠道身份

- **先分清哪些不是 Meka 分歧**：`canary > beta > release` 的优先级、`Beta 测试渠道` 设置卡片、
  `updateChannelStore` / `updateChannelCapability` 与上游**逐字节相同**，按上游处理即可（见 §7）。
  本项只保护**渠道身份与根地址**这层 Meka 专属差异。
- **不变量**：更新器产物名是 `cindy-meka-updater`（**不是** `xdt-updater`，也不复用上游名）；
  发布根是 Meka 的 RustFS 前缀与专用 bucket；所有发布根**必须 HTTPS**；
  CN 与 Global 靠**不同 bucket** 区分而**不是**路径前缀；canary manifest 必须记录每个
  已发布的 runtime 资产（`claudeCode` / `codex` 单文件 / `codexPackage` 目录分发 / `ripgrep`
  / `pi` 目录分发 五段齐全——`codexPackage` 是 ≥0.0.21 桌面端启动消费的段，漏发即「环境初始化
  失败」；`pi` 是 Pi agent 的**唯一** runtime 来源（安装包不内置、客户端无本地回退），漏发即
  packaged 包里 Pi agent 不存在、只在 pi 路由上默认开启的模型集体消失）；
  发布顺序 SemVer 感知且**拒绝稳定版降级**
- **代码锚点**：`packages/maker-shared/src/brandIdentity.ts:113-121`（`cdnPrefix` / `updaterName` 与「两区共用前缀、靠 bucket 区分」的注释）；`apps/desktop/forge.config.ts`（`resources/${UPDATER_EXE}`）；`apps/desktop/scripts/publish-desktop.mjs`（`collectPinnedDirDistAssets` / `publishDirDistAssets` / `buildCanaryManifest` 接线）；`apps/desktop/scripts/ci/runtime-release.mjs`（`DIR_DIST_RUNTIME_DEFINITIONS` / `RELEASE_RUNTIME_DEFINITIONS` / `PI_DIR_DIST_DEFINITION`——pi 由 pin 下载后**重打包**，不是原样转发）；`tools/shared/dir-dist-archive.mjs`（重打包的确定性来源）；`apps/desktop/scripts/reset-canary-desktop.mjs`（`allowMissing: ['ripgrep','codexPackage','pi']`）
- **持久化 / 配置 key**：`userData/update-channel-settings.json`（设备级）、`userData/canary-flag.json`（账号级）
- **自动化门禁**：`pnpm test:runner` 内 `scripts/__tests__/meka-release-flow.test.mjs`（`Cindy Meka release roots are HTTPS-only`、`RustFS object keys stay inside the Cindy Meka prefix`、`dedicated cindy-meka bucket may publish at bucket root without a duplicate prefix`、`release ordering is SemVer-aware and refuses stable downgrade`、`published endpoint manifest keeps CN services but does not inherit Cindy updates`、`canary manifest records every published runtime asset`——该用例同时断言缺 `codexPackage` 与缺 `pi` 必须报错）、`scripts/__tests__/codex-package-cdn-release.test.mjs`（目录分发段的 pin 锚定、上传校验与不可覆盖）与 `scripts/__tests__/pi-cdn-release.test.mjs`（pi 段的 pin 锚定、重打包布局/主题补齐/字节确定性、`pinned-sha256` 元数据、幂等复用与拒绝覆盖）
- **实机验证**：打包后确认更新器落点名为 `cindy-meka-updater`；更新检查请求打到 Meka 渠道根
  而非上游 `cindy` 根；装包启动后日志出现 `pi agent enabled { binaryPath: ... }`（不是
  `pi runtime not ready: asset_missing`），且 `maker:get-capabilities` 回报三个 agent（含 `pi`）
- **历史回归**：`canaryFlagStore.clear()` 必须留在 passive 实例守卫之后（`authPassiveSharedInstance` 用例）
- **2026-09-25 第四轮上游同步新增面：Agent 侧「检查应用更新」入口**。本轮上游引入了给 Agent 用的
  `check_app_update` 工具（`packages/lizi-mcps/src/xdt-helper/app_update.ts` → Host
  `apps/desktop/src/main/mcp-integrations/mcp-providers.ts:418` →
  `apps/desktop/src/main/updateService.ts` 的 `checkAppUpdateForAgent()` /
  `agentUpdateApplyBlockReason()`），即更新检查多了**第二条调用链**。登记要求：
  ① 它必须复用与本项同源的结论码真值（**不得**自造「已经是最新」）；
  ② 其中的 macOS 引导文案必须走 `BRAND_NAME`（Meka 展示名），**不得**写死上游 `Cindy`；
  ③ Linux 的 `installation.region !== CURRENT_CINDY_REGION` 是**构建期 build-region 门**，
     与「区域运行期可选」不冲突。
  规则正文见 [`cindy-updater.md`](cindy-updater.md) 的「Agent 侧的『检查应用更新』入口」一节。
  **验证现状**：随交付门禁跑 `updateService.test.ts` 与 lizi-mcps 相关套件；**未做真机更新验收**（需真实签名与发布渠道）。

**第六轮（2026-10-16）复核登记**：上游把 Agent 侧更新实现抽成 `apps/desktop/src/main/agent-app-update/**`
（`agentAppUpdateService.ts` / `callerAuthority.ts` / `restartRecords.ts` / `constants.ts`），工具从单个
`check_app_update` 扩成**三个**（`check_app_update` / `install_app_update` / `set_app_auto_update`），
Host 接线锚点由 `mcp-providers.ts:418` 漂移到 `:47`（导入）+ `:513`（`appUpdate:` 接线）。
本条 ② 的品牌要求**本轮已扩写到整条链路的主进程可见文案**：`agentAppUpdateService.ts:170/:414/:462` 与
`updateService.ts:2726/:2734/:2774` 六处上游新写死的 `Cindy` 已改为 `${BRAND_NAME}`（`:2594` 的 macOS
引导是原有正面先例）。规则正文已同步扩写，见 [`cindy-updater.md`](cindy-updater.md) 的
「Agent 侧的『检查应用更新』入口」。**真机更新验收本轮仍未执行**（同上原因）。

#### WL-6.6 旧身份只读迁移与 legacy 前缀扫描

- **不变量**：首次登录从旧 `xdmaker-meka` 目录**只读**导入（**不写回、不删除**旧目录）；
  `xdt-maker` 更早期身份继续被 orphan reaper / Codex HOME 接管 / owner namespace 逻辑识别
- **代码锚点**：`apps/desktop/src/main/legacyUserDataMigration.ts:972-973`（`legacyUserDataDirNames` / `legacyDbPrefixes`）；`apps/desktop/src/main/localDb/dialogueWorkdirSelfHeal.ts:67-70,205`；`apps/desktop/src/main/bootstrap-electron.ts:8634`
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/__tests__/legacyUserDataMigration.test.ts src/main/localDb/__tests__/dialogueWorkdirSelfHeal.test.ts`
- **实机验证**：`pnpm demo:legacy-migration` 走一遍只读迁移演示；真实升级验证见 §8.2 第 4 条，
  且该验证的预期行为取决于 §8.2 第 2 条（迁移门跟构建区还是跟运行期 edition）的裁决

#### WL-6.7 应用 icon 与打包资源

- **不变量**：应用 icon 走 Meka 自己的资源目录，不随上游品牌资源被替换
- **代码锚点**：`apps/desktop/resources/icon.png`、`icon.ico`、`icon.icns`；`apps/desktop/forge.config.ts:786,1340`（`icon: path.join(__dirname, 'resources', 'icon.png')`）
- **自动化门禁**：**无自动化覆盖**（`forgeMekaResources` 覆盖的是随包 Meka 资源树，不是应用 icon）
- **实机验证**：打包后看 exe/dmg/窗口/托盘图标为 Meka 图标；`resources/icon.*` 三个文件都存在且非空

### WL-8 Meka 技能链与技能市场

**保护的不变量**：Meka 技能有**独立 provenance 与分发渠道**，不被上游 Cindy 技能市场动作
命中；技能安装来源记录为 `channel: 'meka'`；项目角色技能快照按 Meka 语义生成。

**代码锚点**
- `apps/desktop/src/main/meka-skills/service.ts:76,202`（只认 `channel === 'meka'`）
- `apps/desktop/src/main/skillhub/installService.ts:120`、`skillhub/registry/types.ts:45`
- `apps/desktop/src/main/meka-projects/skillSnapshot.ts:305`
- `apps/desktop/src/shared/mekaSkillMarket.ts`
- `apps/desktop/src/renderer/features/skillhub/lib/mekaSkillMarketViewModel.ts`
- `apps/desktop/src/renderer/features/cc-agent/lib/collaborationEligibility.ts:20,41`

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/main/meka-skills src/main/skillhub src/main/meka-projects`
- `pnpm --filter desktop exec vitest run src/renderer/features/skillhub`

**实机验证**：技能页可见 Meka 技能来源标识与计数；从 MCPRouter 技能市场分发一个技能后，
安装记录归属 Meka 渠道而非 Cindy 渠道；Cindy 侧市场动作不改变 Meka 技能状态。

**历史回归**：合并丢过 4 条 Meka SkillHub i18n key 与 23 条 zh-TW 条目（见
[`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md)）。

> **2026-09-29 澄清（本项不变量不变，只澄清一处易混点）**：本批把随包 `resources/meka/skills/**`
> 从 10 个减到 1 个（见 WL-11.17 第 1b 条与 §8.12），那只影响**内置 catalog 的规模**；
> 本项的 **Meka 技能 provenance / 渠道账本 / 市场分发**机制与全部锚点**逐条实测仍在**，
> 因此**本项不退役**。（此前某次规划曾把 WL-8 列为待退役，理由不成立，见 §8.12 第 2 条。）

### WL-9 Meka 插件链（市场渠道 + 开发目录模式）

**保护的不变量**
1. 插件市场按 **surface / channel** 分叉：Meka 面板用自己的 endpoint 与凭证，Meka 渠道
   有**独立账本**；`ignoredRoundStorageKey` 的**旧键形态必须保持**
   （`cindy.pluginUpdates.ignoredRound.<mode>.<owner>`），否则老用户「忽略本轮」被换键丢弃。
2. 「从目录加载（开发模式）」整条链路可用，且派生包的 `ghost.json` 是**作者格式**、
   只改身份字段（`id` + 派生 `command`）。
3. 开发副本占用 `meka-dev-*` 派生 runtime ID，不占正式插件 ID，也不改变正式安装状态。
4. `.cindy` 文件关联与安装渠道归 Meka（`channel: 'meka'`）。
5. 打包弹窗的版本口径是**源码打包结果**（`upload-info.version`），并标出与运行中开发副本的
   版本差异；上传前按**语义化版本**与线上已发布版本判三态（更高 = 更新并二次确认／相同 =
   只同步权限／**更低 = 禁止上传**，按钮 disabled 且文案说明必须提升版本号）。Main 的
   `uploadMekaPlugin` 在回退版本时**不发请求**、直接抛 `MEKA_ROUTER_VERSION_NOT_NEWER`；
   服务端 409 `already published` 映射成 `MEKA_ROUTER_VERSION_ALREADY_PUBLISHED`，message
   只含 HTTP 状态码与 `error` 文本，不带响应体 JSON。读取 MCPRouter 发布信息的失败按固定码
   分类（未配置／session 过期／接口不支持／网络不可达／回包非法），**本地打包在任何失败下仍
   可用**。开发副本的源码版本与运行版本
   不一致时，卡片**只**显示“尚未同步”这条信息（**没有手动同步按钮**，本地 dev 与线上插件
   本来就分开）；同步只由 watcher 自动完成，成功后由 `meka-dev-plugins:changed` 刷新，不加轮询。
   同步失败时状态行标“同步失败”，并把 `MekaDevPluginItem.error` 原样显示（两行小字 + `title`
   全文），失败原因必须可见。
   **唯一例外：同步被“更新新增权限”挡住（2026-11-30 用户裁决）**。这种状态下 watcher 永远
   不可能自行成功，所以卡片把它与普通失败分开（`errorCode === 'CONSENT_REQUIRED'` →
   “待确认新增权限”，不再显示“同步失败”），并给两个出口：一次性的「同步」
   （`meka-dev-plugins:sync` → `syncNow`，授权 `prompt`，确认框逐项列出新增权限；取消返回
   `MUTATION_CANCELLED`、旧版本继续跑）与「以后自动」（`meka-dev-plugins:set-auto-accept`
   给单条登记写 `autoAcceptPermissionChanges`，之后 watcher 用 `pre-authorized` 授权落位，
   仍绑定事实与包摘要）。普通版本漂移仍然只是信息，不得借这条给回通用手动同步入口。
6. Meka 渠道必须上报**真实客户端版本**（`x-cindy-version`）；恒发 `0.0.0` 时协议的
   versionless 判据会让它在 Meka 版本空间里的兼容门**整体失效**（正式 `0.0.x` 包也会被
   当成 dev 占位）。版本兼容下限只在 Meka 自己的版本空间里表达，不借用上游渠道的读取器。
   **边界**：源码仓 / 版本无关打包按设计就是 `0.0.0` 占位（`isVersionlessAppVersion`），
   此时两个渠道都发 `0.0.0` 是预期行为；本条要保证的是发布包（已写入真实版本）不再
   「恒发 `0.0.0`」。
7. **dev 目录内容更新必须让旧运行代次退役**：内容指纹变化触发的同步更新成功后，
   `GhostRuntime`／Node broker／Agent slot 必须按**物理实例键**（`_root__meka-dev-*`，
   即 `installedGhostStoragePart`）停止，不能用逻辑 runtimeId；派发工具调用前还要按当前
   安装记录核对沙箱代次（`GhostRuntime.isCurrentInstall`）。否则更新提交后旧沙箱会以旧
   receipt 分区继续服务活跃会话，`/kv`、`/secrets`、`/oauth`、`/connections` 被
   `cindy-ghost://` 目标守卫持续 403，只能重启 Cindy（2026-11-18 用户实测：会话中改源码
   后 `/kv` 返回 `HTTP 403`、工具调用 `STATE_UNAVAILABLE`）。更新后第一次调用允许因旧
   代次被收成 `GHOST_ASLEEP` 而重试一次；换账号、换实例、卸载或旧 receipt 仍必须 403。
   **同一更新路径还必须与市场/本地包更新同口径（2026-11-19 审查补齐）**：
   `await stopPluginAppInstance(instanceKey)`、`await getGhostNodeRuntimeBroker().stopAndWait(instanceKey)`、
   清理 `GhostAgentSlot` 与 `GhostErrandSlot`、并在 `stop` 之前
   `getGhostBrowserExtensionSlot().prepareUpdate(instanceKey)`（`finally` 释放，失败路径也释放）。
   只 `runtime.stop` + 非 await 的 broker `stop` 会让 Windows 上旧 utilityProcess 仍占用入口
   文件，且浏览器扩展槽长期停在 updating。

**代码锚点**
- `apps/desktop/src/main/cindy-brain/mekaDevPlugins.ts`（派生包、注册表、watcher、打包、
  `sourceVersion` / `installedVersion`、`syncNow`、`autoAcceptPermissionChanges`）
- `apps/desktop/src/main/cindy-brain/index.ts` 的 `meka-dev-plugins:*` IPC（含
  `sync` / `set-auto-accept` 两个**只为权限确认挡住的状态**存在的 channel；
  行号随重构漂移，以符号名为准）
- `apps/desktop/src/main/cindy-brain/ghostInstallConsent.ts` 的 `pre-authorized` 策略
  （目录级预授权；仍走 `ghostInstallConsentKey` 绑定与落位前复核）
- `apps/desktop/src/main/meka-settings/mekaRouterFailure.ts`（MCPRouter 失败分类 +
  可公开补充信息；错误码集中在 `apps/desktop/src/shared/ipc-errors.ts` 的
  `MEKA_ROUTER_ERROR_CODES`）
- `apps/desktop/src/renderer/features/plugin/MekaDevPluginPackageDialog.tsx`
  （源码版本口径、按原因引导与重试、本地打包始终可用）
- `apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx`（开发卡版本漂移提示与
  同步失败原因；卡片布局沿用既有样式，不新增等高/拉伸规则）
- `apps/desktop/src/main/plugin-market/registerIpc.ts:314,326`（channel 校验）
- `apps/desktop/src/main/plugin-market/clientIdentity.ts`（插件分发身份的**唯一**解析入口：
  `resolvePluginClientIdentity` / `readPluginClientIdentity` / `pluginClientVersionReader`；
  `app.getVersion()` 在本模块之外不再被任何渠道读取）
- `apps/desktop/src/main/plugin-market/registerIpc.ts` 的 `mekaService()`（构造点传
  `pluginClientVersionReader('meka')`；行号随重构漂移，以符号名为准）与 `apps/desktop/src/main/plugin-market/service.ts:649`
  （上游渠道 `new PluginMarketApi(undefined, pluginClientVersionReader('cindy'))`）同构——
  两个渠道各取自己 edition 的身份，不再各写一份 getter
- `apps/desktop/src/main/plugin-market/api.ts:198-211`（`MekaPluginMarketApi` 的版本读取器是
  **必填**构造参数，见 `:210-211` 的构造签名与 `super(mekaFetcher, identityVersionReader)`；
  "漏传 ⇒ 落到默认 `0.0.0`"这条路径已在结构上不存在；`isConfigured()` 仍覆写为
  `mekaConfigured()`，与版本读取器无关）
- `packages/plugin-protocol/src/manifest.ts:1087-1089,1131`（`0.0.0` = versionless 的协议
  判据，跨端协议只读引用，不在本仓修改）
- `apps/desktop/src/main/updateService.ts:1435`、`apps/desktop/scripts/ci/package-lib.mjs:14`
  （`0.0.0` 是本仓「版本无关构建」的占位哨兵，不是真实版本）
- `apps/desktop/src/renderer/features/plugin/lib/pluginMarketSurface.ts:7,19`
- `apps/desktop/src/renderer/features/plugin/lib/updateAllModel.ts:95-100`
- `apps/desktop/src/main/plugin-market/mekaDownloadPolicy.ts`
- `apps/desktop/src/main/cindy-brain/openFileInstall.ts:29`

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts`
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/mekaDevUpdateLifecycle.test.ts`
  （抽取并**执行生产** `updateDevelopmentPackage`：dev 内容更新后按物理实例键停旧代次、
  `await stopPluginAppInstance` / Node broker `stopAndWait`、清理 Agent/errand 槽、暂停并释放
  浏览器扩展槽（失败路径也释放），下一笔调用重绑新 receipt；`/kv` 用**生产**
  `setGhostKvStore` 回调（`captureTarget` / `isTargetCurrent`）与生产
  `createGhostProtocolTargetGuard` 驱动真实 `handleGhostKvRequest`：旧代次 GET/PUT 403、
  新 receipt 200/204，换账号/换实例/卸载仍 403）
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/ghostProtocolTargetLookup.test.ts`
  （端点目标语义的既有回归：卸载、换账号、换实例后旧目标一律失效；本项不重复声称覆盖它）
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/pipeDispatcher.test.ts`
  （沙箱报 `running` 但代次落后于当前安装记录时，派发前先重启新代次并等就绪再派发）
- `pnpm --filter desktop exec vitest run src/main/meka-settings/__tests__/routerService.test.ts`
  （MCPRouter 读取失败映射到各自的 `MEKA_ROUTER_*` 码，且补充信息不含凭证/响应体；
  回退版本在**上传请求之前**被 `MEKA_ROUTER_VERSION_NOT_NEWER` 拒绝；409
  `already published` 映射成 `MEKA_ROUTER_VERSION_ALREADY_PUBLISHED` 且 message 不含响应体 JSON）
- `pnpm --filter desktop exec vitest run src/renderer/features/plugin/__tests__/MekaDevPluginPackageDialog.test.tsx`
  （失败原因分类渲染、重试、本地打包仍可用、上传版本与运行版本对照；版本三态：更高可上传／
  相等只同步权限／更低禁用上传并给出可操作文案）
- `pnpm --filter desktop exec vitest run src/renderer/features/plugin`
- `pnpm --filter desktop exec vitest run src/main/plugin-market`
- `pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/api.test.ts`
  （Meka 渠道的 `x-cindy-version` 为读取器给的真实版本且不是 `0.0.0`；同一轮里 Cindy 渠道
  仍由自己的读取器决定版本头；Meka `isConfigured()` 仍只认 MCPRouter 绑定）
- `pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/ipcErrorBoundary.test.ts`
  （源码级守卫：`mekaService()` 构造点必须显式传版本，防「退回无参构造」的静默回归）
- `pnpm --filter desktop exec vitest run src/shared/__tests__/ghost.test.ts src/main/cindy-brain/__tests__/forge.test.ts`

**实机验证**：Meka 插件页登记一个真实源码目录 → 卡片出现且带 `DEV` 角标 → 使用面板/使用
可用 → 自动同步（改源码）生效 → 「打包」产出作者身份的 `.cindy` → 移除后正式插件不受影响。
另需确认：关掉应用后把源码 `ghost.json` 版本改高、重开页面 → 卡片出现「源码 X，运行中 Y，
尚未同步」，**卡片上没有任何同步按钮**；重开应用（或改源码触发 watcher）后自动同步，提示
消失且运行版本变成 X。同步失败时状态行出现「开发模式 · 同步失败」并显示具体原因（`title`
里是全文）；打包弹窗显示的是源码版本（不是运行版本），MCPRouter 未配置/断网/登录过期/
接口不支持时分别给出对应引导与「重试」，且「打包到本地」始终可点。同一栅格里的开发卡与
普通插件卡沿用既有布局，不做等高/拉伸改动。Meka 市场与 Cindy 市场的列表/凭证/忽略本轮互不串台；
Meka 渠道请求头 `x-cindy-version` 是当前客户端真实版本（抓包或服务端日志确认，不是 `0.0.0`）。
另需确认**会话进行中**修改开发插件源码：同步成功后第一次工具调用允许出现一次
`GHOST_ASLEEP` 并要求重试，重试后工具与 `/kv` 读写正常，**不需要重启 Cindy**，面板内容
也按 content revision 事件刷新；若仍出现持续 403，说明旧运行代次没有被退役。
**同口径补充（2026-11-19）**：Windows 上同步更新时不得出现入口文件被占用的 `EPERM`
（说明没有 `await stopPluginAppInstance` / `stopAndWait`）；更新进行中浏览器扩展槽
`getPageControlUnavailableReason()` 只应短暂返回 `plugin-updating`，更新结束（成功或失败）
后必须恢复，不得长期停在 updating；更新失败时旧版本应恢复 resident 而不是停着不动。

**本轮同步对 WL-9 四类契约的复核（2026-09-23 第三轮同步，逐条实查）**：
1. **批准状态 schema 未动**：`RECEIPT_SCHEMA_VERSION` 仍为 **2**（上游本轮未改）；
2. **内容指纹格式未动**：`cindy-ghost-content-v2` 未被改写；
3. **安装布局 / 包格式未动**：尺寸常量数值不变；
4. **`validateGhostManifest` 只被放宽**：本轮删掉了「未知字段 / 未知能力类目即拒装」这条口径
   （`apps/desktop/src/shared/ghost.ts:3803` 起的 `validateGhostManifest`；`panel.systemButtons`
   的「只认白名单键，未知键即拒」分支被移除，未知键改由 `unknownDeclarationFields` 保留为声明数据）。
   实测 `git diff 0f65d9823 origin/main -- apps/desktop/src/shared/ghost.ts`：**删除 13 处 `ok: false`
   拒绝点、新增 0 处** ⇒ net 放宽，不存在「老包被新判据拒装」的兼容风险。
   按 `plugin-security-and-authoring.md` 的存量兼容红线，这是**允许**方向；但**放宽即为插件基座改动**，
   仍需白名单放行门（需 Approve）。
5. **上游 `b8b90eb536`（`feat(plugins): add remote authorization and private setup cards (#4813)`）
   新增了插件基座新面**：remote 私有 setup 卡 / 设备码 / 私有连接提交 —— 落点为
   `apps/desktop/src/main/plugin-oauth/*`（`deviceCard.ts`、`deviceCodeSessions.ts`、
   `deviceCodeClipboard.ts`、`authorizationAdapters.ts` 等）、
   `cindy-brain/ghostSetupConnectionExecutor.ts`（`executeGhostSetupConnectionSubmission`）与
   `cindy-brain/index.ts:5301` 的 `bindGhostSetupConnectionAction`（注入点 `maker-ipc/register.ts:2655`
   的 `bindConnection`）、以及 `GhostNodeRuntimeBroker` 的新回调。
   它属**插件基座新面**（不是 Meka 能力，也不与 Meka 渠道冲突），按 §7 走「上游共有能力」，
   但**仍须走白名单放行门（需 Approve）**后才能合并——登记在案以免被当成「纯上游技术改动」豁免。

**历史回归**
- 开发目录 `EXDEV`（跨卷）与 workdir 安全门（见 `xdmaker-meka-to-cindy.md` §开发目录相关）。
- 重启后旧快照重复启动服务器（同上，§6.30）。
- 本轮同步：派生包写成归一化清单导致「从目录加载」整条不可用（
  [`2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §4.7）。

### WL-10 模型可见性与模型目录

**保护的不变量**：Meka 存量用户升级后**仍能看到合并前的可见模型集合**；显式 override
永远最高优先；「恢复默认」路线继续跟随目录；桌面 / IM / 远端模型列表使用**同一套有效开关**
（override 表或初始化清单变化必须重新镜像给 main，两端不得出现不同口径）。

**代码锚点**
- `apps/desktop/src/renderer/state/modelVisibilityPrefs.ts`（`isModelEnabled` =
  `显式 override ?? 当前目录 defaultEnabled`；`MEKA_UPGRADE_SEED_KEY_PREFIX` 一次性补种
  留痕 + `mirrorToMain`）
- `packages/model-providers/src/sections.ts`（`isModelVisible(override, defaultEnabled)` ——
  两侧共用的**唯一**可见性决策纯函数）
- `apps/desktop/src/main/localDb/modelDefaultsProfile.ts`（`profileOrigin` 定性）
- `apps/desktop/src/main/maker-host/model-visibility-mirror.ts`（非 strict 策略：未知路线
  `getModelVisibilityOverride` 返回 `undefined` ⇒ main 侧跟随目录；仅本地 override 表无法
  解析时渲染进程才请求 `fallback: false` 失败关闭）
- `apps/desktop/src/renderer/components/settings/UnifiedModelList.tsx`（行渲染只看准入轴）
- `apps/desktop/src/renderer/components/new-chat/ModelSelector.tsx`
- `packages/model-providers/src/unifiedSelection.ts`、`packages/model-providers/src/modelList.ts`

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/renderer/__tests__/modelVisibilityPrefs.test.ts`
- `pnpm --filter desktop exec vitest run src/renderer/__tests__/unifiedModelList.test.ts src/renderer/__tests__/unifiedModelPanelRendering.test.ts`

**实机验证**：用**合并前的既有 profile** 启动 → 新建任务草稿的模型选择器**非空**且与
设置页开关一致 → IM `/model` 卡片列出的模型与应用内一致（含目录后来新增的默认开模型）→
手动关掉一个模型后重启仍保持关闭。

**最终有效语义（2026-09-18 同步，用户裁决 A = 接纳上游）**
- 可见性恒为 `显式 override ?? 当前目录 defaultEnabled`；初始化清单 `defaults`
  **不再参与可见性判定**，目录后来新增的默认开模型会直接显示。**登记：这是接纳上游本轮语义
  的结果**，也**取代了本条此前的「补种后新增模型不自动开启」表述** —— 该表述已过时。
- 为什么这不违反上面的不变量：Meka 在上一轮同步**之前**的原生口径就是
  `override ?? isModelVisible(undefined, model.defaultEnabled)`，与上游本轮语义**逐字相同**
  （可复核的历史证据：`git show 053b000be7^:apps/desktop/src/renderer/state/modelVisibilityPrefs.ts`
  与 `git show bb3f71d084:apps/desktop/src/renderer/state/modelVisibilityPrefs.ts` 的
  `isModelEnabled` 都只有一句 `return isModelVisible(load()[keyOf(...)], model.defaultEnabled);`
  —— 即「override ?? 目录 `defaultEnabled`」，本轮 `0f65d98231` 只是把同一函数拆成提前
  return 的等价写法）。
  所以「存量 Meka 用户升级后仍能看到合并前的可见集合」由**上游原生满足**；上一轮的补种
  本来就是为这套语义当时缺失而打的补丁，而不是 Meka 需要长期固化的产品分歧。
- Meka 一次性补种**仍然保留**（`MEKA_UPGRADE_SEED_KEY_PREFIX` +
  `profilePrecedesVisibilityInitialization` + `needsMekaSeed`）：对「**这份配置从来没写过
  初始化记录**」（判据 `stored === null`）的既有配置写一次性标记，并把升级那一刻的目录基线
  冻结进 `initialization.defaults`，随后重新镜像整表。它的定位是**基线留痕 + 已初始化判定输入**
  （记录该配置升级时看到过什么、供诊断与采纳合并），**不决定可见性**，也不覆盖显式 override。
  > **命中条件已收窄（2026-09-24 第三轮同步）**：原判据还把「**已经存在但 `defaults` 为空的
  > 记录**」算作命中，于是补种会把外部写下的 `eligibleForDefaults: false` 提升为 `true`，
  > 被上游本轮新增的 `modelVisibilityPrefs.test.ts`「外部修好损坏 initialization 后，同一生命周期内
  > 重新加载可恢复目录」拦截。现在**已有记录一律权威、不被补种改写**；「无记录」这一支逐字不变。
  > 安全性依据：可见性恒为 `override ?? defaultEnabled`、**不读 `defaults`**（见下条），
  > 故该支补种无承重作用，上一轮 P0 形态不回归。详见
  > `docs/migrations/2026-09-24-origin-main-to-meka-main.md` §6.16 第 3 条。
- 镜像与「恢复默认」都**不读** `defaults`：`mirrorToMain` 推的是
  `effectiveMap(map) => ({ ...map })`（**override 表**）加上**不含 `fallback: false`** 的策略，
  main 侧对未知 key 返回 `undefined` ⇒ 由共享 `isModelVisible` 回落目录 —— 这才是
  IM `/model` 不为空的机制。若把 `defaults` 塞进快照或请求 `fallback: false`，就会退回
  「无记录 ⇒ 整张清空」的上游旧语义（上一轮 P0 形态），故二者都不得做。「恢复默认」写的是
  `followCatalogKeys`（点名路线跟随目录），与 `defaults` 无关。
- 自动化证据：`modelVisibilityPrefs.test.ts` 的
  `mirrors the seeded owner snapshot to main so IM /model is not left empty` 把渲染进程真正
  推给 main 的 `(snapshot, policy)` 喂进**真实** `model-visibility-mirror`，端到端断言 main 侧
  判定与应用内 `isModelEnabled` 逐条一致且未知路线 `undefined`（⇒ 非空）。

**历史回归**：本轮同步 P0，存量用户选择器整张清空（§4.6 同上）。规则见
[Meka 命名、测试与配置](engineering-conventions.md#meka-命名测试与配置)的模型可见性条目。

### WL-10.1 独立 Cindy Meka 模型供应（2026-12-01 登记，2026-12-06 更新领取与恢复，2026-12-07 对齐内置刷新）

**保护的不变量**：既有模型来源、同 ID 路线及默认值不变。Desktop 由当前合格账号的生命周期
自动首次领取。有效密钥不做周期复领，未接通时打开设置和选择器不触发领钥；已接通后模型清单
刷新直接复用现有有效租约请求 Sub2API `GET /models`（不重复调 PSB 领钥），对齐 Cindy AI 的
内置自动刷新（窗口聚焦 5 分钟节流 + 统一自动刷新 30 分钟冷却）与设置页手动刷新按钮。凭证只
驻留本机 Host 内存。只有当前凭证目录中与本机 Codex Responses 连接兼容的聊天条目进入主任务。
逐模型 API 缺省继承连接协议，显式冲突不改写，线上不探测或自动切换协议；
离开身份范围必须中止旧请求，不能改走默认供应商。

**验收边界**

- **端点**：领取、发现与本机 Responses 代理只允许 HTTPS，不接受重定向、内嵌凭证、查询串或
  片段；PSB 正式／联调主机**不得作为 Sub2API 目标**。该判断在 URL 解析后按归一化主机名比较
  （去掉**全部**尾点、统一小写）：`<PSB_HOST>.`、`<PSB_HOST>..`、`%2E` 等写法都返回
  `psb/invalid-url`，不把 Key 发往该地址；允许经受信 TLS 验证的内网 HTTPS，无 HTTP 开发例外。
- **预算与重试**。签发 Connection JWT、PSB 领取及模型发现共用 40 秒。首次 PSB 领取明确收到
  401 时，仅失效仍等于本次发送值的缓存 JWT，重新取 JWT 并在同一轮重放一次。403、429、5xx、
  传输异常和超时不重放领取。切换作用域或超时后的签发结果不得发起领取。
- **租约与冷却**。显式激活、到达 PSB 声明的 `data.config.expiresAt`（Unix 毫秒，`null` 表示
  无到期），或当前租约被明确拒绝时可复领。本机 Responses 返回当前租约的明确 401 时，
  `rejectMekaCredential` 撤销租约并按共享冷却窗口自动排程复领，推理请求由用户明确重发。
  到期或目录发现、本机推理明确收到 401 的 Key 记 5 分钟冷却，期间同一 Key 不进入目录发现。
  指纹严格上限 32 条，达到上限等最早一条过期。并发拒绝写满时保留最新拒绝并淘汰最早过期项。
  冷却后仍复核到期时间并验证目录。账号、成员或部署范围变化及进程退出时清理。
- **后台与唤醒**。首次接通、到期或拒签恢复失败后，最多按 1／5／15 分钟加 0–30 秒抖动
  重试三次，服务端要求更久时延后。耗尽后，本机唤醒与窗口聚焦触发 `recoverIfUnavailable`，
  为不可用且无在途或待办的连接排程一轮恢复；网络恢复（`network-restored` / OS `network-changed`）
  触发 `recoverOnNetworkRestored`，跳出本地 5／15 分钟退避立即恢复；设置页手动刷新在不可用态
  同样绕过本地退避立即重连（但均严格尊重服务端 `Retry-After` 与被拒密钥冷却）。健康或加载中不额外领钥。
- **展示与入口**：设置页详情头只显示连接状态与登录／组织提示，不提供手工连接、重领或重命名
  （停用／恢复保留）；模型列表区对齐 Cindy AI 等内置供应商提供手动刷新按钮（组织账号下可见，
  走 `refreshBuiltinProviderModels('meka')`，未登录或个人账号时隐藏）；`meka` 供应商标记只在
  精确的托管 Codex Responses 路由上启用，同名或同 ID 的非托管项沿用原商标或首字母。

**代码锚点**：`apps/desktop/src/main/maker-host/meka-model-supply.desktop.ts`、
`apps/desktop/src/main/maker-host/meka-model-provider.ts`；设置页状态与品牌标记见
`apps/desktop/src/renderer/components/settings/ProvidersSection.tsx`、
`apps/desktop/src/renderer/components/icons/ProviderLogoMark.tsx`；契约见
[供应契约](meka-model-supply.md)。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/meka-model-supply.test.ts src/main/maker-host/__tests__/codexProxyHost.test.ts`。
2026-12-02 实跑：`meka-model-supply.test.ts` **43 例**、`codexProxyHost.test.ts` **388 例**
通过；`pnpm --filter desktop run typecheck`、`pnpm check:test-hygiene` 通过。

**实机验证**：**未执行**。待在联调部署验证登录后无需点击、自动跟随换钥、同一裸目录可选后
的本机 Codex Responses 回合及退出后断开；真实 PSB + 真实 Connection JWT 的领钥、目录发现与
真实推理回合均未验证，生产推理与远端执行未验证。设置页与任务选择器的 Meka 状态／品牌标记
**未做 Light／Dark 实机目检**。合成用例已验证不把冲突协议写成 Responses。

### WL-32 PSB 模型过滤（会话菜单只读附加过滤，2026-12-01 登记；2026-12-02 补跨路由沿用与不读范围）

**保护的不变量**：进入本机 Meka、PSB 远程工作区、MCPRouter 远程项目的会话/草稿时，模型
菜单只读消费 PSB `GET /api/meka/model-filters/:category?selected=1` 的选中集；只约束来源
ID `xd`、内置 `openai`、Pi 原生 `openai-codex`、组织 BYOK `byok-openai-codex` 与多账号
ChatGPT 订阅来源，按真实 `wireModelId`（无接口时目录 id）匹配，并接受 `chatgpt/`、
`byok-openai-codex/` 前缀与裸 id 双向匹配；`xd` 下带 `byok-openai-codex/` 前缀的行归
openai-codex 名单。进入/切换范围读一次，每次打开模型菜单再刷新一次；某一路失败、为空、
非法或超时只放开该供应商，另一路继续过滤；某个受约束供应商本地零命中时只回退该供应商；
所有受约束供应商都没有命中或两路都不可用时回退原菜单。身份、账号代次或部署变化必须作废
在途读取；401 失效 token 缓存。Meka 范围不投放官方推荐种子收藏，避免写入过滤后不可见的
收藏。不新增 Device Link 资源，不读取远端凭证，不触发领钥。

**本批补充（2026-12-02）**：名单是账号／组织级数据，同一账号换 session／项目／角色时
**先沿用上次成功名单**（模块级保存并按账号隔离），账号切换才清空；**Agent 在另一台电脑运行
（`agentDeviceId`）与 PSB 不可编辑（只读／共享访客）视图不读取**，也不改变普通菜单。

**代码锚点**：`apps/desktop/src/main/maker-host/meka-model-filter-reader.ts`、
`apps/desktop/src/main/maker-host/meka-model-filter.desktop.ts`、
`apps/desktop/src/main/maker-host/meka-model-filter-ipc.ts`、
`apps/desktop/src/main/meka-psb/mekaPsbModelAccess.ts`、
`apps/desktop/src/shared/meka-model-filter.ts`、
`apps/desktop/src/renderer/lib/mekaModelAllowlist.ts`、
`apps/desktop/src/renderer/lib/useMekaModelAllowlist.ts`，契约见
[Meka 会话模型过滤](meka-model-filter.md)。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/meka-model-filter.test.ts src/renderer/lib/__tests__/mekaModelAllowlist.test.tsx src/renderer/__tests__/modelSelectorCustomProviderCodexGate.test.tsx`。
2026-12-02 实跑：`meka-model-filter.test.ts` **20 例**通过；`mekaModelAllowlist.test.tsx`、
`modelSelectorCustomProviderCodexGate.test.tsx` 通过；`pnpm --filter desktop run typecheck`、
`pnpm check:test-hygiene` 通过。

**实机验证**：**未执行**。待联调部署用真实 Connection JWT 覆盖三条入口的选中集、未选中时
的全量回退、身份切换，以及 Agent 在另一台电脑运行／PSB 不可编辑视图不读取；当前只有合成
用例，未用真实账号或网络。

### WL-33 Meka 提交卡：宿主权威两态卡与声明式卡面（2026-12-01 登记；迭代二补 choices / 输入槽 / `/kv`；迭代三补 footer role / scope 相对路径 / 建议预选；第五轮补 v2 active 草稿自动收口；第六轮补 P0/P1 交付审查修复 / footer 直出 6；迭代七补批次批准来源门禁移除 / 仓库单位 / 富文本确认回执）

**保护的不变量**：一次提交流程只出现一张卡——`user` 展开可操作、`agent` 44px 不可操作、
`receipt` 历史回执；插件只声明阶段 / 状态 / 正文 / 动作，可操作性与动作世代由宿主裁决。
同一 `runId` 的 `cardSeq` 严格递增，动作 id 以 `:r<cardSeq>` 结尾，旧世代动作 fail-closed；
`phase:user` 至少一个动作，`agent`/`receipt` 无动作；工具结算时仍停在 `phase:user` 收成
墓碑，`phase:agent` 属正常接力不墓碑化；回执每 `runId` 一张且先于工具结果返回；批次批准
`revision` 必须等于被点击确认卡的 `r<seq>`，票据 15 分钟、单次消费、不跨重启、失败不消耗；
持久化只追加墓碑/回执元数据、不持久化动作与 choices 候选，重启后只渲染墓碑/回执。
**迭代二新增不变量**：第一屏候选走 `body.kind='choices'`（`single` 每行带本卡修订
`actionId`、行点击本地单选、footer `choice:true` 确定派发选中行 actionId；`multi` 本地勾选
后由 footer 的 `selection:true` 确认动作把 `{selected:[optionId...]}` JSON 放进
`card-action.prompt` 一次性派发；`choices.note` 显示 Agent 解读）；`prompt` 动作的输入槽
固定在 footer 按钮行上方、不替换 footer，Enter 发送 / Esc 取消，卡片高度不变；插件 `/kv`
账本（v1 `state` + v2 `flow` 共用 64KB 单 blob）终态落盘即压最小回执摘要，>48KB 激进压缩
（v2 终态只留最新 1 条、未收口默认保留；v1 只留 6h 内 active 现场），仍 >64KB 才报
`STATE_TOO_LARGE` 并写明已清理结论与出口。
**迭代四（第五轮）新增不变量**：v2 active 草稿按会话各留一条；每次 KV 写先执行
`compactStaleActiveFlowRuns`——「不是最新、且比最新 active 早 `FLOW_ACTIVE_STALE_MS`
（30 分钟）以上」的 active run 自动标成 `cancelled` 并压成最小回执摘要，**最新一条 active
永久保护、唯一 active 不处理**，且不等 48KB 软上限。口径由「v2 未收口永不自动删」修正为
「v2 未收口默认保留，只有超时的非最新 active 才自动收口」。
**迭代三/五新增不变量**：footer 固定位 `role`（`cancel` 最左红色「暂不提交」且零选中可点；
右侧 `secondary → advice → back → primary`；**右侧直出上限 6（迭代五，原 4），不再每个
role 只留一个，secondary 可多个直出**；超出时 `primary` 始终直出、其余进溢出菜单；无 role
的旧载荷保留旧顺序，混用时缺 role 按 secondary；声明式文案 `cancel`=「暂不提交」、
`back`=「上一步」、`primary`=「确定」，确认单不再显示「确认并提交 N 个文件」）；
scope 扁平列表显示工作区相对路径、文件夹树保留层级、搜索按完整 path，初始勾选为
`selected || suggested`（建议默认勾选、手动取消保持），「继续」只由宿主按本地勾选裁决，
插件声明式 `fl:done` 不得按旧持久化选择带 `disabled`（旧 HTML 路径保留原语义）；
Agent 建议预选只在交棒 resume 后由插件应用一次（文件/评审人 ≤3/ticket，各自
`advice*Applied` 标记，不覆盖用户改选），匹配是启发式 token 子串，中文短 token 可能多命中
（ticket 取第一个、评审人取满 3 位）。
**迭代五（第六轮）历史不变量**：仅非打包 dev 宿主不校验 Meka 提交批次安装来源；dev 插件
直接 `cindy.send` 的 `meka-submit-batch-approve` 用 `runId+revision` 合成动作 id 登记来源，
执行器逻辑 id 重映射到 dev 实例并返回 `{instanceId, receipt:'dev'}`。*（第五轮时点；迭代七
已按用户裁决整体移除来源校验，见下。）*
**交付审查（第六轮）新增不变量**：① 新 `cardSeq` 不继承上一世代 `lastAction`，否则下一步
`prepare` 会被误判 stale、多步流程会死；② 原生批次批准**展示 = 执行参数**——P4/Git args
走 allowlist（`mekaOnlyKeys`），未知键 fail-closed，提交信息 `message` 必须在确认框中展示；
③ footer「取消单独最左 + 右侧 role 排序直出最多 6（整行最多 7 个按钮）」，`DIRECT_RIGHT_LIMIT`
死常量已删；④ 评审人 >3 位由插件在卡面 note 提示并停在原步骤，Host 不新增 max 契约。
**迭代七新增不变量**：① **批次批准不再校验安装来源（用户明确裁决）**——无卡片 `note` 时，
只要来源是本机已启用、逻辑身份为 `meka-submit` 的实例（含 packaged 里的 dev/手动副本）就用
`runId+revision` 合成动作继续走原生确认；`MEKA_BATCH_SOURCE_UNTRUSTED` 分支删除；**保护点
是原生确认框 + 精确执行计划 + args allowlist**，不得弱化。**风险**：失去安装来源证明，
本机任何已启用且自称 `meka-submit` 的副本都能发起批准，安全依赖真人确认。② 仓库单位按
P4 工作区根 / Git instance+submodulePath 去重，`仓库 N/M` 按实际仓库数；单仓库不显示
「跳过此仓库」，多仓库按仓库组跳过。③ 确认/回执卡用富文本 hero + 仓库卡片 + 信息区（不再
整串表格式行），Host 高度内容自适应（user `min-h-160px`、上限 48dvh/440；receipt
`max-h-clamp(200,45dvh,420)`），body `px-3 py-2`、唯一滚动、footer 固定。④ **旧 packaged
宿主单仓回退**：旧宿主仍返回 `MEKA_BATCH_SOURCE_UNTRUSTED`/`MEKA_BATCH_TARGET_UNSUPPORTED`
时，插件对单仓、非交棒场景退回「原生确认 → 一个 `executor-request`」旧链（多仓/交棒仍
fail closed，不拆多次确认）；这是插件兼容降级，不是宿主安全门放宽。
旧插件 / 旧宿主 / 升级前已落库的旧 HTML 卡继续走原卡位、180 秒累计等待与旧确认链；
不新增 manifest 权限槽、不改跨端协议、不要求重装或重新授权。**已知限制（不得写成已支持）**：
取消/终态回执仍在 `MessageStream` 历史里随历史滚动（输入框上方只固定活动卡，未改）；声明式
卡正文不含 `data-ghost-action`，PSB 结算后的卡片点击授权路径不覆盖新流程（在途 `submit`
调用内的 PSB 读取仍可用）；迭代五真机 E2E 已覆盖**同会话** scope 清单读取，但窗口/会话切换
后 owner 失效的 fail-closed 仍未实机验证；Agent 建议预选的匹配启发式未用真实 Agent 输出
验证；`facts.files[].path` 绝对路径体积评估**未实施**，多会话同时开时最新 active 只按
`updatedAt` 保护一条，较旧会话 30 分钟无 KV 写可能被自动取消（重新发起建新草稿）；
**迭代七批次批准失去安装来源证明**，本机任何已启用且自称 `meka-submit` 的副本可发起批准，
安全只靠原生确认框 + 精确计划 + allowlist；仓库单位/跳过、富文本确认/回执卡只在插件单测与
单页夹具覆盖，多仓库/同根多 CL/按仓库组跳过的真实批次未验证。

**代码锚点**：`apps/desktop/src/shared/mekaSubmitFlow.ts`（`choices` / `selection` /
`choice` / `role` / `MekaSubmitChoices`）、`apps/desktop/src/main/cindy-brain/mekaSubmitFlow.ts`
（choices 校验与 `allowedActionIds`）、`cardService.ts`（choices 行动作派发）、
`cardActionDispatch.ts`、`index.ts`（`mekaSourceEligible` / `mekaIsDevPluginInstance` /
`mekaLooksLikeDevInstance` / `mekaBatchExecutorIdentity`、`meka-submit-batch-approve` handler
与无 note 合成动作）、`mekaSubmitApproval.ts`（`mekaDevSyntheticConfirmActionId`、无来源门禁的
approve、P1-1 `mekaOnlyKeys` 参数 allowlist 与 `message` 展示）；renderer
`components/chat/meka-submit/{MekaFlowCardShell,MekaSubmitFlowCard,MekaSubmitChoicesBody,MekaSubmitScopeBody}.tsx`
（`role` 固定位排序与 6 个直出、内容自适应高度、single 本地单选 + `choice` 确认、scope
相对路径/初始勾选、`fl:done` 本地裁决）、`components/chat/MekaSubmitComposerCard.tsx`、
`cindy-brain/ghostCardStore.ts`、`components/chat/MessageStream.tsx`、
`components/chat/GhostToolCard.tsx`（`MekaFlowHtmlBody`）；插件侧 `flow/flow-card.js`
（choices/role/choice 载荷）、`flow/cards.js`（`flowRichHero/Section/RepoCard/Definition/
Message`）、`flow/stage.js`（确认/回执富文本）、`flow/targets.js`（`flowRepoKey` /
`flowRepoCount` / `flowCanSkipTarget`）、`flow/advice.js`（Agent 建议预选）、`flow/scope.js`
（fl:done 不再带 disabled）、`flow/batch-run.js`（`flowHostBatchApprove` 旧宿主单仓回退 /
`flowExecuteLegacySingle`）、`host/kv-compact.js`（`FLOW_ACTIVE_STALE_MS` /
`compactStaleActiveFlowRuns` 超时 active 收口、终态摘要、/kv 整包压缩）、
`host/state-compact.js`（v1 压缩）、`host/ledger.js`（`kvPutInner` 每次写先清理）。契约与验证
现状见 [Meka 提交流程卡](meka-submit-flow-card.md)，旧卡兼容见
[设计专题](../design-rules/meka-submit-composer-card.md)。

**自动化门禁**：
Host — `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/mekaSubmitFlowCard.test.ts src/main/cindy-brain/__tests__/cardService.test.ts src/main/cindy-brain/__tests__/cardActionDispatch.test.ts src/main/cindy-brain/__tests__/ghostExecutorSlot.test.ts`；
Renderer — `pnpm --filter desktop exec vitest run src/renderer/components/chat/meka-submit/__tests__/MekaSubmitFlowCard.test.tsx src/renderer/__tests__/ghostCardStore.test.ts src/renderer/components/chat/__tests__/MekaSubmitScopeChooser.test.tsx`；
单页
`pnpm ui:check --page meka-submit-dock --case 'ticket-choices,reviewers-choices,prompt-input,flow-user-html,flow-user-scope,flow-agent,flow-suspended,flow-receipt' --theme all --viewport '360x360,390x480,900x720' --engine electron`；
插件仓 `meka-submit` 全量测试与 `node scripts/build.mjs` 产物核对。
2026-12-02 迭代七实跑：Host ghostExecutorSlot **15**、flow-card **17**、ghostCardStore **24**、
Renderer flow-card **18** 通过；ui:check `flow-user-html,flow-user-scope,ticket-choices`
900×720 × Light/Dark **6/6**（`artifacts/ui-check/meka-submit-dock-pZrd8C`，commit
`dadda08dae` dirty、Electron），富文本预览 `artifacts/ui-check/meka-rich-preview.png`；
完整 8 case × 3 视口矩阵沿用迭代三 **48/48**（`BfzyxT`）。插件 **313 测试**通过、
`main.js` **877,966B** / SHA-256
`7400FED34BA17D62B3647C965B996C80A518003976C01DE1B1737C2A941F7B9B`（历史旧值
877,635 / 4D7BB066…、864,217 / 7130522A… 仅作记录）。插件测试含「旧宿主单仓来源拒绝：
退回旧原生确认链并完成单仓提交」。
证据索引见 [2026-12-01 设计证据](../design-evidence/2026-12-01-meka-submit-flow-card.md)。

**实机验证**（2026-12-02，口径按交付审查修正）：dev Desktop 真实会话（session `ef977d8e`）
**曾在 P0 修复前**走完 ticket → scope → reviewers → confirm → **原生确认** → executor；P4
新建 CL **6531353**（仅 `Assets/Editor/SkillEditor/Skill/Editor/Audio/AudioGroupItem.cs`，
default 10→9，其余 9 个未动）、P4 Code Review **#6531354**（评审人周文康）、工单追踪已登记。
**P0 修复后**在 dev 实例重跑 ticket → scope(仓1) → scope(仓2) → reviewers → confirm，确认卡
正常出现（截图 `artifacts/meka-submit-e2e/p0-confirm-card.png`），未点最终提交、随后
「暂不提交」。残留卡修复另在 session `2009a733…` 实机验证（先热更新、再重启后按持久化卡
重建复核，证据 `artifacts/meka-stale-card/`）。中断/恢复实测：Agent 回复期间点停止 → 输入
队列暂停 → 点「继续发送」后新卡正常出现；卡片等待期间重启 Desktop 后重新发起正常；KV 清理
后 12 个旧 active 降到 2 个、新提交可写。
**仍未覆盖**：**没有在新代码上重跑完整 submit-through-native**（用户截图 #6533100 是用户
环境事件，不属于本仓实机步骤）；**打包版真实 E2E / 正式包安装来源路径**（迭代七已移除来源
校验，风险见上）；Git 批次、多仓库/多评审人、同根多 CL、按仓库组跳过、失败回滚；重启与
历史回放的墓碑/回执；真实 hints 预选效果；完整 360×360/390×480 矩阵（沿用 BfzyxT）；
11 语言/窄窗目检；macOS / Linux、手机/IM/远端观看端；取消/终态回执仍留历史（未改）；
`facts` 绝对路径体积未处理；**旧 packaged 宿主单仓回退只有插件单测，未在真实旧 asar 联调**，
多仓/交棒 fail-closed 未在旧宿主实机验证。单页夹具 mock 了 scope 与 action 桥，不能替代上述
实机验收。

### WL-11 Meka 项目、角色与正式事项

**保护的不变量**：Meka 原生项目/角色/正式事项是**本地事实源**，其 schema、IPC 与 UI 入口
独立于上游；`'meka'` 会话必须绑定项目+角色身份；Meka 资源树随包发布。
> **2026-09-29 修正（Meka 最小随包交付）**：「资源树随包发布」**仍然成立，但内容已最小化**：
> `resources/meka` = `README.md` + `projects/saga2/project.json` +
> `skills/通用/platform/platform-capabilities/SKILL.md`（**`roles/` 为空、不再随包任何内置角色清单**，
> 也不再随包战斗提示词正文与另外 9 份 SKILL.md）。项目的 `basic` 身份与 `metadata` 扫描清单、
> 以及 `roleDefaults.mcp` / `roleDefaults.projectMetadataSelection` **保留在随包 project.json 里**。
> 逐条见 **§8.12**。

**代码锚点**
- `apps/desktop/drizzle/scripts/0082_meka_product_schema.ts:68-96`（建 `meka_projects` /
  `meka_roles` 与 `sessions` 的 `meka_project_id` / `meka_role_id` / `is_formal` /
  `formal_*` 列及索引）、`apps/desktop/drizzle/scripts/0088_bridge_meka_0_0_11_lineage.ts:286-366`（0.0.11 谱系桥接）
- `apps/desktop/src/main/localDb/schema.ts:103`（`workspace_kind` 枚举含 `'meka'`）、`localDb/mapper.ts` 的 `sessionCreateToRow`（`workspaceKind === 'meka'` 时才落 meka 身份：判据 `:407-412`、`mekaRole` 遗留分支 `:420-426`；函数体约 `:367-473`）
- `apps/desktop/src/main/localDb/ipc/mekaProjects.ts`、`mekaRoles.ts`、`mekaProjectMetadata.ts`
- 配置不可用项目的**状态投影与恢复入口**（WL-11.9；**2026-09-29 重核锚点**）：`apps/desktop/src/shared/meka-projects.ts`
  （`MekaProject.configUnavailable` 在 `:348`、`mekaProjectRegistrationName` 在 `:616`）、
  `apps/desktop/src/main/localDb/ipc/mekaProjects.ts`（`toProject` 的 `configUnavailable: file === null` 置位在 `:251`、`fallbackForRow` 的 `configUnavailable: true` 置位在 `:280`、`fallbackForRow` 本体在 `:288`，调用点 `:329` / `:346` / `:403`）、
  `apps/desktop/src/renderer/features/cc-agent/MekaProjectRoleEditorRoute.tsx`
  （`projectCardSubtitle`、项目卡片「配置不可用」标识、失败分支的「移除项目注册」）
- `apps/desktop/src/main/localDb/ipc/mekaFormal.ts:9-12`（`meka-formal:*` 四个 channel）
- `apps/desktop/src/main/localDb/ipc/mekaSkillCatalog.ts:5`
- `apps/desktop/src/shared/meka-formal.ts`、`apps/desktop/src/shared/meka-projects.ts`
- `apps/desktop/src/main/meka-projects/`（`projectConfig.ts:451`、`resourcePaths.ts:21`）
- `apps/desktop/src/main/localDb/ipc/sessions.ts:1287,1317,1725`
- 项目/角色**绑定链**（WL-11.1–11.3）：`apps/desktop/src/renderer/features/cc-agent/CCAgentSidebarUpper.tsx:2404-2416`（项目入口 → `makeNewMakerRouteState('meka')` + `mekaProjectId`）、`apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx:868-887`（`mekaSelection` 的 `useState` 初值）与 `:893-918`（依赖 `[routeMekaDraft.mekaProjectId, routeMekaDraft.mekaRoleId]` 的同步 effect）；两处默认角色都 = `roles.find(routeMekaDraft.mekaRoleId) ?? pickDefaultMekaRole(roles)`，即显式优先共享默认角色 `<projectId>-default-role`（见 `shared/meka-projects.ts` 的 `pickDefaultMekaRole`）、`:579-699`（角色选择器 `MekaRolePicker`）、`:4532-4533`（发送时写入 project/role）
- 角色**运行期注入链**（WL-11.5–11.6，锚点为 2026-09-29 Meka 最小随包交付后逐条复核的快照；**以符号名为准**）：`apps/desktop/src/main/meka-injection/mekaResolvePlan.ts` 的
  `resolveBootstrapInjection`（约 `:240-400`：hydrate 持久绑定 → 非 meka 零写入 → 遗留角色回填到
  `mekaDefaultRoleId(projectId)`（约 `:298-301`）→ 强制「项目+角色都必须有」（约 `:302-304`））、
  `resolveFrozenInjection`（约 `:195-232`，resume 短路；分派在约 `:421-428`）、
  `mergePlatformSkills`（`:170-177`）与 `mergePlatformMcp`（`:179-184`，调用点约 `:333-334`）、
  技能快照物化（约 `:351`）+ `nativeSkillMount`（`:156-162`）+ `meka-injection/mekaApplyPlan.ts` 的
  `writeNativeSkill`（`:92-96`，写 `nativeSkillPluginPath` / `nativeSkillRevision`）、五段注入
  （角色 prompt 约 `:353-356`、order 65 约 `:357-362`、`roleContextPrompt` 约 `:363`、
  order 55 提交意图段 `:370`）+
  `meka-injection/mekaPrompts.ts` 的 `roleContextPrompt`（`:23-32`，`[MEKA_ROLE_CONTEXT]` 区块）+
  `meka-injection/mekaApplyPlan.ts` 的 `renderMekaPromptSegments`（`:51-75`，按 order 渲染上提）、
  `vendorOptions` patch（`mekaResolvePlan.ts` 约 `:368-383`：`source` / `mekaRuntimeResolved` /
  `mekaProjectId` / `mekaRoleId` / `mekaMcpProviderIds` / `mekaMcpInlineConfigs` /
  `mekaPolicyProviderRefs`）+ `mekaApplyPlan.ts`（`:84-87` 写入）
  > **锚点更正（2026-09-29 Meka 最小随包交付，逐条打开文件复核）**：本行原先的
  > `mekaCombatPrompts.ts:309-318` / `:152-161` 与「`mekaWorkflow` 进 `vendorOptions` patch」都已随
  > **workflow 机制**与**内置提示词正文**的删除而消失；`mekaCombatPrompts.ts` 已**改名为
  > `mekaPrompts.ts`**（现为 `roleContextPrompt` / `mekaSubmitIntentPrompt` /
  > `mekaProjectReferencesPrompt` 三个纯函数，全文件 106 行）。段集合现为 **5 段**（55
  > `meka.submit-intent` / 60 `meka.role-context` / 65 `meka.project-references` / 70
  > `meka.role-prompt`，见 `mekaInjectionTypes.ts` 的 `MEKA_PROMPT_SEGMENT_ORDER`，`:71-76`），
  > `MekaRuntimeConfig` 上**没有** `workflow` 字段。**2026-11-19 新增 order 55**（提交意图 ⇒
  > 工具发现优先，规则见注入层文档 §3.3）：自动化门禁为 `mekaRuntimeInjectionBaseline.test.ts`
  > 第 17 组（1 例）与非 Meka 零写入用例的负向断言。**2026-11-30 段正文重写**：`meka-submit`
  > 重设计为单入口 `submit`（原 13 步 `list_tools` / `submit_start` / `submit_check` /
  > `submit_confirm` 流程已不存在），段改为「先用一次只读调用取改动清单（`p4_status` /
  > `git_status`）→ `submit`（`changes` = 清单原文、`hint` = 用户原话）→ 只按 `need_facts` /
  > `awaiting_user` / `need_execution` 继续」，Jira 单／新提交或追加评审／评审人由插件聊天卡片
  > 提问；段 id / order / marker / 注入路径与条件**均未变**，门禁仍是第 17 组（断言随正文更新，
  > 并新增「旧入口名不在段内」的负向断言）。**实机验证未做**——smoke 脚本没有为它加
  > 回显探针，本批也没有跑 `desktop:session-smoke`，因此「模型是否真的按该顺序行动」无任何
  > 实跑证据（prompt 规则的实际效果只能在真机行为上观察）。
  > **2026-11-30 流程形态变更（插件侧，不改本段正文）**：`meka-submit` 的 `submit` 不再阻塞等人
  > （画完卡即返回 `awaiting_user`），卡片点击后由插件用新增的 `agent` 槽
  > （`cindy.agent.run`，一次性 `userActionToken`）起一轮新回合，模型据此再调 `submit` 续跑。
  > 因此「`awaiting_user` 时停下等用户点卡片」仍是模型侧的正确行为；区别是用户点完会有一次
  > 由插件发起的继续输入，本段散文与门禁断言（第 17 组）不受影响。
  > **`codexNativeSubagentsDisabled` 也不再由本层产出**
  > （原判据 `runtime.workflow === 'saga2-combat-development-v1' || isCombatServerWorker` 两个判据都已删除；
  > 键位与理由写在 `mekaResolvePlan.ts` 约 `:376-382` 的注释里，生产者交还宿主策略）。
- 角色清单**事实源（2026-09-29 起）**：随包 `resources/meka/roles/` **已空**（不再随附任何内置角色清单，
  git 不跟踪空目录 ⇒ 新 clone 下该目录不存在，由 T3 容错兜住，见 WL-21）；实际来源按优先级为
  ① 项目文件 `<project-root>/.meka/project.json` 的 `builtinRoles` 角色快照（用户可编辑/可导入）、
  ② `userData/meka-roles/<id>.json`（自定义角色）、③ 内存函数 `mekaDefaultRoleManifest(projectId)`
  （共享默认角色，从不落盘）。**已删除**的 `resources/meka/roles/combat-development.json` 与
  `roles/prompts/*.md`（5 份）不再是事实源；孤儿内置角色行的读时回落见 **WL-20**。
- **请求范围 / 战斗段 / 表范围门禁的注入链（WL-11.11–11.14）已整体退役**（2026-09-29 Meka 最小随包交付）：
  原文所列的 `meka-injection/mekaCombatPrompts.ts`（`classifyCombatRequestScope` /
  `isCombatScopeAffirmation` / `combatRequestScopeApprovalPatch` / `combatSkillIdVendorPatchFromUserPrompt` /
  `combatScopePrompt` / `combatTargetPrompt` / `resolveCombatProjectRefPaths` / `combatProjectPathsPrompt` /
  `COMBAT_READ_ONLY_UNITY_PIPELINE_COMMANDS` / 标注模式负向先行）、
  `meka-injection/mekaResolvePlan.ts` 的 `combatProjectReferencePatch` / A2 guard /
  `prepareCombatFollowupRuntimeContext`，以及 `meka-projects/combatWorkflowPolicy.ts` 的
  A3 会话级镜像、`CombatVendorOptions`、表范围目标门禁、精确路径放行、`recordCombatScopeSkillIds`（A4）、
  证据依据与只读 Unity 查询判据 —— **全部随三个文件（`combatWorkflowPolicy.ts` /
  `combatEnvironmentGate.ts` / `combatServerCapabilityState.ts`）的删除而消失**。
  逐条退役说明见 **§8.12**；`mekaCombatPrompts.ts` 的存活部分改名为
  `meka-injection/mekaPrompts.ts`。**保留的 order 65 段**（`meka.project-references`）不是战斗能力，
  它的现行锚点见 **WL-11.17**。
- **原「冻结技能与角色契约」已随 bundled skill 清理删除**（2026-09-29）：`resources/meka/skills/程序/unity/combat-skill-configuration/SKILL.md`、
  `resources/meka/skills/程序/unity/saga2-entry-model/SKILL.md` 等 9 份 SKILL.md 全部删除，随包
  `resources/meka/skills/**` 只剩 `通用/platform/platform-capabilities/SKILL.md`（36 行 / ~1,349 字符）。
  因此「导入/导出回执字段」「只读通道与插件侧 9 项白名单」「`table-scope` 不逐目标派发」这些契约
  **不再有随包正文载体**；跨仓的 meka-unity / meka-p4 插件白名单仍在（见下方「插件侧（跨仓，不在本仓）」）。
- Pi 空回合兜底（WL-11.15）：`packages/maker-core/src/agents/pi/translator.ts:1034-1081`
  （`silentStop` 判定 `:1054-1059`、`done.data` 附加 `:1081`；Host Stop 锁存 `hostStopSeenGeneration`
  与 `isCurrentTurnHostStopSeen` 在 `:275-327`）；
  `apps/desktop/src/main/agent-island/state.ts`（`AGENT_ISLAND_SILENT_STOP_HOLD_MS = 10_000` 在 `:86`；
  进入挂起 `holdSilentStopForResume` 约 `:1572-1579`、到期补回 `expireSilentStopHolds` 的判定约 `:1615-1623`；
  两个 producer 入口：`status` 分支约 `:702-705`、`done` 分支约 `:794-797`；单调锚点
  `silentStopHoldMonoUntil` 字段与说明约 `:178-185`）与
  `packages/maker-core/src/agents/claude-code/translator.ts:2394-2395`（把同一标记挂到配对的
  turn-end `status` 上，使判定与事件顺序无关）；
  `apps/desktop/src/main/maker-ipc/silentStopAutoResume.ts`、`register.ts` 的
  `handleSilentStopTurnEnd`（约 `:4522` 起）、`settleSilentStopDone`（`:4443`）、
  `surfaceSilentStopExhaustedBanner`（`:4483`）、guard 实例化（`:1274`）、
  `renderer/components/chat/errorReasonI18n.ts:20`
  > **锚点更正（2026-09-29，`register.ts` 行号随本批删除整体漂移）**：原文的
  > `register.ts:4298-4460` 已失效，上列是复核后的当前值。`translator.ts` / `agent-island/state.ts` /
  > `silentStopAutoResume.ts` / `errorReasonI18n.ts` 本批未被改动，锚点不动。
- 插件侧（跨仓，不在本仓）：`C:\Workspace\cindy-meka-plugins\meka-unity\node\worker.cjs:49-59`
  （9 项只读命令白名单，拒绝码 `INSPECT_COMMAND_NOT_READ_ONLY` 在 `:154`）、`meka-unity/ghost.json`
  （`unity_inspect.action` 含 `command`，版本 **1.0.20**）、`meka-p4/ghost.json:34-57`
  （只读 `p4_opened` / `p4_fileinfo`；写入面含 `p4_checkout:120`、`p4_add:132`、`p4_submit:84`，
  版本 **1.0.63**）
- **原「表范围审批的第二个来源：`ask_user_question` 卡片答案」（WL-11.11 的一部分）已随 workflow 机制删除**
  （2026-09-29）：原文所列的 `mekaCombatPrompts.ts` 判据（`isCombatScopeAnswerApproval` /
  `combatRequestScopeAnswerApprovalPatch` / `combatScopeApprovedVendorPatch`）与
  `register.ts` 的交互 resolve 消费点都在删除范围内。逐条退役说明见 **§8.12**。**不得据此条目执行任何验证。**

**自动化门禁**
- `pnpm --filter desktop run db:validate`（meka 表与列存在、`0000..0107` 完整、journal/snapshot
  对齐、无 schema drift、companion CJS、历史身份冻结）
- `pnpm test:db`（db tier 整体仍不在 CI 执行；**但 `builtinMekaSeed.test.ts` 是例外**：
  `.github/workflows/ci.yml` 的两处「Run companion database regressions」步骤（linux shard 1 /
  windows shard 1 各一处）已把它写进硬编码路径清单 ⇒ **CI 会执行它**。本地要单独复现该文件，
  仍是显式跑 `pnpm test:db` 或直接 `vitest run <该文件>`。详见 WL-11.10「tier 提醒」与迁移总账
  §11.26 / §11.27 的验证现状）
- `pnpm --filter desktop exec vitest run src/main/meka-projects src/main/localDb/__tests__/mekaWorkspace.test.ts`
- `pnpm --filter desktop exec vitest run src/main/localDb/__tests__/mapperMekaFormal.test.ts src/main/localDb/__tests__/builtinMekaSeed.test.ts`
- `pnpm --filter desktop exec vitest run src/main/__tests__/forgeMekaResources.test.ts`
- `pnpm --filter desktop exec vitest run src/main/localDb/__tests__/meka0011MigrationLineageBridge.test.ts`
- 配置不可用项目的投影与移除入口（WL-11.9）：
  `pnpm --filter desktop exec vitest run src/main/meka-projects/__tests__/mekaProjectsImport.test.ts src/renderer/features/cc-agent/__tests__/MekaProjectRoleEditorRoute.test.tsx`
  （断言 `configUnavailable` 的两种置位路径与列表标记、失败页「移除项目注册」可达、内置项目
  不提供移除、新建项目的注册名不落生成 id）
- **原「两请求类 / 表范围门禁 / 项目参考路径白名单（WL-11.11–WL-11.14）」的门禁已作废**（2026-09-29）：
  `combatWorkflowPolicy.test.ts` / `combatServerCapabilityState.test.ts` / `combatEnvironmentGate.test.ts`
  对应的**被测模块已删除**，因此这三条命令（连同下面那组计数与注释）**不得再执行、不得据其结论**；
  退役说明见 **§8.12**。项目参考投递的现行门禁见 **WL-11.17**，Pi 注入基线见 **WL-16**。
  > **测试侧残留（未修，属他人工作项）**：上述三个被测模块的**测试文件仍在仓内**
  > （`src/main/meka-projects/__tests__/combatWorkflowPolicy.test.ts`、
  > `combatServerCapabilityState.test.ts`、`combatEnvironmentGate.test.ts`），会因 import 已删除模块而
  > **必然失败/无法收集**；`mekaRuntimeInjection.test.ts` / `mekaRuntimeInjectionBaseline.test.ts` 里
  > 仍有 `probeRemoteCodexCapability` / `probeRemoteClaudeCapability` / `codexNativeSubagentsDisabled`
  > 等**已不存在于注入层 deps / 输出契约**的字段，`builtinMekaSeed.test.ts` 仍 import 已删除的
  > `resources/meka/roles/combat-development.json`。这些都需要在交付时一并清理（见 §8.12 第 4 条），
  > 本清单**未代为修改任何测试**。
- Pi 空回合与网关发现（WL-11.15）：
  `pnpm --filter @cindy/maker-core exec vitest run src/agents/pi/__tests__/pi-translator.test.ts src/agents/pi/__tests__/pi-mcp-client.test.ts src/agents/pi/__tests__/cindyBridgeSource.test.ts`
  （断言 cancelled + 空正文 + 非 Host abort 才附 `silentStop`、未披露错误自带 schema、
  未知 server 优先于 per-tool 且点明插件不是 MCP 服务器）
- **人工实机验收命令（不属自动化门禁）**：`pnpm desktop:session-smoke`（CDP 真实鼠标事件 +
  真实模型轮次，覆盖 WL-11.1–WL-11.8，见下）。**它没有任何自动化执行**：根 `package.json` 只有
  `desktop:session-smoke` 别名，`apps/desktop/package.json`、`.github/workflows/**`、
  `scripts/__tests__/**`、`test-workspaces*.mjs`、`test-related.mjs` 里**零引用**
  ⇒ 它**不是**本节「最小自动化集合」的一员，只能由人手动跑。

**实机验证**（已自动化，2026-09-14 实跑 9/9 PASS）

> **待重跑（2026-09-22）**：项目/角色编辑改为“有变更才出现保存/取消”，并新增共享默认角色，
> 因此下表 **WL-11.1 / WL-11.2 / WL-11.6 / WL-11.8** 的期望值与断言口径已按新契约更新，
> 但**尚未重新实跑**取得新证据；下表的 2026-09-14 证据行保留为改动前的事实。
> 重跑需要**两条命令**：
> - `pnpm desktop:session-smoke` —— WL-11.1/11.2/11.8 的新期望值；
> - `pnpm desktop:session-smoke -- --role 默认角色` —— 只有指定该角色才会命中 WL-11.6 的
>   默认角色反向断言（默认路径落到「通用开发」，该分支不执行；见脚本 `defaultRoleOf` 说明）。
>
> **2026-09-23 修正（脚本已重写，此段是当日事实）**：`scripts/meka-session-smoke.mjs` 的**默认路径
> 已改为用共享默认角色建会话** ⇒ 第一条命令现在**就**命中 WL-11.6 的默认角色契约，第二条命令不再是
> 必要条件；`--role <角色 id 或显示名>` 仍可用于指定其它角色（如 `combat-development`）。上面两条
> 命令在本批**依然都没跑**（见下）。
>
> 另需目检：默认角色面板只读且无保存/取消按钮、未编辑的项目/角色页无保存/取消按钮。
> 详见迁移总账 §6.50。
>
> **第二次更新（2026-09-23，仍未实跑）**：默认角色由「零注入」改为「出厂全量 + 渐进披露」、
> 「通用开发」退役（其会话重绑到 `<projectId>-default-role`、选项数从 3 降到 2），并新增
> order 65 段。本次据此**第三次**调整 WL-11.1 / WL-11.2 / WL-11.6 / WL-11.8 的期望值：
> WL-11.1 / WL-11.8 的**选中值不变**（仍是「默认角色」），变的是 WL-11.2 的选项数与 WL-11.6 的
> **反向断言口径**（见下表）。`scripts/meka-session-smoke.mjs` 已按新契约更新（含 WL-11.6 的新口径
> 与 WL-11.17 的两行检查），但**上述两条命令在本批依然没有跑**（本批未执行任何门禁，见 §8.5），
> 因此这里的新期望全部标注「待实跑」。
>
> **第三次更新（2026-09-23 同日后半段行为变更，仍未实跑）**：默认角色新增第三个开关
> **`includeAllBundledSkills`（内置 catalog 全量）**、**恢复 `meka-design` MCP**；`read-manifest`
> 对带开关的角色改为返回**展开后的有效清单**；F1 容错边界（全量展开项 warn+跳过、显式选择仍
> fail-closed）、F2 重绑守卫、F3 战斗角色仍内联、F5 `scope` 校验一并落地。这些**都会改变 WL-11.6
> 该看到的角色级技能／MCP 集合**（catalog 全量 ⇒ 角色级技能数进一步上升、`mcpProviderIds` 会重新
> 出现 `meka-design`），且**默认路径的会话仍以默认角色建立**。
>
> **第四次更新（2026-09-23 第二批，口径已定，仍未实跑）——以下为确定表述，取代上文「待实跑，
> 且可能需要第四次更新」这类含糊说法**：`scripts/meka-session-smoke.mjs`**已按新契约重写**
> （含 order 65 段检查与 WL-11.6 的**新正向口径**），**但未同步 `includeAllBundledSkills` 与
> `meka-design` 这两项期望**（它们**只由 unit 层断言覆盖**，smoke 的期望值里没有它们），
> **且本次未实跑 smoke**（`pnpm desktop:session-smoke` 与 `-- --role 默认角色` 两条都没跑）。
> ⇒ 本表与 WL-11.6 的现行期望按「**脚本已重写、未实跑、且有两个已知未被 smoke 覆盖的项**」读，
> **不得**当作已核对，**也**不要再用「可能需要第四次更新」这种无法判定的措辞。
>
> **（2026-09-23 第二批追加）`--dry-run` 不是安全空跑**：脚本只给 6 处检查加了 `dryRun` 守卫，
> `WL-3.2` / `WL-11.1` / `WL-11.2` / `WL-11.8` **四处没有守卫**，会派发**真实 CDP 鼠标事件并改 hash**；
> §5 里原先「用 `--dry-run` 可只跑前 3 项草稿断言而不建会话」的说法**已按此更正**。
> 另如实注明：**本次交付过程中曾执行过一次 `--dry-run`，按上述事实它并非纯只读**。
> **⚠️ W25 批次更正（2026-09-23，只追加不改原句）**：`WL-3.2` / `WL-11.1` / `WL-11.2` /
> `WL-11.8` **四处现已补上 `dryRun` 守卫**，dry-run 下返回 **`unverified`**（证据串以
> 「`--dry-run：未执行`」开头），**不再伪造 PASS**。⇒ 把 `--dry-run` 说成「只读预览 / 安全空跑」
> **现在成立**，但必须写清：dry-run 下**真正执行的只剩只读检查**（`WL-11.17/退役重绑`：只读库与
> 清单），上述四项是 **UNVERIFIED**。缺口与详情见 §8.8。
>
> **⚠️ 2026-09-29（Meka 最小随包交付；脚本未改，口径必须先对齐）**：`scripts/meka-session-smoke.mjs`
> 里仍硬编码**战斗角色**：`COMBAT_ROLE_ID = 'combat-development'`（脚本 `:415`；其上方 `:409` 的注释
> 还在引用已删除的 `BUILTIN_MEKA_ROLES`）、退役左值表 `RETIRED_BUILTIN_ROLE_IDS`（`:422-429`，含
> `combat-config` / `combat-debug`，而它们当年的重绑目标 `combat-development` 已**没有随包清单**）、
> `combatRoleOf()`（`:448-450`）、项目内置阵容期望（`:875-888`）与「切到战斗角色」的目标选择（`:901-903`）。
> ⇒ **`pnpm desktop:session-smoke -- --role 战斗开发`（或任何落到该角色的分支）现在会自报失败**：
> `declaredRoleSkills()`（`:573-586`）读 `<repo>/apps/desktop/resources/meka/roles/combat-development.json`
> 得到 `null`，而该角色不是共享默认角色 ⇒ WL-11.6 检查 push
> `未找到角色清单 apps/desktop/resources/meka/roles/combat-development.json`（`:1041` + `:1057-1058`）并 FAIL。
> 另有一处**假通过**：`config.workflow` 已不在 main 日志的运行期块里（`:559` 的 `pick('workflow')`
> 取不到 ⇒ 返回 `null`），因此「默认角色绝不带 workflow」这条断言断言的是一个**已不存在的字段**。
> **`scripts/**` 不属本清单的编辑范围**，登记为**待改**（见 §8.12 第 4 条第 7 项）：战斗角色分支应
> **按 `defaultRoleOf()` 重指到共享默认角色**，并删掉 `COMBAT_ROLE_ID` / `combatRoleOf()` /
> 阵容期望里的战斗项，把 workflow 断言改成「运行期配置里**不存在** workflow 字段」。
> **脚本改完并实跑之前，WL-11.1–11.8 一律不得记为通过。**

`pnpm desktop:session-smoke` 用真实鼠标事件从侧栏项目入口建草稿、切角色、发消息，并交叉核对
运行期件（库行 / main 日志 / 技能快照），逐项结论：

| 检查 | 断言的不变量 | 实跑证据 |
| --- | --- | --- |
| WL-11.1 | 真实重挂载后，草稿绑定该项目并默认选中该项目的共享默认角色（`<projectId>-default-role`，由 `pickDefaultMekaRole()` 显式指定，不再只靠 `roles[0]` 排序） | 改动前：`项目=SAGA2 默认角色=通用开发`；**第二次更新（2026-09-23）期望不变：`项目=SAGA2 默认角色=默认角色`（待实跑）** |
| WL-11.2 | 角色选择器列出该项目全部角色，切换后草稿角色随之变化 | 改动前：选项 2 个（通用开发/战斗开发）；**第三次更新（2026-09-29）期望改为：选项与库里角色一一对应、共享默认角色（`<projectId>-default-role`）排第一；随包内置阵容 = 该项目共享默认角色（`saga2-default-role`）**——「通用开发」于 2026-09-23 退役，「战斗开发」的业务清单于 2026-09-29 移出随包（其 DB 行作为孤儿保留，见 WL-20/T2），故**不再是随包内置角色**（**待实跑**） |
| WL-11.3 | 会话行绑定 project/role、工作目录解析为存在的绝对路径、`is_formal=0` | `workspace_kind=meka project=saga2 role=combat-development is_formal=0 workdir=C:/Workspace/saga2/saga2_project` |
| WL-11.4 | Agent 真实跑完一轮并产出回复 | `回复="收到"` |
| WL-11.5 | 角色上下文注入运行期（由运行中会话回显字段行证明；身份判定锚在 `projectId`/`roleId`，`displayName` 可能被模型按输出语言改写，见 §6） | `projectId=saga2 roleId=combat-development displayName="战斗开发"`（该次逐字复述；另一次实测被改写为 `Combat Development`，仍判通过） |
| WL-11.6 | 运行期按角色解析**角色级 MCP / 技能快照含角色声明的技能**（**workflow 已随机制删除：`MekaRuntimeConfig` 上没有该字段，运行期不再解析它**，见 §8.12）；**默认角色正向断言**（2026-09-23 重写口径，smoke 默认路径即命中）：**默认角色确实贡献角色级技能与项目元数据**——`skillsCount > platformSkillsCount`、MCP 集合 ⊇ 平台基线（`mcp-router`）**且** ⊇ 项目 `roleDefaults` 的 provider、快照技能 ⊇ 项目默认技能且总数 > 平台基线（旧口径「`skillsCount === platformSkillsCount`、平台基线外 MCP 为空、快照技能数 === platformSkillsCount」**已作废**，它断言的是「刻意零注入」）；**并断言会话 system 前缀里出现 `[MEKA_PROJECT_REFERENCES]`（order 65）且不含任何 `agents-md` / `rule` 正文**（该项目没有有效规范类元数据时该段不出现——空集合不渲染，这一支另行处理）。**不得**断言 mcp/skills 为空或无快照——Host 平台基线对每个普通 Meka 任务都存在。**⚠️ 本条的战斗角色分支与 workflow 断言已失效，脚本待改，见上文 2026-09-29 块与 §8.12 第 4 条第 7 项** | `workflow=saga2-combat-development-v1 mcp=mcp-router,project-agent skillsCount=2 快照技能=combat-skill-configuration,platform-capabilities`（**2026-09-14 历史证据**；其中 `workflow` 字段与 `combat-skill-configuration` 技能随本次交付消失）。**2026-09-29 起：随包 saga2 基线的 `roleDefaults.mcp` 已清空**（它此前贡献的 `project-agent` 只是 `mcp-router` 的冗余别名，见 `meka-capability-layers.md` §3）⇒ **干净机器上默认角色的 MCP 集合应为 `mcp-router,meka-design`**；本机因项目根 override 仍声明该别名，实跑仍会显示三个 —— 两者都对，差别在 override 而不在基线。 |
| WL-11.7 | 新会话在 Meka 分区该项目容器内，且不在普通「对话」分组内 | `会话在项目「SAGA2」容器内；普通对话分组排除=已核对` |
| WL-11.8 | 同一项目内再次点击新建入口时保留当前草稿已选角色（现行行为，裁决见 §8.2 第 6 条） | 改动前：`fresh 默认=「通用开发」；切到「战斗开发」后同项目重进仍为「战斗开发」`；**第二次更新（2026-09-23）期望不变：`fresh 默认=「默认角色」…`（待实跑）** |

> **2026-11-12 第七轮同步后复跑（权威更新）**：`pnpm desktop:session-smoke` **PASS 11/11**
> （`SESSION_SMOKE PASSED — checks=11 pass=11 fail=0 unverified=0`，日志 `_analysis/wp7-session-smoke3.log`）。
> WL-11.3 = `workspace_kind=meka / project=saga2 / role=saga2-default-role / is_formal=0`；
> WL-11.6 运行期 `mcp=mcp-router,meka-design`、`skillsCount=51`、`platformSkillsCount=1`、`workflow键=不存在`；
> WL-11.17 参考段 4 条、无 `#` 标题行。**同一轮修掉一个会破坏 WL-11.3 的真实缺陷**：
> `NewMakerDraftRoute` 的 Meka 草稿曾**预建一条 provisional dialogue 会话**，使草稿先以非 meka 身份落库/落分组；
> 已改为不预建、绑定由创建路径完整写入（同步报告 §4.5 第 1 条）。`maker-ipc` 的 `send_to_session` create 分支
> 也补回「`'meka'` + project + role」三键一起写（缺一即降级为普通会话，§4.5 第 2 条）。

**同一配置下角色差异必须真实生效**（WL-11.6 的对照证据，2026-09-14 实测）：

| | `general-development`（通用开发） | `combat-development`（战斗开发） |
| --- | --- | --- |
| 运行期 `workflow` | `null` | `saga2-combat-development-v1`（角色清单声明，运行期生效） |
| 运行期 `mcpProviderIds` | `mcp-router, project-agent, meka-design` | `mcp-router, project-agent` |
| 该会话技能快照 | 12 个（含角色声明的 3 个） | 2 个（含角色声明的 1 个） |
| `skillRevision` | `73d69fa9…` | `fd5891aa…` |

> 只验「能建会话」不足以证明角色机制：角色级 MCP 是**按角色取并集**而非全量继承，技能是
> **按角色 + 平台合并后固化到该会话快照**。上表的差异正是这两条的实测对照。
> 角色取值也不是硬编码：`general-development` 的 `mcpProviderIds` 里出现 `meka-design`
> 只能来自该角色清单的 `mcp[0].providerId`。
>
> **就地更正（2026-09-29，不改写上表原值）**：上表是 2026-09-14 的实测快照，其中两个角色
> （`general-development` / `combat-development`）与 `project-agent` 声明**均已不在随包**。
> 上表对照力仍在（「角色级 MCP 按角色取并集」这条不变），但**数值不可当作现行期望**：
> `project-agent` 只是 `mcp-router` 的兼容别名，已从随包基线移除；`workflow` 行整行作废。
> 现行期望以 WL-11.6 行为准。
>
> **时效（2026-09-23）**：上表是 **2026-09-14** 的实测快照，左列的对照角色
> `general-development`（通用开发）**已退役**（行与会话重绑到 `<projectId>-default-role`，
> 包内清单文件已删除），因此这份对照**不可复现、必须重跑**。重跑时左列换成
> `combat-development` 之外的一个**项目自有角色**（或直接用默认角色做「出厂全量」一侧的对照），
> 且默认角色一侧的新期望见 WL-11.6（不再等于平台基线）。上表的 `mcpProviderIds` / 技能数 /
> revision 数字**保留为历史事实，不改写**。
>
> **时效补充（2026-09-29）**：上表的**「运行期 `workflow`」这一行已不可复现** —— `workflow` 字段与
> 整个 workflow 机制（含 `saga2-combat-development-v1`）已删除，右列 `combat-development` 的随包清单
> 也已删除；该行只作历史记录。同批删除的还有它引用的冻结技能（`combat-skill-configuration` /
> `saga2-entry-model`）与另外 7 份随包 SKILL.md。见 §8.12。

> **WL-11.6 的旧反向断言原句（逐字取自 `git show HEAD` 的 WL-11.6 行，已被本批反转，保留备查）**：
> 原文写的是 ——「运行期按角色解析 workflow / 角色级 MCP / 技能快照含角色声明的技能；
> **默认角色反向断言**（仅 `--role 默认角色` 时命中）：`workflow=null`、**`skillsCount ===
> platformSkillsCount`**、**MCP 集合除平台基线（`mcp-router`）外为空**、**快照技能数 ===
> `platformSkillsCount`**。**不得**断言 mcp/skills 为空或无快照——Host 平台基线对每个普通 Meka
> 任务都存在」。
> **这三条等式断言已全部作废**（本节 WL-11.6 现行口径改为**正向**断言：`skillsCount >
> platformSkillsCount`、MCP 集合 ⊇ 平台基线 **且** ⊇ 项目 `roleDefaults` 的 provider、快照技能 ⊇
> 项目默认技能且总数 > 平台基线）。**作废原因**：它们断言的是默认角色「**刻意零注入**」时代的
> 「总集合恰等于平台基线」，而默认角色已改为**出厂全量** ⇒ 等式必然不再成立。
> **此处只保留原句备查**，不改写其所属条目与日期。

> **WL-11.10 的原口径（逐字取自 `git show HEAD` 的 WL-11.10，已被本批反转，保留备查）**：
> 原文第 3 条 bullet 写的是 ——「每个项目的共享默认角色（`<projectId>-default-role`）必须**内置、
> 只读、不可删除**：`meka-role:update` 返回 `MEKA_BUILTIN_READ_ONLY`，渲染侧全部字段 `disabled`
> 且不出现保存按钮。**它不得注入提示词／规则／技能／MCP／项目元数据，也不得 opt-in 项目
> `roleDefaults`；在同一份带 `roleDefaults` 的项目配置下，默认角色解析出的 `promptText` 为空、
> 技能与 MCP 为空，而 `general-development` 仍读到项目默认规则（反向对照，防空跑）。**」
> 原文第 5 条 bullet（自动化锚点）里另有一句「默认角色只读契约：**读清单走内存**、update 抛
> `MEKA_BUILTIN_READ_ONLY`、delete 按内置角色拒绝」，以及「**未自动化**：默认角色的 Light/Dark
> 实机目检与升级库首次启动」。
> **这四处旧口径（零注入、不得 opt-in `roleDefaults`、`promptText` 为空、读清单走内存）已全部
> 反转**；**反转原因**是默认角色改为承接已退役「通用开发」的职能（出厂全量），且面板必须显示
> **展开后的有效清单**（`read-manifest` 从「返回内存 manifest」反转为**配置 IO 路径**，见
> WL-11.10 第 3 条与迁移总账 §11.27 W10/F4）。**本节正文已按新契约重写，此处只保留原口径备查**，
> 不改写任何历史日期条目的日期与结论。

**WL-11.9 「配置不可用」项目必须可识别、可移除**（不变量，2026-09-21 登记）：

- 非内置项目读不到有效配置（`.meka/project.json` 缺失／不可读／非法）时，项目投影必须
  `configUnavailable === true`。**不得**把它降级成一个字段齐全、看起来正常的项目——那会让
  `listProjects` 的兜底分支永不执行，并把问题推迟成一个用户在界面上无法自救的死胡同
  （见迁移总账 §6.48）。
- 列表侧：项目卡片显示「配置不可用」标识，副标题改用注册路径（此时描述已不可信）。
- 详情侧：失败分支必须给出原因、下一步和「移除项目注册」出口；内置项目（`isBuiltin`）
  不提供该出口。删除仍只删注册行，`sessions.meka_project_id` 保留（WL-3.2 的历史软引用
  语义不变），因此**不得**把“顺手清理会话引用”当成修复的一部分。
- 注册行 `name` 只作显示兜底，必须写用户可见名称；不得写入生成的 cuid。

**WL-11.10 项目/角色编辑的「有变更才出现保存/取消」与共享默认角色**（不变量，2026-09-22 登记；
**注入部分 2026-09-23 反转重写**；**落盘侧「只留开关、不枚举 id」2026-09-23 追加，见第 7 条**）：

- **保护的不变量**：
  1. 项目详情与角色详情在草稿相对上次读取／保存的有效值**没有变更**时，**不得**渲染“保存”或
     “取消”；有变更时两者同时出现。判断必须对属性键序不敏感（草稿由项目文件、项目行、元数据
     列表多源拼装），否则同值不同键序会误判成“有变更”而让按钮常驻。保存成功后必须把服务端返回的
     文件安装为新的有效值，使按钮立刻回到未编辑状态；取消必须恢复有效值且不写库。
  2. 每个项目的共享默认角色（`<projectId>-default-role`）必须**内置、只读、不可删除**：
     `meka-role:update` 返回 `MEKA_BUILTIN_READ_ONLY`，渲染侧全部字段 `disabled` 且不出现保存
     按钮；删除守卫仍是「所有 `is_builtin = 1` 都不可删」。它仍必须对**所有**已登记项目存在。
  3. **注入部分（2026-09-23 由「零注入」反转为「出厂即全量」）**：默认角色 manifest 置
     `useProjectDefaults: true` + `includeAllProjectMetadata: true` + **`includeAllBundledSkills: true`**，
     因此承接项目 `roleDefaults` 与项目当前**全部有效**元数据（项目侧 `enabled === false` 仍优先排除），
     并把 `resources/meka/skills/**` 扫到的**全部内置 catalog skill**纳入本角色；`skills` / `rules` /
     `promptFragments` / `projectMetadataSelection` 的显式列表**刻意留空**（避免两套来源漂移），
     但 **`mcp` 不空**——它显式声明 `{ id: 'meka-design', providerId: 'meka-design' }`
     （项目侧推不出这条 provider，退役角色原先 pin 的正是它）。**第三个开关的理由**：退役的
     `general-development` 曾**显式 pin 3 个内置 skill 与 `meka-design`**，只覆盖项目侧元数据会
     **静默丢掉那部分能力面**。**规范类元数据（`agents-md` / `rule`）的正文不得内联**：只以
     「**作用范围 + 绝对路径 + 描述**」的形式经 order 65 段 `[MEKA_PROJECT_REFERENCES]` 投递，
     正文由 Agent 在工作涉及该目录时用原生 read 工具按需读取（描述必须**确定性**产出，不得由模型
     生成）。**该段禁止句只约束规范文件**（`AGENTS.md` / `.cursorrules` / `rules.md`）：
     **技能正文 `SKILL.md` 不受限**，它走 harness 原生 catalog、正文必须按需读取——把 `SKILL.md`
     也圈进禁止句会与技能通道正面矛盾（初版从 WL-15 的「只读这一份冻结正文」语境搬运、语义被放大，
     2026-09-23 修正）。**`roleDefaults.rules[].text` 仍有内联通道**，属「角色默认提示词」而非 `rule`
     元数据，合并后内联进 order 70，是这条契约的**显式例外**：对外只能说「**元数据通道**零规范正文
     内联」。默认角色**不得带 `workflow`**、**不得注入任何战斗 promptFragments**（注入层进入战斗
     的唯一判据是 `runtime.workflow === 'saga2-combat-development-v1'`）。
     > **2026-09-29 更正**：`workflow` 字段与「注入层进入战斗」的整条判据已随 workflow 机制删除 ⇒
     > 这两句现在是**结构性恒真**（`MekaRuntimeConfig` 上根本没有 `workflow`，注入层也没有战斗分支），
     > 它们不再需要作为「运行期必须断言」的项去守；保留原句是因为它仍是「默认角色=零业务契约」这一
     > 设计意图的最短表述。
     **`meka-role:read-manifest` 现在是「有效清单」**（2026-09-23 反转，上一版「对默认角色直接返回
     内存 manifest、不做运行期展开」的说法**已作废**）：面板读清单对带展开开关的角色走
     `expandRoleManifest`，**复用运行期那几个既有纯函数**按同一顺序展开
     （`mergeMekaProjectRoleDefaults` → `resolveRoleProjectMetadataSelections` →
     `resolveBundledSkillSelections`，**没有第二套展开逻辑**）。它因此是**配置 IO 路径**，但 IO 被
     **flag 门**限制在 opt-in 角色（三个开关任一为 true 才读项目配置；不命中 ⇒ 零额外 IO 直接返回），
     且**失败时三层回退、不抛错**：① flag 门不命中；② 项目配置不可用 ⇒ 返回角色自身 manifest；
     ③ 展开抛错 ⇒ `log.warn` + 返回角色自身 manifest。该路径**不读 skill 正文**（只要 id 清单），
     结果**只服务面板呈现**，不写库、不落盘、不参与运行期解析。
  4. **反向对照（防空跑，2026-09-23 换对照物）**：同一份带 `roleDefaults` 的项目配置下，必须能
     观察到默认角色**确实**贡献了角色级技能与元数据（展开后技能数 > 平台基线），**同时**确认
     规范类正文一个字节都不在会话 system 前缀里（只有 order 65 的路径+描述清单）。
     **对照角色改用 `combat-development` 或一个项目自有角色**——`general-development`（通用开发）
     已于 2026-09-23 退役（行与会话重绑到 `<projectId>-default-role`、包内清单文件已删除），
     不再能充当对照物。
     > **2026-09-29 追加**：`combat-development` 也**不再能充当对照物** —— 它的随包清单已在本次交付删除，
     > 存量的 `is_builtin=1` 孤儿行在读取时由 **T2**（WL-20）回落到该项目默认角色 ⇒ 它与默认角色
     > 解析出**同一份清单**，对照恒等于空跑。可行的对照物只剩：**项目自有角色**（
     > `<project-root>/.meka/project.json` 的 `builtinRoles` / `meka-roles/<id>.json`）、或
     > **挂载了插件技能等额外技能来源**的角色。
  5. **只读面板必须显示「有效清单」，并让「出厂全量」可见**（2026-09-23 扩写）：
     - 面板拿到的必须是**展开后的有效清单**（见第 3 条的 `read-manifest`），否则空的显式列表会被
       读成「这个角色什么都没有」——那正好是旧契约的语义，与现状相反。
     - 来源徽标按开关逐个渲染，**三个**都要有：`useProjectDefaults` → 「已继承项目默认值」、
       `includeAllProjectMetadata` → 「已包含全部项目元数据」、`includeAllBundledSkills` →
       「已包含全部内置技能」（`i18n` 键 `meka.roleInheritsProjectDefaults` /
       `meka.roleIncludesAllProjectMetadata` / `meka.roleIncludesAllBundledSkills`）。
     - 说明句必须用「**带以上标记的条目…**」**指代上方徽标**，**不得**再说「以下条目」：列表里
       继承项与显式项是**混排**的，指代整个列表是错的。
     - 说明句的**只读分句按 `roleReadOnly` 二选一取键**（`meka.roleInheritedSourcesNote` 带
       「本角色只读」/ `meka.roleInheritedSourcesNoteEditable` 不带）。**理由**：**复制默认角色
       会保留三个开关**（renderer 的 `roleFileForCreate` 只剥 `id` / `name` / `projectId`），
       而**副本是可编辑的**——把「本角色只读」绑在开关上会对副本说假话。这是一条**按角色可编辑性
       取措辞**的不变量，不是文案偏好。
     - **W25 批次语义修正（2026-09-23）**：这两句现在写「来自**项目配置或应用内置技能目录**、
       随**项目或应用版本**变化」。原文只说「项目配置」——对第三枚「已包含全部内置技能」徽标
       **说错了**（内置 catalog 技能来自包内 `resources/meka/skills/**`，不来自项目配置）。
       可编辑变体（`…Editable`）另给出「**取消勾选即可排除对应条目**」的指引，与下面第 8 条的
       「只有 `enabled: false` 才是有效排除」一致。五语（zh-CN / zh-TW / en / ja / ko）均已改。
  6. 该行必须对**所有**已登记项目存在（内置项目由启动播种收敛，用户新建项目在创建时立即建行），
     且播种的冲突子句只在 `is_builtin = 1` 时生效，不得接管用户自有的同名角色行。**唯一的例外
     是派生 id 已被用户自有行占用**：此时 upsert 静默跳过，该项目没有默认角色——这是刻意的
     「宁可不建，也不夺用户的行」，不是缺陷（见下条锚点）。
   7. **「展开只用于显示」的落盘契约（2026-09-23 追加，配第 3 条的 `read-manifest` 反转）**：
      面板读到的是**展开态**，但**落盘必须保持「开关即真相、不枚举 id」**——磁盘上的角色清单只留
      三个开关，不写派生条目。`createMekaRole`（官方文案引导的「复制默认角色成项目角色」路径）与
      `updateMekaRole`（自定义角色分支与 `builtinRoles` 项目文件分支共用同一份 manifest）都必须
      **在 `normalizeMekaRoleManifest` 之前**调 `stripSelectAllDerivedEntries`
      （`meka-projects/runtimeConfig.ts` 的纯函数；IO 门与降级在 `localDb/ipc/mekaRoles.ts` 的私有包装
      `stripSelectAllDerivedForSave` 里）：三开关全非 `true` ⇒ 零 IO / 零 catalog 扫描原样返回；否则以
      「开关不变、四个列表清空」的清单走**与运行期同一条**展开漏斗得到 `derived`，只删「与 `derived`
      同 key 且 `isDeepStrictEqual`（深度相等）」的项；**不等价条目一律保留**——作者改 `enabled: false`
      或改任何字段就是**精确排除意图**，`derived` 里没有的 key（作者新增项）同样保留；**除四个列表之外，
      `prompt` 上由项目 `roleDefaults.promptFramework` 派生的前缀**（2026-09-23 第二批修复）也要剥——
      只对 `useProjectDefaults === true` 生效：`prompt === framework` ⇒ 作者 own 为空 ⇒ 写回空串；
      以 `framework + '\n\n'` 开头 ⇒ 剥掉该前缀；其余（作者改写过的前缀、framework 为空/纯空白）原样
      保留；剥掉后运行期会**再前置一次** ⇒ 有效 prompt 与第一次展开**逐字相等**（幂等，「打开面板 →
      保存」不再每次叠一份 framework）。剩下的字段（`policyProviderRefs` / `displayName` /
      三个开关本身…）不动 —— **原文这里还列过 `workflow`，该字段已随 workflow 机制删除（2026-09-29）**。**项目导入/克隆路径**（`localDb/ipc/mekaProjects.ts` 的角色克隆循环）写进新
      项目文件 `builtinRoles` 的那份快照同口径剥离（用当前作用域的 `file` 作 projectFile；**不得**改用
      需要读盘的 `stripSelectAllDerivedForSave`）。
      **降级契约**：项目配置 / catalog 取不到或抛错 ⇒ `log.warn` + **原样落盘，保存不得因此失败**。
      **反向（失败半径，正是物化会重新引入的 P1）**：物化会把全量展开项变成「作者显式选择」而
      fail-closed（运行期 `explicitMetadataKeys` 取自角色清单自己声明的 `projectMetadataSelection`）
      ⇒ 项目里任何一个无法解析的第三方 `SKILL.md` / `.mcp.json` 都会把该角色**新建会话**顶成
      `INVALID_PARAMS`（F1 回归，见 WL-11.17 第 7 条）。
      **维护不变量**：新增 select-all 开关或新增可派生列表时必须同步 `stripSelectAllDerivedEntries`
      的列表与 key 口径（skills `isLegacySkill ? id : skillId`、metadata `metadataKey`、
      rules `rule.id`、mcp `entry.id`）——**漏加不报错，只会静默失去剥离**。
   8. **派生行不可删除：`derivedEntryKeys` 展示字段（2026-09-23 W25 批次落地）**：
      `meka-role:read-manifest` 在**展开确有派生项时**额外返回一个**只用于展示**的字段
      `derivedEntryKeys: { rules, skills, mcp, metadata }`（源码 `localDb/ipc/mekaRoles.ts` 的
      `MekaRoleDerivedEntryKeys` / `derivedEntryKeysOf` / `hasDerivedEntryKeys`）。算法 = 以
      「开关不变、显式列表清空」的清单跑**同一个** `stripSelectAllDerivedEntries`，**取展开态与
      剥离结果的差集**（key 口径与剥离函数一致：rules `rule.id`、
      skills `isLegacySkill ? id : skillId`、mcp `entry.id`、metadata `metadataKey`）；
      **无派生项时该字段整体不出现**（保持旧形状）。两条降级路径（flag 门不命中 / 项目配置或
      catalog 取不到）返回存储的 manifest，同样**不带**该字段。
      - **它解决的是什么**：派生行在每次解析时都会被运行期 `mergeMekaProjectRoleDefaults`
        （以及元数据 / catalog 展开）**重新加回** ⇒「删除」只改草稿、保存后行还会回来
        （删了等于没删）。面板据此**对派生行不渲染删除按钮**，只保留勾选框。落地四处
        （`MekaProjectRoleEditorRoute.tsx`）：**rules**（`!roleReadOnly &&
        !derivedRuleKeys.has(ruleItem.id)`）、**mcp**（`!disabled &&
        !derivedEntryIds.has(entry.id)`）、**技能 legacy 项**（`!disabled &&
        !derivedSkillKeys.has(item.skillId)`）与**技能未识别/普通项**（`!disabled &&
        !derivedSkillKeys.has(item.id)`）。同文件里项目 `roleDefaults` 编辑区的两个同名
        `Trash2` 按钮**不属于**这四处（那是项目配置编辑，不是角色派生行）。
      - **唯一有效的排除方式是勾选框的 `enabled: false`**：这样的条目与派生条目**不深度相等**，
        因此会被 `stripSelectAllDerivedEntries` 保留下来。
      - **该字段绝不落盘**：`normalizeMekaRoleManifest`（`meka-projects/projectConfig.ts`）是
        **白名单式重建**，即使 payload 带着它也不会写盘；`update` 与 `create` 两条写盘入口
        各有用例锁住（`mekaRoleSelectAllPersistence.test.ts` 第 4 组
        `derived entry keys are reported for the panel and never persisted`，3 条）。
      - **本条取代**「派生行仍渲染删除按钮 = 已知坏交互、本批不修」的旧登记（迁移总账 §11.27
        的 B7）：W25 已按「对派生项裁剪删除入口」这一修法方向落地。**仍需人工目检**——
        **Light / Dark 两种模式都未目检**，本次也未跑任何门禁。
- **代码锚点（2026-09-29 Meka 最小随包交付后逐条打开文件复核；`runtimeConfig.ts` 与 `mekaRoles.ts`
  本批被改动最多，行号只是快照，引用时以符号名为准）**：
  `apps/desktop/src/shared/meka-projects.ts:155`（`mekaDefaultRoleId`）、
  `:186-213`（`mekaDefaultRoleManifest`：三个开关 + `mcp: [{meka-design}]` + 两段 prompt，
  `includeAllBundledSkills` 在 `:203`、`MEKA_DEFAULT_ROLE_PROMPT` 常量在 `:168-170`、
  `prompt` 赋值在 `:204`）、
  `:360-363` / `:372-377`（固定目标映射表与 `<projectId>-default-role` 别名表的**分工**）、
  `:437` + `:520-566`（`seedBuiltinMekaProjects` 的播种顺序：默认角色行 → `backfillSessions`
  （`:468`）→ 别名重绑 / 删行 → 固定映射，顺序是承重的：先建行再重绑，否则删行会让
  `ON DELETE SET NULL` 清空会话角色列；**重绑语句在 `:513`，带
  `AND meka_project_id IN (SELECT id FROM meka_projects)` 守卫**）、
  `localDb/ipc/mekaRoles.ts:614-631`（`readRoleManifest`：三个内置分派都过
  `expandRoleManifest`，**内置清单缺失时走 `readBuiltinRoleManifestOrProjectDefault`（T2）**）、
  `:315-378`（`expandRoleManifest`：flag 门 + 三层回退 + `log.warn`）、
  `:516`（update 对默认角色抛 `MEKA_BUILTIN_READ_ONLY`）与 `:565`（delete 的内置行守卫）；
  `meka-projects/runtimeConfig.ts:725-741`（`resolveRoleFile` 的默认角色分支**不是「零注入」
  短路**，返回后仍走 `mergeMekaProjectRoleDefaults` → `resolveRoleProjectMetadataSelections`
  的完整漏斗；**其余内置角色走 `readBuiltinRoleManifestOrProjectDefault` 的 T2 回落**；
  `upgradeLegacyBundledWorkflowRole` / `migrateSAGA2CombatRoleSkills` 与两段 SAGA2 内存迁移
  **已整体删除**）、`:585-594`（`resolveBundledSkillSelections`：
  `includeAllBundledSkills` 的唯一展开点，运行期与面板共用）、`:410-431`（`projectReferenceScope`
  的 `..` / 绝对路径校验）、`:438-457`（描述派生）、`:460-467`（`compareProjectReferences` 的确定性
  排序）、`:910-921`（`agents-md` / `rule` 分支：**只写 `projectReferences`**，F3 内联分支已删除）、
  `:967-982`（容错边界 catch：全量展开项跳过并 `log.warn`，显式选择项继续上抛）、`:1000`
  （按确定性顺序返回）、`:876-884`（`itemType` 穷尽性与路径契约校验，在容错边界之外，任何来源都抛）；
  `meka-injection/mekaResolvePlan.ts:357-362`（order 65 推入，空集合不入 plan）、
  `meka-injection/mekaPrompts.ts:55-73`（段文本唯一常量，marker 在 `:35`）；
  `meka-projects/metadataScanner.ts:145-171`（上限与折叠、首句）、`:186-228`
  （frontmatter / 正文探测）、`:230-282`（`describe` 对 `agents-md` / `rule` 走新分支）；
  `meka-projects/projectConfig.ts:309-376`（`normalizeMekaRoleManifest` 白名单式重建，
  `includeAllBundledSkills` 透传在 `:371-373`）、`:545-548`（退役 id 并集）与 `:559-560`
  （「只对 saga2 生效」的过滤作用域）、`:550-576`（`mergeBundledRoleFallbacks`，其
  `includeAllProjectMetadata` 回填分支当前不可达但刻意保留）；
  `localDb/ipc/mekaProjects.ts`（导入路径**不跑**退役过滤 ⇒ 旧角色被克隆成新 id、`is_builtin=0`、
  显示名仍是「通用开发」的自定义角色，属用户数据必须保留）；
  `renderer/features/cc-agent/MekaProjectRoleEditorRoute.tsx:608`（`InheritedRoleSourceBadge`）/
  `:633-679`（`InheritedRoleSourcesNotice`：三个徽标 + 按 `roleReadOnly` 二选一取键）、
  `:161-169`（`roleFileForCreate` 只剥 `id` / `name` / `projectId` ⇒ 副本保留开关但可编辑）、
  `:1942-1949`（`selectionReadOnly` 恒 `false` ⇒ `roleReadOnly ≡ isMekaDefaultRole`）。
  **第 7 条的锚点（2026-09-29 Meka 最小随包交付后重核）**：
  `localDb/ipc/mekaRoles.ts:380-405`（`stripSelectAllDerivedForSave`：flag 门 + 「取不到即原样落盘」
  的降级）、`:472` 与 `:509`（两条写盘入口的调用点，都在 `normalizeMekaRoleManifest` **之前**）、
  `:252-278`（`derivedEntryKeysOf`）与 `:279-291`（`hasDerivedEntryKeys`）；
  `meka-projects/runtimeConfig.ts:646-723`（`stripSelectAllDerivedEntries`）、`:605-615`
  （`withoutDerivedEntries` 的 `isDeepStrictEqual` 判据）、`:597-599`（`skillSelectionKey`）、
  `:787-789` 与 `:868`（`explicitMetadataKeys` 快照与 `isExplicitSelection` 判据）、
  `:802-804`（`roleDefaults.rules[].text` 的内联通道——**仍在**，是该契约的显式例外）；
  回归锁 `meka-projects/__tests__/mekaRoleSelectAllPersistence.test.ts`（**23 条 `it` / 4 个
  `describe`**，W25 逐条重数；逐组为 6 / 7 / 3 / 7）。**一律以文件实际为准。**
  > **锚点漂移更正之四（2026-09-29 Meka 最小随包交付，本条取代上面三条「漂移更正」）**：
  > 上面三条注（更正 / 之二 / 之三）给出的 `runtimeConfig.ts` / `mekaRoles.ts` 行号**全部过期** ——
  > 本次交付把 workflow 机制、两段 SAGA2 内存迁移、`inlineProjectDocumentation` 内联分支与
  > `upgradeLegacyBundledWorkflowRole` 从 `runtimeConfig.ts` 整体删除，行号整体前移。
  > 因此上面正文（以及三条更正注）里的 `inlineProjectDocumentation`、`resolveRoleFile :855-880`、
  > `migrateSAGA2CombatRoleSkills`、`mekaCombatPrompts.ts` 等锚点**已不存在或已改名**
  > （段文本文件现为 `mekaPrompts.ts`）。**其余未被本注逐条列出的 `runtimeConfig.ts` /
  > `mekaRoles.ts` 锚点，一律打开文件按符号名重新核对，不要沿用任何旧数字。**
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects src/main/localDb/__tests__/builtinMekaSeed.test.ts`
  （`mekaDefaultRole.test.ts` 的只读契约与出厂清单形状、`runtimeConfig.test.ts` 的两条纯展开函数、
  `runtimeConfig.projectReferences.test.ts` 的生产侧 `projectReferences` 契约、
  `projectConfig.test.ts` 的 `normalizeMekaRoleManifest` 透传、`mekaProjectsImport.test.ts` 的导入
  保留同名克隆角色、`builtinMekaSeed.test.ts` 的播种顺序 / 重绑守卫与「派生 id 被用户自有行占用时
  不得接管」）；
  `pnpm --filter desktop exec vitest run src/renderer/features/cc-agent/__tests__/MekaProjectRoleEditorRoute.test.tsx`
  （只读面板、三种来源徽标与按 `roleReadOnly` 二选一的说明句，以及
  `Meka role switch-derived entries cannot be removed` 一组；**25 条 `it` / 5 个 `describe`**，
  W25 逐条重数）；
  **`pnpm test:db`**（必跑：`builtinMekaSeed.test.ts` 在 `unit` 层被排除、
  被 `scripts/test-workspaces.config.mjs` 归入 `status: 'manual'` 的 `db` 层 ⇒
  `pnpm test:unit:related` / `pnpm test:unit` 都不执行它；默认角色的建行、**F2 重绑守卫**与
  删除守卫只有这一层在守。**W25 终核更正：CI 会执行它**——见下方「tier 提醒」的 CI 段）；
  `pnpm --filter desktop run typecheck`。
  **W25 批次补计数**：`mekaDefaultRole.test.ts` **7 条 `it` / 2 个 `describe`**（含
  `Meka role manifest read expansion` 一组 4 条）、`builtinMekaSeed.test.ts` **11 条 `it`**、
  `runtimeConfig.projectReferences.test.ts` **19 条 `it`**、`runtimeConfigProjectFiles.test.ts`
  **7 条 `it`**（均为逐条重数）。
  **门禁状态**：用例期望**已同步**（含只读面板的来源标识断言），但**本批没有执行任何门禁**，
  上述命令在本批**一次都没跑**（见 §8.5）。
  > **⚠️ 2026-09-29（Meka 最小随包交付）：这条命令当前会红，且不是「期望未同步」而是「测试侧尚未清理」。**
  > 该 glob `src/main/meka-projects` 会收进 `__tests__/combatWorkflowPolicy.test.ts` /
  > `combatServerCapabilityState.test.ts` / `combatEnvironmentGate.test.ts`（**被测模块已删除**），
  > 而 `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 仍 `import` 已删除的
  > `resources/meka/roles/combat-development.json` 并断言内置阵容 = `['saga2-default-role',
  > 'combat-development']`。**这些都必须由交付方在本次一并清理**（见 §8.12 第 4 条）；
  > 清理完成前，本条**不得记为通过**，`pnpm --filter desktop run typecheck` 同样会红。
  > **tier 提醒（2026-09-23 增补，防「有覆盖」被读成「CI 真跑」）**：本批核心的
  > `projectReferences` 生产侧断言**已从没有 tier 归属的
  > `src/main/meka-projects/__tests__/runtimeConfig.integration.test.ts` 移到 unit 层的新文件
  > `src/main/meka-projects/__tests__/runtimeConfig.projectReferences.test.ts`**（真实
  > `resolveMekaRuntimeConfig` + 临时目录夹具，16 条 `it`；**W25 批次终核为 19 条**）。原因是 desktop 的 `unit` 层 exclude 里写着
  > `**/*.integration.test.ts`，而 desktop **没有 integration tier**（tiers 只有 unit /
  > git-integration / e2e / db / migration / db-perf / guard）⇒ 那个 `*.integration.test.ts` 在
  > `test:unit` / `test:unit:related` / `test:db` / CI 里**都不会被执行**。
  > **（2026-09-23 第二批更正，取代原先「只有全量 `test:all` 才可能碰到」的说法）**：用 runner 自己的
  > `selectFilesForTier` / `discoverTestFiles` 实测，该文件的 `matchedTiers = (NONE — never runs)` ——
  > desktop 的 **7 个 tier 没有任何一个**的 include 匹配 `*.integration.test.ts` 后缀，而 `--all`
  > 只是把 manual tier 纳入、并不放宽 include ⇒ **`test:all` 同样不执行它**。
  > **唯一执行途径**是人工 `pnpm --filter desktop test`（无参全量，会收 standard project）
  > 或显式 `vitest run <路径>`。⇒ 该文件里的用例（含本批新增的那些）**在本批与 CI 中都不会被执行**，
  > 只能当作**纯代码级证据**，**不可当作已验证**。
  > **末态更正（2026-09-23，文档同步进行中该交付又被改动）**：
  > ① `src/main/meka-projects/__tests__/runtimeConfig.integration.test.ts` **已不再存在**
  > （本次核对该目录时文件清单里没有它：该文件**已于 2026-09-23 更名为**
  > `runtimeConfigProjectFiles.test.ts`；另一部分生产侧断言被拆到 unit 层的
  > `runtimeConfig.projectReferences.test.ts`）。
  > ② `runtimeConfig.projectReferences.test.ts` 的 `it` 数**已从 16 增至 19**（本次逐条计数）。
  > ③ 上面「`test:all` 也不执行 `*.integration.test.ts`」的**机制结论仍然成立**（desktop 7 个 tier
  > 无 include 匹配该后缀），但它已不再是本批核心断言的落点 —— 本批核心断言现在就在 unit 层的
  > 那两个新文件里，**会**被 `test:unit:related` / CI 执行（前提是文件真的被 glob 覆盖）。
  > ④ 上述三点都发生在**本次文档同步过程中**，属**本批末态**；数字以文件实际为准。
  > ⑤ **W25 批次终核（新增事实，2026-09-23）**：`runtimeConfigProjectFiles.test.ts` 已用 runner
  > 自己的 `selectFilesForTier` 逐 tier 实测命中 desktop **`unit`(required) tier** ⇒ 它**会**被
  > `pnpm test:unit` / `pnpm test:unit:related` 与 CI 的 unit 分片执行。`git mv` 改名（而不是新建
  > 一份）的**唯一目的**就是这一点：旧名 `runtimeConfig.integration.test.ts` 原先「7 个 tier 无一
  > include 匹配该后缀、连 `test:all` 都不执行」。旧名路径实测**仍为 `NO TIER`**（文件已不存在）。
  > 计数：`runtimeConfigProjectFiles.test.ts` = **7 条 `it`**；
  > `runtimeConfig.projectReferences.test.ts` = **19 条 `it`**（两者均为 W25 逐条重数）。
  > 因此引用「有覆盖」时必须指明**是哪一层的文件**：unit 层的新文件才是提交前门禁与 CI 真跑的那一份。
  > 附带提醒：`builtinMekaSeed.test.ts` 位于 `src/main/localDb/**`（被 `unit` tier 排除）
  > 且被归入 `status: 'manual'` 的 `db` 层 ⇒ `test:unit` / `test:unit:related` 不执行它。
  > **（2026-09-23 晚些时候的事实更正）CI 现在会跑它**：`.github/workflows/ci.yml` 的
  > 「Run companion database regressions」步骤（linux shard 1 与 windows shard 1 各一处）
  > 已把 `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 加进写死路径清单。
  > ⇒ 准确表述是「**`test:unit` 与提交前 `test:unit:related` 不跑它；CI 通过那条写死路径跑它；
  > 本地要复现必须显式 `pnpm test:db` 或显式 `vitest run <该文件>`**」。
  > **本条与 §8.5 里「必须显式 `pnpm test:db`，否则 CI 也不跑」的旧口径冲突时，以本条为准**
  > （该 CI 改动发生在本次文档同步进行中，属本批末态）。
  > 因此**只读契约的守护测试刻意放在
  > `src/main/meka-projects/__tests__/`**（unit tier），以免该不变量在 CI 与提交前门禁里无人守护。
  **第 7 条的回归锁（2026-09-23 追加）**：`src/main/meka-projects/__tests__/mekaRoleSelectAllPersistence.test.ts`
  （**本轮逐条重数（2026-09-23，打开文件数 `it(`）为 20 条 `it` / 3 个 `describe`**：
  `stripSelectAllDerivedEntries` 6 条 + `select-all persistence at the write boundaries` 7 条 +
  `derived prompt framework is stripped before it can stack up` 7 条。**此前登记的「19 条（原 12 条 +
  第二批 7 条）」与本次重数不符** —— 该文件在本批中仍被继续编辑，**一律以文件实际为准**）
  > **W25 批次终核（2026-09-23，只追加不改写上面的原句）**：该文件在本轮**又增至 23 条 `it` /
  > 4 个 `describe`** —— 新增第 4 组
  > `describe('derived entry keys are reported for the panel and never persisted')`（3 条），
  > 锁住 `meka-role:read-manifest` 的展示字段 `derivedEntryKeys` 与「绝不落盘」两条写盘入口。
  > 逐组为 6 / 7 / 3 / 7。
  就在上面那条 `src/main/meka-projects` glob
  的覆盖范围内，属 **unit 层**。它**刻意
  不放在被测模块旁边的 `src/main/localDb/ipc/__tests__/`**：desktop `unit` tier 的 `exclude` 含
  `src/main/localDb/**`（`scripts/test-workspaces.config.mjs:161`），而 `db` tier 是
  `status: 'manual'`（同文件 `:190-201`）⇒ 放在那里**提交前门禁（`pnpm test:unit:related`）与 CI
  都不会执行**，等于没有这条 P1 回归锁。先例与逐字理由见
  `apps/desktop/src/main/meka-projects/__tests__/mekaDefaultRole.test.ts:22-26`（同样 mock
  `../../localDb/client/current.js`、同样驱动真实注册的 IPC handler，因此留在 unit tier）。
  **门禁状态**：该文件**本次也没有实跑**（本批未执行任何门禁）。第二批（2026-09-23 `prompt` 修复）
  **为取证单独实跑过这个文件**：`pnpm --filter desktop exec vitest run
  src/main/meka-projects/__tests__/mekaRoleSelectAllPersistence.test.ts` ⇒ **19 passed / 0 failed**
  （同时为取证跑了 `mekaProjectsImport.test.ts`：6 passed，用于确认克隆路径改动不破坏导入；
  两条都是**定向取证，不是门禁**）。**提交前门禁与 CI 仍未跑**。
  > **W25 批次补充（只追加不改写上面的取证记录）**：该 19 passed 对应的是**文件还在 19/20 条时**
  > 的状态；该文件此后继续被编辑到 **23 条**，因此**当前条数下仍然没有实跑证据**。W25 批次
  > **同样未跑任何门禁**。
- **实机验证**：`pnpm desktop:session-smoke` 与 `pnpm desktop:session-smoke -- --role 默认角色`
  （见上文「待重跑」块：WL-11.1 / WL-11.2 / WL-11.6 / WL-11.8 的第三次期望更新）。
  **本批未跑（未验证）**：两条命令都没执行；另需目检默认角色面板只读且**显示**「出厂全量」来源标识
  （**三个**徽标齐全）、说明句按副本可编辑性取到不带「本角色只读」的那一句，以及会话 system 前缀里
  只有 order 65 的路径清单而没有规范类正文。**Light / Dark 两种模式的目检未做**（未声称复用既有
  主题即等于已验证）。
- **第 7 条新增的语义验收项（2026-09-23 追加，可实跑判据）**：
  1. **正向（落盘只留开关）**：在面板里保存一个带 select-all 开关的角色——**含「复制默认角色」得到的
     副本**（这是官方文案引导的路径）——重开面板后**勾选状态不变**，但**磁盘上的角色清单只留开关、
     不含派生条目**：自定义角色看 `<userData>/meka-roles/<id>.json`，`builtinRoles` 分支看项目
     `.meka/project.json` 里对应的 role 条目（两条入口共用同一条剥离逻辑）。
  2. **反向（失败半径，物化会重新引入的 P1/F1）**：在项目里放一个**无法解析的第三方 `SKILL.md`**
     （frontmatter 非法）或**声明不全的 `.mcp.json`**，该角色的**新建会话不得失败**。若保存把展开态
     物化成了显式选择，这一项就会以 `INVALID_PARAMS` 转红——这条正是第 7 条的判据本体。
  3. **降级**：项目配置不可读（或 catalog 不可扫）时保存仍成功，清单**原样落盘**（`log.warn`，不抛错）。
  **取证状态（如实登记）**：上述正向 / 反向 / 降级**目前只有 unit 层代码与用例声明，没有实机复跑**；
  面板往返后的勾选状态目检、磁盘清单目检、以及「坏文件不顶掉新建会话」的实机观测**均未执行**。
  它们同样未被 `pnpm desktop:session-smoke` 覆盖：该脚本不驱动角色面板的保存流程，也不断言保存后的
  落盘清单形状（它只读角色列表、包内 `resources/meka/roles/<id>.json`、项目配置与会话运行期配置）。

**WL-11.11（已退役：2026-09-29 Meka 最小随包交付）**

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「战斗请求的两请求类（`single-skill` /
> `table-scope`）与『启发式不得产生 confirmed』」，它是 **workflow 机制 + 内置提示词正文**的组成部分，
> 已整体删除。退役原因与同批条目一览见 **§8.12**。
>
> - **删除内容**：`mekaCombatRequestScope` 分类、`COMBAT_CURRENT_TARGET_DEMONSTRATIVE_PATTERN` 等
>   战斗正则、`suppressTableScopePatchForConfirmedBinding`、用户提示里的技能 ID 补丁、成员清单
>   （A4：`recordCombatScopeSkillIds` / `COMBAT_SCOPE_SKILL_IDS_LIMIT`）、会话级状态镜像（A3）、
>   卡片答案审批（D8）与其 `register.ts` 交互 resolve 消费点，以及承载它们的
>   `mekaCombatPrompts.ts` / `combatWorkflowPolicy.ts` / `combatServerCapabilityState.ts`。
> - **原始正文里的语义验收步骤、自动化锚点与「未实机验证」登记全部作废**：它们指向的文件、工具与
>   用例已不存在（或已失效），**不得据此条目执行任何验证**。
> - 历史正文（2026-09-22 至 2026-09-23 的逐轮登记）保留在 Git 历史上；本批交付记录见迁移总账 §11.32。

**WL-11.12（已退役：2026-09-29 Meka 最小随包交付）**

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「`[SAGA2_PROJECT_PATHS]` 项目参考路径注入与
> 策略层精确路径白名单」，它是 **workflow 机制 + 内置提示词正文**的组成部分，已整体删除
> （`resolveCombatProjectRefPaths` / `combatProjectPathsPrompt` / `mekaCombatProjectRefPaths` /
> `combatEvidenceBasisPatch` / 表范围服务器派发边界全部随三个文件删除）。退役原因与同批条目一览见
> **§8.12**；原始正文里的语义验收步骤与自动化锚点**全部作废**，不得据此条目执行任何验证。
> **注意区分**：本次交付**保留**的是**通用**的项目参考投递段 `meka.project-references`（order 65，
> 投递「作用范围 + 绝对路径 + 描述」），其不变量与锚点见 **WL-11.17**；它是平台机制，不是战斗白名单。


**WL-11.13（已退役：2026-09-29 Meka 最小随包交付）**

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「表范围解析的只读通道（Unity 查询白名单）与
> P4 写边界」，它是 **workflow 机制**的组成部分，已整体删除：Cindy 侧的只读 Unity 命令白名单
> （`mekaCombatReadOnlyUnityCommands`）、`isPlanningMutation` 的 `saga2_design/planning` 拒绝、
> `p4_status` 只读豁免都随 `combatWorkflowPolicy.ts` 删除；**被它们约束的冻结 SKILL.md 正文
> （`roles/prompts/*.md`、9 份随包 SKILL.md）也一并删除**。退役原因与同批条目一览见 **§8.12**；
> 原始正文里的语义验收步骤与自动化锚点**全部作废**，不得据此条目执行任何验证。
>
> **跨仓事实仍成立、但不属本仓白名单项（登记在此以免随条目一起丢失）**：meka-p4 插件的四个不可逆
> 工具仍走「预览 → `cindy.confirm` → 带 `expectedPreviewToken` 执行」三步，`requestConfirmation`
> 在 `cindy.confirm` 不可用时返回 `CONFIRMATION_UNAVAILABLE` 并**拒绝执行**（fail-closed）——
> 锚点为跨仓 `cindy-meka-plugins/meka-p4/main.js`（`p4_submit` / `p4_revert` / `p4_clean` /
> `p4_force_sync` 与 `requestConfirmation`），本仓**没有任何锚点或门禁**，也**没有实机验证**。
> 本次交付**未改动**该插件（不在本仓）。


**WL-11.14（已退役：2026-09-29 Meka 最小随包交付）**

> **已退役，编号保留为空缺、不得复用。** 本项登记的是「Host 侧战斗证据预算／配额／时限已删除、
> 不得复活」，而这套判据的**全部承载体**（`combatWorkflowPolicy.ts` / `combatServerCapabilityState.ts`
> 两个被删文件 + `combatServerCapabilityState.test.ts` / `combatWorkflowPolicy.test.ts` 这两个随之
> 失效的用例文件）以及它刻意保留对照的**提示词层收敛纪律**（`roles/prompts/combat-evidence-budget.md`）
> 都已在本次交付中**整体删除**（属「workflow 机制 + 内置提示词正文」两类）。退役原因与同批条目一览见
> **§8.12**；原始正文里的语义验收步骤（含那条 `git grep` 命令）与自动化锚点**全部作废**，不得据此
> 条目执行任何验证。
>
> **唯一需要保留的判断**：本条**不得**被读成「以后可以重新引入 Host 侧证据预算」。原判据已随机制消失，
> 但若将来重新引入战斗类收敛机制，**必须先按本清单第 6 节的判据新登记一条 WL 项**，而不是复活本编号。


**WL-11.15 Pi 空回合不得静默收尾**（不变量，2026-09-22 登记）：

- 一个 turn 结束时**没有任何用户可见 assistant 正文**，就**不得**以「什么都没发生」收尾。
  `outcome` 分两支：`outcome === 'completed'`（上游用空正文 assistant 消息正常收尾）**无条件**进入
  该判定；`outcome === 'cancelled'`（需 `stopReason='aborted'`、不是 Host abort 请求、无终态 error、
  正文为空）额外要求本 turn **没有出现过** Host 停止登记。
- **seen 锁存只收紧 `cancelled`，不得套到 `completed`**：`cancelled` 支查的是**锁存的
  `hostStopSeenGeneration`**（`isCurrentTurnHostStopSeen`，translator 模块私有，
  `translator.ts:275-327`）而不是 abort 标记——abort RPC 失败会回滚 abort 标记，只看它会把
  「用户按了 Stop → RPC 报错回滚 → Pi 仍发来无 errorMessage 的 aborted 空消息」误判成静默断流，
  从而把一个用户明确停掉的 turn 自动续跑。反方向同样承重：锁存**不随** `agent_settled` 清除，若把它
  一并套到 `completed`，则「用户按 Stop → abort RPC 报错回滚 → Pi 仍以 `stopReason='stop'` +
  空内容正常收尾」这一**既有自愈形态**会退回零输出（`outcome='completed'`、无正文、无终态 error、
  也不补发「继续」）。本批第一版实现犯过这个错，回归用例
  `completed + 锁存命中 + 空正文` 现已存在。
- 真正的 Host Stop（用户点 Stop / 45 分钟 stall watchdog 的 abort，abort 标记未被回滚 ⇒ `outcome`
  仍为 `cancelled`）与已有正文的取消**不得**附 `silentStop` 标记：那是用户或宿主自己的动作，
  watchdog 另有 `turn_no_event_timeout` 终态与自己的续跑通道，再接管会双发。
- 命中后必须交**既有** silent-stop 自愈（补发「继续」，绝不重放原始 prompt 及其副作用）；
  额度/熔断耗尽时弹终态 error `silent-stop-exhausted`（已在 renderer reason 白名单内，带
  「继续」按钮），不得补一条裸 `empty-response` error（那类 reason 的自动重试会克隆原文，
  只对零副作用 turn 安全）。这里的「额度/熔断」是**既有** silent-stop 自愈机制自己的
  （`silentStopAutoResume.ts` 的 `SILENT_STOP_RESUME_BUDGET` / `SILENT_STOP_SESSION_BREAKER_LIMIT`），
  不是 WL-11.14 删掉的战斗证据预算，也不是本轮新增的收口上限。
- **GUI 侧挂起**：宿主拿到 `silentStop` 后，会话在 agent-island 上进入
  `silentStopHold`（`agent-island/state.ts:84,671-690,752-764`，`AGENT_ISLAND_SILENT_STOP_HOLD_MS = 10_000`
  的到期兜底，另有单调锚点 `silentStopHoldMonoUntil`）：这段时间不得把面板落成「已完成」终态，续跑或
  超时才收口。**标记挂在两条收尾上，判定与事件顺序无关**：`done` 与配对的 turn-end `status` **都**带
  `silentStop`（claude-code 是 status 先、done 后；Pi 是 done 先、status 后，见其 `pushStatus(…)`），
  岛面按 `data.silentStop === true` 判定，带标记的那条先到即进挂起，**不得假设两个 provider 对称**。
  修法必须是**预防**而非事后回退：一旦 `status{isRunning:false}` 被当收口，远端未读账本、`attention`
  与完成提醒就已经落地，**岛面撤不回来**——本批第一版只在 `done` 侧挂起，对 claude-code 会先画一次
  假完成，故本节原先「避免闪出假完成」的说法在修复前对 claude-code 是**假的**。挂起期内
  `isRunning === false` 的尾巴也不再要求 `status === 'Done'` 精确匹配（否则非 `Done` 的尾巴会落成
  `running=false` 又不完成，被紧随的 `prune` 整条吞掉、连兜底一起静默丢失）。**已知未覆盖**：
  「status 先到且**不带**标记 + 随后带标记的 `done`」不做配对缓冲（真实生产者不存在：codex 无
  `silentStop`、Pi 是 done 先、claude-code 两条都标；缓冲会推迟**所有** status-Done-only 收口）；
  `service.ts` 的 `!enabledSynced` 会清 publish timer，故在首次 enabled 同步**之前**武装的挂起要等
  下一次 publish 才排期（存量逻辑，窗口极小且自愈）。
- **语义验收步骤**：① 构造 `cancelled` + 空正文 + 非 Host abort 的 turn，断言
  `done.data.silentStop === true` 且守卫被触发；② 构造 Host abort 的同样 turn（abort 标记未被
  回滚 ⇒ `outcome` 仍为 `cancelled`），断言**没有** `silentStop`；②′ **反向对照**：构造 abort RPC
  失败回滚、但 Pi 仍以 `completed` + 空正文收尾的 turn，断言**有** `silentStop` —— 这一格必须与 ②
  相反，否则就是本批第一版回归；③ 构造有正文的取消，断言**没有** `silentStop`；
  ④ 让续跑额度耗尽，断言用户看到 `silent-stop-exhausted` 横幅而不是静默结束；
  ⑤ 断言命中后 10 秒内会话在 agent-island 上不是终态「已完成」，续跑到达或超时才收口；并**分别按两个
  provider 的真实事件序各跑一遍**（claude-code：`status{silentStop}` → `done{silentStop}`；Pi：
  `done{silentStop}` → `status`），断言两条顺序都**不出现假完成**、不写远端未读账本。
- **自动化锚点**：`packages/maker-core/src/agents/pi/__tests__/pi-translator.test.ts`
  （三条新用例）、`apps/desktop/src/main/agent-island/__tests__/state.test.ts`（挂起与到期兜底）、
  `maker-ipc/__tests__/silentStopAutoResume.test.ts`、
  `sessionEventPipeline.test.ts`、`renderer/__tests__/overloadError.test.ts`（reason 白名单）。
  **未实机验证**：真实网络断流下「用户一个字都没拿到」的场景复现，以及 GUI 挂起在真实会话里的
  观感（本批交付**没有**重跑这些用例，登记人只做了代码核对）。

**WL-11.16（已退役：2026-09-29 Meka 最小随包交付）**

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「战斗写入门禁的三层（范围绑定 / 命令面白名单 /
> 写后对账）」，它是 **workflow 机制**的组成部分，已整体删除：`combatWorkflowPolicy.ts` 的
> `legacyModuleWriteCommandReason` / `observeCombatLegacyModuleResult` / `settleCombatModuleReadBack` /
> `combatModuleWriteReconciliationReason` 与本条依赖的**冻结 SKILL 正文**（写入顺序与对账契约的唯一
> 表达处）都已删除；`ghost.ts` / `meka-runtime-mcp.ts` 的基线建立点与 MCP/Shell 两侧门禁接入也已删除。
> 退役原因与同批条目一览见 **§8.12**；原始正文里的语义验收步骤与自动化锚点**全部作废**，不得据此
> 条目执行任何验证。

**WL-11.17 规范类元数据的渐进披露（order 65 段）与内置角色退役重绑**（不变量，2026-09-23 登记）：

- **保护的不变量**：
  1. 项目规范类元数据（`agents-md` / `rule`）**不得把正文内联进任何 prompt 段**。它们的交付形态是
     `MekaRuntimeConfig.projectReferences` 里的一条 `MekaProjectReference`
     （`scope` / `path` / `description` / `itemType`，**正文刻意不在其中**），由**唯一**新段
     `meka.project-references`（order **65**、marker `[MEKA_PROJECT_REFERENCES]`）渲染成
     「**作用范围 | 绝对路径 | 描述**」清单；正文由 Agent 在工作涉及该 `scope` 目录（及其子目录）
     时用原生 read 工具**按需读取**。段文本与 marker 的常量唯一来源是
     `meka-injection/mekaPrompts.ts` 的 `mekaProjectReferencesPrompt`（**2026-09-29 改名**：原
     `mekaCombatPrompts.ts`；marker 常量在同文件 `:35`，段文本函数在 `:55-73`），测试与文档共用同一份
     模板，不得在别处再拼一遍。**段文本最终形态 = 6 + N 行**（marker / 两条独立成行的读取规则句 /
     格式行 / N 条 `- <scope> | <绝对路径> | <描述>` / 禁止句 / 闭合 marker）。
     **两条必须一起写的边界**：① 末行**禁止句只约束规范文件**（`AGENTS.md` / `.cursorrules` /
     `rules.md`），**技能正文 `SKILL.md` 不受限**——技能走 harness 原生 catalog、正文必须按需读取，
     把 `SKILL.md` 圈进禁止句会与技能通道正面矛盾（2026-09-23 修正）；② **`roleDefaults.rules[].text`
     仍有内联通道**（属「角色默认提示词」，合并后进 order 70），是该契约的**显式例外**：对外只能说
     「**元数据通道**零规范正文内联」。
  1b. **`includeAllBundledSkills`（第三个通用开关）**：默认角色置 `true`，把
     `resources/meka/skills/**` 扫到的**全部内置 catalog skill**纳入该角色；展开点
     `resolveBundledSkillSelections`（运行期与面板读清单**共用同一个函数**，禁止第二套逻辑）——
     运行期与 `read-manifest` 都从它取，**技能 id 清单与正文都不得进 `promptText`**。
     理由：退役的 `general-development` 曾显式 pin 3 个内置 skill + `meka-design` MCP，只覆盖项目侧
     元数据会**静默丢掉那部分能力面**。**维护不变量**：新增角色 manifest 字段必须同步
     `normalizeMekaRoleManifest` 的透传（白名单式重建，漏加不报错、只静默丢字段）。
     > **2026-09-29 规模变更（必须知道）**：随包 skill **从 10 个减到 1 个**（只剩
     > `通用/platform/platform-capabilities/SKILL.md`）⇒ `includeAllBundledSkills` 现在只会铺进
     > **`platform-capabilities` 这一个 id**（它与平台基线技能是同一个，`resolveMekaPlatformRuntimeSkills`
     > 也读它，合并后不重复）。开关与展开逻辑**未改**（机制不动），变的是 catalog 的规模；
     > 因此「默认角色技能数明显多于平台基线」这条旧期望在**随包默认**下不再成立 ——
     > 若非要对照，需用挂载了插件技能/项目自有技能的角色。`runtimeConfig.projectReferences.test.ts`
     > 里 `expect(catalog).toHaveLength(10)` 这类**计数断言已过期**（见下方门禁注）。
  2. **空集合 ⇒ 整段不渲染**（完全不入 plan，与「`meka.role-prompt` 文本为空不入 plan」同口径）；
     条目顺序 = `scope` 升序 → `path` 升序（**确定性**，否则 system 前缀会漂移）；`scope === ''`
     渲染为 `(项目根)`；解析不到正文的条目（ENOENT）直接跳过，**不得**产出悬空引用。
  3. **只在 bootstrap（新建会话）路径注入**：`resolveFrozenInjection` 的 resume 短路**不注入该段**，
     它与角色段 60 / 70 **同进同出**（I4：resume 不重解析项目/角色、不重算 MCP）；远端服务器 Worker
     分支同样不注入任何角色段。禁止为了 resume 注入它而在 frozen 路径上新增 `resolveRuntimeConfig`
     调用。
  4. **描述有界且来源确定**：扫描期按 `frontmatter.description` → `frontmatter.title` → 正文首个
     **结构元素**（先出现的 ATX 标题；若先出现的是非空段落则取该段首句，其后的标题不顶掉它 ——
     `metadataScanner.ts:probeReferenceBody`）的顺序产出（折叠空白、≤300 字符、按码点截断），运行期再按
     `description` → `displayName` → `name` → 相对 `sourcePath` 兜底并同样有界化。
     **绝不由模型生成**——那会让 `promptText` 非确定，破坏 system 前缀稳定性与缓存率。
  4b. **F5 `scope` 校验与参照系**：`subProjectPath` 只在它是**根内相对路径**时才被采用——
     绝对路径 / 盘符 / UNC / 任何含 `..` 段的值一律**不采用**（`log.warn`），回落到文档自身所在目录
     （`path.posix.dirname(selection.sourcePath)`），**绝不原样输出**。`scope` 的参照系是
     **该条目自己的 root**（主项目元数据 = `projectRoot`；`rootPath` 非空的附加根条目 = 该附加根），
     不是永远相对 `projectRoot`——这条同时决定了注入文本里那一列的读法。
  5. **退役别名重绑 + F2 重绑守卫**：`general-development` / `system-development` / `system-overview` /
     `system-debug`（`RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES`）的**会话绑定**在启动播种事务内
     重绑到 `<projectId>-default-role`，之后才删除 saga2 的内置行；固定目标映射
     （`combat-config` / `combat-debug` → `combat-development`）继续走原有 `[旧 id, 新 id]` 表。
     两张表的分工不得合并：别名依赖会话所属项目，表达不成二元组。
     **重绑语句必须带 `AND meka_project_id IN (SELECT id FROM meka_projects)`**：目标
     `<projectId>-default-role` 行只对**已登记项目**存在，而 `sessions.meka_project_id` 没有外键、
     会话可以在项目注册被移除后存活（历史软引用语义）。**理由是启动阻断**——orphan 项目的会话一旦被
     改绑就命中 FK violation ⇒ 整个播种事务失败 ⇒ `MIGRATE_FAILED` ⇒ **应用完全无法启动**。
     加守卫后这类会话的退役行随后被删、角色列由既有的 `ON DELETE SET NULL` 置空（与删项目／删角色
     同语义）；已登记项目（内置 `saga2` 与用户自建）都命中子查询，行为不变，**不得**为了「清理干净」
     去掉该守卫或放宽为项目无关。退役过滤**只在 saga2 的项目文件里生效**，导入路径**不跑**该过滤 ⇒
     导入含旧角色的配置会克隆成**新 id、`is_builtin=0`、显示名仍是「通用开发」**的自定义角色，
     属用户数据必须保留。
  6. **原 F3「战斗 workflow 的规范类元数据仍内联」（有意差异）已删除（2026-09-29）**：
     workflow 机制整体删除后，`roleFile.workflow` 字段与 `'saga2-combat-development-v1'` 判据都不复
     存在，`runtimeConfig.ts` 的 `agents-md` / `rule` 分支现在**只有一条路径**——一律产出
     `projectReferences`（地址 + 描述），**没有任何角色会走内联**。因此本项不再是「有意差异」，
     而是**唯一形态**；伴随它一起消失的还有那条 argv 代价（战斗角色内联大体积 `AGENTS.md`）的例外。
     退役说明见 **§8.12**。
     > **测试侧残留（未修，属他人工作项）**：`runtimeConfig.projectReferences.test.ts` 仍留着 F3 用例
     > `inlines project documentation for the combat workflow and references it otherwise`，
     > 它读取**已删除**的 `resources/meka/roles/combat-development.json` 并断言
     > `combat.workflow === 'saga2-combat-development-v1'`、`combat.projectReferences === []`
     > ⇒ 该用例**必然失败**，必须删掉或改写成「任何角色都走引用」的单形态断言。
  7. **F1 容错边界（故意的，反直觉）**：默认角色的 `includeAllProjectMetadata: true` 让项目**全部
     enabled 元数据**进入解析漏斗，因此失败半径按来源分岔——**仅由全量展开而来的项**解析失败
     ⇒ `log.warn` + **跳过该项**；**角色清单或项目 `roleDefaults.projectMetadataSelection` 显式选择的
     项**（含同一物理文件的两种情况）⇒ **仍然抛错**，不放宽作者配置的 fail-closed 契约。
     **任何来源都抛**：`rootPath` 不在允许根、`..` 逃逸、未知 `itemType` —— 这三项校验**位于容错边界
     之外**，不得被吞。原失败模式是「项目里一个坏文件让该项目**所有新建会话**无法创建」（默认角色是
     新会话默认选中项）。**这条边界只在「派生项没有被物化」时成立**：面板读到展开态后原样回传保存会
     把全量展开项写成作者显式选择，从而整批落进 fail-closed 一侧——写盘侧的剥离契约（两条入口在
     `normalizeMekaRoleManifest` 之前剥掉与派生结果深度相等的条目）与它的正向 / 反向 / 降级语义验收项
     见 **WL-11.10 第 7 条**。
- **代码锚点**（**2026-09-29 Meka 最小随包交付后逐条打开文件复核**；`runtimeConfig.ts` 本批被改动
  最多，行号漂移严重，**引用时以符号名为准**）：
  `apps/desktop/src/shared/meka-projects.ts:50-64`（`MekaProjectReference` 冻结接口，
  `scope` 的参照系注释在 `:51-57`）、`:372-377`（`RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES`）与
  `:360-363`（固定映射表 `RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS`）、`:513`（别名重绑语句，含
  `AND meka_project_id IN (SELECT id FROM meka_projects)` 守卫）、`:561-566`（重绑 / 删行 /
  固定映射的循环顺序，`seedBuiltinMekaProjects` 本体在 `:437`）；
  `meka-projects/runtimeConfig.ts:83`（`MekaRuntimeConfig.projectReferences`）、
  `:390-397`（`isUsableScopePath`）、`:410-431`（`projectReferenceScope`）、
  `:438-457`（`projectReferenceDescription`）、`:460-467`（`compareProjectReferences`）、
  `:585-594`（`resolveBundledSkillSelections`）、
  `:910-921`（`agents-md` / `rule` 分支：**现在唯一形态就是写 `projectReferences`**，
  `inlineProjectDocumentation` 判据与函数**已删除**）、
  `:967-982`（F1 容错边界 catch）、`:1000`（按确定性顺序返回）、`:876-884`（`itemType` 穷尽性与
  路径契约校验，在容错边界之外）、`:485`（项目 metadata 的 Unity CLI-only 守卫）、
  `:857`（角色 manifest 的 Unity CLI-only 守卫）；
  **`migrateSAGA2CombatRoleSkills` 判据（原 `:104`）与它引用的两段 SAGA2 内存迁移已整体删除**；
  `meka-injection/mekaInjectionTypes.ts:57-60`（段 id 联合 = 3 个）与 `:68-72`
  （`MEKA_PROMPT_SEGMENT_ORDER`，order 65 在 `:70`）；
  `meka-injection/mekaPrompts.ts:35`（marker 常量 `MEKA_PROJECT_REFERENCES_MARKER`）与
  `:55-73`（段文本唯一来源，**禁止句含 `SKILL.md` 豁免的那一行在 `:70`**）、
  `meka-injection/mekaResolvePlan.ts:357-362`（bootstrap-only 推入，空集合不入 plan）；
  `meka-projects/metadataScanner.ts:55-97`（排除目录与 glob 列表，**本批未改**）、
  `:145-171`（描述上限与折叠、首句）、`:186-228`（frontmatter / 正文探测 `probeReferenceBody`）、
  `:230-282`（`describe` 的 `agents-md` / `rule` 分支）；
  `meka-projects/projectConfig.ts:309-376`（`normalizeMekaRoleManifest` 白名单式重建，
  `includeAllBundledSkills` 透传在 `:371-373`）、`:545-548`（退役 id 并集）、
  `:550-576`（`mergeBundledRoleFallbacks`，只对 saga2 生效的过滤在 `:559-560`）、
  `:505-530`（`readBundledRoleManifests` 的 **T3** 目录容错）、
  `:755-767`（`readBuiltinRoleManifestOrProjectDefault` 的 **T2** 回落）。
- **自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts`
  —— 断言 `projectReferences` 的 scope/path/描述有界与确定性排序（含 **F5** 的 `..` / 绝对路径拒收与
  「按条目自己的 root 计算 scope」）、**F1** 容错边界（全量展开项 warn+跳过、显式选择仍 fail-closed、
  root 越界 / `..` / 未知 `itemType` 任何来源都抛）、**`includeAllBundledSkills`** 的 catalog 全量展开
  与单条显式排除、`agents-md` / `rule` **正文不得
  出现**在注入文本里（反向断言，marker 与路径必须出现）、空集合不渲染、frozen 路径不含 order 65、
  退役别名重绑与「导入的同名克隆角色被保留」。
  > **2026-09-29 门禁口径变更（Meka 最小随包交付）**：原列表里的 **F3 战斗 workflow 内联旁路**断言
  > 已随 F3 本身删除（见上文第 6 条）。同时**这两条命令当前会红**，原因是**测试侧尚未清理**（属他人
  > 工作项，本清单**未代改任何测试**）：
  > ① `runtimeConfig.projectReferences.test.ts` 的 `expect(catalog).toHaveLength(10)`（随包 skill 现为
  > **1**）与 F3 用例（读已删除的 `resources/meka/roles/combat-development.json`）必然失败；
  > ② `mekaRuntimeInjectionBaseline.test.ts` / `mekaRuntimeInjection.test.ts` 仍在注入层 deps 里传
  > `probeRemoteCodexCapability` / `probeRemoteClaudeCapability`，并期望 `codexNativeSubagentsDisabled`
  > 出现在 `vendorOptions` —— 这两个 deps 与该键**已不存在于注入层契约**（typecheck 与运行期都会红）。
  > ⇒ **测试清理完成前，本项不得记为通过**；`order 65` 段本身的纯函数断言（段文本形态、`60 < 65 < 70`、
  > 空集合不渲染）不受影响，锚点见 `mekaPrompts.ts` 与 `mekaInjectionTypes.ts`。
  **这批生产侧断言落在 unit 层的新文件**
  `apps/desktop/src/main/meka-projects/__tests__/runtimeConfig.projectReferences.test.ts`
  （真实 `resolveMekaRuntimeConfig` + 临时目录夹具，16 条 `it`；**W25 批次终核为 19 条**）；**不得**把「有覆盖」读成
  「CI 真跑」——原先承载它们的 `runtimeConfig.integration.test.ts` 属于 `*.integration.test.ts`，
  而 desktop **没有 integration tier**，在 `test:unit` / `test:unit:related` / `test:db` / CI 里
  **都不会被执行**（详见 WL-11.10「自动化门禁」的 tier 提醒）。
  > **W25 批次更正（2026-09-23，只追加不改写上面的原句）**：① 计数由 16 增至 **19 条**（W25 逐条重数）；
  > ② 「原先承载它们的 `runtimeConfig.integration.test.ts` 不会被任何门禁执行」这句已**不适用于
  > 更名后的文件**——该文件**已于 2026-09-23 更名为 `runtimeConfigProjectFiles.test.ts`**，实测命中
  > desktop **`unit`(required) tier**，因此**会被** `test:unit` / `test:unit:related` 与 CI 执行；
  > 上面这批 `projectReferences` 生产侧断言所在的 `runtimeConfig.projectReferences.test.ts` 本来
  > 就在 unit tier，也**会**被执行。⇒ 当前准确的表述是「这批断言**有** CI 与提交前门禁覆盖」，
  > 而**不是**「有覆盖但没人跑」。旧名 `runtimeConfig.integration.test.ts` 实测仍为 `NO TIER`
  > （文件已不存在）。
  注入层的 `order 65` 段契约（文本形态、`60 < 65 < 70`、空集合不渲染、frozen 同进同出、正文负向断言）
  由 `mekaRuntimeInjectionBaseline.test.ts` 的第 16 组 9 条覆盖。
  **退役迁移的断言只在 `db` 层**：`mergeBundledRoleFallbacks` 的过滤、别名表的并集、重绑顺序
  （先建默认角色行 → `backfillSessions` → 重绑 / 删行 → 固定映射）、**F2 重绑守卫**
  （orphan 项目的会话不被改绑 ⇒ 播种事务不因 FK violation 失败）与幂等性都由
  `apps/desktop/src/main/localDb/__tests__/builtinMekaSeed.test.ts` 覆盖，而该文件被
  `scripts/test-workspaces.config.mjs` 归入 **`status: 'manual'` 的 `db` 层**
  （`desktopDbInclude` 的 `src/main/localDb/**/__tests__/*.test.ts`，且 `src/main/localDb/**`
  被 `unit` 层 exclude）⇒ **`pnpm test:unit:related` 与 `pnpm test:unit` 不跑它**。
  本项必须显式执行 **`pnpm test:db`**（外加
  `pnpm --filter desktop run typecheck`），否则「退役迁移有覆盖」这句话是假的。
  > **W25 批次更正（2026-09-23，只追加不改原句）**：原句说「与 CI 都不会跑它」**已过期** ——
  > `.github/workflows/ci.yml` 的两处「Run companion database regressions」步骤（linux shard 1 /
  > windows shard 1）已把 `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 写进硬编码路径清单
  > ⇒ **CI 会执行它**。准确表述：`pnpm test:unit` / `test:unit:related` 不跑它（它不属 unit tier），
  > **CI 通过那条写死路径跑它**，本地要单独复现仍应显式 `pnpm test:db`。
  **本批未跑（未验证）**：上述期望**已同步**（新增 9 条见注入层文档 §6 第 16 组，**W25 终核为 10 条、
  该文件合计 28 条**；原有 10 条逐字节
  期望一个字符未改），但命令在本批**一次都没执行**（见 §8.5）。
- **实机验证**：`pnpm desktop:session-smoke` **输出两行本编号的检查结果**（脚本已按新契约重写、
  与 WL-11.17 对齐，未新增编号）——**本轮未实跑**：
  1. **`WL-11.17`（段注入检查）**：探针让运行中会话把 `[MEKA_PROJECT_REFERENCES]` …
     `[/MEKA_PROJECT_REFERENCES]` 之间的内容**逐行原样回显**；断言 marker 对齐、格式行逐字在场、
     每一行只能是模板行或 `- <scope> | <绝对路径> | <描述>` 条目行、条目路径 `path.isAbsolute`
     且 `fs.existsSync`、`scope` 非空且不是绝对路径。**负向硬失败**：段内出现任何 `#` 开头的
     Markdown 标题行、或任何既非模板也非条目的文本行；并从回显出的**真实地址**读前 8 KiB 取正文
     标志串，断言它**不出现**在段文本里。
  2. **`WL-11.17/退役重绑`（DB 检查）**：直接读 `meka_roles` 全表，对 6 个退役 id
     （`general-development` / `system-development` / `system-overview` / `system-debug` +
     `combat-config` / `combat-debug`）中 `is_builtin = 1` 的行报 FAIL；同 id 的**非内置**行按
     接受边界只登记、不报错（导入克隆的同名自定义角色是用户数据）。
     **覆盖边界（如实登记）**：这条 DB 检查只看 `meka_roles` 表，**看不到 F2 重绑守卫**
     （orphan 项目会话不被改绑、播种事务不因 FK violation 失败）——那条只有
     `builtinMekaSeed.test.ts` 在 `pnpm test:db` 里守；本批新增了该守卫，**未实跑**。
- **脚本自己声明的未覆盖项（如实登记）**：① **resume / frozen 不注入 order 65 段**需要旧会话，
  smoke 跑不出来（只有单测的第 16 组覆盖）；② 「模型没读清单里的文件就动手」这类 **WL-15 式负向
  断言仍然缺失**（语义降级风险没有任何实机断言）；③ **只读面板与不可删除的实机目检**属 WL-11.10，
  smoke 不覆盖；④ **Light / Dark 两种模式的目检未做**（也未声称复用既有主题即等于已验证）。

**未自动化 / 未覆盖的实机项**：新建**自定义**项目与角色（本机 profile 只有内置 SAGA2）、
删除项目后落入「不可用的 Meka 项目」组、正式事项（`meka-formal`）的 provider/auth/issue
全链路（需 Jira/GitLab 凭据），以及 WL-11.9 的界面实机路径（把项目目录移走后走一遍
「配置不可用 → 移除项目注册」）。WL-11.15 与 **WL-11.17** 的**端到端**部分（真实断流下的空回合、
以及**默认角色的 order 65 段里只出现路径+描述而 Agent 真的按需读了正文**）同样**尚未实跑**。
**原 WL-11.11–11.14 / WL-11.16 / WL-4.2.3 / WL-15 的端到端项（表范围全链路、插件侧白名单一致性、
P4 写边界、写入对账的真机封套核验、A3 镜像重启后为空、A4 成员清单真实会话登记）已随条目退役作废**
（2026-09-29，见 §8.12）；**其中 A3 / A4 涉及的机制本身也已删除**，不再是「未验证的存量项」。
这些仍按上文「实机验证」人工执行。

> migration 编号与冻结**不单列为白名单项**：那部分是上游自己的机制（`db:validate` +
> `migration-baseline.json` + Git 基线冻结）加上本仓工程规则，见 §7。

### WL-12 Meka 会话在横切域的守卫

**保护的不变量**：`'meka'` 会话**不被上游的横切能力误认领或静默改写**：调度域不把 Meka
会话当待执行任务、`'meka'` 不泄漏进 scheduler 域；协同（Orca）资格与远程 worker 目标对
Meka 正确成立。**IM 可见性按 2026-11-20 裁决**（取代本节原「不进 IM `/sessions` 选择器」）：
个人 IM 的 `/session` 与 `/ctr` **允许**列出并接管 Meka 助理会话（对外按普通会话呈现，
接管后由冷启动注入保真，见 WL-3.9）；官方 hook 的 `session-picker-v1` 投影对**旧**
`workspace_kind='meka'` 行保留原有跳过（旧行为不变），新会话是普通 kind 因而自然进入；
官方飞书**不声明** `session-picker-v1`（`apps/desktop/src/main/hook-control/manager.ts` 的
`feishuProviderFeatures`），因此没有会话选择器，要正式支持需跨端协议改动（本轮不做，
见 §8.2 第 1 条）。

**代码锚点**（2026-11-20 复核；**以符号名为准**）
- `apps/desktop/src/main/scheduler-host/storage.ts` 的旧调度别名扫描里五处
  `workspaceKind === 'meka'` 跳过（只服务历史数据；新绑定会话不再命中，见 WL-3.9 未验证项）
- `apps/desktop/src/main/hook-control/recentSessions.ts` 的 `workspaceKind === 'meka'` 跳过
  （`session-picker-v1` 投影，旧行兼容；飞书 provider 不协商该能力）
- `apps/desktop/src/main/im/shared/sessionRepo.ts` / `im/shared/slashCommands.ts` 的
  `WorkspaceKind` 联合（旧值兼容；不再承载身份）
- `apps/desktop/src/main/im/shared/controlProjects.ts` 的 `attachableSessionPredicate`
  （只排除 Orca worker ⇒ 个人 IM `/session` / `/ctr` **可以**列出 Meka 会话）
- `apps/desktop/src/main/maker-host/session-storage.ts`
- `apps/desktop/src/renderer/features/cc-agent/lib/collaborationEligibility.ts`（本轮按绑定判断）
- `apps/desktop/src/main/maker-ipc/orcaWorkerCreationService.ts`（本轮按绑定判断）
- `apps/desktop/src/main/maker-ipc/collabProjectPolicy.ts`

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/main/scheduler-host`
- `pnpm --filter desktop exec vitest run src/main/hook-control`
- `pnpm --filter desktop exec vitest run src/renderer/features/cc-agent`
- `pnpm --filter desktop exec vitest run src/main/maker-ipc/__tests__/collabProjectPolicy.test.ts`
- **本轮未跑**；`controlProjects.test.ts` 的谓词断言需按「IM 可以列出 Meka 会话」的新口径核对。

**守卫缺口（当前无自动化覆盖，必须人工核对，详见 §8）**
- `scheduler-host/storage.ts` 的 5 处 `meka` 跳过：无任何直接断言（旧数据兼容，保持）。
- `hook-control/recentSessions.ts` 的旧行跳过：`recentSessions.test.ts` 没有放入
  `workspaceKind: 'meka'` 的行（旧行为，保持）。
- **个人 IM 可列出 / 接管 Meka 会话**：无行为级自动化覆盖（`controlProjects.test.ts` 只有
  谓词出现次数断言）；接管后的注入保真见 WL-3.9，**实机未验证**。
- `renderer/features/cc-agent/lib/sidebarProjectVisibility.ts` 的隐藏项目降级（原 WL-3.1
  已知边界）：本轮按绑定识别 Meka 会话后是否仍被改写成 `'dialogue'`，状态以 WL-3.1 与 §8.4
  的更新为准（**本轮未跑实机**）。

**实机验证**：Meka 会话在个人 IM `/session` 可见并可接管，接管后角色 prompt / MCP / 技能
与桌面一致；官方飞书侧仍无会话选择器；scheduler 不把 Meka 会话当成待执行任务；Meka 会话
可正常发起协同（Orca）且 worker 归属正确。**本轮未跑**。

### WL-13 Meka 文案、术语与 i18n

**保护的不变量**：Meka 产品的用户可见文案在五种 locale 下 key 一致且无缺失；术语遵循
`i18n/GLOSSARY.md`；品牌术语门禁不因上游文案替换而失效。

**代码锚点**
- `apps/desktop/src/renderer/__tests__/mekaPluginOriginI18n.test.ts`
- `i18n/`（五语 key 集合）、`i18n/GLOSSARY.md`、`i18n/glossary.json`
- `scripts/brand-terminology-guard.mjs`

**自动化门禁**
- `pnpm check:i18n`
- `pnpm check:i18n-glossary`
- `pnpm check:brand-terminology`

**实机验证**：切到每种语言各看一遍 Meka 入口、设置页、插件/技能页，无英文残留、无空 key、
无 `settings.meka.*` 字样直接显示。

**历史回归**：本轮合并曾丢 4 条 Meka SkillHub key 与 23 条 zh-TW 条目。

### WL-14 同步流程工具链本身

**保护的不变量**：审计与验证工具自身可用、且在真实历史上确实能抓到事故；本文档与其
结构契约同步存在。

**代码锚点**
- `scripts/audit-merge-resolution.mjs`、`scripts/__tests__/audit-merge-resolution.test.mjs`
- `scripts/__tests__/meka-whitelist-contract.test.mjs`（本文档的结构契约）
- `docs/dev-rules/development-workflow.md` §4（合并静默丢失门禁）

**自动化门禁**
- `pnpm test:runner`（含上述两个自测）
- `pnpm audit:merge -- --merge-commit <sha>`

> **`pnpm test:runner` 的末尾新增一步（2026-09-23 第三轮同步登记）**：`test:runner` 在跑完
> `scripts/__tests__/**.test.mjs` 清单后，**末尾还会执行**
> `node apps/desktop/scripts/check-windows-atomic-rename.mjs`（见根 `package.json` 的
> `test:runner` 定义，`&&` 连接）。该脚本的行为是平台相关的：
> **win32 需要 `rustc`**（它用 `rustc --edition=2021` 现场编译
> `apps/desktop/native/windows-atomic-rename/main.rs` 并验证 junction 原子替换语义；`rustc` 缺失
> 或编译失败即红）；**非 win32 直接 skip 并以退出码 0 结束**（脚本第一段 `process.platform !== 'win32'`
> 即 `console.log('Windows atomic rename check skipped on this platform.')` + `process.exit(0)`）。
> ⇒ 在 macOS / Linux 上 `test:runner` 不受它影响；在 Windows 开发机上**必须装 `rustc`**，
> 否则 `test:runner`（连带 `test:unit` / `test:db` / `test:all` 等以 `pnpm test:runner &&` 开头的
> 根脚本）会因这一步失败。读红时先按此归类，不要当成本轮同步引入的失败。

**实机验证**：`pnpm audit:merge` 对历史事故提交 `01391448e9` 仍报出 `DROPPED`（含
hook-control 相关丢失）—— 证明门禁不是空转。

### WL-15（已退役：2026-09-29 Meka 最小随包交付）

> **已退役，编号保留为空缺、不得复用。** 本项能力 = 「Meka 角色 Skill 注入必须走非 argv 载体」，
> 它的**唯一锚点**是战斗总控 Skill 正文的路径化注入（`combatControllerSkillPrompt` /
> `[SAGA2_COMBAT_CONTROLLER_SKILL]` / `combat-skill-configuration` 冻结快照），已随
> **workflow 机制 + 内置提示词正文 + bundled skill** 三类删除一并消失。退役原因与同批条目一览见
> **§8.12**；原始正文里的代码锚点、自动化门禁与实机证据**全部作废**，不得据此条目执行任何验证。
> 事故本体与修复记录仍保留在
> [`../migrations/xdmaker-meka-to-cindy.md`](../migrations/xdmaker-meka-to-cindy.md) §6.43 与
> [`pi-harness.md`](pi-harness.md) 第 4 节不变量 12（那是历史事实，不是本清单的现行验证项）。
>
> **仍然成立的那一半不变量（改挂 WL-11.17）**：「体积不可控的静态文本必须走非 argv 载体」这条判据
> 没有消失 —— 项目规范类元数据（`agents-md` / `rule`）仍**不得把正文内联进任何 prompt 段**，
> 交付形态仍是 order 65 段 `[MEKA_PROJECT_REFERENCES]` 的「作用范围 + 绝对路径 + 描述」。
> 该不变量、代码锚点与门禁现**全部登记在 WL-11.17**。**本编号不再承载任何断言。**

### WL-16 Meka 注入层契约与 Agent 能力矩阵

**保护的不变量**：Meka 会话注入收束为显式三层（解析 → 计划 → 落地）后，各入口形态
**各自只有一个入口**（形态 A `applyMekaRuntimeConfig` / 形态 B `registerMekaCapabilities`，
无第二入口、无 re-export 双入口）。
> **2026-09-29 更正（Meka 最小随包交付）**：**形态 C（`prepareCombatFollowupRuntimeContext`，
> 每轮续聊的战斗契约）已随 workflow 机制整体退役** —— `meka-injection/index.ts` 的文件头注释与
> `meka-injection-layer.md` §2 都写明「本层不再有第二个入口」。原文「计划文本写作『四种入口』而
> 实现是 3 个形态 + 1 组共享解析入口」这句随之为**2 个形态 + 1 组共享解析入口**（形态 A 的
> `resolveMekaInjection` + `applyMekaInjection` 两个子步骤）。

`MEKA_PROMPT_SEGMENT_ORDER` 是**契约不是实现细节**——新增段落只能插空档（如 15/25/45/50/80），
**不得重排既有段落**；段集合**现为 5 段**：`meka.submit-intent: 55`（2026-11-19，bootstrap-only）
/ `meka.role-context: 60` / `meka.project-references: 65`
（只在 bootstrap 注入、空集合不渲染，**WL-11.17**）/ `meka.role-prompt: 70` /
`meka.session-prompt: 75`（2026-12-01，PSB 会话提示词：只在**首次启动**注入一次、
数据源缺失或失败整段不渲染，见 [`meka-injection-layer.md`](meka-injection-layer.md) §3.4）；
**批注（2026-09-29）**：原文的「2026-09-23 起段集合多了一段」是在当时 **10 段**的集合里插入 65，
本次交付把另外 7 个战斗段与 order 行一并删除 ⇒ 引用段数/段序时必须按**当前段集合**写，
改段集合或 order 必须同一次交付里更新本条与
[`meka-injection-layer.md`](meka-injection-layer.md) §3 的段序表；`MEKA_AGENT_CAPABILITIES`
必须**覆盖全量 `AgentKind`**，且声明必须与
实际装配两层都成立（2026-09-22 起 **Pi 两列同为 `true`**，取代原 D1「Pi 有意不支持」——
改动与仍然存在的边界见
[`../migrations/xdmaker-meka-to-cindy.md`](../migrations/xdmaker-meka-to-cindy.md) §6.54 与本文 **WL-18**）；
**漏传 provider 数组必须硬失败**（矩阵说支持却取不到数组 ⇒ 启动期抛错），不得退回静默缺能力
（这正是 Pi 丢掉 `mcp-router` / `meka-design` 的形态）。逐字节不变量 I1–I8 的正文与锚点见
[`meka-injection-layer.md`](meka-injection-layer.md) §5。
**命名**：本层模块文件名与跨模块导出名一律带 `meka`（§8），层内私有 helper 不带（理由与
例外面见 [`meka-injection-layer.md`](meka-injection-layer.md) §0）。
**契约的范围**：`opts.vendorOptions` **自己的**键序仍是契约（下游按这些键裁决），但 `opts` 整体的
键插入顺序**不是**（无消费者）；resume 短路下新实现把快照键移到 prompt 之后（D2.2）。
非字符串 `opts.userPrompt` 在 Meka 路径上必须显式 `INVALID_PARAMS`、非 Meka 路径零影响（D2.1）；
解析／物化抛错时 **opts 必须零写入**（D2.3：重构前是逐阶段增量写，会留下半个注入结果）。
不变量 I1 的对照范围仍是「与重构前逐字节一致」，**新增的 order 65 段不参与该对照**（它是新段，
没有「重构前」形态），但它与其它段一样必须从 `mekaPrompts.ts` 取文本、必须确定性渲染。
有意差异登记在 [`meka-injection-layer.md`](meka-injection-layer.md) §7（2026-09-23 起多一条 **D2.4**；
**2026-09-29 追加**：7 个战斗段与其 order 行、形态 C、`MekaInjectionPlan.diagnostics` 的三个
workflow 成员一并删除 —— 后者见 `mekaInjectionTypes.ts:130-133` 的注释）。

**代码锚点**（**2026-09-29 逐条打开文件复核**；以符号名为准）
- 分层与入口：`apps/desktop/src/main/meka-injection/index.ts:42`（形态 A `applyMekaRuntimeConfig`，全文件 53 行）、`mekaMcpRegistration.ts:53`（形态 B，生产唯一调用点 `maker-host/index.ts:2367`，位于 `_mcpProviders.pi` 赋值 `:2362` 之后）；**形态 C 已不存在**
- order 表与段落工厂：`meka-injection/mekaInjectionTypes.ts:68-72`（`MEKA_PROMPT_SEGMENT_ORDER`，3 段；order 65 在 `:70`）、`:82-84`（`createMekaPromptSegment`，调用方不得手写 order）；渲染 `mekaApplyPlan.ts:51-75`；order 65 的推入点 `mekaResolvePlan.ts:357-362`
- 能力矩阵：`meka-injection/mekaAgentMatrix.ts:41-63`（`claude-code`/`codex`/`pi` 三列全为 `true`，pi 在 `:62`）、`:74-76`（`MEKA_AGENT_KINDS` 冻结）、矩阵与能力条目三层 `Object.freeze`、`:79-81`（`mekaRuntimeMcpAgentKinds`）
- 漏传硬失败：`mcp-integrations/meka-runtime-mcp.ts:1071`（`declareMekaRuntimeMcpAgents`：必须覆盖全量 `AgentKind`，否则抛）；`meka-injection/mekaMcpRegistration.ts:66-72`（`runtimeMcp:true` 取不到数组直接抛；`runtimeMcp:false` 的 `skipped` 分支保留在 `:60-63`，当前无人走到）
- 入口导出面收紧：`meka-injection/index.ts:30-34` 只转出公共签名类型（三个），形态入口只有 `applyMekaRuntimeConfig`；形态 A 的两个子步骤与层内计划类型**不再转出**（`meka-injection-layer.md` §2）
- 旧路径已删除：`maker-ipc/mekaRuntimeInjection.ts` **不存在**（原 688 行已拆分到 `meka-injection/`），`maker-ipc/register.ts:623` 仅改 import 路径；`meka-injection/mekaCombatPrompts.ts` 已改名为 `mekaPrompts.ts`
  > **锚点更正（2026-09-29，`meka-runtime-mcp.ts` 因删除两个战斗工具与战斗依赖恢复整体前移）**：
  > 原文的 `meka-runtime-mcp.ts:1446` / `:1458-1465` / `:1466-1475` / `meka-injection/index.ts:51` /
  > `:28-42` / `mekaResolvePlan.ts:816` / `mekaAgentMatrix.ts:38` / `:71` / `:76` /
  > `maker-host/index.ts:2303` / `:2308` / `register.ts:583-584` 均已过期，上列是复核后的当前值。

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/main/meka-injection src/main/meka-psb/__tests__/mekaPsbSessionPrompts.test.ts src/main/maker-ipc/__tests__/mekaRuntimeInjectionBaseline.test.ts src/main/maker-ipc/__tests__/mekaRuntimeInjection.test.ts`
  —— 矩阵穷尽性、Pi 两列 `true` 与三层冻结（`agentMatrix.test.ts` 4 用例）、注册漏传/矛盾硬失败与 maker-host 接线形状（`mcpRegistration.test.ts` 12 用例）、注入文本逐字节基线（`mekaRuntimeInjectionBaseline.test.ts` **共 28 条**（W25 批次终核；本轮之前的记录写 27 条）：原有 10 条快照用例钉住 `opts.userPrompt` 全文、`vendorOptions` 全量键值及键顺序、`nativeSkillPluginPath`/`nativeSkillRevision`；另加 4 组重构后追加用例各 1–3 条 —— 第 11 组（2 例）钉住非字符串 `userPrompt` 在 Meka 路径显式报错（D2.1），第 12 组钉住非 Meka 路径零影响（I6），第 13 组钉住 resume 短路下 `Object.keys(opts)` 新增键顺序（D2.2，不可观测、仅锁现状），第 14 组补 frozen + target 补丁的 `vendorOptions` 键序，第 15 组（3 例）钉住解析／物化抛错时 opts 零写入（D2.3）；**第 16 组 10 条**（8 个逐个 `it` + 1 组 `it.each`（2 条））钉住 order 65 段，见注入层文档 §6）
  > **⚠️ 2026-09-29（Meka 最小随包交付）**：这套命令**当前会红**，原因是**测试侧尚未清理**（属他人
  > 工作项，本清单未代改任何测试）：`mekaRuntimeInjection.test.ts` / `mekaRuntimeInjectionBaseline.test.ts`
  > 仍在注入层 deps 里传 `probeRemoteCodexCapability` / `probeRemoteClaudeCapability`，并期望
  > `codexNativeSubagentsDisabled` 出现在 `vendorOptions`（`mekaRuntimeInjectionBaseline.test.ts`
  > 约 `:462` / `:518` / `:547` / `:615` / `:664` / `:797` / `:812` 一带，`mekaRuntimeInjection.test.ts`
  > 约 `:1534` / `:1644`）—— 这两个 deps 与那个键**已不存在于注入层契约**（`ApplyMekaRuntimeConfigDeps`
  > 里没有它们，`mekaResolvePlan.ts` 也不再产出该键）。**清理前本项不得记为通过**，counts（28 条等）
  > 也**不再是当前文件的条数**。
  > **本批（2026-09-23）的状态**：默认角色由零注入改为出厂全量、新增 order 65、`agents-md` /
  > `rule` 改引用投递（§7 D2.4）——期望值**已同步**（`mekaRuntimeInjectionBaseline.test.ts` 新增
  > `meka project references segment (order 65)` 一组 9 条，见注入层文档 §6 第 16 组；原有 10 条
  > 逐字节期望因空集合不渲染而**一个字符未改**），但这套命令**在本次交付里一次都没跑**。
  > **未验证，不得当作已通过。**
  > **（W25 批次终核，只追加不改写上面的当轮记录）**：该组现为 **10 条**（8 个逐个 `it` +
  > 1 组 `it.each`（2 条）），该文件合计 **28 条**，上文「一组 9 条」与「共 27 条」是 W25 重数前的
  > 数字；**W25 批次同样一次都没跑这套命令**，未验证状态不变。
- `pnpm test:runner`（含 `scripts/__tests__/meka-whitelist-contract.test.mjs` 的本文档结构契约：字段完整、命令可解析、编号唯一升序、被索引）
- `pnpm --filter desktop typecheck`（矩阵是 `Readonly<Record<AgentKind, …>>`，maker-core 新增 `AgentKind` 而矩阵未填 ⇒ 编译失败）

**实机验证**：`pnpm desktop:session-smoke` 的 **WL-11.1–WL-11.8**（真实建会话并调用模型，
交叉核对库行 / main 日志里的运行期配置 / 技能快照）—— 注入层是这 8 项的共同运行期前置，
矩阵或 order 表被改坏会在 WL-11.4（真实跑完一轮）/ WL-11.5（`[MEKA_ROLE_CONTEXT]` 回显）/
WL-11.6（角色级 MCP / 快照技能）先红（**2026-09-29 更正**：原文写的「workflow」已不再是 WL-11.6
的断言对象，见 WL-11.6 与 §8.12）。**本轮（2026-09-20 注入层重构）未实机跑**：
worktree 内无宿主运行实例，登记为「未验证 + 原因」，由合入后在 base repo 实跑；
本轮已跑的自动化证据见上行。
**2026-09-23（order 65 / 默认角色反转）同样未实机跑**：`pnpm desktop:session-smoke` 与
`pnpm desktop:session-smoke -- --role 默认角色` 都没执行，尽管 `scripts/meka-session-smoke.mjs`
**已按新契约重写**（WL-11.6 的新反向断言 + WL-11.17 的两行检查）。
**2026-09-29（Meka 最小随包交付）仍然没跑，并且 smoke 脚本本身现在需要先改**（战斗角色分支会自报
「未找到角色清单」，见 WL-11 的 2026-09-29 块与 §8.12 第 4 条第 7 项）。

> 编号说明：WL-16 为新增项；WL-7 与 WL-15 的编号不复用（§6）。本轮把
> `mekaRuntimeInjection.ts` 的三个形态（及两个跨形态共享的解析入口）收编到同一层，并顺手
> 修掉了「全局 MCP 注册漏传 Pi 不报错」这一失效形态（D2）；这不是新能力，而是把既存能力的
> 不变量钉成可执行断言。对抗性审查后的修复（P1-A / P1-B / P1-C）补了两条有意差异 D2.1 / D2.2、
> 段落 id 唯一性断言与 4 组追加用例；**交付前审查又补了 D2.3**（抛错路径的增量写 → 原子写，
> 由 1204 组新旧差分定位）、按 §8 统一模块命名、并修掉两份新文档里失准的代码锚点
> （见 [`meka-injection-layer.md`](meka-injection-layer.md) §7 与
> [`../migrations/xdmaker-meka-to-cindy.md`](../migrations/xdmaker-meka-to-cindy.md) §6.49）。

> **2026-12-01 追加：order 75 `meka.session-prompt`（PSB 会话提示词）**。段集合由 5 段构成
> （55/60/65/70/75，见 `mekaInjectionTypes.ts` 的 `MEKA_PROMPT_SEGMENT_ORDER`）；仅在**首次启动**
> 注入一次（`mekaResolvePlan.ts` 的 `isFirstTopLevelLaunch`：无 resume、行 `sdkSessionId` 空或
> `'<pending>'`/`'<failed>'`、非 worker（opts/`vendorOptions.orcaRole`/行三处）、非 fork/side-chat），
> 数据源缺失或失败时整段不渲染。代码锚点：`meka-injection/mekaPrompts.ts`（`mekaSessionPrompt` /
> `MEKA_SESSION_PROMPT_MARKER`）、`meka-injection/mekaResolvePlan.ts`（`resolveSessionPromptText` /
> `resolveSessionPromptWorkspaceType`）、`meka-injection/mekaSessionPromptSource.ts`（进程级注册表）、
> `meka-psb/mekaPsbSessionPrompts.ts`（`GET /api/meka/session-prompts` 只读客户端）、
> `maker-host/meka-session-prompts.desktop.ts`（main 装配）、`bootstrap-electron.ts`（
> `startMekaSessionPromptSource()`，与 Meka 模型供应分开注册）。上面的「自动化门禁」命令已补
> `src/main/meka-psb/__tests__/mekaPsbSessionPrompts.test.ts`；当前实跑口径为
> `mekaPsbSessionPrompts.test.ts` 13 例 + `mekaRuntimeInjection.test.ts` 38 例 +
> `mekaRuntimeInjectionBaseline.test.ts` 19 例 = **3 文件 / 70 例通过**（基线用例数应以当前文件为准，
> 上文历史记录里的 28 条不再适用）。`psb:` 会话只走 transport 级窄分支（不写绑定 /
> `vendorOptions` / 技能 / MCP）。**未验证**：真实 PSB 200 与真实 Cindy JWT（PSB 0.1.148+ 已放开
> 参数，见 `psb-remote-workspace-contract.md` 的 CINDY-RW-18）、真实 Electron 会话里模型行为。

### WL-17 Meka 会话绑定随 `.cshare` 往返（导入端本机重新解析）

**保护的不变量**：`.cshare` 的 `manifest.meka` 段**只承载绑定身份**（`projectId` / `roleId` /
`legacyRole` / 历史 `target` / 冻结 `formal`），**绝不**承载项目与角色的配置内容、P4 绝对路径、
每会话技能快照或 MCPRouter 凭证；导入端必须在**导入机**用与新建 Meka 任务**同一套**解析口径
（同一个 `getMekaProjectById`、同一个 `resolveMekaProjectWorkspacePath`、角色必须存在且属于该项目）
重新解析绑定，并按**本机**项目配置重取 `additionalPaths`。**全有或全无**：任何一环解析不出来
（项目缺失 / 角色缺失或不属于该项目 / 工作目录解析不出 / 遗留四角色会话 / 解析抛错）一律降级为
**普通任务**并把损失作为 note 回传给用户，**绝不**落出 `workspace_kind='meka'` 但缺 project/role
的半绑定行（运行期对那种行直接抛 `Meka session requires a project and role`）。绑定可恢复时
工作目录由项目解析得出、不再要求用户选目录，且**不套 worktree**。`formatVersion` 标 2，
`minReaderVersion` **保持 1**（该段 additive，旧读端读成普通任务不引入错路径/凭证；抬门槛只会让
旧版本拒读；对照 `orca` 段必须抬到 2）。协同（Orca）包**只绑 lead**，Worker 不被绑定；
`legacyRole` **携带但不恢复**（运行期对**该项目**的共享默认角色
`<projectId>-default-role` 会自行派生 —— 2026-09-23 之前写死为 saga2 的 `general-development`，
该角色已退役，见 `shared/meka-projects.ts` 的 `RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES`；
导入端刻意不复制）。

**代码锚点**：`session-share/xdtshareFormat.pure.ts:260`（`XdtshareMekaManifest`）、`:243`、`:246`、`:297`、`:438`（`validateMekaSection`，坏字段 ⇒ `SHARE_FILE_INVALID`）、`:47`/`:49`（版本常量）；
`session-share/sessionShareExport.ts:694-695`（仅 Meka 行构造该段）、`:817`（`coarseWorkspaceKind`；`manifest` 在 `:711`、`session.json` 在 `:786` 写同一口径）、`:699-705`（formatVersion 2 / minReaderVersion 不抬）；
`session-share/mekaShareBinding.ts:125`（只读解析）、`:150`、`:155-171`、`:175-177`、`:203-211`、`:32-42`（五种降级原因）；
`session-share/sessionShareImport.ts:421-427`（导入前解析）、`:429-430`（忽略传入 workingDir）、`:630`/`:1466`（损失 note）、`:660`（不套 worktree）、`:960`（route lock）、`:992`/`:1483`（提交后一条 UPDATE 落绑定）；
`meka-injection/mekaResolvePlan.ts:302-304`（半绑定行的运行期拒绝：`throwIpcError('INVALID_PARAMS', 'Meka session requires a project and role')`）、`:351`（首次启动按本机角色重新冻结快照的物化点；`nativeSkillMount` 在 `:156-162`）；**注入层现在完全不读 `opts.workingDir`**（该文件全文零命中）
> **锚点更正（2026-09-29）**：本行原文的 `:587-589` / `:645` / `:194-199` / `:721` 与
> 「`combatProjectPathsPrompt(opts.workingDir)` 注入项目路径段」都已过期 —— 该函数已随战斗段删除，
> 项目根改由 `resolveMekaRuntimeConfig` 从**项目行**（`meka_projects.path`，`'saga2'` 走 P4 根
> sentinel）解析，不再经注入层传入。上列是复核后的当前值。
> `session-share/**` 与 `localDb/mekaWorkspace.ts` **本批未被改动**，其锚点未变。
`localDb/mekaWorkspace.ts:26`（工作目录解析器本体，导入端与新建 Meka 任务共用；新建任务侧调用点 `localDb/ipc/sessions.ts:1360`）；
`SessionShareImportWizard.tsx:200-203`（绑定可恢复则不需要用户选目录）。

**已知限制（有意取舍，可选后续项）**：绑定由导入事务**提交之后**的一条 `UPDATE` 写成，未进入
事务 INSERT 的固定列清单——`localDb/worker/opHandlers/tx.ts:2731-2737`、
`localDb/client/WorkerThreadTransport.ts:1181-1182`、`localDb/client/tx/types.ts:482-513`
三处在本次改动范围之外。窗口内崩溃留下的是**完整普通任务**，不是脏行。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/session-share`
—— `sessionShareImport.test.ts`（**Meka 绑定断言自 `:1767` 起共 10 条**（2026-09-23 第三轮同步实测；
此前记 `:1731` 起）：`:1767` 可解析包导入真 Meka 任务 / `:1815` 项目缺失 /
`:1829` 角色缺失 / `:1845` 角色属于别的项目 / `:1860` P4 根未配置 / `:1876` 遗留包 /
`:1903` 绑定写入失败 / `:1913` 无 `meka` 段的包行为不变 /
`:1935` 导出→导入往返保住绑定 / `:2020` 协同包只绑 lead）、`sessionShareExport.test.ts`（3 条）、
`xdtshareFormat.pure.test.ts`（2 条）。
**验证状态（2026-09-22 登记）**：用例已随改动落地，但**登记人未运行**（未跑任何仓库门禁）；
本项全部锚点由阅读当前源码得出，属 documented-only。
> **夹具更正（2026-09-23 W25 批次，只追加不改写上面的原句）**：上面「角色缺失」那条用例的角色行
> 夹具原先**手写字面量**（硬编码 `general-development` 等可能已不存在的角色行）⇒ 夹具本身掩盖了
> 「角色被删/改名后导入应走 `role-missing`」这条行为（假绿）。现已改为**从包内注册表派生**
> （`BUILTIN_MEKA_PROJECTS` + `mekaDefaultRoleId`，`sessionShareImport.test.ts` 的
> `bundledDefaultRoleRow`）：注册表里查不到 ⇒ 夹具**不再提供该行**，导入端会真的走 `role-missing`。
> 登记的是**夹具现在派生自注册表**，**不声称这些用例已实跑**（W25 未跑任何门禁）。

**实机验证**：**未实机验证**。待跑：真实 Electron 里导出一个 Meka 任务 → 另一 profile 导入 →
首次启动确认绑定到本机项目/角色并重新冻结技能快照；反向确认项目/角色缺失时提示「按普通任务
导入」且角色提示词、角色技能与角色 MCP 都不生效；跨版本确认旧客户端读同一包得到普通任务。
`desktop:session-smoke` 未跑。

### WL-18 Pi 的宿主技能快照与 Meka 运行时 MCP（取代原 D1）

**保护的不变量**：`MEKA_AGENT_CAPABILITIES` 的 pi 两列都是 `true`，且**声明与实际装配两层都必须
成立**：① **进程级 Meka MCP** —— `mcp-integrations/meka-runtime-mcp.ts` 的
`isHarnessBridgeBootstrapContext` 必须同时包含 `codex` 与 `pi`（工厂阶段 ctx 形状同构：
`agentKind` 是 harness 自己、没有 `sessionId`、带 `getSessionContext`），否则 provider 连 bridge
的 server 工厂表都进不去，会话再怎么声明 `mekaMcpProviderIds` 都拿不到。**放行只到工厂阶段**：
真实可用性仍由 tool-call 时的会话 ctx 按 `vendorOptions` 裁决，因此普通（非 Meka）Pi 会话
**看得到 facade 但调用 fail closed**——与 codex 同形态，既不是 Pi 特例，**也不是**按会话增删
server。② **宿主技能快照** —— Pi 用**既有**的显式 `--skill <目录>` 通道逐个挂
`<pluginPath>/skills/<id>`，排在项目 Skill **之前**；只挂直接含 `SKILL.md` / `skill.md` 的真实
目录，隐藏项与 symlink 跳过；**远端会话（`remoteHostId`）与 review 会话一律不挂**（不把本地
路径透传给远端 harness），根不可用降级为不带 `--skill` 启动并 `logger.warn` 留痕，不抛错。
新增的是**路径**不是正文，argv 预算守卫（`pi-harness.md` §4 不变量 12，
`PI_WINDOWS_SPAWN_ARGV_BUDGET = 30_000`）口径与预算**不变**。**远端（SSH / MCPRouter worker）
Pi 会话仍不获得任何 Meka 技能投递**——Meka 远端技能投递目前只有 codex 通道，这是平台事实。
`mekaPolicyProviderRefs` 仍无消费者。

**代码锚点**（**2026-09-29 逐条打开文件复核；`meka-runtime-mcp.ts` 因删除两个战斗工具与战斗依赖恢复
而整体前移**）：`meka-injection/mekaAgentMatrix.ts:41-63`（三层冻结矩阵）、`:62`（pi 两列 `true`）、
`:74-76`、`:79-81`；
`mcp-integrations/meka-runtime-mcp.ts:77-80`（`isHarnessBridgeBootstrapContext`；两个 agent 的判定在
同一行 `:79` 的 `return context.agentKind === 'codex' || context.agentKind === 'pi'`）、`:870-887`（`routerProvider`，`name: 'mcp_router'` 在 `:871`）、`:931-950`（`mekaDesignProvider`）、`:952-1037`（`InlineMekaMcpProvider`）；
`maker-host/index.ts:2362`（`_mcpProviders.pi` 赋值）与 `:2367`（注册调用点，在其之后）；
`packages/maker-core/src/agents/pi/host-skill-mount.ts:69`（`:76` 远端会话、`:77` review、`:51-60` 入口判定、`:83-85` 隐藏项与 symlink、`:89`/`:94-96` 降级、`:62-68` 稳定性要求）；
`packages/maker-core/src/agents/pi/index.ts:205`（import）、`:3727`（调用）、`:3732-3738`（unavailable 留痕）、`:3764`（argv 注入，排在 `:3765-3767` 的项目/Bot Skill 之前）、`:3770`（argv 预算守卫）；
`meka-injection/mekaInjectionTypes.ts:96-99`（`MekaNativeSkillMount`）、`meka-injection/mekaMcpRegistration.ts:26-52`（注释块）与 `:60-63`（`skipped` 保留分支）。
> **锚点更正（2026-09-29）**：原文的 `mekaAgentMatrix.ts:38` / `:59` / `:71` / `:76`、
> `meka-runtime-mcp.ts:180` / `:1193` / `:1254` / `:1274`、`maker-host/index.ts:2303` / `:2308`、
> `mekaInjectionTypes.ts:117-123` 均**已漂移**，上列是复核后的当前值。**注意**：本次交付**没有**删除
> `isHarnessBridgeBootstrapContext`（它仍必须同时含 `codex` 与 `pi`，`codex`/`pi` 判定在 `:79`）——
> 该不变量原样成立，只是行号变了（见本文 §8 的禁止事项）。

**自动化门禁**：
`pnpm --filter desktop exec vitest run src/main/meka-injection src/main/mcp-integrations/__tests__/meka-runtime-mcp.test.ts`
—— `agentMatrix.test.ts`（4 条，含 pi 在 `runtimeMcp` 集合里）、`mcpRegistration.test.ts`（12 条，
含「三个 agent 都拿到两个 Meka provider」「inline 扇出到 pi」「没有 agent 走 `skipped` 分支」）、
`meka-runtime-mcp.test.ts:1277` 起 3 条（Pi bridge 真 HTTP 往返 / 普通 Pi 会话 facade 在但工具
fail closed / 工厂 ctx 与会话 ctx 的放行区别）。
`packages/maker-core` 侧：`src/agents/pi/__tests__/host-skill-mount.test.ts`（7 条）、
`pi-startsession-cleanup.test.ts`（宿主 Skill 根排在项目 Skill 之前）、
`pi-rpc-resource-discovery.integration.test.ts`（**真 Pi 二进制**：每个 `skills/<id>` 被加载为独立
Skill、非 Skill 文件不参与发现、不隐式复制进 `configHome/skills`）。
**验证状态（2026-09-22 登记）**：用例已落地，但**登记人未运行**（未跑任何仓库门禁），
真 Pi 二进制用例是否绿**未验证**；锚点全部由阅读当前源码得出。

**实机验证**：**未实机验证**。待跑：真实 Electron 建一个**配了角色级技能**的 Pi Meka 任务，确认角色技能
快照被 Pi 加载且 `mcp_router` 工具可真实调用；确认远端（SSH / MCPRouter worker）Pi 会话不挂本地
快照；确认普通 Pi 会话调 `mcp_router` 时 fail closed 的报错文案。
`desktop:session-smoke` 未跑。
> **2026-09-29 更正**：原文写「Pi 的 Meka **战斗**角色任务」——战斗角色（`combat-development`）与其
> 随包清单已删除，这类任务只能用**项目自有角色 / 默认角色 + 项目或插件技能**来构造（见 §8.12）。

> **2026-10-30 登记（远程读取工具的参数/失败语义）**：`list_remote_directory` 收到
> `""` / `"."` / `"./"` / `"/"` 等根目录简写时先归一化再调 `git.tree`；绝对路径、盘符、
> 含 `..` 的路径在本地返回 `MCPR_INVALID_INPUT`，不再打到 route 上。`classifyMcprFailure`
> 新增 `MCPR_INVALID_INPUT` 分类（`[INVALID_INPUT]` / `input was rejected` / `route schema`），
> 恢复文案明确「不是连接或登录问题」，不再落进 `MCPR_UNAVAILABLE` 的「检查网络 / 重新登录」。
> `list_tools` 回执新增 `note`：`mcp_*` 是 MCPRouter 路由器管理工具、与本项目无关；读 HEAD 用
> first-party 只读工具，服务器写文件用 Orca worker（`remoteHostId=mcpr:<instanceId>`，agent 限
> `claude-code` / `codex`），Git 与提交用 `mcpr-project-manager` 的 `git_*`。**验证**：
> `meka-runtime-mcp.test.ts` 23 条通过（含 3 条新增：根目录简写/绝对路径本地拒绝、
> `INVALID_INPUT` 分类、`list_tools` 引导）；**实机验证通过**：2026-10-30 真实 Electron 会话
> （本地 Pi Meka 会话 + `saga2` 项目）里 `path:"."` 不再误报、`list_tools` 的 `note` 生效、
> 同一会话按提示走 Orca worker 写入并以 `git_submit` 建出 MR。锚点以符号名为准。

### WL-19 Unity 只能走 Meka Unity 官方 CLI（拒绝一切 Unity MCP 配置）

**保护的不变量**：客户端**没有** Unity MCP 实现，且**不得**出现一个。项目 metadata、角色
manifest 与 inline transport 三条配置入口都必须**在加载期直接抛错**拒绝任何 id / entry 含
`unity` 的 MCP 配置（文案统一表达「Unity is CLI-only」），因此不存在把 Unity 工作路由回 MCP 的
配置入口；Unity 访问只能经官方 CLI 的 `unity_inspect` / `unity_execute`。
**能力诚实边界（不得含糊）**：官方 CLI 注册的是**九条 Pipeline command**——
`legacy_module_import_json` / `legacy_module_export_json` / `legacy_module_migrate_layers` /
`module_v2_component_catalog` / `module_v2_pattern_catalog` / `module_v2_snapshot` /
`module_v2_arrange` / `module_v2_validate_all` / `module_v2_capture`——加上
`unity_inspect(action=status|list)` 与 `unity_execute(action=open|command)`。**CLI 不是旧 Unity MCP
的超集**：旧 MCP 的编辑器控制面（控制台日志、包管理、菜单项、任意 GameObject / 场景 / 预制体 /
脚本操作，以及旧的 `skill_module` / `skill_effect` / `skill_timeline` 自定义工具）**没有 CLI
等价物**，控制台输出读 `%LOCALAPPDATA%\Unity\Editor\Editor.log`（上一会话 `Editor-prev.log`）。
任何文档不得臆造 CLI 工具名或暗示等价。

**代码锚点**（**2026-09-29 逐条打开文件复核；三道守卫全部仍在，但行号已漂移**
——`runtimeConfig.ts` 本批被大改）：三道守卫 `meka-projects/runtimeConfig.ts:480-487`（项目 metadata）、
`:853-858`（角色 manifest）、`mcp-integrations/meka-runtime-mcp.ts:1123-1125`（inline transport，
抛点在 `:1124`）；
产品口径正文 [`../product-rules/meka-skills.md`](../product-rules/meka-skills.md) 的 Unity 段；
SAGA2 工作区清理与未完成项见
[`../migrations/xdmaker-meka-to-cindy.md`](../migrations/xdmaker-meka-to-cindy.md) §6.55。
> **锚点更正（2026-09-29）**：原文的 `runtimeConfig.ts:403-409` / `:644-647` 与
> `meka-runtime-mcp.ts:1496-1500` 均已过期。**本次交付明确禁止删除这三道守卫**（它们属机制，
> 不属 workflow / 提示词 / skill 三类），实测仍在：项目 metadata 守卫在
> `Meka project metadata entry is not supported` 一带（`:485`）、角色 manifest 守卫在
> `a Unity MCP role entry is not supported`（`:857`）、inline transport 守卫在
> `prepareMekaRuntimeMcp` 内（`:1124`）。

**自动化门禁**：**无自动化覆盖**——全仓测试没有触发这三条拒绝路径的用例（既不实际触发抛错，
也不断言文案）；九条 Pipeline command 与两个动作的清单**没有仓库内代码锚点**（定义在 Meka Unity
插件侧，不在本仓），只能按插件侧事实登记。登记为缺口，补测另开一轮。

**实机验证**：**未实机验证**。待跑：用带 Unity metadata / 角色 manifest / inline 三类配置的项目
实际触发加载期抛错，确认是**拒绝**而不是静默忽略；对照官方 CLI 帮助输出逐项确认九条 Pipeline
command 与两个动作面，并确认旧 MCP 能力确实没有 CLI 等价物。
SAGA2 工作区的 `Assets/Editor/EditorSkillMcpTools/` 删除（Perforce changelist 6055799，94 文件）
与 10 个技能/文档改写**由任务下发方提供，登记人未核对**；其中 4 个被其它 Perforce 客户端
open for edit 的文件（`saga2_unity/AGENTS.md`、`.agents/skills/editor-unity-mcp/SKILL.md`、
`.agents/skills/editor-skill-editor-timeline/SKILL.md`、
`Assets/Editor/EditorMekaDesignImport/docs/2026-08-10-unity-authoritative-prefab-export-design.md`）
**仍指示旧 MCP 路径**，需队友释放文件所有权后才可收口——在它们改完前，「SAGA2 不再指示 Agent
走 Unity MCP」这一结论**不成立**。

### WL-20 孤儿内置角色行的读时回落（T2，2026-09-29 登记）

**保护的不变量**：用户库里 `is_builtin = 1` 的角色行**指向的随包清单文件可能已经不存在**（本次交付
删掉了 `resources/meka/roles/combat-development.json`，而**明确不做 DB 迁移**，孤儿行因此**必然
残留**）。这种行**不得**让会话打不开或让面板僵尸行报错：读取侧必须**回落到该项目自己的**共享默认
角色 `<projectId>-default-role`（由内存函数 `mekaDefaultRoleManifest()` 提供、从不落盘）并
`log.warn` 留痕。**只对「清单文件不存在」回落**——文件在而内容非法仍抛错（那是真实配置错误，
不得伪装成默认角色）。回落必须**两处共用同一条实现**：会话解析（`resolveRoleFile`，抛错 =
台账打不开）与面板读清单（`readRoleManifest`，抛错 = 僵尸行点开就报错）。

**代码锚点**：`apps/desktop/src/main/meka-projects/projectConfig.ts:755-767`
（`readBuiltinRoleManifestOrProjectDefault`：`tryReadBuiltinRoleManifest` → 缺失则 `log.warn` +
`mekaDefaultRoleManifest(projectId)`；**严格的 `readBuiltinRoleManifest`（`:732-739`）原样保留、仍是
唯一的事实源**）；消费点 `meka-projects/runtimeConfig.ts:732-737`（`resolveRoleFile` 的
`row.is_builtin === 1` 分支）与 `localDb/ipc/mekaRoles.ts:614-631`（`readRoleManifest` 的
内置行分派，import 在 `:27`）。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects src/main/localDb/__tests__/builtinMekaSeed.test.ts`
（`projectConfig.test.ts` 的「内置清单存在时仍读文件」与「文件缺失 ⇒ 回落、不抛」两侧、
`mekaDefaultRole.test.ts` 的 mock 契约、`builtinMekaSeed.test.ts` 的播种后孤儿行仍在）
—— **⚠️ 这条命令当前会红**，原因与本项无关（测试侧残留，见 §8.12 第 4 条）；
`pnpm --filter desktop run typecheck`。

**实机验证**：**未实机验证**。待跑（升级库形态）：在库里留一行 `is_builtin = 1` 的
`combat-development`（模拟存量用户），然后 ① 用该角色**新建 Meka 会话必须成功**，注入退化为
「该项目默认角色 + 平台基线 + order 65 引用清单」；② 在项目/角色面板点开该角色行**不得报错**
（显示的是回落后的默认角色清单），且 main 日志出现 `builtin Meka role manifest is missing; falling
back to the project default role`；③ **负向**：把该角色的清单文件放回但写成非法 JSON，必须**仍然抛错**
（回落只覆盖「文件不存在」）。

**不得据此做反向动作（红线）**：本项**不允许**在读取侧或迁移侧删除/降级用户库里的孤儿行 ——
「不清理孤儿行、只在读时容错」是维护者裁定的范围（不动项目/角色机制），见 §8.12 第 1 条。

### WL-21 空的随包内置角色目录（T3，2026-09-29 登记）

**保护的不变量**：`apps/desktop/resources/meka/roles/` 现在**没有任何随包角色清单**，而 **git 不跟踪
空目录** ⇒ 新 clone / CI / 干净 checkout 下该目录**不存在**。`readBundledRoleManifests` 的 `readdir`
遇到 `ENOENT` **不得抛错**，必须按「没有内置角色」返回 `[]` 并 `log.warn`；**其余 errno 照旧上抛**
（目录在但读不了是真实故障，不得静默当成「没有内置角色」）。`resources/meka` 本身**仍非空**
（`README.md` + 1 个 skill），打包前的资源树门禁因此仍然通过。

**代码锚点**：`apps/desktop/src/main/meka-projects/projectConfig.ts:505-530`
（`readBundledRoleManifests`：`try { readdir } catch { errno !== 'ENOENT' ⇒ throw; log.warn; return [] }`，
`:507-509` 是理由注释）；消费点 `readProjectConfigState`（`:637`）与 `saveProjectConfig`（`:694`）；
随包资产现状 `apps/desktop/resources/meka/`（`README.md`、`projects/saga2/project.json`、
`skills/通用/platform/platform-capabilities/SKILL.md`）；资源树门禁
`apps/desktop/src/main/__tests__/forgeMekaResources.test.ts`。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects src/main/__tests__/forgeMekaResources.test.ts`
（`projectConfig.test.ts` 的「目录缺失 ⇒ `[]` 且不抛」与「非 ENOENT ⇒ 抛」两侧；`forgeMekaResources.test.ts`
的「`resources/meka` 非空 ⇒ 打包门通过」）。

**实机验证**：**未实机验证**。待跑：在**干净 checkout**（`roles/` 目录不存在）里启动应用并读一次项目
配置 —— 必须没有任何 ENOENT 报错，且 `resources/meka/roles` 缺失被记为一次 `warn`；打包产物里
`process.resourcesPath/meka` 下有 `README.md` 与那一个 skill。

**边界（如实登记）**：本项只保证「目录不存在」被容错，**不保证**该目录存在；`resources/meka/README.md`
已写明 `roles/` 是「预留给随包角色清单、当前不存在」，**不得**为了让门禁有东西可读而随包一个占位角色。

### WL-22 角色显式选择的未知 bundled skill 的读时回落（T1，2026-09-29 登记）

**保护的不变量**：角色清单（**含用户项目文件 `builtinRoles` 里的快照**）显式选择的 skill id 若在
随包 catalog 里查不到，`resolveMekaRuntimeConfig` 的 skill 循环**不得**让整个会话解析失败，必须
`log.warn` + 跳过该 id。**平台基线 id（`MEKA_PLATFORM_SKILL_IDS`）例外：取不到仍然硬失败** ——
那是包损坏而非历史残留，静默降级会让平台能力悄悄消失。

**为什么必需**：`resolveRoleFile` 里**用户项目文件的 `builtinRoles` 快照优先于 T2 回落**，而旧版
角色编辑器 / `mergeBundledRoleFallbacks` 会把随包角色（含其 `skills` 选择）整份写进该快照 ⇒ 一个
仍列着 `combat-skill-configuration`（已随包删除）的存量快照会让**新会话建不出、存量会话打不开**。

**代码锚点**：`apps/desktop/src/main/meka-projects/runtimeConfig.ts` 的 skill 循环
（`~:848-860`：`if (!catalog.has(id) && !isMekaPlatformSkillId(id)) { log.warn; continue; }`）、
辅助判据 `isMekaPlatformSkillId`（`~:38-41`）、平台白名单 `MEKA_PLATFORM_SKILL_IDS`（`:37`）、
严格读取 `readBundledRuntimeSkill`（`~:265-281`，仍对平台 id 抛 `unknown bundled Meka skill`）。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects`（未知 id 跳过、
平台 id 仍抛两侧）。

**实机验证**：**未实机验证**。待跑：在库里放一个 `builtinRoles` 快照（含一个不存在的 skill id）的
项目上建新会话 —— 必须能建出并只记一次 `warn`；再把 `platform-capabilities` 从资源树移走 ——
必须仍然硬失败。

**边界（如实登记）**：只容忍「catalog 里查不到」；id 在 catalog 里但读取失败 / frontmatter 非法仍
上抛（那是包损坏）。清空 `saga2/project.json` 的 `roleDefaults.skills` 是**另一层**内容修正
（消除随包内引用），**不能替代**本项。

### WL-23 角色 prompt fragment 文件缺失的读时回落（T4，2026-09-29 登记）

**保护的不变量**：角色清单里的 `promptFragments[].path` 解析出的文件**不存在**时，`promptText`
组装**不得**让整个会话解析失败，必须跳过该条 + `log.warn`；**路径逃逸 / 非法编码 / 空 path 等真实
配置错误照旧上抛**（只容忍 `ENOENT`）。

**为什么必需**：`combat-development` 的内置快照携带 5 条 `promptFragments`（`prompts/combat-*.md`
×5，已随包删除），而快照优先于 T2 且按「内置行」解析 ⇒ fragment 根仍是 `resources/meka/roles/`
⇒ **ENOENT**。曾一度判断「唯一声明 fragment 的角色已随包删除 ⇒ 没有触发路径」并回退本项，
**该判断是错的** —— 它漏了用户项目文件里的快照，会让这类项目新会话建不出、存量会话打不开。

**代码锚点**：`apps/desktop/src/main/meka-projects/runtimeConfig.ts` 的 fragment 循环
（`~:809-834`：`try { readRoleRelativeFile } catch { code !== 'ENOENT' ⇒ throw; log.warn; continue }`）；
解析与逃逸校验 `readRoleRelativeFile` / `resolveRoleRelativePath`；空 path 的显式错误不变。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects`（ENOENT ⇒ 跳过 +
一条 `warn`；逃逸路径 ⇒ 仍抛两侧）。

**实机验证**：**未实机验证**。待跑：在库里放一个带已删 fragment 路径的 `builtinRoles` 快照的项目上
建新会话 —— 必须能建出、跳过该 fragment、并记一次 `warn`。

**边界（如实登记）**：仅容忍 `ENOENT`；不得把真实的逃逸 / 编码错误也吞掉。**T5（合成默认项目配置）
有意未落地** —— `saga2/project.json` 继续随包 ⇒ 项目配置缺失不触发，且合成默认配置属动机制。

### WL-24 随包 SAGA2 元数据基线与真实工作区的一致性（2026-09-29 登记）

**保护的不变量**：`apps/desktop/resources/meka/projects/saga2/project.json` 的 `metadata[]` 是**随包出厂基线**，
它是「没有项目根 override 时」的 order-65 项目参考清单正本。它的每一条必须满足：

1. **机械字段与真实工作区一致** —— `sourcePath` / `itemType` / `name` / `contentFingerprint`
   （`sha256(file bytes)`）/ `subProjectPath` 必须与 <P4 根> 上现行文件逐一对应；
2. **策展字段是人写的且不注入失效信息** —— `description` 是**注入给模型的提示词内容**，必须
   （a）长度 ≤ 300 码点（超限会在运行期被截断补 `…`，超出部分等于死文本）、（b）不含换行 / 竖线 /
   反引号（否则破坏 `作用范围 | 绝对路径 | 用途` 的行格式）、（c）描述**文件当下真实内容**，
   文件正文自身失真时以事实为准而不是照抄；
3. **`basic.path` 必须保持 token `saga2`** —— 写成绝对路径会把基线绑死到某台机器；
4. **`enabled: false` 的条目不得被重扫翻回 true**（本次为 5 条），且**每条禁用都必须在 `notes` 里
   留痕**（为什么禁用 + 权威副本在哪）—— `notes` 不进 prompt，是唯一既持久又不花 token 的登记处；
5. **别名只有两种合规形态** —— 同目录 `CLAUDE.md` 与 `AGENTS.md` **逐字节相同**，或
   `CLAUDE.md` 一侧内容仅为 `@AGENTS.md` 一行。内容副本即视为漂移（见 §6 的真实事故）。

**为什么需要它**：项目根 override 存在时随包基线被**整体遮蔽**（metadata 数组不与 override 合并），
但**新机器、干净 profile、override 解析失败回落**时它以正本身份生效；且 `description` 会作为
order-65 段的「用途」列进入模型上下文，属于**随包注入内容**，正是本仓「随包只留平台机制、内容摆在
台面上」这条边界的落点。

**代码锚点**：`apps/desktop/src/main/meka-projects/metadataScanner.ts:338`（`sha256` 指纹）、
`:21-46`（重扫写什么、留什么：保留 `description`/`displayName`/`notes`/`enabled`/`disciplines`/`domains`，
重写 `name`/`contentFingerprint`/`subProjectPath`/`sourcePath`）、`:293`/`:309`/`:329`/`:420`
（别名漂移检测的判定与调用）、`projectConfig.ts:633-678`
（随包基线 → 项目根 override 的读取优先级，metadata 不合并）、`projectConfig.ts:686-698`
（写盘只写 `<projectRoot>/.meka/project.json`，**从不写随包文件**）、`runtimeConfig.ts`
（order-65 `projectReferences` 的构造与 300 码点折叠、`:204-226` 重名 skill 的 `-2` 消歧）。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/meka-projects`。其中：
- `runtimeConfigProjectFiles.test.ts` **直接读取本文件**（随包真实基线）解析角色与项目默认 MCP；
- `projectConfig.test.ts` 断言 `metadata.length > 30`；
- **`saga2BundledBaseline.test.ts`（本项专用守卫，8 例）**：严格 `JSON.parse`、头部身份、
  `basic.path` 非绝对、逐条字段完整性（含 `enabled` 必须是 boolean、`rootPath` 必须缺省）、
  键唯一、描述 ≤ 300 码点且不含 `|` / 反引号 / 换行、**禁用条目必须带 `notes`**、
  `projectMetadataSelection` 无悬空引用。已做变异咬合证明（指向坏副本 ⇒ 相应断言变红并点名条目）。
- **禁止**用 PowerShell 的 `ConvertFrom-Json` 代替严格解析：它容忍尾随逗号，Node/Electron 不容忍
  —— 本仓真实发生过一次（尾随逗号 ⇒ 31 个单测红）。

**实机验证**：**未实机验证**（本次只做了静态 + 严格解析 + 单测 + 对真实工作区只读实跑别名谓词）。
待跑：在**没有**项目根 `.meka/project.json` 的干净环境里启动应用，读一次项目配置，确认 order-65
参考清单为 66 条、描述未出现截断 `…`、`enabled=false` 的 5 条未被注入；并在打包产物上确认别名
漂移告警按预期出现。

**边界（如实登记）**：本项目根的 override 是**用户数据**，本仓既不读写它也不为其背书；本项只保证
**随包出厂基线**自身正确。若某台机器上项目的 skill 清单与随包基线不同，以该机器 override 为准。
**同名不同路径是合法的**（见治理文档 §4 第 4 条）：重名时 `normalizeDiscoveredSkillId` 依次加
`-2`/`-3` 消歧是设计行为，**不要**把它当成需要合并或警告的对象。

### WL-25 Meka 项目首次派发 Worker 时就地开团队（2026-10-08 第五轮同步登记）

**保护的不变量**：Meka 的 MCPRouter 项目**可以直接使用** —— 当 lead 会话上还没有 active team 时，
`createWorker` 必须**就地** `startTeam`（并在 worker preflight 失败时**回滚**刚开的那个团队），
而不是像上游那样以 `NOT_FOUND` 拒绝；否则「让 MCPRouter 项目直接可用」这条 Meka 能力失效。

**与上游的关系**：**刻意分歧（保留例外）**。上游 `createWorker` 在无 active team 时返回 `NOT_FOUND`；
本仓行为来自 Meka 提交 `aa930890ab fix(meka): make MCPRouter projects directly usable`。第五轮上游同步
把它与上游新增的授权 guard 链（`getWorkerPermissionModeOverride` / `assertCurrent` /
`assertCreatedCurrent` / `createWorkerInTeam` / rollback）**合成单一实现**，没有留两套并行状态机。

**代码锚点**（2026-10-08 逐条实测；**以符号名为准**）：`apps/desktop/src/main/maker-ipc/orcaLifecycleService.ts`
的 `createWorker`（约 `:258`）内 `const started = await startTeam({...})`（约 `:265`）与失败回滚分支；
`startTeam` 定义在同文件（约 `:379`）。上游 guard 链的注入点在 `maker-ipc/register.ts` 的同名 deps。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-ipc/__tests__/orcaLifecycleService.test.ts`，
其中 `automatically starts a team before creating the first worker`（约 `:358`）与
`rolls back an automatically started team when worker preflight fails`（约 `:386`）是本项**专用守卫**；
同文件里的上游用例（授权 guard、`permissionMode` 收口）必须**同时**通过 —— 这条组合正是「两侧语义都成立」的证据。

**实机验证**：在 Meka 项目里对**尚未开团队**的 lead 直接派发 worker → 应当成功建组并派出，而不是报
`NOT_FOUND`；preflight 失败时不得留下空团队。

**边界**：只对「无 active team」这一前置生效；已有团队时语义与上游一致。**不得**把它扩成绕过授权 guard
的通道（`assertPluginWorkerAutoAuthorized` 等把关必须仍在位）。

### WL-31 新建本机 Meka 助理会话前提示 Meka 插件更新（2026-11-30 登记）

**保护的不变量**：准备**新建**一条本机 Meka 助理会话时，在打开草稿之前，若已装的 Meka 插件
有可用更新，必须弹共享确认框询问是否先更新：`去更新` 跳到 `/cc-agent/meka/plugins` 并**停止
本次新建**，`继续` 只关弹窗、按原流程继续新建。触发只认新建入口：侧栏 Meka 项目行的普通 /
正式流程「新建对话」，以及草稿页工作区选择器选中 Meka 项目（`source === 'meka-project'`）。
**切换、返回或重新打开已有会话不得触发**。检查必须**只读**且轻量：只对账本里已装的插件做批量
`resolve`，不读全量目录、不触发默认安装或自动更新对账；市场不可达、检查失败或 2 秒内无结论时
**fail-open**（不弹、也不阻断新建）。

**为什么需要它**：这是 Meka 私有产品线在「新建会话」入口上的额外行为，且依赖 Meka 独立市场
账本与 `source === 'meka-project'` 的显式选择；上游同步若覆盖侧栏新建入口或插件市场读取路径，
可能让提示静默消失、误读 Cindy 渠道的插件列表，或退化成每次打开会话都打扰用户。

**代码锚点**：渲染层
`apps/desktop/src/renderer/features/cc-agent/hooks/useMekaPluginUpdatePrompt.ts`
（`confirmBeforeNewMekaSession`，2 秒 fail-open、确认与跳转）、
`CCAgentSidebarUpper.tsx` 的 `handleCreateRegularMeka` / `handleCreateFormalMeka`、
`NewMakerDraftRoute.tsx` 的 `handleModePickerSelect`（`source === 'meka-project'` 分支）；
`apps/desktop/src/renderer/features/plugin/lib/mekaPluginUpdateCheck.ts`（60 秒按 owner 缓存、
并发合并、`ghosts:changed` 立即作废、失败 fail-open）；主进程
`apps/desktop/src/main/plugin-market/service.ts` 的 `pendingInstalledUpdates`；IPC
`meka-plugin-market:pending-updates`（`registerIpc.ts` / `preload.ts`，只返回
`PluginPendingUpdate` 三字段）。

**自动化门禁**：
- `pnpm --filter desktop exec vitest run src/renderer/features/cc-agent/__tests__/mekaPluginUpdatePrompt.test.tsx`
  —— 有更新时「去更新」停止新建并跳插件页、「继续」继续新建、无更新静默、市场不可读仍新建、
  `ghosts:changed` 后立即重读；
- `pnpm --filter desktop exec vitest run src/renderer/features/cc-agent/__tests__/mekaPluginUpdatePromptWiring.guard.test.ts`
  —— 接线契约（guard tier）：侧栏 `handleCreateRegularMeka` / `handleCreateFormalMeka` 两个新建入口都先过
  `confirmBeforeNewMekaSession`、侧栏里不再有第三个调用点（已有会话点击路径不接）、草稿页
  `source === 'meka-project'` 分支先过确认再读项目；2026-11-30 由 `mekaSessionPresentation.test.ts`
  的同名断言迁入——这类「哪个调用点接确认」的源级断言是跨文件接线，不是单模块运行期行为，
  `check:test-hygiene` 的 source-read 规则只允许它出现在 guard tier（`desktopGuardInclude`）；
- `pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/service.test.ts -t "pending installed Plugin updates"`
  —— 只 resolve 已装插件、不调用 `defaults` / `catalog` / `listAll`；无安装时不打市场；
- `pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/ipcErrorBoundary.test.ts`
  —— 新通道仍走 `invokePluginMarket` 边界。

**实机验证**：**未实机验证**。待跑：装一个 Meka 市场插件并让市场存在更高版本 → 从侧栏 Meka
项目行点「新建对话」→ 弹窗出现；点「去更新」落在 Meka 插件页且没有创建草稿；点「继续」
正常打开草稿；切换 / 返回已有会话不弹窗；在草稿页选中 Meka 项目同样弹窗；断网或 MCPRouter
不可达时新建不受阻。

**边界**：只负责提示与跳转，**不代用户安装或更新**；真正的更新仍走插件页现有包校验、权限确认
与安装事务。提示不提供「以后不再提示」。已装插件集合变化会让 Renderer 缓存立即作废，避免刚
更新完又拿旧答案询问。

### WL-36 `app-context` 当前用户（插件可见的提交人显示名，2026-12-02 登记）

**保护的不变量**：插件 app-context 信封的 `context.user` 是**只读**的当前用户身份（显示名 + 邮箱，仅在有名字时
出现），供插件在自己的界面/工具里展示「当前是谁在操作」。它必须由宿主在注入时统一派生
（`buildGhostAppContext` 的 `GhostAppContextUser`）：未登录/无用户时**字段不存在**（不是空对象）；显示名做 trim；
只透出显示名与邮箱，**不含 token / 账号 id**；插件忽略未知/未来字段而不是失败。这是 Meka 在
`apps/desktop/src/shared/ghost.ts` 上**加字段**的差异（上游没有该字段）：上游同步整份取上游新版会静默丢掉它，
`audit:merge` 结构审计抓不到，必须按本项语义验收。

**代码锚点**：`apps/desktop/src/shared/ghost.ts:4207`（`GhostAppContextUser` 接口）、`:4218`（`ghostAppContextUser`
派生/trim）、`:4234`（`buildGhostAppContext` 构造 `user`）、`:8598`（`GhostAppContextResult.context.user` 只读投影）；
注入点 `apps/desktop/src/main/cindy-brain/index.ts:307`（import）、`:1093`（注释：未登录时省略 user、不含 token/账号 id）、
`:1100`（app-context 构造调用）。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/shared/__tests__/ghost.test.ts`（含
`buildGhostAppContext` 断言：登录态 `user` 原样、显示名 trim、登出 `user` 为 `undefined`、未提供时**不含**该属性）。

**实机验证**：**未执行**。在会读 app-context 的插件页（如 `meka-unity`）打开面板，确认能看到当前登录用户的显示名；
登出后再打开，字段消失且插件不报错。合成用例不能替代该实机步骤。

**与上游的关系**：刻意新增（Meka 私有加字段）。上游同步时不得整份覆盖 `shared/ghost.ts` 丢掉该字段；本项与
WL-9 的 `channel:'meka'` 同属「在上游高频共享文件里加字段」的形态。

### WL-37 插件执行器直调与会话忙态（2026-12-02 登记）

**保护的不变量**：插件通过 `executor-request` 能力 slot 直调宿主执行器时，宿主必须按 manifest 声明的
`executor.targets`（最多 **8 组 × 每组 16 个工具**，重复 `ghostId` 自动合并）与当前安装记录/代次核对后才派发；
权限键固定为 **`executor:<ghostId>:<tool>`**，默认拒绝、可逐条拒绝，不得放宽成按插件整体授权。插件向会话投递的
「跟进动作」（卡动作/确认后继续）必须让会话进入忙态并持有到有后续结果：`GhostSessionActivityTracker` 的
TTL `GHOST_SESSION_ACTIVITY_TTL_MS = 180_000`、单动作上限 `GHOST_SESSION_ACTION_MAX_MS = 600_000`、
「点击后必须有后续」窗口 `GHOST_SESSION_CARD_ACTION_FOLLOW_UP_MS = 120_000` 是产品可见的行为边界；超时/取消要
释放而不是永久占忙；`executor-request` 返回结构化失败（`ok:false` + `callId`）时插件必须能收口而不是卡在进行中。
上游同步时不得把执行器 slot、`executor-request` 分支或忙态收口回退成「无校验直调」/「卡动作不占忙」。

**代码锚点**：`apps/desktop/src/shared/ghost.ts:262`（`GhostExecutorNeeds`）、`:1930`（manifest `executor?`）、
`:2636-2639`（`executor:<ghostId>:<tool>` 权限键派生）、`:5633-5663`（manifest 校验：targets 1–8、tools 1–16）；
`apps/desktop/src/main/cindy-brain/ghostExecutorSlot.ts:70`（`createGhostExecutorSlot`）与 `:76-96`
（`executor-request` 载荷校验：ghostId/tool/args 形态、args 可序列化与大小上限）；
`apps/desktop/src/main/cindy-brain/ghostSessionActivity.ts:62/77/93`（TTL/上限/跟进窗口）与 `:125`
（`GhostSessionActivityTracker`）。工程契约正本见
[`plugin-security-and-authoring.md`](plugin-security-and-authoring.md) 的「插件 → 插件代调 / `executor`」段。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/ghostExecutorSlot.test.ts src/main/cindy-brain/__tests__/ghostSessionActivity.test.ts`；
manifest 校验另有 `pnpm --filter desktop exec vitest run src/shared/__tests__/ghost.test.ts`。

**实机验证**：**未执行**。装一个声明 `executor.targets` 的插件并点其执行器入口：宿主按声明目标执行且先弹确认；
把 manifest 声明改成越界（>8 组 / 每组 >16 工具）时安装/启用被拒；插件卡动作后会话出现忙态，直到后续结果到达或
跟进窗口超时释放；`executor-request` 失败时插件显示失败而不是卡在「进行中」。合成用例不能替代该实机步骤。

**与上游的关系**：刻意新增（Meka 私有能力 slot + 权限项扩展，2026-11-30 起）。上游同步时按本项验收，不得把
`executor` 段、`executor-request` 分支、权限键或忙态收口丢掉；它们属插件基座红线，改动需按
[`plugin-security-and-authoring.md`](plugin-security-and-authoring.md) 的确认门处理。

## 4. 最小自动化集合

每次同步后的阶段 B 必须全绿。命令与覆盖项：

| 命令 | 覆盖 |
| --- | --- |
| `pnpm audit:merge -- --merge-commit <sha>` | 结构层静默丢失（先决条件） |
| `pnpm test:runner` | WL-14 + 发布/身份自测（`meka-release-flow`、`meka-release-identity`、`brand-identity-sync`） |
| `pnpm --filter desktop typecheck` | 全部 WL 的编译面 |
| `pnpm --filter desktop run db:validate` | WL-11（Meka schema 与列存在；migration 冻结本身是上游机制，见 §7） |
| `pnpm test:db` | WL-11 |
| `pnpm test:unit` | 全量单元（含各 WL 项的定向用例） |
| `pnpm check:i18n` | WL-13 |
| `pnpm check:i18n-glossary` | WL-13 |
| `pnpm check:brand-terminology` | WL-6、WL-13 |
| `pnpm check:endpoints` | WL-5 |
| `pnpm check:design-inventory` | UI 台账（Meka 面板计入） |
| `pnpm check:dev-docs` | 文档契约与内链 |

> 阶段 B 的命令行门禁**不能替代**阶段 C 的实机验收：项目/角色的绑定、注入与侧栏归属
> 都是运行期语义，只有真实起实例才成立（见 §5）。
>
> **`pnpm test:unit:related` 不是 `pnpm test:unit` 的等价缩写**：它由 `scripts/test-workspaces.mjs`
> 驱动，改动集合含 `apps/`、`packages/` 之外的路径时会**先跑一遍 `test:runner`**（机制与
> `test:runner` 当前 3 个存量红灯见 §8.1 第 1 条）。因此它不能替代本节表格里的 `pnpm test:runner`
> 一项，也不得把 `test:runner` 的存量红灯记成「本次交付引入」。

风险追加：跨模块/基础设施改动按 `docs/dev-rules/development-workflow.md` 追加
`pnpm test:all`；插件基座改动另需白名单批准（见 `plugin-security-and-authoring.md`）。

> **⚠️ 2026-09-29 现状（Meka 最小随包交付）——本节的集合目前不可能全绿，原因已定位**：
> 本批**没有跑任何门禁**（交付方被明确要求静态推理），且工作树里存在**必然失败的测试侧残留**
> （`src/main/meka-projects/__tests__/combatWorkflowPolicy.test.ts` 等三个文件 import 已删除模块、
> `mekaRuntimeInjection*.test.ts` 传已删除的 deps / 断言已删除的键、`builtinMekaSeed.test.ts`
> import 已删除的 `resources/meka/roles/combat-development.json`、`runtimeConfig.projectReferences.test.ts`
> 的 `toHaveLength(10)` 与 F3 用例）。⇒ **清理这些残留之前，不得用本节的任一项当作本交付的通过证据**；
> 逐条清单与责任归属见 **§8.12 第 4 条**。

## 5. 实机验收序列

一键部分（隔离沙箱，不碰正式 profile）：

```bash
pnpm restart:desktop:remote
pnpm desktop:whoami
pnpm desktop:ui-smoke
pnpm desktop:session-smoke
```

- `pnpm restart:desktop:remote` → 期望 `DESKTOP_DEV_VERDICT=ready`。
- `pnpm desktop:whoami` → 确认沙箱实例就是本次要验收的 checkout 与 commit。
- `pnpm desktop:ui-smoke` → **程序化 GUI 验收**（CDP 驱动真实鼠标事件），覆盖
  WL-1.1 / WL-1.2 / WL-1.3 / WL-1.2-1.4（三卡）/ WL-2.1 / WL-2.2 / WL-2.3 /
  WL-2.4 / WL-2.5+WL-3.3 / WL-3.2 / WL-5.5+WL-6.1 / WL-6.5 / WL-10 / WL-13 共 14 项，
  逐项打印 `PASS / FAIL / UNVERIFIED` 与证据，`FAIL` 时退出码 1。
  它会自行处理两件容易出错的事：① **校验跑着的实例是否就是 HEAD**（版本行里的 commit 与
  `git rev-parse --short HEAD` 比对）——实例陈旧会直接 FAIL，这正是同步验收最容易犯的错；
  ② **把语言归一到简体中文并在结束时还原**，使断言与用户当前语言无关（否则中文文案断言在
  英文界面下会整片假红）。
  > **2026-11-12 实跑**：`UI_SMOKE PASSED — checks=15 pass=13 fail=0 unverified=2`（`0 FAIL`）。
  > **2026-11-23 起 WL-1.5 删除后为 14 项**；上方 15 项记录是当日历史，不据此重算。
  > 2 项 `unverified` = WL-1.2 / WL-1.3 的 MCPRouter / MekaDesign「配置」对话框：当前 profile **已连接**，
  > 入口被「断开」替代；为不打扰用户真实凭证未构造未连接态。**脚本已按连接状态分支**（已连接断言「断开」/
  > 未连接断言「配置」并开对话框），不再误报 FAIL。
- `pnpm desktop:session-smoke` → **程序化会话验收**（WL-3.2 + WL-11.1–WL-11.8 共 9 项）：
  > **2026-11-12 实跑**：`SESSION_SMOKE PASSED — checks=11 pass=11 fail=0 unverified=0`（脚本已扩到 11 项），
  > 详见 WL-11「2026-11-12 第七轮同步后复跑」块。
  从侧栏项目入口建草稿 → 断默认角色 → 切角色 → 真实发消息 → 交叉核对库行 / main 日志里的
  运行期配置 / 该会话的技能快照 / 侧栏归属。**它是唯一会真正建会话并调用模型的验收命令**
  （刻意如此：项目/角色机制的语义只在真实运行期成立）。
  **它是人工实机验收命令，没有任何自动化执行**（见 §3 WL-11 的「人工实机验收命令」条）；
  退出码同 `ui-smoke`（0 无 FAIL / 1 有 FAIL / 2 前置不满足）。
  > **`--dry-run` 不是「只读预览 / 安全空跑」（2026-09-23 更正）**：原先此处写「用 `--dry-run` 可只跑
  > 前 3 项草稿断言而不建会话」，**这句话是错的**。脚本只给 **6 处**检查加了 `dryRun` 守卫，
  > 而 **`WL-3.2` / `WL-11.1` / `WL-11.2` / `WL-11.8` 四处没有守卫**，会经 `createMekaDraft()`
  > 派发**真实 CDP 鼠标事件并改 hash**（不建会话、不调模型，但**不是纯只读**）。
  > **本次交付过程中曾执行过一次 `--dry-run`，按上述事实它并非纯只读。**
  > **⚠️ W25 批次更正（2026-09-23，只追加不改原句）**：`WL-3.2` / `WL-11.1` / `WL-11.2` /
  > `WL-11.8` **四处现已补上 `dryRun` 守卫**，dry-run 下返回 **`unverified`**，**不再伪造 PASS**
  > ⇒ 把 `--dry-run` 说成「只读预览 / 安全空跑」**现在成立**（dry-run 下真正执行的只剩只读检查
  > `WL-11.17/退役重绑`）。⚠️ 但**缺口仍在**：`main()` 末尾仍无条件 `pressEscape()` + 改
  > `location.hash`；marker 漂移仍是「漏报」路径（`unverified` ⇒ 退出码 0、横幅 `PASSED`）；
  > 陈旧实例 preflight 找不到版本行时返回 ok。**真实核对必须看 `unverified === 0`**。见 §8.8。
  > 另：**「通过」不等于「已核对」** —— marker 漂移等情形走 `ctx.unverified`，
  > **退出码仍为 0、横幅仍打印 `PASSED`**（`failed.length` 是唯一决定退出码的量）。
  > 必须**一并读 `unverified=N`**，真实核对依赖 **`unverified === 0`**。
- `node scripts/meka-submit-e2e.mjs` → **提交流程端到端驱动**（不挂 `package.json` 别名）：在真实
  dev 实例里跑一轮提交，把每个 `tool_use` / `tool_result`、错误码、自动作答记录与「`jira_issues`
  是否返回真实标题 / 是否走到 `submit_confirm` / `submit_record`」写成
  `artifacts/meka-submit-e2e/e2e-<时间戳>.json`（`--answer` 作答、`--dry-run` 只探测连接，详见脚本头注释）。
  **确认框按正文/标题子串选择性放行（2026-11-18 起）**：`--confirm-match <子串>`（可重复）只放行命中
  的弹窗；`--deny-match <子串>`（可重复）命中即点取消并停下、**优先级最高**；`--confirm` 保留旧语义
  「任意插件确认框都点主按钮」，但**只在没有传 `--confirm-match` 时生效**——传了 match 之后本参数被
  **忽略**（不是兜底，未命中 match 的弹窗按取消处理）；`--deny-match` 始终优先于两者。
  都不传或都没命中（且没有生效的 `--confirm`）= 点取消并判「卡住」（fail closed，报告提示可用
  `--confirm-match`）。空子串是参数错误（退出码 2）。每次处理都按 `{body, decision:
  confirm|cancel|blocked, matchedBy: --confirm|--confirm-match:<s>|--deny-match:<s>|none}` 记进
  `confirmDialog.occurrences[]`，并由 `checks.confirmDialogs[]` 汇总（`checks.confirmPolicy` 记录本次规则）。
  - P4 / 真实服务器项目（只允许**可逆前置写操作**，必须停在「实际提交前」）：
    `--confirm-match "移动到目标 changelist"` —— 移动确认放行，创建 review/MR 的确认仍被拒。
  - test-repo 远程项目（允许真实创建 MR）：`--confirm` 或 `--confirm-match "确认提交"`（二者不要混用：
    同时传时 `--confirm` 被忽略，只认 match）。
  - 无会话时自测解析、决策与处理分支：`node scripts/meka-submit-e2e.mjs --self-test`（打印逐条
    `PASS` 与 `SELF-TEST PASSED — assertions=N`；覆盖参数解析、`decideConfirmDialog`、
    `handleConfirmDialog` 的放行/取消/未命中/非插件分支，用 fake CDP session，不连 CDP、不写报告；
    有 FAIL 时退出码 1）。
- 于是 WL-13 的**五语横切**也进了程序：`ui-smoke` 会逐一切换到 English / 简体中文 / 繁体中文 /
  日本語 / 한국어，断言每种语言下 Meka 页签与面板都渲染、且界面没有裸 i18n key，
  并记录各语言的页签实际文案。
- **仍需人工的部分**：纯视觉观感（配色/间距/暗色模式目检）、MCPRouter/WL-4 的端到端
  （缺账号与实例）、真实签名与发布（需授权）、共享 profile 的旧库只读迁移。
  这些必须如实登记「未验证 + 原因」。

手工部分按 §3 各条「实机验证」逐项过，顺序建议：
WL-5（先确认区域与链路）→ WL-6（身份/更新）→ WL-1（设置）→ WL-2/WL-3（导航与会话分类）
→ WL-11/WL-8/WL-9（项目、技能、插件）→ WL-4（远程）→ WL-10（模型）→ WL-13（文案）。

## 6. 维护契约

- **硬性**：任何 Meka 专属或与上游不同的改动，必须在**同一次交付**里新增或更新清单项；
  没有清单落点的 Meka 能力改动视为未完成（与根 `AGENTS.md`「文档同步」同级）。
- **硬性**：上游同步的完成判定 = **实跑本清单并逐项记录结论**（§2）。除维护者书面接受
  的「未验证 + 原因」外，全部通过才算完成；**未实跑就宣告完成等同于虚报**。
- 删除或放弃某项能力时，同步删除条目并在当期同步报告写明理由；**编号不复用**，允许留空号。
  **当前空号一览（2026-09-29 更新）**：
  - **WL-7** —— 初版曾占位「数据谱系与 migration 冻结」，2026-09-11 复核后移除，理由见 §8.3。
  - **WL-4.2.3**（子编号空号）—— SAGA2 战斗 Lead 的服务器只读 Worker，随 workflow 机制删除（§8.12）。
  - **WL-11.11 / 11.12 / 11.13 / 11.14 / 11.16** —— 战斗请求范围、项目参考路径白名单、表范围只读
    通道与 P4 写边界、Host 侧证据预算墓碑、战斗写入门禁三层；全部随 workflow 机制 / 内置提示词正文
    删除（§8.12）。**11.15 与 11.17 仍然有效**，不要连号一起当空号。
  - **WL-15** —— Meka 角色 Skill 注入必须走非 argv 载体（唯一锚点是战斗总控 Skill 正文），
    随三类删除消失，**仍然成立的那一半不变量改挂 WL-11.17**（§8.12）。
  - `WL-8` **不是**空号：本批**没有**退役它（其 provenance / 渠道账本机制与全部锚点都存活）——
    2026-09-23 前的某次规划曾把它列为待退役，那一条**不成立**，见 §8.12 第 2 条。
  结构契约测试只要求编号唯一且升序，不要求连续。
- **每一项必须同时具备**：可定位的代码锚点、至少一个自动化门禁**或**明确的可操作实机步骤。
  只写「能力名 + 一句描述」的条目会在结构契约测试里失败。
- **GUI 项不得只写「人工目检」**：凡能用 `pnpm desktop:ui-smoke`（CDP 程序化驱动真实鼠标事件）
  覆盖的，必须在条目的「实机验证」里写上该检查项，并把人工部分限定为真正需要人眼的范围
  （如视觉观感、五语逐一目检）。新增 GUI 能力时应同时扩 `scripts/meka-ui-smoke.mjs` 的
  检查表——否则该能力在下一次同步里仍然只能靠手点。
- **运行期语义项同样不得只写「人工点击」**：项目/角色绑定、角色注入、会话落库与侧栏归属
  这类只在真实运行期成立的不变量，归 `pnpm desktop:session-smoke`
  （`scripts/meka-session-smoke.mjs`）；新增或改动这些链路时必须同步扩它的检查表。
- **断言要落在结构上，不要落在文案上**：实机检查里禁止用「某段文本包含项目名」这类判断——
  2026-09-14 的首版 `WL-11.7` 就因此**假通过**过：它比对的字符串是会话回显正文里的
  `projectId: saga2`，而不是侧栏结构。现在它断言的是 DOM 容器包含关系
  （`项目行.parentElement.contains(会话行)`），并且必须同时核对普通「对话」分组不含该行。
  同理，`WL-11.5` 的硬断言只放 `projectId` / `roleId` 两个**不可翻译的标识符**，
  字面标记行 `[MEKA_ROLE_CONTEXT]` 只是附加证据。
- **不要断言模型逐字复述注入内容**：`WL-11.5` 用「让会话吐回 `[MEKA_ROLE_CONTEXT]`」证明角色
  上下文确实注入了运行期，但实测模型会**按输出语言改写**注入文本（`displayName: 战斗开发` →
  `Combat Development`，中文说明句也会被译成英文）。因此身份判定必须锚在 `projectId` /
  `roleId` 这类标识符上；`displayName` 只作为证据记录，允许与清单值不同。
- 新增条目前先按本节第 1 段的判据自问：**它是不是「上游可能覆盖掉的 Meka 业务能力」？**
  如果它其实是上游自带的机制、或只是导入/搬迁留下的实现形态，就不该占白名单编号
  （见 §7 与 §8.3 的判定示例）。
- 结构由 `scripts/__tests__/meka-whitelist-contract.test.mjs` 强制：字段完整性、命令可解析、
  编号唯一且升序、本文被 `AGENTS.md` 与 `development-workflow.md` 索引。
- 上游同步报告必须引用本文并逐项给出结论（通过 / 失败 / 未验证+原因）。

## 7. 明确不属于白名单的内容

以下差异不需要逐项验证，按上游处理即可（登记在此以免被误当成漏项）：

- 上游与 Meka **共有的**产品能力（普通会话、模型目录、设计系统、移动端、日志上报等）：
  它们的行为以上游为准。
- 上游自身的重构、重命名与文件搬迁：本仓默认接纳。
- 纯展示层命名（`BRAND_NAME` 之外的展示文案）：由 WL-13 的 i18n 门禁统一覆盖，不分项。
- **更新通道优先级与 Beta 渠道设置卡片**：`canary > beta > release`、`updateChannelStore`、
  `updateChannelCapability`、`BetaChannelCell` 与上游逐字节相同 —— 只有渠道身份与根地址
  是 Meka 分歧（见 WL-6.5）。
- **设置里的区域标注**：`AboutSection` / `ImBotSection` 等的 `CURRENT_CINDY_REGION` 分支
  与上游同形；运行期 edition 才是 Meka 分歧（见 WL-5）。
- **`config/endpoint.json` = CN 的命名反直觉**：无后缀是 CN、带 `.global` 才是 Global，
  与 `region-and-editions.md` §2.1「无后缀归 Global」相反。这是**上游共有的历史例外**，
  不是 Meka 分歧；但因为它与 Meka 的 cn/global 共享安装身份叠加时更容易误用
  （WL-5.2 的映射就依赖它），**任何「顺手统一后缀」的改动都会让 dev 默认区读到 CN 清单**。
- **migration 谱系与冻结**（含 `Meka 谱系 0082`–`0095`、`SELECT 1;` 占位谱系槽、编号不得重排）：
  这不是 Meka 业务能力，而是谱系导入形态；保护它的是**上游自己的机制**
  （`db:validate` + `migration-baseline.json` + Git 基线冻结）与本仓工程规则
  [`database-and-migrations.md`](database-and-migrations.md)。上游仓里没有这些文件，
  不存在被覆盖的风险。业务实质（meka 表与列）已在 **WL-11**；详细复核结论见 §8.3。

## 8. 裁决记录与已知缺口

### 8.1 已裁决（2026-09-11）

1. **提交前测试门禁措辞** → **按上游**。Meka 从未改过这条门禁的核心语义，两边写法不一致
   只是合并时 `AGENTS.md` 没跟着上游更新，因此以上游为准：无参数跑
   `pnpm test:unit:related`（相关单测），改到测试调度/依赖清单/workspace 配置/Vitest 配置/
   单测 CI 时自动退回全量 `pnpm test:unit`。`AGENTS.md` 已逐字对齐上游；
   `development-workflow.md` §2 本来就是上游文本；`cindy-meka-upstream-sync` skill 已同步改写。
   **上游同步交付仍按全量安排时间**：同步必然改动 `package.json` / `pnpm-lock.yaml`
   （相对 `meka/main`），这两个仍是 related 门禁的退回条件，§4 不是特例。
   **日常开发不再等价全量**（2026-09-21 更正）：2026-09-11 在 `meka/main` 上实测
   `RELATED full: wide files changed: … pnpm-lock.yaml`，当时 `scripts/test-related.mjs`
   以**上游** `origin/main` 为基准，merge-base 是上次同步点，区间覆盖整条 Meka 产品线
   （当时 691 个文件，2026-09-21 复测 762 个，含上述宽文件）。该基准已改为优先
   `origin/meka/main` / `meka/main`；在产品分支上改一个 Desktop 源文件应走 Vitest
   `related`，不应再静默退回全量。外层超时：相关门禁按短耗时，只有打印了 `RELATED full`
   才按全量给足（见 `development-workflow.md` §2 的 15 分钟下限）。
   **机制更正（2026-09-22）：`test:unit:related` 会不会连带跑 `test:runner` 不是无条件的，
   但本仓大多数交付会命中它。** 实际链路是：`pnpm test:unit:related` =
   `node scripts/test-workspaces.mjs --tier unit --related`；驱动器在 `scripts/test-workspaces.mjs:1062-1084`
   先执行 `runRootTestRunner()`（实现 `:983-1006`，即 `pnpm run test:runner`），而是否执行由
   `scripts/test-related.mjs:96-103` 的 `shouldRunTestRunner()` 决定 —— **改动集合里出现任何
   `apps/` 与 `packages/` 之外的路径**（根文件、`scripts/`、`docs/`、CI workflow…）就为 true。
   因此：只改 `apps/**` + `packages/**` 的交付**跳过** runner；而**任何带文档/脚本改动的交付
   （包括本次文档同步）一定跑它**。规划时间时按「可能跑 runner」算，别只看 `RELATED related` 那一行。
   **`test:runner` 目前有 3 个存量红灯**：`scripts/__tests__/design-inventory.test.mjs:1158`
   （`CLI --check 在当前台账上通过`）与 `scripts/__tests__/hardcoded-color-audit.test.mjs:216`、
   `:372`（`worktree includes staged, unstaged and untracked source; commit mode excludes them`、
   `CI design commands feed the existing verify job and preserve Windows aggregation`）。
   这三个用例是**存量红灯**：用 `git stash` 在未改动工作树上做基线复跑得到同一结果，**不是本批
   交付引入的**（本次文档同步**没有**重跑它们，也没有改动相关实现）。因此读到 `test:runner` 红时，
   先按这三条归类，任何**新增**的失败才是本次改动的问题。
2. **运行期切换服务区（edition）是 Meka 的刻意分歧**，必须保留：上游把区域当**构建期**维度、
   运行期不可切换；Meka 允许在登录页切换，因为**不同区暴露的模型能力不同**，用户需要按
   可用模型选服务区。→ 已登记为 WL-5.6 的不变量。
3. **`authRealmPolicy` 的放宽是运行期切区的配套**：Meka 让跨区（personal / org）既有会话
   一律可恢复（`authRealmPolicy.ts:7-15` 恒 `true`），否则用户切区后另一区凭证被静默作废、
   被迫重新登录——这与「安装身份固定、运行期可切区」是同一套设计。→ 与 WL-5.6 同处登记。

### 8.2 待裁决

1. **【已裁决 2026-11-20】IM `/session` 与 `/ctr` 对 Meka 会话的口径 —— 不排除，按普通会话列出与接管**：
   原「建议两条都排除」的待裁决已被本轮裁决取代。
   - **Meka 项目目录是保留目录**：会话工作区根等于已注册 Meka 项目路径即绑定（默认角色），
     不提供「在该目录按普通任务运行」的逃生口；存量普通会话不追溯。规则正本
     [`meka-assistant-session-binding.md`](meka-assistant-session-binding.md)。
   - **外部把绑定会话当普通会话**：个人 IM 的 `/session` 与 `/ctr` **可以**列出并接管它；
     项目清单把 Meka 项目路径作为普通项目目录提供（`hook-control/projectCatalog.ts`、
     `maker-ipc/botLinkedProjects.ts` 合并 `listMekaProjectWorkspaceEntries`）。不新增
     「Meka 项目 / 角色」协议字段，对端不需要认识 Meka。
   - **冷启动注入必须保真**：接管 / 冷启动时由唯一入口 `applyMekaRuntimeConfig` 按持久绑定
     恢复角色 prompt / MCP / 技能（桌面 `bootstrapSessionOnce`、IM
     `wireSessionInternal`、官方 hook `createMakerHookSessionRunner`），否则接管到的只是
     一条「库里是 Meka、跑起来是普通」的会话。见 WL-3.9。
   - **官方飞书仍无会话选择器**：`hook-control/manager.ts` 的 `feishuProviderFeatures`
     不声明 `session-picker-v1`（飞书服务由多组织应用共用，`query.request` 不带收件身份，
     不能凭它交出本机任务列表）。要正式支持须做跨端协议改动，**本轮不做**；官方 hook 的
     `recentSessions` 投影对旧 `workspace_kind='meka'` 行保留原跳过（旧行为不变）。
   - **实现边界**：新会话 `workspace_kind` 是普通值，因此本裁决不需要改
     `attachableSessionPredicate`；`/ctr` 的项目名取 workingDir basename，Meka 项目目录现在
     也按普通项目显示路径段（与其它项目目录同一行为，接受）。旧 `'meka'` 行继续按旧规则参与
     外部过滤。
   - **未验证**：IM 接管后的注入保真、官方飞书侧行为都只有代码依据，**实机未跑**
     （见 WL-3.9 / WL-12 的实机项）。
2. **旧数据迁移的「构建区门」跟不跟随运行期 edition**：
   `apps/desktop/src/main/legacyUserDataMigration.ts:955` 是
   `if (CURRENT_CINDY_REGION !== 'cn') return;` —— 只看**构建区**，其理由是「旧 XDMaker Meka
   数据属于 cn 身份，把 cn 历史数据导进 global 库会跨区串台」。但既然 Meka **允许**运行期
   切到 CN（8.1 第 2 条），「global 构建 = global 身份」这个前提就不成立了：Global 构建 +
   登录页选 CN 的用户，其库就是 CN 库，却既不迁移也无提示。
   **建议**：把门从构建区改为**首次登录时生效的 edition / 已提交 realm**（即 `realm === 'cn'`
   才迁移），并在 `region-and-editions.md` §1.2 写明该组合的行为；同时补一条门级用例
   （当前**完全无覆盖**）。这是**数据迁移行为变更**，需维护者明确批准后才动手。
3. **`apps/desktop/src/main/meka-settings/mekaRiskPolicy.ts`** 的风险档位语义需要补一条
   实机验证路径（当前无独立自动化门禁，已列为 WL-1.6，待补）。
4. **真实升级链路**（旧 `xdmaker-meka` 目录只读迁移、`cindy-meka://` 深链注册、更新渠道
   实际拉取）无法在沙箱内完成，需要一次真实安装/升级验证；未完成前不得声称发布就绪。
   注意 8.2 第 2 条未决时，这条验证的预期行为本身也没定死。
5. **Codex 子代理策略被上游重设计取代（2026-09-11 白名单实跑带出，未登记的能力移除）**：
   合并前 Meka 的 `SubagentModelSettings` 有 7 个字段（`codex` / `codexProviderId` /
   `codexEffort` / `codexSubagentsEnabled` 默认 **true** / `codexUseCindySubagentPolicy`
   默认 **true** / `codexMaxConcurrentSubagents` / `codexAllowNestedSubagents`），现在只剩
   `codexSmartSubagentRouting`（默认 **false** = Codex 原生 Sol/Terra 调配）。
   `apps/desktop/src/main/maker-host/codex-subagent-config.ts` 由 203 行缩到 68 行（= 上游版本），
   `resolveCodexSubagentHostCredentialPlan`（oauth-passthrough 路由的 fail-fast 凭据闸）、
   `forceDisableSubagents`、`MODEL_OVERRIDE_PREFIX` 全仓归零。
   **迁移本身是刻意且有测试的**（`subagent-model-settings-store.test.ts:121`「removes retired
   Codex fixed-route and guardrail keys when settings are opened」断言旧键被丢弃、仅含旧键时
   设置文件被删除）；**但它没有被登记** —— 同步报告、迁移总账与 D1–D4 决策里都没有。
   用户可见影响：① 配过这些项的 Meka 用户设置被静默丢弃；② **默认行为翻转**（Cindy 策略
   开 → Codex 原生）；③ `agents.enabled=false` 硬闸、`agents.max_depth`、并发上限不再可注入。
   **未受影响**：SAGA2 远端只读 worker 的硬禁用仍在链路里（`meka-injection/mekaResolvePlan.ts`
   的 `isCombatServerWorker` 判定 `:607-611` 与 `codexNativeSubagentsDisabled` 补丁 `:685-687`
   —— 原先写的 `:531-533` 已漂移 → `maker-host/index.ts:1618` 读取 → `:1831`
   `buildCodexSubagentSpawnArgs`），WL-4.2.3 不因此失效。
   > **⚠️ 2026-09-29 更正（Meka 最小随包交付，只追加不改写上面原句）**：上面这句「未受影响」的
   > 前提**已不成立** —— `isCombatServerWorker` 判定与注入层的 `codexNativeSubagentsDisabled` 补丁
   > 都随 workflow 机制删除（`mekaResolvePlan.ts` 现在**不再产出该键**，理由写在约 `:376-382` 的
   > 注释里），**WL-4.2.3 已整体退役**（§8.12）。仍存活的是 **maker-core / maker-host 的消费侧**
   > （`packages/maker-core/src/agents/codex/index.ts` 的 `codexNativeSubagentsDisabled` 分支、
   > `maker-host/index.ts:1731` 的 `ctx.codexNativeSubagentsDisabled === true`），但
   > **当前没有任何仓内生产者**：该键的生产者交还宿主策略（同 `packages/lizi-mcps/src/xdt-helper/
   > start_team.ts` 的中立键 `mekaLockWorkerPermissionMode` 写法）。⇒ 本条待裁决的**范围变大**：
   > 若要恢复「远端只读 worker 硬关子代理」，必须**先有新的生产者**（宿主策略或新机制），
   > 不能靠复活已删除的注入层补丁。
   **需裁决**：接受上游重设计并补登为一条决策（承认默认翻转与设置退场），**或**把 Meka 的
   子代理策略移植到上游新的 `codexSmartSubagentRouting` 机制上。
   > 注意：本条**暂不占 WL 编号** —— 按 §6 的判据，白名单只登记「当前存在、需要防上游覆盖」
   的能力；若裁决为「恢复」，则应补一条 WL-15 并在其中钉住这些不变量。详细实跑证据见
   [`../migrations/2026-09-origin-main-to-meka-main.md`](../migrations/2026-09-origin-main-to-meka-main.md) §7.1。
6. **同一项目内重进「新建」入口时是否应重置草稿角色（2026-09-14 白名单实跑带出）**：
   `NewMakerDraftRoute` 的项目/角色是 `useState` 初值（`:868-887`）+ 一个依赖
   `[routeMekaDraft.mekaProjectId, routeMekaDraft.mekaRoleId]` 的同步 effect（`:893-918`）。
   侧栏入口走 `navigate('/cc-agent/new', { state: { mekaProjectId } })`
   （`CCAgentSidebarUpper.tsx:2404-2416`）：当用户**已经**停在 `#/cc-agent/new` 时，路由不变、
   组件不重挂载、effect 的两个依赖也不变，于是**草稿里已选的角色被保留**，而不是回到该项目
   的默认角色。实测（2026-09-14，改动前）：真正重挂载时默认 `roles[0]=通用开发`；同路径重进
   时保留已选的 `战斗开发`（`pnpm desktop:session-smoke` 的 WL-11.1 / WL-11.8 对照）。
   **2026-09-22 更新**：默认选中项已改为共享默认角色 `pickDefaultMekaRole(roles)`
   （`<projectId>-default-role`，见 WL-11.1），因此「重挂载回到哪个角色」现在指默认角色而非
   `roles[0]`；本节裁决（保留已选、不重置）不变。
   **我的判断是保留现状**：它等价于「同一草稿里点新建不清空当前选择」，与草稿正文本来也不会
   被清空一致；切换项目时 effect 依赖变化仍会重置为新项目的默认角色，不会跨项目串角色。
   **需要维护者确认**，因为这是用户可见的默认值语义，且实现上更像「effect 依赖缺一个草稿
   实例标识」的副作用而非显式设计。无论怎么定，WL-11.8 已把它钉成可执行断言：**改行为必须
   同步改 WL-11.8**，不允许静默漂移。
   跨项目重置那一半在**本机 profile 无法验证**（只有内置 SAGA2 一个项目），已在
   WL-11.8 的通过证据里如实标注。


### 8.3 已移除：migration 谱系冻结不单列为白名单项（2026-09-11 复核）

初版曾有一条 `WL-7 Meka 数据谱系与 migration 冻结`，复核后**删除**，理由：

1. **它不是 Meka 业务能力**，而是谱系导入的实现形态：Meka 谱系 `0082`–`0095` 里既有真实 SQL
   （`0089`–`0092`），也有占位槽 —— 带同名 runtime script 的（`0082` / `0088` / `0093`–`0095`，
   真实工作在脚本里）和纯编号占位的（`0083`–`0087` 的 `*_meka_lineage_slot_*`）。
   这些文件是「怎么搬进来的」的痕迹，不是用户能感知的能力。
2. **保护它的是上游自己的机制**，不是 Meka 特例：`docs/dev-rules/database-and-migrations.md:36-38`
   写明冻结分两部分 —— 迁仓前的 `0000`–`0079` 由 `migration-baseline.json` 固定 SHA256
   （实测 `sourceCommit=51440f675c`，是上游祖先），**新仓进入 canonical 产品分支的 migration
   由 Git 基线冻结**（`db:validate` 拿当前树与 `meka/main` 对比）。两部分的门禁都是
   `pnpm --filter desktop run db:validate`，§4 已经无条件跑它。
3. **不存在「被上游戏覆盖」的风险**：上游仓里根本没有 `0082`–`0095` 这些文件，冲突解不出来、
   也覆盖不掉。白名单的用途是防上游覆盖 Meka 能力，这一条不属该风险面。

**业务实质已归位**：`meka_projects` / `meka_roles` / `sessions` 的 meka 列是 WL-11
（项目、角色与正式事项）的事实基础，其锚点与 `db:validate` / `pnpm test:db` 门禁已并入 WL-11。
编号工程规则（不得手改文件名/journal/snapshot 强行换号、`origin/main` 新编号与 Meka 已发布
lineage 撞号的处理、migration 文件本体不写注释）留在
[`database-and-migrations.md`](database-and-migrations.md)，那才是它的归属。

**编号留空不复用**：WL-7 从此空缺（见 §6 的编号规则）。

### 8.4 已知缺口：Meka 会被「隐藏项目」降级成普通对话（原真实缺陷，2026-11-20 已修）

`apps/desktop/src/renderer/features/cc-agent/lib/sidebarProjectVisibility.ts` 的
`sidebarSessionsWithHiddenProjectsAsDialogues`（约 `:145-165`）会把落在「已隐藏项目」key 内的会话改写成
`{ ...session, workspaceKind: 'dialogue' }`（改写点在 `:162`），而豁免条件只有
`workspaceKind === 'dialogue'`（`:40`、`:87`、`:101`），**不豁免 `'meka'`**。

调用点 `CCAgentSidebarUpper.tsx` 的 `sidebarSessions` useMemo（约 `:1418-1426`，调用在 `:1420`）
在 Meka 分流（`nonMekaSidebarSessions` 约 `:1446`、`visibleMekaSessions` 约 `:1798`）**之前**执行，
于是被隐藏项目目录下的 Meka 会话会被：① `visibleMekaSessions`（按 `workspaceKind === 'meka'`
过滤）丢弃 ⇒ **从「Meka 助理」段消失**；② `nonMekaSidebarSessions` 收下 ⇒ **出现在普通对话
分组**。触发条件是 Meka 项目的 workingDir 恰好等于用户已从侧栏隐藏（墓碑）的 Cindy 项目目录。

该函数在上游 `4f03ea9a7b` 与合并前 `5917437271` 中**逐字相同**——它是 Meka 侧新增
`'meka'` kind 后没有同步补豁免留下的缺口（上游域内不存在该 kind，故上游代码自洽）。
按「非本次修改引入的存量问题不擅自修复」**未处理**，需用户决定是否纳入；
修法是加 `session.workspaceKind === 'meka'` 豁免并补一条用例。

**本轮复核（2026-09-23 第三轮同步）：仍未修，且上游没有修。** 取证：`sidebarProjectVisibility.ts`
在 `git diff --stat <merge-base 0f65d9823> origin/main -- apps/desktop/src/renderer/features/cc-agent/lib/sidebarProjectVisibility.ts`
下**输出为空（零 diff）**，即上游在 `base..origin/main` 区间对它在内的任何一侧都没有改动；
当前文件的豁免条件实测仍是 `workspaceKind === 'dialogue'`（`:40` / `:87` / `:101`），改写点仍是
`:162` 的 `{ ...session, workspaceKind: 'dialogue' }`。⇒ 本缺口在合并后**照旧存在**，
是**存量缺口**（三侧一致、非本轮引入），**本轮未修**；已在 WL-3.1 的「已知边界」处同步登记。

**2026-11-20 修复（记录在案，上面两段历史保留）**：`sidebarSessionsWithHiddenProjectsAsDialogues`
现在对 `isMekaAssistantSession(session)` 的行**直接豁免**，不再把落在隐藏项目目录下的 Meka
助理会话改写成 `'dialogue'`；身份判据同时从 `workspaceKind === 'meka'` 换成绑定 helper
（新会话是普通 kind + 成对绑定，只按 kind 豁免挡不住）。上游调用链同点更新：
`CCAgentSidebarUpper.tsx` 的 `visibleMekaSessions` / `nonMeka*` 也改用 `isMekaAssistantSession`。
**验证现状**：`pnpm test:unit:related` 与 desktop typecheck **本轮未跑**；没有为该缺陷新增
专门用例（`mekaSessionPresentation.test.ts` 只覆盖纯分组函数）；实机（把 Meka 项目目录加入
侧栏「隐藏项目」后看两段归属）**未复测**。⇒「已修」只有代码依据，**不得读成已验证**。

### 8.5 无自动化覆盖的清单项汇总（人工核对清单）

以下条目当前**只能人工核对**；它们同时是补测试的候选（成本低、价值高）：

| 清单项 | 现状 |
| --- | --- |
| WL-1.1 设置页签位次 | 有 `tabLabels.test.ts` 覆盖 |
| WL-1.2 设置面板本体（648 行 `MekaAssistantSettingsSection.tsx`） | **零渲染测试**：四张卡存在性、断开确认、冲突单次触发、系统内置只读行全无自动化 |
| WL-1.6 `mekaRiskPolicy` | **无独立单测**（Host 词表 / token 启发式 / 取较高者合并均无覆盖） |
| WL-1.7 P4 发送前门 | 无覆盖（确认框文案与跳转行为） |
| WL-2.1 `mekaRow` 存在与顺序、WL-2.2 rail Meka 按钮 | 全仓无测试引用 `mekaRow`（而本轮同步恰好在这里解坏过） |
| WL-2.4 旧深链 `/meka-plugins` 重定向 | 无用例 |
| WL-2.5 侧栏位次断言的覆盖面 | 只断言到 `ProjectsSection`，不含 `DialogueSection` 与 `SidebarTopNav` |
| WL-3.1 `visibleMekaSessions` / `nonMeka*` 互斥 | 无直接覆盖 |
| WL-4.1.2 `mcpr:` 早返回 | **已部分补齐（2026-09-18）**：`src/main/maker-host/__tests__/mcprRemoteFileOps.test.ts` 已是行为级（真实执行钩子体 + 断言 SSH pool `get` 零调用 + 反向保护）；`register.ts` 侧仍为源码文本序 |
| WL-4.1.3 SSH-only recovery 的 mcpr 过滤 | 无覆盖 |
| WL-4.1.6 `mcprCodexCapability.test.ts` 的 bundle pin | mock 固定 `'0.0.7'`，**不随真实 bundle 漂移变红** |
| WL-4.1.7 Codex `0.145.0` 最低版本 | 无显式版本比较断言（靠 capability endpoint 缺失副作用 fail closed） |
| WL-4.2.4 `handleSelectRemoteSession` | 无覆盖 |
| WL-5.4 / WL-5.5 `authLoginFlowReset` 等 | 以**源码形态断言**为主（实现与断言可被同时覆盖，正是 §1 点名的失效形态） |
| WL-6.7 应用 icon | 无覆盖 |
| WL-8 / WL-9 技能与插件的 Meka 渠道账本 | 有间接覆盖，缺「Cindy 忽略本轮不压掉 Meka」这类跨渠道断言 |
| WL-12 scheduler 5 处 `meka` 跳过 | 无直接断言 |
| WL-12 `recentSessions.ts:37` 的 `meka` 跳过 | 现有 5 条用例均未放入 meka 行 |
| WL-12 `im/shared/controlProjects.ts` 的 IM 取数 | 未排除 meka（见 §8.2 第 1 条） |
| WL-16 `maker-host/index.ts:2308` 的注册接线 | **源码级、非行为级**断言（`meka-injection/__tests__/mcpRegistration.test.ts` 的接线契约 describe：剥注释后按**调用形状**匹配 + 三个 `_mcpProviders[*]` 赋值都必须先于注册点）；「漏传即抛」的装配期路径由 `registerMekaCapabilities` 单测覆盖 |
| WL-16 三种 agent 在真实会话里各自拿到的 MCP provider | 矩阵/注册/逐字节基线均有单测；**实机面本轮未跑**（worktree 无运行实例，见 WL-16 实机验证的「未验证 + 原因」） |
| WL-16 D2.3（抛错路径的写入语义） | 只有单测（第 15 组 3 例）钉住「抛错 ⇒ opts 零写入」；**成功路径的逐字段等价**靠 10 条快照用例 + 1204 组新旧差分，不靠实机 |
| WL-17 `.cshare` 的 Meka 绑定往返 | 单测已落地（导入 10 条 / 导出 3 条 / 格式 2 条），但**登记人未运行**；跨版本（旧客户端读同一包）与真实 Electron 往返**零覆盖** |
| WL-18 Pi 技能快照与 Meka 运行时 MCP | 单测已落地（`host-skill-mount` 7 条 / startsession 1 条 / **真 Pi 二进制**集成 1 条 / bridge 3 条 / 矩阵与注册断言），但**登记人未运行**；远端 Pi 不挂快照与普通会话 fail-closed 的**文案**无实机覆盖 |
| WL-19 Unity CLI-only 边界 | **零自动化覆盖**：三道守卫的拒绝路径与文案、九条 Pipeline command 与两个动作的清单、旧 MCP「无 CLI 等价物」均无断言（清单本身也无仓库内代码锚点） |
| WL-11.11 两请求类与「启发式不得 confirmed」 | 单测已落地（`mekaRuntimeInjection.test.ts` 分类/补丁、`combatWorkflowPolicy.test.ts` 门禁），但**登记人未运行**；成员清单（A4）由 Agent 自己的只读查询登记、批准后冻结，**有生产写入方**，但真实会话「解析 → 只读查询登记成员 → 确认 → 逐目标实施」全链路**零覆盖**；会话级镜像（A3）**重启后为空**这一事实也只有代码证据 |
| WL-11.12 项目参考路径注入与精确路径白名单 | 单测已落地（`mekaRuntimeInjectionBaseline.test.ts` 的 `[SAGA2_PROJECT_PATHS]` 全文与 vendorOptions 键序），但**登记人未运行**；真实含 CJK 目录名路径的读取**未实机验证** |
| WL-11.13 表范围只读通道与 P4 写边界（Unity 查询 + P4） | Cindy 侧白名单放行/拒绝有单测（`combatWorkflowPolicy.test.ts` 两条），但**登记人未运行**；**跨仓清单一致性零自动化断言**（靠 `meka-unity/node/worker.cjs:49-59` 与 Cindy 侧清单同时人工核对）；**P4 写边界零自动化覆盖**：`p4_edit`/`p4_add` 前置、从不 `p4_submit`、本批 Unity C# 改动未入库都只由角色/Skill 正文表达（`p4_submit` 在 Host 侧是放行路径），需用 `p4_opened` 人工核对 |
| WL-11.14 Host 侧证据预算／配额／时限已删除（收敛纪律保留） | ① 的静态核对已由编排者实跑通过（代码/测试/提示词/资源范围内 `git grep` 零命中、退出码 1，命令见本条，必须带 `-- apps packages scripts`）；**没有自动化断言禁止复活 Host 侧次数上限**（新加常量的 PR 不会被门禁拦下）；片段文件名/id 仍叫 `combat-evidence-budget` 是有意保留 |
| WL-11.15 Pi 空回合不得静默收尾 | 单测已落地（`pi-translator.test.ts` 三条 + host 守卫用例链 + `agent-island/state.test.ts` 的挂起、两条事件序、五条释放路径与单调时钟 + `claude-code/translator.ts` 的生产者契约），但**登记人未运行**；真实网络断流的复现**零覆盖** |
| WL-11.16 战斗写入门禁三层（范围绑定／命令面白名单／写后对账） | 单测已落地（`combatWorkflowPolicy.test.ts` 的 D1／D2／D3 用例，把对应门禁临时失效即转红；D2 覆盖有损、无损、缺基线、回读不一致、MCP 与 Shell 两条路径），但**登记人未运行**；写入对账所依赖的**真实 meka-unity 回执封套嵌套未核验**（本仓不可核验），且 `[SAGA2_COMBAT_CONFIG_RESULT]` 的最终文字收尾**没有 Host 门禁** |
| WL-11.17 规范类元数据渐进披露（order 65）与内置角色退役重绑 | **零实跑覆盖（本批交付的如实登记）**：① **门禁未跑** —— 本批**没有执行任何门禁**（未跑 `pnpm test:unit` / `test:unit:related`、未跑 `pnpm --filter desktop run typecheck`、未跑 `pnpm test:db`、未跑 `pnpm check:i18n-glossary`、未跑白名单实跑）；② **smoke 未跑** —— `pnpm desktop:session-smoke`（含 `-- --role 默认角色`）**未执行**，虽然 `scripts/meka-session-smoke.mjs` **已按新契约重写**（WL-11.17 段注入检查 + WL-11.17/退役重绑 DB 检查两行）；③ **用例期望已同步、但未跑**（注入层基线新增第 16 组 9 条，**W25 终核为 10 条、该文件合计 28 条**，原有 10 条逐字节期望一个字符未改；生产侧 `projectReferences` 断言已移到 unit 层新文件 `runtimeConfig.projectReferences.test.ts`，**19 条**（当轮写 16 条，W25 逐条重数更正））；④ **退役迁移与 F2 重绑守卫的断言只在 `db` 层**（`builtinMekaSeed.test.ts` 被 `scripts/test-workspaces.config.mjs` 的 `status:'manual'` db 层收录、被 unit 层 exclude）⇒ **`pnpm test:unit` / `test:unit:related` 不执行它**；**但 CI 会执行它**——`.github/workflows/ci.yml` 两处「Run companion database regressions」步骤（linux shard 1 / windows shard 1）已把 `src/main/localDb/__tests__/builtinMekaSeed.test.ts` 写进硬编码路径清单（W25 终核更正了原文的「CI 永远不会执行它」）；本地要单独复现仍是显式 `pnpm test:db` 或 `vitest run <该文件>`；⑤ **owner 确认**：本改动改变了最常见角色的 system 前缀，属 `maker-core-and-agent-behavior.md` §4 门禁——**维护者已直接指示提交并推送本次改动**（授权本次交付），**没有书面签名**；该节如实登记为「维护者直接指示（授权本次交付提交/推送）」，而**缓存率影响仍未实测**；⑥ **Light / Dark 两种模式的目检未做**；⑦ **Pi argv 余量为算术推演、非实测**（约 114 条 skill 才越界、实际 42–51 条 ⇒ 余量约 2×，判据仍以 argv 实测总长为准）；⑧ 接受边界：描述退化为文件名/相对路径（存量项目未重跑发现）、resume 旧会话拿不到 order 65、**F1 容错边界**（全量展开项 warn+跳过、显式选择仍 fail-closed）、**F3 战斗角色仍内联**（大体积 `AGENTS.md` 仍可能逼近 argv 预算）、**F5 scope 拒收绝对路径/`..` 并回落到文档目录**、非 saga2 残留内置别名行不清理、`mergeBundledRoleFallbacks` 的 `includeAllProjectMetadata` 回填分支当前不可达（刻意保留）——见迁移总账 §11.26 与注入层 §8 |

补测试时应优先覆盖**本轮同步真实坏过**的位置（WL-2.1、WL-9 派生包、WL-10 补种、WL-12），
而不是平均用力。

> **2026-09-29 更新（Meka 最小随包交付，只追加不改写上表）**：上表里 **WL-11.11 / 11.12 / 11.13 /
> 11.14 / 11.16 五行已随条目退役**（其机制被删除，不再是「未覆盖」而是「不存在」，见 §8.12）；
> **WL-16 行里的 `maker-host/index.ts:2308`** 应为 `:2367`（`_mcpProviders.pi` 赋值在 `:2362`）；
> **WL-11.17 行第 ⑧ 条里的「F3 战斗角色仍内联」已作废**（F3 已删除，见 WL-11.17 第 6 条）；
> 本批新增 **WL-20 / WL-21** 两项，其覆盖现状是「单测已落地、**本批一次都没跑**」。

### 8.6 本轮顺带修掉的门禁缺口（记录在案）

`scripts/__tests__/meka-release-identity.test.mjs`（7 条，覆盖打包产物名、更新器落点、
端点自举、签名服务与 macOS 证书）此前**没有被任何门禁引用**——它自己通过，但永远不会在
CI 或本地 `test:unit` 里跑。今回把它与新增的
`scripts/__tests__/meka-whitelist-contract.test.mjs` 一并登记进 `pnpm test:runner`，
本清单 §4 声称的覆盖面才成立。改动 `test:runner` 名单时两者都不应被移除。

**另一处本轮修掉的「假绿」（2026-09-23 W25 批次）**：`session-share` 的角色行**测试夹具**原先
**手写字面量**（硬编码 `general-development` 等可能已不存在的角色行），于是「角色被删/改名后导入
应走 `role-missing` 降级」这条行为被夹具掩盖成假绿。现已改为**从包内注册表派生**
（`BUILTIN_MEKA_PROJECTS` + `mekaDefaultRoleId`，见
`session-share/__tests__/sessionShareImport.test.ts` 的 `bundledDefaultRoleRow`）：注册表里查不到
⇒ 夹具**不再提供该行**，导入端会真的走 `role-missing`。登记的是夹具**现在派生自注册表**，
**不声称这些用例已实跑**（W25 未跑任何门禁）。

### 8.7 已知机制缺口：被 `exclude` 但没有 tier 接管的测试文件（存量，本次未修）

`scripts/test-workspaces.mjs` 的覆盖校验（`checkIncludeCoverage`）只报「**既没被当前 tier 选中、
也没被该 tier 的 `exclude` 命中**」的文件 ⇒ **被 `exclude` 但没有任何 tier 接管的文件会被静默
放过**：它不属于任何 tier，`pnpm test:unit` / `test:unit:related` / `test:all` 与 CI 都不会执行它，
而 runner **不会报错**。

**本次（2026-09-23 W25 批次）用仓内 `selectFilesForTier` 对 desktop 的 7 个 tier 逐 tier 试配，
实测的存量孤儿文件清单**：

| 文件 | 实测 tier 归属 |
| --- | --- |
| `apps/desktop/src/main/maker-host/__tests__/modelMetadataLayers.integration.test.ts` | **无任何 tier**（`NO TIER`）：`unit` 层按 `**/*.integration.test.ts` exclude，其余 6 个 tier 的 include 都不匹配 |
| `apps/desktop/src/main/maker-host/__tests__/piRemoteFileOps.integration.test.ts` | **无任何 tier**（同上） |
| `apps/desktop/src/main/localDb/__tests__/cjkFtsMatch.integration.test.ts` | `db`(**manual**)：会跑，但只在显式 `pnpm test:db` 时跑，**不在 CI** |

**同批次实测的对照事实**：`runtimeConfigProjectFiles.test.ts` = `unit`(required)（改名后已进入 CI
与提交前门禁）；旧名 `runtimeConfig.integration.test.ts` = `NO TIER`（文件已不存在，仅作机制对照）；
`builtinMekaSeed.test.ts` = `db`(manual)（另有 `.github/workflows/ci.yml` 的写死路径在 CI 里跑它）。

**这是存量机制缺口，非本次引入，本次也未修**：改 `test-workspaces.mjs` 的覆盖校验会影响全仓所有
workspace，需单独决策。本条只登记「机制缺口 + 孤儿文件清单」，**不声称已修复，也不声称这三个文件
已被任何门禁执行**。

### 8.8 `scripts/meka-session-smoke.mjs` 的 W25 批次变化与仍存缺口（人工实机命令，不属自动化门禁）

该脚本**没有任何自动化执行**（见 WL-11「人工实机验收命令」）。W25 批次对它的改动与仍然存在的缺口
如下，**全部为代码级核对结论，本次未实跑该脚本**：

1. **`WL-3.2` / `WL-11.1` / `WL-11.2` / `WL-11.8` 四处补了 `dryRun` 守卫**：dry-run 下这四项现在返回
   **`unverified`**，证据串以「`--dry-run：未执行`」开头，**不再伪造 PASS**。⇒ 把 `--dry-run` 描述成
   「只读预览 / 安全空跑」的说法**现在成立**：dry-run 下**真正执行的只剩只读检查**
   （`WL-11.17/退役重绑`：只读库与清单），上述四项一律登记为 **UNVERIFIED**。别读成「dry-run 什么
   都没做」——它仍会读库、读项目配置与包内清单。
2. **6 处 PASS 证据串里的「（新期望，待实跑）」「（新增检查，本轮未实跑）」已移除**（改为脚本内注释）。
   ⇒ **不得再说「脚本输出里会打印『待实跑』」**；反过来，输出里**没有**这些字样**也不能**证明已实跑
   （它从来不打印）。
3. **仍存在的缺口（登记，不声称已修）**：
   ① `main()` 末尾仍**无条件**执行 `session.pressEscape()` 与设置 `location.hash`（dry-run 下也会
   派发一次输入事件并改 renderer hash；不写库、不写文件）；
   ② **marker 漂移仍走「漏报」路径**：回声里缺 `[MEKA_PROJECT_REFERENCES]` marker ⇒ 走
   `ctx.unverified` ⇒ **退出码仍为 0、横幅仍打印 `PASSED`**（`failed.length` 是唯一决定退出码的量，
   `unverified` 不计入）⇒ 真实核对**必须一并看 `unverified === 0`**；
   ③ **陈旧实例 preflight 已被降级**：找不到版本行时返回 `ok` ⇒ 对着旧构建也可能打印 `PASSED`。

### 8.9 门禁实跑结果（2026-09-23 交付时一次性执行，权威）

> 上文（含 §8.5、各 WL 的「门禁状态」、§8.7/§8.8）凡写「本批未跑任何门禁」「没有执行任何门禁」的，
> 指的是**写作时**的状态。交付时已**一次性**实跑，结果如下；**以本块为准**。

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `pnpm --filter desktop run typecheck` | **exit 0** | **首跑失败**并暴露 12 个类型错误（`MekaRoleManifestFile` 未导入、`Pick<…,'prompt'>` 需 `Partial`、新测试文件 shared 导入少一层、mock 联合类型过窄、夹具缺 `enabled`、`prompt` 可能 undefined 等）⇒ 全部修复后复跑 exit 0；定向测试仍 23/23（类型修复未改运行时语义） |
| `pnpm run test:workspaces --tier unit` | **exit 0** | 全部 `required` workspace PASS，含 `apps/desktop unit` |
| `pnpm run test:workspaces --tier db` | **exit 1（非本次引入）** | `1 failed \| 119 passed` 文件、`2 failed \| 1538 passed \| 6 skipped` 用例，两个失败**都在** `main/__tests__/codexLocalSessions.test.ts`；**单独跑该文件 122 passed** ⇒ 并行负载超时抖动。`builtinMekaSeed.test.ts` 单独跑 **11 passed** |
| `pnpm test:runner` | **exit 1（非本次引入）** | `pass 656 / fail 2`，均在**未改动**的 `scripts/__tests__/hardcoded-color-audit.test.mjs` 的 `:287`/`:405`（断言 `spawnSync('bash',…)` 退出码）。最小复现：本机 `bash` 是 WSL 启动器且**不继承 Windows 环境变量**（`PROBE=success` 下 `test "$PROBE" = "success"` 仍退出 1）⇒ 纯环境性；CI 在 ubuntu 跑 bash 不受影响。该文件全部 `ci.yml` 结构断言（含对本次改过的 `Run companion database regressions` 步骤的断言）**通过** |
| `pnpm check:design-inventory` | **exit 0** | `GENERATED 区块最新（54 个 surface）` |
| `node scripts/hardcoded-color-audit.mjs --base-ref HEAD --worktree` | **exit 0** | `{"raw":0,"allowed":0,"unexpected":0,"report":2}`；2 条 `report/visible-layer-radius` = 治理 §13 第 4 条的未决分类上报（不阻断） |
| `check:i18n` / `check:i18n-glossary` / `check:brand-terminology` / `check:dev-docs` | **全 exit 0** | i18n 五语 10334 key 一致；glossary 20 处 `proposed` 告警（不阻断） |

**仍未验证（不得写强）**：`pnpm desktop:session-smoke` **未跑**（含 `--dry-run`）；**Light / Dark 两种模式
均未目检**；**Pi argv 余量仍是算术推演、不是实测**；`pnpm design:inventory` 生成器未复跑
（`--check` 已通过）。WL-11.11–WL-11.17 的**端到端实机**部分仍无实跑证据。

### 8.10 随包内置插件播种已被上游退休：本仓保留机制只用于历史已播种安装的对账（2026-09-24 复核）

**事实（本仓与上游 `origin/main` 同形 —— 是双侧共同的、已被上游退休的遗留，不是 Meka 特有缺陷）**：

- 播种入口 `apps/desktop/src/main/cindy-brain/index.ts` 的 `builtinSeedRootDirs()` 解析两个种子根
  （`official` / `xd`：dev 为 `<appPath>/resources/builtin-ghosts`，packaged 为
  `process.resourcesPath/builtin-ghosts`），调用点是对账（`reconcileBuiltinGhosts`）与设置页取数。
- `apps/desktop/resources/builtin-ghosts` **在磁盘上不存在**；它也**从未**进入
  `apps/desktop/forge.config.ts` 的 `extraResourcesForTarget()` 白名单 ⇒ packaged 之后
  `process.resourcesPath` 下同样没有这个目录。旧注释「forge extraResource 原样拷入」与配置直接矛盾，
  本次已按事实改正（`.gitmodules` 亦不存在）。
- `.gitignore:208-209` 写明「内置插件种子已废弃(改走 plugin-store 安装)」。
- ⇒ **随包不再分发种子，正常安装（dev 与 packaged）下内置插件播种是有意的 no-op**；官方内置插件
  改走 plugin-store 安装。

**为什么不能删播种机制**：改名（`RENAMED_BUILTIN_GHOSTS`）与退役（`RETIRED_BUILTIN_GHOSTS`）驱动的
存量数据对账、墓碑 / seeded 台账都跑在 `builtinGhostProvisioner` 上。删掉等于搁置历史已播种安装的
用户数据（旧设备可能隔很多版本才升级），而今天零收益。因此本次**只**把静默 no-op 改成可观测，
不删播种逻辑、不改 `forge.config.ts`。

**可观测口径（区分「设计如此」与「真的坏了」）**：

- 种子父目录整棵缺失 = **设计状态** ⇒ 记**每进程每父目录至多一次** `info`
  （`builtin ghost seed roots absent by design; builtin provisioning is a no-op`，带解析出的全部根路径），
  **不得**用 `warn`/`error`：这是正常安装的常态，升级成 warn 就是每次启动刷噪声。
- 父目录在、而某个根缺失/为空/不可读 = **打包或提交事故** ⇒ `warn`
  （`builtin seed root missing` / `builtin seed root present but empty` / `builtin seed root unreadable`），
  带根路径与 errno / 原因，区分「仓里真没有」与「读失败」。
- 种子集为空 ⇒ 本轮**不执行孤儿回收**（空集分不清「随包真没有」与「根没 checkout」，宁可留旧包），
  该后果必须在日志里说明（`builtin ghost orphan recovery skipped: …`）——空根那条 `info` 在整轮
  no-op 时到不了，所以全空分支自己带一句。
- 状态台账不可读 ⇒ 沿用既有 fail-closed 分支（不装不删、台账原样、标记下轮重试），并补一条整轮
  后果 `warn`（`builtin provisioning skipped: unreadable state ledger; no seed applied this round`）。
- 上述日志 scope 为 `brain` / `plugin-*`，**不进上传包**
  （`apps/desktop/src/main/log-upload/sourceAllowlist.ts` 的 `NOTABLE_DENIED_ROOTS`）——只保证**本机**
  日志可诊断，不声称可上报。

**代码锚点**
- `apps/desktop/src/main/cindy-brain/index.ts`（`builtinSeedRootDirs()` 与其「种子已退休」注释；
  `RENAMED_BUILTIN_GHOSTS` / `RETIRED_BUILTIN_GHOSTS` 对账）
- `apps/desktop/src/main/cindy-brain/builtinGhostProvisioner.ts`（头注释「观测口径」；
  `observeSeedRoot` / `warnUnusableSeedRoot` / `reportEmptySeedSet`）
- `apps/desktop/forge.config.ts:829-874`（`extraResourcesForTarget()` 白名单，**不含** `builtin-ghosts`）
- `.gitignore:208-209`

**自动化门禁**
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/builtinGhostProvisioner.test.ts`
  —— 新增「种子树退休后的观测口径」四条：①父目录整体缺失时**只记一次** info、状态文件逐字节不变、
  已装内置插件不被孤儿回收（第二轮对账不重复刷日志）；②父目录在而某根为空 ⇒ warn 带根路径，
  并说明本轮未执行孤儿回收；③根存在但 `readdir` 失败 ⇒ warn 带 errno，不误报成「根里真的空」；
  ④仍有种子可播时空根只 warn，种子照旧装入、孤儿回收照旧跳过。既有墓碑 / 改名 / 退役 / 孤儿回收 /
  fail-closed 用例**全部保留、未削弱**（同文件内的旧用例一条未改）。

**实机验证**：无独立实机项。本改动只增加日志与注释，正常安装下播种不产生任何用户可见行为；
插件相关的实机面按 §5 的插件条目覆盖。

**编号说明**：本节不是 `WL-*` 能力项（它登记的是「已被上游退休、无需防覆盖」的事实与观测口径），
故不占 WL 编号、不新增 WL 顶层项；若将来重新随包分发种子，应改为新 WL 项并钉住上述不变量。

### 8.11 已裁决：安装目录身份钉扎与 `.updating` 独占锁随上游回退移除（2026-09-23 第三轮同步，方案 A）

**裁决**：**方案 A —— 完整接纳上游回退**（裁决人：用户）。本节登记的是「接纳上游删除」的决定与
理由，防止下一轮同步把它误判成静默回归，或反过来把 Meka 旧版 `installer.rs` 又搬回来。

**事实（本轮逐条实查，行数与 diff 均为实测命令结果）**：

- 上游 `5b10e9babc`（`fix(updater): 恢复原更新权限流程并保留失败重试`）把 #4502 的整套 Windows 热更
  加固**整体回退**。该提交的 diffstat：`apps/desktop/cindy-updater/src-tauri/src/installer.rs`
  `5229` 行变动、`src/main/updateLockWait.ts` **-41**、`src/main/__tests__/updateLockWait.test.ts` **-107**、
  `src-tauri/src/args.rs` **-13**（即两个参数声明）。
- 行数实测：`installer.rs` 在 `meka/main` 侧（合并前 `HEAD` = `09e8bb6132`）**5451** 行；上游
  `origin/main`（`2f169d6aeb`，= 回退后的形态，与 `5b10e9babc` 同）**1218** 行；合并结果 **1379 行**，
  且 `git diff --stat origin/main -- …/installer.rs` = **161 insertions(+) / 0 deletions(-)**
  ⇒ **1379 = 1218 + 161，零删除**。
  > ⚠️ **口径更正（防止照抄错数）**：同批的迁移报告 UP-05 / §6「UPD」与本次任务下发的
  > 偏移表里写的是「上游 **1217** 行 + 161 行」（另有一处写成「回退时 5061 → 1139 行」）。
  > 本轮逐字节实测（含末行换行判定）为：上游 `origin/main` **1218** 行、合并前 Meka 侧 **5451** 行、
  > `5b10e9babc` 的回退是 **5419 → 1218** 行（该提交 diffstat `5229` 行变动）。
  > 三者对「**+161 / 0 删除**」的结论没有分歧；**引用行数时以本节的 1218 / 1379 / 5451 为准**。
- 随上游**删除**的机制（本仓已确认零残留）：
  `InstallDirIdentity` / `capture_install_dir_identity` / `install_dir_identity_unchanged` /
  `copy_tree_into_pinned` / `pinned_join`、`.updating` 独占锁 `acquire_update_lock`
  （退化为 `fs::write(&args.lock, b"updating")`，当前 `installer.rs:355-360`）、High-IL staging ACL、
  `InstallerFailure`、`--zip-sha256` / `--install-writable`；Electron 侧
  `apps/desktop/src/main/updateLockWait.ts` 与其单测同样删除（当前 `Test-Path` 为 false、全仓无引用）。
- **只投影回两个自包含能力**（这两项与上游回退无依赖，属 Meka 侧真实产品价值）：
  1. `notify_shell_associations_changed()`（`installer.rs:565`，SHChangeNotify Shell 关联刷新；
     非 Windows 的 no-op 变体在 `:575`）；
  2. `validate_extracted_main_executable()`（`installer.rs:698`，热更包结构校验）。
- `args.rs` 与 `lib.rs` 与上游**逐字节相同**：`git diff --stat origin/main` 在本组文件里**只**列出
  `installer.rs`。

**为什么必须这样（写进文档，防止下一轮被当成静默回归）**：
`apps/desktop/cindy-updater/src-tauri/src/args.rs` / `lib.rs` **从未被 Meka 改过**，本轮被 Git 自动合并成
上游形态 ⇒ **已不再解析** `--zip-sha256` / `--install-writable`（合并前 Meka 侧 `args.rs` 里有这两条
`#[arg]` 声明，当前工作区已无）。保留 Meka 旧版 `installer.rs` 会去读这两个参数与那批已删除的辅助
类型，**必然编译不过**；「取上游 `installer.rs` 并投影回上面两项」是该文件组合下唯一可编译、
且不丢 Meka 能力的解。若下一轮同步看到 `installer.rs` 与上游同形，**这是预期状态**，不是被覆盖。

**不变量保持**：WL-6.3 的产物名 / 更新器落点（`cindy-meka-updater`）与 WL-6.5 的渠道身份 /
HTTPS-only 发布根**不受本次回退影响**；真实发布与签名验证仍按 WL-6.4 / §8.2 第 4 条登记
「未验证 + 需授权」。

**交叉引用**：WL-6.3、[`cindy-updater.md`](cindy-updater.md)、
[`../migrations/2026-09-24-origin-main-to-meka-main.md`](../migrations/2026-09-24-origin-main-to-meka-main.md)
的 UP-05 与 §6「UPD」；迁移总账 `xdmaker-meka-to-cindy.md` §6.59 的「不整体回退」表述已被本轮裁决取代。

**编号说明**：本条不占 `WL` 编号 —— 按 §6 的判据，白名单只登记「当前存在、需要防上游覆盖」的能力，
而本条登记的是**接纳上游删除**的裁决与理由。**WL-7 仍为空号**，§6 与 §8.3 关于「编号不复用、
允许留空号」的既有说明**不改动**。

### 8.12 已退役：Meka 最小随包交付（2026-09-29）删除的条目与新增的容错项

> **本条是「退役条目 / 空缺编号」的集中记录**，性质同 §8.3（WL-7 的移除记录）。各条目正文处也有
> 就地标记，本条给出**范围、理由与编号去向**，以免下一轮把这些空号误当漏项或复用。

**1）范围裁决与授权（如实登记，不得写成「已签名批准」）**

维护者的**直接指示**（原话）：
① **「可以说除了 workflow 机制，其他的机制完全不动，只是动内容。」**
② **「saga2/project.json 需要继续随包。其他的移除」**
③ **「你理解偏差了，后续审查要更严格，避免动了不该动的内容」**。
⇒ 因此本次**只删三类**：**workflow 机制**、**内置提示词正文**、**bundled skill 文件**；
**项目 / 角色机制一律不动**（不新增 migration、不改 `drizzle/**`、不改 `localDb/schema.ts`、
不删也不降级任何存量行、不改 seed、不改 `RETIRED_*` 兼容表与 `projectConfig.ts:545-576` 的退役过滤
闸门、不改 `'saga2'` → P4 根 sentinel、不改 P4 子目录设置机制、不改 `metadataScanner.ts` 的排除列表）。
**这不是一份签名的书面批准**：它是维护者在会话中的直接指示，范围以 ① ② 两句为准；
`plugin-security-and-authoring.md` 的「插件基座改动需放行人明确 Approve」在这一批**面向本仓代码
不构成触发**（本批未改插件基座：`ghost.ts` / `mcp-providers.ts` 的改动是删除战斗对账块与
战斗调用点，属 workflow 机制删除）。**如果后续评审认为这仍应走书面放行门，请在交付记录里补记，
不要用本条当作已放行的证明。**

**2）退役条目与编号去向（编号保留为空缺，不得复用）**

| 编号 | 退役能力 | 理由（一句话） |
| --- | --- | --- |
| **WL-4.2.3** | SAGA2 战斗 Lead 的服务器只读 Worker（第三条独立通路） | 属 workflow 机制；派发前再授权、形态 C、战斗段与其调用点整体删除 |
| **WL-11.11** | 战斗请求的两请求类与「启发式不得产生 confirmed」 | 分类、正则、技能 ID 补丁、成员清单（A4）、会话镜像（A3）、卡片审批（D8）全部随战斗文件删除 |
| **WL-11.12** | `[SAGA2_PROJECT_PATHS]` 项目参考路径注入与精确路径白名单 | `resolveCombatProjectRefPaths` / `combatProjectPathsPrompt` / `mekaCombatProjectRefPaths` 随战斗文件删除 |
| **WL-11.13** | 表范围解析的只读通道与 P4 写边界 | Cindy 侧白名单与 `isPlanningMutation` 随 `combatWorkflowPolicy.ts` 删除（**跨仓 meka-p4 的三步确认闸门仍成立**，但它不属本仓白名单项，已在条目处留存锚点） |
| **WL-11.14** | Host 侧证据预算已删除的墓碑与「不得复活」判据 | 判据的承载体（两个被删文件 + 两个随之失效的用例文件）与对照物（提示词层收敛纪律 `combat-evidence-budget.md`）都已删除 |
| **WL-11.16** | 战斗写入门禁三层（范围绑定／命令面白名单／写后对账） | `legacyModuleWriteCommandReason` / 对账状态机与冻结 SKILL 正文全部删除 |
| **WL-15** | Meka 角色 Skill 注入必须走非 argv 载体 | 唯一锚点是战斗总控 Skill 正文的路径化注入（`combatControllerSkillPrompt`），已删除；**仍然成立的那一半（规范类元数据不得内联）改挂 WL-11.17** |

**明确没有退役的相邻项（防止下一轮误删）**：**WL-8**（Meka 技能链与技能市场）——其 provenance /
渠道账本机制与**全部锚点逐条实测仍在**，随包 skill 由 10 减到 1 只影响内置 catalog 规模；
**WL-13 / WL-18 / WL-19 的不变量全部原样成立**（WL-18 / WL-19 只有行号漂移，已就地更正）；
**WL-16 只剩 2 个形态**（形态 C 退役）但其余不变量不变；**WL-11.15 与 WL-11.17 不变**。

**3）同步登记的新容错项（机制必需，不是可选优化）**

> 四项共用同一判据：**只容忍「用户数据里对已删随包资产的引用」，不容忍真实配置错误**。
> 机制（解析顺序、fail-closed 口径、退役过滤闸门、快照优先级）**一律未动**。

- **WL-20 = T2**：孤儿内置角色行（`is_builtin=1` 但随包清单已删）读取时回落到该项目默认角色。
  **为什么必需**：本批**明确不做 DB 迁移**，所以存量库里的 `combat-development` 这类行**必然残留**，
  严格读取会抛 `builtin Meka role <id> not found` ⇒ **会话打不开（不是降级）**、面板僵尸行报错。
- **WL-21 = T3**：`readBundledRoleManifests` 的 `readdir` 遇 `ENOENT` 返回 `[]` + `log.warn`。
  **为什么必需**：`resources/meka/roles/` 现在不存在，而 **git 不跟踪空目录** ⇒ 新 clone / CI 下该目录
  不存在，不兜住就会在启动路径上抛错。
- **WL-22 = T1**：角色显式选择的未知 bundled skill 跳过 + `log.warn`；平台基线 id 仍硬失败。
  **为什么必需**：`resolveRoleFile` 里**用户项目文件的 `builtinRoles` 快照优先于 T2 回落**，而旧版
  角色编辑器会把随包角色（含其 `skills`）整份写进该快照 ⇒ 一个仍列着已删 skill（如
  `combat-skill-configuration`）的存量快照会 fail-closed 让会话打不开。
- **WL-23 = T4**：角色 `promptFragments` 文件缺失（`ENOENT`）跳过该条 + `log.warn`；逃逸 / 编码错误
  仍上抛。**为什么必需**：`combat-development` 的内置快照携带 5 条 fragment（`prompts/combat-*.md`
  ×5，已随包删除），快照优先于 T2 且按「内置行」解析 ⇒ fragment 根仍是 `resources/meka/roles/`
  ⇒ ENOENT。**曾判断「没有触发路径」并回退本项，该判断是错的**（漏了用户项目文件里的快照）。
- **T5（合成默认项目配置）没有落地**，这是**有意**的：
  `saga2/project.json` 继续随包 ⇒ 项目配置缺失不触发；且合成默认项目配置属「动机制」。⇒ 引用本批
  容错层时写 **T1 + T2 + T3 + T4 四项**（**WL-20 / WL-21 / WL-22 / WL-23**）。

**4）测试侧残留（✅ 已在同一交付内清理，此处保留为当时的清单与去向）**

下列文件当时引用了**已删除模块 / 已删除资源 / 已删除契约**，会让门禁必然变红。**交付方已在同一次
交付内清理完毕**（`pnpm --filter desktop run typecheck` exit 0；`pnpm test:unit:related` 通过，
唯一失败与本批无关）。保留逐条去向，供回看：

1. `combatWorkflowPolicy.test.ts` / `combatServerCapabilityState.test.ts` / `combatEnvironmentGate.test.ts`
   —— **删除**（被测模块已删）。
2. `localDb/__tests__/builtinMekaSeed.test.ts` —— 去掉对已删 json 的 import，内置阵容断言改为
   **只有 `saga2-default-role`**；两例 FK 重绑用例改为自行插入 `combat-development` 行（模拟升级库）。
3. `meka-projects/__tests__/runtimeConfig.projectReferences.test.ts` —— catalog 计数改
   `['platform-capabilities']`；F3 用例（原地读已删 json）**删除**，其「任何角色都走引用」的一半
   已由该文件首例覆盖。
4. `maker-ipc/__tests__/mekaRuntimeInjection.test.ts` / `mekaRuntimeInjectionBaseline.test.ts` ——
   按当前契约（**3 段、无 workflow 键、无 combat deps**）重写；逐字节非战斗基线与 frozen 键序
   断言**加严**（新增 `Object.keys` 全等钉住）。
5. `mcp-integrations/__tests__/meka-runtime-mcp.test.ts` —— 删除两个已删工具的用例，保留 11 个通用
   远程项目工具、MCPR 恢复文案、`call_tool` 高风险授权 seam 与 Unity-only 守卫。
6. `maker-ipc/__tests__/mekaWorkerTarget.test.ts` —— **保留**，与退役说明一致：`mekaWorkerTarget.ts`
   按维护者裁决属「机制、不动」，其单测随实现一起保留（生产侧当前零调用方，属已登记边界）。
7. `scripts/meka-session-smoke.mjs` —— **已按共享默认角色重写**（`DEFAULT_ROLE_ID`、去掉
   `COMBAT_ROLE_ID`/`combatRoleOf`、workflow 断言改为「键不存在」的可失败断言）。

**5）验证现状（本批交付的如实登记）**

- **本次交付已一次性实跑门禁**：`pnpm --filter desktop run typecheck`（**exit 0**；T4 恢复并新增
  T1/T4 回归用例后**重跑仍 exit 0**）；`pnpm test:unit:related`（desktop 层 **3144 个测试文件通过 /
  44834 例通过**）；`pnpm test:runner`（**699 pass / 0 fail**，含本清单的结构契约与新增的
  WL-22 / WL-23）；`check:i18n`、`check:i18n-glossary`、`check:brand-terminology`、
  `check:design-colors`、`check:design-inventory`、`check:dev-docs`（**全部 exit 0**）。
  `@cindy/maker-core` / `@cindy/mcps` 无 `typecheck` script，按规则该步自动跳过。
- **四例非通过项已逐一取证、均与本批无关**：① `src/main/background-task-output/__tests__/reader.test.ts`
  的两例 `EPERM: operation not permitted, symlink` —— **Windows 符号链接权限**问题，该目录本批未触碰；
  ②③④ 全量并发运行时 `packages/lizi-mcps` 报超时 / `COMMAND_FAILED` —— **单独重跑 67 文件 /
  904 例全过、exit 0**，属并发与进程派发负载所致。
- **本清单的实机验收已执行并通过（2026-09-29）**：`pnpm desktop:session-smoke` 在真实 Desktop dev 实例
  （CDP 9222，`--isolated=dev` 沙箱 `CindyMeka-dev2-dev`，region global，实例版本行与 HEAD `11201bb` 一致）
  上跑出 **`SESSION_SMOKE PASSED — checks=11 pass=11 fail=0 unverified=0`**。逐条真实结果：
  - **WL-3.2 PASS**（扁平布局契约：无子组头、项目级入口挂在项目行上、10 行会话直挂项目行下、落子组容器 0 行）
  - **WL-11.1 PASS**（草稿绑定 `项目=SAGA2` + `默认角色=默认角色`）
  - **WL-11.2 PASS**（选项 `["默认角色","战斗开发"]`，默认角色排第一；切到「战斗开发」生效）
  - **WL-11.3 PASS**（`workspace_kind=meka project=saga2 role=saga2-default-role is_formal=0 workdir=C:/Workspace/saga2/saga2_project`）
  - **WL-11.4 PASS**（Agent 真实跑完一轮，`回复="收到"`）
  - **WL-11.5 PASS**（`[MEKA_ROLE_CONTEXT]` 注入回显 `projectId=saga2 roleId=saga2-default-role displayName="默认角色"`）
  - **WL-11.6 PASS**（**`workflow键=不存在`**；`mcp=mcp-router,project-agent,meka-design`；`skillsCount=46`、`platformSkillsCount=1`）
  - **WL-11.7 PASS**（会话落在 Meka 分区的项目子树内，非普通「对话」分组）
  - **WL-11.8 PASS**（同一入口重进仍保留已选角色）
  - **WL-11.17 PASS**（参考段 4 条目、路径均存在、格式行在场、**无 `#` 标题行、无清单外文本**）
  - **WL-11.17/退役重绑 PASS**（`meka_roles` 无退役内置行）
  **本次实跑同时给出了 T2 / T3 的运行期证据**（不经单测）：
  - **T3**：`main-2026-09-29.log` 多次记录 `bundled Meka role directory is missing; treating the bundled
    role catalog as empty { projectId: 'saga2', root: '…\resources\meka\roles' }` —— 证明 `roles/` 目录
    缺失被正常容错，应用照常启动与建会话。
  - **T2**：以面板只读路径读孤儿角色（路由 `/cc-agent/meka?projectId=saga2&roleId=combat-development`）
    时记录 `builtin Meka role manifest is missing; falling back to the project default role` —— 面板同时
    渲染出 `配置来源: 内置配置` / `角色: 默认角色 | 战斗开发`，即**孤儿角色行可见且可读**，而不是改动前
    会抛 `builtin Meka role not found` 的僵尸行。
  **真实库状态（dev 沙箱，只读查询）**：`meka_projects` 恰 1 行（`saga2` / `is_builtin=1` / `path='saga2'`）；
  `meka_roles` 2 行（孤儿 `combat-development` + `saga2-default-role`）；**8 个 Meka 会话绑定在孤儿的
  `combat-development` 上**、7 个在默认角色上 —— 这就是 WL-20/T2 服务的真实对象。另：真实用户项目
  `saga2_project_git`（id `xm8ecpopxgkmt78sig7cvrqt`）的 6 个 `builtinRoles` 快照中有两个写着
  `skills=meka-design-handbook`（本轮已移出随包）⇒ **WL-22/T1 的触发路径在真实环境里存在**。
- **本轮同时修好了一个存量脚本缺陷（非本批引入）**：`scripts/meka-session-smoke.mjs` 原先无条件假定侧栏
  有「正式流程 / 普通对话」两个子组头；而按维护者口径，**子组头只在项目配了正式工作流时才出现**
  （`MekaAssistantSection.tsx:466` 的扁平分支 vs `:477` 的子组分支），`saga2` 的
  `formalWorkflowEnabled: false` 走扁平是**预期行为**。脚本已改为**运行时 DOM 探测布局**并按该布局断言
  正确契约（扁平分支正面断言「子组头不存在」等，不是「有什么算什么」）。四要素（脚本字符串 / i18n /
  两个组件 / 项目标志）实测均与 HEAD 一致，故该缺陷与本批改动无关。
- **不可逆点**：**DB 侧零不可逆点**（不迁移、不删行、不改 schema）；**唯一对用户可见的不可逆面**是
  **注入的 system prompt 前缀对每个项目都变了**（段集合 10 → 3、随包内容清空、默认角色 prompt 变短）
  —— 对存量会话表现为「降级到共享默认角色 + 平台基线 + order 65 引用清单」，且**旧前缀无法恢复**
  （承载它的随包正文已不在仓内）。缓存率影响**未实测**（属 `maker-core-and-agent-behavior.md` §4）。
- **本次实跑暴露的一条产品后果（登记，非缺陷）**：战斗写入门禁随 workflow 机制删除后，**存量 SAGA2
  会话不再受原写入门禁约束** —— 那些会话现在以「默认角色 + 平台基线」运行。这是维护者裁决
  「连 workflow 机制一起删」的既定后果；若仍需写入约束，须由 SAGA2 侧通过角色/插件重新表达。
- **本条的自我约束**：本节只登记退役/新增与验证现状，不改写任何带日期的历史原句；
  历史正文全部保留在 Git 历史与迁移总账 §11.32 的交付记录里。

### WL-26 Meka 不启用客户端日志上报（2026-11-06 第七轮补全；2026-11-17 第八轮补 `crashTriggers` 窄例外与区域前缀不接）

**保护的不变量**：Meka **不调用**任何客户端日志上报（SLS）：构建期**不**读取/注入上报目标、
运行时**没有**上报通道与设置存储、**没有**崩溃自动补传、设置 → 关于**没有**上报入口。
因此 `config/log-upload.json`（gitignore 的上游真值）在 Meka 上**既不需要、也不会被读取**；
打包机缺它**不是**失败条件。**但**「报告问题」流程所依赖的**采集与脱敏**必须继续可用，
「设置 → 关于 → 打开日志目录」也必须可用：一旦有人把 `main/log-upload/` 整块删掉，
issue 诊断会连带失效 —— 那是本条的边界。

**与上游的关系**：**刻意分歧（整块移除）**。上游 #1661 的「桌面打包必须能解析到日志上报目标」
接线是在**第五轮同步**（`bf3835f0ab`）才进入 meka/main 的（上游一侧 `bf3835f0ab^2` 有 3 行，
同步前的 meka/main 与 0.0.25 的 tag 提交 `1b4f6a7c9` 都是 0 行）⇒ 版本化桌面打包随即报
`缺少日志上报配置`。维护者裁决不需要该上报，故**移除**而非补真值。**第七轮（2026-11-06）**
上游新增 `main/logSupport.ts` + `renderer/components/log-support/**` 的「打开日志目录 / 上传日志」
对话框与 `main/performance-trace/**`（原实现直接 import `log-upload` 的
`uploadPerformanceTraceReport` / `uploadCode` 做上报），本仓按同一裁决：**保留本地面、删除上报面**。
`bootstrap-electron.ts` 的 `initLogUploadService` / `scheduleStartupBackfill` 保持不接线
（只剩 divergence 注释）；`initPerformanceTraceService` **接线**，但它已是纯本地服务
（录制 → 写 `userData/diagnostics/performance-traces/<id>/report.json` → 在文件夹中显示 → 7 天保留期，
命令面里 `upload` 已被拒绝为 `INVALID_PARAMS`）。

**第八轮（2026-11-17）的两处补全**：
1. **`crashTriggers` 窄例外**：上游本轮新增的 `main/crash-diagnosis.ts` 是**纯本地**崩溃诊断
   （启动后提示「上次异常退出」→ 打开本地日志摘要，**无网络、无上报目标**），它只从
   `main/log-upload/crashTriggers.ts` 取一个 `isFatalCrashReason()`。因此本仓把该文件以**极窄形态**
   保留：**只含 `isFatalCrashReason`**，上游同模块里的补传专用函数
   （`shouldBackfillForReportKind` / `crashAtFromMarker` / `selectBackfillGrouping`）**禁止加回**。
   `bootstrap-electron.ts` 接 `initCrashDiagnosisService()`、**不接** `initLogUploadService()` /
   `scheduleStartupBackfill()`。
2. **区域前缀上报编号不接**：本轮上游把上传编号改造为带区域前缀的
   `formatUploadCode(raw, region)` / `isFormattedUploadCode`，它们只服务上报批次与补传标记。
   本仓的本地性能报告编号仍是**无前缀**的 `generateTraceReportId()`（形状 `XXXX-XXXX`），
   `performance-trace/{index,retention}.ts` 是这条改造的**诱饵入口**，**不要**按
   `isFormattedUploadCode` 把前缀语义接回本地 ID，也不要让 `retention.ts` 去识别前缀目录。

**第九轮（2026-12-02）补全：host-settings 上报域裁剪（frozen v2 wire 叶子保留 `unsupported`）**：
上游本轮新增 `main/host-settings/**` 设置快照架构，其中 `diagnostics` 域与
`logUpload.crashAutoUploadEnabled` 叶子直接 import 已按 WL-26 删除的 `log-upload/logUploadSettingsStore`
（不处理则合并态 typecheck 必红）。处置：**零上报面** —— 删 `logUpload` store/reader 与
`diagnostics`→upload store 映射、`appSettingsSections` 的 diagnostics 段、云设置 UI/搜索/trial 默认值；
但 `SETTINGS_SNAPSHOT_V2_FIELD_IDS` 是**与 CIS 冻结的 v2 wire**，`logUpload.crashAutoUploadEnabled`
字段 id **必须留在 wire，值恒为 `{ status:'unsupported' }`**（删 id 会让 snapshot projection 抛
`MISSING_SETTINGS_FIELD_READER`；沿用 `visionBridge` / `contacts` / `iosSimulator` 退役先例）；
`diagnostics` 域同样 retire（恒 `unavailable`、拒写，保留 wire 域表）。上游新增的
`log-upload/__tests__/manualUploadIpc.test.ts` 随设施删除（`--allow` 已逐条登记）。

**代码锚点**（符号名为准）：
- 移除面（不得恢复）：`main/log-upload/index.ts` / `uploadRunner.ts` / `logSink.ts` 与
  `__tests__/logSink.test.ts` / `__tests__/uploadRunner.test.ts`（**已删**）；
  `main/performance-trace/upload.ts` / `artifacts.ts` / `restore.ts` / `traceRedactionWorker.ts` 与
  `apps/desktop/scripts/restore-performance-report.ts`（**已删**，`forge.config.ts` 的 worker 入口同步移除；
  本地口径正本见 [Meka 本地诊断](log-upload-and-redaction.md#meka-本地诊断wl-26)）；
  `apps/desktop/scripts/package-desktop.mjs`（原 `desktopLogUploadBuildEnv` 注入，现只剩 divergence 注释）、
  `apps/desktop/vite.main.config.ts`（原 `process.env.XDT_LOG_UPLOAD_TARGET` define）、
  `apps/mobile/metro.config.js`（原 `mobileLogUploadBuildEnv` 注入）、
  `scripts/shared/log-upload-build-env.mjs` 与其 runner 测试（**已删**，`pnpm test:runner` 名单同步移除）、
  `main/bootstrap-electron.ts`（`initLogUploadService()` / `scheduleStartupBackfill()` 不接线）、
  `preload/preload.ts`（原五个上报 API 不暴露）、`shared/ipc-errors.ts`（原 `LOG_UPLOAD_*` /
  `PRIVACY_CONSENT_REQUIRED`）、`renderer/components/log-support/LogSupportActions.tsx`（只保留
  `OpenLogsRow`，删 `UploadLogsRow` / `UploadLogsActionRow`）、
  `renderer/components/log-support/useManualLogUpload.ts`（**已删**）、
  `renderer/components/settings/AboutSection.{tsx,settings-search.ts}`（不渲染/不索引两行上报）、
  `apps/mobile/app/settings/developer.tsx`（上游把调试内容移到该二级页；上传行、上传状态与隐私同意订阅已删）。
- 保留面（删了就是诊断能力回归）：`main/logSupport.ts`（`openLogsDirectory()`，被「设置 → 关于」与
  tray 的「打开日志目录」使用）、`main/log-upload/` 的 `redact.ts` / `collect.ts` / `collectRuntime.ts` /
  `mainLogReader.ts` / `agentLogReader.ts` / `sourceAllowlist.ts` / `limits.ts` / `types.ts`
  （`github-issue/**`、`maker-host/pi-package-diagnostic.ts`、`performance-trace/report.ts` 在用：后者
  `import { redact } from '../log-upload/redact'` 做**本地**报告脱敏）；其中 `types.ts` / `limits.ts`
  **只保留采集记录形状与采集上限** —— 上报专用的 `LogUploadTarget` / `LogUploadMeta` 与 4 个上传批次常量
  （`MAX_LOGS_PER_BATCH` / `MAX_BATCH_BYTES` / `BATCH_TIMEOUT_MS` / `AUTO_UPLOAD_MIN_INTERVAL_MS`）已随上报面删除。
  `shared/logUpload.ts` **只保留** `LogUploadReason`；`main/performance-trace/**`（`capture` / `controller` /
  `measure` / `report` / `reportId` / `retention` / `ipc` / `index`）与 `renderer/components/performance-trace/**` +
  `shared/performanceTrace.ts` 的本地录制、保存、查看目录、保留期（`upload` 相位/状态/命令已从类型里删掉）。
  **`main/log-upload/crashTriggers.ts` 是唯一的窄例外**（只含 `isFatalCrashReason`，见上文第八轮补全第 1 条），
  消费者只有 `main/crash-diagnosis.ts`（纯本地崩溃诊断）+ `renderer/components/log-support/StartupRecoveryDialogs.tsx`。
- 移动端漏面**已清（2026-11-06 本轮）**：`apps/mobile/src/debug/diagnosticUpload.ts`
  （`parseDiagnosticUploadTarget` / `uploadDiagnosticSnapshot`，SLS web-tracking 上传）与其测试
  `diagnosticUpload.test.ts` **已删除**（删除前生产 0 引用，只被自身测试引用）。
  **删除后 `git grep -n diagnosticUpload` 只应命中历史文档**（本清单、`log-upload-and-redaction.md` §4.1、
  迁移总账 §11.37 与本期报告），**代码路径 0 命中**；若再出现代码命中，说明上报面被上游同步带回，按回归处理。

**自动化门禁**：
`pnpm --filter desktop exec vitest run src/main/log-upload/__tests__/redact.test.ts src/main/log-upload/__tests__/collect.test.ts src/main/log-upload/__tests__/recordBoundary.test.ts src/main/log-upload/__tests__/sourceAllowlist.test.ts src/main/log-upload/__tests__/agentLogReader.test.ts src/main/github-issue/__tests__/issueDiagnostics.test.ts src/main/performance-trace/__tests__/performanceTrace.test.ts src/main/performance-trace/__tests__/capture.test.ts src/renderer/components/log-support/__tests__/StartupLogSupport.test.tsx src/renderer/components/title-bar/__tests__/MenuButton.test.tsx`
- `performanceTrace.test.ts` 是 `performance-trace` 的 WL-26 反回归锚点：它守住「命令面不得重新出现
  `upload`」（`handler(event, 'upload')` 必须 `INVALID_PARAMS`）、报告编号不再复用 log-upload 的上传编号、
  本地脱敏与保留期清理。
- `StartupLogSupport.test.tsx` 同时含移除守门（对话框只有「打开日志目录」+「关闭」，
  `electronAPI.uploadLogsNow === undefined`）与启动门卡住快照的诊断用例；
  `MenuButton.test.tsx` 守住性能跟踪结果页**没有**说明输入框/提交按钮、只有「查看本地文件」。
- **反回归 grep**（代码 0 命中）：`uploadPerformanceTraceReport` / `generateUploadCode` /
  `submitPerformanceReport` / `traceRedactionWorker` / `restore-performance-report` / `diagnosticUpload` /
  `MAX_LOGS_PER_BATCH` / **`isFormattedUploadCode`** / **`formatUploadCode`**（后两者仅允许出现在「不接」的注释里）；
  `LogUploadTarget` 只允许出现在解释「为什么删」的注释里。
  **代码锚点与文档同批**：本地口径正本见 [Meka 本地诊断](log-upload-and-redaction.md#meka-本地诊断wl-26)
  （命令面 `state`/`start`/`stop`/`show-local`、7 天保留期、本地报告 ID、无上传面）；该文档与本节必须一起改，
  只改一处会让下一次同步按另一处恢复上传面。
- `pnpm check:test-hygiene`：上述守门**不得**新增「复制源码字面量/JSX/CSS」型断言；本域新增用例必须合规
  （2026-11-06 第七轮已按 `engineering-conventions.md` §3.2 完成收口，该命令当前 **exit 0 / PASS 372 files**）。
- `pnpm check:i18n`：12 语键集合一致，且 `logSupport.*` 只保留本地面文案（上传三键已删）。

**反回归自检**（同步后必跑）：在 `apps/desktop/scripts`、`scripts/shared`、`apps/desktop/vite.main.config.ts`、
`apps/mobile/metro.config.js` 里搜 `log-upload-build-env` 与 `XDT_LOG_UPLOAD_TARGET`，**代码引用**必须为空
（**排除注释行**：移除点上刻意保留的 Meka divergence 注释会提到这些标识符，实测仅 `package-desktop.mjs`
与 `vite.main.config.ts` 的注释命中，属预期）。另搜 `uploadPerformanceTraceReport` / `uploadLogsNow` /
`initLogUploadService`：只允许出现在注释、类型定义（`log-upload/types.ts` 的采集字段）与**反回归断言**里。

**实机验证**：**未验证**（需一次真实版本化桌面打包）——判据：在没有 `config/log-upload.json` 的机器上
`pnpm release:win <ver>`（或 `pnpm --filter desktop release:package`）能走到打包结束；「设置 → 关于」只剩「打开日志目录」
（不再出现「崩溃时自动上传」与「上传日志」）；「报告问题」仍能采集并脱敏日志；性能跟踪录一次后能在
`diagnostics/performance-traces/` 找到本地报告并打开所在文件夹，全程无网络上报；移动端设置 → 开发者页只有
本地日志开关/导出/清除。

### WL-27 Meka 内部渠道的 `oidc-token` 企业 JWT 基座（2026-11-17 登记；2026-11-18 补 Meka 开发安装基座；2026-11-19 审查加固）

**保护的不变量**
1. 从 MCPRouter Meka 市场安装的插件（可见性只有 `private / public / shared`，投影到
   Cindy `scope` 只有 `personal / public`）在当前**组织身份**下能解析出
   `<orgSlug>:<pluginSlug>` audience，并只在 manifest 声明的精确 host 注入企业 JWT。
   Meka 渠道的**开发目录装入**（`_root__meka-dev-<pluginId>-<8位hex>`）与市场安装一样
   具备签发资格，audience 用**逻辑插件 id**（`<orgSlug>:<meka-submit>`），不是物理
   runtime id。
2. 资格来源只认三条：① Meka 独立账本 `meka-ledger.v1.json` 里 `installed: true`、
   `source: 'market'` 且摘要与当前已装 `ghost.json` 一致的安装记录；② Host 可信随包种子
   id（与 provisioning / 随包批准入口同一判据，且只对 **root 实例**（namespace 为 null）
   生效）。Cindy 账本与本地 `.cindy` 渠道归属（`channels.v1.json`，channelLedger）
   **单独都不构成**资格；经共用 custom / ns sidecar 带出的另一渠道记录也不构成资格。
   ③ **Meka 开发安装**（2026-11-18 新增，2026-11-19 加固）：root 的 `meka-dev-*` 物理实例
   + 已批准 receipt 的包摘要 + 已装 manifest id 与 runtime id 一致 + manifest 声明至少一个
   精确 `oidc-token` host + **Host 开发注册表命中**
   （`MekaDevPluginManager.logicalPluginIdForRuntime`）。**id 形状不是资格**：结构解析
   （`meka-dev-<pluginId>-<8位hex>`）只在拒绝日志中作为佐证
   （`logicalIdSource: 'parsed'` → `meka-dev-logical-id-unregistered`），不再据此签发；
   手工导入、恰好起名 `meka-dev-*` 的本地包一律拒绝。签发日志带
   `logicalIdSource: 'registry'`，与拒绝日志的 `parsed` / `unavailable` 同字段可区分。
3. fail-closed：Meka 账本 `invalid`（存在但不可读/schema 不认）或读取抛错 → reject；
   个人号 → reject；缺已批准包 sha / 形状非法 → reject；账本记录摘要与已装 manifest
   不一致或**两个摘要字段都缺** → reject；通配 oidc host 仍由 manifest 层 reject；
   Meka 开发安装的注册表未命中 / 读取抛错 → reject（不退化为结构放行）。
   账本损坏**不得**当成「无记录」放行。已判定拒绝时不得再追加一条通用
   `market-installation-missing`（双日志会埋掉真实原因）。
4. 协议解析只在 Meka 渠道放开 `oidc-token` 的 scope 校验
   （`MekaPluginDetailParseOptions.oidcTokenScope: 'meka-internal'`）；Cindy 渠道与其它
   调用方保持严格，manifest 结构 / namespace 一致性 / 展示字段一致性校验一条不少。
5. 既有判据（组织 Market、agent-forge、`mivo-canvas` 临时例外）的优先级与结果不变：
   Meka 基座只在 Cindy 账本**没有记录**时生效；Cindy 账本 `invalid` 或 `found` 都由
   Cindy 判据先裁决，不会落到 Meka 基座。

**与上游的关系**：**刻意分歧（新增能力，Meka 私有）**。上游没有 Meka 渠道、没有
`meka-ledger.v1.json`，且 `oidc-token` 只允许 organization scope。维护者裁决为 Meka
内部市场开这个口子、不做插件白名单；信任边界实际上由 **MCPR 的发布权限**承担（风险
声明、收紧方式与回滚方式见
[`plugin-security-and-authoring.md`](plugin-security-and-authoring.md) 的 `oidc-token` 节）。
**Meka 开发安装基座不经过 MCPR**：它的信任边界是「用户亲手选择的开发源码目录 + 该安装
已被用户批准 + Host 开发注册表命中」，不含发布者签名或 MCPR 发布权限（见不变量 2 ③，
以及 2026-11-19 加固后结构回退不再参与签发）。
按 `plugin-security-and-authoring.md` 的插件基座白名单确认门，本项属**插件基座改动
（批准状态之外的新签发判据 + 协议解析选项）**，需放行人明确 Approve；本次由维护者裁决
后交付，交付报告必须如实写明门禁执行范围。

**结构断言（同步后必须成立，用于抓「代码都在、语义被覆盖」）**
- `packages/plugin-protocol/src/delivery.ts`：`MekaPluginDetailParseOptions` 存在且
  `parseGetPluginResponse` 第二参数接受它；详情里 scope 那条 throw 仍带
  `options?.oidcTokenScope !== 'meka-internal'` 前置条件；`namespace 与有效 manifest
  不一致`、name / description / author 四条一致性校验仍然存在。
- `apps/desktop/src/main/plugin-market/api.ts`：基类 `mekaDetailParseOptions()` 返回
  `pluginObjectUrlOptions()`（**不含** `oidcTokenScope`），`MekaPluginMarketApi` 覆写返回
  `{ ...pluginObjectUrlOptions(), oidcTokenScope: 'meka-internal' }`；`collectList` 与
  `detail` 用的是这个钩子，`download` 不用。
- `apps/desktop/src/main/cindy-brain/connectionAudienceResolver.ts`：
  `readMekaMarketInstallation` / `isTrustedBundledGhostId` 两个注入项存在；
  `resolveMekaChannelInstall` 的调用点在 Cindy 账本 `invalid` 判定**之后**的
  `!installation` 分支里（放在前面会让「市场账本损坏 fail-closed」失效）；
  记录非空时必须调用 `verifyInstalledMarketManifest` 并区分「缺摘要」（显式 reject）与
  「摘要不一致」（reject）；种子分支必须带 root namespace 前置判定；返回三态
  （`undefined` = 非 Meka 来源 / `null` = 已判定拒绝）且调用方不得追加通用 reject；
  非 `market` 来源与带组织 namespace 的记录必须 reject。
- `apps/desktop/src/main/cindy-brain/connectionAudienceResolver.ts` 的 **Meka 开发安装基座**
  （2026-11-18 新增，2026-11-19 加固）：`mekaDevPluginLogicalId` 注入项存在且是唯一签发来源；
  `resolveMekaDevInstall` 只在 root（namespace 为 null）且 runtime id 以 `meka-dev-` 开头时
  生效；`logicalIdSource` 三态（`registry` 可签发 / `parsed` 只记录并 reject
  `meka-dev-logical-id-unregistered` / `unavailable` reject）；结构正则
  `MEKA_DEV_RUNTIME_ID_RE` 不得参与签发判定（只能用于拒绝日志）；非 dev 实例返回
  `undefined` 交回既有口径（reason 与日志不变）。
- `apps/desktop/src/main/cindy-brain/mekaDevPlugins.ts`：
  `logicalPluginIdForRuntime(runtimeId)` 只读内存 `records`（同步、无 IO、不触发对账），
  接受 `runtimeId` 与 `_root__<runtimeId>` 两种键；不得按 `meka-dev-*` 结构自造逻辑 id。
- `apps/desktop/src/main/cindy-brain/index.ts`：装配点注入
  `readMekaMarketInstallation`（来自 `plugin-market/mekaLedger.ts`）与
  `isTrustedBundledGhostId`；后者与 `GhostManager` 的 `isTrustedBundledId` 共用同一个
  判据函数（不得各写一份）；cindy-brain 不得自拼 Meka 账本路径；`mekaDevPluginLogicalId`
  接到 `MekaDevPluginManager.logicalPluginIdForRuntime`。
- `apps/desktop/src/main/plugin-market/ledger.ts`：custom / ns sidecar 由主账本 dirname
  派生，注释必须点明「两渠道主账本不合并、sidecar 共用」的边界（不得为隔离改文件名）。

**代码锚点**
- `packages/plugin-protocol/src/delivery.ts`（`MekaPluginDetailParseOptions`、
  `parseVisiblePluginDetail` 的 scope 门、`parseGetPluginResponse` 签名）
- `apps/desktop/src/main/plugin-market/api.ts`（`mekaDetailParseOptions` 基类／Meka 覆写）
- `apps/desktop/src/main/plugin-market/mekaLedger.ts`（`getMekaLedger` /
  `readMekaMarketInstallation`；`meka-ledger.v1.json` 路径与 fail-closed 语义）
- `apps/desktop/src/main/plugin-market/registerIpc.ts`（`mekaService()` 注入同一个
  `getMekaLedger()` 实例，两渠道账本不合并）
- `apps/desktop/src/main/cindy-brain/connectionAudienceResolver.ts`
  （`resolveMekaChannelInstall`、`resolveMekaDevInstall`、`readMekaMarketInstallation` /
  `isTrustedBundledGhostId` / `mekaDevPluginLogicalId` 注入项）
- `apps/desktop/src/main/cindy-brain/mekaDevPlugins.ts`
  （`logicalPluginIdForRuntime`：物理 runtime id → 逻辑插件 id 的内存映射；开发安装基座
  唯一的签发依据）
- `apps/desktop/src/main/cindy-brain/index.ts`（`getConnectionAudienceResolver` 装配点、
  `isTrustedBundledGhostId` 与 `mekaDevPluginLogicalId` 接线）

**自动化门禁**
- `pnpm --filter @cindy/plugin-protocol exec vitest run src/__tests__/delivery.test.ts`
  —— 默认与显式 `organization-only` 仍抛；`meka-internal` 放行 `public + oidc-token`；
  同一模式下 namespace 与有效 manifest 不一致仍抛（证明只开一条缝）。
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/connectionAudienceResolver.test.ts`
  —— Meka 账本 `found` + 组织身份 → resolve 且 audience=`org-example:plugin-a`；个人号
  reject；只有本地渠道归属（无 Meka 记录、非随包种子）reject；随包种子只对 root 实例
  resolve、带组织 namespace 实例 reject；账本摘要不一致 / 缺摘要 reject、只带
  `manifestDigest` 的 released 记录仍 resolve；非 `market` 来源与带 namespace 记录
  reject；缺/非法 sha reject；`invalid` / 读取抛错 / `installed:false` reject；拒绝日志
  不出现「已判定原因 + 通用 missing」双条；Cindy 账本 `invalid` / `found` 不得落入 Meka
  基座。**Meka 开发安装基座**（2026-11-18 新增 / 2026-11-19 加固）：已批准 + 声明 oidc host
  + 开发注册表命中 → resolve 且 audience=`org-example:meka-submit`、放行日志带
  `logicalIdSource: 'registry'`；未批准 / 无 oidc host reject；非 dev 安装仍按原 reason；
  **只有 `meka-dev-*` 形状、注册表无记录（含手工导入包）→ reject
  `meka-dev-logical-id-unregistered` 且日志带 `logicalIdSource: 'parsed'`**；注册表读取
  抛错 / 未装配 → 同样拒绝；连结构都解析不出 → `meka-dev-logical-id-unavailable`；
  `CINDY_MEKA_PSB_HOST` 覆盖与这条基座无依赖关系。
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/mekaDevPlugins.test.ts`
  —— `logicalPluginIdForRuntime` 的 runtime id / `_root__` 物理键命中、未登记与未找到 → null
  （不按结构编造）。
- `pnpm --filter desktop exec vitest run src/main/plugin-market/__tests__/` —— 契约测试
  断言 Meka 账本落点为 `mekaLedger.ts`（`registerIpc.ts` 只许 `getMekaLedger()`，不得
  出现文件名字面量）且 cindy-brain 不得自拼 Meka 账本路径；`api.test.ts` 断言 Meka 渠道
  可解析 `public + oidc-token` 详情、同一份响应在 Cindy 渠道仍被拒。
- `pnpm --filter desktop exec vitest run src/main/cindy-brain/__tests__/forge.connection.test.ts`
  —— FORGE_GUIDE（内嵌同一份 `plugin-network.md`）含 Meka 内部渠道基座与
  「Cindy 公共市场仍严格」的作者可见说明。
- `pnpm --filter desktop run typecheck`（编译面；协议包选项通过 workspace 直接消费）。

**实机验证**（语义验收步骤：同步后实机/端到端，不得用单测代替）
1. 真实 MCPRouter 绑定 + 组织账号：在 **Meka → 插件** 安装一个声明 `oidc-token` 的
   public 插件 → 列表可见、**点安装成功**（修前是「点安装失败」）→ 插件发起请求时
   Host 注入 `Authorization: Bearer <JWT>`，audience 为 `<orgSlug>:<pluginSlug>`。
2. 同一插件改用个人账号：不签发、不注入（不产生 Connection audience）。
3. 破坏 `owners/<owner>/plugin-market/meka-ledger.v1.json`（改成非法 JSON）后重试：
   仍不签发（日志 `meka-market-installation-invalid`），不得被当成「无记录」放行。
4. 在**普通 Cindy 插件页**安装同样声明 `oidc-token` 的 public 插件：详情解析仍被拒
   （`currentRelease.manifest 的 oidc-token 仅允许 organization scope`）。
5. 改掉账本记录的 `rawManifestSha256`（或替换已装 `ghost.json` 字节）后重试：不签发
   （日志 `meka-market-manifest-identity-mismatch`）；删掉两个摘要字段后重试：不签发
   （日志 `meka-market-manifest-identity-missing`），不得静默放行。
6. 将来恢复随包种子后：root 实例（`<id>` / `_root__<id>`）可借种子基座签发；同一 id 的
   组织 namespace 实例（`_ns/<org>/<id>`）**不得**借种子基座签发（日志走通用
   `market-installation-missing`）。当前种子集为空，本步无法在现网执行，仅作为恢复随包
   种子时的验收前置。
7. **已知边界复核**：`meka-ledger.v1.json` 与 `ledger.v1.json` 共用同目录
   `custom-ledger.v1.json` / `ns-ledger.v1.json`；用 Cindy 渠道的自定义市场记录
   （`git-market` / `local-market`）不得让同名 Meka 插件获得签发资格。
8. **Meka 开发安装基座（2026-11-18 新增）**：在 **Meka → 插件** 用「从目录加载（开发模式）」
   装入声明 `oidc-token` 的 `meka-submit` 源码目录（派生 id `_root__meka-dev-*`）→ 批准后
   让插件发起 Host 请求 → 注入 `Authorization: Bearer <JWT>`，audience 为
   `<orgSlug>:meka-submit`（**不是**物理 runtime id），日志
   `ghost Connection audience resolved` 带 `logicalIdSource: 'registry'`；设置/不设置
   `CINDY_MEKA_PSB_HOST` 都成立。
9. **开发安装基座的反向边界（2026-11-19 加固）**：把同一份 `.cindy` 通过**普通本地文件**
   导入、manifest id 手工改成 `_root__` 里那个 `meka-dev-*` 形状（或任意
   `meka-dev-<x>-<8位hex>`），在开发注册表没有对应记录时不得签发（日志
   `meka-dev-logical-id-unregistered` + `logicalIdSource: 'parsed'`）；删除
   `.meka-dev-plugins.json` 记录后重启也应拒绝而不是按结构放行。

**当前验证状态（2026-11-17，独立审查修正后重跑；2026-11-19 加固后补记）**
- 已实跑通过：上述四条定向 vitest 与 `pnpm --filter desktop run typecheck`（只做定向
  验证，未跑全量门禁）。实测：`delivery.test.ts` 36/36；桌面组
  （`connectionAudienceResolver.test.ts` + `src/main/plugin-market/__tests__/` +
  `forge.connection.test.ts`）27 个文件、893 passed / 5 skipped；`check:dev-docs` 与
  `check:test-hygiene` 通过。
- **2026-11-18 开发安装基座交付时实跑**：`connectionAudienceResolver.test.ts` +
  `mekaDevPlugins.test.ts` → 2 files / 75 tests passed；`pnpm --filter desktop run typecheck`
  PASS（main 6393 + renderer 4571 = 10485 files）；`check:test-hygiene` PASS（基线收紧到
  353 files）。当时文档「未验证 typecheck / hygiene」的写法不准确，已于 2026-11-19 修正。
- **2026-11-19 加固后实跑**：`connectionAudienceResolver.test.ts` → 51 tests passed
  （新增「只有 `meka-dev-*` 形状、注册表无记录 → `meka-dev-logical-id-unregistered`」用例；
  结构回退签发路径已删除）；同批 `mekaDevUpdateLifecycle.test.ts` → 4 tests passed。
- **未验证**：① 真实 MCPRouter Meka 市场安装 → JWT 注入的端到端实机（需真实绑定与组织
  账号）；② `mekaLedger.ts` 与 `mekaService()` 共用实例的写读联动没有直接单测（读侧
  fail-closed 语义复用 `PluginMarketLedger` 已有覆盖）；③ 随包种子分支当前是**空集**
  （仓内不随包分发种子，见 §8.10），只有将来重新随包分发种子后才可能生效；root
  namespace 门已由单测钉住，但实机不可复现；④ 共用 sidecar 的跨渠道写入联动没有直接
  单测（来源过滤只在 resolver 单测里以合成记录覆盖）；⑤ 真实 dev 实例上的开发安装 JWT
  注入实机步骤（上面「实机验证」第 8/9 条）与第 8/9 条的反向边界都尚未实跑，只有单测证据；
  ⑥ 全量 `pnpm test:unit`（由维护者统一跑）。

### WL-27.1 Meka 提交的 PSB 宿主只读入口（2026-12-01 登记；2026-12-02 补 dev 身份、固定路径与领钥端点隔离）

**保护的不变量**：只开放能力自报与单工单详情（含历史评审人）。必须是批准的物理实例、
当前拥有者且有在途模型调用或经用户点击验证的卡片；未知派发结果绝不直连补发。其余 PSB
能力和所有写入保留原插件授权。模型领钥不是插件能力；旧网络槽也不能请求它。

**本批补充（2026-12-02）**：逻辑身份以 Connection audience（`<orgSlug>:meka-submit`）为准，
Meka 开发渠道安装的物理 `pluginSlug`（`meka-dev-<pluginId>-<8hex>`）不得据以判否；宿主对实际
派发路径做固定 method／origin／pathname 断言。新宿主在插件逻辑页 `app-context` 信封声明
`mekaPsbPluginReads: 1`，插件仅在确认该字段不存在时直连，未知上下文／失败／超时一律不直连
重发。旧通用网络槽即使命中正式或联调 PSB 的主机批准，也在首跳及每一跳重定向拒绝模型领钥
端点 `/api/meka/sub2api/key`，阻断后不注入该跳凭证、不派发。

**代码锚点**：`apps/desktop/src/main/meka-psb/mekaPsbPluginAccess.ts`、
`apps/desktop/src/main/meka-psb/mekaPsbSupplyRoute.ts`（领钥端点判定）与
`apps/desktop/src/main/cindy-brain/networkSlot.ts`（首跳／重定向逐跳阻断）；契约见
[独立宿主接入契约](meka-psb-host-access.md)。

**自动化门禁**：Desktop `mekaPsbPluginAccess.test.ts`、`networkSlot.test.ts` 的领钥阻断与
`pipeDispatcher.test.ts` 的模型调用授权来源；插件仓 `meka-submit.host.test.ts` 的宿主能力
协商及 reviewer history 用例，均不出网。2026-12-02 实跑：`mekaPsbPluginAccess.test.ts`
**14 例**、`networkSlot.test.ts` **219 例**、`pipeDispatcher.test.ts` **86 例**通过；
`pnpm --filter desktop run typecheck`、`pnpm check:test-hygiene` 通过。领钥阻断用例覆盖首跳
与 307 重定向、主机尾点、路径大小写、`//` 与 `%2F` 变体、无法解码的畸形百分号编码（按
「无法判定即可能是领钥端点」fail-closed 拦截），全部 `MEKA_MODEL_SUPPLY_HOST_ONLY` 且不派发
第二跳。

**实机验证**：未执行；后续在联调部署用同组织 Meka 安装分别查能力和已登记工单，
并验证旧宿主兼容、拒绝不补发；不以模型供给或远程工作区验证代替本项。

### WL-28 Meka 随包默认插件清单（2026-11-20 登记）

**保护的不变量**
1. Meka 渠道的默认插件只由安装包内 `apps/desktop/resources/meka/default-plugins.json`
   决定（ghostId + 可选展示名），不读取服务端 `defaultInstall`；清单当前列
   `mcpr-project-manager` / `meka-submit` / `meka-unity` / `meka-p4` 四个 ghostId。
2. 清单条目先按 ghostId `resolve()` 出市场资源 id，再 `detail()`；账本/退订/detail
   都用资源 id，不能把 ghostId 当资源 id。用户显式卸载写下的 opt-out（资源 id 或
   ghostId）优先，清单不会把它装回。
3. 首装为 `exempt`；已装更新为 `automatic`，扩权更新停在待确认、不静默扩权；
   清单删除条目不会自动卸载已装插件。
4. 清单损坏/超限/非法 ghostId 或打包版缺清单时 fail-closed（一个都不装）并留 warn；
   dev 默认关闭，`CINDY_MEKA_BUNDLED_DEFAULTS=1` 才启用。
5. 该清单只负责“装哪些”，不承担包可信：包仍从 Meka 市场下载并走 release 摘要、
   manifest 与安装事务校验；不新增服务端接口。

**与上游的关系**：**刻意分歧（Meka 私有）**。上游默认集由服务端 `defaultInstall` 下发；
Meka 不继承该默认集，也不接管旧安装，改用随包清单。`applyDefaultInstalls:false`
与 `applyAutomaticUpgrades:false` 保持不变，清单安装在独立路径
（`applyBundledDefaultInstalls`）执行，不能顺带升级用户自行安装的其它 Meka 插件。

**代码锚点**
- `apps/desktop/src/main/plugin-market/mekaDefaultPlugins.ts`：只认 `ghostId` 字段，
  校验 schemaVersion / 上限 / 重复 / 非法字符；ENOENT 才是 `missing`，其它 errno 为
  `unreadable`。
- `apps/desktop/src/main/plugin-market/service.ts`：`isDefaultInstallEntry` 按
  `plugin.ghostId` 匹配 bundled 集合；`applyBundledDefaultInstalls` 先 resolve 再 detail，
  校验 `detail.id/ghostId` 与 summary 一致，装入走 `withMutation`，更新带
  `expectedInstalledApproval`，扩权更新用 `automatic` 并保留待确认。
- `apps/desktop/src/main/plugin-market/registerIpc.ts`：Meka service 固定
  `applyDefaultInstalls:false`、`applyAutomaticUpgrades:false`、
  `defaultInstallSource:'bundled'`、`bundledDefaultGhostIds`；清单为空时不发起 Meka 快照。
- `apps/desktop/resources/meka/default-plugins.json` 随 `resources/meka` 打包，Forge
  资源树按文件 SHA-256 校验。

**自动化门禁**：`vitest run src/main/plugin-market/__tests__/mekaDefaultPlugins.test.ts
src/main/plugin-market/__tests__/service.test.ts`（清单读取/校验、ghostId → 资源 id、
bundled 路径安装、服务端默认集不生效、资源 id 退订不装回）；`pnpm --filter desktop run typecheck`、
`pnpm check:test-hygiene`、`pnpm test:unit:related`。
**2026-11-20 实跑**：两个定向文件 **388 passed**；`check:test-hygiene` PASS（353 files）；
`typecheck` PASS（main 6399 + renderer 4571）；`test:unit:related` PASS
（`apps/desktop unit` 1699.9s，6 chunks）。

**实机验证**：全新 Meka 安装/登录后四个插件自动出现并启用；卸载 `meka-p4` 后重启/
回前台不会被装回；清单加一个插件后发新包，升级启动只补装该插件；断网启动不阻塞、
不误报失败。

**未验证**：真实 MCPRouter 目录中四个 ghostId 的 resolve 结果与资源 id 映射（单测用
合成资源 id 覆盖）；扩权更新停在待确认的用户可见提示；清单在真实打包产物中的存在性
（仅由 Forge 资源树一致性间接保证）。

### WL-29 MCPRouter 模型面不走 SSH-only 清单探针（2026-11-23 登记）

**保护的不变量**
1. `remoteHostId` 的 transport 分类在渲染层只有一个判据：`mcpr:<instanceId>`（含畸形 `mcpr:`、
   带空格的实例值）永远不是 SSH 执行主机；本地目标与 device-link 目标同样不是。
2. SSH-only 探针 `maker:remote-ssh:list-codex-models` 只接受真 SSH 主机。MCPRouter 的 Codex
   模型面就是本机目录（`xd` 默认仍走 gateway-key；组织 BYOK / 用户 API key 由 Host route
   materialization 下发，见 [远程 Codex 模型路由](remote-model-route.md)；
   `resolveRemoteCodexCredentialMode` 的 `gateway-key` 是无 route 时的 fallback），不得向远端
   读清单，也不得把本机目录当「读失败」。
3. 非 SSH 目标不得因为这条探针进入失败态：模型选择器不出现「无法读取远程设备上的模型」，
   草稿不剥掉本机目录里的 codex 型号、也不把首选项钉成 `providerId:'openai'`。
   **会话与草稿都一样**：目标没有远端 Codex 清单时（本地 / device-link / `mcpr:`），
   `mergeSshCodexCatalog` 不参与模型面 —— 否则空目录会把本机目录里所有 codex 型号整组剥掉
   （2026-11-23 用户反馈「MCPR 下 Codex 模型全不显示」即此）。
4. 主进程 `LIST_CODEX_MODELS` 的 transport 分类（第二道保险）保留：非 SSH 抛
   `INVALID_PARAMS`，失败归因是事实而不是「重连后重试」。

**代码锚点**
- `apps/desktop/src/renderer/lib/remoteCodexModelHost.ts`：品牌类型 `SshRemoteHostId`、
  `asSshRemoteHostId`、`resolveRemoteCodexModelHostId`、`resolveSshCodexCatalogHostId`。
  判据与主进程 `main/maker-host/remote-session-routing.ts` 的 `classifyRemoteSessionTransport`
  逐字一致（共用 `MCPR_REMOTE_HOST_PREFIX`）。
- `apps/desktop/src/renderer/hooks/useSshCodexProviders.ts`：参数为 `SshRemoteHostId`，发 IPC
  前再用同一判据复核；非 SSH 身份零次调用、不进入 `error`。
- 渲染层消费方：`components/chat/ErrorBanner.tsx`（SSH 专属的「同步 Codex 登录」用
  `asSshRemoteHostId(remoteHostId)` 取品牌 host；mcpr 不显示该按钮、保留 Retry）、
  `components/new-chat/ChatInput.tsx`（`resolveRemoteCodexModelHostId` 管探针、
  `resolveSshCodexCatalogHostId` 管「是否挂 SSH Codex 目录」；两者的门都不是裸
  `remoteHostId`）、`features/cc-agent/NewMakerDraftRoute.tsx`（`resolveSshCodexCatalogHostId`）、
  `features/cc-agent/sshSessionModelSelection.ts`。
- `apps/desktop/src/main/remote-ssh/index.ts`：`LIST_CODEX_MODELS` 先分类再读。

**自动化门禁**：`pnpm test:guard`（`remoteTransportProbeWiring.guard.test.ts` 静态锁定上述接线）、
unit tier 的 `errorBannerCodexXaiAuth.test.tsx`（mcpr 会话不出现「同步登录态」、真 SSH 仍保留）、
`remoteCodexModelHost.test.ts`（渲染层判据 × 主进程分类器输入矩阵）、
`sshCodexModels.test.tsx`（mcpr 身份零 IPC、不进入 error）与 `chatInputModelLoading.test.tsx`
（mcpr 会话不得给选择器挂 SSH Codex 目录 —— codex 型号不被剥掉的生产入口回归）、
`pnpm --filter desktop run typecheck`（品牌类型让裸 host 编译不过）、`pnpm check:test-hygiene`；
提交前统一跑 `pnpm test:unit:related`。
**2026-11-23 实跑**：`remoteCodexModelHost.test.ts` + `sshCodexModels.test.tsx` → 2 files /
32 tests passed；新 guard 文件 → 6 tests passed，并做过**变异验证**（把草稿判据改回
`!catalogDeviceId ? remoteHostId : null` 后该 guard 立刻变红，恢复后转绿）；
`chatInputModelLoading.test.tsx` 的 mcpr 用例先红后绿（改前选择器拿到
`{providers:[],status:'idle'}`，改后为 `undefined`）；受影响单测最终一轮 8 files / 526 tests
passed（`chatInputModelLoading` / `unifiedModelPanelRendering` / `newMakerDraft*` /
`remoteCodexCreation` 等；第一次修复后另加测的 `newMakerDraftRemoteHost` /
`newMakerDraftWorkspaceReset` / `newMakerDraftSubmission` / `offlineAgentModelPanel` 也已通过）；
`pnpm --filter desktop run typecheck` PASS（main 6411 + renderer 4574 文件）；
`pnpm check:test-hygiene` PASS（353 files）；`check:dev-docs` 11/11 PASS。
**同批另修两条存量门禁红（非本项代码引入）**：`pnpm test:runner` 的 WL-28 文档契约两条失败
（`origin/meka/main` 同样红：WL-28 缺「代码锚点」，其
`pnpm --filter desktop run typecheck` 命令在文档里被换行截断）已一并修掉，
避免任何提交都被 runner 阶段挡住。

**实机验证**：MCPRouter 已连接 → 新建任务草稿选「MCPR远程」+ 远程项目（claude 类型与 codex
类型实例各一次）→ 打开模型选择器：不出现「无法读取远程设备上的模型」，列表为本机 Cindy AI
目录、codex 型号与改动前一致；`main-<日期>.log` 不再出现 `maker:remote-ssh:list-codex-models`
的 `INVALID_PARAMS`；真 SSH 项目草稿照旧读到那台主机的 Codex 清单（回归）。

**与上游的关系**：**刻意分歧（Meka 私有修复）**。上游没有 MCPRouter 这条 transport，
`mcpr:` 分类、第二道保险、品牌类型与入口判据都在本仓；上游同步时按本项验收，不得被上游版本
覆盖成「任意 `remoteHostId` 都是 SSH 主机」。

**未验证**：① 本轮**未启动 GUI 实机**跑上述 MCPR 草稿步骤（只有单测、guard 接线契约与
typecheck 证据，打包后仍须按「实机验证」逐条确认）；② Pi 类型 MCPRouter 实例的草稿选择器
实机点击（同一判据覆盖，本轮未点）；③ 真 SSH 草稿的远端 Codex 清单读取（既有行为，本轮未做
实机回归）。

### WL-30 远程工作区（`psb:` 第三种远端 transport、PSB 鉴权与端点）（2026-11-25 登记；2026-11-26 联调后按最终行为重写）

**版本控制验收**（2026-12-02）：管理页版本控制按 PSB 仓库目录区分 P4、Git 根仓和子仓；批量确认
按仓列范围，P4 缺少可信内容证据时不写；Git 根仓和子仓无内容凭证时跳过，支持时仅处理确认的 HEAD
已跟踪普通文件；确认后同一状态的内容变化、凭证过期/重复使用或目标变化均不写，
不触发整仓清理；各仓区分受理、未受理、
受理未知和未发送。408 或无明确拒绝回执的网关错误须停发余仓，不把受理当成执行成功。
验证可见进入、重开和切可信工作区先显示仓库目录，只在新目录明确确认单仓能力时读当前仓；
单仓超时目录仍可切换；单槽下快速 A→B→C 只发送 A/C，回到仍在途的 A 不重发；隐藏后旧选择不发。
两面板同身份在旧目录过期前续期时，可接收跨旧有效期但仍在当前有效期内的同代详情；当前过期或仓不可用后旧详情失效。
旧服务只保留缓存目录，不发送详情，不全仓扫描，
不把缓存目录当已确认的变更。
P4 检查 ready 目录的 `p4OpenedOnly:true`，只在选中可用的 P4 仓时请求 `coverage=opened-only`，
拒收缺标记或能力失效前发出的旧回执；同目录 Git 的读取不受该位变化影响。检查 P4 空态显示「没有已打开的文件」、
非空或裁剪只描述已打开文件，不能作为还原清单。无该能力的目录对 P4 零详情 HTTP，保留标签与真实错误提示。
旧端、加载失败和干净状态不混淆、无自动占用或写入。运行 `psbClient.test.ts` 的 Meka workspace VCS
定向用例及 `MekaWorkspaceVcsPanel.test.tsx`；PSB 用 `remote-workspaces-vcs.test.ts` 验证合并与零写。
版控面板的离线用例覆盖标准描边按钮、带状态的可选文件树和方向键、同名文件身份、保鲜后焦点与选择保持、
单仓慢读不重叠、30/60/120 秒预算、失焦/恢复、失效只补读而不重写、未知回执后禁止写入。
操作结果走全局通知；自动读取不会弹确认。远程现代端在超时期间保留固定操作槽，本地只读不出现写按钮。
修订入口定向验证：变更列表首读不等待 HEAD；历史打开前零历史读取，下一页只读当前仓且拒绝串仓响应；
分离 HEAD、P4 已同步变更分别显示；切换确认包含精确的当前和目标版本。生产入口离线夹具验证缺目录能力或
Host 拒绝写入时零提交；先打开执行窗口再发切换，仅以原 ID 和已见序号观察安全阶段，关闭不终止、重开继续、
切换工作区不串结果；终止只发一次并等原终态，不能以受理代替成功。确认终态后仅补读仍在当前页的对应仓。
使用合成数据验证 360/760 宽度、Light/Dark 的请求切换、行内计数及分支执行窗口的受理日志和终态；
未对真实 PSB 执行切换。
受管批量界面验证使用注入的执行端口：同一执行窗口先于提交打开，关闭不停止、不后台读，重开继续同一 ID；
读取真实阶段和日志数据，终止只请求一次，按终态收口。无可信执行端口时实际 PSB 面板不显示旧更新或还原入口，
也不发旧写请求；不能把此离线用例当成服务端批量或终止联调。
验收真实动作需测试部署与专用工作区，见[传输契约 §4.1](psb-remote-session-transport.md#41-meka-仓库管理)。

**保护的不变量**
1. `psb:<sessionId>` 是第三种远端身份：分类顺序为 `psb` → `mcpr` → `ssh`，渲染层镜像判据把
   `psb:` 判为**非 SSH**；`psb:` 不得进入 SSH pool、SSH-only 探针、远端 Codex 清单探针与
   「同步 Codex 登录」按钮（模型面用本机目录，与 MCPR 同口径）。
2. 隧道帧契约与 MCPRouter `agent-tunnel` 逐字一致：`mode` 四选一且**必须显式写**、`bundleVersion`
   只在 `cc-mgr` / `codex-appserver` 上且取自 `CC_MGR_BUNDLE_VERSION`、exec 冻结 NDJSON 形状且
   `truncated` 当失败、关闭码 `4003` / `4004`（含 JSON `cause`）与握手 401/403/404/409/429 可归因；
   opt-in 的 `agent-tunnel.ready` 是**文本帧**，只做控制面、绝不进业务字节流，客户端必须在 URL
   显式带 `readyFrame=1`（默认不发，不声明会固定等满 5s / 1.2s 兜底）。PSB 只换地址与鉴权
   （`Authorization: Bearer`），不得另造帧格式。
3. 鉴权复用「Meka 提交」那条 Cindy Connection JWT（audience `<orgSlug>:meka-submit`，仅组织
   成员，不新增 audience），token 只在 main 内存、不落盘、不进渲染层 / IPC / 日志；401 只重签
   一次，403 `IDENTITY_NOT_LINKED` 不重签。
4. 端点只有一个开关：`CINDY_MEKA_PSB_HOST` 的启动期白名单解析（与 Meka 提交插件同一份），HTTP、
   两条 WebSocket 与网页跳转一起改道；不新增第二个开关，不做 `http` / `ws` 明文降级。出网与
   main 其它请求同一份代理语义：HTTP 走 `outboundFetch`，隧道经 `agentForUrl` 注入出站 agent
   （`ws` 自己不读系统代理，漏了会变成「列表能读、隧道连不上」）。
5. 隧道退休必须释放：创建点经 `remoteTransportRegistry` 登记，退休释放走
   `releaseRemoteTransport`；漏了会让远端把会话当成一直开着（MCPR 已发生过同类事故）。
6. 串流是**可交互观看**（2026-11-26 替换旧的「只读观看」）：订阅建立后默认允许键鼠 / 滚轮，
   全屏时独占键鼠（允许清单除外）；上行**只有** `{kind:'input'}`（不发 `open` / `close`，
   订阅 = WS 升级、退订 = 断开）。关面板 / 切页签 / 卸载必须**断开 WS**（断开即退订，否则观看
   名额不释放）；失焦 / 退出全屏 / 断连必须补发 release-all。**名额与浏览器页面共用，默认 4**
   （部署级 `PSB_STREAM_MAX_SUBSCRIBERS`），不是每会话上限 2。输入授权由 PSB 权限模型（0.1.172）
   判定，Cindy 不做客户端互斥。
7. 工作区级「远程工作区」页按**工作区**工作，不依赖当前任务的 PSB 会话生命周期；串流观看端走
   **工作区级服务接口**（PSB 0.1.172）：`POST /api/cindy/remote/workspaces/:id/stream/subscribe`
   返回的**桌面访问会话** id 用于起观看端，**不创建 Agent 会话**（Agent 会话只装用户任务）；绑定
   落本机记录（`desktopSessions`），重复「启动」先读状态复用、失效再重新订阅，读状态不订阅不建
   会话。旧 PSB 的过渡回退带 `purpose:'internal'`（列表不可见 / 不计数），灰度面收窄后删除。
   工程细节见工程 §11.3 / §11.7。

**工作区管理的共用入口（2026-12-02）**：已确认身份与工作目录的本地 Meka 任务和 PSB 任务都打开同一个
全局单例。本地不按目录猜项目，不把普通本地、MCPR/SSH 或其他设备任务当成本地 Meka。页头与导航固定，
本地概览只按明确的项目绑定查询 MCPRouter 实例，缺失不猜、不轮询、不新增 IPC；远程读写仍由 PSB 分支
负责。共用壳与本地模式在 `apps/desktop/src/renderer/features/remote-workspace/admin/`；
入口、落点与本地概览可用
`pnpm --filter desktop exec vitest run src/renderer/features/remote-workspace/admin/__tests__/RemoteWorkspaceAdminButton.test.tsx`
复现；真实实例、Light/Dark 实机待验证。

**本地审查接入（2026-12-02）**：本地任务进入「工作区管理 → 本地审查」后可按需搜索 Jira、读取 P4/Git
关联；只携带任务 ID 和查询所需参数，使用现有 PSB Connection 和端点配置，不新增客户端轮询或写操作。
Git 使用绑定实例预览；P4 仅在选中关联并点击预览时查询权威 shelf，区分工件与当前变更，始终不可应用或反向清理。
没有可信源时 P4 继续禁用，不回退到普通 CL。隐藏窗口后关闭搜索弹窗并取消在途读取。可用
`pnpm --filter desktop exec vitest run src/renderer/features/remote-workspace/admin/__tests__/remoteWorkspaceAdminEntry.test.tsx`
以离线桥接样例复现；未连接真实服务，未做 Light/Dark 实机目检。

**本地启动服务器（2026-12-02）**：本地概览与宿主共用项目绑定判定。只有唯一绑定、稳定 ID 可用且插件支持时，
用户才能显式走既有的服务器管理插件流程。多绑定即使只返回一个可用实例也不猜测；目标变化时不得写入，
执行中不并发发起，回执未确认时不自动重试。
主进程离线验证：
`pnpm --filter desktop exec vitest run src/main/remote-workspace/__tests__/mekaWorkspaceServerStart.test.ts`。
覆盖同名记录、无绑定、多绑定、绑定对象不可用、写前重新核对绑定、并发抑制、回执不明与启动后状态复核。
前端入口由 `remoteWorkspaceAdminEntry.test.tsx` 验证：仅本机 Meka 可见概览出现按钮并按当前任务与项目
读取，旧插件不支持时禁用，明确可用时可点击；隐藏窗口、其他页签及 PSB 分支不触发读，挂载不触发启动。
未安装本次开发插件，未连接真实服务，也未实机启动或检查亮暗模式。

**本地版本控制（2026-12-02）**：打开可见页签才读取，P4 限当前实际目录内已经打开的文件，
并可作预算受控的未打开改动只读预览，部分结果不报干净。MCPRouter 按当前项目唯一可用的稳定实例 ID，
先验根，再读其 HEAD 声明及 gitlink 得到有上限的子仓清单，不调用旧提交状态；
连接或绑定代次变更时清除 Git、不影响有效 P4。无检查、写入或轮询。
以 `mekaLocalWorkspaceVcs.test.ts` 和 `MekaLocalWorkspaceVcs.test.tsx` 验证目标隔离、不可用不冒充干净、
可见才发起读取且不显示写控件。旧版能力或失败必须保持不可用；真实 P4、MCPRouter 与实机亮暗未验证。

**转移待核对**：回执未知的主进程记录跨窗口/渲染重载，按 PSB 来源、桌面数据归属、组织成员身份、
工作区和原锁代次隔离，不落盘。刷新错误、旧快照、迟到或未明确归属的结果不解除；仅以明确回执或同源
新鲜读取的空闲/更新锁判定，原代次不再写。可复现：
`pnpm --filter desktop exec vitest run src/main/remote-workspace/__tests__/psbClient.test.ts src/renderer/features/remote-workspace/admin/__tests__/MekaWorkspaceTransfer.test.tsx`。

**选择窗口的占用展示（2026-12-02）**：本人和他人已占用的行都内联展示占用人和秒级经过时长。
时长消费列表已有的 `occupancy.occupiedAt`（Unix 毫秒），旧数据没有有效起点时只显示占用人。
有有效起点的选择窗口共用一个本地时钟，关闭或卸载后停止；无新增服务端读取、配置和协议字段。
既有锁、状态、可选性、草稿下拉不变；宽窗把工作区信息、占用人、计时与状态划成三块，窄窗按列表宽度将
人名与时长移到第二层，保留徽标和长名悬停全文。标题与底部不滚动，未占用行不显示占用字段。
侧栏标题的「工作区列表」与「新建任务」共用一个窗口，一次只打开一个模式。无本机任务或折叠时也可打开
只读列表；只有刷新和关闭，行不是可选控件，不执行占用、释放或创建。关闭后焦点回到列表图标。
新建模式保留原有键盘选项，时长作为可访问辅助说明，不进入选项名称；两种模式都不逐秒主动播报。

**代码锚点**
- 共享契约：`apps/desktop/src/shared/psb-remote-workspace.ts`（`psb:` 身份前缀与纯函数、PSB 路径、
  DTO 解析、IPC 通道、状态 / 锁 / 输入判据、`PSB_*` 失败码映射）与
  `apps/desktop/src/shared/psb-workspace-admin.ts`（工作区级上下文 / 管理页通道 / 过渡回退内部会话
  标题 / 输入事件校验）。
- main：`apps/desktop/src/main/remote-workspace/psbAuth.ts`（宿主直签 Connection JWT）、
  `psbEndpoint.ts`（正式 / 测试站点根）、`psbClient.ts`（HTTP 与错误映射）、`psbTunnel.ts`
  （agent-tunnel + 就绪帧 + 系统代理）、`streamViewer.ts`（串流观看端）、
  `workspaceLock.ts`（写操作前的占用闸门，TTL 缓存）、`sessionRebind.ts`（发送前透明重建）、
  `streamCapture.ts`（全屏捕获态的宿主快捷键抑制）、`adminService.ts` + `adminRuntime.ts`
  （工作区级管理页；观看端绑定走工作区级 `stream/subscribe` 的桌面访问会话，见工程 §11.3）、
  `index.ts`（服务单例）与 `push.ts`
  （推送）。
- transport 分类：`apps/desktop/src/main/maker-host/remote-session-routing.ts`（`'psb'` 分支与
  `isTunnelRemoteSessionTransport`）；渲染层镜像判据在
  `apps/desktop/src/renderer/lib/remoteCodexModelHost.ts`。
- 渲染层唯一入口：`apps/desktop/src/renderer/features/remote-workspace/bridge.ts`
  （`PsbRemoteBridge`）；侧栏分组在 `features/remote-workspace/sidebar/`，串流观看端与输入采集在
  `features/remote-workspace/stream/`，工作区级页面与输入 / 捕获 / 光标在
  `features/remote-workspace/admin/`，入口与页签落点守卫在
  `features/remote-workspace/admin/__tests__/remoteWorkspaceAdminPlacement.guard.test.ts`。
- 占用展示：`apps/desktop/src/renderer/features/remote-workspace/dialog/RemoteWorkspacePickerDialog.tsx`
  （窗口时钟）、同目录的 `PsbWorkspaceRow.tsx`（占用人、经过时长、窄窗保留项）；产品规则 §2.2。
- 只读列表入口：`apps/desktop/src/renderer/features/remote-workspace/sidebar/RemoteWorkspaceSection.tsx`
  （侧栏标题区与弹窗模式共用挂载点）；产品规则 §2.1。
- maker-host 接入层：`apps/desktop/src/main/maker-host/remote-tunnel-dispatch.ts`
  （transport → 字节流的唯一分派点，非隧道 transport 不回落 SSH）与
  `apps/desktop/src/main/maker-host/psb-agent-tunnel.ts`（三种 Harness 共用的唯一取 token 处）。
- 文案：i18n `remoteWorkspace` 命名空间（`SUPPORTED_LOCALES` 的全部语言）。

**自动化门禁**
- `pnpm --filter desktop run typecheck`。
- 定向 vitest：routing 分类矩阵、`remoteCodexModelHost.test.ts` 输入矩阵、
  `remoteTransportProbeWiring.guard.test.ts` 与 `psbRemoteIpcWiring.guard.test.ts` 接线守卫，
  `main/remote-workspace/__tests__/` 的客户端 / 端点 / 隧道 / 观看端 / 管理页 / 透明重建 /
  键鼠输入 / 光标用例，以及 `features/remote-workspace/**/__tests__/` 的页面、生命周期与输入用例。
- 占用展示单独复现：
  `pnpm --filter desktop exec vitest run --silent=true src/renderer/features/remote-workspace/dialog/__tests__/RemoteWorkspacePickerDialog.test.tsx`。
  断言不同起点的占用行秒级推进、旧数据回退、他人占用仍禁用、只发初始列表请求和卸载清除时钟。
  Windows 实测单文件进程外墙钟 5.65 秒（含包管理器启动，略超 5 秒预算），Vitest 运行 4.27 秒，
  测试体 1.06 秒；此前报告的 5.06 秒是含转换、收集、初始化的单文件 Vitest 总时长，不是测试体耗时。
- 只读入口复现：
  `pnpm --filter desktop exec vitest run src/renderer/features/remote-workspace/sidebar/__tests__/remoteWorkspaceSidebar.test.tsx src/renderer/features/remote-workspace/dialog/__tests__/RemoteWorkspacePickerDialog.test.tsx`。
  覆盖空分组折叠时仍可打开、新建入口保留、选项跨 tick 名称等价且时长仍更新，以及浏览时刷新查询、
  点击和 Enter 无占用或创建、无逐秒播报。
- 本项易漂移点的直接证据：系统代理 = **代码接线**（`psbTunnel.ts` 的 `agentForUrl` +
  `psb-agent-tunnel.ts` 注入 `createOutboundHttpAgent`；当前**没有**独立单测，登记为验证缺口）；
  可交互上行只有 `input` = `streamViewer.test.ts`；名额 / `subscriberId` = `streamViewer.test.ts` +
  产品 §8.2；真机结论 = 产品 §8.2 / 工程契约 §10–§12。
- `pnpm test:guard`；提交前一次性跑 `pnpm test:unit:related`。
- `pnpm check:dev-docs`（纯文档改动口径）。
- 白名单结构契约：`pnpm test:runner` 的 `meka-whitelist-contract.test.mjs` 校验本项四项必填字段、
  编号与文档内命令真实存在。
- 本条只登记可复现的测试入口与命令，**不代写 PASS**：代码侧门禁结果由实现任务在交付中实跑回填；
  单测文件本身是仓库内可复核证据，单文件复现命令见工程契约 §8。

**实机验证**
1. **测试部署**（`CINDY_MEKA_PSB_HOST=mekabot-test.meka.pawdy.fun` + 重启）：**已执行**（2026-11-25 夜
   至 11-26 多轮）——工作区列表 / 占用与释放 → 建会话（与网页的逐项双向验收见产品 §8.2 未验证项）→ `mode=exec`（`pwd`
   落在工作区目录）→ pi / cc-mgr / codex-appserver 各完成真实回合 → 串流首帧与解码 → 4004 归因 →
   终态透明重建 → 可交互输入 / 全屏捕获 / 极简全屏 + HUD / 停止清屏 / 「在网页打开」/ 工作区级页面。
   结论与边界见产品规则 §8.2、工程契约 §10–§12；不入库的截图与联调流水不作为引用锚点。
2. **正式部署**：只读链路（列表 / 占用 / 建会话）+ 一次隧道握手**未复测**；与测试部署同一份代码，
   差异只在 `CINDY_MEKA_PSB_HOST` 是否设置。登记为「未验证 + 原因」。
3. 状态：测试部署真机通过（下列未验证项除外）；正式部署未执行。

**与上游的关系**：刻意新增（Meka 私有）。上游没有 PSB 这条 transport，`psb:` 分类、PSB 客户端、
IPC 面、串流观看端与工作区页都在本仓；上游同步时按本项验收，不得被上游版本覆盖成「任意
`remoteHostId` 都是 SSH 主机」，也不得把 PSB 客户端退化成 MCPR 的别名。

**未验证**：
1. **串流改工作区级订阅后的真机复验（P0 已适配，待真机）**：启动串流后 PSB 会话列表只有用户任务
   （无「Cindy 观看端」行、`sessionCount` 不增加）；重启后仍能读状态并复用同一条桌面访问会话；
   `409 NO_RUNNING_SESSION` 可行动文案；旧 PSB 回退路径 `purpose:'internal'` 列表不可见。实现与
   单测见工程 §11.3 / §11.6 / §11.7。
2. **宿主光标形状同步**（`stream.cursor`）：文本区 I-beam / 窗口边缘 resize / 忙碌 loading 的
   **形态**变化（外观保持宿主本机主题：CSS 关键字映射，不用远端位图）、移出画面恢复宿主默认、
   HUD / 按钮不受远端形状影响、全屏内只在画面区域生效——均未真机复验（需要 running 桌面会话，
   双方已安排取证；单测已覆盖映射表 / 未知→default / 非法→null / 只在画面区域 / 停止与 closed 恢复）。
3. **「进入页面不自动启动 / 离开自动停止」新口径**：旧「进页自动出画面 / 切回自动重订」真机结论
   已作废，新口径的真机复验未完成（判据已有单测）。
4. **多观看者输入（PSB 0.1.172 权限模型）**：未构造多观看者真机场景；协商 `errors=frame` 的
   `stream.control` 拒绝帧未实测、Cindy 未启用该协商。
5. **Windows 远端 `SendInput`**：PSB 未做生产验证；**慢订阅者（收帧后 4004）**：弱网 / 积压场景
   未构造，归因只有单测。
6. **正式部署**：只读链路未复测（见「实机验证」第 2 条）。
7. **新「远程工作区」页的完整目检**：Light / Dark 颜色用模拟媒体切换验证过，但窄窗口 / 全屏 /
   真实鼠标走查（占用失败、详情浮层、页头截断）与终态轻提示的 Dark 目检未完成；
   F5/F11/F12 与开发者工具组合放行、退出全屏后宿主快捷键恢复只在 accelerator 用例里部分覆盖。
8. **既有能力边界**：分离侧栏窗口不暴露 `psbRemote` 桥、无「请求关键帧」通道（工程契约 §9.6）。
9. **系统代理接线无独立单测**：`psbTunnel` 的 `agentForUrl` 只靠代码接线与 `outboundFetch.test.ts`
   对 `createOutboundHttpAgent` 的覆盖，PSB 隧道侧没有专属用例；修改代理语义时补一条。
10. **PSB codex 真机回合（2026-11-26 审查修复**后**）未验证**：本轮改了 codex 的
    `readyFrame=1`、`remoteHostOwnsCwd` 下的 cwd / `runtimeWorkspaceRoots` / permission profile /
    `sandboxPolicy.writableRoots` 收口，以及 `psb:<sessionId>` 控制隧道释放——这些直接改变远端
    app-server 的启动参数与隧道生命周期。**只有单测与 typecheck**（`packages/maker-core` 的 PSB
    用例、`psbTunnelWiring.test.ts`、`mcprCodexCapability.test.ts`、`remote-session-routing.test.ts`），
    **没有**在修复后的代码上重跑 PSB codex 真机回合；此前 11-26 上午的真机结论属于修复前代码。
    原因：本轮开发实例被其它联调占用、未重启应用。影响：不得把「修复后的 codex 远端回合」写成
    已验证；下一次测试部署重启后优先复测（`thread/start` / `turn/start` 下行参数、首帧时间、
    停止后控制隧道消失）。

**选择窗口亮暗模式**：Windows 隔离 Electron 用同一生产弹窗与合成数据做单页预览，创建/浏览 ×
760×670 / 360×480 × Light/Dark 共 8 个变体通过。已目检三块布局、秒钟/徽标对齐、窄窗换行与
长名截断，未发现横向溢出；未启动或重启日常 Desktop、未连接真实 PSB，也未验证系统读屏。
复验可用 `ui:check` 的临时入口，模拟状态读口与列表读口，包含空闲、我占用、他人占用、长邮箱及
无起点的旧记录。不判定真实连接，也不代替焦点和时间语义的定向测试。

### WL-34 PSB 远程 Meka Codex 准入（瞬时／永久分档，2026-12-02 登记）

**保护的不变量**：内置 Cindy Meka 托管来源在 PSB 远程工作区（`psb:` transport）里的 Codex
会话，由 Host 在启动任务、切模型与运行期应用选择时统一准入并最终裁决，渲染层没有第二套
矩阵。只复用既有 IPC 码，不新增 Meka 专用码：`REMOTE_PROVIDER_UPDATING` 表示**瞬时／可重试**
（无供给服务或当前有效租约、租约已 abort／重领中、供给快照非 `ready`、PSB 会话状态读取失败／
超时／store 未装配、准入或写前校验期间目录里的 Meka 来源消失）；`REMOTE_PROVIDER_UNSUPPORTED`
表示**永久**（非 `psb:` transport、device-link invoke 来源、非本人创建或非本人当前占用、
工作区不可写、型号或档位不在当前供给目录、PSB 会话需重绑的终态、loopback／localhost／
非 HTTPS）。`providerId` 先 `trim` 归一化；`session.status === null` 按未知放行，只拒
`psbSessionNeedsRebind` 为真的终态，真失效由建隧道时 `[PSB_SESSION_STOPPED]` fail closed。
Key 与 endpoint 只留在 Host 主进程内存的 route material（用于构造 bridge 的 header／env），
不进 handle、routeKey、错误信息、IPC、目录或 `vendorOptions`：handle 只含 `routeKey`、
`credentialMode` 与 `mekaExactModel`；Meka `routeKey` 固定含 session／remoteHost／model／
lease revision（不含 Key），换模型必须重建远端任务（`[REMOTE_MODEL_SWITCH_ROUTE_CHANGE]`）。
写前 `assertWrite` 校验型号与档位：非法档位**拒绝该回合**（fail-closed），租约 abort 后拒绝
继续写；Key 只走 bridge 的受保护环境变量，不进 `extraArgs`、日志、IPC 或 PSB 存储。不新增
PSB 接口、代理或隧道帧。

**代码锚点**：`apps/desktop/src/main/maker-host/remote-codex-route.ts`（Meka 准入与
`assertWrite`）、`apps/desktop/src/shared/remoteCodexAvailability.ts`（来源可表达性唯一纯
函数）、`packages/maker-core/src/interfaces/remote-codex-route.ts`（opaque handle，不含 Key）、
`apps/desktop/src/main/maker-host/mcpr-codex-capability.ts`（`buildTunnelRemoteCodexBridgeHeader`）。
分档细则见 [远程 Codex 模型路由](remote-model-route.md) §3.3 / §7.2。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-host/__tests__/remoteCodexRoute.test.ts src/main/maker-host/__tests__/codexProxyHost.test.ts`。
2026-12-02 实跑：`remoteCodexRoute.test.ts` **36 例**（含本批加固新增的 loopback 双尾点拒绝
1 例；成功路径 handle 只含 `routeKey`／`credentialMode`／`mekaExactModel` 且秘密只在 Host
material、`readRemoteCodexRouteMaterial` 校验远端身份与 credential mode、`assertWrite` 跨型号
拒绝与租约 abort、瞬时与永久各一组准入分档用例；档位拒绝暂无直接用例，见 §7.2）、
`codexProxyHost.test.ts` **388 例**通过；
`pnpm --filter desktop run typecheck`、`pnpm check:test-hygiene` 通过。

**实机验证**：**未执行**。需在更新后的 Desktop 上由持有效 PSB 身份的账号走完「本人占用的
PSB 工作区 → Codex → Cindy Meka 型号 → 发送」，确认真实 Connection JWT 下隧道建立且首轮
推理 2xx。在此之前只登记合成用例与类型检查结论；不得用本机 Meka Responses 代理或 MCPRouter
路由的验证替代本项。

**与上游的关系**：刻意新增（Meka 私有）。上游没有 PSB transport 与 Meka 托管来源；上游同步
时按本项验收，不得退回「任意 `remoteHostId` 都走网关／SSH 探针」，也不得让非本人占用放行。

### WL-35 PSB 远程 Meka 会话只接受本机用户输入（2026-12-02 登记；同日补入队前置拒绝）

**保护的不变量**：内置 Cindy Meka 托管来源 + PSB 远程工作区（`psb:`）+ codex 的会话，只接受
**本机用户在这台 Desktop 上发起的输入**。直接发送、入队（`maker:input:enqueue`）、队列投递
（drain）与插话（steer）走**同一主进程判据**：命中共享任务来源（`sharedTaskAuthor`，含持久化
消息上的来源）、device-link 客户端或 device-link 调用上下文（`isDeviceLinkInvoke()`；共享任务
访客同走 device-link invoke）时返回 `PERMISSION_DENIED`，不投递、不产生副作用；不存在「发送
被拦、换成排队／插话即可绕过」的旁路。入队门禁放在读到会话行之后、**附件物化与写队列之前**：
命中即就地拒绝，避免 drain 才拒并按队首恢复成失败项后阻塞其后本机消息；判据直接复用发送前
刚读到的会话行（`sessionRoute`）与 wire `createOpts`，不再多读一次 DB。队列 drain 转发来源
标识后经发送入口，插话在 `assertInputAllowed` 调用同一个判据函数。判定在主进程受理输入时
完成，不依赖界面置灰；会话 meta 读取失败按「无法确认」放行（send 仍可用本批已持有的 createOpts
兜底命中），不让一次 DB 抖动把普通 device-link／共享 send 变成硬失败。**不改变其它路径**：
其它 PSB 会话（非 Meka 托管来源）、普通本地任务与其它远端任务的既有输入路径不变。

**已知边界**：本修只挡新入队。崩溃恢复或升级前已在持久化快照里的同类条目仍按 drain 时序拒绝
（沿用既有队首失败恢复），清理这些旧条目不在本修范围。

**代码锚点**：`apps/desktop/src/main/maker-ipc/register.ts` 的
`assertMekaManagedPsbOwnerInput`（`maker:send` 包装、`maker:input:enqueue` handler 与 steer 的
`assertInputAllowed` 共用；enqueue 的调用点在附件物化与 `agent-input-coordinator` 写队列之前），
队列来源透传在 `apps/desktop/src/main/maker-ipc/agent-input-coordinator.ts`。产品口径见
[远程工作区](../product-rules/psb-remote-workspace-sessions.md) §3.1。

**自动化门禁**：`pnpm --filter desktop exec vitest run src/main/maker-ipc/__tests__/agent-input-coordinator.test.ts`。
2026-12-02 实跑：**763 例**通过（含 send 对 device-link／共享来源拒绝、steer 对 device-link
拒绝、入队前置拒绝——命中时队列无新增且不物化附件、判据位置先于附件物化／写队列／调度续跑，
本机用户输入与普通非 Meka 任务放行、DB 读失败不升级为硬失败）；`pnpm --filter desktop run typecheck` 通过。

**实机验证**：**未执行**。需真实 PSB 会话 + device-link 控制端（手机／另一台电脑）与共享任务
访客：向该会话直接发送、入队与插话均被拒且会话无新输入、队列无新增条目，本机用户输入正常；
同时在非 Meka 的 PSB 会话上回归 device-link／共享输入仍可用。合成用例不能替代该实机步骤。

**与上游的关系**：刻意新增（Meka 私有安全边界）。上游没有 PSB transport 与 Meka 托管来源；
上游同步时按本项验收，不得让远端／共享输入重新可达，也不得把该守卫扩大到其它 PSB 会话。
