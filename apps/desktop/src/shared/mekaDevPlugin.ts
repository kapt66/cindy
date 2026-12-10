import type { GhostManifest, GhostTrustInfo, InstalledGhost } from './ghost';

export type MekaDevPluginStatus = 'watching' | 'syncing' | 'error';

export type MekaDevPluginErrorCode = 'CONSENT_REQUIRED';

export interface MekaDevPluginItem {
  runtimeId: string;
  pluginId: string;
  sourceDir: string;
  status: MekaDevPluginStatus;
  error?: string;
  errorCode?: MekaDevPluginErrorCode;
  updatedAt?: number;
  sourceVersion?: string;
  installedVersion?: string;
  autoAcceptPermissionChanges?: boolean;
}

export interface MekaDevPluginInspection {
  sourceDir: string;
  manifest: GhostManifest;
  trust: GhostTrustInfo;
  packageSha256: string;
}

export type MekaDevPluginPickResult =
  | { canceled: true }
  | ({
      canceled: false;
      dataOwnerId: string;
      sessionGeneration: number;
    } & MekaDevPluginInspection);

export interface MekaDevPluginInstallRequest {
  sourceDir: string;
  expectedPackageSha256: string;
  expectedDataOwnerId: string;
  expectedSessionGeneration: number;
}

export interface MekaDevPluginInstallResult {
  ghost: InstalledGhost;
  item: MekaDevPluginItem;
}

export type MekaDevPluginPackageResult =
  | { canceled: true }
  | {
      canceled: false;
      filePath: string;
      pluginId: string;
      version: string;
    };

export interface MekaDevPluginUploadResult {
  pluginId: string;
  version: string;
  visibility: MekaPluginVisibility;
  releasePublished: boolean;
}

export const MEKA_PLUGIN_VISIBILITIES = ['private', 'shared', 'public'] as const;
export type MekaPluginVisibility = (typeof MEKA_PLUGIN_VISIBILITIES)[number];

export interface MekaDevPluginExistingRelease {
  pluginResourceId: string;
  currentReleaseId: string;
  currentVersion: string;
  visibility: MekaPluginVisibility;
  sharedUsernames: string[];
}

export interface MekaDevPluginUploadInfo {
  pluginId: string;
  version: string;
  existing: MekaDevPluginExistingRelease | null;
}

export interface MekaDevPluginUploadRequest {
  id: string;
  visibility: MekaPluginVisibility;
  sharedUsernames: string[];
  expectedCurrentReleaseId: string | null;
}

export function compareMekaPluginVersion(a: string, b: string): number {
  const segments = (version: string) =>
    version
      .trim()
      .replace(/^v(?=\d)/i, '')
      .split('.')
      .map((part) => Number(part));
  const left = segments(a);
  const right = segments(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const leftValue = Number.isFinite(left[index]) ? left[index] : 0;
    const rightValue = Number.isFinite(right[index]) ? right[index] : 0;
    const difference = leftValue - rightValue;
    if (difference !== 0) return difference;
  }
  return 0;
}
