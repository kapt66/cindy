// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  MekaWorkspaceReviewReadRequest,
  MekaWorkspaceReviewReadResult,
} from '../../../../../shared/meka-workspace-review';
import type { MekaWorkspaceGitReviewPreview } from '../../../../../shared/meka-workspace-git-review';
import { MekaWorkspaceReviewPanel } from '../MekaWorkspaceReviewPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, data?: Record<string, number | string>) =>
    key.replace('mekaWorkspaceReview.', '') + (data ? ` ${Object.values(data).join(' ')}` : '') }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('lazily reads only the selected P4 shelf in read-only mode, and keeps Git preview separate', async () => {
  const mekaP4 = vi.fn<() => MekaWorkspaceReviewReadResult>();
  const read = vi.fn(async (request: MekaWorkspaceReviewReadRequest): Promise<MekaWorkspaceReviewReadResult> =>
    request.kind === 'p4-revision' ? mekaP4()
      : request.kind === 'jira' ? { kind: 'jira', issues: [{ key: 'SAGA-230', summary: 'Window' }] }
      : { kind: 'links', tracked: true, links: [
        { id: 'git-link', title: 'Git changes', kind: 'git', repoKey: 'gitlab:host/group/project', iid: 42, baseSha: null, headSha: null },
        { id: 'p4-link', title: 'P4 changes', kind: 'p4', repoKey: 'p4:saga', reviewId: 456, shelfRevision: null, depot: null },
      ] });
  const cancel = vi.fn(async () => {});
  const getProjectBindings = vi.fn(async () => ['bound-instance']);
  const preview = vi.fn(async (): Promise<MekaWorkspaceGitReviewPreview> => ({
    kind: 'preview', canApply: false,
    version: { repositoryKey: 'gitlab:host/group/project', reviewId: 42, baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) },
    changes: [{ path: 'local.ts', status: ' M' }],
    files: [{ path: 'review.ts', action: 'modify', conflict: true }],
  }));
  vi.stubGlobal('electronAPI', {
    localDb: { sessions: { get: async () => ({ id: 'local-session', mekaProjectId: 'local-project', mekaRoleId: 'role' }) } },
    mekaWorkspaceReview: { read, cancel },
    mekaWorkspaceGitReview: { preview },
    mekaSettings: { router: { getProjectBindings, get: async () => ({ configured: true }) } },
  });
  render(<MekaWorkspaceReviewPanel sessionId="local-session" />);

  expect(screen.getByText('chooseIssue')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'title' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'preview' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'apply' })).toBeNull();
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'findJira' }));
  vi.useFakeTimers();
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: 'SA' } });
  fireEvent.change(input, { target: { value: 'SAGA' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  vi.useRealTimers();
  expect(screen.getByRole('option')).toBeTruthy();
  expect(read.mock.calls).toHaveLength(1);
  expect(read.mock.calls[0]?.[0]).toMatchObject({ kind: 'jira', query: 'SAGA', sessionId: 'local-session' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  const p4 = await screen.findByRole('radio', { name: /P4 changes/ });
  expect(screen.queryByText('chooseIssue')).toBeNull();
  expect(screen.queryByRole('button', { name: 'preview' })).toBeNull();
  fireEvent.click(p4);
  expect(mekaP4).not.toHaveBeenCalled();
  expect(read.mock.calls).toHaveLength(2);
  const previewButton = screen.getByRole('button', { name: 'preview' });
  expect(previewButton).toHaveProperty('disabled', false);
  for (const [reason, message] of [
    ['not-configured', 'p4NotConfigured'], ['approval-unverified', 'p4RevisionUnavailable'],
    ['not-authorized', 'not-authorized'],
  ] as const) {
    mekaP4.mockReturnValueOnce({ kind: 'p4-unavailable', reason });
    fireEvent.click(previewButton);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /p4ShelfFiles/ })).toBeNull();
  }
  const shelf = {
    kind: 'p4-preview', canApply: false, reviewId: 456, reviewVersion: 4, shelfChange: 9001, depot: '//fixture/main',
    files: [{ depotFile: '//fixture/main/review.txt', action: 'edit' }],
  } as const;
  mekaP4.mockReturnValueOnce({ ...shelf, reviewId: 999 });
  fireEvent.click(previewButton);
  expect(await screen.findByText('targetUnavailable')).toBeTruthy();
  mekaP4.mockReturnValueOnce(shelf);
  fireEvent.click(previewButton);
  expect(await screen.findByText('p4Version 456 4 9001')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'p4ShelfFiles (1)' })).toBeTruthy();
  expect(screen.getByText('modifyFile · //fixture/main/review.txt')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /^current / })).toBeNull();
  expect(screen.queryByRole('heading', { name: /^overwrite / })).toBeNull();
  expect(read.mock.lastCall?.[0]).toEqual({
    kind: 'p4-revision', jiraKey: 'SAGA-230', linkId: 'p4-link', sessionId: 'local-session', requestId: expect.any(String),
  });
  expect(screen.queryByRole('button', { name: 'apply' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'cleanup' })).toBeNull();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(preview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: /Git changes/ }));
  preview.mockResolvedValueOnce({ kind: 'unavailable', reason: 'version-missing' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'preview' })).toHaveProperty('disabled', false));
  expect(screen.getByText('previewTarget bound-instance')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'preview' }));
  expect(await screen.findByText('revisionUnavailable')).toBeTruthy();
  expect(getProjectBindings).toHaveBeenCalledExactlyOnceWith('local-project');
  expect(preview).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'local-session', jiraKey: 'SAGA-230', linkId: 'git-link', targetId: 'bound-instance',
  });
  fireEvent.click(screen.getByRole('button', { name: 'preview' }));
  expect(await screen.findByText('readOnlyPreview')).toBeTruthy();
  expect(screen.getByText(/local\.ts/)).toBeTruthy();
  expect(screen.getByText(/review\.ts.*fileConflict/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'apply' })).toBeNull();
  expect(mekaP4.mock.calls).toHaveLength(5);
  expect(read.mock.calls).toHaveLength(7);
});
