import {
  psbSessionNeedsRebind,
  type PsbRemoteFailure,
  type PsbSessionStatus,
  type PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace.js';

export const PSB_SESSION_STATUS_TTL_MS = 10_000;

const MAX_ENTRIES = 64;

export interface PsbSessionStatusSnapshot {
  readonly status: PsbSessionStatusResult;
  readonly fetchedAt: number;
}

export type PsbSessionStatusLookup =
  | { readonly ok: true; readonly snapshot: PsbSessionStatusSnapshot; readonly fresh: boolean }
  | { readonly ok: false; readonly kind: 'missing' }
  | {
      readonly ok: false;
      readonly kind: 'unavailable';
      readonly failure: PsbRemoteFailure | null;
      readonly stale: PsbSessionStatusSnapshot | null;
    };

export interface PsbSessionStatusLogger {
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbSessionStatusStoreDeps {
  read(psbSessionId: string): Promise<PsbSessionStatusResult>;
  classifyError?(error: unknown): { missing: true } | { missing: false; failure: PsbRemoteFailure | null };
  now?(): number;
  ttlMs?: number;
  logger?: PsbSessionStatusLogger | null;
  maxEntries?: number;
}

export interface PsbSessionStatusStore {
  read(psbSessionId: string, options?: { readonly maxAgeMs?: number }): Promise<PsbSessionStatusLookup>;
  readMekaSessionForCredential(psbSessionId: string): Promise<PsbSessionStatusResult>;
  peek(psbSessionId: string): PsbSessionStatusSnapshot | null;
  record(status: PsbSessionStatusResult, at?: number): void;
  invalidate(psbSessionId: string): void;
  clear(): void;
}

export function psbSessionStatusNeedsRebind(
  status: PsbSessionStatus | null | undefined,
): boolean {
  return psbSessionNeedsRebind(status);
}

export function psbStatusUnavailableFailure(failure: PsbRemoteFailure | null): PsbRemoteFailure {
  return failure ?? {
    code: 'PSB_STATUS_UNAVAILABLE',
    messageKey: 'remoteWorkspace.error.clientOffline',
    message: null,
  };
}

let store: PsbSessionStatusStore | null = null;

export function installPsbSessionStatusStore(deps: PsbSessionStatusStoreDeps): PsbSessionStatusStore {
  store = createPsbSessionStatusStore(deps);
  return store;
}

export function getPsbSessionStatusStore(): PsbSessionStatusStore | null {
  return store;
}

export function resetPsbSessionStatusStoreForTests(): void {
  store = null;
}

export function createPsbSessionStatusStore(
  deps: PsbSessionStatusStoreDeps,
): PsbSessionStatusStore {
  const ttlMs = Math.max(0, deps.ttlMs ?? PSB_SESSION_STATUS_TTL_MS);
  const maxEntries = Math.max(1, deps.maxEntries ?? MAX_ENTRIES);
  const now = deps.now ?? (() => Date.now());
  const entries = new Map<string, PsbSessionStatusSnapshot>();
  const inFlight = new Map<string, Promise<PsbSessionStatusLookup>>();

  const remember = (psbSessionId: string, snapshot: PsbSessionStatusSnapshot): void => {
    entries.delete(psbSessionId);
    entries.set(psbSessionId, snapshot);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  const classify = deps.classifyError ?? ((error: unknown) => {
    const failure = readPsbFailure(error);
    return failure && (failure.code === 'NOT_FOUND' || failure.code === 'FORBIDDEN')
      ? ({ missing: true } as const)
      : ({ missing: false, failure } as const);
  });

  async function load(psbSessionId: string): Promise<PsbSessionStatusLookup> {
    const startedAt = now();
    try {
      const status = await deps.read(psbSessionId);
      const snapshot: PsbSessionStatusSnapshot = { status, fetchedAt: startedAt };
      remember(psbSessionId, snapshot);
      return { ok: true, snapshot, fresh: true };
    } catch (error) {
      const verdict = classify(error);
      if (verdict.missing) {
        entries.delete(psbSessionId);
        return { ok: false, kind: 'missing' };
      }
      deps.logger?.warn('psb session status unavailable (continuing this turn)', {
        psbSessionId,
        failureCode: verdict.failure?.code ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        ok: false,
        kind: 'unavailable',
        failure: verdict.failure,
        stale: entries.get(psbSessionId) ?? null,
      };
    }
  }

  return {
    readMekaSessionForCredential: deps.read,
    async read(psbSessionId, options) {
      const id = psbSessionId.trim();
      if (!id) return { ok: false, kind: 'missing' };
      const maxAgeMs = Math.max(0, options?.maxAgeMs ?? ttlMs);
      const cached = entries.get(id);
      if (cached && maxAgeMs > 0 && now() - cached.fetchedAt < maxAgeMs) {
        return { ok: true, snapshot: cached, fresh: true };
      }
      const running = inFlight.get(id);
      if (running) return running;
      const attempt = load(id).finally(() => {
        if (inFlight.get(id) === attempt) inFlight.delete(id);
      });
      inFlight.set(id, attempt);
      const lookup = await attempt;
      if (lookup.ok) return lookup;
      if (lookup.kind === 'unavailable') {
        return { ...lookup, stale: lookup.stale ?? entries.get(id) ?? null };
      }
      return lookup;
    },
    peek(psbSessionId) {
      return entries.get(psbSessionId.trim()) ?? null;
    },
    record(status, at) {
      const id = status.session.id.trim();
      if (!id) return;
      remember(id, { status, fetchedAt: at ?? now() });
    },
    invalidate(psbSessionId) {
      entries.delete(psbSessionId.trim());
    },
    clear() {
      entries.clear();
      inFlight.clear();
    },
  };
}

function readPsbFailure(error: unknown): PsbRemoteFailure | null {
  if (!error || typeof error !== 'object') return null;
  const failure = (error as { failure?: unknown }).failure;
  if (!failure || typeof failure !== 'object') return null;
  const record = failure as Record<string, unknown>;
  if (typeof record['code'] !== 'string') return null;
  return failure as PsbRemoteFailure;
}
