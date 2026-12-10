import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BRAND_IDENTITY } from '@cindy/maker-shared/brand-identity';
import { describe, expect, it } from 'vitest';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FORGE_CONFIG_PATH = path.join(DESKTOP_DIR, 'forge.config.ts');

function findRepoRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, '.gitignore'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`未能在 ${start} 之上找到带 .gitignore 的仓库根`);
    }
    dir = parent;
  }
}

const REPO_ROOT = findRepoRoot(DESKTOP_DIR);

const TEMPLATE_DECLARATIONS = new Map<string, string>([
  ['resources/${UPDATER_EXE}', `resources/${BRAND_IDENTITY.updaterName}.exe`],
]);

const RUNTIME_FUNCTION_CALL_MARKER = 'windowsUpdaterRuntimeExtraResourceForTarget(targetPlatform)';
const RUNTIME_FUNCTION_DECLARATIONS = ['resources/cindy-updater-runtime'];
const REMOTE_DAEMON_DECLARATION = 'resources/remote-daemon';

const BUILD_TIME_GENERATED_RESOURCES = new Map<string, string>([
  [
    'resources/cindy-source.json',
    'prePackage 的 stageCindySourceMetadata() 现场写入(git commit / 构建时间),postPackage 的 removeCindySourceMetadata() 删除;.gitignore:36-37。',
  ],
  [
    'resources/tools',
    'prePackage 现场 stage 原生/工具二进制(stageRipgrep、Android platform-tools、各 native helper 等),.gitignore:35。',
  ],
  [
    'resources/cc-manager',
    'build-remote-bundles.mjs 在 dev/package/build 前生成,.gitignore:38-39。',
  ],
  [
    'resources/pi-manager',
    'build-remote-bundles.mjs 生成(远端 pi manager bundle),.gitignore:40。',
  ],
  [
    'resources/anthropic-compat-proxy',
    'build-remote-bundles.mjs 生成,.gitignore:41。',
  ],
  [
    'resources/remote-file-service',
    'build-remote-bundles.mjs 生成,.gitignore:42。',
  ],
  [
    'resources/device-link-relay',
    'build-remote-bundles.mjs 在打包前生成自建中转 bundle，由 .gitignore 忽略。',
  ],
  [
    'resources/agent-net',
    'build-remote-bundles.mjs 生成 worker、relay 和 WASM；prePackage 按平台 stage 原生模块，由 .gitignore 忽略。',
  ],
  [
    REMOTE_DAEMON_DECLARATION,
    '设置 CINDY_REMOTE_DAEMON_RELEASE_DIR 时，prePackage 把经校验的 release 写入临时目录的 remote-daemon 子目录；extraResource 按目录 basename 拷入包内。',
  ],
  [
    'resources/cindy-meka-updater.exe',
    'forge.config.ts 的 prePackage 现场用 Rust + Tauri 构建后写入 resources/(日志 `Building ${UPDATER_EXE} (Rust + Tauri)`、落点 destExe),.gitignore:48-51(与 cindy-updater.exe 同批登记;2026-09-24 裁决「随包 exe 不入仓」)。它确实被 extraResourcesForTarget() 声明,故必须在此白名单里,否则干净 checkout 上该门禁必红。',
  ],
]);

const RETIRED_BUT_STILL_READ = new Map<string, string>([
  [
    'builtin-ghosts',
    '随包内置插件播种已退休(见 meka-whitelist-verification.md §8.10 与 .gitignore:208-209);'
      + '读取路径保留是为了观测「种子树整体缺失」这一设计状态并给出一次性信号，不是去读内容;'
      + '声明它属禁止项(由「声明集合不得包含废弃路径」那条断言拦下)，故只能在此豁免。',
  ],
]);

const NON_EXTRA_RESOURCE_ROOTS = new Map<string, string>([
  [
    'app.asar',
    'asar 归档本体(不是 extraResource);worklouder-codex/sdkResolver.ts 里的 resources/app.asar 更是**外部** ChatGPT/Codex 应用包内的布局,与 Cindy 的 process.resourcesPath 无关。',
  ],
  [
    'app.asar.unpacked',
    '由 packagerConfig.asar / AutoUnpackNativesPlugin 解包产出(如 native/sqlite-vec),不是 extraResource 声明项。',
  ],
  [
    '..',
    'app-icon.ts 在 macOS packaged 下用 resourcesPath/../.. 指向 .app bundle 本体交给 app.getFileIcon；它不是 resources 子项,也不应被 extraResources 声明。',
  ],
  [
    'personal-plugins',
    '个人版构建把注册的本地插件写进 resources/personal-plugins（含内容哈希索引与来源），由个人版流水线生成、只在该构建里存在；普通包与源码树都没有它，故不是 extraResource 声明项。读点：cindy-brain/index.ts 的 applyPersonalPluginUpdates。',
  ],
  [
    'personal-native.json',
    '个人版 macOS 运行时的原生能力清单（版本 2：SDK / 能力状态 / 工件哈希），由个人版构建写入 resources/；packaged 后用于确认输入 helper 被封在稳定签名壳里。它不是 extraResource 声明项。读点：remote-desktop/inputHost.ts 的 macOS 分支（读不到时按“普通源码 checkout”继续）。',
  ],
]);

const READ_POINT_ANCHORS = ['tools', 'meka', 'drizzle', 'icon.png', 'ghost-trust.json'];

function extractExtraResourcesFunctionBody(forgeSource: string): string {
  const header = 'function extraResourcesForTarget(';
  const headerIndex = forgeSource.indexOf(header);
  if (headerIndex < 0) {
    throw new Error(
      `抽取口径失效:${FORGE_CONFIG_PATH} 里找不到 "${header}"。函数改名/搬走后本门禁的声明抽取需要同步更新,不能当作通过。`,
    );
  }
  const braceStart = forgeSource.indexOf('{', headerIndex);
  if (braceStart < 0) {
    throw new Error(`抽取口径失效:${header} 之后找不到函数体起始花括号。`);
  }
  let depth = 0;
  for (let i = braceStart; i < forgeSource.length; i += 1) {
    const char = forgeSource[i];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return forgeSource.slice(braceStart, i + 1);
    }
  }
  throw new Error(`抽取口径失效:${header} 的函数体花括号未配对。`);
}

interface DeclaredResources {
  names: Set<string>;
  rawByLname: Map<string, string>;
  templates: string[];
}

function normalizeDeclaredLiteral(literal: string): string {
  return literal.startsWith('resources/') ? literal.slice('resources/'.length) : literal;
}

function extractDeclaredResources(forgeSource: string): DeclaredResources {
  const body = extractExtraResourcesFunctionBody(forgeSource);
  const names = new Set<string>();
  const rawByLname = new Map<string, string>();

  const add = (raw: string, name: string): void => {
    names.add(name);
    if (!rawByLname.has(name)) rawByLname.set(name, raw);
  };

  for (const match of body.matchAll(/'([^']*)'/g)) {
    const literal = match[1];
    if (literal === undefined) continue;
    if (literal === 'drizzle' || literal.startsWith('resources/')) {
      add(literal, normalizeDeclaredLiteral(literal));
    }
  }

  const templates: string[] = [];
  for (const match of body.matchAll(/`([^`]*)`/g)) {
    const template = match[1];
    if (template === undefined || !template.startsWith('resources/')) continue;
    templates.push(template);
    const resolved = TEMPLATE_DECLARATIONS.get(template);
    if (resolved === undefined) {
      throw new Error(
        `未登记的模板声明 ${JSON.stringify(template)}(见 ${FORGE_CONFIG_PATH} extraResourcesForTarget)。请在 TEMPLATE_DECLARATIONS 里写明它解析成哪个具体资源名,否则该声明的存在性/读点对齐无法校验。`,
      );
    }
    add(template, normalizeDeclaredLiteral(resolved));
  }

  if (!body.includes(RUNTIME_FUNCTION_CALL_MARKER)) {
    throw new Error(
      `未找到动态声明标记 "${RUNTIME_FUNCTION_CALL_MARKER}"(见 ${FORGE_CONFIG_PATH} extraResourcesForTarget)。该调用是 win32 分支的资源声明来源,形态变了必须同步更新本门禁。`,
    );
  }
  for (const raw of RUNTIME_FUNCTION_DECLARATIONS) {
    add(raw, normalizeDeclaredLiteral(raw));
  }

  const remoteDaemonIsStaged =
    /if\s*\(REMOTE_DAEMON_RESOURCE\)\s*base\.push\(REMOTE_DAEMON_RESOURCE\)/.test(body) &&
    /const REMOTE_DAEMON_RESOURCE\s*=\s*REMOTE_DAEMON_STAGE\s*\?\s*path\.join\(REMOTE_DAEMON_STAGE,\s*'remote-daemon'\)/.test(forgeSource) &&
    /await stageRemoteDaemonExtraResource\(REMOTE_DAEMON_RELEASE_DIR,\s*REMOTE_DAEMON_RESOURCE,/.test(forgeSource);
  if (!remoteDaemonIsStaged) {
    throw new Error('remote-daemon 的 staging 路径或 extraResource 接线已变化，请同步核对声明。');
  }
  add(REMOTE_DAEMON_DECLARATION, normalizeDeclaredLiteral(REMOTE_DAEMON_DECLARATION));

  if (names.size === 0) {
    throw new Error(
      `抽取口径失效:${FORGE_CONFIG_PATH} extraResourcesForTarget() 里没有抽到任何 'resources/<name>' 声明。`,
    );
  }
  return { names, rawByLname, templates };
}

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code';
  while (i < source.length) {
    const char = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (state === 'code') {
      if (char === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (char === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (char === "'") state = 'single';
      else if (char === '"') state = 'double';
      else if (char === '`') state = 'template';
      out += char;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
        out += char;
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += char === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (state === 'single' || state === 'double' || state === 'template') {
      const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
      if (char === '\\') {
        out += char + next;
        i += 2;
        continue;
      }
      if (char === quote) state = 'code';
      out += char;
      i += 1;
      continue;
    }
  }
  return out;
}

function* walkSourceFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.') || entry.name === '__tests__') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkSourceFiles(full);
    else if (/\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts')) yield full;
  }
}

interface ReadPoint {
  name: string;
  raw: string;
  relFile: string;
  line: number;
  rule: string;
}

const READ_PATH_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'resourcesPath + 字面量',
    /(?:\b[A-Za-z_$][\w$.]*)?[Rr]esourcesPath\s*(?:\?\?\s*(?:'[^']*'|"[^"]*"))?\s*,\s*'([^']+)'/g,
  ],
  ['<appPath> + \'resources\' + 字面量', /[A-Za-z_$][\w$.]*[Aa]ppPath\s*,\s*'resources'\s*,\s*'([^']+)'/g],
  ['\'resources\' + 字面量', /'resources'\s*,\s*'([^']+)'/g],
  ['\'resources/<name>\' 单字符串', /'resources\/([^']+)'/g],
];

const RESOURCES_ROOT_INDIRECTION =
  /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?!;)[\s\S]){0,400}?[Ii]sPackaged(?:(?!;)[\s\S]){0,400}?path\.join\([^;]*?'resources'\s*\)/g;

function collectReadPoints(): ReadPoint[] {
  const points: ReadPoint[] = [];
  const push = (name: string, raw: string, relFile: string, code: string, index: number, rule: string): void => {
    const firstSegment = raw.split('/')[0];
    if (firstSegment === undefined || firstSegment === '') return;
    points.push({
      name: firstSegment,
      raw,
      relFile,
      line: code.slice(0, index).split('\n').length,
      rule,
    });
  };

  for (const root of ['src/main', 'src/preload']) {
    for (const file of walkSourceFiles(path.join(DESKTOP_DIR, root))) {
      const original = fs.readFileSync(file, 'utf8');
      const code = stripComments(original);
      if (code.length !== original.length) {
        throw new Error(`去注释实现有 bug(长度改变):${file};本门禁的行号与命中位置都依赖等长替换。`);
      }
      const relFile = path.relative(DESKTOP_DIR, file).split(path.sep).join('/');

      for (const match of code.matchAll(RESOURCES_ROOT_INDIRECTION)) {
        const ident = match[1];
        if (ident === undefined) continue;
        const joinPattern = new RegExp(`path\\.join\\(\\s*${ident}\\s*,\\s*'([^']+)'`, 'g');
        for (const join of code.matchAll(joinPattern)) {
          const raw = join[1];
          if (raw === undefined) continue;
          push(raw.split('/')[0] ?? '', raw, relFile, code, join.index ?? 0, `资源根间接(${ident})`);
        }
      }

      for (const [rule, pattern] of READ_PATH_PATTERNS) {
        pattern.lastIndex = 0;
        for (const match of code.matchAll(pattern)) {
          const raw = match[1];
          if (raw === undefined) continue;
          push(raw.split('/')[0] ?? '', raw, relFile, code, match.index ?? 0, rule);
        }
      }
    }
  }
  return points;
}

interface IgnoreEntry {
  pattern: string;
  line: number;
  comments: string[];
}

function parseGitIgnore(source: string): IgnoreEntry[] {
  const entries: IgnoreEntry[] = [];
  let pending: string[] = [];
  source.split('\n').forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '') {
      pending = [];
      return;
    }
    if (line.startsWith('#')) {
      pending.push(line.replace(/^#+\s*/, ''));
      return;
    }
    entries.push({ pattern: line.replace(/^\/+/, ''), line: index + 1, comments: [...pending] });
    pending = [];
  });
  return entries;
}

function isDeprecatedEntry(entry: IgnoreEntry): boolean {
  return entry.comments.some((comment) => /废弃|deprecated/i.test(comment));
}

function ignorePatternCovers(entry: IgnoreEntry, repoRelativePath: string): boolean {
  const clean = entry.pattern.replace(/\/+$/, '');
  if (clean === '' || /[*?[\]]/.test(clean)) return false;
  return repoRelativePath === clean || repoRelativePath.startsWith(`${clean}/`);
}

const DEPRECATED_READ_HINT =
  '应改掉/退役该读取路径(不要两处都不动);若确需随包分发,必须先推翻该废弃裁决并同步 .gitignore 与本门禁,不得只补一行 extraResource。';

const forgeSource = fs.readFileSync(FORGE_CONFIG_PATH, 'utf8');
const declared = extractDeclaredResources(forgeSource);
const readPoints = collectReadPoints();
const gitIgnoreSource = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
const gitIgnoreEntries = parseGitIgnore(gitIgnoreSource);

function declaredRepoRelativePath(name: string): string {
  return name === 'drizzle' ? 'apps/desktop/drizzle' : `apps/desktop/resources/${name}`;
}

const BUILD_TIME_GENERATED_BY_NAME = new Map<string, string>(
  [...BUILD_TIME_GENERATED_RESOURCES].map(([rawName, reason]) => [
    normalizeDeclaredLiteral(rawName),
    reason,
  ]),
);

function isNonEmptyEntry(absolutePath: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absolutePath);
  } catch {
    return false;
  }
  if (stat.isFile()) return stat.size > 0;
  if (!stat.isDirectory()) return false;
  const stack = [absolutePath];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && fs.statSync(full).size > 0) return true;
    }
  }
  return false;
}

describe('随包资源声明一致性(静态门禁)', () => {
  it('抽取口径仍然接在线上(防守门空转)', () => {
    expect(
      /extraResource:\s*extraResourcesForTarget\(/.test(forgeSource),
      'forge.config.ts 不再以 `extraResource: extraResourcesForTarget(...)` 接线;本门禁的声明抽取随之失去意义,必须先恢复接线或同步本门禁。',
    ).toBe(true);
    expect(declared.names.size).toBeGreaterThan(0);
    expect(declared.templates).toContain('resources/${UPDATER_EXE}');
    const readNames = new Set(readPoints.map((point) => point.name));
    const missingAnchors = READ_POINT_ANCHORS.filter((anchor) => !readNames.has(anchor));
    expect(
      missingAnchors,
      `以下结构性必需读点未被抽到:${missingAnchors.join(', ')}。要么读点被删(需人工确认),要么抽取正则因代码风格变化失效(守门空转)——两种情况都不允许静默通过。`,
    ).toEqual([]);
    expect(readPoints.length).toBeGreaterThanOrEqual(10);
  });

  it('运行期读取的每个 resources/<name> 都必须在 extraResourcesForTarget() 里被声明', () => {
    const violations = readPoints
      .filter((point) => !declared.names.has(point.name))
      .filter((point) => !NON_EXTRA_RESOURCE_ROOTS.has(point.name))
      .filter((point) => !RETIRED_BUT_STILL_READ.has(point.name))
      .sort((left, right) => left.relFile.localeCompare(right.relFile) || left.line - right.line);

    const detail = violations.map((point) => {
      const declaredName = point.name === 'drizzle' ? 'drizzle' : `resources/${point.name}`;
      return (
        `- ${point.name} ← apps/desktop/${point.relFile}:${point.line}(规则:${point.rule},命中:${JSON.stringify(point.raw)})\n` +
        `    应在 apps/desktop/forge.config.ts 的 extraResourcesForTarget() 里声明 '${declaredName}',或改掉读取路径(改走已声明的资源)。`
      );
    });

    expect(
      violations.map((point) => point.name),
      `以下运行期读点读取的资源未被 extraResourcesForTarget() 声明——构建期不会报错,packaged 后读取静默失败:\n${detail.join('\n')}\n${DEPRECATED_READ_HINT}`,
    ).toEqual([]);
  });

  it('「已退役但仍被读取」豁免位有据可查且带防腐栏(仍被读取、且不得被声明)', () => {
    const readNames = new Set(readPoints.map((point) => point.name));
    const problems: string[] = [];
    for (const [name, reason] of RETIRED_BUT_STILL_READ) {
      if (!readNames.has(name)) {
        problems.push(
          `- ${name} 已不再被任何读点读取:读取路径若已被删除,请在本次改动里同步删除这条豁免(否则它会退化成永久盲区)。理由原文:${reason}`,
        );
      }
      if (declared.names.has(name)) {
        problems.push(
          `- ${name} 同时出现在 RETIRED_BUT_STILL_READ 与 extraResourcesForTarget() 声明里:两者互斥——声明它等于复活已退休通道。`,
        );
      }
    }
    expect(problems, `退役豁免表不成立:\n${problems.join('\n')}`).toEqual([]);
  });

  it('声明集合不得包含 .gitignore 标注废弃的路径(防「顺手补声明」复活废弃通道)', () => {
    const deprecated = gitIgnoreEntries.filter(isDeprecatedEntry);
    const revived: string[] = [];
    for (const name of declared.names) {
      const repoRelative = declaredRepoRelativePath(name);
      for (const entry of deprecated) {
        if (ignorePatternCovers(entry, repoRelative)) {
          revived.push(
            `- ${declared.rawByLname.get(name) ?? name} → ${repoRelative} 命中 .gitignore:${entry.line} 的废弃规则 ${JSON.stringify(entry.pattern)}(注释:${entry.comments.join(' ')})`,
          );
        }
      }
    }
    expect(
      revived,
      `声明集合里出现了被 .gitignore 显式忽略且已标注废弃的路径:\n${revived.join('\n')}\n这是「顺手补声明」复活废弃通道的典型形态:随包分发已废弃内容会重新引入历史私有资产/凭证。`,
    ).toEqual([]);
  });

  it('解析器自检:.gitignore 废弃标注的识别口径可用(不依赖真实文件措辞)', () => {
    const fixture = [
      '# 普通说明:构建期现场生成,不入仓',
      'apps/desktop/resources/tools/',
      '',
      '# 内置插件种子已废弃(改走 plugin-store 安装);历史克隆含私有插件与凭证,永不入仓。',
      'apps/desktop/resources/builtin-ghosts/',
      'apps/desktop/release/',
    ].join('\n');
    const parsed = parseGitIgnore(fixture);
    expect(parsed.map((entry) => entry.pattern)).toEqual([
      'apps/desktop/resources/tools/',
      'apps/desktop/resources/builtin-ghosts/',
      'apps/desktop/release/',
    ]);
    const deprecatedPatterns = parsed.filter(isDeprecatedEntry).map((entry) => entry.pattern);
    expect(deprecatedPatterns).toEqual(['apps/desktop/resources/builtin-ghosts/']);
    const ghosts = parsed.find((entry) => entry.pattern === 'apps/desktop/resources/builtin-ghosts/');
    expect(ghosts).toBeDefined();
    if (ghosts !== undefined) {
      expect(ignorePatternCovers(ghosts, 'apps/desktop/resources/builtin-ghosts')).toBe(true);
      expect(ignorePatternCovers(ghosts, 'apps/desktop/resources/builtin-ghosts/official')).toBe(true);
      expect(ignorePatternCovers(ghosts, 'apps/desktop/resources/meka')).toBe(false);
    }
  });

  it('声明集合的每个条目在源码树里真实存在且非空(构建期生成物走显式白名单)', () => {
    const problems: string[] = [];

    for (const [rawName, reason] of BUILD_TIME_GENERATED_RESOURCES) {
      const name = normalizeDeclaredLiteral(rawName);
      if (!declared.names.has(name)) {
        problems.push(
          `- 白名单条目 ${rawName} 已不在 extraResourcesForTarget() 的声明集合里(陈旧白名单会掩盖后续缺口),请删除该白名单条目。`,
        );
        continue;
      }
      const repoRelative = declaredRepoRelativePath(name);
      const ignored = gitIgnoreEntries.some((entry) => ignorePatternCovers(entry, repoRelative));
      if (!ignored) {
        problems.push(
          `- 白名单条目 ${rawName} 并未被 .gitignore 忽略,「构建期现场生成、不在源码树」的理由不成立;若它其实入仓,请从白名单移除并按存在性校验。理由原文:${reason}`,
        );
      }
    }

    for (const name of declared.names) {
      if (BUILD_TIME_GENERATED_BY_NAME.has(name)) continue;
      const repoRelative = declaredRepoRelativePath(name);
      const absolute = path.join(REPO_ROOT, repoRelative);
      if (!fs.existsSync(absolute)) {
        problems.push(
          `- ${declared.rawByLname.get(name) ?? name} → ${repoRelative} 在源码树里不存在(声明与事实不一致:产物会缺这个资源)。若它由构建期现场生成,请加入 BUILD_TIME_GENERATED_RESOURCES 并写清理由。`,
        );
        continue;
      }
      if (!isNonEmptyEntry(absolute)) {
        problems.push(`- ${declared.rawByLname.get(name) ?? name} → ${repoRelative} 存在但为空(空目录/空文件同样会让能力静默消失)。`);
      }
    }

    expect(problems, `声明集合存在性问题:\n${problems.join('\n')}`).toEqual([]);
  });
});
