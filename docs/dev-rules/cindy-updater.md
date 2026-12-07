# cindy-updater 高风险模块（红线）

> **读取时机**：修改自动更新服务或统一下载器传输/重试/超时逻辑之前
> **适用路径**：`apps/desktop/cindy-updater/**`、`apps/desktop/src/main/downloader/**`、`apps/desktop/src/main/update*.ts`

修改自动更新链路或下载器前必须先取得仓库维护者明确确认（#10938）。

## Cindy Meka 更新边界

- 安装身份为 `CindyMeka`，更新渠道固定为 `cindy-meka`，登录时选择服务区不改渠道。应用与 Agent 运行时共用 CDN 根地址，优先 `XDT_CDN_BASE_URL`、启动清单非空 `cdnBaseUrl`、构建时烘焙的 `VITE_ENDPOINT_MANIFEST_BASE_URL`。Meka 的公开清单有意留空 `cdnBaseUrl`，最后一级必须仍指向批准的 Meka 发布根。见[发布约定](../migrations/cindy-meka-release.md)与[白名单](meka-whitelist-verification.md) WL-6.5。
- Windows 解包后、备份和替换前验证 ZIP 根目录包含指定的非空普通主程序。成功替换后以 updater 自身令牌启动，令牌编排不得触发回滚。仅新进程启动验证通过后才 best-effort 刷新 Shell 关联及图标缓存。热更由旧版 updater 执行，验收须从具备刷新能力的版本更新到更高版。
- 同版本自动 apply 的次数上限跨重新下载保留，耗尽后引导手动安装。Agent 和设置页共用更新结论，安装与自动安装经宿主确认，主进程可见文案使用 `BRAND_NAME`。修改 Windows 安装器时验证 Rust release 构建与 `check-windows-installer.mjs`。
