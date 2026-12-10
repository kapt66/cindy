import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { MekaProjectFile, MekaProjectRoleDefaults } from '../../../shared/meka-projects.js';
import { resolveMekaResourcesRoot } from '../resourcePaths.js';

const desktopRoot = path.resolve(__dirname, '../../../..');

const bundledProjectPath = path.join(
  resolveMekaResourcesRoot({ appIsPackaged: false, appPath: desktopRoot, resourcesPath: '' }),
  'projects',
  'saga2',
  'project.json',
);

const DESCRIPTION_MAX_CODE_POINTS = 300;

const ITEM_TYPES = ['agents-md', 'rule', 'skill', 'mcp'] as const;

const CONTENT_FINGERPRINT_RE = /^[0-9a-f]{64}$/;

const FORBIDDEN_DESCRIPTION_CHARS = ['\n', '\r', '|', '`'] as const;

function entryKey(entry: { rootPath?: string; sourcePath?: string; itemType?: string }): string {
  return `${entry.rootPath ?? ''}|${entry.sourcePath}|${entry.itemType}`;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function nearestSourcePath(text: string, offset: number): string | null {
  const matches = [...text.slice(0, offset).matchAll(/"sourcePath"\s*:\s*"((?:[^"\\]|\\.)*)"/g)];
  return matches.at(-1)?.[1] ?? null;
}

let cachedText: string | null = null;

function bundledBaselineText(): string {
  if (cachedText !== null) return cachedText;
  const raw = readFileSync(bundledProjectPath, 'utf8');
  cachedText = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  return cachedText;
}

function loadBundledBaseline(): MekaProjectFile {
  const text = bundledBaselineText();
  try {
    return JSON.parse(text) as MekaProjectFile;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const offset = Number(/position (\d+)/.exec(message)?.[1]);
    const hasOffset = Number.isFinite(offset);
    const lines = text.split('\n');
    const lineNumber = hasOffset ? text.slice(0, offset).split('\n').length : null;
    const lineText = lineNumber === null ? null : lines[lineNumber - 1]?.trim();
    const owner = hasOffset ? nearestSourcePath(text, offset) : null;
    throw new Error(
      [
        `随包基线不是严格 JSON（${bundledProjectPath}）：${message}`,
        lineNumber === null ? null : `出错行 ${lineNumber}: ${lineText}`,
        owner === null ? null : `该位置之前最近的 sourcePath: ${owner}`,
        '注意：PowerShell 的 ConvertFrom-Json 容忍尾随逗号，只有 JSON.parse 拦得住这类错误。',
      ]
        .filter((line): line is string => line !== null)
        .join('\n'),
    );
  }
}

function baselineMetadata(): MekaProjectFile['metadata'] {
  const { metadata } = loadBundledBaseline();
  expect(Array.isArray(metadata), '随包基线的 metadata 必须是数组').toBe(true);
  return Array.isArray(metadata) ? metadata : [];
}

describe('bundled SAGA2 project baseline', () => {
  it('parses as strict JSON, naming the offending entry when it does not', () => {
    const file = loadBundledBaseline();

    expect(typeof file).toBe('object');
    expect(file).not.toBeNull();
    expect(Array.isArray(file), '随包基线的顶层必须是对象，不是数组').toBe(false);
  });

  it('declares schemaVersion 1, projectId saga2 and a non-empty metadata list', () => {
    const file = loadBundledBaseline();

    expect(file.schemaVersion).toBe(1);
    expect(file.projectId).toBe('saga2');
    expect(Array.isArray(file.metadata)).toBe(true);
    expect(file.metadata.length).toBeGreaterThan(0);
  });

  it('keeps basic.path as the saga2 project-id token, never an absolute path', () => {
    const basicPath = loadBundledBaseline().basic?.path ?? '';

    expect(
      basicPath,
      `basic.path 必须保持项目 id token 'saga2'，实际是 ${JSON.stringify(basicPath)}`,
    ).toBe('saga2');
    expect(basicPath.startsWith('/'), 'basic.path 不得是 POSIX 绝对路径').toBe(false);
    expect(/^[A-Za-z]:[\\/]/.test(basicPath), 'basic.path 不得是盘符绝对路径').toBe(false);
    expect(/^\\\\/.test(basicPath), 'basic.path 不得是 UNC 路径').toBe(false);
  });

  it('gives every metadata entry a complete, normalized shape', () => {
    const metadata = baselineMetadata();
    const violations: string[] = [];

    for (const entry of metadata) {
      const label = `[${entryKey(entry)}]`;

      if (!isNonEmptyString(entry.sourcePath)) {
        violations.push(`${label} sourcePath 必须是非空字符串`);
      } else {
        if (entry.sourcePath.includes('\\')) {
          violations.push(`${label} sourcePath 含反斜杠，必须是 POSIX 相对路径`);
        }
        if (entry.sourcePath.split('/').includes('..')) {
          violations.push(`${label} sourcePath 含 '..' 段（路径逃逸）`);
        }
      }
      if (!ITEM_TYPES.includes(entry.itemType)) {
        violations.push(
          `${label} itemType ${JSON.stringify(entry.itemType)} 不在 ${ITEM_TYPES.join(' / ')} 内`,
        );
      }
      if (!isNonEmptyString(entry.name)) {
        violations.push(`${label} name 必须是非空字符串`);
      }
      if (!CONTENT_FINGERPRINT_RE.test(String(entry.contentFingerprint))) {
        violations.push(
          `${label} contentFingerprint ${JSON.stringify(
            entry.contentFingerprint,
          )} 不是 64 位小写 sha256 hex`,
        );
      }
      if (!isNonEmptyString(entry.displayName)) {
        violations.push(`${label} displayName 必须是非空字符串`);
      }
      if (!isNonEmptyString(entry.description)) {
        violations.push(`${label} description 必须是非空字符串`);
      }
      if (typeof entry.enabled !== 'boolean') {
        violations.push(`${label} enabled 必须是 boolean，实际是 ${typeof entry.enabled}`);
      }
      if (entry.subProjectPath !== null && typeof entry.subProjectPath !== 'string') {
        violations.push(`${label} subProjectPath 必须是 null 或字符串`);
      }
      if (entry.rootPath !== undefined && entry.rootPath !== null && entry.rootPath !== '') {
        violations.push(
          `${label} rootPath ${JSON.stringify(entry.rootPath)} 必须缺省/空（写绝对路径会让该项在全量展开时被静默跳过）`,
        );
      }
    }

    expect(violations, `随包基线有条目字段不合法:\n${violations.join('\n')}`).toEqual([]);
  });

  it('keys every entry by rootPath|sourcePath|itemType without duplicates', () => {
    const metadata = baselineMetadata();
    const seen = new Set<string>();
    const duplicates: string[] = [];

    for (const entry of metadata) {
      const key = entryKey(entry);
      if (seen.has(key)) duplicates.push(key);
      seen.add(key);
    }

    expect(
      duplicates,
      `随包基线存在重复条目键（同一 rootPath|sourcePath|itemType）:\n${duplicates.join('\n')}`,
    ).toEqual([]);
  });

  it('keeps every description inside the injected-line contract', () => {
    const metadata = baselineMetadata();
    const violations: string[] = [];

    for (const entry of metadata) {
      const description = entry.description;
      if (typeof description !== 'string') continue;

      const length = [...description].length;
      if (length > DESCRIPTION_MAX_CODE_POINTS) {
        violations.push(
          `${entryKey(entry)} description 长度 ${length} 码点 > ${DESCRIPTION_MAX_CODE_POINTS}，` +
            '超出的部分在运行期被截断（=死文本）',
        );
      }
      for (const forbidden of FORBIDDEN_DESCRIPTION_CHARS) {
        const index = description.indexOf(forbidden);
        if (index >= 0) {
          violations.push(
            `${entryKey(entry)} description 长度 ${length} 码点，位置 ${index} 含非法字符 ` +
              JSON.stringify(forbidden),
          );
        }
      }
    }

    expect(violations, `随包基线 description 违反注入文本契约:\n${violations.join('\n')}`).toEqual(
      [],
    );
  });

  it('records a non-empty notes reason for every disabled entry', () => {
    const metadata = baselineMetadata();
    const silent = metadata
      .filter((entry) => entry.enabled === false && !isNonEmptyString(entry.notes))
      .map((entry) => entryKey(entry));

    expect(
      silent,
      `禁用条目没有在 notes 里留痕（为什么禁用 + 权威副本在哪）:\n${silent.join('\n')}`,
    ).toEqual([]);
  });

  it('resolves roleDefaults.projectMetadataSelection against metadata and keeps mcp an array', () => {
    const file = loadBundledBaseline();
    const metadata = baselineMetadata();
    const roleDefaults: MekaProjectRoleDefaults = file.roleDefaults ?? {};

    expect(Array.isArray(roleDefaults.mcp), 'roleDefaults.mcp 必须是数组').toBe(true);
    expect(
      Array.isArray(roleDefaults.projectMetadataSelection),
      'roleDefaults.projectMetadataSelection 必须是数组',
    ).toBe(true);
    const selection = Array.isArray(roleDefaults.projectMetadataSelection)
      ? roleDefaults.projectMetadataSelection
      : [];

    const knownKeys = new Set(metadata.map((entry) => entryKey(entry)));
    const problems: string[] = [];
    for (const item of selection) {
      if (!isNonEmptyString(item.sourcePath)) {
        problems.push(`${entryKey(item)} 缺 sourcePath`);
        continue;
      }
      if (!ITEM_TYPES.includes(item.itemType)) {
        problems.push(`${entryKey(item)} 的 itemType ${JSON.stringify(item.itemType)} 不合法`);
        continue;
      }
      if (!knownKeys.has(entryKey(item))) {
        problems.push(`${entryKey(item)} 在 metadata 里找不到对应条目（悬空引用）`);
      }
    }

    expect(
      problems,
      `roleDefaults.projectMetadataSelection 悬空或字段不合法:\n${problems.join('\n')}`,
    ).toEqual([]);
  });
});
