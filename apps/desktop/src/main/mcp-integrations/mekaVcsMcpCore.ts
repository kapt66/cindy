import type { McpProvider, McpProviderContext } from '@cindy/maker-core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SubmitError, redactSubmitErrorText, toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { isValidMekaGitTargetId, MEKA_REVIEW_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_SUMMARY_MAX_LENGTH, type MekaReviewSubmitBatchRunReceipt,
  type MekaReviewInfoOptions, type MekaReviewInfoResult, type MekaReviewTarget } from '../../shared/meka-review-submit.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
import { mekaExecTool, type MekaExecInput } from './mekaExecToolCore.js';
import { mekaUnityTool, type MekaUnityInput } from './mekaUnityToolCore.js';
import { safeMekaSubmitHttpsUrl } from '@cindy/maker-shared/meka-submit-receipt';
import type { ReviewConfirmationClaim, ReviewConfirmationIssue, ReviewConfirmationRequest } from './mekaReviewConfirmationStore.js';

export const MEKA_SUBMIT_PROVIDER_ID = 'meka-submit';
export const MEKA_VCS_MCP_SERVER_NAME = 'meka_submit';
const mcprInstanceId = z.string().min(1).max(128).refine(value => /^[A-Za-z0-9._-]+$/u.test(value), 'Invalid instance ID');
const instanceId = z.string().min(1).max(512).refine(isValidMekaGitTargetId, 'Invalid instance ID');
const relativePath = z.string().min(1).max(4096).refine(value =>
  !/[\\:\p{Cc}]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..'));
const branch = z.string().min(1).max(120).refine(value => /^[^-\s\p{Cc}][^\s\p{Cc}]*$/u.test(value), 'Invalid Git ref');
const isNumberId = (value: string) => /^[1-9]\d{0,15}$/u.test(value) && Number.isSafeInteger(Number(value));
const numberId = z.string().min(1).max(16).refine(isNumberId, 'Invalid numeric ID');
const changelistId = z.string().min(1).max(16)
  .refine(value => value.toLowerCase() === 'default' || isNumberId(value), 'Expected default or a numbered changelist')
  .transform(value => value.toLowerCase());
const workspacePath = z.string().trim().min(1).max(4096);
const reviewerName = z.string().trim().min(1).max(254).refine(value => Boolean(normalize(value)));
const canonicalJiraKey = z.string().trim().refine(value => /^[A-Za-z][A-Za-z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(value), 'Invalid Jira issue key');
const jiraReference = z.string().max(512).refine(value => !/[\p{Cc}\u2028\u2029]/u.test(value), 'Use a single line')
  .trim().min(1).refine(value => {
    const { normalizedKey, number } = normalizeJiraQuery(value);
    return Boolean(normalizedKey || number) || /^[\p{L}][\p{L}\p{N} ]*$/u.test(value);
  }, 'Invalid Jira reference').describe('Jira key, shorthand such as SAGA30 or #30, or a unique title keyword.');
const fields = {
  jiraKey: jiraReference,
  summary: z.string().trim().min(1).max(MEKA_REVIEW_SUMMARY_MAX_LENGTH).refine(value => /^[^\p{Cc}\u2028\u2029]+$/u.test(value), 'Expected a single line without control characters'),
  description: z.string().trim().min(1).max(MEKA_REVIEW_DESCRIPTION_MAX_LENGTH),
  reviewers: z.array(reviewerName).min(1).max(32),
};
const p4Exec = z.strictObject({
  workspacePath: workspacePath.optional().describe('A bound Perforce workspace or a directory within it. Specify files relative to workspacePath or the bound workspace root.'),
  subcommand: z.enum(['info', 'status', 'opened', 'diff', 'add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync',
    'changes', 'describe', 'shelve', 'unshelve', 'client']),
  files: z.array(z.string().min(1).max(4096)).max(4096).optional(),
  changelist: changelistId.optional().describe('Use default with reopen, add, edit, delete, or reconcile, or provide a numbered changelist.'),
  targetChangelist: numberId.optional(),
  preview: z.boolean().optional(),
}).superRefine((input, ctx) => {
  if (input.changelist === 'default' && !['reopen', 'add', 'edit', 'delete', 'reconcile'].includes(input.subcommand)) {
    ctx.addIssue({ code: 'custom', path: ['changelist'], message: 'Default is only accepted for reopen, add, edit, delete, or reconcile' });
  }
  if (input.subcommand !== 'status' && input.files?.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['files'], message: 'Specify at least one file or omit files' });
  }
  input.files?.forEach((file, index) => {
    if (['status', 'sync'].includes(input.subcommand) && ['...', '.', './...'].includes(file)) return;
    if (!relativePath.safeParse(file).success) ctx.addIssue({ code: 'custom', path: ['files', index], message: 'Invalid workspace-relative file' });
  });
});
const p4Scope = { workspacePath: workspacePath.optional().describe('Local Perforce workspace directory, or for PSB remote workspaces a workspaceId, repositoryId, relative path, or name from meka_review_lookup(mode: "instances").'), files: z.array(relativePath).min(1).max(4096).optional(),
  changelist: changelistId
    .transform(value => value.toLowerCase() === 'default' ? undefined : value).optional()
    .describe('Omit or use default to create a new pending changelist. Use a number to select an existing changelist.'),
  updateReviewId: numberId.optional(),
  allowReopenFromChangelists: z.array(numberId).max(20).optional()
    .describe('Source pending changelist numbers explicitly authorized for moving selected files to a separate review, for example ["6646816"].'),
};
const confirmationFields = {
  confirmationToken: z.string().optional().describe('One-time token returned by meka_pick_review_info for this submission.'),
  chatConfirmed: z.boolean().optional().describe('Headless fallback only. Set true after the user explicitly confirms this exact submission in chat.'),
};
const keepLocalEdits = z.boolean().optional().describe('Prefill the P4 choice only when the user explicitly asks to keep or restore local edits. Omit at publication to use the confirmed choice.');
const p4Review = z.strictObject({ ...fields, ...p4Scope, ...confirmationFields, keepLocalEdits });
const gitTarget = {
  instanceId: instanceId.optional().describe('Omit for the current MCPRouter or PSB session or its only bound repository. Use meka_review_lookup with mode instances to discover choices.'),
  submodulePath: relativePath.max(512).optional(),
};
const gitCommandFields = ['subcommand', 'args', 'timeoutMs'] as const;
const gitExecFields = {
  read: gitCommandFields,
  write: gitCommandFields,
  compare: ['targetBranch'],
  diff: ['baseRef', 'headRef', 'mode', 'paths'],
  fetch: [],
  pull: [],
  preview: [],
  status: [],
} as const;
type GitExecAction = keyof typeof gitExecFields;
const gitExec = z.strictObject({
  ...gitTarget,
  action: z.enum(Object.keys(gitExecFields) as GitExecAction[]),
  subcommand: z.string().min(1).max(40).refine(value => /^[a-z][a-z-]*$/u.test(value), 'Invalid Git subcommand').optional(),
  args: z.array(z.string().max(4096).refine(value => /^[^\p{Cc}]*$/u.test(value), 'Git arguments cannot contain control characters')).max(64).optional(),
  timeoutMs: z.int().min(1000).max(60_000).optional(),
  targetBranch: branch.optional(),
  baseRef: branch.optional(),
  headRef: branch.optional(),
  mode: z.enum(['patch', 'stat', 'numstat']).optional(),
  paths: z.array(relativePath).min(1).max(128).optional(),
}).superRefine((input, ctx) => {
  const allowed: readonly string[] = gitExecFields[input.action];
  for (const field of Object.keys(input)) {
    if (field === 'action' || Object.hasOwn(gitTarget, field) || allowed.includes(field)) continue;
    ctx.addIssue({ code: 'custom', path: [field], message: 'Unavailable for action ' + input.action });
  }
  if (allowed.includes('subcommand') && input.subcommand === undefined) {
    ctx.addIssue({ code: 'custom', path: ['subcommand'], message: 'Required for action ' + input.action });
  }
});
const gitScope = { ...gitTarget, paths: z.array(relativePath).min(1).max(128).optional(), targetBranch: branch.optional() };
const gitReview = z.strictObject({ ...fields, ...gitScope, ...confirmationFields });
const jiraProjectKey = z.string().min(1).max(48).refine(value => /^[A-Za-z][A-Za-z0-9_]*$/u.test(value), 'Invalid Jira project key').optional();
const pickReviewInfo = z.strictObject({
  vcsKind: z.enum(['p4_review', 'gitlab_mr']),
  ...p4Scope, ...gitScope, keepLocalEdits,
  needJira: z.boolean().default(true),
  needReviewers: z.boolean().default(true),
  summary: fields.summary.optional(),
  projectKey: jiraProjectKey,
  selectedJiraKey: canonicalJiraKey.transform(key => key.toUpperCase()).optional(),
  selectedReviewers: z.array(reviewerName).max(20).optional(),
}).superRefine((input, ctx) => {
  const otherScope = input.vcsKind === 'p4_review' ? gitScope : { ...p4Scope, keepLocalEdits };
  for (const key of Object.keys(otherScope) as (keyof typeof input)[]) {
    if (input[key] !== undefined) ctx.addIssue({ code: 'custom', path: [key], message: 'Unavailable for ' + input.vcsKind });
  }
});
const lookup = z.strictObject({ mode: z.enum(['jira', 'reviewers', 'status', 'diagnose', 'instances']),
  query: z.string().trim().min(1).max(512).optional(),
  projectKey: jiraProjectKey,
  jiraKey: jiraReference.optional(), runId: z.string().min(1).max(128).refine(value => /^[A-Za-z0-9_:-]+$/u.test(value), 'Invalid review run ID').optional(),
  repoKey: z.string().trim().min(1).max(512).optional(), externalId: numberId.optional(),
  showReceipt: z.boolean().optional().describe('Set true on an exact status lookup only when the user explicitly requests to confirm or reuse that specific existing review. Omit for diagnostics.'),
  includeHistory: z.boolean().optional().describe('Include completed and cancelled reviews in a status list. Defaults to false.'),
  limit: z.int().min(1).max(50).optional().describe('Maximum results for Jira, reviewer, or status list queries. Status lists default to 20.'),
  offset: z.int().min(0).optional().describe('Status list offset. Defaults to 0.'),
}).superRefine((input, ctx) => {
  if (input.showReceipt !== undefined && (input.mode !== 'status' || (!input.runId && !input.externalId))) {
    ctx.addIssue({ code: 'custom', path: ['showReceipt'], message: 'Available only for exact status lookups' });
  }
  if (input.mode !== 'jira' && input.jiraKey && !canonicalJiraKey.safeParse(input.jiraKey).success) {
    ctx.addIssue({ code: 'custom', path: ['jiraKey'], message: 'Use a full Jira issue key' });
  }
  if (input.mode === 'status' && !input.runId && !input.externalId) return;
  for (const field of ['includeHistory', 'limit', 'offset'] as const) {
    if (input[field] === undefined) continue;
    if (field === 'limit' && (input.mode === 'jira' || input.mode === 'reviewers')) continue;
    ctx.addIssue({ code: 'custom', path: [field], message: field === 'limit'
      ? 'Available only for Jira, reviewer, and status list queries' : 'Available only for status lists' });
  }
});

export type MekaP4ExecInput = z.output<typeof p4Exec>;
type MekaP4ReviewToolInput = z.output<typeof p4Review>;
export type MekaP4ReviewInput = Omit<MekaP4ReviewToolInput, 'keepLocalEdits' | keyof typeof confirmationFields> & { revertAfterShelve: boolean; workspaceId?: string };
type GitExecParams = z.output<typeof gitExec>;
export type MekaGitExecInput = {
  [Action in GitExecAction]: Pick<GitExecParams, keyof typeof gitTarget | typeof gitExecFields[Action][number]> &
    { action: Action } & (Action extends 'read' | 'write' ? { subcommand: string } : unknown);
}[GitExecAction];
type MekaGitReviewToolInput = z.output<typeof gitReview>;
export type MekaGitReviewInput = Omit<MekaGitReviewToolInput, keyof typeof confirmationFields>;
export type MekaGitInstance = { instanceId: string; name: string; repoKey?: string; submodulePath?: string; source?: 'mcpr' | 'psb' };
export type MekaP4Workspace = { workspaceId: string; name: string; repoKey?: string; repositoryId?: string; source?: 'psb' };
type WithGitInstance<T> = T & { instanceId: string };
export type MekaReviewLookupInput = z.output<typeof lookup>;
type Reviewer = { id: string; name: string; email: string; assignee?: string | null; swarmUsername?: string; gitlabUsername?: string };
export type MekaReviewIdentity = { jiraKey: string; jiraTitle: string; jiraUrl?: string; reviewers: Reviewer[] };
export interface MekaVcsSessionPorts {
  pickReviewInfo(input: MekaReviewInfoOptions): Promise<MekaReviewInfoResult>;
  prepareReviewTarget(target: MekaReviewTarget): Promise<MekaReviewTarget>;
  hasDesktopWindow(): boolean;
  issueConfirmation(target: MekaReviewTarget, confirmation: ReviewConfirmationIssue): string;
  claimConfirmation(token: string, target: MekaReviewTarget, request: ReviewConfirmationRequest): ReviewConfirmationClaim | undefined;
  releaseConfirmation(claim: ReviewConfirmationClaim): void;
  consumeConfirmation(claim: ReviewConfirmationClaim): boolean;
  readP4RevertPreference(): Promise<boolean>;
  psbReviewUrl(jiraKey: string): string;
  p4Exec(input: MekaP4ExecInput): Promise<unknown>;
  p4Review(input: MekaP4ReviewInput, identity: MekaReviewIdentity, beginPublication: () => void): Promise<MekaReviewSubmitBatchRunReceipt>;
  resolveGitInstance(submodulePath?: string): Promise<{ instanceId: string } | { instances: MekaGitInstance[]; source?: 'mcpr' | 'psb' }>;
  resolveGitExecInstance?(explicit?: string, submodulePath?: string): Promise<{ instanceId: string; submodulePath?: string } | undefined>;
  listGitInstances(): Promise<MekaGitInstance[]>;
  listP4Workspaces?(): Promise<MekaP4Workspace[]>;
  gitExec(input: WithGitInstance<MekaGitExecInput>, confirmedDestructive?: true): Promise<unknown>;
  gitReview(input: WithGitInstance<MekaGitReviewInput>, identity: MekaReviewIdentity, beginPublication: () => void): Promise<MekaReviewSubmitBatchRunReceipt>;
  jira(input: { query?: string; projectKey?: string }): Promise<{ items: { key: string; summary: string; url?: string | null }[] }>;
  reviewers(): Promise<{ items: Reviewer[] }>;
  status(input: MekaReviewLookupInput): Promise<unknown>;
  diagnose(input: MekaReviewLookupInput): Promise<unknown>;
  confirmGitWrite(input: WithGitInstance<Extract<MekaGitExecInput, { subcommand: string }>>): Promise<boolean>;
  unity(input: MekaUnityInput): Promise<unknown>;
  exec(input: MekaExecInput): Promise<unknown>;
}
export interface MekaVcsMcpPorts {
  open(context: { sessionId: string; sessionInstanceId?: string; workingDir: string; remoteHostId?: string; mekaProjectId?: string },
    signal: AbortSignal): Promise<MekaVcsSessionPorts>;
}

export function isMekaVcsSelected(vendorOptions?: McpProviderContext['vendorOptions'], remoteHostId?: string | null): boolean {
  if (remoteHostId && isPsbSessionHeaderTransport(remoteHostId)) return true;
  const ids = vendorOptions?.mekaMcpProviderIds;
  if (Array.isArray(ids)) return ids.includes(MEKA_SUBMIT_PROVIDER_ID);
  const projectId = vendorOptions?.mekaProjectId;
  return vendorOptions?.source === 'meka' || (typeof projectId === 'string' && projectId.trim().length > 0) ||
    mcprInstanceId.safeParse(parseMcprRemoteHostId(remoteHostId)).success;
}

function failure(code: string, summary: string, suggestedActions: string[] = []) {
  return new SubmitError(toStructuredSubmitError(undefined, {
    code, summary, suggestedActions, layer: 'scope_policy', stage: 'preflight', recoveryStrategy: 'user_action',
  }));
}

class GitInstanceSelectionError extends SubmitError {
  constructor(
    readonly instances: MekaGitInstance[],
    source: 'mcpr' | 'psb' = instances.some(item => item.source === 'psb') ? 'psb' : 'mcpr',
  ) {
    super(failure(
      source === 'psb'
        ? (instances.length ? 'PSB_GIT_REPO_AMBIGUOUS' : 'PSB_GIT_REPO_REQUIRED')
        : (instances.length ? 'MCPR_INSTANCE_AMBIGUOUS' : 'MCPR_INSTANCE_REQUIRED'),
      source === 'psb'
        ? (instances.length
          ? '当前 PSB 远程工作区绑定了多个可提审的 Git 仓库，请指定 instanceId 或 submodulePath。'
          : '当前 PSB 远程工作区未检测到可提审的 Git 仓库。若需提审 Perforce 改动，请使用 meka_pick_review_info(vcsKind: "p4_review") 与 meka_p4_request_review。')
        : (instances.length ? 'This task has multiple bound MCPRouter instances.' : 'This task has no bound MCPRouter instance.'),
      source === 'psb'
        ? [instances.length ? '从 instances 中选择目标仓库对应的 instanceId 或 submodulePath 后重试。' : '确认工作区包含 Git 仓库且已同步至 PSB 后重试；如需提审 P4 改动请改用 meka_p4_request_review。']
        : [instances.length ? 'Choose an instanceId from instances and retry.' : 'Open an MCPRouter session or link a remote worker to this task.'],
    ).details);
  }
}

async function resolveGitInstance(ports: MekaVcsSessionPorts, explicit?: string, submodulePath?: string): Promise<string> {
  if (explicit !== undefined) return explicit;
  const selection = await ports.resolveGitInstance(submodulePath);
  if ('instanceId' in selection) return selection.instanceId;
  throw new GitInstanceSelectionError(selection.instances, selection.source);
}

function normalizeJiraQuery(raw = '', projectKey?: string) {
  const text = raw.trim();
  const compact = /^([a-z]{1,48})([1-9]\d{0,14})$/i.exec(text);
  const match = compact ?? /^([a-z][a-z0-9_]{0,47})(?:[-_]| +)([1-9]\d{0,14})$/i.exec(text);
  const number = /^#?([1-9]\d{0,14})$/.exec(text)?.[1];
  const normalizedKey = match ? match[1].toUpperCase() + '-' + match[2] : undefined;
  return { normalizedKey, number, query: normalizedKey ?? number ?? raw, projectKey: match?.[1].toUpperCase() ?? projectKey,
    fallback: compact ? text : undefined };
}

async function searchJira(ports: MekaVcsSessionPorts, raw?: string, projectKey?: string) {
  const reference = normalizeJiraQuery(raw, projectKey);
  const result = await ports.jira({ query: raw ? reference.query : undefined, projectKey: reference.projectKey });
  if (reference.fallback && !result.items.some(item => item.key.toUpperCase() === reference.normalizedKey)) {
    return ports.jira({ query: reference.fallback, projectKey });
  }
  return result;
}

function normalize(value: string) {
  return value.toLowerCase().replace(/\s+/gu, '').replace(/^@/u, '');
}

function reviewerKeys(person: Reviewer) {
  return [person.name, person.email, person.email.split('@')[0], person.assignee, person.swarmUsername, person.gitlabUsername]
    .flatMap(value => value ? [normalize(value)] : []);
}

function matchReviewers(items: Reviewer[], query: string) {
  const key = normalize(query);
  const exact: Reviewer[] = [];
  const partial: Reviewer[] = [];
  for (const person of items) {
    const keys = reviewerKeys(person);
    if (keys.includes(key)) exact.push(person);
    else if (key && keys.some(value => value.includes(key))) partial.push(person);
  }
  return { exact, partial };
}

async function resolveIdentity(input: z.output<z.ZodObject<typeof fields>>, ports: MekaVcsSessionPorts) {
  const { normalizedKey, number, query } = normalizeJiraQuery(input.jiraKey);
  const [jira, directory] = await Promise.all([searchJira(ports, input.jiraKey), ports.reviewers()]);
  const issues = jira.items.filter(item => {
    if (!canonicalJiraKey.safeParse(item.key).success) return false;
    if (normalizedKey) return item.key.toUpperCase() === normalizedKey;
    if (number) return item.key.endsWith('-' + number);
    return item.summary.toLowerCase().includes(query.toLowerCase());
  });
  const unique = new Map(issues.map(item => [item.key.toUpperCase(), item]));
  if (unique.size > 1) throw failure('JIRA_ISSUE_AMBIGUOUS', 'Multiple Jira issues match ' + query + '.',
    ['Choose the full Jira key.', ...[...unique.values()].slice(0, 10).map(item => item.key + ' ' + item.summary)]);
  const issue = issues[0];
  if (!issue?.summary.trim()) throw failure('JIRA_ISSUE_NOT_FOUND', 'PSB did not return a title for ' + query + '.',
    ['Verify the issue key with meka_review_lookup, or ask the user.']);
  const jiraKey = issue.key.toUpperCase();
  const people = new Map<string, Reviewer>();
  for (const name of input.reviewers) {
    const { exact, partial } = matchReviewers(directory.items, name);
    const candidates = exact.length ? exact : partial;
    const matches = [...new Map(candidates.map(person => [person.email.toLowerCase(), person])).values()];
    if (!matches.length) throw failure('REVIEWER_NOT_FOUND', 'No PSB reviewer matches ' + name + '.',
      ['Search by name or email with meka_review_lookup.']);
    if (matches.length > 1) throw failure('REVIEWER_AMBIGUOUS', 'Multiple PSB reviewers match ' + name + '.',
      ['Choose the correct email.', ...matches.slice(0, 10).map(person => person.name + ' <' + person.email + '>')]);
    const person = matches[0];
    people.set(person.email.toLowerCase(), person);
  }
  const jiraUrl = safeMekaSubmitHttpsUrl(issue.url);
  return { jiraKey, jiraTitle: issue.summary, ...(jiraUrl && { jiraUrl }), reviewers: [...people.values()] };
}

function receiptFields(result: MekaReviewSubmitBatchRunReceipt, identity: MekaReviewIdentity, summary: string, ports: MekaVcsSessionPorts) {
  return {
    ...identity,
    summary,
    psbUrl: safeMekaSubmitHttpsUrl(ports.psbReviewUrl(identity.jiraKey)),
    filesCount: result.fileCount,
    files: result.files?.slice(0, 5) ?? [],
    reviewers: identity.reviewers.map(person => person.email),
    reviewerNames: identity.reviewers.map(person => person.name || person.email),
  };
}

function checkReceipt(result: MekaReviewSubmitBatchRunReceipt) {
  if (result.publishStatus === 'created') return;
  if (result.publishErrorDetails) throw new SubmitError(result.publishErrorDetails);
  throw failure('REVIEW_PUBLICATION_UNCONFIRMED', result.publishError || 'The upstream review receipt was not confirmed.');
}

const reviewTextFormat = 'Set summary to one sentence about the change, without the Jira key or title, and description to the change details. The review starts with the Jira key, Jira title and summary, followed by the change details and platform metadata.';
const reviewReceiptGuidance = 'Publication usually takes 5–20 seconds. Wait for the result without polling every second. The successful receipt confirms publication and any applicable local revert outcome. Do not run opened, diff, or status to recheck.';
const noDesktopWindow = { ok: true, cancelled: true, reason: 'NO_DESKTOP_WINDOW',
  message: 'Confirm this exact scope, Jira, reviewers and any P4 revert choice with the user in chat before using the fallback token.' };

export function mekaReviewConfirmationRequired() {
  return failure('MEKA_REVIEW_CONFIRMATION_REQUIRED', 'This submission needs a fresh confirmation for its scope, Jira, reviewers and P4 revert choice.',
    ['Call meka_pick_review_info now with the exact review scope and prefilled Jira and reviewers. Wait for confirmation and pass the new token to the publication tool.']);
}

function requireConfirmationToken(token?: string): string {
  if (!token || !/^[A-Za-z0-9_-]{32}$/u.test(token)) throw mekaReviewConfirmationRequired();
  return token;
}

async function publishConfirmed(
  ports: MekaVcsSessionPorts, token: string, target: MekaReviewTarget, request: ReviewConfirmationRequest,
  publish: (claim: ReviewConfirmationClaim, beginPublication: () => void) => Promise<MekaReviewSubmitBatchRunReceipt>,
) {
  const claim = ports.claimConfirmation(token, target, request);
  if (!claim) throw mekaReviewConfirmationRequired();
  try {
    let started = false;
    const result = await publish(claim, () => {
      if (!ports.consumeConfirmation(claim)) throw mekaReviewConfirmationRequired();
      started = true;
    });
    if (!started && result.publishStatus === 'created') throw mekaReviewConfirmationRequired();
    return result;
  } finally {
    ports.releaseConfirmation(claim);
  }
}

function p4ReviewTarget(input: z.output<typeof p4Review> | z.output<typeof pickReviewInfo>): MekaReviewTarget {
  const { workspacePath, files, changelist, updateReviewId, allowReopenFromChangelists } = input;
  return { vcsKind: 'p4_review', scope: { workspacePath, files, changelist, updateReviewId, allowReopenFromChangelists } };
}

async function gitReviewTarget(input: MekaGitReviewInput | z.output<typeof pickReviewInfo>, ports: MekaVcsSessionPorts): Promise<MekaReviewTarget> {
  const { submodulePath, targetBranch, paths } = input;
  return { vcsKind: 'gitlab_mr', scope: { instanceId: await resolveGitInstance(ports, input.instanceId, submodulePath), submodulePath, targetBranch, paths } };
}

const vcsTools = {
  meka_p4_exec: { schema: p4Exec, description: 'Run a Perforce operation in a task workspace (including PSB remote isolated workspaces via the control plane). Omit files for diff or opened to inspect pending edits immediately. Paths can be relative to workspacePath or the workspace root. Status lists opened files for an omitted or workspace-wide scope. When checking pending changes with status, pass a narrow directory/... such as Assets/Scripts/... to avoid scanning a whole engine root. Pass file paths or directory/... to scan for unopened changes. Supports info, client, status, opened, diff, changes, describe, sync (omit files or use ... in remote isolated workspaces), add, edit, reconcile, reopen, revert, delete, shelve, and unshelve. To request review, use meka_pick_review_info then meka_p4_request_review.',
    run: (input: MekaP4ExecInput, ports: MekaVcsSessionPorts) => ports.p4Exec(input) },
  meka_p4_request_review: { schema: p4Review, description: 'Publish a P4 Swarm review after meka_pick_review_info confirms this exact scope, Jira and reviewers. Pass its one-time confirmationToken. The confirmed revert choice applies. Use files for a new review; omit changelist for remote isolated PSB workspaces and pass changelist or updateReviewId only for an existing target. ' + reviewTextFormat + ' ' + reviewReceiptGuidance,
    async run({ keepLocalEdits, confirmationToken, chatConfirmed, ...input }: MekaP4ReviewToolInput, ports: MekaVcsSessionPorts) {
      const token = requireConfirmationToken(confirmationToken);
      const target = await ports.prepareReviewTarget(p4ReviewTarget(input));
      if (target.vcsKind !== 'p4_review') throw mekaReviewConfirmationRequired();
      const identity = await resolveIdentity(input, ports);
      const result = await publishConfirmed(ports, token, target, { ...identity, reviewers: identity.reviewers.map(person => person.email),
        keepLocalEdits, chatConfirmed }, (claim, beginPublication) =>
        ports.p4Review({ ...input, ...target.scope, revertAfterShelve: claim.revertAfterSubmit === true }, identity, beginPublication));
      checkReceipt(result);
      return { ok: true, kind: 'p4_review', reviewId: result.reviewId, reviewUrl: result.reviewUrl, changelist: result.changelistId,
        shelfRevision: result.shelfRevision, reverted: result.localRevert?.status === 'reverted',
        localRevert: result.localRevert, ...receiptFields(result, identity, input.summary, ports) };
    } },
  meka_git_exec: { schema: gitExec, description: 'Inspect or work on a Git repository bound to this task (MCPRouter or PSB remote workspace/project). For read or write, provide subcommand and optionally args and timeoutMs. Compare accepts targetBranch. Diff accepts baseRef, headRef, mode, and paths. Fetch, pull (fast-forward only; write pull allows only empty args or ["--ff-only"]), preview, and status take only the repository target. For workspaces with nested Git repos or submodules, call meka_review_lookup(mode: "instances") to discover instanceId and submodulePath. Push is disabled; do not run git commit before requesting review because meka_git_request_mr commits and pushes uncommitted working-tree changes.',
    async run(input: MekaGitExecInput, ports: MekaVcsSessionPorts) {
      const resolve = async () => await ports.resolveGitExecInstance?.(input.instanceId, input.submodulePath)
        ?? { instanceId: await resolveGitInstance(ports, input.instanceId, input.submodulePath), submodulePath: input.submodulePath };
      const { submodulePath: _inputSubmodulePath, ...rest } = input;
      if (!('subcommand' in input)) {
        const resolved = await resolve();
        return ports.gitExec({
          ...rest,
          instanceId: resolved.instanceId,
          ...(resolved.submodulePath !== undefined ? { submodulePath: resolved.submodulePath } : {}),
        } as WithGitInstance<MekaGitExecInput>);
      }
      if (['push', 'config', 'clone', 'remote', 'submodule'].includes(input.subcommand)) {
        if (input.subcommand === 'push') {
          throw failure('GIT_COMMAND_FORBIDDEN', 'Git push is disabled in this tool. Use meka_pick_review_info followed by meka_git_request_mr to publish a review.');
        }
        throw failure('GIT_COMMAND_FORBIDDEN', 'Git ' + input.subcommand + ' is outside this tool’s allowed operations.');
      }
      if (input.action === 'write' && input.subcommand === 'pull' && input.args?.length && !(input.args.length === 1 && input.args[0] === '--ff-only')) {
        throw failure('MEKA_VCS_INVALID_INPUT', 'Git pull only accepts empty args or ["--ff-only"].');
      }
      const destructive = input.action === 'write' && (
        ['reset', 'restore', 'rm', 'clean', 'checkout', 'switch', 'rebase'].includes(input.subcommand) ||
        input.args?.some(arg => /^(?:--(?:discard-changes|hard|force|skip|delete|abort|amend)(?:=|$)|-[^-]*[fDd]|drop$|clear$)/u.test(arg)));
      const resolved = await resolve();
      const target = {
        ...rest,
        instanceId: resolved.instanceId,
        ...(resolved.submodulePath !== undefined ? { submodulePath: resolved.submodulePath } : {}),
      } as WithGitInstance<Extract<MekaGitExecInput, { subcommand: string }>>;
      if (!destructive) return ports.gitExec(target);
      if (!await ports.confirmGitWrite(target)) throw failure('GIT_WRITE_CANCELLED', 'The desktop confirmation for Git ' + input.subcommand + ' was declined.');
      return ports.gitExec(target, true);
    } },
  meka_git_request_mr: { schema: gitReview, description: 'Publish a GitLab MR for an MCPRouter or PSB remote Git repository after meka_pick_review_info confirms this exact repository, branch, paths, Jira and reviewers. Pass its one-time confirmationToken. This workflow takes precedence over repository commit guides. ' + reviewTextFormat + ' ' + reviewReceiptGuidance,
    async run({ confirmationToken, chatConfirmed, ...rawInput }: MekaGitReviewToolInput, ports: MekaVcsSessionPorts) {
      const token = requireConfirmationToken(confirmationToken);
      const target = await ports.prepareReviewTarget(await gitReviewTarget(rawInput, ports));
      if (target.vcsKind !== 'gitlab_mr' || !target.scope.instanceId) throw mekaReviewConfirmationRequired();
      const { instanceId, submodulePath } = target.scope;
      const { submodulePath: _inputSubmodulePath, ...input } = rawInput;
      const identity = await resolveIdentity(input, ports);
      const result = await publishConfirmed(ports, token, target, { ...identity, reviewers: identity.reviewers.map(person => person.email),
        chatConfirmed }, (_, beginPublication) => ports.gitReview({
        ...input,
        instanceId,
        ...(submodulePath !== undefined ? { submodulePath } : {}),
      }, identity, beginPublication));
      checkReceipt(result);
      return { ok: true, kind: 'gitlab_mr', mrUrl: result.mergeRequestUrl, mrIid: result.mergeRequestIid, branch: result.branch,
        repository: result.displayName ?? result.repoKey, submodulePath, commitSha: result.commitSha,
        diagnostics: result.diagnostics, ...receiptFields(result, identity, input.summary, ports) };
    } },
  meka_review_lookup: { schema: lookup, description: 'Read Jira issues, search the reviewer directory, list bound MCPRouter or PSB Git repositories and PSB P4 workspaces, check PSB synchronization, or diagnose this task’s review setup. Status lists active review summaries by default. Use runId or externalId with a repository or Jira filter for details.',
    async run(input: MekaReviewLookupInput, ports: MekaVcsSessionPorts) {
      if (input.mode === 'instances') {
        const instances = await ports.listGitInstances();
        const p4Workspaces = ports.listP4Workspaces ? await ports.listP4Workspaces() : [];
        return p4Workspaces.length > 0 ? { instances, p4Workspaces } : { instances };
      }
      if (input.mode === 'jira') {
        const jira = await searchJira(ports, input.jiraKey ?? input.query, input.projectKey);
        return input.limit === undefined ? jira : { ...jira, items: jira.items.slice(0, input.limit) };
      }
      if (input.mode === 'status') return ports.status(input);
      if (input.mode === 'diagnose') return ports.diagnose(input);
      const { items } = await ports.reviewers();
      if (!input.query) return { items: items.slice(0, input.limit ?? 100) };
      const { exact, partial } = matchReviewers(items, input.query);
      return { items: [...exact, ...partial].slice(0, input.limit ?? 100) };
    } },
  meka_pick_review_info: { schema: pickReviewInfo,
    description: 'Confirm every submission, even when Jira and reviewers are known. Pass vcsKind, the exact publication scope, summary and known Jira and reviewers. Use meka_review_lookup(mode: "instances") to discover bound Git instances or PSB P4 workspaces. For split submissions, call separately for each submission and include its number and scope in summary. Wait up to five minutes. Pass the returned confirmationToken and confirmed values to the publication tool. Use a fallback token only after explicit chat confirmation when no Desktop window is available. A cancelled Desktop confirmation cannot authorize publication.',
    async run(input: z.output<typeof pickReviewInfo>, ports: MekaVcsSessionPorts) {
      const { needJira, needReviewers, summary, projectKey, selectedJiraKey, selectedReviewers, keepLocalEdits } = input;
      const target = await ports.prepareReviewTarget(input.vcsKind === 'p4_review' ? p4ReviewTarget(input) : await gitReviewTarget(input, ports));
      const defaultRevertAfterSubmit = target.vcsKind === 'p4_review'
        ? keepLocalEdits === undefined ? await ports.readP4RevertPreference() : !keepLocalEdits : undefined;
      const selection = await ports.pickReviewInfo({ ...target, needJira, needReviewers, summary, projectKey, selectedJiraKey, selectedReviewers, defaultRevertAfterSubmit });
      if (selection.cancelled) {
        if (selection.reason !== 'NO_DESKTOP_WINDOW' || ports.hasDesktopWindow()) return { ok: true, cancelled: true };
        const fallbackConfirmationToken = ports.issueConfirmation(target, { mode: 'headless_chat_fallback', revertAfterSubmit: defaultRevertAfterSubmit });
        return { ...noDesktopWindow, fallbackConfirmationToken, revertAfterSubmit: defaultRevertAfterSubmit };
      }
      const revertAfterSubmit = target.vcsKind === 'p4_review' ? selection.revertAfterSubmit ?? defaultRevertAfterSubmit : undefined;
      const confirmationToken = ports.issueConfirmation(target, { mode: 'desktop_modal', jiraKey: selection.jiraKey,
        reviewers: selection.reviewers, revertAfterSubmit });
      return { ok: true, ...selection, revertAfterSubmit, confirmationToken };
    } },
};

const tools = {
  ...vcsTools,
  meka_p4: vcsTools.meka_p4_exec,
  meka_git: vcsTools.meka_git_exec,
  meka_unity: { ...mekaUnityTool, run: (input: MekaUnityInput, ports: MekaVcsSessionPorts) => ports.unity(input) },
  meka_exec: { ...mekaExecTool, run: (input: MekaExecInput, ports: MekaVcsSessionPorts) => ports.exec(input) },
};

function result(value: unknown, isError = false) {
  const structuredContent = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  return { ...(isError ? { isError: true } : {}), ...(structuredContent ? { structuredContent } : {}),
    content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

export function createMekaVcsMcpServer(context: McpProviderContext, getPorts: () => MekaVcsMcpPorts | null) {
  const server = new Server({ name: MEKA_VCS_MCP_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
  const activeContext = () => context.getSessionContext?.() ?? context;
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const active = activeContext();
    return { tools: isMekaVcsSelected(active.vendorOptions, active.remoteHostId) ? Object.entries(tools).map(([toolName, { schema, description }]) => ({
      name: toolName, description, inputSchema: { ...z.toJSONSchema(schema, { target: 'draft-7', io: 'input', unrepresentable: 'any' }),
        type: 'object' as const },
    })) : [] };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    try {
      const active = activeContext();
      if (!active.sessionId || !isMekaVcsSelected(active.vendorOptions, active.remoteHostId)) throw failure('MEKA_VCS_SESSION_REQUIRED', 'This task has no active Meka review authorization.');
      if (!Object.hasOwn(tools, request.params.name)) throw failure('MEKA_VCS_TOOL_UNKNOWN', 'Unknown Meka tool ' + request.params.name + '.');
      const tool = tools[request.params.name as keyof typeof tools];
      const parsed = tool.schema.safeParse(request.params.arguments ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map(issue => (issue.path.join('.') || 'input') + ': ' + issue.message);
        throw failure('MEKA_VCS_INVALID_INPUT', issues.join('; '),
          [`Use the ${request.params.name} input schema to correct these fields: ${[...new Set(parsed.error.issues.map(issue => issue.path[0] ?? 'input'))].join(', ')}.`,
            'Check required fields and omit options that do not apply to the selected action.']);
      }
      const runtime = getPorts();
      if (!runtime) throw failure('MEKA_VCS_UNAVAILABLE', 'The desktop review service is unavailable.');
      const mekaProjectId = active.vendorOptions?.mekaProjectId;
      const ports = await runtime.open({ sessionId: active.sessionId, ...(active.sessionInstanceId && { sessionInstanceId: active.sessionInstanceId }),
        workingDir: active.workingDir, remoteHostId: active.remoteHostId,
        mekaProjectId: typeof mekaProjectId === 'string' ? mekaProjectId : undefined }, signal);
      signal.throwIfAborted();
      const isPsb = Boolean(active.remoteHostId && isPsbSessionHeaderTransport(active.remoteHostId));
      const sessionPorts = isPsb ? {
        ...ports,
        async resolveGitInstance(submodulePath?: string) {
          const selection = await ports.resolveGitInstance(submodulePath);
          return 'instanceId' in selection || selection.source ? selection : { ...selection, source: 'psb' as const };
        },
      } : ports;
      return result(await (tool.run as (data: typeof parsed.data, ports: MekaVcsSessionPorts) => Promise<unknown>)(parsed.data, sessionPorts));
    } catch (error) {
      return result({ ok: false, ...(error instanceof GitInstanceSelectionError ? { instances: error.instances } : {}), error: toStructuredSubmitError(error, {
        code: 'MEKA_VCS_FAILED', layer: 'host_ipc', stage: 'diagnose',
        summary: redactSubmitErrorText(error instanceof Error ? error.message : error) || 'The host did not return a tool result.',
      }) }, true);
    }
  });
  return server;
}

export function createMekaVcsMcpProvider(getPorts: () => MekaVcsMcpPorts | null): McpProvider {
  return {
    name: MEKA_VCS_MCP_SERVER_NAME,
    isEnabled(context) {
      const bootstrap = !context.sessionId && typeof context.getSessionContext === 'function' &&
        (context.agentKind === 'codex' || context.agentKind === 'pi');
      const active = context.getSessionContext?.() ?? context;
      return bootstrap || isMekaVcsSelected(active.vendorOptions, active.remoteHostId);
    },
    toClaudeSdkConfig: context => ({ type: 'sdk', name: MEKA_VCS_MCP_SERVER_NAME, instance: createMekaVcsMcpServer(context, getPorts) }),
  };
}
