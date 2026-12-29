import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  savePath: '',
  shares: [] as Array<{
    shareId: string;
    providerId: string;
    hostDeviceId: string;
    members: Array<{
      memberId: string;
      displayName: string;
      status: 'active' | 'paused';
      joinedAt: string;
    }>;
  }>,
  notes: {} as Record<string, string>,
}));

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: vi.fn(() => ({ id: 1 })),
  },
  dialog: {
    showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: state.savePath })),
  },
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: 'owner-1', ownerGeneration: 1 }),
}));
vi.mock('../../authManager.js', () => ({
  getDeviceId: () => 'dev-local',
}));
vi.mock('../../provider-group/managementScope.js', () => ({
  captureProviderManagementScope: () => () => undefined,
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: vi.fn(),
}));
vi.mock('../invoke-context.js', () => ({
  getDeviceLinkInvokeContext: () => null,
}));
vi.mock('../providerShareApi.js', () => ({
  providerShareApi: {
    listOwned: vi.fn(async () => Object.assign([...state.shares], {
      authorityIncomplete: false,
      unavailableShareIds: [],
      authorityCurrent: () => true,
    })),
  },
}));
vi.mock('../providerShareMemberNotes.js', () => ({
  providerShareMemberNotes: {
    readStrict: vi.fn(async () => ({ ...state.notes })),
  },
}));

import { exportProviderShareRoster } from '../providerShareRosterExport.js';

let tempDir = '';

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-roster-export-'));
  state.savePath = path.join(tempDir, 'roster.csv');
  state.shares = [
    {
      shareId: 'sh-1',
      providerId: 'anthropic',
      hostDeviceId: 'dev-local',
      members: [
        { memberId: 'm-psb', displayName: 'GuChao', status: 'active', joinedAt: '2026-12-28T00:00:00.000Z' },
        { memberId: 'm-same', displayName: 'Alice', status: 'paused', joinedAt: '2026-12-28T00:01:00.000Z' },
        { memberId: 'm-manual', displayName: 'Bob', status: 'active', joinedAt: '2026-12-28T00:02:00.000Z' },
      ],
    },
  ];
  state.notes = {
    'm-psb': 'PSB:顾超',
    'm-same': 'PSB:Alice',
    'm-manual': '手写备注',
  };
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('exportProviderShareRoster member note sanitization', () => {
  it('strips legacy PSB: prefix, clears duplicate-name PSB notes, and preserves manual notes in exported CSV', async () => {
    await exportProviderShareRoster(
      { sender: {} } as unknown as IpcMainInvokeEvent,
      'anthropic',
      { dataOwnerId: 'owner-1', ownerGeneration: 1 },
    );

    const csv = fs.readFileSync(state.savePath, 'utf8');
    const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('"m-psb","GuChao","顾超","active"');
    expect(lines[2]).toContain('"m-same","Alice","","paused"');
    expect(lines[3]).toContain('"m-manual","Bob","手写备注","active"');
    expect(csv).not.toContain('PSB:');
  });
});
