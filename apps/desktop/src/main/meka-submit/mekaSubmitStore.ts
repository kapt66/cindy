import { and, desc, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm';

import { isMekaSubmitRunId } from '../../shared/mekaSubmitCard.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { mekaSubmitRuns } from '../localDb/schema.js';

const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const MAX_WRITE_PAYLOAD_BYTES = MAX_PAYLOAD_BYTES - 64 * 1024;
const MEKA_SUBMIT_WRITE_LIMIT_ERROR = 'Meka Submit payload exceeds 4 MiB minus 64 KiB reserved for recovery';
const MAX_RECEIPTS = 50;
const interruptedFailure = {
  code: 'EXECUTION_INTERRUPTED_UNKNOWN',
  message: '提交执行中断，结果未知。请先核实远端状态。',
  reason: '宿主在记录提交结果前退出，远端可能已收到部分操作。',
  outcomeKnown: false,
  recoverable: false,
  nextActions: ['verify_remote', 'cancel'],
};

type MekaSubmitRunRow = typeof mekaSubmitRuns.$inferSelect;

export type MekaSubmitStoredRun<TPayload extends object = Record<string, unknown>> =
  Omit<MekaSubmitRunRow, 'payloadJson'> & {
    payload: TPayload;
  };

export interface MekaSubmitRecoveryResult {
  recoveredCount: number;
  unrecoverableRunIds: string[];
}

type MekaSubmitCreateInput<TPayload extends object> =
  Pick<MekaSubmitStoredRun<TPayload>, 'id' | 'sessionId' | 'payload' | 'createdAt'> &
  Partial<Pick<MekaSubmitStoredRun<TPayload>, 'status' | 'jiraKey' | 'updatedAt' | 'completedAt'>>;

type MekaSubmitRunPatch<TPayload extends object> =
  Pick<MekaSubmitStoredRun<TPayload>, 'updatedAt'> &
  Partial<Pick<MekaSubmitStoredRun<TPayload>, 'status' | 'jiraKey' | 'payload' | 'completedAt'>>;

function serializeMekaSubmitObject(payload: object): string {
  const json = JSON.stringify(payload);
  if (!json?.startsWith('{')) throw new TypeError('Meka Submit payload must be a JSON object');
  return json;
}

function parseRun<TPayload extends object>(row: MekaSubmitRunRow | undefined): MekaSubmitStoredRun<TPayload> | null {
  if (!row) return null;
  const { payloadJson, ...run } = row;
  if (typeof payloadJson !== 'string' || Buffer.byteLength(payloadJson, 'utf8') > MAX_PAYLOAD_BYTES) return null;
  const payload = parseMekaSubmitPayload(payloadJson);
  return payload ? { ...run, payload: payload as TPayload } : null;
}

function isMekaSubmitTerminal(status: MekaSubmitRunRow['status']) {
  return status === 'completed' || status === 'cancelled';
}

function mekaSubmitActiveStatus() {
  return sql`${mekaSubmitRuns.status} not in ('completed', 'cancelled')`;
}

function activeForSession(sessionId: string) {
  return and(eq(mekaSubmitRuns.sessionId, sessionId), mekaSubmitActiveStatus());
}

function withinMekaSubmitPayloadLimit(payload: SQLWrapper, limit = MAX_PAYLOAD_BYTES) {
  return sql`length(cast(${payload} as blob)) <= ${limit}`;
}

function isMekaSubmitPayloadObject(payload: SQLWrapper) {
  return sql`case when typeof(${payload}) = 'text' and json_valid(${payload})
    then json_type(${payload}) = 'object' end`;
}

function mekaSubmitReceiptPredicate() {
  const { payloadJson, status } = mekaSubmitRuns;
  // Filter inside SQLite so malformed rows never consume places in the result page.
  return sql`case when ${withinMekaSubmitPayloadLimit(payloadJson)} and ${isMekaSubmitPayloadObject(payloadJson)} then
    case when ${status} = 'completed' then 1
    when json_extract(${payloadJson}, '$.receipt.status') = 'partial'
      and json_type(${payloadJson}, '$.receipt.targets') = 'array' then exists (
        select 1 from json_each(${payloadJson}, '$.receipt.targets') as target
        where case when target.type = 'object' then
          json_extract(target.value, '$.status') = 'completed'
          and json_type(target.value, '$.targetKey') = 'text'
          and trim(coalesce(json_extract(target.value, '$.targetKey'), ''), char(9, 10, 13, 32)) <> ''
        end
      )
    end
  end`;
}

function isMekaSubmitRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseMekaSubmitPayload(json: unknown): Record<string, unknown> | null {
  if (typeof json !== 'string') return null;
  try {
    const value: unknown = JSON.parse(json);
    return isMekaSubmitRecord(value) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function hasMekaSubmitPartialReceipt(payload: object) {
  const receipt = (payload as Record<string, unknown>).receipt;
  return isMekaSubmitRecord(receipt) && receipt.status === 'partial' && Array.isArray(receipt.targets) &&
    receipt.targets.some(target => isMekaSubmitRecord(target) && target.status === 'completed' &&
      typeof target.targetKey === 'string' && /[^\t\n\r ]/.test(target.targetKey));
}

function serializeMekaSubmitWithinHardLimit(payload: Record<string, unknown>): string | undefined {
  try {
    const json = JSON.stringify(payload);
    return Buffer.byteLength(json, 'utf8') <= MAX_PAYLOAD_BYTES ? json : undefined;
  } catch (error) {
    // A deeply nested legacy value may exceed the serializer's stack budget.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

function compactMekaSubmitEvidence(original: Record<string, unknown>, state: Record<string, unknown>) {
  const evidence = { ...state, targets: original.targets ?? [], receipt: original.receipt ?? null };
  const withoutDraft = serializeMekaSubmitWithinHardLimit(evidence);
  if (withoutDraft !== undefined || !Array.isArray(evidence.targets)) return withoutDraft;

  const targets = evidence.targets.map((target: unknown) => {
    if (!isMekaSubmitRecord(target)) return target;
    const { targetKey, label, kind, status, artifact, failure } = target;
    return { targetKey, label, kind, status, artifact, failure };
  });
  return serializeMekaSubmitWithinHardLimit({ ...evidence, targets });
}

function recoverMekaSubmitPayload(payloadJson: unknown, revision: number, now: number) {
  const original = parseMekaSubmitPayload(payloadJson);
  const state = { status: 'outcome_unknown', failure: interruptedFailure, revision, updatedAt: now };
  if (!original) return JSON.stringify({ ...state, targets: [], receipt: null });

  // Reduce draft data in stages and retain the original row if the evidence cannot fit.
  return serializeMekaSubmitWithinHardLimit({ ...original, ...state }) ?? compactMekaSubmitEvidence(original, state);
}

function isMekaSubmitSqliteError(error: unknown, code: string): boolean {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  return typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === code;
}

export function createMekaSubmitStore<TPayload extends object = Record<string, unknown>>({
  db,
}: { db: DbClient['drizzle'] }) {
  return {
    async getById(runId: string) {
      const row = await db.select().from(mekaSubmitRuns).where(eq(mekaSubmitRuns.id, runId)).get();
      return parseRun<TPayload>(row);
    },

    async getActiveForSession(sessionId: string) {
      const row = await db.select().from(mekaSubmitRuns).where(activeForSession(sessionId))
        .orderBy(desc(mekaSubmitRuns.updatedAt), desc(mekaSubmitRuns.revision), desc(mekaSubmitRuns.id))
        .limit(1).get();
      return parseRun<TPayload>(row);
    },

    async listReceiptsForSession(sessionId: string, limit = 20) {
      const count = Math.min(Math.floor(limit), MAX_RECEIPTS);
      if (!Number.isFinite(count) || count <= 0) return [];
      const rows = await db.select().from(mekaSubmitRuns)
        .where(and(
          eq(mekaSubmitRuns.sessionId, sessionId),
          sql`${mekaSubmitRuns.status} in ('completed', 'cancelled')`,
          mekaSubmitReceiptPredicate(),
        ))
        .orderBy(desc(mekaSubmitRuns.completedAt), desc(mekaSubmitRuns.id))
        .limit(count);
      return rows.flatMap(row => {
        const run = parseRun<TPayload>(row);
        return run && (run.status === 'completed' || hasMekaSubmitPartialReceipt(run.payload)) ? [run] : [];
      });
    },

    async createRun(input: MekaSubmitCreateInput<TPayload>) {
      const { id, sessionId, createdAt, status = 'collecting', jiraKey = '', updatedAt = createdAt, completedAt = null } = input;
      if (!isMekaSubmitRunId(id) || !id.startsWith('run-') || id.length === 4) {
        throw new TypeError('Invalid Meka Submit run ID');
      }
      const original = JSON.parse(serializeMekaSubmitObject(input.payload)) as Record<string, unknown>;
      if (Object.hasOwn(original, 'status') && original.status !== status) {
        throw new TypeError('Meka Submit payload status must match the run status');
      }
      const payload = { ...original, status, revision: 1, updatedAt };
      const payloadJson = JSON.stringify(payload);
      if (Buffer.byteLength(payloadJson, 'utf8') > MAX_WRITE_PAYLOAD_BYTES) {
        throw new RangeError(MEKA_SUBMIT_WRITE_LIMIT_ERROR);
      }

      // SQLite serializes writers. The existence check and insert share one write statement.
      const activeGuard = isMekaSubmitTerminal(status) ? undefined : sql`
        where not exists (
          select 1 from ${mekaSubmitRuns} where ${activeForSession(sessionId)}
        )`;
      const row = await db.insert(mekaSubmitRuns).select(sql`
        select ${id}, ${sessionId}, ${status}, 1, ${jiraKey}, ${payloadJson}, ${createdAt}, ${updatedAt}, ${completedAt}
        ${activeGuard}
      `).returning().get();
      if (!row) return { ok: false, code: 'ACTIVE_RUN_EXISTS' } as const;
      const { payloadJson: _payloadJson, ...run } = row;
      return { ok: true, run: { ...run, payload: payload as TPayload } } as const;
    },

    async updateRunCas(runId: string, expectedRevision: number, patch: MekaSubmitRunPatch<TPayload>) {
      const { payload, status, jiraKey, updatedAt, completedAt } = patch;
      const table = mekaSubmitRuns;
      const expected = and(eq(table.id, runId), eq(table.revision, expectedRevision));
      const storedValid = isMekaSubmitPayloadObject(table.payloadJson);
      let serialized: string | undefined;
      try {
        serialized = payload === undefined ? undefined : serializeMekaSubmitObject(payload);
      } catch (error) {
        const current = await db.select({ status: table.status }).from(table).where(expected).get();
        if (current && isMekaSubmitTerminal(current.status)) return { ok: false, reason: 'terminal_immutable' } as const;
        throw error;
      }

      const effectiveStatus = status === undefined ? table.status : sql`${status}`;
      const source = serialized === undefined ? table.payloadJson : sql`${serialized}`;
      const sourceValid = serialized === undefined ? storedValid : isMekaSubmitPayloadObject(source);
      const statusMatches = serialized === undefined ? sql`1` : sql`case when ${sourceValid} then
        json_type(${source}, '$.status') is null or json_extract(${source}, '$.status') = ${effectiveStatus} end`;
      const nextRevision = sql`${table.revision} + 1`;
      const payloadJson = sql`case when ${sourceValid} then
        json_set(${source}, '$.status', ${effectiveStatus}, '$.revision', ${nextRevision}, '$.updatedAt', ${updatedAt}) end`;
      const update = (json: string | SQL, guard: SQL | undefined) => db.update(table).set({
        payloadJson: json,
        status,
        jiraKey,
        updatedAt,
        completedAt,
        revision: nextRevision,
      }).where(and(expected, mekaSubmitActiveStatus(), storedValid, guard)).returning().get();
      const limit = serialized === undefined ? MAX_PAYLOAD_BYTES : MAX_WRITE_PAYLOAD_BYTES;
      try {
        let row = await update(payloadJson, and(statusMatches, withinMekaSubmitPayloadLimit(payloadJson, limit)));
        if (!row) {
          const current = await db.select({
            status: table.status, storedValid, statusMatches,
            payloadJson: serialized === undefined ? table.payloadJson : sql<null>`null`,
          }).from(table).where(expected).get();
          if (!current) return { ok: false, conflict: true } as const;
          if (isMekaSubmitTerminal(current.status)) return { ok: false, reason: 'terminal_immutable' } as const;
          if (!current.storedValid) return { ok: false, reason: 'corrupt_payload' } as const;
          if (!current.statusMatches) return { ok: false, reason: 'payload_status_mismatch' } as const;
          if (serialized !== undefined) throw new RangeError(MEKA_SUBMIT_WRITE_LIMIT_ERROR);

          const original = parseMekaSubmitPayload(current.payloadJson);
          if (!original) return { ok: false, reason: 'corrupt_payload' } as const;
          const nextStatus = status ?? current.status;
          const compact = compactMekaSubmitEvidence(original, {
            status: nextStatus, revision: expectedRevision + 1, updatedAt,
            ...(!isMekaSubmitTerminal(nextStatus) ? { failure: original.failure } : {}),
          });
          if (compact === undefined) return { ok: false, reason: 'payload_too_large' } as const;
          row = await update(compact, undefined);
          if (!row) return { ok: false, conflict: true } as const;
        }
        const { payloadJson: stored, ...run } = row;
        return { ok: true, run: { ...run, payload: JSON.parse(stored) as TPayload } } as const;
      } catch (error) {
        if (isMekaSubmitSqliteError(error, 'SQLITE_CONSTRAINT_UNIQUE')) return { ok: false, reason: 'active_run_exists' } as const;
        throw error;
      }
    },

    async recoverInterruptedExecutions(now: number): Promise<MekaSubmitRecoveryResult> {
      const table = mekaSubmitRuns;
      const executing = eq(table.status, 'executing');
      const interrupted = await db.select({ id: table.id, revision: table.revision })
        .from(table).where(executing).orderBy(table.id);
      const result: MekaSubmitRecoveryResult = { recoveredCount: 0, unrecoverableRunIds: [] };
      // Keep one payload in memory at a time. Each write independently checks
      // the original revision so a changed run cannot be recovered over.
      for (const { id, revision } of interrupted) {
        const expected = and(eq(table.id, id), eq(table.revision, revision), executing);
        const row = await db.select({ payloadJson: table.payloadJson }).from(table).where(expected).get();
        if (!row) continue;
        const payloadJson = recoverMekaSubmitPayload(row.payloadJson, revision + 1, now);
        if (payloadJson === undefined) {
          result.unrecoverableRunIds.push(id);
          continue;
        }
        const updated = await db.update(table).set({
          status: 'outcome_unknown',
          updatedAt: now,
          revision: revision + 1,
          payloadJson,
        }).where(expected).run();
        result.recoveredCount += updated.changes;
      }
      return result;
    },
  };
}
