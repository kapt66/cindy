import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { CHANNEL_HISTORY_MAX_MESSAGES } from '@cindy/slack-hook-protocol';
import { DISCUSSION_EXECUTOR_ROLE_NAME, HUMAN_CHAT_ROLE, SESSION_DISCUSSION_IPC, isCollabAccessMode, readSessionDiscussionMode,
  type CollabAccessMode, type HumanChatAuthor, type HumanChatContent, type SessionDiscussionMode,
  type SessionDiscussionPostResult, type SessionDiscussionState } from '../../shared/sessionDiscussionMode.js';
import type { Message } from '../../renderer/lib/ccAgent.types.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { messageToCamel } from '../localDb/mapper.js';
import { writeMessageRow } from '../localDb/messageWrite.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import { requireBoundedString, requireObject, throwIpcError } from '../utils/ipcValidate.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { HOST_ONLY_AGENT_PREFIX } from '../../shared/agentInputQueue.js';
import { buildDiscussionInput, hasDiscussionReply, mentionsDiscussionExecutor, readDiscussionContext } from './discussionContextBuilder.js';

const ipc = SESSION_DISCUSSION_IPC;
export interface DiscussionSessionPorts {
  db: DbClient;
  /** Owner-scoped preferences directory, captured together with db. */
  settingsDirectory: string;
  author: HumanChatAuthor;
  assertCurrent(): void;
  /** Resolve after durable admission. Use this clientId for queue deduplication. */
  enqueue(input: ReturnType<typeof buildDiscussionInput> & { clientId: string }, expectedClearBoundaryMs: number | null): Promise<void>;
  broadcast(channel: 'local-db:messages:changed', payload: { sessionId: string; message: Message }): void;
  broadcast(channel: typeof ipc.modeChanged, payload: { sessionId: string } & SessionDiscussionState): void;
}

export interface SessionDiscussionIpcPorts {
  handle(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void;
  /** Authenticate the caller and authorize this operation on the session before returning its bound ports. */
  openSession(event: IpcMainInvokeEvent, sessionId: string, operation: 'getMode' | 'setMode' | 'setAccessMode' | 'post'): DiscussionSessionPorts;
  onAccessModeOff?(sessionId: string): void | Promise<void>;
}

interface Settings {
  mode: SessionDiscussionMode;
  accessMode?: CollabAccessMode;
  pendingNotice?: string;
  /** The queue may have accepted a trigger whose durable user row is still waiting for dispatch. */
  lastTrigger?: { clientId: string; throughMessageId?: string; contextRequiresRetryAfterRestart?: true };
  retryContext?: { instance: string; clientId: string; messageIds: string[] };
}
function readSettings(file: string, repair = true): Settings {
  const raw = readAtomicFileSync(file, { repair });
  if (raw === null) return { mode: 'agent' };
  const settings = JSON.parse(raw) as Settings;
  if (!settings || (settings.mode !== 'agent' && settings.mode !== 'group') ||
    (settings.accessMode !== undefined && !isCollabAccessMode(settings.accessMode)) ||
    (settings.pendingNotice !== undefined && typeof settings.pendingNotice !== 'string')) throw new Error('Invalid discussion settings');
  return settings;
}

const pendingAdmissions = new Map<string, Promise<unknown>>();

function discussionSettingsFile(directory: string, sessionId: string): string {
  return path.join(directory, 'discussion', createHash('sha256').update(sessionId).digest('hex') + '.json');
}

export function readSessionCollabAccessMode(settingsDirectory: string, sessionId: string): CollabAccessMode | undefined {
  return readSettings(discussionSettingsFile(settingsDirectory, sessionId), false).accessMode;
}

function assertSharedAgentAccess(accessMode: CollabAccessMode | undefined) {
  if (accessMode === 'off') throwIpcError('PRECONDITION_FAILED', 'COLLAB_ACCESS_OFF');
  if (accessMode === 'exclusive') throwIpcError('PERMISSION_DENIED', 'COLLAB_EXCLUSIVE_OWNER_ONLY');
}

function serializeDiscussionAdmission<T>(file: string, run: () => T | Promise<T>): Promise<T> {
  const action = (pendingAdmissions.get(file) ?? Promise.resolve()).catch(() => undefined).then(run);
  pendingAdmissions.set(file, action);
  return action.finally(() => {
    if (pendingAdmissions.get(file) === action) pendingAdmissions.delete(file);
  });
}

export function admitDiscussionAgentInput<T>(
  directory: string, sessionId: string, admit: () => T | Promise<T>, assertCurrent: () => void,
  options?: { explicitDualAiChannel?: boolean },
): Promise<T> {
  const file = discussionSettingsFile(directory, sessionId);
  return serializeDiscussionAdmission(file, () => {
    assertCurrent();
    const settings = readSettings(file);
    if (getDeviceLinkInvokeContext()?.sharedTask) assertSharedAgentAccess(settings.accessMode);
    const explicit = options?.explicitDualAiChannel === true;
    if (explicit && settings.accessMode === 'off') throwIpcError('PRECONDITION_FAILED', 'COLLAB_ACCESS_OFF');
    const dualAiAllowed = explicit && (settings.accessMode === 'exclusive' || settings.accessMode === 'free');
    if (settings.mode === 'group' && !dualAiAllowed) {
      throwIpcError('PRECONDITION_FAILED', 'DISCUSSION_MODE_CHANGED: The session is in team chat mode');
    }
    return admit();
  });
}

export function registerSessionDiscussionIpc(ports: SessionDiscussionIpcPorts): void {
  const instance = randomUUID();
  const startedAt = Date.now();
  function handle(operation: Parameters<SessionDiscussionIpcPorts['openSession']>[2], run: (
    scope: DiscussionSessionPorts, sessionId: string, file: string, arg: unknown, clearedAt: number | null,
  ) => Promise<unknown>) {
    ports.handle(ipc[operation], (event, session, arg) => {
      const sessionId = requireBoundedString(session, 'sessionId', 512);
      if (operation === 'setAccessMode' && getDeviceLinkInvokeContext()) {
        throwIpcError('PERMISSION_DENIED', 'Only the local session owner can change collaboration access');
      }
      const scope = ports.openSession(event, sessionId, operation);
      const file = discussionSettingsFile(scope.settingsDirectory, sessionId);
      // Serialize admission, never the execution of an Agent turn. A rejected post cannot block its successor.
      return serializeDiscussionAdmission(file, async () => {
        scope.assertCurrent();
        const sessionRow = await scope.db.queryOne<{ clearedAt: number | null }>(
          "SELECT cleared_at AS clearedAt FROM sessions WHERE id = ? AND status <> 'deleted'", [sessionId]);
        if (!sessionRow) throwIpcError('NOT_FOUND', 'Session unavailable');
        scope.assertCurrent();
        return run(scope, sessionId, file, arg, sessionRow.clearedAt);
      });
    });
  }
  function state({ mode, accessMode }: Settings): SessionDiscussionState {
    return { mode, executorRoleName: DISCUSSION_EXECUTOR_ROLE_NAME, groupPostGuarded: true,
      ...(accessMode !== undefined ? { accessMode } : {}) };
  }
  async function publish(scope: DiscussionSessionPorts, sessionId: string, clientId: string, content: HumanChatContent, clearedAt: number | null) {
    const result = await writeMessageRow(scope.db, sessionId, { clientId, role: HUMAN_CHAT_ROLE, content }, {
      assertCommit: () => scope.assertCurrent(), expectedClearBoundaryMs: clearedAt,
    });
    scope.assertCurrent();
    const message = messageToCamel(result.row);
    if (message.role !== HUMAN_CHAT_ROLE || JSON.stringify(message.content) !== JSON.stringify(content)) {
      throw new Error('Discussion message identity conflict');
    }
    scope.broadcast('local-db:messages:changed', { sessionId, message });
    return message.id;
  }
  // Retain the stable notice identity until the row and notification are delivered. A later call can finish a partial switch.
  async function finishSwitch(scope: DiscussionSessionPorts, sessionId: string, file: string, settings: Settings, clearedAt: number | null) {
    if (settings.pendingNotice) {
      // A switch committed before /clear still controls routing. Its cleared notice stays hidden.
      const existing = await scope.db.queryOne<{ createdAt: number }>(
        'SELECT created_at AS createdAt FROM messages WHERE session_id = ? AND client_id = ?', [sessionId, settings.pendingNotice]);
      scope.assertCurrent();
      if (!existing || clearedAt === null || existing.createdAt > clearedAt) {
        await publish(scope, sessionId, settings.pendingNotice, { kind: 'mode-changed', mode: settings.mode }, clearedAt);
      }
      scope.assertCurrent();
      scope.broadcast(ipc.modeChanged, { sessionId, ...state(settings) });
      delete settings.pendingNotice;
      atomicWriteFileSync(file, JSON.stringify(settings));
    }
    return state(settings);
  }
  handle('getMode', (scope, sid, file, _arg, clearedAt) => finishSwitch(scope, sid, file, readSettings(file), clearedAt));
  handle('setMode', async (scope, sid, file, mode, clearedAt) => {
    if (mode !== 'group' && mode !== 'agent') throwIpcError('INVALID_PARAMS', 'Invalid discussion mode');
    const stored = readSettings(file);
    if (stored.accessMode === 'off' && mode === 'group') throwIpcError('PRECONDITION_FAILED', 'COLLAB_ACCESS_OFF');
    if (getDeviceLinkInvokeContext()?.sharedTask) assertSharedAgentAccess(stored.accessMode);
    const current = await finishSwitch(scope, sid, file, stored, clearedAt);
    if (current.mode === mode) return current;
    scope.assertCurrent();
    const settings: Settings = { ...stored, mode, pendingNotice: 'discussion-mode:' + randomUUID() };
    atomicWriteFileSync(file, JSON.stringify(settings));
    return finishSwitch(scope, sid, file, settings, clearedAt);
  });
  handle('setAccessMode', async (scope, sid, file, accessMode, clearedAt) => {
    if (!isCollabAccessMode(accessMode)) throwIpcError('INVALID_PARAMS', 'Invalid collaboration access mode');
    const stored = readSettings(file);
    await finishSwitch(scope, sid, file, stored, clearedAt);
    scope.assertCurrent();
    const settings: Settings = { ...stored, accessMode };
    if (accessMode === 'off' && settings.mode === 'group') {
      settings.mode = 'agent';
      settings.pendingNotice = 'discussion-mode:' + randomUUID();
    }
    atomicWriteFileSync(file, JSON.stringify(settings));
    try {
      if (settings.pendingNotice) return await finishSwitch(scope, sid, file, settings, clearedAt);
      const current = state(settings);
      scope.broadcast(ipc.modeChanged, { sessionId: sid, ...current });
      return current;
    } finally {
      if (accessMode === 'off') await ports.onAccessModeOff?.(sid);
    }
  });
  handle('post', async (scope, sid, file, arg, clearedAt): Promise<SessionDiscussionPostResult> => {
    const body = requireObject(arg);
    const clientId = requireBoundedString(body.clientId, 'clientId', 256);
    if (clientId.startsWith('discussion-mode:')) throwIpcError('INVALID_PARAMS', 'Reserved message identity');
    const forwardId = body.forwardMessageId === undefined ? undefined : requireBoundedString(body.forwardMessageId, 'forwardMessageId', 512);
    const text = forwardId && (body.text === undefined || body.text === '') ? '请处理转发的这条消息。' : requireBoundedString(body.text, 'text', 128000);
    const expectedMode = readSessionDiscussionMode(body.expectedMode);
    if (body.expectedMode !== undefined && !expectedMode) throwIpcError('INVALID_PARAMS', 'Invalid expected discussion mode');
    if (body.channel !== undefined && body.channel !== 'group') throwIpcError('INVALID_PARAMS', 'Invalid discussion channel');
    const groupChannel = body.channel === 'group';
    // Shared-task v1 accepts the group post shape without expectedMode. Its normal Agent input has a separate IPC.
    const groupOnly = getDeviceLinkInvokeContext()?.sharedTask !== undefined;
    const stored = readSettings(file);
    const ordinary = !forwardId && !mentionsDiscussionExecutor(text);
    if (stored.accessMode === 'off') throwIpcError('PRECONDITION_FAILED', 'COLLAB_ACCESS_OFF');
    if (groupOnly && !ordinary) assertSharedAgentAccess(stored.accessMode);
    const current = await finishSwitch(scope, sid, file, stored, clearedAt);
    if (stored.lastTrigger?.clientId === clientId) return {
      kind: 'queued', clientId,
      ...(stored.lastTrigger.contextRequiresRetryAfterRestart ? { contextRequiresRetryAfterRestart: true } : {}),
    };
    scope.assertCurrent();
    const previous = await scope.db.queryOne<{ id: string; role: string }>(
      'SELECT id, role FROM messages WHERE session_id = ? AND client_id = ?', [sid, clientId]);
    scope.assertCurrent();
    if (previous?.role === HUMAN_CHAT_ROLE) return { kind: 'human_chat', messageId: previous.id };
    if (previous?.role === 'user') return { kind: 'queued', clientId };
    if (previous) throw new Error('Discussion message identity conflict');
    const expected = expectedMode ?? (groupOnly && ordinary ? 'group' : undefined);
    if (!groupChannel && expected && expected !== current.mode && ordinary) return { kind:'mode_mismatch', mode:current.mode };
    if ((groupChannel || current.mode === 'group') && ordinary) {
      const messageId = await publish(scope, sid, clientId, { kind: 'message', author: scope.author, text }, clearedAt);
      return { kind: 'human_chat', messageId };
    }
    const groupTrigger = groupChannel || current.mode === 'group' || expectedMode === 'group' || groupOnly || forwardId !== undefined;
    const after = stored.lastTrigger?.throughMessageId;
    // Only IDs survive a restart. Re-read current visibility before using an unfinished window.
    let retryContext = stored.retryContext;
    if (groupTrigger && retryContext) {
      // A reply from a restored queue item can have run without the in-memory prefix.
      const before = retryContext.instance === instance ? null : startedAt;
      if (await hasDiscussionReply(scope.db, sid, retryContext.clientId, before)) retryContext = undefined;
    }
    const retryIds = retryContext && retryContext.instance !== instance ? retryContext.messageIds : undefined;
    const entries = groupTrigger ? await readDiscussionContext(scope.db, sid, forwardId, after, retryIds) : [];
    // Forward supplies only the selected quote. Other already-visible discussion precedes this trigger too.
    const tail = forwardId ? await scope.db.queryOne<{ id: string }>(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'human_chat' AND rewind_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      [sid]) : entries.at(-1);
    scope.assertCurrent();
    const input = buildDiscussionInput(text, entries);
    // Queue snapshots intentionally strip the model-only discussion prefix. Surface that limit to the sender.
    const needsRetry = input[HOST_ONLY_AGENT_PREFIX] !== undefined;
    await scope.enqueue({ clientId, ...input }, clearedAt);
    scope.assertCurrent();
    if (groupTrigger) {
      stored.lastTrigger = { clientId, throughMessageId: tail?.id ?? after, ...(needsRetry ? { contextRequiresRetryAfterRestart: true } : {}) };
      stored.retryContext = needsRetry
        ? {
            instance, clientId,
            messageIds: [...new Set([
              ...(retryContext?.messageIds ?? []), ...entries.map(entry => entry.id),
            ])].slice(-CHANNEL_HISTORY_MAX_MESSAGES),
          }
        : retryContext;
      atomicWriteFileSync(file, JSON.stringify(stored));
    }
    return { kind: 'queued', clientId, ...(needsRetry ? { contextRequiresRetryAfterRestart: true } : {}) };
  });
}
