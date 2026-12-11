import { ipcMain } from 'electron';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InstalledGhost } from '../../../shared/ghost.js';
import { registerPluginMarketIpc } from '../registerIpc.js';

const mocks = vi.hoisted(() => ({
  install: vi.fn(),
  list: vi.fn(),
  markInstalled: vi.fn(),
  getSession: vi.fn(),
  boundaryPending: vi.fn(),
}));

vi.mock('../service.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../service.js')>()),
  PluginMarketService: class { install = mocks.install; },
}));
vi.mock('../mekaLedger.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../mekaLedger.js')>()),
  getMekaLedger: () => ({}),
}));
vi.mock('../../appSessionState.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../appSessionState.js')>()),
  getActiveAppSession: mocks.getSession,
  isAppSessionBoundaryPending: mocks.boundaryPending,
}));
vi.mock('../../cindy-brain/index.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../cindy-brain/index.js')>()),
  createWindowGhostInstallConsentPrompt: () => vi.fn(),
  getGhostManager: () => ({ list: mocks.list }),
  setGhostUninstallLedgerPreparer: vi.fn(),
}));
vi.mock('../../cindy-brain/ghostRecommendationStore.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../cindy-brain/ghostRecommendationStore.js')>()),
  markGhostRecommendationInstalled: mocks.markInstalled,
}));
vi.mock('../../security/trustedAppRenderer.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../security/trustedAppRenderer.js')>()),
  assertTrustedAppRendererEvent: vi.fn(),
}));

type Handler = (event: unknown, pluginId: string, options: unknown) => unknown;

const ghost = {
  manifest: { id: 'meka-workspace' },
  dir: '/test/plugins/_ns/acme/meka-workspace',
} satisfies Pick<InstalledGhost, 'dir'> & { manifest: Pick<InstalledGhost['manifest'], 'id'> };
const result = { ghost };
const session = { mode: 'cloud', dataOwnerId: 'account-a', generation: 1 };
const event = { sender: { isDestroyed: () => false, send: vi.fn() } };
const options = {
  expectedReleaseId: 'release-1',
  operationId: '00000000-0000-4000-8000-000000000001',
};

let install: Handler;

beforeAll(() => {
  const target = ipcMain as unknown as { handle(channel: string, handler: Handler): void };
  const existingHandle = target.handle;
  target.handle = (channel, handler) => {
    if (channel === 'meka-plugin-market:install') install = handler;
  };
  try {
    registerPluginMarketIpc();
  } finally {
    target.handle = existingHandle;
  }
  expect(install).toBeTypeOf('function');
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockReturnValue(session);
  mocks.boundaryPending.mockReturnValue(false);
  mocks.list.mockReturnValue([]);
  mocks.install.mockResolvedValue(result);
});

describe('Meka market install recommendations', () => {
  it('records the installed instance identity after a successful install', async () => {
    expect(await install(event, 'catalog-id', options)).toBe(result);
    expect(mocks.markInstalled).toHaveBeenCalledExactlyOnceWith('_ns__acme__meka-workspace');
    expect(mocks.install).toHaveBeenCalledBefore(mocks.markInstalled);
  });

  it('preserves recommendation history when updating an existing instance', async () => {
    mocks.list.mockReturnValue([ghost]);
    expect(await install(event, 'catalog-id', options)).toBe(result);
    expect(mocks.markInstalled).not.toHaveBeenCalled();
  });

  it('skips recording if the install completes during an account switch', async () => {
    mocks.install.mockImplementation(async () => {
      mocks.boundaryPending.mockReturnValue(true);
      return result;
    });
    expect(await install(event, 'catalog-id', options)).toBe(result);
    expect(mocks.markInstalled).not.toHaveBeenCalled();
  });

  it('returns the installation result if recommendation storage is unavailable', async () => {
    mocks.markInstalled.mockImplementation(() => { throw new Error('store unavailable'); });
    expect(await install(event, 'catalog-id', options)).toBe(result);
    expect(mocks.markInstalled).toHaveBeenCalledOnce();
  });
});
