import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND_IDENTITY } from '@cindy/maker-shared/brand-identity';
import { ENDPOINT_MANIFEST_BASE_URL } from '../../shared/endpoints';
import {
  expectedBetaReleaseAssetFile,
  resolveBetaReleaseSourceBaseUrl,
  stageBetaRelease,
  verifyBetaRelease,
} from '../betaRelease';

const { requestResponse, readBetaReleaseSchema } = vi.hoisted(() => ({
  requestResponse: vi.fn(),
  readBetaReleaseSchema: vi.fn(),
}));
vi.mock('../downloader/http', () => ({ requestResponse }));
vi.mock('../betaReleaseMetadata', () => ({ readBetaReleaseSchema }));
vi.mock('../logger', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));

describe('Beta recovery verified package', () => {
  let root: string;
  const key = `${process.platform}-${process.arch}`;
  const version = '0.1.184';
  const body = 'release archive';
  const data = { size: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  const expectedFile = expectedBetaReleaseAssetFile(version, process.platform, process.arch);
  const asset = process.platform === 'linux'
    ? { installer: { ...data, file: expectedFile } }
    : { hotfix: { ...data, file: expectedFile } };
  const file = process.platform === 'linux' ? 'installer.deb' : 'hotfix.zip';

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-release-test-'));
    readBetaReleaseSchema.mockReset().mockResolvedValue(17);
    requestResponse.mockReset().mockImplementation(async (url: string) =>
      url.startsWith(`${ENDPOINT_MANIFEST_BASE_URL}/manifest-${key}.json?`)
        ? Response.json({ app: { version, ...asset } })
        : new Response(body),
    );
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('verifies the bytes before metadata extraction, reuses the verified cache and detects replacement', async () => {
    const release = await stageBetaRelease(root);
    expect(fs.readFileSync(release.file, 'utf8')).toBe(body);
    expect(await stageBetaRelease(root)).toEqual(release);
    expect(requestResponse).toHaveBeenCalledTimes(3);
    const assertUnchanged = await verifyBetaRelease(release);
    fs.renameSync(release.file, release.file + '.old');
    fs.writeFileSync(release.file, body);
    expect(assertUnchanged).toThrow('release_file_changed');
  });

  it('rejects a digest mismatch before parsing any package metadata', async () => {
    requestResponse.mockResolvedValueOnce(Response.json({ app: { version, ...asset } }))
      .mockResolvedValueOnce(new Response('x'.repeat(body.length)));
    await expect(stageBetaRelease(root)).rejects.toMatchObject({ code: 'CHECKSUM' });
    expect(readBetaReleaseSchema).not.toHaveBeenCalled();
  });

  it('recovers after interruption left a stale partial archive without a resume record', async () => {
    fs.mkdirSync(path.join(root, 'beta-release'));
    fs.writeFileSync(path.join(root, 'beta-release', file + '.part'), 'interrupted');
    await expect(stageBetaRelease(root)).resolves.toMatchObject({ version, schema: 17 });
  });

  it('rejects upstream Cindy and legacy -hotfix.zip asset filenames', async () => {
    const debArch = process.arch === 'x64' ? 'amd64' : process.arch;
    const archSuffix = process.platform === 'darwin' ? `-${process.arch}` : '';
    const invalidFiles = process.platform === 'linux'
      ? [`app/${key}/cindy-${version}-${debArch}.deb`]
      : [
          `hotfix/${key}/cindy-${version}${archSuffix}-hotfix.zip`,
          `hotfix/${key}/cindy-${version}${archSuffix}.zip`,
          `hotfix/${key}/${BRAND_IDENTITY.cdnPrefix}-${version}${archSuffix}-hotfix.zip`,
        ];
    for (const invalidFile of invalidFiles) {
      const invalidAsset = process.platform === 'linux'
        ? { installer: { ...data, file: invalidFile } }
        : { hotfix: { ...data, file: invalidFile } };
      requestResponse.mockResolvedValueOnce(Response.json({ app: { version, ...invalidAsset } }));
      await expect(stageBetaRelease(root)).rejects.toThrow('release_asset_invalid');
    }
    expect(readBetaReleaseSchema).not.toHaveBeenCalled();
  });

  it('derives Meka asset filenames across Windows, macOS and Linux', () => {
    expect(expectedBetaReleaseAssetFile(version, 'win32', 'x64'))
      .toBe(`hotfix/win32-x64/${BRAND_IDENTITY.cdnPrefix}-${version}.zip`);
    expect(expectedBetaReleaseAssetFile(version, 'win32', 'arm64'))
      .toBe(`hotfix/win32-arm64/${BRAND_IDENTITY.cdnPrefix}-${version}.zip`);
    expect(expectedBetaReleaseAssetFile(version, 'darwin', 'arm64'))
      .toBe(`hotfix/darwin-arm64/${BRAND_IDENTITY.cdnPrefix}-${version}-arm64.zip`);
    expect(expectedBetaReleaseAssetFile(version, 'darwin', 'x64'))
      .toBe(`hotfix/darwin-x64/${BRAND_IDENTITY.cdnPrefix}-${version}-x64.zip`);
    expect(expectedBetaReleaseAssetFile(version, 'linux', 'x64'))
      .toBe(`app/linux-x64/${BRAND_IDENTITY.cdnPrefix}-${version}-amd64.deb`);
    expect(expectedBetaReleaseAssetFile(version, 'linux', 'arm64'))
      .toBe(`app/linux-arm64/${BRAND_IDENTITY.cdnPrefix}-${version}-arm64.deb`);
  });

  it('allows bundled endpoints and Meka baked HTTPS CDN bases while rejecting dev and unsafe sources', () => {
    expect(resolveBetaReleaseSourceBaseUrl('cn', 'https://hotfix.cindy.com.cn/cindy'))
      .toBe('https://hotfix.cindy.com.cn/cindy');
    expect(resolveBetaReleaseSourceBaseUrl('global', 'https://hotfix.cindy.app/cindy'))
      .toBe('https://hotfix.cindy.app/cindy');
    expect(resolveBetaReleaseSourceBaseUrl('cn', 'https://s3.meka.pawdy.fun/cindy-meka/'))
      .toBe('https://s3.meka.pawdy.fun/cindy-meka');
    expect(resolveBetaReleaseSourceBaseUrl('global', 'https://cdn.example.com/global/cindy-meka'))
      .toBe('https://cdn.example.com/global/cindy-meka');
    expect(resolveBetaReleaseSourceBaseUrl('cn', 'https://cindy-meka.example.com'))
      .toBe('https://cindy-meka.example.com');

    for (const [region, base] of [
      ['dev', 'https://hotfix.cindy.com.cn/cindy'],
      ['dev', 'https://s3.meka.pawdy.fun/cindy-meka'],
      ['cn', 'https://hotfix.cindy.app/cindy'],
      ['global', 'https://hotfix.cindy.com.cn/cindy'],
      ['cn', ''],
      ['cn', 'not-a-url'],
      ['cn', 'http://s3.meka.pawdy.fun/cindy-meka'],
      ['cn', 'file:///tmp/cindy-meka'],
      ['cn', 'https://user:pass@s3.meka.pawdy.fun/cindy-meka'],
      ['cn', 'https://s3.meka.pawdy.fun/cindy-meka?token=1'],
      ['cn', 'https://s3.meka.pawdy.fun/cindy-meka#frag'],
      ['cn', 'https://localhost/cindy-meka'],
      ['cn', 'https://sub.localhost/cindy-meka'],
      ['cn', 'https://127.0.0.1/cindy-meka'],
      ['cn', 'https://[::1]/cindy-meka'],
      ['cn', 'https://0.0.0.0/cindy-meka'],
      ['cn', 'https://s3.meka.pawdy.fun/cindy-meka/../other'],
      ['cn', 'https://s3.meka.pawdy.fun\\cindy-meka'],
    ] as const) {
      expect(resolveBetaReleaseSourceBaseUrl(region, base)).toBeNull();
    }
  });

  it('stages and verifies from a baked Meka CN CDN base URL and rejects dev or HTTP sources', async () => {
    const mekaBase = 'https://s3.meka.pawdy.fun/cindy-meka';
    requestResponse.mockImplementation(async (url: string) =>
      url.startsWith(`${mekaBase}/manifest-${key}.json?`)
        ? Response.json({ app: { version, ...asset } })
        : new Response(body),
    );
    const release = await stageBetaRelease(root, { region: 'cn', baseUrl: mekaBase });
    expect(release.url).toBe(`${mekaBase}/${expectedFile}`);
    expect(release.schema).toBe(17);
    await expect(verifyBetaRelease(release, { region: 'cn', baseUrl: mekaBase })).resolves.toBeTypeOf('function');

    await expect(stageBetaRelease(root, { region: 'dev', baseUrl: mekaBase }))
      .rejects.toThrow('release_source_unavailable');
    await expect(stageBetaRelease(root, { region: 'cn', baseUrl: 'http://s3.meka.pawdy.fun/cindy-meka' }))
      .rejects.toThrow('release_source_unavailable');
  });
});
