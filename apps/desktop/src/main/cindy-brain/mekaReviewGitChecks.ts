import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { parseGitDiff } from '../git-review/diffParser.js';
import { runLocalGit } from '../git-review/gitRunner.js';
import { bindWorkspace, detectDigestDrift, relativeFile, runLocalCheck, workspaceDigests,
  type FileDigests, type LocalCheckFiles, type LocalCheckInput, type LocalCheckTarget, type ProjectCheckers } from '../meka-p4-host/index.js';
import type { MekaReviewFileDiffResponse } from '../../shared/meka-review-submit.js';
import { MCPR_CAPABILITY_CONTRACT_VERSION } from '../../shared/mcpr-plugin-capability.js';
import type { MekaRouterService } from '../meka-settings/routerService.js';

type GitFile = LocalCheckInput['files'][number];
type RemoteFile = Buffer | { size?: number; addedLines: ReadonlyArray<{ line: number; content: string }> } | { size: number; binary: true };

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

export function remoteBinaryFile(size: unknown): RemoteFile {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Error('Missing remote Git binary size');
  return { size, binary: true };
}

export async function readMcprHeadFileSize(call: MekaRouterService['callPluginCapability'], instanceId: string,
  file: string, headSha: string, submodulePath?: string): Promise<number> {
  const name = relativeFile(file);
  const parent = posix.dirname(name);
  const response = await call({ route: 'git.tree', contractVersion: MCPR_CAPABILITY_CONTRACT_VERSION,
    input: { instanceId, ...(parent !== '.' ? { path: parent } : {}),
    ...(submodulePath ? { submodulePath: relativeFile(submodulePath) } : {}) } });
  const output = response.ok && response.output as { commitSha?: unknown; entries?: { path?: unknown; type?: unknown; size?: unknown }[] };
  if (!response.ok || response.route !== 'git.tree' || response.contractVersion !== MCPR_CAPABILITY_CONTRACT_VERSION ||
    !output || output.commitSha !== headSha || !Array.isArray(output.entries)) throw new Error('Remote Git snapshot changed');
  const matches = output.entries.filter(entry => entry?.path === name && entry.type === 'file');
  const size = matches.length === 1 ? matches[0].size : undefined;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Error('Missing remote Git binary size');
  return size;
}

export function psbGitFileEvidence(file: GitFile, result: MekaReviewFileDiffResponse, size?: number, digest?: string): RemoteFile {
  if (result.binary) return remoteBinaryFile(size);
  if (file.action === 'add') return diffAfterBytes(file.path, result, false, digest);
  const patch = checkedPatch(file.path, result);
  if (patch.status === 'added') return diffAfterBytes(file.path, result, false, digest);
  if (!patch.hunks.length && !result.diff.startsWith('diff --git ')) throw new Error('Missing remote Git patch');
  const [first] = patch.hunks;
  if (patch.hunks.length === 1 && first?.newStart === 1 && digest) {
    const bytes = patchAfterBytes(patch, true);
    if (sha256(bytes) === digest) return bytes;
    if (first.oldLines === 0 || size === bytes.length) throw new Error('Remote Git content differs from the review snapshot');
  }
  const addedLines = patch.hunks.flatMap(hunk => hunk.lines.flatMap(line => line.type === 'add' && line.newLineNumber !== null
    ? [{ line: line.newLineNumber, content: line.content }] : []));
  return { size, addedLines };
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
  assertCurrent(): void;
  read(file: GitFile): Promise<RemoteFile | null>;
}) {
  const files = new Map(input.files.map(file => [file.path, file]));
  const source: LocalCheckFiles = {
    assertCurrent: input.assertCurrent,
    async withFile(name, check) {
      const evidence = await input.read(files.get(name)!);
      if (evidence === null) return false;
      if (Buffer.isBuffer(evidence)) await check(BigInt(evidence.length), async consume => consume(evidence));
      else await check(evidence.size === undefined ? undefined : BigInt(evidence.size), async () => {},
        'addedLines' in evidence ? evidence.addedLines : []);
      return true;
    },
  };
  return runLocalCheck({ directory: '', files: input.files, targetType: input.targetType, policy: input.policy,
    authorizedPaths: input.authorizedPaths }, input.checkers, () => true, undefined, undefined, source);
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
