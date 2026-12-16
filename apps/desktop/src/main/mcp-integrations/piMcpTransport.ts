import { isAllowedRemoteMcpUrl, type McpProvider } from '@cindy/maker-core';
import { CustomMcpProvider } from './custom-mcp-provider.js';

export { isAllowedRemoteMcpUrl };

export function isDesktopLoopbackMcpUrl(url: URL): boolean {
  const hostname = url.hostname.toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' ||
    hostname === '::1' || hostname === '[::1]';
}

export function isPiCustomMcpProviderAvailable(
  provider: McpProvider,
  opts?: { remoteHostId?: string | null },
): boolean {
  if (provider instanceof CustomMcpProvider && provider.supportsApps) return true;
  try {
    const config = provider.toCodexMcpConfig?.({ agentKind: 'pi', workingDir: '', vendorOptions: {} });
    if (config?.type !== 'http') return false;
    const url = new URL(config.url);
    if (!isAllowedRemoteMcpUrl(url)) return false;
    return !(opts?.remoteHostId && isDesktopLoopbackMcpUrl(url));
  } catch {
    return false;
  }
}
