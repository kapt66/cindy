import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_IDENTITY } from '@cindy/maker-shared/brand-identity';
import { peerEditionUserDataDirs } from '../peerEditions.js';

describe('peerEditionUserDataDirs', () => {
  const appData = path.resolve(path.sep, 'Users', 'tester', 'Library', 'Application Support');
  const mekaDir = path.join(appData, BRAND_IDENTITY.userDataDirName);
  const mekaDevDir = path.join(appData, BRAND_IDENTITY.userDataDirNameByRegion.dev);
  const mekaHostName = `${BRAND_IDENTITY.userDataDirName}Host`;

  it('discovers coexisting Cindy and CindyGlobal desktop profiles from Cindy Meka without returning itself', () => {
    expect(peerEditionUserDataDirs(mekaDir)).toEqual([
      path.join(appData, 'CindyGlobal'),
      path.join(appData, 'Cindy'),
    ]);
    expect(peerEditionUserDataDirs(mekaDevDir)).toEqual([
      mekaDir,
      path.join(appData, 'CindyGlobal'),
      path.join(appData, 'Cindy'),
    ]);
    expect(peerEditionUserDataDirs(null)).toEqual([]);
  });

  it('discovers sibling region and coexisting CindyHost / CindyMekaHost profiles for Host installations', () => {
    expect(peerEditionUserDataDirs(path.join(appData, mekaHostName, 'cn'))).toEqual([
      path.join(appData, mekaHostName, 'global'),
      path.join(appData, 'CindyHost', 'global'),
      path.join(appData, 'CindyHost', 'cn'),
    ]);
    expect(peerEditionUserDataDirs(path.join(appData, 'CindyHost', 'cn'))).toEqual([
      path.join(appData, 'CindyHost', 'global'),
      path.join(appData, mekaHostName, 'global'),
      path.join(appData, mekaHostName, 'cn'),
    ]);
  });
});
