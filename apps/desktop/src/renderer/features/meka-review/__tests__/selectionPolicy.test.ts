import { describe, expect, it } from 'vitest';

import type { MekaReviewCandidateRepo, MekaReviewChangedFile } from '../../../../shared/meka-review-submit';
import { captureFileSelection, defaultSelectedPaths, groupRepoFilesByChangelist, mergeReconcileSelection, resolveFileSelection, selectedReopenChangelists } from '../selectionPolicy';

const files: MekaReviewChangedFile[] = [
  { path: 'unassigned.ts', action: 'add', changelist: null },
  { path: 'default.ts', action: 'edit', changelist: 'default' },
  { path: 'shelved.ts', action: 'edit', changelist: '12345', shelved: true },
  { path: 'numbered.ts', action: 'edit', changelist: '12345' },
  { path: 'earlier.ts', action: 'delete', changelist: '999' },
  { path: 'conflict.ts', action: 'edit', changelist: '444', conflict: true },
  { path: 'locked.ts', action: 'edit', changelist: '555', lockedBy: 'beth' },
];
const repo: MekaReviewCandidateRepo = {
  repoKind: 'p4', repoKey: 'p4:game', targetType: 'local_p4', targetKey: 'p4:workspace',
  displayName: 'Game', sourceKind: 'main_session', sessionId: 'session-1', sourceSessionIds: ['session-1'],
  hasChanges: true, changedFiles: files,
};

describe('Meka review file selection', () => {
  it('defaults to no files for both P4 and Git', () => {
    expect(defaultSelectedPaths(repo)).toEqual([]);
    expect(resolveFileSelection({ ...repo, targetType: 'psb_remote_git', repoKind: 'git_submodule' })).toEqual([]);
  });

  it('requires a new Git selection when a file moves into or out of review', () => {
    const pending = { ...repo, targetType: 'psb_remote_git', repoKind: 'git_root', changedFiles: files.slice(0, 2) } satisfies MekaReviewCandidateRepo;
    const reviewed = { ...pending, changedFiles: [
      { ...files[0], submittedReview: { branch: 'review/42', commitSha: 'abc' } }, files[1],
    ] };
    const paths = new Set(['unassigned.ts', 'default.ts']);
    expect(defaultSelectedPaths(reviewed)).toEqual([]);
    expect(resolveFileSelection(reviewed, captureFileSelection(pending, paths))).toEqual(['default.ts']);
    const reviewedSelection = captureFileSelection(reviewed, paths);
    expect(resolveFileSelection(reviewed, reviewedSelection)).toEqual(['unassigned.ts', 'default.ts']);
    expect(resolveFileSelection(pending, reviewedSelection)).toEqual(['default.ts']);
    const updatedReview = { ...reviewed, changedFiles: [
      { ...files[0], submittedReview: { branch: 'review/42', commitSha: 'def' } }, files[1],
    ] };
    expect(resolveFileSelection(updatedReview, reviewedSelection)).toEqual(['default.ts']);
  });

  it('retains only eligible existing selections after reconcile', () => {
    const previous = new Set(['default.ts', 'missing.ts', 'conflict.ts', 'locked.ts']);
    expect(mergeReconcileSelection(previous, [...files, { path: 'discovered.ts', action: 'add', unopened: true }])).toEqual(new Set(['default.ts']));
  });

  it('groups the default CL first and sorts numbered CLs numerically with shelved metadata', () => {
    const groups = groupRepoFilesByChangelist(files);
    expect(groups.map(({ changelist }) => changelist)).toEqual([null, '444', '555', '999', '12345']);
    expect(groups[0].files).toEqual(files.slice(0, 2));
    expect(groups.at(-1)).toEqual({ changelist: '12345', files: files.slice(2, 4), shelved: true });
  });

  it('submits only explicitly selected eligible CLs and drops approvals after a CL changes', () => {
    const paths = new Set(files.map(({ path }) => path));
    expect(selectedReopenChangelists(repo, paths)).toEqual([999, 12345]);
    expect(selectedReopenChangelists({ ...repo, repoKind: 'git_root' }, paths)).toEqual([]);
    const selection = captureFileSelection(repo, paths);
    const moved = { ...repo, changedFiles: files.map((file) => file.path === 'default.ts' ? { ...file, changelist: '9876' } : file) };
    expect(resolveFileSelection(moved, selection)).toEqual(['unassigned.ts', 'shelved.ts', 'numbered.ts', 'earlier.ts']);
  });
});
