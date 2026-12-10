import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderView } from '@cindy/model-providers';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { asSshRemoteHostId, type SshRemoteHostId } from '@/lib/remoteCodexModelHost';
import { classifySshCodexReadinessError, type SshCodexCatalog } from '@/lib/sshCodexCatalog';

const EMPTY: ProviderView[] = [];

export function useSshCodexProviders(hostId?: SshRemoteHostId | null) {
  const sshHostId = asSshRemoteHostId(hostId);
  const owner = getDataOwnerGeneration();
  const key = JSON.stringify([sshHostId, owner.dataOwnerId, owner.generation]);
  const sequence = useRef(0);
  const disconnectRevision = useRef(0);
  const [state, setState] = useState<Omit<SshCodexCatalog, 'refresh'> & { key: string }>({
    key: '', providers: EMPTY, status: 'loading',
  });
  const refresh = useCallback(async () => {
    if (!sshHostId) return false;
    const request = ++sequence.current;
    const requestOwner = getDataOwnerGeneration();
    const revision = disconnectRevision.current;
    setState({ key, providers: EMPTY, status: 'loading' });
    return window.electronAPI.remoteSsh.listCodexModels(sshHostId).then((providers) => {
      if (sequence.current !== request || !isDataOwnerGenerationCurrent(requestOwner) ||
          disconnectRevision.current !== revision) return false;
      setState({ key, providers, status: 'ready' });
      return true;
    }).catch(error => {
      if (sequence.current === request && isDataOwnerGenerationCurrent(requestOwner)) {
        setState({ key, providers: EMPTY, status: 'error', readinessError: classifySshCodexReadinessError(error) });
      }
      return false;
    });
  }, [sshHostId, key]);
  useEffect(() => {
    if (!sshHostId) return;
    const initialRefresh = refresh();
    const initialRequest = sequence.current;
    let disposed = false;
    let wasReady: boolean | null = null;
    const stop = window.electronAPI.remoteSsh.onStatusChanged((snapshot) => {
      if (snapshot.config.id !== sshHostId) return;
      if (snapshot.status === 'ready') {
        if (wasReady === null) {
          void initialRefresh.then((success) => {
            if (!success && !disposed && wasReady && sequence.current === initialRequest) void refresh();
          });
        } else if (!wasReady) void refresh();
        wasReady = true;
      }
      else {
        wasReady = false;
        ++disconnectRevision.current;
        setState(previous => previous.key === key && previous.status === 'error'
          ? previous : { key, providers: EMPTY, status: 'error' });
      }
    });
    return () => { disposed = true; ++sequence.current; stop(); };
  }, [sshHostId, key, refresh]);
  const retry = useCallback(() => { void refresh(); }, [refresh]);
  if (hostId != null && sshHostId === null) {
    return { providers: EMPTY, status: 'ready' as const, refresh: retry };
  }
  return {
    providers: state.key === key ? state.providers : EMPTY,
    status: state.key === key ? state.status : 'loading' as const,
    readinessError: state.key === key ? state.readinessError : undefined,
    refresh: retry,
  };
}
