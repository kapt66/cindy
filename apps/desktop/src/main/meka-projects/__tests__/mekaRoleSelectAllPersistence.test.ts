import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  MekaProjectFile,
  MekaRoleManifestFile,
  MekaRoleRule,
  MekaRoleSkillEntry,
  MekaRoleSkillSelection,
} from '../../../shared/meka-projects.js';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  projectRow: null as Record<string, unknown> | null,
  roleRow: null as Record<string, unknown> | null,
  exec: vi.fn(async (_sql: string) => undefined),
  queryOne: vi.fn(async (_sql: string, _params?: unknown[]) => undefined as unknown),
  readProjectConfigState: vi.fn(async (_locator: unknown) => ({
    file: null as unknown,
    source: 'project' as 'project' | 'builtin',
  })),
  listBundledSkills: vi.fn(async () => new Map<string, string>()),
  createCustomRoleManifestExclusive: vi.fn(
    async (_id: string, _manifest: unknown, _userData: string) => undefined,
  ),
  writeCustomRoleManifest: vi.fn(
    async (_id: string, _manifest: unknown, _userData: string) => undefined,
  ),
  readCustomRoleManifest: vi.fn(
    async (_id: string, _userData: string, _projectId: string) => null as unknown,
  ),
  saveProjectConfig: vi.fn(async (_locator: unknown, _file: unknown) => undefined),
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => 'C:\\CindyMekaTest' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      h.handlers.set(channel, handler);
    },
  },
}));

vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({
    queryOne: h.queryOne,
    query: async () => [],
    exec: h.exec,
  }),
}));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaP4SettingsService: () => ({ get: async () => ({ p4RootPath: '/' }) }),
}));

vi.mock('../projectConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../projectConfig.js')>();
  return {
    ...actual,
    readProjectConfigState: h.readProjectConfigState,
    createCustomRoleManifestExclusive: h.createCustomRoleManifestExclusive,
    writeCustomRoleManifest: h.writeCustomRoleManifest,
    readCustomRoleManifest: h.readCustomRoleManifest,
    saveProjectConfig: h.saveProjectConfig,
  };
});

vi.mock('../runtimeConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtimeConfig.js')>();
  return { ...actual, listBundledSkills: h.listBundledSkills };
});

vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: vi.fn(),
}));

import {
  mergeMekaProjectRoleDefaults,
  resolveBundledSkillSelections,
  resolveRoleProjectMetadataSelections,
  stripSelectAllDerivedEntries,
} from '../runtimeConfig.js';

const PROJECT_ROOT = path.resolve(process.cwd(), 'meka-select-all-project');
const PROJECT_ID = 'saga2';

function projectFileFixture(): MekaProjectFile {
  return {
    schemaVersion: 1,
    projectId: PROJECT_ID,
    basic: { displayName: 'SAGA2', path: PROJECT_ROOT },
    metadata: [
      { sourcePath: 'AGENTS.md', itemType: 'agents-md', enabled: true },
      { sourcePath: 'docs/rule.md', itemType: 'rule', enabled: true },
      { sourcePath: 'skills/vendor/SKILL.md', itemType: 'skill', enabled: true },
      { sourcePath: 'off.md', itemType: 'rule', enabled: false },
    ],
    roleDefaults: {
      promptFramework: '# Project framework',
      rules: [{ id: 'default-rule', text: 'default rule', enabled: true }],
      skills: ['project-default-skill'],
      mcp: [{ id: 'project-agent', providerId: 'project-agent', enabled: true }],
      projectMetadataSelection: [{ sourcePath: 'defaults.md', itemType: 'rule' }],
    },
  };
}

function catalogFixture(count = 45): Map<string, string> {
  return new Map(
    Array.from({ length: count }, (_, index) => {
      const id = `bundled-skill-${String(index).padStart(2, '0')}`;
      return [id, path.join(PROJECT_ROOT, 'resources', 'meka', 'skills', id, 'SKILL.md')] as const;
    }),
  );
}

function plainManifest(overrides: Partial<MekaRoleManifestFile> = {}): MekaRoleManifestFile {
  return {
    schemaVersion: 1,
    id: 'copied-role',
    projectId: PROJECT_ID,
    name: 'copied-role',
    displayName: 'Copied role',
    prompt: 'role prompt',
    rules: [],
    skills: [],
    promptFragments: [],
    mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
    projectMetadataSelection: [],
    useProjectDefaults: true,
    includeAllProjectMetadata: true,
    includeAllBundledSkills: true,
    ...overrides,
  };
}

function expandedManifest(
  projectFile: MekaProjectFile,
  catalog: ReadonlyMap<string, string>,
  manifest: MekaRoleManifestFile = plainManifest(),
): MekaRoleManifestFile {
  const merged = mergeMekaProjectRoleDefaults(manifest, projectFile.roleDefaults ?? {});
  return {
    ...merged,
    projectId: manifest.projectId,
    projectMetadataSelection: resolveRoleProjectMetadataSelections(merged, projectFile.metadata),
    skills: resolveBundledSkillSelections(merged, catalog),
  };
}

function roleRowFixture(id: string, isBuiltin = false): Record<string, unknown> {
  return {
    id,
    project_id: PROJECT_ID,
    name: id,
    display_name: 'Copied role',
    description: null,
    tags: '[]',
    file_path: isBuiltin ? `meka/roles/${id}.json` : `meka-roles/${id}.json`,
    is_builtin: isBuiltin ? 1 : 0,
    content_digest: null,
    sort_order: 0,
    created_at: 1,
    updated_at: 1,
  };
}

function handler(channel: string): (...args: unknown[]) => unknown {
  const found = h.handlers.get(channel);
  if (!found) throw new Error(`handler not registered: ${channel}`);
  return found;
}

function explodingProjectFile(): MekaProjectFile {
  return new Proxy(
    {},
    {
      get: () => {
        throw new Error('the project file must not be read');
      },
    },
  ) as unknown as MekaProjectFile;
}

function explodingCatalog(): ReadonlyMap<string, string> {
  return new Proxy(
    new Map<string, string>(),
    {
      get: () => {
        throw new Error('the bundled catalog must not be read');
      },
    },
  ) as unknown as ReadonlyMap<string, string>;
}

beforeEach(async () => {
  h.handlers.clear();
  h.projectRow = { id: PROJECT_ID, path: PROJECT_ROOT, is_builtin: 0 };
  h.roleRow = null;
  h.exec.mockClear();
  h.queryOne.mockClear();
  h.queryOne.mockImplementation(async (sql: string) =>
    sql.includes('meka_roles') ? (h.roleRow ?? undefined) : (h.projectRow ?? undefined),
  );
  h.readProjectConfigState.mockClear();
  h.readProjectConfigState.mockResolvedValue({ file: null, source: 'project' });
  h.listBundledSkills.mockClear();
  h.listBundledSkills.mockResolvedValue(new Map<string, string>());
  h.createCustomRoleManifestExclusive.mockClear();
  h.writeCustomRoleManifest.mockClear();
  h.readCustomRoleManifest.mockClear();
  h.readCustomRoleManifest.mockResolvedValue(null);
  h.saveProjectConfig.mockClear();
  const mod = await import('../../localDb/ipc/mekaRoles.js');
  mod.registerMekaRolesIpc();
});

describe('stripSelectAllDerivedEntries', () => {
  it('drops every switch-derived entry and keeps the switches as the single source', () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const manifest = expandedManifest(projectFile, catalog);
    expect(manifest.projectMetadataSelection).toHaveLength(4);
    expect(manifest.skills).toHaveLength(46);

    const stripped = stripSelectAllDerivedEntries(manifest, projectFile, catalog);

    expect(stripped.projectMetadataSelection).toEqual([]);
    expect(stripped).toEqual({
      ...manifest,
      prompt: 'role prompt',
      rules: [],
      skills: [],
      mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
      projectMetadataSelection: [],
    });
    expect(stripped.useProjectDefaults).toBe(true);
    expect(stripped.includeAllProjectMetadata).toBe(true);
    expect(stripped.includeAllBundledSkills).toBe(true);

    const merged = mergeMekaProjectRoleDefaults(stripped, projectFile.roleDefaults ?? {});
    expect(resolveRoleProjectMetadataSelections(merged, projectFile.metadata)).toEqual(
      manifest.projectMetadataSelection,
    );
    expect(resolveBundledSkillSelections(merged, catalog)).toEqual(manifest.skills);
    expect(merged.prompt).toBe(manifest.prompt);
  });

  it('keeps an entry the author excluded (enabled:false) and drops only its equivalent siblings', () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const manifest = expandedManifest(projectFile, catalog);
    manifest.projectMetadataSelection = (manifest.projectMetadataSelection ?? []).map((entry) =>
      entry.sourcePath === 'docs/rule.md' ? { ...entry, enabled: false } : entry,
    );
    manifest.skills = manifest.skills.map(
      (entry): MekaRoleSkillSelection | MekaRoleSkillEntry =>
        'skillId' in entry && entry.skillId === 'bundled-skill-07'
          ? { ...entry, enabled: false }
          : entry,
    );

    const stripped = stripSelectAllDerivedEntries(manifest, projectFile, catalog);

    expect(stripped.projectMetadataSelection).toEqual([
      { sourcePath: 'docs/rule.md', itemType: 'rule', enabled: false },
    ]);
    expect(stripped.skills).toEqual([{ skillId: 'bundled-skill-07', enabled: false }]);
  });

  it('keeps the entries the author added that the switches could never derive', () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const manifest = expandedManifest(projectFile, catalog);
    manifest.rules = [
      ...(manifest.rules ?? []),
      { id: 'user-rule', text: 'user rule' } as unknown as MekaRoleRule,
    ];
    manifest.mcp = [...manifest.mcp, { id: 'user-mcp', providerId: 'user-mcp', enabled: true }];
    manifest.projectMetadataSelection = [
      ...(manifest.projectMetadataSelection ?? []),
      { sourcePath: 'user.md', itemType: 'rule', enabled: true },
    ];
    manifest.skills = [...manifest.skills, { skillId: 'user-skill', enabled: true }];

    const stripped = stripSelectAllDerivedEntries(manifest, projectFile, catalog);

    expect(stripped.rules).toEqual([{ id: 'user-rule', text: 'user rule' }]);
    expect(stripped.mcp).toEqual([
      { id: 'meka-design', providerId: 'meka-design', enabled: true },
      { id: 'user-mcp', providerId: 'user-mcp', enabled: true },
    ]);
    expect(stripped.projectMetadataSelection).toEqual([
      { sourcePath: 'user.md', itemType: 'rule', enabled: true },
    ]);
    expect(stripped.skills).toEqual([{ skillId: 'user-skill', enabled: true }]);
  });

  it('returns the manifest untouched and reads neither the project file nor the catalog when no switch is on', () => {
    const manifest = plainManifest({
      useProjectDefaults: false,
      includeAllProjectMetadata: false,
      includeAllBundledSkills: false,
      rules: [{ id: 'role-rule', text: 'role rule' } as unknown as MekaRoleRule],
      skills: [{ skillId: 'role-skill', enabled: true }],
    });

    const result = stripSelectAllDerivedEntries(
      manifest,
      explodingProjectFile(),
      explodingCatalog(),
    );

    expect(result).toBe(manifest);
  });

  it('also short-circuits when the three switches are simply absent', () => {
    const manifest = plainManifest({
      useProjectDefaults: undefined,
      includeAllProjectMetadata: undefined,
      includeAllBundledSkills: undefined,
    });

    expect(
      stripSelectAllDerivedEntries(manifest, explodingProjectFile(), explodingCatalog()),
    ).toBe(manifest);
  });

  it('drops the whole bundled catalog expansion while keeping the role-owned mcp entry', () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const manifest = expandedManifest(projectFile, catalog);
    const catalogDerived = manifest.skills.filter(
      (entry) => 'skillId' in entry && entry.skillId.startsWith('bundled-skill-'),
    );
    expect(catalogDerived.length).toBeGreaterThanOrEqual(42);
    expect(catalogDerived.length).toBeLessThanOrEqual(51);

    const stripped = stripSelectAllDerivedEntries(manifest, projectFile, catalog);

    expect(stripped.skills).toEqual([]);
    expect(stripped.mcp).toEqual([{ id: 'meka-design', providerId: 'meka-design', enabled: true }]);
  });
});

describe('select-all persistence at the write boundaries', () => {
  it('saves the manifest as it is when the project configuration cannot be read', async () => {
    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockRejectedValue(new Error('project configuration unavailable'));
    const manifest = expandedManifest(projectFileFixture(), catalogFixture());

    const role = (await handler('meka-role:update')(
      {},
      { projectId: PROJECT_ID, roleFile: manifest },
    )) as { id: string };

    expect(role.id).toBe('copied-role');
    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.projectMetadataSelection).toEqual(manifest.projectMetadataSelection);
    expect(written.skills).toEqual(manifest.skills);
    expect(written.mcp).toEqual(manifest.mcp);
  });

  it('saves the manifest as it is when the project has no readable configuration file', async () => {
    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: null, source: 'project' });
    const manifest = expandedManifest(projectFileFixture(), catalogFixture());

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: manifest });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.projectMetadataSelection).toEqual(manifest.projectMetadataSelection);
    expect(written.skills).toEqual(manifest.skills);
  });

  it('strips the expanded lists on create, the documented copy-to-project-role path', async () => {
    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFileFixture(), source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalogFixture());
    const manifest = expandedManifest(projectFileFixture(), catalogFixture());

    await handler('meka-role:create')({}, { projectId: PROJECT_ID, roleFile: manifest });

    const written = h.createCustomRoleManifestExclusive.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.projectMetadataSelection).toEqual([]);
    expect(written.skills).toEqual([]);
    expect(written.rules).toEqual([]);
    expect(written.mcp).toEqual([{ id: 'meka-design', providerId: 'meka-design', enabled: true }]);
    expect(written.includeAllProjectMetadata).toBe(true);
    expect(written.includeAllBundledSkills).toBe(true);
  });

  it('writes the stripped manifest into the builtinRoles branch of the project file', async () => {
    const manifest: MekaRoleManifestFile = {
      ...expandedManifest(projectFileFixture(), catalogFixture()),
      id: 'flagged-role',
      name: 'flagged-role',
    };
    h.roleRow = roleRowFixture('flagged-role', true);
    h.projectRow = { id: PROJECT_ID, path: PROJECT_ROOT, is_builtin: 1 };
    h.readProjectConfigState.mockResolvedValue({
      file: { ...projectFileFixture(), builtinRoles: [manifest] },
      source: 'builtin',
    });
    h.listBundledSkills.mockResolvedValue(catalogFixture());

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: manifest });

    const saved = h.saveProjectConfig.mock.calls[0]?.[1] as MekaProjectFile;
    const savedRole = saved.builtinRoles?.[0];
    expect(savedRole?.id).toBe('flagged-role');
    expect(savedRole?.projectMetadataSelection).toEqual([]);
    expect(savedRole?.skills).toEqual([]);
    expect(savedRole?.rules).toEqual([]);
    expect(savedRole?.mcp).toEqual([
      { id: 'meka-design', providerId: 'meka-design', enabled: true },
    ]);
    expect(savedRole?.includeAllProjectMetadata).toBe(true);
  });

  it('reads no project configuration and scans no catalog for a role without any switch', async () => {
    h.roleRow = roleRowFixture('plain-role');
    const plain = {
      ...plainManifest({ id: 'plain-role', name: 'plain-role', displayName: 'Plain role' }),
      useProjectDefaults: false,
      includeAllProjectMetadata: false,
      includeAllBundledSkills: false,
    };

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: plain });

    expect(h.readProjectConfigState).not.toHaveBeenCalled();
    expect(h.listBundledSkills).not.toHaveBeenCalled();
    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.skills).toEqual(plain.skills);
  });

  it('scans the bundled catalog only when includeAllBundledSkills is on', async () => {
    h.roleRow = roleRowFixture('defaults-only-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFileFixture(), source: 'project' });
    const manifest = expandedManifest(projectFileFixture(), catalogFixture());
    const defaultsOnly: MekaRoleManifestFile = {
      ...manifest,
      id: 'defaults-only-role',
      name: 'defaults-only-role',
      includeAllBundledSkills: false,
      skills: manifest.skills.filter(
        (entry) => !('skillId' in entry) || !entry.skillId.startsWith('bundled-skill-'),
      ),
    };

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: defaultsOnly });

    expect(h.readProjectConfigState).toHaveBeenCalled();
    expect(h.listBundledSkills).not.toHaveBeenCalled();
    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.projectMetadataSelection).toEqual([]);
    expect(written.skills).toEqual([]);
    expect(written.mcp).toEqual([{ id: 'meka-design', providerId: 'meka-design', enabled: true }]);
  });

  it('round-trips the real read-manifest expansion through update without materializing it', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const framework = projectFile.roleDefaults?.promptFramework ?? '';
    const own = plainManifest().prompt!;
    h.roleRow = roleRowFixture('copied-role');
    h.readCustomRoleManifest.mockResolvedValue(plainManifest());
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    const draft = (await handler('meka-role:read-manifest')(
      {},
      'copied-role',
    )) as MekaRoleManifestFile;

    expect(draft.projectMetadataSelection).toHaveLength(4);
    expect(draft.skills).toHaveLength(46);
    expect(draft.prompt).toBe(`${framework}\n\n${own}`);

    await handler('meka-role:update')({}, {
      projectId: PROJECT_ID,
      roleFile: structuredClone(draft),
    });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.projectMetadataSelection).toEqual([]);
    expect(written.skills).toEqual([]);
    expect(written.rules).toEqual([]);
    expect(written.mcp).toEqual([{ id: 'meka-design', providerId: 'meka-design', enabled: true }]);
    expect(written.useProjectDefaults).toBe(true);
    expect(written.includeAllProjectMetadata).toBe(true);
    expect(written.includeAllBundledSkills).toBe(true);
    expect(written.prompt).not.toContain(framework);
    expect(written.prompt).toBe(own.trim());

    const reExpanded = mergeMekaProjectRoleDefaults(written, projectFile.roleDefaults ?? {});
    expect(reExpanded.prompt).toBe(draft.prompt);
    expect(resolveRoleProjectMetadataSelections(reExpanded, projectFile.metadata)).toEqual(
      draft.projectMetadataSelection,
    );
    expect(resolveBundledSkillSelections(reExpanded, catalog)).toEqual(draft.skills);
  });
});

describe('derived prompt framework is stripped before it can stack up', () => {
  const FRAMEWORK = '# Project framework';

  function projectFileWithFramework(promptFramework: string | undefined): MekaProjectFile {
    const base = projectFileFixture();
    return { ...base, roleDefaults: { ...base.roleDefaults, promptFramework } };
  }

  it('writes the author own prompt and re-expands to the same effective prompt (no stacking)', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    expect(projectFile.roleDefaults?.promptFramework).toBe(FRAMEWORK);
    const own = plainManifest().prompt!;
    const draft = expandedManifest(projectFile, catalog);
    expect(draft.prompt).toBe(`${FRAMEWORK}\n\n${own}`);

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt).not.toContain(FRAMEWORK);
    expect(written.prompt).toBe(own.trim());
    const reExpanded = mergeMekaProjectRoleDefaults(written, projectFile.roleDefaults ?? {}).prompt;
    expect(reExpanded).toBe(draft.prompt);
    expect(reExpanded?.split(FRAMEWORK)).toHaveLength(2);
  });

  it('writes an empty prompt when the draft prompt is exactly the framework (author own empty)', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const draft = expandedManifest(projectFile, catalog, plainManifest({ prompt: undefined }));
    expect(draft.prompt).toBe(FRAMEWORK);
    expect(stripSelectAllDerivedEntries(draft, projectFile, catalog).prompt).toBe('');

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt ?? '').toBe('');
    expect(mergeMekaProjectRoleDefaults(written, projectFile.roleDefaults ?? {}).prompt).toBe(FRAMEWORK);
  });

  it('keeps a prompt the author rewrote verbatim', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const rewritten = 'Rewritten by the author';
    const draft: MekaRoleManifestFile = {
      ...expandedManifest(projectFile, catalog),
      prompt: rewritten,
    };
    expect((draft.prompt ?? '').startsWith(FRAMEWORK)).toBe(false);

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt).toBe(rewritten);
  });

  it('only strips the exact framework + blank line prefix, never a looser match', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const singleNewline = `${FRAMEWORK}\nrole prompt`;
    const draft: MekaRoleManifestFile = {
      ...expandedManifest(projectFile, catalog),
      prompt: singleNewline,
    };

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt).toBe(singleNewline);
  });

  it('leaves the prompt untouched when useProjectDefaults is not true', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const draft: MekaRoleManifestFile = {
      ...expandedManifest(projectFile, catalog, plainManifest({ useProjectDefaults: false })),
      prompt: `${FRAMEWORK}\n\nrole prompt`,
    };
    expect(draft.includeAllBundledSkills).toBe(true);

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt).toBe(draft.prompt);
    expect(written.skills).toEqual([]);
  });

  it('leaves the prompt untouched when the project framework is absent, empty or blank', async () => {
    const catalog = catalogFixture();
    for (const promptFramework of [undefined, '', '   ']) {
      const projectFile = projectFileWithFramework(promptFramework);
      const draft: MekaRoleManifestFile = {
        ...expandedManifest(projectFile, catalog),
        prompt: `${FRAMEWORK}\n\nrole prompt`,
      };
      h.writeCustomRoleManifest.mockClear();
      h.roleRow = roleRowFixture('copied-role');
      h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
      h.listBundledSkills.mockResolvedValue(catalog);

      await handler('meka-role:update')({}, { projectId: PROJECT_ID, roleFile: draft });

      const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as MekaRoleManifestFile;
      expect(written.prompt).toBe(draft.prompt);
      expect(written.skills).toEqual([]);
    }
  });

  it('strips the derived framework prefix on create, the copy-to-project-role entry', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const own = plainManifest().prompt!;
    const draft = expandedManifest(projectFile, catalog);
    expect(draft.prompt).toBe(`${FRAMEWORK}\n\n${own}`);

    h.roleRow = roleRowFixture('copied-role');
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    await handler('meka-role:create')({}, { projectId: PROJECT_ID, roleFile: draft });

    const written = h.createCustomRoleManifestExclusive.mock.calls[0]?.[1] as MekaRoleManifestFile;
    expect(written.prompt).not.toContain(FRAMEWORK);
    expect(written.prompt).toBe(own.trim());
    expect(mergeMekaProjectRoleDefaults(written, projectFile.roleDefaults ?? {}).prompt).toBe(
      draft.prompt,
    );
  });
});

describe('derived entry keys are reported for the panel and never persisted', () => {
  const metadataKey = (sourcePath: string, itemType: string) =>
    `\u0000${sourcePath}\u0000${itemType}`;

  type ReadManifestResult = MekaRoleManifestFile & {
    derivedEntryKeys?: {
      rules: string[];
      skills: string[];
      mcp: string[];
      metadata: string[];
    };
  };

  it('reports every switch-derived key of the four lists and drops the field on the way to disk', async () => {
    const projectFile = projectFileFixture();
    const catalog = catalogFixture();
    const manifest = plainManifest({
      rules: [{ id: 'role-rule', text: 'role rule', enabled: true }],
      skills: [{ skillId: 'role-skill', enabled: true }],
      projectMetadataSelection: [{ sourcePath: 'role.md', itemType: 'rule', enabled: true }],
    });
    h.roleRow = roleRowFixture('copied-role');
    h.readCustomRoleManifest.mockResolvedValue(manifest);
    h.readProjectConfigState.mockResolvedValue({ file: projectFile, source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalog);

    const draft = (await handler('meka-role:read-manifest')(
      {},
      'copied-role',
    )) as ReadManifestResult;

    expect(draft.derivedEntryKeys).toEqual({
      rules: ['default-rule'],
      skills: [...catalog.keys(), 'project-default-skill'],
      mcp: ['project-agent'],
      metadata: [
        metadataKey('AGENTS.md', 'agents-md'),
        metadataKey('docs/rule.md', 'rule'),
        metadataKey('skills/vendor/SKILL.md', 'skill'),
        metadataKey('defaults.md', 'rule'),
      ],
    });

    await handler('meka-role:update')({}, {
      projectId: PROJECT_ID,
      roleFile: structuredClone(draft),
    });
    const written = h.writeCustomRoleManifest.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(written).not.toHaveProperty('derivedEntryKeys');
    expect(written.skills).toEqual([{ skillId: 'role-skill', enabled: true }]);

    await handler('meka-role:create')({}, {
      projectId: PROJECT_ID,
      roleFile: structuredClone(draft),
    });
    const created = h.createCustomRoleManifestExclusive.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(created).not.toHaveProperty('derivedEntryKeys');
  });

  it('omits the field for a role whose switches derive nothing and reads no project configuration', async () => {
    const stored = plainManifest({
      id: 'plain-role',
      name: 'plain-role',
      useProjectDefaults: false,
      includeAllProjectMetadata: false,
      includeAllBundledSkills: false,
      rules: [{ id: 'role-rule', text: 'role rule', enabled: true }],
    });
    h.roleRow = roleRowFixture('plain-role');
    h.readCustomRoleManifest.mockResolvedValue(stored);
    h.readProjectConfigState.mockResolvedValue({ file: projectFileFixture(), source: 'project' });
    h.listBundledSkills.mockResolvedValue(catalogFixture());

    const draft = (await handler('meka-role:read-manifest')(
      {},
      'plain-role',
    )) as MekaRoleManifestFile;

    expect(draft).toEqual(stored);
    expect(Object.keys(draft)).not.toContain('derivedEntryKeys');
    expect(h.readProjectConfigState).not.toHaveBeenCalled();
    expect(h.listBundledSkills).not.toHaveBeenCalled();
  });

  it('omits the field when the project configuration cannot be resolved', async () => {
    const stored = plainManifest();
    h.roleRow = roleRowFixture('copied-role');
    h.readCustomRoleManifest.mockResolvedValue(stored);
    h.readProjectConfigState.mockResolvedValue({ file: null, source: 'project' });

    const draft = (await handler('meka-role:read-manifest')(
      {},
      'copied-role',
    )) as MekaRoleManifestFile;

    expect(draft).toEqual(stored);
    expect(Object.keys(draft)).not.toContain('derivedEntryKeys');
  });
});
