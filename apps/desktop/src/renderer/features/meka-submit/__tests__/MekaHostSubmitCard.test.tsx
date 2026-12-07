// @vitest-environment jsdom
/**
 * 测试价值
 * - 生产入口与可观察结果：通过原生底卡选择、确认、交棒和恢复，并检查 Renderer 发出的带 revision 动作。
 * - Bug／规则依据：宿主提交的单一事实、只读回执、账号与会话隔离、结果未知只提供核实入口。
 * - 现有覆盖缺口：旧流程卡测试使用插件 Call ID 与动作编号，无法覆盖新宿主 run 和账号护栏。
 * - 最小失败输入：A→B→A 后空快照、推送与读取乱序、编辑期间另一端改选、未勾选的建议文件或混合 unknown/failed 目标。
 * - tier：unit。真实 React 卡架和选择器，IPC 端口用内存替身。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { MekaHostSubmitRunView, MekaHostSubmitTarget } from '../../../../shared/mekaHostSubmit';
import { MekaHostSubmitCard, MekaHostSubmitSessionCard } from '../MekaHostSubmitCard';
import type { MekaHostSubmitDispatch, MekaHostSubmitRendererBridge } from '../mekaHostSubmitBridge';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: { defaultValue?: string } & Record<string, unknown>) => {
      const labels: Record<string, string> = {
        'mekaSubmitFlow.actionsLabel': 'Flow actions',
        'mekaSubmitScope.repoPath': '{{path}}',
      };
      const fallback = options?.defaultValue ?? labels[key] ?? key;
      return fallback.replace(/{{(\w+)}}/g, (_, name: string) => String(options?.[name] ?? ''));
    },
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mekaPrimaryTarget: MekaHostSubmitTarget = {
  targetKey: 'p4-101', kind: 'p4', label: 'CL 101', destination: '//depot/alpha', skipped: false, status: 'ready',
  selectedPaths: ['src/task.ts'],
  files: [
    { path: 'src/task.ts', action: 'edit', touchedBySession: true },
    { path: 'src/extra.ts', action: 'add', suggested: true },
    { path: 'logs/session.tmp', action: 'add', excludedNoiseReason: 'Generated log' },
  ],
  review: {
    mode: 'append', reviewId: 14, artifactId: 'artifact-14',
    candidates: [{ artifactId: 'artifact-14', label: 'Existing review' }],
  },
};
const mekaGitTarget: MekaHostSubmitTarget = {
  targetKey: 'git-ui', kind: 'git-submodule', label: 'Git UI', destination: 'main', skipped: false, status: 'ready',
  files: [{ path: 'main.ts', action: 'edit' }], selectedPaths: ['main.ts'],
  review: { mode: 'create', candidates: [] },
};
const mekaReviewers = ['Ana', 'Ben', 'Cy', 'Dee'].map(name => ({
  email: name.toLowerCase() + '@example.test', name, label: name, source: 'directory',
}));
const mekaTicket = { key: 'SAGA-123', title: 'Fix task', source: 'branch' };

function mekaView(fields: Partial<MekaHostSubmitRunView> = {}): MekaHostSubmitRunView {
  return {
    runId: 'run-1', sessionId: 'task-1', revision: 7, status: 'ready', drilldown: 'none',
    ticket: mekaTicket, ticketCandidates: [mekaTicket, { key: 'SAGA-8', title: 'Other task', source: 'search' }],
    targets: [mekaPrimaryTarget, mekaGitTarget], reviewers: [mekaReviewers[0]!], reviewerCandidates: mekaReviewers,
    gitType: 'feature', gitAllowedTypes: ['feature', 'fix'], brief: 'Short brief', summary: 'Refine task state',
    analysis: { headline: 'One module changed', note: 'The task touched this file', hints: ['task.ts'] },
    missingItems: [], canConfirm: true, executionLogs: [], failure: null, receipt: null, createdAt: 10, updatedAt: 15,
    ...fields,
  };
}

function mekaClick(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('Meka host submission card', () => {
  it('shows the prefilled overview and submits once with the current revision from the fixed footer', async () => {
    const onAction = vi.fn(async () => true);
    render(<MekaHostSubmitCard view={mekaView()} onAction={onAction} />);
    expect(screen.getByText('Ana')).toBeTruthy();
    for (const value of ['SAGA-123 · Fix task', 'src/task.ts', '1 unrelated files excluded', 'Refine task state',
      'One module changed', 'Git UI · Create a review', 'CL 101 · Append to an existing review · Review #14']) {
      expect(screen.getByText(value, { exact: false })).toBeTruthy();
    }
    const footer = within(screen.getByRole('group', { name: 'Flow actions' }));
    expect(footer.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Cancel submission', 'Refresh changes', 'Ask Agent for help', 'Confirm and submit',
    ]);
    expect(within(screen.getByRole('region', { name: 'Flow content' })).queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    mekaClick('Confirm and submit');
    mekaClick('Confirm and submit');
    await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', revision: 7, action: { type: 'confirm_execute' },
    }));
  });

  it('surfaces missing items and enters their editor while confirmation is disabled', async () => {
    const onAction = vi.fn(async () => true);
    render(<MekaHostSubmitCard view={mekaView({
      status: 'needs_input', ticket: null, canConfirm: false,
      missingItems: [{ field: 'ticket', blocking: true, reason: 'Two possible Jira tickets' }],
    })} onAction={onAction} />);
    expect(screen.getByText('Two possible Jira tickets')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Confirm and submit' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => mekaClick('Edit Jira ticket'));
    expect(onAction).toHaveBeenCalledWith({ runId: 'run-1', revision: 7, action: { type: 'set_drilldown', drilldown: 'ticket' } });
  });

  it('selects a Jira candidate locally and validates manual entry in the fixed footer', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView({ drilldown: 'ticket' })} onAction={onAction} />);
    mekaClick(/SAGA-8/);
    expect(onAction).not.toHaveBeenCalled();
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledWith({ runId: 'run-1', revision: 7, action: { type: 'select_ticket', jiraKey: 'SAGA-8' } });
    rerender(<MekaHostSubmitCard view={mekaView({ drilldown: 'ticket', revision: 8 })} onAction={onAction} />);
    mekaClick('Enter a ticket key');
    fireEvent.change(screen.getByRole('textbox', { name: 'Enter a ticket key' }), { target: { value: './bad' } });
    expect(screen.getByText('Enter a Jira key such as SAGA-123.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Enter a ticket key' }), { target: { value: 'saga-400' } });
    const footer = within(screen.getByRole('group', { name: 'Flow actions' }));
    const manualSubmit = footer.getAllByRole('button', { name: 'Confirm' }).find(button => !(button as HTMLButtonElement).disabled)!;
    await act(async () => fireEvent.click(manualSubmit));
    expect(onAction).toHaveBeenLastCalledWith({ runId: 'run-1', revision: 8, action: { type: 'select_ticket', jiraKey: 'SAGA-400' } });
  });

  it('saves precisely the visible target selection and exposes independent skip', async () => {
    const onAction = vi.fn(async () => true);
    render(<MekaHostSubmitCard view={mekaView({ drilldown: 'scope' })} onAction={onAction} />);
    expect(screen.getByText('1 unrelated files excluded · Generated log')).toBeTruthy();
    expect(screen.getByText(/Changed in this task/)).toBeTruthy();
    const extra = screen.getByRole('checkbox', { name: 'src/extra.ts' });
    expect((extra as HTMLInputElement).checked).toBe(false);
    fireEvent.click(extra);
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledWith({
      runId: 'run-1', revision: 7, action: { type: 'set_scope', targetKey: 'p4-101', selectedPaths: ['src/task.ts', 'src/extra.ts'] },
    });
    await act(async () => mekaClick('Skip this target'));
    expect(onAction).toHaveBeenLastCalledWith({
      runId: 'run-1', revision: 7, action: { type: 'skip_target', targetKey: 'p4-101', skipped: true },
    });
  });

  it('filters and applies suggestions independently of the host selection', async () => {
    const onAction = vi.fn(async () => true);
    render(<MekaHostSubmitCard view={mekaView({ drilldown: 'scope' })} onAction={onAction} />);
    mekaClick('mekaSubmitScope.suggested');
    expect(screen.queryByRole('checkbox', { name: 'src/task.ts' })).toBeNull();
    const suggestion = screen.getByRole('checkbox', { name: 'src/extra.ts' }) as HTMLInputElement;
    expect(suggestion.checked).toBe(false);
    mekaClick('mekaSubmitScope.useSuggested');
    expect(suggestion.checked).toBe(true);
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', revision: 7, action: { type: 'set_scope', targetKey: 'p4-101', selectedPaths: ['src/extra.ts'] },
    });
  });

  it('dispatches a target-bound review and keeps reviewer selection within the product limit', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView({ drilldown: 'review' })} onAction={onAction} />);
    mekaClick('Existing review');
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledWith({
      runId: 'run-1', revision: 7, action: { type: 'select_review', targetKey: 'p4-101', mode: 'append', artifactId: 'artifact-14' },
    });
    rerender(<MekaHostSubmitCard view={mekaView({ drilldown: 'reviewers', revision: 9 })} onAction={onAction} />);
    for (const name of ['Ben', 'Cy', 'Dee']) fireEvent.click(screen.getByRole('checkbox', { name }));
    expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Dee' }));
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenLastCalledWith({
      runId: 'run-1', revision: 9, action: { type: 'select_reviewers', emails: ['ana@example.test', 'ben@example.test', 'cy@example.test'] },
    });
  });

  it.each([
    { edited: false, expected: 'Ben', hostIndex: 1 },
    { edited: true, expected: 'Cy', hostIndex: 0 },
  ])('syncs reviewer selection after a new host revision (locally edited: $edited)', async ({ edited, expected, hostIndex }) => {
    const onAction = vi.fn(async () => true);
    const first = mekaView({ drilldown: 'reviewers' });
    const { rerender } = render(<MekaHostSubmitCard view={first} onAction={onAction} />);
    const checkbox = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
    expect(checkbox('Ana').checked).toBe(true);
    if (edited) {
      fireEvent.click(checkbox('Ana'));
      fireEvent.click(checkbox('Cy'));
    }
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 8, summary: 'Updated elsewhere',
      reviewers: [mekaReviewers[hostIndex]!],
    }} onAction={onAction} />);
    expect(checkbox('Ana').checked).toBe(false);
    expect(checkbox(expected).checked).toBe(true);
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', revision: 8, action: { type: 'select_reviewers', emails: [expected.toLowerCase() + '@example.test'] },
    });
    expect(checkbox(mekaReviewers[hostIndex]!.name).checked).toBe(true);
  });

  it.each([
    { localChange: 'addition', initiallySelected: false, expected: ['src/task.ts', 'src/extra.ts', 'src/remote.ts'] },
    { localChange: 'removal', initiallySelected: true, expected: ['src/task.ts', 'src/remote.ts'] },
  ])('merges a local scope $localChange with a selection from another client', async ({ initiallySelected, expected }) => {
    const onAction = vi.fn(async () => true);
    const target = { ...mekaPrimaryTarget, files: [...mekaPrimaryTarget.files, { path: 'src/remote.ts', action: 'edit' }],
      selectedPaths: initiallySelected ? ['src/task.ts', 'src/extra.ts'] : ['src/task.ts'],
    };
    const first = mekaView({ drilldown: 'scope', targets: [target] });
    const { rerender } = render(<MekaHostSubmitCard view={first} onAction={onAction} />);
    const selected = () => (screen.getAllByRole('checkbox') as HTMLInputElement[])
      .filter(checkbox => checkbox.checked).map(checkbox => checkbox.getAttribute('aria-label'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'src/extra.ts' }));
    const remoteTarget = { ...target, selectedPaths: [...target.selectedPaths, 'src/remote.ts'] };
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 8, targets: [remoteTarget] }} onAction={onAction} />);
    expect(selected()).toEqual(expected);
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ runId: 'run-1', revision: 8, action: {
      type: 'set_scope', targetKey: 'p4-101', selectedPaths: expected,
    } });
  });

  it('preserves scope drafts across CL switches and fact pushes, dropping only files that disappeared', async ({ onTestFinished }) => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    onTestFinished(() => {
      if (scrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoView);
      else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });
    const onAction = vi.fn(async () => true);
    const secondTarget: MekaHostSubmitTarget = {
      ...mekaPrimaryTarget, targetKey: 'p4-102', label: 'CL 102',
      files: [{ path: 'other.ts', action: 'edit' }], selectedPaths: ['other.ts'],
    };
    const first = mekaView({ drilldown: 'scope', targets: [mekaPrimaryTarget, secondTarget] });
    const { rerender } = render(<MekaHostSubmitCard view={first} onAction={onAction} />);
    const choose = async (label: string) => {
      fireEvent.keyDown(screen.getByRole('combobox', { name: 'Submission target' }), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('option', { name: label }));
    };
    fireEvent.click(screen.getByRole('checkbox', { name: 'src/extra.ts' }));
    await choose('CL 102');
    expect(screen.queryByRole('checkbox', { name: 'src/extra.ts' })).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'other.ts' }) as HTMLInputElement).checked).toBe(true);
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 8, summary: 'Unrelated update',
      targets: [{ ...mekaPrimaryTarget, files: [...mekaPrimaryTarget.files] }, secondTarget],
    }} onAction={onAction} />);
    await choose('CL 101');
    expect((screen.getByRole('checkbox', { name: 'src/extra.ts' }) as HTMLInputElement).checked).toBe(true);
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', revision: 8, action: { type: 'set_scope', targetKey: 'p4-101', selectedPaths: ['src/task.ts', 'src/extra.ts'] },
    });
    expect((screen.getByRole('checkbox', { name: 'src/extra.ts' }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'src/extra.ts' }));
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 9, targets: [{ ...mekaPrimaryTarget,
      files: mekaPrimaryTarget.files.filter(file => file.path !== 'src/extra.ts'),
    }, secondTarget] }} onAction={onAction} />);
    expect(screen.queryByRole('checkbox', { name: 'src/extra.ts' })).toBeNull();
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 10 }} onAction={onAction} />);
    expect((screen.getByRole('checkbox', { name: 'src/extra.ts' }) as HTMLInputElement).checked).toBe(false);
  });

  it('edits the Git type and summary using the revision of the opened editor', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView()} onAction={onAction} />);
    await act(async () => mekaClick('Edit Git branch type'));
    expect(onAction).toHaveBeenLastCalledWith({ runId: 'run-1', revision: 7, action: { type: 'set_drilldown', drilldown: 'review' } });
    rerender(<MekaHostSubmitCard view={mekaView({ drilldown: 'review', revision: 8 })} onAction={onAction} />);
    mekaClick('fix');
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenLastCalledWith({ runId: 'run-1', revision: 8, action: { type: 'set_git_type', gitType: 'fix' } });
    rerender(<MekaHostSubmitCard view={mekaView({ drilldown: 'summary', revision: 9 })} onAction={onAction} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Summary' }), { target: { value: 'Updated summary' } });
    rerender(<MekaHostSubmitCard view={mekaView({ drilldown: 'summary', revision: 10, brief: 'Refreshed brief' })} onAction={onAction} />);
    expect((screen.getByRole('textbox', { name: 'Summary' }) as HTMLTextAreaElement).value).toBe('Updated summary');
    await act(async () => mekaClick('Confirm'));
    expect(onAction).toHaveBeenLastCalledWith({
      runId: 'run-1', revision: 10, action: { type: 'set_summary', summary: 'Updated summary', brief: 'Refreshed brief' },
    });
  });

  it('hands the draft to Agent with no body while keeping reclaim and cancel controls in the header', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView()} onAction={onAction} />);
    await act(async () => mekaClick('Ask Agent for help'));
    expect(onAction).toHaveBeenCalledWith({ runId: 'run-1', revision: 7, action: { type: 'request_agent_assist' } });
    rerender(<MekaHostSubmitCard view={mekaView({ status: 'agent_assist', revision: 8 })} onAction={onAction} />);
    expect(screen.getByRole('status').textContent).toContain('Agent is helping with this submission');
    expect(screen.queryByRole('region', { name: 'Flow content' })).toBeNull();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Back', 'Cancel submission']);
    await act(async () => mekaClick('Back'));
    expect(onAction).toHaveBeenLastCalledWith({
      runId: 'run-1', revision: 8, action: { type: 'set_drilldown', drilldown: 'none' },
    });
    await act(async () => mekaClick('Cancel submission'));
    expect(onAction).toHaveBeenLastCalledWith({
      runId: 'run-1', revision: 8, action: { type: 'cancel' },
    });
  });

  it('keeps the execution scroll region mounted and updates logs without submit controls', () => {
    const onAction = vi.fn(async () => true);
    const first = mekaView({ status: 'executing', executionLogs: [{ at: 10, level: 'info', text: 'Started' }] });
    const { rerender } = render(<MekaHostSubmitCard view={first} onAction={onAction} />);
    const body = screen.getByRole('region', { name: 'Flow content' });
    rerender(<MekaHostSubmitCard view={{ ...first, revision: 8, executionLogs: [...first.executionLogs,
      { at: 12, level: 'error', text: 'Connection interrupted' }] }} onAction={onAction} />);
    expect(screen.getByRole('region', { name: 'Flow content' })).toBe(body);
    expect(within(screen.getByRole('log')).getByText('Connection interrupted')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
  });

  it('retains completed targets and makes failure details and host recovery actions visible', async () => {
    const onAction = vi.fn(async () => true);
    render(<MekaHostSubmitCard view={mekaView({
      status: 'failed_recoverable',
      targets: [{ ...mekaPrimaryTarget, status: 'completed', artifact: { artifactUrl: 'https://p4.example.test/reviews/14', reviewId: 14 } }, mekaGitTarget],
      failure: {
        code: 'P4_BUSY', message: 'Repository busy', reason: 'Review in use', detail: 'Locked by another session',
        targetKey: 'git-ui', recoverable: true, outcomeKnown: true,
        nextActions: ['retry_failed', 'verify_remote', 'request_agent_assist', 'set_drilldown', 'cancel'],
      },
    })} onAction={onAction} />);
    expect(screen.getByRole('alert').textContent).toContain('Repository busy');
    for (const detail of ['P4_BUSY', 'Review in use', 'Locked by another session']) {
      expect(screen.getByText(detail, { exact: false })).toBeTruthy();
    }
    expect(screen.getByRole('link', { name: 'Review #14' }).getAttribute('href')).toBe('https://p4.example.test/reviews/14');
    const actions = within(screen.getByRole('group', { name: 'Flow actions' })).getAllByRole('button');
    expect(actions.map(button => button.textContent)).toEqual([
      'Cancel submission', 'Edit', 'Ask Agent for help', 'Retry failed targets', 'Verify remote state',
    ]);
    await act(async () => mekaClick('Retry failed targets'));
    expect(onAction).toHaveBeenCalledWith({ runId: 'run-1', revision: 7, action: { type: 'retry_failed' } });
  });

  it('offers refresh_facts on clean recoverable failure and blocks partial numbered CL scope save', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView({
      status: 'failed_recoverable',
      failure: {
        code: 'APPROVED_SCOPE_CHANGED', message: 'CL changed', recoverable: true, outcomeKnown: true,
        targetKey: 'p4:6571847', nextActions: ['retry_failed', 'refresh_facts', 'set_drilldown', 'request_agent_assist', 'cancel'],
      },
    })} onAction={onAction} />);
    await act(async () => mekaClick('Refresh changes'));
    expect(onAction).toHaveBeenCalledWith({ runId: 'run-1', revision: 7, action: { type: 'refresh_facts' } });

    rerender(<MekaHostSubmitCard view={mekaView({
      drilldown: 'scope',
      missingItems: [{ field: 'scope', blocking: true, reason: '请选择有效的提交范围。编号 CL 需要选择全部文件' }],
      targets: [{
        ...mekaPrimaryTarget,
        targetKey: 'p4:6571847',
        changelist: 6571847,
        files: [
          { path: 'a.asset', action: 'edit', changelist: 6571847 },
          { path: 'b.json', action: 'edit', changelist: 6571847 },
        ],
        selectedPaths: ['a.asset'],
      }],
    })} onAction={onAction} />);
    expect((screen.getByRole('button', { name: 'Confirm' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('请选择有效的提交范围。编号 CL 需要选择全部文件')).toBeTruthy();
  });

  it('offers only verification and cancellation for unknown results and explains dependencies', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView({ status: 'outcome_unknown' })} onAction={onAction} />);
    expect(screen.getByRole('alert').textContent).toContain('Write outcome unknown');
    expect(screen.queryByRole('button', { name: 'Retry failed targets' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Cancel submission' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => mekaClick('Verify remote state'));
    expect(onAction).toHaveBeenLastCalledWith({ runId: 'run-1', revision: 7, action: { type: 'verify_remote' } });
    rerender(<MekaHostSubmitCard view={mekaView({ status: 'waiting_dependency', revision: 8, targets: [{
      ...mekaGitTarget, waitingDependency: { submodulePath: 'vendor/ui', reason: 'The MR has not merged' },
    }] })} onAction={onAction} />);
    expect(screen.getByText(/Waiting on vendor\/ui/).textContent).toContain('The MR has not merged');
    await act(async () => mekaClick('Check again'));
    expect(onAction).toHaveBeenLastCalledWith({ runId: 'run-1', revision: 8, action: { type: 'recheck_dependency' } });
  });

  it.each([
    { status: 'ready', targetUnknown: true, outcomeKnown: true },
    { status: 'failed_recoverable', targetUnknown: true, outcomeKnown: true },
    { status: 'failed_recoverable', targetUnknown: false, outcomeKnown: false },
  ] as const)('gates $status when targetUnknown=$targetUnknown or outcomeKnown=$outcomeKnown', async ({ status, targetUnknown, outcomeKnown }) => {
    const onAction = vi.fn<MekaHostSubmitDispatch>(async () => true);
    render(<MekaHostSubmitCard view={mekaView({ status, targets: [
      { ...mekaPrimaryTarget, status: targetUnknown ? 'unknown' : 'failed' }, { ...mekaGitTarget, status: 'failed' },
    ], failure: { code: 'WRITE_FAILED', message: 'Write failed', recoverable: true, outcomeKnown,
      nextActions: ['retry_failed', 'set_drilldown', 'request_agent_assist'],
    } })} onAction={onAction} />);
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Cancel submission', 'Verify remote state']);
    await act(async () => mekaClick('Verify remote state'));
    await act(async () => mekaClick('Cancel submission'));
    expect(onAction.mock.calls.map(([input]) => input.action.type)).toEqual(['verify_remote', 'cancel']);
  });

  it('renders historical receipt-only targets and validated links without action buttons', () => {
    render(<MekaHostSubmitCard presentation="receipt" view={mekaView({ status: 'completed', targets: [], reviewers: [], receipt: {
      status: 'completed', summary: 'Submitted two changes', jiraKey: 'SAGA-123', jiraLabel: 'SAGA-123 · Fix task',
      trackingUrl: 'https://psb.example.test/submissions/SAGA-123', reviewers: [mekaReviewers[0]!],
      targets: [
        { targetKey: 'git-ui', label: 'Git UI', status: 'completed', mergeRequestUrl: 'https://git.example.test/ui/-/merge_requests/1' },
        { targetKey: 'p4-101', label: 'CL 101', status: 'completed', reviewId: 14, artifactUrl: 'https://p4.example.test/reviews/14' },
        { targetKey: 'old', label: 'Old entry', status: 'failed', artifactUrl: 'file:///secret' },
      ],
    } })} />);
    expect(screen.getByRole('link', { name: 'Merge request' }).getAttribute('href')).toBe('https://git.example.test/ui/-/merge_requests/1');
    expect(screen.getByRole('link', { name: 'Review #14' }).getAttribute('href')).toBe('https://p4.example.test/reviews/14');
    expect(screen.getByRole('link', { name: 'Track in PSB' }).getAttribute('href')).toBe('https://psb.example.test/submissions/SAGA-123');
    expect(screen.getByText('Reviewers · Ana')).toBeTruthy();
    expect(screen.getAllByRole('link')).toHaveLength(3);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('allows cancellation while collecting and leaves a read-only cancelled run', async () => {
    const onAction = vi.fn(async () => true);
    const { rerender } = render(<MekaHostSubmitCard view={mekaView({ status: 'collecting' })} onAction={onAction} />);
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    await act(async () => mekaClick('Cancel submission'));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ runId: 'run-1', revision: 7, action: { type: 'cancel' } });
    rerender(<MekaHostSubmitCard view={mekaView({ status: 'cancelled', revision: 8 })} onAction={onAction} />);
    expect(screen.getByRole('status').textContent).toContain('Cancelled');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Meka host submission bridge', () => {
  it('clears the previous subscription when switching A→B→A and the active get returns null', async () => {
    setDataOwnerGeneration('owner-fixture', 30);
    let completeReturn!: (result: Awaited<ReturnType<MekaHostSubmitRendererBridge['get']>>) => void;
    const get = vi.fn<MekaHostSubmitRendererBridge['get']>()
      .mockResolvedValueOnce({ ok: true, run: mekaView() })
      .mockResolvedValueOnce({ ok: true, run: null })
      .mockImplementationOnce(() => new Promise(resolve => { completeReturn = resolve; }));
    const action = vi.fn<MekaHostSubmitRendererBridge['action']>();
    const api: MekaHostSubmitRendererBridge = { get, action, onUpdated: () => () => {} };
    vi.stubGlobal('electronAPI', { mekaHostSubmit: api });
    const { rerender } = render(<MekaHostSubmitSessionCard sessionId="task-1" />);
    await screen.findByRole('button', { name: 'Confirm and submit' });
    await act(async () => rerender(<MekaHostSubmitSessionCard sessionId="task-2" />));
    await act(async () => rerender(<MekaHostSubmitSessionCard sessionId="task-1" />));
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    await act(async () => completeReturn({ ok: true, run: null }));
    expect(screen.queryByRole('region', { name: 'Submission flow' })).toBeNull();
    expect(get.mock.calls.map(([input]) => input.sessionId)).toEqual(['task-1', 'task-2', 'task-1']);
    expect(action).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'null', run: null, pushed: 'ready', expectedStatus: 'Ready to submit' },
    { name: 'a stale snapshot', run: mekaView({ status: 'agent_assist' }), pushed: 'ready', expectedStatus: 'Ready to submit' },
    { name: 'a newer snapshot', run: mekaView({ status: 'executing', revision: 9 }), pushed: 'ready', expectedStatus: 'Submitting' },
    { name: 'a newer active snapshot after completion', run: mekaView({ revision: 9 }), pushed: 'completed', expectedStatus: 'Completed' },
  ] as const)('reconciles a push at revision 8 with the pending get resolving to $name', async ({ run, pushed, expectedStatus }) => {
    setDataOwnerGeneration('owner-fixture', 30);
    const ownerStamp = { dataOwnerId: 'owner-fixture', ownerGeneration: 30 };
    let push!: Parameters<MekaHostSubmitRendererBridge['onUpdated']>[0];
    let completeGet!: (result: Awaited<ReturnType<MekaHostSubmitRendererBridge['get']>>) => void;
    const get: MekaHostSubmitRendererBridge['get'] = () => new Promise(resolve => { completeGet = resolve; });
    const action = vi.fn<MekaHostSubmitRendererBridge['action']>(async () => ({
      ok: true, run: mekaView({ revision: 9, status: 'executing' }),
    }));
    const api: MekaHostSubmitRendererBridge = { get, action, onUpdated: listener => { push = listener; return () => {}; } };
    vi.stubGlobal('electronAPI', { mekaHostSubmit: api });
    await act(async () => render(<MekaHostSubmitSessionCard sessionId="task-1" />));
    act(() => push({ ownerStamp, run: mekaView({ revision: 8, status: pushed }) }));
    await act(async () => completeGet({ ok: true, run }));
    expect(screen.getByRole('status').textContent).toContain(expectedStatus);
    if (expectedStatus !== 'Ready to submit') {
      expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
      expect(action).not.toHaveBeenCalled();
      return;
    }
    await act(async () => mekaClick('Confirm and submit'));
    expect(action).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', sessionId: 'task-1', ownerGeneration: 30, revision: 8, action: { type: 'confirm_execute' },
    });
  });

  it('filters stale revisions, foreign sessions and account pushes and includes the active account fence on dispatch', async () => {
    setDataOwnerGeneration('owner-fixture', 30);
    const ownerStamp = { dataOwnerId: 'owner-fixture', ownerGeneration: 30 };
    let push!: Parameters<MekaHostSubmitRendererBridge['onUpdated']>[0];
    let log!: Parameters<NonNullable<MekaHostSubmitRendererBridge['onLog']>>[0];
    const unsubscribe = vi.fn();
    const get = vi.fn<MekaHostSubmitRendererBridge['get']>(async ({ ownerGeneration }) => ({
      ok: true, run: ownerGeneration === 30 ? mekaView() : null,
    }));
    const action = vi.fn(async () => ({ ok: true, run: mekaView({ status: 'executing', revision: 9 }) } as const));
    const api: MekaHostSubmitRendererBridge = {
      get, action, onUpdated: listener => { push = listener; return unsubscribe; },
      onLog: listener => { log = listener; return unsubscribe; },
    };
    vi.stubGlobal('electronAPI', { mekaHostSubmit: api });
    render(<MekaHostSubmitSessionCard sessionId="task-1" />);
    expect((await screen.findByRole('button', { name: 'Confirm and submit' }) as HTMLButtonElement).disabled).toBe(false);
    expect(get).toHaveBeenCalledWith({ sessionId: 'task-1', ownerGeneration: 30 });
    act(() => {
      push({ ownerStamp, run: mekaView({ revision: 8 }) });
      push({ ownerStamp, run: mekaView({ revision: 7, status: 'agent_assist' }) });
      push({ ownerStamp, run: mekaView({ sessionId: 'other', revision: 10, status: 'agent_assist' }) });
      push({ ownerStamp: { ...ownerStamp, ownerGeneration: 29 }, run: mekaView({ revision: 10, status: 'agent_assist' }) });
    });
    await act(async () => mekaClick('Confirm and submit'));
    expect(action).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1', sessionId: 'task-1', ownerGeneration: 30, revision: 8, action: { type: 'confirm_execute' },
    });
    act(() => log({ ownerStamp, sessionId: 'task-1', runId: 'run-1', revision: 9, line: { at: 20, level: 'info', text: 'Host log' } }));
    expect(screen.getByRole('log').textContent).toContain('Host log');
    const priorPush = push;
    await act(async () => setDataOwnerGeneration('owner-other', 31));
    act(() => priorPush({ ownerStamp, run: mekaView({ revision: 10 }) }));
    expect(screen.queryByRole('button', { name: 'Confirm and submit' })).toBeNull();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('renders no active card when the scoped bridge is unavailable', () => {
    vi.stubGlobal('electronAPI', {});
    const { container } = render(<MekaHostSubmitSessionCard sessionId="task-1" />);
    expect(container.childElementCount).toBe(0);
  });

  it('does not freeze submit buttons when a locked action returns an unchanged revision', async () => {
    setDataOwnerGeneration('owner-fixture', 30);
    const get = vi.fn<MekaHostSubmitRendererBridge['get']>(async () => ({ ok: true, run: mekaView({ revision: 7 }) }));
    const action = vi.fn<MekaHostSubmitRendererBridge['action']>()
      .mockResolvedValueOnce({ ok: true, run: mekaView({ revision: 7 }) })
      .mockResolvedValueOnce({ ok: true, run: mekaView({ revision: 8, status: 'cancelled' }) });
    const api: MekaHostSubmitRendererBridge = { get, action, onUpdated: () => () => {} };
    vi.stubGlobal('electronAPI', { mekaHostSubmit: api });
    render(<MekaHostSubmitSessionCard sessionId="task-1" />);
    const confirm = await screen.findByRole('button', { name: 'Confirm and submit' }) as HTMLButtonElement;
    await act(async () => mekaClick('Confirm and submit'));
    expect(confirm.disabled).toBe(false);
    await act(async () => mekaClick('Cancel submission'));
    expect(action).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toContain('Cancelled');
  });
});
