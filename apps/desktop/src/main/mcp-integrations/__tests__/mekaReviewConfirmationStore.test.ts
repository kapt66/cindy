import { describe, expect, it } from 'vitest';
import { createMekaReviewConfirmationStore, targetScopeHash } from '../mekaReviewConfirmationStore.js';

const target = { vcsKind: 'p4_review', scope: { workspacePath: 'C:\\Repo', files: ['b.ts', 'a.ts'] } } as const;
const scope = { ...target, scope: { ...target.scope, files: [...target.scope.files] } };
const binding = { dataOwnerId: 'account', sessionId: 'task', vcsKind: scope.vcsKind, targetScopeHash: targetScopeHash(scope, 'win32') };
const selection = { jiraKey: 'SAGA-30', reviewers: ['b@example.test', 'a@example.test'], revertAfterSubmit: false };
const modal = { ...selection, mode: 'desktop_modal' } as const;

describe('review confirmation store', () => {
  it('hashes equivalent normalized scopes while separating repositories and selected files', () => {
    expect(binding.targetScopeHash).toBe(targetScopeHash({ ...scope, scope: {
      workspacePath: 'c:/repo/', changelist: 'DEFAULT', files: ['a.ts', 'b.ts'],
    } }, 'win32'));
    expect(binding.targetScopeHash).not.toBe(targetScopeHash({ ...scope, scope: { ...scope.scope, changelist: '42' } }, 'win32'));
    const git = { vcsKind: 'gitlab_mr', scope: { instanceId: 'repo', paths: ['a', 'b'], submodulePath: 'lib/x' } } as const;
    expect(targetScopeHash({ ...git, scope: { ...git.scope, paths: ['b', 'a'], instanceName: 'Game' } }))
      .toBe(targetScopeHash({ ...git, scope: { ...git.scope, paths: ['a', 'b'] } }));
    expect(targetScopeHash({ ...git, scope: { ...git.scope, paths: ['b'], instanceName: 'Game' } }))
      .not.toBe(targetScopeHash({ ...git, scope: { ...git.scope, paths: ['a', 'b'] } }));
  });

  it('binds owner, session, scope, Jira, reviewer set and revert and makes in-flight claims exclusive', () => {
    const store = createMekaReviewConfirmationStore();
    const token = store.issue(binding, modal);
    expect(token).toMatch(/^[\w-]{32}$/u);
    for (const mismatch of [{ dataOwnerId: 'other' }, { sessionId: 'other' }, { targetScopeHash: 'different' }]) {
      expect(store.claim(token, { ...binding, ...mismatch }, selection, true)).toBeUndefined();
    }
    for (const mismatch of [{ jiraKey: 'SAGA-31' }, { reviewers: ['other@example.test'] }, { keepLocalEdits: false }]) {
      expect(store.claim(token, binding, { ...selection, ...mismatch }, true)).toBeUndefined();
    }
    const request = { jiraKey: 'saga-30', reviewers: ['A@example.test', 'b@example.test'], keepLocalEdits: true };
    const first = store.claim(token, binding, request, true)!;
    expect(first.revertAfterSubmit).toBe(false);
    expect(store.claim(token, binding, request, true)).toBeUndefined();
    store.release(first);
    const second = store.claim(token, binding, request, true)!;
    store.release(first);
    expect(store.consume(first, true)).toBe(false);
    expect(store.consume(second, true)).toBe(true);
    store.release(second);
    expect(store.claim(token, binding, request, true)).toBeUndefined();
  });

  it('blocks headless fallback if a window opens, respects ten-minute expiry and clears on account reset', () => {
    let time = 100;
    const store = createMekaReviewConfirmationStore(() => time);
    const fallback = store.issue(binding, { mode: 'headless_chat_fallback' });
    const request = { ...selection, chatConfirmed: true };
    expect(store.claim(fallback, binding, selection, false)).toBeUndefined();
    expect(store.claim(fallback, binding, request, true)).toBeUndefined();
    const claim = store.claim(fallback, binding, request, false)!;
    expect(store.consume(claim, true)).toBe(false);
    store.release(claim);
    time += 600_000;
    expect(store.claim(fallback, binding, request, false)).toBeUndefined();
    const next = store.issue(binding, modal);
    store.reset();
    expect(store.claim(next, binding, selection, false)).toBeUndefined();
  });
});
