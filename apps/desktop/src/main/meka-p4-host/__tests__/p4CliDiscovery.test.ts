import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverP4Cli, parseP4RegistrySettings, readP4ClientEnvironment, resolveBundledP4Executable } from '../p4CliDiscovery';

const files = vi.hoisted(() => new Set<string>());
const volume = path.parse(process.cwd()).root;
const exe = process.platform === 'win32' ? 'p4.exe' : 'p4';
const resourcesPath = path.join(volume, 'test-installed-cindy');
const bundle = { resourcesPath };
const bundled = path.join(resourcesPath, 'tools', 'p4', exe);
const systemBin = path.join(volume, 'test-perforce-bin');
const system = path.join(systemBin, exe);
const configured = path.join(volume, 'test-override', exe);

vi.mock('node:fs/promises', async () => {
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const isFixtureFile = (filename: string) => files.has(filename);
  const isFixture = (filename: string) => isFixtureFile(filename)
    || [...files].some(file => file.startsWith(filename.endsWith(path.sep) ? filename : filename + path.sep));
  return {
    ...fs,
    access: (filename: string, mode: number) => isFixtureFile(filename) ? Promise.resolve() : fs.access(filename, mode),
    realpath: (filename: string) => isFixture(filename) ? Promise.resolve(filename) : fs.realpath(filename),
    lstat: (filename: string, options: { bigint: true }) => isFixture(filename) ? Promise.resolve({
      isFile: () => isFixtureFile(filename), isDirectory: () => !isFixtureFile(filename),
      nlink: 1n, size: 42n, mtimeNs: 1n, ctimeNs: 1n, mode: 0o755n, uid: 0n, ino: 1n, dev: 1n,
    }) : fs.lstat(filename, options),
  };
});

vi.mock('../p4WorkspaceFiles', async () => {
  const fs = await vi.importActual<typeof import('../p4WorkspaceFiles')>('../p4WorkspaceFiles');
  return {
    ...fs,
    bindWorkspace: async (directory: string) => [...files].some(file => path.dirname(file) === directory)
      ? { digest: async () => 'a'.repeat(64) } : fs.bindWorkspace(directory),
  };
});

afterEach(() => files.clear());

describe('discoverP4Cli', () => {
  it('prefers a verified packaged CLI over PATH and ignores a volume root in writableRoots', async () => {
    files.add(bundled).add(system);
    await expect(discoverP4Cli([volume], { PATH: systemBin }, bundle)).resolves.toMatchObject({
      executable: bundled, source: 'bundled', writableRoots: [], sha256: 'a'.repeat(64),
    });
    await expect(resolveBundledP4Executable(bundle)).resolves.toBe(bundled);
  });

  it('falls back to the system CLI when the bundle is missing or within a writable workspace', async () => {
    files.add(system);
    await expect(resolveBundledP4Executable(bundle)).resolves.toBeUndefined();
    await expect(discoverP4Cli([], { PATH: systemBin }, bundle)).resolves.toMatchObject({ executable: system, source: 'system' });
    files.add(bundled);
    await expect(discoverP4Cli([resourcesPath], { PATH: systemBin }, bundle)).resolves.toMatchObject({ executable: system, source: 'system' });
  });

  it('supports both development bundle locations', async () => {
    const apps = path.join(volume, 'test-checkout', 'apps');
    const appPath = path.join(apps, 'desktop');
    const target = path.join(apps, 'p4-cli-bin', process.platform + '-' + process.arch, exe);
    const local = path.join(appPath, 'resources', 'tools', 'p4', exe);
    files.add(target);
    await expect(resolveBundledP4Executable({ appPath })).resolves.toBe(target);
    files.add(local);
    await expect(resolveBundledP4Executable({ appPath })).resolves.toBe(local);
  });

  it('prefers the explicit override and fails closed when its digest differs', async () => {
    files.add(bundled).add(system).add(configured);
    const env = { PATH: systemBin, CINDY_MEKA_P4_EXECUTABLE: configured };
    await expect(discoverP4Cli([], env, bundle)).resolves.toMatchObject({ executable: configured, source: 'override' });
    await expect(discoverP4Cli([], { ...env, CINDY_MEKA_P4_EXECUTABLE_SHA256: 'b'.repeat(64) }, bundle))
      .rejects.toMatchObject({ code: 'P4_CLI_NOT_FOUND' });
  });
});

describe('readP4ClientEnvironment', () => {
  it('reads and trims both Windows registry string formats', () => {
    expect(parseP4RegistrySettings([
      '    P4CLIENT    REG_SZ    example-client  ',
      '    p4port    REG_EXPAND_SZ    ssl:p4.example:1666\t',
      '    P4OTHER    REG_DWORD    0x1',
    ].join('\r\n'))).toEqual({ P4CLIENT: 'example-client', P4PORT: 'ssl:p4.example:1666' });
  });

  it('tracks workspace client provenance and uses UTF-8 command output for Unicode mode', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'meka-p4-config-'));
    const config = path.join(directory, '.p4-config-test');
    const env = { P4CONFIG: path.basename(config), P4CLIENT: 'inherited', P4CHARSET: 'none' };
    try {
      const inherited = await readP4ClientEnvironment(env, directory);
      expect(inherited.P4CLIENT).toBe('inherited');
      expect(inherited.P4COMMANDCHARSET).toBeUndefined();
      expect(inherited.explicitWorkspaceClient).toBe(false);
      await writeFile(config, 'P4CLIENT=workspace\nP4CHARSET=winansi\nP4COMMANDCHARSET=winansi\n');
      const local = await readP4ClientEnvironment(env, directory);
      expect(local.explicitWorkspaceClient).toBe(true);
      expect({ ...local }).toMatchObject({ P4CLIENT: 'workspace', P4CHARSET: 'winansi', P4COMMANDCHARSET: 'utf8' });
      expect({ ...local }).not.toHaveProperty('explicitWorkspaceClient');
    } finally {
      await rm(config, { force: true });
      await rm(directory, { force: true, recursive: true });
    }
  });
});
