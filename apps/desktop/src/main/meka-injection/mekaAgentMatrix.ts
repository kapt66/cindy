import type { AgentKind } from '@cindy/maker-core';

export interface MekaAgentCapabilities {
  skillSnapshot: boolean;
  runtimeMcp: boolean;
}

export const MEKA_AGENT_CAPABILITIES: Readonly<Record<AgentKind, MekaAgentCapabilities>> =
  Object.freeze({
    'claude-code': Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
    codex: Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
    pi: Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
  });

export const MEKA_AGENT_KINDS: readonly AgentKind[] = Object.freeze(
  Object.keys(MEKA_AGENT_CAPABILITIES) as AgentKind[],
);

export function mekaRuntimeMcpAgentKinds(): AgentKind[] {
  return MEKA_AGENT_KINDS.filter((kind) => MEKA_AGENT_CAPABILITIES[kind].runtimeMcp);
}

