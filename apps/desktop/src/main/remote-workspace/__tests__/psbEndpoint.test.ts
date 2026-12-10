import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  PSB_FORMAL_HOST,
  PSB_TEST_HOST,
  assertPsbIdentifier,
  normalizePsbWebUrl,
  psbHttpUrl,
  psbWebSocketUrl,
  PsbUrlRejectedError,
  resetPsbEndpointCacheForTest,
  resolvePsbEndpoint,
  resolvePsbUrl,
} from '../psbEndpoint';

const ENV_KEY = 'CINDY_MEKA_PSB_HOST';
const original = process.env[ENV_KEY];

describe('psbEndpoint 站点根解析', () => {
  beforeEach(() => {
    delete process.env[ENV_KEY];
    resetPsbEndpointCacheForTest();
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = original;
    resetPsbEndpointCacheForTest();
  });

  it('未设置覆盖时使用正式部署，HTTP 与 WS 都不降级到明文', () => {
    expect(resolvePsbEndpoint()).toEqual({
      host: PSB_FORMAL_HOST,
      origin: `https://${PSB_FORMAL_HOST}`,
      testHost: false,
    });
    expect(psbHttpUrl('/api/cindy/remote/workspaces')).toBe(
      `https://${PSB_FORMAL_HOST}/api/cindy/remote/workspaces`,
    );
    expect(psbWebSocketUrl('/api/cindy/remote/sessions/s1/stream')).toBe(
      `wss://${PSB_FORMAL_HOST}/api/cindy/remote/sessions/s1/stream`,
    );
  });

  it('设置测试主机覆盖后，HTTP 与 WS 一起改道', () => {
    process.env[ENV_KEY] = PSB_TEST_HOST;
    resetPsbEndpointCacheForTest();

    expect(resolvePsbEndpoint()).toMatchObject({ host: PSB_TEST_HOST, testHost: true });
    expect(psbHttpUrl('/api/cindy/remote/workspaces')).toBe(
      `https://${PSB_TEST_HOST}/api/cindy/remote/workspaces`,
    );
    expect(psbWebSocketUrl('/api/cindy/remote/sessions/s1/stream')).toBe(
      `wss://${PSB_TEST_HOST}/api/cindy/remote/sessions/s1/stream`,
    );
  });

  it('白名单之外的主机名被忽略，仍然落在正式部署', () => {
    process.env[ENV_KEY] = 'evil.example.com';
    resetPsbEndpointCacheForTest();

    expect(resolvePsbEndpoint()).toMatchObject({ host: PSB_FORMAL_HOST, testHost: false });
    expect(psbHttpUrl('/api/cindy/remote/clients')).toBe(
      `https://${PSB_FORMAL_HOST}/api/cindy/remote/clients`,
    );
  });

  it('PSB 下发的网页地址只替换协议与主机，路径与查询保持 PSB 的事实', () => {
    process.env[ENV_KEY] = PSB_TEST_HOST;
    resetPsbEndpointCacheForTest();

    expect(
      normalizePsbWebUrl(`https://${PSB_FORMAL_HOST}/remote/workspaces/ws-1/sessions?tab=agent`),
    ).toBe(`https://${PSB_TEST_HOST}/remote/workspaces/ws-1/sessions?tab=agent`);
    expect(normalizePsbWebUrl(null)).toBeNull();
    expect(normalizePsbWebUrl('not a url')).toBeNull();
    expect(normalizePsbWebUrl('file:///etc/passwd')).toBeNull();
  });
});

describe('resolvePsbUrl：归一化后的固定来源判定', () => {
  beforeEach(() => {
    delete process.env[ENV_KEY];
    resetPsbEndpointCacheForTest();
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = original;
    resetPsbEndpointCacheForTest();
  });

  it('合法 Cindy 命名空间路径（含 query）解析到当前站点的绝对地址', () => {
    expect(resolvePsbUrl('/api/cindy/remote/workspaces/ws-1/vcs?project=1')).toBe(
      `https://${PSB_FORMAL_HOST}/api/cindy/remote/workspaces/ws-1/vcs?project=1`,
    );
  });

  it('encoded dot（%2e%2e / %2E%2E）与字面 .. 一律拒绝（URL 归一化会越界）', () => {
    for (const path of [
      '/api/cindy/remote/workspaces/ws-1/%2e%2e/%2e%2e/evil',
      '/api/cindy/remote/workspaces/ws-1/%2E%2E/evil',
      '/api/cindy/remote/workspaces/ws-1/../evil',
    ]) {
      expect(() => resolvePsbUrl(path), path).toThrow(PsbUrlRejectedError);
      expect(() => resolvePsbUrl(path)).toThrow(/path-normalized/);
    }
  });

  it('跨 origin / 协议相对 / 片段 / 反斜杠 / 空白 / 非 Cindy 命名空间拒绝', () => {
    for (const path of [
      `https://evil.example/api/cindy/remote/workspaces`,
      '//evil.example/api/cindy/remote/workspaces',
      '/api/cindy/remote/workspaces#frag',
      '/api/cindy/remote/workspaces\\evil',
      '/api/cindy/remote/workspaces ws',
      '/api/remote/workspaces',
      'api/cindy/remote/workspaces',
    ]) {
      expect(() => resolvePsbUrl(path), path).toThrow(PsbUrlRejectedError);
    }
  });

  it('编码的点段 / 编码分隔符 / 连续 // 一律拒绝（URL 归一化看不出，落地端会二次解码）', () => {
    for (const path of [
      '/api/cindy/remote/workspaces/x/%2e%2e%2f%2e%2e%2fevil',
      '/api/cindy/remote/workspaces/x/%2E%2E%2Fevil',
      '/api/cindy/remote/workspaces/x/%2fevil',
      '/api/cindy/remote/workspaces/x/..%2f..%2fevil',
      '/api/cindy/remote/workspaces%5c..%5cevil',
    ]) {
      expect(() => resolvePsbUrl(path), path).toThrow(PsbUrlRejectedError);
      expect(() => resolvePsbUrl(path), path).toThrow(/encoded-separator/);
    }

    for (const path of [
      '/api/cindy/remote//workspaces',
      '/api/cindy/remote/workspaces//ws-1/vcs',
    ]) {
      expect(() => resolvePsbUrl(path), path).toThrow(PsbUrlRejectedError);
      expect(() => resolvePsbUrl(path), path).toThrow(/duplicate-slash/);
    }

    expect(
      resolvePsbUrl('/api/cindy/remote/workspaces/ws-1/vcs?path=%2Ftmp%2Fcheckout'),
    ).toBe(`https://${PSB_FORMAL_HOST}/api/cindy/remote/workspaces/ws-1/vcs?path=%2Ftmp%2Fcheckout`);
  });

  it('会被拼进路径的会话 id 在编进 URL 之前就按同一判据拒绝（编码分隔符不扩大防线）', () => {
    for (const value of ['', 'sess 1', 'sess/1', 'sess\\1', 'sess%2F1', 'sess?x=1', 'sess#1', 'a'.repeat(257)]) {
      expect(() => assertPsbIdentifier(value), value).toThrow(PsbUrlRejectedError);
    }
    for (const value of ['9f1c2d3e-4b5a-4c6d-8e7f-0123456789ab', 'desktop-1', 'sess-1_2.a']) {
      expect(() => assertPsbIdentifier(value), value).not.toThrow();
    }
  });
});
