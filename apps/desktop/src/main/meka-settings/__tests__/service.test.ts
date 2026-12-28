import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import { createMekaP4SettingsService } from '../service';

const p4Root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-meka-p4-settings-'));
const P4_ROOT_SUBFOLDERS = ['saga2_design', 'saga2_unity', 'saga2_pm', 'unrelated'];
for (const name of P4_ROOT_SUBFOLDERS) fs.mkdirSync(path.join(p4Root, name));

afterAll(() => {
  fs.rmSync(p4Root, { recursive: true, force: true });
});

function createHarness(initial?: Record<string, unknown>) {
  const files = new Map<string, string>();
  const configPath = path.join(
    os.tmpdir(),
    'cindy-meka-settings-user-data',
    'meka-assistant-settings.json',
  );
  if (initial) files.set(configPath, JSON.stringify(initial));
  const service = createMekaP4SettingsService({
    configPath,
    readFile: vi.fn(async (filePath) => files.get(filePath) ?? null),
    writeFile: vi.fn(async (filePath, content) => {
      files.set(filePath, content);
    }),
    mkdir: vi.fn(async () => undefined),
    rename: vi.fn(async (from, to) => {
      const content = files.get(from);
      if (content === undefined) throw new Error('missing temp file');
      files.set(to, content);
      files.delete(from);
    }),
    unlink: vi.fn(async (filePath) => {
      files.delete(filePath);
    }),
  });
  return { service, files, configPath };
}

describe('Meka P4 settings compatibility', () => {
  it('defaults to restoring files and persists an explicit preference without replacing other fields', async () => {
    const { service, files, configPath } = createHarness({ schemaVersion: 1, routerUrl: 'https://router.example' });
    await expect(service.get()).resolves.toMatchObject({ revertP4AfterShelve: true });
    await expect(service.setRevertP4AfterShelve(false)).resolves.toMatchObject({ revertP4AfterShelve: false });
    await expect(service.get()).resolves.toMatchObject({ revertP4AfterShelve: false });
    expect(JSON.parse(files.get(configPath)!)).toMatchObject({ routerUrl: 'https://router.example', revertP4AfterShelve: false });
    const future = createHarness({ schemaVersion: 99 });
    await expect(future.service.get()).resolves.toMatchObject({ revertP4AfterShelve: true, readOnlyBecauseFutureSchema: true });
    await expect(future.service.setRevertP4AfterShelve(false)).rejects.toThrow('read-only');
  });
  it('reads the original Meka file shape and resolves matched directories', async () => {
    const { service } = createHarness({
      schemaVersion: 1,
      p4RootPath: p4Root,
      subfolders: { saga2_design: true, saga2_json: false },
    });

    await expect(service.get()).resolves.toMatchObject({
      p4RootPath: p4Root,
      localServerPath: null,
      subfolders: [
        { name: 'saga2_design' },
        { name: 'saga2_json' },
        { name: 'saga2_unity' },
        { name: 'saga2_pm' },
      ],
      readOnlyBecauseFutureSchema: false,
    });
  });

  it('updates only P4-owned fields and preserves deferred Router/Design data', async () => {
    const { service, files, configPath } = createHarness({
      schemaVersion: 1,
      localServerPath: path.join(p4Root, 'unrelated'),
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
      projectRemoteInstanceIds: { p1: ['remote-1'] },
    });

    await service.setP4RootPath(p4Root);
    const persisted = JSON.parse(files.get(configPath)!);
    expect(persisted).toMatchObject({
      schemaVersion: 1,
      p4RootPath: p4Root,
      localServerPath: path.join(p4Root, 'unrelated'),
      subfolders: { saga2_design: true, saga2_unity: true, saga2_pm: true },
      routerUrl: 'https://router.example',
      routerUsername: 'meka-user',
      mekadesignConfigured: true,
      projectRemoteInstanceIds: { p1: ['remote-1'] },
    });
  });

  it('discovers saga2_pm for an already-configured P4 root without requiring reselection', async () => {
    const { service, files, configPath } = createHarness({
      schemaVersion: 1,
      p4RootPath: p4Root,
      subfolders: {
        saga2_design: true,
        saga2_json: true,
        saga2_unity: true,
      },
    });
    const before = files.get(configPath);

    await expect(service.get()).resolves.toMatchObject({
      subfolders: [
        { name: 'saga2_design' },
        { name: 'saga2_json' },
        { name: 'saga2_unity' },
        { name: 'saga2_pm' },
      ],
      extraDirs: expect.arrayContaining([path.join(p4Root, 'saga2_pm')]),
    });
    expect(files.get(configPath)).toBe(before);
  });

  it('rejects a relative path or a directory that does not exist', async () => {
    const { service, files, configPath } = createHarness({
      schemaVersion: 1,
      p4RootPath: p4Root,
    });
    const before = files.get(configPath);
    const missingRoot = path.join(p4Root, 'saga2_json_not_checked_out');

    expect(fs.existsSync(missingRoot)).toBe(false);
    await expect(service.setP4RootPath(missingRoot)).rejects.toThrow(
      'P4 root must be an existing absolute directory',
    );
    await expect(service.setP4RootPath(path.join('relative', 'saga2_project'))).rejects.toThrow(
      'P4 root must be an existing absolute directory',
    );
    expect(files.get(configPath)).toBe(before);
  });

  it('keeps future-schema files read-only and byte-identical', async () => {
    const { service, files, configPath } = createHarness({
      schemaVersion: 2,
      futureOnly: { keep: true },
    });
    const original = files.get(configPath);

    await expect(service.setP4RootPath(p4Root)).rejects.toThrow('read-only');
    expect(files.get(configPath)).toBe(original);
  });
});

describe('SAGA2 local server path', () => {
  const serverPath = path.join(p4Root, 'unrelated');

  it('saves a normalized directory while preserving the original configuration and P4 reference directories', async () => {
    const original = { schemaVersion: 1, p4RootPath: p4Root, subfolders: { saga2_design: true },
      routerUrl: 'https://router.example', unknownSettings: { retained: true } };
    const { service, files, configPath } = createHarness(original);
    const before = await service.get();
    const result = await service.setLocalServerPath(`  ${p4Root}${path.sep}.${path.sep}unrelated  `);
    expect(result).toEqual({ ...before, localServerPath: serverPath });
    expect(result.extraDirs).not.toContain(serverPath);
    expect(JSON.parse(files.get(configPath)!)).toEqual({ ...original, localServerPath: serverPath });
    expect(files.size).toBe(1);
  });

  it('rejects relative, missing, file and NUL paths without persisting any change', async () => {
    const filePath = path.join(p4Root, 'not-a-directory.txt');
    const missing = path.join(p4Root, 'missing-server');
    fs.writeFileSync(filePath, 'fixture', 'utf8');
    const { service, files, configPath } = createHarness({ schemaVersion: 1, localServerPath: serverPath });
    const before = files.get(configPath);
    for (const invalid of [path.join('relative', 'server'), missing, filePath, `${serverPath}\0`]) {
      await expect(service.setLocalServerPath(invalid)).rejects.toThrow('existing absolute directory');
    }
    expect(files.get(configPath)).toBe(before);
    expect(files.size).toBe(1);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it.each([null, '', ' \t '])('clears the stored path with %j', async value => {
    const { service, files, configPath } = createHarness({ schemaVersion: 1, p4RootPath: p4Root, localServerPath: serverPath, nested: { keep: true } });
    await expect(service.setLocalServerPath(value)).resolves.toMatchObject({ p4RootPath: p4Root, localServerPath: null });
    expect(JSON.parse(files.get(configPath)!)).toEqual({ schemaVersion: 1, p4RootPath: p4Root, localServerPath: null, nested: { keep: true } });
  });

  it('keeps a missing saved directory visible and re-reads the path on each fetch', async () => {
    const nonexistent = path.join(p4Root, 'removed-server');
    const { service, files, configPath } = createHarness({ schemaVersion: 1, localServerPath: nonexistent });
    await expect(service.get()).resolves.toMatchObject({ localServerPath: nonexistent, extraDirs: [] });
    const empty = JSON.stringify({ schemaVersion: 1, localServerPath: '  ' });
    files.set(configPath, empty);
    await expect(service.get()).resolves.toMatchObject({ localServerPath: null });
    expect(files.get(configPath)).toBe(empty);
  });

  it('blocks both setting and clearing on a future schema', async () => {
    const { service, files, configPath } = createHarness({ schemaVersion: 2, localServerPath: serverPath, futureOnly: { keep: true } });
    const before = files.get(configPath);
    await expect(service.get()).resolves.toMatchObject({ localServerPath: serverPath, readOnlyBecauseFutureSchema: true });
    await expect(service.setLocalServerPath(p4Root)).rejects.toThrow('read-only');
    await expect(service.setLocalServerPath(null)).rejects.toThrow('read-only');
    expect(files.get(configPath)).toBe(before);
  });

  it('serializes server and backend changes in the same file', async () => {
    const { service, files, configPath } = createHarness({ schemaVersion: 1, localServerPath: serverPath });
    await Promise.all([service.setLocalServerPath(null), service.setRemoteProjectBackend('psb'), service.setP4RootPath(p4Root)]);
    expect(JSON.parse(files.get(configPath)!)).toMatchObject({ schemaVersion: 1, localServerPath: null, remoteProjectBackend: 'psb', p4RootPath: p4Root });
  });
});

describe('Meka P4 split-file machine and account storage', () => {
  const serverPath = path.join(p4Root, 'unrelated');

  function createSplitHarness(options?: {
    localInitial?: Record<string, unknown>;
    accountInitial?: Record<string, unknown>;
    readable?: boolean;
    writable?: boolean;
  }) {
    const files = new Map<string, string>();
    const localPath = path.join(os.tmpdir(), 'cindy-meka-split', 'meka-workspace-paths.json');
    const accountPath = path.join(os.tmpdir(), 'cindy-meka-split', 'owners', 'owner-a', 'meka-assistant-settings.json');
    if (options?.localInitial) files.set(localPath, JSON.stringify(options.localInitial));
    if (options?.accountInitial) files.set(accountPath, JSON.stringify(options.accountInitial));
    let readable = options?.readable ?? true;
    let writable = options?.writable ?? true;
    const readFile = vi.fn(async (filePath: string) => files.get(filePath) ?? null);
    const service = createMekaP4SettingsService({
      configPath: localPath,
      accountConfigPath: accountPath,
      isAccountReadable: () => readable,
      isAccountWritable: () => writable,
      readFile,
      writeFile: vi.fn(async (filePath, content) => {
        files.set(filePath, content);
      }),
      mkdir: vi.fn(async () => undefined),
      rename: vi.fn(async (from, to) => {
        const content = files.get(from);
        if (content === undefined) throw new Error('missing temp file');
        files.set(to, content);
        files.delete(from);
      }),
      unlink: vi.fn(async (filePath) => {
        files.delete(filePath);
      }),
    });
    return {
      service,
      files,
      localPath,
      accountPath,
      readFile,
      setReadable: (value: boolean) => { readable = value; },
      setWritable: (value: boolean) => { writable = value; },
    };
  }

  it('writes local workspace paths only to the machine file and remote backend only to the account file', async () => {
    const { service, files, localPath, accountPath } = createSplitHarness({
      accountInitial: { schemaVersion: 1, routerUrl: 'https://router.example', remoteProjectBackend: 'psb' },
    });

    await service.setP4RootPath(p4Root);
    await service.setLocalServerPath(serverPath);
    await service.setRevertP4AfterShelve(false);

    expect(JSON.parse(files.get(localPath)!)).toMatchObject({
      schemaVersion: 1,
      p4RootPath: p4Root,
      localServerPath: serverPath,
      revertP4AfterShelve: false,
    });
    expect(JSON.parse(files.get(localPath)!)).not.toHaveProperty('remoteProjectBackend');
    expect(JSON.parse(files.get(accountPath)!)).toEqual({
      schemaVersion: 1,
      routerUrl: 'https://router.example',
      remoteProjectBackend: 'psb',
    });

    await expect(service.get()).resolves.toMatchObject({
      p4RootPath: p4Root,
      localServerPath: serverPath,
      revertP4AfterShelve: false,
      remoteProjectBackend: 'psb',
      remoteProjectBackendSource: 'config',
    });

    await service.setRemoteProjectBackend('mcpr');
    expect(JSON.parse(files.get(accountPath)!)).toEqual({
      schemaVersion: 1,
      routerUrl: 'https://router.example',
      remoteProjectBackend: 'mcpr',
    });
    expect(JSON.parse(files.get(localPath)!)).not.toHaveProperty('remoteProjectBackend');
  });

  it('returns default mcpr backend without reading account file when unreadable and rejects backend writes when unwritable', async () => {
    const { service, files, accountPath, readFile } = createSplitHarness({
      localInitial: { schemaVersion: 1, p4RootPath: p4Root },
      accountInitial: { schemaVersion: 1, remoteProjectBackend: 'psb' },
      readable: false,
      writable: false,
    });

    const view = await service.get();
    expect(view).toMatchObject({
      p4RootPath: p4Root,
      remoteProjectBackend: 'mcpr',
      remoteProjectBackendSource: 'default',
    });
    expect(readFile).not.toHaveBeenCalledWith(accountPath);

    await expect(service.setRemoteProjectBackend('psb')).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(JSON.parse(files.get(accountPath)!)).toEqual({
      schemaVersion: 1,
      remoteProjectBackend: 'psb',
    });
  });

  it('enforces future-schema read-only protection independently on both machine and account files', async () => {
    const futureAccount = createSplitHarness({
      localInitial: { schemaVersion: 1, p4RootPath: p4Root },
      accountInitial: { schemaVersion: 2, remoteProjectBackend: 'psb' },
    });
    const beforeAccount = futureAccount.files.get(futureAccount.accountPath);
    await expect(futureAccount.service.get()).resolves.toMatchObject({
      p4RootPath: p4Root,
      readOnlyBecauseFutureSchema: true,
    });
    await expect(futureAccount.service.setRemoteProjectBackend('mcpr')).rejects.toThrow('read-only');
    expect(futureAccount.files.get(futureAccount.accountPath)).toBe(beforeAccount);
  });
});
