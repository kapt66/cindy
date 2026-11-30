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

/**
 * 新建动作不能因为市场慢而卡住：2 秒内拿不到结论就先按原流程走，
 * 后台读取继续完成并写回缓存，下一次新建仍会命中。
 */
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
  /**
   * 准备**新建**一条本机 Meka 助理会话时调用。
   *
   * 返回 `true` = 继续原先的新建动作；返回 `false` = 已跳到 Meka 插件页，调用方必须停下。
   * 没有更新、市场不可达、或检查超时都返回 `true`（不阻断新建）。
   */
  confirmBeforeNewMekaSession: () => Promise<boolean>;
}

/**
 * 「新建 Meka 助理会话前先问要不要更新插件」。
 *
 * 只负责提示与跳转，不执行安装：真正的更新仍在 Meka 插件页由用户发起，
 * 复用现有的包校验、权限确认与安装事务。
 */
export function useMekaPluginUpdatePrompt(): MekaPluginUpdatePrompt {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { confirm } = useConfirmDialog();
  const checkingRef = useRef(false);

  const confirmBeforeNewMekaSession = useCallback(async () => {
    // 连点两次新建不能弹两个确认框；第二次点击直接忽略。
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
        // 「去更新 / 继续」不是破坏性操作，默认焦点落在主按钮上。
        autoFocusConfirm: true,
      });
      if (!goToPluginPage) return true;
      // 用户即将去插件页更新：先作废这批答案。即使 ghosts:changed 因时序/窗口原因晚到，
      // 下次新建时也会重新读取，而不是拿旧版本再问一遍。
      invalidateMekaPluginPendingUpdates();
      navigate('/cc-agent/meka/plugins');
      return false;
    } finally {
      checkingRef.current = false;
    }
  }, [confirm, navigate, t]);

  return { confirmBeforeNewMekaSession };
}
