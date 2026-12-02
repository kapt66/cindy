/**
 * Meka 实机验收脚本（`scripts/meka-session-smoke.mjs` / `scripts/meka-ui-smoke.mjs`）共用的
 * 「实例 / userData / owner 数据库」定位逻辑。
 *
 * 为什么需要它：2026-12-02 第九轮同步阶段 C 的现场证据表明，同一个 dev 沙箱里会同时存在
 * **多个历史 owner 的本地库**（`cindy-meka-<ownerId>.db`）——切换账号、旧轮次验收留下的库都会
 * 留在磁盘上。`meka-session-smoke.mjs` 原来用 `readdir().filter(...).sort().pop()` 取字典序最后
 * 一个，结果在沙箱里取到了**旧库**（4 sessions / 1 role），而运行中的实例实际用的是新库
 * （226 sessions / 2 roles）⇒ WL-11.2 选项数与库对不上、WL-11.3 轮询错库超时。这不是产品回归，
 * 是验收脚本的证据链缺陷；本模块把「选哪个库」变成**有来源、可诊断、可显式覆盖**的确定性结果。
 *
 * 解析顺序（collectMekaSmokeDatabase）：
 *   0. `--db <path>`（显式指定，最高优先级；不存在直接报前置错误，不静默回落）；
 *   1. 本 checkout 的 main 日志（`apps/desktop/logs/main-<date>.log`）里**最近一次**
 *      `"event":"localDb.ensureReady.open"` 的 `dbPath`——这是运行中实例自己写下的真实库路径，
 *      也是唯一「谁在用」的直接证据；有活动实例注册记录（`.dev-instances/<pid>.json`）时还会
 *      要求该日志时间不早于实例启动时间，避免读到上一个实例的行；
 *   2. 同一 userData 目录里「最近有写入」的库：`max(mtime(db), mtime(db-wal))`。**刻意不把
 *      `-shm` 计入**——只读打开（例如人工核对）也会刷新 `-shm`，实测沙箱里旧库的 `-shm` 比
 *      活跃库还新；
 *   3. 兜底才退回旧的字典序 `.sort().pop()` 行为，并显式标记 `lexicographic-fallback`，
 *      让维护者一眼看出「这次不是按证据选的」。
 *
 * 本模块只读文件系统（不启动/重启 dev、不写任何文件）；`--print-db` 就是它的诊断出口。
 */

import fs from 'node:fs';
import path from 'node:path';

/** dev 默认隔离沙箱名（与 `scripts/restart-desktop-remote.mjs` 的 `defaultIsolatedUserDataDir` 同构）。 */
export const DEFAULT_DEV_SANDBOX_DIR = 'CindyMeka-dev2-dev';
/** 正式版 profile 目录名（非隔离 dev 与正式版共用）。 */
export const PRODUCTION_SANDBOX_DIR = 'CindyMeka';
/** owner 本地库文件名；`.bak.*` / `-wal` / `-shm` 都不匹配。 */
const DB_FILE_PATTERN = /^cindy-meka-.*\.db$/;
const ENSURE_READY_EVENT = '"localDb.ensureReady.open"';
/** 日志尾部读取上限。main 日志按天切分，单日几 MB；只关心最后的 ensureReady 行。 */
const LOG_TAIL_BYTES = 1_500_000;
/** 日志行允许早于实例启动时间的抖动（启动瞬间写入时钟差）。 */
const INSTANCE_START_SKEW_MS = 120_000;

/** 路径规范化后的比较键（Windows 大小写/斜杠不敏感）；空值返回空串。 */
export function normalizePathKey(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const resolved = path.resolve(value);
  const slashed = resolved.replace(/\\+/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/** 与 `scripts/restart-desktop-remote.mjs` 的 `isProcessAlive` 同义：ESRCH 才算不在。 */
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

/**
 * 发现**本 checkout 当前活动**的 dev 实例（`<userData>/.dev-instances/<pid>.json`）。
 *
 * 只看 `rootDir === rootDir`、`state === 'ready'`、pid 仍存活的记录，按启动时间倒序。注册表目录
 * 可能散落在多个 profile（`%APPDATA%/CindyMeka*`：正式版 / dev / 各隔离沙箱），因此逐个扫描。
 * 注册表缺失（例如没有 dev 在跑）时返回空数组——调用方必须继续用默认沙箱 / 显式参数兜底，
 * 不能把「没实例」当成「没库」。
 */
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

/**
 * userData 目录候选（有序、去重）：`--user-data-dir` > `XDT_USER_DATA_DIR` > 活动实例自己的
 * userDataDir > dev 默认隔离沙箱 > 正式版 profile。`--user-data-dir` 显式给定时仍然排在第一位，
 * 保证「用户点名哪个沙箱就用哪个」；后面的候选只在它里面找不到库时才用。
 */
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

/** 从文件尾部读至多 maxBytes 字节（日志可能很大，只关心最近的行）。 */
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
        /* 忽略关闭期错误 */
      }
    }
  }
}

/** 该目录下 main 日志文件（新→旧）；只取最近 3 个，覆盖跨零点的运行实例。 */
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

/**
 * 从 main 日志里找「最近一次打开的 owner 库」。返回 `{ dbPath, logFile, timestampMs, userId }`
 * 或 `null`。实例注册记录存在时要求日志时间不早于该实例启动时间（允许 INSTANCE_START_SKEW_MS
 * 抖动），否则视为上一个实例留下的行、继续向前找。
 */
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
          // 这一行是同一 checkout 更早的实例写的，换下一个更早的候选没有意义——日志是倒序读的，
          // 再往前只会更旧，所以直接看下一个日志文件。
          break;
        }
      }
      if (!fs.existsSync(parsed.dbPath)) continue;
      return { ...parsed, logFile: file };
    }
  }
  return null;
}

/** 目录里的 owner 库及其「最近写入时间」。`-wal` 计入、`-shm` 刻意不计入（见文件头注释）。 */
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

/**
 * 解析本次实跑应读的 owner 库。返回结构（全部字段都可直接打印/进 JSON）：
 * `{ ok, dbPath, source, sourceDetail, notes, instances, userDataDirs, candidates }`。
 * `source` ∈ `'--db' | 'main-log' | 'mtime' | 'lexicographic-fallback' | null`。
 */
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

  // 1) main 日志：运行中实例自己写下的 dbPath。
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

  // 2) 同目录「最近有写入」的库。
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

  // 3) 兜底：保持旧行为（字典序最后一个），但显式标注来源，便于识别「没按证据选」。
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

/** 把 `collectMekaSmokeDatabase()` 的结果格式化成多行 stderr 诊断（不吞掉任何候选）。 */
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
