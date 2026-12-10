import { webcrypto } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { createGhostPageBridge } from '../../../shared/ghostPageBridge.js';
import { dispatchMekaP4HostRequest, handleMekaP4ElectronRequest, mekaReviewStartSession,
  type MekaP4HostRouteDeps, type MekaP4Run } from '../mekaP4HostRoute.js';

// The authoring checkout is independent of Cindy CI. Opt in with its real main.js.
const pluginSource = process.env.MEKA_WORKSPACE_PLUGIN_SOURCE;

it.skipIf(!pluginSource).each(['poll', 'restart', 'shard changed', 'account changed', 'live form', 'expired form', 'form account changed'])(
  'runs the actual plugin through the Electron Host contract (%s)', async scenario => {
  const source = await readFile(pluginSource!, 'utf8');
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-workspace-recovery-')));
  try {
    let focused = 'meka';
    let run: (MekaP4Run & { sourceDeviceId: string }) | undefined;
    let kv = {};
    let seq = 0;
    const writes: string[] = [];
    const requests: Array<{ kind: string; action?: string; callId?: string }> = [];
    const queued: unknown[] = [];
    const formOpened = vi.fn();
    const instance = 'approved-workspace';
    const endpoint = 'https://mekabot-test.meka.pawdy.fun';
    let hostOrigin = endpoint;
    const ownerEmail = 'reviewer@fixture.invalid';
    let account = ownerEmail;
    let liveCall = true;
    const callId = 'real-host-call';
    const reviewPolicy = { policyRevision: 1, localChecks: { protectedPaths: [] } };
    const sourceDeviceId = 'fixture-device';
    const deps: MekaP4HostRouteDeps = {
      current: () => true,
      approvedPlugin: () => ({ id: 'meka-workspace', revision: 'current-install' }),
      callSession: () => undefined,
      reviewCallSession: (key, id, revision) => key === instance && id === callId && revision === 'current-install' &&
        liveCall && account === ownerEmail ? 'meka' : undefined,
      focusedSession: () => focused,
      session: async id => ['meka', 'ordinary'].includes(id)
        ? { workingDir: directory, status: 'active', workspaceKind: id === 'meka' ? 'meka' : 'ordinary' }
        : null,
      deviceId: () => sourceDeviceId,
      reviewAccountEmail: () => account,
      orcaCandidateMembers: async () => [],
      runs: async ({ runId }) => run && run.id === runId ? [run] : [],
      policy: async () => reviewPolicy,
      journalDirectory: directory,
    };
    const bridge = createGhostPageBridge({
      ping: async () => ({ ok: true, id: instance }),
      send: async payload => handleMekaP4ElectronRequest({ id: 7, isDestroyed: () => false }, instance, payload,
        id => id === 7 ? instance : undefined,
        (key, request, current) => dispatchMekaP4HostRequest({ ...deps, current }, key, request)),
    }).api;
    const envelope = (data: unknown) => ({ ok: true, status: 200, body: JSON.stringify({ data }) });
    function boot() {
      let onRequest!: (event: { data: unknown }) => Promise<void>;
      let onTool!: (message: object) => Promise<void>;
      let poll: (() => Promise<void>) | undefined;
      const messages: Array<{ reqId?: string; ok?: boolean; data?: Record<string, unknown> }> = [];
      const toolReplies: Array<{ type: string }> = [];
      runInNewContext(source, {
        crypto: webcrypto, TextEncoder,
        fetch: async (url: string, options?: { body: string }) => {
          expect(url).toBe('/kv');
          if (options) kv = JSON.parse(options.body);
          return { ok: true, json: async () => structuredClone(kv) };
        },
        setTimeout: (callback: () => Promise<void>) => { poll = callback; },
        setInterval: () => 1, clearInterval: () => {},
        BroadcastChannel: class {
          set onmessage(handler: typeof onRequest) { onRequest = handler; }
          postMessage(message: typeof messages[number]) { messages.push(message); }
        },
        cindy: {
          request: async (request: typeof requests[number]) => {
            if (request.kind === 'app-context') return { ok: true, context: { psbBaseUrl: hostOrigin, user: { email: account } } };
            requests.push(request);
            const reply = await bridge.request(request);
            // Switch after the actual Host reply, while the plugin still holds the earlier binding.
            if (request.action === 'review_run_binding') {
              if (scenario === 'shard changed') hostOrigin = 'https://mekabot.meka.pawdy.fun';
              if (scenario === 'account changed') account = 'different@fixture.invalid';
            }
            return reply;
          },
          fetch: async ({ url, method, body, callId: requestCallId }: {
            url: string; method: string; body?: string; callId?: string;
          }) => {
            const pathname = new URL(url).pathname;
            const route = pathname.replace('/api/auto-review', '');
            const input = body ? JSON.parse(body) : {};
            if (method !== 'GET') writes.push(route);
            if (route === '/dashboard') return envelope({ items: run ? [{ run }] : [] });
            const startSession = mekaReviewStartSession(pathname, method, body);
            if (startSession) {
              expect(startSession).toBe('meka');
              if (scenario.includes('form')) expect(requestCallId).toBe(callId);
              expect(await bridge.request({ kind: 'meka-p4', action: 'review_origin_capability',
                sessionId: startSession, ...(requestCallId ? { callId: requestCallId } : {}) }))
                .toMatchObject({ ok: true, result: { canStartReview: true } });
              run = { ...input, id: 'persisted-run', revision: 1, policyRevision: 1,
                pipelineStage: 'collecting', sourceDeviceId, ownerEmail, authorizedPaths: [] };
              return envelope({ run });
            }
            if (route === '/runs/persisted-run/claim') {
              expect(input).toMatchObject({ deviceId: sourceDeviceId, expectedRevision: run?.revision });
              return envelope({ run, lease: { leaseToken: 'fixture-lease' } });
            }
            if (route === '/runs/persisted-run') return envelope({ run });
            if (route === '/policies/PSBQA') return envelope(reviewPolicy);
            if (route === '/runs/persisted-run/progress' && run) {
              expect(input).toMatchObject({ pipelineStage: 'organizing_cl', expectedRevision: run.revision,
                leaseToken: 'fixture-lease' });
              run = { ...run, revision: run.revision + 1, pipelineStage: input.pipelineStage };
              return envelope({ run });
            }
            if (route === '/runs/persisted-run/release') return envelope({ released: true });
            throw new Error('Unexpected PSB fixture route ' + route);
          },
          onHostMessage: (handler: typeof onTool) => { onTool = handler; },
          send: async (reply: typeof toolReplies[number]) => { toolReplies.push(reply); },
          form: async () => {
            formOpened();
            if (scenario === 'expired form') liveCall = false;
            if (scenario === 'form account changed') account = 'different@fixture.invalid';
            return { ok: true, outcome: 'submit', values: { jiraKey: 'PSBQA-1' } };
          },
          targets: {
            send: async (request: unknown) => {
              queued.push(request);
              return { accepted: true, taskId: 'meka' };
            },
          },
        },
      });
      return {
        request: async (op: string, payload?: object) => {
          const reqId = 'panel-' + ++seq;
          await onRequest({ data: { kind: 'req', op, payload, reqId } });
          return messages.find(message => message.reqId === reqId);
        },
        poll: async () => {
          await vi.waitFor(() => expect(poll).toBeTypeOf('function'));
          await poll!();
        },
        tool: async () => {
          await onTool({ type: 'tool-call', tool: 'auto_review_open', callId,
            args: { session_context: { session_id: 'meka' }, callId: 'forged' } });
          return toolReplies.find(reply => reply.type === 'tool-result');
        },
        ready: () => vi.waitFor(() => expect(poll).toBeTypeOf('function')),
      };
    }
    let brain = boot();
    const settings = (await brain.request('get_settings'))?.data;
    if (scenario.includes('form')) {
      focused = 'ordinary';
      const reply = await brain.tool();
      expect(formOpened).toHaveBeenCalledOnce();
      expect(requests.filter(request => request.action === 'review_origin_capability')).toEqual(
        Array(scenario === 'live form' ? 4 : 2).fill(expect.objectContaining({ callId })));
      if (scenario === 'live form') {
        expect(reply).toMatchObject({ ok: true, result: { runId: 'persisted-run' } });
        expect(writes).toEqual(['/runs']);
      } else {
        expect(reply).toMatchObject({ ok: false, errorCode: 'REVIEW_ORIGIN_DENIED' });
        expect(writes).toEqual([]);
      }
      return;
    }
    const submit = (sessionId: string) => brain.request('start_submit', {
      sessionId, jiraKey: 'PSBQA-1', expectedEndpoint: settings?.endpoint,
      expectedSettingsGeneration: settings?.settingsGeneration,
    });
    expect(await submit('meka')).toMatchObject({ ok: true, data: { runId: 'persisted-run' } });
    focused = 'ordinary';
    expect(await submit('ordinary')).toMatchObject({ ok: false, errorCode: 'REVIEW_ORIGIN_DENIED' });
    expect(writes).toEqual(['/runs']);
    if (scenario === 'restart') {
      // Resident startup polls immediately. The PSB fixture and plugin KV survive the restart.
      brain = boot();
      await brain.ready();
    } else {
      await brain.poll();
    }
    if (scenario.endsWith('changed')) {
      expect(run).toMatchObject({ pipelineStage: 'collecting', revision: 1 });
      expect(queued).toEqual([]);
      expect(writes).toEqual(['/runs']);
      expect(requests).toContainEqual(expect.objectContaining({ action: 'review_run_binding', runId: 'persisted-run' }));
      return;
    }
    expect(run).toMatchObject({ pipelineStage: 'organizing_cl', revision: 2 });
    expect(queued).toEqual([expect.objectContaining({ target: { kind: 'task', id: 'meka' },
      requestKey: 'auto-repair:persisted-run:r1' })]);
    expect(requests).toContainEqual(expect.objectContaining({ action: 'review_run_binding', runId: 'persisted-run' }));
    expect(writes).toEqual(['/runs', '/runs/persisted-run/claim', '/runs/persisted-run/progress', '/runs/persisted-run/release']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
