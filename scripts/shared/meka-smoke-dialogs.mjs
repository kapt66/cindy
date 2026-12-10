const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RESUME_DIALOG_KNOWN_TITLES = ['继续上次中断的任务', 'Resume interrupted sessions'];
const RESUME_DIALOG_CANCEL_TEXTS = ['暂不继续', 'Not now'];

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

const HANDLED_MARKER_EXPR = `(() => window.__mekaSmokeResumeDialogHandled === true)()`;
const HANDLED_MARKER_SET_EXPR = `(() => { window.__mekaSmokeResumeDialogHandled = true; return true; })()`;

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
    method: null,
    methodCounts: { 'cdp-mouse': 0, 'js-click': 0 },
    clicks: 0,
    text: null,
    dialogs: [],
    candidates: null,
    attempts: [],
    appearanceTimedOut: false,
    previouslyHandled: false,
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
      evidence.evaluateErrors += 1;
      return undefined;
    }
  };

  try {
    evidence.candidates = await session.evaluate(CANDIDATES_EXPR);
  } catch {
    evidence.candidates = { supported: false, error: 'evaluate-failed' };
  }
  const candidates = evidence.candidates ?? { supported: false };
  if (candidates.supported === true && candidates.count === 0) {
    return { ...evidence, waitedMs: Date.now() - startedAt };
  }
  if (appearWaitMs > 0) {
    try {
      evidence.previouslyHandled = (await session.evaluate(HANDLED_MARKER_EXPR)) === true;
    } catch {
      evidence.previouslyHandled = false;
    }
  }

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
    await session.evaluate(HANDLED_MARKER_SET_EXPR).catch(() => false);
  }
  return { ...evidence, waitedMs: Date.now() - startedAt };
}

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
