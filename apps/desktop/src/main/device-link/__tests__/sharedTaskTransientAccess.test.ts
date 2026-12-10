import { SHARED_TASK_DISCUSSION_MODE_CAPABILITY, sharedTaskGuestPeer } from '@cindy/device-link';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { getDeviceLinkInvokeContext } from '../invoke-context';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_OAUTH_CHANNEL, PROTOCOL_VERSION, SHARED_TASK_CAPABILITY, type LinkAcceptPayload, type OutboundSendGuard, type SharedTaskDetail } from '@cindy/device-link';

vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp/cindy-test/app', getPath: () => '/tmp/cindy-test', getVersion: () => 'test' },
  powerSaveBlocker: { start: () => 0, stop: () => {}, isStarted: () => false },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
}));
vi.mock('../settings-store.desktop', () => ({
  readDeviceLinkSettings: () => ({ remoteControlEnabled: true, revokedControllers: [] }),
}));

import { __testing, forgetControllerInvokeState, handleControllerOffline, purgeRevokedController, runInvoke, wireInboundDispatch } from '../dispatch.desktop';
import { __testing as registry } from '../invoke-registry';
import { SharedTaskHost } from '../sharedTaskHost';
import {
  captureSharedTaskPeer, invalidateSharedTaskCollabAccess, setSharedTaskCollabAccessModeReader, setSharedTaskDispatchHost,
} from '../sharedTaskDispatch';
import { getKnownControllerIds } from '../subscriptions';
import type { CollabAccessMode } from '../../../shared/sessionDiscussionMode';
import type { SharedTaskJournalEntry } from '../../localDb/sharedTasks';
import * as pluginOauthRuntime from '../../plugin-oauth/runtime';
import { tapWindowBroadcast } from '../broadcast-tap';
import { readBotAuthorizationCard } from '../../../shared/botAuthorization';
import { createSharedMekaReview, readSharedMekaReviewProxy, SHARED_MEKA_REVIEW_PROXY_OP } from '../../mcp-apps/sharedMekaReview';
import { createMekaReviewSubmitService } from '../../meka-psb/mekaReviewSubmitService';
import { canUseSharedTaskMekaReview } from '../sharedTaskDispatch';
import { MCP_APPS_INVOKE } from '@cindy/maker-shared/mcp-apps';

const peer = sharedTaskGuestPeer('sharedTask', 'member', 'phone');
const read = { channel: 'local-db:messages:list', args: ['task'] };
const subscribe = { channel: 'device-link:subscribe', args: [{ topics: ['session:task'] }] };
let detail: SharedTaskDetail;
let host: SharedTaskHost;
const api = { create: vi.fn(), list: vi.fn(), get: vi.fn(), invite: vi.fn(), join: vi.fn(), remove: vi.fn(), leave: vi.fn(), close: vi.fn() };

function client() {
  let generation = 0;
  let accepted: string | undefined;
  type Frame = [dst: string, channel: string, payload: unknown, ownerStamp?: unknown, guard?: OutboundSendGuard];
  const queued: Frame[] = [];
  return {
    queued,
    getStatus: vi.fn(() => 'online'), getConnectionEpoch: vi.fn(() => 1), getPeerLinkGeneration: vi.fn(() => generation),
    getReliableSendQueueDepth: vi.fn(() => 0), canSendPush: vi.fn(() => true),
    sendPush: vi.fn((...frame: Frame) => { queued.push(frame); }),
    scrubUnauthorizedPending: vi.fn(() => {
      for (let index = queued.length - 1; index >= 0; --index) {
        if (queued[index][4]?.isAuthorized() === false) queued.splice(index, 1);
      }
    }),
    drainWire: () => queued.splice(0).filter(frame => frame[4]?.isAuthorized() !== false),
    sendInvokeResult: vi.fn(),
    sendLinkAccept: vi.fn((_peer: string, requestId: string, _payload: LinkAcceptPayload) => {
      if (requestId === accepted) return true;
      accepted = requestId;
      generation += 1;
      return false;
    }),
    closeLink: vi.fn(), onFrame: vi.fn(), onInboundPeerReleased: vi.fn(() => () => {}),
  };
}

function openSharedTask(transport: ReturnType<typeof client>, requestId: string, supportsDiscussion: boolean) {
  __testing.handleLinkOpen(transport as never, peer, requestId, {
    controllerName: 'Guest', protocolVersion: PROTOCOL_VERSION, appVersion: 'test',
    capabilities: [SHARED_TASK_CAPABILITY, ...(supportsDiscussion ? [SHARED_TASK_DISCUSSION_MODE_CAPABILITY] : [])],
  }, 0, true);
}

beforeEach(async () => {
  __testing.reset();
  registry.reset();
  for (const fn of Object.values(api)) fn.mockReset();
  detail = {
    sharedTaskId: 'sharedTask', sessionId: 'task', ownerAccountId: 'owner', hostDeviceId: 'desktop',
    revision: 1, status: 'active', title: 'Task',
    guests: [{ memberId: 'member', accountId: 'guest', deviceIds: ['phone'], version: 1 }], memberLabels: [],
  };
  api.get.mockImplementation(async () => structuredClone(detail));
  let entry: SharedTaskJournalEntry | undefined;
  host = new SharedTaskHost({
    api, ownerAccountId: 'owner', hostDeviceId: 'desktop', isCurrent: () => true,
    readSession: async (id) => ({ id, title: 'Task', status: 'active' }), revoke: vi.fn(), changed: vi.fn(),
    journal: {
      latest: async () => entry ? [entry] : [],
      recordAuthority: async (snapshot) => {
        entry = { sharedTaskId: 'sharedTask', sessionId: 'task', terminal: snapshot.status === 'closed', snapshot };
        return true;
      },
      close: async () => { entry = { sharedTaskId: 'sharedTask', sessionId: 'task', terminal: true, snapshot: null }; },
    },
  });
  setSharedTaskDispatchHost(host);
  await host.refresh('sharedTask');
});
afterEach(() => {
  __testing.reset(); registry.reset(); setSharedTaskDispatchHost(null); setSharedTaskCollabAccessModeReader();
});

function accessModeFixture(transport: ReturnType<typeof client>) {
  let mode: CollabAccessMode = 'free';
  setSharedTaskCollabAccessModeReader(sessionId => sessionId === 'task' ? mode : undefined);
  const source = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
  const start = source.indexOf('function guardSharedTaskDelivery(');
  const end = source.indexOf('export function initDeviceLinkService(', start);
  const { outputText } = transpileModule(source.slice(start, end).replace('export function', 'function'), {
    compilerOptions: { target: ScriptTarget.ES2022 },
  });
  const facade = Object.assign(transport, { getPeerLinkSnapshots: () => [] });
  const wired = runInNewContext(outputText + '\n({ revokeSharedTaskPeersForSession, guardSharedTaskDelivery });', {
    captureSharedTaskPeer, invalidateSharedTaskCollabAccess, tryGetSharedTaskHost: () => host, getKnownControllerIds,
    client: facade, parseSharedTaskPeer, purgeRevokedController, forgetControllerInvokeState,
  }) as { revokeSharedTaskPeersForSession(sessionId: string): void; guardSharedTaskDelivery(target: typeof facade): typeof facade };
  return { setMode: (value: CollabAccessMode) => { mode = value; }, ...wired, facade };
}

describe('shared task temporary authority fences preserve membership', () => {
  it('routes shared review to the verified host and rechecks membership before registering the batch', async () => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    const policy = accessModeFixture(transport);
    openSharedTask(transport, 'native-review', true);
    const workspace = { sourceKind: 'main_session' as const, sessionId: 'task', sourceSessionIds: ['task'],
      psbSessionId: 'psb-task', workspaceId: 'workspace' };
    const originScope = { kind: 'remote_workspace' as const, psbSessionId: workspace.psbSessionId, workspaceId: workspace.workspaceId };
    const reviewer = { id: 'program-reviewer', name: 'Program Reviewer', email: 'reviewer@example.invalid', disciplines: ['program'] };
    const candidate = { ...workspace, targetType: 'psb_remote_git', targetKey: 'psb:workspace',
      repoKey: 'gitlab:example/repo', displayName: 'Repo', repositoryId: 'repo',
      changedFiles: [{ path: 'src/feature.ts', action: 'edit' }] };
    const run = { id: 'run-1', repoKey: candidate.repoKey, targetKey: candidate.targetKey, pipelineStage: 'collecting' };
    const beforePost = vi.fn<() => void>();
    const audit = vi.fn();
    const post = vi.fn(async () => ({ batchId: 'batch-1', runs: [{ run, attached: false }] }));
    const review = createSharedMekaReview({
      authorize: async (_id, current) => current() ? current : null,
      create: async (current, assertCanSubmit) => createMekaReviewSubmitService({
        scopeKey: () => current() ? 'owner' : null,
        readOrigin: async () => ({ projectKey: 'PSBQA', originScope }),
        collectCandidateWorkspaces: async () => ({ originSessionId: 'task', originScope, deviceId: 'desktop',
          localCandidates: [], linkedRemoteWorkspaces: [workspace] }),
        scanCandidateChanges: async () => null,
        readCandidateDiff: async () => ({ diff: '' }),
        scopeAnalyzerDeps: () => ({ loadRecentSessionSummary: async () => '', requestAuxiliaryText: async () => null }),
        notifySubmitted: () => {},
        async request(route) {
          if (route === '/api/people?discipline=program') return { items: [reviewer] };
          if (route === '/api/auto-review/candidates/resolve') {
            return { batchId: 'batch-1', projectKey: 'PSBQA', jiraKey: 'PSBQA-1', candidates: [candidate] };
          }
          expect(route).toBe('/api/auto-review/runs/batch');
          beforePost();
          await assertCanSubmit();
          return post();
        },
      }, { shared: true }),
      invoke(service, action) {
        if (action === 'availability') return service.availability({ sessionId: 'task' });
        expect(action).toBe('submit-batch');
        return service.submitBatch({ originSessionId: 'task', jiraKey: 'PSBQA-1', reviewers: [reviewer.email], items: [{
          ...candidate, targetType: 'psb_remote_git', selectedPaths: ['src/feature.ts'],
        }] });
      },
      audit,
    });
    registry.register(MCP_APPS_INVOKE, (_event, sessionId, raw) => {
      const remote = getDeviceLinkInvokeContext();
      const shared = remote?.sharedTask;
      const request = readSharedMekaReviewProxy(raw);
      if (!shared || !remote || !request || typeof sessionId !== 'string') throw new Error('test request rejected');
      return review({ ...shared.author, peer: remote.controllerDeviceId,
        isCurrent: () => canUseSharedTaskMekaReview(shared, sessionId) }, request);
    });
    const invoke = (action: string, input: object, sessionId = 'task') => runInvoke(peer, {
      channel: MCP_APPS_INVOKE, args: [sessionId, { op: SHARED_MEKA_REVIEW_PROXY_OP, action, input }],
    });
    await expect(invoke('availability', { sessionId: 'task' })).resolves.toEqual({ ok: true, result: { available: true } });
    await expect(invoke('submit-batch', { originSessionId: 'task', deviceId: 'other-device' })).resolves.toMatchObject({ ok: false });
    await expect(invoke('submit-batch', { originSessionId: 'another-task' })).resolves.toMatchObject({ ok: false });
    await expect(invoke('submit-batch', { originSessionId: 'task' }, 'another-task')).resolves.toMatchObject({ ok: false });
    await expect(invoke('submit-batch', { originSessionId: 'task' })).resolves.toMatchObject({ ok: true, result: { runs: [{ runId: 'run-1' }] } });
    expect(audit).toHaveBeenCalledWith('shared review submission completed', {
      accountId: 'guest', memberId: 'member', sharedTaskId: 'sharedTask', sessionId: 'task',
    });

    beforePost.mockImplementationOnce(() => {
      policy.setMode('exclusive');
      invalidateSharedTaskCollabAccess('task');
    });
    await expect(invoke('submit-batch', { originSessionId: 'task' })).resolves.toMatchObject({ ok: false });
    await expect(invoke('availability', { sessionId: 'task' })).resolves.toEqual({ ok: true, result: { available: false } });
    expect(post).toHaveBeenCalledOnce();
  });

  it('aborts an active shared review on current peer disconnect and ignores stale offline events', async () => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    openSharedTask(transport, 'old-review-link', true);
    const oldGeneration = transport.getPeerLinkGeneration();
    openSharedTask(transport, 'current-review-link', true);
    const started = Promise.withResolvers<void>();
    let requestSignal: AbortSignal | undefined;
    const review = createSharedMekaReview({
      authorize: async (_id, current) => current,
      create: async current => createMekaReviewSubmitService({
        scopeKey: () => current() ? 'owner' : null,
        readOrigin: async () => ({ projectKey: 'PSBQA', originScope: { kind: 'local_session' } }),
        collectCandidateWorkspaces: async () => null,
        scanCandidateChanges: async () => null,
        readCandidateDiff: async () => ({ diff: '' }),
        scopeAnalyzerDeps: () => ({ loadRecentSessionSummary: async () => '', requestAuxiliaryText: async () => null }),
        notifySubmitted: () => {},
        request: async (_route, { signal }) => new Promise<never>((_resolve, reject) => {
          requestSignal = signal;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          started.resolve();
        }),
      }, { shared: true }),
      invoke: service => service.searchJira({ requestId: 'review-search' }),
      audit: vi.fn(),
    });
    const shared = captureSharedTaskPeer(peer)!;
    const request = readSharedMekaReviewProxy({ op: SHARED_MEKA_REVIEW_PROXY_OP, action: 'search-jira', input: { sessionId: 'task' } })!;
    const rejected = expect(review({ ...shared.author, peer, isCurrent: () => canUseSharedTaskMekaReview(shared, 'task') }, request))
      .rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    const offline = { deviceId: peer, state: 'offline' as const, connectionEpoch: transport.getConnectionEpoch() };
    try {
      handleControllerOffline(peer, { ...offline, linkGeneration: oldGeneration });
      expect(requestSignal?.aborted).toBe(false);
    } finally {
      handleControllerOffline(peer, { ...offline, linkGeneration: transport.getPeerLinkGeneration() });
    }
    expect(requestSignal?.aborted).toBe(true);
    await rejected;
  });

  it('allows ordinary group chat in exclusive mode and preserves precise Agent control refusals', async () => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    const policy = accessModeFixture(transport);
    openSharedTask(transport, 'discussion', true);
    policy.setMode('exclusive');
    registry.register(read.channel, () => []);
    await expect(runInvoke(peer, read)).resolves.toEqual({ ok: true, result: [] });
    const channel = 'maker:discussion:post';
    const post = { clientId: 'msg', text: 'hello', channel: 'group' };
    const publish = vi.fn(() => ({ kind: 'human_chat', messageId: 'message' }));
    registry.register(channel, publish);
    await expect(runInvoke(peer, { channel, args: ['task', post] })).resolves.toMatchObject({ ok: true, result: { kind: 'human_chat' } });
    expect(publish).toHaveBeenCalledWith(expect.anything(), 'task', {
      ...post, author: { userId: 'guest', displayName: 'guest' },
    });
    const deny = { ok: false, error: { code: 'IPC_ERROR', message: '[PERMISSION_DENIED] COLLAB_EXCLUSIVE_OWNER_ONLY' } };
    for (const payload of [
      { channel, args: ['task', { ...post, text: '@AI please respond' }] },
      { channel, args: ['task', { ...post, forwardMessageId: 'message' }] },
      { channel: 'maker:discussion:set-mode', args: ['task', 'group'] },
      ...['enqueue', 'steer', 'resume', 'stop'].map(op => ({ channel: 'maker:input:' + op, args: ['task'] })),
    ]) await expect(runInvoke(peer, payload)).resolves.toEqual(deny);
    expect(publish).toHaveBeenCalledOnce();
    policy.setMode('free');
    await expect(runInvoke(peer, { channel, args: ['task', { ...post, text: '@AI please respond' }] })).resolves.toMatchObject({ ok: true });
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('kicks a single task, drops queued data, and accepts the existing guest after reopening', async () => {
    const transport = client();
    const policy = accessModeFixture(transport);
    const wire = policy.guardSharedTaskDelivery(policy.facade);
    __testing.setActiveClient(wire as never);
    openSharedTask(wire, 'before', true);
    expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
    const oldCapture = captureSharedTaskPeer(peer);
    const ordinaryPeer = 'owner-phone';
    wire.sendPush(ordinaryPeer, 'maker:event', { sessionId: 'other' });
    wire.sendPush(peer, 'maker:event', { sessionId: 'task', private: 'staged before off' });
    expect(transport.queued).toHaveLength(2);
    wire.sendInvokeResult(peer, 'waiting', { ok: true, result: 'staged read' });
    const oldReplyGuard = (transport.sendInvokeResult.mock.calls as unknown[][])[0][3] as OutboundSendGuard;
    expect(oldReplyGuard.isAuthorized()).toBe(true);
    policy.setMode('off');
    policy.revokeSharedTaskPeersForSession('task');
    expect(getKnownControllerIds()).not.toContain(peer);
    expect(transport.closeLink).toHaveBeenCalledExactlyOnceWith(peer, 'revoked', 'inbound');
    expect(host.peerStatus(peer)).toBe('available');
    expect(api.close).not.toHaveBeenCalled();
    wire.sendPush(peer, 'maker:event', { sessionId: 'task', private: 'while off' });
    expect(transport.queued.map(([id]) => id)).toEqual([ordinaryPeer]);
    const revoked = { ok: false, error: { code: 'ACCESS_REVOKED' } };
    await expect(runInvoke(peer, read)).resolves.toMatchObject(revoked);
    expect(__testing.handleSubscriptionFrame(peer, subscribe)).toMatchObject(revoked);
    openSharedTask(wire, 'off', true);
    expect(transport.sendLinkAccept).toHaveBeenCalledTimes(1);
    policy.setMode('free');
    expect(oldCapture?.isCurrent()).toBe(false);
    expect(oldReplyGuard.isAuthorized()).toBe(false);
    openSharedTask(wire, 'reopened', true);
    expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
    expect(transport.sendLinkAccept).toHaveBeenCalledTimes(2);
    registry.register(read.channel, () => ['fresh']);
    await expect(runInvoke(peer, read)).resolves.toEqual({ ok: true, result: ['fresh'] });
  });

  it('routes a host discussion broadcast only to negotiated subscribers of its task', async () => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    const channel = 'local-db:messages:changed';
    const authorization = { v: 1, sessionId: 'task', createdAt: 1, target: { kind: 'plugin', id: 'example' },
      snapshot: { kind: 'plugin_setup', requestId: 'setup', revision: 1, ghost: { id: 'example', name: 'Example' }, steps: [] } };
    expect(readBotAuthorizationCard(authorization)).not.toBeNull();
    const message = { id: 'message', sessionId: 'task', role: 'human_chat',
      content: { kind: 'message', text: 'Hi', author: { userId: 'guest', displayName: 'Lin' } },
      agentMeta: { recoveryCheckpoint: 'private checkpoint', botAuthorization: authorization,
        sourceDevice: { deviceId: 'private-device' }, sourcePlugin: { id: 'private-plugin' } } };
    openSharedTask(transport, 'legacy', false);
    expect(__testing.handleSubscriptionFrame(peer, { ...subscribe, args: [{
      topics: ['session:task'], capabilities: [SHARED_TASK_DISCUSSION_MODE_CAPABILITY],
    }] }).ok).toBe(true);
    tapWindowBroadcast(channel, { sessionId: 'task', message });
    expect(transport.sendPush).not.toHaveBeenCalled();
    openSharedTask(transport, 'discussion', true);
    expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
    for (const payload of [{ message }, { sessionId: 'other', message },
      { sessionId: 'task', message: { ...message, sessionId: 'other' } },
      { sessionId: 'task', message: { ...message, role: 'user' } }]) tapWindowBroadcast(channel, payload);
    expect(transport.sendPush).not.toHaveBeenCalled();
    tapWindowBroadcast(channel, { sessionId: 'task', message });
    expect(transport.sendPush.mock.calls.map(call => call.slice(0, 3))).toEqual([
      [peer, channel, { sessionId: 'task', message: { ...message, agentMeta: {} } }],
    ]);
    expect(__testing.handleSubscriptionFrame(peer, { ...subscribe, channel: 'device-link:unsubscribe' }).ok).toBe(true);
    tapWindowBroadcast(channel, { sessionId: 'task', message });
    expect(transport.sendPush).toHaveBeenCalledTimes(1);
  });
  it.each(['unsubscribe', 'member revoked', 'link replaced'] as const)(
    'discards queued discussion and mode frames after %s', async boundary => {
      const transport = client();
      __testing.setActiveClient(transport as never);
      openSharedTask(transport, 'discussion', true);
      expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
      tapWindowBroadcast('local-db:messages:changed', { sessionId: 'task',
        message: { id: 'message', sessionId: 'task', role: 'human_chat', content: { kind: 'message', text: 'Hi' } } });
      tapWindowBroadcast('maker:discussion:mode-changed', { sessionId: 'task', mode: 'group', executorRoleName: 'AI' });
      const guards = transport.queued.map(frame => frame[4]);
      expect(guards.map(guard => guard?.isAuthorized())).toEqual([true, true]);

      if (boundary === 'unsubscribe') {
        expect(__testing.handleSubscriptionFrame(peer, { ...subscribe, channel: 'device-link:unsubscribe' }).ok).toBe(true);
        expect(transport.scrubUnauthorizedPending).toHaveBeenCalledOnce();
        expect(transport.queued).toEqual([]);
        expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
      } else if (boundary === 'member revoked') {
        detail = { ...detail, revision: 2, guests: [] };
        await host.refresh('sharedTask');
      } else {
        openSharedTask(transport, 'next-discussion', true);
        expect(transport.scrubUnauthorizedPending).toHaveBeenCalledOnce();
      }
      expect(guards.map(guard => guard?.isAuthorized())).toEqual([false, false]);
      expect(transport.drainWire()).toEqual([]);
    },
  );
  it('negotiates discussion only on the accepted link and dispatches with the verified member identity', async () => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    const channel = 'maker:discussion:post';
    let current: (() => boolean) | undefined;
    const handler = vi.fn((_event: unknown, _session: unknown, body: unknown) => {
      current = getDeviceLinkInvokeContext()?.sharedTask?.isCurrent;
      return (body as { author: unknown }).author;
    });
    registry.register(channel, handler);
    const args = ['task', { text: 'hello', clientId: 'msg', author: { userId: 'owner', displayName: 'Owner' } }];
    openSharedTask(transport, 'legacy', false);
    expect(transport.sendLinkAccept.mock.lastCall?.[2].capabilities).not.toContain(SHARED_TASK_DISCUSSION_MODE_CAPABILITY);
    expect((await runInvoke(peer, { channel, args })).ok).toBe(false);
    registry.register(read.channel, () => []);
    expect((await runInvoke(peer, read)).ok).toBe(true);
    openSharedTask(transport, 'legacy', true);
    expect(transport.sendLinkAccept.mock.results.at(-1)?.value).toBe(true);
    expect((await runInvoke(peer, { channel, args })).ok).toBe(false);
    openSharedTask(transport, 'discussion', true);
    expect(transport.sendLinkAccept.mock.lastCall?.[2].capabilities).toContain(SHARED_TASK_DISCUSSION_MODE_CAPABILITY);
    expect((await runInvoke(peer, { channel, args: ['other', args[1]] })).ok).toBe(false);
    await expect(runInvoke(peer, { channel, args })).resolves.toEqual({ ok: true, result: { userId: 'guest', displayName: 'guest' } });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(current?.()).toBe(true);
    openSharedTask(transport, 'discussion', false);
    expect(transport.sendLinkAccept.mock.results.at(-1)?.value).toBe(true);
    expect(current?.()).toBe(true);
    openSharedTask(transport, 'legacy-again', false);
    expect(current?.()).toBe(false);
    detail = { ...detail, revision: 2, guests: [] };
    await host.refresh('sharedTask');
    expect((await runInvoke(peer, { channel, args })).ok).toBe(false);
  });

  it.each(['group', 'agent', undefined] as const)(
    'preserves a discussion post and its reply on the wire with expectedMode=%s', async expectedMode => {
      const transport = client();
      wireInboundDispatch(transport as never);
      openSharedTask(transport, 'discussion', true);
      const channel = 'maker:discussion:post';
      const body = { clientId: 'msg', text: 'hello', ...(expectedMode === undefined ? {} : { expectedMode }) };
      const result = expectedMode === 'group' ? { kind: 'mode_mismatch', mode: 'agent' }
        : expectedMode === 'agent' ? { kind: 'mode_mismatch', mode: 'group' }
          : { kind: 'human_chat', messageId: 'message' };
      const handler = vi.fn(() => result);
      registry.register(channel, handler);
      transport.onFrame.mock.calls[0][0]({
        v: PROTOCOL_VERSION, kind: 'invoke', src: peer, id: 'post', payload: { channel, args: ['task', body] },
      });
      await vi.waitFor(() => expect(transport.sendInvokeResult).toHaveBeenCalledWith(peer, 'post', { ok: true, result }));
      expect(handler).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'task', {
        ...body, author: { userId: 'guest', displayName: 'guest' },
      });
    },
  );

  it.each([null, false, 1, {}, ['group'], 'GROUP', 'unknown'])('rejects invalid discussion expectedMode: %s', async expectedMode => {
    const transport = client();
    __testing.setActiveClient(transport as never);
    openSharedTask(transport, 'discussion', true);
    const channel = 'maker:discussion:post';
    const handler = vi.fn();
    registry.register(channel, handler);
    expect((await runInvoke(peer, { channel, args: ['task', { clientId: 'msg', text: 'hello', expectedMode }] })).ok).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps plugin authorization owner-only without blocking guest task history', async () => {
    const request = { op: 'hello' };
    const reply = { accepted: true };
    const authorize = vi.spyOn(pluginOauthRuntime, 'requestPluginOauth').mockResolvedValue(reply);
    try {
      expect(host.capturePeer(peer)?.isCurrent()).toBe(true);
      for (const args of [[request], ['task', request]]) {
        await expect(runInvoke(peer, { channel: PLUGIN_OAUTH_CHANNEL, args })).resolves.toMatchObject({
          ok: false, error: { code: 'IPC_ERROR', message: expect.stringContaining('PERMISSION_DENIED') },
        });
      }
      expect(authorize).not.toHaveBeenCalled();
      expect(host.peerStatus(peer)).toBe('available');
      registry.register(read.channel, () => []);
      await expect(runInvoke(peer, read)).resolves.toEqual({ ok: true, result: [] });
      await expect(runInvoke('owner-phone', { channel: PLUGIN_OAUTH_CHANNEL, args: [request] }))
        .resolves.toEqual({ ok: true, result: reply });
      expect(authorize).toHaveBeenCalledExactlyOnceWith('owner-phone', request);
    } finally {
      authorize.mockRestore();
    }
  });

  it.each(['suspended', 'revoked'] as const)('gates admission, subscription, link-open and final send while %s', async (state) => {
    let rejectRemove!: (error: Error) => void;
    let removal: Promise<void> | undefined;
    if (state === 'suspended') {
      api.remove.mockImplementation(() => new Promise<void>((_resolve, reject) => { rejectRemove = reject; }));
      removal = host.remove('sharedTask', 'member');
      await vi.waitFor(() => expect(rejectRemove).toBeTypeOf('function'));
    } else {
      detail = { ...detail, revision: 2, guests: [] };
      await host.refresh('sharedTask');
    }
    const code = state === 'suspended' ? 'NOT_CONNECTED' : 'ACCESS_REVOKED';
    expect(host.peerStatus(peer)).toBe(state === 'suspended' ? 'unavailable' : 'revoked');
    expect(host.capturePeer(peer)).toBeNull();
    expect(__testing.handleSubscriptionFrame(peer, subscribe)).toMatchObject({ ok: false, error: { code } });
    const transport = client();
    __testing.setActiveClient(transport as never);
    __testing.handleLinkOpen(transport as never, peer, 'open', {
      controllerName: 'Guest', protocolVersion: PROTOCOL_VERSION, appVersion: 'test', capabilities: [SHARED_TASK_CAPABILITY],
    }, 0, true);
    expect(transport.closeLink).toHaveBeenCalledWith(peer, state === 'suspended' ? 'transport-timeout' : 'revoked', 'inbound');
    expect(transport.sendLinkAccept).not.toHaveBeenCalled();
    __testing.sendInvokeResultSafe(transport as never, peer, 'late', { ok: true, result: 'private data' }, read.channel, read.args);
    expect(transport.sendInvokeResult).toHaveBeenLastCalledWith(peer, 'late', expect.objectContaining({ ok: false, error: expect.objectContaining({ code }) }));
    const handler = vi.fn(() => []);
    registry.register(read.channel, handler);
    wireInboundDispatch(transport as never);
    transport.onFrame.mock.calls[0][0]({ v: PROTOCOL_VERSION, kind: 'invoke', src: peer, id: 'new', payload: read });
    await vi.waitFor(() => expect(transport.sendInvokeResult).toHaveBeenCalledWith(peer, 'new', expect.objectContaining({ ok: false, error: expect.objectContaining({ code }) })));
    expect(handler).not.toHaveBeenCalled();
    if (removal) {
      const failed = expect(removal).rejects.toThrow('offline');
      rejectRemove(new Error('offline'));
      await failed;
      expect(host.peerStatus(peer)).toBe('available');
      expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
      expect((await runInvoke(peer, read)).ok).toBe(true);
    }
  });

  it.each(['device-added', 'member-removed'] as const)('fences an in-flight read after %s without confusing stale capture with revocation', async (change) => {
    let finish!: (value: unknown) => void;
    registry.register(read.channel, () => new Promise((resolve) => { finish = resolve; }));
    const result = runInvoke(peer, read);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    detail = { ...detail, revision: 2, guests: change === 'device-added'
      ? [{ ...detail.guests[0], version: 2, deviceIds: ['phone', 'second-phone'] }] : [] };
    await host.refresh('sharedTask');
    finish([{ content: 'private data' }]);
    expect(await result).toMatchObject({ ok: false, error: { code: change === 'device-added' ? 'NOT_CONNECTED' : 'ACCESS_REVOKED' } });
    if (change === 'device-added') {
      expect(host.capturePeer(peer)?.isCurrent()).toBe(true);
      registry.register(read.channel, () => []);
      expect((await runInvoke(peer, read)).ok).toBe(true);
    }
  });

  it('denies an out-of-scope request without revoking an otherwise valid member', async () => {
    expect(await runInvoke(peer, { ...read, args: ['another-task'] }))
      .toMatchObject({ ok: false, error: { code: 'IPC_ERROR', message: expect.stringContaining('PERMISSION_DENIED') } });
    expect(host.peerStatus(peer)).toBe('available');
    expect(__testing.handleSubscriptionFrame(peer, subscribe).ok).toBe(true);
  });

  it('treats unrestored or replaced host authority as unavailable rather than revoked', async () => {
    expect(host.peerStatus(sharedTaskGuestPeer('unknown', 'member', 'phone'))).toBe('unavailable');
    setSharedTaskDispatchHost(null);
    expect(await runInvoke(peer, read)).toMatchObject({ ok: false, error: { code: 'NOT_CONNECTED' } });
  });
});
