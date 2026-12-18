import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { createGhostPageBridge } from '../../../shared/ghostPageBridge.js';
import { dispatchMekaP4HostRequest, handleMekaP4ElectronRequest, type MekaP4HostRouteDeps } from '../mekaP4HostRoute.js';

const pluginSource = process.env.MEKA_WORKSPACE_PLUGIN_SOURCE;
const testOrigin = 'https://mekabot-test.meka.pawdy.fun';
const productionOrigin = 'https://mekabot.meka.pawdy.fun';
const email = 'reviewer@fixture.invalid';
const sessionId = 'review-session';
const instance = 'approved-workspace';
const run = { id: 'persisted-run', revision: 1, pipelineStage: 'collecting', targetType: 'local_p4', sessionId, ownerEmail: email };

type PanelRequest = { kind: 'req'; op: string; reqId: string; payload?: object };
type PanelReply = { kind: 'res'; reqId: string; ok: boolean; data?: unknown };
type HostMessage = { type: string; tool?: string; callId?: string; args?: object };

function fixture() {
  let focused = sessionId;
  let origin = testOrigin;
  let account = email;
  let rows = [run];
  let kv = {};
  const openReviewDialog = vi.fn(() => true);
  const session = vi.fn(async (id: string) => id === sessionId
    ? { workingDir: process.cwd(), status: 'active', workspaceKind: 'meka' }
    : null);
  const deps: MekaP4HostRouteDeps = {
    current: () => true,
    approvedPlugin: () => ({ id: 'meka-workspace', revision: 'current-install' }),
    callSession: () => undefined,
    focusedSession: () => focused,
    session,
    deviceId: () => 'fixture-device',
    reviewAccountEmail: () => account,
    orcaCandidateMembers: async () => [],
    runs: async () => [],
    policy: async () => ({}),
    journalDirectory: process.cwd(),
    openReviewDialog,
  };
  const bridge = createGhostPageBridge({
    ping: async () => ({ ok: true, id: instance }),
    send: async payload => handleMekaP4ElectronRequest({ id: 7, isDestroyed: () => false }, instance, payload,
      id => id === 7 ? instance : undefined,
      (key, request, current) => dispatchMekaP4HostRequest({ ...deps, current }, key, request)),
  }).api;
  const psb = vi.fn(async ({ url, method }: { url: string; method: string }) => {
    const address = new URL(url);
    if (method !== 'GET' || address.origin !== origin) throw new Error('Unexpected PSB request ' + method + ' ' + url);
    const data = address.pathname === '/api/auto-review/dashboard' ? { items: rows.map(row => ({ run: row })) }
      : address.pathname === '/api/auto-review/workflow-spec' ? { versions: { v2: { phases: [{ id: 'submitted', label: 'Submitted' }] } } }
        : address.pathname === '/api/auto-review/preferences' ? { lowRiskAutoMerge: true, projectAutoMergeEnabled: true, updatedAt: null }
          : null;
    if (!data) throw new Error('Unexpected PSB route ' + address.pathname);
    return { ok: true, status: 200, body: JSON.stringify({ data }) };
  });
  const request = vi.fn(async (input: { kind: string; action?: string; sessionId?: string }) => {
    if (input.kind === 'app-context') return { ok: true, context: { psbBaseUrl: origin, deviceId: 'fixture-device', user: { email: account } } };
    return bridge.request(input);
  });
  const assertReadOnly = () => {
    expect(psb.mock.calls.every(([call]) => call.method === 'GET' &&
      ['/api/auto-review/dashboard', '/api/auto-review/workflow-spec', '/api/auto-review/preferences'].includes(new URL(call.url).pathname))).toBe(true);
    expect(request.mock.calls.every(([input]) => input.kind === 'app-context' ||
      ['capabilities', 'open_review_dialog'].includes(input.action ?? ''))).toBe(true);
  };

  function boot(source: string) {
    let onRequest!: (message: { data: PanelRequest }) => Promise<void>;
    let onHostMessage!: (message: HostMessage) => Promise<void>;
    let poll: { callback: () => Promise<void>; delay: number };
    const ready = Promise.withResolvers<void>();
    const replies = new Map<string, PanelReply>();
    const toolResult = vi.fn();
    let seq = 0;
    runInNewContext(source, {
      crypto: webcrypto, TextEncoder,
      fetch: async (url: string, options?: { body: string }) => {
        expect(url).toBe('/kv');
        if (options) kv = JSON.parse(options.body);
        return { ok: true, json: async () => structuredClone(kv) };
      },
      setTimeout: (callback: () => Promise<void>, delay: number) => { poll = { callback, delay }; ready.resolve(); return 1; },
      clearTimeout: () => {},
      BroadcastChannel: class {
        set onmessage(handler: typeof onRequest) { onRequest = handler; }
        postMessage(message: PanelReply) { if (message.kind === 'res') replies.set(message.reqId, message); }
      },
      cindy: {
        request, fetch: psb,
        onHostMessage: (handler: typeof onHostMessage) => { onHostMessage = handler; },
        send: async (reply: unknown) => { toolResult(reply); },
      },
    });
    return {
      ready: ready.promise,
      notify: (type: string) => onHostMessage({ type }),
      poll: () => poll.callback(),
      nextPollDelay: () => poll.delay,
      async panel(op: string, payload?: object) {
        const reqId = 'panel-' + ++seq;
        await onRequest({ data: { kind: 'req', op, payload, reqId } });
        return replies.get(reqId);
      },
      async tool() {
        await onHostMessage({ type: 'tool-call', tool: 'auto_review_open', callId: 'open-review',
          args: { session_context: { session_id: sessionId } } });
        return toolResult.mock.lastCall?.[0];
      },
    };
  }

  return { boot, openReviewDialog, request, session, assertReadOnly,
    focus: (value: string) => { focused = value; }, update: (revision: number) => { rows = [{ ...run, revision }]; },
    switchScope: (nextOrigin: string, nextEmail: string) => {
      origin = nextOrigin; account = nextEmail; rows = [{ ...run, id: 'current-run', ownerEmail: account }];
    },
  };
}

it.skipIf(!pluginSource)('opens the native review dialog from the panel and validates an explicit session from the tool', async () => {
  const f = fixture();
  const brain = f.boot(await readFile(pluginSource!, 'utf8'));
  await brain.ready;
  expect(await brain.panel('get_state')).toMatchObject({ ok: true, data: { endpoint: testOrigin, runs: [{ runId: run.id, revision: 1 }] } });
  expect(await brain.panel('open_review_dialog')).toMatchObject({ ok: true, data: { opened: true } });
  expect(f.openReviewDialog).toHaveBeenNthCalledWith(1, null);
  expect(f.session).not.toHaveBeenCalled();
  expect(await brain.tool()).toMatchObject({ type: 'tool-result', callId: 'open-review', ok: true, result: { opened: true } });
  expect(f.openReviewDialog).toHaveBeenNthCalledWith(2, sessionId);
  f.focus('another-session');
  expect(await brain.tool()).toMatchObject({ ok: false, errorCode: 'PERMISSION_DENIED' });
  expect(f.openReviewDialog).toHaveBeenCalledTimes(2);
  expect(f.request).toHaveBeenCalledWith({ kind: 'meka-p4', action: 'open_review_dialog' });
  expect(f.request).toHaveBeenCalledWith({ kind: 'meka-p4', action: 'open_review_dialog', sessionId });
  f.assertReadOnly();
});

it.skipIf(!pluginSource)('wakes the read-only board after a submission and reloads the server state after restart', async () => {
  const f = fixture();
  const source = await readFile(pluginSource!, 'utf8');
  const brain = f.boot(source);
  await brain.ready;
  f.update(2);
  await brain.notify('meka-review-submitted');
  expect(brain.nextPollDelay()).toBe(0);
  await brain.poll();
  expect(await brain.panel('get_state')).toMatchObject({ ok: true, data: { runs: [{ runId: run.id, revision: 2 }] } });
  f.update(3);
  const restarted = f.boot(source);
  await restarted.ready;
  expect(await restarted.panel('get_state')).toMatchObject({ ok: true, data: { runs: [{ runId: run.id, revision: 3 }] } });
  expect(f.openReviewDialog).not.toHaveBeenCalled();
  f.assertReadOnly();
});

it.skipIf(!pluginSource).each([
  [testOrigin, 'another@fixture.invalid'],
  [productionOrigin, email],
])('clears the board and reloads it on a scope change to %s for %s', async (origin, account) => {
  const f = fixture();
  const brain = f.boot(await readFile(pluginSource!, 'utf8'));
  await brain.ready;
  expect(await brain.panel('get_state')).toMatchObject({ ok: true, data: { settingsGeneration: 1, runs: [{ runId: run.id }] } });
  f.switchScope(origin, account);
  await brain.notify('host-context-changed');
  expect(await brain.panel('get_state')).toMatchObject({ ok: true, data: { endpoint: origin, settingsGeneration: 2, runs: [] } });
  await brain.poll();
  expect(await brain.panel('get_state')).toMatchObject({ ok: true, data: {
    endpoint: origin, currentUser: { email: account }, runs: [{ runId: 'current-run' }],
  } });
  f.assertReadOnly();
});
