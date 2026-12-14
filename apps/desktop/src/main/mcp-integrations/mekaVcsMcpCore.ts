import type { McpProvider, McpProviderContext } from '@cindy/maker-core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { SubmitError, redactSubmitErrorText, toStructuredSubmitError } from '../../shared/meka-submit-error.js';
import type { MekaReviewSubmitBatchRunReceipt } from '../../shared/meka-review-submit.js';

export const MEKA_SUBMIT_PROVIDER_ID = 'meka-submit';
export const MEKA_VCS_MCP_SERVER_NAME = 'meka_submit';
const instanceId = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/u);
const relativePath = z.string().min(1).max(4096).refine(value =>
  !/[\\:\p{Cc}]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..'));
const branch = z.string().min(1).max(120).regex(/^[^-\s\p{Cc}][^\s\p{Cc}]*$/u);
const numberId = z.string().regex(/^[1-9]\d{0,15}$/u).refine(value => Number.isSafeInteger(Number(value)));
const workspacePath = z.string().trim().min(1).max(4096);
const fields = {
  jiraKey: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}-[1-9]\d{0,14}$/u),
  summary: z.string().trim().min(1).max(190).regex(/^[^\p{Cc}\u2028\u2029]+$/u),
  description: z.string().trim().min(1).max(4000),
  reviewers: z.array(z.string().trim().min(1).max(254)).min(1).max(32),
};
const p4Exec = z.strictObject({
  workspacePath: workspacePath.optional(),
  subcommand: z.enum(['info', 'status', 'opened', 'diff', 'add', 'edit', 'delete', 'reconcile', 'reopen', 'revert', 'sync',
    'changes', 'describe', 'shelve', 'unshelve', 'client']),
  files: z.array(relativePath).min(1).max(4096).optional(),
  changelist: numberId.optional(),
  targetChangelist: numberId.optional(),
  preview: z.boolean().optional(),
});
const p4Review = z.strictObject({ ...fields, workspacePath: workspacePath.optional(), files: z.array(relativePath).min(1).max(4096).optional(),
  changelist: numberId.optional(), updateReviewId: numberId.optional(), revertAfterShelve: z.boolean().optional() });
const gitTarget = { instanceId, submodulePath: relativePath.max(512).optional() };
const gitExec = z.discriminatedUnion('action', [
  z.strictObject({ ...gitTarget, action: z.enum(['read', 'write']), subcommand: z.string().regex(/^[a-z][a-z-]{0,39}$/u),
    args: z.array(z.string().max(4096).regex(/^[^\p{Cc}]*$/u)).max(64).optional(), timeoutMs: z.int().min(1000).max(60_000).optional() }),
  z.strictObject({ ...gitTarget, action: z.literal('compare'), targetBranch: branch.optional() }),
  z.strictObject({ ...gitTarget, action: z.literal('diff'), baseRef: branch.optional(), headRef: branch.optional(),
    mode: z.enum(['patch', 'stat', 'numstat']).optional(), paths: z.array(relativePath).min(1).max(128).optional() }),
  z.strictObject({ ...gitTarget, action: z.enum(['fetch', 'preview', 'status']) }),
]);
const gitReview = z.strictObject({ ...fields, ...gitTarget, paths: z.array(relativePath).min(1).max(128).optional(), targetBranch: branch.optional() });
const lookup = z.strictObject({ mode: z.enum(['jira', 'reviewers', 'status', 'diagnose']),
  query: z.string().trim().min(1).max(512).optional(), projectKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/u).optional(),
  jiraKey: fields.jiraKey.optional(), runId: z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/u).optional(),
  repoKey: z.string().trim().min(1).max(512).optional(), externalId: numberId.optional() });

export type MekaP4ExecInput = z.output<typeof p4Exec>;
export type MekaP4ReviewInput = z.output<typeof p4Review>;
export type MekaGitExecInput = z.output<typeof gitExec>;
export type MekaGitReviewInput = z.output<typeof gitReview>;
export type MekaReviewLookupInput = z.output<typeof lookup>;
type Reviewer = { id: string; name: string; email: string; swarmUsername?: string; gitlabUsername?: string };
export type MekaReviewIdentity = { jiraKey: string; jiraTitle: string; reviewers: Reviewer[] };
export interface MekaVcsSessionPorts {
  p4Exec(input: MekaP4ExecInput): Promise<unknown>;
  p4Review(input: MekaP4ReviewInput, identity: MekaReviewIdentity): Promise<MekaReviewSubmitBatchRunReceipt>;
  gitExec(input: MekaGitExecInput, confirmedDestructive?: true): Promise<unknown>;
  gitReview(input: MekaGitReviewInput, identity: MekaReviewIdentity): Promise<MekaReviewSubmitBatchRunReceipt>;
  jira(input: { query?: string; projectKey?: string }): Promise<{ items: { key: string; summary: string }[] }>;
  reviewers(): Promise<{ items: Reviewer[] }>;
  status(input: MekaReviewLookupInput): Promise<unknown>;
  diagnose(input: MekaReviewLookupInput): Promise<unknown>;
  confirmGitWrite(input: Extract<MekaGitExecInput, { subcommand: string }>): Promise<boolean>;
}
export interface MekaVcsMcpPorts {
  open(context: { sessionId: string; workingDir: string; remoteHostId?: string; mekaProjectId?: string },
    signal: AbortSignal): Promise<MekaVcsSessionPorts>;
}

export function isMekaVcsSelected(vendorOptions?: McpProviderContext['vendorOptions']): boolean {
  const ids = vendorOptions?.mekaMcpProviderIds;
  if (Array.isArray(ids)) return ids.includes(MEKA_SUBMIT_PROVIDER_ID);
  const projectId = vendorOptions?.mekaProjectId;
  return vendorOptions?.source === 'meka' || (typeof projectId === 'string' && projectId.trim().length > 0);
}

function failure(code: string, summary: string, suggestedActions: string[] = []) {
  return new SubmitError(toStructuredSubmitError(undefined, {
    code, summary, suggestedActions, layer: 'scope_policy', stage: 'preflight', recoveryStrategy: 'user_action',
  }));
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/^@/u, '');
const reviewerKeys = (person: Reviewer) => [person.name, person.email, person.swarmUsername, person.gitlabUsername]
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
  return { jiraKey, jiraTitle: issue.summary, reviewers: [...people.values()] };
}

function receiptIdentity(identity: MekaReviewIdentity) {
  return { ...identity, reviewers: identity.reviewers.map(person => person.email) };
}

function checkReceipt(result: MekaReviewSubmitBatchRunReceipt) {
  if (result.publishStatus === 'created') return;
  if (result.publishErrorDetails) throw new SubmitError(result.publishErrorDetails);
  throw failure('REVIEW_PUBLICATION_UNCONFIRMED', result.publishError || 'The upstream review receipt was not confirmed.');
}

const tools = {
  meka_p4_exec: { schema: p4Exec, description: 'Run a Perforce operation in a task workspace. Use scoped files and changelist fields. To request review, use meka_p4_request_review.',
    run: (input: MekaP4ExecInput, ports: MekaVcsSessionPorts) => ports.p4Exec(input) },
  meka_p4_request_review: { schema: p4Review, description: 'Shelve selected changes and request or update a Swarm review with an exact Jira key and reviewers.',
    async run(input: MekaP4ReviewInput, ports: MekaVcsSessionPorts) {
      const identity = await resolveIdentity(input, ports);
      const result = await ports.p4Review(input, identity);
      checkReceipt(result);
      return { ok: true, reviewId: result.reviewId, reviewUrl: result.reviewUrl, changelist: result.changelistId,
        shelfRevision: result.shelfRevision, localRevert: result.localRevert, ...receiptIdentity(identity) };
    } },
  meka_git_exec: { schema: gitExec, description: 'Inspect or work on a bound remote Git repository. Use read, write, compare, diff, fetch, preview, or status.',
    async run(input: MekaGitExecInput, ports: MekaVcsSessionPorts) {
      if (!('subcommand' in input)) return ports.gitExec(input);
      if (['push', 'config', 'clone', 'remote', 'submodule'].includes(input.subcommand)) {
        throw failure('GIT_COMMAND_FORBIDDEN', 'Git ' + input.subcommand + ' is outside this tool’s allowed operations.');
      }
      const destructive = input.action === 'write' && (
        ['reset', 'restore', 'rm', 'clean'].includes(input.subcommand) ||
        input.args?.some(arg => ['--discard-changes', '--hard', '--force', '-f', '-D', '--skip', 'drop', 'clear'].includes(arg)));
      if (!destructive) return ports.gitExec(input);
      if (!await ports.confirmGitWrite(input)) throw failure('GIT_WRITE_CANCELLED', 'The desktop confirmation for Git ' + input.subcommand + ' was declined.');
      return ports.gitExec(input, true);
    } },
  meka_git_request_mr: { schema: gitReview, description: 'Publish changes through the project’s GitLab merge-request workflow with an exact Jira key and reviewers.',
    async run(input: MekaGitReviewInput, ports: MekaVcsSessionPorts) {
      const identity = await resolveIdentity(input, ports);
      const result = await ports.gitReview(input, identity);
      checkReceipt(result);
      return { ok: true, mrUrl: result.mergeRequestUrl, mrIid: result.mergeRequestIid, branch: result.branch, commitSha: result.commitSha,
        diagnostics: result.diagnostics, ...receiptIdentity(identity) };
    } },
  meka_review_lookup: { schema: lookup, description: 'Read Jira issues, search the reviewer directory, check PSB synchronization, or diagnose this task’s review setup.',
    async run(input: MekaReviewLookupInput, ports: MekaVcsSessionPorts) {
      if (input.mode === 'jira') return ports.jira({ query: input.jiraKey ?? input.query, projectKey: input.projectKey ?? input.jiraKey?.split('-')[0] });
      if (input.mode === 'status') return ports.status(input);
      if (input.mode === 'diagnose') return ports.diagnose(input);
      const { items } = await ports.reviewers();
      return { items: items.filter(item => !input.query || reviewerKeys(item).some(key => key.includes(normalize(input.query!)))).slice(0, 100) };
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
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: isMekaVcsSelected(activeContext().vendorOptions) ? Object.entries(tools).map(([toolName, { schema, description }]) => ({
      name: toolName, description, inputSchema: { ...z.toJSONSchema(schema, { target: 'draft-7', io: 'input', unrepresentable: 'any' }),
        type: 'object' as const },
    })) : [],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    try {
      const active = activeContext();
      if (!active.sessionId || !isMekaVcsSelected(active.vendorOptions)) throw failure('MEKA_VCS_SESSION_REQUIRED', 'This task has no active Meka review authorization.');
      if (!Object.hasOwn(tools, request.params.name)) throw failure('MEKA_VCS_TOOL_UNKNOWN', 'Unknown Meka tool ' + request.params.name + '.');
      const tool = tools[request.params.name as keyof typeof tools];
      const parsed = tool.schema.safeParse(request.params.arguments ?? {});
      if (!parsed.success) throw failure('MEKA_VCS_INVALID_INPUT', parsed.error.issues.map(issue =>
        (issue.path.join('.') || 'input') + ': ' + issue.message).join('; '));
      const runtime = getPorts();
      if (!runtime) throw failure('MEKA_VCS_UNAVAILABLE', 'The desktop review service is unavailable.');
      const mekaProjectId = active.vendorOptions?.mekaProjectId;
      const ports = await runtime.open({ sessionId: active.sessionId, workingDir: active.workingDir, remoteHostId: active.remoteHostId,
        mekaProjectId: typeof mekaProjectId === 'string' ? mekaProjectId : undefined }, signal);
      signal.throwIfAborted();
      return result(await (tool.run as (data: typeof parsed.data, ports: MekaVcsSessionPorts) => Promise<unknown>)(parsed.data, ports));
    } catch (error) {
      return result({ ok: false, error: toStructuredSubmitError(error, {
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
      return bootstrap || isMekaVcsSelected((context.getSessionContext?.() ?? context).vendorOptions);
    },
    toClaudeSdkConfig: context => ({ type: 'sdk', name: MEKA_VCS_MCP_SERVER_NAME, instance: createMekaVcsMcpServer(context, getPorts) }),
  };
}
