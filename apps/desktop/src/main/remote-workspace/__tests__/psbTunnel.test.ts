import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PsbTunnelError,
  buildPsbTunnelUrl,
  classifyPsbClose,
  classifyPsbHandshakeStatus,
  openPsbTunnel,
  readPsbTunnelReadyFrameCapability,
  resetPsbTunnelReadyFrameProbeForTest,
} from '../psbTunnel';
import type { PsbTunnelTokenResult } from '../psbTunnel';

class FakeSocket extends EventEmitter {
  static instances: FakeSocket[] = [];

  readyState = 1;
  binaryType?: string;
  url = 'wss://unused';
  terminate = () => {
    this.readyState = 3;
  };
  send(): void {}
  close(): void {}
}

interface SocketScript {
  frames?: Array<{ data: string | Buffer; binary: boolean }>;
  reject?: { status: number; body: string };
}

function createSocketCtor(socket: FakeSocket, script: SocketScript) {
  return class {
    constructor(_url: string) {
      FakeSocket.instances.push(socket);
      queueMicrotask(() => {
        if (script.reject) {
          const response = new EventEmitter() as EventEmitter & {
            statusCode: number;
            resume: () => void;
          };
          response.statusCode = script.reject.status;
          response.resume = () => {};
          socket.emit('unexpected-response', {}, response);
          setImmediate(() => {
            response.emit('data', Buffer.from(script.reject!.body, 'utf8'));
            response.emit('end');
          });
          return;
        }
        socket.emit('open');
        const frames = script.frames ?? [];
        let delay = 0;
        for (const frame of frames) {
          delay += 1;
          setTimeout(() => {
            socket.emit('message', Buffer.from(frame.data), frame.binary);
          }, delay);
        }
      });
      return socket;
    }
  } as never;
}

function baseDeps(socket: FakeSocket, script: SocketScript, extra: Record<string, unknown> = {}) {
  return {
    getToken: async () => ({ ok: true as const, token: 'token' }),
    WebSocketCtor: createSocketCtor(socket, script),
    ...extra,
  };
}

describe('openPsbTunnel — 握手拒绝与就绪帧', () => {
  beforeEach(() => {
    resetPsbTunnelReadyFrameProbeForTest();
    FakeSocket.instances = [];
  });

  afterEach(() => vi.useRealTimers());

  it('Upgrade 400：错误里带 PSB 的 body 原因', async () => {
    const socket = new FakeSocket();
    await expect(
      openPsbTunnel(
        'psb:session-1',
        baseDeps(socket, {
          reject: {
            status: 400,
            body: '{"error":{"code":"BAD_REQUEST","message":"mode 必须是 cc-mgr / codex-appserver / pi / exec 之一（收到 codex）。"}}',
          },
        }),
      ),
    ).rejects.toThrow(/\[PSB_TUNNEL_MODE_UNSUPPORTED\].*mode 必须是/);
  });

  it.each([
    {
      status: 403,
      body: '{"error":{"code":"FORBIDDEN","message":"先占用工作区再启动访问。","details":{"code":"WORKSPACE_NOT_OCCUPIED","workspaceId":"ws-1","action":"access-start"}}}',
      ipcCode: 'PSB_WORKSPACE_NOT_OCCUPIED',
      businessCode: 'WORKSPACE_NOT_OCCUPIED',
    },
    {
      status: 409,
      body: '{"error":{"code":"CONFLICT","message":"工作区已被李四占用。","details":{"code":"WORKSPACE_OCCUPIED_BY_OTHER","occupiedByName":"李四"}}}',
      ipcCode: 'PSB_WORKSPACE_OCCUPIED_BY_OTHER',
      businessCode: 'WORKSPACE_OCCUPIED_BY_OTHER',
    },
    {
      status: 409,
      body: '{"error":{"code":"CONFLICT","message":"隧道数量已达上限。","details":{"code":"TOO_MANY_TUNNELS"}}}',
      ipcCode: 'PSB_TOO_MANY_TUNNELS',
      businessCode: 'TOO_MANY_TUNNELS',
    },
  ])(
    'Upgrade $status 的外层 FORBIDDEN/CONFLICT 被 details.code 提升为业务码（不显示泛化码）',
    async ({ status, body, ipcCode, businessCode }) => {
      const socket = new FakeSocket();
      const error = await openPsbTunnel(
        'psb:session-1',
        baseDeps(socket, { reject: { status, body } }),
      ).catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(PsbTunnelError);
      expect((error as PsbTunnelError).code).toBe(ipcCode);
      expect((error as PsbTunnelError).failure?.code).toBe(businessCode);
      expect((error as PsbTunnelError).message.startsWith(`[${ipcCode}]`)).toBe(true);
      expect((error as PsbTunnelError).message).toMatch(/工作区|隧道/);
    },
  );

  it('没有 body 时按状态码分类（不造出空冒号）', async () => {
    const socket = new FakeSocket();
    await expect(
      openPsbTunnel('psb:session-1', baseDeps(socket, { reject: { status: 404, body: '' } })),
    ).rejects.toThrow(/^\[PSB_SESSION_NOT_FOUND\] session is not visible to this account$/);
  });

  it('等到 agent-tunnel.ready 才把句柄交出去；文本帧不进业务字节流', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const ready = '{"type":"agent-tunnel.ready","sessionId":"session-1","mode":"pi","at":1,"waitedMs":5}';
    const opened = openPsbTunnel('psb:session-1', baseDeps(socket, {}));
    await vi.advanceTimersByTimeAsync(0);
    await expect(Promise.race([opened, Promise.resolve(null)])).resolves.toBeNull();

    socket.emit('message', Buffer.from(ready), false);
    await vi.advanceTimersByTimeAsync(0);
    await expect(Promise.race([opened, Promise.resolve(null)])).resolves.not.toBeNull();
    const handle = await opened;
    const received: string[] = [];
    handle.onStdout((chunk) => received.push(chunk));
    socket.emit('message', Buffer.from(ready), false);
    socket.emit('message', Buffer.from('hello-bytes'), true);
    expect(received.join('')).toBe('hello-bytes');
  });

  it('超时没有 ready 帧时按老行为继续（老服务端兼容）', async () => {
    const socket = new FakeSocket();
    const handle = await openPsbTunnel(
      'psb:session-1',
      baseDeps(socket, { frames: [{ data: 'early-bytes', binary: true }] }, { readyTimeoutMs: 10 }),
    );
    expect(handle).toBeTruthy();
    expect(readPsbTunnelReadyFrameCapability()).toBe('unsupported');
  });

  it('就绪前到达的 binary 帧不丢：句柄交给调用方、首个订阅者出现时按序回放', async () => {
    const socket = new FakeSocket();
    const handle = await openPsbTunnel(
      'psb:session-1',
      baseDeps(socket, {
        frames: [
          { data: 'early-bytes', binary: true },
          { data: '{"type":"agent-tunnel.ready","mode":"cc-mgr"}', binary: false },
        ],
      }),
    );
    const received: string[] = [];
    handle.onStdout((chunk) => received.push(chunk));
    expect(received.join('')).toBe('early-bytes');
    expect(readPsbTunnelReadyFrameCapability()).toBe('supported');
  });

  it('探测到老服务端不支持 ready 帧后，后续连接在 open 时立即交句柄（不再固定等 5s）', async () => {
    vi.useFakeTimers();
    const first = new FakeSocket();
    const probe = openPsbTunnel(
      'psb:session-1',
      baseDeps(first, {}, { readyTimeoutMs: 5 }),
    );
    await vi.advanceTimersByTimeAsync(5);
    await expect(Promise.race([probe, Promise.resolve(null)])).resolves.not.toBeNull();
    expect(readPsbTunnelReadyFrameCapability()).toBe('unsupported');

    const second = new FakeSocket();
    const opened = openPsbTunnel('psb:session-2', baseDeps(second, {}));
    await vi.advanceTimersByTimeAsync(0);
    await expect(Promise.race([opened, Promise.resolve(null)])).resolves.not.toBeNull();
  });

  it('就绪前业务字节超过 1MiB：丢最旧的帧，且只 warn 一次（不静默丢业务字节）', async () => {
    const socket = new FakeSocket();
    const warn = vi.fn();
    const chunk = 512 * 1024;
    const handle = await openPsbTunnel('psb:session-1', {
      ...baseDeps(
        socket,
        {
          frames: [
            { data: Buffer.alloc(chunk, 1), binary: true },
            { data: Buffer.alloc(chunk, 2), binary: true },
            { data: Buffer.alloc(chunk, 3), binary: true },
          ],
        },
        { readyTimeoutMs: 40 },
      ),
      logger: { warn },
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('pre-ready');
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      sessionId: 'session-1',
      mode: 'cc-mgr',
      limitBytes: 1024 * 1024,
      frames: 1,
    });

    let total = 0;
    handle.onStdoutBytes((bytes) => {
      total += bytes.byteLength;
    });
    expect(total).toBe(2 * chunk);
  });

  it('取 token 失败按身份归因（不再一律 AUTH_REQUIRED）：未登录/非企业组织 vs 签发通道失败', async () => {
    const cases: ReadonlyArray<{
      readonly token: PsbTunnelTokenResult;
      readonly code: string;
      readonly messageKey: string;
    }> = [
      {
        token: { ok: false, kind: 'signed-out', reasonKey: 'remoteWorkspace.status.needLogin' },
        code: 'PSB_AUTH_REQUIRED',
        messageKey: 'remoteWorkspace.status.needLogin',
      },
      {
        token: { ok: false, kind: 'need-org', reasonKey: 'remoteWorkspace.status.needOrg' },
        code: 'PSB_AUTH_REQUIRED',
        messageKey: 'remoteWorkspace.status.needOrg',
      },
      {
        token: { ok: false, reasonKey: 'remoteWorkspace.error.auth' },
        code: 'PSB_TUNNEL_UNREACHABLE',
        messageKey: 'remoteWorkspace.error.unreachable',
      },
    ];
    for (const item of cases) {
      const socket = new FakeSocket();
      const error = await openPsbTunnel(
        'psb:session-1',
        baseDeps(socket, {}, { getToken: async () => item.token }),
      ).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(PsbTunnelError);
      expect((error as PsbTunnelError).code).toBe(item.code);
      expect((error as PsbTunnelError).failure?.messageKey).toBe(item.messageKey);
      expect(FakeSocket.instances).toHaveLength(0);
    }
  });
});

describe('classifyPsbClose — 4004 的结构化原因', () => {
  it('ATTACH_TIMEOUT：保留不重试诊断字段', () => {
    const error = classifyPsbClose(
      4004,
      Buffer.from(
        '{"reasonCode":"TUNNEL_NOT_READY","cause":"ATTACH_TIMEOUT","waitMs":10000,"bufferedBytes":0,"limitBytes":1048576}',
      ),
    );
    expect(error.message).toContain('[PSB_SESSION_NOT_READY]');
    expect(error.message).toContain('ATTACH_TIMEOUT');
    expect(error.message).toContain('waitMs=10000');
    expect(error.message).toContain('limit=1048576');
  });

  it('SESSION_STOPPED / CLIENT_OFFLINE 各自成独立码（语义上不该按"未就绪"重试）', () => {
    expect(classifyPsbClose(4004, Buffer.from('{"cause":"SESSION_STOPPED"}')).message).toContain(
      '[PSB_SESSION_STOPPED]',
    );
    expect(classifyPsbClose(4004, Buffer.from('{"cause":"CLIENT_OFFLINE"}')).message).toContain(
      '[PSB_CLIENT_OFFLINE]',
    );
  });

  it('非 JSON 原因保持原中文透传（非排队期）', () => {
    const error = classifyPsbClose(4004, Buffer.from('会话已停止。'));
    expect(error.message).toBe('[PSB_SESSION_NOT_READY] session runtime is not ready: 会话已停止。');
  });

  it('1011 携带 [PSB_AT_*] 原因时在建连后作为流错误透出并保留 mekaCloseInfo', async () => {
    const socket = new FakeSocket();
    const handle = await openPsbTunnel(
      'psb:session-1',
      baseDeps(socket, { frames: [{ data: JSON.stringify({ type: 'agent-tunnel.ready' }), binary: false }] }, { mode: 'pi' }),
    );
    const errors: Error[] = [];
    handle.onError((err) => errors.push(err));
    const reason = '[PSB_AT_BUNDLE_UNAVAILABLE] CDN 请求失败: fetch failed (timeout)';
    socket.emit('close', 1011, Buffer.from(reason, 'utf8'));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(PsbTunnelError);
    expect((errors[0] as PsbTunnelError).mekaCloseInfo).toEqual({ code: 1011, signal: reason });
    expect(errors[0]!.message).toContain('tunnel closed (1011)');
    expect(errors[0]!.message).toContain(reason);
  });

  it('omits bundleVersion for codex-exec-server and classifies HTTP 400 and WS 1011 mode-unsupported errors as PSB_TUNNEL_MODE_UNSUPPORTED', () => {
    const url = new URL(buildPsbTunnelUrl('session-1', 'codex-exec-server'));
    expect(url.searchParams.get('mode')).toBe('codex-exec-server');
    expect(url.searchParams.get('bundleVersion')).toBeNull();

    const http400 = classifyPsbHandshakeStatus(400, '{"code":"BAD_REQUEST","message":"mode 必须是 cc-mgr|codex-appserver|pi|exec"}');
    expect(http400.code).toBe('PSB_TUNNEL_MODE_UNSUPPORTED');

    const notWired = classifyPsbClose(1011, Buffer.from('[PSB_AT_MODE_NOT_WIRED] mode=codex-exec-server'));
    expect(notWired.code).toBe('PSB_TUNNEL_MODE_UNSUPPORTED');
    expect(notWired.mekaCloseInfo).toEqual({ code: 1011, signal: '[PSB_AT_MODE_NOT_WIRED] mode=codex-exec-server' });

    const oldCodex = classifyPsbClose(1011, Buffer.from('[PSB_AT_CODEX_EXEC_SERVER_UNSUPPORTED] codex binary too old'));
    expect(oldCodex.code).toBe('PSB_TUNNEL_MODE_UNSUPPORTED');
    expect(oldCodex.mekaCloseInfo).toEqual({ code: 1011, signal: '[PSB_AT_CODEX_EXEC_SERVER_UNSUPPORTED] codex binary too old' });
  });
});
