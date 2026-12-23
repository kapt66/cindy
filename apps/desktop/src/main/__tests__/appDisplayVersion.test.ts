import { describe, expect, it, vi } from 'vitest';

import {
  createMekaAppDisplayVersionCache,
  formatAppDisplayVersionInfo,
  resolveAppDisplayVersionInfo,
} from '../appDisplayVersion';
import { MEKA_UPSTREAM_CINDY_SYNC_BASELINE } from '../plugin-market/clientIdentity';

describe('formatAppDisplayVersionInfo', () => {
  it('appends the upstream Cindy version in parentheses for packaged builds', () => {
    expect(
      formatAppDisplayVersionInfo({
        version: '0.0.40',
        upstreamVersion: '0.1.160',
        isPackaged: true,
        gitBranch: 'meka/main',
        gitSha: '33be5fa',
      }),
    ).toEqual({
      display: '0.0.40 (0.1.160)',
      detail: '0.0.40 (0.1.160)',
    });
  });

  it('keeps git branch and sha after the upstream version in dev builds', () => {
    expect(
      formatAppDisplayVersionInfo({
        version: '0.0.0',
        upstreamVersion: MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
        isPackaged: false,
        gitBranch: 'meka/main',
        gitSha: '33be5fa',
      }),
    ).toEqual({
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
    });
  });

  it('handles detached HEAD and missing git metadata in dev builds', () => {
    expect(
      formatAppDisplayVersionInfo({
        version: '0.0.0',
        upstreamVersion: '0.1.160',
        isPackaged: false,
        gitBranch: null,
        gitSha: '33be5fa',
      }),
    ).toEqual({
      display: '0.0.0 (0.1.160) · 33be5fa',
      detail: '0.0.0 (0.1.160) · 33be5fa',
    });

    expect(
      formatAppDisplayVersionInfo({
        version: '0.0.0',
        upstreamVersion: '0.1.160',
        isPackaged: false,
        gitBranch: null,
        gitSha: null,
      }),
    ).toEqual({
      display: '0.0.0 (0.1.160)',
      detail: '0.0.0 (0.1.160)',
    });
  });

  it('omits empty or identical upstream versions without leaving empty parentheses', () => {
    expect(
      formatAppDisplayVersionInfo({
        version: '0.0.40',
        upstreamVersion: '   ',
        isPackaged: true,
      }),
    ).toEqual({
      display: '0.0.40',
      detail: '0.0.40',
    });

    expect(
      formatAppDisplayVersionInfo({
        version: '0.1.160',
        upstreamVersion: '0.1.160',
        isPackaged: true,
      }),
    ).toEqual({
      display: '0.1.160',
      detail: '0.1.160',
    });
  });
});

describe('resolveAppDisplayVersionInfo', () => {
  it('defaults to the synced upstream Cindy baseline and skips git queries when packaged', () => {
    const readGitText = vi.fn(() => 'should-not-be-called');

    expect(
      resolveAppDisplayVersionInfo({
        version: '0.0.40',
        isPackaged: true,
        readGitText,
      }),
    ).toEqual({
      display: `0.0.40 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
      detail: `0.0.40 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
    });
    expect(readGitText).not.toHaveBeenCalled();
  });

  it('queries branch and short sha in dev builds alongside the synced upstream baseline', () => {
    const readGitText = vi.fn((args: string[]) =>
      args[0] === 'branch' ? 'meka/main' : '33be5fa',
    );

    expect(
      resolveAppDisplayVersionInfo({
        version: '0.0.0',
        isPackaged: false,
        readGitText,
      }),
    ).toEqual({
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
    });
    expect(readGitText).toHaveBeenCalledWith(['branch', '--show-current']);
    expect(readGitText).toHaveBeenCalledWith(['rev-parse', '--short=7', 'HEAD']);
  });
});

describe('createMekaAppDisplayVersionCache', () => {
  it('appends the synced upstream Cindy baseline in parentheses for packaged builds and caches without spawning git', async () => {
    const getVersion = vi.fn(() => '0.0.56');
    const readGitTextSync = vi.fn(() => 'should-not-run');
    const readGitTextAsync = vi.fn(async () => 'should-not-run');

    const cache = createMekaAppDisplayVersionCache({
      isPackaged: () => true,
      getVersion,
      readGitTextSync,
      readGitTextAsync,
    });

    const expected = {
      display: `0.0.56 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
      detail: `0.0.56 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
    };
    expect(cache.get()).toEqual(expected);
    expect(cache.get()).toEqual(expected);
    expect(await cache.prewarm()).toEqual(expected);
    expect(getVersion).toHaveBeenCalledTimes(1);
    expect(readGitTextSync).not.toHaveBeenCalled();
    expect(readGitTextAsync).not.toHaveBeenCalled();
  });

  it('prewarms dev git metadata asynchronously while keeping the upstream version in parentheses', async () => {
    const readGitTextSync = vi.fn(() => 'should-not-run');
    const readGitTextAsync = vi.fn(async (args: readonly string[]) =>
      args[0] === 'branch' ? 'meka/main' : '33be5fa',
    );

    const cache = createMekaAppDisplayVersionCache({
      isPackaged: () => false,
      getVersion: () => '0.0.0',
      readGitTextSync,
      readGitTextAsync,
    });

    const expected = {
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
    };
    const [first, second] = await Promise.all([cache.prewarm(), cache.prewarm()]);
    expect(first).toEqual(expected);
    expect(second).toBe(first);
    expect(cache.get()).toBe(first);
    expect(readGitTextAsync).toHaveBeenCalledTimes(2);
    expect(readGitTextSync).not.toHaveBeenCalled();
  });

  it('preserves the upstream version in parentheses on cold sync dev get and async prewarm errors', async () => {
    const syncCache = createMekaAppDisplayVersionCache({
      isPackaged: () => false,
      getVersion: () => '0.0.0',
      readGitTextSync: (args) => (args[0] === 'branch' ? 'meka/main' : '33be5fa'),
      readGitTextAsync: async () => 'unused',
    });
    expect(syncCache.get()).toEqual({
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version}) · meka/main@33be5fa`,
    });

    const failingCache = createMekaAppDisplayVersionCache({
      isPackaged: () => false,
      getVersion: () => '0.0.0',
      readGitTextSync: () => null,
      readGitTextAsync: async () => {
        throw new Error('git unavailable');
      },
    });
    expect(await failingCache.prewarm()).toEqual({
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
    });
    expect(failingCache.get()).toEqual({
      display: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
      detail: `0.0.0 (${MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version})`,
    });
  });
});
