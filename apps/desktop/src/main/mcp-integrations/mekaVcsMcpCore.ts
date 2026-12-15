import type { McpProvider, McpProviderContext } from '@cindy/maker-core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SubmitError, redactSubmitErrorText, toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import { MEKA_REVIEW_DESCRIPTION_MAX_LENGTH, MEKA_REVIEW_SUMMARY_MAX_LENGTH, type MekaReviewSubmitBatchRunReceipt,
  type MekaReviewSubmitPrefill } from '../../shared/meka-review-submit.js';
import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import { safeMekaSubmitHttpsUrl } from '../../shared/meka-submit-receipt.js';

export const MEKA_SUBMIT_PROVIDER_ID = 'meka-submit';
export const MEKA_VCS_MCP_SERVER_NAME = 'meka_submit';
const instanceId = z.string().min(1).max(128).refine(value => /^[A-Za-z0-9._-]+$/u.test(value), 'Invalid instance ID');
const relativePath = z.string().min(1).max(4096).refine(value =>
  !/[\\:\p{Cc}]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..'));
const branch = z.string().min(1).max(120).refine(value => /^[^-\s\p{Cc}][^\s\p{Cc}]*$/u.test(value), 'Invalid Git ref');
const isNumberId = (value: string) => /^[1-9]\d{0,15}$/u.test(value) && Number.isSafeInteger(Number(value));
const numberId = z.string().min(1).max(16).refine(isNumberId, 'Invalid numeric ID');
const workspacePath = z.string().trim().min(1).max(4096);
const reviewerName = z.string().trim().min(1).max(254);
const fields = {
  jiraKey: z.string().trim().refine(value => /^[A-Za-z][A-Za-z0-9_]{0,47}-[1-9]\d{0,14}$/u.test(value), 'Invalid Jira issue key'),
  summary: z.string().trim().min(1).max(MEKA_REVIEW_SUMMARY_MAX_LENGTH).refine(value => /^[^\p{Cc}\u2028\u2029]+$/u.test(value), 'Expected a single line without control characters'),
  description: z.string().trim().min(1).max(MEKA_REVIEW_DESCRIPTION_MAX_LENGTH),
  reviewers: z.array(reviewerName).min(1).max(32),
};
const p4Exec = z.strictObject({
  workspacePath: workspacePath.optional().describe('A bound Perforce workspace or a directory within it. Specify files relative to the bound workspace root.'),
  subcommand: z.enum(['info', 'status', 'opened', 'diff', 'add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync',
    'changes', 'describe', 'shelve', 'unshelve', 'client']),
  files: z.array(z.string().min(1).max(4096)).max(4096).optional(),
  changelist: numberId.optional(),
  targetChangelist: numberId.optional(),
  preview: z.boolean().optional(),
}).superRefine((input, ctx) => {
  if (input.subcommand !== 'status' && input.files?.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['files'], message: 'Specify at least one file or omit files' });
  }
  input.files?.forEach((file, index) => {
    if (input.subcommand === 'status' && ['...', '.', './...'].includes(file)) return;
    if (!relativePath.safeParse(file).success) ctx.addIssue({ code: 'custom', path: ['files', index], message: 'Invalid workspace-relative file' });
  });
});
const p4Review = z.strictObject({ ...fields, workspacePath: workspacePath.optional(), files: z.array(relativePath).min(1).max(4096).optional(),
  changelist: z.string().min(1).max(16)
    .refine(value => value.toLowerCase() === 'default' || isNumberId(value), 'Expected default or a numbered changelist')
    .transform(value => value.toLowerCase() === 'default' ? undefined : value).optional()
    .describe('Omit or use default to create a new pending changelist. Use a number to select an existing changelist.'),
  updateReviewId: numberId.optional(),
  keepLocalEdits: z.boolean().optional().describe('Leave unset to use the user’s review preference, which defaults to restoring local files after Swarm confirms the review. Set true only when the user explicitly asks to keep local edits, or false when the user explicitly asks to restore them.') });
const gitTarget = {
  instanceId: instanceId.optional().describe('Omit for the current MCPRouter session or its only bound instance. Use meka_review_lookup with mode instances to discover choices.'),
  submodulePath: relativePath.max(512).optional(),
};
const gitCommandFields = ['subcommand', 'args', 'timeoutMs'] as const;
const gitExecFields = {
  read: gitCommandFields,
  write: gitCommandFields,
  compare: ['targetBranch'],
  diff: ['baseRef', 'headRef', 'mode', 'paths'],
  fetch: [],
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
const gitReview = z.strictObject({ ...fields, ...gitTarget,
  paths: z.array(relativePath).min(1).max(128).optional(), targetBranch: branch.optional() });
const openSubmitDialog = z.strictObject({
  jiraKey: fields.jiraKey.transform(key => key.toUpperCase()).optional(),
  reviewers: z.array(reviewerName).max(32).optional(),
  summary: fields.summary.optional(),
  description: fields.description.optional(),
  files: z.array(relativePath).max(4096).optional().describe('File paths relative to the workspace or submodule.'),
  workspacePath: workspacePath.refine(value => !/\p{Cc}/u.test(value)).optional(),
  ...gitTarget,
}).superRefine(({ workspacePath, instanceId, submodulePath }, ctx) => {
  if (workspacePath && (instanceId || submodulePath)) {
    ctx.addIssue({ code: 'custom', path: ['workspacePath'], message: 'Choose either a Perforce workspace or a remote Git target' });
  }
});
const lookup = z.strictObject({ mode: z.enum(['jira', 'reviewers', 'status', 'diagnose', 'instances']),
  query: z.string().trim().min(1).max(512).optional(),
  projectKey: z.string().min(1).max(48).refine(value => /^[A-Za-z][A-Za-z0-9_]*$/u.test(value), 'Invalid Jira project key').optional(),
  jiraKey: fields.jiraKey.optional(), runId: z.string().min(1).max(128).refine(value => /^[A-Za-z0-9_:-]+$/u.test(value), 'Invalid review run ID').optional(),
  repoKey: z.string().trim().min(1).max(512).optional(), externalId: numberId.optional(),
  includeHistory: z.boolean().optional().describe('Include completed and cancelled reviews in a status list. Defaults to false.'),
  limit: z.int().min(1).max(50).optional().describe('Maximum results for Jira, reviewer, or status list queries. Status lists default to 20.'),
  offset: z.int().min(0).optional().describe('Status list offset. Defaults to 0.'),
}).superRefine((input, ctx) => {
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
export type MekaP4ReviewInput = Omit<MekaP4ReviewToolInput, 'keepLocalEdits'> & { revertAfterShelve: boolean };
type GitExecParams = z.output<typeof gitExec>;
export type MekaGitExecInput = {
  [Action in GitExecAction]: Pick<GitExecParams, keyof typeof gitTarget | typeof gitExecFields[Action][number]> &
    { action: Action } & (Action extends 'read' | 'write' ? { subcommand: string } : unknown);
}[GitExecAction];
export type MekaGitReviewInput = z.output<typeof gitReview>;
export type MekaGitInstance = { instanceId: string; name: string };
type WithGitInstance<T> = T & { instanceId: string };
export type MekaReviewLookupInput = z.output<typeof lookup>;
type Reviewer = { id: string; name: string; email: string; assignee?: string | null; swarmUsername?: string; gitlabUsername?: string };
export type MekaReviewIdentity = { jiraKey: string; jiraTitle: string; jiraUrl?: string; reviewers: Reviewer[] };
export interface MekaVcsSessionPorts {
  openSubmitDialog(prefill: MekaReviewSubmitPrefill): Promise<boolean>;
  readP4RevertPreference(): Promise<boolean>;
  psbReviewUrl(jiraKey: string): string;
  p4Exec(input: MekaP4ExecInput): Promise<unknown>;
  p4Review(input: MekaP4ReviewInput, identity: MekaReviewIdentity): Promise<MekaReviewSubmitBatchRunReceipt>;
  resolveGitInstance(): Promise<{ instanceId: string } | { instances: MekaGitInstance[] }>;
  listGitInstances(): Promise<MekaGitInstance[]>;
  gitExec(input: WithGitInstance<MekaGitExecInput>, confirmedDestructive?: true): Promise<unknown>;
  gitReview(input: WithGitInstance<MekaGitReviewInput>, identity: MekaReviewIdentity): Promise<MekaReviewSubmitBatchRunReceipt>;
  jira(input: { query?: string; projectKey?: string }): Promise<{ items: { key: string; summary: string; url?: string | null }[] }>;
  reviewers(): Promise<{ items: Reviewer[] }>;
  status(input: MekaReviewLookupInput): Promise<unknown>;
  diagnose(input: MekaReviewLookupInput): Promise<unknown>;
  confirmGitWrite(input: WithGitInstance<Extract<MekaGitExecInput, { subcommand: string }>>): Promise<boolean>;
}
export interface MekaVcsMcpPorts {
  open(context: { sessionId: string; workingDir: string; remoteHostId?: string; mekaProjectId?: string },
    signal: AbortSignal): Promise<MekaVcsSessionPorts>;
}

export function isMekaVcsSelected(vendorOptions?: McpProviderContext['vendorOptions'], remoteHostId?: string | null): boolean {
  const ids = vendorOptions?.mekaMcpProviderIds;
  if (Array.isArray(ids)) return ids.includes(MEKA_SUBMIT_PROVIDER_ID);
  const projectId = vendorOptions?.mekaProjectId;
  return vendorOptions?.source === 'meka' || (typeof projectId === 'string' && projectId.trim().length > 0) ||
    instanceId.safeParse(parseMcprRemoteHostId(remoteHostId)).success;
}

function failure(code: string, summary: string, suggestedActions: string[] = []) {
  return new SubmitError(toStructuredSubmitError(undefined, {
    code, summary, suggestedActions, layer: 'scope_policy', stage: 'preflight', recoveryStrategy: 'user_action',
  }));
}

class GitInstanceSelectionError extends SubmitError {
  constructor(readonly instances: MekaGitInstance[]) {
    super(failure(
      instances.length ? 'MCPR_INSTANCE_AMBIGUOUS' : 'MCPR_INSTANCE_REQUIRED',
      instances.length ? 'This task has multiple bound MCPRouter instances.' : 'This task has no bound MCPRouter instance.',
      [instances.length ? 'Choose an instanceId from instances and retry.' : 'Open an MCPRouter session or link a remote worker to this task.'],
    ).details);
  }
}

async function resolveGitInstance(ports: MekaVcsSessionPorts, explicit?: string): Promise<string> {
  if (explicit !== undefined) return explicit;
  const selection = await ports.resolveGitInstance();
  if ('instanceId' in selection) return selection.instanceId;
  throw new GitInstanceSelectionError(selection.instances);
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/^@/u, '');
const reviewerKeys = (person: Reviewer) => [person.name, person.email, person.assignee, person.swarmUsername, person.gitlabUsername]
  .flatMap(value => value ? [normalize(value)] : []);
async function resolveIdentity(input: z.output<z.ZodObject<typeof fields>>, ports: MekaVcsSessionPorts) {
  const jiraKey = input.jiraKey.toUpperCase();
  const [jira, directory] = await Promise.all([
    ports.jira({ query: jiraKey, projectKey: jiraKey.split('-')[0] }), ports.reviewers(),
  ]);
  const issue = jira.items.find(item => item.key.toUpperCase() === jiraKey);
  if (!issue?.summary.trim()) throw failure('JIRA_ISSUE_NOT_FOUND', 'PSB did not return a title for ' + jiraKey + '.',
    ['Verify the issue key with meka_review_lookup, or ask the user.']);
  const people = new Map<string, Reviewer>();
  for (const name of input.reviewers) {
    const key = normalize(name);
    const matches = directory.items.filter(person => reviewerKeys(person).includes(key));
    const labels = (people: Reviewer[]) => people.slice(0, 10).map(person => person.name + ' <' + person.email + '>');
    if (!matches.length) throw failure('REVIEWER_NOT_FOUND', 'No PSB reviewer matches ' + name + '.',
      ['Search by name or email with meka_review_lookup.', ...labels(directory.items.filter(person =>
        reviewerKeys(person).some(value => value.includes(key))))]);
    if (matches.length > 1) throw failure('REVIEWER_AMBIGUOUS', 'Multiple PSB reviewers match ' + name + '.',
      ['Choose the correct email.', ...labels(matches)]);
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
const noDesktopWindow = { ok: true, opened: false, reason: 'NO_DESKTOP_WINDOW',
  message: 'No desktop window is showing this task. Ask the user to open the task on Desktop or provide the Jira key and reviewers in chat.' };

const tools = {
  meka_p4_exec: { schema: p4Exec, description: 'Run a Perforce operation in a task workspace. Status lists opened files for an omitted or workspace-wide scope. Pass file paths or directory/... to scan for unopened changes. Diff shows opened changes, optionally filtered by file. To request review, use meka_p4_request_review.',
    run: (input: MekaP4ExecInput, ports: MekaVcsSessionPorts) => ports.p4Exec(input) },
  meka_p4_request_review: { schema: p4Review, description: 'Use this after meka_p4_exec for commit or review requests in Meka Perforce workspaces. For a new Swarm review, pass files directly. The tool creates a separate pending changelist, shelves the selected changes, and requests review. Leave new files in the default changelist after opening them. Pass changelist or updateReviewId only when deliberately targeting an existing changelist or review. Use meka_open_submit_dialog if the Jira key or reviewers are missing. ' + reviewTextFormat,
    async run({ keepLocalEdits, ...input }: MekaP4ReviewToolInput, ports: MekaVcsSessionPorts) {
      const identity = await resolveIdentity(input, ports);
      const revertAfterShelve = keepLocalEdits === undefined ? await ports.readP4RevertPreference() : !keepLocalEdits;
      const result = await ports.p4Review({ ...input, revertAfterShelve }, identity);
      checkReceipt(result);
      return { ok: true, kind: 'p4_review', reviewId: result.reviewId, reviewUrl: result.reviewUrl, changelist: result.changelistId,
        shelfRevision: result.shelfRevision, reverted: result.localRevert?.status === 'reverted',
        localRevert: result.localRevert, ...receiptFields(result, identity, input.summary, ports) };
    } },
  meka_git_exec: { schema: gitExec, description: 'Inspect or work on a bound remote Git repository. For read or write, provide subcommand and optionally args and timeoutMs. Compare accepts targetBranch. Diff accepts baseRef, headRef, mode, and paths. Fetch, preview, and status take only the repository target.',
    async run(input: MekaGitExecInput, ports: MekaVcsSessionPorts) {
      if (!('subcommand' in input)) return ports.gitExec({ ...input, instanceId: await resolveGitInstance(ports, input.instanceId) });
      if (['push', 'config', 'clone', 'remote', 'submodule'].includes(input.subcommand)) {
        throw failure('GIT_COMMAND_FORBIDDEN', 'Git ' + input.subcommand + ' is outside this tool’s allowed operations.');
      }
      const destructive = input.action === 'write' && (
        ['reset', 'restore', 'rm', 'clean'].includes(input.subcommand) ||
        input.args?.some(arg => ['--discard-changes', '--hard', '--force', '-f', '-D', '--skip', 'drop', 'clear'].includes(arg)));
      const target = { ...input, instanceId: await resolveGitInstance(ports, input.instanceId) };
      if (!destructive) return ports.gitExec(target);
      if (!await ports.confirmGitWrite(target)) throw failure('GIT_WRITE_CANCELLED', 'The desktop confirmation for Git ' + input.subcommand + ' was declined.');
      return ports.gitExec(target, true);
    } },
  meka_git_request_mr: { schema: gitReview, description: 'Use this after meka_git_exec for commit, submit, review, or MR requests in MCPRouter projects. This review workflow takes precedence over repository commit guides. Use meka_open_submit_dialog if the Jira key or reviewers are missing. ' + reviewTextFormat,
    async run(input: MekaGitReviewInput, ports: MekaVcsSessionPorts) {
      const target = { ...input, instanceId: await resolveGitInstance(ports, input.instanceId) };
      const identity = await resolveIdentity(input, ports);
      const result = await ports.gitReview(target, identity);
      checkReceipt(result);
      return { ok: true, kind: 'gitlab_mr', mrUrl: result.mergeRequestUrl, mrIid: result.mergeRequestIid, branch: result.branch,
        repository: result.displayName ?? result.repoKey, submodulePath: target.submodulePath, commitSha: result.commitSha,
        diagnostics: result.diagnostics, ...receiptFields(result, identity, input.summary, ports) };
    } },
  meka_review_lookup: { schema: lookup, description: 'Read Jira issues, search the reviewer directory, list bound MCPRouter instances, check PSB synchronization, or diagnose this task’s review setup. Status lists active review summaries by default. Use runId or externalId with a repository or Jira filter for details.',
    async run(input: MekaReviewLookupInput, ports: MekaVcsSessionPorts) {
      if (input.mode === 'instances') return { instances: await ports.listGitInstances() };
      if (input.mode === 'jira') {
        const jira = await ports.jira({ query: input.jiraKey ?? input.query, projectKey: input.projectKey ?? input.jiraKey?.split('-')[0] });
        return input.limit === undefined ? jira : { ...jira, items: jira.items.slice(0, input.limit) };
      }
      if (input.mode === 'status') return ports.status(input);
      if (input.mode === 'diagnose') return ports.diagnose(input);
      const { items } = await ports.reviewers();
      return { items: items.filter(item => !input.query || reviewerKeys(item).some(key => key.includes(normalize(input.query!)))).slice(0, input.limit ?? 100) };
    } },
  meka_open_submit_dialog: { schema: openSubmitDialog,
    description: 'Open the desktop review form for this task with the analyzed changes prefilled. Use it when the Jira key or reviewers are missing, or when the user wants to choose them in the form. The user submits from the dialog.',
    async run(input: MekaReviewSubmitPrefill, ports: MekaVcsSessionPorts) {
      return await ports.openSubmitDialog(input) ? { ok: true, opened: true, prefilled: input } : noDesktopWindow;
    } },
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
      if (!runtime && request.params.name === 'meka_open_submit_dialog') return result(noDesktopWindow);
      if (!runtime) throw failure('MEKA_VCS_UNAVAILABLE', 'The desktop review service is unavailable.');
      const mekaProjectId = active.vendorOptions?.mekaProjectId;
      const ports = await runtime.open({ sessionId: active.sessionId, workingDir: active.workingDir, remoteHostId: active.remoteHostId,
        mekaProjectId: typeof mekaProjectId === 'string' ? mekaProjectId : undefined }, signal);
      signal.throwIfAborted();
      return result(await (tool.run as (data: typeof parsed.data, ports: MekaVcsSessionPorts) => Promise<unknown>)(parsed.data, ports));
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
