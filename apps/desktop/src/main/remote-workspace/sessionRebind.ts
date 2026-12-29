import { createHash } from 'node:crypto';

import {
  PSB_TEXT_LIMITS,
  buildPsbRemoteHostId,
  parsePsbRemoteHostId,
  psbIpcCodeForFailure,
  psbSessionNeedsRebind,
  psbWorkspaceWritable,
  sanitizePsbSessionModelMetadata,
  type PsbCreateSessionRequest,
  type PsbCreateSessionResult,
  type PsbIpcFailureCode,
  type PsbRemoteFailure,
  type PsbRemoteWorkspace,
  type PsbSessionStatusResult,
  type PsbSessionsReboundEvent,
} from '../../shared/psb-remote-workspace.js';
import { createIpcError } from '../../shared/ipc-errors.js';

export interface PsbSessionRebindRow {
  readonly remoteHostId: string | null;
  readonly agentKind: string | null;
  readonly title: string | null;
  readonly sdkSessionId: string | null;
  readonly providerId?: string | null;
  readonly model?: string | null;
  readonly workspaceId: null;
}

export type PsbRebindRemoteLookup =
  | { readonly kind: 'found'; readonly result: PsbSessionStatusResult }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure };

export type PsbRebindCreateOutcome =
  | { readonly kind: 'created'; readonly result: PsbCreateSessionResult }
  | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure };

export type PsbRebindListOutcome =
  | { readonly kind: 'listed'; readonly workspaces: readonly PsbRemoteWorkspace[] }
  | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure };

export interface PsbSessionRebindLogger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbSessionRebindDeps {
  readonly log: PsbSessionRebindLogger;
  readSessionRow(sessionId: string): Promise<PsbSessionRebindRow | null>;
  isTurnRunning(sessionId: string): boolean;
  readRemoteSession(psbSessionId: string): Promise<PsbRebindRemoteLookup>;
  listWorkspaces(): Promise<PsbRebindListOutcome>;
  createRemoteSession(input: PsbCreateSessionRequest): Promise<PsbRebindCreateOutcome>;
  persistRebind(input: {
    readonly sessionId: string;
    readonly previousRemoteHostId: string;
    readonly remoteHostId: string;
    readonly workspaceId: string;
    readonly clearNativeSession: boolean;
  }): Promise<'persisted' | 'conflict'>;
  stopRemoteSession(psbSessionId: string): Promise<void>;
  emitRebound(event: PsbSessionsReboundEvent): void;
  createRequestId?(): string;
}

export function deriveRebindRequestId(
  localSessionId: string,
  previousPsbSessionId: string,
  desiredAgentKind?: PsbCreateSessionRequest['agentKind'],
): string {
  const input = desiredAgentKind
    ? `${localSessionId}\u0000${previousPsbSessionId}\u0000${desiredAgentKind}`
    : `${localSessionId}\u0000${previousPsbSessionId}`;
  const digest = createHash('sha256')
    .update(input)
    .digest('hex');
  return `psb-rebind-${digest.slice(0, 32)}`;
}

export type PsbSessionRebindOutcome =
  | { readonly kind: 'not-psb' }
  | {
      readonly kind: 'already-current';
      readonly remoteHostId: string;
      readonly reason: 'remote-session-alive' | 'turn-running';
    }
  | {
      readonly kind: 'rebound';
      readonly previousRemoteHostId: string;
      readonly remoteHostId: string;
      readonly workspaceId: string;
    };

export interface PsbSessionRebindCoordinator {
  prepareForSend(
    sessionId: string,
  ): Promise<{ previousRemoteHostId: string; remoteHostId: string } | null>;
}

function failureToIpcError(failure: PsbRemoteFailure): Error {
  const code: PsbIpcFailureCode | 'INTERNAL' = psbIpcCodeForFailure(failure) ?? 'INTERNAL';
  return createIpcError(code, failure.message ?? '');
}

function isMissingRemoteSession(failure: PsbRemoteFailure): boolean {
  if (failure.code === 'NOT_FOUND' || failure.code === 'FORBIDDEN') return true;
  return failure.messageKey === 'remoteWorkspace.admin.staleMissingTitle';
}

function assertWorkspaceStartable(
  workspace: PsbRemoteWorkspace,
  log: PsbSessionRebindLogger,
  sessionId: string,
): void {
  const writability = psbWorkspaceWritable(workspace, { requireAgentRuntime: true });
  if (writability.ok) return;
  log.warn('psb rebind: the remote workspace is not writable right now', {
    sessionId,
    workspaceId: workspace.id,
    reason: writability.reason,
    state: writability.state,
  });
  const message = writability.reason === 'occupied-by-other' ? writability.personName : '';
  throw createIpcError(writability.ipcCode ?? 'INTERNAL', message);
}

export function psbAgentKindFromDb(agentKind: string | null): PsbCreateSessionRequest['agentKind'] {
  if (agentKind === 'codex') return 'codex';
  if (agentKind === 'pi') return 'pi';
  return 'claude-code';
}

export function createPsbSessionRebindCoordinator(
  deps: PsbSessionRebindDeps,
): PsbSessionRebindCoordinator {
  const inFlight = new Map<string, Promise<PsbSessionRebindOutcome>>();

  async function rebindOnce(sessionId: string): Promise<PsbSessionRebindOutcome> {
    const row = await deps.readSessionRow(sessionId);
    if (!row) return { kind: 'not-psb' };
    const previousRemoteHostId = row.remoteHostId ?? '';
    const previousPsbSessionId = parsePsbRemoteHostId(previousRemoteHostId);
    if (!previousPsbSessionId) return { kind: 'not-psb' };

    if (deps.isTurnRunning(sessionId)) {
      return { kind: 'already-current', remoteHostId: previousRemoteHostId, reason: 'turn-running' };
    }

    let remote: PsbSessionStatusResult | null = null;
    let remoteMissing = false;
    const lookup = await deps.readRemoteSession(previousPsbSessionId);
    if (lookup.kind === 'failed') {
      if (!isMissingRemoteSession(lookup.failure)) throw failureToIpcError(lookup.failure);
      remoteMissing = true;
    } else if (lookup.kind === 'found') {
      remote = lookup.result;
    } else {
      remoteMissing = true;
    }

    const desiredAgentKind = psbAgentKindFromDb(row.agentKind);
    const remoteNeedsStatusRebind = Boolean(remote && psbSessionNeedsRebind(remote.session.status));
    const agentKindMismatch = Boolean(remote && remote.session.agentKind !== desiredAgentKind);
    const stoppingAliveOldSession = Boolean(remote && !remoteNeedsStatusRebind && agentKindMismatch);
    if (remote && !remoteNeedsStatusRebind && !agentKindMismatch) {
      return { kind: 'already-current', remoteHostId: previousRemoteHostId, reason: 'remote-session-alive' };
    }

    const workspaceId = (remote?.session.workspaceId ?? '').trim();
    if (!workspaceId) {
      deps.log.warn('psb rebind: cannot resolve the remote workspace for this task', {
        sessionId,
        previousRemoteHostId,
        remoteMissing,
      });
      throw createIpcError('PSB_NOT_FOUND', '');
    }
    let workspace: PsbRemoteWorkspace | null =
      remote && remote.workspace.id === workspaceId ? remote.workspace : null;
    if (!workspace) {
      const listed = await deps.listWorkspaces();
      if (listed.kind === 'failed') throw failureToIpcError(listed.failure);
      workspace = listed.workspaces.find((entry) => entry.id === workspaceId) ?? null;
    }
    if (!workspace) {
      deps.log.warn('psb rebind: the remote workspace is not visible to this account', {
        sessionId,
        workspaceId,
        remoteMissing,
      });
      throw createIpcError('PSB_NOT_FOUND', '');
    }
    assertWorkspaceStartable(workspace, deps.log, sessionId);

    const title = (row.title ?? '').trim() || (remote?.session.title ?? '').trim() || undefined;
    const providerId = sanitizePsbSessionModelMetadata(row.providerId, PSB_TEXT_LIMITS.providerId);
    const model = sanitizePsbSessionModelMetadata(row.model, PSB_TEXT_LIMITS.model);
    const created = await deps.createRemoteSession({
      workspaceId,
      agentKind: desiredAgentKind,
      clientRequestId: deriveRebindRequestId(
        sessionId,
        previousPsbSessionId,
        agentKindMismatch ? desiredAgentKind : undefined,
      ),
      ...(title === undefined ? {} : { title }),
      ...(providerId === undefined ? {} : { providerId }),
      ...(model === undefined ? {} : { model }),
    });
    if (created.kind === 'failed') throw failureToIpcError(created.failure);

    const newPsbSessionId = created.result.session.id;
    const remoteHostId = buildPsbRemoteHostId(newPsbSessionId);
    const cleanupCreated = async (reason: string): Promise<void> => {
      try {
        await deps.stopRemoteSession(newPsbSessionId);
      } catch (error) {
        deps.log.warn('psb rebind: failed to release the freshly created remote session', {
          sessionId,
          psbSessionId: newPsbSessionId,
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };

    let persisted: 'persisted' | 'conflict';
    try {
      persisted = await deps.persistRebind({
        sessionId,
        previousRemoteHostId,
        remoteHostId,
        workspaceId,
        clearNativeSession: agentKindMismatch ? row.sdkSessionId !== null : true,
      });
    } catch (error) {
      await cleanupCreated('persist-failed');
      throw createIpcError(
        'INTERNAL',
        `Failed to store the rebuilt remote session: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (persisted === 'conflict') {
      await cleanupCreated('persist-conflict');
      const after = await deps.readSessionRow(sessionId);
      const afterRemoteHostId = after?.remoteHostId ?? '';
      const afterPsbSessionId = parsePsbRemoteHostId(afterRemoteHostId);
      deps.log.warn('psb rebind: another writer changed the remote identity first', {
        sessionId,
        previousRemoteHostId,
        remoteHostId: afterRemoteHostId || null,
      });
      if (afterPsbSessionId) {
        return {
          kind: 'rebound',
          previousRemoteHostId,
          remoteHostId: afterRemoteHostId,
          workspaceId,
        };
      }
      throw createIpcError('INTERNAL', 'The remote identity changed concurrently.');
    }

    if (stoppingAliveOldSession) {
      try {
        await deps.stopRemoteSession(previousPsbSessionId);
      } catch (error) {
        deps.log.warn('psb rebind: failed to stop the replaced remote session', {
          sessionId,
          psbSessionId: previousPsbSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    deps.log.info('psb rebind: rebound the task to a freshly created remote session', {
      sessionId,
      previousRemoteHostId,
      remoteHostId,
      workspaceId,
      agentKind: desiredAgentKind,
      agentKindMismatch,
      remoteSessionMissing: remoteMissing,
      clearedNativeSession: row.sdkSessionId !== null,
    });
    deps.emitRebound({
      localSessionId: sessionId,
      previousRemoteHostId,
      remoteHostId,
    });
    return { kind: 'rebound', previousRemoteHostId, remoteHostId, workspaceId };
  }

  return {
    async prepareForSend(sessionId) {
      const running = inFlight.get(sessionId);
      if (running) {
        const shared = await running;
        return shared.kind === 'rebound'
          ? { previousRemoteHostId: shared.previousRemoteHostId, remoteHostId: shared.remoteHostId }
          : null;
      }
      const attempt = rebindOnce(sessionId).finally(() => {
        if (inFlight.get(sessionId) === attempt) inFlight.delete(sessionId);
      });
      inFlight.set(sessionId, attempt);
      const outcome = await attempt;
      return outcome.kind === 'rebound'
        ? { previousRemoteHostId: outcome.previousRemoteHostId, remoteHostId: outcome.remoteHostId }
        : null;
    },
  };
}
