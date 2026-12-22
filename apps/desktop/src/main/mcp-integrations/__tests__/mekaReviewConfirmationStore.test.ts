import { describe, expect, it } from 'vitest';
import { isValidMekaGitTargetId } from '../../../shared/meka-review-submit.js';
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
    expect(targetScopeHash({ ...scope, scope: { ...scope.scope, workspaceId: 'psb:ws-1' } }, 'win32'))
      .not.toBe(targetScopeHash({ ...scope, scope: { ...scope.scope, workspaceId: 'psb:ws-2' } }, 'win32'));
    expect(targetScopeHash({ ...scope, scope: { ...scope.scope, workspaceId: 'psb:ws-1' } }, 'win32'))
      .not.toBe(binding.targetScopeHash);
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

  it('authorizes only the bound P4 review, account, session, Jira, reviewers and revert choice', () => {
    const store = createMekaReviewConfirmationStore();
    const target = { ...scope, dataOwnerId: 'account', sessionId: 'attempt-session', scope: { ...scope.scope, updateReviewId: '72' } };
    const options = { runId: 'run-1', jiraKey: 'saga-30', reviewers: Object.freeze(['B@example.test', 'a@example.test']), revertAfterSubmit: true };
    const token = store.issueAutomationConfirmation(target, options);
    const bound = { ...binding, sessionId: target.sessionId, targetScopeHash: targetScopeHash(target) };
    const request = { ...selection, keepLocalEdits: false };
    for (const wrong of [
      { dataOwnerId: 'other' }, { sessionId: 'ordinary' }, { vcsKind: 'gitlab_mr' as const },
      { targetScopeHash: targetScopeHash({ ...target, scope: { ...target.scope, updateReviewId: '73' } }) },
    ]) {
      expect(store.claim(token, { ...bound, ...wrong }, request, true)).toBeUndefined();
    }
    for (const wrong of [{ jiraKey: 'SAGA-31' }, { reviewers: ['a@example.test'] }, { keepLocalEdits: true }]) {
      expect(store.claim(token, bound, { ...request, ...wrong }, true)).toBeUndefined();
    }
    const claim = store.claim(token, bound, request, true)!;
    expect(claim).toEqual({ token, revertAfterSubmit: true });
    expect(store.claim(token, bound, request, false)).toBeUndefined();
    expect(store.consume(claim, false)).toBe(true);
    expect(store.consume(claim, false)).toBe(false);
    store.release(claim);
    expect(store.claim(token, bound, request, true)).toBeUndefined();
  });

  it('binds Git authorization to the exact instance and path set and enforces expiry at publication', () => {
    let time = 100;
    const store = createMekaReviewConfirmationStore(() => time);
    const target = { dataOwnerId: 'account', sessionId: 'attempt-session', vcsKind: 'gitlab_mr' as const,
      scope: { instanceId: 'repo-1', paths: ['src/a.ts', 'src/b.ts'] } };
    const token = store.issueAutomationConfirmation(target, { ...selection, runId: 'run-1', ttlMs: 40 });
    const gitBinding = { ...binding, sessionId: target.sessionId, vcsKind: target.vcsKind, targetScopeHash: targetScopeHash(target) };
    for (const changed of [{ instanceId: 'repo-2' }, { paths: ['src/a.ts'] }, { paths: undefined }]) {
      const targetScopeHashChanged = targetScopeHash({ ...target, scope: { ...target.scope, ...changed } });
      expect(store.claim(token, { ...gitBinding, targetScopeHash: targetScopeHashChanged }, selection, false)).toBeUndefined();
    }
    const reordered = targetScopeHash({ ...target, scope: { ...target.scope, paths: ['src/b.ts', 'src/a.ts'] } });
    const claim = store.claim(token, { ...gitBinding, targetScopeHash: reordered }, selection, false)!;
    expect(claim).toEqual({ token, revertAfterSubmit: false });
    time += 40;
    expect(store.consume(claim, false)).toBe(false);
    store.release(claim);
    expect(store.claim(token, gitBinding, selection, true)).toBeUndefined();
  });

  it('rejects automated authorization through the interactive issuer and requires a concrete scope', () => {
    const store = createMekaReviewConfirmationStore();
    const interactive = { ...modal };
    Object.assign(interactive, { mode: 'automation_scoped' });
    expect(() => store.issue(binding, interactive)).toThrow('Invalid interactive review confirmation mode');
    const owner = { dataOwnerId: 'account', sessionId: 'attempt-session' };
    const options = { ...selection, runId: 'run-1' };
    expect(() => store.issueAutomationConfirmation({ ...owner, ...scope }, options)).toThrow('Invalid automation review confirmation scope');
    expect(() => store.issueAutomationConfirmation({ ...owner, vcsKind: 'gitlab_mr', scope: { instanceId: 'repo' } }, options))
      .toThrow('Invalid automation review confirmation scope');
  });

  it('allows empty jiraKey and reviewers only for automation_scoped and strictly binds them during claim', () => {
    const store = createMekaReviewConfirmationStore();
    const target = { ...scope, dataOwnerId: 'account', sessionId: 'attempt-session', scope: { ...scope.scope, updateReviewId: '72' } };
    const bound = { ...binding, sessionId: target.sessionId, targetScopeHash: targetScopeHash(target) };
    expect(() => store.issueAutomationConfirmation(target, { runId: 'run-1', jiraKey: 'invalid', reviewers: [] }))
      .toThrow('Invalid automation review confirmation scope');
    expect(() => store.issueAutomationConfirmation(target, { runId: 'run-1', jiraKey: '', reviewers: ['   '] }))
      .toThrow('Invalid automation review confirmation scope');
    const token = store.issueAutomationConfirmation(target, { runId: 'run-1', jiraKey: '  ', reviewers: [] });
    expect(store.claim(token, bound, { jiraKey: 'SAGA-30', reviewers: [] }, false)).toBeUndefined();
    expect(store.claim(token, bound, { jiraKey: '', reviewers: ['reviewer@example.test'] }, false)).toBeUndefined();
    const claim = store.claim(token, bound, { jiraKey: '', reviewers: [] }, false)!;
    expect(claim).toEqual({ token, revertAfterSubmit: false });
    expect(store.consume(claim, false)).toBe(true);
    expect(store.claim(token, bound, { jiraKey: '', reviewers: [] }, false)).toBeUndefined();
  });

  it('validates MCPR and PSB Git target IDs up to 512 characters and rejects traversal or control characters', () => {
    const store = createMekaReviewConfirmationStore();
    const maxPsb = 'psb:ws-1::git:' + 'a'.repeat(512 - 'psb:ws-1::git:'.length);
    expect(isValidMekaGitTargetId('repo-1.a_b')).toBe(true);
    expect(isValidMekaGitTargetId('a'.repeat(129))).toBe(false);
    expect(isValidMekaGitTargetId(maxPsb)).toBe(true);
    expect(isValidMekaGitTargetId(maxPsb + 'a')).toBe(false);
    expect(isValidMekaGitTargetId('psb:ws-1::git:pkg/a..b')).toBe(true);
    expect(isValidMekaGitTargetId('psb-proj:p1::git:sub/pkg')).toBe(true);
    for (const invalid of ['', 'psb:', 'psb:ws-1::', 'psb:ws-1::sub/../other', 'psb:ws-1::..', 'psb:ws-1\\sub', 'psb:ws 1', 'psb:ws\u0007']) {
      expect(isValidMekaGitTargetId(invalid)).toBe(false);
    }
    const token = store.issueAutomationConfirmation({
      dataOwnerId: 'account',
      sessionId: 'attempt-session',
      vcsKind: 'gitlab_mr',
      scope: { instanceId: 'psb-proj:p1::git:sub/pkg', paths: ['src/a.ts'] },
    }, { ...selection, runId: 'run-psb' });
    expect(token).toMatch(/^[\w-]{32}$/u);
    expect(() => store.issueAutomationConfirmation({
      dataOwnerId: 'account',
      sessionId: 'attempt-session',
      vcsKind: 'gitlab_mr',
      scope: { instanceId: 'psb-proj:p1::git:../escape', paths: ['src/a.ts'] },
    }, { ...selection, runId: 'run-bad' })).toThrow('Invalid automation review confirmation scope');
  });
});
