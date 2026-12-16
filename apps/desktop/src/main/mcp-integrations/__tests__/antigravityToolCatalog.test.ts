import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import { createXdtHelperMcpServer } from '@cindy/mcps';
import { ANTIGRAVITY_TOTAL_DECLARATION_BYTES, antigravityServerBudget, projectAntigravityCatalog } from '../antigravityToolCatalog.js';
import { createMekaVcsMcpServer } from '../mekaVcsMcpCore.js';

it('declares all six native Meka tools within a shared catalog budget', async () => {
  const server = createMekaVcsMcpServer({ agentKind: 'codex', workingDir: '/work', sessionId: 'task',
    vendorOptions: { mekaMcpProviderIds: ['meka-submit'] } }, () => null);
  const client = new Client({ name: 'antigravity-catalog-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const servers = ['cindy', 'cindy_helper', 'cindy_orca', 'cindy_memory', 'meka_submit', 'cindy_im', 'cindy_scheduler'];
    const budget = antigravityServerBudget('meka_submit', servers);
    const projection = projectAntigravityCatalog('meka_submit', tools, budget);
    expect(tools).toHaveLength(6);
    expect(projection.hidden).toEqual([]);
    expect(projection.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(tools.map(tool => tool.name)));
    const publish = projection.tools.find(tool => tool.name === 'meka_git_request_mr');
    expect(publish?.description).toContain('confirmationToken');
    expect(publish?.inputSchema.properties).toHaveProperty('confirmationToken');
    expect(projection.tools.find(tool => tool.name === 'meka_pick_review_info')?.inputSchema.required).toContain('vcsKind');
    expect(servers.reduce((total, name) => total + antigravityServerBudget(name, servers), 0)).toBeLessThanOrEqual(ANTIGRAVITY_TOTAL_DECLARATION_BYTES);
  } finally {
    await client.close();
    await server.close();
  }
});

async function helperTools(): Promise<Tool[]> {
  const server = createXdtHelperMcpServer({
    askUserQuestionAsync: () => ({ request_id: 'question-1', questions: [], pending_count: 0 }),
    manageUserQuestions: () => ({ questions: [] }),
  }, {
    agentKind: 'pi', workingDir: '',
    getSessionContext: () => ({
      agentKind: 'pi', workingDir: '/repo', sessionId: 'task-1', sessionInstanceId: 'instance-1',
      mcpCallerKind: 'root', mcpCallerAttested: true,
    }),
  });
  const client = new Client({ name: 'antigravity-catalog-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const tools = (await client.listTools()).tools as Tool[];
  await client.close();
  await server.close();
  return tools;
}

describe('Antigravity catalog projection', () => {
  const crowdedServers = ['cindy', 'cindy_orca', 'cindy_helper', 'orca_worker_bridge',
    ...Array.from({ length: 18 }, (_, index) => `extra_${index}`)];

  it('always declares the async question entry, with the rest reachable through run_tool', async () => {
    const tools = await helperTools();
    const budget = antigravityServerBudget('cindy_helper', crowdedServers);
    expect(budget).toBeLessThan(1000);

    const projection = projectAntigravityCatalog('cindy_helper', tools, budget);
    const declared = projection.tools.map(tool => tool.name);
    expect(declared).toContain('ask_user_question_async');
    expect(projection.hidden).not.toContain('ask_user_question_async');
    expect(declared).toEqual(expect.arrayContaining(['list_tools', 'describe_tool', 'run_tool']));
    const own = declared.filter(name => name !== 'describe_tool' && name !== 'run_tool');
    expect([...own, ...projection.hidden].sort()).toEqual(tools.map(tool => tool.name).sort());
    expect(projection.hidden).toContain('manage_user_questions');
  });

  it('declares every helper entry when the share is large enough', async () => {
    const tools = await helperTools();
    const projection = projectAntigravityCatalog('cindy_helper', tools, 4096);
    expect(projection.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
      'list_tools', 'call_tool', 'ask_user_question_async', 'manage_user_questions',
    ]));
  });
});
