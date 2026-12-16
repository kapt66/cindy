import type { EngineKind } from '@cindy/maker-core';

export interface MekaAgentCapabilities {
  skillSnapshot: boolean;
  runtimeMcp: boolean;
}

export const MEKA_AGENT_CAPABILITIES: Readonly<Record<EngineKind, MekaAgentCapabilities>> =
  Object.freeze({
    'claude-code': Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
    codex: Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
    pi: Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
    acp: Object.freeze({ skillSnapshot: true, runtimeMcp: true }),
  });

export const MEKA_AGENT_KINDS: readonly EngineKind[] = Object.freeze(
  Object.keys(MEKA_AGENT_CAPABILITIES) as EngineKind[],
);

export function mekaRuntimeMcpAgentKinds(): EngineKind[] {
  return MEKA_AGENT_KINDS.filter((kind) => MEKA_AGENT_CAPABILITIES[kind].runtimeMcp);
}

