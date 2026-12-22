import { describe, expect, it } from 'vitest';

import type { MekaReviewCandidateRepo, MekaReviewChangedFile } from '../../../../shared/meka-review-submit';
import { maxSelectedFilesForTarget } from '../../../../shared/meka-review-submit';
import { captureFileSelection, defaultSelectedPaths, groupRepoFilesByChangelist, resolveFileSelection, retainFileSelection, selectedReopenChangelists, submittedReviewKey } from '../selectionPolicy';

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

  it.each(['mcpr_remote_git', 'psb_remote_git', 'local_p4'] as const)('caps captured and restored selections for %s', targetType => {
    const limit = maxSelectedFilesForTarget(targetType);
    const paths = Array.from({ length: limit + 1 }, (_, i) => 'file-' + i + '.ts');
    const candidate: MekaReviewCandidateRepo = { ...repo, targetType, changedFiles: [
      { path: 'blocked.ts', action: 'edit', conflict: true },
      ...paths.map(path => ({ path, action: 'edit' as const })),
    ] };
    const captured = captureFileSelection(candidate, new Set(['blocked.ts', ...paths]));
    expect([...captured.keys()]).toEqual(paths.slice(0, limit));
    const restored = new Map(paths.map(path => [path, null]));
    expect(resolveFileSelection(candidate, restored)).toEqual(paths.slice(0, limit));
    expect(retainFileSelection(candidate, restored).size).toBe(limit);
  });

  it('requires a new Git selection when a file moves into or out of review', () => {
    const pending = { ...repo, targetType: 'psb_remote_git', repoKind: 'git_root', changedFiles: files.slice(0, 2) } satisfies MekaReviewCandidateRepo;
    const reviewed = { ...pending, changedFiles: [
      { ...files[0], submittedReview: { branch: 'review/42', commitSha: 'abc' } }, files[1],
    ] };
    const paths = new Set(['unassigned.ts', 'default.ts']);
    expect(defaultSelectedPaths(reviewed)).toEqual([]);
    expect(submittedReviewKey(reviewed.changedFiles[0])).toBe(JSON.stringify(['git', 'review/42', 'abc']));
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
    const previous = new Map([['default.ts', null], ['missing.ts', null], ['conflict.ts', null], ['locked.ts', null]]);
    const updated: MekaReviewCandidateRepo = { ...repo, changedFiles: [...files, { path: 'discovered.ts', action: 'add', unopened: true }] };
    expect(retainFileSelection(updated, previous)).toEqual(new Map([['default.ts', null]]));
  });

  it('invalidates P4 selections across CL, review identity and shelf revision changes', () => {
    const pendingFile = files[3];
    const review = { kind: 'p4' as const, changelistId: '12345', reviewId: '42', shelfRevision: 'rev1' };
    const submittedFile = { ...pendingFile, submittedReview: review };
    const pending = { ...repo, changedFiles: [pendingFile] };
    const submittedRepo = { ...repo, changedFiles: [submittedFile] };
    const paths = new Set([pendingFile.path]);
    expect(submittedReviewKey(submittedFile)).toBe(JSON.stringify(['p4', '12345', '42', 'rev1']));
    expect(submittedReviewKey({ ...submittedFile, submittedReview: { kind: 'p4', changelistId: '12345' } })).toBe(
      JSON.stringify(['p4', '12345', null, null]));
    expect(resolveFileSelection(submittedRepo, captureFileSelection(pending, paths))).toEqual([]);
    const selection = captureFileSelection(submittedRepo, paths);
    expect(resolveFileSelection(submittedRepo, selection)).toEqual([pendingFile.path]);
    for (const file of [pendingFile, { ...submittedFile, changelist: '54321' },
      { ...submittedFile, submittedReview: { ...review, reviewId: '43' } },
      { ...submittedFile, submittedReview: { ...review, shelfRevision: 'rev2' } }]) {
      const retained = retainFileSelection({ ...repo, changedFiles: [file] }, selection);
      expect(retained.size).toBe(0);
      expect(resolveFileSelection(submittedRepo, retained)).toEqual([]);
    }
  });

  it('groups the default CL first and sorts numbered CLs numerically with shelved metadata', () => {
    const groups = groupRepoFilesByChangelist(files);
    expect(groups.map(({ changelist }) => changelist)).toEqual([null, '444', '555', '999', '12345']);
    expect(groups[0].files).toEqual(files.slice(0, 2));
    expect(groups.at(-1)).toEqual({ changelist: '12345', files: files.slice(2, 4), shelved: true });
  });

  it('submits only explicitly selected eligible CLs and drops approvals after a CL changes', () => {
    const paths = new Set(files.map(({ path }) => path));
    expect(selectedReopenChangelists(repo, paths)).toEqual([999]);
    expect(selectedReopenChangelists({ ...repo, repoKind: 'git_root' }, paths)).toEqual([]);
    const selection = captureFileSelection(repo, paths);
    const moved = { ...repo, changedFiles: files.map((file) => file.path === 'default.ts' ? { ...file, changelist: '9876' } : file) };
    expect(resolveFileSelection(moved, selection)).toEqual(['unassigned.ts', 'earlier.ts']);
  });

  it('drops pending selections when a shelf appears and accepts a new selection once removed', () => {
    const paths = new Set(['shelved.ts', 'numbered.ts']);
    const unshelved = { ...repo, changedFiles: files.map((file) => ({ ...file, shelved: false })) };
    const previous = captureFileSelection(unshelved, paths);
    expect(resolveFileSelection(unshelved, previous)).toEqual([...paths]);
    expect(resolveFileSelection(repo, previous)).toEqual([]);
    const retained = retainFileSelection(repo, previous);
    expect(resolveFileSelection(unshelved, retained)).toEqual([]);
    expect(resolveFileSelection(unshelved, captureFileSelection(unshelved, paths))).toEqual([...paths]);
  });

  it.each([true, false, undefined])('requires the matching shelf for a submitted review (%s)', psbRegistered => {
    const reviewed: MekaReviewCandidateRepo = { ...repo, changedFiles: [files[2], {
      ...files[3], submittedReview: { kind: 'p4', changelistId: '12345', reviewId: '42', psbRegistered },
    }] };
    const paths = new Set(['shelved.ts', 'numbered.ts']);
    expect(resolveFileSelection(reviewed, captureFileSelection(reviewed, paths))).toEqual([]);
    expect(resolveFileSelection(reviewed, captureFileSelection(reviewed, paths, '12345'), '12345')).toEqual([...paths]);
    expect(resolveFileSelection(reviewed, captureFileSelection(reviewed, paths, '12345'), '456')).toEqual([]);
  });

  it('blocks files with otherLock and enforces the 200-file cap for psb_remote_p4', () => {
    const many = Array.from({ length: 210 }, (_, index) => ({ path: 'f' + index + '.ts', action: 'edit' as const }));
    const locked: MekaReviewCandidateRepo = {
      ...repo, targetType: 'psb_remote_p4',
      changedFiles: [
        { path: 'ok.ts', action: 'edit', haveRev: 1, headRev: 3 },
        { path: 'locked.bin', action: 'edit', binary: true, otherLock: { lockOwner: 'alex', exclusive: true } },
        ...many,
      ],
    };
    expect(resolveFileSelection(locked, captureFileSelection(locked, new Set(['ok.ts', 'locked.bin', ...many.map(f => f.path)])))).toHaveLength(200);
    expect(resolveFileSelection(locked, captureFileSelection(locked, new Set(['ok.ts', 'locked.bin'])))).toEqual(['ok.ts']);
  });
});
