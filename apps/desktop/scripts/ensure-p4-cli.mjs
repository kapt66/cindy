#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadEndpointManifestBaseUrl } from '../../../scripts/shared/client-endpoint-build-env.mjs';
import { downloadToFileWithTimeout } from '../../../tools/shared/fetch-with-timeout.mjs';
import { assertSha256, sha256File } from '../../../tools/shared/verify-sha256.mjs';

const BIN_ROOT = fileURLToPath(new URL('../../p4-cli-bin/', import.meta.url));
const RELEASE = 'r25.1';
const VERSION = '2025.1.3138991';
const UPSTREAM = `https://filehost.perforce.com/perforce/${RELEASE}`;
const PINNED = {
  'win32-x64': {
    directory: 'bin.ntx64',
    sha256: '8b0c8a089398b224c88e88a863bffa3ca4e80a3bf1204fb42b6ee67e9ded40ca',
  },
  'darwin-arm64': {
    directory: 'bin.macosx12arm64',
    sha256: 'bd3d487fc01769393dfe93a2142cfda407ac9ff3e9dbffc9ac07e643654b690d',
  },
  'darwin-x64': {
    directory: 'bin.macosx1015x86_64',
    sha256: 'dc56bcf97848694f6bb43a86d5d4c76354ed37e32183557892f458f21f04c099',
  },
  'linux-x64': {
    directory: 'bin.linux26x86_64',
    sha256: 'aefeda85b62f21369ce56d42bdef87fa00573cccb2a559ecf79efa140818b0cd',
  },
};

function ossBaseUrlForBuild() {
  try {
    const baseUrl = process.env.XDT_CDN_BASE_URL?.trim() ||
      loadEndpointManifestBaseUrl({ authRegion: process.env.CINDY_AUTH_REGION });
    const url = new URL(baseUrl);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, '');
    }
  } catch {
    return null;
  }
  return null;
}

function hasPinnedFile(filePath, sha256) {
  try {
    return fs.lstatSync(filePath, { bigint: true }).isFile() && sha256File(filePath) === sha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function ensureP4Cli({
  platformKey = `${process.platform}-${process.arch}`,
  binRoot = BIN_ROOT,
  ossBaseUrl = ossBaseUrlForBuild(),
} = {}, pins = PINNED) {
  if (!Object.hasOwn(pins, platformKey)) throw new Error(`Unsupported P4 CLI platform: ${platformKey}`);
  const { directory, sha256 } = pins[platformKey];
  const windows = platformKey.startsWith('win32-');
  const file = windows ? 'p4.exe' : 'p4';
  const destination = path.join(binRoot, platformKey, file);
  if (hasPinnedFile(destination, sha256)) return { status: 'skipped', version: VERSION };

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.p4-download-'));
  const candidate = path.join(staging, file);
  const sources = [
    ...(ossBaseUrl ? [['oss', `${ossBaseUrl}/p4-cli/${VERSION}/${platformKey}/${file}`]] : []),
    ['upstream', `${UPSTREAM}/${directory}/${file}`],
  ];
  const failures = [];
  try {
    for (const [source, url] of sources) {
      try {
        await downloadToFileWithTimeout(url, candidate, {}, {
          totalTimeoutMs: 120_000,
          minThroughputBytesPerSec: 0,
        });
      } catch (error) {
        failures.push(`${source}: ${error.message}`);
        continue;
      }
      assertSha256({ actualHex: sha256File(candidate), expected: sha256, label: `P4 CLI ${platformKey}@${VERSION} (${source})` });
      if (!windows) fs.chmodSync(candidate, 0o755);
      fs.renameSync(candidate, destination);
      return { status: 'installed', version: VERSION, source };
    }
    throw new Error(`Could not download P4 CLI ${platformKey}@${VERSION}: ${failures.join('; ')}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main(args) {
  const platformArg = args[0];
  if (args.length > 1 || (platformArg !== undefined && !platformArg.startsWith('--platform-key='))) {
    throw new Error('Usage: ensure-p4-cli.mjs [--platform-key=<platform>-<arch>]');
  }
  const platformKey = platformArg?.slice('--platform-key='.length) ?? `${process.platform}-${process.arch}`;
  const result = await ensureP4Cli({ platformKey });
  const detail = result.source ? `installed from ${result.source}` : 'cached binary verified';
  console.log(`[p4-cli] ${platformKey}@${result.version}: ${detail}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`[p4-cli] ${error.message}`);
    process.exitCode = 1;
  });
}
