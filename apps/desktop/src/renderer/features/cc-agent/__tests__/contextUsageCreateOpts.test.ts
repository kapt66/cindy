import { describe, expect, it } from 'vitest';

import { buildContextUsageCreateOpts } from '../contextUsageCreateOpts';

describe('buildContextUsageCreateOpts', () => {
  it('omits extraDirs and writableDirs even when the session carries Host library slots', () => {
    const result = buildContextUsageCreateOpts({
      session: {
        agentKind: 'cc',
        workingDir: '/workspace/project',
        model: 'claude-sonnet-4-6',
        orcaRole: 'lead',
        effort: 'high',
        permissionMode: 'ask',
        remoteHostId: 'psb:inst-1',
        sdkSessionId: 'sdk-123',
        extraDirs: ['/user/ref', 'cindy-library:/var/plugin-library'],
        writableDirs: ['/user/out'],
      } as Parameters<typeof buildContextUsageCreateOpts>[0]['session'] & {
        extraDirs: string[];
        writableDirs: string[];
      },
      fastMode: false,
      userPrompt: 'custom prompt',
      makerMemoryEnabled: true,
      remoteDeviceId: null,
    });

    expect(result).toEqual({
      agentKind: 'claude-code',
      workingDir: '/workspace/project',
      model: 'claude-sonnet-4-6',
      orcaRole: 'lead',
      effort: 'high',
      fastMode: false,
      permissionMode: 'ask',
      userPrompt: 'custom prompt',
      makerMemoryEnabled: true,
      displayReasoning: 'summarized',
      remoteHostId: 'psb:inst-1',
      resumeSessionId: 'sdk-123',
    });
    expect('extraDirs' in (result as Record<string, unknown>)).toBe(false);
    expect('writableDirs' in (result as Record<string, unknown>)).toBe(false);
  });

  it('maps pi sessions, omits makerMemoryEnabled for remote devices, and returns undefined without workingDir', () => {
    expect(
      buildContextUsageCreateOpts({
        session: {
          agentKind: 'pi',
          workingDir: '/workspace/pi',
          model: 'pi-model',
          orcaRole: null,
          effort: 'medium',
          permissionMode: 'default',
          remoteHostId: null,
          sdkSessionId: null,
        },
        fastMode: 'ultrafast',
        userPrompt: '',
        makerMemoryEnabled: true,
        remoteDeviceId: 'device-2',
      }),
    ).toEqual({
      agentKind: 'pi',
      workingDir: '/workspace/pi',
      model: 'pi-model',
      orcaRole: null,
      effort: 'medium',
      fastMode: 'ultrafast',
      permissionMode: 'default',
      userPrompt: '',
      displayReasoning: 'summarized',
    });

    expect(
      buildContextUsageCreateOpts({
        session: null,
        fastMode: false,
        userPrompt: '',
        makerMemoryEnabled: false,
        remoteDeviceId: null,
      }),
    ).toBeUndefined();
  });
});
