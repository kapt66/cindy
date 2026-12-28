import { describe, expect, it, vi } from 'vitest';
import {
  createProviderShareLink,
  type ProviderShareCreateLinkPorts,
} from '../providerShareOwnerWriteCore.js';

function createPorts(
  overrides: Partial<ProviderShareCreateLinkPorts> = {},
): ProviderShareCreateLinkPorts {
  return {
    requireRunning: vi.fn(),
    remoteControlEnabled: () => true,
    remoteInvocationAllowed: () => true,
    pluginEngineOffered: () => false,
    pluginEngineView: () => undefined,
    listProviders: vi.fn(async () => [
      {
        id: 'claude',
        name: 'Claude',
        connected: true,
        agents: [{ id: 'claude-sonnet' }],
      } as never,
    ]),
    deviceId: () => 'device-1',
    createLink: vi.fn(async () => ({
      invitation: 'inv-token',
      expiresAt: '2026-12-29T00:00:00.000Z',
      linkId: 'a'.repeat(64),
      shareId: 'share-123',
    })),
    markActive: vi.fn(),
    refresh: vi.fn(async () => {}),
    linkFor: (invitation) => `https://cindy.example/share/${invitation}`,
    ...overrides,
  };
}

describe('createProviderShareLink', () => {
  it('passes through shareId alongside link, expiresAt, and linkId when present', async () => {
    const ports = createPorts();
    const created = await createProviderShareLink('claude', ports);
    expect(created).toEqual({
      link: 'https://cindy.example/share/inv-token',
      expiresAt: '2026-12-29T00:00:00.000Z',
      linkId: 'a'.repeat(64),
      shareId: 'share-123',
    });
  });

  it('omits shareId and linkId cleanly when the server response omits them', async () => {
    const ports = createPorts({
      createLink: vi.fn(async () => ({
        invitation: 'inv-legacy',
        expiresAt: '2026-12-29T00:00:00.000Z',
      })),
    });
    const created = await createProviderShareLink('claude', ports);
    expect(created).toEqual({
      link: 'https://cindy.example/share/inv-legacy',
      expiresAt: '2026-12-29T00:00:00.000Z',
    });
    expect('shareId' in created).toBe(false);
    expect('linkId' in created).toBe(false);
  });
});
