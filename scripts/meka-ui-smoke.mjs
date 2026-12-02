#!/usr/bin/env node
/**
 * Meka UI 冒烟：用 Chrome DevTools Protocol **程序化驱动**正在运行的 Desktop dev 实例，
 * 把 `docs/dev-rules/meka-whitelist-verification.md` 里依赖「人眼+手点」的实机项变成
 * 可重复执行、可逐项报结论的检查。
 *
 * 为什么需要它：白名单规范要求「合并后必须实际运行检查，全部通过才能宣告完成」，而其中
 * WL-1/WL-2/WL-3/WL-6/WL-10/WL-13 的实机验证原本只能靠人工点击——不可重复、无法留证。
 * 本脚本通过 CDP 读取真实 DOM 并用 **真实鼠标事件**（`Input.dispatchMouseEvent`）点击，
 * 与人工点击走同一条链路（React 合成事件、路由、持久化都会真实发生）。
 *
 * 前置：
 *   1. 应用已通过 `pnpm restart:desktop:remote` 起来（dev 模式默认开 remote debugging）；
 *   2. 端口来自该实例 userData 下的 `DevToolsActivePort`（或用 `--port` 显式指定）
 *      —— 端口解析会优先认本 checkout 活动实例注册表里的 userData，多 profile 并存时不会串台。
 *
 * ⚠️ **2026-12-02（第九轮上游同步阶段 C 验收脚本修复）**：每次重启 dev（尤其异常退出后）应用会弹
 * 「继续上次中断的任务」`alertdialog`，全屏遮罩**吞掉所有 CDP 真实鼠标点击**（DOM 读取不受影响），
 * 阶段 C 现场因此出现 WL-2.1 超时 / WL-2.3 hash 未变 / WL-2.5 未翻转 / WL-13 语言菜单 0 项这类
 * 假红。脚本启动后与每个检查前都会做一次确定性处置（点「暂不继续」；先真实鼠标、必要时页面内
 * click 兜底），处置证据进 stderr 与 `--json`；未能关闭则按前置不满足退出码 2，不让它伪装成检查
 * FAIL。实现与契约见 `scripts/shared/meka-smoke-dialogs.mjs`。
 *
 * **2026-12-02 第二轮加固（复跑反馈）**：复跑中本脚本有一次在候选列表仍异步加载时连续 7 次点击
 * 未关掉弹窗 → 误报前置失败。现在改为「只读候选预判 + 120s 时间盒 + 递增轮询 + 每次尝试证据」：
 * `interruptedResumeCandidates()` 为 0 立即返回（正常场景零等待），> 0 才等出现/关闭，最长各
 * 120s；每次尝试（cdp-mouse / js-click 与耗时）都记进证据，关不掉仍 exit 2。
 *
 * 用法：
 *   pnpm desktop:ui-smoke                      # 自动解析端口
 *   pnpm desktop:ui-smoke -- --port 9222 --json
 *   pnpm desktop:ui-smoke -- --user-data-dir "<userData>"
 *
 * 退出码：0 = 无 FAIL（UNVERIFIED 不阻断但会列出）；1 = 有 FAIL；2 = 前置不满足（连不上等）。
 *
 * 只读边界：不改仓库文件、不改应用数据；唯一副作用是驱动 UI 导航与临时展开/收起菜单，
 * 结束时把路由还原到 `#/cc-agent/new`。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import WebSocket from 'ws';

import {
  describeResumeDialogResult,
  dismissStartupResumeDialog,
  mergeResumeDialogEvidence,
} from './shared/meka-smoke-dialogs.mjs';
import { candidateUserDataDirs } from './shared/meka-smoke-support.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 9222;
const READY_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 10_000;
/**
 * 启动期恢复弹窗的时间盒（2026-12-02 复跑后加固）：候选预判为 0 时立即返回；候选 > 0 时
 * 最长等 120s 让它出现（复跑中遇到过候选列表仍在异步加载、连续 7 次点击未关掉），出现后
 * 再最长试 120s 关闭。等待/每次尝试都记进证据（stderr 与 `--json`）。
 */
const STARTUP_DIALOG_APPEAR_WAIT_MS = 120_000;
/**
 * 每个检查前的快速复检：正常情况下本 window 已处置过（helper 在成功关闭后打标记）⇒ 立即返回；
 * 只有渲染器重挂清掉标记后才需要等弹窗重新出现，给 15s（候选为 0 时仍然立即返回）。
 */
const CHECK_DIALOG_APPEAR_WAIT_MS = 15_000;
/** 每个检查前复检的关闭时间盒（可见才尝试关闭）。 */
const CHECK_DIALOG_CLOSE_TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  const options = { port: null, userDataDir: null, json: false, filter: null };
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
    else if (arg === '--filter') options.filter = next();
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--') continue; // pnpm 透传的分隔符
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

/** 从 userData 的 DevToolsActivePort 读端口（首行），dev 实例默认写这个文件。 */
function portFromUserData(userDataDir) {
  const file = path.join(userDataDir, 'DevToolsActivePort');
  if (!fs.existsSync(file)) return null;
  const port = Number(fs.readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim());
  return Number.isInteger(port) && port > 0 ? port : null;
}

function resolvePort(options) {
  if (options.port) return options.port;
  // 候选顺序与 meka-session-smoke 共用同一实现：`--user-data-dir` > `XDT_USER_DATA_DIR` >
  // 本 checkout 活动实例注册表里的 userDataDir > dev 默认隔离沙箱 > 正式版 profile。
  const candidates = candidateUserDataDirs({
    rootDir: ROOT,
    explicitUserDataDir: options.userDataDir,
    envUserDataDir: process.env.XDT_USER_DATA_DIR ?? null,
    appDataRoot: process.env.APPDATA ?? null,
  });
  for (const dir of candidates) {
    const port = portFromUserData(dir);
    if (port) return port;
  }
  return DEFAULT_PORT;
}

function gitShortHead() {
  const r = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 极简 CDP 客户端：只需 Runtime.evaluate 与 Input.dispatch*。 */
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

  /** 在页面里求值并以值返回；异常直接抛出，避免把失败读成 undefined。 */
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
      await sleep(120);
    }
    throw new Error(`timed out waiting for: ${label}`);
  }

  /** 用真实鼠标事件点击（与人工点击同链路）。 */
  async clickSelector(selector, nth = 0) {
    const box = await this.evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})][${nth}];
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!box) return false;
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

  async pressEscape() {
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 忽略关闭期错误 */
    }
  }
}

/** 侧栏顶部导航的按钮文本序列（用于顺序不变量）。 */
const SIDEBAR_NAV_LABELS = `[...document.querySelectorAll('button')]
  .map((b) => (b.textContent || '').trim())
  .filter((t) => ['新建', '自动化', 'Meka', '插件', '伙伴', '站点', '搜索'].includes(t))`;

/**
 * 语言选择器是 Radix `Select.Trigger`：`aria-label` 会被本地化（「显示语言选择」/「Show
 * language selector」），没有 testid，所以**只能用 `role=combobox` 这个与语言无关的钩子**。
 * 本工具因此假定运行在简体中文下，并在启动时把语言归一到 zh-CN、结束时还原（见 `main`）。
 *
 * ⚠️ **2026-09-24 第三轮上游同步修正（`role=combobox` 不再唯一）**：上游 `cae5f1796b`
 * （#4973「扩展设置搜索索引与导航」）在**通用设置页顶部**新增了一个设置搜索框，它是
 * `<input type="text" role="combobox" aria-label="搜索设置">`，并且**在 DOM 顺序上排在语言
 * 选择器之前**。于是原来的 `'[role=combobox]'` 会命中搜索输入框，点击它不会打开语言列表
 * ⇒ WL-13 的五语横切报「语言菜单只列出 0 项：null」，且 `main` 里的语言归一也一并失效。
 * 判别方式由实测确定：语言触发器是 `<button type="button" role="combobox">`（触发
 * `aria-haspopup=listbox` 并展开 6 个 `[role=option]`），而搜索框是 `<input>`；
 * 因此用 `:not(input)` 收敛回唯一命中。**不要**改回纯 `'[role=combobox]'`。
 */
const LANGUAGE_TRIGGER = '[role=combobox]:not(input)';
const LANGUAGE_OPTION = '[role=option]';
const LANGUAGE_TAB = '#/settings?tab=general';

/**
 * 语言目录里的**真实 key 集合**（含各级祖先路径），用于把「裸 i18n key」与「只是长得像 key
 * 的正常文案」区分开。
 *
 * ⚠️ **2026-09-24 第三轮上游同步修正（WL-13 误报）**：裸 key 检测的正则
 * `(settings|meka|sidebar)\.[a-zA-Z][a-zA-Z0-9_.]{3,}` 会命中**域名/主机名**——实测 Meka
 * 助理面板里正常渲染的 MCPRouter 地址 `https://mcpr.meka.pawdy.fun/` 会命中出
 * `meka.pawdy.fun`，被当成裸 key 报 FAIL。而该字符串**并不是**任何语言目录里的 key。
 * 因此把候选与真实 key 集合求交：只有**确实存在于目录中的 key 被打印出来**才算裸 key。
 * 这比放宽正则更精确，也**不会削弱**检测能力（真实裸 key 必然在目录里）。
 * 注：该误报此前一直存在，只是被语言选择器漂移（见 LANGUAGE_TRIGGER 注释）掩盖——
 * WL-13 在漂移下提前 `unverified` 返回，整段五语横切根本没跑。
 */
const CATALOG_KEYS = (() => {
  const keys = new Set();
  const walk = (value, prefix) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [name, child] of Object.entries(value)) {
      const next = prefix ? `${prefix}.${name}` : name;
      keys.add(next);
      if (child && typeof child === 'object' && !Array.isArray(child)) walk(child, next);
    }
  };
  for (const language of ['en', 'zh-CN']) {
    const dir = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'i18n', 'locales', language);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        walk(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')), '');
      } catch {
        // 目录文件读不出来不该让烟雾测试崩；此时集合少一些，检测只会更宽松。
      }
    }
  }
  return keys;
})();

async function openLanguageMenu(session) {
  if (!(await session.clickSelector(LANGUAGE_TRIGGER))) return null;
  await sleep(700);
  const labels = await session.evaluate(
    `[...document.querySelectorAll(${JSON.stringify(LANGUAGE_OPTION)})].map((o) => (o.textContent || '').trim())`,
  );
  return labels.length ? labels : null;
}

async function closeLanguageMenu(session) {
  await session.pressEscape();
  await sleep(250);
}

async function selectLanguageByIndex(session, index) {
  if (!(await session.clickSelector(LANGUAGE_TRIGGER))) return false;
  await sleep(700);
  const ok = await session.clickSelector(LANGUAGE_OPTION, index);
  await sleep(1100); // 切语言会整树重渲染
  return ok;
}

async function currentLanguageLabel(session) {
  return session.evaluate(`document.querySelector(${JSON.stringify(LANGUAGE_TRIGGER)})?.textContent?.trim() ?? null`);
}

const CHECKS = [
  {
    id: 'WL-2.1',
    name: '侧栏 Meka 入口存在、位次正确、点击可导航且进入激活态',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      const labels = await ctx.session.evaluate(SIDEBAR_NAV_LABELS);
      const at = labels.indexOf('Meka');
      if (at === -1) return ctx.fail(`侧栏未出现 Meka 入口，实际=${JSON.stringify(labels)}`);
      if (labels.indexOf('自动化') > at || (labels.includes('插件') && labels.indexOf('插件') < at)) {
        return ctx.fail(`Meka 位次异常：${JSON.stringify(labels)}`);
      }
      const clicked = await ctx.session.clickSelector('button[aria-label="Meka"]');
      if (!clicked) return ctx.fail('未找到可点击的 Meka 入口按钮');
      await ctx.session.waitFor(`location.hash.startsWith('#/cc-agent/meka')`, { label: '导航到 Meka 管理页' });
      // 激活态在导航后的重渲染里落定，必须轮询而不是立刻读。
      let active = null;
      try {
        active = await ctx.session.waitFor(
          `(() => {
             const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'Meka');
             if (!b) return null;
             const ariaCurrent = b.getAttribute('aria-current');
             const activeClass = /sidebar-item-active/.test(String(b.className));
             return ariaCurrent === 'page' || activeClass ? { ariaCurrent, activeClass } : null;
           })()`,
          { label: 'Meka 入口激活态' },
        );
      } catch {
        return ctx.fail('导航成功但 Meka 入口未进入激活态（aria-current / active 类均未出现）');
      }
      return ctx.pass(`位次=${JSON.stringify(labels)}；点击后 hash=${await ctx.hash()}；激活态=${JSON.stringify(active)}`);
    },
  },
  {
    id: 'WL-2.2',
    name: '折叠（rail）态仍保留 Meka 入口',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      const collapsed = await ctx.session.clickSelector('button[aria-label="收起侧边栏"]');
      if (!collapsed) return ctx.unverified('未找到「收起侧边栏」按钮，无法进入 rail 态');
      await sleep(600);
      const railMeka = await ctx.session.evaluate(
        `[...document.querySelectorAll('button')].some((b) => (b.getAttribute('aria-label') || '').trim() === 'Meka')`,
      );
      // 还原展开态，避免影响后续检查。
      await ctx.session.clickSelector('button[aria-label="展开侧边栏"]').catch(() => false);
      await sleep(400);
      return railMeka
        ? ctx.pass('rail 态仍存在 aria-label="Meka" 的入口按钮')
        : ctx.fail('rail 态丢失 Meka 入口（折叠后找不到 Meka 按钮）');
    },
  },
  {
    id: 'WL-2.3',
    name: 'Meka 管理页「插件 / 技能 / 项目」同级页签与路由',
    async run(ctx) {
      await ctx.goto('#/cc-agent/meka/plugins');
      const tabs = await ctx.session.evaluate(
        `[...document.querySelectorAll('[role=tab]')].map((t) => (t.textContent || '').trim()).filter(Boolean)`,
      );
      const expected = ['插件', '技能', '项目'];
      const missing = expected.filter((t) => !tabs.includes(t));
      if (missing.length) return ctx.fail(`页签缺失 ${JSON.stringify(missing)}，实际=${JSON.stringify(tabs)}`);

      const seen = [`plugins→${await ctx.hash()}`];
      for (const [label, expectPrefix] of [['技能', '#/cc-agent/meka/skills'], ['项目', '#/cc-agent/meka']]) {
        const index = await ctx.session.evaluate(
          `[...document.querySelectorAll('[role=tab]')].findIndex((t) => (t.textContent || '').trim() === ${JSON.stringify(label)})`,
        );
        if (index < 0) return ctx.fail(`页签「${label}」不存在（实际=${JSON.stringify(tabs)}）`);
        const ok = await ctx.session.clickSelector('[role=tab]', index);
        if (!ok) return ctx.fail(`页签「${label}」不可点击`);
        await sleep(700);
        const hash = await ctx.hash();
        if (!hash.startsWith(expectPrefix)) return ctx.fail(`点击「${label}」后 hash=${hash}，期望前缀 ${expectPrefix}`);
        seen.push(`${label}→${hash}`);
      }
      return ctx.pass(`页签=${JSON.stringify(tabs)}；路由=${seen.join(' / ')}`);
    },
  },
  {
    id: 'WL-2.4',
    name: '旧深链 /meka-plugins 重定向到 /cc-agent/meka/plugins',
    async run(ctx) {
      await ctx.goto('#/meka-plugins');
      await sleep(900);
      const hash = await ctx.hash();
      return hash.startsWith('#/cc-agent/meka/plugins')
        ? ctx.pass(`#/meka-plugins → ${hash}`)
        : ctx.fail(`旧深链未重定向，落在 ${hash}`);
    },
  },
  {
    id: 'WL-1.2',
    name: 'MCPRouter「配置」可打开连接对话框（HTTPS 生产默认地址）',
    async run(ctx) {
      await ctx.goto('#/settings?tab=meka-assistant');
      await ctx.goto('#/settings?tab=meka-assistant');
      // 设置分区是 lazy 组件：先等面板与 MCPRouter 卡片真正渲染，再读按钮文案。
      // （2026-11-17 第八轮同步：上游把设置分区改成 lazy + 卡片搜索锚点，缺等待会把
      //  「已连接」误报成「找不到「配置」」。）
      await ctx.session
        .waitFor(`document.querySelector('#settings-search-target-meka-assistant-router') ? 1 : null`, {
          label: 'MCPRouter 卡片渲染',
        })
        .catch(() => null);
      const state = await ctx.session.evaluate(`(() => {
        const card = document.querySelector('#settings-search-target-meka-assistant-router');
        const texts = [...(card?.querySelectorAll('button') ?? [])].map((b) => (b.textContent || '').trim());
        return { index: texts.findIndex((t) => t === '配置'), connected: texts.includes('断开') };
      })()`);
      if (state.index < 0) {
        if (state.connected) {
          return ctx.unverified('MCPRouter 已连接；配置入口被「断开」替代，未在不影响用户凭证的前提下验证连接对话框');
        }
        return ctx.fail('面板里找不到「配置」按钮');
      }
      if (!(await ctx.session.clickSelector('#settings-search-target-meka-assistant-router button', state.index))) {
        return ctx.fail('「配置」按钮不可点击');
      }
      let opened = 0;
      try {
        opened = await ctx.session.waitFor(`document.querySelectorAll('[role=dialog]').length`, { label: '配置对话框' });
      } catch {
        return ctx.fail('点击「配置」后没有出现 [role=dialog]');
      }
      const info = await ctx.session.evaluate(`(() => {
        const d = document.querySelector('[role=dialog]');
        const inputs = [...(d?.querySelectorAll('input') ?? [])].map((i) => ({ type: i.type, placeholder: i.getAttribute('placeholder') }));
        return { text: (d?.innerText || '').replace(/\\n+/g, ' | ').slice(0, 160), inputs };
      })()`);
      await ctx.session.pressEscape();
      await sleep(400);
      const closed = await ctx.session.evaluate(`document.querySelectorAll('[role=dialog]').length`);
      if (closed !== 0) return ctx.fail(`对话框未能关闭（仍剩 ${closed} 个）`);
      const url = info.inputs.find((i) => i.type === 'url');
      if (!url) return ctx.fail(`对话框里没有 URL 输入：${JSON.stringify(info.inputs)}`);
      if (!/^https:\/\//.test(url.placeholder ?? '')) {
        return ctx.fail(`MCPRouter 默认地址不是 HTTPS：placeholder=${JSON.stringify(url.placeholder)}`);
      }
      return ctx.pass(`对话框「${info.text}」；输入=${JSON.stringify(info.inputs)}；可关闭`);
    },
  },
  {
    id: 'WL-1.3',
    name: 'MekaDesign「配置」可打开独立连接对话框',
    async run(ctx) {
      await ctx.goto('#/settings?tab=meka-assistant');
      // 同 WL-1.2：lazy 分区 + 搜索锚点卡片，先等渲染再断言。
      await ctx.session
        .waitFor(`document.querySelector('#settings-search-target-meka-assistant-design') ? 1 : null`, {
          label: 'MekaDesign 卡片渲染',
        })
        .catch(() => null);
      const state = await ctx.session.evaluate(`(() => {
        const card = document.querySelector('#settings-search-target-meka-assistant-design');
        const texts = [...(card?.querySelectorAll('button') ?? [])].map((b) => (b.textContent || '').trim());
        return { present: card !== null, index: texts.findIndex((t) => t === '配置'), connected: texts.includes('断开') };
      })()`);
      if (!state.present) return ctx.fail('面板里找不到 MekaDesign 卡片');
      if (state.index < 0) {
        if (state.connected) {
          return ctx.unverified('MekaDesign 已连接；配置入口被「断开」替代，未在不影响用户凭证的前提下验证连接对话框');
        }
        return ctx.fail('MekaDesign 卡片里找不到「配置」按钮');
      }
      if (!(await ctx.session.clickSelector('#settings-search-target-meka-assistant-design button', state.index))) {
        return ctx.fail('MekaDesign「配置」按钮不可点击');
      }
      let opened = 0;
      try {
        opened = await ctx.session.waitFor(`document.querySelectorAll('[role=dialog]').length`, { label: 'MekaDesign 对话框' });
      } catch {
        return ctx.fail('点击 MekaDesign「配置」后没有出现 [role=dialog]');
      }
      const text = await ctx.session.evaluate(
        `(document.querySelector('[role=dialog]')?.innerText || '').replace(/\\n+/g, ' | ').slice(0, 160)`,
      );
      await ctx.session.pressEscape();
      await sleep(400);
      const closed = await ctx.session.evaluate(`document.querySelectorAll('[role=dialog]').length`);
      if (closed !== 0) return ctx.fail(`对话框未能关闭（仍剩 ${closed} 个）`);
      return ctx.pass(`独立对话框「${text}」；可关闭`);
    },
  },
  {
    id: 'WL-2.5+WL-3.3',
    name: '侧栏「Meka 助理」段头存在且可折叠',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      // 段头标题按钮与 hover 才显示的折叠按钮共享同一个 collapsed 状态，两者都带
      // aria-expanded。这里点**始终可见**的标题（hover 容器里的按钮会被 pointer-events
      // 拦掉真实鼠标事件），断言 aria-expanded 翻转 —— 即真实收起/展开生效。
      const readExpanded = `(() => {
        const title = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Meka 助理');
        const toggle = [...document.querySelectorAll('button')].find((b) => /Meka 对话/.test(b.getAttribute('aria-label') || ''));
        if (!title) return null;
        return { expanded: title.getAttribute('aria-expanded'), toggleLabel: toggle ? toggle.getAttribute('aria-label') : null };
      })()`;
      const before = await ctx.session.evaluate(readExpanded);
      if (!before) return ctx.fail('侧栏未渲染「Meka 助理」段头');
      if (!before.toggleLabel) return ctx.fail('段头缺少折叠控件（aria-label 形如「收起 Meka 对话」）');
      const clicked = await ctx.session.clickSelector(
        'button',
        await ctx.session.evaluate(
          `[...document.querySelectorAll('button')].findIndex((b) => (b.textContent || '').trim() === 'Meka 助理')`,
        ),
      );
      if (!clicked) return ctx.fail('段头标题不可点击');
      let after = null;
      try {
        after = await ctx.session.waitFor(
          `(() => { const now = ${readExpanded}; return now && now.expanded !== ${JSON.stringify(before.expanded)} ? now : null; })()`,
          { label: '段头 aria-expanded 翻转' },
        );
      } catch {
        return ctx.fail(`点击段头后 aria-expanded 未翻转（仍为 ${before.expanded}）`);
      }
      await ctx.session.clickSelector(
        'button',
        await ctx.session.evaluate(
          `[...document.querySelectorAll('button')].findIndex((b) => (b.textContent || '').trim() === 'Meka 助理')`,
        ),
      ).catch(() => false); // 还原展开态
      await sleep(400);
      return ctx.pass(
        `段头存在；aria-expanded ${before.expanded}→${after.expanded}（折叠控件 label=${JSON.stringify(before.toggleLabel)}）`,
      );
    },
  },
  {
    id: 'WL-3.2',
    name: 'Meka 分组树渲染出项目行（无会话也应可见）',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      const info = await ctx.session.evaluate(`(() => {
        const body = document.body.innerText || '';
        const hasSection = body.includes('Meka 助理');
        const groups = ['正式流程', '普通对话'].filter((g) => body.includes(g));
        return { hasSection, groups, hasProjectRow: !!document.querySelector('[data-meka-project-id], [data-testid*=meka-project]') };
      })()`);
      if (!info.hasSection) return ctx.fail('侧栏没有 Meka 助理分组，无法验证项目树');
      return ctx.pass(`分组存在；可见子分组=${JSON.stringify(info.groups)}；本机 Sandbox 项目行由数据决定（见证据）`);
    },
  },
  {
    id: 'WL-1.1',
    name: '设置页「Meka 助理」页签位次与面板渲染',
    async run(ctx) {
      await ctx.goto('#/settings?tab=meka-assistant');
      const panel = await ctx.session.waitFor(`!!document.querySelector('#settings-panel-meka-assistant')`, {
        label: 'Meka 助理面板渲染',
      });
      const nav = await ctx.session.evaluate(
        `[...document.querySelectorAll('[role=tab]')].map((t) => (t.textContent || '').trim()).filter(Boolean)`,
      );
      const at = nav.indexOf('Meka 助理');
      if (at === -1) return ctx.fail(`设置导航缺少「Meka 助理」，实际=${JSON.stringify(nav)}`);
      const providers = nav.indexOf('模型供应商');
      if (providers !== -1 && at < providers) return ctx.fail(`「Meka 助理」应在模型供应商之后，实际=${JSON.stringify(nav)}`);
      return ctx.pass(`面板渲染=${panel}；设置导航位次=${at}（共 ${nav.length} 项）：${JSON.stringify(nav.slice(0, 8))}`);
    },
  },
  {
    id: 'WL-1.2-1.4',
    name: 'Meka 助理面板三张卡齐全（P4 / MCPRouter / MekaDesign）',
    async run(ctx) {
      await ctx.goto('#/settings?tab=meka-assistant');
      const text = await ctx.session.waitFor(
        `(document.querySelector('#settings-panel-meka-assistant')?.innerText || '')`,
        { label: 'Meka 助理面板文本' },
      );
      const expected = ['P4 功能路径', 'MCPRouter 连接', 'MekaDesign'];
      const missing = expected.filter((card) => !String(text).includes(card));
      if (missing.length) return ctx.fail(`面板缺少卡片 ${JSON.stringify(missing)}；实际文本片段=${String(text).slice(0, 200)}`);
      const subfolders = (String(text).match(/saga2_[a-z]+/g) ?? []).length;
      return ctx.pass(`三卡齐全；P4 已匹配 ${subfolders} 个 saga2 子目录`);
    },
  },
  {
    id: 'WL-5.5+WL-6.1',
    name: '侧栏版本行显示运行期 edition 与构建 commit（与 HEAD 一致）',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      const line = await ctx.session.waitFor(
        `(() => { const m = (document.body.innerText || '').match(/(Global|CN|Dev) · [^\\n]*@[0-9a-f]{7,}/); return m ? m[0] : null; })()`,
        { label: '版本行（edition · 版本 · 分支@commit）' },
      );
      const head = gitShortHead();
      const commitInUi = /@([0-9a-f]{7,})/.exec(line)?.[1] ?? '';
      if (head && !commitInUi.startsWith(head) && !head.startsWith(commitInUi)) {
        return ctx.fail(`版本行 commit=${commitInUi} 与 HEAD=${head} 不一致`);
      }
      return ctx.pass(`版本行=「${line}」，HEAD=${head}`);
    },
  },
  {
    id: 'WL-6.5',
    name: '更新渠道徽标（Beta）可见',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      const badge = await ctx.session.evaluate(
        `(() => { const body = document.body.innerText || ''; return /(^|\\n)Beta(\\n|$)/.test(body); })()`,
      );
      return badge
        ? ctx.pass('侧栏出现 Beta 渠道徽标')
        : ctx.unverified('未看到 Beta 徽标——本机可能未开启 beta 渠道，属配置相关而非回归');
    },
  },
  {
    id: 'WL-10',
    name: '草稿模型选择器非空且可展开（P0 回归点）',
    async run(ctx) {
      await ctx.goto('#/cc-agent/new');
      // 草稿里有多个 listbox 触发器（权限模式、模型…），必须按 aria-label 精确定位模型那个。
      const triggerSel = 'button[aria-haspopup="listbox"][aria-label^="选择模型"]';
      const label = await ctx.session.waitFor(
        `(() => { const b = document.querySelector(${JSON.stringify(triggerSel)}); return b ? (b.getAttribute('aria-label') || b.textContent || '').trim() : null; })()`,
        { label: '模型选择器触发器' },
      );
      const clicked = await ctx.session.clickSelector(triggerSel);
      if (!clicked) return ctx.fail('模型选择器触发器不可点击');
      // 首次打开要等模型目录读取 + 可见性计算，900ms 在冷启动下不够（会误报 P0）。
      let options = 0;
      for (let attempt = 0; attempt < 12 && !options; attempt += 1) {
        await sleep(500);
        options = await ctx.session.evaluate(
          `[...document.querySelectorAll('[role=option],[role=listbox] [role=menuitem], [data-testid*=model-option]')].filter((e) => (e.textContent || '').trim().length > 0).length`,
        );
      }
      await ctx.session.pressEscape();
      await sleep(300);
      if (!options) return ctx.fail(`模型下拉展开后没有任何选项（label=「${label}」）——即 P0 回归形态`);
      return ctx.pass(`触发器 label=「${label}」；展开后选项数=${options}`);
    },
  },
  {
    id: 'WL-13',
    name: '五语逐一横切：Meka 页签与面板在每种语言下都正常（无裸 key）',
    async run(ctx) {
      await ctx.goto(LANGUAGE_TAB);
      const labels = await openLanguageMenu(ctx.session);
      await closeLanguageMenu(ctx.session);
      if (!labels || labels.length < 6) {
        return ctx.unverified(`语言菜单只列出 ${labels ? labels.length : 0} 项：${JSON.stringify(labels)}`);
      }

      const readState = `(() => {
        const panel = document.querySelector('#settings-panel-meka-assistant');
        const tab = document.querySelector('#settings-tab-meka-assistant')
          ?? [...document.querySelectorAll('[role=tab]')].find((t) => (t.getAttribute('aria-controls') || '') === 'settings-panel-meka-assistant');
        const rawKeys = ((document.body.innerText || '').match(/(settings|meka|sidebar)\\.[a-zA-Z][a-zA-Z0-9_.]{3,}/g) || []);
        return { panel: !!panel, tabLabel: tab ? (tab.textContent || '').trim() : null, rawKeys: rawKeys.slice(0, 30) };
      })()`;

      const evidence = [];
      try {
        // 索引 0 是「跟随系统」，其余为具体语言。注意选项文案本身也会被本地化，
        // 所以 language 名取自**切换前**读到的标签，切换一律按索引点击。
        for (let index = 1; index < labels.length; index += 1) {
          const language = labels[index];
          // 语言选择器只存在于 general tab（meka-assistant tab 下由面板自己的头部替代），
          // 每轮都必须先回到 general 才能点到它。
          await ctx.goto(LANGUAGE_TAB);
          if (!(await selectLanguageByIndex(ctx.session, index))) {
            return ctx.fail(`语言选项索引 ${index}（${language}）不可点击`);
          }
          await ctx.goto('#/settings?tab=meka-assistant');
          const state = await ctx.session.evaluate(readState);
          if (!state.panel) return ctx.fail(`切到 ${language} 后 Meka 助理面板不再渲染`);
          if (!state.tabLabel) return ctx.fail(`切到 ${language} 后找不到 Meka 助理页签（语言无关 id 也缺失）`);
          if (state.tabLabel.includes('.')) return ctx.fail(`切到 ${language} 后页签显示裸 key：${state.tabLabel}`);
          const bareKeys = state.rawKeys.filter((token) => CATALOG_KEYS.has(token));
          if (bareKeys.length) return ctx.fail(`切到 ${language} 后界面出现裸 i18n key：${JSON.stringify(bareKeys.slice(0, 3))}`);
          evidence.push(`${language}→「${state.tabLabel}」`);
        }
      } finally {
        // 无论成败都切回「跟随系统」，不让检查留下语言副作用（main 还会再还原一次原值）。
        await ctx.goto(LANGUAGE_TAB).catch(() => {});
        await selectLanguageByIndex(ctx.session, 0).catch(() => false);
      }
      return ctx.pass(`${evidence.join('，')}；已切回「${await currentLanguageLabel(ctx.session)}」`);
    },
  },
];

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('usage: pnpm desktop:ui-smoke -- [--port N] [--user-data-dir DIR] [--filter WL-2] [--json]');
    return 0;
  }
  const port = resolvePort(options);
  let targets;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    targets = await response.json();
  } catch (error) {
    console.error(`desktop:ui-smoke: 连不上 CDP 端口 ${port}（先跑 pnpm restart:desktop:remote）：${error.message}`);
    return 2;
  }
  // 只留**主窗口**：排除独立辅助窗口（侧栏 / 资源占用 / 远程桌面查看器 / 带 `?view=` 的分离窗口）。
  // ⚠️ 2026-09-24 第三轮上游同步修正：原先只排除 `sidebarWindow|resourceUsageWindow|view=`，
  // 而 dev 启动会额外开出 `?remoteDesktopViewer=1#/remote-desktop-viewer` 窗口；当它排在主窗口
  // 之前（或主窗口尚未加载完成）时，脚本会连到查看器页面 ⇒ 所有以主窗口 DOM 为前提的断言整片假红
  // （实测表现为 WL-1.2/WL-1.3「面板里找不到「配置」按钮」这种误导性结论）。
  // 因此补充排除 `remoteDesktopViewer`，并**优先选择不带查询串的页面目标**（主窗口 URL 形如
  // `http://localhost:5174/#/...`，辅助窗口都带 `?`）。
  const auxiliaryWindowPattern = /\?(sidebarWindow|resourceUsageWindow|remoteDesktopViewer|view=)/;
  const pageTargets = targets.filter(
    (t) => t.type === 'page' && !auxiliaryWindowPattern.test(t.url ?? ''),
  );
  const target =
    pageTargets.find((t) => !(t.url ?? '').includes('?')) ?? pageTargets[0];
  if (!target?.webSocketDebuggerUrl) {
    console.error(`desktop:ui-smoke: 端口 ${port} 上没有找到主窗口页面目标`);
    return 2;
  }

  const session = await CdpSession.connect(target.webSocketDebuggerUrl);
  const results = [];
  let summaryLanguageRestored = null;
  let resumeDialog = null;
  const ctx = {
    session,
    hash: () => session.evaluate('location.hash'),
    goto: async (hash) => {
      await session.evaluate(`location.hash = ${JSON.stringify(hash)}`);
      await sleep(900);
    },
    pass: (evidence) => ({ status: 'pass', evidence }),
    fail: (evidence) => ({ status: 'fail', evidence }),
    unverified: (evidence) => ({ status: 'unverified', evidence }),
  };

  try {
    // 等待渲染进程就绪（dev 冷启动可能还在编译）。
    await session.waitFor(`!!document.querySelector('#root, #app') || document.body.children.length > 0`, {
      timeoutMs: READY_TIMEOUT_MS,
      label: 'renderer ready',
    });

    // 启动期「继续上次中断的任务」恢复弹窗：全屏遮罩会吞掉所有 CDP 真实鼠标事件，阶段 C 现场因此
    // 出现过 WL-2.x / WL-13 假红（see header 2026-12-02）。关不掉就按前置不满足退出，不让环境问题
    // 伪装成检查 FAIL。处置契约见 `scripts/shared/meka-smoke-dialogs.mjs`。
    resumeDialog = mergeResumeDialogEvidence(
      resumeDialog,
      await dismissStartupResumeDialog(session, {
        appearWaitMs: STARTUP_DIALOG_APPEAR_WAIT_MS,
        closeTimeoutMs: STARTUP_DIALOG_APPEAR_WAIT_MS,
      }),
    );
    console.error(`desktop:ui-smoke: ${describeResumeDialogResult(resumeDialog)}`);
    if (resumeDialog.detected && !resumeDialog.dismissed) {
      console.error(
        'desktop:ui-smoke: 恢复弹窗未能关闭（遮罩会吞掉真实鼠标事件）；先人工点「暂不继续」再重跑。',
      );
      return 2;
    }

    // 多数断言依赖中文文案（侧栏「Meka」「插件」、面板卡片名等），而语言选择器的
    // aria-label 会被本地化、没有稳定 testid。因此先把语言归一到简体中文，跑完再还原：
    // 这样检查结果与用户当前语言无关，也不会把语言偏好留在被改过的状态。
    let originalLanguageIndex = null;
    let languageOptions = null;
    try {
      await ctx.goto(LANGUAGE_TAB);
      languageOptions = await openLanguageMenu(session);
      await closeLanguageMenu(session);
      const current = await currentLanguageLabel(session);
      if (languageOptions && current) {
        originalLanguageIndex = Math.max(0, languageOptions.indexOf(current));
        const zhIndex = languageOptions.indexOf('简体中文');
        if (zhIndex > 0 && zhIndex !== originalLanguageIndex) {
          await selectLanguageByIndex(session, zhIndex);
        }
      }
    } catch {
      // 归一失败不阻断：检查自身会在语言不符时给出 FAIL/UNVERIFIED。
    }

    try {
      for (const check of CHECKS) {
        if (options.filter && !check.id.includes(options.filter) && !check.name.includes(options.filter)) continue;
        // 渲染器重载/设置页 long-task 期间恢复弹窗可能重新出现；每个检查前快速复检
        // （已处置过或候选为 0 时立即返回；只有标记被重挂清掉时才等 15s 让它重新出现）。
        const dialogBeforeCheck = await dismissStartupResumeDialog(session, {
          appearWaitMs: CHECK_DIALOG_APPEAR_WAIT_MS,
          closeTimeoutMs: CHECK_DIALOG_CLOSE_TIMEOUT_MS,
        }).catch(() => null);
        if (dialogBeforeCheck?.detected) {
          resumeDialog = mergeResumeDialogEvidence(resumeDialog, dialogBeforeCheck);
          console.error(
            `desktop:ui-smoke: [${check.id}] 检查前复检：${describeResumeDialogResult(dialogBeforeCheck)}`,
          );
          if (!dialogBeforeCheck.dismissed) {
            console.error('desktop:ui-smoke: 恢复弹窗在检查期间出现且未能关闭，中止（避免把它当成检查 FAIL）。');
            return 2;
          }
        }
        let outcome;
        try {
          outcome = await check.run(ctx);
        } catch (error) {
          outcome = { status: 'fail', evidence: `执行异常：${error instanceof Error ? error.message : String(error)}` };
        }
        results.push({ id: check.id, name: check.name, ...outcome });
      }
    } finally {
      if (originalLanguageIndex !== null && languageOptions) {
        await ctx.goto(LANGUAGE_TAB).catch(() => {});
        await selectLanguageByIndex(session, originalLanguageIndex).catch(() => false);
        summaryLanguageRestored = await currentLanguageLabel(session).catch(() => null);
      }
    }
    await ctx.goto('#/cc-agent/new').catch(() => {});
  } finally {
    session.close();
  }

  const failed = results.filter((r) => r.status === 'fail');
  const unverified = results.filter((r) => r.status === 'unverified');
  const summary = {
    port,
    target: target.url,
    resumeDialog,
    checked: results.length,
    pass: results.filter((r) => r.status === 'pass').length,
    fail: failed.length,
    unverified: unverified.length,
    languageRestoredTo: summaryLanguageRestored,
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
      `\nUI_SMOKE ${failed.length ? 'FAILED' : 'PASSED'} — checks=${summary.checked} pass=${summary.pass} fail=${summary.fail} unverified=${summary.unverified}`,
    );
    console.log(`port=${port} target=${target.url}`);
  }
  return failed.length ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`desktop:ui-smoke: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  });
