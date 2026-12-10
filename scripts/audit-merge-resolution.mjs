#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_MIN_LINES = 5;
const DEFAULT_LOSS_RATIO = 0.3;
const SAMPLE_LIMIT = 4;

const GENERATED_ARTIFACT_PATTERNS = [
  { re: /(^|\/)pnpm-lock\.yaml$/, hint: '用 `pnpm install` 依 workspace 重新生成，不要手解。' },
  { re: /(^|\/)drizzle\/meta\/.*\.json$/, hint: '从 schema 源重新生成（`pnpm --filter desktop db:generate`），不要手解。' },
  { re: /(^|\/)docs\/legal\/notices\/.*\.(txt|json)$/, hint: '由 `scripts/generate-third-party-notices.mjs` 再生。' },
];

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.zip', '.gz', '.tgz', '.tar', '.7z', '.dmg', '.exe', '.dll', '.node', '.wasm',
  '.pdf', '.mp3', '.mp4', '.mov', '.sqlite', '.db',
]);

export function normalizeText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

export function significantLines(text) {
  return normalizeText(text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function lineSet(text) {
  return new Set(significantLines(text));
}

export function tokenMultiset(text) {
  const counts = new Map();
  for (const line of significantLines(text)) {
    for (const token of line.split(/[^A-Za-z0-9_$./-]+/)) {
      if (!token) continue;
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * 判断缺失的行是否只是"重排"而没丢信息。
 *
 * 算法：把缺失行的 token 逐个数一下，看有多少在结果里**仍按足够次数**存在。
 * 如果缺失部分涉及的 token 基本都还在，说明只是拆行 / 并行 / 移动位置 → reformatted。
 *
 * @returns {{reformatted: boolean, lostTokens: number, totalTokens: number}}
 */
export function classifyMissingTokens(missingLines, resultTokens) {
  const remaining = new Map(resultTokens);
  let lostTokens = 0;
  let totalTokens = 0;
  for (const line of missingLines) {
    for (const token of line.split(/[^A-Za-z0-9_$./-]+/)) {
      if (!token) continue;
      totalTokens++;
      const key = token;
      const have = remaining.get(key) ?? 0;
      if (have > 0) remaining.set(key, have - 1);
      else lostTokens++;
    }
  }
  return { reformatted: totalTokens > 0 && lostTokens / totalTokens < 0.5, lostTokens, totalTokens };
}

export function classifyFile({ base, ours, theirs, result }) {
  const has = (v) => v != null;
  if (!has(result)) {
    return has(base) || has(ours) || has(theirs) ? 'dropped-by-result' : null;
  }
  if (!has(base)) {
    if (!has(ours) && !has(theirs)) return 'added-by-result';
    if (has(ours) && !has(theirs)) return ours === result ? 'additive-ours' : 'hand-merged';
    if (has(theirs) && !has(ours)) return theirs === result ? 'additive-theirs' : 'hand-merged';
    if (ours === result && theirs !== result) return 'took-ours';
    if (theirs === result && ours !== result) return 'took-theirs';
    return ours === theirs && ours === result ? 'identical' : 'hand-merged';
  }
  const oursChanged = ours !== base;
  const theirsChanged = theirs !== base;
  if (!oursChanged && !theirsChanged) return result === base ? 'identical' : 'added-by-result';
  if (oursChanged && !theirsChanged) return result === ours ? 'additive-ours' : 'hand-merged';
  if (theirsChanged && !oursChanged) return result === theirs ? 'additive-theirs' : 'hand-merged';
  if (ours === theirs) return result === ours ? 'identical' : 'hand-merged';
  if (result === ours) return 'took-ours';
  if (result === theirs) return 'took-theirs';
  return 'hand-merged';
}

export function lostFromResult({ base, side, other, result }) {
  if (result != null) return false;
  if (side == null) return false;
  if (other == null && base != null) return false;
  return true;
}

export function contentKey(text) {
  if (text == null) return null;
  return normalizeText(text).trim();
}

export function renameKey(filePath) {
  return filePath.replace(/(^|\/)\d+_/g, '$1');
}

/**
 * 比较一侧相对基点的**新增行**有多少在结果里找不到。
 *
 * @returns {null | {addedLines: number, missingLines: number, missingRatio: number,
 *                   lostTokens: number, totalTokens: number, reformatted: boolean,
 *                   samples: string[]}}
 *   `null` 表示无需报告（没有新增、缺失太少、或判定为纯重排）。
 */
export function compareAdditions({
  baseText,
  sideText,
  resultText,
  minLines = DEFAULT_MIN_LINES,
  lossRatio = DEFAULT_LOSS_RATIO,
}) {
  if (sideText == null || resultText == null) return null;
  const baseLines = lineSet(baseText ?? '');
  const sideLines = significantLines(sideText);
  const added = sideLines.filter((line) => !baseLines.has(line));
  if (added.length === 0) return null;

  const resultLines = lineSet(resultText);
  const missing = added.filter((line) => !resultLines.has(line));
  if (missing.length < minLines) return null;

  const { reformatted, lostTokens, totalTokens } = classifyMissingTokens(missing, tokenMultiset(resultText));
  const missingRatio = missing.length / added.length;
  if (reformatted && missingRatio < 0.8) {
    return { addedLines: added.length, missingLines: missing.length, missingRatio, lostTokens, totalTokens, reformatted: true, samples: [] };
  }
  if (lostTokens / Math.max(totalTokens, 1) < lossRatio) {
    return { addedLines: added.length, missingLines: missing.length, missingRatio, lostTokens, totalTokens, reformatted: true, samples: [] };
  }
  return {
    addedLines: added.length,
    missingLines: missing.length,
    missingRatio,
    lostTokens,
    totalTokens,
    reformatted: false,
    samples: missing.slice(0, SAMPLE_LIMIT).map((line) => line.slice(0, 110)),
  };
}

export function generatedArtifactHint(filePath) {
  for (const { re, hint } of GENERATED_ARTIFACT_PATTERNS) {
    if (re.test(filePath)) return hint;
  }
  return null;
}

export function isGeneratedArtifact(filePath) {
  return generatedArtifactHint(filePath) !== null;
}

export function isBinaryPath(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function createGit(root) {
  const run = (args, options = {}) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30, ...options }).toString();

  return {
    revParse(ref) {
      try {
        return run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() || null;
      } catch {
        return null;
      }
    },
    mergeBase(a, b) {
      try {
        return run(['merge-base', a, b]).trim() || null;
      } catch {
        return null;
      }
    },
    tree(ref) {
      const out = run(['ls-tree', '-r', '-z', '--full-tree', ref]);
      return parseTreeListing(out);
    },
    index() {
      const out = run(['ls-files', '-s', '-z']);
      return parseIndexListing(out);
    },
    blobs(shas) {
      return readBlobTexts(root, shas);
    },
    worktreeTexts(paths) {
      const map = new Map();
      for (const rel of paths) {
        try {
          const buf = fs.readFileSync(path.join(root, rel));
          map.set(rel, buf.includes(0) ? null : buf.toString('utf8'));
        } catch {
          map.set(rel, null);
        }
      }
      return map;
    },
    worktreePaths(paths) {
      const map = new Map();
      for (const rel of paths) {
        try {
          if (fs.statSync(path.join(root, rel)).isFile()) map.set(rel, 'worktree');
        } catch {
        }
      }
      return map;
    },
    firstParent(ref) {
      try {
        return run(['rev-parse', `${ref}^1`]).trim() || null;
      } catch {
        return null;
      }
    },
    secondParent(ref) {
      try {
        return run(['rev-parse', `${ref}^2`]).trim() || null;
      } catch {
        return null;
      }
    },
    isMergeCommit(ref) {
      try {
        return run(['rev-list', '--parents', '-n', '1', ref]).trim().split(/\s+/).length > 2;
      } catch {
        return false;
      }
    },
    mergeHead() {
      try {
        return run(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).trim() || null;
      } catch {
        return null;
      }
    },
    shortSha(ref) {
      try {
        return run(['rev-parse', '--short', ref]).trim();
      } catch {
        return ref;
      }
    },
  };
}

export function parseTreeListing(out) {
  const map = new Map();
  for (const record of out.split('\0')) {
    if (!record) continue;
    const match = record.match(/^\d+ blob ([0-9a-f]+)\t(.*)$/s);
    if (match) map.set(match[2], match[1]);
  }
  return map;
}

export function parseIndexListing(out) {
  const map = new Map();
  const unmerged = new Set();
  for (const record of out.split('\0')) {
    if (!record) continue;
    const match = record.match(/^\d+ ([0-9a-f]+) (\d)\t(.*)$/s);
    if (!match) continue;
    const [, sha, stage, filePath] = match;
    if (stage === '0') map.set(filePath, sha);
    else unmerged.add(filePath);
  }
  return { map, unmerged: [...unmerged].sort() };
}

function readBlobTexts(cwd, shas) {
  const unique = [...new Set(shas.filter(Boolean))];
  const result = new Map();
  const CHUNK = 400;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const out = execFileSync('git', ['cat-file', '--batch'], {
      cwd,
      input: `${chunk.join('\n')}\n`,
      maxBuffer: 1 << 30,
    });
    let pos = 0;
    while (pos < out.length) {
      const nl = out.indexOf(0x0a, pos);
      if (nl < 0) break;
      const header = out.toString('utf8', pos, nl);
      const parts = header.split(' ');
      if (parts.length < 3) {
        pos = nl + 1;
        continue;
      }
      const [, type, sizeText] = parts;
      const size = Number(sizeText);
      const start = nl + 1;
      const end = start + size;
      if (type === 'blob') {
        const buf = out.subarray(start, end);
        result.set(parts[0], buf.includes(0) ? null : buf.toString('utf8'));
      } else {
        result.set(parts[0], null);
      }
      pos = end + 1;
    }
  }
  return result;
}

/**
 * 执行审计。所有 git 访问经由 `git` 适配对象注入，便于用内存 fixture 单测。
 *
 * @param {object} options
 * @param {object} options.git            createGit(root) 的产物（或等价 fake）
 * @param {string} options.base           merge-base ref
 * @param {string} options.ours           产品线侧 ref
 * @param {string} options.theirs         上游侧 ref
 * @param {'index'|'worktree'|string} options.result  `index` / `worktree` / 任意 ref
 * @param {number} [options.minLines]
 * @param {number} [options.lossRatio]
 * @param {string[]} [options.allow]      容忍的路径/目录前缀（逐条记账）
 */
export function audit({
  git,
  base,
  ours,
  theirs,
  result,
  minLines = DEFAULT_MIN_LINES,
  lossRatio = DEFAULT_LOSS_RATIO,
  allow = [],
}) {
  const baseTree = git.tree(base);
  const oursTree = git.tree(ours);
  const theirsTree = git.tree(theirs);

  let resultTree;
  let unmergedPaths = [];
  let resultLabel;
  let resultIsWorktree = false;
  if (result === 'index') {
    const idx = git.index();
    resultTree = idx.map;
    unmergedPaths = idx.unmerged;
    resultLabel = 'index（commit 将包含的内容）';
  } else if (result === 'worktree') {
    const all = new Set([...baseTree.keys(), ...oursTree.keys(), ...theirsTree.keys()]);
    resultTree = git.worktreePaths([...all]);
    resultIsWorktree = true;
    resultLabel = 'worktree（含未 stage 的改动）';
  } else {
    resultTree = git.tree(result);
    resultLabel = result;
  }

  const allPaths = [...new Set([
    ...baseTree.keys(), ...oursTree.keys(), ...theirsTree.keys(), ...resultTree.keys(),
  ])].sort();

  const allowed = (p) => allow.some((prefix) => p === prefix || p.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));

  const byStatus = new Map();
  const droppedUpstream = [];
  const droppedOurs = [];
  const generatedHits = [];
  const reviewItems = [];
  const conflictMarkers = [];

  const suspects = [];
  for (const filePath of allPaths) {
    const info = {
      base: baseTree.get(filePath) ?? null,
      ours: oursTree.get(filePath) ?? null,
      theirs: theirsTree.get(filePath) ?? null,
      result: resultTree.get(filePath) ?? null,
    };
    const status = classifyFile(info);
    if (!status || status === 'identical') continue;
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
    if (allowed(filePath)) continue;
    suspects.push({ filePath, info, status });
  }

  const worktreeTexts = resultIsWorktree
    ? git.worktreeTexts(suspects.map((s) => s.filePath))
    : null;

  const resultShas = resultIsWorktree ? null : new Set(resultTree.values());
  const keptElsewhereBySha = (sha) => Boolean(resultShas && sha && resultShas.has(sha));

  const droppedForRename = suspects.filter((s) => s.status === 'dropped-by-result');
  const addedForRename = suspects.filter((s) => s.status === 'added-by-result');
  const renameProbeShas = [];
  if (!resultIsWorktree) {
    for (const s of addedForRename) if (!isBinaryPath(s.filePath)) renameProbeShas.push(s.info.result);
    for (const s of droppedForRename) {
      if (isBinaryPath(s.filePath)) continue;
      if (s.info.ours) renameProbeShas.push(s.info.ours);
      if (s.info.theirs) renameProbeShas.push(s.info.theirs);
    }
  }
  const renameTexts = renameProbeShas.length > 0 ? git.blobs(renameProbeShas) : new Map();
  const resultContentKeys = new Set(
    addedForRename.map((s) => contentKey(renameTexts.get(s.info.result))).filter(Boolean),
  );
  const addedRenameKeys = new Set(addedForRename.map((s) => renameKey(s.filePath)));
  const keptElsewhereByContent = (sha) => {
    const key = contentKey(sha ? renameTexts.get(sha) : null);
    return Boolean(key && resultContentKeys.has(key));
  };

  const shas = [];
  for (const { filePath, info, status } of suspects) {
    if (status !== 'hand-merged' && status !== 'took-ours' && status !== 'took-theirs') continue;
    if (isBinaryPath(filePath)) continue;
    if (isGeneratedArtifact(filePath)) continue;
    if (!resultIsWorktree) shas.push(info.result);
    if (status === 'hand-merged' || status === 'took-theirs') shas.push(info.ours);
    if (status === 'hand-merged' || status === 'took-ours') shas.push(info.theirs);
    shas.push(info.base);
  }
  const texts = shas.length > 0 ? git.blobs(shas) : new Map();
  const textOfSha = (sha) => (sha ? (texts.get(sha) ?? null) : null);

  for (const { filePath, info, status } of suspects) {
    if (status === 'dropped-by-result') {
      if (addedRenameKeys.has(renameKey(filePath))) {
        reviewItems.push({ path: filePath, status: 'moved' });
        continue;
      }
      const moved = (sha) => keptElsewhereBySha(sha) || keptElsewhereByContent(sha);
      if (lostFromResult({ base: info.base, side: info.theirs, other: info.ours, result: info.result }) && !moved(info.theirs)) {
        droppedUpstream.push({ path: filePath, kind: 'file-removed', side: 'upstream' });
      }
      if (lostFromResult({ base: info.base, side: info.ours, other: info.theirs, result: info.result }) && !moved(info.ours)) {
        droppedOurs.push({ path: filePath, kind: 'file-removed', side: 'ours' });
      }
      continue;
    }

    const hint = generatedArtifactHint(filePath);
    const bothMoved = info.ours !== info.base && info.theirs !== info.base;
    if (hint && (status === 'hand-merged' || status === 'took-ours' || status === 'took-theirs')) {
      generatedHits.push({ path: filePath, status, hint });
    }
    if (bothMoved && (status === 'took-ours' || status === 'took-theirs')) {
      reviewItems.push({ path: filePath, status });
    }

    const sidesToCheck = [];
    if (status === 'took-ours') sidesToCheck.push('theirs');
    if (status === 'took-theirs') sidesToCheck.push('ours');
    if (status === 'hand-merged') sidesToCheck.push('theirs', 'ours');
    if (sidesToCheck.length === 0) continue;
    if (isBinaryPath(filePath)) continue;
    if (isGeneratedArtifact(filePath)) continue;

    const resultText = resultIsWorktree
      ? (worktreeTexts.get(filePath) ?? null)
      : textOfSha(info.result);

    if (resultText != null) {
      const lines = normalizeText(resultText).split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (/^(<{7} |>{7} |>={7}$)/.test(lines[i])) {
          conflictMarkers.push({ path: filePath, line: i + 1, marker: lines[i].slice(0, 7) });
        }
      }
    }

    for (const side of sidesToCheck) {
      const label = side === 'theirs' ? 'upstream' : 'ours';
      const cmp = compareAdditions({
        baseText: textOfSha(info.base),
        sideText: textOfSha(info[side]),
        resultText,
        minLines,
        lossRatio,
      });
      if (!cmp || cmp.reformatted) continue;
      const row = { path: filePath, kind: 'lines-missing', side: label, status, ...cmp };
      (label === 'upstream' ? droppedUpstream : droppedOurs).push(row);
    }
  }

  return {
    base, ours, theirs, resultLabel,
    counts: {
      paths: allPaths.length,
      ...Object.fromEntries([...byStatus.entries()].map(([k, v]) => [k, v])),
    },
    unmergedPaths,
    conflictMarkers,
    droppedUpstream,
    droppedOurs,
    generatedHits,
    reviewItems,
  };
}

export function summarize(result) {
  const blockers = result.unmergedPaths.length + result.conflictMarkers.length;
  const dropped = result.droppedUpstream.length + result.droppedOurs.length;
  return {
    blockers,
    dropped,
    review: result.reviewItems.length,
    generated: result.generatedHits.length,
    fail: blockers > 0 || dropped > 0,
  };
}

export function formatReport(result, { maxFindings = 20 } = {}) {
  const lines = [];
  const push = (s = '') => lines.push(s);
  push('merge-resolution audit');
  push(`  base   = ${result.base}`);
  push(`  ours   = ${result.ours}  (产品线侧)`);
  push(`  theirs = ${result.theirs}  (上游侧)`);
  push(`  result = ${result.resultLabel}`);
  push('');

  const { blockers, dropped, review, generated } = summarize(result);

  if (blockers > 0) {
    push('BLOCKER —— 必须修完再提交');
    for (const p of result.unmergedPaths) push(`  ✗ 未解决冲突: ${p}`);
    for (const m of result.conflictMarkers.slice(0, maxFindings)) {
      push(`  ✗ 冲突标记残留: ${m.path}:${m.line}  ${m.marker}`);
    }
    push('');
  }

  if (dropped > 0) {
    push('DROPPED —— 一侧实质新增的内容在结果里缺失（这类丢失不会出现在 Git 冲突清单里）');
    const show = (rows, label) => {
      for (const row of rows.slice(0, maxFindings)) {
        if (row.kind === 'file-removed') {
          push(`  ✗ [${label}] 整个文件被丢: ${row.path}`);
        } else {
          const pct = Math.round(row.missingRatio * 100);
          push(`  ✗ [${label}] ${row.path}  ${row.missingLines}/${row.addedLines} 新增行缺失 (${pct}%, 丢失 token ${row.lostTokens}/${row.totalTokens})`);
          for (const s of row.samples) push(`        ${s}`);
        }
      }
      if (rows.length > maxFindings) push(`  … 另有 ${rows.length - maxFindings} 条`);
    };
    show(result.droppedUpstream, 'upstream');
    show(result.droppedOurs, 'ours');
    push('');
  }

  if (review > 0) {
    push('REVIEW —— 两侧都改过而结果整体等于其中一侧，或疑似搬迁，需人工确认是否丢了另一侧');
    for (const item of result.reviewItems.slice(0, maxFindings)) {
      if (item.status === 'moved') {
        push(`  ! ${item.path}  （疑似按编号顺移，确认内容真的是同一份）`);
      } else {
        const taken = item.status === 'took-ours' ? 'ours' : 'theirs';
        push(`  ! ${item.path}  == ${taken}`);
      }
    }
    if (result.reviewItems.length > maxFindings) push(`  … 另有 ${result.reviewItems.length - maxFindings} 条`);
    push('');
  }

  if (generated > 0) {
    push('GENERATED —— 这些文件是生成物，请确认是从源再生而不是手工解决（不阻断）');
    const byHint = new Map();
    for (const item of result.generatedHits) {
      if (!byHint.has(item.hint)) byHint.set(item.hint, []);
      byHint.get(item.hint).push(item.path);
    }
    for (const [hint, paths] of byHint) {
      push(`  ⚠ ${paths.length} 个文件：${hint}`);
      for (const p of paths.slice(0, 3)) push(`      ${p}`);
      if (paths.length > 3) push(`      … 另有 ${paths.length - 3} 个`);
    }
    push('');
  }

  push('SUMMARY');
  const c = result.counts;
  push(`  paths=${c.paths}  hand-merged=${c['hand-merged'] ?? 0}  took-ours=${c['took-ours'] ?? 0}  took-theirs=${c['took-theirs'] ?? 0}`);
  push(`  additive-ours=${c['additive-ours'] ?? 0}  additive-theirs=${c['additive-theirs'] ?? 0}  dropped-by-result=${c['dropped-by-result'] ?? 0}  added-by-result=${c['added-by-result'] ?? 0}`);
  push(`  blockers=${blockers}  dropped=${dropped}  review=${review}  generated=${generated}`);
  push(`  verdict: ${blockers > 0 || dropped > 0 ? 'FAIL' : review > 0 || generated > 0 ? 'PASS (有待确认项)' : 'PASS'}`);
  return lines.join('\n');
}

export function parseArgs(argv) {
  const options = {
    base: null, ours: null, theirs: null, result: null,
    minLines: DEFAULT_MIN_LINES, lossRatio: DEFAULT_LOSS_RATIO,
    allow: [], json: false, maxFindings: 20,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} 需要一个值`);
      return value;
    };
    if (arg === '--base') options.base = next();
    else if (arg === '--ours') options.ours = next();
    else if (arg === '--theirs') options.theirs = next();
    else if (arg === '--result') options.result = next();
    else if (arg === '--merge-commit') options.result = next();
    else if (arg === '--worktree') options.result = 'worktree';
    else if (arg === '--min-lines') options.minLines = Number(next());
    else if (arg === '--loss-ratio') options.lossRatio = Number(next());
    else if (arg === '--allow') options.allow.push(next());
    else if (arg === '--max-findings') options.maxFindings = Number(next());
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  return options;
}

export function resolveRange(git, options) {
  const mergeHead = options.theirs ? null : git.mergeHead();

  if (options.result && options.result !== 'index' && options.result !== 'worktree') {
    const commit = git.revParse(options.result);
    if (!commit) throw new Error(`--result 指向的 ref 不存在: ${options.result}`);
    if (!git.isMergeCommit(commit)) {
      throw new Error(`--result ${options.result} 不是 merge commit，请显式给出 --base/--ours/--theirs`);
    }
    const ours = options.ours ?? git.firstParent(commit);
    const theirs = options.theirs ?? git.secondParent(commit);
    const base = options.base ?? git.mergeBase(ours, theirs);
    return { base, ours, theirs, result: commit };
  }

  if (mergeHead) {
    const ours = options.ours ?? 'HEAD';
    const theirs = options.theirs ?? mergeHead;
    const base = options.base ?? git.mergeBase(ours, theirs);
    return { base, ours, theirs, result: options.result ?? 'index' };
  }

  const theirs = options.theirs ?? 'origin/main';
  const ours = options.ours ?? 'HEAD';
  const base = options.base ?? git.mergeBase(ours, theirs);
  return { base, ours, theirs, result: options.result ?? 'ours-commit' };
}

export function main(argv = process.argv.slice(2), { root: rootOverride } = {}) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`[merge-audit] ${error.message}`);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const root = rootOverride ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const git = createGit(root);

  let range;
  try {
    range = resolveRange(git, options);
    if (!range.base || !range.ours || !range.theirs) {
      throw new Error('无法确定 base / ours / theirs，请用 --base/--ours/--theirs 显式指定');
    }
    if (range.result === 'ours-commit' || range.result === null) {
      range.result = options.result ?? range.ours;
    }
    const result = audit({
      git,
      base: range.base,
      ours: range.ours,
      theirs: range.theirs,
      result: range.result,
      minLines: options.minLines,
      lossRatio: options.lossRatio,
      allow: options.allow,
    });
    if (options.json) {
      console.log(JSON.stringify({ ...result, summary: summarize(result) }, null, 2));
    } else {
      console.log(formatReport(result, { maxFindings: options.maxFindings }));
    }
    return summarize(result).fail ? 1 : 0;
  } catch (error) {
    console.error(`[merge-audit] ${error.message}`);
    return 2;
  }
}

const USAGE = `merge-resolution audit —— 审计上游同步 merge 的解决结果，抓静默丢失

用法:
  node scripts/audit-merge-resolution.mjs [options]

自动推断（默认）:
  merge 进行中   base=merge-base(HEAD,MERGE_HEAD) ours=HEAD theirs=MERGE_HEAD result=index
  --merge-commit <ref>  base=merge-base(ref^1,ref^2) ours=ref^1 theirs=ref^2 result=ref

选项:
  --base <ref>           冲突基点（默认 merge-base）
  --ours <ref>           产品线侧（默认 HEAD）
  --theirs <ref>         上游侧（默认 MERGE_HEAD / origin/main）
  --result <ref>         merge 结果；或 --worktree 审工作区、默认 index
  --worktree             审计工作区实际文件（含未 stage 的手工修复）
  --merge-commit <ref>   审计已提交的 merge commit
  --min-lines <n>        触发报告的最少缺失行数（默认 ${DEFAULT_MIN_LINES}）
  --loss-ratio <0..1>    判定丢失的 token 占比阈值（默认 ${DEFAULT_LOSS_RATIO}）
  --allow <path>         容忍该路径/目录前缀，可重复（逐个记账）
  --max-findings <n>     每类最多展示条数（默认 20）
  --json                 输出 JSON
  -h, --help             显示本帮助

退出码: 0 通过 / 1 有 BLOCKER 或 DROPPED / 2 用法或仓库状态错误`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
