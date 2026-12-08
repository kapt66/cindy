import fs from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import { prepareMcprAcpWorkspace } from '../mcprAcpWorkspace.js';

describe('prepareMcprAcpWorkspace', () => {
  it('returns null for non-tunnel transports so SSH remains fail-closed', async () => {
    await expect(prepareMcprAcpWorkspace({ remoteHostId: 'ssh-builder', workingDir: '/repo' })).resolves.toBeNull();
  });

  it('rejects non-POSIX workingDir for mcpr targets', async () => {
    await expect(
      prepareMcprAcpWorkspace({ remoteHostId: 'mcpr:inst-1', workingDir: 'C:\\repo' }),
    ).rejects.toThrow('MCPR_WORKSPACE_INVALID');
  });

  it('probes the real remote workspace directory for psb: targets and routes cindy_exec to the PSB tunnel', async () => {
    const seenRequests: Array<{ remoteHostId: string; cwd?: string; script: string }> = [];
    const exec = vi.fn(async (remoteHostId, req) => {
      const script = req.args?.[1] ?? '';
      seenRequests.push({ remoteHostId, cwd: req.cwd, script });
      if (script.includes('CINDY_PWD=')) {
        return {
          stdout: 'PWD:/home/dev/workspaces/saga2\nGIT:true\n',
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }
      if (script.includes('CINDY_CWD_SENTINEL')) {
        return {
          stdout: `ok-from-psb\n${req.env?.CINDY_CWD_SENTINEL}:/home/dev/workspaces/saga2\n`,
          stderr: '',
          exitCode: 0,
          signal: null,
        };
      }
      return { stdout: '', stderr: '', exitCode: 0, signal: null };
    });

    const handle = await prepareMcprAcpWorkspace({
      remoteHostId: 'psb:session-1',
      workingDir: '/psb-remote/saga2',
      providerId: 'acp-plugin:_root__cindy-antigravity-acp:agy',
      exec,
    });
    expect(handle).not.toBeNull();
    const ws = handle!;
    try {
      // Probe must NOT pass the virtual /psb-remote/... path as cwd.
      expect(seenRequests[0]?.remoteHostId).toBe('psb:session-1');
      expect(seenRequests[0]?.cwd).toBeUndefined();
      expect(ws.remoteWorkingDir).toBe('/home/dev/workspaces/saga2');
      expect(ws.isGitRepo).toBe(true);
      expect(ws.platform).toBe('linux');
      expect(ws.shell).toBe('bash');
      expect(fs.existsSync(ws.localCwd)).toBe(true);
      if (!('type' in ws.mcpServer) || ws.mcpServer.type !== 'http') throw new Error('expected http mcpServer');
      const authHeader = ws.mcpServer.headers[0]!;
      const callResp = await fetch(ws.mcpServer.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [authHeader.name]: authHeader.value,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'Bash', arguments: { command: 'pwd' } },
        }),
      });
      expect(callResp.status).toBe(200);
      const called = (await callResp.json()) as { result: { content: Array<{ text: string }> } };
      expect(called.result.content[0]?.text).toBe('ok-from-psb');
      expect(seenRequests[1]?.cwd).toBe('/home/dev/workspaces/saga2');
    } finally {
      await ws.dispose();
    }
    expect(fs.existsSync(ws.localCwd)).toBe(false);
  });

  it('fails closed with PSB_WORKSPACE_INVALID when probing PSB remote workspace directory fails', async () => {
    const exec = vi.fn(async () => ({
      stdout: '',
      stderr: 'permission denied',
      exitCode: 1,
      signal: null,
    }));
    await expect(
      prepareMcprAcpWorkspace({
        remoteHostId: 'psb:session-1',
        workingDir: '/psb-remote/saga2',
        exec,
      }),
    ).rejects.toThrow('[PSB_WORKSPACE_INVALID]');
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
