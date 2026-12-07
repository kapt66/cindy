import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { MEKA_COLLAB_IPC, type MekaCollabInvoke, type MekaCollabIpcInvite, type MekaCollabIpcPerson } from '../../shared/mekaCollabIpc.js';
import { isTrustedCindyRendererWindow, isTrustedTopLevelCindyRendererEvent } from '../security/trustedAppRenderer.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { readMekaPsbModelScope, type MekaPsbModelAccessDeps } from './mekaPsbModelAccess.js';
import { createCollabInvitePoller, createMekaPsbCollabClient, type MekaCollabInvite, type MekaCollabLink, type MekaCollabPerson } from './mekaPsbCollabClient.js';

export interface MekaPsbCollabIpcPorts extends MekaPsbModelAccessDeps {
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>;
  getMainWindow(): BrowserWindow | null;
  subscribeScopeChange(listener: () => void): () => void;
  /** Resolve the current PSB identity from the local session's persisted binding. */
  resolvePsbSessionId?(localSessionId: string, assertCurrent: () => void): Promise<string>;
  /** Read the discussion state from the session's execution host. */
  readDiscussionState(sessionId: string, assertCurrent: () => void): Promise<{ mode: 'agent' | 'group'; executorRoleName: string }>;
}

const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const personId = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(z.number().safe());
const personIds = z.array(personId).min(1).max(256);
const meta = z.object({ sessionTitle: z.string().trim().min(1).max(512).optional(),
  jiraKey: z.string().trim().min(1).max(512).optional() }).strict();
const pairingToken = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/);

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
    const linkWrites = new Map<string, Promise<string | null>>();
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
    return { key, client, links, linkWrites, listPeople, presentInvites, stop: () => {} };
  }

  function syncScope() {
    const scope = readMekaPsbModelScope(ports);
    const key = !disposed && 'key' in scope ? scope.key : undefined;
    if (binding?.key === key) return;
    binding?.stop();
    binding = undefined;
    if (!key || !('key' in scope)) return;
    const next = bind(key);
    const { dataOwnerId, ownerGeneration } = scope.auth;
    binding = next;
    // Enrich within the poll read so a late directory lookup cannot publish an earlier inbox snapshot.
    let presented: MekaCollabIpcInvite[] = [];
    next.stop = createCollabInvitePoller({
      isCurrent: () => !disposed && binding === next && next.client.isCurrent(),
      listPendingInvites: async signal => {
        const rows = await next.client.listPendingInvites(signal);
        presented = await next.presentInvites(rows);
        return rows;
      },
    }, () => {
      const main = ports.getMainWindow();
      if (binding === next && next.client.isCurrent() && main && isTrustedCindyRendererWindow(main)) {
        main.webContents.mainFrame.send(MEKA_COLLAB_IPC.pendingInvitesUpdated, { dataOwnerId, ownerGeneration, invites: presented });
      }
    }, ports.subscribeScopeChange);
  }

  type Operation = Exclude<keyof typeof MEKA_COLLAB_IPC, 'pendingInvitesUpdated'>;
  type RequestScope = NonNullable<typeof binding> & {
    bindSession(localId: string): Promise<{
      psbId: string;
      client: ReturnType<typeof createMekaPsbCollabClient>;
      assertBindingCurrent(): Promise<void>;
    }>;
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
          async bindSession(localId) {
            const psbId = await resolvePsbSessionId(localId, assertCurrent);
            const assertBindingCurrent = async () => {
              if (await resolvePsbSessionId(localId, assertCurrent) !== psbId) {
                throwIpcError('PRECONDITION_FAILED', 'PSB_COLLAB_BINDING_CHANGED');
              }
            };
            return { psbId, client: makeClient(assertBindingCurrent), assertBindingCurrent };
          },
        }, assertCurrent, ...parsed.data);
        assertCurrent();
        return result;
      } catch {
        assertCurrent();
        throwIpcError('PRECONDITION_FAILED', 'PSB_COLLAB_REQUEST_FAILED');
      }
    });
    registered.push(channel);
  }

  async function resolvePsbSessionId(localId: string, assertCurrent: () => void) {
    assertCurrent();
    const psbId = await (ports.resolvePsbSessionId?.(localId, assertCurrent) ?? localId);
    assertCurrent();
    return psbId;
  }

  register('getSession', z.tuple([sessionId]), async (scope, assertCurrent, localId) => {
    const { psbId, client, assertBindingCurrent } = await scope.bindSession(localId);
    const linkBeforeRead = scope.links.get(psbId);
    const state = await client.getSessionCollab(psbId);
    assertCurrent();
    const [discussion, people] = await Promise.all([ports.readDiscussionState(localId, assertCurrent), scope.listPeople()]);
    await assertBindingCurrent();
    assertCurrent();
    const cachedLink = scope.links.get(psbId);
    const linkMatches = state.linkJoinEnabled &&
      (state.linkVersion == null || state.linkVersion === cachedLink?.linkVersion) &&
      (state.linkUpdatedAt == null || state.linkUpdatedAt === cachedLink?.linkUpdatedAt);
    // A slow read cannot evict a link cached by a write during that read.
    if (!linkMatches && cachedLink === linkBeforeRead) {
      scope.links.delete(psbId);
    }
    const byId = new Map(people.map(row => [row.id, person(row)]));
    return { mode: discussion.mode, aiRoleName: discussion.executorRoleName,
      members: state.collaborators.map(id => byId.get(id) ?? { id: String(id), name: String(id) }),
      // PSB's sessionDetails puts the session owner first.
      ...(state.collaborators.length ? { sessionOwnerId: String(state.collaborators[0]) } : {}),
      inviteLink: linkMatches ? cachedLink?.inviteUrl ?? null : null,
      inviteLinkEnabled: state.linkJoinEnabled };
  });
  register('listPeople', z.union([z.tuple([]), z.tuple([z.string().max(512).optional()])]),
    async (scope, _assertCurrent, query) => (await (query ? scope.client.listPeople(query) : scope.listPeople())).map(person));
  register('invite', z.union([z.tuple([sessionId, personIds]), z.tuple([sessionId, personIds, meta.optional()])]),
    async (scope, _assertCurrent, localId, people, details) => {
      const { psbId, client, assertBindingCurrent } = await scope.bindSession(localId);
      await client.inviteMembers(psbId, people, details);
      await assertBindingCurrent();
    });
  register('setInviteLink', z.tuple([sessionId, z.boolean()]), async (scope, assertCurrent, localId, enabled) => {
    const { psbId, client, assertBindingCurrent } = await scope.bindSession(localId);
    const write = async () => {
      assertCurrent();
      const link = await client.setInviteLink(psbId, enabled);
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
    };
    // Link writes revoke earlier URLs. Keep the PSB writes and cache updates ordered, even on older servers.
    const previous = scope.linkWrites.get(psbId);
    const pending = previous ? previous.then(write, write) : write();
    scope.linkWrites.set(psbId, pending);
    try { return await pending; }
    finally {
      if (scope.linkWrites.get(psbId) === pending) scope.linkWrites.delete(psbId);
    }
  });
  register('removeCollaborator', z.tuple([sessionId, personId]), async (scope, _assertCurrent, localId, member) => {
    const { psbId, client, assertBindingCurrent } = await scope.bindSession(localId);
    await client.removeCollaborator(psbId, member);
    await assertBindingCurrent();
  });
  register('listPendingInvites', z.tuple([]), async scope => scope.presentInvites(await scope.client.listPendingInvites()));
  register('respondInvite', z.tuple([sessionId, z.enum(['accept', 'decline'])]), async (scope, _assertCurrent, id, decision) => {
    const reply = await scope.client.respondInvite(id, decision);
    return decision === 'accept' ? { sessionId: reply.sessionId } : null;
  });
  register('joinLink', z.tuple([pairingToken]), async (scope, _assertCurrent, token) => {
    const { sessionId } = await scope.client.joinByInviteLink(token);
    return { sessionId };
  });

  const unsubscribe = ports.subscribeScopeChange(syncScope);
  syncScope();
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    binding?.stop();
    binding = undefined;
    for (const channel of registered) ports.ipc.removeHandler(channel);
  };
}
