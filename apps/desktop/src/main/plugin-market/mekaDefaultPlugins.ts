import fs from 'node:fs';
import path from 'node:path';

export const MEKA_DEFAULT_PLUGINS_SCHEMA_VERSION = 1;
export const MEKA_DEFAULT_PLUGINS_MAX_COUNT = 32;
export const MEKA_DEFAULT_PLUGINS_MAX_BYTES = 64 * 1024;

const MEKA_DEFAULT_PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface MekaDefaultPluginEntry {
  ghostId: string;
  name?: string;
}

export interface MekaDefaultPluginsManifest {
  schemaVersion: number;
  plugins: MekaDefaultPluginEntry[];
}

export interface ResolveMekaDefaultPluginsPathInput {
  isPackaged: boolean;
  appPath: string;
  resourcesPath: string;
}

export function resolveMekaDefaultPluginsPath(input: ResolveMekaDefaultPluginsPathInput): string {
  return input.isPackaged
    ? path.join(input.resourcesPath, 'meka', 'default-plugins.json')
    : path.join(input.appPath, 'resources', 'meka', 'default-plugins.json');
}

export function parseMekaDefaultPluginsManifest(
  raw: unknown,
): { ok: true; ghostIds: string[]; entries: MekaDefaultPluginEntry[] } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'manifest must be an object' };
  }
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== MEKA_DEFAULT_PLUGINS_SCHEMA_VERSION) {
    return { ok: false, reason: 'unsupported schemaVersion' };
  }
  if (!Array.isArray(record.plugins)) return { ok: false, reason: 'plugins must be an array' };
  if (record.plugins.length === 0) return { ok: false, reason: 'plugins must not be empty' };
  if (record.plugins.length > MEKA_DEFAULT_PLUGINS_MAX_COUNT) {
    return { ok: false, reason: 'too many plugins' };
  }
  const seen = new Set<string>();
  const entries: MekaDefaultPluginEntry[] = [];
  for (const [index, item] of record.plugins.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, reason: `plugins[${index}] must be an object` };
    }
    const plugin = item as Record<string, unknown>;
    const ghostId = typeof plugin.ghostId === 'string' ? plugin.ghostId.trim() : '';
    if (!MEKA_DEFAULT_PLUGIN_ID_PATTERN.test(ghostId)) {
      return { ok: false, reason: `plugins[${index}].ghostId is invalid` };
    }
    if (seen.has(ghostId)) return { ok: false, reason: `duplicate plugin ghostId: ${ghostId}` };
    seen.add(ghostId);
    const name = typeof plugin.name === 'string' ? plugin.name.trim() : '';
    if (name.length > 120) return { ok: false, reason: `plugins[${index}].name is too long` };
    entries.push(name ? { ghostId, name } : { ghostId });
  }
  return { ok: true, ghostIds: entries.map((entry) => entry.ghostId), entries };
}

export type ReadMekaDefaultPluginsResult =
  | { ok: true; ghostIds: string[]; entries: MekaDefaultPluginEntry[] }
  | { ok: false; reason: 'missing' | 'unreadable' | 'invalid'; detail: string };

export function readMekaDefaultPlugins(filePath: string): ReadMekaDefaultPluginsResult {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: false, reason: 'missing', detail: filePath };
    return {
      ok: false,
      reason: 'unreadable',
      detail: code || (error instanceof Error ? error.message : String(error)),
    };
  }
  if (!stat.isFile()) return { ok: false, reason: 'unreadable', detail: 'not a regular file' };
  if (stat.size > MEKA_DEFAULT_PLUGINS_MAX_BYTES) {
    return { ok: false, reason: 'invalid', detail: 'manifest exceeds size limit' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      reason: 'invalid',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const validated = parseMekaDefaultPluginsManifest(parsed);
  if (!validated.ok) return { ok: false, reason: 'invalid', detail: validated.reason };
  return { ok: true, ghostIds: validated.ghostIds, entries: validated.entries };
}
