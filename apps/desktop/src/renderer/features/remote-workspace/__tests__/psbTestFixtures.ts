import { vi } from 'vitest';

import type {
  PsbCreateWorkspaceResult,
  PsbListClientsResult,
  PsbListTemplatesResult,
  PsbListWorkspacesResult,
  PsbOccupyWorkspaceResult,
  PsbProjectTemplate,
  PsbRemoteClient,
  PsbRemoteWorkspace,
  PsbSessionStatusResult,
} from '../../../../shared/psb-remote-workspace';
import type { WorkspaceVcsNotice } from '../../../../shared/psb-workspace-vcs';

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function makePsbWorkspace(overrides: Partial<PsbRemoteWorkspace> = {}): PsbRemoteWorkspace {
  return {
    id: 'workspace-1',
    title: 'SAGA2 设计',
    note: '',
    clientId: 'client-1',
    clientName: '设计机-01',
    clientOnline: true,
    clientPlatform: 'windows',
    state: 'ready',
    templateKey: 'saga2_design',
    templateTitle: 'SAGA2 设计',
    directoryName: 'saga2_design',
    clientPath: 'C:/work/saga2_design',
    occupancy: {
      occupied: false,
      byMe: false,
      personId: null,
      personName: '',
      occupiedAt: null,
    },
    usable: true,
    unusableReason: null,
    sessionCount: 0,
    webUrl: null,
    sessionsWebUrl: null,
    ...overrides,
  };
}

export function makeOccupiedByOtherWorkspace(
  overrides: Partial<PsbRemoteWorkspace> = {},
): PsbRemoteWorkspace {
  return makePsbWorkspace({
    id: 'workspace-other',
    title: '别人的工作区',
    occupancy: {
      occupied: true,
      byMe: false,
      personId: 'other',
      personName: '张三',
      occupiedAt: 2,
    },
    usable: false,
    unusableReason: 'occupied-by-other',
    ...overrides,
  });
}

export function makeOccupiedByMeWorkspace(
  overrides: Partial<PsbRemoteWorkspace> = {},
): PsbRemoteWorkspace {
  return makePsbWorkspace({
    occupancy: {
      occupied: true,
      byMe: true,
      personId: 'me',
      personName: '我',
      occupiedAt: 1,
    },
    usable: true,
    unusableReason: null,
    ...overrides,
  });
}

export function makePsbClient(overrides: Partial<PsbRemoteClient> = {}): PsbRemoteClient {
  return {
    id: 'client-1',
    name: '设计机-01',
    online: true,
    platform: 'windows',
    capabilities: { workspace: true, agent: true, streaming: true, exec: true, windows: true },
    agents: [{ kind: 'claude-code', available: true, version: '0.0.12' }],
    ...overrides,
  };
}

export function makePsbTemplate(overrides: Partial<PsbProjectTemplate> = {}): PsbProjectTemplate {
  return {
    key: 'saga2_design',
    title: 'SAGA2 设计',
    description: null,
    checkoutCount: 2,
    ...overrides,
  };
}

export function makeLegacyVcsNotice(workspaceId = 'workspace-1'): WorkspaceVcsNotice {
  return {
    code: 'WORKSPACE_VCS_DIRTY',
    advisory: false,
    messageZh: '工作区有未提交修改：1 个检出',
    dirty: true,
    projects: [{ projectId: 1, pathInWorkspace: '.', kind: 'p4', changes: 3 }],
    actions: [
      {
        kind: 'inspect-vcs',
        method: 'GET',
        path: `/api/cindy/remote/workspaces/${workspaceId}/vcs`,
        descriptionZh: '查看详情',
      },
      {
        kind: 'retry',
        method: 'POST',
        path: `/api/cindy/remote/workspaces/${workspaceId}/vcs/check`,
        descriptionZh: '重试检查',
      },
    ],
  };
}

export interface FakePsbBridge {
  status: ReturnType<typeof vi.fn>;
  listWorkspaces: ReturnType<typeof vi.fn>;
  listClients: ReturnType<typeof vi.fn>;
  listProjectTemplates: ReturnType<typeof vi.fn>;
  createWorkspace: ReturnType<typeof vi.fn>;
  occupyWorkspace: ReturnType<typeof vi.fn>;
  releaseWorkspace: ReturnType<typeof vi.fn>;
  createSession: ReturnType<typeof vi.fn>;
  refreshWorkspaces: ReturnType<typeof vi.fn>;
  sessionStatus: ReturnType<typeof vi.fn>;
  stopSession: ReturnType<typeof vi.fn>;
  openWebWorkspace: ReturnType<typeof vi.fn>;
  onWorkspaceChanged: ReturnType<typeof vi.fn>;
  workspaceVcsNotice: ReturnType<typeof vi.fn>;
  onWorkspaceVcsNotice: ReturnType<typeof vi.fn>;
  runWorkspaceVcsAction: ReturnType<typeof vi.fn>;
}

export function installPsbBridge(overrides: Partial<FakePsbBridge> = {}): FakePsbBridge {
  const bridge: FakePsbBridge = {
    status: vi.fn(async () => ({
      ready: true,
      reasonKey: null,
      host: 'mekabot-test',
      testHost: true,
    })),
    listWorkspaces: vi.fn(async (): Promise<PsbListWorkspacesResult> => ({ workspaces: [] })),
    listClients: vi.fn(async (): Promise<PsbListClientsResult> => ({ clients: [makePsbClient()] })),
    listProjectTemplates: vi.fn(async (): Promise<PsbListTemplatesResult> => ({
      templates: [makePsbTemplate()],
    })),
    createWorkspace: vi.fn(),
    occupyWorkspace: vi.fn(),
    releaseWorkspace: vi.fn(async (): Promise<PsbOccupyWorkspaceResult> => ({
      workspace: makePsbWorkspace(),
    })),
    createSession: vi.fn(),
    refreshWorkspaces: vi.fn(async (): Promise<PsbListWorkspacesResult> => ({ workspaces: [] })),
    sessionStatus: vi.fn(async () => ({}) as PsbSessionStatusResult),
    stopSession: vi.fn(async () => undefined),
    openWebWorkspace: vi.fn(async () => undefined),
    onWorkspaceChanged: vi.fn(() => () => undefined),
    workspaceVcsNotice: vi.fn(async () => ({ workspaceId: 'workspace-1', notice: null })),
    onWorkspaceVcsNotice: vi.fn(() => () => undefined),
    runWorkspaceVcsAction: vi.fn(),
    ...overrides,
  };
  (window as unknown as { electronAPI?: { psbRemote?: FakePsbBridge } }).electronAPI = {
    psbRemote: bridge,
  };
  return bridge;
}

export function uninstallPsbBridge(): void {
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
}

export function occupiedByMeResult(workspace: PsbRemoteWorkspace): PsbOccupyWorkspaceResult {
  return {
    workspace: {
      ...workspace,
      occupancy: {
        occupied: true,
        byMe: true,
        personId: 'me',
        personName: '我',
        occupiedAt: 1,
      },
    },
  };
}

export function createdWorkspaceResult(workspace: PsbRemoteWorkspace): PsbCreateWorkspaceResult {
  return { workspace };
}
