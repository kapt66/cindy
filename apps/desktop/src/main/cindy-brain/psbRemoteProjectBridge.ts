import {
  MCPR_MAX_INPUT_BYTES, PSB_REMOTE_PROJECT_ACTIONS,
  type PsbRemoteProjectAction, type PsbRemoteProjectResponse, type McprStatus,
} from '../../shared/mcpr-plugin-capability.js';
import { buildPsbWorkspaceHostId, type RemoteProjectBackend } from '../../shared/remoteProjectBackend.js';
import { readMekaVcsRequest, type MekaVcsRequest } from '../../shared/meka-workspace-vcs.js';
import {
  readMekaWorkspaceServerLogsRequest, readPsbWorkspaceServerActionInput,
  readPsbWorkspaceServerOperationId, readPsbWorkspaceServerWorkspaceId,
} from '../../shared/psb-workspace-server.js';
import { isPsbWorkspaceNoteWithinLimit } from '../../shared/psb-remote-workspace.js';
import type { PsbRemoteService } from '../remote-workspace/index.js';

type Row = Record<string, unknown>;
type Service = Pick<PsbRemoteService, 'status' | 'listWorkspaces' | 'listProjectTemplates' | 'createWorkspace' |
  'occupyWorkspace' | 'ensureWorkspaceLocked' | 'mekaWorkspaceVcs' | 'workspaceServerStatus' |
  'workspaceServerAction' | 'workspaceServerOperation' | 'mekaWorkspaceServerLogs'>;

export interface PsbRemoteProjectBridge {
  status(): Promise<{ backend: RemoteProjectBackend; psb: NonNullable<McprStatus['psb']> }>;
  run(input: unknown, authorized: () => boolean, ghostId: string): Promise<PsbRemoteProjectResponse>;
}

type Ports = {
  getService(): Service;
  getBackend(): Promise<RemoteProjectBackend>;
  captureScope(): { generation: number; isCurrent(): boolean };
  confirm(ghostId: string, body: string, danger: boolean): Promise<boolean>;
};

const record = (value: unknown): Row | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;

const actionSet: ReadonlySet<string> = new Set(PSB_REMOTE_PROJECT_ACTIONS);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value);

const failureText: Readonly<Record<string, string>> = {
  INVALID_REQUEST: 'Invalid remote project request',
  INVALID_INPUT: 'Invalid remote project arguments',
  PERMISSION_DENIED: 'The plugin or account authorization changed',
  AUTH_REQUIRED: 'Sign in to use PSB remote projects',
  FORBIDDEN: 'PSB rejected the operation for this account',
  RISK_CONFIRMATION_REQUIRED: 'This operation requires confirmation in Cindy',
  UNSUPPORTED_CAPABILITY: 'This operation is unavailable on the PSB workspace service',
  PSB_WORKSPACE_NOT_OCCUPIED: 'Occupy the workspace before continuing',
  PSB_WORKSPACE_OCCUPIED_BY_OTHER: 'The workspace is occupied by another user',
  NOT_FOUND: 'The workspace or operation is unavailable',
  PSB_UNAVAILABLE: 'The PSB workspace service is unavailable',
};

export function psbRemoteProjectFailure(code: string): PsbRemoteProjectResponse {
  return { ok: false, contractVersion: 1, code, message: failureText[code] ?? 'The PSB workspace operation failed' };
}

function reject(code: string): never {
  throw { bridgeCode: code };
}

export function psbRemoteProjectErrorCode(error: unknown): string {
  const row = record(error);
  const candidate = row?.bridgeCode ?? row?.detailsCode ?? record(row?.failure)?.code ?? row?.code;
  if (candidate === 'WORKSPACE_NOT_OCCUPIED') return 'PSB_WORKSPACE_NOT_OCCUPIED';
  if (candidate === 'WORKSPACE_OCCUPIED_BY_OTHER') return 'PSB_WORKSPACE_OCCUPIED_BY_OTHER';
  if (candidate === 'UNAUTHORIZED' || row?.status === 401) return 'AUTH_REQUIRED';
  if (typeof candidate === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(candidate)) return candidate;
  return 'PSB_UNAVAILABLE';
}

function safeOutput(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_.=-]+/giu, '[redacted]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted]')
      .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/giu, '[url]')
      .replace(/(^|[\s="'(:\x60])(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'<>\x60]+/gmu, '$1[path]');
  }
  if (Array.isArray(value)) return value.map(safeOutput);
  const row = record(value);
  if (!row) return value;
  return Object.fromEntries(Object.entries(row)
    .filter(([key]) => !/token|secret|password|cookie|authorization|credential|clientPath|absolutePath|webUrl|endpoint/iu.test(key))
    .map(([key, item]) => [key, safeOutput(item)]));
}

export function createPsbRemoteProjectBridge(ports: Ports): PsbRemoteProjectBridge {
  return {
    async status() {
      const backend = await ports.getBackend();
      const { ready, host, reasonKey } = ports.getService().status();
      return { backend, psb: { available: ready, authenticated: ready, endpoint: host, ...(reasonKey ? { error: reasonKey } : {}) } };
    },
    async run(request, authorized, ghostId) {
      const raw = record(request);
      if (!raw || typeof raw.action !== 'string' || !actionSet.has(raw.action) ||
          Object.keys(raw).some(key => key !== 'action' && key !== 'input')) return psbRemoteProjectFailure('INVALID_REQUEST');
      const action = raw.action as PsbRemoteProjectAction;
      const parsedInput = raw.input === undefined ? {} : record(raw.input);
      if (!parsedInput) return psbRemoteProjectFailure('INVALID_INPUT');
      const input: Row = parsedInput;
      try {
        if (Buffer.byteLength(JSON.stringify(input)) > MCPR_MAX_INPUT_BYTES) return psbRemoteProjectFailure('INVALID_INPUT');
        const scope = ports.captureScope();
        const assertCurrent = () => {
          if (!scope.isCurrent() || !authorized()) reject('PERMISSION_DENIED');
        };
        assertCurrent();
        const service = ports.getService();
        if (!service.status().ready) reject('AUTH_REQUIRED');
        async function call<T>(operation: () => Promise<T>): Promise<T> {
          assertCurrent();
          const result = await operation();
          assertCurrent();
          return result;
        }
        async function confirm(body: string, danger = false) {
          if (!await call(() => ports.confirm(ghostId, body, danger))) reject('RISK_CONFIRMATION_REQUIRED');
        }
        const lock = (workspaceId: string) => call(() => service.ensureWorkspaceLocked(workspaceId, { allowAutoOccupy: false }));
        const vcs = (request: MekaVcsRequest) => call(() => service.mekaWorkspaceVcs(request));
        const runVcs = (fields: Row) => {
          const parsed = readMekaVcsRequest(fields);
          if (!parsed) return reject('INVALID_INPUT');
          return vcs(parsed);
        };
        async function execute(): Promise<unknown> {
          if (action === 'workspaces.list') return call(() => service.listWorkspaces());
          if (action === 'templates.list') return call(() => service.listProjectTemplates());
          if (action === 'workspaces.create') {
            const { clientId, templateKey, title } = input;
            if (!safeId(clientId) || !safeId(templateKey) || (title !== undefined &&
                (typeof title !== 'string' || title.length > 63 || /[\u0000-\u001f]/u.test(title)))) reject('INVALID_INPUT');
            await confirm(`在远程设备 ${clientId} 上使用模板 ${templateKey} 创建工作区？`);
            return call(() => service.createWorkspace({ clientId, templateKey, ...(typeof title === 'string' ? { title } : {}) }));
          }
          const workspaceId = readPsbWorkspaceServerWorkspaceId(input.workspaceId);
          if (!workspaceId) return reject('INVALID_INPUT');
          const repositoryId = input.repositoryId;
          const target = { workspaceId, repositoryId };
          switch (action) {
            case 'workspaces.occupy': {
              const note = input.note;
              if (note !== undefined && (typeof note !== 'string' || !isPsbWorkspaceNoteWithinLimit(note))) reject('INVALID_INPUT');
              await confirm(`占用远程工作区 ${workspaceId}？`);
              return call(() => service.occupyWorkspace(workspaceId, typeof note === 'string' ? note : undefined));
            }
            case 'worker.target':
              await lock(workspaceId);
              return { workspaceId, remoteHostId: buildPsbWorkspaceHostId(workspaceId) };
            case 'vcs.directory':
            case 'vcs.repository': {
              if (input.refresh !== undefined && typeof input.refresh !== 'boolean') reject('INVALID_INPUT');
              if (action === 'vcs.repository' && typeof repositoryId !== 'string') reject('INVALID_INPUT');
              if (input.refresh === true) await runVcs({ workspaceId, ...(action === 'vcs.repository' ? { repositoryId } : {}), action: 'rescan' });
              return action === 'vcs.directory'
                ? vcs({ workspaceId, action: 'readCatalogue' })
                : runVcs({ ...target, action: 'readRepository' });
            }
            case 'vcs.revisions': {
              const view = input.view ?? 'history';
              if (view !== 'history' && view !== 'branches' && view !== 'summary') reject('INVALID_INPUT');
              return runVcs({ ...target, action: view === 'history' ? 'readRevisionHistory' : view === 'branches'
                ? 'readGitBranches' : 'readRevisionSummary', ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
            }
            case 'vcs.file_action': {
              const { paths } = input;
              if (!Array.isArray(paths) || paths.length === 0 || paths.length > 32 ||
                  paths.some(path => !readMekaVcsRequest({ ...target, action: 'readFileDiff', path }))) reject('INVALID_INPUT');
              if (input.action === 'stage' || input.action === 'unstage') reject('UNSUPPORTED_CAPABILITY');
              if (input.action === 'diff' && paths.length === 1) return runVcs({ ...target, action: 'readFileDiff', path: paths[0] });
              if (input.action !== 'revert') reject('INVALID_INPUT');
              await lock(workspaceId);
              const catalogue = await vcs({ workspaceId, action: 'readCatalogue' });
              const repository = await runVcs({ ...target, action: 'readRepository' });
              if (repository.kind !== 'repository') return repository;
              const { snapshot } = repository;
              const changes = snapshot.changes.filter(change => paths.includes(change.path));
              if (snapshot.truncated || changes.length !== paths.length || !snapshot.scannedAt) reject('PRECONDITION_FAILED');
              const managed = catalogue.kind === 'catalogue' && catalogue.mekaVcsExecutionActions?.includes('restore-file');
              if (managed && paths.length !== 1) reject('UNSUPPORTED_CAPABILITY');
              const proof = await runVcs({ ...target, action: 'prepareRevert', snapshot: { scannedAt: snapshot.scannedAt, changes },
                ...(managed ? { managed: true } : {}) });
              if (proof.kind !== 'prepared') return proof;
              await confirm(`还原工作区 ${workspaceId} 中的 ${paths.length} 个文件？\n${paths.slice(0, 5).join('\n').slice(0, 240)}`, true);
              await lock(workspaceId);
              if (managed) {
                const plan = await runVcs({ workspaceId, action: 'prepareVcsExecution',
                  intent: { action: 'restore-file', repositoryId, proofId: proof.proofId } });
                if (plan.kind !== 'mekaVcsExecutionPlan' || !plan.confirmationId) return plan;
                const result = await runVcs({ workspaceId, action: 'submitVcsExecution', confirmationId: plan.confirmationId });
                return result.kind === 'mekaVcsExecutionAccepted'
                  ? { ...result, operationId: result.executionId } : result;
              }
              return runVcs({ ...target, action: 'revert', snapshot: { scannedAt: snapshot.scannedAt, changes }, proofId: proof.proofId });
            }
            case 'vcs.repository_action': {
              if (input.action !== 'pull' && input.action !== 'fetch') reject('INVALID_INPUT');
              const parsed = readMekaVcsRequest({ ...target, action: input.action });
              if (!parsed) return reject('INVALID_INPUT');
              await lock(workspaceId);
              return vcs(parsed);
            }
            case 'vcs.branch_switch': {
              const parsed = readMekaVcsRequest({ ...input, action: 'switchGitBranch' });
              if (!parsed) return reject('INVALID_INPUT');
              await lock(workspaceId);
              return vcs(parsed);
            }
            case 'vcs.operation': {
              const { operationId } = input;
              const execution = readMekaVcsRequest({ workspaceId, action: 'readVcsExecution', executionId: operationId });
              if (execution) return vcs(execution);
              return runVcs({ ...target, action: 'readGitBranchSwitchReceipt', operationId });
            }
            case 'server.status':
              return call(() => service.workspaceServerStatus(workspaceId));
            case 'server.action': {
              if (input.action === 'restart') reject('UNSUPPORTED_CAPABILITY');
              if (input.action !== 'build' && input.action !== 'start' && input.action !== 'stop') reject('INVALID_INPUT');
              const parsed = readPsbWorkspaceServerActionInput(input);
              if (!parsed) return reject('INVALID_INPUT');
              await lock(workspaceId);
              return call(() => service.workspaceServerAction(parsed));
            }
            case 'server.operation': {
              const operationId = readPsbWorkspaceServerOperationId(input.operationId);
              if (!operationId) return reject('INVALID_INPUT');
              return call(() => service.workspaceServerOperation({ workspaceId, operationId }));
            }
            case 'server.logs': {
              const parsed = readMekaWorkspaceServerLogsRequest({ workspaceId, service: input.service, ownerGeneration: scope.generation });
              if (!parsed) return reject('INVALID_INPUT');
              return call(() => service.mekaWorkspaceServerLogs(parsed));
            }
          }
        }
        const output = await execute();
        assertCurrent();
        return { ok: true, contractVersion: 1, action, output: safeOutput(output) };
      } catch (error) {
        return psbRemoteProjectFailure(psbRemoteProjectErrorCode(error));
      }
    },
  };
}

export async function loadPsbRemoteProjectBridge(): Promise<PsbRemoteProjectBridge> {
  const [remote, settings, auth, ghosts] = await Promise.all([
    import('../remote-workspace/index.js'), import('../meka-settings/ipc.js'),
    import('../appSessionState.js'), import('./index.js'),
  ]);
  return createPsbRemoteProjectBridge({
    getService: remote.getPsbRemoteService,
    getBackend: () => settings.getMekaP4SettingsService().getRemoteProjectBackend(),
    captureScope() {
      const stamp = auth.getActiveDataOwnerPushStamp();
      const lifetime = auth.getDataOwnerLifetime();
      return { generation: stamp.ownerGeneration,
        isCurrent: () => !auth.isAppSessionBoundaryPending() && auth.getDataOwnerLifetime() === lifetime };
    },
    async confirm(ghostId, body, danger) {
      const reply = await ghosts.getGhostConfirmSlot().handleRequest(ghostId, { body, danger });
      return reply.ok && reply.confirmed === true;
    },
  });
}
