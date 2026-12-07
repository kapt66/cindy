import type { ClientRequest, IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import {
  isMekaRemoteTaskActive,
  MEKA_REMOTE_TASK_ROUTES,
  parseMekaRemoteTaskStreamMessage,
  type MekaRemoteTaskEvent,
  type MekaRemoteTaskRecord,
  type MekaWorkspaceTaskConnectionState,
} from '../../shared/meka-remote-tasks.js';
import type { PsbConnectionTokenResult } from './psbAuth.js';
import { psbWebSocketUrl } from './psbEndpoint.js';
import { mekaTaskForRenderer, mekaTaskIdentifier, type MekaTaskClient } from './mekaTaskClient.js';

interface MekaTaskSocket {
  on(event: 'message', listener: (data: WebSocket.RawData, binary: boolean) => void): void;
  on(event: 'unexpected-response', listener: (request: ClientRequest, response: IncomingMessage) => void): void;
  on(event: 'error' | 'close', listener: () => void): void;
  terminate(): void;
}

export interface MekaTaskStreamSubscriber {
  readonly id: number;
  isCurrent(): boolean;
  send(event: MekaRemoteTaskEvent): void;
  onDispose(dispose: () => void): () => void;
}

interface MekaTaskStreamDeps {
  getScope(): string | null;
  getToken(): Promise<PsbConnectionTokenResult>;
  invalidateToken(): void;
  createHttpAgent(url: string): Promise<unknown>;
  getTaskLogs: MekaTaskClient['getTaskLogs'];
  openSocket?: (url: string, options: WebSocket.ClientOptions) => MekaTaskSocket;
  random?: () => number;
}

interface MekaTaskWindow {
  readonly subscriber: MekaTaskStreamSubscriber;
  readonly references: Set<string>;
  readonly detach: () => void;
}

interface MekaTaskConnection {
  readonly workspaceId: string;
  readonly scope: string;
  readonly windows: Map<number, MekaTaskWindow>;
  readonly tasks: Map<string, MekaRemoteTaskRecord>;
  readonly cursors: Map<string, number>;
  readonly repair: Set<string>;
  socket?: MekaTaskSocket;
  retry?: ReturnType<typeof setTimeout>;
  handshake?: ReturnType<typeof setTimeout>;
  abort?: AbortController;
  attempts: number;
  connectionState: MekaWorkspaceTaskConnectionState;
}

const MEKA_TASK_RECONNECT_MAX_MS = 30_000;
const MEKA_TASK_SNAPSHOT_TIMEOUT_MS = 15_000;
const MEKA_TASK_MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MEKA_TASK_RECENT_TERMINAL_LIMIT = 50;

export function createMekaTaskStream(deps: MekaTaskStreamDeps) {
  const connections = new Map<string, MekaTaskConnection>();
  const openSocket = deps.openSocket ?? ((url, options) => new WebSocket(url, options));
  const random = deps.random ?? Math.random;

  function mekaDisconnect(connection: MekaTaskConnection) {
    clearTimeout(connection.handshake);
    connection.abort?.abort();
    const socket = connection.socket;
    connection.socket = undefined;
    socket?.terminate();
  }

  function mekaRelease(connection: MekaTaskConnection) {
    if (connections.get(connection.workspaceId) !== connection) return;
    connections.delete(connection.workspaceId);
    clearTimeout(connection.retry);
    mekaDisconnect(connection);
    for (const window of connection.windows.values()) window.detach();
    connection.windows.clear();
  }

  function mekaCurrent(connection: MekaTaskConnection) {
    if (connections.get(connection.workspaceId) !== connection) return false;
    if (deps.getScope() === connection.scope) return true;
    mekaRelease(connection);
    return false;
  }

  function mekaDropWindow(connection: MekaTaskConnection, id: number) {
    const window = connection.windows.get(id);
    if (!window) return;
    connection.windows.delete(id);
    window.detach();
    if (!connection.windows.size) mekaRelease(connection);
  }

  function mekaEmit(connection: MekaTaskConnection, event: MekaRemoteTaskEvent, only?: number) {
    if (!mekaCurrent(connection)) return;
    for (const [id, { subscriber }] of connection.windows) {
      if (only !== undefined && id !== only) continue;
      try {
        if (subscriber.isCurrent()) {
          subscriber.send(event);
          continue;
        }
      } catch {
        // The window can be destroyed between checking and sending.
      }
      mekaDropWindow(connection, id);
    }
  }

  function mekaConnectionState(connection: MekaTaskConnection, next: MekaWorkspaceTaskConnectionState) {
    if (next === connection.connectionState) return;
    connection.connectionState = next;
    mekaEmit(connection, { workspaceId: connection.workspaceId, type: 'connectionState', connectionState: next });
  }

  function mekaRetry(connection: MekaTaskConnection, retryAfterMs = 0) {
    if (!mekaCurrent(connection) || connection.retry) return;
    for (const task of connection.tasks.values()) {
      if (isMekaRemoteTaskActive(task.state) ||
        task.lastLogSeq > (connection.cursors.get(task.taskId) ?? 0)) connection.repair.add(task.taskId);
    }
    mekaDisconnect(connection);
    mekaConnectionState(connection, 'reconnecting');
    if (!mekaCurrent(connection)) return;
    const delay = Math.min(MEKA_TASK_RECONNECT_MAX_MS, 1000 * 2 ** Math.min(connection.attempts++, 5));
    const jittered = Math.max(1000, Math.min(MEKA_TASK_RECONNECT_MAX_MS, delay * (0.8 + 0.4 * random())));
    connection.retry = setTimeout(() => {
      connection.retry = undefined;
      void mekaConnect(connection);
    }, Math.max(jittered, retryAfterMs));
    connection.retry.unref();
  }

  function mekaSyncTaskLogWatermark(connection: MekaTaskConnection, taskId: string, seq: number, truncated: boolean) {
    const task = connection.tasks.get(taskId);
    if (!task) return;
    connection.tasks.set(taskId, { ...task, lastLogSeq: Math.max(task.lastLogSeq, seq),
      logsTruncated: task.logsTruncated || truncated });
  }

  async function mekaRepairLogs(connection: MekaTaskConnection, socket: MekaTaskSocket, signal: AbortSignal) {
    for (const taskId of connection.repair) {
      if (!mekaCurrent(connection) || connection.socket !== socket) return;
      const cursor = connection.cursors.get(taskId) ?? 0;
      try {
        const logs = await deps.getTaskLogs(taskId, cursor, signal);
        if (!mekaCurrent(connection) || connection.socket !== socket) return;
        connection.cursors.set(taskId, logs.nextSeq);
        mekaSyncTaskLogWatermark(connection, taskId, logs.nextSeq, logs.truncated);
        mekaEmit(connection, {
          workspaceId: connection.workspaceId, type: 'task.log', taskId,
          entries: logs.entries, truncated: logs.truncated,
        });
        connection.repair.delete(taskId);
      } catch (error) {
        if (!mekaCurrent(connection) || connection.socket !== socket || signal.aborted) return;
        if (isIpcError(error) && (error.code === 'PSB_NOT_FOUND' || error.code === 'PERMISSION_DENIED')) {
          // A retired or no-longer-readable task cannot block the rest of this workspace.
          connection.repair.delete(taskId);
          continue;
        }
        mekaRetry(connection);
        return;
      }
    }
  }

  async function mekaConnect(connection: MekaTaskConnection) {
    if (!mekaCurrent(connection)) return;
    try {
      const query = new URLSearchParams({ workspaceId: connection.workspaceId });
      const url = psbWebSocketUrl(MEKA_REMOTE_TASK_ROUTES.stream + '?' + query);
      const [auth, agent] = await Promise.all([deps.getToken(), deps.createHttpAgent(url)]);
      if (!mekaCurrent(connection)) return;
      if (!auth.ok) {
        mekaRetry(connection);
        return;
      }
      const socket = openSocket(url, {
        headers: { authorization: `Bearer ${auth.token}` },
        agent: agent as WebSocket.ClientOptions['agent'],
        followRedirects: false,
        handshakeTimeout: MEKA_TASK_SNAPSHOT_TIMEOUT_MS,
        maxPayload: MEKA_TASK_MAX_FRAME_BYTES,
      });
      connection.socket = socket;
      const abort = new AbortController();
      connection.abort = abort;
      const current = () => mekaCurrent(connection) && connection.socket === socket;
      let hasSnapshot = false;
      // Queue bounded WS traffic during a reconnect read so the HTTP cursor and live frames
      // advance in wire order. On overflow the next connection resumes at the last delivered cursor.
      let pendingBytes = 0;
      const pending: string[] = [];
      let repairing = false;
      connection.handshake = setTimeout(() => {
        if (current()) mekaRetry(connection);
      }, MEKA_TASK_SNAPSHOT_TIMEOUT_MS);
      connection.handshake.unref();

      function mekaReceive(raw: string) {
        const message = parseMekaRemoteTaskStreamMessage(raw);
        if (!message) return;
        const { workspaceId } = connection;
        switch (message.type) {
          case 'task.snapshot': {
            if (message.tasks.some((task) => task.workspaceId !== workspaceId)) return;
            clearTimeout(connection.handshake);
            const first = !hasSnapshot;
            hasSnapshot = true;
            connection.tasks.clear();
            for (const task of message.tasks) {
              connection.tasks.set(task.taskId, mekaTaskForRenderer(task));
              mekaSyncTaskLogWatermark(connection, task.taskId, connection.cursors.get(task.taskId) ?? 0, false);
            }
            for (const taskId of connection.cursors.keys()) {
              if (!connection.tasks.has(taskId) && !connection.repair.has(taskId)) connection.cursors.delete(taskId);
            }
            mekaEmit(connection, { workspaceId, type: message.type, tasks: [...connection.tasks.values()] });
            if (first && connection.connectionState === 'reconnecting') {
              for (const task of message.tasks) {
                if (isMekaRemoteTaskActive(task.state)) connection.repair.add(task.taskId);
              }
              repairing = true;
              void mekaRepairLogs(connection, socket, abort.signal).then(() => {
                if (!current()) return;
                repairing = false;
                for (const frame of pending) {
                  if (!current()) return;
                  mekaReceive(frame);
                }
                pending.length = 0;
                pendingBytes = 0;
                if (!current()) return;
                connection.attempts = 0;
                mekaConnectionState(connection, 'connected');
              });
            } else if (first) {
              mekaConnectionState(connection, 'connected');
            }
            return;
          }
          case 'task.updated':
          case 'task.settled':
            if (!hasSnapshot || message.task.workspaceId !== workspaceId) return;
            const previous = connection.tasks.get(message.task.taskId);
            connection.tasks.set(message.task.taskId, mekaTaskForRenderer(message.task));
            mekaSyncTaskLogWatermark(connection, message.task.taskId,
              Math.max(previous?.lastLogSeq ?? 0, connection.cursors.get(message.task.taskId) ?? 0),
              previous?.logsTruncated ?? false);
            if (message.type === 'task.settled') {
              const terminal = [...connection.tasks.values()]
                .filter((task) => !isMekaRemoteTaskActive(task.state))
                .sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
              for (const expired of terminal.slice(MEKA_TASK_RECENT_TERMINAL_LIMIT)) {
                if (!connection.repair.has(expired.taskId)) {
                  connection.tasks.delete(expired.taskId);
                  connection.cursors.delete(expired.taskId);
                }
              }
            }
            const task = connection.tasks.get(message.task.taskId);
            if (task) mekaEmit(connection, { workspaceId, ...message, task } as MekaRemoteTaskEvent);
            return;
          case 'task.log': {
            if (!hasSnapshot || !connection.tasks.has(message.taskId)) return;
            const cursor = connection.cursors.get(message.taskId) ?? 0;
            const entries = message.entries.filter((entry) => entry.seq > cursor)
              .sort((left, right) => left.seq - right.seq);
            let next = cursor;
            for (const entry of entries) {
              if (entry.seq > next + 1 && !message.truncated) {
                connection.repair.add(message.taskId);
                mekaRetry(connection);
                return;
              }
              next = entry.seq;
            }
            connection.cursors.set(message.taskId, next);
            mekaSyncTaskLogWatermark(connection, message.taskId, next, message.truncated ?? false);
            if (entries.length || message.truncated) mekaEmit(connection, { workspaceId, ...message, entries });
            return;
          }
          case 'task.error':
            if (message.taskId !== undefined && !connection.tasks.has(message.taskId)) return;
            break;
        }
        mekaEmit(connection, { workspaceId, ...message });
      }

      socket.on('message', (data, binary) => {
        if (!current() || binary) return;
        const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
        const raw = bytes.toString();
        if (!repairing) {
          mekaReceive(raw);
          return;
        }
        pendingBytes += bytes.length;
        if (pendingBytes > MEKA_TASK_MAX_FRAME_BYTES) mekaRetry(connection);
        else pending.push(raw);
      });
      socket.on('unexpected-response', (_request, response) => {
        response.resume();
        if (!current()) return;
        if (response.statusCode && [400, 403, 404, 405].includes(response.statusCode)) {
          mekaDisconnect(connection);
          mekaEmit(connection, {
            workspaceId: connection.workspaceId, type: 'task.error', code: 'TASK_STREAM_UNAVAILABLE',
            messageZh: 'TASK_STREAM_UNAVAILABLE',
          });
          mekaConnectionState(connection, 'disconnected');
          mekaRelease(connection);
          return;
        }
        if (response.statusCode === 401) deps.invalidateToken();
        const retryAfter = response.headers['retry-after'];
        const ms = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter ?? '') - Date.now();
        mekaRetry(connection, Number.isFinite(ms) ? Math.max(0, Math.min(ms, 2_147_483_647)) : 0);
      });
      socket.on('error', () => { if (current()) mekaRetry(connection); });
      socket.on('close', () => { if (current()) mekaRetry(connection); });
    } catch {
      mekaRetry(connection);
    }
  }

  return {
    subscribe(workspace: string, subscription: string, subscriber: MekaTaskStreamSubscriber) {
      const workspaceId = mekaTaskIdentifier(workspace);
      const subscriptionId = mekaTaskIdentifier(subscription);
      const scope = deps.getScope();
      if (!scope || !subscriber.isCurrent()) {
        throw createIpcError('PSB_AUTH_REQUIRED', '请用当前组织身份打开 PSB 工作区。');
      }
      const existing = connections.get(workspaceId);
      const current = existing && mekaCurrent(existing) ? existing : undefined;
      const connection: MekaTaskConnection = current ?? {
        workspaceId, scope, windows: new Map(), tasks: new Map(), cursors: new Map(), repair: new Set(),
        attempts: 0, connectionState: 'disconnected',
      };
      if (!current) connections.set(workspaceId, connection);
      const window = connection.windows.get(subscriber.id);
      if (window) window.references.add(subscriptionId);
      else connection.windows.set(subscriber.id, {
        subscriber,
        references: new Set([subscriptionId]),
        detach: subscriber.onDispose(() => mekaDropWindow(connection, subscriber.id)),
      });
      mekaEmit(connection, {
        workspaceId, type: 'connectionState', connectionState: connection.connectionState,
      }, subscriber.id);
      if (connection.connectionState !== 'disconnected') {
        mekaEmit(connection, { workspaceId, type: 'task.snapshot', tasks: [...connection.tasks.values()] }, subscriber.id);
      }
      if (!current) void mekaConnect(connection);
    },
    unsubscribe(workspaceId: string, subscriptionId: string, subscriberId: number) {
      const connection = connections.get(workspaceId);
      const window = connection?.windows.get(subscriberId);
      if (!connection || !window || !window.references.delete(subscriptionId)) return;
      if (!window.references.size) mekaDropWindow(connection, subscriberId);
    },
    dispose() {
      for (const connection of connections.values()) mekaRelease(connection);
    },
  };
}

export type MekaTaskStream = ReturnType<typeof createMekaTaskStream>;
