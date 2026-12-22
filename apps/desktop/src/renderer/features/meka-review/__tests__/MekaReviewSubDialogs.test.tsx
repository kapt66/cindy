/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toast } from '@/lib/toast';
import { setDataOwnerGeneration, __testing as ownerTesting } from '@/contexts/dataOwnerGeneration';

import { createIpcError } from '../../../../shared/ipc-errors';
import type { MekaReviewCandidateRepo, MekaReviewDesktopSubmitBridge, MekaReviewInfoOptions, MekaReviewSubmitBridge } from '../../../../shared/meka-review-submit';
import { maxSelectedFilesForTarget } from '../../../../shared/meka-review-submit';
import { createMekaReviewAsyncTasks } from '../asyncTasks';
import { MekaReviewJiraPickerDialog } from '../MekaReviewJiraPickerDialog';
import { MekaReviewRepoFilesDialog } from '../MekaReviewRepoFilesDialog';
import { MekaPersonPickerDialog, MekaReviewReviewerPickerDialog } from '../MekaReviewReviewerPickerDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';

vi.mock('@/lib/toast', () => ({ toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, fallback?: string, values?: Record<string, unknown>) => {
      let text = fallback ?? key;
      for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll('{{' + name + '}}', String(value));
      return text;
    },
  }),
}));

const repo: MekaReviewCandidateRepo = {
  targetType: 'local_p4', repoKind: 'p4', repoKey: 'p4:game', targetKey: 'p4:workspace',
  displayName: 'Game', sourceKind: 'main_session', sessionId: 'session-1', sourceSessionIds: ['session-1'],
  hasChanges: true,
  changedFiles: [
    { path: 'default.ts', action: 'edit' },
    { path: 'numbered.ts', action: 'edit', changelist: '12345', shelved: true, binary: true },
    { path: 'conflict.ts', action: 'edit', changelist: '12345', conflict: true, binary: true },
    { path: 'locked.ts', action: 'edit', lockedBy: 'beth', binary: true },
  ],
};

function setup(deviceId?: string) {
  const bridge = {
    availability: vi.fn<MekaReviewSubmitBridge['availability']>(),
    searchJira: vi.fn<MekaReviewSubmitBridge['searchJira']>(),
    listReviewers: vi.fn<MekaReviewSubmitBridge['listReviewers']>(),
    listCandidates: vi.fn<MekaReviewSubmitBridge['listCandidates']>(),
    scanRepo: vi.fn<MekaReviewSubmitBridge['scanRepo']>(),
    readFileDiff: vi.fn<MekaReviewSubmitBridge['readFileDiff']>(),
    analyzeScope: vi.fn<MekaReviewSubmitBridge['analyzeScope']>(),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>(async () => ({ cancelled: true })),
    submitBatch: vi.fn<MekaReviewSubmitBridge['submitBatch']>(),
    onOpenRequested: vi.fn<MekaReviewSubmitBridge['onOpenRequested']>(),
  } satisfies MekaReviewSubmitBridge;
  const tasks = createMekaReviewAsyncTasks((requestId) => bridge.cancel({ requestId, ...(deviceId && { deviceId }) }));
  const props = { bridge, tasks, onClose: vi.fn(), onCloseAutoFocus: vi.fn() };
  return { bridge, tasks, props };
}

afterEach(() => {
  cleanup();
  ownerTesting.reset();
  localStorage.removeItem('mekaReviewSubmit.fileView');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Meka review pickers', () => {
  const alice = { id: 'alice', email: 'alice@example.test', name: 'Alice', disciplines: ['program'] };
  const bob = { id: 'dev-42', email: 'bob@example.test', name: 'Bob', gitlabUsername: 'bob-dev', disciplines: ['program', 'graphics'] };

  async function openPicker(options: Partial<Extract<MekaReviewInfoOptions, { vcsKind: 'p4_review' }>>, generation = 4) {
    const { bridge } = setup();
    const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onPersonPickerRequested']>>();
    const respond = vi.fn(async () => ({ handled: true }));
    setDataOwnerGeneration('account', 4);
    const jira = { key: 'SAGA-30', summary: '修复登录' };
    bridge.searchJira.mockResolvedValue({ projectKey: 'SAGA', source: 'live', items: [
      { ...jira, status: 'Open' }, { key: 'SAGA-31', summary: '修复注册', status: 'Open' },
    ] });
    const designer = { id: 'designer', email: 'design@example.test', name: 'Designer', disciplines: ['design'] };
    bridge.listReviewers.mockResolvedValue({ items: [alice, bob, designer] });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { ...bridge, onPersonPickerRequested: onRequested, respondPersonPicker: respond } });
    const navigation = { getPage: () => '/settings', goTo: vi.fn(), subscribe: () => vi.fn() };
    render(<MekaReviewSubmitDialogHost navigation={navigation} />);
    await act(async () => onRequested.mock.calls[0][0]({
      requestId: 'pick', sessionId: 'origin', discipline: 'all',
      reviewInfo: { vcsKind: 'p4_review', scope: { changelist: '42', files: ['a.ts', 'b.ts'] },
        needJira: true, needReviewers: true, summary: '补充登录校验', ...options },
    }, { dataOwnerId: 'account', ownerGeneration: generation }));
    expect(bridge.listCandidates).not.toHaveBeenCalled();
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    expect(navigation.goTo).not.toHaveBeenCalled();
    return { bridge, respond, jira };
  }

  it.each(['@bob', 'bob-dev'])('prefills Jira and reviewer %s in one window while settings is open', async selectedReviewer => {
    const { bridge, respond, jira } = await openPicker({ needJira: false, needReviewers: false, selectedJiraKey: 'SAGA-30',
      selectedReviewers: [selectedReviewer], defaultRevertAfterSubmit: false });
    const dialog = screen.getByRole('dialog', { name: '确认本次提审' });
    const confirm = screen.getByRole('button', { name: '确认本次提审' });
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByText('CL 42')).toBeTruthy();
    fireEvent.click(screen.getByText('文件数 2'));
    expect(screen.getByText('a.ts')).toBeTruthy();
    expect(screen.getByText(jira.summary)).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 Bob' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Designer/ })).toBeTruthy();
    expect(bridge.searchJira).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'origin', query: 'SAGA-30', projectKey: 'SAGA' }));
    const revert = screen.getByRole('checkbox', { name: /还原本地 P4/ });
    expect(revert).toHaveProperty('checked', false);
    fireEvent.click(revert);
    fireEvent.keyDown(dialog, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(respond).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(screen.getByRole('textbox', { name: '评审人' }), { key: 'Enter', metaKey: true }));
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'pick', people: [{ name: bob.name, email: bob.email }], jira,
      revertAfterSubmit: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('focuses the missing item, reselects Jira inline and preserves reviewer edits until confirmation', async () => {
    const { respond } = await openPicker({ projectKey: 'SAGA' });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Jira 单' }));
    fireEvent.click(screen.getByRole('button', { name: /SAGA-30/ }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '评审人' }));
    fireEvent.click(screen.getByRole('button', { name: /Bob bob@/ }));
    fireEvent.click(screen.getByRole('button', { name: '更换' }));
    fireEvent.click(await screen.findByRole('button', { name: /SAGA-31/ }));
    expect(screen.getByRole('button', { name: '移除 Bob' })).toBeTruthy();
    expect(respond).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' }));
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'pick', jira: { key: 'SAGA-31', summary: '修复注册' },
      people: [{ name: bob.name, email: bob.email }], revertAfterSubmit: true });
  });

  it.each([undefined, 'SAGA'])('preserves only an explicit Jira project filter when replacing a prefill (%s)', async projectKey => {
    const { bridge, respond } = await openPicker({ projectKey, selectedJiraKey: 'SAGA-30', selectedReviewers: ['Bob'] });
    expect(bridge.searchJira).toHaveBeenCalledWith(expect.objectContaining({ query: 'SAGA-30', projectKey: 'SAGA' }));
    const otherJira = { key: 'DEMO-31', summary: '修复另一个项目' };
    bridge.searchJira.mockImplementation(async params => ({ projectKey: params.projectKey ?? 'DEMO', source: 'live',
      items: params.query === otherJira.key && !params.projectKey ? [{ ...otherJira, status: 'Open' }] : [] }));
    fireEvent.click(screen.getByRole('button', { name: '更换' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Jira 单' }), { target: { value: otherJira.key } });
    await screen.findByText(projectKey ? '未找到匹配的 Jira 单' : otherJira.summary);
    expect(bridge.searchJira).toHaveBeenLastCalledWith(expect.objectContaining({ query: otherJira.key, projectKey }));
    if (!projectKey) {
      fireEvent.click(screen.getByRole('button', { name: /DEMO-31/ }));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '确认本次提审' })));
      expect(respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jira: otherJira }));
    }
  });

  it('renders workspaceName over workspacePath/workspaceId and uses remote revert label for remote P4 scopes', async () => {
    await openPicker({
      scope: {
        workspaceId: 'ws-remote-1',
        workspaceName: 'SAGA2 远程主仓',
        workspacePath: '/srv/ws/saga2',
        files: ['a.ts'],
      },
      selectedJiraKey: 'SAGA-30',
      selectedReviewers: ['Bob'],
    });
    expect(screen.getByText('SAGA2 远程主仓')).toBeTruthy();
    expect(screen.queryByText('/srv/ws/saga2')).toBeNull();
    expect(screen.getByRole('checkbox', { name: /还原远程设备上的文件/ })).toBeTruthy();
  });

  it('falls back to workspacePath then workspaceId when workspaceName is absent', async () => {
    await openPicker({
      scope: { workspaceId: 'ws-remote-2', workspacePath: '/srv/ws/fallback' },
    });
    expect(screen.getByText('/srv/ws/fallback')).toBeTruthy();
    cleanup();
    await openPicker({
      scope: { workspaceId: 'ws-remote-3' },
    });
    expect(screen.getByText('ws-remote-3')).toBeTruthy();
  });

  it('cancels the confirmation without sending any selection', async () => {
    const { respond } = await openPicker({ selectedJiraKey: 'SAGA-30', selectedReviewers: ['Bob'] });
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'pick', people: [] });
  });

  it('rejects stale account requests before loading the directory or Jira', async () => {
    const { bridge, respond } = await openPicker({}, 3);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bridge.searchJira).not.toHaveBeenCalled();
    expect(bridge.listReviewers).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'pick', people: [] });
  });

  it('shows the current assignee and switches the single selection across search queries', () => {
    const { props } = setup();
    const confirm = vi.fn();
    render(<MekaPersonPickerDialog {...props} mode="single" title="转派初检" searchPlaceholder="搜索成员"
      confirmLabel="确认转派" people={[alice, bob]} currentEmail=" ALICE@example.test "
      selectedEmails={[alice.email]} onRetry={vi.fn()} onConfirm={confirm} />);
    expect(screen.getByRole('heading', { name: '转派初检' })).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Alice/ })).getByText('当前经办')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Alice/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('1 / 20')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('搜索成员'), { target: { value: 'graphics' } });
    expect(screen.queryByRole('button', { name: /Alice/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认转派' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith([bob]);
  });

  it('keeps the original reviewer entry point in multiple mode', () => {
    const { props } = setup();
    const confirm = vi.fn();
    render(<MekaReviewReviewerPickerDialog {...props} people={[alice, bob]} reviewers={[alice]}
      onRetry={vi.fn()} onConfirm={confirm} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bob' }));
    expect(screen.getByText('2 / 20')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith([alice, bob]);
  });

  it('shows a current owner toast globally and removes the listener on unmount', () => {
    const { bridge } = setup();
    const unsubscribe = vi.fn();
    const onToast = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onToast']>>(() => unsubscribe);
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { ...bridge, onToast } });
    const mounted = render(<MekaReviewSubmitDialogHost />);
    act(() => {
      const receive = onToast.mock.calls[0][0];
      receive({ message: '自动初检已启用', variant: 'success' });
      receive({ message: '旧账号消息', variant: 'warning' }, { dataOwnerId: 'previous', ownerGeneration: 1 });
    });
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('自动初检已启用');
    expect(toast.warning).not.toHaveBeenCalled();
    mounted.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('loads all disciplines and omits people with blank or duplicate emails for a hosted reassignment', async () => {
    const { bridge } = setup();
    const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onPersonPickerRequested']>>();
    const respond = vi.fn(async () => ({ handled: true }));
    bridge.listReviewers.mockResolvedValue({ items: [
      alice, bob, { ...bob, id: 'duplicate', email: ' BOB@example.test ', name: 'Duplicate' },
      { ...alice, id: 'blank', email: ' ', name: 'No email' },
    ] });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { ...bridge, onPersonPickerRequested: onRequested, respondPersonPicker: respond } });
    render(<MekaReviewSubmitDialogHost />);
    await act(async () => onRequested.mock.calls[0][0]({
      requestId: 'reassign', sessionId: 'session-1', mode: 'single', discipline: 'all', title: '转派经办人', confirmLabel: '确认转派',
    }));
    expect(bridge.listReviewers).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-1', requestId: expect.any(String), purpose: 'local_check_assignee',
    });
    expect(screen.queryByRole('button', { name: /No email|Duplicate/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
    fireEvent.click(screen.getByRole('button', { name: '确认转派' }));
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'reassign', people: [{ email: bob.email, name: bob.name }] });
  });

  it('preselects existing reviewers in the hosted picker and returns the selection unchanged', async () => {
    const { bridge } = setup();
    const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onPersonPickerRequested']>>();
    const respond = vi.fn(async () => ({ handled: true }));
    bridge.listReviewers.mockResolvedValue({ items: [alice, bob] });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { ...bridge, onPersonPickerRequested: onRequested, respondPersonPicker: respond } });
    render(<MekaReviewSubmitDialogHost />);
    await act(async () => onRequested.mock.calls[0][0]({
      requestId: 'edit-reviewers', mode: 'multiple', selectedEmails: [bob.email], title: '修改评审人',
    }));
    expect(screen.getByRole('checkbox', { name: 'Alice' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'Bob' })).toHaveProperty('checked', true);
    expect(screen.getByText('1 / 32')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(respond).toHaveBeenCalledExactlyOnceWith({ requestId: 'edit-reviewers', people: [{ email: bob.email, name: bob.name }] });
  });

  it.each(['confirm', 'cancel', 'unmount'] as const)('uses list-reviewers with all disciplines and responds to the hosted request on %s', async (action) => {
    const { bridge } = setup();
    const unsubscribe = vi.fn();
    const onRequested = vi.fn<NonNullable<MekaReviewDesktopSubmitBridge['onPersonPickerRequested']>>(() => unsubscribe);
    const respond = vi.fn(async () => ({ handled: true }));
    const artist = { id: 'artist', email: 'art@example.test', name: 'Artist', disciplines: ['art'] };
    bridge.listReviewers.mockResolvedValue({ items: [alice, bob, artist] });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: { ...bridge, onPersonPickerRequested: onRequested, respondPersonPicker: respond } });
    const mounted = render(<MekaReviewSubmitDialogHost />);
    await act(async () => onRequested.mock.calls[0][0]({
      requestId: 'picker-request', sessionId: 'session-1', mode: 'single', discipline: 'program', title: '转派初检', confirmLabel: '确认转派',
    }));
    expect(bridge.listReviewers).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-1', requestId: expect.any(String), purpose: 'local_check_assignee',
    });
    if (action === 'confirm') {
      fireEvent.click(screen.getByRole('button', { name: /Artist/ }));
      fireEvent.click(screen.getByRole('button', { name: '确认转派' }));
    } else if (action === 'cancel') {
      fireEvent.click(screen.getByRole('button', { name: '取消' }));
    } else {
      mounted.unmount();
    }
    expect(respond).toHaveBeenCalledExactlyOnceWith({
      requestId: 'picker-request', people: action === 'confirm' ? [{ email: artist.email, name: artist.name }] : [],
    });
    expect(screen.queryByRole('dialog', { name: '转派初检' })).toBeNull();
    if (action === 'unmount') expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('shows Jira timeout and retries within the picker', async () => {
    vi.useFakeTimers();
    const { bridge, props } = setup();
    bridge.searchJira.mockImplementationOnce(() => new Promise(() => undefined)).mockResolvedValueOnce({
      projectKey: 'APP', source: 'live', items: [{ key: 'APP-1', summary: 'First change', status: 'Open' }],
    });
    const select = vi.fn();
    render(<MekaReviewJiraPickerDialog {...props} onSelect={select} />);
    expect(screen.getByText('正在搜索 Jira 单…')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByRole('alert').textContent).toBe('Jira 搜索超时');
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.searchJira.mock.calls[0][0].requestId });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })); });
    fireEvent.click(screen.getByRole('option', { name: /APP-1/ }));
    expect(select).toHaveBeenCalledExactlyOnceWith({ key: 'APP-1', summary: 'First change', status: 'Open' });
  });

  it.each(['git_root', 'git_submodule'] as const)('shows the same Git header badge for %s', (repoKind) => {
    const { props } = setup();
    const gitRepo = { ...repo, targetType: 'psb_remote_git' as const, repoKind };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={gitRepo} selectedPaths={[]} onConfirm={vi.fn()} />);
    const header = screen.getByRole('heading', { name: '文件修改列表' }).closest('header')!;
    expect(within(header).getByText('Git')).toBeTruthy();
  });

  it('groups submitted Git files in both views and limits toolbar selection to pending files', () => {
    const { props } = setup();
    const confirm = vi.fn();
    const review = { branch: 'review/app', commitSha: 'abc', mergeRequestIid: '42' };
    const candidate: MekaReviewCandidateRepo = { ...repo, targetType: 'psb_remote_git', repoKind: 'git_root', changedFiles: [
      { path: 'src/submitted.ts', action: 'edit', submittedReview: review },
      { path: 'src/pending.ts', action: 'edit' },
      { path: 'docs/earlier.md', action: 'add', submittedReview: { branch: 'review/docs', commitSha: 'def' } },
    ] };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={candidate} selectedPaths={[]} onConfirm={confirm} />);
    const pending = screen.getByText('待提审修改').closest('section')!;
    const submittedGroup = screen.getByRole('button', { name: '已提审 · MR !42' });
    expect(pending.nextElementSibling).toBe(submittedGroup.closest('section'));
    expect(submittedGroup.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('checkbox', { name: 'src/submitted.ts' })).toBeNull();
    expect(screen.getByRole('button', { name: '已提审 · review/docs' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/pending.ts' }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '已提审 · MR !42' }).checked).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: '树状' }));
    expect(screen.getByRole('button', { name: 'src' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('筛选文件路径…'), { target: { value: 'submitted' } });
    expect(submittedGroup.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/submitted.ts' }).checked).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '全选' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: '已提审 · MR !42' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/submitted.ts' }).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '确认选择（2 / 3）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['src/submitted.ts', 'src/pending.ts']);
  });

  it('caps bulk and individual remote selections without dropping an existing choice', () => {
    const { props } = setup();
    const confirm = vi.fn();
    const limit = maxSelectedFilesForTarget('mcpr_remote_git');
    const paths = Array.from({ length: limit + 2 }, (_, i) => 'src/file-' + String(i).padStart(3, '0') + '.ts');
    const last = paths.at(-1)!;
    const candidate: MekaReviewCandidateRepo = { ...repo, targetType: 'mcpr_remote_git', repoKind: 'git_root',
      changedFiles: paths.map(path => ({ path, action: 'edit', binary: true })) };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={candidate} selectedPaths={[last]} onConfirm={confirm} />);
    const checkbox = (path: string) => screen.getByRole<HTMLInputElement>('checkbox', { name: path });
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(checkbox(last).checked).toBe(true);
    expect(checkbox(paths[limit]).checked).toBe(false);
    expect(toast.warning).toHaveBeenLastCalledWith('Game 一次最多可提审 ' + limit + ' 个文件。');
    fireEvent.click(checkbox(paths[limit]));
    expect(checkbox(paths[limit]).checked).toBe(false);
    expect(toast.warning).toHaveBeenCalledTimes(2);
    fireEvent.click(checkbox(paths[0]));
    fireEvent.click(checkbox(paths[limit]));
    expect(checkbox(paths[limit]).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '确认选择（' + limit + ' / ' + paths.length + '）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith([...paths.slice(1, limit - 1), paths[limit], last]);
  });

  it('opens only validated HTTPS MR links and reports open failures through Toast', async () => {
    const { props } = setup();
    const url = 'https://git.example.com/group/app/-/merge_requests/42';
    const openExternal = vi.fn().mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('could not open'));
    vi.stubGlobal('electronAPI', { openExternal });
    const candidate: MekaReviewCandidateRepo = { ...repo, targetType: 'psb_remote_git', repoKind: 'git_root', changedFiles: [
      { path: 'valid.ts', action: 'edit', submittedReview: { branch: 'review/valid', commitSha: 'abc', mergeRequestUrl: url } },
      { path: 'insecure.ts', action: 'edit', submittedReview: { branch: 'review/insecure', commitSha: 'def', mergeRequestUrl: 'http://git.example.com/mr' } },
      { path: 'invalid.ts', action: 'edit', submittedReview: { branch: 'review/invalid', commitSha: 'ghi', mergeRequestUrl: 'file:///tmp/mr' } },
    ] };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={candidate} selectedPaths={[]} onConfirm={vi.fn()} />);
    const open = screen.getByRole('button', { name: '打开 MR' });
    expect(screen.queryByRole('link')).toBeNull();
    await act(async () => { fireEvent.click(open); });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
    expect(toast.error).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(open); });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('无法打开外部链接');
  });

  it('keeps pending P4 CLs above folded Swarm and submitted CL groups in both views', async () => {
    const { props } = setup();
    const confirm = vi.fn();
    const url = 'https://swarm.example.com/reviews/123';
    const openExternal = vi.fn().mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
    vi.stubGlobal('electronAPI', { openExternal });
    const review = { kind: 'p4' as const, changelistId: '100', reviewId: '123', reviewUrl: url };
    const candidate: MekaReviewCandidateRepo = { ...repo, changedFiles: [
      { path: 'src/submitted.ts', action: 'edit', changelist: '100', shelved: true, submittedReview: review },
      { path: 'src/second.ts', action: 'edit', changelist: '100', submittedReview: review },
      { path: 'default.ts', action: 'edit' },
      { path: 'numbered.ts', action: 'edit', changelist: '200', shelved: true },
      { path: 'earlier.md', action: 'add', changelist: '456', submittedReview: { kind: 'p4', changelistId: '456' } },
      { path: 'insecure.ts', action: 'edit', changelist: '500', submittedReview: { kind: 'p4', changelistId: '500',
        reviewId: '124', reviewUrl: 'http://swarm.example.com/reviews/124' } },
      { path: 'credentials.ts', action: 'edit', changelist: '600', submittedReview: { kind: 'p4', changelistId: '600',
        reviewId: '125', reviewUrl: 'https://user:password@swarm.example.com/reviews/125' } },
    ] };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={candidate} selectedPaths={[]} onConfirm={confirm} allowedShelfCl="100" />);
    const defaultGroup = screen.getByText('未入 CL / 默认 CL').closest('section')!;
    const numbered = screen.getByText('已编号 CL #200').closest('section')!;
    const swarm = screen.getByRole('button', { name: '已提审 · Swarm #123' });
    const cl = screen.getByRole('button', { name: '已提审 · CL #456' });
    expect(defaultGroup.nextElementSibling).toBe(numbered);
    expect(numbered.nextElementSibling).toBe(swarm.closest('section'));
    expect(within(numbered).getByText('已搁置')).toBeTruthy();
    expect(swarm.getAttribute('aria-expanded')).toBe('false');
    expect(cl.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('checkbox', { name: 'src/submitted.ts' })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    const open = screen.getByRole('button', { name: '查看 Swarm' });
    await act(async () => { fireEvent.click(open); });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
    await act(async () => { fireEvent.click(open); });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('无法打开外部链接');
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '已提审 · Swarm #123' }).checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'numbered.ts' })).toHaveProperty('disabled', true);
    fireEvent.click(cl);
    expect(screen.getByRole('checkbox', { name: 'earlier.md' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '树状' }));
    const search = screen.getByLabelText('筛选文件路径…');
    fireEvent.change(search, { target: { value: 'src/' } });
    expect(swarm.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'src' })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '全选' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: '已提审 · Swarm #123' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/submitted.ts' }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/second.ts' }).checked).toBe(true);
    fireEvent.change(search, { target: { value: '' } });
    expect(swarm.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '全不选' }));
    fireEvent.click(screen.getByRole('button', { name: '确认选择（2 / 7）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['src/submitted.ts', 'src/second.ts']);
  });

  it('blocks numbered CLs with shelves, unresolved files and locks from group and bulk actions', () => {
    const { props } = setup();
    const confirm = vi.fn();
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} selectedPaths={['default.ts']} onConfirm={confirm} />);
    const group = screen.getByText('已编号 CL #12345').closest('section')!;
    expect(within(group).getByText('已搁置')).toBeTruthy();
    expect(screen.getByText('待解决冲突')).toBeTruthy();
    expect(screen.queryByText('存在冲突')).toBeNull();
    expect(screen.getByText('已被他人锁定').title).toBe('锁持有人：beth');
    const cl = within(group).getByRole('checkbox', { name: /已编号 CL/ });
    expect(cl).toHaveProperty('disabled', true);
    expect(document.getElementById(cl.getAttribute('aria-describedby')!)?.textContent).toBe('该 CL 已有搁置文件，请先在 P4V 中移除搁置后再刷新仓库。');
    fireEvent.click(screen.getByRole('button', { name: '反选' }));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    for (const path of ['numbered.ts', 'conflict.ts', 'locked.ts']) {
      const input = screen.getByRole<HTMLInputElement>('checkbox', { name: path });
      expect(input.disabled).toBe(true);
      expect(input.checked).toBe(false);
    }
    fireEvent.click(screen.getByRole('button', { name: '确认选择（1 / 4）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['default.ts']);
  });

  it('blocks a shelved CL in a filtered tree and allows a new selection after refresh', () => {
    const { props } = setup();
    const confirm = vi.fn();
    const pending = { path: 'src/pending.ts', action: 'edit' as const, changelist: '12345' };
    const candidate = { ...repo, changedFiles: [repo.changedFiles[1], pending] };
    const dialog = (candidate: MekaReviewCandidateRepo) => <MekaReviewRepoFilesDialog {...props}
      sessionId="session-1" repo={candidate} selectedPaths={[]} onConfirm={confirm} />;
    const view = render(dialog(candidate));
    fireEvent.click(screen.getByRole('radio', { name: '树状' }));
    fireEvent.change(screen.getByLabelText('筛选文件路径…'), { target: { value: 'pending' } });
    const file = () => screen.getByRole('checkbox', { name: 'src/pending.ts' });
    const directory = () => screen.getByRole('checkbox', { name: '选择目录 src' });
    expect(file()).toHaveProperty('disabled', true);
    expect(directory()).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '全选' })).toHaveProperty('disabled', true);
    expect(screen.getByText('已搁置')).toBeTruthy();
    view.rerender(dialog({ ...candidate, changedFiles: [pending] }));
    expect(file()).toHaveProperty('disabled', false);
    expect(directory()).toHaveProperty('disabled', false);
    expect(screen.queryByText('已搁置')).toBeNull();
    fireEvent.click(directory());
    fireEvent.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['src/pending.ts']);
  });

  it('keeps the conflict badge and selection block for Git', () => {
    const { props } = setup();
    const candidate: MekaReviewCandidateRepo = { ...repo, targetType: 'psb_remote_git', repoKind: 'git_root', changedFiles: [repo.changedFiles[2]] };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={candidate} selectedPaths={[]} onConfirm={vi.fn()} />);
    expect(screen.getByText('存在冲突')).toBeTruthy();
    expect(screen.queryByText('待解决冲突')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'conflict.ts' })).toHaveProperty('disabled', true);
  });

  it('keeps diff errors local and retries without discarding the selected files', async () => {
    const { bridge, props } = setup('guest-device');
    bridge.readFileDiff.mockRejectedValueOnce(createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '请重新扫描文件。'));
    bridge.readFileDiff.mockResolvedValueOnce({ diff: '+ a change' });
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} deviceId="guest-device" selectedPaths={['default.ts']} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '查看变更' }));
    expect(screen.getByText('正在读取变更…')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toBe('请重新扫描文件。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('+ a change')).toBeTruthy();
    expect(bridge.readFileDiff).toHaveBeenLastCalledWith(expect.objectContaining({ deviceId: 'guest-device', filePath: 'default.ts' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'default.ts' }).checked).toBe(true);
  });

  it('aligns CL, directory and file checkboxes while keeping selection and diff across views', async () => {
    const { bridge, props } = setup();
    bridge.readFileDiff.mockResolvedValue({ diff: '+ content' });
    const nested: MekaReviewCandidateRepo = { ...repo, changedFiles: [
      { path: 'src/shared/a.ts', action: 'edit' },
      { path: 'src/shared/b.ts', action: 'edit', binary: true },
      { path: 'src/shared/nested/c.ts', action: 'edit', conflict: true, binary: true },
      { path: 'src/shared/d.ts', action: 'edit', changelist: '42', binary: true },
    ] };
    const dialog = (selectedPaths: string[]) => <MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={nested} selectedPaths={selectedPaths} onConfirm={vi.fn()} />;
    const { unmount } = render(dialog(['src/shared/a.ts']));
    const expectLeadingCheckbox = (checkbox: HTMLElement) => {
      const row = checkbox.parentElement!;
      expect(row.firstElementChild).toBe(checkbox);
      expect(row.classList.contains('px-3')).toBe(true);
      expect(row.classList.contains('grid-cols-[16px_minmax(0,1fr)_auto]')).toBe(true);
      expect(checkbox.classList.contains('shrink-0')).toBe(true);
      expect(checkbox.closest<HTMLElement>('li')?.style.paddingInlineStart ?? '').toBe('');
      expect(row.style.paddingInlineStart).toBe('');
      return row;
    };
    const fileCheckbox = () => screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/shared/a.ts' });
    const flatRow = expectLeadingCheckbox(fileCheckbox());
    expect((flatRow.children[1] as HTMLElement).style.paddingInlineStart).toBe('');
    expect(flatRow.children[2]).toBe(within(flatRow).getByRole('button', { name: '查看变更' }));
    fireEvent.click(screen.getByRole('button', { name: '查看变更' }));
    await screen.findByText('+ content');
    fireEvent.click(screen.getByRole('radio', { name: '树状' }));
    expect(screen.getByText('+ content')).toBeTruthy();
    expect(bridge.readFileDiff).toHaveBeenCalledOnce();
    const defaultGroup = within(screen.getByText('未入 CL / 默认 CL').closest('section')!);
    const groupRow = expectLeadingCheckbox(defaultGroup.getByRole('checkbox', { name: '未入 CL / 默认 CL' }));
    expect(groupRow.children[1].textContent).toBe('未入 CL / 默认 CL');
    const directory = defaultGroup.getByRole<HTMLInputElement>('checkbox', { name: '选择目录 src/shared' });
    const directoryRow = expectLeadingCheckbox(directory);
    const expand = defaultGroup.getByRole('button', { name: 'src/shared' });
    expect(directoryRow.children[1].contains(expand)).toBe(true);
    const nestedDirectoryRow = expectLeadingCheckbox(defaultGroup.getByRole('checkbox', { name: '选择目录 src/shared/nested' }));
    expect((nestedDirectoryRow.children[1] as HTMLElement).style.paddingInlineStart).toBe('16px');
    const treeFileRow = expectLeadingCheckbox(fileCheckbox());
    expect((treeFileRow.children[1] as HTMLElement).style.paddingInlineStart).toBe('36px');
    expect(treeFileRow.children[1].contains(defaultGroup.getByText('a.ts'))).toBe(true);
    expect(treeFileRow.children[2]).toBe(defaultGroup.getByRole('button', { name: '收起变更' }));
    expect(directory.indeterminate).toBe(true);
    fireEvent.click(directory);
    expect(directory.checked).toBe(true);
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    const count = within(directoryRow).getByText('已选 2 / 共 3');
    expect(directoryRow.lastElementChild).toBe(count);
    expect(count.classList.contains('tabular-nums')).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/shared/d.ts' }).checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'src/shared/nested/c.ts' }).checked).toBe(false);
    fireEvent.click(expand);
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    expect(directory.checked).toBe(true);
    expect(defaultGroup.queryByText('a.ts')).toBeNull();
    const filter = screen.getByLabelText('筛选文件路径…');
    fireEvent.change(filter, { target: { value: 'a.ts' } });
    expect(defaultGroup.getByText('a.ts')).toBeTruthy();
    fireEvent.change(filter, { target: { value: '' } });
    expect(defaultGroup.queryByText('a.ts')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: '平铺' }));
    expectLeadingCheckbox(fileCheckbox());
    expect(fileCheckbox().checked).toBe(true);
    fireEvent.click(defaultGroup.getByText('src/shared/a.ts'));
    expect(fileCheckbox().checked).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: '树状' }));
    expect(defaultGroup.getByRole<HTMLInputElement>('checkbox', { name: '选择目录 src/shared' }).indeterminate).toBe(true);
    unmount();
    render(dialog([]));
    expect(screen.getByRole('radio', { name: '树状' }).getAttribute('aria-checked')).toBe('true');
  });

  it('renders a fixed scroll pane and reconciles only local P4 while preserving existing checks', async () => {
    const { bridge, tasks, props } = setup('guest-device');
    const updated: MekaReviewCandidateRepo = { ...repo, changedFiles: [
      repo.changedFiles[0], { path: 'found.ts', action: 'add', unopened: true },
      { ...repo.changedFiles[1], submittedReview: { kind: 'p4', changelistId: '12345', reviewId: '42' } },
    ] };
    let resolve!: (result: { candidate: MekaReviewCandidateRepo }) => void;
    bridge.scanRepo.mockReturnValue(new Promise((done) => { resolve = done; }));
    const onRepoUpdated = vi.fn();
    const onConfirm = vi.fn();
    const { unmount } = render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} deviceId="guest-device"
      selectedPaths={['default.ts', 'numbered.ts']} onConfirm={onConfirm} onRepoUpdated={onRepoUpdated} />);
    const modal = screen.getByRole('dialog');
    expect(modal.classList.contains('w-[min(760px,calc(100vw-48px))]')).toBe(true);
    expect(modal.classList.contains('h-[min(640px,calc(100vh-64px))]')).toBe(true);
    expect(modal.querySelector('.flex-1.overflow-y-auto')).toBeTruthy();
    const reconcile = screen.getByRole('button', { name: '扫描本地未登记改动' });
    fireEvent.click(reconcile);
    expect(screen.getByRole('button', { name: '正在扫描本地未登记改动…' })).toBe(reconcile);
    expect(tasks.hasAnyLoading()).toBe(true);
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      deviceId: 'guest-device', sessionId: 'session-1', targetKey: repo.targetKey, mode: 'reconcile', requestId: expect.any(String),
    }));
    await act(async () => resolve({ candidate: updated }));
    expect(onRepoUpdated).toHaveBeenCalledExactlyOnceWith(updated);
    expect(screen.getByText('未检出')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'found.ts' }).checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '已提审 · Swarm #42' }).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '确认选择（1 / 3）' }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(['default.ts']);
    unmount();
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={{ ...repo, targetType: 'psb_remote_git', repoKind: 'git_root' }} selectedPaths={[]} onConfirm={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '扫描本地未登记改动' })).toBeNull();
  });

  it('shows the elapsed seconds in the reconcile button from 10 seconds and clears them on cancel', async () => {
    vi.useFakeTimers();
    const { bridge, props } = setup();
    bridge.scanRepo.mockImplementation(() => new Promise(() => undefined));
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} selectedPaths={[]} onConfirm={vi.fn()} />);
    const reconcile = screen.getByRole('button', { name: '扫描本地未登记改动' });
    fireEvent.click(reconcile);
    const cancel = screen.getByRole<HTMLButtonElement>('button', { name: '取消扫描' });
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(within(reconcile).queryByText(/^\(\d+s\)$/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    const elapsed = within(reconcile).getByText('(10s)');
    expect(elapsed.classList.contains('tabular-nums')).toBe(true);
    expect(screen.getByRole('button', { name: /正在扫描本地未登记改动/ })).toBe(reconcile);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(within(reconcile).getByText('(11s)')).toBe(elapsed);
    expect(cancel.disabled).toBe(false);
    await act(async () => { fireEvent.click(cancel); });
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.scanRepo.mock.calls[0][0].requestId });
    expect(elapsed.textContent).toBe('');
    fireEvent.click(reconcile);
    expect(within(reconcile).queryByText(/^\(\d+s\)$/)).toBeNull();
  });

  it('cancels reconcile after 90 seconds, on all close controls, and on unmount', async () => {
    vi.useFakeTimers();
    const { bridge, props } = setup('guest-device');
    bridge.scanRepo.mockImplementation(() => new Promise(() => undefined));
    const onRepoUpdated = vi.fn();
    const { unmount } = render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={{ ...repo, changedFiles: [] }} deviceId="guest-device"
      selectedPaths={[]} onConfirm={vi.fn()} onRepoUpdated={onRepoUpdated} />);
    const clickReconcile = () => fireEvent.click(screen.getByRole('button', { name: '扫描本地未登记改动' }));
    clickReconcile();
    await act(() => vi.advanceTimersByTimeAsync(89_999));
    expect(bridge.cancel).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('alert').textContent).toBe('本地未登记改动扫描超时');
    expect(screen.queryByText('(89s)')).toBeNull();
    clickReconcile();
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }); });
    clickReconcile();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '关闭' })); });
    clickReconcile();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })); });
    expect(props.onClose).toHaveBeenCalledTimes(3);
    clickReconcile();
    await act(async () => unmount());
    expect(bridge.cancel.mock.calls.map(([payload]) => payload)).toEqual(bridge.scanRepo.mock.calls.map(([{ requestId }]) => ({ requestId, deviceId: 'guest-device' })));
    expect(bridge.cancel).toHaveBeenCalledTimes(5);
    expect(onRepoUpdated).not.toHaveBeenCalled();
  });

  it('shows the reviewers task state and delegates retry to the main dialog', async () => {
    const { tasks, props } = setup();
    let reject!: (reason: Error) => void;
    const run = tasks.run('reviewers', ({ request }) => request(() => new Promise((_, fail) => { reject = fail; })));
    const retry = vi.fn();
    render(<MekaReviewReviewerPickerDialog {...props} people={undefined} reviewers={[]} collabEmails={new Set()} onRetry={retry} onConfirm={vi.fn()} />);
    expect(screen.getByText('正在加载评审人…')).toBeTruthy();
    await act(async () => {
      reject(createIpcError('MEKA_REVIEW_AUTH_REQUIRED', '请先登录。'));
      await run;
    });
    expect(screen.getByRole('alert').textContent).toBe('请先登录。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('renders otherLock blocking badge and non-blocking stale revision warning for psb_remote_p4', () => {
    const { props } = setup();
    const remoteP4: MekaReviewCandidateRepo = {
      ...repo,
      targetType: 'psb_remote_p4',
      repoKind: 'p4',
      changedFiles: [
        { path: 'outdated.ts', action: 'edit', haveRev: 2, headRev: 5 },
        { path: 'self-lock.bin', action: 'edit', binary: true, otherLock: { lockOwner: 'me', lockClient: 'psb_eph_1', isOwnWorkspaceLock: true } },
        { path: 'other-lock.bin', action: 'edit', binary: true, otherLock: { lockOwner: 'alex', lockClient: 'alex_ws', exclusive: true } },
      ],
    };
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={remoteP4} selectedPaths={['outdated.ts']} onConfirm={vi.fn()} />);
    expect(screen.getByText('原版本落后于最新修订')).toBeTruthy();
    expect(screen.getByText('工作区已锁定')).toBeTruthy();
    expect(screen.getByText('已被他人锁定')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'outdated.ts' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('checkbox', { name: 'self-lock.bin' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('checkbox', { name: 'other-lock.bin' })).toHaveProperty('disabled', true);
  });
});
