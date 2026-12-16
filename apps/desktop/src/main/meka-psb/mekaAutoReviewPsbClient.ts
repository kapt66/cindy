import { randomUUID } from 'node:crypto';
import { isPsbAutoReportMcpUrl } from '@cindy/maker-core';
import { z } from 'zod';
import { readSubmitErrorBody, redactSubmitErrorText, submitErrorBodyRecord, submitErrorRecord } from '../../shared/meka-submit-error.js';
import { buildPsbRemoteHostId, isPsbSessionHeaderTransport } from '../../shared/psb-remote-workspace.js';
import { redact } from '../log-upload/redact.js';
import type { AutomationReviewConfirmationTarget } from '../mcp-integrations/mekaReviewConfirmationStore.js';
import type {
  MekaAutoReviewCandidate,
  MekaAutoReviewLease,
  MekaAutoReviewPsbPort,
  MekaAutoReviewPublishReceipt,
  MekaAutoReviewRun,
  MekaAutoReviewWorkspace,
} from './mekaAutoReviewScheduler.js';
import {
  mekaBearerHttpFailure,
  mekaCancelResponse,
  mekaReadJson,
  mekaToken,
  readMekaPsbModelScope,
  requestMekaPsbWithRefresh,
  type MekaPsbModelAccessDeps,
  type MekaPsbModelScope,
} from './mekaPsbModelAccess.js';

const AUTO_REVIEW_PATH = '/api/auto-review';
const LEASE_TTL_SECONDS = 90;
const RESPONSE_LIMIT = 2 * 1024 * 1024;
const ERROR_BODY_LIMIT = 4096;
const LOST_LEASE_STATUSES = [401, 403, 404, 409];
const actions = { review: 'pending_review', fix: 'pending_fix', update_submission: 'updating_submission' } as const;
const receiptKinds = {
  updated: 'success', no_changes: 'no_changes', drift: 'baseline_drift', exclusive_lock: 'exclusive_lock', failed: 'failure',
} as const;
const receiptOutcomes = {
  success: 'updated', no_changes: 'no_changes', baseline_drift: 'drift', exclusive_lock: 'exclusive_lock', failure: 'failed',
} as const;

const id = z.string().min(1).max(256).regex(/^[A-Za-z0-9_][A-Za-z0-9._:-]*$/u);
const leaseToken = z.string().max(512).refine(mekaToken);
const jiraKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,47}-[1-9]\d{0,14}$/u);
const envelope = z.object({ data: z.unknown() });
const disposition = z.enum(['retain', 'release']);
const issue = z.object({
  file: z.string().max(2048).optional(),
  line: z.number().optional(),
  message: z.string().min(1).max(4096),
  severity: z.string().max(80).optional(),
  suggestion: z.string().max(4096).optional(),
});
const queueEntry = z.object({
  runId: id,
  step: z.enum(['review', 'fix', 'update_submission']),
  revision: z.number().int().positive().safe(),
  lastIssues: z.array(issue).max(256).optional(),
});
const leasedRun = z.object({
  id,
  jiraKey: z.string().max(256).optional(),
  targetType: z.enum(['local_p4', 'psb_remote_git', 'mcpr_remote_git']).optional(),
  requestedReviewers: z.array(z.string().trim().min(1).max(256)).max(256).optional(),
  swarmReviewers: z.array(z.string().trim().min(1).max(256)).max(256).optional(),
  reviewId: z.string().min(1).max(256).nullish(),
  authorizedPaths: z.array(z.string().min(1).max(4096)).max(4096).optional(),
  targetBranch: z.string().min(1).max(512).optional(),
});
const workspaceData = z.object({
  workspaceId: id,
  psbSessionId: id.optional(),
  workingDir: z.string().min(1).max(4096).refine(value => !/[\u0000-\u001f\u007f]/u.test(value) && !!value.trim()),
});
const tokenData = z.object({
  token: z.string().refine(mekaToken),
  mcpUrl: z.string().min(1).max(2048),
  attemptId: id,
  phase: z.enum(['review', 'fix']),
});
const attemptDetail = z.object({
  workflowV2: z.object({
    automation: z.object({ lastProcessedAttemptId: id, workspaceDisposition: disposition }).optional(),
  }),
});
const writebackIdSchema = z.string().min(1).max(128).regex(/^[a-z0-9._-]+$/u);
const writebackData = z.object({
  outcome: z.enum(['updated', 'no_changes', 'drift', 'exclusive_lock', 'failed']),
  writebackCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u).optional(),
  writebackId: writebackIdSchema.optional(),
  writebackRevision: z.string().trim().min(1).max(4096).optional(),
  expectedAuthor: z.string().trim().min(1).max(256).optional(),
  detail: z.string().max(2048).optional(),
});

interface MekaAutoReviewPsbClientDeps extends MekaPsbModelAccessDeps {
  scope: MekaPsbModelScope;
}

interface WorkspaceWritebackInput {
  run: Extract<MekaAutoReviewRun, { action: 'updating_submission' }>;
  workspace: MekaAutoReviewWorkspace;
  writebackId?: string;
  message: string;
  signal: AbortSignal;
}

export function mekaOperationErrorDetail(error: unknown, secrets: Iterable<string> = [], limit = 2048): string {
  const row = submitErrorRecord(error);
  const cause = submitErrorRecord(row?.cause);
  const status = row?.httpStatus ?? row?.status ?? row?.statusCode;
  const parts = [typeof row?.code === 'number' ? String(row.code) : row?.code, row?.message ?? error,
    typeof cause?.code === 'number' ? String(cause.code) : cause?.code, cause?.message,
    typeof status === 'number' ? `HTTP ${status}` : undefined];
  const secretsToMask = [...secrets].filter(Boolean);
  const sanitized = parts.filter((part): part is string => typeof part === 'string' && part.length > 0).map(part => {
    for (const secret of secretsToMask) {
      part = part.replaceAll(secret, '[redacted]').replaceAll(encodeURIComponent(secret.toWellFormed()), '[redacted]');
    }
    return redactSubmitErrorText(redact(part).replace(/[\p{Cf}]/gu, ''), limit);
  });
  return [...new Set(sanitized.filter(Boolean))].join(' · ').slice(0, limit);
}

export function mekaValidationIssues(issues: readonly z.ZodIssue[]): string {
  return issues.slice(0, 8).map(issue => `${issue.path.join('.') || '(root)'} (${issue.code})`).join(', ');
}

export class MekaAutoReviewPsbHttpError extends Error {
  constructor(readonly responseStatus: number, readonly failureCode: string | undefined, detail: string) {
    super(`PSB automation request failed · ${detail}`);
  }
}

async function readPsbHttpFailure(response: Response, secrets: Iterable<string>): Promise<{ detail: string; failureCode?: string }> {
  const status = `HTTP ${response.status}`;
  try {
    const raw = await readSubmitErrorBody(response, ERROR_BODY_LIMIT + 1);
    if (Buffer.byteLength(raw) > ERROR_BODY_LIMIT) return { detail: status };
    const text = raw.trim();
    if (!text || /^</u.test(text)) return { detail: status };
    const body = submitErrorBodyRecord(text);
    const code = body?.code;
    const specificCode = submitErrorRecord(body?.details)?.code;
    const failureCode = [specificCode, code].find((value): value is string => typeof value === 'string'
      && /^[A-Z][A-Z0-9_]{0,127}$/u.test(value) && mekaOperationErrorDetail(value, secrets, 128) === value);
    const detail = mekaOperationErrorDetail(body ?? (/^[\[{]/u.test(text) ? undefined : text), secrets);
    return { detail: [status, failureCode !== code ? failureCode : undefined, detail].filter(Boolean).join(' · '), failureCode };
  } catch (error) {
    const detail = mekaOperationErrorDetail(error, secrets);
    return { detail: detail ? `${status} · ${detail}` : status };
  } finally {
    mekaCancelResponse(response);
  }
}

export async function readMekaPsbHttpError(response: Response, secrets: Iterable<string>): Promise<string> {
  return (await readPsbHttpFailure(response, secrets)).detail;
}

export async function requestMekaAutomationResponse(deps: MekaPsbModelAccessDeps, scope: MekaPsbModelScope, url: URL,
  signal: AbortSignal, beforeDispatch: () => void, body?: string, secrets = new Set<string>()) {
  let unauthorized = false;
  let authenticationError = '';
  const fetcher: typeof fetch = async (input, init) => {
    const header = new Headers(init?.headers).get('Authorization');
    if (header?.startsWith('Bearer ')) secrets.add(header.slice(7));
    const result = await deps.fetch(input, init);
    unauthorized = mekaBearerHttpFailure(result, url) === 'unauthorized';
    return result;
  };
  const tokens: MekaPsbModelAccessDeps['tokens'] = {
    async getToken(input) {
      try {
        const token = await deps.tokens.getToken(input);
        if (token) secrets.add(token);
        return token;
      } catch (error) {
        authenticationError = mekaOperationErrorDetail(error, secrets);
        throw error;
      }
    },
    invalidate: input => deps.tokens.invalidate(input),
  };
  try {
    const response = await requestMekaPsbWithRefresh({ ...deps, fetch: fetcher, tokens }, scope, url, signal, beforeDispatch, body);
    return { response, unauthorized, authenticationError: [unauthorized ? 'HTTP 401' : '', authenticationError].filter(Boolean).join(' · ') };
  } catch (error) {
    const detail = mekaOperationErrorDetail(error, secrets);
    throw new Error(detail ? `PSB automation request failed · ${detail}` : 'PSB automation request failed');
  }
}

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Invalid PSB automation data · ${mekaValidationIssues(result.error.issues)}`);
  return result.data;
}

function runPath(runId: string, suffix = ''): string {
  return `${AUTO_REVIEW_PATH}/runs/${encodeURIComponent(parse(id, runId))}${suffix}`;
}

function publishReceiptBody(receipt: MekaAutoReviewPublishReceipt, token: string) {
  return {
    outcome: receiptOutcomes[receipt.kind],
    writebackCommit: receipt.writebackCommit,
    writebackId: receipt.writebackId,
    writebackRevision: receipt.writebackRevision ?? receipt.revision,
    expectedAuthor: receipt.expectedAuthor,
    detail: redactSubmitErrorText(receipt.detail?.replaceAll(token, '[redacted]'), 2048) || undefined,
  };
}

function sessionRun(
  candidate: MekaAutoReviewCandidate,
  run: z.infer<typeof leasedRun>,
  issues: z.infer<typeof issue>[],
): MekaAutoReviewRun {
  const { runId, action } = candidate;
  if (action === 'updating_submission') {
    const reviewers = run.requestedReviewers?.length ? run.requestedReviewers : run.swarmReviewers;
    if (!reviewers?.length) throw new Error('Missing PSB reviewers for submission update');
    return { runId, action, jiraKey: parse(jiraKey, run.jiraKey), reviewers };
  }
  const context = 'Inspect the current submission and read the related submissions under `.psb-review-context/` as read-only context.';
  if (action === 'pending_review') return {
    runId, action,
    systemPrompt: 'Review the submitted changes for correctness and regressions. Leave the workspace unchanged.',
    turnPrompt: `${context} Report your verdict and concrete findings using meka_report_review_result.`,
  };
  return {
    runId, action,
    systemPrompt: 'Fix the PSB review findings in the temporary workspace, then run relevant checks.',
    turnPrompt: `${context} Use the PSB findings below. Keep changes in the temporary workspace and call meka_report_fix_result after checking them.\n\n${redactSubmitErrorText(JSON.stringify(issues), 32_768)}`,
  };
}

function confirmationTarget(
  run: z.infer<typeof leasedRun>, workspace: z.infer<typeof workspaceData>, dataOwnerId: string,
): AutomationReviewConfirmationTarget {
  const sessionId = workspace.psbSessionId ?? workspace.workspaceId;
  if (run.targetType === 'local_p4') {
    const updateReviewId = run.reviewId;
    if (!updateReviewId || !/^[1-9]\d{0,15}$/u.test(updateReviewId) || !Number.isSafeInteger(Number(updateReviewId))) {
      throw new Error('Invalid PSB review target for writeback');
    }
    return {
      dataOwnerId, sessionId, vcsKind: 'p4_review',
      scope: { workspacePath: workspace.workingDir, updateReviewId, files: run.authorizedPaths },
    };
  }
  if ((run.targetType === 'psb_remote_git' || run.targetType === 'mcpr_remote_git') && run.authorizedPaths?.length) {
    return {
      dataOwnerId, sessionId, vcsKind: 'gitlab_mr',
      scope: { instanceId: workspace.workspaceId, targetBranch: run.targetBranch, paths: run.authorizedPaths },
    };
  }
  throw new Error('Invalid PSB review target for writeback');
}

export function createMekaAutoReviewPsbPort(deps: MekaAutoReviewPsbClientDeps):
  MekaAutoReviewPsbPort & { executeWorkspaceWriteback(input: WorkspaceWritebackInput): Promise<MekaAutoReviewPublishReceipt> } {
  const { scope } = deps;
  const deviceId = parse(id, scope.auth.deviceId);
  const dataOwnerId = scope.auth.dataOwnerId;
  if (!dataOwnerId) throw new Error('PSB automation account is unavailable');
  const queueData = new WeakMap<MekaAutoReviewCandidate, z.infer<typeof queueEntry>>();
  const claimedRuns = new WeakMap<MekaAutoReviewRun, z.infer<typeof leasedRun>>();
  const workspaceBindings = new WeakMap<MekaAutoReviewWorkspace, { run: MekaAutoReviewRun; lease: MekaAutoReviewLease }>();

  function assertCurrent(signal: AbortSignal) {
    const current = readMekaPsbModelScope(deps);
    if (signal.aborted || !('key' in current) || current.key !== scope.key) {
      throw new Error('PSB automation request cancelled');
    }
  }

  async function request(
    path: string,
    signal: AbortSignal,
    { body, ignored = [], readData = true }: { body?: object; ignored?: number[]; readData?: boolean } = {},
  ): Promise<{ ok: true; data: unknown; secrets: readonly string[] } | { ok: false }> {
    const url = new URL(path, scope.origin);
    const secrets = new Set<string>();
    if (body && 'leaseToken' in body && mekaToken(body.leaseToken)) secrets.add(body.leaseToken);
    const { response, unauthorized, authenticationError } = await requestMekaAutomationResponse(deps, scope, url, signal,
      () => assertCurrent(signal), body === undefined ? undefined : JSON.stringify(body), secrets);
    try {
      assertCurrent(signal);
    } catch (error) {
      if (response) mekaCancelResponse(response);
      throw new Error(`PSB automation request failed · ${mekaOperationErrorDetail(error, secrets)}`);
    }
    if (!response) {
      if (unauthorized && ignored.includes(401)) return { ok: false };
      throw new Error(['PSB automation authentication unavailable', authenticationError].filter(Boolean).join(' · '));
    }
    const failure = mekaBearerHttpFailure(response, url);
    if (failure) {
      if (failure === 'redirect' || ignored.includes(response.status)) {
        mekaCancelResponse(response);
        if (failure === 'redirect') throw new Error(`PSB automation redirect rejected (HTTP ${response.status})`);
        return { ok: false };
      }
      const { detail, failureCode } = await readPsbHttpFailure(response, secrets);
      assertCurrent(signal);
      throw new MekaAutoReviewPsbHttpError(response.status, failureCode, detail);
    }
    if (!readData) {
      mekaCancelResponse(response);
      return { ok: true, data: undefined, secrets: [] };
    }
    const json = await mekaReadJson(response, RESPONSE_LIMIT).catch(error => {
      const position = error instanceof SyntaxError && /\bposition \d+(?: \(line \d+ column \d+\))?/u.exec(error.message)?.[0];
      const detail = error instanceof SyntaxError
        ? (position ? `Malformed JSON at ${position}` : error.message === 'Unexpected end of JSON input' ? error.message : 'Invalid JSON token')
        : mekaOperationErrorDetail(error, secrets);
      throw new Error(`Invalid PSB automation response · ${detail}`);
    });
    assertCurrent(signal);
    return { ok: true, data: parse(envelope, json).data, secrets: [...secrets] };
  }

  function leaseBody(lease: Pick<MekaAutoReviewLease, 'token'>) {
    return { leaseToken: parse(leaseToken, lease.token) };
  }

  async function data(path: string, signal: AbortSignal, body?: object) {
    const result = await request(path, signal, { body });
    if (!result.ok) throw new Error('PSB automation request rejected');
    return result.data;
  }

  async function send(path: string, signal: AbortSignal, body: object) {
    await request(path, signal, { body, readData: false });
  }

  return {
    async listClaimable(signal) {
      const items = parse(z.array(queueEntry), await data(`${AUTO_REVIEW_PATH}/automation/claimable`, signal));
      return items.map(item => {
        const candidate = { runId: item.runId, action: actions[item.step] };
        queueData.set(candidate, item);
        return candidate;
      });
    },
    async claim(candidate, signal) {
      const item = queueData.get(candidate);
      const result = await request(runPath(candidate.runId, '/claim'), signal, {
        body: { deviceId, ttlSeconds: LEASE_TTL_SECONDS, expectedRevision: item?.revision },
        ignored: [409],
      });
      if (!result.ok) return null;
      const payload = parse(z.object({ lease: z.object({ leaseToken }), run: z.unknown() }), result.data);
      const lease = { token: payload.lease.leaseToken, attemptId: randomUUID() };
      try {
        const row = parse(leasedRun, payload.run);
        if (row.id !== candidate.runId) throw new Error('PSB automation run changed');
        const run = sessionRun(candidate, row, item?.lastIssues ?? []);
        claimedRuns.set(run, row);
        return { run, lease };
      } catch (error) {
        const secrets = [...result.secrets, lease.token];
        const detail = mekaOperationErrorDetail(error, secrets);
        const cleanupError = await send(runPath(candidate.runId, '/release'), AbortSignal.timeout(5_000), { deviceId, ...leaseBody(lease) })
          .catch(releaseError => `Could not release invalid claim · ${mekaOperationErrorDetail(releaseError, secrets)}`);
        throw new Error(['Invalid PSB automation claim', detail, cleanupError].filter(Boolean).join(' · '));
      }
    },
    async heartbeat(run, lease, signal) {
      return (await request(runPath(run.runId, '/heartbeat'), signal, {
        body: { deviceId, ...leaseBody(lease), ttlSeconds: LEASE_TTL_SECONDS },
        ignored: LOST_LEASE_STATUSES,
        readData: false,
      })).ok;
    },
    async prepareWorkspace(run, lease, signal) {
      const row = parse(workspaceData, await data(runPath(run.runId, '/workspace/prepare'), signal, {
        ...leaseBody(lease), deviceId,
      }));
      const psbRemoteHostId = buildPsbRemoteHostId(row.psbSessionId ?? row.workspaceId);
      if (!isPsbSessionHeaderTransport(psbRemoteHostId)) throw new Error('Invalid PSB automation workspace');
      const workspace: MekaAutoReviewWorkspace = { workspaceId: row.workspaceId, psbRemoteHostId, workingDir: row.workingDir };
      if (run.action === 'updating_submission') {
        const claimed = claimedRuns.get(run);
        if (!claimed) throw new Error('Missing PSB automation claim for writeback');
        workspace.confirmationTarget = confirmationTarget(claimed, row, dataOwnerId);
        workspaceBindings.set(workspace, { run, lease });
      }
      return workspace;
    },
    async issueMcpToken(run, phase, attemptId, lease, signal) {
      if (attemptId !== lease.attemptId) throw new Error('Invalid PSB automation attempt');
      const result = parse(tokenData, await data(runPath(run.runId, '/automation/token'), signal, {
        phase, attemptId: parse(id, attemptId), ...leaseBody(lease),
      }));
      const url = URL.parse(result.mcpUrl, scope.origin);
      if (!url || url.origin !== scope.origin || url.username || url.password || !isPsbAutoReportMcpUrl(url)
        || result.attemptId !== attemptId || result.phase !== phase) throw new Error('Invalid PSB automation MCP endpoint or attempt');
      return { url: url.href, bearerToken: result.token, trustedPsbMcpOrigin: scope.origin };
    },
    async readAttemptResult(run, lease, signal) {
      const { workflowV2 } = parse(attemptDetail, await data(runPath(run.runId), signal));
      const attempt = workflowV2.automation;
      return attempt?.lastProcessedAttemptId === lease.attemptId
        ? { reported: true, workspaceDisposition: attempt.workspaceDisposition }
        : { reported: false };
    },
    async reportFallbackFailure(run, lease, failure, signal) {
      const attemptId = lease.attemptId?.trim();
      const result = await data(runPath(run.runId, '/automation/fallback'), signal, {
        ...leaseBody(lease),
        attemptId: attemptId ? parse(id, attemptId) : undefined,
        reason: failure.reason,
        failureCode: failure.failureCode,
        transientInfra: failure.transientInfra,
        errorMessage: mekaOperationErrorDetail(failure.errorMessage, [lease.token]) || undefined,
        receipt: failure.receipt && publishReceiptBody(failure.receipt, lease.token),
      });
      return parse(z.object({ workspaceDisposition: disposition }), result).workspaceDisposition;
    },
    async reportPublishResult(run, lease, receipt, signal) {
      await send(runPath(run.runId, '/automation/submission-updated'), signal, {
        ...leaseBody(lease),
        ...publishReceiptBody(receipt, lease.token),
      });
    },
    async releaseWorkspace(run, lease, workspace, signal) {
      await send(runPath(run.runId, '/workspace/release'), signal, {
        ...leaseBody(lease), deviceId, workspaceId: workspace && parse(id, workspace.workspaceId),
      });
      if (workspace) workspaceBindings.delete(workspace);
    },
    async releaseLease(run, lease, signal) {
      await send(runPath(run.runId, '/release'), signal, { deviceId, ...leaseBody(lease) });
    },
    async executeWorkspaceWriteback({ run, workspace, writebackId, message, signal }) {
      const binding = workspaceBindings.get(workspace);
      if (!binding || binding.run !== run) throw new Error('Invalid PSB automation writeback workspace');
      const requestedWritebackId = parse(writebackIdSchema, writebackId ?? binding.lease.attemptId);
      const result = await request(runPath(run.runId, '/workspace/writeback'), signal, {
        body: { ...leaseBody(binding.lease), deviceId, writebackId: requestedWritebackId,
          message: parse(z.string().trim().min(1).max(4096), message) },
      });
      if (!result.ok) throw new Error('PSB automation writeback rejected');
      const { outcome, detail, ...receipt } = parse(writebackData, result.data);
      if ((receipt.writebackId && receipt.writebackId !== requestedWritebackId)
        || Object.values(receipt).some(value => value && result.secrets.some(token => value.includes(token)))) {
        throw new Error('Invalid PSB automation writeback receipt');
      }
      const sanitizedDetail = result.secrets.reduce((value, token) => value.replaceAll(token, '[redacted]'), detail ?? '');
      return {
        ...receipt, writebackId: receipt.writebackId ?? requestedWritebackId, kind: receiptKinds[outcome],
        ...(sanitizedDetail && { detail: redactSubmitErrorText(sanitizedDetail, 2048) }),
      };
    },
  };
}
