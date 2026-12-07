import type { MekaWorkspaceServerStartRequest, MekaWorkspaceServerStartView } from '../../shared/meka-workspace-server-start.js';
import type { MekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';
import { readPsbWorkspaceServerOperationResult } from '../../shared/psb-workspace-server.js';
import type { PsbRemoteService } from './index.js';
import { PSB_WORKSPACE_SERVER_START_GUARD } from './psbClient.js';

type MekaServerPluginOperation = 'meka_server_start_status' | 'start_servers';
export const MEKA_SERVER_START_NOT_DISPATCHED = Symbol('meka-server-start-not-dispatched');
const PSB_WORKSPACE_TARGET_PREFIX = 'psb-workspace:';
type PsbTarget = {
  workspaceId: string;
  service: Pick<PsbRemoteService, 'workspaceServerStatus' | 'workspaceServerAction' | 'workspaceServerOperation'>;
};
type Attempt = {
  scope: string; sessionId: string; projectId: string; workspaceId?: string;
  instanceId: string; dispatching: boolean;
} & ({ backend: 'psb'; operationId?: string } & PsbTarget | { backend: 'mcpr' });
type Status = MekaWorkspaceServerStartView['status'];

export interface MekaWorkspaceServerStartDeps<Owner = unknown> {
  resolvePsb?(request: MekaWorkspaceServerStartRequest, isCurrent: () => boolean): Promise<PsbTarget | 'unavailable' | null>;
  resolve(request: MekaWorkspaceServerStartRequest, isCurrent: () => boolean): Promise<{
    bindings: MekaWorkspaceBindings;
    plugin?: 'plugin-missing' | 'plugin-unsupported' | {
      key: string;
      call(operation: MekaServerPluginOperation, instanceId: string): Promise<unknown>;
    };
  } | null>;
  captureOwner(): Owner;
  isOwnerCurrent(owner: Owner): boolean;
  ownerScope(owner: Owner): string | null;
}

function resolveMekaWorkspaceServerInstance(bindings: MekaWorkspaceBindings) {
  if (bindings.status !== 'bound') return { status: bindings.status } as const;
  if (bindings.ids.size > 1 || bindings.instances.length > 1) return { status: 'ambiguous-binding' } as const;
  const instance = bindings.instances[0];
  return instance?.available
    ? { status: 'resolved', instanceId: instance.id } as const
    : { status: 'unavailable' } as const;
}

function mekaServerResult(value: unknown, instanceId: string) {
  const response = value as { result?: { instanceId?: unknown; status?: unknown } } | null;
  if (response?.result?.instanceId !== instanceId) return 'unavailable';
  const status = response.result.status;
  return status === 'ready' || status === 'busy' || status === 'running' ||
    status === 'needs-configuration' || status === 'no-programs' ||
    status === 'plugin-unsupported' ? status : 'unavailable';
}

export function createMekaWorkspaceServerStart<Owner>(deps: MekaWorkspaceServerStartDeps<Owner>) {
  const starting = new Set<string>();
  const attempts = new Set<Attempt>();
  const writeRevisions = new Map<string, number>();
  let writeRevision = 0;
  const unavailable = { status: 'unavailable' } as const;

  function findAttempt(scope: string, request: MekaWorkspaceServerStartRequest, workspaceId?: string, mcprId?: string) {
    for (const attempt of attempts) {
      if (attempt.scope === scope && (
        attempt.sessionId === request.sessionId || (workspaceId !== undefined && attempt.workspaceId === workspaceId) ||
        (mcprId !== undefined && attempt.backend === 'mcpr' && attempt.instanceId === mcprId) ||
        (attempt.projectId === request.projectId && (attempt.workspaceId === undefined ||
          (workspaceId === undefined && mcprId !== undefined)))
      )) return attempt;
    }
    return undefined;
  }

  function targetKeys(
    scope: string, request: MekaWorkspaceServerStartRequest, workspaceId: string | undefined,
    mcprId: string | undefined, recording: boolean,
  ) {
    const targets = [['session', request.sessionId]];
    if (workspaceId !== undefined) targets.push(['psb', workspaceId]);
    if (mcprId !== undefined) targets.push(['mcpr', mcprId]);
    // A project is the common identity only if one route lacks a PSB workspace ID.
    if (recording || workspaceId === undefined) targets.push(['project', request.projectId]);
    if (!recording || workspaceId === undefined) targets.push(['project-without-psb', request.projectId]);
    return targets.map(([kind, id]) => JSON.stringify([scope, kind, id]));
  }

  function hasNewerWrite(revision: number, scope: string, request: MekaWorkspaceServerStartRequest, workspaceId?: string, mcprId?: string) {
    return targetKeys(scope, request, workspaceId, mcprId, false).some(key => (writeRevisions.get(key) ?? 0) > revision);
  }

  function reserve(attempt: Attempt, request: MekaWorkspaceServerStartRequest, revision: number) {
    const { scope, workspaceId } = attempt;
    const mcprId = attempt.backend === 'mcpr' ? attempt.instanceId : undefined;
    if (findAttempt(scope, request, workspaceId, mcprId) || hasNewerWrite(revision, scope, request, workspaceId, mcprId)) return false;
    attempts.add(attempt);
    writeRevision++;
    for (const key of targetKeys(scope, request, workspaceId, mcprId, true)) writeRevisions.set(key, writeRevision);
    return true;
  }

  async function readPsbReceipt(target: PsbTarget, operationId: string, current: () => boolean): Promise<Status> {
    const result = await target.service.workspaceServerOperation({ workspaceId: target.workspaceId, operationId });
    if (!current() || result.kind !== 'operation' || result.view.operationId !== operationId) return 'unconfirmed';
    const { view } = result;
    if (view.state === 'queued' || view.state === 'running') return 'busy';
    if (view.state !== 'succeeded') return 'unavailable';
    const receipt = readPsbWorkspaceServerOperationResult(view.result);
    return receipt?.action === 'start' && receipt.status.supported && receipt.status.state === 'running'
      ? 'running' : 'unconfirmed';
  }

  async function observe(
    attempt: Attempt, request: MekaWorkspaceServerStartRequest, target: PsbTarget | null, current: () => boolean,
  ): Promise<MekaWorkspaceServerStartView> {
    const { instanceId } = attempt;
    if (attempt.dispatching) return { status: 'busy', instanceId };
    try {
      let status: Status = 'unconfirmed';
      if (attempt.backend === 'psb') {
        if (attempt.operationId) {
          status = await readPsbReceipt(attempt, attempt.operationId, current);
        } else if (target?.workspaceId === attempt.workspaceId) {
          const result = await target.service.workspaceServerStatus(target.workspaceId);
          if (result.kind === 'ready' && result.status.supported && result.status.reasonZh === null) {
            if (result.status.state === 'running') status = 'running';
            if (['starting', 'building'].includes(result.status.state)) status = 'busy';
          }
        }
      }
      if (attempt.backend === 'mcpr') {
        const latest = await deps.resolve(request, current);
        if (!current()) return unavailable;
        if (latest?.plugin && typeof latest.plugin !== 'string') {
          const binding = resolveMekaWorkspaceServerInstance(latest.bindings);
          if (binding.status === 'resolved' && binding.instanceId === instanceId) {
            const observed = mekaServerResult(await latest.plugin.call('meka_server_start_status', instanceId), instanceId);
            if (observed === 'running' || observed === 'busy') status = observed;
          }
        }
      }
      if (!current()) return unavailable;
      if (status === 'running' || status === 'unavailable') attempts.delete(attempt);
      return { status, instanceId };
    } catch {
      return current() ? { status: 'unconfirmed', instanceId } : unavailable;
    }
  }

  async function readPreferred(request: MekaWorkspaceServerStartRequest, scope: string, current: () => boolean, revision: number) {
    const target = await deps.resolvePsb?.(request, current) ?? null;
    if (!current() || target === 'unavailable') return { kind: 'blocked' } as const;
    let attempt = findAttempt(scope, request, target?.workspaceId);
    if (attempt) return { kind: 'observed', view: await observe(attempt, request, target, current) } as const;
    if (!target) return { kind: 'fallback', target } as const;

    const result = await target.service.workspaceServerStatus(target.workspaceId);
    if (!current()) return { kind: 'blocked' } as const;
    attempt = findAttempt(scope, request, target.workspaceId);
    if (attempt) return { kind: 'observed', view: await observe(attempt, request, target, current) } as const;
    // Even an already settled write can make the earlier status sample stale.
    if (hasNewerWrite(revision, scope, request, target.workspaceId)) return { kind: 'blocked' } as const;
    const state = result.kind === 'ready' ? result.status : null;
    // An ambiguous 403/404 is top-level unsupported. Only a successful,
    // authorized status response may approve use of the backup backend.
    if (state && !state.supported && state.state === 'unsupported') return { kind: 'fallback', target } as const;
    const status: Status = !state?.supported ? 'unavailable'
      : state.state === 'not-configured' ? 'ready'
        : state.reasonZh !== null ? 'unavailable'
          : state.state === 'stopped' ? 'ready'
            : state.state === 'running' ? 'running'
              : ['starting', 'stopping', 'building'].includes(state.state) ? 'busy' : 'unavailable';
    return { kind: 'selected', target, instanceId: PSB_WORKSPACE_TARGET_PREFIX + target.workspaceId, status } as const;
  }

  async function sendPsb(attempt: Attempt & { backend: 'psb' }, request: MekaWorkspaceServerStartRequest, target: PsbTarget,
    current: () => boolean): Promise<MekaWorkspaceServerStartView> {
    const { instanceId } = attempt;
    try {
      const input = { workspaceId: target.workspaceId, action: 'start' as const, [PSB_WORKSPACE_SERVER_START_GUARD]: current };
      const result = await target.service.workspaceServerAction(input);
      if (result.kind === 'rejected') {
        attempts.delete(attempt);
        return current() ? { status: 'unavailable', instanceId } : unavailable;
      }
      if (result.kind !== 'accepted') return current() ? { status: 'unconfirmed', instanceId } : unavailable;
      attempt.operationId = result.operationId;
    } catch {
      // The transport may have lost the response after the server accepted it.
      return current() ? { status: 'unconfirmed', instanceId } : unavailable;
    } finally {
      attempt.dispatching = false;
    }
    return current() ? observe(attempt, request, target, current) : unavailable;
  }

  return async (request: MekaWorkspaceServerStartRequest): Promise<MekaWorkspaceServerStartView> => {
    const owner = deps.captureOwner();
    const scope = deps.ownerScope(owner);
    const current = () => deps.isOwnerCurrent(owner);
    if (scope === null || !current()) return unavailable;
    const sessionKey = JSON.stringify([scope, request.sessionId]);
    if (starting.has(sessionKey)) return request.action === 'start'
      ? { status: 'busy', instanceId: request.expectedInstanceId } : { status: 'busy' };
    if (request.action === 'start') starting.add(sessionKey);
    try {
      const revision = writeRevision;
      const original = findAttempt(scope, request);
      if (original?.sessionId === request.sessionId && original.projectId === request.projectId &&
          (original.backend === 'mcpr' || original.operationId !== undefined)) {
        return await observe(original, request, null, current);
      }
      const preferred = await readPreferred(request, scope, current, revision);
      if (!current() || preferred.kind === 'blocked') return unavailable;
      if (preferred.kind === 'observed') return preferred.view;
      const { target } = preferred;
      if (preferred.kind === 'selected') {
        const { instanceId, status } = preferred;
        if (request.action === 'read') return { status, instanceId };
        if (request.expectedInstanceId !== instanceId) return unavailable;
        if (status !== 'ready') return { status, instanceId };
        const latest = await deps.resolvePsb?.(request, current);
        if (!current() || !latest || latest === 'unavailable' || !target ||
            latest.workspaceId !== target.workspaceId || latest.service !== target.service) return unavailable;
        const attempt = { backend: 'psb' as const, scope, sessionId: request.sessionId, projectId: request.projectId,
          ...target, instanceId, dispatching: true };
        if (!reserve(attempt, request, revision)) return { status: 'busy', instanceId };
        return await sendPsb(attempt, request, target, current);
      }

      if (request.action === 'start' && request.expectedInstanceId.startsWith(PSB_WORKSPACE_TARGET_PREFIX)) return unavailable;
      const fallback = await deps.resolve(request, current);
      if (!current()) return unavailable;
      if (!fallback) return { status: 'unbound' };
      const resolved = resolveMekaWorkspaceServerInstance(fallback.bindings);
      if (resolved.status !== 'resolved') return resolved;
      const { instanceId } = resolved;
      const prior = findAttempt(scope, request, target?.workspaceId, instanceId);
      if (prior) return await observe(prior, request, target, current);
      if (request.action === 'start' && request.expectedInstanceId !== instanceId) return unavailable;
      const { plugin } = fallback;
      if (!plugin || typeof plugin === 'string') return { status: plugin ?? 'plugin-unsupported' };
      const status = mekaServerResult(await plugin.call('meka_server_start_status', instanceId), instanceId);
      if (!current()) return unavailable;
      const pending = findAttempt(scope, request, target?.workspaceId, instanceId);
      if (pending) return await observe(pending, request, target, current);
      if (request.action === 'read' || status !== 'ready') return { status, instanceId };
      if (deps.resolvePsb) {
        const verified = await readPreferred(request, scope, current, revision);
        if (!current() || verified.kind !== 'fallback' || verified.target?.workspaceId !== target?.workspaceId) return unavailable;
      }
      const latest = await deps.resolve(request, current);
      if (!current() || !latest?.plugin || typeof latest.plugin === 'string' || latest.plugin.key !== plugin.key) return unavailable;
      const verifiedBinding = resolveMekaWorkspaceServerInstance(latest.bindings);
      if (verifiedBinding.status !== 'resolved' || verifiedBinding.instanceId !== instanceId) return unavailable;
      const attempt = { backend: 'mcpr' as const, scope, sessionId: request.sessionId, projectId: request.projectId,
        workspaceId: target?.workspaceId, instanceId, dispatching: true };
      if (!reserve(attempt, request, revision)) return { status: 'busy', instanceId };
      try {
        const result = await latest.plugin.call('start_servers', instanceId);
        if (result === MEKA_SERVER_START_NOT_DISPATCHED) {
          attempts.delete(attempt);
          return unavailable;
        }
        if (!current()) return unavailable;
        const receipt = result as { result?: { instanceId?: unknown; status?: unknown } } | null;
        if (receipt?.result?.instanceId !== instanceId ||
            !['running', 'already-running'].includes(String(receipt.result.status))) return { status: 'unconfirmed', instanceId };
        const verified = mekaServerResult(await latest.plugin.call('meka_server_start_status', instanceId), instanceId);
        if (!current()) return unavailable;
        if (verified === 'running') attempts.delete(attempt);
        return { status: verified === 'running' || verified === 'busy' ? verified : 'unconfirmed', instanceId };
      } catch {
        return current() ? { status: 'unconfirmed', instanceId } : unavailable;
      } finally {
        attempt.dispatching = false;
      }
    } catch {
      return unavailable;
    } finally {
      if (request.action === 'start') starting.delete(sessionKey);
    }
  };
}
