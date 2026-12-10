import { useEffect, useState, useSyncExternalStore } from 'react';
import { Workflow } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { parseSharedTaskPeer } from '@cindy/device-link';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration, type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { openMekaReviewDialog } from '@/features/meka-review/openMekaReviewDialog';
import { useSessionCollabAccess } from '@/features/session-collab/SessionCollabHostProvider';

const HOST_RECHECK_MS = 15_000;

export function SharedMekaReviewButton({ sessionId, deviceId, disabled }: {
  sessionId: string; deviceId?: string | null; disabled: boolean;
}) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const host = deviceId && parseSharedTaskPeer(deviceId)?.role === 'host' ? deviceId : undefined;
  const { accessMode, available } = useSessionCollabAccess(host ? sessionId : undefined);
  if (!host || !owner.dataOwnerId || disabled || accessMode === 'exclusive') return null;
  // The summary may still report its default mode. The host authorizes every availability check.
  return <HostReviewButton key={JSON.stringify([owner.dataOwnerId, owner.generation, host, sessionId, accessMode])}
    sessionId={sessionId} deviceId={host} owner={owner} summaryAvailable={available} />;
}

function HostReviewButton({ sessionId, deviceId, owner, summaryAvailable }: {
  sessionId: string; deviceId: string; owner: DataOwnerGeneration; summaryAvailable: boolean;
}) {
  const { t } = useTranslation();
  const [reviewAvailable, setReviewAvailable] = useState(false);

  useEffect(() => {
    const bridge = window.electronAPI?.mekaReviewSubmit;
    if (!bridge?.availability) return;
    let disposed = false;
    let revision = 0;
    const isCurrent = (request: number) => !disposed && revision === request && isDataOwnerGenerationCurrent(owner);
    const refresh = async () => {
      const request = ++revision;
      try {
        const result = await bridge.availability({ sessionId, deviceId });
        if (isCurrent(request)) setReviewAvailable(result.available);
      } catch {
        if (isCurrent(request)) setReviewAvailable(false);
      }
    };
    const onRefresh = () => { void refresh(); };
    onRefresh();
    window.addEventListener('focus', onRefresh);
    window.addEventListener('cindy:shared-task-membership-changed', onRefresh);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') onRefresh();
    }, HOST_RECHECK_MS);
    return () => {
      disposed = true;
      window.removeEventListener('focus', onRefresh);
      window.removeEventListener('cindy:shared-task-membership-changed', onRefresh);
      window.clearInterval(timer);
    };
  }, [deviceId, owner, sessionId, summaryAvailable]);

  if (!reviewAvailable) return null;
  return <Button variant="secondary" tone="quiet" size="sm" compact className="shrink-0 gap-1.5"
    style={WINDOW_NO_DRAG_STYLE} onClick={() => {
      if (isDataOwnerGenerationCurrent(owner)) openMekaReviewDialog({ sessionId, deviceId });
    }}>
    <Workflow size={13} aria-hidden />{t('mekaReviewSubmit.title')}
  </Button>;
}
