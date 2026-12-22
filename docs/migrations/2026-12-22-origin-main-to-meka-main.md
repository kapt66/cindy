# 第十二轮上游同步（2026-12-22）

`origin/main` → `meka/main`。本轮登记见[迁移总账](xdmaker-meka-to-cindy.md) §11.67。

## 1. 基线与冲突

| 项目 | 端点与增量 |
| --- | --- |
| 合并前 `HEAD`（与 `meka/main` 对齐） | `6f988977cef9ce29066c936e5592282f5c23e190` |
| 上游 `origin/main` | `c2753dc8cbcd086e170f6a632249f2e80d50a51d`（相对 merge-base `d84f8278c1666f9738c0b2aeb2e73b7dda4c50bf` 新增 2,889 个提交，HEAD 独有 564 个提交） |
| 冲突 | 285 路径（265 `UU`、6 `AA`、14 `DU`、0 `UD`），由 6 路 Orca Developer Worker 按零重叠分片并行解决，未使用 `-X ours` 或 `-X theirs` |
| 提交链路 | 合并提交 `1656c02164ec089f4beadb9b479d45813da30ec4` → Wave 2 审计/编译/Host 分片提交 `d2836a04de11f61352f24f9b3adb858339b96db3` → Wave 3 守卫/DB/Runner/核心测试提交 `c867c5f1d64dc05cb90e408cfd34512a32f1e8b1` → `pluginDistributionContract.test.ts` 运行期行为化验证提交 `4e285b39e823544e9b0ad06b29b4c754d1999824`（全部含 DCO 签名） |

## 2. 关键决策与边界

- **Drizzle 顺移 +4 与 0091 外键保护**：冻结 `0000`–`0181` 逐字节保留，上游 `0178`–`0182` 顺移追加为 `0182`–`0186`，重建 `_journal.json` 并保留 3 张 Meka 表的 snapshot 链；同步 `betaStageCore.ts` 0091 外键保护与 16 处迁移测试编号及品牌前缀。实跑 `db:validate` 7/7。
- **WL-26 客户端日志边界**：清除全部 14 个 `DU` 文件及 12 处新增断链调用方与测试，保留本地诊断与 `host-settings` `unsupported` 叶子。
- **Node Host 零 Electron 边界与 Host 通道 v2 `mekaCutover`**：抽离 `session-share/mekaShareBindingTypes.ts` 切断 Host → Electron 静态依赖链；冻结 2,018 通道 / 229 债务（严格真子集 `229 ⊂ 832`）为 Meka v2 底表，在 `host-channel-shards.mjs` 落严格哈希锚定的 `mekaCutover`，并在 `.gitattributes` 锁定 LF、`check-host-migration-direction.mjs` 优先走 canonical 分支。实跑 `host-channel-coverage.test.mjs` 78/78、`hostDesktopSourceContracts` 66/66、`wave4-r0-empty-domains` 2/2。
- **上游插件市场同步基线与协议扩展**：依据 `makecindy/cindy` 最新正式版 `v0.1.198`（`23943ceee2a77fbf81c8e54632be8f6198dde623`，为 `c2753dc8cbcd` 祖先），同步更新 `config/plugin-distribution.json` 与 `apps/desktop/src/main/plugin-market/clientIdentity.ts` 至 `0.1.198` / `c2753dc8cbcd086e170f6a632249f2e80d50a51d` / `2026-12-22`（`PLUGIN_SPACE_HEADER_ENABLED = false`）；`plugin-protocol` 推进至 `v3.13.0-meka.1`。见[插件分发与版本兼容](../dev-rules/plugin-distribution-and-version-compat.md)。
- **其他跨包与工具链修复**：适配 Zod `4.6.7` 下 `mekaAutoReviewPsbClient.ts` `sessionPrompts` 可选性；随上游移除 `loudness` 同步清理 `native-unpack-verify.mjs` 与测试；9 个 Meka 弹窗对齐上游 `modal-panel` / 外部点击拦截契约；`i18n` 13 语种 25,430 key 全一致并在 `i18n/glossary.json` 为 `agent-session` 补齐法语复数 `sessions Agent`；`pnpm-invocation.mjs` 改为仅在同级 `pnpm.cmd` 存在时使用绝对路径，否则回退 `PATH` `pnpm`；`built-in-skills` 递增至 v425（修复 `plugin-network.md` 重复章节号）；补齐 `windows-directory-pin` 原生编译产物 `directory_pin.node`。

## 3. 结构审计与独立复审

- **结构审计**：`pnpm audit:merge -- --merge-commit 1656c02164ec` 结果 `blockers=0`。对 585 条预期 `debt-shards` 之外的全部 17 条 `DROPPED`、24 条 `REVIEW`、7 条 `GENERATED` 逐条独立三方裁决，捕获并修复 4 处真实遗漏：`inlineDbWorkerCode.ts`（`forkSession`）、`GhostFormDialog.tsx`、`PluginModelPickerViews.tsx`、`ScheduleFormDialog.tsx`。
- **高危 Meka 不变量与 Wave 3 复审**：7 类 12-11 至 12-22 未登记高危 Meka 不变量（`human_chat` 隔离、统一反向 HTTP MCP 隧道、自动审查扩面、`psb_remote_p4` / PSB Remote Git、提审回执与 P4 shell 拦截、随包 P4 CLI、`plugin-protocol`）7/7 完整无损；Wave 3 提交 `c867c5f1d64d` 独立复审结论 **PASS**。

## 4. 阶段 B 实跑结果

- **静态门禁**：14/14 全部通过（`pluginDistributionContract.test.ts` 30/30 通过，`pnpm check:test-hygiene` PASS / 485 files within baseline）。
- **全仓 Typecheck**：44/44 workspace 0 errors（Desktop 4 分片 15,395 文件、`@cindy/host`、Mobile、`remote-daemon`、`cindy-headless`、37 个有 tsconfig 的 `packages/*` + 2 个无 tsconfig 包）。
- **核心测试轨**：
  - `pnpm test:guard`：全部通过（0 FAIL，Desktop + Mobile + `@cindy/maker-core`）。
  - SQLite DB tier：197/198 文件通过，0 真实失败（仅 1 处已知 Windows 非管理员文件 symlink `EPERM`：`dbSlimmingMaintenance.test.ts`）。
  - `pnpm test:runner`：1,277 passed / 34 skipped / 1 failed，0 真实失败（仅 1 处已知 Windows 非管理员 symlink `EPERM`：`personal-build-recovery.test.mjs`）。
  - WL-26 Desktop 专项：47/48 文件（922 passed / 2 skipped / 1 failed），0 真实失败（仅 1 处已知 Windows 非管理员 symlink `EPERM`：`interactionCollectionsReaders.test.ts`）；Mobile WL-26 18/18（128/128）、`pull-client-diagnostics.test.mjs` 29/29。
  - 12-10 至 12-22 新增核心 7 文件：7/7（234/234）；Meka 核心 8 目录：97/97（2,262 passed / 4 skipped）；`@cindy/maker-core` 258/258（9,391 passed / 114 skipped）；`@cindy/maker-shared` 164/164（4,246/4,246）；`@cindy/plugin-protocol` 23/23（532/532）；`@cindy/maker-cc-manager` 13/13（129/129）；`@cindy/device-link` 75/75（1,893/1,893）；`@cindy/maker-scheduler` 11/11（632/632）；Host `wave4-r0-empty-domains` 2/2；`native-unpack-verify` 10/10。
- **未验证 / 待验收项**：
  - 阶段 C 桌面端实机验收（`restart:desktop:remote` / `desktop:ui-smoke` / `desktop:session-smoke`）尚未执行，待用户确认后由本机沙箱或人工复测验收；
  - 完整 `--tier unit`、真实签名打包产物与远端 `client-ci` 待推送前/推送后 CI 与发布流验证；
  - 3 处 Windows 非管理员文件 symlink `EPERM` 用例（`dbSlimmingMaintenance.test.ts`、`personal-build-recovery.test.mjs`、`interactionCollectionsReaders.test.ts`）需在 Linux CI 或开启 Windows Developer Mode 环境覆核。
