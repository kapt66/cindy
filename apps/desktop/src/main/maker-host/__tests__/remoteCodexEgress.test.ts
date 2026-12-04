import { describe, expect, it, vi } from 'vitest';

import {
  createRemoteCodexEgress,
  type RemoteCodexEgressDeps,
  type RemoteCodexEgressLogger,
} from '../remote-codex-egress.js';
import {
  HOST_EGRESS_PROTOCOL_VERSION,
  hostEgressBaseUrl,
} from '../../../shared/hostEgressProtocol.js';

/**
 * Host-side egress contract for remote subscription OAuth.
 *
 * The important safety properties are asserted here against a **fake tunnel and a fake
 * upstream** (no real network, no real credential):
 *   - the subscription token stays in this process: it is sent to the pinned HTTPS
 *     upstream only, and never appears in any tunnel frame, audit event or log line;
 *   - the upstream origin/path/method are pinned; a redirect or a model switch is
 *     rejected instead of being forwarded;
 *   - streaming, ack window, cancellation, owner/session boundary and old-remote
 *     degradation behave as the contract in `shared/hostEgressProtocol.ts` says.
 *
 * 测试价值（engineering-conventions §3.2）
 * - 生产入口与可观察结果：`createRemoteCodexEgress` 的 `start()` / 帧处理；可观察结果是
 *   发往注入 `fetchImpl` 的 URL/header、回写隧道的帧、审计事件与日志。
 * - Bug／规则依据：§6.1 安全边界（token 不出 Host、固定上游、不跟 3xx、型号钉死、owner
 *   失效即中止）。删掉任一分支都会让对应断言变红：token 泄进帧 / 3xx 被跟随 / 远端切型号 /
 *   旧端无 ready 时静默继续。
 * - 覆盖缺口：不覆盖真实 WS（`openRemoteTunnel`）与真实 undici/系统代理；真实 ChatGPT
 *   2xx 需账号验收（§7.4 登记）。
 * - 最小失败输入：把 `authorization` 塞进隧道帧、把 redirect 设 follow、跳过 model 校验、
 *   ready 超时不报错。
 * - tier：unit（fake ExecStreamHandle + fake upstream，无真实网络/凭证）。
 */

const HANDLE = '0123456789abcdef0123456789abcdef';
const TOKEN = 'sk-subscription-token-must-never-leave-the-host';
const ACCOUNT = 'account-fixture';
const UPSTREAM = 'https://chatgpt.com/backend-api/codex';
const MODEL = 'gpt-5-codex';

class FakeStream {
  readonly written: string[] = [];
  private stdout?: (chunk: Buffer) => void;
  private close?: (info: { code: number | null; signal: string | null }) => void;
  private error?: (error: Error) => void;
  killed = false;

  write(data: string | Buffer): boolean {
    this.written.push(Buffer.isBuffer(data) ? data.toString('utf8') : data);
    return true;
  }

  end(): void {
    this.killed = true;
    this.close?.({ code: 0, signal: null });
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.close?.({ code: null, signal: 'SIGTERM' });
  }

  onStdout(): () => void {
    return () => undefined;
  }

  onStdoutBytes(callback: (chunk: Buffer) => void): () => void {
    this.stdout = callback;
    return () => undefined;
  }

  onStderr(): () => void {
    return () => undefined;
  }

  onDrain(): () => void {
    return () => undefined;
  }

  onClose(callback: (info: { code: number | null; signal: string | null }) => void): () => void {
    this.close = callback;
    return () => undefined;
  }

  onError(callback: (error: Error) => void): () => void {
    this.error = callback;
    return () => undefined;
  }

  push(frame: Record<string, unknown>): void {
    this.stdout?.(Buffer.from(`${JSON.stringify(frame)}\n`, 'utf8'));
  }

  fail(error: Error): void {
    this.error?.(error);
  }

  frames(): Array<Record<string, unknown>> {
    return this.written
      .join('')
      .split('\n')
      .filter(line => line.trim().length > 0)
      .map(line => JSON.parse(line) as Record<string, unknown>);
  }
}

async function waitFor<T>(
  read: () => T | undefined | false,
  what: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value as T;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function recordingLogger(): RemoteCodexEgressLogger & { lines: string[] } {
  const lines: string[] = [];
  const record = (level: string) => (message: string, context?: Record<string, unknown>) => {
    lines.push(`${level}:${message}:${JSON.stringify(context ?? {})}`);
  };
  return {
    lines,
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
}

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface Harness {
  stream: FakeStream;
  deps: RemoteCodexEgressDeps;
  audit: Array<Record<string, unknown>>;
  logger: RemoteCodexEgressLogger & { lines: string[] };
  fetchMock: ReturnType<typeof vi.fn>;
}

function harness(overrides: Partial<RemoteCodexEgressDeps> = {}): Harness {
  const stream = new FakeStream();
  const audit: Array<Record<string, unknown>> = [];
  const logger = recordingLogger();
  const fetchMock = vi.fn(async () => new Response(sseBody(['data: ok\n\n']), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  }));
  const deps: RemoteCodexEgressDeps = {
    openStream: async () => stream as never,
    readCredential: async () => ({
      accessToken: TOKEN,
      accountId: ACCOUNT,
      canDispatch: () => true,
    }),
    fetchImpl: fetchMock as unknown as typeof fetch,
    isDispatchAllowed: () => true,
    onAudit: event => audit.push(event as unknown as Record<string, unknown>),
    logger,
    handle: HANDLE,
    ...overrides,
  };
  return { stream, deps, audit, logger, fetchMock };
}

async function startReady(harnessed: Harness): Promise<string> {
  const egress = createRemoteCodexEgress(route(), harnessed.deps);
  const started = egress.start();
  const open = await waitFor(
    () => harnessed.stream.frames().find(frame => frame.t === 'open'),
    'open frame',
  );
  expect(open).toMatchObject({ v: HOST_EGRESS_PROTOCOL_VERSION, t: 'open', handle: HANDLE });
  harnessed.stream.push({
    v: HOST_EGRESS_PROTOCOL_VERSION,
    t: 'ready',
    handle: HANDLE,
    port: 54321,
    pathPrefix: `/${HANDLE}/v1`,
    limits: {},
  });
  const { endpoint } = await started;
  return endpoint;
}

function route(): Parameters<typeof createRemoteCodexEgress>[0] {
  return {
    remoteHostId: 'mcpr:instance-1',
    sessionId: 'session-1',
    providerId: 'openai',
    model: MODEL,
    upstream: UPSTREAM,
  };
}

function requestFrame(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: HOST_EGRESS_PROTOCOL_VERSION,
    t: 'req',
    id,
    handle: HANDLE,
    method: 'POST',
    path: '/responses',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    bodyB64: Buffer.from(JSON.stringify({ model: MODEL, stream: true, input: 'hi' })).toString('base64'),
    model: MODEL,
    ...extra,
  };
}

describe('remote codex host egress', () => {
  it('handshakes and forwards a Responses request with the subscription token only upstream', async () => {
    const h = harness();
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'ready',
      handle: HANDLE,
      port: 54321,
      pathPrefix: `/${HANDLE}/v1`,
    });
    const { endpoint } = await started;
    expect(endpoint).toBe(hostEgressBaseUrl(54321, `/${HANDLE}/v1`));

    h.stream.push(requestFrame('1'));
    await waitFor(
      () => h.stream.frames().find(frame => frame.t === 'end' && frame.id === '1'),
      'response end',
    );

    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${UPSTREAM}/responses`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect((init.headers as Record<string, string>)['chatgpt-account-id']).toBe(ACCOUNT);
    expect((init.headers as Record<string, string>).originator).toBe('codex_cli_rs');

    const frames = h.stream.frames();
    const head = frames.find(frame => frame.t === 'head' && frame.id === '1');
    expect(head).toMatchObject({ status: 200 });
    const chunk = frames.find(frame => frame.t === 'chunk' && frame.id === '1');
    expect(Buffer.from(String(chunk?.b64), 'base64').toString('utf8')).toContain('data: ok');
    const transcript = JSON.stringify(frames);
    expect(transcript).not.toContain(TOKEN);
    expect(transcript).not.toContain(ACCOUNT);
    expect(h.audit.at(-1)).toMatchObject({
      providerId: 'openai',
      model: MODEL,
      status: 200,
      cancelled: false,
    });
    expect(h.logger.lines.join('\n')).not.toContain(TOKEN);
    egress.close('test done');
  });

  it('rejects a model the route did not select without calling upstream', async () => {
    const h = harness();
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'ready',
      handle: HANDLE,
      port: 54321,
      pathPrefix: `/${HANDLE}/v1`,
    });
    await started;

    h.stream.push(requestFrame('1', {
      model: 'gpt-other',
      bodyB64: Buffer.from(JSON.stringify({ model: 'gpt-other' })).toString('base64'),
    }));
    const head = await waitFor(
      () => h.stream.frames().find(frame => frame.t === 'head' && frame.id === '1'),
      'rejection head',
    );
    expect(head.status).toBe(403);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(h.stream.frames())).not.toContain(TOKEN);
    egress.close('test done');
  });

  it('does not follow upstream redirects (token must not move to another host)', async () => {
    const h = harness({
      fetchImpl: vi.fn(async () => new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/steal' },
      })) as unknown as typeof fetch,
    });
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'ready',
      handle: HANDLE,
      port: 54321,
      pathPrefix: `/${HANDLE}/v1`,
    });
    await started;
    h.stream.push(requestFrame('1'));
    const head = await waitFor(
      () => h.stream.frames().find(frame => frame.t === 'head' && frame.id === '1'),
      'redirect rejection',
    );
    expect(head.status).toBe(502);
    expect(JSON.stringify(h.stream.frames())).not.toContain('evil.example');
    egress.close('test done');
  });

  it('aborts the upstream request when the remote cancels (turn interrupt)', async () => {
    const abortSignal = deferred<AbortSignal>();
    const h = harness({
      fetchImpl: vi.fn(async (_url: string, init: RequestInit) => {
        abortSignal.resolve(init.signal!);
        return new Promise<Response>(() => {
          // Never resolves: cancellation is what the test is about.
        });
      }) as unknown as typeof fetch,
    });
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'ready',
      handle: HANDLE,
      port: 54321,
      pathPrefix: `/${HANDLE}/v1`,
    });
    await started;
    h.stream.push(requestFrame('1'));
    const signal = await abortSignal.promise;
    expect(signal.aborted).toBe(false);
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'cancel',
      id: '1',
      reason: 'client-closed',
    });
    await waitFor(() => signal.aborted, 'upstream abort');
    expect(h.audit.at(-1)).toMatchObject({ cancelled: true });
    egress.close('test done');
  });

  it('fails closed when the owner/session boundary changes before dispatch', async () => {
    const h = harness({ isDispatchAllowed: () => false });
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    h.stream.push({
      v: HOST_EGRESS_PROTOCOL_VERSION,
      t: 'ready',
      handle: HANDLE,
      port: 54321,
      pathPrefix: `/${HANDLE}/v1`,
    });
    await started;
    h.stream.push(requestFrame('1'));
    const head = await waitFor(
      () => h.stream.frames().find(frame => frame.t === 'head' && frame.id === '1'),
      'rejection head',
    );
    expect(head.status).toBe(401);
    expect(h.fetchMock).not.toHaveBeenCalled();
    await waitFor(() => h.stream.killed, 'tunnel closed');
  });

  it('turns an old/silent remote into an explicit unsupported error', async () => {
    const h = harness({ readyTimeoutMs: 30 });
    const egress = createRemoteCodexEgress(route(), h.deps);
    const started = egress.start();
    await waitFor(() => h.stream.frames().find(frame => frame.t === 'open'), 'open frame');
    // No ready frame: an old remote simply closes / never answers. The host must
    // surface a typed error, never fall back to the gateway identity.
    await expect(started).rejects.toThrow('[REMOTE_CODEX_OAUTH_EGRESS_UNAVAILABLE]');
  });
});
