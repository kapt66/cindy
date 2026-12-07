import { posix, win32 } from 'node:path';
import { createIpcError, type IpcErrorCode } from '../../shared/ipc-errors.js';
import {
  isMekaRemoteCommandId,
  isMekaRemoteCommandSpec,
  isMekaRemoteTaskLogsResponse,
  isMekaRemoteTaskRecord,
  MEKA_REMOTE_TASK_ROUTES,
  parseMekaRemoteTaskStreamMessage,
  type MekaRemoteCommandCatalogResponse,
  type MekaRemoteTaskDispatchInput,
  type MekaRemoteTaskDispatchResponse,
  type MekaRemoteTaskListInput,
  type MekaRemoteTaskListResponse,
  type MekaRemoteTaskLogsResponse,
  type MekaRemoteTaskRecord,
} from '../../shared/meka-remote-tasks.js';
import type { PsbConnectionTokenResult } from './psbAuth.js';
import { assertPsbIdentifier, psbHttpUrl } from './psbEndpoint.js';

interface MekaTaskClientDeps {
  fetch(url: string, init: RequestInit): Promise<Response>;
  getToken(): Promise<PsbConnectionTokenResult>;
  getScope(): string | null;
  invalidateToken(): void;
  prepareMekaDispatch?(input: MekaRemoteTaskDispatchInput): Promise<{
    readonly input: MekaRemoteTaskDispatchInput;
    readonly canSend: () => boolean;
    readonly mekaOnRejected?: () => void;
  } | undefined>;
}

const MEKA_TASK_REQUEST_TIMEOUT_MS = 30_000;
const MEKA_TASK_RESPONSE_BYTES = 16 * 1024 * 1024;

export function mekaTaskObject(value: unknown, keys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    (keys && Object.keys(value).some((key) => !keys.includes(key)))) {
    throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
  }
  return value as Record<string, unknown>;
}

export function mekaTaskIdentifier(value: unknown): string {
  if (typeof value === 'string' && value !== '.' && value !== '..') {
    try {
      assertPsbIdentifier(value);
      encodeURIComponent(value);
      return value;
    } catch {
      // Report a fixed message at the boundary.
    }
  }
  throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
}

function mekaTaskInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max) return value;
  throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
}

function mekaTaskBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
}

function mekaTaskResultForRenderer(value: unknown, depth = 0): unknown {
  if (depth > 32) return null;
  if (typeof value === 'string') return posix.isAbsolute(value) || win32.isAbsolute(value) ? null : value;
  if (Array.isArray(value)) return value.map((item) => mekaTaskResultForRenderer(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => typeof item !== 'string' || (!posix.isAbsolute(item) && !win32.isAbsolute(item)))
    .map(([key, item]) => [key, mekaTaskResultForRenderer(item, depth + 1)]));
}

export function mekaTaskForRenderer<T extends MekaRemoteTaskRecord>(task: T): T {
  return { ...task, result: mekaTaskResultForRenderer(task.result) };
}

function mekaTaskResponseError(status: number, body: unknown, write: boolean) {
  const envelope = body as { error?: { code?: unknown; details?: { code?: unknown } } } | null;
  const code = envelope?.error?.details?.code ?? envelope?.error?.code;
  switch (code) {
    case 'WORKSPACE_NOT_OCCUPIED':
      return createIpcError('PSB_WORKSPACE_NOT_OCCUPIED', 'MEKA_TASK_OCCUPY_FIRST');
    case 'WORKSPACE_OCCUPIED_BY_OTHER':
    case 'OCCUPIED_BY_OTHER':
      return createIpcError('PSB_WORKSPACE_OCCUPIED_BY_OTHER', 'MEKA_TASK_OCCUPIED');
    case 'CLIENT_OFFLINE':
      return createIpcError('PSB_CLIENT_OFFLINE', 'MEKA_TASK_CLIENT_OFFLINE');
    case 'WORKSPACE_NOT_READY':
      return createIpcError('PSB_WORKSPACE_NOT_READY', 'MEKA_TASK_WORKSPACE_NOT_READY');
    case 'CONFIRM_REQUIRED':
    case 'CONFIRMATION_REQUIRED':
      return createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_CONFIRMATION_STALE');
    case 'UNSUPPORTED':
      return createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_UNSUPPORTED');
  }
  const reasons: Partial<Record<number, [IpcErrorCode, string]>> = {
    400: ['INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS'],
    401: ['PSB_AUTH_REQUIRED', 'MEKA_TASK_AUTH_REQUIRED'],
    403: ['PERMISSION_DENIED', 'MEKA_TASK_FORBIDDEN'],
    404: ['PSB_NOT_FOUND', 'MEKA_TASK_NOT_FOUND'],
    405: ['PRECONDITION_FAILED', 'MEKA_TASK_UNSUPPORTED'],
    409: ['PRECONDITION_FAILED', 'MEKA_TASK_CONFLICT'],
    429: ['PSB_UNREACHABLE', 'MEKA_TASK_THROTTLED'],
  };
  const [ipcCode, message] = reasons[status] ?? ['PSB_UNREACHABLE', write
    ? 'MEKA_TASK_WRITE_UNCONFIRMED'
    : 'MEKA_TASK_READ_UNAVAILABLE'];
  return createIpcError(ipcCode, message);
}

async function mekaReadTaskResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MEKA_TASK_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error('Oversized task response');
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(parts.join('')) as unknown;
  } catch {
    return null;
  }
}

export function createMekaTaskClient(deps: MekaTaskClientDeps) {
  const mekaLogReads = new Map<string, Promise<MekaRemoteTaskLogsResponse>>();
  async function mekaRequestTask<T>(
    path: string,
    parse: (data: unknown) => T | null,
    options: { body?: string; write?: boolean; signal?: AbortSignal; canSend?: () => boolean; mekaOnRejected?: () => void } = {},
  ): Promise<T> {
    const scope = deps.getScope();
    const auth = await deps.getToken().catch(() => null);
    if (deps.getScope() !== scope) throw createIpcError('PSB_AUTH_REQUIRED', 'MEKA_TASK_SCOPE_CHANGED');
    if (!auth?.ok || scope === null) {
      if (auth && !auth.ok && auth.kind === 'need-org') {
        throw createIpcError('PSB_ORG_REQUIRED', 'MEKA_TASK_ORG_REQUIRED');
      }
      if (auth && !auth.ok && auth.kind === 'signed-out') {
        throw createIpcError('PSB_AUTH_REQUIRED', 'MEKA_TASK_AUTH_REQUIRED');
      }
      throw mekaTaskResponseError(503, null, false);
    }

    const timeout = AbortSignal.timeout(MEKA_TASK_REQUEST_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    if (options.canSend && !options.canSend()) {
      throw createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_CONFIRMATION_STALE');
    }
    let response: Response;
    let envelope: unknown;
    try {
      signal.throwIfAborted();
      response = await deps.fetch(psbHttpUrl(path), {
        method: options.write ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${auth.token}`,
          accept: 'application/json',
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: options.body,
        signal,
      });
      envelope = await mekaReadTaskResponse(response);
    } catch {
      throw mekaTaskResponseError(503, null, !!options.write);
    }
    if (deps.getScope() !== scope) throw createIpcError('PSB_AUTH_REQUIRED', 'MEKA_TASK_SCOPE_CHANGED');
    if (!response.ok) {
      if ([400, 401, 403, 404, 405, 409, 429].includes(response.status)) options.mekaOnRejected?.();
      if (response.status === 401) deps.invalidateToken();
      throw mekaTaskResponseError(response.status, envelope, !!options.write);
    }
    const value = parse((envelope as { data?: unknown } | null)?.data);
    if (value === null) {
      throw createIpcError('INTERNAL', options.write
        ? 'MEKA_TASK_WRITE_UNCONFIRMED'
        : 'MEKA_TASK_READ_UNAVAILABLE');
    }
    return value;
  }

  function mekaTaskById(data: unknown, taskId: string) {
    const task = (data as { task?: unknown } | null)?.task;
    return isMekaRemoteTaskRecord(task) && task.taskId === taskId ? mekaTaskForRenderer(task) : null;
  }

  return {
    fetchCatalog: () => mekaRequestTask<MekaRemoteCommandCatalogResponse>(MEKA_REMOTE_TASK_ROUTES.catalog, (data) => {
      const commands = (data as Partial<MekaRemoteCommandCatalogResponse> | null)?.commands;
      return Array.isArray(commands) && commands.every(isMekaRemoteCommandSpec) &&
        new Set(commands.map((command) => command.id)).size === commands.length ? { commands } : null;
    }),
    async listTasks(input: MekaRemoteTaskListInput = {}) {
      const body = mekaTaskObject(input, ['workspaceId', 'clientId', 'activeOnly', 'limit']);
      const query = new URLSearchParams();
      if (body.workspaceId !== undefined) query.set('workspaceId', mekaTaskIdentifier(body.workspaceId));
      if (body.clientId !== undefined) query.set('clientId', mekaTaskIdentifier(body.clientId));
      if (body.activeOnly !== undefined) query.set('activeOnly', String(mekaTaskBoolean(body.activeOnly)));
      if (body.limit !== undefined) query.set('limit', String(mekaTaskInteger(body.limit, 0)));
      return mekaRequestTask<MekaRemoteTaskListResponse>(
        MEKA_REMOTE_TASK_ROUTES.list + (query.size ? '?' + query : ''),
        (data) => {
          const snapshot = parseMekaRemoteTaskStreamMessage({
            type: 'task.snapshot', tasks: (data as { tasks?: unknown } | null)?.tasks,
          });
          return snapshot?.type === 'task.snapshot' && snapshot.tasks.every((task) =>
            (body.workspaceId === undefined || body.workspaceId === task.workspaceId) &&
            (body.clientId === undefined || body.clientId === task.clientId))
            ? { tasks: snapshot.tasks.map(mekaTaskForRenderer) } : null;
        },
      );
    },
    async dispatchTask(input: MekaRemoteTaskDispatchInput) {
      const body = mekaTaskObject(input, ['commandId', 'workspaceId', 'clientId', 'targetKey', 'payload', 'confirm']);
      if (!isMekaRemoteCommandId(body.commandId)) {
        throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
      }
      const clientId = body.clientId === undefined ? undefined : mekaTaskIdentifier(body.clientId);
      const workspaceId = body.workspaceId == null ? undefined : mekaTaskIdentifier(body.workspaceId);
      if (!clientId && !workspaceId) throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
      if (body.targetKey != null && (typeof body.targetKey !== 'string' ||
        !body.targetKey.trim() || body.targetKey.length > 1024 || body.targetKey.includes('\0'))) {
        throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
      }
      if (body.confirm !== undefined) mekaTaskBoolean(body.confirm);
      const scope = deps.getScope();
      const prepared = await deps.prepareMekaDispatch?.({ ...input, workspaceId, clientId });
      if (body.commandId === 'workspace.release' && !prepared) {
        throw createIpcError('PRECONDITION_FAILED', 'MEKA_TASK_CONFIRMATION_STALE');
      }
      if (deps.getScope() !== scope) throw createIpcError('PSB_AUTH_REQUIRED', 'MEKA_TASK_SCOPE_CHANGED');
      let encoded: string;
      try {
        encoded = JSON.stringify(prepared?.input ?? { ...body, workspaceId, targetKey: body.targetKey ?? undefined });
      } catch {
        throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
      }
      if (Buffer.byteLength(encoded) > 16 * 1024 * 1024) {
        throw createIpcError('INVALID_PARAMS', 'MEKA_TASK_INVALID_PARAMS');
      }
      return mekaRequestTask<MekaRemoteTaskDispatchResponse>(MEKA_REMOTE_TASK_ROUTES.dispatch, (data) => {
        const result = data as Partial<MekaRemoteTaskDispatchResponse> | null;
        return isMekaRemoteTaskRecord(result?.task) && typeof result?.attached === 'boolean' &&
          result.task.commandId === body.commandId && (clientId === undefined || result.task.clientId === clientId) &&
          result.task.workspaceId === (workspaceId ?? null)
          ? { task: mekaTaskForRenderer(result.task), attached: result.attached } : null;
      }, { body: encoded, write: true, canSend: prepared?.canSend, mekaOnRejected: prepared?.mekaOnRejected });
    },
    async getTask(taskId: string) {
      const path = MEKA_REMOTE_TASK_ROUTES.detail(encodeURIComponent(mekaTaskIdentifier(taskId)));
      return mekaRequestTask(path, (data) => mekaTaskById(data, taskId));
    },
    async getTaskLogs(taskId: string, afterSeq = 0, signal?: AbortSignal) {
      const path = MEKA_REMOTE_TASK_ROUTES.logs(encodeURIComponent(mekaTaskIdentifier(taskId)));
      const cursor = mekaTaskInteger(afterSeq, 0);
      const key = JSON.stringify([deps.getScope(), taskId, cursor]);
      const pending = mekaLogReads.get(key);
      if (pending) return pending;
      const flight = mekaRequestTask(path + '?afterSeq=' + cursor, (data) =>
        isMekaRemoteTaskLogsResponse(data) && data.taskId === taskId && data.nextSeq >= cursor &&
          data.entries.every((entry) => entry.seq > cursor) ? data : null, { signal })
        .finally(() => mekaLogReads.delete(key));
      mekaLogReads.set(key, flight);
      return flight;
    },
    async cancelTask(taskId: string) {
      const path = MEKA_REMOTE_TASK_ROUTES.cancel(encodeURIComponent(mekaTaskIdentifier(taskId)));
      return mekaRequestTask(path, (data) => mekaTaskById(data, taskId), { write: true });
    },
  };
}

export type MekaTaskClient = ReturnType<typeof createMekaTaskClient>;
