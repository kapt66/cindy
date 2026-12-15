import { createHash, randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { MekaReviewFileSubmittedP4Review } from '../../shared/meka-review-submit.js';
import { relativeFile, type FileDigests } from './p4Guards.js';
import { insideWritableRoot, withPrivateReviewDirectory, type P4Identity, type WritableRoots } from './p4ReviewJournal.js';
import { bindWorkspace, pathKey, P4_REVIEW_DIGEST_FORMAT, readBounded, type P4ReviewDigestFormat } from './p4WorkspaceFiles.js';

const maxEntries = 32;
const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
const maxBytes = 16 * 1024 * 1024;

export interface P4SubmittedReviewScope {
  journalDirectory: string;
  root: string;
  identity: P4Identity;
  writableRoots: WritableRoots;
  assertCurrent?: () => void;
}

export interface P4SubmittedReviewEntry {
  changelist: number;
  reviewId?: string;
  reviewUrl?: string;
  shelfRevision?: string;
  jiraKey?: string;
  submittedAt: number;
  digestFormat: P4ReviewDigestFormat;
  psbRegistered?: boolean;
  files: FileDigests;
}

const writes = new Map<string, Promise<void>>();
const sha256 = /^[0-9a-f]{64}$/u;

function indexName(scope: P4SubmittedReviewScope) {
  const { identity, root } = scope;
  const key = createHash('sha256').update([identity.server, identity.client, identity.owner, pathKey(path.resolve(root))].join('|')).digest('hex');
  return 'submitted-index-' + key + '.json';
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function reviewLink(value: unknown, reviewId: string | undefined) {
  if (!reviewId || typeof value !== 'string' || value.length > 2048 || /[\\\s\p{Cc}]/u.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/reviews/' + reviewId ? url.origin + url.pathname : undefined;
  } catch { return undefined; }
}

function readEntry(value: unknown): P4SubmittedReviewEntry | null {
  if (!value || typeof value !== 'object') return null;
  const entry = value as Partial<P4SubmittedReviewEntry>;
  if (!positiveInteger(entry.changelist) || !positiveInteger(entry.submittedAt) ||
      (entry.digestFormat !== 'lf' && entry.digestFormat !== P4_REVIEW_DIGEST_FORMAT) ||
      !entry.files || typeof entry.files !== 'object' || Array.isArray(entry.files)) return null;
  const files: FileDigests = Object.create(null);
  try {
    for (const [file, digest] of Object.entries(entry.files)) {
      if (relativeFile(file) !== file || (digest !== null && (typeof digest !== 'string' || !sha256.test(digest)))) return null;
      files[file] = digest;
    }
  } catch { return null; }
  if (!Object.keys(files).length) return null;
  const reviewId = typeof entry.reviewId === 'string' && /^[1-9]\d*$/u.test(entry.reviewId) && positiveInteger(Number(entry.reviewId))
    ? entry.reviewId : undefined;
  const reviewUrl = reviewLink(entry.reviewUrl, reviewId);
  const shelfRevision = typeof entry.shelfRevision === 'string' && sha256.test(entry.shelfRevision) ? entry.shelfRevision : undefined;
  const jiraKey = typeof entry.jiraKey === 'string' && entry.jiraKey.length <= 128 && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/u.test(entry.jiraKey)
    ? entry.jiraKey : undefined;
  return { changelist: entry.changelist, submittedAt: entry.submittedAt, digestFormat: entry.digestFormat, files,
    ...(typeof entry.psbRegistered === 'boolean' ? { psbRegistered: entry.psbRegistered } : {}),
    ...(reviewId ? { reviewId } : {}), ...(reviewUrl ? { reviewUrl } : {}), ...(shelfRevision ? { shelfRevision } : {}), ...(jiraKey ? { jiraKey } : {}) };
}

function decode(bytes: Buffer | null): P4SubmittedReviewEntry[] {
  if (!bytes) return [];
  try {
    const data: unknown = JSON.parse(bytes.toString('utf8'));
    if (Array.isArray(data)) return data.map(readEntry).filter(entry => entry !== null);
  } catch { }
  return [];
}

function activeEntries(entries: P4SubmittedReviewEntry[]) {
  const cutoff = Date.now() - maxAgeMs;
  return entries.filter(entry => entry.submittedAt > cutoff).sort((a, b) => b.submittedAt - a.submittedAt).slice(0, maxEntries);
}

function update(scope: P4SubmittedReviewScope, create: boolean, transform: (entries: P4SubmittedReviewEntry[]) => P4SubmittedReviewEntry[]) {
  const name = indexName(scope);
  const key = pathKey(path.join(scope.journalDirectory, name));
  const work = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    scope.assertCurrent?.();
    await withPrivateReviewDirectory(scope.journalDirectory, scope.writableRoots, create, async directory => {
      const bytes = await directory.read(name, maxBytes).catch(error => {
        if (!missing(error)) throw error;
        return null;
      });
      const entries = decode(bytes);
      const updated = transform(activeEntries(entries));
      if (JSON.stringify(entries) === JSON.stringify(updated)) return;
      const payload = Buffer.from(JSON.stringify(updated));
      if (payload.length > maxBytes) throw new Error('P4 submitted review index exceeds its size limit');
      scope.assertCurrent?.();
      const staging = name + '.' + randomUUID();
      try {
        await directory.write(staging, write => write(payload));
        scope.assertCurrent?.();
        await directory.replace(staging, name);
        await directory.sync();
      } finally {
        await directory.remove(staging).catch(error => { if (!missing(error)) throw error; });
      }
    });
  });
  writes.set(key, work);
  const finish = () => { if (writes.get(key) === work) writes.delete(key); };
  void work.then(finish, finish);
  return work;
}

export async function recordP4SubmittedReview(scope: P4SubmittedReviewScope, input: Omit<P4SubmittedReviewEntry, 'submittedAt'>) {
  const entry = readEntry({ ...input, submittedAt: Date.now() });
  if (!entry) throw new Error('Invalid P4 submitted review entry');
  const claimed = new Set(Object.keys(entry.files).map(pathKey));
  return update(scope, true, entries => {
    const previous = entries.find(existing => existing.changelist === entry.changelist);
    if (previous?.shelfRevision && previous.shelfRevision === entry.shelfRevision) {
      entry.submittedAt = previous.submittedAt;
      if (previous.psbRegistered === true) entry.psbRegistered = true;
    }
    const remaining = entries.filter(existing => existing.changelist !== entry.changelist).flatMap(existing => {
      const files = Object.fromEntries(Object.entries(existing.files).filter(([file]) => !claimed.has(pathKey(file))));
      return Object.keys(files).length ? [{ ...existing, files }] : [];
    });
    return activeEntries([entry, ...remaining]);
  });
}

export function markP4ReviewRegistered(scope: P4SubmittedReviewScope, changelist: number, shelfRevision: string) {
  return update(scope, false, entries => entries.map(entry => entry.changelist === changelist && entry.shelfRevision === shelfRevision
    ? { ...entry, psbRegistered: true } : entry));
}

export function invalidateP4SubmittedReview(scope: P4SubmittedReviewScope, target: { changelist: number } | { reviewId: string }) {
  return update(scope, false, entries => entries.filter(entry => 'changelist' in target
    ? entry.changelist !== target.changelist : entry.reviewId !== target.reviewId));
}

export async function pruneInactiveP4SubmittedReviews(scope: P4SubmittedReviewScope, inactive: P4SubmittedReviewEntry[]) {
  if (!inactive.length) return;
  const observed = new Map(inactive.map(entry => [entry.changelist, JSON.stringify(entry)]));
  await update(scope, false, entries => entries.filter(entry => observed.get(entry.changelist) !== JSON.stringify(entry))).catch(() => undefined);
}

export async function findActiveP4SubmittedReviews(scope: P4SubmittedReviewScope, jiraKey?: string) {
  const name = indexName(scope);
  const { journalDirectory } = scope;
  scope.assertCurrent?.();
  const index = await lstat(path.join(journalDirectory, name), { bigint: true }).catch(error => {
    if (!missing(error)) throw error;
    return null;
  });
  if (!index?.isFile() || index.size <= 2n || index.size > BigInt(maxBytes)) return [];
  const directory = await bindWorkspace(journalDirectory);
  if (directory.root !== journalDirectory || insideWritableRoot(directory.root, scope.writableRoots)) return [];
  const bytes = await directory.withFile(name, async (handle, info) => {
    if (info.size > BigInt(maxBytes)) throw new Error('P4 submitted review index exceeds its size limit');
    const buffer = Buffer.alloc(Number(info.size));
    let offset = 0;
    await readBounded(handle, info, chunk => { offset += chunk.copy(buffer, offset); });
    return buffer;
  });
  scope.assertCurrent?.();
  const entries = decode(bytes);
  const active = activeEntries(entries);
  if (entries.length !== active.length) void update(scope, false, current => current).catch(() => undefined);
  return jiraKey === undefined ? active : active.filter(entry => entry.jiraKey === jiraKey);
}

export function toP4SubmittedReview(entry: P4SubmittedReviewEntry): MekaReviewFileSubmittedP4Review {
  const { changelist, reviewId, reviewUrl, shelfRevision, jiraKey, submittedAt, psbRegistered } = entry;
  return { kind: 'p4', changelistId: String(changelist), submittedAt,
    ...(psbRegistered !== undefined ? { psbRegistered } : {}),
    ...(reviewId ? { reviewId } : {}), ...(reviewUrl ? { reviewUrl } : {}), ...(shelfRevision ? { shelfRevision } : {}), ...(jiraKey ? { jiraKey } : {}) };
}
