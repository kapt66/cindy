import { MEKA_UPSTREAM_CINDY_SYNC_BASELINE } from './plugin-market/clientIdentity';

export interface AppDisplayVersionInfo {
  display: string;
  detail: string;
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

/**
 * 格式化桌面端展示用版本信息（左下角版本行与设置关于页共用）。
 *
 * 仅用于 UI 展示；底层 `app.getVersion()`、`window.electronAPI.appVersion`、
 * 自动更新比较与埋点上报继续使用纯 Meka 版本号，不受此处格式影响。
 */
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

/**
 * 桌面端主进程 `get-app-display-version-info` 的生产组装入口。
 * 默认附带当前已同步的上游 Cindy 基线版本号，并在打包态跳过 git 查询。
 */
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
