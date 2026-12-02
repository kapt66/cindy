# Meka 提交流程卡：宿主权威两态卡与声明式卡面

状态：2026-12-01 定稿（本文件是**实现契约正本**，行为变更先改这里）。迭代二补充：
`choices` 原生候选正文、`prompt` 固定输入槽、插件 `/kv` 64KB 账本 P0（见 §3.4 / §3.3 /
§4.1）。迭代三补充：footer 固定位 `role`、single choices 本地单选 + footer `choice` 确定、
scope 工作区相对路径与 `selected||suggested` 默认勾选、`fl:done` 禁用修复与 Agent 建议预选
（见 §1 / §3.4 / §3.5 / §3.6 / §6）。第五轮补：v2 active 草稿 30 分钟自动收口（§4.1）、
footer 直出上限 4→6。第六轮补：P0/P1 修复与真机口径修正（P4 写入一次在 P0 修复前；修复后
多步到确认卡已验证，完整 submit-through-native 未重跑，§9）。第七轮补：批次批准不再校验
安装来源（用户裁决，§6）、仓库单位/跳过（§3.5）、富文本确认/回执与内容自适应高度（§3.7）。
第八轮补：旧 packaged 宿主单仓回退（§6，插件兼容降级）。
代码锚点：
[shared/mekaSubmitFlow.ts](../../apps/desktop/src/shared/mekaSubmitFlow.ts)、
[main/cindy-brain/mekaSubmitFlow.ts](../../apps/desktop/src/main/cindy-brain/mekaSubmitFlow.ts)、
[cardService.ts](../../apps/desktop/src/main/cindy-brain/cardService.ts)、
[cardActionDispatch.ts](../../apps/desktop/src/main/cindy-brain/cardActionDispatch.ts)、
[mekaSubmitApproval.ts](../../apps/desktop/src/main/cindy-brain/mekaSubmitApproval.ts)、
renderer [meka-submit/](../../apps/desktop/src/renderer/components/chat/meka-submit/)。
旧 HTML 卡位与原生 scope 选择器的现状见
[设计专题：Meka 提交卡位](../design-rules/meka-submit-composer-card.md)；插件侧字段契约见插件仓
`meka-submit` 的 `.docs/development/meka-submission-contract.md` §0.5 / §0.8 与
`README.md`「0.20.0 起的宿主权威两态卡」。

涉及两仓：本仓 Desktop Host / Renderer，以及 `C:\Workspace\cindy-meka-plugins\meka-submit`
（插件 0.20.x）。不改通用插件基座接口和跨端协议；不新增 manifest 权限槽；不要求已装插件
重新安装或重新授权。

## 1. 产品目标与视觉契约

一次提交流程只出现**一张**流程卡，贯穿始终、原地更新，不堆叠多张卡：

- **可操作态（`user`）**：固定高度 `min(48dvh, 440px)`；窗口高度 `< 400px` 时改用
  `calc(100dvh - 96px)`（48dvh 在 360 高窗口里只剩约 173px，放不下一个候选行）。
  结构固定为 `header（步骤 + 标题 + 状态）→ body（唯一滚动区）→ footer（操作）`。
  header 与 footer 不随 body 滚动；`body` 是唯一滚动区并获得焦点环。
  body 有三型：净化 HTML（`html`）、宿主原生文件清单（`scope`）、宿主原生候选列表
  （`choices`）。
- **候选列表（`choices`，2026-12-01 起）**：工单 / 评审方式 / 评审人等第一屏候选不再塞进
  footer，而是渲染在 body 的原生行里；`choices.note` 在列表上方显示 Agent 解读。
  `single` 行点击只做**本地单选**（高亮），footer `choice:true` 的「确定」再派发当前选中行
  的 `actionId`；初始选中规则见 §3.4。`multi` 由宿主本地勾选，footer 上带 `selection:true`
  的确认动作把 `{selected:[optionId...]}` JSON 放进 `card-action.prompt` 一次性派发。
  详见 §3.4。
- **不可操作态（`agent`）**：固定 44px 单行状态，无 body、无 footer、无任何
  focusable 元素。Agent / 插件正在处理，或流程已交给 Agent。
- **回执态（`receipt`）**：流程结束后的历史静态卡，高度
  `clamp(200px, 45dvh, 420px)`，header 为宿主的「提交回执」标题，无可点内容；
  此时输入框上方卡位消失。
- **footer 固定位（2026-12-01 迭代三）**：可操作态 footer 的最左固定 `role:'cancel'`
  「暂不提交」（红色，永不因选择为空被禁用）；右侧按 `role` 固定顺序排列
  `secondary（功能：跳过本仓 / 保存选择 / 手输单号…）→ advice（请 Agent 给建议）→
  back（上一步）→ primary（确定）`，`primary` 永远最右。插件统一下发 `role`；宿主只按
  `role` 排序与着色，不改动作 id、校验或批准语义。**没有 `role` 的旧载荷**保留旧顺序与旧
  溢出策略；同一张卡只要出现一个 `role`，缺 `role` 的动作按 `secondary` 处理。固定位右侧
  直出上限 6（`secondary → advice → back → primary` 排序后），功能按钮可以有多个直出；
  超出才进「更多操作」，`primary` 始终直出。旧载荷没有 role 时保留旧顺序与旧溢出策略。
- 声明了 `prompt` 的动作在 footer **按钮行上方**出现固定输入槽（`footerInput`）：
  Enter 发送、Esc 取消；输入槽出现时按钮行仍保留，但其余动作禁用。它不再替换 footer
  （旧实现曾整体替换 footer），卡片高度也不因输入槽变化（§3.3）。
- 卡片颜色一律走语义 token（`--surface-elevated`、`--text-secondary`、`--text-danger`、
  `--warning-fg` 等），Light / Dark 同源，不按模式补丁。
- `status.busy:true` 或 `tone:'busy'` 在 header 显示 spinner；`agent` 态默认显示插件状态文本，
  缺省回退宿主文案。状态文本最长 160 字，超长由插件截断。
- 输入框上方卡位只出现在本机可写会话（`CCAgentSessionView` 的 `mekaSubmitDock` 判据：
  非只读、非远端设备、无 `remoteHostId`、无 `agentDeviceId`）。手机 / IM / 远端观看端不
  渲染宿主 footer，也不在本版范围。

## 2. 生命周期与状态机

```text
Agent 调 submit ──▶ 插件发 user 卡（phase:user）──▶ 宿主渲染展开、登记等待（工具调用在途）
      ▲                                                │ 用户点击 footer 动作或选项行
      │                                                ▼
      │                                     宿主校验通过、投递成功后收起为 agent 态
      │                                                │ card-action 派发
      │                        ┌───────────────────────┴──────────────┐
      │                        ▼                                          ▼
      │             纯插件步骤：回一版新 user 卡                 需要 Agent：先发 agent 卡
      │             （cardSeq+1，不返回模型）                   再返回工具结果，同轮继续
      │                                                            │ 模型处理完再调 submit（新 callId）
      └────────────────────────────────────────────────────────────┘
终态：所有终态先发 receipt 卡，再返回工具结果；卡位移除，历史保留一张回执。
```

不变量（违反任一条即宿主拒绝，见 §8）：

1. 每个 `callId` 任一时刻最多一张流程卡；同一 `runId` 的 `cardSeq` 严格递增。
2. `phase:user` 必须至少 1 个动作；`phase:agent` / `phase:receipt` 不允许动作。
3. 动作 id 必须以 `:r<cardSeq>` 结尾；宿主只派发「`phase:user`、动作在当前允许列表、
   动作修订等于当前接受版本、调用仍在途、来源/会话/owner 仍当前」的点击。「允许列表」=
   `ui.actions` 加上 `choices.single` 每行声明的 `actionId`。
4. 点击的乐观收起发生在**投递成功之后**：宿主先做完 §6 的校验并投递 `card-action`，
   再把卡收成 `agent` 态（`phase:'agent'`、无动作、不显示插件 status）并广播；投递失败
   或 owner 变化时不收起、不消费这次点击。服务层同时提供 `revert()` 作为回滚原语
   （单元测试覆盖；当前派发链在收起前失败，因此生产路径不需要回滚已收起的卡）。
5. 工具调用结束（正常 / Stop / 超时 / 崩溃）而流程停在 `phase:user` 时，宿主把卡收成
   **墓碑**：`suspended:true`、不可操作、显示「流程已暂停」，重启或历史回放也只渲染墓碑，
   不恢复动作。`phase:agent` 是插件主动把控制权交回 Agent，工具结算属于正常接力，
   **不**墓碑化。
6. 回执每 `runId` 只保留一张；持久化后重启仍可显示；回执不会重新变成可交互卡。
7. 同一 `submit` 调用一旦 settle，旧 `callId` 只接受 `receipt` 卡（5 分钟宽限），
   不接受新的 active 卡；`resume` 后的下一次 `submit` 使用新 `callId`，先发 `user` 卡再等待。
8. 插件卡面与宿主状态冲突时（例如越界字段、动作修订不匹配、scope 未覆盖动作 id、
   single 候选缺 `actionId`、`choices` 与 scope 同时出现），宿主整卡回落旧 HTML 卡路径并
   记日志，**不**猜测式修正卡面。
9. `choices.single` 的行点击只改**本地单选**，不派发；footer 的 `choice:true` 确定动作
   派发当前选中行的 `actionId`（不是 footer 动作 id），宿主按该候选动作 id 校验修订与
   允许列表。`choices.multi` 的勾选同样只在本地，footer 的 `selection:true` 确认动作把
   `{selected:[...]}` 放进 `prompt` 派发。
10. scope 的「继续」是否可点只由**宿主按本地勾选**裁决；插件不得在声明式 `fl:done` 上带
   `disabled`（旧 HTML 路径仍按插件持久化选择保留原语义）。取消动作在零选中时仍可点。
11. **新 `cardSeq` 不继承上一世代的 `lastAction`**（2026-12-01 P0）：插件在同一调用上发
    下一张 `user` 卡时，上一张卡点击记录的 `lastAction` 只对同一 `cardSeq` 有效；新世代
    卡片的动作必须能重新被 `prepare` 派发（否则多步流程从第二步起会被误判 stale、整条
    流程点不动）。同一世代重复 `prepare` 仍按双击防抖拒绝。

## 3. 插件 → 宿主：声明式卡面载荷

`card-update` 顶层新增 `ui`（旧宿主不认识该字段，整卡回落 HTML）：

```json
{
  "kind": "meka-submit-flow",
  "complete": true,
  "version": 1,
  "runId": "run-mf3k2-1a2b3c4d",
  "cardSeq": 7,
  "phase": "user",
  "stage": { "index": 2, "total": 4, "title": "选择提交文件" },
  "status": { "text": "等待你选择", "tone": "neutral", "busy": false },
  "actions": [
    { "id": "m1a2b3c4d:save:r7", "label": "保存选择", "variant": "secondary", "intent": "save" },
    { "id": "m1a2b3c4d:back:r7", "label": "返回", "variant": "secondary", "intent": "back" },
    { "id": "m1a2b3c4d:cancel:r7", "label": "先不提交", "variant": "danger" },
    { "id": "m1a2b3c4d:continue:r7", "label": "继续", "variant": "primary", "intent": "continue" }
  ],
  "body": { "kind": "html" }
}
```

同一 `card-update` 的顶层 `mekaSubmitRunId` 必须等于 `ui.runId`，否则整卡拒绝。
只有真实 `submit` 工具调用（会话内、本机、已注册等待的 Meka 市场/开发实例）发出的
`ui` 才可能被接受；`card-update` 顶层仍走既有归属、卡槽、净化、限速与落库链。

### 3.1 字段与上限（宿主 fail-closed）

| 字段 | 限制 |
| --- | --- |
| `kind` / `complete` / `version` | 必须是 `meka-submit-flow` / `true` / `1` |
| `runId` | 1–128 位 `[A-Za-z0-9_.:-]`（复用 `isMekaSubmitRunId`） |
| `cardSeq` | 整数 1–1,000,000；同一 `runId` 严格递增。插件侧上限为 1,000,000；宿主对带动作的卡通过「动作修订必须等于 `cardSeq`」强约束，只有无动作的 `agent`/`receipt` 卡不单独校验该上限 |
| `actions` | ≤8 条且 id 唯一；`phase:user` 至少 1 条，`phase:agent` / `phase:receipt` 必须为空 |
| `actions[].id` | ≤128 位，形如 `m[0-9a-f]{8}:[A-Za-z0-9_.:-]{1,96}:r<cardSeq>`；修订号必须等于本卡 `cardSeq` |
| `actions[].label` | 1–80 字（trim 后非空、无控制字符） |
| `actions[].title` | 可选，1–160 字 |
| `actions[].variant` | `primary` / `secondary` / `danger` / `quiet` |
| `actions[].disabled` | 可选布尔；禁用动作不可派发 |
| `actions[].prompt` | 可选，1–80 字**占位文案**：点击后在 footer 按钮行上方开通固定输入槽，用户提交后才连同文字派发（见 §3.3） |
| `actions[].intent` | 可选，仅 `continue` / `save` / `back`；只用于 `body.kind:'scope'` 的批量动作 |
| `actions[].selection` | 可选布尔；`choices.multi` 的 footer 确认动作置 `true` 时，宿主把本地勾选放进 `prompt` 派发（见 §3.4） |
| `actions[].choice` | 可选布尔；`choices.single` 的 footer 确定动作置 `true` 时，宿主派发当前选中行的 `actionId`（见 §3.4） |
| `actions[].role` | 可选，`cancel` / `secondary` / `advice` / `back` / `primary`；决定 footer 固定位、顺序与 cancel 红色（§3.5）。缺失时旧顺序兼容 |
| `stage.index` / `total` | 整数，`1 ≤ index ≤ total ≤ 999` |
| `stage.title` | 1–80 字 |
| `status.text` | 1–160 字 |
| `status.tone` | `neutral` / `busy` / `warning` / `danger` |
| `status.busy` | 可选布尔 |
| `body` | `{kind:'html'}` / `{kind:'scope', ...MekaSubmitScope}` / `{kind:'choices', ...MekaFlowChoices}`；`scope` 与 `choices` 仅 `phase:user` 允许，二者不能同时出现 |
| `choices.mode` | `single` / `multi` |
| `choices.note` | 可选，1–400 字；显示在候选列表上方的 Agent 解读（纯文本） |
| `choices.options` | 1–12 条；`id` 1–128 位 `[A-Za-z0-9_.:-]` 且卡内唯一；`label` 1–120 字；`detail` 可选 1–200 字；`disabled`/`selected` 可选布尔；`actionId` 可选（`single` 每行必填，须为 `:r<cardSeq>` 的本卡动作） |

`choices.multi` 不要求选项带 `actionId`（给了也会被忽略）；确认动作的在 `ui.actions` 里声明
并带 `selection:true`，否则这张 multi 卡没有收口入口。插件侧要求 multi 必须带该确认动作、
`single` 每行必须带 `actionId`，否则整卡回落旧 HTML 卡。

文本字段统一要求：trim 后非空、长度合规、不含 `U+0000–U+0008 / U+000B / U+000C /
U+000E–U+001F / U+007F`。插件侧还会在发送前做截断与白名单（`flow-card.js`），宿主不信任
插件声明。

`body.kind:'scope'` 复用既有 `meka-submit-scope` 清单结构（`mekaSubmitScope.ts`）：
`complete:true`、`scopeToken`（1–96 位 `[A-Za-z0-9_-]`）、非空 `targetLabel`（≤512 字）、
`counts.total === files.length`、`files` 1–500 项、净化前约 512 KiB；每项 `id`
（`[A-Za-z0-9_.:-]{1,128}` 且唯一）、`path`（≤4096 字、无 NUL）、布尔 `selected`/`suggested`、
可选 `action`/`changelist`（≤128 字）；`actions.batchAction` 必须有，`back`/`skip`/`cancel`
可选，且 `actions` 里出现的每个 scope 动作 id 必须同时出现在 `ui.actions`（声明式路径不再要求
出现在 HTML 里）。

### 3.2 正文职责

- `html`：正文是净化后的插件 HTML，渲染在卡片唯一滚动区。插件只放内容，**不画卡头、
  步骤标题或操作按钮**；宿主隐藏正文里的 `[data-ghost-action]` / `[data-ghost-prompt]`
  元素（`GhostToolCard.tsx` 的 `mekaFlowBody` 布局），避免同一张卡出现两套可点动作。
  正文高度由宿主容器约束，`iframe` 只负责量内容高，不单独滚动。
- `scope`：正文由宿主原生选择器渲染（无插件 HTML 卡头 / 卡脚 / 「使用原卡片」第四行），
  顶部目标与计数、搜索、筛选与选择工具条属于 body；选择结果仍按现行格式一次性派发。
  **扁平列表显示工作区相对路径**（目录段 muted、文件名正常、单行截断，重名文件靠目录区分；
  行 title 与无障碍名仍是完整仓内路径）；**文件夹树保留层级**（目录行 + 逐级缩进 + 文件名）。
  搜索始终按完整 `path` 匹配，不因显示形态改变。初始勾选为 `selected || suggested`
  （建议文件默认勾选，用户随后手动取消保持取消）；「继续」仅按本地勾选数量启用/禁用，
  插件不得复用旧持久化 `selected` 预先禁用。旧 HTML 选择器路径保持原语义（§2 第 10 条）。
- `choices`：正文由宿主原生候选列表渲染，`note` 在列表上方，选项按声明顺序一行一个；
  `single` 行是单选样式的可点行（整行可点，点击**只改本地单选**、不派发；初始选中规则见
  §3.4），`multi` 行是原生复选框（只改本地勾选，不派发）。列表与解读都在 body 的唯一
  滚动区里，footer 仍是宿主按钮行（候选不进 `ui.actions`，只进 §6 的派发允许列表）。

### 3.3 `prompt` 与 `intent`

- `prompt` 是旧卡 `data-ghost-prompt` 的声明式等价物：点击后宿主在 footer **按钮行上方**
  渲染固定输入槽（不替换按钮行），Enter 派发、Esc 只关槽；文本空或空白不派发，取消只关槽、
  不派发。输入槽打开期间按钮行仍可见但其余动作禁用；卡片高度维持两态契约不变，body 相应
  缩小。用户提交的文字作为 `card-action.prompt` 回传插件（沿用既有
  `GHOST_CARD_ACTION_PROMPT_MAX_LEN = 2000` 上限；输入的 `maxLength` 也是 2000）。
  手输 Jira 单、Git 提交类型、手输评审人邮箱、确认单「修改提交信息」等输入型动作必须用它，
  不能退回「点一下重画卡让用户看说明」。卡片换版 / 收成 agent / 变墓碑时输入槽自动关闭。
- `intent` 只在原生 scope 正文的 continue / save / back 上声明。宿主按声明把
  `{scopeToken, selection, intent}` JSON 文本放进 `card-action.prompt`，一次性派发
  `scope.actions.batchAction`（`selection` 为按 `files` 原始顺序的 `'1'/'0'` 串）。`skip` /
  `cancel` 仍是直接派发原 id。未声明 `intent` 时保留旧卡兼容推断（`back` 动词 / 动作 id
  等于 `scope.actions.back` → back；`save` 动词 → save；`batchAction` 或 `continue`/`batch`
  动词 → continue），推断只用于旧插件。
- `prompt` 优先于 scope intent：插件不会给同一个 scope 批量动作同时声明两者。

### 3.4 `choices` 的点击与确认

- `single`（工单、评审方式）：行点击**只在本地单选**（`aria-pressed` / 高亮），不派发；
  footer 上 `choice:true` 的「确定」动作派发**当前选中行**的 `actionId`（等价旧卡
  `tk:<i>` / `rv:<i>` 候选按钮），不是派发 footer 动作本身。零选中时该动作禁用。
  初始选中规则：可用（非 disabled）选项恰好 1 个时选中它；否则选中插件声明
  `selected:true` 的项（插件把 run 当前选择回填到 `selected`）；两者都没有时保持不选。
- `multi`（评审人）：勾选只发生在本地，不逐行上报；footer 的已选数来自 body 当前勾选。
  点击带 `selection:true` 的确认动作时，宿主把 `{selected:[optionId...]}`（按 options 顺序）
  JSON 放进 `card-action.prompt`，只派发一次确认动作 id；0 选中时该动作禁用。
  **上限 1–3 位由插件裁决，宿主不新增 max 契约**：插件收到 >3 位勾选时不再静默
  `slice`，而是在卡片 `note` 显示「最多 3 位评审人：请先取消多余的勾选」，停在评审人
  步骤等待用户改选；不能出现「确认框显示 4 位、实际只提交 3 位」。
- 候选动作与 footer 动作共用同一套修订、乐观收起与失败回滚语义；`choices.note`、
  `label`、`detail` 都是纯文本，不解析 HTML。失败/换版后勾选由新一版卡的 `selected`
  重新决定，宿主不保留上一版本地勾选（用户已提交的语义由插件账本承接）。

### 3.5 footer 固定位（`role`）

`role` 是声明式专属字段，宿主只用它做布局与着色：

| `role` | 位置 | 语义 / 宿主行为 |
| --- | --- | --- |
| `cancel` | 最左，固定红色 | 「暂不提交」类退出动作；**零选中时仍可点**，只受 paused / 派发中 / 插件 `disabled` 影响 |
| `secondary` | 右侧第一段 | 功能动作（跳过本仓、保存选择、手输单号、搜索…）；**可多个直出** |
| `advice` | 右侧第二段 | 「请 Agent 给建议」交棒动作；由插件决定返回 `paused_for_agent` |
| `back` | 右侧第三段 | 「上一步」；返回上一张 user 卡 |
| `primary` | 最右 | 本步主操作（固定「确定」）；**始终直出**，不会被折进溢出菜单 |

- **直出上限 6（2026-12-01 迭代五，原 4）**：取消单独占最左；右侧按 role 排好后连续直出
  至多 6 个按钮（整行 = 1 个取消 + 至多 6 个右侧动作 = 最多 7 个按钮），**不再每个 role
  只留一个**——功能按钮（secondary）可以有多个直出（评审人卡的搜索/手输/清除可同时直出）。
  只有右侧超过 6 个时才把末尾动作放进「更多操作」，且 `primary` 若在直出位之外会替换第 6
  个按钮、保证主操作始终可见。
- 插件在声明式路径统一固定文案：`cancel` = 「暂不提交」、`back` = 「上一步」、
  `primary` = 「确定」（工单 / 范围 / 评审人 / 确认单一致，确认单不再显示
  「确认并提交 N 个文件」）；旧 HTML 路径仍用旧文案（取消 = 「先不提交」、确认单 =
  「确认并提交 N 个文件」）。宿主不翻译/改写插件 label，只按 role 决定外观。
- **兼容**：任一动作带 `role` 时，缺 `role` 的动作按 `secondary` 处理；整张卡所有动作都
  没有 `role` 时沿用旧顺序与旧溢出策略（直出上限同为 6），旧插件载荷行为不变。
- **仓库单位与「跳过」（2026-12-02 迭代七）**：scope 页按**实际仓库**计数——插件
  `flowRepoKey` 以 P4 工作区根（同一根的多个 CL 算同一个仓库）/ Git `instanceId+submodulePath`
  去重，页头显示 `仓库 N/M`（仅多仓库时显示前缀）；`flowCanSkipTarget = flowRepoCount > 1`，
  **单仓库不显示「跳过此仓库」**，多仓库按仓库组跳过（同一仓库的多个目标一起跳过）。
  Host 只渲染插件声明的动作与 `targetLabel`，不自行合并/拆分仓库。

### 3.6 插件侧配合：Agent 建议预选（交棒 resume，2026-12-01 迭代三）

「请 Agent 给建议」交棒后，插件用 `resume:true + analysis` 交回；`analysis.hints` 命中的
候选由**插件**（插件仓 `src/flow/advice.js`）落成预选（宿主不解析 hints、不代替插件改选）：

- 文件：命中的 `facts.files` 合并进各目标 `scopes[key].selected` 并同步当前目标的
  `run.selectedFiles`；只在 ticket / scope 步生效（确认单之后合并会让指纹失效）。
- 评审人：命中的候选加入 `run.reviewers.selected`（最多 3 位，不移除用户已选）。
- ticket：命中的第一个候选写进 `run.ticket`（已有更确定选择或同一单时不改写）。
- 每类各有 `adviceFilesApplied` / `adviceTicketApplied` / `adviceReviewersApplied` 标记，
  **只应用一次**；之后用户的手动取消/改选不会被下一次画卡覆盖。应用后重画 user 卡。
- **匹配启发式的风险（如实登记）**：hints 被切成小写 token（ASCII 标识符 ≥3 字符、连续中文
  ≥2 字符），再用「文本包含 token」做子串匹配。中文短 token（如「登录」「服务」）可能同时
  命中多个文件/评审人/ticket，评审人按候选顺序取满 3 位、ticket 取第一个命中；这是
  **启发式预选**，不是事实判定，用户必须自行确认或改选。初始 scope 卡仍保持空选，
  建议文件默认勾选由宿主 renderer 的 `selected || suggested` 处理（§3.2）。

### 3.7 富文本确认/回执卡与内容自适应高度（2026-12-02 迭代七）

- **插件侧**（插件仓 `src/flow/cards.js`）新增 `flowRichHero` / `flowRichSection` /
  `flowRichRepoCard` / `flowRichDefinition` / `flowRichMessage`，只生成**正文片段**（仍由宿主
  卡壳渲染，不新增可点动作）：
  - 确认卡：`提交确认` hero（Jira 单、仓库/文件/评审人 chips）+ 每个仓库一张 repo 卡片
    （目标、去向、状态、已选文件预览）+ 「提交信息」+「评审与追踪」+「Agent 解读」；
  - 回执/失败/取消：结果 hero（成功/取消/失败 tone）+ 仓库结果卡或结果定义列表 + 失败原因 /
    处理建议 / 下一步；不再是旧版一整串表格式行。
- **宿主侧**：`MekaFlowCardShell` 从固定高度改为**内容自适应**——
  `user: h-auto min-h-[160px] max-h-[min(48dvh,440px)]`、
  `receipt: h-auto min-h-[112px] max-h-[clamp(200px,45dvh,420px)]`、`agent` 仍 44px；body
  `px-3 py-2` 且仍是唯一滚动区，footer 固定不随内容滚动。内容少时不再撑出大块空白，
  超过上限时在 body 内滚动。
- 旧 HTML 卡路径仍是旧版固定高度/表格布局（`legacyHtml`），不受富文本卡影响；单页夹具的
  高度断言改为「≥ 160 且 ≤ 上限」，不再要求精确等于 48dvh。

## 4. 宿主 → renderer：运行期视图与持久化

`GhostCardPush` 新增可选 `mekaFlow`（`MekaFlowView`）：

```ts
{
  runId, cardSeq, revision: 'r<seq>', phase, // 'user' | 'agent' | 'receipt'
  stage?, status?, actions[],
  bodyKind: 'html' | 'scope' | 'choices',
  choices?: { mode, note?, options[] }, // 仅 choices 正文的运行期副本
  suspended?: true // 工具已结束但流程未收口 → 墓碑
}
```

- `user`：渲染内容自适应展开卡与 footer 动作（`min-h-160px`、上限 `min(48dvh,440px)`）。
  `agent`：44px 单行。`receipt`：历史静态回执（`min-h-112px`、上限
  `clamp(200px,45dvh,420px)`）。
- 宿主在**投递成功后**的乐观收起表现为 `phase:'agent'`、`actions:[]`、`status:undefined`；
  renderer 的 busy 态保持到下一版卡或失败提示。
- 工具结算后 `finalizeCall` 广播的墓碑为 `phase:'agent'` + `suspended:true` +
  `actions:[]`。
- **卡位选区（2026-12-02 修复）**：renderer 的 `projectMekaSubmitFlows.active` 取该会话里
  **最新的一张**流程卡（按持久化 `startedAt`，同刻再比 `restored` / `cardSeq` / `callId`）；
  最新一张是 `receipt` 时输入框上方卡位收起。交棒（`paused_for_agent`）会把 `agent` 卡留在
  旧 `callId`（§2 第 5 条不墓碑化），resume 的 `submit` 换新 `callId`（§2 第 7 条）并在那里发
  回执；若只在「非回执卡」里挑最新，旧 `callId` 的 `agent` 卡就会在新回执之后重新成为当前
  活动卡、永久钉在输入框上方（真机症状：Review 已生成后仍固定显示「第 2/4 步 · 选择改动范围 ·
  已交给 Agent，等待处理」）。历史回执仍按 `runId` 去重后进时间线，旧 `callId` 的卡仍留在
  卡库供时间线/历史读取，只是不再被投影为活动卡。
- 正文：`html` 仍走推送里的 `html`；`scope` 清单不随推送下发，经既有
  `ghosts:meka-submit:scope` IPC 按当前会话/调用读取（§5.3）；`choices` 的候选与初始勾选
  随推送下发（不持久化），墓碑/回执态不下发。
- **回执位置现状（2026-12-01，未改）**：终态（含取消）回执渲染在 `MessageStream` 的
  历史区域——时间线或视口末尾的 detached 回执，**随历史滚动**；输入框上方卡位只固定显示
  当前活动卡。取消时若历史不在可见位置，回执不会自动贴到卡位旁；这是当前行为，不是本版
  的「浮动/贴底回执」。

持久化：宿主在净化后先追加
`<!--cindy:meka-flow:<base64url(JSON {v,runId,seq,phase,stage?,status?,bodyKind})>-->`，
再追加既有 `<!--cindy:meka-submit:active|receipt:...-->`（顺序不能反，旧 renderer 的 `$`
锚点不变）。标记只用于重启后渲染墓碑/回执，**不含动作和 choices 候选**；meta 编码长度
上限 8192 字符。renderer 侧 `readMekaFlowMeta` 只接受「`meka-flow` 标记紧挨末尾
`meka-submit` 标记」的形态；没有运行期 `mekaFlow` 时据此重建：`phase:'receipt'` → 回执；
其余 → 墓碑（`phase:'agent'` + `suspended:true`，不恢复动作）。

### 4.1 插件 `/kv` 账本与 64KB 预算（P0，2026-12-01）

流程卡的卡片版本（`cardSeq / cardPhase / flowCard`）随插件运行账本持久化，账本本身落在
宿主 `/kv`：**v1 `state` 与 v2 `flow` 共用同一个 JSON blob，整体序列化上限 64KB**（Host 超限
返回 413）。真机案例：第一会话取消提交后，第二会话 `submit` 因整包 **66,152 字节**被拒
`STATE_TOO_LARGE`；修复后规则：

- **终态立即压缩**：v2 `done / cancelled / failed` 第一次落盘就只保留最小回执摘要
  （`runId / sessionKey / status / step / receipt 摘要 / ticket 摘要 / 时间 / 卡片版本 /
  最近 3 条 history`），清掉 `facts`（原始 changes、文件全路径）、`targets`、`scopes`、
  `titles`、`ticketCandidates`、`cardCallId`、`analysis` 全文。取消后账本立即变小；重启后
  `submit_status` 与回执仍可读。
- **软上限 48KB、硬上限 64KB**：整包 >48KB 先常规压缩（v1 现场整理 + v2 终态摘要，常规
  保留最近 2 条终态）；仍超则激进压缩——v2 终态只留最新 1 条并压成摘要，**剩下的 v2 未收口
  运行原样保留**；v1 与 v2 共存时清掉 v1 历史运行（含非 active 僵尸），只保留仍新鲜的
  v1 `activeRunId` 现场（>6 小时未更新视为僵尸）。压缩后仍 >64KB 才报 `STATE_TOO_LARGE`，
  错误 details 写明已自动清理的内容（取消几条超时 active / 删除几条 v2 终态 / 压了最新终态 /
  v1 清空或删除几条），并给出 `submit_cancel` / `submit_prune` 出口；本次不写入，不覆盖原账本。
- **v2 active 草稿自动收口（2026-12-01 第五轮 P0，真机 65KB / 10 条 active）**：v2 `flow`
  按会话各留一条 active run；用户切会话不点「先不提交」时旧 run 永不收口，**这才是真机
  仍 overflow 的根因**（不是 v1 僵尸）。插件在 `host/kv-compact.js` 增加
  `FLOW_ACTIVE_STALE_MS = 30 分钟`：**每次 KV 写**（不等到 48KB 软上限）先调用
  `compactStaleActiveFlowRuns`——把「不是最新一条、且 `updatedAt` 比最新 active 早 30 分钟
  以上」的 active run 标成 `cancelled`、`step:'done'`、追加 history note 并
  `compactFlowRunForLedger` 压成最小回执摘要；`v2ActiveCancelled` 计入自动清理结论。
  **最新一条 active 永久保护**（它可能正是当前等待用户的卡），**唯一一条 active 不处理**。
- **安全线（修正口径）**：v2 未收口运行**默认保留**，只有「比最新 active 早 30 分钟的非最新
  active」才自动收口为 cancelled 摘要；v1 未收口但非 active 的残留不再永久免删；任何一次 v2
  写入顺手压缩历史版本留下的未压缩终态与 v1 僵尸，用户不需要手工清理或重装。
- **facts 绝对路径格式评估（第五轮，未实施）**：未收口运行的 `facts.files[].path` 仍是绝对
  路径（单 run 约 4–8KB；终态压缩时才清掉 facts）。改成「相对路径 + 每目标 root」要同时改
  facts 归一、执行参数生成、指纹/去重、旧账本读取与跨平台展示，且执行器要求绝对路径，风险
  高于本轮账本治理收益；本轮**不改路径格式**，先把 active run 数量与超时草稿收口住。
- **已知风险（如实登记）**：① 最新 active 被永久保护是安全线，但如果用户同时开多个会话、
  只在较旧会话继续操作又超过 30 分钟没有触发 KV 写，该会话可能被当成「非最新超时草稿」自动
  取消——用户回来后会看到「超过 30 分钟没有收口，已自动取消」的回执，重新发起会创建新草稿；
  ② 多会话同时活跃时「最新」只按 `updatedAt` 判定，同一时间只有一个会话能被保护，不能把
  它理解为「所有打开中的会话都不会被自动收口」；③ 本轮只做数量/超时治理，未解决根本的
  facts 体积问题（见上一条）。

## 5. 等待与工具生命周期

### 5.1 能力探测与登记

- 插件每次 `submit` 调用先探测一次
  `cindy.send({type:'meka-submit-wait-request', callId, runId})`。新宿主回
  `{ok:true, flowCard:1, revision:'r<seq>'}`（有已接受卡时带 `revision`）；
  旧宿主只回 `{ok:true}` → 插件走旧 HTML 卡路径；更旧宿主返回 `{ok:false}` / 不认识请求 →
  不挂起、立即返回。
- `flowCard:1` 只表示宿主支持声明式卡面，**不是权限**、不代表提交成功。等待登记仍要求：
  已派发的本地 `submit` 调用仍在途、插件物理实例与调用精确匹配、任务实例存在、可信主窗存在、
  来源仍是当前批准的 Meka 实例；**不再要求**窗口聚焦当前会话。同一调用只登记一个 `runId`。
- 旧卡（无 `flowCard`）路径不变：等待与回执仍走旧 `mekaSubmitCard` 标记，累计等待预算由
  插件承担（`FLOW_HOST_WAIT_MS = 180s`）。

### 5.2 新宿主的按次等待

- 插件侧删除「按 run 累计 180 秒」预算：每次等待独立，循环到用户点击 / 插件终态 / 用户
  Stop / 宿主超时；普通步骤点击只推进插件账本并再供一版卡，**不返回模型**；只有显式交棒
  （先发 `phase:'agent'` 卡，返回 `paused_for_agent`）或终态（先发 `receipt` 卡，再返回
  `completed` / `cancelled` / 失败 / 结果未知）才返回工具结果。
- 插件每 25s 发一次 `tool-progress` 心跳；管子工具调用的基础超时为 330s，心跳/代办可续到
  `GHOST_PIPE_CALL_MAX_TOTAL_MS`（30 分钟）天花板。宿主不因 180s 累计预算取消调用。
- 超时 / Stop / 崩溃 / owner 变化：宿主在 `finalizeCall` 时把 `phase:user` 收成墓碑；run
  状态保留在插件 `/kv` 账本里，用户下次发起或插件恢复时可重新出卡，不静默丢选择。
  停止不是插件取消草稿，也不撤销已开始的写入。
- `phase:agent` 的卡在工具结算后保持不可操作的状态行，不墓碑化；模型在同一轮继续输出。
- 同一 `callId` 的 active 卡只在本次调用在途期间有效；settle 后到 5 分钟宽限内只接受
  `receipt` 卡（历史展示），窗外按普通晚到供片拒绝。

### 5.3 原生 scope 读取条件

`readMekaSubmitScope(callId, sessionId)` 对流程卡只在同时满足以下条件时返回清单：

- 该调用尚未 settle、未 suspended、没有 `pendingAction`（乐观收起中）；
- 当前接受版本是 `phase:'user'` 且 `body.kind==='scope'`；
- 来源 owner 代次仍当前。

IPC 层（`ghosts:meka-submit:scope`）还要求受信主窗、当前焦点会话映射等于请求的
`sessionId`，且请求来自主壳窗口；不在当前任务视图时不暴露清单。清单只留在本机主进程
内存，不写历史、不推送、不进远程通道；换版时旧清单不可读。

## 6. 动作、确认与票据

- 派发顺序（`GhostCardActionDispatcher` → `index.ts` → `cardService.prepareMekaFlowAction`）：
  来源/owner 当前 → 调用在途（`settledAt===null`）→ 非墓碑 → `phase:user` →
  动作在**当前允许列表**（`ui.actions` + `choices.single` 行的 `actionId`）→ 动作修订
  `r<cardSeq>` 等于当前接受版本 → 无并发动作冲突。任一条不满足都返回失败
  （`meka-submit-confirmation-stale` 或 `unknown-card` 等），不给原因探测面。
- 通过后投递 `card-action`（含可选 `prompt`、`spawnCallId`）。声明式流程卡的**批准来源在投递前
  预登记**（`prepareMekaSubmitAction` 内的 `noteMekaAction`，TTL 120s），保证插件收到点击后立即
  回调 `approve` 时来源已可校验；投递成功后 `record()` 才消费这次点击（写入
  `lastAction {actionId, cardSeq}` / `pendingAction`、广播乐观收起并推进卡面世代）。派发失败
  不收起、不写 `lastAction`；renderer 显示 `mekaSubmitFlow.failed` 并恢复可点。旧 HTML 卡保持
  原行为：投递成功后才在 `record()` 内登记 `lastAction` 与批准来源。
- `choices.multi` 的确认动作带 `selection:true`：renderer 在派发前把当前勾选打包成
  `{selected:[optionId...]}` JSON 放进 `prompt`，宿主按普通动作校验并投递；因为仍是同一
  动作 id，乐观收起、失败回滚与换版失效规则不变。
- `choices.single` 的确定动作带 `choice:true`：renderer 派发的是当前选中行的 `actionId`，
  宿主按候选动作 id 校验（该 id 在 `allowedActionIds` 中）；footer 动作本身只承担
  「确定」语义，不进入点击校验。零选中时 footer 确定禁用。
- **scope「继续」禁用根因与修复（2026-12-01 迭代三）**：旧实现里插件在声明式 `fl:done`
  动作上按**持久化的旧 `selected`** 带 `disabled`；用户在宿主原生选择器里勾选后，插件
  下一版卡的旧账本还没更新，于是「继续」一直灰。修复：插件声明式路径不再给 `fl:done`
  带 `disabled`；宿主在 renderer 按本地勾选（`selection.canContinue`）裁决。旧 HTML 卡
  路径保留原语义（插件按持久化选择算 `disabled`），行为不变。
- 派发器在准备 action 前会调用 `reopenForAction`（旧 HTML 卡的「点击后重开更新窗口」）。
  对声明式流程卡，这里只允许**在途且 `phase:user`** 的条目清掉供片限速后返回，不改
  `reopenedAt`；已 settle / 墓碑 / 回执的条目直接返回，不复活可操作性。这条保证
  `prepareMekaFlowAction` 的「在途」判据仍然成立，且旧卡动作链不会通过 reopen 把墓碑变成
  可点卡。
- 确认/写入动作（动作 id 含 `cx`，例如 `m<runToken>:cx:r<seq>`）仍走宿主原生批次批准：
  `meka-submit-batch-approve` 收到 `{callId, runId, revision, summary, entries}` 后，
  宿主核对 `lastAction`（内存中的当前 run）、runId、来源、参数与 `revision`，再弹**一次**
  原生确认。`revision` 必须等于**被点击那张确认卡**的 `r<cardSeq>`（不是随后「正在确认 /
  正在提交」工作卡的新 seq）。
- **批次批准不再校验安装来源（2026-12-02 用户明确裁决）**：`MekaSubmitApproval.approve`
  在没有卡片 `noteMekaAction` 时，只要 `mekaSourceEligible` 认为来源是本机已启用、逻辑身份为
  `meka-submit` 的实例（含 packaged 版本里的 dev / 手动安装副本），就用 `runId + revision`
  合成 action 继续走同一套 revision/sender 校验与原生确认；
  `MEKA_BATCH_SOURCE_UNTRUSTED` 分支已删除，不再作为用户可见失败。`index.ts` 的
  `mekaIsDevPluginInstance` / `mekaLooksLikeDevInstance` 不再只看 `app.isPackaged` 或
  `ghost.manifest.id === 'meka-submit'`（dev 运行时 manifest 常是 `meka-dev-*`）；
  `mekaBatchExecutorIdentity` 不再要求市场身份，只要求「本机启用 + 版本满足」，开发运行时
  优先按逻辑 id 映射。
  **保护点改为**：原生确认框 + 精确执行计划 + P4/Git args allowlist（未知键 fail-closed）。
  **风险边界（如实登记）**：失去安装来源证明；本机任何已启用且自称 `meka-submit` 的副本都能
  发起批准请求，安全依赖原生确认框的真人点击。不能据此弱化确认框/计划/allowlist，也不能给
  其它插件补批次能力。
- **旧 packaged 宿主的单仓回退（2026-12-02，插件侧兼容）**：旧 packaged 宿主（当前用户运行中
  的 CindyMeka 旧 asar）仍会对批次批准返回 `MEKA_BATCH_SOURCE_UNTRUSTED` /
  `MEKA_BATCH_TARGET_UNSUPPORTED`（**新宿主已不再返回这两个 code**）。插件
  `flowHostBatchApprove` 把**单仓、非交棒**场景的这两个 code 当作 `unsupported`，回退到既有
  的「原生确认 → 一个 `executor-request`」链路（`flowExecuteLegacySingle`），让旧宿主也能
  完成单仓提交。**多仓或交棒仍 fail closed**（提示升级客户端、保留选择），不拆成多次确认、
  不绕过原生确认。
  口径：**新宿主的根修在 host（来源校验移除）；旧宿主靠插件单仓回退**——这是兼容降级，不是
  宿主安全门放宽，不能写成「正式包来源校验已放宽」。
- 单测：插件 `旧宿主单仓来源拒绝：退回旧原生确认链并完成单仓提交`（模拟旧宿主返回
  `MEKA_BATCH_SOURCE_UNTRUSTED`，断言一次原生确认、一个 `executor-request`、回执 completed、
  失败卡不出现该 code）；多仓/交棒的不支持路径仍由既有用例锁定。
- **展示 = 执行参数（2026-12-01 P1-1）**：原生确认弹窗里的每一项都由同一份执行参数
  （`mekaPlanLine`）生成；P4 `p4_submit` 与 Git `git_submit` 的 args 走 **allowlist**
  （`mekaOnlyKeys`），未知键直接拒绝整批批准，避免「弹窗没显示、执行时却带上」。提交信息
  `message` 也纳入展示（截断到 240 字、换行压成空格），既不能省略也不能只执行不展示；
  P4 允许 `mode/files/changelist/expectedReviewId/message`，Git 允许
  `instanceId/message/paths/submodulePath/submoduleTargetBranch/branch/type/expectedMergeRequestUrl`。
  单测：`ghostExecutorSlot.test.ts` 的「rejects executor args that the confirmation plan does
  not display」「shows the commit message in the plan it will execute」。
- 批准票据 15 分钟、单次消费、不跨重启；派发失败或执行失败不消耗票据；每步 `executor-request`
  仍核对精确 `args`、`targetId` 与批准编号。旧 HTML 卡的 `m<runToken>:cx[:<handoffRevision>]`
  批准链保持原语义（交棒世代校验、`lastAction` 不属于该路径）。
- 票据/动作记录只读内存中的当前 run，不再回读 SQLite 判断「这张卡是不是当前卡」。

## 7. 兼容矩阵

| 宿主 | 插件 | 行为 |
| --- | --- | --- |
| 旧 | 旧 | 现状不变（旧 HTML 卡位 + 180s 等待 + 旧批准链） |
| 旧 | 新 | 探测不到 `flowCard` → 旧 HTML 卡路径，与 0.19.0 一致 |
| 新 | 旧 | 没有 `ui.meka-submit-flow` → 旧卡位 / 回执 / scope 选择器路径不变 |
| 新 | 新 | 本文档流程 |

- 不新增 manifest 权限槽、不改已发布字段语义、不要求重装或重新授权；插件 `slots` 仍为
  `tool, confirm, network, card, session-context`。
- `choices` 正文只在新宿主 + 新插件（0.20.0 起）出现；旧宿主/旧插件仍把候选画在旧 HTML 卡
  或原 footer 动作里，宿主不尝试从旧卡识别候选。候选动作与 scope body 不并存
  （`scope` 与 `choices` 同一张卡只能出现一个）。
- 流程卡与非本机可写会话（手机 / IM / 远端观看 / 只读历史回放）不渲染宿主 footer，
  也不会恢复动作；持久化 HTML 在通用画布里只作静态内容展示。
- 旧 HTML 卡（包括升级前已落库的卡）继续由旧卡位与 `MekaSubmitScopeChooser` 渲染；
  设计、选择器与历史回执细节见 [Meka 提交卡位](../design-rules/meka-submit-composer-card.md)。

## 8. 失败降级

| 情况 | 宿主行为 |
| --- | --- |
| 载荷越界 / 字段矛盾 / 动作修订不匹配 / scope 未覆盖动作 id / single 候选缺 `actionId` | 整卡拒收并记日志，插件按旧 HTML 卡路径继续；不静默改卡 |
| `choices` 出现在 `agent`/`receipt`，或 `scope` 与 `choices` 并存 | 整卡拒收（回落旧 HTML 卡），不猜测优先级 |
| 声明式 `fl:done` 带 `disabled:true`（迭代三前的旧插件） | 宿主仍按插件声明渲染为禁用；这是旧插件的已知灰按钮来源，插件升级后消失。宿主不对声明式动作做「重算 disabled」的静默修正 |
| scope 勾选为空 | 「继续」/`primary` 按本地选择禁用；`cancel` 不禁用（可随时退出），`skip`/`back`/其他功能动作不受选择影响 |
| `choices.multi` 没有带 `selection:true` 的确认动作 | 宿主只渲染已声明动作（可能只剩返回/取消，无法收口）；合规插件在发送前就回落旧 HTML 卡 |
| 非 `submit` 调用、远程会话、脚本通道、无卡槽、未放行实例发 `ui` | 拒收（`meka-flow-not-submit` / `meka-flow-not-allowed`），不回显原因 |
| 同一 `runId` 的 `cardSeq` 不递增 | 拒收（`meka-flow-stale`），不替换当前卡 |
| 已 settle 后到达 active 卡 | 拒收（`meka-flow-settled`）；5 分钟内只接受 receipt |
| 已见过 receipt 后再发 active 卡 | 拒收（`meka-flow-receipt-terminal`） |
| 工具结束但流程仍 `phase:user` | 收墓碑（暂停文案、无动作），不恢复点击 |
| scope 清单读取失败 / 版本不符 / 非当前焦点任务 / 窗口或会话切换使 owner 代次失效 | renderer 显示「未能读取文件清单」并禁用批量动作（fail-closed），不让 footer 退化成直接派发插件动作；owner 代次在卡面接受时捕获，账号/窗口/会话变化后旧清单不可读，需插件按当前上下文重新出卡 |
| 点击过期 / 卡已换版 / 卡已墓碑 / owner 变化 / 投递失败 | 不收起卡，返回失败；renderer 提示失败并允许重试 |
| 批次批准参数含未展示键 / P4、Git 参数不在 allowlist / 提交信息 `message` 非法 | 整批拒绝（`INVALID_PARAMS` 或 `MEKA_BATCH_TARGET_UNSUPPORTED`），不弹原生确认、不执行；展示与执行必须同一份参数 |
| 插件 `/kv` 整包 >64KB（v1 `state` + v2 `flow` 共用 blob） | 插件先按 §4.1 自动压缩（终态摘要、超时非最新 active 收口、48KB 激进压缩、v1 僵尸清理）；仍超才返回 `STATE_TOO_LARGE`，details 带已清理结论与 `submit_cancel` / `submit_prune` 出口，本次不写入、不覆盖原账本。v2 未收口默认保留；只有比最新 active 早 30 分钟的非最新 active 会被自动收口为 cancelled 摘要 |

## 9. 验证现状与未验证项

实现批次提供的证据，以及本次文档同步的定向实跑（**不代替交付门禁**）：

- Host 单测：`apps/desktop/src/main/cindy-brain/__tests__/mekaSubmitFlowCard.test.ts`
  **17 例**（载荷校验：基础 user、choices single/multi 与非法形状、footer `role`/`choice`
  拷贝与未知 role 拒绝、intent/prompt 上限、修订/phase 矛盾、dev 批次合成动作；服务状态机：
  接受/视图/过期动作、choices 行动作不进 footer 也可派发、乱序拒绝、结算墓碑、迟到回执、
  scope 可读条件、非 submit 不建流程、agent 态不墓碑、dispatcher reopen 后仍可派发 /
  墓碑不复活、标记顺序，以及 **P0「记录上一张卡点击后，下一世代 user 卡仍可派发」**
  「keeps the next user generation actionable after recording the previous click」）；
  `ghostExecutorSlot.test.ts` **15 例**（含 P1-1 的两条批准展示用例：
  「rejects executor args that the confirmation plan does not display」「shows the commit
  message in the plan it will execute」）；`cardService.test.ts` 41 例与
  `cardActionDispatch.test.ts` 26 例保持通过。
- Renderer 定向单测：`MekaSubmitFlowCard.test.tsx` **18 例**（本轮新增「keeps six
  right-side role actions direct next to cancel」；含 role 固定位排序/cancel 零选中可点、
  single 本地单选 + footer 确定、单候选/`selected` 预选、scope 建议默认勾选与手动取消、
  multi 勾选打包、prompt 输入槽）；实现批次此前记录的定向集 **66 例（含旧 HTML 路径 18）**
  中其余文件未在本轮重跑，本次文档同步复核的 5 文件合计仍为 **58 例通过**。
- Renderer 卡位投影回归（2026-12-02 残留卡修复）：`ghostCardStore.test.ts` **24 例**。
  新增用例「empties the dock after a handed-off run resumes on a new callId and receipts」
  用真实 `ingestCardPush` 载荷复现交棒后 resume 换 `callId` 的顺序（旧 `callId` 的
  `phase:'agent'` 卡 → 新 `callId` 的 `receipt`），断言 `projectMekaSubmitFlows.active`
  收起、旧 HTML 兜底投影 `projectMekaSubmitCards.active` 也不接回旧卡。同一用例在修复前
  的「只挑非回执卡」规则下失败。真机 session `2009a733…` 修复前 DOM 固定显示
  「第 2/4 步 · 选择改动范围 · 已交给 Agent，等待处理」，修复后同一会话只剩两张
  `receipt` 流程卡（`artifacts/meka-stale-card/`；先经 renderer 热更新验证，再在
  重启后的 dev 实例按持久化卡重建复核，旧 `callId` 的 `agent` 卡仍在库中但不再出现在卡位）。
- 单页夹具（真实 renderer 组件 + 真实净化 iframe；插件载荷由 fixture 构造，main 校验/
  动作门禁/持久化不覆盖）：迭代七在 900×720、Light/Dark 下重跑
  `flow-user-html,flow-user-scope,ticket-choices` → **6/6 通过**
  （`artifacts/ui-check/meka-submit-dock-pZrd8C`，commit `dadda08dae` dirty，zh-CN）。
  本轮高度断言改为「内容自适应：≥ 160 且不超过 48dvh/440 上限」，不再要求精确等于固定高度；
  `flow-user-html` footer 为 6 个按钮（取消 + 5 个右侧）、`flow-user-scope` 为
  `暂不提交 / 跳过此仓库 / 上一步 / 确定`、`ticket-choices` 点行只高亮且「确定」零选中禁用。
  富文本确认/回执卡另有预览图 `artifacts/ui-check/meka-rich-preview.png`。迭代五的
  `meka-submit-dock-B8NmzV` 6/6 与迭代三的 8 case × 3 视口 48/48（`BfzyxT`）保留为历史矩阵
  证据；详见 [设计证据](../design-evidence/2026-12-01-meka-submit-flow-card.md)。
- 插件侧证据（插件仓自述 + 本次核对产物）：`meka-submit@0.20.0` **313 测试**通过，覆盖
  声明式载荷、cardSeq、动作修订、prompt/intent/selection/choice/role、choices single/multi、
  旧宿主回落、点击不返回、交棒返回、receipt 先于返回、Agent 建议预选、终态立即压缩、
  v1 僵尸清理与 v2 active 草稿 30 分钟自动收口、评审人 >3 位拒绝并停在原步骤、仓库单位/
  跳过与富文本确认/回执、旧 packaged 宿主单仓回退；`main.js` **877,966 字节**，SHA-256
  `7400FED34BA17D62B3647C965B996C80A518003976C01DE1B1737C2A941F7B9B`（构建产物，
  本次按文件读取核对；历史旧值 877,635 / 4D7BB066…、864,217 / 7130522A… 仅作记录）；
  `check-module-layout.mjs` 通过。
- **真机 E2E（2026-12-01 迭代五，口径已按交付审查修正）**：
  - **P4 写入成功过一次（P0 修复前）**：dev Desktop 真实会话（session `ef977d8e`）走完
    ticket → scope → reviewers → confirm → **native confirm** → executor；P4 新建 CL
    **6531353**（只含 `Assets/Editor/SkillEditor/Skill/Editor/Audio/AudioGroupItem.cs`，
    default 从 10 降到 9，其余 9 个未动）、P4 Code Review **#6531354**
    （https://p4swarm.xindong.com/reviews/6531354，评审人周文康）、工单追踪已登记。
  - **P0 修复后**：在 dev 实例重跑 **ticket → scope(仓1) → scope(仓2) → reviewers →
    confirm**，确认卡正常出现（未点最终提交，随后点「暂不提交」）；证据截图
    `artifacts/meka-submit-e2e/p0-confirm-card.png`。
  - **不能写成「完整 submit-through-native 已在新代码重跑」**：修复前的那次 P4 写入不能当作
    修复后验证；修复后只验证到确认卡出现，**完整 submit-through-native 未在修复后重跑**
    （避免重复 P4 写入）。用户截图里出现的 **#6533100 是用户环境事件，不是本仓实机步骤**，
    不得写成本轮验证。
- i18n：`mekaSubmitFlow.*` 仍为 **17 key × 12 locale**（迭代三/五未新增 key；沿用
  `choicesLabel` / `choicesEmpty` / `selectedCount` / `confirmSelection` 与
  `chat.mivoAction.*` 输入槽文案），`pnpm check:i18n` 通过。

**已知未验证**：

- 真实 dev 会话：P4 单文件成功写入发生在 **P0 修复前**；修复后只验证到多步流程的确认卡
  出现（未点最终提交），**完整 submit-through-native 未在修复后重跑**；同一运行内多步点击、
  会话 running、交棒后同轮接力、Git 仓库批次、多仓库/多评审人/失败回滚仍未逐一验证。
- 真实原生批次批准只在 **dev 宿主**跑通；2026-12-02 已按用户裁决**移除安装来源校验**
  （正式包也接受本机已启用、逻辑身份为 `meka-submit` 的副本），因此**打包版真实 E2E /
  正式包来源路径未复验**；保护只剩原生确认框、精确执行计划与 args allowlist。
- 仓库单位/跳过与富文本确认/回执卡只由插件单测 + 单页夹具验证；**多仓库真实 P4/Git 批次、
  同根多 CL、按仓库组跳过、失败/取消回执的真实文案与高度**未实机验证。
- 旧 packaged 宿主的单仓回退只有插件单测（模拟 `MEKA_BATCH_SOURCE_UNTRUSTED`），**没有在
  真实旧 asar 上联调**；多仓/交手的 fail-closed 分支也未在旧宿主实机验证。该回退只是兼容
  降级，不能当作正式包来源校验放宽。
- 真实 Host 重启 / 历史回放 / 跨会话切换时的墓碑与回执：真机观察过「等待期间重启 Desktop
  后重新发起流程正常」「Agent 回复期间停止 → 输入队列暂停 → 继续发送后新卡出现」，但
  **卡片历史回放、跨会话切换的墓碑状态**仍未系统验证。
- 11 种语言目检与各语言窄窗排版：ui:check 只跑 zh-CN；其余 locale 文案已齐 17 key ×
  12 locale，但未目检（choices 长 label/detail、role 固定位文案在 ja/ko/de 的截断尤未看）。
- 迭代三/五的真机反馈项只做了局部夹具：footer 多按钮直出、scope 相对路径、建议默认勾选
  已在真机 E2E 的流程里出现但未逐项截图核对；Agent 建议预选的命中效果未用真实 hints 验证。
- 旧 HTML 路径的取消文案与 `fl:done` disabled 语义只由旧夹具/旧单测覆盖，本轮**未重跑**
  `legacy` 单页用例；升级前已落库的旧卡未实机打开。
- 插件 `/kv` 64KB：真机已观察清理后 12 个旧 active 降到 2 个、新提交可写；**修复后的
  多会话 30 分钟自动收口未做长时复测**；真实 Host 的 `/kv` 413 与 v1 旧账本样本仍未联调；
  facts 绝对路径体积问题明确**未实施**（见 §4.1）。
- 取消/终态回执仍留在 `MessageStream` 历史、随历史滚动（输入框上方只固定活动卡），
  本项**未改**。
- macOS / Linux 实机、手机 / IM / 远端观看端——**未验证**，且本版不新增跨端字段。
- 完整交付门禁（`test:unit:related`、涉及包 typecheck、`check:test-hygiene` 等）
  由集成批次统一执行；本次文档同步只跑文档 / i18n 检查。

**文档同步时核对到并已在当日修复的接线缺口（2026-12-01）**：

1. **流程卡点击没有走到 `prepareMekaFlowAction`**：`cardActionDispatch.ts` 在任何卡片点击
   派发前先 `reopenForAction(callId)`，原实现会把在途条目标成 `reopenedAt=now`；而
   `cardService.prepareMekaFlowAction` 明确拒绝 `reopenedAt !== null`。已修复为：flow 卡在
   在途且 `phase:user` 时只清 `lastAcceptedAt`、不置 `reopenedAt`；settle / 墓碑 / 回执
   不复活（`cardService.reopenForAction`，由 `mekaSubmitFlowCard.test.ts` 的
   “keeps an in-flight flow actionable across the dispatcher reopen…” 用例锁定）。
2. **新流程 scope 正文取不到清单**：`index.ts` 原先只在顶层
   `card.ui.kind === 'meka-submit-scope'`（旧卡）时采集数据 owner 代次；现已同时识别
   `ui.kind === 'meka-submit-flow' && body.kind === 'scope'`，flow 卡会保存
   `scopeOwnerCurrent`，`readMekaSubmitScope` 对 flow scope 生效。host 侧 scope 单测已覆盖；
   迭代五真机 E2E 已在同会话读到 scope 清单，**窗口/会话切换后 owner 失效的 fail-closed
   仍未实机验证**。

**仍未覆盖（已知限制）**：

- **PSB 结算后的卡片点击授权**：`prepareMekaPsbCardAction` 依赖净化 HTML 里的
  `data-ghost-action="<id>"` 属性，声明式卡正文不含该属性。新流程的卡片点击都发生在在途
  `submit` 调用内，等待期间 PSB 读取可靠在途调用通过；结算后卡是墓碑、没有动作，因此本版
  不覆盖「结算后点击」的 PSB 授权路径。涉及 WL-27.1 的后续验证，不能写成已支持。
- **dispatch 集成接线没有专门的端到端单测**：修复由 `GhostCardService` 层用例 +
  `cardActionDispatch` 既有用例分别锁定，尚未有一条从 renderer IPC 到 `sendToGhost` 的
  flow 卡点击用例；这属于集成批次的范围。

迭代五已真机跑通一条 P4 单文件成功路径（§9），但上述限制与未验证项完成前，不得对外宣称
「两态流程卡端到端已完成」；可按本文件验收的是卡面契约、宿主状态机单测、单页夹具范围内的
可见行为，以及 §9 记录的那一条真机链路。
