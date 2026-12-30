import { randomUUID } from 'node:crypto';

import { ghostInstallApprovalToken, type InstalledGhost } from '../../shared/ghost.js';
import type { PsbRemoteProjectBridge } from './psbRemoteProjectBridge.js';
import { createLogger } from '../logger.js';
import { MekaRouterUnavailableError } from '../meka-settings/mekaRouterFailure.js';
import {
  isMcprScope,
  mcprRouteMatches,
  MCPR_CAPABILITY_CONTRACT_VERSION,
  MCPR_MAX_INPUT_BYTES,
  type McprCallFailure,
  type McprCallRequest,
  type McprCallResponse,
  type McprPluginResponse,
  type McprStatus,
} from '../../shared/mcpr-plugin-capability.js';

type McprService = {
  getPluginCapabilityStatus(): Promise<McprStatus>;
  callPluginCapability(request: McprCallRequest): Promise<McprCallResponse>;
};

const log = createLogger('ghosts:mcpr-slot');

export type McprLocalServerService = {
  configure?(instanceId: string, inputId?: string, value?: string): Promise<unknown>;
  probeProjectConfig?(instanceId: string, sessionId: string, relativeDirectory: string, inputId?: string): Promise<unknown>;
  configureProjectConfig?(instanceId: string, sessionId: string, relativeDirectory: string, inputId?: string): Promise<unknown>;
  prepare(instanceId: string, taskId: string, programId?: string): Promise<unknown>;
  describe?(instanceId: string): Promise<unknown>;
  start(instanceId: string, taskId?: string, programId?: string): Promise<unknown>;
  startAll?(instanceId: string, taskId?: string): Promise<unknown>;
  status(instanceId: string, programId?: string): Promise<unknown>;
  stop(instanceId: string, programId?: string): Promise<unknown>;
  logs(instanceId: string, programId?: string): Promise<unknown>;
};

export interface McprSlotDeps {
  getGhost(id: string): InstalledGhost | null;
  getService(): McprService;
  getLocalServerService?: () => McprLocalServerService | null;
  runMcprLocalServer?: (invoke: (service: McprLocalServerService) => Promise<unknown>) => Promise<unknown>;
  runPsbLocalServer?: (isApproved: () => boolean, invoke: (service: McprLocalServerService) => Promise<unknown>) => Promise<unknown>;
  openLoginWindow?: () => void;
  getToolCallSessionId?: (ghostId: string, callId: string) => string | null;
  getPsbBridge?: () => Promise<PsbRemoteProjectBridge>;
}

const PSB_PROJECT_PLUGIN = 'mcpr-project-manager';

function failure(code: McprCallFailure['code'], message: string): McprCallFailure {
  return { ok: false, contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION, code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invokeLegacyLocal(service: McprLocalServerService | null | undefined,
  invoke: (service: McprLocalServerService) => Promise<unknown>) {
  return service ? invoke(service) : undefined;
}

function serializedInputSize(input: unknown): number | null {
  try {
    const serialized = JSON.stringify(input);
    return typeof serialized === 'string' ? Buffer.byteLength(serialized, 'utf8') : null;
  } catch {
    return null;
  }
}

function valueType(value: unknown): string {
  return value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
}

export function summarizeMcprPreviewOutput(output: unknown): Record<string, unknown> {
  if (!isRecord(output)) return { outputType: valueType(output) };
  const changes = output.changes;
  const records = Array.isArray(changes) ? changes.filter(isRecord) : [];
  return {
    outputType: 'object',
    outputKeys: Object.keys(output).sort(),
    changesType: valueType(changes),
    changesCount: Array.isArray(changes) ? changes.length : undefined,
    invalidChangeCount: Array.isArray(changes) ? changes.length - records.length : undefined,
    trailingSlashPathCount: records.filter(change =>
      typeof change.path === 'string' && /[\\/]$/.test(change.path),
    ).length,
    summaryTypes: Object.fromEntries(
      ['commitSha', 'targetCommitSha', 'upstreamRef', 'ahead', 'behind', 'activeTurnCount', 'workspaceBusy']
        .map(key => [key, valueType(output[key])]),
    ),
    latestCommitType: valueType(output.latestCommit),
    latestCommitKeys: isRecord(output.latestCommit) ? Object.keys(output.latestCommit).sort() : [],
    instanceType: valueType(output.instance),
    instanceKeys: isRecord(output.instance) ? Object.keys(output.instance).sort() : [],
  };
}

export class GhostMcprSlot {
  private readonly diagnosticSignatures = new Map<string, string>();

  constructor(private readonly deps: McprSlotDeps) {}

  private async psbBridge(): Promise<PsbRemoteProjectBridge> {
    if (!this.deps.getPsbBridge) throw new Error('PSB remote project bridge is unavailable');
    return this.deps.getPsbBridge();
  }

  private logCapabilityResult(ghostId: string, route: string, result: McprCallResponse): void {
    if (!result.ok) {
      log.warn('MCPRouter plugin capability call failed', { ghostId, route, code: result.code });
      return;
    }
    if (route !== 'git.preview') return;
    const output = summarizeMcprPreviewOutput(result.output);
    const signature = JSON.stringify(output);
    const key = `${ghostId}:${route}`;
    if (this.diagnosticSignatures.get(key) === signature) return;
    this.diagnosticSignatures.set(key, signature);
    log.info('MCPRouter plugin capability response shape changed', { ghostId, route, output });
  }

  async handleRequest(ghostId: string, payload: unknown): Promise<McprPluginResponse> {
    const ghost = this.deps.getGhost(ghostId);
    const psbAllowed = ghost?.enabled && ghost.manifest.mcpr && ghost.manifest.id === PSB_PROJECT_PLUGIN &&
      ghost.approval?.state === 'approved';
    const approval = psbAllowed ? ghostInstallApprovalToken(ghost.approval) : null;
    const isPsbCurrent = () => {
      const latest = this.deps.getGhost(ghostId);
      return approval !== null && latest?.enabled === true && latest.manifest.id === PSB_PROJECT_PLUGIN &&
        !!latest.manifest.mcpr && latest.approval?.state === 'approved' && ghostInstallApprovalToken(latest.approval) === approval;
    };
    if (isRecord(payload) && payload.operation === 'psb') {
      const denied = { ok: false, contractVersion: 1, code: 'PERMISSION_DENIED', message: 'Remote Project permission is required' } as const;
      if (!psbAllowed) return { operation: 'psb', result: denied };
      try {
        const bridge = await this.psbBridge();
        if (!isPsbCurrent()) return { operation: 'psb', result: denied };
        return { operation: 'psb', result: await bridge.run(payload.input, isPsbCurrent, ghostId) };
      } catch {
        return { operation: 'psb', result: { ok: false, contractVersion: 1, code: 'PSB_UNAVAILABLE', message: 'PSB remote projects are unavailable' } };
      }
    }
    if (!ghost?.enabled || !ghost.manifest.mcpr) {
      return {
        operation: 'call',
        result: failure('FORBIDDEN', '插件未申请 MCPRouter 权限(mcpr 槽),或当前未启用'),
      };
    }
    if (!isRecord(payload)) {
      return {
        operation: 'call',
        result: failure('INVALID_REQUEST', 'mcpr-request 载荷必须是对象'),
      };
    }

    if (payload.operation === 'status') {
      const status = await this.deps.getService().getPluginCapabilityStatus();
      if (psbAllowed && isPsbCurrent()) {
        try {
          const bridge = await this.psbBridge();
          if (isPsbCurrent()) {
            const remoteProjectStatus = await bridge.status();
            if (isPsbCurrent()) return { operation: 'status', status: { ...status, ...remoteProjectStatus } };
          }
        } catch {
        }
      }
      return {
        operation: 'status',
        status,
      };
    }
    if (payload.operation === 'configure-login') {
      const service = this.deps.getService();
      const status = await service.getPluginCapabilityStatus();
      if ((status.remote === 'unauthenticated' || status.remote === 'expired') && this.deps.getService() === service) {
        this.deps.openLoginWindow?.();
      }
      return {
        operation: 'configure-login',
        result:
          status.remote === 'authenticated'
            ? { outcome: 'connected', status }
            : {
                outcome: 'failed',
                status,
                code: status.remote === 'unavailable' ? 'AUTH_UNAVAILABLE' : 'AUTH_REQUIRED',
              },
      };
    }
    if (payload.operation === 'local') {
      const localRoutes = ['server-runtime.build.start', 'server-runtime.build.artifact', 'server-runtime.run.start'];
      if (!localRoutes.some(route => ghost.manifest.mcpr?.routes.some(pattern => mcprRouteMatches(pattern, route))) || !isRecord(payload.input)) {
        return { operation: 'call', result: failure('INVALID_REQUEST', '本地服务器能力不可用或参数无效') };
      }
      const backend = payload.input.backend;
      if (backend !== undefined && backend !== 'psb') {
        return { operation: 'call', result: failure('INVALID_REQUEST', '本地服务器来源无效') };
      }
      if (backend === 'psb' && !isPsbCurrent()) {
        return { operation: 'call', result: failure('FORBIDDEN', '远程项目权限不可用') };
      }
      const action = payload.input.action;
      const instanceId = typeof payload.input.instanceId === 'string' ? payload.input.instanceId : '';
      const taskId = typeof payload.input.taskId === 'string' ? payload.input.taskId : '';
      const programId = typeof payload.input.programId === 'string' ? payload.input.programId : undefined;
      const inputId = typeof payload.input.inputId === 'string' ? payload.input.inputId : undefined;
      const value = typeof payload.input.value === 'string' ? payload.input.value : undefined;
      const toolCallId = typeof payload.input.toolCallId === 'string' ? payload.input.toolCallId : '';
      const relativeDirectory = typeof payload.input.relativeDirectory === 'string' ? payload.input.relativeDirectory : '';
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(instanceId) || (taskId && !/^[A-Za-z0-9._-]{1,128}$/.test(taskId)) ||
        (programId && !/^[A-Za-z0-9._-]{1,64}$/.test(programId)) || (inputId && !/^[A-Za-z0-9._-]{1,64}$/.test(inputId)) ||
        (value !== undefined && (value.length > 4096 || value.includes('\0'))) ||
        (toolCallId && !/^[-A-Za-z0-9._:]{1,128}$/.test(toolCallId)) ||
        (relativeDirectory && (!/^[^\\/\0]{1,128}$/.test(relativeDirectory) || relativeDirectory === '.' || relativeDirectory === '..')) ||
        !['configure', 'probe-project-config', 'configure-project-config', 'describe', 'prepare', 'start', 'start-all', 'status', 'stop', 'stop-all', 'logs'].includes(String(action))) {
        return { operation: 'call', result: failure('INVALID_REQUEST', '本地服务器参数无效') };
      }
      try {
        const projectSessionId = toolCallId ? this.deps.getToolCallSessionId?.(ghostId, toolCallId) ?? '' : '';
        const invoke = async (local: McprLocalServerService) => action === 'configure' ? await (local.configure ? local.configure(instanceId, inputId, value) : Promise.reject(new Error('本地服务器配置能力不可用')))
          : action === 'probe-project-config' ? await (local.probeProjectConfig && projectSessionId && relativeDirectory ? local.probeProjectConfig(instanceId, projectSessionId, relativeDirectory, inputId) : Promise.reject(new Error('项目配置目录探测能力不可用')))
          : action === 'configure-project-config' ? await (local.configureProjectConfig && projectSessionId && relativeDirectory ? local.configureProjectConfig(instanceId, projectSessionId, relativeDirectory, inputId) : Promise.reject(new Error('项目配置目录设置能力不可用')))
          : action === 'describe' ? await (local.describe ? local.describe(instanceId) : local.status(instanceId))
          : action === 'prepare' ? await (programId ? local.prepare(instanceId, taskId, programId) : local.prepare(instanceId, taskId))
            : action === 'start' ? await (programId ? local.start(instanceId, taskId || undefined, programId) : local.start(instanceId, taskId || undefined))
              : action === 'start-all' ? await (local.startAll ? local.startAll(instanceId, taskId || undefined) : local.start(instanceId, taskId || undefined))
                : action === 'status' ? await local.status(instanceId, programId)
                  : action === 'stop' ? await local.stop(instanceId, programId)
                    : action === 'stop-all' ? await local.stop(instanceId)
                    : await local.logs(instanceId, programId);
        const result = await (backend === 'psb'
          ? this.deps.runPsbLocalServer?.(isPsbCurrent, invoke)
          : this.deps.runMcprLocalServer
            ? this.deps.runMcprLocalServer(invoke)
            : invokeLegacyLocal(this.deps.getLocalServerService?.(), invoke));
        if (result === undefined) throw new Error('本地服务器能力不可用');
        return { operation: 'call', result: { ok: true, contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION, route: 'local-server', output: result } };
      } catch (error) {
        return { operation: 'call', result: failure('INVALID_INPUT', error instanceof Error ? error.message : '本地服务器操作失败') };
      }
    }
    if (payload.operation !== 'call' || !isRecord(payload.request)) {
      return {
        operation: 'call',
        result: failure('INVALID_REQUEST', '未知或无效的 MCPRouter 操作'),
      };
    }

    const request = payload.request;
    const route = typeof request.route === 'string' ? request.route : null;
    if (
      request.contractVersion !== MCPR_CAPABILITY_CONTRACT_VERSION ||
      route === null ||
      route === 'server-runtime.build.contract' ||
      !ghost.manifest.mcpr.routes.some((pattern) => mcprRouteMatches(pattern, route))
    ) {
      return {
        operation: 'call',
        result: failure('ROUTE_NOT_DECLARED', '插件未声明该 MCPRouter route'),
      };
    }
    if (request.scope !== undefined && !isMcprScope(request.scope)) {
      return { operation: 'call', result: failure('INVALID_REQUEST', 'MCPRouter scope 无效') };
    }
    if (
      request.callId !== undefined &&
      (typeof request.callId !== 'string' ||
        request.callId.length === 0 ||
        request.callId.length > 128)
    ) {
      return { operation: 'call', result: failure('INVALID_REQUEST', 'MCPRouter callId 无效') };
    }
    const inputBytes = serializedInputSize(request.input);
    if (inputBytes === null || inputBytes > MCPR_MAX_INPUT_BYTES) {
      return {
        operation: 'call',
        result: failure('INVALID_INPUT', 'MCPRouter input 必须是受限大小的 JSON'),
      };
    }

    try {
      const result = await this.deps.getService().callPluginCapability({
        contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
        route,
        input: request.input,
        ...(request.scope !== undefined ? { scope: request.scope } : {}),
        callId: randomUUID(),
      });
      this.logCapabilityResult(ghostId, route, result);
      return { operation: 'call', result };
    } catch (error) {
      const status = isRecord(error) && typeof error.status === 'number' ? error.status : 0;
      const notConfigured =
        error instanceof Error && error.message === 'MCPRouter is not configured';
      return {
        operation: 'call',
        result: failure(
          status === 401 ? 'AUTH_EXPIRED' : notConfigured ? 'AUTH_REQUIRED' : 'AUTH_UNAVAILABLE',
          status === 401
            ? 'MCPRouter 登录已过期'
            : notConfigured
              ? 'MCPRouter 尚未配置'
              : error instanceof MekaRouterUnavailableError
                ? error.message
                : 'MCPRouter 当前不可用',
        ),
      };
    }
  }
}
