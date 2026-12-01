import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';

const mekaPlugin = resolve(process.argv[2] ?? '../cindy-meka-plugins/meka-submit');
const mekaMain = await readFile(resolve(mekaPlugin, 'main.js'), 'utf8');
const mekaSource = buildSync({
  entryPoints: [resolve(mekaPlugin, 'src/index.js')],
  bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'error',
}).outputFiles[0].text;
const mekaContext = { session_id: 'meka-facts-fixture', user_name: 'Synthetic User' };
const mekaRemote = 'synthetic-remote';
const mekaGit = (changes, args = { instanceId: mekaRemote }, extra = {}) => ({
  ghostId: 'mcpr-project-manager', tool: 'git_status', args,
  result: { current: { branch: 'feature/fixture' }, changes, ...extra },
});
const mekaP4 = {
  ghostId: 'meka-p4', tool: 'p4_status', args: {},
  result: { p4RootPath: 'C:/synthetic/workspace', changelists: [],
    openedFiles: [{ path: 'C:/synthetic/workspace/App/Example.cs', action: 'edit' }] },
};
const mekaStatus = {
  ghostId: 'mcpr-project-manager', tool: 'git_submit_status', args: { instanceId: mekaRemote },
  result: { current: { branch: 'feature/fixture' }, policy: { allowedTypes: ['feature'] },
    submodules: [{ path: 'packages/preview', initialized: true }] },
};
const mekaChanges = [mekaGit([{ path: 'src/Preview.ts', status: 'M' }])];
const mekaP4StatusPayload = {
  p4RootPath: 'C:/synthetic/workspace', source: 'settings',
  staged: [], unstaged: Array.from({ length: 4 }, (_, index) => ({
    path: `C:/synthetic/workspace/App/Synthetic${index}.cs`, action: 'edit', source: 'opened', change: 'default',
  })),
  changelists: Array.from({ length: 7 }, (_, index) => ({
    id: String(200 + index), description: index === 0 ? 'DEMO-101' : 'Synthetic pending change', fileCount: 0,
  })),
};
const mekaP4Wire = { ok: true, result: mekaP4StatusPayload };
const mekaP4Wrap = result => ({ ghostId: 'meka-p4', tool: 'p4_status', args: {}, result });
const mekaCases = {
  'missing changes': {},
  'empty array': { changes: [] },
  'null changes': { changes: null },
  'stringified array': { changes: JSON.stringify(mekaChanges) },
  'unrecognized entry': { changes: [{ answer: 42 }] },
  'null array entry': { changes: [null] },
  'mixed valid and invalid': { changes: [...mekaChanges, { answer: 42 }] },
  'missing instanceId': { changes: [mekaGit([{ path: 'src/Preview.ts' }], {})] },
  'invalid Git file record': { changes: [mekaGit([{ status: 'M' }])] },
  'explicitly incomplete Git result': { changes: [mekaGit([{ path: 'src/Preview.ts' }], undefined, { complete: false })] },
  'successful executor with zero changes': { changes: [mekaGit([])] },
  'status metadata without files': { changes: [mekaStatus] },
  'P4 missing workspace root': { changes: [{ ...mekaP4, result: { ...mekaP4.result, p4RootPath: undefined } }] },
  'wrapped error plus valid Git': { changes: [...mekaChanges,
    { ghostId: 'meka-p4', tool: 'p4_status', args: {}, result: { ok: false, error: { code: 'UNSUPPORTED' } } }] },
  'double wrapped Git result': { changes: [{ ...mekaChanges[0], result: { ok: true, result: mekaChanges[0].result } }] },
  'unverified Git submodule': { changes: [mekaGit([{ path: 'src/Preview.ts' }],
    { instanceId: mekaRemote, submodulePath: 'packages/preview' })] },
  'valid wrapped Git result': { changes: mekaChanges },
  'valid wrapped P4 and Git results': { changes: [mekaP4, ...mekaChanges] },
  'valid status and registered submodule changes': { changes: [mekaStatus,
    mekaGit([{ path: 'src/Preview.ts' }], { instanceId: mekaRemote, submodulePath: 'packages/preview' })] },
  'valid P4 wrapped with staged zero and four unstaged': { changes: [mekaP4Wrap(mekaP4Wire.result)] },
  'valid P4 direct with staged zero and four unstaged': { changes: [mekaP4Wire.result] },
  'valid P4 direct without optional changelists': { changes: [{ ...mekaP4Wire.result, changelists: undefined }] },
  'rewritten P4 with relative paths despite root': { changes: [mekaP4Wrap({ ...mekaP4Wire.result,
    unstaged: mekaP4StatusPayload.unstaged.map(file => ({ ...file, path: file.path.split('/').at(-1) })),
  })] },
  'rewritten P4 preserves paths but drops action metadata': { changes: [mekaP4Wrap({ ...mekaP4Wire.result,
    unstaged: mekaP4StatusPayload.unstaged.map(({ path }) => ({ path })),
  })] },
  'P4 real outer result wrapped again': { changes: [mekaP4Wrap(mekaP4Wire)] },
  'P4 declared incomplete scan': { changes: [mekaP4Wrap({ ...mekaP4Wire.result, scanIncomplete: { note: 'Synthetic read failure' } })] },
};

function mekaMakeFactsHarness(code) {
  let mekaKv = {};
  let mekaHandler;
  let mekaSequence = 0;
  let mekaElapsed = 0;
  const mekaSent = [];
  const mekaEpoch = Date.now();
  class MekaFixtureDate extends Date {
    static now() { return mekaEpoch + mekaSequence * 2000 + mekaElapsed; }
  }
  runInNewContext(code, {
    Date: MekaFixtureDate,
    setTimeout(callback, delay) { mekaElapsed += delay; queueMicrotask(callback); return 1; },
    clearTimeout() {}, structuredClone, TextEncoder, URL, console,
    fetch: async (path, init = {}) => {
      assert.equal(path, '/kv', 'No real network in the fixture');
      if (init.method === 'PUT') { mekaKv = JSON.parse(init.body); return { ok: true, status: 204 }; }
      return { ok: true, status: 200, json: async () => structuredClone(mekaKv) };
    },
    cindy: {
      onHostMessage(handler) { mekaHandler = handler; },
      async send(message) {
        mekaSent.push(message);
        if (message.type === 'meka-submit-wait-request' || message.type === 'host-request') return { ok: false };
        assert.ok(['card-update', 'tool-result'].includes(message.type), 'Unexpected capability: ' + message.type);
        return { ok: true };
      },
      confirm() { assert.fail('A facts operation must not open approval'); },
    },
  });
  return {
    async tool(extra = {}, tool = 'submit') {
      const callId = 'facts-call-' + ++mekaSequence;
      const start = mekaSent.length;
      await mekaHandler({ type: 'tool-call', callId, tool, args: { session_context: mekaContext, ...extra } });
      const sent = mekaSent.slice(start);
      const result = sent.find(message => message.type === 'tool-result' && message.callId === callId);
      assert.ok(result, 'Expected a wire tool-result');
      const runId = result.result?.runId ?? result.details?.runId;
      const run = mekaKv.flow?.runs?.[runId];
      const card = sent.findLast(message => message.type === 'card-update');
      return { callId, runId, status: result.result?.status, error: result.errorCode, reason: result.message,
        step: result.result?.step, factsIgnored: result.result?.factsIgnored, next: result.details?.next ?? result.result?.calls,
        cardMade: Boolean(card), userAction: /data-ghost-action="[^"]+:(?:tk|fl):/.test(card?.html ?? ''),
        count: run?.facts?.files?.length, targets: run?.targets?.length, factsRevision: run?.factsRevision };
    },
    async cancelCard(callId) {
      await this.act(callId, /data-ghost-action="([^"]+:cancel)"/);
    },
    async act(callId, pattern) {
      const card = mekaSent.findLast(message => message.type === 'card-update' && message.callId === callId);
      const actionId = card?.html.match(pattern)?.[1];
      assert.ok(actionId, 'Expected action in actual card');
      ++mekaSequence;
      await mekaHandler({ type: 'event', name: 'card-action', callId, actionId, sessionId: mekaContext.session_id });
      const latest = mekaSent.findLast(message => message.type === 'card-update' && message.callId === callId);
      return { kind: latest.ui?.kind, files: latest.ui?.files?.length,
        selected: latest.ui?.files?.filter(file => file.selected).length,
        hasScopeActions: /data-ghost-action="[^"]+:fl:/.test(latest?.html ?? '') };
    },
    record(runId) { return mekaKv.flow?.runs?.[runId]?.status; },
  };
}

async function mekaMeasureFacts(code) {
  const mekaResults = {};
  for (const [name, args] of Object.entries(mekaCases)) {
    mekaResults[name] = await mekaMakeFactsHarness(code).tool(args);
  }
  const h = mekaMakeFactsHarness(code);
  const original = await h.tool({ changes: mekaChanges });
  await h.cancelCard(original.callId);
  const fresh = await h.tool();
  const retries = [];
  for (let attempt = 0; attempt < 3; attempt++) retries.push(await h.tool({ runId: fresh.runId, changes: [] }));
  const oldRunIdWithNewFacts = await h.tool({ runId: original.runId, changes: mekaChanges });
  const sameFacts = await h.tool({ runId: fresh.runId, changes: mekaChanges });
  const otherFacts = await h.tool({ runId: fresh.runId, changes: [mekaGit([{ path: 'src/Other.ts' }])] });
  const freshResult = { original, priorRunAfterCancel: h.record(original.runId), fresh, retries, oldRunIdWithNewFacts, sameFacts, otherFacts };
  const mekaMetadataRun = mekaMakeFactsHarness(code);
  const metadataOnly = await mekaMetadataRun.tool({ changes: [mekaStatus] });
  const metadataThenFiles = await mekaMetadataRun.tool({ runId: metadataOnly.runId, changes: [mekaStatus, ...mekaChanges] });
  const metadataThenRefresh = await mekaMetadataRun.tool({ runId: metadataOnly.runId, changes: [mekaStatus, ...mekaChanges], refreshFacts: true });
  const p4 = mekaMakeFactsHarness(code);
  const p4Original = await p4.tool({ changes: [mekaP4Wrap(mekaP4Wire.result)] });
  await p4.cancelCard(p4Original.callId);
  const p4FreshRun = await p4.tool();
  const p4Wrapped = await p4.tool({ runId: p4FreshRun.runId, changes: [mekaP4Wrap(mekaP4Wire.result)] });
  const p4Direct = await p4.tool({ runId: p4FreshRun.runId, changes: [mekaP4Wire.result] });
  const p4WithoutChangelists = await p4.tool({ runId: p4FreshRun.runId, changes: [{ ...mekaP4Wire.result, changelists: undefined }] });
  const p4Scope = await p4.act(p4Wrapped.callId, /data-ghost-action="([^"]+:tk:0)"/);
  return { sha256: createHash('sha256').update(code).digest('hex'), cases: mekaResults, freshResult,
    metadataRecovery: { metadataOnly, metadataThenFiles, metadataThenRefresh },
    p4Recovery: { p4Original, p4FreshRun, p4Wrapped, p4Direct, p4WithoutChangelists, p4Scope } };
}

const mekaEvidence = { bundled: await mekaMeasureFacts(mekaMain), source: await mekaMeasureFacts(mekaSource) };
console.log(JSON.stringify(mekaEvidence, null, 2));
for (const evidence of Object.values(mekaEvidence)) {
  assert.equal(evidence.freshResult.priorRunAfterCancel, 'cancelled');
  assert.notEqual(evidence.freshResult.original.runId, evidence.freshResult.fresh.runId);
  assert.ok(evidence.freshResult.retries.every(result => result.error && !result.cardMade));
  assert.equal(evidence.cases['missing changes'].status, 'need_facts');
  for (const name of ['empty array', 'null changes', 'stringified array']) {
    assert.equal(evidence.cases[name].error, 'FACTS_INVALID');
    assert.ok(evidence.cases[name].reason);
  }
  assert.equal(evidence.freshResult.oldRunIdWithNewFacts.error, 'RUN_NOT_ACTIVE');
  assert.equal(evidence.freshResult.sameFacts.runId, evidence.freshResult.fresh.runId);
  assert.ok(evidence.freshResult.sameFacts.userAction);
  for (const [name, result] of Object.entries(evidence.cases)) {
    if (name.startsWith('valid ')) assert.ok(result.status === 'awaiting_user' && result.userAction, name + ': must stop on a real user card');
  }
  assert.equal(evidence.p4Recovery.p4Wrapped.runId, evidence.p4Recovery.p4FreshRun.runId);
  assert.equal(evidence.p4Recovery.p4Wrapped.count, 4);
  assert.ok(evidence.p4Recovery.p4Scope.hasScopeActions, 'P4 unstaged files must reach a range card after the human chooses the issue');
  assert.equal(evidence.p4Recovery.p4Scope.files, 4);
  assert.equal(evidence.p4Recovery.p4Scope.selected, 0);
}
