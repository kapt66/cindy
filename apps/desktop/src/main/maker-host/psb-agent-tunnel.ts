import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { parsePsbRemoteHostId, type PsbTunnelMode } from '../../shared/psb-remote-workspace.js';
import { getAuthState } from '../authManager.js';
import { getConnectionTokenProvider } from '../cindy-brain/index.js';
import { createLogger } from '../logger.js';
import { createOutboundHttpAgent } from './outbound-fetch.desktop.js';
import {
  getPsbConnectionToken,
  invalidatePsbConnectionToken,
} from '../remote-workspace/psbAuth.js';
import { openPsbTunnel, type PsbTunnelTokenResult } from '../remote-workspace/psbTunnel.js';
import { getPsbSessionStatusStore } from './psb-session-status.js';

const log = createLogger('psb-tunnel');

async function getPsbTunnelToken(): Promise<PsbTunnelTokenResult> {
  const resolved = await getPsbConnectionToken({
    getAuthState,
    tokens: getConnectionTokenProvider(),
  });
  return resolved.ok
    ? { ok: true, token: resolved.token }
    : { ok: false, kind: resolved.kind, reasonKey: resolved.reasonKey, detail: resolved.detail };
}

export async function openPsbAgentTunnel(
  remoteHostId: string,
  mode: PsbTunnelMode,
  opts: { bundleVersion?: string; signal?: AbortSignal } = {},
): Promise<ExecStreamHandle> {
  try {
    return await openPsbTunnel(remoteHostId, {
      mode,
      ...opts,
      getToken: getPsbTunnelToken,
      agentForUrl: (url) => createOutboundHttpAgent(url),
      logger: log,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('[PSB_TUNNEL_AUTH]')) {
      invalidatePsbConnectionToken({
        getAuthState,
        tokens: getConnectionTokenProvider(),
      });
    }
    if (
      error instanceof Error
      && (error.message.startsWith('[PSB_SESSION_STOPPED]')
        || error.message.startsWith('[PSB_SESSION_NOT_FOUND]')
        || error.message.startsWith('[PSB_SESSION_NOT_READY]'))
    ) {
      const psbSessionId = parsePsbRemoteHostId(remoteHostId);
      if (psbSessionId) getPsbSessionStatusStore()?.invalidate(psbSessionId);
    }
    throw error;
  }
}
