import { EventEmitter } from 'node:events';

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';
import { describe, expect, it } from 'vitest';

import { buildMcprTunnelUrl, openMcprTunnel } from '../mcpr-tunnel';

describe('Meka MCPRouter tunnel', () => {
  it('builds the authenticated agent-tunnel WebSocket URL without inherited query data', () => {
    expect(buildMcprTunnelUrl('https://router.example/base?old=1', 'instance / one')).toBe(
      `wss://router.example/api/project-agent-instances/instance%20%2F%20one/agent-tunnel`
      + `?bundleVersion=${encodeURIComponent(CC_MGR_BUNDLE_VERSION)}`,
    );
    expect(CC_MGR_BUNDLE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    const codexUrl = new URL(
      buildMcprTunnelUrl('https://router.example/base?old=1', 'instance / one', 'codex-appserver'),
    );
    expect(codexUrl.searchParams.get('mode')).toBe('codex-appserver');
    expect(codexUrl.searchParams.get('bundleVersion')).toBe(CC_MGR_BUNDLE_VERSION);
    expect(codexUrl.pathname).toBe(
      '/api/project-agent-instances/instance%20%2F%20one/agent-tunnel',
    );
    expect(codexUrl.searchParams.get('old')).toBeNull();
  });

  it('uses the stored Router session cookie when opening a project instance tunnel', async () => {
    let capturedUrl = '';
    let capturedCookie = '';
    class FakeSocket {
      readyState = 1;
      binaryType?: string;
      private readonly events = new EventEmitter();

      constructor(url: string, options: { headers: Record<string, string> }) {
        capturedUrl = url;
        capturedCookie = options.headers.cookie;
        queueMicrotask(() => this.events.emit('open'));
      }

      send() {}
      close() {}
      terminate() {}
      on(event: string, callback: (...args: unknown[]) => void) {
        this.events.on(event, callback);
        return this;
      }
    }

    const stream = await openMcprTunnel('mcpr:instance-1', {
      getAuth: async () => ({
        baseUrl: 'https://router.example',
        sessionToken: 'session-token',
      }),
      WebSocketCtor: FakeSocket as never,
    });

    expect(capturedUrl).toBe(
      'wss://router.example/api/project-agent-instances/instance-1/agent-tunnel'
      + `?bundleVersion=${encodeURIComponent(CC_MGR_BUNDLE_VERSION)}`,
    );
    expect(capturedCookie).toBe('session=session-token');
    expect(stream).toHaveProperty('onStdoutBytes');
  });

  it('writes the selected version into a Codex data tunnel URL', () => {
    const url = new URL(
      buildMcprTunnelUrl('https://router.example', 'instance-1', 'codex-appserver', '0.0.12'),
    );
    expect(url.searchParams.get('bundleVersion')).toBe('0.0.12');
  });

  it('omits bundleVersion for codex-exec-server and classifies 1011 mode-unsupported closes as MCPR_TUNNEL_MODE_UNSUPPORTED', async () => {
    const url = new URL(
      buildMcprTunnelUrl('https://router.example', 'instance-1', 'codex-exec-server'),
    );
    expect(url.searchParams.get('mode')).toBe('codex-exec-server');
    expect(url.searchParams.get('bundleVersion')).toBeNull();

    for (const reason of ['unsupported agent-tunnel mode: codex-exec-server', 'codex exec-server unsupported on this instance']) {
      class ClosingSocket {
        readyState = 1;
        binaryType?: string;
        private readonly events = new EventEmitter();

        constructor() {
          queueMicrotask(() => this.events.emit('close', 1011, Buffer.from(reason, 'utf8')));
        }

        send() {}
        close() {}
        terminate() {}
        on(event: string, callback: (...args: unknown[]) => void) {
          this.events.on(event, callback);
          return this;
        }
      }

      await expect(
        openMcprTunnel('mcpr:instance-1', {
          mode: 'codex-exec-server',
          getAuth: async () => ({ baseUrl: 'https://router.example', sessionToken: 'tok' }),
          WebSocketCtor: ClosingSocket as never,
        }),
      ).rejects.toThrow('[MCPR_TUNNEL_MODE_UNSUPPORTED]');
    }
  });
});
