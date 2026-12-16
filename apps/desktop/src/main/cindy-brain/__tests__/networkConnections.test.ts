import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { HostNetworkConnections } from '../networkConnections.js';

const { captureSocket } = vi.hoisted(() => ({ captureSocket: vi.fn() }));

vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return { default: class extends EventEmitter {
    static readonly CLOSED = 3;
    readyState = 0;
    constructor() { super(); captureSocket(this); }
    terminate() { this.readyState = 3; this.emit('close', 1006); }
  } };
});

function setup() {
  const connections = new HostNetworkConnections(4);
  const open = connections.openWebSocket('plugin', { url: 'wss://example.test/socket',
    headers: { Authorization: 'Bearer secret-xyz', Cookie: 'sid=fixture-cookie', 'X-Credential': 'opaque-header-secret',
      'X-Ver': '1', 'Accept-Language': 'en' },
    assertCurrent() {},
  });
  return { connections, open, socket: async () => {
    await Promise.resolve();
    return captureSocket.mock.calls[0][0] as EventEmitter;
  } };
}

afterEach(() => vi.clearAllMocks());

it('keeps the connection error contract and retains the original handshake cause', async () => {
  const { connections, open, socket } = setup();
  const cause = new Error('Unexpected server response: 403');
  const checked = expect(open).rejects.toMatchObject({ message: 'NETWORK_WEBSOCKET_FAILED', cause });
  (await socket()).emit('error', cause);
  await checked;
  expect(connections.count('plugin')).toBe(0);
  await connections.disposeAll();
});

it('redacts credentials in socket errors without removing the HTTP status or words', async () => {
  const { connections, open, socket } = setup();
  const ws = await socket();
  ws.emit('open');
  const connectionId = await open;
  ws.emit('error', Object.assign(new Error('HTTP 401 handshake ended secret-xyz fixture-cookie opaque-header-secret'), { code: 'WS_UPGRADE_REJECTED' }));
  const result = await connections.handle('plugin', { op: 'read', connectionId, cursor: 0 });
  expect(result).toMatchObject({ ok: true, events: [{ type: 'error', errorCode: 'NETWORK_WEBSOCKET_FAILED',
    data: 'WS_UPGRADE_REJECTED · HTTP 401 handshake ended [redacted] [redacted] [redacted]' }] });
  await connections.disposeAll();
});
