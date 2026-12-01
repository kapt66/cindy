import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import ts from 'typescript';

const mekaPath = '../cindy-meka-plugins/meka-submit/';
const [mekaCode, mekaManifestRaw] = await Promise.all([
  readFile(mekaPath + 'main.js', 'utf8'),
  readFile(mekaPath + 'ghost.json', 'utf8').then(JSON.parse),
]);
const mekaIndexPath = 'apps/desktop/src/main/cindy-brain/index.ts';
const mekaIndex = ts.createSourceFile(mekaIndexPath, await readFile(mekaIndexPath, 'utf8'), ts.ScriptTarget.Latest, true);
function mekaHostExpression(name, kind) {
  const matches = [];
  function visit(node) {
    if (node.kind === kind && node.name?.getText(mekaIndex) === name) {
      matches.push(kind === ts.SyntaxKind.FunctionDeclaration ? node.getText(mekaIndex) : node.initializer.getText(mekaIndex));
    }
    ts.forEachChild(node, visit);
  }
  visit(mekaIndex);
  assert.equal(matches.length, 1, 'Expected unique real Main entrypoint: ' + name);
  return matches[0];
}
const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: [
    ...['cardService', 'cardSanitizer', 'cardActionDispatch', 'confirmSlot', 'mekaSubmitApproval', 'ghostExecutorSlot', 'pipeDispatcher']
      .map(name => "export * from './apps/desktop/src/main/cindy-brain/" + name + ".ts';"),
    "export { readMekaSubmitCard } from './apps/desktop/src/shared/mekaSubmitCard.ts';",
    "export { validateGhostManifest } from './apps/desktop/src/shared/ghost.ts';",
    "import { installedGhostStoragePart } from './apps/desktop/src/shared/pluginIdentity.ts';",
    "export { installedGhostStoragePart };",
    "import { verifyInstalledMarketManifest } from './apps/desktop/src/main/plugin-market/installedManifestIdentity.ts';",
    "import { readMekaSubmitCard as mekaReadCard } from './apps/desktop/src/shared/mekaSubmitCard.ts';",
    "import { MEKA_SUBMIT_CONFIRM_ACTION_RE } from './apps/desktop/src/main/cindy-brain/mekaSubmitApproval.ts';",
    "export function mekaComposition(ports) {",
    "const { getGhostManager, readMekaMarketInstallation, readInstalledGhostManifestIdentity, findGhostForInstanceId, findGhostForPhysicalStoragePart, mekaDevPluginsSingleton, getActiveDataOwnerPushStamp, getGhostCard, isGhostOwnerStampCurrent, isAppSessionBoundaryPending, getGhostCardService, mekaSubmitApproval } = ports;",
    "const readMekaSubmitCard = mekaReadCard;",
    mekaHostExpression('mekaBatchMarketIdentity', ts.SyntaxKind.FunctionDeclaration),
    mekaHostExpression('mekaBatchExecutorIdentity', ts.SyntaxKind.FunctionDeclaration),
    "return { mekaBatchExecutorIdentity, mekaSourceEligible: " + mekaHostExpression('mekaSourceEligible', ts.SyntaxKind.PropertyAssignment) +
      ", prepareMekaSubmitAction: " + mekaHostExpression('prepareMekaSubmitAction', ts.SyntaxKind.PropertyAssignment) + " }; }",
  ].join('\n') },
  platform: 'node', format: 'cjs', bundle: true, write: false, logLevel: 'error', external: ['electron'],
});
const mekaModule = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(mekaModule, mekaModule.exports, createRequire(import.meta.url));
const { GhostCardService, sanitizeGhostCardHtml, GhostCardActionDispatcher, GhostConfirmSlot, MekaSubmitApproval,
  createGhostExecutorSlot, GhostPipeDispatcher, runMekaApprovedExecutor, readMekaSubmitCard,
  mekaComposition, installedGhostStoragePart, validateGhostManifest } = mekaModule.exports;
const mekaValidation = validateGhostManifest(mekaManifestRaw);
assert.equal(mekaValidation.ok, true, JSON.stringify(mekaValidation));
const mekaManifest = mekaValidation.manifest;
const mekaSession = 'synthetic-batch-task';
const mekaCard = 'synthetic-batch-card';
const mekaTarget = 'meka-p4';
const mekaContext = { session_id: mekaSession, user_name: 'Fixture Operator', workdir: 'C:\\Fixture',
  workdir_is_local: true, workdir_is_read_only: false };
const mekaFacts = {
  p4RootPath: 'C:\\Fixture', changelists: [{ id: '12345', description: 'FIX-101 Synthetic change', fileCount: 1 }],
  staged: [{ path: 'C:\\Fixture\\src\\example.txt', action: 'edit', change: '12345' }],
};
const mekaTick = () => new Promise(setImmediate);
async function mekaUntil(get, label, info) {
  for (let attempts = 0; attempts < 60; attempts += 1) {
    const result = get();
    if (result) return result;
    await mekaTick();
  }
  assert.fail(label + ': ' + JSON.stringify(info?.()));
}

function mekaFixture(scenario) {
  let kv = {};
  let now = 1_796_110_000_000;
  let onHost;
  let sequence = 0;
  const accepted = new Map();
  const receipts = [];
  const pending = [];
  const trace = [];
  const writes = [];
  const native = [];
  const diagnostic = [];
  const devSource = scenario === 'development-source';
  const submitGhost = {
    manifest: devSource ? { ...mekaManifest, id: 'meka-dev-meka-submit-1234abcd' } : mekaManifest,
    instanceKey: devSource ? '_root__meka-dev-meka-submit-1234abcd' : mekaManifest.id,
    namespace: null, namespaceState: 'confirmed', enabled: true,
  };
  const mekaCaller = installedGhostStoragePart(submitGhost);
  assert.equal(mekaCaller, submitGhost.instanceKey);
  const execGhost = { manifest: { id: mekaTarget, name: 'Fixture Executor', version: '1.2.9',
    tools: [{ name: 'p4_submit' }], confirm: true }, namespace: null, namespaceState: 'confirmed', enabled: true };
  const getGhost = id => id === mekaCaller ? submitGhost : id === mekaTarget ? execGhost : null;
  const svc = new GhostCardService({ now: () => now, hasCardSlot: () => true, sanitize: sanitizeGhostCardHtml,
    persist: async () => {}, broadcast: card => { accepted.set(card.callId, card); } });
  const confirmations = new GhostConfirmSlot({ getGhost, now: () => now, async showConfirm(params) {
    native.push(params);
    if (scenario === 'expires-at-dialog') now += 120_001;
    return scenario !== 'native-decline';
  } });
  const host = mekaComposition({
    getGhostManager: () => ({ approvedInstallEvidence: id => getGhost(id) && { packageSha256: 'a'.repeat(64) } }),
    readMekaMarketInstallation: id => {
      if (id !== submitGhost.manifest.id && id !== mekaTarget) return { kind: 'missing' };
      return { kind: 'found', record: { installed: true, sha256: 'a'.repeat(64),
        source: (devSource && id === submitGhost.manifest.id) || (scenario === 'development-target' && id === mekaTarget)
          ? 'manual' : 'market', rawManifestSha256: 'b'.repeat(64) } };
    },
    readInstalledGhostManifestIdentity: () => ({ rawManifestSha256: 'b'.repeat(64) }),
    findGhostForInstanceId: getGhost,
    findGhostForPhysicalStoragePart: getGhost,
    mekaDevPluginsSingleton: { logicalPluginIdForRuntime: id => devSource && id === mekaCaller ? mekaManifest.id : undefined },
    getActiveDataOwnerPushStamp: () => 'synthetic-owner',
    getGhostCard: async id => accepted.get(id) ?? null,
    isGhostOwnerStampCurrent: stamp => stamp === 'synthetic-owner',
    isAppSessionBoundaryPending: () => false,
    getGhostCardService: () => svc,
    mekaSubmitApproval: { noteMekaAction: action => approval.noteMekaAction(action) },
  });
  const approval = new MekaSubmitApproval({
    now: () => now,
    resolveTarget: host.mekaBatchExecutorIdentity,
    mekaSourceEligible: host.mekaSourceEligible,
    confirm: async (id, body) => {
      const reply = await confirmations.handleMekaBatchRequest(id, body);
      trace.push({ stage: 'native', confirmed: reply.confirmed, error: reply.errorCode });
      return reply.ok && reply.confirmed === true;
    },
  });
  const pipe = new GhostPipeDispatcher({ getGhost, spawn: () => { throw Error('fixture must not spawn'); },
    runtimeStateOf: () => 'running', setTimeoutFn: () => Symbol(), clearTimeoutFn() {},
    sendToGhost(id, request) {
      if (id === mekaCaller) {
        pending.push(Promise.resolve().then(() => onHost(structuredClone(request))));
      } else {
        assert.equal(id, mekaTarget);
        pending.push(Promise.resolve().then(async () => {
          const result = await confirmations.handleRequest(id, { body: 'Fixture P4 review', callId: request.callId });
          trace.push({ stage: 'executor-confirm', adopted: result.confirmed });
          if (result.confirmed) writes.push(request.args);
          pipe.handleToolResult(id, { type: 'tool-result', callId: request.callId, ok: result.confirmed === true,
            ...(result.confirmed ? { result: { status: 'submitted', reviewId: 90001,
              reviewUrl: 'https://fixture.invalid/reviews/90001', state: 'needs_review' } } : { errorCode: 'PERMISSION_DENIED' }) });
        }));
      }
      return true;
    },
  });
  const executor = createGhostExecutorSlot({
    mekaBatch: approval, available: id => id === mekaTarget,
    declared: id => getGhost(id)?.manifest.executor?.targets ?? [],
    async run(_caller, request, { mekaBinding, sessionId }) {
      assert.ok(mekaBinding, 'fixture must never exercise legacy execution');
      return runMekaApprovedExecutor(mekaBinding, () => pipe.callGhostTool({
        ghostId: request.ghostId, namespace: null, tool: request.tool, args: request.args, sessionId,
        callId: 'synthetic-executor-' + ++sequence,
      }));
    },
  });
  let sentApproval;
  let sentExecutor;
  const send = async wire => {
    const payload = structuredClone(wire);
    if (payload.type === 'tool-result') return pipe.handleToolResult(mekaCaller, payload);
    if (payload.type === 'meka-submit-wait-request') return svc.registerMekaSubmitWait(mekaCaller, payload,
      (callId, sessionId) => Boolean(pipe.getPendingCallSignal(mekaCaller, callId)) &&
        pipe.getPendingCallSessionId(mekaCaller, callId) === sessionId);
    if (payload.type === 'card-update') {
      const source = payload.sourceCallId;
      const signal = source && pipe.getPendingCallSignal(mekaCaller, source);
      if (source) {
        const target = svc.callInfoOf(payload.callId);
        assert.ok(signal && target && svc.reopenForTool(mekaCaller, payload.callId, source, target));
      }
      const result = svc.handleCardUpdate(mekaCaller, payload, false, undefined, () => true,
        signal ? () => !signal.aborted && pipe.getPendingCallSignal(mekaCaller, source) === signal : undefined,
        () => true);
      if (!result.accepted) diagnostic.push({ stage: 'card', reason: result.reason, state: payload.state });
      if (result.accepted && readMekaSubmitCard(accepted.get(payload.callId)?.html ?? '')?.phase === 'receipt') receipts.push(payload.callId);
      return { ok: true };
    }
    if (payload.type === 'meka-submit-batch-approve') {
      sentApproval = structuredClone(payload);
      if (scenario === 'wrong-revision') payload.revision = 'ffffffffffffffff';
      const result = await approval.approve(mekaCaller, payload, () => scenario !== 'wrong-sender');
      trace.push({ stage: 'approve', ok: result.ok, error: result.errorCode });
      if (result.ok && scenario === 'expires-before-execute') now += 15 * 60_000 + 1;
      return result;
    }
    if (payload.type === 'executor-request') {
      assert.equal(payload.tool, 'p4_submit', 'no other executor may be reached in the isolated fixture');
      sentExecutor = structuredClone(payload);
      if (scenario === 'wrong-args') payload.args.files = ['C:\\Fixture\\src\\other.txt'];
      const result = await executor.handle(mekaCaller, payload);
      trace.push({ stage: 'execute', ok: result.ok, error: result.errorCode });
      return result;
    }
    if (payload.type === 'host-request') return { ok: false };
    if (payload.type === 'tool-progress') return pipe.handleToolProgress(mekaCaller, payload);
    throw Error('Unexpected isolated host capability: ' + payload.type);
  };
  class MekaDate extends Date {
    static now() { return now; }
  }
  runInNewContext(mekaCode, {
    URL, TextEncoder, structuredClone, Date: MekaDate, console,
    setTimeout(callback, delay) {
      if (delay < 25_000) queueMicrotask(() => { now += Number(delay) || 0; callback(); });
      return Symbol();
    },
    clearTimeout() {},
    fetch: async (path, init = {}) => {
      assert.equal(path, '/kv');
      if (init.method === 'PUT') { kv = JSON.parse(init.body); return { ok: true, status: 204 }; }
      return { ok: true, status: 200, json: async () => structuredClone(kv) };
    },
    cindy: {
      onHostMessage(handler) { onHost = handler; },
      send,
      confirm() { assert.fail('fixture must not exercise legacy confirmation'); },
      async fetch({ url, method }) {
        const path = new URL(url).pathname;
        const data = path.endsWith('/jira/issues') ? { items: [{ key: 'FIX-101', summary: 'Synthetic change' }] }
          : path.endsWith('/api/people') ? { items: [{ email: 'fixture@example.invalid', name: 'Fixture Reviewer' }] }
          : path.endsWith('/api/submissions') && method === 'POST' ? { submission: { jiraKey: 'FIX-101' } }
          : path.endsWith('/api/submissions') ? { artifacts: [] }
          : path.endsWith('/links/p4') ? { artifact: { id: 'synthetic' }, nextAction: { mode: 'create' } } : { };
        return { ok: true, status: 200, body: JSON.stringify({ data }) };
      },
    },
  });
  const dispatcher = new GhostCardActionDispatcher({
    now: () => now, getGhost, isRunning: () => true, wake: async () => {},
    resolveLiveInfo: id => svc.callInfoOf(id), resolvePersistedCard: async id => accepted.get(id) ?? null,
    reopenForAction: (id, info) => svc.reopenForAction(id, info),
    sendToGhost(id, event) {
      assert.equal(id, mekaCaller);
      pending.push(Promise.resolve().then(() => onHost(structuredClone(event))));
    },
    prepareMekaSubmitAction: host.prepareMekaSubmitAction,
  });
  return {
    trace, writes, native, diagnostic, receipts,
    get sentApproval() { return sentApproval; },
    get sentExecutor() { return sentExecutor; },
    get run() { return Object.values(kv.flow?.runs ?? {})[0]; },
    tool(callId, args) {
      svc.registerCall(callId, { ghostId: mekaCaller, tool: 'submit', sessionId: mekaSession, toolUseId: null,
        sessionInstanceId: 'synthetic-instance', remoteHostId: null, mekaSubmitModelCall: true,
        ...(args.resume ? { mekaSubmitResume: { runId: args.runId, checkpoint: args.checkpoint } } : {}) });
      return pipe.callGhostTool({ namespace: null, ghostId: mekaCaller, tool: 'submit', callId, sessionId: mekaSession,
        args: { session_context: mekaContext, ...args } }).then(reply => { svc.finalizeCall(callId); return reply; });
    },
    action(regex) { return (accepted.get(mekaCard)?.html.match(/data-ghost-action="[^"]+"/g) ?? [])
      .map(match => match.slice(19, -1)).find(actionId => regex.test(actionId)); },
    get html() { return accepted.get(mekaCard)?.html ?? ''; },
    async act(actionId) {
      assert.ok(actionId);
      now += 2000;
      const offset = pending.length;
      const dispatch = await dispatcher.dispatch(mekaCard, actionId);
      if (dispatch.ok) await pending[offset];
      await mekaTick();
      return dispatch;
    },
    status: () => pipe.callGhostTool({ namespace: null, ghostId: mekaCaller, tool: 'submit_status',
      callId: 'synthetic-status-' + ++sequence, sessionId: mekaSession, args: { session_context: mekaContext } }),
    replay: () => executor.handle(mekaCaller, sentExecutor),
  };
}

async function mekaExercise(scenario, handoff = false) {
  const fixture = mekaFixture(scenario);
  void fixture.tool(mekaCard, { changes: mekaFacts, hint: 'FIX-101' });
  const next = regex => mekaUntil(() => fixture.action(regex), String(regex),
    () => ({ step: fixture.run?.step, scopes: fixture.run?.scopes, diagnostic: fixture.diagnostic,
      actions: fixture.html.match(/data-ghost-action="[^"]+"/g) }));
  const started = await fixture.act(await next(/:tk:0$/));
  assert.equal(started.ok, true, JSON.stringify({ started, diagnostic: fixture.diagnostic }));
  assert.equal((await fixture.act(await next(/:fl:all$/))).ok, true);
  assert.equal((await fixture.act(await next(/:fl:done$/))).ok, true);
  if (fixture.action(/:rv:create$/)) await fixture.act(fixture.action(/:rv:create$/));
  assert.equal((await fixture.act(await next(/:vr:0$/))).ok, true);
  assert.equal((await fixture.act(await next(/:vr:done$/))).ok, true);
  const oldAction = await next(/:cx$/);
  let actionId = oldAction;
  let stale;
  if (handoff) {
    assert.equal((await fixture.act(await next(/:ag:[0-9a-f]{16}$/))).ok, true);
    const status = await fixture.status();
    assert.equal(status.result?.status, 'paused_for_agent');
    const checkpoint = status.result.checkpoint.revision;
    void fixture.tool('synthetic-return', { runId: fixture.run.runId, checkpoint, resume: true });
    actionId = await next(/:cx:[0-9a-f]{16}$/);
    stale = await fixture.act(oldAction);
    assert.deepEqual(stale, { ok: false, reason: 'meka-submit-confirmation-stale' });
    assert.equal(fixture.native.length, 0);
  }
  const clicked = await fixture.act(actionId);
  assert.equal(clicked.ok, true);
  assert.equal(fixture.sentApproval?.entries.length, 1);
  if (handoff) assert.equal(fixture.sentApproval.revision, actionId.split(':').at(-1));
  let repeated;
  if (scenario === 'accepted') {
    assert.equal(fixture.writes.length, 1, JSON.stringify({ trace: fixture.trace, diagnostic: fixture.diagnostic }));
    assert.equal(fixture.native.length, 1);
    assert.deepEqual(fixture.writes[0], fixture.sentApproval.entries[0].args);
    assert.deepEqual(fixture.writes[0], fixture.sentExecutor.args);
    assert.equal(fixture.run.receipt.status, 'completed');
    assert.equal(fixture.receipts.length, 1, JSON.stringify({ trace: fixture.trace, diagnostic: fixture.diagnostic }));
    repeated = (await fixture.replay()).errorCode;
    assert.equal(repeated, 'PERMISSION_DENIED');
    assert.equal(fixture.writes.length, 1);
  } else {
    assert.equal(fixture.writes.length, 0);
    const expected = {
      'native-decline': ['approve', 'MEKA_BATCH_NOT_CONFIRMED', 1],
      'expires-at-dialog': ['approve', 'MEKA_BATCH_EXPIRED', 1],
      'expires-before-execute': ['execute', 'PERMISSION_DENIED', 1],
      'wrong-revision': ['approve', 'PERMISSION_DENIED', 0],
      'wrong-sender': ['approve', 'PERMISSION_DENIED', 0],
      'development-source': ['approve', 'MEKA_BATCH_SOURCE_UNTRUSTED', 0],
      'development-target': ['approve', 'MEKA_BATCH_TARGET_UNSUPPORTED', 0],
      'wrong-args': ['execute', 'PERMISSION_DENIED', 1],
    }[scenario];
    assert.deepEqual([fixture.trace.at(-1)?.stage, fixture.trace.at(-1)?.error, fixture.native.length], expected);
  }
  return { scenario, handoff, stale, nativeDialogs: fixture.native.length, writes: fixture.writes.length,
    trace: fixture.trace, receiptCount: fixture.receipts.length, repeated, diagnostic: fixture.diagnostic };
}

const results = [];
for (const [scenario, handoff] of [
  ['accepted', false], ['accepted', true], ['native-decline', true], ['expires-at-dialog', true],
  ['expires-before-execute', true], ['wrong-revision', true], ['wrong-sender', false],
  ['development-source', false], ['development-target', false], ['wrong-args', true],
]) results.push(await mekaExercise(scenario, handoff));
console.log(JSON.stringify({ sha256: createHash('sha256').update(mekaCode).digest('hex'), results }, null, 2));
