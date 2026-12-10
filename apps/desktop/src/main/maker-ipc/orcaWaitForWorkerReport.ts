export interface OrcaQueuedWorkerReport {
  clientId: string;
  text: string;
}

export type OrcaCancelQueuedReportResult = 'cancelled' | 'retry' | 'fatal';

export interface OrcaWorkerSnapshot {
  status: string;
  sessionStatus: string;
  idleMs: number | null;
  isWorking: boolean;
  queuedCount: number;
  result: string;
}

export interface OrcaWaitForWorkerReportDeps {
  listQueuedReports: (workerSessionId: string) => OrcaQueuedWorkerReport[];
  cancelQueuedReport: (clientId: string) => Promise<OrcaCancelQueuedReportResult>;
  readWorkerSettled: () => Promise<{ isWorking: boolean; queuedCount: number }>;
  readWorkerSnapshot: () => Promise<OrcaWorkerSnapshot>;
  isTurnActive?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export type OrcaWaitForWorkerReportOutcome =
  | {
      ok: true;
      outcome: 'reported';
      text: string;
      clientId: string;
      waitedMs: number;
    }
  | {
      ok: true;
      outcome: 'already_delivered' | 'turn_ended' | 'timeout';
      waitedMs: number;
      snapshot: OrcaWorkerSnapshot;
    }
  | { ok: false; errorCode: string; message: string };

export const ORCA_WAIT_FOR_WORKER_DEFAULT_TIMEOUT_MS = 300_000;
export const ORCA_WAIT_FOR_WORKER_MAX_TIMEOUT_MS = 540_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_STATUS_INTERVAL_MS = 750;
const SETTLED_STREAK_TO_RETURN = 2;

export async function waitForWorkerReportFromQueue(
  deps: OrcaWaitForWorkerReportDeps,
  options: {
    workerSessionId: string;
    timeoutMs: number;
    pollIntervalMs?: number;
    statusIntervalMs?: number;
  },
): Promise<OrcaWaitForWorkerReportOutcome> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const statusIntervalMs = Math.max(
    pollIntervalMs,
    options.statusIntervalMs ?? DEFAULT_STATUS_INTERVAL_MS,
  );
  const timeoutMs = Math.max(0, options.timeoutMs);
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let nextStatusAt = startedAt;
  let settledStreak = 0;

  const snapshotOutcome = async (
    outcome: 'already_delivered' | 'turn_ended' | 'timeout',
  ): Promise<OrcaWaitForWorkerReportOutcome> => ({
    ok: true,
    outcome,
    waitedMs: now() - startedAt,
    snapshot: await deps.readWorkerSnapshot(),
  });

  for (;;) {
    if (deps.isTurnActive && !deps.isTurnActive()) {
      return snapshotOutcome('turn_ended');
    }

    const report = deps.listQueuedReports(options.workerSessionId)[0];
    if (report) {
      const cancelled = await deps.cancelQueuedReport(report.clientId);
      if (cancelled === 'cancelled') {
        return {
          ok: true,
          outcome: 'reported',
          text: report.text,
          clientId: report.clientId,
          waitedMs: now() - startedAt,
        };
      }
      if (cancelled === 'fatal') {
        return { ok: false, errorCode: 'QUEUE_UNAVAILABLE', message: 'lead 输入队列当前不可用' };
      }
    }

    if (now() >= nextStatusAt) {
      nextStatusAt = now() + statusIntervalMs;
      const settled = await deps.readWorkerSettled();
      if (!settled.isWorking && settled.queuedCount === 0) {
        settledStreak += 1;
        if (settledStreak >= SETTLED_STREAK_TO_RETURN) {
          return snapshotOutcome('already_delivered');
        }
      } else {
        settledStreak = 0;
      }
    }

    if (now() >= deadline) {
      return snapshotOutcome('timeout');
    }
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - now())));
  }
}
