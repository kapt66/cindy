/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toast } from '@/lib/toast';

import { renderMekaReviewDiagnosticsMarkdown, type MekaReviewDiagnosticsReport } from '../../../../shared/meka-review-diagnostics';
import type { MekaReviewSubmitBridge } from '../../../../shared/meka-review-submit';
import { MekaReviewDiagnosticsDialog } from '../MekaReviewDiagnosticsDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string, values?: Record<string, unknown>) =>
      (fallback ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values?.[name] ?? '')),
  }),
}));

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const healthy = { status: 'ok', durationMs: 2, data: null } as const;
const report: MekaReviewDiagnosticsReport = {
  schemaVersion: 1,
  scope: 'shared_guest',
  generatedAt: '2026-12-10T12:00:00.000Z',
  totalDurationMs: 180,
  timedOut: true,
  bottlenecks: [
    { severity: 'info', code: 'WAITING', title: '等待程序评审', evidence: '风险较低', suggestion: '查看评审队列' },
    { severity: 'critical', code: 'OFFLINE', title: '远程设备离线', evidence: '无法获取状态', suggestion: '重新连接设备' },
  ],
  sections: {
    environment: { ...healthy, data: { reachable: true } },
    sessionAndRepos: healthy,
    p4Cli: { status: 'timeout', durationMs: 180, data: null, error: 'P4 响应超时' },
    recentEvents: healthy,
    hostLogs: { status: 'ok', durationMs: 3, data: { lines: ['[info] Repository scan started'], truncated: false } },
    pluginRuntime: healthy,
    psbRuns: healthy,
    guestLocal: { ...healthy, data: { connected: false } },
  },
  markdown: '# 提审诊断\n\n远程设备离线',
};

function setup() {
  const bridge = {
    diagnose: vi.fn<NonNullable<MekaReviewSubmitBridge['diagnose']>>().mockResolvedValue(report),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>().mockResolvedValue({ cancelled: true }),
    saveDiagnostics: vi.fn<NonNullable<MekaReviewSubmitBridge['saveDiagnostics']>>().mockResolvedValue({ saved: true }),
  };
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge });
  return bridge;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MekaReviewDiagnosticsDialog', () => {
  it('runs a managed recovery command and displays the freshly collected automation health', async () => {
    const bridge = setup();
    const initial: MekaReviewDiagnosticsReport = { ...report, scope: 'local', bottlenecks: [{
      severity: 'warning', code: 'AUTOMATION_MISSING', title: 'Automation missing', evidence: 'No schedule', suggestion: 'Create it',
      recoveryAction: { kind: 'ensure_managed_automation', label: 'Repair' },
    }] };
    const repaired: MekaReviewDiagnosticsReport = { ...initial, bottlenecks: [], sections: { ...initial.sections, managedAutomation: {
      status: 'ok', durationMs: 5, data: { status: 'healthy', scheduleId: 'schedule-1', name: 'Local check', presetVersion: 1,
        expectedPresetVersion: 1, issues: [], model: { agentKind: 'codex', model: 'default-model', providerId: 'provider', valid: true },
        eventSource: { plugin: 'meka-workspace', state: 'listening', subscribed: true }, recentRuns: [], consecutiveFailures: 0 },
    } } };
    bridge.diagnose.mockResolvedValueOnce(initial).mockResolvedValueOnce(repaired);
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.diagAutomationRepair' }));
    expect(await screen.findByText('default-model')).toBeDefined();
    expect(bridge.diagnose).toHaveBeenNthCalledWith(2, expect.objectContaining({
      managedAutomation: { action: 'ensure_managed_automation', managedKey: 'local_check' },
    }));
    expect(screen.queryByText('Automation missing')).toBeNull();
  });

  it('collects the report on open and shows severity, status, duration and optional guest details', async () => {
    const bridge = setup();
    const user = userEvent.setup();
    render(<MekaReviewDiagnosticsDialog nested sessionId="task-1" deviceId="device-1" onClose={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toBe('正在收集诊断信息…');
    const summary = (await screen.findByRole('heading', { name: '可能受阻的原因' })).closest('section')!;
    expect(within(summary).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '严重远程设备离线检查结果无法获取状态建议重新连接设备',
      '提示等待程序评审检查结果风险较低建议查看评审队列',
    ]);
    const section = screen.getByText('P4 命令行工具').closest('details')!;
    expect(section.open).toBe(false);
    expect(within(section).getByText('超时')).toBeTruthy();
    expect(within(section).getByText('180 毫秒').classList.contains('tabular-nums')).toBe(true);
    await user.click(screen.getByText('P4 命令行工具'));
    expect(section.open).toBe(true);
    expect(within(section).getByText('P4 响应超时')).toBeTruthy();
    expect(screen.getByText('共享访客本地状态')).toBeTruthy();
    expect(screen.getByText('部分检查超时，已保留收集到的信息。')).toBeTruthy();
    const hostLogs = screen.getByText('Cindy 运行日志').closest('details')!;
    expect(within(hostLogs).getByText('3 毫秒')).toBeTruthy();
    await user.click(screen.getByText('Cindy 运行日志'));
    const technical = within(hostLogs).getByText('查看技术详情');
    expect(technical.closest('details')?.open).toBe(false);
    await user.click(technical);
    expect(technical.closest('details')?.open).toBe(true);
    expect(within(hostLogs).getByText('[info] Repository scan started')).toBeTruthy();
    expect(bridge.diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task-1', deviceId: 'device-1', requestId: expect.any(String), includeLogs: true });
  });

  it('copies the report in both formats and saves Markdown through the bridge', async () => {
    const bridge = setup();
    const user = userEvent.setup();
    const local: MekaReviewDiagnosticsReport = { ...report, scope: 'local', bottlenecks: [], sections: { ...report.sections, guestLocal: undefined } };
    local.sections.aiScopeAnalysis = { ...healthy, data: [{ ts: report.generatedAt, sessionId: 'task-1', durationMs: 20,
      mode: 'one-shot', status: 'EMPTY', jiraKey: 'SAGA-101', analysisHint: 'Focus on login.', providerId: 'fixture', model: 'fixture-model',
      routeSource: 'utility', routeSkips: [], inRepos: 1, inFiles: 1, outRepos: 0, outFiles: 0,
      userPrompt: 'Model prompt for login review', turns: [], result: { repos: [] },
    }] };
    local.markdown = renderMekaReviewDiagnosticsMarkdown(local);
    bridge.diagnose.mockResolvedValueOnce(local);
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    await screen.findByText('未发现明显问题');
    await user.click(screen.getByText('AI 分析详情'));
    expect(within(screen.getByText('AI 分析详情').closest('details')!).getByText(/Model prompt for login review/u)).toBeTruthy();
    expect(screen.queryByText('共享访客本地状态')).toBeNull();
    const dialog = screen.getByRole('dialog');
    const dialogText = dialog.textContent;
    await user.click(screen.getByRole('button', { name: '复制诊断摘要' }));
    expect(await navigator.clipboard.readText()).toBe('提审诊断\n\n未发现明显问题');
    expect(toast.success).toHaveBeenNthCalledWith(1, '已复制诊断摘要');
    expect(dialog.textContent).toBe(dialogText);
    await user.click(screen.getByRole('button', { name: '复制完整数据' }));
    expect(JSON.parse(await navigator.clipboard.readText())).toEqual(JSON.parse(JSON.stringify(local)));
    expect(toast.success).toHaveBeenNthCalledWith(2, '已复制完整诊断数据');
    expect(dialog.textContent).toBe(dialogText);
    await user.click(screen.getByRole('button', { name: '保存文件' }));
    expect(bridge.saveDiagnostics).toHaveBeenCalledExactlyOnceWith({ format: 'markdown', content: local.markdown });
    expect(dialog.textContent).toBe(dialogText);
    expect(toast.success).toHaveBeenNthCalledWith(3, '已保存诊断文件');
    expect(toast.success).toHaveBeenCalledTimes(3);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(['复制诊断摘要', '复制完整数据'])('shows an error toast when %s fails', async (label) => {
    setup();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Clipboard unavailable'));
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const copy = await screen.findByRole('button', { name: label });
    const dialog = screen.getByRole('dialog');
    const dialogText = dialog.textContent;
    await user.click(copy);
    expect(dialog.textContent).toBe(dialogText);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('无法写入剪贴板');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each(['unsaved receipt', 'bridge rejection'])('shows an error toast on save failure (%s)', async (failure) => {
    const bridge = setup();
    if (failure === 'unsaved receipt') {
      bridge.saveDiagnostics.mockResolvedValueOnce({ saved: false });
    } else {
      bridge.saveDiagnostics.mockRejectedValueOnce(new Error('Save unavailable'));
    }
    const user = userEvent.setup();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const save = await screen.findByRole('button', { name: '保存文件' });
    const dialog = screen.getByRole('dialog');
    const dialogText = dialog.textContent;
    await user.click(save);
    expect(dialog.textContent).toBe(dialogText);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('无法保存诊断文件');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('leaves the save action available without showing a toast when saving is cancelled', async () => {
    const bridge = setup();
    bridge.saveDiagnostics.mockResolvedValueOnce({ saved: false, cancelled: true });
    const user = userEvent.setup();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: '保存文件' });
    const dialog = screen.getByRole('dialog');
    const dialogText = dialog.textContent;
    await user.click(save);
    expect(bridge.saveDiagnostics).toHaveBeenCalledOnce();
    expect(save.disabled).toBe(false);
    expect(dialog.textContent).toBe(dialogText);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('stops the 18-second request, retries with a fresh ID and ignores the old response', async () => {
    vi.useFakeTimers();
    const bridge = setup();
    let respond!: (result: MekaReviewDiagnosticsReport) => void;
    bridge.diagnose.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId="task-1" deviceId="device-1" onClose={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(17_999));
    expect(screen.getByText('正在收集诊断信息…')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1));
    const first = bridge.diagnose.mock.calls[0][0]?.requestId;
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId: 'device-1', requestId: first });
    expect(screen.getByRole('alert').textContent).toBe('诊断超时，可重新诊断');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新诊断' })); });
    expect(bridge.diagnose.mock.calls[1][0]?.requestId).not.toBe(first);
    await act(async () => respond({ ...report, bottlenecks: [] }));
    expect(screen.getByText('远程设备离线')).toBeTruthy();
    expect(screen.queryByText('未发现明显问题')).toBeNull();
  });

  it('cancels manually without a second cancel on unmount', async () => {
    const bridge = setup();
    bridge.diagnose.mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    const { unmount } = render(<MekaReviewDiagnosticsDialog nested={false} sessionId="task-1" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '取消收集' }));
    expect(screen.getByRole('status').textContent).toBe('诊断已取消');
    unmount();
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.diagnose.mock.calls[0][0]?.requestId });
  });
});
