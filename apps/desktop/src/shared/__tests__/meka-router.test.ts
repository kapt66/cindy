import { describe, expect, it } from 'vitest';

import {
  canCombineAgentDeviceWithRemoteHost,
  isAgentRunningOnOtherDevice,
} from '../meka-router.js';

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

describe('isAgentRunningOnOtherDevice', () => {
  it('returns true for agentDeviceId without remoteHostId and for combinable psb:/mcpr: hosts', () => {
    for (const kind of ['codex', 'claude-code', 'cc', 'pi', 'acp']) {
      expect(isAgentRunningOnOtherDevice(kind, 'share:hub-1', null)).toBe(true);
      expect(isAgentRunningOnOtherDevice(kind, 'share:hub-1', undefined)).toBe(true);
      expect(isAgentRunningOnOtherDevice(kind, 'share:hub-1', 'mcpr:inst-1')).toBe(true);
      expect(isAgentRunningOnOtherDevice(kind, 'share:hub-1', 'psb:sess-1')).toBe(true);
      expect(isAgentRunningOnOtherDevice(kind, 'peer-device-1', 'mcpr:inst-1')).toBe(true);
    }
  });

  it('returns false for pure SSH hosts or when agentDeviceId is absent', () => {
    for (const kind of ['codex', 'claude-code', 'cc', 'pi', 'acp']) {
      expect(isAgentRunningOnOtherDevice(kind, 'share:hub-1', 'ssh:devbox')).toBe(false);
      expect(isAgentRunningOnOtherDevice(kind, null, 'mcpr:inst-1')).toBe(false);
      expect(isAgentRunningOnOtherDevice(kind, undefined, 'psb:sess-1')).toBe(false);
      expect(isAgentRunningOnOtherDevice(kind, '', null)).toBe(false);
    }
  });
});
