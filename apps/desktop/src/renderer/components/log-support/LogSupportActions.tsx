import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import {
  officialCommunityGroupAddress,
  officialCommunityGroupShareUrl,
} from '@cindy/maker-shared/official-community-group';

import { Button } from '@/components/ui/button';
import { requestPublicGroup } from '@/features/bots/chatInviteQueue';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { CURRENT_CINDY_REGION } from '../../../shared/brandRegion';

interface LogSupportRowProps {
  presentation?: 'settings' | 'dialog';
}

export function OpenLogsRow({ presentation = 'settings' }: LogSupportRowProps) {
  const { t } = useTranslation();
  const inDialog = presentation === 'dialog';
  const handleOpen = async () => {
    try {
      const res = await window.electronAPI.openLogsDir();
      if (!res.success) toast.error(t('settings.about.openLogsDirError'));
    } catch {
      toast.error(t('settings.about.openLogsDirError'));
    }
  };

  return (
    <div
      className={cn(
        'flex justify-between gap-3',
        inDialog ? 'items-start' : 'items-center px-4 py-4',
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span
          className={cn(
            'text-13',
            inDialog
              ? 'text-[var(--confirm-title)]'
              : 'font-medium text-[var(--settings-section-sublabel)]',
          )}
        >
          {t('settings.about.logsDirLabel')}
        </span>
        {inDialog && (
          <p className="text-12 leading-normal text-[var(--confirm-desc)]">
            {t('logSupport.localFiles')}
          </p>
        )}
      </div>
      <Button
        variant="secondary"
        size="sm"
        type="button"
        onClick={handleOpen}
        palette={inDialog ? 'confirmation' : 'default'}
        className={inDialog ? 'px-3' : '-mr-1 px-2.5'}
        title={t('settings.about.openLogsDirTooltip')}
      >
        {!inDialog && <FolderOpen size={13} />}
        {t('settings.about.openLogsDir')}
      </Button>
    </div>
  );
}

export function OpenOfficialLogSupportGroupButton({ inAppAvailable }: { inAppAvailable: boolean }) {
  const { t } = useTranslation();
  const handleOpen = async () => {
    if (inAppAvailable && !isSecondaryWindow()) {
      requestPublicGroup(officialCommunityGroupAddress(CURRENT_CINDY_REGION));
      return;
    }
    try {
      const result = await window.electronAPI.openExternal(officialCommunityGroupShareUrl(CURRENT_CINDY_REGION));
      if (result.success) return;
    } catch {
    }
    toast.error(t('settings.about.social.openFailed'));
  };

  return (
    <Button variant="secondary" size="sm" type="button" palette="confirmation" className="self-start px-3" onClick={handleOpen}>
      {t('logSupport.openOfficialGroup')}
    </Button>
  );
}
