import type { EngineKind } from '@cindy/maker-core';
import { describe, expect, it } from 'vitest';

import {
  MEKA_AGENT_CAPABILITIES,
  MEKA_AGENT_KINDS,
  mekaRuntimeMcpAgentKinds,
} from '../mekaAgentMatrix.js';

const ALL_AGENT_KINDS: Readonly<Record<EngineKind, true>> = {
  'claude-code': true,
  codex: true,
  pi: true,
  acp: true,
};

describe('Meka agent 能力矩阵', () => {
  it('对每一个 EngineKind 都有显式条目', () => {
    expect([...MEKA_AGENT_KINDS].sort()).toEqual(Object.keys(ALL_AGENT_KINDS).sort());
    expect(MEKA_AGENT_KINDS).toHaveLength(4);
  });

  it('键集合不可变（矩阵是真相源，不允许运行期就地改写）', () => {
    expect(Object.isFrozen(MEKA_AGENT_KINDS)).toBe(true);
    expect(Object.isFrozen(MEKA_AGENT_CAPABILITIES)).toBe(true);
    for (const agentKind of MEKA_AGENT_KINDS) {
      expect(Object.isFrozen(MEKA_AGENT_CAPABILITIES[agentKind])).toBe(true);
    }
  });

  it('四个引擎都支持 Skill 快照和运行时 MCP', () => {
    for (const kind of MEKA_AGENT_KINDS) {
      expect(MEKA_AGENT_CAPABILITIES[kind]).toEqual({ skillSnapshot: true, runtimeMcp: true });
    }
  });

  it('runtimeMcp 支持集合覆盖四个引擎', () => {
    expect([...mekaRuntimeMcpAgentKinds()].sort()).toEqual(['acp', 'claude-code', 'codex', 'pi']);
  });
});

