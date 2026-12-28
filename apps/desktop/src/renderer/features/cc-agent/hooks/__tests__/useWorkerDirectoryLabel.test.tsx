// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __testing as dataOwnerTesting, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, string>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

import { useWorkerDirectoryLabels } from '../useWorkerDirectoryLabel';
import type { WorkerInfo } from '../useWorkers';

function makeWorker(overrides: Partial<WorkerInfo> = {}): WorkerInfo {
  return {
    workerId: 'w-1',
    sessionId: 's-1',
    role: 'developer',
    agent: 'codex',
    model: 'gpt-6.2-sol',
    effort: 'high',
    label: null,
    status: 'idle',
    focused: true,
    idleSince: null,
    ...overrides,
  };
}

describe('useWorkerDirectoryLabels', () => {
  const getP4 = vi.fn();
  const listInstances = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getP4.mockResolvedValue({
      p4RootPath: 'D:\\work\\p4root',
      extraDirs: ['D:\\work\\extra-tools'],
    });
    listInstances.mockResolvedValue([
      {
        id: 'inst-1',
        instanceId: 'saga2-srv',
        projectId: 'p-1',
        projectName: 'SAGA2服务器',
        projectDescription: null,
        agentType: 'codex',
        agentMode: 'default',
        status: 'running',
        workspaceRef: 'zhouwenkang/saga2-server',
        supported: true,
        available: true,
        remoteHostId: 'mcpr:saga2-srv',
        workingDir: '/data/cindy-remote-runtime/workspaces/zhouwenkang/saga2-server',
      },
    ]);
    (window as unknown as {
      electronAPI: {
        mekaSettings: {
          getP4: typeof getP4;
          router: { listInstances: typeof listInstances };
        };
      };
    }).electronAPI = {
      mekaSettings: {
        getP4,
        router: { listInstances },
      },
    };
  });

  afterEach(() => {
    cleanup();
    dataOwnerTesting.reset();
  });

  it('labels MCPR, PSB, SSH, and local workers accurately without mislabeling remote or empty workers as local', async () => {
    const workers: WorkerInfo[] = [
      makeWorker({
        workerId: 'w-mcpr',
        remoteHostId: 'mcpr:saga2-srv',
        workingDir: '/data/cindy-remote-runtime/workspaces/zhouwenkang/saga2-server',
      }),
      makeWorker({
        workerId: 'w-mcpr-fallback',
        remoteHostId: 'mcpr:unknown-inst',
        workingDir: '/data/other',
      }),
      makeWorker({
        workerId: 'w-psb',
        remoteHostId: 'psb:ws-9',
        workingDir: '/remote/psb',
      }),
      makeWorker({
        workerId: 'w-ssh',
        remoteHostId: 'ssh:build-box',
        workingDir: '/srv/repo',
      }),
      makeWorker({
        workerId: 'w-p4',
        workingDir: 'D:/work/p4root/',
      }),
      makeWorker({
        workerId: 'w-extra',
        workingDir: 'D:/work/extra-tools',
      }),
      makeWorker({
        workerId: 'w-local',
        workingDir: 'D:/work/my-app',
      }),
      makeWorker({
        workerId: 'w-empty-dir',
        workingDir: '',
      }),
      makeWorker({
        workerId: 'w-cross-device',
        workingDir: 'D:/work/my-app',
        executionDevice: {
          deviceId: 'dev-remote',
          remoteSessionId: 'rs-1',
          deviceName: 'Shanghai',
          reachable: true,
          workingDir: '/Users/dev/repo',
        },
      }),
    ];

    const { result } = renderHook(() => useWorkerDirectoryLabels(workers, true));

    await waitFor(() => {
      expect(result.current.get('w-mcpr')).toBe('orca.workerList.dir.remote:{"name":"SAGA2服务器"}');
      expect(result.current.get('w-p4')).toBe('orca.workerList.dir.p4Root');
    });

    expect(result.current.get('w-mcpr-fallback')).toBe('orca.workerList.dir.remote:{"name":"unknown-inst"}');
    expect(result.current.get('w-psb')).toBe('remoteWorkspace.draft.location');
    expect(result.current.get('w-ssh')).toBe('orca.workerList.dir.remote:{"name":"build-box"}');
    expect(result.current.get('w-extra')).toBe('extra-tools');
    expect(result.current.get('w-local')).toBe('orca.workerList.dir.local:{"name":"my-app"}');
    expect(result.current.has('w-empty-dir')).toBe(false);
    expect(result.current.has('w-cross-device')).toBe(false);
    expect(listInstances).toHaveBeenCalledTimes(1);
  });

  it('resets labels on data owner switch, reloads for the new owner, and drops stale listInstances responses', async () => {
    setDataOwnerGeneration('user-a', 1);
    const staleInstances = Promise.withResolvers<Array<Record<string, unknown>>>();
    const userBInstances = Promise.withResolvers<Array<Record<string, unknown>>>();
    getP4
      .mockResolvedValueOnce({ p4RootPath: 'D:\\work\\p4-user-a', extraDirs: [] })
      .mockResolvedValueOnce({ p4RootPath: 'D:\\work\\p4-user-b', extraDirs: [] });
    listInstances
      .mockImplementationOnce(() => staleInstances.promise)
      .mockImplementationOnce(() => userBInstances.promise);

    const workers: WorkerInfo[] = [
      makeWorker({ workerId: 'w-mcpr', remoteHostId: 'mcpr:saga2-srv', workingDir: '/data/a' }),
      makeWorker({ workerId: 'w-p4-a', workingDir: 'D:/work/p4-user-a' }),
      makeWorker({ workerId: 'w-p4-b', workingDir: 'D:/work/p4-user-b' }),
    ];

    const { result } = renderHook(() => useWorkerDirectoryLabels(workers, true));
    await waitFor(() => {
      expect(result.current.get('w-p4-a')).toBe('orca.workerList.dir.p4Root');
    });

    act(() => {
      setDataOwnerGeneration('user-b', 2);
    });
    await waitFor(() => {
      expect(result.current.get('w-p4-b')).toBe('orca.workerList.dir.p4Root');
      expect(result.current.get('w-p4-a')).toBe('orca.workerList.dir.local:{"name":"p4-user-a"}');
    });

    await act(async () => {
      staleInstances.resolve([
        {
          id: 'inst-stale',
          instanceId: 'saga2-srv',
          projectId: 'p-old',
          projectName: '旧账号实例',
          remoteHostId: 'mcpr:saga2-srv',
        },
      ]);
      await Promise.resolve();
    });
    expect(result.current.get('w-mcpr')).toBe('orca.workerList.dir.remote:{"name":"saga2-srv"}');

    await act(async () => {
      userBInstances.resolve([
        {
          id: 'inst-new',
          instanceId: 'saga2-srv',
          projectId: 'p-new',
          projectName: '新账号实例',
          remoteHostId: 'mcpr:saga2-srv',
        },
      ]);
    });
    await waitFor(() => {
      expect(result.current.get('w-mcpr')).toBe('orca.workerList.dir.remote:{"name":"新账号实例"}');
    });
  });
});
