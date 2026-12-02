/**
 * Meka 渠道安装进度 → 上游本机进度状态。
 *
 * Main 从 `meka-plugin-market:install-progress` 推送的是精简形状
 * （phase / downloadedBytes / totalBytes），而更新圆环、重试文案等展示都消费
 * 上游的 `PluginInstallProgressState`（含 `DownloadProgress`）。这里只做形状投影：
 * 进度仍然只影响展示，安装结果与失败判定都不看它。
 */
import type { DownloadProgress } from '../../../../shared/downloadProgress';
import type { MekaPluginMarketInstallProgress } from '../../../../shared/pluginMarket';
import type { PluginInstallProgressState } from './pluginInstallProgress';

export function mekaInstallProgressState(
  progress: MekaPluginMarketInstallProgress,
  intent: PluginInstallProgressState['intent'],
): PluginInstallProgressState {
  const percent = progress.totalBytes > 0
    ? Math.min(100, Math.floor((progress.downloadedBytes / progress.totalBytes) * 100))
    : null;
  const download: DownloadProgress = {
    phase: progress.phase,
    loaded: progress.downloadedBytes,
    total: progress.totalBytes,
    percent,
    speedBps: 0,
    etaSeconds: null,
  };
  return { intent, download, awaitingConsent: false };
}
