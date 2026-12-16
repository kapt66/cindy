import { describe, expect, it } from 'vitest';
import { isAllowedRemoteMcpUrl } from '../piMcpTransport.js';

describe('remote Pi MCP URL validation', () => {
  const origin = 'http://psb.example.test:8081';

  it.each([
    ['https://mcp.example.test/stream', undefined, true],
    ['http://127.0.0.1:8081/stream', undefined, true],
    [`${origin}/api/auto-review/mcp`, undefined, false],
    [`${origin}/api/auto-review/mcp`, origin, true],
    [`${origin}/api/auto-review/mcp?probe=1`, origin, false],
    [`${origin}/other`, origin, false],
    ['http://psb.example.test:8082/api/auto-review/mcp', origin, false],
    ['http://user@psb.example.test:8081/api/auto-review/mcp', origin, false],
    ['file:///api/auto-review/mcp', origin, false],
  ] as const)('validates %s against %s', (url, trustedOrigin, expected) => {
    expect(isAllowedRemoteMcpUrl(new URL(url), trustedOrigin)).toBe(expected);
  });
});
