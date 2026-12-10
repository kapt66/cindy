import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  classifyFile,
  classifyMissingTokens,
  compareAdditions,
  contentKey,
  generatedArtifactHint,
  isBinaryPath,
  lostFromResult,
  significantLines,
  tokenMultiset,
  parseTreeListing,
  parseIndexListing,
  createGit,
  audit,
  summarize,
  formatReport,
  parseArgs,
  main,
} from '../audit-merge-resolution.mjs';

test('classifyFile: additive 与 identical 不产生噪声', () => {
  assert.equal(classifyFile({ base: 'b', ours: 'o', theirs: 'b', result: 'o' }), 'additive-ours');
  assert.equal(classifyFile({ base: 'b', ours: 'b', theirs: 't', result: 't' }), 'additive-theirs');
  assert.equal(classifyFile({ base: 'b', ours: 'b', theirs: 'b', result: 'b' }), 'identical');
  assert.equal(classifyFile({ base: null, ours: null, theirs: 't', result: 't' }), 'additive-theirs');
  assert.equal(classifyFile({ base: null, ours: 'o', theirs: null, result: 'o' }), 'additive-ours');
});

test('classifyFile: 两侧都动过时区分 hand-merged 与 took-one-side', () => {
  assert.equal(classifyFile({ base: 'b', ours: 'o', theirs: 't', result: 'm' }), 'hand-merged');
  assert.equal(classifyFile({ base: 'b', ours: 'o', theirs: 't', result: 'o' }), 'took-ours');
  assert.equal(classifyFile({ base: 'b', ours: 'o', theirs: 't', result: 't' }), 'took-theirs');
  assert.equal(classifyFile({ base: 'b', ours: 's', theirs: 's', result: 's' }), 'identical');
});

test('classifyFile: 结果里缺失文件被识别（整份能力被丢的形态）', () => {
  assert.equal(classifyFile({ base: null, ours: null, theirs: 't', result: null }), 'dropped-by-result');
  assert.equal(classifyFile({ base: 'b', ours: 'b', theirs: 't2', result: null }), 'dropped-by-result');
  assert.equal(classifyFile({ base: null, ours: null, theirs: null, result: 'r' }), 'added-by-result');
  assert.equal(classifyFile({ base: null, ours: null, theirs: null, result: null }), null);
});

test('lostFromResult: 接受「对方删除」是正常操作，只有真丢自己东西才报', () => {
  assert.equal(
    lostFromResult({ base: 'b', side: 'o', other: null, result: null }),
    false,
    '对方也删了：接受删除，不该报成我们丢文件',
  );
  assert.equal(lostFromResult({ base: 'b', side: 'o', other: 't', result: 'r' }), false);
  assert.equal(lostFromResult({ base: 'b', side: null, other: 't', result: null }), false);
  assert.equal(
    lostFromResult({ base: null, side: 't', other: null, result: null }),
    true,
    '对方从未有过而我们丢了内容：应报告',
  );
  assert.equal(lostFromResult({ base: null, side: 'o', other: null, result: null }), true);
});

test('contentKey: 尾随换行差异不应被当成另一个文件', () => {
  assert.equal(contentKey('SELECT 1;'), contentKey('SELECT 1;\n'));
  assert.equal(contentKey('a\r\nb\r\n'), contentKey('a\nb\n'));
  assert.notEqual(contentKey('SELECT 1;'), contentKey('SELECT 2;'));
  assert.equal(contentKey(null), null);
});

test('compareAdditions: 真实丢失被抓到并给出样本', () => {
  const cmp = compareAdditions({
    baseText: 'function tomlString(v) {\n}\n',
    sideText: 'function tomlString(v) {\n}\nfunction smartRoutingHint(routes) {\n  return routes.map(route => route.catalogModel).join(", ");\n}\nexport function resolveCodexSubagentRoutingProfile(settings) {\n  return settings.mode;\n}\n',
    resultText: 'function tomlString(v) {\n}\n',
    minLines: 3,
    lossRatio: 0.3,
  });
  assert.ok(cmp, '应报告缺失');
  assert.equal(cmp.reformatted, false);
  assert.ok(cmp.missingLines >= 4);
  assert.ok(cmp.samples.length > 0);
  assert.ok(cmp.samples.length <= 4);
});

test('compareAdditions: 纯重排 / 拆行不算丢失（降噪的关键）', () => {
  const cmp = compareAdditions({
    baseText: 'const x = 1;\n',
    sideText: 'const x = 1;\nrunMediaResult({\n  raw,\n  allowedHosts,\n  assertActive,\n});\n',
    resultText: 'const x = 1;\nrunMediaResult({ raw, allowedHosts, assertActive });\n',
    minLines: 3,
    lossRatio: 0.3,
  });
  assert.ok(cmp, '应有中间结果');
  assert.equal(cmp.reformatted, true, 'token 未丢 → 判定为重排');
  assert.deepEqual(cmp.samples, []);
});

test('compareAdditions: 低于阈值不报，避免少量重写淹没信号', () => {
  assert.equal(
    compareAdditions({ baseText: '', sideText: 'a\nb\n', resultText: 'a\nb\n', minLines: 5 }),
    null,
    '新增少于 minLines 时不报',
  );
  const wide = Array.from({ length: 40 }, (_, i) => `keep me ${i} unique_marker_${i}`).join('\n');
  const cmp = compareAdditions({
    baseText: '',
    sideText: `${wide}\ngone_marker_alpha gone_marker_beta\n`,
    resultText: `${wide}\n`,
    minLines: 3,
    lossRatio: 0.3,
  });
  assert.equal(cmp, null, '低于 lossRatio 不报');
});

test('classifyMissingTokens / tokenMultiset: 只按余量消费 token', () => {
  const tokens = tokenMultiset('alpha beta');
  assert.equal(tokens.get('alpha'), 1);
  assert.equal(tokens.get('beta'), 1);
  const verdict = classifyMissingTokens(['alpha beta', 'alpha'], tokens);
  assert.ok(verdict.totalTokens > 0);
  assert.equal(verdict.lostTokens, 1);
});

test('significantLines: trim 后丢弃空行，CRLF 归一化', () => {
  assert.deepEqual(significantLines('a\r\n\r\n  b  \n'), ['a', 'b']);
});

test('generatedArtifactHint / isBinaryPath: 生成物与二进制识别', () => {
  assert.ok(generatedArtifactHint('pnpm-lock.yaml'));
  assert.ok(generatedArtifactHint('apps/desktop/drizzle/meta/0093_snapshot.json'));
  assert.equal(generatedArtifactHint('apps/desktop/src/main/index.ts'), null);
  assert.equal(isBinaryPath('docs/a/b.png'), true);
  assert.equal(isBinaryPath('src/main/index.ts'), false);
});

test('parseTreeListing / parseIndexListing: 解析并保留未解决路径', () => {
  const tree = parseTreeListing(
    ['100644 blob aaa\tfoo.ts', '100755 blob bbb\tscripts/x.mjs', ''].join('\0'),
  );
  assert.equal(tree.get('foo.ts'), 'aaa');
  assert.equal(tree.get('scripts/x.mjs'), 'bbb');
  assert.equal(tree.size, 2);

  const idx = parseIndexListing([
    '100644 aaa111 0\tclean.ts\0',
    '100644 bbb222 1\tconflict.ts\0',
    '100644 ccc333 2\tconflict.ts\0',
    '100644 ddd444 3\tconflict.ts\0',
  ].join(''));
  assert.equal(idx.map.get('clean.ts'), 'aaa111');
  assert.equal(idx.map.has('conflict.ts'), false);
  assert.deepEqual(idx.unmerged, ['conflict.ts']);
});

test('parseArgs: 未知参数报错，--allow 可重复', () => {
  const options = parseArgs(['--worktree', '--allow', 'docs/', '--allow', 'a/b.ts']);
  assert.equal(options.result, 'worktree');
  assert.deepEqual(options.allow, ['docs/', 'a/b.ts']);
  assert.throws(() => parseArgs(['--nope']), /未知参数/);
});

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-merge-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  return { dir, git };
}

const write = (dir, rel, text) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};

function syncMerge(t, { baseFiles, oursFiles, theirsFiles, resolve, stage = true }) {
  const { dir, git } = makeRepo(t);
  const commitAll = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  for (const [rel, text] of Object.entries(baseFiles)) write(dir, rel, text);
  const base = commitAll('base');

  for (const [rel, text] of Object.entries(oursFiles)) write(dir, rel, text);
  const ours = commitAll('ours');

  git('checkout', '-q', '-b', 'upstream', base);
  for (const [rel, text] of Object.entries(theirsFiles)) write(dir, rel, text);
  const theirs = commitAll('theirs');

  git('checkout', '-q', 'main');
  try {
    git('merge', '--no-commit', '--no-ff', 'upstream');
  } catch {
  }
  resolve({ dir, git, base, ours, theirs });
  if (stage) git('add', '-A');

  return { dir, git, base, ours, theirs };
}

const auditAt = (dir, range, extra = {}) =>
  audit({ git: createGit(dir), ...range, result: 'index', ...extra });

const SYNC_FIXTURE = {
  baseFiles: { 'A.txt': 'line1\n' },
  oursFiles: { 'A.txt': 'line1\nours\n', 'M.txt': 'meka only\n' },
  theirsFiles: { 'A.txt': 'line1\ntheirs\n', 'U.txt': 'upstream only\n' },
};

test('端到端: 正常三方解决 → PASS，无 dropped / 无 REVIEW', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: ({ dir }) => write(dir, 'A.txt', 'line1\nours\ntheirs\n'),
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  const summary = summarize(result);
  assert.equal(summary.dropped, 0, '不应报告丢失');
  assert.equal(summary.blockers, 0);
  assert.equal(summary.fail, false);
  assert.match(formatReport(result), /verdict: PASS/);
});

test('端到端: 上游新增的整个文件被丢 → DROPPED + exit 1（本次 hook-control 事故的形态）', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: ({ dir }) => {
      write(dir, 'A.txt', 'line1\nours\ntheirs\n');
      fs.rmSync(path.join(dir, 'U.txt'));
    },
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  const summary = summarize(result);
  assert.equal(summary.dropped, 1);
  assert.equal(summary.fail, true);
  assert.equal(result.droppedUpstream[0].path, 'U.txt');
  assert.equal(result.droppedUpstream[0].kind, 'file-removed');

  t.mock.method(console, 'log', () => {});
  assert.equal(main([], { root: ctx.dir }), 1, '有 DROPPED 时退出码必须为 1');
});

test('端到端: 整体取了我们这一侧、上游新增行丢失 → REVIEW + DROPPED', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: ({ dir }) => write(dir, 'A.txt', 'line1\nours\n'),
  });
  const result = auditAt(
    ctx.dir,
    { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs },
    { minLines: 1, lossRatio: 0.3 },
  );
  const summary = summarize(result);
  assert.ok(summary.review >= 1, 'A.txt 两侧都改过而结果等于 ours，应进 REVIEW');
  assert.equal(result.reviewItems[0].path, 'A.txt');
  assert.equal(result.reviewItems[0].status, 'took-ours');
  assert.equal(summary.dropped, 1, '上游新增的 theirs 行应被计为丢失');
  assert.equal(result.droppedUpstream[0].side, 'upstream');
});

test('端到端: 未解决冲突 → BLOCKER + exit 1', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: () => {},
    stage: false,
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  const summary = summarize(result);
  assert.ok(result.unmergedPaths.includes('A.txt'), '应报告未解决路径');
  assert.ok(summary.blockers > 0);
  assert.equal(summary.fail, true);
  assert.match(formatReport(result), /BLOCKER/);
});

test('端到端: 冲突标记残留会被抓到（即使已 stage）', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: ({ dir }) =>
      write(dir, 'A.txt', 'line1\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> upstream\n'),
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  assert.ok(result.conflictMarkers.some((m) => m.path === 'A.txt' && m.line === 2));
  assert.ok(summarize(result).blockers > 0);
});

test('端到端: 生成物被手解会被点名并要求再生', (t) => {
  const LOCK_BASE = 'lockfileVersion: 9\nimporters:\n  .: {}\n';
  const ctx = syncMerge(t, {
    baseFiles: { 'A.txt': 'line1\n', 'pnpm-lock.yaml': LOCK_BASE },
    oursFiles: { 'A.txt': 'line1\nours\n', 'pnpm-lock.yaml': `${LOCK_BASE}  .:\n    deps: meka\n` },
    theirsFiles: { 'A.txt': 'line1\ntheirs\n', 'pnpm-lock.yaml': `${LOCK_BASE}  .:\n    deps: upstream\n` },
    resolve: ({ dir }) => {
      write(dir, 'A.txt', 'line1\nours\ntheirs\n');
      write(dir, 'pnpm-lock.yaml', `${LOCK_BASE}  .:\n    deps: hand-merged\n`);
    },
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  const hit = result.generatedHits.find((g) => g.path === 'pnpm-lock.yaml');
  assert.ok(hit, '两侧都改过的 lockfile 被手解应被点名');
  assert.equal(hit.status, 'hand-merged');
  assert.match(hit.hint, /pnpm install/);
  assert.equal(summarize(result).fail, false, '生成物只提示，不阻断（编号顺移等合法第三值不应假红）');
  assert.equal(summarize(result).generated, 1);
  assert.equal(summarize(result).dropped, 0);
});

test('端到端: 内容搬到新路径（重命名）不算丢失', (t) => {
  const ctx = syncMerge(t, {
    baseFiles: { 'A.txt': 'line1\n' },
    oursFiles: { 'A.txt': 'line1\nours\n' },
    theirsFiles: { 'A.txt': 'line1\ntheirs\n', '0093_parched_switch.sql': 'ALTER TABLE t ADD c;\n' },
    resolve: ({ dir }) => {
      write(dir, 'A.txt', 'line1\nours\ntheirs\n');
      fs.rmSync(path.join(dir, '0093_parched_switch.sql'));
      write(dir, '0096_parched_switch.sql', 'ALTER TABLE t ADD c;\n');
    },
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  assert.equal(summarize(result).dropped, 0, '同内容换路径应识别为重命名，不算丢失');
});

test('端到端: 纯格式重排不算 DROPPED（低误报是工具可用的前提）', (t) => {
  const ctx = syncMerge(t, {
    baseFiles: { 'A.txt': 'const call = run({ raw, allowedHosts });\n' },
    oursFiles: { 'M.txt': 'meka\n' },
    theirsFiles: { 'A.txt': 'const call = run({\n  raw,\n  allowedHosts,\n});\n' },
    resolve: ({ dir }) => write(dir, 'A.txt', 'const call = run({ raw, allowedHosts });\n'),
  });
  const result = auditAt(ctx.dir, { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs });
  assert.equal(summarize(result).dropped, 0, '拆行不应被判为丢失');
});

test('端到端: --allow 可豁免已确认的丢失路径', (t) => {
  const ctx = syncMerge(t, {
    ...SYNC_FIXTURE,
    resolve: ({ dir }) => {
      write(dir, 'A.txt', 'line1\nours\ntheirs\n');
      fs.rmSync(path.join(dir, 'U.txt'));
    },
  });
  const result = auditAt(
    ctx.dir,
    { base: ctx.base, ours: ctx.ours, theirs: ctx.theirs },
    { allow: ['U.txt'] },
  );
  assert.equal(summarize(result).dropped, 0, '显式豁免后不再报告');
});

test('CLI: --help 退出 0，非法参数退出 2', (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  assert.equal(main(['--help']), 0);
  assert.equal(main(['--bogus']), 2);
});
