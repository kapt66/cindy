import { createHash } from 'node:crypto';
import { createTwoFilesPatch, parsePatch } from 'diff';
import type { FileDigests } from './p4Guards.js';
import type { ReviewFile } from './p4ReviewJournal.js';
import { readBounded, type WorkspaceFiles } from './p4WorkspaceFiles.js';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_DIFF_BYTES = 8 * 1024 * 1024;
export interface DiffStats { fileCount: number; addedLines: number; deletedLines: number }
export async function readP4Text(workspace: WorkspaceFiles, file: string, expected?: string | null) {
  const value = await workspace.withFile(file, async (handle, info) => {
    if (info.size > BigInt(MAX_TEXT_BYTES)) throw new Error('Text file exceeds the P4 diff budget: ' + file);
    const chunks: Buffer[] = [];
    await readBounded(handle, info, bytes => { chunks.push(Buffer.from(bytes)); });
    const bytes = Buffer.concat(chunks);
    if (expected !== undefined && expected !== createHash('sha256').update(bytes).digest('hex')) {
      throw new Error('Workspace changed while computing P4 diff: ' + file);
    }
    if (bytes.includes(0)) throw new Error('Text file contains binary data: ' + file);
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  });
  if (value === null && expected !== undefined && expected !== null) throw new Error('Workspace file disappeared during P4 diff: ' + file);
  return value;
}
export async function diffP4Files(
  workspace: WorkspaceFiles,
  files: (ReviewFile & { isBinary?: boolean })[],
  digests: FileDigests,
  readBase: (file: ReviewFile) => Promise<string | null>,
) {
  const stats: DiffStats = { fileCount: files.length, addedLines: 0, deletedLines: 0 };
  const patches: string[] = [];
  let patchBytes = 0;
  for (const file of files) {
    if (file.isBinary) continue;
    const oldText = await readBase(file);
    const newText = await readP4Text(workspace, file.path, digests[file.path]);
    if (oldText === newText) continue;
    const patch = createTwoFilesPatch(oldText === null ? '/dev/null' : 'a/' + file.path, newText === null ? '/dev/null' : 'b/' + file.path,
      oldText ?? '', newText ?? '', '', '', { context: 3, timeout: 1000 });
    if (typeof patch !== 'string') throw new Error('P4 diff budget exceeded');
    patchBytes += Buffer.byteLength(patch);
    if (patchBytes > MAX_DIFF_BYTES) throw new Error('P4 diff budget exceeded');
    for (const hunk of parsePatch(patch)[0]?.hunks ?? []) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) stats.addedLines++;
        if (line.startsWith('-')) stats.deletedLines++;
      }
    }
    patches.push('diff --git a/' + file.path + ' b/' + file.path + '\n' + patch);
  }
  return { diffText: patches.join(''), diffStats: stats };
}
