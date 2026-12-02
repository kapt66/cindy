# cindy-updater 高风险模块

> **状态**：权威开发规则（authoritative）
> **读取时机**：修改客户端自动更新链路（`cindy-updater` 或 Electron 侧更新服务）之前；更新包经
> 统一下载器下载，改它的传输、重试或超时行为同样属于更新链路的改动（#10938）
> **适用路径**：`apps/desktop/cindy-updater/**`、`apps/desktop/src/main/downloader/**`、`apps/desktop/src/main/update*.ts`、
> `apps/desktop/src/main/__tests__/update*`、
> `apps/desktop/src/main/{manifestService,linuxInstallation,windowsInstallationVersion,auto-update-settings-store}.ts`、
> `apps/desktop/src/main/agent-app-update/**`、
> `apps/desktop/src/main/agent-binaries/**/{background-update,startup-policy,factory-startup-update}*`

`cindy-updater` 负责桌面客户端的自动更新，由独立的更新器（`apps/desktop/cindy-updater/`，
Tauri 实现）与 Electron 侧的更新服务（`apps/desktop/src/main/updateService.ts`）组成。它是
分发层的高风险模块：一处改错会无差别影响所有已安装用户。

本文只约束「改动更新链路的开发门禁」，不涉及对外版本发布、签名与渠道等商业分发细节
（按既有决策不进公开开发文档）。

## 核心门禁

**任何对 `cindy-updater` 及其相关更新链路的修改，都必须先与仓库维护者确认后再
动手。** 未经确认不得提 PR 或直推。

- 收到「改更新器 / 调整更新逻辑 / 改更新服务」的诉求时**先停下**，不要直接动代码。
- 把「改哪里、为什么改、预期影响、如何回滚」整理清楚，主动找 owner 讨论并取得明确
  确认。
- 确认通过后再实现，并在 PR 说明里写明「更新器改动已与 owner 确认」。

## 为什么这么严

自动更新链路与普通功能不同：它决定用户机器上的客户端如何被替换。这里的回退难以
事后补救——

- 一个坏更新会推送给全体用户，可能导致更新失败、装到损坏版本，甚至更新器自身损坏后
  无法再自我修复。
- 更新行为发生在用户机器上、跨 Windows / macOS 两端，本地测试很难覆盖真实的
  安装—替换—重启全过程。
- 影响面是“全体已安装用户”，不是单次会话，出问题的代价远高于普通功能。

## 事实来源

| 内容 | 权威来源 |
|---|---|
| 独立更新器（Tauri） | `apps/desktop/cindy-updater/`（`src-tauri/` 为 Rust 实现） |
| Electron 侧更新服务 | `apps/desktop/src/main/updateService.ts` |

先读实际代码再决定实现；不要只凭文档或记忆猜测更新流程。

## Agent 入口

Agent 只能通过 `updateService.ts` 的 `applyConfirmedAppUpdateForAgent` 走同一条
check → download → relaunch 状态机，且必须先经宿主确认卡；不得给 Agent 新开下载、替换或重启
路径。产品规则见 [`../product-rules/agent-app-update.md`](../product-rules/agent-app-update.md)。

## Rosetta 下的 x64 包换装原生架构

应用更新只前进不后退，唯一例外由 `updateService.ts` 的 `appUpdateRelation` 统一判定：
darwin + x64 + `app.runningUnderARM64Translation` 的进程，经 `manifestService.fetchAppUpdateManifest`
读到不低于 x64 版本的同渠道 `manifest-darwin-arm64*.json` 时，同版本 arm64 hotfix 也视为可安装。
补丁在 `patch-info.json` 记 `targetArch: 'arm64'`，换装后进程已是 arm64，同版本补丁按已应用清理。
arm64 清单不写清单缓存、不通知监听者，引擎安装继续按进程架构取资产。macOS 执行器整包替换
`.app`，换架构不残留旧文件。Agent 更新查询保持严格版本比较。新增版本闸门须复用 `appUpdateRelation`，
不要另写同版本例外。

## Linux 无人值守安装

空闲自动安装与启动时安装只对不需要人输密码的安装开放（`supportsUnattendedAppUpdate`）：Cindy
标记的用户目录安装，或 polkit 已对当前用户免密放行 pkexec 的系统 `.deb`（`isLinuxPkexecPreauthorized`
用不带交互的 `pkcheck` 判定，云桌面镜像会给桌面用户加这条规则）。启动时另用
`canApplyUnattendedAppUpdateNow` 先核对与预检相同的条件，避免启动画面接受重启后才在预检失败。
其余系统 `.deb` 安装要 pkexec 密码，两条路径都返回 `interactive-auth`，设置页不显示开关。`executeRelaunch`
在退出前的严格预检对系统 `.deb` 还要求 `hasLinuxPkexec()`：缺 pkexec 时脚本只能拉起旧版本，曾让
没有 polkit 的云主机每次点更新都白白重启。预检失败记 `linux_installation_unsupported`，空闲与启动
路径见到该错误码不再重试，直到用户在提示里重新检查。

## Linux 更新后的自动重启

Linux 没有独立更新器，由 `updateScriptLinux.ts` 生成的脚本在旧进程退出后安装并拉起新版本。
重启参数只保留两类：`--password-store`，以及用户启动器带的图形后端开关（`--ozone-platform`
等，白名单见 `linuxRelaunchDisplayArgs`）。纯 Wayland 会话缺少 Ozone 开关时，Electron 在
建窗口前就退出；链接、任务参数和调试端口仍不带过去。新进程的 stdout／stderr 写入日志目录的
`cindy-relaunch.log`，每次拉起时清空；文件不可写时退回 `/dev/null`，不能挡住拉起。新进程要
连续存活 `verifyStableSeconds` 秒才记为 `PROCESS VERIFIED`；提前退出时，脚本把退出码和
输出末尾抄进 `cindy-update.log`。回归见 `updateScriptLinux.test.ts` 与
`linuxInstallation.test.ts`。

## 引擎二进制的后台下载

主程序的检查、下载、ready、自动重启、替换和回滚条件不依赖引擎下载。环境就绪后，
`agent-binaries/background-update.ts` 订阅现有更新检查取得的清单，在独立下载队列中缓存
引擎归档；不更改当前引擎路径，也不删除正在使用的版本。

下次启动仍由原安装器解压、校验安装与选定路径，优先消费已经校验的下载缓存。旧应用
更新器留下的无范围一次性标记不再强制联网升级；缓存未准备好时复用本地可用版本。
启动时运行环境缺失不再阻断本地功能：主界面就绪后，Claude Code / Codex 的首次安装
与修复复用现有清单订阅，Pi 复用既有恢复流程；后台不替换本次已经选定的运行环境。
发送前检查对三个 Agent 都会报告组件未就绪，并引导到「设置 → 关于」；该页联网检查版本时
发布的清单会立即触发补装，否则等下一次更新轮询（最长约 30 分钟）。
启动最多用 2.5 秒读取引擎清单，随后仅复用本地已验证版本或已下载且校验通过的归档。
清单不可达时，已安装的 Pi 同样可用，显式版本选择仍优先。
主界面的更新等待最多 3 秒，下载中途断网或失败也进入本地界面；已完成的更新仍走原重启提示，
超时后下载与安装状态由原更新服务继续管理，不把失败标作成功。
Linux 的可用系统/私有引擎也能消费缓存；只有目标版本确定更新时才采用，缓存不可用、
实际本地版本不低于目标或无法比较时继续使用原引擎，不由后台缓存降级。

设置中的 Claude Code/Codex 更新先调用本地 `update-harness-prepare`，复用后台缓存和锁，
完成后再确认重启及中断运行中的工作；失败可重试，离开设置后不弹出迟到的重启确认。
新入口重启时携带准备成功的原始目标版本，由宿主复核，不再写强制联网的 scoped 标记；
确认期间清单或缓存改变时，下次启动保留可用旧引擎，等待后台重试。旧的仅传 kind 的重启
调用仍写 scoped 修复标记，兼容原入口。
Pi 的显式版本选择沿用原内核管理器，不由后台更新覆盖。没有搬迁既有引擎目录、凭证
或设置，也没有修改 Tauri 更新器；旧客户端忽略新的下载缓存。

行为回归见 `factory-startup-update.test.ts`、`factory-dir-dist.test.ts`、`startup-policy.test.ts`、
`background-update.test.ts`、`manifestService.test.ts`、`updateService.test.ts` 及
`AboutSection.binaryVersions.test.tsx`；缓存生命周期见
[`credentials-and-local-storage.md`](credentials-and-local-storage.md)。

## Review 要点

1. 改动是否触及更新器或更新服务？触及就必须先有 owner 确认，PR 说明写明。
2. 是否在普通功能 PR 里“顺带”改了更新链路？高风险改动必须独立、显式、经确认。
3. Windows / macOS 两端的安装—替换—重启路径是否都评估到位？回滚方案是否清晰？

## Windows 热更后的 Shell 刷新

Windows 热更包会直接覆盖安装目录，不会重新执行 NSIS。新进程启动并验证成功后，
`cindy-updater` 必须以 best-effort 方式调用
`SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, null, null)`，让 Shell 失效
任务栏 AppUserModelID 分组图标及文件关联图标缓存。该通知无返回值，不得改变更新成功
判定；失败安装和回滚路径不得发送新版本刷新通知。图标变更的 canary 验收必须同时检查
开始菜单、运行中任务栏按钮和悬浮缩略图，不能只检查包内资源或安装器图标。

执行热更的是更新前版本复制到临时目录的 updater，因此“首次带入 Shell 刷新能力”的
版本仍由旧 updater 安装，不会在该次更新中发送通知。验证时必须先安装／更新到已携带
该能力的 canary，再由它热更到更高版本；或者直接安装该 canary 后再测试下一次热更。

验证命令按 [`desktop-development.md`](desktop-development.md) 选择；更新链路的真实行为
无法靠单测完全覆盖，评估与实测结论必须如实记录。

## Windows 热更包结构校验（Meka 保留）

`installer.rs` 在解压完成后、备份与替换**之前**调用
`validate_extracted_main_executable(&extract_dir, &args.exe_name)`：`--exe-name` 不得为空、
不得含 `/` 或 `\`、不得是 `.` / `..`，且解压目录下必须存在**非空普通文件**形式的同名主程序；
任一条不满足即 `bail`，安装以「热更包缺少主程序／热更包主程序无效」中止。拦的是畸形或
错误产品的 ZIP：只在下发之后检查 `app_dir` 不够——旧 exe 还在原地，一个漏掉新主程序的包
会被误判成有效并原样替换。因为位置在备份／替换之前，失败时 `app_dir` 一个字节都没被改过，
属于安全中止、不需要回滚。它是本仓保留在「上游回退后的 `installer.rs`」上的两个自包含
Meka 能力之一（另一个是上节「Windows 热更后的 Shell 刷新」），与 #4502 的目录身份机制无关；回归用例
`extracted_main_executable_must_exist_and_be_non_empty`（`installer.rs` 的 `mod tests`）。

## 决策记录：Windows 安装目录身份（机制已随上游回退，**当前不适用**）

> **状态：已失效，不要按本节实现。** 上游 `5b10e9babc`（2026-09-21「恢复原更新权限流程并
> 保留失败重试」）已把 #4502 的 Windows 热更机制整体回退，本仓裁决为**完整接纳该回退**，
> 只把两个自包含的 Meka 能力投影回上游形态（Shell 刷新、上面那节的热更包结构校验）。
> `InstallDirIdentity`、`capture_install_dir_identity`、`install_dir_identity_unchanged`、
> `copy_tree_into_pinned`、`pinned_join` 及配套的三条测试在本仓**已不存在**，安装目录不再被
> 「钉住」，替换路径回到上游的 `copy_tree()`。本节仅作为**决策记录**保留：它解释当时为什么
> 这么写、上游为什么回退，以及那条 stable-Rust 编译阻断的教训。

**当时为什么必须这么写**（判据原为 `InstallDirIdentity { is_reparse, device, inode }`，
由 `capture_install_dir_identity` / `install_dir_identity_unchanged` 取用）。取 `device` / `inode` 时：

- **不得使用 `std::os::windows::fs::MetadataExt::volume_serial_number()` /
  `file_index()`**：这两个方法至今仍在 `windows_by_handle` 不稳定特性后面
  （rust-lang/rust#63010）。发布链路用的是 **stable** Rust，走 std 会直接
  `error[E0658]` 让 `cargo build --release` 失败，进而让整个 Windows 打包中止
  （2026-09-18 canary 实测）。改用 `GetFileInformationByHandle` 读同一份
  `BY_HANDLE_FILE_INFORMATION`（`dwVolumeSerialNumber` + `nFileIndexHigh/Low`），
  语义与 std 内部实现一致；目录句柄需要 `FILE_FLAG_BACKUP_SEMANTICS`。
- **`OWNER_SECURITY_INFORMATION` 从 `windows_sys::Win32::Security` 导入**，不在
  `Security::Authorization`（后者只提供 `GetNamedSecurityInfoW` 与 `SE_FILE_OBJECT`）。
  从 `Authorization` 导入必然 `error[E0432]`。
- **取不到身份一律 fail closed**：`capture_install_dir_identity` 返回 `Err`，
  安装以「无法钉住安装目录 …」中止且不可重试；`install_dir_identity_unchanged`
  对 `Err` 判「已变」从而拒绝复制。**不得**退化成 `unwrap_or(0)` 这类「全 0 身份」——
  那会让两侧比较都命中 0 而把「目录已被换掉」误判成「没变」。

**仍然有效的教训与门禁**（与身份机制是否在仓无关）：更新器编译失败**不是**「少个功能」，
而是**所有 Windows 打包（含 canary 与正式发布）全部中止**，且报错位置在 `cargo` 而不是本仓
TS 门禁里 —— 只有真正跑一次打包才会暴露。因此改动 `installer.rs` 后**必须**至少跑通
`cargo build --release --manifest-path apps/desktop/cindy-updater/src-tauri/Cargo.toml`
（等价于 forge 的 prePackage），以及
`node apps/desktop/scripts/check-windows-installer.mjs`。

**上游为什么回退**：这套机制把「目录身份校验 + 令牌编排」放进了替换成功后的启动判定，
2026-09-22 的线上事故（0.0.22 无法升到 0.0.23，见下节）里它把一次**已经完成**的替换判成
安装失败并回滚，用户被永久钉在旧版本上。重新引入同类前置条件前，必须先满足下节的不变量。

**当时的次要缺陷（已随回退消失）**：该机制晚近一轮还补过 3 处测试的 `#[cfg(unix)]` 属性
（`install_dir_identity_rejects_a_swapped_reparse_point`、
`copy_tree_into_pinned_rejects_a_swapped_destination`、
`pinned_join_rejects_a_descendant_junction`）——它们直接调用
`std::os::unix::fs::symlink`，导致 Windows 上 `cargo test -p cindy-updater` 无法编译。
这三条测试与上述符号已随 `5b10e9babc` 一起删除；`cargo build` 与上面的打包门禁要求不变。

## Windows 热更的启动与重试契约

### 替换成功后的启动一律用自身令牌（`launch_detached`）

`installer.rs` 在文件替换完成后用 `launch_detached` 启动新版 `Cindy.exe`。**不得**再把
「链接中等完整性令牌 + `CreateProcessWithTokenW`」的反提权启动塞进成功路径，更不得把它
的失败升级成安装失败。2026-09-22 的线上事故（0.0.22 无法升到 0.0.23）就是这条：

- #4502 在成功路径上加了该握手。在 `CreateProcessWithTokenW` 不可用的机器上它返回
  `ERROR_INVALID_PARAMETER`（os error 87），配套的完整性探测返回
  `ERROR_BAD_IMPERSONATION_LEVEL`（1346）；
- 失败被当成「安装失败」→ **回滚一份已经替换成功的安装目录** → 版本永远不变；
- 同一次失败还把暂存 ZIP 移出 `updates/`，客户端只好整包重下（每次 325 MB + 一次 UAC +
  一次完整替换与回滚）；而每次重下都会让重试计数归零（机制见下节），于是无限循环。

上游已在 `5b10e9babc`（「恢复原更新权限流程并保留失败重试」）把这条握手整体回退，本仓与之
对齐。**不变量（精确版）：启动的完整性决策不得被令牌编排门控——不得因为「怎么把它拉起来」
的令牌处理而把一次已完成的替换判成安装失败。** 该不变量由 `installer.rs` 的源码级回归用例
`successful_launch_is_never_gated_on_token_juggling` 钉住：它断言生产半段含
`launch_detached(exe_path)?`，且不含 `CreateProcessWithTokenW(` / `launch_de_elevated` /
`may_relaunch_with_current_integrity` / `AppLaunch::Skipped` 任一禁令词。

**该不变量不覆盖启动本身失败**：替换之后仍有两条路径会回滚，且与上游 `5b10e9babc` 同形，
是本仓刻意保留的上游语义，不是遗留待办：

| 残留回滚点 | 代码 | 说明 |
|---|---|---|
| `launch_detached` 返回 `Err` | `installer.rs` 的 `install_result` 闭包 | AV/EDR 拦 `CreateProcessW`、镜像被锁（os error 2/5） |
| `poll_until_process_running` 3 秒内未见进程 | 同上 | 慢机/杀软扫描/新版秒退；这是唯一现实可达的残留点 |

代价由客户端侧兜底：同一版本最多交付 3 次，之后停止自动 apply 并引导手动安装（见下节）。
**不要**在此基础上继续分叉出「替换完成标记」之类的机制，除非同时推翻本节与上游的一致性。

安全取舍（显式记录，不是遗漏）：在「提权更新器 + 中等完整性可写安装目录」这一组合下，
重新启动的 Cindy 会继承更新器的令牌——这与 #4502 之前的长期行为一致，也是上游回退后的
现状。若要重新收紧这条，必须在不把启动失败升级为安装失败的前提下实现，并且自带失败退化
路径；否则会再次把用户钉死在旧版本上。

**上游回退后的 Windows CLI 与锁语义（改动前必须按此核对）**：`CliArgs`
（`src-tauri/src/args.rs`）当前只有 `--zip` / `--app-dir` / `--exe-name` / `--install-key` /
`--pid` / `--log` / `--lock` / `--workdir` / `--theme` / `--elevated` 十项。
`--install-writable`、`--zip-sha256`、`may_relaunch_with_current_integrity`、
`InstallDirIdentity` 系列、`copy_tree_into_pinned` / `pinned_join`、High-IL staging ACL 与
`InstallerFailure` 都已随 `5b10e9babc` 删除，**不要再按「已收窄为 staging 选择」去理解
`--install-writable`**：该参数已不存在，staging 目录只由 `--workdir` 决定（`staging_dirs()`
生成 `cindy-update-extract-<ts>` / `cindy-update-rollback-<ts>`）。Electron 侧下发的是
`--zip / --app-dir / --exe-name / --pid / --log / --lock / --theme / --workdir` 八项
（`updateService.ts` 的 `executeUpdateWindows()`）。`--install-key` 不由 Electron 下发：
主进程用 `CINDY_VERSION_SYNC_KEY` 环境变量传递（老更新器会忽略而不是拒绝整个更新），
更新器自我提权时才把它转成 `--install-key` 转发给提权子进程
（`installation_version_key()`：参数优先、其次环境变量）。

`.updating` 也**不再是独占锁**：`installer.rs` 在替换前 `fs::write(&args.lock, b"updating")`
落一个普通标记文件、替换后 `fs::remove_file(&args.lock)` 删掉，`ensure_no_other_updater()`
仅凭「标记存在 **或** 存在另一个 updater 进程」判 `updater_busy`（拒绝 Retry／启动，
且不删别人的标记）。权限路径回到 `needs_elevation()`（向 `app_dir` 写探针文件，仅
`PermissionDenied` 才算需要提权）+ `self_elevate()`（`ShellExecuteExW(verb="runas")`
原样转发同一组参数并追加 `--elevated`）；已提权仍写不进去时报「可能被杀软锁定」而非再次弹 UAC。
Electron 侧仍消费该标记：`bootstrap-electron.ts` 启动时最多等 30 秒（Linux 为 30 分钟，
带 PID 心跳语义），超时后尽力 `unlinkSync` 一次即按陈旧锁继续启动；等锁判据已简化为
「纯总时长」，不再依据持有者 PID／unlink 失败／共享冲突决定是否继续等
（`src/main/updateLockWait.ts` 及其单测已随上游删除）。

### 重试预算必须跨「重新下载」存活

`patch-info.json` 的 `applyAttempts` **不能单独**作为放弃判据：它只活在该文件存活期内。
`cleanOldFiles()` **刻意保留** `patch-info.json`（它在 `persistentFileNames` 允许名单里，与
`.updating`、`apply-state.json` 一样），但**每条失败路径都会把它删掉**
（`handleApplyFailure()`、`checkExistingPatch()` 的孤儿分支、`discardExistingPatch()`），
而下次下载成功的 `writePatchInfo()` 重写该文件时**根本不带 `applyAttempts`** —— 计数因此每轮
归零。Windows 更新器在可重试失败后还会把暂存 ZIP 移出 `updates/`，正好强制这次重下。旧实现里
`attempts >= 3` 因此永远打不到。

放弃判据落在 `updates/apply-state.json`（`{ version, attempts, abandoned?, abandonedAt? }`）：

- `incrementApplyAttempts()` 在写 `patch-info.json` 的同时镜像写入该文件，计数**按目标版本**
  归属；manifest 广告的版本一变，预算自然重置（新版本不该被上一版本的失败拖住）；
  计数同时保留一份**进程内镜像**（`applyStateMirror`）：增量是「上一次的值 + 1」，
  所以不能依赖落盘成功 —— 文件被 AV/EDR 持续占用（或落到共享原子写工具承认的
  `.bak` 不可恢复态）时，磁盘计数会停住、上限永远打不到，而这正是用户连续点「重试」时最糟的
  形态。**「上一次」的定义要写清**：同版本 `max(磁盘值, 进程内镜像) + 1` ——
  镜像无条件更新，且**磁盘可读也不能当作够新**（「文件可读、但每次替换都被拒」是常见形状，
  只信磁盘会让每轮都算「旧值 + 1」，上限永远打不到）。
  读侧同理：`spentApplyAttemptsFor()` 取 `max(磁盘, 内存镜像, patch-info)`；
  镜像随进程结束消失（重启即新会话），持久化仍由该文件负责；
- **该文件必须留在 `cleanOldFiles()` 传给 `cleanOldUpdateFiles(..., persistentFileNames)` 的
  保留名单里**，当前名单为
  `[patch-info.json, .updating, apply-state.json, apply-state.json.bak]`
  （`updateService.ts` 的 `cleanOldFiles()`，`updateService.ts:1373-1381`；参数名
  `persistentFileNames` 见 `updateArtifacts.ts` 的 `cleanOldUpdateFiles()`，`updateArtifacts.ts:13`）。
  `cleanOldUpdateFiles` 会删掉 `updates/` 下所有其它文件，漏登记就等于在最需要它的那次重下里
  把计数清掉、死循环原样复现；回归用例
  `keeps the durable attempt counter across the re-download after a failure` 钉住这一点。
  `.bak` 必须一起保留：该文件用共享的 `atomicWriteFileSync` 写入，主文件缺失时 `.bak` 是唯一
  有效快照（`readAtomicFileSync` 会把它恢复回来），删掉它等于静默把预算归零；
- 达到 `MAX_APPLY_ATTEMPTS`（3）后，**下载前闸门**与 `checkExistingPatch` 两处都判定
  「已耗尽」，且两处取**同一个口径**
  `spentApplyAttemptsFor(version) = max(durable, 内存镜像, patch-info)`
  ——只看持久记录会让放弃分支在同一次里触发、却又被随后的下载覆盖；两处的放弃动作也必须一致：
  **按版本**删掉暂存包与 patch-info（不得误伤其它版本的暂存包）+ 清掉匹配版本的
  `relogin-required.flag`；**不再下载、不再自动 apply**，终态**由闸门统一**置 `error` +
  `errorCode: 'update_apply_exhausted'` 并广播（`checkExistingPatch` 只负责清场）；
- 终态的**释放**条件只有两个**可达**路径，且都在主进程：manifest 广告的版本变成另一个
  （在算出 `latestVersion` 后、`invalid`/`same`/`older` 这些 early-return **之前**释放并广播
  `idle`，否则终态会永久留在进程里）、或该版本成为已安装版本（冷启动
  `reconcileApplyStateWithInstalledVersion()` 清记录）。持久化记录**按版本号归属**，
  版本身份用 `compareAppUpdateVersions(...) === 'same'` 判定（`v0.0.65` / `0.0.65+build`
  与 `0.0.65` 是同一条记录），所以**同一版本号 repack 会被拒绝**（见发布纪律）。
  （另有一处**不可达**的防御性清除：下载失败路径顺手清 `lastErrorCode`/终态；
  走到那里之前必定已经 `setStatus('downloading')`，不必据它推导行为。）
- 持有终态期间，所有「本轮没有可装的更新」出口都必须回答 `'apply_exhausted'` 而不是 `'idle'`
  （manifest 无资产、跨实例渠道变更等），否则用户会同时看到「已经是最新版本」的 toast 和
  「请手动安装」的弹窗；
- `checkForUpdate()` 在终态返回结果是**独立的 `'apply_exhausted'`，不是 `'idle'`**：用户点
  「检查更新」时必须看到「已停止自动重试，请手动安装」，不能被告知「已是最新版本」；
- 渲染端据此给「手动下载新版本 / 稍后」两条出路（`update.applyExhausted.*`，入口复用
  `websiteUrl()`），**不给重试按钮**（主进程已经不会再尝试）。弹窗是终态下**唯一**的 UI
  （`isErrorOnly` 分支不再渲染横幅主体），所以「稍后」之后靠侧栏火焰按钮唤回。
  弹窗打开时机的口径与真值表：
  1. **主进程保持终态**：`applyExhaustedVersion` 记住被放弃的版本，只要 `status` 仍是
     `error` 且 `lastErrorCode` 仍是 `update_apply_exhausted`，这一轮就**不广播 `checking`**，
     也不把 `currentStatus` 悄悄降回 `idle`（含 manifest 拉取失败等所有「无事可做」出口）。
     渲染端把 `checking` 渲染成「没有可跟的更新」并卸载弹窗，漏了这条就会每 30 分钟拆装一次
     弹窗：重放开场动画、把焦点抢回主按钮，而用户正在输入时紧接的 Enter 会直接打开浏览器。
     **这是防拆装的唯一保证**；
  2. **渲染端没有任何独立的一次性防线**（曾经有过一个 `applyExhaustedShownForRef`，已删除：
     两个关闭路径都会 `dismiss()`，于是「弹窗关着」恒蕴含 `dismissed === true`，那个 ref
     永远不是真正拦住重开的那道闸）。它只做一件事：`isApplyExhausted && !dismissed` 时
     `setShow(true)`。因此：

     | `dismissed` | 弹窗 | 用户可见结果 |
     |---|---|---|
     | `false` | 开 | 终态下的唯一 UI（正常态）。重新挂载（组件 state 复位）会重新自动弹 |
     | `true` | 关 | **重新挂载不会重开**：`dismissed` 在模块级 store 里跨卸载存活，effect 直接早退。唯一回入口是侧栏火焰（即：收起「rail」态下需要先展开侧栏），或重启进程 |

     因此「为什么点过『稍后』之后还能再看到引导」完全依赖上一条火焰：**不要**把
     `hasBlockedUpdate` 从 `isFlameReopen` 里去掉，也不要为了「每版本只弹一次」再加一次性标记
     （那会造出一个没有入口的死态）。
  「稍后」后靠侧栏火焰唤回：`UserInfoSection` 新增 `hasBlockedUpdate = status === 'error' &&
  errorCode === UPDATE_APPLY_EXHAUSTED_ERROR_CODE`，`isFlameReopen` 由
  `hasPendingUpdate && dismissed` 改为 `(hasPendingUpdate || hasBlockedUpdate) && dismissed`
  （`hasPendingUpdate` 本身未改）。**已知边界**：侧栏处于收起「rail」态时 `UserInfoSection`
  只渲染头像、没有火焰按钮，此时必须**先展开侧栏**才能唤回弹窗（重新挂载不会重开，见上表）；
  这与 `translocated` / `spawnFailed` **不完全同形**：那两个弹窗 `showCancel={false}`、
  用户根本关不掉，因此不存在「关掉后没入口」的问题；
- 记录的清除：`clearApplyStateFor(version)` 用 `compareAppUpdateVersions(...) === 'same'`
  判定归属（不是字符串相等，`v0.0.64` / `0.0.64+build` 都算同一版本），由
  `patch-info.version` 命中已装版本的分支、以及冷启动
  `reconcileApplyStateWithInstalledVersion()` 两条路径触发——后者专门覆盖「用户按弹窗引导
  手动安装」这条路（手动安装不写 patch-info，前者永远到不了）。
  读失败与「不存在」必须分开：`readApplyStateDetailed()` 把非 ENOENT 的读取失败标成
  `unreadable`，`clearApplyStateFor` 遇到它**不删**——那可能是**另一个版本**的记录，
  删掉就等于把它的预算清零。

**UI 落点与双模式**：本次只新增一个 `ConfirmDialog`（复用 `components/ui/confirm-dialog`）、
一个标题栏 toast 文案、侧栏火焰的既有唤回路径，以及本地库恢复界面 `LocalDbFatalScreen` 的一个
新视图态（复用同一个 `ConfirmDialog`，主按钮走 `window.open(websiteUrl(), '_blank')`），
**未新增任何样式、颜色、圆角或尺寸硬编码**，
浅/深色都走既有语义 token（依据 `docs/design-rules/DESIGN.md` §5 与 `design-governance.md`）。
**未做实机双模式目检**，如实登记为未验证。`titleBar.updateCheckToast.applyExhausted`、
`update.applyExhausted.{title,description,download,later}` 与
`localDbFatal.applyExhausted.{title,description,download}` 已同步 5 语言（en / zh-CN / zh-TW /
ja / ko），`check:i18n`、`check:i18n-glossary`、`check:brand-terminology` 均通过。

**码值单一事实源**：`update_apply_exhausted` 定义在 `src/shared/updateErrorCodes.ts`，
main 与 renderer 都从这里 import（renderer 不能 import `src/main/**`）。改名/新增同类码值时
改这一处，否则会出现「主进程置了新码、渲染端还在比旧字面量」的静默失效。
`check:brand-terminology` **只拒上游旧拼写**（`XDMaker` / `XD Maker` / `xdt-maker`），
**拦不住**把当前品牌名写死；新增用户可见文案里的品牌名一律用 `{{appName}}`，并由
`i18nBrandPlaceholder.test.ts` 的运行时断言兜住（按 `BRAND_NAME` 渲染结果校验）。

**威胁模型一句话**：`updates/apply-state.json` 与 `patch-info.json` 同处用户可写目录，因此
「本地写入 `attempts >= 3`」可以**阻止自动更新**（拒绝服务面），但它**不是内容信任锚**——
装什么仍由 manifest 摘要与更新器校验决定。不要把该文件当成授权或完整性证据。

**预算口径（显式登记的取舍）**：计数发生在「已把包交给更新器」这一步（`spawn` 之前，
沿用 #3697 的注释：只有最后一次 Runtime 检查通过后才计数，否则保留暂存包会重开 relaunch
循环）。因此 **UAC 被取消 / spawn 失败 / 主程序 60 秒未退出** 也会各消耗 1 次——它们都没
发生过替换，但都算一次交付。这是为了让「永久失败必须封顶」成立而接受的口径；代价是环境性
故障也可能把某版本推到终态，出路是修好环境后**等下一个版本号**（新版本自然拿到新预算）或
手动安装。若将来要区分，需要更新器在 `Phase::Replacing` 写「替换已尝试」收据，属独立交付。

**发布纪律（硬要求）**：终态记录**只按版本号**归属，因此**同一版本号重新出包（repack）会被
永久拒绝自动更新**，应用内没有任何复位入口。**任何 repack 必须递增版本号**，否则那一版会把
已经耗尽预算的用户挡在门外。（**降级**不受影响：记录只在该版本成为*已安装*版本时清除，
`reconcileApplyStateWithInstalledVersion()` 在冷启动即判定，回退到该版本不会留下终态。）

**不变量**：一个持续失败的版本最多消耗 3 次整包下载 + 3 次交付，之后必须停下并把用户导向
手动安装；不允许无限重下。**边界（如实登记）**：进程内镜像只覆盖单会话；如果该状态文件在
**跨进程**意义上长期既不可写、也无法保留旧值（例如每次冷启动都被清掉），那么持久计数仍会
从头开始，封顶只剩「单会话内」成立。已发布版本升级路径见
`docs/migrations/xdmaker-meka-to-cindy.md` 的更新器条目。

## 手动「检查更新」的结论码必须与真值一致

UI 入口是标题栏菜单（`MenuButton`）与 `MainLayout` 的「检查更新」，两者都走
`renderer/lib/checkForUpdateWithToast.ts`：它把 `update-check-now` 的 reply 映射成 toast，其中
**只有 `'idle'` 表示「已经是最新版本了」**。因此 `CheckForUpdateResult`
（`src/main/updateService.ts`）里任何「有新版本、只是这一轮拿不到」的出口都必须有自己的
结论码，否则渲染端会在明明有新版本时对用户说反话（这就是 `apply_exhausted` 当初不并入
`idle` 的同一条理由）。现行分工：

| 结论码 | 真值 | `UpdateStatus` | 用户看到 |
|---|---|---|---|
| `idle` | 确实已是最新（清单版本与已装版本相同 / 更低） | `idle` | 「已经是最新版本了」 |
| `no_asset` | 清单广告的版本**严格新于**已装版本，但本平台这一轮没有可安装资产（`resolveUpdateAsset()` 为空：Linux 清单无 `installer`、其它平台无 `hotfix`） | `idle`（`wasReady` 时仍先丢弃暂存补丁；无横幅/弹窗要显示） | 「有新版本，但目前没有适用于你的系统的安装包，请稍后重试」 |
| `versionless` | 运行的是版本无关包（占位 `0.0.0` / `0.0.0-*`），**有意**不参与应用内更新 | `idle`（禁用语义不变：不拉清单、不下载、不 relaunch） | 「当前是本地构建的版本，不参与应用内自动更新」 |
| `apply_exhausted` | 该版本已耗尽重试预算（见上节） | 保持 `error` + `update_apply_exhausted` | 「已停止自动更新，请手动安装」 |

- **`apply_exhausted` 优先于 `no_asset`**：若这一轮仍持有被放弃版本的终态
  （`heldApplyExhaustedVersion()` 命中同一版本），无资产出口继续答 `'apply_exhausted'` ——
  终态是更强的结论，且渲染端此刻正显示手动安装弹窗（口径见上节）。
- **不新增 `UpdateStatus`**：`CheckForUpdateResult` 是「手动检查的答复」词表，`UpdateStatus`
  是「横幅/弹窗生命周期」词表，两者本就不是一层。`no_asset` / `versionless` 都不需要横幅或
  弹窗，停 `idle` 即可；为它们新增状态值等于给同一个事实造第二套重复概念。
- **启动链路不受影响**：`update-check-startup` 在 versionless（`isVersionlessAppVersion()`
  短路）与无资产（`resolveUpdateAsset()` 判空）两处都**先于**任何 toast 返回
  `hasUpdate: false`，splash 直接进第二阶段，没有对用户说反话的出口。因此这两个结论码只出现在
  `update-check-now`（**用户手动检查**）与 30 分钟后台轮询（轮询忽略返回值）。
- **改动词表时同步三处**：`src/main/updateService.ts` 的 `CheckForUpdateResult`、
  `src/preload/preload.ts` 与 `src/renderer/vite-env.d.ts` 的 `checkForUpdate` 返回类型、以及
  `checkForUpdateWithToast.ts` 的映射（缺最后一个 `case` 会静默什么都不弹）。

**i18n 与验证现状**：新增键 `titleBar.updateCheckToast.noAsset` /
`titleBar.updateCheckToast.versionless` 已同步 en / zh-CN / zh-TW / ja / ko 五语，纳入
`check:i18n` 的键对齐门禁。选词依据 `i18n/GLOSSARY.md`：中文沿用既有「安装包」译法；英文源
刻意不使用 `Dev`，避免落入 Dev 徽标术语的条件禁用集（`开发版` / `開発版` / `개발판`）。
回归用例：`src/main/__tests__/updateService.test.ts` 的
`ignores a Linux hotfix zip and answers no_asset without an installer`、
`answers no_asset instead of idle — …`（含 `update-check-now` reply 断言）、
`checkForUpdate 版本无关(占位 0.0.0)打包豁免` 两条（断言结论码为 `versionless` **且**
`getUpdateStatus()` 仍为 `idle`，钉住禁用行为不变），以及
`src/renderer/lib/__tests__/checkForUpdateWithToast.test.ts`（断言 `no_asset` / `versionless` /
`apply_exhausted` 都不再落到「已经是最新版本了」）。定向取证实跑
`updateService.test.ts` → 108/108 通过（exit 0）；新增的 toast 映射用例**本次未实跑**，
随交付门禁首跑。**本次未做实机双模式目检**——只新增 toast 文案，未新增任何样式、颜色、圆角或
尺寸硬编码。

## Agent 侧的「检查应用更新」入口（2026-09-25 第四轮上游同步新增；2026-10-16 第六轮扩写）

除人工入口外，随上游引入了**给 Agent 用的**更新工具族，形成第二条调用链
（它们复用同一套 `UpdateStatus` / 结论码真值，不是新的判定逻辑）：

| 环节 | 位置 |
| --- | --- |
| MCP 工具暴露 | `packages/lizi-mcps/src/xdt-helper/app_update.ts` —— **三个工具**：`check_app_update`（`:48`，只读检查）、`install_app_update`（`:66`，安装/重启）、`set_app_auto_update`（`:85`，空闲自动安装开关）；文案统一用 `BRAND_NAME` |
| Host 侧注册 | `apps/desktop/src/main/mcp-integrations/mcp-providers.ts:47`（`createAgentAppUpdateCallbacks` 导入）与 `:513`（`appUpdate:` 接线；第六轮上游把实现抽成独立目录后该行号从旧的 `:418` 漂移而来） |
| Host 实现目录 | `apps/desktop/src/main/agent-app-update/**`（第六轮起）：`agentAppUpdateService.ts`（权限卡 → 检查 → 下载 → 重启状态机）、`callerAuthority.ts`（**主人本人**在本机/手机远程/私聊发起才算数，自动化、其他任务、群成员与共享任务成员一律拒绝，返回 `OWNER_TURN_REQUIRED`）、`restartRecords.ts`（重启结果落 owner-scoped 标记并写回调用任务）、`constants.ts` |
| 手动入口的实现 | `apps/desktop/src/main/updateService.ts` 的 `checkAppUpdateForAgent()`（约 `:2595`）与 `agentUpdateApplyBlockReason()`（约 `:2572`） |

**不变量**：
- **结论码真值同源**：Agent 入口必须复用「手动检查更新」那一节的结论码语义，**不得**自造
  「已经是最新」的结论（`idle` 之外的出口必须带回自己的结论码）。
- **平台分支**：`agentUpdateApplyBlockReason()` 含 macOS 引导分支（Translocated 时提示先把应用
  移入「应用程序」）。该文案必须走 `BRAND_NAME`（Meka 展示名 `Cindy Meka`），**不得**写死上游名
  —— 同语义的渲染层文案用的是 `{{appName}}` 占位符。**第六轮扩写**：这条要求覆盖整条链路的
  **主进程可见文案**，不只是 macOS 那一条 —— 第六轮已把 `agentAppUpdateService.ts:170/:414/:462`
  与 `updateService.ts:2726/:2734/:2774` 六处上游新写死的 `Cindy` 改为 `${BRAND_NAME}`；
  下一次同步若上游再引入主进程文案，按同一口径收口。
- **权限边界**：安装/自动安装请求只能变成**主人可见的 Host 权限卡**（Desktop、同账号手机与 IM 卡片
  共用同一决定）；Full Access 不能绕过它（它不经过 Agent 自己的审批回调）。
- Linux 用户级安装的 `installation.region !== CURRENT_CINDY_REGION` 属于**构建期 build-region 门**，
  与区域运行期可选（`region-and-editions.md §1.2`）不冲突。

**验证现状**：随交付门禁跑 `updateService.test.ts`、`agent-app-update/__tests__/**` 与
`packages/lizi-mcps` 的相关套件；**未做真机更新验收**（需真实签名与发布渠道），如实登记为「未验证」。
**第六轮登记**：本轮只做了类型自洽与上述文案收口，真机更新验收仍未执行。

上游新增的产品规则正文见 `docs/product-rules/agent-app-update.md`（本仓原样接纳）。

## 更新与运行时资产根地址

`manifestService.getBaseUrl()` 同时服务应用热更新与 Claude Code、Codex、ripgrep 等运行时
资产下载。解析顺序固定为：显式 `XDT_CDN_BASE_URL` → 启动端点清单的非空
`cdnBaseUrl` → 构建期烘焙的 `VITE_ENDPOINT_MANIFEST_BASE_URL`。最后一层是 Cindy Meka
私有渠道的兼容边界：其公开 `endpoint.json` 有意把 `cdnBaseUrl` 留空，避免继承上游 Cindy
更新渠道；正式构建必须回到发布时已批准并烘焙的同一清单根。不得把空值直接拼成
`/manifest-*.json` 相对路径。

该优先级由 `updateBaseUrl.test.ts` 的纯函数测试与 `manifestService.test.ts` 的服务接线测试
共同锁定。修改端点清单解析时必须同时验证应用 manifest 与 Agent 运行时资产下载，不能只
验证 `endpoint.json` 自举成功。
