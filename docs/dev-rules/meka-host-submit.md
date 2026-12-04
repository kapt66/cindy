# Meka 宿主提交流程

> **读取时机**：修改 Meka 原生提交的状态、输入、底卡、执行、PSB 客户端或插件退役路径之前
> **适用路径**：`apps/desktop/src/shared/mekaHostSubmit.ts`、`apps/desktop/src/main/meka-submit/**`、
> `apps/desktop/src/main/meka-psb/mekaPsbSubmitClient.ts`、
> `apps/desktop/src/main/meka-psb/__tests__/mekaPsbSubmitClient.test.ts`、
> `apps/desktop/src/main/mcp-integrations/meka-runtime-mcp.ts`、
> `apps/desktop/src/main/mcp-integrations/mekaSubmitMcpProvider.ts`、
> `apps/desktop/src/main/mcp-integrations/__tests__/mekaSubmitMcpProvider.test.ts`、
> `apps/desktop/src/main/cindy-brain/mekaSubmitFlow.ts`、
> `apps/desktop/src/renderer/components/chat/MekaSubmitComposerCard.tsx`、
> `apps/desktop/src/renderer/components/chat/meka-submit/**`、
> `apps/desktop/src/renderer/features/meka-submit/**`

## 职责与唯一状态

Meka 提交流程由 Desktop Main 的独立提交域管理。宿主收集工作区事实、保存草稿、接受用户决定、
执行 P4 或 Git 写入、登记关联结果并形成回执。模型只提供提交意图和建议。底卡、手机、执行窗口和
`meka_submit_status` 都消费 [`MekaHostSubmitRunView`](../../apps/desktop/src/shared/mekaHostSubmit.ts)。
Main 按账号、执行端、任务和 run 校验访问，使用单调递增的 revision 发布变化。消费端忽略旧 revision。
状态读取从已有 run 取快照。需要刷新外部事实时走显式动作，并把结果合入同一 run。

### 工具、底卡与执行

- `meka-runtime-mcp` 提供 `meka_submit_open`、`meka_submit_status` 和 `meka_submit_update`。
  打开工具返回已受理的 run（可处于 `collecting`），后台继续收集。读取和更新也直接返回当前快照。
  卡片等待、评审人确认和执行均可跨 Agent 轮次，工具调用无需挂起或定时轮询。
- 工具挂载按宿主提供的 Meka 项目或 PSB 远程会话身份同步判断。Claude Code 将宿主已校验的
  `remoteHostId` 传给 MCP provider，PSB 会话通过现有 Claude 隧道访问 Desktop Main 的工具。
  工具发现优先复用可信会话上下文，缺少路由身份时异步查询数据库。PSB 调用异步核对原账号数据库的
  会话记录。账号切换或 DB 查询失败时，拒绝本次调用，
  其他会话可继续使用各自的工具。状态读取兼容压缩恢复后的精简目标，并保留已完成的产物和部分回执。
  Claude 隧道只声明已连通反向代理的服务器；普通 SSH 不声明隧道 shim。重连时按
  [Claude 隧道 MCP 挂载契约](protocol-compatibility/meka-claude-tunnel-mcp-attach.md)协调存量 Query。
- 底卡一屏显示预填工单、各目标范围、评审方式、评审人和摘要。信息齐全时可直接确认，缺项可展开编辑。
  评审候选和新建／追加决定随 `targetKey` 保存。主仓等待子仓合并时，同一目标记录所依赖的子仓路径、
  可确定的目标键和等待原因。Main 校验实际仓库、完整相对路径集合及用户提交时看到的 revision。
  展示用的绝对路径不能作为授权依据，跨端只发送操作必需的字段。
- MCP 更新可提供建议的工单、按目标列出的文件和评审人。`resumeToUser` 显式结束 `agent_assist`，
  恢复用户操作，提交仍等待用户确认。确认与重试从经过鉴权的用户动作进入 Main，由同一执行任务承接。
  Main 验证发送来源和会话归属后，以当前 revision 锁定范围、工单、去向、评审人和提交信息。
  重复点击和多端并发只能取得同一次执行。执行窗口显示真实进度和终态，关闭窗口后可重开查看同一任务。
- 手机消费宿主版本化的状态，经现有远程边界请求动作。文件路径、仓库和执行身份由实际执行端解析。
  本文不新增 Device Link wire 字段或 IPC 放行策略。接线遵循[远程与手机适配](remote-and-mobile-adaptation.md)
  与[协议兼容](protocol-compatibility.md)。

## PSB 边界

[`mekaPsbSubmitClient.ts`](../../apps/desktop/src/main/meka-psb/mekaPsbSubmitClient.ts) 是提交域的台账客户端。
它复用现有 PSB 部署和 `<orgSlug>:meka-submit` Connection audience。地址、身份、令牌和请求头由 Main 管理。
响应按固定 schema 投影，重定向和凭证反射均拒绝。401 失效当前身份的缓存，由后续显式操作重新取令牌。
一次客户端调用至多发一次 PSB 请求，读写都受取消、超时和响应字节预算约束。
确认时 Main 捕获不可变账号范围。每次 PSB 写入必填 `expectedScope`，批次复用同一份快照。
账号、身份代次、membership、组织或部署发生变化时，由客户端在签发和请求前拒绝。
恢复结果未知的运行时，`getSubmission` 携带原确认快照执行只读核对。
PSB 线路允许省略登记评审人或传至多 20 人。1–3 名程序职能评审人的产品要求在宿主提交引擎确认时校验。

| 业务 | PSB 方法与路径 |
| --- | --- |
| 当前身份 | `GET /api/auth/me` |
| 能力与契约 | `GET /api/submissions/capabilities` |
| 工单详情、分页列表 | `GET /api/submissions/:jiraKey`、`GET /api/submissions` |
| Jira 搜索、程序职能通讯录 | `GET /api/submissions/jira/issues?q=…`、`GET /api/people?discipline=program` |
| 创建或取工单 | `POST /api/submissions` |
| 登记评审或 MR | `POST /api/submissions/:jiraKey/artifacts` |
| 刷新台账观测 | `POST /api/submissions/:jiraKey/refresh` |

列表只开放提交流程使用的筛选和分页字段 `q`、`provider`、`assignee`、`review`、`stale`、`page` 和 `pageSize`。
PSB 同时服务提交、工作区等业务。取数按草稿启动、查询和刷新触发，状态订阅和打开执行窗口复用已取快照。
单个提交任务的取消只收口它自己的请求。PSB 响应异常不重启其他业务连接。
既有插件和其他 PSB 业务的授权边界见 [PSB 宿主接入](meka-psb-host-access.md)。

## 幂等与恢复

- 按目标记录不可逆执行的开始和结果。已完成的目标保留标识与回执，失败重试只处理尚未成功且结果已知的目标。
  需要先合并子仓的目标保持 `waiting_dependency`，显式复核后才能推进。
- 执行结果未知时进入 `outcome_unknown`，先通过只读事实核对远端真实状态。停止界面、请求超时以及中途退出
  均不构成未执行证据。已派发的 PSB 400、409、422 和 5xx 也可能发生在部分写入之后。刷新返回 200 后
  仍须检查台账新鲜度、工单和 artifact 的观测时间、错误、已知状态标记及提交标识，才可采信核实结果。
- Main 按 run 和目标锁定单飞、状态核对与恢复。同一笔 PSB 登记复用 `idempotencyKey` 去重事件。
  复用已有 artifact 时，PSB 仍可更新评审人。外部提交与台账登记分别保存结果，登记待补时保留 artifact，
  核对后补登记走原目标且无需重新执行 P4 或 Git。
- 普通草稿可取消。已有外部写入的运行如实保留已完成目标与部分回执。恢复、取消和标记终态需重新验证账号
  与当前执行状态。

## 模块布局与 M3 退役

`main/meka-submit/` 持有编排、状态和执行，`main/meka-psb/` 持有台账 HTTP 边界。Desktop Renderer
使用原生底卡和执行窗口。共享 DTO 只表达业务事实和动作，不保存 Connection 身份、批准凭证或请求原文。

在 M3 验证新入口可端到端覆盖 P4、Git、多目标、移动端同步和故障恢复后，统一退役旧提交插件的工具发现
和声明式等人卡、交棒桥接及旧批准装配。退役前保留旧草稿和历史回执的读取与明确收口入口。未核实的
旧写入继续按结果未知处理，不能转成新写入。清理只涉及旧提交专用路径，通用插件运行时、其他执行器、
PSB 业务及远程工作区仍走各自既有入口。
