import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { P4CliProfile } from './p4AtomicRunner.js';
import { insideWritableRoot, snapshotWritableRoots } from './p4ReviewJournal.js';
import { bindWorkspace, sameObject } from './p4WorkspaceFiles.js';

export class P4CliDiagnostic extends Error {}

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
      const entries = error ? [] : stdout.split(/\r?\n/u).flatMap(line => {
        const row = /^\s+(P4[A-Z]+)\s+REG_SZ\s+(.*)$/iu.exec(line);
        return row ? [[row[1].toUpperCase(), row[2]]] : [];
      });
      resolve(Object.fromEntries(entries));
    });
  });
  return Promise.all([read('HKLM'), read('HKCU')]).then(([machine, user]) => ({ ...machine, ...user }));
}

function safeEnvironment(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).flatMap(([key, value]) =>
    value && (workspaceKey.test(key) || hostKey.test(key))
      ? [[/^P4/i.test(key) ? key.toUpperCase() : key, value]] : []));
}

function installedCandidates(env: NodeJS.ProcessEnv) {
  const name = process.platform === 'win32' ? 'p4.exe' : 'p4';
  const standard = process.platform === 'win32'
    ? [env.ProgramW6432, env.ProgramFiles ?? 'C:\\Program Files', env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)']
      .filter((value): value is string => !!value && path.isAbsolute(value)).map(value => path.join(value, 'Perforce'))
    : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin'];
  const fromPath = (env.PATH ?? env.Path ?? '').split(path.delimiter).map(value => value.replace(/^"|"$/gu, ''));
  return [...new Set([...fromPath, ...standard].filter(value => path.isAbsolute(value)).map(value => path.join(value, name)))];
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

export async function discoverP4Cli(writableRoots: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<P4CliProfile> {
  const override = env.CINDY_MEKA_P4_EXECUTABLE?.trim();
  const expected = env.CINDY_MEKA_P4_EXECUTABLE_SHA256?.trim().toLowerCase();
  if ((override && !path.isAbsolute(override)) || (expected && (!override || !/^[a-f0-9]{64}$/u.test(expected)))) {
    throw new P4CliDiagnostic('Invalid configured P4 executable path or SHA-256');
  }
  const temporary = [os.tmpdir(), env.TEMP, env.TMP, env.TMPDIR, ...(process.platform === 'win32' ? [] : ['/tmp', '/var/tmp'])]
    .filter((root): root is string => !!root && path.isAbsolute(root));
  const untrusted = [...new Set([...writableRoots, ...temporary])];
  const excluded = await snapshotWritableRoots(untrusted);
  const locations = override ? [override] : installedCandidates(env);
  for (const candidate of locations) {
    try {
      const executable = await realpath(candidate);
      if (insideWritableRoot(executable, excluded) || (process.platform === 'win32' && executable.startsWith('\\\\'))) continue;
      const sha256 = await executableDigest(executable, !override);
      if (expected && expected !== sha256) continue;
      const settings = { ...safeEnvironment(await windowsSettings(env)), ...safeEnvironment(env) };
      return { executable, sha256, env: settings, writableRoots, executableExcludedRoots: temporary };
    } catch { /* Probe the next installation without exposing path or settings details. */ }
  }
  throw new P4CliDiagnostic(override ? 'Configured P4 executable could not be verified' : 'P4 CLI not found in a trusted installation directory');
}

async function readSettingsFile(filename: string, keys: RegExp): Promise<NodeJS.ProcessEnv> {
  return await readBoundedSettings(filename, keys).catch(error => {
    if (error instanceof P4CliDiagnostic) throw error;
    throw new P4CliDiagnostic('P4 configuration could not be read safely', { cause: error });
  });
}

async function readBoundedSettings(filename: string, keys: RegExp): Promise<NodeJS.ProcessEnv> {
  try { await lstat(filename); }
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

export async function readP4ClientEnvironment(profile: NodeJS.ProcessEnv, directory: string): Promise<NodeJS.ProcessEnv> {
  const selected = safeEnvironment(profile);
  const home = selected.USERPROFILE ?? selected.HOME;
  const enviro = selected.P4ENVIRO ?? (home && path.join(home, process.platform === 'win32' ? 'p4enviro.txt' : '.p4enviro'));
  const inherited = enviro && path.isAbsolute(enviro) && enviro !== os.devNull
    ? await readSettingsFile(enviro, /^P4(?:CONFIG|PORT|USER|CLIENT|HOST|CHARSET|COMMANDCHARSET|TICKETS|TRUST|IGNORE)$/iu) : {};
  const env = { ...inherited, ...selected };
  const config = env.P4CONFIG ?? '.p4config';
  if (!/^[\w.-]+$/u.test(config) || config === '.' || config === '..') throw new P4CliDiagnostic('Invalid P4CONFIG filename');
  let settings: NodeJS.ProcessEnv = {};
  for (let current = directory; ; current = path.dirname(current)) {
    const local = await readSettingsFile(path.join(current, config), workspaceKey);
    if (local.P4IGNORE !== undefined && !local.P4IGNORE.split(';').every(name =>
      name.trim() && name.trim() !== '.' && !name.includes('..') && !/[\p{Cc}/\\:<>"|?*]/u.test(name))) {
      delete local.P4IGNORE;
    }
    settings = { ...local, ...settings };
    if (path.dirname(current) === current) break;
  }
  Object.assign(env, settings);
  const port = env.P4PORT || 'perforce:1666';
  if (!/^(?:(?:ssl|tcp)(?:4|6|46|64)?:)?(?:(?:[\w.-]+|\[[0-9a-f:.%]+\]):)?\d{1,5}$/iu.test(port)) {
    throw new P4CliDiagnostic('P4PORT must use a TCP or SSL server address');
  }
  return { ...env, P4PORT: port, P4CONFIG: '.meka-host-' + randomUUID(), P4ENVIRO: os.devNull,
    P4ALIASES: os.devNull, P4ALTSYNC: os.devNull, P4LOGINSSO: os.devNull, P4EDITOR: os.devNull,
    P4DIFF: os.devNull, P4DIFFUNICODE: os.devNull, P4MERGE: os.devNull, P4MERGEUNICODE: os.devNull,
    P4PAGER: os.devNull, P4EXTENSIONS: os.devNull };
}
