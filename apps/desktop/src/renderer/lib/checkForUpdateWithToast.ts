import { requestUpdateBannerReveal } from '@/hooks/useUpdateBannerDismiss';
import { toast } from '@/lib/toast';

type Translate = (key: string) => string;

export async function checkForUpdateWithToast(t: Translate): Promise<void> {
  const { result } = await window.electronAPI.checkForUpdate();
  switch (result) {
    case 'idle':
      toast.success(t('titleBar.updateCheckToast.alreadyLatest'));
      break;
    case 'downloading':
      requestUpdateBannerReveal();
      toast.warning(t('titleBar.updateCheckToast.downloading'));
      break;
    case 'ready':
      requestUpdateBannerReveal();
      toast.success(t('titleBar.updateCheckToast.ready'));
      break;
    case 'manifest_failed':
      toast.error(t('titleBar.updateCheckToast.manifestFailed'));
      break;
    case 'download_failed':
      toast.error(t('titleBar.updateCheckToast.downloadFailed'));
      break;
    case 'manual_download':
      toast.warning(t('titleBar.updateCheckToast.manualDownload'));
      break;
    case 'apply_exhausted':
      toast.warning(t('titleBar.updateCheckToast.applyExhausted'));
      break;
    case 'no_asset':
      toast.warning(t('titleBar.updateCheckToast.noAsset'));
      break;
    case 'versionless':
      toast.warning(t('titleBar.updateCheckToast.versionless'));
      break;
  }
}
