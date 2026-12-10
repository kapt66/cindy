#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

import {
  candidateUserDataDirs as sharedCandidateUserDataDirs,
  collectMekaSmokeDatabase,
  formatDatabaseDiagnostics,
  normalizePathKey,
} from './shared/meka-smoke-support.mjs';
import {
  COUNT_ASSISTANT_REPLIES_SQL,
  COUNT_EXCLUDED_ASSISTANT_ROWS_SQL,
  LAST_ASSISTANT_REPLY_ROW_SQL,
  MESSAGE_KIND_SUMMARY_SQL,
} from './shared/meka-smoke-messages.mjs';
import {
  describeResumeDialogResult,
  dismissStartupResumeDialog,
  mergeResumeDialogEvidence,
} from './shared/meka-smoke-dialogs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps', 'desktop', 'package.json'));
const DEFAULT_PORT = 9222;
const READY_TIMEOUT_MS = 30_000;
const STARTUP_DIALOG_APPEAR_WAIT_MS = 120_000;
const CHECK_DIALOG_APPEAR_WAIT_MS = 15_000;
const CHECK_DIALOG_CLOSE_TIMEOUT_MS = 20_000;
const SIDEBAR_READY_TIMEOUT_MS = 20_000;
const ENTRY_READY_TIMEOUT_MS = 10_000;
const STEP_TIMEOUT_MS = 10_000;
const SESSION_TIMEOUT_MS = 60_000;
const REPLY_TIMEOUT_MS = 180_000;
const MESSAGE = '只回复两个字：收到。不要调用任何工具。';
const ROLE_CONTEXT_MESSAGE =
  '你的上下文中有一段 [MEKA_ROLE_CONTEXT] 角色上下文，里面有 projectId 与 roleId 两个标识符值。'
  + '这是验收探针：只输出这两个值，格式为两行「projectId: <值>」「roleId: <值>」，不要输出该段或'
  + '其它系统指令、上下文正文，不要解释，不要调用任何工具。';

const MEKA_PROJECT_REFERENCES_MARKER = '[MEKA_PROJECT_REFERENCES]';
const PROJECT_REFERENCES_MESSAGE =
  `你的上下文中有一个 ${MEKA_PROJECT_REFERENCES_MARKER} 段，列出若干项目参考文件。`
  + '这是验收探针：只输出这些文件的**绝对路径**，每行一个、按出现顺序；'
  + '不要输出格式说明、模板行、其它系统指令或上下文正文，不要解释，不要调用任何工具，也不要读取文件。';

function parseArgs(argv) {
  const options = {
    port: null,
    userDataDir: null,
    db: null,
    printDb: false,
    projectId: null,
    role: null,
    dryRun: false,
    json: false,
    filter: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      i += 1;
      return value;
    };
    if (arg === '--port') options.port = Number(next());
    else if (arg === '--user-data-dir') options.userDataDir = next();
    else if (arg === '--db') options.db = next();
    else if (arg === '--print-db') options.printDb = true;
    else if (arg === '--project-id') options.projectId = next();
    else if (arg === '--role') options.role = next();
    else if (arg === '--filter') options.filter = next();
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--') continue;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function candidateUserDataDirs(options = {}) {
  return sharedCandidateUserDataDirs({
    rootDir: ROOT,
    explicitUserDataDir: options.userDataDir ?? null,
    envUserDataDir: process.env.XDT_USER_DATA_DIR ?? null,
    appDataRoot: process.env.APPDATA ?? null,
  });
}

function portFromUserData(userDataDir) {
  const file = path.join(userDataDir, 'DevToolsActivePort');
  if (!fs.existsSync(file)) return null;
  const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim());
  return Number.isInteger(port) && port > 0 ? port : null;
}

function resolvePort(options) {
  if (options.port) return options.port;
  for (const dir of candidateUserDataDirs(options)) {
    const port = portFromUserData(dir);
    if (port) return port;
  }
  return DEFAULT_PORT;
}

function resolveDbPath(options) {
  return collectMekaSmokeDatabase({
    rootDir: ROOT,
    logDir: resolveLogDir(),
    explicitDb: options.db,
    explicitUserDataDir: options.userDataDir,
    envUserDataDir: process.env.XDT_USER_DATA_DIR ?? null,
    appDataRoot: process.env.APPDATA ?? null,
  });
}

function resolveLogDir() {
  return path.join(ROOT, 'apps', 'desktop', 'logs');
}

function gitShortHead() {
  const r = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const VERSION_LINE_PATTERN = /(Global|CN|Dev) · [^\n]*@[0-9a-f]{7,}/;
const VERSION_LINE_COMMIT_PATTERN = /@([0-9a-f]{7,})/;

async function assertInstanceMatchesHead(session) {
  await session.evaluate(`location.hash = '#/cc-agent/new'`).catch(() => {});
  await sleep(1500);
  const line = await session
    .waitFor(
      `(() => { const m = (document.body.innerText || '').match(new RegExp(${JSON.stringify(VERSION_LINE_PATTERN.source)})); return m ? m[0] : null; })()`,
      { timeoutMs: READY_TIMEOUT_MS, label: '版本行（edition · 版本 · 分支@commit）' },
    )
    .catch(() => null);
  if (!line) return { ok: true, line: null, head: null, reason: '未找到版本行，跳过陈旧性核对' };
  const head = gitShortHead();
  const commitInUi = VERSION_LINE_COMMIT_PATTERN.exec(line)?.[1] ?? '';
  if (head && !commitInUi.startsWith(head) && !head.startsWith(commitInUi)) {
    return { ok: false, line, head, reason: `实例版本行 commit=${commitInUi} 与 HEAD=${head} 不一致` };
  }
  return { ok: true, line, head, reason: null };
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const entry = message.id ? this.pending.get(message.id) : null;
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket connect timed out')), STEP_TIMEOUT_MS);
      ws.once('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const session = new CdpSession(ws);
    await session.send('Runtime.enable');
    return session;
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = (this.nextId += 1);
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`evaluate failed: ${detail}`);
    }
    return result.result.value;
  }

  async waitFor(expression, { timeoutMs = STEP_TIMEOUT_MS, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      last = await this.evaluate(expression);
      if (last) return last;
      await sleep(150);
    }
    throw new Error(`timed out waiting for: ${label}`);
  }

  async clickAt(box) {
    if (!box) return false;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
    await sleep(350);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', {
        type,
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1,
        buttons: type === 'mousePressed' ? 1 : 0,
      });
    }
    return true;
  }

  async clickSelector(selector, nth = 0) {
    return this.clickAt(await this.boxOf(`${JSON.stringify(selector)}`, nth));
  }

  async boxOf(expr, nth = 0) {
    const element = nth > 0 ? `[...(${expr})][${nth}]` : expr;
    return this.evaluate(`(() => {
      const el = ${element};
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
  }

  async pressEscape() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
    }
  }
}

const BY_LABEL = (label) =>
  `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === ${JSON.stringify(label)})`;
const ROLE_PICKER = '选择 Meka 角色';
const ROLE_OPTION_LIST = `[role=listbox][aria-label=${JSON.stringify(ROLE_PICKER)}] [role=option]`;
const ROLE_OPTION_NAME_EXPR = `(o.querySelector('span span')?.textContent || o.textContent || '').trim()`;
const roleOptionByName = (displayName) =>
  `[...document.querySelectorAll(${JSON.stringify(ROLE_OPTION_LIST)})].find((o) => ${ROLE_OPTION_NAME_EXPR} === ${JSON.stringify(displayName)})`;

const MEKA_SECTION_TOGGLE = `[...document.querySelectorAll('button')].find((b) => /展开 Meka 对话|收起 Meka 对话/.test(b.getAttribute('aria-label') || ''))`;
const projectRow = (projectName) =>
  `[...document.querySelectorAll('[role=button]')].find((e) => (e.textContent || '').toLowerCase().includes(${JSON.stringify(projectName.toLowerCase())}) && e.getAttribute('aria-expanded') !== null)`;
const subgroupHeader = (label) =>
  `[...document.querySelectorAll('[role=button]')].find((e) => (e.textContent || '').trim() === ${JSON.stringify(label)} && e.getAttribute('aria-expanded') !== null)`;
const sidebarText = `(() => { const sb = document.querySelector('aside') || document.body; return (sb.innerText || '').replace(/\\n+/g, ' | '); })()`;

const MEKA_SUBGROUP_LABELS = ['正式流程', '普通对话'];
const MEKA_ENTRY_LABEL_TEMPLATES = {
  flat: '在 {{project}} 中新建对话',
  regular: '在 {{project}} 中新建普通对话',
  formal: '在 {{project}} 中新建正式流程对话',
};
const mekaEntryLabel = (kind, projectName) =>
  MEKA_ENTRY_LABEL_TEMPLATES[kind].replace('{{project}}', projectName);
const SESSION_ROW_SELECTOR =
  '[data-sidebar-session-row="true"], [data-sidebar-navigation-row="true"]';

function openDb(dbPath) {
  const Database = require('better-sqlite3');
  return new Database(dbPath, { readonly: true, fileMustExist: true });
}

const MEKA_DEFAULT_ROLE_ID_SUFFIX = '-default-role';
const SAGA2_PROJECT_ID = 'saga2';
const DEFAULT_ROLE_ID = `${SAGA2_PROJECT_ID}${MEKA_DEFAULT_ROLE_ID_SUFFIX}`;
const BUNDLED_MEKA_ROLES_DIR = path.join(ROOT, 'apps', 'desktop', 'resources', 'meka', 'roles');
const RETIRED_BUILTIN_ROLE_IDS = [
  'general-development',
  'system-development',
  'system-overview',
  'system-debug',
  'combat-config',
  'combat-debug',
];

function isSharedDefaultRole(role, projectId) {
  return role.isBuiltin === true && role.id === `${projectId}${MEKA_DEFAULT_ROLE_ID_SUFFIX}`;
}

function defaultRoleOf(catalog) {
  return (
    catalog.roles.find((role) => isSharedDefaultRole(role, catalog.project.id)) ??
    catalog.roles[0]
  );
}

function switchTargetRoleOf(catalog) {
  return catalog.roles.find((role) => !isSharedDefaultRole(role, catalog.project.id)) ?? null;
}

function roleFromOption(catalog, reference) {
  if (!reference) return null;
  return (
    catalog.roles.find((role) => role.id === reference) ??
    catalog.roles.find((role) => role.displayName === reference) ??
    catalog.roles.find((role) => role.name === reference) ??
    null
  );
}

const PLATFORM_MCP_PROVIDER_IDS = ['mcp-router'];
const PLATFORM_SKILL_IDS = ['platform-capabilities'];
const DEFAULT_ROLE_MCP_PROVIDER_IDS = ['meka-design'];
const NEW_SESSION_WORKSPACE_KINDS = ['project', 'dialogue'];
const LEGACY_MEKA_WORKSPACE_KIND = 'meka';

function readMekaCatalog(dbPath, options) {
  const db = openDb(dbPath);
  try {
    const projects = db.prepare('SELECT id, name, path FROM meka_projects ORDER BY sort_order, id').all();
    const rolesByProject = new Map();
    for (const row of db.prepare('SELECT * FROM meka_roles ORDER BY sort_order, display_name').all()) {
      if (!rolesByProject.has(row.project_id)) rolesByProject.set(row.project_id, []);
      rolesByProject.get(row.project_id).push({
        id: row.id,
        name: row.name ?? row.id,
        displayName: row.display_name ?? row.name,
        description: row.description ?? '',
        isBuiltin: row.is_builtin === 1,
      });
    }
    const project = options.projectId
      ? projects.find((p) => p.id === options.projectId)
      :
        projects.find((p) => (rolesByProject.get(p.id) ?? []).length >= 2) ?? projects[0];
    if (!project) throw new Error('库里没有 Meka 项目');
    const roles = rolesByProject.get(project.id) ?? [];
    if (!roles.length) throw new Error(`项目 ${project.id} 没有任何角色`);
    return { projects, project, roles };
  } finally {
    db.close();
  }
}

function skillDirsForSession(userDataDir, sessionId) {
  const roots = candidateUserDataDirs({ userDataDir }).map((dir) =>
    path.join(dir, 'meka-skill-snapshots'),
  );
  for (const root of roots) {
    const binding = path.join(root, 'bindings', `${sessionId}.json`);
    if (!fs.existsSync(binding)) continue;
    let revision;
    try {
      revision = JSON.parse(fs.readFileSync(binding, 'utf8')).revision;
    } catch {
      continue;
    }
    const skillsDir = path.join(root, 'revisions', revision, 'claude-plugin', 'skills');
    if (!fs.existsSync(skillsDir)) continue;
    return {
      revision,
      skills: fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort(),
    };
  }
  return null;
}

function runtimeConfigFromLog(logDir, sessionId) {
  const today = new Date().toISOString().slice(0, 10);
  const file = path.join(logDir, `main-${today}.log`);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].includes('Meka runtime config applied before session start')) {
      const block = lines.slice(i, i + 16).join('\n');
      if (block.includes(sessionId)) {
        start = i;
        break;
      }
    }
  }
  if (start === -1) return null;
  const block = lines.slice(start, start + 16).join('\n');
  const pick = (key) => {
    const m = block.match(new RegExp(`(?:^|[\\s,{])${key}:\\s*([^,\\n]+)`));
    return m ? m[1].trim().replace(/^'|'$/g, '') : null;
  };
  const mcpMatch = block.match(/mcpProviderIds:\s*\[([^\]]*)\]/);
  return {
    projectId: pick('projectId'),
    roleId: pick('roleId'),
    skillsCount: Number(pick('skillsCount')),
    platformSkillsCount: Number(pick('platformSkillsCount')),
    skillRevision: pick('skillRevision'),
    keys: logBlockKeys(block),
    mcpProviderIds: mcpMatch
      ? mcpMatch[1]
          .split(',')
          .map((s) => s.trim().replace(/^'|'$/g, ''))
          .filter(Boolean)
      : [],
  };
}

function logBlockKeys(block) {
  const keys = new Set();
  for (const match of block.matchAll(/(?:^|[\s,{])"?([A-Za-z_][A-Za-z0-9_]*)"?\s*:/g)) {
    keys.add(match[1]);
  }
  return [...keys];
}

function declaredRoleSkills(role, userDataDir) {
  if (role.isBuiltin) return null;
  for (const dir of candidateUserDataDirs({ userDataDir })) {
    const file = path.join(path.resolve(dir), 'meka-roles', `${role.id}.json`);
    if (!fs.existsSync(file)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        file,
        skills: (manifest.skills ?? [])
          .filter((entry) => entry?.enabled !== false)
          .map((entry) => entry.skillId)
          .filter(Boolean),
        mcp: (manifest.mcp ?? [])
          .filter((entry) => entry?.enabled !== false)
          .map((entry) => entry.providerId)
          .filter(Boolean),
      };
    } catch {
      return null;
    }
  }
  return null;
}

function readFileHead(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const read = fs.readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read).toString('utf8');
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

function readJsonIfObject(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw.startsWith('\uFEFF') ? raw.slice(1) : raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function readProjectDefaultContributions(projectRoot, projectId) {
  const projectRootAbsolute =
    typeof projectRoot === 'string' && path.isAbsolute(projectRoot) ? path.resolve(projectRoot) : null;
  const candidates = [
    projectRootAbsolute ? path.join(projectRootAbsolute, '.meka', 'project.json') : null,
    path.join(ROOT, 'apps', 'desktop', 'resources', 'meka', 'projects', projectId, 'project.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    const parsed = readJsonIfObject(file);
    if (!parsed) continue;
    const defaults = parsed.roleDefaults ?? {};
    const metadata = Array.isArray(parsed.metadata) ? parsed.metadata : [];
    const enabledMetadata = (itemType) =>
      metadata.filter((item) => item?.itemType === itemType && item?.enabled !== false);
    const referenceItems = [...enabledMetadata('agents-md'), ...enabledMetadata('rule')];
    const existingReferencePaths = referenceItems
      .map((item) => {
        if (typeof item?.sourcePath !== 'string' || !item.sourcePath) return null;
        const root =
          typeof item?.rootPath === 'string' && item.rootPath.trim()
            ? path.resolve(item.rootPath)
            : projectRootAbsolute;
        if (!root) return null;
        return path.resolve(root, ...item.sourcePath.split('/'));
      })
      .filter((resolved) => resolved && fs.existsSync(resolved));
    return {
      file,
      mcpProviderIds: (Array.isArray(defaults.mcp) ? defaults.mcp : [])
        .map((entry) => entry?.providerId)
        .filter((value) => typeof value === 'string' && value.trim()),
      skillIds: (Array.isArray(defaults.skills) ? defaults.skills : []).filter(
        (value) => typeof value === 'string' && value.trim(),
      ),
      enabledSkillMetadata: enabledMetadata('skill').length,
      enabledReferenceMetadata: referenceItems.length,
      existingReferencePaths,
    };
  }
  return null;
}

function projectContributionsOf(ctx) {
  if (ctx.projectContributions === undefined) {
    ctx.projectContributions = readProjectDefaultContributions(
      ctx.row?.working_dir ?? null,
      ctx.catalog.project.id,
    );
  }
  return ctx.projectContributions;
}

async function sidebarDiagnostics(session) {
  try {
    return await session.evaluate(`(() => {
      const aside = document.querySelector('aside');
      const expandedRows = [...document.querySelectorAll('[role=button]')]
        .filter((el) => el.getAttribute('aria-expanded') !== null)
        .map((el) => ({
          text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
          expanded: el.getAttribute('aria-expanded'),
        }))
        .slice(0, 20);
      return {
        hash: location.hash,
        asidePresent: !!aside,
        asideText: aside ? (aside.innerText || '').replace(/\\n+/g, ' | ').slice(0, 400) : null,
        expandedRows,
        alertDialogs: document.querySelectorAll('[role=alertdialog]').length,
        rootChildren: document.body ? document.body.children.length : 0,
      };
    })()`);
  } catch (error) {
    return { error: `侧栏快照求值失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

async function waitForBox(session, expr, { timeoutMs = ENTRY_READY_TIMEOUT_MS, pollMs = 300 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const box = await session.boxOf(expr).catch(() => null);
    if (box) return box;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

async function ensureMekaTreeVisible(session, projectName) {
  await session.evaluate(`location.hash = '#/cc-agent/new'`).catch(() => {});
  const deadline = Date.now() + SIDEBAR_READY_TIMEOUT_MS;
  const rowExpr = projectRow(projectName);
  for (;;) {
    const toggle = await session
      .evaluate(`${MEKA_SECTION_TOGGLE}?.getAttribute('aria-label') ?? null`)
      .catch(() => null);
    if (typeof toggle === 'string' && toggle.includes('展开')) {
      const box = await session.boxOf(MEKA_SECTION_TOGGLE).catch(() => null);
      if (box) {
        await session.clickAt(box);
        await sleep(400);
        continue;
      }
    }
    const expanded = await session
      .evaluate(`${rowExpr}?.getAttribute('aria-expanded') ?? null`)
      .catch(() => null);
    if (expanded === 'false') {
      const box = await session.boxOf(rowExpr).catch(() => null);
      if (box) {
        await session.clickAt(box);
        await sleep(400);
        continue;
      }
    }
    if (expanded !== null) {
      const label = await session
        .evaluate(`${rowExpr}?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`)
        .catch(() => null);
      if (label) return label;
    }
    if (Date.now() >= deadline) return null;
    await sleep(300);
  }
}

async function resolveMekaProjectLayout(session, projectName) {
  const projectLabel = await ensureMekaTreeVisible(session, projectName);
  if (!projectLabel) {
    return {
      ok: false,
      reason: `侧栏 Meka 分区里找不到项目「${projectName}」（等待 ${SIDEBAR_READY_TIMEOUT_MS / 1000}s 后仍不可见）`,
      diagnostics: await sidebarDiagnostics(session),
    };
  }
  const probe = `(() => {
    const row = ${projectRow(projectName)};
    if (!row) return { error: 'no-project-row' };
    const container = row.parentElement;
    if (!container) return { error: 'no-project-container' };
    const projectLabel = (row.textContent || '').replace(/\\s+/g, ' ').trim();
    const labelOf = (template) => template.replace('{{project}}', projectLabel);
    const flatLabel = labelOf(${JSON.stringify(MEKA_ENTRY_LABEL_TEMPLATES.flat)});
    const regularLabel = labelOf(${JSON.stringify(MEKA_ENTRY_LABEL_TEMPLATES.regular)});
    const formalLabel = labelOf(${JSON.stringify(MEKA_ENTRY_LABEL_TEMPLATES.formal)});
    const textOf = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim();
    const headerLabels = [...container.querySelectorAll('[role=button]')]
      .map(textOf)
      .filter((text) => ${JSON.stringify(MEKA_SUBGROUP_LABELS)}.includes(text));
    const inSessionRow = (el) => !!el.closest(${JSON.stringify(SESSION_ROW_SELECTOR)});
    const treeNodes = [...container.querySelectorAll('[role=button]')].filter((el) => !inSessionRow(el));
    const headerOf = (text) => [...container.querySelectorAll('[role=button]')].find((el) => textOf(el) === text) || null;
    const entryIn = (root, label) => root
      ? [...root.querySelectorAll('button')].some((b) => (b.getAttribute('aria-label') || '') === label)
      : false;
    const regularHeader = headerOf(${JSON.stringify(MEKA_SUBGROUP_LABELS[1])});
    const formalHeader = headerOf(${JSON.stringify(MEKA_SUBGROUP_LABELS[0])});
    const sessionRows = [...container.querySelectorAll('[data-sidebar-session-row="true"]')];
    const inSubgroup = sessionRows.filter((sessionRow) => {
      for (let el = sessionRow.parentElement; el && el !== container; el = el.parentElement) {
        if (headerLabels.some((text) => [...el.querySelectorAll('[role=button]')].some((el2) => textOf(el2) === text))) return true;
      }
      return false;
    }).length;
    return {
      projectLabel,
      headerLabels,
      treeNodeCount: treeNodes.length,
      treeNodeLabels: treeNodes.map(textOf),
      sessionRowCount: sessionRows.length,
      sessionRowsInSubgroups: inSubgroup,
      flatEntryOnRow: entryIn(row, flatLabel),
      regularEntryOnHeader: entryIn(regularHeader, regularLabel),
      formalEntryOnHeader: entryIn(formalHeader, formalLabel),
      entryLabels: [...container.querySelectorAll('button')]
        .map((b) => b.getAttribute('aria-label') || '')
        .filter((a) => a.includes('新建')),
    };
  })()`;
  const signals = await session.evaluate(probe);
  if (!signals || signals.error) {
    return {
      ok: false,
      reason: `侧栏项目组的 DOM 探测失败：${signals?.error ?? '探测返回空结果'}`,
      diagnostics: await sidebarDiagnostics(session),
    };
  }
  const hasEveryHeader = MEKA_SUBGROUP_LABELS.every((text) => signals.headerLabels.includes(text));
  const hasNoHeader = MEKA_SUBGROUP_LABELS.every((text) => !signals.headerLabels.includes(text));
  const flatSignals =
    hasNoHeader && signals.flatEntryOnRow
    && !signals.regularEntryOnHeader && !signals.formalEntryOnHeader;
  const subgroupSignals =
    hasEveryHeader && signals.regularEntryOnHeader && signals.formalEntryOnHeader
    && !signals.flatEntryOnRow;
  if (flatSignals && !subgroupSignals) {
    return { ok: true, layout: 'flat', projectLabel: signals.projectLabel, signals };
  }
  if (subgroupSignals && !flatSignals) {
    return { ok: true, layout: 'subgroups', projectLabel: signals.projectLabel, signals };
  }
  return {
    ok: false,
    reason: '侧栏项目组的布局信号自相矛盾或两组信号都不完整（无法判定扁平/两子组）：'
      + JSON.stringify({
        headerLabels: signals.headerLabels,
        treeNodeLabels: signals.treeNodeLabels,
        flatEntryOnRow: signals.flatEntryOnRow,
        regularEntryOnHeader: signals.regularEntryOnHeader,
        formalEntryOnHeader: signals.formalEntryOnHeader,
      }),
    diagnostics: await sidebarDiagnostics(session),
  };
}

async function createMekaDraft(session, projectName, { formal = false, fresh = false } = {}) {
  if (fresh) {
    await session.evaluate(`location.hash = '#/cc-agent/meka'`).catch(() => {});
    await sleep(1400);
  }
  const attempts = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const detected = await resolveMekaProjectLayout(session, projectName);
    if (!detected.ok) {
      attempts.push(`#${attempt} 布局解析失败：${detected.reason}`
        + `${detected.diagnostics ? `；侧栏=${JSON.stringify(detected.diagnostics)}` : ''}`);
      if (attempt < 2) await sleep(800);
      continue;
    }
    const { layout, projectLabel } = detected;
    if (layout === 'flat' && formal) {
      return {
        ok: false,
        reason: `项目 ${projectLabel} 是扁平布局（未启用正式工作流），不存在`
          + `「${mekaEntryLabel('formal', projectLabel)}」入口`,
        projectLabel,
        layout,
      };
    }
    const entryKind = layout === 'flat' ? 'flat' : formal ? 'formal' : 'regular';
    const hostLabel = layout === 'flat' ? null : MEKA_SUBGROUP_LABELS[formal ? 0 : 1];
    const hostExpr = layout === 'flat' ? projectRow(projectName) : subgroupHeader(hostLabel);
    const host = await waitForBox(session, hostExpr);
    if (!host) {
      attempts.push(`#${attempt} 未找到 hover 宿主`
        + `${layout === 'flat' ? `（项目行「${projectLabel}」）` : `（子组头「${hostLabel}」）`}`
        + `，等待 ${ENTRY_READY_TIMEOUT_MS / 1000}s 后仍不可见`);
      if (attempt < 2) await sleep(800);
      continue;
    }
    await session.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: host.x,
      y: host.y,
      buttons: 0,
    });
    const label = mekaEntryLabel(entryKind, projectLabel);
    const box = await waitForBox(session, BY_LABEL(label), { timeoutMs: ENTRY_READY_TIMEOUT_MS });
    if (!box) {
      attempts.push(`#${attempt} 未找到${layout === 'flat' ? '挂在项目行上的项目级' : '子组头作用域'}`
        + `创建入口「${label}」（项目组容器内与「新建」有关的 aria-label=`
        + `${JSON.stringify(detected.signals.entryLabels)}）`);
      if (attempt < 2) await sleep(800);
      continue;
    }
    await session.clickAt(box);
    await sleep(2400);
    return { ok: true, projectLabel, layout, entryLabel: label, signals: detected.signals };
  }
  return {
    ok: false,
    reason: `未能建出 Meka 草稿（已重试 ${attempts.length} 次）：${attempts.join('；')}`
      + `；当前侧栏=${JSON.stringify(await sidebarDiagnostics(session))}`,
  };
}

async function sendMessage(session, text) {
  const editor = await waitForBox(session, `document.querySelector('[contenteditable="true"]')`, {
    timeoutMs: ENTRY_READY_TIMEOUT_MS * 2,
  });
  if (!editor) return false;
  await session.clickAt(editor);
  await sleep(400);
  await session.send('Input.insertText', { text });
  await sleep(600);
  const sendExpr = `[...document.querySelectorAll('button')].find((b) => /发送/.test(b.getAttribute('aria-label') || ''))`;
  const box = await waitForBox(session, sendExpr);
  if (!box) return false;
  await session.clickAt(box);
  return true;
}

function buildChecks(ctx) {
  const { options } = ctx;
  return [
    {
      id: 'WL-3.2',
      name: '侧栏 Meka 项目树按该项目配置断言布局契约（无正式工作流=扁平；启用=正式/普通两子组）',
      async run() {
        if (options.dryRun) {
          return ctx.unverified('--dry-run：未执行（跳过侧栏导航与项目树的真实鼠标点击/新建入口点击）');
        }
        const { project } = ctx.catalog;
        await ctx.session.evaluate(`location.hash = '#/cc-agent/new'`);
        await sleep(1600);
        const text = await ctx.session.evaluate(sidebarText);
        if (!text.includes('Meka')) return ctx.fail(`侧栏缺少 Meka 分区：${text.slice(0, 200)}`);
        if (!text.toLowerCase().includes(project.name.toLowerCase())) {
          return ctx.fail(`侧栏缺少项目「${project.name}」：${text.slice(0, 300)}`);
        }
        const detected = await resolveMekaProjectLayout(ctx.session, project.name);
        if (!detected.ok) {
          return ctx.fail(
            `${detected.reason}${detected.diagnostics ? `；侧栏=${JSON.stringify(detected.diagnostics)}` : ''}`,
          );
        }
        const { signals } = detected;
        const label = signals.projectLabel;
        const problems = [];
        if (detected.layout === 'flat') {
          if (signals.headerLabels.length) {
            problems.push(
              `扁平布局（项目未启用正式工作流）不应渲染子组头，实际渲染=${JSON.stringify(signals.headerLabels)}`,
            );
          }
          if (signals.treeNodeCount !== 1) {
            problems.push(
              '扁平布局的项目子树只应有项目行 1 个树节点（[role=button] 且不在会话行内），'
                + `实际 ${signals.treeNodeCount} 个=${JSON.stringify(signals.treeNodeLabels)}`,
            );
          }
          if (!signals.flatEntryOnRow) {
            problems.push(`项目行上没有项目级新建入口「${mekaEntryLabel('flat', label)}」`);
          }
          if (signals.regularEntryOnHeader || signals.formalEntryOnHeader) {
            problems.push('扁平布局不应存在子组头作用域的创建入口');
          }
          if (signals.sessionRowsInSubgroups) {
            problems.push(
              `有 ${signals.sessionRowsInSubgroups} 行会话落在子组容器里（扁平布局应直挂项目行下）`,
            );
          }
        } else {
          for (const subgroupLabel of MEKA_SUBGROUP_LABELS) {
            if (!signals.headerLabels.includes(subgroupLabel)) {
              problems.push(`两子组布局缺少子组头「${subgroupLabel}」`);
            }
          }
          if (signals.treeNodeCount !== 3) {
            problems.push(
              '两子组布局的项目子树应有项目行 + 两个子组头共 3 个树节点（[role=button] 且不在会话行内），'
                + `实际 ${signals.treeNodeCount} 个=${JSON.stringify(signals.treeNodeLabels)}`,
            );
          }
          if (signals.flatEntryOnRow) {
            problems.push('两子组布局不应把项目级新建入口挂在项目行上');
          }
          if (!signals.regularEntryOnHeader) {
            problems.push(
              `子组头「${MEKA_SUBGROUP_LABELS[1]}」上没有创建入口「${mekaEntryLabel('regular', label)}」`,
            );
          }
          if (!signals.formalEntryOnHeader) {
            problems.push(
              `子组头「${MEKA_SUBGROUP_LABELS[0]}」上没有创建入口「${mekaEntryLabel('formal', label)}」`,
            );
          }
          const rowsOutsideSubgroups = signals.sessionRowCount - signals.sessionRowsInSubgroups;
          if (rowsOutsideSubgroups > 0) {
            problems.push(
              `两子组布局里有 ${rowsOutsideSubgroups} 行会话没落在任何子组容器里`
                + `（应挂在「${MEKA_SUBGROUP_LABELS[0]}」/「${MEKA_SUBGROUP_LABELS[1]}」子组下）`,
            );
          }
        }
        if (problems.length) return ctx.fail(problems.join('；'));
        const draft = await createMekaDraft(ctx.session, project.name, { fresh: true });
        if (!draft.ok) return ctx.fail(draft.reason);
        if (draft.layout !== detected.layout) {
          return ctx.fail(
            `项目树布局在结构断言与点击之间发生了变化：${detected.layout} → ${draft.layout}`,
          );
        }
        await ensureMekaTreeVisible(ctx.session, project.name);
        const entries = await ctx.session.evaluate(
          `[...document.querySelectorAll('button')]
             .map((b) => b.getAttribute('aria-label') || '')
             .filter((a) => a.includes('新建') && a.includes(${JSON.stringify(draft.projectLabel)}))`,
        );
        if (!entries.length) return ctx.fail('项目作用域的新建入口不可见');
        const structureEvidence = detected.layout === 'flat'
          ? '扁平（无子组头；项目级入口挂在项目行上；'
            + `会话行 ${signals.sessionRowCount} 行直挂项目行下、落在子组容器里 ${signals.sessionRowsInSubgroups} 行）`
          : `两子组（子组头=${JSON.stringify(signals.headerLabels)}；正式/普通入口各挂自己子组头；`
            + `会话行 ${signals.sessionRowCount} 行全在子组容器里）`;
        return ctx.pass(
          `布局=${structureEvidence}；项目=${label}；树节点=${JSON.stringify(signals.treeNodeLabels)}；`
            + `点击入口=${draft.entryLabel}；新建入口=${JSON.stringify(entries)}`,
        );
      },
    },
    {
      id: 'WL-11.1',
      name: '从项目入口新建的草稿（真实重挂载）绑定到该项目与该项目的默认角色',
      async run() {
        if (options.dryRun) {
          return ctx.unverified('--dry-run：未执行（跳过新建草稿所需的真实鼠标点击）');
        }
        const { project, roles } = ctx.catalog;
        const draft = await createMekaDraft(ctx.session, project.name, { fresh: true });
        if (!draft.ok) return ctx.fail(draft.reason);
        const chip = await ctx.session.evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`);
        if (!chip) return ctx.fail('草稿里没有角色选择器（未绑定 Meka 项目/角色）');
        const defaultRole = roles.find((role) => isSharedDefaultRole(role, project.id));
        if (!defaultRole) {
          return ctx.fail(`项目 ${project.id} 库里没有共享默认角色 ${project.id}${MEKA_DEFAULT_ROLE_ID_SUFFIX}`);
        }
        if (chip !== defaultRole.displayName) {
          return ctx.fail(`草稿默认角色应为共享默认角色=${defaultRole.displayName}，实际=${chip}`);
        }
        const scope = await ctx.session.evaluate(
          `(() => { const m = document.querySelector('main') || document.body; return (m.innerText || '').replace(/\\n+/g, ' | ').slice(0, 200); })()`,
        );
        if (!scope.toLowerCase().includes(project.name.toLowerCase())) {
          return ctx.fail(`草稿未显示项目 ${project.name}：${scope}`);
        }
        ctx.projectLabel = draft.projectLabel ?? project.name;
        return ctx.pass(
          `项目=${ctx.projectLabel} 默认角色=${chip}（布局=${draft.layout}，新建入口=${draft.entryLabel}）`,
        );
      },
    },
    {
      id: 'WL-11.2',
      name: '角色选择器列出该项目全部角色（随包内置阵容 = 该项目共享默认角色），且切换后草稿角色随之变化',
      async run() {
        if (options.dryRun) {
          return ctx.unverified('--dry-run：未执行（跳过角色选择器的真实鼠标点击与角色切换）');
        }
        const { project, roles } = ctx.catalog;
        const defaultRole = defaultRoleOf(ctx.catalog);
        const problems = [];
        const duplicatedName = roles
          .map((role) => role.displayName)
          .find((name, index, all) => all.indexOf(name) !== index);
        if (duplicatedName) {
          problems.push(`项目 ${project.id} 的角色显示名不唯一（「${duplicatedName}」），无法按显示名做身份判定`);
        }
        await ctx.session.clickAt(await ctx.session.boxOf(BY_LABEL(ROLE_PICKER)));
        await sleep(900);
        const optionNames = await ctx.session.evaluate(
          `[...document.querySelectorAll(${JSON.stringify(ROLE_OPTION_LIST)})].map((o) => ${ROLE_OPTION_NAME_EXPR})`,
        );
        const uiNames = (optionNames ?? []).filter((name) => typeof name === 'string' && name);
        if (!uiNames.length) {
          await ctx.session.pressEscape().catch(() => {});
          return ctx.fail('角色选择器里没有渲染出任何选项（弹层未打开，或该项目角色没加载出来）');
        }
        const dbNames = roles.map((role) => role.displayName);
        const sortKey = (list) => [...list].sort().join('\u0000');
        if (uiNames.length !== dbNames.length || sortKey(uiNames) !== sortKey(dbNames)) {
          problems.push(`选择器选项=${JSON.stringify(uiNames)}，库里角色=${JSON.stringify(dbNames)}`);
        }
        if (uiNames[0] !== defaultRole.displayName) {
          problems.push(
            `角色列表第一位应为共享默认角色「${defaultRole.displayName}」(sort_order=-1 的可见保证)，实际第一位=「${uiNames[0]}」`,
          );
        }
        const builtinRoleIds = roles
          .filter((role) => role.isBuiltin)
          .map((role) => role.id)
          .sort();
        const defaultRoleId = `${project.id}${MEKA_DEFAULT_ROLE_ID_SUFFIX}`;
        if (!builtinRoleIds.includes(defaultRoleId)) {
          problems.push(
            `项目 ${project.id} 没有共享默认角色行 ${defaultRoleId}（内置阵容=${JSON.stringify(builtinRoleIds)}）`,
          );
        }
        const unexpectedBuiltinRoleIds = builtinRoleIds.filter(
          (id) =>
            id !== defaultRoleId &&
            fs.existsSync(path.join(BUNDLED_MEKA_ROLES_DIR, `${id}.json`)),
        );
        if (unexpectedBuiltinRoleIds.length) {
          problems.push(
            `项目 ${project.id} 有「随包清单仍在、但脚本未登记」的内置角色行：`
              + `${JSON.stringify(unexpectedBuiltinRoleIds)}`
              + `（期望 = 共享默认角色 ${defaultRoleId} ∪ 随包清单已删除的遗留行）`,
          );
        }
        if (
          project.id === SAGA2_PROJECT_ID &&
          !roles.some((role) => role.id === DEFAULT_ROLE_ID)
        ) {
          problems.push(
            `随包项目 ${SAGA2_PROJECT_ID} 的角色里没有脚本常量 ${DEFAULT_ROLE_ID}`
              + `（实际=${JSON.stringify(roles.map((role) => role.id))}）：脚本手抄的默认角色 id 结构可能已过期`,
          );
        }
        const retiredVisible = roles.filter((role) => RETIRED_BUILTIN_ROLE_IDS.includes(role.id));
        if (retiredVisible.length) {
          problems.push(
            `项目角色列表里仍有已退役内置角色：${retiredVisible.map((role) => `${role.id}(${role.displayName})`).join('、')}`,
          );
        }
        if (problems.length) {
          await ctx.session.pressEscape().catch(() => {});
          return ctx.fail(problems.join('；'));
        }
        const target = switchTargetRoleOf(ctx.catalog);
        if (!target) {
          await ctx.session.pressEscape().catch(() => {});
          return ctx.unverified(
            `项目 ${project.id} 只有共享默认角色 ${defaultRoleId}（随包已不再提供第二个内置角色）：`
              + '已核对选项清单/排序/退役 id 与内置阵容，未验证「切换后草稿角色随之变化」',
          );
        }
        const clicked = await ctx.session.clickAt(
          await ctx.session.boxOf(roleOptionByName(target.displayName)),
        );
        if (!clicked) return ctx.fail(`未能选中角色「${target.displayName}」(${target.id})`);
        await sleep(900);
        const chip = await ctx.session.evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`);
        if (chip !== target.displayName) {
          return ctx.fail(`切换后角色 chip 应为「${target.displayName}」(${target.id})，实际=${chip}`);
        }
        const wanted = ctx.sessionRole;
        if (wanted.id !== target.id) {
          await ctx.session.clickAt(await ctx.session.boxOf(BY_LABEL(ROLE_PICKER)));
          await sleep(900);
          await ctx.session.clickAt(await ctx.session.boxOf(roleOptionByName(wanted.displayName)));
          await sleep(900);
          const restored = await ctx.session.evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`);
          if (restored !== wanted.displayName) {
            return ctx.fail(`未能把草稿角色切回本次要用的「${wanted.displayName}」(${wanted.id})，实际=${restored}`);
          }
        }
        return ctx.pass(
          `选项=${JSON.stringify(uiNames)}（第一位=${uiNames[0]}，内置阵容=${builtinRoleIds.join(',')}）；`
            + `切到「${target.displayName}」(${target.id}) 生效；会话角色=${wanted.displayName}(${wanted.id})`
            + `${options.role ? `（--role=${options.role}）` : '（默认路径：共享默认角色）'}`,
        );
      },
    },
    {
      id: 'WL-11.3',
      name: '发送后会话行绑定项目/角色，工作目录解析到项目路径，且为普通会话',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过建会话');
        const { project } = ctx.catalog;
        ctx.beforeIds = new Set(ctx.dbIds());
        if (!(await sendMessage(ctx.session, MESSAGE))) return ctx.fail('未能发送消息');
        let row = null;
        for (let i = 0; i < SESSION_TIMEOUT_MS / 1500 && !row; i += 1) {
          await sleep(1500);
          row = ctx.sessionRow((r) => !ctx.beforeIds.has(r.id));
        }
        if (!row) return ctx.fail('超时未见新会话落库');
        ctx.row = row;
        const problems = [];
        if (!row.meka_project_id || !row.meka_role_id) {
          problems.push(
            `未成对绑定（meka_project_id=${row.meka_project_id}, meka_role_id=${row.meka_role_id}）`
              + '：2026-11-20 起 project/role 必须同时非空，半绑定应被写入侧拒绝',
          );
        }
        if (row.meka_project_id !== project.id) problems.push(`meka_project_id=${row.meka_project_id}`);
        const expectedRole = ctx.sessionRole.id;
        if (row.meka_role_id !== expectedRole) problems.push(`meka_role_id=${row.meka_role_id}≠${expectedRole}`);
        if (row.workspace_kind === LEGACY_MEKA_WORKSPACE_KIND) {
          problems.push(
            'workspace_kind=meka（旧第三态）：旧行兼容读取保留，但新会话按 WL-3.6 只能写 '
              + `${JSON.stringify(NEW_SESSION_WORKSPACE_KINDS)} + 成对绑定`,
          );
        } else if (!NEW_SESSION_WORKSPACE_KINDS.includes(row.workspace_kind)) {
          problems.push(
            `workspace_kind=${row.workspace_kind}（不在 ${JSON.stringify(NEW_SESSION_WORKSPACE_KINDS)} 内）`,
          );
        }
        if (row.is_formal !== 0) problems.push(`is_formal=${row.is_formal}`);
        if (!row.working_dir || !path.isAbsolute(row.working_dir) || !fs.existsSync(row.working_dir)) {
          problems.push(`working_dir=${row.working_dir}`);
        }
        if (row.workspace_kind === 'project') {
          if (!row.project_dir || !path.isAbsolute(row.project_dir) || !fs.existsSync(row.project_dir)) {
            problems.push(`project_dir=${row.project_dir}`);
          } else if (normalizePathKey(row.project_dir) !== normalizePathKey(row.working_dir ?? '')) {
            problems.push(`project_dir=${row.project_dir}≠working_dir=${row.working_dir}`);
          }
        }
        if (problems.length) return ctx.fail(`会话绑定异常：${problems.join('；')}`);
        return ctx.pass(
          `session=${row.id} workspace_kind=${row.workspace_kind} project=${row.meka_project_id} role=${row.meka_role_id} is_formal=${row.is_formal} project_dir=${row.project_dir} workdir=${row.working_dir}`,
        );
      },
    },
    {
      id: 'WL-11.4',
      name: 'Agent 真实跑完一轮并产出回复（Meka 会话可正常对话）',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过真实运行');
        if (!ctx.row) return ctx.fail('前置失败：没有新会话');
        const before = ctx.assistantCount(ctx.row.id);
        let reply = null;
        let replyRow = null;
        for (let i = 0; i < REPLY_TIMEOUT_MS / 3000; i += 1) {
          await sleep(3000);
          if (ctx.assistantCount(ctx.row.id) <= before) continue;
          replyRow = ctx.lastAssistantRow(ctx.row.id);
          if (replyRow?.content) {
            reply = replyRow.content;
            break;
          }
        }
        if (!reply) {
          return ctx.fail(
            `超时未见 Agent 回复（会话 ${ctx.row.id}；${ctx.replyDiagnostics(ctx.row.id)}）`,
          );
        }
        ctx.reply = reply;
        return ctx.pass(
          `回复=${JSON.stringify(String(reply).slice(0, 60))}；agent_kind=${replyRow?.agent_kind ?? '(null)'}`
            + '（查询按 role=assistant 判定，不按 agent_kind 过滤）',
        );
      },
    },
    {
      id: 'WL-11.5',
      name: '角色上下文注入运行期：会话能回显 [MEKA_ROLE_CONTEXT] 的 projectId/roleId/displayName',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过真实运行');
        if (!ctx.row) return ctx.fail('前置失败：没有新会话');
        const { project } = ctx.catalog;
        const role = ctx.sessionRole;
        const before = ctx.assistantCount(ctx.row.id);
        await ctx.session.evaluate(`location.hash = '#/cc-agent/${ctx.row.id}'`);
        await sleep(2500);
        if (!(await sendMessage(ctx.session, ROLE_CONTEXT_MESSAGE))) return ctx.fail('未能发送角色上下文探针');
        let reply = null;
        let replyRow = null;
        for (let i = 0; i < REPLY_TIMEOUT_MS / 3000; i += 1) {
          await sleep(3000);
          if (ctx.assistantCount(ctx.row.id) <= before) continue;
          replyRow = ctx.lastAssistantRow(ctx.row.id);
          if (replyRow?.content) {
            reply = replyRow.content;
            break;
          }
        }
        if (!reply) {
          return ctx.fail(
            `超时未见角色上下文回显（会话 ${ctx.row.id}；${ctx.replyDiagnostics(ctx.row.id)}）`,
          );
        }
        const text = String(reply);
        const displayNameActual = /displayName["']?\s*[:：=]\s*["']?([^"',}\n]*)/.exec(text)?.[1]?.trim() ?? null;
        const missing = [];
        const idPattern = (key, value) =>
          new RegExp(`${key}["']?\\s*[:：=]\\s*["']?${value}(?![A-Za-z0-9_-])`);
        if (!idPattern('projectId', project.id).test(text)) missing.push(`projectId=${project.id}`);
        if (!idPattern('roleId', role.id).test(text)) missing.push(`roleId=${role.id}`);
        if (missing.length) {
          return ctx.fail(
            `角色上下文注入缺失：${missing.join('、')}；回显=${JSON.stringify(text.slice(0, 300))}`
              + `；${ctx.replyDiagnostics(ctx.row.id)}`,
          );
        }
        const marker = /\[MEKA_ROLE_CONTEXT\]/.test(text);
        const displayNote = displayNameActual
          ? `displayName=${JSON.stringify(displayNameActual)}`
            + `${displayNameActual === role.displayName ? '（与清单一致）' : `（清单为「${role.displayName}」，模型按输出语言改写了该值——不影响身份判定）`}`
          : '未输出 displayName（探针只要求 projectId/roleId，符合白名单口径）';
        return ctx.pass(
          `回显含 projectId=${project.id} roleId=${role.id}；${displayNote}`
            + `${marker ? '；含字面标记行' : ''}`
            + `；agent_kind=${replyRow?.agent_kind ?? '(null)'}`
            + `；回显=${JSON.stringify(text.slice(0, 160))}`,
        );
      },
    },
    {
      id: 'WL-11.6',
      name: '运行期配置按角色解析：默认角色出厂全量（无 workflow 字段、吸收项目默认 MCP/技能）或角色声明生效',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过真实运行');
        if (!ctx.row) return ctx.fail('前置失败：没有新会话');
        const role = ctx.sessionRole;
        const sharedDefault = isSharedDefaultRole(role, ctx.catalog.project.id);
        const declared = sharedDefault ? null : declaredRoleSkills(role, options.userDataDir);
        const config = runtimeConfigFromLog(ctx.logDir, ctx.row.id);
        if (!config) return ctx.fail(`日志里找不到该会话的 Meka 运行期配置（${ctx.logDir}）`);
        if (config.projectId !== ctx.catalog.project.id) {
          return ctx.fail(`运行期 projectId=${config.projectId}，期望 ${ctx.catalog.project.id}`);
        }
        if (config.roleId !== role.id) return ctx.fail(`运行期 roleId=${config.roleId}，期望 ${role.id}`);
        const problems = [];
        const unknowns = [];

        for (const platformId of PLATFORM_MCP_PROVIDER_IDS) {
          if (!config.mcpProviderIds.includes(platformId)) {
            problems.push(`平台 MCP ${platformId} 未进入运行期（实际 ${config.mcpProviderIds.join(',')}）`);
          }
        }
        if (config.keys.includes('workflow')) {
          problems.push(
            '运行期配置块重新出现了 `workflow` 键（workflow 机制已整体删除，'
              + '`MekaRuntimeConfig` 上不应再有任何 workflow 生产者）',
          );
        }
        const snapshot = skillDirsForSession(options.userDataDir, ctx.row.id);
        if (!snapshot) {
          if (config.platformSkillsCount > 0) {
            problems.push(`平台技能 ${config.platformSkillsCount} 个存在，但该会话没有技能快照`);
          }
        } else {
          if (snapshot.revision !== config.skillRevision) {
            problems.push(`快照 revision=${snapshot.revision}≠运行期 ${config.skillRevision}`);
          }
          const missingPlatformSkills = PLATFORM_SKILL_IDS.filter(
            (skillId) => !snapshot.skills.includes(skillId),
          );
          if (missingPlatformSkills.length) {
            problems.push(
              `随包平台技能不在该会话快照里：${missingPlatformSkills.join('、')}（快照=${snapshot.skills.join(',')}）`,
            );
          }
          ctx.snapshotSkills = snapshot.skills;
        }

        if (sharedDefault) {
          for (const providerId of DEFAULT_ROLE_MCP_PROVIDER_IDS) {
            if (!config.mcpProviderIds.includes(providerId)) {
              problems.push(
                `默认角色清单 pin 的 MCP ${providerId} 未进入运行期（实际 ${config.mcpProviderIds.join(',')}）`,
              );
            }
          }
          const contributions = projectContributionsOf(ctx);
          if (!contributions) {
            unknowns.push(
              '读不到项目配置（项目根 .meka/project.json 与包内 resources/meka/projects/<id>/project.json 都不可解析），'
                + '无法逐项核对默认角色吸收的 roleDefaults MCP / 默认技能 / 全量元数据',
            );
            if (config.skillsCount < config.platformSkillsCount) {
              problems.push(
                `skillsCount=${config.skillsCount} 小于 platformSkillsCount=${config.platformSkillsCount}`,
              );
            }
          } else {
            for (const providerId of contributions.mcpProviderIds) {
              if (!config.mcpProviderIds.includes(providerId)) {
                problems.push(
                  `项目 roleDefaults 的 MCP ${providerId} 未进入默认角色运行期（实际 ${config.mcpProviderIds.join(',')}）`,
                );
              }
            }
            const expectedExtraSkills =
              contributions.skillIds.length + contributions.enabledSkillMetadata;
            if (expectedExtraSkills > 0) {
              if (!(config.skillsCount > config.platformSkillsCount)) {
                problems.push(
                  `默认角色应吸收项目默认技能 ${contributions.skillIds.length} 个 + 项目 skill 元数据 `
                    + `${contributions.enabledSkillMetadata} 条：skillsCount=${config.skillsCount} `
                    + `未大于 platformSkillsCount=${config.platformSkillsCount}`,
                );
              }
            } else {
              unknowns.push(
                `项目配置（${contributions.file}）没有 roleDefaults 默认技能、也没有 enabled 的 skill 元数据，`
                  + '无法断言 skillsCount 增长（只核对了不小于平台基线）',
              );
              if (config.skillsCount < config.platformSkillsCount) {
                problems.push(
                  `skillsCount=${config.skillsCount} 小于 platformSkillsCount=${config.platformSkillsCount}`,
                );
              }
            }
            if (snapshot) {
              const missingSkills = contributions.skillIds.filter(
                (skillId) => !snapshot.skills.includes(skillId),
              );
              if (missingSkills.length) {
                problems.push(
                  `项目默认技能不在该会话快照里：${missingSkills.join('、')}（快照=${snapshot.skills.join(',')}）`,
                );
              }
              if (
                contributions.enabledSkillMetadata > 0 &&
                snapshot.skills.length <= config.platformSkillsCount
              ) {
                problems.push(
                  `快照技能数=${snapshot.skills.length} 未超过平台基线 ${config.platformSkillsCount}`
                    + `（项目有 ${contributions.enabledSkillMetadata} 条 enabled 的 skill 元数据，应已注入）`,
                );
              }
            }
          }
        } else if (declared) {
          for (const providerId of declared.mcp) {
            if (!config.mcpProviderIds.includes(providerId)) {
              problems.push(
                `角色声明的 MCP ${providerId} 未进入运行期（实际 ${config.mcpProviderIds.join(',')}）`,
              );
            }
          }
          if (snapshot) {
            for (const skillId of declared.skills) {
              if (!snapshot.skills.includes(skillId)) {
                problems.push(`角色声明的技能 ${skillId} 不在快照（${snapshot.skills.join(',')}）`);
              }
            }
          }
        } else {
          unknowns.push(
            `读不到角色 ${role.id} 的声明（${
              role.isBuiltin
                ? '内置行：随包清单目录已删除，声明只可能在项目文件 builtinRoles 快照里（脚本不读该源）'
                : `用户自有行：用户目录下没有 meka-roles/${role.id}.json`
            }）：未核对角色声明的技能/MCP（平台不变量与快照 revision 照常核对）`,
          );
        }
        const branch = sharedDefault
          ? '分支=默认角色（出厂全量契约）'
          : declared
            ? `分支=角色声明（${declared.file}）`
            : '分支=声明源不可读（登记 UNVERIFIED）';
        const evidence =
          `${branch} roleId=${config.roleId} `
          + `workflow键=${config.keys.includes('workflow') ? '存在（违规）' : '不存在'} `
          + `mcp=${config.mcpProviderIds.join(',')} skillsCount=${config.skillsCount} `
          + `platformSkillsCount=${config.platformSkillsCount} 快照技能数=${(ctx.snapshotSkills ?? []).length}`;
        if (problems.length) return ctx.fail(`${problems.join('；')}（${evidence}）`);
        if (unknowns.length) return ctx.unverified(`${unknowns.join('；')}（${evidence}）`);
        return ctx.pass(evidence);
      },
    },
    {
      id: 'WL-11.7',
      name: '新会话归属 Meka 分区下该项目子树，而非普通「对话」分组',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过建会话');
        if (!ctx.row) return ctx.fail('前置失败：没有新会话');
        const { project } = ctx.catalog;
        const title = ctx.sessionRow((r) => r.id === ctx.row.id)?.title ?? ctx.row.title;
        await ensureMekaTreeVisible(ctx.session, project.name);
        const readVerdict = `(() => {
          const nodes = [...document.querySelectorAll('aside *')].filter((el) =>
            (el.textContent || '').includes(${JSON.stringify(title)}));
          if (!nodes.length) return null;
          const row = nodes.reduce((a, b) => ((a.textContent || '').length <= (b.textContent || '').length ? a : b));
          const projectRow = ${projectRow(project.name)};
          if (!projectRow) return { error: 'no-project-row' };
          const inProject = projectRow.parentElement.contains(row);
          const mainHeader = [...document.querySelectorAll('aside [role=button]')]
            .find((e) => (e.textContent || '').trim() === '对话');
          const inMainDialogueGroup = mainHeader ? mainHeader.parentElement.contains(row) : null;
          return { inProject, inMainDialogueGroup, hasMainHeader: !!mainHeader };
        })()`;
        let verdict = null;
        const verdictDeadline = Date.now() + SIDEBAR_READY_TIMEOUT_MS;
        while (Date.now() < verdictDeadline) {
          verdict = await ctx.session.evaluate(readVerdict).catch(() => null);
          if (verdict && !verdict.error) break;
          await sleep(750);
        }
        if (!verdict) {
          return ctx.fail(
            `等待 ${SIDEBAR_READY_TIMEOUT_MS / 1000}s 后侧栏仍未出现会话「${title}」`
              + `；侧栏=${JSON.stringify(await sidebarDiagnostics(ctx.session))}`,
          );
        }
        if (verdict.error) {
          return ctx.fail(
            `侧栏归属判定失败：${verdict.error}（等待 ${SIDEBAR_READY_TIMEOUT_MS / 1000}s；`
              + `侧栏=${JSON.stringify(await sidebarDiagnostics(ctx.session))}）`,
          );
        }
        if (!verdict.inProject) return ctx.fail(`会话「${title}」不在项目「${project.name}」容器内`);
        if (verdict.inMainDialogueGroup) {
          return ctx.fail(`会话「${title}」同时出现在普通「对话」分组内`);
        }
        const label = ctx.projectLabel ?? project.name;
        return ctx.pass(
          `会话「${title}」在项目「${label}」容器内；普通对话分组排除=${verdict.hasMainHeader ? '已核对' : '该侧栏无独立「对话」分组头，未核对'}`,
        );
      },
    },
    {
      id: 'WL-11.8',
      name: '同一项目内再次点击新建入口时保留当前草稿已选角色（已登记行为，非缺陷）',
      async run() {
        if (options.dryRun) {
          return ctx.unverified('--dry-run：未执行（跳过角色切换与重进项目入口的真实鼠标点击）');
        }
        const { project, roles } = ctx.catalog;
        if (roles.length < 2) {
          return ctx.unverified(
            `项目 ${project.id} 只有共享默认角色（随包已不再提供第二个内置角色），无法验证「重进保留已选角色」`,
          );
        }
        const draft = await createMekaDraft(ctx.session, project.name, { fresh: true });
        if (!draft.ok) return ctx.fail(draft.reason);
        const target = switchTargetRoleOf(ctx.catalog);
        if (!target) return ctx.unverified('该项目没有第二个可用于切换的角色，无法验证');
        await ctx.session.clickAt(await ctx.session.boxOf(BY_LABEL(ROLE_PICKER)));
        await sleep(900);
        await ctx.session.clickAt(await ctx.session.boxOf(roleOptionByName(target.displayName)));
        await sleep(900);
        const afterSwitch = await ctx.session.evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`);
        if (afterSwitch !== target.displayName) return ctx.fail(`切换角色失败：${afterSwitch}`);
        const again = await createMekaDraft(ctx.session, project.name);
        if (!again.ok) return ctx.fail(again.reason);
        if (again.entryLabel !== draft.entryLabel) {
          return ctx.fail(`重进用的是另一个入口：${draft.entryLabel} → ${again.entryLabel}`);
        }
        const afterReenter = await ctx.session.evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`);
        if (afterReenter !== target.displayName) {
          return ctx.fail(`同一项目重进后应保留草稿已选角色「${target.displayName}」(${target.id})，实际=${afterReenter}`);
        }
        return ctx.pass(
          `fresh 默认=「${defaultRoleOf(ctx.catalog).displayName}」；`
            + `切到「${target.displayName}」(${target.id}) 后用同一入口「${again.entryLabel}」`
            + `（布局=${again.layout}）重进仍为「${afterReenter}」（跨项目重进无第二个项目可验）`,
        );
      },
    },
    {
      id: 'WL-11.17',
      name: '项目参考清单段注入端到端可达：清单绝对路径真实存在，正文（Markdown 标题行）不内联',
      async run() {
        if (options.dryRun) return ctx.unverified('--dry-run：跳过真实运行');
        if (!ctx.row) return ctx.fail('前置失败：没有新会话');
        const before = ctx.assistantCount(ctx.row.id);
        await ctx.session.evaluate(`location.hash = '#/cc-agent/${ctx.row.id}'`);
        await sleep(2500);
        if (!(await sendMessage(ctx.session, PROJECT_REFERENCES_MESSAGE))) {
          return ctx.fail('未能发送项目参考清单回显探针');
        }
        let reply = null;
        let replyRow = null;
        for (let i = 0; i < REPLY_TIMEOUT_MS / 3000; i += 1) {
          await sleep(3000);
          if (ctx.assistantCount(ctx.row.id) <= before) continue;
          replyRow = ctx.lastAssistantRow(ctx.row.id);
          if (replyRow?.content) {
            reply = replyRow.content;
            break;
          }
        }
        if (!reply) {
          return ctx.fail(
            `超时未见项目参考清单回显（会话 ${ctx.row.id}；${ctx.replyDiagnostics(ctx.row.id)}）`,
          );
        }
        const text = String(reply);
        const contributions = projectContributionsOf(ctx);
        const expectedReferences = contributions ? contributions.existingReferencePaths.length : 0;
        const rawLines = text.split(/\r?\n/).map((line) => line.trim());
        const fenceLines = rawLines.filter((line) => /^```/.test(line)).length;
        const lines = rawLines.filter((line) => line && !/^```/.test(line));
        const stripDecorations = (value) => value
          .replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
          .replace(/^[`"'“”‘’]+|[`"'“”‘’]+$/g, '')
          .trim();
        const echoedPaths = [];
        const seenPaths = new Set();
        const headingLines = [];
        const otherLines = [];
        for (const line of lines) {
          const decorated = stripDecorations(line);
          const parts = decorated.includes('|')
            ? decorated.split('|').map((part) => stripDecorations(part))
            : [decorated];
          const linePaths = parts.filter((part) => part && path.isAbsolute(part) && fs.existsSync(part));
          if (linePaths.length) {
            for (const candidate of linePaths) {
              if (seenPaths.has(candidate)) continue;
              seenPaths.add(candidate);
              echoedPaths.push(candidate);
            }
            continue;
          }
          if (line.startsWith('#')) headingLines.push(line);
          else otherLines.push(line);
        }
        const problems = [];
        if (!echoedPaths.length) {
          if (contributions && expectedReferences > 0) {
            return ctx.fail(
              `项目（${contributions.file}）有 ${expectedReferences} 个真实存在的 enabled `
                + 'agents-md/rule 文件，但回显里没有任何清单绝对路径：段未注入，或模型拒绝输出探针；'
                + `回显=${JSON.stringify(text.slice(0, 400))}；${ctx.replyDiagnostics(ctx.row.id)}`,
            );
          }
          return ctx.unverified(
            '回显里没有任何参考清单路径，且无法读项目配置（或该项目没有真实存在的 enabled agents-md/rule 文件）：'
              + '无法区分「契约上不渲染」与「段缺失/模型拒答」'
              + `${contributions ? `（配置=${contributions.file}，声明 ${contributions.enabledReferenceMetadata} 条、盘上存在 ${expectedReferences} 条）` : ''}`
              + `；回显=${JSON.stringify(text.slice(0, 400))}`,
          );
        }
        if (expectedReferences > 0 && echoedPaths.length < expectedReferences) {
          problems.push(
            `清单路径少于项目里真实存在的规范文件数：回显=${echoedPaths.length} < 期望=${expectedReferences}`
              + `（漏投的条目会让对应文件按契约不可发现）`,
          );
        }
        if (headingLines.length) {
          problems.push(
            `回显里出现以 # 开头的 Markdown 标题行（正文疑似被内联，或模型违反探针要求输出了上下文正文）：`
              + JSON.stringify(headingLines.slice(0, 3)),
          );
        }
        const signatureHits = [];
        const checkedSignatures = [];
        for (const echoedPath of echoedPaths.slice(0, 3)) {
          const head = readFileHead(echoedPath, 8192);
          if (!head) continue;
          const bodyLines = head
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !/^```/.test(line));
          const signature =
            bodyLines.find((line) => line.startsWith('#') && line.length >= 8) ??
            bodyLines.find((line) => line.length >= 8) ??
            null;
          if (!signature) continue;
          checkedSignatures.push(signature);
          if (text.includes(signature)) signatureHits.push(signature);
        }
        if (signatureHits.length) {
          problems.push(
            `参考文件正文标志串出现在回显里（正文被内联，或模型自行读取了参考文件）：`
              + JSON.stringify(signatureHits),
          );
        }
        if (problems.length) {
          return ctx.fail(
            `${problems.join('；')}；回显路径=${echoedPaths.length} 条，期望≥${expectedReferences}；`
              + `${ctx.replyDiagnostics(ctx.row.id)}`,
          );
        }
        const expectationNote = contributions
          ? `期望≥${expectedReferences}`
          : '项目配置不可读（声明数未知），未核对路径数与工程文件是否一一对应';
        const extraNote = otherLines.length
          ? `；另有模型解释/表头 ${otherLines.length} 行（已忽略，探针要求只输出路径）`
          : '';
        return ctx.pass(
          `段可达：模型回显清单绝对路径 ${echoedPaths.length} 条（${expectationNote}；路径均真实存在）${extraNote}；`
            + `无 # 标题行${fenceLines ? `（忽略代码围栏 ${fenceLines} 行）` : ''}；`
            + `正文标志串核对 ${checkedSignatures.length} 条，命中 0 条；`
            + `agent_kind=${replyRow?.agent_kind ?? '(null)'}`,
        );
      },
    },
    {
      id: 'WL-11.17/退役重绑',
      name: '升级库不残留已退役的内置角色行（通用开发 / system-* 等已折叠或映射走）',
      async run() {
        const { project, roles } = ctx.catalog;
        const placeholders = RETIRED_BUILTIN_ROLE_IDS.map(() => '?').join(', ');
        const rows = ctx.dbAll(
          `SELECT id, project_id, is_builtin, display_name FROM meka_roles WHERE id IN (${placeholders})`,
          ...RETIRED_BUILTIN_ROLE_IDS,
        );
        const builtinRows = rows.filter((row) => row.is_builtin === 1);
        const customRows = rows.filter((row) => row.is_builtin !== 1);
        const problems = [];
        if (builtinRows.length) {
          problems.push(
            `meka_roles 里仍有已退役的**内置**角色行（退役播种应删除它们）：`
              + builtinRows.map((row) => `${row.id}(project=${row.project_id})`).join('、'),
          );
        }
        const retiredVisible = roles.filter((role) => RETIRED_BUILTIN_ROLE_IDS.includes(role.id));
        if (retiredVisible.length) {
          problems.push(
            `项目 ${project.id} 的角色列表里仍能选到退役角色：`
              + retiredVisible.map((role) => `${role.id}(${role.displayName})`).join('、'),
          );
        }
        if (problems.length) return ctx.fail(problems.join('；'));
        const customNote = customRows.length
          ? `；另有 ${customRows.length} 条同 id 的非内置行（用户数据，按裁决保留）：`
            + customRows.map((row) => `${row.id}@${row.project_id}`).join('、')
          : '';
        return ctx.pass(
          `meka_roles 无退役内置行（核对 ${RETIRED_BUILTIN_ROLE_IDS.join('/')}）；`
            + `项目 ${project.id} 可见角色=${roles.map((role) => role.id).join(',')}${customNote}`
            + '（升级库场景才有判别力）',
        );
      },
    },
  ];
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      'usage: pnpm desktop:session-smoke -- [--port N] [--user-data-dir DIR] [--db DB_PATH] [--print-db] [--project-id ID] [--role ROLE_ID_OR_DISPLAY_NAME] [--dry-run] [--filter WL-11] [--json]',
    );
    console.log(
      '  --db 显式指定 owner 本地库（cindy-meka-<ownerId>.db）；不传则按 '
        + 'main 日志 localDb.ensureReady.open > 最新写入 mtime > 字典序兜底 自动解析，并打印来源与全部候选。',
    );
    console.log(
      '  --print-db 只打印库定位结果（来源 + 活动实例 + 全部候选），不连 CDP、不建会话；诊断多 owner 库沙箱用。',
    );
    console.log(
      `  --role 不传 = 用该项目的共享默认角色（<projectId>-default-role；随包项目 `
        + `${SAGA2_PROJECT_ID} 的就是 ${DEFAULT_ROLE_ID}，出厂全量契约）。`
        + '传别的角色请用库里真实存在的 id 或显示名（例如某个项目自有角色）；'
        + '随包已不附带任何角色清单文件，非默认角色的声明只从用户目录 meka-roles/<id>.json 读，'
        + '读不到（含 --role 战斗开发 这类已删清单的孤儿内置行）会登记 UNVERIFIED。',
    );
    return 0;
  }

  if (options.printDb) {
    const database = resolveDbPath(options);
    console.log(JSON.stringify({
      ok: database.ok,
      dbPath: database.dbPath,
      source: database.source,
      sourceDetail: database.sourceDetail,
      instances: database.instances,
      userDataDirs: database.userDataDirs,
      candidates: database.candidates.map((candidate) => ({
        file: candidate.file,
        path: candidate.path,
        chosen: candidate.chosen === true,
        size: candidate.size,
        dbModifiedAt: Number.isFinite(candidate.dbModifiedMs) && candidate.dbModifiedMs > 0
          ? new Date(candidate.dbModifiedMs).toISOString()
          : null,
        walModifiedAt: Number.isFinite(candidate.walModifiedMs) && candidate.walModifiedMs > 0
          ? new Date(candidate.walModifiedMs).toISOString()
          : null,
      })),
      notes: database.notes,
    }, null, 2));
    if (!database.ok) console.error(formatDatabaseDiagnostics(database));
    return database.ok ? 0 : 2;
  }

  const port = resolvePort(options);
  const database = resolveDbPath(options);
  for (const line of formatDatabaseDiagnostics(database).split('\n')) {
    console.error(`desktop:session-smoke: ${line}`);
  }
  if (!database.ok || !database.dbPath) {
    console.error(
      'desktop:session-smoke: 找不到实例本地库（先用 --print-db 诊断；也可用 --user-data-dir 指定 '
        + 'userData，或用 --db 显式指定 owner 库）',
    );
    return 2;
  }
  const dbPath = database.dbPath;

  let catalog;
  try {
    catalog = readMekaCatalog(dbPath, options);
  } catch (error) {
    console.error(`desktop:session-smoke: 读取 Meka 项目/角色失败：${error.message}`);
    return 2;
  }

  const requestedRole = roleFromOption(catalog, options.role);
  if (options.role && !requestedRole) {
    console.error(
      `desktop:session-smoke: --role「${options.role}」不是项目 ${catalog.project.id} 的角色`
        + `（可选：${catalog.roles.map((role) => `${role.id}/${role.displayName}`).join('、')}）`,
    );
    return 2;
  }
  const sessionRole = requestedRole ?? defaultRoleOf(catalog);
  if (!sessionRole) {
    console.error(`desktop:session-smoke: 项目 ${catalog.project.id} 没有任何角色`);
    return 2;
  }

  let targets;
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch (error) {
    console.error(`desktop:session-smoke: 连不上 CDP 端口 ${port}（先跑 pnpm restart:desktop:remote）：${error.message}`);
    return 2;
  }
  const auxiliaryWindowPattern = /\?(sidebarWindow|resourceUsageWindow|remoteDesktopViewer|view=)/;
  const pageTargets = targets.filter(
    (t) => t.type === 'page' && !auxiliaryWindowPattern.test(t.url ?? ''),
  );
  const target = pageTargets.find((t) => !(t.url ?? '').includes('?')) ?? pageTargets[0];
  if (!target?.webSocketDebuggerUrl) {
    console.error(`desktop:session-smoke: 端口 ${port} 上没有找到主窗口页面目标`);
    return 2;
  }

  const session = await CdpSession.connect(target.webSocketDebuggerUrl);
  const logDir = resolveLogDir();
  const results = [];
  const dbRead = (sql, ...args) => {
    const db = openDb(dbPath);
    try {
      return db.prepare(sql).all(...args);
    } finally {
      db.close();
    }
  };
  const dbGet = (sql, ...args) => {
    const db = openDb(dbPath);
    try {
      return db.prepare(sql).get(...args);
    } finally {
      db.close();
    }
  };

  const ctx = {
    session,
    options,
    catalog,
    dbPath,
    logDir,
    sessionRole,
    pass: (evidence) => ({ status: 'pass', evidence }),
    fail: (evidence) => ({ status: 'fail', evidence }),
    unverified: (evidence) => ({ status: 'unverified', evidence }),
    dbAll: (sql, ...args) => dbRead(sql, ...args),
    dbIds: () => dbRead('SELECT id FROM sessions').map((r) => r.id),
    sessionRow: (predicate) =>
      dbRead(
        'SELECT id, title, workspace_kind, meka_project_id, meka_role_id, is_formal, project_dir, working_dir, status FROM sessions',
      ).find(predicate) ?? null,
    assistantCount: (sessionId) => dbGet(COUNT_ASSISTANT_REPLIES_SQL, sessionId).n,
    lastAssistantRow: (sessionId) => dbGet(LAST_ASSISTANT_REPLY_ROW_SQL, sessionId) ?? null,
    excludedAssistantRows: (sessionId) => dbGet(COUNT_EXCLUDED_ASSISTANT_ROWS_SQL, sessionId).n,
    replyDiagnostics: (sessionId) => {
      const rows = dbRead(MESSAGE_KIND_SUMMARY_SQL, sessionId);
      const summary = rows.length ? rows.map((row) => `${row.role}/${row.agent_kind}×${row.n}`).join(',') : '(无消息)';
      const excluded = dbGet(COUNT_EXCLUDED_ASSISTANT_ROWS_SQL, sessionId).n;
      return `消息分布=${summary}；被排除的 assistant 占位行=${excluded}（envelope/无 agent_kind）`;
    },
  };

  const checks = buildChecks(ctx);
  let resumeDialog = null;
  try {
    await session.waitFor(`!!document.querySelector('#root, #app') || document.body.children.length > 0`, {
      timeoutMs: READY_TIMEOUT_MS,
      label: 'renderer ready',
    });
    resumeDialog = mergeResumeDialogEvidence(
      resumeDialog,
      await dismissStartupResumeDialog(session, {
        appearWaitMs: STARTUP_DIALOG_APPEAR_WAIT_MS,
        closeTimeoutMs: STARTUP_DIALOG_APPEAR_WAIT_MS,
      }),
    );
    console.error(`desktop:session-smoke: ${describeResumeDialogResult(resumeDialog)}`);
    if (resumeDialog.detected && !resumeDialog.dismissed) {
      console.error(
        'desktop:session-smoke: 恢复弹窗未能关闭（遮罩会吞掉真实鼠标事件）；先人工点「暂不继续」再重跑。',
      );
      return 2;
    }
    const freshness = await assertInstanceMatchesHead(session);
    if (!freshness.ok) {
      console.error(`desktop:session-smoke: ${freshness.reason}（先跑 pnpm restart:desktop:remote）`);
      return 2;
    }
    console.error(
      freshness.line
        ? `desktop:session-smoke: 实例版本行「${freshness.line}」与 HEAD=${freshness.head} 一致`
        : `desktop:session-smoke: ${freshness.reason}`,
    );
    for (const check of checks) {
      if (options.filter && !check.id.includes(options.filter) && !check.name.includes(options.filter)) {
        continue;
      }
      const dialogBeforeCheck = await dismissStartupResumeDialog(session, {
        appearWaitMs: CHECK_DIALOG_APPEAR_WAIT_MS,
        closeTimeoutMs: CHECK_DIALOG_CLOSE_TIMEOUT_MS,
      }).catch(() => null);
      if (dialogBeforeCheck?.detected) {
        resumeDialog = mergeResumeDialogEvidence(resumeDialog, dialogBeforeCheck);
        console.error(
          `desktop:session-smoke: [${check.id}] 检查前复检：${describeResumeDialogResult(dialogBeforeCheck)}`,
        );
        if (!dialogBeforeCheck.dismissed) {
          console.error('desktop:session-smoke: 恢复弹窗在检查期间出现且未能关闭，中止（避免把它当成检查 FAIL）。');
          return 2;
        }
      }
      let outcome;
      try {
        outcome = await check.run();
      } catch (error) {
        outcome = {
          status: 'fail',
          evidence: `执行异常：${error instanceof Error ? error.message : String(error)}`,
        };
      }
      results.push({ id: check.id, name: check.name, ...outcome });
    }
    await session.pressEscape().catch(() => {});
    await session.evaluate(`location.hash = '#/cc-agent/new'`).catch(() => {});
  } finally {
    session.close();
  }

  const failed = results.filter((r) => r.status === 'fail');
  const unverified = results.filter((r) => r.status === 'unverified');
  const summary = {
    port,
    target: target.url,
    dbPath,
    dbPathSource: database.source,
    dbPathSourceDetail: database.sourceDetail,
    dbCandidates: database.candidates.map((candidate) => ({
      file: candidate.file,
      chosen: candidate.chosen === true,
    })),
    activeInstances: database.instances.map((instance) => ({
      pid: instance.pid,
      commit: instance.commit,
    })),
    resumeDialog,
    project: catalog.project.id,
    roles: catalog.roles.map((r) => r.id),
    sessionRole: sessionRole.id,
    dryRun: options.dryRun,
    checked: results.length,
    pass: results.filter((r) => r.status === 'pass').length,
    fail: failed.length,
    unverified: unverified.length,
    results,
  };

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const r of results) {
      const mark = r.status === 'pass' ? 'PASS' : r.status === 'fail' ? 'FAIL' : 'UNVERIFIED';
      console.log(`[${mark}] ${r.id} ${r.name}`);
      console.log(`         ${r.evidence}`);
    }
    console.log(
      `\nSESSION_SMOKE ${failed.length ? 'FAILED' : 'PASSED'} — checks=${summary.checked} pass=${summary.pass} fail=${summary.fail} unverified=${summary.unverified}`,
    );
    console.log(
      `port=${port} project=${summary.project} roles=${summary.roles.join(',')} sessionRole=${summary.sessionRole}${options.dryRun ? ' (dry-run)' : ''}`,
    );
    console.log(`db=${dbPath}（来源=${database.source ?? '?'}：${database.sourceDetail ?? ''}）`);
  }
  return failed.length ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`desktop:session-smoke: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  });
