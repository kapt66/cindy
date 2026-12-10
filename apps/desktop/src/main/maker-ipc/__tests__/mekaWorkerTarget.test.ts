/**
 * 测试价值
 * - 生产入口与可观察结果：`createMekaWorkerTargetResolver` 是 `maker:session:enable-orca` /
 *   `maker:worker:create` / MCP `create_worker` 共用的 Host 侧 Worker 目标唯一裁决点，结果决定
 *   Worker 在哪个 transport、哪个目录启动，以及失败时返回给调用方的 IPC 错误码与文案。
 * - Bug／规则依据：Meka 项目绑定远程 MCPR 实例后开启协同，首个 Worker 没有显式目标时按本地
 *   P4 校验并报 `INVALID_PARAMS`（远程 Lead 的 `mcpr:` 身份没有传给 worker target）。规则见
 *   docs/dev-rules/orca-team-architecture.md「MCPRouter（`mcpr:`）远端 Worker」与
 *   docs/dev-rules/meka-whitelist-verification.md WL-4.2.1。
 * - 现有覆盖缺口：原用例只覆盖显式 `requestedRemoteHostId`，没有覆盖远程 MCPR Lead 的继承、
 *   非 MCPR 远端身份的明确拒绝，以及绑定/可用性失败不得回退本地 P4。
 * - 最小失败输入：`lead.remoteHostId='mcpr:instance-1'` 且不带 `requestedRemoteHostId`；旧实现
 *   直接进 P4 分支，对远端目标目录报 `Meka local Workers must use ...`。
 * - tier：unit（纯依赖注入，无 fs / 网络）。
 * - 实测耗时：单文件 vitest 内部 0.76s / 命令行墙钟约 1.9s。
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createMekaWorkerTargetResolver,
  resolveUniqueBoundMekaServerTarget,
  type PsbWorkerTargetPort,
} from '../mekaWorkerTarget';

const mekaLead = {
  id: 'lead-1',
  agentKind: 'claude-code' as const,
  workingDir: 'C:\\legacy',
  workspaceKind: 'meka' as const,
  mekaProjectId: 'project-1',
  model: 'claude-sonnet-4-6',
  effort: 'high',
  permissionMode: 'default',
  fastMode: false,
  providerId: null,
  remoteHostId: null,
};

/** 远程 MCPR Lead：Worker 目标应继承同一绑定实例，而不是回退本地 P4。 */
const remoteMcprLead = {
  ...mekaLead,
  workingDir: '/workspace/project',
  remoteHostId: 'mcpr:instance-1',
};

function psbPort() {
  const workspace = { id: 'ws1', directoryName: 'real-workdir', title: 'Meka server', templateTitle: null,
    clientOnline: true, state: 'ready', occupancy: { byMe: true } } as Awaited<ReturnType<PsbWorkerTargetPort['listWorkspaces']>>[number];
  const sessionStatus = vi.fn<PsbWorkerTargetPort['sessionStatus']>(async id => ({
    workspace, session: { id, workspaceId: workspace.id, agentKind: 'claude-code' } as Awaited<ReturnType<PsbWorkerTargetPort['sessionStatus']>>['session'],
  }));
  const createSession = vi.fn<PsbWorkerTargetPort['createSession']>(async input => ({
    workspace, session: { id: 'worker-psb', workspaceId: input.workspaceId, agentKind: input.agentKind } as Awaited<ReturnType<PsbWorkerTargetPort['createSession']>>['session'],
  }));
  return { sessionStatus, createSession, workspace,
    listWorkspaces: vi.fn<PsbWorkerTargetPort['listWorkspaces']>(async () => [workspace]),
    ensureWorkspaceLocked: vi.fn<PsbWorkerTargetPort['ensureWorkspaceLocked']>(async () => undefined),
  };
}

function createResolver(
  overrides: {
    p4RootPath?: string | null;
    extraDirs?: string[];
    bindings?: string[];
    instanceIds?: string[];
    available?: boolean;
    supported?: boolean;
    routerError?: string;
    backend?: 'psb' | 'mcpr';
    psb?: PsbWorkerTargetPort;
    captureScope?: () => () => boolean;
    project?: { getProject: ReturnType<typeof vi.fn>; createProjectAgentSession: ReturnType<typeof vi.fn>; listProjects?: ReturnType<typeof vi.fn> };
  } = {},
) {
  const instanceIds = overrides.instanceIds ?? ['instance-1'];
  const { backend } = overrides;
  return createMekaWorkerTargetResolver({
    getBackend: backend ? () => backend : undefined,
    psb: overrides.psb,
    captureScope: overrides.captureScope,
    project: overrides.project,
    p4: {
      get: vi.fn(async () => ({
        p4RootPath: overrides.p4RootPath === undefined ? 'C:\\P4' : overrides.p4RootPath,
        subfolders: [],
        extraDirs: overrides.extraDirs ?? [],
        readOnlyBecauseFutureSchema: false,
      })),
    },
    router: {
      listProjectBindings: vi.fn(async () => {
        if (overrides.routerError) throw new Error(overrides.routerError);
        return overrides.bindings ?? instanceIds;
      }),
      listInstances: vi.fn(async () => {
        if (overrides.routerError) throw new Error(overrides.routerError);
        return instanceIds.map((id) => ({
          id,
          instanceId: id === 'instance-1' ? 'worker-one' : id,
          projectId: 'remote-project',
          projectName: 'Remote project',
          projectDescription: null,
          agentType: 'claude',
          agentMode: 'ask',
          status: overrides.available === false ? 'stopped' : 'running',
          workspaceRef: id === 'instance-1' ? '/workspace/project' : `/workspace/${id}`,
          supported: overrides.supported !== false,
          available: overrides.available !== false && overrides.supported !== false,
          remoteHostId: `mcpr:${id}`,
          workingDir: id === 'instance-1' ? '/workspace/project' : `/workspace/${id}`,
        }));
      }),
    },
  });
}

describe('Meka Worker target resolver', () => {
  it.each(['claude-code', 'codex', 'pi'] as const)('allocates an occupied PSB workspace for %s', async agent => {
    const psb = psbPort();
    const resolve = createResolver({ backend: 'psb', psb });
    await expect(resolve({ lead: mekaLead, agent, requestedRemoteHostId: 'psb-workspace:ws1' }))
      .resolves.toEqual({ ok: true, remoteHostId: 'psb:worker-psb', workingDir: '/psb-remote/real-workdir' });
    expect(psb.ensureWorkspaceLocked).toHaveBeenCalledExactlyOnceWith('ws1', { allowAutoOccupy: false });
    expect(psb.createSession).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'ws1', agentKind: agent, title: 'Orca Worker', clientRequestId: expect.any(String),
    });
    expect(psb.ensureWorkspaceLocked).toHaveBeenCalledBefore(psb.createSession);
  });

  it.each(['claude-code', 'codex', 'pi'] as const)('allocates a lightweight PSB project session for %s without occupancy', async agent => {
    const project = {
      getProject: vi.fn(async () => ({ id: 'project-1', name: 'Project', state: 'ready' })),
      createProjectAgentSession: vi.fn(async (_projectId: string, { agentKind }: { agentKind: string }) => ({ session: { id: `worker-${agentKind}`, agentKind }, project: { id: 'project-1' } })),
    };
    const resolve = createResolver({ backend: 'psb', project });
    await expect(resolve({ lead: mekaLead, agent, requestedRemoteHostId: 'psb-project:project-1' }))
      .resolves.toMatchObject({ ok: true, remoteHostId: `psb:worker-${agent}`, workingDir: '/psb-project/project-1' });
    expect(project.createProjectAgentSession).toHaveBeenCalledExactlyOnceWith('project-1', expect.objectContaining({ agentKind: agent }));
  });

  it('inherits a lightweight PSB project Lead and keeps the project target on the PSB track', async () => {
    const project = {
      getProject: vi.fn(async () => ({ id: 'project-1', name: 'Project', state: 'ready' })),
      createProjectAgentSession: vi.fn(async (_id: string, input: { agentKind: string }) => ({ session: { id: `worker-${input.agentKind}`, agentKind: input.agentKind }, project: { id: 'project-1' } })),
    };
    const resolve = createResolver({ backend: 'psb', project });
    await expect(resolve({ lead: { ...mekaLead, remoteHostId: 'psb-project:project-1' }, agent: 'codex' }))
      .resolves.toMatchObject({ ok: true, remoteHostId: 'psb:worker-codex' });
    expect(project.createProjectAgentSession).toHaveBeenCalledExactlyOnceWith('project-1', expect.objectContaining({ agentKind: 'codex' }));
  });

  it.each([{ workspaceId: 'proj:project-1' }, { remoteProjectId: 'project-1' }])(
    'inherits a real PSB session with project metadata %j without acquiring a workspace lock', async metadata => {
      const psb = psbPort();
      const { session } = await psb.sessionStatus('lead-psb');
      psb.sessionStatus.mockResolvedValueOnce({ workspace: null, session: { ...session, ...metadata } });
      const item = { id: 'project-1', name: 'Repo', state: 'ready' };
      const project = {
        getProject: vi.fn(async () => item),
        createProjectAgentSession: vi.fn(async () => ({ project: item, session: { id: 'worker-project', agentKind: 'codex' } })),
      };
      const resolve = createResolver({ backend: 'mcpr', psb, project });
      await expect(resolve({ lead: { ...mekaLead, remoteHostId: 'psb:lead-psb' }, agent: 'codex' }))
        .resolves.toMatchObject({ ok: true, remoteHostId: 'psb:worker-project' });
      expect(project.createProjectAgentSession).toHaveBeenCalledExactlyOnceWith('project-1', expect.objectContaining({ agentKind: 'codex' }));
      expect(psb.ensureWorkspaceLocked).not.toHaveBeenCalled();
      expect(psb.createSession).not.toHaveBeenCalled();
    },
  );

  it('checks the account after reading a project and before allocating its session', async () => {
    let current = true;
    const project = {
      getProject: vi.fn(async () => {
        current = false;
        return { id: 'project-1', name: 'Repo', state: 'ready' };
      }),
      createProjectAgentSession: vi.fn(),
    };
    const resolve = createResolver({ backend: 'psb', project, captureScope: () => () => current });
    await expect(resolve({ lead: mekaLead, agent: 'codex', requestedRemoteHostId: 'psb-project:project-1' }))
      .resolves.toMatchObject({ ok: false, message: 'PSB_WORKER_SCOPE_CHANGED' });
    expect(project.createProjectAgentSession).not.toHaveBeenCalled();
  });

  it.each([{ projectName: 'SAGA2 Server' }, { templateKey: 'saga2-server' }])(
    'finds a ready online project from PSB metadata %j', async metadata => {
      const psb = psbPort();
      const target = await resolveUniqueBoundMekaServerTarget({
        getBackend: () => 'psb',
        router: { listInstances: vi.fn(), listProjectBindings: vi.fn() },
        projectId: 'project-1', psb, probeClaudeCapability: vi.fn(), probeCodexCapability: vi.fn(),
        project: { listProjects: async () => [{ id: 'project-1', name: 'dev', state: 'ready', clientOnline: true, ...metadata }] },
      });
      expect(target).toEqual({ remoteHostId: 'psb-project:project-1', workerAgent: 'claude-code' });
      expect(psb.listWorkspaces).not.toHaveBeenCalled();
    },
  );

  it('inherits a PSB Lead after switching tracks and never reuses its session', async () => {
    const psb = psbPort();
    const resolve = createResolver({ backend: 'mcpr', psb });
    const lead = { ...mekaLead, remoteHostId: 'psb:lead-psb' };
    await expect(resolve({ lead, agent: 'codex' })).resolves.toMatchObject({ ok: true, remoteHostId: 'psb:worker-psb' });
    expect(psb.sessionStatus).toHaveBeenCalledExactlyOnceWith('lead-psb');
    await expect(resolve({ lead: mekaLead, agent: 'codex', requestedRemoteHostId: 'psb-workspace:ws1' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
    expect(psb.createSession).toHaveBeenCalledOnce();
    const { session } = await psb.sessionStatus('lead-psb');
    psb.createSession.mockResolvedValueOnce({ session, workspace: psb.workspace });
    await expect(resolve({ lead, agent: 'claude-code' })).resolves.toMatchObject({ ok: false });
  });

  it.each(['WORKSPACE_NOT_OCCUPIED', 'WORKSPACE_OCCUPIED_BY_OTHER'])('keeps the PSB lock refusal %s ahead of allocation', async code => {
    const psb = psbPort();
    psb.ensureWorkspaceLocked.mockRejectedValueOnce(Object.assign(new Error(), { failure: { code } }));
    const resolve = createResolver({ backend: 'psb', psb });
    await expect(resolve({ lead: mekaLead, agent: 'pi', requestedRemoteHostId: 'psb-workspace:ws1' }))
      .resolves.toMatchObject({ ok: false, message: `PSB_${code}` });
    expect(psb.createSession).not.toHaveBeenCalled();
  });

  it('keeps inherited MCPRouter targets after switching to PSB', async () => {
    const resolve = createResolver({ backend: 'psb' });
    await expect(resolve({ lead: remoteMcprLead, agent: 'pi' }))
      .resolves.toMatchObject({ ok: true, remoteHostId: 'mcpr:instance-1' });
    await expect(resolve({ lead: mekaLead, agent: 'pi', requestedRemoteHostId: 'mcpr:instance-1' }))
      .resolves.toMatchObject({ ok: false });
  });

  it('discovers only an occupied online PSB server workspace on the PSB track', async () => {
    const psb = psbPort();
    psb.listWorkspaces.mockResolvedValueOnce([psb.workspace, { ...psb.workspace, id: 'offline', clientOnline: false }]);
    const router = { listInstances: vi.fn(), listProjectBindings: vi.fn() };
    await expect(resolveUniqueBoundMekaServerTarget({
      getBackend: () => 'psb',
      router, projectId: 'project', psb, probeClaudeCapability: vi.fn(), probeCodexCapability: vi.fn(),
    })).resolves.toEqual({ remoteHostId: 'psb-workspace:ws1', workerAgent: 'claude-code' });
    expect(router.listInstances).not.toHaveBeenCalled();
  });

  it('defaults to MCPRouter and resolves only one bound, available, capability-ready server target', async () => {
    const router = {
      listProjectBindings: vi.fn(async () => ['server-1', 'client-1', 'server-2']),
      listInstances: vi.fn(async () => [
        {
          id: 'server-1',
          instanceId: 'saga2-server-primary',
          projectId: 'remote-server',
          projectName: 'SAGA2 Server',
          projectDescription: null,
          agentType: 'codex',
          agentMode: 'ask',
          status: 'running',
          workspaceRef: '/server',
          supported: true,
          available: true,
          remoteHostId: 'mcpr:server-1',
          workingDir: '/server',
        },
        {
          id: 'client-1',
          instanceId: 'saga2-client',
          projectId: 'remote-client',
          projectName: 'SAGA2 Client',
          projectDescription: null,
          agentType: 'codex',
          agentMode: 'ask',
          status: 'running',
          workspaceRef: '/client',
          supported: true,
          available: true,
          remoteHostId: 'mcpr:client-1',
          workingDir: '/client',
        },
        {
          id: 'server-2',
          instanceId: 'saga2-server-backup',
          projectId: 'remote-server',
          projectName: 'SAGA2 Server Backup',
          projectDescription: null,
          agentType: 'codex',
          agentMode: 'ask',
          status: 'running',
          workspaceRef: '/server-backup',
          supported: true,
          available: true,
          remoteHostId: 'mcpr:server-2',
          workingDir: '/server-backup',
        },
      ]),
    };
    const probeCodexCapability = vi.fn(async (instanceId: string) => {
      if (instanceId === 'server-2') throw new Error('runtime unavailable');
    });
    const probeClaudeCapability = vi.fn(async () => undefined);

    await expect(
      resolveUniqueBoundMekaServerTarget({
        router,
        projectId: 'saga2',
        probeCodexCapability,
        probeClaudeCapability,
      }),
    ).resolves.toEqual({ remoteHostId: 'mcpr:server-1', workerAgent: 'codex' });
    expect(probeCodexCapability).toHaveBeenCalledTimes(2);
    expect(probeCodexCapability).not.toHaveBeenCalledWith('client-1');
    expect(probeClaudeCapability).not.toHaveBeenCalled();
  });

  it('selects a capability-ready Claude server with its matching Worker agent', async () => {
    const router = {
      listProjectBindings: vi.fn(async () => ['server-claude']),
      listInstances: vi.fn(async () => [
        {
          id: 'server-claude',
          instanceId: 'zhouwenkang/saga2-server',
          projectId: 'remote-server',
          projectName: 'SAGA2服务器',
          projectDescription: null,
          agentType: 'claude',
          agentMode: 'ask',
          status: 'ready',
          workspaceRef: '/server',
          supported: true,
          available: true,
          remoteHostId: 'mcpr:server-claude',
          workingDir: '/server',
        },
      ]),
    };
    const probeClaudeCapability = vi.fn(async () => undefined);
    const probeCodexCapability = vi.fn(async () => undefined);

    await expect(
      resolveUniqueBoundMekaServerTarget({
        getBackend: () => 'mcpr',
        router,
        projectId: 'saga2',
        probeCodexCapability,
        probeClaudeCapability,
      }),
    ).resolves.toEqual({
      remoteHostId: 'mcpr:server-claude',
      workerAgent: 'claude-code',
    });
    expect(probeClaudeCapability).toHaveBeenCalledWith('server-claude');
    expect(probeCodexCapability).not.toHaveBeenCalled();
  });

  it('returns unavailable when more than one bound server passes capability hello', async () => {
    const instances = ['server-claude', 'server-codex'].map((id, index) => ({
      id,
      instanceId: id,
      projectId: 'remote-server',
      projectName: `SAGA2 Server ${index + 1}`,
      projectDescription: null,
      agentType: index === 0 ? 'claude' : 'codex',
      agentMode: 'ask',
      status: 'ready',
      workspaceRef: `/server-${index + 1}`,
      supported: true,
      available: true,
      remoteHostId: `mcpr:${id}`,
      workingDir: `/server-${index + 1}`,
    }));

    await expect(
      resolveUniqueBoundMekaServerTarget({
        getBackend: () => 'mcpr',
        router: {
          listProjectBindings: vi.fn(async () => instances.map((instance) => instance.id)),
          listInstances: vi.fn(async () => instances),
        },
        projectId: 'saga2',
        probeCodexCapability: vi.fn(async () => undefined),
        probeClaudeCapability: vi.fn(async () => undefined),
      }),
    ).resolves.toBeNull();
  });

  it('uses the configured P4 root and rejects a forged local directory', async () => {
    const resolve = createResolver({
      extraDirs: ['C:\\P4\\saga2_unity', 'C:\\P4\\saga2_pm'],
    });

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'codex',
        requestedWorkingDir: 'C:\\P4',
      }),
    ).resolves.toEqual({ ok: true, workingDir: 'C:\\P4' });

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'codex',
        requestedWorkingDir: 'C:\\P4\\saga2_unity',
      }),
    ).resolves.toEqual({ ok: true, workingDir: 'C:\\P4\\saga2_unity' });

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'codex',
        requestedWorkingDir: 'C:\\P4\\saga2_pm',
      }),
    ).resolves.toEqual({ ok: true, workingDir: 'C:\\P4\\saga2_pm' });

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'codex',
        requestedWorkingDir: 'C:\\other',
      }),
    ).resolves.toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
  });

  it('inherits a remote MCPR Lead host when no explicit Worker target is requested', async () => {
    // 首个 Worker 弹窗仍会带 Meka 目标目录提示；远端目标必须用注册表解析结果，不采信提示，
    // 也不能因为提示不是 P4 目录就退回本地校验。
    await expect(
      createResolver()({
        lead: remoteMcprLead,
        agent: 'claude-code',
        requestedWorkingDir: '/workspace/forged',
      }),
    ).resolves.toEqual({
      ok: true,
      workingDir: '/workspace/project',
      remoteHostId: 'mcpr:instance-1',
    });
  });

  it('prefers an explicit Worker target over the Lead MCPRouter instance', async () => {
    const resolve = createResolver({
      bindings: ['instance-1', 'instance-2'],
      instanceIds: ['instance-1', 'instance-2'],
    });

    await expect(
      resolve({
        lead: remoteMcprLead,
        agent: 'codex',
        requestedRemoteHostId: 'mcpr:instance-2',
      }),
    ).resolves.toEqual({
      ok: true,
      workingDir: '/workspace/instance-2',
      remoteHostId: 'mcpr:instance-2',
    });
  });

  it('resolves a bound, available Claude, Codex or Pi MCPRouter instance', async () => {
    const resolve = createResolver();

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'claude-code',
        requestedRemoteHostId: 'mcpr:instance-1',
        requestedWorkingDir: '/forged',
      }),
    ).resolves.toEqual({
      ok: true,
      workingDir: '/workspace/project',
      remoteHostId: 'mcpr:instance-1',
    });

    await expect(
      resolve({
        lead: mekaLead,
        agent: 'codex',
        requestedRemoteHostId: 'mcpr:instance-1',
      }),
    ).resolves.toEqual({
      ok: true,
      workingDir: '/workspace/project',
      remoteHostId: 'mcpr:instance-1',
    });

    // Pi 与 Claude/Codex 在 `mcpr:` 上走同一条已实现的远端 transport
    // (`pi-mcpr-remote.ts` 的 mode=pi/mode=exec)，入口不再单独拒绝 pi。
    await expect(
      resolve({
        lead: { ...mekaLead, agentKind: 'pi', model: 'deepseek/deepseek-v4.1-flash', providerId: 'xd' },
        agent: 'pi',
        requestedRemoteHostId: 'mcpr:instance-1',
      }),
    ).resolves.toEqual({
      ok: true,
      workingDir: '/workspace/project',
      remoteHostId: 'mcpr:instance-1',
    });
  });

  it('rejects unbound and unavailable remote instances', async () => {
    await expect(
      createResolver({ bindings: [] })({
        lead: mekaLead,
        agent: 'claude-code',
        requestedRemoteHostId: 'mcpr:instance-1',
      }),
    ).resolves.toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });

    await expect(
      createResolver({ available: false })({
        lead: mekaLead,
        agent: 'claude-code',
        requestedRemoteHostId: 'mcpr:instance-1',
      }),
    ).resolves.toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
  });

  it('rejects a non-MCPRouter remote host instead of treating it as local', async () => {
    // 远程 MCPR Lead 的继承目标若是 SSH host，不得回退本机 P4（即使请求目录就是 P4 root）。
    const sshLead = { ...mekaLead, workingDir: '/srv/repo', remoteHostId: 'build-box-1' };
    const inherited = await createResolver()({
      lead: sshLead,
      agent: 'codex',
      requestedWorkingDir: 'C:\\P4',
    });
    expect(inherited).toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
    expect((inherited as { message: string }).message).toContain('MCPRouter');

    // 显式传入 PSB 远端身份同样明确失败，不能被当成「未知字符串 = 本机」。
    const explicitPsb = await createResolver()({
      lead: mekaLead,
      agent: 'claude-code',
      requestedRemoteHostId: 'psb:workspace-1',
    });
    expect(explicitPsb).toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
    expect((explicitPsb as { message: string }).message).toContain('MCPRouter');
  });

  it('does not fall back to the local P4 workspace when the inherited instance cannot be used', async () => {
    const request = {
      lead: remoteMcprLead,
      agent: 'claude-code' as const,
      requestedWorkingDir: 'C:\\P4',
    };

    await expect(createResolver({ bindings: [] })(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
    await expect(createResolver({ supported: false })(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
    await expect(createResolver({ available: false })(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
    await expect(
      createResolver({ bindings: ['instance-1'], instanceIds: [] })(request),
    ).resolves.toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    await expect(createResolver({ routerError: 'router down' })(request)).resolves.toMatchObject({
      ok: false,
      errorCode: 'INVALID_PARAMS',
    });
  });

  it('does not allow custom targets on ordinary Cindy sessions', async () => {
    const resolve = createResolver();
    await expect(
      resolve({
        lead: { ...mekaLead, workspaceKind: 'project', mekaProjectId: null },
        agent: 'codex',
        requestedWorkingDir: 'C:\\other',
      }),
    ).resolves.toMatchObject({ ok: false, errorCode: 'INVALID_PARAMS' });
  });
});
