/**
 * SshPiTransport — pi `--mode rpc` JSONL over an SSH exec channel。
 *
 * 两种形态:
 *   - createSshPiTransport (direct):直接在远端跑 `pi --mode rpc`, 用
 *     `RemoteHost.execStream` 把那一对 stdin/stdout 拽回本地。断链即进程终止,
 *     重连 = 重新 exec + switch_session resume。
 *   - createSshPiDaemonTransport (daemon):远端 pi-manager 单例 daemon 持有 pi
 *     (unix socket bridge), SSH 断链后会话继续跑, 重连 attach(对齐 cc-mgr
 *     持久模型)。见 packages/maker-pi-manager。
 *
 * 协议层 (writeLine + onLine + onClose) 两种形态一致, PiRpcProcess 完全感知
 * 不到差异 (实测:pi 0.83.0 在非 pty ssh channel 上 JSONL framing 零污染,
 * 见 docs/research/pi-ssh-remote-feasibility.md §4)。
 *
 * env 注入:direct 远端 env 真值经 stdin env block 传递 (`KEY=value` 行 + 空行
 * 终止, wrapper 脚本 read + export 后 exec pi);daemon 经 RPC 参数 + env-file。
 * 两种都不进命令行 (`ps`/ssh audit log/错误消息都看不到)。
 *
 * Lifecycle (direct):
 *   - 构造即建 ssh channel, 后台探活;首个 writeLine 前先写 env block。
 *   - 任何阶段失败 → fire onClose(reason), 之后 writeLine 全 reject。
 *   - close() 关 ssh channel (kill 远端进程)。
 * Lifecycle (daemon):见 createSshPiDaemonTransport / killRemoteSession。
 */

import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';

import type { RemoteHost, ExecStreamHandle } from '@cindy/maker-remote-ssh';
import { probeRemoteAgent, probePiManager } from '@cindy/maker-remote-ssh';

import { piManagerEnsure, piManagerKill } from './pi-manager-client.js';
import type {
  PiTransport,
  PiTransportCloseInfo,
  PiLineHandler,
  PiCloseHandler,
  PiOversizedFrameHandler,
  PiRemoteFileOps,
} from '@cindy/maker-core';

interface Logger {
  debug(msg: string, ctx?: Record<string, unknown>): void;
  info(msg: string, ctx?: Record<string, unknown>): void;
  warn(msg: string, ctx?: Record<string, unknown>): void;
  error(msg: string, ctx?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export interface SshPiTransportOptions {
  /** Connected RemoteHost from maker-remote-ssh ConnectionPool。 */
  remoteHost: RemoteHost;
  /** 远端 pi 二进制绝对路径(probe 返回的 binaryPath)。 */
  binaryPath: string;
  /** pi 子命令参数(--mode rpc --session-dir ... 等)。 */
  args: string[];
  /** 远端工作目录。 */
  cwd: string;
  /** 注入远端的 env 真值(经 stdin env block, 不进命令行)。 */
  env: Record<string, string | undefined>;
  logger: Logger;
  /** ssh exec + 首个 stdout 字节的总等待预算。默认 15s。 */
  handshakeTimeoutMs?: number;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_STDERR_LINE_CHARS = 16 * 1024;

// 轮 40-w4-t5 CRITICAL:key-aware 敏感字段名 —— 值形状正则覆盖不了 64-hex
// sessionToken / 自定义 MCP header 值, 字段名命中即整体替换。
const SENSITIVE_KEY_RE =
  /(^|[\s,{[])("?)([A-Za-z0-9_-]*)(token|secret|api[_-]?key|authorization|password|credential|CINDY_PI_MCP_BRIDGE|CINDY_PI_REMOTE_MCP_SECRET)([A-Za-z0-9_-]*)(\s*["]?\s*[:=]\s*)([^,\s}\]]+)/gi;

/** stderr 进桌面日志前的凭证脱敏(值形状 + key-aware 双保险)。
 *  轮 18-U4:导出供 pi-manager-client 复用(bridge stderr 进用户可见错误前脱敏)。
 *  轮 22-F3 MEDIUM:与 daemon 侧 scrubCredentialText(CREDENTIAL_SCRUB_RE)收敛
 *  同一套值形状覆盖 —— 补 xox(Slack)/LTAI(阿里云)/AKIA·ASIA(AWS)/PEM 私钥块,
 *  否则远端 stderr 吐这些形态时桌面红线漏脱敏。 */
export function redactCredentialText(text: string): string {
  let out = text.replace(
    /(?<![A-Za-z0-9])(sk-(?:ant|or|proj|admin|svcacct)-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|LTAI[A-Za-z0-9]{16,}|A(?:KIA|SIA)[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|-----BEGIN OPENSSH PRIVATE KEY-----|[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/g,
    '[REDACTED]',
  );
  out = out.replace(SENSITIVE_KEY_RE, (_m, pre: string, quote: string, _k1: string, _k2: string, _k3: string, sep: string) =>
    `${pre}${quote}[REDACTED]${sep}[REDACTED]`);
  return out;
}
// SSH stdout JSONL 缓冲上限 —— 与本地 attachJsonlReader 的
// MAX_JSONL_BUFFER_CHARS(16MB)对齐。超限resync 到下一行,不关 transport。
const SSH_JSONL_MAX_BUFFER_CHARS = 16 * 1024 * 1024;
// 轮 40-w4 MEDIUM-1:写队列(pendingWrites)硬上限 —— SSH channel 建立阶段
// (execStream 挂住/极慢)时每次 writeLine 都会 push 闭包, 无上限会无界增长
// 且 RPC 层 timeout 无法移除 transport 队列里的项。超限 = channel 卡住,
// 关闭 transport(走 onClose 重连), 而不是继续累积。正常流量(单个 RPC
// 请求, 偶发并发)远低于此。
const MAX_PENDING_WRITES = 256;

/**
 * Conservative POSIX single-quote escape(与 ssh-keys.ts / codex-remote-transport 同款)。
 */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** per-host 远端 pi 二进制路径 cache(probe 一次,后续命中)。 */
const remotePiBinaryPathCache = new Map<string, string>();

/**
 * 解析远端 pi 二进制绝对路径。probe(远端 `pi --version`)+ cache,首次 ~200ms。
 * 远端路径形如 `$HOME/.xdt-server/v1/pi/pi`(installer 解压布局)。
 * 未安装 → 抛错(会话 start 前置的 silent install 应已装好)。
 */
export async function resolveRemotePiBinaryPath(host: RemoteHost): Promise<string> {
  const hostId = host.id;
  const cached = remotePiBinaryPathCache.get(hostId);
  if (cached) return cached;
  const probe = await probeRemoteAgent(host, 'pi');
  if (!probe.binaryPath) {
    throw new Error(
      `pi not installed on remote host ${hostId} — run install (Settings → Remote → Pi) or wait for silent install`,
    );
  }
  remotePiBinaryPathCache.set(hostId, probe.binaryPath);
  return probe.binaryPath;
}

const REMOTE_STAT_REASONS = new Map([
  ['EACCES', 'permission denied'],
  ['EPERM', 'operation not permitted'],
  ['ENOTDIR', 'a path component is not a directory'],
  ['ELOOP', 'too many symbolic links'],
  ['ENAMETOOLONG', 'file name too long'],
  ['EIO', 'file system input/output error'],
  ['ESTALE', 'stale file handle'],
  ['STAT_NOT_FOUND', 'stat is not available on the remote PATH'],
  ['STAT_PROBE_FAILED', 'neither GNU nor BSD stat options worked on the remote root'],
  ['STAT_UNKNOWN', 'unrecognized stat error'],
]);

// A path component can contain private data, including the final filename.
const REMOTE_STAT_TARGET_NAMES = new Set([
  'AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD', 'SKILL.md', '.git',
]);

/**
 * file ops / 安装脚本只需要 host 的 `id` + `exec` 两个原语(SSH 的 `remoteHost.exec`
 * = 远端 `bash -c <script>`,内容经 stdin)。
 *
 * 把它显式写成结构接口,是为了让**同一份** Pi file ops 实现能被两种 transport 复用:
 * SSH 直接传 `RemoteHost`;MCPRouter 传隧道控制面提供的等价 exec(见
 * `pi-mcpr-remote.ts`)。这里是本仓反复吃过的「同一规则复制两份必然漂移」形状,
 * 所以刻意不接受「抄一份 MCPR 版 file ops」的做法。
 */
export interface PiRemoteExecHost {
  readonly id: string;
  exec(
    cmd: string,
    opts?: {
      timeoutMs?: number;
      label?: string;
      input?: string;
      env?: Record<string, string>;
    },
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
}

/**
 * 远端 pi agentHome 文件操作原语(host 侧 SSH 实现)。
 *
 * 所有路径都是远端机器上的绝对路径。文件内容经 SSH stdin 管道写(cat > 原子写 +
 * chmod,内容绝不进命令行 —— 与 cc-manager bundle 上传同模式),stat 走 bash 脚本,
 * 删走 rm。pi 进程在远端读这些文件,host 侧必须把写/读/删落到远端机器。
 *
 * 参数取 `PiRemoteExecHost` 而不是 `RemoteHost`:SSH 与 MCPR 两种 transport 共用这一份
 * 实现(见该接口的说明)。
 */
export function createRemotePiFileOps(remoteHost: PiRemoteExecHost): PiRemoteFileOps {
  async function readBounded(file: string, maxBytes: number, fromEnd: boolean): Promise<string> {
    const boundedBytes = Math.max(1, Math.min(Math.trunc(maxBytes), 4_194_304));
    const script = `P=${shellQuote(file)}; case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\$HOME}" != "$P" ] && P="\${H}\${P#\\$HOME}";; esac; [ -f "$P" ] || exit 44; ${fromEnd ? 'tail' : 'head'} -c ${boundedBytes} "$P"`;
    const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
      timeoutMs: 10_000,
      label: 'agent-remote-read-file',
    });
    if (result.exitCode !== 0) {
      throw new Error(`remote read failed (exit ${result.exitCode})`);
    }
    return result.stdout;
  }

  async function inspectPath(file: string, operation: 'stat' | 'lstat') {
    // First launch cannot assume Node is installed, and shell -f/-e can't
    // distinguish a missing path from one that can't be searched.
    const follow = operation === 'stat' ? '-L ' : '';
    const script = `
P=${shellQuote(file)}
case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\\$HOME}" != "$P" ] && P="\${H}\${P#\\\$HOME}";; esac
fail() { printf '%s' "$1" >&2; exit 1; }
command -v stat >/dev/null 2>&1 || fail STAT_NOT_FOUND
if LC_ALL=C stat ${follow}-c '%F' -- / >/dev/null 2>&1; then
  set -- -c '%F'
else
  set -- -f '%HT'
fi
if RESULT=$(LC_ALL=C stat ${follow}"$@" -- "$P" 2>&1); then
  case "$RESULT" in
    'regular file'|'regular empty file'|'Regular File') printf 'FILE\\n' ;;
    'symbolic link'|'Symbolic Link') printf 'SYMLINK\\n' ;;
    *) printf 'OTHER\\n' ;;
  esac
else
  case "$RESULT" in
    *': No such file or directory') printf 'MISSING\\n' ;;
    *': Permission denied') fail EACCES ;;
    *': Operation not permitted') fail EPERM ;;
    *': Not a directory') fail ENOTDIR ;;
    *': Too many levels of symbolic links') fail ELOOP ;;
    *': File name too long') fail ENAMETOOLONG ;;
    *': Input/output error') fail EIO ;;
    *': Stale file handle'|*': Stale NFS file handle') fail ESTALE ;;
    *)
      LC_ALL=C stat ${follow}"$@" -- / >/dev/null 2>&1 || fail STAT_PROBE_FAILED
      fail STAT_UNKNOWN
      ;;
  esac
fi
`;
    const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
      timeoutMs: 10_000,
      label: `pi-remote-${operation}`,
    });
    if (result.exitCode !== 0) {
      // The remote host may write arbitrary text to stderr. Only expose the
      // diagnostics we explicitly recognize, along with a safe target name.
      const code = result.stderr.trim();
      const reason = REMOTE_STAT_REASONS.get(code);
      const name = posix.basename(file);
      const target = REMOTE_STAT_TARGET_NAMES.has(name) ? name : 'a remote path';
      const detail = reason ? `: ${code} (${reason})` : '';
      throw new Error(`remote ${operation} failed (exit ${result.exitCode})${detail} while checking ${target}`);
    }
    const kind = result.stdout.trim();
    if (kind === 'FILE' || kind === 'OTHER' || kind === 'SYMLINK' || kind === 'MISSING') return kind;
    throw new Error(`remote ${operation} returned an invalid response`);
  }

  return {
    async mkdirp(dir: string): Promise<void> {
      // 轮 22 CRITICAL:远端 agentHome 是字面 $HOME/... —— 必须用**远端** HOME
      // 展开。bash 双引号只展开一次参数(值里的 $HOME 不再递归展开), 且
      // ${P/#$HOME/$HOME} 右侧在单引号内不展开 —— 本地 JS 插值会把 Windows
      // 本地 HOME 拼进去(建出 /c/Users/... 字面目录), 字面 \$HOME 又得不到
      // 远端值。
      // 轮 43 P1(codex-connector):eval "P=$P" 对路径内 shell 语法(如 $(...)/反引号)
      // 无防护, 会执行命令替换。改用 H=\$(printf ...) 取远端 HOME + 参数替换
      // ${P#\$HOME} 剥离前缀(无 eval, 无注入风险)。
      const script = `P=${shellQuote(dir)}; case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\\$HOME}" != "$P" ] && P="\${H}\${P#\\\$HOME}";; esac; mkdir -p "$P"`;
      const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
        timeoutMs: 15_000,
        label: 'pi-remote-mkdirp',
      });
      if (result.exitCode !== 0) {
        throw new Error(`remote mkdir failed (exit ${result.exitCode}): ${result.stderr.trim().slice(0, 200)}`);
      }
    },

    async writeFile(file: string, content: string, mode?: number): Promise<void> {
      const script = [
        `REMOTE_PATH=${shellQuote(file)}`,
        // 轮 43 P1(codex-connector):eval 换 H=$(printf) + 参数替换, 无注入风险。
        `case "$REMOTE_PATH" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${REMOTE_PATH#\\\$HOME}" != "$REMOTE_PATH" ] && REMOTE_PATH="\${H}\${REMOTE_PATH#\\\$HOME}";; esac`,
        `mkdir -p "$(dirname "$REMOTE_PATH")"`,
        // 原子写:内容只经 stdin 进入,不进 argv(ps / ssh audit log / 错误消息都看不到)。
        // (umask 077 && cat >) 而非 cat > + chmod:后者在 chmod 执行前文件已按
        // 默认 umask(常见 022)创建,同机其他用户存在短暂读取窗口(R5 安全审计 H-1)。
        // umask 077 让文件从创建那一刻起就是 600。
        `(umask 077 && cat > "$REMOTE_PATH")`,
        mode !== undefined ? `chmod ${mode.toString(8)} "$REMOTE_PATH"` : '',
      ].join('\n');
      const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
        input: content,
        timeoutMs: 30_000,
        label: 'pi-remote-write-file',
      });
      if (result.exitCode !== 0) {
        throw new Error(`remote write failed (exit ${result.exitCode}): ${result.stderr.trim().slice(0, 200)}`);
      }
    },

    async stat(file: string): Promise<{ isFile: boolean } | null> {
      const kind = await inspectPath(file, 'stat');
      // BSD stat -L falls back to lstat when the link target is missing.
      if (kind === 'MISSING' || kind === 'SYMLINK') return null;
      return { isFile: kind === 'FILE' };
    },

    async lstat(file: string): Promise<{ isSymbolicLink: boolean } | null> {
      const kind = await inspectPath(file, 'lstat');
      if (kind === 'MISSING') return null;
      return { isSymbolicLink: kind === 'SYMLINK' };
    },

    readFile: (file, maxBytes = 1_048_576) => readBounded(file, maxBytes, false),
    readFileTail: (file, maxBytes) => readBounded(file, maxBytes, true),

    async sha256File(file: string): Promise<string> {
      const script = [
        `P=${shellQuote(file)}`,
        `case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\$HOME}" != "$P" ] && P="\${H}\${P#\\$HOME}";; esac`,
        `[ -f "$P" ] || exit 44`,
        `if command -v sha256sum >/dev/null 2>&1; then sha256sum "$P" | awk '{print $1}'; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$P" | awk '{print $1}'; elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 "$P" | awk '{print $NF}'; else exit 45; fi`,
      ].join('\n');
      const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
        timeoutMs: 30_000,
        label: 'agent-remote-sha256-file',
      });
      const digest = result.stdout.trim().split(/\r?\n/).pop()?.toLowerCase() ?? '';
      if (result.exitCode !== 0 || !/^[a-f0-9]{64}$/.test(digest)) {
        throw new Error(`remote sha256 failed (exit ${result.exitCode})`);
      }
      return digest;
    },

    async rm(fileOrDir: string, opts?: { recursive?: boolean }): Promise<void> {
      const flag = opts?.recursive === true ? ' -rf' : ' -f';
      // 轮 43 P1(codex-connector):eval 换 H=$(printf) + 参数替换, 无注入风险。
      const script = `P=${shellQuote(fileOrDir)}; case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\\$HOME}" != "$P" ] && P="\${H}\${P#\\\$HOME}";; esac; rm${flag} "$P"`;
      const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
        timeoutMs: 10_000,
        label: 'pi-remote-rm',
      });
      if (result.exitCode !== 0) {
        // rm -f 对不存在路径不报错;这里只对真正异常(权限等)抛。
        const msg = result.stderr.trim().slice(0, 200);
        if (msg) throw new Error(`remote rm failed (exit ${result.exitCode}): ${msg}`);
      }
    },

    async listDir(dir: string): Promise<string[]> {
      // 轮 43 P1(codex-connector):eval 换 H=$(printf) + 参数替换, 无注入风险。
      const script = `P=${shellQuote(dir)}; case "$P" in '$HOME'/*) H=$(printf '%s' "$HOME"); [ "\${P#\\\$HOME}" != "$P" ] && P="\${H}\${P#\\\$HOME}";; esac; ls -1 "$P" 2>/dev/null || true`;
      const result = await remoteHost.exec(`bash -c ${shellQuote(script)}`, {
        timeoutMs: 10_000,
        label: 'pi-remote-listdir',
      });
      if (result.exitCode !== 0) return [];
      return result.stdout
        .trim()
        .split(/\r?\n/)
        .filter((s) => s.length > 0 && s !== '.');
    },
  };
}

/**
 * 「字节从哪来」的唯一抽象。
 *
 * 远端 Pi 的协议实现(JSONL 分帧 / 背压 / 超时 / stderr 脱敏 / 大帧处理)与 transport
 * 无关,差异只在**取哪条字节通道**:
 *   - SSH (`createSshPiTransport` / `createSshPiDaemonTransport`):先在远端把 pi 拉起来
 *     (`pi/ensure` 把 cmd/env 写进 env-file),再 `remoteHost.execStream` 跑
 *     `pi-manager bridge --socket <session sock>` 把它的 stdio 拽回本地;
 *   - MCPRouter (`createMcprPiTransport`,`pi-mcpr-remote.ts`):runtime 已经把 agent-tunnel
 *     接到那句话的等价 stdio,所以客户端只开隧道。
 *
 * 两种来源都把同一个 `ExecStreamHandle` 形状交回共享核心,因此 PiRpcProcess 对差异零感知。
 */
export interface PiByteChannelProvider {
  /** 日志/错误里标识这条远端通道(SSH host id,或 `mcpr:<instanceId>`)。 */
  readonly transportId: string;
  /** 远端 pi 二进制路径(plan-mode 扩展路径 / 子代理 spawn env 需要它)。 */
  readonly remoteBinaryPath: string;
  /**
   * 直连模式的 env block(经通道 stdin 写入,先于任何 RPC 帧);daemon / MCPR 模式
   * 为 undefined —— 那两条的 env 走各自的 non-stdin 通道(env-file / 隧道控制面)。
   */
  readonly envViaStdin?: Record<string, string | undefined>;
  /**
   * 建立/取到承载 pi `--mode rpc` JSONL 的字节通道。返回 null 表示通道建立期间
   * transport 已被显式关闭(调用方不再消费,且已自行兜底 kill 迟到通道)。
   */
  open(): Promise<ExecStreamHandle | null>;
  /** transport 关闭时的一次性收尾(SSH daemon: 杀远端 pi;直连 / MCPR 省略)。 */
  dispose?(): Promise<void>;
}

/**
 * createSshPiTransport — 直连模式:远端直接 spawn `pi --mode rpc`,ssh exec 桥 stdio。
 * 断链即进程终止(无 daemon 持久),重连 = 重新 spawn + switch_session resume。
 */
export function createSshPiTransport(opts: SshPiTransportOptions): PiTransport {
  // wrapper:stdin 前段 = env block(read 到空行 break + export), 之后 exec pi ——
  // exec 替换 bash 进程后, 剩余 stdin 直接流入 pi(JSONL 命令)。
  // 注意:不能 `export "$LINE"` —— 双引号展开后 bash 会把展开结果重新当赋值
  // 语句解析, `K=$(cmd)` 文本会被执行命令替换(R5 安全审计 H-1)。改为参数展开
  // 先拆 KEY/VALUE, 再 `export "$KEY"="$VALUE"` —— 已展开的字符串不再递归解析,
  // 值里的 `$()` / 反引号只是普通文本。KEY 再做一次白名单校验(host 侧
  // serializeEnvBlock 已验, 这里是纵深防御)。
  const args = opts.args.map(shellQuote).join(' ');
  const script = `
        while IFS= read -r LINE; do
          [ -z "$LINE" ] && break
          KEY=${'${LINE%%=*}'}
          case "$KEY" in
            [A-Za-z_][A-Za-z0-9_]*) VAL=${'${LINE#*=}'}; export "$KEY"="$VAL" ;;
          esac
        done
        cd ${shellQuote(opts.cwd)} || exit 1
        exec ${shellQuote(opts.binaryPath)} ${args}
      `.trim();
  const cmd = `bash -c ${shellQuote(script)}`;
  return createPiTransportFromProvider(opts, {
    transportId: opts.remoteHost.id,
    remoteBinaryPath: opts.binaryPath,
    envViaStdin: opts.env,
    open: () => opts.remoteHost.execStream(cmd, {
      timeoutMs: opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
    }),
  });
}

/**
 * pi-manager 路径:确保单例 daemon 持有 pi(RPC ensure, 条件 restart 语义),
 * 返回 bridge 命令(session socket 桥回 ssh channel)。
 *
 * env 经 RPC 参数传递(不进命令行), daemon 内部写 per-session env-file(0600)。
 */
async function buildPiManagerDaemonCmd(
  opts: SshPiTransportOptions,
  chanOpts: SshPiChannelOptions,
  logger: Logger,
): Promise<string> {
  const sessionId = chanOpts.daemonSessionId!;
  // env 校验(R6 M-7):KEY 白名单 + 值拒换行/NUL(轮 18-U1:拒 \0 与 daemon 侧
  // session-registry 的 /[\r\n\0]/ 对齐 —— 否则 NUL 经 RPC 到 daemon 后
  // env-file 无法保真, 且与 direct 路径同款 fail-closed)。daemon 侧也校验,
  // 这里快速失败。
  const env = sanitizePiEnsureEnv(chanOpts.envViaFile ?? {});
  // 轮 22-Z2 CRITICAL:piCmd 由 daemon 侧 `bash -c <cmd>` 执行 —— 引号/注入口径见
  // `buildPiLaunchCommand`(与 MCPRouter 分支共用同一份实现,避免两处漂移)。
  const piCmd = buildPiLaunchCommand({
    cwd: opts.cwd,
    binaryPath: opts.binaryPath,
    args: opts.args,
  });
  // 轮 42 P1(codex-connector):envHash 必须覆盖**完整启动身份** —— 旧版只 hash
  // env-file 内容, 但现存子进程的启动身份还依赖 cmd/args(如 BYOM baseUrl /
  // wire protocol 变化会改 models.json 内容 → 经 CINDY_PI_MANAGED_RG_PATH 等
  // env 之外的路由体现; gateway endpoint 变更同理)。env 相同但 cmd/args 变时
  // 纯 attach 会让旧 pi 继续用启动时加载的旧配置。hash 加入 piCmd 与 cwd。
  const launchHash = computePiLaunchEnvHash({ env, command: piCmd, cwd: opts.cwd });
  const ensured = await piManagerEnsure(opts.remoteHost, logger, {
    sessionId,
    cmd: piCmd,
    env,
    envHash: launchHash,
    restart: true,
    // cwd 归属显式写进契约：SSH 的 `piCmd` 自带 `cd <远端绝对路径> &&`，spawn cwd 与它无关，
    // 所以声明 `command`（不向 daemon 要求任何 spawn 目录）。别再靠 daemon 的进程 cwd 隐式补。
    cwdPolicy: 'command',
  });
  // 轮 15 缺口 5:isReattach 留日志 —— 诊断断链重连是「会话继续」(消息历史
  // 完整)还是「全新 spawn」(历史可能丢)的关键线索。
  logger.debug('pi session ensured', {
    hostId: opts.remoteHost.id,
    sessionId,
    isReattach: ensured.isReattach,
  });
  // bridge session socket 到 ssh channel。sockPath 是展开后的绝对路径
  // (probe 返回 installDir 已展开 $HOME), 无需 bash -c wrapper 展开。
  // node/pi-manager 二进制路径用带缓存的 resolve(ensurePiManagerInstalled
  // 已 probe 过, 这里不重复 SSH 往返 —— 退役审轮 2 H-1)。
  const { nodeBinaryPath, piManagerBinaryPath } = await resolvePiManagerBinaryPaths(opts.remoteHost, logger);
  // 轮 22-Z2 CRITICAL(远端实测确认):bridgeScript 必须是 bash -c 的**单个 argv**
  // (直接拼会被远端 shell 拆词)。方案:内层路径用**双引号**(bash -c 收到脚本
  // 后 $HOME 活动展开, macOS 用户名空格由双引号容纳), 外层**整体 shellQuote**
  // 单引号包成单个 argv(外层 shell 不展开, bash -c 收到的是去掉引号的内容,
  // 其中双引号内 $HOME 正常展开)。node/pi-manager 路径是 probe 返回的字面
  // $HOME/...(白名单无注入), sockPath 来自 daemon 返回(绝对)。
  const bridgeScript = [
    `"${nodeBinaryPath}" "${piManagerBinaryPath}" bridge --socket "${ensured.sockPath}"`,
  ].join(' ');
  return `bash -c ${shellQuote(bridgeScript)}`;
}

/* ============================ 启动身份(SSH 与 MCPR 共用) ============================ */

/**
 * `pi/ensure` 的 env 校验(R6 M-7):KEY 白名单 + 值拒换行/NUL(与 daemon 侧
 * session-registry 的 /[\r\n\0]/ 对齐 —— 否则 NUL 经 RPC 到 daemon 后 env-file
 * 无法保真)。daemon 侧也校验,这里快速失败。
 *
 * SSH(env-file)与 MCPR(pi/ensure over tunnel)共用这一份,避免两条路径的
 * fail-closed 口径漂移。
 */
export function sanitizePiEnsureEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n\0]/.test(v)) {
      throw new Error(`pi-manager: unsafe env entry ${JSON.stringify(k)} — key must be [A-Za-z_][A-Za-z0-9_]*, value must not contain newlines or NUL`);
    }
    out[k] = v;
  }
  return out;
}

/**
 * 构造 pi 启动命令行(`cd <cwd> && exec <binaryPath> <args…>`)—— daemon 侧
 * `bash -c <cmd>` 执行,SSH 与 MCPR 两个分支共用。
 *
 * 轮 22-Z2 CRITICAL:cmd 内单引号会冻住字面 $HOME(cwd/binaryPath 可能来自 probe 的
 * 字面 `$HOME/...`),导致 cd/exec 找不到路径 → pi 秒退(LAZY_CREATE_FAILED 同源)。
 * 双引号包住路径:bash -c 收到 cmd 后 $HOME 活动展开, macOS 用户名空格由双引号容纳。
 * args 里也可能含 `$HOME/...` 字面值(轮 42 P1:--session-dir / plan-mode --extension),
 * 同样用双引号,其余 shellQuote。
 *
 * 注入防护:双引号内非 `$HOME/` 前缀的 `$`、反引号、双引号会展开 —— 一律拒。
 */
export function buildPiLaunchCommand(opts: {
  /**
   * 启动目录。`null` = **宿主拥有工作目录**（PSB 远程工作区：宿主按服务端会话记录里的工作区
   * spawn，Cindy 传的是 `/psb-remote/…` 虚拟路径，`cd` 到它只会 `exit 1`）。
   */
  cwd: string | null;
  binaryPath: string;
  args: readonly string[];
}): string {
  const unsafeDollar = (s: string): boolean => {
    const rest = s.startsWith('$HOME/') ? s.slice('$HOME/'.length) : s;
    return /[\$`"]/.test(rest);
  };
  if (unsafeDollar(opts.binaryPath)) {
    throw new Error('pi-manager: unsafe binaryPath (contains $, backtick, or double-quote)');
  }
  if (opts.cwd !== null && unsafeDollar(opts.cwd)) {
    throw new Error('pi-manager: unsafe cwd (contains $, backtick, or double-quote)');
  }
  const quotePiArg = (arg: string): string => {
    if (!arg.startsWith('$HOME/')) return shellQuote(arg);
    const rest = arg.slice('$HOME/'.length);
    if (/[\$`"]/.test(rest)) {
      throw new Error('pi-manager: unsafe arg value (contains $, backtick, or double-quote after $HOME/)');
    }
    return `"${arg}"`;
  };
  const launch = `exec "${opts.binaryPath}" ${opts.args.map(quotePiArg).join(' ')}`;
  if (opts.cwd === null) return launch;
  return [`cd "${opts.cwd}" || exit 1`, launch].join('\n');
}

/**
 * `pi/ensure` 的 `envHash` —— daemon 用它做**纯 attach vs 重启**的判定,因此必须覆盖
 * 完整启动身份:env-file 内容 + 启动命令行 + cwd(轮 42 P1:env 相同但 cmd/args 变时,
 * 纯 attach 会让旧 pi 继续用启动时加载的旧配置)。
 */
export function computePiLaunchEnvHash(opts: {
  env: Record<string, string>;
  command: string;
  cwd: string;
}): string {
  const envHash = createHash('sha256')
    .update(Object.entries(opts.env).map(([k, v]) => `${k}=${v}`).join('\n'))
    .digest('hex');
  return createHash('sha256')
    .update(envHash)
    .update('\n')
    .update(opts.command)
    .update('\n')
    .update(opts.cwd)
    .digest('hex');
}

/** pi-manager 二进制路径(带 per-host cache, 避免每次 bridge 都重复 probe)。 */
const piManagerPathsCache = new Map<string, { nodeBinaryPath: string; piManagerBinaryPath: string }>();

/**
 * 清除某 host 的远端路径 cache(轮 40-w4-t4 MEDIUM):host remove/disconnect/
 * update 后同名 host 重建会串到旧远端路径 —— 必须显式失效。
 */
export function invalidateRemotePiPathCaches(hostId: string): void {
  remotePiBinaryPathCache.delete(hostId);
  piManagerPathsCache.delete(hostId);
}

async function resolvePiManagerBinaryPaths(
  remoteHost: RemoteHost,
  logger: Logger,
): Promise<{ nodeBinaryPath: string; piManagerBinaryPath: string }> {
  const cached = piManagerPathsCache.get(remoteHost.id);
  if (cached) return cached;
  const probe = await probePiManager(remoteHost);
  const paths = { nodeBinaryPath: probe.nodeBinaryPath, piManagerBinaryPath: probe.piManagerBinaryPath };
  piManagerPathsCache.set(remoteHost.id, paths);
  return paths;
}

/**
 * createSshPiDaemonTransport — daemon 持久模式:远端 pi-manager 持有 pi
 * 进程(setsid 常驻, stdin/stdout 桥 unix socket), 本地 `daemon proxy --sock` 桥
 * socket 字节流。SSH 断链后 pi 会话继续跑, 重连后重新 proxy 即 attach(对齐
 * codex app-server daemon / cc-mgr 持久模型)。
 *
 * env 注入:env 经 env-file(daemon spawn pi 时读一次, 断开重连不再重传);env 真值
 * 只在远端 env-file 里(spawn 时注入), 不进命令行。
 */
export function createSshPiDaemonTransport(opts: SshPiTransportOptions & {
  /** daemon 会话 id(远端 ensure 的 session key;host 传 maker sessionId)。 */
  daemonSessionId?: string;
}): PiTransport {
  // daemon 模式必须有唯一 sessionId(env-file / pidfile / socket 文件名都拼它)。
  // 缺失(匿名会话)→ 回退直连模式,避免多个匿名会话共享同一 daemon 进程
  // (共享 stdin/stdout + 关一个杀全部 —— R2 生命周期 B1)。
  if (!opts.daemonSessionId || !/^[A-Za-z0-9_-]{1,128}$/.test(opts.daemonSessionId)) {
    if (opts.daemonSessionId) {
      // 显式传入但含非法字符(路径遍历面)或超长(MAX_PATH):拒绝而非静默降级。
      throw new Error(
        `pi daemon: unsafe daemonSessionId ${JSON.stringify(opts.daemonSessionId)} — only [A-Za-z0-9_-]{1,128} allowed`,
      );
    }
    // 匿名会话缺 daemonSessionId → 回退直连。不静默:留日志便于诊断
    // (R5 配置审计 M-4 —— 会话未持久化、断链即终止)。
    opts.logger.warn('pi daemon: no daemonSessionId for this session — falling back to direct transport (no persistence)');
    return createSshPiTransport(opts);
  }
  const daemonSessionId = opts.daemonSessionId;
  return createPiTransportFromProvider(opts, {
    transportId: opts.remoteHost.id,
    remoteBinaryPath: opts.binaryPath,
    envViaStdin: undefined,
    async open() {
      // 每次调用都要重新 ensure(纯 attach 语义由 daemon 的 envHash 全量对比决定);
      // ensure 返回的 session socket 才是这次要桥的目标。
      const chanOpts: SshPiChannelOptions = {
        envViaStdin: undefined,
        envViaFile: opts.env,
        daemonSessionId,
      };
      const cmd = await buildPiManagerDaemonCmd(opts, chanOpts, opts.logger);
      return await opts.remoteHost.execStream(cmd, {
        timeoutMs: opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      });
    },
    dispose: () => killRemotePiManagerSession(opts.remoteHost, daemonSessionId, opts.logger),
  });
}

interface SshPiChannelOptions {
  /** stdin env block(直连模式;首条命令前写入)。 */
  envViaStdin: Record<string, string | undefined> | undefined;
  /** env-file 内容(daemon 模式;ensure 时写入远端文件)。 */
  envViaFile: Record<string, string | undefined> | undefined;
  /** daemon 会话 id(daemon 模式;ensure 的 session key)。 */
  daemonSessionId: string | undefined;
}

/**
 * 共享核心只需要「日志 + 握手指时」;远端身份、二进制路径、env 都从 provider 取。
 * 收窄参数是为了让 MCPR 那条路径不必伪造 SSH 的 host 形状。
 */
export interface PiTransportCoreOptions {
  logger: Logger;
  /** ssh exec / 隧道建立 + 首个 stdout 字节的总等待预算。默认 15s。 */
  handshakeTimeoutMs?: number;
}

/**
 * 共享的 Pi 协议核心:一条已建立的字节通道 → `PiTransport`。
 *
 * 与 transport 无关的部分(JSONL 分帧、UTF-8 跨块解码、背压、握手指时、超大帧 resync、
 * stderr 脱敏)全在这里;transport 的差异被 `PiByteChannelProvider` 吸收 ——
 * SSH 的 daemon/直连与 MCPRouter 隧道三种字节来源共用这一份实现。
 */
export function createPiTransportFromProvider(
  opts: PiTransportCoreOptions,
  provider: PiByteChannelProvider,
): PiTransport {
  const logger = opts.logger.child('pi-transport');
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  let channel: ExecStreamHandle | null = null;
  let closed = false;
  let handshakeTimer: NodeJS.Timeout | null = null;
  /** 直连模式的 env block 是否已写入 channel(写前不得 drain RPC 命令)。 */
  let envWritten = false;

  const lineHandlers = new Set<PiLineHandler>();
  const oversizedHandlers = new Set<PiOversizedFrameHandler>();
  const closeHandlers = new Set<PiCloseHandler>();
  const stderrHandlers = new Set<(line: string) => void>();
  const pendingWrites: Array<{ line: string; resolve: () => void; reject: (err: Error) => void }> = [];
  let stderrBuffer = '';
  let skippingOversizedStderr = false;
  /** stdout 行切分缓冲(ssh channel 文本块可能跨行/半行)。 */
  let stdoutBuffer = '';
  let skippingOversizedLine = false;
  // 轮 8 发现 5:ExecStreamHandle.onStdout 用 chunk.toString('utf8') 逐块解码,
  // 跨 chunk 的多字节 UTF-8 字符会被切成 U+FFFD。改用 onStdoutBytes +
  // StringDecoder(与 attachJsonlReader 同款), 保证 JSONL 帧内中文/emoji 不损坏。
  let stdoutDecoder = new StringDecoder('utf8');

  /** stdout 尾部 flush(幂等):channel 关闭/主动 close 前把 stdoutBuffer 里
   *  残留的未换行尾帧(pi 崩溃前输出半行 / 最后一行无 \n)吐给 lineHandlers,
   *  decoder.end() 同时吐出跨 chunk 滞留的半字节序列。轮 8 发现 2(HIGH) 补的
   *  flush 只挂在 ch.onClose 里, fireClose 先置 closed 会把它挡掉 —— 任何
   *  close 路径(自然关闭/队列溢出/缓冲超限/error)都先执行一次(轮 20-V3 MEDIUM)。 */
  let flushedTail = false;
  const flushStdoutTail = (): void => {
    if (flushedTail) return;
    flushedTail = true;
    const tail = stdoutBuffer + stdoutDecoder.end();
    stdoutBuffer = '';
    if (!skippingOversizedLine && tail.trim().length > 0 && tail.length <= SSH_JSONL_MAX_BUFFER_CHARS) {
      fireLine(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
    }
  };

  const fireClose = (info: PiTransportCloseInfo): void => {
    if (closed) return;
    closed = true;
    flushStdoutTail();
    if (!skippingOversizedStderr && stderrBuffer) emitStderrLine(stderrBuffer);
    stderrBuffer = '';
    if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
    clearBackpressureTimer();
    drainListenerAttached = false;
    const err = new Error(`pi transport (${provider.transportId}) closed: ${info.reason}`);
    for (const w of pendingWrites.splice(0)) w.reject(err);
    try { channel?.kill(); } catch { /* best-effort */ }
    channel = null;
    for (const handler of closeHandlers) {
      try { handler(info); } catch { /* handler should not throw */ }
    }
  };

  const fireLine = (line: string): void => {
    for (const handler of lineHandlers) handler(line);
  };

  const fireOversizedFrame = (): void => {
    for (const handler of oversizedHandlers) {
      try { handler(); } catch { /* handler should not throw */ }
    }
  };

  const fireStderr = (line: string): void => {
    for (const handler of stderrHandlers) handler(line);
  };

  // SSH callbacks deliver chunks, whereas PiTransport promises complete lines.
  // Redact only after framing; never expose a truncated secret from an oversized line.
  const emitStderrLine = (line: string): void => {
    if (!line.trim()) return;
    const redacted = redactCredentialText(redactSensitiveText(line.replace(/\r$/, '')));
    logger.warn('pi ssh stderr', { line: redacted.slice(0, 500) });
    fireStderr(redacted);
  };
  const consumeStderr = (chunk: string): void => {
    if (closed) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start);
      const end = newline === -1 ? chunk.length : newline;
      if (!skippingOversizedStderr) {
        if (stderrBuffer.length + end - start > MAX_STDERR_LINE_CHARS) {
          stderrBuffer = '';
          skippingOversizedStderr = true;
        } else {
          stderrBuffer += chunk.slice(start, end);
        }
      }
      if (newline === -1) break;
      if (!skippingOversizedStderr) emitStderrLine(stderrBuffer);
      stderrBuffer = '';
      skippingOversizedStderr = false;
      start = newline + 1;
    }
  };

  /** 轮 23-H4 HIGH:背压感知的写入 —— channel.write 返回 false(ssh2 缓冲满)
   *  时**不 resolve**, 等 channel drain 再写下一条; 带背压超时(防 drain 永不
   *  触发挂死)fireClose。写入抛错 reject 该条。 */
  let backpressureTimer: NodeJS.Timeout | null = null;
  let drainListenerAttached = false;
  // 轮 42 P2(codex-connector):背压等待标志 —— write 返回 false 时置位, drain
  // 触发前**不重入 drainPending**。否则新的 writeLine() 或 stdout chunk 在
  // drain 前再调 drainPending, 会重写 pendingWrites[0](同一帧), 慢 SSH 背压
  // 下重复 RPC 帧(重放 prompt/控制响应, 破坏请求顺序)。
  let waitingDrain = false;
  const clearBackpressureTimer = (): void => {
    if (backpressureTimer) { clearTimeout(backpressureTimer); backpressureTimer = null; }
  };
  const drainPending = (): void => {
    // 背压等待中: 等 drain 回调继续, 不重入(防止重写当前帧)。
    if (waitingDrain) return;
    // 一次只写一条:write 返回 false → 等 drain 再继续(背压闭环)。
    const next = pendingWrites[0];
    if (!next) return;
    if (!channel || closed) return;
    let ok = false;
    try {
      ok = channel.write(next.line + '\n');
    } catch (err) {
      pendingWrites.shift();
      next.reject(err instanceof Error ? err : new Error(String(err)));
      drainPending();
      return;
    }
    if (ok) {
      pendingWrites.shift();
      next.resolve();
      drainPending(); // 继续下一条
      return;
    }
    // 缓冲满:等 drain(带超时 —— 慢链路卡死时 fireClose 走重连)。
    waitingDrain = true;
    if (backpressureTimer) clearTimeout(backpressureTimer);
    backpressureTimer = setTimeout(() => {
      backpressureTimer = null;
      waitingDrain = false;
      fireClose({
        code: null,
        signal: null,
        reason: 'pi remote write backpressure timeout (channel stuck?)',
      });
    }, 30_000);
    backpressureTimer.unref?.();
    // onDrain 只注册一次(避免每次背压累积 listener); drain 后清除标志,
    // 下一次背压重新注册。
    if (!drainListenerAttached) {
      drainListenerAttached = true;
      channel.onDrain(() => {
        drainListenerAttached = false;
        waitingDrain = false;
        clearBackpressureTimer();
        drainPending();
      });
    }
  };

  const writeLine = (line: string): Promise<void> => {
    if (closed) return Promise.reject(new Error('pi remote transport already closed'));
    // 轮 40-w4 MEDIUM-1:队列溢出 = channel 卡住(建立阶段挂死或消费不及),
    // 关闭 transport 让上层走 onClose 重连 —— 比无界增长(闭包/内存)和
    // 卡住恢复后批量 drain 已超时旧请求都好。
    if (pendingWrites.length >= MAX_PENDING_WRITES) {
      fireClose({
        code: null,
        signal: null,
        reason: `pi remote write queue overflow (${MAX_PENDING_WRITES} pending — channel stuck?)`,
      });
      return Promise.reject(new Error('pi remote transport write queue overflow'));
    }
    return new Promise<void>((resolve, reject) => {
      pendingWrites.push({ line, resolve, reject });
      // channel 就绪 + env 已写才真正 drain(R2 传输 Bug4/5:未就绪时 reject 会让
      // 慢 SSH 下首条 get_state 失败;env 未写时先 drain 会让 RPC 命令被 wrapper
      // 当 KEY=VALUE 消费)。就绪则由 channel 建立后的 drainPending() 触发。
      if (channel && envWritten) drainPending();
    });
  };

  void (async () => {
    try {
      // 「字节从哪来」完全交给 provider:SSH 直连 = execStream 跑 wrapper;
      // SSH daemon = 先 pi/ensure 再 execStream 桥 session socket;MCPR = 开 agent-tunnel
      // (runtime 已把它接到等价的 bridge stdio)。三种来源都在这里收敛成同一个 handle。
      // 轮 40-w4-t6 HIGH:通道可能晚于 handshake timeout/close() 返回 ——
      // 不能在已 closed 的 transport 上继续注册 handler/写 env/发命令。晚到
      // channel 必须立即 kill(否则远端进程/channel 成孤儿累积)。
      const lateChannel = await provider.open();
      if (!lateChannel) return;
      if (closed) {
        try { lateChannel.kill(); } catch { /* best-effort */ }
        return;
      }
      channel = lateChannel;
      const ch = channel;
      // 直连模式:channel 建立后**先写** env block,再 drain 排队的 RPC 命令
      // (R2 传输 Bug5:命令先于 env 到达会被 wrapper 当 KEY=VALUE 消费丢失)。
      if (provider.envViaStdin) {
        // 轮 8 发现 10:直连模式 env 校验与 daemon 模式对齐 —— 值含 \n 会被
        // wrapper 的 read -r 按行拆开, 后续形如 FOO=bar 的行可能被 case 命中
        // 额外 export(注入面)。wrapper 有 KEY case 白名单兜底, 这里纵深防御
        // 快速失败。
        const envEntries = Object.entries(provider.envViaStdin).filter(([, v]) => v !== undefined);
        for (const [k, v] of envEntries) {
          // 轮 18-U1 MEDIUM:拒 \0 与 daemon 路径对齐(session-registry 同款
          // /[\r\n\0]/) —— wrapper 的 read -r 无法保真 NUL 字节, 会截断/腐化
          // env block, 实际环境与调用方输入不一致(direct 路径缺同等 fail-closed)。
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n\0]/.test(v!)) {
            fireClose({
              code: null,
              signal: null,
              reason: `unsafe env entry ${JSON.stringify(k)} — key must be [A-Za-z_][A-Za-z0-9_]*, value must not contain newlines or NUL`,
            });
            ch.kill();
            return;
          }
        }
        const envLines = envEntries.map(([k, v]) => `${k}=${v}`);
        ch.write(envLines.join('\n') + '\n\n');
      }
      ch.onStdoutBytes((chunk: Buffer) => {
        if (closed) return;
        if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
        stdoutBuffer += stdoutDecoder.write(chunk);
        // 与本地 attachJsonlReader 对齐:超限丢掉当前行并resync 到下一个 \n。
        // 合法 get_entries 带图历史可以超过 16MB;关 transport 会把整段会话打死。
        while (true) {
          if (skippingOversizedLine) {
            const newlineIndex = stdoutBuffer.indexOf('\n');
            if (newlineIndex === -1) {
              stdoutBuffer = '';
              stdoutDecoder = new StringDecoder('utf8');
              break;
            }
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            skippingOversizedLine = false;
            continue;
          }
          const newlineIndex = stdoutBuffer.indexOf('\n');
          if (newlineIndex === -1) {
            if (stdoutBuffer.length > SSH_JSONL_MAX_BUFFER_CHARS) {
              logger.warn('pi remote stdout buffer exceeded limit — discarding until next newline', {
                hostId: provider.transportId,
                bytes: stdoutBuffer.length,
              });
              skippingOversizedLine = true;
              fireOversizedFrame();
              stdoutBuffer = '';
              stdoutDecoder = new StringDecoder('utf8');
            }
            break;
          }
          if (newlineIndex > SSH_JSONL_MAX_BUFFER_CHARS) {
            logger.warn('pi remote stdout discarded oversized JSONL frame', {
              hostId: provider.transportId,
              bytes: newlineIndex,
            });
            fireOversizedFrame();
            stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
            continue;
          }
          let line = stdoutBuffer.slice(0, newlineIndex);
          stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line.trim().length === 0) continue;
          fireLine(line);
        }
        drainPending();
      });
      envWritten = true;
      drainPending();
      ch.onStderr(consumeStderr);
      ch.onClose((info) => {
        // 尾部 flush 统一由 fireClose 里的 flushStdoutTail 执行(幂等)——
        // 这里不再自己 flush:fireClose 可能已被其它路径(队列溢出/缓冲超限/
        // error)先触发, 由 flushStdoutTail 保证任何 close 路径都收尾帧。
        if (!closed) {
          const reason = info.signal
            ? `ssh channel closed (signal=${info.signal})`
            : `ssh channel closed (exit code=${info.code ?? 'null'})`;
          const signal = (info.signal ?? null) as NodeJS.Signals | null;
          fireClose({ code: info.code ?? null, signal, reason });
        }
      });
      ch.onError((err) => {
        // err 不一定是 Error 实例(轮 8 发现 6):裸字符串/非对象时 message 为
        // undefined, 用 String() 兜底。
        const msg = err instanceof Error ? err.message : String(err);
        fireClose({ code: null, signal: null, reason: `ssh channel error: ${msg}` });
      });

    } catch (err) {
      // err 不一定是 Error 实例(依赖可能 throw 字符串), 用 String() 兜底避免
      // "(err as Error).message" 产出 "undefined"(R7 审计 M-2)。
      // 轮 40-w4-t16 HIGH(日志盲区):失败分支必须留结构化日志 —— 否则现场
      // 无法区分 buildCmd/execStream/env/首字节超时, 连不上被折叠成黑盒。
      logger.error('pi remote transport setup failed', {
        hostId: provider.transportId,
        stage: 'setup',
        channelEstablished: channel !== null,
        pendingWrites: pendingWrites.length,
        error: err instanceof Error ? err.message : String(err),
      });
      fireClose({
        code: null,
        signal: null,
        reason: `execStream failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
  })();

  // 轮 40-w4-t3 CRITICAL:handshake timeout 必须覆盖完整 setup 生命周期
  // (buildCmd → execStream → env block → 首个 stdout 字节)。旧实现只在
  // channel !== null 时 fireClose —— execStream 卡住(SSH client.exec callback
  // 永不返回)时 channel 恒为 null, timer 静默结束且 transport 永久半连接,
  // 上层 RPC timeout 无法触发 onClose 重连语义。
  //
  // 语义变化:从「channel 建立后未收到字节才超时」改为「从构造起 X ms 内未
  // 完成 setup + 首个字节就超时」。两种意图统一由这一个 timer 承担 ——
  // channel 建立前的 execStream 等待也计入预算, 慢 SSH 首连 15s 内正常完成
  // 不受影响(首个字节到达时 clearTimeout)。仍保留「有排队写入才 fireClose」
  // 的 R2 传输 Bug6 语义:只有正在等响应的 transport 才需要超时收口, 空闲
  // transport(无 pendingWrites)不误杀。
  handshakeTimer = setTimeout(() => {
    if (closed) return;
    if (pendingWrites.length === 0) {
      // 没有在等写入(空闲 transport)—— 保持打开, 由后续写入触发新的
      // handshake 计时。不 fireClose(R2 传输 Bug6 语义)。
      handshakeTimer = null;
      return;
    }
    const reason = `remote handshake timeout after ${handshakeTimeoutMs}ms (channel established: ${channel !== null})`;
    // 轮 40-w4-t16 HIGH(日志盲区):timeout 分支留诊断上下文(阶段/hostId)。
    logger.error('pi remote handshake timeout', {
      hostId: provider.transportId,
      stage: 'handshake',
      timeoutMs: handshakeTimeoutMs,
      channelEstablished: channel !== null,
      pendingWrites: pendingWrites.length,
    });
    // 迟到 channel 也一并 kill —— 防止 execStream 在超时后终于返回一个
    // 半建立 channel, 挂起远端进程/占住连接。
    try { channel?.kill(); } catch { /* best-effort */ }
    fireClose({ code: null, signal: null, reason });
  }, handshakeTimeoutMs);
  handshakeTimer.unref?.();

  return {
    writeLine,

    onLine(handler: PiLineHandler): () => void {
      lineHandlers.add(handler);
      return () => { lineHandlers.delete(handler); };
    },

    // 显式类型标注(轮 8 发现 4):与 PiTransport 接口契约对齐, 防重构引入
    // 类型漂移(对比 codex-remote-transport 的 StderrHandler 标注)。
    onStderr(handler: (line: string) => void): () => void {
      stderrHandlers.add(handler);
      return () => { stderrHandlers.delete(handler); };
    },

    onClose(handler: PiCloseHandler): () => void {
      closeHandlers.add(handler);
      return () => { closeHandlers.delete(handler); };
    },

    onOversizedFrame(handler: PiOversizedFrameHandler): () => void {
      oversizedHandlers.add(handler);
      return () => { oversizedHandlers.delete(handler); };
    },

    async close(reason = 'pi remote transport close()'): Promise<void> {
      if (closed) return;
      fireClose({ code: null, signal: null, reason });
    },

    get pid(): undefined {
      return undefined;
    },

    isClosed(): boolean {
      return closed;
    },

    // 远端实际使用的 pi 二进制路径(plan-mode 扩展 / subagent 都用它,不能是本地路径)。
    get remoteBinaryPath(): string {
      return provider.remoteBinaryPath;
    },

    // daemon / MCPR 这类「远端有独立生命周期」的通道:用户主动 close 会话时交给
    // provider 收尾。SSH daemon = 杀远端 daemon 持有的 pi(对齐 CC/Codex daemon
    // 生命周期);MCPR 隧道不需要客户端 kill(runtime 自己管会话,隧道关闭即断桥);
    // SSH 直连不设(断链即进程随 channel 死)。
    async killRemoteSession(): Promise<void> {
      await provider.dispose?.();
    },
  };
}

/** pi-manager 会话 kill(host 主动关会话时调用,杀远端 pi 进程;幂等)。 */
export async function killRemotePiManagerSession(
  remoteHost: RemoteHost,
  sessionId: string,
  logger?: Logger,
): Promise<void> {
  // 与 createSshPiDaemonTransport 同款白名单(session 进 RPC 与远端路径拼接)。
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
    throw new Error(`pi daemon: unsafe sessionId ${JSON.stringify(sessionId)} — only [A-Za-z0-9_-]{1,128} allowed`);
  }
  // pi-manager RPC kill;失败传播(残留由 daemon 空闲超时兜底)。
  // 轮 25 CRITICAL:SESSION_NOT_FOUND 视为幂等成功 —— rehydrate/resume 时 DB 里
  // 的 sdkSessionId 可能对应已 teardown/重启清掉的远端 session, 没有可杀的东西
  // = 目标态已达成, 不该上浮成 REHYDRATE_FAILED 卡死恢复路径。
  try {
    await piManagerKill(remoteHost, logger ?? remoteHostLogger, sessionId);
  } catch (err) {
    if ((err as { code?: string })?.code === 'SESSION_NOT_FOUND') {
      logger?.debug?.('pi killRemoteSession: session already gone (idempotent success)', { sessionId });
      return;
    }
    throw err;
  }
}

/** 轻量 logger 适配(pi-manager-client 需要)。 */
const remoteHostLogger: Logger = {
  debug: () => undefined,
  // info 用 console.log(轮 8 发现 9):info 是正常运维信息, 混入 stderr 会污染
  // 错误流; warn/error 保持 stderr。
  info: (msg, ctx) => console.log('[pi-ssh]', msg, ctx ?? ''),
  warn: (msg, ctx) => console.error('[pi-ssh][warn]', msg, ctx ?? ''),
  error: (msg, ctx) => console.error('[pi-ssh][error]', msg, ctx ?? ''),
  child: () => remoteHostLogger,
};
