import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { isIpcError } from '../../shared/ipc-errors.js';
import { MEKA_COLLAB_IPC, type CollabAccessMode, type MekaCollabInvoke, type MekaCollabIpcInvite,
  type MekaCollabIpcPerson, type MekaCollabIpcSession, type MekaCollabRespondResult, type MekaCollabSessionUpdatedEvent } from '../../shared/mekaCollabIpc.js';
import { isTrustedCindyRendererWindow, isTrustedTopLevelCindyRendererEvent } from '../security/trustedAppRenderer.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { readMekaPsbModelScope, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import {
  createCollabInviteSync, createMekaPsbCollabClient, MekaPsbCollabError,
  type MekaCollabInvite, type MekaCollabInviteMetadata, type MekaCollabLink, type MekaCollabPerson, type MekaPsbCollabClient,
} from './mekaPsbCollabClient.js';

interface LocalSessionInfo {
  psbSessionId: string;
  isLocalNative: boolean;
  isRemoteSharedTask?: boolean;
  sharedTaskId?: string;
  sharedTaskHostDeviceId?: string;
  title?: string;
}
export interface MekaPsbSharedTaskBridge {
  prepareInvitations(sessionId: string, personIds: readonly number[], assertCurrent: () => void): Promise<{ sharedTaskId: string; invitations: Record<string, string> }>;
  ensureSharedTaskOpen(sessionId: string, assertCurrent: () => void): Promise<string>;
  joinInvitation(invitation: string, assertCurrent: () => void): Promise<{ sharedTaskId: string; memberId: string; hostDeviceId?: string } | { selfOwner: true }>;
  removeMember(sharedTaskId: string, memberId: string, assertCurrent: () => void): Promise<void>;
  leaveSharedTask(sharedTaskId: string, assertCurrent: () => void): Promise<void>;
  resolveJoinedSharedTask(localSessionId: string, assertCurrent: () => void): Promise<{ sharedTaskId: string; sessionId: string; hostDeviceId: string; title: string } | null>;
  findJoinedSharedTaskSessionIds(psbSessionId: string, assertCurrent: () => void): Promise<readonly string[]>;
  readRemoteDiscussionState(sharedTaskId: string, hostDeviceId: string, sessionId: string, assertCurrent: () => void): Promise<{ mode: 'agent' | 'group'; executorRoleName: string }>;
}
export interface MekaPsbCollabIpcPorts extends MekaPsbModelAccessDeps {
  sharedTaskBridge?: MekaPsbSharedTaskBridge;
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>;
  getMainWindow(): BrowserWindow | null;
  subscribeScopeChange(listener: () => void): () => void;
  resolveLocalSessionInfo(localSessionId: string, assertCurrent: () => void): Promise<LocalSessionInfo>;
  findLocalSessionIds?(psbSessionId: string, assertCurrent: () => void): Promise<readonly string[]>;
  syncLocalAccessMode(sessionId: string, mode: CollabAccessMode, assertCurrent: () => void): Promise<void>;
  /** Read the discussion state from the session's execution host. */
  readDiscussionState(sessionId: string, assertCurrent: () => void): Promise<{ mode: 'agent' | 'group'; executorRoleName: string }>;
}

const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const personId = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(z.number().safe());
const personIds = z.array(personId).min(1).max(256);
const accessMode = z.enum(['off', 'exclusive', 'free']);
const enableOptions = z.object({ enableAccessMode: z.enum(['exclusive', 'free']).optional() }).strict();
const meta = enableOptions.extend({ sessionTitle: z.string().trim().min(1).max(512).optional(),
  jiraKey: z.string().trim().min(1).max(512).optional() }).strict();
const pairingToken = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/);
const bridgeErrorCodes = ['DEVICE_LINK_NOT_CONNECTED', 'DEVICE_LINK_DEVICE_OFFLINE', 'UNSUPPORTED_CAPABILITY', 'SHARED_TASK_GUEST_LIMIT',
  'SHARED_TASK_HOST_LIMIT', 'SHARED_TASK_JOIN_LIMIT', 'NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_PARAMS'] as const;
function bridgeErrorCode(error: unknown) {
  return bridgeErrorCodes.find(code =>
    (isIpcError(error) && error.code === code) || (error instanceof Error && error.message.startsWith(`[${code}]`)));
}

interface JoinTicket {
  invitation: string;
  sharedTaskId?: string;
  expiresAt: number;
}
const joinTicketLifetime = 5 * 60_000;

interface BoundSession extends LocalSessionInfo {
  client: MekaPsbCollabClient;
  assertBindingCurrent(): Promise<void>;
}

function isUninitialized(error: unknown): boolean {
  return error instanceof MekaPsbCollabError
    && (error.code === 'PSB_COLLAB_UNINITIALIZED' || error.code === 'PSB_COLLAB_NOT_FOUND');
}

function person(row: MekaCollabPerson): MekaCollabIpcPerson {
  const { id, name, email, disciplines, avatarUrl } = row;
  return { id: String(id), name, email, ...(disciplines ? { disciplines } : {}),
    ...(avatarUrl?.startsWith('https://') ? { avatarUrl } : {}) };
}

export function registerMekaPsbCollabIpc(ports: MekaPsbCollabIpcPorts): () => void {
  let disposed = false;
  let binding: ReturnType<typeof bind> | undefined;
  function bind(key: string) {
    const client = createMekaPsbCollabClient(ports, key);
    const links = new Map<string, MekaCollabLink>();
    const writes = new Map<string, Promise<unknown>>();
    const modeEpochs = new Map<string, object>();
    const registrations = new Map<string, Promise<void>>();
    const tickets = new Map<string, JoinTicket & { timer: ReturnType<typeof setTimeout> }>();
    function eraseTicket(sessionId: string) {
      const ticket = tickets.get(sessionId);
      if (!ticket) return;
      clearTimeout(ticket.timer);
      tickets.delete(sessionId);
    }
    function storeTicket(sessionId: string, ticket: JoinTicket) {
      eraseTicket(sessionId);
      const timer = setTimeout(() => eraseTicket(sessionId), Math.max(0, ticket.expiresAt - Date.now()));
      timer.unref?.();
      tickets.set(sessionId, { ...ticket, timer });
    }
    function readTicket(sessionId: string) {
      const ticket = tickets.get(sessionId);
      if (ticket && ticket.expiresAt <= Date.now()) { eraseTicket(sessionId); return undefined; }
      return ticket;
    }
    function clearTickets() { for (const sessionId of tickets.keys()) eraseTicket(sessionId); }
    let directory: { expiry: number; pending: Promise<MekaCollabPerson[]> } | undefined;
    function listPeople() {
      if (directory && directory.expiry > Date.now()) return directory.pending;
      const pending = client.listPeople().catch(error => {
        if (directory?.pending === pending) directory = undefined;
        throw error;
      });
      directory = { expiry: Date.now() + 60_000, pending };
      return pending;
    }
    async function presentInvites(rows: readonly MekaCollabInvite[]): Promise<MekaCollabIpcInvite[]> {
      const people = rows.some(row => !row.inviterName) ? await listPeople().catch(() => []) : [];
      const names = new Map(people.map(row => [row.id, row.name]));
      return rows.map(row => ({ id: row.id, inviterName: row.inviterName ?? names.get(row.inviterId) ?? String(row.inviterId),
        sessionTitle: row.sessionTitle ?? row.sessionId, ...(row.jiraKey ? { jiraKey: row.jiraKey } : {}) }));
    }
    async function serialize<T>(psbSessionId: string, run: () => Promise<T>): Promise<T> {
      const previous = writes.get(psbSessionId);
      const pending = previous ? previous.then(run, run) : run();
      writes.set(psbSessionId, pending);
      try { return await pending; }
      finally { if (writes.get(psbSessionId) === pending) writes.delete(psbSessionId); }
    }
    async function writeWithRegistration<T>(session: BoundSession, details: MekaCollabInviteMetadata, write: () => Promise<T>) {
      const { client, psbSessionId, isLocalNative, assertBindingCurrent } = session;
      try {
        return await write();
      } catch (error) {
        if (!isLocalNative || !isUninitialized(error)) throw error;
        // Legacy 404s may also identify an unknown invitee. Check the session in that case.
        if (error instanceof MekaPsbCollabError && error.code === 'PSB_COLLAB_NOT_FOUND') {
          const existing = await client.getSessionCollab(psbSessionId).catch(readError => {
            if (isUninitialized(readError)) return null;
            throw readError;
          });
          if (existing) throw error;
        }
      }
      await assertBindingCurrent();
      let pending = registrations.get(psbSessionId);
      if (!pending) {
        pending = client.registerLocalSession(psbSessionId, details)
          .finally(() => registrations.delete(psbSessionId));
        registrations.set(psbSessionId, pending);
      }
      await pending;
      await assertBindingCurrent();
      return write();
    }
    return { key, client, links, modeEpochs, serialize, listPeople, presentInvites, writeWithRegistration,
      eraseTicket, storeTicket, readTicket, clearTickets, stop: () => {} };
  }

  function publishSession(scope: NonNullable<typeof binding>, update: MekaCollabSessionUpdatedEvent) {
    if (disposed || binding !== scope || !scope.client.isCurrent()) return;
    const main = ports.getMainWindow();
    if (!main || !isTrustedCindyRendererWindow(main)) return;
    const { dataOwnerId, ownerGeneration } = ports.getAuthState();
    main.webContents.mainFrame.send(MEKA_COLLAB_IPC.sessionUpdated, { ...update, dataOwnerId, ownerGeneration });
  }

  function syncScope() {
    const scope = readMekaPsbModelScope(ports);
    const key = !disposed && 'key' in scope ? scope.key : undefined;
    if (binding?.key === key) return;
    binding?.stop();
    binding?.clearTickets();
    binding = undefined;
    if (!key || !('key' in scope)) return;
    const next = bind(key);
    const { dataOwnerId, ownerGeneration } = scope.auth;
    binding = next;
    // Enrich within the reconciled read so a late directory lookup cannot publish an earlier inbox snapshot.
    let presented: MekaCollabIpcInvite[] = [];
    next.stop = createCollabInviteSync({
      isCurrent: () => !disposed && binding === next && next.client.isCurrent(),
      streamInviteChanges: next.client.streamInviteChanges,
      listPendingInvites: async signal => {
        const rows = await next.client.listPendingInvites(signal);
        if (!signal?.aborted) presented = await next.presentInvites(rows);
        return rows;
      },
    }, () => {
      const main = ports.getMainWindow();
      if (binding === next && next.client.isCurrent() && main && isTrustedCindyRendererWindow(main)) {
        main.webContents.mainFrame.send(MEKA_COLLAB_IPC.pendingInvitesUpdated, { dataOwnerId, ownerGeneration, invites: presented });
      }
    }, update => {
      const current = () => !disposed && binding === next && next.client.isCurrent();
      const assertCurrent = () => { if (!current()) throw new Error('PSB_COLLAB_SCOPE_CHANGED'); };
      const psbId = update.sessionId;
      void next.serialize(psbId, async () => {
        assertCurrent();
        const [localIds, joinedIds] = await Promise.all([
          ports.findLocalSessionIds?.(psbId, assertCurrent) ?? [psbId],
          ports.sharedTaskBridge?.findJoinedSharedTaskSessionIds(psbId, assertCurrent) ?? [],
        ]);
        assertCurrent();
        if (update.accessMode !== undefined) {
          next.modeEpochs.set(psbId, {});
          if (update.accessMode === 'off') {
            next.links.delete(psbId);
            next.eraseTicket(psbId);
          }
        }
        await Promise.all([...new Set([...localIds, ...joinedIds])].map(async localId => {
          const info = await resolveLocalSessionInfo(localId, assertCurrent).catch(error => {
            if (isIpcError(error) && error.code === 'NOT_FOUND') return null;
            throw error;
          });
          if (info?.psbSessionId !== psbId) return;
          if (update.accessMode !== undefined && !info.isRemoteSharedTask) await ports.syncLocalAccessMode(localId, update.accessMode, assertCurrent);
          assertCurrent();
          publishSession(next, { ...update, sessionId: localId });
        }));
      }).catch(() => { /* Reconciliation reads refresh the local mirror. */ });
    });
  }

  type Operation = Exclude<keyof typeof MEKA_COLLAB_IPC, 'pendingInvitesUpdated' | 'sessionUpdated'>;
  type RequestScope = NonNullable<typeof binding> & {
    bindSession(localId: string): Promise<BoundSession>;
    publishSession(update: MekaCollabSessionUpdatedEvent): void;
  };
  const registered: string[] = [];
  function trusted(event: IpcMainInvokeEvent) {
    const main = ports.getMainWindow();
    return !!main && !main.isDestroyed() && event.sender === main.webContents && isTrustedTopLevelCindyRendererEvent(event);
  }
  function register<K extends Operation, A extends unknown[]>(operation: K, schema: z.ZodType<A>,
    run: (scope: RequestScope, assertCurrent: () => void, ...args: A) => ReturnType<MekaCollabInvoke[K]>) {
    const channel = MEKA_COLLAB_IPC[operation];
    ports.ipc.handle(channel, async (event, ownerGeneration: unknown, ...raw: unknown[]) => {
      if (!trusted(event)) throwIpcError('PERMISSION_DENIED', 'PSB_COLLAB_MAIN_WINDOW_REQUIRED');
      const owner = ports.getAuthState();
      if (!Number.isSafeInteger(ownerGeneration) || ownerGeneration !== owner.ownerGeneration) {
        throwIpcError('PERMISSION_DENIED', 'PSB_COLLAB_SCOPE_CHANGED');
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throwIpcError('INVALID_PARAMS', 'PSB_COLLAB_INVALID_PARAMS');
      syncScope();
      const scope = binding;
      const frame = event.senderFrame;
      const assertCurrent = () => {
        if (disposed || !scope || binding !== scope || !scope.client.isCurrent() ||
            ports.getAuthState().ownerGeneration !== ownerGeneration || !trusted(event) || event.senderFrame !== frame) {
          throwIpcError('PERMISSION_DENIED', 'PSB_COLLAB_SCOPE_CHANGED');
        }
      };
      assertCurrent();
      try {
        const makeClient = (assertBindingCurrent?: () => Promise<void>) => createMekaPsbCollabClient({
          ...ports,
          fetch: async (url, init) => {
            if (assertBindingCurrent) await assertBindingCurrent();
            assertCurrent();
            return ports.fetch(url, init);
          },
        }, scope!.key);
        const result = await run({
          ...scope!,
          client: makeClient(),
          publishSession: update => publishSession(scope!, update),
          async bindSession(localId) {
            const info = await resolveLocalSessionInfo(localId, assertCurrent);
            const assertBindingCurrent = async () => {
              const current = await resolveLocalSessionInfo(localId, assertCurrent).catch(error => {
                if (isIpcError(error) && error.code === 'NOT_FOUND') return null;
                throw error;
              });
              if (!current || current.psbSessionId !== info.psbSessionId || current.isLocalNative !== info.isLocalNative ||
                  current.isRemoteSharedTask !== info.isRemoteSharedTask || current.sharedTaskId !== info.sharedTaskId ||
                  current.sharedTaskHostDeviceId !== info.sharedTaskHostDeviceId) {
                throw new MekaPsbCollabError('PSB_COLLAB_BINDING_CHANGED');
              }
            };
            return { ...info, client: makeClient(assertBindingCurrent), assertBindingCurrent };
          },
        }, assertCurrent, ...parsed.data);
        assertCurrent();
        return result;
      } catch (error) {
        assertCurrent();
        if (error instanceof MekaPsbCollabError) {
          const code = error.code === 'PSB_COLLAB_FORBIDDEN' || error.code === 'PSB_COLLAB_UNAUTHORIZED' ? 'PERMISSION_DENIED'
            : isUninitialized(error) ? 'NOT_FOUND' : 'PRECONDITION_FAILED';
          throwIpcError(code, error.code === 'PSB_COLLAB_UNINITIALIZED' ? 'PSB_COLLAB_NOT_FOUND' : error.code);
        }
        if (isIpcError(error) && error.code === 'NOT_FOUND') throwIpcError('NOT_FOUND', 'PSB_COLLAB_NOT_FOUND');
        const sharedTaskCode = bridgeErrorCode(error);
        if (sharedTaskCode) throwIpcError(sharedTaskCode, 'PSB_COLLAB_SHARED_TASK_OPERATION_FAILED');
        throwIpcError('PRECONDITION_FAILED', 'PSB_COLLAB_UNAVAILABLE');
      }
    });
    registered.push(channel);
  }

  async function resolveLocalSessionInfo(localId: string, assertCurrent: () => void) {
    assertCurrent();
    const info: LocalSessionInfo = await ports.resolveLocalSessionInfo(localId, assertCurrent).catch(async error => {
      if (!isIpcError(error) || error.code !== 'NOT_FOUND') throw error;
      assertCurrent();
      const joined = await ports.sharedTaskBridge?.resolveJoinedSharedTask(localId, assertCurrent);
      if (!joined) throw error;
      return { psbSessionId: joined.sessionId, title: joined.title, isLocalNative: false, isRemoteSharedTask: true,
        sharedTaskId: joined.sharedTaskId, sharedTaskHostDeviceId: joined.hostDeviceId };
    });
    assertCurrent();
    return info;
  }

  async function applyAccessMode(scope: RequestScope, session: BoundSession, localId: string, mode: CollabAccessMode,
    assertCurrent: () => void, enablingInvite?: MekaCollabInviteMetadata) {
    const { client, psbSessionId: psbId, title, isLocalNative, assertBindingCurrent } = session;
    const state = await client.getSessionCollab(psbId).catch(error => {
      if (isLocalNative && isUninitialized(error)) return null;
      throw error;
    });
    if (enablingInvite && (state?.accessMode === 'free' || state?.accessMode === 'exclusive')) {
      await assertBindingCurrent();
      if (!session.isRemoteSharedTask) await ports.syncLocalAccessMode(localId, state.accessMode, assertCurrent);
      await assertBindingCurrent();
      return;
    }
    if (!state && mode !== 'off') {
      await client.registerLocalSession(psbId, { sessionTitle: title, ...enablingInvite, accessMode: mode });
    } else if (state) {
      await client.setAccessMode(psbId, mode);
    }
    await assertBindingCurrent();
    scope.modeEpochs.set(psbId, {});
    if (mode === 'off') {
      scope.links.delete(psbId);
      scope.eraseTicket(psbId);
    }
    if (!session.isRemoteSharedTask) await ports.syncLocalAccessMode(localId, mode, assertCurrent);
    await assertBindingCurrent();
    scope.publishSession({ sessionId: localId, accessMode: mode, reason: 'access_changed' });
  }

  async function joinSharedTask(scope: RequestScope, id: string, ticket: Omit<JoinTicket, 'expiresAt'>,
    assertCurrent: () => void, expiresAt?: number): Promise<MekaCollabRespondResult> {
    const bridge = ports.sharedTaskBridge;
    if (!bridge) return { sessionId: id, joinStatus: 'local_only' };
    assertCurrent();
    let joined: Awaited<ReturnType<MekaPsbSharedTaskBridge['joinInvitation']>>;
    try {
      joined = await bridge.joinInvitation(ticket.invitation, assertCurrent);
    } catch (error) {
      assertCurrent();
      const expiry = expiresAt ?? Date.now() + joinTicketLifetime;
      if (expiry > Date.now()) scope.storeTicket(id, { ...ticket, expiresAt: expiry });
      return { sessionId: id, ...(ticket.sharedTaskId ? { sharedTaskId: ticket.sharedTaskId } : {}), joinStatus: 'join_failed',
        joinErrorCode: expiry <= Date.now() ? 'INVITATION_EXPIRED' : bridgeErrorCode(error) ?? 'SHARED_TASK_JOIN_FAILED' };
    }
    assertCurrent();
    scope.eraseTicket(id);
    if ('selfOwner' in joined) return { sessionId: id, joinStatus: 'self_owner' };
    if (ticket.sharedTaskId && joined.sharedTaskId !== ticket.sharedTaskId) {
      return { sessionId: id, joinStatus: 'join_failed', joinErrorCode: 'SHARED_TASK_BINDING_CHANGED' };
    }
    await scope.client.bindSharedTaskMember(id, joined.sharedTaskId, joined.memberId).catch(() => {});
    assertCurrent();
    return { sessionId: id, sharedTaskId: joined.sharedTaskId, ...(joined.hostDeviceId ? { hostDeviceId: joined.hostDeviceId } : {}),
      joinStatus: 'joined' };
  }

  register('getSession', z.tuple([sessionId]), async (scope, assertCurrent, localId): Promise<MekaCollabIpcSession> => {
    const { psbSessionId: psbId, client, isLocalNative, isRemoteSharedTask, sharedTaskId, sharedTaskHostDeviceId,
      assertBindingCurrent } = await scope.bindSession(localId);
    const linkBeforeRead = scope.links.get(psbId);
    const modeBeforeRead = scope.modeEpochs.get(psbId);
    const state = await client.getSessionCollab(psbId).catch(error => {
      if (isLocalNative && isUninitialized(error)) return null;
      throw error;
    });
    if (state?.accessMode !== undefined && !isRemoteSharedTask) {
      const mode = state.accessMode;
      await scope.serialize(psbId, async () => {
        await assertBindingCurrent();
        if (scope.modeEpochs.get(psbId) === modeBeforeRead) {
          await ports.syncLocalAccessMode(localId, mode, assertCurrent);
          await assertBindingCurrent();
        }
      });
    }
    const [discussion, people] = await Promise.all([
      isRemoteSharedTask && sharedTaskId && sharedTaskHostDeviceId && ports.sharedTaskBridge
        ? ports.sharedTaskBridge.readRemoteDiscussionState(sharedTaskId, sharedTaskHostDeviceId, psbId, assertCurrent)
        : ports.readDiscussionState(localId, assertCurrent),
      state ? scope.listPeople() : [],
    ]);
    await assertBindingCurrent();
    assertCurrent();
    if (!state) return { collabState: 'uninitialized', accessMode: 'off', isOwner: true,
      mode: discussion.mode, aiRoleName: discussion.executorRoleName,
      members: [], inviteLink: null, inviteLinkEnabled: false };
    const cachedLink = scope.links.get(psbId);
    const linkEnabled = state.accessMode !== 'off' && state.linkJoinEnabled;
    const linkMatches = linkEnabled &&
      (state.linkVersion == null || state.linkVersion === cachedLink?.linkVersion) &&
      (state.linkUpdatedAt == null || state.linkUpdatedAt === cachedLink?.linkUpdatedAt);
    // A slow read cannot evict a link cached by a write during that read.
    if (!linkMatches && cachedLink === linkBeforeRead) {
      scope.links.delete(psbId);
    }
    const byId = new Map(people.map(row => [row.id, person(row)]));
    const ownerId = state.ownerId ?? state.collaborators[0];
    const email = ports.getAuthState().user?.email?.toLowerCase();
    const ownerEmail = ownerId === undefined ? undefined : byId.get(ownerId)?.email?.toLowerCase();
    return { collabState: 'initialized', accessMode: state.accessMode ?? (state.linkJoinEnabled || state.collaborators.length > 1 ? 'exclusive' : 'off'),
      isOwner: state.isOwner ?? (!!email && ownerEmail === email), mode: discussion.mode, aiRoleName: discussion.executorRoleName,
      members: state.collaborators.map(id => byId.get(id) ?? { id: String(id), name: String(id) }),
      ...(ownerId !== undefined ? { sessionOwnerId: String(ownerId) } : {}),
      inviteLink: linkMatches ? cachedLink?.inviteUrl ?? null : null,
      inviteLinkEnabled: linkEnabled };
  });
  register('listPeople', z.tuple([z.string().max(512).optional()]),
    async (scope, _assertCurrent, query?: string) => (await (query ? scope.client.listPeople(query) : scope.listPeople())).map(person));
  register('invite', z.tuple([sessionId, personIds, meta.optional()]),
    async (scope, assertCurrent, localId, people, details?: z.infer<typeof meta>) => {
      const session = await scope.bindSession(localId);
      const { enableAccessMode, ...meta } = details ?? {};
      const hints = { ...meta, ...(session.isLocalNative && session.title ? { sessionTitle: session.title } : {}) };
      await scope.serialize(session.psbSessionId, async () => {
        await session.assertBindingCurrent();
        const ids = [...new Set(people)];
        const prepared = session.isLocalNative && ports.sharedTaskBridge
          ? await ports.sharedTaskBridge.prepareInvitations(localId, ids, assertCurrent) : undefined;
        if (prepared && (!sessionId.safeParse(prepared.sharedTaskId).success ||
            ids.some(id => !Object.hasOwn(prepared.invitations, String(id)) ||
              typeof prepared.invitations[id] !== 'string' || !prepared.invitations[id].length || prepared.invitations[id].length > 8192))) {
          throwIpcError('PRECONDITION_FAILED', 'PSB_COLLAB_SHARED_TASK_INVITATIONS_UNAVAILABLE');
        }
        await session.assertBindingCurrent();
        if (enableAccessMode) await applyAccessMode(scope, session, localId, enableAccessMode, assertCurrent, hints);
        const options = prepared ? { ...hints, sharedTaskId: prepared.sharedTaskId,
          sharedTaskInvitations: Object.fromEntries(ids.map(id => [String(id), prepared.invitations[id]])) } : hints;
        await scope.writeWithRegistration(session, hints, () => session.client.inviteMembers(session.psbSessionId, ids, options));
        await session.assertBindingCurrent();
      });
    });
  register('setInviteLink', z.tuple([sessionId, z.boolean(), enableOptions.optional()]),
    async (scope, assertCurrent, localId, enabled, options?: z.infer<typeof enableOptions>) => {
      const session = await scope.bindSession(localId);
      const { psbSessionId: psbId, client, title, assertBindingCurrent } = session;
      const details = { sessionTitle: title };
      return scope.serialize(psbId, async () => {
        await assertBindingCurrent();
        const sharedTaskId = enabled && session.isLocalNative && ports.sharedTaskBridge
          ? await ports.sharedTaskBridge.ensureSharedTaskOpen(localId, assertCurrent) : undefined;
        if (sharedTaskId !== undefined && !sessionId.safeParse(sharedTaskId).success) {
          throwIpcError('PRECONDITION_FAILED', 'PSB_COLLAB_SHARED_TASK_UNAVAILABLE');
        }
        if (options?.enableAccessMode && enabled) await applyAccessMode(scope, session, localId, options.enableAccessMode, assertCurrent, details);
        const link = await scope.writeWithRegistration(session, details, () => client.setInviteLink(psbId, enabled, { sharedTaskId }));
        await assertBindingCurrent();
        assertCurrent();
        scope.links.delete(psbId);
        if (link.inviteUrl) {
          scope.links.set(psbId, link);
          if (scope.links.size > 64) {
            const oldest = scope.links.keys().next().value;
            if (oldest !== undefined) scope.links.delete(oldest);
          }
        }
        return link.inviteUrl;
      });
    });
  register('setAccessMode', z.tuple([sessionId, accessMode]), async (scope, assertCurrent, localId, mode) => {
    const session = await scope.bindSession(localId);
    await scope.serialize(session.psbSessionId, () => applyAccessMode(scope, session, localId, mode, assertCurrent));
  });
  register('leaveSession', z.tuple([sessionId]), async (scope, assertCurrent, localId) => {
    const session = await scope.bindSession(localId);
    await scope.serialize(session.psbSessionId, async () => {
      await session.client.leaveSession(session.psbSessionId);
      await session.assertBindingCurrent();
      scope.links.delete(session.psbSessionId);
      scope.eraseTicket(session.psbSessionId);
      scope.modeEpochs.set(session.psbSessionId, {});
      if (session.isRemoteSharedTask && session.sharedTaskId && ports.sharedTaskBridge) {
        await ports.sharedTaskBridge.leaveSharedTask(session.sharedTaskId, assertCurrent).catch(error => {
          if (bridgeErrorCode(error) !== 'NOT_FOUND') throw error;
        });
      } else if (!session.isRemoteSharedTask) {
        await ports.syncLocalAccessMode(localId, 'off', assertCurrent);
        await session.assertBindingCurrent();
      }
      assertCurrent();
      scope.publishSession({ sessionId: localId, reason: 'left' });
    });
  });
  register('getSessionsSummary', z.tuple([z.array(sessionId).max(200)]), async (scope, assertCurrent, ids) => {
    const pairs = await Promise.all([...new Set(ids)].map(async localId => {
      try { return { localId, session: await scope.bindSession(localId) }; }
      catch (error) { if (isIpcError(error) && error.code === 'NOT_FOUND') return null; throw error; }
    }));
    const sessions = pairs.filter(pair => pair !== null);
    const summary = await scope.client.getSessionsSummary(sessions.map(pair => pair.session.psbSessionId));
    await Promise.all(sessions.map(pair => pair.session.assertBindingCurrent()));
    assertCurrent();
    return Object.fromEntries(sessions.flatMap(({ localId, session }) => {
      const row = summary.get(session.psbSessionId);
      return row ? [[localId, row]] : [];
    }));
  });
  register('removeCollaborator', z.tuple([sessionId, personId]), async (scope, assertCurrent, localId, member) => {
    const { psbSessionId: psbId, client, assertBindingCurrent } = await scope.bindSession(localId);
    const removed = await client.removeCollaborator(psbId, member);
    await assertBindingCurrent();
    if (removed.sharedTaskId && removed.sharedTaskMemberId && ports.sharedTaskBridge) {
      await ports.sharedTaskBridge.removeMember(removed.sharedTaskId, removed.sharedTaskMemberId, assertCurrent).catch(error => {
        if (bridgeErrorCode(error) !== 'NOT_FOUND') throw error;
      });
    }
    await assertBindingCurrent();
  });
  register('listPendingInvites', z.tuple([]), async scope => scope.presentInvites(await scope.client.listPendingInvites()));
  register('respondInvite', z.tuple([sessionId, z.enum(['accept', 'decline'])]), async (scope, assertCurrent, id, decision): Promise<MekaCollabRespondResult | null> => {
    const reply = await scope.client.respondInvite(id, decision);
    assertCurrent();
    if (decision === 'decline') return null;
    const invitation = reply.sharedTaskInvitation;
    if (!invitation) return { sessionId: reply.sessionId, joinStatus: 'local_only' };
    return scope.serialize(reply.sessionId, () => joinSharedTask(scope, reply.sessionId, {
      invitation, sharedTaskId: reply.sharedTaskId ?? undefined,
    }, assertCurrent));
  });
  register('joinLink', z.tuple([pairingToken]), async (scope, assertCurrent, token): Promise<MekaCollabRespondResult> => {
    const { sessionId, sharedTaskId, sharedTaskInvitation } = await scope.client.joinByInviteLink(token);
    assertCurrent();
    if (sharedTaskInvitation) return scope.serialize(sessionId, () => joinSharedTask(scope, sessionId, {
      invitation: sharedTaskInvitation, sharedTaskId: sharedTaskId ?? undefined,
    }, assertCurrent));
    if (sharedTaskId) {
      const local = await resolveLocalSessionInfo(sessionId, assertCurrent).catch(error => {
        if (isIpcError(error) && error.code === 'NOT_FOUND') return null;
        throw error;
      });
      if (!local) return { sessionId, joinStatus: 'needs_direct_invite' };
    }
    return { sessionId, joinStatus: 'local_only' };
  });
  register('retryJoinSharedTask', z.tuple([sessionId]), async (scope, assertCurrent, id) => {
    return scope.serialize(id, async () => {
      assertCurrent();
      const ticket = scope.readTicket(id);
      if (!ticket) return { sessionId: id, joinStatus: 'join_failed', joinErrorCode: 'INVITATION_EXPIRED' };
      const { invitation, sharedTaskId, expiresAt } = ticket;
      return joinSharedTask(scope, id, { invitation, sharedTaskId }, assertCurrent, expiresAt);
    });
  });

  const unsubscribe = ports.subscribeScopeChange(syncScope);
  syncScope();
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    binding?.stop();
    binding?.clearTickets();
    binding = undefined;
    for (const channel of registered) ports.ipc.removeHandler(channel);
  };
}
