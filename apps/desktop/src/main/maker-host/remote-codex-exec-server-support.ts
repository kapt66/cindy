import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';

export type RemoteCodexExecServerCheckResult =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: string };

export interface RemoteCodexExecServerPsbClient {
  readonly id: string;
  readonly online?: boolean;
  readonly platform?: string | null;
  readonly capabilities: {
    readonly windows?: boolean;
    readonly codexExecServer?: boolean;
  };
}

export interface RemoteCodexExecServerPsbSessionTarget {
  readonly session: { readonly clientId?: string | null };
  readonly workspace?: { readonly clientId?: string | null; readonly clientPlatform?: string | null } | null;
}

export interface RemoteCodexExecServerMcprInstance {
  readonly id: string;
  readonly instanceId: string;
  readonly capabilities?: {
    readonly codexExecServer?: boolean;
  };
}

export interface RemoteCodexExecServerSupportPorts {
  readonly getPsbSessionTarget: (sessionId: string) => Promise<RemoteCodexExecServerPsbSessionTarget>;
  readonly listPsbClients: () => Promise<readonly RemoteCodexExecServerPsbClient[]>;
  readonly listMcprInstances: () => Promise<readonly RemoteCodexExecServerMcprInstance[]>;
}

export interface RemoteCodexExecServerSupportOptions {
  readonly fallbackOnTransientError: boolean;
  readonly requireOnlinePsbClient?: boolean;
}

export function isPsbClientCapableOfCodexExecServer(client: RemoteCodexExecServerPsbClient): boolean {
  return client.online === true
    && client.capabilities.windows !== true
    && !(client.platform && /^win/i.test(client.platform))
    && client.capabilities.codexExecServer === true;
}

export function hasCapableOnlinePsbCodexExecServerClient(
  clients: readonly RemoteCodexExecServerPsbClient[],
): boolean {
  return clients.some((client) => isPsbClientCapableOfCodexExecServer(client));
}

export async function evaluateRemoteCodexExecServerSupport(
  remoteHostId: string,
  ports: RemoteCodexExecServerSupportPorts,
  options: RemoteCodexExecServerSupportOptions,
): Promise<RemoteCodexExecServerCheckResult> {
  const psbSessionId = parsePsbRemoteHostId(remoteHostId);
  if (psbSessionId) {
    try {
      const target = await ports.getPsbSessionTarget(psbSessionId);
      if (target.workspace?.clientPlatform && /^win/i.test(target.workspace.clientPlatform)) {
        return {
          supported: false,
          reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 当前 PSB 远端工作区运行在 Windows 节点，暂不支持在另一台电脑运行 Codex（codex-exec-server 仅支持 Linux/POSIX 节点），请改用本地 Codex 或 Pi 引擎。',
        };
      }
      const clientId = target.workspace?.clientId || target.session.clientId;
      if (!clientId) {
        return options.fallbackOnTransientError
          ? { supported: true }
          : { supported: false, reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 未能识别目标 PSB 远端节点。' };
      }
      const clients = await ports.listPsbClients();
      const client = clients.find((item) => item.id === clientId);
      if (!client) {
        return options.fallbackOnTransientError
          ? { supported: true }
          : { supported: false, reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 目标 PSB 远端节点当前不可用。' };
      }
      if (options.requireOnlinePsbClient && client.online !== true) {
        return {
          supported: false,
          reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 目标 PSB 远端节点当前离线。',
        };
      }
      if ((client.platform && /^win/i.test(client.platform)) || client.capabilities.windows === true) {
        return {
          supported: false,
          reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 当前 PSB 远端节点运行在 Windows 平台，暂不支持在另一台电脑运行 Codex（codex-exec-server 仅支持 Linux/POSIX 节点），请改用本地 Codex 或 Pi 引擎。',
        };
      }
      if (client.capabilities.codexExecServer !== true) {
        return {
          supported: false,
          reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 目标 PSB 远端节点暂不支持 codex-exec-server，请升级远端客户端或改用 Pi 引擎。',
        };
      }
      return { supported: true };
    } catch {
      return options.fallbackOnTransientError
        ? { supported: true }
        : { supported: false, reason: '[PSB_TUNNEL_MODE_UNSUPPORTED] 无法确认目标 PSB 远端节点能力。' };
    }
  }

  const mcprInstanceId = parseMcprRemoteHostId(remoteHostId);
  if (mcprInstanceId) {
    try {
      const instances = await ports.listMcprInstances();
      const matched = instances.find((item) => item.id === mcprInstanceId || item.instanceId === mcprInstanceId);
      if (!matched) {
        return options.fallbackOnTransientError
          ? { supported: true }
          : { supported: false, reason: '[MCPR_TUNNEL_MODE_UNSUPPORTED] 未能找到目标 MCPRouter 实例。' };
      }
      if (matched.capabilities?.codexExecServer !== true) {
        return {
          supported: false,
          reason: '[MCPR_TUNNEL_MODE_UNSUPPORTED] 目标 MCPRouter 实例暂不支持 codex-exec-server，请升级远端实例或改用 Pi 引擎。',
        };
      }
      return { supported: true };
    } catch {
      return options.fallbackOnTransientError
        ? { supported: true }
        : { supported: false, reason: '[MCPR_TUNNEL_MODE_UNSUPPORTED] 无法确认目标 MCPRouter 实例能力。' };
    }
  }

  return options.fallbackOnTransientError
    ? { supported: true }
    : { supported: false, reason: '[REMOTE_TUNNEL_MODE_UNSUPPORTED] 当前远端主机不支持 codex-exec-server。' };
}
