import {
  PSB_CINDY_ROUTES,
  PSB_FAILURE_DESCRIPTORS,
  PSB_TEXT_LIMITS,
  readBoundedString,
} from './psb-remote-workspace';

type PsbVcsFailureDescriptor = Extract<
  (typeof PSB_FAILURE_DESCRIPTORS)[keyof typeof PSB_FAILURE_DESCRIPTORS],
  { readonly noticeCode: string }
>;

export type WorkspaceVcsNoticeCode = PsbVcsFailureDescriptor['noticeCode'];

export const WORKSPACE_VCS_NOTICE_CODES: readonly WorkspaceVcsNoticeCode[] = Object.freeze(
  Object.values(PSB_FAILURE_DESCRIPTORS).flatMap((descriptor) =>
    descriptor.noticeCode === null ? [] : [descriptor.noticeCode as WorkspaceVcsNoticeCode],
  ),
);

const WORKSPACE_VCS_NOTICE_CODE_SET: ReadonlySet<string> = new Set(WORKSPACE_VCS_NOTICE_CODES);

export function isWorkspaceVcsNoticeCode(value: unknown): value is WorkspaceVcsNoticeCode {
  return typeof value === 'string' && WORKSPACE_VCS_NOTICE_CODE_SET.has(value);
}

const WORKSPACE_VCS_NOTICE_MESSAGE_KEYS: Readonly<Record<WorkspaceVcsNoticeCode, string>> =
  Object.fromEntries(
    Object.values(PSB_FAILURE_DESCRIPTORS).flatMap((descriptor) =>
      descriptor.noticeCode === null
        ? []
        : [[descriptor.noticeCode, descriptor.messageKey] as const],
    ),
  ) as Readonly<Record<WorkspaceVcsNoticeCode, string>>;

export const WORKSPACE_VCS_ACTION_KINDS = [
  'inspect-vcs',
  'clean-workspace',
  'continue',
  'revert-then-occupy',
  'revert-then-release',
  'revert-vcs',
  'retry',
] as const;

export type WorkspaceVcsActionKind = (typeof WORKSPACE_VCS_ACTION_KINDS)[number];

export function isWorkspaceVcsActionKind(value: unknown): value is WorkspaceVcsActionKind {
  return (
    typeof value === 'string' &&
    (WORKSPACE_VCS_ACTION_KINDS as readonly string[]).includes(value)
  );
}

export const WORKSPACE_VCS_ADVISORY_ACTION_KINDS = [
  'inspect-vcs',
  'clean-workspace',
  'continue',
] as const;

export const WORKSPACE_VCS_LEGACY_ACTION_KINDS = [
  'revert-then-occupy',
  'revert-then-release',
  'revert-vcs',
  'retry',
] as const;

export const REMOVED_WORKSPACE_VCS_ACTION_KINDS = ['force-release'] as const;

export const WORKSPACE_VCS_ACTION_METHODS = ['GET', 'POST', 'DELETE'] as const;

export type WorkspaceVcsActionMethod = (typeof WORKSPACE_VCS_ACTION_METHODS)[number];

export function isWorkspaceVcsActionMethod(value: unknown): value is WorkspaceVcsActionMethod {
  return (
    typeof value === 'string' &&
    (WORKSPACE_VCS_ACTION_METHODS as readonly string[]).includes(value)
  );
}

export const WORKSPACE_VCS_ACTION_BODY_KEYS = ['revert', 'projectIds', 'confirm'] as const;

export const WORKSPACE_VCS_WORKSPACES_PATH_PREFIX = `${PSB_CINDY_ROUTES.workspaces}/`;

export const WORKSPACE_VCS_TEXT_LIMITS = {
  projectId: 128,
  projectPath: 256,
  projectKind: 64,
  projectIds: 64,
  confirm: 64,
  descriptionZh: PSB_TEXT_LIMITS.message,
} as const;

export interface WorkspaceVcsProject {
  readonly projectId: number | string;
  readonly pathInWorkspace: string;
  readonly kind: string;
  readonly changes: number;
}

export interface WorkspaceVcsAction {
  readonly kind: WorkspaceVcsActionKind;
  readonly method?: WorkspaceVcsActionMethod;
  readonly path?: string;
  readonly body?: Readonly<Record<string, unknown>>;
  readonly descriptionZh?: string;
}

export interface WorkspaceVcsNotice {
  readonly code: WorkspaceVcsNoticeCode;
  readonly advisory: boolean;
  readonly messageZh: string;
  readonly dirty: boolean;
  readonly projects: readonly WorkspaceVcsProject[];
  readonly actions: readonly WorkspaceVcsAction[];
}

export const WORKSPACE_VCS_OPERATIONS = ['occupy', 'release', 'ensure'] as const;

export type WorkspaceVcsOperation = (typeof WORKSPACE_VCS_OPERATIONS)[number];

export interface PsbWorkspaceVcsNoticeEvent {
  readonly workspaceId: string;
  readonly operation: WorkspaceVcsOperation;
  readonly notice: WorkspaceVcsNotice | null;
}

export interface PsbWorkspaceVcsNoticeResult {
  readonly workspaceId: string;
  readonly notice: WorkspaceVcsNotice | null;
}

export interface PsbRunWorkspaceVcsActionRequest {
  readonly workspaceId: string;
  readonly kind: WorkspaceVcsActionKind;
  readonly confirm?: boolean;
}

export interface PsbRunWorkspaceVcsActionResponse {
  readonly workspaceId: string;
  readonly kind: WorkspaceVcsActionKind;
  readonly accepted: boolean;
  readonly operationId: string | null;
  readonly data: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

const MAX_PROJECTS = 64;
const MAX_ACTIONS = 8;

function readProjectId(value: unknown): number | string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > WORKSPACE_VCS_TEXT_LIMITS.projectId) return null;
  return text;
}

function parseProject(value: unknown): WorkspaceVcsProject | null {
  if (!isRecord(value)) return null;
  const projectId = readProjectId(value['projectId']);
  if (projectId === null) return null;
  const rawPath = readString(value['pathInWorkspace']);
  const pathInWorkspace = rawPath?.trim();
  if (
    !pathInWorkspace ||
    pathInWorkspace.length > WORKSPACE_VCS_TEXT_LIMITS.projectPath
  ) {
    return null;
  }
  return {
    projectId,
    pathInWorkspace,
    kind: readBoundedString(value['kind'], WORKSPACE_VCS_TEXT_LIMITS.projectKind)?.trim() ?? '',
    changes:
      typeof value['changes'] === 'number' && Number.isFinite(value['changes'])
        ? Math.max(0, Math.trunc(value['changes']))
        : 0,
  };
}

function readActionBody(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === undefined) return {} as Readonly<Record<string, unknown>>;
  if (!isRecord(value)) return null;
  for (const key of Object.keys(value)) {
    if (!(WORKSPACE_VCS_ACTION_BODY_KEYS as readonly string[]).includes(key)) return null;
  }
  const body: Record<string, unknown> = {};
  if ('revert' in value) {
    if (typeof value['revert'] !== 'boolean') return null;
    body['revert'] = value['revert'];
  }
  if ('projectIds' in value) {
    const list = value['projectIds'];
    if (
      !Array.isArray(list) ||
      list.length === 0 ||
      list.length > WORKSPACE_VCS_TEXT_LIMITS.projectIds
    ) {
      return null;
    }
    const ids: (number | string)[] = [];
    for (const entry of list) {
      const id = readProjectId(entry);
      if (id === null) return null;
      ids.push(id);
    }
    body['projectIds'] = ids;
  }
  if ('confirm' in value) {
    const confirm = value['confirm'];
    if (
      typeof confirm !== 'string' ||
      confirm.length === 0 ||
      confirm.length > WORKSPACE_VCS_TEXT_LIMITS.confirm
    ) {
      return null;
    }
    body['confirm'] = confirm;
  }
  return body;
}

export function workspaceVcsActionNeedsRequest(kind: WorkspaceVcsActionKind): boolean {
  return kind !== 'continue';
}

export function parseWorkspaceVcsAction(value: unknown): WorkspaceVcsAction | null {
  if (!isRecord(value)) return null;
  const kind = value['kind'];
  if (!isWorkspaceVcsActionKind(kind)) return null;
  const descriptionZh = readBoundedString(
    value['descriptionZh'],
    WORKSPACE_VCS_TEXT_LIMITS.descriptionZh,
  )?.trim();
  const base = {
    kind,
    ...(descriptionZh ? { descriptionZh } : {}),
  };
  if (!workspaceVcsActionNeedsRequest(kind)) {
    if (value['method'] !== undefined || value['path'] !== undefined || value['body'] !== undefined) {
      return null;
    }
    return base;
  }
  const method = value['method'];
  if (!isWorkspaceVcsActionMethod(method)) return null;
  const rawPath = readString(value['path']);
  const path = rawPath === null || rawPath.length > PSB_TEXT_LIMITS.url ? null : rawPath.trim();
  if (!path || !path.startsWith('/')) return null;
  const body = readActionBody(value['body']);
  if (body === null) return null;
  return {
    ...base,
    method,
    path,
    ...(body && Object.keys(body).length > 0 ? { body } : {}),
  };
}

export function workspaceVcsActionMethodAllowed(
  kind: WorkspaceVcsActionKind,
  method: WorkspaceVcsActionMethod | undefined,
): boolean {
  if (!workspaceVcsActionNeedsRequest(kind)) return method === undefined;
  if (!method) return false;
  switch (kind) {
    case 'inspect-vcs':
      return method === 'GET';
    case 'clean-workspace':
    case 'revert-then-occupy':
    case 'revert-vcs':
      return method === 'POST';
    case 'revert-then-release':
      return method === 'POST' || method === 'DELETE';
    case 'retry':
      return true;
    case 'continue':
      return false;
  }
}

export function parseWorkspaceVcsNotice(value: unknown): WorkspaceVcsNotice | null {
  if (!isRecord(value)) return null;
  const code = value['code'];
  if (!isWorkspaceVcsNoticeCode(code)) return null;
  const messageZh = readBoundedString(value['messageZh'], PSB_TEXT_LIMITS.message)?.trim() ?? '';
  const projects: WorkspaceVcsProject[] = [];
  if (Array.isArray(value['projects'])) {
    for (const entry of value['projects']) {
      const project = parseProject(entry);
      if (project) projects.push(project);
      if (projects.length >= MAX_PROJECTS) break;
    }
  }
  const actions: WorkspaceVcsAction[] = [];
  if (Array.isArray(value['actions'])) {
    for (const entry of value['actions']) {
      const action = parseWorkspaceVcsAction(entry);
      if (!action) continue;
      if (!workspaceVcsActionMethodAllowed(action.kind, action.method)) continue;
      if (actions.some((existing) => existing.kind === action.kind)) continue;
      actions.push(action);
      if (actions.length >= MAX_ACTIONS) break;
    }
  }
  const advisory = value['advisory'] === true;
  return {
    code,
    advisory,
    messageZh,
    dirty: value['dirty'] === true,
    projects,
    actions,
  };
}

export function findWorkspaceVcsAction(
  notice: WorkspaceVcsNotice | null | undefined,
  kind: WorkspaceVcsActionKind,
): WorkspaceVcsAction | null {
  if (!notice) return null;
  return notice.actions.find((action) => action.kind === kind) ?? null;
}

export function workspaceVcsActionIsIrreversible(kind: WorkspaceVcsActionKind): boolean {
  return (
    kind === 'clean-workspace' ||
    kind === 'revert-then-occupy' ||
    kind === 'revert-then-release' ||
    kind === 'revert-vcs'
  );
}

export function workspaceVcsActionMessageKey(kind: WorkspaceVcsActionKind): string {
  return `remoteWorkspace.vcs.action.${kind}`;
}

export function workspaceVcsNoticeMessageKey(code: WorkspaceVcsNoticeCode): string {
  return WORKSPACE_VCS_NOTICE_MESSAGE_KEYS[code];
}

export function readAdvisoryWorkspaceVcs(data: unknown): WorkspaceVcsNotice | null {
  if (!isRecord(data)) return null;
  const candidates: unknown[] = [data['vcs']];
  const workspace = data['workspace'];
  if (isRecord(workspace)) candidates.push(workspace['vcs']);
  for (const candidate of candidates) {
    const notice = parseWorkspaceVcsNotice(candidate);
    if (notice && notice.dirty) return { ...notice, advisory: true };
  }
  return null;
}
