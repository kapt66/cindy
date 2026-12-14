/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration, __testing as dataOwnerTesting } from '@/contexts/dataOwnerGeneration';
import type { CollabAccessMode, CollabPerson } from '@/features/session-collab/sessionCollab';
import { toast } from '@/lib/toast';
import zh from '@/i18n/locales/zh-CN/common.json';

import { createIpcError } from '../../../../shared/ipc-errors';
import type {
  MekaReviewCandidateRepo,
  MekaReviewCandidatesResponse,
  MekaReviewOpenTarget,
  MekaReviewScanRepoResponse,
  MekaReviewScopeAnalyzeResult,
  MekaReviewSubmitBatchResponse,
  MekaReviewSubmitBridge,
  MekaReviewDesktopSubmitBridge,
  MekaReviewUnshelveResult,
  MekaReviewUpdateTarget,
} from '../../../../shared/meka-review-submit';
import { maxSelectedFilesForTarget, MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH } from '../../../../shared/meka-review-submit';
import { MekaReviewSubmitDialog } from '../MekaReviewSubmitDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';
import { MekaReviewSubmitReceiptView } from '../MekaReviewSubmitReceiptView';
import { TASK_TIMEOUT_MS } from '../asyncTasks';
import { openMekaReviewDialog } from '../openMekaReviewDialog';
import { P4_REVERT_PREFERENCE_KEY } from '../p4RevertPreference';
import {
  readReviewSubmitSessionDraft, REVIEW_SUBMIT_SESSION_DRAFT_KEY, saveReviewSubmitSessionDraft,
  __testing as draftTesting,
} from '../reviewSubmitSessionDraft';

const collab = vi.hoisted(() => ({
  access: { accessMode: 'off' as CollabAccessMode, available: false, members: [] as CollabPerson[], refresh: vi.fn() },
  remoteSession: null as { deviceLinkDeviceId: string; deviceLinkConnectionStatus: 'disconnected' } | null,
  email: 'self@example.com',
  name: '登录用户',
}));
const sessionBinding = vi.hoisted(() => ({
  session: null as { remoteHostId: string | null; workingDir: string | null } | null,
}));

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuthUser: () => ({ email: collab.email, name: collab.name }) }));
vi.mock('@/hooks/useCCSessions', async importOriginal => ({
  ...await importOriginal<typeof import('@/hooks/useCCSessions')>(),
  useCCSessionById: (id?: string) => id ? sessionBinding.session : null,
}));
vi.mock('@/features/session-collab/SessionCollabHostProvider', () => ({
  useSessionCollabAccess: () => collab.access,
  useSessionCollabViewerEmail: () => undefined,
}));
vi.mock('@/features/device-link/remoteProjectsStore', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/device-link/remoteProjectsStore')>(),
  useRemoteProjectSessionById: () => collab.remoteSession,
}));

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>, values?: Record<string, unknown>) => {
      const logCopy = key.startsWith('mekaReviewSubmit.approvalLogs')
        ? zh.mekaReviewSubmit[key.split('.')[1] as keyof typeof zh.mekaReviewSubmit] : undefined;
      const template = typeof fallback === 'string' ? fallback : logCopy ?? key;
      const variables = typeof fallback === 'object' ? fallback : values;
      return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(variables?.[name] ?? ''));
    },
  }),
}));

const P4_REVERT_OPTION = 'P4 提审后还原本地文件（仅保留搁置文件）';
const REMOTE_P4_REVERT_OPTION = 'P4 提审后还原远程设备上的文件（仅保留搁置文件）';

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
const newestReview: MekaReviewOpenTarget = {
  runId: 'git-newest', revision: 8, pipelineStage: 'remote_reviewing', targetType: root.targetType,
  repoKey: root.repoKey, updatedAt: 200, authorizedPaths: ['auth/token.ts'], mergeRequestIid: 42,
};
const olderReview: MekaReviewOpenTarget = { ...newestReview, runId: 'git-older', revision: 3, updatedAt: 100, mergeRequestIid: 37 };
const submodule: MekaReviewCandidateRepo = {
  ...root, repoKind: 'git_submodule', repoKey: 'git:lib', targetKey: 'git:lib', displayName: 'Lib',
  repositoryId: 'lib', rootCheckout: false, hasChanges: false, changedFiles: [], existingActiveRun: null,
};
const candidates: MekaReviewCandidatesResponse = { projectKey: 'SAGA2', batchId: null, candidates: [local, root, submodule] };
const submitted: MekaReviewSubmitBatchResponse = { batchId: 'batch-1', submitTitle: jira.key + ' ' + jira.summary, runs: [] };
const analysis: MekaReviewScopeAnalyzeResult = {
  ok: true,
  suggestedSummary: '批级概览',
  repos: [{ repoKey: local.repoKey, targetKey: local.targetKey, selectedPaths: ['auth/login.ts', 'not-a-candidate'],
    reason: '影响登录流程', suggestedSummary: '修复令牌刷新并发', suggestedDetail: '同步刷新操作。\n避免重复请求。' }],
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
    listAddableRepos: vi.fn<NonNullable<MekaReviewSubmitBridge['listAddableRepos']>>(async () => ({ supported: false, items: [] })),
    scanRepo: vi.fn<MekaReviewSubmitBridge['scanRepo']>(async ({ targetKey }) => ({
      candidate: candidates.candidates.find((candidate) => candidate.targetKey === targetKey)!,
    })),
    readFileDiff: vi.fn<MekaReviewSubmitBridge['readFileDiff']>(async () => ({ diff: '+ refreshToken()' })),
    analyzeScope: vi.fn<MekaReviewSubmitBridge['analyzeScope']>(async () => analysis),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>(async () => ({ cancelled: true })),
    submitBatch: vi.fn<MekaReviewSubmitBridge['submitBatch']>(async () => submitted),
    unshelveReview: vi.fn<MekaReviewDesktopSubmitBridge['unshelveReview']>(),
    onOwnerApprovalRequested: vi.fn<NonNullable<MekaReviewSubmitBridge['onOwnerApprovalRequested']>>(() => vi.fn()),
    onOwnerApprovalDismissed: vi.fn<NonNullable<MekaReviewSubmitBridge['onOwnerApprovalDismissed']>>(() => vi.fn()),
    respondOwnerApproval: vi.fn<NonNullable<MekaReviewSubmitBridge['respondOwnerApproval']>>(async () => ({ accepted: true })),
    onOpenRequested: vi.fn<MekaReviewSubmitBridge['onOpenRequested']>(() => vi.fn()),
    diagnose: vi.fn<NonNullable<MekaReviewSubmitBridge['diagnose']>>(() => new Promise(() => undefined)),
    onDiagnosticsRequested: vi.fn<NonNullable<MekaReviewSubmitBridge['onDiagnosticsRequested']>>(() => vi.fn()),
  } satisfies MekaReviewSubmitBridge & Pick<MekaReviewDesktopSubmitBridge, 'unshelveReview'>;
}

let bridge: ReturnType<typeof setupBridge>;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  draftTesting.reset();
  collab.access = { accessMode: 'off', available: false, members: [], refresh: vi.fn() };
  collab.remoteSession = null;
  sessionBinding.session = null;
  collab.email = 'self@example.com';
  collab.name = '登录用户';
  bridge = setupBridge();
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  dataOwnerTesting.reset();
});

function renderDialog(deviceId?: string) {
  const onSubmitted = vi.fn();
  const onClose = vi.fn();
  const onOpenDiagnostics = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(true);
    return <>
      <button onClick={() => setOpen(true)}>打开提审</button>
      <MekaReviewSubmitDialog open={open} sessionId="session-1" deviceId={deviceId} onSubmitted={onSubmitted} onOpenDiagnostics={onOpenDiagnostics} onClose={() => {
        onClose();
        setOpen(false);
      }} />
    </>;
  }
  return { ...render(<Harness />), onClose, onSubmitted, onOpenDiagnostics, user: userEvent.setup() };
}

function expectToast(kind: 'success' | 'warning' | 'error', message: string) {
  expect(toast[kind]).toHaveBeenLastCalledWith(message);
  const dialog = within(screen.getByRole('dialog', { name: '提审' }));
  expect(dialog.queryByText(message)).toBeNull();
  expect(dialog.queryByText(/^AI 分析完成：/)).toBeNull();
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

async function selectGitFile(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(repoRow(root.displayName)).getByRole('button', { name: '选择文件' }));
  await user.click(screen.getByRole('checkbox', { name: 'auth/token.ts' }));
  await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
}

function listGitReviews(getReviews: (jiraKey?: string) => MekaReviewOpenTarget[] | undefined) {
  bridge.listCandidates.mockImplementation(async ({ scope, jiraKey }) => ({ ...candidates,
    candidates: scope === 'local' ? [local] : [{ ...root, openReviews: getReviews(jiraKey) }],
  }));
}

function listLocalCandidate(candidate: MekaReviewCandidateRepo) {
  bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates,
    candidates: scope === 'local' ? [candidate] : [root, submodule],
  }));
}

function localCheckAssigneeField() {
  return within(screen.getByRole('region', { name: '本地初检经办人' }));
}

describe('scoped review updates', () => {
  const updateTarget: MekaReviewUpdateTarget = {
    runId: 'scoped-run', expectedRevision: 2, jiraKey: jira.key, jiraTitle: jira.summary,
    repoKey: local.repoKey, targetKey: local.targetKey, targetType: 'local_p4', clNumber: 42,
    failureSummary: '修复权限检查', authorizedPaths: ['auth/login.ts'], reviewers: [{ email: 'lin@example.com', name: '林岚' }],
    localCheckAssignee: { email: 'assignee@example.com', name: '初检经办人' },
  };
  const review: MekaReviewOpenTarget = { runId: updateTarget.runId, revision: 7, pipelineStage: 'local_check_failed',
    targetType: 'local_p4', repoKey: local.repoKey, updatedAt: 100, authorizedPaths: ['auth/login.ts'], changelist: 42 };
  const scopedRepo = { ...local, openReviews: [{ ...review, runId: 'another-run' }, review] };

  function renderUpdate(deviceId?: string) {
    const user = userEvent.setup();
    render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1', deviceId, updateTarget }));
    return user;
  }

  it('locks Jira and the original review, isolates the saved draft, and submits newly selected files in the same repository', async () => {
    const scope = JSON.stringify(['self@example.com', 'session-1', 'local']);
    saveReviewSubmitSessionDraft(scope, { jira: otherJira, analysisHint: '旧草稿' });
    await waitFor(() => expect(localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY)).toContain('旧草稿'));
    const original = localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY);
    const storageRead = vi.spyOn(Storage.prototype, 'getItem');
    const storageWrite = vi.spyOn(Storage.prototype, 'setItem');
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [
      { ...scopedRepo, targetKey: 'other-p4-client', displayName: 'Other P4 client' }, scopedRepo, root,
    ] });
    const user = renderUpdate();
    expect(await screen.findByRole('dialog', { name: '更新提审 · CL #42（SAGA2-101）' })).toBeTruthy();
    await screen.findByText('GameDepot');
    expect(screen.getByText('更新原评审 · CL #42')).toBeTruthy();
    expect(screen.getByText('修复权限检查')).toBeTruthy();
    expect(screen.getByText('初检经办人')).toBeTruthy();
    expect(screen.getByText('林岚')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(更换|添加仓库|新建评审)$/ })).toBeNull();
    expect(screen.queryByText('Other P4 client')).toBeNull();
    expect(screen.queryByText('App')).toBeNull();
    expect(bridge.listAddableRepos).not.toHaveBeenCalled();
    const hint = screen.getByRole('textbox', { name: 'AI 分析提示' });
    expect(hint).toHaveProperty('value', '修复本次初检指出的问题：修复权限检查');
    await user.type(hint, '，增加回归用例');
    await user.click(screen.getByRole('button', { name: /AI 自动分析关联文件/ }));
    expect(bridge.analyzeScope).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      priorAuthorizedPaths: ['auth/login.ts'], analysisHint: '修复本次初检指出的问题：修复权限检查，增加回归用例',
      candidates: [scopedRepo], jira: expect.objectContaining({ key: jira.key }),
    }));
    await user.click(screen.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole('checkbox', { name: 'auth/login.ts' })).toHaveProperty('checked', true);
    await user.click(screen.getByRole('checkbox', { name: 'auth/login.ts' }));
    await user.click(screen.getByRole('checkbox', { name: 'assets/map.bin' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 2）' }));
    await user.click(screen.getByRole('button', { name: '更新提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ jiraKey: jira.key,
      reviewers: ['lin@example.com'], items: [expect.objectContaining({ submissionMode: 'update', updateRunId: 'scoped-run',
        expectedRevision: 7, selectedPaths: ['assets/map.bin'], localCheckAssignee: updateTarget.localCheckAssignee })] }));
    expect(storageRead.mock.calls.some(([key]) => key === REVIEW_SUBMIT_SESSION_DRAFT_KEY)).toBe(false);
    expect(storageWrite.mock.calls.some(([key]) => key === REVIEW_SUBMIT_SESSION_DRAFT_KEY)).toBe(false);
    expect(localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY)).toBe(original);
  });

  it('blocks updates when the original run is closed even when another review is open', async () => {
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [{ ...scopedRepo,
      targetKey: 'current-client-key', openReviews: [{ ...review, runId: 'different-run' }],
    }] });
    renderUpdate();
    expect(await screen.findByText('GameDepot')).toBeTruthy();
    expect(screen.getByText('原提审单已关闭或状态已变更，无法直接更新。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '更新提审' })).toHaveProperty('disabled', true);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
  });

  it('opens a fresh update form when the same review is reopened with a newer revision', async () => {
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [scopedRepo] });
    const user = renderUpdate();
    const hint = await screen.findByRole('textbox', { name: 'AI 分析提示' });
    await user.type(hint, '，旧备注');
    await act(async () => openMekaReviewDialog({
      sessionId: 'session-1', updateTarget: { ...updateTarget, expectedRevision: 3, failureSummary: '修复回归用例' },
    }));
    expect(screen.getByText('修复回归用例')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '修复本次初检指出的问题：修复回归用例');
    expect(hint.isConnected).toBe(false);
  });

  it('cancels locked Jira requests on a shared target change and close and ignores the old reply', async () => {
    const previous = Promise.withResolvers<Awaited<ReturnType<MekaReviewSubmitBridge['searchJira']>>>();
    const current = Promise.withResolvers<Awaited<ReturnType<MekaReviewSubmitBridge['searchJira']>>>();
    bridge.searchJira.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [scopedRepo] });
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    const props = { open: true, sessionId: 'session-1', deviceId, updateTarget, onClose: vi.fn() };
    const { rerender } = await act(async () => render(<MekaReviewSubmitDialog {...props} />));
    const first = bridge.searchJira.mock.calls[0][0];
    expect(first).toEqual({ query: jira.key, sessionId: 'session-1', deviceId, requestId: expect.any(String) });
    await act(async () => rerender(<MekaReviewSubmitDialog {...props}
      updateTarget={{ ...updateTarget, expectedRevision: 3, jiraKey: otherJira.key, jiraTitle: otherJira.summary }} />));
    expect(bridge.cancel).toHaveBeenCalledWith({ deviceId, requestId: first.requestId });
    const second = bridge.searchJira.mock.calls[1][0];
    expect(second).toEqual({ query: otherJira.key, sessionId: 'session-1', deviceId, requestId: expect.any(String) });
    expect(second.requestId).not.toBe(first.requestId);
    await act(() => previous.resolve({ projectKey: 'SAGA2', source: 'live', items: [{ ...jira, summary: '旧请求晚到的标题' }] }));
    expect(screen.queryByText('旧请求晚到的标题')).toBeNull();
    expect(screen.getByText(otherJira.summary)).toBeTruthy();
    rerender(<MekaReviewSubmitDialog {...props} open={false} />);
    expect(bridge.cancel).toHaveBeenCalledWith({ deviceId, requestId: second.requestId });
  });

  it('keeps an empty target visible, restores its shelf, and refreshes the selectable files', async () => {
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [{ ...scopedRepo, changedFiles: [], hasChanges: false }] });
    const openedFiles = [{ ...local.changedFiles[0], changelist: '42', shelved: true }, local.changedFiles[1]];
    bridge.scanRepo.mockResolvedValue({ candidate: { ...scopedRepo, changedFiles: openedFiles } });
    const pending = Promise.withResolvers<MekaReviewUnshelveResult>();
    bridge.unshelveReview.mockReturnValue(pending.promise);
    const user = renderUpdate();
    const restore = await screen.findByRole('button', { name: '恢复搁置改动到本机' });
    expect(screen.queryByRole('button', { name: /无修改的仓库/ })).toBeNull();
    expect(screen.getByText(/如无需保留改动，可回看板中止提审/)).toBeTruthy();
    await user.click(restore);
    expect(restore.getAttribute('aria-busy')).toBe('true');
    expect(bridge.unshelveReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'session-1',
      runId: updateTarget.runId, clNumber: 42, expectedRevision: 7, targetKey: local.targetKey }));
    await act(() => pending.resolve({ ok: true, changelist: 42, shelvedCount: 1, restoredFiles: ['auth/login.ts'] }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: local.targetKey }));
    expect(toast.success).toHaveBeenLastCalledWith('已将 CL #42 的搁置改动恢复到工作区。');
    await user.click(screen.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole('checkbox', { name: 'auth/login.ts' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'auth/login.ts' })).toHaveProperty('disabled', false);
  });

  it('requests shared owner approval and surfaces conflicts without refreshing as if the restore succeeded', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [{ ...scopedRepo, changedFiles: [] }] });
    bridge.unshelveReview.mockResolvedValue({ ok: false, errorCode: 'MEKA_REVIEW_P4_UNSHELVE_CONFLICT', conflictPaths: ['auth/conflict.ts'] });
    const user = renderUpdate(deviceId);
    await user.click(await screen.findByRole('button', { name: '恢复搁置改动到本机' }));
    expect(bridge.unshelveReview).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    expect(bridge.unshelveReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, ownerApprovalRequested: true }));
    expect(await screen.findByText('auth/conflict.ts')).toBeTruthy();
    expect(toast.error).toHaveBeenLastCalledWith('有文件与本机改动冲突。请先处理冲突再重试。');
    expect(bridge.scanRepo).not.toHaveBeenCalled();
  });

  it('shows the owner which changelist will be restored before approval', async () => {
    render(<MekaReviewSubmitDialogHost />);
    const receive = bridge.onOwnerApprovalRequested.mock.lastCall![0];
    act(() => receive({ requesterName: '林岚', sessionId: 'session-1', approvalId: 'restore-approval', action: 'unshelve-review',
      summary: 'Restore CL #42', expiresAtMs: Date.now() + 60_000 }));
    const dialog = screen.getByRole('alertdialog', { name: '林岚 请求恢复搁置改动' });
    expect(within(dialog).getByText('恢复 CL #42 的搁置改动到本机。')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: '允许' }));
    expect(bridge.respondOwnerApproval).toHaveBeenCalledExactlyOnceWith({ approvalId: 'restore-approval', approved: true });
  });

  it.each(['missing shelf', 'approval denied'] as const)('reports %s through Toast without adding a repository alert', async failure => {
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [{ ...scopedRepo, changedFiles: [] }] });
    if (failure === 'missing shelf') {
      bridge.unshelveReview.mockResolvedValue({ ok: false, errorCode: 'MEKA_REVIEW_P4_SHELF_NOT_FOUND' });
    } else {
      bridge.unshelveReview.mockRejectedValue(createIpcError('PRECONDITION_FAILED', 'MEKA_REVIEW_APPROVAL_DENIED'));
    }
    const deviceId = failure === 'approval denied' ? sharedTaskHostPeer('task-1', 'host-device') : undefined;
    const user = renderUpdate(deviceId);
    await user.click(await screen.findByRole('button', { name: '恢复搁置改动到本机' }));
    if (deviceId) await user.click(screen.getByRole('button', { name: '发送请求' }));
    const message = failure === 'missing shelf' ? '原 CL 中没有可恢复的搁置改动。' : '房主拒绝了请求';
    const notify = failure === 'missing shelf' ? toast.error : toast.warning;
    await waitFor(() => expect(notify).toHaveBeenCalledExactlyOnceWith(message));
    expect(within(repoRow('GameDepot')).queryByRole('alert')).toBeNull();
    expect(screen.queryByText(message)).toBeNull();
    expect(bridge.scanRepo).not.toHaveBeenCalled();
  });
});

describe('MekaReviewSubmitDialog', () => {
  it.each([
    ['MCPR project', 'mcpr:project', '/mcpr/project', false, true],
    ['PSB project', 'psb:session', '/psb-project/project', false, true],
    ['PSB workspace', 'psb:session', '/psb-remote/checkout', false, false],
    ['local session with remote candidates', null, '/local/checkout', false, false],
    ['shared guest', 'mcpr:project', '/mcpr/project', true, false],
  ] as const)('shows the applicable scope in the dialog description for %s', async (_name, remoteHostId, workingDir, shared, remote) => {
    sessionBinding.session = { remoteHostId, workingDir };
    await act(async () => { renderDialog(shared ? sharedTaskHostPeer('task', 'host') : undefined); });
    const dialog = screen.getByRole('dialog', { name: '提审' });
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent)
      .toBe(remote ? zh.mekaReviewSubmit.remoteProjectScope : zh.mekaReviewSubmit.brandLabel);
  });

  it('uses newly discovered remote Git changes without immediately scanning the same repository again', async () => {
    sessionBinding.session = { remoteHostId: 'mcpr:project', workingDir: '/mcpr/project' };
    const remote: MekaReviewCandidateRepo = {
      ...root, targetType: 'mcpr_remote_git', repoKey: 'mcpr:project', targetKey: 'mcpr:project',
      displayName: 'Remote app', workspaceId: undefined, remoteProjectId: 'project',
      sourceKind: 'main_session', sessionId: 'session-1', vcsState: 'ready',
    };
    let latest = remote;
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({
      ...candidates, candidates: scope === 'remote' ? [latest] : [],
    }));
    const { user } = renderDialog();
    await screen.findByText(remote.displayName);

    latest = { ...remote, changedFiles: [{ path: 'new-from-discovery.ts', action: 'add' }] };
    await user.click(screen.getByRole('button', { name: '刷新仓库' }));
    expect(bridge.listCandidates.mock.calls.filter(([request]) => request.scope === 'remote')).toHaveLength(2);
    expect(bridge.scanRepo).not.toHaveBeenCalled();
    const repo = within(repoRow(remote.displayName));
    await user.click(repo.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole('checkbox', { name: 'new-from-discovery.ts' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'auth/token.ts' })).toBeNull();
    await user.keyboard('{Escape}');

    bridge.scanRepo.mockResolvedValueOnce({ candidate: latest });
    await user.click(repo.getByRole('button', { name: '刷新该仓库修改文件' }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: remote.targetKey }));
  });

  it('caps remote files applied by AI analysis before sending the selected paths', async () => {
    sessionBinding.session = { remoteHostId: 'mcpr:project', workingDir: '/mcpr/project' };
    const limit = maxSelectedFilesForTarget('mcpr_remote_git');
    const paths = Array.from({ length: limit + 1 }, (_, i) => 'file-' + i + '.ts');
    const remote: MekaReviewCandidateRepo = { ...root, targetType: 'mcpr_remote_git', displayName: 'Remote app',
      sourceKind: 'main_session', remoteProjectId: 'project', changedFiles: paths.map(path => ({ path, action: 'edit' })) };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'remote' ? [remote] : [] }));
    bridge.analyzeScope.mockResolvedValue({ ok: true, suggestedSummary: '', repos: [
      { targetKey: remote.targetKey, repoKey: remote.repoKey, selectedPaths: paths, reason: '', suggestedSummary: '更新远程项目' },
    ] });
    const { user } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('Remote app 一次最多可提审 ' + limit + ' 个文件。')));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      items: [expect.objectContaining({ selectedPaths: paths.slice(0, limit) })],
    }));
  });

  it.each(['failed remote scan', 'shared ready result'] as const)('retains repository refresh for a %s', async mode => {
    const shared = mode === 'shared ready result';
    const remote: MekaReviewCandidateRepo = {
      ...root, targetType: 'mcpr_remote_git', repoKey: 'mcpr:project', targetKey: 'mcpr:project',
      displayName: 'Remote app', workspaceId: undefined, remoteProjectId: 'project', vcsState: shared ? 'ready' : 'error',
      scanError: shared ? undefined : '远程仓库扫描失败。',
    };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'remote' ? [remote] : [] }));
    bridge.scanRepo.mockResolvedValue({ candidate: { ...remote, vcsState: 'ready', scanError: undefined } });
    const { user } = renderDialog(shared ? sharedTaskHostPeer('task', 'host') : undefined);
    await screen.findByText(remote.displayName);
    await user.click(screen.getByRole('button', { name: '刷新仓库' }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: remote.targetKey }));
  });

  it('clears an old review lookup warning while loading repositories for a different Jira issue', async () => {
    const pending = Promise.withResolvers<void>();
    bridge.listCandidates.mockImplementation(async ({ scope, jiraKey }) => {
      if (jiraKey === otherJira.key) await pending.promise;
      return { ...candidates, candidates: scope === 'local' ? [local] : [{ ...root, openReviewsUnavailable: jiraKey === jira.key }] };
    });
    const { user } = renderDialog();
    await selectJira(user);
    await selectGitFile(user);
    expect(within(repoRow(root.displayName)).getByRole('alert').textContent).toContain('mekaReviewSubmit.openReviewLookupFailed');
    await user.click(screen.getByRole('button', { name: '更换' }));
    await user.click(await screen.findByRole('option', { name: /SAGA2-102/ }));
    expect(bridge.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ jiraKey: otherJira.key }));
    expect(screen.queryByText('mekaReviewSubmit.openReviewLookupFailed')).toBeNull();
    await act(() => pending.resolve());
  });

  it.each([
    ['submitted', '已入队'], ['pending_local_check', '本地初检 · 待检查'],
    ['local_checking', '本地初检'], ['local_fixing', '本地修复'], ['local_check_failed', '本地初检 · 未通过'],
    ['local_check_passed', '本地初检 · 已通过'], ['waiting_related_submissions', '等待合并'],
    ['remote_reviewing', '云端评审'], ['merge_reviewing', '云端评审'],
    ['merge_review_failed', '云端评审 · 未通过'], ['merge_review_passed', '云端评审 · 已通过'],
    ['program_intervention', '待程序终审'], ['auto_submitting', '正在入库'], ['merge_failed', '合并 · 失败'],
    ['completed', '已完成'], ['cancelled', '已取消'], ['failed', '未通过'], ['unknown-stage', '等待状态更新'],
  ])('renders the localized submission status for %s', (pipelineStage, label) => {
    render(<MekaReviewSubmitReceiptView receipt={{
      response: { ...submitted, runs: [{ runId: 'run', repoKey: root.repoKey, targetKey: root.targetKey, attached: false, pipelineStage }] },
      fallback: { repos: [] },
    }} onClose={vi.fn()} />);
    expect(screen.getByText(label)).toBeTruthy();
  });

  it.each(['retry', 'create'] as const)('recovers from an unverified existing review by choosing %s', async (action) => {
    let unavailable = true;
    bridge.listCandidates.mockImplementation(async ({ scope, jiraKey }) => ({ ...candidates,
      candidates: scope === 'local' ? [local] : [{ ...root, ...(jiraKey && (unavailable
        ? { openReviewsUnavailable: true } : { openReviews: [newestReview] })) }],
    }));
    const { user } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await selectGitFile(user);
    const row = within(repoRow(root.displayName));
    expect(row.getByRole('alert').textContent).toContain('mekaReviewSubmit.openReviewLookupFailed');
    expect(screen.getAllByRole('alert').filter(alert => alert.textContent?.includes('mekaReviewSubmit.openReviewLookupFailed'))).toHaveLength(2);
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    expect(submit.disabled).toBe(true);
    await user.click(row.getByRole('button', { name: '刷新该仓库修改文件' }));
    expect(submit.disabled).toBe(true);
    expect(within(repoRow(root.displayName)).getByRole('alert')).toBeDefined();
    if (action === 'retry') {
      unavailable = false;
      await user.click(row.getByRole('button', { name: 'mekaReviewSubmit.retryOpenReviewLookup' }));
      await screen.findByRole('button', { name: '更新 !42' });
    } else {
      await user.click(row.getByRole('button', { name: 'mekaReviewSubmit.createNewReview' }));
    }
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).toMatchObject(action === 'retry'
      ? { submissionMode: 'update', updateRunId: newestReview.runId }
      : { submissionMode: 'create' });
    if (action === 'create') expect(bridge.submitBatch.mock.calls[0][0].items[0]).not.toHaveProperty('updateRunId');
  });

  it('rechecks shared review permission and restores submission and repository controls in place', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    Object.assign(bridge, { addRepo: vi.fn() });
    bridge.availability.mockRejectedValueOnce(new Error('disconnected'))
      .mockResolvedValueOnce({ available: true, addRepoRequiresApproval: true });
    const { user } = renderDialog(deviceId);
    expect((await screen.findByRole('alert')).textContent).toBe('mekaReviewSubmit.sharedAvailabilityFailed');
    expect(bridge.listCandidates).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '添加仓库' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('button', { name: '添加仓库' })).toBeDefined();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    expect(submit.disabled).toBe(false);
    expect(bridge.availability).toHaveBeenNthCalledWith(2, { sessionId: 'session-1', deviceId });
    expect(collab.access.refresh).toHaveBeenCalledOnce();
  });

  it.each([
    ['closed', '房主已关闭协同权限。'],
    ['offline', '房主设备当前离线。'],
    ['unsupported', '当前任务暂不支持共享提审。'],
  ] as const)('shows one shared-review alert and skips scans when %s', async (state, message) => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    if (state === 'closed') collab.access.available = true;
    if (state === 'offline') collab.remoteSession = { deviceLinkDeviceId: deviceId, deviceLinkConnectionStatus: 'disconnected' };
    bridge.availability.mockResolvedValue({ available: state === 'closed' });
    const { onOpenDiagnostics, user } = renderDialog(deviceId);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(bridge.listCandidates).not.toHaveBeenCalled();
    expect(bridge.listAddableRepos).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '刷新仓库' })).toHaveProperty('disabled', true);
    expect(within(alert.parentElement!).getByRole('button', { name: '重试' })).toBeTruthy();
    await user.click(within(alert.parentElement!).getByRole('button', { name: '诊断' }));
    expect(onOpenDiagnostics).toHaveBeenCalledOnce();
  });

  it.each([true, false])('guides an empty session based on whether it can add a personal repository (%s)', async supported => {
    bridge.listCandidates.mockResolvedValue({ ...candidates, candidates: [] });
    bridge.listAddableRepos.mockResolvedValue({ supported, items: [] });
    renderDialog();
    const guide = await screen.findByText(supported ? zh.mekaReviewSubmit.noReposAddGuidance : zh.mekaReviewSubmit.noRepos);
    expect(guide).toBeTruthy();
    expect(Boolean(screen.queryByRole('button', { name: '添加仓库' }))).toBe(supported);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('creates a review without rendering a target switcher when there are no open reviews', async () => {
    collab.email = 'design@example.com';
    collab.name = '丁宁';
    const { user } = renderDialog();
    expect(localCheckAssigneeField().getByText('丁宁')).toBeTruthy();
    expect(bridge.listReviewers).not.toHaveBeenCalled();
    await selectJira(user);
    await selectReviewer(user);
    await selectGitFile(user);
    expect(within(repoRow(root.displayName)).queryByRole('button', { name: /^(更新|新建)/u })).toBeNull();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const item = bridge.submitBatch.mock.calls[0][0].items[0];
    expect(item.submissionMode).toBe('create');
    expect(item.localCheckAssignee).toEqual({ email: 'design@example.com', name: '丁宁' });
    expect(item).not.toHaveProperty('updateRunId');
    expect(item).not.toHaveProperty('expectedRevision');
  });

  it('submits an explicit null after leaving the local check unassigned', async () => {
    const { user } = renderDialog();
    await user.click(localCheckAssigneeField().getByRole('button', { name: '取消指派' }));
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    expect(localCheckAssigneeField().getByText('未指派（待认领）')).toBeTruthy();
    expect(localCheckAssigneeField().getByRole('button', { name: '指派给我' })).toHaveProperty('disabled', false);
    expect(localCheckAssigneeField().getByRole('button', { name: '选择经办人' })).toHaveProperty('disabled', false);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0].items[0].localCheckAssignee).toBeNull();
  });

  it('uses the directory display name when the account name is only its email prefix', async () => {
    collab.name = 'self';
    const { user } = renderDialog();
    expect(localCheckAssigneeField().getByText('self')).toBeTruthy();
    await selectReviewer(user);
    expect(localCheckAssigneeField().getByText('登录用户')).toBeTruthy();
  });

  it('uses the single-select member picker to assign a non-program colleague', async () => {
    const { user } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(localCheckAssigneeField().getByRole('button', { name: '更换经办人' }));
    const picker = within(await screen.findByRole('dialog', { name: '选择经办人' }));
    expect((await picker.findByRole('button', { name: /登录用户/ })).getAttribute('aria-pressed')).toBe('true');
    await user.click(picker.getByRole('button', { name: /丁宁/ }));
    expect(picker.getByRole('button', { name: /登录用户/ }).getAttribute('aria-pressed')).toBe('false');
    await user.click(picker.getByRole('button', { name: '确定' }));
    expect(bridge.listReviewers).toHaveBeenCalledWith({ requestId: expect.any(String), sessionId: 'session-1', purpose: 'local_check_assignee' });
    expect(localCheckAssigneeField().getByText('丁宁')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0]).toMatchObject({
      reviewers: ['lin@example.com'],
      items: [expect.objectContaining({ localCheckAssignee: { email: 'design@example.com', name: '丁宁' } })],
    });
  });

  it.each([
    { existing: { email: 'chen@example.com', name: '陈晨' }, label: '陈晨' },
    { existing: null, label: '未指派（待认领）' },
  ])('uses the open review assignee $label on update', async ({ existing, label }) => {
    listGitReviews((key) => key === jira.key ? [{ ...newestReview, localCheckAssignee: existing }] : undefined);
    const { user } = renderDialog();
    await selectJira(user);
    await screen.findByRole('button', { name: '更新 !42' });
    expect(localCheckAssigneeField().getByText(label)).toBeTruthy();
    await selectReviewer(user);
    await selectGitFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).toMatchObject({
      updateRunId: newestReview.runId, localCheckAssignee: existing,
    });
  });

  it('assigns a previously unassigned local check to the current login in one click', async () => {
    listGitReviews((key) => key === jira.key ? [{ ...newestReview, localCheckAssignee: null }] : undefined);
    const { user } = renderDialog();
    await selectJira(user);
    await screen.findByRole('button', { name: '更新 !42' });
    await selectReviewer(user);
    await selectGitFile(user);
    await user.click(localCheckAssigneeField().getByRole('button', { name: '指派给我' }));
    expect(localCheckAssigneeField().getByText('登录用户')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0].items[0].localCheckAssignee).toEqual({ email: 'self@example.com', name: '登录用户' });
  });

  it.each([[newestReview], [newestReview, olderReview]].map((reviews) => ({ count: reviews.length, reviews })))
    ('defaults to the latest of $count open reviews', async ({ reviews }) => {
      listGitReviews((jiraKey) => jiraKey === jira.key ? reviews : undefined);
      const { user } = renderDialog();
      await selectJira(user);
      await screen.findByRole('button', { name: '更新 !42' });
      await selectReviewer(user);
      await selectGitFile(user);
      await user.click(screen.getByRole('button', { name: '发起提审' }));
      expect(bridge.submitBatch.mock.calls[0][0].items[0]).toMatchObject({
        submissionMode: 'update', updateRunId: newestReview.runId, expectedRevision: newestReview.revision,
      });
    });

  it.each([true, false])('submits the chosen target with create=%s', async (create) => {
    listGitReviews(() => [newestReview, olderReview]);
    const { user } = renderDialog();
    await selectJira(user);
    await user.click(await screen.findByRole('button', { name: '更新 !42' }));
    const options = screen.getAllByRole('menuitemradio');
    expect(options.map((item) => item.textContent)).toEqual(['!42rev. 8', '!37rev. 3', '新建独立评审']);
    expect(options[0].getAttribute('aria-checked')).toBe('true');
    await user.click(options[1]);
    const olderTarget = screen.getByRole('button', { name: '更新 !37' });
    if (create) {
      await user.click(olderTarget);
      await user.click(screen.getByRole('menuitemradio', { name: '新建独立评审' }));
      expect(screen.getByRole('button', { name: '新建评审' })).toBeTruthy();
    }
    await selectReviewer(user);
    await selectGitFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const item = bridge.submitBatch.mock.calls[0][0].items[0];
    if (create) {
      expect(item.submissionMode).toBe('create');
      expect(item).not.toHaveProperty('updateRunId');
      expect(item).not.toHaveProperty('expectedRevision');
    } else {
      expect(item).toMatchObject({ submissionMode: 'update', updateRunId: olderReview.runId, expectedRevision: olderReview.revision });
    }
  });

  it('submits create and update in one batch and badges only the updated receipt', async () => {
    listGitReviews(() => [{ ...newestReview, localCheckAssignee: null }]);
    bridge.submitBatch.mockResolvedValueOnce({ ...submitted, runs: [
      { runId: 'p4-new', repoKey: local.repoKey, targetKey: local.targetKey, attached: false, pipelineStage: 'collecting' },
      { runId: newestReview.runId, repoKey: root.repoKey, targetKey: root.targetKey, attached: false, updated: true,
        pipelineStage: 'remote_reviewing', mergeRequestIid: '42', mergeRequestUrl: 'https://git.example.com/reviews/42' },
    ] });
    const { user } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await selectGitFile(user);
    expect(localCheckAssigneeField().getByText('按各仓库的经办人提交')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0].items).toEqual([
      expect.objectContaining({ repoKey: local.repoKey, submissionMode: 'create', localCheckAssignee: { email: collab.email, name: collab.name } }),
      expect.objectContaining({ repoKey: root.repoKey, submissionMode: 'update', updateRunId: newestReview.runId, expectedRevision: 8, localCheckAssignee: null }),
    ]);
    const updated = within((await screen.findByRole('heading', { name: root.displayName })).closest('li')!);
    const created = within(screen.getByRole('heading', { name: local.displayName }).closest('li')!);
    expect(updated.getByText('已更新评审')).toBeTruthy();
    expect(updated.getByRole('button', { name: '查看 MR' })).toBeTruthy();
    expect(created.getByText('已入队')).toBeTruthy();
    expect(created.queryByText('已更新评审')).toBeNull();
  });

  it('clears the manually selected target when switching Jira and never submits the previous run', async () => {
    listGitReviews((jiraKey) => jiraKey === jira.key ? [newestReview, olderReview] : []);
    const { user } = renderDialog();
    await selectJira(user);
    await user.click(await screen.findByRole('button', { name: '更新 !42' }));
    await user.click(screen.getByRole('menuitemradio', { name: /!37/ }));
    await selectReviewer(user);
    await selectGitFile(user);
    await user.click(screen.getByRole('button', { name: '更换' }));
    await user.click(await screen.findByRole('option', { name: /SAGA2-102/ }));
    expect(bridge.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ jiraKey: otherJira.key }));
    expect(within(repoRow(root.displayName)).queryByRole('button', { name: /^(更新|新建)/u })).toBeNull();
    expect(toast.warning).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const request = bridge.submitBatch.mock.calls[0][0];
    expect(request.jiraKey).toBe(otherJira.key);
    expect(request.items[0].submissionMode).toBe('create');
    expect(request.items[0]).not.toHaveProperty('updateRunId');
  });

  it.each(['retained', 'latest', 'create'] as const)('refreshes the chosen review and handles %s', async (outcome) => {
    let reviews = [newestReview, olderReview];
    listGitReviews(() => reviews);
    const { user } = renderDialog();
    await selectJira(user);
    await user.click(await screen.findByRole('button', { name: '更新 !42' }));
    await user.click(screen.getByRole('menuitemradio', { name: /!37/ }));
    await selectReviewer(user);
    await selectGitFile(user);
    reviews = outcome === 'retained' ? [newestReview, { ...olderReview, revision: 4 }] : outcome === 'latest' ? [newestReview] : [];
    await user.click(screen.getByRole('button', { name: '刷新仓库' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '发起提审' })).toHaveProperty('disabled', false));
    if (outcome === 'retained') {
      expect(screen.getByRole('button', { name: '更新 !37' })).toBeTruthy();
      expect(toast.warning).not.toHaveBeenCalled();
    } else if (outcome === 'latest') {
      expect(screen.getByRole('button', { name: '更新 !42' })).toBeTruthy();
      expectToast('warning', '原评审已关闭，已切换至最新评审。');
    } else {
      expect(screen.queryByRole('button', { name: /^(更新|新建)/u })).toBeNull();
      expectToast('warning', '原评审已关闭，已切换为新建评审。');
    }
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const item = bridge.submitBatch.mock.calls[0][0].items[0];
    if (outcome === 'create') {
      expect(item.submissionMode).toBe('create');
      expect(item).not.toHaveProperty('updateRunId');
    } else {
      expect(item).toMatchObject(outcome === 'latest'
        ? { submissionMode: 'update', updateRunId: newestReview.runId, expectedRevision: 8 }
        : { submissionMode: 'update', updateRunId: olderReview.runId, expectedRevision: 4 });
    }
  });

  it.each([
    { reviewId: '31', label: '更新 Swarm #31', create: false },
    { reviewId: undefined, label: '更新 CL #42', create: true },
  ])('supports $label and keeps the P4 revert setting', async ({ reviewId, label, create }) => {
    const target: MekaReviewOpenTarget = { runId: 'p4-open', revision: 2, pipelineStage: 'remote_reviewing',
      targetType: local.targetType, repoKey: local.repoKey, updatedAt: 100, authorizedPaths: ['auth/login.ts'], changelist: 42, reviewId };
    listLocalCandidate({ ...local, changedFiles: [
      { ...local.changedFiles[0], changelist: '42' }, local.changedFiles[1],
    ], openReviews: [target] });
    const { user } = renderDialog();
    await selectJira(user);
    const button = await screen.findByRole('button', { name: label });
    await selectReviewer(user);
    await selectLocalFile(user);
    const row = within(repoRow(local.displayName));
    expect(row.queryByText('将从 CL #42 移入新 CL')).toBeNull();
    if (create) {
      await user.click(button);
      await user.click(screen.getByRole('menuitemradio', { name: '新建独立评审' }));
      expect(row.getByText('将从 CL #42 移入新 CL')).toBeTruthy();
    }
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const request = bridge.submitBatch.mock.calls[0][0];
    expect(request.revertP4AfterShelve).toBe(true);
    expect(request.items[0]).toMatchObject(create
      ? { submissionMode: 'create', allowReopenFromChangelists: [42] }
      : { submissionMode: 'update', updateRunId: target.runId, expectedRevision: target.revision });
  });

  it('defaults to reverting local P4 files and persists opt-out across reopening', async () => {
    const { user } = renderDialog();
    const option = () => screen.getByRole<HTMLInputElement>('checkbox', { name: P4_REVERT_OPTION });
    await screen.findByRole('checkbox', { name: P4_REVERT_OPTION });
    expect(option().checked).toBe(true);
    await user.click(option());
    expect(localStorage.getItem(P4_REVERT_PREFERENCE_KEY)).toBe('false');
    await user.click(screen.getByRole('button', { name: '取消' }));
    await user.click(screen.getByRole('button', { name: '打开提审' }));
    await screen.findByRole('checkbox', { name: P4_REVERT_OPTION });
    expect(option().checked).toBe(false);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revertP4AfterShelve: false }));
  });

  it.each([true, false])('omits the revert setting in Git-only submissions (P4 candidate: %s)', async (hasP4Candidate) => {
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates,
      candidates: scope === 'local' ? hasP4Candidate ? [local] : [] : [root],
    }));
    const { user } = renderDialog();
    await screen.findByText(root.displayName);
    await selectJira(user);
    await selectReviewer(user);
    expect(Boolean(screen.queryByRole('checkbox', { name: P4_REVERT_OPTION }))).toBe(hasP4Candidate);
    await user.click(within(repoRow(root.displayName)).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: 'auth/token.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledTimes(1);
    expect(bridge.submitBatch.mock.calls[0][0]).not.toHaveProperty('revertP4AfterShelve');
  });

  it.each([
    { status: 'reverted', detail: '已还原本地文件（仅保留搁置文件）', warning: false },
    { status: 'partial', detail: '已还原 1 个文件，跳过 2 个', warning: true },
    { status: 'failed', detail: '还原失败，剩余本地文件已保留', warning: true },
    { status: 'skipped', detail: '未还原本地文件', warning: false },
  ] as const)('shows the P4 revert receipt for $status', async ({ status, detail, warning }) => {
    bridge.submitBatch.mockResolvedValueOnce({ ...submitted, runs: [{
      runId: 'p4-1', repoKey: local.repoKey, targetKey: local.targetKey, attached: false,
      pipelineStage: 'waiting_human_approval', reviewId: '42', changelistId: '123',
      localRevert: { status, revertedCount: status === 'reverted' || status === 'partial' ? 1 : 0,
        ...(status === 'partial' && { skippedFiles: ['one.ts', 'two.ts'] }) },
    }] });
    const { user, onClose } = renderDialog();
    await screen.findByText(local.displayName);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ revertP4AfterShelve: true }));
    const card = within((await screen.findByRole('heading', { name: local.displayName })).closest('li')!);
    expect(card.getByText(detail)).toBeTruthy();
    expect(card.getByText('Swarm #42')).toBeTruthy();
    if (warning) expectToast('warning', 'P4 文件未全部还原，请查看各仓库提交结果。');
    else expect(toast.warning).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  const submittedGitRepo: MekaReviewCandidateRepo = { ...root, changedFiles: [{
    ...root.changedFiles[0], submittedReview: { branch: 'review/token', commitSha: 'abc', mergeRequestIid: '42' },
  }] };

  const submittedP4Repo: MekaReviewCandidateRepo = { ...local, changedFiles: [{
    ...local.changedFiles[0], changelist: '456', submittedReview: { kind: 'p4', changelistId: '456', reviewId: '123', shelfRevision: 'rev1' },
  }] };

  it.each([
    { candidate: submittedGitRepo, groupName: '已提审 · MR !42' },
    { candidate: submittedP4Repo, groupName: '已提审 · Swarm #123' },
  ])('collapses review-only $candidate.repoKind repositories until manual selection and then analyzes the selected files', async ({ candidate, groupName }) => {
    const side = candidate.repoKind === 'p4' ? 'local' : 'remote';
    const filePath = candidate.changedFiles[0].path;
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates,
      candidates: [...(scope === side ? [candidate] : []), ...(scope === 'remote' ? [submodule] : [])],
    }));
    const { user } = renderDialog();
    const analyzeButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' });
    const group = await screen.findByRole('button', { name: '已提审的仓库（1）' });
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: '无修改的仓库（1）' })).toBeTruthy();
    expect(screen.queryByText(candidate.displayName)).toBeNull();
    await selectJira(user);
    expect(analyzeButton().disabled).toBe(true);
    await user.click(group);
    const app = within(repoRow(candidate.displayName));
    expect(app.queryByText(/已编号 CL ·/)).toBeNull();
    expect(app.getByText('已选 0 · 待提审 0').className).not.toContain('warning-fg');
    const select = app.getByRole('button', { name: '选择文件' });
    expect(select.className).not.toContain('warning-fg');
    await user.click(select);
    await user.click(screen.getByRole('checkbox', { name: groupName }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    expect(screen.queryByRole('button', { name: '已提审的仓库（1）' })).toBeNull();
    const activeApp = within(repoRow(candidate.displayName));
    expect(activeApp.getByText('已选 1 · 待提审 0')).toBeTruthy();
    const summary = activeApp.getByRole<HTMLInputElement>('textbox', { name: '提交概览' });
    expect(analyzeButton().disabled).toBe(false);
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{
      repoKey: candidate.repoKey, targetKey: candidate.targetKey, selectedPaths: [filePath],
      reason: 'Manually selected', suggestedSummary: '更新令牌逻辑', suggestedDetail: '检查令牌失效时的处理。',
    }] });
    await user.click(analyzeButton());
    expect(bridge.analyzeScope).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      lockedRepos: [{ targetKey: candidate.targetKey, selectedPaths: [filePath], preserveText: false }],
    }));
    await user.click(await activeApp.findByRole('button', { name: '详细说明 · 已填' }));
    expect(summary.value).toBe('更新令牌逻辑');
    expect(activeApp.getByRole<HTMLTextAreaElement>('textbox', { name: '详细说明' }).value).toBe('检查令牌失效时的处理。');
    expect(analyzeButton().disabled).toBe(false);
    await user.type(summary, '，补充边界处理');
    expect(analyzeButton().disabled).toBe(true);
  });

  it.each([true, false])('shows a Toast for skipped submitted files (pending file selected: %s)', async (pickPending) => {
    const mixed = { ...submittedGitRepo, changedFiles: [
      ...submittedGitRepo.changedFiles, { path: 'auth/pending.ts', action: 'edit' as const },
    ] };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates,
      candidates: scope === 'local' ? [] : [mixed],
    }));
    bridge.analyzeScope.mockResolvedValue({ ok: true, skippedSubmittedCount: 1, repos: pickPending ? [{
      repoKey: mixed.repoKey, targetKey: mixed.targetKey, selectedPaths: ['auth/token.ts', 'auth/pending.ts'], reason: 'Matched',
    }] : [] });
    const { user } = renderDialog();
    expect((await screen.findByText('已选 0 · 待提审 1')).className).toContain('warning-fg');
    expect(within(repoRow('App')).getByText('已提审 · 1')).toBeTruthy();
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    const outcome = pickPending ? '已勾选 1 个文件（1 个仓库）。' : '未自动勾选文件。';
    expectToast('warning', 'AI 分析完成：' + outcome + ' 已自动跳过 1 个已提审文件。');
    expect(within(repoRow('App')).getByText('已选 ' + (pickPending ? 1 : 0) + ' · 待提审 1')).toBeTruthy();
    expect(bridge.analyzeScope).toHaveBeenCalledWith(expect.objectContaining({ candidates: [mixed] }));
  });

  it('does not auto-select submitted P4 files and excludes their CL from the pending count', async () => {
    const mixed: MekaReviewCandidateRepo = { ...submittedP4Repo, changedFiles: [
      ...submittedP4Repo.changedFiles, { path: 'pending.ts', action: 'edit' }, { path: 'numbered.ts', action: 'edit', changelist: '789' },
    ] };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'local' ? [mixed] : [] }));
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{
      repoKey: mixed.repoKey, targetKey: mixed.targetKey, selectedPaths: ['auth/login.ts', 'pending.ts'], reason: 'Matched',
    }] });
    const { user } = renderDialog();
    await screen.findByText(mixed.displayName);
    const row = within(repoRow(mixed.displayName));
    expect(row.getByText('已编号 CL · 1')).toBeTruthy();
    expect(row.getByText('已提审 · 1')).toBeTruthy();
    expect(row.getByText('已选 0 · 待提审 2').className).toContain('warning-fg');
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(row.getByText('已选 1 · 待提审 2')).toBeTruthy();
    expectToast('warning', 'AI 分析完成：已勾选 1 个文件（1 个仓库）。 已自动跳过 1 个已提审文件。');
    await user.click(row.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '已提审 · Swarm #123' }).checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'pending.ts' }).checked).toBe(true);
  });

  it('requires a new manual P4 selection when the shelf revision changes during refresh', async () => {
    const file = submittedP4Repo.changedFiles[0];
    const revised: MekaReviewCandidateRepo = { ...submittedP4Repo, changedFiles: [{
      ...file, submittedReview: { kind: 'p4', changelistId: '456', reviewId: '123', shelfRevision: 'rev2' },
    }] };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'local' ? [submittedP4Repo] : [] }));
    bridge.scanRepo.mockResolvedValueOnce({ candidate: revised }).mockResolvedValueOnce({ candidate: submittedP4Repo });
    const { user } = renderDialog();
    const fold = () => screen.getByRole('button', { name: '已提审的仓库（1）' });
    await user.click(await screen.findByRole('button', { name: '已提审的仓库（1）' }));
    await user.click(within(repoRow(local.displayName)).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: '已提审 · Swarm #123' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    for (const scan of [1, 2]) {
      await user.click(within(repoRow(local.displayName)).getByRole('button', { name: '刷新该仓库修改文件' }));
      expect(bridge.scanRepo).toHaveBeenCalledTimes(scan);
      expect(fold().getAttribute('aria-expanded')).toBe('true');
      expect(within(repoRow(local.displayName)).getByText('已选 0 · 待提审 0')).toBeTruthy();
    }
  });

  it('includes the skipped count in the error Toast when analysis fails', async () => {
    bridge.analyzeScope.mockResolvedValue({ ok: false, errorCode: 'TIMEOUT', skippedSubmittedCount: 1, repos: [] });
    const { user } = renderDialog();
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expectToast('error', 'AI 分析超时，可重试或手动勾选 已自动跳过 1 个已提审文件。');
  });

  it('orders repository type, name and count, with blank summaries and unchanged repositories collapsed', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    expect(bridge.listCandidates).toHaveBeenCalledTimes(2);
    expect(bridge.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', scope: 'local', requestId: expect.any(String) }));
    expect(bridge.listCandidates).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', scope: 'remote', refreshRemoteVcs: false }));
    const depot = within(repoRow('GameDepot'));
    const kind = depot.getByText('P4');
    const name = depot.getByText('GameDepot');
    const count = depot.getByText('已选 0 / 共 2 个文件');
    expect(kind.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(name.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(count.classList.contains('tabular-nums')).toBe(true);
    expect(depot.queryByRole('textbox', { name: '提交概览' })).toBeNull();
    await selectLocalFile(user);
    const summary = depot.getByRole<HTMLInputElement>('textbox', { name: '提交概览' });
    const detailsToggle = depot.getByRole('button', { name: '详细说明' });
    const upper = repoRow('GameDepot').firstElementChild;
    const lower = repoRow('GameDepot').lastElementChild;
    expect(upper?.contains(depot.getByText('已选 1 / 共 2 个文件'))).toBe(true);
    expect(upper?.contains(depot.getByRole('button', { name: '选择文件' }))).toBe(true);
    expect(lower?.contains(summary)).toBe(true);
    expect(lower?.contains(detailsToggle)).toBe(true);
    expect(lower?.classList.contains('border-t')).toBe(true);
    expect(summary.classList.contains('border-0')).toBe(true);
    expect(summary.value).toBe('');
    expect(summary.maxLength).toBe(120);
    expect(summary.placeholder).toBe('等待 AI 自动生成，或输入一句话总结');
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(depot.queryByRole('textbox', { name: '详细说明' })).toBeNull();
    await user.click(detailsToggle);
    const detail = depot.getByRole('textbox', { name: '详细说明' });
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(lower?.contains(detail)).toBe(true);
    expect(detail.classList.contains('border-0')).toBe(true);
    await user.click(detailsToggle);
    expect(detailsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(depot.queryByRole('textbox', { name: '详细说明' })).toBeNull();
    expect(within(repoRow('App')).getByText('Git')).toBeTruthy();
    expect(within(repoRow('App')).getByText('进行中')).toBeTruthy();
    expect(screen.queryByText('App: Lib')).toBeNull();
    await user.click(screen.getByRole('button', { name: '无修改的仓库（1）' }));
    expect(repoRow('App: Lib').children).toHaveLength(1);
    expect(within(repoRow('App: Lib')).getByText('Git')).toBeTruthy();
    expect(within(repoRow('App: Lib')).getByText('0 个修改')).toBeTruthy();
    expect(within(repoRow('App: Lib')).queryByRole('textbox', { name: '提交概览' })).toBeNull();
    expect(within(repoRow('App: Lib')).queryByRole('button', { name: '详细说明' })).toBeNull();
    expect(within(repoRow('App: Lib')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' }).disabled).toBe(true);
    expect(bridge.searchJira).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '提交摘要' })).toBeNull();
    const reviewerLabel = screen.getByText('评审人');
    const jiraLabel = screen.getByText('Jira 单');
    expect(reviewerLabel.textContent).toBe('评审人');
    expect(jiraLabel.textContent).toBe('Jira 单');
    expect(reviewerLabel.className).toBe(jiraLabel.className);
    expect(screen.queryByText('可选')).toBeNull();
  });

  it('guides missing fields, recommends AI for an empty selection, then promotes submit', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    const cancel = screen.getByRole('button', { name: '取消' });
    const analyze = screen.getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' });
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' });
    const footer = submit.closest('footer')!;
    const jiraField = screen.getByRole('region', { name: 'Jira 单' });
    const reviewerField = screen.getByRole('region', { name: '评审人' });
    const reposField = screen.getByRole('region', { name: '仓库' });
    const autoMerge = screen.getByRole('checkbox', { name: '自动合并' });
    expect(jiraField.compareDocumentPosition(reviewerField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reviewerField.compareDocumentPosition(reposField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reposField.compareDocumentPosition(autoMerge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const missingStyle = 'ring-[color:color-mix(in_srgb,var(--text-danger)_25%,transparent)]';
    const primaryStyle = '[--button-face-bg:var(--accent-cta-bg-pure)]';
    const secondaryStyle = '[--button-face-bg:var(--surface-elevated)]';
    expect(within(footer).getAllByRole('button')).toEqual([cancel, analyze, submit]);
    expect(within(reposField).getByRole('button', { name: '刷新仓库' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '添加仓库' })).toBeNull();
    expect(jiraField.classList.contains(missingStyle)).toBe(true);
    expect(reviewerField.classList.contains(missingStyle)).toBe(true);
    expect(within(jiraField).getByText('请选择关联的 Jira 单')).toBeTruthy();
    expect(within(reviewerField).getByText('请至少选择 1 位程序评审人')).toBeTruthy();

    await selectReviewer(user);
    expect(reviewerField.classList.contains(missingStyle)).toBe(false);
    expect(jiraField.classList.contains(missingStyle)).toBe(true);
    expect(submit.disabled).toBe(true);
    await selectJira(user);
    expect(jiraField.classList.contains(missingStyle)).toBe(false);
    const analysisHint = within(jiraField).getByRole('textbox', { name: 'AI 分析提示' });
    expect(analysisHint.compareDocumentPosition(reviewerField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(submit.disabled).toBe(true);
    expect(submit.classList.contains(primaryStyle)).toBe(false);
    const readyAnalyze = within(footer).getByRole<HTMLButtonElement>('button', { name: 'AI 自动分析关联文件' });
    expect(readyAnalyze.disabled).toBe(false);
    expect(readyAnalyze.classList.contains(primaryStyle)).toBe(true);
    expect(within(footer).getByText('请选择待提审文件，或点击「AI 自动分析」')).toBeTruthy();
    await user.click(submit);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    await selectLocalFile(user);
    expect(submit.disabled).toBe(false);
    expect(submit.classList.contains(primaryStyle)).toBe(true);
    expect(within(footer).getByRole('button', { name: 'AI 自动分析关联文件' }).classList.contains(secondaryStyle)).toBe(true);
    expect(within(footer).getByText('将提交 1 个仓库 · 共 1 个文件')).toBeTruthy();
  });

  it('marks only the controls for the current gap and keeps unselected repositories collapsed', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    const depotCard = repoRow('GameDepot');
    const appCard = repoRow('App');
    const depot = within(depotCard);
    const app = within(appCard);
    expect(depotCard.className).not.toContain('var(--warning-fg)');
    expect(appCard.className).not.toContain('var(--warning-fg)');
    expect(depot.getByText('已选 0 / 共 2 个文件').className).toContain('var(--warning-fg)');
    expect(depot.getByRole('button', { name: '选择文件' }).className).toContain('var(--warning-fg)');
    expect(depotCard.childElementCount).toBe(1);
    expect(appCard.childElementCount).toBe(1);
    expect(depot.queryByRole('textbox', { name: '提交概览' })).toBeNull();

    await selectLocalFile(user);
    const summaryLabel = depot.getByText('提交概览');
    const summary = depot.getByRole('textbox', { name: '提交概览' });
    const summaryArea = summaryLabel.parentElement;
    const cardChildCount = depotCard.childElementCount;
    expect(depotCard.className).not.toContain('var(--warning-fg)');
    expect(depot.getByRole('button', { name: '选择文件' }).className).not.toContain('var(--warning-fg)');
    expect(appCard.className).not.toContain('var(--warning-fg)');
    expect(app.getByText('已选 0 / 共 1 个文件').className).not.toContain('var(--warning-fg)');
    expect(app.getByRole('button', { name: '选择文件' }).className).not.toContain('var(--warning-fg)');
    expect(app.queryByRole('textbox', { name: '提交概览' })).toBeNull();
    expect(appCard.childElementCount).toBe(1);
    expect(summaryLabel.className).toContain('var(--warning-fg)');
    expect(summaryArea?.className).toContain('var(--warning-fg)');
    expect(summaryArea?.parentElement?.parentElement?.className).not.toContain('var(--warning-fg)');
    await user.type(summary, '  ');
    expect(summaryLabel.className).toContain('var(--warning-fg)');
    await user.type(summary, '修复登录流程');
    expect(summaryArea?.className).not.toContain('var(--warning-fg)');
    expect(depotCard.childElementCount).toBe(cardChildCount);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(false);
  });

  it('adds a remote project root and its submodule, clears their edits on removal, and forwards the added project on refresh, AI and submit', async () => {
    const projectId = 'personal-tools';
    const project: MekaReviewCandidateRepo = {
      ...root, repoKey: 'git:tools', targetKey: 'psb-proj:' + projectId, displayName: 'PersonalTools',
      sourceKind: 'account_remote_project', workspaceId: undefined, remoteProjectId: projectId,
    };
    const child: MekaReviewCandidateRepo = {
      ...project, repoKind: 'git_submodule', repoKey: 'git:tools-lib', displayName: 'ToolsLib', rootCheckout: false,
      changedFiles: [{ path: 'tools-lib.ts', action: 'edit' }],
    };
    const childName = project.displayName + ': ' + child.displayName;
    const addable = { remoteProjectId: projectId, displayName: project.displayName, sourceKind: 'account_remote_project' as const };
    bridge.listAddableRepos.mockImplementation(async ({ extraRemoteProjectIds }) => ({
      supported: true, items: [{ ...addable, alreadyIncluded: extraRemoteProjectIds?.includes(projectId) ?? false }],
    }));
    bridge.listCandidates.mockImplementation(async ({ scope, filterRemoteProjectId, extraRemoteProjectIds }) => ({
      ...candidates, candidates: scope === 'local' ? [local] : filterRemoteProjectId ? [project, child]
        : extraRemoteProjectIds?.includes(projectId) ? [root, submodule, project, child] : [root, submodule],
    }));
    bridge.scanRepo.mockImplementation(async ({ repoKey }) => ({
      candidate: [local, root, submodule, project, child].find((repo) => repo.repoKey === repoKey)!,
    }));
    bridge.analyzeScope.mockResolvedValue({ ok: true, repos: [project, child].map((repo) => ({
      repoKey: repo.repoKey, targetKey: repo.targetKey, selectedPaths: repo.changedFiles.map(({ path }) => path),
      reason: '', suggestedSummary: '仓库概览', suggestedDetail: '说明内容',
    })) });

    const { user, onSubmitted } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await user.type(screen.getByRole('textbox', { name: 'AI 分析提示' }), '检查仓库范围');
    await user.click(screen.getByRole('checkbox', { name: '自动合并' }));
    const repos = within(screen.getByRole('region', { name: '仓库' }));
    const openAdd = repos.getByRole('button', { name: '添加仓库' });
    const refresh = repos.getByRole('button', { name: '刷新仓库' });
    expect(openAdd.parentElement).toBe(refresh.parentElement);
    const pickProject = async () => {
      await user.click(openAdd);
      const picker = within(screen.getByRole('dialog', { name: '添加仓库' }));
      await user.click(await picker.findByRole('button', { name: project.displayName }));
      await screen.findByText(childName);
    };
    await pickProject();
    expect(bridge.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: 'remote', refreshRemoteVcs: true, extraRemoteProjectIds: [projectId], filterRemoteProjectId: projectId,
    }));
    expect(within(repoRow('GameDepot')).queryByRole('button', { name: '移除仓库' })).toBeNull();
    expect(within(repoRow('App')).queryByRole('button', { name: '移除仓库' })).toBeNull();
    expect(within(repoRow(childName)).queryByRole('button', { name: '移除仓库' })).toBeNull();
    await user.click(refresh);
    expect(bridge.listCandidates).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'remote', extraRemoteProjectIds: [projectId] }));
    const analyzeProject = async () => {
      await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
      await waitFor(() => expect(within(repoRow(childName)).getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', '仓库概览'));
    };
    await analyzeProject();
    expect(bridge.analyzeScope).toHaveBeenLastCalledWith(expect.objectContaining({ extraRemoteProjectIds: [projectId] }));
    await user.click(within(repoRow(project.displayName)).getByRole('button', { name: '移除仓库' }));
    expect(screen.queryByText(project.displayName)).toBeNull();
    expect(screen.queryByText(childName)).toBeNull();
    await pickProject();
    for (const name of [project.displayName, childName]) {
      const row = within(repoRow(name));
      expect(row.getByText('已选 0 / 共 1 个文件')).toBeTruthy();
      expect(row.queryByRole('textbox', { name: '提交概览' })).toBeNull();
      expect(row.queryByRole('button', { name: '详细说明' })).toBeNull();
    }
    await analyzeProject();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(onSubmitted).toHaveBeenCalledOnce();
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ extraRemoteProjectIds: [projectId], items: [
      expect.objectContaining({ repoKey: project.repoKey, remoteProjectId: projectId, description: '说明内容' }),
      expect.objectContaining({ repoKey: child.repoKey, remoteProjectId: projectId, description: '说明内容' }),
    ] }));
    const stored = JSON.parse(localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY)!);
    expect(stored).toEqual([[
      JSON.stringify([collab.email, 'session-1', 'local']),
      { jira, analysisHint: '检查仓库范围', reviewers: [reviewerOptions.items[0]] },
    ]]);
    draftTesting.reset();
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await user.click(screen.getByRole('button', { name: '打开提审' }));
    await screen.findByText('App');
    expect(screen.getByText(jira.summary)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '检查仓库范围');
    expect(screen.getByRole('button', { name: /林岚/ })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: '自动合并' })).toHaveProperty('checked', false);
    expect(screen.queryByText(project.displayName)).toBeNull();
    expect(screen.queryByText(childName)).toBeNull();
    const app = within(repoRow('App'));
    expect(app.getByText('已选 0 / 共 1 个文件')).toBeTruthy();
    expect(app.queryByRole('textbox', { name: '提交概览' })).toBeNull();
    expect(app.queryByRole('button', { name: '详细说明' })).toBeNull();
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
    expect(screen.getByText('请至少选择 1 位程序评审人')).toBeTruthy();
    await user.click(submitButton);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    await selectReviewer(user);
    expect(submitButton.disabled).toBe(false);
    await user.click(submitButton);
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(submitted));
    expect(onClose).not.toHaveBeenCalled();
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      originSessionId: 'session-1', jiraKey: jira.key, jiraTitle: jira.summary, autoMerge: false, reviewers: ['lin@example.com'],
      items: [
        expect.objectContaining({ targetKey: local.targetKey, selectedPaths: ['auth/login.ts'] }),
      ],
    }));
    expect(bridge.submitBatch.mock.calls[0][0]).not.toHaveProperty('submitSummary');
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).not.toHaveProperty('submitSummary');
    expect(screen.getByRole('heading', { name: '提审已提交' })).toBeTruthy();
    expect(screen.queryByText('人工审批后合并')).toBeNull();
    await user.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows P4 and Git receipts, fills missing fields and opens only safe links', async () => {
    const batchUrl = 'https://platform.example.com/reviews/batch-1';
    const runUrl = 'http://platform.example.com/reviews/git-1';
    const attachedRunUrl = 'https://platform.example.com/reviews/p4-attached';
    const mrUrl = 'https://git.example.com/app/-/merge_requests/52';
    const swarmUrl = 'https://swarm.example.com/reviews/123';
    const openExternal = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge, openExternal });
    const response: MekaReviewSubmitBatchResponse = {
      ...submitted,
      submitTitle: jira.key + ' ： ' + jira.summary,
      psbBatchUrl: batchUrl,
      runs: [
        { runId: 'p4-1', repoKey: local.repoKey, targetKey: local.targetKey, attached: false, pipelineStage: 'collecting',
          psbRunUrl: 'https://name:password@platform.example.com/reviews/p4-1' },
        { runId: 'git-1', repoKey: root.repoKey, targetKey: root.targetKey, attached: true, pipelineStage: 'remote_reviewing',
          displayName: 'App', targetType: 'mcpr_remote_git', fileCount: 3, submitTitle: '检查登录', submitSummary: '移除旧逻辑',
          remoteRepoAddress: 'git.example.com/app', branch: 'feature/login', targetBranch: 'develop',
          mergeRequestIid: '52', mergeRequestUrl: mrUrl, commitSha: 'abc12345def67890', psbRunUrl: runUrl },
        { runId: 'git-2', repoKey: submodule.repoKey, targetKey: submodule.targetKey, attached: false, pipelineStage: 'completed',
          targetType: 'psb_remote_git', mergeRequestUrl: 'javascript:alert(1)' },
        { runId: 'p4-2', repoKey: 'p4:art', targetKey: 'p4:art', attached: false, pipelineStage: 'local_checking',
          displayName: 'ArtDepot', repoKind: 'p4', changelistId: '6612134', reviewId: '123', reviewUrl: swarmUrl },
        { runId: 'p4-attached', repoKey: 'p4:tools', targetKey: 'p4:tools', attached: true, pipelineStage: 'organizing_cl',
          displayName: 'ToolsDepot', targetType: 'local_p4', psbRunUrl: attachedRunUrl },
        { runId: 'p4-completed', repoKey: 'p4:maps', targetKey: 'p4:maps', attached: false, pipelineStage: 'completed',
          displayName: 'MapsDepot', targetType: 'local_p4' },
      ],
    };
    bridge.submitBatch.mockResolvedValueOnce(response);
    const { user, onClose, onSubmitted } = renderDialog();
    await screen.findByText(local.displayName);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.type(within(repoRow(local.displayName)).getByRole('textbox', { name: '提交概览' }), '修复登录');
    await user.click(screen.getByRole('checkbox', { name: '自动合并' }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));

    expect(await screen.findByRole('heading', { name: '提审已提交' })).toBeTruthy();
    expect(onSubmitted).toHaveBeenCalledExactlyOnceWith(response);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(response.submitTitle)).toBeTruthy();
    expect(screen.queryByText('SAGA2-101 · 登录态偶发失效')).toBeNull();
    expect(screen.getByText('batch-1').classList.contains('font-mono')).toBe(true);
    expect(screen.getByText('lin@example.com')).toBeTruthy();
    expect(screen.queryByText('低风险时自动合并')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('已提交 6 个仓库');
    const p4 = within(screen.getByRole('heading', { name: 'GameDepot' }).closest('li')!);
    for (const label of ['P4', '已入队', '1 个文件', '修复登录', 'p4:game']) expect(p4.getByText(label)).toBeTruthy();
    expect(p4.getByText(/Cindy 正在创建 CL 与 Swarm Review/)).toBeTruthy();
    expect(p4.queryByRole('button', { name: '查看提审进度' })).toBeNull();
    const attachedP4 = within(screen.getByRole('heading', { name: 'ToolsDepot' }).closest('li')!);
    expect(attachedP4.getByText('已关联到已有提审单，可在 PSB 或 Meka 工作区看板查看 CL 与评审进度。')).toBeTruthy();
    expect(attachedP4.queryByText(/Cindy 正在创建 CL/)).toBeNull();
    const completedP4 = within(screen.getByRole('heading', { name: 'MapsDepot' }).closest('li')!);
    expect(completedP4.getByText('已完成')).toBeTruthy();
    expect(completedP4.queryByText(/Cindy 正在创建 CL/)).toBeNull();
    const git = within(screen.getByRole('heading', { name: 'App' }).closest('li')!);
    for (const label of ['Git', '云端评审', '已关联原单', '3 个文件', '检查登录', '移除旧逻辑', 'git.example.com/app',
      'feature/login → develop', '!52', 'abc12345']) expect(git.getByText(label)).toBeTruthy();
    expect(screen.getByText('CL #6612134')).toBeTruthy();
    expect(screen.getByText('Swarm #123')).toBeTruthy();
    expect(screen.getAllByText(submodule.repoKey)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '查看批次进度' }));
    await user.click(git.getByRole('button', { name: '查看提审进度' }));
    await user.click(screen.getByRole('button', { name: '查看 MR' }));
    await user.click(screen.getByRole('button', { name: '查看 Swarm 评审' }));
    await user.click(attachedP4.getByRole('button', { name: '查看提审进度' }));
    expect(openExternal.mock.calls).toEqual([[batchUrl], [runUrl], [mrUrl], [swarmUrl], [attachedRunUrl]]);
    expect(screen.queryByRole('link')).toBeNull();
    openExternal.mockResolvedValueOnce({ success: false });
    await user.click(screen.getByRole('button', { name: '查看 MR' }));
    expect(toast.error).toHaveBeenLastCalledWith('无法打开外部链接');
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('replays only the failed P4 registration with its original options and keeps the other receipt results', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    bridge.availability.mockResolvedValue({ available: true, collabAccessMode: 'exclusive', submitRequiresApproval: true });
    const target = { changelistId: '42', reviewId: '99', shelfRevision: 'a'.repeat(64) };
    const p4 = { runId: '', repoKey: local.repoKey, targetKey: local.targetKey, targetType: 'local_p4' as const, attached: false,
      pipelineStage: 'published', psbStatus: 'failed' as const, publishStatus: 'created' as const, retryP4Registration: target };
    const git = { runId: 'git-1', repoKey: root.repoKey, targetKey: root.targetKey, targetType: root.targetType, attached: false,
      pipelineStage: 'submitted', psbStatus: 'queued' as const };
    const pending = Promise.withResolvers<MekaReviewSubmitBatchResponse>();
    bridge.submitBatch.mockResolvedValueOnce({ ...submitted, runs: [p4, git] }).mockReturnValueOnce(pending.promise);
    const { user, onClose } = renderDialog(deviceId);
    await screen.findByText(local.displayName);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await selectGitFile(user);
    await user.type(within(repoRow(local.displayName)).getByRole('textbox', { name: '提交概览' }), 'Fix login');
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    const retry = await screen.findByRole('button', { name: '重试登记到 PSB' });
    const original = bridge.submitBatch.mock.calls[0][0];
    expect(original.ownerApprovalRequested).toBe(true);
    await user.click(retry);
    const retried = bridge.submitBatch.mock.calls[1][0];
    expect(retried).toEqual({ ...original, requestId: expect.any(String),
      items: [{ ...original.items[0], retryP4Registration: target }] });
    expect(retried.requestId).not.toBe(original.requestId);
    expect(screen.getByRole('button', { name: '正在登记到 PSB…' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '返回修改' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '关闭' })).toHaveProperty('disabled', true);
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    const scans = bridge.listCandidates.mock.calls.length;
    await act(() => pending.resolve({ ...submitted, runs: [{ ...p4, runId: 'p4-1', psbStatus: 'queued', retryP4Registration: undefined }] }));
    expect(await screen.findByRole('heading', { name: '提审已提交' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: root.displayName })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重试登记到 PSB' })).toBeNull();
    expect(bridge.listCandidates.mock.calls.length).toBeGreaterThan(scans);
    expect(bridge.submitBatch).toHaveBeenCalledTimes(2);
  });

  it('retries the original mixed batch using only the remote Git reference and keeps the receipt locked until acknowledgment', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    bridge.availability.mockResolvedValue({ available: true, collabAccessMode: 'exclusive', submitRequiresApproval: true });
    const remote: MekaReviewCandidateRepo = { ...root, targetType: 'mcpr_remote_git', remoteProjectId: 'project' };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'local' ? [local] : [remote] }));
    const retryP4Registration = { changelistId: '42', reviewId: '99', shelfRevision: 'a'.repeat(64) };
    const retryGitRegistration = { batchId: submitted.batchId, externalReview: {
      mergeRequestIid: 52, mergeRequestUrl: 'https://git.example.com/group/app/-/merge_requests/52',
      sourceBranch: 'review/login', targetBranch: 'main', commitSha: 'b'.repeat(40),
    } };
    const publication = { runId: '', attached: false, pipelineStage: 'published', publishStatus: 'created' as const, psbStatus: 'failed' as const };
    const p4 = { ...publication, targetType: local.targetType, repoKey: local.repoKey, targetKey: local.targetKey, retryP4Registration };
    const git = { ...publication, targetType: remote.targetType, repoKey: remote.repoKey, targetKey: remote.targetKey, retryGitRegistration };
    const pending = Promise.withResolvers<MekaReviewSubmitBatchResponse>();
    bridge.submitBatch.mockResolvedValueOnce({ ...submitted, psbStatus: 'failed', runs: [p4, git] }).mockReturnValueOnce(pending.promise);
    const { user, onClose, onSubmitted } = renderDialog(deviceId);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await selectGitFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    const retry = await screen.findByRole('button', { name: '重试登记到 PSB' });
    await user.click(retry);
    const [original, retried] = bridge.submitBatch.mock.calls.map(([request]) => request);
    expect(original.ownerApprovalRequested).toBe(true);
    expect(retried).toEqual({ ...original, requestId: expect.any(String),
      items: [{ ...original.items.find(item => item.targetType === 'mcpr_remote_git'), retryGitRegistration }] });
    expect(retried.requestId).not.toBe(original.requestId);
    expect(screen.getByRole('button', { name: '正在登记到 PSB…' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '返回修改' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '关闭' })).toHaveProperty('disabled', true);
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    const result: MekaReviewSubmitBatchResponse = { ...submitted, psbStatus: 'queued',
      psbBatchUrl: 'https://psb.example.com/batches/batch-1', runs: [
        { ...p4, runId: 'p4-run', psbStatus: 'queued', psbRunUrl: 'https://psb.example.com/runs/p4-run' },
        { ...git, runId: 'git-run', psbStatus: 'queued', psbRunUrl: 'https://psb.example.com/runs/git-run', retryGitRegistration: undefined },
      ] };
    const scans = bridge.listCandidates.mock.calls.length;
    await act(() => pending.resolve(result));
    expect(await screen.findByRole('heading', { name: '提审已提交' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看批次进度' })).toBeTruthy();
    for (const name of [local.displayName, remote.displayName]) {
      const repository = within(screen.getByRole('heading', { name }).closest('li')!);
      expect(repository.getByRole('button', { name: '查看提审进度' })).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: '重试登记到 PSB' })).toBeNull();
    expect(bridge.listCandidates.mock.calls.length).toBeGreaterThan(scans);
    expect(bridge.submitBatch).toHaveBeenCalledTimes(2);
    expect(onSubmitted).toHaveBeenLastCalledWith(result);
  });

  it('returns from a failed receipt with the Jira, summary, and selection still editable', async () => {
    bridge.submitBatch.mockResolvedValueOnce({ ...submitted, psbStatus: 'failed', runs: [{
      runId: '', repoKey: local.repoKey, targetKey: local.targetKey, targetType: 'local_p4', attached: false,
      pipelineStage: 'publish_failed', publishStatus: 'failed', publishError: '仓库发布失败',
    }] });
    const { user, onClose } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.type(within(repoRow(local.displayName)).getByRole('textbox', { name: '提交概览' }), 'Keep this draft');
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const back = await screen.findByRole('button', { name: '返回修改' });
    expect(screen.queryByRole('button', { name: '重试登记到 PSB' })).toBeNull();
    await user.click(back);
    expect(screen.getByText(jira.key)).toBeTruthy();
    expect(within(repoRow(local.displayName)).getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', 'Keep this draft');
    expect(screen.getByRole('button', { name: '发起提审' })).toHaveProperty('disabled', false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('labels a shelf awaiting registration and requires its full file selection', async () => {
    const review = { kind: 'p4' as const, changelistId: '42', reviewId: '99', shelfRevision: 'a'.repeat(64),
      reviewUrl: 'https://swarm.example.com/reviews/99', jiraKey: jira.key, psbRegistered: false };
    const pending = { ...local, changedFiles: local.changedFiles.map(file => ({ ...file,
      changelist: '42', shelved: true, submittedReview: review })) };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'local' ? [pending] : [] }));
    const { user } = renderDialog();
    await selectJira(user);
    await selectReviewer(user);
    const repo = within(repoRow(local.displayName));
    expect(repo.getByText('待补登 PSB · 2')).toBeTruthy();
    expect(repo.queryByText(/已提审 ·/)).toBeNull();
    await user.click(repo.getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('button', { name: '待补登 PSB · CL #42' }));
    await user.click(screen.getByRole('checkbox', { name: 'auth/login.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 2）' }));
    expect(repo.getByRole('alert').textContent).toContain('全部文件');
    expect(screen.getByRole('button', { name: '发起提审' })).toHaveProperty('disabled', true);
    await user.click(repo.getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: '待补登 PSB · CL #42' }));
    await user.click(screen.getByRole('button', { name: '确认选择（2 / 2）' }));
    expect(screen.getByRole('button', { name: '发起提审' })).toHaveProperty('disabled', false);
  });

  it.each([
    { mode: 'complete', title: '提审已提交' },
    { mode: 'batch failure', title: '已创建评审单，但 PSB 登记失败' },
    { mode: 'run failure', title: '已创建评审单，但 PSB 登记失败' },
    { mode: 'publish failure', title: '部分仓库发布失败' },
  ])('keeps the mixed submission receipt open after $mode', async ({ mode, title }) => {
    const batchUrl = 'https://platform.example.com/batch-1';
    const p4RunUrl = 'https://platform.example.com/p4-1';
    const gitRunUrl = 'https://platform.example.com/git-1';
    const swarmUrl = 'https://swarm.example.com/reviews/123';
    const mrUrl = 'https://git.example.com/app/-/merge_requests/52';
    const openExternal = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge, openExternal });
    const psbError = 'PSB 提审登记超时，请先核对看板是否已建单。';
    const publishError = '远程项目合并请求创建失败。';
    const batchFailed = mode === 'batch failure';
    const gitPsbFailed = batchFailed || mode === 'run failure';
    const gitPublishFailed = mode === 'publish failure';
    const response: MekaReviewSubmitBatchResponse = {
      ...submitted, batchId: batchFailed ? '' : submitted.batchId, psbBatchUrl: batchUrl,
      psbStatus: batchFailed ? 'failed' : 'queued', ...(batchFailed && { psbError }),
      runs: [
        { runId: batchFailed ? '' : 'p4-1', repoKey: local.repoKey, targetKey: local.targetKey,
          targetType: 'local_p4', attached: false, pipelineStage: batchFailed ? 'published' : 'waiting_human_approval',
          publishStatus: 'created', changelistId: '6612134', reviewId: '123', reviewUrl: swarmUrl, psbRunUrl: p4RunUrl,
          ...(batchFailed ? { psbStatus: 'failed', psbError: ' ' + psbError } : { psbStatus: 'queued' }) },
        { runId: gitPsbFailed || gitPublishFailed ? '' : 'git-1', repoKey: root.repoKey, targetKey: root.targetKey,
          targetType: 'mcpr_remote_git', attached: false,
          pipelineStage: gitPublishFailed ? 'publish_failed' : gitPsbFailed ? 'published' : 'waiting_human_approval',
          ...(gitPublishFailed ? { publishStatus: 'failed', publishError } : {
            publishStatus: 'created', branch: 'feature/login', targetBranch: 'develop', mergeRequestIid: '52',
            mergeRequestUrl: mrUrl, trackingUrl: gitRunUrl,
            ...(gitPsbFailed ? { psbStatus: 'failed', psbError } : { psbStatus: 'queued' }),
          }) },
      ],
    };
    bridge.submitBatch.mockResolvedValueOnce(response);
    const user = userEvent.setup();
    render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1' }));
    await screen.findByText(local.displayName);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(within(repoRow(root.displayName)).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: 'auth/token.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));

    const heading = await screen.findByRole('heading', { name: title });
    const summary = within(heading.closest('section')!);
    const p4 = within(screen.getByRole('heading', { name: local.displayName }).closest('li')!);
    const git = within(screen.getByRole('heading', { name: root.displayName }).closest('li')!);
    const diagnostics = screen.getByRole<HTMLButtonElement>('button', { name: '诊断' });
    expect(diagnostics.disabled).toBe(false);
    expect(p4.getByText('CL #6612134')).toBeTruthy();
    expect(p4.getByText('Swarm #123')).toBeTruthy();
    expect(p4.queryByText(/Cindy 正在创建 CL/)).toBeNull();
    await user.click(p4.getByRole('button', { name: '查看 Swarm 评审' }));
    expect(openExternal).toHaveBeenLastCalledWith(swarmUrl);
    if (gitPublishFailed) {
      expect(git.getByText('发布失败')).toBeTruthy();
      expect(git.getByText(publishError)).toBeTruthy();
      expect(git.queryByRole('button', { name: '查看 MR' })).toBeNull();
    } else {
      expect(git.getByText('feature/login → develop')).toBeTruthy();
      expect(git.getByText('!52')).toBeTruthy();
      await user.click(git.getByRole('button', { name: '查看 MR' }));
      expect(openExternal).toHaveBeenLastCalledWith(mrUrl);
    }
    if (batchFailed) {
      expect(summary.queryByText('批次编号')).toBeNull();
      expect(summary.queryByRole('button', { name: '查看批次进度' })).toBeNull();
      expect(p4.getByText('PSB 建单未完成')).toBeTruthy();
      expect(p4.queryByRole('button', { name: '查看提审进度' })).toBeNull();
    } else {
      await user.click(summary.getByRole('button', { name: '查看批次进度' }));
      expect(openExternal).toHaveBeenLastCalledWith(batchUrl);
      await user.click(p4.getByRole('button', { name: '查看提审进度' }));
      expect(openExternal).toHaveBeenLastCalledWith(p4RunUrl);
    }
    if (gitPsbFailed) {
      expect(summary.getByText(psbError)).toBeTruthy();
      expect(screen.getAllByText(psbError)).toHaveLength(1);
      expect(git.getByText('PSB 建单未完成')).toBeTruthy();
    }
    if (mode === 'complete') {
      await user.click(git.getByRole('button', { name: '查看提审进度' }));
      expect(openExternal).toHaveBeenLastCalledWith(gitRunUrl);
    } else {
      expect(git.queryByRole('button', { name: '查看提审进度' })).toBeNull();
    }
  });

  it.each([
    { match: 'target key' , repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', targetKey: 'mcpr:checkout-1', extraRun: true },
    { match: 'repository key', repoKey: 'mcpr:checkout-1', targetKey: 'mcpr:52', extraRun: true },
    { match: 'batch order', repoKey: 'gitlab:ttdbl3/server/ttdbl3_server', targetKey: 'mcpr:52', extraRun: false },
  ])('fills legacy MCPR repository details by $match', async ({ repoKey, targetKey, extraRun }) => {
    const mcpr: MekaReviewCandidateRepo = {
      ...root, targetType: 'mcpr_remote_git', targetKey: 'mcpr:checkout-1', repoKey: 'mcpr:checkout-1', existingActiveRun: undefined,
      displayName: 'saga2-server',
    };
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({ ...candidates, candidates: scope === 'local' ? [local] : [mcpr] }));
    const response: MekaReviewSubmitBatchResponse = { ...submitted, submitTitle: submitted.submitTitle + ' - 清理旧令牌', runs: [
      { runId: 'git-1', repoKey, targetKey, attached: false, pipelineStage: 'remote_reviewing', remoteRepoAddress: mcpr.displayName },
    ] };
    if (extraRun) response.runs.push({ runId: 'another-run', repoKey: submodule.repoKey, targetKey: submodule.targetKey,
      attached: false, pipelineStage: 'completed' });
    bridge.submitBatch.mockResolvedValueOnce(response);
    const { user } = renderDialog();
    await screen.findByText(mcpr.displayName);
    await selectJira(user);
    await selectReviewer(user);
    const row = within(repoRow(mcpr.displayName));
    await user.click(row.getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: 'auth/token.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    await user.type(row.getByRole('textbox', { name: '提交概览' }), '清理旧令牌');
    await user.click(screen.getByRole('button', { name: '发起提审' }));

    const receipt = within((await screen.findByRole('heading', { name: mcpr.displayName })).closest('li')!);
    expect(screen.getByText('SAGA2-101 · 登录态偶发失效')).toBeTruthy();
    expect(receipt.getAllByText(mcpr.displayName)).toHaveLength(1);
    expect(receipt.getByText('Git')).toBeTruthy();
    expect(receipt.getByText('1 个文件')).toBeTruthy();
    expect(receipt.getByText('清理旧令牌')).toBeTruthy();
  });

  it('blocks Escape and outside dismissal during submission and preserves the receipt after diagnostics', async () => {
    let resolveSubmit!: (result: MekaReviewSubmitBatchResponse) => void;
    bridge.submitBatch.mockReturnValueOnce(new Promise((resolve) => { resolveSubmit = resolve; }));
    const user = userEvent.setup();
    render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1' }));
    await screen.findByText(local.displayName);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    const diagnostics = screen.getByRole('button', { name: '诊断' });
    expect(diagnostics).toHaveProperty('disabled', false);
    await user.keyboard('{Escape}');
    fireEvent.pointerDown(document.body, { button: 0 });
    expect(screen.getByRole('button', { name: '提审中…' })).toHaveProperty('disabled', true);
    expect(bridge.cancel).not.toHaveBeenCalled();
    await act(async () => resolveSubmit(submitted));
    expect(screen.getByRole('heading', { name: '提审已提交' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '诊断' })).toBe(diagnostics);
    await user.click(diagnostics);
    expect(screen.getByRole('dialog', { name: '提审诊断' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '提审诊断' })).toBeNull();
    expect(screen.getByText(submitted.batchId)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog', { name: '提审' })).toBeNull();
  });

  it.each([
    { localProject: '', remoteProject: '  ', expectedProject: undefined },
    { localProject: '  ', remoteProject: ' SAGA2 ', expectedProject: 'SAGA2' },
  ])('uses the available non-blank Jira project $expectedProject', async ({ localProject, remoteProject, expectedProject }) => {
    bridge.listCandidates.mockImplementation(async ({ scope }) => ({
      ...candidates, projectKey: scope === 'local' ? localProject : remoteProject,
      candidates: scope === 'local' ? [local] : [root, submodule],
    }));
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await user.click(screen.getByRole('button', { name: '选择 Jira 单' }));
    await screen.findByRole('option', { name: /SAGA2-101/ });
    expect(bridge.searchJira.mock.calls[0][0].projectKey).toBe(expectedProject);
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
    const candidateRequests = bridge.listCandidates.mock.calls.length;
    await user.click(refresh);
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'session-1',
      repoKey: local.repoKey, targetKey: local.targetKey, mode: 'default', requestId: expect.any(String),
    }));
    expect(bridge.listCandidates).toHaveBeenCalledTimes(candidateRequests);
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
    const candidateRequests = bridge.listCandidates.mock.calls.length;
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
    expect(bridge.listCandidates.mock.calls.slice(candidateRequests).map(([input]) => [input.scope, input.jiraKey]))
      .toEqual([['local', jira.key], ['remote', jira.key]]);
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
    expect(row.queryByRole('textbox', { name: '提交概览' })).toBeNull();
    expect(within(repoRow('App')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(row.getByRole('alert').textContent).toContain('仓库扫描超时');
    expect(row.queryByText('0 个修改')).toBeNull();
    expect(row.queryByRole('textbox', { name: '提交概览' })).toBeNull();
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
    expect(within(repoRow('GameDepot')).queryByRole('textbox', { name: '提交概览' })).toBeNull();
    await user.click(within(repoRow('GameDepot')).getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('button', { name: /扫描本地未登记改动/ }));
    expect(bridge.scanRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetKey: local.targetKey, mode: 'reconcile' }));
    expect(await screen.findByRole('checkbox', { name: 'auth/login.ts' })).toHaveProperty('checked', false);
    await user.keyboard('{Escape}');
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    expect(within(repoRow('GameDepot')).queryByRole('textbox', { name: '提交概览' })).toBeNull();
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
    listLocalCandidate({ ...local, changedFiles: [
      { path: 'default.ts', action: 'edit', changelist: 'default' },
      { path: 'numbered.ts', action: 'edit', changelist: '98765' },
      { path: 'conflict.ts', action: 'edit', changelist: '87654', conflict: true },
      { path: 'shelved.ts', action: 'edit', changelist: '76543', shelved: true },
    ] });
    bridge.submitBatch.mockRejectedValueOnce(createIpcError('MEKA_REVIEW_SELECTION_CHANGED', '所选文件已变化，请重新扫描。'));
    const { user, onClose } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    const row = within(repoRow('GameDepot'));
    expect(row.getByText('已选 0 / 共 4 个文件')).toBeTruthy();
    expect(row.getByText('待解决冲突 · 1')).toBeTruthy();
    expect(row.queryByText('冲突 · 1')).toBeNull();
    await user.click(row.getByRole('button', { name: '选择文件' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'numbered.ts' }).checked).toBe(false);
    expect(screen.getByRole('checkbox', { name: 'shelved.ts' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('checkbox', { name: 'default.ts' }));
    await user.click(screen.getByRole('checkbox', { name: 'numbered.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（2 / 4）' }));
    await user.type(row.getByRole('textbox', { name: '提交概览' }), '保留本次修改');
    await user.click(row.getByRole('button', { name: '详细说明' }));
    await user.type(row.getByRole('textbox', { name: '详细说明' }), '用于重试的说明');
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    await waitFor(() => expectToast('error', '所选文件已变化，请重新扫描。'));
    expect(onClose).not.toHaveBeenCalled();
    expect(row.getByText('已选 2 / 共 4 个文件')).toBeTruthy();
    expect(row.getByText('待解决冲突 · 1')).toBeTruthy();
    expect(row.getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', '保留本次修改');
    expect(row.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', '用于重试的说明');
    expect(screen.getByRole('button', { name: '重试提审' })).toBeTruthy();
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).toEqual(expect.objectContaining({
      selectedPaths: ['default.ts', 'numbered.ts'], allowReopenFromChangelists: [98765],
    }));
  });

  it('uses one Git badge and a separate branch row for both Git checkout types', async () => {
    const gitRoot = { ...root, displayName: 'saga2-server', branch: 'feature/long-root-branch', remoteProjectId: 'project' };
    const gitChild = { ...submodule, displayName: 'proto/game', branch: 'develop', remoteProjectId: 'project', changedFiles: root.changedFiles };
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [local] })
      .mockResolvedValueOnce({ ...candidates, candidates: [gitRoot, gitChild] });
    const { user } = renderDialog();
    const childName = 'saga2-server: proto/game';
    await screen.findByText(childName);
    for (const [name, branch] of [[gitRoot.displayName, gitRoot.branch], [childName, gitChild.branch]]) {
      const row = within(repoRow(name));
      const mainLine = row.getByText('Git').parentElement;
      const branchLine = row.getByTitle(branch);
      expect(mainLine?.contains(row.getByText(name))).toBe(true);
      expect(mainLine?.contains(row.getByText('已选 0 / 共 1 个文件'))).toBe(true);
      expect(mainLine?.classList.contains('flex-wrap')).toBe(false);
      expect(mainLine?.nextElementSibling).toBe(branchLine);
      expect(branchLine.classList.contains('truncate')).toBe(true);
      expect(branchLine.textContent).toBe(branch);
    }
    await user.click(within(repoRow(childName)).getByRole('button', { name: '选择文件' }));
    const picker = within(screen.getByRole('dialog', { name: '文件修改列表' }));
    expect(picker.getByText(childName)).toBeTruthy();
    await user.click(picker.getByRole('button', { name: '查看变更' }));
    expect(await picker.findByText('+ refreshToken()')).toBeTruthy();
    expect(bridge.readFileDiff).toHaveBeenCalledOnce();
  });

  it('keeps the conflict count on Git repository cards', async () => {
    bridge.listCandidates.mockResolvedValueOnce({ ...candidates, candidates: [local] })
      .mockResolvedValueOnce({ ...candidates, candidates: [{ ...root, changedFiles: [{ path: 'conflict.ts', action: 'edit', conflict: true }] }] });
    renderDialog();
    await screen.findByText(root.displayName);
    const row = within(repoRow(root.displayName));
    expect(row.getByText('冲突 · 1')).toBeTruthy();
    expect(row.queryByText('待解决冲突 · 1')).toBeNull();
  });

  it('reports AI recommendations in a shelved CL without suggesting manual selection', async () => {
    listLocalCandidate({ ...local, changedFiles: [
      { path: 'pending.ts', action: 'edit' },
      { path: 'shelved.ts', action: 'edit', changelist: '76543', shelved: true },
      { path: 'same-cl.ts', action: 'edit', changelist: '76543' },
    ] });
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{
      repoKey: local.repoKey, targetKey: local.targetKey, selectedPaths: ['same-cl.ts'], reason: '',
    }] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expectToast('warning', 'AI 分析完成：未自动勾选文件。 1 个推荐文件位于已有搁置文件的 CL，无法勾选。');
    expect(within(repoRow('GameDepot')).getByText('已选 0 / 共 3 个文件')).toBeTruthy();
  });

  it.each([
    { label: 'numbered only', recommended: ['1042001.asset', '1042001.asset'], selected: 0, numbered: 1, blocked: 0, withDraft: true },
    { label: 'partially selected', recommended: ['auth/login.ts', '1042001.asset'], selected: 1, numbered: 1, blocked: 0, withDraft: false },
    { label: 'blocked only', recommended: ['conflict.ts', 'locked.ts', 'locked.ts'], selected: 0, numbered: 0, blocked: 2, withDraft: false },
    { label: 'selected with both skip reasons', recommended: ['auth/login.ts', '1042001.asset', 'conflict.ts'], selected: 1, numbered: 1, blocked: 1, withDraft: false },
    { label: 'no matching files', recommended: ['unknown.ts'], selected: 0, numbered: 0, blocked: 0, withDraft: false },
  ])('reports AI recommendations that are $label', async ({ recommended, selected, numbered, blocked, withDraft }) => {
    listLocalCandidate({ ...local, changedFiles: [
      { path: 'auth/login.ts', action: 'edit' },
      { path: '1042001.asset', action: 'edit', changelist: '6612134' },
      { path: 'conflict.ts', action: 'edit', changelist: '6612134', conflict: true },
      { path: 'locked.ts', action: 'edit', lockedBy: 'review@example.com' },
    ] });
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{
      repoKey: local.repoKey, targetKey: local.targetKey, selectedPaths: recommended, reason: '',
      ...(withDraft && { suggestedSummary: '更新技能存档数据', suggestedDetail: '同步编辑器存档。' }),
    }] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    const headline = selected > 0 ? 'AI 分析完成：已勾选 1 个文件（1 个仓库）。'
      : numbered + blocked > 0 ? 'AI 分析完成：未自动勾选文件。'
        : 'AI 分析完成：未发现与当前 Jira 单匹配的改动文件，请手动选择。';
    const parts = [headline];
    if (withDraft) parts.push('已生成 1 个仓库的提交文案。');
    if (numbered) parts.push(numbered + ' 个推荐文件位于编号 CL，请在「选择文件」中手动勾选。');
    if (blocked) parts.push(blocked + ' 个推荐的 P4 文件已被他人锁定或存在待解决冲突。');
    expectToast('warning', parts.join(' '));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    const row = within(repoRow('GameDepot'));
    expect(row.getByText('已选 ' + selected + ' / 共 4 个文件')).toBeTruthy();
    if (withDraft) {
      expect(row.queryByRole('textbox', { name: '提交概览' })).toBeNull();
      expect(row.queryByRole('button', { name: /详细说明/ })).toBeNull();
      await user.click(row.getByRole('button', { name: '选择文件' }));
      await user.click(screen.getByRole('checkbox', { name: '1042001.asset' }));
      await user.click(screen.getByRole('button', { name: '确认选择（1 / 4）' }));
      expect(toast.warning).toHaveBeenCalledOnce();
      expect(row.getByText('已选 1 / 共 4 个文件')).toBeTruthy();
      expect(row.getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', '更新技能存档数据');
      await user.click(row.getByRole('button', { name: '详细说明 · 已填' }));
      expect(row.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', '同步编辑器存档。');
      bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{
        repoKey: local.repoKey, targetKey: local.targetKey, selectedPaths: ['1042001.asset'], reason: '',
      }] });
      await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
      expectToast('warning', 'AI 分析完成：未自动勾选文件。 已保留 1 个仓库的人工勾选或文案。');
      expect(toast.warning).toHaveBeenCalledTimes(2);
    }
  });

  it('locks manually selected files, applies generated text, and continues selecting files in other repositories', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    await user.click(screen.getByRole('button', { name: '刷新仓库' }));
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [
      { ...analysis.repos[0], selectedPaths: ['assets/map.bin'] },
      { repoKey: root.repoKey, targetKey: root.targetKey, selectedPaths: ['auth/token.ts'], reason: '' },
    ] });
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(bridge.analyzeScope.mock.calls[0][0].lockedRepos).toEqual([
      { targetKey: local.targetKey, selectedPaths: ['auth/login.ts'], preserveText: false },
    ]);
    const depot = within(repoRow('GameDepot'));
    expect(depot.getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', analysis.repos[0].suggestedSummary);
    await user.click(depot.getByRole('button', { name: '详细说明 · 已填' }));
    expect(depot.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', analysis.repos[0].suggestedDetail);
    expect(within(repoRow('App')).getByText('已选 1 / 共 1 个文件')).toBeTruthy();
    expectToast('success', 'AI 分析完成：已勾选 1 个文件（1 个仓库）。 已保留 1 个仓库的人工勾选或文案。 已生成 1 个仓库的提交文案。');
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch.mock.calls[0][0].items[0].selectedPaths).toEqual(['auth/login.ts']);
  });

  it('protects both text fields after a manual edit and lets AI refill them after both are cleared', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    const analyzeButton = () => screen.getByRole('button', { name: 'AI 自动分析关联文件' });
    await user.click(analyzeButton());
    const depot = within(repoRow('GameDepot'));
    const summary = depot.getByRole('textbox', { name: '提交概览' });
    await user.click(depot.getByRole('button', { name: '详细说明 · 已填' }));
    const detail = depot.getByRole('textbox', { name: '详细说明' });
    await user.clear(summary);
    await user.type(summary, '人工概览');
    await user.clear(detail);
    await user.type(detail, '人工说明');
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{ ...analysis.repos[0], selectedPaths: ['assets/map.bin'] }] });
    await user.click(analyzeButton());
    expect(bridge.analyzeScope.mock.calls[1][0].lockedRepos).toEqual([
      { targetKey: local.targetKey, selectedPaths: ['auth/login.ts'], preserveText: true },
    ]);
    expect(summary).toHaveProperty('value', '人工概览');
    expect(detail).toHaveProperty('value', '人工说明');
    await user.clear(summary);
    await user.clear(detail);
    await user.click(analyzeButton());
    expect(bridge.analyzeScope.mock.calls[2][0]).not.toHaveProperty('lockedRepos');
    expect(summary).toHaveProperty('value', analysis.repos[0].suggestedSummary);
    expect(detail).toHaveProperty('value', analysis.repos[0].suggestedDetail);
  });

  it('drops the manual file lock when a scan removes all selected files', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectLocalFile(user);
    const refreshed = { ...local, changedFiles: [local.changedFiles[1]] };
    bridge.scanRepo.mockResolvedValueOnce({ candidate: refreshed });
    const depot = within(repoRow('GameDepot'));
    await user.click(depot.getByRole('button', { name: '刷新该仓库修改文件' }));
    expect(await depot.findByText('已选 0 / 共 1 个文件')).toBeTruthy();
    bridge.analyzeScope.mockResolvedValueOnce({ ok: true, repos: [{ ...analysis.repos[0], selectedPaths: ['assets/map.bin'] }] });
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(bridge.analyzeScope.mock.calls[0][0]).not.toHaveProperty('lockedRepos');
    expect(depot.getByText('已选 1 / 共 1 个文件')).toBeTruthy();
  });

  it('shows the optional hint after Jira selection and sends it only to analysis', async () => {
    const { user, onSubmitted } = renderDialog();
    await screen.findByText('GameDepot');
    const jiraField = within(screen.getByRole('region', { name: 'Jira 单' }));
    expect(jiraField.queryByRole('textbox', { name: 'AI 分析提示' })).toBeNull();
    await selectJira(user);
    await selectReviewer(user);
    const hint = jiraField.getByRole('textbox', { name: 'AI 分析提示' });
    expect(hint).toHaveProperty('value', '');
    expect(hint).toHaveProperty('maxLength', MEKA_REVIEW_ANALYSIS_HINT_MAX_LENGTH);

    await user.type(hint, '   ');
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await within(repoRow('GameDepot')).findByText('已选 1 / 共 2 个文件');
    expect(bridge.analyzeScope.mock.calls[0][0]).not.toHaveProperty('analysisHint');
    expect(bridge.analyzeScope.mock.calls[0][0]).not.toHaveProperty('lockedRepos');
    expect(screen.getByRole('button', { name: '发起提审' })).toHaveProperty('disabled', false);

    await user.clear(hint);
    await user.type(hint, '  只分析登录相关变更  ');
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(bridge.analyzeScope).toHaveBeenLastCalledWith(expect.objectContaining({ analysisHint: '只分析登录相关变更' }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(onSubmitted).toHaveBeenCalledWith(submitted);
    const [request] = bridge.submitBatch.mock.calls[0];
    expect(request).not.toHaveProperty('analysisHint');
    expect(request.items).toEqual([expect.objectContaining({
      submitSummary: analysis.repos[0].suggestedSummary,
      description: analysis.repos[0].suggestedDetail,
    })]);
    expect(JSON.stringify(request)).not.toContain('只分析登录相关变更');
  });

  it('fills summaries and multiline details by repository, permits edits, and sends them on their items', async () => {
    const { user, onSubmitted } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    bridge.analyzeScope.mockResolvedValueOnce({ ...analysis, repos: [
      { repoKey: root.repoKey, targetKey: root.targetKey, selectedPaths: ['auth/token.ts'],
        reason: '', suggestedSummary: '移除过时的令牌', suggestedDetail: '删除旧逻辑。\n清理失效的入口。' },
      ...analysis.repos,
    ] });
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await within(repoRow('GameDepot')).findByText('已选 1 / 共 2 个文件');
    expect(screen.queryByText('已按 Jira 自动勾选关联文件')).toBeNull();
    expect(screen.queryByText('影响登录流程')).toBeNull();
    expectToast('success', 'AI 分析完成：已勾选 2 个文件（2 个仓库）。 已生成 2 个仓库的提交文案。');
    expect(toast.warning).not.toHaveBeenCalled();
    expect(bridge.analyzeScope).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', jira, candidates: candidates.candidates }));
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    expect(within(repoRow('App')).getByText('已选 1 / 共 1 个文件')).toBeTruthy();
    const depotSummary = within(repoRow('GameDepot')).getByRole('textbox', { name: '提交概览' });
    const appSummary = within(repoRow('App')).getByRole('textbox', { name: '提交概览' });
    expect(depotSummary).toHaveProperty('value', analysis.repos[0].suggestedSummary);
    expect(appSummary).toHaveProperty('value', '移除过时的令牌');
    const depot = within(repoRow('GameDepot'));
    const app = within(repoRow('App'));
    const detailToggle = depot.getByRole('button', { name: '详细说明 · 已填' });
    expect(app.getByRole('button', { name: '详细说明 · 已填' }).getAttribute('aria-expanded')).toBe('false');
    expect(depot.queryByRole('textbox', { name: '详细说明' })).toBeNull();
    await user.click(detailToggle);
    const depotDetail = depot.getByRole<HTMLTextAreaElement>('textbox', { name: '详细说明' });
    expect(depotDetail.value).toBe(analysis.repos[0].suggestedDetail);
    expect(depotDetail.rows).toBe(3);
    expect(depotDetail.maxLength).toBe(4_000);
    await user.clear(depotDetail);
    await user.type(depotDetail, ' 同步令牌刷新。{Enter}补充并发测试。 ');
    await user.click(detailToggle);
    expect(depot.queryByRole('textbox', { name: '详细说明' })).toBeNull();
    await user.click(detailToggle);
    expect(depot.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', ' 同步令牌刷新。\n补充并发测试。 ');
    await user.clear(depotSummary);
    await user.type(depotSummary, ' 登录时同步刷新令牌 ');

    bridge.analyzeScope.mockResolvedValueOnce({ ok: false, errorCode: 'TIMEOUT', repos: [] });
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await waitFor(() => expectToast('error', 'AI 分析超时，可重试或手动勾选'));
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    expect(depotSummary).toHaveProperty('value', ' 登录时同步刷新令牌 ');
    let resolveSubmit!: (result: MekaReviewSubmitBatchResponse) => void;
    bridge.submitBatch.mockReturnValueOnce(new Promise((resolve) => { resolveSubmit = resolve; }));
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(depotSummary).toHaveProperty('disabled', true);
    expect(appSummary).toHaveProperty('disabled', true);
    expect(detailToggle).toHaveProperty('disabled', true);
    expect(depot.getByRole('textbox', { name: '详细说明' })).toHaveProperty('disabled', true);
    const [request] = bridge.submitBatch.mock.calls[0];
    expect(request).not.toHaveProperty('submitSummary');
    expect(request.items.map(({ targetKey, selectedPaths, submitSummary, description }) => ({ targetKey, selectedPaths, submitSummary, description }))).toEqual([
      { targetKey: local.targetKey, selectedPaths: ['auth/login.ts'], submitSummary: '登录时同步刷新令牌', description: '同步令牌刷新。\n补充并发测试。' },
      { targetKey: root.targetKey, selectedPaths: ['auth/token.ts'], submitSummary: '移除过时的令牌', description: '删除旧逻辑。\n清理失效的入口。' },
    ]);
    await act(async () => resolveSubmit(submitted));
    expect(onSubmitted).toHaveBeenCalledWith(submitted);
  });

  it('clears the hint and repository drafts on Jira change and cancels stale analysis', async () => {
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await within(repoRow('GameDepot')).findByText('已选 1 / 共 2 个文件');
    expect(toast.success).toHaveBeenCalledOnce();
    const depotSummary = within(repoRow('GameDepot')).getByRole('textbox', { name: '提交概览' });
    const app = within(repoRow('App'));
    await user.click(app.getByRole('button', { name: '选择文件' }));
    await user.click(screen.getByRole('checkbox', { name: 'auth/token.ts' }));
    await user.click(screen.getByRole('button', { name: '确认选择（1 / 1）' }));
    const appSummary = app.getByRole('textbox', { name: '提交概览' });
    expect(depotSummary).toHaveProperty('value', analysis.repos[0].suggestedSummary);
    await user.type(appSummary, '手动填写的概览');
    const depot = within(repoRow('GameDepot'));
    await user.click(depot.getByRole('button', { name: '详细说明 · 已填' }));
    expect(depot.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', analysis.repos[0].suggestedDetail);
    await user.type(screen.getByRole('textbox', { name: 'AI 分析提示' }), '仅分析旧单相关变更');
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(depotSummary).toHaveProperty('disabled', true);
    expect(depot.getByRole('textbox', { name: '详细说明' })).toHaveProperty('disabled', true);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(bridge.analyzeScope.mock.calls[1][0].lockedRepos).toEqual([
      { targetKey: root.targetKey, selectedPaths: ['auth/token.ts'], preserveText: true },
    ]);
    await user.click(screen.getByRole('button', { name: '更换' }));
    await user.click(await screen.findByRole('option', { name: /SAGA2-102/ }));
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '');
    expect(readReviewSubmitSessionDraft(JSON.stringify([collab.email, 'session-1', 'local']))).toEqual({
      jira: otherJira, analysisHint: '', reviewers: [reviewerOptions.items[0]],
    });
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.analyzeScope.mock.calls[1][0].requestId });
    await act(async () => resolveAnalysis({ ...analysis, repos: [{ ...analysis.repos[0], selectedPaths: [] }] }));
    expect(toast.success).toHaveBeenCalledOnce();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(depotSummary).toHaveProperty('value', '');
    expect(appSummary).toHaveProperty('value', '');
    expect(depot.getByRole('button', { name: '详细说明' }).getAttribute('aria-expanded')).toBe('false');
    expect(depot.queryByRole('textbox', { name: '详细说明' })).toBeNull();
    expect(within(repoRow('GameDepot')).getByText('已选 1 / 共 2 个文件')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发起提审' }));
    expect(bridge.submitBatch).toHaveBeenCalledWith(expect.objectContaining({ jiraKey: otherJira.key }));
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).not.toHaveProperty('submitSummary');
    expect(bridge.submitBatch.mock.calls[0][0].items[0]).not.toHaveProperty('description');
  });

  it('reports generated text when there are no newly selected files and no skips', async () => {
    bridge.analyzeScope.mockResolvedValueOnce({ ...analysis, repos: [{ ...analysis.repos[0], selectedPaths: [] }] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expectToast('success', 'AI 分析完成：未自动勾选文件。 已生成 1 个仓库的提交文案。');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('reports a failed analysis and keeps a host-cancelled retry quiet', async () => {
    bridge.analyzeScope.mockResolvedValueOnce({ ok: false, errorCode: 'NO_MODEL', repos: [] })
      .mockResolvedValueOnce({ ok: false, cancelled: true, errorCode: 'ABORTED', repos: [] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    const button = screen.getByRole('button', { name: 'AI 自动分析关联文件' });
    await user.click(button);
    expectToast('error', 'AI 分析未完成，请手动勾选文件');
    await user.click(button);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('reports the client timeout once and ignores the late analysis response', async () => {
    vi.useFakeTimers();
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    renderDialog();
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '选择 Jira 单' })); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /SAGA2-101/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' })); });
    await act(() => vi.advanceTimersByTimeAsync(TASK_TIMEOUT_MS.aiAnalyze));
    expectToast('error', 'AI 分析超时，可重试或手动勾选');
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.analyzeScope.mock.calls[0][0].requestId });
    await act(async () => resolveAnalysis(analysis));
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('shows seconds inside the same analysis button from ten seconds until the request finishes', async () => {
    vi.useFakeTimers();
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    renderDialog();
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '选择 Jira 单' })); });
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /SAGA2-101/ })); });
    const button = screen.getByRole('button', { name: 'AI 自动分析关联文件' });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole('button', { name: '正在分析关联文件…' })).toBe(button);
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(within(button).queryByText('(10s)')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    const elapsed = within(button).getByText('(10s)');
    expect(elapsed.parentElement?.classList.contains('tabular-nums')).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(within(button).getByText('(12s)')).toBe(elapsed);
    await act(async () => resolveAnalysis(analysis));
    expect(screen.getByRole('button', { name: 'AI 自动分析关联文件' })).toBe(button);
    expect(within(button).queryByText('(12s)')).toBeNull();
  });

  it('locks scope actions while analysis runs and cancels on demand or on close', async () => {
    const { user, onClose } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    const cancel = screen.getByRole('button', { name: '取消' });
    let resolveAnalysis!: (result: MekaReviewScopeAnalyzeResult) => void;
    bridge.analyzeScope.mockReturnValueOnce(new Promise((resolve) => { resolveAnalysis = resolve; }));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    expect(within(repoRow('GameDepot')).getByRole<HTMLButtonElement>('button', { name: '选择文件' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '刷新仓库' }).disabled).toBe(true);
    expect(within(repoRow('GameDepot')).getByRole<HTMLButtonElement>('button', { name: '刷新该仓库修改文件' }).disabled).toBe(true);
    const pending = screen.getByRole('button', { name: '正在分析关联文件…' });
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: '取消分析' })).toBe(cancel);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '发起提审' }).disabled).toBe(true);
    expect(screen.getByText('等待后台任务完成…')).toBeTruthy();
    await user.click(cancel);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '取消' })).toBe(cancel);
    expect(bridge.cancel).toHaveBeenLastCalledWith({ requestId: bridge.analyzeScope.mock.calls[0][0].requestId });
    await act(async () => resolveAnalysis(analysis));
    expect(within(repoRow('App')).getByText('已选 0 / 共 1 个文件')).toBeTruthy();

    bridge.analyzeScope.mockReturnValueOnce(new Promise(() => undefined));
    await user.click(screen.getByRole('button', { name: 'AI 自动分析关联文件' }));
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(bridge.cancel).toHaveBeenCalledTimes(2);
    expect(bridge.cancel).toHaveBeenLastCalledWith({ requestId: bridge.analyzeScope.mock.calls[1][0].requestId });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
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
    expect(screen.queryByText('请至少选择 1 位程序评审人')).toBeNull();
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
    expect(screen.getByText('请至少选择 1 位程序评审人')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '选择评审人' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '林岚' }).checked).toBe(false);
    expect(bridge.listReviewers).toHaveBeenCalledOnce();
  });

  it('isolates drafts across live session, device and account changes', async () => {
    setDataOwnerGeneration('account-1');
    const props = { open: true, sessionId: 'session-1', onClose: vi.fn() };
    const view = render(<MekaReviewSubmitDialog {...props} />);
    const user = userEvent.setup();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await user.type(screen.getByRole('textbox', { name: 'AI 分析提示' }), '仅此会话');

    await act(async () => { view.rerender(<MekaReviewSubmitDialog {...props} sessionId="another-session" />); });
    expect(screen.queryByText(jira.summary)).toBeNull();
    expect(screen.queryByRole('button', { name: /林岚/ })).toBeNull();
    await act(async () => { view.rerender(<MekaReviewSubmitDialog {...props} deviceId="remote-device" />); });
    expect(screen.queryByRole('textbox', { name: 'AI 分析提示' })).toBeNull();
    await act(async () => { view.rerender(<MekaReviewSubmitDialog {...props} />); });
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '仅此会话');
    await act(async () => { setDataOwnerGeneration('account-2'); });
    expect(screen.queryByText(jira.summary)).toBeNull();
    expect(screen.queryByRole('button', { name: /林岚/ })).toBeNull();
    await act(async () => { setDataOwnerGeneration('account-1'); });
    expect(screen.getByText(jira.summary)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '仅此会话');
    expect(screen.getByRole('button', { name: /林岚/ })).toBeTruthy();
  });

  it.each(['{broken', JSON.stringify([[JSON.stringify([collab.email, 'session-1', 'local']), {
    jira: { ...jira, status: 12 }, analysisHint: '无效草稿', reviewers: [],
  }]])])('ignores damaged storage and persists a new draft', async (raw) => {
    localStorage.setItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY, raw);
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    expect(screen.queryByRole('textbox', { name: 'AI 分析提示' })).toBeNull();
    await selectJira(user);
    expect(readReviewSubmitSessionDraft(JSON.stringify([collab.email, 'session-1', 'local']))).toEqual({ jira, analysisHint: '' });
  });

  it('restores a cancelled dialog from memory when storage writes are blocked and remembers explicit reviewer clearing', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    await selectJira(user);
    await selectReviewer(user);
    await user.type(screen.getByRole('textbox', { name: 'AI 分析提示' }), '只看登录改动');
    await selectLocalFile(user);
    const depot = within(repoRow('GameDepot'));
    await user.type(depot.getByRole('textbox', { name: '提交概览' }), '临时概览');
    await user.click(depot.getByRole('button', { name: '详细说明' }));
    await user.type(depot.getByRole('textbox', { name: '详细说明' }), '临时说明');
    await user.click(screen.getByRole('button', { name: /林岚/ }));
    await user.click(screen.getByRole('button', { name: '取消' }));
    await user.click(screen.getByRole('button', { name: '打开提审' }));
    expect(screen.getByRole('textbox', { name: 'AI 分析提示' })).toHaveProperty('value', '只看登录改动');
    expect(screen.getByRole('button', { name: '选择评审人' })).toBeTruthy();
    await screen.findByText('GameDepot');
    const reopened = within(repoRow('GameDepot'));
    expect(reopened.getByText('已选 0 / 共 2 个文件')).toBeTruthy();
    expect(reopened.queryByRole('textbox', { name: '提交概览' })).toBeNull();
    await selectLocalFile(user);
    expect(reopened.getByRole('textbox', { name: '提交概览' })).toHaveProperty('value', '');
    await user.click(reopened.getByRole('button', { name: '详细说明' }));
    expect(reopened.getByRole('textbox', { name: '详细说明' })).toHaveProperty('value', '');
    expect(readReviewSubmitSessionDraft(JSON.stringify([collab.email, 'session-1', 'local']))?.reviewers).toEqual([]);
    expect(setItem).toHaveBeenCalled();
  });

  it('evicts the least recently used draft after fifty sessions', async () => {
    const scope = (index: number) => JSON.stringify([collab.email, 'session-' + index, 'local']);
    const draft = { jira, analysisHint: '' };
    for (let index = 1; index <= 50; index++) saveReviewSubmitSessionDraft(scope(index), draft);
    const view = render(<MekaReviewSubmitDialog open sessionId="session-1" onClose={vi.fn()} />);
    await screen.findByText(jira.summary);
    view.unmount();
    saveReviewSubmitSessionDraft(scope(51), draft);
    draftTesting.reset();
    expect(readReviewSubmitSessionDraft(scope(1))).toEqual(draft);
    expect(readReviewSubmitSessionDraft(scope(2))).toBeUndefined();
    expect(readReviewSubmitSessionDraft(scope(51))).toEqual(draft);
    expect(JSON.parse(localStorage.getItem(REVIEW_SUBMIT_SESSION_DRAFT_KEY)!)).toHaveLength(50);
    saveReviewSubmitSessionDraft(scope(51), { analysisHint: '' });
    draftTesting.reset();
    expect(readReviewSubmitSessionDraft(scope(51))).toBeUndefined();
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
      { ...local, changedFiles: [], hasChanges: false, scanError: '[p4_scan] P4 命令行工具 unavailable' },
    ], warnings: ['Unable to scan a local P4 workspace', '[collect_workspaces] 未能获取所有工作区。'] });
    const { user } = renderDialog();
    await screen.findByText('GameDepot');
    const failed = within(repoRow('GameDepot'));
    expect(failed.getByRole('alert').textContent).toContain('扫描失败 · 扫描本地 P4');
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
    await screen.findByText('App: Lib');
    for (const [name, message] of [
      ['App: Lib', '扫描失败 · 读取远程 Git 状态超时。'], ['App', '扫描失败 · 远程设备已离线。'], ['App: Tools', '扫描失败'],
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
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await user.click(screen.getByRole('button', { name: '打开提审' }));
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '自动合并' }).checked).toBe(false);
  });

  it('routes shared guest lookup, diff, analysis, cancellation and submission to the same device', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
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

  it('confirms listing and adding separately, cancels pending requests, and adds the approved repository', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    const projectId = 'project-extra';
    const project = { ...root, targetKey: 'extra-root', remoteProjectId: projectId,
      displayName: 'Extra Tools', sourceKind: 'account_remote_project' as const };
    bridge.availability.mockResolvedValue({ available: true, collabAccessMode: 'free', addRepoRequiresApproval: true });
    bridge.listAddableRepos.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue({ supported: true, items: [{
      remoteProjectId: projectId, displayName: project.displayName, alreadyIncluded: false, sourceKind: project.sourceKind,
    }] });
    const add = vi.fn<NonNullable<MekaReviewSubmitBridge['addRepo']>>()
      .mockRejectedValueOnce(createIpcError('PRECONDITION_FAILED', 'MEKA_REVIEW_APPROVAL_DENIED'))
      .mockResolvedValue({ ...candidates, remoteProjectId: projectId, candidates: [project] });
    Object.assign(bridge, { addRepo: add });
    const { user } = renderDialog(deviceId);
    const openAdd = await screen.findByRole('button', { name: '添加仓库' });
    const request = () => within(screen.getByRole('alertdialog', { name: '向房主发送确认请求？' }));
    expect(bridge.listAddableRepos).not.toHaveBeenCalled();
    await user.click(openAdd);
    expect(bridge.listAddableRepos).not.toHaveBeenCalled();
    await user.click(request().getByRole('button', { name: '取消' }));
    expect(bridge.listAddableRepos).not.toHaveBeenCalled();
    await user.click(openAdd);
    await user.click(request().getByRole('button', { name: '发送请求' }));
    expect(bridge.listAddableRepos).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, ownerApprovalRequested: true }));
    expect(screen.getByText('正在等待房主确认…')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '取消请求' }));
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId, requestId: bridge.listAddableRepos.mock.calls[0][0].requestId });
    expect(toast.error).not.toHaveBeenCalled();

    const selectProject = async () => {
      await user.click(openAdd);
      await user.click(request().getByRole('button', { name: '发送请求' }));
      const picker = within(await screen.findByRole('dialog', { name: '添加仓库' }));
      await user.click(picker.getByRole('button', { name: 'Extra Tools' }));
    };
    await selectProject();
    expect(add).not.toHaveBeenCalled();
    await user.click(request().getByRole('button', { name: '发送请求' }));
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, remoteProjectId: projectId, ownerApprovalRequested: true }));
    expectToast('warning', '房主拒绝了请求');
    await selectProject();
    await user.click(request().getByRole('button', { name: '发送请求' }));
    expect(await screen.findByText('Extra Tools')).toBeTruthy();
    expectToast('success', '已添加仓库');
  });

  it('waits for exclusive submission approval, keeps diagnostics available and allows cancellation', async () => {
    const deviceId = sharedTaskHostPeer('task-1', 'host-device');
    bridge.availability.mockResolvedValue({ available: true, collabAccessMode: 'exclusive',
      addRepoRequiresApproval: true, submitRequiresApproval: true });
    localStorage.setItem(P4_REVERT_PREFERENCE_KEY, 'true');
    const readStorage = vi.spyOn(Storage.prototype, 'getItem');
    const writeStorage = vi.spyOn(Storage.prototype, 'setItem');
    bridge.submitBatch.mockReturnValueOnce(new Promise(() => undefined));
    const user = userEvent.setup();
    render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1', deviceId }));
    await screen.findByText('GameDepot');
    const revert = screen.getByRole<HTMLInputElement>('checkbox', { name: REMOTE_P4_REVERT_OPTION });
    expect(revert.checked).toBe(false);
    await selectJira(user);
    await selectReviewer(user);
    await selectLocalFile(user);
    const submit = screen.getByRole('button', { name: '发起提审' });
    await user.click(submit);
    expect(bridge.submitBatch).not.toHaveBeenCalled();
    expect(screen.getByText('将保留房主设备上的 P4 本地修改。')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    expect(bridge.submitBatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deviceId, ownerApprovalRequested: true, revertP4AfterShelve: false }));
    expect(screen.getByText('正在等待房主确认…')).toBeTruthy();
    expect(screen.getByRole('button', { name: '诊断' })).toHaveProperty('disabled', false);
    await user.click(screen.getByRole('button', { name: '取消请求' }));
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId, requestId: bridge.submitBatch.mock.calls[0][0].requestId });
    expect(submit).toHaveProperty('disabled', false);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await user.click(revert);
    await user.click(submit);
    expect(screen.getByText('将在房主设备上还原已搁置的 P4 文件。')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    expect(bridge.submitBatch).toHaveBeenCalledTimes(2);
    expect(bridge.submitBatch).toHaveBeenLastCalledWith(expect.objectContaining({ revertP4AfterShelve: true }));
    expect(readStorage).not.toHaveBeenCalledWith(P4_REVERT_PREFERENCE_KEY);
    expect(writeStorage.mock.calls.some(([key]) => key === P4_REVERT_PREFERENCE_KEY)).toBe(false);
    expect(screen.getByRole('heading', { name: '提审已提交' })).toBeTruthy();
  });

  it.each([
    ['MEKA_REVIEW_APPROVAL_REQUIRED', '此操作需要房主确认，请重新发起请求'],
    ['MEKA_REVIEW_APPROVAL_TIMEOUT', '等待房主确认超时'],
    ['MEKA_REVIEW_OWNER_UNAVAILABLE', '房主当前不可用，请稍后重试'],
    ['DEVICE_LINK_DEVICE_OFFLINE', '房主当前不可用，请稍后重试'],
  ] as const)('shows approval request failure %s only through a toast', async (code, message) => {
    bridge.availability.mockResolvedValue({ available: true, collabAccessMode: 'free', addRepoRequiresApproval: true });
    bridge.listAddableRepos.mockRejectedValueOnce(code === 'DEVICE_LINK_DEVICE_OFFLINE'
      ? new Error('Error invoking remote method: Error: [DEVICE_LINK_DEVICE_OFFLINE] offline')
      : new Error('Error invoking remote method: Error: [PRECONDITION_FAILED] ' + code));
    Object.assign(bridge, { addRepo: vi.fn() });
    const { user } = renderDialog(sharedTaskHostPeer('task-1', 'host-device'));
    await user.click(await screen.findByRole('button', { name: '添加仓库' }));
    await user.click(screen.getByRole('button', { name: '发送请求' }));
    expectToast('error', message);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('presents host approval above review and clears it on dismissal or account change', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<MekaReviewSubmitDialogHost />);
    act(() => openMekaReviewDialog({ sessionId: 'session-1' }));
    await screen.findByText('GameDepot');
    const trigger = screen.getByRole('button', { name: '诊断' });
    trigger.focus();
    const receive = bridge.onOwnerApprovalRequested.mock.lastCall![0];
    const dismissed = bridge.onOwnerApprovalDismissed.mock.lastCall![0];
    const request = { requesterName: '林岚', sessionId: 'session-1', approvalId: 'req-1', action: 'submit-batch' as const,
      summary: 'SAGA2-101 · GameDepot (2) · autoMerge: yes', expiresAtMs: Date.now() + 60_000 };
    act(() => receive(request));
    const dialog = await screen.findByRole('alertdialog', { name: '林岚 在提审窗口请求发起提审，是否允许？' });
    expect(Number(dialog.style.zIndex)).toBeGreaterThan(10002);
    expect(within(dialog).getByText(request.summary)).toBeTruthy();
    expect(within(dialog).getByText(/剩余 \d+ 秒/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: '允许' }));
    expect(bridge.respondOwnerApproval).toHaveBeenCalledExactlyOnceWith({ approvalId: 'req-1', approved: true });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    act(() => receive({ ...request, approvalId: 'req-2' }));
    act(() => dismissed({ approvalId: 'req-1' }));
    await user.click(screen.getByRole('button', { name: '拒绝' }));
    expect(bridge.respondOwnerApproval).toHaveBeenLastCalledWith({ approvalId: 'req-2', approved: false });
    act(() => receive({ ...request, approvalId: 'req-3' }));
    act(() => dismissed({ approvalId: 'req-3' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    act(() => receive({ ...request, approvalId: 'req-4' }));
    act(() => setDataOwnerGeneration('different-account'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(bridge.respondOwnerApproval).toHaveBeenCalledTimes(2);
    const subscriptions = [bridge.onOwnerApprovalRequested, bridge.onOwnerApprovalDismissed];
    unmount();
    for (const subscribe of subscriptions) expect(subscribe.mock.results[0].value).toHaveBeenCalledOnce();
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

  it.each([[true, '允许本次发送'], [false, '拒绝']] as const)('shows the scope of log sharing and responds with %s', async (approved, label) => {
    render(<MekaReviewSubmitDialogHost />);
    const receive = bridge.onOwnerApprovalRequested.mock.lastCall![0];
    act(() => receive({ requesterName: '林岚', sessionId: 'session-1', approvalId: 'log-approval',
      action: 'share-diagnostic-logs', summary: 'Host summary', expiresAtMs: Date.now() + 60_000 }));
    const dialog = screen.getByRole('alertdialog', { name: '林岚 请求你发送脱敏日志' });
    expect(within(dialog).getByText(/最多 80 行，不含源码、路径或凭证/)).toBeTruthy();
    expect(within(dialog).getByText(/仅授权本次请求，日志在对方关闭诊断窗口后清除/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: label }));
    expect(bridge.respondOwnerApproval).toHaveBeenCalledExactlyOnceWith({ approvalId: 'log-approval', approved });
    expect(screen.queryByRole('alertdialog')).toBeNull();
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
    expect(bridge.diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: 'session-1', deviceId: 'device-1', requestId: expect.any(String), includeLogs: false });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '提审诊断' })).toBeNull();
    expect(screen.getByRole('dialog', { name: '提审' })).toBeTruthy();
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId: 'device-1', requestId: bridge.diagnose.mock.calls[0][0]?.requestId });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: '提审' })).toBeNull();
  });

  it('replaces the standalone diagnostics request for each board event', async () => {
    const { unmount } = render(<MekaReviewSubmitDialogHost />);
    const handler = bridge.onDiagnosticsRequested.mock.lastCall![0];
    await act(async () => handler({ sessionId: 'board-1', source: 'plugin_panel' }));
    await waitFor(() => expect(bridge.diagnose).toHaveBeenCalledOnce());
    await act(async () => handler({ sessionId: 'board-1', source: 'plugin_panel' }));
    expect(screen.getAllByRole('dialog', { name: '提审诊断' })).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: '提审' })).toBeNull();
    expect(bridge.diagnose).toHaveBeenCalledTimes(2);
    const first = bridge.diagnose.mock.calls[0][0]?.requestId;
    expect(bridge.diagnose).toHaveBeenLastCalledWith({ sessionId: 'board-1', deviceId: undefined, requestId: expect.any(String), includeLogs: true });
    expect(bridge.diagnose.mock.calls[1][0]?.requestId).not.toBe(first);
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: first });
    const stop = bridge.onDiagnosticsRequested.mock.results.at(-1)?.value;
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('closes standalone diagnostics when the board opens a different submission', async () => {
    render(<MekaReviewSubmitDialogHost />);
    await act(async () => bridge.onDiagnosticsRequested.mock.lastCall![0]({ sessionId: 'session-1', source: 'plugin_panel' }));
    expect(screen.getByRole('dialog', { name: '提审诊断' })).toBeTruthy();
    const requestId = bridge.diagnose.mock.calls[0][0]?.requestId;
    act(() => bridge.onOpenRequested.mock.lastCall![0]({ sessionId: 'session-2', source: 'plugin_panel' }));
    expect(await screen.findByRole('dialog', { name: '提审' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: '提审诊断' })).toBeNull();
    expect(bridge.cancel).toHaveBeenCalledWith({ requestId });
  });
});
