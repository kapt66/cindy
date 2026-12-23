import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { z } from 'zod';
import type { XdtHelperToolRegistry } from '../lizi_xdtHelperToolRegistry.js';
import type { ControlResult } from '../lizi_xdtHelperMcpServer.js';
import { savedTeamCreationInput, type SavedTeamStart } from '../orca/savedTeamCreation.js';
import { okPayload, errorPayload } from './_payload.js';

export interface StartTeamDeps {
  sessionId: string | undefined;
  vendorOptions: Record<string, unknown> | undefined;
  getSessionContext?: () => {
    sessionId?: string;
    vendorOptions?: Record<string, unknown>;
  };
  supportsSavedTeams?: boolean;
  startTeam: (params: {
    leadSessionId: string;
    workerPermissionMode?: 'auto' | 'bypassPermissions';
    savedTeam?: SavedTeamStart;
  }) => Promise<
    ControlResult<
      {
        teamId: string;
        workerPermissionMode: 'auto' | 'bypassPermissions';
        reused?: boolean;
        firstWorkerPermissionMode?: 'auto' | 'bypassPermissions';
        firstWorkerPermissionModeUpgraded?: true;
        firstWorkerPermissionModeReason?: 'remote-worker-requires-full-access';
      },
      'USER_CANCELLED' | 'CONFIRM_TIMEOUT' | 'ALREADY_ENABLED' | 'CONFLICT'
    >
  >;
}

const DESCRIPTION =
  "为当前 session 创建 orca team, 进入多 worker 协同模式。" +
  "失败码: LEAD_NOT_SUPPORTED / WORKER_CANNOT_NEST / ALREADY_ENABLED / USER_CANCELLED / CONFIRM_TIMEOUT。" +
  "Worker 默认权限由 worker_permission_mode 决定。Auto 写操作须有用户原话或获批插件委派；没有用户直接参与的 Worker 请用完全访问。远程 Worker 的 Auto 会由宿主升为完全访问并回显 permission_mode_upgraded=true，只影响本次 Worker。" +
  "【成为 Lead 后的等待方式】派单成功后直接结束本轮(报告会作为下一条消息送达);若本轮必须拿到结果,调用一次 wait_for_worker,不要 bash sleep,也不要轮询 worker_status / read_worker。" +
  "显式指定后,它会成为 UI 与 agent tool 后续创建 Worker 的共同默认权限;不改变 Lead 自己的权限。从 auto 升级到 bypassPermissions 时,若 Lead 本身不是完全访问,主机会等待用户确认;取消或超时不会更新偏好、也不会开启 team。" +
  "注:start_team 开启的是 session 级、持久、UI 可见的多 worker 协同。若用户要的是一个 subagent(一次性、用完即弃的子任务执行体),请用你自己的原生 subagent 机制(如 Codex 的 spawn_agent、Claude Code 的 Task 工具),不要为此 start_team 开协同。" +
  "Orca 协同永远不是 subagent 的替代品;你没有原生 subagent 机制时,如实告知用户并请他决定,不要拿 Orca 顶替,也不要自己起进程冒充。";

const READ_ONLY_WORKFLOW_LOCK_VENDOR_OPTION = "mekaLockWorkerPermissionMode";

const SAVED_TEAM_DESCRIPTION = '\n注: 用户要用常用团队开启协同时，传入 list_saved_teams 返回的 saved_team_id。可同时传 expected_revision；找不到模板或版本冲突时不会开启协同。协同已开启时，请改用 create_workers。协同开启后按模板顺序创建成员；已创建的成员会保留，请按回执如实报告成功数量和逐项失败原因。模板只创建成员，不派发任务；成员建好后，有具体任务再派。本机创建仍会有 Worker 就绪的占位回合。仍须通过现有权限、目录和成员审批；模板里的 Full access 不代表用户已授权。';

export function registerStartTeamTool(
  registry: XdtHelperToolRegistry,
  deps: StartTeamDeps,
): void {
  registry.register({
    name: 'start_team',
    category: 'control',
    description: DESCRIPTION + (deps.supportsSavedTeams ? SAVED_TEAM_DESCRIPTION : ''),
    inputShape: {
      ...(deps.supportsSavedTeams ? savedTeamCreationInput : {}),
      worker_permission_mode: z
        .enum(["auto", "bypassPermissions"])
        .optional()
        .describe(
          "Worker 创建默认权限。未显式指定且没有团队权限记录时，完全访问的 Lead 默认 bypassPermissions，其余沿用已保存偏好；没有保存过偏好时初始为 bypassPermissions（full access），但可显式选择 auto，手动选择后 UI 与后续 create_worker/create_workers 都沿用该模式。Auto 需要用户原话或插件委派才允许写，没有用户直接参与的 Worker（尤其远程 Worker）不要选 auto；远程 Worker 在 auto 下会被主机强制升级为 full access 并在创建结果回显。当前 session 已是 Lead 时须显式指定才能更新默认值。",
        ),
    },
    handler: async ({ worker_permission_mode, saved_team_id, expected_revision }) => {
      const ctx = deps.getSessionContext?.() ?? deps;
      if (!ctx.sessionId) {
        return errorPayload(
          "LEAD_NOT_SUPPORTED",
          `当前 MCP 调用没有绑定 ${BRAND_NAME} session, 无法作为 Lead 启动协同。`,
        );
      }
      const role = ctx.vendorOptions?.orcaRole;
      if (role === "worker") {
        return errorPayload(
          "WORKER_CANNOT_NEST",
          "start_team 是 Orca worker 协同入口,不是 subagent 入口。若用户明确要求 subagent / 子代理,请使用你自己的原生 subagent 机制(如 Codex 的 spawn_agent、Claude Code 的 Task/Agent 工具),不要使用 Orca start_team / create_worker。没有原生 subagent 机制时如实告知用户,Orca 协同不是它的替代品。",
        );
      }
      if (role === 'lead' && worker_permission_mode === undefined && saved_team_id === undefined) {
        return errorPayload(
          "ALREADY_ENABLED",
          "当前 session 已是 Lead, 已有 active workflow。",
        );
      }

      if (expected_revision !== undefined && saved_team_id === undefined) {
        return errorPayload('INVALID_PARAMS', 'expected_revision 只能与 saved_team_id 一起传。');
      }
      if (saved_team_id !== undefined) {
        return errorPayload('UNSUPPORTED_CAPABILITY', '当前宿主不支持使用常用团队开启协同。');
      }
      const effectiveWorkerPermissionMode =
        ctx.vendorOptions?.[READ_ONLY_WORKFLOW_LOCK_VENDOR_OPTION] === true
          ? 'auto'
          : worker_permission_mode;
      const result = await deps.startTeam({
        leadSessionId: ctx.sessionId,
        workerPermissionMode: effectiveWorkerPermissionMode,
      });
      if (!result.ok) {
        if (
          result.errorCode === "HOST_NOT_READY" ||
          result.errorCode === "USER_CANCELLED" ||
          result.errorCode === "CONFIRM_TIMEOUT"
        ) {
          return errorPayload(result.errorCode, result.message);
        }
        return errorPayload("INTERNAL", result.message);
      }

      return okPayload({
        team_id: result.teamId,
        worker_permission_mode: result.workerPermissionMode,
        reused: result.reused === true,
        ...(result.firstWorkerPermissionMode
          ? {
              first_worker_permission_mode: result.firstWorkerPermissionMode,
              ...(result.firstWorkerPermissionModeUpgraded
                ? {
                    first_worker_permission_mode_upgraded: true,
                    ...(result.firstWorkerPermissionModeReason
                      ? { first_worker_permission_mode_reason: result.firstWorkerPermissionModeReason }
                      : {}),
                    first_worker_permission_mode_note: FIRST_WORKER_PERMISSION_NOTE,
                  }
                : {}),
            }
          : {}),
      });
    },
  });
}

export const FIRST_WORKER_PERMISSION_NOTE =
  "这是首个 Worker 实际启动的权限，不是团队默认偏好：远程/跨设备 Worker 在团队偏好为 auto 时会被主机强制以完全访问（bypassPermissions）启动，只作用于该 Worker，不写用户全局 Worker 偏好；本机 Worker 不升级。";
