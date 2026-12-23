import type { Session, SessionMeta } from '@cindy/maker-core';

import {
  applyMekaRuntimeConfig,
  type AppliedMekaRuntimeConfig,
  type ApplyMekaRuntimeConfigDeps,
  type PersistedMekaSessionBinding,
} from '../meka-injection/index.js';
import { ensurePersistedMekaSessionBinding } from '../meka-injection/persistedBinding.js';
import { isMekaAssistantSession } from '../../shared/mekaAssistantSession.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import { readOrResolvePsbWorkspaceContext } from '../remote-workspace/index.js';
import { getSessionRowSnapshot } from '../localDb/ipc/sessions.js';
import { markOrcaMcpHydratedIfNeeded } from '../maker-ipc/orcaMcpHydrationCache.js';
import { preparePersistedOrcaSessionStart } from '../maker-ipc/orcaSessionStartOptions.js';
import type { MakerSessionCreateOpts } from '../maker-ipc/sessionRequest.js';
import { wireSessionToIpc } from '../maker-ipc/register.js';
import { isPluginEngineTask } from '../maker-host/engineKind.js';
import { hydrateSessionProvider } from '../maker-host/session-provider-store.js';
import type { SessionLike } from './types.js';

type GoalRestoreLiveSession = SessionLike;

interface GoalSessionRestoreMaker {
  getSession(sessionId: string): GoalRestoreLiveSession | undefined;
  getSessionMeta(sessionId: string): Promise<SessionMeta | null>;
  createSession(opts: MakerSessionCreateOpts): Promise<Session>;
}

interface GoalSessionRow {
  providerId: string | null;
}

export interface RestoreGoalSessionDeps {
  maker: GoalSessionRestoreMaker;
  warn(message: string, meta: Record<string, unknown>): void;
  getSessionRow?: (sessionId: string) => Promise<GoalSessionRow | null>;
  hydrateProvider?: (sessionId: string, providerId: string | null) => void;
  prepareOrcaStart?: (sessionId: string, opts: MakerSessionCreateOpts) => Promise<boolean>;
  markOrcaHydrated?: (sessionId: string, opts: MakerSessionCreateOpts) => void;
  wireSession?: (session: Session) => void;
  ensureMekaBinding?: (sessionId: string) => Promise<PersistedMekaSessionBinding | null>;
  readPsbWorkspaceContext?: ApplyMekaRuntimeConfigDeps['readPsbWorkspaceContext'];
  applyMekaRuntime?: (
    opts: MakerSessionCreateOpts,
    deps: ApplyMekaRuntimeConfigDeps,
  ) => Promise<AppliedMekaRuntimeConfig>;
}

export async function restoreSessionForGoal(
  sessionId: string,
  deps: RestoreGoalSessionDeps,
): Promise<SessionLike | undefined> {
  const live = deps.maker.getSession(sessionId);
  if (live && live.getStatus?.() !== 'error') return live;

  const meta = await deps.maker.getSessionMeta(sessionId).catch(() => null);
  if (!meta) {
    deps.warn('[goal-host] cannot resume session (no meta)', { sessionId });
    return undefined;
  }
  const pluginEngine = isPluginEngineTask(meta);

  try {
    const row = await (deps.getSessionRow ?? getSessionRowSnapshot)(sessionId);
    const opts: MakerSessionCreateOpts = {
      id: sessionId,
      agentKind: meta.agentKind,
      workingDir: meta.workDir,
      model: meta.model,
      effort: meta.effort,
      permissionMode: meta.permissionMode,
      fastMode: meta.fastMode,
      resumeSessionId: meta.sdkSessionId,
      remoteHostId: meta.remoteHostId,
      ...(pluginEngine && meta.agentDeviceId ? { agentDeviceId: meta.agentDeviceId } : {}),
      ...(pluginEngine ? { fastMode: false } : {}),
      providerId: row?.providerId,
    };

    await (deps.prepareOrcaStart ?? preparePersistedOrcaSessionStart)(sessionId, opts);
    (deps.hydrateProvider ?? hydrateSessionProvider)(sessionId, row?.providerId ?? null);

    const ensureMekaBinding = deps.ensureMekaBinding ?? ensurePersistedMekaSessionBinding;
    const persistedBinding = await ensureMekaBinding(sessionId);
    const hasPsbRemoteHost =
      parsePsbRemoteHostId(opts.remoteHostId) !== null ||
      parsePsbRemoteHostId(persistedBinding?.remoteHostId) !== null;
    if (isMekaAssistantSession(persistedBinding) || hasPsbRemoteHost) {
      await (deps.applyMekaRuntime ?? applyMekaRuntimeConfig)(opts, {
        readPersistedSession: ensureMekaBinding,
        readPsbWorkspaceContext: deps.readPsbWorkspaceContext ?? readOrResolvePsbWorkspaceContext,
      });
    }

    const session = await deps.maker.createSession(opts);
    (deps.markOrcaHydrated ?? markOrcaMcpHydratedIfNeeded)(session.id, opts);
    (deps.wireSession ?? wireSessionToIpc)(session);
    return session;
  } catch (err) {
    deps.warn('[goal-host] ensureSession createSession failed', {
      sessionId,
      error: String(err),
    });
    return undefined;
  }
}
