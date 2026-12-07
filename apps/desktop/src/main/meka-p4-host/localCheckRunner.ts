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
export interface LocalCheckInput { directory: string; files: z.infer<typeof localFileSchema>[]; policy: LocalPolicy }
export interface LocalIssue { file: string; line?: number; rule: string; severity: 'error' | 'warning'; message: string; autoFixable: boolean }
export interface LocalCheckResult { passed: boolean; checkRevision: string; issues: LocalIssue[]; policyTampered: boolean }
// Functions and allowlist originate in the host project binding. The rules package only selects IDs.
export type ProjectCheckers = ReadonlyMap<string, (input: Readonly<LocalCheckInput>) => Promise<LocalIssue[]>>;
export async function runLocalCheck(input: LocalCheckInput, checkers: ProjectCheckers = new Map(), isCurrent = () => true, authorizedRoot?: string, boundWorkspace?: WorkspaceFiles): Promise<LocalCheckResult> {
  const issues: LocalIssue[] = [];
  const issue = (file: string, rule: string, message: string, autoFixable = false) => issues.push({ file, rule, message, severity: 'error', autoFixable });
  const checkCurrent = () => { if (!isCurrent()) throw new Error('Workspace authorization expired'); };
  const parsed = localPolicySchema.safeParse(input.policy);
  if (!parsed.success) {
    issue('', 'invalid-policy', 'Unrecognized or invalid local policy');
    return { passed: false, checkRevision: typeof input.policy?.policyRevision === 'string' ? input.policy.policyRevision : '', issues, policyTampered: true };
  }
  const policy = parsed.data;
  let policyTampered = false;
  for (const id of policy.checkerIds ?? []) {
    if (!checkers.has(id)) { issue('', 'checker-not-allowed', 'Unapproved project checker: ' + id); policyTampered = true; }
  }
  const workspace = boundWorkspace ?? await bindWorkspace(input.directory, authorizedRoot);
  if (boundWorkspace && workspace.root !== input.directory) throw new Error('Local check workspace binding mismatch');
  await workspace.assertRoot();
  const files = [];
  for (const entry of input.files) {
    checkCurrent();
    const name = entry.path;
    try {
      const file = relativeFile(name);
      files.push({ ...entry, path: file });
      if (protectedFile(file, policy.protectedPaths)) { issue(file, 'protected-path', 'Review policy or configuration changed'); policyTampered = true; }
      if (policy.allowedPathPrefixes && !pathListed(file, policy.allowedPathPrefixes)) issue(file, 'path', 'File outside allowed project paths');
      if (policy.asciiPaths && /[^\x20-\x7e]/.test(file)) issue(file, 'ascii-path', 'Path contains non-ASCII characters');
      const present = await workspace.withFile(file, async (handle, info) => {
        if (policy.maxFileBytes !== undefined && info.size > BigInt(policy.maxFileBytes)) {
          issue(file, 'size', 'File exceeds project size limit');
        } else if (policy.encoding && !binaryFile(file, entry.filetype)) {
          const decoder = new TextDecoder('utf-8', { fatal: true });
          try {
            await readBounded(handle, info, bytes => { checkCurrent(); decoder.decode(bytes, { stream: true }); });
            decoder.decode();
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw e;
            issue(file, 'encoding', 'Invalid UTF-8 text');
          }
        }
        return true;
      });
      if ((present === null) !== entry.action.endsWith('delete')) issue(file, 'workspace-file', 'File presence does not match its action');
    } catch { issue(name, 'workspace-file', 'Workspace file could not be checked'); }
  }
  if (!issues.length) {
    for (const id of new Set(policy.checkerIds)) {
      checkCurrent();
      await workspace.assertRoot();
      try { issues.push(...await checkers.get(id)!({ directory: workspace.root, files, policy })); }
      catch { issue('', id, 'Project checker failed'); }
    }
  }
  checkCurrent();
  await workspace.assertRoot();
  return { passed: !issues.some(item => item.severity === 'error'), checkRevision: policy.policyRevision, issues, policyTampered };
}
