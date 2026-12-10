import type { AddressInfo, Server as NetServer } from 'node:net';

export const FETCH_BLOCKED_PORTS = new Set<number>([
  0, 1, 7, 9, 11, 13, 15, 17, 19,
  20, 21, 22, 23, 25, 37, 42, 43,
  53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526,
  530, 531, 532, 540, 548, 554, 556, 563,
  587, 601, 636, 989, 990, 993, 995, 1719,
  1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

export function isFetchBlockedPort(port: number): boolean {
  return FETCH_BLOCKED_PORTS.has(port);
}

export const FETCH_SAFE_BIND_MAX_ATTEMPTS = 32;

export class FetchSafePortBindError extends Error {
  readonly code = 'FETCH_SAFE_PORT_UNAVAILABLE';

  constructor(
    readonly attempts: number,
    readonly lastPort: number,
  ) {
    super(
      `failed to bind a Fetch-safe loopback port after ${attempts} attempts: `
      + `the OS kept assigning Fetch-blocked ports (last assigned port: ${lastPort})`,
    );
    this.name = 'FetchSafePortBindError';
  }
}

export async function listenOnFetchSafePort(
  server: NetServer,
  host = '127.0.0.1',
): Promise<number> {
  let lastPort = 0;
  for (let attempt = 1; attempt <= FETCH_SAFE_BIND_MAX_ATTEMPTS; attempt += 1) {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, host);
    });
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? (address as AddressInfo).port : 0;
    lastPort = port;
    if (port !== 0 && !isFetchBlockedPort(port)) return port;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  throw new FetchSafePortBindError(FETCH_SAFE_BIND_MAX_ATTEMPTS, lastPort);
}
