/**
 * 本机 ACP 插件引擎（如 Antigravity）连接 MCPRouter（`mcpr:`）与 PSB（`psb:`）远端工作区的
 * 回环 `cindy_exec` MCP 桥。
 *
 * MCPRouter 容器与 PSB 远端客户端机器内没有安装 Cindy 插件运行时与 Antigravity CLI；当用户在本机运行
 * Antigravity 且把任务 / Worker 目标指向 `mcpr:<instanceId>` 或 `psb:<sessionId>` 时：
 *  1. 插件引擎以 `remoteWorkspace: true` 启动（关闭其自带的本机文件与命令工具）；
 *  2. 本模块在 `127.0.0.1` 临时端口上起一个仅认随机 Bearer token 的无状态 HTTP MCP 服务
 *     `/mcp/cindy_exec`，底层交给 `McprRemoteExecutor`（经统一隧道 `remoteTunnelExec` 落到远端工作区）；
 *  3. 对于 `psb:`（`ownsCwd = true`），Cindy 持有的 `/psb-remote/<目录>` 只是虚拟路径，本模块先经
 *     `probeRemoteTunnelWorkspace`（不带 `cwd`）探测远端真实工作目录与 Git 状态；
 *  4. 同时创建一个临时空目录作为 ACP `session/new` 的本机 `cwd`（Windows 本机没有远端 Linux 路径），
 *     并在会话首条提示前注入远端工作区说明，让引擎所有文件与命令均通过 `cindy_exec` 执行。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import type { AcpRemoteWorkspaceHandle } from '@cindy/maker-core';
import { isAntigravityProviderId } from '@cindy/maker-shared/branding';
import { CINDY_EXEC_MCP_SERVER, handleExecMcpRequest } from '../remote-agent/executor/ccMcp.js';
import {
  McprRemoteExecutor,
  probeMcprGitRepo,
  probeRemoteTunnelWorkspace,
  type McprExecRunner,
} from '../remote-agent/executor/mcprExecutor.js';
import { ExecutorWorkspace } from '../remote-agent/executor/workspace.js';
import {
  isTunnelRemoteSessionTransport,
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
} from './remote-session-routing.js';

const MAX_MCP_BODY_BYTES = 16 * 1024 * 1024;

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_MCP_BODY_BYTES) {
        reject(new Error('MCP request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function timingSafeBearerMatch(header: string | undefined, expectedToken: string): boolean {
  if (!header) return false;
  const expected = `Bearer ${expectedToken}`;
  const a = Buffer.from(header, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface PrepareMcprAcpWorkspaceOptions {
  remoteHostId: string;
  workingDir: string;
  providerId?: string | null;
  sessionId?: string;
  /** 测试注入点：替换底层 `mcprExec`。 */
  exec?: McprExecRunner;
}

/**
 * 为 `mcpr:` 与 `psb:` 隧道远端会话准备本机 ACP 插件引擎的 `cindy_exec` 回环 MCP 桥。
 * 非隧道 transport（本地 / SSH）一律返回 `null`，保持 SSH 的 fail-closed 行为。
 */
export async function prepareMcprAcpWorkspace(
  opts: PrepareMcprAcpWorkspaceOptions,
): Promise<AcpRemoteWorkspaceHandle | null> {
  if (!isTunnelRemoteSessionTransport(opts.remoteHostId)) {
    return null;
  }
  const hostOwnsCwd = remoteSessionHostOwnsCwd(opts.remoteHostId);
  let remoteWorkingDir: string;
  let probedGitRepo: boolean | undefined;
  if (hostOwnsCwd) {
    const probed = await probeRemoteTunnelWorkspace(opts.remoteHostId, {
      workingDir: opts.workingDir,
      ...(opts.exec ? { exec: opts.exec } : {}),
    });
    remoteWorkingDir = probed.workingDir;
    probedGitRepo = probed.isGitRepo;
  } else {
    remoteWorkingDir = opts.workingDir.trim();
    if (!remoteWorkingDir.startsWith('/')) {
      throw new Error(
        `${remoteTransportErrorCode(opts.remoteHostId, 'WORKSPACE_INVALID')} remote workingDir must be an absolute POSIX path: ${opts.workingDir}`,
      );
    }
  }

  const workspace = new ExecutorWorkspace({
    workingDir: remoteWorkingDir,
    remotePosix: true,
  });
  const executor = new McprRemoteExecutor({
    remoteHostId: opts.remoteHostId,
    workspace,
    compactToolCatalog: isAntigravityProviderId(opts.providerId),
    ...(opts.exec ? { exec: opts.exec } : {}),
  });

  const token = crypto.randomBytes(32).toString('hex');
  const localCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-mcpr-acp-'));
  const mcpPath = `/mcp/${CINDY_EXEC_MCP_SERVER}`;
  const inFlight = new Set<AbortController>();

  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? '').split('?')[0];
    if (pathname !== mcpPath) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }
    if (!timingSafeBearerMatch(req.headers.authorization, token)) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const controller = new AbortController();
    inFlight.add(controller);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    void (async () => {
      try {
        const body = req.method === 'POST' ? await readRequestBody(req) : undefined;
        const reply = await handleExecMcpRequest(executor, req.method ?? 'POST', body, controller.signal);
        const headers: Record<string, string> = {};
        for (const [k, v] of reply.headers) headers[k] = v;
        res.writeHead(reply.status, headers);
        res.end(reply.body);
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
          }));
        }
      } finally {
        inFlight.delete(controller);
      }
    })();
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    await Promise.allSettled([
      executor.close(),
      fs.rm(localCwd, { recursive: true, force: true }),
    ]);
    throw error;
  }

  const address = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${address.port}${mcpPath}`;
  const isGitRepo = probedGitRepo ?? await probeMcprGitRepo(opts.remoteHostId, remoteWorkingDir, opts.exec);

  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    for (const ctrl of inFlight) ctrl.abort();
    inFlight.clear();
    await Promise.allSettled([
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
      executor.close(),
      fs.rm(localCwd, { recursive: true, force: true }),
    ]);
  };

  return {
    localCwd,
    remoteWorkingDir,
    platform: 'linux',
    shell: 'bash',
    isGitRepo,
    mcpServer: {
      type: 'http',
      name: CINDY_EXEC_MCP_SERVER,
      url,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    },
    dispose,
  };
}
