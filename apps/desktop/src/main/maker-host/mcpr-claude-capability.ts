import { closeCcMgrStream, negotiateCcMgrBundle } from './cc-mgr-bundle-negotiation.js';
import { openMcprTunnel } from './mcpr-tunnel.js';

const PROBE_TIMEOUT_MS = 15_000;

export async function probeRemoteClaudeCapability(instanceId: string): Promise<void> {
  const { stream, client } = await negotiateCcMgrBundle({
    openStream: (bundleVersion, signal) => openMcprTunnel(`mcpr:${instanceId}`, { bundleVersion, signal }),
    rpc: { clientId: 'cindy-meka-remote-claude-probe' },
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  client.dispose();
  closeCcMgrStream(stream);
}
