import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { sha256Hex } from '../../../../tools/shared/verify-sha256.mjs';
import { ensureP4Cli } from '../ensure-p4-cli.mjs';

const platformKey = 'win32-x64';
const file = 'p4.exe';
const payload = Buffer.from('fixture p4 binary');
const pins = { [platformKey]: { directory: 'bin.ntx64', sha256: sha256Hex(payload) } };
const ossBaseUrl = 'https://mirror.example.invalid/assets';

function fixture(t) {
  const binRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-p4-cli-test-'));
  t.after(() => fs.rmSync(binRoot, { recursive: true, force: true }));
  const directory = path.join(binRoot, platformKey);
  return { directory, destination: path.join(directory, file), options: { binRoot, platformKey, ossBaseUrl } };
}

test('uses a verified cache entry without downloading', async t => {
  const { directory, destination, options } = fixture(t);
  fs.mkdirSync(directory);
  fs.writeFileSync(destination, payload);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected download'); });

  assert.equal((await ensureP4Cli(options, pins)).status, 'skipped');
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(fs.readFileSync(destination), payload);
});

test('rejects an OSS checksum mismatch without installing the download', async t => {
  const { directory, destination, options } = fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('tampered bytes'));

  await assert.rejects(ensureP4Cli(options, pins), /SHA256 mismatch/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fs.existsSync(destination), false);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('falls back to the official Perforce URL when OSS is unavailable', async t => {
  const { directory, destination, options } = fixture(t);
  fs.mkdirSync(directory);
  fs.writeFileSync(destination, 'stale cache');
  const fetch = t.mock.method(globalThis, 'fetch', async url => (
    url.startsWith(ossBaseUrl) ? new Response(null, { status: 404 }) : new Response(payload)
  ));

  const result = await ensureP4Cli(options, pins);
  assert.equal(result.status, 'installed');
  assert.equal(result.source, 'upstream');
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [
    `${ossBaseUrl}/p4-cli/${result.version}/${platformKey}/${file}`,
    'https://filehost.perforce.com/perforce/r25.1/bin.ntx64/p4.exe',
  ]);
  assert.deepEqual(fs.readFileSync(destination), payload);
  assert.deepEqual(fs.readdirSync(directory), [file]);
});

test('rejects an official checksum mismatch after an OSS download failure', async t => {
  const { directory, destination, options } = fixture(t);
  const fetch = t.mock.method(globalThis, 'fetch', async url => (
    url.startsWith(ossBaseUrl) ? new Response(null, { status: 503 }) : new Response('tampered bytes')
  ));

  await assert.rejects(ensureP4Cli(options, pins), /SHA256 mismatch/);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(fs.existsSync(destination), false);
  assert.deepEqual(fs.readdirSync(directory), []);
});
