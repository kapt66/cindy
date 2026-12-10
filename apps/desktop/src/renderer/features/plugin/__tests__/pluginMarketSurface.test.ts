import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { pluginMarketApiForSurface, type PluginMarketSurfaceApi } from '../lib/pluginMarketSurface';

const pluginRoot = resolve(__dirname, '..');
const pageSource = readFileSync(resolve(pluginRoot, 'GhostPluginPage.tsx'), 'utf8');

function libSources(directory: string, prefix = 'lib'): Array<{ file: string; source: string }> {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__tests__') return [];
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return libSources(path, `${prefix}/${entry.name}`);
    return /\.(ts|tsx)$/.test(entry.name)
      ? [{ file: `${prefix}/${entry.name}`, source: readFileSync(path, 'utf8') }]
      : [];
  });
}

const pageAndLibSources = [
  { file: 'GhostPluginPage.tsx', source: pageSource },
  ...libSources(resolve(pluginRoot, 'lib')),
];

const ALLOWED_DIRECT_CHANNEL_CALLS: Record<string, readonly string[]> = {
  'GhostPluginPage.tsx': [
    'pluginMarket.install',
    'pluginMarket.onUpdateConsentHoldsChanged',
    'pluginMarket.query',
    'mekaPluginMarket.install',
    'mekaPluginMarket.onInstallProgress',
    'mekaPluginMarket.installedGhostIds',
  ],
  'lib/pluginCatalogMemory.ts': ['pluginMarket.recommendations'],
  'lib/updateAllController.ts': ['pluginMarket.detail', 'pluginMarket.install'],
  'lib/usePluginReviews.ts': [
    'pluginMarket.reviewTarget',
    'pluginMarket.myReview',
    'pluginMarket.reviews',
    'pluginMarket.putMyReview',
  ],
  'lib/usePluginMarketIcon.ts': ['pluginMarket.localIcons'],
  'lib/installReviewedMarketRelease.ts': ['pluginMarket.install'],
  'lib/pluginInPlace.ts': ['pluginMarket.lookup', 'pluginMarket.detail', 'pluginMarket.install'],
  'lib/pluginInstallProgress.ts': ['pluginMarket.onInstallProgress'],
  'lib/useUninstallPlugin.ts': ['pluginMarket.uninstall'],
};

const directChannelCalls = pageAndLibSources.flatMap(({ file, source }) =>
  [...source.matchAll(/window\.electronAPI\.(pluginMarket|mekaPluginMarket)\s*\.\s*(\w+)/g)].map(
    (match) => ({ file, channel: match[1]!, method: match[2]! }),
  ),
);

function apiWithDetail(detail: PluginMarketSurfaceApi['detail']): PluginMarketSurfaceApi {
  return {
    snapshot: vi.fn(),
    detail,
    uninstall: vi.fn(),
    markLocalInstall: vi.fn(),
  };
}

describe('Plugin market surface routing', () => {
  it.each([
    ['plugins', 'cindy'],
    ['meka', 'meka'],
  ] as const)('routes the %s surface to the %s market API', (surface, expectedChannel) => {
    const cindyDetail = vi.fn<PluginMarketSurfaceApi['detail']>();
    const mekaDetail = vi.fn<PluginMarketSurfaceApi['detail']>();
    const channels = {
      pluginMarket: apiWithDetail(cindyDetail),
      mekaPluginMarket: apiWithDetail(mekaDetail),
    };

    const selected = pluginMarketApiForSurface(surface, channels);

    expect(selected.detail).toBe(expectedChannel === 'meka' ? mekaDetail : cindyDetail);
  });

  it('keeps every direct channel call on an explicit, documented allowlist', () => {
    const undocumented = directChannelCalls.filter(
      ({ file, channel, method }) => !ALLOWED_DIRECT_CHANNEL_CALLS[file]?.includes(`${channel}.${method}`),
    );

    expect(undocumented).toEqual([]);
  });

  it('never reads the catalog snapshot outside the surface adapter', () => {
    expect(directChannelCalls.filter(({ method }) => method === 'snapshot')).toEqual([]);
    expect(Object.values(ALLOWED_DIRECT_CHANNEL_CALLS).flat()).not.toContain('pluginMarket.snapshot');
    expect(Object.values(ALLOWED_DIRECT_CHANNEL_CALLS).flat()).not.toContain('mekaPluginMarket.snapshot');
  });

  it('preserves the complete update transaction when adapting Meka installs', () => {
    expect(pageSource).toContain(
      'install: (pluginId, options) => installFromActiveMarket(pluginId, options)',
    );
  });
});
