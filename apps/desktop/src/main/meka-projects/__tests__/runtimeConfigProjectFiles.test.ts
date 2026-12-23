import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { beforeAll, describe, expect, it, vi } from 'vitest';

const desktopRoot = path.resolve(__dirname, '../../../..');
const environment = vi.hoisted(() => ({ p4RootPath: null as string | null }));

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => desktopRoot,
    getPath: (name: string) =>
      name === 'userData' ? path.join(desktopRoot, '.test-user-data') : desktopRoot,
  },
}));

vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({
    queryOne: async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM meka_projects')) {
        return { id: 'saga2', path: 'saga2', is_builtin: 1 };
      }
      if (sql.includes('FROM meka_roles')) {
        const roleId = String(params[0]);
        return {
          id: roleId,
          project_id: 'saga2',
          is_builtin: 1,
          file_path: `meka/roles/${roleId}.json`,
        };
      }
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

describe('Meka runtime project/role resolution', () => {
  let listBundledSkills: typeof import('../runtimeConfig.js').listBundledSkills;
  let resolveMekaRuntimeConfig: typeof import('../runtimeConfig.js').resolveMekaRuntimeConfig;
  let resolveMekaPlatformRuntimeSkills: typeof import('../runtimeConfig.js').resolveMekaPlatformRuntimeSkills;

  beforeAll(async () => {
    ({ listBundledSkills, resolveMekaRuntimeConfig, resolveMekaPlatformRuntimeSkills } =
      await import('../runtimeConfig.js'));
  });

  it('loads Host platform Skills independently from project and role configuration', async () => {
    const skills = await resolveMekaPlatformRuntimeSkills();

    expect(skills.map((skill) => skill.id)).toEqual(['platform-capabilities', 'meka-submit-flow']);
    expect(skills[0]?.content).toContain('# 平台外部能力');
    expect(skills[0]?.content).toContain('Host 动态注入的平台默认能力');
  });

  it('resolves the shared default role from the bundled SAGA2 project as the runtime source', async () => {
    const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

    expect(resolved).toMatchObject({
      projectId: 'saga2',
      roleId: 'saga2-default-role',
      roleDisplayName: '默认角色',
      policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
    });
    expect(resolved.promptText).toContain('Establish the relevant contracts first');
    expect(resolved.promptText).toContain('safe diagnostics and recovery actions');
    expect(resolved.skills.map((skill) => skill.id).sort()).toEqual(['meka-submit-flow', 'platform-capabilities']);
    expect(resolved.mcp.map((entry) => entry.id)).toEqual(['meka-design']);
    expect(resolved.projectReferences).toEqual([]);
  });

  it('falls back to the project default role when a builtin role manifest is no longer packaged (T2)', async () => {
    const resolved = await resolveMekaRuntimeConfig('saga2', 'combat-development');

    expect(resolved).toMatchObject({
      roleId: 'combat-development',
      projectId: 'saga2',
      roleDisplayName: '默认角色',
      policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
    });
    expect(resolved.promptText).toContain('Establish the relevant contracts first');
    expect(resolved.skills.map((skill) => skill.id).sort()).toEqual(['meka-submit-flow', 'platform-capabilities']);
    expect(resolved.mcp.map((entry) => entry.id)).toEqual(['meka-design']);
    expect(resolved.projectReferences).toEqual([]);
  });

  it('resolves the shared default role with project defaults and project MCP', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cindy-meka-default-role-'));
    environment.p4RootPath = root;
    try {
      await mkdir(path.join(root, '.meka'), { recursive: true });
      await writeFile(
        path.join(root, '.meka', 'project.json'),
        `${JSON.stringify(
          {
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
            roleDefaults: {
              promptFramework: '# Project framework',
              rules: [{ id: 'project-rule', text: '# Project default rule', enabled: true }],
              skills: ['platform-capabilities'],
              mcp: [{ id: 'project-agent', providerId: 'project-agent', enabled: true }],
            },
          },
          null,
          2,
        )}\n`,
        'utf8',
      );

      const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

      expect(resolved).toMatchObject({
        projectId: 'saga2',
        roleId: 'saga2-default-role',
        roleDisplayName: '默认角色',
        policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
      });
      expect(resolved.promptText).toContain('# Project framework');
      expect(resolved.promptText).toContain('Establish the relevant contracts first');
      expect(resolved.promptText).toContain('safe diagnostics and recovery actions');
      expect(resolved.promptText).toContain('# Project default rule');
      expect(resolved.skills.map((skill) => skill.id).sort()).toEqual(['meka-submit-flow', 'platform-capabilities']);
      expect(resolved.skills.find(skill => skill.id === 'platform-capabilities')?.derivedOnly).toBeUndefined();
      expect(resolved.mcp.map((entry) => entry.id)).toEqual(['project-agent', 'meka-design']);
      expect(resolved.projectReferences).toEqual([]);
    } finally {
      environment.p4RootPath = null;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('resolves the shared default role from its in-memory manifest, never from a project snapshot', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cindy-meka-default-role-snapshot-'));
    environment.p4RootPath = root;
    try {
      await mkdir(path.join(root, '.meka'), { recursive: true });
      await writeFile(
        path.join(root, '.meka', 'project.json'),
        `${JSON.stringify(
          {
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
            roleDefaults: { promptFramework: '# Project framework', skills: [], mcp: [] },
            builtinRoles: [
              {
                schemaVersion: 1,
                id: 'saga2-default-role',
                projectId: 'saga2',
                name: 'saga2-default-role',
                displayName: 'Hijacked default role',
                prompt: '# Hijacked default prompt',
                rules: [],
                skills: [{ skillId: 'platform-capabilities', enabled: false }],
                promptFragments: [],
                mcp: [],
                projectMetadataSelection: [],
                useProjectDefaults: false,
                includeAllProjectMetadata: false,
              },
            ],
          },
          null,
          2,
        )}\n`,
        'utf8',
      );

      const resolved = await resolveMekaRuntimeConfig('saga2', 'saga2-default-role');

      expect(resolved.roleDisplayName).toBe('默认角色');
      expect(resolved.promptText).toContain('# Project framework');
      expect(resolved.promptText).toContain('Establish the relevant contracts first');
      expect(resolved.promptText).not.toContain('# Hijacked default prompt');
      expect(resolved.skills.map((skill) => skill.id).sort()).toEqual(['meka-submit-flow', 'platform-capabilities']);
      expect(resolved.mcp.map((entry) => entry.id)).toEqual(['meka-design']);
    } finally {
      environment.p4RootPath = null;
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores CP437/Latin1/CP1252 mojibake sibling directories under bundled skills while still rejecting real duplicates', async () => {
    const pollutedRoot = await mkdtemp(path.join(tmpdir(), 'meka-bundled-mojibake-'));
    const realDupRoot = await mkdtemp(path.join(tmpdir(), 'meka-bundled-dup-'));
    try {
      for (const category of ['通用', '═¿╙├', 'Í¨ÓÃ', 'ΘÇÜτö¿', 'é€šç”¨']) {
        const dir = path.join(pollutedRoot, category, 'platform', 'meka-submit-flow');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'SKILL.md'), '---\nname: meka-submit-flow\n---\n', 'utf8');
      }
      const catalog = await listBundledSkills(pollutedRoot);
      expect(catalog.get('meka-submit-flow')).toBe(
        path.join(pollutedRoot, '通用', 'platform', 'meka-submit-flow', 'SKILL.md'),
      );

      for (const category of ['通用', 'custom']) {
        const dir = path.join(realDupRoot, category, 'platform', 'meka-submit-flow');
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'SKILL.md'), '---\nname: meka-submit-flow\n---\n', 'utf8');
      }
      await expect(listBundledSkills(realDupRoot)).rejects.toThrow(
        'duplicate bundled Meka skill id: meka-submit-flow',
      );
    } finally {
      await rm(pollutedRoot, { recursive: true, force: true });
      await rm(realDupRoot, { recursive: true, force: true });
    }
  });
});
