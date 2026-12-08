# 新工作区彻底去 MCPR 化 + PSB 网页端完善 — 分包并行执行计划（WP7 / WP8a / WP8b）

> **文档编号**：`10-web-and-workspace-demcpr-plan`  
> **对应设计文档**：`docs/plans/auto-review-collab/09-web-and-workspace-demcpr-design.md`  
> **执行模式**：3 个文件 **100% 互斥** 的并行工作包（WP7 / WP8a / WP8b）→ 定向单测与门禁校验 → PSB 测试服真实构建部署与接口/页面实测 → 本地 Cindy Dev 实启双轨端到端验证。

---

## 1. 三工作包零文件冲突矩阵

| 工作包 | 所属仓库 | 负责人角色 | 独占修改/新建文件边界 | 交集 |
| :--- | :--- | :--- | :--- | :---: |
| **WP7** | PSB（`runtime-17`） | PSB 网页端 + 最小服务端工程师 | `packages/web/src/app/{cindy-meka-routes,nav,router}.ts(x)` 及导航测试、`packages/web/src/features/auto-review/**`（新建）、`packages/web/src/pages/remote-workspace-overview-page.tsx`、`packages/server/src/http/routes/auto-review.ts` & `packages/server/src/infrastructure/review-route-inputs.ts`（仅增 `workspaceId`/`batchId` 查询过滤） | **0 冲突** |
| **WP8a** | Cindy 主仓 | Cindy 客户端前端/Preload 工程师 | `apps/desktop/src/preload/preload.ts`（仅 `mekaSettings`）、`apps/desktop/src/renderer/vite-env.d.ts`（仅 `mekaSettings`）、`renderer/hooks/useRemoteProjectBackend.ts`（新建）、`DeviceSwitcherPill.tsx`、`FolderPickerPopover.tsx`、`NewMakerDraftRoute.tsx`、`CreateWorkerPopover.tsx`、`MekaProjectRoleEditorRoute.tsx`、`MekaAssistantSettingsSection.tsx` + 对应单测 | **0 冲突** |
| **WP8b** | Plugins（`runtime-16`） | 远程项目插件工程师 | `mcpr-project-manager/{ghost.json,locales/*.json,panel.html,panel.js,main.js,skills/submit-flow/SKILL.md}` + `.dev/tests/mcpr-project-manager.test.ts` | **0 冲突** |

**全局禁改文件清单（所有 WP 严禁触碰）**：
- `runtime-16/meka-p4/*`、`runtime-16/meka-workspace/*`
- `runtime-17/packages/remote-client/src/stream/*`
- `runtime-17/packages/server/src/infrastructure/db/migrations/001`~`081`（零修改、零新迁移）
- Cindy 仓 `apps/desktop/src/main/localDb/schema.ts`、`apps/desktop/src/renderer/components/chat/ErrorBanner.tsx`、`CCAgentSessionView.tsx`、`ChatInput.tsx`（保留存量 `mcpr:` 历史会话运行时兼容）
- PSB 生产部署环境（只允许部署测试服 `https://mekabot-test.meka.pawdy.fun/`）

---

## 2. 冻结接口与状态契约

### 2.1 PSB `GET /api/auto-review/runs` 可选查询扩展（WP7，向后兼容）

```ts
// packages/server/src/http/routes/auto-review.ts query schema 增量字段（全部可选）
{
  projectKey?: string;
  jiraKey?: string;
  sessionId?: string;
  batchId?: string;      // 新增：按批次过滤多仓 Run
  workspaceId?: string;  // 新增：匹配 targetKey === 'psb:' + workspaceId || targetKey.startsWith('psb:' + workspaceId + '::')
  limit?: number;        // 默认 50，最大 200
  offset?: number;       // 默认 0
}
```

### 2.2 Cindy Preload & Renderer 双轨 Hook 契约（WP8a）

```ts
// apps/desktop/src/preload/preload.ts -> window.electronAPI.mekaSettings
setRemoteProjectBackend: (backend: RemoteProjectBackend) => Promise<MekaP4Settings>;

// apps/desktop/src/renderer/hooks/useRemoteProjectBackend.ts
export function useRemoteProjectBackend(): {
  backend: RemoteProjectBackend;                  // 加载中安全默认 'psb'
  source: 'env' | 'config' | 'default';
  loaded: boolean;
  setBackend: (next: RemoteProjectBackend) => Promise<MekaP4Settings>;
};
```

### 2.3 「远程项目」插件 PSB 轨零 MCPR 露出契约（WP8b）

- 当 `cindy.mcpr.status()` 返回 `backend === 'psb'`（或未返回 `backend` 时默认 `'psb'`）：
  - `panel.html` 首屏静态文案 + `panel.js` 全部渲染文案/按钮/弹窗/错误提示：**正则 `/mcpr/i` 匹配数为 0**；
  - `main.js` 的 `list_tools` 输出（`summary`、`rules`、`categories`、`workflows`、`operations`）：**正则 `/mcpr/i` 匹配数为 0**（`mcpr_status` 仅在 `call_tool` 保留静默兼容别名，不在 `psb` 轨 `list_tools` 列出）；
  - `create_worker` 引导明确指向 `psb-workspace:<workspaceId>`，提审引导明确指向「Meka 工作区（`meka-workspace`）」。
- 当 `backend === 'mcpr'`：既有 MCPRouter 功能与 `v1.0.71` 单测 100% 回归通过。

---

## 3. 各工作包详细任务清单

### WP7：PSB 网页端完善（`runtime-17`）

- **独占修改/新建文件**：
  1. `packages/server/src/http/routes/auto-review.ts`（`query` 增加可选 `batchId`、`workspaceId`）
  2. `packages/server/src/infrastructure/review-route-inputs.ts`（`list()` 支持 `batchId` 与 `workspaceId` 精确/前缀过滤）
  3. `packages/server/src/http/routes/auto-review.test.ts`（补 `batchId`/`workspaceId` 列表过滤单测）
  4. `packages/web/src/app/cindy-meka-routes.ts`（新增 `CINDY_MEKA_AUTO_REVIEW_PATH = '/cindy-meka/auto-review'`、`CINDY_MEKA_AUTO_REVIEW_DETAIL_PATH`、`CINDY_MEKA_AUTO_REVIEW_TITLE_ZH = '自动提审'`）
  5. `packages/web/src/app/nav.ts` & `packages/web/src/app/router.tsx`（在 `CindyMeka` 分组下注册「自动提审」及详情路由，`alsoBelow: true`）
  6. `packages/web/src/app/{nav.test.ts,primary-nav.test.ts,nav-state.test.ts}`（同步更新导航树断言）
  7. `packages/web/src/features/auto-review/`（新建）：
     - `types.ts` & `api.ts`（封装 `/api/auto-review/dashboard`、`/runs`、`/runs/:runId`、`/runs/:runId/actions`）
     - `AutoReviewStageBadge.tsx` & `AutoReviewLeaseBadge.tsx`（阶段进度条 + `activeLease` 持有人与倒计时徽章）
     - `AutoReviewDashboardPage.tsx`（项目筛选 + 状态 Tab + `JiraKey` 搜索 + 按批次/JiraKey 多仓聚合视图 + 双轨策略只读说明条）
     - `AutoReviewRunDetailPage.tsx`（详情概览 + 关联远程工作区链接 + `authorizedPaths` + `reviewVerdict` + 带 `expectedRevision` 的高风险批准/退回/中止/恢复操作 + 审计时间线）
     - `WorkspaceAutoReviewCard.tsx`（工作区详情页关联提审摘要卡）
     - `auto-review-pages.test.ts`（新建：覆盖多仓批次聚合、活跃租约展示、终审动作 `expectedRevision` 发送与 `409` 刷新、工作区关联卡）
  8. `packages/web/src/pages/remote-workspace-overview-page.tsx` & `remote-workspace-overview-page.test.ts`（挂载 `<WorkspaceAutoReviewCard workspaceId={workspaceId} />`）
- **验证命令**：
  - 服务端：`pnpm --filter @psb/server test -- src/http/routes/auto-review.test.ts src/http/auth-route-policy.test.ts src/http/docs-catalog-wiring.test.ts`
  - 网页端：`pnpm --filter @psb/web test`（含 `nav.test.ts`、`primary-nav.test.ts`、`nav-state.test.ts`、`auth-gate.test.ts`、`remote-workspace-overview-page.test.ts`、`auto-review-pages.test.ts`）+ `pnpm --filter @psb/web build`

### WP8a：Cindy 客户端新工作区彻底去 MCPR 化（主仓）

- **独占修改/新建文件**：
  1. `apps/desktop/src/preload/preload.ts`（`mekaSettings` 新增 `setRemoteProjectBackend`）
  2. `apps/desktop/src/renderer/vite-env.d.ts`（同步 `mekaSettings.setRemoteProjectBackend` 类型）
  3. `apps/desktop/src/renderer/hooks/useRemoteProjectBackend.ts`（新建）
  4. `apps/desktop/src/renderer/components/new-chat/DeviceSwitcherPill.tsx`（无 `onMcpRemoteSelect` 且未选中 `mcprSelected` 时完全隐藏 MCPR 渠道）
  5. `apps/desktop/src/renderer/components/new-chat/FolderPickerPopover.tsx`（PSB 轨下不渲染 `MekaRemoteSessionPicker` 与 MCPR 连接入口）
  6. `apps/desktop/src/renderer/features/cc-agent/NewMakerDraftRoute.tsx`（接入 `useRemoteProjectBackend`：PSB 轨跳过 `router.get()` 且不传 MCPR 入口）
  7. `apps/desktop/src/renderer/features/cc-agent/CreateWorkerPopover.tsx`（PSB 轨拉取 `psbRemote.listWorkspaces()` 展示 PSB 远程工作区目标，提交 `psb-workspace:<id>` 且零调用 `router.listInstances()`；`mcpr` 轨与存量 `mcpr:` Lead 保持旧行为）
  8. `apps/desktop/src/renderer/features/cc-agent/MekaProjectRoleEditorRoute.tsx`（PSB 轨隐藏 `<MekaProjectRemoteInstances />`，展示简洁 PSB 远程工作区引导）
  9. `apps/desktop/src/renderer/components/settings/MekaAssistantSettingsSection.tsx`（新增「远程项目后端」切换控件；PSB 轨隐藏 MCPRouter 管理区，仅在已有残留登录态时给出一键断开按钮）
  10. 单测：`useRemoteProjectBackend.test.ts`（新建）、`DeviceSwitcherPill.test.tsx`、`CreateWorkerPopover.test.tsx`、`MekaAssistantSettingsSection.test.tsx`
- **验证命令**：
  - 定向 Vitest 单测全绿
  - `pnpm --filter desktop typecheck`
  - `pnpm check:host-channels`、`pnpm check:brand-terminology`、`dialogScrimDismissal.test.ts`、`modalSurfaceContract.test.ts`

### WP8b：`runtime-16/mcpr-project-manager/` 远程项目插件 PSB 轨零 MCPR 露出

- **独占修改文件**：
  1. `mcpr-project-manager/ghost.json`（保留 `id` 与 `slots`，清理所有对外文案中的 MCPR 字样，版本号 `1.1.1`）
  2. `mcpr-project-manager/locales/zh-CN.json` & `locales/en.json`（彻底去除对外文案中的 MCPR/MCPRouter）
  3. `mcpr-project-manager/panel.html`（中性首屏文案，默认隐藏 `#connectRouterButton`）
  4. `mcpr-project-manager/panel.js`（默认后端改 `'psb'`；错误/遮罩/子模块提示按 `state.backend` 分流，PSB 轨零 MCPR 文案）
  5. `mcpr-project-manager/main.js`（`list_tools` 按 `provider.backend` 动态输出指引与操作集：PSB 轨零 `mcpr:` / `MCPRouter` 文案，暴露 `remote_status` 并保留 `mcpr_status` 调用兼容）
  6. `mcpr-project-manager/skills/submit-flow/SKILL.md`（PSB 主路径前置，MCPR 兼容说明后置隔离）
  7. `mcpr-project-manager/.dev/tests/mcpr-project-manager.test.ts`（新增严格正则断言：PSB 轨下 `panel.html` 初始文本、`list_tools` 全部输出、错误提示零匹配 `/mcpr/i`；切 `mcpr` 轨全部旧单测 100% 通过）
- **验证命令**：
  - 在 `runtime-16` 运行 `mcpr-project-manager/.dev/tests/mcpr-project-manager.test.ts` 全绿

---

## 4. 真实环境实测验收方案（绝不口头宣称完成）

### 阶段 1：三仓单测、构建与静态门禁
- WP7：`@psb/server` 定向单测 + `@psb/web` 单测 + `pnpm --filter @psb/web build` 全绿；
- WP8a：Cindy 定向单测 + `desktop typecheck` + `check:host-channels` + `check:brand-terminology` 全绿；
- WP8b：`mcpr-project-manager.test.ts` 全绿。

### 阶段 2：PSB 测试服真实部署与网页/接口实测（严禁碰生产）
1. 在 `runtime-17` 执行测试服快速部署：
   - 仅改网页时：`node deploy/test-fast.mjs --web`
   - 含 `routes/auto-review.ts` 过滤参数时：`node deploy/test-fast.mjs --server --web`
   - 核验脚本自动通过 `/api/health` 200 与 `/` sha256 对齐自检。
2. 真实 HTTP / 浏览器验证（`https://mekabot-test.meka.pawdy.fun/`）：
   - `GET /cindy-meka/auto-review`、`GET /remote/workspaces` 返回 `200` 且前端资源加载无 404/500、控制台零报错；
   - `GET /api/auto-review/dashboard`、`GET /api/auto-review/runs?workspaceId=<真实测试工作区ID>` 返回 `200` 真实数据；
   - 网页端打开 `/cindy-meka/auto-review`：确认展示多仓批次聚合卡片、阶段进度条与 `activeLease` 徽章；进入某条测试 Run 详情页 `/cindy-meka/auto-review/:runId` 验证审计时间线与动作按钮（高风险测试单验证批准/退回/中止回执，并核实刷新后状态一致）；
   - 打开 `/remote/workspaces/:workspaceId`：确认「关联自动提审」卡正常列出该工作区提审单并可点击跳转；打开新建工作区弹窗确认零 MCPR 露出。

### 阶段 3：本地 Cindy Dev 实启端到端验证
1. **PSB 轨实启验收**：
   - 使用 `CINDY_MEKA_PSB_HOST=mekabot-test.meka.pawdy.fun`、`CINDY_MEKA_REMOTE_PROJECT_BACKEND=psb` 及 `--isolated=dev` 启动本地 Cindy Dev。
   - 逐项核验：
     1. 新建任务页：点设备切换胶囊仅见「本机 / 已配对设备 / 远程工作区」，**零 MCPR 选项、零 MCPR 网络报错**；
     2. 创建 Orca Worker 弹窗：列出的是 PSB 远程工作区目标而非 MCPRouter 实例，成功创建绑定 PSB 工作区的子 Worker；
     3. Meka 项目编辑页 & 设置页：项目页不显示 MCPR 实例区；设置页默认选中「PSB 远程工作区」且收起 MCPRouter 管理区；
     4. 打开「远程项目」插件面板与调用 `list_tools`：全链路标题、按钮、空态、错误提示与工具指引 **零 MCPR / MCPRouter 露出**。
2. **MCPR 轨回退回归验证**：
   - 以 `CINDY_MEKA_REMOTE_PROJECT_BACKEND=mcpr` 重启 Cindy Dev（或在设置页切回 MCPR 兼容模式）：
   - 核验新建页 MCPR 渠道、设置页 MCPRouter 管理区、「远程项目」插件 MCPR 轨均可正常恢复使用，且此前创建的 PSB 会话不受影响。
