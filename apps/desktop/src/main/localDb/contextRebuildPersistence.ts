import { and, eq, isNull, ne } from 'drizzle-orm';
import type { HandoffCoverage, UserReplayHandoff } from '../maker-ipc/agentHandoff.js';
import type { DbClient } from './client/DbClient.js';
import type {
  ContextRebuildArgs,
  SessionRemoteRebindArgs,
  SessionRemoteRebindResult,
} from './client/tx/types.js';
import { sessions } from './schema.js';

export type ContextRebuildReason =
  | 'context-overflow'
  | 'model-window-switch'
  | 'pi-prompt-timeout'
  | 'native-session-recovery'
  | 'idle-gap'
  | 'canonical-rotation'
  | 'remote-session-rebind';

export interface ContextRebuildPersistencePorts {
  now(): number;
  createId(): string;
  tx(name: 'context.rebuild', args: ContextRebuildArgs): Promise<unknown>;
}

export interface ContextRebuildMarker {
  id: string;
  clientId: string;
  content: string;
  createdAt: number;
}

export function buildContextRebuildMarker(
  ports: Pick<ContextRebuildPersistencePorts, 'now' | 'createId'>,
  handoff: string,
  meta: {
    reason: ContextRebuildReason;
    sourceUserClientId: string | null;
    handoffCoverage?: HandoffCoverage;
    accountReplay?: UserReplayHandoff;
    sourceAgentKind?: 'cc' | 'codex' | 'pi' | 'acp';
    sourceModel?: string | null;
    sourceProviderId?: string | null;
    expectedSdkSessionId?: string;
    replacementRoute?: ContextRebuildArgs['replacementRoute'];
  },
): ContextRebuildMarker {
  return {
    id: ports.createId(),
    clientId: `context-rebuild:${ports.createId()}`,
    createdAt: ports.now(),
    content: JSON.stringify({
      handoff,
      handoffCoverage: meta.handoffCoverage,
      accountReplay: meta.accountReplay,
      consumed: false,
      reason: meta.reason,
      sourceUserClientId: meta.sourceUserClientId,
      ...(meta.replacementRoute || meta.expectedSdkSessionId
        ? { sourceSdkSessionId: meta.replacementRoute?.expectedSdkSessionId ?? meta.expectedSdkSessionId }
        : {}),
      ...(meta.sourceAgentKind ? { sourceAgentKind: meta.sourceAgentKind } : {}),
      ...(meta.sourceModel !== undefined ? { sourceModel: meta.sourceModel } : {}),
      ...(meta.sourceProviderId !== undefined ? { sourceProviderId: meta.sourceProviderId } : {}),
    }),
  };
}

export async function commitContextRebuildWithPorts(
  ports: ContextRebuildPersistencePorts,
  sessionId: string,
  handoff: string,
  meta: {
    reason: ContextRebuildReason;
    sourceUserClientId: string | null;
    handoffCoverage?: HandoffCoverage;
    accountReplay?: UserReplayHandoff;
    sourceAgentKind?: 'cc' | 'codex' | 'pi' | 'acp';
    sourceModel?: string | null;
    sourceProviderId?: string | null;
    expectedClearedAt?: number | null;
    expectedSdkSessionId?: string;
    replacementRoute?: ContextRebuildArgs['replacementRoute'];
  },
): Promise<{ updatedAt: number }> {
  const now = ports.now();
  const marker = buildContextRebuildMarker(ports, handoff, meta);
  await ports.tx('context.rebuild', {
    sessionId,
    markerId: marker.id,
    markerClientId: marker.clientId,
    markerContent: marker.content,
    markerCreatedAt: marker.createdAt,
    updatedAt: now,
    expectedClearedAt: meta.expectedClearedAt ?? null,
    ...(meta.replacementRoute ? { replacementRoute: meta.replacementRoute } : {}),
    ...(meta.expectedSdkSessionId !== undefined ? { expectedSdkSessionId: meta.expectedSdkSessionId } : {}),
  });
  return { updatedAt: now };
}

export interface SessionRemoteRebindPersistencePorts {
  now(): number;
  createId(): string;
  tx(name: 'session.remoteRebind', args: SessionRemoteRebindArgs): Promise<SessionRemoteRebindResult>;
}

export async function commitRemoteSessionRebindWithPorts(
  ports: SessionRemoteRebindPersistencePorts,
  input: {
    readonly sessionId: string;
    readonly previousRemoteHostId: string | null;
    readonly remoteHostId: string;
    readonly workspaceId: string;
    readonly clearNativeSession: boolean;
    readonly handoff: string | null;
    readonly sourceAgentKind?: 'cc' | 'codex' | 'pi' | 'acp';
  },
): Promise<SessionRemoteRebindResult> {
  const marker = input.handoff === null
    ? null
    : buildContextRebuildMarker(ports, input.handoff, {
        reason: 'remote-session-rebind',
        sourceUserClientId: null,
        ...(input.sourceAgentKind ? { sourceAgentKind: input.sourceAgentKind } : {}),
      });
  return ports.tx('session.remoteRebind', {
    sessionId: input.sessionId,
    expectedRemoteHostId: input.previousRemoteHostId,
    remoteHostId: input.remoteHostId,
    workspaceId: input.workspaceId,
    clearNativeSession: input.clearNativeSession,
    ...(marker ? { marker } : {}),
    updatedAt: ports.now(),
  });
}

export async function clearUnusedNativeSessionInDrizzle(
  db: DbClient['drizzle'],
  sessionId: string,
  expectedClearedAt: number | null,
  expectedSdkSessionId: string,
  now = Date.now(),
): Promise<{ updatedAt: number }> {
  const rows = await db
    .update(sessions)
    .set({ sdkSessionId: null, contextTokens: 0, updatedAt: now })
    .where(
      and(
        eq(sessions.id, sessionId),
        expectedClearedAt === null
          ? isNull(sessions.clearedAt)
          : eq(sessions.clearedAt, expectedClearedAt),
        eq(sessions.sdkSessionId, expectedSdkSessionId),
        ne(sessions.status, 'deleted'),
      ),
    )
    .returning({ id: sessions.id })
    .all();
  if (rows.length !== 1) {
    throw Object.assign(new Error('Session missing or clear-boundary changed: ' + sessionId), {
      code: 'PRECONDITION_FAILED',
    });
  }
  return { updatedAt: now };
}
