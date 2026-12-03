import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { MekaLocalP4Coverage } from '../../../../shared/meka-local-workspace-vcs';
import type { MekaLocalWorkspaceManagementTarget } from '../admin/mekaWorkspaceManagementTarget';
import { MekaWorkspaceVcsDisplay, type MekaVcsDisplayReadResult } from '../vcs/MekaWorkspaceVcsPanel';

export interface MekaLocalWorkspaceVcsProps {
  readonly target: MekaLocalWorkspaceManagementTarget;
  readonly visible: boolean;
}

export function MekaLocalWorkspaceVcs({ target, visible }: MekaLocalWorkspaceVcsProps) {
  const { t } = useTranslation();
  const owner = getDataOwnerGeneration();
  const { sessionId, projectId, directory } = target;
  const targetKey = JSON.stringify([owner, sessionId, projectId, directory]);
  const [mekaScopeResult, setMekaScopeResult] = useState<{
    key: string; coverage?: MekaLocalP4Coverage; gitLimited?: boolean;
  } | null>(null);
  const mekaScope = visible && mekaScopeResult?.key === targetKey ? mekaScopeResult : null;
  const pending = useRef<string | null>(null);
  const cancelRead = useCallback(() => {
    const readId = pending.current;
    if (!readId) return;
    pending.current = null;
    void window.electronAPI?.cancelMekaLocalWorkspaceVcs?.(readId).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const visibility = () => {
      if (document.visibilityState === 'hidden') cancelRead();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      cancelRead();
    };
  }, [visible, owner, sessionId, projectId, directory, cancelRead]);
  const readSnapshot = useCallback(async (): Promise<MekaVcsDisplayReadResult> => {
    const read = window.electronAPI?.readMekaLocalWorkspaceVcs;
    if (!read || !projectId || !isDataOwnerGenerationCurrent(owner)) return { kind: 'unavailable' };
    cancelRead();
    setMekaScopeResult(null);
    const readId = crypto.randomUUID();
    pending.current = readId;
    try {
      const result = await read(sessionId, readId);
      if (pending.current !== readId || !isDataOwnerGenerationCurrent(owner)) return { kind: 'unavailable' };
      if (result.kind === 'snapshot') {
        setMekaScopeResult({ key: targetKey, coverage: result.p4Coverage, gitLimited: result.gitCatalogueLimited });
      }
      return result;
    } finally {
      if (pending.current === readId) pending.current = null;
    }
  }, [sessionId, projectId, owner, targetKey, cancelRead]);

  return <MekaWorkspaceVcsDisplay
      targetKey={targetKey}
      enabled={visible}
      readSnapshot={readSnapshot}
      unavailableLabel={t('mekaLocalWorkspaceVcs.unavailable')}
      readOnlyLabel={t('mekaLocalWorkspaceVcs.readOnly')}
      mekaScopeNotes={[
        ...(mekaScope?.coverage ? [t(`mekaLocalWorkspaceVcs.p4Coverage.${mekaScope.coverage}`)] : []),
        ...(mekaScope?.gitLimited ? [t('mekaLocalWorkspaceVcs.gitCatalogueLimited')] : []),
      ]}
  />;
}
