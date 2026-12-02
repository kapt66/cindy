/**
 * 启动期「继续上次中断的任务」恢复弹窗的确定性处置（`meka-ui-smoke` / `meka-session-smoke` 共用）。
 *
 * 为什么需要它：dev 实例**每次重启**后都可能弹出 `[role=alertdialog]` 的恢复弹窗
 * （i18n `chat.interruptedResumeDialog`，由 `InterruptedTasksResumeDialog` 渲染，Radix
 * `AlertDialog` + 全屏遮罩）。它只在 `localDbGateStatus === 'ready'` 且存在「上次中断的任务」
 * 时出现——2026-12-02 第九轮同步阶段 C 现场：为验收终止旧 checkout 的实例（11 个运行中任务）
 * 后，新实例启动即弹窗；弹窗遮罩**吞掉所有 CDP 真实鼠标点击**（`elementFromPoint(入口坐标)`
 * 返回遮罩 div），而界面自身的点击处理器完全正常 ⇒ smoke 的 WL-2.x / WL-11.x 大量假红。
 *
 * 2026-12-02 第二次修复（复跑反馈）：ui-smoke 有一次在弹窗刚出现、任务候选列表仍在异步加载时
 * 连续 7 次点击（6 次真实鼠标 + 1 次 JS click）都没关掉 → 直接 exit 2；同一时段的 session-smoke
 * 在第 4 次点击成功。说明「按钮存在」不等于「可稳定点击」：内容加载/动画/React 重渲染会让坐标与
 * 元素实例过期。现在把处置改成**时间盒 + 递增轮询**：
 *   - 先用 renderer 只读 API `interruptedResumeCandidates()` 判断「本次是否会有弹窗」：
 *     候选为 0 ⇒ 立即返回（不为正常场景付等待代价）；
 *   - 候选 > 0 ⇒ 等弹窗**出现**最长 `appearWaitMs`（默认调用方给 ~120s），轮询间隔递增；
 *   - 出现后继续尝试关闭最长 `closeTimeoutMs`（默认 ~120s），每轮重新取坐标/重新取元素，
 *     真实鼠标点不关时同轮补一次页面内 `click()` 兜底，间隔从 400ms 递增到 5s；
 *   - **每次尝试**（序号 / 方式 / 距检测时刻）都记进证据，关闭失败时把最后几次尝试原样报出；
 *   - 关不掉仍返回 `dismissed:false`，由调用方按前置失败 exit 2（不把环境问题伪装成检查 FAIL）。
 *
 * 处置契约（不弱化任何断言）：
 *   - 只识别并关闭**恢复弹窗**：判据 = alertdialog 且（标题命中已知本地化标题 或 含任务勾选列表）
 *     且能取出「操作行第一个按钮」= 取消按钮（`AlertDialog.Cancel` 渲染的「暂不继续/Not now」）；
 *   - 取消按钮的识别与语言无关：优先已知文案，跨语言主判据是「操作行（直接子 button ≥ 2）的
 *     第一个按钮」，确认按钮在操作行最后 ⇒ 结构判据不可能点到「继续任务」；
 *   - 「暂不继续」按源码契约**不做任何写入**（`InterruptedTasksResumeDialog` 注释第 12 行 +
 *     `handleOpenChange` 只加内存态 `_handledOwnerIds`），所以关闭它不改变被测数据；
 *   - 其它 alertdialog（例如崩溃诊断「Cindy 上次意外退出了」）**不自动点**，只把标题记进证据，
 *     由维护者决定（避免误点「退出/同意」类不可逆按钮）。
 *
 * `session` 需要的接口：`evaluate(expression)`（CDP `Runtime.evaluate` 的 Promise 包装）与
 * `send(method, params)`（CDP 原始方法调用）——两个 smoke 脚本的 `CdpSession` 都提供。
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 已知本地化标题（只用于**标题判据**；跨语言仍靠结构判据兜底，见文件头注释）。
 * 同步义务：`apps/desktop/src/renderer/i18n/locales/*\/common.json` 的
 * `chat.interruptedResumeDialog.title` 改名/改文案时，这里至少保留 en 与 zh-CN 两份。
 */
const RESUME_DIALOG_KNOWN_TITLES = ['继续上次中断的任务', 'Resume interrupted sessions'];
/**
 * 已知本地化「取消」文案（只作优先判据；跨语言主判据是 DOM 结构，见 `RESUME_DIALOG_FINDER`）。
 * 同步义务：`chat.interruptedResumeDialog.later` 改文案时这里至少保留 en 与 zh-CN 两份。
 */
const RESUME_DIALOG_CANCEL_TEXTS = ['暂不继续', 'Not now'];

/**
 * 在页面里定位恢复弹窗并取「取消按钮」的表达式（IIFE，返回 `null` 或
 * `{ dialog, cancel, titleHit, hasCheckboxList, text }`）。
 *
 * 取消按钮判据（按优先级）：
 *   1. 文本命中已知本地化文案（en/zh-CN，`RESUME_DIALOG_CANCEL_TEXTS`）；
 *   2. **结构判据（跨语言主判据）**：`AlertDialog.Cancel asChild` 渲染的按钮是操作行里
 *      **第一个 `button` 直接子元素**，操作行至少还有确认按钮 ⇒ 取「父容器直接子 button ≥ 2 且
 *      自己是第一个」的那个按钮。确认按钮永远在操作行最后，所以这条判据**不可能**点到确认；
 *      即使结构漂移命中右上角 X（`common.dismiss`，关掉弹窗也不做写入）也是安全结果。
 * 弹窗判据：`[role=alertdialog]` 内（标题命中已知本地化标题 或 含任务勾选列表
 * `input[type=checkbox]`）且能取出取消按钮。判据与语言无关的部分不依赖标题。
 */
const RESUME_DIALOG_FINDER = `(() => {
  const knownTitles = ${JSON.stringify(RESUME_DIALOG_KNOWN_TITLES)};
  const knownCancelTexts = ${JSON.stringify(RESUME_DIALOG_CANCEL_TEXTS)};
  const cancelButtonOf = (dialog) => {
    const buttons = [...dialog.querySelectorAll('button')];
    const byText = buttons.find((button) => knownCancelTexts.includes((button.textContent || '').trim()));
    if (byText) return byText;
    return buttons.find((button) => {
      const parent = button.parentElement;
      if (!parent) return false;
      const siblingButtons = [...parent.children].filter((child) => child.tagName === 'BUTTON');
      return siblingButtons.length >= 2 && siblingButtons[0] === button;
    }) ?? null;
  };
  for (const dialog of document.querySelectorAll('[role="alertdialog"]')) {
    const text = (dialog.innerText || '').replace(/\\s+/g, ' ').trim();
    const hasCheckboxList = dialog.querySelectorAll('input[type="checkbox"]').length > 0;
    const titleHit = knownTitles.some((title) => text.includes(title));
    const cancel = cancelButtonOf(dialog);
    if ((titleHit || hasCheckboxList) && cancel) {
      return {
        dialog,
        cancel,
        titleHit,
        hasCheckboxList,
        text: text.slice(0, 240),
      };
    }
  }
  return null;
})()`;

const PROBE_EXPR = `(() => {
  const found = ${RESUME_DIALOG_FINDER};
  const dialogs = [...document.querySelectorAll('[role="alertdialog"]')]
    .map((dialog) => (dialog.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160))
    .filter(Boolean);
  return {
    resume: found
      ? { matchedBy: found.titleHit ? 'title' : 'structure', text: found.text }
      : null,
    dialogs,
  };
})()`;

const BOX_EXPR = `(() => {
  const found = ${RESUME_DIALOG_FINDER};
  if (!found) return null;
  const rect = found.cancel.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  return {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    text: (found.cancel.textContent || '').trim(),
  };
})()`;

const JS_CLICK_EXPR = `(() => {
  const found = ${RESUME_DIALOG_FINDER};
  if (!found) return false;
  found.cancel.click();
  return true;
})()`;

/**
 * 「本次会不会弹恢复弹窗」的只读预判：直接调用 renderer 已有的 IPC
 * `interruptedResumeCandidates()`（`InterruptedTasksResumeDialog` 自己就是这么拉候选的）。
 * 用于避免「候选为 0 的正常场景」也等满 `appearWaitMs`；调用失败/超时按「未知」处理，
 * 由调用方用有界 fallback 等待兜底，不把它当成「没有弹窗」。
 */
const CANDIDATES_EXPR = `(async () => {
  const api = window.electronAPI?.localDb?.sessions;
  if (!api || typeof api.interruptedResumeCandidates !== 'function') return { supported: false };
  try {
    const result = await Promise.race([
      api.interruptedResumeCandidates(),
      new Promise((resolve) => setTimeout(() => resolve('__timeout__'), 2500)),
    ]);
    if (result === '__timeout__') return { supported: true, timedOut: true };
    return { supported: true, count: Array.isArray(result) ? result.length : null };
  } catch (error) {
    return { supported: true, error: String((error && error.message) || error) };
  }
})()`;

/**
 * 「本 window 已经处置过恢复弹窗」标记。`InterruptedTasksResumeDialog` 的 `_handledOwnerIds`
 * 是模块内存态、不暴露；同一实例上连续跑两次 smoke 时，候选仍 > 0 但弹窗不会再出现，若盲目等
 * 满 `appearWaitMs` 会白等两分钟。成功关闭后在本 window 上打标记；渲染器重载会清掉它（那时弹窗
 * 可能重新出现，应该重新等），所以它只是性能优化，不改变判定。
 */
const HANDLED_MARKER_EXPR = `(() => window.__mekaSmokeResumeDialogHandled === true)()`;
const HANDLED_MARKER_SET_EXPR = `(() => { window.__mekaSmokeResumeDialogHandled = true; return true; })()`;

/** 真实鼠标事件（mouseMoved → pressed → released），与人工点击同链路。 */
async function mouseClick(session, box) {
  await session.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: box.x,
    y: box.y,
    buttons: 0,
  });
  await sleep(120);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await session.send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
      buttons: type === 'mousePressed' ? 1 : 0,
    });
  }
}

function emptyEvidence() {
  return {
    detected: false,
    dismissed: false,
    matchedBy: null,
    /** 成功/最后一次尝试的方式：`cdp-mouse` | `js-click` | null。 */
    method: null,
    /** 每种尝试方式的次数（`clicks` 是其总和，保留旧字段名便于日志对照）。 */
    methodCounts: { 'cdp-mouse': 0, 'js-click': 0 },
    clicks: 0,
    text: null,
    dialogs: [],
    /** `interruptedResumeCandidates()` 预判结果；tags: supported/count/timedOut/error。 */
    candidates: null,
    /** 每次点击尝试证据：{ n, method, elapsedMs }（时间=距首次检测到弹窗）。 */
    attempts: [],
    /** 候选 > 0 但等到 `appearWaitMs` 仍未出现（慢加载/被其它启动弹窗挂起）。 */
    appearanceTimedOut: false,
    /** 本 window 之前已成功处置过（复用同一实例连跑第二次时不再白等出现窗口）。 */
    previouslyHandled: false,
    /** 预判不可用时的实际等待上限（有界 fallback，避免盲等满 appearWaitMs）。 */
    appearanceWaitCapMs: null,
    evaluateErrors: 0,
    waitedMs: 0,
  };
}

function recordAttempt(evidence, method, closeStartedAt) {
  evidence.clicks += 1;
  evidence.methodCounts[method] = (evidence.methodCounts[method] ?? 0) + 1;
  evidence.method = method;
  evidence.attempts.push({
    n: evidence.clicks,
    method,
    elapsedMs: Math.max(0, Date.now() - closeStartedAt),
  });
}

/** 尝试方式统计串：`cdp-mouse×6/js-click×2`。 */
function formatMethodCounts(evidence) {
  const parts = Object.entries(evidence.methodCounts ?? {})
    .filter(([, count]) => count > 0)
    .map(([method, count]) => `${method}×${count}`);
  return parts.length ? parts.join('/') : '无';
}

/**
 * 检测并在必要时关闭恢复弹窗。
 *
 * @param {{evaluate: Function, send: Function}} session CDP 会话（两个 smoke 脚本的 CdpSession）。
 * @param {{
 *   appearWaitMs?: number,
 *   closeTimeoutMs?: number,
 *   initialPollMs?: number,
 *   maxPollMs?: number,
 *   maxAttempts?: number,
 * }} [options]
 *   `appearWaitMs`：候选 > 0 时等弹窗出现的最长时间（首次启动建议 120000；每个检查前复检给 0）；
 *   候选为 0 时立即返回，不付等待代价。预判 API 不可用时按 `min(appearWaitMs, 30000)` 有界兜底。
 *   `closeTimeoutMs`：检测到弹窗后继续尝试关闭的最长时间（默认 120000）。
 *   轮询间隔从 `initialPollMs` 起每次 ×1.5，上限 `maxPollMs`；`maxAttempts` 是防御性硬上限。
 * @returns {Promise<ReturnType<typeof emptyEvidence>>} 处置证据（可直接进 `--json` summary）。
 */
export async function dismissStartupResumeDialog(session, options = {}) {
  const {
    appearWaitMs = 0,
    closeTimeoutMs = 120_000,
    initialPollMs = 300,
    maxPollMs = 5_000,
    maxAttempts = 200,
  } = options;
  const startedAt = Date.now();
  const evidence = emptyEvidence();
  let lastProbeState;
  const probe = async () => {
    try {
      const state = await session.evaluate(PROBE_EXPR);
      lastProbeState = state;
      if (Array.isArray(state?.dialogs)) evidence.dialogs = state.dialogs;
      return state;
    } catch {
      // 渲染器重载/导航会让执行上下文短暂失效：是瞬态，不是「没有弹窗」。
      evidence.evaluateErrors += 1;
      return undefined;
    }
  };

  // ── 0) 只读预判：没有中断任务候选时，恢复弹窗根本不会渲染 ─────────────────────────
  try {
    evidence.candidates = await session.evaluate(CANDIDATES_EXPR);
  } catch {
    evidence.candidates = { supported: false, error: 'evaluate-failed' };
  }
  const candidates = evidence.candidates ?? { supported: false };
  if (candidates.supported === true && candidates.count === 0) {
    return { ...evidence, waitedMs: Date.now() - startedAt };
  }
  // 同一实例连跑第二次：本 window 已处置过弹窗（模块内存 `_handledOwnerIds` 已置位），
  // 候选仍 > 0 但弹窗不会再出现——不再等满出现窗口，只做一次「现在是否可见」的探测。
  if (appearWaitMs > 0) {
    try {
      evidence.previouslyHandled = (await session.evaluate(HANDLED_MARKER_EXPR)) === true;
    } catch {
      evidence.previouslyHandled = false;
    }
  }

  // ── 1) 等弹窗出现（候选 > 0 时最长 appearWaitMs；预判不可用时用有界 fallback）────────
  const requestedWaitMs = evidence.previouslyHandled ? 0 : appearWaitMs;
  const appearanceWaitMs = candidates.supported === true && Number.isInteger(candidates.count) && candidates.count > 0
    ? requestedWaitMs
    : Math.min(requestedWaitMs, 30_000);
  if (appearanceWaitMs !== requestedWaitMs) evidence.appearanceWaitCapMs = appearanceWaitMs;
  const appearanceDeadline = Date.now() + appearanceWaitMs;
  let pollMs = initialPollMs;
  while (Date.now() < appearanceDeadline) {
    const state = await probe();
    const resume = state && typeof state === 'object' ? state.resume : null;
    if (resume) {
      evidence.detected = true;
      evidence.matchedBy = resume.matchedBy;
      evidence.text = resume.text;
      break;
    }
    await sleep(pollMs);
    pollMs = Math.min(Math.round(pollMs * 1.5), maxPollMs);
  }
  if (!evidence.detected) {
    evidence.appearanceTimedOut = candidates.supported === true
      && Number.isInteger(candidates.count) && candidates.count > 0;
    return { ...evidence, waitedMs: Date.now() - startedAt };
  }

  // ── 2) 关闭（时间盒 + 递增轮询；真实鼠标为主，同轮补 JS click 兜底）──────────────────
  const closeStartedAt = Date.now();
  const closeDeadline = closeStartedAt + closeTimeoutMs;
  pollMs = initialPollMs * 2;
  while (Date.now() < closeDeadline && evidence.clicks < maxAttempts) {
    const box = await session.evaluate(BOX_EXPR).catch(() => null);
    if (box) {
      await mouseClick(session, box);
      recordAttempt(evidence, 'cdp-mouse', closeStartedAt);
    } else {
      const clicked = await session.evaluate(JS_CLICK_EXPR).catch(() => false);
      if (clicked) recordAttempt(evidence, 'js-click', closeStartedAt);
    }
    await sleep(pollMs);
    const after = await probe();
    if (after !== undefined && !after?.resume) {
      evidence.dismissed = true;
      break;
    }
    // 真实鼠标点了但弹窗还在（动画/焦点时序/重渲染让坐标或元素实例过期）：同轮补 JS click。
    if (evidence.method === 'cdp-mouse' && Date.now() < closeDeadline) {
      const clicked = await session.evaluate(JS_CLICK_EXPR).catch(() => false);
      if (clicked) {
        recordAttempt(evidence, 'js-click', closeStartedAt);
        await sleep(pollMs);
        const afterJs = await probe();
        if (afterJs !== undefined && !afterJs?.resume) {
          evidence.dismissed = true;
          break;
        }
      }
    }
    pollMs = Math.min(Math.round(pollMs * 1.5), maxPollMs);
  }
  if (Array.isArray(lastProbeState?.dialogs)) evidence.dialogs = lastProbeState.dialogs;
  if (evidence.dismissed) {
    // 供同一实例上的后续 smoke 运行跳过出现窗口（见 HANDLED_MARKER_EXPR 注释）。
    await session.evaluate(HANDLED_MARKER_SET_EXPR).catch(() => false);
  }
  return { ...evidence, waitedMs: Date.now() - startedAt };
}

/** 一行中文证据串（stderr / 失败信息用，含尝试次数与最近几次尝试）。 */
export function describeResumeDialogResult(evidence) {
  if (!evidence || evidence.detected !== true) {
    const candidates = evidence?.candidates;
    const candidateText = candidates
      ? candidates.supported === false
        ? '候选预判=API 不可用'
        : candidates.count === 0
          ? '候选=0（本次不会有弹窗）'
          : `候选=${candidates.count ?? '未知'}${candidates.timedOut ? '（预判超时）' : ''}${candidates.error ? `（${candidates.error}）` : ''}`
      : '候选预判=未执行';
    const timedOut = evidence?.appearanceTimedOut ? '；候选>0 但等待期内未出现' : '';
    const handled = evidence?.previouslyHandled ? '；同 window 已处置过，跳过出现等待' : '';
    const errors = evidence?.evaluateErrors ? `；evaluate 瞬态错误 ${evidence.evaluateErrors} 次` : '';
    return `启动恢复弹窗：未出现（${candidateText}${timedOut}${handled}${errors}，等待 ${evidence?.waitedMs ?? 0}ms）`;
  }
  const text = evidence.text ? `；弹窗文本=${JSON.stringify(evidence.text.slice(0, 80))}` : '';
  const attempts = evidence.attempts ?? [];
  const lastAttempts = attempts.slice(-3)
    .map((attempt) => `#${attempt.n} ${attempt.method}@${(attempt.elapsedMs / 1000).toFixed(1)}s`)
    .join(' → ');
  const attemptText = attempts.length
    ? `尝试 ${attempts.length} 次（${formatMethodCounts(evidence)}${lastAttempts ? `；最近=${lastAttempts}` : ''}）`
    : '未产生点击尝试';
  const dialogs = evidence.dialogs?.length ? `；当前 alertdialog=${JSON.stringify(evidence.dialogs)}` : '';
  if (!evidence.dismissed) {
    return `启动恢复弹窗：检测到但**未关闭**（matchedBy=${evidence.matchedBy}，${attemptText}，`
      + `耗时 ${(evidence.waitedMs / 1000).toFixed(1)}s${text}${dialogs}）`;
  }
  return `启动恢复弹窗：已关闭（matchedBy=${evidence.matchedBy}，${attemptText}，`
    + `耗时 ${(evidence.waitedMs / 1000).toFixed(1)}s${text}）`;
}

/** 合并多次 `dismissStartupResumeDialog()` 的结果（每个检查前复检时用）。 */
export function mergeResumeDialogEvidence(target, next) {
  if (!next) return target;
  const merged = target ?? emptyEvidence();
  merged.detected = merged.detected || next.detected === true;
  merged.dismissed = merged.dismissed || next.dismissed === true;
  merged.matchedBy = merged.matchedBy ?? next.matchedBy ?? null;
  merged.text = merged.text ?? next.text ?? null;
  merged.method = next.method ?? merged.method;
  for (const [method, count] of Object.entries(next.methodCounts ?? {})) {
    merged.methodCounts[method] = (merged.methodCounts[method] ?? 0) + count;
  }
  merged.clicks += next.clicks ?? 0;
  merged.attempts = [...merged.attempts, ...(next.attempts ?? [])].slice(-120);
  merged.dialogs = next.dialogs?.length ? next.dialogs : merged.dialogs;
  merged.candidates = next.candidates ?? merged.candidates;
  merged.appearanceTimedOut = merged.appearanceTimedOut || next.appearanceTimedOut === true;
  merged.previouslyHandled = merged.previouslyHandled || next.previouslyHandled === true;
  merged.appearanceWaitCapMs = next.appearanceWaitCapMs ?? merged.appearanceWaitCapMs;
  merged.evaluateErrors += next.evaluateErrors ?? 0;
  merged.waitedMs += next.waitedMs ?? 0;
  return merged;
}
