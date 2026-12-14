import { randomUUID } from 'node:crypto';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import type { MekaReviewSubmitBatchRequest, MekaReviewSubmitBatchResponse } from '../../shared/meka-review-submit.js';
import { SubmitError, sanitizeSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { mekaSubmitRuns } from '../localDb/schema.js';

type RunRow = typeof mekaSubmitRuns.$inferSelect;
export type MekaSubmitRunState = RunRow['status'];
export type MekaSubmitDraft = Pick<MekaReviewSubmitBatchRequest, 'jiraKey'> & Partial<Omit<MekaReviewSubmitBatchRequest, 'jiraKey'>>;

export interface MekaSubmitRunPayload<Registration = unknown> {
  draft: MekaSubmitDraft;
  error?: StructuredSubmitError;
  receipt?: MekaReviewSubmitBatchResponse;
  registration?: Registration;
  remediation: { total: number; consecutive: number; lastErrorCode?: string };
}

export type MekaSubmitRun<Registration = unknown> = Omit<RunRow, 'payloadJson'> & {
  payload: MekaSubmitRunPayload<Registration>;
};

export type MekaSubmitRunPatch<Registration = unknown> =
  Partial<Omit<MekaSubmitRunPayload<Registration>, 'remediation'>>;

const terminal = ['completed', 'cancelled'] as const;
const transitions: Record<MekaSubmitRunState, readonly MekaSubmitRunState[]> = {
  collecting: ['collecting', 'ready', 'needs_input', 'agent_assist', 'waiting_dependency', 'cancelled'],
  ready: ['ready', 'collecting', 'needs_input', 'agent_assist', 'executing', 'waiting_dependency', 'cancelled'],
  needs_input: ['collecting', 'needs_input', 'ready', 'agent_assist', 'waiting_dependency', 'cancelled'],
  agent_assist: ['collecting', 'agent_assist', 'ready', 'needs_input', 'failed_recoverable', 'waiting_dependency', 'cancelled'],
  executing: ['executing', 'completed', 'failed_recoverable', 'outcome_unknown', 'waiting_dependency'],
  failed_recoverable: ['failed_recoverable', 'collecting', 'needs_input', 'ready', 'agent_assist', 'executing', 'cancelled'],
  outcome_unknown: ['outcome_unknown', 'completed', 'failed_recoverable', 'cancelled'],
  waiting_dependency: ['waiting_dependency', 'collecting', 'ready', 'needs_input', 'agent_assist', 'cancelled'],
  completed: [],
  cancelled: [],
};

function runConflict(code: string, summary: string, reconcile = false): SubmitError {
  return new SubmitError({ code, layer: 'scope_policy', stage: 'prepare', summary,
    recoverable: true, recoveryStrategy: reconcile ? 'readonly_reconcile' : 'user_action',
    suggestedActions: reconcile ? ['Read the upstream receipt and reconcile the previous execution.'] : ['Reload the current submit run.'],
  });
}

export function createMekaSubmitRunCore<Registration = unknown>(
  db: Pick<DbClient, 'drizzle'>, options?: { assertCurrent?: () => void; now?: () => number },
) {
  const table = mekaSubmitRuns;
  const now = options?.now ?? Date.now;
  const check = () => options?.assertCurrent?.();
  const active = notInArray(table.status, [...terminal]);
  const decode = ({ payloadJson, ...row }: RunRow): MekaSubmitRun<Registration> => ({
    ...row, payload: JSON.parse(payloadJson) as MekaSubmitRunPayload<Registration>,
  });

  async function getRunById(runId: string) {
    check();
    const [row] = await db.drizzle.select().from(table).where(eq(table.id, runId)).limit(1);
    check();
    return row && decode(row);
  }

  async function getActiveRunBySession(sessionId: string) {
    check();
    const [row] = await db.drizzle.select().from(table).where(and(eq(table.sessionId, sessionId), active)).limit(1);
    check();
    return row && decode(row);
  }

  async function listRecentRuns(sessionId: string, limit = 20) {
    check();
    const rows = await db.drizzle.select().from(table).where(eq(table.sessionId, sessionId))
      .orderBy(desc(table.updatedAt), desc(table.id)).limit(Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 20);
    check();
    return rows.map(decode);
  }

  async function createOrResumeActiveRun(sessionId: string, draft: MekaSubmitDraft) {
    check();
    const timestamp = now();
    const [row] = await db.drizzle.insert(table).values({
      id: randomUUID(), sessionId, status: 'collecting', jiraKey: draft.jiraKey, createdAt: timestamp, updatedAt: timestamp,
      payloadJson: JSON.stringify({ draft, remediation: { total: 0, consecutive: 0 } } satisfies MekaSubmitRunPayload<Registration>),
    }).onConflictDoNothing().returning();
    check();
    const run = row ? decode(row) : await getActiveRunBySession(sessionId);
    if (!run) throw runConflict('MEKA_SUBMIT_RUN_CHANGED', 'The active submit run finished while it was being resumed.');
    return run;
  }

  async function write(run: MekaSubmitRun<Registration>, status: MekaSubmitRunState, payload: MekaSubmitRunPayload<Registration>) {
    const timestamp = now();
    check();
    const [row] = await db.drizzle.update(table).set({
      status, revision: run.revision + 1, jiraKey: payload.draft.jiraKey, payloadJson: JSON.stringify(payload),
      updatedAt: timestamp, completedAt: status === 'completed' || status === 'cancelled' ? timestamp : null,
    }).where(and(eq(table.id, run.id), eq(table.revision, run.revision))).returning();
    check();
    return row && decode(row);
  }

  async function transitionRunState(runId: string, expectedRevision: number, nextState: MekaSubmitRunState,
    patch: MekaSubmitRunPatch<Registration> = {}) {
    const run = await getRunById(runId);
    if (!run || run.revision !== expectedRevision) {
      throw runConflict('MEKA_SUBMIT_REVISION_CONFLICT', 'The submit run revision changed before the state transition.');
    }
    if (!transitions[run.status].includes(nextState)) {
      throw runConflict('MEKA_SUBMIT_INVALID_TRANSITION', 'The submit run cannot move from ' + run.status + ' to ' + nextState + '.',
        run.status === 'executing' || run.status === 'outcome_unknown');
    }
    if (run.status === 'executing' && nextState === 'executing' && (!patch.registration || patch.draft)) {
      throw runConflict('MEKA_SUBMIT_ALREADY_EXECUTING', 'Execution has already been claimed for this submit run.', true);
    }
    const payload = { ...run.payload, ...patch, ...(patch.error && { error: sanitizeSubmitError(patch.error) }) };
    const updated = await write(run, nextState, payload);
    if (!updated) throw runConflict('MEKA_SUBMIT_REVISION_CONFLICT', 'The submit run revision changed during the database write.');
    return updated;
  }

  async function recordAutoRemediationAttempt(runId: string, errorCode: string) {
    for (;;) {
      const run = await getRunById(runId);
      if (!run || !['failed_recoverable', 'agent_assist', 'needs_input', 'ready'].includes(run.status)) {
        throw runConflict('MEKA_SUBMIT_REMEDIATION_UNAVAILABLE', 'This submit run is unavailable for automatic remediation.',
          run?.status === 'executing' || run?.status === 'outcome_unknown');
      }
      const previous = run.payload.remediation;
      const consecutive = previous.lastErrorCode === errorCode ? previous.consecutive + 1 : 1;
      const total = previous.total + 1;
      if (total > 3 || consecutive > 2) return { allowed: false as const, run };
      const updated = await write(run, run.status, { ...run.payload, remediation: { total, consecutive, lastErrorCode: errorCode } });
      if (updated) return { allowed: true as const, run: updated };
    }
  }

  return {
    createOrResumeActiveRun, transitionRunState, recordAutoRemediationAttempt, getActiveRunBySession, getRunById, listRecentRuns,
    markExecuting: (runId: string, revision: number, patch?: MekaSubmitRunPatch<Registration>) =>
      transitionRunState(runId, revision, 'executing', patch),
    markOutcomeUnknown: (runId: string, revision: number, patch?: MekaSubmitRunPatch<Registration>) =>
      transitionRunState(runId, revision, 'outcome_unknown', patch),
    markCompleted: (runId: string, revision: number, patch?: MekaSubmitRunPatch<Registration>) =>
      transitionRunState(runId, revision, 'completed', patch),
    markFailedRecoverable: (runId: string, revision: number, patch?: MekaSubmitRunPatch<Registration>) =>
      transitionRunState(runId, revision, 'failed_recoverable', patch),
    markCancelled: (runId: string, revision: number, patch?: MekaSubmitRunPatch<Registration>) =>
      transitionRunState(runId, revision, 'cancelled', patch),
  };
}

export type MekaSubmitRunCore<Registration = unknown> = ReturnType<typeof createMekaSubmitRunCore<Registration>>;
