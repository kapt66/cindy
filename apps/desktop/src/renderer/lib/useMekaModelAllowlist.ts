import { useCallback, useEffect, useState } from 'react';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import type { MekaModelFilterSelection } from '../../shared/meka-model-filter';

const mekaReads = new WeakMap<DataOwnerGeneration, Promise<MekaModelFilterSelection | null>>();

const mekaSelections = new Map<string | null, MekaModelFilterSelection | null>();

function readMekaAllowlist(owner: DataOwnerGeneration): Promise<MekaModelFilterSelection | null> {
  const pending = mekaReads.get(owner);
  if (pending) return pending;
  const request = Promise.resolve()
    .then(() =>
      isDataOwnerGenerationCurrent(owner)
        ? (window.electronAPI?.mekaModelFilters?.readForSession() ?? null)
        : null,
    )
    .catch(() => null)
    .finally(() => {
      if (mekaReads.get(owner) === request) mekaReads.delete(owner);
    });
  mekaReads.set(owner, request);
  return request;
}

export type MekaModelAllowlistState = {
  selection: MekaModelFilterSelection | null;
  refresh: () => void;
};

export function useMekaModelAllowlist(scope: string | null): MekaModelAllowlistState {
  const owner = getDataOwnerGeneration();
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [loaded, setLoaded] = useState<
    { owner: DataOwnerGeneration; selection: MekaModelFilterSelection | null } | undefined
  >(() => {
    if (!mekaSelections.has(owner.dataOwnerId)) return undefined;
    return { owner, selection: mekaSelections.get(owner.dataOwnerId) ?? null };
  });
  useEffect(() => {
    if (!scope) return;
    void readMekaAllowlist(owner).then((selection) => {
      if (!isDataOwnerGenerationCurrent(owner)) return;
      mekaSelections.set(owner.dataOwnerId, selection);
      setLoaded({ owner, selection });
    });
  }, [scope, owner, refreshNonce]);
  const refresh = useCallback(() => {
    if (scope) setRefreshNonce((nonce) => nonce + 1);
  }, [scope]);
  const sameOwner = loaded !== undefined && loaded.owner.dataOwnerId === owner.dataOwnerId;
  return {
    selection: scope && sameOwner && loaded ? loaded.selection : null,
    refresh,
  };
}

export const __testing = {
  reset(): void {
    mekaSelections.clear();
  },
};
