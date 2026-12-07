# 第十轮上游同步（2026-12-07）

`origin/main` → `meka/main`。最终代码 HEAD 为 `ed9e000b89`。本轮登记见[迁移总账](xdmaker-meka-to-cindy.md) §11.53。

## 1. 基线与冲突

| 项目 | 端点与增量 |
| --- | --- |
| 合并前 `meka/main` | `6e4646e68f`。相对第九轮 `6b28f8b8ed` 的真实增量为 24 提交，321 文件（+62,438 / −3,517 行） |
| 上游 `origin/main` | `52c5547b5b`。相对 merge-base `a53521456b` 新增 978 提交，7,698 文件（+881,280 / −205,586 行） |
| 冲突 | 203 路径（169 `UU`、4 `AA`、7 `DU`、23 `UD`），由 8 路 Orca Worker 按零重叠路径分工处理 |

## 2. 提交链

五个提交均带 DCO 签名。

| 提交 | 父提交 | 收口内容 |
| --- | --- | --- |
| `846652cf24` | `6e4646e68f`、`52c5547b5b` | 双父合并，使用 `--no-commit --no-ff`，未使用 `-X ours` 或 `-X theirs` |
| `3b691aac0e` | `846652cf24` | 85 文件。全仓类型检查、#15681 AST 守卫、WL-26 残留、插件基线 `0.1.160`、CI 路由、i18n 术语 |
| `f7c2ea706c` | `3b691aac0e` | 20 文件。Host 模块边界解耦、DESIGN 阴影／行高／Dialog 守卫、DB 顺移测试 |
| `b9fe01712c` | `f7c2ea706c` | 12 文件。三条共享 IM／Hook 路径改走 `ImRuntimePorts`，Node Host 的 3,813 个输入中 Electron importer 为 0，品牌与跨区测试对齐 |
| `ed9e000b89` | `b9fe01712c` | 40 文件。恢复 Pi 零工具 server 不变量，统一深链 `allAcceptedDeepLinkSchemes`，MCP 预算压缩守住 120 KB，收口 `packagedResourceDeclarations`、`i18nCompleteness` 的 4 个键与 `zh-TW`，修复跨平台测试 |

## 3. 关键决策与边界

- **Drizzle 顺移 +4**。已冻结的 `0000`–`0174` 逐字节保留。上游 `0171`–`0176` 的 6 个 SQL、5 个 companion 顺移为 Meka `0175`–`0180`，并接续 journal 和 snapshot。实跑 `validate-migrations.mjs` 7/7、`migrationReplay` 42/42。见[数据库与 Migration 安全](../dev-rules/database-and-migrations.md)。
- **Condition B+ 文档精简（#15681）**。采用上游精简结构。根 `AGENTS.md` 为 2,449 B、13 条，上限 2,500 B、15 条。逐篇审计 23 篇 `UD` 文档，接纳删除并将 Meka 独有规则集中到存活专题。
- **WL-26 客户端日志边界**。清除 7 个 `DU` 文件、孤立的 `LogUploadPreviewDialog.tsx`、`startupDiagnostics` 补传断言和 30 个预览 i18n 键。接纳上游 #15622 `PhoneDiagnosticCard` 与 #14276 `read_host_logs`。前者经用户当次确认以普通聊天附件交付，后者按需读取本机或同账号在线电脑的脱敏主日志。两者均无 SLS 上报。见[日志与脱敏](../dev-rules/log-upload-and-redaction.md)。
- **插件市场同步基线**。版本 `0.1.160`，上游提交 `52c5547b5ba02cb104d25c721be07d64ba4d1d1f`，同步日 `2026-12-07`。`api.desktop.ts` 接入 `pluginClientVersionReader('cindy')`，保留 `6e4646e68f` 的版本读取语义。见[插件分发与版本兼容](../dev-rules/plugin-distribution-and-version-compat.md)。

## 4. 实跑结果与未验证项

**阶段 A · 结构审计。** `audit:merge` 的 `blockers=0`。22 条 `DROPPED` 逐条核实为预期，包括 WL-26 退役 4 条、`ipc-errors.ts` 单表派生 1 条、`permissionInteractionPause.test.ts` 重构 1 条和 Condition B+ 精简 16 条。

**阶段 B · 静态与类型门禁。** 12/12 静态门禁通过。

| 类别 | 实跑通过项 |
| --- | --- |
| 数据库与本地化 | `validate-migrations` 7/7，`check:i18n` 22,947 键，`check:i18n-glossary` |
| 设计、品牌与端点 | `check:design-inventory`、`check:brand-terminology`、`check:endpoints` |
| 文档与架构 | `check:dev-docs` 15/15，`check:engineering-guards` 12 项 strict 零违规及 8 项 ratchet，`check:host-channels` 1,849 通道 |
| 技能、测试卫生与设置搜索 | `check:built-in-skills`，`check:test-hygiene` 489 文件，`check:settings-search --merge-parent` |

全仓类型检查 6/6 门禁通过，覆盖 Desktop 四分片、Host、Cindy Headless、Mobile 与 39 个 `packages/*`。

**阶段 B · 测试轨。**

| 测试轨 | 实跑结果 |
| --- | --- |
| `test:runner` | 1,023/1,023 通过，0 失败，另有 21 项跳过 |
| WL-26 专项 | 10 文件，273/273 通过 |
| `test:guard` | Desktop 150 文件、Mobile、`maker-core` 均通过 |
| `test:db` | 166/167 文件通过。剩余为第九轮已知的 Windows `zh-CN` ICU `localeCompare` 环境项 `botRemoteEditors.test.ts` |
| `--tier unit` | 在 `b9fe01712c` 完成一轮，29/34 workspace 一次通过。随后在 `ed9e000b89` 修复 25 项产品或跨平台回归，定向复验全部通过。最终 HEAD 未重跑整个 unit tier |

本机 unit 仍有 Windows 环境项未通过。非管理员文件 symlink `EPERM` 有 10 例（初跑 9 例，另有 `discordMcpServer.test.ts` 1 例）。`apps/host` 另有 3 例 Windows symlink `EPERM` 和 1 例 Windows `batch6a` 冒号路径用例。

**阶段 C · 待验收。** 实机 GUI、smoke 和正式签名打包均未执行，待维护者在本机或 CI 验收。记录时尚未推送 `origin/meka/main`。
