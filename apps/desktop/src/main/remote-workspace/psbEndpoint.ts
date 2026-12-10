import {
  MEKA_PSB_HOST,
  MEKA_PSB_TEST_HOST,
  readMekaPsbHostOverride,
} from '../cindy-brain/mekaPsbHostOverride.js';
import { PSB_CINDY_API_PREFIX } from '../../shared/psb-remote-workspace.js';

export const PSB_FORMAL_HOST = MEKA_PSB_HOST;

export const PSB_TEST_HOST = MEKA_PSB_TEST_HOST;

export interface PsbEndpoint {
  readonly host: string;
  readonly origin: string;
  readonly testHost: boolean;
}

let cachedEndpoint: PsbEndpoint | null = null;

export function resolvePsbEndpoint(): PsbEndpoint {
  if (cachedEndpoint) return cachedEndpoint;
  const { host } = readMekaPsbHostOverride();
  const effectiveHost = host ?? PSB_FORMAL_HOST;
  cachedEndpoint = {
    host: effectiveHost,
    origin: `https://${effectiveHost}`,
    testHost: host === PSB_TEST_HOST,
  };
  return cachedEndpoint;
}

export function resetPsbEndpointCacheForTest(): void {
  cachedEndpoint = null;
}

export class PsbUrlRejectedError extends Error {
  constructor(
    readonly reason:
      | 'empty'
      | 'too-long'
      | 'unsafe-characters'
      | 'not-absolute-path'
      | 'origin-mismatch'
      | 'path-normalized'
      | 'encoded-separator'
      | 'duplicate-slash'
      | 'not-cindy-namespace',
    readonly path: string,
  ) {
    super(`PSB path rejected (${reason}): ${path.slice(0, 120)}`);
    this.name = 'PsbUrlRejectedError';
  }
}

const PSB_PATH_MAX_LENGTH = 2_048;

const PSB_CINDY_PATH_PREFIX = `${PSB_CINDY_API_PREFIX}/`;

export function resolvePsbUrl(pathname: string): string {
  return resolvePsbPathUrl(pathname).toString();
}

function resolvePsbPathUrl(pathname: string): URL {
  const { origin } = resolvePsbEndpoint();
  if (typeof pathname !== 'string' || pathname.length === 0) {
    throw new PsbUrlRejectedError('empty', String(pathname));
  }
  if (pathname.length > PSB_PATH_MAX_LENGTH) {
    throw new PsbUrlRejectedError('too-long', pathname);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s\\#]/.test(pathname)) {
    throw new PsbUrlRejectedError('unsafe-characters', pathname);
  }
  if (!pathname.startsWith('/')) {
    throw new PsbUrlRejectedError('not-absolute-path', pathname);
  }
  const queryAt = pathname.indexOf('?');
  const rawPath = queryAt >= 0 ? pathname.slice(0, queryAt) : pathname;
  const rawQuery = queryAt >= 0 ? pathname.slice(queryAt) : '';
  let resolved: URL;
  try {
    resolved = new URL(`${rawPath}${rawQuery}`, origin);
  } catch {
    throw new PsbUrlRejectedError('unsafe-characters', pathname);
  }
  if (resolved.origin !== origin) {
    throw new PsbUrlRejectedError('origin-mismatch', pathname);
  }
  if (resolved.pathname !== rawPath) {
    throw new PsbUrlRejectedError('path-normalized', pathname);
  }
  if (/%(?:2e|2f|5c)/i.test(rawPath)) {
    throw new PsbUrlRejectedError('encoded-separator', pathname);
  }
  if (/\/\//.test(rawPath)) {
    throw new PsbUrlRejectedError('duplicate-slash', pathname);
  }
  if (!resolved.pathname.startsWith(PSB_CINDY_PATH_PREFIX)) {
    throw new PsbUrlRejectedError('not-cindy-namespace', pathname);
  }
  return resolved;
}

export function psbHttpUrl(pathname: string): string {
  return resolvePsbUrl(pathname);
}

const PSB_IDENTIFIER_UNSAFE = /[/\\%?#\s\u0000-\u001f\u007f]/;

const PSB_IDENTIFIER_MAX_LENGTH = 256;

export function assertPsbIdentifier(value: string): void {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > PSB_IDENTIFIER_MAX_LENGTH ||
    PSB_IDENTIFIER_UNSAFE.test(value)
  ) {
    throw new PsbUrlRejectedError('unsafe-characters', typeof value === 'string' ? value : String(value));
  }
}

export function psbWebSocketUrl(pathname: string): string {
  const resolved = resolvePsbPathUrl(pathname);
  const { host } = resolvePsbEndpoint();
  return `wss://${host}${resolved.pathname}${resolved.search}`;
}

export function normalizePsbWebUrl(webUrl: string | null | undefined): string | null {
  if (!webUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(webUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const { origin } = resolvePsbEndpoint();
  const base = new URL(origin);
  parsed.protocol = base.protocol;
  parsed.host = base.host;
  return parsed.toString();
}
