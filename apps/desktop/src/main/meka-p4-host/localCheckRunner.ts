import { z } from 'zod';
import { binaryFile, guardFileSchema, pathListed, protectedFile, relativeFile } from './p4Guards.js';
import { bindWorkspace, readBounded, type WorkspaceFiles } from './p4WorkspaceFiles.js';

export const localPolicySchema = z.strictObject({
  policyRevision: z.string().trim().min(1), asciiPaths: z.boolean().optional(),
  allowedPathPrefixes: z.array(z.string()).optional(), maxFileBytes: z.number().int().nonnegative().optional(),
  encoding: z.literal('utf-8').optional(), protectedPaths: z.array(z.string()).optional(),
  checkerIds: z.array(z.string().min(1)).optional(),
});
export type LocalPolicy = z.infer<typeof localPolicySchema>;
export const localFileSchema = guardFileSchema.pick({ path: true, action: true, filetype: true });
export const localCheckTargets = ['local_p4', 'local_git', 'mcpr_remote_git', 'psb_remote_git'] as const;
export type LocalCheckTarget = typeof localCheckTargets[number];
export interface LocalCheckInput {
  directory: string;
  files: Array<z.infer<typeof localFileSchema> & { isBinary?: boolean }>;
  policy: LocalPolicy;
  targetType?: LocalCheckTarget;
  authorizedPaths?: string[];
}
export interface LocalIssue { file: string; line?: number; rule: string; severity: 'error' | 'warning'; message: string; autoFixable: boolean }
export interface LocalCheckReportItem {
  rule: string; name: string; passed: boolean; severity: 'error' | 'warning' | 'info';
  file?: string; line?: number; message: string; autoFixable?: boolean;
}
export interface LocalCheckReport { passed: boolean; durationMs: number; summary: string; items: LocalCheckReportItem[] }
export interface LocalCheckResult extends LocalCheckReport { checkRevision: string; issues: LocalIssue[]; policyTampered: boolean; autoFixEligible?: boolean }
export type ProjectCheckers = ReadonlyMap<string, (input: Readonly<LocalCheckInput>) => Promise<LocalIssue[]>>;
export interface LocalCheckFiles {
  assertCurrent(): void | Promise<void>;
  withFile(file: string, check: (size: bigint | undefined, read: (consume: (bytes: Buffer) => void) => Promise<void>,
    addedLines?: readonly { line: number; content: string }[]) => Promise<void>): Promise<boolean>;
}
export function workspaceCheckFiles(workspace: WorkspaceFiles): LocalCheckFiles {
  return {
    assertCurrent: () => workspace.assertRoot(),
    async withFile(file, check) {
      return await workspace.withFile(file, async (handle, info) => {
        await check(info.size, consume => readBounded(handle, info, consume));
        return true;
      }) === true;
    },
  };
}
const conflictMarker = /^(?:<{7,}(?:\s|$)|={7,}\s*$|>{7,}(?:\s|$))/u;
const defaultMaxBytes = 8 * 1024 * 1024;

export async function runLocalCheck(input: LocalCheckInput, checkers: ProjectCheckers = new Map(), isCurrent = () => true,
  authorizedRoot?: string, boundWorkspace?: WorkspaceFiles, boundFiles?: LocalCheckFiles): Promise<LocalCheckResult> {
  const started = performance.now();
  const issues: LocalIssue[] = [];
  const issue = (file: string, rule: string, message: string, autoFixable = false, line?: number) =>
    issues.push({ file, rule, message, severity: 'error', autoFixable, ...(line === undefined ? {} : { line }) });
  const checkCurrent = () => { if (!isCurrent()) throw new Error('Workspace authorization expired'); };
  const result = (checkRevision: string, policyTampered: boolean): LocalCheckResult => {
    const passed = !issues.some(item => item.severity === 'error');
    const items: LocalCheckReportItem[] = issues.slice(0, 4096).map(({ rule, file, ...item }) => ({
      ...item, rule, name: rule, passed: false, ...(file && safeReportPath(file) ? { file } : {}),
    }));
    if (!items.length) items.push({ rule: 'hard-gates', name: 'Repository hard gates', passed: true, severity: 'info', message: 'All hard gates passed' });
    return { passed, checkRevision, policyTampered, issues, durationMs: Math.round(performance.now() - started),
      summary: issues.length ? `${issues.length} check finding(s)` : 'All hard gates passed', items };
  };
  const parsed = localPolicySchema.safeParse(input.policy);
  if (!parsed.success) {
    issue('', 'invalid-policy', 'Unrecognized or invalid local policy');
    return result(typeof input.policy?.policyRevision === 'string' ? input.policy.policyRevision : '', true);
  }
  const policy = parsed.data;
  let policyTampered = false;
  for (const id of policy.checkerIds ?? []) {
    if (!checkers.has(id)) { issue('', 'checker-not-allowed', 'Unapproved project checker: ' + id); policyTampered = true; }
  }
  const workspace = boundFiles ? undefined : boundWorkspace ?? await bindWorkspace(input.directory, authorizedRoot);
  if (boundWorkspace && boundWorkspace.root !== input.directory) throw new Error('Local check workspace binding mismatch');
  const source = boundFiles ?? workspaceCheckFiles(workspace!);
  await source.assertCurrent();
  const selection = input.authorizedPaths && new Set(input.authorizedPaths.map(relativeFile));
  const seen = new Set<string>();
  const files = [];
  for (const entry of input.files) {
    checkCurrent();
    await source.assertCurrent();
    const name = entry.path;
    try {
      const file = relativeFile(name);
      if (seen.has(file)) {
        issue(file, 'selection', 'Duplicate file in change inventory');
        continue;
      }
      seen.add(file);
      if (selection && !selection.has(file)) {
        issue(file, 'authorized-path', 'Changed file is outside the authorized selection');
        continue;
      }
      files.push({ ...entry, path: file });
      if (protectedFile(file, policy.protectedPaths)) { issue(file, 'protected-path', 'Review policy or configuration changed'); policyTampered = true; }
      if (policy.allowedPathPrefixes && !pathListed(file, policy.allowedPathPrefixes)) issue(file, 'path', 'File outside allowed project paths');
      if (policy.asciiPaths && /[^\x20-\x7e]/.test(file)) issue(file, 'ascii-path', 'Path contains non-ASCII characters');
      const present = await source.withFile(file, async (size, read, addedLines) => {
        if (size !== undefined && size > BigInt(policy.maxFileBytes ?? defaultMaxBytes)) {
          issue(file, 'size', 'File exceeds project size limit');
        } else if (!entry.isBinary && !binaryFile(file, entry.filetype)) {
          if (addedLines) {
            const marker = addedLines.find(row => conflictMarker.test(row.content));
            if (marker) issue(file, 'conflict-marker', 'Unresolved merge conflict marker', true, marker.line);
            return;
          }
          const utf16 = /^utf16(?:\+|$)/iu.test(entry.filetype);
          if (utf16 && policy.encoding === 'utf-8') {
            issue(file, 'encoding', 'Invalid UTF-8 text');
            return;
          }
          try {
            const chunks: string[] = [];
            let decoder = utf16 ? undefined : new TextDecoder('utf-8', { fatal: true });
            let prefix = Buffer.alloc(0);
            await read(bytes => {
              checkCurrent();
              if (!decoder) {
                bytes = prefix.length ? Buffer.concat([prefix, bytes]) : bytes;
                if (bytes.length < 2) { prefix = Buffer.from(bytes); return; }
                decoder = new TextDecoder(bytes.readUInt16BE(0) === 0xfeff ? 'utf-16be' : 'utf-16le', { fatal: true });
                prefix = Buffer.alloc(0);
              }
              chunks.push(decoder.decode(bytes, { stream: true }));
            });
            chunks.push(decoder?.decode() ?? new TextDecoder('utf-16le', { fatal: true }).decode(prefix));
            const text = chunks.join('');
            const marker = text.split(/\r?\n/u).findIndex(line => conflictMarker.test(line));
            if (marker >= 0) issue(file, 'conflict-marker', 'Unresolved merge conflict marker', true, marker + 1);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw e;
            issue(file, 'encoding', utf16 ? 'Invalid UTF-16 text' : 'Invalid UTF-8 text');
          }
        }
      });
      if (!present !== entry.action.endsWith('delete')) issue(file, 'workspace-file', 'File presence does not match its action');
    } catch {
      checkCurrent();
      await source.assertCurrent();
      issue(name, 'workspace-file', 'Workspace file could not be checked');
    }
  }
  if (selection) for (const file of selection) {
    if (!seen.has(file)) issue(file, 'selection', 'Authorized file is missing from the change inventory');
  }
  if (!issues.length) {
    for (const id of new Set(policy.checkerIds)) {
      checkCurrent();
      await source.assertCurrent();
      try { issues.push(...await checkers.get(id)!({ ...input, directory: workspace?.root ?? input.directory, files, policy })); }
      catch { issue('', id, 'Project checker failed'); }
    }
  }
  checkCurrent();
  await source.assertCurrent();
  return result(policy.policyRevision, policyTampered);
}

function safeReportPath(file: string): boolean {
  try { return relativeFile(file) === file; } catch { return false; }
}
