import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const read = (relative: string): string =>
  readFileSync(resolve(__dirname, relative), 'utf8').replace(/\r\n/g, '\n');

const sidebarUpperSource = read('../CCAgentSidebarUpper.tsx');
const newMakerDraftSource = read('../NewMakerDraftRoute.tsx');

const CONFIRM_CALL = 'if (!(await confirmBeforeNewMekaSession())) return;';

describe('Meka plugin update prompt wiring', () => {
  it('asks before both sidebar new-session actions and nowhere else in the sidebar', () => {
    expect(sidebarUpperSource).toContain(
      "import { useMekaPluginUpdatePrompt } from './hooks/useMekaPluginUpdatePrompt';",
    );
    expect(sidebarUpperSource).toContain(
      'const { confirmBeforeNewMekaSession } = useMekaPluginUpdatePrompt();',
    );
    const calls = [...sidebarUpperSource.matchAll(/await confirmBeforeNewMekaSession\(\)/g)].map(
      (match) => match.index ?? -1,
    );
    expect(calls).toHaveLength(2);

    const regularStart = sidebarUpperSource.indexOf('const handleCreateRegularMeka =');
    const formalStart = sidebarUpperSource.indexOf('const handleCreateFormalMeka =');
    expect(regularStart).toBeGreaterThan(-1);
    expect(formalStart).toBeGreaterThan(regularStart);
    expect(calls[0]).toBeGreaterThan(regularStart);
    expect(calls[0]).toBeLessThan(formalStart);
    expect(calls[1]).toBeGreaterThan(formalStart);
    const regularHandler = sidebarUpperSource.slice(regularStart, formalStart);
    const formalEnd = sidebarUpperSource.indexOf('\n  });', formalStart);
    expect(formalEnd).toBeGreaterThan(calls[1]);
    const formalHandler = sidebarUpperSource.slice(formalStart, formalEnd);
    for (const [handler, nextAction] of [
      [regularHandler, "navigate('/cc-agent/new'"],
      [formalHandler, 'setFormalMekaProject(project)'],
    ]) {
      const confirmAt = handler.indexOf(CONFIRM_CALL);
      expect(confirmAt).toBeGreaterThanOrEqual(0);
      expect(handler.indexOf(nextAction)).toBeGreaterThan(confirmAt);
    }
  });

  it('asks before switching the draft when a Meka project is selected', () => {
    expect(newMakerDraftSource).toContain(
      "import { useMekaPluginUpdatePrompt } from './hooks/useMekaPluginUpdatePrompt';",
    );
    const branchStart = newMakerDraftSource.indexOf("if (source === 'meka-project') {");
    expect(branchStart).toBeGreaterThan(-1);
    const confirmAt = newMakerDraftSource.indexOf(CONFIRM_CALL, branchStart);
    expect(confirmAt).toBeGreaterThan(branchStart);
    expect(
      newMakerDraftSource.indexOf('mekaSelection.projects.find', confirmAt),
    ).toBeGreaterThan(confirmAt);
  });
});
