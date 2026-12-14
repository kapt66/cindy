import { isP4SubmittedReview, maxSelectedFilesForTarget, type MekaReviewCandidateRepo, type MekaReviewChangedFile } from '../../../shared/meka-review-submit';

export function isFileBlocked(file: MekaReviewChangedFile, shelvedClIds?: ReadonlySet<string>): boolean {
  return Boolean(file.conflict || file.lockedBy || (shelvedClIds && isShelvedChangelistBlocked(file, shelvedClIds)));
}

export function selectablePaths(files: readonly MekaReviewChangedFile[], shelvedClIds?: ReadonlySet<string>): string[] {
  return files.filter((file) => !isFileBlocked(file, shelvedClIds)).map(({ path }) => path);
}

export function numberedChangelist(file: MekaReviewChangedFile): string | undefined {
  const id = file.changelist;
  return id && /^[1-9]\d*$/.test(id) ? id : undefined;
}

export function shelvedChangelists(repo: MekaReviewCandidateRepo, allowedShelfCl?: string): ReadonlySet<string> {
  return new Set(repo.repoKind === 'p4' ? repo.changedFiles.flatMap((file) =>
    file.shelved && numberedChangelist(file) !== allowedShelfCl ? numberedChangelist(file) ?? [] : []) : []);
}

export function isShelvedChangelistBlocked(file: MekaReviewChangedFile, shelvedClIds: ReadonlySet<string>): boolean {
  const changelist = numberedChangelist(file);
  if (!changelist) return file.shelved === true;
  return shelvedClIds.has(changelist) && !isPendingP4Registration(file);
}

export function isPendingP4Registration(file: MekaReviewChangedFile): boolean {
  const review = file.submittedReview;
  return Boolean(review && isP4SubmittedReview(review) && review.psbRegistered === false &&
    review.changelistId === numberedChangelist(file));
}

export function submittedReviewKey(file: MekaReviewChangedFile): string | undefined {
  const review = file.submittedReview;
  if (!review) return undefined;
  return isP4SubmittedReview(review)
    ? JSON.stringify(['p4', review.changelistId, review.reviewId ?? null, review.shelfRevision ?? null])
    : JSON.stringify(['git', review.branch, review.commitSha]);
}

export function hasIncompleteP4RegistrationSelection(repo: MekaReviewCandidateRepo, paths: readonly string[], jiraKey?: string, updating = false) {
  const selected = repo.changedFiles.filter(file => paths.includes(file.path));
  const pending = selected.find(isPendingP4Registration);
  if (!pending) return false;
  const review = pending.submittedReview;
  if (!review || !isP4SubmittedReview(review) || updating || !jiraKey || jiraKey !== review.jiraKey ||
      !review.reviewId || !review.shelfRevision || !review.reviewUrl) return true;
  const key = submittedReviewKey(pending);
  return selected.length !== repo.changedFiles.filter(file => file.changelist === review.changelistId).length ||
    selected.some(file => !file.shelved || !isPendingP4Registration(file) || submittedReviewKey(file) !== key ||
      (file.submittedReview && isP4SubmittedReview(file.submittedReview) && file.submittedReview.jiraKey !== jiraKey));
}

function fileSelectionSlot(repo: MekaReviewCandidateRepo, file: MekaReviewChangedFile): string | null {
  const reviewKey = submittedReviewKey(file) ?? null;
  if (repo.repoKind !== 'p4') return reviewKey;
  const changelist = numberedChangelist(file) ?? null;
  return changelist || reviewKey ? JSON.stringify([changelist, reviewKey]) : null;
}

export function captureFileSelection(repo: MekaReviewCandidateRepo, paths: ReadonlySet<string>, allowedShelfCl?: string) {
  const shelved = shelvedChangelists(repo, allowedShelfCl);
  return new Map(repo.changedFiles.filter((file) => paths.has(file.path) && !isFileBlocked(file, shelved))
    .slice(0, maxSelectedFilesForTarget(repo.targetType)).map((file) => [
    file.path, fileSelectionSlot(repo, file),
  ]));
}

export function resolveFileSelection(repo: MekaReviewCandidateRepo, selection?: ReadonlyMap<string, string | null>, allowedShelfCl?: string): string[] {
  if (!selection) return defaultSelectedPaths(repo);
  const shelved = shelvedChangelists(repo, allowedShelfCl);
  return repo.changedFiles.filter((file) => !isFileBlocked(file, shelved) && selection.get(file.path) === fileSelectionSlot(repo, file))
    .slice(0, maxSelectedFilesForTarget(repo.targetType)).map(({ path }) => path);
}

export function retainFileSelection(repo: MekaReviewCandidateRepo, selection: ReadonlyMap<string, string | null>, allowedShelfCl?: string) {
  const paths = resolveFileSelection(repo, selection, allowedShelfCl);
  return paths.length === selection.size ? selection : captureFileSelection(repo, new Set(paths), allowedShelfCl);
}

export function defaultSelectedPaths(_repo: MekaReviewCandidateRepo): string[] {
  return [];
}

export function groupRepoFilesByChangelist(files: readonly MekaReviewChangedFile[]) {
  const groups = new Map<string | null, MekaReviewChangedFile[]>();
  for (const file of files) {
    const id = numberedChangelist(file) ?? null;
    const group = groups.get(id) ?? [];
    group.push(file);
    groups.set(id, group);
  }
  return [...groups.entries()].sort(([left], [right]) => Number(left) - Number(right)).map(([changelist, files]) => ({
    changelist, files, shelved: files.some((file) => file.shelved),
  }));
}

export function selectedReopenChangelists(repo: MekaReviewCandidateRepo, paths: ReadonlySet<string>, allowedShelfCl?: string): number[] {
  if (repo.repoKind !== 'p4') return [];
  const shelved = shelvedChangelists(repo, allowedShelfCl);
  const ids = new Set<number>();
  for (const file of repo.changedFiles) {
    if (!paths.has(file.path) || isFileBlocked(file, shelved)) continue;
    const id = Number(numberedChangelist(file));
    if (Number.isSafeInteger(id) && String(id) !== allowedShelfCl) ids.add(id);
  }
  return [...ids].sort((left, right) => left - right);
}
