import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { LocalServerSupervisor } from '../localServerSupervisor';
import { GhostMcprSlot, type McprLocalServerService } from '../mcprSlot';
import { createPsbLocalServerSource } from '../psbLocalServerSource';
import { createPsbApi } from '../../remote-workspace/psbClient';
import { createPsbRemoteProjectClient } from '../../remote-workspace/projectClient';
import type { AuthState } from '../../authManager';
import type { InstalledGhost } from '../../../shared/ghost';

const projectId = 'project-1';
const taskId = 'build-1';
const commitSha = 'a'.repeat(40);
const executable = process.platform === 'win32' ? 'server.cmd' : 'server';
const program = Buffer.from(process.platform === 'win32'
  ? '@echo off\r\necho controlled-runtime-ready\r\n:wait\r\nping -n 2 127.0.0.1 >nul\r\ngoto wait\r\n'
  : '#!/bin/sh\necho controlled-runtime-ready\nwhile :; do sleep 1; done\n');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixture(root: string) {
  const task = {
    id: taskId, projectInstanceId: projectId, status: 'completed',
    resolvedCommitSha: commitSha, finishedAt: Date.now(), sourceRef: 'develop',
    artifacts: [{ path: executable, size: program.length, sha256: digest(program), expiresAt: Date.now() + 60_000 }],
  };
  const contract = {
    apiVersion: 1, build: { command: 'fixture' }, run: { executable },
    config: { inputs: [{ id: 'test', type: 'text', label: 'Fixture input', default: 'controlled' }] },
  };
  const projects = {
    getProjectBuild: vi.fn(async () => task),
    getProjectRuntimeContract: vi.fn(async () => ({ runtimeContract: contract })),
    streamProjectBuildArtifact: vi.fn(async (_project: string, _task: string, _file: string, _signal: AbortSignal) =>
      new Response(new Uint8Array(program), { headers: { 'content-type': 'application/octet-stream' } })),
  };
  let authorized = true;
  const assertCurrent = () => { if (!authorized) throw new Error('远程项目授权已失效'); };
  const source = createPsbLocalServerSource(projects, assertCurrent);
  const supervisor = new LocalServerSupervisor({ ...source, userDataPath: root, assertCurrent, indexedArtifacts: true });
  return { projects, task, contract, source, supervisor, revoke: () => { authorized = false; } };
}

async function serveProject(root: string, serveArtifact: (file: string, response: ServerResponse) => Promise<void>) {
  const { task, contract } = fixture(root);
  const base = `/api/cindy/remote/projects/${projectId}`;
  const build = `${base}/builds/${taskId}`;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (request.headers.authorization !== 'Bearer fixture-token') {
      response.writeHead(401).end();
    } else if (url.pathname === `${build}/artifact`) {
      void serveArtifact(url.searchParams.get('file') ?? '', response).catch(() => response.destroy());
    } else {
      const data = url.pathname === build ? { task } : url.pathname === `${base}/runtime-contract` ? { runtimeContract: contract } : null;
      response.writeHead(data ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify({ data }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = createPsbApi({
    fetch: (url, init) => fetch(origin + new URL(url).pathname + new URL(url).search, init),
    getAuthState: () => ({
      isAuthenticated: true, dataOwnerId: 'fixture', ownerGeneration: 1,
      user: { id: 'member', orgSlug: 'xd', membershipKind: 'org' },
    } as AuthState),
    tokens: { getToken: async () => 'fixture-token', invalidate: vi.fn() },
    logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  });
  const json = vi.fn(api.remoteProjectRequest);
  const projects = createPsbRemoteProjectClient(json, (route, signal) => api.streamRemoteProjectArtifact(route, signal, () => true));
  const supervisor = new LocalServerSupervisor({
    ...createPsbLocalServerSource(projects, () => {}), userDataPath: root, indexedArtifacts: true,
  });
  return {
    task, supervisor, json,
    async close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe('PSB local server source', () => {
  it('lets only the approved project plugin select the PSB local supervisor', async () => {
    let ghost = {
      enabled: true,
      approval: { state: 'approved', revision: 'approval-1' },
      manifest: { id: 'unrelated', mcpr: { routes: ['server-runtime.build.start'] } },
    } as InstalledGhost;
    const status = vi.fn(async () => ({ status: 'stopped' }));
    const runPsbLocalServer = vi.fn(async (isApproved: () => boolean,
      invoke: (service: McprLocalServerService) => Promise<unknown>) => {
      expect(isApproved()).toBe(true);
      return invoke({ status } as unknown as McprLocalServerService);
    });
    const slot = new GhostMcprSlot({ getGhost: () => ghost, getService: vi.fn(), runPsbLocalServer });
    const request = { operation: 'local', input: { backend: 'psb', action: 'status', instanceId: projectId } };
    await expect(slot.handleRequest('physical-plugin-id', request)).resolves.toMatchObject({
      result: { ok: false, code: 'FORBIDDEN' },
    });
    expect(runPsbLocalServer).not.toHaveBeenCalled();
    ghost = { ...ghost, manifest: { ...ghost.manifest, id: 'mcpr-project-manager' } };
    await expect(slot.handleRequest('physical-plugin-id', request)).resolves.toMatchObject({
      result: { ok: true, output: { status: 'stopped' } },
    });
    expect(status).toHaveBeenCalledExactlyOnceWith(projectId, undefined);
  });

  it('downloads over 64 MiB over HTTP, starts the real process, reads logs, and stops it', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-psb-local-'));
    const size = 64 * 1024 * 1024 + 1;
    const chunk = Buffer.alloc(8192, 42);
    const lastByte = chunk.subarray(0, 1);
    const hash = createHash('sha256');
    for (let offset = 0; offset < size - 1; offset += chunk.length) hash.update(chunk);
    const sha256 = hash.update(lastByte).digest('hex');
    const artifactPath = 'data/fixture.bin';
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const http = await serveProject(root, async (file, response) => {
      if (file === executable) {
        response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': program.length }).end(program);
        return;
      }
      expect(file).toBe(artifactPath);
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size, 'x-content-sha256': sha256 });
      for (let offset = 0; offset < size - 1; offset += chunk.length) {
        await new Promise<void>((resolve, reject) => response.write(chunk, error => error ? reject(error) : resolve()));
        if (offset === 128 * 1024) {
          paused.resolve();
          await resume.promise;
        }
      }
      response.end(lastByte);
    });
    const { supervisor } = http;
    http.task.artifacts.push({ path: artifactPath, size, sha256, expiresAt: Date.now() + 60_000 });
    try {
      await expect(supervisor.describe(projectId)).resolves.toMatchObject({ prepared: false });
      const started = performance.now();
      const preparation = expect(supervisor.prepare(projectId, taskId)).resolves.toMatchObject({ taskId, status: 'stopped' });
      await paused.promise;
      await expect.poll(async () => {
        const runtimes = path.join(root, 'local-server-runtimes');
        const [directory] = await fs.readdir(runtimes);
        return (await fs.stat(path.join(runtimes, directory!, artifactPath))).size;
      }).toBeGreaterThan(0);
      await expect(supervisor.start(projectId, taskId)).rejects.toThrow(/not prepared/);
      resume.resolve();
      await preparation;
      const downloadMs = Math.round(performance.now() - started);
      await expect(supervisor.describe(projectId)).resolves.toMatchObject({ taskId, build: { taskId, commitSha } });
      await expect(supervisor.startAll(projectId, taskId)).resolves.toMatchObject({ programs: [{ status: 'running' }] });
      await expect.poll(() => supervisor.logs(projectId, 'default')).toMatchObject({
        status: 'running', logs: expect.arrayContaining(['controlled-runtime-ready']),
      });
      await supervisor.stop(projectId);
      await expect.poll(() => supervisor.status(projectId, 'default')).toMatchObject({ status: 'stopped' });
      expect(http.json.mock.calls.every(([request]) => !request.artifact)).toBe(true);
      console.info(`Controlled loopback HTTP fixture: ${size + program.length} bytes (large file ${size}), prepare ${downloadMs} ms, download/start/log/stop ${Math.round(performance.now() - started)} ms`);
    } finally {
      resume.resolve();
      await supervisor.stopAll();
      await http.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  }, 15_000);

  it('rejects substituted bytes even when the response repeats the expected headers', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-psb-local-'));
    const http = await serveProject(root, async (_file, response) => {
      response.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': program.length, 'x-content-sha256': digest(program),
      }).end(Buffer.alloc(program.length, 42));
    });
    const { supervisor } = http;
    try {
      await expect(supervisor.prepare(projectId, taskId)).rejects.toThrow(/digest or size mismatch/);
      await expect(fs.readdir(path.join(root, 'local-server-runtimes'))).resolves.toEqual([]);
      await expect(supervisor.start(projectId, taskId)).rejects.toThrow(/not prepared/);
    } finally {
      await http.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('reports an interrupted HTTP body as retryable and downloads the same build again', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-psb-interrupted-'));
    let truncate = true;
    const http = await serveProject(root, async (_file, response) => {
      response.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': program.length, 'x-content-sha256': digest(program),
      });
      if (truncate) {
        await new Promise<void>(resolve => response.write(program.subarray(0, 1), () => resolve()));
        response.destroy();
      } else {
        response.end(program);
      }
    });
    try {
      await expect(http.supervisor.prepare(projectId, taskId)).rejects.toThrow('产物下载中断，可重试');
      await expect(http.supervisor.status(projectId, 'default')).resolves.toMatchObject({
        phase: 'failed', error: '产物下载中断，可重试',
      });
      await expect(fs.readdir(path.join(root, 'local-server-runtimes'))).resolves.toEqual([]);
      truncate = false;
      await expect(http.supervisor.prepare(projectId, taskId)).resolves.toMatchObject({ phase: 'ready', status: 'stopped' });
    } finally {
      await http.supervisor.stopAll();
      await http.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('closes an in-flight HTTP body and removes partially downloaded files when stopped', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-psb-cancel-'));
    const opened = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const http = await serveProject(root, async (_file, response) => {
      response.once('close', () => disconnected.resolve());
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': program.length });
      response.write(program.subarray(0, 1), () => opened.resolve());
    });
    try {
      const preparing = expect(http.supervisor.prepare(projectId, taskId)).rejects.toThrow(/abort|cancel/i);
      await opened.promise;
      await expect(http.supervisor.stop(projectId, 'default')).resolves.toMatchObject({ status: 'stopped', phase: 'cancelled' });
      await Promise.all([preparing, disconnected.promise]);
      await expect(fs.readdir(path.join(root, 'local-server-runtimes'))).resolves.toEqual([]);
      await expect(http.supervisor.describe(projectId)).resolves.toMatchObject({ prepared: false });
    } finally {
      await http.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects another project, expired entries, unsafe paths, and revoked replies', async () => {
    const { task, projects, source, revoke } = fixture(os.tmpdir());
    task.projectInstanceId = 'another-project';
    await expect(source.getArtifact(projectId, taskId)).rejects.toThrow(/不匹配/);
    task.projectInstanceId = projectId;
    const [file] = task.artifacts;
    task.artifacts = [{ ...file, expiresAt: 1 }];
    await expect(source.getArtifact(projectId, taskId)).rejects.toThrow(/过期/);
    task.artifacts = [{ ...file, path: 'bin/NUL.exe' }];
    await expect(source.getArtifact(projectId, taskId)).rejects.toThrow(/无效/);
    projects.getProjectBuild.mockImplementationOnce(async () => { revoke(); return task; });
    await expect(source.getBuildMetadata(projectId, taskId)).rejects.toThrow(/授权已失效/);
    expect(projects.streamProjectBuildArtifact).not.toHaveBeenCalled();
  });
});
