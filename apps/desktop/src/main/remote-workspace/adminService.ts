import { createIpcError } from '../../shared/ipc-errors.js';
import type {
  PsbCreateSessionRequest,
  PsbCreateSessionResult,
  PsbRemoteFailure,
  PsbRemoteWorkspace,
  PsbSessionStatusResult,
  PsbSessionStreamStatus,
  PsbStreamEvent,
  PsbWorkspaceState,
  PsbWorkspaceStreamSubscription,
} from '../../shared/psb-remote-workspace.js';
import { parsePsbRemoteHostId } from '../../shared/psb-remote-workspace.js';
import type {
  MekaAdminOtherWorkspace,
  MekaWorkspaceAdminContextRequest,
  PsbWorkspaceAdminContext,
  PsbWorkspaceAdminContextChangedEvent,
  PsbWorkspaceAdminContextResult,
  PsbWorkspaceAdminContextSource,
  PsbWorkspaceAdminStaleReason,
  PsbWorkspaceAdminStreamStartResult,
  PsbWorkspaceAdminStreamStatus,
  PsbWorkspaceAdminStreamStatusResult,
} from '../../shared/psb-workspace-admin.js';
import {
  PSB_ADMIN_INTERNAL_STREAM_SESSION_TITLE,
  psbAdminStreamStatusFallback,
  psbAdminStreamStatusFromPsb,
} from '../../shared/psb-workspace-admin.js';
import type {
  PsbAdminRecentWorkspaceStore,
  PsbAdminWorkspaceSnapshot,
} from './adminRecentStore.js';
import { PsbClientError, toPsbRemoteFailure } from './psbClient.js';
import type { PsbWorkspaceAccessEnsureOutcome } from './psbClient.js';

export interface PsbAdminLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface PsbAdminRemotePort {
  listWorkspaces(input?: { clientId?: string }): Promise<PsbRemoteWorkspace[]>;
  readMekaWorkspaceViewerCount?(workspaceId: string): Promise<number | null>;
  sessionStatus(sessionId: string, onMekaWorkspaceList?: (rows: readonly PsbRemoteWorkspace[]) => void): Promise<PsbSessionStatusResult>;
  subscribeWorkspaceStream(workspaceId: string): Promise<PsbWorkspaceStreamSubscription>;
  ensureWorkspaceAccess?(workspaceId: string): Promise<PsbWorkspaceAccessEnsureOutcome>;
  createSession(input: PsbCreateSessionRequest): Promise<PsbCreateSessionResult>;
  stopSession?(sessionId: string): Promise<void>;
  getStreamStatus(sessionId: string): Promise<PsbSessionStreamStatus>;
  startStream(sessionId: string): Promise<PsbSessionStreamStatus>;
  stopStream(sessionId: string): Promise<void>;
  ensureWorkspaceLocked(
    workspaceId: string,
    options?: { allowAutoOccupy?: boolean },
  ): Promise<void>;
  sendStreamInput(sessionId: string, event: Record<string, unknown>): Promise<void>;
  onStreamEvent(listener: (event: PsbStreamEvent) => void): () => void;
}

export interface PsbAdminLocalSessionHint {
  readonly remoteHostId: string | null;
  readonly title: string | null;
  readonly workingDir: string | null;
}

export interface PsbWorkspaceAdminServiceDeps {
  resolveRemote(): PsbAdminRemotePort;
  readLocalSessionRemoteHostId(localSessionId: string): Promise<string | null>;
  readLocalSessionHint?(localSessionId: string): Promise<PsbAdminLocalSessionHint | null>;
  store: PsbAdminRecentWorkspaceStore;
  emitContextChanged(event: PsbWorkspaceAdminContextChangedEvent): void;
  emitStreamEvent(event: PsbStreamEvent): void;
  log: PsbAdminLogger;
  createRequestId(): string;
  now?(): number;
}

export interface PsbAdminActionInput {
  readonly mekaViewerOnly?: boolean;
  readonly localSessionId?: string | null;
}

export interface PsbWorkspaceAdminService {
  context(input: MekaWorkspaceAdminContextRequest): Promise<PsbWorkspaceAdminContextResult>;
  streamStart(
    workspaceId: string,
    input?: PsbAdminActionInput,
  ): Promise<PsbWorkspaceAdminStreamStartResult>;
  streamStop(workspaceId: string, input?: PsbAdminActionInput): Promise<void>;
  streamStatus(
    workspaceId: string,
    input?: PsbAdminActionInput,
  ): Promise<PsbWorkspaceAdminStreamStatusResult>;
  streamInput(workspaceId: string, event: Record<string, unknown>): Promise<void>;
  dispose(): void;
}

interface ViewerBinding {
  readonly workspaceId: string;
  readonly mekaWorkspaceSubscription?: boolean;
  readonly sessionId: string;
  status: PsbWorkspaceAdminStreamStatus | null;
  viewerActive: boolean;
}

interface ResolvedWorkspaceLive {
  readonly kind: 'live';
  readonly workspace: PsbRemoteWorkspace;
  readonly mekaWorkspaceRows?: readonly PsbRemoteWorkspace[];
  readonly source: PsbWorkspaceAdminContextSource;
  readonly failureMessageZh: string | null;
  readonly inferred: boolean;
}

interface ResolvedWorkspaceStale {
  readonly kind: 'stale';
  readonly workspaceId: string;
  readonly source: PsbWorkspaceAdminContextSource;
  readonly availability: 'unavailable' | 'missing';
  readonly staleReason: PsbWorkspaceAdminStaleReason;
  readonly title: string;
  readonly templateTitle: string | null;
  readonly clientName: string;
  readonly directoryName: string | null;
  readonly state: PsbWorkspaceState | null;
  readonly snapshotSavedAt: string | null;
  readonly workspaceIdKnown: boolean;
  readonly failureMessageZh: string | null;
  readonly failure: PsbRemoteFailure | null;
}

type ResolvedWorkspace = ResolvedWorkspaceLive | ResolvedWorkspaceStale;

type WorkspaceLookup =
  | { readonly kind: 'found'; readonly workspace: PsbRemoteWorkspace; readonly mekaWorkspaceRows: readonly PsbRemoteWorkspace[] }
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure };

interface KnownWorkspaceState {
  readonly availability: 'live' | 'unavailable' | 'missing';
  readonly staleReason: PsbWorkspaceAdminStaleReason | null;
  readonly workspaceIdKnown: boolean;
  readonly failure: PsbRemoteFailure | null;
  readonly checkedAt: number;
}

type BindingProbe =
  | { readonly kind: 'ok'; readonly status: PsbWorkspaceAdminStreamStatus }
  | { readonly kind: 'dead'; readonly failure: PsbRemoteFailure }
  | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure; readonly error: unknown };

interface ContextBucket {
  readonly key: string;
  readonly localSessionId: string | null;
  lastEmitted: string | undefined;
  lastWorkspaceId: string | null;
}

interface FallbackSessionRecord {
  readonly workspaceId: string;
  readonly createdAt: number;
}

interface AdminRefreshTarget {
  readonly localSessionId?: string | null;
  readonly workspaceId?: string | null;
}

const WORKSPACE_CACHE_LIMIT = 16;

const CONTEXT_BUCKET_LIMIT = 8;

const FALLBACK_SESSION_LIMIT = 8;

const WORKSPACE_STATE_TRUST_MS = 15_000;


const FALLBACK_SESSION_TTL_MS = 30 * 60_000;

const NULL_CONTEXT_BUCKET_KEY = '\u0000no-local-session';

function normalizedId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function rememberBounded<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  limit = WORKSPACE_CACHE_LIMIT,
): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function isMissingSessionFailure(failure: { code: string }): boolean {
  return failure.code === 'NOT_FOUND' || failure.code === 'FORBIDDEN';
}

function isWorkspaceSubscribeUnavailable(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  if (error.status === 404 || error.status === 405) return true;
  switch (error.failure.code) {
    case 'UNSUPPORTED':
    case 'NOT_IMPLEMENTED':
    case 'ROUTE_NOT_FOUND':
      return true;
    default:
      return false;
  }
}

function isStaleStreamSessionFailure(error: unknown): boolean {
  if (!(error instanceof PsbClientError)) return false;
  if (error.status === 404 || error.status === 409 || error.status === 410) return true;
  switch (error.failure.code) {
    case 'NOT_FOUND':
    case 'FORBIDDEN':
    case 'PSB_STREAM_NOT_READY':
      return true;
    default:
      return false;
  }
}

function streamNotActiveFailure(): PsbClientError {
  return new PsbClientError(
    {
      code: 'PSB_STREAM_NOT_ACTIVE',
      messageKey: 'remoteWorkspace.session.streamIdle',
      message: null,
    },
    null,
  );
}

const PSB_VIRTUAL_WORKING_DIR_PREFIX = '/psb-remote/';

function psbVirtualDirectoryName(workingDir: string | null): string | null {
  if (!workingDir) return null;
  const trimmedWorkingDir = workingDir.trim();
  if (!trimmedWorkingDir.startsWith(PSB_VIRTUAL_WORKING_DIR_PREFIX)) return null;
  const rest = trimmedWorkingDir.slice(PSB_VIRTUAL_WORKING_DIR_PREFIX.length);
  const directoryName = rest.split(/[\\/]/, 1)[0]?.trim();
  return directoryName ? directoryName : null;
}

function psbPathBasename(path: string | null | undefined): string {
  const text = (path ?? '').trim();
  if (!text) return '';
  const parts = text.split(/[\\/]/);
  return parts[parts.length - 1]?.trim() ?? '';
}

function workspaceStateIsWritable(state: KnownWorkspaceState): boolean {
  return state.availability === 'live' && state.workspaceIdKnown;
}

function staleWorkspaceActionFailure(state: KnownWorkspaceState): PsbClientError {
  const detail = state.failure?.message?.trim() || null;
  if (!state.workspaceIdKnown) {
    return new PsbClientError(
      {
        code: 'WORKSPACE_ID_UNKNOWN',
        messageKey: 'remoteWorkspace.admin.staleUnknownWorkspaceAction',
        message: detail,
      },
      null,
    );
  }
  if (state.availability === 'missing') {
    return new PsbClientError(
      {
        code: 'WORKSPACE_MISSING',
        messageKey: 'remoteWorkspace.admin.staleMissingAction',
        message: detail,
      },
      null,
    );
  }
  return new PsbClientError(
    {
      code: 'WORKSPACE_UNREACHABLE',
      messageKey: 'remoteWorkspace.admin.staleUnavailableAction',
      message: detail,
    },
    null,
  );
}

export function createPsbWorkspaceAdminService(
  deps: PsbWorkspaceAdminServiceDeps,
): PsbWorkspaceAdminService {
  const clock = deps.now ?? (() => Date.now());

  const bindings = new Map<string, ViewerBinding>();
  const ensureInFlight = new Map<string, Promise<ViewerBinding>>();
  const lastWorkspaceState = new Map<string, KnownWorkspaceState>();
  const lastWorkspaceRowById = new Map<
    string,
    { readonly row: PsbRemoteWorkspace; readonly inferred: boolean }
  >();
  const lastStatusByWorkspace = new Map<string, PsbWorkspaceAdminStreamStatus>();
  const contextBuckets = new Map<string, ContextBucket>();
  const mekaWorkspaceListsInFlight = new Map<string, Promise<readonly PsbRemoteWorkspace[]>>();
  const fallbackSessions = new Map<string, FallbackSessionRecord>();
  const workspaceOperationTail = new Map<string, Promise<void>>();
  const workspaceGeneration = new Map<string, number>();
  const selfStoppedGeneration = new Map<string, number>();

  let currentRemote: PsbAdminRemotePort | null = null;
  let unsubscribeStream: (() => void) | null = null;
  const refreshPending = new Map<string, string | null>();
  let refreshInFlight: Promise<void> | null = null;

  function remote(): PsbAdminRemotePort {
    const next = deps.resolveRemote();
    if (next !== currentRemote) {
      if (currentRemote !== null) resetState();
      currentRemote = next;
      unsubscribeStream = next.onStreamEvent(handleStreamEvent);
      deps.log.debug('psb admin: bound to a new remote service instance');
    }
    return next;
  }

  function resetState(): void {
    try {
      unsubscribeStream?.();
    } catch {
    }
    unsubscribeStream = null;
    bindings.clear();
    ensureInFlight.clear();
    lastWorkspaceState.clear();
    lastWorkspaceRowById.clear();
    lastStatusByWorkspace.clear();
    contextBuckets.clear();
    mekaWorkspaceListsInFlight.clear();
    fallbackSessions.clear();
    workspaceOperationTail.clear();
    workspaceGeneration.clear();
    selfStoppedGeneration.clear();
    refreshPending.clear();
    refreshInFlight = null;
  }

  function bucketKeyFor(localSessionId: string | null): string {
    return localSessionId ?? NULL_CONTEXT_BUCKET_KEY;
  }

  function contextBucketFor(localSessionId: string | null): ContextBucket {
    const key = bucketKeyFor(localSessionId);
    const existing = contextBuckets.get(key);
    if (existing) {
      contextBuckets.delete(key);
      contextBuckets.set(key, existing);
      return existing;
    }
    const bucket: ContextBucket = {
      key,
      localSessionId,
      lastEmitted: undefined,
      lastWorkspaceId: null,
    };
    rememberBounded(contextBuckets, key, bucket, CONTEXT_BUCKET_LIMIT);
    return bucket;
  }

  function emitIfChanged(
    context: PsbWorkspaceAdminContext | null,
    localSessionId: string | null,
    resolvedWorkspaceId: string | null,
  ): void {
    const bucket = contextBucketFor(localSessionId);
    bucket.lastWorkspaceId = resolvedWorkspaceId;
    const serialized = JSON.stringify(context);
    const previous = bucket.lastEmitted;
    bucket.lastEmitted = serialized;
    if (previous === undefined || previous === serialized) return;
    if (bucket.localSessionId === null) {
      return;
    }
    deps.emitContextChanged({ context, localSessionId: bucket.localSessionId });
  }

  function collectRefreshBuckets(target: AdminRefreshTarget): ContextBucket[] {
    const keys = new Set<string>();
    if (target.localSessionId !== undefined) {
      const localSessionId = normalizedId(target.localSessionId);
      const key = bucketKeyFor(localSessionId);
      if (contextBuckets.has(key)) keys.add(key);
    }
    const workspaceId = normalizedId(target.workspaceId ?? null);
    if (workspaceId) {
      for (const bucket of contextBuckets.values()) {
        if (bucket.lastWorkspaceId === workspaceId) keys.add(bucket.key);
      }
    }
    const buckets: ContextBucket[] = [];
    for (const key of keys) {
      const bucket = contextBuckets.get(key);
      if (bucket) buckets.push(bucket);
    }
    return buckets;
  }

  function forgetWorkspaceLocally(workspaceId: string): void {
    forgetBinding(workspaceId);
    lastStatusByWorkspace.delete(workspaceId);
    lastWorkspaceRowById.delete(workspaceId);
  }

  async function lookupWorkspace(workspaceId: string): Promise<WorkspaceLookup> {
    try {
      const workspaces = await remote().listWorkspaces();
      const found = workspaces.find((entry) => entry.id === workspaceId);
      if (!found) return { kind: 'missing' };
      return { kind: 'found', workspace: found, mekaWorkspaceRows: workspaces };
    } catch (error) {
      const failure = toPsbRemoteFailure(error);
      deps.log.debug('psb admin: listing workspaces failed while resolving the page workspace', {
        workspaceId,
        code: failure.code,
      });
      return { kind: 'failed', failure };
    }
  }

  function rememberSnapshotFor(workspace: PsbRemoteWorkspace): void {
    deps.store.rememberWorkspaceSnapshot({
      workspaceId: workspace.id,
      title: workspace.title,
      templateTitle: workspace.templateTitle,
      clientName: workspace.clientName,
      directoryName: workspace.directoryName,
    });
  }

  function setWorkspaceState(
    workspaceId: string,
    state: Omit<KnownWorkspaceState, 'checkedAt'>,
  ): void {
    lastWorkspaceState.set(workspaceId, { ...state, checkedAt: clock() });
  }

  function liveResolved(
    workspace: PsbRemoteWorkspace,
    source: PsbWorkspaceAdminContextSource,
    options: {
      readonly persist?: boolean;
      readonly inferred?: boolean;
      readonly failureMessageZh?: string | null;
      readonly mekaWorkspaceRows?: readonly PsbRemoteWorkspace[];
    } = {},
  ): ResolvedWorkspaceLive {
    const inferred = options.inferred === true;
    rememberBounded(lastWorkspaceRowById, workspace.id, { row: workspace, inferred });
    if (options.persist !== false) rememberSnapshotFor(workspace);
    setWorkspaceState(workspace.id, {
      availability: 'live',
      staleReason: null,
      workspaceIdKnown: true,
      failure: null,
    });
    if (inferred) {
      deps.log.info(
        'psb admin: matched a workspace by directory/title heuristic; keeping it in memory only',
        { workspaceId: workspace.id, inferred: true },
      );
    }
    return {
      kind: 'live',
      workspace,
      mekaWorkspaceRows: options.mekaWorkspaceRows,
      source,
      failureMessageZh: options.failureMessageZh ?? null,
      inferred,
    };
  }

  function noteStaleState(resolved: Omit<ResolvedWorkspaceStale, 'kind'>): ResolvedWorkspaceStale {
    setWorkspaceState(resolved.workspaceId, {
      availability: resolved.availability,
      staleReason: resolved.staleReason,
      workspaceIdKnown: resolved.workspaceIdKnown,
      failure: resolved.failure,
    });
    return { kind: 'stale', ...resolved };
  }

  function staleFromSnapshot(
    snapshot: PsbAdminWorkspaceSnapshot,
    source: PsbWorkspaceAdminContextSource,
    availability: 'unavailable' | 'missing',
    staleReason: PsbWorkspaceAdminStaleReason,
    failure: PsbRemoteFailure | null,
  ): ResolvedWorkspaceStale {
    return noteStaleState({
      workspaceId: snapshot.workspaceId,
      source,
      availability,
      staleReason,
      title: snapshot.title,
      templateTitle: snapshot.templateTitle,
      clientName: snapshot.clientName,
      directoryName: snapshot.directoryName,
      state: null,
      snapshotSavedAt: snapshot.savedAt,
      workspaceIdKnown: true,
      failureMessageZh: failure?.message ?? null,
      failure,
    });
  }

  function staleFromCachedRow(
    row: PsbRemoteWorkspace,
    source: PsbWorkspaceAdminContextSource,
    failure: PsbRemoteFailure | null,
  ): ResolvedWorkspaceStale {
    return noteStaleState({
      workspaceId: row.id,
      source,
      availability: 'unavailable',
      staleReason: 'list-failed',
      title: row.title,
      templateTitle: row.templateTitle?.trim() || null,
      clientName: row.clientName,
      directoryName: row.directoryName ?? null,
      state: row.state,
      snapshotSavedAt: null,
      workspaceIdKnown: true,
      failureMessageZh: failure?.message ?? null,
      failure,
    });
  }

  function staleFromSessionHint(
    psbSessionId: string | null,
    hint: PsbAdminLocalSessionHint | null,
    failure: PsbRemoteFailure | null,
  ): ResolvedWorkspaceStale | null {
    const directoryName = psbVirtualDirectoryName(hint?.workingDir ?? null);
    const byDirectory = directoryName
      ? deps.store.workspaceSnapshotByDirectoryName(directoryName)
      : null;
    if (byDirectory) {
      return staleFromSnapshot(
        byDirectory,
        'last-used',
        'unavailable',
        'session-unreadable',
        failure,
      );
    }
    const title = directoryName ?? '';
    if (!title && !psbSessionId) return null;
    const workspaceId = psbSessionId
      ? `psb:${psbSessionId}`
      : `psb-dir:${directoryName ?? title}`;
    return noteStaleState({
      workspaceId,
      source: 'session',
      availability: 'unavailable',
      staleReason: 'unknown-workspace',
      title,
      templateTitle: null,
      clientName: '',
      directoryName,
      state: null,
      snapshotSavedAt: null,
      workspaceIdKnown: false,
      failureMessageZh: failure?.message ?? null,
      failure,
    });
  }

  type DirectoryWorkspaceMatch =
    | { readonly kind: 'found'; readonly workspace: PsbRemoteWorkspace }
    | { readonly kind: 'none' }
    | { readonly kind: 'failed'; readonly failure: PsbRemoteFailure };

  async function matchWorkspaceByDirectoryName(
    directoryName: string,
  ): Promise<DirectoryWorkspaceMatch> {
    let workspaces: PsbRemoteWorkspace[];
    try {
      workspaces = await remote().listWorkspaces();
    } catch (error) {
      const failure = toPsbRemoteFailure(error);
      deps.log.debug('psb admin: listing workspaces failed while matching the session directory', {
        directoryName,
        code: failure.code,
      });
      return { kind: 'failed', failure };
    }
    const target = directoryName.trim();
    const matchesTarget = (entry: PsbRemoteWorkspace, folded: boolean): boolean => {
      const candidates = [entry.directoryName ?? '', entry.title, psbPathBasename(entry.clientPath)];
      return candidates.some((candidate) => {
        const value = candidate.trim();
        return folded
          ? value.toLowerCase() === target.toLowerCase()
          : value === target;
      });
    };
    const exact = workspaces.find((entry) => matchesTarget(entry, false)) ?? null;
    if (exact) return { kind: 'found', workspace: exact };
    const loose = workspaces.filter((entry) => matchesTarget(entry, true));
    return loose.length === 1 ? { kind: 'found', workspace: loose[0] } : { kind: 'none' };
  }

  async function readWorkspaceFromSession(
    psbSessionId: string,
  ): Promise<ResolvedWorkspaceLive | null> {
    try {
      let mekaWorkspaceRows: readonly PsbRemoteWorkspace[] | undefined;
      const result = await remote().sessionStatus(psbSessionId, (rows) => { mekaWorkspaceRows = rows; });
      const workspace = result.workspace;
      deps.store.rememberSessionWorkspace(psbSessionId, workspace.id);
      deps.store.rememberWorkspace(workspace.id);
      return liveResolved(workspace, 'session', { mekaWorkspaceRows });
    } catch (error) {
      const failure = toPsbRemoteFailure(error);
      deps.log.debug('psb admin: reading the task PSB session failed; falling back to records', {
        psbSessionId,
        code: failure.code,
      });
      return null;
    }
  }

  interface KnownWorkspaceResolution {
    readonly resolved: ResolvedWorkspace | null;
    readonly listFailed: boolean;
    readonly failure: PsbRemoteFailure | null;
  }

  async function resolveKnownWorkspaceId(
    workspaceId: string,
  ): Promise<KnownWorkspaceResolution> {
    const lookup = await lookupWorkspace(workspaceId);
    if (lookup.kind === 'found') {
      return {
        resolved: liveResolved(lookup.workspace, 'last-used', { mekaWorkspaceRows: lookup.mekaWorkspaceRows }),
        listFailed: false,
        failure: null,
      };
    }
    if (lookup.kind === 'missing') {
      forgetWorkspaceLocally(workspaceId);
      const snapshot = deps.store.workspaceSnapshot(workspaceId);
      if (snapshot) {
        return {
          resolved: staleFromSnapshot(snapshot, 'last-used', 'missing', 'workspace-missing', null),
          listFailed: false,
          failure: null,
        };
      }
      setWorkspaceState(workspaceId, {
        availability: 'missing',
        staleReason: 'workspace-missing',
        workspaceIdKnown: true,
        failure: null,
      });
      return { resolved: null, listFailed: false, failure: null };
    }
    const snapshot = deps.store.workspaceSnapshot(workspaceId);
    if (snapshot) {
      return {
        resolved: staleFromSnapshot(
          snapshot,
          'last-used',
          'unavailable',
          'list-failed',
          lookup.failure,
        ),
        listFailed: true,
        failure: lookup.failure,
      };
    }
    const cached = lastWorkspaceRowById.get(workspaceId)?.row;
    if (cached) {
      return {
        resolved: staleFromCachedRow(cached, 'last-used', lookup.failure),
        listFailed: true,
        failure: lookup.failure,
      };
    }
    setWorkspaceState(workspaceId, {
      availability: 'unavailable',
      staleReason: 'list-failed',
      workspaceIdKnown: true,
      failure: lookup.failure,
    });
    return { resolved: null, listFailed: true, failure: lookup.failure };
  }

  async function resolveWorkspace(
    localSessionId: string | null,
  ): Promise<ResolvedWorkspace | null> {
    let sessionHint: PsbAdminLocalSessionHint | null = null;
    if (localSessionId) {
      sessionHint = await readLocalSessionHint(localSessionId);
    }
    const psbSessionId = parsePsbRemoteHostId(
      sessionHint ? sessionHint.remoteHostId : localSessionId ? await readRemoteHostId(localSessionId) : null,
    );
    const directoryName = psbVirtualDirectoryName(sessionHint?.workingDir ?? null);

    const tryDirectoryMatch = async (
      knownListFailure: PsbRemoteFailure | null = null,
    ): Promise<ResolvedWorkspace | null> => {
      if (!directoryName) return null;
      if (knownListFailure) {
        return staleFromSessionHint(psbSessionId, sessionHint, knownListFailure);
      }
      const matched = await matchWorkspaceByDirectoryName(directoryName);
      if (matched.kind === 'found') {
        return liveResolved(matched.workspace, 'session', { persist: false, inferred: true });
      }
      return staleFromSessionHint(
        psbSessionId,
        sessionHint,
        matched.kind === 'failed' ? matched.failure : null,
      );
    };

    if (psbSessionId) {
      const fromSession = await readWorkspaceFromSession(psbSessionId);
      if (fromSession) return fromSession;

      const mappedId = deps.store.workspaceIdForSession(psbSessionId);
      if (mappedId) {
        const mapped = await resolveKnownWorkspaceId(mappedId);
        if (mapped.resolved) return mapped.resolved;
        if (mapped.listFailed) {
          const seeded = await tryDirectoryMatch(mapped.failure);
          if (seeded) return seeded;
        }
      }
      const byDirectory = await tryDirectoryMatch();
      if (byDirectory) return byDirectory;
      const seeded = staleFromSessionHint(psbSessionId, sessionHint, null);
      if (seeded) return seeded;
    } else if (localSessionId) {
      const byDirectory = await tryDirectoryMatch();
      if (byDirectory) return byDirectory;
      const seeded = staleFromSessionHint(null, sessionHint, null);
      if (seeded) return seeded;
    }

    const lastUsedId = deps.store.read().lastWorkspaceId;
    if (lastUsedId) {
      const lastUsed = await resolveKnownWorkspaceId(lastUsedId);
      if (lastUsed.resolved) return lastUsed.resolved;
    }

    const latest = deps.store.latestWorkspaceSnapshot();
    if (latest) {
      return staleFromSnapshot(latest, 'last-used', 'unavailable', 'snapshot-only', null);
    }
    return null;
  }

  async function readLocalSessionHint(
    localSessionId: string,
  ): Promise<PsbAdminLocalSessionHint | null> {
    if (!deps.readLocalSessionHint) return null;
    try {
      return await deps.readLocalSessionHint(localSessionId);
    } catch (error) {
      deps.log.warn('psb admin: reading the local session row hint failed', {
        localSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async function readRemoteHostId(localSessionId: string): Promise<string | null> {
    try {
      return normalizedId(await deps.readLocalSessionRemoteHostId(localSessionId));
    } catch (error) {
      deps.log.warn('psb admin: reading the local session row failed', {
        localSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  function persistedBindingSessionId(workspaceId: string): string | null {
    return deps.store.desktopSessionIdForWorkspace(workspaceId);
  }

  async function stopSessionQuietly(sessionId: string): Promise<void> {
    let port: PsbAdminRemotePort;
    try {
      port = remote();
    } catch (error) {
      deps.log.debug('psb admin: resolving the remote service while stopping a session failed', {
        viewerSessionId: sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (typeof port.stopSession !== 'function') return;
    try {
      await port.stopSession(sessionId);
    } catch (error) {
      deps.log.debug('psb admin: stopping the fallback internal stream session failed', {
        viewerSessionId: sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function trackFallbackSession(sessionId: string, workspaceId: string): void {
    rememberBounded(
      fallbackSessions,
      sessionId,
      { workspaceId, createdAt: clock() },
      FALLBACK_SESSION_LIMIT,
    );
  }

  function forgetBinding(workspaceId: string): void {
    const binding = bindings.get(workspaceId);
    bindings.delete(workspaceId);
    deps.store.forgetDesktopSession(workspaceId);
    if (binding && fallbackSessions.delete(binding.sessionId)) {
      deps.log.info(
        'psb admin: dropping a fallback internal stream session that is no longer usable',
        { workspaceId, viewerSessionId: binding.sessionId },
      );
      void stopSessionQuietly(binding.sessionId);
    }
  }

  async function rollbackFallbackSession(workspaceId: string, sessionId: string): Promise<void> {
    if (!fallbackSessions.delete(sessionId)) return;
    if (bindings.get(workspaceId)?.sessionId === sessionId) {
      bindings.delete(workspaceId);
      deps.store.forgetDesktopSession(workspaceId);
    }
    deps.log.info(
      'psb admin: ending the fallback internal session after the stream failed to start',
      { workspaceId, viewerSessionId: sessionId },
    );
    await stopSessionQuietly(sessionId);
  }

  function cleanupFallbackSessionsAfterSubscribe(): void {
    if (fallbackSessions.size === 0) return;
    const boundSessionIds = new Set<string>();
    for (const binding of bindings.values()) boundSessionIds.add(binding.sessionId);
    const stale: Array<{ sessionId: string; record: FallbackSessionRecord }> = [];
    for (const [sessionId, record] of fallbackSessions) {
      if (boundSessionIds.has(sessionId) && clock() - record.createdAt < FALLBACK_SESSION_TTL_MS) {
        continue;
      }
      stale.push({ sessionId, record });
    }
    if (stale.length === 0) return;
    for (const entry of stale) fallbackSessions.delete(entry.sessionId);
    void (async () => {
      for (const entry of stale) {
        deps.log.info('psb admin: ending an obsolete fallback internal stream session', {
          workspaceId: entry.record.workspaceId,
          viewerSessionId: entry.sessionId,
        });
        await stopSessionQuietly(entry.sessionId);
      }
    })();
  }

  function adoptBinding(workspaceId: string, sessionId: string): ViewerBinding {
    const existing = bindings.get(workspaceId);
    const binding: ViewerBinding =
      existing && existing.sessionId === sessionId
        ? existing
        : {
            workspaceId,
            sessionId,
            status: lastStatusByWorkspace.get(workspaceId) ?? null,
            viewerActive: false,
          };
    bindings.set(workspaceId, binding);
    return binding;
  }

  async function probeBinding(sessionId: string): Promise<BindingProbe> {
    try {
      const status = await remote().getStreamStatus(sessionId);
      return { kind: 'ok', status: psbAdminStreamStatusFromPsb(status) };
    } catch (error) {
      const failure = toPsbRemoteFailure(error);
      deps.log.debug('psb admin: reading the stream status of the viewer binding failed', {
        sessionId,
        code: failure.code,
      });
      return isMissingSessionFailure(failure)
        ? { kind: 'dead', failure }
        : { kind: 'failed', failure, error };
    }
  }

  async function resolveUsableBinding(workspaceId: string): Promise<ViewerBinding | null> {
    const memory = bindings.get(workspaceId) ?? null;
    const persisted = memory ? null : persistedBindingSessionId(workspaceId);
    const sessionId = memory?.sessionId ?? persisted;
    if (!sessionId) return null;

    const probe = await probeBinding(sessionId);
    if (probe.kind === 'failed') throw probe.error;
    if (probe.kind === 'dead') {
      deps.log.info('psb admin: the viewer binding is gone; subscribing again', {
        workspaceId,
        viewerSessionId: sessionId,
        code: probe.failure.code,
      });
      forgetBinding(workspaceId);
      return null;
    }
    rememberBounded(lastStatusByWorkspace, workspaceId, probe.status);
    const binding = memory ?? adoptBinding(workspaceId, sessionId);
    binding.status = probe.status;
    return binding;
  }

  async function ensureWorkspaceAccessOrThrow(
    workspaceId: string,
  ): Promise<'ready' | 'unsupported'> {
    const port = remote();
    if (typeof port.ensureWorkspaceAccess !== 'function') {
      deps.log.info('psb admin: the remote port has no workspace access ensure; subscribing directly', {
        workspaceId,
      });
      return 'ready';
    }
    let outcome: PsbWorkspaceAccessEnsureOutcome;
    try {
      outcome = await port.ensureWorkspaceAccess(workspaceId);
    } catch (error) {
      const failure = toPsbRemoteFailure(error);
      deps.log.warn('psb admin: workspace access ensure threw', {
        workspaceId,
        code: failure.code,
      });
      throw error;
    }
    if (outcome.ok) {
      deps.log.info('psb admin: workspace access is running before subscribing', {
        workspaceId,
        startedByThisCall: outcome.startedByThisCall,
      });
      return 'ready';
    }
    if (outcome.reason === 'unsupported') {
      deps.log.info('psb admin: workspace access ensure is unavailable on this PSB; subscribing directly', {
        workspaceId,
      });
      return 'unsupported';
    }
    deps.log.info('psb admin: workspace access ensure failed; refusing to subscribe', {
      workspaceId,
      reason: outcome.reason,
      code: outcome.failure?.code ?? null,
    });
    throw new PsbClientError(
      outcome.failure ?? {
        code: 'PSB_UNKNOWN',
        messageKey: 'remoteWorkspace.error.unknown',
        message: null,
      },
      null,
    );
  }
  async function acquireBinding(workspaceId: string, mekaViewerOnly: boolean): Promise<ViewerBinding> {
    let sessionId: string;
    let viaInternalFallback = false;
    try {
      const subscription = await remote().subscribeWorkspaceStream(workspaceId);
      sessionId = subscription.sessionId;
      cleanupFallbackSessionsAfterSubscribe();
    } catch (error) {
      if (mekaViewerOnly || !isWorkspaceSubscribeUnavailable(error)) throw error;
      viaInternalFallback = true;
      const failure = toPsbRemoteFailure(error);
      deps.log.warn(
        'psb admin: workspace-level stream subscribe is unavailable; falling back to an internal agent session',
        {
          workspaceId,
          code: failure.code,
          status: error instanceof PsbClientError ? error.status : null,
        },
      );
      const created = await remote().createSession({
        workspaceId,
        agentKind: 'pi',
        title: PSB_ADMIN_INTERNAL_STREAM_SESSION_TITLE,
        purpose: 'internal',
        clientRequestId: deps.createRequestId(),
      });
      sessionId = created.session.id;
      trackFallbackSession(sessionId, workspaceId);
    }

    const binding: ViewerBinding = {
      workspaceId,
      sessionId,
      status: null,
      viewerActive: false,
      mekaWorkspaceSubscription: !viaInternalFallback,
    };
    bindings.set(workspaceId, binding);
    deps.store.rememberDesktopSession(workspaceId, binding.sessionId);
    deps.store.rememberWorkspace(workspaceId);
    deps.log.info('psb admin: bound the workspace stream viewer', {
      workspaceId,
      viewerSessionId: binding.sessionId,
      viaInternalFallback,
    });
    return binding;
  }

  async function ensureBinding(workspaceId: string, mekaViewerOnly: boolean): Promise<ViewerBinding> {
    const inFlight = ensureInFlight.get(workspaceId);
    if (inFlight) return inFlight;
    const task = (async (): Promise<ViewerBinding> => {
      const usable = await resolveUsableBinding(workspaceId);
      if (usable && (!mekaViewerOnly || usable.mekaWorkspaceSubscription === true)) return usable;
      return acquireBinding(workspaceId, mekaViewerOnly);
    })().finally(() => {
      if (ensureInFlight.get(workspaceId) === task) ensureInFlight.delete(workspaceId);
    });
    ensureInFlight.set(workspaceId, task);
    return task;
  }

  const quietStreamStops = new Set<string>();

  async function stopStreamQuietly(sessionId: string): Promise<void> {
    quietStreamStops.add(sessionId);
    try {
      await remote().stopStream(sessionId);
    } catch {
    } finally {
      quietStreamStops.delete(sessionId);
    }
  }

  async function startStreamWithRecovery(workspaceId: string, mekaViewerOnly: boolean): Promise<{
    binding: ViewerBinding;
    status: PsbSessionStreamStatus;
  }> {
    const binding = await ensureBinding(workspaceId, mekaViewerOnly);
    try {
      const status = await remote().startStream(binding.sessionId);
      binding.viewerActive = true;
      return { binding, status };
    } catch (error) {
      if (!isStaleStreamSessionFailure(error)) {
        await rollbackFallbackSession(workspaceId, binding.sessionId);
        throw error;
      }
      const failure = toPsbRemoteFailure(error);
      deps.log.warn('psb admin: the bound viewer session is no longer usable; resubscribing once', {
        workspaceId,
        viewerSessionId: binding.sessionId,
        code: failure.code,
      });
      binding.viewerActive = false;
      await stopStreamQuietly(binding.sessionId);
      forgetBinding(workspaceId);
      const rebuilt = await ensureBinding(workspaceId, mekaViewerOnly);
      try {
        const retryStatus = await remote().startStream(rebuilt.sessionId);
        rebuilt.viewerActive = true;
        return { binding: rebuilt, status: retryStatus };
      } catch (retryError) {
        await rollbackFallbackSession(workspaceId, rebuilt.sessionId);
        throw retryError;
      }
    }
  }

  function currentGeneration(workspaceId: string): number {
    return workspaceGeneration.get(workspaceId) ?? 0;
  }

  function runWorkspaceOperation<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
    const previous = workspaceOperationTail.get(workspaceId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    workspaceOperationTail.set(workspaceId, tail);
    void tail.finally(() => {
      if (workspaceOperationTail.get(workspaceId) === tail) workspaceOperationTail.delete(workspaceId);
    });
    return run;
  }

  function absorbWriteFailure(workspaceId: string, error: unknown): void {
    const failure = toPsbRemoteFailure(error);
    if (failure.code === 'NOT_FOUND' || failure.code === 'FORBIDDEN') {
      setWorkspaceState(workspaceId, {
        availability: 'missing',
        staleReason: 'workspace-missing',
        workspaceIdKnown: true,
        failure,
      });
      forgetWorkspaceLocally(workspaceId);
      deps.log.info('psb admin: the workspace is no longer visible; re-resolve before next write', {
        workspaceId,
        code: failure.code,
      });
      return;
    }
    if (failure.code === 'PSB_UNREACHABLE') {
      setWorkspaceState(workspaceId, {
        availability: 'unavailable',
        staleReason: 'list-failed',
        workspaceIdKnown: true,
        failure,
      });
    }
  }

  async function startStreamLocked(
    workspaceId: string,
    localSessionId: string | null,
    generationAtEntry: number,
    mekaViewerOnly: boolean,
  ): Promise<PsbWorkspaceAdminStreamStartResult> {
    const known = lastWorkspaceState.get(workspaceId);
    if (known && !workspaceStateIsWritable(known)) {
      if (clock() - known.checkedAt <= WORKSPACE_STATE_TRUST_MS) {
        deps.log.info('psb admin: refusing to start streaming for an unavailable workspace', {
          workspaceId,
          availability: known.availability,
          staleReason: known.staleReason,
        });
        throw staleWorkspaceActionFailure(known);
      }
      deps.log.info('psb admin: the cached workspace state is stale; re-resolving before starting', {
        workspaceId,
        availability: known.availability,
        ageMs: clock() - known.checkedAt,
      });
      const revalidated = await resolveKnownWorkspaceId(workspaceId);
      const current = lastWorkspaceState.get(workspaceId) ?? known;
      if (!revalidated.resolved || !workspaceStateIsWritable(current)) {
        throw staleWorkspaceActionFailure(current);
      }
    }

    const reusable = bindings.get(workspaceId);
    if (reusable?.viewerActive === true && (!mekaViewerOnly || reusable.mekaWorkspaceSubscription === true)) {
      deps.log.debug('psb admin: reusing the healthy viewer connection for another window', {
        workspaceId,
        viewerSessionId: reusable.sessionId,
      });
      return {
        status: reusable.status ?? lastStatusByWorkspace.get(workspaceId) ?? psbAdminStreamStatusFallback(),
        workspaceId,
        viewerSessionId: reusable.sessionId,
      };
    }

    try {
      await remote().ensureWorkspaceLocked(workspaceId, { allowAutoOccupy: false });
    } catch (error) {
      absorbWriteFailure(workspaceId, error);
      throw error;
    }

    const observed = lastWorkspaceRowById.get(workspaceId)?.row;
    if (observed) rememberSnapshotFor(observed);

    try {
      if (!mekaViewerOnly) await ensureWorkspaceAccessOrThrow(workspaceId);
    } catch (error) {
      deps.log.info('psb admin: refusing to start streaming because the workspace access is not ready', {
        workspaceId,
        code: toPsbRemoteFailure(error).code,
        status: error instanceof PsbClientError ? error.status : null,
      });
      throw error;
    }

    let started: { binding: ViewerBinding; status: PsbSessionStreamStatus };
    try {
      started = await startStreamWithRecovery(workspaceId, mekaViewerOnly);
    } catch (error) {
      deps.log.info('psb admin: starting the viewer stream failed (session-scoped failure, not workspace-missing)', {
        workspaceId,
        code: toPsbRemoteFailure(error).code,
        status: error instanceof PsbClientError ? error.status : null,
      });
      throw error;
    }

    const binding = started.binding;
    const status = psbAdminStreamStatusFromPsb(started.status);
    const generationNow = currentGeneration(workspaceId);
    if (generationNow !== generationAtEntry) {
      deps.log.info(
        'psb admin: a stop request superseded this stream start; stopping the new stream',
        { workspaceId, viewerSessionId: binding.sessionId },
      );
      await stopStreamQuietly(binding.sessionId);
      binding.viewerActive = false;
      selfStoppedGeneration.set(workspaceId, generationNow);
      binding.status = { ...status, active: false };
      rememberBounded(lastStatusByWorkspace, workspaceId, binding.status);
      await refreshContextNow({ workspaceId, localSessionId });
      return {
        status: binding.status,
        workspaceId,
        viewerSessionId: binding.sessionId,
      };
    }

    binding.status = status;
    rememberBounded(lastStatusByWorkspace, workspaceId, status);
    deps.store.rememberWorkspace(workspaceId);
    await refreshContextNow({ workspaceId, localSessionId });
    return {
      status,
      workspaceId,
      viewerSessionId: binding.sessionId,
    };
  }

  async function streamStart(
    workspaceId: string,
    input?: PsbAdminActionInput,
  ): Promise<PsbWorkspaceAdminStreamStartResult> {
    const id = normalizedId(workspaceId);
    if (!id) throw createIpcError('INVALID_PARAMS', 'workspaceId is required');
    const localSessionId = normalizedId(input?.localSessionId);
    const generationAtEntry = currentGeneration(id);
    return runWorkspaceOperation(id, () =>
      startStreamLocked(id, localSessionId, generationAtEntry, input?.mekaViewerOnly === true),
    );
  }

  async function stopStreamLocked(
    workspaceId: string,
    localSessionId: string | null,
    generation: number,
  ): Promise<void> {
    if (selfStoppedGeneration.get(workspaceId) === generation) {
      selfStoppedGeneration.delete(workspaceId);
      return;
    }
    const binding = bindings.get(workspaceId);
    if (!binding) return;
    await remote().stopStream(binding.sessionId);
    binding.viewerActive = false;
    const previous = binding.status ?? psbAdminStreamStatusFallback();
    binding.status = { ...previous, active: false };
    rememberBounded(lastStatusByWorkspace, workspaceId, binding.status);
    await refreshContextNow({ workspaceId, localSessionId });
  }

  async function streamStop(workspaceId: string, input?: PsbAdminActionInput): Promise<void> {
    const id = normalizedId(workspaceId);
    if (!id) return;
    const localSessionId = normalizedId(input?.localSessionId);
    const generation = currentGeneration(id) + 1;
    workspaceGeneration.set(id, generation);
    if (selfStoppedGeneration.get(id) !== generation) selfStoppedGeneration.delete(id);
    await runWorkspaceOperation(id, () => stopStreamLocked(id, localSessionId, generation));
  }

  async function streamInput(workspaceId: string, event: Record<string, unknown>): Promise<void> {
    const id = normalizedId(workspaceId);
    if (!id) throw createIpcError('INVALID_PARAMS', 'workspaceId is required');
    const binding = bindings.get(id);
    if (!binding) throw streamNotActiveFailure();
    await remote().sendStreamInput(binding.sessionId, event);
  }

  async function streamStatus(
    workspaceId: string,
    input?: PsbAdminActionInput,
  ): Promise<PsbWorkspaceAdminStreamStatusResult> {
    const id = normalizedId(workspaceId);
    if (!id) return { status: null, viewerSessionId: null };
    const localSessionId = normalizedId(input?.localSessionId);

    const known = lastWorkspaceState.get(id);
    if (known && !workspaceStateIsWritable(known)) {
      return { status: null, viewerSessionId: null };
    }

    let binding = bindings.get(id) ?? null;
    const persisted = binding ? null : persistedBindingSessionId(id);
    const sessionId = binding?.sessionId ?? persisted;
    if (!sessionId) return { status: null, viewerSessionId: null };

    const probe = await probeBinding(sessionId);
    if (probe.kind === 'ok') {
      rememberBounded(lastStatusByWorkspace, id, probe.status);
      if (!binding) {
        binding = adoptBinding(id, sessionId);
        scheduleContextRefresh({ workspaceId: id, localSessionId });
      }
      binding.status = probe.status;
      return { status: probe.status, viewerSessionId: binding.sessionId };
    }

    if (probe.kind === 'dead') {
      forgetBinding(id);
      scheduleContextRefresh({ workspaceId: id, localSessionId });
    }
    const viewerSessionId = probe.kind === 'dead' ? null : sessionId;
    const cached = lastStatusByWorkspace.get(id) ?? null;
    if (!cached) return { status: null, viewerSessionId };
    return {
      status: probe.failure.message ? { ...cached, lastErrorZh: probe.failure.message } : cached,
      viewerSessionId,
    };
  }

  function projectMekaOtherWorkspaces(
    current: PsbRemoteWorkspace,
    rows: readonly PsbRemoteWorkspace[],
  ): readonly MekaAdminOtherWorkspace[] | null {
    if (!current.clientId || !current.templateKey) return null;
    const seenMekaWorkspaceIds = new Set([current.id]);
    return rows.flatMap((row) => {
      if (
        seenMekaWorkspaceIds.has(row.id) ||
        row.clientId !== current.clientId ||
        row.templateKey !== current.templateKey
      ) return [];
      seenMekaWorkspaceIds.add(row.id);
      return [{
        id: row.id,
        title: row.title,
        note: row.note ?? '',
        directoryName: row.directoryName,
        clientName: row.clientName,
        clientOnline: row.clientOnline,
        state: row.state,
        usable: row.usable,
        unusableReason: row.unusableReason,
        occupancy: {
          occupied: row.occupancy.occupied,
          byMe: row.occupancy.byMe,
          personName: row.occupancy.personName,
          occupiedAt: row.occupancy.occupiedAt,
        },
      }];
    });
  }

  function buildLiveContext(input: {
    workspace: PsbRemoteWorkspace;
    source: PsbWorkspaceAdminContextSource;
    binding: ViewerBinding | null;
    desktop: PsbWorkspaceAdminStreamStatus | null;
    captureActive: boolean | null;
    mekaOverviewReadsAvailable: boolean;
    mekaOtherWorkspaces?: readonly MekaAdminOtherWorkspace[] | null;
    failureMessageZh: string | null;
  }): PsbWorkspaceAdminContext {
    const { workspace, desktop } = input;
    return {
      workspaceId: workspace.id,
      clientName: workspace.clientName,
      clientOnline: workspace.clientOnline,
      mekaClientId: workspace.clientId,
      title: workspace.title,
      note: workspace.note ?? '',
      templateTitle: workspace.templateTitle?.trim() || null,
      directoryName: workspace.directoryName ?? '',
      state: workspace.state,
      occupancy: {
        occupied: workspace.occupancy.occupied,
        byMe: workspace.occupancy.byMe,
        personName: workspace.occupancy.personName,
        ...(workspace.occupancy.byMe && workspace.occupancy.mekaCanTransfer &&
          workspace.occupancy.personId !== null && workspace.occupancy.occupiedAt !== null
          ? { mekaTransferSnapshot: {
              expectedPersonId: workspace.occupancy.personId,
              expectedOccupiedAt: workspace.occupancy.occupiedAt,
            } }
          : {}),
      },
      mekaOverview: {
        readsAvailable: input.mekaOverviewReadsAvailable,
        occupiedAt: workspace.occupancy.occupiedAt,
        sessionCount: workspace.sessionCount,
        captureActive: input.captureActive,
        otherWorkspaces: input.mekaOtherWorkspaces,
      },
      desktopSession: desktop?.desktopSession ?? null,
      reasonCode: desktop?.reasonCode ?? null,
      lastErrorZh: input.failureMessageZh ?? desktop?.lastErrorZh ?? null,
      source: input.source,
      viewerSessionId: input.binding?.sessionId ?? null,
      stale: false,
      availability: 'live',
      staleReason: null,
      snapshotSavedAt: null,
      workspaceIdKnown: true,
    };
  }

  function buildStaleContext(
    resolved: ResolvedWorkspaceStale,
    failureMessageZh: string | null,
  ): PsbWorkspaceAdminContext {
    return {
      workspaceId: resolved.workspaceId,
      clientName: resolved.clientName,
      clientOnline: false,
      title: resolved.title,
      templateTitle: resolved.templateTitle?.trim() || null,
      directoryName: resolved.directoryName ?? '',
      state: resolved.state,
      occupancy: { occupied: false, byMe: false, personName: '' },
      desktopSession: null,
      reasonCode: null,
      lastErrorZh: failureMessageZh?.trim() || resolved.failureMessageZh?.trim() || null,
      source: resolved.source,
      viewerSessionId: null,
      stale: true,
      availability: resolved.availability,
      staleReason: resolved.staleReason,
      snapshotSavedAt: resolved.snapshotSavedAt,
      workspaceIdKnown: resolved.workspaceIdKnown,
    };
  }

  async function readMekaOverviewForContext(
    localSessionId: string | null,
    request: MekaWorkspaceAdminContextRequest,
  ): Promise<PsbWorkspaceAdminContextResult> {
    const empty = { context: null };
    const port = remote();
    const key = bucketKeyFor(localSessionId);
    const workspaceId = contextBuckets.get(key)?.lastWorkspaceId;
    if (!workspaceId) return empty;
    const isCurrent = () => {
      const known = lastWorkspaceState.get(workspaceId);
      return port === remote() &&
        contextBuckets.get(key)?.lastWorkspaceId === workspaceId &&
        !!known && workspaceStateIsWritable(known) &&
        lastWorkspaceRowById.get(workspaceId)?.inferred === false;
    };
    if (!isCurrent()) return empty;
    if (request.mekaReadOtherWorkspaces) {
      const workspace = lastWorkspaceRowById.get(workspaceId)?.row;
      if (!workspace?.clientId || !workspace.templateKey) {
        return { context: null, mekaOtherWorkspaces: { workspaceId, workspaces: null } };
      }
      const scopeKey = JSON.stringify([workspace.clientId, workspace.templateKey]);
      let pending = mekaWorkspaceListsInFlight.get(scopeKey);
      if (!pending) {
        pending = port.listWorkspaces({ clientId: workspace.clientId });
        mekaWorkspaceListsInFlight.set(scopeKey, pending);
      }
      let workspaces: readonly MekaAdminOtherWorkspace[] | null = null;
      try {
        workspaces = projectMekaOtherWorkspaces(workspace, await pending);
      } catch (error) {
        deps.log.debug('psb admin: listing sibling workspaces failed', {
          code: toPsbRemoteFailure(error).code,
        });
      } finally {
        if (mekaWorkspaceListsInFlight.get(scopeKey) === pending) {
          mekaWorkspaceListsInFlight.delete(scopeKey);
        }
      }
      const current = lastWorkspaceRowById.get(workspaceId)?.row;
      return isCurrent() && current?.clientId === workspace.clientId && current.templateKey === workspace.templateKey
        ? { context: null, mekaOtherWorkspaces: { workspaceId, workspaces } }
        : empty;
    }
    if (!port.readMekaWorkspaceViewerCount) return empty;
    const subscribers = await port.readMekaWorkspaceViewerCount(workspaceId).catch(() => null);
    return isCurrent()
      ? { context: null, mekaViewerCount: { workspaceId, subscribers } }
      : empty;
  }

  async function context(input: MekaWorkspaceAdminContextRequest): Promise<PsbWorkspaceAdminContextResult> {
    const localSessionId = normalizedId(input.localSessionId);
    if (input.mekaReadViewerCount || input.mekaReadOtherWorkspaces) {
      return readMekaOverviewForContext(localSessionId, input);
    }
    const resolved = await resolveWorkspace(localSessionId);
    if (!resolved) {
      emitIfChanged(null, localSessionId, null);
      return { context: null };
    }

    if (resolved.kind === 'stale') {
      const built = buildStaleContext(resolved, resolved.failureMessageZh);
      emitIfChanged(
        built,
        localSessionId,
        resolved.workspaceIdKnown ? resolved.workspaceId : null,
      );
      return { context: built };
    }

    const workspaceId = resolved.workspace.id;
    let binding = bindings.get(workspaceId) ?? null;
    const persisted = binding ? null : persistedBindingSessionId(workspaceId);
    const sessionId = binding?.sessionId ?? persisted;
    let desktop = lastStatusByWorkspace.get(workspaceId) ?? binding?.status ?? null;
    let mekaCaptureActive: boolean | null = null;
    let failureMessageZh = resolved.failureMessageZh;

    if (sessionId) {
      const probe = await probeBinding(sessionId);
      if (probe.kind === 'ok') {
        desktop = probe.status;
        mekaCaptureActive = probe.status.active;
        failureMessageZh = null;
        if (!binding) binding = adoptBinding(workspaceId, sessionId);
        binding.status = probe.status;
        rememberBounded(lastStatusByWorkspace, workspaceId, probe.status);
      } else {
        const detail = probe.failure.message?.trim();
        if (detail) failureMessageZh = detail;
        if (probe.kind === 'dead') {
          forgetBinding(workspaceId);
          binding = null;
        }
      }
    }

    if (!resolved.inferred) deps.store.rememberWorkspace(workspaceId);

    const built = buildLiveContext({
      workspace: resolved.workspace,
      source: resolved.source,
      binding,
      desktop,
      captureActive: mekaCaptureActive,
      mekaOverviewReadsAvailable: !resolved.inferred,
      mekaOtherWorkspaces: !resolved.inferred && resolved.mekaWorkspaceRows
        ? projectMekaOtherWorkspaces(resolved.workspace, resolved.mekaWorkspaceRows)
        : undefined,
      failureMessageZh,
    });
    emitIfChanged(built, localSessionId, workspaceId);
    return { context: built };
  }

  function bindingForSession(sessionId: string): ViewerBinding | null {
    for (const binding of bindings.values()) {
      if (binding.sessionId === sessionId) return binding;
    }
    return null;
  }

  function handleStreamEvent(event: PsbStreamEvent): void {
    const binding = bindingForSession(event.sessionId);
    if (!binding) return;
    const internallyStopped = event.type === 'closed' && quietStreamStops.has(event.sessionId);
    if (!internallyStopped) deps.emitStreamEvent(event);
    const workspaceId = binding.workspaceId;

    if (event.type === 'status') {
      const next = psbAdminStreamStatusFromPsb(event.status);
      binding.status = next;
      rememberBounded(lastStatusByWorkspace, workspaceId, next);
      scheduleContextRefresh({ workspaceId });
      return;
    }

    if (event.type === 'closed') {
      binding.viewerActive = false;
      const previous = binding.status ?? psbAdminStreamStatusFallback();
      binding.status = {
        ...previous,
        active: false,
        desktopSession: event.detail?.desktopSession ?? previous.desktopSession,
        reasonCode: event.detail?.reasonCode ?? previous.reasonCode,
        lastErrorZh: event.detail?.messageZh ?? previous.lastErrorZh,
      };
      rememberBounded(lastStatusByWorkspace, workspaceId, binding.status);
      if (event.reason === 'session-ended' || event.reason === 'session-not-found') {
        forgetBinding(workspaceId);
      }
      scheduleContextRefresh({ workspaceId });
      return;
    }

    if (event.type === 'error') {
      binding.viewerActive = false;
      const previous = binding.status ?? psbAdminStreamStatusFallback();
      binding.status = {
        ...previous,
        lastErrorZh: event.failure.message ?? previous.lastErrorZh,
      };
      rememberBounded(lastStatusByWorkspace, workspaceId, binding.status);
    }
  }

  async function refreshContextNow(target: AdminRefreshTarget = {}): Promise<void> {
    for (const bucket of collectRefreshBuckets(target)) {
      try {
        await context({ localSessionId: bucket.localSessionId });
      } catch (error) {
        deps.log.debug('psb admin: refreshing the page context failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  function scheduleContextRefresh(target: AdminRefreshTarget): void {
    for (const bucket of collectRefreshBuckets(target)) {
      refreshPending.set(bucket.key, bucket.localSessionId);
    }
    if (refreshPending.size === 0 || refreshInFlight) return;
    refreshInFlight = (async () => {
      try {
        while (refreshPending.size > 0) {
          const batch = [...refreshPending];
          refreshPending.clear();
          for (const [, localSessionId] of batch) {
            try {
              await context({ localSessionId });
            } catch (error) {
              deps.log.debug('psb admin: refreshing the page context failed', {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      } finally {
        refreshInFlight = null;
      }
    })();
  }

  return {
    context,
    streamStart,
    streamStop,
    streamStatus,
    streamInput,
    dispose() {
      resetState();
      currentRemote = null;
    },
  };
}
