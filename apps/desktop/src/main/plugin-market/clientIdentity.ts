import { app } from 'electron';

import {
  CINDY_CLIENT_VERSION_HEADER,
  isValidCindyVersion,
  isVersionlessCindyVersion,
} from '@cindy/plugin-protocol';

export const PLUGIN_EDITIONS = ['cindy', 'meka'] as const;

export type PluginEdition = (typeof PLUGIN_EDITIONS)[number];

export type PluginVersionSpace = 'cindy' | 'cindy-meka';

export type PluginClientIdentityKind = 'versioned' | 'unversioned';

const PLUGIN_VERSION_SPACES: Record<PluginEdition, PluginVersionSpace> = {
  cindy: 'cindy',
  meka: 'cindy-meka',
};

export const MEKA_UPSTREAM_CINDY_SYNC_BASELINE = {
  version: '0.1.172',
  upstreamCommit: 'd84f8278c1666f9738c0b2aeb2e73b7dda4c50bf',
  syncedAt: '2026-12-10',
} as const;

export function basePluginClientVersionForEdition(
  edition: PluginEdition,
  appVersion: string,
): string {
  return edition === 'cindy' ? MEKA_UPSTREAM_CINDY_SYNC_BASELINE.version : appVersion;
}

const PLUGIN_VERSION_HEADER = CINDY_CLIENT_VERSION_HEADER;

export const PLUGIN_SPACE_HEADER_ENABLED: boolean = false;

export interface PluginClientIdentity {
  edition: PluginEdition;
  versionSpace: PluginVersionSpace;
  header: typeof CINDY_CLIENT_VERSION_HEADER;
  reportedVersion: string;
  identityKind: PluginClientIdentityKind;
}

export interface PluginClientIdentityInput {
  edition: PluginEdition;
  appVersion: string;
  versionless?: boolean;
}

export function resolvePluginClientIdentity({
  edition,
  appVersion,
  versionless,
}: PluginClientIdentityInput): PluginClientIdentity {
  const unversioned = versionless ?? isVersionlessCindyVersion(appVersion);
  return {
    edition,
    versionSpace: PLUGIN_VERSION_SPACES[edition],
    header: PLUGIN_VERSION_HEADER,
    reportedVersion: appVersion,
    identityKind: unversioned ? 'unversioned' : 'versioned',
  };
}

export type PluginSpaceHeaderValue = PluginEdition;

export function pluginSpaceHeaderValue(edition: PluginEdition): PluginSpaceHeaderValue {
  return edition;
}

export const PLUGIN_CLIENT_VERSION_OVERRIDE_ENV = 'XDT_PLUGIN_CLIENT_VERSION';

export interface DevPluginIdentityOverrideInput {
  appVersion: string;
  isPackaged: boolean;
  overrideRaw: string | undefined;
}

export type DevPluginIdentityOverrideSource = 'app-version' | 'dev-override';

export interface DevPluginIdentityOverrideResult {
  reportedVersion: string;
  source: DevPluginIdentityOverrideSource;
}

export function applyDevPluginIdentityOverride({
  appVersion,
  isPackaged,
  overrideRaw,
}: DevPluginIdentityOverrideInput): DevPluginIdentityOverrideResult {
  if (isPackaged) return { reportedVersion: appVersion, source: 'app-version' };
  if (overrideRaw === undefined) return { reportedVersion: appVersion, source: 'app-version' };

  const raw = overrideRaw.trim();
  if (!isValidCindyVersion(raw)) {
    throw new Error(
      `${PLUGIN_CLIENT_VERSION_OVERRIDE_ENV} 必须是合法的 Cindy 版本号形态（如 0.0.25），实得 ${JSON.stringify(overrideRaw)}；` +
        '请改成合法版本号，或取消该环境变量（留空不等于未设置）。',
    );
  }
  if (isVersionlessCindyVersion(raw)) {
    throw new Error(
      `${PLUGIN_CLIENT_VERSION_OVERRIDE_ENV} 不能是 versionless 哨兵 ${JSON.stringify(raw)}：` +
        '该开关的用途是复现**版本化**的发布身份（发布版上报真实 0.0.x、identityKind=versioned）；' +
        '传哨兵等于没开——市场仍会按"版本无关"无条件放行，复现结论是假的。',
    );
  }
  return { reportedVersion: raw, source: 'dev-override' };
}

export function readPluginClientIdentity(edition: PluginEdition): PluginClientIdentity {
  const baseVersion = basePluginClientVersionForEdition(edition, app.getVersion());
  const override = applyDevPluginIdentityOverride({
    appVersion: baseVersion,
    isPackaged: app.isPackaged,
    overrideRaw: process.env[PLUGIN_CLIENT_VERSION_OVERRIDE_ENV],
  });
  return resolvePluginClientIdentity({ edition, appVersion: override.reportedVersion });
}

export function pluginClientVersionReader(edition: PluginEdition): () => string {
  return () => readPluginClientIdentity(edition).reportedVersion;
}
