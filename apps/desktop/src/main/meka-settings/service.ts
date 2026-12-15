import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  MEKA_P4_SUBFOLDERS,
  type MekaP4Settings,
  type MekaP4Subfolder,
} from '../../shared/meka-settings.js';
import type { RemoteProjectBackend } from '../../shared/remoteProjectBackend.js';
import { isRemoteProjectBackend, resolveRemoteProjectBackend } from './remoteProjectBackend.js';

type JsonRecord = Record<string, unknown>;

export interface MekaP4SettingsServiceDeps {
  configPath: string;
  readFile?: (filePath: string) => Promise<string | null>;
  writeFile?: (filePath: string, content: string) => Promise<void>;
  mkdir?: (directoryPath: string) => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
  unlink?: (filePath: string) => Promise<void>;
  statDirectory?: (directoryPath: string) => Promise<boolean>;
  readdir?: (directoryPath: string) => Promise<string[]>;
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRootPath(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizeSubfolders(value: unknown): MekaP4Subfolder[] {
  if (!isRecord(value)) return [];
  return MEKA_P4_SUBFOLDERS.filter(({ name }) =>
    Object.prototype.hasOwnProperty.call(value, name),
  ).map(({ name }) => ({ name }));
}

async function defaultReadFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function createMekaP4SettingsService(deps: MekaP4SettingsServiceDeps) {
  const readFile = deps.readFile ?? defaultReadFile;
  const writeFile =
    deps.writeFile ?? ((filePath, content) => fs.writeFile(filePath, content, 'utf8'));
  const mkdir =
    deps.mkdir ??
    ((directoryPath) => fs.mkdir(directoryPath, { recursive: true }).then(() => undefined));
  const rename = deps.rename ?? ((from, to) => fs.rename(from, to));
  const unlink =
    deps.unlink ??
    (async (filePath) => {
      try {
        await fs.unlink(filePath);
      } catch {
      }
    });
  const statDirectory =
    deps.statDirectory ??
    (async (directoryPath) => {
      try {
        return (await fs.stat(directoryPath)).isDirectory();
      } catch {
        return false;
      }
    });
  const readdir = deps.readdir ?? ((directoryPath) => fs.readdir(directoryPath));
  let tempSequence = 0;
  let writeTail: Promise<unknown> = Promise.resolve();

  async function loadRaw(): Promise<JsonRecord> {
    const content = await readFile(deps.configPath);
    if (!content) return {};
    const parsed: unknown = JSON.parse(content);
    return isRecord(parsed) ? parsed : {};
  }

  function toView(raw: JsonRecord): MekaP4Settings {
    const p4RootPath = normalizeRootPath(raw.p4RootPath);
    const subfolders = normalizeSubfolders(raw.subfolders);
    return {
      p4RootPath,
      localServerPath: normalizeRootPath(raw.localServerPath),
      revertP4AfterShelve: raw.revertP4AfterShelve !== false,
      subfolders,
      extraDirs: p4RootPath ? subfolders.map(({ name }) => path.join(p4RootPath, name)) : [],
      readOnlyBecauseFutureSchema: typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1,
      ...resolveRemoteProjectBackend(raw.remoteProjectBackend),
    };
  }

  async function readView(raw: JsonRecord): Promise<MekaP4Settings> {
    const view = toView(raw);
    if (!view.p4RootPath) return view;
    try {
      const entries = new Set(await readdir(view.p4RootPath));
      const matched = new Set(view.subfolders.map(({ name }) => name));
      for (const { name } of MEKA_P4_SUBFOLDERS) {
        if (entries.has(name)) matched.add(name);
      }
      const subfolders = MEKA_P4_SUBFOLDERS.filter(({ name }) => matched.has(name)).map(
        ({ name }) => ({ name }),
      );
      return {
        ...view,
        subfolders,
        extraDirs: subfolders.map(({ name }) => path.join(view.p4RootPath!, name)),
      };
    } catch {
      return view;
    }
  }

  async function get(): Promise<MekaP4Settings> {
    return readView(await loadRaw());
  }

  async function setP4RootPath(directoryPath: string): Promise<MekaP4Settings> {
    const normalizedPath = directoryPath.trim();
    if (!path.isAbsolute(normalizedPath) || !(await statDirectory(normalizedPath))) {
      throw new Error('P4 root must be an existing absolute directory');
    }

    const entries = new Set(await readdir(normalizedPath));
    const matched = MEKA_P4_SUBFOLDERS.filter(({ name }) => entries.has(name));
    return update({
      p4RootPath: normalizedPath,
      subfolders: Object.fromEntries(matched.map(({ name }) => [name, true])),
    });
  }

  async function setLocalServerPath(directoryPath: string | null): Promise<MekaP4Settings> {
    const trimmed = directoryPath?.trim();
    if (!trimmed) return update({ localServerPath: null });
    if (trimmed.includes('\0') || !path.isAbsolute(trimmed)) {
      throw new Error('Local server path must be an existing absolute directory');
    }
    const localServerPath = path.normalize(trimmed);
    if (!await statDirectory(localServerPath)) {
      throw new Error('Local server path must be an existing absolute directory');
    }
    return update({ localServerPath });
  }

  function update(patch: JsonRecord): Promise<MekaP4Settings> {
    const result = writeTail.then(async () => {
      const raw = await loadRaw();
      if (typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1) {
        throw new Error(`Meka settings schemaVersion ${raw.schemaVersion} is newer than this app and is read-only`);
      }
      const next = { ...raw, schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : 1, ...patch };
      await mkdir(path.dirname(deps.configPath));
      const tempPath = `${deps.configPath}.tmp-${process.pid}-${++tempSequence}`;
      try {
        await writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`);
        await rename(tempPath, deps.configPath);
      } catch (error) {
        await unlink(tempPath);
        throw error;
      }
      return readView(next);
    });
    writeTail = result.catch(() => undefined);
    return result;
  }

  async function getRemoteProjectBackend() {
    const override = resolveRemoteProjectBackend(undefined);
    if (override.remoteProjectBackendSource === 'env') return override.remoteProjectBackend;
    return resolveRemoteProjectBackend((await loadRaw()).remoteProjectBackend).remoteProjectBackend;
  }

  async function setRemoteProjectBackend(backend: RemoteProjectBackend): Promise<MekaP4Settings> {
    if (!isRemoteProjectBackend(backend)) throw new Error('Invalid remote project backend');
    return update({ remoteProjectBackend: backend });
  }

  return { get, setP4RootPath, setLocalServerPath, getRemoteProjectBackend, setRemoteProjectBackend,
    setRevertP4AfterShelve: (enabled: boolean) => update({ revertP4AfterShelve: enabled }) };
}

export type MekaP4SettingsService = ReturnType<typeof createMekaP4SettingsService>;
