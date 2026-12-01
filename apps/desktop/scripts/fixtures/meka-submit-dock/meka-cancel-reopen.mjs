import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const mekaPlugin = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '../cindy-meka-plugins/meka-submit');
const mekaLoad = name => import(pathToFileURL(resolve(mekaPlugin, 'src', name)).href);
const [{ handleToolCall, handleFlowCardAction }, { flowInitialRun, flowEmptyStore, flowRepairRun }, { flowAskTicket, flowAskReviewers },
  { FLOW_PROGRESS_WAITERS }, { FLOW_KV }, { sendToolResult }] = await Promise.all([
  mekaLoad('host/dispatch.js'), mekaLoad('flow/store.js'), mekaLoad('flow/steps.js'),
  mekaLoad('flow/await.js'), mekaLoad('flow/constants.js'), mekaLoad('host/result-display.js'),
]);
const mekaBundle = buildSync({
  stdin: {
    contents: [
      "export { GhostPipeDispatcher } from './apps/desktop/src/main/cindy-brain/pipeDispatcher.ts';",
      "export { GhostCardService } from './apps/desktop/src/main/cindy-brain/cardService.ts';",
      "export { sanitizeGhostCardHtml } from './apps/desktop/src/main/cindy-brain/cardSanitizer.ts';",
      "export { readMekaSubmitCard } from './apps/desktop/src/shared/mekaSubmitCard.ts';",
      "export { projectMekaSubmitCards } from './apps/desktop/src/renderer/cindy-brain/ghostCardStore.ts';",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  platform: 'node', format: 'cjs', bundle: true, write: false, logLevel: 'error',
  alias: { '@': './apps/desktop/src/renderer' },
});
const mekaHost = { exports: {} };
new Function('module', 'exports', 'require', mekaBundle.outputFiles[0].text)(
  mekaHost, mekaHost.exports, createRequire(import.meta.url),
);
const { GhostPipeDispatcher, GhostCardService, sanitizeGhostCardHtml, readMekaSubmitCard, projectMekaSubmitCards } = mekaHost.exports;
const mekaGhostId = 'meka-submit';
const mekaSession = 'synthetic-meka-cancel-task';
const mekaContext = { session_id: mekaSession, user_name: 'Synthetic Fixture' };
const mekaRunContext = { session_context: mekaContext };
const mekaCardIds = html => [...html.matchAll(/data-ghost-action="([^"]+)"/g)].map(match => match[1]);
const mekaValue = reply => ({ status: reply?.result?.status, step: reply?.result?.step, runId: reply?.result?.runId,
  recovery: reply?.result?.recovery, error: reply?.errorCode ?? reply?.error?.code });
const mekaNextTick = () => new Promise(setImmediate);

async function mekaBounded(promise, label, details = () => ({})) {
  let settled = false;
  let value;
  let error;
  promise.then(reply => { settled = true; value = reply; }, reason => { settled = true; error = reason; });
  for (let attempt = 0; attempt < 40 && !settled; attempt++) await mekaNextTick();
  assert.ok(settled, label + ' did not settle: ' + JSON.stringify(details()));
  if (error) throw error;
  return value;
}

function mekaClock() {
  const timers = new Map();
  return {
    set(callback) { const timer = Symbol(); timers.set(timer, callback); return timer; },
    clear(timer) { timers.delete(timer); },
    drain() { for (const [timer, callback] of [...timers]) { timers.delete(timer); callback(); } },
  };
}

function mekaMakeHarness() {
  let blob = { [FLOW_KV]: flowEmptyStore() };
  let now = Date.now();
  const hostTimers = mekaClock();
  const pluginTimers = mekaClock();
  const proposals = [];
  const acceptedCards = new Map();
  const settlements = new Map();
  const replies = new Map();
  const forbidden = [];
  const svc = new GhostCardService({
    hasCardSlot: () => true,
    sanitize: sanitizeGhostCardHtml,
    persist: async () => {},
    broadcast: card => { acceptedCards.set(card.callId, card); },
    now: () => now,
  });
  const dispatcher = new GhostPipeDispatcher({
    getGhost: () => ({
      manifest: { id: mekaGhostId, name: mekaGhostId, version: '1.0.0', schemaVersion: 2,
        kind: 'chip', entry: 'main.js', tools: [{ name: 'submit', description: 'fixture' }] },
      namespace: null, dir: '/synthetic/meka-submit', enabled: true,
    }),
    runtimeStateOf: () => 'running',
    spawn: () => { throw Error('No real runtime'); },
    setTimeoutFn: hostTimers.set,
    clearTimeoutFn: hostTimers.clear,
    sendToGhost: (sender, request) => {
      const done = handleToolCall(request).then(async reply => {
        replies.set(request.callId, mekaValue(reply));
        await sendToolResult(request, reply);
      });
      proposals.push(done);
      return true;
    },
  });
  const patchSend = async payload => {
    if (payload.type === 'tool-result') {
      const host = dispatcher.handleToolResult(mekaGhostId, payload);
      settlements.set(payload.callId, { plugin: replies.get(payload.callId), host });
      return host;
    }
    if (payload.type === 'meka-submit-wait-request') return svc.registerMekaSubmitWait(mekaGhostId, payload,
      (callId, sessionId) => !!dispatcher.getPendingCallSignal(mekaGhostId, callId)
        && dispatcher.getPendingCallSessionId(mekaGhostId, callId) === sessionId);
    if (payload.type === 'card-update') {
      const sourceCallId = payload.sourceCallId;
      const signal = sourceCallId && dispatcher.getPendingCallSignal(mekaGhostId, sourceCallId);
      if (sourceCallId) {
        const target = svc.callInfoOf(payload.callId);
        if (!target || !signal || dispatcher.getPendingCallSessionId(mekaGhostId, sourceCallId) !== target.sessionId ||
            !svc.reopenForTool(mekaGhostId, payload.callId, sourceCallId, target)) {
          return { accepted: false, reason: 'fixture-source-not-current' };
        }
      }
      const mekaSourceCurrent = signal ? () => !signal.aborted &&
        dispatcher.getPendingCallSignal(mekaGhostId, sourceCallId) === signal : undefined;
      const update = svc.handleCardUpdate(mekaGhostId, payload, false, undefined, () => true, mekaSourceCurrent, () => true);
      await svc.flushWrites();
      return update;
    }
    if (payload.type === 'tool-progress') return dispatcher.handleToolProgress(mekaGhostId, payload);
    if (payload.type === 'host-request') return { ok: false };
    forbidden.push(payload.type);
    throw Error('Unexpected sandbox capability: ' + payload.type);
  };
  const register = (callId, args = {}) => svc.registerCall(callId, { ghostId: mekaGhostId, tool: 'submit', toolUseId: null,
    sessionId: mekaSession, sessionInstanceId: 'synthetic-local-instance', remoteHostId: null, mekaSubmitModelCall: true,
    ...(args.resume === true ? { mekaSubmitResume: { runId: args.runId, checkpoint: args.checkpoint } } : {}) });
  globalThis.fetch = async (path, options) => {
    assert.equal(path, '/kv', 'fixture must never call network or executors');
    if (options?.method === 'PUT') { blob = JSON.parse(options.body); return { ok: true, status: 204 }; }
    return { ok: true, status: 200, json: async () => structuredClone(blob) };
  };
  globalThis.cindy = { send: patchSend };
  return {
    svc, dispatcher, acceptedCards, settlements, forbidden,
    ledger: runId => blob[FLOW_KV].runs[runId],
    project() {
      const byCallId = new Map([...acceptedCards].map(([callId, card]) => [callId, { ...card, status: 'ready' }]));
      const projection = projectMekaSubmitCards({ version: 0, byCallId, liveCards: [] }, mekaSession);
      return { active: projection.active?.callId ?? null, receipts: projection.receipts.map(card => card.callId) };
    },
    async seed(callId, overrides = {}) {
      const run = flowRepairRun(Object.assign(flowInitialRun(mekaSession), {
        step: 'ticket', committer: 'Synthetic Fixture', facts: { files: [] },
        ticketCandidates: [{ key: 'DEMO-101', label: 'DEMO-101 Synthetic ticket' }],
      }, overrides));
      register(callId);
      if (run.step === 'ticket') await flowAskTicket(run, callId, false);
      else if (run.step === 'reviewers') await flowAskReviewers(run, callId, false);
      else Object.assign(run, { cardCallId: callId, cardStep: run.step, cardAt: Date.now() });
      blob[FLOW_KV].runs[run.runId] = run;
      return run;
    },
    submit(callId, args = {}, alreadyRegistered = false) {
      if (!alreadyRegistered) register(callId, args);
      return dispatcher.callGhostTool({ ghostId: mekaGhostId, tool: 'submit', callId,
        sessionId: mekaSession, args: { ...mekaRunContext, ...args } })
        .then(reply => { svc.finalizeCall(callId); return reply; });
    },
    async untilWaiting(runId) {
      for (let attempt = 0; attempt < 30 && !FLOW_PROGRESS_WAITERS.has(runId); attempt++) await mekaNextTick();
      assert.ok(FLOW_PROGRESS_WAITERS.has(runId), 'production submit must enter the plugin wait');
    },
    async drainPluginWait() {
      for (let attempt = 0; attempt < 12 && FLOW_PROGRESS_WAITERS.size; attempt++) {
        now += 25_000;
        pluginTimers.drain();
        await mekaNextTick();
      }
      assert.equal(FLOW_PROGRESS_WAITERS.size, 0);
      await Promise.all(proposals);
    },
    forceHostTimeout: () => hostTimers.drain(),
    advance(ms) { now += ms; },
    send: patchSend,
    async act(callId, actionId, sessionId = mekaSession) { await handleFlowCardAction({ callId, actionId, sessionId }); },
    installClock() {
      const originalSet = globalThis.setTimeout;
      const originalClear = globalThis.clearTimeout;
      const originalNow = Date.now;
      globalThis.setTimeout = pluginTimers.set;
      globalThis.clearTimeout = pluginTimers.clear;
      Date.now = () => now;
      return () => { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; Date.now = originalNow; };
    },
  };
}

async function mekaCancelAndReopen() {
  const harness = mekaMakeHarness();
  const old = await harness.seed('cancel-old');
  const restore = harness.installClock();
  try {
    const result = harness.submit('cancel-old', {}, true);
    await harness.untilWaiting(old.runId);
    const originalCard = harness.acceptedCards.get('cancel-old');
    const cancel = mekaCardIds(originalCard.html).find(id => id.endsWith(':cancel'));
    assert.ok(cancel);
    harness.advance(2_000);
    await harness.act('cancel-old', cancel);
    const cancelled = mekaValue(await mekaBounded(result, 'card cancellation',
      () => ({ ledger: harness.ledger(old.runId).status, settlements: [...harness.settlements], waits: [...FLOW_PROGRESS_WAITERS.keys()] })));
    const fresh = mekaValue(await mekaBounded(harness.submit('cancel-new'), 'new submit after card cancellation',
      () => ({ settlements: [...harness.settlements], waits: [...FLOW_PROGRESS_WAITERS.keys()] })));
    harness.advance(2_000);
    const before = harness.acceptedCards.get('cancel-old');
    await harness.act('cancel-old', mekaCardIds(originalCard.html).find(id => /:tk:\d+$/.test(id)));
    await harness.seed('fresh-poster', { runId: fresh.runId });
    harness.svc.markMekaSubmitModelCard(mekaGhostId, 'fresh-poster', fresh.runId, () => true);
    harness.advance(2_000);
    await flowAskTicket(harness.ledger(fresh.runId), 'fresh-poster', false);
    const projectedBeforeLate = harness.project();
    harness.advance(2_000);
    const lateCard = await harness.send({ type: 'card-update', callId: 'cancel-old', html: '<p>Synthetic late terminal receipt</p>',
      state: 'done', height: 120, mekaSubmitRunId: old.runId, mekaSubmitPhase: 'receipt' });
    return { cancelled, originalRun: old.runId, originalCard: readMekaSubmitCard(originalCard.html),
      priorLedger: harness.ledger(old.runId).status, fresh,
      previousCardStayedRetired: !mekaCardIds(before.html).length, lateCard, projectedBeforeLate,
      projectedAfterLate: harness.project(), executorRequests: harness.forbidden };
  } finally { restore(); }
}

async function mekaStopOrTimeOut(mode) {
  const harness = mekaMakeHarness();
  const old = await harness.seed(mode + '-old');
  const restore = harness.installClock();
  try {
    const callId = mode + '-old';
    const original = harness.submit(callId, {}, true);
    await harness.untilWaiting(old.runId);
    if (mode === 'stop') {
      harness.dispatcher.cancelSessionCalls(mekaSession);
      harness.dispatcher.cancelSessionCalls(mekaSession);
    } else harness.forceHostTimeout();
    const interrupted = mekaValue(await original);
    const pluginStillWaiting = FLOW_PROGRESS_WAITERS.has(old.runId);
    const ledgerAfterHost = harness.ledger(old.runId).status;
    let reopenResult;
    const reopen = harness.submit(mode + '-retry').then(reply => { reopenResult = mekaValue(reply); });
    for (let attempt = 0; attempt < 8; attempt++) await mekaNextTick();
    const reopenedBeforePluginTimeout = reopenResult ?? null;
    const pendingReopen = harness.dispatcher.pendingCount();
    await harness.drainPluginWait();
    await reopen;
    return { originalRun: old.runId, interrupted, pluginStillWaiting, ledgerAfterHost, reopenedBeforePluginTimeout,
      pendingReopen, reopenResult, lateOriginalResult: harness.settlements.get(callId),
      newCallDrewCard: harness.acceptedCards.has(mode + '-retry'), executorRequests: harness.forbidden };
  } finally { restore(); }
}

async function mekaUnknown() {
  const harness = mekaMakeHarness();
  const old = await harness.seed('unknown-old', { step: 'execute', executionStartedAt: new Date().toISOString(), executionUnknown: true });
  const unknown = mekaValue(await harness.submit('unknown-reopen'));
  const before = harness.ledger(old.runId).status;
  const cancelled = mekaValue(await harness.submit('unknown-cancel', { runId: old.runId, cancel: true }));
  const after = harness.ledger(old.runId).status;
  const reopen = mekaValue(await harness.submit('unknown-next'));
  return { originalRun: old.runId, unknown, before, cancelled, after, reopen,
    pluginResults: [...harness.settlements], executorRequests: harness.forbidden };
}

async function mekaHandoff() {
  const harness = mekaMakeHarness();
  const oldCallId = 'human-owner-card';
  const selected = { name: 'Synthetic Selected', email: 'selected@example.invalid', label: 'Synthetic Selected' };
  const other = { name: 'Synthetic Other', email: 'other@example.invalid', label: 'Synthetic Other' };
  const run = await harness.seed(oldCallId, { step: 'reviewers', ticket: { key: 'DEMO-101' },
    reviewers: { candidates: [selected, other], selected: [selected], confirmed: false } });
  const restore = harness.installClock();
  try {
    const originalWait = harness.submit(oldCallId, {}, true);
    await harness.untilWaiting(run.runId);
    const former = harness.acceptedCards.get(oldCallId);
    const give = mekaCardIds(former.html).find(id => /:ag:[0-9a-f]{16}$/.test(id));
    const formerChoice = mekaCardIds(former.html).find(id => /:vr:1$/.test(id));
    assert.ok(give && formerChoice);
    const reservation = harness.svc.prepareMekaSubmitHandoff(former, give);
    assert.equal(reservation?.isCurrent(), true);
    reservation.record();
    harness.advance(2000);
    await harness.act(oldCallId, give);
    const readOnly = harness.acceptedCards.get(oldCallId);
    const paused = (await mekaBounded(originalWait, 'initial wait after handoff')).result;
    assert.equal(paused.status, 'paused_for_agent');
    assert.equal(paused.runId, run.runId);
    assert.deepEqual(mekaCardIds(readOnly.html), []);
    assert.equal(harness.svc.mekaSubmitCardActionCurrent(former, formerChoice), false);
    await harness.act(oldCallId, formerChoice);
    assert.equal(harness.acceptedCards.get(oldCallId), readOnly);
    const statusReply = await handleToolCall({ tool: 'submit_status', callId: 'paused-status',
      args: { ...mekaRunContext, runId: run.runId } });
    assert.equal(statusReply.result?.status, 'paused_for_agent', JSON.stringify(statusReply));
    const checkpoint = statusReply.result.checkpoint.revision;
    assert.equal(checkpoint, paused.checkpoint.revision);
    harness.advance(2000);
    const staleCard = await harness.send({ type: 'card-update', callId: oldCallId, html: former.html,
      v: 2, state: 'done', mekaSubmitRunId: run.runId, mekaSubmitPhase: 'active' });
    assert.deepEqual(staleCard, { accepted: false, reason: 'meka-submit-handoff-stale' });
    const adviceReply = await harness.submit('agent-advice', { runId: run.runId, checkpoint, analysis: { note: 'Suggestion only' } });
    assert.equal(adviceReply.ok, true, JSON.stringify({ adviceReply, checkpoint, paused: paused.checkpoint }));
    const advised = adviceReply.result;
    assert.equal(advised.status, 'paused_for_agent');
    const adviceCard = harness.acceptedCards.get(oldCallId);
    assert.deepEqual(mekaCardIds(adviceCard.html), []);
    assert.match(adviceCard.html, /Suggestion only/);
    assert.equal(harness.ledger(run.runId).reviewers.selected[0].email, selected.email);
    const injected = mekaValue(await harness.submit('return-with-answers', { runId: run.runId,
      checkpoint: advised.checkpoint.revision, resume: true, answers: { reviewers: [other.email] } }));
    assert.equal(injected.error, 'CHECKPOINT_ANSWERS_LOCKED');
    assert.equal(harness.acceptedCards.get(oldCallId), adviceCard);
    const stale = mekaValue(await harness.submit('return-stale', { runId: run.runId, checkpoint, resume: true }));
    const foreign = mekaValue(await handleToolCall({ tool: 'submit', callId: 'return-foreign',
      args: { session_context: { session_id: 'other-synthetic-task' }, runId: run.runId,
        checkpoint: advised.checkpoint.revision, resume: true } }));
    assert.equal(stale.error, 'CHECKPOINT_STALE');
    assert.equal(foreign.error, 'RUN_NOT_FOUND');
    harness.advance(2000);
    const returning = harness.submit('agent-return', { runId: run.runId, checkpoint: advised.checkpoint.revision, resume: true });
    await harness.untilWaiting(run.runId);
    const returned = harness.acceptedCards.get(oldCallId);
    const revisedChoice = mekaCardIds(returned.html).find(id => /:vr:1:[0-9a-f]{16}$/.test(id));
    const revisedCancel = mekaCardIds(returned.html).find(id => /:cancel:[0-9a-f]{16}$/.test(id));
    assert.ok(revisedChoice && revisedCancel);
    assert.equal(harness.project().active, oldCallId);
    assert.equal(harness.ledger(run.runId).reviewers.selected[0].email, selected.email);
    assert.equal(harness.svc.mekaSubmitCardActionCurrent(returned, revisedChoice), true);
    assert.equal(harness.svc.mekaSubmitCardActionCurrent(former, formerChoice), false);
    await harness.act(oldCallId, revisedChoice, 'other-synthetic-task');
    await harness.act(oldCallId, formerChoice);
    assert.equal(harness.acceptedCards.get(oldCallId), returned);
    assert.equal(harness.ledger(run.runId).reviewers.selected.length, 1);
    harness.advance(2000);
    await harness.act(oldCallId, revisedCancel);
    const cancelled = mekaValue(await mekaBounded(returning, 'returned waiter after cancellation'));
    assert.equal(cancelled.status, 'cancelled');
    const reopened = mekaValue(await harness.submit('new-after-handoff'));
    assert.notEqual(reopened.runId, run.runId);
    return { paused: paused.status, advicePhase: advised.status, sameCallOnReturn: returned.callId,
      returnedStep: 'reviewers', selectionPreserved: true, oldChoiceBlocked: true,
      rejected: [staleCard.reason, injected.error, stale.error, foreign.error], cancelled, reopened, executorRequests: harness.forbidden };
  } finally { restore(); }
}

const mekaOutput = {
  packageSha256: createHash('sha256').update(await readFile(resolve(mekaPlugin, 'main.js'))).digest('hex'),
  sourceSha256: createHash('sha256').update(await readFile(resolve(mekaPlugin, 'src/host/dispatch.js'))).digest('hex'),
  cancel: await mekaCancelAndReopen(),
  stop: await mekaStopOrTimeOut('stop'),
  timeout: await mekaStopOrTimeOut('timeout'),
  unknown: await mekaUnknown(),
  handoff: await mekaHandoff(),
};
console.log(JSON.stringify(mekaOutput, null, 2));

assert.equal(mekaOutput.cancel.cancelled.status, 'cancelled');
assert.notEqual(mekaOutput.cancel.originalRun, mekaOutput.cancel.fresh.runId);
assert.equal(mekaOutput.cancel.projectedAfterLate.active, 'fresh-poster');
assert.equal(mekaOutput.unknown.unknown.error, 'EXECUTION_UNKNOWN');
assert.equal(mekaOutput.unknown.cancelled.error, 'EXECUTION_UNKNOWN');
assert.equal(mekaOutput.unknown.reopen.error, 'EXECUTION_UNKNOWN');
for (const scenario of ['cancel', 'stop', 'timeout', 'unknown', 'handoff']) assert.deepEqual(mekaOutput[scenario].executorRequests, []);
if (process.argv.includes('--require-prompt-reopen')) {
  for (const scenario of ['stop', 'timeout']) {
    assert.ok(mekaOutput[scenario].reopenedBeforePluginTimeout,
      scenario + ': reopen is waiting on the previous plugin wait budget');
  }
}
