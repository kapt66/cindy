import type Database from 'better-sqlite3';

export type MekaProjectMetadataItemType = 'agents-md' | 'skill' | 'rule' | 'mcp';

export interface MekaRoleRule {
  id: string;
  text: string;
  enabled: boolean;
}

export interface MekaRoleSkillSelection {
  skillId: string;
  enabled: boolean;
}

export interface MekaSkillCatalogEntry {
  skillId: string;
  displayName?: string;
  category: string;
  subCategory: string;
  description: string;
  purpose?: string;
  filePath: string;
}

export interface MekaRoleSkillEntry {
  id: string;
  path: string;
  description?: string;
}

export interface MekaRolePromptFragment {
  id: string;
  path: string;
}

export interface MekaProjectMetadataSelection {
  rootPath?: string;
  sourcePath: string;
  itemType: MekaProjectMetadataItemType;
  enabled: boolean;
}

export interface MekaProjectReference {
  scope: string;
  path: string;
  description: string;
  itemType: 'agents-md' | 'rule';
}

export interface MekaRoleMcpProviderRef {
  id: string;
  providerId: string;
  enabled?: boolean;
}

export interface MekaRoleMcpInlineConfig {
  id: string;
  transport: 'stdio' | 'sse' | 'http';
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

export type MekaRoleMcpEntry = MekaRoleMcpProviderRef | MekaRoleMcpInlineConfig;

export interface MekaProjectDefaultMetadataSelection {
  rootPath?: string;
  sourcePath: string;
  itemType: MekaProjectMetadataItemType;
}

export interface MekaRoleExcludeDefaults {
  rules?: string[];
  skills?: string[];
  mcp?: string[];
  metadata?: MekaProjectDefaultMetadataSelection[];
}

export interface MekaRoleConfig {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  tags?: string[];
  policyProviderRefs?: string[];
  prompt?: string;
  rules?: MekaRoleRule[];
  skills: Array<MekaRoleSkillSelection | MekaRoleSkillEntry>;
  projectMetadataSelection?: MekaProjectMetadataSelection[];
  promptFragments: MekaRolePromptFragment[];
  mcp: MekaRoleMcpEntry[];
  useProjectDefaults?: boolean;
  includeAllProjectMetadata?: boolean;
  includeAllBundledSkills?: boolean;
  excludeDefaults?: MekaRoleExcludeDefaults;
}

export interface MekaRoleFile extends MekaRoleConfig {
  schemaVersion: 1;
}

export interface MekaRoleManifestFile extends MekaRoleFile {
  projectId: string;
}

export const MEKA_GENERAL_DISCIPLINE = '通用';

export const MEKA_DEFAULT_ROLE_DISPLAY_NAME = '默认角色';

const MEKA_DEFAULT_ROLE_ID_SUFFIX = '-default-role';

export const MEKA_DEFAULT_ROLE_SORT_ORDER = -1;

export function mekaDefaultRoleId(projectId: string): string {
  return `${projectId}${MEKA_DEFAULT_ROLE_ID_SUFFIX}`;
}

const MEKA_DEFAULT_ROLE_PROMPT = `Identify whether the target needs design, local project, configuration, or remote-service work. Establish the relevant contracts first, integrate changes across affected layers, and finish with focused tests plus an acceptance check appropriate to the request.

When a concrete dependency call fails, perform the safe diagnostics and recovery actions exposed by its receipt before asking the user; block only that dependency, preserve completed work, and give an exact user action plus retry point when credentials, network, or deployment work cannot be handled by the Agent.`;

export function mekaDefaultRoleManifest(projectId: string): MekaRoleManifestFile {
  const id = mekaDefaultRoleId(projectId);
  return {
    schemaVersion: 1,
    id,
    projectId,
    name: id,
    displayName: MEKA_DEFAULT_ROLE_DISPLAY_NAME,
    policyProviderRefs: ['meka-host-risk-policy', 'meka-p4-boundary-policy'],
    useProjectDefaults: true,
    includeAllProjectMetadata: true,
    includeAllBundledSkills: true,
    prompt: MEKA_DEFAULT_ROLE_PROMPT,
    rules: [],
    skills: [],
    promptFragments: [],
    mcp: [{ id: 'meka-design', providerId: 'meka-design', enabled: true }],
    projectMetadataSelection: [],
  };
}

export function isMekaDefaultRole(role: {
  id: string;
  projectId: string;
  isBuiltin: boolean;
}): boolean {
  return role.isBuiltin && role.id === mekaDefaultRoleId(role.projectId);
}

export function pickDefaultMekaRole<
  T extends { id: string; projectId: string; isBuiltin: boolean },
>(roles: readonly T[]): T | undefined {
  return roles.find((role) => isMekaDefaultRole(role)) ?? roles[0];
}

export interface MekaProjectMetadataEditable {
  displayName?: string;
  description?: string;
  notes?: string;
}

export interface MekaProjectMetadataConfigItem extends MekaProjectMetadataEditable {
  rootPath?: string;
  sourcePath: string;
  itemType: MekaProjectMetadataItemType;
  disciplines?: string[];
  domains?: string[];
  enabled?: boolean;
  name?: string;
  contentFingerprint?: string;
  subProjectPath?: string | null;
}

export interface MekaProjectRoleDefaults {
  promptFramework?: string;
  rules?: MekaRoleRule[];
  skills?: string[];
  mcp?: MekaRoleMcpEntry[];
  projectMetadataSelection?: MekaProjectDefaultMetadataSelection[];
}

export type MekaWorkflowType = 'none' | 'jira' | 'gitlab';

export interface MekaProjectFile {
  schemaVersion: 1;
  projectId: string;
  basic: {
    name?: string;
    displayName: string;
    description?: string;
    path: string;
    additionalPaths?: string[];
    formalWorkflowEnabled?: boolean;
    jiraProjectKey?: string;
    workflowType?: MekaWorkflowType;
    gitlabProjectUrl?: string;
    disciplines?: string[];
    domains?: string[];
  };
  metadata: MekaProjectMetadataConfigItem[];
  roleDefaults?: MekaProjectRoleDefaults;
  builtinRoles?: MekaRoleManifestFile[];
}

export type MekaProjectConfigSource = 'builtin' | 'project';

export interface ProjectConfigLocator {
  projectId: string;
  isBuiltin: boolean;
  projectRoot: string;
  appIsPackaged: boolean;
}

export interface MekaProjectMetadataOverride extends MekaProjectMetadataEditable {
  disciplines: string[];
  domains: string[];
  enabled: boolean;
}

export interface MekaProjectMetadata extends MekaProjectMetadataOverride {
  projectId: string;
  itemType: MekaProjectMetadataItemType;
  sourcePath: string;
  rootPath?: string;
  subProjectPath: string | null;
  name: string;
  contentFingerprint: string;
  content?: string;
}

export interface MekaRole {
  id: string;
  projectId: string;
  name: string;
  displayName: string;
  description: string | null;
  tags: string[];
  filePath: string;
  isBuiltin: boolean;
  contentDigest: string | null;
  sortOrder: number;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface MekaProject {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  path?: string | null;
  additionalPaths?: string[];
  formalWorkflowEnabled?: boolean;
  jiraProjectKey?: string;
  workflowType?: MekaWorkflowType;
  gitlabProjectUrl?: string;
  tags: string[];
  isBuiltin: boolean;
  configSource: MekaProjectConfigSource;
  configUnavailable: boolean;
  sortOrder: number;
  createdAt: number | null;
  updatedAt: number | null;
  roles: readonly MekaRole[];
}

export const RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS = [
  ['combat-config', 'combat-development'],
  ['combat-debug', 'combat-development'],
] as const;

export const RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES = [
  'general-development',
  'system-development',
  'system-overview',
  'system-debug',
] as const;

const BUILTIN_MEKA_ROLES: readonly MekaRole[] = [
  {
    id: mekaDefaultRoleId('saga2'),
    projectId: 'saga2',
    name: mekaDefaultRoleId('saga2'),
    displayName: MEKA_DEFAULT_ROLE_DISPLAY_NAME,
    description: null,
    tags: ['builtin', 'default'],
    filePath: `meka/roles/${mekaDefaultRoleId('saga2')}.json`,
    isBuiltin: true,
    contentDigest: null,
    sortOrder: MEKA_DEFAULT_ROLE_SORT_ORDER,
    createdAt: null,
    updatedAt: null,
  },
];

export const BUILTIN_MEKA_PROJECTS: readonly MekaProject[] = [
  {
    id: 'saga2',
    name: 'saga2',
    displayName: 'SAGA2',
    description: 'SAGA2 项目',
    path: 'saga2',
    tags: ['builtin', 'saga2'],
    isBuiltin: true,
    configSource: 'builtin',
    configUnavailable: false,
    sortOrder: 0,
    createdAt: null,
    updatedAt: null,
    roles: BUILTIN_MEKA_ROLES,
  },
];

export function seedBuiltinMekaProjects(db: Database.Database, now = Date.now()): void {
  const upsertProject = db.prepare(`
    INSERT INTO meka_projects
      (id, name, path, tags, is_builtin, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      path = excluded.path,
      tags = excluded.tags,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
    WHERE meka_projects.is_builtin = 1
  `);
  const upsertRole = db.prepare(`
    INSERT INTO meka_roles
      (id, project_id, name, display_name, description, tags, file_path,
       is_builtin, content_digest, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      project_id = excluded.project_id,
      name = excluded.name,
      display_name = excluded.display_name,
      description = excluded.description,
      tags = excluded.tags,
      file_path = excluded.file_path,
      content_digest = excluded.content_digest,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
    WHERE meka_roles.is_builtin = 1
  `);
  const projectIsBuiltin = db.prepare('SELECT is_builtin FROM meka_projects WHERE id = ?');
  const backfillSessions = db.prepare(`
    UPDATE sessions
    SET meka_project_id = 'saga2'
    WHERE workspace_kind = 'meka' AND meka_project_id IS NULL
  `);
  const migrateRetiredSessionRole = db.prepare(`
    UPDATE sessions
    SET meka_role_id = ?
    WHERE meka_role_id = ?
      AND workspace_kind = 'meka'
      AND (meka_project_id = 'saga2' OR meka_project_id IS NULL)
  `);
  const rebindRetiredSessionToDefaultRole = db.prepare(`
    UPDATE sessions
    SET meka_role_id = meka_project_id || '${MEKA_DEFAULT_ROLE_ID_SUFFIX}'
    WHERE meka_role_id = ?
      AND workspace_kind = 'meka'
      AND meka_project_id IS NOT NULL
      AND meka_project_id IN (SELECT id FROM meka_projects)
  `);
  const deleteRetiredBuiltinRole = db.prepare(`
    DELETE FROM meka_roles
    WHERE id = ? AND project_id = 'saga2' AND is_builtin = 1
  `);
  const allProjectIds = db.prepare('SELECT id FROM meka_projects');
  const ensureDefaultRole = db.prepare(MEKA_DEFAULT_ROLE_UPSERT_SQL);

  db.transaction(() => {
    for (const project of BUILTIN_MEKA_PROJECTS) {
      upsertProject.run(
        project.id,
        project.name,
        project.path,
        JSON.stringify(project.tags),
        project.sortOrder,
        now,
        now,
      );
      const row = projectIsBuiltin.get(project.id) as { is_builtin?: number } | undefined;
      if (row?.is_builtin !== 1) continue;
      for (const role of project.roles) {
        upsertRole.run(
          role.id,
          project.id,
          role.name,
          role.displayName,
          role.description,
          JSON.stringify(role.tags),
          role.filePath,
          role.contentDigest,
          role.sortOrder,
          now,
          now,
        );
      }
    }
    for (const { id: projectId } of allProjectIds.all() as Array<{ id: string }>) {
      ensureDefaultRole.run(...mekaDefaultRoleUpsertParams(projectId, now));
    }
    backfillSessions.run();
    for (const retiredRoleId of RETIRED_BUILTIN_MEKA_DEFAULT_ROLE_ALIASES) {
      rebindRetiredSessionToDefaultRole.run(retiredRoleId);
      deleteRetiredBuiltinRole.run(retiredRoleId);
    }
    for (const [retiredRoleId, replacementRoleId] of RETIRED_BUILTIN_MEKA_ROLE_MAPPINGS) {
      migrateRetiredSessionRole.run(replacementRoleId, retiredRoleId);
      deleteRetiredBuiltinRole.run(retiredRoleId);
    }
  })();
}

export const MEKA_DEFAULT_ROLE_TAGS = ['builtin', 'default'] as const;

export const MEKA_DEFAULT_ROLE_UPSERT_SQL = `
  INSERT INTO meka_roles
    (id, project_id, name, display_name, description, tags, file_path,
     is_builtin, content_digest, sort_order, created_at, updated_at)
  VALUES (?, ?, ?, ?, NULL, ?, ?, 1, NULL, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    project_id = excluded.project_id,
    display_name = excluded.display_name,
    updated_at = excluded.updated_at
  WHERE meka_roles.project_id = excluded.project_id AND meka_roles.is_builtin = 1
`;

export function mekaDefaultRoleUpsertParams(projectId: string, now = Date.now()): unknown[] {
  const manifest = mekaDefaultRoleManifest(projectId);
  return [
    manifest.id,
    projectId,
    manifest.name,
    manifest.displayName,
    JSON.stringify(MEKA_DEFAULT_ROLE_TAGS),
    `meka/roles/${manifest.id}.json`,
    MEKA_DEFAULT_ROLE_SORT_ORDER,
    now,
    now,
  ];
}

export function mekaProjectRegistrationName(file: MekaProjectFile, fallback: string): string {
  return file.basic.displayName.trim() || fallback;
}

export function parseMekaEditableMetadata(input: unknown): MekaProjectMetadataEditable | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const parsed: MekaProjectMetadataEditable = {};
  for (const key of ['displayName', 'description', 'notes'] as const) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const normalized = value.trim();
    if (normalized) parsed[key] = normalized;
  }
  return Object.keys(parsed).length > 0 ? parsed : null;
}
