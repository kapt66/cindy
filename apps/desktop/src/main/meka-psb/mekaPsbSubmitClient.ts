import { addAbortListener } from 'node:events';
import { z } from 'zod';
import { isMekaJiraKey } from '../../shared/mekaHostSubmit.js';
import {
  invalidateMekaPsbModelToken,
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaObject,
  mekaReadJson,
  mekaToken,
  readMekaPsbModelScope,
  readMekaPsbModelToken,
  requestMekaBearerJson,
  type MekaPsbModelAccessDeps,
  type MekaPsbModelScope,
} from './mekaPsbModelAccess.js';

const MEKA_PSB_SUBMIT_ROOT = '/api/submissions';
const MEKA_PSB_SUBMIT_JSON_BUDGET = 1_048_576;
const MEKA_PSB_SUBMIT_DEADLINE_MS = 30_000;
const MEKA_PSB_SUBMIT_MAX_ACTIVE = 8;

const mekaJiraKey = z.string().refine(isMekaJiraKey);
const mekaProvider = z.enum(['p4', 'gitlab']);
const mekaArtifactKind = z.enum(['p4_review', 'gitlab_mr']);
const mekaReviewMode = z.enum(['create', 'append']);
const mekaId = z.number().int().positive();
const mekaProviderStatus = z.enum(['configured', 'unconfigured', 'unavailable']);
const mekaDisposition = z.enum(['todo', 'in_progress', 'done', 'unknown']);
const mekaSelectionFields = {
  reviewSelection: mekaReviewMode.optional(),
  targetArtifactId: z.string().min(1).max(200).optional(),
};

const mekaPsbListInput = z.object({
  q: z.string().max(200).optional(),
  provider: mekaProvider.optional(),
  assignee: z.string().max(200).optional(),
  review: z.enum(['has', 'none']).optional(),
  stale: z.boolean().optional(),
  page: mekaId.optional(),
  pageSize: mekaId.max(100).optional(),
});
const mekaPsbEnsureInput = z.object({
  jiraKey: mekaJiraKey,
  projectKey: z.string().min(1).max(64).optional(),
  title: z.string().min(1).max(500).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  provider: mekaProvider.optional(),
  repoKey: z.string().min(1).max(300).optional(),
  targetBranch: z.string().max(200).optional(),
  externalId: z.string().min(1).max(200).optional(),
  sourceBranch: z.string().max(300).optional(),
  changeList: mekaId.optional(),
  ...mekaSelectionFields,
}).refine((input) => input.reviewSelection !== 'append' || Boolean(input.targetArtifactId));
const mekaPsbArtifactInput = z.object({
  kind: mekaArtifactKind,
  provider: mekaProvider,
  repoKey: z.string().min(1).max(300),
  unitKey: z.string().max(100).optional(),
  externalId: z.string().min(1).max(200),
  externalUrl: z.string().max(1000).optional(),
  sourceBranch: z.string().max(300).optional(),
  targetBranch: z.string().max(300).optional(),
  headSha: z.string().max(64).optional(),
  changeList: mekaId.optional(),
  reviewId: mekaId.optional(),
  expectedState: z.string().max(100).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  reviewers: z.array(z.string().min(3).max(200)).max(20).optional(),
  ...mekaSelectionFields,
}).refine((input) => (input.provider === 'p4') === (input.kind === 'p4_review')
  && (input.reviewSelection !== 'append' || Boolean(input.targetArtifactId)));

// Keep only fields consumed by the submission domain. The PSB API may add fields independently.
const mekaPsbPerson = z.object({
  id: mekaId,
  name: z.string(),
  email: z.string(),
  disciplines: z.array(z.string()).optional(),
});
const mekaPsbAuthMe = z.discriminatedUnion('signedIn', [
  z.object({ authEnabled: z.boolean(), signedIn: z.literal(true), person: mekaPsbPerson }),
  z.object({ authEnabled: z.boolean(), signedIn: z.literal(false), person: z.null() }),
]);
const mekaPsbCapabilities = z.object({
  jira: mekaProviderStatus,
  p4: mekaProviderStatus,
  gitlab: mekaProviderStatus,
  syncEnabled: z.boolean(),
  version: z.string().optional(),
  host: z.string().optional(),
  env: z.string().optional(),
  contract: z.object({
    version: mekaId,
    ensure: z.object({
      targetIdentity: z.boolean(),
      nextActionSource: z.string(),
      reviewCandidates: z.boolean().optional(),
    }).optional(),
    links: z.object({
      singleUnitKey: z.boolean().optional(),
      reviewers: z.boolean().optional(),
      multipleActiveReviews: z.boolean().optional(),
    }).optional(),
  }).optional(),
});
const mekaPsbArtifact = z.object({
  id: z.string(),
  kind: mekaArtifactKind,
  provider: mekaProvider,
  repoKey: z.string(),
  unitKey: z.string(),
  externalId: z.string(),
  externalUrl: z.string(),
  title: z.string(),
  sourceBranch: z.string().nullable(),
  targetBranch: z.string().nullable(),
  headSha: z.string().nullable(),
  reviewId: mekaId.nullable(),
  changeList: mekaId.nullable(),
  state: z.string(),
  active: z.boolean(),
  committed: z.boolean(),
  lastError: z.string().nullable(),
  lastObservedAt: z.number().int().nonnegative(),
  providerStateKnown: z.boolean().optional(),
  reviewers: z.array(z.string()).optional(),
  providerUpdatedAt: z.number().nullable().optional(),
});
const mekaPsbNextAction = z.object({
  mode: z.enum(['create', 'append', 'reuse', 'choose', 'none', 'blocked']),
  reason: z.string(),
  kind: mekaArtifactKind.nullable(),
  provider: mekaProvider.nullable(),
  repoKey: z.string().nullable(),
  targetBranch: z.string().nullable(),
  artifactId: z.string().nullable(),
  externalId: z.string().nullable(),
  externalUrl: z.string().nullish(),
  sourceBranch: z.string().nullable(),
  changeList: mekaId.nullish(),
  candidates: z.array(z.object({
    artifactId: z.string(),
    provider: mekaProvider,
    repoKey: z.string(),
    unitKey: z.string(),
    externalId: z.string(),
    externalUrl: z.string(),
    title: z.string(),
    sourceBranch: z.string().nullable(),
    targetBranch: z.string().nullable(),
    reviewId: mekaId.nullable(),
    changeList: mekaId.nullable(),
    state: z.string(),
    active: z.boolean(),
    appendable: z.boolean(),
    appendBlockedReason: z.string().nullable(),
    reviewers: z.array(z.string()),
    updatedAt: z.number(),
  })).optional(),
});
const mekaPsbSubmission = z.object({
  id: z.string(),
  jiraKey: mekaJiraKey,
  jira: z.object({
    key: mekaJiraKey,
    summary: z.string(),
    url: z.string().nullable(),
    status: z.string(),
    statusCategory: mekaDisposition,
    error: z.string().nullable(),
    observedAt: z.number().int().nonnegative().nullable(),
  }),
  artifacts: z.array(mekaPsbArtifact),
  nextAction: mekaPsbNextAction,
  stale: z.boolean(),
  updatedAt: z.number(),
});
const mekaPsbList = z.object({
  items: z.array(mekaPsbSubmission).max(100),
  page: z.object({
    index: mekaId, size: mekaId, total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(), hasMore: z.boolean(),
  }),
  capabilities: mekaPsbCapabilities,
});
const mekaPsbJiraSearchFields = {
  projectKey: z.string(),
  items: z.array(z.object({
    key: mekaJiraKey,
    summary: z.string(),
    status: z.string(),
    statusCategory: mekaDisposition,
    issueType: z.string(),
    assignee: z.string().nullable(),
    url: z.string().nullable(),
    tracked: z.boolean(),
    stale: z.boolean().optional(),
  })),
};
const mekaPsbJiraSearch = z.discriminatedUnion('source', [
  z.object({ ...mekaPsbJiraSearchFields, source: z.literal('live'), degradedReason: z.string().min(1).optional() }),
  z.object({ ...mekaPsbJiraSearchFields, source: z.literal('cache'), degradedReason: z.string().min(1) }),
]).transform((result) => ({
  ...result,
  degradedReason: result.degradedReason ?? null,
  items: result.items.map((item) => ({ ...item, stale: result.source === 'cache' || item.stale === true })),
}));
const mekaPsbReviewers = z.object({
  items: z.array(mekaPsbPerson.refine((person) => person.disciplines?.includes('program') === true)),
});
const mekaPsbEnsure = z.object({ submission: mekaPsbSubmission, nextAction: mekaPsbNextAction });
const mekaPsbRegistration = mekaPsbEnsure.extend({ artifact: mekaPsbArtifact });

export type MekaPsbSubmitClientDeps = MekaPsbModelAccessDeps;
export type MekaPsbSubmitListParams = z.input<typeof mekaPsbListInput>;
export type MekaPsbEnsureSubmissionInput = z.input<typeof mekaPsbEnsureInput>;
export type MekaPsbRegisterArtifactInput = z.input<typeof mekaPsbArtifactInput>;
export type MekaPsbSubmission = z.output<typeof mekaPsbSubmission>;
export type MekaPsbSubmissionCapabilities = z.output<typeof mekaPsbCapabilities>;
/** Main-only account identity captured at confirmation. Contains no signing material. */
export interface MekaPsbSubmitScope {
  readonly dataOwnerId: string;
  readonly ownerGeneration: number;
  readonly membershipId: string;
  readonly orgSlug: string;
  readonly origin: string;
}
export type MekaPsbSubmitFailureCode =
  | 'identity_unavailable' | 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited'
  | 'bad_request' | 'unavailable' | 'invalid_response';
export type MekaPsbSubmitResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: MekaPsbSubmitFailureCode; outcomeKnown: boolean; status?: number };

function mekaPsbFailure(code: MekaPsbSubmitFailureCode, outcomeKnown = true, status?: number) {
  return { ok: false, code, outcomeKnown, ...(status === undefined ? {} : { status }) } as const;
}

async function mekaPsbBeforeAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => { listener = addAbortListener(signal, () => reject(signal.reason)); }),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

function mekaPsbHasSafeData(value: unknown, token: string): boolean {
  const pending = [value];
  let remaining = 100_000;
  while (pending.length) {
    if (--remaining < 0) return false;
    const entry = pending.pop();
    if (typeof entry === 'string' && entry.includes(token)) return false;
    if (!entry || typeof entry !== 'object') continue;
    for (const [key, child] of Object.entries(entry)) {
      if (key.includes(token) || /^(?:__proto__|constructor|prototype)$/i.test(key)) return false;
      pending.push(child);
    }
  }
  return true;
}

function mekaPsbScopeOf(scope: MekaPsbModelScope): MekaPsbSubmitScope | null {
  const { dataOwnerId, ownerGeneration } = scope.auth;
  if (!dataOwnerId) return null;
  return {
    dataOwnerId, ownerGeneration, membershipId: scope.membershipId, orgSlug: scope.orgSlug, origin: scope.origin,
  };
}

function mekaPsbScopesMatch(current: MekaPsbSubmitScope, expected: MekaPsbSubmitScope): boolean {
  return current.dataOwnerId === expected.dataOwnerId && current.ownerGeneration === expected.ownerGeneration
    && current.membershipId === expected.membershipId && current.orgSlug === expected.orgSlug
    && current.origin === expected.origin;
}

function mekaNormalizeRepoKey(repoKey: string, provider: 'p4' | 'gitlab'): string {
  const normalized = repoKey.trim().replace(/\/+$/, '');
  const prefix = provider + ':';
  const path = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized;
  return prefix + (provider === 'gitlab' ? path.replace(/^\/+/, '') : path);
}

function mekaPsbArtifactMatches(
  artifact: z.output<typeof mekaPsbArtifact>,
  input: MekaPsbRegisterArtifactInput,
): boolean {
  if (artifact.kind !== input.kind || artifact.provider !== input.provider
      || (input.reviewSelection === 'append' && artifact.id !== input.targetArtifactId)) return false;
  const requestedRepo = mekaNormalizeRepoKey(input.repoKey, input.provider);
  const reportedRepo = mekaNormalizeRepoKey(artifact.repoKey, input.provider);
  if (input.provider === 'p4') {
    const reviewId = Number(input.externalId);
    return Number.isSafeInteger(reviewId) && reviewId > 0
      && artifact.externalId === String(reviewId) && requestedRepo === reportedRepo;
  }

  // PSB responds with gitlab:<host>/<project>!<iid> and accepts the original project path without its host.
  const hostSeparator = reportedRepo.indexOf('/');
  if (hostSeparator <= 'gitlab:'.length || hostSeparator === reportedRepo.length - 1) return false;
  const repoAlias = 'gitlab:' + reportedRepo.slice(hostSeparator + 1);
  const iid = Number(input.externalId.slice(input.externalId.lastIndexOf('!') + 1));
  return Number.isSafeInteger(iid) && iid > 0
    && (requestedRepo === reportedRepo || requestedRepo === repoAlias)
    && artifact.externalId === `${reportedRepo}!${iid}`;
}

export function createMekaPsbSubmitClient(deps: MekaPsbSubmitClientDeps) {
  let active = 0;
  const mekaReadScope = () => {
    try { return readMekaPsbModelScope(deps); }
    catch { return null; }
  };
  const captureScope = (): MekaPsbSubmitScope | null => {
    const scope = mekaReadScope();
    if (!scope || !('key' in scope)) return null;
    const captured = mekaPsbScopeOf(scope);
    return captured ? Object.freeze(captured) : null;
  };

  async function mekaRequest<T>(
    path: string,
    schema: z.ZodType<T>,
    options: {
      signal?: AbortSignal;
      query?: URLSearchParams;
      matches?: (data: T) => boolean;
    } & (
      | { method?: 'GET'; expectedScope?: MekaPsbSubmitScope; body?: never }
      | { method: 'POST'; expectedScope: MekaPsbSubmitScope; body?: object }
    ) = {},
  ): Promise<MekaPsbSubmitResult<T>> {
    const scopeRequired = options.method === 'POST' || options.expectedScope !== undefined;
    const scope = mekaReadScope();
    if (!scope || !('key' in scope)) {
      return mekaPsbFailure(scope?.stage === 'psb' && !scopeRequired ? 'unavailable' : 'identity_unavailable');
    }
    const captured = mekaPsbScopeOf(scope);
    if (!captured || (scopeRequired
        && (!options.expectedScope || !mekaPsbScopesMatch(captured, options.expectedScope)))) {
      return mekaPsbFailure('identity_unavailable');
    }
    const mekaScopeCurrent = () => {
      const latest = mekaReadScope();
      const live = latest && 'key' in latest ? mekaPsbScopeOf(latest) : null;
      return live !== null && mekaPsbScopesMatch(live, captured);
    };
    if (options.signal?.aborted || active >= MEKA_PSB_SUBMIT_MAX_ACTIVE) return mekaPsbFailure('unavailable');
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(), MEKA_PSB_SUBMIT_DEADLINE_MS);
    timeout.unref();
    const signal = options.signal ? AbortSignal.any([deadline.signal, options.signal]) : deadline.signal;
    const method = options.method ?? 'GET';
    let writeDispatched = false;
    active += 1;
    try {
      const auth = await mekaPsbBeforeAbort(readMekaPsbModelToken(deps, scope), signal);
      if (!mekaScopeCurrent()) return mekaPsbFailure('identity_unavailable');
      if (!auth.ok) return mekaPsbFailure(auth.kind === 'unreachable' ? 'unavailable' : 'identity_unavailable');
      if (!mekaToken(auth.token) || signal.aborted) return mekaPsbFailure('unavailable');

      const url = new URL(path, scope.origin);
      if (url.origin !== scope.origin || url.pathname !== path) return mekaPsbFailure('bad_request');
      if (options.query) url.search = options.query.toString();
      const body = options.body === undefined ? undefined : JSON.stringify(options.body);
      const mekaFetch: typeof fetch = (resource, init) => {
        writeDispatched = method === 'POST';
        if (body === undefined) return deps.fetch(resource, init);
        const headers = new Headers(init?.headers);
        headers.set('content-type', 'application/json');
        return deps.fetch(resource, { ...init, headers, body });
      };
      const pending = requestMekaBearerJson(mekaFetch, url, method, auth.token, signal).then((response) => {
        if (signal.aborted) mekaCancelResponse(response);
        return response;
      });
      const response = await mekaPsbBeforeAbort(pending, signal);
      if (!mekaScopeCurrent() || signal.aborted) {
        mekaCancelResponse(response);
        return mekaPsbFailure(signal.aborted ? 'unavailable' : 'identity_unavailable', !writeDispatched);
      }
      const httpFailure = mekaBearerHttpFailure(response, url);
      if (httpFailure) {
        mekaCancelResponse(response);
        if (httpFailure === 'redirect') return mekaPsbFailure('invalid_response', !writeDispatched);
        const { status } = response;
        if (httpFailure === 'unauthorized') {
          invalidateMekaPsbModelToken(deps, scope);
          return mekaPsbFailure('unauthorized', true, status);
        }
        if (httpFailure === 'forbidden') return mekaPsbFailure('forbidden', true, status);
        // PSB can mutate before rejecting the remaining work (e.g. ensure creates the Jira row before nextAction).
        if (httpFailure === 'rate-limited') return mekaPsbFailure('rate_limited', !writeDispatched, status);
        if (status === 404) return mekaPsbFailure('not_found', !writeDispatched, status);
        if (status === 400 || status === 409 || status === 422) return mekaPsbFailure('bad_request', !writeDispatched, status);
        return mekaPsbFailure('unavailable', !writeDispatched, status);
      }
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        mekaCancelResponse(response);
        return mekaPsbFailure('invalid_response', !writeDispatched);
      }

      let json: unknown;
      try {
        json = await mekaPsbBeforeAbort(mekaReadJson(response, MEKA_PSB_SUBMIT_JSON_BUDGET), signal);
      } catch {
        if (!mekaScopeCurrent()) return mekaPsbFailure('identity_unavailable', !writeDispatched);
        return mekaPsbFailure(signal.aborted ? 'unavailable' : 'invalid_response', !writeDispatched);
      }
      if (!mekaScopeCurrent()) return mekaPsbFailure('identity_unavailable', !writeDispatched);
      if (signal.aborted) return mekaPsbFailure('unavailable', !writeDispatched);
      if (!mekaPsbHasSafeData(json, auth.token)) return mekaPsbFailure('invalid_response', !writeDispatched);
      const data = schema.safeParse(mekaObject(json)?.data);
      if (!data.success || (options.matches && !options.matches(data.data))) {
        return mekaPsbFailure('invalid_response', !writeDispatched);
      }
      return { ok: true, data: data.data };
    } catch {
      return mekaPsbFailure(mekaScopeCurrent() ? 'unavailable' : 'identity_unavailable', !writeDispatched);
    } finally {
      clearTimeout(timeout);
      active -= 1;
    }
  }

  const mekaMatchesJira = (jiraKey: string) => (submission: MekaPsbSubmission) =>
    submission.jiraKey === jiraKey && submission.jira.key === jiraKey;

  return {
    captureScope,
    getAuthMe: (signal?: AbortSignal) => mekaRequest('/api/auth/me', mekaPsbAuthMe, { signal }),
    getCapabilities: (signal?: AbortSignal) => mekaRequest(MEKA_PSB_SUBMIT_ROOT + '/capabilities', mekaPsbCapabilities, { signal }),
    async getSubmission(jiraKey: string, signal?: AbortSignal, expectedScope?: MekaPsbSubmitScope) {
      if (!isMekaJiraKey(jiraKey)) return mekaPsbFailure('bad_request');
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT + '/' + jiraKey, mekaPsbSubmission, {
        signal, expectedScope, matches: mekaMatchesJira(jiraKey),
      });
    },
    async listSubmissions(params: MekaPsbSubmitListParams = {}, signal?: AbortSignal) {
      const parsed = mekaPsbListInput.safeParse(params);
      if (!parsed.success) return mekaPsbFailure('bad_request');
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(parsed.data)) if (value !== undefined) query.set(key, String(value));
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT, mekaPsbList, { signal, query });
    },
    async searchJiraIssues(query: string = '', signal?: AbortSignal) {
      if (typeof query !== 'string' || query.length > 100) return mekaPsbFailure('bad_request');
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT + '/jira/issues', mekaPsbJiraSearch, {
        signal, query: new URLSearchParams(query ? { q: query } : {}),
      });
    },
    listProgramReviewers: (signal?: AbortSignal) => mekaRequest('/api/people', mekaPsbReviewers, {
      signal, query: new URLSearchParams({ discipline: 'program' }),
    }),
    async ensureSubmission(
      input: MekaPsbEnsureSubmissionInput, signal: AbortSignal | undefined, expectedScope: MekaPsbSubmitScope,
    ) {
      const parsed = mekaPsbEnsureInput.safeParse(input);
      if (!parsed.success) return mekaPsbFailure('bad_request');
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT, mekaPsbEnsure, {
        signal, expectedScope, method: 'POST', body: { ...parsed.data, clientContractVersion: 3 },
        matches: ({ submission }) => mekaMatchesJira(parsed.data.jiraKey)(submission),
      });
    },
    async registerArtifact(
      jiraKey: string, input: MekaPsbRegisterArtifactInput, signal: AbortSignal | undefined, expectedScope: MekaPsbSubmitScope,
    ) {
      const parsed = mekaPsbArtifactInput.safeParse(input);
      if (!isMekaJiraKey(jiraKey) || !parsed.success) return mekaPsbFailure('bad_request');
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT + '/' + jiraKey + '/artifacts', mekaPsbRegistration, {
        signal, expectedScope, method: 'POST', body: parsed.data,
        matches: ({ submission, artifact }) => mekaMatchesJira(jiraKey)(submission)
          && mekaPsbArtifactMatches(artifact, parsed.data),
      });
    },
    async refreshSubmission(jiraKey: string, signal: AbortSignal | undefined, expectedScope: MekaPsbSubmitScope) {
      if (!isMekaJiraKey(jiraKey)) return mekaPsbFailure('bad_request');
      return mekaRequest(MEKA_PSB_SUBMIT_ROOT + '/' + jiraKey + '/refresh', mekaPsbSubmission, {
        signal, expectedScope, method: 'POST', matches: mekaMatchesJira(jiraKey),
      });
    },
  };
}

export type MekaPsbSubmitClient = ReturnType<typeof createMekaPsbSubmitClient>;
