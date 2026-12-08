import { expect, it, vi } from 'vitest';
import type { MekaRouterInstance } from '../../../shared/meka-router';
import { readMekaWorkspaceBindings } from '../../../shared/meka-workspace-bindings';
import { createMekaWorkspaceServerStart, type MekaWorkspaceServerStartDeps } from '../mekaWorkspaceServerStart';
import type {
  PsbWorkspaceServerActionInput, PsbWorkspaceServerActionResult,
  PsbWorkspaceServerOperationViewResult, PsbWorkspaceServerStatus, PsbWorkspaceServerStatusResult,
} from '../../../shared/psb-workspace-server';

const request = { sessionId: 'local-task', projectId: 'local-project' };
const startRequest = { ...request, action: 'start', expectedInstanceId: 'bound-instance' } as const;
const boundInstance: MekaRouterInstance = {
  id: 'bound-instance', instanceId: 'Backend', available: true, projectId: 'router-project',
  projectName: 'Router', projectDescription: null, agentType: 'codex', agentMode: 'remote',
  status: 'ready', workspaceRef: null, supported: true, remoteHostId: 'mcpr:bound-instance', workingDir: '/mcpr/bound-instance',
};
const readBindings = (ids: string[] = [boundInstance.id], instances: MekaRouterInstance[] = [boundInstance]) =>
  readMekaWorkspaceBindings({
    getProjectBindings: async () => ids, get: async () => ({ configured: true }), listInstances: async () => instances,
  }, request.projectId);
const result = (status: string) => ({ result: { instanceId: 'bound-instance', status } });

it('uses the stable binding ID, not a display name or the renderer precondition, when checking the bound target', async () => {
  const call = vi.fn(async () => result('ready'));
  const run = createMekaWorkspaceServerStart({
    resolve: async () => ({
      bindings: await readBindings([boundInstance.id], [
        { ...boundInstance, id: 'foreign', instanceId: boundInstance.id }, boundInstance,
      ]),
      plugin: { key: 'approved', call },
    }),
    captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true,
  });
  expect(await run({ ...startRequest, expectedInstanceId: 'foreign' })).toEqual({ status: 'unavailable' });
  expect(call).not.toHaveBeenCalled();
  expect(await run({ ...request, action: 'read' })).toEqual({ status: 'ready', instanceId: boundInstance.id });
  expect(call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', 'bound-instance');
});

it.each([
  { ids: [], instances: [boundInstance], status: 'unbound' },
  { ids: [boundInstance.id], instances: [{ ...boundInstance, available: false }], status: 'unavailable' },
])('does not dispatch any plugin operation for $status bindings', async ({ ids, instances, status }) => {
  const call = vi.fn();
  const run = createMekaWorkspaceServerStart({
    resolve: async () => ({ bindings: await readBindings(ids, instances), plugin: { key: 'approved', call } }),
    captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true,
  });
  expect(await run({ ...request, action: 'read' })).toEqual({ status });
  expect(await run(startRequest)).toEqual({ status });
  expect(call).not.toHaveBeenCalled();
});

it('distinguishes an unavailable project context from an empty binding list', async () => {
  const run = createMekaWorkspaceServerStart({
    resolve: async () => null,
    captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true,
  });
  await expect(run(startRequest)).resolves.toEqual({ status: 'unavailable' });
});

it('lists every binding and keeps an explicit unavailable choice instead of starting another instance', async () => {
  const second = { ...boundInstance, id: 'second-instance', instanceId: 'Second', available: false };
  const ids = [second.id, boundInstance.id, 'missing-instance'];
  const read = { ...request, action: 'read' } as const;
  const call = vi.fn(async () => result('ready'));
  const resolve = vi.fn(async () => ({ bindings: await readBindings(ids, [second, boundInstance]), plugin: { key: 'approved', call } }));
  const run = createMekaWorkspaceServerStart({ resolve, captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true });
  const candidates = [
    { id: second.id, label: 'Router · Second', available: false },
    { id: boundInstance.id, label: 'Router · Backend', available: true },
    { id: 'missing-instance', label: 'missing-instance', available: false },
  ];
  await expect(run(read)).resolves.toMatchObject({ status: 'ready', selectedInstanceId: boundInstance.id, candidates });
  await expect(run({ ...read, targetInstanceId: 'foreign' })).resolves.toMatchObject({ selectedInstanceId: boundInstance.id });
  await expect(run({ ...read, targetInstanceId: second.id })).resolves.toMatchObject({ status: 'unavailable', selectedInstanceId: second.id });
  await expect(run({ ...startRequest, targetInstanceId: 'foreign' })).resolves.toEqual({ status: 'unavailable' });
  resolve.mockResolvedValueOnce({ bindings: await readBindings(ids, [second]), plugin: { key: 'approved', call } });
  await expect(run(read)).resolves.toMatchObject({ status: 'unavailable', selectedInstanceId: second.id });
  expect(call.mock.calls).toEqual([['meka_server_start_status', boundInstance.id], ['meka_server_start_status', boundInstance.id]]);
});

it.each(['local', 'PSB fallback'])('reserves independent MCPR instances for the same project and session (%s)', async route => {
  const firstEntered = Promise.withResolvers<void>();
  const firstReceipt = Promise.withResolvers<void>();
  const other = { ...boundInstance, id: 'other-instance', instanceId: 'Other' };
  const bindings = await readBindings([boundInstance.id, other.id], [boundInstance, other]);
  const started = new Set<string>();
  const call = vi.fn(async (operation: string, instanceId: string) => {
    if (operation === 'start_servers') {
      if (instanceId === boundInstance.id) {
        firstEntered.resolve();
        await firstReceipt.promise;
      }
      started.add(instanceId);
    }
    return { result: { instanceId, status: started.has(instanceId) ? 'running' : 'ready' } };
  });
  const psb = psbFixture();
  psb.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: psbStatus('unsupported') });
  const run = createMekaWorkspaceServerStart({
    resolve: async () => ({ bindings, plugin: { key: 'approved', call } }),
    resolvePsb: async () => route === 'local' ? null : psb.target,
    captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true,
  });
  const first = run({ ...startRequest, targetInstanceId: boundInstance.id });
  await firstEntered.promise;
  await expect(run({ ...startRequest, targetInstanceId: boundInstance.id })).resolves.toMatchObject({ status: 'busy' });
  await expect(run({ ...startRequest, targetInstanceId: other.id, expectedInstanceId: other.id }))
    .resolves.toMatchObject({ status: 'running', selectedInstanceId: other.id });
  firstReceipt.resolve();
  await expect(first).resolves.toMatchObject({ status: 'running', selectedInstanceId: boundInstance.id });
  expect(call.mock.calls.filter(([operation]) => operation === 'start_servers')).toEqual([
    ['start_servers', boundInstance.id], ['start_servers', other.id],
  ]);
});

it('rechecks MCPR bindings before dispatch', async () => {
  const call = vi.fn(async () => result('ready'));
  const scope = { bindings: await readBindings(), plugin: { key: 'approved', call } };
  const resolve = vi.fn(async () => scope);
  const run = createMekaWorkspaceServerStart({ resolve, captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true });
  resolve.mockResolvedValueOnce(scope).mockResolvedValueOnce({
    ...scope,
    bindings: await readBindings(['new-instance'], [{ ...boundInstance, id: 'new-instance' }]),
  });
  expect(await run(startRequest)).toEqual({ status: 'unavailable' });
  expect(call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', 'bound-instance');
});

it('keeps start disabled for a missing plugin, missing setup, running programs or an active build', async () => {
  const call = vi.fn();
  const scope = { bindings: await readBindings(), plugin: { key: 'approved', call } };
  const resolve = vi.fn<Parameters<typeof createMekaWorkspaceServerStart>[0]['resolve']>(async () => scope);
  const run = createMekaWorkspaceServerStart({ resolve, captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true });
  resolve.mockResolvedValueOnce({ ...scope, plugin: 'plugin-missing' });
  expect(await run({ ...request, action: 'read' })).toEqual({ status: 'plugin-missing' });
  for (const status of ['busy', 'running', 'needs-configuration', 'no-programs']) {
    call.mockResolvedValueOnce(result(status));
    expect(await run(startRequest)).toMatchObject({ status });
  }
  expect(call.mock.calls.map(([operation]) => operation)).toEqual(Array(4).fill('meka_server_start_status'));
});

it('reports busy during a pending start and verifies running with the same bound instance before reporting success', async () => {
  const receipt = Promise.withResolvers<unknown>();
  const entered = Promise.withResolvers<void>();
  const call = vi.fn()
    .mockResolvedValueOnce(result('ready'))
    .mockImplementationOnce(() => { entered.resolve(); return receipt.promise; })
    .mockResolvedValue(result('running'));
  const run = createMekaWorkspaceServerStart({
    resolve: async () => ({ bindings: await readBindings(), plugin: { key: 'approved', call } }),
    captureOwner: () => 'owner', ownerScope: () => 'owner', isOwnerCurrent: () => true,
  });

  const first = run(startRequest);
  await entered.promise;
  expect(await run(startRequest)).toMatchObject({ status: 'busy', instanceId: 'bound-instance' });
  receipt.resolve(result('running'));
  expect(await first).toMatchObject({ status: 'running', instanceId: 'bound-instance' });
  expect(call.mock.calls).toEqual([
    ['meka_server_start_status', 'bound-instance'],
    ['start_servers', 'bound-instance'],
    ['meka_server_start_status', 'bound-instance'],
  ]);
});

const psbStatus = (state: PsbWorkspaceServerStatus['state']): PsbWorkspaceServerStatus => ({
  supported: state !== 'unsupported', state, checkout: null, config: null,
  build: null, runtime: null, unity: null, reasonZh: null,
});
const readRequest = { ...request, action: 'read' } as const;
const psbStart = { ...startRequest, expectedInstanceId: 'psb-workspace:workspace' };

function psbFixture() {
  let owner = 0;
  const workspaceServerStatus = vi.fn(async (_workspaceId: string): Promise<PsbWorkspaceServerStatusResult> =>
    ({ kind: 'ready', status: psbStatus('stopped') }));
  const workspaceServerAction = vi.fn(async (_input: PsbWorkspaceServerActionInput): Promise<PsbWorkspaceServerActionResult> =>
    ({ kind: 'accepted', operationId: 'operation' }));
  const workspaceServerOperation = vi.fn(async (_input: { workspaceId: string; operationId: string }): Promise<PsbWorkspaceServerOperationViewResult> => ({
    kind: 'operation', view: {
      operationId: 'operation', state: 'succeeded', progress: null, progressEvents: [], errorCode: null, errorZh: null,
      result: { action: 'start', status: psbStatus('running'), resultZh: 'Running', errorZh: null },
    },
  }));
  const service = { workspaceServerStatus, workspaceServerAction, workspaceServerOperation };
  const target = { workspaceId: 'workspace', service };
  const resolvePsb = vi.fn<NonNullable<MekaWorkspaceServerStartDeps['resolvePsb']>>(async () => target);
  const call = vi.fn().mockResolvedValueOnce(result('ready')).mockResolvedValue(result('running'));
  const resolve = vi.fn(async () => ({ bindings: await readBindings(), plugin: { key: 'approved', call } }));
  const run = createMekaWorkspaceServerStart({ resolve, resolvePsb, captureOwner: () => owner, ownerScope: () => 'account:org', isOwnerCurrent: value => value === owner });
  return { run, call, resolve, target, resolvePsb, ...service, changeOwner: () => { owner++; } };
}

it('prefers PSB for read, start and receipt with a healthy MCPR backup', async () => {
  const f = psbFixture();
  expect(await f.run(readRequest)).toEqual({ status: 'ready', instanceId: psbStart.expectedInstanceId });
  expect(await f.run(startRequest)).toEqual({ status: 'unavailable' });
  expect(await f.run(psbStart)).toEqual({ status: 'running', instanceId: psbStart.expectedInstanceId });
  expect(f.workspaceServerAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ workspaceId: 'workspace', action: 'start' }));
  expect(f.workspaceServerOperation).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', operationId: 'operation' });
  expect(f.resolve).not.toHaveBeenCalled();
});

it('uses MCPR after an authenticated status says the PSB target is unsupported', async () => {
  const f = psbFixture();
  f.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: psbStatus('unsupported') });
  expect(await f.run(psbStart)).toEqual({ status: 'unavailable' });
  expect(await f.run(startRequest)).toEqual({ status: 'running', instanceId: boundInstance.id });
  expect(f.call).toHaveBeenCalledWith('start_servers', boundInstance.id);
  expect(f.workspaceServerAction).not.toHaveBeenCalled();
});

it('does not fall back on a permission denial or an ambiguous read failure', async () => {
  const f = psbFixture();
  f.workspaceServerStatus.mockRejectedValueOnce(new Error('FORBIDDEN'));
  expect(await f.run(startRequest)).toEqual({ status: 'unavailable' });
  f.workspaceServerStatus.mockResolvedValueOnce({ kind: 'unsupported' });
  expect(await f.run(readRequest)).toMatchObject({ status: 'unavailable' });
  f.workspaceServerAction.mockResolvedValueOnce({ kind: 'rejected', code: 'FORBIDDEN', message: null });
  expect(await f.run(psbStart)).toMatchObject({ status: 'unavailable' });
  expect(f.resolve).not.toHaveBeenCalled();
  expect(f.workspaceServerOperation).not.toHaveBeenCalled();
});

it('keeps an unknown PSB write pinned even when later reads say unavailable or the binding changes', async () => {
  const f = psbFixture();
  f.workspaceServerAction.mockResolvedValueOnce({ kind: 'unavailable' });
  expect(await f.run(psbStart)).toMatchObject({ status: 'unconfirmed' });
  f.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: psbStatus('unsupported') });
  expect(await f.run(readRequest)).toMatchObject({ status: 'unconfirmed' });
  expect(await f.run(psbStart)).toMatchObject({ status: 'unconfirmed' });
  f.resolvePsb.mockResolvedValueOnce(null);
  expect(await f.run(startRequest)).toEqual({ status: 'unconfirmed', instanceId: psbStart.expectedInstanceId });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
  expect(f.resolve).not.toHaveBeenCalled();
});

it('checks only the issued PSB receipt after acceptance until it can confirm running', async () => {
  const f = psbFixture();
  f.workspaceServerOperation.mockRejectedValueOnce(new Error('offline'));
  expect(await f.run(psbStart)).toMatchObject({ status: 'unconfirmed' });
  expect(await f.run(readRequest)).toMatchObject({ status: 'running' });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
  expect(f.workspaceServerOperation).toHaveBeenCalledTimes(2);
  expect(f.resolve).not.toHaveBeenCalled();
});

it('coalesces PSB starts for the same workspace across sessions and fences a stale owner', async () => {
  const f = psbFixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.workspaceServerAction.mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return { kind: 'accepted', operationId: 'operation' };
  });
  const pending = f.run(psbStart);
  await entered.promise;
  expect(await f.run({ ...psbStart, sessionId: 'another' })).toMatchObject({ status: 'busy' });
  f.changeOwner();
  release.resolve();
  expect(await pending).toEqual({ status: 'unavailable' });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
  expect(f.workspaceServerOperation).not.toHaveBeenCalled();
});

it('does not write to the backup if PSB becomes ready during the MCPR preflight', async () => {
  const f = psbFixture();
  f.workspaceServerStatus.mockResolvedValueOnce({ kind: 'ready', status: psbStatus('unsupported') });
  expect(await f.run(startRequest)).toEqual({ status: 'unavailable' });
  expect(f.call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', boundInstance.id);
  expect(f.workspaceServerAction).not.toHaveBeenCalled();
});

it('does not dispatch to the old MCPR instance when the binding changes during the final PSB read', async () => {
  const f = psbFixture();
  const entered = Promise.withResolvers<void>();
  const finalStatus = Promise.withResolvers<PsbWorkspaceServerStatusResult>();
  const unsupported = { kind: 'ready', status: psbStatus('unsupported') } as const;
  f.workspaceServerStatus.mockResolvedValueOnce(unsupported).mockImplementationOnce(() => {
    entered.resolve();
    return finalStatus.promise;
  });
  const pending = f.run(startRequest);
  await entered.promise;
  const newInstance = { ...boundInstance, id: 'new-instance' };
  f.resolve.mockResolvedValue({ bindings: await readBindings([newInstance.id], [newInstance]), plugin: { key: 'approved', call: f.call } });
  finalStatus.resolve(unsupported);
  await expect(pending).resolves.toEqual({ status: 'unavailable' });
  expect(f.call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', boundInstance.id);
  expect(f.workspaceServerAction).not.toHaveBeenCalled();
});

it.each(['pending', 'settled'])('keeps a delayed MCPR fallback from writing after the PSB alias already started (%s)', async state => {
  const f = psbFixture();
  const fallbackStatus = Promise.withResolvers<PsbWorkspaceServerStatusResult>();
  const waiting = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const accepted = Promise.withResolvers<PsbWorkspaceServerActionResult>();
  f.workspaceServerStatus
    .mockResolvedValueOnce({ kind: 'ready', status: psbStatus('unsupported') })
    .mockImplementationOnce(() => { waiting.resolve(); return fallbackStatus.promise; });
  f.workspaceServerAction.mockImplementationOnce(() => { started.resolve(); return accepted.promise; });
  const mcpr = f.run(startRequest);
  await waiting.promise;
  const psb = f.run({ ...psbStart, sessionId: 'same-workspace-alias' });
  await started.promise;
  if (state === 'settled') {
    accepted.resolve({ kind: 'accepted', operationId: 'operation' });
    await expect(psb).resolves.toMatchObject({ status: 'running' });
  }
  fallbackStatus.resolve({ kind: 'ready', status: psbStatus('unsupported') });
  await expect(mcpr).resolves.toEqual({ status: 'unavailable' });
  if (state === 'pending') {
    accepted.resolve({ kind: 'unavailable' });
    await expect(psb).resolves.toMatchObject({ status: 'unconfirmed' });
  }
  expect(f.call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', boundInstance.id);
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
});

it('lets distinct authoritative workspaces start concurrently for the same account and project', async () => {
  const f = psbFixture();
  const waiting = Promise.withResolvers<void>();
  const status = Promise.withResolvers<PsbWorkspaceServerStatusResult>();
  f.resolvePsb.mockImplementation(async ({ sessionId }) => ({
    ...f.target, workspaceId: sessionId === request.sessionId ? 'workspace' : 'other-workspace',
  }));
  f.workspaceServerStatus.mockImplementation(async workspaceId => {
    if (workspaceId === 'other-workspace') return { kind: 'ready', status: psbStatus('stopped') };
    waiting.resolve();
    return status.promise;
  });
  const first = f.run(psbStart);
  await waiting.promise;
  await expect(f.run({ ...psbStart, sessionId: 'other-session', expectedInstanceId: 'psb-workspace:other-workspace' }))
    .resolves.toMatchObject({ status: 'running' });
  status.resolve({ kind: 'ready', status: psbStatus('stopped') });
  await expect(first).resolves.toMatchObject({ status: 'running' });
  expect(f.workspaceServerAction.mock.calls.map(([input]) => input.workspaceId))
    .toEqual(['other-workspace', 'workspace']);
});

it('retains the accepted PSB operation across a same-account generation change', async () => {
  const f = psbFixture();
  const started = Promise.withResolvers<void>();
  const accept = Promise.withResolvers<PsbWorkspaceServerActionResult>();
  f.workspaceServerAction.mockImplementationOnce(() => { started.resolve(); return accept.promise; });
  const pending = f.run(psbStart);
  await started.promise;
  f.changeOwner();
  accept.resolve({ kind: 'accepted', operationId: 'operation' });
  await expect(pending).resolves.toEqual({ status: 'unavailable' });
  await expect(f.run(psbStart)).resolves.toMatchObject({ status: 'running' });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
  expect(f.workspaceServerOperation).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', operationId: 'operation' });
});

it.each(['rebound', 'unresolvable'])('reads the original PSB receipt after a same-account generation change (%s)', async binding => {
  const f = psbFixture();
  const started = Promise.withResolvers<void>();
  const accept = Promise.withResolvers<PsbWorkspaceServerActionResult>();
  f.workspaceServerAction.mockImplementationOnce(() => { started.resolve(); return accept.promise; });
  const pending = f.run(psbStart);
  await started.promise;
  f.changeOwner();
  if (binding === 'rebound') f.resolvePsb.mockResolvedValue({ ...f.target, workspaceId: 'another-workspace' });
  else f.resolvePsb.mockRejectedValue(new Error('original remote session not found'));
  accept.resolve({ kind: 'accepted', operationId: 'operation' });
  await expect(pending).resolves.toEqual({ status: 'unavailable' });
  f.resolvePsb.mockClear();
  await expect(f.run(startRequest)).resolves.toEqual({ status: 'running', instanceId: psbStart.expectedInstanceId });
  expect(f.workspaceServerOperation).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace', operationId: 'operation' });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
  expect(f.resolvePsb).not.toHaveBeenCalled();
  expect(f.resolve).not.toHaveBeenCalled();
});

it('keeps lost PSB acceptance pinned across generations while the server still reports stopped', async () => {
  const f = psbFixture();
  f.workspaceServerAction.mockResolvedValue({ kind: 'unavailable' });
  await expect(f.run(psbStart)).resolves.toMatchObject({ status: 'unconfirmed' });
  f.changeOwner();
  await expect(f.run(psbStart)).resolves.toMatchObject({ status: 'unconfirmed' });
  expect(f.workspaceServerAction).toHaveBeenCalledTimes(1);
});

it('observes only the original MCPR target after timeout, even when PSB becomes ready or the account generation changes', async () => {
  const f = psbFixture();
  f.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: psbStatus('unsupported') });
  f.call.mockReset().mockResolvedValueOnce(result('ready')).mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(result('ready'));
  await expect(f.run(startRequest)).resolves.toMatchObject({ status: 'unconfirmed' });
  f.resolvePsb.mockRejectedValue(new Error('PSB offline'));
  await expect(f.run(startRequest)).resolves.toMatchObject({ status: 'unconfirmed' });
  expect(f.call).toHaveBeenLastCalledWith('meka_server_start_status', boundInstance.id);
  f.resolvePsb.mockResolvedValue(f.target);
  f.workspaceServerStatus.mockResolvedValue({ kind: 'ready', status: psbStatus('stopped') });
  f.changeOwner();
  await expect(f.run({ ...psbStart, sessionId: 'same-workspace-alias' })).resolves.toEqual({
    instanceId: boundInstance.id, status: 'unconfirmed',
  });
  expect(f.workspaceServerStatus).toHaveBeenCalledTimes(2);
  expect(f.workspaceServerAction).not.toHaveBeenCalled();
  expect(f.call.mock.calls.filter(([operation]) => operation === 'start_servers')).toEqual([['start_servers', boundInstance.id]]);
});
