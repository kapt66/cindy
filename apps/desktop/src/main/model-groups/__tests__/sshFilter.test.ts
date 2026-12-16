import { expect, it } from 'vitest';
import { createMekaTunnelModelGroupFilter } from '../sshFilter.js';

const filter = createMekaTunnelModelGroupFilter({
  codexRouting: () => null,
  hasCodexApiKey: () => false,
  hasGatewayKey: () => false,
  isProviderUpdating: () => false,
  hasMekaLease: () => false,
  readCodexEgress: async () => 'unsupported',
  claudeByok: async () => false,
  piByok: async () => false,
});

it.each(['psb:workspace', 'mcpr:workspace'])('permits native ACP only for non-shared devices on %s', async remoteHostId => {
  const eligible = filter(remoteHostId);
  const candidate = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-test' } as const;

  await expect(eligible(candidate, undefined)).resolves.toBe(true);
  await expect(eligible({ ...candidate, agentDeviceId: 'device-b' }, undefined)).resolves.toBe(true);
  await expect(eligible({ ...candidate, agentDeviceId: 'share:fixture' }, undefined)).resolves.toBe(false);
});

it.each(['psb:workspace', 'mcpr:workspace'])('refuses host-bound ACP on either execution device for %s', async remoteHostId => {
  const eligible = filter(remoteHostId);
  const candidate = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy@byok', model: 'gpt-5' } as const;

  await expect(eligible(candidate, undefined)).resolves.toBe(false);
  await expect(eligible({ ...candidate, agentDeviceId: 'device-b' }, undefined)).resolves.toBe(false);
});
