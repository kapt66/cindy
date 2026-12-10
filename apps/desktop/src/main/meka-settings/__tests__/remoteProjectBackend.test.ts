import { afterEach, expect, it, vi } from 'vitest';
import { buildPsbWorkspaceHostId, parsePsbWorkspaceHostId, REMOTE_PROJECT_BACKEND_ENV } from '../../../shared/remoteProjectBackend.js';
import { resolveRemoteProjectBackend } from '../remoteProjectBackend.js';
import { createMekaP4SettingsService } from '../service.js';

afterEach(() => vi.unstubAllEnvs());

it('uses a valid environment override, then config, then MCPRouter', () => {
  expect(resolveRemoteProjectBackend('psb', { [REMOTE_PROJECT_BACKEND_ENV]: 'mcpr' }))
    .toEqual({ remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'env' });
  expect(resolveRemoteProjectBackend('psb', { [REMOTE_PROJECT_BACKEND_ENV]: 'invalid' }))
    .toEqual({ remoteProjectBackend: 'psb', remoteProjectBackendSource: 'config' });
  for (const configured of [undefined, 'unrecognized']) {
    expect(resolveRemoteProjectBackend(configured, {}))
      .toEqual({ remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'default' });
  }
});

it('reserves only valid workspace IDs for Worker target references', () => {
  expect(parsePsbWorkspaceHostId(buildPsbWorkspaceHostId('ws_1'))).toBe('ws_1');
  for (const id of ['psb:ws_1', 'psb-workspace:', 'psb-workspace: ../ws', 'psb-workspace:a/b', null]) {
    expect(parsePsbWorkspaceHostId(id)).toBeNull();
  }
});

it('writes a v1 config atomically, preserving other fields and the effective override', async () => {
  vi.stubEnv(REMOTE_PROJECT_BACKEND_ENV, '');
  let config = JSON.stringify({ schemaVersion: 1, futureExtension: 2 });
  let temp = '';
  const service = createMekaP4SettingsService({
    configPath: 'meka-assistant-settings.json',
    readFile: async () => config,
    mkdir: async () => undefined,
    writeFile: async (_, contents) => { temp = contents; },
    rename: async () => { config = temp; },
  });
  await expect(service.getRemoteProjectBackend()).resolves.toBe('mcpr');
  vi.stubEnv(REMOTE_PROJECT_BACKEND_ENV, 'mcpr');
  await expect(service.setRemoteProjectBackend('psb')).resolves.toMatchObject({
    remoteProjectBackend: 'mcpr', remoteProjectBackendSource: 'env',
  });
  expect(JSON.parse(config)).toEqual({ schemaVersion: 1, futureExtension: 2, remoteProjectBackend: 'psb' });
  vi.stubEnv(REMOTE_PROJECT_BACKEND_ENV, '');
  await expect(service.getRemoteProjectBackend()).resolves.toBe('psb');
  config = JSON.stringify({ schemaVersion: 2, futureExtension: 3 });
  await expect(service.setRemoteProjectBackend('psb')).rejects.toThrow('read-only');
  expect(JSON.parse(config)).toEqual({ schemaVersion: 2, futureExtension: 3 });
});
