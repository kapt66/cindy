import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { AuthState } from '../../authManager.js';
import { createPsbRemoteProjectClient } from '../projectClient.js';
import { createPsbApi } from '../psbClient.js';

const root = '/api/cindy/remote/projects';
const id = 'project-1';
const task = 'build-1';
const target = root + '/' + id;
const build = target + '/builds/' + task;
const project = { id, name: 'Project', state: 'ready' };

function fixture() {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const api = createPsbApi({
    fetch,
    getAuthState: () => ({
      isAuthenticated: true, dataOwnerId: 'account', ownerGeneration: 1,
      user: { id: 'member', orgSlug: 'xd', membershipKind: 'org' },
    } as AuthState),
    tokens: { getToken: async () => 'test-bearer', invalidate: vi.fn() },
    logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  });
  return { fetch, api, client: createPsbRemoteProjectClient(api.remoteProjectRequest) };
}

it('calls the personal project routes with the exact method, query and body', async () => {
  const { client, fetch } = fixture();
  const git = { action: 'diff', submodulePath: 'modules/my repo', path: 'readme.md' };
  const create = { templateProjectId: 1, name: 'Project' };
  const buildRequest = { sourceRef: 'develop' };
  const server = { action: 'restart' };
  const session = { agentKind: 'codex', clientRequestId: 'request-1' };
  const requests: Array<[() => Promise<unknown>, string, string, unknown?]> = [
    [client.listRemoteProjectTemplates, 'GET', root + '/templates'],
    [client.listProjects, 'GET', root],
    [() => client.getProject(id), 'GET', target],
    [() => client.createProject(create), 'POST', root, create],
    [() => client.deleteProject(id, true), 'DELETE', target, { confirmDirty: true }],
    [() => client.projectVcs(id, git), 'GET', target + '/vcs?submodulePath=modules%2Fmy%20repo'],
    [() => client.projectVcsCheck(id, { refresh: true }), 'POST', target + '/vcs/check', { refresh: true }],
    [() => client.projectVcsRepository(id, git), 'POST', target + '/vcs/repository', git],
    [() => client.projectVcsRevert(id, { confirm: true }), 'POST', target + '/vcs/revert', { confirm: true }],
    [() => client.getProjectRuntimeContract(id), 'GET', target + '/runtime-contract'],
    [() => client.startProjectBuild(id, buildRequest), 'POST', target + '/builds', buildRequest],
    [() => client.getProjectBuild(id, task), 'GET', build],
    [() => client.cancelProjectBuild(id, task), 'POST', build + '/cancel'],
    [() => client.listProjectBuildEvents(id, task, 2), 'GET', build + '/events?afterSeq=2'],
    [() => client.downloadProjectBuildArtifact(id, task, 'dist/app.exe'), 'GET', build + '/artifact?file=dist%2Fapp.exe'],
    [() => client.projectServer(id), 'GET', target + '/server'],
    [() => client.projectServerAction(id, server), 'POST', target + '/server', server],
    [() => client.listProjectAgentSessions(id), 'GET', target + '/agent-sessions'],
    [() => client.createProjectAgentSession(id, session), 'POST', target + '/agent-sessions', session],
  ];
  for (const [run, method, path, body] of requests) {
    fetch.mockResolvedValueOnce(Response.json({ data: { project, task: { id: task } } }));
    await run();
    const [url, options] = fetch.mock.lastCall!;
    expect(new URL(url).pathname + new URL(url).search).toBe(path);
    expect(options).toMatchObject({ method, redirect: 'error', headers: { authorization: 'Bearer test-bearer' } });
    expect(options.body).toBe(body === undefined ? undefined : JSON.stringify(body));
  }
});

it('downloads the binary octet stream and validates its hash while retaining the JSON envelope fallback', async () => {
  const { client, fetch } = fixture();
  const bytes = Uint8Array.of(0, 255, 1, 128);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const response = (digest: string) => new Response(bytes, { headers: {
    'content-type': 'application/octet-stream', 'content-length': '4', 'x-content-sha256': digest,
  } });
  fetch.mockResolvedValueOnce(response(sha256)).mockResolvedValueOnce(response('0'.repeat(64)))
    .mockResolvedValueOnce(Response.json({ data: { contentBase64: 'AP8BgA==' } }));
  await expect(client.downloadProjectBuildArtifact(id, task, 'bin/app.exe')).resolves.toEqual({
    contentBase64: 'AP8BgA==', contentType: 'application/octet-stream', size: 4, sha256,
  });
  await expect(client.downloadProjectBuildArtifact(id, task, 'bin/app.exe')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  await expect(client.downloadProjectBuildArtifact(id, task, 'bin/app.exe')).resolves.toEqual({ contentBase64: 'AP8BgA==' });
});

it('rejects unsafe identifiers and file paths before making requests', async () => {
  const { client, fetch } = fixture();
  for (const value of ['..', 'id..x', 'a/b', 'a\\b', 'a b', 'a\n']) {
    await expect(client.getProject(value)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(client.getProjectBuild(id, value)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  }
  for (const path of ['', ' ', '..', '../file', '/file', 'C:\\file', 'a\\..\\file', 'a\0b']) {
    await expect(client.downloadProjectBuildArtifact(id, task, path)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('retains the PSB business code and bounded dirty-repository details from the HTTP error', async () => {
  const { client, fetch } = fixture();
  fetch.mockResolvedValueOnce(Response.json({ error: {
    code: 'CONFLICT', message: 'dirty', details: {
      code: 'PROJECT_HAS_UNCOMMITTED_CHANGES', dirtyRepoCount: 2, uncommittedFileCount: 3, unpushedCommitCount: 1,
      unverifiedRepos: [null, 'modules/unknown', '/srv/private/token'],
      repos: [
        { submodulePath: null, uncommittedFileCount: 2, path: '/srv/private' },
        { submodulePath: 'modules/api', unpushedCommitCount: 1, token: 'secret' },
      ],
    },
  } }, { status: 409 }));
  await expect(client.deleteProject(id)).rejects.toMatchObject({
    detailsCode: 'PROJECT_HAS_UNCOMMITTED_CHANGES',
    details: {
      dirtyRepoCount: 2, uncommittedFileCount: 3, unpushedCommitCount: 1,
      repos: [
        { submodulePath: null, uncommittedFileCount: 2 },
        { submodulePath: 'modules/api', unpushedCommitCount: 1 },
      ],
      unverifiedRepos: [null, 'modules/unknown'],
    },
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([{ workspaceId: 'proj:project-1' }, { workspaceId: 'compat', remoteProjectId: 'project-1' }])(
  'reads personal session metadata without looking up a shared workspace', async metadata => {
    const { api, fetch } = fixture();
    fetch.mockResolvedValueOnce(Response.json({ data: { session: { id: 'session-1', ...metadata } } }));
    await expect(api.getSessionTarget('session-1')).resolves.toMatchObject({ session: metadata, workspace: null });
    expect(fetch).toHaveBeenCalledOnce();
  },
);
