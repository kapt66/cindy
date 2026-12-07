# Meka 提交流程卡两态化：2026-12-01 设计证据

日期：2026-12-01 起（含 2026-12-02 迭代七补充）。平台：Desktop / Windows（`ui:check` 单页
夹具，Electron 引擎）。
采集基线：`704b511e2c`（工作区 dirty，包含本批未提交改动）。证据只覆盖 renderer 与净化后
HTML 画布；main 校验、审批、持久化与真实插件不在本页证据内（**例外**：文末「迭代五补充」
记录了一次真实 dev 会话 E2E 与真实批次批准/执行器结果，其边界在该节单列）。
规则依据：[Meka 提交流程卡](../dev-rules/meka-submit-flow-card.md)、
[Meka 提交卡位](../design-rules/meka-submit-composer-card.md)与 [Cindy 设计规范](../design-rules/DESIGN.md)。
本次采用的两级证据见[证据等级与命令](#证据等级与命令)。

## 本次改了什么

本机 Meka 提交卡从「输入框上方 HTML 卡位 + 静态历史回执」改为宿主权威两态流程卡：

- `user`：`min(48dvh, 440px)` 展开卡（窗口高度 < 400px 时 `calc(100dvh - 96px)`），
  `header → body → footer` 三段，body 是唯一滚动区，footer 最多直出 4 个动作 + 更多菜单
  （迭代五起改为 6，见文末）；
- `agent`：44px 不可操作状态行，无 body / footer / 可聚焦元素；
- `receipt`：`clamp(200px, 45dvh, 420px)` 的历史静态回执，卡位消失；
- `suspended`：工具结束但流程未收口时的墓碑，只显示暂停文案，没有动作；
- 正文两型：净化 HTML（插件正文里的旧 `data-ghost-action`/`data-ghost-prompt` 被宿主隐藏）
  与宿主原生文件清单（`body.kind:'scope'`，复用旧选择器 body 逻辑）。
- 视觉全部复用语义 token 与标准 Button / Input / Spinner / DropdownMenu，没有新增 Token、
  主题或颜色值。

## 证据等级与命令

本批属于**有意可见变化**，按当时的设计治理要求记录 Level 1 静态守卫与 Level 2 真实运行截图。
本次交付的分工与边界：

- Level 1（静态守卫）：本批未新增 Token 或硬编码颜色；`pnpm check:design-colors` 由集成
  批次统一跑，本页不声称已跑。
- Level 2（视觉真相）：用 `ui:check` 的**真实 Electron 渲染**跑单页夹具。它挂载真实
  `MekaSubmitComposerCard / MekaSubmitFlowCard / MekaSubmitScopeBody / MekaFlowCardShell`、
  真实净化 HTML iframe 与真实 ChatInput；插件载荷、`getMekaSubmitScope` 与
  `dispatchCardAction` 是夹具模拟，**不是**真实 Desktop 会话或真实插件。

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock `
  --case 'flow-user-html,flow-user-scope,flow-agent,flow-suspended,flow-receipt' `
  --theme all --viewport '360x360,390x480,900x720' --engine electron
```

等价根脚本：`pnpm ui:check --page meka-submit-dock --case '…' --theme all --viewport '…' --engine electron`。

矩阵：5 个 case × 3 个视口 × Light/Dark = **30 个变体，30/30 passed**；locale 固定 `zh-CN`，
单个变体耗时约 1.4–3.2s（整轮约 107s，含 Electron 启动 59s）。另有一轮
`default / meka-small-flat / legacy / flow-user-scope`（24/24）与 `flow-user-scope` 单 case
复跑（6/6），用于确认旧卡与原生清单没有回归。

## 截图与产物路径（不入仓）

`artifacts/` 已被 `.gitignore` 覆盖（第 223 行），以下栅格证据按治理 §6 不入 Git 历史；
它们在本次工作区的本机路径为：

- 五 case 全矩阵：`artifacts/ui-check/meka-submit-dock-IW4ygJ/`
  - `overview.png`…`overview-5.png`（总览拼图，Light/Dark × 三视口）
  - `meka-submit-dock.<case>.<theme>.zh-CN.<viewport>/{initial,<case>,final}.png`
- 旧卡 + 清单回归：`artifacts/ui-check/meka-submit-dock-GHnija/`
- 清单复跑：`artifacts/ui-check/meka-submit-dock-N7cbum/`
- 运行摘要（含 status / commit / dirty / 失败列表）：上述目录的 `summary.json`。

本次没有把截图上传为 PR 附件；如需要设计师/用户目检，按治理 §6 的图片上传说明在 PR 评论框
拖拽，并把评论链接回写本页。**本页不构成设计师批准**（AI 不得用自己产出的截图自我批准）。

## 夹具实际断言（用户可见结果）

- `flow-user-html`：user 卡高度等于契约值（含 360×360 的矮窗分支）、卡不溢出视口、宽为
  composer 宽度而非窄 chip、header 有宿主步骤文案与插件 stage/status、busy 指示存在；
  footer 恰为四个直出动作 + 「更多操作」（迭代五起上限改为 6，见文末）；body 是唯一滚动区，
  滚到底时 header/footer 不移动；
  正文里的插件按钮 `display:none`；点击更多菜单里的动作只派发一次预期 actionId，草稿保留。
- `flow-user-scope`：没有旧 chooser 的页头与「使用原卡片」第四行；footer 四个动作直出
  （迭代五复核仍为 4）；
  0 选中时「继续」禁用；空格勾选一行后启用；点击一次经 `batchAction` 派发一条
  `{scopeToken,selection:'100',intent:'continue'}` JSON，草稿保留。
- `flow-agent` / `flow-suspended`：44px、无 body/footer、0 个可聚焦元素；agent 显示 busy，
  墓碑显示暂停文案且不转圈；卡位在 composer 上方。
- `flow-receipt`：回执高度等于 `clamp(200px,45dvh,420px)`、无 footer、无按钮、可滚动、
  输入框上方卡位消失、草稿保留。

## 未验证与缺口

- **真实 Desktop 会话**：真实插件、真实 main 校验/动作门禁/批次批准/执行器、跨重启持久化、
  历史滚动位置与真实提交——**未跑**；fixture 的 scope/action 桥是 mock。
- **11 种语言目检**：flow 用例只跑 `zh-CN`；17 个 `mekaSubmitFlow.*` key 已在 12 locale
  齐全，但没有逐语言窄窗目检。
- **macOS / Linux**：本页只采 Windows。
- **手机 / IM / 远端观看端**：本版不渲染 flow footer，未做视觉验证。
- **双模式目检**：Light/Dark 由自动截图覆盖，但没有设计/用户的人工目检结论；按
  `DESIGN.md` 双模式交付门槛，这一项仍待人工验收。
- 已知 wiring 缺口（PSB 结算后点击不覆盖新流程、index flow-scope owner 接线未实机验证）
  与完整未验证清单见 [Meka 提交流程卡](../dev-rules/meka-submit-flow-card.md) §9。
- 本页记录的矩阵是 2026-12-01 的当日快照；后续改动重跑后需更新 commit 与计数。

## 迭代二补充：第一屏 choices 与固定输入槽（2026-12-01）

第一屏候选从 footer 候选按钮改为宿主原生 `body.kind='choices'`，`prompt` 改为按需出现的
固定输入槽（footer 按钮行上方，不再替换 footer）。新增三个单页用例：

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock `
  --case 'ticket-choices,reviewers-choices,prompt-input' `
  --theme all --viewport '360x360,390x480,900x720' --engine electron
```

矩阵：3 case × 3 视口 × Light/Dark = **18 个变体，18/18 passed**（zh-CN）。产物：
`artifacts/ui-check/meka-submit-dock-hwKXnj/`（`overview.png`…`overview-3.png`，单变体目录
`meka-submit-dock.<case>.<theme>.zh-CN.<viewport>/{initial,<case>,final}.png`）；同一批次
`flow-*` 五 case 回归 **30/30**，产物 `artifacts/ui-check/meka-submit-dock-cJAQUn/`；
commit `704b511e2c`、工作区 dirty、Electron 引擎。另有 `prompt-input` 6/6 与
`reviewers-choices` 6/6 的当次单项复跑（`meka-submit-dock-vgzKzh` / `-xau9Xz`）。

夹具实际断言（用户可见结果）：

- `ticket-choices`（single）：高度仍是 user 态契约值；body 是宿主原生行而非 iframe；
  Agent 解读在候选列表上方；候选行可点且只派发该行 `actionId`；footer 与 body 滚动互不
  推动；草稿保留。
- `reviewers-choices`（multi）：原生复选框与初始勾选；footer 显示已选数；0 选中时确认
  禁用；勾选过程不派发；确认只派发一次且 `prompt` 为按 options 顺序的
  `{selected:[...]}`；草稿保留。
- `prompt-input`：输入槽只在点击 prompt 动作后出现，位于按钮行上方；按钮行仍保留但动作
  禁用；Esc 关闭且不派发；Enter 以 trim 文本作为 `prompt` 派发并关闭输入槽；卡片高度
  不因输入槽变化。

未验证（补充）：真实 main 校验/动作门禁与真实插件 dispatch 仍不在单页证据内；choices
长 label/detail 在 ja/ko/de 的截断、multi 勾选与真实评审人落盘、`/kv` 64KB 修复后的真实
Host 行为均**未实机验证**。本补充不构成设计师/用户目检批准。

## 迭代三补充：footer 固定位、scope 相对路径与建议默认勾选（2026-12-01）

同一单页夹具（真实 `MekaSubmitFlowCard / MekaSubmitChoicesBody / MekaSubmitScopeBody` +
真实净化 HTML 画布，插件载荷与 action 桥为 fixture 模拟）扩到 8 个 case：

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock `
  --case 'flow-user-html,flow-user-scope,flow-agent,flow-suspended,flow-receipt,ticket-choices,reviewers-choices,prompt-input' `
  --theme all --viewport '360x360,390x480,900x720' --engine electron
```

矩阵：8 case × 3 视口 × Light/Dark = **48 个变体，48/48 passed**（zh-CN）。产物：
`artifacts/ui-check/meka-submit-dock-BfzyxT/`（`overview.png`…`overview-8.png`，单变体目录
`meka-submit-dock.<case>.<theme>.zh-CN.<viewport>/{initial,<case>,final}.png`）；commit
`704b511e2c`、工作区 dirty、Electron 引擎。矩阵内含旧的 5 个 flow case 与 3 个
choices/prompt case，是迭代二 18/18 + 30/30 的合并回归。

本轮新增/变化的可见断言：

- footer 固定位：`flow-user-html` 的按钮顺序为「暂不提交 / 保存选择 / 让 Agent 给建议 /
  上一步 / 继续 / 更多操作」；`flow-user-scope` 为「取消提交 / 跳过此仓库 / 返回 / 继续」，
  cancel 永远最左；溢出动作在「更多操作」菜单内仍可派发。
- scope 扁平行显示 `Source/Preview.uasset` 这类工作区相对路径，行 title / 无障碍名仍是完整
  仓内路径；文件夹树不变。
- 建议文件默认勾选：「继续」初始可用；手动取消建议文件后「继续」按本地选择变灰，再勾选
  其它文件后恢复；提交的批 JSON `selection` 与当前本地勾选一致。
- single choices：点行只高亮（`aria-pressed=true`）不派发；确认按钮在零选中时禁用；候选
  唯一或 `selected:true` 时默认选中。
- prompt 输入槽：打开时其余 footer 动作禁用、Esc 不派发、Enter 以 trim 文本派发。

未验证（补充）：Agent 建议预选（`analysis.hints`）不在单页夹具内，只有插件单测；真实
main 校验/审批、真实插件、真实会话与人工目检仍未覆盖。本补充不构成设计师/用户目检批准。

## 迭代五补充：真机 E2E 跑通 + footer 直出上限 6（2026-12-01）

### 真机 E2E（真实链路，超出 Level 2 夹具；口径按交付审查修正）

- **P4 写入成功过一次，但发生在 P0 修复前**：dev Desktop 的真实会话（session `ef977d8e`）
  走完 `ticket → scope → reviewers → confirm → 原生确认 → executor`，P4 新建 CL
  **6531353**（只包含 `Assets/Editor/SkillEditor/Skill/Editor/Audio/AudioGroupItem.cs`，
  default 从 10 降到 9，其它 9 个未动）、P4 Code Review **#6531354**
  （https://p4swarm.xindong.com/reviews/6531354，评审人周文康）、工单追踪已登记。
- **P0 修复后（多步验证）**：在 dev 实例重跑 `ticket → scope(仓1) → scope(仓2) →
  reviewers → confirm`，确认卡正常出现（截图 `artifacts/meka-submit-e2e/p0-confirm-card.png`）；
  **未点最终提交**，随后点「暂不提交」退出。
- **口径限制（避免误读）**：修复前那次 P4 写入不能当作 P0 修复后的验证；修复后只验证到
  确认卡出现，**完整 submit-through-native 未在 P0 修复后重跑**（避免重复 P4 写入），需在
  可接受重复写入的环境补验。Git 批次、多仓库/多评审人、失败回滚与正式打包安装来源同样
  未复验。dev 宿主（`app.isPackaged === false`）不校验 Meka 提交批次安装来源；正式包仍走
  市场身份/来源校验（见流程卡契约 §6）。

### P0/P1 修复的单测与证据

- **P0**：`cardService` 新 `cardSeq` 卡片不再继承上一世代 `lastAction`（否则第二步起
  `prepare` 被误判 stale，多步流程会死）；host 用例「keeps the next user generation
  actionable after recording the previous click」锁定。
- **P1-1**：`mekaSubmitApproval` 的 P4/Git 执行参数加 allowlist，未知键拒绝；`message`
  纳入批准弹窗展示。`ghostExecutorSlot.test.ts` 新增「rejects executor args that the
  confirmation plan does not display」「shows the commit message in the plan it will execute」。
- **P1-2**：`DIRECT_RIGHT_LIMIT` 死常量已删，实际契约是「取消单独最左 + 右侧按 role 排序
  直出最多 6 个（整行最多 7 个）」；renderer 用例「keeps six right-side role actions direct
  next to cancel」锁定。
- **P1-3**：评审人 >3 位时插件在卡面 note 提示「最多 3 位…请取消多余勾选」并停在评审人
  步骤，不再静默截断（Host 不新增 max 契约）。
- 数字（迭代五/六时点）：插件 **313 测试**、`main.js` **864,217B / SHA-256 `7130522A…12F094E`**；
  Host flow-card **17 例** + ghostExecutorSlot **15 例**；Renderer flow-card **18 例**。
  迭代七的最新产物见下一节。

### 中断与恢复实测

- Agent 回复期间点停止 → 输入队列进入暂停；点「继续发送」后，新流程卡片正常出现。
- 卡片等待用户期间重启 Desktop，重新发起流程正常（未出现幽灵卡/残留动作）。
- 插件 KV 清理后，旧的 12 个 active run 降到 2 个，新提交可正常写入（不再 64KB 拒绝）。

### footer 直出规则（迭代五修正）

`DIRECT_ACTION_LIMIT` 4 → **6**（死常量 `DIRECT_RIGHT_LIMIT` 已删）；取消单独占最左，
右侧按 `role` 排序后**不再每个 role 只留一个**，功能按钮可以多个直出，整行最多 **1 + 6 = 7**
个按钮；`cancel` 仍最左红色；右侧顺序 `secondary → advice → back → primary`；`primary`
始终直出（超出时替换第 6 个按钮）。声明式文案统一：`cancel`=「暂不提交」、
`back`=「上一步」、`primary`=「确定」；确认单不再显示「确认并提交 N 个文件」。

重跑 `flow-user-html,flow-user-scope,ticket-choices`（900×720、Light/Dark、zh-CN）：

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock `
  --case 'flow-user-html,flow-user-scope,ticket-choices' `
  --theme all --viewport '900x720' --engine electron
```

矩阵 **6/6 passed**，产物 `artifacts/ui-check/meka-submit-dock-B8NmzV/`（commit
`704b511e2c` dirty、Electron）。断言：`flow-user-html` footer 为
`暂不提交 / 保存选择 / 复制链接 / 请 Agent 给建议 / 上一步 / 确定`（6 个按钮 = 取消 +
5 个右侧，多个 secondary 直出、primary 最右）；`flow-user-scope` 为
`暂不提交 / 跳过此仓库 / 上一步 / 确定`，相对路径、建议默认勾选、零选中「确定」禁用；
`ticket-choices` 点行只高亮、footer「确定」零选中禁用、选中后派发候选 `actionId`。

未验证（补充）：本轮只是 900×720 的 3 个 case 复跑，360×360/390×480 的完整矩阵仍是迭代三
`BfzyxT` 的 48/48；真实会话里的 footer 溢出、Agent 建议预选、正式包来源校验与人工目检
仍未覆盖。本补充不构成设计师/用户目检批准。

## 迭代七补充：富文本确认/回执卡、仓库单位/跳过、内容自适应高度（2026-12-02）

- **视觉重做**：确认卡改为「提交确认 hero（Jira 单 + 仓库/文件/评审 chips）→ 每个仓库一张
  repo 卡片（目标/去向/状态/已选文件预览）→ 提交信息 → 评审与追踪 → Agent 解读」；回执/
  失败/取消改为结果 hero（success/warning/danger）+ 仓库结果卡或结果定义列表 + 原因/
  处理建议/下一步；不再使用旧版整串表格式行。新增的只是正文片段
  （`flowRichHero/flowRichSection/flowRichRepoCard/flowRichDefinition/flowRichMessage`），
  不新增可点动作，旧 HTML 卡保持旧表格。
- **高度**：`MekaFlowCardShell` 改为内容自适应——`user: min-h-[160px] /
  max-h-[min(48dvh,440px)]`、`receipt: min-h-[112px] / max-h-[clamp(200px,45dvh,420px)]`、
  `agent` 44px；body `px-3 py-2` 且仍唯一滚动，footer 固定。单页夹具断言改为
  「≥160 且 ≤上限」，不再要求精确固定高度。
- **仓库单位/跳过**：页头按实际仓库数显示 `仓库 N/M`（同根多 CL 算一个仓库，Git 按实例 +
  子仓）；单仓库不显示「跳过此仓库」，多仓库按仓库组跳过。
- **批次批准来源门禁移除（用户裁决）**：不再校验 market 安装来源；保护改为原生确认框 +
  精确执行计划 + args allowlist。风险：失去来源证明，本机已启用且自称 `meka-submit` 的副本
  可发起批准，安全依赖真人确认。详见流程卡 §6。
- **旧 packaged 宿主兼容（插件侧单仓回退，2026-12-02）**：旧 asar 仍会对单仓批次返回
  `MEKA_BATCH_SOURCE_UNTRUSTED` / `MEKA_BATCH_TARGET_UNSUPPORTED`；插件 `flowHostBatchApprove`
  对单仓、非交棒场景把这两个 code 当 `unsupported`，退回「原生确认 → 一个 `executor-request`」
  旧链（`flowExecuteLegacySingle`），旧宿主也能完成单仓提交；**多仓/交棒仍 fail closed**，
  不拆多次确认。**新宿主根修在 host；旧宿主靠插件回退**——这是兼容降级，不是宿主安全门
  放宽。单测「旧宿主单仓来源拒绝：退回旧原生确认链并完成单仓提交」已加（313 全过，插件
  `main.js` 现为 **877,966B / SHA-256 `7400FED3…1F7B9B`**；旧 877,635 / 4D7B 仅记录）。
- **单页证据**：900×720、Light/Dark、zh-CN 重跑 `flow-user-html,flow-user-scope,
  ticket-choices` → **6/6 passed**，产物 `artifacts/ui-check/meka-submit-dock-pZrd8C/`
  （commit `dadda08dae` dirty、Electron）；富文本确认/回执预览截图
  `artifacts/ui-check/meka-rich-preview.png`（68,227 B）。
- **残留卡修复证据**（ghostCardStore **24 例**，见流程卡 §9）：真机 session `2009a733…`
  修复前 DOM 固定显示旧步骤，修复后只剩两张 `receipt` 流程卡；证据 `artifacts/meka-stale-card/`
  （先热更新验证，再在重启后的 dev 实例按持久化卡重建复核）。该任务报告为准，本页不重复。
- **未验证**：**没有**在迭代七新代码上重跑完整 submit-through-native；用户截图里的
  **#6533100 是用户环境事件，不属于本仓实机步骤**；多仓库/同根多 CL 的真实 P4/Git 批次、
  按仓库组跳过、失败/取消回执的真实高度与双模式目检未覆盖；旧 packaged 宿主单仓回退只有
  插件单测，**未在真实旧 asar 联调**。本补充不构成设计师/用户目检批准。
