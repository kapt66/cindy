import { z } from 'zod';
import {
  invalidateMekaPsbModelToken, mekaBearerHttpFailure, mekaCancelResponse, mekaReadJson, mekaToken,
  readMekaPsbModelScope, readMekaPsbModelToken, requestMekaBearerJson, type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const personId = z.number().int().positive().safe();
const label = z.string().trim().min(1).max(512);
const person = z.object({ id: personId, name: label, email: z.string().max(320),
  disciplines: z.array(label).max(64).optional(), avatarUrl: z.string().max(2048).nullish() });
const invite = z.object({ id, sessionId: id, inviterId: personId, userId: personId,
  status: z.enum(['pending', 'accepted', 'declined']), inviterName: label.optional(), sessionTitle: label.optional(), jiraKey: label.nullish() });
const linkRevision = z.object({
  linkVersion: z.union([label, z.number().int().nonnegative().safe()]).nullish(),
  linkUpdatedAt: z.union([label, z.number().int().nonnegative().safe()]).nullish(),
});
const link = linkRevision.extend({ linkJoinEnabled: z.boolean(), inviteUrl: z.string().max(4096).nullable() });
const collaborator = z.union([personId, z.object({ personId })]).transform(value => typeof value === 'number' ? value : value.personId);
const session = linkRevision.extend({
  sessionId: id, ownerId: personId.nullish(), collaborators: z.array(collaborator), linkJoinEnabled: z.boolean(),
});
const metadata = z.object({ sessionTitle: label.optional(), jiraKey: label.optional() }).strict();
export type MekaCollabPerson = z.infer<typeof person>;
export type MekaCollabInvite = z.infer<typeof invite>;
export type MekaCollabSession = z.infer<typeof session>;
export type MekaCollabInviteMetadata = z.infer<typeof metadata>;
export type MekaCollabLink = { enabled: boolean; inviteUrl: string | null } & z.infer<typeof linkRevision>;

type CollabErrorCode = 'PSB_COLLAB_UNINITIALIZED' | 'PSB_COLLAB_NOT_FOUND' | 'PSB_COLLAB_FORBIDDEN'
  | 'PSB_COLLAB_UNAUTHORIZED' | 'PSB_COLLAB_UNAVAILABLE' | 'PSB_COLLAB_BINDING_CHANGED';

export class MekaPsbCollabError extends Error {
  constructor(readonly code: CollabErrorCode) { super(code); }
}

const uninitialized = z.object({ error: z.object({ details: z.object({ code: z.literal('COLLAB_SESSION_UNINITIALIZED') }) }) });

function segment(value: string): string { return encodeURIComponent(id.parse(value)); }
function scopedLink(value: MekaCollabLink, origin: string): MekaCollabLink {
  if (value.inviteUrl !== null) {
    const url = new URL(value.inviteUrl);
    if (!value.enabled || url.origin !== origin || url.username || url.password) throw new Error('PSB_INVALID_RESPONSE');
  }
  return value;
}

const unsupportedMetadata = new Error('PSB_INVITE_METADATA_UNSUPPORTED');
const unknownInviteFields = z.object({ error: z.object({ code: z.literal('BAD_REQUEST'), details: z.tuple([
  z.string().regex(/^<query>: Unrecognized key\(s\) in object: '(?:sessionTitle|jiraKey)'(?:, '(?:sessionTitle|jiraKey)')?$/),
]) }) });

async function readInviteEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal, onChange: () => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let buffer = '';
  let event = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted || done) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = /\r\n|\r(?!$)|\n/g;
      let start = 0;
      for (let delimiter = lines.exec(buffer); delimiter; delimiter = lines.exec(buffer)) {
        const line = buffer.slice(start, delimiter.index);
        start = lines.lastIndex;
        if (line === '') {
          if (event === 'invite.created' || event === 'invite.updated') onChange();
          event = '';
        } else if (line.startsWith('event:')) {
          event = line.slice(6).replace(/^ /, '');
        }
      }
      buffer = buffer.slice(start);
      if (buffer.length > 65_536 || event.length > 65_536) throw new Error('PSB_INVALID_RESPONSE');
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/** Create once for the owner/organization that opened the UI; retire this object on scope change. */
export function createMekaPsbCollabClient(deps: MekaPsbModelAccessDeps, expectedScope?: string) {
  const initial = readMekaPsbModelScope(deps);
  if (!('key' in initial) || (expectedScope !== undefined && initial.key !== expectedScope)) throw new Error('PSB_SCOPE_CHANGED');
  const scope = initial;
  const { key, origin } = scope;
  function isCurrent() {
    const current = readMekaPsbModelScope(deps);
    return 'key' in current && current.key === key;
  }
  function check(signal: AbortSignal, cancel?: AbortSignal) {
    if (!isCurrent()) throw new Error('PSB_SCOPE_CHANGED');
    if (cancel?.aborted) throw new Error('PSB_REQUEST_CANCELLED');
    if (signal.aborted) throw new MekaPsbCollabError('PSB_COLLAB_UNAVAILABLE');
  }
  async function readToken(signal: AbortSignal, cancel?: AbortSignal) {
    check(signal, cancel);
    const auth = await readMekaPsbModelToken(deps, scope);
    check(signal, cancel);
    if (!auth.ok || !mekaToken(auth.token)) throw new MekaPsbCollabError('PSB_COLLAB_UNAVAILABLE');
    return auth.token;
  }
  async function readErrorBody(response: Response) {
    try { return await mekaReadJson(response, 4096); } catch { return undefined; }
  }
  async function assertHttpOk(response: Response, url: URL, token: string, signal: AbortSignal, cancel?: AbortSignal,
    hasInviteMetadata = false) {
    check(signal, cancel);
    const failure = mekaBearerHttpFailure(response, url);
    if (failure === null) return;
    if (failure === 'redirect') throw new Error('PSB_REDIRECT');
    if (failure === 'unauthorized') {
      invalidateMekaPsbModelToken(deps, scope, token);
      throw new MekaPsbCollabError('PSB_COLLAB_UNAUTHORIZED');
    }
    if (failure === 'forbidden') throw new MekaPsbCollabError('PSB_COLLAB_FORBIDDEN');
    if (response.status === 404) {
      const body = await readErrorBody(response);
      check(signal, cancel);
      throw new MekaPsbCollabError(uninitialized.safeParse(body).success ? 'PSB_COLLAB_UNINITIALIZED' : 'PSB_COLLAB_NOT_FOUND');
    }
    if (hasInviteMetadata && response.status === 400) {
      const body = await readErrorBody(response);
      check(signal, cancel);
      if (unknownInviteFields.safeParse(body).success) throw unsupportedMetadata;
    }
    if (failure === 'rate-limited') throw new Error('PSB_RATE_LIMITED');
    throw new MekaPsbCollabError('PSB_COLLAB_UNAVAILABLE');
  }
  async function request<T>(path: string, schema: z.ZodType<T>, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: object, cancel?: AbortSignal,
    hasInviteMetadata = false): Promise<T> {
    const signal = cancel ? AbortSignal.any([cancel, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) throw new Error('PSB_INVALID_PATH');
    const token = await readToken(signal, cancel);
    // Keep the shared bearer transport's redirect, cookie, cache and abort policy for JSON writes too.
    const send: typeof fetch = (resource, init) => {
      check(signal, cancel);
      if (!body) return deps.fetch(resource, { ...init, method });
      const headers = new Headers(init?.headers);
      headers.set('Content-Type', 'application/json');
      return deps.fetch(resource, { ...init, method, headers, body: JSON.stringify(body) });
    };
    let response: Response;
    try { response = await requestMekaBearerJson(send, url, method === 'GET' ? 'GET' : 'POST', token, signal); }
    catch (error) {
      check(signal, cancel);
      if (error instanceof MekaPsbCollabError) throw error;
      throw new MekaPsbCollabError('PSB_COLLAB_UNAVAILABLE');
    }
    try {
      await assertHttpOk(response, url, token, signal, cancel, hasInviteMetadata);
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw new Error('PSB_INVALID_RESPONSE');
      let json: unknown;
      try { json = await mekaReadJson(response, 2_097_152); }
      catch (error) {
        check(signal, cancel);
        if (error instanceof TypeError) throw new MekaPsbCollabError('PSB_COLLAB_UNAVAILABLE');
        throw new Error('PSB_INVALID_RESPONSE');
      }
      check(signal, cancel);
      const result = z.object({ data: schema }).safeParse(json);
      if (!result.success) throw new Error('PSB_INVALID_RESPONSE');
      return result.data.data as T;
    } finally { mekaCancelResponse(response); }
  }
  return {
    isCurrent,
    async listPeople(query = ''): Promise<MekaCollabPerson[]> {
      const term = z.string().max(512).parse(query).trim().toLocaleLowerCase();
      const { items } = await request('/api/people', z.object({ items: z.array(person) }));
      return items.filter(row => [row.name, row.email, ...(row.disciplines ?? [])].some(field => field.toLocaleLowerCase().includes(term)));
    },
    async getSessionCollab(sessionId: string): Promise<MekaCollabSession> {
      const data = await request('/api/collab/sessions/' + segment(sessionId), session);
      if (data.sessionId !== sessionId) throw new Error('PSB_INVALID_RESPONSE');
      return data;
    },
    async registerLocalSession(sessionId: string, meta?: MekaCollabInviteMetadata): Promise<void> {
      const result = await request('/api/collab/sessions/' + segment(sessionId) + '/register',
        z.object({ sessionId: id }), 'POST', metadata.parse(meta ?? {}));
      if (result.sessionId !== sessionId) throw new Error('PSB_INVALID_RESPONSE');
    },
    async inviteMembers(sessionId: string, personIds: readonly number[], meta?: MekaCollabInviteMetadata): Promise<MekaCollabInvite[]> {
      const ids = [...new Set(z.array(personId).min(1).max(256).parse(personIds))];
      const hints = metadata.parse(meta ?? {});
      const path = '/api/collab/sessions/' + segment(sessionId) + '/invites';
      const payload = { userIds: ids };
      const data = await request(path, z.array(invite), 'POST', { ...payload, ...hints }, undefined, !!Object.keys(hints).length).catch(error => {
        // The older PSB route reports the strict schema error before invitation admission.
        if (error !== unsupportedMetadata) throw error;
        return request(path, z.array(invite), 'POST', payload);
      });
      if (data.some(item => item.sessionId !== sessionId || !ids.includes(item.userId))) throw new Error('PSB_INVALID_RESPONSE');
      return data;
    },
    async setInviteLink(sessionId: string, enabled: boolean): Promise<MekaCollabLink> {
      const { linkJoinEnabled, ...wire } = await request('/api/collab/sessions/' + segment(sessionId) + '/invite-link', link, 'PATCH', { linkJoinEnabled: z.boolean().parse(enabled) });
      const data = scopedLink({ enabled: linkJoinEnabled, ...wire }, origin);
      if (data.enabled !== enabled || (enabled && !data.inviteUrl)) throw new Error('PSB_INVALID_RESPONSE');
      return data;
    },
    async removeCollaborator(sessionId: string, collaboratorId: number): Promise<void> {
      const member = personId.parse(collaboratorId);
      const removed = await request('/api/collab/sessions/' + segment(sessionId) + '/collaborators/' + member,
        z.object({ sessionId: id, personId }), 'DELETE');
      if (removed.sessionId !== sessionId || removed.personId !== member) throw new Error('PSB_INVALID_RESPONSE');
    },
    async listPendingInvites(signal?: AbortSignal): Promise<MekaCollabInvite[]> {
      const data = await request('/api/collab/invites/pending', z.array(invite), 'GET', undefined, signal);
      if (data.some(item => item.status !== 'pending')) throw new Error('PSB_INVALID_RESPONSE');
      return data;
    },
    async streamInviteChanges(cancel: AbortSignal, onOpen: () => void, onChange: () => void): Promise<'unsupported' | 'disconnected'> {
      const url = new URL('/api/collab/invites/stream', origin);
      const connect = new AbortController();
      const signal = AbortSignal.any([cancel, connect.signal]);
      const timer = setTimeout(() => connect.abort(), 10_000);
      timer.unref?.();
      let response: Response | undefined;
      try {
        const token = await readToken(signal, cancel);
        response = await deps.fetch(url, {
          method: 'GET', signal, credentials: 'omit', redirect: 'manual', cache: 'no-store',
          headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token },
        });
        check(signal, cancel);
        if (mekaBearerHttpFailure(response, url) !== 'redirect' && (response.status === 404 || response.status === 405)) return 'unsupported';
        await assertHttpOk(response, url, token, signal, cancel);
        if (!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return 'unsupported';
        if (!response.body) return 'disconnected';
        clearTimeout(timer);
        check(signal, cancel);
        onOpen();
        await readInviteEvents(response.body, signal, () => {
          check(signal, cancel);
          onChange();
        });
        return 'disconnected';
      } finally {
        clearTimeout(timer);
        if (response) mekaCancelResponse(response);
      }
    },
    async respondInvite(inviteId: string, decision: 'accept' | 'decline'): Promise<MekaCollabInvite> {
      const result = await request('/api/collab/invites/' + segment(inviteId) + '/respond', invite, 'POST', { response: z.enum(['accept', 'decline']).parse(decision) });
      if (result.id !== inviteId || result.status !== (decision === 'accept' ? 'accepted' : 'declined')) throw new Error('PSB_INVALID_RESPONSE');
      return result;
    },
    async joinByInviteLink(token: string): Promise<{ sessionId: string; userId: number }> {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(token)) throw new Error('PSB_INVALID_INVITE_LINK');
      return request('/api/collab/invite-links/' + token + '/join', z.object({ sessionId: id, userId: personId }), 'POST');
    },
  };
}

export type MekaPsbCollabClient = ReturnType<typeof createMekaPsbCollabClient>;

/** A single owner binding owns the stream, reconciliation and event refreshes. */
export function createCollabInviteSync(client: Pick<MekaPsbCollabClient, 'isCurrent' | 'listPendingInvites' | 'streamInviteChanges'>,
  onPending: (invites: readonly MekaCollabInvite[]) => void): () => void {
  const abort = new AbortController();
  let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconcileMs = 60_000;
  let backoffMs = 1_000;
  let reading = false;
  let refreshAgain = false;
  let previous: string | undefined;
  function stop() {
    abort.abort();
    clearTimeout(reconcileTimer);
    clearTimeout(refreshTimer);
    clearTimeout(reconnectTimer);
  }
  function active() {
    if (abort.signal.aborted) return false;
    if (client.isCurrent()) return true;
    stop();
    return false;
  }
  function debounceRefresh() {
    if (refreshTimer || !active()) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh();
    }, 200);
    refreshTimer.unref?.();
  }
  async function refresh() {
    if (!active()) return;
    if (reading) { refreshAgain = true; return; }
    reading = true;
    try {
      const invites = await client.listPendingInvites(abort.signal);
      if (!active()) return;
      const signature = JSON.stringify(invites);
      if (signature !== previous) { onPending(invites); previous = signature; }
    } catch { /* The next event or reconciliation retries. */ }
    finally {
      reading = false;
      if (refreshAgain) {
        refreshAgain = false;
        debounceRefresh();
      }
    }
  }
  function scheduleReconcile() {
    clearTimeout(reconcileTimer);
    if (!active()) return;
    reconcileTimer = setTimeout(() => {
      void refresh();
      scheduleReconcile();
    }, reconcileMs);
    reconcileTimer.unref?.();
  }
  async function connect() {
    if (!active()) return;
    let connectedAt: number | undefined;
    try {
      const result = await client.streamInviteChanges(abort.signal, () => {
        connectedAt = Date.now();
        // Reconcile invitations arriving between the snapshot and stream admission.
        debounceRefresh();
      }, debounceRefresh);
      if (!active()) return;
      if (result === 'unsupported') {
        reconcileMs = 15_000;
        scheduleReconcile();
        return;
      }
    } catch { /* Transient disconnects use bounded backoff below. */ }
    if (!active()) return;
    if (connectedAt !== undefined && Date.now() - connectedAt >= 30_000) backoffMs = 1_000;
    const delay = Math.min(60_000, backoffMs * (0.75 + Math.random() * 0.5));
    backoffMs = Math.min(60_000, backoffMs * 2);
    reconnectTimer = setTimeout(() => void connect(), delay);
    reconnectTimer.unref?.();
  }
  void refresh().then(() => {
    scheduleReconcile();
    return connect();
  });
  return stop;
}
