import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = {
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    roleRow: null as Record<string, unknown> | null,
    projectRow: null as Record<string, unknown> | null,
    exec: vi.fn(async () => undefined),
    readBuiltinRoleManifestOrProjectDefault: vi.fn(),
    realReadBuiltinRoleManifestOrProjectDefault: null as null | ((
      roleId: string,
      projectId: string,
    ) => Promise<unknown>),
    readCustomRoleManifest: vi.fn(),
    saveProjectConfig: vi.fn(async () => undefined),
    writeCustomRoleManifest: vi.fn(async () => undefined),
    builtinProjectFile: null as Record<string, unknown> | null,
    projectConfigThrows: false,
    readProjectConfigStateCalls: 0,
    readProjectConfigState: async (
      _locator: unknown,
    ): Promise<{ file: Record<string, unknown> | null; source: string }> => {
      state.readProjectConfigStateCalls += 1;
      if (state.projectConfigThrows) throw new Error('project config unreadable');
      return { file: state.builtinProjectFile, source: 'builtin' };
    },
  };
  return state;
});

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => path.resolve(__dirname, '../../../..'),
    getPath: () => 'C:\\CindyMekaTest',
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      h.handlers.set(channel, handler);
    },
  },
}));

vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({
    queryOne: async (sql: string) => {
      if (sql.includes('FROM meka_projects')) return h.projectRow ?? undefined;
      return sql.includes('FROM meka_roles') ? h.roleRow : undefined;
    },
    query: async () => (h.roleRow ? [h.roleRow] : []),
    exec: h.exec,
  }),
}));

vi.mock('../../meka-settings/ipc.js', () => ({
  getMekaP4SettingsService: () => ({ get: async () => ({ p4RootPath: 'C:\\Workspace\\saga2' }) }),
}));

vi.mock('../projectConfig.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../projectConfig.js')>();
  h.realReadBuiltinRoleManifestOrProjectDefault = (roleId, projectId) =>
    actual.readBuiltinRoleManifestOrProjectDefault(roleId, projectId);
  return {
    ...actual,
    readProjectConfigState: h.readProjectConfigState,
    readBuiltinRoleManifestOrProjectDefault: h.readBuiltinRoleManifestOrProjectDefault,
    readCustomRoleManifest: h.readCustomRoleManifest,
    saveProjectConfig: h.saveProjectConfig,
    writeCustomRoleManifest: h.writeCustomRoleManifest,
  };
});

vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: vi.fn(),
}));

const SAGA2_DEFAULT_ROLE = 'saga2-default-role';

function installDefaultRoleRow(): void {
  h.roleRow = {
    id: SAGA2_DEFAULT_ROLE,
    project_id: 'saga2',
    name: SAGA2_DEFAULT_ROLE,
    display_name: '默认角色',
    description: null,
    tags: '["builtin","default"]',
    file_path: `meka/roles/${SAGA2_DEFAULT_ROLE}.json`,
    is_builtin: 1,
    content_digest: null,
    sort_order: -1,
    created_at: 1,
    updated_at: 1,
  };
}

function handler(channel: string): (...args: unknown[]) => unknown {
  const found = h.handlers.get(channel);
  if (!found) throw new Error(`handler not registered: ${channel}`);
  return found;
}

function installBuiltinRoleRow(roleId: string): void {
  h.roleRow = {
    id: roleId,
    project_id: 'saga2',
    name: roleId,
    display_name: roleId,
    description: null,
    tags: '[]',
    file_path: `meka/roles/${roleId}.json`,
    is_builtin: 1,
    content_digest: null,
    sort_order: 0,
    created_at: 1,
    updated_at: 1,
  };
}

function flaggedRoleManifest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'flagged-role',
    projectId: 'saga2',
    name: 'flagged-role',
    displayName: 'Flagged role',
    prompt: 'flagged prompt',
    rules: [],
    skills: [{ skillId: 'platform-capabilities', enabled: false }],
    promptFragments: [],
    mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
    projectMetadataSelection: [],
    useProjectDefaults: true,
    includeAllProjectMetadata: true,
    includeAllBundledSkills: true,
  };
}

function projectFileWithDefaults(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    projectId: 'saga2',
    metadata: [
      { sourcePath: 'AGENTS.md', itemType: 'agents-md', enabled: true },
      { sourcePath: 'skills/x/SKILL.md', itemType: 'skill', enabled: true },
      { sourcePath: 'off.md', itemType: 'rule', enabled: false },
    ],
    roleDefaults: {
      promptFramework: '# Project framework',
      rules: [{ id: 'default-rule', text: 'default rule', enabled: true }],
      skills: ['platform-capabilities'],
      mcp: [{ id: 'project-agent', providerId: 'project-agent', enabled: true }],
    },
  };
}

beforeEach(async () => {
  h.handlers.clear();
  h.roleRow = null;
  h.projectRow = null;
  h.builtinProjectFile = null;
  h.projectConfigThrows = false;
  h.readProjectConfigStateCalls = 0;
  h.exec.mockClear();
  h.saveProjectConfig.mockClear();
  h.writeCustomRoleManifest.mockClear();
  h.readBuiltinRoleManifestOrProjectDefault.mockReset();
  h.readBuiltinRoleManifestOrProjectDefault.mockImplementation(
    (roleId: string, projectId: string) =>
      h.realReadBuiltinRoleManifestOrProjectDefault!(roleId, projectId),
  );
  h.readCustomRoleManifest.mockReset().mockResolvedValue(null);
  const mod = await import('../../localDb/ipc/mekaRoles.js');
  mod.registerMekaRolesIpc();
});

describe('shared default role read-only contract', () => {
  it('resolves its factory-inclusive manifest in memory instead of reading a bundled file', async () => {
    installDefaultRoleRow();

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      SAGA2_DEFAULT_ROLE,
    )) as Record<string, unknown> | null;

    expect(manifest).toMatchObject({
      id: SAGA2_DEFAULT_ROLE,
      projectId: 'saga2',
      displayName: '默认角色',
      useProjectDefaults: true,
      includeAllProjectMetadata: true,
      includeAllBundledSkills: true,
      policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
      rules: [],
      skills: [],
      mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
      promptFragments: [],
      projectMetadataSelection: [],
    });

    const prompt = String(manifest?.prompt ?? '');
    expect(prompt.length).toBeGreaterThan(0);
    expect(prompt).toContain('Establish the relevant contracts first');
    expect(prompt).toContain('safe diagnostics and recovery actions');
    expect(prompt).not.toContain('EntryModel modules');
    expect(prompt).not.toContain('skill_entry_model_editor.json');
    expect(prompt).not.toContain('combat-skill-configuration');
    expect(prompt).not.toContain('Play Mode');
    expect(h.readBuiltinRoleManifestOrProjectDefault).not.toHaveBeenCalled();
  });

  it('rejects an update with MEKA_BUILTIN_READ_ONLY and writes nothing', async () => {
    installDefaultRoleRow();

    await expect(
      handler('meka-role:update')(
        {},
        {
          projectId: 'saga2',
          roleFile: {
            schemaVersion: 1,
            id: SAGA2_DEFAULT_ROLE,
            projectId: 'saga2',
            name: SAGA2_DEFAULT_ROLE,
            displayName: 'hijacked',
            skills: [],
            promptFragments: [],
            mcp: [],
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'MEKA_BUILTIN_READ_ONLY' });

    expect(h.saveProjectConfig).not.toHaveBeenCalled();
    expect(h.writeCustomRoleManifest).not.toHaveBeenCalled();
  });

  it('rejects deleting the default role as a built-in', async () => {
    installDefaultRoleRow();

    await expect(handler('meka-role:delete')({}, SAGA2_DEFAULT_ROLE)).rejects.toMatchObject({
      code: 'MEKA_BUILTIN_READ_ONLY',
    });
  });
});

describe('Meka role manifest read expansion', () => {
  it('returns the explicitly stored manifest untouched for a role that opts into nothing', async () => {
    const plain = {
      schemaVersion: 1,
      id: 'plain-role',
      projectId: 'saga2',
      name: 'plain-role',
      displayName: 'Plain role',
      prompt: 'plain prompt',
      rules: [],
      skills: [{ skillId: 'platform-capabilities', enabled: true }],
      promptFragments: [],
      mcp: [],
      projectMetadataSelection: [],
    };
    installBuiltinRoleRow('plain-role');
    h.projectRow = { id: 'saga2', path: 'saga2', is_builtin: 1 };
    h.builtinProjectFile = { ...projectFileWithDefaults(), builtinRoles: [plain] };

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      'plain-role',
    )) as Record<string, unknown>;

    expect(JSON.stringify(manifest)).toBe(JSON.stringify(plain));
    expect(String(manifest.prompt)).toBe('plain prompt');
    expect(String(manifest.prompt)).not.toContain('# Project framework');
    expect(manifest.skills).toEqual([{ skillId: 'platform-capabilities', enabled: true }]);
    expect(manifest.projectMetadataSelection).toEqual([]);
  });

  it('expands the project defaults, every enabled metadata item and the whole bundled catalog', async () => {
    const flagged = flaggedRoleManifest();
    installBuiltinRoleRow('flagged-role');
    h.projectRow = { id: 'saga2', path: 'saga2', is_builtin: 1 };
    h.builtinProjectFile = { ...projectFileWithDefaults(), builtinRoles: [flagged] };

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      'flagged-role',
    )) as Record<string, unknown>;

    const { listBundledSkills } = await import('../runtimeConfig.js');
    const catalog = [...(await listBundledSkills()).keys()].sort();
    expect(catalog).toEqual(['meka-submit-flow', 'platform-capabilities']);
    const entries = manifest.skills as Array<{ skillId: string; enabled: boolean }>;
    expect(entries.map((entry) => entry.skillId).sort()).toEqual(catalog);
    for (const entry of entries) {
      expect(entry.enabled).toBe(entry.skillId !== 'platform-capabilities');
    }
    expect(manifest.rules).toEqual([{ id: 'default-rule', text: 'default rule', enabled: true }]);
    expect((manifest.mcp as Array<{ id: string }>).map((entry) => entry.id)).toEqual([
      'project-agent',
      'meka-design',
    ]);
    expect(manifest.projectMetadataSelection).toEqual([
      { sourcePath: 'AGENTS.md', itemType: 'agents-md', enabled: true },
      { sourcePath: 'skills/x/SKILL.md', itemType: 'skill', enabled: true },
    ]);
    expect(String(manifest.prompt)).toBe('# Project framework\n\nflagged prompt');
  });

  it('falls back to the stored manifest without throwing when the project configuration is unavailable', async () => {
    const flagged = flaggedRoleManifest();
    installBuiltinRoleRow('flagged-role');
    h.readBuiltinRoleManifestOrProjectDefault.mockResolvedValue(flagged);
    h.projectRow = { id: 'saga2', path: 'saga2', is_builtin: 1 };
    h.builtinProjectFile = null;

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      'flagged-role',
    )) as Record<string, unknown>;

    expect(JSON.stringify(manifest)).toBe(JSON.stringify(flagged));
  });

  it('resolves an orphan builtin role row to the project default role instead of failing (T2)', async () => {
    installBuiltinRoleRow('combat-development');
    h.projectRow = { id: 'saga2', path: 'saga2', is_builtin: 1 };
    h.builtinProjectFile = null;

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      'combat-development',
    )) as Record<string, unknown> | null;

    expect(h.readBuiltinRoleManifestOrProjectDefault).toHaveBeenCalledWith(
      'combat-development',
      'saga2',
    );
    expect(manifest).toMatchObject({
      id: 'saga2-default-role',
      projectId: 'saga2',
      displayName: '默认角色',
      useProjectDefaults: true,
      includeAllProjectMetadata: true,
      includeAllBundledSkills: true,
    });
  });

  it('falls back to the stored manifest without throwing when expansion itself throws', async () => {
    const flagged = flaggedRoleManifest();
    h.roleRow = {
      id: 'custom-flagged-role',
      project_id: 'demo',
      name: 'custom-flagged-role',
      display_name: 'Custom flagged role',
      description: null,
      tags: '[]',
      file_path: 'meka-roles/custom-flagged-role.json',
      is_builtin: 0,
      content_digest: null,
      sort_order: 0,
      created_at: 1,
      updated_at: 1,
    };
    h.readCustomRoleManifest.mockResolvedValue({ ...flagged, projectId: 'demo' });
    h.projectRow = { id: 'demo', path: path.resolve('workspace-demo'), is_builtin: 0 };
    h.projectConfigThrows = true;

    const manifest = (await handler('meka-role:read-manifest')(
      {},
      'custom-flagged-role',
    )) as Record<string, unknown>;

    expect(h.readProjectConfigStateCalls).toBeGreaterThan(0);
    expect(JSON.stringify(manifest)).toBe(
      JSON.stringify({ ...flagged, projectId: 'demo' }),
    );
    expect(String(manifest.prompt)).toBe('flagged prompt');
  });
});
