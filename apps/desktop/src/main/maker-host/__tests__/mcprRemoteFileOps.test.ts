import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { classifyRemoteSessionTransport, isTunnelRemoteSessionTransport } from '../remote-session-routing.js';

interface TeammateInstructionsModule {
  hasCurrentTeammateInstructions(
    rolloutPath: string | undefined,
    marker: string,
    remote?: { readFileTail?: (file: string, maxBytes: number) => Promise<string> },
  ): Promise<boolean>;
  teammateRuntimeInstructionItem(instructions: string): { marker: string };
}

const teammateRequire = createRequire(import.meta.url);
const teammate = teammateRequire(
  teammateRequire.resolve('@cindy/maker-core').replace(/[\\/]index\.ts$/, '/agents/codex/teammate-runtime-instructions.ts'),
) as TeammateInstructionsModule;

const source = readFileSync(resolve(__dirname, '..', 'index.ts'), 'utf8').replace(/\r\n?/g, '\n');

function extractCodexHookSource(): string {
  const anchor = 'throw new Error(`remote SSH host "${remoteHostId}" is not connected`)';
  expect(source.split(anchor).length - 1, 'Codex getRemoteAgentFileOps 锚点应唯一').toBe(1);
  const anchorIdx = source.indexOf(anchor);
  const start = source.lastIndexOf('getRemoteAgentFileOps:', anchorIdx);
  expect(start, '锚点前应能找到钩子声明').toBeGreaterThan(-1);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('未能闭合钩子体');
}

function stripTypeScriptSyntax(code: string): string {
  return ts
    .transpileModule(code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    })
    .outputText.trim()
    .replace(/;\s*$/, '');
}

interface HookDeps {
  poolGet: ReturnType<typeof vi.fn>;
  createFileOps: ReturnType<typeof vi.fn>;
  openRemoteTunnel: ReturnType<typeof vi.fn>;
}

function buildCodexHook(deps: HookDeps): (remoteHostId: string) => unknown {
  const hookSource = stripTypeScriptSyntax(extractCodexHookSource());
  const factory = new Function(
    'getRemoteSshPool',
    'createRemotePiFileOps',
    'classifyRemoteSessionTransport',
    'isTunnelRemoteSessionTransport',
    `return ({ ${hookSource} }).getRemoteAgentFileOps;`,
  ) as (
    pool: () => { get: unknown },
    createFileOps: unknown,
    classify: unknown,
    isTunnel: unknown,
  ) => (remoteHostId: string) => unknown;
  return factory(
    () => ({ get: deps.poolGet }),
    deps.createFileOps,
    classifyRemoteSessionTransport,
    isTunnelRemoteSessionTransport,
  );
}

const SSH_FILE_OPS = {
  stat: vi.fn(async () => ({ isFile: true })),
  listDir: vi.fn(async () => []),
  readFile: vi.fn(async () => ''),
  sha256File: vi.fn(async () => 'hash'),
};

function deps(): HookDeps {
  return {
    poolGet: vi.fn(() => undefined),
    createFileOps: vi.fn(() => SSH_FILE_OPS),
    openRemoteTunnel: vi.fn(async () => ({ openStreamStub: true })),
  };
}

describe('Codex getRemoteAgentFileOps 的 transport 分类（WL-4.1.2）', () => {
  it.each(['mcpr:instance-1', 'psb:session-1'] as const)(
    '`%s` 不查 SSH pool，也不抛 remote SSH host ... is not connected',
    (remoteHostId) => {
      const d = deps();
      const hook = buildCodexHook(d);

      expect(() => hook(remoteHostId)).not.toThrow();
      expect(d.poolGet).not.toHaveBeenCalled();
      expect(d.createFileOps).not.toHaveBeenCalled();
    },
  );

  it('不完整/畸形的 `mcpr:` / `psb:` 同样不降级成 SSH host（保持隧道错误路径）', () => {
    for (const remoteHostId of ['mcpr:', 'psb:'] as const) {
      const d = deps();
      const hook = buildCodexHook(d);

      expect(isTunnelRemoteSessionTransport(remoteHostId)).toBe(true);
      expect(classifyRemoteSessionTransport(remoteHostId) === 'ssh').toBe(false);

      expect(() => hook(remoteHostId)).not.toThrow();
      expect(d.poolGet).not.toHaveBeenCalled();
    }
  });


  it('返回的空 reader 让下游判「不可读 ⇒ 重新投递指令」，而不是跳过', async () => {
    const d = deps();
    const hook = buildCodexHook(d);
    const fileOps = hook('mcpr:instance-1') as Record<string, unknown>;
    const current = teammate.teammateRuntimeInstructionItem('CURRENT TEAMMATE BASELINE');

    expect(fileOps.readFileTail).toBeUndefined();
    const shouldInject = !(await teammate.hasCurrentTeammateInstructions(
      '/remote/codex/sessions/rollout.jsonl',
      current.marker,
      fileOps,
    ));
    expect(shouldInject).toBe(true);
    expect(d.poolGet).not.toHaveBeenCalled();
  });

  it('SSH host 仍然先查 pool 再建远端 file ops（新 guard 不改变既有行为）', () => {
    const d = deps();
    const remoteHost = { id: 'ssh-host-1' };
    d.poolGet.mockReturnValue(remoteHost);
    const hook = buildCodexHook(d);

    expect(hook('ssh-host-1')).toBe(SSH_FILE_OPS);
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.createFileOps).toHaveBeenCalledWith(remoteHost);
  });

  it('SSH host 不在 pool 时仍然 fail loud（不把 SSH 故障静默吞成空 reader）', () => {
    const d = deps();
    const hook = buildCodexHook(d);

    expect(() => hook('ssh-host-1')).toThrow('remote SSH host "ssh-host-1" is not connected');
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
  });
});

describe('空 reader 的下游契约（teammate 指令去重）', () => {
  it('缺失、被压缩、不可读一律判「重新投递」', async () => {
    const marker = teammate.teammateRuntimeInstructionItem('BASELINE').marker;
    expect(await teammate.hasCurrentTeammateInstructions(undefined, marker, {})).toBe(false);
    expect(await teammate.hasCurrentTeammateInstructions('/remote/rollout.jsonl', marker, {})).toBe(
      false,
    );
    expect(
      await teammate.hasCurrentTeammateInstructions('/remote/rollout.jsonl', marker, {
        readFileTail: async () => {
          throw new Error('remote unreachable');
        },
      }),
    ).toBe(false);
  });
});

function extractClaudeHookSource(): string {
  const agentAnchor = 'new ClaudeCodeAgent({';
  expect(source.split(agentAnchor).length - 1, 'ClaudeCodeAgent 构造点应唯一').toBe(1);
  const start = source.indexOf('getRemoteAgentFileOps:', source.indexOf(agentAnchor));
  expect(start, 'Claude 构造点之后应能找到钩子声明').toBeGreaterThan(-1);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        const body = source.slice(start, i + 1);
        expect(body, '抓到的必须是 Claude 那一份钩子').toContain('createMcprPiFileOps(');
        expect(body, 'Claude 钩子不应含 Pi transport 组装点').not.toContain('resolveMcprPiBinaryPath');
        return body;
      }
    }
  }
  throw new Error('未能闭合 Claude 钩子体');
}

function buildClaudeHook(
  deps: HookDeps & { createMcprPiFileOps: ReturnType<typeof vi.fn> },
): (remoteHostId: string) => unknown {
  const hookSource = stripTypeScriptSyntax(extractClaudeHookSource());
  const factory = new Function(
    'getRemoteSshPool',
    'createRemotePiFileOps',
    'classifyRemoteSessionTransport',
    'isTunnelRemoteSessionTransport',
    'openRemoteTunnel',
    'createMcprPiFileOps',
    `return ({ ${hookSource} }).getRemoteAgentFileOps;`,
  ) as (
    pool: () => { get: unknown },
    createFileOps: unknown,
    classify: unknown,
    isTunnel: unknown,
    openTunnel: unknown,
    createMcprFileOps: unknown,
  ) => (remoteHostId: string) => unknown;
  return factory(
    () => ({ get: deps.poolGet }),
    deps.createFileOps,
    classifyRemoteSessionTransport,
    isTunnelRemoteSessionTransport,
    deps.openRemoteTunnel,
    deps.createMcprPiFileOps,
  );
}

const MCPR_FILE_OPS = {
  stat: vi.fn(async () => ({ isFile: true })),
  listDir: vi.fn(async () => []),
  readFile: vi.fn(async () => ''),
  sha256File: vi.fn(async () => 'hash'),
};

function claudeDeps(): HookDeps & { createMcprPiFileOps: ReturnType<typeof vi.fn> } {
  return { ...deps(), createMcprPiFileOps: vi.fn(() => MCPR_FILE_OPS) };
}

describe('Claude getRemoteAgentFileOps 的 transport 分类（任务 3）', () => {
  it.each(['mcpr:instance-1', 'psb:session-1'] as const)(
    '`%s` 走隧道 file ops,不查 SSH pool、不报 remote SSH host',
    (remoteHostId) => {
      const d = claudeDeps();
      const hook = buildClaudeHook(d);

      expect(hook(remoteHostId)).toBe(MCPR_FILE_OPS);
      expect(d.createMcprPiFileOps).toHaveBeenCalledWith(remoteHostId, {
        openTunnel: d.openRemoteTunnel,
      });
      expect(d.poolGet).not.toHaveBeenCalled();
      expect(d.createFileOps).not.toHaveBeenCalled();
    },
  );

  it('不完整/畸形的 `mcpr:` / `psb:` 同样不降级成 SSH host', () => {
    for (const remoteHostId of ['mcpr:', 'psb:'] as const) {
      const d = claudeDeps();
      const hook = buildClaudeHook(d);

      expect(isTunnelRemoteSessionTransport(remoteHostId)).toBe(true);
      expect(classifyRemoteSessionTransport(remoteHostId) === 'ssh').toBe(false);

      expect(hook(remoteHostId)).toBe(MCPR_FILE_OPS);
      expect(d.poolGet).not.toHaveBeenCalled();
    }
  });

  it('SSH host 仍然先查 pool 再建远端 file ops（新分支不改变既有行为）', () => {
    const d = claudeDeps();
    const remoteHost = { id: 'ssh-host-1' };
    d.poolGet.mockReturnValue(remoteHost);
    const hook = buildClaudeHook(d);

    expect(hook('ssh-host-1')).toBe(SSH_FILE_OPS);
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
    expect(d.createFileOps).toHaveBeenCalledWith(remoteHost);
    expect(d.createMcprPiFileOps).not.toHaveBeenCalled();
  });

  it('SSH host 不在 pool 时仍然 fail loud（不把 SSH 故障静默吞掉）', () => {
    const d = claudeDeps();
    const hook = buildClaudeHook(d);

    expect(() => hook('ssh-host-1')).toThrow(
      'remote SSH host "ssh-host-1" not found in pool',
    );
    expect(d.poolGet).toHaveBeenCalledWith('ssh-host-1');
  });
});
