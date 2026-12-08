import { StringDecoder } from 'node:string_decoder';

import WebSocket from 'ws';
import type { ExecStreamHandle } from '@cindy/maker-remote-ssh';

import { CC_MGR_BUNDLE_VERSION } from '@cindy/maker-cc-manager';

import { parseMcprRemoteHostId } from '../../shared/meka-router.js';
import type { PsbTunnelMode } from '../../shared/psb-remote-workspace.js';
import {
  createExecByteStream,
  type PsbWebSocketLike,
} from '../remote-workspace/wsFrames.js';
import { getMekaRouterService } from '../meka-settings/ipc.js';
import { remoteTransportErrorCode } from './remote-session-routing.js';

/**
 * MCPRouter 隧道的 WS 面 = 共享字节工具的结构类型 + 它自己的握手事件。
 *
 * `toBuffer` / `ExecStreamHandle` 包装只有一份（`remote-workspace/wsFrames.ts`，与 PSB 的
 * 两条通道共用）；这里只补 MCPRouter 独有的 `unexpected-response`（握手被拒时的状态码归因）。
 */
type WebSocketLike = PsbWebSocketLike & {
  on(
    event: 'unexpected-response',
    callback: (_request: unknown, response: { statusCode?: number; resume(): void }) => void,
  ): unknown;
};

type WebSocketConstructor = new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocketLike;

/**
 * MCPRouter agent-tunnel 的 mode。
 *
 * **不是第二份字面量联合**：MCPRouter 的 `agent-tunnel` 与 PSB 是同一份帧契约，mode 语义
 * 逐字相同，所以唯一来源是共享契约（`shared/psb-remote-workspace.ts` 的
 * `PSB_TUNNEL_MODES` / `PsbTunnelMode`）。agent → mode 的映射表同样只有一张
 * （`remote-session-routing.ts` 的能力描述符，复用共享的 `psbTunnelModeForAgent`）。
 *
 * mode 语义：
 *   - `cc-mgr` / `codex-appserver`:cc-mgr bundle 的两种形态(控制通道 / Codex app-server
 *     字节流),都由 cc-mgr 那份产物承载,因此都要带 `bundleVersion` 声明(见 §4.1 / WL-4.1.10);
 *   - `pi`:pi-manager 的通道(runtime 把隧道接到 `pi-manager bridge --socket <受管 socket>`
 *     的 stdio)。先跑 pi-manager 既有 RPC(`protocol/hello` + `pi/ensure`)交启动身份,
 *     之后同一条连接就是该 session 的 pi JSONL(与 SSH 路径逐字节同源);
 *   - `exec`:单连接单次执行(等价 SSH 的 `remoteHost.exec`),Pi/Claude 的远端 file ops
 *     与二进制探针走它。
 *
 * `pi` / `exec` **不带** `bundleVersion`:它们不消费 cc-mgr 产物,声明一个 cc-mgr 版本
 * 只会让服务端白做一次 bundle 物化(而 pi/exec 需要的是 pi 运行时资产,由 `pi` CDN 段交付)。
 */
export type McprTunnelMode = PsbTunnelMode;

/** 消费 cc-mgr 产物的两种 mode(只有它们要声明 cc-mgr bundle 版本)。 */
const CC_MGR_BACKED_TUNNEL_MODES: ReadonlySet<McprTunnelMode> = new Set(['cc-mgr', 'codex-appserver']);

export function buildMcprTunnelUrl(
  baseUrl: string,
  instanceId: string,
  mode: McprTunnelMode = 'cc-mgr',
  bundleVersion: string = CC_MGR_BUNDLE_VERSION,
): string {
  const url = new URL(baseUrl);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else throw new Error('MCPRouter tunnel requires HTTP or HTTPS');
  url.pathname = `/api/project-agent-instances/${encodeURIComponent(instanceId)}/agent-tunnel`;
  // 开隧道时就声明本机要求的 cc-mgr manager 版本 —— cc-mgr 的版本闸门在 `protocol/hello`
  // 里精确比对，而**服务端子进程必须在握手之前就已经是正确版本**，所以这个要求不能等到
  // hello 才给（鸡生蛋）。服务端据此从 CDN 按版本物化 bundle 并重启子进程；做不到时回退
  // 镜像内那份，由 hello 给出可诊断的版本错配（见 docs/dev-rules/mcpr-remote-session-routing.md §4.1）。
  //
  // cc-mgr / codex-appserver 两种 mode 都要带：`codex-appserver` 并不是「另一份运行时」——
  // 服务端那条分支是 `cc-mgr codex-bridge`（`ccMgrDaemon.startBridge`），跑的仍是同一个
  // cc-mgr bundle，且同样要过 `assertCcMgrBundlePin`。只在 cc-mgr 模式声明版本会让 Codex 的
  // MCPRouter 会话继续撞 `[INVALID_BUNDLE_VERSION]`。
  //
  // 缺省使用当前 pin。兼容握手重开或 Codex 打开数据通道时，由调用方传入选定的版本。
  const params = new URLSearchParams();
  if (mode !== 'cc-mgr') params.set('mode', mode);
  if (CC_MGR_BACKED_TUNNEL_MODES.has(mode)) params.set('bundleVersion', bundleVersion);
  url.search = params.toString();
  url.hash = '';
  return url.toString();
}

export async function openMcprTunnel(
  remoteHostId: string,
  deps: {
    getAuth?: () => Promise<{ baseUrl: string; sessionToken: string }>;
    WebSocketCtor?: WebSocketConstructor;
    mode?: McprTunnelMode;
    bundleVersion?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ExecStreamHandle> {
  const { signal } = deps;
  signal?.throwIfAborted();
  const instanceId = parseMcprRemoteHostId(remoteHostId);
  if (!instanceId) throw new Error('[MCPR_INSTANCE_INVALID] invalid MCPRouter host id');
  const auth = await (deps.getAuth ?? (() => getMekaRouterService().getTunnelAuth()))();
  signal?.throwIfAborted();
  const Ctor = deps.WebSocketCtor ?? (WebSocket as unknown as WebSocketConstructor);
  const socket = new Ctor(buildMcprTunnelUrl(auth.baseUrl, instanceId, deps.mode, deps.bundleVersion), {
    headers: { cookie: `session=${auth.sessionToken}` },
  });
  socket.binaryType = 'nodebuffer';

  return new Promise<ExecStreamHandle>((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        if (socket.terminate) socket.terminate();
        else socket.close();
      } catch {
        /* no-op */
      }
      reject(error);
    };
    const onAbort = () => fail(signal?.reason);
    socket.on('open', () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      // 字节搬运与句柄包装复用共享实现（与 PSB 的两条 WS 通道同一份）：
      // MCPRouter 的隧道没有控制帧（`binaryOnly` 缺省 false，所有帧都是业务字节），
      // 关闭码 4003 / 4004 在 close 前再发一次可归因错误（与旧实现逐字节等价）。
      resolve(createExecByteStream(socket as PsbWebSocketLike, {
        classifyError,
        classifyClose,
        closedErrorCodes: [4003, 4004],
      }));
    });
    socket.on('error', (error) => fail(classifyError(error)));
    socket.on('unexpected-response', (_request, response) => {
      response.resume();
      fail(
        new Error(
          response.statusCode === 401 || response.statusCode === 403
            ? `[MCPR_TUNNEL_AUTH] authentication rejected (${response.statusCode})`
            : `[MCPR_TUNNEL_UNREACHABLE] handshake failed (${response.statusCode ?? 0})`,
        ),
      );
    });
    socket.on('close', (code, reason) => fail(classifyClose(code, reason)));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function classifyError(error: Error): Error {
  return error.message.startsWith('[MCPR_')
    ? error
    : new Error(`[MCPR_TUNNEL_UNREACHABLE] ${error.message}`);
}

function classifyClose(code: number, reason: Buffer): Error {
  const detail = reason.length ? `: ${reason.toString('utf8')}` : '';
  if (code === 4003) return new Error(`[MCPR_TUNNEL_AUTH] authentication rejected${detail}`);
  if (code === 4004)
    return new Error(`[MCPR_INSTANCE_NOT_READY] project instance is not ready${detail}`);
  return new Error(`[MCPR_TUNNEL_UNREACHABLE] tunnel closed (${code})${detail}`);
}

/* ============================== mode=exec（隧道内执行） ============================== */

/**
 * MCPRouter `mode=exec`：单连接单次执行，语义等价 SSH 的 `remoteHost.exec`
 * （`bash -c <cmd>` → `{stdout, stderr, exitCode}`）。
 *
 * **wire（与 MCPRouter 侧冻结的形状，v1）**：
 *   - 客户端首行(且仅一行) NDJSON 请求：
 *     `{"version":1,"cmd":"bash","args":["-c","<script>"],"cwd"?,"env"?,"stdinBase64"?,"timeoutMs"?}`
 *   - 服务端 0..N 行流帧：`{"stream":"stdout"|"stderr","dataBase64":"..."}`
 *   - 末行：`{"exitCode":<n|null>,"signal":<string|null>,"durationMs":<n>,"truncated"?:true}`
 *     —— `truncated:true` 是**加性可选**字段：只在服务端输出触顶其 16 MiB 上限时出现，
 *     正常路径不出现。客户端把它当**失败**（`[MCPR_EXEC_TRUNCATED]`），绝不把截断输出当
 *     完整数据返回（见下）。末行的**未知字段一律忽略**（加性演进基线）。
 *   - 失败行：`{"error":{"code":"…","message":"…"}}`（非零 exitCode 是**正常**返回，
 *     不是 error 行 —— 调用方按 exitCode 语义处理，与 SSH 一致）
 *
 * 语义边界（服务端保证，客户端不重复实现）：命令在**该实例容器内**、以 runtime 同一
 * 非 root 用户执行。客户端**不**加路径/命令白名单 —— 真正的边界是容器与用户身份，
 * 客户端加白名单既拦不住也会偏离「只换字节通道」的口径。
 *
 * 单次执行 = 一条连接：调用结束（无论成功/失败）后隧道一律关闭，不做连接复用
 * （对齐 SSH 每次 `exec` 一条 channel 的既有语义，也避免把长连接的存活语义引入控制面）。
 */
export interface McprExecRequest {
  cmd: string;
  args?: readonly string[];
  /** 实例内绝对路径;缺省 = runtime 该实例用户的 HOME(与 SSH exec 的登录 shell cwd 对齐)。 */
  cwd?: string;
  env?: Record<string, string>;
  /** 经 stdin 投递的内容(file ops 写文件走这里,不进命令行)。 */
  stdin?: string;
  timeoutMs?: number;
}

export interface McprExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  durationMs?: number;
}

/**
 * 末帧（wire v1）的字段。**加性演进基线**：
 *   - 必有：`exitCode`（`number | null`）；可选：`signal`（`string | null`）、`durationMs`（number）；
 *   - 加性可选：`truncated`（`true` = 服务端输出触顶其 16 MiB 上限）；
 *   - **未知字段一律忽略**（只读下面这几个键，不因新字段报错）。
 * `truncated` 不进 `McprExecResult`：出现时 `mcprExec` 直接抛 `[MCPR_EXEC_TRUNCATED]`，
 * 调用方永远拿不到被截断的结果（见下）。
 */
interface McprExecFinalFrame {
  exitCode?: unknown;
  signal?: unknown;
  durationMs?: unknown;
  truncated?: unknown;
}

interface McprExecStreamFrame extends McprExecFinalFrame {
  stream?: unknown;
  dataBase64?: unknown;
  error?: { code?: unknown; message?: unknown };
}

/** 默认执行预算（与 SSH file ops 的 10s/15s/30s 分级一致：调用方按需覆盖）。 */
const MCPR_EXEC_DEFAULT_TIMEOUT_MS = 30_000;

function classifyExecError(remoteHostId: string, error: Error): Error {
  if (/^\[(MCPR|PSB|REMOTE)_[A-Z_]+\]/.test(error.message)) {
    return error;
  }
  return new Error(`${remoteTransportErrorCode(remoteHostId, 'TUNNEL_UNREACHABLE')} ${error.message}`);
}

export async function mcprExec(
  remoteHostId: string,
  request: McprExecRequest,
  deps: {
    openStream?: (remoteHostId: string) => Promise<ExecStreamHandle>;
    signal?: AbortSignal;
  } = {},
): Promise<McprExecResult> {
  const execCode = (code: string): string => remoteTransportErrorCode(remoteHostId, code);
  if (deps.signal?.aborted) {
    throw new Error(`${execCode('EXEC_ABORTED')} instance exec aborted`);
  }
  const openStream = deps.openStream
    ?? ((hostId: string) => openMcprTunnel(hostId, { mode: 'exec', signal: deps.signal }));
  const handle = await openStream(remoteHostId);
  const timeoutMs = request.timeoutMs ?? MCPR_EXEC_DEFAULT_TIMEOUT_MS;

  const requestLine = JSON.stringify({
    version: 1,
    cmd: request.cmd,
    ...(request.args ? { args: [...request.args] } : {}),
    ...(request.cwd ? { cwd: request.cwd } : {}),
    ...(request.env ? { env: request.env } : {}),
    ...(request.stdin !== undefined
      ? { stdinBase64: Buffer.from(request.stdin, 'utf8').toString('base64') }
      : {}),
    ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
  });

  return await new Promise<McprExecResult>((resolve, reject) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let remainder = '';
    const decoder = new StringDecoder('utf8');
    const onAbort = () => {
      finish(new Error(`${execCode('EXEC_ABORTED')} instance exec aborted`));
    };
    const timer = timeoutMs > 0
      ? setTimeout(() => {
        finish(new Error(`${execCode('EXEC_TIMEOUT')} instance exec timed out after ${timeoutMs}ms`));
      }, timeoutMs)
      : undefined;
    timer?.unref?.();

    const finish = (error?: Error, result?: McprExecResult): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      deps.signal?.removeEventListener('abort', onAbort);
      try {
        handle.kill();
      } catch {
        /* best-effort：连接可能已被对端关闭 */
      }
      if (error) reject(error);
      else resolve(result!);
    };
    if (deps.signal) {
      deps.signal.addEventListener('abort', onAbort, { once: true });
      if (deps.signal.aborted) {
        onAbort();
        return;
      }
    }

    const consumeLine = (line: string): void => {
      if (settled || line.trim().length === 0) return;
      let frame: McprExecStreamFrame;
      try {
        frame = JSON.parse(line) as McprExecStreamFrame;
      } catch {
        finish(new Error(`${execCode('EXEC_PROTOCOL')} instance exec returned a non-JSON frame`));
        return;
      }
      if (frame.error) {
        const code = typeof frame.error.code === 'string' ? `[${frame.error.code}]` : execCode('EXEC_FAILED');
        const message = typeof frame.error.message === 'string' ? frame.error.message : 'instance exec failed';
        finish(new Error(`${code} ${message}`));
        return;
      }
      if (typeof frame.dataBase64 === 'string') {
        const chunk = Buffer.from(frame.dataBase64, 'base64').toString('utf8');
        if (frame.stream === 'stderr') stderr += chunk;
        else stdout += chunk;
        return;
      }
      if ('exitCode' in frame) {
        // wire v1 加性字段：服务端输出触顶 16 MiB 时置 `true`（正常路径**不出现**）。
        // **截断输出绝不能当完整数据交给调用方**：file ops 里一次被截断的 `readFile`
        // 会被当成完整文件写回/比对（agentHome、技能正文、settings 快照），静默污染且事后
        // 极难回溯。因此这里按失败处理，缺省（字段缺失或非 true）= 未截断。
        if (frame.truncated === true) {
          finish(new Error(
            `${execCode('EXEC_TRUNCATED')} instance exec output hit the runtime limit and was truncated`
              + ` (exitCode=${typeof frame.exitCode === 'number' ? frame.exitCode : 'null'})`,
          ));
          return;
        }
        finish(undefined, {
          stdout,
          stderr,
          exitCode: typeof frame.exitCode === 'number' ? frame.exitCode : null,
          signal: typeof frame.signal === 'string' ? frame.signal : null,
          ...(typeof frame.durationMs === 'number' ? { durationMs: frame.durationMs } : {}),
        });
      }
    };

    handle.onStdoutBytes((chunk: Buffer) => {
      remainder += decoder.write(chunk);
      let newline = remainder.indexOf('\n');
      while (newline !== -1) {
        const line = remainder.slice(0, newline).replace(/\r$/, '');
        remainder = remainder.slice(newline + 1);
        consumeLine(line);
        if (settled) return;
        newline = remainder.indexOf('\n');
      }
    });
    handle.onError((error: Error) => finish(classifyExecError(remoteHostId, error)));
    handle.onClose((info: { code: number | null; signal: string | null }) => {
      // 末帧之前关闭 = 执行未收敛（与 SSH 的「channel 中途关闭」同语义，不伪造 exitCode 0）。
      const tail = remainder.trim();
      if (tail) consumeLine(tail);
      finish(new Error(
        info.signal
          ? `${execCode('EXEC_ABORTED')} instance exec connection closed (signal=${info.signal})`
          : `${execCode('EXEC_ABORTED')} instance exec connection closed before a result frame (exit code=${info.code ?? 'null'})`,
      ));
    });

    try {
      handle.write(`${requestLine}\n`);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
