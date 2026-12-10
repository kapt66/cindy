import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { BUILTIN_MEKA_PROJECTS, mekaDefaultRoleId } from '../../../shared/meka-projects.js';

const registerSource = readFileSync(path.resolve(__dirname, '..', 'register.ts'), 'utf8').replace(
  /\r\n?/g,
  '\n',
);

function orcaWorkerCreationWiring(): string {
  const start = registerSource.indexOf('const orcaWorkerCreationService = createOrcaWorkerCreationService({');
  const end = registerSource.indexOf('resolveWorkerTarget: resolveMekaWorkerTarget,', start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return registerSource.slice(start, end);
}

describe('Orca lead missing-role fallback wiring', () => {
  it('derives the fallback from the lead own project instead of a hardcoded role id', () => {
    const wiring = orcaWorkerCreationWiring();

    expect(wiring).toContain('getLeadSessionRow: async (leadSessionId) => {');
    expect(wiring).toContain('mekaProjectId: leadRow.mekaProjectId ?? null,');
    expect(wiring).toContain(
      '(leadRow.mekaProjectId ? mekaDefaultRoleId(leadRow.mekaProjectId) : null),',
    );
    const explicit = wiring.indexOf('leadRow.mekaRoleId ??');
    const fallback = wiring.indexOf('mekaDefaultRoleId(leadRow.mekaProjectId)');
    expect(explicit).toBeGreaterThanOrEqual(0);
    expect(fallback).toBeGreaterThan(explicit);
    expect(wiring).toContain('mekaProjectId ? mekaDefaultRoleId(');

    expect(wiring).not.toContain('general-development');
    expect(wiring).not.toContain("'saga2-default-role'");
    expect(wiring).not.toContain("\"saga2-default-role\"");
  });

  it('resolves the derived target to the role manifest the seed actually registers', () => {
    expect(mekaDefaultRoleId('saga2')).toBe('saga2-default-role');
    expect(mekaDefaultRoleId('custom-project')).toBe('custom-project-default-role');

    expect(BUILTIN_MEKA_PROJECTS).toHaveLength(1);
    for (const project of BUILTIN_MEKA_PROJECTS) {
      const roleIds = project.roles.map((role) => role.id);
      expect(roleIds).toContain(mekaDefaultRoleId(project.id));
    }

    expect(
      BUILTIN_MEKA_PROJECTS.flatMap((project) => project.roles.map((role) => role.id)),
    ).toEqual(['saga2-default-role']);
  });
});
