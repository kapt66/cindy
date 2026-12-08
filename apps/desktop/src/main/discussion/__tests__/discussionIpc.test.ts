import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { createDbClientForHandle } from '../../localDb/client/createDbClientForHandle.js';
import { HOST_ONLY_AGENT_PREFIX } from '../../../shared/agentInputQueue.js';
import { SESSION_DISCUSSION_IPC as ipc, resolveSessionDiscussionMode } from '../../../shared/sessionDiscussionMode.js';
import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';
import { admitDiscussionAgentInput, readSessionCollabAccessMode, registerSessionDiscussionIpc, type SessionDiscussionIpcPorts } from '../discussionIpc.js';

let sqlite: Database.Database;
let directory: string;
const enqueue = vi.fn(async (_input: object) => {});
const broadcast = vi.fn();
const onAccessModeOff = vi.fn();
const author = { userId: 'one', displayName: 'Lin' };
function register() {
  const db = createDbClientForHandle({ db: sqlite, drizzle: drizzle(sqlite, { schema }) });
  const handlers = new Map<string, Parameters<SessionDiscussionIpcPorts['handle']>[1]>();
  registerSessionDiscussionIpc({ handle: (channel, fn) => { handlers.set(channel, fn); }, onAccessModeOff, openSession: () => ({
    db, settingsDirectory: directory, author, assertCurrent: () => {}, enqueue, broadcast,
  }) });
  return (channel: string, arg?: unknown, sid = 's') => handlers.get(channel)!({} as IpcMainInvokeEvent, sid, arg);
}
let invoke: ReturnType<typeof register>;
beforeEach(() => {
  vi.clearAllMocks();
  directory = mkdtempSync(path.join(os.tmpdir(), 'cindy-discussion-'));
  sqlite = new Database(':memory:');
  sqlite.exec(`CREATE TABLE sessions(id TEXT PRIMARY KEY, status TEXT DEFAULT 'active', cleared_at INTEGER, list_message_count INTEGER);
    CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT, client_id TEXT, role TEXT, content TEXT,
      created_at INTEGER, rewind_at INTEGER, agent_meta TEXT, agent_kind TEXT, tool_use_id TEXT, UNIQUE (session_id,client_id));
    INSERT INTO sessions(id) VALUES('s'),('other');`);
  invoke = register();
});
afterEach(() => { sqlite.close(); rmSync(directory, { recursive: true, force: true }); });

it('serializes switches with posts, persists settings across registration, and attributes ordinary discussion to the caller', async () => {
  expect(await invoke(ipc.getMode)).toEqual({ mode: 'agent', executorRoleName: 'AI', groupPostGuarded: true });
  const post = { clientId: 'p', text: 'discussion only', author: { userId: 'forged' } };
  const [, , result] = await Promise.all([invoke(ipc.setMode, 'group'), invoke(ipc.setMode, 'group'), invoke(ipc.post, post)]);
  expect(result).toMatchObject({ kind: 'human_chat' });
  expect(await invoke(ipc.post, post)).toEqual(result);
  expect(broadcast.mock.calls.map(([channel]) => channel)).toEqual(['local-db:messages:changed', ipc.modeChanged, 'local-db:messages:changed']);
  expect(broadcast.mock.lastCall?.[1].message).toMatchObject({ role: 'human_chat', content: { text: post.text, author } });
  expect(enqueue).not.toHaveBeenCalled();
  invoke = register();
  expect(await invoke(ipc.getMode)).toMatchObject({ mode: 'group' });
  expect(await invoke(ipc.getMode, undefined, 'other')).toMatchObject({ mode: 'agent' });
  await invoke(ipc.setMode, 'agent');
  await invoke(ipc.post, post);
  expect(enqueue).not.toHaveBeenCalled();
  await invoke(ipc.post, { clientId: 'u', text: 'run normally' });
  expect(enqueue).toHaveBeenCalledWith({ clientId: 'u', text: 'run normally', persistedContent: 'run normally', autoReviewUserText: 'run normally' }, null);
});

it('recovers an interrupted mode change with one durable timeline notice', async () => {
  broadcast.mockImplementationOnce(() => { throw new Error('offline'); });
  await expect(invoke(ipc.setMode, 'group')).rejects.toThrow('offline');
  expect(await register()(ipc.getMode)).toMatchObject({ mode: 'group' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 1 });
});

it('rejects ordinary text after either mode switch and returns the current mode', async () => {
  const group = { clientId: 'group', text: 'discussion only', expectedMode: 'group' };
  await invoke(ipc.setMode, 'group');
  const [, groupResult] = await Promise.all([invoke(ipc.setMode, 'agent'), invoke(ipc.post, group)]);
  expect(groupResult).toEqual({ kind: 'mode_mismatch', mode: 'agent' });
  const [, agentResult] = await Promise.all([invoke(ipc.setMode, 'group'), invoke(ipc.post, {
    clientId: 'agent', text: 'regular instruction', expectedMode: 'agent',
  })]);
  expect(agentResult).toEqual({ kind: 'mode_mismatch', mode: 'group' });
  expect(enqueue).not.toHaveBeenCalled();
  expect(await invoke(ipc.post, group)).toMatchObject({ kind: 'human_chat' });
  await invoke(ipc.setMode, 'agent');
  const remote = { channel: ipc.post, controllerDeviceId: 'peer', sharedTask: {} } as Parameters<typeof runDeviceLinkInvokeContext>[0];
  // V1 device-link strips no fields and only permits the original post envelope.
  await expect(runDeviceLinkInvokeContext(remote, () => invoke(ipc.post, { clientId: 'legacy', text: 'plain' })))
    .resolves.toEqual({ kind: 'mode_mismatch', mode: 'agent' });
  expect(enqueue).not.toHaveBeenCalled();
  await expect(runDeviceLinkInvokeContext(remote, () => invoke(ipc.post, { clientId: 'explicit', text: '@AI run' })))
    .resolves.toMatchObject({ kind: 'queued', clientId: 'explicit', contextRequiresRetryAfterRestart: true });
  expect(enqueue.mock.lastCall?.[0]).toMatchObject({
    text: '@AI run', persistedContent: '@AI run', autoReviewUserText: '@AI run',
  });
});

it.each(['enqueue', 'steer'])('serializes ordinary %s admission with a mode switch', async (operation) => {
  const accept = vi.fn(() => operation);
  const assertCurrent = () => {};
  const switching = invoke(ipc.setMode, 'group');
  const incoming = admitDiscussionAgentInput(directory, 's', accept, assertCurrent);
  await expect(incoming).rejects.toThrow(/DISCUSSION_MODE_CHANGED/);
  await switching;
  expect(accept).not.toHaveBeenCalled();
  await expect(admitDiscussionAgentInput(directory, 'other', accept, assertCurrent))
    .resolves.toBe(operation);
  await expect(invoke(ipc.post, { clientId: 'explicit', text: '@AI run' }))
    .resolves.toMatchObject({ kind: 'queued' });
  expect(enqueue).toHaveBeenCalledOnce();
  await invoke(ipc.setMode, 'agent');
  await expect(admitDiscussionAgentInput(directory, 's', accept, assertCurrent))
    .resolves.toBe(operation);
});

it.each(['exclusive', 'free'] as const)('admits explicit dual-pane AI input with single-column group mode and %s access', async access => {
  await invoke(ipc.setAccessMode, access);
  await invoke(ipc.setMode, 'group');
  const admit = vi.fn(() => 'accepted');
  const explicit = { explicitDualAiChannel: true };
  await expect(admitDiscussionAgentInput(directory, 's', admit, () => {}, explicit)).resolves.toBe('accepted');
  for (const options of [undefined, { explicitDualAiChannel: false }]) {
    await expect(admitDiscussionAgentInput(directory, 's', admit, () => {}, options)).rejects.toThrow('DISCUSSION_MODE_CHANGED');
  }
  const remote = { channel: 'maker:input:enqueue', controllerDeviceId: 'peer', sharedTask: {} } as Parameters<typeof runDeviceLinkInvokeContext>[0];
  const guest = runDeviceLinkInvokeContext(remote, () => admitDiscussionAgentInput(directory, 's', admit, () => {}, explicit));
  if (access === 'exclusive') await expect(guest).rejects.toThrow('[PERMISSION_DENIED] COLLAB_EXCLUSIVE_OWNER_ONLY');
  else await expect(guest).resolves.toBe('accepted');
  expect(admit).toHaveBeenCalledTimes(access === 'exclusive' ? 1 : 2);
});

it('fails closed for explicit dual-pane input after collaboration closes and on legacy group settings', async () => {
  const admit = vi.fn(() => true);
  const explicit = { explicitDualAiChannel: true };
  await invoke(ipc.setMode, 'group');
  await expect(admitDiscussionAgentInput(directory, 's', admit, () => {}, explicit)).rejects.toThrow('DISCUSSION_MODE_CHANGED');
  const closing = invoke(ipc.setAccessMode, 'off');
  await expect(admitDiscussionAgentInput(directory, 's', admit, () => {}, explicit)).rejects.toThrow('COLLAB_ACCESS_OFF');
  await expect(closing).resolves.toMatchObject({ mode: 'agent', accessMode: 'off' });
  const remote = { channel: 'maker:input:steer', controllerDeviceId: 'peer', sharedTask: {} } as Parameters<typeof runDeviceLinkInvokeContext>[0];
  await expect(runDeviceLinkInvokeContext(remote, () => admitDiscussionAgentInput(directory, 's', admit, () => {}, explicit)))
    .rejects.toThrow('COLLAB_ACCESS_OFF');
  expect(admit).not.toHaveBeenCalled();
  await expect(admitDiscussionAgentInput(directory, 's', admit, () => {})).resolves.toBe(true);
});

it('admits a steer synchronously and releases the mode lock while its provider reply is pending', async () => {
  const provider = Promise.withResolvers<boolean>();
  const admission = admitDiscussionAgentInput(directory, 's', () => ({ pending: provider.promise }), () => {});
  const switching = invoke(ipc.setMode, 'group');
  const result = await admission;
  await expect(switching).resolves.toMatchObject({ mode: 'group' });
  provider.resolve(true);
  await expect(result.pending).resolves.toBe(true);
});

it('keeps a failed or unsupported remote mode read distinct from a confirmed Agent route', async () => {
  const supported = vi.fn().mockResolvedValue(true);
  const read = vi.fn().mockRejectedValueOnce(new Error('probe lost'))
    .mockResolvedValueOnce({ mode: 'agent' }).mockResolvedValueOnce({ mode: 'group', groupPostGuarded: true });
  await expect(resolveSessionDiscussionMode(read, supported)).resolves.toBeUndefined();
  await expect(resolveSessionDiscussionMode(read, supported)).resolves.toBeUndefined();
  await expect(resolveSessionDiscussionMode(read, supported)).resolves.toBe('group');
  await expect(resolveSessionDiscussionMode(read, async () => false)).resolves.toBe('legacy');
  expect(read).toHaveBeenCalledTimes(3);
});

it('sends only incrementally visible discussion, including same-time ties, or one explicitly forwarded message', async () => {
  await invoke(ipc.setMode, 'group');
  const insert = sqlite.prepare('INSERT INTO messages(id,client_id,session_id,role,content,created_at,rewind_at) VALUES(?,?,?,?,?,?,?)');
  function line(id: string, at: number, role = 'human_chat', sid = 's', rewind: number | null = null) {
    insert.run(id, id, sid, role, JSON.stringify({ kind: 'message', author, text: id }), at, rewind);
  }
  line('cleared', 1); line('before', 2); line('reply', 3, 'assistant'); line('old-tie', 4); line('trigger', 4, 'user');
  line('new-tie', 4); line('latest', 5); line('rewound', 6, 'human_chat', 's', 7); line('foreign', 8, 'human_chat', 'other');
  sqlite.prepare("UPDATE sessions SET cleared_at = 1 WHERE id = 's'").run();
  let sequence = 0;
  const post = (text: string, forwardMessageId?: string) => invoke(ipc.post, { clientId: 'new-' + ++sequence, text, forwardMessageId });
  expect(await post('@AI run')).toMatchObject({ kind: 'queued', contextRequiresRetryAfterRestart: true });
  const input = enqueue.mock.lastCall![0] as ReturnType<typeof import('../discussionContextBuilder.js').buildDiscussionInput>;
  expect(input.text).toBe('@AI run');
  const prefix = input[HOST_ONLY_AGENT_PREFIX]!;
  expect(prefix).toContain('new-tie'); expect(prefix).toContain('latest');
  for (const hidden of ['before', 'old-tie', 'rewound', 'foreign', 'cleared', 'mode-changed']) expect(prefix).not.toContain(hidden);
  await post('@AI next');
  expect((enqueue.mock.lastCall![0] as typeof input)[HOST_ONLY_AGENT_PREFIX]).toBeUndefined();
  expect(await post('handle this', 'before')).toMatchObject({ kind: 'queued', contextRequiresRetryAfterRestart: true });
  const forwarded = (enqueue.mock.lastCall![0] as typeof input)[HOST_ONLY_AGENT_PREFIX]!;
  expect(forwarded).toContain('before'); expect(forwarded).not.toContain('latest');
  for (const id of ['foreign', 'rewound', 'cleared', 'reply', 'unknown']) await expect(post('forward', id)).rejects.toThrow();
  expect(enqueue).toHaveBeenCalledTimes(3);
});

it('restores unfinished discussion IDs on resend after restart, using current visibility and keeping authored text separate', async () => {
  await invoke(ipc.setMode, 'group');
  await invoke(ipc.post, { clientId: 'visible', text: 'unfinished discussion' });
  await invoke(ipc.post, { clientId: 'rewound', text: 'hidden discussion' });
  const first = { clientId: 'before-restart', text: '@AI check' };
  await expect(invoke(ipc.post, first)).resolves.toMatchObject({ contextRequiresRetryAfterRestart: true });
  await invoke(ipc.post, { clientId: 'no-new-context', text: '@AI next' });
  sqlite.prepare("UPDATE messages SET rewind_at = created_at WHERE client_id = 'rewound'").run();
  invoke = register();
  const insertTurn = sqlite.prepare(`INSERT INTO messages(id, client_id, session_id, role, content, created_at)
    VALUES (?, ?, 's', 'user', '@AI check', ?), (?, ?, 's', 'assistant', 'done', ?)`);
  // The restored queue can dispatch authored text even though its prefix was volatile.
  const replayedAt = Date.now();
  insertTurn.run('replayed-trigger', first.clientId, replayedAt, 'replayed-reply', 'replayed-reply', replayedAt + 1);
  await expect(invoke(ipc.post, { ...first, clientId: 'after-restart' }))
    .resolves.toMatchObject({ contextRequiresRetryAfterRestart: true });
  const input = enqueue.mock.lastCall![0] as ReturnType<typeof import('../discussionContextBuilder.js').buildDiscussionInput>;
  expect(input[HOST_ONLY_AGENT_PREFIX]).toContain('unfinished discussion');
  expect(input[HOST_ONLY_AGENT_PREFIX]).not.toContain('hidden discussion');
  expect(input).toMatchObject({ text: first.text, persistedContent: first.text, autoReviewUserText: first.text });

  const completedAt = replayedAt + 10;
  insertTurn.run('trigger', 'after-restart', completedAt, 'reply', 'reply', completedAt + 1);
  const now = vi.spyOn(Date, 'now').mockReturnValue(completedAt + 2);
  try {
    invoke = register();
  } finally {
    now.mockRestore();
  }
  await expect(invoke(ipc.post, { clientId: 'complete', text: '@AI again' }))
    .resolves.toEqual({ kind: 'queued', clientId: 'complete' });
});

it('persists collaboration mode, returns to agent when off, and kicks after broadcasting the switch', async () => {
  expect(readSessionCollabAccessMode(directory, 's')).toBeUndefined();
  await expect(invoke(ipc.setAccessMode, 'free')).resolves.toMatchObject({ accessMode: 'free', mode: 'agent' });
  await invoke(ipc.setMode, 'group');
  onAccessModeOff.mockImplementationOnce(sessionId => {
    expect(readSessionCollabAccessMode(directory, sessionId)).toBe('off');
    expect(broadcast.mock.lastCall).toEqual([ipc.modeChanged, {
      sessionId: 's', mode: 'agent', accessMode: 'off', executorRoleName: 'AI', groupPostGuarded: true,
    }]);
  });
  const switching = invoke(ipc.setAccessMode, 'off');
  const post = invoke(ipc.post, { clientId: 'blocked', text: 'hello', channel: 'group' });
  await expect(post).rejects.toThrow('[PRECONDITION_FAILED] COLLAB_ACCESS_OFF');
  await expect(switching).resolves.toMatchObject({ mode: 'agent', accessMode: 'off' });
  expect(onAccessModeOff).toHaveBeenCalledExactlyOnceWith('s');
  expect(sqlite.prepare('SELECT content FROM messages ORDER BY rowid DESC LIMIT 1').get())
    .toEqual({ content: '{"kind":"mode-changed","mode":"agent"}' });
  invoke = register();
  await expect(invoke(ipc.getMode)).resolves.toMatchObject({ mode: 'agent', accessMode: 'off' });
  await expect(invoke(ipc.setMode, 'group')).rejects.toThrow('COLLAB_ACCESS_OFF');
  await expect(admitDiscussionAgentInput(directory, 's', () => true, () => {})).resolves.toBe(true);
  await invoke(ipc.setAccessMode, 'exclusive');
  expect(readSessionCollabAccessMode(directory, 's')).toBe('exclusive');
  expect(readSessionCollabAccessMode(directory, 'other')).toBeUndefined();
});

it('keeps the off decision and kicks peers even if the mode-change broadcast fails', async () => {
  await invoke(ipc.setMode, 'group');
  broadcast.mockImplementationOnce(() => { throw new Error('failed to broadcast'); });
  await expect(invoke(ipc.setAccessMode, 'off')).rejects.toThrow('failed to broadcast');
  expect(onAccessModeOff).toHaveBeenCalledExactlyOnceWith('s');
  await expect(register()(ipc.getMode)).resolves.toMatchObject({ mode: 'agent', accessMode: 'off' });
  expect(sqlite.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 2 });
});

it('routes right-column text to human chat independently of the single-column mode', async () => {
  const remote = { channel: ipc.post, controllerDeviceId: 'peer', sharedTask: {} } as Parameters<typeof runDeviceLinkInvokeContext>[0];
  const reply = await runDeviceLinkInvokeContext(remote, () => invoke(ipc.post, {
    channel: 'group', expectedMode: 'group', text: 'right column', clientId: 'right',
  }));
  expect(reply).toMatchObject({ kind: 'human_chat' });
  expect(enqueue).not.toHaveBeenCalled();
  await expect(invoke(ipc.getMode)).resolves.toMatchObject({ mode: 'agent' });
  await expect(invoke(ipc.post, { clientId: 'mention', channel: 'group', text: '@AI use that' }))
    .resolves.toMatchObject({ kind: 'queued', contextRequiresRetryAfterRestart: true });
  const input = enqueue.mock.lastCall?.[0] as { [HOST_ONLY_AGENT_PREFIX]: string };
  expect(input[HOST_ONLY_AGENT_PREFIX]).toContain('right column');
});

it('permits exclusive collaboration chat and reserves Agent controls for the local owner', async () => {
  const remote = { channel: ipc.post, controllerDeviceId: 'peer', sharedTask: {} } as Parameters<typeof runDeviceLinkInvokeContext>[0];
  const guest = (channel: string, value: unknown) => Promise.resolve().then(() => runDeviceLinkInvokeContext(remote, () => invoke(channel, value)));
  await expect(guest(ipc.setAccessMode, 'exclusive')).rejects.toThrow('[PERMISSION_DENIED]');
  await invoke(ipc.setAccessMode, 'exclusive');
  await expect(guest(ipc.setMode, 'group')).rejects.toThrow('COLLAB_EXCLUSIVE_OWNER_ONLY');
  const post = { clientId: 'guest', channel: 'group', text: 'hello' };
  await expect(guest(ipc.post, post)).resolves.toMatchObject({ kind: 'human_chat' });
  for (const trigger of [{ ...post, text: '@AI go' }, { ...post, forwardMessageId: 'message' }]) {
    await expect(guest(ipc.post, trigger)).rejects.toThrow('[PERMISSION_DENIED] COLLAB_EXCLUSIVE_OWNER_ONLY');
  }
  const admit = vi.fn();
  await expect(runDeviceLinkInvokeContext(remote, () => admitDiscussionAgentInput(directory, 's', admit, () => {})))
    .rejects.toThrow('COLLAB_EXCLUSIVE_OWNER_ONLY');
  expect(admit).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
  await expect(invoke(ipc.post, { clientId: 'local', channel: 'group', text: '@AI go' })).resolves.toMatchObject({ kind: 'queued' });
  await invoke(ipc.setAccessMode, 'free');
  await expect(guest(ipc.post, { ...post, clientId: 'remote-mention', text: '@AI go' })).resolves.toMatchObject({ kind: 'queued' });
  expect(enqueue).toHaveBeenCalledTimes(2);
});

it('rejects invalid modes, missing sessions and malformed posts', async () => {
  await expect(invoke(ipc.setMode, 'invalid')).rejects.toThrow();
  await expect(invoke(ipc.getMode, undefined, 'missing')).rejects.toThrow();
  await expect(invoke(ipc.post, { text: 'missing id' })).rejects.toThrow();
  await expect(invoke(ipc.post, { clientId: 'wrong-mode', text: 'test', expectedMode: 'other' })).rejects.toThrow(/expected discussion mode/);
  await expect(invoke(ipc.setAccessMode, 'invalid')).rejects.toThrow(/Invalid collaboration access mode/);
  await expect(invoke(ipc.post, { clientId: 'wrong-channel', text: 'test', channel: 'agent' })).rejects.toThrow(/Invalid discussion channel/);
  expect(enqueue).not.toHaveBeenCalled(); expect(broadcast).not.toHaveBeenCalled();
});
