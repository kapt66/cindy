export function isProviderRequestPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const queryIndex = value.indexOf('?');
  const path = queryIndex === -1 ? value : value.slice(0, queryIndex);
  const hasEncodedPathSeparator = /%(?:2f|5c)/i.test(path);
  const hasDotSegment = path
    .split('/')
    .some((segment) => {
      const normalizedDots = segment.replace(/%2e/gi, '.');
      return normalizedDots === '.' || normalizedDots === '..';
    });
  return (
    value.length >= 1
    && value.length <= 2_048
    && value.startsWith('/')
    && !value.startsWith('//')
    && !value.includes('#')
    && !value.includes('\\')
    && !/[^\u0021-\u007e]/.test(value)
    && /^\/[A-Za-z0-9\-._~%!$&()*+,;=:@/?]*$/.test(value)
    && !/%(?![0-9A-Fa-f]{2})/.test(value)
    && !hasEncodedPathSeparator
    && !hasDotSegment
  );
}

export function isLoopbackProviderUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:')
      || url.username
      || url.password
    ) {
      return false;
    }
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true;
    const octets = hostname.split('.');
    return (
      octets.length === 4
      && octets[0] === '127'
      && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
    );
  } catch {
    return false;
  }
}

export function isMekaRemoteLocalProviderUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^\[|\]$|\.+$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0'
      || host === '::' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return true;
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(host);
    if (!mapped) return false;
    const high = Number.parseInt(mapped[1], 16);
    return (high >>> 8) === 127 || (high === 0 && Number.parseInt(mapped[2], 16) === 0);
  } catch {
    return false;
  }
}

export function appendProviderRequestPath(baseUrl: string, requestPath: string): string {
  if (!isProviderRequestPath(requestPath)) {
    throw new TypeError('invalid provider request path');
  }
  const url = new URL(baseUrl);
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username
    || url.password
  ) {
    throw new TypeError('invalid provider base URL');
  }
  const basePath = url.pathname.replace(/\/+$/, '');
  const queryIndex = requestPath.indexOf('?');
  const exactPath = queryIndex === -1 ? requestPath : requestPath.slice(0, queryIndex);
  const exactQuery = queryIndex === -1 ? '' : requestPath.slice(queryIndex + 1);
  const baseQuery = url.search.slice(1);
  url.pathname = `${basePath}${exactPath}`;
  url.search = [baseQuery, exactQuery].filter(Boolean).join('&');
  url.hash = '';
  return url.toString();
}
