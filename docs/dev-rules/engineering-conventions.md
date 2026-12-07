# 通用工程规范（不可约简判断）

> **读取时机**：新增测试、设计 IPC 风格、优化读取/缓存/轮询性能或落地 i18n 术语之前
> **适用路径**：按主题

（裸 `console.log`、`as IpcErrorCode`、手写 `[CODE]` 正则、SVG 动画、生产/单测 `nonBigintInode`、单测 `resetModules`/`realWaits`/`sourceReads`、`sendSync`、i18n key/术语门禁均已由 CI 机械阻断。）

- **IPC 风格取舍**：默认 `throwIpcError(validCode, msg)` + Renderer `extractIpcError`；仅当查询型 handler 失败后界面仍需结构化 fallback data 才能渲染时使用 `{ success: false, error, ...default }`。
- **测试价值与确定性**：经生产入口测可观察结果（不测源码字面量、不重复 happy path）；默认 `unit` 5 秒预算内用进程内 DI + `vi.useFakeTimers()` / 显式 Promise gate（禁止真假时钟混用、固定端口或裸短睡眠）；线上弱网/竞态故障优先沉淀为毫秒级假时钟确定性回归单测；跨平台宿主路径用 `path.join`/`path.resolve`，逻辑协议路径写明 `/` 契约。
- **数据读取与缓存判断**：单次用户动作复用同一份快照；读/轮询路径禁止写事务；不可见/卸载后停轮询（同时监听主进程窗口隐藏广播，不只看 `visibilityState`）；缓存按 `owner/revision/query/targetDevice` 隔离且有界；收到变化通知先过滤并合并突发刷新；跨页面/tooltip 复用的声明（如快捷键）优先单源注册表驱动。
- **术语与防冲突**：禁止用 `sed`/正则按术语表批量替换（同形异义须结合英文源与语境）；中文变体按书写体系命名（简体中文/繁体中文，不按地区）；新增多 PR 登记表采用「一文件一项」或按键排序，避免共享追加点。

## Meka 命名、测试与配置

- `meka/main` 新增的代码和构建名称使用 `meka`，上游已有名称与已发布标识沿用原名。Windows 远程桌面 host 的 cdylib 目标名固定为 `cindy_meka_windows_desktop_host_napi`，与二进制目标区分，避免并发链接争用同名 PDB（`LNK1201`）。Forge 对外仍产出 `cindy-windows-desktop-host.exe` 和 `cindy-windows-desktop-host.node`。
- Windows 的 Vitest 由 Node 直接启动。`planPnpmArgBatches` 分块必须保留文件并集及顺序，每批带全量 exclude，任一失败计为该 tier 失败，剩余批次继续执行。已有 shard 与 package script 保持单批。平台与用例的超时以 Vitest 配置为准。
- `check:settings-search` 在常规 CI 以可信事件 base 对照。Meka push 只对确认属于上游同步的 merge 使用第二父，要求第二父属于 `origin/main` 历史且第一父不属于，进行中合并优先用 `MERGE_HEAD`。普通功能 merge 仍用事件 base。
- 模型可见性由显式 override 优先，再读当前目录 `defaultEnabled`。老 profile 仅在没有初始化记录时补种一次，快照不决定可见性。向 Main 镜像 override 时不带快照，只有 override 无法解析时才使用失败关闭策略。应用内列表和 IM `/model` 共用此语义（[白名单](meka-whitelist-verification.md) WL-10）。
