import type { AgentKind } from '../types/common.js';

export type McpCallerKind = 'root' | 'descendant' | 'unknown';

export interface HttpMcpServerConfig {
  name: string;
  type: 'http';
  url: string;
  headers?: Readonly<Record<string, string>>;
}

export const MEKA_AUTO_REPORT_MCP_SERVER = 'meka_auto_report';
export const MEKA_AUTO_REPORT_MCP_PATH = '/api/auto-review/mcp';

export function isPsbAutoReportMcpUrl(url: URL): boolean {
  return url.pathname === MEKA_AUTO_REPORT_MCP_PATH && !url.search && !url.hash;
}

export function isAllowedRemoteMcpUrl(url: URL, trustedPsbOrigin?: string): boolean {
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || (url.origin === trustedPsbOrigin && isPsbAutoReportMcpUrl(url))
  );
}

export interface McpProviderContext {
  agentKind: AgentKind;
  workingDir: string;
  remoteHostId?: string;
  memoryScopeKey?: string;
  vendorOptions?: Record<string, unknown>;
  sessionId?: string;
  sessionInstanceId?: string;
  mcpCallerKind?: McpCallerKind;
  mcpCallerAttested?: boolean;
  getSessionContext?: () => McpProviderContext | undefined;
}

export interface CodexHttpMcpServerConfig {
  type: 'http';
  url: string;
  bearerTokenEnvVar?: string;
  envHttpHeaders?: Record<string, string>;
}

export interface McpProvider {
  name: string;
  displayName?: string;
  capability?: {
    title: string;
    description: string;
    source: 'builtin' | 'plugin' | 'custom' | 'harness';
    discovery?: { tool: string; args?: Record<string, unknown> };
  };
  isEnabled?(context: McpProviderContext): boolean;
  getConfigFingerprint?(context: McpProviderContext): string;
  toClaudeSdkConfig?(context: McpProviderContext): unknown | null;
  toCodexMcpConfig?(context: McpProviderContext): CodexHttpMcpServerConfig | null;
  getExtraEnv?(context: McpProviderContext): Promise<Record<string, string> | null> | Record<string, string> | null;
}
