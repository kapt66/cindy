import { afterEach, describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  FETCH_SAFE_BIND_MAX_ATTEMPTS,
  FetchSafePortBindError,
  isFetchBlockedPort,
  listenOnFetchSafePort,
} from './fetch-blocked-ports.js';

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        }),
    ),
  );
});

function scriptedServer(ports: number[]): {
  server: Server;
  listenCalls: () => number;
  closedPorts: number[];
} {
  const server = new EventEmitter() as unknown as Server;
  const closedPorts: number[] = [];
  let assigned = 0;
  let current = 0;
  let listening = false;
  server.listen = (() => {
    current = ports[Math.min(assigned, ports.length - 1)];
    assigned += 1;
    listening = true;
    queueMicrotask(() => server.emit('listening'));
    return server;
  }) as Server['listen'];
  server.close = ((callback?: (error?: Error) => void) => {
    if (listening) {
      listening = false;
      closedPorts.push(current);
    }
    queueMicrotask(() => callback?.());
    return server;
  }) as Server['close'];
  server.address = (() =>
    listening ? { address: '127.0.0.1', family: 'IPv4', port: current } : null) as Server['address'];
  return { server, listenCalls: () => assigned, closedPorts };
}

describe('fetch blocked ports', () => {
  it('covers the Fetch-standard bad ports that appear in low dynamic ranges', () => {
    for (const port of [989, 990, 993, 995, 3659, 4045, 4190, 5060, 5061, 6000, 10080,
                        6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697]) {
      expect(isFetchBlockedPort(port), `port ${port} must be blocked`).toBe(true);
    }
    for (const port of [6001, 6063, 6565, 6567, 6670, 6698, 10081, 49152]) {
      expect(isFetchBlockedPort(port), `port ${port} must not be blocked`).toBe(false);
    }
  });

  it('binds a loopback port that fetch can actually use', async () => {
    const server = createServer((_request, response) => response.end('ok'));
    servers.push(server);

    const port = await listenOnFetchSafePort(server);

    expect(port).toBeGreaterThan(0);
    expect(isFetchBlockedPort(port)).toBe(false);
    expect((server.address() as AddressInfo).port).toBe(port);
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });

  it('rebinds when the network stack assigns a Fetch-blocked port and closes the rejected listener', async () => {
    const fake = scriptedServer([6000, 43210]);

    const port = await listenOnFetchSafePort(fake.server);

    expect(port).toBe(43210);
    expect(fake.listenCalls()).toBe(2);
    expect(fake.closedPorts).toEqual([6000]);
    expect((fake.server.address() as AddressInfo).port).toBe(43210);
  });

  it('fails with a structured error instead of handing out a blocked URL when every attempt is bad', async () => {
    const fake = scriptedServer([10080]);

    const error = await listenOnFetchSafePort(fake.server).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(FetchSafePortBindError);
    expect(error).toMatchObject({
      code: 'FETCH_SAFE_PORT_UNAVAILABLE',
      attempts: FETCH_SAFE_BIND_MAX_ATTEMPTS,
      lastPort: 10080,
    });
    expect(FETCH_SAFE_BIND_MAX_ATTEMPTS).toBe(32);
    expect(fake.listenCalls()).toBe(FETCH_SAFE_BIND_MAX_ATTEMPTS);
    expect(fake.closedPorts).toHaveLength(FETCH_SAFE_BIND_MAX_ATTEMPTS);
  });
});
