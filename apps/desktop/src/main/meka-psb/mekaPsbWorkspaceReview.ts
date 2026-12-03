import { createHash } from 'node:crypto';
import type {
  MekaWorkspaceP4ReviewResult,
  MekaWorkspaceReviewFailure,
  MekaWorkspaceReviewLink,
  MekaWorkspaceReviewQuery,
  MekaWorkspaceReviewReadResult,
} from '../../shared/meka-workspace-review.js';
import {
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaObject,
  mekaReadJson,
  mekaToken,
  readMekaPsbModelScope,
  readMekaPsbModelToken,
  requestMekaBearerJson,
  type MekaPsbModelAccessDeps,
} from './mekaPsbModelAccess.js';

const MEKA_PSB_WORKSPACE_REVIEW_PATH = '/api/submissions/workspace-review';
const mekaReviewFail = (reason: MekaWorkspaceReviewFailure): MekaWorkspaceReviewReadResult => ({ kind: 'failure', reason });

function mekaShortText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;
}

function mekaPositiveId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function mekaP4DepotPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1024 || !value.startsWith('//') || value.includes('...')) return false;
  const parts = value.slice(2).split('/');
  return parts.length >= 2 && parts.every((part) => /^[A-Za-z0-9_.() -]+$/.test(part) &&
    part === part.trim() && part !== '.' && part !== '..' && !part.endsWith('.'));
}

const mekaP4Sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
type MekaP4ManifestRow = readonly [string, 'add' | 'edit' | 'delete', 'text' | 'binary', number | null, string | null];

function readMekaP4Revision(data: Record<string, unknown> | null): MekaWorkspaceReviewReadResult {
  if (data?.kind === 'unavailable') {
    const reason = data.reason;
    if (reason === 'not-configured' || reason === 'not-authorized' || reason === 'not-linked' ||
        reason === 'approval-unverified' || reason === 'shelf-incomplete' || reason === 'target-mismatch' ||
        reason === 'revision-mismatch' || reason === 'unavailable') return { kind: 'p4-unavailable', reason };
  }
  if (typeof data?.tracked === 'boolean' && Array.isArray(data.links) && data.kind === undefined) {
    return mekaReviewFail('unsupported');
  }
  if (data?.kind !== 'preview' || data.canApply !== false || !mekaP4DepotPath(data.depot) ||
      !mekaP4Sha(data.manifestSha256) || !mekaPositiveId(data.checkoutId) ||
      !Array.isArray(data.files) || data.files.length === 0 || data.files.length > 256) return mekaReviewFail('unavailable');
  const reviewId = mekaPositiveId(data.reviewId);
  const reviewVersion = mekaPositiveId(data.reviewVersion);
  const shelfChange = mekaPositiveId(data.shelfChange);
  if (!reviewId || !reviewVersion || !shelfChange) return mekaReviewFail('unavailable');
  const depot = data.depot;
  const seen = new Set<string>();
  const entries: MekaP4ManifestRow[] = [];
  for (const item of data.files) {
    const row = mekaObject(item);
    if (!row) return mekaReviewFail('unavailable');
    const { depotFile, action, fileType, contentSha256 } = row;
    const baseRevision = action === 'add' ? null : mekaPositiveId(row.baseRevision);
    if (!mekaP4DepotPath(depotFile) || !depotFile.startsWith(depot + '/') || seen.has(depotFile.toLowerCase()) ||
        (action !== 'add' && action !== 'edit' && action !== 'delete') || (fileType !== 'text' && fileType !== 'binary') ||
        (action === 'add' ? row.baseRevision !== null : baseRevision === null) ||
        (action === 'delete' ? contentSha256 !== null : !mekaP4Sha(contentSha256))) return mekaReviewFail('unavailable');
    seen.add(depotFile.toLowerCase());
    entries.push([depotFile, action, fileType, baseRevision, mekaP4Sha(contentSha256) ? contentSha256 : null]);
  }
  entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (createHash('sha256').update(JSON.stringify(entries)).digest('hex') !== data.manifestSha256) return mekaReviewFail('unavailable');
  const preview: MekaWorkspaceP4ReviewResult = {
    kind: 'p4-preview', canApply: false, reviewId, reviewVersion, shelfChange, depot,
    files: entries.map(([depotFile, action]) => ({ depotFile, action })),
  };
  return preview;
}

function readMekaLink(value: unknown): MekaWorkspaceReviewLink | null {
  const raw = mekaObject(value);
  const id = mekaShortText(raw?.id, 128);
  const title = mekaShortText(raw?.title, 512);
  const repoKey = mekaShortText(raw?.repoKey, 512);
  if (!raw || !id || title === null || !repoKey) return null;
  if (raw.kind === 'p4') {
    const reviewId = mekaPositiveId(raw.reviewId);
    return reviewId ? { id, title, repoKey, kind: 'p4', reviewId, shelfRevision: null, depot: null } : null;
  }
  if (raw.kind !== 'git') return null;
  const iid = mekaPositiveId(raw.iid);
  const sha = (value: unknown) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)
    ? value.toLowerCase() : null;
  const baseSha = sha(raw.baseSha);
  const headSha = sha(raw.headSha);
  const valid = baseSha !== null && headSha !== null && baseSha.length === headSha.length && baseSha !== headSha;
  return iid ? { id, title, repoKey, kind: 'git', iid, baseSha: valid ? baseSha : null, headSha: valid ? headSha : null } : null;
}

export function createMekaPsbWorkspaceReviewReader(deps: MekaPsbModelAccessDeps) {
  return async (
    projectKey: string,
    input: MekaWorkspaceReviewQuery,
    cancelSignal: AbortSignal,
  ): Promise<MekaWorkspaceReviewReadResult> => {
    if (!/^[A-Z][A-Z0-9_]{0,47}$/.test(projectKey)) return mekaReviewFail('not-configured');
    const scope = readMekaPsbModelScope(deps);
    if (!('key' in scope)) return mekaReviewFail('not-authorized');
    const signal = AbortSignal.any([cancelSignal, AbortSignal.timeout(8_000)]);
    const current = () => {
      const latest = readMekaPsbModelScope(deps);
      return 'key' in latest && latest.key === scope.key;
    };
    const cancelled = () => mekaReviewFail(cancelSignal.aborted || !current() ? 'cancelled' : 'unavailable');
    const belongsToProject = (key: string) => key.startsWith(projectKey + '-') && /^[0-9]{1,15}$/.test(key.slice(projectKey.length + 1));
    if (input.kind !== 'jira' && !belongsToProject(input.jiraKey)) return mekaReviewFail('not-configured');
    const url = new URL(MEKA_PSB_WORKSPACE_REVIEW_PATH + (input.kind === 'jira'
      ? '/jira' : '/links/' + encodeURIComponent(input.jiraKey)), scope.origin);
    url.searchParams.set('projectKey', projectKey);
    if (input.kind === 'jira') url.searchParams.set('q', input.query);
    else if (input.linkId !== undefined) url.searchParams.set('linkId', input.linkId);
    if (input.kind === 'p4-revision') url.searchParams.set('p4Revision', '1');
    try {
      if (signal.aborted) return cancelled();
      const token = await readMekaPsbModelToken(deps, scope);
      if (signal.aborted || !current()) return cancelled();
      if (!token.ok || !mekaToken(token.token)) return mekaReviewFail('not-authorized');
      const response = await requestMekaBearerJson(deps.fetch, url, 'GET', token.token, signal);
      const failure = mekaBearerHttpFailure(response, url);
      if (signal.aborted || !current() || failure) {
        mekaCancelResponse(response);
        if (signal.aborted || !current()) return cancelled();
        if (failure === 'unauthorized' || failure === 'forbidden') return mekaReviewFail('not-authorized');
        if (failure !== 'redirect' && response.status === 404) return mekaReviewFail('unsupported');
        if (failure !== 'redirect' && response.status === 400) return mekaReviewFail('not-configured');
        return mekaReviewFail('unavailable');
      }
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        mekaCancelResponse(response);
        return mekaReviewFail('unavailable');
      }
      const data = mekaObject(mekaObject(await mekaReadJson(response, input.kind === 'p4-revision' ? 393_216 : 131_072))?.data);
      if (signal.aborted || !current()) return cancelled();
      if (input.kind === 'p4-revision') return readMekaP4Revision(data);
      if (input.kind === 'jira' && Array.isArray(data?.issues) && data.issues.length <= 20) {
        const issues = data.issues.flatMap((item) => {
          const raw = mekaObject(item);
          const key = mekaShortText(raw?.key, 64);
          const summary = mekaShortText(raw?.summary, 512);
          return key && summary !== null && belongsToProject(key) ? [{ key, summary }] : [];
        });
        return issues.length === data.issues.length ? { kind: 'jira', issues } : mekaReviewFail('unavailable');
      }
      if (input.kind === 'links' && typeof data?.tracked === 'boolean' && Array.isArray(data.links) && data.links.length <= 100) {
        const links = data.links.map(readMekaLink).filter((link) => link !== null);
        return links.length === data.links.length && new Set(links.map((link) => link.id)).size === links.length &&
          (input.linkId === undefined || links.every((link) => link.id === input.linkId))
          ? { kind: 'links', tracked: data.tracked, links }
          : mekaReviewFail('unavailable');
      }
      return mekaReviewFail('unavailable');
    } catch {
      return cancelled();
    }
  };
}
