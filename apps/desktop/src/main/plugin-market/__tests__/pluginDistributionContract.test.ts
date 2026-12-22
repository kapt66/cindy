import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CINDY_CLIENT_VERSION_HEADER,
  CINDY_PLUGIN_SPACE_HEADER,
  isValidCindyVersion,
  isVersionlessCindyVersion,
} from '@cindy/plugin-protocol';
import { app } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { serverApiFetch } from '../../serverApiClient.desktop.js';
import { PluginMarketApi } from '../api.js';
import { desktopMarketFactory } from '../servicePorts.js';

import {
  applyDevPluginIdentityOverride,
  basePluginClientVersionForEdition,
  MEKA_UPSTREAM_CINDY_SYNC_BASELINE,
  PLUGIN_CLIENT_VERSION_OVERRIDE_ENV,
  PLUGIN_EDITIONS,
  PLUGIN_SPACE_HEADER_ENABLED,
  pluginClientVersionReader,
  pluginSpaceHeaderValue,
  readPluginClientIdentity,
  resolvePluginClientIdentity,
} from '../clientIdentity';

vi.mock('../../serverApiClient.desktop.js', () => ({ serverApiFetch: vi.fn() }));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: () => 'https://cindy-plugin.test.invalid',
}));
vi.mock('../../authManager.js', () => ({ getAccessToken: () => null, getAuthState: () => ({}) }));
vi.mock('../../cindy-brain/index.js', () => ({}));
vi.mock('../../i18n.desktop.js', () => ({ getResolvedMainLocale: () => 'en' }));
vi.mock('../../plugin-usage/current.js', () => ({ capturePluginUsageOperationReporter: () => undefined }));
vi.mock('../defaultInstallSubject.js', () => ({ defaultInstallSubject: () => 'subject' }));
vi.mock('../download.js', () => ({ downloadVerifiedPlugin: vi.fn() }));
vi.mock('../install.js', () => ({ commitCustomMarketPlugin: vi.fn(), packCustomMarketPlugin: vi.fn() }));

import '../service.desktop.js';

const REPO_ROOT = new URL('../../../../../../', import.meta.url);
const REPO_ROOT_PATH = fileURLToPath(REPO_ROOT);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(new URL(relativePath, REPO_ROOT), 'utf8').replace(/\r\n/g, '\n');
}

const ARTIFACT_PATH = 'config/plugin-distribution.json';

beforeEach(() => {
  vi.unstubAllEnvs();
  delete process.env[PLUGIN_CLIENT_VERSION_OVERRIDE_ENV];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function findAbsoluteOrigins(content: string): string[] {
  return [...content.matchAll(/(?:https?|wss?):\/\/[A-Za-z0-9.-]+(?::\d+)?/gi)].map((match) =>
    match[0].toLowerCase(),
  );
}

const EDITION_FIELDS = [
  'surface',
  'ipcPrefix',
  'versionSpace',
  'fallbackVersionSpaces',
  'venue',
  'identity',
  'projectionOwner',
  'dataDomain',
  'ledgerFile',
] as const;

const VERSION_SPACES = ['cindy', 'cindy-meka'];
const VENUE_KINDS = ['endpoint-manifest', 'mcpr-registry'];

const MARKET_SOURCE_ROOT = 'apps/desktop/src/main/plugin-market';
const REGISTER_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/registerIpc.ts`;
const SERVICE_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/service.ts`;
const API_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/api.ts`;
const DESKTOP_API_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/api.desktop.ts`;
const IDENTITY_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/clientIdentity.ts`;
const MEKA_LEDGER_SOURCE_PATH = `${MARKET_SOURCE_ROOT}/mekaLedger.ts`;
const SURFACE_SOURCE_PATH = 'apps/desktop/src/renderer/features/plugin/lib/pluginMarketSurface.ts';
const SHARED_MARKET_PATH = 'apps/desktop/src/shared/pluginMarket.ts';

interface RawEdition {
  surface?: unknown;
  ipcPrefix?: unknown;
  versionSpace?: unknown;
  fallbackVersionSpaces?: unknown;
  venue?: Record<string, unknown>;
  identity?: Record<string, unknown>;
  projectionOwner?: unknown;
  dataDomain?: unknown;
  ledgerFile?: unknown;
}

function collectShapeErrors(doc: unknown): string[] {
  const errors: string[] = [];
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return ['工件必须是 JSON object'];
  }
  const root = doc as Record<string, unknown>;
  if (root.schemaVersion !== 1) errors.push('schemaVersion 必须是 1');

  const editions = root.editions;
  if (typeof editions !== 'object' || editions === null || Array.isArray(editions)) {
    return [...errors, 'editions 必须是 object'];
  }
  const declaredEditions = Object.keys(editions as Record<string, unknown>).sort();
  const expectedEditions = [...PLUGIN_EDITIONS].sort();
  if (declaredEditions.join(',') !== expectedEditions.join(',')) {
    errors.push(
      `editions 必须且只能声明 ${expectedEditions.join(' / ')}，实得 ${declaredEditions.join(' / ')}`,
    );
  }

  for (const edition of expectedEditions) {
    const value = (editions as Record<string, RawEdition>)[edition];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      errors.push(`editions.${edition} 必须是 object`);
      continue;
    }
    const actualFields = Object.keys(value);
    for (const field of EDITION_FIELDS) {
      if (!actualFields.includes(field)) errors.push(`editions.${edition} 缺少字段 ${field}`);
    }
    for (const field of actualFields) {
      if (!(EDITION_FIELDS as readonly string[]).includes(field)) {
        errors.push(`editions.${edition} 含未声明字段 ${field}`);
      }
    }
    if (typeof value.surface !== 'string' || value.surface.length === 0) {
      errors.push(`editions.${edition}.surface 必须是非空字符串`);
    }
    if (typeof value.ipcPrefix !== 'string' || !/^(meka-)?plugin-market$/.test(value.ipcPrefix)) {
      errors.push(`editions.${edition}.ipcPrefix 必须是 plugin-market 或 meka-plugin-market`);
    }
    if (typeof value.versionSpace !== 'string' || !VERSION_SPACES.includes(value.versionSpace)) {
      errors.push(`editions.${edition}.versionSpace 必须是 ${VERSION_SPACES.join(' / ')}`);
    }
    if (!Array.isArray(value.fallbackVersionSpaces)) {
      errors.push(
        `editions.${edition}.fallbackVersionSpaces 必须是数组（D1 方案 2 的预留位，方案 1 下为空）`,
      );
    } else {
      for (const fallback of value.fallbackVersionSpaces) {
        if (typeof fallback !== 'string' || !VERSION_SPACES.includes(fallback)) {
          errors.push(
            `editions.${edition}.fallbackVersionSpaces 只接受 ${VERSION_SPACES.join(' / ')}`,
          );
        }
        if (fallback === value.versionSpace) {
          errors.push(`editions.${edition}.fallbackVersionSpaces 不得重复主空间`);
        }
      }
    }

    const venue = value.venue;
    if (typeof venue !== 'object' || venue === null || Array.isArray(venue)) {
      errors.push(`editions.${edition}.venue 必须是 object`);
    } else {
      const kind = venue.kind;
      if (typeof kind !== 'string' || !VENUE_KINDS.includes(kind)) {
        errors.push(`editions.${edition}.venue.kind 必须是 ${VENUE_KINDS.join(' / ')}`);
      }
      if (kind === 'endpoint-manifest' && typeof venue.endpointKey !== 'string') {
        errors.push(`editions.${edition}.venue.endpointKey 必须给出端点清单键名`);
      }
      if (kind === 'mcpr-registry' && typeof venue.source !== 'string') {
        errors.push(`editions.${edition}.venue.source 必须给出配置来源路径`);
      }
      if (typeof venue.credential !== 'string' || venue.credential.length === 0) {
        errors.push(`editions.${edition}.venue.credential 必须是非空字符串`);
      }
    }

    const identity = value.identity;
    if (typeof identity !== 'object' || identity === null || Array.isArray(identity)) {
      errors.push(`editions.${edition}.identity 必须是 object`);
    } else {
      const identityKeys = Object.keys(identity);
      const declaredIdentityKeys =
        edition === 'cindy'
          ? ['header', 'source', 'upstreamSyncBaseline', 'devOverride', 'spaceHeader']
          : ['header', 'source', 'devOverride', 'spaceHeader'];
      for (const key of declaredIdentityKeys) {
        if (!identityKeys.includes(key))
          errors.push(`editions.${edition}.identity 缺少字段 ${key}`);
      }
      for (const key of identityKeys) {
        if (!declaredIdentityKeys.includes(key)) {
          errors.push(`editions.${edition}.identity 含未声明字段 ${key}`);
        }
      }
      if (identity.header !== CINDY_CLIENT_VERSION_HEADER) {
        errors.push(
          `editions.${edition}.identity.header 必须等于协议常量 ${CINDY_CLIENT_VERSION_HEADER}`,
        );
      }
      if (edition === 'cindy') {
        if (
          typeof identity.source !== 'string' ||
          !identity.source.startsWith('upstreamSyncBaseline')
        ) {
          errors.push(
            `editions.cindy.identity.source 必须以 upstreamSyncBaseline 为主来源`,
          );
        }
        const baseline = identity.upstreamSyncBaseline;
        if (typeof baseline !== 'object' || baseline === null || Array.isArray(baseline)) {
          errors.push('editions.cindy.identity.upstreamSyncBaseline 必须是 object');
        } else {
          const baselineRecord = baseline as Record<string, unknown>;
          const declaredBaselineKeys = ['version', 'upstreamCommit', 'syncedAt'];
          for (const key of declaredBaselineKeys) {
            if (!(key in baselineRecord)) {
              errors.push(`editions.cindy.identity.upstreamSyncBaseline 缺少字段 ${key}`);
            }
          }
          for (const key of Object.keys(baselineRecord)) {
            if (!declaredBaselineKeys.includes(key)) {
              errors.push(`editions.cindy.identity.upstreamSyncBaseline 含未声明字段 ${key}`);
            }
          }
          if (
            typeof baselineRecord.version !== 'string' ||
            !isValidCindyVersion(baselineRecord.version) ||
            isVersionlessCindyVersion(baselineRecord.version)
          ) {
            errors.push(
              'editions.cindy.identity.upstreamSyncBaseline.version 必须是合法非哨兵版本号',
            );
          }
          if (
            typeof baselineRecord.upstreamCommit !== 'string' ||
            !/^[0-9a-f]{40}$/.test(baselineRecord.upstreamCommit)
          ) {
            errors.push(
              'editions.cindy.identity.upstreamSyncBaseline.upstreamCommit 必须是 40 位小写 commit SHA',
            );
          }
          if (
            typeof baselineRecord.syncedAt !== 'string' ||
            !/^\d{4}-\d{2}-\d{2}$/.test(baselineRecord.syncedAt)
          ) {
            errors.push(
              'editions.cindy.identity.upstreamSyncBaseline.syncedAt 必须是 YYYY-MM-DD 日期',
            );
          }
        }
      } else if (
        typeof identity.source !== 'string' ||
        !identity.source.startsWith('app.getVersion()')
      ) {
        errors.push(`editions.${edition}.identity.source 必须以 app.getVersion() 为主来源`);
      }

      const devOverride = identity.devOverride;
      if (typeof devOverride !== 'object' || devOverride === null || Array.isArray(devOverride)) {
        errors.push(`editions.${edition}.identity.devOverride 必须是 object`);
      } else {
        const devOverrideRecord = devOverride as Record<string, unknown>;
        const declaredDevOverrideKeys = ['env', 'appliesWhen', 'purpose'];
        for (const key of declaredDevOverrideKeys) {
          if (!(key in devOverrideRecord)) {
            errors.push(`editions.${edition}.identity.devOverride 缺少字段 ${key}`);
          }
        }
        for (const key of Object.keys(devOverrideRecord)) {
          if (!declaredDevOverrideKeys.includes(key)) {
            errors.push(`editions.${edition}.identity.devOverride 含未声明字段 ${key}`);
          }
        }
        if (devOverrideRecord.env !== PLUGIN_CLIENT_VERSION_OVERRIDE_ENV) {
          errors.push(
            `editions.${edition}.identity.devOverride.env 必须等于运行期常量 ${PLUGIN_CLIENT_VERSION_OVERRIDE_ENV}`,
          );
        }
        if (
          typeof devOverrideRecord.appliesWhen !== 'string' ||
          !devOverrideRecord.appliesWhen.includes('!app.isPackaged')
        ) {
          errors.push(
            `editions.${edition}.identity.devOverride.appliesWhen 必须写明仅非打包生效（!app.isPackaged）`,
          );
        }
      }

      const spaceHeader = identity.spaceHeader;
      if (typeof spaceHeader !== 'object' || spaceHeader === null || Array.isArray(spaceHeader)) {
        errors.push(`editions.${edition}.identity.spaceHeader 必须是 object`);
      } else {
        const spaceHeaderRecord = spaceHeader as Record<string, unknown>;
        const spaceHeaderKeys = Object.keys(spaceHeaderRecord);
        const declaredSpaceHeaderKeys = ['name', 'enabled'];
        for (const key of declaredSpaceHeaderKeys) {
          if (!spaceHeaderKeys.includes(key)) {
            errors.push(`editions.${edition}.identity.spaceHeader 缺少字段 ${key}`);
          }
        }
        for (const key of spaceHeaderKeys) {
          if (!declaredSpaceHeaderKeys.includes(key)) {
            errors.push(`editions.${edition}.identity.spaceHeader 含未声明字段 ${key}`);
          }
        }
        if (spaceHeaderRecord.name !== CINDY_PLUGIN_SPACE_HEADER) {
          errors.push(
            `editions.${edition}.identity.spaceHeader.name 必须等于协议常量 ${CINDY_PLUGIN_SPACE_HEADER}`,
          );
        }
        if (typeof spaceHeaderRecord.enabled !== 'boolean') {
          errors.push(`editions.${edition}.identity.spaceHeader.enabled 必须是 boolean`);
        }
      }
    }

    if (typeof value.projectionOwner !== 'string' || value.projectionOwner.length === 0) {
      errors.push(`editions.${edition}.projectionOwner 必须是非空字符串`);
    }
    if (typeof value.dataDomain !== 'string' || value.dataDomain.length === 0) {
      errors.push(`editions.${edition}.dataDomain 必须是非空字符串`);
    }
    if (
      typeof value.ledgerFile !== 'string' ||
      !/^plugin-market\/[a-z0-9.-]+\.json$/.test(value.ledgerFile)
    ) {
      errors.push(`editions.${edition}.ledgerFile 必须是 plugin-market/<name>.json`);
    }
  }

  const policy = root.versionlessPolicy;
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
    errors.push('versionlessPolicy 必须是 object');
  } else {
    const record = policy as Record<string, unknown>;
    if (record.sentinel !== '0.0.0') errors.push('versionlessPolicy.sentinel 必须是 0.0.0');
    if (record.identityKind !== 'unversioned') {
      errors.push('versionlessPolicy.identityKind 必须是 unversioned');
    }
    if (
      typeof record.reportedVersion !== 'string' ||
      !record.reportedVersion.includes('app.getVersion()') ||
      !record.reportedVersion.includes('不做归一化')
    ) {
      errors.push(
        'versionlessPolicy.reportedVersion 必须说明「app.getVersion() 原值透传、不做归一化」（与 resolvePluginClientIdentity 一致）',
      );
    }
    if (typeof record.projectionEffect !== 'string' || record.projectionEffect.length === 0) {
      errors.push('versionlessPolicy.projectionEffect 必须说明该身份在投影侧的后果');
    }
  }

  return errors;
}

function loadArtifact(): Record<string, unknown> {
  return JSON.parse(readRepoFile(ARTIFACT_PATH)) as Record<string, unknown>;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(
      /(^|[^:])\/\/[^\n]*/gm,
      (match, prefix: string) => prefix + ' '.repeat(match.length - prefix.length),
    );
}

function collectRuntimeSources(relativeDir: string): string[] {
  const absoluteDir = path.join(REPO_ROOT_PATH, relativeDir);
  const collected: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        walk(absolute);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name)) continue;
      collected.push(path.relative(REPO_ROOT_PATH, absolute).replace(/\\/g, '/'));
    }
  };
  walk(absoluteDir);
  return collected;
}

describe('插件分发声明工件（config/plugin-distribution.json）', () => {
  it('可解析，schemaVersion 与 shape 合法，cindy / meka 两个 edition 覆盖完整', () => {
    const artifact = loadArtifact();
    expect(collectShapeErrors(artifact)).toEqual([]);
  });

  it('默认终态按 D1 方案 1（单空间），但结构能表达方案 2 的过渡期双空间', () => {
    const artifact = loadArtifact();
    const editions = artifact.editions as Record<string, { fallbackVersionSpaces: string[] }>;
    for (const edition of PLUGIN_EDITIONS) {
      expect(editions[edition].fallbackVersionSpaces).toEqual([]);
    }
    const transition = structuredClone(artifact) as Record<string, unknown>;
    const transitionEditions = transition.editions as Record<
      string,
      { fallbackVersionSpaces: string[] }
    >;
    transitionEditions.meka.fallbackVersionSpaces = ['cindy'];
    expect(collectShapeErrors(transition)).toEqual([]);
  });

  it('工件里的版本空间与运行期身份解析一一对应（edition 是唯一新增轴）', () => {
    const artifact = loadArtifact();
    const editions = artifact.editions as Record<string, { versionSpace: string }>;
    for (const edition of PLUGIN_EDITIONS) {
      expect(editions[edition].versionSpace).toBe(
        resolvePluginClientIdentity({ edition, appVersion: '1.2.3' }).versionSpace,
      );
    }
  });

  it('工件内不出现任何地址字面量，也不出现端点清单里的地址值（只引用键名）', () => {
    const artifact = loadArtifact();
    const artifactText = readRepoFile(ARTIFACT_PATH);
    expect(findAbsoluteOrigins(artifactText)).toEqual([]);

    const endpointManifest = JSON.parse(readRepoFile('config/endpoint.json')) as Record<
      string,
      unknown
    >;
    for (const manifestPath of ['config/endpoint.json', 'config/endpoint.global.json']) {
      const manifest = JSON.parse(readRepoFile(manifestPath)) as Record<string, unknown>;
      for (const value of Object.values(manifest)) {
        if (typeof value !== 'string' || !value.includes('://')) continue;
        expect(artifactText).not.toContain(value);
      }
    }

    const editions = artifact.editions as Record<string, { venue: Record<string, unknown> }>;
    expect(Object.keys(endpointManifest)).toContain(editions.cindy.venue.endpointKey);
    expect(editions.meka.venue).not.toHaveProperty('endpointKey');
    expect(editions.meka.venue).toHaveProperty('source');
  });

  it('工件不被任何运行期模块 import（防止它演化成客户端二次筛选的输入）', () => {
    const quotedArtifactReference = /['"`][^'"`\n]*plugin-distribution[^'"`\n]*['"`]/;

    expect(
      quotedArtifactReference.test("require('../../../config/plugin-distribution.json')"),
    ).toBe(true);
    expect(quotedArtifactReference.test('await import(`config/plugin-distribution.json`)')).toBe(
      true,
    );
    expect(
      quotedArtifactReference.test(stripComments('// 见 config/plugin-distribution.json')),
    ).toBe(false);
    expect(quotedArtifactReference.test(stripComments('/* 见 plugin-distribution 工件 */'))).toBe(
      false,
    );
    expect(
      quotedArtifactReference.test(
        stripComments("// 说明\nconst p = 'config/plugin-distribution.json';"),
      ),
    ).toBe(true);

    const corpus = collectRuntimeSources('apps/desktop/src');
    expect(corpus.length).toBeGreaterThan(100);
    const offenders = corpus.filter((file) =>
      quotedArtifactReference.test(stripComments(readRepoFile(file))),
    );
    expect(offenders).toEqual([]);
  });
});

describe('工件与代码枚举不漂移', () => {
  it('Renderer surface 枚举与工件的 surface 声明双向覆盖', () => {
    const surfaceSource = readRepoFile(SURFACE_SOURCE_PATH);
    const declaration = /export type PluginMarketSurface = ([^;]+);/.exec(surfaceSource);
    expect(declaration).not.toBeNull();
    const codeSurfaces = [...(declaration?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map(
      (match) => match[1],
    );
    expect(codeSurfaces.length).toBeGreaterThan(0);

    const artifact = loadArtifact();
    const editions = artifact.editions as Record<string, { surface: string }>;
    const declaredSurfaces = PLUGIN_EDITIONS.map((edition) => editions[edition].surface);
    expect([...declaredSurfaces].sort()).toEqual([...codeSurfaces].sort());
    expect(new Set(declaredSurfaces).size).toBe(declaredSurfaces.length);
    expect(editions.cindy.surface).toBe('plugins');
    expect(editions.meka.surface).toBe('meka');
    expect(surfaceSource).toMatch(
      /surface === 'meka'\s*\?\s*channels\.mekaPluginMarket\s*:\s*channels\.pluginMarket/,
    );
  });

  it('两组 IPC 前缀与工件的 ipcPrefix 声明双向覆盖', () => {
    const channelSource = [
      readRepoFile(REGISTER_SOURCE_PATH),
      readRepoFile(SHARED_MARKET_PATH),
    ].join('\n');
    const codePrefixes = [
      ...new Set(
        [...channelSource.matchAll(/'(meka-plugin-market|plugin-market):/g)].map(
          (match) => match[1],
        ),
      ),
    ];
    expect(codePrefixes.length).toBeGreaterThan(0);

    const artifact = loadArtifact();
    const editions = artifact.editions as Record<string, { ipcPrefix: string }>;
    const declaredPrefixes = PLUGIN_EDITIONS.map((edition) => editions[edition].ipcPrefix);
    expect([...declaredPrefixes].sort()).toEqual([...codePrefixes].sort());
    expect(new Set(declaredPrefixes).size).toBe(declaredPrefixes.length);
    expect(editions.cindy.ipcPrefix).toBe('plugin-market');
    expect(editions.meka.ipcPrefix).toBe('meka-plugin-market');
  });

  it('dataDomain 与账本落点一致（两个渠道各自的数据域不交叉）', () => {
    const artifact = loadArtifact();
    const editions = artifact.editions as Record<
      string,
      { dataDomain: string; ledgerFile: string }
    >;
    const ledgerSources: Record<string, string> = {
      cindy: readRepoFile(SERVICE_SOURCE_PATH),
      meka: readRepoFile(MEKA_LEDGER_SOURCE_PATH),
    };
    for (const edition of PLUGIN_EDITIONS) {
      const ledgerFile = editions[edition].ledgerFile;
      const [directory, fileName] = ledgerFile.split('/');
      expect(ledgerSources[edition]).toContain(`'${directory}'`);
      expect(ledgerSources[edition]).toContain(`'${fileName}'`);
    }
    expect(readRepoFile(REGISTER_SOURCE_PATH)).toContain('getMekaLedger()');
    expect(readRepoFile(REGISTER_SOURCE_PATH)).not.toContain("'meka-ledger.v1.json'");
    expect(editions.cindy.dataDomain).not.toBe(editions.meka.dataDomain);
    expect(editions.cindy.ledgerFile).not.toBe(editions.meka.ledgerFile);
  });

  it('cindy-brain 只消费 mekaLedger 的访问点，不自拼 Meka 账本路径', () => {
    const cindyBrainRoot = 'apps/desktop/src/main/cindy-brain';
    const resolverSource = readRepoFile(`${cindyBrainRoot}/connectionAudienceResolver.ts`);
    const indexSource = readRepoFile(`${cindyBrainRoot}/index.ts`);
    for (const source of [resolverSource, indexSource]) {
      expect(source).not.toMatch(
        /ownerScopedUserDataPath\s*\(\s*'plugin-market'\s*,\s*'meka-ledger/,
      );
    }
    expect(indexSource).toMatch(
      /import \{[^}]*\breadMekaMarketInstallation\b[^}]*\} from '\.\.\/plugin-market\/mekaLedger\.js'/,
    );
  });
});

describe('渠道构造点的身份收口（源码级断言）', () => {
  const registerSource = readRepoFile(REGISTER_SOURCE_PATH);
  const serviceSource = readRepoFile(SERVICE_SOURCE_PATH);
  const apiSource = readRepoFile(API_SOURCE_PATH);
  const desktopApiSource = readRepoFile(DESKTOP_API_SOURCE_PATH);
  const identitySource = readRepoFile(IDENTITY_SOURCE_PATH);

  it('两条市场渠道从 clientIdentity 取版本，Desktop 使用自己的 API 工厂', () => {
    expect(registerSource).toContain("new MekaPluginMarketApi(pluginClientVersionReader('meka'),");
    expect(serviceSource).toContain('this.api = api ?? desktopMarketFactory().createApi();');
    expect(desktopMarketFactory().createApi()).toBeInstanceOf(PluginMarketApi);
    expect(desktopApiSource).toContain("pluginClientVersionReader('cindy'),");
    expect(apiSource).toMatch(/constructor\(identityVersionReader: \(\) => string,\s*private readonly ports: MekaPluginMarketPorts\)/);
    expect(apiSource).toMatch(/},\s*identityVersionReader,/);
  });

  it('两个 Desktop 渠道仅在声明的空间头开关打开时提供各自 edition', () => {
    expect(registerSource).toContain(
      "getSpaceHeader: () => PLUGIN_SPACE_HEADER_ENABLED ? pluginSpaceHeaderValue('meka') : undefined",
    );
    expect(desktopApiSource).toContain(
      "() => PLUGIN_SPACE_HEADER_ENABLED ? pluginSpaceHeaderValue('cindy') : undefined",
    );
  });

  it('空间头只在 ON 时按渠道 edition 取值，且取值来自身份解析的同一轴（不新造映射表）', () => {
    for (const edition of PLUGIN_EDITIONS) {
      expect(pluginSpaceHeaderValue(edition)).toBe(
        resolvePluginClientIdentity({ edition, appVersion: '1.2.3' }).edition,
      );
    }
    expect(pluginSpaceHeaderValue('cindy')).toBe('cindy');
    expect(pluginSpaceHeaderValue('meka')).toBe('meka');
    expect(CINDY_PLUGIN_SPACE_HEADER).toBe('x-cindy-plugin-space');
  });

  it('工件 identity.spaceHeader 与运行期开关双向绑定（任一侧漂移即红灯）', () => {
    const artifact = loadArtifact();
    const editions = artifact.editions as Record<
      string,
      { identity: { spaceHeader: { name: string; enabled: boolean } } }
    >;
    expect(PLUGIN_SPACE_HEADER_ENABLED).toBe(false);
    for (const edition of PLUGIN_EDITIONS) {
      const spaceHeader = editions[edition].identity.spaceHeader;
      expect(spaceHeader.name).toBe(CINDY_PLUGIN_SPACE_HEADER);
      expect(spaceHeader.enabled).toBe(PLUGIN_SPACE_HEADER_ENABLED);
    }
  });

  it('运行期开关是模块常量（默认 false），没有运行期翻转入口', () => {
    expect(identitySource).toContain('export const PLUGIN_SPACE_HEADER_ENABLED: boolean = false;');
    const assignments = [
      ...identitySource.matchAll(/PLUGIN_SPACE_HEADER_ENABLED[^=\n]*=\s*([^;\n]+)/g),
    ].map((match) => match[1].trim());
    expect(assignments).toEqual(['false']);
    const spaceHeaderSources = collectRuntimeSources(MARKET_SOURCE_ROOT).filter((file) =>
      readRepoFile(file).includes('CINDY_PLUGIN_SPACE_HEADER'),
    );
    expect(spaceHeaderSources).toEqual([API_SOURCE_PATH]);
  });

  it('工件 upstreamSyncBaseline 与运行期 MEKA_UPSTREAM_CINDY_SYNC_BASELINE 双向绑定', () => {
    const artifact = loadArtifact();
    const editions = artifact.editions as Record<
      string,
      { identity: { upstreamSyncBaseline?: typeof MEKA_UPSTREAM_CINDY_SYNC_BASELINE } }
    >;
    expect(editions.cindy.identity.upstreamSyncBaseline).toEqual(MEKA_UPSTREAM_CINDY_SYNC_BASELINE);
    expect(editions.meka.identity.upstreamSyncBaseline).toBeUndefined();
  });

  it('app.getVersion() 在 plugin-market 里只有一个身份读取处', () => {
    const appVersionCall = /(?<!`)app\.getVersion\(\)/;
    const pluginMarketSources = collectRuntimeSources(MARKET_SOURCE_ROOT);
    const versionSources = pluginMarketSources.filter((file) =>
      appVersionCall.test(readRepoFile(file)),
    );
    const localSharingSource = `${MARKET_SOURCE_ROOT}/localSharing.ts`;
    expect([...versionSources].sort()).toEqual([IDENTITY_SOURCE_PATH, localSharingSource].sort());
    const localSharingFile = readRepoFile(localSharingSource);
    expect(localSharingFile.match(/(?<!`)app\.getVersion\(\)/g) ?? []).toHaveLength(1);
    expect(localSharingFile).toContain("'x-cindy-version': app.getVersion()");
    expect(localSharingFile).not.toContain('CINDY_CLIENT_VERSION_HEADER');
    expect(identitySource).toContain('basePluginClientVersionForEdition(edition, app.getVersion())');
    expect(identitySource).toContain('readPluginClientIdentity(edition).reportedVersion');
  });
});

it('Desktop 默认工厂上报同步基线与迁移头，空间头默认关闭', async () => {
  vi.mocked(serverApiFetch).mockResolvedValueOnce({
    schemaVersion: 2,
    plugins: [],
    nextCursor: null,
  });

  await desktopMarketFactory().createApi().listAll();

  expect(serverApiFetch).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^\/api\/plugins\?/),
    expect.objectContaining({
      headers: {
        [CINDY_CLIENT_VERSION_HEADER]: MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
        'x-cindy-plugin-migrations': 'simulator-id-v1',
      },
    }),
  );
});

describe('插件客户端身份解析（RFC §6.1：身份可复现）', () => {
  it('发布包身份可复现：versioned / 0.0.x 落在 cindy-meka 空间', () => {
    expect(resolvePluginClientIdentity({ edition: 'meka', appVersion: '0.0.25' })).toEqual({
      edition: 'meka',
      versionSpace: 'cindy-meka',
      header: CINDY_CLIENT_VERSION_HEADER,
      reportedVersion: '0.0.25',
      identityKind: 'versioned',
    });
  });

  it('源码包身份可复现：unversioned / 0.0.0 / cindy-meka，与发布包的差异只在 identityKind', () => {
    const release = resolvePluginClientIdentity({ edition: 'meka', appVersion: '0.0.25' });
    const source = resolvePluginClientIdentity({ edition: 'meka', appVersion: '0.0.0' });
    expect(source).toMatchObject({
      versionSpace: 'cindy-meka',
      reportedVersion: '0.0.0',
      identityKind: 'unversioned',
    });
    expect(source.versionSpace).toBe(release.versionSpace);
    expect(source.identityKind).not.toBe(release.identityKind);
  });

  it('cindy edition 仍在上游线上（现状语义不变）', () => {
    expect(resolvePluginClientIdentity({ edition: 'cindy', appVersion: '0.1.61' })).toMatchObject({
      versionSpace: 'cindy',
      reportedVersion: '0.1.61',
      identityKind: 'versioned',
    });
  });

  it('两个 space 的 versionless 都上报 0.0.0（预期行为，不是缺陷）', () => {
    for (const edition of PLUGIN_EDITIONS) {
      expect(resolvePluginClientIdentity({ edition, appVersion: '0.0.0' })).toMatchObject({
        reportedVersion: '0.0.0',
        identityKind: 'unversioned',
      });
    }
    expect(
      resolvePluginClientIdentity({ edition: 'cindy', appVersion: '0.0.0-dev' }).identityKind,
    ).toBe('unversioned');
  });

  it('哨兵形态原样上报，不做归一化（0.0.0-* 与 0.0.0 是同一判定的不同写法）', () => {
    for (const edition of PLUGIN_EDITIONS) {
      for (const sentinel of ['0.0.0', '0.0.0-dev', '0.0.0-dev.1', '0.0.0-local']) {
        expect(resolvePluginClientIdentity({ edition, appVersion: sentinel })).toMatchObject({
          reportedVersion: sentinel,
          identityKind: 'unversioned',
        });
      }
    }
    expect(
      resolvePluginClientIdentity({ edition: 'meka', appVersion: '0.0.25-rc.1' }),
    ).toMatchObject({ reportedVersion: '0.0.25-rc.1', identityKind: 'versioned' });
  });
  it('同一输入唯一确定，且允许打包形态显式声明 versionless 而不必靠数值猜', () => {
    const input = { edition: 'meka', appVersion: '0.0.25' } as const;
    expect(resolvePluginClientIdentity(input)).toEqual(resolvePluginClientIdentity(input));
    expect(resolvePluginClientIdentity({ ...input, versionless: true })).toMatchObject({
      reportedVersion: '0.0.25',
      identityKind: 'unversioned',
    });
  });

  it('上游市场渠道上报已同步上游基线版本，Meka 市场渠道仍上报 app.getVersion()', () => {
    expect(basePluginClientVersionForEdition('cindy', '0.0.29')).toBe(
      MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
    );
    expect(basePluginClientVersionForEdition('cindy', '0.0.0')).toBe(
      MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
    );
    expect(basePluginClientVersionForEdition('meka', '0.0.29')).toBe('0.0.29');
    expect(basePluginClientVersionForEdition('meka', '0.0.0')).toBe('0.0.0');

    expect(pluginClientVersionReader('cindy')()).toBe(MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version);
    expect(readPluginClientIdentity('cindy')).toMatchObject({
      edition: 'cindy',
      versionSpace: 'cindy',
      reportedVersion: MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version,
      identityKind: 'versioned',
    });

    expect(pluginClientVersionReader('meka')()).toBe(app.getVersion());
    expect(readPluginClientIdentity('meka')).toMatchObject({
      edition: 'meka',
      versionSpace: 'cindy-meka',
      reportedVersion: app.getVersion(),
    });
  });
});

describe('dev 上报版本覆盖（XDT_PLUGIN_CLIENT_VERSION：仅非打包生效）', () => {
  it('非打包 + 合法覆盖 ⇒ 上报覆盖值且 identityKind = versioned', () => {
    const override = applyDevPluginIdentityOverride({
      appVersion: '0.0.0',
      isPackaged: false,
      overrideRaw: '0.0.25',
    });
    expect(override).toEqual({ reportedVersion: '0.0.25', source: 'dev-override' });
    expect(
      resolvePluginClientIdentity({ edition: 'meka', appVersion: override.reportedVersion }),
    ).toEqual({
      edition: 'meka',
      versionSpace: 'cindy-meka',
      header: CINDY_CLIENT_VERSION_HEADER,
      reportedVersion: '0.0.25',
      identityKind: 'versioned',
    });
  });

  it('非打包 + 未设覆盖 ⇒ 仍是 app.getVersion()（0.0.0 ⇒ unversioned，行为不变）', () => {
    expect(
      applyDevPluginIdentityOverride({
        appVersion: '0.0.0',
        isPackaged: false,
        overrideRaw: undefined,
      }),
    ).toEqual({ reportedVersion: '0.0.0', source: 'app-version' });
    expect(resolvePluginClientIdentity({ edition: 'meka', appVersion: '0.0.0' }).identityKind).toBe(
      'unversioned',
    );
    expect(readPluginClientIdentity('meka')).toEqual(
      resolvePluginClientIdentity({ edition: 'meka', appVersion: app.getVersion() }),
    );
  });

  it('打包 + 设了覆盖 ⇒ 忽略覆盖（连非法值也忽略，生产路径不读该开关）', () => {
    for (const overrideRaw of ['0.0.25', '', 'not-a-version', '0.0.0']) {
      expect(
        applyDevPluginIdentityOverride({ appVersion: '0.0.30', isPackaged: true, overrideRaw }),
      ).toEqual({ reportedVersion: '0.0.30', source: 'app-version' });
    }
  });

  it('非打包 + 非法值 ⇒ 抛错（含空值；不许静默回退成 0.0.0）', () => {
    for (const overrideRaw of ['not-a-version', 'v0.0.25', '0.0', '0.0.25.1', '', '  ']) {
      expect(() =>
        applyDevPluginIdentityOverride({ appVersion: '0.0.0', isPackaged: false, overrideRaw }),
      ).toThrow(PLUGIN_CLIENT_VERSION_OVERRIDE_ENV);
    }
  });

  it('非打包 + versionless 哨兵 ⇒ 抛错（传哨兵等于没开）', () => {
    for (const overrideRaw of ['0.0.0', '0.0.0-dev.1']) {
      expect(() =>
        applyDevPluginIdentityOverride({ appVersion: '0.0.0', isPackaged: false, overrideRaw }),
      ).toThrow(/哨兵|versionless/);
    }
  });

  it('接线：非打包下 readPluginClientIdentity / 读取器上报覆盖值，且不改 app.getVersion()', () => {
    expect(Boolean(app.isPackaged)).toBe(false);
    const appVersion = app.getVersion();
    vi.stubEnv(PLUGIN_CLIENT_VERSION_OVERRIDE_ENV, '0.0.25');

    expect(readPluginClientIdentity('meka')).toMatchObject({
      reportedVersion: '0.0.25',
      identityKind: 'versioned',
    });
    expect(pluginClientVersionReader('cindy')()).toBe('0.0.25');
    expect(app.getVersion()).toBe(appVersion);
  });
});
