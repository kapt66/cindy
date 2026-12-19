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
  AUTO_REVIEW_FOREGROUND_DEFAULT_TIMEOUT_MS,
  McprRemoteExecutor,
  probeMcprGitRepo,
  probeRemoteTunnelWorkspace,
  type McprExecRunner,
} from '../remote-agent/executor/mcprExecutor.js';
import { findMekaAutoReviewWorkspaceBinding } from '../meka-psb/mekaAutoReviewWorkspaceBinding.js';
import { ExecutorWorkspace } from '../remote-agent/executor/workspace.js';
import {
  isTunnelRemoteSessionTransport,
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
} from './remote-session-routing.js';
import { remoteTunnelExec } from './remote-tunnel-dispatch.js';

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
  exec?: McprExecRunner;
}

export async function prepareMcprAcpWorkspace(
  opts: PrepareMcprAcpWorkspaceOptions,
): Promise<AcpRemoteWorkspaceHandle | null> {
  if (!isTunnelRemoteSessionTransport(opts.remoteHostId)) {
    return null;
  }
  const exec = opts.exec ?? remoteTunnelExec;
  const hostOwnsCwd = remoteSessionHostOwnsCwd(opts.remoteHostId);
  let remoteWorkingDir: string;
  let probedGitRepo: boolean | undefined;
  if (hostOwnsCwd) {
    const probed = await probeRemoteTunnelWorkspace(opts.remoteHostId, {
      workingDir: opts.workingDir,
      exec,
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
    ...(opts.sessionId && findMekaAutoReviewWorkspaceBinding(opts.sessionId)
      ? { foregroundDefaultTimeoutMs: AUTO_REVIEW_FOREGROUND_DEFAULT_TIMEOUT_MS }
      : {}),
    exec,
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
  const isGitRepo = probedGitRepo ?? await probeMcprGitRepo(opts.remoteHostId, remoteWorkingDir, exec);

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
