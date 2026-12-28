import type {
  WorkspaceVcsAction,
  WorkspaceVcsActionKind,
  WorkspaceVcsActionMethod,
  WorkspaceVcsNotice,
  WorkspaceVcsOperation,
} from '../../shared/psb-workspace-vcs.js';
import {
  WORKSPACE_VCS_ACTION_BODY_KEYS,
  WORKSPACE_VCS_ACTION_METHODS,
  WORKSPACE_VCS_WORKSPACES_PATH_PREFIX,
  findWorkspaceVcsAction,
  parseWorkspaceVcsNotice,
  workspaceVcsActionNeedsRequest,
} from '../../shared/psb-workspace-vcs.js';

export const PSB_WORKSPACE_VCS_NOTICE_LIMIT = 32;

const MAX_DESCRIPTION_ZH = 500;
const MAX_PROJECT_IDS = 256;
const MAX_CONFIRM_LENGTH = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnsafeChars(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f\s\\#]/.test(value);
}

export function workspaceVcsActionTarget(
  workspaceId: string,
  kind: WorkspaceVcsActionKind,
  operation: WorkspaceVcsOperation,
): { readonly method: WorkspaceVcsActionMethod; readonly path: string } | null {
  const id = workspaceId.trim();
  if (!id) return null;
  const base = `${WORKSPACE_VCS_WORKSPACES_PATH_PREFIX}${encodeURIComponent(id)}`;
  switch (kind) {
    case 'continue':
      return null;
    case 'inspect-vcs':
      return { method: 'GET', path: `${base}/vcs` };
    case 'clean-workspace':
    case 'revert-vcs':
      return { method: 'POST', path: `${base}/vcs/revert` };
    case 'revert-then-occupy':
      return { method: 'POST', path: `${base}/occupy` };
    case 'revert-then-release':
      return { method: 'DELETE', path: `${base}/occupy` };
    case 'retry':
      return operation === 'release'
        ? { method: 'DELETE', path: `${base}/occupy` }
        : { method: 'POST', path: `${base}/occupy` };
  }
}

const REMOTE_ACTION_METHODS: readonly string[] = WORKSPACE_VCS_ACTION_METHODS;

export function isAllowedWorkspaceVcsActionPath(workspaceId: string, path: string): boolean {
  const id = workspaceId.trim();
  if (!id || typeof path !== 'string' || !path.startsWith(WORKSPACE_VCS_WORKSPACES_PATH_PREFIX)) {
    return false;
  }
  if (!path.startsWith('/') || path.includes('://') || hasUnsafeChars(path) || path.includes('..')) {
    return false;
  }
  const rest = path.slice(WORKSPACE_VCS_WORKSPACES_PATH_PREFIX.length);
  const queryAt = rest.indexOf('?');
  const pathPart = queryAt >= 0 ? rest.slice(0, queryAt) : rest;
  const segments = pathPart.split('/');
  const workspaceSegment = segments[0] ?? '';
  if (!workspaceSegment) return false;
  let decodedWorkspace: string;
  try {
    decodedWorkspace = decodeURIComponent(workspaceSegment);
    for (const segment of segments) {
      const decoded = decodeURIComponent(segment);
      if (decoded === '.' || decoded === '..') return false;
    }
  } catch {
    return false;
  }
  if (decodedWorkspace !== id) return false;
  if (segments.length < 2 || segments.slice(1).join('/').length === 0) return false;
  const query = queryAt >= 0 ? rest.slice(queryAt + 1) : '';
  if (/(?:^|&)force(?:=|&|$)/i.test(query)) return false;
  return true;
}

export function sanitizeWorkspaceVcsActionBody(
  value: unknown,
): Record<string, unknown> | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => !(WORKSPACE_VCS_ACTION_BODY_KEYS as readonly string[]).includes(key))) {
    return null;
  }
  const body: Record<string, unknown> = {};
  if (value['revert'] !== undefined) {
    if (typeof value['revert'] !== 'boolean') return null;
    body['revert'] = value['revert'];
  }
  if (value['projectIds'] !== undefined) {
    const list = value['projectIds'];
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PROJECT_IDS) return null;
    const ids: (number | string)[] = [];
    for (const entry of list) {
      if (typeof entry === 'number' && Number.isFinite(entry)) ids.push(entry);
      else if (typeof entry === 'string' && entry.trim().length > 0 && entry.length <= 64) {
        ids.push(entry.trim());
      } else {
        return null;
      }
    }
    body['projectIds'] = ids;
  }
  if (value['confirm'] !== undefined) {
    const confirm = value['confirm'];
    if (typeof confirm !== 'string' || confirm.length === 0 || confirm.length > MAX_CONFIRM_LENGTH) {
      return null;
    }
    body['confirm'] = confirm;
  }
  return body;
}

function pathnameOf(path: string): string {
  const queryAt = path.indexOf('?');
  return queryAt >= 0 ? path.slice(0, queryAt) : path;
}

export function sanitizeWorkspaceVcsAction(
  workspaceId: string,
  action: WorkspaceVcsAction | null | undefined,
  operation: WorkspaceVcsOperation,
): WorkspaceVcsAction | null {
  if (!action) return null;
  const descriptionZh =
    typeof action.descriptionZh === 'string' ? action.descriptionZh.trim() : undefined;
  const base = {
    kind: action.kind,
    ...(descriptionZh && descriptionZh.length <= MAX_DESCRIPTION_ZH
      ? { descriptionZh }
      : {}),
  };
  if (!workspaceVcsActionNeedsRequest(action.kind)) {
    return action.method === undefined && action.path === undefined && action.body === undefined
      ? base
      : null;
  }
  const target = workspaceVcsActionTarget(workspaceId, action.kind, operation);
  if (!target) return null;
  if (!action.method || !action.path) return null;
  if (!REMOTE_ACTION_METHODS.includes(action.method) || action.method !== target.method) return null;
  if (!isAllowedWorkspaceVcsActionPath(workspaceId, action.path)) return null;
  if (pathnameOf(action.path) !== target.path) return null;
  const body = sanitizeWorkspaceVcsActionBody(action.body);
  if (body === null) return null;
  return {
    ...base,
    method: target.method,
    path: target.path,
    ...(body === undefined || Object.keys(body).length === 0 ? {} : { body }),
  };
}

export function sanitizeWorkspaceVcsNotice(
  workspaceId: string,
  value: unknown,
  operation: WorkspaceVcsOperation,
): WorkspaceVcsNotice | null {
  const parsed = parseWorkspaceVcsNotice(value);
  if (!parsed) return null;
  const actions: WorkspaceVcsAction[] = [];
  const seen = new Set<WorkspaceVcsActionKind>();
  for (const action of parsed.actions) {
    const sanitized = sanitizeWorkspaceVcsAction(workspaceId, action, operation);
    if (!sanitized || seen.has(sanitized.kind)) continue;
    seen.add(sanitized.kind);
    actions.push(sanitized);
  }
  return { ...parsed, actions };
}

export interface WorkspaceVcsNoticeEntry {
  readonly notice: WorkspaceVcsNotice;
  readonly operation: WorkspaceVcsOperation;
}

export interface WorkspaceVcsNoticeCache {
  remember(workspaceId: string, value: unknown, operation: WorkspaceVcsOperation): boolean;
  read(workspaceId: string): WorkspaceVcsNotice | null;
  readEntry(workspaceId: string): WorkspaceVcsNoticeEntry | null;
  findAction(workspaceId: string, kind: WorkspaceVcsActionKind): WorkspaceVcsAction | null;
  clear(workspaceId: string): boolean;
  clearAll(): void;
  size(): number;
}

export function createWorkspaceVcsNoticeCache(
  options: { limit?: number } = {},
): WorkspaceVcsNoticeCache {
  const limit = Math.max(1, options.limit ?? PSB_WORKSPACE_VCS_NOTICE_LIMIT);
  const entries = new Map<string, WorkspaceVcsNoticeEntry>();

  function touch(workspaceId: string): void {
    const current = entries.get(workspaceId);
    if (!current) return;
    entries.delete(workspaceId);
    entries.set(workspaceId, current);
    while (entries.size > limit) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  }

  return {
    remember(workspaceId, value, operation) {
      const id = workspaceId.trim();
      if (!id) return false;
      const notice = sanitizeWorkspaceVcsNotice(id, value, operation);
      if (!notice) return false;
      entries.delete(id);
      entries.set(id, { notice, operation });
      while (entries.size > limit) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
      return true;
    },
    read(workspaceId) {
      const id = workspaceId.trim();
      const entry = entries.get(id) ?? null;
      if (!entry) return null;
      touch(id);
      return entry.notice;
    },
    readEntry(workspaceId) {
      const id = workspaceId.trim();
      const entry = entries.get(id) ?? null;
      if (!entry) return null;
      touch(id);
      return entry;
    },
    findAction(workspaceId, kind) {
      const id = workspaceId.trim();
      const entry = entries.get(id);
      if (!entry) return null;
      const action = findWorkspaceVcsAction(entry.notice, kind);
      return sanitizeWorkspaceVcsAction(id, action, entry.operation);
    },
    clear(workspaceId) {
      return entries.delete(workspaceId.trim());
    },
    clearAll() {
      entries.clear();
    },
    size() {
      return entries.size;
    },
  };
}
