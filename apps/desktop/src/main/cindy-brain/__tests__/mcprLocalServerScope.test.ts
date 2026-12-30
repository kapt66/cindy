import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ownerScopedPath } from '../../dataOwnerPath.js';
import { createMcprLocalServerScope } from '../mcprLocalServerScope.js';

it('revokes old credentials and waits for shutdown before opening a server for the next account', async () => {
  let owner = 'account-a';
  const shutdown = Promise.withResolvers<void>();
  const inFlight = Promise.withResolvers<string>();
  const entered = Promise.withResolvers<void>();
  const profile = path.resolve('fixture-profile');
  const runtimePath = () => ownerScopedPath(profile, owner, 'mcpr-local-server');
  const create = vi.fn((userDataPath: string, assertCurrent: () => void) => ({
    owner,
    userDataPath,
    assertCurrent,
    stopAll: vi.fn(() => shutdown.promise),
  }));
  const scope = createMcprLocalServerScope(() => ({ key: owner, userDataPath: runtimePath() }), create, vi.fn());
  const first = await scope.run(async (server) => server);
  const oldRequest = scope.run(async () => {
    entered.resolve();
    return inFlight.promise;
  });
  const oldFailure = expect(oldRequest).rejects.toMatchObject({ reason: 'account-transition' });
  await entered.promise;

  const stopped = scope.stop();
  owner = 'account-b';
  const next = scope.run(async (server) => server);
  expect(() => first.assertCurrent()).toThrow();
  expect(first.stopAll).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledTimes(1);
  inFlight.resolve('old response');
  await oldFailure;
  shutdown.resolve();
  await stopped;
  const second = await next;
  expect(second.owner).toBe('account-b');
  expect(second.userDataPath).toBe(runtimePath());
  expect(second.userDataPath).not.toBe(first.userDataPath);
  expect(first.userDataPath).not.toBe(profile);
  expect(create).toHaveBeenCalledTimes(2);
});

it('rejects a queued request if the boundary starts and ends with the same owner', async () => {
  const shutdown = Promise.withResolvers<void>();
  const create = vi.fn(() => ({ stopAll: () => shutdown.promise }));
  const scope = createMcprLocalServerScope(() => ({ key: 'same-owner', userDataPath: 'same-profile' }), create, vi.fn());
  await scope.run(async () => undefined);
  const stopped = scope.stop();
  const invoke = vi.fn(async () => undefined);
  const queued = scope.run(invoke);
  const failure = expect(queued).rejects.toMatchObject({ reason: 'account-transition' });
  scope.stop();
  shutdown.resolve();
  await stopped;
  await failure;
  expect(invoke).not.toHaveBeenCalled();
  await scope.run(invoke);
  expect(invoke).toHaveBeenCalledOnce();
});
