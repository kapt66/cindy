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
const session = linkRevision.extend({ sessionId: id, collaborators: z.array(personId), linkJoinEnabled: z.boolean() });
const metadata = z.object({ sessionTitle: label.optional(), jiraKey: label.optional() }).strict();
export type MekaCollabPerson = z.infer<typeof person>;
export type MekaCollabInvite = z.infer<typeof invite>;
export type MekaCollabSession = z.infer<typeof session>;
export type MekaCollabInviteMetadata = z.infer<typeof metadata>;
export type MekaCollabLink = { enabled: boolean; inviteUrl: string | null } & z.infer<typeof linkRevision>;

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
  async function request<T>(path: string, schema: z.ZodType<T>, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: object, cancel?: AbortSignal,
    hasInviteMetadata = false): Promise<T> {
    const signal = cancel ? AbortSignal.any([cancel, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000);
    function check() {
      if (!isCurrent()) throw new Error('PSB_SCOPE_CHANGED');
      if (signal.aborted) throw new Error('PSB_REQUEST_CANCELLED');
    }
    check();
    const url = new URL(path, origin);
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) throw new Error('PSB_INVALID_PATH');
    const auth = await readMekaPsbModelToken(deps, scope);
    check();
    if (!auth.ok || !mekaToken(auth.token)) throw new Error('PSB_IDENTITY_UNAVAILABLE');
    // Keep the shared bearer transport's redirect, cookie, cache and abort policy for JSON writes too.
    const send: typeof fetch = (resource, init) => {
      check();
      if (!body) return deps.fetch(resource, { ...init, method });
      const headers = new Headers(init?.headers);
      headers.set('Content-Type', 'application/json');
      return deps.fetch(resource, { ...init, method, headers, body: JSON.stringify(body) });
    };
    let response: Response;
    try { response = await requestMekaBearerJson(send, url, method === 'GET' ? 'GET' : 'POST', auth.token, signal); }
    catch { check(); throw new Error('PSB_UNAVAILABLE'); }
    try {
      check();
      const failure = mekaBearerHttpFailure(response, url);
      if (failure === 'unauthorized') invalidateMekaPsbModelToken(deps, scope, auth.token);
      if (hasInviteMetadata && failure === 'unavailable' && response.status === 400) {
        let error: unknown;
        try { error = await mekaReadJson(response, 4096); } catch { /* Keep the public error below. */ }
        check();
        if (unknownInviteFields.safeParse(error).success) throw unsupportedMetadata;
      }
      if (failure) throw new Error('PSB_' + failure.toUpperCase().replaceAll('-', '_'));
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) throw new Error('PSB_INVALID_RESPONSE');
      let json: unknown;
      try { json = await mekaReadJson(response, 2_097_152); } catch { check(); throw new Error('PSB_INVALID_RESPONSE'); }
      check();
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

/** Poll immediately, then schedule only after settlement. Scope notification aborts even an in-flight read. */
export function createCollabInvitePoller(client: Pick<MekaPsbCollabClient, 'isCurrent' | 'listPendingInvites'>,
  onPending: (invites: readonly MekaCollabInvite[]) => void, subscribeScopeChange: (changed: () => void) => () => void): () => void {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  let delay = 5000;
  let previous: string | undefined;
  function stop() {
    abort.abort();
    clearTimeout(timer);
    unsubscribe?.();
    unsubscribe = undefined;
  }
  async function poll() {
    if (abort.signal.aborted || !client.isCurrent()) return stop();
    try {
      const invites = await client.listPendingInvites(abort.signal);
      if (abort.signal.aborted || !client.isCurrent()) return stop();
      const signature = JSON.stringify(invites);
      if (signature !== previous) { onPending(invites); previous = signature; }
      delay = 5000;
    } catch { delay = Math.min(delay * 2, 60_000); }
    if (abort.signal.aborted || !client.isCurrent()) return stop();
    timer = setTimeout(() => void poll(), delay);
    timer.unref?.();
  }
  unsubscribe = subscribeScopeChange(() => { if (!client.isCurrent()) stop(); });
  void poll();
  return stop;
}
