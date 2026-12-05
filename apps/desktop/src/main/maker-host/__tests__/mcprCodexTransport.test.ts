import { describe, expect, it, vi } from 'vitest';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { createMcprCodexTransport } from '../codex-remote-transport';

const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => logger,
};

interface FakeStream extends ExecStreamHandle {
  written: string[];
  ended: boolean;
  killCount: number;
  emitBytes(chunk: Buffer): void;
  emitClose(): void;
}

function fakeStream(): FakeStream {
  const byteHandlers = new Set<(chunk: Buffer) => void>();
  const closeHandlers = new Set<(info: { code: number | null; signal: string | null }) => void>();
  const errorHandlers = new Set<(error: Error) => void>();
  const stream: FakeStream = {
    written: [],
    ended: false,
    killCount: 0,
    write(data) {
      stream.written.push(String(data));
      return true;
    },
    end(data) {
      if (data !== undefined) stream.written.push(String(data));
      stream.ended = true;
    },
    kill() { stream.killCount += 1; },
    onStdout() {
      return () => undefined;
    },
    onStdoutBytes(handler) {
      byteHandlers.add(handler);
      return () => byteHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    onError(handler) {
      errorHandlers.add(handler);
      return () => errorHandlers.delete(handler);
    },
    onStderr() {
      return () => undefined;
    },
    onDrain() {
      return () => undefined;
    },
    emitBytes(chunk) {
      for (const handler of byteHandlers) handler(chunk);
    },
    emitClose() {
      for (const handler of closeHandlers) handler({ code: 1000, signal: null });
    },
  };
  return stream;
}

describe('createMcprCodexTransport', () => {
  it('writes the spawn header first and drains queued NDJSON writes', async () => {
    const stream = fakeStream();
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({
        version: 1,
        cwd: '/workspace/project',
        env: { XDT_CODEX_API_KEY: 'secret' },
      }),
      logger,
      openStream: async () => stream,
    });

    const pending = transport.writeLine('{"id":1,"method":"initialize"}');
    await vi.waitFor(() => expect(stream.written).toHaveLength(2));
    await pending;

    expect(JSON.parse(stream.written[0]!)).toEqual({
      $codexBridge: {
        version: 1,
        cwd: '/workspace/project',
        env: { XDT_CODEX_API_KEY: 'secret' },
      },
    });
    expect(stream.written[1]).toBe('{"id":1,"method":"initialize"}\n');
  });

  it('preserves UTF-8 characters split across arbitrary byte chunks', async () => {
    const stream = fakeStream();
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream: async () => stream,
    });
    const lines: string[] = [];
    transport.onLine((line) => lines.push(line));
    await vi.waitFor(() => expect(stream.written).toHaveLength(1));

    const line = JSON.stringify({ id: 1, result: { content: '远程技能内容' } });
    const bytes = Buffer.from(`${line}\n`, 'utf8');
    for (let index = 0; index < bytes.length; index += 1) {
      stream.emitBytes(bytes.subarray(index, index + 1));
    }
    expect(lines).toEqual([line]);
  });

  it('fails closed before opening the tunnel when header construction fails', async () => {
    const openStream = vi.fn(async () => fakeStream());
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => {
        throw new Error('[REMOTE_CODEX_GATEWAY_KEY_REQUIRED] no key');
      },
      logger,
      openStream,
    });
    const reasons: string[] = [];
    transport.onClose((info) => reasons.push(info.reason));

    await vi.waitFor(() => expect(reasons).toHaveLength(1));
    expect(reasons[0]).toContain('GATEWAY_KEY_REQUIRED');
    expect(openStream).not.toHaveBeenCalled();
    await expect(transport.writeLine('{}')).rejects.toThrow('after close');
  });

  it('ends the byte stream and rejects later writes after close', async () => {
    const stream = fakeStream();
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream: async () => stream,
    });
    await vi.waitFor(() => expect(stream.written).toHaveLength(1));
    await transport.close();
    expect(stream.ended).toBe(true);
    await expect(transport.writeLine('{}')).rejects.toThrow('after close');
  });

  // 测试价值（engineering-conventions §3.2）
  // - 生产入口与可观察结果：`createMcprCodexTransport({ mekaScope })`；被 scope 拒绝的行
  //   必须 reject 且字节流一个字节都不写；credential lease abort 时 onClose 恰好一次并进入
  //   终态，之后 writeLine 全失败。
  // - Bug／规则依据：`docs/dev-rules/remote-model-route.md` §3.3/§7.2 —— PSB Meka 的
  //   租约/模型/会话变化后必须 fail-closed，不能继续往已经失效的 tunnel 写请求。
  // - 现有覆盖缺口：本文件只覆盖 spawn header、UTF-8 分片、bootstrap 失败与主动 close；
  //   transport 内的 mekaScope 接线（每次 writeLine 前的 assertWrite、abort→fireClose）无断言，
  //   删掉这些分支不会变红。
  // - 最小失败输入：assertWrite 对目标行抛错；AbortSignal abort。旧实现会照常写字节且不关流。
  // - tier：unit（进程内 fake ExecStreamHandle，不建真实隧道）。
  // - 实测耗时：`pnpm exec vitest run src/main/maker-host/__tests__/mcprCodexTransport.test.ts`
  //   → 6 tests 全过，Duration 3.15s（tests 377ms），未做任何真实等待。
  it('re-checks the Meka scope before every wire write and sends nothing when it rejects', async () => {
    const stream = fakeStream();
    const assertWrite = vi.fn((line?: string) => {
      if (line?.includes('"method":"thread/start"')) {
        throw new Error('[REMOTE_PROVIDER_UPDATING] Meka credential lease changed');
      }
    });
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream: async () => stream,
      mekaScope: { signal: new AbortController().signal, assertWrite },
    });
    await vi.waitFor(() => expect(stream.written).toHaveLength(1)); // spawn header only

    await expect(transport.writeLine('{"id":2,"method":"thread/start"}')).rejects.toThrow(
      '[REMOTE_PROVIDER_UPDATING]',
    );
    // assertWrite 在 stream.write 之前：被拒的行不能漏到 tunnel 上。
    expect(stream.written).toHaveLength(1);
    // 其它行仍可写 —— scope 是逐行判定的，一次拒绝不等于关闭 transport。
    await transport.writeLine('{"id":3,"method":"initialize"}');
    expect(stream.written).toHaveLength(2);
    expect(stream.written[1]).toBe('{"id":3,"method":"initialize"}\n');
  });

  it('closes the transport exactly once when the Meka credential lease aborts', async () => {
    const stream = fakeStream();
    const controller = new AbortController();
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream: async () => stream,
      mekaScope: { signal: controller.signal, assertWrite: () => undefined },
    });
    const closeReasons: string[] = [];
    transport.onClose((info) => closeReasons.push(info.reason));
    await vi.waitFor(() => expect(stream.written).toHaveLength(1));

    controller.abort();
    expect(closeReasons).toEqual(['Meka model connection changed']);
    // abort 已进入终态：显式 close 不再重复通知订阅者（close 幂等）。
    await transport.close();
    expect(closeReasons).toHaveLength(1);
    await expect(transport.writeLine('{}')).rejects.toThrow('after close');
  });

  it('starts host-egress before the bridge header and closes it with the transport', async () => {
    const stream = fakeStream();
    const order: string[] = [];
    const egress = {
      start: vi.fn(async () => {
        order.push('egress-start');
        return { endpoint: 'http://127.0.0.1:54321/deadbeefdeadbeef/v1' };
      }),
      close: vi.fn(() => {
        order.push('egress-close');
      }),
    };
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async (endpoint) => {
        order.push(`header:${endpoint ?? 'none'}`);
        return { version: 1 };
      },
      logger,
      openStream: async () => stream,
      egress,
    });

    await vi.waitFor(() => expect(stream.written).toHaveLength(1));
    expect(order).toEqual([
      'egress-start',
      'header:http://127.0.0.1:54321/deadbeefdeadbeef/v1',
    ]);
    await transport.close();
    expect(egress.close).toHaveBeenCalledTimes(1);
  });

  it('fails the session when the remote cannot start the egress proxy', async () => {
    const openStream = vi.fn(async () => fakeStream());
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream,
      egress: {
        start: async () => {
          throw new Error('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE] old remote');
        },
        close: () => undefined,
      },
    });
    const reasons: string[] = [];
    transport.onClose((info) => reasons.push(info.reason));
    await vi.waitFor(() => expect(reasons).toHaveLength(1));
    expect(reasons[0]).toContain('REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE');
    // No codex-appserver tunnel is opened when egress negotiation fails.
    expect(openStream).not.toHaveBeenCalled();
  });

  // F1/B2, unit: the prior startup and parent-close cases missed the reverse signal.
  // An egress-only disconnect on an open transport must invalidate the old endpoint and reject writes.
  it('closes an open transport when its egress disconnects independently', async () => {
    const stream = fakeStream();
    const egressCloseHandlers = new Set<(reason: string) => void>();
    const openStream = vi.fn(async () => stream);
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream,
      egress: {
        start: async () => ({ endpoint: 'http://127.0.0.1:54321/deadbeefdeadbeef/v1' }),
        close: () => undefined,
        onClose: (handler: (reason: string) => void) => {
          egressCloseHandlers.add(handler);
          return () => { egressCloseHandlers.delete(handler); };
        },
      },
    });
    const reasons: string[] = [];
    transport.onClose(info => reasons.push(info.reason));
    await transport.writeLine('{"id":1,"method":"initialize"}');

    for (const handler of egressCloseHandlers) handler('peer went silent');

    expect(reasons).toEqual(['host-egress closed: peer went silent']);
    await expect(transport.writeLine('{"id":2,"method":"turn/start"}')).rejects.toThrow('after close');
    expect(egressCloseHandlers.size).toBe(0);
    expect(openStream).toHaveBeenCalledTimes(1);
    expect(stream.killCount).toBe(1);
    expect(stream.written).toHaveLength(2);
  });

  // R1 P2, unit: an open in flight can still return a live stream after egress is gone.
  it('kills a late app-server stream after egress closes during bootstrap', async () => {
    const stream = fakeStream();
    const opening = Promise.withResolvers<FakeStream>();
    const openStarted = Promise.withResolvers<void>();
    const egress = fakeMekaEgress();
    const openStream = vi.fn(() => {
      openStarted.resolve();
      return opening.promise;
    });
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream,
      egress,
    });
    const written = expect(transport.writeLine('{"id":1,"method":"turn/start"}'))
      .rejects.toThrow('host-egress closed: peer disconnected');
    await openStarted.promise;
    egress.close('peer disconnected');
    await written;
    opening.resolve(stream);
    await opening.promise;

    expect(stream.killCount).toBe(1);
    expect(stream.written).toEqual([]);
    expect(openStream).toHaveBeenCalledOnce();
  });

  // R4 unit: a delayed app-server open must never receive another control generation's token.
  it('kills a data stream if its control channel changes before the spawn frame', async () => {
    const stream = fakeStream();
    const opening = Promise.withResolvers<FakeStream>();
    const openStarted = Promise.withResolvers<void>();
    let isCurrent = true;
    const openStream = vi.fn(() => {
      openStarted.resolve();
      return opening.promise;
    });
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({
        header: { version: 1, env: { LIZI_MCP_TOKEN: 'old-capability' } },
        bundleVersion: '0.0.12',
        isControlChannelCurrent: () => isCurrent,
      }),
      logger,
      openStream,
    });
    const pendingWrite = transport.writeLine('{"id":1,"method":"initialize"}');
    const pendingResult = Promise.allSettled([pendingWrite]);
    await openStarted.promise;
    isCurrent = false;
    opening.resolve(stream);

    expect(await pendingResult).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('control channel changed') }) },
    ]);
    expect(openStream).toHaveBeenCalledExactlyOnceWith('instance-1', '0.0.12', expect.any(AbortSignal));
    expect(stream.killCount).toBe(1);
    expect(stream.written).toEqual([]);
  });

  it('settles a parent close once when egress synchronously reports its own close', async () => {
    const egress = fakeMekaEgress();
    const openStream = vi.fn(async () => fakeStream());
    const transport = createMcprCodexTransport({
      instanceId: 'instance-1',
      buildHeader: async () => ({ version: 1 }),
      logger,
      openStream,
      egress,
    });
    const reasons: string[] = [];
    transport.onClose(info => reasons.push(info.reason));
    const closeFromEgress = vi.fn((reason: string) => transport.close(reason));
    egress.onClose(closeFromEgress);
    const written = expect(transport.writeLine('{"id":1,"method":"turn/start"}'))
      .rejects.toThrow('parent closed');

    await Promise.all([transport.close('parent closed'), transport.close('second close')]);
    await written;

    expect(reasons).toEqual(['parent closed']);
    expect(egress.close).toHaveBeenCalledExactlyOnceWith('parent closed');
    expect(closeFromEgress).toHaveBeenCalledExactlyOnceWith('parent closed');
    expect(egress.notified).toEqual(['parent closed']);
    expect(egress.subscriberCount()).toBe(0);
    expect(openStream).not.toHaveBeenCalled();
  });
});

function fakeMekaEgress() {
  const handlers = new Set<(reason: string) => void>();
  const notified: string[] = [];
  let closed = false;
  return {
    notified,
    subscriberCount: () => handlers.size,
    start: async () => ({ endpoint: 'http://127.0.0.1:54321/deadbeefdeadbeef/v1' }),
    close: vi.fn((reason: string) => {
      if (closed) return;
      closed = true;
      notified.push(reason);
      for (const handler of handlers) handler(reason);
      handlers.clear();
    }),
    onClose(handler: (reason: string) => void) {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
  };
}
