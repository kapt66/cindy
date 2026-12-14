import { toStructuredSubmitError, type StructuredSubmitError } from '../../shared/meka-submit-error.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { access, lstat, mkdtemp, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { P4CliProfile as RunnerP4CliProfile } from './p4AtomicRunner.js';
import { insideWritableRoot, snapshotWritableRoots } from './p4ReviewJournal.js';
import { bindWorkspace, sameObject } from './p4WorkspaceFiles.js';

export type P4DiagnosticCode = 'P4_CLI_NOT_FOUND' | 'P4_AUTH_REQUIRED' | 'P4_CLIENT_UNCONFIGURED' | 'P4_CLIENT_AMBIGUOUS' |
  'P4_NOT_IN_CLIENT_VIEW' | 'P4_CONNECT_FAILED' | 'P4_TIMEOUT' | 'P4_BUFFER_OVERFLOW' | 'P4_FILE_LOCKED' |
  'P4_UNRESOLVED_CONFLICT' | 'P4_CHARSET_ERROR' | 'P4_TRIGGER_REJECTED' | 'P4_READONLY_OR_PERMISSION' |
  'P4_WORKSPACE_PATH_INVALID' | 'P4_WORKSPACE_DRIFT' | 'P4_CROSS_CL_CONFLICT' | 'P4_INCOMPLETE_MOVE_PAIR' | 'P4_COMMAND_FAILED';

export type P4CliProfile = RunnerP4CliProfile & { source: 'override' | 'bundled' | 'system' };
export type P4BundledCliLocation = { resourcesPath: string } | { appPath: string };
export type P4ClientEnvironment = NodeJS.ProcessEnv & { readonly explicitWorkspaceClient: boolean };

export class P4CliDiagnostic extends Error {
  constructor(message: string, options?: ErrorOptions, readonly code: P4DiagnosticCode = 'P4_COMMAND_FAILED',
    readonly details?: { changelists?: { changelist: number; shelved: boolean; fileCount: number }[] },
    readonly structuredError: StructuredSubmitError = toStructuredSubmitError(options?.cause, {
      code, layer: 'p4_cli', stage: 'discover', summary: message,
    })) {
    super(structuredError.summary, options);
  }
}

const workspaceKey = /^P4(?:PORT|USER|CLIENT|HOST|CHARSET|COMMANDCHARSET|IGNORE)$/i;
const hostKey = /^(?:SystemRoot|TEMP|TMP|USERPROFILE|HOME|P4CONFIG|P4ENVIRO|P4TICKETS|P4TRUST)$/i;
const cachedDigests = new Map<string, { stat: BigIntStats; sha256: string }>();

function unchanged(a: BigIntStats, b: BigIntStats) {
  return sameObject(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function windowsSettings(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  if (process.platform !== 'win32' || !root || !path.isAbsolute(root)) return Promise.resolve({});
  const reg = path.join(root, 'System32', 'reg.exe');
  const read = (hive: string) => new Promise<NodeJS.ProcessEnv>(resolve => {
    execFile(reg, ['query', hive + '\\Software\\Perforce\\Environment'], {
      windowsHide: true, timeout: 3_000, maxBuffer: 64 * 1024, cwd: path.dirname(reg),
    }, (error, stdout) => {
      resolve(error ? {} : parseP4RegistrySettings(stdout));
    });
  });
  return Promise.all([read('HKLM'), read('HKCU')]).then(([machine, user]) => ({ ...machine, ...user }));
}

export function parseP4RegistrySettings(stdout: string): NodeJS.ProcessEnv {
  return Object.fromEntries(stdout.split(/\r?\n/u).flatMap(line => {
    const row = /^\s+(P4[A-Z]+)\s+REG_(?:EXPAND_)?SZ\s+(.*)$/iu.exec(line);
    return row ? [[row[1].toUpperCase(), row[2].trim()]] : [];
  }));
}

function safeEnvironment(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).flatMap(([key, value]) =>
    value && (workspaceKey.test(key) || hostKey.test(key))
      ? [[/^P4/i.test(key) ? key.toUpperCase() : key, value]] : []));
}

const executableName = process.platform === 'win32' ? 'p4.exe' : 'p4';

function bundledCandidates(location?: P4BundledCliLocation): string[] {
  if (!location) return [];
  if ('resourcesPath' in location) {
    return path.isAbsolute(location.resourcesPath) ? [path.join(location.resourcesPath, 'tools', 'p4', executableName)] : [];
  }
  if (!path.isAbsolute(location.appPath)) return [];
  return [
    path.join(location.appPath, 'resources', 'tools', 'p4', executableName),
    path.join(location.appPath, '..', 'p4-cli-bin', process.platform + '-' + process.arch, executableName),
  ];
}

function installedCandidates(env: NodeJS.ProcessEnv) {
  const standard = process.platform === 'win32'
    ? [env.ProgramW6432, env.ProgramFiles ?? 'C:\\Program Files', env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)']
      .filter((value): value is string => !!value && path.isAbsolute(value)).map(value => path.join(value, 'Perforce'))
    : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'];
  const fromPath = (env.PATH ?? env.Path ?? '').split(path.delimiter).map(value => value.replace(/^"|"$/gu, ''));
  return [...new Set([...fromPath, ...standard].filter(value => path.isAbsolute(value)).map(value => path.join(value, executableName)))];
}

async function executableDigest(executable: string, automatic: boolean) {
  const info = await lstat(executable, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) throw new Error('Invalid P4 executable');
  if (automatic && process.platform !== 'win32') {
    const uid = process.getuid?.();
    for (let current = executable; ; current = path.dirname(current)) {
      const entry = await lstat(current, { bigint: true });
      if ((entry.mode & 0o022n) !== 0n || (entry.uid !== 0n && entry.uid !== BigInt(uid ?? -1))) {
        throw new Error('Untrusted P4 installation location');
      }
      if (path.dirname(current) === current) break;
    }
  }
  await access(executable, constants.X_OK);
  const cached = cachedDigests.get(executable);
  if (cached && unchanged(cached.stat, info)) return cached.sha256;
  const parent = await bindWorkspace(path.dirname(executable));
  const sha256 = await parent.digest(path.basename(executable));
  if (!sha256 || !unchanged(info, await lstat(executable, { bigint: true }))) throw new Error('P4 executable changed');
  cachedDigests.set(executable, { stat: info, sha256 });
  return sha256;
}

function isNonRootAbsolutePath(directory: string): boolean {
  if (!path.isAbsolute(directory)) return false;
  const resolved = path.resolve(directory);
  return path.dirname(resolved) !== resolved;
}

function temporaryRoots(env: NodeJS.ProcessEnv): string[] {
  return [os.tmpdir(), env.TEMP, env.TMP, env.TMPDIR, ...(process.platform === 'win32' ? [] : ['/tmp', '/var/tmp'])]
    .filter((root): root is string => !!root && isNonRootAbsolutePath(root));
}

type CliCandidate = { path: string; source: P4CliProfile['source'] };

async function findVerifiedCli(
  candidates: readonly CliCandidate[],
  excluded: Awaited<ReturnType<typeof snapshotWritableRoots>>,
  expected?: string,
) {
  for (const candidate of candidates) {
    try {
      if (candidate.source === 'bundled' && !(await lstat(candidate.path)).isFile()) continue;
      const executable = await realpath(candidate.path);
      if (insideWritableRoot(executable, excluded) || (process.platform === 'win32' && executable.startsWith('\\\\'))) continue;
      const sha256 = await executableDigest(executable, candidate.source !== 'override');
      if (expected && expected !== sha256) continue;
      return { executable, sha256, source: candidate.source };
    } catch { }
  }
  return undefined;
}

export async function resolveBundledP4Executable(location: P4BundledCliLocation): Promise<string | undefined> {
  const candidates = bundledCandidates(location).map(candidate => ({ path: candidate, source: 'bundled' as const }));
  if (!candidates.length) return undefined;
  const excluded = await snapshotWritableRoots(temporaryRoots(process.env));
  const profile = await findVerifiedCli(candidates, excluded);
  return profile?.executable;
}

export async function discoverP4Cli(
  writableRoots: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  bundle?: P4BundledCliLocation,
): Promise<P4CliProfile> {
  const override = env.CINDY_MEKA_P4_EXECUTABLE?.trim();
  const expected = env.CINDY_MEKA_P4_EXECUTABLE_SHA256?.trim().toLowerCase();
  if ((override && !path.isAbsolute(override)) || (expected && (!override || !/^[a-f0-9]{64}$/u.test(expected)))) {
    throw new P4CliDiagnostic('Invalid configured P4 executable path or SHA-256');
  }
  const roots = writableRoots.filter(root => !path.isAbsolute(root) || isNonRootAbsolutePath(root));
  const temporary = temporaryRoots(env);
  const excluded = await snapshotWritableRoots([...roots, ...temporary]);
  const candidates: CliCandidate[] = override ? [{ path: override, source: 'override' }] : [
    ...bundledCandidates(bundle).map(candidate => ({ path: candidate, source: 'bundled' as const })),
    ...installedCandidates(env).map(candidate => ({ path: candidate, source: 'system' as const })),
  ];
  const verified = await findVerifiedCli(candidates, excluded, expected);
  if (verified) {
    const settings = { ...safeEnvironment(await windowsSettings(env)), ...safeEnvironment(env) };
    return { ...verified, env: settings, writableRoots: roots, executableExcludedRoots: temporary };
  }
  throw new P4CliDiagnostic(override ? 'Configured P4 executable could not be verified' : 'P4 CLI not found in a trusted installation directory',
    undefined, 'P4_CLI_NOT_FOUND');
}

async function readSettingsFile(filename: string, keys: RegExp): Promise<NodeJS.ProcessEnv> {
  return await readBoundedSettings(filename, keys).catch(error => {
    if (error instanceof P4CliDiagnostic) throw error;
    throw new P4CliDiagnostic('P4 configuration could not be read safely', { cause: error }, 'P4_CLIENT_UNCONFIGURED');
  });
}

async function readBoundedSettings(filename: string, keys: RegExp): Promise<NodeJS.ProcessEnv> {
  try { await lstat(filename, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
  const directory = await bindWorkspace(path.dirname(filename));
  return await directory.withFile(path.basename(filename), async (file, info) => {
    if (info.size > 64n * 1024n) throw new P4CliDiagnostic('P4 configuration is too large');
    const data = await file.readFile('utf8');
    return Object.fromEntries(data.split(/\r?\n/u).flatMap(line => {
      const match = /^\s*([A-Z][A-Z0-9]*)\s*=\s*(.*?)\s*$/iu.exec(line);
      return match && keys.test(match[1]) && !/\p{Cc}/u.test(match[2]) ? [[match[1].toUpperCase(), match[2]]] : [];
    }));
  }) ?? {};
}

export async function readP4ClientEnvironment(profile: NodeJS.ProcessEnv, directory: string): Promise<P4ClientEnvironment> {
  const selected = safeEnvironment(profile);
  const home = selected.USERPROFILE ?? selected.HOME;
  const enviro = selected.P4ENVIRO ?? (home && path.join(home, process.platform === 'win32' ? 'p4enviro.txt' : '.p4enviro'));
  const inherited = enviro && path.isAbsolute(enviro) && enviro !== os.devNull
    ? await readSettingsFile(enviro, /^P4(?:CONFIG|PORT|USER|CLIENT|HOST|CHARSET|COMMANDCHARSET|TICKETS|TRUST|IGNORE)$/iu) : {};
  const env = { ...inherited, ...selected };
  const config = env.P4CONFIG ?? '.p4config';
  if (!/^[\w.-]+$/u.test(config) || config === '.' || config === '..') {
    throw new P4CliDiagnostic('Invalid P4CONFIG filename', undefined, 'P4_CLIENT_UNCONFIGURED');
  }
  let settings: NodeJS.ProcessEnv = {};
  for (let current = directory; ; current = path.dirname(current)) {
    const local = await readSettingsFile(path.join(current, config), workspaceKey);
    if (local.P4IGNORE !== undefined && !local.P4IGNORE.split(';').every(name =>
      !name.includes('..') && name.split(/[/\\]/u).every(part =>
        part.trim() && part.trim() !== '.' && !/[\p{Cc}:<>"|?*]/u.test(part)))) delete local.P4IGNORE;
    settings = { ...local, ...settings };
    if (path.dirname(current) === current) break;
  }
  Object.assign(env, settings);
  if (env.P4CHARSET && env.P4CHARSET.trim().toLowerCase() !== 'none') env.P4COMMANDCHARSET = 'utf8';
  if (!env.P4IGNORE) {
    const ignore = await lstat(path.join(directory, '.p4ignore'), { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw new P4CliDiagnostic('P4 ignore file could not be checked', { cause: error }, 'P4_WORKSPACE_PATH_INVALID');
      return null;
    });
    if (ignore?.isFile() && ignore.nlink === 1n && ignore.size <= 64n * 1024n) env.P4IGNORE = '.p4ignore';
  }
  const port = env.P4PORT || 'perforce:1666';
  if (!/^(?:(?:ssl|tcp)(?:4|6|46|64)?:)?(?:(?:[\w.-]+|\[[0-9a-f:.%]+\]):)?\d{1,5}$/iu.test(port)) {
    throw new P4CliDiagnostic('P4PORT must use a TCP or SSL server address', undefined, 'P4_CLIENT_UNCONFIGURED');
  }
  const result: NodeJS.ProcessEnv = { ...env, P4PORT: port, P4CONFIG: '.meka-host-' + randomUUID(), P4ENVIRO: os.devNull,
    P4ALIASES: os.devNull, P4ALTSYNC: os.devNull, P4LOGINSSO: os.devNull, P4EDITOR: os.devNull,
    P4DIFF: os.devNull, P4DIFFUNICODE: os.devNull, P4MERGE: os.devNull, P4MERGEUNICODE: os.devNull,
    P4PAGER: os.devNull, P4EXTENSIONS: os.devNull };
  return Object.defineProperty(result, 'explicitWorkspaceClient', {
    value: !!settings.P4CLIENT,
  }) as P4ClientEnvironment;
}

export async function withP4ScanIgnore<T>(directories: readonly string[], work: (ignoreFile?: string) => Promise<T>): Promise<T> {
  const rules = directories.filter(directory => !/[\p{Cc}*?\[\]]/u.test(directory))
    .map(directory => directory.split(path.sep).join('/') + '/**');
  if (!rules.length) return work();
  const scratch = await mkdtemp(path.join(await realpath(os.tmpdir()), 'meka-p4-ignore-'));
  const ignoreFile = path.join(scratch, 'ignore');
  try {
    if (/[;\p{Cc}]/u.test(ignoreFile)) return await work();
    await writeFile(ignoreFile, rules.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    return await work(ignoreFile);
  } finally {
    await rm(ignoreFile, { force: true });
    await rmdir(scratch);
  }
}
