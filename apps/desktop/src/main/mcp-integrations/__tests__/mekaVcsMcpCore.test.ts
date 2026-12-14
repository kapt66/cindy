import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpProviderContext } from '@cindy/maker-core';
import { describe, expect, it, vi } from 'vitest';
import { createMekaVcsMcpProvider, createMekaVcsMcpServer, type MekaVcsSessionPorts } from '../mekaVcsMcpCore.js';

const draft = { jiraKey: 'game-12', summary: 'Repair startup', description: 'Restore the startup check.', reviewers: ['Kai'] };
const person = { id: '1', name: 'Kai', email: 'kai@example.test', swarmUsername: 'kai-p4' };
const context: McpProviderContext = { agentKind: 'claude-code', sessionId: 'task', workingDir: '/work',
  vendorOptions: { mekaMcpProviderIds: ['meka-submit'] } };

async function withClient(test: (input: ReturnType<typeof fixture> & { client: Client }) => Promise<void>, active = context) {
  const testFixture = fixture();
  const client = new Client({ name: 'client', version: '1' });
  const server = createMekaVcsMcpServer(active, () => ({ open: testFixture.open }));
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
  const published = { runId: '', targetKey: 'target', repoKey: 'repo', attached: false, pipelineStage: 'published', publishStatus: 'created' as const };
  const ports = {
    p4Exec: vi.fn<MekaVcsSessionPorts['p4Exec']>().mockResolvedValue({ ok: true, exitCode: 0 }),
    p4Review: vi.fn<MekaVcsSessionPorts['p4Review']>().mockResolvedValue({ ...published, reviewId: '42', reviewUrl: 'https://swarm.test/reviews/42',
      changelistId: '43', shelfRevision: 'a'.repeat(64) }),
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

describe('Meka native VCS server', () => {
  it('exposes exactly five tools and requires the review metadata in the wire schemas', () => withClient(async ({ client, open }) => {
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(['meka_p4_exec', 'meka_p4_request_review', 'meka_git_exec', 'meka_git_request_mr', 'meka_review_lookup']);
    expect(tools[1].inputSchema.required).toEqual(['jiraKey', 'summary', 'description', 'reviewers']);
    expect(tools[3].inputSchema.required).toEqual(['jiraKey', 'summary', 'description', 'reviewers', 'instanceId']);
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: [] })).resolves.toMatchObject({
      ok: false, error: { code: 'MEKA_VCS_INVALID_INPUT', summary: expect.stringContaining('reviewers') },
    });
    expect(open).not.toHaveBeenCalled();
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

  it('requires an exact Jira match and disambiguates reviewers before publishing', () => withClient(async ({ client, ports }) => {
    ports.jira.mockResolvedValueOnce({ items: [{ key: 'GAME-122', summary: 'Similar issue' }] });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({ error: { code: 'JIRA_ISSUE_NOT_FOUND' } });
    ports.reviewers.mockResolvedValueOnce({ items: [person, { ...person, id: '2', email: 'other@example.test' }] });
    await expect(call(client, 'meka_p4_request_review', draft)).resolves.toMatchObject({
      error: { code: 'REVIEWER_AMBIGUOUS', suggestedActions: expect.arrayContaining(['Kai <other@example.test>']) },
    });
    await expect(call(client, 'meka_p4_request_review', { ...draft, reviewers: ['Unknown'] })).resolves.toMatchObject({ error: { code: 'REVIEWER_NOT_FOUND' } });
    expect(ports.p4Review).not.toHaveBeenCalled();
    await expect(call(client, 'meka_p4_request_review', { ...draft, files: ['source.cpp'] })).resolves.toMatchObject({
      ok: true, reviewId: '42', changelist: '43', jiraKey: 'GAME-12', jiraTitle: 'Startup issue', reviewers: [person.email],
    });
    await expect(call(client, 'meka_git_request_mr', { ...draft, instanceId: 'id' })).resolves.toMatchObject({
      ok: true, mrIid: '12', mrUrl: 'https://gitlab.test/mr/12', jiraTitle: 'Startup issue', reviewers: [person.email],
    });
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

  it('projects each read-only lookup result', () => withClient(async ({ client }) => {
    await expect(call(client, 'meka_review_lookup', { mode: 'jira', jiraKey: 'GAME-12' })).resolves.toMatchObject({ items: [{ summary: 'Startup issue' }] });
    await expect(call(client, 'meka_review_lookup', { mode: 'reviewers', query: 'kai-p4' })).resolves.toEqual({ items: [person] });
    await expect(call(client, 'meka_review_lookup', { mode: 'status', jiraKey: 'GAME-12' })).resolves.toEqual({ syncStatus: 'pending', items: [] });
    await expect(call(client, 'meka_review_lookup', { mode: 'diagnose' })).resolves.toEqual({ report: {}, markdown: '# Diagnostics' });
  }));
});
