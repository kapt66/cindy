import { describe, expect, it } from 'vitest';

import {
  classifyRemoteSessionTransport,
  isTunnelRemoteSessionTransport,
  remoteSessionHostOwnsCwd,
  remoteTransportErrorCode,
  resolveRemoteCodexCredentialMode,
  resolveRemoteTransportCapabilities,
} from '../remote-session-routing.js';
import { remoteTunnelModeForAgent } from '../remote-tunnel-dispatch.js';
import { resolveRemoteCcTunnelStartParams } from '../remote-cc-start.js';

describe('classifyRemoteSessionTransport', () => {
  it.each([
    [undefined, 'local'],
    [null, 'local'],
    ['', 'local'],
    ['mcpr:', 'mcpr'],
    ['mcpr:instance-1', 'mcpr'],
    ['psb:', 'psb'],
    ['psb:session-1', 'psb'],
    ['psb: id with space', 'psb'],
    ['PSB:upper-case-is-an-ssh-host', 'ssh'],
    ['ssh-host-1', 'ssh'],
  ] as const)('classifies %s as %s', (remoteHostId, expected) => {
    expect(classifyRemoteSessionTransport(remoteHostId)).toBe(expected);
  });
});

describe('isTunnelRemoteSessionTransport', () => {
  it.each([
    [undefined, false],
    [null, false],
    ['', false],
    ['ssh-host-1', false],
    ['mcpr:', true],
    ['mcpr:instance-1', true],
    ['psb:', true],
    ['psb:session-1', true],
    ['PSB:upper-case-is-an-ssh-host', false],
  ] as const)('classifies %s as tunnel=%s', (remoteHostId, expected) => {
    expect(isTunnelRemoteSessionTransport(remoteHostId)).toBe(expected);
  });

  it('与 classifyRemoteSessionTransport 恒等(单一判据,不是第二套前缀判断)', () => {
    const cases = ['', null, undefined, 'mcpr:', 'mcpr:x', 'psb:', 'psb:y', 'builder', 'PSB:x'];
    for (const value of cases) {
      expect(isTunnelRemoteSessionTransport(value)).toBe(
        classifyRemoteSessionTransport(value) === 'mcpr'
          || classifyRemoteSessionTransport(value) === 'psb',
      );
    }
  });
});

describe('remoteSessionHostOwnsCwd', () => {
  it.each([
    [undefined, false],
    [null, false],
    ['', false],
    ['psb:', true],
    ['psb:session-1', true],
    ['mcpr:', false],
    ['mcpr:instance-1', false],
    ['ssh-host-1', false],
    ['PSB:upper-case-is-an-ssh-host', false],
  ] as const)('hostOwnsCwd(%s) = %s', (remoteHostId, expected) => {
    expect(remoteSessionHostOwnsCwd(remoteHostId)).toBe(expected);
  });

  it('与 classifyRemoteSessionTransport 恒等（唯一判据，不手写前缀）', () => {
    for (const value of ['', null, undefined, 'psb:', 'psb:x', 'mcpr:y', 'ssh-host']) {
      expect(remoteSessionHostOwnsCwd(value)).toBe(
        classifyRemoteSessionTransport(value) === 'psb',
      );
    }
  });
});

describe('resolveRemoteCodexCredentialMode', () => {
  it.each([
    ['mcpr:', 'gateway-key'],
    ['mcpr:instance-1', 'gateway-key'],
    ['psb:', 'gateway-key'],
    ['psb:session-1', 'gateway-key'],
    ['ssh-host-1', undefined],
  ] as const)('maps %s to %s', (remoteHostId, expected) => {
    expect(resolveRemoteCodexCredentialMode(remoteHostId)).toBe(expected);
  });
});

describe('resolveRemoteTransportCapabilities', () => {
  it('describes each transport once (tag / cwd / fileOps / credential / tunnel modes)', () => {
    const expected = {
      local: { tag: 'LOCAL', ownsCwd: false, fileOpsMode: 'local', codexCredentialMode: undefined },
      ssh: { tag: 'SSH', ownsCwd: false, fileOpsMode: 'ssh', codexCredentialMode: undefined },
      mcpr: { tag: 'MCPR', ownsCwd: false, fileOpsMode: 'tunnel-exec', codexCredentialMode: 'gateway-key' },
      psb: { tag: 'PSB', ownsCwd: true, fileOpsMode: 'tunnel-exec', codexCredentialMode: 'gateway-key' },
    } as const;
    for (const [remoteHostId, transport] of [
      [undefined, 'local'],
      [null, 'local'],
      ['ssh-host-1', 'ssh'],
      ['mcpr:instance-1', 'mcpr'],
      ['psb:', 'psb'],
      ['psb:session-1', 'psb'],
    ] as const) {
      const capabilities = resolveRemoteTransportCapabilities(remoteHostId);
      expect(capabilities.transport).toBe(transport);
      expect(capabilities).toMatchObject(expected[transport]);
    }
  });

  it('maps every agent to the shared tunnel mode table for tunnel transports only', () => {
    for (const agent of ['claude-code', 'codex', 'pi'] as const) {
      expect(remoteTunnelModeForAgent('mcpr:instance-1', agent)).toBe(
        remoteTunnelModeForAgent('psb:session-1', agent),
      );
      expect(remoteTunnelModeForAgent('ssh-host-1', agent)).toBeNull();
      expect(remoteTunnelModeForAgent(undefined, agent)).toBeNull();
    }
    expect(remoteTunnelModeForAgent('psb:session-1', 'claude-code')).toBe('cc-mgr');
    expect(remoteTunnelModeForAgent('psb:session-1', 'codex')).toBe('codex-appserver');
    expect(remoteTunnelModeForAgent('psb:session-1', 'pi')).toBe('pi');
  });
});

describe('remoteTransportErrorCode', () => {
  it('tags the code with the transport that actually failed', () => {
    expect(remoteTransportErrorCode('psb:session-1', 'PI_BINARY_MISSING'))
      .toBe('[PSB_PI_BINARY_MISSING]');
    expect(remoteTransportErrorCode('mcpr:instance-1', 'PI_BINARY_MISSING'))
      .toBe('[MCPR_PI_BINARY_MISSING]');
    expect(remoteTransportErrorCode('ssh-host-1', 'PI_BINARY_MISSING'))
      .toBe('[REMOTE_PI_BINARY_MISSING]');
  });
});

describe('resolveRemoteCcTunnelStartParams', () => {
  it('sends the host-owned cwd (`.`) for every psb identity, including a malformed one', () => {
    for (const remoteHostId of ['psb:session-1', 'psb:']) {
      expect(resolveRemoteCcTunnelStartParams(remoteHostId, { cwd: '/psb-remote/ws' }))
        .toEqual({ cwd: '.' });
    }
  });

  it('keeps the real remote path for mcpr / SSH and does not mutate the input', () => {
    const params = { cwd: '/srv/repo', model: 'x' };
    expect(resolveRemoteCcTunnelStartParams('mcpr:instance-1', params)).toBe(params);
    expect(resolveRemoteCcTunnelStartParams('ssh-host-1', params)).toBe(params);
    expect(params).toEqual({ cwd: '/srv/repo', model: 'x' });
  });
});
