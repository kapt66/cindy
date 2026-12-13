import { expect, it, vi } from 'vitest';
import { MekaLocalCheckExecutions } from '../mekaLocalCheckExecutions';

const plugin = 'meka-workspace';
const scheduleId = 'managed-schedule';
const sessionId = 'scheduled-dialogue';
const first = { runId: 'review-one', revision: 7 };
const second = { runId: 'review-two', revision: 2 };
const fired = { id: 'schedule-run', firedAt: 100 };
const managedKey = 'local_check' as const;

function fixture() {
  const publish = vi.fn();
  const tracker = new MekaLocalCheckExecutions(publish, () => 'P4 is unavailable', () => 200);
  const deps = { assertCurrent: vi.fn(), open: vi.fn(() => true), stop: vi.fn(async (_id: string, current: () => boolean) => {
    if (current()) tracker.onUserStop(sessionId);
  }) };
  const start = (review = first) => {
    tracker.track(plugin, scheduleId, review, fired);
    tracker.onSchedulerEvent({ type: 'session-bound', scheduleId, runId: fired.id, sessionId });
  };
  return { publish, tracker, deps, start };
}

it('pushes queue and scheduled session binding before the Agent claims the review', async () => {
  const { tracker, publish, start, deps } = fixture();
  tracker.track(plugin, scheduleId, first);
  start();
  expect(publish.mock.calls.map(([, execution]) => execution)).toEqual([
    { reviewRunId: first.runId, revision: 7, state: 'queued' },
    { reviewRunId: first.runId, revision: 7, state: 'starting', scheduleRunId: fired.id, startedAt: 100 },
    { reviewRunId: first.runId, revision: 7, state: 'starting', scheduleRunId: fired.id, startedAt: 100, sessionId },
  ]);
  expect(tracker.confirm(plugin, first.runId, 8, 'foreign-session')).toBe(false);
  expect(tracker.confirm(plugin, first.runId, 8, sessionId)).toBe(true);
  await expect(tracker.request(plugin, { managedKey, action: 'list_local_check_executions' }, deps))
    .resolves.toMatchObject({ executions: [{ state: 'running', revision: 7, sessionId }] });
  await expect(tracker.request('other-install', { managedKey, action: 'list_local_check_executions' }, deps))
    .resolves.toEqual({ executions: [] });
});

it.each([undefined, true] as const)('keeps scheduler failure distinct from an explicit abort (%s)', aborted => {
  const { tracker, publish, start } = fixture();
  start();
  tracker.onSchedulerEvent({ type: 'failed', scheduleId, runId: fired.id, error: 'aborted', aborted });
  expect(publish.mock.lastCall?.[1]).toMatchObject(aborted
    ? { state: 'paused_by_user', finishedAt: 200, sessionId }
    : { state: 'failed', errorMessage: 'P4 is unavailable', finishedAt: 200, sessionId });
  if (aborted) expect(publish.mock.lastCall?.[1]).not.toHaveProperty('errorMessage');
});

it('rejects foreign sessions and scopes stop to the matching current automation attempt', async () => {
  const { tracker, deps, publish, start } = fixture();
  start();
  start(second);
  await expect(tracker.request(plugin, { managedKey, action: 'open_local_check_session', sessionId: 'other' }, deps))
    .rejects.toThrow('PERMISSION_DENIED');
  await expect(tracker.request('other-install', { managedKey, action: 'open_local_check_session', sessionId }, deps))
    .rejects.toThrow('PERMISSION_DENIED');
  expect(deps.open).not.toHaveBeenCalled();
  await expect(tracker.request(plugin, { managedKey, action: 'open_local_check_session', sessionId }, deps))
    .resolves.toEqual({ opened: true, sessionId });
  const stop = { managedKey, action: 'stop_local_check_session', sessionId, reviewRunId: first.runId } as const;
  await expect(tracker.request(plugin, { ...stop, reviewRunId: 'other' }, deps)).rejects.toThrow('PERMISSION_DENIED');
  expect(deps.stop).not.toHaveBeenCalled();
  await expect(tracker.request(plugin, stop, deps)).resolves.toEqual({ stopped: true, stopKind: 'manual_stop' });
  expect(publish.mock.calls.slice(-2).map(([, row]) => [row.reviewRunId, row.state])).toEqual([
    [first.runId, 'paused_by_user'], [second.runId, 'paused_by_user'],
  ]);
  const calls = publish.mock.calls.length;
  tracker.onSchedulerEvent({ type: 'failed', scheduleId, runId: fired.id, error: 'late exception' });
  expect(publish).toHaveBeenCalledTimes(calls);
  tracker.clear();
  await expect(tracker.request(plugin, { managedKey, action: 'open_local_check_session', sessionId }, deps)).rejects.toThrow('PERMISSION_DENIED');
});
