import path from 'node:path';
import { z } from 'zod';

/** null records an absent file, distinct from the SHA-256 of zero bytes. */
export type FileDigests = Record<string, string | null>;
export function relativeFile(value: string): string {
  const name = value.replaceAll('\\', '/');
  if (name.includes('...') || /[\x00-\x1f<>:"|?*]/u.test(name) || name.split('/').some(part =>
    !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))) {
    throw new Error('Invalid workspace-relative file');
  }
  return name;
}
export function detectDigestDrift(expectedDigests: FileDigests, currentDigests: FileDigests): string[] {
  return [...new Set([...Object.keys(expectedDigests), ...Object.keys(currentDigests)])].filter(file =>
    !Object.hasOwn(expectedDigests, file) || !Object.hasOwn(currentDigests, file) || expectedDigests[file] !== currentDigests[file]).sort();
}
export const guardPolicySchema = z.strictObject({
  highRiskPaths: z.array(z.string()).optional(), protectedPaths: z.array(z.string()).optional(),
  maxAddedSuppressions: z.number().int().min(0).max(2).optional(),
});
export type GuardPolicy = z.infer<typeof guardPolicySchema>;
export const guardFileSchema = z.object({ path: z.string(), action: z.string(), filetype: z.string(), isBinary: z.boolean(), isExclusiveLock: z.boolean() });
export type GuardFile = z.infer<typeof guardFileSchema>;
export interface GuardInput {
  authorizedPaths: string[]; currentFiles: GuardFile[]; diffText: string; policy?: GuardPolicy;
  requiredDiffPaths?: string[];
}
export function binaryFile(file: string, type = ''): boolean {
  return /^(?:[culx]*binary|resource|apple|ubinary|tempobj)/i.test(type) || /\.(?:uasset|umap|dds|tga|png|jpe?g|gif|bmp|psd|fbx|xlsx?|xlsm|zip|exe|dll|pdf|webp|tiff?|wav|mp[34])$/i.test(file);
}
export function exclusiveType(type: string): boolean { return /\+[^+]*l/.test(type); }
export type P4FileAction = 'add' | 'edit' | 'delete' | 'move/add' | 'move/delete' | 'branch' | 'integrate' | 'import';
export function p4FileAction(value: string): P4FileAction {
  if (!/^(?:add|edit|delete|move\/add|move\/delete|branch|integrate|import)$/u.test(value)) throw new Error('Unsupported Perforce file action');
  return value as P4FileAction;
}
export function pathListed(file: string, entries: string[] = []): boolean {
  return entries.some(entry => {
    const prefix = relativeFile(entry.replace(/\/$/, ''));
    return file === prefix || file.startsWith(prefix + '/');
  });
}
export function protectedFile(file: string, entries?: string[]): boolean {
  return /(^|\/)(?:\.github\/workflows\/|\.gitlab-ci|\.eslintrc|eslint\.config\.|\.pre-commit|\.prettierrc|(?:\.p4config|\.p4ignore|\.eslintignore|\.gitattributes|\.npmrc|\.pylintrc|ruff\.toml|pytest\.ini)$|(?:jest|vitest|prettier|ruff)\.config\.|(?:package\.json|pyproject\.toml|tsconfig(?:\.[\w-]+)?\.json|tox\.ini|setup\.cfg|\.golangci\.yml|\.flake8)$|scripts\/(?:ci\/|check-|guard))/i.test(file) || pathListed(file, entries);
}
const testFile = /(?:^|\/)(?:__tests__|tests?)\/|(?:\.test|\.spec|_test)\.[^/]+$|(?:^|\/)test_[^/]+$/i;
const disabledTest = /\b(?:(?:test|it|describe)\s*(?:\.\s*skip|\[\s*['"]skip['"]\s*\])|x(?:it|test|describe)\s*\()/;
function relatedTest(file: string, source: string): boolean {
  if (!testFile.test(file)) return false;
  const dir = path.posix.dirname(source), stem = path.posix.parse(source).name;
  const testDir = path.posix.dirname(file), base = path.posix.parse(file).name;
  return [dir, ...['__tests__', 'tests', 'test'].map(t => path.posix.join(dir, t))].includes(testDir) &&
    [stem + '.test', stem + '.spec', stem + '_test', 'test_' + stem].includes(base);
}
export function evaluateAutoFixGuards({ authorizedPaths, currentFiles, diffText, policy = {}, requiredDiffPaths = [] }: GuardInput) {
  const authorized = authorizedPaths.map(relativeFile);
  const blocked = new Set<string>();
  let policyTampered = false;
  const files = new Set(currentFiles.map(f => relativeFile(f.path)));
  const assess = (file: string) => {
    if (protectedFile(file, policy.protectedPaths)) { policyTampered = true; blocked.add(file); }
    if (!files.has(file) || (!authorized.includes(file) && !authorized.some(src => relatedTest(file, src))) ||
      /(^|\/)(?:\.git|\.github|\.cindy|security|auth|payments|migrations|ci|build)(\/|$)/i.test(file) ||
      pathListed(file, policy.highRiskPaths) || binaryFile(file)) blocked.add(file);
  };
  for (const f of currentFiles) {
    const file = relativeFile(f.path);
    assess(file);
    if (f.isBinary || f.isExclusiveLock || binaryFile(file, f.filetype) || exclusiveType(f.filetype)) blocked.add(file);
    if (/delete|move|rename/i.test(f.action) && testFile.test(file)) { policyTampered = true; blocked.add(file); }
  }
  let file = '', inHunk = false, suppressions = 0;
  const diffPaths = new Set<string>();
  let hunk: { file: string; old: number; next: number } | undefined;
  const suppressionFiles = new Set<string>();
  const lines = diffText.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const hunkBody = !!hunk && /^[ +\-]/.test(line);
    if (hunk && line !== '\\ No newline at end of file') {
      if (hunkBody) {
        if (line[0] !== '+') hunk.old--;
        if (line[0] !== '-') hunk.next--;
      }
      if (!hunkBody || hunk.old < 0 || hunk.next < 0) {
        blocked.add(hunk.file || '(incomplete diff)');
        hunk = undefined;
      } else if (!hunk.old && !hunk.next) {
        if (hunk.file) diffPaths.add(hunk.file);
        hunk = undefined;
      }
    }
    if (!hunkBody && line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) inHunk = false;
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (!header) { blocked.add('(unrecognized diff path)'); continue; }
      const from = relativeFile(header[1]);
      file = relativeFile(header[2]); assess(from); assess(file);
      if (from !== file && testFile.test(from)) { policyTampered = true; blocked.add(from); }
    } else if (/^(?:rename|copy) (?:from|to) /.test(line)) {
      file = relativeFile(line.replace(/^(?:rename|copy) (?:from|to) /, '')); assess(file);
      if (line.startsWith('rename from ') && testFile.test(file)) { policyTampered = true; blocked.add(file); }
    } else if (line.startsWith('==== ')) {
      blocked.add('(use workspace-relative unified diff headers)');
    } else if (line.startsWith('@@')) {
      inHunk = true;
      const range = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (range) hunk = { file, old: Number(range[1] ?? 1), next: Number(range[2] ?? 1) };
      else blocked.add(file || '(incomplete diff)');
    }
    else if (!inHunk && /^(?:---|\+\+\+) /.test(line)) {
      const name = line.slice(4).split('\t')[0];
      if (name === '/dev/null') {
        if (line.startsWith('+++') && testFile.test(file)) { policyTampered = true; blocked.add(file); }
      } else { file = relativeFile(name.replace(/^[ab]\//, '')); assess(file); }
    } else if (line.startsWith('deleted file mode ') && testFile.test(file)) {
      policyTampered = true; blocked.add(file);
    } else if (/^Binary files |^GIT binary patch/.test(line)) blocked.add(file || '(binary diff)');
    else if (line.startsWith('+') && disabledTest.test(line)) {
      policyTampered = true; blocked.add(file || '(diff)');
    }
    else if (line.startsWith('+') && /eslint-disable|@ts-ignore|\bnoqa\b/i.test(line)) {
      suppressions += line.match(/eslint-disable|@ts-ignore|\bnoqa\b/gi)!.length;
      suppressionFiles.add(file || '(diff)');
    } else if (line.startsWith('-') && /\b(?:assert\w*\b|expect\s*\(|(?:it|test|describe)\s*\(|def test_|func Test)/.test(line)) {
      policyTampered = true; blocked.add(file || '(diff)');
    }
  }
  if (hunk) blocked.add(hunk.file || '(incomplete diff)');
  if (suppressions > (policy.maxAddedSuppressions ?? 2)) {
    policyTampered = true; for (const name of suppressionFiles) blocked.add(name);
  }
  for (const required of requiredDiffPaths.map(relativeFile)) if (!diffPaths.has(required)) blocked.add(required);
  return { passed: !blocked.size, policyTampered, blockedFiles: [...blocked].sort() };
}
