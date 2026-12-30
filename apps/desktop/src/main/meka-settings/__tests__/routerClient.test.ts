import { describe, expect, it, vi } from 'vitest';

import { createMekaRouterClient, MekaRouterRequestError } from '../routerClient';

describe('MekaRouterClient', () => {
  it('normalizes credential-free HTTPS URLs and migrates HTTP to production', () => {
    const client = createMekaRouterClient();
    expect(client.normalizeBaseUrl('https://router.example/base///?ignored=1')).toBe(
      'https://router.example/base',
    );
    expect(client.normalizeBaseUrl('http://retired-router.example/base')).toBe(
      'https://mcpr.meka.pawdy.fun',
    );
    expect(client.normalizeBaseUrl('https://192.0.2.10:1020/')).toBe('https://mcpr.meka.pawdy.fun');
    expect(() => client.normalizeBaseUrl('file:///tmp/router')).toThrow('must use HTTPS');
    expect(() => client.normalizeBaseUrl('https://user:pass@router.example')).toThrow(
      'must not contain credentials',
    );
  });

  it('preserves MCP endpoint query authorization while removing fragments', () => {
    const client = createMekaRouterClient();
    expect(
      client.normalizeMcpEndpointUrl(
        'https://design.example/api/mcp?key=mcp_secret&scope=design#ignored',
      ),
    ).toBe('https://design.example/api/mcp?key=mcp_secret&scope=design');
    expect(() => client.normalizeMcpEndpointUrl('file:///tmp/mcp')).toThrow('HTTP or HTTPS');
    expect(() =>
      client.normalizeMcpEndpointUrl('https://user:pass@design.example/api/mcp'),
    ).toThrow('must not contain URL credentials');
  });

  it('registers an account and returns the authenticated session', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json(
        { username: 'meka-user' },
        { status: 201, headers: { 'set-cookie': 'session=registered-session; Path=/; HttpOnly' } },
      ),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.register('https://router.example', 'meka-user', 'secret-password'),
    ).resolves.toBe('registered-session');
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/auth/register',
      expect.objectContaining({
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'meka-user', password: 'secret-password' }),
      }),
    );
  });

  it('calls the Plugin capability gateway with only the Host session cookie', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        ok: true,
        contractVersion: 1,
        route: 'other-configs.get',
        output: { ownerUsername: 'alice', name: 'demo', content: 'value', key: 'value' },
        requestId: 'router-request',
      }),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });
    const request = {
      contractVersion: 1 as const,
      route: 'other-configs.get',
      scope: 'account' as const,
      input: { ownerUsername: 'alice', name: 'demo' },
      callId: 'host-request',
    };

    await expect(
      client.callPluginCapability('https://router.example', 'session-token', request),
    ).resolves.toMatchObject({ ok: true, route: 'other-configs.get' });

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/plugin-capabilities/call',
      expect.objectContaining({
        method: 'POST',
        headers: {
          cookie: 'session=session-token',
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          contractVersion: 1,
          route: 'other-configs.get',
          scope: 'account',
          input: { ownerUsername: 'alice', name: 'demo' },
          requestId: 'host-request',
        }),
      }),
    );
  });

  it.each([
    ['git.submit', undefined, 120_000], ['git.fetch', undefined, 120_000], ['git.pull', undefined, 120_000],
    ['git.push', undefined, 120_000], ['git.compare', undefined, 120_000], ['git.exec.read', 1_000, 90_000],
    ['git.exec.write', 60_000, 90_000], ['other-configs.get', undefined, 15_000],
  ])('gives %s its full request budget with process timeout %s', async (route, timeoutMs, expected) => {
    vi.useFakeTimers();
    try {
      let requestSignal: AbortSignal | null | undefined;
      const client = createMekaRouterClient({ fetchImpl: async (_url, init) => {
        requestSignal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
          requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true });
        });
      } });
      const request = client.callPluginCapability('https://router.example', 'session-token', { contractVersion: 1,
        route, input: { instanceId: 'instance-1', timeoutMs } });
      const rejected = expect(request).rejects.toMatchObject({ name: 'AbortError' });
      expect(requestSignal).toBeDefined();
      await vi.advanceTimersByTimeAsync(expected - 1);
      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves the capability HTTP error contract and carries redacted diagnostics', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ error: {
      code: 'GIT_PROVIDER_FAILED', message: 'Git server disconnected',
      details: { exitCode: 128, stderrTail: 'Authorization: Bearer fixture-secret', remoteNotices: ['Remote closed the connection'] },
    } }, { status: 502 }));
    const client = createMekaRouterClient({ fetchImpl });
    const error = await client.callPluginCapability('https://router.example', 'session-token', {
      contractVersion: 1, route: 'git.exec.write', scope: 'selected-instance', input: { instanceId: 'instance-1' },
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(MekaRouterRequestError);
    expect(error).toMatchObject({ status: 502, errorText: 'Git server disconnected', details: {
      code: 'GIT_PROVIDER_FAILED', layer: 'mcpr_gateway', recoveryStrategy: 'readonly_reconcile',
      cause: { httpStatus: 502, exitCode: 128, stderrTail: 'Authorization: [redacted]', remoteNotices: ['Remote closed the connection'] },
    } });
    expect(JSON.stringify(error)).not.toContain('fixture-secret');
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('downloads a build artifact through the session-authenticated project proxy', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response('archive-bytes', {
          status: 200,
          headers: { 'content-type': 'application/gzip', 'content-length': '13' },
        }),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.downloadBuildArtifact(
        'https://router.example',
        'session-token',
        'instance-1',
        'task-1',
      ),
    ).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/project-agent-instances/instance-1/build-tasks/task-1/artifact',
      expect.objectContaining({
        headers: {
          cookie: 'session=session-token',
          accept: 'application/gzip, application/octet-stream',
        },
      }),
    );
  });

  it('keeps paging tools/list until the Router cursor is exhausted', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const responses = [
      new Response('{}', { status: 200, headers: { 'mcp-session-id': 'mcp-session' } }),
      new Response('', { status: 202 }),
      Response.json({ result: { tools: [{ name: 'one' }], nextCursor: 'next' } }),
      Response.json({ result: { tools: [{ name: 'two' }] } }),
    ];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
      });
      return responses.shift()!;
    }) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(client.listTools('https://router.example', 'client-key')).resolves.toEqual([
      { name: 'one' },
      { name: 'two' },
    ]);
    expect(calls.slice(2).map((call) => call.body.params)).toEqual([{}, { cursor: 'next' }]);
  });

  it('initializes an MCP session before calling a Router tool', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const responses = [
      new Response('{}', { status: 200, headers: { 'mcp-session-id': 'mcp-session' } }),
      new Response('', { status: 202 }),
      Response.json({
        result: { content: [{ type: 'text', text: 'done' }], isError: false },
      }),
    ];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {});
      return responses.shift()!;
    }) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.callTool('https://router.example', 'client-key', 'build_project', {
        target: 'editor',
      }),
    ).resolves.toEqual({
      content: [{ type: 'text', text: 'done' }],
    });
    expect(calls.map((call) => call.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
    expect(calls[2]?.params).toEqual({
      name: 'build_project',
      arguments: { target: 'editor' },
    });
  });

  it('registers discovered endpoints with client metadata', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ ok: true, count: 1, tools: ['read'] }),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await client.discover(
      'https://router.example',
      'session-token',
      'https://design.example/api/mcp',
      {
        clientName: 'MekaDesign',
        clientDescription: 'MekaDesign 设计平台 MCP 工具',
      },
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/routes/discover',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          endpoint: 'https://design.example/api/mcp',
          protocol: 'http',
          clientName: 'MekaDesign',
          clientDescription: 'MekaDesign 设计平台 MCP 工具',
        }),
      }),
    );
  });

  it('uploads a .cindy package with only the MCPRouter session cookie', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    let uploadedBody: BodyInit | null | undefined;
    const managed = {
      id: 'plugin-1',
      ghostId: 'demo-plugin',
      visibility: 'private',
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'a'.repeat(64),
        sizeBytes: 4,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      uploadedBody = init?.body;
      return Response.json(managed);
    }) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.uploadMekaPlugin('https://router.example', 'session-token', bytes, null),
    ).resolves.toEqual(managed);

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/meka-plugins/upload',
      expect.objectContaining({
        method: 'POST',
        headers: {
          cookie: 'session=session-token',
          accept: 'application/json',
          'content-type': 'application/vnd.cindy.plugin',
        },
        body: expect.any(ArrayBuffer),
      }),
    );
    expect([...new Uint8Array(uploadedBody as ArrayBuffer)]).toEqual([...bytes]);
  });

  it('classifies an ownership conflict so IPC can preserve the Router reason', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: 'Another user already owns this plugin id' }, { status: 409 }),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.uploadMekaPlugin('https://router.example', 'session-token', new Uint8Array([1]), null),
    ).rejects.toMatchObject({
      code: 'ALREADY_EXISTS',
      status: 409,
      errorText: 'Another user already owns this plugin id',
      message: expect.stringContaining('Another user already owns this plugin id'),
    });
  });

  it('loads owned Plugin access and publishes updates through the bound release endpoint', async () => {
    const managed = {
      id: 'plugin-1',
      ghostId: 'demo-plugin',
      visibility: 'shared' as const,
      sharedUsernames: ['alice'],
      currentRelease: {
        id: 'release-2',
        version: '2.0.0',
        sha256: 'b'.repeat(64),
        sizeBytes: 4,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json([managed]))
      .mockResolvedValueOnce(Response.json(managed))
      .mockResolvedValueOnce(Response.json(managed)) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.listOwnedMekaPlugins('https://router.example', 'session-token'),
    ).resolves.toEqual([managed]);
    await client.uploadMekaPlugin(
      'https://router.example',
      'session-token',
      new Uint8Array([1]),
      'plugin-1',
    );
    await client.setMekaPluginAccess(
      'https://router.example',
      'session-token',
      'plugin-1',
      'shared',
      ['alice'],
    );

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://router.example/api/meka-plugins/plugin-1/releases',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      'https://router.example/api/meka-plugins/plugin-1/access',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ visibility: 'shared', sharedUsernames: ['alice'] }),
      }),
    );
  });

  it('keeps Meka Skill owner management on its independent routes and media type', async () => {
    const managed = {
      id: 'skill-1',
      slug: 'release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      visibility: 'shared' as const,
      sharedUsernames: ['alice'],
      currentRelease: {
        id: 'release-2',
        version: '2.0.0',
        sha256: 'b'.repeat(64),
        sizeBytes: 4,
        uncompressedSizeBytes: 8,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json([managed]))
      .mockResolvedValueOnce(Response.json({ mode: 'proxy', maxBytes: 10 * 1024 * 1024 }))
      .mockResolvedValueOnce(Response.json(managed))
      .mockResolvedValueOnce(Response.json(managed)) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.listOwnedMekaSkills('https://router.example', 'session-token'),
    ).resolves.toEqual([managed]);
    await client.uploadMekaSkill(
      'https://router.example',
      'session-token',
      new Uint8Array([1]),
      'skill-1',
      'Adds Jira formatting',
    );
    await client.setMekaSkillAccess(
      'https://router.example',
      'session-token',
      'skill-1',
      'shared',
      ['alice'],
    );

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://router.example/api/meka-skills/uploads',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ sizeBytes: 1, skillId: 'skill-1' }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      'https://router.example/api/meka-skills/skill-1/releases?publishDescription=Adds%20Jira%20formatting',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'content-type': 'application/vnd.cindy.skill+zip',
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      'https://router.example/api/meka-skills/skill-1/access',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ visibility: 'shared', sharedUsernames: ['alice'] }),
      }),
    );
  });

  it('uploads Meka Skill bytes directly to a RustFS grant before finalizing', async () => {
    const managed = {
      id: 'skill-1',
      slug: 'release-notes',
      name: 'release-notes',
      description: 'Prepare release notes',
      visibility: 'private' as const,
      sharedUsernames: [],
      currentRelease: {
        id: 'release-1',
        version: '1.0.0',
        sha256: 'b'.repeat(64),
        sizeBytes: 4,
        uncompressedSizeBytes: 8,
        publishedAt: '2026-07-29T00:00:00.000Z',
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          mode: 'direct',
          maxBytes: 10 * 1024 * 1024,
          uploadId: 'upload-1',
          url: 'https://s3.example/mcp-router-skills/staging/upload.zip?signed=1',
          expiresAt: '2030-01-01T00:00:00.000Z',
          headers: {
            'Content-Type': 'application/vnd.cindy.skill+zip',
            'x-amz-meta-expected-size': '4',
          },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(Response.json(managed)) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.uploadMekaSkill(
        'https://router.example',
        'session-token',
        new Uint8Array([1, 2, 3, 4]),
        null,
        'First release',
      ),
    ).resolves.toEqual(managed);

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://s3.example/mcp-router-skills/staging/upload.zip?signed=1',
      expect.objectContaining({
        method: 'PUT',
        credentials: 'omit',
        headers: expect.objectContaining({
          'Content-Type': 'application/vnd.cindy.skill+zip',
        }),
        body: expect.any(ArrayBuffer),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      'https://router.example/api/meka-skills/uploads/upload-1/finalize',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ publishDescription: 'First release' }),
      }),
    );
  });

  it('aborts a stalled direct Meka Skill upload at the upload timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            mode: 'direct',
            maxBytes: 10 * 1024 * 1024,
            uploadId: 'upload-1',
            url: 'https://s3.example/upload.zip?signed=1',
            expiresAt: '2030-01-01T00:00:00.000Z',
            headers: { 'Content-Type': 'application/vnd.cindy.skill+zip' },
          }),
        )
        .mockImplementationOnce(
          (_input: string, init: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => {
                reject(new DOMException('The operation was aborted', 'AbortError'));
              });
            }),
        ) as typeof fetch;
      const client = createMekaRouterClient({ fetchImpl });

      const upload = client.uploadMekaSkill(
        'https://router.example',
        'session-token',
        new Uint8Array([1]),
        null,
        '',
      );
      const rejection = expect(upload).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(60_000);

      await rejection;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deletes an owned Meka Skill through the session-authenticated management route', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 })) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.deleteMekaSkill('https://router.example', 'session-token', 'skill/resource'),
    ).resolves.toBeUndefined();

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://router.example/api/meka-skills/skill%2Fresource',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ cookie: 'session=session-token' }),
      }),
    );
  });

  it('classifies an expired owner-management session as permission denied', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: 'Unauthorized' }, { status: 401 }),
    ) as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl });

    await expect(
      client.listOwnedMekaPlugins('https://router.example', 'expired-session'),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
      status: 401,
    });
  });

  it('re-authenticates once and replays the request when the session was forgotten', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'Unauthorized' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json([{ id: 'instance-1' }]))
      .mockResolvedValueOnce(Response.json([])) as unknown as typeof fetch;
    const refreshSession = vi.fn(async () => ({
      baseUrl: 'https://router.example',
      token: 'fresh-session',
    }));
    const client = createMekaRouterClient({ fetchImpl, refreshSession });

    await expect(
      client.listInstances('https://router.example', 'forgotten-session'),
    ).resolves.toEqual([{ id: 'instance-1' }]);
    await expect(
      client.listTemplates('https://router.example', 'forgotten-session'),
    ).resolves.toEqual([]);

    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://router.example/api/project-agent-instances',
      expect.objectContaining({
        headers: expect.objectContaining({ cookie: 'session=fresh-session' }),
      }),
    );
  });

  it('keeps the 401 when stored credentials cannot re-authenticate', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: 'Unauthorized' }, { status: 401 }),
    ) as unknown as typeof fetch;
    const refreshSession = vi.fn(async () => null);
    const client = createMekaRouterClient({ fetchImpl, refreshSession });

    await expect(
      client.listTemplates('https://router.example', 'expired-session'),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      client.listInstances('https://router.example', 'expired-session'),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never re-authenticates a credentials request that is itself unauthorized', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: 'Invalid credentials' }, { status: 401 }),
    ) as unknown as typeof fetch;
    const refreshSession = vi.fn(async () => ({
      baseUrl: 'https://router.example',
      token: 'fresh-session',
    }));
    const client = createMekaRouterClient({ fetchImpl, refreshSession });

    await expect(
      client.login('https://router.example', 'meka-user', 'wrong-password'),
    ).rejects.toMatchObject({ status: 401 });
    expect(refreshSession).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('shares a single re-login across concurrent unauthorized requests', async () => {
    let releaseRefresh: ((value: { baseUrl: string; token: string }) => void) | undefined;
    const refreshSession = vi.fn(
      () =>
        new Promise<{ baseUrl: string; token: string }>((resolve) => {
          releaseRefresh = resolve;
        }),
    );
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const cookie = (init?.headers as Record<string, string> | undefined)?.cookie;
      return cookie === 'session=fresh-session'
        ? Response.json([{ id: 'row' }])
        : Response.json({ error: 'Unauthorized' }, { status: 401 });
    }) as unknown as typeof fetch;
    const client = createMekaRouterClient({ fetchImpl, refreshSession });

    const first = client.listInstances('https://router.example', 'stale-session');
    const second = client.listTemplates('https://router.example', 'stale-session');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(refreshSession).toHaveBeenCalledTimes(1);

    releaseRefresh?.({ baseUrl: 'https://router.example', token: 'fresh-session' });
    await expect(Promise.all([first, second])).resolves.toEqual([[{ id: 'row' }], [{ id: 'row' }]]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('preserves the original network failure during automatic re-login', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ error: 'Unauthorized' }, { status: 401 }),
    ) as unknown as typeof fetch;
    const failure = new Error('network timeout');
    const refreshSession = vi.fn().mockRejectedValue(failure);
    const client = createMekaRouterClient({ fetchImpl, refreshSession });

    await expect(
      client.listTemplates('https://router.example', 'expired-session'),
    ).rejects.toBe(failure);
    expect(refreshSession).toHaveBeenCalledWith({ baseUrl: 'https://router.example', token: 'expired-session' });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('never replays a rejected operation at a different Router endpoint', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 401 }));
    const client = createMekaRouterClient({
      fetchImpl,
      refreshSession: async () => ({ baseUrl: 'https://another-router.example', token: 'new-token' }),
    });
    await expect(
      client.listTemplates('https://router.example', 'expired-session'),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
