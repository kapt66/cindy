/**
 * Wire SessionRegistry methods into ManagerServer RPC handlers.
 *
 * Each query/* and session/* method on the wire maps 1:1 to a SessionRegistry
 * call. Errors thrown by the registry surface as RPC errors with .code field
 * (SESSION_NOT_FOUND / SESSION_ALREADY_EXISTS / SESSION_KILL_PENDING / SESSION_KILL_TIMEOUT / SDK_ERROR / INVALID_PARAMS).
 *
 * The attach lifecycle is handled here too — when a client attaches we install
 * a notify callback on the session that translates events into RpcNotification
 * messages and pushes them through the client's socket. On client disconnect
 * (socket close) we detach the callback from any session it had attached to.
 */

import * as os from 'node:os';
import * as path from 'node:path';

import {
  METHODS,
  NOTIFICATIONS,
  PROTOCOL_VERSION,
  SERVER_METHODS,
  type BundleEnsureParams,
  type BundleReleaseParams,
  type CapabilityRevisionRegisterParams,
  type CapabilityThreadRegisterParams,
  type CapabilityThreadUnregisterParams,
  type ClientReplacedNotification,
  type McpTunnelCallParams,
  type QueryApplyFlagSettingsParams,
  type QueryCloseParams,
  type QueryEventNotification,
  type QueryGetContextUsageParams,
  type QueryInterruptParams,
  type QueryStopTaskParams,
  type QuerySendParams,
  type QuerySetModelParams,
  type QuerySetPermissionModeParams,
  type QueryStartParams,
  type QueryStartResult,
  type QueryToolGuard,
  type SessionAttachParams,
  type SessionAttachResult,
  type SessionClosedNotification,
  type SessionKillParams,
  type SessionListResult,
} from './protocol.js';
import { ManagerServer, type ManagerLogger, type MethodHandler } from './server.js';
import {
  SessionRegistry,
  type AttachedNotify,
} from './session-registry.js';
import { encodeMessage } from './codec.js';
import { prepareRemoteClaudeEnv } from './remote-claude-env.js';
import { CapabilityBundleStore } from './capability-bundle-store.js';
import type { CapabilityMcpRouter } from './capability-mcp-router.js';


/**
 * Per-connection client context — tracks which sessions a given socket has
 * subscribed to so we can detach on close. We piggyback on net.Socket via a
 * Map keyed by socket identity (ManagerServer doesn't expose ctx publicly,
 * so we maintain our own).
 */
interface ClientSubscriptions {
  /** sessionId → notify callback we registered for this client. */
  bySession: Map<string, AttachedNotify>;
}

import type { ClientCtx } from './server.js';

/**
 * Install handlers + return utilities for cross-layer wiring.
 * Idempotent within a server instance — calling twice is supported (just overrides handlers).
 */
export interface SdkHandlerOptions {
  bundleStore?: CapabilityBundleStore;
  capabilityCacheRoot?: string;
  logger?: ManagerLogger;
  capabilityRouter?: CapabilityMcpRouter;
  /** Socket used by remote mcp-shim subprocesses to dial back into cc-mgr. */
  daemonSocketPath?: string;
}

export function wireSdkHandlers(
  server: ManagerServer,
  registry: SessionRegistry,
  options: SdkHandlerOptions = {},
): {
  getAttachedClientCtx: (sessionId: string) => ClientCtx | undefined;
  onClientDisconnected: (ctx: ClientCtx) => void;
} {
  const bundleStore = options.bundleStore ?? new CapabilityBundleStore(
    options.capabilityCacheRoot
      ?? process.env.CC_MGR_CAPABILITY_CACHE_ROOT
      ?? path.join(os.tmpdir(), 'cc-mgr-capability-cache'),
    options.logger,
  );
  void bundleStore.sweepExpired().catch((error) => {
    options.logger?.warn('capability bundle startup sweep failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  // Track per-socket subscriptions. We use the server context's `socket` as the
  // map key (referenced via the ctx the handler receives).
  const subscriptionsByCtx = new WeakMap<object, ClientSubscriptions>();
  // Track which ClientCtx is currently attached to each session (for reverse-request routing).
  const attachedCtxBySession = new Map<string, ClientCtx>();
  const tunneledServersBySession = new WeakMap<ReturnType<SessionRegistry['get']>, {
    base: NonNullable<QueryStartParams['mcpServers']>;
    mounted: Set<string>;
    requested?: string[];
    updating?: Promise<SessionAttachResult['mekaTunneledMcpStatus']>;
  }>();

  function tunneledMcpConfig(sessionId: string, name: string) {
    return {
      type: 'stdio' as const,
      command: process.execPath,
      args: [process.argv[1], 'mcp-shim', '--socket', options.daemonSocketPath!, '--session', sessionId, '--server', name],
    };
  }

  async function reconcileTunneledMcp(session: ReturnType<SessionRegistry['get']>): Promise<SessionAttachResult['mekaTunneledMcpStatus']> {
    const state = tunneledServersBySession.get(session);
    if (!state) return 'unavailable';
    let status: SessionAttachResult['mekaTunneledMcpStatus'] = 'current';
    while (state.updating || state.requested) {
      if (state.updating) {
        status = await state.updating;
        continue;
      }
      if (!session.alive || session.killing) return 'unavailable';
      const names = state.requested!;
      if (names.length === state.mounted.size && names.every(name => state.mounted.has(name))) {
        state.requested = undefined;
        return 'current';
      }
      if (session.mekaPendingSdkTurns > 0) return 'deferred';
      state.requested = undefined;
      if (!session.query.setMcpServers || !options.daemonSocketPath ||
          names.some(name => Object.hasOwn(state.base, name))) return 'unavailable';
      const mounted = state.mounted;
      const servers = { ...state.base };
      for (const name of names) servers[name] = tunneledMcpConfig(session.sessionId, name);
      // The SDK may discover the new shims before acknowledging the update.
      state.mounted = new Set([...mounted, ...names]);
      state.updating = Promise.resolve().then(async () => {
        try {
          const { errors } = await session.query.setMcpServers!(servers);
          state.mounted = new Set(names.filter(name => !Object.hasOwn(errors, name)));
          session.toolGuardHostMcpServerNames = new Set([...Object.keys(state.base), ...state.mounted]);
          session.toolGuardMcpServerNames = new Set([
            ...[...session.toolGuardMcpServerNames].filter(name => !mounted.has(name)),
            ...session.toolGuardHostMcpServerNames,
          ]);
          return state.mounted.size === names.length ? 'current' : 'unavailable';
        } catch {
          state.mounted = mounted;
          return 'unavailable';
        } finally {
          state.updating = undefined;
        }
      });
      status = await state.updating;
    }
    return status;
  }

  function getSubs(ctx: object): ClientSubscriptions {
    let subs = subscriptionsByCtx.get(ctx);
    if (!subs) {
      subs = { bySession: new Map() };
      subscriptionsByCtx.set(ctx, subs);
    }
    return subs;
  }

  /**
   * Build a notify callback bound to a specific ctx (so we can write
   * notifications back to the right socket). Stored on the session via
   * registry.attach so the consume loop can call it on each SDK event.
   */
  function makeNotify(ctx: { socket: { write(s: string): boolean; destroyed: boolean } }): AttachedNotify {
    return (kind: 'event' | 'closed' | 'replaced', payload: unknown): void => {
      if (ctx.socket.destroyed) return;
      const method =
        kind === 'event'
          ? NOTIFICATIONS.QUERY_EVENT
          : kind === 'closed'
            ? NOTIFICATIONS.SESSION_CLOSED
            : NOTIFICATIONS.CLIENT_REPLACED;
      try {
        ctx.socket.write(
          encodeMessage({
            type: 'notification',
            method,
            params: payload as
              | QueryEventNotification
              | SessionClosedNotification
              | ClientReplacedNotification,
          }),
        );
      } catch {
        /* socket gone — registry.detachAll cleans up on disconnect */
      }
    };
  }

  /* ----------------------------- capability bundle ----------------------------- */
  const bundleEnsure: MethodHandler = async (params, ctx) => {
    requireProtocolV3(ctx);
    const p = (params ?? {}) as Partial<BundleEnsureParams>;
    requireString(p.revisionHash, 'revisionHash');
    if (p.catalogDigest !== undefined) requireString(p.catalogDigest, 'catalogDigest');
    if (!Array.isArray(p.files)) throwInvalid('files must be an array');
    return await bundleStore.ensure({
      revisionHash: p.revisionHash,
      ...(p.catalogDigest !== undefined ? { catalogDigest: p.catalogDigest } : {}),
      files: p.files,
    });
  };

  const bundleRelease: MethodHandler = async (params, ctx) => {
    requireProtocolV3(ctx);
    const p = (params ?? {}) as Partial<BundleReleaseParams>;
    requireString(p.revisionHash, 'revisionHash');
    return await bundleStore.release(p.revisionHash);
  };

  const capabilityRevisionRegister: MethodHandler = async (params, ctx) => {
    requireProtocolV3(ctx);
    if (!options.capabilityRouter) throwInvalid('capability MCP router is unavailable');
    const p = (params ?? {}) as Partial<CapabilityRevisionRegisterParams>;
    requireString(p.revisionHash, 'revisionHash');
    const bundleRoot = await bundleStore.resolveExistingBundleRoot(p.revisionHash);
    await options.capabilityRouter.registerRevisionFromBundle(p.revisionHash, bundleRoot);
    return { registered: true };
  };

  const capabilityThreadRegister: MethodHandler = async (params, ctx) => {
    requireProtocolV3(ctx);
    if (!options.capabilityRouter) throwInvalid('capability MCP router is unavailable');
    const p = (params ?? {}) as Partial<CapabilityThreadRegisterParams>;
    requireString(p.threadId, 'threadId');
    requireString(p.revisionHash, 'revisionHash');
    options.capabilityRouter.registerThread(p.threadId, p.revisionHash);
    return { registered: true };
  };

  const capabilityThreadUnregister: MethodHandler = async (params, ctx) => {
    requireProtocolV3(ctx);
    if (!options.capabilityRouter) throwInvalid('capability MCP router is unavailable');
    const p = (params ?? {}) as Partial<CapabilityThreadUnregisterParams>;
    requireString(p.threadId, 'threadId');
    return { unregistered: options.capabilityRouter.unregisterThread(p.threadId) };
  };

  /* ----------------------------- query/start ----------------------------- */
  const queryStart: MethodHandler = async (params, ctx) => {
    const p = (params ?? {}) as Partial<QueryStartParams>;
    requireString(p.sessionId, 'sessionId');
    requireString(p.cwd, 'cwd');
    requireString(p.model, 'model');
    if (typeof p.env !== 'object' || p.env === null) {
      throwInvalid('env must be an object');
    }
    // Reject in-process MCP configs at the protocol boundary (instance != serializable)
    if (p.mcpServers) {
      for (const [name, cfg] of Object.entries(p.mcpServers)) {
        if (typeof cfg === 'object' && cfg !== null && 'instance' in (cfg as object)) {
          throwInvalid(`mcpServers[${name}]: in-process 'instance' transport not supported in remote mode`);
        }
      }
    }
    const mcpServers: Record<string, unknown> = { ...(p.mcpServers ?? {}) };
    const tunneledNames = p.tunneledMcpServers === undefined
      ? []
      : parseTunneledMcpServerNames(p.tunneledMcpServers);
    if (tunneledNames.length > 0) {
      requireProtocolV3(ctx);
      if (!options.daemonSocketPath) {
        throwInvalid('tunneledMcpServers requires the daemon socket path');
      }
      for (const name of tunneledNames) {
        if (name in mcpServers) {
          throwInvalid(`tunneledMcpServers[${name}] conflicts with an mcpServers entry`);
        }
        mcpServers[name] = tunneledMcpConfig(p.sessionId!, name);
      }
    }
    const toolGuards = validateToolGuards(p.toolGuards);
    try {
      const session = registry.create({
        sessionId: p.sessionId!,
        cwd: p.cwd!,
        model: p.model!,
        env: prepareRemoteClaudeEnv(p.env as Record<string, string>),
        ...(Object.keys(mcpServers).length > 0
          ? { mcpServers: mcpServers as QueryStartParams['mcpServers'] }
          : {}),
        ...(p.permissionMode ? { permissionMode: p.permissionMode } : {}),
        ...(p.systemPrompt !== undefined ? { systemPrompt: p.systemPrompt } : {}),
        ...(p.additionalDirectories ? { additionalDirectories: p.additionalDirectories } : {}),
        ...(p.allowedTools ? { allowedTools: p.allowedTools } : {}),
        ...(p.disallowedTools ? { disallowedTools: p.disallowedTools } : {}),
        ...(p.tools !== undefined ? { tools: p.tools } : {}),
        ...(toolGuards ? { toolGuards } : {}),
        ...(p.resumeSdkSessionId ? { resumeSdkSessionId: p.resumeSdkSessionId } : {}),
        ...(p.extraOptions ? { extraOptions: p.extraOptions } : {}),
      });
      // Auto-attach this client on start (typical flow — caller is the same
      // client that will consume events).
      // **sinceSeq: 0** 必须传: registry.create() 已经 spawn 了 SDK consume loop,
      // SDK 在 create() 返回到这里 attach() 之间可能已 emit initial system event
      // (含 sdk session_id metadata 等), 那条事件 已进 ring buffer。不传 sinceSeq
      // 会跳过 replay → client 永远拿不到 initial event, 历史 session_id 也丢。
      const notify = makeNotify(ctx as never);
      registry.attach(session.sessionId, notify, { sinceSeq: 0 });
      getSubs(ctx as never).bySession.set(session.sessionId, notify);
      attachedCtxBySession.set(session.sessionId, ctx as unknown as ClientCtx);
      tunneledServersBySession.set(session, { base: { ...p.mcpServers }, mounted: new Set(tunneledNames) });
      const result: QueryStartResult = {
        sessionId: session.sessionId,
        ...(session.sdkSessionId ? { sdkSessionId: session.sdkSessionId } : {}),
      };
      return result;
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/send ----------------------------- */
  const querySend: MethodHandler = async (params, ctx) => {
    const p = (params ?? {}) as Partial<QuerySendParams>;
    requireString(p.sessionId, 'sessionId');
    if (p.message === undefined) throwInvalid('message is required');
    try {
      const session = registry.get(p.sessionId!);
      const tunnel = tunneledServersBySession.get(session);
      if (tunnel?.updating || (tunnel?.requested && session.mekaPendingSdkTurns === 0)) {
        await reconcileTunneledMcp(session);
        if (registry.get(p.sessionId!) !== session || attachedCtxBySession.get(p.sessionId!) !== ctx) {
          throw Object.assign(new Error('Session attachment changed while updating MCP'), { code: 'SESSION_NOT_FOUND' });
        }
      }
      registry.sendMessage(p.sessionId!, p.message);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/setModel ----------------------------- */
  const querySetModel: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QuerySetModelParams>;
    requireString(p.sessionId, 'sessionId');
    requireString(p.model, 'model');
    try {
      await registry.setModel(p.sessionId!, p.model!);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/setPermissionMode ----------------------------- */
  const querySetPermissionMode: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QuerySetPermissionModeParams>;
    requireString(p.sessionId, 'sessionId');
    requireString(p.mode, 'mode');
    try {
      await registry.setPermissionMode(p.sessionId!, p.mode!);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/applyFlagSettings ----------------------------- */
  const queryApplyFlagSettings: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QueryApplyFlagSettingsParams>;
    requireString(p.sessionId, 'sessionId');
    if (typeof p.settings !== 'object' || p.settings === null) {
      throwInvalid('settings must be an object');
    }
    try {
      await registry.applyFlagSettings(p.sessionId!, p.settings as Record<string, unknown>);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/getContextUsage ----------------------------- */
  const queryGetContextUsage: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QueryGetContextUsageParams>;
    requireString(p.sessionId, 'sessionId');
    try {
      return await registry.getContextUsage(p.sessionId!);
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/interrupt ----------------------------- */
  const queryInterrupt: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QueryInterruptParams>;
    requireString(p.sessionId, 'sessionId');
    try {
      await registry.interrupt(p.sessionId!);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/stopTask ----------------------------- */
  const queryStopTask: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<QueryStopTaskParams>;
    requireString(p.sessionId, 'sessionId');
    requireString(p.taskId, 'taskId');
    try {
      await registry.stopTask(p.sessionId!, p.taskId!);
      return { ok: true };
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- query/close ----------------------------- */
  const queryClose: MethodHandler = async (params, ctx) => {
    const p = (params ?? {}) as Partial<QueryCloseParams>;
    requireString(p.sessionId, 'sessionId');
    await registry.close(p.sessionId!);
    // Detach any subscription this client had on this session.
    const subs = getSubs(ctx as never);
    const notify = subs.bySession.get(p.sessionId!);
    if (notify) {
      registry.detachIfCurrent(p.sessionId!, notify);
      subs.bySession.delete(p.sessionId!);
    }
    attachedCtxBySession.delete(p.sessionId!);
    return { ok: true };
  };

  /* ----------------------------- session/attach ----------------------------- */
  const sessionAttach: MethodHandler = async (params, ctx) => {
    const p = (params ?? {}) as Partial<SessionAttachParams>;
    requireString(p.sessionId, 'sessionId');
    const names = p.tunneledMcpServers === undefined ? undefined : parseTunneledMcpServerNames(p.tunneledMcpServers);
    if (names) requireProtocolV3(ctx);
    try {
      // Reject any in-flight approval requests bound to the old ctx before replacing.
      const oldCtx = attachedCtxBySession.get(p.sessionId!);
      if (oldCtx && oldCtx !== ctx) {
        server.rejectPendingForCtx(oldCtx);
      }
      const notify = makeNotify(ctx as never);
      const r = registry.attach(p.sessionId!, notify, {
        ...(p.sinceSeq !== undefined ? { sinceSeq: p.sinceSeq } : {}),
      });
      getSubs(ctx as never).bySession.set(p.sessionId!, notify);
      attachedCtxBySession.set(p.sessionId!, ctx as unknown as ClientCtx);
      const session = registry.get(p.sessionId!);
      const tunnel = tunneledServersBySession.get(session);
      if (tunnel) tunnel.requested = names;
      const result: SessionAttachResult = {
        sessionId: p.sessionId!,
        currentSeq: r.currentSeq,
        alive: r.alive,
        replayLossy: r.replayLossy,
        ...(names && { mekaTunneledMcpStatus: await reconcileTunneledMcp(session) }),
      };
      return result;
    } catch (err) {
      throw mapRegistryError(err);
    }
  };

  /* ----------------------------- session/list ----------------------------- */
  const sessionList: MethodHandler = async () => {
    const result: SessionListResult = { sessions: registry.list() };
    return result;
  };

  /* ----------------------------- session/kill ----------------------------- */
  const sessionKill: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<SessionKillParams>;
    requireString(p.sessionId, 'sessionId');
    await registry.kill(p.sessionId!);
    attachedCtxBySession.delete(p.sessionId!);
    return { ok: true };
  };

  const mcpTunnelCall: MethodHandler = async (params) => {
    const p = (params ?? {}) as Partial<McpTunnelCallParams>;
    requireString(p.sessionId, 'sessionId');
    requireString(p.server, 'server');
    if (p.operation !== 'listTools' && p.operation !== 'callTool') {
      throwInvalid('operation must be listTools or callTool');
    }
    if (p.operation === 'callTool') requireString(p.name, 'name');
    const session = registry.get(p.sessionId!);
    if (!session.alive || !tunneledServersBySession.get(session)?.mounted.has(p.server!)) {
      const error = new Error(
        `session ${p.sessionId} did not declare tunneled MCP server ${p.server}`,
      ) as Error & { code: 'SESSION_NOT_FOUND' };
      error.code = 'SESSION_NOT_FOUND';
      throw error;
    }
    const attached = attachedCtxBySession.get(p.sessionId!);
    if (!attached || attached.socket.destroyed) {
      const error = new Error(
        `no attached desktop client for session ${p.sessionId}`,
      ) as Error & { code: 'SESSION_NOT_FOUND' };
      error.code = 'SESSION_NOT_FOUND';
      throw error;
    }
    return await server.sendRequest(attached, SERVER_METHODS.MCP_TUNNEL_CALL, {
      sessionId: p.sessionId!,
      server: p.server!,
      operation: p.operation,
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(p.arguments !== undefined ? { arguments: p.arguments } : {}),
    } satisfies McpTunnelCallParams);
  };

  server.setHandler(METHODS.BUNDLE_ENSURE, bundleEnsure);
  server.setHandler(METHODS.BUNDLE_RELEASE, bundleRelease);
  server.setHandler(METHODS.CAPABILITY_REVISION_REGISTER, capabilityRevisionRegister);
  server.setHandler(METHODS.CAPABILITY_THREAD_REGISTER, capabilityThreadRegister);
  server.setHandler(METHODS.CAPABILITY_THREAD_UNREGISTER, capabilityThreadUnregister);
  server.setHandler(METHODS.MCP_TUNNEL_CALL, mcpTunnelCall);
  server.setHandler(METHODS.QUERY_START, queryStart);
  server.setHandler(METHODS.QUERY_SEND, querySend);
  server.setHandler(METHODS.QUERY_SET_MODEL, querySetModel);
  server.setHandler(METHODS.QUERY_SET_PERMISSION_MODE, querySetPermissionMode);
  server.setHandler(METHODS.QUERY_APPLY_FLAG_SETTINGS, queryApplyFlagSettings);
  server.setHandler(METHODS.QUERY_GET_CONTEXT_USAGE, queryGetContextUsage);
  server.setHandler(METHODS.QUERY_INTERRUPT, queryInterrupt);
  server.setHandler(METHODS.QUERY_STOP_TASK, queryStopTask);
  server.setHandler(METHODS.QUERY_CLOSE, queryClose);
  server.setHandler(METHODS.SESSION_ATTACH, sessionAttach);
  server.setHandler(METHODS.SESSION_LIST, sessionList);
  server.setHandler(METHODS.SESSION_KILL, sessionKill);

  return {
    getAttachedClientCtx: (sessionId: string) => {
      const ctx = attachedCtxBySession.get(sessionId);
      if (ctx && ctx.socket.destroyed) {
        attachedCtxBySession.delete(sessionId);
        return undefined;
      }
      return ctx;
    },
    onClientDisconnected: (ctx: ClientCtx) => {
      for (const [sid, c] of attachedCtxBySession) {
        if (c === ctx) attachedCtxBySession.delete(sid);
      }
    },
  };
}

/* ============================== helpers ============================== */

function requireString(v: unknown, field: string): asserts v is string {
  if (typeof v !== 'string' || v.length === 0) {
    throwInvalid(`${field} must be a non-empty string`);
  }
}

function requireProtocolV3(ctx: ClientCtx): void {
  if ((ctx.protocolVersion ?? 0) < 3 || PROTOCOL_VERSION < 3) {
    const error = new Error(
      'capability routing and tunneled MCP require protocol version 3 or newer',
    ) as Error & { code: 'INVALID_PROTOCOL_VERSION' };
    error.code = 'INVALID_PROTOCOL_VERSION';
    throw error;
  }
}

const SAFE_MCP_SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function parseTunneledMcpServerNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throwInvalid('tunneledMcpServers must be an array of strings');
  }
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !SAFE_MCP_SERVER_NAME_RE.test(entry)) {
      throwInvalid(
        'tunneledMcpServers entries must be 1-64 chars of [A-Za-z0-9._-], not starting with a separator',
      );
    }
    if (!names.includes(entry)) names.push(entry);
  }
  return names;
}

function validateToolGuards(value: unknown): QueryToolGuard[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throwInvalid('toolGuards must be an array');
  return value.map((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throwInvalid(`toolGuards[${index}] must be an object`);
    }
    const guard = raw as Record<string, unknown>;
    requireString(guard.toolNamePrefix, `toolGuards[${index}].toolNamePrefix`);
    if (guard.toolNamePrefix.trim().length === 0) {
      throwInvalid(`toolGuards[${index}].toolNamePrefix must not be whitespace-only`);
    }
    if (guard.sourceServerId !== undefined) {
      requireString(guard.sourceServerId, `toolGuards[${index}].sourceServerId`);
      if (guard.sourceServerId.trim().length === 0) {
        throwInvalid(`toolGuards[${index}].sourceServerId must not be whitespace-only`);
      }
    }
    if (
      guard.invocation !== 'auto' &&
      guard.invocation !== 'explicit-only' &&
      guard.invocation !== 'disabled' &&
      guard.invocation !== 'root-only'
    ) {
      throwInvalid(
        `toolGuards[${index}].invocation must be auto, explicit-only, disabled, or root-only`,
      );
    }
    if (
      guard.explicitSelectors !== undefined &&
      (!Array.isArray(guard.explicitSelectors) ||
        guard.explicitSelectors.some(
          (selector) =>
            typeof selector !== 'string' ||
            (!selector.trim().startsWith('$') && !selector.trim().startsWith('/')),
        ))
    ) {
      throwInvalid(
        `toolGuards[${index}].explicitSelectors must contain only $ or / command tokens`,
      );
    }
    if (
      guard.denialMessage !== undefined &&
      typeof guard.denialMessage !== 'string'
    ) {
      throwInvalid(`toolGuards[${index}].denialMessage must be a string`);
    }
    const toolNamePrefix = guard.toolNamePrefix.trim();
    const sourceServerId = guard.sourceServerId?.trim();
    const validToolName = guard.invocation === 'root-only'
      ? toolNamePrefix === 'AskUserQuestion'
        || /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/.test(toolNamePrefix)
      : /^mcp__[A-Za-z0-9_-]+__$/.test(toolNamePrefix);
    if (!validToolName) {
      throwInvalid(
        `toolGuards[${index}].toolNamePrefix must be a normalized Claude MCP tool ${guard.invocation === 'root-only' ? 'name' : 'prefix'}`,
      );
    }
    return {
      toolNamePrefix,
      ...(sourceServerId ? { sourceServerId } : {}),
      invocation: guard.invocation,
      ...(guard.explicitSelectors
        ? { explicitSelectors: [...guard.explicitSelectors] as string[] }
        : {}),
      ...(guard.denialMessage ? { denialMessage: guard.denialMessage } : {}),
    };
  });
}

interface ThrowableInvalid extends Error {
  code: 'INVALID_PARAMS';
}

function throwInvalid(message: string): never {
  const err = new Error(message) as ThrowableInvalid;
  err.code = 'INVALID_PARAMS';
  throw err;
}

/**
 * Map registry errors (.code) to RPC errors (.code). Anything without a
 * recognized code is re-thrown as INTERNAL.
 */
function mapRegistryError(err: unknown): Error {
  const e = err as { code?: string; message?: string };
  const code =
    e.code === 'SESSION_NOT_FOUND' ||
    e.code === 'SESSION_ALREADY_EXISTS' ||
    e.code === 'SESSION_KILL_PENDING' ||
    e.code === 'SESSION_KILL_TIMEOUT' ||
    e.code === 'SDK_ERROR' ||
    e.code === 'INVALID_PARAMS'
      ? e.code
      : 'SDK_ERROR';
  const out = new Error(e.message ?? 'unknown error') as Error & { code: string };
  out.code = code;
  return out;
}
