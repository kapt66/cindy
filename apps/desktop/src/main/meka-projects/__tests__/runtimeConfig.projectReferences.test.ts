import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const desktopRoot = path.resolve(__dirname, '../../../..');

const environment = vi.hoisted(() => ({
  p4RootPath: null as string | null,
  userData: '',
  projects: {} as Record<string, { id: string; path: string; is_builtin: number }>,
  roles: {} as Record<
    string,
    { id: string; project_id: string; is_builtin: number; file_path: string }
  >,
}));

const projectConfigOverride = vi.hoisted(() => ({ file: null as unknown }));

const logging = vi.hoisted(() => ({ warnings: [] as Array<{ message: string; meta?: unknown }> }));

const resource = vi.hoisted(() => ({
  seamRolesRoot: null as string | null,
  seamSkillsRoot: null as string | null,
}));

vi.mock('../resourcePaths.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../resourcePaths.js')>();
  return {
    ...actual,
    bundledMekaRolesRoot: () => resource.seamRolesRoot ?? actual.bundledMekaRolesRoot(),
    bundledMekaSkillsRoot: () => resource.seamSkillsRoot ?? actual.bundledMekaSkillsRoot(),
  };
});

vi.mock('../../logger.js', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn((message: string, meta?: unknown) => {
      logging.warnings.push({ message, meta });
    }),
    error: vi.fn(),
  }),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => desktopRoot,
    getPath: (name: string) => (name === 'userData' ? environment.userData : desktopRoot),
  },
}));

vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({
    queryOne: async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM meka_projects')) return environment.projects[String(params[0])];
      if (sql.includes('FROM meka_roles')) return environment.roles[String(params[0])];
      return undefined;
    },
  }),
}));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaP4SettingsService: () => ({
    get: async () => ({
      p4RootPath: environment.p4RootPath,
      subfolders: [],
      extraDirs: [],
    }),
  }),
}));

vi.mock('../projectConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../projectConfig.js')>();
  return {
    ...actual,
    readEffectiveProjectConfig: async (
      locator: Parameters<typeof actual.readEffectiveProjectConfig>[0],
    ) =>
      projectConfigOverride.file ?? (await actual.readEffectiveProjectConfig(locator)),
  };
});

import type {
  MekaProjectFile,
  MekaProjectMetadataConfigItem,
  MekaProjectMetadataItemType,
} from '../../../shared/meka-projects.js';
import {
  listBundledSkills,
  resolveMekaPlatformRuntimeSkills,
  resolveMekaRuntimeConfig,
} from '../runtimeConfig.js';

const temporaryRoots: string[] = [];

async function makeRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  environment.p4RootPath = null;
  environment.userData = '';
  environment.projects = {};
  environment.roles = {};
  projectConfigOverride.file = null;
  logging.warnings.length = 0;
  resource.seamRolesRoot = null;
  resource.seamSkillsRoot = null;
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function projectFile(root: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    projectId: 'saga2',
    basic: {
      name: 'saga2',
      displayName: 'SAGA2',
      path: root,
      disciplines: ['通用'],
      domains: [],
    },
    metadata: [],
    ...overrides,
  };
}

async function writeProject(root: string, file: Record<string, unknown>): Promise<void> {
  await mkdir(path.join(root, '.meka'), { recursive: true });
  await writeFile(
    path.join(root, '.meka', 'project.json'),
    `${JSON.stringify(file, null, 2)}\n`,
    'utf8',
  );
}

async function writeText(root: string, relativePath: string, content: string): Promise<string> {
  const absolute = path.join(root, ...relativePath.split('/'));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content, 'utf8');
  return absolute;
}

function useSaga2(): void {
  environment.projects = { saga2: { id: 'saga2', path: 'saga2', is_builtin: 1 } };
  environment.roles = {
    'saga2-default-role': {
      id: 'saga2-default-role',
      project_id: 'saga2',
      is_builtin: 1,
      file_path: 'meka/roles/saga2-default-role.json',
    },
  };
}

function useCustomProject(root: string, projectId = 'demo'): void {
  environment.projects = { [projectId]: { id: projectId, path: root, is_builtin: 0 } };
  environment.roles = {
    [`${projectId}-role`]: {
      id: `${projectId}-role`,
      project_id: projectId,
      is_builtin: 0,
      file_path: `meka-roles/${projectId}-role.json`,
    },
  };
}

async function useCustomRole(
  root: string,
  role: Record<string, unknown> & { id: string },
): Promise<void> {
  environment.userData = path.join(root, 'user-data');
  await mkdir(path.join(environment.userData, 'meka-roles'), { recursive: true });
  await writeFile(
    path.join(environment.userData, 'meka-roles', `${role.id}.json`),
    `${JSON.stringify({ schemaVersion: 1, projectId: 'saga2', ...role }, null, 2)}\n`,
    'utf8',
  );
  environment.roles[role.id] = {
    id: role.id,
    project_id: 'saga2',
    is_builtin: 0,
    file_path: `meka-roles/${role.id}.json`,
  };
}

async function catalogIds(): Promise<string[]> {
  return [...(await listBundledSkills()).keys()].sort();
}

function metadataEntry(
  overrides: Partial<MekaProjectMetadataConfigItem> & { sourcePath: string },
): MekaProjectMetadataConfigItem {
  return {
    itemType: 'agents-md',
    enabled: true,
    contentFingerprint: 'sha256:fixture',
    ...overrides,
  };
}

describe('Meka runtime project references (progressive disclosure)', () => {
  it('delivers every enabled project document as an address plus a bounded description', async () => {
    const root = await makeRoot('cindy-meka-refs-');
    useSaga2();
    environment.p4RootPath = root;

    await writeText(
      root,
      'saga2_design/AGENTS.md',
      '# AI 初次接入治理规则\n\n策划知识库写入前必须先确认授权范围，不得凭记忆改写规范正文。\n',
    );
    await writeText(root, 'saga2_design/planning/AGENTS.md', '# 规划入口\n\n规划目录规范正文。\n');
    await writeText(root, 'docs/.cursorrules', '只在 docs 目录生效。\n');
    await writeText(root, 'tools/AGENTS.md', '工具目录规则。\n');

    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({
            sourcePath: 'saga2_design/AGENTS.md',
            name: 'AGENTS.md',
            displayName: '策划库Agent入口',
            description: '策划知识库 Agent 入口。',
            subProjectPath: 'saga2_design',
          }),
          metadataEntry({
            sourcePath: 'saga2_design/planning/AGENTS.md',
            name: 'AGENTS.md',
            displayName: '策划库规划入口',
            subProjectPath: 'saga2_design',
          }),
          metadataEntry({
            sourcePath: 'docs/.cursorrules',
            itemType: 'rule',
            name: 'docs-rules',
          }),
          metadataEntry({ sourcePath: 'tools/AGENTS.md' }),
          metadataEntry({
            sourcePath: 'saga2_design/CLAUDE.md',
            name: 'CLAUDE.md',
            enabled: false,
          }),
          metadataEntry({ sourcePath: 'saga2_unity/AGENTS.md', name: 'AGENTS.md' }),
        ],
        roleDefaults: {
          promptFramework: '# Project framework',
          rules: [{ id: 'project-rule', text: '# Project default rule', enabled: true }],
          skills: ['platform-capabilities'],
          mcp: [{ id: 'project-agent', providerId: 'project-agent', enabled: true }],
        },
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

    expect(resolved.projectReferences).toEqual([
      {
        scope: 'docs',
        path: path.join(root, 'docs', '.cursorrules'),
        description: 'docs-rules',
        itemType: 'rule',
      },
      {
        scope: 'saga2_design',
        path: path.join(root, 'saga2_design', 'AGENTS.md'),
        description: '策划知识库 Agent 入口。',
        itemType: 'agents-md',
      },
      {
        scope: 'saga2_design',
        path: path.join(root, 'saga2_design', 'planning', 'AGENTS.md'),
        description: '策划库规划入口',
        itemType: 'agents-md',
      },
      {
        scope: 'tools',
        path: path.join(root, 'tools', 'AGENTS.md'),
        description: 'tools/AGENTS.md',
        itemType: 'agents-md',
      },
    ]);

    for (const reference of resolved.projectReferences) {
      expect(path.isAbsolute(reference.path)).toBe(true);
      expect(typeof (await readFile(reference.path, 'utf8'))).toBe('string');
    }
    const referencePaths = resolved.projectReferences.map((reference) => reference.path);
    expect(referencePaths).not.toContain(path.join(root, 'saga2_design', 'CLAUDE.md'));
    expect(referencePaths).not.toContain(path.join(root, 'saga2_unity', 'AGENTS.md'));

    expect(resolved.promptText).toContain('# Project framework');
    expect(resolved.promptText).not.toContain('AI 初次接入治理规则');
    expect(resolved.promptText).not.toContain('不得凭记忆改写规范正文');
    expect(resolved.promptText).not.toContain('策划知识库 Agent 入口');
    expect(resolved.promptText).not.toContain('策划库规划入口');
    expect(resolved.promptText).not.toContain('规划目录规范正文');
    expect(resolved.promptText).not.toContain('只在 docs 目录生效');
    expect(resolved.promptText).not.toContain('工具目录规则');
  });

  it('normalizes every scope variant through the range declaration, not through the file location', async () => {
    const root = await makeRoot('cindy-meka-scope-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(root, 'design/AGENTS.md', '根作用范围。\n');
    await writeText(root, 'design/nested/AGENTS.md', '显式相对目录。\n');
    await writeText(root, 'design/b/AGENTS.md', '反斜杠分隔符。\n');
    await writeText(root, 'design/a/AGENTS.md', '尾随斜杠。\n');
    await writeText(root, 'docs/AGENTS.md', '无声明。\n');

    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({ sourcePath: 'design/AGENTS.md', subProjectPath: '.' }),
          metadataEntry({ sourcePath: 'design/a/AGENTS.md', subProjectPath: 'a/' }),
          metadataEntry({ sourcePath: 'design/nested/AGENTS.md', subProjectPath: '' }),
          metadataEntry({ sourcePath: 'docs/AGENTS.md' }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    const byPath = new Map(
      resolved.projectReferences.map((reference) => [reference.path, reference.scope]),
    );

    expect(byPath.get(path.join(root, 'design', 'AGENTS.md'))).toBe('');
    expect(byPath.get(path.join(root, 'design', 'a', 'AGENTS.md'))).toBe('a');
    expect(byPath.get(path.join(root, 'design', 'nested', 'AGENTS.md'))).toBe('design/nested');
    expect(byPath.get(path.join(root, 'docs', 'AGENTS.md'))).toBe('docs');

    projectConfigOverride.file = {
      schemaVersion: 1,
      projectId: 'saga2',
      basic: { displayName: 'SAGA2', path: root, disciplines: [], domains: [] },
      metadata: [
        metadataEntry({ sourcePath: 'design/nested/AGENTS.md', subProjectPath: './x' }),
        metadataEntry({ sourcePath: 'design/b/AGENTS.md', subProjectPath: 'a\\b' }),
      ],
    } satisfies MekaProjectFile;

    const unnormalized = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    expect(
      unnormalized.projectReferences.map((reference) => [reference.scope, reference.path]),
    ).toEqual([
      ['a/b', path.join(root, 'design', 'b', 'AGENTS.md')],
      ['x', path.join(root, 'design', 'nested', 'AGENTS.md')],
    ]);
  });

  it('rejects a non-canonical scope declaration written into a real project file', async () => {
    const root = await makeRoot('cindy-meka-scope-reject-');
    useCustomProject(root);
    await writeProject(
      root,
      projectFile(root, {
        projectId: 'demo',
        metadata: [metadataEntry({ sourcePath: 'design/AGENTS.md', subProjectPath: './x' })],
      }),
    );

    await expect(resolveMekaRuntimeConfig('demo', 'demo-role')).rejects.toThrow(
      /subProjectPath must be a canonical relative POSIX path/,
    );
  });

  it('bounds the description to 300 code points without splitting a surrogate pair', async () => {
    const root = await makeRoot('cindy-meka-description-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(root, 'docs/AGENTS.md', '正文。\n');
    await writeText(root, 'docs/RULES.md', '正文。\n');

    const longDescription = '🙂'.repeat(320);
    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({ sourcePath: 'docs/AGENTS.md', description: longDescription }),
          metadataEntry({
            sourcePath: 'docs/RULES.md',
            itemType: 'rule',
            description: '  多行\n描述\t被折叠  ',
          }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    const bounded = resolved.projectReferences.find((reference) =>
      reference.path.endsWith('AGENTS.md'),
    );
    const collapsed = resolved.projectReferences.find((reference) =>
      reference.path.endsWith('RULES.md'),
    );

    expect(bounded).toBeDefined();
    const characters = Array.from(bounded!.description);
    expect(characters).toHaveLength(300);
    expect(bounded!.description.endsWith('...')).toBe(true);
    expect(characters.slice(0, -3).every((character) => character === '🙂')).toBe(true);

    expect(collapsed!.description).toBe('多行 描述 被折叠');
  });

  it('sorts references by scope then path deterministically, independent of the metadata order', async () => {
    const root = await makeRoot('cindy-meka-order-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(root, 'AGENTS.md', '项目根。\n');
    await writeText(root, 'saga2_design/AGENTS.md', '策划库。\n');
    await writeText(root, 'saga2_design/planning/AGENTS.md', '规划。\n');
    await writeText(root, 'docs/.cursorrules', '文档规则。\n');

    const entries = [
      metadataEntry({ sourcePath: 'saga2_design/planning/AGENTS.md', name: 'planning' }),
      metadataEntry({ sourcePath: 'docs/.cursorrules', itemType: 'rule', name: 'docs-rules' }),
      metadataEntry({ sourcePath: 'AGENTS.md', name: 'root-agents' }),
      metadataEntry({ sourcePath: 'saga2_design/AGENTS.md', name: 'design-agents' }),
    ];

    await writeProject(root, projectFile(root, { metadata: entries }));
    const forward = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    await writeProject(root, projectFile(root, { metadata: [...entries].reverse() }));
    const reversed = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

    const expected = [
      ['', 'AGENTS.md'],
      ['docs', 'docs/.cursorrules'],
      ['saga2_design', 'saga2_design/AGENTS.md'],
      ['saga2_design/planning', 'saga2_design/planning/AGENTS.md'],
    ];
    const shape = (references: readonly { scope: string; path: string }[]) =>
      references.map((reference) => [
        reference.scope,
        path.relative(root, reference.path).split(path.sep).join('/'),
      ]);
    expect(shape(forward.projectReferences)).toEqual(expected);
    expect(shape(reversed.projectReferences)).toEqual(expected);
    expect(reversed.projectReferences).toEqual(forward.projectReferences);
    expect(forward.projectReferences[0]!.scope).toBe('');
  });

  it('computes the scope against the item own root for additional-root metadata', async () => {
    const root = await makeRoot('cindy-meka-rootpath-project-');
    const extra = await makeRoot('cindy-meka-rootpath-extra-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(extra, 'docs/AGENTS.md', '附加根规范。\n');
    await writeText(extra, 'sub/RULES.md', '附加根子目录规则。\n');

    await writeProject(
      root,
      projectFile(root, {
        basic: {
          name: 'saga2',
          displayName: 'SAGA2',
          path: root,
          disciplines: ['通用'],
          domains: [],
          additionalPaths: [extra],
        },
        metadata: [
          metadataEntry({ rootPath: extra, sourcePath: 'docs/AGENTS.md', subProjectPath: 'docs' }),
          metadataEntry({ rootPath: extra, sourcePath: 'sub/RULES.md', itemType: 'rule' }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    expect(resolved.projectReferences).toEqual([
      {
        scope: 'docs',
        path: path.join(extra, 'docs', 'AGENTS.md'),
        description: 'docs/AGENTS.md',
        itemType: 'agents-md',
      },
      {
        scope: 'sub',
        path: path.join(extra, 'sub', 'RULES.md'),
        description: 'sub/RULES.md',
        itemType: 'rule',
      },
    ]);
    for (const reference of resolved.projectReferences) {
      expect(typeof (await readFile(reference.path, 'utf8'))).toBe('string');
    }
  });

  it('warns and skips metadata selected only by includeAllProjectMetadata when one file is unparsable', async () => {
    const root = await makeRoot('cindy-meka-tolerant-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(
      root,
      'broken/SKILL.md',
      '---\nname: "unterminated\nbroken: [1, 2\n---\n# Broken skill\n',
    );
    await writeText(root, 'broken/.mcp.json', '{ not json at all');
    await writeText(root, 'good/SKILL.md', '# Good skill\n\n可用技能。\n');
    await writeText(
      root,
      'good/mcp.json',
      `${JSON.stringify({ mcpServers: { 'good-router': { command: 'node', args: ['mcp.js'] } } })}\n`,
    );

    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({ sourcePath: 'broken/SKILL.md', itemType: 'skill', name: 'broken-skill' }),
          metadataEntry({ sourcePath: 'broken/.mcp.json', itemType: 'mcp', name: 'broken-mcp' }),
          metadataEntry({ sourcePath: 'good/SKILL.md', itemType: 'skill', name: 'good-skill' }),
          metadataEntry({ sourcePath: 'good/mcp.json', itemType: 'mcp', name: 'good-mcp' }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

    expect(resolved.skills.map((skill) => skill.id)).toContain('good-skill');
    expect(resolved.skills.map((skill) => skill.id)).not.toContain('broken-skill');
    expect(resolved.mcp.map((entry) => entry.id)).toContain('good-router');
    expect(resolved.projectReferences).toEqual([]);
  });

  it('keeps the author explicit selection fail-closed when the very same file is unparsable', async () => {
    const root = await makeRoot('cindy-meka-strict-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(root, 'broken/SKILL.md', '---\nname: "unterminated\nbroken: [1, 2\n---\n# B\n');
    await writeText(root, 'good/SKILL.md', '# Good skill\n');

    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({ sourcePath: 'broken/SKILL.md', itemType: 'skill', name: 'broken-skill' }),
          metadataEntry({ sourcePath: 'good/SKILL.md', itemType: 'skill', name: 'good-skill' }),
        ],
        roleDefaults: {
          projectMetadataSelection: [{ sourcePath: 'broken/SKILL.md', itemType: 'skill' }],
        },
      }),
    );

    await expect(resolveMekaRuntimeConfig('saga2', 'saga2-default-role')).rejects.toThrow(
      /invalid Meka Skill frontmatter for broken/,
    );
  });

  it('skips a metadata root that is no longer configured when the selection is only expanded', async () => {
    const root = await makeRoot('cindy-meka-root-guard-');
    const foreign = await makeRoot('cindy-meka-root-foreign-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(foreign, 'AGENTS.md', '外来根。\n');
    await writeText(root, 'docs/AGENTS.md', '允许根内的项。\n');

    await writeProject(
      root,
      projectFile(root, {
        metadata: [
          metadataEntry({ rootPath: foreign, sourcePath: 'AGENTS.md' }),
          metadataEntry({ sourcePath: 'docs/AGENTS.md' }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

    expect(resolved.projectReferences).toEqual([
      {
        scope: 'docs',
        path: path.join(root, 'docs', 'AGENTS.md'),
        description: 'docs/AGENTS.md',
        itemType: 'agents-md',
      },
    ]);
    expect(resolved.projectReferences.map((reference) => reference.path)).not.toContain(
      path.join(foreign, 'AGENTS.md'),
    );
    expect(
      logging.warnings.some((warning) => warning.message.includes('root is no longer configured')),
    ).toBe(true);
  });

  it('keeps the author explicit root selection fail-closed for the very same mismatch', async () => {
    const root = await makeRoot('cindy-meka-root-guard-explicit-');
    const foreign = await makeRoot('cindy-meka-root-foreign-explicit-');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(foreign, 'AGENTS.md', '外来根。\n');

    await writeProject(
      root,
      projectFile(root, {
        metadata: [metadataEntry({ rootPath: foreign, sourcePath: 'AGENTS.md' })],
        roleDefaults: {
          projectMetadataSelection: [
            { rootPath: foreign, sourcePath: 'AGENTS.md', itemType: 'agents-md' },
          ],
        },
      }),
    );

    await expect(resolveMekaRuntimeConfig('saga2', 'saga2-default-role')).rejects.toThrow(
      /Meka project metadata root is not configured/,
    );
    expect(
      logging.warnings.some((warning) => warning.message.includes('root is no longer configured')),
    ).toBe(false);
  });

  it('still rejects a .. escape for an expanded selection even when the item own root is allowed', async () => {
    const root = await makeRoot('cindy-meka-escape-derived-');
    const extra = path.join(root, 'extra');
    useSaga2();
    environment.p4RootPath = root;
    await writeText(root, 'extra/AGENTS.md', '附加根内的项。\n');
    await writeText(root, 'escaped.md', '附加根之外，但仍在项目根内。\n');

    projectConfigOverride.file = {
      schemaVersion: 1,
      projectId: 'saga2',
      basic: {
        displayName: 'SAGA2',
        path: root,
        disciplines: [],
        domains: [],
        additionalPaths: [extra],
      },
      metadata: [metadataEntry({ rootPath: extra, sourcePath: '../escaped.md' })],
    } satisfies MekaProjectFile;

    await expect(resolveMekaRuntimeConfig('saga2', 'saga2-default-role')).rejects.toThrow(
      /Meka project metadata escapes the project root: \.\.\/escaped\.md/,
    );
    expect(
      logging.warnings.some((warning) => warning.message.includes('root is no longer configured')),
    ).toBe(false);
  });

  it('rejects a selection that escapes the project root regardless of its source', async () => {
    const root = await makeRoot('cindy-meka-escape-');
    useCustomProject(root);
    await writeProject(
      root,
      projectFile(root, {
        projectId: 'demo',
        metadata: [metadataEntry({ sourcePath: '../escape.md' })],
      }),
    );

    await expect(resolveMekaRuntimeConfig('demo', 'demo-role')).rejects.toThrow(
      /sourcePath must be a canonical relative POSIX path/,
    );

    const sagaRoot = await makeRoot('cindy-meka-escape-runtime-');
    useSaga2();
    environment.p4RootPath = sagaRoot;
    projectConfigOverride.file = {
      schemaVersion: 1,
      projectId: 'saga2',
      basic: { displayName: 'SAGA2', path: sagaRoot, disciplines: [], domains: [] },
      metadata: [metadataEntry({ sourcePath: '../escape.md' })],
    } satisfies MekaProjectFile;

    await expect(resolveMekaRuntimeConfig('saga2', 'saga2-default-role')).rejects.toThrow(
      /escapes the project root/,
    );
  });

  it('rejects an unknown itemType whether it comes from the project scan or from a role manifest', async () => {
    const root = await makeRoot('cindy-meka-itemtype-');
    useCustomProject(root);
    await writeProject(
      root,
      projectFile(root, {
        projectId: 'demo',
        metadata: [
          metadataEntry({
            sourcePath: 'docs/AGENTS.md',
            itemType: 'bogus' as MekaProjectMetadataItemType,
          }),
        ],
      }),
    );
    await expect(resolveMekaRuntimeConfig('demo', 'demo-role')).rejects.toThrow(
      /unsupported project metadata item type/,
    );

    const sagaRoot = await makeRoot('cindy-meka-itemtype-role-');
    useSaga2();
    environment.p4RootPath = sagaRoot;
    await writeProject(sagaRoot, projectFile(sagaRoot, { metadata: [] }));
    await useCustomRole(sagaRoot, {
      id: 'bogus-type-role',
      name: 'bogus-type-role',
      displayName: 'Bogus type role',
      prompt: 'bogus type role prompt',
      rules: [],
      skills: [],
      promptFragments: [],
      mcp: [],
      projectMetadataSelection: [
        { sourcePath: 'docs/AGENTS.md', itemType: 'bogus', enabled: true },
      ],
    });
    await expect(resolveMekaRuntimeConfig('saga2', 'bogus-type-role')).rejects.toThrow(
      /unsupported Meka project metadata type: bogus/,
    );
  });

  it('expands the whole bundled catalog for includeAllBundledSkills and excludes a single explicit id', async () => {
    const root = await makeRoot('cindy-meka-catalog-');
    useSaga2();
    const catalog = await catalogIds();
    expect(catalog).toEqual(['meka-submit-flow', 'platform-capabilities']);

    await useCustomRole(root, {
      id: 'catalog-role',
      name: 'catalog-role',
      displayName: 'Catalog role',
      prompt: 'catalog role prompt',
      rules: [],
      skills: [],
      promptFragments: [],
      mcp: [],
      includeAllBundledSkills: true,
    });

    const expanded = await resolveMekaRuntimeConfig('saga2', 'catalog-role');
    expect(expanded.skills.map((skill) => skill.id).sort()).toEqual(catalog);

    const excludedId = 'platform-capabilities';
    expect(catalog).toContain(excludedId);
    await useCustomRole(root, {
      id: 'excluding-role',
      name: 'excluding-role',
      displayName: 'Excluding role',
      prompt: 'excluding role prompt',
      rules: [],
      skills: [{ skillId: excludedId, enabled: false }],
      promptFragments: [],
      mcp: [],
      includeAllBundledSkills: true,
    });

    const excluded = await resolveMekaRuntimeConfig('saga2', 'excluding-role');
    expect(excluded.skills.map((skill) => skill.id).sort()).toEqual(
      catalog.filter((id) => id !== excludedId),
    );
    expect(excluded.skills.map((skill) => skill.id)).not.toContain(excludedId);
  });

  it('merges project role defaults underneath the bundled catalog and lets the role override by id', async () => {
    const root = await makeRoot('cindy-meka-catalog-defaults-');
    useSaga2();
    environment.p4RootPath = root;
    const catalog = await catalogIds();

    await writeProject(
      root,
      projectFile(root, {
        metadata: [],
        roleDefaults: {
          promptFramework: '# Project framework',
          skills: ['platform-capabilities'],
          mcp: [{ id: 'project-agent', providerId: 'project-agent', enabled: true }],
        },
      }),
    );
    await useCustomRole(root, {
      id: 'defaults-role',
      name: 'defaults-role',
      displayName: 'Defaults role',
      prompt: 'defaults role prompt',
      rules: [],
      skills: [{ skillId: 'platform-capabilities', enabled: false }],
      promptFragments: [],
      mcp: [],
      useProjectDefaults: true,
      includeAllBundledSkills: true,
    });

    const resolved = await resolveMekaRuntimeConfig('saga2', 'defaults-role');
    expect(resolved.promptText).toContain('# Project framework');
    expect(resolved.promptText).toContain('defaults role prompt');
    expect(resolved.mcp.map((entry) => entry.id)).toEqual(['project-agent']);
    expect(resolved.skills.map((skill) => skill.id)).not.toContain('platform-capabilities');
    expect(resolved.skills.map((skill) => skill.id).sort()).toEqual(
      catalog.filter((id) => id !== 'platform-capabilities'),
    );
  });

  it('marks only switch-derived Skills as derivedOnly and keeps author selections fail-closed', async () => {
    const root = await makeRoot('cindy-meka-derived-flag-');
    useSaga2();
    environment.p4RootPath = root;
    const catalog = await catalogIds();
    await writeText(root, 'vendor/SKILL.md', '# Vendor skill\n\n第三方技能。\n');
    const metadata = [
      metadataEntry({ sourcePath: 'vendor/SKILL.md', itemType: 'skill', name: 'vendor-skill' }),
    ];

    await writeProject(
      root,
      projectFile(root, { metadata, roleDefaults: { skills: ['platform-capabilities'] } }),
    );
    const expanded = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    const expandedById = new Map(expanded.skills.map((skill) => [skill.id, skill]));

    expect(expandedById.get('vendor-skill')?.derivedOnly).toBe(true);
    expect(expanded.skills.map((skill) => skill.id).sort()).toEqual([...catalog, 'vendor-skill'].sort());
    expect(expandedById.get('platform-capabilities')?.derivedOnly).toBeUndefined();

    await writeProject(root, projectFile(root, { metadata }));
    const switchedOnly = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    expect(
      switchedOnly.skills.find((skill) => skill.id === 'platform-capabilities')?.derivedOnly,
    ).toBe(true);
    expect(switchedOnly.skills.map((skill) => skill.id).sort()).toEqual([
      'meka-submit-flow',
      'platform-capabilities',
      'vendor-skill',
    ]);

    await writeProject(
      root,
      projectFile(root, {
        metadata,
        roleDefaults: {
          projectMetadataSelection: [{ sourcePath: 'vendor/SKILL.md', itemType: 'skill' }],
        },
      }),
    );
    const explicit = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');
    const selected = explicit.skills.find((skill) => skill.id === 'vendor-skill');

    expect(selected).toBeDefined();
    expect(selected?.derivedOnly).toBeUndefined();
  });

  it('never writes the bundled catalog switch or any skill body into promptText', async () => {
    const root = await makeRoot('cindy-meka-catalog-prompt-');
    useSaga2();
    await useCustomRole(root, {
      id: 'prompt-role',
      name: 'prompt-role',
      displayName: 'Prompt role',
      prompt: 'prompt role body',
      rules: [],
      skills: [],
      promptFragments: [],
      mcp: [],
      includeAllBundledSkills: true,
    });

    const resolved = await resolveMekaRuntimeConfig('saga2', 'prompt-role');
    const catalog = await listBundledSkills();
    expect(resolved.skills.map((skill) => skill.id).sort()).toEqual([...catalog.keys()].sort());
    expect(resolved.promptText).toContain('prompt role body');
    expect(resolved.promptText).not.toContain('includeAllBundledSkills');
    for (const [id, entryPath] of catalog) {
      const body = (await readFile(entryPath, 'utf8')).trim();
      expect(body.length).toBeGreaterThan(0);
      expect(resolved.promptText).not.toContain(body);
      expect(resolved.promptText.includes(`\n# ${id}\n`)).toBe(false);
    }
    expect(resolved.projectReferences).toEqual([]);
  });
});

describe('Meka runtime tolerance for retired bundled role assets (T1/T4)', () => {
  function combatDevelopmentSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schemaVersion: 1,
      id: 'combat-development',
      projectId: 'saga2',
      name: 'combat-development',
      displayName: '战斗开发',
      policyProviderRefs: [],
      prompt: '# snapshot prompt',
      rules: [{ id: 'snapshot-rule', text: '# snapshot rule', enabled: true }],
      skills: [],
      promptFragments: [],
      mcp: [],
      projectMetadataSelection: [],
      useProjectDefaults: false,
      includeAllProjectMetadata: false,
      includeAllBundledSkills: false,
      ...overrides,
    };
  }

  function useCombatDevelopmentRow(): void {
    environment.roles['combat-development'] = {
      id: 'combat-development',
      project_id: 'saga2',
      is_builtin: 1,
      file_path: 'meka/roles/combat-development.json',
    };
  }

  it('skips a deleted non-platform skill selected by a project snapshot and keeps the rest (T1)', async () => {
    const root = await makeRoot('cindy-meka-t1-snapshot-');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;

    expect([...(await listBundledSkills()).keys()]).not.toContain('combat-skill-configuration');
    const platformSkills = await resolveMekaPlatformRuntimeSkills();
    expect(platformSkills.map((skill) => skill.id)).toEqual(['platform-capabilities', 'meka-submit-flow']);

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            skills: [
              { skillId: 'combat-skill-configuration', enabled: true },
              { skillId: 'platform-capabilities', enabled: true },
            ],
          }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'combat-development');

    expect(resolved).toMatchObject({ roleId: 'combat-development', roleDisplayName: '战斗开发' });
    expect(resolved.skills).toEqual(platformSkills.filter(skill => skill.id === 'platform-capabilities'));
    expect(
      logging.warnings.some(
        (warning) =>
          warning.message.includes('unknown bundled Meka skill') &&
          (warning.meta as { skillId?: string }).skillId === 'combat-skill-configuration',
      ),
    ).toBe(true);
  });

  it('still fails closed when the platform baseline skill cannot be resolved (T1 platform exception)', async () => {
    const root = await makeRoot('cindy-meka-t1-platform-');
    const emptyCatalog = await makeRoot('cindy-meka-t1-empty-catalog-');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;
    resource.seamSkillsRoot = emptyCatalog;
    expect([...(await listBundledSkills()).keys()]).toEqual([]);

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            skills: [{ skillId: 'combat-skill-configuration', enabled: true }],
          }),
        ],
      }),
    );
    const tolerant = await resolveMekaRuntimeConfig('saga2', 'combat-development');
    expect(tolerant.skills).toEqual([]);
    expect(
      logging.warnings.some(
        (warning) =>
          warning.message.includes('unknown bundled Meka skill') &&
          (warning.meta as { skillId?: string }).skillId === 'combat-skill-configuration',
      ),
    ).toBe(true);

    logging.warnings.length = 0;
    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            skills: [{ skillId: 'platform-capabilities', enabled: true }],
          }),
        ],
      }),
    );
    await expect(resolveMekaRuntimeConfig('saga2', 'combat-development')).rejects.toThrow(
      /unknown bundled Meka skill: platform-capabilities/,
    );
    expect(
      logging.warnings.some((warning) => warning.message.includes('unknown bundled Meka skill')),
    ).toBe(false);
  });

  it('skips a prompt fragment whose role-relative file is gone and keeps the rest in order (T4)', async () => {
    const root = await makeRoot('cindy-meka-t4-missing-');
    const rolesRoot = path.join(root, 'bundled-roles');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;
    resource.seamRolesRoot = rolesRoot;
    await writeText(root, 'bundled-roles/prompts/combat-kept.md', '# kept fragment body\n');
    await writeText(root, 'bundled-roles/prompts/combat-tail.md', '# tail fragment body\n');

    await expect(
      readFile(path.join(rolesRoot, 'prompts', 'combat-skill-id-contract.md'), 'utf8'),
    ).rejects.toThrow(/ENOENT/);
    await expect(
      readFile(path.join(rolesRoot, 'prompts', 'combat-evidence-budget.md'), 'utf8'),
    ).rejects.toThrow(/ENOENT/);

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            promptFragments: [
              { id: 'combat-skill-id-contract', path: 'prompts/combat-skill-id-contract.md' },
              { id: 'combat-kept', path: 'prompts/combat-kept.md' },
              { id: 'combat-evidence-budget', path: 'prompts/combat-evidence-budget.md' },
              { id: 'combat-tail', path: 'prompts/combat-tail.md' },
            ],
          }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'combat-development');

    expect(resolved).toMatchObject({ roleId: 'combat-development', roleDisplayName: '战斗开发' });
    expect(resolved.promptText).toBe(
      ['# snapshot prompt', '# snapshot rule', '# kept fragment body', '# tail fragment body'].join(
        '\n\n',
      ),
    );
    expect(resolved.promptText).not.toContain('combat-skill-id-contract');
    expect(resolved.promptText).not.toContain('combat-evidence-budget');
  });

  it('warns for every skipped missing fragment instead of skipping silently (T4)', async () => {
    const root = await makeRoot('cindy-meka-t4-warn-');
    const rolesRoot = path.join(root, 'bundled-roles');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;
    resource.seamRolesRoot = rolesRoot;
    await writeText(root, 'bundled-roles/prompts/combat-kept.md', '# kept fragment body\n');

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            promptFragments: [
              { id: 'combat-skill-id-contract', path: 'prompts/combat-skill-id-contract.md' },
              { id: 'combat-kept', path: 'prompts/combat-kept.md' },
              { id: 'combat-evidence-budget', path: 'prompts/combat-evidence-budget.md' },
            ],
          }),
        ],
      }),
    );

    const resolved = await resolveMekaRuntimeConfig('saga2', 'combat-development');
    expect(resolved.promptText).toContain('# kept fragment body');

    const skipped = logging.warnings.filter((warning) =>
      warning.message.includes('missing Meka role prompt fragment'),
    );
    expect(skipped.map((warning) => (warning.meta as { fragmentId?: string }).fragmentId)).toEqual([
      'combat-skill-id-contract',
      'combat-evidence-budget',
    ]);
    expect(skipped[0]?.meta).toMatchObject({
      projectId: 'saga2',
      roleId: 'combat-development',
      path: 'prompts/combat-skill-id-contract.md',
    });
    expect(
      skipped.map((warning) => (warning.meta as { fragmentId?: string }).fragmentId),
    ).not.toContain('combat-kept');
  });

  it('still rejects a fragment path that escapes the role directory, even though it exists (T4 negative control)', async () => {
    const root = await makeRoot('cindy-meka-t4-escape-');
    const rolesRoot = path.join(root, 'bundled-roles');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;
    resource.seamRolesRoot = rolesRoot;
    await mkdir(rolesRoot, { recursive: true });
    await writeText(root, 'escape-target.md', '# outside the role directory\n');

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            promptFragments: [{ id: 'escape', path: '../escape-target.md' }],
          }),
        ],
      }),
    );

    await expect(resolveMekaRuntimeConfig('saga2', 'combat-development')).rejects.toThrow(
      /Meka role resource escapes the role directory: \.\.\/escape-target\.md/,
    );
    expect(
      logging.warnings.some((warning) => warning.message.includes('missing Meka role prompt fragment')),
    ).toBe(false);
  });

  it('still rejects a fragment with an empty path before any tolerance applies (T4 negative control)', async () => {
    const root = await makeRoot('cindy-meka-t4-empty-path-');
    useSaga2();
    useCombatDevelopmentRow();
    environment.p4RootPath = root;

    await writeProject(
      root,
      projectFile(root, {
        builtinRoles: [
          combatDevelopmentSnapshot({
            promptFragments: [{ id: 'blank-fragment', path: '   ' }],
          }),
        ],
      }),
    );

    await expect(resolveMekaRuntimeConfig('saga2', 'combat-development')).rejects.toThrow(
      /Meka role prompt fragment blank-fragment has an empty path/,
    );
  });
});
