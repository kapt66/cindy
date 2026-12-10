import { MCPR_MAX_INPUT_BYTES, PSB_REMOTE_PROJECT_ACTIONS, type McprStatus, type PsbRemoteProjectAction, type PsbRemoteProjectResponse } from '../../shared/mcpr-plugin-capability.js';
import { buildPsbProjectHostId, type RemoteProjectBackend } from '../../shared/remoteProjectBackend.js';
import { isPsbProjectId, isPsbProjectRelativePath, type PsbRemoteProjectBridge as PsbRemoteProjectApi } from '../../shared/psb-remote-project.js';
import { getActiveDataOwnerPushStamp, getDataOwnerLifetime, isAppSessionBoundaryPending } from '../appSessionState.js';

type Row = Record<string, unknown>;
const actions = new Set<string>(PSB_REMOTE_PROJECT_ACTIONS);
const record = (value: unknown): Row | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
const text: Record<string, string> = { INVALID_REQUEST: 'Invalid remote project request', INVALID_INPUT: 'Invalid remote project arguments', PERMISSION_DENIED: 'The plugin or account authorization changed', AUTH_REQUIRED: 'Sign in to use remote projects', RISK_CONFIRMATION_REQUIRED: 'This operation requires confirmation in Cindy', UNSUPPORTED_CAPABILITY: 'This operation is unavailable on the remote project service', PROJECT_HAS_UNCOMMITTED_CHANGES: 'The project has uncommitted changes', PROJECT_FORBIDDEN: 'This project belongs to another account', PROJECT_NOT_FOUND: 'The project was not found' };
const failure = (code: string, details?: Row): PsbRemoteProjectResponse => ({
  ok: false, contractVersion: 1, code, message: Object.hasOwn(text, code) ? text[code]! : 'The remote project operation failed',
  ...(details ? { details } : {}),
});
const clean = (value: unknown, projectDto = false): unknown => {
  if (typeof value === 'string') return value
    .replace(/\b(?:Bearer|Basic)\s+[^\s]+/giu, '[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/gu, '[redacted]')
    .replace(/(^|[\s="'(:`])(?:[A-Za-z]:[\\/]|\\\\|\/(?!\/))[^\s"'<>]+/gmu, '$1[path]');
  if (Array.isArray(value)) return value.map(item => clean(item, projectDto));
  const source = record(value); if (!source) return value;
  return Object.fromEntries(Object.entries(source)
    .filter(([key]) => !/token|secret|password|cookie|authorization|credential|clientPath|absolutePath|workspacePath|workspaceRoot|clientHome/iu.test(key) &&
      !(projectDto && key === 'path'))
    .map(([key, item]) => [key, key === 'contentBase64' ? item : clean(item, key === 'project' || key === 'instance')]));
};
function requireId(value: unknown): string {
  if (!isPsbProjectId(value)) throw { bridgeCode: 'INVALID_INPUT' };
  return value;
}

export interface PsbRemoteProjectBridgeRuntime { status(): Promise<{ backend: RemoteProjectBackend; psb: NonNullable<McprStatus['psb']> }>; run(input: unknown, authorized: () => boolean, ghostId: string): Promise<PsbRemoteProjectResponse>; }
export type PsbRemoteProjectBridge = PsbRemoteProjectBridgeRuntime;
type Ports = { getService(): { status(): { ready: boolean; host: string; reasonKey?: string | null }; remoteProjects: PsbRemoteProjectApi }; getBackend(): Promise<RemoteProjectBackend>; captureScope(): { generation: number; isCurrent(): boolean }; confirm(ghostId: string, body: string, danger: boolean): Promise<boolean> };

export function createPsbRemoteProjectBridge(ports: Ports): PsbRemoteProjectBridgeRuntime {
  return {
    async status() { const backend = await ports.getBackend(); const service = ports.getService().status(); return { backend, psb: { available: service.ready, authenticated: service.ready, endpoint: service.host, ...(service.reasonKey ? { error: service.reasonKey } : {}) } }; },
    async run(request, authorized, ghostId) {
      const raw = record(request); const input = raw && raw.input === undefined ? {} : record(raw?.input);
      if (!raw || typeof raw.action !== 'string' || !actions.has(raw.action) || !input || Buffer.byteLength(JSON.stringify(input)) > MCPR_MAX_INPUT_BYTES) return failure('INVALID_REQUEST');
      const scope = ports.captureScope(); const assertCurrent = () => { if (!scope.isCurrent() || !authorized()) throw { bridgeCode: 'PERMISSION_DENIED' }; };
      try {
        assertCurrent(); if (await ports.getBackend() !== 'psb') return failure('UNSUPPORTED_CAPABILITY'); if (!ports.getService().status().ready) throw { bridgeCode: 'AUTH_REQUIRED' };
        const project = ports.getService().remoteProjects; const action = raw.action as PsbRemoteProjectAction;
        const call = async <T>(fn: () => Promise<T>) => { assertCurrent(); const result = await fn(); assertCurrent(); return result; };
        const { projectId, instanceId, ...body } = input;
        const idOf = () => requireId(projectId ?? instanceId);
        const taskIdOf = () => requireId(input.taskId);
        let output: unknown;
        switch (action) {
          case 'projects.templates': output = await call(() => project.listRemoteProjectTemplates()); break;
          case 'projects.list': output = await call(() => project.listProjects()); break;
          case 'projects.get': output = await call(() => project.getProject(idOf())); break;
          case 'projects.create': if (!await ports.confirm(ghostId, '创建一个新的远程项目？', false)) throw { bridgeCode: 'RISK_CONFIRMATION_REQUIRED' }; output = await call(() => project.createProject(body)); break;
          case 'projects.delete': { const id = idOf(); if (!await ports.confirm(ghostId, '删除远程项目？', true)) throw { bridgeCode: 'RISK_CONFIRMATION_REQUIRED' }; output = await call(() => project.deleteProject(id, input.confirmDirty === true)); break; }
          case 'git.status': output = await call(() => project.projectVcs(idOf(), body)); break;
          case 'git.check': output = await call(() => project.projectVcsCheck(idOf(), body)); break;
          case 'git.repository': output = await call(() => project.projectVcsRepository(idOf(), body)); break;
          case 'git.revert': output = await call(() => project.projectVcsRevert(idOf(), body)); break;
          case 'builds.runtime-contract': output = await call(() => project.getProjectRuntimeContract(idOf())); break;
          case 'builds.start': output = await call(() => project.startProjectBuild(idOf(), body)); break;
          case 'builds.get': output = await call(() => project.getProjectBuild(idOf(), taskIdOf())); break;
          case 'builds.cancel': output = await call(() => project.cancelProjectBuild(idOf(), taskIdOf())); break;
          case 'builds.events': output = await call(() => project.listProjectBuildEvents(idOf(), taskIdOf(), typeof input.afterSeq === 'number' ? input.afterSeq : undefined)); break;
          case 'builds.artifact': {
            const file = input.file;
            if (!isPsbProjectRelativePath(file)) throw { bridgeCode: 'INVALID_INPUT' };
            output = await call(() => project.downloadProjectBuildArtifact(idOf(), taskIdOf(), file));
            break;
          }
          case 'server.get': output = await call(() => project.projectServer(idOf())); break;
          case 'server.action': output = await call(() => project.projectServerAction(idOf(), body)); break;
          case 'worker.target': { const id = idOf(); const item = await call(() => project.getProject(id)); if (item.state !== 'ready') throw { bridgeCode: 'PROJECT_STATE_CONFLICT' }; output = { instanceId: id, remoteHostId: buildPsbProjectHostId(id) }; break; }
          default:
            output = await call(() => project.projectVcsRepository(idOf(), { ...body, action: action.slice(4) }));
        }
        return { ok: true, contractVersion: 1, action, output: clean(output, action.startsWith('projects.')) };
      } catch (error) {
        if (!scope.isCurrent() || !authorized()) return failure('PERMISSION_DENIED');
        const source = record(error);
        const details = source?.details ?? record(source?.failure)?.details;
        const code = source?.bridgeCode ?? source?.detailsCode ?? record(source?.failure)?.code ?? source?.code;
        return failure(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(code) ? code : 'PSB_UNAVAILABLE', record(clean(details)));
      }
    },
  };
}

export function createHostPsbRemoteProjectBridge(
  ports: Omit<Ports, 'captureScope'>,
): PsbRemoteProjectBridgeRuntime {
  return createPsbRemoteProjectBridge({
    ...ports,
    captureScope() {
      const lifetime = getDataOwnerLifetime();
      const { ownerGeneration: generation } = getActiveDataOwnerPushStamp();
      return {
        generation,
        isCurrent: () => !isAppSessionBoundaryPending() && getDataOwnerLifetime() === lifetime,
      };
    },
  });
}
