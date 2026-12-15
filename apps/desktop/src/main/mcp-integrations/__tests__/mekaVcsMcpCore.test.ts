import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpProviderContext } from '@cindy/maker-core';
import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createMekaVcsMcpProvider, createMekaVcsMcpServer, type MekaVcsSessionPorts } from '../mekaVcsMcpCore.js';

const draft = { jiraKey: 'game-12', summary: 'Repair startup', description: 'Restore the startup check.', reviewers: ['Kai'] };
const person = { id: '1', name: 'Kai', email: 'kai@example.test', swarmUsername: 'kai-p4', assignee: 'kai-jira' };
const context: McpProviderContext = { agentKind: 'claude-code', sessionId: 'task', workingDir: '/work',
  vendorOptions: { mekaMcpProviderIds: ['meka-submit'] } };

async function withClient(test: (input: ReturnType<typeof fixture> & { client: Client }) => Promise<void>, active = context, headless = false) {
  const testFixture = fixture();
  const client = new Client({ name: 'client', version: '1' });
  const server = createMekaVcsMcpServer(active, () => headless ? null : { open: testFixture.open });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    await test({ ...testFixture, client });
  } finally {
    await client.close();
    await server.close();
  }
}

function fixture() {
  const published = { runId: '', targetKey: 'target', repoKey: 'repo', attached: false, pipelineStage: 'published', publishStatus: 'created' as const,
    fileCount: 6, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'] };
  const ports = {
    pickReviewInfo: vi.fn<MekaVcsSessionPorts['pickReviewInfo']>().mockResolvedValue({ cancelled: true }),
    readP4RevertPreference: vi.fn<MekaVcsSessionPorts['readP4RevertPreference']>().mockResolvedValue(true),
    psbReviewUrl: (key: string) => 'https://psb.test/cindy-meka/auto-review?q=' + key,
    p4Exec: vi.fn<MekaVcsSessionPorts['p4Exec']>().mockResolvedValue({ ok: true, exitCode: 0 }),
    p4Review: vi.fn<MekaVcsSessionPorts['p4Review']>().mockResolvedValue({ ...published, reviewId: '42', reviewUrl: 'https://swarm.test/reviews/42',
      changelistId: '43', shelfRevision: 'a'.repeat(64) }),
    resolveGitInstance: vi.fn<MekaVcsSessionPorts['resolveGitInstance']>().mockResolvedValue({ instanceId: 'bound-instance' }),
    listGitInstances: vi.fn<MekaVcsSessionPorts['listGitInstances']>().mockResolvedValue([]),
    gitExec: vi.fn<MekaVcsSessionPorts['gitExec']>().mockResolvedValue({ executed: true, ok: false, exitCode: 1, stdout: 'x'.repeat(16_000), stderr: 'conflict' }),
    gitReview: vi.fn<MekaVcsSessionPorts['gitReview']>().mockResolvedValue({ ...published, mergeRequestIid: '12', mergeRequestUrl: 'https://gitlab.test/mr/12',
      branch: 'cindy-meka/fix/startup', commitSha: 'b'.repeat(40) }),
    jira: vi.fn<MekaVcsSessionPorts['jira']>().mockResolvedValue({ items: [{ key: 'GAME-12', summary: 'Startup issue' }] }),
    reviewers: vi.fn<MekaVcsSessionPorts['reviewers']>().mockResolvedValue({ items: [person] }),
    status: vi.fn<MekaVcsSessionPorts['status']>().mockResolvedValue({ syncStatus: 'pending', items: [] }),
    diagnose: vi.fn<MekaVcsSessionPorts['diagnose']>().mockResolvedValue({ report: {}, markdown: '# Diagnostics' }),
    confirmGitWrite: vi.fn<MekaVcsSessionPorts['confirmGitWrite']>().mockResolvedValue(true),
  };
  return { ports, open: vi.fn(async () => ports) };
}

async function call(client: Client, name: string, arguments_: Record<string, unknown>) {
  const output = await client.callTool({ name, arguments: arguments_ });
  const content = output.content as { text: string }[];
  return JSON.parse(content[0].text);
}

function expectPortablePatterns(value: unknown, path: string): void {
  if (value === null || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path + '.' + key;
    if (key === 'pattern') {
      expect(child, childPath).toBeTypeOf('string');
      expect(child, childPath).not.toMatch(/\\[pP]\{/u);
      expect(() => new RegExp(child as string), childPath).not.toThrow();
    }
    expectPortablePatterns(child, childPath);
  }
}

describe('Meka native VCS server', () => {
  it('exposes six tools and requires the review metadata for publication', () => withClient(async ({ client, open }) => {
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(['meka_p4_exec', 'meka_p4_request_review', 'meka_git_exec', 'meka_git_request_mr', 'meka_review_lookup', 'meka_pick_review_info']);
    expect(tools[1].inputSchema.required).toEqual(['jiraKey', 'summary', 'description', 'reviewers']);
    expect(tools[2].inputSchema.required).toEqual(['action']);
    expect(tools[3].inputSchema.required).toEqual(['jiraKey', 'summary', 'description', 'reviewers']);
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: [] })).resolves.toMatchObject({
      ok: false, error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('reviewers'),
        suggestedActions: expect.arrayContaining([expect.stringContaining('reviewers')]) },
    });
    expect(open).not.toHaveBeenCalled();
  }));

  it('exports six flat, portable object schemas through tools/list', () => withClient(async ({ client }) => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(6);
    for (const { name, inputSchema } of tools) {
      expect(inputSchema.type, name).toBe('object');
      expect(Object.keys(inputSchema.properties ?? {}), name).not.toHaveLength(0);
      if (name === 'meka_pick_review_info') expect(inputSchema.required ?? []).toEqual([]);
      else expect(inputSchema.required?.length, name).toBeGreaterThan(0);
      expect(inputSchema.additionalProperties, name).toBe(false);
      for (const keyword of ['anyOf', 'oneOf', 'allOf', 'not']) {
        expect(inputSchema, name).not.toHaveProperty(keyword);
      }
      expectPortablePatterns(inputSchema, name);
    }
    expect(tools.find(tool => tool.name === 'meka_git_exec')?.inputSchema.required).toEqual(['action']);
    const p4 = tools.find(tool => tool.name === 'meka_p4_request_review')?.inputSchema.properties;
    expect(p4).toHaveProperty('keepLocalEdits');
    expect(p4).not.toHaveProperty('revertAfterShelve');
  }));

  it('guides split submissions and trusts the successful review receipt', () => withClient(async ({ client }) => {
    const { tools } = await client.listTools();
    const descriptions = new Map(tools.map(({ name, description }) => [name, description]));
    const picker = descriptions.get('meka_pick_review_info');
    expect(picker).toContain('call separately for each submission and include its number and scope in summary');
    expect(picker).toContain('Do not prefill the previous Jira or reviewers unless');
    expect(picker).toContain('Wait up to five minutes');
    expect(descriptions.get('meka_p4_exec')).toContain('Omit files for diff or opened');
    expect(descriptions.get('meka_p4_exec')).toContain('Assets/Scripts/...');
    expect(descriptions.get('meka_p4_exec')).toContain('relative to workspacePath or the workspace root');
    for (const tool of ['meka_p4_request_review', 'meka_git_request_mr']) {
      expect(descriptions.get(tool)).toContain('5–20 seconds');
      expect(descriptions.get(tool)).toContain('confirms publication and any applicable local revert outcome');
      expect(descriptions.get(tool)).toContain('Do not run opened, diff, or status to recheck');
    }
    const skill = await readFile(new URL('../../../../resources/meka/skills/通用/platform/meka-submit-flow/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toContain('每一笔都必须独立确认 Jira 单号和评审人');
    expect(skill).toContain('禁止默认复用上一笔的 Jira 或评审人');
    expect(skill).toContain('在 `summary` 写明当前笔次和范围');
    expect(skill).toContain('省略 `files` 即可一次拿到所有 opened 文件和差异');
    expect(skill).toContain('禁止再调用 `opened`、`diff` 或 `status` 复查');
    expect(skill).toContain('禁止用 `cindy-ui` 代码块重绘结果卡片');
  }));

  it('returns both selections by default and only the requested fields for a single step', () => withClient(async ({ client, open, ports }) => {
    const issue = { jiraKey: 'GAME-12', jiraTitle: 'Startup issue' };
    const people = { reviewers: [person.email] };
    const input = { selectedJiraKey: 'game-12', summary: draft.summary, selectedReviewers: ['Kai'], projectKey: 'GAME' };
    ports.pickReviewInfo.mockResolvedValueOnce({ cancelled: false, ...issue, ...people })
      .mockResolvedValueOnce({ cancelled: false, ...people }).mockResolvedValueOnce({ cancelled: false, ...issue });
    await expect(call(client, 'meka_pick_review_info', input)).resolves.toEqual({ ok: true, cancelled: false, ...issue, ...people });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'task' }), expect.any(AbortSignal));
    expect(ports.pickReviewInfo).toHaveBeenCalledExactlyOnceWith({ ...input, selectedJiraKey: 'GAME-12', needJira: true, needReviewers: true });
    await expect(call(client, 'meka_pick_review_info', { needJira: false })).resolves.toEqual({ ok: true, cancelled: false, ...people });
    expect(ports.pickReviewInfo).toHaveBeenLastCalledWith({ needJira: false, needReviewers: true });
    await expect(call(client, 'meka_pick_review_info', { needReviewers: false })).resolves.toEqual({ ok: true, cancelled: false, ...issue });
    expect(ports.pickReviewInfo).toHaveBeenLastCalledWith({ needJira: true, needReviewers: false });
    await expect(call(client, 'meka_pick_review_info', {})).resolves.toEqual({ ok: true, cancelled: true });
    expect(ports.p4Review).not.toHaveBeenCalled();
    expect(ports.gitReview).not.toHaveBeenCalled();
  }));

  it('exposes the confirmed publication and a bounded file preview for both tools', () => withClient(async ({ client, ports }) => {
    ports.jira.mockResolvedValue({ items: [{ key: 'GAME-12', summary: 'Startup', url: 'https://jira.test/browse/GAME-12' }] });
    const common = { summary: draft.summary, jiraKey: 'GAME-12', jiraTitle: 'Startup', jiraUrl: 'https://jira.test/browse/GAME-12',
      psbUrl: 'https://psb.test/cindy-meka/auto-review?q=GAME-12', reviewers: [person.email], reviewerNames: ['Kai'],
      filesCount: 6, files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts'] };
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({
      ...common, kind: 'p4_review', reviewId: '42', changelist: '43',
    });
    await expect(call(client, 'meka_git_request_mr', { ...draft, instanceId: 'remote', submodulePath: 'lib/ui' })).resolves.toMatchObject({
      ...common, kind: 'gitlab_mr', mrIid: '12', repository: 'repo', submodulePath: 'lib/ui',
    });
  }));

  it.each([false, true])('returns an actionable missing-window result (headless=%s)', headless => withClient(async ({ client, ports }) => {
    ports.pickReviewInfo.mockResolvedValue({ cancelled: true, reason: 'NO_DESKTOP_WINDOW' });
    await expect(call(client, 'meka_pick_review_info', {})).resolves.toMatchObject({
      ok: true, cancelled: true, reason: 'NO_DESKTOP_WINDOW', message: expect.stringContaining('Jira'),
    });
  }, context, headless));

  it.each([
    ['meka_pick_review_info', { selectedJiraKey: 'invalid' }, 'selectedJiraKey'],
    ['meka_pick_review_info', { summary: 'Repair\u2028startup' }, 'summary'],
    ['meka_pick_review_info', { needJira: false, needReviewers: false }, 'needJira'],
    ['meka_p4_request_review', { ...draft, summary: 'Repair\u0000 startup' }, 'summary'],
    ['meka_git_request_mr', { ...draft, instanceId: 'id', summary: 'Repair\u2028startup' }, 'summary'],
    ['meka_git_request_mr', { ...draft, instanceId: 'id', summary: 'Repair\u2029startup' }, 'summary'],
    ['meka_git_exec', { instanceId: 'id', action: 'compare', targetBranch: '-branch' }, 'targetBranch'],
    ['meka_git_exec', { instanceId: 'id', action: 'compare', targetBranch: 'branch\u0085name' }, 'targetBranch'],
    ['meka_git_exec', { instanceId: 'id', action: 'diff', baseRef: 'branch\u2028name' }, 'baseRef'],
    ['meka_git_request_mr', { ...draft, instanceId: 'id', targetBranch: 'branch\u0000name' }, 'targetBranch'],
    ['meka_git_exec', { instanceId: 'id', action: 'read', subcommand: 'status', args: ['x\u0000y'] }, 'args.0'],
    ['meka_git_exec', { instanceId: 'id', action: 'write', subcommand: 'stash', args: ['x\u007fy'] }, 'args.0'],
    ['meka_p4_exec', { subcommand: 'diff', files: ['dir/x\u0085y'] }, 'files.0'],
  ] as const)('retains runtime validation of %s field %j (%s)', (tool, input, field) => withClient(async ({ client, open }) => {
    await expect(call(client, tool, input)).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining(field) },
    });
    expect(open).not.toHaveBeenCalled();
  }));

  it.each([
    [{ action: 'read' }, 'subcommand'],
    [{ action: 'write', timeoutMs: 1_000 }, 'subcommand'],
    [{ action: 'read', subcommand: 'status', paths: ['a.ts'] }, 'paths'],
    [{ action: 'write', subcommand: 'commit', targetBranch: 'develop' }, 'targetBranch'],
    [{ action: 'compare', mode: 'stat' }, 'mode'],
    [{ action: 'diff', args: [] }, 'args'],
    [{ action: 'fetch', timeoutMs: 1_000 }, 'timeoutMs'],
    [{ action: 'preview', subcommand: 'status' }, 'subcommand'],
    [{ action: 'status', headRef: 'HEAD' }, 'headRef'],
  ])('rejects action-incompatible Git input %j', (input, field) => withClient(async ({ client, open }) => {
    await expect(call(client, 'meka_git_exec', { instanceId: 'id', ...input })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining(field) },
    });
    expect(open).not.toHaveBeenCalled();
  }));

  it.each([
    { action: 'read', subcommand: 'status', args: ['--short'], timeoutMs: 1_000 },
    { action: 'write', subcommand: 'stash', args: ['list'] },
    { action: 'compare', targetBranch: '功能/启动' },
    { action: 'diff', baseRef: 'develop', headRef: 'HEAD', mode: 'stat', paths: ['src/main.ts'] },
    { action: 'fetch' },
    { action: 'preview' },
    { action: 'status' },
  ])('forwards authorized Git action $action with its original arguments', input => withClient(async ({ client, ports }) => {
    const params = { ...input, instanceId: 'id', submodulePath: 'modules/game' };
    await call(client, 'meka_git_exec', params);
    expect(ports.gitExec).toHaveBeenCalledExactlyOnceWith(params);
  }));

  it('uses the resolved instance for commands, destructive confirmations and review publication', () => withClient(async ({ client, ports }) => {
    const command = { action: 'write', subcommand: 'reset', args: ['--hard'] };
    await call(client, 'meka_git_exec', command);
    const target = { ...command, instanceId: 'bound-instance' };
    expect(ports.confirmGitWrite).toHaveBeenCalledExactlyOnceWith(target);
    expect(ports.gitExec).toHaveBeenCalledExactlyOnceWith(target, true);
    await expect(call(client, 'meka_git_request_mr', draft)).resolves.toMatchObject({ ok: true, mrIid: '12' });
    expect(ports.gitReview).toHaveBeenCalledExactlyOnceWith({ ...draft, instanceId: 'bound-instance' }, expect.any(Object));
  }, { ...context, remoteHostId: 'mcpr:bound-instance' }));

  it('lists named bindings and requires a selection before dispatch or Jira lookup', () => withClient(async ({ client, ports }) => {
    const instances = [{ instanceId: 'one', name: 'Game' }, { instanceId: 'two', name: 'Tools' }];
    ports.resolveGitInstance.mockResolvedValue({ instances });
    ports.listGitInstances.mockResolvedValue(instances);
    const ambiguity = { ok: false, error: { code: 'MCPR_INSTANCE_AMBIGUOUS' }, instances };
    await expect(call(client, 'meka_git_exec', { action: 'preview' })).resolves.toMatchObject(ambiguity);
    await expect(call(client, 'meka_git_request_mr', draft)).resolves.toMatchObject(ambiguity);
    await expect(call(client, 'meka_review_lookup', { mode: 'instances' })).resolves.toEqual({ instances });
    expect(ports.gitExec).not.toHaveBeenCalled();
    expect(ports.gitReview).not.toHaveBeenCalled();
    expect(ports.jira).not.toHaveBeenCalled();
    ports.resolveGitInstance.mockResolvedValue({ instances: [] });
    await expect(call(client, 'meka_git_exec', { action: 'preview' })).resolves.toMatchObject({
      ok: false, error: { code: 'MCPR_INSTANCE_REQUIRED' }, instances: [],
    });
  }));

  it.each(['codex', 'pi'] as const)('reads the live %s bridge context on each call', agentKind => {
    let active: McpProviderContext | undefined;
    const bridge = { agentKind, workingDir: '/bridge', getSessionContext: () => active };
    expect(createMekaVcsMcpProvider(() => null).isEnabled?.(bridge)).toBe(true);
    return withClient(async ({ client, open }) => {
      await expect(call(client, 'meka_p4_exec', { subcommand: 'info' })).resolves.toMatchObject({ error: { code: 'MEKA_VCS_SESSION_REQUIRED' } });
      active = { agentKind, sessionId: 'worker-1', workingDir: '/worker-1' };
      await expect(client.listTools()).resolves.toMatchObject({ tools: [] });
      await expect(call(client, 'meka_p4_exec', { subcommand: 'info' })).resolves.toMatchObject({ error: { code: 'MEKA_VCS_SESSION_REQUIRED' } });
      expect(open).not.toHaveBeenCalled();
      active = { ...active, vendorOptions: { mekaProjectId: 'project' } };
      await expect(call(client, 'meka_p4_exec', { subcommand: 'info' })).resolves.toEqual({ ok: true, exitCode: 0 });
      active = { agentKind, sessionId: 'worker-2', workingDir: '/worker-2', remoteHostId: 'mcpr:id',
        vendorOptions: { mekaProjectId: 'project', mekaMcpProviderIds: ['meka-submit'] } };
      await call(client, 'meka_git_exec', { action: 'preview', instanceId: 'id' });
      expect(open).toHaveBeenLastCalledWith({ sessionId: 'worker-2', workingDir: '/worker-2', remoteHostId: 'mcpr:id', mekaProjectId: 'project' }, expect.any(AbortSignal));
    }, bridge);
  });

  it.each([
    [undefined, false],
    [{}, false],
    [{ mekaProjectId: '  ' }, false],
    [{ source: 'meka' }, true],
    [{ mekaProjectId: 'project' }, true],
    [{ source: 'meka', mekaProjectId: 'project', mekaMcpProviderIds: [] }, false],
    [{ source: 'meka', mekaProjectId: 'project', mekaMcpProviderIds: ['meka-router'] }, false],
    [{ mekaMcpProviderIds: ['meka-submit'] }, true],
  ] as const)('applies session selection for %j', (vendorOptions, enabled) => {
    const provider = createMekaVcsMcpProvider(() => null);
    expect(provider.isEnabled?.({ ...context, vendorOptions })).toBe(enabled);
  });

  it('honors an explicit exclusion in the MCP discovery and invocation paths', () => withClient(async ({ client, open }) => {
    await expect(client.listTools()).resolves.toMatchObject({ tools: [] });
    await expect(call(client, 'meka_p4_exec', { subcommand: 'info' })).resolves.toMatchObject({ error: { code: 'MEKA_VCS_SESSION_REQUIRED' } });
    expect(open).not.toHaveBeenCalled();
  }, { ...context, vendorOptions: { source: 'meka', mekaMcpProviderIds: [] } }));

  it('accepts the MCPRouter Git execution timeout limit and rejects values above it', () => withClient(async ({ client, ports }) => {
    const command = { instanceId: 'id', action: 'read', subcommand: 'status' };
    await expect(call(client, 'meka_git_exec', { ...command, timeoutMs: 60_001 })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('timeoutMs') },
    });
    expect(ports.gitExec).not.toHaveBeenCalled();
    await call(client, 'meka_git_exec', { ...command, timeoutMs: 60_000 });
    expect(ports.gitExec).toHaveBeenCalledExactlyOnceWith({ ...command, timeoutMs: 60_000 });
  }));

  it('accepts implicit and explicit status scopes while rejecting empty write scopes', () => withClient(async ({ client, ports }) => {
    const scopes = [{}, { files: [] }, { files: ['...'] }, { files: ['.'] }, { files: ['./...'] }, { files: ['Assets/...'] }];
    for (const scope of scopes) await call(client, 'meka_p4_exec', { subcommand: 'status', ...scope });
    expect(ports.p4Exec.mock.calls.map(([input]) => input)).toEqual(scopes.map(scope => ({ subcommand: 'status', ...scope })));
    await expect(call(client, 'meka_p4_exec', { subcommand: 'reconcile', files: [] })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('files') },
    });
    await expect(call(client, 'meka_p4_exec', { subcommand: 'revert', files: ['.'] })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('files.0') },
    });
    expect(ports.p4Exec).toHaveBeenCalledTimes(scopes.length);
  }));

  it('accepts a case-insensitive default changelist for supported P4 commands', () => withClient(async ({ client, ports }) => {
    for (const subcommand of ['reopen', 'add', 'edit', 'delete', 'reconcile']) {
      const input = { subcommand, files: ['game.ts'], changelist: 'DeFaUlT' };
      await expect(call(client, 'meka_p4_exec', input)).resolves.toMatchObject({ ok: true });
      expect(ports.p4Exec).toHaveBeenLastCalledWith({ ...input, changelist: 'default' });
    }
    await expect(call(client, 'meka_p4_exec', { subcommand: 'shelve', files: ['game.ts'], changelist: 'default' }))
      .resolves.toMatchObject({ error: { code: 'MEKA_VCS_INVALID_INPUT' } });
    expect(ports.p4Exec).toHaveBeenCalledTimes(5);
  }));

  it('forwards only valid authorized source changelists for a split review', () => withClient(async ({ client, ports }) => {
    const input = { ...draft, files: ['game.ts'], allowReopenFromChangelists: ['6646816'] };
    await expect(call(client, 'meka_p4_request_review', input)).resolves.toMatchObject({ ok: true });
    expect(ports.p4Review).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(input), expect.anything());
    for (const allowReopenFromChangelists of [['default'], Array(21).fill('1')]) {
      await expect(call(client, 'meka_p4_request_review', { ...input, allowReopenFromChangelists }))
        .resolves.toMatchObject({ error: { code: 'MEKA_VCS_INVALID_INPUT' } });
    }
    expect(ports.p4Review).toHaveBeenCalledOnce();
  }));

  it('accepts default changelists for new reviews and preserves explicitly numbered changelists', () => withClient(async ({ client, ports }) => {
    for (const changelist of ['default', 'DeFaUlT', '42']) {
      await expect(call(client, 'meka_p4_request_review', { ...draft, files: ['game.ts'], changelist }))
        .resolves.toMatchObject({ ok: true, changelist: '43' });
    }
    expect(ports.p4Review.mock.calls.map(([input]) => input.changelist)).toEqual([undefined, undefined, '42']);
    await expect(call(client, 'meka_p4_request_review', { ...draft, changelist: 'unknown' })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('changelist') },
    });
    expect(ports.p4Review).toHaveBeenCalledTimes(3);
  }));

  it.each(['saga30', 'saga-30', 'SAGA-30', 'SAGA_30', 'SAGA 30', '30', '#30', '技能编辑器'])(
    'verifies Jira reference %s with PSB for lookup and review', jiraKey => withClient(async ({ client, ports }) => {
      const issue = { key: 'SAGA-30', summary: '修复技能编辑器', url: 'https://jira.test/browse/SAGA-30' };
      ports.jira.mockResolvedValue({ items: [issue] });
      const query = jiraKey === '技能编辑器' ? jiraKey : jiraKey.endsWith('30') && jiraKey.length <= 3 ? '30' : 'SAGA-30';
      await expect(call(client, 'meka_review_lookup', { mode: 'jira', query: jiraKey })).resolves.toEqual({ items: [issue] });
      expect(ports.jira).toHaveBeenCalledWith({ query, projectKey: query === issue.key ? 'SAGA' : undefined });
      await expect(call(client, 'meka_p4_request_review', { ...draft, jiraKey })).resolves.toMatchObject({
        jiraKey: issue.key, jiraTitle: issue.summary, jiraUrl: issue.url,
      });
    }));

  it('retries compact text and rejects ambiguous numeric references and unsafe input', () => withClient(async ({ client, ports }) => {
    ports.jira.mockResolvedValueOnce({ items: [] });
    await call(client, 'meka_review_lookup', { mode: 'jira', query: 'model3' });
    expect(ports.jira).toHaveBeenLastCalledWith({ query: 'model3', projectKey: undefined });
    ports.jira.mockResolvedValue({ items: [{ key: 'SAGA-30', summary: 'A' }, { key: 'DEMO-30', summary: 'B' }] });
    await expect(call(client, 'meka_git_request_mr', { ...draft, jiraKey: '#30' })).resolves.toMatchObject({
      error: { code: 'JIRA_ISSUE_AMBIGUOUS', suggestedActions: expect.arrayContaining(['SAGA-30 A', 'DEMO-30 B']) },
    });
    await expect(call(client, 'meka_git_request_mr', { ...draft, jiraKey: 'SAGA-30\n' })).resolves.toMatchObject({ error: { code: 'MEKA_VCS_INVALID_INPUT' } });
    expect(ports.gitReview).not.toHaveBeenCalled();
  }));

  const zhou = { id: 'zhou', name: '周文康', email: 'zhouwenkang@xd.com', assignee: 'zhou', swarmUsername: 'zhou.pin', gitlabUsername: 'zhou-git' };
  it.each(['wenkang', '文康', '周文康', 'zhouwenkang', 'zhouwenkang@xd.com', 'zhou wenkang'])(
    'resolves one reviewer for %s', query => withClient(async ({ client, ports }) => {
      ports.reviewers.mockResolvedValue({ items: [person, zhou] });
      await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query })).resolves.toEqual({ items: [zhou] });
      await expect(call(client, 'meka_git_request_mr', { ...draft, reviewers: [query] })).resolves.toMatchObject({ reviewers: [zhou.email] });
    }));

  it('ranks exact reviewers first and rejects ambiguous partial matches', () => withClient(async ({ client, ports }) => {
    const other = { id: 'li', name: '李文康', email: 'wenkang@xd.com' };
    ports.reviewers.mockResolvedValue({ items: [zhou, other] });
    await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query: 'wenkang' })).resolves.toEqual({ items: [other, zhou] });
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: ['文康'] })).resolves.toMatchObject({
      error: { code: 'REVIEWER_AMBIGUOUS', suggestedActions: expect.arrayContaining(['周文康 <zhouwenkang@xd.com>', '李文康 <wenkang@xd.com>']) },
    });
    expect(ports.p4Review).not.toHaveBeenCalled();
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: ['wenkang'] })).resolves.toMatchObject({ reviewers: [other.email] });
  }));

  it('requires an exact Jira match and disambiguates reviewers before publishing', () => withClient(async ({ client, ports }) => {
    ports.jira.mockResolvedValueOnce({ items: [{ key: 'GAME-122', summary: 'Similar issue' }] });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({ error: { code: 'JIRA_ISSUE_NOT_FOUND' } });
    ports.reviewers.mockResolvedValueOnce({ items: [person, { ...person, id: '2', email: 'other@example.test' }] });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({
      error: { code: 'REVIEWER_AMBIGUOUS', suggestedActions: expect.arrayContaining(['Kai <other@example.test>']) },
    });
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: ['Unknown'] })).resolves.toMatchObject({ error: { code: 'REVIEWER_NOT_FOUND' } });
    expect(ports.p4Review).not.toHaveBeenCalled();
    await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query: 'kai-jira' })).resolves.toMatchObject({ items: [person] });
    await expect(call(client, 'meka_p4_request_review', { ...draft, files: ['source.cpp'], reviewers: ['kai-jira'] })).resolves.toMatchObject({
      ok: true, reviewId: '42', changelist: '43', jiraKey: 'GAME-12', jiraTitle: 'Startup issue', reviewers: [person.email],
    });
    await expect(call(client, 'meka_git_request_mr', { ...draft, instanceId: 'id' })).resolves.toMatchObject({
      ok: true, mrIid: '12', mrUrl: 'https://gitlab.test/mr/12', jiraTitle: 'Startup issue', reviewers: [person.email],
    });
  }));

  it('defaults P4 review to revert and distinguishes a skipped revert from a completed revert', () => withClient(async ({ client, ports }) => {
    const receipt = { runId: '', targetKey: 'target', repoKey: 'repo', attached: false, pipelineStage: 'published', publishStatus: 'created' as const,
      reviewId: '42', shelfRevision: 'a'.repeat(64) };
    ports.p4Review.mockResolvedValueOnce({ ...receipt, localRevert: { status: 'reverted', revertedCount: 1 } });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({ ok: true, reverted: true, reviewId: '42' });
    expect(ports.p4Review).toHaveBeenLastCalledWith(expect.objectContaining({ revertAfterShelve: true }), expect.anything());
    ports.p4Review.mockResolvedValueOnce({ ...receipt, localRevert: { status: 'skipped', revertedCount: 0, skippedFiles: ['source.cpp'] } });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({
      ok: true, reverted: false, reviewId: '42', localRevert: { status: 'skipped', skippedFiles: ['source.cpp'] },
    });
    await expect(call(client, 'meka_p4_request_review', { ...draft, keepLocalEdits: true })).resolves.toMatchObject({ ok: true, reverted: false });
    expect(ports.p4Review).toHaveBeenLastCalledWith(expect.objectContaining({ revertAfterShelve: false }), expect.anything());
    await call(client, 'meka_p4_request_review', { ...draft, keepLocalEdits: false });
    expect(ports.p4Review).toHaveBeenLastCalledWith(expect.objectContaining({ revertAfterShelve: true }), expect.anything());
    expect(ports.readP4RevertPreference).toHaveBeenCalledTimes(2);
    ports.readP4RevertPreference.mockResolvedValue(false);
    await call(client, 'meka_p4_request_review', draft);
    expect(ports.p4Review).toHaveBeenLastCalledWith(expect.objectContaining({ revertAfterShelve: false }), expect.anything());
  }));

  it('blocks submission and direct pushes, confirms destructive Git writes, and preserves command output', () => withClient(async ({ client, ports }) => {
    await expect(call(client, 'meka_p4_exec', { subcommand: 'submit' })).resolves.toMatchObject({ error: { code: 'MEKA_VCS_INVALID_INPUT' } });
    await expect(call(client, 'meka_git_exec', { instanceId: 'id', action: 'write', subcommand: 'push' })).resolves.toMatchObject({ error: { code: 'GIT_COMMAND_FORBIDDEN' } });
    const reset = { instanceId: 'id', action: 'write', subcommand: 'reset', args: ['--hard'] };
    ports.confirmGitWrite.mockResolvedValueOnce(false);
    await expect(call(client, 'meka_git_exec', reset)).resolves.toMatchObject({ error: { code: 'GIT_WRITE_CANCELLED' } });
    expect(ports.gitExec).not.toHaveBeenCalled();
    await expect(call(client, 'meka_git_exec', reset)).resolves.toEqual({ executed: true, ok: false, exitCode: 1, stdout: 'x'.repeat(16_000), stderr: 'conflict' });
    expect(ports.gitExec).toHaveBeenCalledExactlyOnceWith(reset, true);
  }));

  it('passes status pagination through the flat input schema and bounds page size', () => withClient(async ({ client, ports }) => {
    const input = { mode: 'status', jiraKey: 'GAME-12', includeHistory: true, limit: 50, offset: 20 };
    await call(client, 'meka_review_lookup', input);
    expect(ports.status).toHaveBeenCalledExactlyOnceWith(input);
    await expect(call(client, 'meka_review_lookup', { ...input, limit: 51 })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('limit') },
    });
    await expect(call(client, 'meka_review_lookup', { ...input, offset: -1 })).resolves.toMatchObject({
      error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('offset') },
    });
    expect(ports.status).toHaveBeenCalledOnce();
  }));

  it('projects each read-only lookup result', () => withClient(async ({ client }) => {
    await expect(call(client, 'meka_review_lookup', { mode: 'jira', jiraKey: 'GAME-12' })).resolves.toMatchObject({ items: [{ summary: 'Startup issue' }] });
    await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query: 'kai-p4' })).resolves.toEqual({ items: [person] });
    await expect(call(client, 'meka_review_lookup', { mode: 'status', jiraKey: 'GAME-12' })).resolves.toEqual({ syncStatus: 'pending', items: [] });
    await expect(call(client, 'meka_review_lookup', { mode: 'diagnose' })).resolves.toEqual({ report: {}, markdown: '# Diagnostics' });
  }));

  it('limits Jira and matching reviewers while reserving offsets for status lists', () => withClient(async ({ client, ports }) => {
    const issues = [{ key: 'GAME-12', summary: 'First issue' }, { key: 'GAME-13', summary: 'Second issue' }];
    ports.jira.mockResolvedValue({ items: issues });
    ports.reviewers.mockResolvedValue({ items: [{ ...person, name: 'Other reviewer', assignee: 'other' }, person, person] });
    await expect(call(client, 'meka_review_lookup', { mode: 'jira', query: 'issue', limit: 1 })).resolves.toEqual({ items: issues.slice(0, 1) });
    await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query: 'kai-jira', limit: 1 })).resolves.toEqual({ items: [person] });
    for (const input of [{ mode: 'jira', limit: 51 }, { mode: 'reviewers', offset: 2 }, { mode: 'diagnose', limit: 5 }]) {
      await expect(call(client, 'meka_review_lookup', input)).resolves.toMatchObject({ error: { code: 'MEKA_VCS_INVALID_INPUT' } });
    }
  }));
});
