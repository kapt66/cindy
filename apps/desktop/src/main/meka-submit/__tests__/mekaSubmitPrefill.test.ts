import { describe, expect, it } from 'vitest';
import { buildMekaSubmitPrefill } from '../mekaSubmitPrefill.js';
import type { MekaSubmitWorkspaceFacts } from '../mekaSubmitAdapters.js';
import type { MekaPsbSubmission } from '../../meka-psb/mekaPsbSubmitClient.js';

// Unit. The native submission contract requires one-screen readiness from
// verified facts only. Adapter tests stop before decisions about reviewers and
// review identity. Minimal counterexamples are fabricated paths and a fourth reviewer.
const mekaCapabilities = { jira: 'configured', p4: 'configured', gitlab: 'configured', syncEnabled: true } as const;
const mekaPeople = ['one', 'two', 'three', 'four'].map(name => ({ name, email: name + '@test.invalid', disciplines: ['program'] }));
const mekaP4 = {
  available: true, warnings: [], directory: '/project',
  files: [{ path: '/project/source.ts', relativePath: 'source.ts', changelist: 42 }],
  changelists: { 42: { description: 'GAME-7 fix', jiraKeys: ['GAME-7'], verified: true } },
} satisfies NonNullable<MekaSubmitWorkspaceFacts['p4']>;
const mekaFacts = { workspace: null, git: [], p4: mekaP4 } satisfies MekaSubmitWorkspaceFacts;
const mekaUrl = 'https://review.test/reviews/17';

describe('Meka native prefill', () => {
  it.each([0, 1, 3, 4])('requires one through three program reviewers (%s)', count => {
    const { draft } = buildMekaSubmitPrefill({ facts: mekaFacts, capabilities: mekaCapabilities, people: mekaPeople,
      hints: { reviewersHint: mekaPeople.slice(0, count).map(person => person.email) } });
    const ready = count === 1 || count === 3;
    expect(draft).toMatchObject({ status: ready ? 'ready' : 'needs_input', drilldown: 'none', canConfirm: ready,
      ticket: { key: 'GAME-7' }, targets: [{ selectedPaths: ['source.ts'], review: { mode: 'create' } }] });
    expect(draft.missingItems.map(item => item.field)).toEqual(ready ? [] : ['reviewers']);
  });

  it('matches physical paths without guessing a second target or trusting invented files', () => {
    const facts: MekaSubmitWorkspaceFacts = { ...mekaFacts,
      p4: { ...mekaP4, changelists: {}, files: [
        { path: '/project/a.ts', relativePath: 'a.ts', changelist: 42 },
        { path: '/project/b.ts', relativePath: 'b.ts', changelist: 43 },
      ] } };
    const ambiguous = buildMekaSubmitPrefill({ facts, hints: { touchedFiles: ['fabricated.ts'] }, people: mekaPeople });
    expect(ambiguous.draft.missingItems.map(item => item.field)).toEqual(['ticket', 'scope', 'reviewers']);
    const matching = buildMekaSubmitPrefill({ facts, hints: { touchedFiles: ['/project/a.ts', 'fabricated.ts'] } });
    expect(matching.draft.targets.map(target => target.selectedPaths)).toEqual([['a.ts'], []]);
  });

  it('uses separate PSB review decisions on the P4 and Git targets', () => {
    const submission: MekaPsbSubmission = {
      id: 'sub', jiraKey: 'GAME-7', jira: { key: 'GAME-7', summary: 'Fix', status: 'Open', statusCategory: 'todo',
        url: null, error: null, observedAt: 1 },
      stale: false, updatedAt: 1,
      artifacts: [{ id: 'review', title: 'Review 17', kind: 'p4_review', provider: 'p4', repoKey: 'p4:game', unitKey: '',
        externalId: '17', externalUrl: mekaUrl, sourceBranch: null, targetBranch: null, headSha: null,
        reviewId: 17, changeList: 42, state: 'needsReview', active: true, committed: false,
        lastError: null, lastObservedAt: 1, providerStateKnown: true }],
      nextAction: { mode: 'append', reason: 'existing', kind: 'p4_review', provider: 'p4',
        repoKey: 'p4:game', targetBranch: null, artifactId: 'review', externalId: '17', sourceBranch: null },
    };
    const { draft } = buildMekaSubmitPrefill({ facts: { ...mekaFacts, git: [{
      projectId: 'project', instanceId: 'worker', available: true, warnings: [], policy: { targetBranch: 'main', allowedTypes: ['fix'] },
      current: {}, registeredSubmodules: [], repositories: [{ available: true, warnings: [],
        files: [{ path: 'git.ts', relativePath: 'git.ts' }] }],
    }] }, capabilities: mekaCapabilities, people: mekaPeople, submissions: [submission],
    hints: { touchedFiles: ['git.ts'], reviewersHint: ['one@test.invalid'] } });
    expect(draft).toMatchObject({ status: 'ready', gitType: 'fix', targets: [
      { kind: 'p4', review: { mode: 'append', reviewId: 17 } }, { kind: 'git', review: { mode: 'create' } },
    ] });
  });
});
