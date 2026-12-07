# Desktop 开发与验证

> **读取时机**：启动/重启/调试 Desktop 或修改 `ui:check` 工具之前
> **适用路径**：`scripts/restart-desktop-remote.mjs`、`scripts/desktop-dev-runner.mjs`、`scripts/dev-terminal.mjs`、`apps/desktop/scripts/ui-page/**`

- worktree 下改动不会热更到其他 checkout 启动的 dev 实例；需独立运行验证时用 `pnpm restart:desktop:remote -- --isolated=@worktree`（以 `DESKTOP_DEV_VERDICT=ready` 为准），Renderer UI 改动优先跑 `pnpm ui:check --changed --theme all`。
- macOS 上需要独立系统终端时，开发版和受监督个人版默认在已安装的 Ghostty 中复用窗口、新开命名标签页，不抢焦点。用 `CINDY_DEV_TERMINAL=auto|ghostty|terminal` 切换；自动模式只在标签页尚未创建时回退到 `Terminal.app`，避免重复启动。标签页由 `/bin/zsh` 执行启动脚本后退出，不依赖用户默认 shell，也不用会保留已退出标签页的 Ghostty surface `command` 模式。
- 清理旧实例的标签页时，只查询正在运行的 Ghostty 或 `Terminal.app`，按旧实例的精确 TTY 匹配；Ghostty 匹配并关闭后不再查询 `Terminal.app`。无法确认终端进程状态时跳过并记录原因，不启动未运行的终端。
- 交互式终端手动启动时，可给 `restart:desktop:remote` / `restart:desktop:local` / `dev:host` / `mobile:sim:start` 传 `--detach-terminal` 或设置 `CINDY_DEV_TERMINAL_DETACH=1`（环境开关仅对交互式 TTY 生效，防无头调用方退出误判；派生标签页写入 `CINDY_DEV_TERMINAL_SPAWNED=1` 防递归，`--reuse-terminal` 始终优先）；其他根 `package.json` 脚本可用 `pnpm dev:terminal <script> [args...]` 直接在 Ghostty 命名标签页中启动。

## Meka Desktop 验证

- 正式与开发安装分别使用 `CindyMeka` 和 `CindyMekaDev` 数据目录，旧 `xdmaker-meka` 仅作只读迁移源。开发验证使用独立 profile，待发布 migration 不进入正式 profile。发布编译、签名、产物完整性与隔离 smoke 见[发布约定](../migrations/cindy-meka-release.md)。
- 登录的 CN / Global 选择器仅出现在标识输入首屏，接在标题后，使用会话草稿同款胶囊分段样式。面板设计坐标为 top 106、h 60，输入框独立下移至 y 180。使用 `--surface-chip`、`--surface-elevated`、`--border-default` 与 `--focus-ring-soft`，选中态禁用品牌红。后续页面与安装身份沿用[区域与版本](../product-rules/region-and-editions.md)。
