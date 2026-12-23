import path from 'node:path';

import { BRAND_IDENTITY, type CindyRegion } from '@cindy/maker-shared/brand-identity';

const RELEASE_EDITIONS: readonly CindyRegion[] = ['global', 'cn'];
const HOST_PROFILE_NAMES: readonly string[] = ['global', 'cn', 'dev'];
const HOST_DATA_DIR_NAME = `${BRAND_IDENTITY.userDataDirName}Host`;
const LEGACY_HOST_DATA_DIR_NAME = 'CindyHost';
const COEXISTING_DESKTOP_DIR_NAMES: readonly string[] = ['CindyGlobal', 'Cindy'];

export function peerEditionUserDataDirs(userDataDir: string | null | undefined): string[] {
  if (!userDataDir) return [];
  const own = path.resolve(userDataDir);
  const parent = path.dirname(own);
  const candidates: string[] = [];
  if (HOST_PROFILE_NAMES.includes(path.basename(own))) {
    for (const edition of RELEASE_EDITIONS) {
      candidates.push(path.join(parent, edition));
    }
    const parentName = path.basename(parent);
    const peerHostParentName = parentName === HOST_DATA_DIR_NAME
      ? LEGACY_HOST_DATA_DIR_NAME
      : parentName === LEGACY_HOST_DATA_DIR_NAME
        ? HOST_DATA_DIR_NAME
        : null;
    if (peerHostParentName && peerHostParentName !== parentName) {
      const peerHostParent = path.join(path.dirname(parent), peerHostParentName);
      for (const edition of RELEASE_EDITIONS) {
        candidates.push(path.join(peerHostParent, edition));
      }
    }
  } else {
    for (const edition of RELEASE_EDITIONS) {
      candidates.push(path.join(parent, BRAND_IDENTITY.userDataDirNameByRegion[edition]));
    }
    for (const name of COEXISTING_DESKTOP_DIR_NAMES) {
      candidates.push(path.join(parent, name));
    }
  }
  return [...new Set(candidates)].filter((dir) => dir !== own);
}

export function peerEditionPiSessionRoots(peerUserDataDirs: readonly string[]): string[] {
  return peerUserDataDirs.map((dir) => path.join(dir, 'pi-agent-home', 'sessions'));
}

export function peerEditionCodexHomes(peerUserDataDirs: readonly string[]): string[] {
  return peerUserDataDirs.map((dir) => path.join(dir, 'codex-home'));
}
