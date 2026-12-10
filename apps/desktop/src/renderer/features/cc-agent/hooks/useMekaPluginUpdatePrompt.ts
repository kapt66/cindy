import { useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  invalidateMekaPluginPendingUpdates,
  mekaPluginUpdateNames,
  readMekaPluginPendingUpdates,
} from '../../plugin/lib/mekaPluginUpdateCheck';
import type { PluginPendingUpdate } from '../../../../shared/pluginMarket';

const MEKA_PLUGIN_UPDATE_LOOKUP_TIMEOUT_MS = 2_000;

async function readUpdatesWithinTimeout(): Promise<PluginPendingUpdate[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readMekaPluginPendingUpdates(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), MEKA_PLUGIN_UPDATE_LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface MekaPluginUpdatePrompt {
  confirmBeforeNewMekaSession: () => Promise<boolean>;
}

export function useMekaPluginUpdatePrompt(): MekaPluginUpdatePrompt {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { confirm } = useConfirmDialog();
  const checkingRef = useRef(false);

  const confirmBeforeNewMekaSession = useCallback(async () => {
    if (checkingRef.current) return false;
    checkingRef.current = true;
    try {
      const updates = await readUpdatesWithinTimeout();
      if (!updates || updates.length === 0) return true;

      const goToPluginPage = await confirm({
        title: t('meka.pluginUpdatePrompt.title'),
        description: t('meka.pluginUpdatePrompt.description', {
          names: mekaPluginUpdateNames(updates),
        }),
        confirmText: t('meka.pluginUpdatePrompt.update'),
        cancelText: t('meka.pluginUpdatePrompt.continue'),
        autoFocusConfirm: true,
      });
      if (!goToPluginPage) return true;
      invalidateMekaPluginPendingUpdates();
      navigate('/cc-agent/meka/plugins');
      return false;
    } finally {
      checkingRef.current = false;
    }
  }, [confirm, navigate, t]);

  return { confirmBeforeNewMekaSession };
}
