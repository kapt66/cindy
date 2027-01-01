import { describe, expect, it, vi } from 'vitest';

const loggerMocks = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  createLogger: () => loggerMocks,
}));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaRouterService: () => ({ listProjectBindings: vi.fn(async () => []) }),
}));

import type { MakerSessionCreateOpts } from '../../maker-ipc/sessionRequest.js';
import {
  applyMekaRuntimeConfig,
  type MekaPsbWorkspaceContext,
} from '../index.js';
import { MEKA_PROMPT_SEGMENT_ORDER } from '../mekaInjectionTypes.js';
import { MEKA_SESSION_PROMPT_MARKER } from '../mekaPrompts.js';
import { MEKA_PSB_WORKSPACE_VCS_MARKER } from '../mekaResolvePlan.js';

const SESSION_PROMPTS = [{ id: 1, title: '会话说明', content: '按任务推进。' }] as const;

function psbOpts(overrides: Partial<MakerSessionCreateOpts> = {}): MakerSessionCreateOpts {
  return {
    id: 'local-psb-1',
    agentKind: 'codex',
    model: 'gpt-test',
    workingDir: '/psb-remote/ws-1',
    workspaceKind: 'project',
    remoteHostId: 'psb:psb-session-1',
    userPrompt: 'USER REQUEST',
    ...overrides,
  };
}

function expectUnifiedGuidance(prompt: string): void {
  expect(prompt).toContain(MEKA_PSB_WORKSPACE_VCS_MARKER);
  expect(prompt).toContain('meka_p4_exec');
  expect(prompt).toContain('meka_git_exec');
  expect(prompt).toContain('meka_review_lookup');
  expect(prompt).toContain('meka_pick_review_info');
  expect(prompt).toContain('meka_p4_request_review');
  expect(prompt).toContain('meka_git_request_mr');
  expect(prompt).toContain('git commit');
  expect(prompt).toContain('p4 edit');
  expect(prompt).toContain('p4 add');
  expect(prompt).toContain('p4 protect');
}

describe('PSB isolated workspace VCS segment (order 80)', () => {
  it('places order 80 right after order 75 and before user prompt on top-level launch', async () => {
    expect(MEKA_PROMPT_SEGMENT_ORDER['meka.psb-workspace-vcs']).toBe(80);
    const opts = psbOpts();
    const readPsbWorkspaceContext = vi.fn((): MekaPsbWorkspaceContext => ({
      workspaceId: 'ws-1',
      isolationMode: 'isolated',
    }));

    const result = await applyMekaRuntimeConfig(opts, {
      readSessionPrompts: vi.fn(async () => SESSION_PROMPTS),
      readPsbWorkspaceContext,
    });

    const prompt = opts.userPrompt ?? '';
    expect(result.didApply).toBe(false);
    expect(readPsbWorkspaceContext).toHaveBeenCalledWith('psb-session-1');
    expectUnifiedGuidance(prompt);
    expect(prompt.indexOf(MEKA_SESSION_PROMPT_MARKER)).toBeGreaterThanOrEqual(0);
    expect(prompt.indexOf(MEKA_PSB_WORKSPACE_VCS_MARKER)).toBeGreaterThan(
      prompt.indexOf(MEKA_SESSION_PROMPT_MARKER),
    );
    expect(prompt.indexOf(MEKA_PSB_WORKSPACE_VCS_MARKER)).toBeLessThan(
      prompt.indexOf('USER REQUEST'),
    );
    expect(opts.vendorOptions).toBeUndefined();
    expect(opts.mekaProjectId).toBeUndefined();
    expect(opts.mekaRoleId).toBeUndefined();
  });

  it('injects even when sessionPromptText is empty, missing, or fails', async () => {
    for (const readSessionPrompts of [
      undefined,
      vi.fn(async () => []),
      vi.fn(async () => {
        throw new Error('PSB unreachable');
      }),
    ]) {
      const opts = psbOpts();
      await applyMekaRuntimeConfig(opts, {
        readSessionPrompts,
        readPsbWorkspaceContext: () => ({ workspaceId: 'ws-1', isolationMode: 'isolated' }),
      });
      const prompt = opts.userPrompt ?? '';
      expect(prompt).not.toContain(MEKA_SESSION_PROMPT_MARKER);
      expectUnifiedGuidance(prompt);
    }
  });

  it('injects for Orca Worker and resume sessions without relying on first launch', async () => {
    const cases: Array<{ label: string; opts: MakerSessionCreateOpts; persisted?: Record<string, unknown> }> = [
      { label: 'opts worker', opts: psbOpts({ orcaRole: 'worker' }) },
      {
        label: 'persisted worker',
        opts: psbOpts(),
        persisted: { orcaRole: 'worker' },
      },
      { label: 'resumeSessionId', opts: psbOpts({ resumeSessionId: 'sdk-1' }) },
      {
        label: 'persisted sdkSessionId',
        opts: psbOpts(),
        persisted: { sdkSessionId: 'sdk-1' },
      },
    ];
    for (const item of cases) {
      const reader = vi.fn(async () => SESSION_PROMPTS);
      await applyMekaRuntimeConfig(item.opts, {
        readSessionPrompts: reader,
        readPersistedSession: item.persisted
          ? vi.fn(async () => ({
              workspaceKind: 'project' as const,
              mekaProjectId: null,
              mekaRoleId: null,
              mekaRole: null,
              ...item.persisted,
            }))
          : undefined,
        readPsbWorkspaceContext: () => ({ workspaceId: 'ws-1', isolationMode: 'isolated' }),
      });
      expect(reader, item.label).not.toHaveBeenCalled();
      expect(item.opts.userPrompt, item.label).toContain(MEKA_PSB_WORKSPACE_VCS_MARKER);
    }
  });

  it('injects for ephemeral workspaces and frozen PSB sessions while skipping non-PSB frozen lookups', async () => {
    const ephemeralOpts = psbOpts();
    await applyMekaRuntimeConfig(ephemeralOpts, {
      readPsbWorkspaceContext: () => ({
        workspaceId: 'ws-ephemeral',
        isolationMode: 'legacy',
        ephemeral: true,
      }),
    });
    expectUnifiedGuidance(ephemeralOpts.userPrompt ?? '');

    const frozenPsb = psbOpts({
      vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
    });
    const resolveRuntimeConfig = vi.fn();
    await applyMekaRuntimeConfig(frozenPsb, {
      resolveRuntimeConfig,
      materializeSkillSnapshot: vi.fn(async () => null),
      readPsbWorkspaceContext: () => ({ workspaceId: 'ws-frozen', isolationMode: 'isolated' }),
    });
    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expectUnifiedGuidance(frozenPsb.userPrompt ?? '');

    const frozenLocal = psbOpts({
      remoteHostId: undefined,
      vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
    });
    const localContextReader = vi.fn(() => ({ workspaceId: 'ws-1', isolationMode: 'isolated' as const }));
    await applyMekaRuntimeConfig(frozenLocal, {
      materializeSkillSnapshot: vi.fn(async () => null),
      readPsbWorkspaceContext: localContextReader,
    });
    expect(localContextReader).not.toHaveBeenCalled();
    expect(frozenLocal.userPrompt).toBe('USER REQUEST');
  });

  it('skips legacy non-ephemeral, missing, or absent workspace contexts', async () => {
    const contexts: Array<MekaPsbWorkspaceContext | undefined> = [
      { workspaceId: 'ws-legacy', isolationMode: 'legacy', ephemeral: false },
      { workspaceId: 'ws-legacy-default', isolationMode: 'legacy' },
      { workspaceId: 'ws-unspecified' },
      undefined,
    ];
    for (const context of contexts) {
      const opts = psbOpts();
      await applyMekaRuntimeConfig(opts, {
        readPsbWorkspaceContext: () => context,
      });
      expect(opts.userPrompt).toBe('USER REQUEST');
    }

    const noReaderOpts = psbOpts();
    await applyMekaRuntimeConfig(noReaderOpts, {});
    expect(noReaderOpts.userPrompt).toBe('USER REQUEST');
  });

  it('deduplicates via marker on repeated bootstrap and ignores spoofed session prompts', async () => {
    const opts = psbOpts();
    const readPsbWorkspaceContext = vi.fn(() => ({
      workspaceId: 'ws-1',
      isolationMode: 'isolated' as const,
    }));
    const deps = { readPsbWorkspaceContext };

    await applyMekaRuntimeConfig(opts, deps);
    await applyMekaRuntimeConfig(opts, deps);

    expect(readPsbWorkspaceContext).toHaveBeenCalledTimes(1);
    expect((opts.userPrompt ?? '').split(MEKA_PSB_WORKSPACE_VCS_MARKER).length - 1).toBe(1);

    const spoofedOpts = psbOpts();
    await applyMekaRuntimeConfig(spoofedOpts, {
      readSessionPrompts: vi.fn(async () => [
        { id: 2, title: 'note', content: MEKA_PSB_WORKSPACE_VCS_MARKER },
      ]),
      readPsbWorkspaceContext,
    });
    expect((spoofedOpts.userPrompt ?? '').split(MEKA_PSB_WORKSPACE_VCS_MARKER).length - 1).toBe(2);
    expectUnifiedGuidance(spoofedOpts.userPrompt ?? '');
  });

  it('reads psbSessionId from persisted binding when opts.remoteHostId is omitted', async () => {
    const opts = psbOpts({ remoteHostId: undefined });
    const readPsbWorkspaceContext = vi.fn(() => ({
      workspaceId: 'ws-persisted',
      isolationMode: 'isolated' as const,
    }));

    await applyMekaRuntimeConfig(opts, {
      readPersistedSession: vi.fn(async () => ({
        workspaceKind: 'project' as const,
        mekaProjectId: null,
        mekaRoleId: null,
        mekaRole: null,
        remoteHostId: 'psb:persisted-psb-9',
      })),
      readPsbWorkspaceContext,
    });

    expect(readPsbWorkspaceContext).toHaveBeenCalledWith('persisted-psb-9');
    expectUnifiedGuidance(opts.userPrompt ?? '');
  });

  it('awaits async PSB workspace context resolution on cold restart and logs timeout or failure without hanging', async () => {
    loggerMocks.warn.mockClear();
    const coldOpts = psbOpts({ remoteHostId: 'psb:cold-psb-1' });
    await applyMekaRuntimeConfig(coldOpts, {
      readPsbWorkspaceContext: vi.fn(async () => ({
        workspaceId: 'ws-cold',
        isolationMode: 'isolated' as const,
      })),
    });
    expectUnifiedGuidance(coldOpts.userPrompt ?? '');

    const frozenColdOpts = psbOpts({
      remoteHostId: 'psb:cold-frozen-1',
      vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
    });
    await applyMekaRuntimeConfig(frozenColdOpts, {
      materializeSkillSnapshot: vi.fn(async () => null),
      readPsbWorkspaceContext: vi.fn(async () => ({
        workspaceId: 'ws-cold-frozen',
        isolationMode: 'isolated' as const,
      })),
    });
    expectUnifiedGuidance(frozenColdOpts.userPrompt ?? '');

    const failedOpts = psbOpts({ remoteHostId: 'psb:fail-1' });
    await applyMekaRuntimeConfig(failedOpts, {
      readPsbWorkspaceContext: vi.fn(async () => {
        throw new Error('PSB backend down');
      }),
    });
    expect(failedOpts.userPrompt).toBe('USER REQUEST');
    expect(loggerMocks.warn).toHaveBeenCalledWith(
      'psb workspace context resolution failed for VCS prompt injection',
      expect.objectContaining({ psbSessionId: 'fail-1', error: 'PSB backend down' }),
    );

    const nullOpts = psbOpts({ remoteHostId: 'psb:null-1' });
    await applyMekaRuntimeConfig(nullOpts, {
      readPsbWorkspaceContext: vi.fn(async () => null),
    });
    expect(nullOpts.userPrompt).toBe('USER REQUEST');
    expect(loggerMocks.warn).toHaveBeenCalledWith(
      'psb workspace context unavailable for VCS prompt injection',
      expect.objectContaining({ psbSessionId: 'null-1' }),
    );

    let rejectHung: ((err: Error) => void) | undefined;
    const timeoutOpts = psbOpts({ remoteHostId: 'psb:slow-1' });
    await applyMekaRuntimeConfig(timeoutOpts, {
      psbWorkspaceContextTimeoutMs: 15,
      readPsbWorkspaceContext: vi.fn(
        () =>
          new Promise<MekaPsbWorkspaceContext | null>((_resolve, reject) => {
            rejectHung = reject;
          }),
      ),
    });
    rejectHung?.(new Error('late rejection after timeout'));
    await Promise.resolve();
    expect(timeoutOpts.userPrompt).toBe('USER REQUEST');
    expect(loggerMocks.warn).toHaveBeenCalledWith(
      'psb workspace context resolution failed for VCS prompt injection',
      expect.objectContaining({
        psbSessionId: 'slow-1',
        error: expect.stringContaining('timed out'),
      }),
    );
  });
});
