import { expect, it, vi } from 'vitest';
import type { MekaRouterInstance } from '../../../shared/meka-router';
import { readMekaWorkspaceBindings } from '../../../shared/meka-workspace-bindings';
import { createMekaWorkspaceServerStart } from '../mekaWorkspaceServerStart';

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
    captureOwner: () => 'owner', isOwnerCurrent: () => true,
  });
  expect(await run({ ...startRequest, expectedInstanceId: 'foreign' })).toEqual({ status: 'unavailable' });
  expect(call).not.toHaveBeenCalled();
  expect(await run({ ...request, action: 'read' })).toEqual({ status: 'ready', instanceId: boundInstance.id });
  expect(call).toHaveBeenCalledExactlyOnceWith('meka_server_start_status', 'bound-instance');
});

it.each([
  { ids: [], instances: [boundInstance], status: 'unbound' },
  { ids: [boundInstance.id, 'second-instance'], instances: [boundInstance], status: 'ambiguous-binding' },
  { ids: [boundInstance.id], instances: [{ ...boundInstance, available: false }], status: 'unavailable' },
])('does not dispatch any plugin operation for $status bindings', async ({ ids, instances, status }) => {
  const call = vi.fn();
  const run = createMekaWorkspaceServerStart({
    resolve: async () => ({ bindings: await readBindings(ids, instances), plugin: { key: 'approved', call } }),
    captureOwner: () => 'owner', isOwnerCurrent: () => true,
  });
  expect(await run({ ...request, action: 'read' })).toEqual({ status });
  expect(await run(startRequest)).toEqual({ status });
  expect(call).not.toHaveBeenCalled();
});

it('rechecks bindings before dispatch, and does not replay an unconfirmed start', async () => {
  const call = vi.fn();
  call.mockResolvedValueOnce(result('ready')).mockRejectedValueOnce(new Error('timeout'));
  const scope = { bindings: await readBindings(), plugin: { key: 'approved', call } };
  const resolve = vi.fn(async () => scope);
  const run = createMekaWorkspaceServerStart({ resolve, captureOwner: () => 'owner', isOwnerCurrent: () => true });
  expect(await run(startRequest)).toMatchObject({ status: 'unconfirmed' });
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(call.mock.calls).toEqual([
    ['meka_server_start_status', 'bound-instance'],
    ['start_servers', 'bound-instance'],
  ]);

  call.mockClear().mockResolvedValue(result('ready'));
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
  const run = createMekaWorkspaceServerStart({ resolve, captureOwner: () => 'owner', isOwnerCurrent: () => true });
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
    captureOwner: () => 'owner', isOwnerCurrent: () => true,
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
