import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { snapshotWritableRoots } from '../p4ReviewJournal.js';
import { findActiveP4SubmittedReviews, invalidateP4SubmittedReview, pruneInactiveP4SubmittedReviews, recordP4SubmittedReview,
  type P4SubmittedReviewScope } from '../p4SubmittedReviewIndex.js';
import { pathKey } from '../p4WorkspaceFiles.js';

const digest = 'a'.repeat(64);
let parent: string;
let scope: P4SubmittedReviewScope;

beforeEach(async () => {
  parent = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-index-')));
  const root = path.join(parent, 'workspace');
  await mkdir(root);
  scope = { journalDirectory: path.join(parent, 'journal'), root, writableRoots: await snapshotWritableRoots([root]),
    identity: { server: 'server|p4.example:1666', client: 'client', owner: 'user' } };
});

afterEach(async () => { await rm(parent, { recursive: true, force: true }); });

it('isolates persisted entries by workspace and P4 identity and projects only safe metadata', async () => {
  await recordP4SubmittedReview(scope, { changelist: 31, reviewId: '9', reviewUrl: 'https://user:secret@swarm.example/reviews/9',
    jiraKey: 'ABC-10', shelfRevision: digest, digestFormat: 'lf', files: { 'folder/edit.txt': digest, 'folder/removed.txt': null } });
  const key = createHash('sha256').update(['server|p4.example:1666', 'client', 'user', pathKey(scope.root)].join('|')).digest('hex');
  const index = 'submitted-index-' + key + '.json';
  expect(await readdir(scope.journalDirectory)).toEqual([index]);
  const persisted = await readFile(path.join(scope.journalDirectory, index), 'utf8');
  expect(persisted).not.toMatch(/secret|p4\.example|workspace/);
  await expect(findActiveP4SubmittedReviews(scope, 'ABC-10')).resolves.toEqual([{ changelist: 31, reviewId: '9', jiraKey: 'ABC-10',
    shelfRevision: digest, digestFormat: 'lf', files: { 'folder/edit.txt': digest, 'folder/removed.txt': null }, submittedAt: expect.any(Number) }]);
  await expect(findActiveP4SubmittedReviews(scope, 'ABC-11')).resolves.toEqual([]);
  await expect(findActiveP4SubmittedReviews({ ...scope, identity: { ...scope.identity, owner: 'different' } })).resolves.toEqual([]);
  await expect(findActiveP4SubmittedReviews({ ...scope, root: parent })).resolves.toEqual([]);
  await expect(recordP4SubmittedReview(scope, { changelist: 32, digestFormat: 'lf', files: { '../escape': digest } })).rejects.toThrow('Invalid P4 submitted review entry');
});

it('transfers file ownership and preserves other files across concurrent records', async () => {
  await Promise.all([
    recordP4SubmittedReview(scope, { changelist: 31, digestFormat: 'lf', files: { 'one.txt': digest, 'two.txt': digest } }),
    recordP4SubmittedReview(scope, { changelist: 32, reviewId: '9', reviewUrl: 'https://swarm.example/reviews/9',
      digestFormat: 'lf', files: { 'one.txt': digest } }),
  ]);
  expect(await findActiveP4SubmittedReviews(scope)).toEqual(expect.arrayContaining([
    expect.objectContaining({ changelist: 32, reviewUrl: 'https://swarm.example/reviews/9', files: { 'one.txt': digest } }),
    expect.objectContaining({ changelist: 31, files: { 'two.txt': digest } }),
  ]));
  await recordP4SubmittedReview(scope, { changelist: 33, digestFormat: 'lf', files: { 'two.txt': digest } });
  await invalidateP4SubmittedReview(scope, { reviewId: '9' });
  expect(await findActiveP4SubmittedReviews(scope)).toEqual([expect.objectContaining({ changelist: 33 })]);
});

it('retains the 32 newest entries and removes expired entries from disk lazily', async () => {
  await recordP4SubmittedReview(scope, { changelist: 40, digestFormat: 'lf', files: { 'new.txt': digest } });
  const [name] = await readdir(scope.journalDirectory);
  const index = path.join(scope.journalDirectory, name);
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const records = Array.from({ length: 34 }, (_, i) => ({ changelist: i + 1, submittedAt: now - (i + 1) * 1000,
    digestFormat: 'lf', files: { [i + '.txt']: digest } }));
  await writeFile(index, JSON.stringify([...records, { ...records[0], changelist: 99, submittedAt: now - 31 * day }]));

  expect((await findActiveP4SubmittedReviews(scope)).map(entry => entry.changelist)).toEqual(records.slice(0, 32).map(entry => entry.changelist));
  await vi.waitFor(async () => expect(JSON.parse(await readFile(index, 'utf8'))).toHaveLength(32), { timeout: 5000 });
  await recordP4SubmittedReview(scope, { changelist: 40, digestFormat: 'lf', files: { 'new.txt': digest } });
  expect((await findActiveP4SubmittedReviews(scope)).map(entry => entry.changelist)).toEqual([40, ...records.slice(0, 31).map(entry => entry.changelist)]);
});

it('keeps a new shelf when a concurrent scan prunes an older observation', async () => {
  await recordP4SubmittedReview(scope, { changelist: 31, shelfRevision: digest, digestFormat: 'lf', files: { 'one.txt': digest } });
  const old = await findActiveP4SubmittedReviews(scope);
  const shelfRevision = 'b'.repeat(64);
  const newer = recordP4SubmittedReview(scope, { changelist: 31, shelfRevision, digestFormat: 'lf', files: { 'one.txt': digest } });
  pruneInactiveP4SubmittedReviews(scope, old);
  await newer;
  await invalidateP4SubmittedReview(scope, { changelist: 99 });
  expect(await findActiveP4SubmittedReviews(scope)).toEqual([expect.objectContaining({ changelist: 31, shelfRevision })]);
});
