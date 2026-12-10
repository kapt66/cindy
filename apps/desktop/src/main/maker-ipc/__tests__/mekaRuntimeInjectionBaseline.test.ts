import { describe, expect, it, vi } from 'vitest';

import type { MekaProjectReference } from '../../../shared/meka-projects.js';
import type { MekaRuntimeConfig } from '../../meka-projects/runtimeConfig.js';
import { applyMekaRuntimeConfig as applyMekaRuntimeConfigImpl } from '../../meka-injection/index.js';
import {
  MEKA_PROJECT_REFERENCES_MARKER,
  MEKA_SESSION_PROMPT_MARKER,
  MEKA_SUBMIT_INTENT_MARKER,
  mekaProjectReferencesPrompt,
  mekaSubmitIntentPrompt,
} from '../../meka-injection/mekaPrompts.js';
import { MEKA_PROMPT_SEGMENT_ORDER } from '../../meka-injection/mekaInjectionTypes.js';
import type { MakerSessionCreateOpts } from '../sessionRequest.js';

const environmentServices = vi.hoisted(() => ({
  p4: { get: vi.fn(async () => ({ p4RootPath: null })) },
  router: {
    listInstances: vi.fn(async () => []),
    listProjectBindings: vi.fn(async () => []),
  },
}));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaP4SettingsService: () => environmentServices.p4,
  getMekaRouterService: () => environmentServices.router,
}));

vi.mock('../../maker-host/mcpr-codex-capability.js', () => ({
  probeRemoteCodexCapability: vi.fn(async () => undefined),
}));

vi.mock('../../maker-host/mcpr-claude-capability.js', () => ({
  probeRemoteClaudeCapability: vi.fn(async () => undefined),
}));

type ApplyDeps = NonNullable<Parameters<typeof applyMekaRuntimeConfigImpl>[1]>;

function applyMekaRuntimeConfig(opts: MakerSessionCreateOpts, deps: ApplyDeps = {}) {
  return applyMekaRuntimeConfigImpl(opts, {
    resolvePlatformSkills: async () => [],
    ...deps,
  });
}

const SESSION_ID = 'session-1';
const WORKING_DIR = 'C:/Workspace/saga2/saga2_project';
const USER_PROMPT = 'USER PROMPT';
const RESUMED_USER_PROMPT = 'RESUMED USER PROMPT';
const NON_COMBAT_ROLE_PROMPT = 'SAGA2 server code lives behind MCPRouter as saga2-server.';

const REVISION_NON_COMBAT = 'a'.repeat(64);
const PLUGIN_PATH_NON_COMBAT = `C:/CindyMeka/meka-skill-snapshots/revisions/${REVISION_NON_COMBAT}/claude-plugin`;

const MCP_PROVIDER_IDS = ['mcp-router', 'project-agent', 'meka-design'];
const INLINE_MCP_CONFIGS = [
  { id: 'local-http', transport: 'http', url: 'https://example.invalid/mcp', enabled: true },
];

function baseOpts(overrides: Partial<MakerSessionCreateOpts> = {}): MakerSessionCreateOpts {
  return {
    id: SESSION_ID,
    agentKind: 'codex',
    model: 'gpt-test',
    workingDir: WORKING_DIR,
    workspaceKind: 'meka',
    mekaProjectId: 'saga2',
    mekaRoleId: 'general-development',
    ...overrides,
  };
}

function nonCombatSnapshot() {
  return {
    revision: REVISION_NON_COMBAT,
    pluginPath: PLUGIN_PATH_NON_COMBAT,
    files: [
      {
        relativePath: 'skills/remote-operation/SKILL.md',
        contentBase64: 'IyBSZW1vdGUgT3BlcmF0aW9u',
        digest: '1'.repeat(64),
      },
    ],
  };
}

const NO_PROJECT_REFERENCES: readonly MekaProjectReference[] = [];

function runtime(overrides: Partial<MekaRuntimeConfig> = {}): MekaRuntimeConfig {
  return {
    projectId: 'saga2',
    roleId: 'general-development',
    roleDisplayName: '通用开发',
    promptText: NON_COMBAT_ROLE_PROMPT,
    skills: [
      {
        id: 'remote-operation',
        name: 'Remote Operation',
        description: 'Use bound MCPRouter instances.',
        content: '# Remote Operation',
        sourceDirectory: 'C:/skills/remote-operation',
        sourceEntryPath: 'C:/skills/remote-operation/SKILL.md',
      },
    ],
    mcp: [
      { id: 'router', providerId: 'mcp-router', enabled: true },
      { id: 'project-agent', providerId: 'project-agent', enabled: true },
      { id: 'design', providerId: 'meka-design', enabled: true },
      { id: 'local-http', transport: 'http', url: 'https://example.invalid/mcp', enabled: true },
    ],
    policyProviderRefs: [],
    projectReferences: NO_PROJECT_REFERENCES,
    ...overrides,
  };
}

function roleContextSection(roleId: string, displayName: string): string {
  return [
    '[MEKA_ROLE_CONTEXT]',
    'projectId: saga2',
    `roleId: ${roleId}`,
    `displayName: ${displayName}`,
    '这是当前任务的权威角色绑定。不得根据打开的窗口、缓存文件或其它项目角色推断或替换当前角色。',
    '[/MEKA_ROLE_CONTEXT]',
  ].join('\n');
}

function expectedPrompt(sections: readonly string[]): string {
  return sections.join('\n\n');
}

function emptyResult() {
  return {
    didApply: false,
    mcpProviderIds: [],
    inlineMcpCount: 0,
    skillsCount: 0,
    platformSkillsCount: 0,
    skillSnapshot: null,
  };
}

const BASE_VENDOR_OPTIONS = {
  source: 'meka',
  mekaRuntimeResolved: true,
  mekaProjectId: 'saga2',
  mekaMcpProviderIds: MCP_PROVIDER_IDS,
  mekaMcpInlineConfigs: INLINE_MCP_CONFIGS,
  mekaPolicyProviderRefs: [],
};

describe('meka runtime injection baseline', () => {
  it('pins the new-session non-combat injection byte for byte', async () => {
    const opts = baseOpts({
      userPrompt: USER_PROMPT,
      vendorOptions: { onStderrLine: 'keep-me', orcaRole: 'lead' },
    });
    const snapshot = nonCombatSnapshot();
    const resolvePlatformSkills = vi.fn(async () => []);
    const materializeSkillSnapshot = vi.fn(async () => snapshot);

    const result = await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime()),
      resolvePlatformSkills,
      materializeSkillSnapshot,
    });

    expect(opts.userPrompt).toBe(
      expectedPrompt([
        mekaSubmitIntentPrompt(),
        roleContextSection('general-development', '通用开发'),
        NON_COMBAT_ROLE_PROMPT,
        USER_PROMPT,
      ]),
    );
    expect(opts.vendorOptions).toStrictEqual({
      onStderrLine: 'keep-me',
      orcaRole: 'lead',
      ...BASE_VENDOR_OPTIONS,
      mekaRoleId: 'general-development',
    });
    expect(Object.keys(opts.vendorOptions ?? {})).toEqual([
      'onStderrLine',
      'orcaRole',
      'source',
      'mekaRuntimeResolved',
      'mekaProjectId',
      'mekaRoleId',
      'mekaMcpProviderIds',
      'mekaMcpInlineConfigs',
      'mekaPolicyProviderRefs',
    ]);
    expect(opts.nativeSkillPluginPath).toBe(PLUGIN_PATH_NON_COMBAT);
    expect(opts.nativeSkillRevision).toBe(REVISION_NON_COMBAT);
    expect(result).toStrictEqual({
      didApply: true,
      mcpProviderIds: MCP_PROVIDER_IDS,
      inlineMcpCount: 1,
      skillsCount: 1,
      platformSkillsCount: 0,
      skillSnapshot: snapshot,
    });
    expect(resolvePlatformSkills).toHaveBeenCalledTimes(1);
    expect(materializeSkillSnapshot).toHaveBeenCalledWith(SESSION_ID, runtime().skills);
  });

  it('pins the resume short-circuit for an already-resolved non-combat session', async () => {
    const opts = baseOpts({
      userPrompt: RESUMED_USER_PROMPT,
      vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
    });
    const keysBefore = Object.keys(opts);
    const vendorOptionsBefore = opts.vendorOptions;
    const snapshot = nonCombatSnapshot();
    const resolveRuntimeConfig = vi.fn();
    const materializeSkillSnapshot = vi.fn(async () => snapshot);

    const result = await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig,
      materializeSkillSnapshot,
    });

    expect(opts.userPrompt).toBe(RESUMED_USER_PROMPT);
    expect(opts.vendorOptions).toStrictEqual({ source: 'meka', mekaRuntimeResolved: true });
    expect(opts.vendorOptions).toBe(vendorOptionsBefore);
    expect(opts.nativeSkillPluginPath).toBe(PLUGIN_PATH_NON_COMBAT);
    expect(opts.nativeSkillRevision).toBe(REVISION_NON_COMBAT);
    expect(result).toStrictEqual({ ...emptyResult(), skillSnapshot: snapshot });
    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expect(materializeSkillSnapshot).toHaveBeenCalledWith(SESSION_ID, []);
    expect(Object.keys(opts).filter((key) => !keysBefore.includes(key))).toEqual([
      'nativeSkillPluginPath',
      'nativeSkillRevision',
    ]);
  });

  it('writes nothing for a non-Meka session', async () => {
    const opts = baseOpts({
      workspaceKind: 'project',
      mekaProjectId: null,
      mekaRoleId: null,
      userPrompt: USER_PROMPT,
    });
    const before = { ...opts };
    const resolveRuntimeConfig = vi.fn();
    const materializeSkillSnapshot = vi.fn();
    const resolvePlatformSkills = vi.fn();

    const result = await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig,
      materializeSkillSnapshot,
      resolvePlatformSkills,
    });

    expect(result).toStrictEqual(emptyResult());
    expect(opts.userPrompt).toBe(USER_PROMPT);
    expect(opts.userPrompt).not.toContain(MEKA_SUBMIT_INTENT_MARKER);
    expect(opts.userPrompt).not.toContain(MEKA_SESSION_PROMPT_MARKER);
    expect(opts.vendorOptions).toBeUndefined();
    expect(opts.nativeSkillPluginPath).toBeUndefined();
    expect(opts.nativeSkillRevision).toBeUndefined();
    expect({ ...opts }).toStrictEqual(before);
    expect(Object.keys(opts).filter((key) => /^(?:source|meka)/i.test(key))).toEqual([
      'mekaProjectId',
      'mekaRoleId',
    ]);
    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expect(materializeSkillSnapshot).not.toHaveBeenCalled();
    expect(resolvePlatformSkills).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'new session',
      buildOpts: (): MakerSessionCreateOpts =>
        baseOpts({
          userPrompt: 123 as unknown as string,
        }),
    },
    {
      name: 'resume short-circuit',
      buildOpts: (): MakerSessionCreateOpts =>
        baseOpts({
          userPrompt: 123 as unknown as string,
          vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
        }),
    },
  ])('rejects a non-string userPrompt on a Meka session ($name)', async ({ buildOpts }) => {
    const opts = buildOpts();
    const vendorOptionsBefore = opts.vendorOptions;
    const keysBefore = Object.keys(opts);
    const resolveRuntimeConfig = vi.fn(async () => runtime());
    const materializeSkillSnapshot = vi.fn(async () => nonCombatSnapshot());

    const error = (await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig,
      materializeSkillSnapshot,
    }).catch((thrown: unknown) => thrown)) as Error & { code?: unknown };

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('INVALID_PARAMS');
    expect(error.message).toBe(
      '[INVALID_PARAMS] Meka session userPrompt must be a string when provided',
    );
    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expect(materializeSkillSnapshot).not.toHaveBeenCalled();
    expect(opts.userPrompt).toBe(123);
    expect(opts.vendorOptions).toBe(vendorOptionsBefore);
    expect(Object.keys(opts)).toEqual(keysBefore);
    expect(opts.nativeSkillPluginPath).toBeUndefined();
    expect(opts.nativeSkillRevision).toBeUndefined();
  });

  it('does not reject a non-string userPrompt on a non-Meka session', async () => {
    const opts = baseOpts({
      workspaceKind: 'project',
      mekaProjectId: null,
      mekaRoleId: null,
      userPrompt: 123 as unknown as string,
    });
    const before = { ...opts };
    const resolveRuntimeConfig = vi.fn();
    const materializeSkillSnapshot = vi.fn();

    const result = await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig,
      materializeSkillSnapshot,
    });

    expect(result).toStrictEqual(emptyResult());
    expect({ ...opts }).toStrictEqual(before);
    expect(opts.userPrompt).toBe(123);
    expect(opts.vendorOptions).toBeUndefined();
    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expect(materializeSkillSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'bootstrap runtime-config resolution throws (pre-refactor wrote the persisted binding first)',
      message: '[INVALID_PARAMS] Meka project/role configuration failed: runtime boom',
      buildOpts: () =>
        ({
          id: SESSION_ID,
          agentKind: 'codex',
          model: 'gpt-test',
          workingDir: WORKING_DIR,
          userPrompt: USER_PROMPT,
        }) as MakerSessionCreateOpts,
      buildDeps: (): ApplyDeps => ({
        readPersistedSession: async () => ({
          workspaceKind: 'meka',
          mekaProjectId: 'saga2',
          mekaRoleId: 'general-development',
          mekaRole: 'programmer',
        }),
        resolveRuntimeConfig: async () => {
          throw new Error('runtime boom');
        },
      }),
      absentKeys: ['workspaceKind', 'mekaProjectId', 'mekaRoleId', 'mekaRole'],
    },
    {
      name: 'bootstrap snapshot materialization throws',
      message: '[INVALID_PARAMS] Meka native Skill snapshot failed: snapshot boom',
      buildOpts: () => baseOpts({ userPrompt: USER_PROMPT }),
      buildDeps: (): ApplyDeps => ({
        resolveRuntimeConfig: async () => runtime(),
        materializeSkillSnapshot: async () => {
          throw new Error('snapshot boom');
        },
      }),
      absentKeys: [],
    },
    {
      name: 'frozen short-circuit snapshot materialization throws (pre-refactor wrote patches and prompts first)',
      message: '[INVALID_PARAMS] Meka native Skill snapshot failed: snapshot boom',
      buildOpts: () =>
        baseOpts({
          userPrompt: RESUMED_USER_PROMPT,
          vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
        }),
      buildDeps: (): ApplyDeps => ({
        materializeSkillSnapshot: async () => {
          throw new Error('snapshot boom');
        },
      }),
      absentKeys: [],
      assertExtra: (opts: MakerSessionCreateOpts) => {
        expect(opts.userPrompt).toBe(RESUMED_USER_PROMPT);
        expect(opts.vendorOptions).toStrictEqual({ source: 'meka', mekaRuntimeResolved: true });
      },
    },
  ])(
    'leaves create opts untouched when Meka injection throws ($name)',
    async ({ buildOpts, buildDeps, message, absentKeys, assertExtra }) => {
      const opts = buildOpts();
      const keysBefore = Object.keys(opts);
      const vendorOptionsBefore = opts.vendorOptions;
      const vendorOptionsKeysBefore = Object.keys(opts.vendorOptions ?? {});
      const optsJsonBefore = JSON.stringify(opts);
      const deps = buildDeps();

      const error = (await applyMekaRuntimeConfig(opts, deps).catch(
        (thrown: unknown) => thrown,
      )) as Error & { code?: unknown };

      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe('INVALID_PARAMS');
      expect(error.message).toBe(message);
      expect(Object.keys(opts)).toEqual(keysBefore);
      expect(JSON.stringify(opts)).toBe(optsJsonBefore);
      expect(opts.vendorOptions).toBe(vendorOptionsBefore);
      expect(Object.keys(opts.vendorOptions ?? {})).toEqual(vendorOptionsKeysBefore);
      for (const key of absentKeys) {
        expect(Object.prototype.hasOwnProperty.call(opts, key)).toBe(false);
      }
      assertExtra?.(opts);
    },
  );
});

const REFERENCE_BODY_MARKER = 'REFERENCE-BODY-MUST-NOT-BE-INLINED-8f3a1';
const PROJECT_REFERENCES: readonly MekaProjectReference[] = [
  {
    scope: '',
    path: 'C:/Workspace/saga2/saga2_project/AGENTS.md',
    description: '项目 Agent 入口，说明四个 P4 目录结构与规则索引。',
    itemType: 'agents-md',
  },
  {
    scope: 'saga2_design',
    path: 'C:/Workspace/saga2/saga2_project/saga2_design/AGENTS.md',
    description: 'Design knowledge base entry with the mandatory onboarding protocol.',
    itemType: 'agents-md',
  },
  {
    scope: 'saga2_json/tables',
    path: 'C:/Workspace/saga2/saga2_project/saga2_json/tables/rule.md',
    description: '表结构校验规则（作用范围仅覆盖 saga2_json/tables 及其子目录）。',
    itemType: 'rule',
  },
];

const PROJECT_REFERENCES_CLOSING_MARKER = mekaProjectReferencesPrompt(
  PROJECT_REFERENCES,
)!.split('\n').at(-1)!;

describe('meka project references segment (order 65)', () => {
  it('appends the reference segment verbatim for a non-empty reference set', async () => {
    const opts = baseOpts({ userPrompt: USER_PROMPT });
    const referencesWithBody = PROJECT_REFERENCES.map((reference) => ({
      ...reference,
      body: REFERENCE_BODY_MARKER,
    }));

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () =>
        runtime({ projectReferences: referencesWithBody }),
      ),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    const section = mekaProjectReferencesPrompt(PROJECT_REFERENCES);
    expect(section).not.toBeNull();
    expect(opts.userPrompt).toContain(section!);
    expect(opts.userPrompt).toBe(
      expectedPrompt([
        mekaSubmitIntentPrompt(),
        roleContextSection('general-development', '通用开发'),
        section!,
        NON_COMBAT_ROLE_PROMPT,
        USER_PROMPT,
      ]),
    );
    const lines = section!.split('\n');
    expect(lines).toHaveLength(6 + PROJECT_REFERENCES.length);
    expect(lines[0]).toBe(MEKA_PROJECT_REFERENCES_MARKER);
    expect(lines.at(-1)).toBe('[/MEKA_PROJECT_REFERENCES]');
    expect(section!.endsWith('\n')).toBe(false);
    expect(lines.slice(4, 4 + PROJECT_REFERENCES.length)).toEqual([
      `- (项目根) | ${PROJECT_REFERENCES[0]!.path} | ${PROJECT_REFERENCES[0]!.description}`,
      `- ${PROJECT_REFERENCES[1]!.scope} | ${PROJECT_REFERENCES[1]!.path} | ${PROJECT_REFERENCES[1]!.description}`,
      `- ${PROJECT_REFERENCES[2]!.scope} | ${PROJECT_REFERENCES[2]!.path} | ${PROJECT_REFERENCES[2]!.description}`,
    ]);
  });

  it('pins the segment prose body as a contract, so any wording change must update this test too', () => {
    const sectionLines = mekaProjectReferencesPrompt(PROJECT_REFERENCES)!.split('\n');
    const pinnedOpeningProse = [
      '[MEKA_PROJECT_REFERENCES]',
      '项目参考文件按作用范围列出。当你的工作涉及某个作用范围内（该目录及其子目录）的内容时，',
      '必须先用原生文件读取工具（read）完整读取该范围内列出的文件，再动手；不要凭记忆、缓存或旧版内容替代。',
      '每条格式：作用范围 | 绝对路径 | 用途',
    ];
    const pinnedClosingProse = [
      '不要读取、枚举或发现本清单未列出的 AGENTS.md / .cursorrules / rules.md；技能正文（SKILL.md）按技能目录正常按需读取；不要根据项目根目录二次拼接或猜测其它路径。',
      '[/MEKA_PROJECT_REFERENCES]',
    ];

    expect(sectionLines.slice(0, 4)).toEqual(pinnedOpeningProse);
    expect(sectionLines.slice(-2)).toEqual(pinnedClosingProse);
    expect(sectionLines).toHaveLength(4 + PROJECT_REFERENCES.length + 2);
  });

  it('places the reference segment after the role context and before the role prompt', async () => {
    const opts = baseOpts({ userPrompt: USER_PROMPT });

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime({ projectReferences: PROJECT_REFERENCES })),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    const prompt = opts.userPrompt ?? '';
    const roleContextIndex = prompt.indexOf('[MEKA_ROLE_CONTEXT]');
    const referencesIndex = prompt.indexOf(MEKA_PROJECT_REFERENCES_MARKER);
    const rolePromptIndex = prompt.indexOf(NON_COMBAT_ROLE_PROMPT);
    const userPromptIndex = prompt.indexOf(USER_PROMPT);

    for (const index of [roleContextIndex, referencesIndex, rolePromptIndex, userPromptIndex]) {
      expect(index).toBeGreaterThanOrEqual(0);
    }
    expect(roleContextIndex).toBeLessThan(referencesIndex);
    expect(referencesIndex).toBeLessThan(rolePromptIndex);
    expect(rolePromptIndex).toBeLessThan(userPromptIndex);
    expect(prompt.split(MEKA_PROJECT_REFERENCES_MARKER).length - 1).toBe(1);
  });

  it('does not render the segment at all for an empty reference set', async () => {
    const opts = baseOpts({ userPrompt: USER_PROMPT });

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime({ projectReferences: [] })),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    expect(mekaProjectReferencesPrompt([])).toBeNull();
    expect(opts.userPrompt).not.toContain(MEKA_PROJECT_REFERENCES_MARKER);
    expect(opts.userPrompt).not.toContain(PROJECT_REFERENCES_CLOSING_MARKER);
    expect(opts.userPrompt).toBe(
      expectedPrompt([
        mekaSubmitIntentPrompt(),
        roleContextSection('general-development', '通用开发'),
        NON_COMBAT_ROLE_PROMPT,
        USER_PROMPT,
      ]),
    );
  });

  it('renders the project root label for an empty scope instead of an empty field', async () => {
    const references: readonly MekaProjectReference[] = [
      {
        scope: '',
        path: 'C:/Workspace/saga2/saga2_project/AGENTS.md',
        description: '项目根入口。',
        itemType: 'agents-md',
      },
    ];

    const section = mekaProjectReferencesPrompt(references);
    expect(section).not.toBeNull();
    expect(section).toContain('- (项目根) | C:/Workspace/saga2/saga2_project/AGENTS.md | 项目根入口。');

    const opts = baseOpts({ userPrompt: USER_PROMPT });
    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime({ projectReferences: references })),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });
    expect(opts.userPrompt).toContain('(项目根)');
  });

  it('renders references in input order and never reorders or de-duplicates them', async () => {
    const shuffled: readonly MekaProjectReference[] = [
      PROJECT_REFERENCES[2]!,
      PROJECT_REFERENCES[0]!,
      PROJECT_REFERENCES[1]!,
      PROJECT_REFERENCES[2]!,
    ];

    const section = mekaProjectReferencesPrompt(shuffled);
    expect(section).not.toBeNull();
    const lines = section!.split('\n');
    expect(lines).toHaveLength(6 + shuffled.length);
    expect(lines.slice(4, 4 + shuffled.length)).toEqual(
      shuffled.map(
        (reference) =>
          `- ${reference.scope === '' ? '(项目根)' : reference.scope} | ${reference.path} | ${reference.description}`,
      ),
    );
    expect(lines[4]).toBe(lines[7]);

    const opts = baseOpts({ userPrompt: USER_PROMPT });
    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime({ projectReferences: shuffled })),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });
    expect(opts.userPrompt).toContain(section!);
  });

  it('never inlines the referenced file bodies', async () => {
    const opts = baseOpts({ userPrompt: USER_PROMPT });
    const referencesWithBody = PROJECT_REFERENCES.map((reference) => ({
      ...reference,
      body: REFERENCE_BODY_MARKER,
    }));

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () =>
        runtime({ projectReferences: referencesWithBody }),
      ),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    expect(opts.userPrompt).toContain(MEKA_PROJECT_REFERENCES_MARKER);
    expect(opts.userPrompt).not.toContain(REFERENCE_BODY_MARKER);
    const section = mekaProjectReferencesPrompt(PROJECT_REFERENCES) ?? '';
    for (const line of section.split('\n').filter((entry) => entry.startsWith('- '))) {
      expect(line.split(' | ')).toHaveLength(3);
    }
  });

  it('pins the order table and keeps the frozen 60/65/70 slots in place', () => {
    expect(MEKA_PROMPT_SEGMENT_ORDER).toEqual({
      'meka.submit-intent': 55,
      'meka.role-context': 60,
      'meka.project-references': 65,
      'meka.role-prompt': 70,
      'meka.session-prompt': 75,
    });
    const orders = Object.values(MEKA_PROMPT_SEGMENT_ORDER);
    expect(orders).toEqual([...orders].sort((left, right) => left - right));
    expect(new Set(orders).size).toBe(orders.length);
    expect(orders.indexOf(65)).toBe(orders.indexOf(60) + 1);
    expect(orders.indexOf(65)).toBe(orders.indexOf(70) - 1);
    expect(orders.indexOf(55)).toBe(orders.indexOf(60) - 1);
    expect(orders.indexOf(75)).toBe(orders.indexOf(70) + 1);
  });

  it('never injects the reference segment on the frozen/resume short-circuit', async () => {
    const opts = baseOpts({
      userPrompt: RESUMED_USER_PROMPT,
      vendorOptions: { source: 'meka', mekaRuntimeResolved: true },
    });
    const resolveRuntimeConfig = vi.fn();

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig,
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    expect(resolveRuntimeConfig).not.toHaveBeenCalled();
    expect(opts.userPrompt).not.toContain(MEKA_SUBMIT_INTENT_MARKER);
    expect(opts.userPrompt).not.toContain(MEKA_PROJECT_REFERENCES_MARKER);
    expect(opts.userPrompt).not.toContain(PROJECT_REFERENCES_CLOSING_MARKER);
    expect(opts.userPrompt).not.toContain('[MEKA_ROLE_CONTEXT]');
    expect(opts.userPrompt).not.toContain(NON_COMBAT_ROLE_PROMPT);
    expect(opts.userPrompt).toBe(RESUMED_USER_PROMPT);
  });
});

describe('meka submit-intent segment (order 55)', () => {
  it('injects and pins the native Meka submit instructions for a new session', async () => {
    const opts = baseOpts({ userPrompt: USER_PROMPT });

    await applyMekaRuntimeConfig(opts, {
      resolveRuntimeConfig: vi.fn(async () => runtime()),
      materializeSkillSnapshot: vi.fn(async () => nonCombatSnapshot()),
    });

    const prompt = opts.userPrompt ?? '';
    const section = mekaSubmitIntentPrompt();
    expect(prompt).toContain(section);
    expect(section.split('\n')).toEqual([
      '[MEKA_SUBMIT_INTENT]',
      '用户要求提交、发评审、发 MR、推送或入库时，直接调用宿主工具 meka_submit_open。按需传本轮实际修改的文件路径 touchedFiles，以及 ticketHint、reviewersHint、brief、summary 或 analysis。',
      '宿主会读取工作区事实和预填提交卡。不要先跑 p4_status 或 git_status 搬运改动 JSON，也不要用 ask_user_question 逐项询问卡片字段。',
      'meka_submit_open 返回后停下，交给用户在宿主原生一屏提交卡核对并确认。需要查看进度或回执时只调用 meka_submit_status，无需轮询。',
      '用户点击「让 Agent 帮忙」交棒后，按当前 runId 和 revision 调用 meka_submit_update 写入建议。建议完成后带 resumeToUser: true 交回用户。',
      '提交确认和执行由用户在宿主上触发。不得替用户确认或执行，不得改走 CLI、p4_submit、git.submit 或旧插件流程。宿主入口不可用时如实告知用户。',
      '[/MEKA_SUBMIT_INTENT]',
    ]);
    expect(prompt.split(MEKA_SUBMIT_INTENT_MARKER).length - 1).toBe(1);
    const submitIntentIndex = prompt.indexOf(MEKA_SUBMIT_INTENT_MARKER);
    expect(submitIntentIndex).toBeGreaterThan(-1);
    expect(submitIntentIndex).toBeLessThan(prompt.indexOf('[MEKA_ROLE_CONTEXT]'));
  });
});
