import { describe, expect, it } from 'vitest';

import {
  hasMekaAssistantBinding,
  isMekaAssistantSession,
} from '../mekaAssistantSession.js';

describe('isMekaAssistantSession', () => {
  it.each([
    ['complete binding with an ordinary kind', { workspaceKind: 'project', mekaProjectId: 'p', mekaRoleId: 'r' }, true],
    ['complete binding with the dialogue kind', { workspaceKind: 'dialogue', mekaProjectId: 'p', mekaRoleId: 'r' }, true],
    ['legacy meka kind without binding', { workspaceKind: 'meka', mekaProjectId: null, mekaRoleId: null }, true],
    ['legacy role marker only', { workspaceKind: null, mekaRole: 'planner' }, true],
    ['ordinary task', { workspaceKind: 'project', mekaProjectId: null, mekaRoleId: null, mekaRole: null }, false],
    ['half binding (project only)', { workspaceKind: 'project', mekaProjectId: 'p', mekaRoleId: null }, false],
    ['half binding (role only)', { workspaceKind: 'project', mekaProjectId: null, mekaRoleId: 'r' }, false],
    ['remote workspace session with legacy meka kind', { workspaceKind: 'meka', remoteHostId: 'psb:abc', mekaProjectId: null, mekaRoleId: null }, false],
    ['remote workspace session with legacy role marker', { workspaceKind: null, remoteHostId: 'psb:abc', mekaRole: 'planner' }, false],
    ['malformed psb identity', { workspaceKind: 'meka', remoteHostId: 'psb:', mekaProjectId: null, mekaRoleId: null }, true],
    ['missing session', null, false],
  ] as const)('classifies %s as Meka assistant', (_name, session, expected) => {
    expect(isMekaAssistantSession(session)).toBe(expected);
  });
});

describe('hasMekaAssistantBinding', () => {
  it('requires both ids, not just one', () => {
    expect(hasMekaAssistantBinding({ mekaProjectId: 'p', mekaRoleId: 'r' })).toBe(true);
    expect(hasMekaAssistantBinding({ mekaProjectId: 'p' })).toBe(false);
    expect(hasMekaAssistantBinding({ mekaRoleId: 'r' })).toBe(false);
    expect(hasMekaAssistantBinding({ mekaRole: 'planner' })).toBe(false);
    expect(hasMekaAssistantBinding(undefined)).toBe(false);
  });
});
