/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerPluginUiDraftEditor } from '@/cindy-brain/pluginUiContext';
import zh from '@/i18n/locales/zh-CN/common.json';
import { clearDraft, getDraft, plainTextToTiptapDoc, saveDraft } from '@/lib/composerDraftStore';
import { composerDocumentToPlainText } from '@/lib/composerListDocument';
import { toast } from '@/lib/toast';

import type { MekaManagedAutomationHealth } from '../../../../shared/meka-managed-automation';
import { createIpcError } from '../../../../shared/ipc-errors';
import { formatMekaReviewDiagnosticsForChat, renderMekaReviewDiagnosticsMarkdown, type MekaReviewDiagnosticsReport } from '../../../../shared/meka-review-diagnostics';
import type { MekaReviewSubmitBridge } from '../../../../shared/meka-review-submit';
import { MekaReviewDiagnosticsDialog } from '../MekaReviewDiagnosticsDialog';
import { MekaReviewSubmitDialogHost } from '../MekaReviewSubmitDialogHost';
import { openMekaReviewDiagnostics, openMekaReviewDialog } from '../openMekaReviewDialog';

const modelCopy: Record<string, string> = {
  'mekaReviewSubmit.diagAutomationModelSourcePlugin': zh.mekaReviewSubmit.diagAutomationModelSourcePlugin,
  'mekaReviewSubmit.diagAutomationModelSourceDefault': zh.mekaReviewSubmit.diagAutomationModelSourceDefault,
};

vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, fallback?: string | Record<string, unknown>, values?: Record<string, unknown>) =>
      (typeof fallback === 'string' ? fallback : modelCopy[key] ?? key).replace(/\{\{(\w+)\}\}/g,
        (_, name: string) => String((typeof fallback === 'object' ? fallback : values)?.[name] ?? '')),
  }),
}));

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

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

const guestReport: MekaReviewDiagnosticsReport = { ...report, sections: {
  ...report.sections, hostLogs: { ...healthy, status: 'skipped' },
} };
const guestLogProps = { nested: false, sessionId: 'guest-log-session', deviceId: 'host-device' };
const requestLogsLabel = 'mekaReviewSubmit.diagLogRequest';

function openHostLogs() {
  fireEvent.click(screen.getByText('Cindy 运行日志'));
  return screen.getByRole('button', { name: requestLogsLabel });
}

function setup() {
  const bridge = {
    diagnose: vi.fn<NonNullable<MekaReviewSubmitBridge['diagnose']>>().mockResolvedValue(report),
    cancel: vi.fn<MekaReviewSubmitBridge['cancel']>().mockResolvedValue({ cancelled: true }),
    saveDiagnostics: vi.fn<NonNullable<MekaReviewSubmitBridge['saveDiagnostics']>>().mockResolvedValue({ saved: true }),
  };
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: bridge });
  return bridge;
}

function withAutomation(data: Partial<MekaManagedAutomationHealth>): MekaReviewDiagnosticsReport {
  return { ...report, scope: 'local', bottlenecks: [], sections: {
    ...report.sections, managedAutomation: { ...healthy, data: {
      status: 'healthy', scheduleId: 'schedule-1', name: 'Local check', presetVersion: 1, expectedPresetVersion: 1,
      issues: [], model: null, eventSource: { plugin: 'meka-workspace', state: 'listening', subscribed: true },
      recentRuns: [], consecutiveFailures: 0, ...data,
    } },
  } };
}

function setupNestedDiagnostics() {
  const bridge = setup();
  const listeners = new Set<() => void>();
  const source = '/cc-agent/task-1';
  let currentPage = source;
  const navigate = (page: string) => {
    currentPage = page;
    for (const listener of listeners) listener();
  };
  const navigation = {
    getPage: () => currentPage,
    goTo: vi.fn(navigate),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  vi.stubGlobal('electronAPI', { mekaReviewSubmit: {
    ...bridge, onOpenRequested: vi.fn(),
    availability: vi.fn(async () => ({ available: true })),
    listCandidates: vi.fn(async () => ({ candidates: [], projectKey: 'Meka', batchId: null })),
    listReviewers: vi.fn(async () => ({ items: [] })),
  } });
  render(<MekaReviewSubmitDialogHost navigation={navigation} />);
  act(() => openMekaReviewDialog({ sessionId: 'task-1' }));
  return { bridge, navigation, navigate, source, listeners };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MekaReviewDiagnosticsDialog', () => {
  it.each([
    ['diagAutomationRepair', { kind: 'ensure_managed_automation' }, { action: 'ensure_managed_automation' }],
    ['diagAutomationRepair', { kind: 'ensure_managed_automation', syncDefaultModel: true }, { action: 'ensure_managed_automation', syncDefaultModel: true }],
    ['diagAutomationPause', { kind: 'ensure_managed_automation' }, { action: 'toggle_managed_automation', enabled: false }],
    ['diagAutomationRuns', { kind: 'open_automation_runs' }, { action: 'open_managed_automation_runs' }],
  ] as const)('keeps pending checks visible and disables all controls while %s runs', async (label, recoveryAction, command) => {
    const bridge = setup();
    const pending = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    const state = { status: 'unhealthy', pendingEvents: 3, recoveryAction,
      issues: [recoveryAction.kind === 'open_automation_runs' ? 'RECENT_RUN_FAILURES' : 'TRIGGER_MISMATCH'],
    } satisfies Partial<MekaManagedAutomationHealth>;
    const initial = withAutomation(state);
    bridge.diagnose.mockResolvedValueOnce(initial).mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={onClose} />);
    const queued = await screen.findByText('已排队 3 条待初检，通常在 15 秒内启动。');
    const card = within(queued.closest('section')!);
    expect(card.getByText('mekaReviewSubmit.diagAutomationNoRuns')).toBeDefined();
    const button = card.getByRole('button', { name: 'mekaReviewSubmit.' + label });
    if (recoveryAction.kind === 'open_automation_runs') {
      expect(card.queryByRole('button', { name: 'mekaReviewSubmit.diagAutomationRepair' })).toBeNull();
    }
    await userEvent.click(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(card.getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(bridge.diagnose).toHaveBeenNthCalledWith(2, expect.objectContaining({ managedAutomation: { managedKey: 'local_check', ...command } }));
    await act(() => pending.resolve(withAutomation({ ...state, pendingEvents: 0 })));
    expect(screen.queryByText('已排队 3 条待初检，通常在 15 秒内启动。')).toBeNull();
    expect(card.getAllByRole('button').every(button => !(button as HTMLButtonElement).disabled)).toBe(true);
    if (command.action !== 'open_managed_automation_runs') {
      expect(toast.warning).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.diagAutomationNeedsAttention');
      expect(toast.success).not.toHaveBeenCalled();
    } else {
      expect(onClose).toHaveBeenCalledExactlyOnceWith('navigate');
    }
  });

  it.each([
    ['plugin model', { source: 'plugin' }, 'example-model · 来自 Meka 工作区插件设置'],
    ['global default', { source: 'default' }, 'example-model · 跟随全局默认'],
    ['model group', { source: 'plugin', modelGroup: ' Review group ' }, 'Review group · 来自 Meka 工作区插件设置'],
    ['blank model group', { source: 'default', modelGroup: ' ' }, 'example-model · 跟随全局默认'],
    ['legacy report', {}, 'example-model'],
    ['missing model name', { source: 'plugin', model: '', modelGroup: ' ', valid: false }, '不可用 · 来自 Meka 工作区插件设置'],
  ] as const)('shows the model and source for a %s', async (_case, details, expected) => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce(withAutomation({
      model: { agentKind: 'codex', model: 'example-model', providerId: 'provider', valid: true, ...details },
    }));
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const label = await screen.findByText('mekaReviewSubmit.diagAutomationModel');
    expect(label.nextElementSibling?.textContent).toBe(expected);
  });

  it('shows localized automation findings and model warnings with no run history', async () => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce(withAutomation({
      status: 'unhealthy',
      issues: ['MODEL_UNAVAILABLE', 'TRIGGER_MISMATCH', 'PRESET_OUTDATED', 'EVENT_SOURCE_ERROR', 'RECENT_RUN_FAILURES'],
      model: { agentKind: 'codex', model: 'example-model', providerId: 'provider', valid: false, warning: 'payment-required' },
    }));
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const card = within((await screen.findByRole('heading', { name: 'mekaReviewSubmit.diagAutomationTitle' })).closest('section')!);
    expect(card.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'mekaReviewSubmit.diagAutomationIssueModel', 'mekaReviewSubmit.diagAutomationIssueTrigger',
      'mekaReviewSubmit.diagAutomationIssueSettings', 'mekaReviewSubmit.diagAutomationIssueNotifications',
      'mekaReviewSubmit.diagAutomationIssueRuns',
    ]);
    expect(card.getByText('settings.auxiliaryModels.health.issues.payment_required')).toBeDefined();
    expect(card.queryByText('payment-required')).toBeNull();
    expect(card.getByText('mekaReviewSubmit.diagAutomationNoRuns')).toBeDefined();
  });

  it.each([
    [{ status: 'missing', scheduleId: null, recoveryAction: { kind: 'ensure_managed_automation' } }, 'Enable', { action: 'ensure_managed_automation' }, 'healthy', 'Ready'],
    [{ status: 'disabled', recoveryAction: null }, 'Resume', { action: 'toggle_managed_automation', enabled: true }, 'healthy', 'Ready'],
    [{ status: 'disabled', issues: ['TRIGGER_MISMATCH'], recoveryAction: { kind: 'ensure_managed_automation' } }, 'Resume', { action: 'ensure_managed_automation' }, 'healthy', 'Ready'],
    [{ status: 'healthy' }, 'Pause', { action: 'toggle_managed_automation', enabled: false }, 'disabled', 'Paused'],
  ] as const)('dispatches the %s control and confirms the resulting state', async (initial, label, command, status, feedback) => {
    const bridge = setup();
    const pending = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    bridge.diagnose.mockResolvedValueOnce(withAutomation({ ...initial, issues: 'issues' in initial ? [...initial.issues] : [] }))
      .mockReturnValueOnce(pending.promise);
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const control = await screen.findByRole('button', { name: 'mekaReviewSubmit.diagAutomation' + label });
    await userEvent.click(control);
    expect(control.getAttribute('aria-busy')).toBe('true');
    expect(bridge.diagnose).toHaveBeenNthCalledWith(2, expect.objectContaining({ managedAutomation: { managedKey: 'local_check', ...command } }));
    await act(() => pending.resolve(withAutomation({ status })));
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.diagAutomation' + feedback);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it.each([null, undefined])('keeps only manual controls while automation recovers on its own (%s)', async recoveryAction => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce(withAutomation({ status: 'unhealthy', issues: ['TRIGGER_MISMATCH'], recoveryAction }));
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={vi.fn()} />);
    const card = within((await screen.findByRole('heading', { name: 'mekaReviewSubmit.diagAutomationTitle' })).closest('section')!);
    expect(card.getAllByRole('button').map(button => button.textContent)).toEqual([
      'mekaReviewSubmit.diagAutomationPause', 'mekaReviewSubmit.diagAutomationRuns',
    ]);
    expect(bridge.diagnose).toHaveBeenCalledOnce();
  });

  it.each([
    ['plugin', 'open_plugin_settings', 'diagPluginSettings', 'disallowed-remote-device',
      '自动初检可在本机或你的联动设备上运行。请在插件设置中更换当前共享设备或借用的供应商。'],
    ['default', 'open_model_settings', 'diagAutomationModelSettings', 'no-local-default-model', '当前没有可用于自动初检的默认模型。'],
  ] as const)('shows the host warning and opens settings for an unavailable %s model', async (source, kind, label, warningCode, warning) => {
    const bridge = setup();
    const health = withAutomation({
      status: 'unhealthy', issues: ['MODEL_UNAVAILABLE'], recoveryAction: { kind },
      model: { agentKind: 'codex', model: 'example-model', providerId: 'provider', valid: false, source, warningCode, warning },
    });
    const initial: MekaReviewDiagnosticsReport = { ...health, bottlenecks: [{
      ...report.bottlenecks[0], code: 'MODEL_UNAVAILABLE', recoveryAction: { kind, label },
    }] };
    const pending = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    bridge.diagnose.mockResolvedValueOnce(initial).mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={onClose} />);
    const button = await screen.findByRole('button', { name: 'mekaReviewSubmit.' + label });
    expect(button.closest('section')).toBe(screen.getByText('mekaReviewSubmit.diagAutomationTitle').closest('section'));
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.queryByText(warningCode)).toBeNull();
    expect(screen.queryByRole('button', { name: /diagAutomation(?:Repair|SyncModel)|重新同步模型/ })).toBeNull();
    await userEvent.click(button);
    expect(bridge.diagnose).toHaveBeenNthCalledWith(2, expect.objectContaining({
      managedAutomation: { action: kind, managedKey: 'local_check' },
    }));
    expect(button).toHaveProperty('disabled', true);
    expect(onClose).not.toHaveBeenCalled();
    await act(() => pending.resolve(health));
    expect(onClose).toHaveBeenCalledExactlyOnceWith('navigate');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('keeps diagnostics open when the host cannot open settings', async () => {
    const bridge = setup();
    const initial = withAutomation({ status: 'unhealthy', recoveryAction: { kind: 'open_model_settings' } });
    bridge.diagnose.mockResolvedValueOnce(initial).mockResolvedValueOnce({
      ...initial, managedAutomationError: 'MANAGED_AUTOMATION_UNAVAILABLE',
    });
    const onClose = vi.fn();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={onClose} />);
    await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.diagAutomationModelSettings' }));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.diagAutomationActionFailed');
    expect(onClose).not.toHaveBeenCalled();
  });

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
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.diagAutomationReady');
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
    expect(bridge.diagnose).toHaveBeenCalledExactlyOnceWith({ sessionId: 'task-1', deviceId: 'device-1', requestId: expect.any(String), includeLogs: false });
  });

  it('requests guest logs once, updates only the log section, and starts fresh when reopened', async () => {
    const bridge = setup();
    const approval = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    bridge.diagnose.mockResolvedValue(guestReport).mockResolvedValueOnce(guestReport).mockReturnValueOnce(approval.promise);
    const first = render(<MekaReviewDiagnosticsDialog {...guestLogProps} onClose={vi.fn()} />);
    await screen.findByText('Cindy 运行日志');
    const requestButton = openHostLogs();
    expect(screen.getByText('mekaReviewSubmit.diagLogRequestDescription')).toBeTruthy();
    await userEvent.click(requestButton);
    expect(bridge.diagnose).toHaveBeenNthCalledWith(1, { sessionId: guestLogProps.sessionId, deviceId: guestLogProps.deviceId,
      requestId: expect.any(String), includeLogs: false });
    expect(bridge.diagnose).toHaveBeenNthCalledWith(2, { sessionId: guestLogProps.sessionId, deviceId: guestLogProps.deviceId,
      requestId: expect.any(String), includeLogs: true, ownerApprovalRequested: true });
    expect(screen.getByRole('button', { name: 'mekaReviewSubmit.approvalWaiting' })).toHaveProperty('disabled', true);
    await act(() => approval.resolve({ ...report, bottlenecks: [] }));
    expect(screen.getByText('[info] Repository scan started')).toBeTruthy();
    expect(screen.getByText('远程设备离线')).toBeTruthy();
    first.unmount();
    render(<MekaReviewDiagnosticsDialog {...guestLogProps} onClose={vi.fn()} />);
    await screen.findByText('Cindy 运行日志');
    expect(openHostLogs()).toBeTruthy();
    expect(screen.queryByText('[info] Repository scan started')).toBeNull();
  });

  it.each([
    ['MEKA_REVIEW_APPROVAL_DENIED', 'diagLogRequestDenied'],
    ['MEKA_REVIEW_APPROVAL_TIMEOUT', 'diagLogRequestTimeout'],
    ['MEKA_REVIEW_APPROVAL_CANCELLED', 'diagLogRequestCancelled'],
  ])('keeps the first report and reports %s through a toast', async (code, message) => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce(guestReport).mockRejectedValueOnce(createIpcError('PRECONDITION_FAILED', code));
    render(<MekaReviewDiagnosticsDialog {...guestLogProps} onClose={vi.fn()} />);
    await screen.findByText('Cindy 运行日志');
    await userEvent.click(openHostLogs());
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.' + message);
    expect(screen.getByText('远程设备离线')).toBeTruthy();
    expect(screen.getByRole('button', { name: requestLogsLabel })).toHaveProperty('disabled', false);
  });

  it.each(['cancel', 'timeout', 'close'] as const)('cancels the pending approval on %s and drops late logs', async (action) => {
    vi.useFakeTimers();
    const bridge = setup();
    const pending = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    bridge.diagnose.mockResolvedValueOnce(guestReport).mockReturnValueOnce(pending.promise);
    function Harness() {
      const [open, setOpen] = useState(true);
      return open && <MekaReviewDiagnosticsDialog {...guestLogProps} onClose={() => setOpen(false)} />;
    }
    render(<Harness />);
    await act(async () => {});
    await act(async () => { fireEvent.click(openHostLogs()); });
    if (action === 'timeout') {
      await act(() => vi.advanceTimersByTimeAsync(74_999));
      expect(toast.warning).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(1));
    } else {
      const label = action === 'close' ? '关闭' : 'mekaReviewSubmit.approvalCancelRequest';
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })); });
    }
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ deviceId: guestLogProps.deviceId, requestId: bridge.diagnose.mock.calls[1][0]?.requestId });
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(action === 'timeout'
      ? 'mekaReviewSubmit.diagLogRequestTimeout' : 'mekaReviewSubmit.diagLogRequestCancelled');
    await act(() => pending.resolve(report));
    expect(screen.queryByText('[info] Repository scan started')).toBeNull();
  });

  it('appends the bounded diagnosis to the current draft, closes, and focuses the editor', async () => {
    const bridge = setup();
    const largeReport: MekaReviewDiagnosticsReport = { ...report, sections: { ...report.sections,
      hostLogs: { ...healthy, data: { lines: ['A'.repeat(14_000)], truncated: true } },
    } };
    bridge.diagnose.mockResolvedValueOnce(largeReport);
    const sessionId = 'diagnostics-draft';
    const existing = plainTextToTiptapDoc('Existing draft');
    saveDraft(sessionId, { text: existing, attachments: [] });
    const focus = vi.fn(() => true);
    const release = registerPluginUiDraftEditor(sessionId, { isEditable: true, commands: { focus } } as unknown as Editor, () => false);
    try {
      function Harness() {
        const [open, setOpen] = useState(true);
        return open && <MekaReviewDiagnosticsDialog nested={false} sessionId={sessionId} onClose={() => setOpen(false)} />;
      }
      render(<Harness />);
      expect(getDraft(sessionId)?.text).toEqual(existing);
      await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.diagSendToChat' }));
      const draft = getDraft(sessionId)?.text;
      const inserted = composerDocumentToPlainText({ type: 'doc', content: draft?.content?.slice(1) });
      expect(draft?.content?.[0]).toEqual(existing.content?.[0]);
      const bounded = formatMekaReviewDiagnosticsForChat(largeReport);
      expect(draft?.content?.slice(1)).toEqual(plainTextToTiptapDoc(bounded).content);
      expect(bounded.length).toBeLessThanOrEqual(12_000);
      expect(inserted).toContain('诊断内容已截断');
      expect(bridge.diagnose).toHaveBeenCalledOnce();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(toast.success).toHaveBeenCalledExactlyOnceWith('mekaReviewSubmit.diagDraftFilled');
      await waitFor(() => expect(focus).toHaveBeenCalledExactlyOnceWith('end'));
    } finally {
      release();
      clearDraft(sessionId);
    }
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

  it('copies and saves the same approved logs that are included in the diagnosis for chat', async () => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce(guestReport).mockResolvedValueOnce(report);
    const user = userEvent.setup();
    render(<MekaReviewDiagnosticsDialog {...guestLogProps} onClose={vi.fn()} />);
    await screen.findByText('远程设备离线');
    await user.click(openHostLogs());
    const line = '[info] Repository scan started';
    await screen.findByText(line);
    await user.click(screen.getByRole('button', { name: '复制完整数据' }));
    const copied = JSON.parse(await navigator.clipboard.readText()) as MekaReviewDiagnosticsReport;
    expect(copied.sections.hostLogs).toEqual(report.sections.hostLogs);
    expect(copied.markdown).toContain(line);
    await user.click(screen.getByRole('button', { name: '保存文件' }));
    expect(bridge.saveDiagnostics).toHaveBeenCalledExactlyOnceWith({ format: 'markdown', content: copied.markdown });
    try {
      await user.click(screen.getByRole('button', { name: 'mekaReviewSubmit.diagSendToChat' }));
      expect(composerDocumentToPlainText(getDraft(guestLogProps.sessionId)?.text)).toContain(line);
    } finally {
      clearDraft(guestLogProps.sessionId);
    }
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

  it('cancels manually and can run diagnostics again in the same dialog', async () => {
    const bridge = setup();
    bridge.diagnose.mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    const { unmount } = render(<MekaReviewDiagnosticsDialog nested={false} sessionId="task-1" onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: '取消收集' }));
    expect(screen.getByRole('status').textContent).toBe('诊断已取消');
    await user.click(screen.getByRole('button', { name: '重新诊断' }));
    expect(await screen.findByText('远程设备离线')).toBeDefined();
    unmount();
    expect(bridge.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: bridge.diagnose.mock.calls[0][0]?.requestId });
  });

  it.each([
    ['GITLAB_AUTH_REQUIRED', 'open_plugin_settings', 'diagPluginSettings', '/plugins'],
    ['PSB_AUTH_REQUIRED', 'relogin', 'diagRelogin', '/add-account'],
  ] as const)('keeps the direct route for %s even when there is no current page to return to', async (code, kind, label, route) => {
    const bridge = setup();
    bridge.diagnose.mockResolvedValueOnce({ ...report, scope: 'local', bottlenecks: [
      { ...report.bottlenecks[0], code, recoveryAction: { kind, label } },
    ] });
    const navigation = { subscribe: vi.fn(() => () => undefined), getPage: () => null, goTo: vi.fn() };
    const onClose = vi.fn();
    render(<MekaReviewDiagnosticsDialog nested={false} sessionId={null} onClose={onClose} navigation={navigation} />);
    await userEvent.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.' + label }));
    expect(navigation.goTo).toHaveBeenCalledExactlyOnceWith(route, undefined);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('navigate', undefined);
  });

  it.each(['return directly', 'leave for another page', 'open again from the recovery page'] as const)(
    'unmounts both nested dialogs for recovery and handles %s', async (action) => {
      const { bridge, navigation, navigate, source, listeners } = setupNestedDiagnostics();
      const recovered = { ...report, scope: 'local' as const, bottlenecks: [] };
      bridge.diagnose.mockResolvedValueOnce({ ...recovered, bottlenecks: [
        { ...report.bottlenecks[0], recoveryAction: { kind: 'relogin', label: 'diagRelogin' } },
      ] }).mockResolvedValue(recovered);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: '诊断' }));
      expect(screen.getByRole('dialog', { name: '提审诊断' }).classList.contains('z-modal-nested')).toBe(true);
      await user.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.diagRelogin' }));
      expect(navigation.goTo).toHaveBeenCalledExactlyOnceWith('/add-account', { returnTo: source });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(listeners.size).toBe(1);
      if (action === 'leave for another page') {
        act(() => navigate('/cc-agent/other'));
        expect(listeners.size).toBe(0);
        act(() => navigate(source));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(bridge.diagnose).toHaveBeenCalledOnce();
      } else {
        if (action === 'return directly') act(() => navigate(source));
        else act(() => openMekaReviewDiagnostics({ sessionId: 'task-1' }));
        expect(await screen.findByText('未发现明显问题')).toBeTruthy();
        expect(screen.getByRole('dialog', { name: '提审诊断' }).classList.contains('z-modal-nested')).toBe(false);
        expect(bridge.diagnose).toHaveBeenCalledTimes(2);
        expect(bridge.diagnose.mock.calls[0][0]?.requestId).not.toBe(bridge.diagnose.mock.calls[1][0]?.requestId);
        expect(listeners.size).toBe(0);
      }
    },
  );

  it.each([
    ['open_automation_runs', 'open_managed_automation_runs', 'diagAutomationRuns', '/cc-agent/scheduled?focus=local_check'],
    ['open_model_settings', 'open_model_settings', 'diagAutomationModelSettings', '/settings?tab=providers'],
    ['open_plugin_settings', 'open_plugin_settings', 'diagPluginSettings', '/plugins/meka-workspace'],
  ] as const)('unmounts both dialogs when the host acknowledges %s', async (kind, action, label, destination) => {
    const { bridge, navigate, listeners } = setupNestedDiagnostics();
    const pending = Promise.withResolvers<MekaReviewDiagnosticsReport>();
    bridge.diagnose.mockResolvedValueOnce(withAutomation({ status: 'unhealthy', recoveryAction: { kind } }))
      .mockImplementationOnce(() => {
        navigate(destination);
        return pending.promise;
      });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '诊断' }));
    await user.click(await screen.findByRole('button', { name: 'mekaReviewSubmit.' + label }));
    expect(bridge.diagnose).toHaveBeenLastCalledWith(expect.objectContaining({
      managedAutomation: { action, managedKey: 'local_check' },
    }));
    expect(screen.getByRole('dialog', { name: '提审诊断' })).toBeTruthy();
    await act(() => pending.resolve(withAutomation({})));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(listeners.size).toBe(0);
  });
});
