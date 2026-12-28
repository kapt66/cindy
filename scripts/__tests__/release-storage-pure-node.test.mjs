import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MekaReleaseStorage,
  PURE_NODE_RELEASE_STORAGE,
  buildS3RequestTarget,
  decodeXmlEntities,
  signAwsV4Request,
} from '../../apps/desktop/scripts/ci/release-storage.mjs';
import {
  LAZY_TAR_ARCHIVE,
  createDeterministicTarGz,
} from '../../tools/shared/dir-dist-archive.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function baseConfig(overrides = {}) {
  return {
    endpoint: 'https://rustfs.example.com:9000/s3-prefix',
    bucket: 'releases',
    prefix: 'cindy-meka',
    region: 'us-east-1',
    cdnBase: 'https://cdn.example.com/cindy-meka',
    forcePathStyle: true,
    credentials: {
      accessKeyId: 'AKIAEXAMPLE123',
      secretAccessKey: 'secret-key-example-456',
    },
    ...overrides,
  };
}

test('explicit pure-Node capability markers are exported', () => {
  assert.equal(PURE_NODE_RELEASE_STORAGE, true);
  assert.equal(LAZY_TAR_ARCHIVE, true);
});

test('decodeXmlEntities decodes named and numeric entities in a single pass without double-unescaping', () => {
  assert.equal(
    decodeXmlEntities('a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&#38;&#x26;&amp;lt;'),
    'a&b<c>"d"\'e&&&lt;',
  );
});

test('buildS3RequestTarget and signAwsV4Request handle path-style, virtual-host, non-root paths, ports, and sessionToken', () => {
  const fixedNow = new Date('2026-12-28T08:30:00.000Z');

  const pathStyle = signAwsV4Request({
    method: 'GET',
    config: baseConfig(),
    fullObjectKey: 'cindy-meka/app/win32-x64/cindy-meka-1.0.0 (1).exe',
    queryParams: [
      ['prefix', 'cindy-meka/app/'],
      ['list-type', '2'],
      ['continuation-token', 'tok+1&2=3'],
    ],
    now: fixedNow,
  });
  assert.equal(
    pathStyle.url,
    'https://rustfs.example.com:9000/s3-prefix/releases/cindy-meka/app/win32-x64/cindy-meka-1.0.0%20%281%29.exe' +
      '?continuation-token=tok%2B1%262%3D3&list-type=2&prefix=cindy-meka%2Fapp%2F',
  );
  assert.equal(pathStyle.host, 'rustfs.example.com:9000');
  assert.equal(
    pathStyle.canonicalQueryString,
    'continuation-token=tok%2B1%262%3D3&list-type=2&prefix=cindy-meka%2Fapp%2F',
  );
  assert.equal(pathStyle.signedHeaders, 'host;x-amz-content-sha256;x-amz-date');
  assert.match(
    pathStyle.headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123\/20261228\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
  );

  const expectedSig = (() => {
    const hmac = (k, d) => crypto.createHmac('sha256', k).update(d, 'utf8').digest();
    const sts = [
      'AWS4-HMAC-SHA256',
      '20261228T083000Z',
      '20261228/us-east-1/s3/aws4_request',
      crypto.createHash('sha256').update(pathStyle.canonicalRequest, 'utf8').digest('hex'),
    ].join('\n');
    const kDate = hmac('AWS4secret-key-example-456', '20261228');
    const kRegion = hmac(kDate, 'us-east-1');
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    return crypto.createHmac('sha256', kSigning).update(sts, 'utf8').digest('hex');
  })();
  assert.ok(pathStyle.headers.authorization.endsWith(`Signature=${expectedSig}`));

  const virtualHost = signAwsV4Request({
    method: 'HEAD',
    config: baseConfig({
      forcePathStyle: false,
      credentials: {
        accessKeyId: 'AKIAEXAMPLE123',
        secretAccessKey: 'secret-key-example-456',
        sessionToken: 'temp-session-token-xyz',
      },
    }),
    fullObjectKey: 'cindy-meka/manifest-win32-x64.json',
    now: fixedNow,
  });
  assert.equal(
    virtualHost.url,
    'https://releases.rustfs.example.com:9000/s3-prefix/cindy-meka/manifest-win32-x64.json',
  );
  assert.equal(virtualHost.host, 'releases.rustfs.example.com:9000');
  assert.equal(virtualHost.headers['x-amz-security-token'], 'temp-session-token-xyz');
  assert.equal(
    virtualHost.signedHeaders,
    'host;x-amz-content-sha256;x-amz-date;x-amz-security-token',
  );
  assert.match(virtualHost.canonicalRequest, /\nhost:releases\.rustfs\.example\.com:9000\n/);
  assert.match(virtualHost.canonicalRequest, /\nx-amz-security-token:temp-session-token-xyz\n/);

  const defaultPortTarget = buildS3RequestTarget(
    baseConfig({ endpoint: 'https://rustfs.example.com:443/', forcePathStyle: false }),
    'cindy-meka/manifest.json',
  );
  assert.equal(defaultPortTarget.host, 'releases.rustfs.example.com');
  assert.equal(defaultPortTarget.url, 'https://releases.rustfs.example.com/cindy-meka/manifest.json');

  assert.throws(
    () =>
      buildS3RequestTarget(
        baseConfig({ bucket: 'bad.bucket.name', forcePathStyle: false }),
        'cindy-meka/manifest.json',
      ),
    /forcePathStyle=false/,
  );
  assert.throws(
    () =>
      buildS3RequestTarget(
        baseConfig({ bucket: 'Bad_Bucket', forcePathStyle: false }),
        'cindy-meka/manifest.json',
      ),
    /forcePathStyle=false/,
  );
});

test('MekaReleaseStorage pure-Node head, getText, download, putText, deleteObject, and paginated XML listKeys', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    requests.push({ url, method: init.method, headers: init.headers, body: init.body });

    if (init.method === 'HEAD' && url.endsWith('/missing.json')) {
      return new Response(null, { status: 404 });
    }
    if (init.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'content-length': '42',
          etag: '"abc123"',
          'last-modified': 'Mon, 28 Dec 2026 08:00:00 GMT',
          'X-Amz-Meta-Sha256': 'a'.repeat(64),
          'X-Amz-Meta-Version': '1.2.3',
        },
      });
    }
    if (init.method === 'PUT') {
      return new Response(null, { status: 200 });
    }
    if (init.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    if (init.method === 'GET' && url.includes('list-type=2')) {
      if (!url.includes('continuation-token=')) {
        return new Response(
          [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<ListBucketResult>',
            '  <IsTruncated>true</IsTruncated>',
            '  <NextContinuationToken>tok&amp;page=2&lt;next&gt;</NextContinuationToken>',
            '  <Contents><Key>cindy-meka/app/win32-x64/a&amp;b.exe</Key></Contents>',
            '</ListBucketResult>',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'application/xml' } },
        );
      }
      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get('continuation-token'), 'tok&page=2<next>');
      assert.equal(
        parsed.search.slice(1),
        'continuation-token=tok%26page%3D2%3Cnext%3E&list-type=2&prefix=cindy-meka%2Fapp%2Fwin32-x64',
      );
      return new Response(
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<ListBucketResult>',
          '  <IsTruncated>false</IsTruncated>',
          '  <Contents><Key>cindy-meka/app/win32-x64/c&#38;d&#x27;e.exe</Key></Contents>',
          '</ListBucketResult>',
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'application/xml' } },
      );
    }
    if (init.method === 'GET') {
      return new Response('{"version":"1.2.3"}\n', { status: 200 });
    }
    throw new Error(`unexpected request: ${init.method} ${url}`);
  };

  const storage = new MekaReleaseStorage(baseConfig(), null, {
    fetchImpl,
    sleepImpl: async () => {},
  });

  assert.equal(await storage.head('missing.json'), null);
  const head = await storage.head('manifest-win32-x64.json');
  assert.equal(head.key, 'cindy-meka/manifest-win32-x64.json');
  assert.equal(head.size, 42);
  assert.equal(head.etag, '"abc123"');
  assert.deepEqual(head.metadata, { sha256: 'a'.repeat(64), version: '1.2.3' });

  assert.equal(await storage.getText('manifest-win32-x64.json'), '{"version":"1.2.3"}\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-storage-download-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const downloadPath = path.join(tmpDir, 'downloaded.json');
  await storage.download('manifest-win32-x64.json', downloadPath);
  assert.equal(fs.readFileSync(downloadPath, 'utf8'), '{"version":"1.2.3"}\n');

  await storage.putText('manifest-win32-x64-canary.json', '{"ok":true}\n', {
    metadata: { Version: '1.2.3', resetToStable: 'true' },
  });
  const putReq = requests.find((r) => r.method === 'PUT');
  assert.equal(putReq.headers['x-amz-meta-version'], '1.2.3');
  assert.equal(putReq.headers['x-amz-meta-resettostable'], 'true');
  assert.equal(putReq.headers['cache-control'], 'no-store, max-age=0');

  await storage.deleteObject('app/win32-x64/old.exe');
  assert.ok(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/cindy-meka/app/win32-x64/old.exe')));

  const keys = await storage.listKeys('app/win32-x64');
  assert.deepEqual(keys, ['app/win32-x64/a&b.exe', "app/win32-x64/c&d'e.exe"]);
});

test('MekaReleaseStorage pure-Node retries 5xx and network errors, fails fast on 403, and rejects truncated XML without token', async () => {
  const sleeps = [];
  let attempts = 0;
  const flakyStorage = new MekaReleaseStorage(baseConfig(), null, {
    sleepImpl: async (ms) => sleeps.push(ms),
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('socket reset');
      if (attempts === 2) return new Response('service unavailable', { status: 503 });
      return new Response('ok', { status: 200 });
    },
  });
  assert.equal(await flakyStorage.getText('manifest.json'), 'ok');
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [250, 500]);

  let forbiddenAttempts = 0;
  const forbiddenStorage = new MekaReleaseStorage(baseConfig(), null, {
    sleepImpl: async () => {
      throw new Error('403 must not retry');
    },
    fetchImpl: async () => {
      forbiddenAttempts += 1;
      return new Response('AccessDenied', { status: 403 });
    },
  });
  await assert.rejects(() => forbiddenStorage.getText('manifest.json'), /HTTP 403/);
  assert.equal(forbiddenAttempts, 1);

  const badListStorage = new MekaReleaseStorage(baseConfig(), null, {
    fetchImpl: async () =>
      new Response('<ListBucketResult><IsTruncated>true</IsTruncated></ListBucketResult>', {
        status: 200,
      }),
  });
  await assert.rejects(
    () => badListStorage.listKeys('app/win32-x64'),
    /缺少 continuation token/,
  );
});

test('MekaReleaseStorage accepts custom mock client without endpoint or credentials', async () => {
  const seen = [];
  const storage = new MekaReleaseStorage(
    { bucket: 'releases', prefix: 'cindy-meka' },
    {
      async send(command) {
        seen.push(command);
        if (command.name === 'HeadObjectCommand') {
          return { ContentLength: 10, Metadata: { sha256: 'b'.repeat(64) } };
        }
        return {};
      },
    },
  );
  const head = await storage.head('manifest-win32-x64.json');
  assert.equal(head.size, 10);
  assert.equal(seen[0].input.Bucket, 'releases');
  assert.equal(seen[0].input.Key, 'cindy-meka/manifest-win32-x64.json');
  await storage.putText('manifest-win32-x64.json', '{}');
  assert.equal(seen[1].input.Key, 'cindy-meka/manifest-win32-x64.json');
});

test('dir-dist-archive lazy-loads tar and still builds deterministic tar.gz archives', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-lazy-tar-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const srcDir = path.join(tmpDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'hello.txt'), 'hello\n');
  const outPath = path.join(tmpDir, 'out.tar.gz');
  await createDeterministicTarGz(srcDir, outPath);
  assert.ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 0);
});

test('promote, rollback, reset-canary, release-storage, and dir-dist-archive load with zero node_modules', (t) => {
  const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-pure-node-isolated-'));
  t.after(() => fs.rmSync(isolatedRoot, { recursive: true, force: true }));

  assert.equal(fs.existsSync(path.join(isolatedRoot, 'node_modules')), false);

  const requiredFiles = [
    'apps/desktop/scripts/ci/lib.mjs',
    'apps/desktop/scripts/ci/package-lib.mjs',
    'apps/desktop/scripts/ci/release-lib.mjs',
    'apps/desktop/scripts/ci/release-regions.mjs',
    'apps/desktop/scripts/ci/release-storage.mjs',
    'apps/desktop/scripts/ci/reset-canary-lib.mjs',
    'apps/desktop/scripts/ci/runtime-release.mjs',
    'apps/desktop/scripts/promote-desktop.mjs',
    'apps/desktop/scripts/reset-canary-desktop.mjs',
    'apps/desktop/scripts/rollback-desktop.mjs',
    'apps/remote-daemon/scripts/release-digest.mjs',
    'scripts/shared/oss.mjs',
    'scripts/shared/release-env.mjs',
    'tools/codex-package/update.mjs',
    'tools/pi/update.mjs',
    'tools/shared/dir-dist-archive.mjs',
    'tools/shared/dir-dist-manifest.mjs',
    'tools/shared/fetch-with-timeout.mjs',
    'tools/shared/github-release-pin.mjs',
    'tools/shared/pinned-archive-cache.mjs',
    'tools/shared/rename-with-retry.mjs',
    'tools/shared/runtime-install-error.mjs',
    'tools/shared/verify-sha256.mjs',
  ];

  for (const rel of requiredFiles) {
    const dest = path.join(isolatedRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), dest);
  }

  const hookPath = path.join(isolatedRoot, 'no-bare-imports-hook.mjs');
  fs.writeFileSync(
    hookPath,
    [
      "import module from 'node:module';",
      'const isAllowed = (specifier) =>',
      "  specifier.startsWith('node:') ||",
      "  specifier.startsWith('./') ||",
      "  specifier.startsWith('../') ||",
      "  specifier.startsWith('/') ||",
      "  specifier.startsWith('file://') ||",
      '  /^[A-Za-z]:[\\\\/]/.test(specifier);',
      'const resolve = (specifier, context, nextResolve) => {',
      '  if (!isAllowed(specifier)) {',
      '    throw new Error(`Blocked bare package import: ${specifier}`);',
      '  }',
      '  return nextResolve(specifier, context);',
      '};',
      "if (typeof module.registerHooks === 'function') {",
      '  module.registerHooks({ resolve });',
      '} else {',
      "  const hookSource = `export async function resolve(specifier, context, nextResolve) { if (!(${isAllowed.toString()})(specifier)) { throw new Error('Blocked bare package import: ' + specifier); } return nextResolve(specifier, context); }`;",
      "  module.register(`data:text/javascript;base64,${Buffer.from(hookSource).toString('base64')}`);",
      '}',
    ].join('\n'),
  );

  const negativeControl = spawnSync(
    process.execPath,
    ['--import', './no-bare-imports-hook.mjs', '--input-type=module', '-e', "await import('tar');"],
    { cwd: isolatedRoot, encoding: 'utf8' },
  );
  assert.notEqual(negativeControl.status, 0);
  assert.match(negativeControl.stderr, /Blocked bare package import: tar/);

  const probe = spawnSync(
    process.execPath,
    [
      '--import',
      './no-bare-imports-hook.mjs',
      '--input-type=module',
      '-e',
      [
        "const storage = await import('./apps/desktop/scripts/ci/release-storage.mjs');",
        "const archive = await import('./tools/shared/dir-dist-archive.mjs');",
        'if (storage.PURE_NODE_RELEASE_STORAGE !== true || archive.LAZY_TAR_ARCHIVE !== true) process.exit(2);',
      ].join(' '),
    ],
    { cwd: isolatedRoot, encoding: 'utf8' },
  );
  assert.equal(probe.status, 0, `capability probe failed: ${probe.stderr}`);

  for (const scriptRel of [
    'apps/desktop/scripts/promote-desktop.mjs',
    'apps/desktop/scripts/rollback-desktop.mjs',
    'apps/desktop/scripts/reset-canary-desktop.mjs',
  ]) {
    const run = spawnSync(
      process.execPath,
      ['--import', './no-bare-imports-hook.mjs', scriptRel],
      {
        cwd: isolatedRoot,
        encoding: 'utf8',
      },
    );
    assert.notEqual(run.status, 0);
    assert.doesNotMatch(run.stderr, /Blocked bare package import|ERR_MODULE_NOT_FOUND|Cannot find package/);
    assert.match(run.stderr, /必须提供 --region/);
  }
});
