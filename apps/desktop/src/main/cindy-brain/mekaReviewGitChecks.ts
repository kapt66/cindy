import { createHash } from 'node:crypto';
import { parseGitDiff } from '../git-review/diffParser.js';
import { runLocalGit } from '../git-review/gitRunner.js';
import { bindWorkspace, detectDigestDrift, relativeFile, runLocalCheck, workspaceDigests,
  type FileDigests, type LocalCheckFiles, type LocalCheckInput, type LocalCheckTarget, type ProjectCheckers } from '../meka-p4-host/index.js';
import type { MekaReviewFileDiffResponse } from '../../shared/meka-review-submit.js';

type GitFile = LocalCheckInput['files'][number];

export async function checkLocalGit(input: {
  directory: string;
  authorizedPaths: string[];
  policy: LocalCheckInput['policy'];
  checkers: ProjectCheckers;
  isCurrent(): boolean;
  signal: AbortSignal;
}) {
  const workspace = await bindWorkspace(input.directory);
  const git = async (args: string[]) => (await runLocalGit(args, {
    cwd: workspace.root, signal: input.signal, readOnly: true, maxStdoutBytes: 2 * 1024 * 1024,
  })).stdout;
  if ((await git(['rev-parse', '--show-prefix'])).trim()) throw new Error('Git review requires the authorized repository root');
  const capture = async () => {
    const changed = await git(['diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', 'HEAD', '--']);
    const untracked = await git(['ls-files', '-z', '--others', '--exclude-standard']);
    const entries = changed.split('\0').slice(0, -1);
    const files: GitFile[] = [];
    for (let i = 0; i < entries.length; i += 2) {
      const [status, file] = entries.slice(i, i + 2);
      files.push({ path: relativeFile(file), filetype: '', action: status === 'D' ? 'delete' : status === 'A' ? 'add' : 'edit' });
    }
    for (const file of untracked.split('\0').slice(0, -1)) files.push({ path: relativeFile(file), filetype: '', action: 'add' });
    return files;
  };
  const files = await capture();
  const authorized = new Set(input.authorizedPaths);
  const selected = files.filter(file => authorized.has(file.path)).map(file => file.path);
  const before = await workspaceDigests(workspace, selected);
  const result = await runLocalCheck({ directory: workspace.root, files, targetType: 'local_git',
    policy: input.policy, authorizedPaths: input.authorizedPaths }, input.checkers, input.isCurrent, workspace.root, workspace);
  if (JSON.stringify(await capture()) !== JSON.stringify(files) ||
    detectDigestDrift(before, await workspaceDigests(workspace, selected)).length) throw new Error('Git files changed during local checks');
  return result;
}

export function diffAfterBytes(path: string, result: MekaReviewFileDiffResponse, fullFile: boolean, expectedDigest?: string): Buffer {
  if (result.binary || result.truncated || /[\0\ufffd]/u.test(result.diff)) throw new Error('Incomplete remote Git file evidence');
  const prefix = `Untracked file: ${path}\n\n`;
  if (result.diff.startsWith(prefix)) {
    const bytes = Buffer.from(result.diff.slice(prefix.length));
    if (expectedDigest && sha256(bytes) !== expectedDigest) throw new Error('Remote Git content differs from the review snapshot');
    return bytes;
  }
  const patch = result.diff.slice(result.diff.lastIndexOf('\ndiff --git ') + 1);
  const diff = parseGitDiff(patch, { source: 'unstaged', pathHint: path });
  const [hunk] = diff.hunks;
  if (diff.hunks.length !== 1 || !hunk || hunk.newStart !== 1 ||
    (!fullFile && hunk.oldLines !== 0 && !expectedDigest)) throw new Error('Remote Git did not return complete file contents');
  const lines = hunk.lines.filter(line => line.type !== 'delete');
  if (lines.length !== hunk.newLines) throw new Error('Incomplete remote Git patch');
  const bytes = Buffer.from(lines.map(line => line.content + (line.noTrailingNewLine ? '' : '\n')).join(''));
  if (expectedDigest && sha256(bytes) !== expectedDigest) throw new Error('Remote Git content differs from the review snapshot');
  return bytes;
}

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function checkRemoteGit(input: {
  targetType: Extract<LocalCheckTarget, 'mcpr_remote_git' | 'psb_remote_git'>;
  files: GitFile[];
  authorizedPaths: string[];
  policy: LocalCheckInput['policy'];
  checkers: ProjectCheckers;
  assertCurrent(): Promise<void>;
  read(file: GitFile): Promise<Buffer | null>;
}) {
  const files = new Map(input.files.map(file => [file.path, file]));
  const source: LocalCheckFiles = {
    assertCurrent: input.assertCurrent,
    async withFile(name, check) {
      const bytes = await input.read(files.get(name)!);
      if (bytes === null) return false;
      await check(BigInt(bytes.length), async consume => consume(bytes));
      return true;
    },
  };
  return runLocalCheck({ directory: '', files: input.files, targetType: input.targetType, policy: input.policy,
    authorizedPaths: input.authorizedPaths }, input.checkers, () => true, undefined, undefined, source);
}

export async function captureGitRepair(files: GitFile[], read: (file: GitFile) => Promise<MekaReviewFileDiffResponse>) {
  const fileDigests: FileDigests = Object.create(null);
  const patches: string[] = [];
  for (const file of files) {
    const diff = await read(file);
    if (diff.binary || diff.truncated || !diff.diff.startsWith('diff --git ') || diff.diff.includes('\ndiff --git '))
      throw new Error('Git repair requires a complete single-file patch');
    fileDigests[file.path] = file.action === 'delete' ? null : sha256(diffAfterBytes(file.path, diff, true));
    patches.push(diff.diff);
  }
  return { fileDigests, diffText: patches.join('\n') };
}
