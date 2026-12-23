import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { app } from 'electron';
import matter from 'gray-matter';

import type {
  MekaProjectDefaultMetadataSelection,
  MekaProjectFile,
  MekaProjectMetadataSelection,
  MekaProjectReference,
  MekaProjectRoleDefaults,
  MekaRoleFile,
  MekaRoleManifestFile,
  MekaRoleMcpEntry,
  MekaRoleRule,
  MekaRoleSkillEntry,
  MekaRoleSkillSelection,
} from '../../shared/meka-projects.js';
import { mekaDefaultRoleId, mekaDefaultRoleManifest } from '../../shared/meka-projects.js';
import { getDbClient } from '../localDb/client/current.js';
import { createLogger } from '../logger.js';
import { getMekaP4SettingsService } from '../meka-settings/ipc.js';
import {
  SECRET_REFERENCE_RE,
  readBuiltinRoleManifestOrProjectDefault,
  readCustomRoleManifest,
  readEffectiveProjectConfig,
} from './projectConfig.js';
import {
  bundledMekaRolesRoot,
  bundledMekaSkillsRoot,
  findShadowedMojibakeDirectories,
} from './resourcePaths.js';

const log = createLogger('meka-projects:runtime-config');
const SAFE_SKILL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_DISCOVERED_SKILL_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KNOWN_POLICY_PROVIDER_REFS = new Set(['meka-host-risk-policy', 'meka-p4-boundary-policy']);
const MEKA_PLATFORM_SKILL_IDS = ['platform-capabilities', 'meka-submit-flow'] as const;
function isMekaPlatformSkillId(skillId: string): boolean {
  return (MEKA_PLATFORM_SKILL_IDS as readonly string[]).includes(skillId);
}
const PROJECT_REFERENCE_DESCRIPTION_MAX = 300;

interface ProjectRow {
  id: string;
  path: string | null;
  is_builtin: number;
}

interface RoleRow {
  id: string;
  project_id: string;
  is_builtin: number;
  file_path: string;
}

export interface MekaRuntimeSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  sourceDirectory: string;
  sourceEntryPath: string;
  derivedOnly?: boolean;
}

export interface MekaRuntimeConfig {
  projectId: string;
  roleId: string;
  roleDisplayName: string;
  promptText: string;
  skills: MekaRuntimeSkill[];
  mcp: MekaRoleMcpEntry[];
  policyProviderRefs: string[];
  projectReferences: readonly MekaProjectReference[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metadataKey(
  selection: Pick<MekaProjectDefaultMetadataSelection, 'rootPath' | 'sourcePath' | 'itemType'>,
): string {
  return `${selection.rootPath ?? ''}\0${selection.sourcePath}\0${selection.itemType}`;
}

function isLegacySkill(
  value: MekaRoleSkillSelection | MekaRoleSkillEntry,
): value is MekaRoleSkillEntry {
  return 'path' in value;
}

export function mergeMekaProjectRoleDefaults(
  role: MekaRoleFile,
  defaults: MekaProjectRoleDefaults,
): MekaRoleFile {
  if (role.useProjectDefaults !== true) return role;
  const excludedSkills = new Set(role.excludeDefaults?.skills ?? []);
  const excludedRules = new Set(role.excludeDefaults?.rules ?? []);
  const excludedMcp = new Set(role.excludeDefaults?.mcp ?? []);
  const excludedMetadata = new Set((role.excludeDefaults?.metadata ?? []).map(metadataKey));

  const skills = new Map<string, MekaRoleSkillSelection | MekaRoleSkillEntry>();
  for (const skillId of defaults.skills ?? []) {
    if (!excludedSkills.has(skillId)) skills.set(skillId, { skillId, enabled: true });
  }
  for (const entry of role.skills) {
    skills.set(isLegacySkill(entry) ? entry.id : entry.skillId, entry);
  }

  const rules = new Map<string, MekaRoleRule>();
  for (const rule of defaults.rules ?? []) {
    if (!excludedRules.has(rule.id)) rules.set(rule.id, rule);
  }
  for (const rule of role.rules ?? []) rules.set(rule.id, rule);

  const mcp = new Map<string, MekaRoleMcpEntry>();
  for (const entry of defaults.mcp ?? []) {
    if (!excludedMcp.has(entry.id)) mcp.set(entry.id, entry);
  }
  for (const entry of role.mcp) mcp.set(entry.id, entry);

  const metadata = new Map<string, MekaProjectMetadataSelection>();
  for (const entry of defaults.projectMetadataSelection ?? []) {
    if (!excludedMetadata.has(metadataKey(entry))) {
      metadata.set(metadataKey(entry), { ...entry, enabled: true });
    }
  }
  for (const entry of role.projectMetadataSelection ?? []) {
    metadata.set(metadataKey(entry), entry);
  }

  const framework = defaults.promptFramework?.trim();
  const ownPrompt = role.prompt?.trim();
  return {
    ...role,
    ...(framework ? { prompt: ownPrompt ? `${framework}\n\n${ownPrompt}` : framework } : {}),
    rules: [...rules.values()],
    skills: [...skills.values()],
    mcp: [...mcp.values()],
    projectMetadataSelection: [...metadata.values()],
  };
}

export function resolveRoleProjectMetadataSelections(
  role: MekaRoleFile,
  projectMetadata: readonly MekaProjectFile['metadata'][number][],
): MekaProjectMetadataSelection[] {
  const selections = new Map<string, MekaProjectMetadataSelection>();
  const retiredSubmitSources = new Set(projectMetadata
    .filter(item => item.itemType === 'skill' && item.name?.toLowerCase() === 'tool-p4-submit')
    .map(metadataKey));
  if (role.includeAllProjectMetadata === true) {
    for (const item of projectMetadata) {
      if (item.enabled === false) continue;
      const selection = {
        ...(item.rootPath ? { rootPath: item.rootPath } : {}),
        sourcePath: item.sourcePath,
        itemType: item.itemType,
        enabled: true,
      } satisfies MekaProjectMetadataSelection;
      selections.set(metadataKey(selection), selection);
    }
  }
  for (const selection of role.projectMetadataSelection ?? []) {
    selections.set(metadataKey(selection), selection);
  }
  return [...selections.values()].filter(selection => selection.itemType !== 'skill' || (
    path.posix.basename(path.posix.dirname(selection.sourcePath)).toLowerCase() !== 'tool-p4-submit' &&
    !retiredSubmitSources.has(metadataKey(selection))
  ));
}

function parseSkillMetadata(
  content: string,
  fallbackId: string,
): {
  name: string;
  description: string;
} {
  let data: Record<string, unknown>;
  try {
    data = matter(content).data as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `invalid Meka Skill frontmatter for ${fallbackId}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : fallbackId;
  const description = typeof data.description === 'string' ? data.description.trim() : '';
  return { name, description };
}

function normalizeDiscoveredSkillId(
  name: string,
  sourcePath: string,
  usedIds: ReadonlySet<string>,
): string {
  const normalize = (value: string) =>
    value
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const fallback = normalize(sourcePath) || 'project-skill';
  const base = (normalize(name) || fallback).slice(0, 64).replace(/-+$/g, '') || 'project-skill';
  let candidate = base;
  for (let duplicateIndex = 2; usedIds.has(candidate); duplicateIndex += 1) {
    const suffix = `-${duplicateIndex}`;
    candidate = `${base.slice(0, 64 - suffix.length).replace(/-+$/g, '')}${suffix}`;
  }
  if (!SAFE_DISCOVERED_SKILL_ID_RE.test(candidate)) {
    throw new Error(`invalid discovered Meka skill id: ${candidate}`);
  }
  return candidate;
}

export async function listBundledSkills(
  root = bundledMekaSkillsRoot(),
): Promise<Map<string, string>> {
  const result = new Map<string, string>();

  async function walk(directory: string): Promise<void> {
    let entries: Array<{
      name: string;
      isDirectory(): boolean;
      isFile(): boolean;
    }>;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const shadowedDirs = findShadowedMojibakeDirectories(
      entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    );
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (shadowedDirs.has(entry.name)) continue;
        await walk(absolute);
      } else if (entry.isFile() && entry.name === 'SKILL.md') {
        const id = path.basename(path.dirname(absolute));
        if (!SAFE_SKILL_ID_RE.test(id)) {
          throw new Error(`invalid bundled Meka skill id: ${id}`);
        }
        if (result.has(id)) throw new Error(`duplicate bundled Meka skill id: ${id}`);
        result.set(id, absolute);
      }
    }
  }

  await walk(root);
  return result;
}

async function readBundledRuntimeSkill(
  catalog: ReadonlyMap<string, string>,
  id: string,
): Promise<MekaRuntimeSkill> {
  const source = catalog.get(id);
  if (!source) throw new Error(`unknown bundled Meka skill: ${id}`);
  const content = await fs.readFile(source, 'utf8');
  const metadata = parseSkillMetadata(content, id);
  return {
    id,
    name: metadata.name,
    description: metadata.description,
    content,
    sourceDirectory: path.dirname(source),
    sourceEntryPath: source,
  };
}

export async function resolveMekaPlatformRuntimeSkills(): Promise<MekaRuntimeSkill[]> {
  const catalog = await listBundledSkills();
  return Promise.all(MEKA_PLATFORM_SKILL_IDS.map((id) => readBundledRuntimeSkill(catalog, id)));
}

async function resolveProjectWorkspace(project: ProjectRow): Promise<string | null> {
  const configuredPath = project.path?.trim();
  if (!configuredPath) return null;
  if (configuredPath === 'saga2') {
    return (await getMekaP4SettingsService().get()).p4RootPath;
  }
  return path.isAbsolute(configuredPath) ? path.resolve(configuredPath) : null;
}

type MekaProjectMetadataPathResolution =
  | { path: string }
  | { failure: 'root-not-configured' | 'escapes-root'; message: string };

function resolveProjectMetadataAbsolutePath(
  projectRoot: string | null,
  additionalRoots: readonly string[],
  selection: MekaProjectMetadataSelection,
): MekaProjectMetadataPathResolution | null {
  if (!projectRoot) return null;
  const roots = [path.resolve(projectRoot), ...additionalRoots.map((root) => path.resolve(root))];
  const root = path.resolve(selection.rootPath ?? projectRoot);
  const rootKey = (candidate: string) =>
    process.platform === 'win32'
      ? path.normalize(candidate).toLowerCase()
      : path.normalize(candidate);
  if (!roots.some((candidate) => rootKey(candidate) === rootKey(root))) {
    return {
      failure: 'root-not-configured',
      message: `Meka project metadata root is not configured: ${root}`,
    };
  }
  const candidate = path.resolve(root, ...selection.sourcePath.split('/'));
  const relative = path.relative(root, candidate);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    return {
      failure: 'escapes-root',
      message: `Meka project metadata escapes the project root: ${selection.sourcePath}`,
    };
  }
  return { path: candidate };
}

async function readProjectMetadataContent(
  absolutePath: string,
  selection: MekaProjectMetadataSelection,
): Promise<{ content: string; absolutePath: string } | null> {
  try {
    return { content: await fs.readFile(absolutePath, 'utf8'), absolutePath };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      log.warn('selected Meka project metadata is missing', {
        sourcePath: selection.sourcePath,
        itemType: selection.itemType,
      });
      return null;
    }
    throw error;
  }
}

type ConfiguredProjectMetadata = MekaProjectFile['metadata'][number];

function isUsableScopePath(value: string): boolean {
  const slashed = value.replace(/\\/g, '/').trim();
  if (!slashed) return false;
  if (path.posix.isAbsolute(slashed) || path.isAbsolute(slashed) || /^[A-Za-z]:/.test(slashed)) {
    return false;
  }
  return !slashed.split('/').includes('..');
}

function projectReferenceScope(
  selection: MekaProjectMetadataSelection,
  configuredMetadata: ConfiguredProjectMetadata | undefined,
): string {
  const normalize = (value: string): string => {
    const normalized = value
      .replace(/\\/g, '/')
      .trim()
      .replace(/^\.\//, '')
      .replace(/^\/+|\/+$/g, '');
    return normalized === '.' ? '' : normalized;
  };
  const subProjectPath = configuredMetadata?.subProjectPath;
  if (typeof subProjectPath === 'string' && subProjectPath.trim()) {
    if (isUsableScopePath(subProjectPath)) return normalize(subProjectPath);
    log.warn('ignoring unsafe Meka project metadata subProjectPath', {
      sourcePath: selection.sourcePath,
      subProjectPath,
    });
  }
  return normalize(path.posix.dirname(selection.sourcePath));
}

function projectReferenceDescription(
  selection: MekaProjectMetadataSelection,
  configuredMetadata: ConfiguredProjectMetadata | undefined,
): string {
  const candidates = [
    configuredMetadata?.description,
    configuredMetadata?.displayName,
    configuredMetadata?.name,
    selection.sourcePath,
  ];
  const description =
    candidates.find((value): value is string => typeof value === 'string' && value.trim() !== '') ??
    '';
  const collapsed = description.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= PROJECT_REFERENCE_DESCRIPTION_MAX) return collapsed;
  const characters = Array.from(collapsed);
  if (characters.length <= PROJECT_REFERENCE_DESCRIPTION_MAX) return collapsed;
  const head = characters.slice(0, PROJECT_REFERENCE_DESCRIPTION_MAX - 3).join('').trimEnd();
  return `${head}...`;
}

function compareProjectReferences(
  left: MekaProjectReference,
  right: MekaProjectReference,
): number {
  if (left.scope !== right.scope) return left.scope < right.scope ? -1 : 1;
  if (left.path !== right.path) return left.path < right.path ? -1 : 1;
  return 0;
}

function parseDiscoveredMcp(content: string, fallbackId: string): MekaRoleMcpEntry[] {
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) throw new Error(`Meka MCP metadata ${fallbackId} must be an object`);
  const container = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : isRecord(parsed.servers)
      ? parsed.servers
      : { [fallbackId]: parsed };
  return Object.entries(container).map(([id, raw]) => {
    if (!isRecord(raw)) throw new Error(`Meka MCP metadata ${id} must be an object`);
    if (!SAFE_SKILL_ID_RE.test(id)) throw new Error(`Meka MCP metadata has an invalid id: ${id}`);
    if (/unity/i.test(id)) {
      throw new Error(
        `Unity is CLI-only; a Unity MCP metadata entry is not supported: ${id}`,
      );
    }
    if (typeof raw.providerId === 'string') {
      if (!SAFE_SKILL_ID_RE.test(raw.providerId)) {
        throw new Error(`Meka MCP metadata ${id} has an invalid providerId`);
      }
      return { id, providerId: raw.providerId, enabled: true };
    }
    const transport =
      raw.transport === 'stdio' || raw.transport === 'sse' || raw.transport === 'http'
        ? raw.transport
        : typeof raw.command === 'string'
          ? 'stdio'
          : 'http';
    if (
      raw.args !== undefined &&
      (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== 'string'))
    ) {
      throw new Error(`Meka MCP metadata ${id} args must be an array of strings`);
    }
    if (transport === 'stdio' && (typeof raw.command !== 'string' || !raw.command.trim())) {
      throw new Error(`Meka MCP metadata ${id} requires command for stdio transport`);
    }
    if (transport !== 'stdio' && (typeof raw.url !== 'string' || !raw.url.trim())) {
      throw new Error(`Meka MCP metadata ${id} requires url for ${transport} transport`);
    }
    if (raw.env !== undefined && !isRecord(raw.env)) {
      throw new Error(`Meka MCP metadata ${id} env must be an object`);
    }
    if (isRecord(raw.env)) {
      for (const [name, value] of Object.entries(raw.env)) {
        if (typeof value !== 'string' || !SECRET_REFERENCE_RE.test(value)) {
          throw new Error(
            `Meka MCP metadata ${id} env.${name} contains a raw value; use {{secret:name}}`,
          );
        }
      }
    }
    return {
      id,
      transport,
      enabled: true,
      ...(typeof raw.command === 'string' ? { command: raw.command } : {}),
      ...(Array.isArray(raw.args) && raw.args.every((item) => typeof item === 'string')
        ? { args: raw.args as string[] }
        : {}),
      ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
      ...(isRecord(raw.env) && Object.values(raw.env).every((item) => typeof item === 'string')
        ? { env: raw.env as Record<string, string> }
        : {}),
    };
  });
}

function roleManifestDirectory(row: RoleRow): string {
  if (row.is_builtin === 1) return bundledMekaRolesRoot();
  const configured = row.file_path.trim();
  if (path.isAbsolute(configured)) return path.dirname(path.resolve(configured));
  return path.dirname(path.resolve(app.getPath('userData'), configured));
}

async function readRoleRelativeFile(row: RoleRow, relativePath: string): Promise<string> {
  return fs.readFile(resolveRoleRelativePath(row, relativePath), 'utf8');
}

function resolveRoleRelativePath(row: RoleRow, relativePath: string): string {
  const root = path.resolve(roleManifestDirectory(row));
  const candidate = path.resolve(root, relativePath);
  const relative = path.relative(root, candidate);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`Meka role resource escapes the role directory: ${relativePath}`);
  }
  return candidate;
}

function mergeSkills(
  current: readonly (MekaRoleSkillSelection | MekaRoleSkillEntry)[],
  required: readonly (MekaRoleSkillSelection | MekaRoleSkillEntry)[],
): Array<MekaRoleSkillSelection | MekaRoleSkillEntry> {
  const key = (entry: MekaRoleSkillSelection | MekaRoleSkillEntry) =>
    isLegacySkill(entry) ? entry.id : entry.skillId;
  const merged = new Map(current.map((entry) => [key(entry), entry]));
  for (const entry of required) merged.set(key(entry), entry);
  return [...merged.values()];
}

export function resolveBundledSkillSelections(
  role: Pick<MekaRoleFile, 'skills' | 'includeAllBundledSkills'>,
  catalog: ReadonlyMap<string, string>,
): Array<MekaRoleSkillSelection | MekaRoleSkillEntry> {
  if (role.includeAllBundledSkills !== true) return role.skills;
  return mergeSkills(
    [...catalog.keys()].map((skillId): MekaRoleSkillSelection => ({ skillId, enabled: true })),
    role.skills,
  );
}

function skillSelectionKey(entry: MekaRoleSkillSelection | MekaRoleSkillEntry): string {
  return isLegacySkill(entry) ? entry.id : entry.skillId;
}

function withoutDerivedEntries<T>(
  current: readonly T[],
  derived: readonly T[],
  key: (entry: T) => string,
): T[] {
  const derivedByKey = new Map(derived.map((entry) => [key(entry), entry]));
  return current.filter((entry) => {
    const candidate = derivedByKey.get(key(entry));
    return candidate === undefined || !isDeepStrictEqual(candidate, entry);
  });
}

export function stripSelectAllDerivedEntries(
  manifest: MekaRoleManifestFile,
  projectFile: MekaProjectFile,
  catalog: ReadonlyMap<string, string>,
): MekaRoleManifestFile {
  if (
    manifest.useProjectDefaults !== true &&
    manifest.includeAllProjectMetadata !== true &&
    manifest.includeAllBundledSkills !== true
  ) {
    return manifest;
  }
  const switchesOnly: MekaRoleFile = {
    ...manifest,
    rules: [],
    skills: [],
    mcp: [],
    projectMetadataSelection: [],
  };
  const merged = mergeMekaProjectRoleDefaults(switchesOnly, projectFile.roleDefaults ?? {});
  const derived: MekaRoleFile = {
    ...merged,
    projectMetadataSelection: resolveRoleProjectMetadataSelections(merged, projectFile.metadata),
    skills: resolveBundledSkillSelections(merged, catalog),
  };
  const framework =
    manifest.useProjectDefaults === true ? projectFile.roleDefaults?.promptFramework?.trim() : '';
  const prompt = manifest.prompt ?? '';
  const derivedPromptPrefix = framework ? `${framework}\n\n` : '';
  const promptPatch: Partial<Pick<MekaRoleManifestFile, 'prompt'>> = !framework
    ? {}
    : prompt === framework
      ? { prompt: '' }
      : prompt.startsWith(derivedPromptPrefix)
        ? { prompt: prompt.slice(derivedPromptPrefix.length) }
        : {};
  return {
    ...manifest,
    ...promptPatch,
    skills: withoutDerivedEntries(manifest.skills, derived.skills, skillSelectionKey),
    mcp: withoutDerivedEntries(manifest.mcp, derived.mcp, (entry) => entry.id),
    ...(manifest.rules
      ? { rules: withoutDerivedEntries(manifest.rules, derived.rules ?? [], (rule) => rule.id) }
      : {}),
    ...(manifest.projectMetadataSelection
      ? {
          projectMetadataSelection: withoutDerivedEntries(
            manifest.projectMetadataSelection,
            derived.projectMetadataSelection ?? [],
            metadataKey,
          ),
        }
      : {}),
  };
}

async function resolveRoleFile(row: RoleRow, projectFile: MekaProjectFile): Promise<MekaRoleFile> {
  if (row.is_builtin === 1 && row.id === mekaDefaultRoleId(row.project_id)) {
    return mekaDefaultRoleManifest(row.project_id);
  }
  if (row.is_builtin === 1) {
    const snapshot = projectFile.builtinRoles?.find((role) => role.id === row.id);
    return snapshot ?? (await readBuiltinRoleManifestOrProjectDefault(row.id, row.project_id));
  }
  const manifest = await readCustomRoleManifest(row.id, app.getPath('userData'), row.project_id);
  if (!manifest) throw new Error(`Meka role manifest is missing: ${row.id}`);
  return manifest;
}

export async function resolveMekaRuntimeConfig(
  projectId: string,
  roleId: string,
): Promise<MekaRuntimeConfig> {
  const db = getDbClient();
  const [project, role] = await Promise.all([
    db.queryOne<ProjectRow>('SELECT id, path, is_builtin FROM meka_projects WHERE id = ?', [
      projectId,
    ]),
    db.queryOne<RoleRow>(
      'SELECT id, project_id, is_builtin, file_path FROM meka_roles WHERE id = ?',
      [roleId],
    ),
  ]);
  if (!project) throw new Error(`Meka project not found: ${projectId}`);
  if (!role) throw new Error(`Meka role not found: ${roleId}`);
  if (role.project_id !== project.id) {
    throw new Error(`Meka role ${roleId} does not belong to project ${projectId}`);
  }

  const projectRoot = await resolveProjectWorkspace(project);
  const projectFile = await readEffectiveProjectConfig({
    projectId: project.id,
    isBuiltin: project.is_builtin === 1,
    projectRoot: projectRoot ?? '',
    appIsPackaged: app.isPackaged,
  });
  if (!projectFile) throw new Error(`Meka project config is missing: ${projectId}`);

  const roleFile = mergeMekaProjectRoleDefaults(
    await resolveRoleFile(role, projectFile),
    projectFile.roleDefaults ?? {},
  );
  const explicitMetadataKeys = new Set(
    (roleFile.projectMetadataSelection ?? []).map((selection) => metadataKey(selection)),
  );
  roleFile.projectMetadataSelection = resolveRoleProjectMetadataSelections(
    roleFile,
    projectFile.metadata,
  );
  const catalog = await listBundledSkills();
  const skills = new Map<string, MekaRuntimeSkill>();
  const prompts: string[] = [];
  const mcp = new Map<string, MekaRoleMcpEntry>();
  const additionalRoots = projectFile.basic.additionalPaths ?? [];
  const projectMetadata = new Map(projectFile.metadata.map((item) => [metadataKey(item), item]));

  if (roleFile.prompt?.trim()) prompts.push(roleFile.prompt.trim());
  for (const rule of roleFile.rules ?? []) {
    if (rule.enabled && rule.text.trim()) prompts.push(rule.text.trim());
  }
  for (const fragment of roleFile.promptFragments ?? []) {
    if (!fragment.path.trim()) {
      throw new Error(`Meka role prompt fragment ${fragment.id} has an empty path`);
    }
    let content: string;
    try {
      content = await readRoleRelativeFile(role, fragment.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      log.warn('skipping a missing Meka role prompt fragment', {
        projectId,
        roleId,
        fragmentId: fragment.id,
        path: fragment.path,
      });
      continue;
    }
    prompts.push(content.trim());
  }

  const explicitSkillKeys = new Set(roleFile.skills.map(skillSelectionKey));
  const skillSelections = resolveBundledSkillSelections(roleFile, catalog);

  for (const selected of skillSelections) {
    if (isLegacySkill(selected)) {
      if (!SAFE_SKILL_ID_RE.test(selected.id)) {
        throw new Error(`invalid path-based Meka role skill id: ${selected.id}`);
      }
      const source = resolveRoleRelativePath(role, selected.path);
      const content = await fs.readFile(source, 'utf8');
      const metadata = parseSkillMetadata(content, selected.id);
      skills.set(selected.id, {
        id: selected.id,
        name: metadata.name,
        description: selected.description ?? metadata.description,
        content,
        sourceDirectory: path.dirname(source),
        sourceEntryPath: source,
      });
      continue;
    }
    if (!selected.enabled) continue;
    if (!catalog.has(selected.skillId) && !isMekaPlatformSkillId(selected.skillId)) {
      log.warn('skipping an unknown bundled Meka skill selected by the role', {
        projectId,
        roleId,
        skillId: selected.skillId,
      });
      continue;
    }
    const runtimeSkill = await readBundledRuntimeSkill(catalog, selected.skillId);
    skills.set(
      selected.skillId,
      explicitSkillKeys.has(selected.skillId) ? runtimeSkill : { ...runtimeSkill, derivedOnly: true },
    );
  }

  for (const entry of roleFile.mcp) {
    if (/unity/i.test(entry.id)) {
      throw new Error(`Unity is CLI-only; a Unity MCP role entry is not supported: ${entry.id}`);
    }
    if (entry.enabled !== false) mcp.set(entry.id, entry);
  }

  const projectReferences = new Map<string, MekaProjectReference>();

  for (const selection of roleFile.projectMetadataSelection ?? []) {
    if (!selection.enabled) continue;
    const selectionKey = metadataKey(selection);
    const isExplicitSelection = explicitMetadataKeys.has(selectionKey);
    const configuredMetadata = projectMetadata.get(selectionKey);
    if (configuredMetadata?.enabled === false) continue;
    const itemType = selection.itemType;
    if (
      itemType !== 'agents-md' &&
      itemType !== 'rule' &&
      itemType !== 'skill' &&
      itemType !== 'mcp'
    ) {
      const exhaustive: never = itemType;
      throw new Error(`unsupported Meka project metadata type: ${String(exhaustive)}`);
    }
    const resolution = resolveProjectMetadataAbsolutePath(projectRoot, additionalRoots, selection);
    if (resolution === null) continue;
    if ('failure' in resolution) {
      if (resolution.failure === 'root-not-configured' && !isExplicitSelection) {
        log.warn('skipping Meka project metadata whose root is no longer configured', {
          metadataKey: selectionKey,
          sourcePath: selection.sourcePath,
          itemType,
          rootPath: selection.rootPath,
        });
        continue;
      }
      throw new Error(resolution.message);
    }
    const absolutePath = resolution.path;
    try {
      const resolvedMetadata = await readProjectMetadataContent(absolutePath, selection);
      if (resolvedMetadata === null) continue;
      switch (itemType) {
        case 'agents-md':
        case 'rule':
          projectReferences.set(selectionKey, {
            scope: projectReferenceScope(selection, configuredMetadata),
            path: resolvedMetadata.absolutePath,
            description: projectReferenceDescription(selection, configuredMetadata),
            itemType,
          });
          break;
        case 'skill': {
          const fallbackId = path.posix.basename(path.posix.dirname(selection.sourcePath));
          const metadata = parseSkillMetadata(resolvedMetadata.content, fallbackId);
          const id = normalizeDiscoveredSkillId(
            configuredMetadata?.name ?? metadata.name,
            selection.sourcePath,
            new Set(skills.keys()),
          );
          skills.set(id, {
            id,
            name: configuredMetadata?.displayName ?? metadata.name,
            description:
              configuredMetadata?.description ?? metadata.description ?? selection.sourcePath,
            content: resolvedMetadata.content,
            ...(isExplicitSelection ? {} : { derivedOnly: true }),
            sourceDirectory: path.dirname(
              path.resolve(
                selection.rootPath ?? projectRoot ?? '',
                ...selection.sourcePath.split('/'),
              ),
            ),
            sourceEntryPath: path.resolve(
              selection.rootPath ?? projectRoot ?? '',
              ...selection.sourcePath.split('/'),
            ),
          });
          break;
        }
        case 'mcp': {
          const discovered = parseDiscoveredMcp(
            resolvedMetadata.content,
            configuredMetadata?.name ?? path.posix.basename(selection.sourcePath),
          );
          for (const entry of discovered) {
            if (mcp.has(entry.id)) {
              throw new Error(`duplicate discovered Meka MCP id: ${entry.id}`);
            }
          }
          for (const entry of discovered) mcp.set(entry.id, entry);
          break;
        }
      }
    } catch (error) {
      if (isExplicitSelection) throw error;
      log.warn('skipping unparsable Meka project metadata from includeAllProjectMetadata', {
        metadataKey: selectionKey,
        sourcePath: selection.sourcePath,
        itemType,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const policyProviderRefs = [...(roleFile.policyProviderRefs ?? [])];
  for (const ref of policyProviderRefs) {
    if (!KNOWN_POLICY_PROVIDER_REFS.has(ref)) {
      throw new Error(`unknown Meka policy provider: ${ref}`);
    }
  }

  return {
    projectId,
    roleId,
    roleDisplayName: roleFile.displayName,
    promptText: prompts.filter(Boolean).join('\n\n'),
    skills: [...skills.values()],
    mcp: [...mcp.values()],
    policyProviderRefs,
    projectReferences: [...projectReferences.values()].sort(compareProjectReferences),
  };
}
