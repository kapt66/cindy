import { describe, expect, it } from 'vitest';

import { canCombineAgentDeviceWithRemoteHost } from '../meka-router.js';

describe('canCombineAgentDeviceWithRemoteHost', () => {
  it('allows acp, claude-code, cc, pi, and codex on psb: and mcpr: remote workspaces', () => {
    for (const host of ['psb:session-1', 'mcpr:inst-1']) {
      expect(canCombineAgentDeviceWithRemoteHost('acp', host)).toBe(true);
      expect(canCombineAgentDeviceWithRemoteHost('claude-code', host)).toBe(true);
      expect(canCombineAgentDeviceWithRemoteHost('cc', host)).toBe(true);
      expect(canCombineAgentDeviceWithRemoteHost('pi', host)).toBe(true);
      expect(canCombineAgentDeviceWithRemoteHost('codex', host)).toBe(true);
    }
  });

  it('rejects non-tunnel hosts and empty remoteHostId', () => {
    for (const host of ['ssh:devbox', '', null, undefined]) {
      expect(canCombineAgentDeviceWithRemoteHost('acp', host)).toBe(false);
      expect(canCombineAgentDeviceWithRemoteHost('claude-code', host)).toBe(false);
      expect(canCombineAgentDeviceWithRemoteHost('pi', host)).toBe(false);
      expect(canCombineAgentDeviceWithRemoteHost('codex', host)).toBe(false);
    }
  });
});
