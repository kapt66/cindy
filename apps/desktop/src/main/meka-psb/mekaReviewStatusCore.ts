import { SubmitError, redactSubmitCredentials } from '../../shared/meka-submit-error.js';
import { existingMekaSubmitReceipt } from '@cindy/maker-shared/meka-submit-receipt';
import type { MekaReviewLookupInput } from '../mcp-integrations/mekaVcsMcpCore.js';
import { mekaObject } from './mekaPsbModelAccess.js';

type StatusInput = Pick<MekaReviewLookupInput, 'runId' | 'jiraKey' | 'projectKey' | 'repoKey' | 'externalId' | 'query' | 'includeHistory' | 'limit' | 'offset' | 'showReceipt'>;
type ReviewRun = Record<string, unknown>;
const runsPath = '/api/auto-review/runs';

function statusError(code: string, summary: string, layer: 'psb' | 'scope_policy') {
  return new SubmitError({ code, summary, layer, stage: 'discover', recoverable: true, recoveryStrategy: 'user_action', suggestedActions: [] });
}

function externalId(run: ReviewRun) {
  const id = run.externalId ?? run.swarmReviewId ?? run.reviewId ?? mekaObject(run.externalReview)?.mergeRequestIid ?? run.mergeRequestIid;
  return typeof id === 'number' || typeof id === 'string' ? String(id) : undefined;
}

function matchesExternalId(run: ReviewRun, expected: string): boolean {
  const external = mekaObject(run.externalReview);
  return [run.externalId, run.swarmReviewId, run.reviewId, external?.mergeRequestIid, run.mergeRequestIid,
    run.clNumber, mekaObject(run.externalP4Review)?.changelist, external?.changelist]
    .some(id => (typeof id === 'string' || typeof id === 'number') && String(id) === expected);
}

function matchesRepoKey(actual: unknown, expected: string | undefined): boolean {
  if (!expected || actual === expected) return true;
  if (typeof actual !== 'string' || (actual.includes(':') && expected.includes(':'))) return false;
  return actual.replace(/^(?:gitlab|p4):/u, '') === expected.replace(/^(?:gitlab|p4):/u, '');
}

function text(value: unknown, max: number) {
  return typeof value === 'string' ? redactSubmitCredentials(value).slice(0, max) : undefined;
}

function reviewSummary(run: ReviewRun) {
  const external = mekaObject(run.externalReview);
  const ingest = mekaObject(run.upstreamIngest);
  return {
    id: text(run.id, 128),
    jiraKey: text(run.jiraKey, 80),
    targetType: text(run.targetType, 64),
    repoKey: text(run.repoKey, 512),
    externalId: text(externalId(run), 128),
    reviewUrl: text(run.reviewUrl, 1024),
    mrUrl: text(run.mrUrl ?? run.mergeRequestUrl ?? external?.mergeRequestUrl, 1024),
    submitTitle: text(run.submitTitle ?? run.displayTitle, 256),
    pipelineStage: text(run.pipelineStage, 64),
    requestedReviewers: Array.isArray(run.requestedReviewers)
      ? run.requestedReviewers.slice(0, 32).flatMap(email => text(email, 254) ?? []) : [],
    ownerEmail: text(run.ownerEmail, 254),
    createdAt: typeof run.createdAt === 'number' ? run.createdAt : text(run.createdAt, 40),
    updatedAt: typeof run.updatedAt === 'number' ? run.updatedAt : text(run.updatedAt, 40),
    needsTriage: run.needsTriage === true || ingest?.needsTriage === true || ingest?.ownerUnclaimed === true ||
      ingest?.jiraMissing === true || ingest?.reviewersMissing === true,
  };
}

export async function lookupMekaReviewStatus(input: StatusInput, request: (route: string) => Promise<unknown>,
  psbReviewUrl?: (jiraKey: string) => string) {
  const readDetail = async (id: string) => {
    const body = mekaObject(await request(runsPath + '/' + encodeURIComponent(id)));
    const run = mekaObject(body?.run);
    if (!body || !run) throw statusError('MEKA_REVIEW_UNAVAILABLE', 'PSB returned invalid review details.', 'psb');
    const receipt = input.showReceipt === true ? existingMekaSubmitReceipt(run, psbReviewUrl) : undefined;
    const { receipt: _upstreamReceipt, ...detail } = body;
    return { ...(receipt && { receipt: { ...receipt, showReceipt: true } }), ...detail, run };
  };
  if (input.runId) return { ...await readDetail(input.runId), syncStatus: 'synced' };
  if (!input.jiraKey && !input.repoKey && !input.projectKey) {
    throw statusError('MEKA_REVIEW_INVALID_INPUT', 'Status requires runId, jiraKey, repoKey or projectKey. Use repoKey to disambiguate externalId.', 'scope_policy');
  }

  const filter = new URLSearchParams();
  if (input.jiraKey) filter.set('jiraKey', input.jiraKey.toUpperCase());
  if (input.repoKey && (!input.externalId || input.repoKey.includes(':'))) filter.set('repoKey', input.repoKey);
  if (input.projectKey) filter.set('projectKey', input.projectKey.toUpperCase());
  const readPage = async (limit: number, offset: number, activeOnly: boolean) => {
    const query = new URLSearchParams(filter);
    query.set('limit', String(limit));
    query.set('offset', String(offset));
    if (activeOnly) query.set('activeOnly', 'true');
    const body = mekaObject(await request(runsPath + '?' + query));
    const total = mekaObject(body?.page)?.total;
    if (!Array.isArray(body?.items) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
      throw statusError('MEKA_REVIEW_UNAVAILABLE', 'PSB returned invalid review pagination.', 'psb');
    }
    const items = body.items.slice(0, limit).map((value: unknown) => mekaObject(value)).filter((row): row is ReviewRun => row !== null);
    return { items, total };
  };

  if (input.externalId) {
    filter.set('externalId', input.externalId);
    filter.set('q', input.query ?? input.externalId);
    const { items } = await readPage(10, 0, false);
    let id: string | undefined;
    for (const run of items) {
      if (!matchesExternalId(run, input.externalId) || !matchesRepoKey(run.repoKey, input.repoKey) || typeof run.id !== 'string') continue;
      if (id && id !== run.id) {
        throw statusError('MEKA_REVIEW_INVALID_INPUT', 'Multiple reviews match externalId. Specify repoKey or runId.', 'scope_policy');
      }
      id = run.id;
    }
    if (!id) return { syncStatus: 'pending', items: [] };
    const { run, ...details } = await readDetail(id);
    return { ...details, syncStatus: 'synced', items: [run] };
  }

  const offset = input.offset ?? 0;
  const activeOnly = input.includeHistory !== true;
  const [page, counts] = await Promise.all([readPage(input.limit ?? 20, offset, activeOnly), readPage(1, 0, !activeOnly)]);
  const items = page.items.map(reviewSummary);
  return {
    syncStatus: page.total ? 'synced' : 'pending',
    items,
    totalCount: activeOnly ? counts.total : page.total,
    activeCount: activeOnly ? page.total : counts.total,
    returnedCount: items.length,
    hasMore: offset + items.length < page.total,
  };
}
