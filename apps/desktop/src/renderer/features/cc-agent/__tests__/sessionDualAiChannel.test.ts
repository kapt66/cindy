import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';
import { readSessionDiscussionMode } from '../../../../shared/sessionDiscussionMode';

const source = readFileSync(new URL('../CCAgentSessionView.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function section(start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`Session send code not found: ${start}`);
  return source.slice(from, to);
}

const confirm = section('const confirmAgentDiscussion = useCallback(', '\n  const handleWorkingDirChange');
const capture = section('const discussionCurrent = () => isDiscussionCurrent(discussionScope);',
  "if (sessionId && discussionBridge && discussion === 'group')");
const post = section("if (sessionId && discussionBridge && discussion === 'group')", '\n      const deliveryMode = opts');
const dispatch = section('const latestAdmission = collabSendState.current;', '\n    },\n    [\n      maybeDispatchDesktopSlashCommand,');
const code = transpileModule(`(async () => {
  ${confirm}
  ${capture}
  ${post}
  if (!await agentDiscussionStillCurrent()) return false;
  ${dispatch}
})()`, { compilerOptions: { target: ScriptTarget.ES2022 } }).outputText;

type DiscussionMode = 'group' | 'agent' | 'legacy';

function submit({
  deliveryMode = 'queue', dualCollab = false, readOnly = false, fromComposer = true,
  discussionEnabled = true, initialMode = 'agent', refreshMode = async () => initialMode ?? undefined,
  localSingleMode, groupChannel = localSingleMode !== undefined, expectedMode = 'agent', deviceId, message = 'Follow up', beforeEnqueue,
}: {
  deliveryMode?: 'queue' | 'steer';
  dualCollab?: boolean;
  readOnly?: boolean;
  fromComposer?: boolean;
  discussionEnabled?: boolean;
  initialMode?: DiscussionMode | null;
  refreshMode?: () => Promise<DiscussionMode | undefined>;
  localSingleMode?: 'group' | 'agent';
  groupChannel?: boolean;
  expectedMode?: 'group' | 'agent';
  deviceId?: string;
  message?: string;
  beforeEnqueue?: () => Promise<boolean>;
} = {}) {
  const sendMessage = vi.fn(async (..._args: unknown[]) => true);
  const steerMessage = vi.fn(async (..._args: unknown[]) => true);
  const admission = { dualCollab, groupChannel, localSingleMode, aiCollabReadOnly: readOnly };
  const post = vi.fn(async () => ({ kind: 'human_chat', messageId: 'posted' }));
  const invoke = vi.fn(async () => ({ kind: 'human_chat', messageId: 'posted' }));
  const toast = { error: vi.fn() };
  const scope = { sessionId: 'task', enabled: discussionEnabled, current: true, readAiAdmission: () => admission };
  const refreshDiscussion = vi.fn(refreshMode);
  const result: Promise<boolean> = runInNewContext(code, {
    useCallback: (fn: unknown) => fn, isDiscussionCurrent: () => scope.current, readSessionDiscussionMode,
    collabSendState: { current: admission }, discussionScope: scope, discussionEnabled,
    getDiscussionMode: () => initialMode ?? undefined, refreshDiscussion,
    sessionId: scope.sessionId, session: { workingDir: '/work' },
    discussionBridge: { post }, discussionDeviceId: deviceId,
    window: { electronAPI: { deviceLink: { invoke } } }, SESSION_DISCUSSION_IPC: { post: 'maker:discussion:post' },
    executorRoleName: 'AI', mentionsTeamExecutor: (text: string) => text.includes('@AI'),
    i18n: { language: 'en' }, crypto: { randomUUID: () => 'post-id' },
    message, model: 'model', effort: 'medium', permissionMode: 'ask', files: [], mentions: [],
    opts: { fromComposer, expectedDiscussionMode: expectedMode, beforeEnqueue }, deliveryMode, sendMessage, steerMessage,
    t: (key: string) => key, toast, exclusiveAiNotice: 'Read only',
    botChatIdentity: null, vendorAuthBeforeEnqueue: undefined, recordRebalance: undefined, orcaLeadVendorOptions: undefined,
    readSendFollowCancelGeneration: () => 0, requestFollowLatest: vi.fn(),
    dispatchDeferredUiAssignment: async () => {},
  });
  return { result, sendMessage, steerMessage, post, invoke, toast, admission, scope, refreshDiscussion };
}

it.each(['queue', 'steer'] as const)('sends explicit dual AI intent through the %s path when persisted mode is group', async deliveryMode => {
  const submission = submit({ deliveryMode, dualCollab: true, initialMode: 'group' });
  expect(await submission.result).toBe(true);
  const dispatch = deliveryMode === 'queue' ? submission.sendMessage : submission.steerMessage;
  expect(dispatch).toHaveBeenCalledOnce();
  expect(dispatch.mock.calls[0]?.[7]).toMatchObject({ explicitDualAiChannel: true });
});

it('omits the channel flag outside the dual AI composer and rejects a single-pane mode change', async () => {
  const singlePane = submit();
  expect(await singlePane.result).toBe(true);
  expect(singlePane.sendMessage.mock.calls[0]?.[7]).not.toHaveProperty('explicitDualAiChannel');
  const quickSend = submit({ dualCollab: true, fromComposer: false });
  expect(await quickSend.result).toBe(true);
  expect(quickSend.sendMessage.mock.calls[0]?.[7]).not.toHaveProperty('explicitDualAiChannel');
  const mode = Promise.withResolvers<'group'>();
  const switching = submit({ refreshMode: () => mode.promise });
  switching.admission.dualCollab = true;
  mode.resolve('group');
  expect(await switching.result).toBe(false);
  expect(switching.sendMessage).not.toHaveBeenCalled();
});

it.each([
  { initialMode: 'legacy', discussionEnabled: true },
  { initialMode: 'legacy', discussionEnabled: false },
] as const)('preserves ordinary sends for an unsupported discussion channel (%j)', async options => {
  const submission = submit({ ...options, dualCollab: true });
  expect(await submission.result).toBe(true);
  expect(submission.sendMessage).toHaveBeenCalledOnce();
  expect(submission.sendMessage.mock.calls[0]?.[7]).not.toHaveProperty('explicitDualAiChannel');
  expect(submission.refreshDiscussion).toHaveBeenCalledTimes(options.discussionEnabled ? 1 : 0);
});

it('uses the latest layout after the initial mode read and abandons a stale session scope', async () => {
  const mode = Promise.withResolvers<'agent'>();
  const switching = submit({ dualCollab: true, initialMode: null, refreshMode: () => mode.promise });
  switching.admission.dualCollab = false;
  mode.resolve('agent');
  expect(await switching.result).toBe(true);
  expect(switching.sendMessage.mock.calls[0]?.[7]).not.toHaveProperty('explicitDualAiChannel');

  const staleMode = Promise.withResolvers<'group'>();
  const stale = submit({ dualCollab: true, initialMode: null, refreshMode: () => staleMode.promise });
  stale.scope.current = false;
  staleMode.resolve('group');
  expect(await stale.result).toBe(false);
  expect(stale.refreshDiscussion).toHaveBeenCalledOnce();
  expect(stale.sendMessage).not.toHaveBeenCalled();
});

it('blocks an exclusive guest and drops dual AI sends when the layout changes during mode confirmation', async () => {
  const guest = submit({ dualCollab: true, readOnly: true, initialMode: 'group' });
  expect(await guest.result).toBe(false);
  expect(guest.sendMessage).not.toHaveBeenCalled();
  const mode = Promise.withResolvers<'group'>();
  const switching = submit({ dualCollab: true, initialMode: 'group', refreshMode: () => mode.promise });
  switching.admission.dualCollab = false;
  mode.resolve('group');
  expect(await switching.result).toBe(false);
  expect(switching.sendMessage).not.toHaveBeenCalled();
});

it.each([
  { deliveryMode: 'queue', deviceId: undefined },
  { deliveryMode: 'steer', deviceId: 'shared-device' },
] as const)('sends single-pane AI through $deliveryMode with a persisted group mode (device=$deviceId)', async ({ deliveryMode, deviceId }) => {
  const submission = submit({ deliveryMode, deviceId, localSingleMode: 'agent', initialMode: 'group' });
  expect(await submission.result).toBe(true);
  const dispatch = deliveryMode === 'queue' ? submission.sendMessage : submission.steerMessage;
  expect(dispatch.mock.calls[0]?.[7]).toMatchObject({ explicitDualAiChannel: true });
  expect(submission.post).not.toHaveBeenCalled();
});

it.each([false, true])('posts ordinary chat to the group channel while the host is in AI mode (exclusive=%s)', async readOnly => {
  const submission = submit({ readOnly, localSingleMode: 'group', expectedMode: 'group', deviceId: 'shared-device' });
  expect(await submission.result).toBe(true);
  expect(submission.invoke).toHaveBeenCalledExactlyOnceWith('shared-device', 'maker:discussion:post', [
    'task', { clientId: 'post-id', text: 'Follow up', channel: 'group' },
  ]);
  expect(submission.sendMessage).not.toHaveBeenCalled();
});

it('posts the host’s local group chat even while the persisted mode is AI', async () => {
  const submission = submit({ localSingleMode: 'group', expectedMode: 'group' });
  expect(await submission.result).toBe(true);
  expect(submission.post).toHaveBeenCalledExactlyOnceWith('task', { clientId: 'post-id', text: 'Follow up', channel: 'group' });
});

it('blocks AI submission from an exclusive guest’s single-pane AI view', async () => {
  const submission = submit({ readOnly: true, localSingleMode: 'agent', initialMode: 'group' });
  expect(await submission.result).toBe(false);
  expect(submission.toast.error).toHaveBeenCalledExactlyOnceWith('Read only');
  expect(submission.sendMessage).not.toHaveBeenCalled();
  expect(submission.post).not.toHaveBeenCalled();
});

it('blocks an exclusive guest’s @AI message even in the local group view', async () => {
  const submission = submit({ readOnly: true, localSingleMode: 'group', expectedMode: 'group', message: '@AI run this' });
  expect(await submission.result).toBe(false);
  expect(submission.toast.error).toHaveBeenCalledExactlyOnceWith('sessionCollab.exclusiveMention');
  expect(submission.post).not.toHaveBeenCalled();
  expect(submission.sendMessage).not.toHaveBeenCalled();
});

it('does not retarget an in-flight group message when a guest changes their view', async () => {
  const beforeEnqueue = Promise.withResolvers<boolean>();
  const submission = submit({ localSingleMode: 'group', expectedMode: 'group', beforeEnqueue: () => beforeEnqueue.promise });
  submission.admission.localSingleMode = 'agent';
  beforeEnqueue.resolve(true);
  expect(await submission.result).toBe(false);
  expect(submission.post).not.toHaveBeenCalled();
  expect(submission.sendMessage).not.toHaveBeenCalled();
});

it('preserves inferred route for the older group composer and ordinary sending for an unsupported host', async () => {
  const group = submit({ initialMode: 'group', expectedMode: 'group' });
  expect(await group.result).toBe(true);
  expect(group.post).toHaveBeenCalledExactlyOnceWith('task', { clientId: 'post-id', text: 'Follow up', expectedMode: 'group' });
  const legacy = submit({ localSingleMode: 'group', initialMode: 'legacy' });
  expect(await legacy.result).toBe(true);
  expect(legacy.sendMessage.mock.calls[0]?.[7]).not.toHaveProperty('explicitDualAiChannel');
  expect(legacy.post).not.toHaveBeenCalled();
});
