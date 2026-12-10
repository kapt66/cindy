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
