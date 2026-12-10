import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { ManagerServer } from '../server.js';
import { SessionRegistry, type SdkQueryFactoryOptions, type SdkQueryLike } from '../session-registry.js';
import { wireSdkHandlers } from '../sdk-handlers.js';
import { buildRemoteClaudeSdkEnv, ensureRemoteClaudeConfigDir, stripSensitiveAnthropicEnv } from '../remote-claude-env.js';
import { runMcpShim } from '../mcp-shim.js';
import { runCodexBridge } from '../codex-bridge.js';
import { CapabilityMcpRouter } from '../capability-mcp-router.js';
import {
  CC_MGR_BUNDLE_VERSION,
  PROTOCOL_VERSION,
  SERVER_METHODS,
  type ApprovalRequestParams,
  type ApprovalRequestResult,
  type OAuthRefreshParams,
  type OAuthRefreshResult,
  type SubagentModelAccessParams,
  type SubagentModelAccessResult,
} from '../protocol.js';

const MANAGER_VERSION = CC_MGR_BUNDLE_VERSION;

function ensureBundledNodeOnPath(): void {
  const nodeBinDir = path.dirname(process.execPath);
  const current = process.env.PATH ?? '';
  if (current.split(path.delimiter)[0] === nodeBinDir) return;
  process.env.PATH = current ? `${nodeBinDir}${path.delimiter}${current}` : nodeBinDir;
}

interface ParsedArgs {
  command: 'daemon' | 'version' | 'help' | 'bridge' | 'codex-bridge' | 'mcp-shim';
  socket?: string;
  session?: string;
  server?: string;
  detach?: boolean;
  inner?: boolean;
  logFile?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const rest = argv.slice(2);
  if (rest.length === 0 || rest[0] === '--help' || rest[0] === '-h') {
    return { command: 'help' };
  }
  if (rest[0] === '--version' || rest[0] === '-v') {
    return { command: 'version' };
  }
  if (rest[0] === 'codex-bridge') {
    return { command: 'codex-bridge' };
  }
  if (rest[0] === 'mcp-shim') {
    let socket: string | undefined;
    let session: string | undefined;
    let server: string | undefined;
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === '--socket' || rest[i] === '-s') {
        socket = rest[i + 1];
        i++;
      } else if (rest[i] === '--session') {
        session = rest[i + 1];
        i++;
      } else if (rest[i] === '--server') {
        server = rest[i + 1];
        i++;
      }
    }
    if (!socket || !session || !server) {
      console.error('cc-mgr mcp-shim: --socket <path> --session <id> --server <name> are required');
      process.exit(2);
    }
    return { command: 'mcp-shim', socket, session, server };
  }
  if (rest[0] === 'bridge') {
    let socket: string | undefined;
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === '--socket' || rest[i] === '-s') {
        socket = rest[i + 1];
        i++;
      }
    }
    if (!socket) {
      console.error('cc-mgr bridge: --socket <path> is required');
      process.exit(2);
    }
    return { command: 'bridge', socket };
  }
  if (rest[0] === 'daemon') {
    let socket: string | undefined;
    let detach = false;
    let inner = false;
    let logFile: string | undefined;
    for (let i = 1; i < rest.length; i++) {
      if (rest[i] === '--socket' || rest[i] === '-s') {
        socket = rest[i + 1];
        i++;
      } else if (rest[i] === '--detach') {
        detach = true;
      } else if (rest[i] === '--inner') {
        inner = true;
      } else if (rest[i] === '--log-file') {
        logFile = rest[i + 1];
        i++;
      }
    }
    if (!socket) {
      console.error('cc-mgr daemon: --socket <path> is required');
      process.exit(2);
    }
    if (detach && !logFile) {
      console.error('cc-mgr daemon: --log-file <path> is required with --detach');
      process.exit(2);
    }
    return { command: 'daemon', socket, detach, inner, logFile };
  }
  console.error(`cc-mgr: unknown command "${rest[0]}"`);
  return { command: 'help' };
}

function printHelp(): void {
  console.error(
    [
      'cc-mgr — Cindy Claude Code remote daemon',
      '',
      'Commands:',
      '  cc-mgr daemon --socket <path>             Run daemon in the foreground',
      '  cc-mgr daemon --socket <path> --detach \\  Re-spawn self as detached',
      '         --log-file <path>                  background process, print PID',
      '                                            to stdout, exit. The grandchild',
      '                                            becomes the actual daemon.',
      '  cc-mgr bridge --socket <path>             Pipe stdin/stdout to/from the',
      '                                            unix socket (replaces `nc -U`',
      '                                            for hosts without OpenBSD nc).',
      '  cc-mgr codex-bridge                       Spawn $CC_MGR_CODEX_BIN app-server',
      '                                            and relay its NDJSON stdio after a',
      '                                            required spawn-header first line.',
      '  cc-mgr mcp-shim --socket <path> \\         Tunnel a stdio MCP server through',
      '         --session <id> --server <name>     the attached desktop client.',
      '  cc-mgr --version                          Print version info as JSON',
      '  cc-mgr --help                             Print this message',
      '',
      `Manager version: ${MANAGER_VERSION}`,
      `Protocol version: ${PROTOCOL_VERSION}`,
    ].join('\n'),
  );
}

function selfDetachAndExit(socketPath: string, logFile: string): void {
  const logFd = fs.openSync(logFile, 'a');
  const child = spawn(
    process.execPath,
    [process.argv[1], 'daemon', '--socket', socketPath, '--inner'],
    {
      detached: true,
      stdio: ['ignore', logFd, logFd],
    },
  );
  child.unref();
  fs.closeSync(logFd);
  if (!child.pid) {
    process.stderr.write('[cc-mgr] selfDetachAndExit: spawn returned no PID — grandchild failed to start\n');
    process.exit(1);
  }
  process.stdout.write(`${child.pid}\n`, () => {
    process.exit(0);
  });
}

function printVersion(): void {
  process.stdout.write(
    JSON.stringify({
      managerVersion: MANAGER_VERSION,
      protocolVersion: PROTOCOL_VERSION,
    }) + '\n',
  );
}

async function runDaemon(socketPath: string): Promise<void> {
  installCrashGuards();

  ensureBundledNodeOnPath();

  const stripped = stripSensitiveAnthropicEnv();
  if (stripped.length > 0) {
    console.error('[cc-mgr] stripped sensitive env keys at boot:', stripped.join(', '));
  }
  process.env.CLAUDE_CONFIG_DIR = ensureRemoteClaudeConfigDir();

  const sdkModule = await import('@anthropic-ai/claude-agent-sdk');
  const sdkQuery = sdkModule.query;

  const sdkQueryFactory = (opts: SdkQueryFactoryOptions): SdkQueryLike => {
    const { inputStream, cwd, model, env, mcpServers, permissionMode, systemPrompt, additionalDirectories, allowedTools, disallowedTools, tools, resume, extraOptions, hooks, canUseTool, getOAuthToken } = opts;
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const q = sdkQuery({
      prompt: inputStream as any,
      options: {
        cwd,
        model,
        env: buildRemoteClaudeSdkEnv(env),
        ...(mcpServers ? { mcpServers: mcpServers as any } : {}),
        ...(permissionMode ? { permissionMode: permissionMode as any } : {}),
        ...(systemPrompt !== undefined ? { systemPrompt: systemPrompt as any } : {}),
        ...(additionalDirectories ? { additionalDirectories } : {}),
        ...(allowedTools ? { allowedTools } : {}),
        ...(disallowedTools ? { disallowedTools } : {}),
        ...(tools !== undefined ? { tools: tools as any } : {}),
        ...(resume ? { resume } : {}),
        ...(canUseTool ? { canUseTool: canUseTool as any } : {}),
        ...(getOAuthToken ? { getOAuthToken: getOAuthToken as any } : {}),
        ...(extraOptions ?? {}),
        ...(process.env.CC_MGR_CLAUDE_BIN
          ? { pathToClaudeCodeExecutable: process.env.CC_MGR_CLAUDE_BIN }
          : {}),
        ...(hooks ? { hooks: hooks as any } : {}),
      } as any,
    });
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return q as unknown as SdkQueryLike;
  };

  const logger = {
    debug: (msg: string, ctx?: Record<string, unknown>) => console.error('[cc-mgr][debug]', msg, ctx ?? ''),
    info: (msg: string, ctx?: Record<string, unknown>) => console.error('[cc-mgr][info]', msg, ctx ?? ''),
    warn: (msg: string, ctx?: Record<string, unknown>) => console.error('[cc-mgr][warn]', msg, ctx ?? ''),
    error: (msg: string, ctx?: Record<string, unknown>) => console.error('[cc-mgr][error]', msg, ctx ?? ''),
  };

  const configuredCapabilityPort = Number(process.env.CC_MGR_CAPABILITY_PORT ?? '0');
  if (
    !Number.isInteger(configuredCapabilityPort)
    || configuredCapabilityPort < 0
    || configuredCapabilityPort > 65_535
  ) {
    throw new Error('CC_MGR_CAPABILITY_PORT must be an integer between 0 and 65535');
  }
  const capabilityRouter = new CapabilityMcpRouter({
    logger,
    port: configuredCapabilityPort,
    ...(process.env.CC_MGR_CAPABILITY_TOKEN
      ? { token: process.env.CC_MGR_CAPABILITY_TOKEN }
      : {}),
  });
  await capabilityRouter.start();

  const server = new ManagerServer({
    socketPath,
    managerVersion: MANAGER_VERSION,
    capabilityMcp: {
      url: capabilityRouter.url,
      token: capabilityRouter.token,
    },
    logger,
  });

  let getAttachedClientCtx: ((sessionId: string) => import('../server.js').ClientCtx | undefined) | undefined;

  const registry = new SessionRegistry({
    sdkQueryFactory,
    onApprovalRequest: async (sessionId: string, params: ApprovalRequestParams): Promise<ApprovalRequestResult> => {
      const ctx = getAttachedClientCtx?.(sessionId);
      if (!ctx) {
        throw new Error('no attached client for session ' + sessionId);
      }
      return await server.sendRequest<ApprovalRequestResult>(
        ctx,
        SERVER_METHODS.APPROVAL_REQUEST,
        params,
        { timeoutMs: 120_000 },
      );
    },
    onSubagentModelAccessRequest: async (
      sessionId: string,
      params: SubagentModelAccessParams,
    ): Promise<SubagentModelAccessResult> => {
      const ctx = getAttachedClientCtx?.(sessionId);
      if (!ctx) return { status: 'unknown' };
      return await server.sendRequest<SubagentModelAccessResult>(
        ctx,
        SERVER_METHODS.SUBAGENT_MODEL_ACCESS,
        params,
        { timeoutMs: 15_000 },
      );
    },
    onOAuthRefresh: async (sessionId: string, params: OAuthRefreshParams): Promise<OAuthRefreshResult> => {
      const ctx = getAttachedClientCtx?.(sessionId);
      if (!ctx) {
        throw new Error('no attached client for session ' + sessionId);
      }
      return await server.sendRequest<OAuthRefreshResult>(
        ctx,
        SERVER_METHODS.OAUTH_REFRESH,
        params,
        { timeoutMs: 30_000 },
      );
    },
    logger,
  });

  const handlers = wireSdkHandlers(server, registry, {
    daemonSocketPath: socketPath,
    capabilityRouter,
    logger,
  });
  getAttachedClientCtx = handlers.getAttachedClientCtx;
  server.onClientClose((ctx) => handlers.onClientDisconnected(ctx));

  await server.start();
  console.error(`[cc-mgr] daemon ready at ${socketPath} (version ${MANAGER_VERSION})`);

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    console.error(`[cc-mgr] received ${signal}, shutting down`);
    try {
      registry.shutdownAll(`daemon received ${signal}`);
    } catch (err) {
      console.error('[cc-mgr] shutdownAll threw (continuing)', (err as Error)?.message);
    }
    try {
      await server.stop();
    } finally {
      await capabilityRouter.stop().catch((error) => {
        console.error('[cc-mgr] capability router stop failed', (error as Error)?.message);
      });
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

function installCrashGuards(): void {
  process.on('uncaughtException', (err) => {
    console.error('[cc-mgr] uncaughtException — daemon staying alive', err.stack ?? err.message);
  });
  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
    console.error('[cc-mgr] unhandledRejection — daemon staying alive', msg);
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv);
  switch (args.command) {
    case 'help':
      printHelp();
      process.exit(0);
      return;
    case 'version':
      printVersion();
      process.exit(0);
      return;
    case 'bridge':
      runBridge(args.socket!);
      return;
    case 'codex-bridge': {
      const code = await runCodexBridge({
        stdin: process.stdin,
        stdout: process.stdout,
        stderr: process.stderr,
        env: process.env,
      });
      process.exit(code);
      return;
    }
    case 'mcp-shim':
      await runMcpShim({
        socket: args.socket!,
        sessionId: args.session!,
        serverName: args.server!,
      });
      return;
    case 'daemon':
      if (args.detach && !args.inner) {
        selfDetachAndExit(args.socket!, args.logFile!);
        return;
      }
      await runDaemon(args.socket!);
      return;
  }
}

function runBridge(socketPath: string): void {
  const sock = net.createConnection(socketPath);

  const flushAndExit = (code: number): void => {
    try {
      process.stdin.unpipe(sock);
    } catch {
    }
    process.stdout.write('', () => {
      process.stderr.write('', () => {
        process.exit(code);
      });
    });
  };

  sock.on('connect', () => {
    process.stdin.pipe(sock);
    sock.pipe(process.stdout);
  });
  sock.on('error', (err) => {
    process.stderr.write(`[cc-mgr bridge] socket error: ${err.message}\n`);
    flushAndExit(1);
  });
  sock.on('close', () => {
    flushAndExit(0);
  });
  process.stdin.on('end', () => {
    sock.end();
  });
  process.stdin.on('error', () => {
    try {
      sock.destroy();
    } catch {
    }
    flushAndExit(1);
  });
}

void main().catch((err) => {
  console.error('[cc-mgr] fatal:', (err as Error).message);
  process.exit(1);
});
