import { LIBRARY_READ_ROOT } from '@cindy/maker-core';
import type { SharedTaskPeerCapture } from '../device-link/sharedTaskDispatch.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { directoryGrantsForRuntime, isLibraryExtraDirSlot } from './extraDirsValidator.js';
import type { MakerSessionCreateOpts as CreateOpts } from './sessionRequest.js';

export function createSharedTaskContextUsageGuard(
  sharedTask: SharedTaskPeerCapture | undefined,
  sessionId: string,
) {
  const assertCurrent = () => {
    if (sharedTask && (sharedTask.author.sessionId !== sessionId || !sharedTask.isCurrent() ||
        !sharedTask.authorize('history.read'))) {
      throwIpcError('PERMISSION_DENIED', 'SharedTask task access denied');
    }
  };
  return {
    assertCurrent,
    async resolveCreateOpts<T>(wireOptions: unknown, readHostOptions: () => Promise<T>): Promise<unknown> {
      assertCurrent();
      if (!sharedTask) return wireOptions;
      const hostOptions = await readHostOptions();
      assertCurrent();
      return hostOptions;
    },
  };
}

export interface PrepareContextUsageColdStartDeps {
  sharedTaskAccess: ReturnType<typeof createSharedTaskContextUsageGuard>;
  readSharedTaskTaskCreateOpts(sessionId: string): Promise<object>;
  buildCreateOptsWithStderr(opts: CreateOpts): CreateOpts;
  reconcileCreateOptsAgainstDb(
    sessionId: string,
    co: CreateOpts,
    options: { requirePersistedSession: true; failClosedOnReadError: true },
  ): Promise<void>;
  readSessionExtraDirsFromDb(sessionId: string): Promise<string[]>;
  readSessionWritableDirsFromDb(sessionId: string): Promise<string[]>;
}

export async function prepareContextUsageColdStartCreateOpts(
  sessionId: string,
  createOpts: unknown,
  deps: PrepareContextUsageColdStartDeps,
): Promise<CreateOpts> {
  const trustedCreateOpts = await deps.sharedTaskAccess.resolveCreateOpts(
    createOpts,
    () => deps.readSharedTaskTaskCreateOpts(sessionId),
  );
  if (!trustedCreateOpts || typeof trustedCreateOpts !== 'object' || Array.isArray(trustedCreateOpts)) {
    throwIpcError('NOT_FOUND', `Session ${sessionId} is not running`);
  }
  const rawOpts = trustedCreateOpts as CreateOpts;
  if (
    Array.isArray(rawOpts.extraDirs) &&
    rawOpts.extraDirs.some((dir) => typeof dir === 'string' && isLibraryExtraDirSlot(dir.trim()))
  ) {
    throwIpcError('INVALID_PARAMS', 'extraDirs must not contain Host-owned library slots');
  }
  const co = deps.buildCreateOptsWithStderr({ ...rawOpts, id: sessionId });
  delete co[LIBRARY_READ_ROOT];
  delete co.extraDirs;
  delete co.writableDirs;
  await deps.reconcileCreateOptsAgainstDb(sessionId, co, {
    requirePersistedSession: true,
    failClosedOnReadError: true,
  });
  const [persistedExtraDirs, persistedWritableDirs] = await Promise.all([
    deps.readSessionExtraDirsFromDb(sessionId),
    deps.readSessionWritableDirsFromDb(sessionId),
  ]);
  Object.assign(co, directoryGrantsForRuntime(persistedExtraDirs));
  co.writableDirs = persistedWritableDirs;
  return co;
}
