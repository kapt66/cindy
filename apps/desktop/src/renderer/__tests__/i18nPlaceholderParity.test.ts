import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { SUPPORTED_LOCALES } from '../../shared/locale';

const LOCALES_DIR = resolve(__dirname, '..', 'i18n', 'locales');
const NAMESPACES = ['common.json', 'aiRename.json'] as const;
const PLACEHOLDER_RE = /\{\{\s*([^{}\s"'`]+)\s*\}\}/g;

const KNOWN_APPNAME_MISSING: ReadonlySet<string> = new Set([
  'ja:update.agentInstall.reasons.notRestarted',
  'ko:update.agentInstall.reasons.notRestarted',
  'zh-CN:update.agentInstall.reasons.notRestarted',
  'zh-TW:update.agentInstall.reasons.notRestarted',
  'zh-Hans-x-lzh:update.agentInstall.reasons.notRestarted',
  'zh-Hant-x-lzh:update.agentInstall.reasons.notRestarted',
]);

type Catalog = Map<string, string>;

function flatten(node: unknown, prefix: string, out: Catalog): void {
  if (node && typeof node === 'object' && !Array.isArray(node)) {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      flatten(value, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (typeof node === 'string') out.set(prefix, node);
}

function loadCatalog(locale: string): Catalog {
  const out: Catalog = new Map();
  for (const ns of NAMESPACES) {
    const file = resolve(LOCALES_DIR, locale, ns);
    const namespace = ns === 'common.json' ? '' : ns.replace(/\.json$/, '');
    flatten(JSON.parse(readFileSync(file, 'utf8')), namespace, out);
  }
  return out;
}

function placeholdersOf(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
}

const CATALOGS = new Map(SUPPORTED_LOCALES.map((locale) => [locale, loadCatalog(locale)]));
const EN = CATALOGS.get('en')!;
const NON_EN_LOCALES = SUPPORTED_LOCALES.filter((locale) => locale !== 'en');

describe('desktop i18n 占位符名 parity', () => {
  it('13 语与 SUPPORTED_LOCALES 对齐(新增语言必须一并纳入本门)', () => {
    expect([...CATALOGS.keys()].sort()).toEqual([...SUPPORTED_LOCALES].sort());
    expect(CATALOGS.size).toBe(13);
  });

  it('占位符名不得以大写字母开头(大小写归一不得作用到 {{...}})', () => {
    const problems: string[] = [];
    for (const locale of SUPPORTED_LOCALES) {
      for (const [key, value] of CATALOGS.get(locale)!) {
        for (const name of placeholdersOf(value)) {
          if (/^[A-Z]/.test(name)) problems.push(`${locale}:${key} → {{${name}}}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('占位符名不得与 en 同名占位符仅差大小写', () => {
    const problems: string[] = [];
    for (const locale of NON_EN_LOCALES) {
      for (const [key, value] of CATALOGS.get(locale)!) {
        const enValue = EN.get(key);
        if (typeof enValue !== 'string') continue;
        const enNames = placeholdersOf(enValue);
        for (const name of placeholdersOf(value)) {
          if (enNames.includes(name)) continue;
          const caseTwin = enNames.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
          if (caseTwin) problems.push(`${locale}:${key} → {{${name}}}(en: {{${caseTwin}}})`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('en 用 {{appName}} 的 key，各语种也必须用 {{appName}}', () => {
    const problems: string[] = [];
    for (const locale of NON_EN_LOCALES) {
      for (const [key, value] of CATALOGS.get(locale)!) {
        const enValue = EN.get(key);
        if (typeof enValue !== 'string' || !placeholdersOf(enValue).includes('appName')) continue;
        if (placeholdersOf(value).includes('appName')) continue;
        if (KNOWN_APPNAME_MISSING.has(`${locale}:${key}`)) continue;
        problems.push(`${locale}:${key}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
