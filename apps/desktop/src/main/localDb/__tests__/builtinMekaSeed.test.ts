import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BUILTIN_MEKA_PROJECTS,
  mekaDefaultRoleManifest,
  RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES,
  RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS,
  seedBuiltinMekaProjects,
} from '../../../shared/meka-projects.js';

const databases: Database.Database[] = [];

function createDb(): Database.Database {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE meka_projects (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      path text,
      tags text,
      is_builtin integer DEFAULT 0 NOT NULL,
      sort_order integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE TABLE meka_roles (
      id text PRIMARY KEY NOT NULL,
      project_id text NOT NULL REFERENCES meka_projects(id),
      name text NOT NULL,
      display_name text NOT NULL,
      description text,
      tags text,
      file_path text NOT NULL,
      is_builtin integer DEFAULT 0 NOT NULL,
      content_digest text,
      sort_order integer DEFAULT 0 NOT NULL,
      created_at integer,
      updated_at integer
    );
    CREATE TABLE sessions (
      id text PRIMARY KEY NOT NULL,
      workspace_kind text NOT NULL,
      meka_project_id text REFERENCES meka_projects(id),
      meka_role_id text REFERENCES meka_roles(id) ON DELETE SET NULL
    );
  `);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe('builtin Meka project registry', () => {
  it('gives the seeded default role a factory-inclusive manifest with no business contract of its own', () => {
    const manifest = mekaDefaultRoleManifest('saga2');

    expect(manifest).toMatchObject({
      id: 'saga2-default-role',
      projectId: 'saga2',
      displayName: '默认角色',
      policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
      useProjectDefaults: true,
      includeAllProjectMetadata: true,
      includeAllBundledSkills: true,
      rules: [],
      skills: [],
      promptFragments: [],
      mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
      projectMetadataSelection: [],
    });
    expect(manifest.prompt).toContain('Establish the relevant contracts first');
    expect(manifest.prompt).toContain('When a concrete dependency call fails');
    expect(manifest.prompt).not.toContain('legacy_module_export_json');
    expect(manifest.prompt).not.toContain('saga2-entry-model');
  });

  it('declares only the fixed retired-role mappings plus the default-role aliases', () => {
    expect(RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS).toEqual([
      ['combat-config', 'combat-development'],
      ['combat-debug', 'combat-development'],
    ]);
    expect(RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES).toEqual([
      'general-development',
      'system-development',
      'system-overview',
      'system-debug',
    ]);

    const bundledRoleIds = BUILTIN_MEKA_PROJECTS.flatMap((project) =>
      project.roles.map((role) => role.id),
    );
    expect(bundledRoleIds).toEqual(['saga2-default-role']);

    const mappedIds = RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS.map(([roleId]) => roleId);
    const retiredIds = new Set<string>([...mappedIds, ...RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES]);
    for (const roleId of bundledRoleIds) expect(retiredIds.has(roleId)).toBe(false);
    for (const [, replacementRoleId] of RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS) {
      expect(retiredIds.has(replacementRoleId)).toBe(false);
    }
    for (const alias of RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES) {
      expect(mappedIds).not.toContain(alias);
    }
  });

  it('seeds SAGA2 and its default role idempotently and backfills Meka sessions', () => {
    const db = createDb();
    db.prepare("INSERT INTO sessions (id, workspace_kind) VALUES ('meka-session', 'meka')").run();

    seedBuiltinMekaProjects(db, 100);
    seedBuiltinMekaProjects(db, 200);

    expect(BUILTIN_MEKA_PROJECTS).toHaveLength(1);
    expect(db.prepare('SELECT id, path, is_builtin FROM meka_projects').all()).toEqual([
      { id: 'saga2', path: 'saga2', is_builtin: 1 },
    ]);
    expect(
      db
        .prepare(
          `SELECT id, display_name, file_path, is_builtin, tags, sort_order
             FROM meka_roles WHERE project_id = ? ORDER BY sort_order`,
        )
        .all('saga2'),
    ).toEqual([
      {
        id: 'saga2-default-role',
        display_name: '默认角色',
        file_path: 'meka/roles/saga2-default-role.json',
        is_builtin: 1,
        tags: '["builtin","default"]',
        sort_order: -1,
      },
    ]);
    expect(
      db
        .prepare('SELECT meka_project_id, meka_role_id FROM sessions WHERE id = ?')
        .get('meka-session'),
    ).toEqual({ meka_project_id: 'saga2', meka_role_id: null });
  });

  it('gives every registered project a default role without touching user-owned roles', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('custom', 'custom', 'C:/custom', '[]', 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES ('custom-role', 'custom', 'custom-role', 'My role', 'meka-roles/custom-role.json', 0, 0)`,
    ).run();

    seedBuiltinMekaProjects(db, 100);

    expect(
      db
        .prepare('SELECT id, is_builtin FROM meka_roles WHERE project_id = ? ORDER BY sort_order')
        .all('custom'),
    ).toEqual([
      { id: 'custom-default-role', is_builtin: 1 },
      { id: 'custom-role', is_builtin: 0 },
    ]);
    seedBuiltinMekaProjects(db, 200);
    expect(
      db
        .prepare('SELECT id, is_builtin FROM meka_roles WHERE project_id = ? ORDER BY sort_order')
        .all('custom'),
    ).toEqual([
      { id: 'custom-default-role', is_builtin: 1 },
      { id: 'custom-role', is_builtin: 0 },
    ]);
  });

  it('never adopts or overwrites a user-owned row sitting on the derived default-role id', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('custom', 'custom', 'C:/custom', '[]', 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, description, tags, file_path,
         is_builtin, sort_order)
       VALUES ('custom-default-role', 'custom', 'mine', 'My precious role', 'keep me',
               '["user"]', 'meka-roles/mine.json', 0, 7)`,
    ).run();

    seedBuiltinMekaProjects(db, 100);

    expect(
      db
        .prepare(
          `SELECT display_name, description, tags, is_builtin, sort_order
             FROM meka_roles WHERE id = 'custom-default-role'`,
        )
        .get(),
    ).toEqual({
      display_name: 'My precious role',
      description: 'keep me',
      tags: '["user"]',
      is_builtin: 0,
      sort_order: 7,
    });
    expect(
      db.prepare('SELECT id, is_builtin FROM meka_roles WHERE project_id = ?').all('custom'),
    ).toEqual([{ id: 'custom-default-role', is_builtin: 0 }]);
  });

  it('does not overwrite a user-owned project with the reserved builtin id', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('saga2', 'personal', 'C:/personal', '[]', 0, 4)`,
    ).run();

    seedBuiltinMekaProjects(db, 100);

    expect(
      db
        .prepare('SELECT name, path, is_builtin, sort_order FROM meka_projects WHERE id = ?')
        .get('saga2'),
    ).toEqual({
      name: 'personal',
      path: 'C:/personal',
      is_builtin: 0,
      sort_order: 4,
    });
    expect(db.prepare('SELECT id, is_builtin FROM meka_roles ORDER BY id').all()).toEqual([
      { id: 'saga2-default-role', is_builtin: 1 },
    ]);
  });

  it('rebinds sessions of retired builtin roles to the saga2 default role, then deletes those rows', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('saga2', 'saga2', 'saga2', '[]', 1, 0)`,
    ).run();
    const insertRole = db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    );
    const saga2RetiredIds = [
      'general-development',
      'system-development',
      'system-overview',
      'system-debug',
      'combat-config',
      'combat-debug',
    ];
    insertRole.run(
      'combat-development',
      'saga2',
      'combat-development',
      '战斗开发',
      'meka/roles/combat-development.json',
      0,
    );
    saga2RetiredIds.forEach((id, index) => {
      insertRole.run(id, 'saga2', id, id, `meka/roles/${id}.json`, index + 1);
    });

    const insertSession = db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_project_id, meka_role_id)
       VALUES (?, ?, ?, ?)`,
    );
    for (const id of saga2RetiredIds) insertSession.run(`saga2-${id}`, 'meka', 'saga2', id);
    insertSession.run('unbound-alias-session', 'meka', null, 'system-debug');
    insertSession.run('unbound-combat-session', 'meka', null, 'combat-config');
    insertSession.run('chat-saga2-session', 'chat', 'saga2', 'combat-config');

    seedBuiltinMekaProjects(db, 100);

    expect(
      db
        .prepare('SELECT id FROM meka_roles WHERE project_id = ? ORDER BY sort_order, id')
        .all('saga2'),
    ).toEqual([{ id: 'saga2-default-role' }, { id: 'combat-development' }]);

    expect(
      db.prepare('SELECT id, meka_project_id, meka_role_id FROM sessions ORDER BY id').all(),
    ).toEqual([
      { id: 'chat-saga2-session', meka_project_id: 'saga2', meka_role_id: null },
      { id: 'saga2-combat-config', meka_project_id: 'saga2', meka_role_id: 'combat-development' },
      { id: 'saga2-combat-debug', meka_project_id: 'saga2', meka_role_id: 'combat-development' },
      {
        id: 'saga2-general-development',
        meka_project_id: 'saga2',
        meka_role_id: 'saga2-default-role',
      },
      { id: 'saga2-system-debug', meka_project_id: 'saga2', meka_role_id: 'saga2-default-role' },
      {
        id: 'saga2-system-development',
        meka_project_id: 'saga2',
        meka_role_id: 'saga2-default-role',
      },
      {
        id: 'saga2-system-overview',
        meka_project_id: 'saga2',
        meka_role_id: 'saga2-default-role',
      },
      { id: 'unbound-alias-session', meka_project_id: 'saga2', meka_role_id: 'saga2-default-role' },
      {
        id: 'unbound-combat-session',
        meka_project_id: 'saga2',
        meka_role_id: 'combat-development',
      },
    ]);
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS mismatched
             FROM sessions s JOIN meka_roles r ON r.id = s.meka_role_id
            WHERE s.workspace_kind = 'meka' AND r.project_id <> s.meka_project_id`,
        )
        .get(),
    ).toEqual({ mismatched: 0 });
  });

  it('keeps an unregistered project session out of the rebind instead of failing the whole seed', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('saga2', 'saga2', 'saga2', '[]', 1, 0)`,
    ).run();
    const insertRole = db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES (?, 'saga2', ?, ?, ?, 1, ?)`,
    );
    insertRole.run('combat-development', 'combat-development', '战斗开发', 'meka/roles/combat-development.json', 0);
    insertRole.run('general-development', 'general-development', '通用开发', 'meka/roles/general-development.json', 1);
    insertRole.run('combat-config', 'combat-config', '战斗配置', 'meka/roles/combat-config.json', 2);

    const insertSession = db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_project_id, meka_role_id)
       VALUES (?, 'meka', ?, ?)`,
    );
    insertSession.run('saga2-alias-session', 'saga2', 'general-development');
    insertSession.run('saga2-combat-session', 'saga2', 'combat-config');
    db.pragma('foreign_keys = OFF');
    insertSession.run('orphan-alias-session', 'ghost-project', 'general-development');
    insertSession.run('orphan-combat-session', 'ghost-project', 'combat-config');
    db.pragma('foreign_keys = ON');

    expect(() => seedBuiltinMekaProjects(db, 100)).not.toThrow();

    expect(
      db.prepare("SELECT id FROM meka_roles WHERE id = 'ghost-project-default-role'").all(),
    ).toEqual([]);
    expect(
      db.prepare('SELECT id, meka_project_id, meka_role_id FROM sessions ORDER BY id').all(),
    ).toEqual([
      { id: 'orphan-alias-session', meka_project_id: 'ghost-project', meka_role_id: null },
      { id: 'orphan-combat-session', meka_project_id: 'ghost-project', meka_role_id: null },
      { id: 'saga2-alias-session', meka_project_id: 'saga2', meka_role_id: 'saga2-default-role' },
      { id: 'saga2-combat-session', meka_project_id: 'saga2', meka_role_id: 'combat-development' },
    ]);
    seedBuiltinMekaProjects(db, 200);
    expect(
      db.prepare('SELECT id, meka_project_id, meka_role_id FROM sessions ORDER BY id').all(),
    ).toEqual([
      { id: 'orphan-alias-session', meka_project_id: 'ghost-project', meka_role_id: null },
      { id: 'orphan-combat-session', meka_project_id: 'ghost-project', meka_role_id: null },
      { id: 'saga2-alias-session', meka_project_id: 'saga2', meka_role_id: 'saga2-default-role' },
      { id: 'saga2-combat-session', meka_project_id: 'saga2', meka_role_id: 'combat-development' },
    ]);
  });

  it("rebinds retired default-role aliases in a user-created project to that project's default role", () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('custom', 'custom', 'C:/custom', '[]', 0, 1)`,
    ).run();
    const insertRole = db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const aliasIds = [...RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES];
    aliasIds.forEach((id) => {
      insertRole.run(id, 'custom', id, id, `meka/roles/${id}.json`, 1, 0);
    });
    insertRole.run('custom-role', 'custom', 'custom-role', 'My role', 'meka-roles/mine.json', 0, 9);

    const insertSession = db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_project_id, meka_role_id)
       VALUES (?, ?, ?, ?)`,
    );
    for (const id of aliasIds) insertSession.run(`custom-${id}`, 'meka', 'custom', id);
    insertSession.run('custom-owned-role-session', 'meka', 'custom', 'custom-role');
    insertSession.run('chat-retired-role-session', 'chat', 'custom', 'system-development');

    seedBuiltinMekaProjects(db, 100);

    expect(
      db
        .prepare('SELECT id FROM meka_roles WHERE project_id = ? ORDER BY sort_order, id')
        .all('custom'),
    ).toEqual([
      { id: 'custom-default-role' },
      { id: 'general-development' },
      { id: 'system-debug' },
      { id: 'system-development' },
      { id: 'system-overview' },
      { id: 'custom-role' },
    ]);

    expect(
      db.prepare('SELECT id, meka_project_id, meka_role_id FROM sessions ORDER BY id').all(),
    ).toEqual([
      {
        id: 'chat-retired-role-session',
        meka_project_id: 'custom',
        meka_role_id: 'system-development',
      },
      {
        id: 'custom-general-development',
        meka_project_id: 'custom',
        meka_role_id: 'custom-default-role',
      },
      { id: 'custom-owned-role-session', meka_project_id: 'custom', meka_role_id: 'custom-role' },
      {
        id: 'custom-system-debug',
        meka_project_id: 'custom',
        meka_role_id: 'custom-default-role',
      },
      {
        id: 'custom-system-development',
        meka_project_id: 'custom',
        meka_role_id: 'custom-default-role',
      },
      {
        id: 'custom-system-overview',
        meka_project_id: 'custom',
        meka_role_id: 'custom-default-role',
      },
    ]);
  });

  it('converges retired sessions and default roles idempotently', () => {
    const db = createDb();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('saga2', 'saga2', 'saga2', '[]', 1, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO meka_projects
        (id, name, path, tags, is_builtin, sort_order)
       VALUES ('custom', 'custom', 'C:/custom', '[]', 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES ('general-development', 'saga2', 'general-development', '通用开发',
               'meka/roles/general-development.json', 1, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO meka_roles
        (id, project_id, name, display_name, file_path, is_builtin, sort_order)
       VALUES ('system-overview', 'custom', 'system-overview', '系统总览',
               'meka/roles/system-overview.json', 1, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_project_id, meka_role_id)
       VALUES ('saga2-alias-session', 'meka', 'saga2', 'general-development')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_project_id, meka_role_id)
       VALUES ('custom-alias-session', 'meka', 'custom', 'system-overview')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, workspace_kind, meka_role_id)
       VALUES ('unbound-session', 'meka', 'general-development')`,
    ).run();

    const snapshot = () =>
      JSON.stringify({
        projects: db
          .prepare(
            'SELECT id, name, path, tags, is_builtin, sort_order, created_at FROM meka_projects ORDER BY id',
          )
          .all(),
        roles: db
          .prepare(
            `SELECT id, project_id, name, display_name, description, tags, file_path, is_builtin,
                    content_digest, sort_order, created_at
               FROM meka_roles ORDER BY id, project_id`,
          )
          .all(),
        sessions: db
          .prepare(
            'SELECT id, workspace_kind, meka_project_id, meka_role_id FROM sessions ORDER BY id',
          )
          .all(),
      });

    seedBuiltinMekaProjects(db, 100);
    const afterFirstPass = snapshot();
    seedBuiltinMekaProjects(db, 200);
    expect(snapshot()).toBe(afterFirstPass);

    expect(
      db.prepare("SELECT updated_at FROM meka_roles WHERE id = 'saga2-default-role'").get(),
    ).toEqual({ updated_at: 200 });
    expect(
      db
        .prepare("SELECT COUNT(*) AS rows FROM meka_roles WHERE project_id = 'saga2'")
        .get(),
    ).toEqual({ rows: 1 });
    expect(
      db.prepare("SELECT project_id FROM meka_roles WHERE id = 'system-overview'").all(),
    ).toEqual([{ project_id: 'custom' }]);
    expect(
      db.prepare('SELECT id, meka_project_id, meka_role_id FROM sessions ORDER BY id').all(),
    ).toEqual([
      {
        id: 'custom-alias-session',
        meka_project_id: 'custom',
        meka_role_id: 'custom-default-role',
      },
      {
        id: 'saga2-alias-session',
        meka_project_id: 'saga2',
        meka_role_id: 'saga2-default-role',
      },
      { id: 'unbound-session', meka_project_id: 'saga2', meka_role_id: 'saga2-default-role' },
    ]);
  });
});
