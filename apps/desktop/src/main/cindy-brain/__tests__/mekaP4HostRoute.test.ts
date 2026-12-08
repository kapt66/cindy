import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGhostPageBridge } from '../../../shared/ghostPageBridge.js';
import { handleMekaP4ElectronRequest, readApprovedMekaP4Plugin, dispatchMekaP4HostRequest, type MekaP4HostRouteDeps, type MekaP4Run } from '../mekaP4HostRoute.js';
import type { ExecP4, P4Record } from '../../meka-p4-host/index.js';
import { createGhostInstallReceipt, GhostInstallReceiptStore } from '../ghostInstallReceipt.js';
import { validateGhostManifest } from '../../../shared/ghost.js';
import { installedMarketManifestIdentity } from '../../plugin-market/installedManifestIdentity.js';
import { readInstalledGhostManifestSnapshot } from '../../installedGhostManifest.js';
import { PluginMarketLedger } from '../../plugin-market/ledger.js';
import { loadConnectionAudienceResolver } from '../connectionAudienceResolver.js';

let directory: string;
beforeEach(async () => { directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'meka-p4-route-'))); });
afterEach(async () => { vi.useRealTimers(); await rm(directory, { recursive: true, force: true }); });

function fixture(overrides: Partial<MekaP4HostRouteDeps> = {}) {
  const execP4 = vi.fn<ExecP4>(async ([cmd], { directory: root }): Promise<P4Record[]> =>
    cmd === 'info' ? [{ clientName: 'client', userName: 'user', clientRoot: root }] : []);
  const runs = vi.fn(async () => []);
  const session = vi.fn(async () => ({ workingDir: directory, status: 'active', remoteHostId: null }));
  const deps: MekaP4HostRouteDeps = {
    current: () => true, approvedPlugin: () => ({ id: 'meka-workspace', revision: 'receipt-1' }),
    focusedSession: () => 'focused', callSession: (instance, callId) => instance === 'verified-instance' && callId === 'live' ? 'task-1' : undefined,
    session, runs, policy: vi.fn(), journalDirectory: path.join(directory, 'unused'), execP4, ...overrides,
  };
  const send = vi.fn(async payload => dispatchMekaP4HostRequest(deps, 'verified-instance', payload));
  const bridge = createGhostPageBridge({ ping: async () => ({ ok: true, id: 'verified-instance' }), send }).api;
  return { bridge, send, execP4, runs, session };
}
describe('Meka P4 cindy.request route', () => {
  const focusedRequest = { kind: 'meka-p4', action: 'focused_session' };

  it('projects only the eligible focused local task to the approved workspace plugin', async () => {
    const session = vi.fn(async () => ({ status: 'active', workingDir: directory, title: 'Review task', agentDeviceId: 'remote-agent' }));
    const h = fixture({ session });
    expect(await h.bridge.request(focusedRequest)).toEqual({
      ok: true, result: { sessionId: 'focused', title: 'Review task', workingDir: directory },
    });
    expect(session).toHaveBeenCalledExactlyOnceWith('focused');
    expect(h.runs).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });

  it('returns the local session ID for a focused PSB task without requiring a working directory', async () => {
    const h = fixture({ session: async () => ({ status: 'active', workingDir: null, title: 'Remote review', remoteHostId: 'psb:upstream' }) });
    expect(await h.bridge.request(focusedRequest)).toEqual({
      ok: true, result: { sessionId: 'focused', title: 'Remote review', isPsbRemote: true },
    });
  });

  it('denies the meka-p4 plugin and skips the read if no task is focused', async () => {
    const p4 = fixture({ approvedPlugin: () => ({ id: 'meka-p4', revision: 'receipt-1' }) });
    expect(await p4.bridge.request(focusedRequest)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(p4.session).not.toHaveBeenCalled();
    const h = fixture({ focusedSession: () => null });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
    expect(h.session).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { status: 'deleted', workingDir: '/deleted' },
    { status: 'archived', workingDir: '/archived' },
    { status: 'active', workingDir: '/guest', deviceLinkDeviceId: 'guest-device' },
    { status: 'active', workingDir: '/ssh', remoteHostId: 'ssh:host' },
    { status: 'active', workingDir: '/malformed', remoteHostId: 'psb: ' },
    { status: 'active', workingDir: null },
  ])('omits an ineligible focused row %o', async row => {
    const h = fixture({ session: async () => row });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
  });

  it('drops the focused row when focus or authorization changes during the read', async () => {
    let current = true;
    let focus = 'initial';
    const h = fixture({ current: () => current, focusedSession: () => focus, session: async () => {
      focus = 'other';
      return { status: 'active', workingDir: directory };
    } });
    expect(await h.bridge.request(focusedRequest)).toEqual({ ok: true, result: { sessionId: null } });
    const revoked = fixture({ current: () => current, session: async () => {
      current = false;
      return { status: 'active', workingDir: directory };
    } });
    expect(await revoked.bridge.request(focusedRequest)).toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('reads an ordinary session binding without requiring focus, a review run, or P4', async () => {
    const h = fixture();
    const result = await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'ordinary-session' });
    expect(result).toEqual({ ok: true, result: { sessionId: 'ordinary-session', workingDir: directory } });
    expect(h.session).toHaveBeenCalledExactlyOnceWith('ordinary-session');
    expect(h.runs).not.toHaveBeenCalled();
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('requires the approved workspace plugin before reading any session data', async () => {
    const h = fixture({ approvedPlugin: () => ({ id: 'meka-p4', revision: 'receipt-1' }) });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'session' }))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.session).not.toHaveBeenCalled();
  });
  it.each([null, { status: 'deleted', workingDir: '/deleted' }])('returns SESSION_NOT_FOUND for %o', async row => {
    const h = fixture({ session: async () => row });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'missing' }))
      .toEqual({ ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Session not found' } });
  });
  it('takes the PSB ID from the host row and projects only the bound workspace', async () => {
    const psbWorkspace = vi.fn(async () => ({ sessionId: 'psb-session', workspaceId: 'psb-workspace', repoKey: 'gitlab:group/repo', title: 'excluded' }));
    const h = fixture({ psbWorkspace, session: async () => ({ status: 'active', workingDir: '/psb-remote/game', remoteHostId: 'psb:psb-session' }) });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'desktop-session' })).toEqual({
      ok: true, result: { sessionId: 'desktop-session', workingDir: '/psb-remote/game',
        psbWorkspace: { sessionId: 'psb-session', workspaceId: 'psb-workspace', repoKey: 'gitlab:group/repo' } },
    });
    expect(psbWorkspace).toHaveBeenCalledExactlyOnceWith('desktop-session', 'psb-session');
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('withholds a PSB binding when the local row is rebound during lookup', async () => {
    let remoteHostId = 'psb:previous';
    const h = fixture({
      session: async () => ({ status: 'active', workingDir: '/psb-remote/game', remoteHostId }),
      psbWorkspace: async () => {
        remoteHostId = 'psb:current';
        return { sessionId: 'previous', workspaceId: 'old-workspace' };
      },
    });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'desktop-session' }))
      .toEqual({ ok: true, result: { sessionId: 'desktop-session' } });
  });
  it('drops a binding read when account scope changes', async () => {
    let current = true;
    const h = fixture({ current: () => current, session: async () => {
      current = false;
      return { status: 'active', workingDir: directory };
    } });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'desktop-session' }))
      .toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('uses a local workspace with a remote Agent and rejects a device-link workspace', async () => {
    let deviceLinkDeviceId: string | null = null;
    const h = fixture({ session: async () => ({ status: 'active', workingDir: directory, agentDeviceId: 'remote-agent', deviceLinkDeviceId }) });
    const request = { kind: 'meka-p4', action: 'inspect_workspace', directory };
    expect(await h.bridge.request(request)).toMatchObject({ ok: true });
    deviceLinkDeviceId = 'remote-workspace';
    expect(await h.bridge.request(request)).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'session_binding', sessionId: 'desktop-session' }))
      .toEqual({ ok: true, result: { sessionId: 'desktop-session' } });
  });
  it.each(['meka-workspace', 'meka-p4'])('dispatches the existing host-request envelope for approved %s', async id => {
    const h = fixture({ approvedPlugin: () => ({ id, revision: 'receipt-1' }) });
    await writeFile(path.join(directory, 'a.txt'), 'file');
    const reply = await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, paths: ['a.txt'], includeDiff: true, callId: 'live' });
    expect(reply).toMatchObject({ ok: true, result: { opened: [], diffText: '', diffStats: { fileCount: 0, addedLines: 0, deletedLines: 0 },
      fileDigests: { 'a.txt': expect.stringMatching(/^[a-f0-9]{64}$/) } } });
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'host-request', kind: 'meka-p4' }));
    expect(h.session).toHaveBeenCalledWith('task-1');
    expect(h.runs).not.toHaveBeenCalled();
  });
  it.each([null, { id: 'regular-plugin', revision: 'receipt' }])('denies undeclared or ordinary plugin %o', async approved => {
    const h = fixture({ approvedPlugin: () => approved });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('does not use focused task authority when the plugin sends an expired call ID', async () => {
    const h = fixture();
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, callId: 'expired' }))
      .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('rejects remote sessions and treats other host request families as unhandled', async () => {
    const h = fixture({ session: async () => ({ workingDir: directory, status: 'active', remoteHostId: 'remote' }) });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await h.bridge.request({ kind: 'app-context' })).toBeUndefined();
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('drops the response when the account generation changes during the command', async () => {
    let current = true;
    const h = fixture({ current: () => current, execP4: async () => { current = false; return []; } });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory })).toMatchObject({ ok: false, code: 'CANCELLED' });
  });
  it('does not trust a plugin selected run belonging to a different tool call session', async () => {
    const h = fixture({ runs: async () => [{ id: 'run', sessionId: 'other-task', targetKey: directory,
      jiraKey: 'ABC-1', projectKey: 'ABC', targetType: 'local_p4', pipelineStage: 'collecting', revision: 1, policyRevision: 0 }] });
    expect(await h.bridge.request({ kind: 'meka-p4', action: 'prepare_cl', directory, callId: 'live', runId: 'run',
      jiraKey: 'ABC-1', description: 'fix', paths: ['a.txt'] })).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('aborts an in-flight authority read when the plugin approval is withdrawn', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let revision = 'receipt-1';
    let started!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>(resolve => { started = resolve; });
    const h = fixture({ approvedPlugin: () => ({ id: 'meka-workspace', revision }), runs: (_input, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started(signal);
      }) });
    const response = h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, runId: 'run' });
    const signal = await waiting;
    revision = 'changed';
    await vi.advanceTimersByTimeAsync(50);
    expect(signal.aborted).toBe(true);
    await expect(response).resolves.toMatchObject({ code: 'CANCELLED' });
    expect(h.execP4).not.toHaveBeenCalled();
  });
  it('aborts the in-flight inspect CLI when the account or organization scope changes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let current = true;
    let started!: (signal: AbortSignal) => void;
    const waiting = new Promise<AbortSignal>(resolve => { started = resolve; });
    const h = fixture({ current: () => current, execP4: (_args, { signal }) => new Promise((_resolve, reject) => {
      if (!signal) throw new Error('Missing CLI abort signal');
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started(signal);
    }) });
    const response = h.bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory });
    const signal = await waiting;
    current = false;
    await vi.advanceTimersByTimeAsync(50);
    expect(signal.aborted).toBe(true);
    await expect(response).resolves.toMatchObject({ code: 'CANCELLED' });
  });
});

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
async function reviewFixture() {
  const root = path.join(directory, 'workspace');
  await mkdir(root);
  const disk = path.join(root, 'a.txt'), depot = '//depot/a.txt';
  await writeFile(disk, 'first');
  let cl = 'default', next = 30;
  const shelves = new Map<string, string>();
  const changes = new Set<string>();
  const who = { userName: 'user', clientName: 'client', serverAddress: 'p4.example:1666' };
  const run: MekaP4Run = { id: 'run', sessionId: 'task-1', targetKey: root, jiraKey: 'ABC-1', projectKey: 'ABC',
    targetType: 'local_p4', pipelineStage: 'organizing_cl', authorizedPaths: ['a.txt'], revision: 1, policyRevision: 0 };
  const execP4 = vi.fn<ExecP4>(async (args): Promise<P4Record[]> => {
    const [command, flag] = args, last = args.at(-1)!;
    if (command === 'info') return [{ ...who }];
    if (command === 'reconcile') return [];
    if (command === 'change' && flag === '-i') { const id = String(++next); changes.add(id); return [{ data: 'Change ' + id + ' created.' }]; }
    if (command === 'change' && flag === '-o') return changes.has(last) ? [{ Client: who.clientName, User: who.userName, Change: last, Status: 'pending' }] : [];
    if (command === 'fstat') {
      if (flag === '-Rs') return shelves.has(args[3]) ? [{ depotFile: depot }] : [];
      if (args.includes('-e') && args[args.indexOf('-e') + 1] !== cl) return [];
      return [{ action: 'edit', depotFile: depot, clientFile: disk, change: cl, type: 'text', haveRev: '1' }];
    }
    if (command === 'reopen') { cl = args[2]; return []; }
    if (command === 'shelve') { shelves.set(args[2], await readFile(disk, 'utf8')); return []; }
    if (command === 'describe' && flag === '-S' && shelves.has(last)) return [{ change: last, status: 'pending', user: who.userName,
      client: who.clientName, depotFile0: depot, action0: 'edit', type0: 'text' }];
    if (command === 'print') { await writeFile(args[3], last.includes('@=') ? shelves.get(last.split('@=')[1])! : 'base'); return []; }
    throw new Error('Unexpected fixture command ' + JSON.stringify(args));
  });
  const deps: MekaP4HostRouteDeps = {
    current: () => true, approvedPlugin: () => ({ id: 'meka-workspace', revision: 'receipt' }),
    callSession: () => 'task-1', focusedSession: () => 'task-1', session: async () => ({ status: 'active', workingDir: root }),
    runs: async () => [structuredClone(run)], policy: async () => ({ policyRevision: 0,
      localChecks: { allowedPathPrefixes: [], namePatterns: [], maxFileBytes: 1024, protectedPaths: [], checkerIds: [] }, risk: { pathPrefixes: [] } }),
    journalDirectory: path.join(directory, 'journal'), execP4,
  };
  const invoke = (action: string, fields: object) => dispatchMekaP4HostRequest(deps, 'installed',
    { type: 'host-request', kind: 'meka-p4', action, directory: root, runId: run.id, ...fields });
  const prepare = (paths = ['a.txt']) => invoke('prepare_cl', { jiraKey: 'ABC-1', description: 'review', paths });
  return { deps, run, shelves, execP4, prepare, invoke, disk };
}

it('binds two shelves of one run to separate CLs and refuses cleanup under an older CL receipt', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 31 } });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({ ok: true, result: { status: 'shelved', changelist: 31 } });
  Object.assign(f.run, { revision: 5, pipelineStage: 'local_checking' });
  await writeFile(f.disk, 'second');
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 32 } });
  expect(await f.prepare()).toMatchObject({ ok: true, result: { changelist: 32 } });
  Object.assign(f.run, { clNumber: 32, revision: 6 });
  expect(await f.invoke('evaluate_guards', {})).toMatchObject({ ok: true, result: { passed: true } });
  expect(await f.invoke('shelve_for_review', { changelist: 32 })).toMatchObject({ ok: true, result: { status: 'shelved', changelist: 32 } });
  expect([...f.shelves]).toEqual([['31', 'first'], ['32', 'second']]);
  Object.assign(f.run, { revision: 9, pipelineStage: 'local_cleaning', submittedChangelist: 40, fileDigests: { 'a.txt': digest('second') } });
  expect(await f.invoke('cleanup_after_submit', { changelist: 31, submittedChangelist: 40, expectedDigests: { 'a.txt': digest('first') } }))
    .toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'revert' || args.includes('-d') && args[0] === 'shelve')).toBe(false);
});

it('checks the server-owned path list and stops a PSB cancellation between admission and P4 mutation', async () => {
  const f = await reviewFixture();
  expect(await f.prepare(['out-of-scope.txt'])).toMatchObject({ code: 'PERMISSION_DENIED' });
  const fetchRun = f.deps.runs;
  let reads = 0;
  f.deps.runs = async (input, signal) => {
    if (++reads === 2) Object.assign(f.run, { revision: 2, pipelineStage: 'cancelled' });
    return fetchRun(input, signal);
  };
  expect(await f.prepare()).toMatchObject({ ok: false, message: 'PSB review state or authorized scope changed' });
  expect(f.execP4.mock.calls.some(([args]) => args[0] === 'change' && args[1] === '-i')).toBe(false);
});

it('does not shelve when the PSB version changes after the authoritative local check', async () => {
  const f = await reviewFixture();
  expect(await f.prepare()).toMatchObject({ ok: true });
  Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  const policy = f.deps.policy;
  f.deps.policy = async (key, signal) => {
    f.run.revision++;
    return policy(key, signal);
  };
  expect(await f.invoke('shelve_for_review', { changelist: 31 })).toMatchObject({
    ok: true, result: { status: 'blocked', blocker: 'PSB review state or authorized scope changed' },
  });
  expect(f.shelves.size).toBe(0);
});

it.each(['prepare_cl', 'shelve_for_review'] as const)('retries %s at the same PSB revision after a failed write preflight', async action => {
  const f = await reviewFixture();
  if (action === 'shelve_for_review') {
    expect(await f.prepare()).toMatchObject({ ok: true });
    Object.assign(f.run, { clNumber: 31, revision: 2, pipelineStage: 'local_checking' });
  }
  const runs = f.deps.runs;
  let reads = 0;
  f.deps.runs = async (input, signal) => {
    if (++reads === 2) throw new Error('PSB review authority unavailable');
    return runs(input, signal);
  };
  const attempt = action === 'prepare_cl' ? f.prepare : () => f.invoke(action, { changelist: 31 });
  const relevantWrite = ([args]: [string[], ...unknown[]]) =>
    action === 'prepare_cl' ? args[0] === 'change' && args[1] === '-i' : args[0] === 'shelve';
  f.execP4.mockClear();
  const rejected = await attempt();
  expect(rejected).toMatchObject(action === 'prepare_cl'
    ? { ok: false, message: 'PSB review authority unavailable' }
    : { ok: true, result: { status: 'blocked', blocker: 'PSB review authority unavailable' } });
  expect(f.execP4.mock.calls.filter(relevantWrite)).toHaveLength(0);
  const revision = f.run.revision;
  expect(await attempt()).toMatchObject({ ok: true, result: { changelist: 31 } });
  expect(f.run.revision).toBe(revision);
  expect(f.execP4.mock.calls.filter(relevantWrite)).toHaveLength(1);
});

it.each([
  { id: 'meka-workspace', market: true, allowed: true },
  { id: 'meka-p4', market: true, allowed: true },
  { id: 'meka-workspace', market: false, allowed: false },
  { id: 'meka-workspace', market: true, namespace: 'acme', allowed: false },
  { id: 'meka-dev-meka-workspace-12345678', market: false, registered: true, allowed: true },
  { id: 'meka-dev-meka-workspace-12345678', market: false, allowed: false },
])('checks the installed receipt and channel through the Electron sender for $id ($allowed)', async example => {
  const packageSha256 = digest('fixture package');
  const author = {
    schemaVersion: 3, id: example.id, name: 'P4 fixture', kind: 'chip', version: '1.0.0',
    minCindyVersion: '0.1.1', entry: 'main.js', mekaP4: true, author: 'Fixture',
    ...(example.id !== 'meka-p4' ? { network: { hosts: ['psb.example.test'], secrets: [{
      key: 'psb_identity', label: 'PSB', source: 'oidc-token', inject: { header: 'Authorization', format: 'Bearer {value}', hosts: ['psb.example.test'] },
    }] } } : {}),
  };
  const declared = validateGhostManifest(author);
  if (!declared.ok) throw new Error(declared.reason);
  const plugin = path.join(directory, 'plugin');
  await mkdir(plugin);
  await writeFile(path.join(plugin, 'ghost.json'), JSON.stringify(author));
  const store = new GhostInstallReceiptStore(() => path.join(directory, 'receipts'));
  const receipt = createGhostInstallReceipt({
    manifest: declared.manifest, localeResources: {}, skillContentSha256: {}, enabled: true, packageSha256,
    ...(example.namespace ? { namespace: example.namespace } : {}),
    trust: { level: 'unverified', publisherSigned: false, publisherVerified: false, reviewed: false },
  });
  const rel = example.namespace ? '_ns/' + example.namespace + '/' + example.id : example.id;
  const instance = example.namespace ? '_ns__' + example.namespace + '__' + example.id : example.id;
  await store.write(receipt);
  const ledger = new PluginMarketLedger(() => path.join(directory, 'meka-ledger.v1.json'));
  const installed = () => {
    const snapshot = readInstalledGhostManifestSnapshot(plugin, 65536);
    if (!snapshot.ok) throw new Error('bad fixture manifest');
    return installedMarketManifestIdentity(snapshot.snapshot);
  };
  if (example.market) ledger.upsertInstallation({ pluginId: 'package', ghostId: example.id, releaseId: 'release', version: '1.0.0',
    sha256: packageSha256, scope: 'public', organizationId: null, source: 'market', namespace: null, installed: true,
    updatedAt: new Date().toISOString(), rawManifestSha256: installed().rawManifestSha256 });
  const development = () => example.registered ? 'meka-workspace' : null;
  const connection = loadConnectionAudienceResolver({
    readInstalledManifestIdentity: installed, readMarketInstallation: () => ({ kind: 'absent' }),
    readMekaMarketInstallation: () => ledger.lookupInstallationForOidc(example.id, null),
    readApprovedPackageSha256: () => packageSha256, mekaDevPluginLogicalId: development,
  });
  const execP4 = vi.fn<ExecP4>(async ([command]): Promise<P4Record[]> => command === 'info' ? [{ clientName: 'dev', userName: 'user' }] : []);
  const sender = { id: 42, isDestroyed: () => false };
  const bridge = createGhostPageBridge({
    ping: async () => ({ ok: true, id: instance }),
    send: payload => handleMekaP4ElectronRequest(sender, instance, payload, id => id === 42 ? instance : null,
      (source, body, current) => dispatchMekaP4HostRequest({
        current, execP4, journalDirectory: path.join(directory, 'journal'),
        approvedPlugin: key => readApprovedMekaP4Plugin(key, {
          target: () => ({ dir: plugin, enabled: true, manifest: declared.manifest, namespace: example.namespace, approval: { revision: receipt.revision } }),
          receipt: () => { const loaded = store.read(rel); return loaded.state === 'approved' ? loaded.receipt : null; },
          installed, market: id => ledger.lookupInstallationForOidc(id, null), development,
          resolveConnectionPlugin: id => connection.resolve(id, { membershipId: 'member', membershipKind: 'org', orgId: 'org', orgSlug: 'org' })?.audience.split(':').at(-1) ?? null,
        }),
        callSession: () => undefined, focusedSession: () => 'task-1', session: async () => ({ status: 'active', workingDir: directory }),
        runs: async () => [], policy: async () => null,
      }, source, body)),
  }).api;
  expect(await bridge.request({ kind: 'meka-p4', action: 'inspect_workspace', directory, includeDiff: false }))
    .toMatchObject(example.allowed ? { ok: true } : { ok: false, code: 'PERMISSION_DENIED' });
  expect(execP4.mock.calls.length > 0).toBe(example.allowed);
});
