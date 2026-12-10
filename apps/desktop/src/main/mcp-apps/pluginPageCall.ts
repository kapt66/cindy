import { randomUUID } from 'node:crypto';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';

export interface PluginPageProgress {
  progress: number;
  total?: number;
  message?: string;
}

export interface PluginPageCall {
  onProgress?: (progress: PluginPageProgress) => void;
  instance: string;
  revision: string;
  sessionId: string | null;
  /** Provider-owned page Session, with no live Agent or filesystem authority. */
  pluginSession?: true;
  /** Main-only native header grant bound to the exact PSB transport on the task row. */
  psbHeader?: { remoteHostId: string };
  clientId: string;
  tool: string;
  /** Tool visibility checked at dispatch: pages use `app` (default); answer components
   * may reach only tools the task's Agent can call (`model`). */
  audience?: 'app' | 'model';
  /** Explicitly minted by the shared native review handler. Never decoded from tool args. */
  sharedReview?: { isCurrent(): boolean; psbSessionId?: string; jiraKey: string };
  /** Native File bytes copied by Main; the plugin receives only the normal handoff. */
  attachmentBytes?: Uint8Array;
  assertCurrent(): Promise<void>;
}

const sharedReviewCalls = new Map<string, PluginPageCall & { sharedReview: NonNullable<PluginPageCall['sharedReview']> }>();

export async function withSharedReviewCall<T>(callId: string, grant: PluginPageCall | undefined, execute: () => Promise<T>): Promise<T> {
  if (!grant?.sharedReview) return execute();
  await grant.assertCurrent();
  sharedReviewCalls.set(callId, { ...grant, sharedReview: grant.sharedReview });
  try { return await execute(); } finally { sharedReviewCalls.delete(callId); }
}

export function readSharedReviewCall(instance: string, callId: string) {
  const grant = sharedReviewCalls.get(callId);
  return grant?.instance === instance ? grant : undefined;
}

export async function authorizeSharedReviewRegistration(
  grant: NonNullable<ReturnType<typeof readSharedReviewCall>>,
  request: { pathname: string; sessionId: string; body: unknown; approvalRevision: string; assertCurrent(): void },
): Promise<boolean> {
  const { sharedReview, sessionId } = grant;
  if (!sessionId || grant.revision !== request.approvalRevision || request.pathname !== '/api/auto-review/runs' ||
      request.sessionId !== (sharedReview.psbSessionId ?? sessionId) || typeof request.body !== 'string') return false;
  try {
    const data = JSON.parse(request.body) as { jiraKey?: unknown } | null;
    if (data?.jiraKey !== sharedReview.jiraKey) return false;
    await grant.assertCurrent();
    request.assertCurrent();
    return sharedReview.isCurrent();
  } catch { return false; }
}

/** A PSB header action uses task identity without restoring an Agent or granting local filesystem scope. */
export async function resolvePluginPageTask<Session extends { id: string; remoteHostId?: string | null }>(
  grant: PluginPageCall,
  ports: {
    readSession(id: string): Promise<{ status: string; remoteHostId?: string | null } | null>;
    restoreSession(id: string): Promise<Session>;
    assertOwner(): void;
  },
): Promise<{ kind: 'psb-header'; sessionId: string; remoteHostId: string } | { kind: 'local'; session: Session }> {
  await grant.assertCurrent();
  ports.assertOwner();
  const id = grant.sessionId;
  if (!id) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
  if (grant.psbHeader) {
    const { remoteHostId } = grant.psbHeader;
    if (!isPsbSessionHeaderTransport(remoteHostId)) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
    const row = await ports.readSession(id);
    await grant.assertCurrent();
    ports.assertOwner();
    if (row?.status !== 'active' || row.remoteHostId !== remoteHostId) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
    return { kind: 'psb-header', sessionId: id, remoteHostId };
  }
  const session = await ports.restoreSession(id);
  await grant.assertCurrent();
  ports.assertOwner();
  if (session.id !== id || session.remoteHostId) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
  return { kind: 'local', session };
}

/** Queue create options deliberately omit the business id; cold page restores must add it back. */
export async function restorePluginPageSession<Session extends { id: string }, Meta, Options>(
  sessionId: string,
  deps: {
    getSession(id: string): Session | undefined;
    getMeta(id: string): Promise<Meta | null | undefined>;
    buildCreateOpts(id: string, meta: NonNullable<Meta>): Promise<Options>;
    bootstrap(opts: Options & { id: string }): Promise<Session>;
    assertCurrent(): Promise<void>;
  },
): Promise<Session> {
  await deps.assertCurrent();
  const live = deps.getSession(sessionId);
  if (live) return live;
  const meta = await deps.getMeta(sessionId);
  if (!meta) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
  const opts = await deps.buildCreateOpts(sessionId, meta);
  await deps.assertCurrent();
  const session = await deps.bootstrap({ ...opts, id: sessionId });
  await deps.assertCurrent();
  if (session.id !== sessionId) throw new Error('MCP_APP_SESSION_UNAVAILABLE');
  return session;
}
const calls = new Map<string, PluginPageCall>();
/** Main-only, one-use capability, minted after View and tool authorization. Never sent to the iframe. */
export async function withPluginPageTicket<T>(
  grant: PluginPageCall,
  execute: (ticket: string) => Promise<T>,
): Promise<T> {
  await grant.assertCurrent();
  const ticket = randomUUID();
  calls.set(ticket, grant);
  try {
    return await execute(ticket);
  } finally {
    calls.delete(ticket);
  }
}
export async function consumePluginPageTicket<T>(
  ticket: unknown,
  instance: string,
  revision: string,
  tool: string,
  execute: (grant: PluginPageCall) => Promise<T>,
): Promise<T> {
  const grant = typeof ticket === 'string' ? calls.get(ticket) : undefined;
  if (!grant || grant.instance !== instance || grant.revision !== revision || grant.tool !== tool)
    throw new Error('MCP_APP_CALL_NOT_AUTHORIZED');
  calls.delete(ticket as string);
  await grant.assertCurrent();
  // Authority is an explicit argument, never ambient context: execute may cold-
  // bootstrap an Agent and create shared connections, listeners or async resources.
  const result = await execute(grant);
  await grant.assertCurrent();
  return result;
}

/** Latest-value coalescing, scoped to one View call. Completion never leaves a timer behind. */
export function createPageProgressRelay(
  send: (value: PluginPageProgress, signal: AbortSignal) => Promise<void>,
) {
  const lifetime = new AbortController();
  let pending: PluginPageProgress | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let highWater = -1;
  return {
    update(value: PluginPageProgress) {
      if (closed) return;
      if (value.progress <= highWater) return;
      highWater = value.progress;
      pending = value;
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        const next = pending;
        pending = undefined;
        if (!closed && next) void send(next, lifetime.signal).catch(() => {});
      }, 200);
      timer.unref?.();
    },
    close() {
      closed = true;
      lifetime.abort();
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}
