# 插件运行时安全与存量兼容（红线）

> **读取时机**：修改 `.cindy` 插件运行时、沙箱、权限、receipt、manifest 或安装布局之前
> **适用路径**：`apps/desktop/src/main/cindy-brain/**`、`apps/desktop/src/main/plugin-*/**`、`packages/plugin-protocol/**`

- **存量插件兼容 = P0**：用户升级后什么都不做，已装/已批准/已启用插件必须照旧可用。新增字段/校验必须提供旧 receipt backfill 迁移与旧布局 fixture 升级测试，不得把“老数据缺新字段”当篡改拒绝。
- 新增运行时插件能力须为跨 Harness 基准能力并进权限投影；改插件基座的 PR 须白名单放行人明确 Approve。
- 插件宿主工具的批准凭据（receipt）须当次读盘校验，优先读目标实例。跨 `await`、执行写入或变更、返回结果及延迟投递时均重新读盘，校验不通过即拒绝。只可在同一无 `await` 的同步段内复用已验明的凭据；禁止跨调用缓存或以 mtime 替代校验。

## Meka 插件边界

- Meka 独立市场保留自己的渠道、版本基线、来源展示和下载规则。随安装包分发的是默认插件清单，包体从 Meka 市场下载并走原校验。客户端忽略服务端 `defaultInstall`，尊重用户卸载，扩权更新待确认（[白名单](meka-whitelist-verification.md) WL-28）。配置与 Host 镜像的上游版本基线需同轮更新。MCPRouter 槽位走固定路由与 Host 鉴权注入；PSB 测试主机只可通过启动期白名单覆盖。见[插件分发](plugin-distribution-and-version-compat.md)、[MCPRouter 能力](mcpr-plugin-capability.md)及 [PSB 宿主接入](meka-psb-host-access.md)。
- 市场解析与 JWT 签发分层。Meka 详情可读 `public`／`personal` 的 `oidc-token` manifest，签发仍要求 Host 核对已批准实例及企业身份。授权写入复用与 receipt 指纹一致的技能快照；仅在缺失或不匹配时从当前安装目录重建，不要求为单次任务批准重装插件。见[白名单](meka-whitelist-verification.md) WL-27。
- Meka 批次提交只接受本机启用的逻辑 `meka-submit` 实例，确认由宿主展示并匹配实际执行参数，以 revision 防止过期授权复用。旧宿主的单仓非交棒回退、多仓与交棒的失败关闭、动作和账本契约见[宿主提交](meka-host-submit.md)和[提交流程卡](meka-submit-flow-card.md)。
