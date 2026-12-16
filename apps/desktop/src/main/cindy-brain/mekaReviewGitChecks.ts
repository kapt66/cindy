import { createHash } from 'node:crypto';
import { parseGitDiff } from '../git-review/diffParser.js';
import { relativeFile, type FileDigests } from '../meka-p4-host/index.js';
import type { MekaReviewFileDiffResponse } from '../../shared/meka-review-submit.js';

type GitFile = { path: string; action: string };

function untrackedPrefix(path: string) {
  return `Untracked file: ${path}\n\n`;
}

function checkedPatch(path: string, result: MekaReviewFileDiffResponse) {
  if (result.binary || result.truncated || /[\0\ufffd]/u.test(result.diff)) throw new Error('Incomplete remote Git file evidence');
  const patch = result.diff.slice(result.diff.lastIndexOf('\ndiff --git ') + 1);
  const diff = parseGitDiff(patch, { source: 'unstaged', pathHint: path });
  for (const hunk of diff.hunks) {
    if (hunk.lines.filter(line => line.type !== 'add').length !== hunk.oldLines ||
      hunk.lines.filter(line => line.type !== 'delete').length !== hunk.newLines) throw new Error('Incomplete remote Git patch');
  }
  return diff;
}

export function diffAfterBytes(path: string, result: MekaReviewFileDiffResponse, fullFile: boolean, expectedDigest?: string): Buffer {
  const prefix = untrackedPrefix(path);
  let bytes: Buffer;
  if (result.diff.startsWith(prefix)) {
    if (result.binary || result.truncated || /[\0\ufffd]/u.test(result.diff)) throw new Error('Incomplete remote Git file evidence');
    bytes = Buffer.from(result.diff.slice(prefix.length));
  } else {
    bytes = patchAfterBytes(checkedPatch(path, result), fullFile, expectedDigest);
  }
  if (expectedDigest && sha256(bytes) !== expectedDigest) throw new Error('Remote Git content differs from the review snapshot');
  return bytes;
}

function patchAfterBytes(diff: ReturnType<typeof parseGitDiff>, fullFile: boolean, expectedDigest?: string) {
  const [hunk] = diff.hunks;
  if (!hunk && diff.status === 'added') return Buffer.alloc(0);
  if (diff.hunks.length !== 1 || !hunk || hunk.newStart !== 1 ||
    (!fullFile && hunk.oldLines !== 0 && !expectedDigest)) throw new Error('Remote Git did not return complete file contents');
  const lines = hunk.lines.filter(line => line.type !== 'delete');
  return Buffer.from(lines.map(line => line.content + (line.noTrailingNewLine ? '' : '\n')).join(''));
}

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function captureGitRepair(files: GitFile[], read: (file: GitFile) => Promise<MekaReviewFileDiffResponse>) {
  const fileDigests: FileDigests = Object.create(null);
  const patches: string[] = [];
  const emptyAddPaths = new Set<string>();
  for (const file of files) {
    const diff = await read(file);
    if (file.action === 'add' && diff.diff.startsWith(untrackedPrefix(file.path))) {
      const name = relativeFile(file.path);
      const bytes = diffAfterBytes(name, diff, true);
      const content = bytes.toString();
      const lines = content ? content.split('\n') : [];
      if (content.endsWith('\n')) lines.pop();
      if (!bytes.length) emptyAddPaths.add(name);
      fileDigests[name] = sha256(bytes);
      const header = `diff --git a/${name} b/${name}\nnew file mode 100644\n`;
      const hunk = lines.length ? `--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n` : '';
      patches.push(header + hunk + (lines.length && !content.endsWith('\n') ? '\\ No newline at end of file\n' : ''));
      continue;
    }
    if (diff.binary || diff.truncated || !diff.diff.startsWith('diff --git ') || diff.diff.includes('\ndiff --git '))
      throw new Error('Git repair requires a complete single-file patch');
    const bytes = file.action === 'delete' ? null : diffAfterBytes(file.path, diff, true);
    if (file.action === 'add' && bytes?.length === 0) emptyAddPaths.add(file.path);
    fileDigests[file.path] = bytes === null ? null : sha256(bytes);
    patches.push(diff.diff);
  }
  return { fileDigests, diffText: patches.join('\n'), emptyAddPaths };
}
