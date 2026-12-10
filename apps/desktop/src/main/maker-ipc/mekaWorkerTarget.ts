import type { AgentKind } from '@cindy/maker-core';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { isMekaAssistantSession } from '../../shared/mekaAssistantSession.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { buildPsbRemoteHostId, buildPsbVirtualWorkingDir, isPsbAgentKind, isPsbSessionHeaderTransport, parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { buildPsbWorkspaceHostId, buildPsbProjectHostId, DEFAULT_REMOTE_PROJECT_BACKEND, parsePsbProjectHostId, parsePsbWorkspaceHostId, PSB_WORKSPACE_HOST_PREFIX, type RemoteProjectBackend } from '../../shared/remoteProjectBackend.js';
import { isPsbProjectErrorCode, readPsbSessionProjectId, type PsbRemoteProjectBridge } from '../../shared/psb-remote-project.js';
import type { PsbRemoteService } from '../remote-workspace/index.js';
import type { MekaP4SettingsService } from '../meka-settings/service.js';
import type { MekaRouterService } from '../meka-settings/routerService.js';
import { classifyRemoteSessionTransport } from '../maker-host/remote-session-routing.js';
import { createLogger } from '../logger.js';
import type { OrcaLeadSessionSnapshot } from './orcaWorkerCreationService.js';

const log = createLogger('meka-worker-target');

export type PsbWorkerTargetPort = Pick<PsbRemoteService, 'listWorkspaces' | 'ensureWorkspaceLocked' | 'createSession'> & {
  sessionStatus: PsbRemoteService['sessionTarget'];
};
type GetBackend = () => RemoteProjectBackend | Promise<RemoteProjectBackend>;

export interface MekaWorkerTargetInput {
  lead: OrcaLeadSessionSnapshot;
  agent: AgentKind;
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
const MCPR_WORKER_AGENTS: ReadonlySet<AgentKind> = new Set<AgentKind>([
  'claude-code',
  'codex',
  'pi',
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
  psb?: Pick<PsbWorkerTargetPort, 'listWorkspaces'>;
  project?: Pick<PsbRemoteProjectBridge, 'listProjects'>;
  getBackend?: GetBackend;
}): Promise<MekaCombatServerWorkerTarget | null> {
  if ((await deps.getBackend?.() ?? DEFAULT_REMOTE_PROJECT_BACKEND) === 'psb') {
    try {
      const projects = await deps.project?.listProjects() ?? [];
      const projectCandidates = projects.filter(project => project.state === 'ready' && project.clientOnline === true &&
        looksLikeMekaServer(project.name, [project.projectName, project.templateKey].filter((value): value is string => typeof value === 'string').join(' ')));
      if (deps.project) {
        const candidate = projectCandidates.length === 1 ? projectCandidates[0] : undefined;
        const host = candidate && buildPsbProjectHostId(candidate.id);
        return host && parsePsbProjectHostId(host) ? { remoteHostId: host, workerAgent: 'claude-code' } : null;
      }
      const workspaces = await deps.psb?.listWorkspaces() ?? [];
      const candidates = workspaces.filter(workspace => workspace.clientOnline && workspace.occupancy.byMe &&
        workspace.state === 'ready' && looksLikeMekaServer(workspace.title, workspace.templateTitle));
      const workspace = candidates.length === 1 ? candidates[0] : undefined;
      return workspace && parsePsbWorkspaceHostId(buildPsbWorkspaceHostId(workspace.id))
        ? { remoteHostId: buildPsbWorkspaceHostId(workspace.id), workerAgent: 'claude-code' }
        : null;
    } catch {
      return null;
    }
  }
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
  p4: { get(): Promise<Pick<Awaited<ReturnType<MekaP4SettingsService['get']>>, 'p4RootPath' | 'extraDirs'>> };
  router: Pick<MekaRouterService, 'listProjectBindings' | 'listInstances'>;
  psb?: PsbWorkerTargetPort;
  project?: Pick<PsbRemoteProjectBridge, 'getProject' | 'createProjectAgentSession'> & Partial<Pick<PsbRemoteProjectBridge, 'listProjects'>>;
  getBackend?: GetBackend;
  captureScope?: () => () => boolean;
}) {
  const normalizeLocalPath = (value: string) => {
    const normalized = path.resolve(value);
    return process.platform === 'win32' ? normalized.toLocaleLowerCase() : normalized;
  };

  /**
   * MCPRouter binding checks for explicit and inherited targets.
   *
   * 实例合法性不在这里另起一套查找：稳定 id 用 `parseMcprRemoteHostId` 解析，绑定、
   * 实例与在线状态复用 router 的 `listProjectBindings` / `listInstances` 结果。绑定或可用性
   * 失败逐项报错（不 fallback），并以注册表值而不是请求值填充工作目录与 host。
   */
  async function resolveRemoteWorkerTarget(
    projectId: string,
    remoteHostId: string,
    agent: AgentKind,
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
        message: 'MCPRouter Workers support Claude Code, Codex and Pi only',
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

  async function resolvePsbWorkerTarget(remoteHostId: string, agent: AgentKind, isCurrent: () => boolean, leadPsbId?: string): Promise<MekaWorkerTargetResult> {
    const psb = deps.psb;
    if (!isPsbAgentKind(agent)) return {
      ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB Workers require a PSB connection and Claude Code, Codex or Pi',
    };
    const sessionId = isPsbSessionHeaderTransport(remoteHostId) ? parsePsbRemoteHostId(remoteHostId) : null;
    const projectId = parsePsbProjectHostId(remoteHostId);
    const createProjectWorker = async (id: string): Promise<MekaWorkerTargetResult> => {
      try {
        if (!deps.project) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB_WORKER_TARGET_UNAVAILABLE' };
        if (!isCurrent()) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB_WORKER_SCOPE_CHANGED' };
        const item = await deps.project.getProject(id);
        if (!isCurrent()) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB_WORKER_SCOPE_CHANGED' };
        if (item.id !== id || item.state !== 'ready') return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PROJECT_STATE_CONFLICT' };
        const created = await deps.project.createProjectAgentSession(id, { agentKind: agent, title: 'Orca Worker', clientRequestId: randomUUID() });
        if (!isCurrent()) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB_WORKER_SCOPE_CHANGED' };
        const workerSessionId = created.session.id;
        if (typeof workerSessionId !== 'string' || !workerSessionId) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB did not return a Worker session id' };
        if (created.session.agentKind !== agent || !isPsbSessionHeaderTransport(buildPsbRemoteHostId(workerSessionId)) ||
            workerSessionId === leadPsbId || workerSessionId === sessionId) {
          return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB_WORKER_TARGET_UNAVAILABLE' };
        }
        return { ok: true, remoteHostId: buildPsbRemoteHostId(workerSessionId), workingDir: `/psb-project/${id}` };
      } catch (error) {
        const failure = error as { code?: unknown; detailsCode?: unknown; failure?: { code?: unknown } } | null;
        const code = [failure?.detailsCode, failure?.failure?.code, failure?.code].find(isPsbProjectErrorCode);
        return { ok: false, errorCode: 'INVALID_PARAMS', message: isCurrent() ? code ?? 'PSB_WORKER_TARGET_UNAVAILABLE' : 'PSB_WORKER_SCOPE_CHANGED' };
      }
    };
    if (projectId) return createProjectWorker(projectId);
    if (!psb) return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB Workers require a PSB connection' };
    let workspaceId = parsePsbWorkspaceHostId(remoteHostId);
    try {
      const assertCurrent = () => {
        if (!isCurrent()) throw new Error('PSB_WORKER_SCOPE_CHANGED');
      };
      assertCurrent();
      if (sessionId) {
        const { session, workspace } = await psb.sessionStatus(sessionId);
        assertCurrent();
        const projectFromSession = session.id === sessionId ? readPsbSessionProjectId(session) : null;
        if (projectFromSession) return createProjectWorker(projectFromSession);
        if (session.id !== sessionId || !workspace || session.workspaceId !== workspace.id) {
          return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB session workspace does not match the target' };
        }
        workspaceId = workspace.id;
      }
      if (!workspaceId || !parsePsbWorkspaceHostId(buildPsbWorkspaceHostId(workspaceId))) {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: 'Invalid PSB Worker target' };
      }
      await psb.ensureWorkspaceLocked(workspaceId, { allowAutoOccupy: false });
      assertCurrent();
      const { session, workspace } = await psb.createSession({
        workspaceId, agentKind: agent, title: 'Orca Worker', clientRequestId: randomUUID(),
      });
      assertCurrent();
      const workerHost = buildPsbRemoteHostId(session.id);
      if (!isPsbSessionHeaderTransport(workerHost) || session.id === sessionId || session.id === leadPsbId ||
          session.workspaceId !== workspaceId || workspace.id !== workspaceId || session.agentKind !== agent) {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: 'PSB did not allocate an independent Worker session' };
      }
      return { ok: true, remoteHostId: workerHost,
        workingDir: buildPsbVirtualWorkingDir({ workspaceId, directoryName: workspace.directoryName }) };
    } catch (error) {
      const failure = error as { code?: unknown; detailsCode?: unknown; failure?: { code?: unknown } } | null;
      const reported = failure?.detailsCode ?? failure?.failure?.code ?? failure?.code;
      const code = reported === 'WORKSPACE_NOT_OCCUPIED' || reported === 'WORKSPACE_OCCUPIED_BY_OTHER' ? `PSB_${reported}`
        : typeof reported === 'string' && /^PSB_[A-Z_]+$/u.test(reported) ? reported
          : !isCurrent() ? 'PSB_WORKER_SCOPE_CHANGED' : 'PSB_WORKER_TARGET_UNAVAILABLE';
      return { ok: false, errorCode: 'INVALID_PARAMS', message: code };
    }
  }

  return async function resolveMekaWorkerTarget(
    input: MekaWorkerTargetInput,
  ): Promise<MekaWorkerTargetResult> {
    const { lead, agent, requestedWorkingDir, requestedRemoteHostId } = input;
    const isCurrent = deps.captureScope?.() ?? (() => true);
    const inheritedRemoteHostId = lead.remoteHostId?.trim() || null;
    const leadTransport = classifyRemoteSessionTransport(inheritedRemoteHostId);
    const leadIsPsb = leadTransport === 'psb' || parsePsbProjectHostId(inheritedRemoteHostId) !== null;
    const leadPsbId = parsePsbRemoteHostId(inheritedRemoteHostId) ?? undefined;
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
      if (leadIsPsb && inheritedRemoteHostId) {
        return resolvePsbWorkerTarget(inheritedRemoteHostId, agent, isCurrent, leadPsbId);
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

    // A remote Lead keeps its transport even after the setting changes.
    const explicitRemoteHostId = requestedRemoteHostId?.trim() || null;
    const remoteHostId = explicitRemoteHostId ?? inheritedRemoteHostId;
    if (remoteHostId) {
      const targetTransport = remoteHostId.startsWith(PSB_WORKSPACE_HOST_PREFIX) || parsePsbProjectHostId(remoteHostId)
        ? 'psb' : classifyRemoteSessionTransport(remoteHostId);
      if ((targetTransport === 'psb' || targetTransport === 'mcpr') &&
          targetTransport !== (leadTransport === 'local' ? await deps.getBackend?.() ?? DEFAULT_REMOTE_PROJECT_BACKEND : leadIsPsb ? 'psb' : leadTransport)) {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: 'Worker target does not match the PSB/MCPRouter backend for this Lead' };
      }
      if (targetTransport === 'psb') return resolvePsbWorkerTarget(remoteHostId, agent, isCurrent, leadPsbId);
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
