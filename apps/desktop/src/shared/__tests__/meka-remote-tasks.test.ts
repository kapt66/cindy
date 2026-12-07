import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildMekaRemoteTaskSlotKey, buildMekaVcsFileCommandTargetKey, createInitialMekaWorkspaceTaskState, getMekaRemoteCommandSpec,
  isMekaRemoteCommandId, isMekaRemoteTaskRecord, listMekaRemoteCommandSpecs, MEKA_REMOTE_COMMAND_IDS, MEKA_REMOTE_TASK_ROUTES,
  parseMekaRemoteTaskStreamMessage, planMekaCommandButtonClick, reduceMekaWorkspaceTaskState,
  shouldAutoCloseMekaTaskDialog, type MekaRemoteTaskRecord, type MekaRemoteTaskState,
} from '../meka-remote-tasks';

// 测试价值（unit，PSB transport §3–4）：公开 parser/reducer 消费实际线缆 DTO。
// 旧观看端与 VCS 分支测试未覆盖统一状态。最小失败输入为重复点击、断线、迟到受理或非法帧。
function mekaTask(executionClass: 'long' | 'short', state: MekaRemoteTaskState = 'running'): MekaRemoteTaskRecord {
  const commandId = executionClass === 'long' ? 'session.start' : 'workspace.vcs.fetch';
  return {
    ...getMekaRemoteCommandSpec(commandId), taskId: 'task-1', commandId,
    clientId: 'client-1', workspaceId: 'workspace-1',
    slotKey: buildMekaRemoteTaskSlotKey({ commandId, clientId: 'client-1', workspaceId: 'workspace-1' }),
    state, progress: null, result: null, errorCode: null, errorZh: null,
    cancelDisabledReasonZh: null, exitCode: null, createdAt: 1, startedAt: 1, cancelRequestedAt: null,
    finishedAt: ['queued', 'running', 'cancelling'].includes(state) ? null : 2,
    lastLogSeq: 0, logsTruncated: false, requestedBy: null, requestedByPersonId: null,
  };
}

describe('Meka workspace task wire and state', () => {
  it('serializes the same UTF-8 catalog response as PSB', () => {
    // Wave 4C: Digest of the actual PSB listRemoteCommandSpecs() catalog envelope.
    // The command count alone misses policy, field ordering, and UTF-8 drift.
    const bytes = Buffer.from(JSON.stringify({ data: { commands: listMekaRemoteCommandSpecs() } }), 'utf8');
    expect(bytes.byteLength).toBe(25_167);
    expect(createHash('sha256').update(bytes).digest('hex'))
      .toBe('2a6409297c0b3b97133232a4a3353fa8563bc01f5dcdba419a656c5e59681f51');
  });

  it('matches PSB file task keys for path aliases, sorted selections and confirmed variants', () => {
    const repositoryId = 'git:项目';
    const mekaPaths = ['Assets/B,C', 'Assets/A'];
    expect(buildMekaVcsFileCommandTargetKey({ repositoryId })).toBe('git:项目:');
    expect(buildMekaVcsFileCommandTargetKey({ repositoryId, paths: [], path: 'Assets/A' })).toBe('git:项目:Assets/A');
    expect(buildMekaVcsFileCommandTargetKey({ repositoryId, paths: ['Assets/A'], path: 'other' })).toBe('git:项目:Assets/A');
    expect(buildMekaVcsFileCommandTargetKey({ repositoryId, paths: mekaPaths })).toBe('["git:项目",["Assets/A","Assets/B,C"],null,null]');
    expect(mekaPaths).toEqual(['Assets/B,C', 'Assets/A']);
    expect(buildMekaVcsFileCommandTargetKey({ repositoryId, path: 'Assets/A', action: 'restore', expectedFingerprint: 'proof' }))
      .toBe('["git:项目",["Assets/A"],"restore","proof"]');
  });

  it('accepts the 51 PSB commands and round-trips observations through the Cindy routes and JSON parser', () => {
    expect(MEKA_REMOTE_COMMAND_IDS).toHaveLength(51);
    expect(isMekaRemoteCommandId('constructor')).toBe(false);
    expect(MEKA_REMOTE_TASK_ROUTES.logs('task-1')).toBe('/api/cindy/remote/tasks/task-1/logs');
    const task = mekaTask('long');
    for (const frame of [
      { type: 'task.snapshot', tasks: [task] },
      { type: 'task.updated', task },
      { type: 'task.settled', task: mekaTask('long', 'succeeded') },
      { type: 'task.log', taskId: task.taskId, entries: [{ seq: 1, ts: 2, text: 'ready', stream: 'stdout' }], truncated: false },
      { type: 'task.error', code: 'FORBIDDEN', messageZh: '无权查看' },
    ]) {
      expect(parseMekaRemoteTaskStreamMessage(JSON.stringify(frame))).toEqual(frame);
    }
    expect(parseMekaRemoteTaskStreamMessage({ type: 'task.settled', task })).toBeNull();
    expect(parseMekaRemoteTaskStreamMessage({ type: 'task.snapshot', tasks: [task, task] })).toBeNull();
    expect(isMekaRemoteTaskRecord({ ...task, state: 'cancelled' })).toBe(false);
    const short = mekaTask('short');
    expect(isMekaRemoteTaskRecord({ ...short, ui: { ...short.ui, showWindow: true } })).toBe(false);
  });

  it.each(['short', 'long'] as const)('handles the %s command without dispatching an active slot twice', (kind) => {
    const task = mekaTask(kind);
    const seed = createInitialMekaWorkspaceTaskState();
    expect(planMekaCommandButtonClick(seed, task)).toEqual({ effect: 'dispatch' });
    const active = reduceMekaWorkspaceTaskState(seed, { type: 'taskDispatched', task });
    expect(active.openDialogTaskId).toBe(kind === 'long' ? task.taskId : null);
    const closed = reduceMekaWorkspaceTaskState(active, { type: 'closeDialog' });
    expect(closed.tasksById[task.taskId]).toEqual(task);
    const plan = planMekaCommandButtonClick(closed, task);
    expect(plan).toEqual(kind === 'long' ? { effect: 'open-dialog', taskId: task.taskId } : { effect: 'noop' });
    expect(reduceMekaWorkspaceTaskState(closed, { type: 'openDialog', taskId: task.taskId }).openDialogTaskId)
      .toBe(kind === 'long' ? task.taskId : null);
  });

  it.each(['succeeded', 'failed', 'cancelled', 'timed_out', 'disconnected'] as const)(
    'auto-closes only an untouched successful task with the matching policy (%s)',
    (outcome) => {
      const task = mekaTask('long', outcome);
      const state = reduceMekaWorkspaceTaskState(createInitialMekaWorkspaceTaskState(), { type: 'taskDispatched', task });
      expect(shouldAutoCloseMekaTaskDialog(state, task.taskId)).toBe(outcome === 'succeeded');
      expect(shouldAutoCloseMekaTaskDialog(state, 'another-task')).toBe(false);
      expect(shouldAutoCloseMekaTaskDialog(
        reduceMekaWorkspaceTaskState(state, { type: 'markDialogUserInteracted' }), task.taskId,
      )).toBe(false);
    },
  );

  it('merges overlapped HTTP and stream logs and preserves the terminal receipt when an active update arrives late', () => {
    const task = mekaTask('long');
    let state = reduceMekaWorkspaceTaskState(createInitialMekaWorkspaceTaskState(), { type: 'taskDispatched', task });
    const log = (seq: number, text: string) => ({ seq, ts: seq, stream: 'stdout' as const, text });
    state = reduceMekaWorkspaceTaskState(state, {
      type: 'taskLogsAppended', taskId: task.taskId, entries: [log(2, 'actual')],
    });
    state = reduceMekaWorkspaceTaskState(state, {
      type: 'taskLogsAppended', taskId: task.taskId, entries: [log(1, 'first'), log(2, 'duplicate')],
    });
    expect(state.logsByTaskId[task.taskId]).toEqual({
      entries: [log(1, 'first'), log(2, 'actual')], lastSeq: 2, truncated: false,
    });
    const reconnecting = reduceMekaWorkspaceTaskState(state, { type: 'connectionStateChanged', next: 'reconnecting' });
    expect(reconnecting).toEqual({ ...state, connectionState: 'reconnecting' });
    const settled = reduceMekaWorkspaceTaskState(reconnecting, { type: 'taskSettled', task: mekaTask('long', 'succeeded') });
    expect(reduceMekaWorkspaceTaskState(settled, { type: 'taskUpdated', task }).tasksById[task.taskId]?.state)
      .toBe('succeeded');
  });
});
