# 远程连接与手机端适配

> **读取时机**：修改 device-link 重试/超时/断链恢复或跨设备执行路径之前
> **适用路径**：`packages/{device-link,remote-file-service,maker-remote-ssh}/**`、`apps/desktop/src/main/device-link/**`、`apps/mobile/src/device-link/**`、`apps/harmony/entry/src/main/ets/services/{workspace,homeDevices,groupChats,companions,roomActions}.js`

- **故障半径原则**：被控端一条 relay 服务同账号全部控制端，单 peer 或单请求故障严禁强拆整条共享连接；恢复动作半径必须 ≤ 故障半径，扩大半径须有多控制端零感知用例证明。
- **发送前恢复单设备链路**：`DeviceLinkClient.needsLinkRecovery` 识别曾协商可靠传输但发送未就绪的设备，也覆盖已离线、无保留直连且旧就绪状态尚未由新握手确认的同账号 V1 对端。下一次有授权的请求或订阅发送前，复用该设备已有的单飞 `link-open` 握手；不重开共享中继、不重放已写出的请求。未建链、仅 legacy 或用户已显式关闭的设备不走此恢复路径。
- 控制端展示执行端事实（“已收到”≠“已完成”）；SSH/远程路径按实际执行机解析。
- **新用户默认允许同账号控制**：只有全新的个人桌面资料目录（不存在或只有 Electron 单实例锁文件）在首次启动时写入 `remoteControlEnabled: true`；云主机由实例默认负责。资料目录已有任何文件、设置文件已存在，或同一父目录下已有其他地区或旧品牌的资料目录，都按老用户处理，不改动其设置。代码默认值仍为关闭。
- **远程消息回执丢失**：桌面和手机的「重试」一次完成核对与必要的补发。沿用同一设备、任务和 `clientId`，已经接收、正在处理或已撤回时不重发。对本次发送因短暂断线而未确认的消息，支持幂等入队的执行端可自动恢复。未协商幂等时，手动重试也要先查到明确的历史缺失和同一连接下无占用的队列，查询超时不算缺失。
- **定时远程选模**：仅调度上下文中的 `setModel` 在本地 Device Link 明确返回 `BACKPRESSURE` 且 `inFlight === false` 时，才在可取消的 500 ms 等待后补试一次。暂停或删除只取消尚未写出的等待；已排进可靠队列且未写出时保留原序号为空占位，已写出的请求继续结算。不重试手动调用、整轮、正文或交付未知的请求。只复用已就绪的链路，不等上线、不重建或换传输；共享模型切换失败后的原模型授权恢复不继承取消的调度上下文。

## Meka 远程执行与模型选择

- 本机 Agent 的回环 HTTP 隧道必须经 `listenOnFetchSafePort` 绑定。命中 Fetch 禁用端口时释放后重绑，耗尽预算返回结构化错误。控制端、测试和实际 Agent 共用这一入口。
- `psb:` 与 `mcpr:` 是独立传输种类。远端模型选择保留精确来源、线路和档位。内置 Meka Codex 只对已选定工作区的本机 PSB 场景显式提供，已有任务用当前会话归属、工作区占用与输入可用性准入；未知时保留原绑定。SSH、其他电脑、访客和 MCPRouter 不扩用这项入口。准入由 Host 校验，renderer 不增设第二套过滤。详见[远程模型路由](remote-model-route.md)、[模型供应](meka-model-supply.md)与 [PSB 产品规则](../product-rules/psb-remote-workspace-sessions.md)。
