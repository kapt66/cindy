import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { AgentKind, McpProvider, McpProviderContext } from '@cindy/maker-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const routerService = vi.hoisted(() => ({
  listInstances: vi.fn(),
  listProjectBindings: vi.fn(),
  listProjectTools: vi.fn(),
  callProjectCapability: vi.fn(),
  callProjectTool: vi.fn(),
  listTemplates: vi.fn(),
  createInstance: vi.fn(),
  setProjectBindings: vi.fn(),
  getConnectionStatus: vi.fn(),
  reconnectStored: vi.fn(),
  getMekaDesignEndpoint: vi.fn(),
}));

const p4Service = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaRouterService: () => routerService,
  getMekaP4SettingsService: () => p4Service,
}));

import {
  declareMekaRuntimeMcpAgents,
  prepareMekaRuntimeMcp,
  resetMekaRuntimeMcpRegistryForTests,
} from '../../mcp-integrations/meka-runtime-mcp.js';
import { registerMekaCapabilities } from '../mekaMcpRegistration.js';
import { renderMekaPromptSegments } from '../mekaApplyPlan.js';
import { createMekaPromptSegment, MEKA_PROMPT_SEGMENT_ORDER } from '../mekaInjectionTypes.js';

const MEKA_PROVIDER_NAMES = ['mcp_router', 'meka_design', 'meka_submit'] as const;
const BASE_PROVIDER_NAMES = ['lizi', 'orca-worker-bridge', 'cindy-make'] as const;
const ALL_AGENT_KINDS = ['claude-code', 'codex', 'pi'] as const;

it('renders the configured prompt segments in order', () => {
  expect(MEKA_PROMPT_SEGMENT_ORDER).toEqual({
    'meka.role-context': 60, 'meka.project-references': 65,
    'meka.role-prompt': 70, 'meka.session-prompt': 75,
    'meka.psb-workspace-vcs': 80,
  });
  const existing = [
    createMekaPromptSegment('meka.role-context', 'Role\ncontext'),
    createMekaPromptSegment('meka.project-references', 'Project\nreferences'),
    createMekaPromptSegment('meka.role-prompt', 'Role\ninstructions'),
    createMekaPromptSegment('meka.session-prompt', 'Session\nconfiguration'),
    createMekaPromptSegment('meka.psb-workspace-vcs', 'Workspace\nVCS'),
  ];
  const previous = 'Role\ncontext\n\nProject\nreferences\n\nRole\ninstructions\n\nSession\nconfiguration\n\nWorkspace\nVCS\n\nUser request';
  expect(renderMekaPromptSegments('User request', existing.toReversed())).toBe(previous);
});

function provider(name: string): McpProvider {
  return { name };
}

function names(providers: readonly McpProvider[]): string[] {
  return providers.map((candidate) => candidate.name);
}

interface RuntimeArraysFixture {
  arrays: Record<AgentKind, McpProvider[]>;
  registry: { get(agentKind: AgentKind): McpProvider[] | undefined };
}

function makeRuntimeArrays(): RuntimeArraysFixture {
  const shared = [provider('lizi'), provider('orca-worker-bridge'), provider('cindy-make')];
  const arrays: Record<AgentKind, McpProvider[]> = {
    'claude-code': [...shared],
    codex: [...shared],
    pi: [...shared],
  };
  return { arrays, registry: { get: (agentKind) => arrays[agentKind] } };
}

beforeEach(() => {
  resetMekaRuntimeMcpRegistryForTests();
  for (const mock of Object.values(routerService)) mock.mockReset();
  p4Service.get.mockReset();
});

describe('registerMekaCapabilities', () => {
  it('四个引擎接入 Meka providers，ACP 复用 Pi 数组', () => {
    const { arrays, registry } = makeRuntimeArrays();

    const outcomes = registerMekaCapabilities(registry);

    for (const agentKind of ALL_AGENT_KINDS) {
      expect(names(arrays[agentKind])).toEqual([...BASE_PROVIDER_NAMES, ...MEKA_PROVIDER_NAMES]);
    }
    expect(
      outcomes
        .filter((outcome) => outcome.action === 'registered')
        .map((outcome) => outcome.agentKind),
    ).toEqual([...ALL_AGENT_KINDS, 'acp']);
    expect(outcomes.find((outcome) => outcome.agentKind === 'acp' && outcome.action === 'registered')).toEqual({
      agentKind: 'acp', action: 'registered', providers: arrays.pi,
    });
    expect(outcomes.some((outcome) => outcome.action === 'skipped')).toBe(false);
  });

  it('角色配置的 provider id（mcp-router / meka-design）确实落在数组里那两个 provider 对象上', () => {
    const { arrays, registry } = makeRuntimeArrays();
    registerMekaCapabilities(registry);

    for (const agentKind of ALL_AGENT_KINDS) {
      const router = arrays[agentKind].find((candidate) => candidate.name === 'mcp_router');
      const mekaContext = (providerIds: string[]): McpProviderContext => ({
        agentKind,
        workingDir: 'C:\\p4',
        sessionId: 'meka-session',
        vendorOptions: { source: 'meka', mekaProjectId: 'saga2', mekaMcpProviderIds: providerIds },
      });

      expect(router?.isEnabled?.(mekaContext(['mcp-router']))).toBe(true);
      expect(router?.isEnabled?.(mekaContext(['project-agent']))).toBe(true);
      expect(router?.isEnabled?.(mekaContext([]))).toBe(false);
      expect(router?.isEnabled?.(mekaContext(['meka-design']))).toBe(false);
    }
  });

  it('pi 的数组与 claude-code / codex 拿到同一批 Meka provider（矩阵 runtimeMcp: true 的可执行形式）', () => {
    const { arrays, registry } = makeRuntimeArrays();

    registerMekaCapabilities(registry);

    expect(names(arrays.pi)).toEqual([...BASE_PROVIDER_NAMES, ...MEKA_PROVIDER_NAMES]);
    expect(arrays.pi.find((candidate) => candidate.name === 'mcp_router')).toBe(
      arrays['claude-code'].find((candidate) => candidate.name === 'mcp_router'),
    );
    expect(arrays.pi.find((candidate) => candidate.name === 'mcp_router')).toBe(
      arrays.codex.find((candidate) => candidate.name === 'mcp_router'),
    );
  });

  it('inline Meka MCP 扇出到全部三个数组（含 pi）', () => {
    const { arrays, registry } = makeRuntimeArrays();
    registerMekaCapabilities(registry);

    prepareMekaRuntimeMcp([
      { id: 'meka-inline-probe', transport: 'stdio', command: 'probe', args: [] },
    ]);

    for (const agentKind of ALL_AGENT_KINDS) {
      expect(names(arrays[agentKind])).toContain('meka-inline-probe');
    }
    prepareMekaRuntimeMcp([
      { id: 'meka-inline-probe', transport: 'stdio', command: 'probe', args: [] },
    ]);
    for (const agentKind of ALL_AGENT_KINDS) {
      expect(names(arrays[agentKind]).filter((name) => name === 'meka-inline-probe')).toHaveLength(1);
    }
  });

  it('没有 agent 走到 skipped 分支（矩阵当前全为 true；分支本身仍保留并需要有覆盖）', () => {
    const { registry } = makeRuntimeArrays();

    const outcomes = registerMekaCapabilities(registry);

    expect(outcomes).toHaveLength(4);
    expect(outcomes.map((outcome) => outcome.action)).toEqual([
      'registered',
      'registered',
      'registered',
      'registered',
    ]);
  });

  it('矩阵说支持却拿不到数组 = 装配期硬失败（漏传不再静默缺失）', () => {
    const { arrays } = makeRuntimeArrays();

    for (const missing of ['claude-code', 'codex', 'pi'] as const) {
      expect(() =>
        registerMekaCapabilities({
          get: (agentKind) => (agentKind === missing ? undefined : arrays[agentKind]),
        }),
      ).toThrow(new RegExp(`missing for agent "${missing}"`));
    }
  });

  it('重复调用是幂等的（切账号后重装 maker 会再注册一次）', () => {
    const { arrays, registry } = makeRuntimeArrays();

    registerMekaCapabilities(registry);
    registerMekaCapabilities(registry);

    for (const agentKind of ALL_AGENT_KINDS) {
      expect(names(arrays[agentKind])).toEqual([...BASE_PROVIDER_NAMES, ...MEKA_PROVIDER_NAMES]);
    }
  });
});

describe('declareMekaRuntimeMcpAgents 完整性断言', () => {
  it('声明未覆盖全量 AgentKind 时抛错（少声明一个 = 会被静默漏掉的那一个）', () => {
    const { arrays } = makeRuntimeArrays();

    expect(() =>
      declareMekaRuntimeMcpAgents([
        { agentKind: 'claude-code', providers: arrays['claude-code'] },
        { agentKind: 'codex', providers: arrays.codex },
      ]),
    ).toThrow(/incomplete; missing AgentKind\(s\): pi, acp/);
  });

  it('矩阵说支持却不给数组时抛错', () => {
    const { arrays } = makeRuntimeArrays();

    expect(() =>
      declareMekaRuntimeMcpAgents([
        { agentKind: 'claude-code', providers: arrays['claude-code'] },
        { agentKind: 'codex', providers: arrays.codex },
        { agentKind: 'pi', providers: arrays.pi },
        { agentKind: 'acp', providers: arrays.pi },
      ]),
    ).not.toThrow();
    for (const missing of ['claude-code', 'codex', 'pi', 'acp'] as const) {
      expect(() =>
        declareMekaRuntimeMcpAgents([
          { agentKind: 'claude-code', ...(missing === 'claude-code' ? {} : { providers: arrays['claude-code'] }) },
          { agentKind: 'codex', ...(missing === 'codex' ? {} : { providers: arrays.codex }) },
          { agentKind: 'pi', ...(missing === 'pi' ? {} : { providers: arrays.pi }) },
          { agentKind: 'acp', ...(missing === 'acp' ? {} : { providers: arrays.pi }) },
        ]),
      ).toThrow(/contradicts/);
    }
  });

  it('同一 AgentKind 重复声明时抛错', () => {
    const { arrays } = makeRuntimeArrays();

    expect(() =>
      declareMekaRuntimeMcpAgents([
        { agentKind: 'claude-code', providers: arrays['claude-code'] },
        { agentKind: 'claude-code', providers: arrays['claude-code'] },
        { agentKind: 'codex', providers: arrays.codex },
        { agentKind: 'pi', providers: arrays.pi },
      ]),
    ).toThrow(/duplicate/);
  });
});

describe('maker-host 接线契约（源码级）', () => {
  const hostSource = readFileSync(resolve(process.cwd(), 'src/main/maker-host/index.ts'), 'utf8');
  const hostCode = hostSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ');

  it('走 registerMekaCapabilities + 完整 registry，而不是手工枚举数组', () => {
    expect(hostCode).toMatch(
      /registerMekaCapabilities\(\{ ?get: ?\(agentKind\) => ?_mcpProviders\[agentKind\],? ?\}\)/,
    );
    expect(hostCode).not.toMatch(/\bregisterMekaRuntimeMcpArrays ?\(/);
  });

  it('注册发生在三个 _mcpProviders[*] 赋值之后', () => {
    const registration = hostSource.indexOf('registerMekaCapabilities({');
    expect(registration).toBeGreaterThan(-1);
    for (const assignment of [
      "_mcpProviders['claude-code'] =",
      '_mcpProviders.codex =',
      '_mcpProviders.pi =',
    ]) {
      const index = hostSource.indexOf(assignment);
      expect(index, `missing assignment: ${assignment}`).toBeGreaterThan(-1);
      expect(registration, `registration must follow: ${assignment}`).toBeGreaterThan(index);
    }
  });
});

