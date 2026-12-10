import type { MekaReviewCandidateRepo, MekaReviewChangedFile } from '../../../shared/meka-review-submit';

export function isFileBlocked(file: MekaReviewChangedFile): boolean {
  return Boolean(file.conflict || file.lockedBy);
}

export function numberedChangelist(file: MekaReviewChangedFile): string | undefined {
  const id = file.changelist;
  return id && /^[1-9]\d*$/.test(id) ? id : undefined;
}

export function captureFileSelection(repo: MekaReviewCandidateRepo, paths: ReadonlySet<string>) {
  return new Map(repo.changedFiles.filter((file) => paths.has(file.path) && !isFileBlocked(file)).map((file) => [
    file.path, repo.repoKind === 'p4' ? numberedChangelist(file) ?? null : null,
  ]));
}

export function resolveFileSelection(repo: MekaReviewCandidateRepo, selection?: ReadonlyMap<string, string | null>): string[] {
  if (!selection) return defaultSelectedPaths(repo);
  return repo.changedFiles.filter((file) => {
    const changelist = repo.repoKind === 'p4' ? numberedChangelist(file) ?? null : null;
    return !isFileBlocked(file) && selection.get(file.path) === changelist;
  }).map(({ path }) => path);
}

export function defaultSelectedPaths(repo: MekaReviewCandidateRepo): string[] {
  return repo.changedFiles.filter((file) => !isFileBlocked(file) && (
    repo.repoKind !== 'p4' || file.changelist == null || file.changelist === 'default'
  )).map(({ path }) => path);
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

export function selectedReopenChangelists(repo: MekaReviewCandidateRepo, paths: ReadonlySet<string>): number[] {
  if (repo.repoKind !== 'p4') return [];
  const ids = new Set<number>();
  for (const file of repo.changedFiles) {
    if (!paths.has(file.path) || isFileBlocked(file)) continue;
    const id = Number(numberedChangelist(file));
    if (Number.isSafeInteger(id)) ids.add(id);
  }
  return [...ids].sort((left, right) => left - right);
}
