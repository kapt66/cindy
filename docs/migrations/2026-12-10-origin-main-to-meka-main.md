# 第十一轮上游同步（2026-12-10）

`origin/main` → `meka/main`（当前集成工作分支 `cindy/earnest-wozniak`）。本轮登记见[迁移总账](xdmaker-meka-to-cindy.md) §11.55。

## 1. 基线与冲突

| 项目 | 端点与增量 |
| --- | --- |
| 合并前 `HEAD`（与 `meka/main` 对齐） | `de9eb864787fd9b5572c8af9109bf1b8a7fbe263` |
| 上游 `origin/main` | `d84f8278c1666f9738c0b2aeb2e73b7dda4c50bf`（相对 merge-base `52c5547b5ba02cb104d25c721be07d64ba4d1d1f` 新增 721 个提交，含 `#16487` 全仓零普通注释清理与门禁） |
| 冲突 | 450 路径（420 `UU`、1 `AA`、28 `DU`、1 `UD`），由 6 路 Orca Developer Worker 按零重叠路径并行解决，未使用 `-X ours` 或 `-X theirs` |

## 2. 关键决策与边界

- **Drizzle 顺移 +4 与 P0 外键保护**：冻结 `0000`–`0174` 与既有的 Meka `0175`–`0180` 逐字节保留（含恢复 HEAD 的 `0177_snapshot.json`）。上游新增 `0177_review_start_receipts.{sql,ts}` 与 snapshot 顺移追加为 `0181_review_start_receipts`，对齐 `reviewStartReceipt.test.ts` 与 `migrationReplay.test.ts`。同步在 `localDb/migrate.ts` 为包含 `0091` 的迁移批次补齐外层事务前关闭外键、提交前执行 `PRAGMA foreign_key_check` 违例回滚、以及 `finally` 恢复外键的 P0 防数据丢失守卫。实跑 `db:validate` 7/7、`migrationReplay` 42/42。
- **全仓零普通注释（#16487）**：对 450 个冲突路径逐一清理普通注释后合并，并对 826 个未冲突的 Meka 存量文件运行 `strip-ordinary-comments.mjs --write`。同时在 `scripts/shared/comment-policy.mjs` 的 `SKIP_PREFIXES` 中补齐 `.gitignore` 内的 5 个本地下载 Agent CLI 二进制目录（`apps/{claude-code,codex,codex-package,pi,ripgrep}-bin/`），消除本地下载二进制触发的误报。
- **WL-26 客户端日志边界**：清除全部 28 个 `DU` 文件及上游新增的 Desktop / Mobile SLS 结构化诊断上报链（34 个文件），保留本地日志采集、`PhoneDiagnosticCard` 与 `read_host_logs`。修复 `scripts/pull-client-diagnostics.mjs` 的离线/只读目标加载，使 `pull-client-diagnostics.test.mjs` 25/25 通过。独立恢复 `#16766` 启动反馈弹窗中的「加入官方群」入口（无 SLS 上报）。WL-26 专项 12 文件 342/342 通过。
- **Node Host 零 Electron 边界与通道覆盖**：通过 Desktop 边界端口注入（`maker-host/index.ts` → `controller/service.ts` → `startRemote.ts` → `mcprExecutor.ts`）切断 `Host scheduler-agent-starter → startRemote → mcprExecutor → remote-tunnel-dispatch` 静态依赖链，恢复 `hostDesktopSourceContracts.guard.test.ts` 60/60。修复 `host-channel-coverage.mjs` Windows 路径分隔符判断并在 `docs/host/channel-debt-baseline.json` 增补 123 个 Meka 存量通道基线，`check:host-channels` 通过（1,904 通道、0 unresolved）。
- **上游插件市场同步基线**：依据上游已发布版本 `v0.1.172`（`ebc9832cef8`，为 `d84f8278c16` 的祖先提交），同步更新 `config/plugin-distribution.json` 与 `apps/desktop/src/main/plugin-market/clientIdentity.ts` 至 `0.1.172` / `d84f8278c1666f9738c0b2aeb2e73b7dda4c50bf` / `2026-12-10`。见[插件分发与版本兼容](../dev-rules/plugin-distribution-and-version-compat.md)。
- **i18n 术语表与跨分片收口**：解决 `check:i18n-glossary` 181 处新增命中（135 处按首选译法更新文案、20 个技术义精确键豁免、德语 `mekaHostSubmit.readOnlyNotice` 去 `Host` 用词）。接纳上游 `#16548` 删除旧 `CloudProvidersSettings.tsx`（Meka 刷新来源判定已在 `ProvidersSection.tsx` 保留）。补齐 `cindy-brain/index.ts` Meka dev plugin 更新后的 `notifyHostRosterChanged`、`orcaMemberCreation.ts` 的 `remoteHostId` 转发、`CreateWorkerPopover.tsx` 的 Meka Lead provider/model 不匹配拦截提示，以及 `desktop-package-ci.test.mts` 品牌产物名断言。

## 3. 结构审计与实跑结果

- **结构审计**：`pnpm audit:merge` `blockers=0`。对 169 条 `[ours] DROPPED` 逐一执行去普通注释后的三方逐行比对，并对 22 条 `REVIEW` 逐文件核查，捕获并修复了 `CreateWorkerPopover.tsx` 与 `LogSupportActions.tsx` 两处真实遗漏；其余差异均为 `#16487` 注释清理、WL-26 禁用上报面或上游架构重构后的等价落点。
- **静态与类型门禁**：13/13 静态门禁全部通过（`db:validate` 7/7、`check:i18n` 13 语种 23,647 键、`check:i18n-glossary` 0 新增、`check:brand-terminology`、`check:design-inventory` 70 surfaces、`check:endpoints`、`check:dev-docs` 16/16、`check:host-channels` 1,904 通道、`check:host-migration-direction --report-only`、`check:built-in-skills` v376、`check:test-hygiene` 486 文件、`check:settings-search --merge-parent`、`check:engineering-guards` 14 项 strict 0 违规 + 8 项 ratchet）。全仓 45 个 workspace 类型检查全通过（Desktop 4 分片 13,536 文件、Host、Cindy Headless、Mobile 8 GiB 堆、39 个 `packages/*`）。
- **测试轨**：
  - `test:guard`：全部通过（Desktop 154 文件、Mobile、packages/maker-core）
  - WL-26 专项：12 文件 342/342 通过
  - SQLite DB tier：173/174 文件通过（先修复 `createUserSessionMekaBinding.test.ts` 6/6，仅剩已知 Windows `zh-CN` ICU `localeCompare` 环境项 `botRemoteEditors.test.ts`）
  - `test:runner`：1,114/1,142 通过、27 跳过、1 失败（仅剩已知 Windows 非管理员文件 symlink `EPERM`：`personal-build-recovery.test.mjs:127`；`desktop-package-ci.test.mts` 与 `pull-client-diagnostics.test.mjs` 均已通过）
- **未验证 / 待验收项**：完整 `--tier unit`、真实打包签名产物与真机端到端待 CI 与人工复测验收；本地启动与运行验证由 `tester` 执行。
