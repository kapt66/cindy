#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'apps', 'desktop', 'package.json'));

const DEFAULT_CDP_PORT = 9222;
const DEFAULT_PROJECT_ID = 'saga2';
const DEFAULT_PROMPT = '提交客户端仓库 P4 修改';
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_MS = 2000;
const READY_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 10_000;
const SESSION_TIMEOUT_MS = 60_000;
const CARD_WAIT_MS = 20_000;
const ANSWER_SETTLE_MS = 20_000;
const CONFIRM_SETTLE_MS = 15_000;

const ASK_RESTORE_ARIA = '展开问题卡片';
const ASK_CUSTOM_ROW_TEXT = '输入其他回答';
const ASK_SUBMIT_LABELS = ['提交', '下一题', '发送并继续', '发送补充'];
const GHOST_CONFIRM_TITLE_PREFIX = '插件「';

function requireSubstring(flag, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    throw new Error(`${flag} 需要一个非空子串（空值等于匹配任意确认框，会静默改变确认策略）`);
  }
  return text;
}

function parseArgs(argv) {
  const options = {
    cdpPort: null,
    userDataDir: null,
    projectId: DEFAULT_PROJECT_ID,
    prompt: DEFAULT_PROMPT,
    answers: [],
    confirm: false,
    confirmMatch: [],
    denyMatch: [],
    selfTest: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    out: null,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个值`);
      i += 1;
      return value;
    };
    if (arg === '--cdp-port') options.cdpPort = Number(next());
    else if (arg === '--user-data-dir') options.userDataDir = next();
    else if (arg === '--project-id') options.projectId = next();
    else if (arg === '--prompt') options.prompt = next();
    else if (arg === '--answer') options.answers.push(next());
    else if (arg === '--confirm') options.confirm = true;
    else if (arg === '--confirm-match') options.confirmMatch.push(requireSubstring(arg, next()));
    else if (arg === '--deny-match') options.denyMatch.push(requireSubstring(arg, next()));
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--timeout-ms') options.timeoutMs = Number(next());
    else if (arg === '--out') options.out = next();
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--') continue;
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(options.cdpPort ?? DEFAULT_CDP_PORT) || (options.cdpPort ?? 1) <= 0) {
    throw new Error('--cdp-port 必须是正整数');
  }
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 60_000) {
    throw new Error('--timeout-ms 必须是 >= 60000 的整数');
  }
  return options;
}

async function runSelfTest() {
  const failures = [];
  let passed = 0;
  const record = (label, ok, detail) => {
    if (ok) {
      passed += 1;
      console.log(`  PASS ${label}`);
      return;
    }
    failures.push(`${label}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
  };
  const eq = (label, actual, expected) =>
    record(
      label,
      JSON.stringify(actual) === JSON.stringify(expected),
      `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
    );
  const throwsWith = (label, fn, expectedFragment) => {
    try {
      fn();
      record(label, false, '没有抛错');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record(label, message.includes(expectedFragment), `错误信息=${message}`);
    }
  };
  const optionsFor = (overrides = {}) => ({ confirm: false, confirmMatch: [], denyMatch: [], ...overrides });
  const decide = (dialog, overrides) => decideConfirmDialog(dialog, optionsFor(overrides));

  console.log('SELF-TEST — 参数解析');
  const defaults = parseArgs([]);
  eq('默认：confirm=false / 无 match / 无 deny', [defaults.confirm, defaults.confirmMatch, defaults.denyMatch], [false, [], []]);
  eq('默认：selfTest=false', defaults.selfTest, false);
  eq(
    '--confirm-match 单条写入 confirmMatch',
    parseArgs(['--confirm-match', '移动到目标 changelist']).confirmMatch,
    ['移动到目标 changelist'],
  );
  eq(
    '--confirm-match 可重复且保持传参顺序',
    parseArgs(['--confirm-match', '移动到目标 changelist', '--confirm-match', '确认提交']).confirmMatch,
    ['移动到目标 changelist', '确认提交'],
  );
  const mixed = parseArgs(['--deny-match', '创建 review', '--confirm', '--confirm-match', '移动']);
  eq('--deny-match / --confirm / --confirm-match 可组合', [mixed.denyMatch, mixed.confirm, mixed.confirmMatch], [['创建 review'], true, ['移动']]);
  eq('--self-test 置位', parseArgs(['--self-test']).selfTest, true);
  throwsWith('--confirm-match 空值 = 参数错误', () => parseArgs(['--confirm-match', '']), '非空子串');
  throwsWith('--deny-match 纯空白 = 参数错误', () => parseArgs(['--deny-match', '   ']), '非空子串');
  throwsWith('--confirm-match 缺值 = 参数错误', () => parseArgs(['--confirm-match']), '需要一个值');

  console.log('SELF-TEST — 确认框决策优先级');
  const p4Dialog = {
    title: '插件「meka-submit」需要确认',
    text: '即将把文件移动到目标 changelist：CL-1234 | 取消 | 确认',
  };
  const reviewDialog = {
    title: '插件「meka-submit」需要确认',
    text: '即将创建 review 并提交到真实服务器（P4）| 取消 | 确认',
  };
  eq('无任何规则 → blocked / none', (() => { const r = decide(p4Dialog); return [r.decision, r.matchedBy]; })(), ['blocked', 'none']);
  record(
    '未命中规则时 reason 提示可用 --confirm-match 放行',
    decide(p4Dialog).reason.includes('--confirm-match'),
    `reason=${decide(p4Dialog).reason}`,
  );
  eq('--confirm → confirm / --confirm', (() => { const r = decide(p4Dialog, { confirm: true }); return [r.decision, r.matchedBy]; })(), ['confirm', '--confirm']);
  eq(
    '--confirm-match 命中正文 → confirm / 记下命中的子串',
    (() => { const r = decide(p4Dialog, { confirmMatch: ['移动到目标 changelist'] }); return [r.decision, r.matchedBy]; })(),
    ['confirm', '--confirm-match:移动到目标 changelist'],
  );
  eq(
    '只在标题里命中也算命中（正文/标题都参与匹配）',
    (() => { const r = decide({ title: '插件「meka-submit」移动到目标 changelist', text: '正文无关' }, { confirmMatch: ['移动到目标 changelist'] }); return [r.decision, r.matchedBy]; })(),
    ['confirm', '--confirm-match:移动到目标 changelist'],
  );
  const bothHit = decide(
    { title: '插件「meka-submit」需要确认', text: '移动到目标 changelist 后创建 review' },
    { confirm: true, confirmMatch: ['移动到目标 changelist'], denyMatch: ['创建 review'] },
  );
  eq('deny 与 confirm-match 同时命中 → deny 生效（cancel）', [bothHit.decision, bothHit.matchedBy], ['cancel', '--deny-match:创建 review']);
  record('deny 与 confirm-match 同时命中时 reason 注明拒绝优先', bothHit.reason.includes('拒绝优先'), `reason=${bothHit.reason}`);
  eq(
    'deny 压过 --confirm',
    (() => { const r = decide(reviewDialog, { confirm: true, denyMatch: ['创建 review'] }); return [r.decision, r.matchedBy]; })(),
    ['cancel', '--deny-match:创建 review'],
  );
  eq(
    '传了 --confirm-match 后 --confirm 不再无条件放行（未命中 → blocked）',
    (() => { const r = decide(reviewDialog, { confirm: true, confirmMatch: ['移动到目标 changelist'] }); return [r.decision, r.matchedBy]; })(),
    ['blocked', 'none'],
  );
  eq(
    '只有 deny 规则时 --confirm 仍兜底放行未命中 deny 的弹窗',
    (() => { const r = decide(p4Dialog, { confirm: true, denyMatch: ['创建 review'] }); return [r.decision, r.matchedBy]; })(),
    ['confirm', '--confirm'],
  );
  eq(
    '多条 --confirm-match：只记命中的那一条',
    (() => { const r = decide(reviewDialog, { confirmMatch: ['移动到目标 changelist', '创建 review'] }); return r.matchedBy; })(),
    '--confirm-match:创建 review',
  );
  eq(
    '多条 --confirm-match 同时命中：按传参顺序取第一条',
    (() => { const r = decide(p4Dialog, { confirmMatch: ['移动到目标 changelist', 'CL-1234'] }); return r.matchedBy; })(),
    '--confirm-match:移动到目标 changelist',
  );
  record(
    '决策只会是三种取值之一',
    [p4Dialog, reviewDialog].every((dialog) =>
      ['confirm', 'cancel', 'blocked'].includes(decide(dialog).decision) &&
      ['confirm', 'cancel', 'blocked'].includes(decide(dialog, { confirm: true }).decision),
    ),
  );

  console.log('SELF-TEST — 两个真实场景（P4 只走前置 / test-repo 真实 MR）');
  const p4Policy = { confirmMatch: ['移动到目标 changelist'] };
  eq(
    'P4 + --confirm-match "移动到目标 changelist"：移动确认放行',
    (() => { const r = decide(p4Dialog, p4Policy); return [r.decision, r.matchedBy]; })(),
    ['confirm', '--confirm-match:移动到目标 changelist'],
  );
  eq(
    'P4 + --confirm-match "移动到目标 changelist"：创建 review 的确认被拒（停在提交前）',
    (() => { const r = decide(reviewDialog, p4Policy); return [r.decision, r.matchedBy]; })(),
    ['blocked', 'none'],
  );
  eq(
    'test-repo + --confirm：两个确认框都放行',
    [decide(p4Dialog, { confirm: true }).decision, decide(reviewDialog, { confirm: true }).decision],
    ['confirm', 'confirm'],
  );
  eq(
    'test-repo + --confirm-match "确认提交"：只放行真实提交那个',
    (() => {
      const policy = { confirmMatch: ['确认提交'] };
      const submitDialog = { title: '插件「meka-submit」需要确认', text: '确认提交本次 MR？| 取消 | 确认' };
      return [decide(submitDialog, policy).decision, decide(p4Dialog, policy).decision];
    })(),
    ['confirm', 'blocked'],
  );

  console.log('SELF-TEST — 报告字段');
  const fakePolicy = { confirm: false, confirmMatch: ['移动到目标 changelist'], denyMatch: [] };
  const fakeReport = {
    confirmDialog: {
      encountered: true,
      policy: fakePolicy,
      occurrences: [
        {
          title: p4Dialog.title,
          body: p4Dialog.text,
          kind: 'plugin',
          handled: true,
          decision: 'confirm',
          matchedBy: '--confirm-match:移动到目标 changelist',
          matchedSubstring: '移动到目标 changelist',
          closed: true,
          occurredAt: '2026-11-18T00:00:00.000Z',
        },
        {
          title: reviewDialog.title,
          body: reviewDialog.text,
          kind: 'plugin',
          handled: true,
          decision: 'blocked',
          matchedBy: 'none',
          matchedSubstring: null,
          closed: true,
          occurredAt: '2026-11-18T00:00:05.000Z',
        },
      ],
    },
    askUser: { autoAnswers: [] },
  };
  const fakeChecks = buildChecks({ steps: [], toolCalls: [] }, fakeReport);
  eq(
    'checks.confirmDialogs[] 逐条汇总 body/decision/matchedBy',
    fakeChecks.confirmDialogs.map((item) => [
      item.decision,
      item.matchedBy,
      item.body === p4Dialog.text || item.body === reviewDialog.text,
      item.confirmed,
      item.kind,
    ]),
    [
      ['confirm', '--confirm-match:移动到目标 changelist', true, true, 'plugin'],
      ['blocked', 'none', true, false, 'plugin'],
    ],
  );
  eq('checks.confirmPolicy 记录本次放行规则', fakeChecks.confirmPolicy, fakePolicy);
  record(
    'occurrences 与 checks.confirmDialogs 数量一致',
    fakeChecks.confirmDialogs.length === fakeReport.confirmDialog.occurrences.length,
  );

  console.log('SELF-TEST — handleConfirmDialog 决策与报告投影（fake CDP session）');
  const fakeSession = (dialogs) => {
    const queue = [...dialogs];
    const clicked = [];
    return {
      clicked,
      evaluate: async () => (queue.length ? queue.shift() : null),
      clickElement: async (expr) => {
        clicked.push(
          expr === CONFIRM_ACTION_EXPR
            ? 'confirm'
            : expr === CONFIRM_CANCEL_EXPR
              ? 'cancel'
              : 'unknown',
        );
      },
    };
  };
  const fakeConfirmReport = () => ({ confirmDialog: { encountered: false, policy: null, occurrences: [] } });
  const withButtons = (dialog) => ({
    ...dialog,
    buttons: dialog.buttons ?? [{ label: '取消' }, { label: '确认' }],
  });
  const runDialog = async (dialog, options) => {
    const session = fakeSession([withButtons(dialog), null]);
    const report = fakeConfirmReport();
    const result = await handleConfirmDialog({ session, options, report });
    return { session, report, result, occurrence: report.confirmDialog.occurrences[0] };
  };

  {
    const run = await runDialog(p4Dialog, optionsFor({ confirmMatch: ['移动到目标 changelist'] }));
    eq(
      'handleConfirmDialog：命中 --confirm-match → 点主按钮并报告 confirm',
      [run.session.clicked, run.result.ok, run.result.handled],
      [['confirm'], true, true],
    );
    eq(
      'handleConfirmDialog：occurrence 投影（plugin/confirm/closed/autoConfirmed）',
      [
        run.occurrence.kind,
        run.occurrence.decision,
        run.occurrence.matchedBy,
        run.occurrence.closed,
        run.occurrence.autoConfirmed,
        run.occurrence.declined,
        run.occurrence.body === p4Dialog.text,
      ],
      ['plugin', 'confirm', '--confirm-match:移动到目标 changelist', true, true, false, true],
    );
    eq('handleConfirmDialog：插件确认框后 encountered=true', run.report.confirmDialog.encountered, true);
  }
  {
    const run = await runDialog(reviewDialog, optionsFor({ denyMatch: ['创建 review'] }));
    eq(
      'handleConfirmDialog：命中 --deny-match → 点取消并判卡住',
      [run.session.clicked, run.result.ok, run.result.declined, run.occurrence.decision, run.occurrence.matchedBy],
      [['cancel'], false, true, 'cancel', '--deny-match:创建 review'],
    );
  }
  {
    const run = await runDialog(p4Dialog, optionsFor());
    eq(
      'handleConfirmDialog：未命中任何规则 → 点取消并判 blocked',
      [run.session.clicked, run.result.ok, run.result.declined, run.occurrence.decision, run.occurrence.matchedBy],
      [['cancel'], false, true, 'blocked', 'none'],
    );
    record(
      'handleConfirmDialog：blocked 的 reason 提示 --confirm-match',
      run.result.reason.includes('--confirm-match'),
      `reason=${run.result.reason}`,
    );
  }
  {
    const foreignDialog = { title: '更新可用', text: '有新版本，是否现在重启？| 稍后 | 立即重启' };
    const run = await runDialog(foreignDialog, optionsFor({ confirm: true }));
    eq(
      'handleConfirmDialog：非插件确认框不点任何按钮、不判卡在提交闸门',
      [run.session.clicked, run.result.ok, run.result.handled, run.result.reason.includes('非插件确认框')],
      [[], false, false, true],
    );
    eq(
      'handleConfirmDialog：非插件分支报告 kind=non-plugin / decision=blocked / closed=null',
      [
        run.occurrence.kind,
        run.occurrence.decision,
        run.occurrence.closed,
        run.occurrence.handled,
        run.report.confirmDialog.encountered,
      ],
      ['non-plugin', 'blocked', null, false, false],
    );
  }

  if (failures.length) {
    console.log(`SELF-TEST FAILED — assertions=${passed + failures.length} pass=${passed} fail=${failures.length}`);
    for (const failure of failures) console.log(`  ✗ ${failure}`);
    return 1;
  }
  console.log(`SELF-TEST PASSED — assertions=${passed} pass=${passed} fail=0`);
  return 0;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function shortHead() {
  const r = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function candidateUserDataDirs(options) {
  return [
    options.userDataDir,
    process.env.XDT_USER_DATA_DIR,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'CindyMeka-dev2-dev') : null,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'CindyMeka') : null,
  ].filter(Boolean);
}

function portFromUserData(userDataDir) {
  const file = path.join(userDataDir, 'DevToolsActivePort');
  if (!fs.existsSync(file)) return null;
  const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim());
  return Number.isInteger(port) && port > 0 ? port : null;
}

function resolvePort(options) {
  if (options.cdpPort) return { port: options.cdpPort, source: '--cdp-port' };
  const envPort = Number(process.env.XDT_CDP_PORT);
  if (Number.isInteger(envPort) && envPort > 0) return { port: envPort, source: 'XDT_CDP_PORT' };
  for (const dir of candidateUserDataDirs(options)) {
    const port = portFromUserData(dir);
    if (port) return { port, source: `DevToolsActivePort(${dir})` };
  }
  return { port: DEFAULT_CDP_PORT, source: '默认 9222' };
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
      const timer = setTimeout(() => reject(new Error('CDP websocket 连接超时')), STEP_TIMEOUT_MS);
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
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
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
      throw new Error(`evaluate 失败：${detail}`);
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
    throw new Error(`等待超时：${label}`);
  }

  async clickAt(box) {
    if (!box) return false;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
    await sleep(320);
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

  async clickElement(expr) {
    return this.clickAt(await this.boxOf(expr));
  }

  async pressDigit(digit) {
    const text = String(digit);
    const keyCode = 48 + Number(text);
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type,
        key: text,
        code: `Digit${text}`,
        windowsVirtualKeyCode: keyCode,
        ...(type === 'keyDown' ? { text } : {}),
      });
    }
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

async function pickRendererTarget(port) {
  let all;
  try {
    all = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch (error) {
    return {
      ok: false,
      reason:
        `连不上 CDP 端口 ${port}（${error.message}）。可操作诊断：①该实例是否以 CDP 起？` +
        `用 \`pnpm restart:desktop:remote\`（或设 XDT_CDP_PORT=${port}）重启；` +
        `②端口是否被别的进程占用？\`netstat -ano | findstr :${port}\` 后看 PID 对应的进程；` +
        '③若实例已经起来但不在此端口，用 --cdp-port 指定，或先关掉别的实例再重试；' +
        '④该实例 userData 下的 DevToolsActivePort 是否指向了另一个端口。',
      all: [],
      pages: [],
    };
  }
  const auxiliaryWindowPattern = /\?(sidebarWindow|resourceUsageWindow|remoteDesktopViewer|view=)/;
  const pages = all.filter((t) => t.type === 'page' && !auxiliaryWindowPattern.test(t.url ?? ''));
  const rendererPages = pages.filter((t) => /^https?:\/\//.test(t.url ?? ''));
  const target = rendererPages.find((t) => !(t.url ?? '').includes('?')) ?? rendererPages[0];
  if (!target?.webSocketDebuggerUrl) {
    return {
      ok: false,
      reason:
        `端口 ${port} 上没找到主窗口 renderer 页（该端口确有 CDP target，但没有 http(s) 页面）。` +
        `全部 target=${JSON.stringify(all.map((t) => ({ type: t.type, url: t.url })).slice(0, 12))}` +
        '。可操作诊断：①这个端口可能属于**另一个实例**（例如面板 WebView / 打包版 / 别的 dev 实例）；' +
        '②用 --cdp-port 指向目标实例，或先只保留一个 dev 实例再跑。',
      all,
      pages,
    };
  }
  return { ok: true, target, all, pages };
}

function candidateDbFiles(options) {
  const files = [];
  for (const dir of candidateUserDataDirs(options)) {
    if (!fs.existsSync(dir)) continue;
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => /^cindy-meka-.*\.db$/.test(name));
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        files.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
      } catch {
      }
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).map((entry) => entry.file);
}

class DbPool {
  constructor(files) {
    this.files = files;
    this.Database = require('better-sqlite3');
    this.primary = null;
  }

  withDb(file, fn) {
    const db = new this.Database(file, { readonly: true, fileMustExist: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  each(fn) {
    const files = this.primary ? [this.primary] : this.files;
    for (const file of files) {
      try {
        const value = this.withDb(file, fn);
        if (value !== undefined && value !== null) return { file, value };
      } catch {
      }
    }
    return { file: null, value: null };
  }

  sessionIds() {
    const ids = new Set();
    for (const file of this.files) {
      try {
        for (const row of this.withDb(file, (db) => db.prepare('SELECT id FROM sessions').all())) {
          ids.add(row.id);
        }
      } catch {
      }
    }
    return ids;
  }

  findNewSession(beforeIds, projectId) {
    const hit = this.each((db) =>
      db
        .prepare(
          `SELECT id, title, workspace_kind, meka_project_id, meka_role_id, is_formal, working_dir,
                  permission_mode, status, created_at
             FROM sessions
            ORDER BY created_at DESC LIMIT 20`,
        )
        .all()
        .find(
          (row) =>
            !beforeIds.has(row.id) &&
            row.workspace_kind === 'meka' &&
            row.meka_project_id === projectId,
        ),
    );
    if (hit.value) this.primary = hit.file;
    return hit.value ?? null;
  }

  sessionRow(sessionId) {
    const hit = this.each((db) =>
      db
        .prepare(
          `SELECT id, title, workspace_kind, meka_project_id, meka_role_id, is_formal, working_dir,
                  permission_mode, status, active_turn_started_at, last_turn_ended_at, created_at, updated_at
             FROM sessions WHERE id = ?`,
        )
        .get(sessionId),
    );
    return hit.value ?? null;
  }

  messageRows(sessionId) {
    const hit = this.each((db) =>
      db
        .prepare(
          `SELECT id, client_id, role, content, tool_use_id, created_at, agent_kind
             FROM messages WHERE session_id = ? ORDER BY created_at, id`,
        )
        .all(sessionId),
    );
    return hit.value ?? [];
  }

  pendingAskUser(sessionId) {
    const rows = this.messageRows(sessionId).filter((row) => row.role === 'ask_user');
    for (const row of rows) {
      const content = parseJsonLoose(row.content);
      if (content && content.status === 'pending' && typeof content.requestId === 'string') {
        return {
          requestId: content.requestId,
          questions: Array.isArray(content.questions) ? content.questions : [],
          raw: content,
          messageId: row.id,
        };
      }
    }
    return null;
  }
}

function parseJsonLoose(text) {
  if (typeof text !== 'string' || !text) return null;
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function parseToolResult(raw) {
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  const wrapped = /^<tool_use_error>([\s\S]*)<\/tool_use_error>$/.exec(text.trim());
  const payloadText = wrapped ? wrapped[1] : text;
  const json = parseJsonLoose(payloadText);
  const errorCode =
    json && typeof json.errorCode === 'string' ? json.errorCode : wrapped ? 'TOOL_USE_ERROR' : null;
  const ok = json && typeof json.ok === 'boolean' ? json.ok : wrapped ? false : null;
  const message = json && typeof json.message === 'string' ? json.message : null;
  return {
    raw: text,
    wrappedInToolError: Boolean(wrapped),
    ok,
    errorCode,
    message,
    payload: json,
  };
}

function pluginOpOf(input) {
  if (!input || typeof input !== 'object') return null;
  const args = input.args;
  if (input.tool === 'call_tool' && args && typeof args === 'object' && typeof args.name === 'string') {
    return args.name;
  }
  return null;
}

function collectJiraTickets(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectJiraTickets(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    if (typeof value.summary === 'string' && value.summary.trim()) {
      const key = value.key ?? value.jiraKey ?? value.issueKey ?? value.id ?? null;
      out.push({ key: typeof key === 'string' ? key : null, summary: value.summary.trim() });
    }
    for (const item of Object.values(value)) collectJiraTickets(item, out);
  }
  return out;
}

function summarizeResult(res) {
  if (!res) return '（无结果行）';
  const { payload, errorCode, message, raw } = res;
  if (payload && typeof payload === 'object') {
    const result = payload.result && typeof payload.result === 'object' ? payload.result : payload;
    const picked = {};
    for (const key of [
      'runId', 'step', 'status', 'jiraKey', 'jiraSource', 'approvalToken', 'environment',
      'passed', 'ok', 'errorCode', 'message', 'items', 'total',
    ]) {
      if (key in result) picked[key] = result[key];
    }
    if (result.message && typeof result.message === 'object' && 'title' in result.message) {
      picked.message = { title: result.message.title, description: String(result.message.description ?? '').slice(0, 80) };
    }
    let text = JSON.stringify(picked);
    if (text.length < 40) text = JSON.stringify(payload).slice(0, 500);
    return text.slice(0, 900);
  }
  return `${errorCode ? `[${errorCode}] ` : ''}${message ?? raw.replace(/\s+/g, ' ').slice(0, 400)}`;
}

function collectEvidence(db, sessionId) {
  const rows = db.messageRows(sessionId);
  const counts = {};
  const assistantTexts = [];
  const toolCalls = [];
  const askUsers = [];
  const byToolUseId = new Map();
  for (const row of rows) {
    counts[row.role] = (counts[row.role] ?? 0) + 1;
    if (row.role === 'assistant') {
      const text = typeof row.content === 'string' ? row.content : JSON.stringify(row.content);
      if (text && text.trim()) assistantTexts.push(text.trim());
    } else if (row.role === 'tool_use') {
      const parsed = parseJsonLoose(row.content) ?? {};
      const call = {
        toolUseId: parsed.toolUseId ?? row.tool_use_id ?? null,
        toolName: parsed.toolName ?? '(unknown)',
        input: parsed.input ?? null,
        createdAt: row.created_at,
        result: null,
      };
      toolCalls.push(call);
      if (call.toolUseId) byToolUseId.set(call.toolUseId, call);
    } else if (row.role === 'tool_result') {
      const call = row.tool_use_id ? byToolUseId.get(row.tool_use_id) : null;
      const parsed = parseToolResult(row.content);
      if (call) call.result = parsed;
      else toolCalls.push({ toolUseId: row.tool_use_id ?? null, toolName: '(orphan)', input: null, result: parsed });
    } else if (row.role === 'ask_user') {
      const content = parseJsonLoose(row.content) ?? {};
      askUsers.push({
        requestId: content.requestId ?? null,
        status: content.status ?? null,
        questions: Array.isArray(content.questions) ? content.questions : [],
        answers: content.answers ?? null,
      });
    }
  }
  const steps = toolCalls.map((call, index) => {
    const res = call.result;
    const pluginOp = pluginOpOf(call.input);
    const ghostId =
      call.input && typeof call.input === 'object' && typeof call.input.ghost_id === 'string'
        ? call.input.ghost_id
        : null;
    return {
      n: index + 1,
      tool: call.toolName,
      toolUseId: call.toolUseId ?? null,
      pluginOp,
      ghostId,
      ok: res ? res.ok : null,
      errorCode: res?.errorCode ?? null,
      summary: summarizeResult(res),
      input: compactInput(call.input),
    };
  });
  return {
    counts,
    assistantTexts,
    toolCalls,
    steps,
    askUsers,
    lastAssistantText: assistantTexts.at(-1) ?? null,
  };
}

function compactInput(input) {
  if (!input || typeof input !== 'object') return null;
  const pick = {};
  for (const key of ['ghost_id', 'tool', 'namespace', 'name', 'category', 'server', 'query']) {
    if (input[key] !== undefined) pick[key] = input[key];
  }
  if (input.args && typeof input.args === 'object') {
    const args = input.args;
    for (const key of ['name', 'category']) {
      if (args[key] !== undefined) pick[key] = args[key];
    }
    if (args.args && typeof args.args === 'object') pick.opArgs = trimJson(args.args, 400);
  }
  return Object.keys(pick).length ? pick : null;
}

function trimJson(value, max) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    return null;
  }
  return text.length > max ? `${text.slice(0, max)}…(${text.length} chars)` : text;
}

const BY_LABEL = (label) =>
  `[...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === ${JSON.stringify(label)})`;
const ROLE_PICKER = '选择 Meka 角色';
const MEKA_SECTION_TOGGLE = `[...document.querySelectorAll('button')].find((b) => /展开 Meka 对话|收起 Meka 对话/.test(b.getAttribute('aria-label') || ''))`;
const projectRow = (projectName) =>
  `[...document.querySelectorAll('[role=button]')].find((e) => (e.textContent || '').toLowerCase().includes(${JSON.stringify(projectName.toLowerCase())}) && e.getAttribute('aria-expanded') !== null)`;
const subgroupHeader = (label) =>
  `[...document.querySelectorAll('[role=button]')].find((e) => (e.textContent || '').trim() === ${JSON.stringify(label)} && e.getAttribute('aria-expanded') !== null)`;
const SESSION_ROW_SELECTOR =
  '[data-sidebar-session-row="true"], [data-sidebar-navigation-row="true"]';
const MEKA_SUBGROUP_LABELS = ['正式流程', '普通对话'];
const MEKA_ENTRY_LABEL_TEMPLATES = {
  flat: '在 {{project}} 中新建对话',
  regular: '在 {{project}} 中新建普通对话',
  formal: '在 {{project}} 中新建正式流程对话',
};
const mekaEntryLabel = (kind, projectName) =>
  MEKA_ENTRY_LABEL_TEMPLATES[kind].replace('{{project}}', projectName);

async function ensureMekaTreeVisible(session, projectName) {
  await session.evaluate(`location.hash = '#/cc-agent/new'`);
  await sleep(1800);
  const toggle = await session.evaluate(`${MEKA_SECTION_TOGGLE}?.getAttribute('aria-label') ?? null`);
  if (toggle && toggle.includes('展开')) {
    await session.clickAt(await session.boxOf(MEKA_SECTION_TOGGLE));
    await sleep(900);
  }
  const rowExpr = projectRow(projectName);
  if ((await session.evaluate(`${rowExpr}?.getAttribute('aria-expanded') ?? null`)) === 'false') {
    await session.clickAt(await session.boxOf(rowExpr));
    await sleep(900);
  }
  return session.evaluate(`${rowExpr}?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`);
}

async function resolveMekaProjectLayout(session, projectName) {
  const projectLabel = await ensureMekaTreeVisible(session, projectName);
  if (!projectLabel) return { ok: false, reason: `侧栏 Meka 分区里找不到项目「${projectName}」` };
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
    return {
      projectLabel,
      headerLabels,
      treeNodeCount: treeNodes.length,
      treeNodeLabels: treeNodes.map(textOf),
      sessionRowCount: sessionRows.length,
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
    return { ok: false, reason: `侧栏项目组的 DOM 探测失败：${signals?.error ?? '探测返回空结果'}` };
  }
  const hasEveryHeader = MEKA_SUBGROUP_LABELS.every((text) => signals.headerLabels.includes(text));
  const hasNoHeader = MEKA_SUBGROUP_LABELS.every((text) => !signals.headerLabels.includes(text));
  const flatSignals =
    hasNoHeader && signals.flatEntryOnRow && !signals.regularEntryOnHeader && !signals.formalEntryOnHeader;
  const subgroupSignals =
    hasEveryHeader && signals.regularEntryOnHeader && signals.formalEntryOnHeader && !signals.flatEntryOnRow;
  if (flatSignals && !subgroupSignals) {
    return { ok: true, layout: 'flat', projectLabel: signals.projectLabel, signals };
  }
  if (subgroupSignals && !flatSignals) {
    return { ok: true, layout: 'subgroups', projectLabel: signals.projectLabel, signals };
  }
  return {
    ok: false,
    reason:
      '侧栏项目组的布局信号自相矛盾或两组信号都不完整（无法判定扁平/两子组）：' +
      JSON.stringify({
        headerLabels: signals.headerLabels,
        treeNodeLabels: signals.treeNodeLabels,
        flatEntryOnRow: signals.flatEntryOnRow,
        regularEntryOnHeader: signals.regularEntryOnHeader,
        formalEntryOnHeader: signals.formalEntryOnHeader,
        entryLabels: signals.entryLabels,
      }),
  };
}

async function createMekaDraft(session, projectName) {
  const detected = await resolveMekaProjectLayout(session, projectName);
  if (!detected.ok) return detected;
  const { layout, projectLabel } = detected;
  const entryKind = layout === 'flat' ? 'flat' : 'regular';
  const hostExpr = layout === 'flat' ? projectRow(projectName) : subgroupHeader(MEKA_SUBGROUP_LABELS[1]);
  const host = await session.boxOf(hostExpr);
  if (!host) {
    return {
      ok: false,
      reason:
        layout === 'flat'
          ? `未找到项目行「${projectLabel}」（无法 hover 出项目级新建入口）`
          : `未找到子组头「${MEKA_SUBGROUP_LABELS[1]}」`,
    };
  }
  const label = mekaEntryLabel(entryKind, projectLabel);
  await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: host.x, y: host.y, buttons: 0 });
  await sleep(700);
  await session.evaluate(`(${BY_LABEL(label)})?.focus()`).catch(() => {});
  await sleep(200);
  const box = await session.boxOf(BY_LABEL(label));
  if (!box) {
    return {
      ok: false,
      reason:
        `未找到新建入口「${label}」（项目组内与「新建」有关的 aria-label=` +
        `${JSON.stringify(detected.signals.entryLabels)}）`,
    };
  }
  const hit = await session.evaluate(`(() => {
    const el = ${BY_LABEL(label)};
    const r = el ? el.getBoundingClientRect() : null;
    if (!r) return null;
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    const top = document.elementFromPoint(cx, cy);
    return {
      cx, cy,
      topTag: top ? top.tagName : null,
      topAria: top ? top.getAttribute('aria-label') : null,
      topClass: top ? (top.className || '').toString().slice(0, 80) : null,
      isEntry: !!top && (top === el || el.contains(top)),
    };
  })()`);
  if (!hit?.isEntry) {
    return {
      ok: false,
      reason:
        `新建入口「${label}」被其它元素盖住（命中=${hit ? `${hit.topTag}[${hit.topAria ?? hit.topClass}]` : 'null'}），` +
        '点击不会到达入口。常见原因：窗口不可见导致 Radix 退场动画没结束、遮罩残留在 DOM 里；' +
        '先把 dev 实例窗口切到前台、关掉挡在前面的弹窗再重跑',
    };
  }
  await session.clickAt(box);
  await sleep(2400);
  return { ok: true, layout, projectLabel, entryLabel: label, signals: detected.signals, hit };
}

async function waitForRoleChip(session, timeoutMs = CARD_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chip = await session
      .evaluate(`${BY_LABEL(ROLE_PICKER)}?.textContent?.trim() ?? null`)
      .catch(() => null);
    if (chip) return chip;
    await sleep(400);
  }
  return null;
}

const OVERLAY_PROBE = `(() => {
  const scrims = [...document.querySelectorAll('.modal-scrim')]
    .filter((el) => getComputedStyle(el).pointerEvents !== 'none');
  const scrim = scrims[scrims.length - 1] || null;
  const dialogs = [...document.querySelectorAll('[role="alertdialog"],[role="dialog"]')];
  const dialog = dialogs[dialogs.length - 1] || null;
  const owner = dialog || scrim;
  const titleNode = dialog ? dialog.querySelector('h2') : null;
  return {
    present: !!scrim || !!dialog,
    scrimCount: scrims.length,
    dialogTitle: titleNode ? (titleNode.textContent || '').trim() : null,
    dialogState: dialog ? dialog.getAttribute('data-state') : null,
    text: owner ? (owner.innerText || '').replace(/\\n+/g, ' | ').slice(0, 500) : '',
  };
})()`;

async function readBlockingOverlay(session) {
  const probe = await session.evaluate(OVERLAY_PROBE);
  if (!probe?.present) return null;
  if (probe.dialogTitle && probe.dialogTitle.startsWith(GHOST_CONFIRM_TITLE_PREFIX)) {
    return { ...probe, kind: 'ghost-confirm' };
  }
  if (probe.text.includes('继续上次中断的任务')) return { ...probe, kind: 'interrupted-resume' };
  return { ...probe, kind: 'other' };
}

async function assertRendererInteractive(session, report, { dryRun }) {
  await session.send('Page.bringToFront').catch(() => {});
  await sleep(300);
  const state = await session.evaluate(`(() => {
    const scrim = document.querySelector('.modal-scrim');
    return {
      visibility: document.visibilityState,
      hasFocus: document.hasFocus(),
      scrimPresent: !!scrim,
      scrimPointerEvents: scrim ? getComputedStyle(scrim).pointerEvents : null,
      viewport: [window.innerWidth, window.innerHeight],
    };
  })()`);
  const overlay = await readBlockingOverlay(session);
  const environment = { ...state, overlay };
  report.environment = environment;
  const problems = [];
  if (state.visibility !== 'visible') {
    problems.push(
      `主窗口当前不可见（document.visibilityState=${state.visibility}）：窗口被最小化/隐藏时` +
        'CSS 动画不推进，Radix 的已关闭弹窗会把遮罩留在 DOM 里挡住整个界面，' +
        '侧栏入口（hover 才可点）与合成点击都不可靠',
    );
  }
  if (overlay && overlay.kind === 'other') {
    problems.push(`界面被模态框挡住：「${overlay.text.slice(0, 120)}」`);
  }
  if (overlay && overlay.kind === 'interrupted-resume') {
    problems.push(
      `界面被「继续上次中断的任务」弹窗挡住（正文=${JSON.stringify(overlay.text.slice(0, 120))}）：` +
        '先在这个弹窗里点「暂不继续」再重跑（脚本不会代替你选「继续」，那会对中断任务发起真实续跑）',
    );
  }
  if (problems.length && !dryRun) return { ok: false, reason: problems.join('；'), environment };
  return { ok: true, environment, problems };
}

async function ensureSessionRoute(session, sessionId) {
  const hash = await session.evaluate('location.hash');
  if (typeof hash === 'string' && hash.includes(sessionId)) return;
  await session.evaluate(`location.hash = '#/cc-agent/${sessionId}'`);
  await sleep(1800);
}

async function sendMessage(session, text) {
  const composerState = `(() => {
    const editor = document.querySelector('[contenteditable="true"]');
    const send = [...document.querySelectorAll('button')].find((b) => /发送/.test(b.getAttribute('aria-label') || ''));
    return {
      textLen: (editor?.innerText || '').trim().length,
      editorText: (editor?.innerText || '').slice(0, 120),
      sendFound: !!send,
      sendDisabled: send ? send.disabled === true : null,
    };
  })()`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const editor = await session.boxOf(`document.querySelector('[contenteditable="true"]')`);
    if (!editor) return { ok: false, reason: '界面上找不到消息输入框（contenteditable）' };
    await session.clickAt(editor);
    await sleep(400);
    await session.send('Input.insertText', { text });
    await sleep(600);
    let state = await session.evaluate(composerState);
    if (!state?.textLen) {
      await session.clickAt(await session.boxOf(`document.querySelector('[contenteditable="true"]')`));
      await sleep(300);
      await session.send('Input.insertText', { text });
      await sleep(800);
      state = await session.evaluate(composerState);
    }
    if (!state?.textLen) return { ok: false, reason: '消息输入框里始终没有落下文本（输入链路未生效）' };
    const box = await session.boxOf(
      `[...document.querySelectorAll('button')].find((b) => /发送/.test(b.getAttribute('aria-label') || ''))`,
    );
    if (!box) return { ok: false, reason: '找不到发送按钮' };
    if (state.sendDisabled) continue;
    await session.clickAt(box);
    await sleep(1200);
    const after = await session.evaluate(composerState);
    return {
      ok: true,
      sentText: state.editorText,
      composerCleared: (after?.textLen ?? 0) === 0,
    };
  }
  return { ok: false, reason: '发送按钮在输入文本后仍处于 disabled，没能发出消息' };
}

const ASK_CARD_PROBE = `(() => {
  const restore = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === ${JSON.stringify(ASK_RESTORE_ARIA)});
  const region = document.querySelector('[data-testid="interaction-prompt-scroll-region"]');
  const root = region ? region.parentElement?.parentElement ?? null : null;
  const cardText = root ? (root.innerText || '') : '';
  // 题干可能含换行；cardText 用「 | 」替代换行便于人读，**匹配用**的 plain 版本只折叠空白。
  const cardPlain = root ? (root.textContent || '').replace(/\\s+/g, ' ').trim() : '';
  const allOptionNodes = region ? [...region.querySelectorAll('button, label')] : [];
  const optionNodes = allOptionNodes.filter(
    (el) => !allOptionNodes.some((other) => other !== el && other.contains(el)),
  );
  return {
    present: !!region || !!restore,
    minimized: !region && !!restore,
    cardText: cardText.replace(/\\n+/g, ' | ').slice(0, 1200),
    cardPlain: cardPlain.slice(0, 2000),
    optionCount: optionNodes.length,
    options: optionNodes.map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200)),
    validationError: (() => {
      const alert = root ? root.querySelector('[role="alert"]') : null;
      return alert ? (alert.textContent || '').trim().slice(0, 300) : null;
    })(),
  };
})()`;

const ASK_OPTION_EXPR = (index) => `(() => {
  const region = document.querySelector('[data-testid="interaction-prompt-scroll-region"]');
  if (!region) return null;
  const all = [...region.querySelectorAll('button, label')];
  // 与 ASK_CARD_PROBE 的过滤规则一致：只取最外层行元素，避免内在 Checkbox 撑开下标。
  const rows = all.filter((el) => !all.some((other) => other !== el && other.contains(el)));
  return rows[${index}] || null;
})()`;
const ASK_CUSTOM_ROW_EXPR = `[...document.querySelectorAll('button')].find((b) => (b.innerText || '').includes(${JSON.stringify(ASK_CUSTOM_ROW_TEXT)}))`;
const ASK_COMPOSER_EXPR = `[...document.querySelectorAll('[data-testid="interaction-answer-composer"]')].pop()`;
const ASK_COMPOSER_TEXTAREA_EXPR = `${ASK_COMPOSER_EXPR}?.querySelector('textarea')`;

const CONFIRM_PROBE = `(() => {
  const dialogs = [...document.querySelectorAll('[role="alertdialog"]')];
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return null;
  const buttons = [...dialog.querySelectorAll('button')];
  return {
    title: (dialog.querySelector('h2')?.textContent || '').trim(),
    text: (dialog.innerText || '').replace(/\\n+/g, ' | ').slice(0, 1500),
    buttons: buttons.map((b) => ({
      label: (b.innerText || '').replace(/\\s+/g, ' ').trim(),
      ariaLabel: b.getAttribute('aria-label') || '',
    })),
  };
})()`;

const CONFIRM_ACTION_EXPR = `(() => {
  const dialogs = [...document.querySelectorAll('[role="alertdialog"]')];
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return null;
  const buttons = [...dialog.querySelectorAll('button')];
  return buttons[buttons.length - 1] || null;
})()`;

const CONFIRM_CANCEL_EXPR = `(() => {
  const dialogs = [...document.querySelectorAll('[role="alertdialog"]')];
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return null;
  const buttons = [...dialog.querySelectorAll('button')];
  return buttons[0] || null;
})()`;

async function readAskCard(session) {
  return session.evaluate(ASK_CARD_PROBE);
}

async function waitCardAdvance(session, beforeText, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let card = await readAskCard(session);
  while (Date.now() < deadline) {
    if (!card.present || card.cardText !== beforeText) return card;
    await sleep(400);
    card = await readAskCard(session);
  }
  return card;
}

async function readConfirmDialog(session) {
  return session.evaluate(CONFIRM_PROBE);
}

async function readPermissionPrompt(session) {
  return session.evaluate(
    `(() => {
      const region = document.querySelector('[data-testid="interaction-prompt-scroll-region"]');
      if (!region) return null;
      const root = region.parentElement?.parentElement ?? document.body;
      const hit = [...root.querySelectorAll('button')]
        .map((button) => button.getAttribute('aria-label') || '')
        .filter((label) => /允许|拒绝/.test(label));
      if (!hit.length) return null;
      return { labels: hit.slice(0, 8), text: (root.innerText || '').replace(/\\n+/g, ' | ').slice(0, 1200) };
    })()`,
  );
}

function optionLabelsOf(question) {
  const options = Array.isArray(question?.options) ? question.options : [];
  return options
    .map((option) => (option && typeof option.label === 'string' ? option.label : null))
    .filter((label) => typeof label === 'string' && label.trim());
}

function resolveAnswerForQuestion(question, answerText) {
  const labels = optionLabelsOf(question);
  if (!answerText) return { missing: true };
  if (labels.length) {
    const exact = labels.filter((label) => label === answerText);
    if (exact.length === 1) {
      return { mode: 'option', index: labels.indexOf(exact[0]), label: exact[0], rule: 'exact' };
    }
    if (/^[1-9]\d?$/.test(answerText.trim())) {
      const index = Number(answerText.trim()) - 1;
      if (index < labels.length) {
        return { mode: 'option', index, label: labels[index], rule: 'index' };
      }
    }
    const fuzzy = labels.filter(
      (label) => label.includes(answerText) || answerText.includes(label),
    );
    if (fuzzy.length === 1) {
      return { mode: 'option', index: labels.indexOf(fuzzy[0]), label: fuzzy[0], rule: 'substring' };
    }
    if (fuzzy.length > 1) {
      return {
        missing: false,
        ambiguous: true,
        candidates: fuzzy,
        reason: `--answer「${answerText}」同时命中多个选项，脚本不猜`,
      };
    }
  }
  if (question?.answerConstraints?.choices) {
    return {
      missing: false,
      unsupported: true,
      reason: `题目声明了 answerConstraints.choices（只能从列出的选项里选），而 --answer「${answerText}」不在其中`,
    };
  }
  return { mode: 'custom', value: answerText, rule: 'free-text' };
}

function questionTextOf(question) {
  if (typeof question?.question === 'string' && question.question.trim()) return question.question.trim();
  if (typeof question?.header === 'string' && question.header.trim()) return question.header.trim();
  return '(题干缺失)';
}

function currentQuestionIndex(questions, cardPlain) {
  const plain = String(cardPlain ?? '');
  return questions.findIndex((question) => {
    const text = questionTextOf(question).replace(/\s+/g, ' ').trim();
    return text && plain.includes(text);
  });
}

async function answerAskRequest({ session, pending, answerQueue, report }) {
  const questions = pending.questions;
  if (!questions.length) {
    return { ok: false, reason: 'ask_user 行里没有 questions 字段（结构不认识，不猜）', detail: trimJson(pending.raw, 600) };
  }
  const plan = questions.map((question) => resolveAnswerForQuestion(question, answerQueue.shift()));
  const firstMissing = plan.findIndex((item) => item.missing);
  if (firstMissing !== -1) {
    const question = questions[firstMissing];
    return {
      ok: false,
      kind: 'ask_user',
      reason: `出现提问，但没有对应的 --answer（第 ${firstMissing + 1} 题）`,
      stuck: {
        requestId: pending.requestId,
        questionIndex: firstMissing,
        question: questionTextOf(question),
        header: typeof question?.header === 'string' ? question.header : null,
        options: optionLabelsOf(question),
        questions: questions.map(questionTextOf),
      },
    };
  }
  const unsupported = plan.findIndex((item) => item.unsupported || item.ambiguous);
  if (unsupported !== -1) {
    return {
      ok: false,
      kind: 'ask_user',
      reason: plan[unsupported].reason,
      stuck: {
        requestId: pending.requestId,
        questionIndex: unsupported,
        question: questionTextOf(questions[unsupported]),
        options: optionLabelsOf(questions[unsupported]),
        candidates: plan[unsupported].candidates ?? null,
      },
    };
  }

  const answered = [];
  for (let step = 0; step < questions.length; step += 1) {
    const deadline = Date.now() + CARD_WAIT_MS;
    let card = await readAskCard(session);
    while (!card.present && Date.now() < deadline) {
      await sleep(500);
      card = await readAskCard(session);
    }
    if (!card.present) {
      return { ok: false, reason: '出现 pending 提问，但问题卡片没有渲染出来（DOM 里找不到）', stuck: { requestId: pending.requestId } };
    }
    if (card.minimized) {
      await session.clickElement(BY_LABEL(ASK_RESTORE_ARIA));
      await sleep(700);
      card = await readAskCard(session);
    }
    const index = currentQuestionIndex(questions, card.cardPlain);
    if (index === -1) {
      return {
        ok: false,
        reason: '无法确定卡片当前展示的是哪一题（题干文本没有出现在卡片里），不猜',
        stuck: { requestId: pending.requestId, cardText: card.cardText, questions: questions.map(questionTextOf) },
      };
    }
    const question = questions[index];
    const item = plan[index];
    const before = card.cardText;
    let actionEvidence;
    if (item.mode === 'option') {
      const domCount = card.optionCount;
      const expectedCount = optionLabelsOf(question).length;
      const multiSelect = question?.multiSelect === true;
      await session.clickElement(ASK_OPTION_EXPR(item.index));
      await sleep(900);
      let after = await readAskCard(session);
      let usedNumberKey = false;
      if (after.present && after.cardText === before) {
        await session.pressDigit(item.index + 1);
        usedNumberKey = true;
        await sleep(900);
        after = await readAskCard(session);
      }
      if (multiSelect && after.present) {
        const submitBox = await session.boxOf(
          `(() => {
            const card = document.querySelector('[data-testid="interaction-prompt-scroll-region"]')?.parentElement?.parentElement;
            if (!card) return null;
            return [...card.querySelectorAll('button')].find((b) =>
              ${JSON.stringify(ASK_SUBMIT_LABELS)}.includes((b.innerText || '').replace(/\\s+/g, ' ').trim()),
            ) || null;
          })()`,
        );
        if (submitBox) {
          await session.clickAt(submitBox);
          await sleep(900);
          after = await readAskCard(session);
        }
      }
      actionEvidence = {
        mode: 'option',
        label: item.label,
        rule: item.rule,
        multiSelect,
        domOptionCount: domCount,
        domOptionCountMatchesModel: domCount === expectedCount,
        usedNumberKey,
        advanced: !after.present || after.cardText !== before,
        cardAfter: after.present ? after.cardText : null,
        validationError: after.validationError ?? null,
      };
      if (!actionEvidence.advanced) {
        after = await waitCardAdvance(session, before);
        actionEvidence.advanced = !after.present || after.cardText !== before;
        actionEvidence.cardAfter = after.present ? after.cardText : null;
        actionEvidence.validationError = after.validationError ?? actionEvidence.validationError;
      }
    } else {
      await session.clickElement(ASK_CUSTOM_ROW_EXPR);
      await sleep(700);
      const textarea = await session.boxOf(ASK_COMPOSER_TEXTAREA_EXPR);
      if (!textarea) {
        return {
          ok: false,
          reason: '点开「输入其他回答…」后没有出现答题输入框',
          stuck: { requestId: pending.requestId, question: questionTextOf(question) },
        };
      }
      await session.clickAt(textarea);
      await sleep(300);
      await session.send('Input.insertText', { text: item.value });
      await sleep(500);
      const submitBox = await session.boxOf(
        `(() => {
          const composer = ${ASK_COMPOSER_EXPR};
          if (!composer) return null;
          const buttons = [...composer.querySelectorAll('button')];
          return buttons.find((b) => ${JSON.stringify(ASK_SUBMIT_LABELS)}.includes(b.getAttribute('aria-label') || ''))
            || buttons[buttons.length - 1] || null;
        })()`,
      );
      if (!submitBox) {
        return {
          ok: false,
          reason: '答题输入框里找不到提交按钮',
          stuck: { requestId: pending.requestId, question: questionTextOf(question) },
        };
      }
      await session.clickAt(submitBox);
      await sleep(900);
      const after = await waitCardAdvance(session, before);
      actionEvidence = {
        mode: 'custom',
        value: item.value,
        rule: item.rule,
        advanced: !after.present || after.cardText !== before,
        cardAfter: after.present ? after.cardText : null,
        validationError: after.validationError ?? null,
      };
    }
    answered.push({
      requestId: pending.requestId,
      questionIndex: index,
      question: questionTextOf(question),
      answer: item.mode === 'option' ? item.label : item.value,
      mode: item.mode,
      rule: item.rule,
      options: optionLabelsOf(question),
      ...actionEvidence,
    });
    report.askUser.autoAnswers.push(answered.at(-1));
    if (actionEvidence.validationError) {
      return {
        ok: false,
        reason: `作答被界面校验拒绝：${actionEvidence.validationError}`,
        stuck: { requestId: pending.requestId, question: questionTextOf(question), options: optionLabelsOf(question) },
      };
    }
    if (!actionEvidence.advanced) {
      return {
        ok: false,
        reason: '作答操作后卡片没有推进（选项/提交按钮可能没点中，或答案被界面静默忽略），不重试、不猜',
        stuck: {
          requestId: pending.requestId,
          question: questionTextOf(question),
          options: optionLabelsOf(question),
          cardText: actionEvidence.cardAfter,
        },
      };
    }
  }
  const deadline = Date.now() + ANSWER_SETTLE_MS;
  while (Date.now() < deadline) {
    const stillPending = MekaE2E.db.pendingAskUser(MekaE2E.sessionId);
    if (!stillPending || stillPending.requestId !== pending.requestId) return { ok: true, answered };
    await sleep(500);
  }
  return {
    ok: false,
    reason: '已按 --answer 操作界面，但库里该提问仍是 pending（主机没有收下答案）',
    stuck: { requestId: pending.requestId, answered },
  };
}

const MekaE2E = { session: null, db: null, sessionId: null, options: null };

function decideConfirmDialog(dialog, options) {
  const title = typeof dialog?.title === 'string' ? dialog.title : '';
  const body =
    typeof dialog?.body === 'string'
      ? dialog.body
      : typeof dialog?.text === 'string'
        ? dialog.text
        : '';
  const haystack = `${title}\n${body}`;
  const confirmMatch = options?.confirmMatch ?? [];
  const denyMatch = options?.denyMatch ?? [];
  const denyHit = denyMatch.find((rule) => haystack.includes(rule));
  const confirmHit = confirmMatch.find((rule) => haystack.includes(rule));
  if (denyHit !== undefined) {
    return {
      decision: 'cancel',
      matchedBy: `--deny-match:${denyHit}`,
      matchedSubstring: denyHit,
      reason:
        `确认框命中 --deny-match:${denyHit}：一律按「取消」处理并停下` +
        (confirmHit !== undefined
          ? `（同一弹窗也命中 --confirm-match:${confirmHit}，拒绝优先于放行）`
          : ''),
    };
  }
  if (confirmHit !== undefined) {
    return {
      decision: 'confirm',
      matchedBy: `--confirm-match:${confirmHit}`,
      matchedSubstring: confirmHit,
      reason: `确认框命中 --confirm-match:${confirmHit}：放行（点主按钮）`,
    };
  }
  if (options?.confirm === true && confirmMatch.length === 0) {
    return {
      decision: 'confirm',
      matchedBy: '--confirm',
      matchedSubstring: null,
      reason:
        '按 --confirm 旧语义放行任意插件确认框' +
        (denyMatch.length ? `（未命中已传的 --deny-match=${JSON.stringify(denyMatch)}）` : ''),
    };
  }
  const hint =
    confirmMatch.length > 0
      ? `已传的 --confirm-match=${JSON.stringify(confirmMatch)} 都没命中这段正文，` +
        '可加上正文里的具体子串（例如「移动到目标 changelist」）再跑'
      : '可用 --confirm-match "<这段正文里的子串>" 仅放行这一类确认框';
  return {
    decision: 'blocked',
    matchedBy: 'none',
    matchedSubstring: null,
    reason: `插件确认框没有命中任何放行规则（fail closed）：${hint}`,
  };
}

async function handleConfirmDialog({ session, options, report }) {
  const dialog = await readConfirmDialog(session);
  if (!dialog) return { ok: true, handled: false };
  const occurrence = {
    title: dialog.title,
    body: dialog.text,
    text: dialog.text,
    buttons: dialog.buttons,
    kind: 'plugin',
    decision: null,
    matchedBy: 'none',
    matchedSubstring: null,
    reason: null,
    autoConfirmed: false,
    declined: false,
    occurredAt: new Date().toISOString(),
  };
  if (!dialog.title.startsWith(GHOST_CONFIRM_TITLE_PREFIX)) {
    occurrence.kind = 'non-plugin';
    occurrence.decision = 'blocked';
    occurrence.reason =
      `出现了非插件确认框（标题「${dialog.title}」），脚本不碰未知弹窗，也不猜它是不是提交闸门`;
    occurrence.closed = null;
    occurrence.handled = false;
    report.confirmDialog.occurrences.push(occurrence);
    return { ok: false, handled: false, reason: occurrence.reason, dialog, occurrence };
  }
  const policy = decideConfirmDialog(dialog, options);
  occurrence.decision = policy.decision;
  occurrence.matchedBy = policy.matchedBy;
  occurrence.matchedSubstring = policy.matchedSubstring;
  occurrence.reason = policy.reason;
  if (policy.decision === 'confirm') {
    await session.clickElement(CONFIRM_ACTION_EXPR);
    occurrence.autoConfirmed = true;
  } else {
    await session.clickElement(CONFIRM_CANCEL_EXPR);
    occurrence.declined = true;
  }
  const deadline = Date.now() + CONFIRM_SETTLE_MS;
  let closed = false;
  while (Date.now() < deadline) {
    if (!(await readConfirmDialog(session))) {
      closed = true;
      break;
    }
    await sleep(500);
  }
  occurrence.closed = closed;
  occurrence.handled = true;
  report.confirmDialog.occurrences.push(occurrence);
  report.confirmDialog.encountered = true;
  if (!closed) {
    return {
      ok: false,
      handled: true,
      reason:
        `${policy.decision === 'confirm' ? '点了确认' : '点了取消'}但弹窗没有关闭` +
        `（decision=${policy.decision} matchedBy=${policy.matchedBy}）`,
      dialog,
      occurrence,
    };
  }
  if (policy.decision !== 'confirm') {
    return {
      ok: false,
      handled: true,
      declined: true,
      reason: `${policy.reason}；确认框「${dialog.title}」已按「取消」关闭，脚本停在这里等真人决定`,
      dialog,
      occurrence,
    };
  }
  return {
    ok: true,
    handled: true,
    reason:
      `已放行确认框主按钮（${dialog.buttons.at(-1)?.label || '确认'}，matchedBy=${policy.matchedBy}）`,
    occurrence,
  };
}

function defaultOutPath() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  return path.join(ROOT, 'artifacts', 'meka-submit-e2e', `e2e-${stamp}.json`);
}

function writeReport(report, outPath) {
  const file = path.resolve(outPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return file;
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return 'n/a';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function buildChecks(evidence, report) {
  const steps = evidence.steps;
  const pluginSteps = steps.filter((step) => step.pluginOp);
  const opNames = pluginSteps.map((step) => step.pluginOp);
  const jiraSteps = steps.filter((step) => step.pluginOp === 'jira_issues' || /jira/i.test(step.tool));
  const jiraTickets = [];
  for (const step of jiraSteps) {
    const call = evidence.toolCalls.find((item) => item.toolUseId && item.toolUseId === step.toolUseId);
    const payload = call?.result?.payload;
    if (payload) collectJiraTickets(payload, jiraTickets);
  }
  const uniqueTickets = [];
  const seen = new Set();
  for (const ticket of jiraTickets) {
    const key = `${ticket.key ?? ''}\u0000${ticket.summary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueTickets.push(ticket);
  }
  const errorCodes = {};
  for (const step of steps) {
    if (step.errorCode) errorCodes[step.errorCode] = (errorCodes[step.errorCode] ?? 0) + 1;
  }
  const watched = [
    'SINGLE_TICKET_REQUIRED',
    'JIRA_KEY_REQUIRED',
    'JIRA_KEY_MISMATCH',
    'REGISTRY_JIRA_MISMATCH',
    'GHOST_ASLEEP',
    'GHOST_NOT_FOUND',
    'AUTH_INVALID',
    'ENVIRONMENT_UNSUPPORTED',
  ];
  const failedText = evidence.steps
    .filter((step) => step.ok === false || step.errorCode)
    .map((step) => step.summary)
    .join('\n');
  const watchedHits = watched.filter(
    (code) =>
      code in errorCodes || new RegExp(`"errorCode"\\s*:\\s*"${code}"`).test(failedText),
  );

  const snapshotOps = [
    'list_tools',
    'submit_start',
    'environment_check',
    'submit_check',
    'submit_confirm',
    'submit_record',
    'submit_status',
    'jira_issues',
  ];
  const seenOps = Object.fromEntries(snapshotOps.map((op) => [op, opNames.includes(op)]));

  const findings = [];
  const jira = {
    called: seenOps.jira_issues,
    callCount: opNames.filter((op) => op === 'jira_issues').length,
    returnedTitles: uniqueTickets.length > 0,
    titles: uniqueTickets.slice(0, 10),
    errorCodes: [...new Set(jiraSteps.map((step) => step.errorCode).filter(Boolean))],
  };
  if (jira.called && !jira.returnedTitles) {
    findings.push(
      `jira_issues 调用了但没返回带标题的候选（errorCode=${jira.errorCodes.join(',') || '无'}）：` +
        '单号无法自动推断，插件必然转为问用户',
    );
  }
  if (!jira.called) findings.push('本轮没有出现 jira_issues 调用');
  if (jira.errorCodes.includes('AUTH_INVALID')) {
    findings.push('jira_issues 返回 AUTH_INVALID（PSB/Jira 凭证无效）—— 这是用户抱怨的「基础问题」之一');
  }
  if (watchedHits.includes('SINGLE_TICKET_REQUIRED')) {
    findings.push('出现 SINGLE_TICKET_REQUIRED（本次尝试覆盖多张 Jira 单，插件要求拆单）');
  }
  if (!seenOps.submit_confirm && !seenOps.submit_record) {
    findings.push('本轮未走到 submit_confirm / submit_record（没有进入真人确认与回执阶段）');
  }

  return {
    jiraIssues: jira,
    submitFlow: {
      submitStart: seenOps.submit_start,
      environmentCheck: seenOps.environment_check,
      submitCheck: seenOps.submit_check,
      submitConfirm: seenOps.submit_confirm,
      submitRecord: seenOps.submit_record,
      submitStatus: seenOps.submit_status,
      operations: opNames,
    },
    errorCodes,
    watchedErrorCodes: watchedHits,
    reachedConfirmDialog: report.confirmDialog.encountered,
    confirmDialogs: (report.confirmDialog.occurrences ?? []).map((occurrence) => ({
      title: occurrence.title ?? null,
      body: occurrence.body ?? null,
      kind: occurrence.kind ?? 'plugin',
      decision: occurrence.decision ?? null,
      matchedBy: occurrence.matchedBy ?? 'none',
      matchedSubstring: occurrence.matchedSubstring ?? null,
      confirmed: occurrence.decision === 'confirm',
      handled: occurrence.handled ?? null,
      closed: occurrence.closed ?? null,
      at: occurrence.occurredAt ?? null,
    })),
    confirmPolicy: report.confirmDialog.policy ?? null,
    askUserAnswered: report.askUser.autoAnswers.length,
    findings,
  };
}

function printUsage() {
  console.log(
    [
      '用法：node scripts/meka-submit-e2e.mjs [--cdp-port N] [--user-data-dir DIR] [--project-id ID]',
      '        [--prompt TEXT] [--answer TEXT]... [--confirm] [--confirm-match SUBSTR]...',
      '        [--deny-match SUBSTR]... [--timeout-ms N] [--out PATH] [--dry-run] [--self-test]',
      '',
      '  --answer 可重复：按提问出现顺序逐个使用；不传 = 遇到提问直接判「卡住」（不猜）。',
      '  --confirm-match 可重复：确认框正文/标题包含该子串时才点主按钮（选择性放行）。',
      '  --deny-match 可重复：包含该子串时一律点取消并停下，优先级高于 --confirm-match / --confirm。',
      '  --confirm：旧语义「任意插件确认框都点主按钮」，只在没有 --confirm-match 时生效（传了 match 就被忽略，不是兜底）。',
      '  都不传或都没命中（且没有生效的 --confirm）= 点取消并判「卡住」（fail closed），报告提示可用 --confirm-match 放行。',
      '  示例（P4 / 真实服务器项目，只走前置写操作）：--confirm-match "移动到目标 changelist"',
      '  示例（test-repo 远程项目，真实创建 MR）：--confirm  或  --confirm-match "确认提交"（两者不要混用）',
      '  --self-test：不连实例，跑内置的参数解析 + 确认框决策（含 handleConfirmDialog 分支）断言并打印 PASS/FAIL。',
      '  报告默认写到 artifacts/meka-submit-e2e/e2e-<时间戳>.json（artifacts/ 已被 .gitignore 忽略）。',
      '  退出码：0 跑完 / 1 卡住或超时 / 2 前置不满足或参数错误（含 --confirm-match 空值）。',
    ].join('\n'),
  );
}

function preflightFail(message, report, outPath) {
  console.error(`meka-submit-e2e: ${message}`);
  report.verdict = 'error';
  report.exitCode = 2;
  report.errors.push({ phase: 'preflight', message });
  const file = writeReport(report, outPath);
  console.error(`meka-submit-e2e: 报告（前置失败）已写入 ${file}`);
  return 2;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return 0;
  }
  if (options.selfTest) {
    const code = await runSelfTest();
    if (code !== 0) process.exitCode = code;
    return code;
  }
  const outPath = options.out ?? defaultOutPath();
  const startedAt = Date.now();
  const { port, source: portSource } = resolvePort(options);
  const report = {
    schemaVersion: 1,
    tool: 'meka-submit-e2e',
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    durationMs: null,
    verdict: 'error',
    exitCode: 1,
    cwd: ROOT,
    gitHead: shortHead(),
    dryRun: options.dryRun,
    instance: { versionLine: null, matchesHead: null },
    environment: null,
    cdp: { port, portSource, targetUrl: null, targetTitle: null, targets: [] },
    db: { path: null, candidates: [] },
    project: { id: options.projectId, label: null, layout: null, entryLabel: null },
    prompt: options.prompt,
    autoAnswer: {
      answers: [...options.answers],
      confirm: options.confirm,
      confirmMatch: [...options.confirmMatch],
      denyMatch: [...options.denyMatch],
    },
    sessionId: null,
    session: null,
    timing: { messageSentAt: null, turnStartedAt: null, turnEndedAt: null, waitMs: null, timeoutMs: options.timeoutMs, timedOut: false },
    messages: { total: 0, counts: {}, assistantTexts: [], lastAssistantText: null },
    steps: [],
    askUser: { encountered: false, autoAnswers: [], pending: null },
    confirmDialog: {
      encountered: false,
      occurrences: [],
      policy: {
        confirm: options.confirm,
        confirmMatch: [...options.confirmMatch],
        denyMatch: [...options.denyMatch],
      },
    },
    permissionPrompt: { encountered: false, detail: null },
    checks: null,
    errors: [],
    notes: [],
  };

  report.db.candidates = candidateDbFiles(options);
  const picked = await pickRendererTarget(port);
  report.cdp.targets = (picked.all ?? []).map((t) => ({ type: t.type, url: t.url })).slice(0, 20);
  if (!picked.ok) {
    return preflightFail(picked.reason, report, outPath);
  }
  report.cdp.targetUrl = picked.target.url;
  report.cdp.targetTitle = picked.target.title ?? null;

  const session = await CdpSession.connect(picked.target.webSocketDebuggerUrl);
  MekaE2E.session = session;
  MekaE2E.options = options;
  let exitCode = 1;
  try {
    await session.waitFor(
      `!!document.querySelector('#root, #app') || document.body.children.length > 0`,
      { timeoutMs: READY_TIMEOUT_MS, label: 'renderer ready' },
    );

    if (options.dryRun) {
      const info = await session.evaluate(`(() => {
        const text = (document.body.innerText || '');
        return {
          href: location.href,
          title: document.title,
          hasAside: !!document.querySelector('aside'),
          sidebarHasMeka: /Meka/.test(text),
          projectVisible: text.toLowerCase().includes(${JSON.stringify(options.projectId.toLowerCase())}),
          newEntryLabels: [...document.querySelectorAll('button')]
            .map((b) => b.getAttribute('aria-label') || '')
            .filter((a) => a.includes('新建')).slice(0, 10),
          hasAskCard: !!document.querySelector('[data-testid="interaction-prompt-scroll-region"]'),
          hasConfirmDialog: !!document.querySelector('[role="alertdialog"]'),
        };
      })()`);
      const env = await assertRendererInteractive(session, report, { dryRun: true });
      report.dryRun = true;
      report.verdict = 'dry-run';
      report.exitCode = 0;
      report.nav = info;
      report.sessionId = null;
      report.notes.push(
        '--dry-run：只验证「CDP 端口可用 + 挑到主窗口 renderer 页」，未建会话、未发消息、未改动界面状态',
      );
      for (const problem of env.problems ?? []) {
        report.notes.push(`环境警告（dry-run 不阻断）：${problem}`);
      }
      printDryRun(info, report, outPath, env);
      return 0;
    }

    const interactive = await assertRendererInteractive(session, report, { dryRun: false });
    if (!interactive.ok) {
      return preflightFail(
        `主窗口现在没法被驱动：${interactive.reason}。` +
          '把 dev 实例窗口切到前台、关掉挡在前面的弹窗（或直接重启实例）后再跑；' +
          '脚本不会去点自己不认识的高危弹窗',
        report,
        outPath,
      );
    }
    const dbFiles = report.db.candidates;
    if (!dbFiles.length) {
      return preflightFail(
        '找不到实例本地库（cindy-meka-*.db）。用 --user-data-dir 指定该 dev 实例的 userData；' +
          '默认会尝试 %APPDATA%/CindyMeka-dev2-dev 与 %APPDATA%/CindyMeka',
        report,
        outPath,
      );
    }
    report.db.path = dbFiles[0];
    const db = new DbPool(dbFiles);
    MekaE2E.db = db;

    const freshness = await assertInstanceMatchesHead(session, report);
    if (!freshness.ok) {
      return preflightFail(
        `${freshness.reason}（跑着的实例可能还是旧代码，先 pnpm restart:desktop:remote 再跑）`,
        report,
        outPath,
      );
    }

    const beforeIds = db.sessionIds();
    const draft = await createMekaDraft(session, options.projectId);
    if (!draft.ok) {
      return preflightFail(
        `从侧栏项目入口建不出 Meka 草稿：${draft.reason}。` +
          '（脚本不猜项目/角色，也不会静默改从别的入口进去）',
        report,
        outPath,
      );
    }
    report.project.label = draft.projectLabel;
    report.project.layout = draft.layout;
    report.project.entryLabel = draft.entryLabel;

    let roleChip = await waitForRoleChip(session);
    if (!roleChip) {
      report.notes.push('草稿没有出现角色选择器（未绑定 Meka 项目/角色）：强制重挂载草稿后重试一次入口点击');
      await session.evaluate(`location.hash = '#/cc-agent/meka'`).catch(() => {});
      await sleep(1500);
      const retry = await createMekaDraft(session, options.projectId);
      if (!retry.ok) {
        return preflightFail(
          `重试建草稿仍然失败：${retry.reason}`,
          report,
          outPath,
        );
      }
      roleChip = await waitForRoleChip(session);
    }
    if (!roleChip) {
      const diag = await session.evaluate(`(() => ({
        hash: location.hash,
        newEntryLabels: [...document.querySelectorAll('button')]
          .map((b) => b.getAttribute('aria-label') || '')
          .filter((a) => a.includes('新建')).slice(0, 10),
        mainText: (document.querySelector('main')?.innerText || '').replace(/\\n+/g, ' | ').slice(0, 300),
      }))()`);
      report.notes.push(`草稿未绑定诊断：${JSON.stringify(diag)}`);
      return preflightFail(
        '从侧栏项目入口点击后，草稿页始终没有出现 Meka 角色选择器（项目/角色未绑定），' +
          '此时发消息会落进普通对话而不是 Meka 项目会话——脚本停在这里，不往错误的地方发消息',
        report,
        outPath,
      );
    }
    report.notes.push(`草稿角色选择器=${roleChip}`);

    const sent = await sendMessage(session, options.prompt);
    if (!sent.ok) {
      return preflightFail(`没能发出 prompt：${sent.reason}`, report, outPath);
    }
    report.timing.messageSentAt = new Date().toISOString();
    report.notes.push(`已发送 prompt：${options.prompt}（输入框已清空=${sent.composerCleared}）`);

    let row = null;
    for (let i = 0; i < SESSION_TIMEOUT_MS / 1500 && !row; i += 1) {
      await sleep(1500);
      row = db.findNewSession(beforeIds, options.projectId);
    }
    if (!row) {
      return preflightFail(
        `发送后 ${SESSION_TIMEOUT_MS / 1000}s 内没看到新会话落库（project=${options.projectId}）`,
        report,
        outPath,
      );
    }
    report.sessionId = row.id;
    MekaE2E.sessionId = row.id;
    report.session = {
      title: row.title,
      workspaceKind: row.workspace_kind,
      mekaProjectId: row.meka_project_id,
      mekaRoleId: row.meka_role_id,
      isFormal: row.is_formal,
      workingDir: row.working_dir,
      permissionMode: row.permission_mode,
      status: row.status,
    };
    report.notes.push(`新会话 sessionId=${row.id}，开始等待本轮 Agent 跑完`);

    const outcome = await runTurn({ session, db, row, options, report, startedAt });
    exitCode = outcome.exitCode;
    report.exitCode = outcome.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report.errors.push({ phase: 'run', message });
    report.verdict = 'error';
    console.error(`meka-submit-e2e: 执行异常：${message}`);
    exitCode = 1;
  } finally {
    try {
      if (report.sessionId && MekaE2E.db) {
        const evidence = collectEvidence(MekaE2E.db, report.sessionId);
        const total = Object.values(evidence.counts).reduce((sum, n) => sum + n, 0);
        report.messages = {
          total,
          counts: evidence.counts,
          assistantTexts: evidence.assistantTexts.slice(-5),
          lastAssistantText: evidence.lastAssistantText,
        };
        report.steps = evidence.steps;
        report.checks = buildChecks(evidence, report);
      }
    } catch {
    }
    session.close();
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.now() - startedAt;
    if (!report.checks && report.verdict === 'error') report.notes.push('未生成 checks：取证阶段未能读到会话消息');
    const file = writeReport(report, outPath);
    if (!report.dryRun) printReport(report, file);
  }
  return exitCode;
}

async function assertInstanceMatchesHead(session, report) {
  await session.evaluate(`location.hash = '#/cc-agent/new'`).catch(() => {});
  await sleep(1500);
  const line = await session
    .waitFor(
      `(() => { const m = (document.body.innerText || '').match(/(Global|CN|Dev) · [^\\n]*meka\\/main@[0-9a-f]{7,}/); return m ? m[0] : null; })()`,
      { timeoutMs: READY_TIMEOUT_MS, label: '版本行（edition · 版本 · 分支@commit）' },
    )
    .catch(() => null);
  if (!line) {
    report.notes.push('未找到侧栏版本行，跳过「实例是否 HEAD」核对（结论可能来自旧实例，注意）');
    return { ok: true, line: null };
  }
  report.instance.versionLine = line;
  const head = report.gitHead;
  const commitInUi = /@([0-9a-f]{7,})/.exec(line)?.[1] ?? '';
  const matches = Boolean(head) && (commitInUi.startsWith(head) || head.startsWith(commitInUi));
  report.instance.matchesHead = matches;
  if (!matches) {
    return {
      ok: false,
      reason: `实例版本行 commit=${commitInUi} 与仓库 HEAD=${head} 不一致`,
    };
  }
  return { ok: true, line };
}

async function runTurn({ session, db, row, options, report, startedAt }) {
  const deadline = startedAt + options.timeoutMs;
  let sawTurnStart = false;
  let lastPendingAskRequestId = null;
  let lastTurnEndedAt = null;
  while (Date.now() < deadline) {
    const current = db.sessionRow(row.id) ?? row;
    const turnStartedAt = current.active_turn_started_at ?? null;
    const turnEndedAt = current.last_turn_ended_at ?? null;
    report.timing.turnStartedAt = turnStartedAt;
    report.timing.turnEndedAt = turnEndedAt;
    if (turnStartedAt && !sawTurnStart) sawTurnStart = true;

    const overlay = await readBlockingOverlay(session);
    if (overlay && overlay.kind !== 'ghost-confirm') {
      report.verdict = 'blocked';
      report.sessionBlock = {
        kind: 'overlay',
        reason:
          `界面被模态框/遮罩挡住（kind=${overlay.kind}，data-state=${overlay.dialogState ?? 'n/a'}）：` +
          `「${overlay.text.slice(0, 160)}」。脚本不去点自己不认识的弹窗`,
        overlay,
      };
      report.notes.push('卡住（界面挡板）：有一层遮罩盖住了会话');
      return { exitCode: 1, blocked: true };
    }

    const pending = db.pendingAskUser(row.id);
    if (pending) {
      report.askUser.encountered = true;
      report.askUser.pending = {
        requestId: pending.requestId,
        questions: pending.questions.map((question) => ({
          question: questionTextOf(question),
          options: optionLabelsOf(question),
        })),
      };
      if (pending.requestId !== lastPendingAskRequestId) {
        lastPendingAskRequestId = pending.requestId;
        await ensureSessionRoute(session, row.id);
        const result = await answerAskRequest({
          session,
          pending,
          answerQueue: options.answers,
          report,
        });
        if (!result.ok) {
          report.verdict = 'blocked';
          report.sessionBlock = { kind: 'ask_user', ...(result.stuck ?? {}), reason: result.reason };
          report.notes.push(`卡住（等待作答）：${result.reason}`);
          return { exitCode: 1, blocked: true };
        }
        report.askUser.pending = null;
        report.notes.push(`已自动作答 ask_user（requestId=${pending.requestId}）`);
        const settled = db.messageRows(row.id).find((message) => {
          if (message.role !== 'ask_user') return false;
          const content = parseJsonLoose(message.content);
          return content?.requestId === pending.requestId;
        });
        if (settled) {
          const content = parseJsonLoose(settled.content);
          report.askUser.lastSettled = {
            requestId: pending.requestId,
            status: content?.status ?? null,
            answers: content?.answers ?? null,
          };
        }
        continue;
      }
    }

    const confirm = await handleConfirmDialog({ session, options, report });
    if (!confirm.ok) {
      report.verdict = 'blocked';
      report.sessionBlock = {
        kind: 'confirm_dialog',
        reason: confirm.reason,
        dialog: confirm.dialog ?? null,
        decision: confirm.occurrence?.decision ?? null,
        matchedBy: confirm.occurrence?.matchedBy ?? null,
      };
      report.notes.push(`卡住（确认框）：${confirm.reason}`);
      return { exitCode: 1, blocked: true };
    }
    if (confirm.handled) continue;

    const permission = await readPermissionPrompt(session);
    if (permission) {
      report.permissionPrompt = { encountered: true, detail: permission };
      report.verdict = 'blocked';
      report.sessionBlock = {
        kind: 'permission',
        reason: '出现「允许/拒绝」权限卡：脚本不自动批准工具权限（安全边界），请人工处理',
        labels: permission.labels,
      };
      report.notes.push('卡住（权限卡）：不自动批准工具权限');
      return { exitCode: 1, blocked: true };
    }

    if (sawTurnStart && turnStartedAt && turnEndedAt && turnEndedAt >= turnStartedAt) {
      report.timing.waitMs = Date.now() - startedAt;
      report.verdict = 'completed';
      report.notes.push(`本轮已收尾（active_turn_started_at=${turnStartedAt}, last_turn_ended_at=${turnEndedAt}）`);
      lastTurnEndedAt = turnEndedAt;
      return { exitCode: 0, completed: true };
    }
    await sleep(POLL_MS);
  }
  report.timing.timedOut = true;
  report.timing.waitMs = Date.now() - startedAt;
  report.verdict = 'timed-out';
  report.sessionBlock = {
    kind: 'timeout',
    reason: `等待 ${fmtDuration(options.timeoutMs)} 仍未收尾（sawTurnStart=${sawTurnStart}, lastTurnEndedAt=${lastTurnEndedAt}）`,
  };
  report.notes.push(`超时：${fmtDuration(options.timeoutMs)} 内本轮没有收尾`);
  return { exitCode: 1, timedOut: true };
}

function printDryRun(info, report, outPath, env) {
  console.log('MEKA_SUBMIT_E2E DRY-RUN — 只做连接与目标页探测（未建会话、未发消息）');
  console.log(`  cdp=${report.cdp.port}（来源：${report.cdp.portSource}）`);
  console.log(`  target=${report.cdp.targetUrl}`);
  console.log(`  页面：href=${info.href} title=${JSON.stringify(info.title)} aside=${info.hasAside}`);
  console.log(`  侧栏含 Meka 分区=${info.sidebarHasMeka} 项目「${report.project.id}」可见=${info.projectVisible}`);
  console.log(`  与「新建」有关的入口 aria-label=${JSON.stringify(info.newEntryLabels)}`);
  console.log(`  当前界面是否已有 ask 卡片=${info.hasAskCard} / 确认框=${info.hasConfirmDialog}`);
  const environment = env?.environment ?? report.environment;
  if (environment) {
    console.log(
      `  窗口：visibility=${environment.visibility} hasFocus=${environment.hasFocus} ` +
        `viewport=${JSON.stringify(environment.viewport)} 挡板=${environment.overlay ? environment.overlay.kind : '无'}`,
    );
  }
  for (const problem of env?.problems ?? []) console.log(`  ⚠ 环境警告：${problem}`);
  console.log(`  db 候选=${JSON.stringify(report.db.candidates)}`);
  console.log(`  报告：${outPath}`);
}

function printReport(report, file) {
  const verdictLabel = {
    completed: 'COMPLETED',
    blocked: 'BLOCKED',
    'timed-out': 'TIMED-OUT',
    error: 'ERROR',
    'dry-run': 'DRY-RUN',
  }[report.verdict] ?? report.verdict.toUpperCase();
  console.log(`\nMEKA_SUBMIT_E2E ${verdictLabel}`);
  if (report.environment) {
    console.log(
      `  环境：visibility=${report.environment.visibility} hasFocus=${report.environment.hasFocus}` +
        ` 挡板=${report.environment.overlay ? report.environment.overlay.kind : '无'}`,
    );
  }
  console.log(
    `  session=${report.sessionId ?? '(无)'} project=${report.project.id} layout=${report.project.layout ?? 'n/a'}` +
      ` 步骤=${report.steps.length} 耗时=${fmtDuration(report.timing.waitMs ?? report.durationMs)}`,
  );
  if (report.session) {
    console.log(
      `  会话：title=${JSON.stringify(report.session.title)} role=${report.session.mekaRoleId}` +
        ` permission=${report.session.permissionMode} workdir=${report.session.workingDir}`,
    );
  }
  for (const step of report.steps) {
    const mark = step.ok === true ? '✓' : step.ok === false ? '✗' : '·';
    const op = step.pluginOp ? `[${step.pluginOp}]` : '';
    const err = step.errorCode ? ` error=${step.errorCode}` : '';
    console.log(`  ${String(step.n).padStart(2, ' ')} ${mark} ${step.tool}${op}${err} — ${step.summary.slice(0, 160)}`);
  }
  for (const answer of report.askUser.autoAnswers) {
    console.log(
      `  自动作答：${answer.question} → ${JSON.stringify(answer.answer)}` +
        `（mode=${answer.mode}/${answer.rule}，已生效=${answer.advanced}）`,
    );
  }
  for (const occurrence of report.confirmDialog.occurrences) {
    if (occurrence.kind === 'non-plugin') {
      console.log(
        `  确认框：${occurrence.title} → 未处理（非插件确认框，脚本不碰；decision=${occurrence.decision}）`,
      );
    } else {
      const decisionLabel =
        {
          confirm: '放行（点了主按钮）',
          cancel: '命中 deny 规则，点了取消并停下',
          blocked: '未命中放行规则，点了取消并停下',
        }[occurrence.decision] ?? String(occurrence.decision);
      console.log(
        `  确认框：${occurrence.title} → ${decisionLabel}（matchedBy=${occurrence.matchedBy}` +
          `${occurrence.closed === false ? '，弹窗未关闭' : ''}）`,
      );
    }
    if (occurrence.reason) console.log(`        原因：${occurrence.reason}`);
  }
  if (report.checks) {
    const { jiraIssues, submitFlow, errorCodes, findings } = report.checks;
    console.log(
      `  校验：jira_issues 调用=${jiraIssues.called}（${jiraIssues.callCount} 次）返回真实标题=${jiraIssues.returnedTitles}` +
        `${jiraIssues.titles.length ? ` 标题=${JSON.stringify(jiraIssues.titles.slice(0, 3))}` : ''}`,
    );
    console.log(
      `  校验：submit_start=${submitFlow.submitStart} environment_check=${submitFlow.environmentCheck}` +
        ` submit_check=${submitFlow.submitCheck} submit_confirm=${submitFlow.submitConfirm}` +
        ` submit_record=${submitFlow.submitRecord} submit_status=${submitFlow.submitStatus}`,
    );
    console.log(`  校验：错误码=${JSON.stringify(errorCodes)} 关注码命中=${JSON.stringify(report.checks.watchedErrorCodes)}`);
    for (const finding of findings) console.log(`  发现：${finding}`);
  }
  if (report.sessionBlock) {
    console.log(`  卡住：${report.sessionBlock.reason || report.sessionBlock.kind}`);
    if (report.sessionBlock.question) {
      console.log(
        `        题干=${JSON.stringify(report.sessionBlock.question)} 选项=${JSON.stringify(report.sessionBlock.options ?? [])}`,
      );
    }
    if (report.sessionBlock.dialog) {
      console.log(`        确认框正文=${JSON.stringify(String(report.sessionBlock.dialog.text ?? '').slice(0, 300))}`);
    }
  }
  if (report.errors.length) {
    for (const error of report.errors) console.log(`  错误（${error.phase}）：${error.message}`);
  }
  console.log(`  report=${file}`);
  process.exitCode = report.exitCode ?? 1;
}

main()
  .then((code) => {
    if (code !== undefined && code !== 0) process.exitCode = code;
  })
  .catch((error) => {
    console.error(`meka-submit-e2e: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  });
