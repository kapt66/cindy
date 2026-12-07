import fs from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { prepareMcprAcpWorkspace } from '../mcprAcpWorkspace.js';

describe('prepareMcprAcpWorkspace', () => {
  it('returns null for non-mcpr transports so SSH and PSB remain fail-closed', async () => {
    await expect(prepareMcprAcpWorkspace({ remoteHostId: 'ssh-builder', workingDir: '/repo' })).resolves.toBeNull();
    await expect(prepareMcprAcpWorkspace({ remoteHostId: 'psb:session-1', workingDir: '/psb-remote/repo' })).resolves.toBeNull();
  });

  it('rejects non-POSIX workingDir for mcpr targets', async () => {
    await expect(
      prepareMcprAcpWorkspace({ remoteHostId: 'mcpr:inst-1', workingDir: 'C:\\repo' }),
    ).rejects.toThrow('MCPR_WORKSPACE_INVALID');
  });

  it('serves authenticated loopback /mcp/cindy_exec and cleans up temp dir on dispose', async () => {
    const exec = vi.fn(async (_hostId, req) => {
      const script = req.args?.[1] ?? '';
      if (script.includes('git rev-parse')) {
        return { stdout: 'true\n', stderr: '', exitCode: 0, signal: null };
      }
      if (script.includes('CINDY_CWD_SENTINEL')) {
        return {
          stdout: `ok-from-mcpr\n${req.env?.CINDY_CWD_SENTINEL}:/workspace\n`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });

    const handle = await prepareMcprAcpWorkspace({
      remoteHostId: 'mcpr:inst-1',
      workingDir: '/workspace',
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      exec,
    });
    expect(handle).not.toBeNull();
    const ws = handle!;
    try {
      expect(ws.remoteWorkingDir).toBe('/workspace');
      expect(ws.isGitRepo).toBe(true);
      expect(ws.platform).toBe('linux');
      expect(ws.shell).toBe('bash');
      expect(fs.existsSync(ws.localCwd)).toBe(true);
      expect(ws.mcpServer.name).toBe('cindy_exec');
      if (!('type' in ws.mcpServer) || ws.mcpServer.type !== 'http') throw new Error('expected http mcpServer');
      const httpMcp = ws.mcpServer;

      // Missing auth header must be rejected with 401.
      const unauth = await fetch(httpMcp.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(unauth.status).toBe(401);

      const authHeader = httpMcp.headers[0]!;
      const listResp = await fetch(httpMcp.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [authHeader.name]: authHeader.value,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(listResp.status).toBe(200);
      const listed = (await listResp.json()) as { result: { tools: Array<{ name: string }> } };
      expect(listed.result.tools.map((t) => t.name)).toContain('Bash');

      const callResp = await fetch(httpMcp.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [authHeader.name]: authHeader.value,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'Bash', arguments: { command: 'echo hi' } },
        }),
      });
      expect(callResp.status).toBe(200);
      const called = (await callResp.json()) as { result: { content: Array<{ text: string }> } };
      expect(called.result.content[0]?.text).toBe('ok-from-mcpr');
    } finally {
      await ws.dispose();
    }
    expect(fs.existsSync(ws.localCwd)).toBe(false);
  });
});
