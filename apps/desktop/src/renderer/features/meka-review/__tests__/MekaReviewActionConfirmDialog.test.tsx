/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { __testing, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';

import { createIpcError } from '../../../../shared/ipc-errors';
import type { MekaReviewActionConfirmRequest, MekaReviewDesktopSubmitBridge, MekaReviewMergePreview,
  MekaReviewMergePreviewRun } from '../../../../shared/meka-review-submit';
import { MekaReviewActionConfirmDialog } from '../MekaReviewActionConfirmDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, fallback?: string | { total?: number }) =>
      typeof fallback === 'string' ? fallback : fallback?.total === undefined ? key : key + ' · ' + fallback.total,
  }),
}));
vi.mock('@/lib/toast', () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));

const request: MekaReviewActionConfirmRequest = {
  requestId: 'review-confirm-request', reviewAction: 'force_merge', reviewTitle: '引擎变更',
  jiraKey: 'APP-42', title: '跳过审查直接合并', description: '合并前请核对受影响的提审。', confirmLabel: '直接合并',
  tone: 'warning', sessionId: 'task-1',
};
const ada = { id: 'member-1', email: 'ada@example.test', name: 'Ada', disciplines: ['program'] };

function setup(overrides: Partial<MekaReviewActionConfirmRequest> = {}, fetchMergePreview?: MekaReviewDesktopSubmitBridge['fetchMergePreview'],
  fetchFileDiff?: MekaReviewDesktopSubmitBridge['fetchFileDiff'], submitReviewAction?: MekaReviewDesktopSubmitBridge['submitReviewAction'],
  onRelogin?: () => void) {
  const bridge = { listReviewers: vi.fn(async () => ({ items: [ada] })), cancel: vi.fn(async () => ({ cancelled: true })),
    fetchMergePreview, fetchFileDiff, submitReviewAction };
  const onFinish = vi.fn();
  render(<MekaReviewActionConfirmDialog request={{ ...request, ...overrides }} bridge={bridge} onFinish={onFinish} onRelogin={onRelogin} />);
  return { bridge, onFinish };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.mocked(toast.warning).mockClear();
  vi.unstubAllGlobals();
  __testing.reset();
});

it.each([true, false, undefined])('explains upstream-first cancellation with a legacy option of %s', async defaultChecked => {
  const { onFinish } = setup({ reviewAction: 'cancel', submitTarget: { runId: 'run-1', expectedRevision: 1 },
    ...(defaultChecked !== undefined && { upstreamCloseOption: { defaultChecked, targetType: 'local_p4' } }) });
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('mekaReviewSubmit.actionCloseUpstreamHint')).toBeTruthy();
  expect(screen.getByRole('button', { name: request.confirmLabel })).toHaveProperty('disabled', false);
  expect(onFinish).not.toHaveBeenCalled();
});

it('keeps the hosted dialog open until PSB acknowledges the action', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>>>();
  const submit = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>(() => pending.promise);
  const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onReviewActionConfirmRequested']>>(() => vi.fn());
  const onDismissed = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onReviewActionConfirmDismissed']>>(() => vi.fn());
  const respond = vi.fn();
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { onOpenRequested: vi.fn(), onReviewActionConfirmRequested: onRequested,
    onReviewActionConfirmDismissed: onDismissed, respondReviewActionConfirm: respond, submitReviewAction: submit } });
  render(<MekaReviewSubmitDialogHost />);
  act(() => onRequested.mock.calls[0][0]({ ...request, reviewAction: 'cancel', submitTarget: { runId: 'run-1', expectedRevision: 1 } }));
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, cancelled: false, closeUpstreamReview: true });
  expect(screen.getByRole('button', { name: 'mekaReviewSubmit.actionSubmitting' })).toHaveProperty('disabled', true);
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog')).toBeTruthy();
  act(() => {
    pending.resolve({ ok: true, run: { id: 'run-1', revision: 2, pipelineStage: 'completed' }, outcome: 'reconciled_completed' });
    onDismissed.mock.calls[0][0]({ requestId: request.requestId });
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(respond).not.toHaveBeenCalled();
});

it.each([
  ['Swarm archive permission denied', 'Swarm archive permission denied (UPSTREAM_CLOSE_FAILED)'],
  [undefined, 'mekaReviewSubmit.actionCloseUpstreamFailed (UPSTREAM_CLOSE_FAILED)'],
])('keeps the dialog open and reports the PSB rejection in a toast (%s)', async (message, expected) => {
  const submit = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>()
    .mockResolvedValue({ ok: false, reason: 'upstream_close_failed', code: 'UPSTREAM_CLOSE_FAILED', message });
  const { onFinish } = setup({ reviewAction: 'cancel', submitTarget: { runId: 'run-1', expectedRevision: 1 } }, undefined, undefined, submit);
  await userEvent.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(toast.error).toHaveBeenLastCalledWith(expected);
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByRole('button', { name: request.confirmLabel })).toHaveProperty('disabled', false);
  expect(onFinish).not.toHaveBeenCalled();
});

it('keeps confirmation unchanged for other review actions and requires a cancel target', async () => {
  const { onFinish } = setup();
  expect(screen.queryByRole('checkbox')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false });
  cleanup();
  const cancel = setup({ reviewAction: 'cancel' });
  expect(screen.getByRole('button', { name: request.confirmLabel })).toHaveProperty('disabled', true);
  expect(cancel.onFinish).not.toHaveBeenCalled();
});

it('shows the selected review and related impact, and requires both a reason and the separate merge checkbox', async () => {
  const { onFinish } = setup({
    reason: { visible: true, required: true },
    affectedRuns: [{ runId: 'run-2', jiraKey: 'APP-43', displayTitle: '关联变更', stageLabel: '待检查', effectLabel: '稍后处理' }],
    detachConfirm: { required: true, label: '仅合并本单' },
  });
  const user = userEvent.setup();
  expect(screen.getByRole('dialog', { name: request.title })).toBeDefined();
  expect(screen.getByText('APP-42')).toBeDefined();
  expect(screen.getByText('APP-43 · 关联变更')).toBeDefined();
  expect(screen.getByText('待检查')).toBeDefined();
  expect(screen.getByText('稍后处理')).toBeDefined();
  expect(screen.getByText('0 / 512')).toBeDefined();
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  expect(confirm.disabled).toBe(true);
  await user.type(screen.getByRole('textbox'), '   ');
  await user.click(screen.getByRole('checkbox', { name: '仅合并本单' }));
  expect(confirm.disabled).toBe(true);
  await user.type(screen.getByRole('textbox'), '已核对');
  expect(screen.getByText('6 / 512')).toBeDefined();
  expect(confirm.disabled).toBe(false);
  await user.click(confirm);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, reason: '已核对', confirmDetachGroup: true });
});

it.each([
  ['', undefined],
  ['   ', undefined],
  ['  检查已就绪  ', '检查已就绪'],
] as const)('submits resume_local with optional reason %j and without a person picker', async (note, reason) => {
  const run = { id: 'run-1', revision: 2, pipelineStage: 'pending_local_check' };
  const submit = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>().mockResolvedValue({ ok: true, run });
  const { bridge, onFinish } = setup({ reviewAction: 'resume_local', tone: 'primary', title: '恢复自动审查', confirmLabel: '恢复审查',
    reason: { visible: true, required: false }, submitTarget: { runId: run.id, expectedRevision: 1 } }, undefined, undefined, submit);
  const user = userEvent.setup();
  const button = screen.getByRole('button', { name: '恢复审查' });
  expect(button.className).toContain('[--button-face-bg:var(--accent-cta-bg-pure)]');
  expect(screen.queryByText('mekaReviewSubmit.actionAssignee')).toBeNull();
  expect(button).toHaveProperty('disabled', false);
  if (note) await user.type(screen.getByRole('textbox'), note);
  await user.click(button);
  expect(submit).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, cancelled: false, ...(reason && { reason }) });
  expect(bridge.listReviewers).not.toHaveBeenCalled();
  expect(onFinish).not.toHaveBeenCalled();
});

it.each(['program', 'all'] as const)('reuses the single picker across all disciplines for %s and leaves the reason optional', async discipline => {
  const designer = { id: 'member-2', email: 'design@example.test', name: 'Bo', disciplines: ['design'] };
  const { bridge, onFinish } = setup({
    title: '申请介入', confirmLabel: '申请介入', reviewAction: 'escalate_to_program_intervention',
    assigneePicker: { required: true, discipline, placeholder: '未选择', pickerTitle: '选择经办人', pickerConfirmLabel: '选中此人' },
    reason: { visible: true, required: false },
  });
  bridge.listReviewers.mockResolvedValueOnce({ items: [ada, designer] });
  const user = userEvent.setup();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '申请介入' }).disabled).toBe(true);
  await user.click(screen.getByRole('button', { name: /未选择/ }));
  const picker = within(await screen.findByRole('dialog', { name: '选择经办人' }));
  expect(bridge.listReviewers).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task-1', requestId: expect.any(String), purpose: 'local_check_assignee' });
  await user.click(await picker.findByRole('button', { name: /Bo/ }));
  await user.click(picker.getByRole('button', { name: '选中此人' }));
  expect(screen.getByRole('button', { name: /Bo.*design@example.test/ })).toBeDefined();
  await user.click(screen.getByRole('button', { name: '申请介入' }));
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, assignee: { name: designer.name, email: designer.email } });
});

it('starts a reassignment without an assignee and rejects the original assignee before submitting', async () => {
  const submit = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>()
    .mockResolvedValue({ ok: true, run: { id: 'run-1', revision: 2, pipelineStage: 'awaiting_program_intervention' } });
  const { bridge, onFinish } = setup({
    title: '转派', confirmLabel: '确认转派', tone: 'primary', reviewAction: 'assign_program_intervention', actionMode: 'reassign',
    submitTarget: { runId: 'run-1', expectedRevision: 1 },
    assigneePicker: { required: true, currentEmail: ' ADA@EXAMPLE.TEST ', currentName: 'Ada', preselectCurrent: false },
    reason: { visible: true, required: false },
  }, undefined, undefined, submit);
  const sam = { ...ada, id: 'member-2', name: 'Sam', email: 'sam@example.test' };
  bridge.listReviewers.mockResolvedValueOnce({ items: [ada, sam] });
  const user = userEvent.setup();
  const confirm = screen.getByRole('button', { name: '确认转派' });
  expect(screen.queryByText(ada.name)).toBeNull();
  expect(confirm).toHaveProperty('disabled', true);
  await user.click(screen.getByRole('button', { name: /settings\.auxiliaryModels\.emptySlot/ }));
  const picker = within(await screen.findByRole('dialog', { name: '选择成员' }));
  const current = await picker.findByRole('button', { name: /Ada.*当前经办/ });
  expect(current.getAttribute('aria-pressed')).toBe('false');
  await user.click(current);
  await user.click(picker.getByRole('button', { name: '确定' }));
  expect(screen.getByRole('dialog', { name: '选择成员' })).toBeTruthy();
  expect(confirm).toHaveProperty('disabled', true);
  expect(toast.warning).toHaveBeenLastCalledWith('选择成员 · 当前经办 · Ada');
  expect(submit).not.toHaveBeenCalled();
  await user.click(picker.getByRole('button', { name: /Sam/ }));
  await user.click(picker.getByRole('button', { name: '确定' }));
  expect(screen.getByRole('button', { name: /Sam.*sam@example.test/ })).toBeTruthy();
  await user.click(confirm);
  expect(submit).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, cancelled: false,
    assignee: { email: sam.email, name: sam.name } });
  expect(screen.getByRole('button', { name: 'mekaReviewSubmit.actionSubmitting' })).toHaveProperty('disabled', true);
  expect(onFinish).not.toHaveBeenCalled();
});

it('keeps the current person preselected when the picker options omit preselectCurrent', async () => {
  const { onFinish } = setup({ reviewAction: 'escalate_to_program_intervention',
    assigneePicker: { required: true, currentEmail: ada.email, currentName: ada.name } });
  expect(screen.getByRole('button', { name: /Ada.*ada@example.test/ })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, assignee: { email: ada.email, name: ada.name } });
});

it.each([
  ['assign_local_check', 'primary', 'lucide-clipboard-check', 'accent-cta-bg-pure'],
  ['escalate_to_program_intervention', 'warning', 'lucide-triangle-alert', 'warning-bg-soft'],
] as const)('uses the %s confirmation with its corresponding icon and button color', (reviewAction, tone, icon, color) => {
  setup({ reviewAction, tone });
  const dialog = screen.getByRole('dialog');
  expect(dialog.querySelector('header .' + icon)).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: request.confirmLabel }).className).toContain('[--button-face-bg:var(--' + color + ')]');
});

it('shows only the cleanup and description P4 controls and leaves job metadata to the server', async () => {
  const { onFinish } = setup({ mergeOptionsEditor: {
    provider: 'p4', defaultDescription: '原说明', defaultJobs: ['JOB-1'], defaultFixStatus: 'open',
  } });
  const user = userEvent.setup();
  const description = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'mekaReviewSubmit.mergeCommitDescription' });
  const cleanup = screen.getByRole<HTMLInputElement>('checkbox', { name: 'mekaReviewSubmit.mergeCleanupPending' });
  expect(description.value).toBe('原说明');
  expect(cleanup.checked).toBe(true);
  expect(screen.getAllByRole('textbox')).toEqual([description]);
  expect(screen.queryByText('mekaReviewSubmit.mergeMoreOptions')).toBeNull();
  await user.clear(description);
  await user.type(description, '新说明');
  expect(screen.getByText('3 / 16384')).toBeDefined();
  await user.click(cleanup);
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  await user.click(confirm);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, mergeOptions: {
    p4: { cleanupPendingChangelist: false, commitDescription: '新说明' },
  } });
});

it.each([
  [{}, false, true],
  [{ defaultSquash: true, defaultRemoveSourceBranch: false }, true, false],
] as const)('returns GitLab defaults explicitly and preserves the original description (%s)', async (defaults, squash, removeSourceBranch) => {
  const { onFinish } = setup({ reviewAction: 'retry_merge',
    mergeOptionsEditor: { provider: 'gitlab', defaultDescription: '原合并说明', ...defaults } });
  const description = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'mekaReviewSubmit.mergeCommitMessage' });
  expect(description.value).toBe('原合并说明');
  expect(screen.getByText('mekaReviewSubmit.mergeTrailerHint')).toBeDefined();
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'mekaReviewSubmit.mergeSquash' }).checked).toBe(squash);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'mekaReviewSubmit.mergeRemoveSourceBranch' }).checked).toBe(removeSourceBranch);
  expect(screen.queryByText('mekaReviewSubmit.mergeMoreOptions')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, mergeOptions: {
    gitlab: { commitMessage: '原合并说明', squash, removeSourceBranch },
  } });
});

const p4: MekaReviewMergePreviewRun = {
  runId: 'run-p4', revision: 2, jiraKey: 'APP-42', displayTitle: '地图', repoKey: 'p4', repoDisplayName: '地图资源',
  remoteRepoAddress: null, targetType: 'local_p4', provider: 'p4', clNumber: 22, reviewId: '22', sourceBranch: null, targetBranch: null,
  reviewUrl: 'https://swarm.example.invalid/reviews/22', pipelineStage: 'merge_failed', stageLabel: '待合并', alreadyLanded: false,
  landedRef: null, localCheckPassed: true, unreviewedWarning: null, currentAssignee: null, isDifferentAssignee: false,
  files: Array.from({ length: 9 }, (_, index) => ({ path: 'map-' + index + '.txt', action: 'edit', protectedPath: index === 0 })),
  totalFileCount: 9, truncated: false, preflightWarnings: [], preflightBlockers: [],
  mergeOptionDefaults: { provider: 'p4', defaultDescription: '地图说明', defaultCleanupPendingChangelist: true, defaultJobs: [] },
  canApprove: true, canForceMerge: true, canRetryMerge: true,
};
const git: MekaReviewMergePreviewRun = { ...p4, runId: 'run-git', revision: 3, repoKey: 'git', repoDisplayName: '引擎',
  targetType: 'psb_remote_git', provider: 'gitlab', clNumber: null, reviewUrl: 'javascript:alert(1)', sourceBranch: 'fix/map',
  currentAssignee: ada, isDifferentAssignee: true, files: [], totalFileCount: 0,
  mergeOptionDefaults: { provider: 'gitlab', defaultCommitMessage: '引擎说明', defaultSquash: false, defaultRemoveSourceBranch: false },
};
const preview: MekaReviewMergePreview = {
  action: 'force_merge', requestedRunId: p4.runId, scopeDefault: 'group', isJointGroup: true, groupId: 'group-1', canDetachSingle: true,
  summary: { totalCount: 3, actionableCount: 2, alreadyLandedCount: 1, blockedCount: 0, unreviewedCount: 0, differentAssigneeCount: 1 },
  runs: [p4, git, { ...p4, runId: 'run-done', repoDisplayName: '已提交资源', alreadyLanded: true }],
};
const target = { mergePreviewTarget: { runId: p4.runId, expectedRevision: p4.revision } };
const p4Options = { p4: { cleanupPendingChangelist: true, commitDescription: '地图说明' } };
const jiraUrl = 'https://jira.example.invalid/browse/APP-42';

it('locks confirmation until acceptance and keeps edited text after a conflict and refresh', async () => {
  const acceptance = Promise.withResolvers<Awaited<ReturnType<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>>>();
  const submit = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['submitReviewAction']>>()
    .mockReturnValueOnce(acceptance.promise).mockResolvedValueOnce({ ok: true, run: { id: p4.runId, revision: 6, pipelineStage: 'auto_submitting' } });
  const fetch = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['fetchMergePreview']>>()
    .mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, runs: [{ ...p4, revision: 5 }, ...preview.runs.slice(1)] });
  const { onFinish } = setup({ ...target, submitTarget: target.mergePreviewTarget }, fetch, undefined, submit);
  const user = userEvent.setup();
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'mekaReviewSubmit.mergeCommitDescription' });
  expect(screen.getByText('mekaReviewSubmit.mergeTrailerHint')).toBeDefined();
  await user.clear(editor);
  await user.type(editor, 'My revised content');
  await user.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(editor.matches(':disabled')).toBe(true);
  await user.keyboard('{Escape}');
  expect(onFinish).not.toHaveBeenCalled();
  await act(async () => acceptance.resolve({ ok: false, reason: 'conflict' }));
  await screen.findByText('mekaReviewSubmit.actionConflict');
  expect(editor.value).toBe('My revised content');
  await user.click(screen.getByRole('button', { name: 'mekaReviewSubmit.mergeRefresh' }));
  expect(fetch).toHaveBeenLastCalledWith({ requestId: request.requestId, refresh: true });
  await user.click(screen.getByRole('button', { name: request.confirmLabel }));
  expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
    expectedRevisions: { 'run-p4': 5, 'run-git': 3 },
    perRunMergeOptions: { 'run-p4': { p4: { commitDescription: 'My revised content' } } },
  }));
  expect(onFinish).not.toHaveBeenCalled();
});

it.each(['preview', 'requested run'] as const)('opens the original Jira issue from the %s link', async source => {
  const openExternal = vi.fn(async () => ({ success: true }));
  vi.stubGlobal('electronAPI', { openExternal });
  setup(target, async () => source === 'preview'
    ? { ...preview, jiraUrl }
    : { ...preview, runs: [{ ...p4, jiraUrl }, ...preview.runs.slice(1)] });
  const button = await screen.findByRole('button', { name: 'mekaReviewSubmit.openJira' });
  expect(button.closest('header')).toBeDefined();
  await userEvent.click(button);
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(jiraUrl);
});

it.each([undefined, null, 'http://jira.example.invalid/browse/APP-42', 'javascript:alert(1)'])(
  'hides the Jira button for a missing or unsafe current issue link (%s)', async unsafeUrl => {
    setup(target, async () => ({ ...preview, jiraUrl: unsafeUrl,
      runs: [{ ...p4, jiraUrl: unsafeUrl }, { ...git, jiraUrl: 'https://jira.example.invalid/browse/OTHER-42' }] }));
    await screen.findByText('地图资源');
    expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.openJira' })).toBeNull();
  });

it('shows the group without inline files and returns only the outstanding repositories', async () => {
  const fetch = vi.fn(async () => preview);
  const { onFinish } = setup(target, fetch);
  const user = userEvent.setup();
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  expect(confirm.disabled).toBe(true);
  await screen.findByText('地图资源');
  expect(fetch).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId });
  expect(screen.getByText('mekaReviewSubmit.mergeLandedSkipped')).toBeDefined();
  expect(screen.queryByText('map-0.txt')).toBeNull();
  await user.click(screen.getByText('引擎'));
  expect(screen.queryByRole('button', { name: 'mekaReviewSubmit.mergeOpenGitLab' })).toBeNull();
  await user.click(confirm);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, scope: 'group', confirmDetachGroup: false,
    expectedRevisions: { 'run-p4': 2, 'run-git': 3 }, perRunMergeOptions: { 'run-p4': p4Options,
      'run-git': { gitlab: { commitMessage: '引擎说明', removeSourceBranch: false, squash: false } } } });
});

it('keeps the merge draft while browsing and retrying a cached file diff', async () => {
  const fetchDiff = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['fetchFileDiff']>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ diff: '@@ -1 +1 @@\n-old map\n+new map', truncated: true, binary: false });
  const { onFinish } = setup({ ...target, reviewTitle: '  APP-42 引擎变更  ' }, async () => preview, fetchDiff);
  const user = userEvent.setup();
  const p4Card = within((await screen.findByText('地图资源')).closest('li')!);
  expect(screen.queryByText('APP-42', { exact: true })).toBeNull();
  expect(screen.getByText('APP-42 引擎变更')).toBeDefined();
  const draft = p4Card.getByRole<HTMLTextAreaElement>('textbox', { name: 'mekaReviewSubmit.mergeCommitDescription' });
  await user.clear(draft);
  await user.type(draft, '新说明');
  const opener = p4Card.getByRole('button', { name: 'mekaReviewSubmit.mergeViewFiles' });
  await user.click(opener);
  const files = within(screen.getByRole('dialog', { name: 'mekaReviewSubmit.mergeFilesTitle' }));
  await user.click(files.getByRole('button', { name: /map-8\.txt/ }));
  await files.findByText('mekaReviewSubmit.mergeDiffFailed');
  await user.click(files.getByRole('button', { name: '重试' }));
  await files.findByText('+new map');
  expect(files.getByText('-old map').className).toContain('--diff-del-bg');
  expect(files.getByText('mekaReviewSubmit.mergeDiffTruncated')).toBeDefined();
  expect(fetchDiff).toHaveBeenLastCalledWith({ requestId: request.requestId, runId: p4.runId, path: 'map-8.txt' });
  await user.keyboard('{Escape}');
  expect(onFinish).not.toHaveBeenCalled();
  expect(draft.value).toBe('新说明');
  await user.click(opener);
  const reopened = within(screen.getByRole('dialog', { name: 'mekaReviewSubmit.mergeFilesTitle' }));
  await user.click(reopened.getByRole('button', { name: /map-8\.txt/ }));
  await reopened.findByText('+new map');
  expect(fetchDiff).toHaveBeenCalledTimes(2);
});

it('requires acknowledgement to remove one member and returns only that member', async () => {
  const { onFinish } = setup(target, async () => ({ ...preview, runs: [{ ...p4, currentAssignee: ada, isDifferentAssignee: true },
    { ...git, currentAssignee: null, isDifferentAssignee: false }, ...preview.runs.slice(2)] }));
  const user = userEvent.setup();
  await user.click(await screen.findByText('mekaReviewSubmit.mergeDetachHeading'));
  await user.click(screen.getByRole('checkbox', { name: 'mekaReviewSubmit.mergeDetachSingle' }));
  expect(screen.getByText('mekaReviewSubmit.mergeCosignRepos · 1')).toBeDefined();
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  expect(confirm.disabled).toBe(true);
  await user.click(screen.getByRole('checkbox', { name: 'mekaReviewSubmit.mergeDetachRisk' }));
  await user.click(confirm);
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: false, scope: 'single', confirmDetachGroup: true,
    expectedRevisions: { 'run-p4': 2 }, perRunMergeOptions: { 'run-p4': p4Options }, mergeOptions: p4Options });
});

it('allows a retry after a failed preview and blocks confirmation when the review changed', async () => {
  const fetch = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['fetchMergePreview']>>()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ...preview, runs: [{ ...p4, revision: 3 }, git] });
  setup(target, fetch);
  await screen.findByText('mekaReviewSubmit.mergePreviewFailed');
  await userEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByText('mekaReviewSubmit.mergePreviewStale');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel }).disabled).toBe(true);
});

it('counts an already merged single review as skipped after refresh', async () => {
  const fetch = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['fetchMergePreview']>>()
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, runs: [{ ...p4, alreadyLanded: true, localCheckPassed: false }, ...preview.runs.slice(1)] });
  setup(target, fetch);
  const user = userEvent.setup();
  await user.click(await screen.findByText('mekaReviewSubmit.mergeDetachHeading'));
  await user.click(screen.getByRole('checkbox', { name: 'mekaReviewSubmit.mergeDetachSingle' }));
  await user.click(screen.getByRole('checkbox', { name: 'mekaReviewSubmit.mergeDetachRisk' }));
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  expect(confirm.disabled).toBe(false);
  await user.click(screen.getByRole('button', { name: 'mekaReviewSubmit.mergeRefresh' }));
  expect(await screen.findByText('mekaReviewSubmit.mergeLandedSkipped')).toBeDefined();
  expect(screen.getByText('mekaReviewSubmit.mergeReadyRepos · 0')).toBeDefined();
  expect(screen.getByText('mekaReviewSubmit.mergeSkippedRepos · 1')).toBeDefined();
  expect(screen.queryByText(/mekaReviewSubmit.mergeBlockedRepos|mekaReviewSubmit.mergeUnreviewedRepos/)).toBeNull();
  expect(confirm.disabled).toBe(true);
});

it('offers sign-in from a preview authentication error instead of showing a generic failure', async () => {
  const onRelogin = vi.fn();
  const { onFinish } = setup(target, async () => {
    throw createIpcError('MEKA_REVIEW_AUTH_REQUIRED', 'Sign-in needed');
  }, undefined, undefined, onRelogin);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('mekaReviewSubmit.mergePreviewAuthRequired');
  expect(alert.parentElement?.nextElementSibling?.tagName).toBe('FOOTER');
  await userEvent.click(screen.getByRole('button', { name: 'mekaReviewSubmit.diagRelogin' }));
  expect(onRelogin).toHaveBeenCalledOnce();
  expect(onFinish).toHaveBeenCalledExactlyOnceWith({ cancelled: true });
});

it('keeps the edited draft and places refresh failure and retry next to confirmation', async () => {
  const fetch = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['fetchMergePreview']>>()
    .mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(preview);
  setup(target, fetch);
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'mekaReviewSubmit.mergeCommitDescription' });
  const user = userEvent.setup();
  await user.clear(editor);
  await user.type(editor, 'Edited description');
  await user.click(screen.getByRole('button', { name: 'mekaReviewSubmit.mergeRefresh' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('mekaReviewSubmit.mergePreviewFailed');
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: request.confirmLabel });
  expect(alert.parentElement?.nextElementSibling).toBe(confirm.closest('footer'));
  expect(confirm.disabled).toBe(true);
  expect(editor.value).toBe('Edited description');
  await user.click(within(alert.parentElement!).getByRole('button', { name: '重试' }));
  expect(confirm.disabled).toBe(false);
  expect(editor.value).toBe('Edited description');
});

it.each(['escape', 'close', 'cancel', 'dismissed', 'timeout', 'owner changed', 'unmounted'] as const)('closes the hosted native dialog on %s', async (ending) => {
  const unsubscribe = vi.fn();
  const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onReviewActionConfirmRequested']>>(() => unsubscribe);
  const onDismissed = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onReviewActionConfirmDismissed']>>(() => unsubscribe);
  const respond = vi.fn(async () => ({ handled: true }));
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: { onOpenRequested: vi.fn(), onReviewActionConfirmRequested: onRequested,
    onReviewActionConfirmDismissed: onDismissed, respondReviewActionConfirm: respond } });
  const mounted = render(<MekaReviewSubmitDialogHost />);
  act(() => onRequested.mock.calls[0][0](request));
  expect(screen.getByRole('dialog', { name: request.title })).toBeDefined();
  const user = userEvent.setup();
  if (ending === 'escape') await user.keyboard('{Escape}');
  if (ending === 'close') await user.click(screen.getByRole('button', { name: 'mekaReviewSubmit.actionClose' }));
  if (ending === 'cancel') await user.click(screen.getByRole('button', { name: '取消' }));
  if (ending === 'dismissed') act(() => onDismissed.mock.calls[0][0]({ requestId: request.requestId }));
  if (ending === 'timeout') {
    act(() => onDismissed.mock.calls[0][0]({ requestId: 'old-request', timedOut: true }));
    expect(toast.warning).not.toHaveBeenCalled();
    act(() => onDismissed.mock.calls[0][0]({ requestId: request.requestId, timedOut: true }));
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.actionConfirmExpired');
  }
  if (ending === 'owner changed') act(() => setDataOwnerGeneration('other'));
  if (ending === 'unmounted') mounted.unmount();
  expect(screen.queryByRole('dialog', { name: request.title })).toBeNull();
  if (ending === 'dismissed' || ending === 'timeout') expect(respond).not.toHaveBeenCalled();
  else expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId, cancelled: true });
  if (ending === 'unmounted') expect(unsubscribe).toHaveBeenCalledTimes(3);
});
