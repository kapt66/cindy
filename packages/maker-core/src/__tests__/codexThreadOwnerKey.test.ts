import { describe, expect, it } from 'vitest';

import { codexThreadOwnerKey } from '../maker.js';

describe('codexThreadOwnerKey', () => {
  it('prefers agentDeviceId over remoteHostId so combined MCPR/PSB sessions never collide with container Codex threads', () => {
    expect(codexThreadOwnerKey({ agentDeviceId: 'share:hub-1', remoteHostId: 'mcpr:inst-1' })).toBe('device:share:hub-1');
    expect(codexThreadOwnerKey({ agentDeviceId: 'share:hub-1', remoteHostId: 'psb:sess-1' })).toBe('device:share:hub-1');
    expect(codexThreadOwnerKey({ agentDeviceId: 'peer-1' })).toBe('device:peer-1');
  });

  it('falls back to remoteHostId when agentDeviceId is absent and undefined for local sessions', () => {
    expect(codexThreadOwnerKey({ remoteHostId: 'mcpr:inst-1' })).toBe('mcpr:inst-1');
    expect(codexThreadOwnerKey({ remoteHostId: 'psb:sess-1' })).toBe('psb:sess-1');
    expect(codexThreadOwnerKey({})).toBeUndefined();
  });
});
