import { vi } from 'vitest';
import {
  buildMekaRemoteTaskSlotKey, getMekaRemoteCommandSpec, isMekaRemoteTaskActive,
  type MekaRemoteTaskBridge, type MekaRemoteTaskDispatchInput, type MekaRemoteTaskEvent,
  type MekaRemoteTaskRecord,
} from '../../../../../shared/meka-remote-tasks';

export function mekaTaskRecord<State extends MekaRemoteTaskRecord['state'] = 'running'>(
  input: MekaRemoteTaskDispatchInput, patch: Omit<Partial<MekaRemoteTaskRecord>, 'state'> & { state?: State } = {},
): MekaRemoteTaskRecord & { state: State } {
  const spec = getMekaRemoteCommandSpec(input.commandId);
  const state = patch.state ?? 'running';
  const clientId = input.clientId;
  if (!clientId) throw new Error('Expected a workspace task with a client ID');
  return {
    commandId: input.commandId, workspaceId: input.workspaceId ?? null, clientId,
    slotKey: buildMekaRemoteTaskSlotKey({ ...input, clientId }), taskId: input.commandId + '-1',
    executionClass: spec.executionClass, ui: spec.ui, cancellable: spec.cancellable,
    titleZh: spec.titleZh, descriptionZh: spec.descriptionZh, cancelDisabledReasonZh: spec.cancelDisabledReasonZh ?? null,
    state, result: null, progress: null, errorCode: null, errorZh: null, exitCode: null,
    createdAt: 1, startedAt: 2, cancelRequestedAt: null, finishedAt: isMekaRemoteTaskActive(state) ? null : 3,
    lastLogSeq: 0, logsTruncated: false, requestedBy: null, requestedByPersonId: null, ...patch,
  } as MekaRemoteTaskRecord & { state: State };
}

export function createMekaRemoteTaskFixture() {
  const listeners = new Set<(event: MekaRemoteTaskEvent) => void>();
  const bridge = {
    onMekaTaskEvent: vi.fn<MekaRemoteTaskBridge['onMekaTaskEvent']>((handler) => {
      listeners.add(handler);
      return () => { listeners.delete(handler); };
    }),
    mekaTaskSubscribe: vi.fn<MekaRemoteTaskBridge['mekaTaskSubscribe']>(async () => {}),
    mekaTaskUnsubscribe: vi.fn<MekaRemoteTaskBridge['mekaTaskUnsubscribe']>(async () => {}),
    mekaTaskDispatch: vi.fn<MekaRemoteTaskBridge['mekaTaskDispatch']>(async (input) => ({
      task: mekaTaskRecord(input, { state: 'succeeded' }), attached: false,
    })),
    mekaTaskDetail: vi.fn<MekaRemoteTaskBridge['mekaTaskDetail']>(),
    mekaTaskCancel: vi.fn<MekaRemoteTaskBridge['mekaTaskCancel']>(),
    mekaTaskLogs: vi.fn<MekaRemoteTaskBridge['mekaTaskLogs']>(async ({ taskId, afterSeq }) => ({
      taskId, entries: [], nextSeq: afterSeq ?? 0, truncated: false, state: 'running',
    })),
  };
  return {
    bridge,
    push(event: MekaRemoteTaskEvent) { for (const handler of listeners) handler(event); },
    clear() { listeners.clear(); },
  };
}
