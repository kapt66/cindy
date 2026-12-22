import { describe, expect, it } from 'vitest';

import { validateGhostManifest } from '../../../shared/ghost.js';
import {
  MEKA_PSB_HOST,
  MEKA_PSB_HOST_ENV,
  MEKA_PSB_TEST_HOST,
  manifestDeclaresMekaPsbHost,
  readMekaPsbHostOverride,
  resolveMekaPsbHostOverride,
  rewriteMekaPsbHost,
  withMekaPsbHostDeclarations,
} from '../mekaPsbHostOverride.js';

function psbAuthorManifest(
  overrides: {
    hosts?: string[];
    secrets?: unknown[];
  } = {},
): Record<string, unknown> {
  return {
    schemaVersion: 2,
    id: 'meka-submit',
    name: 'Meka Submit',
    version: '0.12.5',
    entry: 'main.js',
    slots: ['tool', 'network'],
    tools: [{ name: 'submit_task', description: 'Submit a task to PSB' }],
    network: {
      hosts: overrides.hosts ?? [MEKA_PSB_HOST],
      secrets:
        overrides.secrets ??
        [
          {
            key: 'cindy_identity',
            label: 'Cindy Enterprise Identity',
            source: 'oidc-token',
            inject: {
              header: 'Authorization',
              format: 'Bearer {value}',
              hosts: [MEKA_PSB_HOST],
            },
          },
        ],
    },
  };
}

describe('CINDY_MEKA_PSB_HOST whitelist', () => {
  it('只接受测试主机；正式主机等于没开；其它值一律拒绝', () => {
    expect(resolveMekaPsbHostOverride(undefined)).toEqual({ kind: 'off' });
    expect(resolveMekaPsbHostOverride('')).toEqual({ kind: 'off' });
    expect(resolveMekaPsbHostOverride('   ')).toEqual({ kind: 'off' });
    expect(resolveMekaPsbHostOverride(MEKA_PSB_TEST_HOST)).toEqual({
      kind: 'test',
      host: MEKA_PSB_TEST_HOST,
    });
    expect(resolveMekaPsbHostOverride(`  ${MEKA_PSB_TEST_HOST.toUpperCase()}  `)).toEqual({
      kind: 'test',
      host: MEKA_PSB_TEST_HOST,
    });
    expect(resolveMekaPsbHostOverride(MEKA_PSB_HOST)).toEqual({ kind: 'formal' });
    for (const value of [
      'evil.example',
      'mekabot-test.meka.pawdy.fun.evil.example',
      `https://${MEKA_PSB_TEST_HOST}`,
      `*.${MEKA_PSB_TEST_HOST}`,
      'mekabot-test.meka.pawdy.fun:8443',
    ]) {
      expect(resolveMekaPsbHostOverride(value)).toEqual({ kind: 'rejected', value });
    }
  });

  it('启动期读到的生效主机只在白名单测试主机时为非 null', () => {
    expect(readMekaPsbHostOverride({})).toEqual({ host: null, resolution: { kind: 'off' } });
    expect(readMekaPsbHostOverride({ [MEKA_PSB_HOST_ENV]: MEKA_PSB_TEST_HOST }).host).toBe(
      MEKA_PSB_TEST_HOST,
    );
    expect(readMekaPsbHostOverride({ [MEKA_PSB_HOST_ENV]: MEKA_PSB_HOST }).host).toBeNull();
    expect(readMekaPsbHostOverride({ [MEKA_PSB_HOST_ENV]: 'evil.example' }).host).toBeNull();
  });
});

describe('rewriteMekaPsbHost', () => {
  it('只改写逐字匹配正式 PSB 主机的 HTTPS 默认端口请求，协议/端口/路径/参数保留', () => {
    const formal = new URL('https://mekabot.meka.pawdy.fun/api/task/submit?debug=1#frag');
    const rewritten = rewriteMekaPsbHost(formal, MEKA_PSB_TEST_HOST);
    expect(rewritten).not.toBe(formal);
    expect(rewritten.toString()).toBe(
      `https://${MEKA_PSB_TEST_HOST}/api/task/submit?debug=1#frag`,
    );
    expect(formal.hostname).toBe(MEKA_PSB_HOST);
  });

  it('未开覆盖、其它 host、自定义端口与明文 HTTP 一律原样返回同一实例', () => {
    const otherHost = new URL('https://api.example.com/x');
    expect(rewriteMekaPsbHost(otherHost, MEKA_PSB_TEST_HOST)).toBe(otherHost);
    const formal = new URL('https://mekabot.meka.pawdy.fun/x');
    expect(rewriteMekaPsbHost(formal, null)).toBe(formal);
    for (const raw of [
      'https://mekabot.meka.pawdy.fun:8443/x',
      'http://mekabot.meka.pawdy.fun/x',
      'https://mekabot.meka.pawdy.fun.evil.example/x',
      'https://cluster.mekabot.meka.pawdy.fun/x',
    ]) {
      const target = new URL(raw);
      expect(rewriteMekaPsbHost(target, MEKA_PSB_TEST_HOST)).toBe(target);
    }
  });
});

describe('manifestDeclaresMekaPsbHost', () => {
  it('逐字与 origin 两种声明都算声明，其它 host 不算', () => {
    expect(manifestDeclaresMekaPsbHost([MEKA_PSB_TEST_HOST], MEKA_PSB_TEST_HOST)).toBe(true);
    expect(
      manifestDeclaresMekaPsbHost([`https://${MEKA_PSB_TEST_HOST}`], MEKA_PSB_TEST_HOST),
    ).toBe(true);
    expect(manifestDeclaresMekaPsbHost([MEKA_PSB_HOST], MEKA_PSB_TEST_HOST)).toBe(false);
    expect(manifestDeclaresMekaPsbHost([MEKA_PSB_TEST_HOST], null)).toBe(false);
  });
});

describe('withMekaPsbHostDeclarations', () => {
  it('给声明了正式 PSB 主机的派生清单追加测试主机，正式主机保留，源数据不被原地修改', () => {
    const source = psbAuthorManifest();
    const sourceSnapshot = structuredClone(source);

    const patch = withMekaPsbHostDeclarations(source, MEKA_PSB_TEST_HOST);

    expect(patch).not.toBeNull();
    const network = patch!.manifest.network as {
      hosts: string[];
      secrets: Array<{ inject: { hosts: string[] } }>;
    };
    expect(network.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    expect(network.secrets[0]!.inject.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    expect(patch!.addedHosts).toEqual([MEKA_PSB_TEST_HOST]);
    expect(patch!.addedInjectHosts).toBe(1);

    expect(source).toEqual(sourceSnapshot);
    expect(patch!.manifest).not.toBe(source);
    expect(network).not.toBe(source.network);
    expect(network.hosts).not.toBe((source.network as { hosts: string[] }).hosts);
    expect(network.secrets[0]).not.toBe((source.network as { secrets: unknown[] }).secrets[0]);
  });

  it('补完声明的派生清单仍通过严格 manifest 校验（inject.hosts 必须逐字取自 network.hosts）', () => {
    const patch = withMekaPsbHostDeclarations(psbAuthorManifest(), MEKA_PSB_TEST_HOST);
    expect(patch).not.toBeNull();
    const validated = validateGhostManifest(patch!.manifest);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.manifest.network?.hosts).toEqual([MEKA_PSB_HOST, MEKA_PSB_TEST_HOST]);
    const inject = validated.manifest.network?.secrets?.[0]?.inject;
    expect(Array.isArray(inject)).toBe(false);
    if (!inject || Array.isArray(inject)) return;
    expect(inject.hosts).toEqual([
      MEKA_PSB_HOST,
      MEKA_PSB_TEST_HOST,
    ]);
  });

  it('未开覆盖、非 PSB 插件、已声明过与 gh-cli 凭证都不改', () => {
    expect(withMekaPsbHostDeclarations(psbAuthorManifest(), null)).toBeNull();
    expect(
      withMekaPsbHostDeclarations(psbAuthorManifest({ hosts: ['api.example.com'] }), MEKA_PSB_TEST_HOST),
    ).toBeNull();
    const already = withMekaPsbHostDeclarations(
      psbAuthorManifest({ hosts: [MEKA_PSB_HOST, MEKA_PSB_TEST_HOST] }),
      MEKA_PSB_TEST_HOST,
    );
    expect(already?.addedHosts).toEqual([]);
    expect(already?.addedInjectHosts).toBe(1);
    const withGhCli = withMekaPsbHostDeclarations(
      psbAuthorManifest({
        secrets: [
          {
            key: 'gh',
            label: 'GitHub',
            source: 'gh-cli',
            inject: {
              header: 'Authorization',
              format: 'Bearer {value}',
              hosts: ['api.github.com'],
            },
          },
        ],
      }),
      MEKA_PSB_TEST_HOST,
    );
    expect(withGhCli?.manifest.network).toMatchObject({
      secrets: [{ inject: { hosts: ['api.github.com'] } }],
    });
    const once = withMekaPsbHostDeclarations(psbAuthorManifest(), MEKA_PSB_TEST_HOST)!;
    expect(withMekaPsbHostDeclarations(once.manifest, MEKA_PSB_TEST_HOST)).toBeNull();
  });
});
