import { createTwoFilesPatch, parsePatch } from 'diff';
import type { FileDigests } from './p4Guards.js';
import type { ReviewFile } from './p4ReviewJournal.js';
import { createP4Digest, isP4CanonicalTextType, P4_REVIEW_DIGEST_FORMAT, readBounded, type P4DigestFormat, type WorkspaceFiles } from './p4WorkspaceFiles.js';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_DIFF_BYTES = 8 * 1024 * 1024;
export interface DiffStats { fileCount: number; addedLines: number; deletedLines: number }
export interface SkippedP4Diff { path: string; binary?: true; truncated?: true }
export class P4DiffUnavailable extends Error {
  constructor(readonly kind: 'binary' | 'truncated', message: string) { super(message); }
}
export async function readP4Text(workspace: WorkspaceFiles, file: string, expected?: string | null,
  digestFormat: P4DigestFormat = P4_REVIEW_DIGEST_FORMAT) {
  const value = await workspace.withFile(file, async (handle, info) => {
    if (info.size > BigInt(MAX_TEXT_BYTES)) throw new P4DiffUnavailable('truncated', 'Text file exceeds the P4 diff budget: ' + file);
    const chunks: Buffer[] = [];
    const hash = expected === undefined ? undefined : createP4Digest(digestFormat);
    await readBounded(handle, info, bytes => {
      chunks.push(Buffer.from(bytes));
      hash?.update(bytes);
    });
    if (hash && expected !== hash.digest()) throw new Error('Workspace changed while computing P4 diff: ' + file);
    const bytes = Buffer.concat(chunks);
    if (bytes.includes(0)) throw new P4DiffUnavailable('binary', 'Text file contains binary data: ' + file);
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: digestFormat !== P4_REVIEW_DIGEST_FORMAT }).decode(bytes); }
    catch (error) {
      if (error instanceof TypeError) throw new P4DiffUnavailable('binary', 'Text file is not UTF-8: ' + file);
      throw error;
    }
  });
  if (value === null && expected !== undefined && expected !== null) throw new Error('Workspace file disappeared during P4 diff: ' + file);
  return value;
}
export async function diffP4Files(
  workspace: WorkspaceFiles,
  files: (ReviewFile & { isBinary?: boolean })[],
  digests: FileDigests,
  readBase: (file: ReviewFile) => Promise<string | null>,
  options: { tolerateUnreadable?: boolean; digestFormat?: P4DigestFormat } = {},
) {
  const stats: DiffStats = { fileCount: files.length, addedLines: 0, deletedLines: 0 };
  const patches: string[] = [];
  const skippedDiffs: SkippedP4Diff[] = [];
  let patchBytes = 0;
  for (const file of files) {
    if (file.isBinary) continue;
    let patch: string;
    try {
      const oldText = (await readBase(file))?.replaceAll('\r\n', '\n') ?? null;
      const digestFormat = isP4CanonicalTextType(file.filetype) ? options.digestFormat ?? P4_REVIEW_DIGEST_FORMAT : 'raw';
      const newText = (await readP4Text(workspace, file.path, digests[file.path], digestFormat))?.replaceAll('\r\n', '\n') ?? null;
      if (oldText === newText) continue;
      const result = createTwoFilesPatch(oldText === null ? '/dev/null' : 'a/' + file.path, newText === null ? '/dev/null' : 'b/' + file.path,
        oldText ?? '', newText ?? '', '', '', { context: 3, timeout: 1000 });
      if (typeof result !== 'string' || patchBytes + Buffer.byteLength(result) > MAX_DIFF_BYTES) {
        throw new P4DiffUnavailable('truncated', 'P4 diff budget exceeded');
      }
      patch = result;
    } catch (error) {
      if (!options.tolerateUnreadable || !(error instanceof P4DiffUnavailable)) throw error;
      skippedDiffs.push(error.kind === 'binary' ? { path: file.path, binary: true } : { path: file.path, truncated: true });
      continue;
    }
    patchBytes += Buffer.byteLength(patch);
    for (const hunk of parsePatch(patch)[0]?.hunks ?? []) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) stats.addedLines++;
        if (line.startsWith('-')) stats.deletedLines++;
      }
    }
    patches.push('diff --git a/' + file.path + ' b/' + file.path + '\n' + patch);
  }
  return { diffText: patches.join(''), diffStats: stats, ...(skippedDiffs.length ? { skippedDiffs } : {}) };
}
