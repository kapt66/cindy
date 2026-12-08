import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildMekaSubmitTargets, collectMekaSubmitWorkspaceFacts, detectMekaGitlinkWaitingTargets,
  normalizeMekaExecutorOutcome, orderMekaExecutionBatch, type MekaSubmitWorkspacePorts,
} from '../mekaSubmitAdapters';
import { createMekaSubmitDesktopWorkspacePorts } from '../mekaSubmitAdapters.desktop.js';
import { createMekaHostSubmitApprovalGate } from '../mekaSubmitApprovalGate.js';
import { bindMekaExecutorDispatch, takeMekaExecutorConfirmation } from '../../cindy-brain/mekaSubmitApproval.js';

const mekaRouter = vi.hoisted(() => ({
  listProjectBindings: vi.fn<(projectId: string) => Promise<string[]>>(),
  callProjectCapability: vi.fn<(projectId: string, route: string, input: Record<string, unknown>) => Promise<unknown>>(),
  getConnectionStatus: vi.fn(async () => ({ configured: true })),
  listInstances: vi.fn<() => Promise<unknown[]>>(),
}));
const mekaReadSession = vi.hoisted(() => vi.fn<() => Promise<Record<string, unknown>[]>>());
const mekaP4Call = vi.hoisted(() => vi.fn<(input: { tool: string; args: Record<string, unknown> }) => Promise<unknown>>());
const mekaAuthState = vi.hoisted(() => ({ dataOwnerId: 'owner', ownerGeneration: 1 }));
const mekaLocalRoot = process.platform === 'win32' ? 'C:/work/p4' : '/work/p4';
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  realpath: async (file: string) => file,
  stat: async () => ({ isDirectory: () => true }),
  lstat: async () => ({ isDirectory: () => false }),
}));
vi.mock('../../meka-settings/ipc.js', () => ({ getMekaRouterService: () => mekaRouter }));
vi.mock('../../authManager.js', () => ({ getAuthState: () => mekaAuthState }));
vi.mock('../../appSessionState.js', () => ({ isAppSessionBoundaryPending: () => false }));
vi.mock('../../localDb/schema.js', () => ({ sessions: {} }));
vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({ drizzle: { select: () => ({ from: () => ({ where: () => ({ limit: mekaReadSession }) }) }) } }),
}));
vi.mock('../../localDb/ipc/mekaProjects.js', () => ({
  getMekaProjectById: async (id: string) => id === 'project' ? { id, name: 'project', path: mekaLocalRoot, configUnavailable: false } : null,
}));
vi.mock('../../cindy-brain/index.js', () => ({
  findGhostForInstanceId: () => ({
    enabled: true, instanceKey: 'meka-p4', approval: { state: 'approved', revision: 'revision' },
    manifest: { id: 'meka-p4', tools: [
      { name: 'p4_status', parameters: { properties: { mekaWorkspaceDirectory: { type: 'string' } } } },
      { name: 'p4_submit', parameters: { properties: { mode: { enum: ['review', 'submit'] }, files: { type: 'array' },
        expectedReviewId: { type: 'number' } } } },
    ] },
  }),
  getGhostPipeDispatcher: () => ({ callGhostTool: mekaP4Call }),
}));
vi.mock('../../cindy-brain/ghostWorkdirPrefs.js', () => ({ isGhostDisabledForWorkdir: () => false }));

// Unit. S2/S3 regressions through the fact/selection/execution entry points:
// scoped CL facts and ambiguous path hints were absent from host tests, as were
// late/unknown direct executor replies. Minimal inputs are an unrelated CL or
// file in the same workspace, a selected registered gitlink, and a timed-out write.
const mekaDirectory = 'C:/work/game';
const mekaSubmodule = 'modules/gameplay';
const mekaInstance = { id: 'remote-1', instanceId: 'Dev machine', available: true, workingDir: '/remote/game' };
const mekaBranch = 'cindy-meka/fix/game-7';
const mekaInvalidSubmitBranches = ['cindy-meka/fix/sub/nested', 'cindy-meka/fix/Upper', `cindy-meka/fix/${'a'.repeat(65)}`];
const mekaMr = 'https://git.test/project/-/merge_requests/1';
const mekaComparison = 'https://git.test/project/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix';
const mekaCommit = 'd'.repeat(40);

beforeEach(() => {
  mekaAuthState.ownerGeneration = 1;
  mekaReadSession.mockResolvedValue([{
    workspaceKind: 'project', workingDir: mekaLocalRoot, remoteHostId: null, agentDeviceId: null,
  }]);
});

const mekaPreview = (scope: string, changes: readonly Record<string, unknown>[]) => ({
  ok: true, route: 'git.preview', output: { mekaExactScope: scope, mekaTotal: changes.length, changes },
});

function mekaPorts(overrides: Partial<MekaSubmitWorkspacePorts> = {}): MekaSubmitWorkspacePorts {
  return {
    resolveSessionWorkspace: async () => ({ projectId: 'project', directory: mekaDirectory, instances: [mekaInstance] }),
    readP4Status: async () => ({
      mekaWorkspaceDirectory: mekaDirectory,
      mekaCoverage: 'complete',
      staged: [{ path: mekaDirectory + '/Source/Feature.cs', change: 32 }],
      unstaged: [
        { path: mekaDirectory + '/Source/Second.cs', change: 32 },
        { path: mekaDirectory + '/Source/Other.cs', change: 10 },
        { path: mekaDirectory + '/Source/Neutral.cs', change: 36 },
        { path: mekaDirectory + '/Assets/Unity.unity', change: 'default' },
        { path: mekaDirectory + '/Source/Readme.md', change: 'default' },
        { path: mekaDirectory + '/Assets/Unassigned.meta' },
      ],
      changelists: [
        { id: 10, description: 'OTHER-9 修复' },
        { id: 32, description: 'GAME-7\n功能调整' },
        { id: 36, description: '尚未关联工单' },
      ],
    }),
    readGitSubmitFacts: async () => ({
      status: {
        ok: true, route: 'git.submit.status', output: {
          policy: { allowedTypes: ['fix'], targetBranch: 'develop' },
          current: { branch: 'cindy-meka/fix/game-7', lastSubmit: { mergeRequestUrl: 'https://git.test/p/-/merge_requests/1' } },
          capabilities: { submoduleSubmit: true },
          submodules: [{ path: mekaSubmodule, initialized: true }, { path: 'modules/uninitialized', initialized: false }],
        },
      },
      root: mekaPreview('.', [
        { path: mekaSubmodule, submodule: { toSha: 'unused-head' } },
        { path: 'src/root.ts', kind: 'modified' }, { path: 'common.ts', kind: 'modified' },
      ]),
      submodules: [
        { path: mekaSubmodule, reply: mekaPreview(mekaSubmodule, [{ path: 'common.ts' }, { path: 'src/child.ts' }]) },
        { path: 'lookalike', reply: mekaPreview('lookalike', [{ path: 'untrusted.ts' }]) },
      ],
    }),
    executeP4Submit: vi.fn(),
    executeGitSubmit: vi.fn(),
    ...overrides,
  };
}

describe('Meka submit workspace facts and targets', () => {
  it('prioritizes the dedicated CL, excludes other tickets and keeps default noise out of the approved selection', async () => {
    const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts(), 'task');
    const targets = buildMekaSubmitTargets(facts, {
      jiraKey: 'game-7', touchedFiles: ['c:\\WORK\\GAME\\source\\FEATURE.cs', 'source/readme.md', 'Source/Other.cs'],
      hintText: 'Assets/Unity.unity Assets/Unassigned.meta',
    });
    expect(targets.map(target => target.id)).toEqual([
      'p4:32', 'p4:36', 'p4:default', 'p4:unassigned', 'git:remote-1:modules/gameplay', 'git:remote-1:.', 'p4:10',
    ]);
    expect(targets[0]).toMatchObject({ autoMatchedReason: expect.stringContaining('GAME-7'), files: [
      { relativePath: 'Source/Feature.cs', touchedBySession: true, selected: true },
      { relativePath: 'Source/Second.cs', selected: true },
    ] });
    expect(targets[2]).toMatchObject({ autoMatchedReason: expect.stringContaining('1'), files: [
      { relativePath: 'Assets/Unity.unity', selected: false },
      { relativePath: 'Source/Readme.md', touchedBySession: true, selected: true },
    ] });
    expect(targets[3].files[0].selected).toBe(false);
    expect(targets.at(-1)).toMatchObject({ skipped: true, skipReason: expect.stringContaining('OTHER-9'),
      files: [{ touchedBySession: true, selected: false }] });
  });

  it('selects whole paths and rejects ambiguous, partial and unrelated hints across repositories', async () => {
    const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts(), 'task');
    const targets = buildMekaSubmitTargets(facts, {
      touchedFiles: ['common.ts', 'C:/other/game/Source/Feature.cs', 'modules/gameplay/src/child.ts', 'Source/Neut'],
      hintText: '只提交 `Source/Readme.md` 和 src/root.ts，Unity',
    });
    expect(targets.flatMap(target => target.files.filter(file => file.selected).map(file => [
      target.id, file.path, file.touchedBySession ?? false,
    ]))).toEqual([
      ['p4:default', mekaDirectory + '/Source/Readme.md', false],
      ['git:remote-1:modules/gameplay', 'src/child.ts', true],
      ['git:remote-1:.', 'src/root.ts', false],
    ]);
  });

  it('keeps Linux Git touch and hint attribution case-sensitive', async () => {
    const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts({ readGitSubmitFacts: async () => ({
      status: {}, root: mekaPreview('.', [{ path: 'src/State.ts' }, { path: 'src/state.ts' }, { path: 'src/Only.ts' }]), submodules: [],
    }) }), 'task');
    const [repo] = buildMekaSubmitTargets(facts, { touchedFiles: ['src/state.ts', 'src/only.ts'], hintText: 'STATE.ts' })
      .filter(target => target.kind === 'git');
    expect(repo.files.map(file => [file.path, file.selected, !!file.touchedBySession])).toEqual([
      ['src/State.ts', false, false], ['src/state.ts', true, true], ['src/Only.ts', false, false],
    ]);
  });

  it.each([
    [1_795_915_001_234, 1_795_915_001_234],
    ['2026-11-29T12:30:01.234Z', '2026-11-29T12:30:01.234Z'],
    ['2024-02-29T23:30:00-08:00', '2024-02-29T23:30:00-08:00'],
    [Infinity, undefined],
    [1e100, undefined],
    [8_640_000_000_000_001, undefined],
    ['2026-02-30T01:00:00Z', undefined],
  ])('normalizes last-submit wire timestamps (%s)', async (submittedAt, expected) => {
    const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts({ readGitSubmitFacts: async () => ({
      status: { ok: true, route: 'git.submit.status', output: {
        policy: { branchPrefix: 'cindy-meka/', allowedTypes: ['fix'], targetBranch: 'develop' },
        current: { branch: mekaBranch, lastSubmit: { branch: mekaBranch, targetBranch: 'develop', commitSha: mekaCommit,
          mergeRequestUrl: mekaMr, submittedAt } }, submodules: [], capabilities: { submoduleSubmit: true, dryRun: true },
      } },
      root: mekaPreview('.', []), submodules: [],
    }) }), 'task');
    expect(facts.git[0].current.lastSubmit?.submittedAt).toBe(expected);
  });

  it.each(['C:/work/game-copy/outside.cs', 'C:/work/game/../outside.cs', 'C:/work/game/file.cs:stream'])(
    'leaves Git available when P4 reports an unsafe path (%s)', async invalid => {
      const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts({
        readP4Status: async () => ({ mekaWorkspaceDirectory: mekaDirectory, staged: [], unstaged: [{ path: invalid }] }),
      }), 'task');
      expect(facts.p4).toMatchObject({ available: false, error: expect.stringContaining('越界'), files: [] });
      expect(facts.git[0]).toMatchObject({
        available: true, policy: { allowedTypes: ['fix'], targetBranch: 'develop' },
        repositories: [{ available: true }, { submodulePath: mekaSubmodule, available: true }],
      });
      expect(buildMekaSubmitTargets(facts).map(target => target.kind)).toEqual(['git-submodule', 'git']);
    },
  );

  it('starts P4 and Git reads in parallel and reports a rejected P4 source without losing Git facts', async () => {
    const original = mekaPorts();
    let fail!: (error: unknown) => void;
    const p4 = new Promise((_, reject) => { fail = reject; });
    const git = vi.fn(original.readGitSubmitFacts);
    const collecting = collectMekaSubmitWorkspaceFacts(mekaPorts({ readP4Status: () => p4, readGitSubmitFacts: git }), 'task');
    try {
      await vi.waitFor(() => expect(git).toHaveBeenCalledExactlyOnceWith('project', 'remote-1'), { interval: 1, timeout: 50 });
    } finally {
      fail(new Error('connection unavailable'));
    }
    await expect(collecting).resolves.toMatchObject({ p4: { available: false }, git: [{ available: true }] });
  });

  it('blocks the whole parent for a selected registered gitlink, even after the child has an MR', async () => {
    const facts = await collectMekaSubmitWorkspaceFacts(mekaPorts(), 'task');
    const targets = buildMekaSubmitTargets(facts, {
      jiraKey: 'GAME-7', touchedFiles: [mekaSubmodule, 'src/root.ts', 'src/child.ts'],
    });
    const child = targets.find(target => target.kind === 'git-submodule')!;
    const parent = targets.find(target => target.kind === 'git')!;
    expect(child).toMatchObject({ submodulePath: mekaSubmodule, files: [
      { path: 'common.ts', selected: false }, { path: 'src/child.ts', selected: true },
    ] });
    expect(parent).toMatchObject({ waiting: true, waitingReason: expect.stringContaining('真实合并前') });
    expect(orderMekaExecutionBatch([...targets].reverse()).map(target => target.id)).toEqual([
      'p4:32', 'git:remote-1:modules/gameplay',
    ]);
    const reselected = detectMekaGitlinkWaitingTargets(targets.map(target => target === child ? { ...child, completed: true }
      : target === parent ? { ...parent, files: parent.files.map(file => file.path === mekaSubmodule ? { ...file, selected: false } : file) } : target));
    expect(reselected.find(target => target.kind === 'git')?.waiting).toBeUndefined();
    expect(orderMekaExecutionBatch(reselected).map(target => target.id)).toEqual(['p4:32', 'git:remote-1:.']);
    expect(orderMekaExecutionBatch([{ ...child, completed: true }, parent])).toEqual([]);
  });
});

describe('Meka submit Desktop Router adapter', () => {
  it.each([
    { scenario: 'exact match', projectBindings: ['remote-1', 'other-instance'], gitError: undefined },
    { scenario: 'different instance', projectBindings: ['other-instance'], gitError: '当前 PSB 会话对应的 Router 实例未绑定到此 Meka 项目' },
    { scenario: 'empty binding', projectBindings: [], gitError: '此 Meka 项目尚未绑定 Router 实例' },
  ])('checks the local PSB project binding before Router requests ($scenario)', async ({ projectBindings, gitError }) => {
    mekaReadSession.mockResolvedValue([{ workspaceKind: 'meka', workingDir: '/psb-remote/game', remoteHostId: 'psb:remote-session',
      mekaProjectId: 'project', mekaRoleId: 'role', agentDeviceId: null }]);
    mekaRouter.listProjectBindings.mockClear().mockResolvedValue(projectBindings);
    mekaRouter.getConnectionStatus.mockClear();
    mekaRouter.listInstances.mockClear().mockResolvedValue([mekaInstance, { ...mekaInstance, id: 'other-instance' }]);
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route) =>
      route === 'git.preview' ? mekaPreview('.', [{ path: 'src/approved.ts' }]) : { ok: true, route, output: {} });
    mekaP4Call.mockClear();
    const resolveMekaPsbRouterInstance = vi.fn(async () => 'remote-1');
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization: vi.fn(), resolveMekaPsbRouterInstance });

    const facts = await collectMekaSubmitWorkspaceFacts(ports, 'task');
    expect(resolveMekaPsbRouterInstance).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task', psbSessionId: 'remote-session', projectId: 'project' });
    const bound = gitError === undefined;
    expect(facts.workspace).toMatchObject({ projectId: 'project', instances: bound ? [mekaInstance] : [] });
    expect(facts.workspace?.gitError).toBe(gitError);
    expect(facts.error).toBe(gitError);
    expect(mekaRouter.listProjectBindings).toHaveBeenCalledExactlyOnceWith('project');
    expect(mekaRouter.getConnectionStatus).toHaveBeenCalledTimes(bound ? 1 : 0);
    expect(mekaRouter.listInstances).toHaveBeenCalledTimes(bound ? 1 : 0);
    expect(facts.p4).toBeUndefined();
    expect(mekaP4Call).not.toHaveBeenCalled();
    expect(facts.git.map(git => git.instanceId)).toEqual(bound ? ['remote-1'] : []);
    expect(mekaRouter.callProjectCapability.mock.calls.map(([, route, input]) => [route, input.instanceId]))
      .toEqual(bound ? [['git.submit.status', 'remote-1'], ['git.preview', 'remote-1']] : []);
  });

  it('keeps a PSB workspace visible without scanning Router when the session has no verified binding', async () => {
    mekaReadSession.mockResolvedValue([{ workspaceKind: 'meka', workingDir: '/psb-remote/game', remoteHostId: 'psb:remote-session',
      mekaProjectId: 'project', mekaRoleId: 'role', agentDeviceId: null }]);
    mekaRouter.listProjectBindings.mockReset().mockResolvedValue(['remote-1']);
    mekaRouter.callProjectCapability.mockClear();
    const facts = await collectMekaSubmitWorkspaceFacts(createMekaSubmitDesktopWorkspacePorts({
      consumeWriteAuthorization: vi.fn(),
    }), 'task');
    expect(facts).toMatchObject({ workspace: { projectId: 'project', instances: [] }, git: [], error: expect.stringContaining('绑定') });
    expect(mekaRouter.listProjectBindings).not.toHaveBeenCalled();
    expect(mekaRouter.callProjectCapability).not.toHaveBeenCalled();
  });

  // Basis: sessions.agentDeviceId only routes Agent execution (e.g. share:<id> provider);
  // local P4 workspace and MCPRouter project bindings still belong to this desktop.
  it('resolves both local P4 directory and MCPRouter project bindings when agentDeviceId is set', async () => {
    mekaReadSession.mockResolvedValue([{
      workspaceKind: 'project', workingDir: mekaLocalRoot, remoteHostId: null,
      mekaProjectId: 'project', mekaRoleId: 'role', agentDeviceId: 'share:5da7da8c-e1be-4e2a-ad56-14d7bfbcc2dc',
    }]);
    mekaRouter.listProjectBindings.mockReset().mockResolvedValue(['remote-1']);
    mekaRouter.getConnectionStatus.mockReset().mockResolvedValue({ configured: true });
    mekaRouter.listInstances.mockReset().mockResolvedValue([mekaInstance]);
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route) =>
      route === 'git.preview' ? mekaPreview('.', [{ path: 'internal/battle/battle/battle_main_formation.go' }])
        : { ok: true, route, output: {} });
    mekaP4Call.mockReset().mockResolvedValue({
      ok: true, result: { mekaWorkspaceDirectory: mekaLocalRoot, openedFiles: [] },
    });

    const facts = await collectMekaSubmitWorkspaceFacts(createMekaSubmitDesktopWorkspacePorts({
      consumeWriteAuthorization: vi.fn(),
    }), 'task');
    expect(facts.error).toBeUndefined();
    expect(facts.workspace).toMatchObject({
      directory: mekaLocalRoot,
      projectId: 'project',
      instances: [mekaInstance],
    });
    expect(facts.git.map(git => git.instanceId)).toEqual(['remote-1']);
    expect(mekaP4Call).toHaveBeenCalledTimes(1);
  });

  it('reads the exact registered Git scopes and requires one approval before writing the bound project', async () => {
    const consumeWriteAuthorization = vi.fn(() => false);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route, input) => {
      if (route === 'git.submit.status') {
        return { ok: true, route, output: { submodules: [
          { path: mekaSubmodule, initialized: true }, { path: 'modules/absent', initialized: false },
          { path: '../not-a-child', initialized: true },
        ] } };
      }
      if (route === 'git.preview') return mekaPreview(String(input.submodulePath ?? '.'), input.submodulePath ? [{ path: 'src/child.ts' }] : []);
      return { ok: true, route, output: { status: 'submitted', pushed: true, branch: mekaBranch,
        mergeRequest: { created: true, url: 'https://git.test/project/-/merge_requests/2' } } };
    });
    mekaRouter.listProjectBindings.mockResolvedValue(['remote-1']);

    const facts = await ports.readGitSubmitFacts('project', 'remote-1');
    expect(facts.submodules.map(child => child.path)).toEqual([mekaSubmodule]);
    expect(mekaRouter.callProjectCapability.mock.calls).toEqual([
      ['project', 'git.submit.status', { instanceId: 'remote-1' }],
      ['project', 'git.preview', { instanceId: 'remote-1', refresh: false, requireExactScope: true }],
      ['project', 'git.preview', { instanceId: 'remote-1', refresh: false, requireExactScope: true, submodulePath: mekaSubmodule }],
    ]);

    const input = { instanceId: 'remote-1', submodulePath: mekaSubmodule, type: 'fix',
      branch: 'cindy-meka/fix/game-7', expectedMergeRequestUrl: 'https://git.test/project/-/merge_requests/1',
      paths: ['src/child.ts'], message: 'GAME-7 Fix gameplay',
    };
    mekaRouter.callProjectCapability.mockClear();
    await expect(ports.executeGitSubmit('project', input)).resolves.toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(mekaRouter.callProjectCapability.mock.calls.map(([, route]) => route)).toEqual(['git.preview']);

    mekaRouter.callProjectCapability.mockClear();
    consumeWriteAuthorization.mockReturnValueOnce(true);
    const outcome = await ports.executeGitSubmit('project', input);
    expect(consumeWriteAuthorization).toHaveBeenLastCalledWith({ kind: 'git', projectId: 'project', input });
    expect(mekaRouter.callProjectCapability.mock.calls).toEqual([
      ['project', 'git.preview', { instanceId: 'remote-1', refresh: false, requireExactScope: true, submodulePath: mekaSubmodule }],
      ['project', 'git.submit', input],
    ]);
    expect(normalizeMekaExecutorOutcome({ kind: 'git-submodule' }, outcome)).toMatchObject({
      status: 'unknown', code: 'MR_APPEND_TARGET_MISMATCH', retryable: false,
    });
  });

  it.each([undefined, ...mekaInvalidSubmitBranches])('requires a valid original branch before making any append calls (%s)', async branch => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    mekaRouter.listProjectBindings.mockReset().mockResolvedValue(['remote-1']);
    mekaRouter.callProjectCapability.mockReset().mockResolvedValue(mekaPreview('.', [{ path: 'approved.ts' }]));
    const input = { instanceId: 'remote-1', paths: ['approved.ts'], message: 'GAME-7', expectedMergeRequestUrl: mekaMr, branch };
    await expect(ports.executeGitSubmit('project', input)).resolves.toMatchObject({ errorCode: 'INVALID_INPUT' });
    expect(mekaRouter.listProjectBindings).not.toHaveBeenCalled();
    expect(mekaRouter.callProjectCapability).not.toHaveBeenCalled();
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();
  });

  // Unit regression for the Runtime-15 Git append contract. A push with
  // created:false and no URL still yields the approved MR receipt. Earlier
  // coverage only exercised replies with a URL and missed this shape.
  it.each([
    { scenario: 'runtime push without a URL', mergeRequest: { created: false }, mismatch: false,
      expectedBranch: 'cindy-meka/feat/meka-123-2' },
    { scenario: '64-character slug', mergeRequest: { created: false }, mismatch: false,
      expectedBranch: `cindy-meka/0_legacy.v1/${'a'.repeat(64)}` },
    { scenario: 'existing MR URL', mergeRequest: { created: false, url: mekaMr }, mismatch: false },
    { scenario: 'unexpected MR creation', mergeRequest: { created: true, url: mekaMr }, mismatch: true },
    { scenario: 'old response without MR metadata', mismatch: true },
    { scenario: 'different branch', mergeRequest: { created: false }, branch: 'cindy-meka/fix/wrong', mismatch: true },
    { scenario: 'different MR', mergeRequest: { created: false, url: mekaMr.replace(/1$/, '2') }, mismatch: true },
    { scenario: 'comparison link', mergeRequest: { created: false, url: mekaComparison }, mismatch: true },
    { scenario: 'malformed URL', mergeRequest: { created: false, url: 'not a URL' }, mismatch: true },
  ])('verifies the Git append receipt ($scenario)', async ({ mergeRequest, expectedBranch = mekaBranch, branch = expectedBranch, mismatch }) => {
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization: () => true });
    mekaRouter.listProjectBindings.mockResolvedValue(['remote-1']);
    const output = { status: 'submitted', pushed: true, branch, commitSha: mekaCommit, shortSha: 'abcd123',
      ...(mergeRequest ? { mergeRequest } : {}) };
    const reply = { ok: true, route: 'git.submit', output };
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route) =>
      route === 'git.preview' ? mekaPreview('.', [{ path: 'approved.ts' }]) : reply);
    const input = { instanceId: 'remote-1', paths: ['approved.ts'], message: 'GAME-7',
      expectedMergeRequestUrl: mekaMr, branch: expectedBranch };
    const expected = { expectedMergeRequestUrl: mekaMr, expectedBranch };
    const url = mergeRequest?.url;
    const facts = { pushed: true, branch, commitSha: mekaCommit, shortSha: output.shortSha,
      ...(url?.startsWith('https://') ? { mergeRequestUrl: url } : {}) };

    const result = await ports.executeGitSubmit('project', input);
    expect(mekaRouter.callProjectCapability.mock.calls.filter(([, route]) => route === 'git.submit'))
      .toEqual([['project', 'git.submit', input]]);
    if (mismatch) {
      expect(result).toMatchObject({ ok: false, errorCode: 'MR_APPEND_TARGET_MISMATCH', outcomeKnown: false, ...facts });
      const unknown = { status: 'unknown', code: 'MR_APPEND_TARGET_MISMATCH', retryable: false, ...facts };
      expect(normalizeMekaExecutorOutcome({ kind: 'git' }, reply, expected)).toMatchObject(unknown);
      expect(normalizeMekaExecutorOutcome({ kind: 'git' }, result)).toMatchObject(unknown);
    } else {
      expect(result).toEqual(reply);
      expect(normalizeMekaExecutorOutcome({ kind: 'git' }, result, expected)).toEqual({
        status: 'completed', provider: 'gitlab', mergeRequestUrl: mekaMr, branch, shortSha: output.shortSha,
      });
    }
  });

  it.each([
    { scenario: 'created MR', append: false, mergeRequest: { created: true, url: mekaMr }, pushed: true },
    { scenario: 'runtime append', append: true, mergeRequest: { created: false }, pushed: true },
    { scenario: 'append mismatch', append: true, mergeRequest: { created: true, url: mekaMr }, pushed: true, mismatch: true },
    { scenario: 'push without an MR', append: false, pushed: true },
    { scenario: 'failure without a push', append: false, pushed: false },
  ])('handles a Git $scenario reply after an account switch', async ({ append, mergeRequest, pushed, mismatch }) => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    mekaRouter.listProjectBindings.mockReset().mockResolvedValue(['remote-1']);
    const reply = pushed ? { ok: true, route: 'git.submit', output: {
      status: 'submitted', pushed, branch: mekaBranch, commitSha: mekaCommit, shortSha: 'abcd123', mergeRequest,
    } } : { ok: false, errorCode: 'PERMISSION_DENIED' };
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route) => {
      if (route === 'git.preview') return mekaPreview('.', [{ path: 'approved.ts' }]);
      mekaAuthState.ownerGeneration += 1;
      return reply;
    });
    const result = await ports.executeGitSubmit('project', { instanceId: 'remote-1', paths: ['approved.ts'], message: 'GAME-7',
      ...(append ? { branch: mekaBranch, expectedMergeRequestUrl: mekaMr } : {}) });
    expect(mekaRouter.callProjectCapability.mock.calls.map(([, route]) => route)).toEqual(['git.preview', 'git.submit']);
    expect(consumeWriteAuthorization).toHaveBeenCalledTimes(1);
    if (mismatch) {
      expect(result).toMatchObject({ ok: false, errorCode: 'MR_APPEND_TARGET_MISMATCH', outcomeKnown: false, pushed: true,
        branch: mekaBranch, commitSha: mekaCommit, shortSha: 'abcd123', mergeRequestUrl: mekaMr });
    } else if (pushed) {
      expect(result).toBe(reply);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'GIT_EXECUTION_UNKNOWN', outcomeKnown: false });
    }
  });

  it.each(['INTERNAL', 'PERMISSION_DENIED'])('retains Git push facts on a %s reply after an account switch', async errorCode => {
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization: () => true });
    const facts = { pushed: true, branch: mekaBranch, commitSha: mekaCommit };
    const reply = { ok: false, errorCode, ...facts };
    mekaRouter.listProjectBindings.mockReset().mockResolvedValue(['remote-1']);
    mekaRouter.callProjectCapability.mockReset().mockImplementation(async (_project, route) => {
      if (route === 'git.preview') return mekaPreview('.', [{ path: 'approved.ts' }]);
      mekaAuthState.ownerGeneration += 1;
      return reply;
    });
    const result = await ports.executeGitSubmit('project', { instanceId: 'remote-1', paths: ['approved.ts'], message: 'GAME-7' });
    expect(result).toBe(reply);
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, result)).toMatchObject({
      status: 'unknown', code: errorCode, retryable: false, ...facts,
    });
  });

  it.each(['old.ts', 'new.ts'])('rejects half of a Git rename before writing (%s)', async selected => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    mekaRouter.listProjectBindings.mockResolvedValue(['remote-1']);
    mekaRouter.callProjectCapability.mockReset().mockResolvedValue(mekaPreview('.', [{ path: 'new.ts', originalPath: 'old.ts' }]));
    const result = await ports.executeGitSubmit('project', { instanceId: 'remote-1', paths: [selected], message: 'GAME-7' });
    expect(result).toMatchObject({ errorCode: 'APPROVED_SCOPE_CHANGED', message: expect.stringContaining('重命名') });
    expect(mekaRouter.callProjectCapability.mock.calls.map(([, route]) => route)).toEqual(['git.preview']);
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();
  });

  it('refuses to invoke git.submit if the runtime would also commit an unapproved staged file', async () => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    mekaRouter.listProjectBindings.mockResolvedValue(['remote-1']);
    mekaRouter.callProjectCapability.mockReset().mockResolvedValue(mekaPreview('.', [
      { path: 'approved.ts', indexStatus: ' ' }, { path: 'unrelated.ts', indexStatus: 'M' },
    ]));
    const result = await ports.executeGitSubmit('project', {
      instanceId: 'remote-1', paths: ['approved.ts'], message: 'GAME-7 Approved change',
    });
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, result)).toMatchObject({ status: 'failed', code: 'APPROVED_SCOPE_CHANGED' });
    expect(mekaRouter.callProjectCapability.mock.calls.map(([, route]) => route)).toEqual(['git.preview']);
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();
  });
});

describe('Meka submit Desktop P4 adapter', () => {
  it.each([
    { scenario: 'review receipt', reply: { reviewId: 17, reviewUrl: 'https://p4.test/reviews/17' }, completed: true },
    { scenario: 'error reply', reply: { ok: false, errorCode: 'PERMISSION_DENIED' }, completed: false },
    { scenario: 'empty reply', reply: {}, completed: false },
  ])('handles a P4 $scenario after an account switch', async ({ reply, completed }) => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    const selected = mekaLocalRoot + '/selected.cs';
    mekaP4Call.mockReset().mockImplementation(async ({ tool }) => {
      if (tool === 'p4_status') return { ok: true, result: { mekaWorkspaceDirectory: mekaLocalRoot,
        mekaCoverage: 'complete', staged: [], unstaged: [{ path: selected }] } };
      mekaAuthState.ownerGeneration += 1;
      return reply;
    });
    const result = await ports.executeP4Submit('task', { mode: 'review', files: [selected], message: 'GAME-7' });
    expect(mekaP4Call.mock.calls.map(([call]) => call.tool)).toEqual(['p4_status', 'p4_submit']);
    expect(consumeWriteAuthorization).toHaveBeenCalledTimes(1);
    if (completed) {
      expect(result).toBe(reply);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'P4_EXECUTION_UNKNOWN', outcomeKnown: false });
    }
  });

  it.each(['default', 'unassigned', undefined] as const)('rechecks selected loose files before authorizing a P4 write (%s)', async changelist => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    const selected = mekaLocalRoot + '/selected.cs';
    const scoped = (change: number | 'default' | undefined) => ({ ok: true, result: { mekaWorkspaceDirectory: mekaLocalRoot,
      mekaCoverage: 'complete', staged: [], unstaged: [{ path: selected, change }] } });
    mekaP4Call.mockReset().mockResolvedValueOnce(scoped(900));
    const args = { mode: 'review' as const, changelist, files: [selected], message: 'GAME-7' };
    await expect(ports.executeP4Submit('task', args)).resolves.toMatchObject({ errorCode: 'APPROVED_SCOPE_CHANGED', outcomeKnown: true });
    expect(mekaP4Call.mock.calls.map(([call]) => [call.tool, call.args])).toEqual([
      ['p4_status', { mekaWorkspaceDirectory: mekaLocalRoot }],
    ]);
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();

    mekaP4Call.mockReset().mockResolvedValueOnce(scoped(changelist === 'default' ? 'default' : undefined))
      .mockResolvedValueOnce({ ok: true, result: { reviewId: 35, reviewUrl: 'https://p4.test/reviews/35' } });
    const reply = await ports.executeP4Submit('task', args);
    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, reply).status).toBe('completed');
    expect(mekaP4Call.mock.calls.map(([call]) => call.tool)).toEqual(['p4_status', 'p4_submit']);
    expect(consumeWriteAuthorization).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 28])('checks whole numbered CL membership before create or append (%s)', async expectedReviewId => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization });
    const selected = mekaLocalRoot + '/selected.cs';
    const another = mekaLocalRoot + '/also-in-cl.cs';
    mekaP4Call.mockReset().mockImplementation(async ({ tool, args }) => {
      if (tool === 'p4_submit') return { ok: true, result: { reviewId: 35, reviewUrl: 'https://p4.test/reviews/35' } };
      if (!args.mekaWorkspaceDirectory) return { ok: true, result: { p4RootPath: mekaLocalRoot,
        changelists: [{ id: 900, description: 'GAME-7', fileCount: 2, fileCountExact: true }] } };
      return { ok: true, result: { mekaWorkspaceDirectory: mekaLocalRoot, mekaCoverage: 'complete',
        staged: [], unstaged: [{ path: selected, change: 900 }, { path: another, change: 900 }] } };
    });
    const scope = { mode: 'review' as const, changelist: 900, message: 'GAME-7',
      ...(expectedReviewId === undefined ? {} : { expectedReviewId }) };
    await expect(ports.executeP4Submit('task', { ...scope, files: [selected] }))
      .resolves.toMatchObject({ errorCode: 'APPROVED_SCOPE_CHANGED' });
    expect(mekaP4Call.mock.calls.map(([call]) => call.tool)).toEqual(['p4_status', 'p4_status']);
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();

    mekaP4Call.mockClear();
    const args = { ...scope, files: [selected, another] };
    const result = await ports.executeP4Submit('task', args);
    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, result)).toMatchObject({ status: 'completed', reviewId: 35 });
    expect(consumeWriteAuthorization).toHaveBeenCalledExactlyOnceWith({
      kind: 'p4', sessionId: 'task', directory: mekaLocalRoot, executorInstanceId: 'meka-p4', args,
    });
    expect(mekaP4Call.mock.calls.map(([call]) => call.tool)).toEqual(['p4_status', 'p4_status', 'p4_submit']);
    expect(mekaP4Call.mock.lastCall?.[0].args).toEqual(args);
  });

  it.each([
    { label: 'numbered CL', changelist: 6571847 as const, expectedTools: ['p4_status', 'p4_status', 'p4_submit'] },
    { label: 'default CL', changelist: 'default' as const, expectedTools: ['p4_status', 'p4_submit'] },
  ])('keeps preflight p4_status outside mekaExecutorScope and binds real confirmation only on p4_submit ($label)', async ({ changelist, expectedTools }) => {
    const gate = createMekaHostSubmitApprovalGate();
    const ports = createMekaSubmitDesktopWorkspacePorts({
      consumeWriteAuthorization: write => gate.consumeWriteAuthorization(write),
      runApprovedP4Dispatch: (write, dispatch) => gate.runApprovedP4Dispatch(write, dispatch),
    });
    const selected = mekaLocalRoot + '/selected.cs';
    const another = mekaLocalRoot + '/also-in-cl.cs';
    const files = typeof changelist === 'number' ? [selected, another] : [selected];
    const args = { mode: 'review' as const, changelist, files, message: 'SAGA-416 调整布点' };
    let callSeq = 0;
    const confirmedResults: Array<boolean | undefined> = [];
    mekaP4Call.mockReset().mockImplementation(async ({ tool, args: toolArgs }) => {
      const callId = 'call-' + ++callSeq;
      // Mirrors PipeDispatcher.callGhostTool -> bindMekaExecutorDispatch before dispatching to sandbox.
      if (!bindMekaExecutorDispatch(callId, 'meka-p4', 'task', tool, toolArgs, () => true)) {
        return { ok: false, errorCode: 'PERMISSION_DENIED', message: 'Meka 提交批次授权已失效或目标已改变' };
      }
      if (tool === 'p4_status') {
        confirmedResults.push(takeMekaExecutorConfirmation('meka-p4', callId));
        if (!toolArgs.mekaWorkspaceDirectory) {
          return { ok: true, result: { p4RootPath: mekaLocalRoot,
            changelists: [{ id: 6571847, description: 'SAGA-416', fileCount: 2, fileCountExact: true }] } };
        }
        return { ok: true, result: { mekaWorkspaceDirectory: mekaLocalRoot, mekaCoverage: 'opened-only',
          staged: [], unstaged: files.map(file => ({ path: file, change: changelist })) } };
      }
      confirmedResults.push(takeMekaExecutorConfirmation('meka-p4', callId));
      // Second confirmation attempt on the same single-shot lease must be denied.
      confirmedResults.push(takeMekaExecutorConfirmation('meka-p4', callId));
      return { ok: true, result: { status: 'submitted', reviewId: 901, reviewUrl: 'https://p4.test/reviews/901', changelist } };
    });

    const reply = await gate.runP4Write({
      sessionId: 'task', directory: mekaLocalRoot, executorInstanceId: 'meka-p4', args, isCurrent: () => true,
    }, () => ports.executeP4Submit('task', args));

    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, reply)).toMatchObject({ status: 'completed', reviewId: 901 });
    expect(mekaP4Call.mock.calls.map(([call]) => call.tool)).toEqual(expectedTools);
    expect(confirmedResults).toEqual([...expectedTools.slice(0, -1).map(() => undefined), true, false]);
  });

  it('surfaces FACTS_UNAVAILABLE instead of misreporting scope change when p4_status preflight fails', async () => {
    const consumeWriteAuthorization = vi.fn(() => true);
    const runApprovedP4Dispatch = vi.fn();
    const ports = createMekaSubmitDesktopWorkspacePorts({ consumeWriteAuthorization, runApprovedP4Dispatch });
    const selected = mekaLocalRoot + '/selected.cs';
    mekaP4Call.mockReset().mockResolvedValueOnce({ ok: false, errorCode: 'PERMISSION_DENIED', message: 'P4 状态不可用' });
    const reply = await ports.executeP4Submit('task', { mode: 'review', changelist: 6571847, files: [selected], message: 'SAGA-416' });
    expect(reply).toMatchObject({ ok: false, errorCode: 'FACTS_UNAVAILABLE', outcomeKnown: true, message: 'P4 状态不可用' });
    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, reply)).toMatchObject({ status: 'failed', code: 'FACTS_UNAVAILABLE' });
    expect(consumeWriteAuthorization).not.toHaveBeenCalled();
    expect(runApprovedP4Dispatch).not.toHaveBeenCalled();
  });
});

describe('Meka submit executor results', () => {
  it('normalizes verified P4 and Git receipts from their actual transport envelopes', () => {
    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, {
      ok: true, result: { status: 'submitted', reviewId: '123', reviewUrl: 'https://swarm.test/reviews/123', changelist: 64 },
    })).toEqual({ status: 'completed', provider: 'p4', reviewId: 123, reviewUrl: 'https://swarm.test/reviews/123', changeList: 64 });
    expect(normalizeMekaExecutorOutcome({ kind: 'git-submodule' }, {
      ok: true, route: 'git.submit',
      output: { status: 'submitted', pushed: true, branch: 'cindy-meka/fix/game-7', shortSha: 'acbd123',
        mergeRequest: { url: 'https://git.test/p/-/merge_requests/1' } },
    })).toMatchObject({ status: 'completed', provider: 'gitlab', branch: 'cindy-meka/fix/game-7', shortSha: 'acbd123',
      mergeRequestUrl: 'https://git.test/p/-/merge_requests/1' });
  });

  it('rejects a runtime append expectation with no approved branch', () => {
    const reply = { status: 'submitted', pushed: true, branch: mekaBranch, mergeRequest: { created: false, url: mekaMr } };
    // @ts-expect-error Append callers must provide both fields. Check runtime input too.
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, reply, { expectedMergeRequestUrl: mekaMr })).toMatchObject({
      status: 'unknown', code: 'MR_APPEND_TARGET_MISMATCH', retryable: false, pushed: true, branch: mekaBranch,
    });
  });

  it.each([
    { expectedMergeRequestUrl: mekaMr, expectedBranch: '   ' },
    { expectedMergeRequestUrl: mekaMr, expectedBranch: 'main' },
    { expectedMergeRequestUrl: mekaMr, expectedBranch: 'cindy-meka/fix/..' },
    ...mekaInvalidSubmitBranches.map(expectedBranch => ({ expectedMergeRequestUrl: mekaMr, expectedBranch })),
    { expectedMergeRequestUrl: mekaMr.replace(/1$/, '0'), expectedBranch: mekaBranch },
  ])('rejects an invalid Git append expectation (%j)', expected => {
    const reply = { status: 'submitted', pushed: true, branch: expected.expectedBranch,
      mergeRequest: { created: false, url: expected.expectedMergeRequestUrl } };
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, reply, expected)).toMatchObject({
      status: 'unknown', code: 'MR_APPEND_TARGET_MISMATCH', retryable: false, pushed: true,
    });
  });

  it.each([
    { created: false, url: mekaMr }, { created: true, url: mekaComparison }, { created: false, url: mekaComparison },
    { created: true, url: 'https://git.test/project/-/merge_requests/0' },
  ])('retains pushed Git facts and requires MR verification (%j)', mergeRequest => {
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, { ok: true, route: 'git.submit', output: {
      status: 'submitted', pushed: true, branch: mekaBranch, commitSha: mekaCommit, mergeRequest,
    } })).toMatchObject({ status: 'unknown', code: 'MR_UNVERIFIED', retryable: false, pushed: true, branch: mekaBranch, commitSha: mekaCommit,
      mergeRequestUrl: mergeRequest.url });
  });

  it('returns actionable known rejections when the executor proves it did not write', () => {
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, {
      ok: true, output: { status: 'blocked', reason: 'session-open' },
    })).toMatchObject({ status: 'failed', code: 'EXECUTION_BLOCKED', reasonHint: expect.stringContaining('结束') });
    expect(normalizeMekaExecutorOutcome({ kind: 'p4' }, {
      ok: false, errorCode: 'PERMISSION_DENIED', message: '拒绝执行',
    })).toMatchObject({ status: 'failed', code: 'PERMISSION_DENIED' });
  });

  it.each([
    { ok: false, code: 'TIMEOUT', message: 'Timed out' },
    { ok: false, error: { code: 'INVALID_INPUT', outcomeKnown: false } },
    { ok: false, message: 'connection reset' },
    { ok: true, output: { status: 'submitted', branch: 'cindy-meka/fix/game-7' } },
    { ok: true, output: { status: 'submitted', pushed: false, mergeRequest: { created: true, url: mekaMr } } },
    { ok: false, code: 'INTERNAL' },
  ])('forbids retry when the executor cannot establish the outcome (%j)', raw => {
    expect(normalizeMekaExecutorOutcome({ kind: 'git' }, raw)).toMatchObject({ status: 'unknown', retryable: false });
  });
});
