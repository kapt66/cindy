import { SHARED_TASK_CAPABILITY } from '@cindy/device-link';
import type { PeerLinks } from '@cindy/agent-net';
import type { DelegationRequest } from '@cindy/agent-net-protocol';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import {
  closeSharedTasksInJournalForSession,
  createSharedTaskJournal,
  prepareSharedTasksForSession,
  rollbackPreparedSharedTasks,
  finalizePreparedSharedTasks,
  type PreparedSharedTaskClosure,
} from '../localDb/sharedTasks.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAuthState, getCurrentUserId, getDeviceId, getActiveAuthRealm } from '../authManager.js';
import { createLogger } from '../logger.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { captureSharedTaskBoundaryClose, forgetSharedTaskList, sharedTaskApi } from './sharedTaskApi.js';
import { SharedTaskHost, type SharedTaskCreationState } from './sharedTaskHost.js';
import { setSharedTaskDispatchHost } from './sharedTaskDispatch.js';

const log = createLogger('shared-task');
const LOCAL_JOURNAL_REFRESH_MS = 5_000;
const SERVER_AUTHORITY_REFRESH_MS = 30_000;
interface Binding {
  host: SharedTaskHost;
  stop(): Promise<void>;
  dbEpoch: number;
  database: object;
  creationState: SharedTaskCreationState;
  ownerAccountId: string;
  region: ReturnType<typeof getActiveAuthRealm>;
  current(): boolean;
  rebindIfStable(): void;
  waitForLocalRestore(): Promise<void>;
  relayOnline(): void;
}
let binding: Binding | null = null;
let generation = 0;

export function startSharedTaskRuntime(options: {
  client: PeerLinks;
  revoke(sharedTaskId: string, memberId?: string): void;
  changed(sharedTaskId: string): void;
}): void {
  const previous = binding;
  void previous?.stop().catch((error) => log.warn('sharedTask runtime disposal failed', error));
  const db = getCurrentDbClientSnapshot();
  const ownerAccountId = getCurrentUserId();
  if (!db || !ownerAccountId) return;
  const epoch = ++generation;
  const scope = activeOwnerScopeKey();
  const region = getActiveAuthRealm();
  const creationState = previous?.database === db.client && previous.dbEpoch === db.clientEpoch &&
    previous.ownerAccountId === ownerAccountId && previous.region === region
    ? previous.creationState : { pending: new Map(), identities: new Map() };
  let stopped = false;
  let preservePeerLinks = false;
  const current = () => !stopped && generation === epoch && getAuthState().isAuthenticated &&
    getCurrentUserId() === ownerAccountId &&
    !isAppSessionBoundaryPending() && activeOwnerScopeKey() === scope && getActiveAuthRealm() === region &&
    getCurrentDbClientSnapshot()?.clientEpoch === db.clientEpoch;
  const host = new SharedTaskHost({
    api: sharedTaskApi, journal: createSharedTaskJournal(db.client),
    ownerAccountId, hostDeviceId: getDeviceId(), creationState, isCurrent: current,
    async readSession(sessionId) {
      const rows = await db.client.query<{ id: string; title: string; status: string; source: string | null }>(
        'SELECT id, title, status, source FROM sessions WHERE id = ? LIMIT 1', [sessionId]);
      return rows[0] ?? null;
    },
    revoke: (sharedTaskId, memberId) => {
      if (!preservePeerLinks) options.revoke(sharedTaskId, memberId);
    },
    changed: options.changed,
  });
  let refreshing = false;
  let relayRefreshPending = false;
  let localRestored = false;
  let initialLocalRestore: Promise<void> | undefined;
  const waitForLocalRestore = () => localRestored ? Promise.resolve() : (initialLocalRestore ??= host.restore(false)
    .then(() => { localRestored = true; })
    .finally(() => { initialLocalRestore = undefined; }));
  const rebindIfStable = () => {
    if (stopped || generation !== epoch || binding?.host !== host || current() ||
        isAppSessionBoundaryPending() || !getAuthState().isAuthenticated ||
        getCurrentUserId() !== ownerAccountId || getActiveAuthRealm() !== region) return;
    const active = getActiveAppSession();
    const latestDb = getCurrentDbClientSnapshot();
    if (active.mode !== 'cloud' || active.dataOwnerId !== ownerAccountId ||
        latestDb?.client !== db.client || latestDb.clientEpoch !== db.clientEpoch ||
        activeOwnerScopeKey() === scope) return;
    preservePeerLinks = true;
    startSharedTaskRuntime(options);
  };
  let syncRequested = true;
  let seenConnection: ReturnType<PeerLinks['crossAccountConnection']> | undefined;
  let seenConnectionEpoch: number | undefined;
  let lastServerReadAt: number | undefined;
  const serverReadDue = () => {
    if (lastServerReadAt === undefined) return true;
    const elapsed = Date.now() - lastServerReadAt;
    return elapsed < 0 || elapsed >= SERVER_AUTHORITY_REFRESH_MS;
  };
  const refresh = async () => {
    if (!current()) { rebindIfStable(); return; }
    if (refreshing) return;
    refreshing = true;
    relayRefreshPending = false;
    let allowNetwork = false;
    try {
      const hadLocalRestore = localRestored;
      if (!hadLocalRestore) await waitForLocalRestore();
      if (!current()) return;
      relayRefreshPending = false;
      const connection = options.client.crossAccountConnection();
      const online = connection.hasServerCapability(SHARED_TASK_CAPABILITY) && connection.getStatus() === 'online';
      const connectionEpoch = connection.getConnectionEpoch();
      if (online && (connection !== seenConnection || connectionEpoch !== seenConnectionEpoch)) {
        seenConnection = connection;
        seenConnectionEpoch = connectionEpoch;
        syncRequested = true;
        lastServerReadAt = undefined;
        forgetSharedTaskList();
      }
      allowNetwork = online && serverReadDue() && (syncRequested || host.needsAuthorityRefresh());
      if (allowNetwork || hadLocalRestore) await host.restore(allowNetwork);
      if (allowNetwork) syncRequested = false;
    }
    catch { if (current()) log.debug('sharedTask authority refresh unavailable; retrying later'); }
    finally {
      if (allowNetwork) lastServerReadAt = Date.now();
      refreshing = false;
      if (relayRefreshPending && current()) void refresh();
    }
  };
  const timer = setInterval(() => { void refresh(); }, LOCAL_JOURNAL_REFRESH_MS);
  timer.unref?.();
  binding = { host, dbEpoch: db.clientEpoch, database: db.client, creationState, ownerAccountId, region, current, rebindIfStable,
    waitForLocalRestore, relayOnline() {
      relayRefreshPending = true;
      void refresh();
    }, stop() {
    stopped = true;
    clearInterval(timer);
    if (binding?.host === host) setSharedTaskDispatchHost(null);
    return host.dispose();
  } };
  setSharedTaskDispatchHost(host);
  void refresh();
}

export function stopSharedTaskRuntime(): Promise<void> {
  return binding?.stop() ?? Promise.resolve();
}

export function tryGetSharedTaskHost(): SharedTaskHost | null {
  binding?.rebindIfStable();
  return binding?.current() ? binding.host : null;
}

export function notifySharedTaskRelayOnline(): void {
  binding?.relayOnline();
}

export async function authorizeSharedTaskTransportRequest(request: DelegationRequest): Promise<boolean> {
  if (request.kind !== 'shared-task') return false;
  const host = tryGetSharedTaskHost();
  if (!host || !binding) return false;
  try { await binding.waitForLocalRestore(); }
  catch { return false; }
  if (tryGetSharedTaskHost() !== host || !host.detail(request.resourceId)) return false;
  await host.refresh(request.resourceId);
  if (tryGetSharedTaskHost() !== host) return false;
  const detail = host.detail(request.resourceId), member = detail?.guests.find(g => g.memberId === request.scope.memberId);
  return !!detail && detail.hostDeviceId === request.hostDeviceId && member?.accountId === request.scope.guestSubject
    && member.version === request.scope.memberVersion && member.deviceIds.includes(request.guestDeviceId)
    && host.authorize(request.resourceId, { accountId: member.accountId, deviceId: request.guestDeviceId }, detail.sessionId, 'history.read').allowed;
}

export function requireSharedTaskHost(): SharedTaskHost {
  const host = tryGetSharedTaskHost();
  if (!host) throwIpcError('PRECONDITION_FAILED', 'SharedTask host is unavailable');
  return host;
}

export async function closeSharedTasksBeforeLogout(): Promise<void> {
  const outgoing = binding;
  if (!outgoing || outgoing.dbEpoch !== getCurrentDbClientSnapshot()?.clientEpoch) return;
  const close = captureSharedTaskBoundaryClose(outgoing.ownerAccountId, outgoing.region);
  const ids = await outgoing.host.closeLocallyForBoundary();
  await outgoing.stop();
  if (close) {
    const results = await Promise.allSettled(ids.map((id) => close(id)));
    if (results.some((result) => result.status === 'rejected')) {
      log.debug('sharedTask boundary closure pending; retained journal for retry');
    }
  }
}

export async function closeSharedTaskForTask(sessionId: string, database: unknown): Promise<void> {
  const db = getCurrentDbClientSnapshot();
  if (!db || db.client !== database) return;
  const outgoing = binding?.database === db.client && binding.dbEpoch === db.clientEpoch ? binding : null;
  const ownerAccountId = getCurrentUserId();
  const close = ownerAccountId ? captureSharedTaskBoundaryClose(ownerAccountId, getActiveAuthRealm()) : null;
  const localIds = outgoing ? await outgoing.host.closeLocallyForBoundary(sessionId) : [];
  const ids = new Set([...localIds, ...await closeSharedTasksInJournalForSession(db.client, sessionId)]);
  if (close) await Promise.allSettled([...ids].map((id) => close(id)));
}

export async function prepareSharedTaskClosureForTask(
  sessionId: string,
  database: unknown,
): Promise<PreparedSharedTaskClosure | null> {
  const db = getCurrentDbClientSnapshot();
  if (!db || db.client !== database) return null;
  return prepareSharedTasksForSession(db.client, sessionId);
}

export async function rollbackPreparedSharedTaskClosure(
  database: unknown,
  prepared: PreparedSharedTaskClosure | null,
): Promise<void> {
  if (!prepared) return;
  if (!database || typeof (database as { exec?: unknown }).exec !== 'function') return;
  await rollbackPreparedSharedTasks(database as Parameters<typeof rollbackPreparedSharedTasks>[0], prepared);
}

export async function finalizePreparedSharedTaskClosure(
  database: unknown,
  prepared: PreparedSharedTaskClosure | null,
): Promise<void> {
  if (!prepared || !database || typeof (database as { exec?: unknown }).exec !== 'function') return;
  await finalizePreparedSharedTasks(database as Parameters<typeof finalizePreparedSharedTasks>[0], prepared);
}
