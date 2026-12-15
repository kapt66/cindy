import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { readProcessStartTimes } from '../processIdentity.js';
import { containsPath, pathKey, readBounded, sameObject, type P4ReviewDigestFormat } from './p4WorkspaceFiles.js';
import { killProcessTree } from './p4ProcessControl.js';
import type { FileDigests } from './p4Guards.js';
import type { OpenedFile } from './p4AtomicRunner.js';

export interface P4Identity { server: string; client: string; owner: string }
export interface ReviewFile {
  path: string; depotFile: string; action: string; filetype: string; movedFile?: string;
}
export interface ReviewShelf {
  version: string; serverVersion?: string; runRevision?: number; files: ReviewFile[]; digests: FileDigests; digestFormat?: P4ReviewDigestFormat;
}
export interface PostShelveRevertFile {
  path: string; beforeDigest: string | null; have: number; baselineDigest: string | null;
}
export interface PostShelveRevert {
  shelfRevision: string; revertedAt: number; files: PostShelveRevertFile[]; inFlight?: PostShelveRevertFile[];
}
export interface CleanupFile {
  path: string; depotFile: string; originalAction: string; originalMovedFile?: string;
  have: number; target: number; digest: string | null; nextAction?: 'add' | 'delete' | 'edit';
  backup?: string;
  syncAfterRevert?: { targetDigest: string | null };
  progress?: ('closed' | 'synced' | 'preserved')[];
}
export interface WriteIntent { step: string; args: string[] }
export interface ReviewReceipt {
  version: 1; id: string; root: string; identity: P4Identity;
  originalFiles?: ReviewFile[]; changelist?: number; shelf?: ReviewShelf;
  baseline?: { files: (OpenedFile & { depotFile: string })[]; fileDigests: FileDigests; text: Record<string, string | null>; authorizedPaths: string[] };
  postShelveRevert?: PostShelveRevert;
  submittedChangelist?: number; continuationCl?: number;
  shelfRetained?: boolean;
  cleanup?: CleanupFile[]; backups?: { file: string; digest: string; path: string }[]; finished?: boolean;
  pending?: WriteIntent;
  last?: WriteIntent & { outcome: 'acknowledged' | 'reconciled' | 'rejected' };
}
export type SaveReview = () => Promise<void>;

const processIdentityTimeoutMs = 5_000;
let selfStartTime: Promise<number | undefined> | undefined;

async function readPosixStartTime(pid: number): Promise<number | undefined> {
  for (const candidate of ['/usr/bin/ps', '/bin/ps']) {
    try {
      const executable = await realpath(candidate);
      if (executable !== '/usr/bin/ps' && executable !== '/bin/ps') continue;
      let entry = executable;
      for (;;) {
        const info = await lstat(entry, { bigint: true });
        if (info.uid !== 0n || (info.mode & 0o022n) || (entry === executable ? !info.isFile() : !info.isDirectory())) {
          throw new Error('Untrusted process identity utility');
        }
        if (entry === '/') break;
        entry = path.dirname(entry);
      }
      const raw = await new Promise<string>((resolve, reject) => {
        execFile(executable, ['-p', String(pid), '-o', 'lstart='], {
          timeout: processIdentityTimeoutMs, maxBuffer: 1024, env: { LC_ALL: 'C', TZ: 'UTC' },
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
      });
      const time = Date.parse(raw.trim() + ' UTC');
      if (Number.isSafeInteger(time) && time > 0) return time;
    } catch { }
  }
  return undefined;
}

async function processStartTime(pid: number) {
  return process.platform === 'win32'
    ? (await readProcessStartTimes([pid], { timeoutMs: processIdentityTimeoutMs })).get(pid)
    : readPosixStartTime(pid);
}

export type WritableRoots = readonly { directory: string; exists: boolean }[];

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function directorySegments(directory: string) {
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory) throw new Error('Invalid P4 directory');
  const root = path.parse(directory).root;
  const parts = directory.slice(root.length).split(path.sep).filter(Boolean);
  if (parts.some(part => part.includes('\0') || (process.platform === 'win32' && /[:. ]$|[:*?"<>|]/.test(part)))) {
    throw new Error('Invalid P4 directory component');
  }
  return { root, parts };
}

async function normalizeWritableRoot(input: string) {
  if (!path.isAbsolute(input)) throw new Error('P4 workspace root must be absolute');
  let ancestor = path.resolve(input);
  directorySegments(ancestor);
  const suffix: string[] = [];
  for (;;) {
    try { await lstat(ancestor, { bigint: true }); }
    catch (error) {
      if (!missing(error) || path.dirname(ancestor) === ancestor) throw error;
      suffix.unshift(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
      continue;
    }
    const canonical = await realpath(ancestor);
    if (!(await lstat(canonical, { bigint: true })).isDirectory()) throw new Error('Invalid P4 workspace root');
    return { directory: path.join(canonical, ...suffix), exists: suffix.length === 0 };
  }
}

export async function snapshotWritableRoots(roots: readonly string[]): Promise<WritableRoots> {
  return Promise.all([...new Set(roots)].map(normalizeWritableRoot));
}

export function insideWritableRoot(target: string, roots: WritableRoots) {
  return roots.some(({ directory, exists }) => containsPath(directory, target) ||
    (process.platform === 'win32' && !exists && containsPath(directory.toLowerCase(), target.toLowerCase())));
}

type WriteBytes = (bytes: Uint8Array) => Promise<void>;
interface PrivateDirectory {
  read(name: string, limit: number): Promise<Buffer>;
  digest(name: string): Promise<string>;
  write(name: string, produce: (write: WriteBytes) => Promise<void>): Promise<void>;
  link(existing: string, name: string): Promise<void>;
  replace(existing: string, name: string): Promise<void>;
  remove(name: string): Promise<void>;
  sync(): Promise<void>;
}

function localDirectory(directory: string, handle?: FileHandle): PrivateDirectory {
  const member = (name: string) => directory + path.sep + name;
  const noFollow = constants.O_NOFOLLOW ?? 0;
  async function withFile<T>(name: string, read: (file: FileHandle, info: BigIntStats) => Promise<T>) {
    const target = member(name);
    const info = await lstat(target, { bigint: true });
    if (!info.isFile()) throw new Error('Invalid P4 review file');
    const file = await open(target, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    try {
      if (!sameObject(info, await file.stat({ bigint: true }))) throw new Error('P4 review file changed');
      const result = await read(file, info);
      const after = await file.stat({ bigint: true });
      if (info.size !== after.size || info.mtimeNs !== after.mtimeNs || info.ctimeNs !== after.ctimeNs) {
        throw new Error('P4 review file changed');
      }
      return result;
    } finally { await file.close(); }
  }
  return {
    read: (name, limit) => withFile(name, async (file, info) => {
      if (info.size > BigInt(limit)) throw new Error('Invalid P4 review file');
      const data = Buffer.alloc(Number(info.size));
      let offset = 0;
      await readBounded(file, info, async bytes => { offset += bytes.copy(data, offset); });
      return data;
    }),
    digest: name => withFile(name, async (file, info) => {
      const sha = createHash('sha256');
      await readBounded(file, info, async bytes => { sha.update(bytes); });
      return sha.digest('hex');
    }),
    async write(name, produce) {
      const file = await open(member(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
      try {
        await produce(async bytes => { await file.writeFile(bytes); });
        await file.sync();
      } finally { await file.close(); }
    },
    link: (existing, name) => link(member(existing), member(name)),
    replace: (existing, name) => rename(member(existing), member(name)),
    remove: name => unlink(member(name)),
    async sync() { await handle?.sync(); },
  };
}

async function withLinuxDirectory<T>(directory: string, create: boolean, work: (dir: PrivateDirectory) => Promise<T>) {
  const { root, parts } = directorySegments(directory);
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let handle = await open(root, flags);
  try {
    for (const part of parts) {
      const name = '/proc/self/fd/' + handle.fd + '/' + part;
      let child: FileHandle;
      try { child = await open(name, flags); }
      catch (error) {
        if (!create || !missing(error)) throw error;
        await mkdir(name, { mode: 0o700 }).catch(error => {
          if (error.code !== 'EEXIST') throw error;
        });
        child = await open(name, flags);
      }
      await handle.close();
      handle = child;
    }
    const anchored = '/proc/self/fd/' + handle.fd;
    if (await realpath(anchored) !== directory) throw new Error('Untrusted P4 review directory');
    const result = await work(localDirectory(anchored, handle));
    if (await realpath(anchored) !== directory) throw new Error('P4 review directory changed');
    return result;
  } finally { await handle.close(); }
}

async function removeIfPresent(dir: PrivateDirectory, name: string) {
  await dir.remove(name).catch(error => { if (!missing(error)) throw error; });
}

const windowsDirectoryCommand = Buffer.from(String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class CindyP4Directory {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sec,
    uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int cls, out long tags, uint size);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CreateDirectory(string name, IntPtr sec);

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder name, uint size, uint flags);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);

  [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess,
    out IntPtr target, uint access, bool inherit, uint options);

  private static SafeFileHandle Open(string name, uint share) {
    return CreateFile(name, 0x81, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
  }

  private static SafeFileHandle Pin(string name, bool create, uint share) {
    var handle = Open(name, share);
    if (handle.IsInvalid && create && Marshal.GetLastWin32Error() == 2) {
      handle.Dispose();
      if (!CreateDirectory(name, IntPtr.Zero) && Marshal.GetLastWin32Error() != 183) {
        throw new IOException("Cannot create a P4 review directory component");
      }
      handle = Open(name, share);
    }
    long tags;
    var final = new StringBuilder(32768);
    if (handle.IsInvalid || !GetFileInformationByHandleEx(handle, 9, out tags, 8) ||
        (tags & 0x410) != 0x10 ||
        GetFinalPathNameByHandle(handle, final, (uint)final.Capacity, 0) == 0 ||
        !String.Equals(final.ToString().TrimEnd('\\'), ExtendedPath(name).TrimEnd('\\'), StringComparison.Ordinal)) {
      handle.Dispose();
      throw new IOException("Cannot pin a non-reparse P4 review directory");
    }
    return handle;
  }

  private static string ExtendedPath(string name) {
    return name.StartsWith(@"\\") ? @"\\?\UNC\" + name.Substring(2) : @"\\?\" + name;
  }

  private static void Release(IntPtr owner, List<long> items) {
    foreach (var item in items) {
      IntPtr local;
      if (DuplicateHandle(owner, new IntPtr(item), GetCurrentProcess(), out local, 0, false, 3)) CloseHandle(local);
    }
  }

  public static void Run(int pid, string directory, bool create) {
    var root = Path.GetPathRoot(directory);
    var current = root;
    var handles = new List<SafeFileHandle>();
    try {
      handles.Add(Pin(root, false, 1));
      foreach (var part in directory.Substring(root.Length).Split(new char[] { '\\' }, StringSplitOptions.RemoveEmptyEntries)) {
        current = Path.Combine(current, part);
        handles.Add(Pin(current, create, 1));
      }
      // A nonempty NTFS directory cannot be converted into a junction.
      var sentinel = Path.Combine(current, ".cindy-p4-" + Guid.NewGuid().ToString("N"));
      using (var guard = new FileStream(sentinel, FileMode.CreateNew, FileAccess.ReadWrite,
          FileShare.Read, 4096, FileOptions.DeleteOnClose)) {
        using (var owner = OpenProcess(0x40, false, pid)) {
          if (owner.IsInvalid) throw new IOException("Cannot bind P4 directory handles to host");
          var writable = Pin(current, false, 3);
          handles[handles.Count - 1].Dispose();
          handles[handles.Count - 1] = writable;
          var owned = new List<long>();
          handles.Add(guard.SafeFileHandle);
          try {
            foreach (var handle in handles) {
              IntPtr remote;
              if (!DuplicateHandle(GetCurrentProcess(), handle.DangerousGetHandle(), owner.DangerousGetHandle(),
                  out remote, 0, false, 2)) throw new IOException("Cannot hold P4 directory identity");
              owned.Add(remote.ToInt64());
            }
            Console.WriteLine("READY");
            Console.Out.Flush();
            Console.ReadLine();
          } finally { Release(owner.DangerousGetHandle(), owned); }
        }
      }
    } finally {
      for (int i = handles.Count - 1; i >= 0; i--) handles[i].Dispose();
    }
  }
}
'@ -ErrorAction Stop
[CindyP4Directory]::Run([int]$env:CINDY_P4_PARENT_PID, $env:CINDY_P4_DIRECTORY, $env:CINDY_P4_CREATE_DIRECTORY -eq '1')
`, 'utf16le').toString('base64');

async function pinWindowsDirectory(directory: string, create: boolean) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) throw new Error('Windows P4 directory guard unavailable');
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', windowsDirectoryCommand];
  const env = { ...process.env, CINDY_P4_DIRECTORY: directory, CINDY_P4_CREATE_DIRECTORY: create ? '1' : '0',
    CINDY_P4_PARENT_PID: String(process.pid) };
  const child = spawn(powershell, args, {
    cwd: systemRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env,
  });
  const exited = once(child, 'close').then(([code]) => code === 0, () => false);
  child.stdin.on('error', () => undefined);
  const output = createInterface({ input: child.stdout });
  let ready = false;
  const waitForExit = async (timeout: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([exited.then(() => true), new Promise<false>(resolve => {
        timer = setTimeout(() => resolve(false), timeout);
      })]);
    } finally {
      clearTimeout(timer);
    }
  };
  const close = async () => {
    output.close();
    child.stdin.end();
    if (!ready) child.kill();
    if (await waitForExit(5_000)) return;
    await killProcessTree(child);
    if (!await waitForExit(3_000)) throw new Error('P4 directory guard did not exit');
  };
  try {
    const answer = await Promise.race([
      once(output, 'line', { signal: AbortSignal.timeout(10_000) }).then(([line]) => line),
      exited,
    ]);
    ready = answer === 'READY';
    if (!ready || await realpath(directory) !== directory) throw new Error('Untrusted P4 review directory');
    return { dir: localDirectory(directory), close };
  } catch (error) {
    await close();
    throw error;
  }
}

const windowsDirectoryPins = new Map<string, { directory: string; users: number; create: boolean;
  pin: ReturnType<typeof pinWindowsDirectory>; closing?: Promise<void> }>();

async function withWindowsDirectory<T>(directory: string, create: boolean, work: (dir: PrivateDirectory) => Promise<T>): Promise<T> {
  const key = pathKey(directory);
  const existing = windowsDirectoryPins.get(key);
  if (existing?.closing) {
    await existing.closing;
    return withWindowsDirectory(directory, create, work);
  }
  if (existing && existing.directory !== directory) throw new Error('Conflicting P4 review directory casing');
  const lease = existing ?? { directory, users: 0, create, pin: pinWindowsDirectory(directory, create) };
  windowsDirectoryPins.set(key, lease);
  lease.users++;
  const forget = () => { if (windowsDirectoryPins.get(key) === lease) windowsDirectoryPins.delete(key); };
  let pin: Awaited<ReturnType<typeof pinWindowsDirectory>> | undefined;
  try {
    pin = await lease.pin.catch(error => {
      forget();
      if (create && !lease.create) return undefined;
      throw error;
    });
    return pin ? await work(pin.dir) : await withWindowsDirectory(directory, create, work);
  } finally {
    if (--lease.users === 0) {
      lease.closing = pin?.close().finally(forget);
      if (lease.closing) await lease.closing;
      else forget();
    }
  }
}

const darwinDirectoryScript = String.raw`
use strict;
use Fcntl qw(O_RDONLY O_WRONLY O_CREAT O_EXCL O_DIRECTORY O_NOFOLLOW O_NONBLOCK);
use IO::Handle;
use Digest::SHA;
use Errno qw(ENOENT EEXIST);
use POSIX qw(close);

sub fail { exit($! == ENOENT ? 2 : $! == EEXIST ? 17 : 1); }
my ($operation, $identity, $count, @args) = @ARGV;
my $dir = 3;
for (splice(@args, 0, $count)) {
  my $part = "$_";
  my $next = syscall(463, $dir, $part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW, 0);
  if ($next < 0 && $! == ENOENT && $operation eq 'create') {
    syscall(475, $dir, $part, 0700) >= 0 or $! == EEXIST or fail();
    $next = syscall(463, $dir, $part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW, 0);
  }
  $next >= 0 or fail();
  close($dir);
  $dir = $next;
}
syscall(13, $dir) == 0 or fail(); # fchdir
my @info = stat('.');
@info or fail();
my $actual = "$info[0]:$info[1]";
if ($operation eq 'create' || $operation eq 'bind') { print $actual; exit 0; }
$actual eq $identity or exit 1;
my ($file, $value) = @args;
if ($operation eq 'read') {
  sysopen(my $handle, $file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or fail();
  -f $handle or exit 1;
  my $size = 0;
  while (1) {
    my $n = sysread($handle, my $bytes, 65536);
    defined($n) or fail();
    last unless $n;
    $size += $n;
    $size <= $value or exit 1;
    print $bytes or fail();
  }
} elsif ($operation eq 'digest') {
  sysopen(my $handle, $file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or fail();
  -f $handle or exit 1;
  print Digest::SHA->new(256)->addfile($handle)->hexdigest;
} elsif ($operation eq 'write') {
  sysopen(my $handle, $file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600) or fail();
  while (1) {
    my $n = sysread(STDIN, my $bytes, 65536);
    defined($n) or fail();
    last unless $n;
    print $handle $bytes or fail();
  }
  $handle->flush() && $handle->sync() or fail();
} elsif ($operation eq 'link') {
  link($file, $value) or fail();
} elsif ($operation eq 'replace') {
  rename($file, $value) or fail();
} elsif ($operation eq 'remove') {
  unlink($file) or fail();
} elsif ($operation eq 'sync') {
  syscall(95, $dir) == 0 or fail();
} else { exit 1; }
`;

async function withDarwinDirectory<T>(directory: string, create: boolean, work: (dir: PrivateDirectory) => Promise<T>) {
  const { root, parts } = directorySegments(directory);
  const handle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    let identity = '';
    const run = async (operation: string, args: string[] = [], produce?: (write: WriteBytes) => Promise<void>) => {
      const child = spawn('/usr/bin/perl', ['-e', darwinDirectoryScript, '--', operation, identity, String(parts.length), ...parts, ...args], {
        stdio: ['pipe', 'pipe', 'ignore', handle.fd], env: { LC_ALL: 'C' },
      });
      const stdin = child.stdin!;
      const stdout = child.stdout!;
      stdin.on('error', () => undefined);
      const result = Promise.all([once(child, 'close'), (async () => {
        const chunks: Buffer[] = [];
        for await (const bytes of stdout) chunks.push(bytes);
        return Buffer.concat(chunks);
      })()]);
      void result.catch(() => undefined);
      try {
        await produce?.(bytes => new Promise<void>((resolve, reject) => {
          stdin.write(bytes, error => error ? reject(error) : resolve());
        }));
        stdin.end();
        const [[status], buffer] = await result;
        if (status !== 0) throw Object.assign(new Error('P4 review directory operation failed'), {
          code: status === 2 ? 'ENOENT' : status === 17 ? 'EEXIST' : 'EIO',
        });
        return buffer;
      } finally {
        child.kill();
        await result.catch(() => undefined);
      }
    };
    identity = (await run(create ? 'create' : 'bind')).toString('utf8');
    const stat = await lstat(directory, { bigint: true });
    if (identity !== String(stat.dev) + ':' + String(stat.ino) || await realpath(directory) !== directory) {
      throw new Error('Untrusted P4 review directory');
    }
    return await work({
      read: (name, limit) => run('read', [name, String(limit)]),
      async digest(name) { return (await run('digest', [name])).toString('utf8'); },
      async write(name, produce) { await run('write', [name], produce); },
      async link(existing, name) { await run('link', [existing, name]); },
      async replace(existing, name) { await run('replace', [existing, name]); },
      async remove(name) { await run('remove', [name]); },
      async sync() { await run('sync'); },
    });
  } finally { await handle.close(); }
}

export async function withPrivateReviewDirectory<T>(
  directory: string, roots: WritableRoots, create: boolean, work: (dir: PrivateDirectory) => Promise<T>,
): Promise<T> {
  directorySegments(directory);
  if (insideWritableRoot(directory, roots)) throw new Error('P4 review data inside writable workspace');
  const canonical = await normalizeWritableRoot(directory);
  if (insideWritableRoot(canonical.directory, roots)) throw new Error('P4 review data inside writable workspace');
  if (pathKey(canonical.directory) !== pathKey(directory)) throw new Error('Untrusted P4 review directory');
  if (process.platform === 'win32') return withWindowsDirectory(canonical.directory, create, work);
  if (process.platform === 'linux') return withLinuxDirectory(directory, create, work);
  if (process.platform === 'darwin') return withDarwinDirectory(directory, create, work);
  throw new Error('P4 review directory anchoring is unavailable on this platform');
}

async function acquireReviewLock(base: string, dir: PrivateDirectory) {
  const startedAtMs = await (selfStartTime ??= processStartTime(process.pid));
  const proposal = base + '.' + randomUUID();
  try {
    await dir.write(proposal, write => write(Buffer.from(JSON.stringify({ pid: process.pid, createdAt: Date.now(), startedAtMs }))));
    for (let generation = 0; generation < 256; generation++) {
      const lock = generation === 0 ? base : base + '.recovery-' + generation;
      try {
        await dir.link(proposal, lock);
        return lock;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      const raw = await dir.read(lock, 4096).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (raw === null) { generation--; continue; }
      const owner = JSON.parse(raw.toString('utf8')) as { pid?: number; createdAt?: number; startedAtMs?: number };
      if (!Number.isSafeInteger(owner.pid) || owner.pid! < 1 || !Number.isSafeInteger(owner.createdAt) ||
          owner.createdAt! < 1 || owner.createdAt! > Date.now() || (owner.startedAtMs !== undefined &&
          (!Number.isSafeInteger(owner.startedAtMs) || owner.startedAtMs < 1 || owner.startedAtMs > owner.createdAt!))) {
        throw new Error('Invalid P4 review lock owner');
      }
      try { process.kill(owner.pid!, 0); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') continue;
        if (code !== 'EPERM') throw error;
      }
      if (owner.startedAtMs !== undefined) {
        const liveStartTime = await processStartTime(owner.pid!);
        if (liveStartTime !== undefined && liveStartTime > owner.createdAt!) continue;
      }
      throw new Error('P4 review journal is in use');
    }
    throw new Error('P4 review journal recovery limit reached');
  } finally { await removeIfPresent(dir, proposal); }
}

export async function withReviewJournal<T>(directory: string, id: string, writableRoots: WritableRoots, work: (
  existing: ReviewReceipt | undefined, checkpoint: (receipt: ReviewReceipt) => Promise<void>, backups: string,
) => Promise<T>): Promise<T> {
  return withPrivateReviewDirectory(directory, writableRoots, true, async dir => {
    const key = createHash('sha256').update(id).digest('hex');
    const journal = key + '.json';
    const lock = await acquireReviewLock(journal + '.lock', dir);
    try {
      const raw = await dir.read(journal, 16 * 1024 * 1024).catch(error => {
        if (!missing(error)) throw error;
        return undefined;
      });
      const existing: ReviewReceipt | undefined = raw && JSON.parse(raw.toString('utf8'));
      if (raw && (existing?.id !== id || existing.version !== 1)) throw new Error('Invalid P4 review journal');
      const checkpoint = async (receipt: ReviewReceipt) => {
        const staging = journal + '.' + randomUUID();
        try {
          await dir.write(staging, write => write(Buffer.from(JSON.stringify(receipt))));
          await dir.replace(staging, journal);
          await dir.sync();
        } finally { await removeIfPresent(dir, staging); }
      };
      return await work(existing, checkpoint, path.join(directory, key + '-backups'));
    } finally { await dir.remove(lock); }
  });
}
