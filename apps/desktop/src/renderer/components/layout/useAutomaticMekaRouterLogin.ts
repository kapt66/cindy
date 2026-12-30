import { useCallback, useEffect, useRef, useState } from 'react';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaRouterSettingsView } from '../../../shared/meka-router';

export function useAutomaticMekaRouterLogin() {
  const [settings, setSettings] = useState<MekaRouterSettingsView | null>(null);
  const currentRequest = useRef<{
    id: string;
    owner: ReturnType<typeof getDataOwnerGeneration>;
  } | null>(null);
  const close = useCallback(() => {
    const request = currentRequest.current;
    currentRequest.current = null;
    setSettings(null);
    if (request?.id) {
      void window.electronAPI.mekaSettings.router.reportLoginState(request.id, 'cancelled').catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const router = window.electronAPI.mekaSettings?.router;
    if (!router) return;
    const unsubscribeOwner = subscribeDataOwnerGeneration(() => {
      const request = currentRequest.current;
      if (request && !isDataOwnerGenerationCurrent(request.owner)) close();
    });
    const unsubscribeOpen = router.onOpenLogin((id) => {
      if (!id) return;
      const current = currentRequest.current;
      if (current && isDataOwnerGenerationCurrent(current.owner) && current.id === id) return;
      if (current) close();
      const request = { id, owner: getDataOwnerGeneration() };
      currentRequest.current = request;
      const isCurrent = () => currentRequest.current === request &&
        isDataOwnerGenerationCurrent(request.owner);
      void (async () => {
        const status = await router.get();
        if (!isCurrent()) return;
        if (status.connectionUnavailable || !await router.reportLoginState(id, 'presented')) {
          if (isCurrent()) close();
          return;
        }
        if (isCurrent()) setSettings(status);
      })().catch(() => {
        if (isCurrent()) close();
      });
    });
    return () => {
      unsubscribeOwner();
      unsubscribeOpen();
      close();
    };
  }, [close]);

  return { settings, close };
}
