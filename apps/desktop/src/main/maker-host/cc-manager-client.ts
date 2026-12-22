import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ensureCcDaemon } from './ccDaemonCore.js';
import { Duplex } from 'node:stream';

import {
  createRemoteQuery,
  METHODS,
  SERVER_METHODS,
} from '@cindy/maker-cc-manager';
import type {
  RemoteQuery,
  QueryStartParams,
  SessionListResult,
  ApprovalRequestParams,
  ApprovalRequestResult,
  McpTunnelCallParams,
  OAuthRefreshParams,
  OAuthRefreshResult,
  SubagentModelAccessParams,
  SubagentModelAccessResult,
} from '@cindy/maker-cc-manager';
import {
  REMOTE_CC_MGR_BUNDLE_PATH,
  REMOTE_CC_MGR_SOCK_PATH,
  REMOTE_XDT_NODE_PATH,
} from '@cindy/maker-remote-ssh';
import type { ExecStreamHandle, RemoteHost } from '@cindy/maker-remote-ssh';

import { createLogger } from '../logger.js';
import { drainPersistQueue } from '../messagePersistBroadcaster.desktop.js';
import { negotiateCcMgrBundle, type CcManagerByteStream } from './cc-mgr-bundle-negotiation.js';
import { recordRemoteTransportEvent } from './remoteTransportRegistry.js';

export type { CcManagerByteStream } from './cc-mgr-bundle-negotiation.js';

const log = createLogger('cc-manager-client');

const REMOTE_BUNDLE = REMOTE_CC_MGR_BUNDLE_PATH;
const REMOTE_NODE = REMOTE_XDT_NODE_PATH;
const REMOTE_SOCK = REMOTE_CC_MGR_SOCK_PATH;

export const RPC_REQUEST_TIMEOUT_MS = 15_000;
const KILL_RPC_TIMEOUT_MS = 30_000;

export function ensureDaemonRunning(host: RemoteHost) { return ensureCcDaemon(host, log); }

export async function openCcManagerSession(opts: {
  host?: RemoteHost;
  stream?: CcManagerByteStream;
  openStream?: (bundleVersion?: string, signal?: AbortSignal) => Promise<ExecStreamHandle>;
  signal?: AbortSignal;
  transportId?: string;
  sessionId: string;
  startParams: QueryStartParams;
  claudeBinaryPath?: string;
  onApprovalRequest?: (params: ApprovalRequestParams) => Promise<ApprovalRequestResult>;
  onSubagentModelAccessRequest?: (
    params: SubagentModelAccessParams,
  ) => Promise<SubagentModelAccessResult>;
  inProcessMcpServers?: Record<string, unknown>;
  forceFreshQuery?: boolean;
  onOAuthRefresh?: (params: OAuthRefreshParams) => Promise<OAuthRefreshResult>;
}): Promise<{
  remoteQuery: RemoteQuery;
  dispose: () => Promise<void>;
  detach: () => Promise<void>;
}> {
  const tunneled = Boolean(opts.stream || opts.openStream);
  if (!opts.host && !tunneled) throw new Error('cc-manager transport is required');
  if (opts.host && !opts.claudeBinaryPath) throw new Error('remote Claude binary path is required');
  const transportId = opts.transportId ?? opts.host?.id ?? 'mcpr';
  if (opts.host) await ensureDaemonRunning(opts.host);

  const { tunneledMcpServers: _declared, ...startParams } = opts.startParams;
  const startParamsWithBinary: QueryStartParams = opts.host
    ? {
        ...startParams,
        extraOptions: {
          ...(opts.startParams.extraOptions ?? {}),
          pathToClaudeCodeExecutable: opts.claudeBinaryPath,
        },
      }
    : startParams;

  const { stream: handle, client, hello } = await negotiateCcMgrBundle<CcManagerByteStream>({
    stream: opts.stream,
    openStream: opts.openStream ?? (
      opts.host && !opts.stream
        ? () => opts.host!.execStream(`"${REMOTE_NODE}" "${REMOTE_BUNDLE}" bridge --socket "${REMOTE_SOCK}"`)
        : undefined
    ),
    allowFallback: tunneled,
    signal: opts.signal,
    timeoutMs: RPC_REQUEST_TIMEOUT_MS,
    onStreamClose(info) {
      const logAt = info.code === 1000 || info.code === null ? log.debug : log.warn;
      logAt('cc-mgr transport closed', {
        hostId: transportId,
        sessionId: opts.sessionId,
        code: info.code,
        signal: info.signal,
      });
    },
  });
  const tunnelProxies = new Map<string, { proxy: McpClient; instance: McpServer }>();
  const closeTunnelProxies = async (): Promise<void> => {
    for (const [name, entry] of tunnelProxies) {
      tunnelProxies.delete(name);
      await entry.proxy.close().catch(() => undefined);
      await entry.instance.close().catch(() => undefined);
    }
  };

  try {
    log.debug('cc-mgr hello ok', {
      hostId: transportId,
      protocolVersion: hello.protocolVersion,
      managerVersion: hello.managerVersion,
    });

    client.setRequestHandler(SERVER_METHODS.APPROVAL_REQUEST, async (params) => {
      const p = params as ApprovalRequestParams;
      if (opts.onApprovalRequest) {
        try {
          return await opts.onApprovalRequest(p);
        } catch (err) {
          log.warn('approval request handler rejected', {
            kind: p.kind,
            error: (err as Error)?.message,
          });
          return {
            kind: p.kind,
            behavior: 'deny',
            reason: (err as Error)?.message ?? 'handler error',
          } satisfies ApprovalRequestResult;
        }
      }
      return {
        kind: p.kind,
        behavior: 'deny',
        reason: 'no approval handler registered',
      } satisfies ApprovalRequestResult;
    });

    client.setRequestHandler(SERVER_METHODS.SUBAGENT_MODEL_ACCESS, async (params) => {
      const p = params as SubagentModelAccessParams;
      if (!opts.onSubagentModelAccessRequest) return { status: 'unknown' };
      try {
        return await opts.onSubagentModelAccessRequest(p);
      } catch (err) {
        log.warn('subagent model access handler rejected; allowing as unknown', {
          sessionId: p.sessionId,
          error: (err as Error)?.message,
        });
        return { status: 'unknown' } satisfies SubagentModelAccessResult;
      }
    });

    for (const [name, cfg] of Object.entries(tunneled ? opts.inProcessMcpServers ?? {} : {})) {
      const instance = (cfg as { instance?: McpServer } | null | undefined)?.instance;
      if (!instance) continue;
      const proxy = new McpClient({ name: `cc-mgr-tunnel:${name}`, version: '1.0.0' });
      try {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await Promise.all([instance.connect(serverTransport), proxy.connect(clientTransport)]);
        tunnelProxies.set(name, { proxy, instance });
      } catch (error) {
        await proxy.close().catch(() => undefined);
        await instance.close().catch(() => undefined);
        log.error('cc-mgr tunnel MCP proxy setup failed; server unavailable remotely', {
          hostId: transportId,
          sessionId: opts.sessionId,
          server: name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (tunnelProxies.size > 0) {
      client.setRequestHandler(SERVER_METHODS.MCP_TUNNEL_CALL, async (params) => {
        const p = params as McpTunnelCallParams;
        const entry = tunnelProxies.get(p.server);
        if (p.sessionId !== opts.sessionId || !entry) throw new Error(`no tunnel MCP proxy for server ${p.server}`);
        if (p.operation === 'listTools') return await entry.proxy.listTools();
        return await entry.proxy.callTool({
          name: p.name ?? '',
          arguments: p.arguments ?? {},
        });
      });
    }

    client.setRequestHandler(SERVER_METHODS.OAUTH_REFRESH, async (params) => {
      const p = params as OAuthRefreshParams;
      if (opts.onOAuthRefresh) {
        try {
          return await opts.onOAuthRefresh(p);
        } catch (err) {
          log.warn('oauth refresh handler rejected', {
            sessionId: p.sessionId,
            error: (err as Error)?.message,
          });
          return { token: null } satisfies OAuthRefreshResult;
        }
      }
      return { token: null } satisfies OAuthRefreshResult;
    });

    const list = await client.request<SessionListResult>(
      METHODS.SESSION_LIST,
      {},
      {
        timeoutMs: RPC_REQUEST_TIMEOUT_MS,
      },
    );

    const listedSession = list.sessions.find((s) => s.sessionId === opts.sessionId);
    if (listedSession && !listedSession.alive) {
      await client
        .request(
          METHODS.SESSION_KILL,
          { sessionId: opts.sessionId },
          { timeoutMs: RPC_REQUEST_TIMEOUT_MS },
        )
        .catch(() => undefined);
      log.info('cc-mgr: dead session killed (fresh start, 对齐 codex 模式)', {
        hostId: transportId,
        sessionId: opts.sessionId,
        daemonLastSeq: listedSession.lastSeq,
      });
    }
    const killAliveForFresh = listedSession?.alive === true && opts.forceFreshQuery === true;
    if (killAliveForFresh) {
      await client.request(
        METHODS.SESSION_KILL,
        { sessionId: opts.sessionId },
        { timeoutMs: KILL_RPC_TIMEOUT_MS },
      );
      const killWaitDeadline = Date.now() + 30_000;
      let pollDelayMs = 150;
      for (;;) {
        const after = await client.request<SessionListResult>(
          METHODS.SESSION_LIST,
          {},
          {
            timeoutMs: RPC_REQUEST_TIMEOUT_MS,
          },
        );
        const stillAlive =
          after.sessions.find((s) => s.sessionId === opts.sessionId)?.alive === true;
        if (!stillAlive) break;
        if (Date.now() > killWaitDeadline) {
          throw new Error(
            `cc-mgr: session ${opts.sessionId} still alive 30s after kill (forced fresh) — ` +
              `the daemon's consume loop did not exit; retry shortly, or restart the remote ` +
              `cc-mgr daemon if it persists (a wedged consume loop cannot be recovered from the client side)`,
          );
        }
        await new Promise((r) => setTimeout(r, pollDelayMs));
        pollDelayMs = Math.min(pollDelayMs * 2, 1_000);
      }
      log.info('cc-mgr: alive session killed for forced fresh start (bridge MCP re-inject)', {
        hostId: transportId,
        sessionId: opts.sessionId,
        daemonLastSeq: listedSession.lastSeq,
      });
    }
    const existing = listedSession?.alive && !killAliveForFresh ? listedSession : undefined;

    const onSessionClosed: NonNullable<
      Parameters<typeof createRemoteQuery>[0]['onSessionClosed']
    > = (info) => {
      log.warn('cc-mgr: daemon closed the session', {
        hostId: transportId,
        sessionId: opts.sessionId,
        reason: info.reason,
        detail: info.detail ?? null,
      });
    };
    const remoteQuery = existing
      ? await createRemoteQuery({
          client,
          sessionId: opts.sessionId,
          attach: {
            sinceSeq: existing.lastSeq,
            ...(tunneled && hello.protocolVersion >= 3 ? { tunneledMcpServers: [...tunnelProxies.keys()] } : {}),
          },
          onMekaAttach: result => {
            if (tunneled && tunnelProxies.size && (!result.mekaTunneledMcpStatus || result.mekaTunneledMcpStatus === 'unavailable')) {
              log.info('cc-mgr: retaining live query without a tunnel MCP refresh', { hostId: transportId, sessionId: opts.sessionId });
            }
          },
          onReplayLossy: (result) => {
            log.warn('cc-mgr: replay buffer lossy during reattach (MVP: 断开期间历史不恢复)', {
              hostId: transportId,
              sessionId: opts.sessionId,
              currentSeq: result.currentSeq,
            });
          },
          onSessionClosed,
          rpcTimeoutMs: RPC_REQUEST_TIMEOUT_MS,
        })
      : await createRemoteQuery({
          client,
          sessionId: opts.sessionId,
          startParams: {
            ...startParamsWithBinary,
            ...(tunnelProxies.size > 0 ? { tunneledMcpServers: [...tunnelProxies.keys()] } : {}),
          },
          onSessionClosed,
          rpcTimeoutMs: RPC_REQUEST_TIMEOUT_MS,
        });

    if (existing) {
      log.info('cc-mgr: reattached to existing session', {
        hostId: transportId,
        sessionId: opts.sessionId,
        daemonLastSeq: existing.lastSeq,
      });
    }

    const originalRemoteQueryClose = remoteQuery.close.bind(remoteQuery);
    const originalRemoteQueryDetach = remoteQuery.detach.bind(remoteQuery);

    let transportClosed = false;
    const closeTransport = async (): Promise<void> => {
      if (transportClosed) return;
      transportClosed = true;
      recordRemoteTransportEvent('dispose-step', opts.sessionId, 'transport-close-start');
      try {
        client.dispose();
      } catch (e) {
        log.warn('cc-mgr client dispose threw (best-effort)', {
          hostId: transportId,
          sessionId: opts.sessionId,
          error: String((e as Error)?.message ?? e),
        });
      }
      recordRemoteTransportEvent('dispose-step', opts.sessionId, 'client-disposed');
      try {
        await closeTunnelProxies();
      } catch (e) {
        log.warn('cc-mgr tunnel proxy close threw (best-effort)', {
          hostId: transportId,
          sessionId: opts.sessionId,
          error: String((e as Error)?.message ?? e),
        });
      }
      try {
        let drained = false;
        await Promise.race([
          drainPersistQueue().then(() => {
            drained = true;
          }),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 1_500);
            timer.unref?.();
          }),
        ]);
        if (!drained) {
          log.warn('cc-mgr persist drain timed out; closing transport anyway', {
            hostId: transportId,
            sessionId: opts.sessionId,
          });
        }
      } catch (e) {
        log.warn('cc-mgr persist drain threw (best-effort)', {
          hostId: transportId,
          sessionId: opts.sessionId,
          error: String((e as Error)?.message ?? e),
        });
      }
      try {
        handle.kill();
        recordRemoteTransportEvent('kill', opts.sessionId, 'transport-terminated');
      } catch (e) {
        recordRemoteTransportEvent('kill', opts.sessionId, `terminate-threw: ${String((e as Error)?.message ?? e)}`);
      }
    };

    const closeRemoteSessionAndTransport = async (
      rpc: () => Promise<unknown>,
      label: string,
    ): Promise<void> => {
      try {
        await Promise.race([
          (async () => {
            try {
              await rpc();
            } catch (e) {
              log.warn(`${label} threw (best-effort)`, {
                hostId: transportId,
                sessionId: opts.sessionId,
                error: String((e as Error)?.message ?? e),
              });
            }
          })(),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 1_500);
            timer.unref?.();
          }),
        ]);
      } finally {
        await closeTransport();
      }
    };

    return {
      remoteQuery,
      dispose: async (): Promise<void> => {
        await closeRemoteSessionAndTransport(originalRemoteQueryClose, 'remoteQuery.close');
      },
      detach: async (): Promise<void> => {
        await closeRemoteSessionAndTransport(originalRemoteQueryDetach, 'remoteQuery.detach');
      },
    };
  } catch (err) {
    await closeTunnelProxies();
    client.dispose();
    try {
      handle.kill();
    } catch {
    }
    throw err;
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
