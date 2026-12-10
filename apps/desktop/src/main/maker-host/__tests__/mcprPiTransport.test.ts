import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { classifyRemoteSessionTransport, isTunnelRemoteSessionTransport } from '../remote-session-routing.js';

const source = readFileSync(resolve(__dirname, '..', 'index.ts'), 'utf8').replace(/\r\n?/g, '\n');

const PI_REMOTE_HOOKS = [
  'getRemotePiTransport',
  'getRemotePiFileOps',
  'getRemoteAgentFileOps',
  'resolveRemotePiBinaryPath',
  'rewriteRemotePiMcpBridgeUrl',
  'getRemotePiAgentProxyEnv',
  'readSkillSource',
  'fingerprintSkillSource',
] as const;

type PiRemoteHook = (typeof PI_REMOTE_HOOKS)[number];

function extractHookProperty(name: string, after?: string): string {
  const anchor = `\n      ${name}: `;
  const occurrences: number[] = [];
  for (let at = source.indexOf(anchor); at !== -1; at = source.indexOf(anchor, at + 1)) {
    occurrences.push(at);
  }
  const afterIndex = after ? source.indexOf(`\n      ${after}`) : -1;
  if (after) expect(afterIndex, `前驱锚点 ${after} 应存在`).toBeGreaterThan(-1);
  const candidates = after ? occurrences.filter((at) => at > afterIndex) : occurrences;
  expect(candidates.length, `${name}${after ? `（${after} 之后）` : ''} 应唯一`).toBe(1);
  const start = candidates[0] + 1;
  const arrow = source.indexOf('=>', start);
  expect(arrow, `${name} 应是箭头函数`).toBeGreaterThan(-1);
  const bodyStart = source.indexOf('{', arrow);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`未能闭合 ${name} 的钩子体`);
}

function stripTypeScriptSyntax(code: string): string {
  return ts
    .transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.trim()
    .replace(/;\s*$/, '');
}

function piHookSource(name: string): string {
  return name === 'getRemoteAgentFileOps'
    ? extractHookProperty(name, 'getRemotePiFileOps: (remoteHostId) => {')
    : extractHookProperty(name);
}

const SSH_FILE_OPS = {
  readFile: vi.fn(async () => 'ssh'),
  sha256File: vi.fn(async () => 'ssh-hash'),
};
const MCPR_FILE_OPS = {
  readFile: vi.fn(async () => 'mcpr'),
  sha256File: vi.fn(async () => 'mcpr-hash'),
};

interface PiHookDeps {
  poolGet: ReturnType<typeof vi.fn>;
  createFileOps: ReturnType<typeof vi.fn>;
  createMcprFileOps: ReturnType<typeof vi.fn>;
  createMcprTransport: ReturnType<typeof vi.fn>;
  resolveMcprBinaryPath: ReturnType<typeof vi.fn>;
  mcprBridgeUnavailable: ReturnType<typeof vi.fn>;
  mcprProxyEnv: ReturnType<typeof vi.fn>;
  sshProxyEnv: ReturnType<typeof vi.fn>;
  openRemoteTunnel: ReturnType<typeof vi.fn>;
}

function buildPiHook(
  name: PiRemoteHook,
  deps: PiHookDeps,
  extra: Record<string, unknown> = {},
): (...args: unknown[]) => unknown {
  const hookSource = stripTypeScriptSyntax(piHookSource(name));
  const injected: Record<string, unknown> = {
    classifyRemoteSessionTransport,
    isTunnelRemoteSessionTransport,
    openRemoteTunnel: deps.openRemoteTunnel,
    getRemoteSshPool: () => ({ get: deps.poolGet }),
    createRemotePiFileOps: deps.createFileOps,
    createMcprPiFileOps: deps.createMcprFileOps,
    createMcprPiTransport: deps.createMcprTransport,
    resolveMcprPiBinaryPath: deps.resolveMcprBinaryPath,
    resolveRemotePiBinaryPath: async () => '/remote/pi',
    mcprPiMcpBridgeUnavailable: deps.mcprBridgeUnavailable,
    resolveMcprPiAgentProxyEnv: deps.mcprProxyEnv,
    getRemoteAgentProxyEnv: deps.sshProxyEnv,
    shouldSkipMcprPiMcpBridge: () => true,
    PI_MCP_FORWARD_PORT_START: 20000,
    ensurePiManagerInstalled: async () => undefined,
    broadcastSilentInstallStatus: () => undefined,
    createPiRemoteProviderForwardLease: () => ({
      ensure: async () => undefined,
      releaseAll: async () => undefined,
    }),
    createSshPiDaemonTransport: () => ({ close: async () => undefined }),
    registerRemoteTransport: () => undefined,
    releaseRemoteTransport: async () => false,
    desktopMakerLogger: { child: () => ({ info: () => undefined, warn: () => undefined }) },
    fs: { readFile: async () => 'local' },
    fsSync: { createReadStream: () => ({ [Symbol.asyncIterator]: async function* () { } }) },
    createHash: () => ({ update: () => ({ digest: () => 'local-hash' }) }),
    ...extra,
  };
  const names = Object.keys(injected);
  const factory = new Function(
    ...names,
    `return ({ ${hookSource} })['${name}'];`,
  ) as (...values: unknown[]) => (...args: unknown[]) => unknown;
  return factory(...names.map((key) => injected[key]));
}

function deps(): PiHookDeps {
  return {
    poolGet: vi.fn(() => undefined),
    createFileOps: vi.fn(() => SSH_FILE_OPS),
    createMcprFileOps: vi.fn(() => MCPR_FILE_OPS),
    createMcprTransport: vi.fn(() => ({ close: async () => undefined })),
    resolveMcprBinaryPath: vi.fn(async () => '$HOME/.xdt-server/v1/pi/pi'),
    mcprBridgeUnavailable: vi.fn(() => {
      throw new Error('[MCPR_PI_MCP_BRIDGE_UNAVAILABLE] test stub');
    }),
    mcprProxyEnv: vi.fn(() => null),
    sshProxyEnv: vi.fn(async () => null),
    openRemoteTunnel: vi.fn(async () => ({ openStreamStub: true })),
  };
}

const HOOK_ARGS: Record<PiRemoteHook, unknown[]> = {
  getRemotePiTransport: ['', {
    args: ['--mode', 'rpc'],
    cwd: '/inst/wd',
    env: { CINDY_PI_API_KEY: 'k' },
    sessionId: 's1',
    remoteBinaryPath: '$HOME/.xdt-server/v1/pi/pi',
  }],
  getRemotePiFileOps: [''],
  getRemoteAgentFileOps: [''],
  resolveRemotePiBinaryPath: [''],
  rewriteRemotePiMcpBridgeUrl: ['', 'http://127.0.0.1:41000/mcp/ghost'],
  getRemotePiAgentProxyEnv: [''],
  readSkillSource: [{ path: '/inst/skills/x/SKILL.md', remoteHostId: '' }],
  fingerprintSkillSource: [{ path: '/inst/skills/x/SKILL.md', remoteHostId: '' }],
};

function hookArgs(name: PiRemoteHook, remoteHostId: string): unknown[] {
  const args = [...HOOK_ARGS[name]];
  if (name === 'readSkillSource' || name === 'fingerprintSkillSource') {
    args[0] = { path: '/inst/skills/x/SKILL.md', remoteHostId };
    return args;
  }
  args[0] = remoteHostId;
  return args;
}

function callHook(
  name: PiRemoteHook,
  remoteHostId: string,
  d: PiHookDeps,
): Promise<unknown> | unknown {
  return buildPiHook(name, d)(...hookArgs(name, remoteHostId));
}

const TUNNEL_HOST_IDS = ['mcpr:instance-1', 'psb:session-1'] as const;
const TRANSPORT_MATRIX = TUNNEL_HOST_IDS.flatMap((remoteHostId) =>
  PI_REMOTE_HOOKS.map((name) => [remoteHostId, name] as const),
);

describe('Pi 远端钩子：隧道身份(`mcpr:` / `psb:`)必须走隧道实现，且不得进入 SSH pool', () => {
  it.each(TRANSPORT_MATRIX)('%s 上的 %s 零次触碰 SSH pool', async (remoteHostId, name) => {
    const d = deps();
    await Promise.resolve()
      .then(() => callHook(name, remoteHostId, d))
      .catch(() => undefined);
    expect(d.poolGet).not.toHaveBeenCalled();
    expect(d.createFileOps).not.toHaveBeenCalled();
  });

  it.each(TUNNEL_HOST_IDS)(
    'getRemotePiTransport(%s) 走 mode=pi 隧道（不查 pool、不做 SSH 安装前置）',
    async (remoteHostId) => {
      const d = deps();
      await callHook('getRemotePiTransport', remoteHostId, d);
      expect(d.createMcprTransport).toHaveBeenCalledTimes(1);
      expect(d.createMcprTransport.mock.calls[0][0]).toMatchObject({
        remoteHostId,
        remoteBinaryPath: '$HOME/.xdt-server/v1/pi/pi',
        cwd: '/inst/wd',
        sessionId: 's1',
        openTunnel: d.openRemoteTunnel,
      });
      expect(d.poolGet).not.toHaveBeenCalled();
    },
  );

  it.each(TUNNEL_HOST_IDS)(
    '%s 上的 exec file-ops 钩子走 mode=exec 隧道（与 SSH 同一份实现）',
    (remoteHostId) => {
      for (const name of ['getRemotePiFileOps', 'getRemoteAgentFileOps'] as const) {
        const d = deps();
        expect(callHook(name, remoteHostId, d)).toBe(MCPR_FILE_OPS);
        expect(d.createMcprFileOps).toHaveBeenCalledWith(remoteHostId, {
          openTunnel: d.openRemoteTunnel,
        });
        expect(d.poolGet).not.toHaveBeenCalled();
      }
    },
  );

  it.each(TUNNEL_HOST_IDS)(
    'resolveRemotePiBinaryPath(%s) 走隧道侧解析（不 exec probe SSH）',
    async (remoteHostId) => {
      const d = deps();
      await expect(callHook('resolveRemotePiBinaryPath', remoteHostId, d)).resolves.toBe(
        '$HOME/.xdt-server/v1/pi/pi',
      );
      expect(d.resolveMcprBinaryPath).toHaveBeenCalledWith(remoteHostId, {
        openTunnel: d.openRemoteTunnel,
      });
      expect(d.poolGet).not.toHaveBeenCalled();
    },
  );

  it.each(TUNNEL_HOST_IDS)(
    'rewriteRemotePiMcpBridgeUrl(%s) 显式失败（绝不把 loopback URL 交给实例）',
    async (remoteHostId) => {
      const d = deps();
      await expect(
        Promise.resolve().then(() => callHook('rewriteRemotePiMcpBridgeUrl', remoteHostId, d)),
      ).rejects.toThrow(/\[MCPR_PI_MCP_BRIDGE_UNAVAILABLE\]/);
      expect(d.mcprBridgeUnavailable).toHaveBeenCalledWith(remoteHostId);
      expect(d.poolGet).not.toHaveBeenCalled();
    },
  );

  it.each(TUNNEL_HOST_IDS)(
    'getRemotePiAgentProxyEnv(%s) 返回 null（没有反向转发，不注入代理 env）',
    async (remoteHostId) => {
      const d = deps();
      await expect(callHook('getRemotePiAgentProxyEnv', remoteHostId, d)).resolves.toBeNull();
      expect(d.mcprProxyEnv).toHaveBeenCalled();
      expect(d.sshProxyEnv).not.toHaveBeenCalled();
      expect(d.poolGet).not.toHaveBeenCalled();
    },
  );

  it.each(TUNNEL_HOST_IDS)(
    '%s 上的伙伴 Skill 源读取走隧道 file ops（不报 remote SSH host）',
    async (remoteHostId) => {
      for (const name of ['readSkillSource', 'fingerprintSkillSource'] as const) {
        const d = deps();
        await expect(
          Promise.resolve().then(() => callHook(name, remoteHostId, d)),
        ).resolves.toBe(name === 'readSkillSource' ? 'mcpr' : 'mcpr-hash');
        expect(d.createMcprFileOps).toHaveBeenCalledWith(remoteHostId, {
          openTunnel: d.openRemoteTunnel,
        });
        expect(d.poolGet).not.toHaveBeenCalled();
      }
    },
  );

  it('畸形的 `mcpr:` / `psb:` 同样留在隧道一侧（不降级成 SSH host）', () => {
    for (const remoteHostId of ['mcpr:', 'psb:'] as const) {
      const d = deps();
      expect(isTunnelRemoteSessionTransport(remoteHostId)).toBe(true);
      expect(callHook('getRemotePiFileOps', remoteHostId, d)).toBe(MCPR_FILE_OPS);
      expect(d.poolGet).not.toHaveBeenCalled();
    }
  });
});

describe('Pi 远端钩子：SSH 分支的既有行为不变', () => {
  it('getRemotePiFileOps 仍然先查 pool 再建远端 file ops', () => {
    const d = deps();
    const remoteHost = { id: 'ssh-host-1' };
    d.poolGet.mockReturnValue(remoteHost);

    expect(callHook('getRemotePiFileOps', 'ssh-host-1', d)).toBe(SSH_FILE_OPS);
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.createFileOps).toHaveBeenCalledWith(remoteHost);
    expect(d.createMcprFileOps).not.toHaveBeenCalled();
  });

  it('getRemoteAgentFileOps（Pi 侧）与 getRemotePiFileOps 同形', () => {
    const d = deps();
    const remoteHost = { id: 'ssh-host-1' };
    d.poolGet.mockReturnValue(remoteHost);

    expect(callHook('getRemoteAgentFileOps', 'ssh-host-1', d)).toBe(SSH_FILE_OPS);
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
  });

  it('resolveRemotePiBinaryPath 的 SSH 分支仍然 probe SSH host', async () => {
    const d = deps();
    d.poolGet.mockReturnValue({ id: 'ssh-host-1' });

    await expect(callHook('resolveRemotePiBinaryPath', 'ssh-host-1', d)).resolves.toBe('/remote/pi');
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.resolveMcprBinaryPath).not.toHaveBeenCalled();
  });

  it('getRemotePiAgentProxyEnv 的 SSH 分支仍然走 SSH host', async () => {
    const d = deps();
    d.poolGet.mockReturnValue({ id: 'ssh-host-1' });

    await expect(callHook('getRemotePiAgentProxyEnv', 'ssh-host-1', d)).resolves.toBeNull();
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.sshProxyEnv).toHaveBeenCalled();
  });

  it('getRemotePiTransport 的 SSH 分支仍然查 pool', async () => {
    const d = deps();
    d.poolGet.mockReturnValue({ id: 'ssh-host-1', getStatus: () => 'ready' });

    await Promise.resolve()
      .then(() => callHook('getRemotePiTransport', 'ssh-host-1', d))
      .catch(() => undefined);
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.createMcprTransport).not.toHaveBeenCalled();
  });

  it('SSH host 不在 pool 时仍然 fail loud（不静默吞成空 reader）', () => {
    const d = deps();
    expect(() => callHook('getRemotePiFileOps', 'ssh-host-1', d)).toThrow(
      /remote SSH host "ssh-host-1" not found in pool/,
    );
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
  });
});

describe('源码级不变量：index.ts 里每个 SSH pool 查询所在的钩子都必须先分类', () => {
  it('没有未分类的 remoteHostId 型 SSH pool 查询', () => {
    const needle = 'getRemoteSshPool().get(remoteHostId)';
    const declarationRe = /^ {6}([A-Za-z_$][\w$]*): /gm;
    const offences: string[] = [];
    let cursor = source.indexOf(needle);
    let scanned = 0;
    while (cursor !== -1) {
      scanned += 1;
      declarationRe.lastIndex = 0;
      let found: { name: string; index: number } | null = null;
      for (let m = declarationRe.exec(source); m && m.index < cursor; m = declarationRe.exec(source)) {
        found = { name: m[1], index: m.index };
      }
      expect(found, `offset ${cursor} 处应能回溯到属性声明`).not.toBeNull();
      const declaration = found as { name: string; index: number };
      const arrow = source.indexOf('=>', declaration.index);
      const bodyStart = source.indexOf('{', arrow);
      let depth = 0;
      let body = '';
      for (let i = bodyStart; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            body = source.slice(bodyStart, i + 1);
            break;
          }
        }
      }
      if (
        !body.includes('isTunnelRemoteSessionTransport(')
        && !body.includes('classifyRemoteSessionTransport(')
      ) {
        offences.push(`${declaration.name} (offset ${cursor})`);
      }
      cursor = source.indexOf(needle, cursor + needle.length);
    }
    expect(scanned, '应至少扫到一个查询（口径活性）').toBeGreaterThan(0);
    expect(offences, `未先分类就查 SSH pool 的钩子：\n${offences.join('\n')}`).toEqual([]);
  });

  it('remotePiSkipMcpBridge 对两条隧道 transport 都跳过 in-process bridge（SSH/本机不跳）', () => {
    const declaration = '\n      remotePiSkipMcpBridge: ';
    expect(source.split(declaration).length - 1, 'remotePiSkipMcpBridge 应唯一').toBe(1);
    const start = source.indexOf(declaration);
    const body = source.slice(start, start + 400);
    expect(body).toContain('isTunnelRemoteSessionTransport(remoteHostId)');
    expect(body).toContain('shouldSkipMcprPiMcpBridge()');
  });
});
