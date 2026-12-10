import { describe, expect, it, vi } from 'vitest';

import { PsbClientError } from '../psbClient';
import {
  buildPsbStreamUrl,
  classifyStreamClose,
  createPsbStreamSubscriberId,
  createPsbStreamViewer,
  PSB_STREAM_MAX_BINARY_FRAME_BYTES,
} from '../streamViewer';
import type { PsbStreamViewerDeps } from '../streamViewer';
import {
  PSB_STREAM_CURSOR_MAX_BASE64_LENGTH,
  type PsbSessionStreamStatus,
  type PsbStreamCursorShape,
  type PsbStreamEvent,
} from '../../../shared/psb-remote-workspace';

const CURSOR_PNG_BASE64 = 'iVBORw0KGgo';

function cursorTextFrame(patch: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      type: 'stream.cursor',
      sessionId: 'session-1',
      serial: 1,
      width: 32,
      height: 32,
      xhot: 4,
      yhot: 4,
      imageBase64: CURSOR_PNG_BASE64,
      name: 'text',
      ...patch,
    }),
  );
}

function cursorEvents(events: PsbStreamEvent[]): PsbStreamCursorShape[] {
  return events.flatMap((event) => (event.type === 'cursor' ? [event.cursor] : []));
}

const CAPABLE_STATUS: PsbSessionStreamStatus = {
  capability: true,
  active: false,
  width: 1920,
  height: 1080,
  fps: 30,
  encoder: 'h264',
  lastErrorZh: null,
  desktopSession: null,
  reasonCode: null,
};

type SocketHandler = (...args: unknown[]) => void;

class FakeSocket {
  static instances: FakeSocket[] = [];

  readyState = 0;
  binaryType?: string;
  readonly sent: string[] = [];
  closed = false;
  terminated = false;
  readonly url: string;
  readonly options: { headers: Record<string, string>; agent?: unknown };
  private readonly handlers = new Map<string, SocketHandler>();

  constructor(url: string, options: { headers: Record<string, string>; agent?: unknown }) {
    this.url = url;
    this.options = options;
    FakeSocket.instances.push(this);
  }

  on(event: string, handler: SocketHandler): this {
    this.handlers.set(event, handler);
    return this;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.fire('close', 1000, Buffer.alloc(0));
  }

  terminate(): void {
    this.terminated = true;
    this.readyState = 3;
    this.fire('close', 1006, Buffer.alloc(0));
  }

  private fire(event: string, ...args: unknown[]): void {
    const handler = this.handlers.get(event);
    if (handler) handler(...args);
  }

  openSocket(): void {
    this.readyState = 1;
    this.fire('open');
  }

  receive(data: Buffer, isBinary = true): void {
    this.fire('message', data, isBinary);
  }

  finish(code: number, reason = ''): void {
    this.readyState = 3;
    this.fire('close', code, Buffer.from(reason, 'utf8'));
  }

  failSocket(message: string): void {
    this.fire('error', new Error(message));
  }
}

interface ViewerHarness {
  readonly viewer: ReturnType<typeof createPsbStreamViewer>;
  readonly events: PsbStreamEvent[];
  readonly subscriberId: string;
}

const TEST_SUBSCRIBER_ID = 'subscriber-test-1';

function createHarness(input?: {
  status?: PsbSessionStreamStatus;
  fetchStatus?: (sessionId: string) => Promise<PsbSessionStreamStatus>;
  createSubscriberId?: () => string;
  subscriberId?: string;
}): ViewerHarness {
  FakeSocket.instances = [];
  const events: PsbStreamEvent[] = [];
  const subscriberId = input?.subscriberId ?? TEST_SUBSCRIBER_ID;
  const viewer = createPsbStreamViewer({
    getToken: async () => ({ ok: true as const, token: 'connection-token' }),
    fetchStatus: input?.fetchStatus ?? (async () => input?.status ?? CAPABLE_STATUS),
    createHttpAgent: async () => undefined,
    emit: (event) => events.push(event),
    logger: { debug: vi.fn(), warn: vi.fn() },
    WebSocketCtor: FakeSocket as unknown as NonNullable<PsbStreamViewerDeps['WebSocketCtor']>,
    createSubscriberId: input?.createSubscriberId ?? (() => subscriberId),
  });
  return { viewer, events, subscriberId };
}

async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

describe('psbStreamViewer 串流观看端', () => {
  it('带 Bearer 与稳定 subscriberId 建连、不发控制帧，并把帧按原字节推给渲染层', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    expect(socket.options.headers).toEqual({ authorization: 'Bearer connection-token' });
    expect(socket.url).toContain('/api/cindy/remote/sessions/session-1/stream');
    expect(new URL(socket.url).searchParams.get('subscriberId')).toBe(TEST_SUBSCRIBER_ID);

    socket.openSocket();
    const status = await starting;

    expect(socket.sent).toEqual([]);
    expect(status).toMatchObject({ capability: true, active: false, width: 1920 });
    expect(events[0]).toMatchObject({ type: 'status', sessionId: 'session-1' });
    expect((events[0] as { status: PsbSessionStreamStatus }).status.active).toBe(false);

    const frameBytes = [0x00, 0x00, 0x00, 0x01, 0x67];
    socket.receive(Buffer.from(frameBytes), true);

    const frame = events.find((event) => event.type === 'frame');
    expect(frame).toBeDefined();
    expect([...new Uint8Array((frame as { payload: ArrayBuffer }).payload)]).toEqual(frameBytes);
  });

  it('超限二进制帧被丢弃（只告警一次），后续正常帧不受影响', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;
    socket.openSocket();
    await starting;
    events.length = 0;

    socket.receive(Buffer.alloc(PSB_STREAM_MAX_BINARY_FRAME_BYTES + 1), true);
    expect(events.filter((event) => event.type === 'frame')).toHaveLength(0);

    socket.receive(Buffer.from([0x01, 0x02, 0x03]), true);
    expect(events.filter((event) => event.type === 'frame')).toHaveLength(1);
  });

  it('4008 心跳超时归因为稳定 token（不是裸 ws-4008）', () => {
    const classification = classifyStreamClose({
      code: 4008,
      reason: '',
      receivedBinaryFrames: 0,
    });
    expect(classification.reason).toBe('heartbeat-timeout');
    expect(classification.detail).toEqual({
      reasonCode: null,
      desktopSession: null,
      messageZh: null,
    });
  });

  it('服务端关闭码映射成稳定 token；mid-stream 错误推 error 事件且只推一次', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    FakeSocket.instances[0].openSocket();
    await starting;

    FakeSocket.instances[0].failSocket('read ECONNRESET');
    FakeSocket.instances[0].failSocket('read ECONNRESET');

    expect(events.filter((event) => event.type === 'error')).toEqual([
      {
        type: 'error',
        sessionId: 'session-1',
        failure: {
          code: 'PSB_STREAM_UNREACHABLE',
          messageKey: 'remoteWorkspace.error.unreachable',
          message: 'read ECONNRESET',
        },
      },
    ]);

    FakeSocket.instances[0].finish(4001);

    expect(events.at(-1)).toEqual({
      type: 'closed',
      sessionId: 'session-1',
      reason: 'session-ended',
      detail: { reasonCode: null, desktopSession: null, messageZh: null },
    });
  });

  it.each([
    {
      name: '结构化 reason（没有桌面会话）→ not-ready，并带出机器码与中文人话',
      frameBytes: null,
      closeReason:
        '{"reasonCode":"NO_DESKTOP_SESSION","desktopSession":"none"}|该工作区没有正在运行的桌面会话，请先到 PSB 网页「远程控制」页签启动桌面会话。',
      expected: {
        reason: 'not-ready',
        detail: {
          reasonCode: 'NO_DESKTOP_SESSION',
          desktopSession: 'none',
          messageZh:
            '该工作区没有正在运行的桌面会话，请先到 PSB 网页「远程控制」页签启动桌面会话。',
        },
      },
    },
    {
      name: '无帧 + 无结构 reason 的 4004 → not-ready（不报慢订阅者）',
      frameBytes: null,
      closeReason: '该工作区没有正在运行的桌面会话',
      expected: {
        reason: 'not-ready',
        detail: {
          reasonCode: null,
          desktopSession: null,
          messageZh: '该工作区没有正在运行的桌面会话',
        },
      },
    },
    {
      name: '收到过帧之后的 4004 → slow-subscriber（原语义不变）',
      frameBytes: [0x00, 0x00, 0x00, 0x01, 0x67],
      closeReason: '订阅者缓冲积压超过上限，已断开。',
      expected: {
        reason: 'slow-subscriber',
        detail: {
          reasonCode: null,
          desktopSession: null,
          messageZh: '订阅者缓冲积压超过上限，已断开。',
        },
      },
    },
  ])('4004 关闭归因：$name', async ({ frameBytes, closeReason, expected }) => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;
    if (frameBytes) socket.receive(Buffer.from(frameBytes), true);
    socket.finish(4004, closeReason);

    expect(events.at(-1)).toEqual({
      type: 'closed',
      sessionId: 'session-1',
      ...expected,
    });
  });

  it.each([
    { code: 4409, reason: 'quota' },
    { code: 4001, reason: 'session-ended' },
    { code: 4404, reason: 'session-not-found' },
    { code: 4413, reason: 'control-conflict' },
    { code: 4412, reason: 'control-lost' },
  ])(
    'PSB 0.1.170 新关闭码 $code → token $reason（加性，未启用 errors=frame）',
    ({ code, reason }) => {
      expect(classifyStreamClose({ code, reason: '', receivedBinaryFrames: 0 })).toEqual({
        reason,
        detail: { reasonCode: null, desktopSession: null, messageZh: null },
      });
    },
  );

  it('同一会话重复 start：预检通过后原子替换旧连接，补发 closed(superseded)，全程不发控制帧', async () => {
    const { viewer, events } = createHarness();
    const first = viewer.start('session-1');
    await flushMicrotasks();
    FakeSocket.instances[0].openSocket();
    await first;
    const eventsBeforeRestart = events.length;

    const restarting = viewer.start('session-1');
    await flushMicrotasks();
    const firstSocket = FakeSocket.instances[0];
    const secondSocket = FakeSocket.instances[1];

    expect(firstSocket.terminated).toBe(false);
    secondSocket.openSocket();
    await restarting;

    expect(firstSocket.sent).toEqual([]);
    expect(firstSocket.terminated).toBe(true);
    const closed = events.slice(eventsBeforeRestart).filter((event) => event.type === 'closed');
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ type: 'closed', sessionId: 'session-1', reason: 'superseded' });
    const closedAt = events.indexOf(closed[0]!);
    const statusAfterClosed = events.findIndex(
      (event, index) => index > closedAt && event.type === 'status',
    );
    expect(statusAfterClosed).toBeGreaterThan(closedAt);

    expect(new URL(secondSocket.url).searchParams.get('subscriberId')).toBe(
      new URL(firstSocket.url).searchParams.get('subscriberId'),
    );
    expect(secondSocket.sent).toEqual([]);
  });

  it('重启预检失败时保留旧连接（不先拆后建，失败不挂空）', async () => {
    let failPreflight = false;
    const { viewer, events } = createHarness({
      fetchStatus: async () => {
        if (failPreflight) throw new PsbClientError(
          { code: 'PSB_UNREACHABLE', messageKey: 'remoteWorkspace.error.unreachable', message: 'boom' },
          null,
        );
        return CAPABLE_STATUS;
      },
    });
    const first = viewer.start('session-1');
    await flushMicrotasks();
    const firstSocket = FakeSocket.instances[0];
    firstSocket.openSocket();
    await first;

    failPreflight = true;
    const restarting = viewer.start('session-1').catch((cause: unknown) => cause);
    await flushMicrotasks();
    const error = await restarting;

    expect(error).toBeInstanceOf(PsbClientError);
    expect(firstSocket.terminated).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);
    firstSocket.receive(Buffer.from('still-live'), true);
    expect(events.filter((event) => event.type === 'frame')).toHaveLength(1);
  });

  it('subscriberId 在观看端实例创建时生成一次：重连/多会话复用，换个观看端才换新的', async () => {
    let generated = 0;
    const harness = createHarness({
      createSubscriberId: () => {
        generated += 1;
        return `subscriber-${generated}`;
      },
    });

    expect(generated).toBe(1);

    const first = harness.viewer.start('session-1');
    await flushMicrotasks();
    FakeSocket.instances[0].openSocket();
    await first;
    const other = harness.viewer.start('session-2');
    await flushMicrotasks();
    FakeSocket.instances[1].openSocket();
    await other;
    expect(generated).toBe(1);
    expect(new URL(FakeSocket.instances[0].url).searchParams.get('subscriberId')).toBe(
      'subscriber-1',
    );
    expect(new URL(FakeSocket.instances[1].url).searchParams.get('subscriberId')).toBe(
      'subscriber-1',
    );

    const another = createHarness({
      createSubscriberId: () => 'subscriber-second-viewer',
    });
    const starting = another.viewer.start('session-1');
    await flushMicrotasks();
    FakeSocket.instances[0].openSocket();
    await starting;
    expect(new URL(FakeSocket.instances[0].url).searchParams.get('subscriberId')).toBe(
      'subscriber-second-viewer',
    );
  });

  it('生产 subscriberId 工厂产出 UUIDv4（至少三次互不相同）', () => {
    const ids = [
      createPsbStreamSubscriberId(),
      createPsbStreamSubscriberId(),
      createPsbStreamSubscriberId(),
    ];
    const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (const id of ids) expect(id).toMatch(uuidV4);
    expect(new Set(ids).size).toBe(3);
    expect(buildPsbStreamUrl('psb-session-9', 'uuid-9')).toMatch(
      /^wss:\/\/[^/]+\/api\/cindy\/remote\/sessions\/psb-session-9\/stream\?subscriberId=uuid-9$/,
    );
  });

  it('stop 断开并发 closed(client-stopped)；客户端没有 streaming 能力时不开 socket', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;

    await viewer.stop('session-1');

    expect(socket.sent).toEqual([]);
    expect(socket.terminated).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: 'closed',
      sessionId: 'session-1',
      reason: 'client-stopped',
    });

    const incapable = createHarness({
      status: { ...CAPABLE_STATUS, capability: false, lastErrorZh: '采集未启动' },
    });
    const error = await incapable.viewer.start('session-2').catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(PsbClientError);
    expect((error as PsbClientError).failure).toMatchObject({
      code: 'PSB_STREAM_UNSUPPORTED',
      messageKey: 'remoteWorkspace.session.streamUnsupported',
    });
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('sendInput 是唯一的上行业务消息；没有活动连接时抛 PSB_STREAM_NOT_ACTIVE', async () => {
    const { viewer } = createHarness();

    const idle = await viewer
      .sendInput('session-1', { kind: 'pointermove', x: 1, y: 2 })
      .catch((cause: unknown) => cause);
    expect(idle).toBeInstanceOf(PsbClientError);
    expect((idle as PsbClientError).failure).toMatchObject({
      code: 'PSB_STREAM_NOT_ACTIVE',
      messageKey: 'remoteWorkspace.session.streamIdle',
    });

    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;

    await viewer.sendInput('session-1', { kind: 'pointermove', x: 12, y: 34 });
    expect(socket.sent).toEqual([
      JSON.stringify({ kind: 'input', event: { kind: 'pointermove', x: 12, y: 34 } }),
    ]);

    await viewer.stop('session-1');
    await expect(
      viewer.sendInput('session-1', { kind: 'keydown', key: 'a', code: 'KeyA' }),
    ).rejects.toBeInstanceOf(PsbClientError);
  });
});

describe('psbStreamViewer 宿主光标形状（stream.cursor 文本帧）', () => {
  it('合法 cursor 文本帧 → 推 cursor 事件；文本帧不进入二进制帧路径（4004 仍归因 not-ready）', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;

    socket.receive(
      Buffer.from(
        JSON.stringify({
          kind: 'status',
          status: { capability: true, active: true, width: 1280, height: 720, fps: 30 },
        }),
      ),
      false,
    );
    socket.receive(cursorTextFrame({ serial: 1, width: 16, height: 16, xhot: 0, yhot: 0 }), false);

    expect(events.filter((event) => event.type === 'status').at(-1)).toMatchObject({
      type: 'status',
      sessionId: 'session-1',
      status: { active: true, width: 1280 },
    });
    expect(cursorEvents(events)).toEqual([
      {
        serial: 1,
        width: 16,
        height: 16,
        xhot: 0,
        yhot: 0,
        imageBase64: CURSOR_PNG_BASE64,
        name: 'text',
      },
    ]);
    expect(events.filter((event) => event.type === 'frame')).toHaveLength(0);

    socket.finish(4004, '没有可观看的画面');
    expect(events.at(-1)).toMatchObject({ type: 'closed', reason: 'not-ready' });
  });

  it('连续重复 serial 去重；serial 回退也照常 emit（PSB serial 不严格单调）', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;

    socket.receive(cursorTextFrame({ serial: 5 }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([5]);

    socket.receive(cursorTextFrame({ serial: 5 }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([5]);

    socket.receive(cursorTextFrame({ serial: 4, name: 'xterm' }), false);
    socket.receive(cursorTextFrame({ serial: 3, name: 'left_side' }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([5, 4, 3]);
    expect(cursorEvents(events).map((shape) => shape.name)).toEqual(['text', 'xterm', 'left_side']);

    socket.receive(cursorTextFrame({ serial: 5 }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([5, 4, 3, 5]);
  });

  it('非法 / 超限 cursor 帧只丢自己：不推事件、不污染序号（后续合法帧仍生效）', async () => {
    const { viewer, events } = createHarness();
    const starting = viewer.start('session-1');
    await flushMicrotasks();
    const socket = FakeSocket.instances[0];
    socket.openSocket();
    await starting;

    socket.receive(cursorTextFrame({ serial: 1, width: 65 }), false);
    socket.receive(cursorTextFrame({ serial: 2, imageBase64: 'iVBORw0KGg"' }), false);
    socket.receive(
      cursorTextFrame({
        serial: 3,
        imageBase64: 'A'.repeat(PSB_STREAM_CURSOR_MAX_BASE64_LENGTH + 4),
      }),
      false,
    );
    socket.receive(cursorTextFrame({ serial: 4, xhot: 32 }), false);
    expect(events.filter((event) => event.type === 'cursor')).toHaveLength(0);
    expect(events.filter((event) => event.type === 'frame')).toHaveLength(0);

    socket.receive(cursorTextFrame({ serial: 1, width: 8, height: 8, xhot: 7, yhot: 7 }), false);
    expect(cursorEvents(events)).toEqual([
      {
        serial: 1,
        width: 8,
        height: 8,
        xhot: 7,
        yhot: 7,
        imageBase64: CURSOR_PNG_BASE64,
        name: 'text',
      },
    ]);
  });

  it('stop / 重新 start 清空序号状态：新订阅从低 serial 重新开始也生效', async () => {
    const { viewer, events } = createHarness();
    const first = viewer.start('session-1');
    await flushMicrotasks();
    const firstSocket = FakeSocket.instances[0];
    firstSocket.openSocket();
    await first;
    firstSocket.receive(cursorTextFrame({ serial: 9 }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([9]);

    await viewer.stop('session-1');

    const restarting = viewer.start('session-1');
    await flushMicrotasks();
    const secondSocket = FakeSocket.instances[1];
    secondSocket.openSocket();
    await restarting;
    secondSocket.receive(cursorTextFrame({ serial: 1 }), false);
    expect(cursorEvents(events).map((shape) => shape.serial)).toEqual([9, 1]);
  });
});
