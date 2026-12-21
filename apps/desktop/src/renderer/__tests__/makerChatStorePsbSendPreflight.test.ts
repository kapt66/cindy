import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentInputProjection, AgentInputQueuedMessage } from '../../shared/agentInputQueue';
import type {
  PsbRemoteSession,
  PsbRemoteWorkspace,
  PsbSessionStatusResult,
} from '../../shared/psb-remote-workspace';
import {
  confirmAndOccupyPsbWorkspaceDetailed,
  registerPsbOccupyConfirmationResolver,
  registerPsbOccupyWorkspaceConfirmationResolver,
} from '@/features/remote-workspace/occupyRequired';
import {
  makeOccupiedByMeWorkspace,
  makeOccupiedByOtherWorkspace,
  makePsbWorkspace,
} from '@/features/remote-workspace/__tests__/psbTestFixtures';

vi.mock('@/lib/messageService', () => ({
  list: vi.fn(async () => ({ items: [], hasMore: false, oldestId: null })),
  create: vi.fn(async () => ({}) as unknown),
  updateContent: vi.fn(async () => ({}) as unknown),
}));

vi.mock('@/lib/sessionService', () => ({
  touchUserSend: vi.fn(async () => {}),
  update: vi.fn(async () => ({})),
  get: vi.fn(async () => null),
}));

vi.mock('@/lib/sessionsBus', () => ({
  emitPatch: vi.fn(),
}));

vi.mock('@/lib/userPromptStore', () => ({
  getUserPrompt: () => 'test user prompt',
}));

vi.mock('@/lib/memorySettingsStore', () => ({
  getMakerMemoryEnabled: () => true,
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('@/lib/imageRef', () => ({
  parseUserContent: vi.fn((c: string) => ({ text: c, images: [], files: [] })),
  stringifyUserContent: vi.fn((text: string, images = [], files = []) =>
    JSON.stringify({ text, images, files }),
  ),
}));

vi.mock('@/lib/composerDraftStore', () => ({
  saveDraft: vi.fn(),
  setRemoteOptimisticAttachmentUrls: vi.fn(),
  plainTextToTiptapDoc: (s: string) => ({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }],
  }),
}));

import { makerChatStore } from '@/lib/makerChatStore';
import { toast } from '@/lib/toast';
import i18n from '@/i18n';
import { PSB_SEND_PREFLIGHT_READ_TIMEOUT_MS } from '@/features/remote-workspace/psbSendPreflight';

const t = i18n.t.bind(i18n);

const MODEL = 'claude-opus-4-7';
const EFFORT = 'medium';
const PERM = 'default';
const WD = 'C:\\workspace';
const PSB_SESSION_ID = 'psb-session-1';

function projection(
  sessionId: string,
  patch: Partial<AgentInputProjection> = {},
): AgentInputProjection {
  return {
    sessionId,
    pendingQueue: [],
    steeringQueueClientIds: [],
    queuePaused: false,
    queueExpanded: false,
    queueInteractionLocks: [],
    queueEditLocks: [],
    queueAbortPending: false,
    error: null,
    recovery: null,
    errorRetryText: null,
    credentialSwitchWait: null,
    ...patch,
  };
}

function queuedItem(clientId: string, text: string): AgentInputQueuedMessage {
  return {
    clientId,
    text,
    persistedContent: JSON.stringify({ text, images: [], files: [] }),
    model: MODEL,
    effort: EFFORT,
    permissionMode: PERM,
    workingDir: WD,
    chatMessage: {
      clientId,
      role: 'user',
      content: text,
      isStreaming: false,
      createdAt: '2026-11-27T00:00:00.000Z',
    },
    createOpts: {
      agentKind: 'claude-code',
      workingDir: WD,
      model: MODEL,
      effort: EFFORT,
      permissionMode: PERM,
      userPrompt: 'test user prompt',
      makerMemoryEnabled: true,
      displayReasoning: 'summarized',
    },
  };
}

function psbSession(): PsbRemoteSession {
  return {
    id: PSB_SESSION_ID,
    workspaceId: 'workspace-1',
    clientId: 'client-1',
    title: '远程任务',
    agentKind: 'claude-code',
    status: 'running',
    statusMessage: null,
    createdAt: '2026-11-27T00:00:00.000Z',
    updatedAt: '2026-11-27T00:00:00.000Z',
    createdBy: { personId: 'me', personName: '我', source: 'cindy' },
    webUrl: null,
  };
}

let currentWorkspace: PsbRemoteWorkspace;
let callOrder: string[];
let projectionHandler: ((projection: AgentInputProjection) => void) | null = null;
let sessionsPatchedHandler: ((data: unknown, ownerStamp?: unknown) => void) | null = null;
let sessionsReboundHandler: ((data: unknown) => void) | null = null;

const enqueue = vi.fn(async (sessionId: string, item: AgentInputQueuedMessage) => {
  callOrder.push('send');
  return projection(sessionId, { pendingQueue: [item] });
});
const steer = vi.fn(async () => {
  callOrder.push('steer');
  return true;
});
const resume = vi.fn(async (sessionId: string) => {
  callOrder.push('resume');
  return projection(sessionId, { queuePaused: false });
});
const retryLastError = vi.fn(async (sessionId: string) => {
  callOrder.push('retry');
  return projection(sessionId);
});
const getProjection = vi.fn(async (sessionId: string) => projection(sessionId));
const sessionStatus = vi.fn(async (): Promise<PsbSessionStatusResult> => ({
  session: psbSession(),
  workspace: currentWorkspace,
}));
const occupyWorkspace = vi.fn(async ({ workspaceId }: { workspaceId: string }) => {
  callOrder.push('occupy');
  currentWorkspace = makeOccupiedByMeWorkspace({ id: workspaceId });
  return { workspace: currentWorkspace };
});
const adminContext = vi.fn(async () => ({ context: null }));

function installElectronBridge(): void {
  projectionHandler = null;
  sessionsPatchedHandler = null;
  sessionsReboundHandler = null;
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  if (!w.window) w.window = {};
  w.window.electronAPI = {
    maker: {
      input: { enqueue, steer, resume, retryLastError, getProjection },
      onInputProjection: vi.fn((cb: (projection: AgentInputProjection) => void) => {
        projectionHandler = cb;
        return vi.fn();
      }),
      onEvent: vi.fn(() => vi.fn()),
      onStatusChanged: vi.fn(() => vi.fn()),
      onInteractionRequest: vi.fn(() => vi.fn()),
      onInteractionDismissed: vi.fn(() => vi.fn()),
      send: vi.fn(async () => {}),
      steer: vi.fn(async () => {}),
      generateTitle: vi.fn(async () => ({ title: 't' })),
      abortSession: vi.fn(async () => {}),
      closeSession: vi.fn(async () => {}),
      listActive: vi.fn(async () => []),
    },
    localDb: {
      messages: {
        onCreated: vi.fn(() => vi.fn()),
      },
      sessionsPush: {
        onPatched: vi.fn((cb: (data: unknown, ownerStamp?: unknown) => void) => {
          sessionsPatchedHandler = cb;
          return vi.fn();
        }),
      },
    },
    deviceLink: { invoke: vi.fn().mockResolvedValue(undefined) },
    psbRemote: {
      sessionStatus,
      occupyWorkspace,
      adminContext,
      releaseWorkspace: vi.fn(async () => ({ workspace: currentWorkspace })),
      onSessionsRebound: vi.fn((cb: (data: unknown) => void) => {
        sessionsReboundHandler = cb;
        return vi.fn();
      }),
    },
  };
}

function registerOccupyHost(approve: boolean): {
  confirm: ReturnType<typeof vi.fn>;
  sessionFallback: ReturnType<typeof vi.fn>;
} {
  const confirm = vi.fn(async () => approve);
  unregisters.push(
    registerPsbOccupyWorkspaceConfirmationResolver(async ({ workspaceId, workspaceName }) =>
      confirmAndOccupyPsbWorkspaceDetailed({
        t,
        confirm,
        bridge: { occupyWorkspace },
        workspaceId,
        workspaceName,
      }),
    ),
  );
  const sessionFallback = vi.fn(async () => false);
  unregisters.push(registerPsbOccupyConfirmationResolver(sessionFallback));
  return { confirm, sessionFallback };
}

let unregisters: Array<() => void> = [];

function seedPsbSession(sessionId: string): void {
  makerChatStore.setSessionRuntime(sessionId, { remoteHostId: `psb:${PSB_SESSION_ID}` });
}

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  unregisters = [];
  callOrder = [];
  currentWorkspace = makePsbWorkspace();
  makerChatStore.__teardownGlobalListeners();
  installElectronBridge();
});

afterEach(() => {
  for (const unregister of unregisters) unregister();
  makerChatStore.__teardownGlobalListeners();
  vi.restoreAllMocks();
});

function newSessionId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('发送前占用预检（sendMessage）', () => {
  it('空闲 + 取消：问一次确认，但不占用也不发送（无待发消息 / 失败气泡，首条状态保留）', async () => {
    const sid = newSessionId('preflight-cancel');
    seedPsbSession(sid);
    const { confirm } = registerOccupyHost(false);

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(sessionStatus).toHaveBeenCalledExactlyOnceWith({ sessionId: PSB_SESSION_ID });
    expect(confirm).toHaveBeenCalledOnce();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();

    const snapshot = makerChatStore.getSnapshot(sid);
    expect(snapshot.pendingQueue).toHaveLength(0);
    expect(snapshot.messages).toHaveLength(0);
    expect(snapshot.error).toBeNull();
    expect(snapshot.isFirstMessage).toBe(true);
  });

  it('空闲 + 确认：先显式占用一次，再发送一次（顺序在占用成功之后）', async () => {
    const sid = newSessionId('preflight-confirm');
    seedPsbSession(sid);
    const { confirm } = registerOccupyHost(true);

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(occupyWorkspace).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'workspace-1' });
    expect(enqueue).toHaveBeenCalledOnce();
    expect(callOrder).toEqual(['occupy', 'send']);
  });

  it('已由我占用（byMe）：直接发送，不弹确认、不再占用', async () => {
    const sid = newSessionId('preflight-mine');
    seedPsbSession(sid);
    currentWorkspace = makeOccupiedByMeWorkspace();
    const { confirm } = registerOccupyHost(true);

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
    expect(callOrder).toEqual(['send']);
  });

  it('他人占用：发送前拦下并给可行动提示，不发送、不产生失败气泡', async () => {
    const sid = newSessionId('preflight-other');
    seedPsbSession(sid);
    currentWorkspace = makeOccupiedByOtherWorkspace();
    const { confirm } = registerOccupyHost(true);
    const warning = vi.spyOn(toast, 'warning');

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      i18n.t('remoteWorkspace.error.occupiedByOther', { name: '张三' }),
    );
    const snapshot = makerChatStore.getSnapshot(sid);
    expect(snapshot.messages).toHaveLength(0);
    expect(snapshot.pendingQueue).toHaveLength(0);
    expect(snapshot.error).toBeNull();
  });

  it('客户端离线：发送前拦下并给离线原因，不发送、不产生失败气泡', async () => {
    const sid = newSessionId('preflight-offline');
    seedPsbSession(sid);
    currentWorkspace = makePsbWorkspace({ clientOnline: false });
    const { confirm } = registerOccupyHost(true);
    const warning = vi.spyOn(toast, 'warning');

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      i18n.t('remoteWorkspace.error.clientOffline'),
    );
    expect(makerChatStore.getSnapshot(sid).error).toBeNull();
  });

  it('空闲 + 确认后占用失败（被抢）：可行动提示（占用人名）、不发送，也不产生失败气泡', async () => {
    const sid = newSessionId('preflight-occupy-fail');
    seedPsbSession(sid);
    registerOccupyHost(true);
    occupyWorkspace.mockRejectedValueOnce(
      new Error('[PSB_WORKSPACE_OCCUPIED_BY_OTHER] 李四'),
    );
    const warning = vi.spyOn(toast, 'warning');

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(occupyWorkspace).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      i18n.t('remoteWorkspace.error.occupiedByOther', { name: '李四' }),
    );
    const snapshot = makerChatStore.getSnapshot(sid);
    expect(snapshot.messages).toHaveLength(0);
    expect(snapshot.pendingQueue).toHaveLength(0);
    expect(snapshot.error).toBeNull();
  });

  it('sessionStatus 读取失败：预检不拦（fail-open），照常交给主进程权威闸门', async () => {
    const sid = newSessionId('preflight-read-fail');
    seedPsbSession(sid);
    sessionStatus.mockRejectedValueOnce(new Error('network down'));
    const { confirm } = registerOccupyHost(true);

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it('sessionStatus 迟迟不返回（超过预检读预算）：不拦截、照常发送，避免点发送后长时间无反应', async () => {
    vi.useFakeTimers();
    try {
      const sid = newSessionId('preflight-read-slow');
      seedPsbSession(sid);
      sessionStatus.mockImplementationOnce(() => new Promise(() => {}));
      const { confirm } = registerOccupyHost(false);

      const acceptedPromise = makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);
      await vi.advanceTimersByTimeAsync(PSB_SEND_PREFLIGHT_READ_TIMEOUT_MS + 10);
      const accepted = await acceptedPromise;

      expect(accepted).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(enqueue).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('非 psb 任务：零 PSB 请求、零预检（本机发送路径不引入 await）', async () => {
    const sid = newSessionId('preflight-local');

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(true);
    expect(sessionStatus).not.toHaveBeenCalled();
    expect(occupyWorkspace).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
  });
});

describe('预检与「失败后确认」的关系（主进程仍是最终权威）', () => {
  it('预检刚占用成功、主进程闸门仍拒绝（被抢）：不再弹第二次确认，失败只落错误横幅', async () => {
    const sid = newSessionId('preflight-race');
    seedPsbSession(sid);
    const { confirm, sessionFallback } = registerOccupyHost(true);
    enqueue.mockRejectedValueOnce(
      new Error('[PSB_WORKSPACE_NOT_OCCUPIED] 这个工作区还没有被占用'),
    );

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(occupyWorkspace).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    expect(sessionFallback).not.toHaveBeenCalled();
    expect(makerChatStore.getSnapshot(sid).error).not.toBeNull();
  });

  it('预检只是放行（byMe 未占用动作）时，失败后的确认兜底仍然保留', async () => {
    const sid = newSessionId('preflight-fallback');
    seedPsbSession(sid);
    currentWorkspace = makeOccupiedByMeWorkspace();
    const { confirm, sessionFallback } = registerOccupyHost(true);
    enqueue.mockRejectedValueOnce(
      new Error('[PSB_WORKSPACE_NOT_OCCUPIED] 这个工作区还没有被占用'),
    );

    const accepted = await makerChatStore.sendMessage(sid, 'hello', MODEL, EFFORT, PERM, WD);

    expect(accepted).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(sessionFallback).toHaveBeenCalledExactlyOnceWith(sid);
  });
});

describe('队列 / 重发路径同样预检', () => {
  it('resumeQueue（队列自动 drain 前）：拦下 / 取消时不调用 main 的 resume；放行时才恢复', async () => {
    const sid = newSessionId('preflight-resume');
    makerChatStore.initGlobalListeners();
    seedPsbSession(sid);
    projectionHandler!(
      projection(sid, { pendingQueue: [queuedItem('q1', 'queued message')], queuePaused: true }),
    );
    expect(projectionHandler).toBeTypeOf('function');

    const declined = registerOccupyHost(false);
    makerChatStore.resumeQueue(sid);
    await flushPromises();
    expect(declined.confirm).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    unregisters.forEach((unregister) => unregister());
    unregisters = [];

    currentWorkspace = makeOccupiedByMeWorkspace();
    registerOccupyHost(true);
    makerChatStore.resumeQueue(sid);
    await flushPromises();
    expect(resume).toHaveBeenCalledOnce();
  });

  it('retryLastError（重发上一次失败消息）：拦下时不调用 main 的 retry', async () => {
    const sid = newSessionId('preflight-retry');
    seedPsbSession(sid);
    currentWorkspace = makeOccupiedByOtherWorkspace();
    const { confirm } = registerOccupyHost(true);

    await makerChatStore.retryLastError(sid);

    expect(confirm).not.toHaveBeenCalled();
    expect(retryLastError).not.toHaveBeenCalled();
  });
});

describe('makerChatStore syncs remoteHostId on patch and rebind pushes', () => {
  it('updates in-memory remoteHostId from localDb.sessionsPush.onPatched and psbRemote.onSessionsRebound', () => {
    const sid = newSessionId('rebind-sync');
    makerChatStore.initGlobalListeners();
    seedPsbSession(sid);
    expect(makerChatStore.getSnapshot(sid).remoteHostId).toBe(`psb:${PSB_SESSION_ID}`);
    expect(sessionsPatchedHandler).toBeTypeOf('function');
    expect(sessionsReboundHandler).toBeTypeOf('function');

    sessionsPatchedHandler!({ sessionId: sid, patch: { remoteHostId: 'psb:867abde7' } });
    expect(makerChatStore.getSnapshot(sid).remoteHostId).toBe('psb:867abde7');

    sessionsReboundHandler!({
      localSessionId: sid,
      previousRemoteHostId: 'psb:867abde7',
      remoteHostId: 'psb:99999999',
    });
    expect(makerChatStore.getSnapshot(sid).remoteHostId).toBe('psb:99999999');

    sessionsPatchedHandler!({ sessionId: sid, patch: { remoteHostId: null } });
    expect(makerChatStore.getSnapshot(sid).remoteHostId).toBeNull();
  });
});
