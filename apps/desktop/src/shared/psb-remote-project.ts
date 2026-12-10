export interface PsbRemoteProjectTemplate {
  readonly id: string;
  readonly name: string;
  readonly description?: string | null;
  readonly defaultBranch?: string | null;
  readonly runtimeContract?: unknown;
  readonly quota?: Record<string, unknown>;
}

export interface PsbRemoteProject {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly branch?: string | null;
  readonly projectId?: string | number | null;
  readonly projectName?: string | null;
  readonly templateKey?: string | null;
  readonly commitSha?: string | null;
  readonly submoduleWarnings?: readonly unknown[];
  readonly clientId?: string | null;
  readonly clientOnline?: boolean;
  readonly webUrl?: string | null;
  readonly activeSessionCount?: number;
  readonly [key: string]: unknown;
}

export interface PsbRemoteProjectVcsRequest {
  readonly submodulePath?: string;
  readonly [key: string]: unknown;
}

export interface PsbRemoteProjectBuild {
  readonly id: string;
  readonly state?: string;
  readonly cacheHit?: boolean;
  readonly artifacts?: readonly unknown[];
  readonly [key: string]: unknown;
}

export interface PsbRemoteProjectAgentSession {
  readonly id: string;
  readonly projectId?: string;
  readonly agentKind?: string;
  readonly status?: string;
  readonly [key: string]: unknown;
}

export interface PsbRemoteProjectBridge {
  listRemoteProjectTemplates(): Promise<readonly PsbRemoteProjectTemplate[]>;
  listProjects(): Promise<readonly PsbRemoteProject[]>;
  getProject(projectId: string): Promise<PsbRemoteProject>;
  createProject(input: Record<string, unknown>): Promise<PsbRemoteProject>;
  deleteProject(projectId: string, confirmDirty?: boolean): Promise<unknown>;
  projectVcs(projectId: string, input?: PsbRemoteProjectVcsRequest): Promise<unknown>;
  projectVcsCheck(projectId: string, input?: Record<string, unknown>): Promise<unknown>;
  projectVcsRepository(projectId: string, input: PsbRemoteProjectVcsRequest): Promise<unknown>;
  projectVcsRevert(projectId: string, input: PsbRemoteProjectVcsRequest): Promise<unknown>;
  getProjectRuntimeContract(projectId: string): Promise<unknown>;
  startProjectBuild(projectId: string, input?: Record<string, unknown>): Promise<PsbRemoteProjectBuild>;
  getProjectBuild(projectId: string, taskId: string): Promise<PsbRemoteProjectBuild>;
  cancelProjectBuild(projectId: string, taskId: string): Promise<unknown>;
  listProjectBuildEvents(projectId: string, taskId: string, afterSeq?: number): Promise<unknown>;
  downloadProjectBuildArtifact(projectId: string, taskId: string, file: string): Promise<unknown>;
  projectServer(projectId: string, input?: Record<string, unknown>): Promise<unknown>;
  projectServerAction(projectId: string, input: Record<string, unknown>): Promise<unknown>;
  listProjectAgentSessions(projectId: string): Promise<readonly PsbRemoteProjectAgentSession[]>;
  createProjectAgentSession(projectId: string, input: Record<string, unknown>): Promise<{ session: Record<string, unknown>; project: PsbRemoteProject }>;
}

export const PSB_REMOTE_PROJECT_CHANNELS = {
  TEMPLATES: 'psb-remote:project-templates',
  LIST: 'psb-remote:projects',
  GET: 'psb-remote:project-get',
  CREATE: 'psb-remote:project-create',
  DELETE: 'psb-remote:project-delete',
  VCS: 'psb-remote:project-vcs',
  VCS_CHECK: 'psb-remote:project-vcs-check',
  VCS_REPOSITORY: 'psb-remote:project-vcs-repository',
  VCS_REVERT: 'psb-remote:project-vcs-revert',
  RUNTIME_CONTRACT: 'psb-remote:project-runtime-contract',
  BUILD_START: 'psb-remote:project-build-start',
  BUILD_GET: 'psb-remote:project-build-get',
  BUILD_CANCEL: 'psb-remote:project-build-cancel',
  BUILD_EVENTS: 'psb-remote:project-build-events',
  BUILD_ARTIFACT: 'psb-remote:project-build-artifact',
  SERVER: 'psb-remote:project-server',
  SERVER_ACTION: 'psb-remote:project-server-action',
  AGENT_SESSIONS: 'psb-remote:project-agent-sessions',
  AGENT_SESSION_CREATE: 'psb-remote:project-agent-session-create',
} as const;

export const PSB_REMOTE_PROJECT_ROUTES = {
  templates: '/api/cindy/remote/projects/templates',
  projects: '/api/cindy/remote/projects',
  project: (id: string) => `/api/cindy/remote/projects/${encodeURIComponent(id)}`,
  vcs: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/vcs`,
  vcsCheck: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/vcs/check`,
  vcsRepository: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/vcs/repository`,
  vcsRevert: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/vcs/revert`,
  runtimeContract: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/runtime-contract`,
  builds: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/builds`,
  build: (id: string, task: string) => `${PSB_REMOTE_PROJECT_ROUTES.builds(id)}/${encodeURIComponent(task)}`,
  buildCancel: (id: string, task: string) => `${PSB_REMOTE_PROJECT_ROUTES.build(id, task)}/cancel`,
  buildEvents: (id: string, task: string) => `${PSB_REMOTE_PROJECT_ROUTES.build(id, task)}/events`,
  buildArtifact: (id: string, task: string) => `${PSB_REMOTE_PROJECT_ROUTES.build(id, task)}/artifact`,
  server: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/server`,
  sessions: (id: string) => `${PSB_REMOTE_PROJECT_ROUTES.project(id)}/agent-sessions`,
} as const;

export function projectQuery(path: string, values: Record<string, string | number | undefined>): string {
  const query = Object.entries(values).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&');
  return query ? `${path}?${query}` : path;
}
export function isPsbProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value) && !value.includes('..');
}

export function isPsbProjectRelativePath(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 &&
    !/[\\:\u0000-\u001f\u007f]/u.test(value) &&
    value.split('/').every(part => part !== '' && part !== '..' && part !== '.');
}

/** The service identifies the main repository with null and submodules by relative path. */
export function readUnverifiedPsbProjectRepos(value: unknown): (string | null)[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, 200).filter((label): label is string | null =>
    label === null || (isPsbProjectRelativePath(label) && /^[\p{L}\p{N}_. /-]+$/u.test(label) &&
      !/\b(?:Bearer|Basic)\b/iu.test(label) && !/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/u.test(label)),
  ))];
}

export function readPsbSessionProjectId(session: { remoteProjectId?: string | null; workspaceId: string }): string | null {
  const id = session.remoteProjectId ?? (session.workspaceId.startsWith('proj:') ? session.workspaceId.slice(5) : null);
  return isPsbProjectId(id) ? id : null;
}

export const PSB_PROJECT_ERROR_CODES = [
  'PROJECT_FORBIDDEN', 'PROJECT_NOT_FOUND', 'PROJECT_QUOTA_EXCEEDED', 'PROJECT_NAME_CONFLICT',
  'PROJECT_STATE_CONFLICT', 'PROJECT_SESSION_ACTIVE', 'PROJECT_HAS_UNCOMMITTED_CHANGES',
] as const;

export type PsbProjectErrorCode = (typeof PSB_PROJECT_ERROR_CODES)[number];

export function isPsbProjectErrorCode(code: unknown): code is PsbProjectErrorCode {
  return (PSB_PROJECT_ERROR_CODES as readonly unknown[]).includes(code);
}
