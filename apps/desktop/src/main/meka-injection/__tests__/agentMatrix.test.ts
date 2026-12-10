import type { AgentKind } from '@cindy/maker-core';
import { describe, expect, it } from 'vitest';

import {
  MEKA_AGENT_CAPABILITIES,
  MEKA_AGENT_KINDS,
  mekaRuntimeMcpAgentKinds,
} from '../mekaAgentMatrix.js';

const ALL_AGENT_KINDS: Readonly<Record<AgentKind, true>> = {
  'claude-code': true,
  codex: true,
  pi: true,
};

describe('Meka agent 能力矩阵', () => {
  it('对每一个 AgentKind 都有显式条目', () => {
    expect([...MEKA_AGENT_KINDS].sort()).toEqual(Object.keys(ALL_AGENT_KINDS).sort());
    expect(MEKA_AGENT_KINDS).toHaveLength(3);
  });

  it('键集合不可变（矩阵是真相源，不允许运行期就地改写）', () => {
    expect(Object.isFrozen(MEKA_AGENT_KINDS)).toBe(true);
    expect(Object.isFrozen(MEKA_AGENT_CAPABILITIES)).toBe(true);
    for (const agentKind of MEKA_AGENT_KINDS) {
      expect(Object.isFrozen(MEKA_AGENT_CAPABILITIES[agentKind])).toBe(true);
    }
  });

  it('能力值与裁决逐项一致（三个 AgentKind 都是完整 Meka 能力）', () => {
    expect(MEKA_AGENT_CAPABILITIES['claude-code']).toEqual({
      skillSnapshot: true,
      runtimeMcp: true,
    });
    expect(MEKA_AGENT_CAPABILITIES.codex).toEqual({ skillSnapshot: true, runtimeMcp: true });
    expect(MEKA_AGENT_CAPABILITIES.pi).toEqual({ skillSnapshot: true, runtimeMcp: true });
  });

  it('runtimeMcp 支持集合覆盖全部 AgentKind（Pi 现在在集合里）', () => {
    expect([...mekaRuntimeMcpAgentKinds()].sort()).toEqual(['claude-code', 'codex', 'pi']);
    expect(mekaRuntimeMcpAgentKinds()).toContain('pi');
  });
});

