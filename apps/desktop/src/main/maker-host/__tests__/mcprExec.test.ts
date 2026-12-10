import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';
import { describe, expect, it, vi } from 'vitest';

import { buildMcprTunnelUrl, mcprExec } from '../mcpr-tunnel';

function fakeStream() {
  const writes: string[] = [];
  const stdoutListeners = new Set<(chunk: Buffer) => void>();
  const closeListeners = new Set<(info: { code: number | null; signal: string | null }) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  let killed = false;
  const handle: ExecStreamHandle = {
    write(data) {
      writes.push(typeof data === 'string' ? data : data.toString('utf8'));
      return true;
    },
    end() { },
    kill() { killed = true; },
    onStdout() { return () => undefined; },
    onStdoutBytes(cb) { stdoutListeners.add(cb); return () => stdoutListeners.delete(cb); },
    onStderr() { return () => undefined; },
    onDrain() { return () => undefined; },
    onClose(cb) { closeListeners.add(cb); return () => closeListeners.delete(cb); },
    onError(cb) { errorListeners.add(cb); return () => errorListeners.delete(cb); },
  };
  return {
    handle,
    writes,
    get killed() { return killed; },
    lines(): string[] { return writes.join('').split('\n').filter((line) => line.trim().length > 0); },
    async ready(): Promise<void> {
      await vi.waitFor(() => expect(writes.length).toBeGreaterThan(0));
    },
    emit(line: string) { for (const cb of [...stdoutListeners]) cb(Buffer.from(line, 'utf8')); },
    emitRaw(chunk: Buffer) { for (const cb of [...stdoutListeners]) cb(chunk); },
    emitClose(info: { code: number | null; signal: string | null } = { code: 0, signal: null }) {
      for (const cb of [...closeListeners]) cb(info);
    },
    emitError(error: Error) { for (const cb of [...errorListeners]) cb(error); },
  };
}

function singleStream() {
  const stream = fakeStream();
  const openStream = vi.fn(async () => stream.handle);
  return { stream, openStream };
}

describe('buildMcprTunnelUrl 的 mode 声明', () => {
  it('pi / exec 只声明 mode（不带 cc-mgr bundleVersion）', () => {
    expect(buildMcprTunnelUrl('https://router.example', 'inst 1', 'pi')).toBe(
      'wss://router.example/api/project-agent-instances/inst%201/agent-tunnel?mode=pi',
    );
    expect(buildMcprTunnelUrl('https://router.example', 'inst 1', 'exec')).toBe(
      'wss://router.example/api/project-agent-instances/inst%201/agent-tunnel?mode=exec',
    );
  });

  it('cc-mgr / codex-appserver 仍带 bundleVersion（既有行为不变）', () => {
    expect(buildMcprTunnelUrl('https://router.example', 'i', 'cc-mgr')).not.toContain('mode=');
    expect(buildMcprTunnelUrl('https://router.example', 'i', 'cc-mgr')).toContain('bundleVersion=');
    expect(buildMcprTunnelUrl('https://router.example', 'i', 'codex-appserver')).toContain('mode=codex-appserver');
    expect(buildMcprTunnelUrl('https://router.example', 'i', 'codex-appserver')).toContain('bundleVersion=');
  });
});

describe('mcprExec（mode=exec 客户端）', () => {
  it('首行是冻结形状的请求（cmd/args/stdinBase64/timeoutMs，内容不进 argv）', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', {
      cmd: 'bash',
      args: ['-c', 'cat > /tmp/f'],
      stdin: 'SECRET-CONTENT',
      timeoutMs: 5_000,
    }, { openStream });
    await stream.ready();
    const request = JSON.parse(stream.lines()[0]) as Record<string, unknown>;
    expect(request).toMatchObject({
      version: 1,
      cmd: 'bash',
      args: ['-c', 'cat > /tmp/f'],
      timeoutMs: 5_000,
    });
    expect(Buffer.from(String(request.stdinBase64), 'base64').toString('utf8')).toBe('SECRET-CONTENT');
    expect(stream.writes[0]).not.toContain('SECRET-CONTENT');
    stream.emit(`${JSON.stringify({ exitCode: 0, signal: null, durationMs: 3 })}\n`);
    await expect(pending).resolves.toMatchObject({ stdout: '', stderr: '', exitCode: 0, durationMs: 3 });
  });

  it('流帧按 stdout / stderr 分流，末帧给 exitCode / signal', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream });
    await stream.ready();
    stream.emit(`${JSON.stringify({ stream: 'stdout', dataBase64: Buffer.from('out-1').toString('base64') })}\n`);
    stream.emit(`${JSON.stringify({ stream: 'stderr', dataBase64: Buffer.from('err-1').toString('base64') })}\n`);
    stream.emit(`${JSON.stringify({ stream: 'stdout', dataBase64: Buffer.from('out-2').toString('base64') })}\n`);
    stream.emit(`${JSON.stringify({ exitCode: 44, signal: null, durationMs: 12 })}\n`);
    await expect(pending).resolves.toMatchObject({ stdout: 'out-1out-2', stderr: 'err-1', exitCode: 44 });
  });

  it('多字节 UTF-8 跨 chunk 不损坏（StringDecoder 持有半个字符）', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream });
    await stream.ready();
    const frame = `${JSON.stringify({ stream: 'stdout', dataBase64: Buffer.from('中文-😀').toString('base64') })}\n`;
    const bytes = Buffer.from(frame, 'utf8');
    const cut = bytes.indexOf(Buffer.from('中', 'utf8')) + 1;
    stream.emitRaw(bytes.subarray(0, cut));
    stream.emitRaw(bytes.subarray(cut));
    stream.emit(`${JSON.stringify({ exitCode: 0, signal: null, durationMs: 1 })}\n`);
    await expect(pending).resolves.toMatchObject({ stdout: '中文-😀', exitCode: 0 });
  });

  it('error 行 → 带 code 的类型化失败', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream });
    await stream.ready();
    stream.emit(`${JSON.stringify({ error: { code: 'EXEC_DENIED', message: 'not permitted' } })}\n`);
    await expect(pending).rejects.toThrow('[EXEC_DENIED] not permitted');
    expect(stream.killed).toBe(true);
  });

  it('末帧 truncated:true → 抛 [MCPR_EXEC_TRUNCATED]，绝不把截断输出当完整结果', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'cat big'] }, { openStream });
    await stream.ready();
    stream.emit(`${JSON.stringify({ stream: 'stdout', dataBase64: Buffer.from('partial').toString('base64') })}\n`);
    stream.emit(`${JSON.stringify({ exitCode: 0, signal: null, durationMs: 9, truncated: true })}\n`);
    await expect(pending).rejects.toThrow(/\[MCPR_EXEC_TRUNCATED\].*exitCode=0/);
    expect(stream.killed).toBe(true);
  });

  it('末帧不带 truncated（或为 false）→ 正常返回；未知字段一律忽略', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream });
    await stream.ready();
    stream.emit(`${JSON.stringify({ stream: 'stdout', dataBase64: Buffer.from('ok').toString('base64') })}\n`);
    stream.emit(`${JSON.stringify({
      exitCode: 0,
      signal: null,
      durationMs: 2,
      truncated: false,
      someFutureField: { nested: true },
    })}\n`);
    await expect(pending).resolves.toMatchObject({ stdout: 'ok', exitCode: 0, durationMs: 2 });
  });

  it('末帧之前连接关闭 → MCPR_EXEC_ABORTED（不伪造 exitCode 0）', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream });
    await stream.ready();
    stream.emitClose({ code: 4010, signal: null });
    await expect(pending).rejects.toThrow(/\[MCPR_EXEC_ABORTED\]/);
  });

  it('客户端预算到点 → MCPR_EXEC_TIMEOUT（并关掉连接）', async () => {
    const { stream, openStream } = singleStream();
    const pending = mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'], timeoutMs: 10 }, { openStream });
    await expect(pending).rejects.toThrow(/\[MCPR_EXEC_TIMEOUT\]/);
    expect(stream.killed).toBe(true);
  });

  it('tunnel 打不开时不静默成功（openStream 的错误原样上浮）', async () => {
    const openStream = vi.fn(async () => {
      throw new Error('[MCPR_TUNNEL_UNREACHABLE] tunnel closed');
    });
    await expect(
      mcprExec('mcpr:i1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream }),
    ).rejects.toThrow(/\[MCPR_TUNNEL_UNREACHABLE\]/);
  });

  it('psb: transport uses [PSB_EXEC_*] attribution, preserves [PSB_*] stream errors, and honors AbortSignal', async () => {
    const { stream: abortStream, openStream: openAbort } = singleStream();
    const ac = new AbortController();
    const pendingAbort = mcprExec('psb:s1', { cmd: 'bash', args: ['-c', 'sleep 60'] }, { openStream: openAbort, signal: ac.signal });
    await abortStream.ready();
    ac.abort();
    await expect(pendingAbort).rejects.toThrow(/\[PSB_EXEC_ABORTED\]/);
    expect(abortStream.killed).toBe(true);

    const { stream: errStream, openStream: openErr } = singleStream();
    const pendingErr = mcprExec('psb:s1', { cmd: 'bash', args: ['-c', 'x'] }, { openStream: openErr });
    await errStream.ready();
    errStream.emitError(new Error('[PSB_SESSION_STOPPED] session runtime stopped'));
    await expect(pendingErr).rejects.toThrow('[PSB_SESSION_STOPPED] session runtime stopped');
  });
});
