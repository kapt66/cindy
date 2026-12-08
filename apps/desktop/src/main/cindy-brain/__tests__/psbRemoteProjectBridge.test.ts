import { expect, it, vi } from 'vitest';
import { PSB_REMOTE_PROJECT_ACTIONS } from '../../../shared/mcpr-plugin-capability.js';
import { createPsbRemoteProjectBridge } from '../psbRemoteProjectBridge.js';

const oid = 'a'.repeat(40);
const target = { workspaceId: 'ws', repositoryId: 'git:repo' };
const executionId = 'd6a79831-39d4-4ce3-9a63-98dbb453da83';
const branchOperationId = 'b'.repeat(48);
const workspace = { id: 'ws', title: 'Project', clientPath: 'C:\\private\\project' };

function fixture() {
  const service = {
    status: vi.fn(() => ({ ready: true, host: 'psb.example.invalid', reasonKey: null, testHost: false })),
    listWorkspaces: vi.fn(async () => [workspace]),
    listProjectTemplates: vi.fn(async () => []),
    createWorkspace: vi.fn(async () => workspace),
    occupyWorkspace: vi.fn(async () => workspace),
    ensureWorkspaceLocked: vi.fn(async () => undefined),
    mekaWorkspaceVcs: vi.fn(async () => ({ kind: 'unavailable' })),
    workspaceServerStatus: vi.fn(async () => ({ kind: 'unsupported' })),
    workspaceServerAction: vi.fn(async () => ({ kind: 'unsupported' })),
    workspaceServerOperation: vi.fn(async () => ({ kind: 'unsupported' })),
    mekaWorkspaceServerLogs: vi.fn(async () => ({ kind: 'unsupported' })),
  };
  let current = true;
  const confirm = vi.fn(async () => true);
  const bridge = createPsbRemoteProjectBridge({
    getService: () => service as unknown as ReturnType<Parameters<typeof createPsbRemoteProjectBridge>[0]['getService']>,
    getBackend: async () => 'psb',
    captureScope: () => ({ generation: 42, isCurrent: () => current }),
    confirm,
  });
  return { service, confirm, invalidate: () => { current = false; },
    request: (action: string, input?: Record<string, unknown>) => bridge.run({ action, input }, () => true, 'installed-1') };
}

it('checks all 16 operation names and maps them to the actual PSB service inputs', async () => {
  const { service, request, confirm } = fixture();
  const inputs: Record<(typeof PSB_REMOTE_PROJECT_ACTIONS)[number], Record<string, unknown>> = {
    'workspaces.list': {},
    'templates.list': {},
    'workspaces.create': { templateKey: 'template', clientId: 'desktop', title: 'Project' },
    'workspaces.occupy': { workspaceId: 'ws' },
    'worker.target': { workspaceId: 'ws' },
    'vcs.directory': { workspaceId: 'ws' },
    'vcs.repository': target,
    'vcs.revisions': { ...target, view: 'branches' },
    'vcs.file_action': { ...target, action: 'diff', paths: ['readme.md'] },
    'vcs.repository_action': { ...target, action: 'pull' },
    'vcs.branch_switch': { ...target, targetRef: 'refs/heads/test', targetOid: oid, expectedHead: oid, expectedBranch: 'main' },
    'vcs.operation': { ...target, operationId: branchOperationId },
    'server.status': { workspaceId: 'ws' },
    'server.action': { workspaceId: 'ws', action: 'start' },
    'server.operation': { workspaceId: 'ws', operationId: executionId },
    'server.logs': { workspaceId: 'ws', service: 'web', ownerGeneration: 0 },
  };
  for (const action of PSB_REMOTE_PROJECT_ACTIONS) {
    await expect(request(action, inputs[action])).resolves.toMatchObject({ action, ok: true, contractVersion: 1 });
  }
  expect(service.listWorkspaces).toHaveBeenCalledOnce();
  expect(service.listProjectTemplates).toHaveBeenCalledOnce();
  expect(service.createWorkspace).toHaveBeenCalledWith(inputs['workspaces.create']);
  expect(service.occupyWorkspace).toHaveBeenCalledWith('ws', undefined);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(service.ensureWorkspaceLocked).toHaveBeenCalledWith('ws', { allowAutoOccupy: false });
  for (const action of ['readCatalogue', 'readRepository', 'readGitBranches', 'readFileDiff', 'pull', 'switchGitBranch', 'readGitBranchSwitchReceipt']) {
    expect(service.mekaWorkspaceVcs).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws', action }));
  }
  expect(service.workspaceServerStatus).toHaveBeenCalledWith('ws');
  expect(service.workspaceServerAction).toHaveBeenCalledWith({ workspaceId: 'ws', action: 'start' });
  expect(service.workspaceServerOperation).toHaveBeenCalledWith({ workspaceId: 'ws', operationId: executionId });
  expect(service.mekaWorkspaceServerLogs).toHaveBeenCalledWith({ workspaceId: 'ws', ownerGeneration: 42, service: 'web' });
});

it('reads execution receipts by UUID without falling back to branch receipts', async () => {
  const { service, request } = fixture();
  await expect(request('vcs.operation', { ...target, operationId: executionId }))
    .resolves.toMatchObject({ ok: true, output: { kind: 'unavailable' } });
  expect(service.mekaWorkspaceVcs).toHaveBeenCalledExactlyOnceWith({
    workspaceId: target.workspaceId, action: 'readVcsExecution', executionId,
  });
});

it('redacts absolute paths and credentials, and rejects unsupported actions before dispatch', async () => {
  const { service, request } = fixture();
  service.listWorkspaces.mockResolvedValueOnce([{
    ...workspace, title: 'PSB log at /srv/private/log with Bearer hidden-token', oidcToken: 'private-token',
  } as typeof workspace]);
  const reply = await request('workspaces.list');
  expect(JSON.stringify(reply)).not.toMatch(/private|hidden-token|oidcToken|clientPath/);
  await expect(request('vcs.push', target)).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  await expect(request('vcs.file_action', { ...target, action: 'diff', paths: ['../../outside'] }))
    .resolves.toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  await expect(request('vcs.file_action', { ...target, action: 'stage', paths: ['a.md'] }))
    .resolves.toMatchObject({ ok: false, code: 'UNSUPPORTED_CAPABILITY' });
  expect(service.mekaWorkspaceVcs).not.toHaveBeenCalled();
});

it('fails closed on confirmation refusal, scope changes, and workspace lock refusals', async () => {
  const { service, confirm, request, invalidate } = fixture();
  confirm.mockResolvedValueOnce(false);
  await expect(request('workspaces.occupy', target)).resolves.toMatchObject({ ok: false, code: 'RISK_CONFIRMATION_REQUIRED' });
  expect(service.occupyWorkspace).not.toHaveBeenCalled();
  service.ensureWorkspaceLocked.mockRejectedValueOnce({ failure: { code: 'WORKSPACE_NOT_OCCUPIED' } });
  await expect(request('server.action', { workspaceId: 'ws', action: 'start' }))
    .resolves.toMatchObject({ ok: false, code: 'PSB_WORKSPACE_NOT_OCCUPIED' });
  expect(service.workspaceServerAction).not.toHaveBeenCalled();
  confirm.mockImplementationOnce(async () => { invalidate(); return true; });
  await expect(request('workspaces.occupy', target)).resolves.toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  expect(service.occupyWorkspace).not.toHaveBeenCalled();
});
