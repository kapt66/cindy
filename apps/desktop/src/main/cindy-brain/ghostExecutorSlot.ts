/**
 * 执行器调用槽（插件 → 插件，一次性、单工具、深度 1）。
 *
 * 设计依据：`.docs/development/submit-flow-v3-plan.md` §P3 与
 * `docs/dev-rules/plugin-security-and-authoring.md`。
 *
 * 为什么单独一层：提交流程在"确认"之后需要**直接**调用执行器插件（例如 `meka-p4` 的
 * `p4_submit`）。把这件事交给模型就等于每次都多一轮、且模型可以拿错参数。本槽让
 * 调用方插件在**同一次工具调用**里把这件事做完，但授权面被压到最窄：
 *
 * - 只允许调用方 manifest 里 `executor.targets` **声明过的** (ghostId, tool)；
 * - 禁止自调用；目标必须在当前会话可用（已装 + 启用 + 可见）；
 * - 深度 1：正在被当执行器跑的插件，不能再发起执行器调用；
 * - 真正的派发交给注入的 `run`——它必须是模型 `ghost_call` 走的**同一条完整授权链**，
 *   本槽不碰派发器、不复制可见性/审批/会话上下文。
 */

import type { MekaExecutorBinding } from './mekaSubmitApproval.js';

const MAX_ARGS_BYTES = 256 * 1024;
const GHOST_ID = /^[a-z][a-z0-9-]{0,31}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export interface GhostExecutorDeclaration {
  ghostId: string;
  tools: string[];
}

export interface GhostExecutorCallRequest {
  ghostId: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface GhostExecutorSlotPorts {
  mekaBatch?: {
    execute(
      caller: string, payload: Record<string, unknown>, request: GhostExecutorCallRequest,
      run: (binding: MekaExecutorBinding) => Promise<Record<string, unknown>>,
    ): Promise<Record<string, unknown>>;
  };
  /** 调用方 manifest 声明的执行器目标（空数组 = 没申请这项能力）。 */
  declared(callerGhostId: string): GhostExecutorDeclaration[];
  /** 目标在当前会话是否可用（已装 + 启用 + 可见）。 */
  available(ghostId: string): boolean;
  /** 走与模型 `ghost_call` 相同的完整授权链。 */
  run(
    callerGhostId: string,
    request: GhostExecutorCallRequest,
    context: { sessionId?: string; mekaBinding?: MekaExecutorBinding },
  ): Promise<Record<string, unknown>>;
}

export interface GhostExecutorSlot {
  handle(
    callerGhostId: string,
    payload: unknown,
    context?: { sessionId?: string },
  ): Promise<Record<string, unknown>>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deny(errorCode: string, message: string): Record<string, unknown> {
  return { ok: false, errorCode, message };
}

export function createGhostExecutorSlot(ports: GhostExecutorSlotPorts): GhostExecutorSlot {
  /** 正在作为执行器目标跑着的插件：用来把调用深度锁在 1。 */
  const executingTargets = new Set<string>();

  return {
    async handle(callerGhostId, payload, context = {}) {
      if (!isPlainObject(payload) || payload.type !== 'executor-request') {
        return deny('INVALID_PARAMS', 'executor-request 载荷必须是对象');
      }
      const target = payload.ghostId;
      if (typeof target !== 'string' || !GHOST_ID.test(target)) {
        return deny('INVALID_PARAMS', 'executor-request.ghostId 必须是合法插件 id');
      }
      const tool = payload.tool;
      if (typeof tool !== 'string' || !TOOL_NAME.test(tool)) {
        return deny('INVALID_PARAMS', 'executor-request.tool 必须是合法工具名');
      }
      const args = payload.args ?? {};
      if (!isPlainObject(args)) return deny('INVALID_PARAMS', 'executor-request.args 必须是对象');
      let encoded: string;
      try {
        encoded = JSON.stringify(args);
      } catch {
        return deny('INVALID_PARAMS', 'executor-request.args 必须能序列化');
      }
      if (encoded.length > MAX_ARGS_BYTES) {
        return deny('INVALID_PARAMS', 'executor-request.args 过大');
      }
      if (target === callerGhostId) {
        return deny('PERMISSION_DENIED', '不允许调用自己');
      }
      if (executingTargets.has(callerGhostId)) {
        return deny('DEPTH_EXCEEDED', '执行器调用只允许一层');
      }
      const declared = ports.declared(callerGhostId);
      const entry = declared.find((item) => item.ghostId === target);
      if (!entry || !entry.tools.includes(tool)) {
        return deny('PERMISSION_DENIED', '插件没有声明这个执行器工具');
      }
      if (!ports.available(target)) {
        return deny('TARGET_UNAVAILABLE', '目标插件当前不可用（未安装、已停用或不可见）');
      }
      const request = { ghostId: target, tool, args };
      const run = async (mekaBinding?: MekaExecutorBinding) => {
        if (executingTargets.has(target)) return deny('DEPTH_EXCEEDED', '执行器正在执行另一次调用');
        executingTargets.add(target);
        try {
          return await ports.run(callerGhostId, request, mekaBinding
            ? { sessionId: mekaBinding.sessionId, mekaBinding }
            : context);
        } finally {
          executingTargets.delete(target);
        }
      };
      try {
        if (payload.approvalId !== undefined || payload.targetId !== undefined) {
          return ports.mekaBatch ? await ports.mekaBatch.execute(callerGhostId, payload, request, run)
            : deny('PERMISSION_DENIED', '当前宿主不支持 Meka 提交批次');
        }
        return await run();
      } catch (error) {
        return deny(
          'EXECUTOR_FAILED',
          '执行器调用失败：' + (error instanceof Error ? error.message : String(error)),
        );
      }
    },
  };
}
