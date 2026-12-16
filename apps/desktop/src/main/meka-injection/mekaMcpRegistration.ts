import type { AgentKind, EngineKind, McpProvider } from '@cindy/maker-core';

import {
  declareMekaRuntimeMcpAgents,
  type MekaRuntimeMcpAgentDeclaration,
} from '../mcp-integrations/meka-runtime-mcp.js';
import { MEKA_AGENT_CAPABILITIES, MEKA_AGENT_KINDS } from './mekaAgentMatrix.js';

export interface MekaAgentMcpRegistry {
  get(agentKind: AgentKind): McpProvider[] | undefined;
}

export type MekaCapabilityRegistration =
  | { agentKind: EngineKind; action: 'registered'; providers: McpProvider[] }
  | { agentKind: EngineKind; action: 'skipped'; reason: 'runtime-mcp-unsupported' };

export function registerMekaCapabilities(
  registry: MekaAgentMcpRegistry,
): MekaCapabilityRegistration[] {
  const declarations: MekaRuntimeMcpAgentDeclaration[] = [];
  const outcomes: MekaCapabilityRegistration[] = [];

  for (const agentKind of MEKA_AGENT_KINDS) {
    if (!MEKA_AGENT_CAPABILITIES[agentKind].runtimeMcp) {
      declarations.push({ agentKind });
      outcomes.push({ agentKind, action: 'skipped', reason: 'runtime-mcp-unsupported' });
      continue;
    }
    const providers = registry.get(agentKind === 'acp' ? 'pi' : agentKind);
    if (!providers) {
      throw new Error(
        `Meka runtime MCP provider array is missing for agent "${agentKind}" ` +
          `(MEKA_AGENT_CAPABILITIES["${agentKind}"].runtimeMcp === true) — ` +
          'register it or flip the matrix entry; do not ship a silent capability gap',
      );
    }
    declarations.push({ agentKind, providers });
    outcomes.push({ agentKind, action: 'registered', providers });
  }

  declareMekaRuntimeMcpAgents(declarations);
  return outcomes;
}

