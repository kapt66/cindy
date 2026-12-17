import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export const MCP_HTTP_PROXY_OPEN = 'mcp/proxy/open';
export const MCP_HTTP_PROXY_REQUEST = 'mcp/proxy/request';
export const MCP_HTTP_LIMIT = 4 * 1024 * 1024;

const REQUEST_HEADERS = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version'] as const;
const RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'mcp-protocol-version'] as const;
const NAME = /^[a-zA-Z0-9_-]{1,128}$/u;

export interface McpHttpRequest {
  name: string;
  instance?: string;
  method: 'POST' | 'DELETE';
  headers: Record<string, string>;
  body: string;
}

export interface McpHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface McpHttpEndpoint {
  origin: string;
  token: string;
}

export function isMcpProxyName(value: string): boolean {
  return NAME.test(value);
}

export function pickMcpRequestHeaders(headers: Record<string, unknown>): Record<string, string> {
  return pickHeaders(headers, REQUEST_HEADERS);
}

export function pickMcpResponseHeaders(headers: Record<string, unknown>): Record<string, string> {
  return pickHeaders(headers, RESPONSE_HEADERS);
}

function pickHeaders(headers: Record<string, unknown>, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.flatMap((name) => {
    const value = headers[name];
    return typeof value === 'string' && value.length <= 512 && /^[\x20-\x7e]*$/u.test(value) ? [[name, value]] : [];
  }));
}

export async function readMcpHttpBody(stream: AsyncIterable<Uint8Array | string>): Promise<string> {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const value of stream) {
    const chunk = Buffer.from(value);
    length += chunk.length;
    if (length > MCP_HTTP_LIMIT) throw new Error('MCP_HTTP_BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length).toString('utf8');
}

function authorized(request: IncomingMessage, token: Buffer): boolean {
  const value = Buffer.from(request.headers.authorization ?? '', 'utf8');
  return value.length === token.length && timingSafeEqual(value, token);
}

export async function startReverseMcpHttpProxy(
  forward: (request: McpHttpRequest) => Promise<McpHttpResponse>,
): Promise<McpHttpEndpoint & { close(): void }> {
  const token = randomBytes(32).toString('hex');
  const authorization = Buffer.from('Bearer ' + token);
  let active = 0;
  let origin = '';
  const http = createServer({ maxHeaderSize: 8192, requestTimeout: 30_000 }, async (req, res) => {
    const host = origin.slice('http://'.length);
    if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== origin) || !authorized(req, authorization)) {
      res.writeHead(403).end();
      return;
    }
    const route = /^\/mcp\/([a-zA-Z0-9_-]{1,128})(?:\?instance=([a-zA-Z0-9_-]{1,128}))?$/u.exec(req.url ?? '');
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST' && req.method !== 'DELETE') {
      res.writeHead(405, { allow: 'POST, DELETE' }).end();
      return;
    }
    if (active >= 16) {
      res.writeHead(503).end();
      return;
    }
    active++;
    try {
      const body = await readMcpHttpBody(req);
      const result = await forward({
        name: route[1]!, ...(route[2] ? { instance: route[2] } : {}),
        method: req.method, headers: pickMcpRequestHeaders(req.headers), body,
      });
      if (!Number.isInteger(result.status) || result.status < 200 || result.status > 599 ||
        typeof result.body !== 'string' || Buffer.byteLength(result.body) > MCP_HTTP_LIMIT) {
        throw new Error('MCP_HTTP_INVALID_RESPONSE');
      }
      res.writeHead(result.status, pickMcpResponseHeaders(result.headers)).end(result.body);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === 'MCP_HTTP_BODY_TOO_LARGE';
      if (!res.headersSent) res.writeHead(tooLarge ? 413 : 502);
      res.end();
    } finally {
      active--;
    }
  });
  http.maxConnections = 32;
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  const bound = http.address();
  if (!bound || typeof bound === 'string') {
    http.close();
    throw new Error('MCP_HTTP_BIND_FAILED');
  }
  origin = 'http://127.0.0.1:' + bound.port;
  return { origin, token, close() { http.close(); http.closeAllConnections(); } };
}

