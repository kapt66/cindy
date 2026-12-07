import type { AgentKind, EngineKind } from '@cindy/maker-core';
import path from 'node:path';

import { isMekaAssistantSession } from '../../shared/mekaAssistantSession.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import type { MekaP4SettingsService } from '../meka-settings/service.js';
import type { MekaRouterService } from '../meka-settings/routerService.js';
import { classifyRemoteSessionTransport } from '../maker-host/remote-session-routing.js';
import { createLogger } from '../logger.js';
import type { OrcaLeadSessionSnapshot } from './orcaWorkerCreationService.js';

const log = createLogger('meka-worker-target');

export interface MekaWorkerTargetInput {
  lead: OrcaLeadSessionSnapshot;
  agent: EngineKind;
  requestedWorkingDir?: string;
  requestedRemoteHostId?: string;
}

export type MekaWorkerTargetResult =
  | { ok: true; workingDir: string; remoteHostId?: string }
  | { ok: false; errorCode: 'INVALID_PARAMS' | 'NOT_FOUND'; message: string };

function looksLikeMekaServer(projectName: string, projectDescription: string | null): boolean {
  return /server|服务器|saga2[-_ ]?server/i.test(`${projectName} ${projectDescription ?? ''}`);
}

/**
 * `mcpr:<instanceId>` 上可以创建 Worker 的 Agent。
 *
 * 三个引擎在 MCPRouter 上都有**已实现、共用同一接缝**的远端 transport：Claude Code 走
 * cc-mgr byte stream，Codex 走 app-server tunnel，Pi 走 `pi-mcpr-remote.ts` 的
 * `mode=pi`(数据面) + `mode=exec`(文件/执行面)。`maker-ipc/register.ts` 的
 * `ensureRemoteReadyForSessionStart` 对三者在 `mcpr:` 上一律早返回，引擎级静态门禁
 * (`MCPR_AGENT_UNSUPPORTED`)已随 `mode=pi` 落地撤除。因此这里与普通远端任务同口径：
 * 只要 transport 存在就允许，不再按引擎单独设卡。
 *
 * 已知能力差异(不是本入口的限制)：`mode=pi` 有意不投影控制端 in-process MCP bridge
 * (见 `docs/dev-rules/pi-harness.md`「MCPRouter 远端(MCPR)」)，所以 Pi 远端 Worker 没有
 * `orca_worker_bridge` 的手动 `send_to_lead`，回报走 Host 侧 auto-bridge；用户显式配置的
 * 外部 HTTP MCP 仍直连可用。SAGA2 战斗服务器只读核查链仍只映射 Claude/Codex
 * (`workerAgentForInstance`)，那是产品裁决，与本入口的 Worker 目标白名单无关。
 */
const MCPR_WORKER_AGENTS: ReadonlySet<EngineKind> = new Set<EngineKind>([
  'claude-code',
  'codex',
  'pi',
  'acp',
]);

export interface MekaCombatServerWorkerTarget {
  remoteHostId: string;
  workerAgent: Extract<AgentKind, 'claude-code' | 'codex'>;
}

function workerAgentForInstance(
  agentType: string,
): MekaCombatServerWorkerTarget['workerAgent'] | null {
  if (agentType === 'claude') return 'claude-code';
  if (agentType === 'codex') return 'codex';
  return null;
}

export async function resolveUniqueBoundMekaServerTarget(deps: {
  router: Pick<MekaRouterService, 'listProjectBindings' | 'listInstances'>;
  projectId: string;
  probeCodexCapability: (instanceId: string) => Promise<void>;
  probeClaudeCapability: (instanceId: string) => Promise<void>;
}): Promise<MekaCombatServerWorkerTarget | null> {
  const [bindings, instances] = await Promise.all([
    deps.router.listProjectBindings(deps.projectId),
    deps.router.listInstances(),
  ]);
  const candidates = instances.flatMap((instance) => {
    const workerAgent = workerAgentForInstance(instance.agentType);
    return bindings.includes(instance.id) &&
      instance.supported &&
      instance.available &&
      looksLikeMekaServer(instance.projectName, instance.projectDescription) &&
      workerAgent
      ? [{ instance, workerAgent }]
      : [];
  });
  const probed = await Promise.allSettled(
    candidates.map(async ({ instance, workerAgent }) => {
      if (workerAgent === 'claude-code') await deps.probeClaudeCapability(instance.id);
      else await deps.probeCodexCapability(instance.id);
      return { remoteHostId: instance.remoteHostId, workerAgent };
    }),
  );
  const ready = probed.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  for (const [index, result] of probed.entries()) {
    if (result.status === 'fulfilled') continue;
    const candidate = candidates[index];
    log.warn('bound Meka server capability hello failed', {
      projectId: deps.projectId,
      instanceId: candidate?.instance.id ?? '<unknown>',
      workerAgent: candidate?.workerAgent ?? '<unknown>',
      error: result.reason instanceof Error ? result.reason.message : String(result.reason),
    });
  }
  return ready.length === 1 ? ready[0]! : null;
}

export function createMekaWorkerTargetResolver(deps: {
  p4: Pick<MekaP4SettingsService, 'get'>;
  router: Pick<MekaRouterService, 'listProjectBindings' | 'listInstances'>;
}) {
  const normalizeLocalPath = (value: string) => {
    const normalized = path.resolve(value);
    return process.platform === 'win32' ? normalized.toLocaleLowerCase() : normalized;
  };

  /**
   * 远端 Worker 目标的唯一校验路径（显式目标与 Lead 继承共用）。
   *
   * `remoteHostId` 是 transport 身份而不是主机名：先走全进程唯一的
   * `classifyRemoteSessionTransport`，只接受 MCPRouter（`mcpr:`）。非 MCPR 的远端身份
   * （SSH / PSB / 畸形值）必须明确失败，绝不回退成本地 P4 Worker —— 否则 Lead 在远端、
   * Worker 却在本机 P4 目录跑，任务与回报都会错位。
   *
   * 实例合法性不在这里另起一套查找：稳定 id 用 `parseMcprRemoteHostId` 解析，绑定、
   * 实例与在线状态复用 router 的 `listProjectBindings` / `listInstances` 结果。绑定或可用性
   * 失败逐项报错（不 fallback），并以注册表值而不是请求值填充工作目录与 host。
   */
  async function resolveRemoteWorkerTarget(
    projectId: string,
    remoteHostId: string,
    agent: EngineKind,
  ): Promise<MekaWorkerTargetResult> {
    const transport = classifyRemoteSessionTransport(remoteHostId);
    if (transport !== 'mcpr') {
      const targetKind = transport === 'psb' ? 'a PSB remote workspace' : 'an SSH remote host';
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message:
          `Meka Worker targets must be the local P4 workspace or a bound MCPRouter instance; ` +
          `${remoteHostId} is ${targetKind}, not an MCPRouter instance`,
      };
    }
    if (!MCPR_WORKER_AGENTS.has(agent)) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: 'MCPRouter Workers support Claude Code, Codex, Pi and plugin engines only',
      };
    }
    const instanceId = parseMcprRemoteHostId(remoteHostId);
    if (!instanceId) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: 'invalid MCPRouter Worker target',
      };
    }
    try {
      const [bindings, instances] = await Promise.all([
        deps.router.listProjectBindings(projectId),
        deps.router.listInstances(),
      ]);
      if (!bindings.includes(instanceId)) {
        return {
          ok: false,
          errorCode: 'INVALID_PARAMS',
          message: `MCPRouter instance ${instanceId} is not bound to this Meka project`,
        };
      }
      const instance = instances.find((candidate) => candidate.id === instanceId);
      if (!instance) {
        return {
          ok: false,
          errorCode: 'NOT_FOUND',
          message: `MCPRouter instance ${instanceId} was not found`,
        };
      }
      if (!instance.supported || !instance.available) {
        return {
          ok: false,
          errorCode: 'INVALID_PARAMS',
          message: `MCPRouter instance ${instanceId} is unavailable or unsupported`,
        };
      }
      return {
        ok: true,
        workingDir: instance.workingDir,
        remoteHostId: instance.remoteHostId,
      };
    } catch (error) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: error instanceof Error ? error.message : 'MCPRouter is unavailable',
      };
    }
  }

  return async function resolveMekaWorkerTarget(
    input: MekaWorkerTargetInput,
  ): Promise<MekaWorkerTargetResult> {
    const { lead, agent, requestedWorkingDir, requestedRemoteHostId } = input;
    // 身份判定走 shared helper（成对绑定 / 旧 kind='meka' / 旧角色标记）：新 Meka 会话是
    // 普通 workspaceKind + 绑定，kind 只作展示，不能再用它决定是否走 Meka 目标解析。
    if (!isMekaAssistantSession(lead)) {
      if (requestedWorkingDir !== undefined || requestedRemoteHostId !== undefined) {
        return {
          ok: false,
          errorCode: 'INVALID_PARAMS',
          message: 'custom Worker targets are only supported for Meka sessions',
        };
      }
      return {
        ok: true,
        workingDir: lead.workingDir ?? '',
        ...(lead.remoteHostId ? { remoteHostId: lead.remoteHostId } : {}),
      };
    }
    if (!lead.mekaProjectId) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: 'Meka Lead session has no project binding',
      };
    }

    // Worker 目标的唯一来源裁决：
    //   1. 显式目标（MCP `create_worker` 的 `remote_host_id`，或首个 Worker 弹窗的
    //      MCPRouter 选择）优先；
    //   2. 否则 Meka Lead 继承自己的远端 host —— 远程 MCPR Lead 的 Worker 必须落在
    //      同一实例，不能因为缺显式目标就退回本地 P4 校验；
    //   3. 两者都没有 = 本地 Meka Lead，只有这时才校验 P4 root。
    // 继承到的远端身份若不是 MCPR（SSH / PSB），由 resolveRemoteWorkerTarget 明确失败，
    // 不静默当成本地 Worker。
    const inheritedRemoteHostId = lead.remoteHostId?.trim() || null;
    const explicitRemoteHostId = requestedRemoteHostId?.trim() || null;
    const remoteHostId = explicitRemoteHostId ?? inheritedRemoteHostId;
    if (remoteHostId) {
      return resolveRemoteWorkerTarget(lead.mekaProjectId, remoteHostId, agent);
    }

    const p4 = await deps.p4.get();
    if (!p4.p4RootPath) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: 'Configure the Meka P4 root before creating a Worker',
      };
    }
    const allowedLocalDirectories = [p4.p4RootPath, ...p4.extraDirs];
    const requestedLocalDirectory = requestedWorkingDir ?? p4.p4RootPath;
    const requestedKey = normalizeLocalPath(requestedLocalDirectory);
    const allowed = allowedLocalDirectories.some(
      (directory) => normalizeLocalPath(directory) === requestedKey,
    );
    if (!allowed) {
      return {
        ok: false,
        errorCode: 'INVALID_PARAMS',
        message: 'Meka local Workers must use the configured P4 root or a recognized subfolder',
      };
    }
    return { ok: true, workingDir: requestedLocalDirectory };
  };
}
