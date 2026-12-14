import { readSubmitErrorBody, redactSubmitErrorText, submitErrorBodyRecord, submitErrorMessage, toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { createLogger } from '../logger.js';
import type { P4Record, Run } from './p4AtomicRunner.js';
import { P4CliDiagnostic } from './p4CliDiscovery.js';

const log = createLogger('meka-p4-host');
const swarmOrigin = 'https://p4swarm.xindong.com';
const maxSearchPages = 5;
const maxReviewCandidates = 50;
const maxReviewDetails = 5;
const terminalStates = new Set(['rejected', 'archived', 'approved:commit']);
const swarmHttpTimeoutMs = 12_000;

export interface SwarmReviewRequest {
  changelist: number;
  description: string;
  existingReviewId?: string;
  reviewers?: readonly string[];
  updateDescription?: boolean;
}

class SwarmResponseError extends P4CliDiagnostic {
  constructor(readonly status: number, route: string, body: string) {
    const failure = submitErrorBodyRecord(body);
    const message = redactSubmitErrorText(failure?.message) || redactSubmitErrorText(body);
    const code = status === 401 ? 'P4_AUTH_REQUIRED' : status === 403 ? 'P4_READONLY_OR_PERMISSION' : 'P4_COMMAND_FAILED';
    const reason = status === 401 || status === 403 ? 'Swarm rejected the P4 credentials or review permissions' : 'Swarm rejected the request';
    const summary = reason + ' (HTTP ' + status + ')' + (message ? ': ' + message : '');
    super(summary, undefined, code, undefined, toStructuredSubmitError(undefined, {
      code: 'SWARM_HTTP_' + status, layer: 'swarm', stage: 'publish', summary,
      cause: { httpStatus: status, command: route, upstreamCode: redactSubmitErrorText(failure?.code), stderrTail: body },
    }));
  }
}

async function swarmResponseError(response: Response, route: string, ticket: string) {
  const body = (await readSubmitErrorBody(response).catch(submitErrorMessage)).replaceAll(ticket, '[redacted]');
  return new SwarmResponseError(response.status, route, body);
}

function swarmRequestError(error: unknown, route: string, timedOut: boolean, stage: 'publish' | 'preflight') {
  const code = timedOut ? 'P4_TIMEOUT' : 'P4_CONNECT_FAILED';
  const summary = timedOut ? 'Swarm request timed out' : 'Swarm request failed';
  return new P4CliDiagnostic(summary, undefined, code, undefined, toStructuredSubmitError(timedOut ? new Error(summary + ': ' + submitErrorMessage(error)) : error, {
    code, layer: 'swarm', stage, summary, cause: { command: route },
    recoveryStrategy: stage === 'publish' ? 'readonly_reconcile' : 'user_action',
  }));
}

interface SwarmReadContext {
  run: Run;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}
interface SwarmClientDeps extends SwarmReadContext {
  beforeWrite: () => Promise<void>;
}

export type SwarmReviewState = { state?: string; pending?: boolean };

export async function withinSwarmStateDeadline<T>(parent: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T | null> {
  if (parent?.aborted) return null;
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), 2_000);
  let onAbort!: () => void;
  const aborted = new Promise<null>(resolve => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work(signal), aborted]); }
  catch { return null; }
  finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function numericId(value: unknown): string | undefined {
  const id = typeof value === 'number' || typeof value === 'string' ? String(value) : '';
  return /^[1-9]\d*$/u.test(id) && Number.isSafeInteger(Number(id)) ? id : undefined;
}

function reviewRecord(value: unknown) {
  const payload = record(value);
  return record(payload?.review) ?? record(record(payload?.data)?.review);
}

function ticketServer(value: string) {
  return value.replace(/^ssl(?:4|6|46|64)?:/iu, '').toLowerCase();
}

function currentTicket(rows: P4Record[], user: string, addresses: readonly (string | undefined)[]) {
  const byServer = new Map<string, Set<string>>();
  for (const row of rows) {
    const ticketRow = Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]));
    const line = /^(\S+) \(([^)]+)\) (\S+)$/u.exec(row.data?.trim() ?? '');
    const address = ticketRow.serveraddress ?? ticketRow.server ?? ticketRow.host ?? ticketRow.port ?? line?.[1];
    const owner = ticketRow.username ?? ticketRow.user ?? line?.[2];
    const ticket = ticketRow.ticket ?? line?.[3];
    if (!address || owner !== user || !ticket || !/^[a-f\d]{32}$/iu.test(ticket)) continue;
    const key = ticketServer(address);
    const matches = byServer.get(key) ?? new Set<string>();
    matches.add(ticket);
    byServer.set(key, matches);
  }
  const matches = addresses.map(address => address ? byServer.get(ticketServer(address)) : undefined).find(Boolean);
  return matches?.size === 1 ? [...matches][0] : undefined;
}

function configuredOrigin(rows: P4Record[]) {
  const values = new Set<string>();
  for (const row of rows) {
    const name = row.name ?? row.property ?? row.Name ?? row.Property;
    const value = name === 'P4.Swarm.URL' ? row.value ?? row.Value :
      /^\s*P4\.Swarm\.URL\s*=\s*(\S+)\s*$/mu.exec(row.data ?? '')?.[1];
    if (value) values.add(value.trim().replace(/\/+$/u, ''));
  }
  if (values.size !== 1 || !values.has(swarmOrigin)) throw new Error('P4.Swarm.URL does not identify the approved HTTPS Swarm service');
  return swarmOrigin;
}

export function validateSwarmReviewers(values: readonly string[] = []) {
  const reviewers = [...new Set(values.map(value => value.trim()))];
  if (reviewers.length > 20 || reviewers.some(user => !user || user.length > (user.startsWith(emailReviewerPrefix) ? 260 : 128) || /[\s\p{Cc}]/u.test(user))) {
    throw new Error('Enter up to 20 valid Swarm usernames');
  }
  return reviewers;
}

const emailReviewerPrefix = 'email:';
const swarmUsername = /^[^:\s\p{Cc}]{1,128}$/u;

type SwarmUser = { User?: string; user?: string; Email?: string | null; email?: string | null };

export function matchSwarmReviewer(users: readonly SwarmUser[], person: {
  email: string; assignee?: string | null; swarmUsername?: string;
}): string[] {
  const email = person.email.trim().toLowerCase();
  const accounts = users.flatMap(row => {
    const name = row.User ?? row.user;
    return name && swarmUsername.test(name) ? [{ name, email: (row.Email ?? row.email)?.trim().toLowerCase() }] : [];
  });
  const uniqueNames = (rows: typeof accounts) => [...new Set(rows.map(row => row.name))];
  const exact = accounts.filter(row => row.email === email);
  if (exact.length) return uniqueNames(exact);

  const localPart = email.split('@')[0];
  const aliases = [person.swarmUsername, person.assignee].flatMap(value => value?.trim() ? [value.trim().toLowerCase()] : []);
  for (const names of [aliases, [localPart, localPart + '.pin']]) {
    const matches = accounts.filter(row => names.includes(row.name.toLowerCase()));
    if (!matches.length) continue;
    return matches.some(row => !row.email || /@[^@.\s]+$/u.test(row.email)) ? uniqueNames(matches) : [];
  }
  return [];
}

export function swarmReviewerLookup(email: string, username?: string) {
  const name = username?.trim();
  return name && swarmUsername.test(name) ? name : emailReviewerPrefix + email;
}

async function resolveSwarmReviewers(values: string[], deps: SwarmClientDeps) {
  const names = values.filter(value => !value.startsWith(emailReviewerPrefix));
  const emails = values.filter(value => value.startsWith(emailReviewerPrefix)).map(value => value.slice(emailReviewerPrefix.length).toLowerCase());
  if (!emails.length) return names;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<P4Record[]>(resolve => { timer = setTimeout(() => resolve([]), 3_000); });
  let users: P4Record[] = [];
  try {
    users = await Promise.race([deps.run(['users']).catch(() => []), deadline]);
  } catch { deps.signal?.throwIfAborted(); }
  finally { clearTimeout(timer); }
  deps.signal?.throwIfAborted();
  let unresolved = 0;
  for (const email of emails) {
    const matches = matchSwarmReviewer(users, { email });
    if (matches.length === 1) names.push(matches[0]);
    else unresolved++;
  }
  if (unresolved) log.warn('Swarm reviewer email lookup unresolved', { count: unresolved });
  return [...new Set(names)];
}

async function readSwarmConnection(deps: SwarmReadContext) {
  deps.signal?.throwIfAborted();
  const [info] = await deps.run(['info']);
  deps.signal?.throwIfAborted();
  const user = info?.userName;
  const server = info?.serverAddress;
  if (!user || /[:\s\p{Cc}]/u.test(user) || !server) throw new Error('Unable to verify the current P4 account for Swarm');
  let ticket: string | undefined;
  try {
    ticket = currentTicket(await deps.run(['tickets']), user, [info.configuredP4Port, server, info['serverLicense-ip'], info.proxyAddress]);
  }
  catch { deps.signal?.throwIfAborted(); }
  deps.signal?.throwIfAborted();
  if (!ticket) throw new Error('Swarm requires a current P4 ticket for this server. Run p4 login and retry');
  const origin = configuredOrigin(await deps.run(['property', '-l']));
  const authorization = 'Basic ' + Buffer.from(user + ':' + ticket).toString('base64');
  return { origin, authorization, ticket };
}

async function fetchReviewState(id: string, { origin, authorization, ticket }: Awaited<ReturnType<typeof readSwarmConnection>>,
  fetchReview: typeof fetch, signal: AbortSignal, expected?: { changelist: number; reviewUrl?: string }): Promise<SwarmReviewState | null> {
  signal.throwIfAborted();
  if (expected?.reviewUrl && expected.reviewUrl !== origin + '/reviews/' + id) return null;
  const fields = expected ? 'id,state,pending,changes,commits' : 'id,state,pending';
  const response = await fetchReview(origin + '/api/v9/reviews/' + id + '?fields=' + fields, {
    method: 'GET', headers: { Authorization: authorization, Accept: 'application/json' }, redirect: 'error', signal,
  });
  if (!response.ok) {
    if (response.status === 404 || response.status === 410) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    throw await swarmResponseError(response, 'GET /api/v9/reviews/' + id, ticket);
  }
  const review = reviewRecord(await response.json());
  if (numericId(review?.id) !== id) return null;
  if (expected && (!Array.isArray(review?.changes) ||
      !review.changes.some(change => numericId(change) === String(expected.changelist)) ||
      !Array.isArray(review.commits) || review.commits.length)) return null;
  const state = typeof review?.state === 'string' && /^[a-z][a-z0-9_:-]{0,31}$/iu.test(review.state) ? review.state : undefined;
  const pending = typeof review?.pending === 'boolean' ? review.pending : undefined;
  return state === undefined && pending === undefined ? null : { ...(state !== undefined ? { state } : {}), ...(pending !== undefined ? { pending } : {}) };
}

export function readSwarmReviewState(reviewId: string, ctx: SwarmReadContext): Promise<SwarmReviewState | null> {
  const id = numericId(reviewId);
  if (!id) return Promise.resolve(null);
  return withinSwarmStateDeadline(ctx.signal, async signal =>
    fetchReviewState(id, await readSwarmConnection({ ...ctx, signal }), ctx.fetch ?? fetch, signal));
}

export async function assertSwarmReviewOpen(reviewId: string, ctx: SwarmReadContext,
  connection?: Awaited<ReturnType<typeof readSwarmConnection>>,
  expected?: { changelist: number; reviewUrl?: string }): Promise<void> {
  const id = numericId(reviewId);
  if (!id) throw new P4CliDiagnostic('Invalid existing Swarm review ID');
  const conn = connection ?? await readSwarmConnection(ctx);
  ctx.signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(swarmHttpTimeoutMs);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  let state: SwarmReviewState | null;
  try {
    state = await fetchReviewState(id, conn, ctx.fetch ?? fetch, signal, expected);
    signal.throwIfAborted();
  } catch (error) {
    ctx.signal?.throwIfAborted();
    if (error instanceof P4CliDiagnostic) throw error;
    throw swarmRequestError(error, 'GET /api/v9/reviews/' + id, timeout.aborted, 'preflight');
  }
  if (state?.pending !== true || !state.state || terminalStates.has(state.state.toLowerCase())) {
    throw new P4CliDiagnostic('The existing Swarm review is closed or unavailable. Create a new review instead');
  }
}

export async function ensureSwarmReview(input: SwarmReviewRequest, deps: SwarmClientDeps): Promise<{ reviewId: string; reviewUrl: string }> {
  const changelist = numericId(input.changelist);
  const existing = numericId(input.existingReviewId);
  if (!changelist || (input.existingReviewId !== undefined && !existing)) throw new Error('Invalid Swarm review or changelist ID');
  const requestedReviewers = validateSwarmReviewers(input.reviewers);
  const connection = await readSwarmConnection(deps);
  const { origin, authorization, ticket } = connection;

  async function request(route: string, body?: URLSearchParams | string, readBody = true, method = body === undefined ? 'GET' : 'POST'): Promise<unknown> {
    if (body !== undefined) await deps.beforeWrite();
    deps.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(swarmHttpTimeoutMs);
    const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
    try {
      const response = await (deps.fetch ?? fetch)(origin + route, {
        method, headers: {
          Authorization: authorization, Accept: 'application/json',
          ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        }, body, redirect: 'error', signal,
      });
      if (!response.ok) throw await swarmResponseError(response, route, ticket);
      if (!readBody) {
        await response.body?.cancel().catch(() => {});
        return undefined;
      }
      return await response.json();
    } catch (error) {
      deps.signal?.throwIfAborted();
      if (error instanceof SwarmResponseError) throw error;
      throw swarmRequestError(error, route, timeout.aborted, body === undefined ? 'preflight' : 'publish');
    }
  }

  const includesChange = (review: Record<string, unknown> | undefined) =>
    Array.isArray(review?.changes) && review.changes.some(change => numericId(change) === changelist);
  async function readReview(id: string) {
    const payload = await request('/api/v9/reviews/' + id);
    const review = reviewRecord(payload);
    if (numericId(review?.id) !== id || !Array.isArray(review?.changes)) throw new Error('Unable to verify the Swarm review changelist');
    return review;
  }

  async function findReview() {
    const query = new URLSearchParams();
    query.append('change[]', changelist!);
    for (const field of ['id', 'changes']) query.append('fields[]', field);
    const matches = new Set<string>();
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let detailCount = 0;
    for (let page = 0; page < maxSearchPages; page++) {
      const result = record(await request('/api/v9/reviews?' + query));
      const data = record(result?.data);
      const listed = result?.reviews ?? data?.reviews;
      if (!Array.isArray(listed) || listed.length > maxReviewCandidates) throw new Error('Unable to verify Swarm review search results');
      for (const entry of listed) {
        const candidate = record(entry);
        const id = numericId(candidate?.id);
        if (!id) throw new Error('Swarm review search returned an invalid review ID');
        if (seen.has(id)) continue;
        seen.add(id);
        if (!Array.isArray(candidate?.changes) && ++detailCount > maxReviewDetails) throw new Error('Unable to verify Swarm review search results');
        const details = Array.isArray(candidate?.changes) ? candidate : await readReview(id);
        if (includesChange(details)) matches.add(id);
      }
      if (matches.size > 1) throw new Error('Multiple Swarm reviews contain the same changelist');
      if (matches.size === 1) return [...matches][0];
      const cursor = result?.lastSeen ?? data?.lastSeen;
      if (!listed.length || cursor == null || cursor === '') return undefined;
      const next = numericId(cursor);
      if (!next || cursors.has(next)) throw new Error('Unable to verify Swarm review search results');
      cursors.add(next);
      query.set('lastSeen', next);
    }
    throw new Error('Unable to verify Swarm review search results');
  }

  const reviewers = await resolveSwarmReviewers(requestedReviewers, deps);
  let id = existing;
  if (id) {
    await assertSwarmReviewOpen(id, deps, connection);
    await request('/api/v9/reviews/' + id + '/changes/', new URLSearchParams({ change: changelist, mode: 'replace' }), false);
    if (!includesChange(await readReview(id))) throw new Error('Swarm did not associate the changelist with the original review');
  } else {
    id = await findReview();
    if (!id) {
      const form = new URLSearchParams({ change: changelist, description: input.description });
      for (const reviewer of reviewers) form.append('reviewers[]', reviewer);
      try {
        const review = reviewRecord(await request('/api/v9/reviews/', form));
        id = numericId(review?.id);
        if (!id || (!includesChange(review) && !includesChange(await readReview(id)))) throw new Error('Swarm did not confirm a review for this changelist');
      } catch (error) {
        deps.signal?.throwIfAborted();
        if (error instanceof SwarmResponseError && (error.status === 401 || error.status === 403)) throw error;
        id = await findReview().catch(() => undefined);
        deps.signal?.throwIfAborted();
        if (!id) throw error;
      }
    }
  }
  if (existing && input.updateDescription) {
    await request('/api/v9/reviews/' + id, JSON.stringify({ description: input.description }), false, 'PATCH');
  }
  if (reviewers.length) {
    const body = JSON.stringify({ participants: { users: Object.fromEntries(reviewers.map(name => [name, {}])) } });
    await request('/api/v11/reviews/' + id + '/participants', body, false).catch(error => {
      deps.signal?.throwIfAborted();
      log.warn('Swarm review participants update failed', toStructuredSubmitError(error, {
        code: 'SWARM_PARTICIPANTS_FAILED', layer: 'swarm', stage: 'publish', summary: 'Swarm participants update failed',
      }));
    });
    deps.signal?.throwIfAborted();
  }
  return { reviewId: id, reviewUrl: origin + '/reviews/' + id };
}
