import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DEV_SANDBOX_DIR = 'CindyMeka-dev2-dev';
export const PRODUCTION_SANDBOX_DIR = 'CindyMeka';
const DB_FILE_PATTERN = /^cindy-meka-.*\.db$/;
const ENSURE_READY_EVENT = '"localDb.ensureReady.open"';
const LOG_TAIL_BYTES = 1_500_000;
const INSTANCE_START_SKEW_MS = 120_000;
const MAIN_APP_PROTOCOL_PATTERN = /^(?:https?|file):\/\//i;
const AUXILIARY_WINDOW_PATTERN = /[?&](?:(?:sidebarWindow|resourceUsageWindow|remoteDesktopViewer)(?:[=&]|$)|view=|mode=direct(?:&|$))/;

export function normalizePathKey(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = path.resolve(value);
  const slashed = resolved.replace(/\\+/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function statSafe(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

export function findActiveDevInstances(rootDir, { appDataRoot = process.env.APPDATA } = {}) {
  const wantedRoot = normalizePathKey(rootDir);
  if (!wantedRoot || !appDataRoot) return [];
  const found = [];
  for (const entry of readDirSafe(appDataRoot)) {
    if (!entry.isDirectory() || !/^CindyMeka/i.test(entry.name)) continue;
    const profileDir = path.join(appDataRoot, entry.name);
    const recordsDir = path.join(profileDir, '.dev-instances');
    for (const recordName of readDirSafe(recordsDir)) {
      if (!recordName.isFile() || !recordName.name.endsWith('.json')) continue;
      const record = readJsonFile(path.join(recordsDir, recordName.name));
      if (!record || typeof record !== 'object') continue;
      if (!Number.isInteger(record.pid) || record.pid <= 0) continue;
      if (record.state !== 'ready') continue;
      if (normalizePathKey(record.rootDir) !== wantedRoot) continue;
      if (!isProcessAlive(record.pid)) continue;
      found.push({
        pid: record.pid,
        commit: typeof record.commit === 'string' ? record.commit : null,
        userDataDir: typeof record.userDataDir === 'string' && record.userDataDir.trim()
          ? path.resolve(record.userDataDir)
          : profileDir,
        startedAtMs: Number.isFinite(record.startedAtMs) ? record.startedAtMs : 0,
        mode: typeof record.mode === 'string' ? record.mode : null,
        region: typeof record.region === 'string' ? record.region : null,
      });
    }
  }
  const byPid = new Map();
  for (const instance of found) if (!byPid.has(instance.pid)) byPid.set(instance.pid, instance);
  return [...byPid.values()].sort((a, b) => b.startedAtMs - a.startedAtMs);
}

export function candidateUserDataDirs({
  rootDir,
  explicitUserDataDir = null,
  envUserDataDir = process.env.XDT_USER_DATA_DIR ?? null,
  appDataRoot = process.env.APPDATA ?? null,
  instances = null,
} = {}) {
  const dirs = [];
  const push = (dir) => {
    if (typeof dir !== 'string' || !dir.trim()) return;
    const resolved = path.resolve(dir);
    if (dirs.some((existing) => normalizePathKey(existing) === normalizePathKey(resolved))) return;
    dirs.push(resolved);
  };
  push(explicitUserDataDir);
  push(envUserDataDir);
  const activeInstances = instances ?? findActiveDevInstances(rootDir, { appDataRoot });
  for (const instance of activeInstances) push(instance.userDataDir);
  if (appDataRoot) {
    push(path.join(appDataRoot, DEFAULT_DEV_SANDBOX_DIR));
    push(path.join(appDataRoot, PRODUCTION_SANDBOX_DIR));
  }
  return dirs;
}

function readFileTail(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    const start = Math.max(0, stat.size - maxBytes);
    const length = Math.min(maxBytes, stat.size);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, start);
    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
      }
    }
  }
}

function recentMainLogFiles(logDir) {
  const files = [];
  for (const entry of readDirSafe(logDir)) {
    if (!entry.isFile()) continue;
    const match = /^main-(\d{4}-\d{2}-\d{2})\.log$/.exec(entry.name);
    if (match) files.push({ file: path.join(logDir, entry.name), date: match[1] });
  }
  return files.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
}

function parseEnsureReadyLine(line) {
  if (!line.includes(ENSURE_READY_EVENT)) return null;
  const dbPathMatch = /"dbPath":"((?:[^"\\]|\\.)*)"/.exec(line);
  if (!dbPathMatch) return null;
  let dbPath;
  try {
    dbPath = JSON.parse(`"${dbPathMatch[1]}"`);
  } catch {
    dbPath = dbPathMatch[1];
  }
  if (typeof dbPath !== 'string' || !dbPath.trim()) return null;
  const userIdMatch = /"userId":"((?:[^"\\]|\\.)*)"/.exec(line);
  let userId = null;
  if (userIdMatch) {
    try {
      userId = JSON.parse(`"${userIdMatch[1]}"`);
    } catch {
      userId = userIdMatch[1];
    }
  }
  const timestampMatch = /^\[([^\]]+)\]/.exec(line);
  const timestampMs = timestampMatch ? Date.parse(timestampMatch[1]) : Number.NaN;
  return { dbPath: path.resolve(dbPath), userId, timestampMs, line: line.trim() };
}

function dbPathFromMainLog({ logDir, instances, explicitUserDataDir }) {
  const wantedExplicit = explicitUserDataDir ? normalizePathKey(explicitUserDataDir) : '';
  for (const { file } of recentMainLogFiles(logDir)) {
    const tail = readFileTail(file, LOG_TAIL_BYTES);
    if (!tail) continue;
    const lines = tail.split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = parseEnsureReadyLine(lines[index]);
      if (!parsed) continue;
      const dbDir = normalizePathKey(path.dirname(parsed.dbPath));
      if (wantedExplicit && dbDir !== wantedExplicit) continue;
      if (Number.isFinite(parsed.timestampMs)) {
        const sameDirInstance = instances
          .filter((instance) => normalizePathKey(instance.userDataDir) === dbDir)
          .sort((a, b) => b.startedAtMs - a.startedAtMs)[0];
        if (sameDirInstance && sameDirInstance.startedAtMs > 0
          && parsed.timestampMs + INSTANCE_START_SKEW_MS < sameDirInstance.startedAtMs) {
          break;
        }
      }
      if (!fs.existsSync(parsed.dbPath)) continue;
      return { ...parsed, logFile: file };
    }
  }
  return null;
}

function scanDatabaseFiles(dir) {
  const out = [];
  for (const entry of readDirSafe(dir)) {
    if (!entry.isFile() || !DB_FILE_PATTERN.test(entry.name)) continue;
    const dbFile = path.join(dir, entry.name);
    const stat = statSafe(dbFile);
    const walStat = statSafe(`${dbFile}-wal`);
    const shmStat = statSafe(`${dbFile}-shm`);
    out.push({
      dir,
      file: entry.name,
      path: dbFile,
      size: stat?.size ?? 0,
      dbModifiedMs: stat?.mtimeMs ?? 0,
      walModifiedMs: walStat?.mtimeMs ?? 0,
      shmModifiedMs: shmStat?.mtimeMs ?? 0,
      activityMs: Math.max(stat?.mtimeMs ?? 0, walStat?.mtimeMs ?? 0),
    });
  }
  return out;
}

function formatTimestamp(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms).toISOString();
}

function describeCandidate(candidate, chosen = false) {
  const activity = formatTimestamp(candidate.activityMs);
  const parts = [
    `${candidate.file}${chosen ? ' ← 选中' : ''}`,
    `${Math.round(candidate.size / 1024)} KiB`,
    `db=${formatTimestamp(candidate.dbModifiedMs) ?? '?'}`,
    `wal=${formatTimestamp(candidate.walModifiedMs) ?? '无'}`,
  ];
  if (candidate.shmModifiedMs > candidate.activityMs) {
    parts.push(`shm=${formatTimestamp(candidate.shmModifiedMs)}（不计入活跃判据）`);
  }
  if (activity) parts.push(`activity=${activity}`);
  return parts.join(' ');
}

export function collectMekaSmokeDatabase({
  rootDir,
  logDir,
  explicitDb = null,
  explicitUserDataDir = null,
  envUserDataDir = process.env.XDT_USER_DATA_DIR ?? null,
  appDataRoot = process.env.APPDATA ?? null,
} = {}) {
  const instances = findActiveDevInstances(rootDir, { appDataRoot });
  const userDataDirs = candidateUserDataDirs({
    rootDir,
    explicitUserDataDir,
    envUserDataDir,
    appDataRoot,
    instances,
  });
  const notes = [];
  const base = { ok: false, dbPath: null, source: null, sourceDetail: null, notes, instances, userDataDirs, candidates: [] };

  if (explicitDb) {
    const resolved = path.resolve(explicitDb);
    if (!fs.existsSync(resolved)) {
      return { ...base, source: '--db', sourceDetail: `--db 指定的文件不存在：${resolved}` };
    }
    return {
      ...base,
      ok: true,
      dbPath: resolved,
      source: '--db',
      sourceDetail: `--db 显式指定：${resolved}`,
      candidates: [{ file: path.basename(resolved), path: resolved, chosen: true }],
    };
  }

  const fromLog = dbPathFromMainLog({ logDir, instances, explicitUserDataDir });
  if (fromLog) {
    const dbDir = path.dirname(fromLog.dbPath);
    const candidates = scanDatabaseFiles(dbDir).map((candidate) => ({
      ...candidate,
      chosen: normalizePathKey(candidate.path) === normalizePathKey(fromLog.dbPath),
    }));
    const when = formatTimestamp(fromLog.timestampMs);
    return {
      ...base,
      ok: true,
      dbPath: fromLog.dbPath,
      source: 'main-log',
      sourceDetail: `main 日志 ${path.basename(fromLog.logFile)}`
        + `（localDb.ensureReady.open${when ? ` @ ${when}` : ''}${fromLog.userId ? `，userId=${fromLog.userId}` : ''}）`,
      candidates,
    };
  }

  for (const dir of userDataDirs) {
    const candidates = scanDatabaseFiles(dir);
    if (!candidates.length) continue;
    candidates.sort((a, b) => (b.activityMs - a.activityMs) || a.file.localeCompare(b.file));
    const chosen = candidates[0];
    if (!chosen || chosen.activityMs <= 0) break;
    return {
      ...base,
      ok: true,
      dbPath: chosen.path,
      source: 'mtime',
      sourceDetail: `最近写入的 owner 库（max(db,db-wal) mtime=${formatTimestamp(chosen.activityMs)}）`,
      candidates: candidates.map((candidate, index) => ({ ...candidate, chosen: index === 0 })),
    };
  }

  for (const dir of userDataDirs) {
    const candidates = scanDatabaseFiles(dir);
    if (!candidates.length) continue;
    candidates.sort((a, b) => a.file.localeCompare(b.file));
    const chosen = candidates[candidates.length - 1];
    notes.push('无法从 main 日志或 mtime 判定活跃库，退回旧的字典序选择；请用 --db 显式指定。');
    return {
      ...base,
      ok: true,
      dbPath: chosen.path,
      source: 'lexicographic-fallback',
      sourceDetail: `字典序 .sort().pop() 兜底：${chosen.file}`,
      candidates: candidates.map((candidate) => ({
        ...candidate,
        chosen: candidate.file === chosen.file,
      })),
    };
  }

  return { ...base, sourceDetail: '在任何候选 userData 目录里都没有找到 cindy-meka-*.db' };
}

export function selectMainDesktopPageTarget(targets) {
  if (!Array.isArray(targets)) return undefined;
  const pageTargets = targets.filter((target) => {
    if (target?.type !== 'page' || typeof target.url !== 'string') return false;
    const baseUrl = target.url.split('#')[0];
    return MAIN_APP_PROTOCOL_PATTERN.test(baseUrl) && !AUXILIARY_WINDOW_PATTERN.test(baseUrl);
  });
  return pageTargets.find((target) => !target.url.split('#')[0].includes('?')) ?? pageTargets[0];
}

export function formatDatabaseDiagnostics(result) {
  const lines = [];
  lines.push(result.ok ? `DB=${result.dbPath}` : 'DB=<未解析>');
  lines.push(`来源=${result.sourceDetail ?? '(无)'}${result.source ? ` [${result.source}]` : ''}`);
  if (result.instances.length) {
    lines.push(
      `活动 dev 实例=${result.instances
        .map((instance) => `pid=${instance.pid} commit=${instance.commit ?? '?'} userData=${instance.userDataDir}`)
        .join('；')}`,
    );
  } else {
    lines.push('活动 dev 实例=none（未发现本 checkout 的 ready 实例注册记录）');
  }
  lines.push(`userData 候选=${JSON.stringify(result.userDataDirs)}`);
  if (result.candidates.length) {
    lines.push(`owner 库候选=${result.candidates.length} 个：`);
    for (const candidate of result.candidates) {
      lines.push(`  - ${describeCandidate(candidate, candidate.chosen === true)}`);
    }
  }
  for (const note of result.notes) lines.push(`注意：${note}`);
  return lines.join('\n');
}
