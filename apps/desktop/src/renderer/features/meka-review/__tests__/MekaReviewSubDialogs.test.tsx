/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createIpcError } from '../../../../shared/ipc-errors';
import type { MekaReviewCandidateRepo, MekaReviewSubmitBridge } from '../../../../shared/meka-review-submit';
import { createMekaReviewAsyncTasks } from '../asyncTasks';
import { MekaReviewJiraPickerDialog } from '../MekaReviewJiraPickerDialog';
import { MekaReviewRepoFilesDialog } from '../MekaReviewRepoFilesDialog';
import { MekaReviewReviewerPickerDialog } from '../MekaReviewReviewerPickerDialog';

vi.mock('react-i18next', () => ({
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

function setup() {
  const bridge = {
    availability: vi.fn<MekaReviewSubmitBridge['availability']>(),
    searchJira: vi.fn<MekaReviewSubmitBridge['searchJira']>(),
    listReviewers: vi.fn<MekaReviewSubmitBridge['listReviewers']>(),
    listCandidates: vi.fn<MekaReviewSubmitBridge['listCandidates']>(),
    readFileDiff: vi.fn<MekaReviewSubmitBridge['readFileDiff']>(),
    analyzeScope: vi.fn<MekaReviewSubmitBridge['analyzeScope']>(),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>(async () => ({ cancelled: true })),
    submitBatch: vi.fn<MekaReviewSubmitBridge['submitBatch']>(),
    onOpenRequested: vi.fn<MekaReviewSubmitBridge['onOpenRequested']>(),
  } satisfies MekaReviewSubmitBridge;
  const tasks = createMekaReviewAsyncTasks((requestId) => bridge.cancel({ requestId }));
  const props = { bridge, tasks, onClose: vi.fn(), onCloseAutoFocus: vi.fn() };
  return { bridge, tasks, props };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Meka review pickers', () => {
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

  it('groups numbered CLs and excludes conflicting and locked files from group and bulk actions', () => {
    const { props } = setup();
    const confirm = vi.fn();
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} selectedPaths={['default.ts']} onConfirm={confirm} />);
    const group = screen.getByText('已编号 CL #12345').closest('section')!;
    expect(within(group).getByText('已 Shelve')).toBeTruthy();
    expect(screen.getByText('存在冲突')).toBeTruthy();
    expect(screen.getByText('已被他人锁定').title).toBe('锁持有人：beth');
    fireEvent.click(within(group).getByRole('checkbox', { name: /已编号 CL/ }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'numbered.ts' }).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '反选' }));
    fireEvent.click(screen.getByRole('button', { name: '全选' }));
    for (const path of ['conflict.ts', 'locked.ts']) {
      const input = screen.getByRole<HTMLInputElement>('checkbox', { name: path });
      expect(input.disabled).toBe(true);
      expect(input.checked).toBe(false);
    }
    fireEvent.click(screen.getByRole('button', { name: '确认选择（2 / 4）' }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(['default.ts', 'numbered.ts']);
  });

  it('keeps diff errors local and retries without discarding the selected files', async () => {
    const { bridge, props } = setup();
    bridge.readFileDiff.mockRejectedValueOnce(createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '请重新扫描文件。'));
    bridge.readFileDiff.mockResolvedValueOnce({ diff: '+ a change' });
    render(<MekaReviewRepoFilesDialog {...props} sessionId="session-1" repo={repo} selectedPaths={['default.ts']} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '查看变更' }));
    expect(screen.getByText('正在读取变更…')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toBe('请重新扫描文件。');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('+ a change')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'default.ts' }).checked).toBe(true);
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
});
