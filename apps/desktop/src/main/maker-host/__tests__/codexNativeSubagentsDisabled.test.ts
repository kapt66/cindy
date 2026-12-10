import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderView } from '@cindy/model-providers';

import { createCodexSpawnConfig } from '../codexSpawnConfigCore.js';
import {
  buildCodexSubagentSpawnArgs,
  codexHostUsesSmartSubagentRouting,
} from '../codex-subagent-config.js';

const DISABLED_SUBAGENTS_ARGV = ['-c', 'agents.enabled=false'];
const SMART_ROUTING_ARGV_PREFIX = 'model_catalog_json=';

const prepareSmart = vi.hoisted(() => vi.fn());
const listProviders = vi.hoisted(() =>
  vi.fn(async () => [{ id: 'xd' }] as unknown as ProviderView[]),
);

vi.mock('../logger-adapter.js', () => ({
  desktopMakerLogger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../subagent-model-settings-store.js', () => ({
  readSubagentModelSettings: () => ({ codexSmartSubagentRouting: true }),
  resolveModelCompactionPct: vi.fn(),
}));
vi.mock('../codex-smart-subagent-routing.js', () => ({
  prepareCodexSmartSubagentConfig: prepareSmart,
  codexSmartSubagentRoutingSignature: () => 'smart:fixture',
  selectCodexSmartSubagentCandidates: () => [],
}));
vi.mock('../codex-browser-companion.js', () => ({
  prepareCodexBrowserCompanion: vi.fn(async () => null),
  resolveCodexBrowserCompanionSpawnConfig: (value: { extraArgs: string[] } | null) => ({
    extraArgs: value?.extraArgs ?? [], codexBrowserUseAvailable: value !== null,
  }),
}));
vi.mock('../codex-custom-context-catalog.js', () => ({
  prepareCodexGuestModelCatalog: async () => ({ extraArgs: [] }),
  prepareCodexCustomContextCatalog: vi.fn(async () => ({ catalogPath: '/fake/custom.json', extraArgs: [] })),
}));
vi.mock('../model-context-limit-store.js', () => ({
  readModelContextLimit: vi.fn(), resolveModelCompactionPct: vi.fn(),
}));
vi.mock('../catalog-to-descriptors.js', () => ({ resolveModelDefaultContextWindow: vi.fn() }));

function fixture() {
  const prepare = createCodexSpawnConfig({
    binaryPath: 'unused-test-binary', getCodexHome: () => 'unused-test-home',
    getCodexExtraSpawnConfig: vi.fn(async () => ({
      extraArgs: [], extraEnv: {},
      bridge: null, bridgeServerNames: [],
      buildSessionMcpConfig: undefined,
    })),
    broadcastCodexRuntimeRoute: vi.fn(async () => {}),
    readClaudeApiKey: () => null, isReplacedCindyGatewayKey: () => false,
    hasCodexOAuthLogin: async () => true, listProviders,
    getDesktopSelectableCatalog: () => ({ version: 'fixture', providers: [] }),
    resolveDesktopModelContextProviderId: vi.fn(), prepareRemote: vi.fn(),
    readSubagentOAuth: async () => ({
      accessToken: 'fixture-only', accountId: 'fixture', canDispatch: () => true,
    }),
    proxy: {
      setCodexProxyAuthInjection: vi.fn(), setCodexProxyGatewayKeyReader: vi.fn(),
      setCodexSubagentOAuthReader: vi.fn(), setCodexAppliedCustomProviderRoutes: vi.fn(),
      ensureCodexCustomContextProxyReady: vi.fn(async () => {}),
      isCodexCustomContextProxyHandleReady: () => true,
      releaseCodexCustomContextProxy: vi.fn(async () => {}),
      ensureCodexControlPlaneProxyReady: vi.fn(async () => {}),
      ensureCodexProxyReady: vi.fn(async () => {}),
      isCodexControlPlaneProxyHandleReady: () => true, isCodexProxyHandleReady: () => true,
      getCodexCustomContextProxyEndpoint: () => 'http://127.0.0.1:9',
      getCodexControlPlaneProxyEndpoint: () => 'http://127.0.0.1:9',
      getCodexProxyEndpoint: () => 'http://127.0.0.1:9',
    },
  });
  return { prepare };
}

function countAdjacentArgv(argv: readonly string[], pair: readonly string[]): number {
  let count = 0;
  for (let start = 0; start + pair.length <= argv.length; start += 1) {
    if (pair.every((value, offset) => argv[start + offset] === value)) count += 1;
  }
  return count;
}

function hasSmartRoutingArgv(argv: readonly string[]): boolean {
  return argv.some((arg) => arg.startsWith(SMART_ROUTING_ARGV_PREFIX));
}

const ownerCtx = { credentialMode: 'gateway-key' as const };

describe('Meka：codex 原生子代理硬关（Host 最后一跳）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prepareSmart.mockReturnValue({
      catalogPath: '/fake/codex/smart-models.json',
      modelCatalog: { models: [{ slug: 'gpt-5.6-sol' }] },
      routingSignature: 'smart:fixture',
      routes: [{ providerId: 'xd', catalogModel: 'deepseek/deepseek-v4-flash' }],
    });
  });

  it('ctx.codexNativeSubagentsDisabled === true：argv 追加且只追加一次 `-c agents.enabled=false`', async () => {
    const f = fixture();
    const config = await f.prepare([], { ...ownerCtx, codexNativeSubagentsDisabled: true });
    expect(countAdjacentArgv(config.extraArgs, DISABLED_SUBAGENTS_ARGV)).toBe(1);
  });

  it('ctx.codexNativeSubagentsDisabled === true：智能调配门被关（不准备 catalog、argv 无 catalog 路径）', async () => {
    const f = fixture();
    const config = await f.prepare([], { ...ownerCtx, codexNativeSubagentsDisabled: true });
    expect(prepareSmart).not.toHaveBeenCalled();
    expect(hasSmartRoutingArgv(config.extraArgs)).toBe(false);
  });

  it.each([false, undefined])(
    'ctx.codexNativeSubagentsDisabled = %s（显式关闭 / 未下发）：argv 不含该 flag，智能调配照常准备',
    async (flag) => {
      const f = fixture();
      const config = await f.prepare([], { ...ownerCtx, codexNativeSubagentsDisabled: flag });
      expect(countAdjacentArgv(config.extraArgs, DISABLED_SUBAGENTS_ARGV)).toBe(0);
      expect(prepareSmart).toHaveBeenCalledTimes(1);
      expect(hasSmartRoutingArgv(config.extraArgs)).toBe(true);
    },
  );

  it('harness 自检：同一断言在硬关/放行两侧必须翻转（证明断言不是空转）', async () => {
    const f = fixture();
    const disabled = await f.prepare([], { ...ownerCtx, codexNativeSubagentsDisabled: true });
    const enabled = await f.prepare([], { ...ownerCtx });
    expect(countAdjacentArgv(disabled.extraArgs, DISABLED_SUBAGENTS_ARGV)).toBe(1);
    expect(countAdjacentArgv(enabled.extraArgs, DISABLED_SUBAGENTS_ARGV)).toBe(0);
    expect(
      codexHostUsesSmartSubagentRouting(
        { codexSmartSubagentRouting: true } as Parameters<typeof codexHostUsesSmartSubagentRouting>[0],
        {},
      ),
    ).toBe(true);
    expect(typeof buildCodexSubagentSpawnArgs).toBe('function');
  });
});
