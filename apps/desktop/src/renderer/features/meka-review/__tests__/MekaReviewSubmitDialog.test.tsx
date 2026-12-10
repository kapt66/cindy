/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration, __testing as dataOwnerTesting } from '@/contexts/dataOwnerGeneration';
import type { CollabAccessMode, CollabPerson } from '@/features/session-collab/sessionCollab';

import { createIpcError } from '../../../../shared/ipc-errors';
import type {
  MekaReviewCandidateRepo,
  MekaReviewCandidatesResponse,
  MekaReviewScanRepoResponse,
  MekaReviewScopeAnalyzeResult,
  MekaReviewSubmitBatchResponse,
  MekaReviewSubmitBridge,
} from '../../../../shared/meka-review-submit';
import { MekaReviewSubmitDialog } from '../MekaReviewSubmitDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';
import { openMekaReviewDialog } from '../openMekaReviewDialog';

const collab = vi.hoisted(() => ({
  access: { accessMode: 'off' as CollabAccessMode, available: false, members: [] as CollabPerson[], refresh: vi.fn() },
  email: 'self@example.com',
}));

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuthUser: () => ({ email: collab.email }) }));
vi.mock('@/features/session-collab/SessionCollabHostProvider', () => ({
  useSessionCollabAccess: () => collab.access,
  useSessionCollabViewerEmail: () => undefined,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
      (fallback ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? '')),
  }),
}));

const jira = { key: 'SAGA2-101', summary: '登录态偶发失效', status: '处理中', assignee: '林岚' };
const otherJira = { key: 'SAGA2-102', summary: '检查退出流程', status: '待办', assignee: '陈晨' };
const reviewerOptions = { items: [
  { id: '1', name: '林岚', email: 'lin@example.com', disciplines: ['program'] },
  { id: '2', name: '陈晨', email: 'chen@example.com', disciplines: ['program'] },
  { id: '3', name: '丁宁', email: 'design@example.com', disciplines: ['design'] },
  { id: '4', name: '登录用户', email: 'self@example.com', disciplines: ['program'] },
] };
const local: MekaReviewCandidateRepo = {
  targetType: 'local_p4', repoKind: 'p4', repoKey: 'p4:game', targetKey: 'p4:workspace',
  displayName: 'GameDepot', sourceKind: 'main_session', sessionId: 'session-1',
  sourceSessionIds: ['session-1'], depotRoot: '//game', hasChanges: true,
  changedFiles: [{ path: 'auth/login.ts', action: 'edit' }, { path: 'assets/map.bin', action: 'add', binary: true }],
};
const root: MekaReviewCandidateRepo = {
  targetType: 'psb_remote_git', repoKind: 'git_root', repoKey: 'git:app', targetKey: 'git:workspace',
  displayName: 'App', sourceKind: 'account_remote_workspace', sessionId: 'remote-session',
  sourceSessionIds: ['remote-session'], rootCheckout: true, workspaceId: 'workspace-1', repositoryId: 'app',
  hasChanges: true, changedFiles: [{ path: 'auth/token.ts', action: 'delete' }],
  existingActiveRun: { runId: 'active', pipelineStage: 'scan', revision: 1 },
};
const submodule: MekaReviewCandidateRepo = {
  ...root, repoKind: 'git_submodule', repoKey: 'git:lib', targetKey: 'git:lib', displayName: 'Lib',
  repositoryId: 'lib', rootCheckout: false, hasChanges: false, changedFiles: [], existingActiveRun: null,
};
const candidates: MekaReviewCandidatesResponse = { projectKey: 'SAGA2', batchId: null, candidates: [local, root, submodule] };
const submitted: MekaReviewSubmitBatchResponse = { batchId: 'batch-1', submitTitle: jira.key + ' ' + jira.summary, runs: [] };
const analysis: MekaReviewScopeAnalyzeResult = {
  ok: true,
  suggestedSummary: '修复令牌刷新并发',
  repos: [{ repoKey: local.repoKey, targetKey: local.targetKey, selectedPaths: ['auth/login.ts', 'not-a-candidate'], reason: '影响登录流程' }],
};

function setupBridge() {
  return {
    availability: vi.fn<MekaReviewSubmitBridge['availability']>(async () => ({ available: true })),
    searchJira: vi.fn<MekaReviewSubmitBridge['searchJira']>(async ({ query }) => ({
      projectKey: 'SAGA2', source: 'live', items: query === '102' ? [otherJira] : [jira, otherJira],
    })),
    listReviewers: vi.fn<MekaReviewSubmitBridge['listReviewers']>(async () => reviewerOptions),
    listCandidates: vi.fn<MekaReviewSubmitBridge['listCandidates']>(async ({ scope }) => ({ ...candidates,
      candidates: scope === 'local' ? [local] : [root, submodule],
    })),
    scanRepo: vi.fn<MekaReviewSubmitBridge['scanRepo']>(async ({ targetKey }) => ({
      candidate: candidates.candidates.find((candidate) => candidate.targetKey === targetKey)!,
    })),
    readFileDiff: vi.fn<MekaReviewSubmitBridge['readFileDiff']>(async () => ({ diff: '+ refreshToken()' })),
    analyzeScope: vi.fn<MekaReviewSubmitBridge['analyzeScope']>(async () => analysis),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>(async () => ({ cancelled: true })),
    submitBatch: vi.fn<MekaReviewSubmitBridge['submitBatch']>(async () => submitted),
    onOpenRequested: vi.fn<MekaReviewSubmitBridge['onOpenRequested']>(() => vi.fn()),
    diagnose: vi.fn<NonNullable<MekaReviewSubmitBridge['diagnose']>>(() => new Promise(() => undefined)),
    onDiagnosticsRequested: vi.fn<NonNullable<MekaReviewSubmitBridge['onDiagnosticsRequested']>>(() => vi.fn()),
  } satisfies MekaReviewSubmitBridge;
}

let bridge: ReturnType<typeof setupBridge>;

beforeEach(() => {
  collab.access = { accessMode: 'off', available: false, members: [], refresh: vi.fn() };
  bridge = setupBridge();
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  dataOwnerTesting.reset();
});

function renderDialog(deviceId?: string) {
  const onSubmitted = vi.fn();
  const onClose = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return <>
      <button onClick={() => setOpen(true)}>打开提审</button>
      <MekaReviewSubmitDialog open={open} sessionId="session-1" deviceId={deviceId} onSubmitted={onSubmitted} onClose={() => {
        onClose();
        setOpen(false);
      }} />
    </>;
  }
  return { ...render(<Harness />), onClose, onSubmitted, user: userEvent.setup() };
}

function repoRow(name: string): HTMLElement {
  const row = screen.getByText(name, { selector: 'li span' }).closest('li');
  if (!row) throw new Error('Repository row not found: ' + name);
  return row;
}

async function selectJira(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '选择 Jira 单' }));
  await user.click(await screen.findByRole('option', { name: /SAGA2-101/ }));
  await screen.findByRole('dialog', { name: '提审' });
}

async function selectReviewer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '选择评审人' }));
  await user.click(await screen.findByRole('checkbox', { name: '林岚' }));
  await user.click(screen.getByRole('button', { name: '确定' }));
}

async function selectLocalFile(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' }));
  await user.click(screen.getByRole('checkbox', { name: 'auth/login.ts' }));
  await user.click(screen.getByRole('button', { name: '确认选择（1 / 2）' }));
}

describe('MekaReviewSubmitDialog', () => {
  it('loads both scopes, starts with zero selected, and folds unchanged repositories', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    expect(bridge.listCandidates).toHaveBeenCalledTimes(2);
    expect(bridge.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', scope: 'local', requestId: expect.any(String) }));
    expect(bridge.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', scope: 'remote', refreshRemoteVcs: false }));
    expect(within(repoRow('GameDepot')).getByText('P4')).toBeTruthy();
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件').classList.contains('tabular-nums')).toBe(true);
    expect(within(repoRow('App')).getByText('Git 根仓')).toBeTruthy();
    expect(within(repoRow('App')).getByText('进行中')).toBeTruthy();
    expect(screen.queryByText('Lib')).toBeNull();
    await user.click(screen.getByRole('button', { name: '无修改的仓库（1）' }));
    expect(within(repoRow('Lib')).getByText('Git 子仓')).toBeTruthy();
    expect(within(repoRow('Lib')).getByText('0 个修改')).toBeTruthy();
    expect(within(repoRow('Lib')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' }).disabled).toBe(true);
    expect(bridge.searchJira).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '提交摘要' })).toBeNull();
    const reviewerLabel = screen.getByText('评审人');
    expect(reviewerLabel.textContent).toBe('评审人 *');
    expect(reviewerLabel.className).toBe(screen.getByText('Jira 单').className);
    expect(screen.queryByText('可选')).toBeNull();
  });

  it('labels remote workspace and remote project repositories separately', async () => {
    const project: MekaReviewCandidateRepo = {
      ...root,
      repoKey: 'git:tools',
      targetKey: 'psb-proj:personal-tools',
      displayName: 'PersonalTools',
      sourceKind: 'account_remote_project',
      workspaceId: undefined,
      remoteProjectId: 'personal-tools',
    };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({
      ...candidates, candidates: scope === 'local' ? [local] : [root, project],
    }));
    renderDialog();
    await screen.findByText(project.displayName);

    const workspaceRow = within(repoRow(root.displayName));
    expect(workspaceRow.getByText('远程工作区')).toBeTruthy();
    expect(workspaceRow.queryByText('远程项目')).toBeNull();
    const projectRow = within(repoRow(project.displayName));
    expect(projectRow.getByText('远程项目')).toBeTruthy();
    expect(projectRow.queryByText('远程工作区')).toBeNull();
    expect(within(repoRow(local.displayName)).queryByText(/^远程(?:工作区|项目)$/)).toBeNull();
  });

  it('requires a program reviewer and submits only the explicitly selected file', async () => {
    const { user, onClose, onSubmitted } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectLocalFile(user);
    expect(screen.getByText('SAGA2-101')).toBeTruthy();
    const submitButton = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    expect(submitButton.disabled).toBe(true);
    expect(screen.getByText('请选择至少 1 位评审人')).toBeTruthy();
    await user.click(submitButton);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    await selectReviewer(user);
    expect(submitButton.disabled).toBe(false);
    await user.click(submitButton);
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(submitted));
    expect(onClose).toHaveBeenCalledOnce();
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      originSessionId: 'session-1', jiraKey: jira.key, jiraTitle: jira.summary, autoMerge: false, reviewers: ['lin@example.com'],
      items: [
        expect.objectContaining({ targetKey: local.targetKey, selectedPaths: ['auth/login.ts'] }),
      ],
    }));
    expect(bridge.submitBatch.mock.calls[0][0]).not.toHaveProperty('submitSummary');
  });

  it('loads recent Jira issues, debounces a search, and selects via the keyboard', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await user.click(screen.getByRole('button', { name: '选择 Jira 单' }));
    expect(await screen.findByRole('option', { name: /SAGA2-101.*处理中.*林岚/ })).toBeTruthy();
    expect(bridge.searchJira).toHaveBeenCalledWith(expect.objectContaining({ query: '', projectKey: 'SAGA2' }));
    const search = screen.getByRole('combobox');
    await user.type(search, '102');
    expect(bridge.searchJira).toHaveBeenCalledTimes(1);
    await screen.findByRole('option', { name: /SAGA2-102/ });
    expect(screen.queryByRole('option', { name: /SAGA2-101/ })).toBeNull();
    expect(bridge.searchJira).toHaveBeenCalledTimes(2);
    expect(bridge.searchJira).toHaveBeenLastCalledWith(expect.objectContaining({ query: '102' }));
    await user.keyboard('{ArrowDown}{Enter}');
    await screen.findByRole('dialog', { name: '提审' });
    expect(screen.getByText(otherJira.key)).toBeTruthy();
  });

  it('lazily reads diff and updates the count when the file selection is confirmed', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    const trigger = within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' });
    await user.click(trigger);
    const picker = within(screen.getByRole('dialog', { name: '文件修改列表' }));
    expect(picker.getByText('二进制')).toBeTruthy();
    expect(bridge.readFileDiff).not.toHaveBeenCalled();
    await user.click(picker.getByRole('button', { name: '查看变更' }));
    expect(await picker.findByText('+ refreshToken()')).toBeTruthy();
    expect(bridge.readFileDiff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: 'session-1', targetKey: local.targetKey, filePath: 'auth/login.ts',
    }));
    await user.click(picker.getByRole('checkbox', { name: 'assets/map.bin' }));
    await user.click(picker.getByRole('button', { name: '确认选择（1 / 2）' }));
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    expect(screen.getByText('将提交 1 个仓库 · 共 1 个文件')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('closes only the top dialog with Escape and discards a file selection draft', async () => {
    const { user, onClose } = renderDialog();
    await screen.findByText('GameDepot');
    const trigger = within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: '文件修改列表' }).classList.contains('z-modal-nested')).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'auth/login.ts' }));
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '提审' })).toBeTruthy();
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(['local', 'remote'] as const)('shows the %s result immediately even while the other scope is loading', async (firstScope) => {
    let resolveOther!: (result: MekaReviewCandidatesResponse) => void;
    const firstRepo = firstScope === 'local' ? local : root;
    const otherRepo = firstScope === 'local' ? root : local;
    bridge.listCandidates.mockImplementation(({ scope }) => scope === firstScope
      ? Promise.resolve({ ...candidates, candidates: [firstRepo] })
      : new Promise((resolve) => { resolveOther = resolve; }));
    renderDialog();
    expect(screen.getByText('正在扫描关联仓库…')).toBeTruthy();
    const first = await screen.findByText(firstRepo.displayName);
    expect(bridge.listCandidates).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('正在扫描关联仓库…')).toBeNull();
    expect(screen.queryByText(otherRepo.displayName)).toBeNull();
    await act(async () => resolveOther({ ...candidates, candidates: [otherRepo] }));
    expect(screen.getByText(firstRepo.displayName)).toBe(first);
    expect(screen.getByText(otherRepo.displayName)).toBeTruthy();
  });

  it('refreshes only the selected repository in place and preserves confirmed selections', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    expect(submit.disabled).toBe(false);
    let resolveRefresh!: (result: MekaReviewScanRepoResponse) => void;
    bridge.scanRepo.mockReturnValueOnce(new Promise((resolve) => { resolveRefresh = resolve; }));
    const row = repoRow('GameDepot');
    const refresh = within(row).getByRole('button', { name: '刷新该仓库修改文件' });
    await user.click(refresh);
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'session-1',
      repoKey: local.repoKey, targetKey: local.targetKey, mode: 'default', requestId: expect.any(String),
    }));
    expect(bridge.listCandidates).toHaveBeenCalledTimes(2);
    expect(repoRow('GameDepot')).toBe(row);
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(submit.disabled).toBe(true);
    expect(screen.queryByText('正在扫描关联仓库…')).toBeNull();
    expect(within(row).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    await act(async () => resolveRefresh({ candidate: {
      ...local, changedFiles: [...local.changedFiles, { path: 'auth/new.ts', action: 'add' }],
    } }));
    expect(within(row).getByText('已选 1 / 共 3 个文件')).toBeTruthy();
    expect(refresh.getAttribute('aria-busy')).toBe('false');
    expect(submit.disabled).toBe(false);
  });

  it('refreshes both scopes and rescans each repository independently with an in-place loading button', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '无修改的仓库（1）' }));
    const refresh = screen.getByRole('button', { name: '刷新仓库' });
    const analyze = screen.getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' });
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    const repoList = repoRow('GameDepot').parentElement;
    expect(refresh.compareDocumentPosition(analyze) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(submit.disabled).toBe(false);
    expect(analyze.disabled).toBe(false);

    let discoverRemote!: (result: MekaReviewCandidatesResponse) => void;
    let scanLocal!: (result: MekaReviewScanRepoResponse) => void;
    const discover = bridge.listCandidates.getMockImplementation()!;
    bridge.listCandidates.mockImplementation(({ scope, ...params }) => scope === 'remote'
      ? new Promise((resolve) => { discoverRemote = resolve; })
      : discover({ scope, ...params }));
    bridge.scanRepo.mockImplementation(({ targetKey }) => {
      if (targetKey === local.targetKey) return new Promise((resolve) => { scanLocal = resolve; });
      if (targetKey === root.targetKey) return Promise.reject(createIpcError('MEKA_REVIEW_UNAVAILABLE', '远程仓库暂时无法连接。'));
      return Promise.resolve({ candidate: submodule });
    });

    await user.click(refresh);
    expect(screen.getByRole('button', { name: '刷新仓库' })).toBe(refresh);
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(repoRow('GameDepot').parentElement).toBe(repoList);
    expect(screen.queryByText('正在扫描关联仓库…')).toBeNull();
    expect(submit.disabled).toBe(true);
    expect(analyze.disabled).toBe(true);
    expect(bridge.listCandidates.mock.calls.slice(2).map(([input]) => input.scope)).toEqual(['local', 'remote']);
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: local.targetKey, mode: 'default' }));

    await act(async () => discoverRemote({ ...candidates, candidates: [root, submodule] }));
    expect(bridge.scanRepo.mock.calls.map(([input]) => [input.targetKey, input.mode])).toEqual([
      [local.targetKey, 'default'], [root.targetKey, 'default'], [submodule.targetKey, 'default'],
    ]);
    expect(within(repoRow('App')).getByRole('alert').textContent).toContain('远程仓库暂时无法连接。');
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(submit.disabled).toBe(true);
    await act(async () => scanLocal({ candidate: local }));
    expect(refresh.getAttribute('aria-busy')).toBeNull();
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    expect(submit.disabled).toBe(false);
    expect(analyze.disabled).toBe(false);
  });

  it('starts an independent scan for a pending repository and retries its own timeout', async () => {
    vi.useFakeTimers();
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [{ ...local, vcsState: 'scanning', changedFiles: [] }] });
    bridge.scanRepo.mockReturnValueOnce(new Promise(() => undefined));
    renderDialog();
    await act(() => vi.advanceTimersByTimeAsync(0));
    const row = within(repoRow('GameDepot'));
    const refresh = row.getByRole('button', { name: '刷新该仓库修改文件' });
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(bridge.scanRepo).toHaveBeenCalledOnce();
    expect(row.queryByText('0 个修改')).toBeNull();
    expect(within(repoRow('App')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(row.getByRole('alert').textContent).toContain('仓库扫描超时');
    expect(row.queryByText('0 个修改')).toBeNull();
    expect(bridge.cancel).toHaveBeenCalledWith({ requestId: bridge.scanRepo.mock.calls[0][0].requestId });
    await act(async () => { fireEvent.click(refresh); });
    expect(row.getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    expect(row.queryByRole('alert')).toBeNull();
    expect(bridge.listCandidates).toHaveBeenCalledTimes(2);
  });

  it('keeps the local result when remote discovery fails and retries only the failed scope', async () => {
    const first = bridge.listCandidates.getMockImplementation()!;
    bridge.listCandidates.mockImplementationOnce(first).mockRejectedValueOnce(
      createIpcError('MEKA_REVIEW_TIMEOUT', '[psb_resolve] 请求超过时限。'),
    );
    const { user } = renderDialog();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '查询 PSB 仓库 · 请求超过时限。');
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('App')).toBeTruthy();
    expect(bridge.listCandidates.mock.calls.map(([input]) => input.scope)).toEqual(['local', 'remote', 'remote']);
  });

  it('lets an unchanged P4 repository reconcile on demand and writes the result back', async () => {
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [{ ...local, changedFiles: [], hasChanges: false }] });
    const { user } = renderDialog();
    expect(screen.queryByText('GameDepot')).toBeNull();
    await user.click(await screen.findByRole('button', { name: '无修改的仓库（2）' }));
    await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('button', { name: /Reconcile/ }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: local.targetKey, mode: 'reconcile' }));
    expect(await screen.findByRole('checkbox', { name: 'auth/login.ts' })).toHaveProperty('checked', false);
    await user.keyboard('{Escape}');
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy();
  });

  it('gates submission while each picker has a request in flight', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectLocalFile(user);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    let load!: (value: typeof reviewerOptions) => void;
    bridge.listReviewers.mockImplementationOnce(() => new Promise((resolve) => { load = resolve; }));
    await user.click(screen.getByRole('button', { name: '选择评审人' }));
    expect(button.disabled).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.getByText('正在加载评审人…')).toBeTruthy();
    expect(button.disabled).toBe(true);
    await act(async () => load(reviewerOptions));
    expect(button.disabled).toBe(true);
    await selectReviewer(user);
    expect(button.disabled).toBe(false);

    bridge.searchJira.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(screen.getByRole('button', { name: '更换' }));
    expect(button.disabled).toBe(true);
    await user.keyboard('{Escape}');
    expect(button.disabled).toBe(false);

    bridge.readFileDiff.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('button', { name: '查看变更' }));
    expect(button.disabled).toBe(true);
    await user.keyboard('{Escape}');
    expect(button.disabled).toBe(false);

    expect(bridge.submitBatch).not.toHaveBeenCalled();
  });

  it('opts into numbered changelists after explicit selection and preserves the actionable submit error', async () => {
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [{ ...local, changedFiles: [
      { path: 'default.ts', action: 'edit', changelist: 'default' },
      { path: 'numbered.ts', action: 'edit', changelist: '98765' },
      { path: 'conflict.ts', action: 'edit', changelist: '87654', conflict: true },
    ] }] });
    bridge.submitBatch.mockRejectedValueOnce(createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选文件已变化，请重新扫描。'));
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    const row = within(repoRow('GameDepot'));
    expect(row.getByText('已选 0 / 共 3 个文件')).toBeTruthy();
    await user.click(row.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'numbered.ts' }).checked).toBe(false);
    await user.click(screen.getByRole('checkbox', { name: 'default.ts' }));
    await user.click(screen.getByRole('checkbox', { name: 'numbered.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（2 / 3）' }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '所选文件已变化，请重新扫描。');
    expect(screen.getByRole('button', { name: '重试提审' })).toBeTruthy();
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).toEqual(expect.objectContaining({
      selectedPaths: ['default.ts', 'numbered.ts'], allowReopenFromChangelists: [98765],
    }));
  });

  it('applies AI scope and summary, then keeps them if another analysis fails', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    const reasons = await screen.findByText('已按 Jira 自动勾选关联文件');
    await user.click(reasons);
    expect(screen.getByText('影响登录流程')).toBeTruthy();
    expect(bridge.analyzeScope).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', jira, candidates: candidates.candidates }));
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    expect(within(repoRow('App')).getByText('已选 0 / 共 1 个文件')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '提交摘要' })).toBeNull();

    bridge.analyzeScope.mockResolvedValueOnce({ ok: false, errorCode: 'TIMEOUT', repos: [] });
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(await screen.findByText('AI 分析超时，可重试或手动勾选')).toBeTruthy();
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ submitSummary: analysis.suggestedSummary }));
  });

  it('cancels stale analysis after changing Jira and omits its suggested summary', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await user.click(screen.getByRole('button', { name: '更换' }));
    await user.click(await screen.findByRole('option', { name: /SAGA2-102/ }));
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.analyzeScope.mock.calls[0][0].requestId });
    await act(async () => resolveAnalysis(analysis));
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ jiraKey: otherJira.key }));
    expect(bridge.submitBatch.mock.calls[0][0]).not.toHaveProperty('submitSummary');
  });

  it('locks scope actions while analysis runs and cancels on demand or on close', async () => {
    const { user, onClose } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(within(repoRow('GameDepot')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '刷新仓库' }).disabled).toBe(true);
    expect(within(repoRow('GameDepot')).getByRole<HTMLButtonElement>('button', { name: '刷新该仓库修改文件' }).disabled).toBe(true);
    const pending = screen.getByRole('button', { name: '正在分析关联文件…' });
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(pending.parentElement?.parentElement).toBe(screen.getByRole('button', { name: '取消分析' }).parentElement);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(true);
    expect(screen.getByText('等待后台任务完成…')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '取消分析' }));
    expect(bridge.cancel).toHaveBeenLastCalledWith({ requestId: bridge.analyzeScope.mock.calls[0][0].requestId });
    await act(async () => resolveAnalysis(analysis));
    expect(within(repoRow('App')).getByText('已选 0 / 共 1 个文件')).toBeTruthy();

    bridge.analyzeScope.mockReturnValueOnce(new Promise(() => undefined));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await user.click(screen.getByRole('button', { name: /^取消$/ }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(bridge.cancel).toHaveBeenCalledTimes(2);
    expect(bridge.cancel).toHaveBeenLastCalledWith({ requestId: bridge.analyzeScope.mock.calls[1][0].requestId });
  });

  it('finds reviewers by discipline or email and passes the chosen addresses to submission', async () => {
    const { user, onSubmitted } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '选择评审人' }));
    expect(await screen.findByRole('checkbox', { name: '林岚' })).toBeTruthy();
    expect(bridge.listReviewers).toHaveBeenCalledOnce();
    const search = screen.getByRole('textbox', { name: '搜索姓名、邮箱或职能…' });
    await user.type(search, 'program');
    expect(screen.queryByRole('checkbox', { name: '丁宁' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: '林岚' }));
    await user.clear(search);
    await user.type(search, 'chen@example.com');
    await user.click(screen.getByRole('checkbox', { name: '陈晨' }));
    await user.click(screen.getByRole('button', { name: '确定' }));
    await user.click(screen.getByRole('button', { name: /林岚/ }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledOnce());
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ reviewers: ['chen@example.com'] }));
  });

  it('preselects program collaborators by email and keeps the selection cleared when reopened', async () => {
    collab.access = {
      ...collab.access,
      accessMode: 'free',
      available: true,
      members: [
        { id: 'member-1', name: '林岚', email: ' LIN@EXAMPLE.COM ' },
        { id: 'member-3', name: '丁宁', email: 'design@example.com' },
        { id: 'viewer', name: '登录用户', email: 'SELF@EXAMPLE.COM' },
      ],
    };
    const { user } = renderDialog();
    const editReviewers = await screen.findByRole('button', { name: '修改' });
    await selectJira(user);
    await selectLocalFile(user);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(false);
    expect(screen.getByRole('button', { name: /林岚/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /登录用户|丁宁/ })).toBeNull();
    await user.click(editReviewers);
    const checked = screen.getByRole<HTMLInputElement>('checkbox', { name: '林岚' });
    expect(checked.checked).toBe(true);
    expect(within(checked.closest('li')!).getByText('协作中')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: '丁宁' })).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '登录用户' }).checked).toBe(false);
    await user.click(screen.getByRole('button', { name: '清空' }));
    await user.click(screen.getByRole('button', { name: '确定' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(true);
    expect(screen.getByText('请选择至少 1 位评审人')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择评审人' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '林岚' }).checked).toBe(false);
    expect(bridge.listReviewers).toHaveBeenCalledOnce();
  });

  it('loads collaboration details for the app-level host outside the layout provider', async () => {
    setDataOwnerGeneration('current-account', 4);
    const getSession = vi.fn(async () => ({
      accessMode: 'free', isOwner: true, sessionOwnerId: 'viewer', members: [
        { id: 'member-1', name: '林岚', email: 'lin@example.com' },
        { id: 'viewer', name: '登录用户', email: 'self@example.com' },
      ],
    }));
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge, mekaCollab: { getSession } });
    render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1' }));
    expect(await screen.findByRole('button', { name: /林岚/ })).toBeTruthy();
    expect(getSession).toHaveBeenCalledExactlyOnceWith(4, 'session-1');
  });

  it('displays the failed P4 scan, retries it, and counts files once the scan succeeds', async () => {
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [
      { ...local, changedFiles: [], hasChanges: false, scanError: '[p4_scan] P4 CLI unavailable' },
    ], warnings: ['Unable to scan a local P4 workspace', '[collect_workspaces] 未能获取所有工作区。'] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    const failed = within(repoRow('GameDepot'));
    expect(failed.getByRole('alert').textContent).toContain('扫描失败 · 扫描本地 P4 · P4 CLI unavailable');
    expect(failed.queryByText('0 个修改')).toBeNull();
    expect(screen.queryByText('Unable to scan a local P4 workspace')).toBeNull();
    expect(screen.getByText('收集工作区 · 未能获取所有工作区。')).toBeTruthy();
    await user.click(failed.getByRole('button', { name: '刷新该仓库修改文件' }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'session-1', targetKey: local.targetKey, requestId: expect.any(String) }));
    await waitFor(() => expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy());
  });

  it('displays failed remote statuses outside the unchanged group and keeps the Chinese reason', async () => {
    const discover = bridge.listCandidates.getMockImplementation()!;
    bridge.listCandidates.mockImplementation((input) => input.scope === 'local' ? discover(input) : Promise.resolve({
      ...candidates, candidates: [
        { ...submodule, vcsState: 'error', scanError: '读取远程 Git 状态超时。' },
        { ...root, hasChanges: false, changedFiles: [], vcsState: 'offline', scanError: '远程设备已离线。' },
        { ...submodule, displayName: 'Tools', repoKey: 'git:tools', targetKey: 'git:tools', vcsState: 'uninitialized' },
      ],
    }));
    renderDialog();
    await screen.findByText('Lib');
    for (const [name, message] of [
      ['Lib', '扫描失败 · 读取远程 Git 状态超时。'], ['App', '扫描失败 · 远程设备已离线。'], ['Tools', '扫描失败'],
    ]) {
      const row = within(repoRow(name));
      expect(row.getByRole('alert').textContent).toBe(message);
      expect(row.queryByText('0 个修改')).toBeNull();
      expect(row.getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(true);
    }
    expect(screen.queryByRole('button', { name: /无修改的仓库/ })).toBeNull();
  });

  it('sends autoMerge when checked and resets the checkbox on the next open', async () => {
    const { user, onSubmitted } = renderDialog();
    await screen.findByText('GameDepot');
    const autoMerge = screen.getByRole<HTMLInputElement>('checkbox', { name: '自动合并' });
    expect(autoMerge.checked).toBe(false);
    await user.click(autoMerge);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledOnce());
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ autoMerge: true }));
    await user.click(screen.getByRole('button', { name: '打开提审' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '自动合并' }).checked).toBe(false);
  });

  it('routes shared guest lookup, diff, analysis, cancellation and submission to the same device', async () => {
    const deviceId = 'shared-task-device';
    const { user } = renderDialog(deviceId);
    await screen.findByText('GameDepot');
    expect(bridge.listCandidates.mock.calls.map(([input]) => input)).toEqual(['local', 'remote'].map((scope) =>
      expect.objectContaining({ scope, sessionId: 'session-1', deviceId, requestId: expect.any(String) })),
    );
    await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '刷新该仓库修改文件' }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, sessionId: 'session-1' }));
    await selectJira(user);
    expect(bridge.searchJira).toHaveBeenCalledWith(expect.objectContaining({ deviceId, sessionId: 'session-1' }));

    await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('button', { name: '查看变更' }));
    await screen.findByText('+ refreshToken()');
    expect(bridge.readFileDiff).toHaveBeenCalledWith(expect.objectContaining({ deviceId, sessionId: 'session-1' }));
    await user.keyboard('{Escape}');
    await selectLocalFile(user);

    await selectReviewer(user);
    expect(bridge.listReviewers).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, sessionId: 'session-1', requestId: expect.any(String) }));

    bridge.analyzeScope.mockReturnValueOnce(new Promise(() => undefined));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(bridge.analyzeScope).toHaveBeenCalledWith(expect.objectContaining({ deviceId, sessionId: 'session-1' }));
    await user.click(screen.getByRole('button', { name: '取消分析' }));
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId, requestId: bridge.analyzeScope.mock.calls[0][0].requestId });
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ deviceId, autoMerge: false }));
  });

  it('uses one global dialog for both the renderer event and the plugin panel event', async () => {
    const { unmount } = render(<MekaReviewSubmitDialogHost />);
    const user = userEvent.setup();
    act(() => openMekaReviewDialog({ sessionId: 'session-1', deviceId: 'shared-device' }));
    await screen.findByText('GameDepot');
    expect(bridge.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'session-1', deviceId: 'shared-device', requestId: expect.any(String) }));
    expect(screen.getAllByRole('dialog', { name: '提审' })).toHaveLength(1);
    await user.keyboard('{Escape}');

    act(() => bridge.onOpenRequested.mock.lastCall![0]({ sessionId: 'session-2', source: 'plugin_panel' }));
    await screen.findByText('GameDepot');
    expect(bridge.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'session-2', requestId: expect.any(String) }));
    expect(screen.getAllByRole('dialog', { name: '提审' })).toHaveLength(1);
    const stop = bridge.onOpenRequested.mock.results.at(-1)?.value;
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('opens diagnostics while repository scanning and closes only the top dialog on Escape', async () => {
    bridge.listCandidates.mockImplementation(() => new Promise(() => undefined));
    render(<MekaReviewSubmitDialogHost />);
    const user = userEvent.setup();
    act(() => openMekaReviewDialog({ sessionId: 'session-1', deviceId: 'device-1' }));
    const trigger = await screen.findByRole<HTMLButtonElement>('button', { name: '诊断' });
    expect(screen.getByText('正在扫描关联仓库…')).toBeTruthy();
    expect(trigger.disabled).toBe(false);
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: '提审诊断' }).classList.contains('z-modal-nested')).toBe(true);
    expect(bridge.diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session-1', deviceId: 'device-1', requestId: expect.any(String), includeLogs: true });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '提审诊断' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '提审' })).toBeTruthy();
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId: 'device-1', requestId: bridge.diagnose.mock.calls[0][0]?.requestId });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '提审' })).toBeNull();
  });

  it('opens one standalone diagnostics dialog for repeated board events', async () => {
    const { unmount } = render(<MekaReviewSubmitDialogHost />);
    const handler = bridge.onDiagnosticsRequested.mock.lastCall![0];
    act(() => handler({ sessionId: 'board-1', source: 'plugin_panel' }));
    await waitFor(() => expect(bridge.diagnose).toHaveBeenCalledOnce());
    act(() => handler({ sessionId: 'board-1', source: 'plugin_panel' }));
    expect(screen.getAllByRole('dialog', { name: '提审诊断' })).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: '提审' })).toBeNull();
    expect(bridge.diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: 'board-1', deviceId: undefined, requestId: expect.any(String), includeLogs: true });
    const stop = bridge.onDiagnosticsRequested.mock.results.at(-1)?.value;
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });
});
