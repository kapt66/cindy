import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useMekaP4Settings } from '@/hooks/useMekaP4Settings';
import { parseMcprRemoteHostId, type MekaRouterInstance } from '../../../../shared/meka-router';
import { parsePsbRemoteHostId } from '../../../../shared/psb-remote-workspace';
import type { WorkerInfo } from './useWorkers';

function isMcprRemoteHostId(value: string | null | undefined): boolean {
  return parseMcprRemoteHostId(value) !== null;
}

function isPsbRemoteHostId(value: string | null | undefined): boolean {
  return parsePsbRemoteHostId(value) !== null;
}

function normalizePath(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\\/g, '/').replace(/\/+$/u, '').toLocaleLowerCase();
}

function basename(value: string | null | undefined): string {
  const normalized = (value ?? '').trim().replace(/\\/g, '/').replace(/\/+$/u, '');
  return normalized.split('/').pop() ?? normalized;
}

function remoteHostFallbackName(remoteHostId: string): string {
  const trimmed = remoteHostId.trim();
  if (trimmed.startsWith('ssh:')) {
    const host = trimmed.slice(4).trim();
    if (host) return host;
  }
  return trimmed;
}

export function useWorkerDirectoryLabels(
  workers: WorkerInfo[],
  enabled: boolean,
): ReadonlyMap<string, string> {
  const { t } = useTranslation();
  const { settings: p4 } = useMekaP4Settings();
  const { generation: dataOwnerGeneration } = useSyncExternalStore(
    subscribeDataOwnerGeneration,
    getDataOwnerGeneration,
  );
  const [instances, setInstances] = useState<MekaRouterInstance[]>([]);
  const hasMcprWorker = enabled && workers.some((worker) => isMcprRemoteHostId(worker.remoteHostId));

  useEffect(() => {
    setInstances([]);
    if (!hasMcprWorker) {
      return;
    }
    let cancelled = false;
    const owner = getDataOwnerGeneration();
    void window.electronAPI.mekaSettings.router.listInstances()
      .then((value) => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setInstances(value);
      })
      .catch(() => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setInstances([]);
      });
    return () => {
      cancelled = true;
    };
  }, [dataOwnerGeneration, hasMcprWorker]);

  return useMemo(() => {
    const labels = new Map<string, string>();
    if (!enabled) return labels;
    const root = normalizePath(p4?.p4RootPath);
    const extras = new Map(
      (p4?.extraDirs ?? []).map((directory) => [normalizePath(directory), basename(directory)]),
    );
    for (const worker of workers) {
      if (worker.executionDevice) continue;
      const remoteHostId = (worker.remoteHostId ?? '').trim();
      if (isPsbRemoteHostId(remoteHostId)) {
        labels.set(worker.workerId, t('remoteWorkspace.draft.location'));
        continue;
      }
      const mcprInstanceId = parseMcprRemoteHostId(remoteHostId);
      if (mcprInstanceId) {
        const instance = instances.find(
          (candidate) => candidate.remoteHostId === remoteHostId,
        );
        labels.set(
          worker.workerId,
          t('orca.workerList.dir.remote', {
            name: instance?.projectName || instance?.instanceId || mcprInstanceId,
          }),
        );
        continue;
      }
      if (remoteHostId) {
        labels.set(
          worker.workerId,
          t('orca.workerList.dir.remote', {
            name: remoteHostFallbackName(remoteHostId),
          }),
        );
        continue;
      }
      const workerPath = normalizePath(worker.workingDir);
      if (!workerPath) continue;
      if (root && workerPath === root) {
        labels.set(worker.workerId, t('orca.workerList.dir.p4Root'));
        continue;
      }
      const extra = extras.get(workerPath);
      const localName = basename(worker.workingDir);
      if (!extra && !localName) continue;
      labels.set(
        worker.workerId,
        extra ?? t('orca.workerList.dir.local', { name: localName }),
      );
    }
    return labels;
  }, [enabled, instances, p4, t, workers]);
}
