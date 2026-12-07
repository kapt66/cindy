import { describe, expect, it, vi } from 'vitest';

import {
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
