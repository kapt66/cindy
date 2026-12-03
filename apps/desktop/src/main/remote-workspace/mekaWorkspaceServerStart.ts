import type { MekaWorkspaceServerStartRequest, MekaWorkspaceServerStartView } from '../../shared/meka-workspace-server-start.js';
import type { MekaWorkspaceBindings } from '../../shared/meka-workspace-bindings.js';

type MekaServerPluginOperation = 'meka_server_start_status' | 'start_servers';

export interface MekaWorkspaceServerStartDeps {
  resolve(request: MekaWorkspaceServerStartRequest, isCurrent: () => boolean): Promise<{
    bindings: MekaWorkspaceBindings;
    plugin?: 'plugin-missing' | 'plugin-unsupported' | {
      key: string;
      call(operation: MekaServerPluginOperation, instanceId: string): Promise<unknown>;
    };
  } | null>;
  captureOwner(): unknown;
  isOwnerCurrent(owner: unknown): boolean;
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

export function createMekaWorkspaceServerStart(deps: MekaWorkspaceServerStartDeps) {
  const starting = new Set<string>();
  return async (request: MekaWorkspaceServerStartRequest): Promise<MekaWorkspaceServerStartView> => {
    const owner = deps.captureOwner();
    const current = () => deps.isOwnerCurrent(owner);
    const unavailable = { status: 'unavailable' } as const;
    let dispatched = false;
    try {
      const scope = await deps.resolve(request, current);
      if (!current()) return unavailable;
      if (!scope) return { status: 'unbound' };
      const resolved = resolveMekaWorkspaceServerInstance(scope.bindings);
      if (resolved.status !== 'resolved') return resolved;
      const { instanceId } = resolved;
      if (request.action === 'start' && request.expectedInstanceId !== instanceId) return unavailable;
      const { plugin } = scope;
      if (!plugin || typeof plugin === 'string') return { status: plugin ?? 'plugin-unsupported' };
      const key = JSON.stringify([plugin.key, instanceId]);
      if (starting.has(key)) return { status: 'busy', instanceId };
      if (request.action === 'start') starting.add(key);
      try {
        const status = mekaServerResult(await plugin.call('meka_server_start_status', instanceId), instanceId);
        if (!current()) return unavailable;
        if (request.action === 'read' || status !== 'ready') return { status, instanceId };
        const latest = await deps.resolve(request, current);
        if (!current() || !latest?.plugin || typeof latest.plugin === 'string' || latest.plugin.key !== plugin.key) {
          return unavailable;
        }
        const verifiedBinding = resolveMekaWorkspaceServerInstance(latest.bindings);
        if (verifiedBinding.status !== 'resolved' || verifiedBinding.instanceId !== instanceId) return unavailable;
        dispatched = true;
        const result = await latest.plugin.call('start_servers', instanceId);
        if (!current()) return unavailable;
        const receipt = result as { result?: { instanceId?: unknown; status?: unknown } } | null;
        if (receipt?.result?.instanceId !== instanceId ||
            !['running', 'already-running'].includes(String(receipt.result.status))) {
          return { status: 'unconfirmed', instanceId };
        }
        const verified = mekaServerResult(await latest.plugin.call('meka_server_start_status', instanceId), instanceId);
        return current()
          ? { status: verified === 'unavailable' || verified === 'ready' ? 'unconfirmed' : verified, instanceId }
          : unavailable;
      } finally {
        if (request.action === 'start') starting.delete(key);
      }
    } catch {
      return current() && dispatched && request.action === 'start'
        ? { status: 'unconfirmed', instanceId: request.expectedInstanceId } : unavailable;
    }
  };
}
