import {
  PSB_REMOTE_PROJECT_ROUTES,
  isPsbProjectId,
  isPsbProjectRelativePath,
  projectQuery,
  type PsbRemoteProject,
  type PsbRemoteProjectAgentSession,
  type PsbRemoteProjectBuild,
  type PsbRemoteProjectBridge,
  type PsbRemoteProjectTemplate,
} from '../../shared/psb-remote-project.js';
import { createIpcError } from '../../shared/ipc-errors.js';

type Request = (input: { method: 'GET' | 'POST' | 'DELETE'; path: string; body?: unknown; artifact?: boolean }) => Promise<unknown>;
type ArtifactStreamRequest = (path: string, signal: AbortSignal) => Promise<Response>;
export type PsbRemoteProjectClient = PsbRemoteProjectBridge & {
  streamProjectBuildArtifact(projectId: string, taskId: string, file: string, signal: AbortSignal): Promise<Response>;
};
type Row = Record<string, unknown>;

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}

function list<T>(value: unknown, key: string): T[] {
  const source = Array.isArray(value) ? value : row(value)[key];
  return Array.isArray(source) ? source as T[] : [];
}

function project(value: unknown): PsbRemoteProject {
  const source = row(value).project ?? value;
  const result = row(source);
  return {
    ...(result as PsbRemoteProject),
    id: typeof result.id === 'string' ? result.id : '',
    name: typeof result.name === 'string' ? result.name : '',
    state: typeof result.state === 'string' ? result.state : 'unknown',
  };
}

function build(value: unknown): PsbRemoteProjectBuild {
  const result = row(row(value).task ?? row(value).build ?? value);
  return { ...(result as PsbRemoteProjectBuild), id: typeof result.id === 'string' ? result.id : '' };
}

function checkedId(id: string): string {
  if (!isPsbProjectId(id)) throw createIpcError('INVALID_PARAMS', 'Invalid remote project or build ID');
  return id;
}

function artifactRoute(projectId: string, taskId: string, file: string): string {
  if (!isPsbProjectRelativePath(file)) throw createIpcError('INVALID_PARAMS', 'Invalid artifact path');
  return projectQuery(PSB_REMOTE_PROJECT_ROUTES.buildArtifact(checkedId(projectId), checkedId(taskId)), { file });
}

export function createPsbRemoteProjectClient(request: Request, stream?: ArtifactStreamRequest): PsbRemoteProjectClient {
  const call = async (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) =>
    request({ method, path, ...(body === undefined ? {} : { body }) });
  return {
    async listRemoteProjectTemplates() {
      return list<PsbRemoteProjectTemplate>(await call('GET', PSB_REMOTE_PROJECT_ROUTES.templates), 'templates');
    },
    async listProjects() {
      return list<PsbRemoteProject>(await call('GET', PSB_REMOTE_PROJECT_ROUTES.projects), 'projects').map(project);
    },
    async getProject(projectId) {
      return project(await call('GET', PSB_REMOTE_PROJECT_ROUTES.project(checkedId(projectId))));
    },
    async createProject(input) {
      return project(await call('POST', PSB_REMOTE_PROJECT_ROUTES.projects, input));
    },
    deleteProject: async (projectId, confirmDirty) => call('DELETE', PSB_REMOTE_PROJECT_ROUTES.project(checkedId(projectId)),
      confirmDirty === undefined ? undefined : { confirmDirty }),
    projectVcs: async (projectId, input = {}) => call('GET', projectQuery(PSB_REMOTE_PROJECT_ROUTES.vcs(checkedId(projectId)), {
      submodulePath: typeof input.submodulePath === 'string' ? input.submodulePath : undefined,
    })),
    projectVcsCheck: async (projectId, input = {}) => call('POST', PSB_REMOTE_PROJECT_ROUTES.vcsCheck(checkedId(projectId)), input),
    projectVcsRepository: async (projectId, input) => call('POST', PSB_REMOTE_PROJECT_ROUTES.vcsRepository(checkedId(projectId)), input),
    projectVcsRevert: async (projectId, input) => call('POST', PSB_REMOTE_PROJECT_ROUTES.vcsRevert(checkedId(projectId)), input),
    getProjectRuntimeContract: async (projectId) => call('GET', PSB_REMOTE_PROJECT_ROUTES.runtimeContract(checkedId(projectId))),
    async startProjectBuild(projectId, input) {
      return build(await call('POST', PSB_REMOTE_PROJECT_ROUTES.builds(checkedId(projectId)), input));
    },
    async getProjectBuild(projectId, taskId) {
      return build(await call('GET', PSB_REMOTE_PROJECT_ROUTES.build(checkedId(projectId), checkedId(taskId))));
    },
    cancelProjectBuild: async (projectId, taskId) => call('POST', PSB_REMOTE_PROJECT_ROUTES.buildCancel(checkedId(projectId), checkedId(taskId))),
    listProjectBuildEvents: async (projectId, taskId, afterSeq) => {
      if (afterSeq !== undefined && (!Number.isSafeInteger(afterSeq) || afterSeq < 0)) {
        throw createIpcError('INVALID_PARAMS', 'Invalid build event cursor');
      }
      return call('GET', projectQuery(PSB_REMOTE_PROJECT_ROUTES.buildEvents(checkedId(projectId), checkedId(taskId)), { afterSeq }));
    },
    downloadProjectBuildArtifact: async (projectId, taskId, file) => {
      return request({
        method: 'GET',
        path: artifactRoute(projectId, taskId, file),
        artifact: true,
      });
    },
    async streamProjectBuildArtifact(projectId, taskId, file, signal) {
      const route = artifactRoute(projectId, taskId, file);
      if (!stream) throw createIpcError('PRECONDITION_FAILED', 'Remote project artifact streaming is unavailable');
      return stream(route, signal);
    },
    projectServer: async (projectId, input) => call(input === undefined ? 'GET' : 'POST', PSB_REMOTE_PROJECT_ROUTES.server(checkedId(projectId)), input),
    projectServerAction: async (projectId, input) => call('POST', PSB_REMOTE_PROJECT_ROUTES.server(checkedId(projectId)), input),
    async listProjectAgentSessions(projectId) {
      return list<PsbRemoteProjectAgentSession>(await call('GET', PSB_REMOTE_PROJECT_ROUTES.sessions(checkedId(projectId))), 'sessions');
    },
    async createProjectAgentSession(projectId, input) {
      const result = row(await call('POST', PSB_REMOTE_PROJECT_ROUTES.sessions(checkedId(projectId)), input));
      const session = row(result.session ?? result);
      return { session, project: project(result.project) };
    },
  };
}
