import { readStructuredSubmitError, type StructuredSubmitError } from './meka-submit-error';

export const MEKA_WORKSPACE_GIT_REVIEW_PREVIEW = 'meka-workspace-git-review:preview';

export interface MekaWorkspaceGitReviewRequest {
  sessionId: string;
  jiraKey: string;
  linkId: string;
  targetId: string;
  submodulePath?: string;
}

type MekaWorkspaceGitReviewFailure = 'not-configured' | 'not-authorized' | 'cancelled' | 'unavailable' |
  'repository-mismatch' | 'version-missing' | 'inspection-failed' | 'unsupported-scope';

export type MekaWorkspaceGitReviewPreview =
  | { kind: 'unavailable'; reason: MekaWorkspaceGitReviewFailure; errorDetails?: StructuredSubmitError }
  | {
      kind: 'preview';
      version: { reviewId: number; repositoryKey: string; baseSha: string; headSha: string };
      changes: readonly { path: string; status: string }[];
      files: readonly { path: string; action: 'add' | 'modify' | 'delete'; conflict: boolean }[];
      canApply: false;
    };

const mekaId = /^[A-Za-z0-9_-]{1,128}$/;
const mekaSha = /^[a-f0-9]{40}$/;

export function readMekaWorkspaceGitReviewRequest(raw: unknown): MekaWorkspaceGitReviewRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { sessionId, jiraKey, linkId, targetId, submodulePath } = raw as Record<string, unknown>;
  if (typeof sessionId !== 'string' || !mekaId.test(sessionId) ||
    typeof jiraKey !== 'string' || !/^[A-Z][A-Z0-9_]{0,47}-[1-9][0-9]{0,14}$/.test(jiraKey) ||
    typeof linkId !== 'string' || !/^[\w.-]{1,128}$/.test(linkId) ||
    typeof targetId !== 'string' || !mekaId.test(targetId) ||
    (submodulePath !== undefined && (typeof submodulePath !== 'string' || submodulePath.length > 512 ||
      submodulePath.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part))))) return null;
  return { sessionId, jiraKey, linkId, targetId, ...(submodulePath === undefined ? {} : { submodulePath }) };
}

export function readMekaWorkspaceGitReviewPreview(raw: unknown): MekaWorkspaceGitReviewPreview {
  const failed = { kind: 'unavailable', reason: 'unavailable' } as const;
  if (!raw || typeof raw !== 'object') return failed;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'unavailable') {
    const reason = value.reason;
    const details = readStructuredSubmitError(value.errorDetails);
    const withDetails = details ? { errorDetails: details } : {};
    return reason === 'repository-mismatch' || reason === 'version-missing' ||
      reason === 'inspection-failed' || reason === 'unsupported-scope'
      ? { kind: 'unavailable', reason, ...withDetails } : { ...failed, ...withDetails };
  }
  if (value.kind !== 'preview' || value.canApply !== false ||
    !value.target || typeof value.target !== 'object' ||
    !Array.isArray(value.changes) || value.changes.length > 256 ||
    !Array.isArray(value.files) || value.files.length > 64) return failed;
  const { reviewId, repositoryKey, baseSha, headSha } = value.target as Record<string, unknown>;
  if (typeof reviewId !== 'number' || !Number.isSafeInteger(reviewId) || reviewId < 1 ||
    typeof repositoryKey !== 'string' || !repositoryKey.startsWith('gitlab:') || repositoryKey.length > 512 ||
    typeof baseSha !== 'string' || !mekaSha.test(baseSha) ||
    typeof headSha !== 'string' || !mekaSha.test(headSha)) return failed;
  const safePath = (path: unknown): path is string => typeof path === 'string' && path.length > 0 &&
    path.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(path);
  const changes = [];
  for (const row of value.changes) {
    if (!row || !safePath(row.path) || typeof row.status !== 'string' || !/^[ A-Z?!]{2}$/.test(row.status)) return failed;
    changes.push({ path: row.path, status: row.status });
  }
  const files: Array<{ path: string; action: 'add' | 'modify' | 'delete'; conflict: boolean }> = [];
  for (const row of value.files) {
    if (!row || !safePath(row.path) || typeof row.conflict !== 'boolean' ||
      (row.action !== 'add' && row.action !== 'modify' && row.action !== 'delete')) return failed;
    files.push({ path: row.path, action: row.action, conflict: row.conflict });
  }
  return { kind: 'preview', version: { reviewId, repositoryKey, baseSha, headSha }, changes, files, canApply: false };
}
