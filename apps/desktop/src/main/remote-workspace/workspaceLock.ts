import { createIpcError } from '../../shared/ipc-errors.js';
import { readPsbSessionProjectId } from '../../shared/psb-remote-project.js';
import type {
  PsbRemoteFailure,
  PsbRemoteWorkspace,
  PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace.js';
import { PSB_ERROR_CODES, psbWorkspaceWritable } from '../../shared/psb-remote-workspace.js';
import { PsbClientError } from './psbClient.js';
import type { PsbWorkspaceOperationOutcome } from './psbClient.js';

export const PSB_WORKSPACE_LOCK_TTL_MS = 1_500;

export type PsbWorkspaceLockSnapshot = Pick<
  PsbRemoteWorkspace,
  'id' | 'state' | 'clientOnline' | 'occupancy' | 'usable' | 'unusableReason'
>;

export type PsbWorkspaceLockResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'occupied-by-other'; readonly personName: string }
  | { readonly ok: false; readonly reason: 'occupy-required' }
  | { readonly ok: false; readonly reason: 'offline' }
  | {
      readonly ok: false;
      readonly reason: 'workspace-unavailable';
      readonly missing: boolean;
      readonly state: string | null;
    };

export interface PsbWorkspaceLockLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbWorkspaceLockPorts {
  listWorkspaces(): Promise<PsbRemoteWorkspace[]>;
  occupyWorkspace(workspaceId: string): Promise<PsbWorkspaceOperationOutcome>;
  /**
   * 读一条 PSB 会话（`ensureForSession` 用）。
   *
   * 注意**成本是 2 次 HTTP**：会话行只带 `workspaceId`，占用/在线/usable 必须再从工作区列表取
   * （生产实现 = `psbClient.getSession`，它内部先读会话行、再读列表）。乐观有效期内不会调用它。
   * 缺省时 `ensureForSession` 抛错（装配漏了就是这个 bug）。
   */
  readSession?(psbSessionId: string): Promise<Omit<PsbSessionStatusResult, 'workspace'> & { workspace: PsbRemoteWorkspace | null }>;
  logger?: PsbWorkspaceLockLogger;
}

export interface PsbWorkspaceLockEnsureOptions {
  readonly snapshot?: PsbWorkspaceLockSnapshot | null;
  readonly allowAutoOccupy?: boolean;
}

export interface PsbWorkspaceLockEnsureSessionOptions {
  readonly requireAuthoritative?: boolean;
  readonly allowAutoOccupy?: boolean;
}

export interface PsbWorkspaceLock {
  ensure(
    workspaceId: string,
    options?: PsbWorkspaceLockEnsureOptions,
  ): Promise<PsbWorkspaceLockResult>;
  ensureForSession(
    psbSessionId: string,
    options?: PsbWorkspaceLockEnsureSessionOptions,
  ): Promise<PsbWorkspaceLockResult>;
  isFresh(workspaceId: string): boolean;
  invalidate(workspaceId: string): void;
  clear(): void;
}

export function createPsbWorkspaceLock(
  ports: PsbWorkspaceLockPorts,
  options: { ttlMs?: number; now?: () => number } = {},
): PsbWorkspaceLock {
  const ttlMs = options.ttlMs ?? PSB_WORKSPACE_LOCK_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const lockedUntil = new Map<string, number>();

  function rememberLocked(workspaceId: string): void {
    const expiry = now() + ttlMs;
    lockedUntil.delete(workspaceId);
    lockedUntil.set(workspaceId, expiry);
    while (lockedUntil.size > 32) {
      const oldest = lockedUntil.keys().next();
      if (oldest.done) break;
      lockedUntil.delete(oldest.value);
    }
  }

  function isFresh(workspaceId: string): boolean {
    const expiry = lockedUntil.get(workspaceId);
    if (expiry === undefined) return false;
    if (expiry <= now()) {
      lockedUntil.delete(workspaceId);
      return false;
    }
    return true;
  }

  function lockFailureFromError(error: unknown): PsbWorkspaceLockResult | null {
    if (!(error instanceof PsbClientError)) return null;
    switch (error.failure.code) {
      case 'WORKSPACE_OCCUPIED_BY_OTHER':
        return {
          ok: false,
          reason: 'occupied-by-other',
          personName: (error.failure.message ?? '').trim(),
        };
      case 'CLIENT_OFFLINE':
        return { ok: false, reason: 'offline' };
      case 'NOT_FOUND':
      case 'FORBIDDEN':
        return { ok: false, reason: 'workspace-unavailable', missing: true, state: null };
      default:
        return null;
    }
  }

  async function decideFrom(
    workspace: PsbWorkspaceLockSnapshot | null,
    workspaceId: string,
    allowAutoOccupy: boolean,
  ): Promise<PsbWorkspaceLockResult> {
    if (!workspace) {
      return { ok: false, reason: 'workspace-unavailable', missing: true, state: null };
    }
    const writability = psbWorkspaceWritable(workspace, { requireAgentRuntime: false });
    if (!writability.ok) {
      switch (writability.reason) {
        case 'occupied-by-other':
          return {
            ok: false,
            reason: 'occupied-by-other',
            personName: writability.personName,
          };
        case 'client-offline':
          return { ok: false, reason: 'offline' };
        case 'agent-unsupported':
          break;
        case 'workspace-not-ready':
        case null:
          break;
      }
      return {
        ok: false,
        reason: 'workspace-unavailable',
        missing: false,
        state: writability.state,
      };
    }
    if (workspace.occupancy.occupied) {
      rememberLocked(workspaceId);
      return { ok: true };
    }

    if (!allowAutoOccupy) return { ok: false, reason: 'occupy-required' };

    let occupied: PsbWorkspaceOperationOutcome;
    try {
      occupied = await ports.occupyWorkspace(workspaceId);
    } catch (error) {
      const mapped = lockFailureFromError(error);
      if (mapped) return mapped;
      throw error;
    }
    if (occupied.workspace.occupancy.byMe) {
      ports.logger?.info('psb workspace lock: occupied the workspace before a write', {
        workspaceId,
      });
      rememberLocked(workspaceId);
      return { ok: true };
    }
    return {
      ok: false,
      reason: 'occupied-by-other',
      personName: occupied.workspace.occupancy.personName.trim(),
    };
  }

  const sessionWorkspaceIds = new Map<string, string>();

  function rememberSessionWorkspace(psbSessionId: string, workspaceId: string): void {
    sessionWorkspaceIds.delete(psbSessionId);
    sessionWorkspaceIds.set(psbSessionId, workspaceId);
    while (sessionWorkspaceIds.size > 64) {
      const oldest = sessionWorkspaceIds.keys().next();
      if (oldest.done) break;
      sessionWorkspaceIds.delete(oldest.value);
    }
  }

  return {
    async ensure(workspaceId, ensureOptions) {
      const id = workspaceId.trim();
      if (!id) throw createIpcError('INVALID_PARAMS', 'workspaceId is required');
      const snapshot = ensureOptions?.snapshot ?? null;
      const allowAutoOccupy = ensureOptions?.allowAutoOccupy === true;
      if (!snapshot && isFresh(id)) return { ok: true };
      if (snapshot) {
        return decideFrom(snapshot, id, allowAutoOccupy);
      }
      const workspaces = await ports.listWorkspaces();
      const found = workspaces.find((entry) => entry.id === id) ?? null;
      return decideFrom(found, id, allowAutoOccupy);
    },
    async ensureForSession(psbSessionId, ensureOptions) {
      const sessionId = psbSessionId.trim();
      if (!sessionId) throw createIpcError('INVALID_PARAMS', 'psbSessionId is required');
      if (ensureOptions?.requireAuthoritative !== true) {
        const known = sessionWorkspaceIds.get(sessionId) ?? null;
        if (known && isFresh(known)) return { ok: true };
      }
      const readSession = ports.readSession;
      if (!readSession) {
        throw createIpcError(
          'INTERNAL',
          'the PSB workspace lock is missing its session reader (wiring bug)',
        );
      }
      const status = await readSession(sessionId);
      if (status.session.id === sessionId && readPsbSessionProjectId(status.session)) return { ok: true };
      if (!status.workspace) throw createIpcError('PRECONDITION_FAILED', 'PSB workspace binding is unavailable');
      rememberSessionWorkspace(sessionId, status.workspace.id);
      if (!status.workspace.occupancy.byMe) lockedUntil.delete(status.workspace.id);
      return decideFrom(
        status.workspace,
        status.workspace.id,
        ensureOptions?.allowAutoOccupy === true,
      );
    },
    isFresh,
    invalidate(workspaceId) {
      lockedUntil.delete(workspaceId.trim());
    },
    clear() {
      lockedUntil.clear();
      sessionWorkspaceIds.clear();
    },
  };
}

export function psbWorkspaceLockFailureError(
  result: Exclude<PsbWorkspaceLockResult, { ok: true }>,
): PsbClientError {
  const failure: PsbRemoteFailure = (() => {
    switch (result.reason) {
      case 'occupy-required':
        return {
          code: PSB_ERROR_CODES.workspaceNotOccupied,
          messageKey: 'remoteWorkspace.error.occupyRequired',
          message: null,
        };
      case 'occupied-by-other':
        return {
          code: 'WORKSPACE_OCCUPIED_BY_OTHER',
          messageKey: 'remoteWorkspace.error.occupiedByOther',
          message: result.personName,
        };
      case 'offline':
        return {
          code: 'CLIENT_OFFLINE',
          messageKey: 'remoteWorkspace.error.clientOffline',
          message: null,
        };
      case 'workspace-unavailable':
        return result.missing
          ? {
              code: 'NOT_FOUND',
              messageKey: 'remoteWorkspace.admin.staleMissingTitle',
              message: null,
            }
          : {
              code: 'WORKSPACE_NOT_READY',
              messageKey: 'remoteWorkspace.input.workspaceNotReady',
              message: null,
            };
    }
  })();
  return new PsbClientError(failure, null);
}

export function psbWorkspaceLockFailure(result: PsbWorkspaceLockResult): PsbClientError | null {
  return result.ok ? null : psbWorkspaceLockFailureError(result);
}
