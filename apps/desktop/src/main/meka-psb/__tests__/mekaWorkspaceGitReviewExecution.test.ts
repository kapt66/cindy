import { expect, it, vi } from 'vitest';
import { createMekaWorkspaceGitReviewExecutor } from '../mekaWorkspaceGitReviewExecution';
import type { MekaWorkspaceGitReviewConfirmation, MekaWorkspaceGitReviewExecutionResult } from '../../../shared/meka-workspace-git-review-execution';

const selection = { sessionId: 'session', jiraKey: 'FIX-1', linkId: 'artifact', targetId: 'instance', submodulePath: 'modules/test' };
const id = 'b5ef8b98-91d4-4b9f-af34-ea7b51c276ce';
const otherId = 'b5ef8b98-91d4-4b9f-af34-ea7b51c276cf';
const freshId = 'b5ef8b98-91d4-4b9f-af34-ea7b51c276cd';
const confirmation: MekaWorkspaceGitReviewConfirmation = {
  kind: 'confirm', id, action: 'apply', expiresAt: 60_001,
  version: { baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40), repositoryKey: 'gitlab:example.invalid/team/test', reviewId: 4, submodulePath: 'modules/test' },
  files: [{ path: 'one', action: 'modify' }], conflicts: [],
};

function fixture() {
  const scope = {
    ownerId: 'owner', routerId: 'trusted-router', instanceId: 'instance', checkoutId: 'verified-checkout',
    repositoryKey: confirmation.version.repositoryKey, bindingGeneration: 'current-binding',
  };
  const resolveCurrentScope = vi.fn(async () => ({ ...scope }));
  const confirmInMain = vi.fn(async () => true);
  type Dispatch = NonNullable<Parameters<typeof createMekaWorkspaceGitReviewExecutor>[0]>['dispatch'];
  const dispatch = vi.fn<Dispatch>()
    .mockResolvedValue(confirmation);
  let now = 1;
  const run = createMekaWorkspaceGitReviewExecutor({ resolveCurrentScope, confirmInMain, dispatch, now: () => now });
  return { run, resolveCurrentScope, confirmInMain, dispatch, scope, expire: () => { now = 60_001; } };
}

it('never writes by default or on a renderer assertion; a declined confirmation is consumed', async () => {
  const command = { kind: 'execute', selection, id, confirmed: true };
  await expect(createMekaWorkspaceGitReviewExecutor()(command)).resolves.toMatchObject({ reason: 'unavailable' });
  const f = fixture();
  await expect(f.run(command)).resolves.toMatchObject({ reason: 'stale' });
  await f.run({ kind: 'prepare', selection: { ...selection, sha: 'caller', workerId: 'caller' } });
  expect(f.dispatch).toHaveBeenCalledWith({
    kind: 'prepare', selection: { jiraKey: 'FIX-1', linkId: 'artifact', instanceId: 'instance', submodulePath: 'modules/test' },
  }, f.scope);
  await expect(f.run({ ...command, selection: { ...selection, submodulePath: 'modules/other' } }))
    .resolves.toMatchObject({ reason: 'stale' });
  f.confirmInMain.mockResolvedValueOnce(false);
  await expect(f.run(command)).resolves.toMatchObject({ reason: 'cancelled' });
  await expect(f.run(command)).resolves.toMatchObject({ reason: 'stale' });
  expect(f.confirmInMain).toHaveBeenCalledExactlyOnceWith(selection, confirmation);
  expect(f.dispatch).toHaveBeenCalledTimes(1);
});

it('checks host binding after the prompt and never redispatches an uncertain write', async () => {
  const f = fixture();
  const apply = { kind: 'execute', selection, id };
  await f.run({ kind: 'prepare', selection });
  f.confirmInMain.mockImplementationOnce(async () => {
    f.resolveCurrentScope.mockResolvedValueOnce({ ...f.scope, ownerId: 'another-owner' });
    return true;
  });
  await expect(f.run(apply)).resolves.toMatchObject({ reason: 'cancelled' });
  expect(f.dispatch).toHaveBeenCalledTimes(1);
  await f.run({ kind: 'prepare', selection });
  f.dispatch.mockRejectedValueOnce(new Error('response was lost'));
  await expect(f.run(apply)).resolves.toMatchObject({ kind: 'outcome-unknown', id, errorDetails: { recoveryStrategy: 'readonly_reconcile' } });
  await expect(f.run(apply)).resolves.toEqual({ kind: 'recovery-required', id });
  const receipt: MekaWorkspaceGitReviewExecutionResult = { kind: 'receipt', id, action: 'apply', status: 'unknown', files: [{ path: 'one', status: 'unknown' }] };
  f.dispatch.mockResolvedValueOnce(receipt);
  await expect(f.run({ ...apply, kind: 'receipt' })).resolves.toEqual(receipt);
  expect(f.dispatch.mock.calls).toHaveLength(4);
});

it('reserves one verified checkout before dispatch, even through a second already-confirming task', async () => {
  const f = fixture();
  const alternateTask = { ...selection, sessionId: 'another-task', jiraKey: 'FIX-2', linkId: 'other-link' };
  await f.run({ kind: 'prepare', selection });
  f.dispatch.mockResolvedValueOnce({ ...confirmation, id: otherId });
  await f.run({ kind: 'prepare', selection: alternateTask });
  let approveSecond!: (approved: boolean) => void;
  let secondPrompted!: () => void;
  const prompted = new Promise<void>(resolve => { secondPrompted = resolve; });
  f.confirmInMain.mockImplementationOnce(() => new Promise(resolve => { approveSecond = resolve; secondPrompted(); }));
  const second = f.run({ kind: 'execute', selection: alternateTask, id: otherId });
  await prompted;
  f.dispatch.mockRejectedValueOnce(new Error('timeout'));
  await expect(f.run({ kind: 'execute', selection, id })).resolves.toMatchObject({ kind: 'outcome-unknown', id, errorDetails: { recoveryStrategy: 'readonly_reconcile' } });
  approveSecond(true);
  await expect(second).resolves.toEqual({ kind: 'recovery-required', id });
  await expect(f.run({ kind: 'prepare', selection: alternateTask, sourceId: otherId }))
    .resolves.toEqual({ kind: 'recovery-required', id });
  expect(f.dispatch.mock.calls.map(([request]) => request.kind)).toEqual(['prepare', 'prepare', 'execute']);
});

it('keeps unresolved writes after expiry, unknown or missing receipts; only an exact terminal receipt unlocks', async () => {
  const f = fixture();
  await f.run({ kind: 'prepare', selection });
  f.dispatch.mockRejectedValueOnce(new Error('timeout'));
  await f.run({ kind: 'execute', selection, id });
  f.expire();
  const query = { kind: 'receipt', selection, id };
  const terminal = { kind: 'receipt', id, action: 'apply', status: 'complete', files: [{ path: 'one', status: 'written' }] } as const;
  const unresolved = { kind: 'recovery-required', id };
  await expect(f.run({ ...query, id: otherId })).resolves.toEqual(unresolved);
  f.resolveCurrentScope.mockResolvedValueOnce({ ...f.scope, ownerId: 'wrong-owner' });
  await expect(f.run(query)).resolves.toMatchObject({ reason: 'not-authorized' });
  f.resolveCurrentScope.mockResolvedValueOnce({ ...f.scope, repositoryKey: 'gitlab:example.invalid/team/other' });
  await expect(f.run(query)).resolves.toMatchObject({ reason: 'not-authorized' });
  f.resolveCurrentScope.mockResolvedValueOnce({ ...f.scope, routerId: 'another-router' });
  await expect(f.run(query)).resolves.toMatchObject({ reason: 'not-authorized' });
  f.dispatch.mockResolvedValueOnce({ kind: 'blocked', reason: 'unavailable' });
  await expect(f.run(query)).resolves.toMatchObject({ reason: 'unavailable' });
  f.dispatch.mockResolvedValueOnce({ ...terminal, status: 'unknown' });
  await expect(f.run(query)).resolves.toMatchObject({ status: 'unknown' });
  f.dispatch.mockResolvedValueOnce({ ...terminal, id: otherId });
  await expect(f.run(query)).resolves.toMatchObject({ reason: 'unavailable' });
  await expect(f.run({ kind: 'prepare', selection })).resolves.toEqual(unresolved);

  const unrelated = { ...selection, sessionId: 'unrelated', submodulePath: 'modules/other' };
  f.resolveCurrentScope
    .mockResolvedValueOnce({ ...f.scope, checkoutId: 'different-checkout' })
    .mockResolvedValueOnce({ ...f.scope, checkoutId: 'different-checkout' });
  f.dispatch.mockResolvedValueOnce({
    ...confirmation, id: otherId, expiresAt: 120_001, version: { ...confirmation.version, submodulePath: unrelated.submodulePath },
  });
  await expect(f.run({ kind: 'prepare', selection: unrelated })).resolves.toMatchObject({ kind: 'confirm', id: otherId });
  f.dispatch.mockResolvedValueOnce(terminal);
  await expect(f.run(query)).resolves.toEqual(terminal);
  f.dispatch.mockResolvedValueOnce({ ...confirmation, id: freshId, expiresAt: 120_001 });
  await expect(f.run({ kind: 'prepare', selection })).resolves.toMatchObject({ kind: 'confirm', id: freshId });
  expect(f.dispatch.mock.calls.at(-1)?.[0].kind).toBe('prepare');
});
