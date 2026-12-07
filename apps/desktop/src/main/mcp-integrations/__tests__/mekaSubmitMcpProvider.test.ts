import { readFileSync } from 'node:fs';
import type { McpProvider, McpProviderContext } from '@cindy/maker-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MekaHostSubmitRunView } from '../../../shared/mekaHostSubmit.js';
import { clearCurrentDbClient, getCurrentDbClientSnapshot, setCurrentDbClient } from '../../localDb/client/current.js';
import { createDrizzleProxy } from '../../localDb/client/drizzleProxy.js';
import { createMekaSubmitEngine, type MekaSubmitPayload } from '../../meka-submit/mekaSubmitEngine.js';
import { createMekaSubmitStore } from '../../meka-submit/mekaSubmitStore.js';
import { registerMekaRuntimeMcpArrays, resetMekaRuntimeMcpRegistryForTests, setMekaRuntimeSubmitService } from '../meka-runtime-mcp.js';

// Test value (unit/db). Use the registered MCP SDK server and the real worker
// Drizzle proxy over in-memory SQLite. The engine suite cannot catch incorrect
// discovery without a project, an owner switch during a proxy lookup, or a
// compacted target without selectedPaths failing to project its Review receipt.
// Minimum inputs: one PSB row, one rejected or delayed lookup, one 0174 run.
const service = vi.hoisted(() => ({
  openRun: vi.fn(), getSessionSnapshot: vi.fn(), applyAgentAssist: vi.fn(),
}));
const mekaOwner = vi.hoisted(() => ({ dataOwnerId: 'meka-owner', ownerGeneration: 1 }));
const getMekaHostSubmitService = vi.hoisted(() => vi.fn(() => service));
vi.mock('../../appSessionState.js', () => ({
  getActiveDataOwnerPushStamp: () => ({ ...mekaOwner }), isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../meka-settings/ipc.js', () => ({ getMekaRouterService: vi.fn() }));

const mekaContext: McpProviderContext = {
  agentKind: 'claude-code', sessionId: 'meka-task', workingDir: '/private/workspace',
  vendorOptions: { mekaProjectId: 'example' },
};
const psbContext = {
  agentKind: 'pi' as const, sessionId: 'psb-task', workingDir: '', remoteHostId: 'psb:remote-workspace',
};
const ordinaryContext = { ...mekaContext, sessionId: 'ordinary-task', vendorOptions: {} };

function mekaRun(overrides: Partial<MekaHostSubmitRunView> = {}): MekaHostSubmitRunView {
  return {
    runId: 'run-1', sessionId: 'meka-task', revision: 1, status: 'collecting', drilldown: 'none',
    ticket: null, ticketCandidates: [], targets: [], reviewers: [], reviewerCandidates: [],
    gitType: null, gitAllowedTypes: [], brief: '', summary: '', analysis: null, missingItems: [],
    canConfirm: false, executionLogs: [], failure: null, receipt: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  };
}

let provider: McpProvider;
let mekaDb: Database.Database;
const mekaSend = vi.fn<(operation: string) => Promise<void>>();
const clients: Client[] = [];

function installMekaProxy() {
  const drizzle = createDrizzleProxy({
    async send<T>(operation: string, args: unknown): Promise<T> {
      await mekaSend(operation);
      const { sql, params } = args as { sql: string; params: unknown[] };
      const statement = mekaDb.prepare(sql);
      switch (operation) {
        case 'rawGet': return statement.raw().get(...params) as T;
        case 'rawAll': return statement.raw().all(...params) as T;
        case 'run': return statement.run(...params) as T;
        default: throw new Error('Unexpected SQLite operation: ' + operation);
      }
    },
  });
  setCurrentDbClient({
    drizzle, query: vi.fn(), queryOne: vi.fn(), exec: vi.fn(), tx: vi.fn(), dispose: vi.fn(), vecAvailable: false,
  }, mekaOwner.dataOwnerId);
}

async function mekaClient(context: McpProviderContext) {
  const config = provider.toClaudeSdkConfig?.(context) as { instance: McpServer };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'meka-submit-test', version: '1.0.0' });
  clients.push(client);
  await config.instance.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

beforeEach(() => {
  vi.resetAllMocks();
  mekaOwner.ownerGeneration = 1;
  mekaOwner.dataOwnerId = 'meka-owner';
  mekaDb = new Database(':memory:');
  mekaDb.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, remote_host_id TEXT);
    INSERT INTO sessions VALUES ('psb-task', 'psb:remote-workspace'), ('ordinary-task', NULL), ('meka-task', NULL);
  `);
  installMekaProxy();
  getMekaHostSubmitService.mockReturnValue(service);
  resetMekaRuntimeMcpRegistryForTests();
  setMekaRuntimeSubmitService(getMekaHostSubmitService);
  const providers: McpProvider[] = [];
  registerMekaRuntimeMcpArrays(providers);
  provider = providers.find(candidate => candidate.name === 'meka_submit')!;
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(clients.splice(0).map(client => client.close()));
  clearCurrentDbClient();
  mekaDb.close();
});

describe('native Meka Submit MCP', () => {
  it('mounts tools for a pure PSB Claude task and skips ordinary Claude tasks', async () => {
    const claudePsb = { ...psbContext, agentKind: 'claude-code' as const, vendorOptions: {} };
    const mount = (context: McpProviderContext) =>
      provider.isEnabled?.(context) ? mekaClient(context) : undefined;
    expect(mount(ordinaryContext)).toBeUndefined();
    const client = await mount(claudePsb);
    expect(mekaSend).not.toHaveBeenCalled();
    expect((await client?.listTools())?.tools.map(tool => tool.name)).toEqual([
      'meka_submit_open', 'meka_submit_status', 'meka_submit_update',
    ]);
    expect(mekaSend).not.toHaveBeenCalled();
    expect(getMekaHostSubmitService).not.toHaveBeenCalled();
    service.getSessionSnapshot.mockResolvedValue({ ok: true, run: null });
    expect((await client?.callTool({ name: 'meka_submit_status' }))?.structuredContent).toMatchObject({ ok: true, run: null });
    expect(mekaSend).toHaveBeenCalledExactlyOnceWith('rawGet');
    expect(service.getSessionSnapshot).toHaveBeenCalledExactlyOnceWith('psb-task', undefined);
  });

  it('fails closed on rejected lookups and ignores a late PSB lookup after the owner switches', async () => {
    const claudePsb = { ...psbContext, agentKind: 'claude-code' as const };
    const client = await mekaClient(claudePsb);
    const legacy = await mekaClient({ ...claudePsb, remoteHostId: undefined });
    mekaSend.mockRejectedValueOnce(new Error('Worker closed'));
    expect(provider.isEnabled?.(claudePsb)).toBe(true);
    expect(mekaSend).not.toHaveBeenCalled();
    expect((await legacy.listTools()).tools).toEqual([]);
    mekaSend.mockRejectedValueOnce(new Error('Worker closed'));
    expect(await client.callTool({ name: 'meka_submit_status' })).toMatchObject({
      isError: true, structuredContent: { code: 'session_unavailable' },
    });

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    mekaSend.mockImplementationOnce(async () => { entered.resolve(); await release.promise; });
    const pending = client.callTool({ name: 'meka_submit_status' });
    await entered.promise;
    mekaOwner.dataOwnerId = 'meka-other';
    mekaOwner.ownerGeneration += 1;
    installMekaProxy();
    release.resolve();
    expect(await pending).toMatchObject({ isError: true, structuredContent: { code: 'session_unavailable' } });
    expect((await client.listTools()).tools).toEqual([]);
    expect(getMekaHostSubmitService).not.toHaveBeenCalled();
  });

  it('returns the preserved Review from a compacted 0174 run after recovery', async () => {
    mekaDb.exec(readFileSync(new URL('../../../../drizzle/0174_meka_submit_runs.sql', import.meta.url), 'utf8'));
    const artifact = { reviewId: 17, artifactUrl: 'https://p4.test/reviews/17' };
    const payload = {
      ...mekaRun({ status: 'executing' }),
      targets: [{
        targetKey: 'p4:17', kind: 'p4', label: 'P4 17', status: 'completed', artifact,
        selectedPaths: ['game.cpp'],
        files: Array.from({ length: 3000 }, (_, index) => ({ path: 'x'.repeat(1400) + index, action: 'edit' })),
      }],
      receipt: {
        status: 'partial', jiraKey: 'MKA-17',
        targets: [{ targetKey: 'p4:17', status: 'completed', ...artifact }],
      },
    };
    mekaDb.prepare(`
      INSERT INTO meka_submit_runs (id, session_id, status, payload_json, created_at, updated_at)
      VALUES (?, ?, 'executing', ?, 1, 1)
    `).run(payload.runId, payload.sessionId, JSON.stringify(payload));
    const snapshot = getCurrentDbClientSnapshot()!;
    const store = createMekaSubmitStore<MekaSubmitPayload>({ db: snapshot.client.drizzle });
    const engine = createMekaSubmitEngine({
      context: () => ({
        store, dbIdentity: snapshot.client, hasSession: async id => id === payload.sessionId,
        isCurrent: () => getCurrentDbClientSnapshot() === snapshot, retainExecutionDb: () => () => {},
      }),
      workspace: {
        resolveSessionWorkspace: vi.fn(), readP4Status: vi.fn(), readGitSubmitFacts: vi.fn(),
        executeP4Submit: vi.fn(), executeGitSubmit: vi.fn(),
      },
      psb: {
        captureScope: vi.fn(), getCapabilities: vi.fn(), listProgramReviewers: vi.fn(), getSubmission: vi.fn(),
        searchJiraIssues: vi.fn(), ensureSubmission: vi.fn(), registerArtifact: vi.fn(), refreshSubmission: vi.fn(),
      },
      executeMekaP4: vi.fn(), executeMekaGit: vi.fn(),
    });
    expect(await engine.recoverInterruptedExecutions()).toMatchObject({ recoveredCount: 1 });
    expect((await store.getById(payload.runId))?.payload.targets[0]).not.toHaveProperty('selectedPaths');
    service.getSessionSnapshot.mockImplementation(engine.getSessionSnapshot);
    const client = await mekaClient(mekaContext);
    expect(await client.callTool({ name: 'meka_submit_status' })).toMatchObject({
      structuredContent: {
        ok: true, status: 'outcome_unknown',
        targets: [{ status: 'completed', selectedCount: 0, artifact: { reviewId: 17, url: artifact.artifactUrl } }],
        receipt: { status: 'partial', targets: [{ reviewId: 17 }] },
      },
    });
  });

  it('limits discovery and calls to the current Meka or PSB session', async () => {
    let active: McpProviderContext | undefined;
    const bridge: McpProviderContext = {
      agentKind: 'pi', workingDir: '', getSessionContext: () => active,
    };
    expect(provider.isEnabled?.(mekaContext)).toBe(true);
    expect(provider.isEnabled?.(psbContext)).toBe(true);
    expect(provider.isEnabled?.({ ...psbContext, remoteHostId: 'psb:' } as McpProviderContext)).toBe(false);
    expect(provider.isEnabled?.(ordinaryContext)).toBe(false);
    expect(provider.isEnabled?.(bridge)).toBe(true);
    expect(provider.isEnabled?.({ ...bridge, agentKind: 'codex' })).toBe(true);

    const client = await mekaClient(bridge);
    for (const context of [undefined, ordinaryContext, { ...mekaContext, sessionId: 'invalid/id' }]) {
      active = context;
      expect((await client.listTools()).tools).toEqual([]);
      expect(await client.callTool({ name: 'meka_submit_open' })).toMatchObject({
        isError: true, structuredContent: { ok: false, code: 'session_unavailable' },
      });
    }
    expect(getMekaHostSubmitService).not.toHaveBeenCalled();

    active = psbContext;
    service.getSessionSnapshot.mockResolvedValue({ ok: true, run: null });
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual([
      'meka_submit_open', 'meka_submit_status', 'meka_submit_update',
    ]);
    expect((await client.callTool({ name: 'meka_submit_status' })).structuredContent).toEqual({
      ok: true, run: null, nextStep: 'no_run',
    });
    expect(service.getSessionSnapshot).toHaveBeenCalledExactlyOnceWith('psb-task', undefined);
  });

  it('opens a collecting run with semantic hints and rejects changes or forged caller fields', async () => {
    const client = await mekaClient(mekaContext);
    const open = (await client.listTools()).tools.find(tool => tool.name === 'meka_submit_open');
    expect(open?.inputSchema).toMatchObject({
      additionalProperties: false, properties: { touchedFiles: { type: 'array' }, ticketHint: { type: 'string' } },
    });
    expect(open?.inputSchema.properties).not.toHaveProperty('changes');
    for (const args of [{ changes: {} }, { sessionId: 'other' }, { confirm: true }, { analysis: { execute: true } }]) {
      expect(await client.callTool({ name: 'meka_submit_open', arguments: args })).toMatchObject({
        isError: true, structuredContent: { code: 'invalid_input' },
      });
    }
    expect(getMekaHostSubmitService).not.toHaveBeenCalled();
    service.openRun.mockResolvedValue({ ok: true, run: mekaRun() });
    const hints = { touchedFiles: ['Source/example.cpp'], ticketHint: 'MKA-17', summary: 'Fix the example' };
    expect(await client.callTool({ name: 'meka_submit_open', arguments: hints })).toMatchObject({
      structuredContent: { ok: true, runId: 'run-1', revision: 1, status: 'collecting', nextStep: 'return_to_user' },
    });
    expect(service.openRun).toHaveBeenCalledExactlyOnceWith('meka-task', hints);
  });

  it('projects a read-only receipt without paths, raw errors, reviewer addresses, or URL tokens', async () => {
    const client = await mekaClient(mekaContext);
    service.getSessionSnapshot.mockResolvedValue({ ok: true, run: mekaRun({
      status: 'completed',
      targets: [{
        targetKey: 'git:workspace:.', kind: 'git', label: 'Workspace', destination: 'project',
        rootPath: '/private/workspace', selectedPaths: ['secret.txt'], files: [], skipped: false, status: 'completed',
      }],
      receipt: {
        status: 'completed', summary: 'private summary', jiraKey: 'MKA-17', jiraLabel: 'Issue',
        reviewers: [{ email: 'reviewer@example.test', name: 'Reviewer', label: 'Reviewer', source: 'psb' }],
        targets: [{
          targetKey: 'git:workspace:.', label: 'Workspace', status: 'completed',
          mergeRequestUrl: 'https://git.example.test/project/-/merge_requests/17?token=secret',
        }],
      },
    }) });
    const result = await client.callTool({ name: 'meka_submit_status', arguments: { runId: 'run-1' } });
    expect(result.structuredContent).toMatchObject({
      status: 'completed', targets: [{ status: 'completed', selectedCount: 1 }],
      receipt: { jiraKey: 'MKA-17', targets: [{ url: 'https://git.example.test/project/-/merge_requests/17' }] },
    });
    expect(JSON.stringify(result)).not.toMatch(/private|secret|reviewer@example/);
    expect(service.getSessionSnapshot).toHaveBeenCalledExactlyOnceWith('meka-task', 'run-1');
    expect(service.openRun).not.toHaveBeenCalled();
    expect(service.applyAgentAssist).not.toHaveBeenCalled();

    expect(await client.callTool({ name: 'meka_submit_status', arguments: { sessionId: 'other' } })).toMatchObject({
      isError: true, structuredContent: { code: 'invalid_input' },
    });
    service.getSessionSnapshot.mockResolvedValue({ ok: false, failure: {
      code: 'identity_unavailable', message: 'private provider error', detail: 'https://psb.test/?token=secret',
    } });
    const failure = await client.callTool({ name: 'meka_submit_status' });
    expect(failure).toMatchObject({ isError: true, structuredContent: { code: 'identity_unavailable' } });
    expect(JSON.stringify(failure)).not.toMatch(/private|secret/);

    service.getSessionSnapshot.mockResolvedValue({ ok: true, run: mekaRun({
      status: 'failed_recoverable',
      failure: {
        code: 'FACTS_UNAVAILABLE', message: 'private host path D:/secret', outcomeKnown: true,
        recoverable: true, targetKey: 'p4:6571847', nextActions: ['retry_failed', 'cancel'],
      },
      targets: [{
        targetKey: 'p4:6571847', kind: 'p4', label: 'P4 · CL 6571847', destination: 'P4 · CL 6571847',
        files: [], selectedPaths: ['a.asset'], skipped: false, status: 'failed',
        failure: {
          code: 'FACTS_UNAVAILABLE', message: 'private token=xyz', outcomeKnown: true,
          recoverable: true, targetKey: 'p4:6571847', nextActions: ['retry_failed', 'cancel'],
        },
      }],
    }) });
    const failedSnapshot = await client.callTool({ name: 'meka_submit_status', arguments: { runId: 'run-1' } });
    expect(failedSnapshot.structuredContent).toMatchObject({
      status: 'failed_recoverable',
      failure: { code: 'FACTS_UNAVAILABLE', outcomeKnown: true, targetKey: 'p4:6571847' },
      targets: [{ targetKey: 'p4:6571847', status: 'failed', failure: { code: 'FACTS_UNAVAILABLE', outcomeKnown: true } }],
    });
    expect(JSON.stringify(failedSnapshot)).not.toMatch(/private|secret|token=xyz/);
  });

  it('maps suggestions with their revision and rejects all execution actions before dispatch', async () => {
    const client = await mekaClient(mekaContext);
    const base = { runId: 'run-1', revision: 1 };
    for (const action of ['confirm', 'execute', 'confirm_execute', 'retry_failed', 'cancel']) {
      expect(await client.callTool({ name: 'meka_submit_update', arguments: { ...base, [action]: true } })).toMatchObject({
        isError: true, structuredContent: { code: 'invalid_input' },
      });
    }
    expect(await client.callTool({
      name: 'meka_submit_update', arguments: { runId: 'run-1', resumeToUser: true },
    })).toMatchObject({ isError: true, structuredContent: { code: 'invalid_input' } });
    expect(await client.callTool({
      name: 'meka_submit_update', arguments: { ...base, suggestedFiles: { 'p4:17': ['../other.txt'] } },
    })).toMatchObject({ isError: true });
    expect(getMekaHostSubmitService).not.toHaveBeenCalled();
    service.applyAgentAssist.mockResolvedValue({ ok: true, run: mekaRun({ revision: 2, status: 'ready', canConfirm: true }) });
    const suggestedFiles = { 'p4:17': ['Source/example.cpp'] };
    const analysis = { headline: 'Scope', note: 'Only the example changed', hints: [] };
    expect(await client.callTool({
      name: 'meka_submit_update', arguments: {
        ...base, suggestedTicket: 'MKA-17', suggestedFiles, suggestedReviewers: ['reviewer@example.test'],
        suggestedSummary: 'Updated text', analysis, resumeToUser: true,
      },
    })).toMatchObject({ structuredContent: { revision: 2, status: 'ready', nextStep: 'await_user_confirmation' } });
    expect(service.applyAgentAssist).toHaveBeenCalledExactlyOnceWith('meka-task', {
      ...base, suggestedTicketKey: 'MKA-17', suggestedFilesByTarget: suggestedFiles,
      suggestedReviewers: ['reviewer@example.test'], summary: 'Updated text', analysis, resumeToUser: true,
    });
  });

  it('acknowledges a slow refresh within the tool response budget without restarting it', async () => {
    const client = await mekaClient(mekaContext);
    vi.useFakeTimers();
    const completed = Promise.withResolvers<{ ok: true; run: MekaHostSubmitRunView }>();
    service.applyAgentAssist.mockReturnValue(completed.promise);
    const call = client.callTool({
      name: 'meka_submit_update', arguments: { runId: 'run-1', revision: 1, suggestedTicket: 'MKA-17' },
    });
    await vi.advanceTimersByTimeAsync(750);
    expect(await call).toMatchObject({
      structuredContent: { pending: true, runId: 'run-1', nextStep: 'check_status_if_needed' },
    });
    completed.resolve({ ok: true, run: mekaRun({ revision: 2 }) });
    expect(service.applyAgentAssist).toHaveBeenCalledTimes(1);
  });
});
