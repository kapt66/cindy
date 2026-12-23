import { MEKA_UPSTREAM_CINDY_SYNC_BASELINE } from './plugin-market/clientIdentity.js';
import {
  createAppDisplayVersionCache,
  type AppDisplayVersionCache,
  type AppDisplayVersionDeps,
} from './startupHotpathCore.js';

export interface AppDisplayVersionInfo {
  display: string;
  detail: string;
}

export interface CreateMekaAppDisplayVersionCacheDeps
  extends Omit<AppDisplayVersionDeps, 'formatVersion'> {
  upstreamVersion?: string | null;
}

export interface FormatAppDisplayVersionInput {
  version: string;
  upstreamVersion?: string | null;
  isPackaged: boolean;
  gitBranch?: string | null;
  gitSha?: string | null;
}

export interface ResolveAppDisplayVersionInput {
  version: string;
  isPackaged: boolean;
  readGitText: (args: string[]) => string | null;
  upstreamVersion?: string | null;
}

export function formatAppDisplayVersionInfo({
  version,
  upstreamVersion,
  isPackaged,
  gitBranch,
  gitSha,
}: FormatAppDisplayVersionInput): AppDisplayVersionInfo {
  const normalizedVersion = version.trim();
  const normalizedUpstream = upstreamVersion?.trim() || null;
  const baseVersion =
    normalizedUpstream && normalizedUpstream !== normalizedVersion
      ? `${normalizedVersion} (${normalizedUpstream})`
      : normalizedVersion;

  if (isPackaged) {
    return {
      display: baseVersion,
      detail: baseVersion,
    };
  }

  const branch = gitBranch?.trim() || null;
  const sha = gitSha?.trim() || null;
  const current = branch && sha ? `${branch}@${sha}` : sha;
  const display = current ? `${baseVersion} · ${current}` : baseVersion;

  return {
    display,
    detail: display,
  };
}

export function resolveAppDisplayVersionInfo({
  version,
  isPackaged,
  readGitText,
  upstreamVersion = MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
}: ResolveAppDisplayVersionInput): AppDisplayVersionInfo {
  if (isPackaged) {
    return formatAppDisplayVersionInfo({
      version,
      upstreamVersion,
      isPackaged: true,
    });
  }

  return formatAppDisplayVersionInfo({
    version,
    upstreamVersion,
    isPackaged: false,
    gitBranch: readGitText(['branch', '--show-current']),
    gitSha: readGitText(['rev-parse', '--short=7', 'HEAD']),
  });
}

export function createMekaAppDisplayVersionCache({
  upstreamVersion = MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
  ...deps
}: CreateMekaAppDisplayVersionCacheDeps): AppDisplayVersionCache {
  return createAppDisplayVersionCache({
    ...deps,
    formatVersion: ({ version, isPackaged, gitBranch, gitSha }) =>
      formatAppDisplayVersionInfo({
        version,
        upstreamVersion,
        isPackaged,
        gitBranch,
        gitSha,
      }),
  });
}
